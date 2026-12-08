import { integrationRequest } from './integration-client.js';
import { t as tr, locale } from './i18n.js';
import { formatPageList } from './citation-validator.js';

const sourceId = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const limit = 24000;

export function validateVerrePanelUrl(raw, prtOrigin) {
  if (typeof raw !== 'string') return null;
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port && url.port !== '0'
      && url.origin !== prtOrigin && url.pathname === '/' && !url.search
      && !url.username && !url.password && /^#token=[a-f0-9]{32,128}$/i.test(url.hash) ? url.href : null;
  } catch { return null; }
}

// Capture the original positions while the paper is visible. The same text can occur
// twice in a column or span non-adjacent pages in a Ctrl-selection.
export function captureVerreSource(doc, selection) {
  const text = selection?.cleanText || selection?.text;
  if (!doc?.paperId || !doc.documentRevision || selection?.docId !== doc.docId || selection.source === 'right'
      || !Number.isInteger(selection.page) || selection.page < 1 || !text?.trim()) return null;
  if (text.length > limit) return { tooLong: true };
  const rects = {};
  for (const [page, values] of Object.entries(selection.rectsByPage || {})) {
    if (!/^[1-9]\d*$/.test(page) || !Array.isArray(values)) continue;
    const boxes = values.filter(r => r && [r.x, r.y, r.w, r.h].every(n => Number.isFinite(n) && n >= 0 && n <= 1)
      && r.w > 0 && r.h > 0).map(({ x, y, w, h }) => [x, y, w, h].map(n => Math.round(n * 100000) / 100000));
    if (boxes.length) rects[page] = boxes;
  }
  const pages = Object.keys(rects).map(Number);
  const range = formatPageList(pages.length ? pages : [selection.page], { prefix: '', separator: ', ' });
  return { paperId: doc.paperId, revision: doc.documentRevision, page: selection.page,
    text, rects, label: (doc.name || 'PDF') + ' · p. ' + range };
}

export function createVerrePanel({ doc = document, host = window, request = integrationRequest,
  getSelection, getContext, getTheme, getCaptureAvailable = () => true, follow, capture, cancelCapture, showDock }) {
  const byId = id => doc.getElementById(id);
  const panel = byId('verrePanel'), side = byId('rightSide'), frames = byId('verreFrameHost');
  const openButton = byId('verreOpen'), back = byId('verreBack'), retry = byId('verreReconnect');
  const insert = byId('verreInsertSelection'), status = byId('verreStatus');
  const queue = [], jobs = new Map(), covered = [];
  let full = false, docked = false, frame, origin, connecting, loaded = false, ready = false;
  let activeItem, offered, citation = 0, loadTimer, receiptTimer, pendingCommand, themeFrame = 0;
  let captureActive = false, captureAvailable = false;
  const post = data => frame?.contentWindow.postMessage(data, origin);
  const syncTheme = () => {
    themeFrame = 0;
    if (loaded) post({ type: 'prt/theme', theme: getTheme?.() });
  };
  const scheduleThemeSync = () => {
    if (!themeFrame) themeFrame = host.requestAnimationFrame
      ? host.requestAnimationFrame(syncTheme) : host.setTimeout(syncTheme, 0);
  };
  function notice(message = '', recover = false) {
    status.textContent = message;
    retry.hidden = !recover;
  }
  function sync() {
    const reading = doc.body.classList.contains('reading');
    const immersive = doc.body.classList.contains('immersive-reading');
    docked = reading && side.dataset.activePanel === 'chat' && (immersive
      ? doc.body.classList.contains('immersive-chat-open') : !doc.body.classList.contains('no-right'));
    panel.hidden = !full && !docked;
    panel.dataset.view = full ? 'full' : 'docked';
    back.hidden = !full;
    byId('verreExpand').hidden = full;
    openButton.setAttribute('aria-expanded', String(full));
    syncCaptureState();
    if (!panel.hidden && !frame && !connecting && retry.hidden) void connect();
  }
  function open(selection = null) {
    if (selection?.tooLong) notice(tr('选区过长，请选择不超过 24000 个字符的原文。'));
    offered = selection?.tooLong ? null : selection;
    insert.hidden = !offered;
    if (!full) {
      full = true;
      for (const element of byId('mainRow').children) {
        if (element.id !== 'rightCols' && !element.inert) { element.inert = true; covered.push(element); }
      }
      doc.body.classList.add('verre-full');
    }
    sync();
    back.focus({ preventScroll: true });
  }
  function close(focus = false) {
    if (!full) return;
    full = false; citation++; offered = null; insert.hidden = true;
    for (const element of covered.splice(0)) element.inert = false;
    doc.body.classList.remove('verre-full');
    sync();
    if (focus) openButton.focus({ preventScroll: true });
  }
  function failed() {
    loaded = ready = false;
    const message = tr('AI 对话连接中断，请重新连接。');
    notice(message, true);
    for (const job of jobs.values()) job.finish(null, new Error(message));
  }
  function connect() {
    if (connecting) return connecting;
    notice(tr('正在启动 AI 对话…'));
    connecting = (async () => {
      const { url } = await request('verre-panel', {}, { signal: AbortSignal.timeout(20000) });
      const src = validateVerrePanelUrl(url, host.location.origin);
      if (!src) throw new Error('VERRE_UNAVAILABLE');
      loaded = ready = false;
      origin = new URL(src).origin;
      frame = doc.createElement('iframe');
      frame.title = tr('AI 对话'); frame.referrerPolicy = 'no-referrer';
      frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups allow-downloads');
      frame.src = src + '&prtOrigin=' + encodeURIComponent(host.location.origin) + '&prtLang=' + encodeURIComponent(locale);
      frames.replaceChildren(frame);
      host.clearTimeout(loadTimer);
      loadTimer = host.setTimeout(failed, 20000);
      return true;
    })().catch(failed).finally(() => { connecting = null; });
    return connecting;
  }
  async function pump() {
    if (!loaded || activeItem || !queue.length) return;
    if (!ready) { post({ type: 'prt/compose' }); return; }
    const item = queue[0];
    activeItem = item;
    try {
      if (item.source && !item.anchor) {
        const { id } = await request('verre-source', { action: 'save', source: item.source });
        if (!sourceId.test(id)) throw new Error('Invalid PDF anchor');
        item.anchor = id;
      }
      const context = await item.context;
      if (context?.error) { notice(context.error); queue.shift(); activeItem = null; void pump(); return; }
      if (!ready) { activeItem = null; void pump(); return; }
      const passage = item.passage || (item.source && { text: item.source.text, label: item.source.label });
      post({ type: 'prt/input', id: item.id, text: item.text, image: item.image, imageLabel: item.imageLabel,
        passage: passage && { ...passage, id: item.anchor },
        context, send: item.send, language: locale });
      receiptTimer = host.setTimeout(() => {
        // A lost receipt must never repeat an already submitted model turn.
        if (activeItem !== item) return;
        if (item.send) queue.shift();
        activeItem = null;
        notice(tr('未收到草稿确认，请重新连接后再试。'), true);
      }, item.send ? 90000 : 10000);
    } catch {
      activeItem = null;
      notice(tr('无法加入草稿，请重试。'), true);
    }
  }
  function deliver({ text = '', source = null, passage = null, image = '', imageLabel = '', send = false } = {}) {
    if (!full) showDock();
    if (source?.tooLong) { notice(tr('选区过长，请选择不超过 24000 个字符的原文。')); return; }
    if (!source && !passage && !image && !text.trim()) return;
    queue.push({ id: crypto.randomUUID(), text, source, passage, image, imageLabel, send,
      context: send ? Promise.resolve(getContext(text, { source, hasUserImage: !!image }))
        .catch(error => ({ error: error.message || tr('无法读取 PDF 页面，请重试。') })) : '' });
    sync();
    void pump();
  }
  async function complete({ messages, signal }) {
    signal?.throwIfAborted();
    if ((!frame || (!retry.hidden && !loaded)) && !await connect()) {
      throw new Error(tr('AI 对话连接中断，请重新连接。'));
    }
    return new Promise((resolve, reject) => {
      const id = crypto.randomUUID();
      const start = () => post({ type: 'prt/classify', id, messages });
      const cancel = () => { post({ type: 'prt/cancel', id }); finish(null, signal.reason); };
      const finish = (value, error) => {
        jobs.delete(id); signal?.removeEventListener('abort', cancel);
        if (error) reject(error); else resolve(value);
      };
      jobs.set(id, { start, finish });
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) cancel(); else if (loaded) start();
    });
  }
  host.addEventListener('message', async event => {
    if (!frame || event.source !== frame.contentWindow || event.origin !== origin) return;
    const msg = event.data;
    if (msg?.type === 'verre/prt-loaded') {
      host.clearTimeout(loadTimer); loaded = true; notice();
      if (pendingCommand) { post({ type: 'prt/navigate', view: pendingCommand }); pendingCommand = null; }
      scheduleThemeSync();
      syncCaptureState(true);
      for (const job of jobs.values()) job.start();
      void pump();
    } else if (msg?.type === 'verre/prt-draft-ready') {
      ready = msg.ready === true;
      if (ready) void pump();
    } else if (msg?.type === 'verre/prt-capture' && captureAvailable && sourceId.test(msg.id)) {
      const target = frame, destination = origin, id = msg.id;
      capture?.(attachment => {
        if (target === frame && !panel.hidden) {
          target.contentWindow.postMessage({ type: 'prt/capture-result', id, ...attachment }, destination);
        }
      });
    } else if (msg?.type === 'verre/prt-capture-cancel' && captureAvailable && captureActive) {
      cancelCapture?.();
      post({ type: 'prt/capture-cancelled' });
    } else if (msg?.type === 'verre/prt-receipt' && activeItem && activeItem.id === msg.id) {
      const { source, passage } = activeItem;
      host.clearTimeout(receiptTimer); queue.shift(); activeItem = null;
      notice(msg.error || (msg.drafted && (source || passage) ? tr('已添加引用') : ''));
      void pump();
    } else if (msg?.type === 'verre/prt-context' && sourceId.test(msg.id)) {
      const target = frame, destination = origin;
      let context;
      try {
        if (panel.hidden) throw new Error(tr('无法读取 PDF 页面，请重试。'));
        const source = sourceId.test(msg.sourceId) ? (await request('verre-source', { action: 'read', id: msg.sourceId })).source : null;
        if (msg.sourceId && !source) throw new Error(tr('无法定位这条引用，论文可能已被替换或移除。'));
        const question = String(msg.question || '');
        context = await getContext(question.slice(0, 12000), { source, hasUserImage: msg.hasUserImage === true });
      } catch (error) { context = { error: error.message || tr('无法读取 PDF 页面，请重试。') }; }
      if (target === frame) target.contentWindow.postMessage({ type: 'prt/context', id: msg.id, context }, destination);
    } else if (msg?.type === 'verre/prt-result' && jobs.has(msg.id)) {
      jobs.get(msg.id).finish(msg.text, msg.error ? new Error(msg.error) : null);
    } else if (msg?.type === 'verre/prt-citation' && !panel.hidden && sourceId.test(msg.id)) {
      const seq = ++citation;
      const current = () => !panel.hidden && citation === seq;
      try { await follow(msg.id, current); }
      catch { if (current()) notice(tr('无法定位这条引用，论文可能已被替换或移除。')); }
    } else if (msg?.type === 'verre/prt-back' && full) close(true);
  });
  insert.addEventListener('click', () => {
    if (offered) deliver({ source: offered });
    offered = null; insert.hidden = true;
  });
  openButton.addEventListener('click', () => full ? close(true) : open(getSelection()));
  back.addEventListener('click', () => close(true));
  byId('verreExpand').addEventListener('click', () => open());
  byId('verreAiConfig')?.addEventListener('click', () => navigate('settings', false));
  retry.addEventListener('click', () => { if (loaded && ready && queue.length) void pump(); else void connect(); });
  const observer = new MutationObserver(sync);
  observer.observe(doc.body, { attributes: true, attributeFilter: ['class'] });
  observer.observe(side, { attributes: true, attributeFilter: ['data-active-panel'] });
  const themeObserver = new MutationObserver(scheduleThemeSync);
  themeObserver.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] });
  sync();
  function navigate(view, expand = view === 'settings') {
    if (expand || (!full && !doc.body.classList.contains('reading'))) open(); else if (!full) showDock();
    if (loaded) post({ type: 'prt/navigate', view }); else pendingCommand = view;
  }
  function syncCaptureState(force = false) {
    const available = !panel.hidden && doc.body.classList.contains('reading') && getCaptureAvailable();
    if (loaded && (force || available !== captureAvailable)) {
      post({ type: 'prt/capture-state', available, active: captureActive });
    }
    captureAvailable = available;
  }
  function captureState(active) {
    if (captureActive === active) return;
    captureActive = active;
    syncCaptureState(true);
  }
  return { open, close, deliver, complete, navigate, captureState,
    refreshCaptureAvailability: () => syncCaptureState(), get active() { return full; } };
}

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

export function createVerrePanel({ doc = document, host = window, request = integrationRequest, follow, getSelection }) {
  const byId = id => doc.getElementById(id);
  const panel = byId('verrePanel'), openButton = byId('verreOpen'), back = byId('verreBack');
  const insert = byId('verreInsertSelection'), retry = byId('verreReconnect'), status = byId('verreStatus');
  const frames = byId('verreFrameHost');
  let active = false, epoch = 0, citation = 0, frame = null, address = '', childOrigin = '';
  let loaded = false, ready = false, source = null, savedId = '', sending = false, connection = null;
  let loadTimer, receiptTimer;
  function showDraft() {
    insert.hidden = !source || source.tooLong;
    insert.disabled = !ready || sending || !loaded;
    status.textContent = source?.tooLong ? tr('选区过长，请选择不超过 24000 个字符的原文。')
      : source && loaded && !ready ? tr('请在 Verre 中新建或打开一个会话。') : '';
  }
  function showConnectionError() {
    loaded = false; ready = false;
    insert.disabled = true;
    status.textContent = tr('Verre 连接中断，请重新连接。');
  }
  async function connect(reload = false) {
    if (connection) return connection;
    if (!loaded) status.textContent = tr('正在连接 Verre…');
    retry.disabled = true;
    connection = (async () => {
      try {
        const { url } = await request('verre-panel', {}, { signal: AbortSignal.timeout(20000) });
        const src = validateVerrePanelUrl(url, host.location.origin);
        if (!src) throw new Error('VERRE_UNAVAILABLE');
        if (!active) return;
        if (src === address && frame && loaded && !reload) { showDraft(); return; }
        host.clearTimeout(loadTimer);
        host.clearTimeout(receiptTimer);
        loaded = ready = sending = false;
        address = src;
        childOrigin = new URL(src).origin;
        frame = doc.createElement('iframe');
        frame.title = 'Verre';
        frame.referrerPolicy = 'no-referrer';
        frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups allow-downloads');
        frame.src = src + '&prtOrigin=' + encodeURIComponent(host.location.origin);
        frames.replaceChildren(frame);
        insert.disabled = true;
        status.textContent = tr('正在连接 Verre…');
        loadTimer = host.setTimeout(() => { if (!loaded && active) showConnectionError(); }, 15000);
      } catch {
        if (active) showConnectionError();
      } finally { retry.disabled = sending; connection = null; }
    })();
    return connection;
  }
  function close(restoreFocus = false) {
    if (!active) return;
    active = false; epoch++; citation++;
    host.clearTimeout(receiptTimer);
    sending = false;
    panel.hidden = true;
    byId('mainRow').inert = false;
    openButton.setAttribute('aria-expanded', 'false');
    if (restoreFocus) openButton.focus({ preventScroll: true });
  }
  function open(selection) {
    source = selection ?? null;
    savedId = '';
    active = true; epoch++; citation++;
    panel.hidden = false;
    byId('mainRow').inert = true;
    openButton.setAttribute('aria-expanded', 'true');
    showDraft();
    back.focus({ preventScroll: true });
    return connect();
  }
  host.addEventListener('message', async event => {
    if (!frame || event.source !== frame.contentWindow || event.origin !== childOrigin) return;
    const msg = event.data;
    if (msg?.type === 'verre/prt-loaded') {
      host.clearTimeout(loadTimer); loaded = true; showDraft();
    } else if (msg?.type === 'verre/prt-draft-ready' && typeof msg.ready === 'boolean') {
      ready = msg.ready; showDraft();
    } else if (msg?.type === 'verre/prt-inserted' && sending && msg.id === savedId) {
      host.clearTimeout(receiptTimer);
      sending = false; retry.disabled = false; source = null; savedId = ''; showDraft();
      status.textContent = tr('原文已加入 Verre 草稿。');
      frame.focus();
    } else if (msg?.type === 'verre/prt-citation' && active && sourceId.test(msg.id)) {
      const seq = ++citation;
      const current = () => active && citation === seq;
      try { await follow(msg.id, current); }
      catch { if (current()) status.textContent = tr('无法定位这条引用，论文可能已被替换或移除。'); }
    }
  });
  insert.addEventListener('click', async () => {
    if (!active || !ready || !loaded || !source || source.tooLong || sending) return;
    sending = true; insert.disabled = true; retry.disabled = true;
    const seq = epoch;
    try {
      const id = savedId || (await request('verre-source', { action: 'save', source })).id;
      if (seq !== epoch || !active) return;
      if (!sourceId.test(id)) throw new Error('Invalid source ID');
      savedId = id;
      if (!ready || !loaded) throw new Error('Composer changed');
      frame.contentWindow.postMessage({ type: 'prt/draft', id, text: source.text, label: source.label, language: locale }, childOrigin);
      receiptTimer = host.setTimeout(() => {
        sending = false; retry.disabled = false; showDraft(); status.textContent = tr('未收到草稿确认，请重新连接后再试。');
      }, 5000);
    } catch {
      if (seq === epoch) { sending = false; retry.disabled = false; showDraft(); status.textContent = tr('无法加入草稿，请重试。'); }
    }
  });
  openButton.hidden = false;
  openButton.addEventListener('click', () => active ? close(true) : open(getSelection()));
  back.addEventListener('click', () => close(true));
  retry.addEventListener('click', () => connect(!loaded));
  host.addEventListener('focus', () => { if (active) void connect(); });
  return { open, close, get active() { return active; } };
}

/**
 * Codex in-app tools + answer pipeline, real browser, fake backend. No user data, no paid model.
 *   node test/codex-app-tools-browser.mjs
 *
 * Covers (Agent B contract in prt-codex-plan.md):
 *  · app-tool executor: access.paperIds / capabilities enforcement, web-search switch, read pages,
 *    outline, library text search, folders; relay through the window poll loop → window/app-result;
 *  · Codex answer: 〔《paperId》p.N‖quote〕 resolves by paperId, citation audit against pages read
 *    (progress summary.pages), source cards from markdown links/summary.sources, discovery cards
 *    published by a relayed prt_discover_papers, timeline, memory extraction, preferences + web
 *    state in the turn text, prt:open-paper-page, and the same rendering after restore.
 */
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { withChatHarness } from './_chat-harness.mjs';

const A = 'paper_' + 'a'.repeat(32), B = 'paper_' + 'b'.repeat(32);
// Fixture pages contain `${DOCID.toUpperCase()}_ONLY_PAGE_${n} SHAREDKEY.` (see _chat-harness fixturePdf).
const MA = n => `${A.toUpperCase()}_ONLY_PAGE_${n}`;
const papers = [
  { docId: A, paperId: A, documentRevision: 'rev_a', name: 'analog.pdf', numPages: 4 },
  { docId: B, paperId: B, documentRevision: 'rev_b', name: 'mobile.pdf', numPages: 4, folder: 'Reading' },
];

/** Integration + Codex fake. Wraps the harness fetch, so it is registered after it. */
function fakeBackend({ A, B, quote }) {
  // The harness origin is not a secure context; production (127.0.0.1) has crypto.randomUUID.
  if (!crypto.randomUUID) crypto.randomUUID = () => '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, c =>
    (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16));
  const inner = window.fetch;
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fake = window.__fake = { appQueue: [], appResults: [], starts: [], memory: [], runs: new Map(), folders: [], moves: [] };
  const turnOutputs = [
    `Analog evidence 〔《${A}》p.2‖${quote}〕 and an invented quote 〔《${A}》p.2‖this sentence is not in the paper〕`
      + ` plus an unread page 〔《${A}》p.3〕. Web: [Example source](https://example.com/analog).`,
    'Second turn without web.',
  ];
  function events(run) {
    const out = [];
    const at = run.startedAt;
    const push = (type, data) => out.push({ seq: out.length + 1, type, runId: run.runId, at: at + out.length * 400, data });
    if (run.polls >= 1) push('progress', { tool: 'prt_read_pages', status: 'running', itemId: 'item_read', args: { paperId: A, fromPage: 2, toPage: 2 } });
    if (run.polls >= 2) {
      push('progress', { tool: 'prt_read_pages', status: 'completed', itemId: 'item_read', args: { paperId: A, fromPage: 2, toPage: 2 },
        summary: { count: 1, truncated: false, pages: [{ paperId: A, pdfPage: 2 }] } });
      push('progress', { tool: 'prt_search_web', status: 'completed', itemId: 'item_web', args: { query: 'analog' },
        summary: { count: 1, sources: [{ title: 'Example source title', url: 'https://example.com/analog' }] } });
      push('reasoning', { itemId: 'item_think', text: '**Plan** read page two' });
    }
    return out;
  }
  window.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    if (url.pathname === '/api/attachment' && init.method === 'POST') {
      return json({ id: crypto.randomUUID().replaceAll('-', '') });
    }
    const body = init.body ? JSON.parse(init.body) : {};
    if (url.pathname === '/api/config') return json({ hasApiKey: true, model: 'synthetic', stream: true, autoTranslate: false, idleMs: 120000,
      longTermMemory: 'PREFERENCE_MARKER explain like a beginner' });
    if (url.pathname === '/api/web-search') return json({ results: [{ title: 'Analog web result', url: 'https://example.com/analog', snippet: 'analog snippet' }] });
    if (url.pathname === '/api/folders' && init.method === 'POST') {
      const path = [url.searchParams.get('parent'), url.searchParams.get('name')].filter(Boolean).join('/');
      fake.folders.push(path); return json({ path });
    }
    if (url.pathname === '/api/chat' && /后台学习记忆提取器/.test(JSON.stringify(body.messages?.[0] || ''))) fake.memory.push(body);
    if (url.pathname.startsWith('/api/integration/')) {
      const route = url.pathname.slice('/api/integration/'.length);
      if (route === 'call' && body.method === 'status') return json({ libraryId: 'lib_fake', migrationEnabled: true });
      if (route === 'worker/bootstrap') return json({ native: true });
      if (route === 'window/poll') return json({ command: null, changed: null, appCall: fake.appQueue.shift() || null });
      if (route === 'window/app-result') { fake.appResults.push(body); return json({ ok: true }); }
      if (route === 'conversation') return json({ conversationId: body.conversationId, provider: 'codex', model: '', paperIds: '*', revision: 1 });
      if (route === 'call') return json({ items: [], revision: 0 });
      return json({});
    }
    if (url.pathname === '/api/codex/call') {
      const { method, params } = body;
      if (method === 'status') return json({ activeSessions: 0 });
      if (method === 'start') {
        fake.starts.push(params);
        const run = { runId: `run_${fake.starts.length}`, requestId: params.requestId, conversationId: params.conversationId,
          status: 'running', output: '', polls: 0, startedAt: Date.now(), index: fake.starts.length - 1 };
        fake.runs.set(run.runId, run);
        return json({ runId: run.runId, requestId: run.requestId, status: run.status, output: '' });
      }
      if (method === 'cancel') return json({ ok: true });
      if (method === 'events') {
        const run = params.runId ? fake.runs.get(params.runId) : [...fake.runs.values()].filter(row => row.conversationId === params.conversationId).at(-1);
        if (!run) return json({ run: null, events: [], after: 0 });
        if (params.after !== undefined && run.status === 'running') {
          run.polls++;
          if (run.index === 0 && run.polls === 2) fake.appQueue.push({ callId: 'call_discover', tool: 'prt_discover_papers',
            args: { query: 'analog', useWeb: false }, deadlineAt: Date.now() + 90000,
            access: { paperIds: '*', capabilities: ['read'], internal: true, conversationId: run.conversationId } });
          const discovered = run.index !== 0 || fake.appResults.some(row => row.callId === 'call_discover');
          if (run.polls >= 3 && discovered) { run.status = 'completed'; run.output = turnOutputs[run.index] || 'done'; }
        }
        const all = run.index === 0 ? events(run) : [];
        return json({ run: { runId: run.runId, requestId: run.requestId, status: run.status, output: run.output },
          events: all.filter(event => event.seq > (params.after || 0)), after: all.length });
      }
      return json({});
    }
    return inner(input, init);
  };
}

await withChatHarness({ tag: 'codex-app-tools', papers }, async h => {
  const { page, pass } = h;
  await page.evaluateOnNewDocument(fakeBackend, { A, B, quote: `${MA(2)} SHAREDKEY` });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__ctx?.integration?.executeAppTool && __state.papers.length === 2, { timeout: 30000 });
  await h.open(A);
  const run = (tool, args, access) => page.evaluate((appCall) => __ctx.integration.executeAppTool(appCall),
    { callId: 'direct', tool, args, deadlineAt: Date.now() + 45000, access });
  const onlyA = { paperIds: [A], capabilities: ['read'], internal: false, conversationId: null };

  /* ── executor ── */
  const read = await run('prt_read_pages', { paperId: A, fromPage: 2, toPage: 3 }, onlyA);
  assert.equal(read.ok, true, JSON.stringify(read));
  assert.deepEqual(read.value.pages.map(row => row.pdfPage), [2, 3]);
  assert(read.value.pages[0].text.includes(MA(2)), read.value.pages[0].text);
  assert.equal(read.value.pageCount, 4); assert.equal(read.value.documentRevision, 'rev_a');
  pass('prt_read_pages reads the exact paper pages through PDF.js');
  const denied = await run('prt_read_pages', { paperId: B, fromPage: 1 }, onlyA);
  assert.equal(denied.ok, false); assert.equal(denied.error.code, 'permission_denied');
  assert.equal((await run('prt_read_pages', { paperId: A, fromPage: 9 }, onlyA)).error.code, 'page_out_of_range');
  pass('papers outside access.paperIds are denied; out-of-range pages are reported');
  const text = await run('prt_search_library_text', { query: 'SHAREDKEY' }, onlyA);
  assert.equal(text.ok, true, JSON.stringify(text));
  assert(text.value.hits.length > 0 && text.value.hits.every(hit => hit.paperId === A), JSON.stringify(text.value));
  assert.equal(text.value.papersTotal, 1);
  const everything = await run('prt_search_library_text', { query: 'SHAREDKEY' }, { ...onlyA, paperIds: '*' });
  assert.deepEqual([...new Set(everything.value.hits.map(hit => hit.paperId))].sort(), [A, B].sort());
  pass('library text search only scans and reports authorized papers');
  const inPaper = await run('prt_search_in_paper', { paperId: A, query: MA(3) }, onlyA);
  assert.deepEqual(inPaper.value.hits.map(hit => hit.page), [3]);
  const outline = await run('prt_get_outline', { paperId: A }, onlyA);
  assert.equal(outline.ok, true, JSON.stringify(outline)); assert.equal(outline.value.pageCount, 4); assert.deepEqual(outline.value.outline, []);
  pass('in-paper search and PDF outline work');
  const folders = await run('prt_list_folders', {}, { ...onlyA, paperIds: '*' });
  assert.deepEqual(folders.value.folders, [{ path: '', paperCount: 1 }, { path: 'Reading', paperCount: 1 }]);
  const writeDenied = await run('prt_create_folder', { path: 'New/Sub' }, { ...onlyA, paperIds: '*' });
  assert.equal(writeDenied.error.code, 'permission_denied');
  const created = await run('prt_create_folder', { path: 'New/Sub' }, { paperIds: '*', capabilities: ['read', 'library:write'] });
  assert.equal(created.ok, true, JSON.stringify(created)); assert.equal(created.value.path, 'New/Sub');
  assert.deepEqual(await page.evaluate(() => __fake.folders), ['New', 'New/Sub']);
  pass('folder writes require library:write and create each missing level');
  const memory = await run('prt_read_memory', { topic: 'analog' }, onlyA);
  assert.equal(memory.ok, true, JSON.stringify(memory)); assert(Array.isArray(memory.value.items));
  const web = await run('prt_search_web', { query: 'analog' }, onlyA);
  assert.equal(web.ok, true); assert.equal(web.value.results[0].url, 'https://example.com/analog');
  assert.equal((await run('prt_get_selection', {}, onlyA)).value.text, null);
  assert.equal((await run('prt_no_such_tool', {}, onlyA)).error.code, 'tool_unknown');
  pass('memory, web search, selection and unknown tools return real results/errors');

  /* ── relay through the window poll loop ── */
  await page.evaluate(id => __fake.appQueue.push({ callId: 'call_relay', tool: 'prt_read_pages', args: { paperId: id, fromPage: 1 },
    deadlineAt: Date.now() + 45000, access: { paperIds: [id], capabilities: ['read'], internal: false, conversationId: null } }), A);
  await page.waitForFunction(() => __fake.appResults.some(row => row.callId === 'call_relay'), { timeout: 15000 });
  const relayed = await page.evaluate(() => __fake.appResults.find(row => row.callId === 'call_relay'));
  assert.equal(relayed.ok, true); assert.equal(relayed.windowId, await page.evaluate(() => __ctx.windowId));
  assert(relayed.value.pages[0].text.includes(MA(1)));
  pass('window loop executes appCall and posts window/app-result with windowId');

  /* ── Codex answer pipeline ── */
  await page.evaluate(() => { __ctx.setCitationDisplay('section'); __ctx.setPanelVisible('chat', true); __ctx.setScopeRange('paper-web');
    const input = document.querySelector('#chatInput'); input.value = 'What does the analog paper say on page two?';
    input.dispatchEvent(new Event('input', { bubbles: true })); window.__codexSend = __ctx.send(); });
  await page.waitForFunction(() => document.querySelector('.msg .codex-timeline[data-running="true"]'), { timeout: 15000 });
  pass('running Codex turn shows the live timeline');
  await page.evaluate(() => window.__codexSend);
  await h.idle();
  const start = await page.evaluate(() => __fake.starts[0]);
  assert.equal(start.webSearch, true);
  assert(!start.text.includes('prt_search_web'));
  assert.match(start.text, /web search allowed/); assert.match(start.text, /PREFERENCE_MARKER/);
  assert.match(start.text, new RegExp(`paperId=${A}`));
  pass('turn text carries reader state, web-search state and user preferences');
  const answer = await page.evaluate(() => {
    const root = [...document.querySelectorAll('[data-block="chat"] .msg.assistant')].find(node => node.__sessionRecord?.codex?.runId === 'run_1');
    const refs = [...root.querySelectorAll('.text .citation-sources .other-paper-ref')].map(node => ({ paper: node.dataset.paper, page: node.dataset.page,
      fragment: node.dataset.fragment || '', unverified: node.dataset.unverified === '1', label: node.textContent }));
    const quotes = [...root.querySelectorAll('.text .citation-quote-link')].map(node => ({ paper: node.dataset.paper, page: node.dataset.page, text: node.textContent }));
    const unverifiedQuotes = [...root.querySelectorAll('.text .quote-unverified')].map(node => node.textContent);
    return { refs, quotes, unverifiedQuotes, timeline: root.querySelector('.codex-timeline')?.dataset.running, summary: root.querySelector('.codex-timeline-summary')?.textContent,
      sources: [...root.querySelectorAll('.source-details a')].map(a => ({ href: a.href, text: a.textContent })),
      discovery: !!root.querySelector('.paper-discovery'), record: root.__sessionRecord };
  });
  // Same-page references share one source button (the verified one wins); quotes stay inline.
  assert.deepEqual(answer.refs.map(ref => [ref.paper, ref.page, ref.unverified]), [[A, '2', false], [A, '3', true]], JSON.stringify(answer.refs));
  assert.equal(answer.refs[0].fragment, `${MA(2)} SHAREDKEY`);
  assert(answer.refs.every(ref => ref.label.includes('analog')), 'paperId citations display the paper title');
  assert.deepEqual(answer.quotes, [{ paper: A, page: '2', text: `${MA(2)} SHAREDKEY` }], 'only the verified quote is a highlight link');
  assert.deepEqual(answer.unverifiedQuotes, ['this sentence is not in the paper']);
  pass('paperId citations resolve; invented quote and unread page render as unverified');
  assert.equal(answer.timeline, 'false'); assert.match(answer.summary || '', /2/);
  assert.deepEqual(answer.sources, [{ href: 'https://example.com/analog', text: 'Example source title' }]);
  assert(answer.discovery, 'relayed prt_discover_papers publishes discovery cards into the running answer');
  assert(answer.record.discoveries?.length >= 1 && answer.record.codex.audit.papers.length === 3);
  pass('finished answer: collapsed timeline, source card, discovery card, saved audit');
  await page.waitForFunction(() => __fake.memory.length > 0, { timeout: 10000 });
  pass('memory extraction is scheduled after the Codex answer');

  /* ── navigation from the answer and the timeline ── */
  // Paper B sits in another folder (another conversation), so navigate away inside A, then follow the citation.
  await page.evaluate(() => __ctx.jumpToPageWithHistory(4, { smooth: false }));
  await page.evaluate(() => { window.__highlights = []; const original = __viewer.highlightQuote.bind(__viewer);
    __viewer.highlightQuote = (page, fragment, ...rest) => { __highlights.push({ doc: __state.viewerDocId, page, fragment }); return original(page, fragment, ...rest); }; });
  await page.evaluate(() => [...document.querySelectorAll('[data-block="chat"] .msg.assistant .text .citation-quote-link')].at(-1).click());
  await page.waitForFunction(() => window.__highlights.length > 0, { timeout: 15000 });
  assert.deepEqual(await page.evaluate(() => __highlights[0]), { doc: A, page: 2, fragment: `${MA(2)} SHAREDKEY` });
  pass('clicking a paperId citation opens that paper at the page');
  await page.evaluate(id => document.dispatchEvent(new CustomEvent('prt:open-paper-page', { detail: { paperId: id, pdfPage: 3 } })), B);
  await page.waitForFunction(id => __state.viewerDocId === id && __viewer.current === 3, { timeout: 15000 }, B);
  pass('prt:open-paper-page opens the paper and page');
  await h.open(A);

  /* ── web search turned off in this conversation ── */
  const conversationId = answer.record.codex.conversationId;
  await page.evaluate(() => { __ctx.setScopeRange('current');
    const input = document.querySelector('#chatInput'); input.value = 'Now without web please.';
    input.dispatchEvent(new Event('input', { bubbles: true })); return __ctx.send(); });
  await h.idle();
  assert.match(await page.evaluate(() => __fake.starts[1].text), /web search turned off/);
  assert.equal(await page.evaluate(() => __fake.starts[1].webSearch), false);
  const internalOff = await run('prt_search_web', { query: 'analog' }, { paperIds: '*', capabilities: ['read'], internal: true, conversationId });
  assert.equal(internalOff.error?.code, 'web_search_off', JSON.stringify(internalOff));
  const onlineOff = await run('prt_discover_papers', { query: 'analog' }, { paperIds: '*', capabilities: ['read'], internal: true, conversationId });
  assert.equal(onlineOff.error?.code, 'web_search_off');
  const localOnly = await run('prt_discover_papers', { query: 'analog', useWeb: false }, { paperIds: [A], capabilities: ['read'], internal: true, conversationId });
  assert.equal(localOnly.ok, true, JSON.stringify(localOnly));
  assert(localOnly.value.local.matches.every(row => row.paperId === A));
  assert.equal((await run('prt_search_web', { query: 'analog' }, { paperIds: '*', capabilities: ['read'], internal: false, conversationId: null })).ok, true);
  pass('in-app conversation with web off refuses web search/online discovery; external calls stay allowed');

  /* ── restore renders the same way ── */
  const sid = await page.evaluate(() => __ctx.activeSession);
  await page.evaluate(() => __ctx.newSession({ silent: true }));
  await page.evaluate(id => __ctx.switchSession(id, { force: true }), sid);
  await page.waitForFunction(() => document.querySelectorAll('.msg.assistant .codex-timeline').length >= 1
    && document.querySelector('.msg.assistant .text .citation-sources .other-paper-ref'), { timeout: 15000 });
  const restored = await page.evaluate(() => {
    const root = [...document.querySelectorAll('.msg.assistant')].find(node => node.querySelector('.other-paper-ref'));
    return { refs: [...root.querySelectorAll('.text .citation-sources .other-paper-ref')].map(node => node.dataset.unverified === '1'),
      quotes: root.querySelectorAll('.text .citation-quote-link').length,
      sources: root.querySelectorAll('.source-details a').length, discovery: !!root.querySelector('.paper-discovery'),
      timeline: root.querySelector('.codex-timeline')?.dataset.running };
  });
  assert.deepEqual(restored.refs, [false, true], JSON.stringify(restored)); assert.equal(restored.quotes, 1);
  assert.equal(restored.sources, 1); assert(restored.discovery); assert.equal(restored.timeline, 'false');
  pass('restored Codex answer keeps verification, sources, discovery and timeline');

  const jpeg = await page.evaluate(() => document.createElement('canvas').toDataURL('image/jpeg'));
  const selectedFile = path.join(h.scratch, 'sample.jpg');
  await writeFile(selectedFile, Buffer.from(jpeg.split(',')[1], 'base64'));
  const chooser = page.waitForFileChooser();
  // An idle composer rests as a pill; its toolbar buttons stay clickable (composer-collapse.js).
  await page.click('#chatImageBtn');
  await (await chooser).accept([selectedFile]);
  await page.waitForFunction(() => __state.attachments.some(item => item.label === 'sample.jpg'));
  assert.equal(await page.evaluate(() => __state.attachments.find(item => item.label === 'sample.jpg').dataUrl), jpeg);
  await page.click('#attachRow .at-x');
  pass('reader file picker attaches the original JPEG and the image can be removed');

  await page.evaluate(() => __ctx.openAgentWorkspace({ landing: true }));
  await page.waitForSelector('body.agent-full #chatImageBtn', { visible: true });
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    window.__pastedImage = canvas.toDataURL('image/png');
    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    const transfer = new DataTransfer();
    transfer.items.add(new File([blob], 'clipboard.png', { type: 'image/png' }));
    const input = document.querySelector('#chatInput');
    input.value = 'Read this pasted image';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, cancelable: true, bubbles: true }));
    await __ctx.send();
  });
  assert.deepEqual(await page.evaluate(() => __fake.starts.at(-1).images), [{ url: await page.evaluate(() => __pastedImage) }]);
  pass('full-screen paste followed immediately by Send passes the original PNG to Codex');
});

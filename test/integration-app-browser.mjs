/** Isolated production HTTP + real PDF.js worker. No user library or model calls. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import { callConnection } from '../integration/connection-service.js';

const repo = path.resolve(import.meta.dirname, '..');
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'prt-integration-wire-'));
const dirs = Object.fromEntries(['data', 'papers', 'settings'].map(name => [name, path.join(root, name)]));
for (const directory of Object.values(dirs)) await fs.mkdir(directory);
function pdf(text) {
  const stream = `BT /F1 24 Tf 50 100 Td (${text}) Tj ET\n1 0 0 rg 100 200 200 100 re f`;
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let out = '%PDF-1.4\n'; const offsets = [0];
  objects.forEach((value, i) => { offsets.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${value}\nendobj\n`; });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out;
}
await fs.writeFile(path.join(dirs.papers, 'wire.pdf'), pdf('Verified production worker'));
const reservation = net.createServer(); await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve));
const port = reservation.address().port; await new Promise(resolve => reservation.close(resolve));
const base = `http://127.0.0.1:${port}`, token = 'e'.repeat(64);
// Inject the protocol fixture only in this test process. Production entrypoints
// do not gain an arbitrary executable or fixture-mode HTTP option.
const bootstrap = `const runtime = require(${JSON.stringify(path.join(repo, 'integration/codex-runtime'))});
runtime.CodexRuntime = class extends runtime.CodexRuntime {
  constructor(options) { super({...options, executable:process.execPath, executableArgs:[${JSON.stringify(path.join(repo, 'test/codex-runtime.mjs'))}, '--fixture']}); }
  setBridgeConfig(id, config) { return super.setBridgeConfig(id, {...config, env:{...config.env, PRT_FIXTURE_GRANT:'fixture-grant'}}); }
};`;
const preload = path.join(root, 'fixture-bootstrap.cjs'); await fs.writeFile(preload, bootstrap);
const processHandle = spawn(process.execPath, ['--require', preload, path.join(repo, 'server.js')], { cwd: repo, windowsHide: true,
  env: { ...process.env, PORT: String(port), PRT_DATA_DIR: dirs.data, PRT_PAPERS_DIR: dirs.papers, PRT_INTEGRATION_SETTINGS_DIR: dirs.settings,
    PRT_API_TOKEN: token, NO_OPEN: '1', PRT_REQUIRE_TOKEN: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; processHandle.stdout.on('data', data => log += data); processHandle.stderr.on('data', data => log += data);
const headers = { 'X-PRT-Token': token, Origin: base, 'Content-Type': 'application/json' };
async function raw(route, value, extra = {}) {
  const result = await fetch(base + route, { method: value === undefined ? 'GET' : 'POST', headers: { ...headers, ...extra },
    ...(value === undefined ? {} : { body: JSON.stringify(value) }), signal: AbortSignal.timeout(60000) });
  return { status: result.status, value: await result.json() };
}
async function request(route, value) {
  const result = await raw(route, value); assert.equal(result.status, 200, JSON.stringify(result.value)); return result.value;
}
const call = (method, params = {}) => request('/api/integration/call', { method, params });
let browser;
try {
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(base + '/api/health', { headers })).ok) break; } catch {}
    if (processHandle.exitCode !== null) throw new Error(log);
    if (i === 99) throw new Error('Server failed to start: ' + log);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const initial = await call('status');
  assert.equal(initial.migrationEnabled, false);
  assert.equal((await raw('/api/integration/call', { method: 'status', params: {} }, { Origin: 'http://127.0.0.1:1' })).status, 403);
  const papers = await request('/api/papers'); const paper = papers.papers[0];
  assert.match(paper.paperId, /^paper_[a-f0-9]{32}$/);
  assert.match(paper.url, /paperId=.*documentRevision=/);
  const blank = await request('/api/integration/conversation', { action: 'get', conversationId: 'fixture-chat' });
  assert.equal(blank.provider, 'local');
  const configured = await request('/api/integration/conversation', { action: 'configure', conversationId: 'fixture-chat', provider: 'codex', model: '', paperIds: [paper.paperId], expectedRevision: 0 });
  assert.equal(configured.revision, 1);
  assert.equal((await raw('/api/integration/conversation', { action: 'configure', conversationId: 'fixture-chat', provider: 'local', model: '', paperIds: [], expectedRevision: 0 })).status, 409);
  const preview = await call('preview_migration'); await call('enable_migration', { digest: preview.digest });
  const identity = { paperId: paper.paperId, documentRevision: paper.documentRevision };
  const item = { id: 'wire-note', page: 1, rects: [], text: 'fixture', note: 'saved once', ts: 1 };
  const mutation = { ...identity, noteId: item.id, item, operationId: 'wire-operation' };
  const receipt = await call('prt_create_note', mutation);
  assert.deepEqual(await call('prt_create_note', mutation), receipt);
  assert.equal((await call('prt_list_notes', identity)).items.length, 1);
  assert.equal((await raw('/api/notes?doc=' + paper.paperId, { items: [] })).status, 409);
  assert.equal((await request('/api/papers')).papers[0].docId, paper.paperId);
  const grant = await request('/api/integration/connections/pair', { paperIds: [paper.paperId], capabilities: ['read', 'window:control'] });
  const remote = (method, params) => callConnection({ libraryId: initial.libraryId, connectionId: grant.connectionId, root: dirs.settings, method, params });
  assert.equal((await remote('prt_get_status', {})).connected, true);
  const worker = await request('/api/integration/worker/bootstrap', {});
  const candidates = [process.env.CHROME, 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].filter(Boolean);
  let executablePath;
  for (const candidate of candidates) try { await fs.access(candidate); executablePath = candidate; break; } catch {}
  assert(executablePath, 'Chromium browser must be installed for production PDF test');
  browser = await puppeteer.launch({ executablePath, headless: true, args: ['--disable-gpu'] });
  const page = await browser.newPage(); const errors = [];
  page.on('pageerror', failure => errors.push(failure.message));
  await page.goto(worker.url, { waitUntil: 'domcontentloaded' });
  const text = await remote('prt_read_page_text', { ...identity, pdfPage: 1 });
  assert.equal(text.status, 'completed', JSON.stringify({ text, errors }));
  assert.match(text.text, /Verified production worker/);
  const image = await remote('prt_render_page_image', { ...identity, pdfPage: 1, maxDim: 1200 });
  assert.equal(image.status, 'completed', JSON.stringify({ image, errors }));
  assert.equal(image.image.mimeType, 'image/jpeg'); assert.equal(image.height, 1200);
  assert.equal((await remote('prt_resolve_evidence', { evidenceId: image.evidenceId })).documentRevision, identity.documentRevision);
  const reader = await browser.newPage();
  reader.on('pageerror', failure => errors.push('reader: ' + failure.message));
  reader.on('dialog', dialog => dialog.type() === 'beforeunload' ? dialog.accept() : dialog.dismiss());
  await reader.evaluateOnNewDocument(() => { localStorage.setItem('reader.locale', 'zh-CN'); });
  await reader.goto(base, { waitUntil: 'domcontentloaded' });
  await reader.waitForFunction(() => !!window.__ctx?.integration, { timeout: 20000 });
  await reader.evaluate(async () => { await window.__ctx.openDoc(window.__state.papers[0]); });
  await reader.waitForFunction(() => window.__ctx.integration.context().paperId && window.__viewer?.current === 1);
  let view;
  for (let i = 0; i < 20; i++) {
    view = (await remote('prt_get_context', {})).windows.find(row => row.paperId === paper.paperId);
    if (view) break;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  assert(view, 'real reader reports its displayed paper');
  const moved = await remote('prt_navigate', { ...identity, windowId: view.windowId, tabId: view.tabId, viewRevision: view.viewRevision, pdfPage: 1 });
  assert.equal(moved.status, 'applied', JSON.stringify(moved));
  const staleContext = await remote('prt_navigate', { ...identity, windowId: view.windowId, tabId: view.tabId, viewRevision: view.viewRevision - 1, pdfPage: 1 });
  assert.equal(staleContext.status, 'conflict');
  const otherReader = await browser.newPage();
  await otherReader.goto(base + '/?readerWindow=wire-second', { waitUntil: 'domcontentloaded' });
  await otherReader.waitForFunction(() => !!window.__ctx?.integration, { timeout: 20000 });
  await otherReader.evaluate(async () => { await window.__ctx.openDoc(window.__state.papers[0]); });
  const externalNote = { id: 'another-note', page: 1, rects: [], text: 'concurrent', note: 'visible in both windows', ts: 2 };
  await call('prt_create_note', { ...identity, noteId: externalNote.id, item: externalNote, operationId: 'concurrent-write' });
  for (const tab of [reader, otherReader]) {
    try { await tab.waitForFunction(() => window.__state.highlights.some(row => row.id === 'another-note'), { timeout: 5000, polling: 100 }); }
    catch (failure) {
      console.error('Note propagation diagnostic', await tab.evaluate(async () => ({ doc: window.__state.doc, ids: window.__state.highlights.map(row => row.id),
        context: window.__ctx.integration.context(), poll: await (await fetch('/api/integration/window/poll', { method: 'POST',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(window.__ctx.integration.context()) })).json() })), errors);
      throw failure;
    }
  }
  const viewBefore = await reader.evaluate(() => window.__ctx.integration.context());
  const plan = await call('prt_plan_library_change', { ...identity, locationRevision: paper.locationRevision, action: 'rename', destinationPath: 'renamed.pdf' });
  await call('approve_library_change', { planId: plan.planId, digest: plan.digest });
  await call('prt_apply_library_change', { planId: plan.planId, digest: plan.digest, operationId: 'rename-visible' });
  for (const tab of [reader, otherReader]) {
    await tab.waitForFunction(() => window.__state.doc?.path === 'renamed.pdf', { timeout: 5000, polling: 100 });
    const shown = await tab.evaluate(() => ({ doc: window.__state.doc, context: window.__ctx.integration.context(),
      text: document.querySelector('#docName').textContent }));
    assert.equal(shown.doc.paperId, identity.paperId);
    assert.equal(shown.doc.documentRevision, identity.documentRevision);
    assert.match(shown.doc.url, /paperId=.*documentRevision=/);
    assert.equal(shown.text, 'renamed.pdf');
  }
  assert.equal((await reader.evaluate(() => window.__ctx.integration.context())).viewRevision, viewBefore.viewRevision);
  // Stored Codex ownership remains attached to the exact conversation entry.
  await request('/api/session?doc=' + paper.paperId + '&sid=wirecodex', { entries: [{ id: 'entry-codex', kind: 'assistant', block: 'chat',
    status: 'stopped', text: 'durable result', codex: { conversationId: 'fixture-chat', runId: 'run_fixture', requestId: 'send_fixture', status: 'interrupted', events: [] } }] });
  assert.equal((await request('/api/session?doc=' + paper.paperId + '&sid=wirecodex')).entries[0].codex.runId, 'run_fixture');
  const localModelCalls = [];
  const codexStarts = [];
  await reader.bringToFront(); // Headless Chromium pauses animation frames in background tabs.
  reader.on('request', req => {
    if (/\/api\/(?:chat|translate|explain)(?:\?|$)/.test(req.url())) localModelCalls.push(req.url());
    if (req.url().endsWith('/api/codex/call') && req.postData()) {
      try { const body = JSON.parse(req.postData()); if (body.method === 'start') codexStarts.push(body.params.requestId); } catch {}
    }
  });
  await reader.evaluate(async () => { window.__ctx.setPanelVisible('chat', true); await window.__ctx.newSession({ silent: true }); });
  const conversation = await reader.evaluate(() => window.__ctx.integration.getConversation());
  // Codex was already chosen for fixture-chat in this library, so a new conversation keeps Codex.
  assert.equal(conversation.provider, 'codex', 'a new conversation keeps the last chosen connection');
  assert.deepEqual(await reader.$$eval('[data-agent-name]', nodes => [...new Set(nodes.map(node => node.textContent))]),
    [await reader.evaluate(() => window.__ctx.agentWorkspaceState().name)]);
  await reader.evaluate(() => { localStorage.removeItem('reader.settings.pane'); document.querySelector('#settingsBtn').click(); });
  await reader.waitForFunction(() => [...document.querySelectorAll('#settingsPaneCodex select')]
    .some(select => [...select.options].some(option => option.value === 'codex')), { polling: 100, timeout: 10000 });
  await reader.evaluate(() => {
    const provider = [...document.querySelectorAll('#settingsPaneCodex select')].find(select => [...select.options].some(option => option.value === 'codex'));
    provider.value = 'codex'; provider.dispatchEvent(new Event('change', { bubbles: true }));
    const paper = [...document.querySelectorAll('#settingsPaneCodex input[type="checkbox"]')]
      .find(input => !input.closest('[hidden]') && input.parentElement.textContent.includes('renamed.pdf'));
    if (!paper) throw new Error('Current conversation paper selector is missing');
    if (!paper.checked) paper.click();
    document.querySelector('#saveSettings').click();
  });
  await reader.waitForFunction(() => document.querySelector('#settingsModal').classList.contains('hidden'), { polling: 100, timeout: 10000 });
  assert.equal((await reader.evaluate(() => window.__ctx.integration.getConversation())).provider, 'codex');
  async function sendInReader(message) {
    await reader.evaluate(async text => {
      const input = document.querySelector('#chatInput'); input.value = text; input.dispatchEvent(new Event('input', { bubbles: true }));
      await window.__ctx.send(); await window.__ctx.saveSessionNow();
    }, message);
    return reader.evaluate(() => window.__state.sessionEntries.filter(row => row.codex).at(-1));
  }
  const firstAnswer = await sendInReader('Verify the Codex provider from the actual conversation composer.');
  if (!firstAnswer?.codex.runId) console.error('Composer diagnostic', { configured: conversation, current: await reader.evaluate(async () => ({
    conversation: await window.__ctx.integration.getConversation(), entries: window.__state.sessionEntries, busy: window.__state.busy,
    input: document.querySelector('#chatInput').value, text: document.querySelector('#aiArea')?.textContent.slice(-1000) })), errors });
  assert(firstAnswer?.codex.runId, 'Codex composer must create a durable run in the configured conversation');
  assert.equal(firstAnswer.text, 'first result'); assert.equal(firstAnswer.status, 'complete');
  // Choosing Codex for a new conversation grants the whole library; Codex decides what to read.
  assert.equal((await request('/api/integration/conversation', { action: 'get', conversationId: conversation.id })).paperIds, '*');
  // Once chosen, Codex and its model stay the default for later conversations instead of reverting.
  const afterChoice = await request('/api/integration/conversation', { action: 'get', conversationId: 'browser-next-conversation' });
  assert.deepEqual([afterChoice.provider, afterChoice.paperIds, afterChoice.revision], ['codex', '*', 0],
    'a new conversation keeps the chosen connection');
  const nextAnswer = await sendInReader('Continue the same conversation.');
  assert.equal(nextAnswer.codex.conversationId, conversation.id); assert.equal(nextAnswer.text, 'continued');
  await reader.evaluate(() => {
    const input = document.querySelector('#chatInput'); input.value = 'cancel before started'; input.dispatchEvent(new Event('input', { bubbles: true }));
    window.__pendingCancelCheck = window.__ctx.send();
  });
  await reader.waitForFunction(() => {
    const row = window.__state.sessionEntries.filter(row => row.codex).at(-1);
    return window.__state.busy && row?.codex.runId && ['queued', 'starting', 'running'].includes(row.codex.status);
  }, { polling: 10, timeout: 10000 });
  await reader.evaluate(() => document.querySelector('#stopBtn').click());
  await reader.evaluate(() => window.__pendingCancelCheck);
  const interrupted = await reader.evaluate(() => window.__state.sessionEntries.filter(row => row.codex).at(-1));
  assert.equal(interrupted.codex.status, 'interrupted');
  await reader.evaluate(id => {
    const root = [...document.querySelectorAll('*')].find(node => node.__sessionRecord?.id === id);
    const retry = [...root.querySelectorAll('.acts button')].find(button => button.textContent === '重新生成');
    if (!retry) throw new Error('Stopped Codex turn has no retry action');
    retry.click();
  }, interrupted.id);
  await reader.waitForFunction(previous => {
    const row = window.__state.sessionEntries.filter(row => row.codex).at(-1);
    return row?.codex.requestId !== previous && row?.codex.status === 'completed' && !window.__state.busy;
  }, { polling: 100, timeout: 15000 }, interrupted.codex.requestId);
  await reader.reload({ waitUntil: 'domcontentloaded' });
  await reader.waitForFunction(() => !!window.__ctx?.integration, { timeout: 15000, polling: 100 });
  await reader.evaluate(async sid => {
    await window.__ctx.openDoc(window.__state.papers[0]); window.__ctx.setPanelVisible('chat', true);
    await window.__ctx.switchSession(sid, { force: true });
  }, conversation.id.slice('chat_'.length));
  await reader.waitForFunction(() => window.__state?.sessionEntries?.some(row => row.codex && row.text === 'continued'), { timeout: 15000, polling: 100 });
  assert.equal(localModelCalls.length, 0, 'Codex conversations must not trigger an extra prt model');
  await reader.evaluate(() => window.__ctx.newSession({ silent: true }));
  const lostConversation = await reader.evaluate(() => window.__ctx.integration.getConversation());
  await request('/api/integration/conversation', { action: 'configure', conversationId: lostConversation.id,
    provider: 'codex', model: '', paperIds: [paper.paperId], expectedRevision: lostConversation.revision });
  const startsBeforeLoss = codexStarts.length;
  await reader.evaluate(() => {
    const original = window.fetch.bind(window);
    window.fetch = async (resource, init) => {
      if (String(resource).endsWith('/api/codex/call') && JSON.parse(init?.body || '{}').method === 'start') {
        window.fetch = original;
        const reply = await original(resource, init); await reply.clone().text();
        throw new TypeError('Simulated lost start acknowledgement');
      }
      return original(resource, init);
    };
  });
  const lostAnswer = await sendInReader('Recover this accepted turn without sending it twice.');
  assert(lostAnswer.codex.requestId); assert.equal(lostAnswer.codex.runId, undefined);
  assert.equal(codexStarts.length, startsBeforeLoss + 1);
  for (let attempt = 0; ; attempt++) {
    const state = await request('/api/codex/call', { method: 'events', params: { conversationId: lostConversation.id } });
    const runtime = await request('/api/codex/call', { method: 'status' });
    if (state.run?.status === 'completed' && runtime.activeSessions === 0) break;
    assert(attempt < 150, 'accepted first task should finish before the second window sends');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const secondWindowContext = await reader.evaluate(() => window.__ctx.integration.context());
  const laterRun = await request('/api/codex/call', { method: 'start', params: {
    conversationId: lostConversation.id, requestId: 'later_window_request', text: 'Continue from another window',
    context: { libraryId: initial.libraryId, paperIds: [paper.paperId], windowId: secondWindowContext.windowId },
  } });
  assert.notEqual(laterRun.requestId, lostAnswer.codex.requestId);
  await reader.reload({ waitUntil: 'domcontentloaded' });
  await reader.waitForFunction(() => !!window.__ctx?.integration, { polling: 100, timeout: 15000 });
  await reader.evaluate(async sid => {
    await window.__ctx.openDoc(window.__state.papers[0]); window.__ctx.setPanelVisible('chat', true);
    await window.__ctx.switchSession(sid, { force: true });
  }, lostConversation.id.slice('chat_'.length));
  await reader.waitForFunction(requestId => window.__state.sessionEntries.some(row => row.codex?.requestId === requestId
    && row.codex.runId && row.status === 'complete' && row.text === 'first result'),
  { polling: 100, timeout: 15000 }, lostAnswer.codex.requestId);
  assert.equal(codexStarts.length, startsBeforeLoss + 1, 'history recovery must not send the accepted request again');
  await reader.evaluate(async () => { await window.__ctx.openAgentWorkspace({ landing: true }); await window.__ctx.newSession({ silent: true }); });
  const generalConversation = await reader.evaluate(() => window.__ctx.integration.getConversation());
  assert.notEqual(generalConversation.id, conversation.id);
  // After choosing Codex, a new conversation stays on Codex without any further selection.
  assert.equal(generalConversation.provider, 'codex', 'a new conversation keeps the chosen Codex connection');
  // This check exercises a Codex chat with no paper access at all.
  await request('/api/integration/conversation', { action: 'configure', conversationId: generalConversation.id,
    provider: 'codex', model: '', paperIds: [], expectedRevision: generalConversation.revision });
  if (process.argv.includes('--screenshots')) {
    const output = path.join(repo, 'test', 'artifacts', 'codex-integration-evidence');
    await fs.mkdir(output, { recursive: true });
    await reader.setViewport({ width: 1280, height: 840 });
    await new Promise(resolve => setTimeout(resolve, 900));
    await reader.screenshot({ path: path.join(output, 'codex-workspace.png') });
    await reader.evaluate(() => { localStorage.removeItem('reader.settings.pane'); document.querySelector('#settingsBtn').click(); });
    await reader.waitForFunction(() => document.querySelector('.settings-box')?.dataset.settingsPane === 'codex'
      && document.querySelector('#settingsPaneCodex select'), { polling: 100, timeout: 10000 });
    await reader.screenshot({ path: path.join(output, 'codex-settings-full.png') });
    await reader.setViewport({ width: 420, height: 840 });
    await new Promise(resolve => setTimeout(resolve, 300));
    await reader.screenshot({ path: path.join(output, 'codex-settings-narrow.png') });
    await reader.evaluate(() => document.querySelector('#closeSettings').click());
    await reader.setViewport({ width: 1280, height: 840 });
  }
  const generalAnswer = await sendInReader('Have a general conversation without reading any papers.');
  assert(generalAnswer?.codex.runId, 'a general conversation needs no paper grant or second model');
  assert.equal(generalAnswer.status, 'complete');
  assert.deepEqual((await request('/api/integration/conversation', { action: 'get', conversationId: generalConversation.id })).paperIds, []);
  assert.equal(localModelCalls.length, 0, 'general Codex chat must not use a second prt model');
  // Switching the connection of a conversation that already has answers starts a new conversation
  // automatically; the user is not asked to leave settings and create one.
  const answered = await reader.evaluate(() => window.__ctx.integration.getConversation());
  assert.equal(answered.provider, 'codex');
  await reader.evaluate(() => { localStorage.removeItem('reader.settings.pane'); document.querySelector('#settingsBtn').click(); });
  await reader.waitForFunction(() => [...document.querySelectorAll('#settingsPaneCodex select')]
    .some(select => !select.disabled && [...select.options].some(option => option.value === 'codex')), { polling: 100, timeout: 10000 });
  await reader.evaluate(() => {
    const provider = [...document.querySelectorAll('#settingsPaneCodex select')].find(select => [...select.options].some(option => option.value === 'codex'));
    provider.value = 'local'; provider.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('#saveSettings').click();
  });
  await reader.waitForFunction(id => window.__ctx.integration.getConversation().then(info => info.id !== id && info.provider === 'local'),
    { polling: 200, timeout: 15000 }, answered.id);
  const switched = await reader.evaluate(() => window.__ctx.integration.getConversation());
  assert.equal((await request('/api/integration/conversation', { action: 'get', conversationId: answered.id })).provider, 'codex',
    'the answered conversation keeps its own connection');
  assert.equal(switched.revision, 1, 'the new conversation is saved with the chosen connection');
  const workerOrigin = new URL(worker.url).origin;
  assert.notEqual((await fetch(workerOrigin + '/api/config', { signal: AbortSignal.timeout(2000) })).status, 200);
  await fs.writeFile(path.join(dirs.papers, 'renamed.pdf'), pdf('Changed document revision'));
  const stale = await fetch(base + paper.url, { headers }); assert.equal(stale.status, 409);
  const staleEvidence = await remote('prt_resolve_evidence', { evidenceId: image.evidenceId }).catch(error => error);
  assert(staleEvidence instanceof Error);
  await request('/api/integration/connections/revoke', { connectionId: grant.connectionId });
  await assert.rejects(remote('prt_get_status', {}));
  assert.deepEqual(errors, []);
  console.log('PASS production HTTP/MCP, PDF evidence, note/rename propagation, original connection preserved, selectable Codex chat/follow-up/cancel/retry/lost-ack recovery/general chat');
} finally {
  await browser?.close(); processHandle.kill();
  await new Promise(resolve => { if (processHandle.exitCode !== null) resolve(); else { processHandle.once('exit', resolve); setTimeout(resolve, 3000); } });
  await fs.rm(root, { recursive: true, force: true });
}

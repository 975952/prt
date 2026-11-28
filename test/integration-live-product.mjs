/** Explicit live provider acceptance against a temporary library and the production browser reader. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import puppeteer from 'puppeteer-core';
import codex from '../integration/codex-runtime.js';

assert(process.argv.includes('--live'), 'Live provider turns require --live.');
const repo = path.resolve(import.meta.dirname, '..');
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'prt-product-live-'));
const folder = name => path.join(root, name);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const sample = String(randomInt(10000, 100000));
const token = 'a'.repeat(64);
const reportIndex = process.argv.indexOf('--report');
const reportPath = reportIndex < 0 ? null : path.resolve(process.argv[reportIndex + 1]);
const reportFile = reportPath ? await fs.open(reportPath, 'wx') : null;
const report = { startedAt: new Date().toISOString(), provider: null, model: null, runtimeVersion: null, scenarios: [] };
const lifecycleOnly = process.argv.includes('--lifecycle-only');
async function record(name, detail = {}) {
  report.scenarios.push({ name, ...detail, passed: true });
  if (!reportFile) return;
  const body = JSON.stringify(report, null, 2) + '\n';
  await reportFile.truncate(0);
  await reportFile.write(body, 0, 'utf8');
  await reportFile.sync();
}
const display = {
  0: 'abcedf', 1: 'bc', 2: 'abged', 3: 'abgcd', 4: 'fgbc', 5: 'afgcd', 6: 'afgecd', 7: 'abc', 8: 'abcdefg', 9: 'abfgcd',
};
const shapes = { a:[9,67,44,9], b:[52,43,9,24], c:[52,9,9,24], d:[9,0,44,9],
  e:[0,9,9,24], f:[0,43,9,24], g:[9,33,44,9] };
function digits(value) {
  const commands = ['0.09 0.2 0.62 rg'];
  for (const [index, digit] of [...value].entries()) {
    for (const segment of display[digit]) {
      const [x,y,w,h] = shapes[segment];
      commands.push([55 + index * 102 + x * 1.3, 345 + y * 1.9, w * 1.3, h * 1.9].join(' ') + ' re f');
    }
  }
  return commands.join('\n');
}
function pdf(pages) {
  const children = pages.map((_, index) => (4 + index * 2) + ' 0 R').join(' ');
  const items = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [' + children + '] /Count ' + pages.length + ' >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  for (const commands of pages) {
    const stream = items.length + 2;
    items.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 650 800] /Resources << /Font << /F1 3 0 R >> >> /Contents ' + stream + ' 0 R >>');
    items.push('<< /Length ' + Buffer.byteLength(commands) + ' >>\nstream\n' + commands + '\nendstream');
  }
  let out = '%PDF-1.4\n';
  const offsets = [];
  items.forEach((value,index) => { offsets.push(Buffer.byteLength(out)); out += (index + 1) + ' 0 obj\n' + value + '\nendobj\n'; });
  return out + 'xref\n0 ' + (items.length + 1) + '\n0000000000 65535 f \n'
    + offsets.map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('')
    + 'trailer\n<< /Size ' + (items.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + Buffer.byteLength(out) + '\n%%EOF\n';
}
async function availablePort() {
  for (let index = 0; index < 30; index++) {
    const port = randomInt(18000, 39000);
    const server = net.createServer();
    const bound = await new Promise(resolve => {
      server.once('error', () => resolve(false));
      server.listen(port, '127.0.0.1', () => resolve(true));
    });
    if (!bound) continue;
    await new Promise(resolve => server.close(resolve));
    return port;
  }
  throw new Error('No local test port was available.');
}
const line = value => 'BT /F1 18 Tf 32 680 Td (' + value + ') Tj ET';
const external = new codex.CodexRuntime({ storeDir: folder('external'), workingDir: folder('external-work') });
let child, browser, reader, base;
let acknowledged = false;
async function until(label, test, timeout = 240000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await test();
    if (value) return value;
    await sleep(250);
  }
  throw new Error(label + ' timed out');
}
async function startBackend(port) {
  let diagnostics = '';
  let healthStatus = null;
  child = spawn(process.execPath, [path.join(repo, 'server.js')], { cwd: repo, windowsHide: true,
    env: { ...process.env, PORT: String(port), PRT_DATA_DIR: folder('data'), PRT_PAPERS_DIR: folder('papers'),
      PRT_INTEGRATION_SETTINGS_DIR: folder('settings'), PRT_API_TOKEN: token, NO_OPEN: '1', PRT_REQUIRE_TOKEN: '1' },
    stdio: ['ignore', 'pipe', 'pipe'] });
  const capture = data => { diagnostics = (diagnostics + data).slice(-3000); };
  child.stdout.on('data', capture);
  child.stderr.on('data', capture);
  await until('backend start', async () => {
    if (child.exitCode !== null) throw new Error('Production backend exited: ' + child.exitCode + '\n' + diagnostics);
    try {
      const reply = await fetch(base + '/api/health', { headers: { 'X-PRT-Token': token, Origin: base }, signal: AbortSignal.timeout(1000) });
      healthStatus = reply.status;
      await reply.body?.cancel();
      return reply.ok;
    } catch (failure) { healthStatus = failure.cause?.code || failure.name; return false; }
  }, 12000).catch(error => { throw new Error(error.message + ' (' + healthStatus + ')\n' + diagnostics); });
}
async function stopBackend() {
  if (!child || child.exitCode !== null) return;
  const ended = once(child, 'exit');
  child.kill();
  await ended;
}
async function request(path, value) {
  const response = await fetch(base + path, { method: 'POST', headers: { 'X-PRT-Token': token, Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify(value), signal: AbortSignal.timeout(60000) });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error?.code || 'HTTP ' + response.status), { status: response.status });
  return result;
}
const integration = (method, params = {}) => request('/api/integration/call', { method, params });
const api = (method, params = {}) => request('/api/codex/call', { method, params });
async function browserStart() {
  const candidates = [process.env.CHROME, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].filter(Boolean);
  let executablePath;
  for (const candidate of candidates) try { await fs.access(candidate); executablePath = candidate; break; } catch {}
  assert(executablePath, 'A local Chromium browser is required.');
  browser = await puppeteer.launch({ executablePath, headless: true, args: ['--disable-gpu'] });
}
async function openPages(name) {
  await reader?.close();
  reader = await browser.newPage();
  reader.on('dialog', dialog => void dialog.accept());
  await reader.bringToFront();
  await reader.goto(base, { waitUntil: 'domcontentloaded' });
  await reader.waitForFunction(() => window.__ctx?.integration && window.__state?.papers?.length >= 2, { timeout: 20000 });
  await reader.evaluate(async name => { await window.__ctx.openDoc(window.__state.papers.find(paper => paper.path.includes(name))); }, name);
  return reader.waitForFunction(() => window.__ctx.integration.context().paperId && window.__viewer?.current === 1, { timeout: 20000 });
}
async function terminal(call, conversationId, runId) {
  let cursor = 0;
  return until('run ' + conversationId, async () => {
    const snapshot = await call('events', { conversationId });
    for (const event of snapshot.events.filter(item => item.seq > cursor && item.runId === runId && item.type !== 'output')) {
      console.log(conversationId, event.type, event.data?.tool || '', event.status || event.data?.status || '', event.error || '');
    }
    cursor = Math.max(cursor, snapshot.after);
    if (snapshot.run?.runId !== runId || !['completed', 'failed', 'interrupted'].includes(snapshot.run.status)) return false;
    if (snapshot.run.status === 'failed') throw new Error(conversationId + ' failed: ' + snapshot.run.error);
    return snapshot;
  });
}
async function idle(call) {
  await until('process cleanup', async () => (await call('status', {})).activeSessions === 0, 15000);
}
try {
  await Promise.all(['data', 'papers', 'settings'].map(name => fs.mkdir(folder(name))));
  await Promise.all([
    fs.writeFile(folder('papers/Transformer.pdf'), pdf([line('Transformer: global attention, marker SILVERMAPLE.'), digits(sample)])),
    fs.writeFile(folder('papers/StateSpace.pdf'), pdf([line('StateSpace: recurrent state, marker COPPERBIRCH.')])),
    fs.writeFile(folder('papers/Convolution.pdf'), pdf([line('Convolution: local receptive field, marker GOLDENPINE.')])),
  ]);
  const port = await availablePort();
  base = 'http://127.0.0.1:' + port;
  await Promise.all([startBackend(port), browserStart()]);
  const library = await integration('status');
  const preview = await integration('preview_migration');
  await integration('enable_migration', { digest: preview.digest });
  const records = (await integration('prt_list_papers')).papers;
  const transformer = records.find(item => item.path.endsWith('Transformer.pdf'));
  const stateSpace = records.find(item => item.path.endsWith('StateSpace.pdf'));
  const convolution = records.find(item => item.path.endsWith('Convolution.pdf'));
  assert(transformer && stateSpace && convolution);
  await openPages('Transformer');
  const available = await api('detect');
  assert(available.account.available || available.account.requiresOpenaiAuth === false, 'The installed provider requires sign-in.');
  const models = (await api('models')).models;
  const model = (models.find(item => item.model === process.env.PRT_TEST_MODEL) || models.find(item => item.isDefault) || models[0])?.model;
  assert(model);
  report.provider = available.account.type || 'installed-codex-provider';
  report.runtimeVersion = available.runtimeVersion;
  report.model = model;
  await record('runtime-detection');
  console.log('PASS production detection for ' + available.runtimeVersion + ', model ' + model);

  if (!lifecycleOnly) {
  const grant = await request('/api/integration/connections/pair', { paperIds: [transformer.paperId],
    capabilities: ['read','notes:write','window:control'] });
  await external.setBridgeConfig('external', { command: grant.command, args: grant.args,
    cwd: root, env: { PRT_INTEGRATION_SETTINGS_DIR: folder('settings') } });
  const outside = await external.call('start', { conversationId: 'external', model,
    text: 'Use prt MCP only. Search for the paper named Transformer. Get the current reader context, then use prt_navigate to display page 2 and confirm it. Call prt_render_page_image once for page 2, maxDim 950. Read its five large seven-segment digits from the original-color image. Save one note on Transformer page 2 with noteId live-note, operationId live-save, and item with id live-note, page 2, text the five digits, note "live acceptance", rects [], ts 1. Confirm the receipt with prt_get_operation. Reply with the digits only.' });
  const outsideDone = await terminal(external.call.bind(external), 'external', outside.runId);
  assert(outsideDone.run.output.trim().split('\n').at(-1) === sample, 'The external model must transcribe the random visual code.');
  const tools = outsideDone.events.filter(event => event.type === 'progress' && event.data.status === 'completed');
  for (const name of ['prt_search_papers','prt_navigate','prt_render_page_image','prt_create_note','prt_get_operation']) {
    assert(tools.some(event => event.data.tool === name), 'Expected real completed MCP step ' + name);
  }
  assert.equal(await reader.evaluate(() => window.__viewer.current), 2);
  const saved = await integration('get_operation', { scopeId: grant.connectionId, paperId: transformer.paperId, operationId: 'live-save' });
  assert(saved.entity.item.text === sample, 'The saved note must contain the visual transcription.');
  const undo = await integration('undo_operation', { scopeId: grant.connectionId, paperId: transformer.paperId,
    operationId: 'live-undo', targetOperationId: 'live-save', documentRevision: saved.documentRevision,
    noteId: saved.entity.item.id, expectedRevision: saved.entity.revision });
  assert.equal(undo.status, 'applied');
  await record('external-mcp-full-task', { visualTranscriptionMatched: true, noteCommitted: true, conditionalUndo: true,
    receipts: tools.map(event => ({ tool: event.data.tool, receipt: event.data.receipt })).filter(event => event.receipt) });
  console.log('PASS real external MCP search, window navigation, visual read, saved receipt and conditional undo');
  await idle(external.call.bind(external));
  }

  const conversationId = 'alina-live';
  const scope = { libraryId: library.libraryId, paperIds: [transformer.paperId, stateSpace.paperId, convolution.paperId] };
  await request('/api/integration/conversation', { action: 'configure', conversationId, provider: 'codex', model,
    paperIds: scope.paperIds, expectedRevision: 0 });
  const begin = (method, text, id = conversationId) => api(method, { conversationId: id, context: scope, text });
  const first = await begin('start', 'List the three accessible papers to get documentRevision for each. Then call prt_read_page_text with each exact paperId and documentRevision for page 1 of Transformer, StateSpace, and Convolution. Compare them in one sentence containing the exact marker word from each paper, in the requested order.');
  const firstDone = await terminal(api, conversationId, first.runId);
  assert.match(firstDone.run.output, /SILVERMAPLE/);
  assert.match(firstDone.run.output, /COPPERBIRCH/);
  assert.match(firstDone.run.output, /GOLDENPINE/);
  assert(firstDone.events.filter(event => event.type === 'progress' && event.data.tool === 'prt_read_page_text' && event.data.status === 'completed').length >= 3);
  await idle(api);
  const next = await begin('resume', 'Without tool calls, reply with only the second marker word from the prior answer.');
  assert.match((await terminal(api, conversationId, next.runId)).run.output, /COPPERBIRCH/);
  await idle(api);
  await record('in-prt-three-paper-comparison-and-follow-up', { distinctPapers: 3, retainedContext: true });
  console.log('PASS real in-prt Codex three-paper comparison and provider-thread follow-up');

  const cancellable = await begin('start', 'Write out every integer from 1 through 4000 in English on separate lines. Start now.');
  await until('turn acknowledged', async () => {
    const event = await api('events', { conversationId });
    return event.run?.runId === cancellable.runId && event.run?.turnId;
  });
  const stopping = await api('cancel', { conversationId, runId: cancellable.runId });
  assert.equal(stopping.status, 'cancelling');
  assert.equal((await terminal(api, conversationId, cancellable.runId)).run.status, 'interrupted');
  await idle(api);
  await record('provider-cancellation', { stoppedConfirmation: 'interrupted' });
  console.log('PASS real provider interruption confirmed before reporting stopped');

  const unfinished = await begin('start', 'Write the numbers from 1 to 6000 in full English words, one per line.');
  await until('restartable real turn', async () => (await api('events', { conversationId })).run?.status === 'running');
  await stopBackend();
  await startBackend(port);
  const stopped = await api('events', { conversationId });
  assert.equal(stopped.run.runId, unfinished.runId);
  assert.equal(stopped.run.status, 'interrupted');
  assert.equal(stopped.run.error, 'RUNTIME_RESTARTED');
  const resumed = await begin('resume', 'Without tool calls, what marker was associated with the StateSpace paper? Reply with that marker only.');
  assert.match((await terminal(api, conversationId, resumed.runId)).run.output, /COPPERBIRCH/);
  await idle(api);
  await record('backend-restart-user-resume', { recoveredStatus: stopped.run.status, retainedContext: true });
  console.log('PASS real backend interruption, explicit resume and context recall');

  const erased = await begin('start', 'Write numbers from 1 through 5000 in full English words.');
  await until('deletion real turn', async () => (await api('events', { conversationId })).run?.status === 'running');
  await api('delete', { conversationId });
  await idle(api);
  const tombstone = await api('events', { conversationId });
  assert.equal(tombstone.run, null);
  assert.deepEqual(tombstone.events.map(event => event.type), ['deleted']);
  await assert.rejects(begin('resume', 'The deleted task must not be revived.'));
  if (!lifecycleOnly) await external.call('delete', { conversationId: 'external' });
  acknowledged = true;
  await record('deleted-conversation-tombstone');
  console.log('PASS real active deletion, tombstone and rejection of future writes');
} finally {
  if (!acknowledged) await external.call('delete', { conversationId: 'external' }).catch(() => {});
  await external.close();
  await browser?.close();
  await stopBackend();
  await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  if (reportFile) {
    report.finishedAt = new Date().toISOString();
    report.passed = acknowledged;
    await reportFile.truncate(0);
    await reportFile.write(JSON.stringify(report, null, 2) + '\n', 0, 'utf8');
    await reportFile.close();
  }
}

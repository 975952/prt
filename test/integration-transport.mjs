import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import connection from '../integration/connection-service.js';
import brokerModule from '../integration/operation-broker.js';

const { startConnectionService, callConnection } = connection;
const { OperationBroker } = brokerModule;
const libraryId = 'lib_' + '1'.repeat(32);
const paperId = 'paper_' + '2'.repeat(32);
const secondPaper = 'paper_' + '3'.repeat(32);
const scratch = await mkdtemp(join(tmpdir(), 'prt-ipc-'));
// Exercise settings paths longer than the Unix socket limit, including UTF-8 bytes.
const base = process.platform === 'win32' ? scratch : join(scratch, '资料'.repeat(30));
await mkdir(base, { recursive: true });
const exe = process.argv[2] === '--exe' && process.argv[3] ? resolve(process.argv[3]) : null;
const stateDir = join(base, 'jobs');
const documentRevision = 'rev_1';
const pinned = Buffer.from('%PDF-1.4\n');
const details = { paperId, documentRevision, relativePath: 'fixture.pdf' };
const getPaper = async () => details;
let broker = new OperationBroker({ getPaper, pinPdf: async () => ({ bytes: pinned }), stateDir });
const argsPrefix = [fileURLToPath(new URL('../integration/mcp-bridge.js', import.meta.url))];
const tools = ['prt_get_status', 'prt_get_context', 'prt_navigate', 'prt_read_page_text', 'prt_render_page_image', 'prt_get_job', 'prt_cancel_job', 'prt_resolve_evidence', 'prt_create_note'];
const createdPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/7wPoBkAAAAASUVORK5CYII=';
const context = { windowId: 'w', tabId: 't', paperId, documentRevision, pdfPage: 1, viewRevision: 1 };
let unblock;
let inFlight;
const began = new Promise(resolve => { inFlight = resolve; });
const blocked = new Promise(resolve => { unblock = resolve; });
let writes = 0;
let service;
let child;
const opts = { libraryId, command: process.execPath, argsPrefix, settingsDir: base, supportedTools: [...tools, 'prt_plan_library_change'], dispatch: async (method, params, actor) => {
  if (method === 'prt_get_status') return { libraryId, connected: true };
  if (method === 'prt_plan_library_change') return { paperId: params.paperId, scopeId: actor.scopeId };
  if (method === 'prt_create_note') { inFlight(); await blocked; actor.assertActive(); writes++; return { status: 'applied' }; }
  return broker.call(method, params, actor);
} };

async function poll(get, key) {
  for (let i = 0; i < 80; i++) {
    const value = (await get())[key];
    if (value) return value;
    await delay(10);
  }
  assert.fail(`Missing ${key}`);
}

try {
  service = await startConnectionService(opts);
  const paired = await service.pair({ paperIds: [paperId], capabilities: ['window:control', 'notes:write'] });
  const internal = await service.pairInternal({ conversationId: 'different', paperIds: [paperId], capabilities: ['window:control'] });
  const internalWindow = await service.pairInternal({ conversationId: 'main', paperIds: [paperId, secondPaper], capabilities: ['window:control'], windowId: context.windowId });
  const empty = await service.pairInternal({ conversationId: 'empty', paperIds: [], windowId: context.windowId });
  const full = await service.pairInternal({ conversationId: 'full', paperIds: '*', capabilities: ['library:write'], windowId: context.windowId });
  await assert.rejects(service.pair({ paperIds: [] }), { code: 'invalid_grant' });
  await assert.rejects(service.pairInternal({ conversationId: 'full', paperIds: '*', scopePaperIds: 'bad' }), { code: 'invalid_grant' });
  const hidden = await readFile(join(base, libraryId, 'credentials', `${paired.connectionId}.json`), 'utf8');
  const metadata = await readFile(join(base, libraryId, 'instance.json'), 'utf8');
  const secret = JSON.parse(hidden).secret;
  for (const value of [paired, metadata, service.list()]) assert(!JSON.stringify(value).includes(secret));
  assert.deepEqual(service.list().connections.map(item => item.connectionId), [paired.connectionId]);
  const call = (method, params = {}, grant = paired) => callConnection({ libraryId, connectionId: grant.connectionId, root: base, method, params });
  await assert.rejects(call('prt_read_page_text', { paperId: secondPaper }), { code: 'permission_denied' });
  await assert.rejects(call('prt_navigate', {}, internal), { code: 'permission_denied' });
  assert((await call('$tools', {}, internal)).every(name => name !== 'prt_create_note'));

  broker.windowPoll(context);
  broker.windowPoll({ ...context, windowId: 'another' });
  assert.deepEqual((await call('prt_get_context', {}, internal)).windows, []);
  assert.deepEqual((await call('prt_get_context', {}, internalWindow)).windows.map(view => view.windowId), ['w']);
  assert.equal((await call('prt_get_context', {}, full)).paperAccess, 'all');
  assert.equal((await call('prt_plan_library_change', { paperId: secondPaper }, full)).paperId, secondPaper);
  await assert.rejects(call('prt_plan_library_change', { paperId }, internalWindow), { code: 'permission_denied' });
  await assert.rejects(call('prt_read_page_text', { paperId }, empty), { code: 'permission_denied' });
  assert.deepEqual((await call('prt_get_context', {}, empty)).windows, []);
  await assert.rejects(call('prt_navigate', { ...context, windowId: 'another', pdfPage: 2 }, internalWindow), { code: 'permission_denied' });
  let task = call('prt_navigate', { ...context, pdfPage: 2 });
  let command = await poll(() => broker.windowPoll(context), 'command');
  const selected = { text: 'Frozen quote', pdfPage: 1, rects: [{ x: .1, y: .2, w: .3, h: .1 }] };
  await assert.rejects(broker.windowAuthorize({ ...command, context: { ...context, selection: selected } }), { code: 'command_conflict' });
  await broker.windowAuthorize(command);
  broker.windowAck({ ...command, status: 'applied', context: { ...context, pdfPage: 2, viewRevision: 2 } });
  assert.equal((await task).status, 'applied');
  assert.equal((await call('prt_navigate', { ...context, pdfPage: 3 })).status, 'conflict');
  broker.windowPoll({ ...context, selection: selected });
  assert.deepEqual((await call('prt_get_context', {}, internalWindow)).windows[0].selection, selected);
  assert.throws(() => broker.windowPoll({ ...context, selection: { ...selected, text: 'a'.repeat(8193) } }), { code: 'invalid_context' });

  child = spawn(exe || process.execPath, exe ? ['--mcp', ...paired.args.slice(1)] : paired.args,
    { cwd: base, windowsHide: true, env: { ...process.env, PRT_INTEGRATION_SETTINGS_DIR: base,
      PRT_DATA_DIR: join(base, 'must-not-create-data'), PRT_PAPERS_DIR: join(base, 'must-not-create-papers') }, stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = createInterface({ input: child.stdout });
  const events = lines[Symbol.asyncIterator]();
  const send = (id, method, params) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  const read = async () => JSON.parse((await events.next()).value);
  send(1, 'initialize', { protocolVersion: '2025-06-18' });
  assert.equal((await read()).result.protocolVersion, '2025-06-18');
  send(2, 'tools/list');
  assert.deepEqual((await read()).result.tools.map(tool => tool.name).sort(), [...tools].sort());
  send(3, 'tools/call', { name: 'prt_render_page_image', arguments: { paperId, documentRevision, pdfPage: 1 } });
  const worker = { workerId: 'worker' };
  const job = await poll(() => broker.workerPoll(worker), 'job');
  assert.deepEqual(broker.workerRange(worker.workerId, job.ticket), pinned);
  assert.throws(() => broker.workerRange('other', job.ticket), { code: 'invalid_pdf_ticket' });
  await broker.workerAck({ ...worker, jobId: job.jobId, status: 'completed', result: { mimeType: 'image/png', data: createdPng, width: 1, height: 1 } });
  const response = await read();
  assert.equal(response.result.content[1].type, 'image');
  assert.equal(response.result.content[1].data, createdPng);
  assert.equal(response.result.structuredContent.evidenceId, job.jobId);
  await assert.rejects(access(join(base, 'must-not-create-data')), { code: 'ENOENT' });
  await assert.rejects(access(join(base, 'must-not-create-papers')), { code: 'ENOENT' });

  broker = new OperationBroker({ getPaper, pinPdf: async () => ({ bytes: pinned }), stateDir });
  assert.equal((await call('prt_get_job', { jobId: job.jobId })).status, 'completed');
  await assert.rejects(call('prt_get_job', { jobId: job.jobId }, internal), { code: 'job_not_found' });
  task = call('prt_read_page_text', { paperId, documentRevision, pdfPage: 2 });
  const pendingJob = await poll(() => broker.workerPoll(worker), 'job');
  assert.equal((await call('prt_cancel_job', { jobId: pendingJob.jobId })).status, 'cancelling');
  assert.equal((await task).status, 'cancelling');
  assert.deepEqual((await broker.workerPoll(worker)).cancel, [pendingJob.jobId]);
  await broker.workerAck({ ...worker, jobId: pendingJob.jobId, status: 'cancelled' });
  assert.equal((await call('prt_get_job', { jobId: pendingJob.jobId })).status, 'cancelled');

  const internalRead = call('prt_read_page_text', { paperId, documentRevision, pdfPage: 2 }, internalWindow);
  const internalJob = await poll(() => broker.workerPoll(worker), 'job');
  await broker.workerAck({ ...worker, jobId: internalJob.jobId, status: 'completed', result: { text: 'Stable evidence' } });
  assert.equal((await internalRead).text, 'Stable evidence');
  assert.equal(broker.jobs.has(internalJob.jobId), false);
  const evidence = grant => call('prt_resolve_evidence', { evidenceId: internalJob.jobId }, grant);
  const rotated = await service.pairInternal({ conversationId: 'main', paperIds: [secondPaper, paperId, secondPaper], windowId: 'another' });
  const promoted = await service.pairInternal({ conversationId: 'main', paperIds: '*', scopePaperIds: [secondPaper, paperId, secondPaper] });
  const changedScope = await service.pairInternal({ conversationId: 'main', paperIds: [paperId] });
  await service.revoke(internalWindow);
  await assert.rejects(evidence(internalWindow), { code: 'connection_revoked' });
  assert.equal((await evidence(rotated)).text, 'Stable evidence');
  assert.equal((await evidence(promoted)).text, 'Stable evidence');
  await assert.rejects(evidence(full), { code: 'job_not_found' });
  await assert.rejects(evidence(changedScope), { code: 'job_not_found' });
  await assert.rejects(evidence(internal), { code: 'job_not_found' });

  const mutation = assert.rejects(call('prt_create_note', { paperId }), { code: 'connection_revoked' });
  await began;
  let revoked = false;
  const revoke = service.revoke(paired).then(() => { revoked = true; });
  await delay(10);
  assert.equal(revoked, false);
  unblock();
  await Promise.all([mutation, revoke]);
  assert.equal(writes, 0);
  await assert.rejects(call('prt_get_status'), { code: 'connection_revoked' });

  const external = await service.pair({ paperIds: '*', internal: true, conversationId: 'main', scopePaperIds: [paperId, secondPaper] });
  assert.equal(external.internal, undefined);
  await assert.rejects(evidence(external), { code: 'job_not_found' });
  await service.close();
  service = null;
  await assert.rejects(call('prt_get_status', {}, external), { code: 'app_not_running' });
  service = await startConnectionService(opts);
  assert.equal((await call('prt_get_status', {}, external)).connected, true);
  await assert.rejects(call('prt_get_status', {}, internal), { code: 'connection_not_found' });
  await assert.rejects(call('prt_get_status'), { code: 'connection_revoked' });
  broker = new OperationBroker({ getPaper, pinPdf: async () => ({ bytes: pinned }), stateDir });
  const reconnected = await service.pairInternal({ conversationId: 'main', paperIds: [paperId, secondPaper] });
  assert.equal((await evidence(reconnected)).text, 'Stable evidence');
  const promotedReconnected = await service.pairInternal({ conversationId: 'main', paperIds: '*', scopePaperIds: [paperId, secondPaper] });
  assert.equal((await evidence(promotedReconnected)).text, 'Stable evidence');
  await assert.rejects(evidence(rotated), { code: 'connection_not_found' });

  const capacityPath = join(base, 'capacity');
  await mkdir(capacityPath);
  const storedNames = Array.from({ length: 256 }, (_, i) => join(capacityPath, `job_${i.toString(16).padStart(32, '0')}.json`));
  await Promise.all(storedNames.map(file => writeFile(file, '{}')));
  const operationFile = join(capacityPath, 'operation-receipts.json');
  await writeFile(operationFile, '{"mustRemain":true}');
  const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
  await utimes(operationFile, old, old);
  broker = new OperationBroker({ getPaper, pinPdf: async () => ({ bytes: pinned }), stateDir: capacityPath });
  await assert.rejects(call('prt_read_page_text', { paperId, documentRevision, pdfPage: 1 }, external), { code: 'job_store_full' });
  await utimes(storedNames[0], old, old);
  const capacityRecovered = call('prt_read_page_text', { paperId, documentRevision, pdfPage: 1 }, external);
  const recoveredJob = await poll(() => broker.workerPoll(worker), 'job');
  await broker.workerAck({ ...worker, jobId: recoveredJob.jobId, status: 'completed', result: { text: '' } });
  assert.equal((await capacityRecovered).textStatus, 'no_text');
  await assert.rejects(access(storedNames[0]), { code: 'ENOENT' });
  assert.equal(await readFile(operationFile, 'utf8'), '{"mustRemain":true}');
  console.log('Integration transport, MCP stdio, window acknowledgements and PDF jobs passed.');
} finally {
  if (child && child.exitCode === null) { const closed = once(child, 'exit'); child.stdin.end(); await closed; }
  if (service) await service.close();
  await rm(scratch, { recursive: true, force: true });
}

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import appModule from '../integration/app-service.js';
import connection from '../integration/connection-service.js';

// Leave room for the library and instance IDs within Unix socket path limits.
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'prt-cr-'));
const [dataDir, papersDir, settingsDir] = ['data', 'papers', 'settings'].map(name => path.join(temp, name));
const publicDir = path.join(import.meta.dirname, '../public');
const fixture = path.join(import.meta.dirname, 'codex-runtime.mjs');
async function openApp() {
  const app = await appModule.createAppService({ dataDir, papersDir, settingsDir, publicDir, codexExecutable: process.execPath, codexArgs: [fixture, '--fixture'] });
  const wire = app.runtime.setBridgeConfig.bind(app.runtime);
  app.runtime.setBridgeConfig = (id, config) => wire(id, { ...config, env: { ...config.env, PRT_FIXTURE_GRANT: 'fixture-grant' } });
  return app;
}
let app;
let server;
let releasePaper;
try {
  await Promise.all([dataDir, papersDir, settingsDir].map(dir => fs.mkdir(dir)));
  await fs.copyFile(path.join(import.meta.dirname, 'fixtures/multipage-sample.pdf'), path.join(papersDir, 'paper.pdf'));
  app = await openApp();
  const originalCall = app.library.call.bind(app.library);
  server = http.createServer((req, res) => app.route(req, res, new URL(req.url, 'http://127.0.0.1')));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const post = async (route, value) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${route}`, { method: 'POST',
      body: JSON.stringify(value), signal: AbortSignal.timeout(6000) });
    return response.json();
  };
  const config = options => post('/api/integration/conversation', { conversationId: 'fixture', ...options });
  const runtime = (method, options) => post('/api/codex/call', { method, params: { conversationId: 'fixture', ...options } });
  const waitForIdle = async () => {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const { run } = await runtime('events');
      if (['completed', 'failed', 'interrupted'].includes(run?.status)) return run;
      await delay(50);
    }
    assert.fail('The test conversation did not finish');
  };
  const { papers: [{ paperId, documentRevision }] } = await originalCall('prt_list_papers', {}, app.localActor());
  const defaultSettings = await config({ action: 'get' });
  assert.equal(defaultSettings.provider, 'local');
  assert.equal(defaultSettings.accessMode, 'read-only');
  assert.deepEqual(defaultSettings.paperIds, []);
  assert.equal((await config({ action: 'configure', provider: 'local', model: '', paperIds: '*', expectedRevision: 0 })).error.code, 'REVISION_CONFLICT');
  const accessSettings = { action: 'configure', conversationId: 'new_full', provider: 'codex', model: 'gpt-fixture', paperIds: '*' };
  assert.equal((await config({ ...accessSettings, accessMode: 'typo', expectedRevision: 0 })).error.code, 'INVALID_ARGUMENT');
  const newFull = await config({ ...accessSettings, accessMode: 'full', expectedRevision: 0 });
  assert.equal(newFull.paperIds, '*');
  assert.equal(newFull.accessMode, 'full');
  assert.equal((await config({ ...accessSettings, expectedRevision: 1 })).accessMode, 'full');
  // The chosen connection, model and permission stay the default for every later conversation
  // (a new conversation that dropped back to read-only read as "full access reverted by itself").
  const inherited = await config({ action: 'get', conversationId: 'new_after_choice' });
  assert.equal(inherited.accessMode, 'full');
  assert.deepEqual([inherited.provider, inherited.model, inherited.paperIds, inherited.revision], ['codex', 'gpt-fixture', '*', 0]);
  // Automatic first-send preparation (remember:false) does not overwrite the user's choice.
  await config({ action: 'configure', conversationId: 'legacy_local', provider: 'local', model: '', paperIds: [], expectedRevision: 0, remember: false });
  assert.equal((await config({ action: 'get', conversationId: 'new_after_legacy' })).provider, 'codex');
  await config({ action: 'configure', conversationId: 'chose_local', provider: 'local', model: '', paperIds: [], expectedRevision: 0 });
  assert.equal((await config({ action: 'get', conversationId: 'new_after_local' })).provider, 'local');
  // Selecting the original model connection stores read-only for that conversation but keeps the
  // remembered Codex permission, so a later Codex conversation still opens with full access.
  assert.equal((await config({ action: 'get', conversationId: 'chose_local' })).accessMode, 'read-only');
  assert.equal((await config({ action: 'get', conversationId: 'new_after_local' })).accessMode, 'full');
  await config({ action: 'configure', conversationId: 'chose_codex_again', provider: 'codex', model: 'gpt-fixture', paperIds: '*', expectedRevision: 0 });
  assert.equal((await config({ action: 'get', conversationId: 'inherits_full' })).accessMode, 'full');
  // The rest of this suite exercises a read-only conversation, so it chooses read-only explicitly.
  assert.equal((await config({ action: 'configure', provider: 'codex', model: '', paperIds: [paperId], expectedRevision: 0, accessMode: 'read-only' })).revision, 1);
  const gate = new Promise(resolve => { releasePaper = resolve; });
  let entered;
  const pendingPaper = new Promise(resolve => { entered = resolve; });
  let firstRead = true;
  app.library.call = async (method, ...args) => {
    if (method === 'prt_get_paper' && firstRead) { firstRead = false; entered(); await gate; }
    return originalCall(method, ...args);
  };
  const args = { requestId: 'request_one', text: 'cancel before started', context: { libraryId: app.status.libraryId, paperIds: [paperId], windowId: 'window_a' } };
  const fullArgs = { ...args, requestId: 'full_request', text: 'Question with full library', context: { ...args.context, paperIds: '*' } };
  assert.equal((await runtime('start', { ...args, accessMode: 'full' })).error.code, 'PERMISSION_DENIED');
  assert.equal((await runtime('start', { ...fullArgs, allowScopeExpansion: true })).error.code, 'CONVERSATION_SCOPE_CHANGED');
  const initial = runtime('start', args);
  await Promise.race([pendingPaper, delay(3000).then(() => assert.fail('Start did not validate its frozen paper'))]);
  let configured = false;
  const competing = config({ action: 'configure', provider: 'local', model: '', paperIds: [], expectedRevision: 1 })
    .then(value => { configured = true; return value; });
  await delay(100);
  assert.equal(configured, false, 'Configure must wait until start submits its frozen scope');
  releasePaper();
  const started = await initial;
  assert(started.runId, JSON.stringify(started));
  assert.equal((await competing).error.code, 'TASK_RUNNING');
  const promote = { action: 'configure', provider: 'codex', model: '', paperIds: '*', expectedRevision: 1 };
  assert.equal((await config(promote)).error.code, 'TASK_RUNNING');
  const responses = await Promise.all([
    runtime('start', args),
    runtime('start', { ...args, text: 'Different text' }),
    runtime('start', { ...args, requestId: 'request_two', context: { ...args.context, windowId: 'window_b' } }),
  ]);
  assert.equal(responses[0].runId, started.runId);
  assert.equal(responses[1].error.code, 'REQUEST_CONFLICT');
  assert.equal(responses[2].error.code, 'CONVERSATION_BUSY');
  assert.equal((await config({ action: 'get' })).revision, 1);
  await runtime('cancel', { runId: started.runId });
  await waitForIdle();
  const promoted = await config(promote);
  assert.equal(promoted.paperIds, '*');
  assert.deepEqual(promoted.scopePaperIds, [paperId]);
  assert.equal(promoted.revision, 2);
  assert.equal((await config(promote)).error.code, 'REVISION_CONFLICT');
  assert.equal((await runtime('start', args)).runId, started.runId);
  assert.equal((await runtime('start', { ...args, requestId: 'different_request' })).error.code, 'CONVERSATION_SCOPE_CHANGED');
  assert.equal((await runtime('start', { ...fullArgs, context: { ...fullArgs.context, libraryId: 'lib_' + 'f'.repeat(32) } })).error.code, 'INVALID_SCOPE');
  const pair = app.connections.pairInternal.bind(app.connections);
  let fullGrant;
  app.connections.pairInternal = async value => (fullGrant = await pair(value));
  const fullRun = await runtime('resume', { ...fullArgs, replayScopeOnly: true });
  assert(fullRun.runId, JSON.stringify(fullRun));
  assert.equal(fullGrant.paperIds, '*');
  assert.deepEqual(fullGrant.capabilities, ['read', 'notes:write', 'annotations:write', 'library:write', 'window:control']);
  assert.equal((await waitForIdle()).status, 'completed');
  const callTool = (method, params = {}) => connection.callConnection({ libraryId: app.status.libraryId,
    root: settingsDir, connectionId: fullGrant.connectionId, method, params });
  const pollWindow = seenChange => post('/api/integration/window/poll', { windowId: 'window_a', viewRevision: 1, seenChange });
  const { changed: cursor } = await pollWindow();
  assert.equal((await callTool('prt_get_status')).migrationEnabled, false);
  await assert.rejects(callTool('prt_delete_note', { paperId, documentRevision, operationId: 'missing_note_test',
    noteId: 'missing_note', expectedRevision: 1 }), { code: 'ENTITY_NOT_FOUND' });
  assert.equal((await callTool('prt_get_status')).migrationEnabled, true);
  const { changed } = await pollWindow(cursor);
  assert.equal(changed.library, true);
  assert.equal(changed.notes, false);
  assert.equal((await pollWindow(changed)).changed, null);
  await app.close();
  app = await openApp();
  assert.deepEqual(await config({ action: 'get' }), promoted);
  assert.equal((await config({ action: 'get', conversationId: 'new_full' })).paperIds, '*');
  assert.equal((await config({ action: 'get', conversationId: 'new_full' })).accessMode, 'full');
  assert.equal((await runtime('start', args)).runId, started.runId);
  assert.equal((await runtime('resume', fullArgs)).runId, fullRun.runId);
  const upgraded = await config({ ...promote, expectedRevision: 2, accessMode: 'full' });
  assert.equal(upgraded.accessMode, 'full');
  assert.equal((await runtime('resume', fullArgs)).error.code, 'REQUEST_CONFLICT');
  assert.equal((await config({ ...promote, expectedRevision: 3, accessMode: 'read-only' })).accessMode, 'read-only');
  assert.equal((await runtime('resume', fullArgs)).runId, fullRun.runId);
  await runtime('delete');
  assert.equal((await config({ ...promote, expectedRevision: 2 })).error.code, 'CONVERSATION_DELETED');
  console.log('Conversation scope configuration, promotion and receipt replay passed across restart.');
} finally {
  releasePaper?.();
  if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  await app?.close();
  await fs.rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import appModule from '../integration/app-service.js';

const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'prt-conversation-race-'));
const [dataDir, papersDir, settingsDir] = ['data', 'papers', 'settings'].map(name => path.join(temp, name));
const publicDir = path.join(import.meta.dirname, '../public');
const fixture = path.join(import.meta.dirname, 'codex-runtime.mjs');
let app;
let server;
let releasePaper;
try {
  await Promise.all([dataDir, papersDir, settingsDir].map(dir => fs.mkdir(dir)));
  await fs.copyFile(path.join(import.meta.dirname, 'fixtures/multipage-sample.pdf'), path.join(papersDir, 'paper.pdf'));
  app = await appModule.createAppService({ dataDir, papersDir, settingsDir, publicDir, codexExecutable: process.execPath, codexArgs: [fixture, '--fixture'] });
  const wire = app.runtime.setBridgeConfig.bind(app.runtime);
  app.runtime.setBridgeConfig = (id, config) => wire(id, { ...config, env: { ...config.env, PRT_FIXTURE_GRANT: 'fixture-grant' } });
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
  const { papers: [{ paperId }] } = await originalCall('prt_list_papers', {}, app.localActor());
  assert.equal((await config({ action: 'get' })).provider, 'local');
  assert.equal((await config({ action: 'configure', provider: 'codex', model: '', paperIds: [paperId], expectedRevision: 0 })).revision, 1);
  const gate = new Promise(resolve => { releasePaper = resolve; });
  let entered;
  const pendingPaper = new Promise(resolve => { entered = resolve; });
  let firstRead = true;
  app.library.call = async (method, ...args) => {
    if (method === 'prt_get_paper' && firstRead) { firstRead = false; entered(); await gate; }
    return originalCall(method, ...args);
  };
  const args = { requestId: 'request_one', text: 'cancel before started', context: { libraryId: app.status.libraryId, paperIds: [paperId], windowId: 'window_a' } };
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
  console.log('Conversation configuration and start serialized. Identical retries replayed the active run.');
} finally {
  releasePaper?.();
  if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  await app?.close();
  await fs.rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

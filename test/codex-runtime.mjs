import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import runtimeModule from '../integration/codex-runtime.js';

const { CodexRuntime } = runtimeModule;
const filename = fileURLToPath(import.meta.url);
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const digest = str => createHash('sha256').update(str).digest('hex');
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aF1sAAAAASUVORK5CYII=';

async function fixture(args) {
  if (args.includes('--version')) return console.log('codex-cli 0.146.0');
  assert.equal(args[0], 'app-server');
  assert.equal(process.env.CUSTOM_SECRET, undefined);
  assert.equal(process.env.OPENAI_API_KEY, undefined);
  const config = { model: 'configured-model', mcp_servers: { inherited: { enabled: true } }, features: {} };
  for (let index = 2; index < args.length; index += 2) {
    assert.equal(args[index], '-c');
    assert(!args[index + 1].includes('fixture-grant'));
    const end = args[index + 1].indexOf('=');
    const key = args[index + 1].slice(0, end);
    const raw = args[index + 1].slice(end + 1);
    const value = JSON.parse(raw.replace(/("(?:\\.|[^"\\])*")=/g, '$1:'));
    if (key.startsWith('features.')) config.features[key.slice(9)] = value;
    else if (key === 'mcp_servers') Object.assign(config.mcp_servers, value);
    else config[key] = value;
  }
  const service = Object.keys(config.mcp_servers).find(key => key.startsWith('prt_task_'));
  const send = data => process.stdout.write(JSON.stringify(data) + '\n');
  const input = readline.createInterface({ input: process.stdin });
  const timers = new Set();
  const later = (ms, fn) => {
    const timer = setTimeout(() => { timers.delete(timer); fn(); }, ms);
    timers.add(timer);
  };
  let turnId, threadId, started = false, signedIn = false, stopped = false, continued = false;
  let loginSequence = 0;
  const notification = (method, params = {}) => send({ method, params: { threadId, turnId, ...params } });
  const complete = status => notification('turn/completed', { turn: { id: turnId, status } });
  input.on('close', () => { for (const timer of timers) clearTimeout(timer); });
  input.on('line', line => {
    const message = JSON.parse(line);
    if (!message.method || message.id === undefined) return;
    const { id, method, params } = message;
    const reply = result => send({ id, result });
    const fail = (message, code = -32600) => send({ id, error: { code, message } });
    if (method === 'initialize') return reply({ userAgent: 'prt-test' });
    if (method === 'config/read') return reply({ config });
    if (method === 'account/read') return reply({ account: signedIn ? { type: 'chatgpt', email: 'never-return@example.test' } : null, requiresOpenaiAuth: false });
    if (method === 'account/login/start') {
      const loginId = 'login_' + ++loginSequence;
      reply({ type: 'chatgpt', loginId, authUrl: 'https://auth.openai.com/fixture?state=test' });
      later(180, () => { signedIn = true; notification('account/login/completed', { success: true, loginId }); });
      return;
    }
    if (method === 'account/login/cancel') return reply({ status: 'cancelled' });
    if (method === 'model/list') return reply({ data: [
      { id: 'model-id', model: 'fixture-model', isDefault: true },
      { id: 'configured-model', model: 'configured-model', isDefault: false },
    ] });
    if (method === 'thread/start' || method === 'thread/resume') {
      assert(service);
      assert.equal(process.env.PRT_FIXTURE_GRANT, 'fixture-grant');
      assert.equal(config.mcp_servers.inherited.enabled, false);
      assert.equal(params.sandbox, 'read-only');
      assert.equal(params.approvalPolicy, 'never');
      assert.equal(params.developerInstructions, runtimeModule.INSTRUCTIONS, 'both runtimes send the same turn instructions');
      continued = method === 'thread/resume';
      threadId = continued ? params.threadId : 'thread_' + process.pid;
      return reply({ thread: { id: threadId } });
    }
    if (method === 'mcpServerStatus/list') return reply({ data: [
      { name: service, tools: { prt_read: {} }, resources: [], resourceTemplates: [] },
      { name: 'inherited', tools: {}, resources: [], resourceTemplates: [] },
    ] });
    if (method === 'thread/archive') return reply({});
    if (method === 'turn/interrupt') {
      if (!started) return fail('no active turn to interrupt');
      stopped = true;
      reply({});
      later(120, () => complete('interrupted'));
      return;
    }
    if (method === 'turn/start') {
      turnId = 'turn_' + process.pid;
      const text = params.input[0].text;
      const answer = continued ? 'continued' : 'first result';
      reply({ turn: { id: turnId, status: 'inProgress' } });
      later(text.startsWith('cancel before started') ? 650 : 25, () => {
        started = true;
        notification('turn/started', { turn: { id: turnId, status: 'inProgress' } });
        if (text === 'provider crash') return later(75, () => process.exit(17));
        if (text === 'delete during run') {
          later(90, () => notification('item/agentMessage/delta', { itemId: 'a', delta: 'late output' }));
          return;
        }
        if (text.startsWith('freeze identifiers')) assert(text.includes('"paperIds":["paper_fixture"]'));
        if (text === 'image and receipt') {
          assert.deepEqual(params.input[1], { type: 'image', url: png });
          notification('item/completed', { item: { id: 'tool', type: 'mcpToolCall', server: service, tool: 'prt_create_note',
            status: 'completed', result: { content: [{ type: 'image', data: 'never-retain-image-data' }], structuredContent: {
              operationId: 'operation_1', paperId: 'paper_fixture', documentRevision: 'rev_1',
              entity: { item: { id: 'note_1', text: 'never-retain-note-body' } },
            } } } });
        }
        if (text === 'compact events') {
          for (let index = 0; index < 280; index++) notification('item/agentMessage/delta', { itemId: 'a', delta: 'x' });
          return complete('completed');
        }
        if (text === 'timeline events') {
          for (let index = 0; index < 40; index++) notification('item/reasoning/summaryTextDelta', { itemId: 'r1', summaryIndex: 0, delta: 'think ' });
          notification('item/reasoning/summaryTextDelta', { itemId: 'r1', summaryIndex: 1, delta: 'second part' });
          notification('turn/plan/updated', { plan: [{ step: 'Read pages', status: 'inProgress' }, { step: 'Answer', status: 'pending' }] });
          notification('turn/plan/updated', { plan: [{ step: 'Read pages', status: 'completed' }, { step: 'Answer', status: 'inProgress' }] });
          const read = { id: 'call_read', type: 'mcpToolCall', server: service, tool: 'prt_read_pages',
            arguments: { paperId: 'paper_fixture', fromPage: 3, toPage: 4, nested: { drop: true }, query: 'q'.repeat(400), ids: ['a', 'b'] } };
          notification('item/started', { item: { ...read, status: 'inProgress' } });
          notification('item/completed', { item: { ...read, status: 'completed', result: { content: [], structuredContent: {
            paperId: 'paper_fixture', documentRevision: 'rev_1', pageCount: 9, truncated: false,
            pages: [{ pdfPage: 3, text: 'never-retain-page-text' }, { pdfPage: 4, text: 'never-retain-page-text' }] } } } });
          const web = { id: 'call_web', type: 'mcpToolCall', server: service, tool: 'prt_search_web', arguments: { query: 'graphene' } };
          notification('item/completed', { item: { ...web, status: 'completed', result: { content: [{ type: 'text', text: JSON.stringify({
            query: 'graphene', results: [{ title: 'Graphene', url: 'https://example.test/g', snippet: 'never-retain-snippet' },
              { title: 'Bad', url: 'javascript:alert(1)' }] }) }] } } });
          notification('item/completed', { item: { id: 'call_fail', type: 'mcpToolCall', server: service, tool: 'prt_read_page_text',
            arguments: { paperId: 'paper_fixture', pdfPage: 2 }, status: 'failed', error: { message: 'page_out_of_range' } } });
          later(40, () => {
            notification('item/completed', { item: { id: 'r1', type: 'reasoning', summary: ['final thought'], content: [] } });
            notification('item/completed', { item: { id: 'a', type: 'agentMessage', text: 'timeline done' } });
            complete('completed');
          });
          return;
        }
        later(text.startsWith('cancel before started') ? 500 : 75, () => {
          if (stopped) return;
          notification('item/agentMessage/delta', { itemId: 'a', delta: answer.slice(0, 3) });
          notification('item/completed', { item: { id: 'a', type: 'agentMessage', text: answer } });
          complete('completed');
        });
      });
      return;
    }
    fail('missing', -32601);
  });
}

function rustClient(binary, root, executable, ...args) {
  const child = spawn(binary, [root, executable, ...args], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  const output = readline.createInterface({ input: child.stdout });
  const pending = [];
  const exit = new Promise(resolve => child.once('close', resolve));
  const rejectAll = () => { for (const { reject } of pending.splice(0)) reject(new Error('Harness exited')); };
  child.on('error', rejectAll);
  child.once('exit', rejectAll);
  output.on('line', line => {
    const queue = pending.shift();
    if (!queue) return;
    const answer = JSON.parse(line);
    if (answer.error) queue.reject(Object.assign(new Error(answer.error), { code: answer.error }));
    else queue.resolve(answer.result);
  });
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    pending.push({ resolve, reject });
    child.stdin.write(JSON.stringify({ method, params }) + '\n');
  });
  return { call, setBridgeConfig: (conversationId, config) => call('setBridgeConfig', { conversationId, config }),
    close: async () => { await call('close'); child.stdin.end(); assert.equal(await exit, 0); } };
}

async function buildRust(root) {
  const project = path.join(root, 'cargo');
  await fs.mkdir(project);
  const harness = path.resolve(import.meta.dirname, 'codex-runtime-rust.rs').replaceAll('\\', '/');
  await fs.writeFile(path.join(project, 'Cargo.toml'), [
    '[package]', 'name="prt-codex-runtime-test"', 'version="0.0.0"', 'edition="2021"',
    '[[bin]]', 'name="codex-runtime-test"', 'path=' + JSON.stringify(harness), '[dependencies]',
    'serde_json={version="1",features=["preserve_order"]}', 'sha2="0.10"', 'url="2"', 'base64="0.22"',
    "[target.'cfg(windows)'.dependencies]", 'windows-sys={version="0.61",features=["Win32_Security","Win32_System_JobObjects","Win32_System_Threading"]}', '',
  ].join('\n'));
  const result = spawnSync('cargo', ['build', '--offline', '--manifest-path', path.join(project, 'Cargo.toml')],
    { windowsHide: true, encoding: 'utf8', timeout: 120000 });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return path.join(project, 'target/debug/codex-runtime-test' + (process.platform === 'win32' ? '.exe' : ''));
}

async function suite(root, name, create) {
  const bridge = { command: process.execPath, args: [filename], cwd: root, env: { PRT_FIXTURE_GRANT: 'fixture-grant' } };
  let runtime = create();
  const params = (conversationId, details = {}) => ({ conversationId, ...details });
  const start = async (conversationId, text, extra = {}) => {
    await runtime.setBridgeConfig(conversationId, bridge);
    return runtime.call('start', params(conversationId, { text, ...extra }));
  };
  const events = conversationId => runtime.call('events', params(conversationId));
  async function until(check, limit = 15000) {
    const timeout = Date.now() + limit;
    while (Date.now() < timeout) {
      const result = await check();
      if (result) return result;
      await delay(35);
    }
    throw new Error(name + ' transition timed out');
  }
  const hasStatus = (id, status) => until(async () => {
    const snapshot = await events(id);
    if (snapshot.run?.status === 'failed') throw new Error(name + ' unexpected provider failure ' + snapshot.run.error);
    return snapshot.run?.status === status && snapshot;
  });
  const waitClosed = () => until(async () => (await runtime.call('status')).activeSessions === 0);
  try {
    const detection = await runtime.call('detect');
    assert.equal(detection.runtimeVersion, 'codex-cli 0.146.0');
    assert.equal(detection.runtimeSource, 'explicit');
    assert.equal(detection.defaultModel, 'configured-model');
    const available = await runtime.call('models');
    assert.equal(available.models[0].model, 'fixture-model');
    assert.equal(available.defaultModel, 'configured-model');
    assert.equal((await runtime.call('login', { action: 'start' })).status, 'pending');
    assert.equal((await runtime.call('login', { action: 'cancel' })).status, 'cancelled');
    assert.equal((await runtime.call('login', { action: 'start' })).status, 'pending');
    await until(async () => (await runtime.call('login')).status === 'completed');
    assert(!JSON.stringify(await runtime.call('status')).includes('never-return'));

    const context = { libraryId: 'lib_fixture', paperIds: ['paper_fixture'], windowId: 'window_fixture' };
    const pending = await start('two-windows', 'freeze identifiers', { requestId: 'send_1', context });
    assert.equal(pending.requestId, 'send_1');
    assert.equal((await events('two-windows')).run.requestId, 'send_1');
    await assert.rejects(runtime.call('start', params('two-windows', { text: 'second writer', context })), { code: 'CONVERSATION_BUSY' });
    assert.equal((await runtime.call('start', params('two-windows', { text: 'freeze identifiers', requestId: 'send_1', context }))).runId, pending.runId);
    await assert.rejects(runtime.call('start', params('two-windows', { text: 'changed', requestId: 'send_1', context })), { code: 'REQUEST_CONFLICT' });
    assert.equal((await hasStatus('two-windows', 'completed')).run.output, 'first result');
    assert.equal((await events('two-windows')).run.model, 'configured-model', 'configured model must win over catalog default');
    await waitClosed();
    await assert.rejects(runtime.call('start', params('two-windows', { text: 'changed scope', context: { ...context, paperIds: ['paper_changed'] } })), { code: 'CONVERSATION_SCOPE_CHANGED' });
    await start('two-windows', 'follow up', { context });
    assert.equal((await hasStatus('two-windows', 'completed')).run.output, 'continued');
    await waitClosed();
    const earlier = await runtime.call('events', params('two-windows', { requestId: 'send_1' }));
    assert.equal(earlier.run.runId, pending.runId);
    assert.equal(earlier.run.output, 'first result');
    assert.equal((await runtime.call('events', params('two-windows', { runId: pending.runId }))).run.output, 'first result');
    assert.equal((await runtime.call('events', params('two-windows', { requestId: 'unknown_request' }))).run, null);
    await assert.rejects(runtime.call('events', params('two-windows', { requestId: 'send_1', runId: 'wrong_run' })), { code: 'INVALID_ARGUMENT' });
    assert.equal((await runtime.call('start', params('two-windows', { text: 'freeze identifiers', requestId: 'send_1', context }))).output, 'first result');
    await start('explicit-model', 'use selected model', { model: 'fixture-model', requestId: 'explicit_model' });
    assert.equal((await hasStatus('explicit-model', 'completed')).run.model, 'fixture-model');
    await waitClosed();
    await start('missing-model', 'never downgrade silently', { model: 'unavailable-model' });
    const refused = await until(async () => { const value = await events('missing-model'); return value.run?.status === 'failed' && value; });
    assert.equal(refused.run.error, 'MODEL_UNAVAILABLE');
    await waitClosed();

    await assert.rejects(start('image', 'invalid', { images: [{ url: 'https://example.test/png' }] }), { code: 'INVALID_IMAGES' });
    await assert.rejects(start('image', 'invalid', { images: [{ url: png.replace('image/png', 'image/webp') }] }), { code: 'INVALID_IMAGES' });
    await start('image', 'image and receipt', { images: [{ url: png }], requestId: 'with_image' });
    await assert.rejects(start('image', 'image and receipt', { images: [], requestId: 'with_image' }), { code: 'REQUEST_CONFLICT' });
    const image = await hasStatus('image', 'completed');
    assert.deepEqual(image.events.find(event => event.type === 'progress').data.receipt,
      { operationId: 'operation_1', paperId: 'paper_fixture', documentRevision: 'rev_1', noteId: 'note_1' });
    assert(!JSON.stringify(image).includes('never-retain'));
    assert(!JSON.stringify(image).includes(png));
    await waitClosed();
    await start('image', 'follow up after image');
    await hasStatus('image', 'completed');
    await waitClosed();
    const archivedImage = await runtime.call('events', params('image', { requestId: 'with_image' }));
    assert.equal(archivedImage.run.output, image.run.output);
    assert.deepEqual(archivedImage.events.find(event => event.type === 'progress').data.receipt,
      { operationId: 'operation_1', paperId: 'paper_fixture', documentRevision: 'rev_1', noteId: 'note_1' });

    await start('timeline', 'timeline events', { requestId: 'timeline_1' });
    const timeline = await hasStatus('timeline', 'completed');
    const kinds = type => timeline.events.filter(event => event.type === type);
    assert.equal(kinds('reasoning').length, 1, name + ' reasoning is coalesced into one event per item');
    assert.deepEqual(kinds('reasoning')[0].data, { itemId: 'r1', text: 'final thought' });
    assert.equal(kinds('plan').length, 1, name + ' plan keeps only its latest state');
    assert.deepEqual(kinds('plan')[0].data.steps, [{ step: 'Read pages', status: 'completed' }, { step: 'Answer', status: 'inProgress' }]);
    const progress = kinds('progress').map(event => event.data);
    assert.deepEqual(progress.map(item => [item.tool, item.status, item.itemId]), [
      ['prt_read_pages', 'running', 'call_read'], ['prt_read_pages', 'completed', 'call_read'],
      ['prt_search_web', 'completed', 'call_web'], ['prt_read_page_text', 'failed', 'call_fail']]);
    assert.deepEqual(progress[1].args, { paperId: 'paper_fixture', fromPage: 3, toPage: 4, query: 'q'.repeat(300), ids: ['a', 'b'] });
    assert.deepEqual(progress[1].summary, { count: 2, truncated: false, pages: [{ paperId: 'paper_fixture', pdfPage: 3 }, { paperId: 'paper_fixture', pdfPage: 4 }] });
    assert.deepEqual(progress[2].summary, { count: 2, sources: [{ title: 'Graphene', url: 'https://example.test/g' }] });
    assert.equal(progress[3].error, 'page_out_of_range');
    assert.equal(progress[3].summary, undefined);
    assert(!JSON.stringify(timeline).includes('never-retain'));
    await waitClosed();
    await start('timeline', 'follow up after timeline');
    await hasStatus('timeline', 'completed');
    await waitClosed();
    const archivedTimeline = await runtime.call('events', params('timeline', { requestId: 'timeline_1' }));
    assert.deepEqual(archivedTimeline.events.map(event => event.type).sort(),
      ['plan', 'progress', 'progress', 'progress', 'progress', 'reasoning'], name + ' archived run keeps timeline events');

    await start('cancel', 'cancel before started');
    await until(async () => (await events('cancel')).run?.turnId);
    assert.equal((await runtime.call('cancel', params('cancel'))).status, 'cancelling');
    assert.equal((await hasStatus('cancel', 'interrupted')).run.error, null);
    await waitClosed();
    await start('delete', 'delete during run');
    await hasStatus('delete', 'running');
    await runtime.call('delete', params('delete'));
    await waitClosed();
    const deleted = await events('delete');
    assert.equal(deleted.deleted, true);
    assert.equal(deleted.run, null);
    assert.deepEqual(deleted.events.map(event => event.type), ['deleted']);
    await assert.rejects(runtime.call('resume', params('delete', { text: 'too late' })), { code: 'CONVERSATION_DELETED' });

    await start('provider-crash', 'provider crash');
    assert.equal((await hasStatus('provider-crash', 'interrupted')).run.error, 'RUNTIME_EXITED');
    await waitClosed();
    await start('many-events', 'compact events');
    const compacted = await hasStatus('many-events', 'completed');
    assert.equal(compacted.reset, true);
    assert.equal(compacted.events.length, 256);
    assert.equal(compacted.run.output, 'x'.repeat(280));
    assert.equal((await runtime.call('events', params('many-events', { after: compacted.after }))).events.length, 0);
    await waitClosed();

    await runtime.close();
    const statePath = path.join(root, 'store', digest('two-windows') + '.json');
    const staleState = JSON.parse(await fs.readFile(statePath, 'utf8'));
    staleState.run = { ...earlier.run, status: 'running', output: 'older incomplete output' };
    staleState.receipts.find(receipt => receipt.requestId === 'send_1').result = { runId: pending.runId, status: 'queued' };
    await fs.writeFile(statePath, JSON.stringify(staleState));
    const archiveName = digest('two-windows') + '-run-' + digest(pending.runId) + '.json';
    const archivePath = path.join(root, 'store', archiveName);
    const committedArchive = await fs.readFile(archivePath, 'utf8');
    assert.equal((await fs.readdir(path.join(root, 'store'))).filter(name => name.startsWith(digest('two-windows') + '-run-')).length, 1,
      'turns without request receipts must not accumulate unbounded archives');
    const conversationId = 'restart';
    await fs.writeFile(path.join(root, 'store', digest(conversationId) + '.json'), JSON.stringify({
      version: 1, conversationId, threadId: 'thread_previous', deleted: false, seq: 2,
      run: { runId: 'run_abandoned', status: 'running', turnId: 'turn_previous', model: 'fixture-model',
        output: 'partially displayed', cancelRequested: false, error: null }, events: [], receipts: [],
    }));
    runtime = create();
    const recoveredCommit = await runtime.call('events', params('two-windows', { requestId: 'send_1' }));
    assert.equal(recoveredCommit.run.output, 'first result');
    assert.equal(recoveredCommit.run.status, 'completed', 'a committed terminal snapshot survives a stale main-state write');
    assert.equal(await fs.readFile(archivePath, 'utf8'), committedArchive);
    await runtime.call('delete', params('two-windows'));
    assert.equal((await runtime.call('events', params('two-windows', { requestId: 'send_1' }))).run, null);
    assert(!(await fs.readdir(path.join(root, 'store'))).some(name => name.startsWith(digest('two-windows') + '-run-')));
    await fs.writeFile(archivePath, committedArchive); // Simulate cleanup interrupted after the tombstone was saved.
    await runtime.call('delete', params('two-windows'));
    await assert.rejects(fs.access(archivePath), { code: 'ENOENT' });
    const interrupted = await events(conversationId);
    assert.equal(interrupted.run.status, 'interrupted');
    assert.equal(interrupted.run.error, 'RUNTIME_RESTARTED');
    assert.equal(interrupted.run.output, 'partially displayed');
    await start(conversationId, 'explicitly resumed');
    assert.equal((await hasStatus(conversationId, 'completed')).run.output, 'continued');
    await waitClosed();
    console.log('PASS ' + name + ' subprocess handshake, account login, task isolation, concurrent send, historical request recovery, cancellation, deletion, crash, compaction and restart');
  } finally { await runtime.close().catch(() => {}); }
}

if (process.argv[2] === '--fixture') await fixture(process.argv.slice(3));
else {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'prt-runtime-test-'));
  try {
    process.env.CUSTOM_SECRET = 'synthetic-secret';
    for (const executable of ['node', ...(process.argv.includes('--rust') ? ['rust'] : [])]) {
      const isolated = path.join(root, executable);
      await fs.mkdir(isolated);
      const binary = executable === 'rust' && await buildRust(root);
      await suite(isolated, executable, binary ? () => rustClient(binary, isolated, process.execPath, filename, '--fixture')
        : () => new CodexRuntime({ storeDir: path.join(isolated, 'store'), workingDir: path.join(isolated, 'work'),
          executable: process.execPath, executableArgs: [filename, '--fixture'] }));
    }
  } finally { await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}

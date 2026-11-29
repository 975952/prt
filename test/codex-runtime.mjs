import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { readFileSync, appendFileSync } from 'node:fs';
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
  const scenario = process.env.PRT_FIXTURE_SCENARIO;
  const send = data => process.stdout.write(JSON.stringify(data) + '\n');
  const input = readline.createInterface({ input: process.stdin });
  const timers = new Set();
  const later = (ms, fn) => {
    const timer = setTimeout(() => { timers.delete(timer); fn(); }, ms);
    timers.add(timer);
  };
  let turnId, threadId, started = false, signedIn = false, stopped = false, continued = false;
  let loginSequence = 0, threadCwd, resumeOptions, forked = false;
  const notification = (method, params = {}) => send({ method, params: { threadId, turnId, ...params } });
  const complete = status => notification('turn/completed', { turn: { id: turnId, status } });
  input.on('close', () => { for (const timer of timers) clearTimeout(timer); });
  input.on('line', line => {
    const message = JSON.parse(line);
    if (!message.method || message.id === undefined) return;
    const { id, method, params } = message;
    const reply = result => send({ id, result });
    const fail = (message, code = -32600) => send({ id, error: { code, message } });
    if (scenario && service) appendFileSync(path.join(config.mcp_servers[service].cwd, scenario + '.rpc'), method + '\n');
    if (scenario === 'fail_config' && method === 'config/read') return fail('private fixture config path');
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
      { id: 'model-id', model: 'fixture-model', isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'low' }] },
      { id: 'configured-model', model: 'configured-model', isDefault: false },
    ] });
    if (method === 'thread/start' || method === 'thread/resume' || method === 'thread/fork') {
      assert(service);
      assert.equal(process.env.PRT_FIXTURE_GRANT, 'fixture-grant');
      assert.equal(config.mcp_servers.inherited.enabled, false);
      assert.equal(params.sandbox, config.sandbox_mode);
      assert.equal(config.features.shell_tool, params.sandbox === 'danger-full-access');
      threadCwd = params.cwd;
      assert.equal(path.resolve(threadCwd), params.sandbox === 'danger-full-access' ? os.homedir() : process.cwd());
      assert.equal(params.approvalPolicy, 'never');
      assert.equal(params.config.web_search, config.web_search, 'thread start and resume use the current search switch');
      assert.equal(params.developerInstructions, runtimeModule.INSTRUCTIONS, 'both runtimes send the same turn instructions');
      if (method === 'thread/resume' && scenario) {
        resumeOptions = params;
        if (scenario === 'missing') return fail('no rollout found for thread ' + params.threadId);
        if (scenario === 'unknown') return fail('private fixture namespace and path');
        if (scenario === 'other_writer') return fail('thread other_thread already has an active writer');
        if (scenario === 'wrong_code') return fail('thread ' + params.threadId + ' already has an active writer', -32000);
        if (['locked','fail_fork','same_fork','cancel_fork'].includes(scenario)) {
          return fail('thread ' + params.threadId + ' already has an active writer');
        }
      }
      continued = method !== 'thread/start';
      if (method === 'thread/fork') {
        assert.deepEqual(params, resumeOptions, 'fork preserves the original thread, model, permissions, tools and cwd');
        assert.equal(forked, false);
        forked = true;
        if (scenario === 'fail_fork') return fail('private fixture fork path');
        threadId = scenario === 'same_fork' ? params.threadId : 'thread_forked_' + process.pid;
        return scenario === 'cancel_fork' ? later(300, () => reply({ thread: { id: threadId } })) : reply({ thread: { id: threadId } });
      }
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
      const full = text === 'verify full access' || scenario === 'locked';
      if (scenario === 'locked' || scenario === 'follow_fork') {
        assert.match(threadId, /^thread_forked_/);
        const file = path.join(config.mcp_servers[service].cwd, 'store', digest('writer_recovery') + '.json');
        assert.equal(JSON.parse(readFileSync(file, 'utf8')).threadId, threadId, 'durable mapping precedes turn submission');
        assert(text.includes('paper_fixture'));
        if (scenario === 'locked') assert.equal(config.web_search, 'live');
      }
      if (scenario === 'fail_submit') return fail('thread ' + threadId + ' already has an active writer');
      assert.equal(params.sandboxPolicy.type, full ? 'dangerFullAccess' : 'readOnly');
      assert.equal(config.features.shell_tool, full);
      assert.equal(params.cwd, threadCwd);
      if (text === 'request advertised low effort') assert.equal(params.effort, 'low');
      if (text === 'use selected model' || text === 'no advertised low effort') assert.equal(params.effort, undefined);
      if (text === 'timeline events') assert.equal(config.web_search, 'live');
      if (text === 'follow up after timeline') assert.equal(config.web_search, 'disabled');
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
          notification('item/completed', { item: { type: 'webSearch', id: 'native_web', query: 'native lookup' } });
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
  const start = async (conversationId, text, extra = {}, scenario) => {
    await runtime.setBridgeConfig(conversationId, scenario ? { ...bridge, env: { ...bridge.env, PRT_FIXTURE_SCENARIO: scenario } } : bridge);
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
    await start('fast-model', 'request advertised low effort', { model: 'fixture-model', fastMode: true, requestId: 'fast_1' });
    assert.equal((await hasStatus('fast-model', 'completed')).run.model, 'fixture-model');
    await waitClosed();
    await assert.rejects(start('fast-model', 'request advertised low effort', { model: 'fixture-model', fastMode: false, requestId: 'fast_1' }), { code: 'REQUEST_CONFLICT' });
    await start('unsupported-fast', 'no advertised low effort', { fastMode: true });
    assert.equal((await hasStatus('unsupported-fast', 'completed')).run.model, 'configured-model');
    await waitClosed();
    await assert.rejects(start('permissions', 'invalid mode', { accessMode: 'all' }), { code: 'INVALID_ARGUMENT' });
    await start('permissions', 'start read only');
    await hasStatus('permissions', 'completed');
    await waitClosed();
    await start('permissions', 'verify full access', { accessMode: 'full', requestId: 'full_1' });
    const fullRun = (await hasStatus('permissions', 'completed')).run;
    assert.equal(fullRun.output, 'continued');
    assert.equal(fullRun.accessMode, 'full');
    await waitClosed();
    await assert.rejects(start('permissions', 'verify full access', { accessMode: 'read-only', requestId: 'full_1' }), { code: 'REQUEST_CONFLICT' });
    await start('permissions', 'restore read only', { accessMode: 'read-only' });
    assert.equal((await hasStatus('permissions', 'completed')).run.output, 'continued');
    await waitClosed();

    // Seed an existing Codex thread so only resume can hit the writer lock.
    await start('writer_recovery', 'seed fixture history', { context });
    await hasStatus('writer_recovery', 'completed');
    await waitClosed();
    const recover = { context, model: 'fixture-model', accessMode: 'full', webSearch: true, requestId: 'recover_writer' };
    const submitted = await start('writer_recovery', 'recover my conversation', recover, 'locked');
    const recovered = await hasStatus('writer_recovery', 'completed');
    assert.equal(recovered.run.output, 'continued');
    assert.equal(recovered.events.find(e => e.type === 'thread_recovered').reason, 'active_writer');
    await waitClosed();
    assert.equal((await start('writer_recovery', 'recover my conversation', recover)).runId, submitted.runId);
    const trace = async scenario => (await fs.readFile(path.join(root, scenario + '.rpc'), 'utf8')).trim().split('\n');
    const requests = await trace('locked');
    for (const method of ['thread/resume', 'thread/fork', 'turn/start']) assert.equal(requests.filter(x => x === method).length, 1);
    await start('writer_recovery', 'use recovered history', { context }, 'follow_fork');
    await hasStatus('writer_recovery', 'completed');
    await waitClosed();
    assert(!(await trace('follow_fork')).includes('thread/fork'));
    for (const [scenario, code, stage] of [
      ['fail_config', 'RUNTIME_RPC_FAILED', 'config/read'], ['unknown', 'RUNTIME_RPC_FAILED', 'thread/resume'],
      ['other_writer', 'RUNTIME_RPC_FAILED', 'thread/resume'], ['wrong_code', 'RUNTIME_RPC_FAILED', 'thread/resume'],
      ['missing', 'THREAD_NOT_FOUND'], ['fail_submit', 'RUNTIME_RPC_FAILED', 'turn/start'],
      ['fail_fork', 'RUNTIME_RPC_FAILED', 'thread/fork'], ['same_fork', 'INVALID_STDIO'],
    ]) {
      await start('writer_recovery', 'simulate failure', { context }, scenario);
      const failed = await until(async () => { const s = await events('writer_recovery'); return s.run?.status === 'failed' && s; });
      assert.equal(failed.run.error, code, scenario);
      assert.equal(failed.run.rpcStage, stage, scenario);
      assert.equal(failed.events.at(-1).rpcStage, stage, scenario);
      assert(!JSON.stringify(failed).includes('private fixture'));
      await waitClosed();
      const methods = await trace(scenario);
      assert.equal(methods.filter(x => x === 'thread/fork').length, ['fail_fork','same_fork'].includes(scenario) ? 1 : 0);
      assert.equal(methods.filter(x => x === 'turn/start').length, scenario === 'fail_submit' ? 1 : 0);
    }
    const cancelling = await start('writer_recovery', 'stop during recovery', { context }, 'cancel_fork');
    await until(async () => (await trace('cancel_fork').catch(() => [])).includes('thread/fork'));
    await runtime.call('cancel', params('writer_recovery', { runId: cancelling.runId }));
    await hasStatus('writer_recovery', 'interrupted');
    await waitClosed();
    assert(!(await trace('cancel_fork')).includes('turn/start'));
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

    await start('timeline', 'timeline events', { requestId: 'timeline_1', webSearch: true });
    const timeline = await hasStatus('timeline', 'completed');
    await assert.rejects(start('timeline', 'timeline events', { requestId: 'timeline_1', webSearch: false }), { code: 'REQUEST_CONFLICT' });
    const kinds = type => timeline.events.filter(event => event.type === type);
    assert.equal(kinds('reasoning').length, 1, name + ' reasoning is coalesced into one event per item');
    assert.deepEqual(kinds('reasoning')[0].data, { itemId: 'r1', text: 'final thought' });
    assert.equal(kinds('plan').length, 1, name + ' plan keeps only its latest state');
    assert.deepEqual(kinds('plan')[0].data.steps, [{ step: 'Read pages', status: 'completed' }, { step: 'Answer', status: 'inProgress' }]);
    const progress = kinds('progress').map(event => event.data);
    assert.deepEqual(progress.map(item => [item.tool, item.status, item.itemId]), [
      ['prt_read_pages', 'running', 'call_read'], ['prt_read_pages', 'completed', 'call_read'],
      ['web_search', 'completed', 'native_web'],
      ['prt_search_web', 'completed', 'call_web'], ['prt_read_page_text', 'failed', 'call_fail']]);
    assert.deepEqual(progress[1].args, { paperId: 'paper_fixture', fromPage: 3, toPage: 4, query: 'q'.repeat(300), ids: ['a', 'b'] });
    assert.deepEqual(progress[1].summary, { count: 2, truncated: false, pages: [{ paperId: 'paper_fixture', pdfPage: 3 }, { paperId: 'paper_fixture', pdfPage: 4 }] });
    assert.deepEqual(progress[2].args, { query: 'native lookup' });
    assert.deepEqual(progress[3].summary, { count: 2, sources: [{ title: 'Graphene', url: 'https://example.test/g' }] });
    assert.equal(progress[4].error, 'page_out_of_range');
    assert.equal(progress[4].summary, undefined);
    assert(!JSON.stringify(timeline).includes('never-retain'));
    await waitClosed();
    await start('timeline', 'follow up after timeline', { webSearch: false });
    await hasStatus('timeline', 'completed');
    await waitClosed();
    const archivedTimeline = await runtime.call('events', params('timeline', { requestId: 'timeline_1' }));
    assert.deepEqual(archivedTimeline.events.map(event => event.type).sort(),
      ['plan', 'progress', 'progress', 'progress', 'progress', 'progress', 'reasoning'], name + ' archived run keeps timeline events');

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

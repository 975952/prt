/** App-tool relay: broker queue, window results, expiry, re-guarding, and MCP schemas for the new tools. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import brokerModule from '../integration/operation-broker.js';
import connection from '../integration/connection-service.js';
import bridge from '../integration/mcp-bridge.js';

const { OperationBroker, APP_TOOLS, BROKER_METHODS } = brokerModule;
const { startConnectionService, callConnection, TOOL_DEFINITIONS } = connection;
const NEW_TOOLS = ['prt_search_web', 'prt_discover_papers', 'prt_search_library_text', 'prt_search_in_paper', 'prt_read_pages',
  'prt_get_outline', 'prt_get_selection', 'prt_read_memory', 'prt_list_folders', 'prt_create_folder', 'prt_move_paper'];
const paperId = 'paper_' + 'a'.repeat(32);
const otherPaper = 'paper_' + 'b'.repeat(32);
const libraryId = 'lib_' + 'c'.repeat(32);
const base = await mkdtemp(join(tmpdir(), 'prt-app-tools-'));
const papers = { [paperId]: { paperId, documentRevision: 'rev_1', relativePath: 'a.pdf' } };
const getPaper = async params => { if (!papers[params.paperId]) throw Object.assign(new Error('x'), { code: 'PAPER_NOT_FOUND' }); return papers[params.paperId]; };
let broker = new OperationBroker({ getPaper, pinPdf: async () => ({ bytes: Buffer.alloc(0) }) });
const hour = () => Date.now() + 60 * 60 * 1000;
const all = ['read', 'notes:write', 'annotations:write', 'library:write', 'window:control'];
const actor = (extra = {}) => ({ scopeId: 'scope', paperIds: '*', capabilities: all, expiresAt: hour(), ...extra });
const view = (windowId, extra = {}) => ({ windowId, viewRevision: 1, tabId: 't', paperId, documentRevision: 'rev_1', pdfPage: 1, ...extra });
async function nextCall(windowId, extra) {
  for (let i = 0; i < 200; i++) {
    const { appCall } = broker.windowPoll(view(windowId, extra));
    if (appCall) return appCall;
    await delay(5);
  }
  assert.fail('no appCall dispatched to ' + windowId);
}
let child, service;

try {
  // Catalog: every new tool is declared once, relayed by the broker, and has a valid schema.
  const names = TOOL_DEFINITIONS.map(row => row[0]);
  assert.equal(new Set(names).size, names.length, 'tool names are unique');
  for (const name of NEW_TOOLS) {
    assert(names.includes(name), name);
    assert(APP_TOOLS.has(name) && BROKER_METHODS.has(name), name);
  }
  for (const tool of bridge.TOOLS) {
    assert.match(tool.description, /^[\x20-\x7e]+$/, 'English description: ' + tool.name);
    assert.equal(tool.inputSchema.type, 'object');
    assert.equal(tool.inputSchema.additionalProperties, false);
    for (const required of tool.inputSchema.required) assert(Object.hasOwn(tool.inputSchema.properties, required));
    for (const schema of Object.values(tool.inputSchema.properties)) {
      assert(schema.type || schema.anyOf, tool.name);
      if (schema.type === 'array') assert.deepEqual(schema, { type: 'array', maxItems: 8, items: { type: 'string', minLength: 1, maxLength: 400 } });
    }
  }
  const discover = bridge.TOOLS.find(tool => tool.name === 'prt_discover_papers');
  assert.equal(discover.inputSchema.properties.keywords.type, 'array');
  assert.deepEqual(discover.inputSchema.required, ['query']);
  assert.equal(bridge.TOOLS.find(tool => tool.name === 'prt_create_folder').annotations.readOnlyHint, false);
  assert.equal(bridge.TOOLS.find(tool => tool.name === 'prt_search_web').annotations.openWorldHint, true);
  // Window tools no longer force the agent to fetch view state first.
  assert.deepEqual(bridge.TOOLS.find(tool => tool.name === 'prt_navigate').inputSchema.required.sort(), ['paperId', 'pdfPage']);
  const hint = bridge.errorContent({ code: 'DOCUMENT_CHANGED' }).structuredContent;
  assert.match(hint.message, /prt_get_paper/);

  // No window: actionable error.
  await assert.rejects(broker.call('prt_list_folders', {}, actor()), { code: 'app_window_offline' });

  // Success: external connection uses the most recently updated live window.
  broker.windowPoll(view('w_old'));
  await delay(5);
  broker.windowPoll(view('w_new'));
  let pending = broker.call('prt_search_web', { query: 'transformer', limit: 50 }, actor());
  let appCall = await nextCall('w_new');
  assert.equal(appCall.tool, 'prt_search_web');
  assert.deepEqual(appCall.args, { query: 'transformer', limit: 20 }, 'limit is clamped');
  assert.deepEqual(appCall.access, { paperIds: '*', capabilities: all, internal: false, conversationId: null });
  assert(appCall.deadlineAt > Date.now() + 80000, 'web search gets the 90 s deadline');
  assert.equal(broker.windowPoll(view('w_new')).appCall, null, 'dispatched once');
  assert.throws(() => broker.windowAppResult({ windowId: 'w_old', callId: appCall.callId, ok: true, value: {} }), { code: 'command_expired' });
  assert.throws(() => broker.windowAppResult({ windowId: 'w_new', callId: 'appcall_wrong', ok: true, value: {} }), { code: 'command_expired' });
  assert.deepEqual(broker.windowAppResult({ windowId: 'w_new', callId: appCall.callId, ok: true, value: { query: 'transformer', results: [] } }), { accepted: true });
  assert.deepEqual(await pending, { query: 'transformer', results: [] });
  assert.throws(() => broker.windowAppResult({ windowId: 'w_new', callId: appCall.callId, ok: true, value: {} }), { code: 'command_expired' }, 'no second result');

  // Focused window wins for external connections.
  broker.windowPoll(view('w_old', { focused: true }));
  pending = broker.call('prt_get_selection', {}, actor());
  appCall = await nextCall('w_old', { focused: true });
  assert(appCall.deadlineAt < Date.now() + 46000, 'ordinary tools get 45 s');
  broker.windowAppResult({ windowId: 'w_old', callId: appCall.callId, ok: true, value: { text: null } });
  assert.deepEqual(await pending, { text: null });

  // Internal conversations use only their bound window and expose the conversation id.
  const internal = actor({ internal: true, windowId: 'w_new', conversationId: 'conv_1', paperIds: [paperId], capabilities: ['read'] });
  pending = broker.call('prt_read_pages', { paperId, fromPage: 2, toPage: 4 }, internal);
  appCall = await nextCall('w_new');
  assert.deepEqual(appCall.access, { paperIds: [paperId], capabilities: ['read'], internal: true, conversationId: 'conv_1' });
  // Error results become tool errors with the window's code and message.
  broker.windowAppResult({ windowId: 'w_new', callId: appCall.callId, ok: false, error: { code: 'no_text', message: 'Scanned page' } });
  await assert.rejects(pending, error => error.code === 'no_text' && error.details.message === 'Scanned page');
  await assert.rejects(broker.call('prt_get_selection', {}, actor({ internal: true, windowId: 'gone', capabilities: ['read'] })), { code: 'app_window_offline' });

  // Argument validation and grant checks happen before relaying.
  await assert.rejects(broker.call('prt_read_pages', { paperId: otherPaper, fromPage: 1 }, internal), { code: 'permission_denied' });
  await assert.rejects(broker.call('prt_create_folder', { path: 'A' }, internal), { code: 'permission_denied' });
  await assert.rejects(broker.call('prt_read_pages', { paperId, fromPage: 1, toPage: 13 }, actor()), error => error.code === 'invalid_arguments' && error.details.field === 'toPage');
  await assert.rejects(broker.call('prt_discover_papers', { query: 'x', keywords: ['a'.repeat(401)] }, actor()), { code: 'invalid_arguments' });
  await assert.rejects(broker.call('prt_discover_papers', { query: 'x', keywords: Array(9).fill('a') }, actor()), { code: 'invalid_arguments' });
  await assert.rejects(broker.call('prt_discover_papers', { query: 'x', mode: 'other' }, actor()), { code: 'invalid_arguments' });
  await assert.rejects(broker.call('prt_list_folders', { extra: 1 }, actor()), error => error.details.field === 'extra');
  await assert.rejects(broker.call('prt_search_in_paper', { paperId }, actor()), error => error.details.field === 'query');

  // Revoked grant: re-checked when the result arrives, and before dispatch.
  let active = true;
  const revocable = actor({ assertActive: () => active });
  pending = broker.call('prt_list_folders', {}, revocable);
  appCall = await nextCall('w_old', { focused: true });
  active = false;
  broker.windowAppResult({ windowId: 'w_old', callId: appCall.callId, ok: true, value: { folders: [{ path: 'secret', paperCount: 1 }] } });
  await assert.rejects(pending, { code: 'connection_expired' });
  active = true;
  pending = broker.call('prt_list_folders', {}, revocable);
  active = false;
  await delay(5);
  assert.equal(broker.windowPoll(view('w_old', { focused: true })).appCall, null, 'revoked call is never dispatched');
  await assert.rejects(pending, { code: 'connection_expired' });

  // Queue limit: 8 per window, FIFO, one dispatched at a time.
  broker = new OperationBroker({ getPaper, pinPdf: async () => ({ bytes: Buffer.alloc(0) }) });
  broker.windowPoll(view('w_q'));
  const queued = Array.from({ length: 8 }, (_, i) => broker.call('prt_read_memory', { topic: 'topic ' + i }, actor()));
  await assert.rejects(broker.call('prt_read_memory', { topic: 'overflow' }, actor()), { code: 'app_queue_full' });
  for (let i = 0; i < 8; i++) {
    appCall = await nextCall('w_q');
    assert.equal(appCall.args.topic, 'topic ' + i, 'FIFO');
    assert.equal(broker.windowPoll(view('w_q')).appCall, null, 'only one dispatched at a time');
    broker.windowAppResult({ windowId: 'w_q', callId: appCall.callId, ok: true, value: { i } });
    assert.deepEqual(await queued[i], { i });
  }

  // Expiry: unanswered calls past their deadline report app_call_expired; late results are rejected.
  pending = broker.call('prt_get_outline', { paperId }, actor());
  appCall = await nextCall('w_q');
  broker.appCalls.get('w_q')[0].deadlineAt = Date.now();
  const keepAlive = setInterval(() => broker.windowPoll(view('w_q')), 100);
  const expired = await pending.catch(error => error);
  clearInterval(keepAlive);
  assert.equal(expired.code, 'app_call_expired');
  // An expiring grant ends the call as connection_expired after re-checking it.
  pending = broker.call('prt_get_outline', { paperId }, actor({ expiresAt: Date.now() + 400 }));
  await nextCall('w_q');
  await assert.rejects(pending, { code: 'connection_expired' });
  assert.throws(() => broker.windowAppResult({ windowId: 'w_q', callId: appCall.callId, ok: true, value: {} }), { code: 'command_expired' });
  assert.throws(() => broker.windowAppResult({ windowId: 'w_q', callId: 'x', ok: 'yes' }), { code: 'command_expired' });

  // Oversized results are refused without resolving the call.
  pending = broker.call('prt_list_folders', {}, actor());
  appCall = await nextCall('w_q');
  assert.throws(() => broker.windowAppResult({ windowId: 'w_q', callId: appCall.callId, ok: true, value: 'x'.repeat(1024 * 1024 + 1) }), { code: 'result_too_large' });
  broker.windowAppResult({ windowId: 'w_q', callId: appCall.callId, ok: false, error: { code: 'bad code!', message: 'm' } });
  await assert.rejects(pending, { code: 'app_tool_failed' });

  // A window that stops polling fails the call before its deadline.
  broker = new OperationBroker({ getPaper, pinPdf: async () => ({ bytes: Buffer.alloc(0) }) });
  broker.windowPoll(view('w_stale'));
  broker.windows.get('w_stale').updatedAt -= 6500;
  const started = Date.now();
  await assert.rejects(broker.call('prt_list_folders', {}, actor()), { code: 'app_window_offline' });
  assert(Date.now() - started < 5000);

  // Window tools default windowId, viewRevision, tabId and documentRevision to the live view.
  broker.windowPoll(view('w_nav', { viewRevision: 7 }));
  const navigate = broker.call('prt_navigate', { paperId, pdfPage: 3 }, actor());
  let command;
  for (let i = 0; i < 100 && !command; i++) { command = broker.windowPoll(view('w_nav', { viewRevision: 7 })).command; if (!command) await delay(5); }
  assert.equal(command.viewRevision, 7);
  assert.equal(command.documentRevision, 'rev_1');
  broker.windowAck({ ...command, status: 'applied', context: view('w_nav', { viewRevision: 8, pdfPage: 3 }) });
  assert.equal((await navigate).status, 'applied');

  // MCP stdio lists the new tools with schemas for a full grant.
  service = await startConnectionService({ libraryId, command: process.execPath, settingsDir: base,
    argsPrefix: [fileURLToPath(new URL('../integration/mcp-bridge.js', import.meta.url))],
    dispatch: (method, params, grantActor) => broker.call(method, params, grantActor) });
  const grant = await service.pair({ paperIds: '*', capabilities: all });
  assert.match(grant.claudeCommand, /^claude mcp add prt -s user -- /);
  assert(grant.claudeCommand.includes(grant.connectionId));
  const t3 = JSON.parse(grant.t3Config);
  assert.deepEqual(t3.mcpServers[grant.serverName], { command: grant.command, args: grant.args }, 'T3 Code config matches the grant');
  assert.match(grant.serverName, /^[a-z][a-z0-9_-]{0,47}$/, 'server name is valid for T3 Code');
  const readOnly = await service.pair({ paperIds: [paperId] });
  const readTools = await callConnection({ libraryId, connectionId: readOnly.connectionId, root: base, method: '$tools' });
  assert(readTools.includes('prt_search_web') && !readTools.includes('prt_create_folder') && !readTools.includes('prt_move_paper'));
  const codexGrant = await service.pairInternal({ conversationId: 'chat_native_search', paperIds: '*', capabilities: ['read'] });
  const internalCall = { libraryId, connectionId: codexGrant.connectionId, root: base };
  const localTools = await callConnection({ ...internalCall, method: '$tools' });
  assert(localTools.includes('prt_search_library_text') && !localTools.includes('prt_search_web'));
  await assert.rejects(callConnection({ ...internalCall, method: 'prt_search_web', params: { query: 'test' } }), { code: 'unsupported_tool' });
  child = spawn(process.execPath, grant.args, { cwd: base, windowsHide: true, env: { ...process.env, PRT_INTEGRATION_SETTINGS_DIR: base }, stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const send = (id, method, params) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  const read = async () => JSON.parse((await lines.next()).value);
  send(1, 'initialize', { protocolVersion: '2025-06-18' });
  await read();
  send(2, 'tools/list');
  const listed = (await read()).result.tools;
  for (const name of NEW_TOOLS) assert(listed.some(tool => tool.name === name), 'listed ' + name);
  send(3, 'tools/call', { name: 'prt_search_in_paper', arguments: { paperId, query: 'attention' } });
  appCall = await nextCall('w_nav', { viewRevision: 8, pdfPage: 3 });
  assert.equal(appCall.access.internal, false);
  broker.windowAppResult({ windowId: 'w_nav', callId: appCall.callId, ok: true, value: { paperId, hits: [{ page: 2, snippet: 'attention' }] } });
  const answer = await read();
  assert.deepEqual(answer.result.structuredContent.hits, [{ page: 2, snippet: 'attention' }]);
  send(4, 'tools/call', { name: 'prt_read_page_text', arguments: { pdfPage: 1 } });
  const missing = (await read()).result;
  assert.equal(missing.isError, true);
  assert.match(missing.structuredContent.message, /prt_search_papers/);
  console.log('PASS app-tool relay: dispatch, results, errors, expiry, queue, re-guard, defaults and MCP schemas.');
} finally {
  if (child && child.exitCode === null) { const closed = once(child, 'exit'); child.stdin.end(); await closed; }
  if (service) await service.close();
  await rm(base, { recursive: true, force: true });
}

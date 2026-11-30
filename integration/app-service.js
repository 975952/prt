'use strict';

const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { IntegrationLibrary, lockLibrary } = require('./library-service');
const { OperationBroker, BROKER_METHODS } = require('./operation-broker');
const { startConnectionService, TOOL_DEFINITIONS } = require('./connection-service');
const { CodexRuntime } = require('./codex-runtime');
const { writeJson, readJson, ensureSubdirectory, rootPath } = require('./library-fs');

const LOCAL_METHODS = new Set(['status', 'preview_migration', 'enable_migration', 'resolve_legacy', 'assign_legacy', 'approve_library_change', 'list_library_plans', 'list_operations', 'get_operation', 'undo_operation']);
const CAPABILITIES = ['read', 'notes:write', 'annotations:write', 'library:write', 'window:control'];
const SCOPED_TASK_CAPABILITIES = CAPABILITIES.filter(capability => capability !== 'library:write');
const NOTE_WRITES = new Set(['prt_create_note', 'prt_update_note', 'prt_delete_note', 'prt_create_annotation', 'prt_update_annotation', 'prt_delete_annotation', 'prt_undo_operation', 'undo_operation']);
const NOTE_READS = new Set(['prt_list_notes', 'prt_list_annotations']);
const LIBRARY_WRITES = new Set(['prt_apply_library_change', 'enable_migration', 'assign_legacy']);
// A relayed app-tool result is at most 1 MiB; the envelope adds a few identifiers.
const APP_RESULT_BODY = 1024 * 1024 + 4096;
const error = code => Object.assign(new Error(code), { code });
const stableId = id => typeof id === 'string' && /^paper_[0-9a-f]{32}$/.test(id) && id.length === 38;
const validPaperList = value => Array.isArray(value) && value.length <= 100 && value.every(stableId);
const normalizedScope = value => value === '*' ? '*' : [...new Set(value)].sort();
const sameScope = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const validAccessMode = mode => mode === 'read-only' || mode === 'full';
function localActor() {
  return { scopeId: 'local-ui', localAdmin: true, paperIds: '*', capabilities: CAPABILITIES, expiresAt: Date.now() + 5 * 60 * 1000 };
}
function send(res, status, value, headers = {}) {
  res.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(Buffer.isBuffer(value) ? value : JSON.stringify(value));
}
async function body(req, limit = 512 * 1024) {
  let size = 0;
  const parts = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw error('PAYLOAD_TOO_LARGE');
    parts.push(chunk);
  }
  let value;
  try { value = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}'); } catch { throw error('INVALID_ARGUMENT'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw error('INVALID_ARGUMENT');
  return value;
}
function report(res, failure) {
  const code = /^[a-zA-Z_]{1,80}$/.test(failure?.code || '') ? failure.code : 'INTEGRATION_FAILED';
  send(res, code === 'PAYLOAD_TOO_LARGE' ? 413 : /conflict|changed|stale/i.test(code) ? 409 : /denied|revoked|expired/i.test(code) ? 403 : 400,
    { error: { code, message: code } });
}
function sameOrigin(req, port) {
  const expected = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`, `http://[::1]:${port}`]);
  if (req.headers.origin && !expected.has(req.headers.origin)) return false;
  if (req.headers.referer) {
    try { if (!expected.has(new URL(req.headers.referer).origin)) return false; } catch { return false; }
  }
  return true;
}

async function createAppService({ dataDir, papersDir, publicDir, settingsDir, codexExecutable, codexArgs = [] }) {
  dataDir = await rootPath(dataDir);
  papersDir = await rootPath(papersDir);
  const guard = await lockLibrary(dataDir, papersDir);
  let workerServer, connections, runtime;
  try {
    const library = new IntegrationLibrary({ dataDir, papersDir });
    let status = await library.call('status', {}, localActor());
    let migrationEnabled = status.migrationEnabled;
    const changeEpoch = crypto.randomBytes(12).toString('hex');
    let changeRevision = 0, libraryRevision = 0, notesRevision = 0;
    function markChanged(kind = 'library') {
      changeRevision++;
      if (kind === 'notes') notesRevision = changeRevision;
      else libraryRevision = changeRevision;
    }
    function changesSince(seen) {
      const revision = seen?.epoch === changeEpoch && Number.isSafeInteger(seen.revision) ? seen.revision : -1;
      if (revision === changeRevision) return null;
      return { epoch: changeEpoch, revision: changeRevision, library: libraryRevision > revision, notes: notesRevision > revision };
    }
    const broker = new OperationBroker({
      stateDir: path.join(dataDir, 'codex-integration-v1', 'jobs'),
      getPaper: (params, actor) => library.call('prt_get_paper', { paperId: params.paperId, documentRevision: params.documentRevision }, actor),
      pinPdf: (params, actor) => library.pinPdf(params, actor),
    });
    const dispatch = async (method, params, actor) => {
      if (method === 'prt_get_status') return { libraryId: status.libraryId, connected: true,
        migrationEnabled: await library.migrationEnabled(), reader: 'browser', backgroundWithoutWindows: false };
      if (BROKER_METHODS.has(method)) return broker.call(method, params, actor);
      try {
        const result = await library.call(method, params, actor);
        if (NOTE_WRITES.has(method)) markChanged('notes');
        if (LIBRARY_WRITES.has(method)) markChanged('library');
        if (method === 'enable_migration' && result.migrationEnabled) migrationEnabled = true;
        return result;
      } finally {
        if (!migrationEnabled && actor.internal === true && actor.paperIds === '*' && (NOTE_READS.has(method) || NOTE_WRITES.has(method))) {
          const enabled = await library.migrationEnabled().catch(() => false);
          if (enabled && !migrationEnabled) {
            migrationEnabled = true;
            markChanged('library');
          }
        }
      }
    };
    connections = await startConnectionService({ libraryId: status.libraryId, dispatch,
      command: process.execPath, argsPrefix: [path.join(__dirname, 'mcp-bridge.js')], settingsDir,
      supportedTools: TOOL_DEFINITIONS.map(row => row[0]),
      hasPaper: async paperId => { try { await library.call('prt_get_paper', { paperId }, localActor()); return true; } catch { return false; } },
    });
    const workingDir = path.join(dataDir, 'codex-integration-v1', 'runtime-work');
    await fs.mkdir(workingDir, { recursive: true });
    runtime = new CodexRuntime({ storeDir: path.join(dataDir, 'codex-integration-v1', 'conversations'), workingDir,
      ...(codexExecutable ? { executable: codexExecutable, executableArgs: codexArgs } : {}) });
    const conversationGrants = new Map();
    const conversationChains = new Map();
    function serializeConversation(id, work) {
      const action = (conversationChains.get(id) || Promise.resolve()).then(work);
      const tail = action.catch(() => {});
      conversationChains.set(id, tail);
      void tail.then(() => { if (conversationChains.get(id) === tail) conversationChains.delete(id); });
      return action;
    }
    const metadataDir = await ensureSubdirectory(path.join(dataDir, 'codex-integration-v1'), 'conversation-settings');
    const validConversation = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}$/.test(value) && !/[\r\n]/.test(value);
    async function readConversation(conversationId) {
      if (!validConversation(conversationId)) throw error('INVALID_ARGUMENT');
      const file = path.join(metadataDir, crypto.createHash('sha256').update(conversationId).digest('hex') + '.json');
      try {
        const { value } = await readJson(file);
        if (value.conversationId !== conversationId || !['local', 'codex'].includes(value.provider)
          || (value.accessMode !== undefined && !validAccessMode(value.accessMode))
          || !(value.paperIds === '*' || validPaperList(value.paperIds))
          || (value.scopePaperIds !== undefined && (value.paperIds !== '*' || !validPaperList(value.scopePaperIds)))
          || !Number.isSafeInteger(value.revision)) throw error('STORE_CORRUPT');
        return { file, value: { accessMode: 'read-only', ...value } };
      } catch (failure) {
        if (failure.code !== 'ENOENT' && failure.code !== 'FILE_NOT_FOUND') throw failure;
        // A new conversation starts with the last connection, model and permission the user chose.
        // The permission is offered even while the connection is local, so switching that new
        // conversation to Codex shows the remembered choice; configure stores read-only for local.
        const preferred = await readPreference();
        return { file, value: { conversationId, provider: preferred.provider, model: preferred.model,
          accessMode: preferred.accessMode,
          paperIds: preferred.provider === 'codex' ? '*' : [], revision: 0 } };
      }
    }
    const preferenceFile = path.join(metadataDir, 'default-connection.json');
    async function readPreference() {
      try {
        const { value } = await readJson(preferenceFile);
        if (['local', 'codex'].includes(value?.provider) && typeof value.model === 'string' && value.model.length <= 200) {
          return { provider: value.provider, model: value.provider === 'codex' ? value.model : '',
            accessMode: validAccessMode(value.accessMode) ? value.accessMode : 'read-only' };
        }
      } catch { /* Missing or unreadable: fall back to the existing model connection. */ }
      return { provider: 'local', model: '', accessMode: 'read-only' };
    }
    async function conversation(value) {
      if (!validConversation(value.conversationId)) throw error('INVALID_ARGUMENT');
      return serializeConversation(value.conversationId, async () => {
        const saved = await readConversation(value.conversationId);
        if (value.action === 'get') return saved.value;
        if (value.action !== 'configure' || saved.value.deleted) throw error('CONVERSATION_DELETED');
        if (value.accessMode !== undefined && !validAccessMode(value.accessMode)) throw error('INVALID_ARGUMENT');
        if (!['local', 'codex'].includes(value.provider) || typeof value.model !== 'string' || value.model.length > 200
          || value.expectedRevision !== saved.value.revision
          || !(value.provider === 'codex' && value.paperIds === '*' || validPaperList(value.paperIds))) throw error('REVISION_CONFLICT');
        const events = await runtime.call('events', { conversationId: value.conversationId });
        if (events.deleted) throw error('CONVERSATION_DELETED');
        if (events.run && ['queued', 'starting', 'running', 'cancelling'].includes(events.run.status)) throw error('TASK_RUNNING');
        const paperIds = normalizedScope(value.paperIds);
        const previous = saved.value;
        const promotion = events.run && previous.provider === 'codex' && value.provider === 'codex'
          && Array.isArray(previous.paperIds) && paperIds === '*';
        if (promotion && (events.scope?.libraryId !== status.libraryId || !sameScope(events.scope.paperIds, previous.paperIds))) throw error('CONVERSATION_SCOPE_CHANGED');
        if (events.run && !promotion && (previous.provider !== value.provider || !sameScope(previous.paperIds, paperIds))) throw error('CONVERSATION_SCOPE_CHANGED');
        if (Array.isArray(paperIds)) for (const paperId of paperIds) await library.call('prt_get_paper', { paperId }, localActor());
        const scopePaperIds = promotion ? previous.paperIds : previous.scopePaperIds;
        const next = { conversationId: value.conversationId, provider: value.provider, model: value.model, paperIds,
          accessMode: value.provider === 'codex' ? value.accessMode ?? previous.accessMode : 'read-only',
          ...(paperIds === '*' && scopePaperIds ? { scopePaperIds } : {}), revision: previous.revision + 1 };
        await writeJson(saved.file, next);
        // Explicit choices persist as the default for later conversations (all windows), including
        // the permission mode: otherwise every new conversation silently dropped back to read-only.
        // Choosing the original model connection keeps the remembered Codex permission for later.
        if (value.remember !== false) await writeJson(preferenceFile, { provider: next.provider, model: next.provider === 'codex' ? next.model : '',
          accessMode: next.provider === 'codex' ? next.accessMode : (await readPreference()).accessMode }).catch(() => {});
        return next;
      });
    }
    async function runtimeCall(method, params) {
      if (!['start', 'resume', 'delete'].includes(method)) return runtime.call(method, params);
      const conversationId = params.conversationId;
      if (!validConversation(conversationId)) throw error('INVALID_ARGUMENT');
      return serializeConversation(conversationId, async () => {
        if (method === 'delete') {
          const result = await runtime.call(method, params);
          const grant = conversationGrants.get(conversationId);
          if (grant) { await connections.revoke({ connectionId: grant.connectionId }); conversationGrants.delete(conversationId); }
          const saved = await readConversation(conversationId);
          if (!saved.value.deleted) await writeJson(saved.file, { ...saved.value, deleted: true, revision: saved.value.revision + 1 });
          return result;
        }
        const configured = (await readConversation(conversationId)).value;
        if (configured.deleted || configured.provider !== 'codex') throw error('CODEX_NOT_SELECTED');
        if (params.accessMode !== undefined && params.accessMode !== configured.accessMode) throw error('PERMISSION_DENIED');
        if (!params.context || params.context.libraryId !== status.libraryId
          || !(params.context.paperIds === '*' || validPaperList(params.context.paperIds))) throw error('INVALID_SCOPE');
        const paperIds = normalizedScope(params.context.paperIds);
        const priorScope = configured.scopePaperIds;
        const replayScopeOnly = configured.paperIds === '*' && Array.isArray(priorScope) && sameScope(paperIds, priorScope);
        if (!replayScopeOnly && !sameScope(paperIds, configured.paperIds)) throw error('CONVERSATION_SCOPE_CHANGED');
        const windowId = params.context.windowId || null;
        const scoped = { ...params, model: configured.model || undefined, accessMode: configured.accessMode,
          context: { libraryId: status.libraryId, paperIds, windowId },
          allowScopeExpansion: paperIds === '*' && Array.isArray(priorScope), replayScopeOnly };
        const current = await runtime.call('events', { conversationId });
        if (current.deleted) throw error('CONVERSATION_DELETED');
        if (replayScopeOnly) return runtime.call(method, scoped);
        // The runtime checks the durable request receipt before its busy check.
        if (current.run && ['queued', 'starting', 'running', 'cancelling'].includes(current.run.status)) {
          return runtime.call(method, scoped);
        }
        if (Array.isArray(paperIds)) for (const paperId of paperIds) await library.call('prt_get_paper', { paperId }, localActor());
        const fingerprint = JSON.stringify([paperIds, windowId]);
        let grant = conversationGrants.get(conversationId);
        if (!grant || grant.fingerprint !== fingerprint || grant.expiresAt < Date.now() + 60000) {
          if (grant) {
            await connections.revoke({ connectionId: grant.connectionId });
            conversationGrants.delete(conversationId);
          }
          grant = { ...await connections.pairInternal({ paperIds, scopePaperIds: priorScope, windowId, conversationId,
            capabilities: paperIds === '*' ? CAPABILITIES : SCOPED_TASK_CAPABILITIES,
            expiresAt: Date.now() + 24 * 60 * 60 * 1000 }), fingerprint };
          conversationGrants.set(conversationId, grant);
        }
        const env = settingsDir || process.env.PRT_INTEGRATION_SETTINGS_DIR
          ? { PRT_INTEGRATION_SETTINGS_DIR: path.resolve(settingsDir || process.env.PRT_INTEGRATION_SETTINGS_DIR) } : {};
        await runtime.setBridgeConfig(conversationId, { command: grant.command, args: grant.args, cwd: workingDir, env });
        return runtime.call(method, scoped);
      });
    }
    const workerToken = crypto.randomBytes(32).toString('hex');
    let workerPort = 0;
    workerServer = http.createServer(async (req, res) => {
      try {
        if (req.headers.host !== `127.0.0.1:${workerPort}` || !sameOrigin(req, workerPort)) throw error('PERMISSION_DENIED');
        const url = new URL(req.url, `http://127.0.0.1:${workerPort}`);
        if (url.pathname.startsWith('/api/')) {
          const supplied = req.headers['x-prt-worker'];
          if (typeof supplied !== 'string' || supplied.length !== workerToken.length
            || !crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(workerToken))) throw error('PERMISSION_DENIED');
          if (url.pathname === '/api/integration/worker/pdf' && ['GET', 'HEAD'].includes(req.method)) {
            const bytes = broker.workerRange(url.searchParams.get('workerId'), url.searchParams.get('ticket'));
            const headers = { 'Content-Type': 'application/pdf', 'Accept-Ranges': 'bytes', 'Cross-Origin-Resource-Policy': 'same-origin' };
            let start = 0, end = bytes.length - 1, code = 200;
            if (req.headers.range) {
              const match = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range);
              if (!match || (start = Number(match[1])) >= bytes.length || (end = match[2] ? Number(match[2]) : end) < start || end >= bytes.length) {
                return send(res, 416, {}, { 'Content-Range': `bytes */${bytes.length}` });
              }
              code = 206; headers['Content-Range'] = `bytes ${start}-${end}/${bytes.length}`;
            }
            headers['Content-Length'] = end - start + 1;
            return send(res, code, req.method === 'HEAD' ? Buffer.alloc(0) : bytes.subarray(start, end + 1), headers);
          }
          if (req.method !== 'POST') throw error('METHOD_NOT_ALLOWED');
          const value = await body(req, 6 * 1024 * 1024);
          if (url.pathname === '/api/integration/worker/poll') return send(res, 200, await broker.workerPoll(value));
          if (url.pathname === '/api/integration/worker/ack') return send(res, 200, await broker.workerAck(value));
          throw error('METHOD_NOT_ALLOWED');
        }
        if (req.method !== 'GET' || !(url.pathname === '/integration-worker.html' || /^\/(?:js|vendor)\/[\w./-]+$/.test(url.pathname))
          || url.pathname.split('/').includes('..')) throw error('NOT_FOUND');
        const target = path.resolve(publicDir, '.' + url.pathname);
        if (!target.startsWith(path.resolve(publicDir) + path.sep)) throw error('NOT_FOUND');
        const data = await fs.readFile(target);
        const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.json': 'application/json' };
        return send(res, 200, data, { 'Content-Type': mime[path.extname(target)] || 'application/octet-stream',
          'Content-Security-Policy': "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self' blob:; img-src 'self' blob: data:; style-src 'unsafe-inline'; font-src 'self' blob: data:; base-uri 'none'; form-action 'none'",
          'Referrer-Policy': 'no-referrer' });
      } catch (failure) { if (!res.headersSent) report(res, failure); else res.end(); }
    });
    await new Promise((resolve, reject) => { workerServer.once('error', reject); workerServer.listen(0, '127.0.0.1', resolve); });
    workerPort = workerServer.address().port;
    return {
      library, broker, connections, runtime, localActor, dispatch, markChanged,
      async refresh() { status = await library.call('status', {}, localActor()); return status; },
      get status() { return status; },
      async route(req, res, url) {
        const route = url.pathname;
        if (!route.startsWith('/api/integration/') && route !== '/api/codex/call') return false;
        try {
          if (req.method !== 'POST') throw error('METHOD_NOT_ALLOWED');
          const value = await body(req, route === '/api/codex/call' ? 12 * 1024 * 1024 : route === '/api/integration/window/app-result' ? APP_RESULT_BODY : 512 * 1024);
          if (route === '/api/codex/call' && !(['start', 'resume'].includes(value.method) && Array.isArray(value.params?.images))
            && Buffer.byteLength(JSON.stringify(value)) > 512 * 1024) throw error('PAYLOAD_TOO_LARGE');
          let result;
          if (route === '/api/integration/call') {
            if (typeof value.method !== 'string' || !value.params || typeof value.params !== 'object' || Array.isArray(value.params)) throw error('INVALID_ARGUMENT');
            result = await dispatch(value.method, value.params, localActor());
            if (LOCAL_METHODS.has(value.method)) await this.refresh();
          } else if (route === '/api/integration/window/poll') result = { ...broker.windowPoll(value), changed: changesSince(value.seenChange) };
          else if (route === '/api/integration/conversation') result = await conversation(value);
          else if (route === '/api/integration/window/authorize') result = await broker.windowAuthorize(value);
          else if (route === '/api/integration/window/ack') result = broker.windowAck(value);
          else if (route === '/api/integration/window/app-result') result = broker.windowAppResult(value);
          else if (route === '/api/integration/connections/pair') result = await connections.pair(value);
          else if (route === '/api/integration/connections/list') result = connections.list();
          else if (route === '/api/integration/connections/revoke') result = await connections.revoke(value);
          else if (route === '/api/integration/worker/bootstrap') {
            const workerId = 'worker_' + crypto.randomBytes(16).toString('hex');
            result = { url: `http://127.0.0.1:${workerPort}/integration-worker.html#token=${workerToken}&workerId=${workerId}`, workerId, native: false };
          } else if (route === '/api/codex/call') result = await runtimeCall(value.method, value.params || {});
          else throw error('METHOD_NOT_ALLOWED');
          send(res, 200, result);
        } catch (failure) { report(res, failure); }
        return true;
      },
      async close() {
        await runtime.close();
        await connections.close();
        workerServer.closeAllConnections();
        await new Promise(resolve => workerServer.close(resolve));
        await guard.close();
      },
    };
  } catch (failure) {
    if (runtime) await runtime.close().catch(() => {});
    if (connections) await connections.close().catch(() => {});
    workerServer?.close();
    await guard.close();
    throw failure;
  }
}

module.exports = { createAppService, localActor, sameOrigin };

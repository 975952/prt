'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { directory, validateChain, readVerified, rootPath } = require('./library-fs');

const TOOL_DEFINITIONS = require('./mcp-tools.json');
const TOOL_CAPABILITIES = new Map(TOOL_DEFINITIONS.map(([name, , capability]) => [name, capability]));
const CAPABILITIES = new Set(TOOL_CAPABILITIES.values());
const MAX_LINE = 12 * 1024 * 1024;
const MAX_REQUEST = 512 * 1024;
const MAX_GRANTS = 256;
const CALL_TIMEOUT = 122000;
const MAX_GRANT_TIME = 30 * 24 * 60 * 60 * 1000;
const MIN_GRANT_TIME = 60 * 1000;
const libraryIdValid = value => /^(?:lib_)[0-9a-f]{32}$/.test(value || '') && value.length === 36;
const connectionIdValid = value => /^(?:conn_)[0-9a-f]{32}$/.test(value || '') && value.length === 37;
const paperIdValid = value => /^(?:paper_)[0-9a-f]{32}$/.test(value || '') && value.length === 38;
const secretValid = value => /^[0-9a-f]{64}$/.test(value || '') && value.length === 64;
const windowIdValid = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}(?![\s\S])/.test(value);
const conversationIdValid = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,191}(?![\s\S])/.test(value);

class TransportError extends Error {
  constructor(code, details) {
    super(code);
    this.code = code;
    this.details = details;
  }
}

function settingsRoot(override) {
  return path.resolve(override || process.env.PRT_INTEGRATION_SETTINGS_DIR || (
    process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'prt', 'integration-v1') :
      path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), 'prt', 'integration-v1')));
}

function pipePath(root, libraryId, instanceId) {
  if (process.platform === 'win32') return '\\\\.\\pipe\\prt-mcp-v1-' + libraryId + '-' + instanceId;
  // Unix sockets have a small byte limit, independent of normal filesystem paths.
  // A fixed, private per-user directory also works when client TMPDIR differs.
  const name = crypto.createHash('sha256').update(JSON.stringify([root, libraryId, instanceId])).digest('hex');
  return path.join('/tmp', `prt-mcp-${process.getuid()}`, `${name}.sock`);
}

async function checkSocketDirectory(address, create = false) {
  if (process.platform === 'win32') return;
  const folder = path.dirname(address);
  if (create) await fs.mkdir(folder, { mode: 0o700 }).catch(error => {
    if (error.code !== 'EEXIST') throw error;
  });
  let entry;
  try { entry = await fs.lstat(folder); }
  catch (error) { throw new TransportError(error.code === 'ENOENT' ? 'app_not_running' : 'settings_permissions'); }
  if (!entry.isDirectory() || entry.isSymbolicLink() || entry.uid !== process.getuid() || (entry.mode & 0o077) !== 0) {
    throw new TransportError('settings_permissions');
  }
}

async function readRecord(file) {
  const record = await readVerified(file, MAX_REQUEST);
  return JSON.parse(record.bytes.toString('utf8'));
}

async function secureSettings(folder, credentials) {
  await fs.mkdir(credentials, { recursive: true, mode: 0o700 });
  const chain = await directory(credentials);
  if (process.platform === 'win32') {
    const system = process.env.SystemRoot || 'C:\\Windows';
    if (!path.isAbsolute(system)) throw new TransportError('settings_permissions');
    const powershell = path.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const script = String.raw`
$ErrorActionPreference = 'Stop'
$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
foreach ($target in ($env:PRT_SETTINGS_ACL_TARGETS | ConvertFrom-Json)) {
  $item = Get-Item -LiteralPath $target -Force
  if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Invalid directory' }
  $acl = New-Object System.Security.AccessControl.DirectorySecurity
  $acl.SetAccessRuleProtection($true, $false)
  $rule = New-Object System.Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
  $acl.AddAccessRule($rule)
  $item.SetAccessControl($acl)
}
foreach ($item in (Get-ChildItem -LiteralPath $env:PRT_SETTINGS_ACL_CREDENTIALS -File -Force)) {
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Invalid credential file' }
  $acl = New-Object System.Security.AccessControl.FileSecurity
  $acl.SetAccessRuleProtection($true, $false)
  $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'Allow')))
  $item.SetAccessControl($acl)
}`;
    try {
      await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
        { windowsHide: true, timeout: 15000, env: { ...process.env, PRT_SETTINGS_ACL_TARGETS: JSON.stringify([folder, credentials]), PRT_SETTINGS_ACL_CREDENTIALS: credentials } });
    } catch { throw new TransportError('settings_permissions'); }
  } else {
    for (const dir of [folder, credentials]) {
      const entry = await fs.lstat(dir);
      if (entry.uid !== process.getuid()) throw new TransportError('settings_permissions');
      await fs.chmod(dir, 0o700);
    }
    for (const name of await fs.readdir(credentials)) {
      const file = path.join(credentials, name);
      const entry = await fs.lstat(file);
      if (!entry.isFile() || entry.nlink !== 1 || entry.uid !== process.getuid()) throw new TransportError('settings_permissions');
      await fs.chmod(file, 0o600);
    }
  }
  await validateChain(chain);
}

async function writeRecord(file, value) {
  const temp = file + '.' + crypto.randomUUID() + '.tmp';
  const fd = await fs.open(temp, 'wx', 0o600);
  try {
    await fd.writeFile(JSON.stringify(value));
    await fd.sync();
    await fd.close();
    await fs.rename(temp, file);
  } finally {
    await fd.close().catch(() => {});
    await fs.unlink(temp).catch(() => {});
  }
}

async function readCredential(root, libraryId, connectionId) {
  if (!libraryIdValid(libraryId) || !connectionIdValid(connectionId)) throw new TransportError('invalid_connection');
  const filename = path.join(root, libraryId, 'credentials', `${connectionId}.json`);
  let record;
  try { record = await readRecord(filename); } catch (err) {
    if (err.code === 'ENOENT') throw new TransportError('connection_not_found');
    throw new TransportError('connection_unavailable');
  }
  if (record.libraryId !== libraryId || record.connectionId !== connectionId || !secretValid(record.secret) ||
      !Number.isSafeInteger(record.expiresAt) || !Array.isArray(record.capabilities) || !record.capabilities.includes('read') ||
      !record.capabilities.every(capability => CAPABILITIES.has(capability)) ||
      (record.paperIds !== '*' && !(Array.isArray(record.paperIds) && record.paperIds.every(paperIdValid))) ||
      (record.windowId != null && !windowIdValid(record.windowId))) {
    throw new TransportError('invalid_connection');
  }
  return record;
}

function assertRecordActive(record) {
  if (record.revokedAt) throw new TransportError('connection_revoked');
  if (record.expiresAt <= Date.now()) throw new TransportError('connection_expired');
}

function boundedLine(socket, limit, onLine) {
  let pending = Buffer.alloc(0);
  socket.on('data', bytes => {
    const newline = bytes.indexOf(10);
    const end = newline < 0 ? bytes.length : newline;
    if (pending.length + end > limit) { socket.destroy(); return; }
    pending = Buffer.concat([pending, bytes.subarray(0, end)]);
    if (newline < 0) return;
    socket.pause();
    let message;
    try { message = JSON.parse(pending.toString('utf8')); } catch { socket.destroy(); return; }
    onLine(message);
  });
}

function publicGrant({ libraryId, connectionId, expiresAt, paperIds, capabilities, createdAt, revokedAt, internal, windowId, scopeId, conversationId }) {
  return { libraryId, connectionId, expiresAt, paperIds, capabilities, createdAt, ...(revokedAt ? { revokedAt } : {}),
    ...(internal ? { internal: true, windowId: windowId ?? null, scopeId, conversationId: conversationId ?? null } : {}) };
}

/** A ready-to-run `claude mcp add` line; arguments are quoted for both POSIX shells and PowerShell. */
function claudeCommand(command, args) {
  const quote = value => /^[A-Za-z0-9_./:=@-]+$/.test(value) ? value : (process.platform === 'win32' ? '"' + value.replace(/"/g, '\\"') + '"' : "'" + value.replace(/'/g, "'\\''") + "'");
  return ['claude', 'mcp', 'add', 'prt', '-s', 'user', '--', command, ...args].map(quote).join(' ');
}

function grantArgs(libraryId, connectionId) {
  return ['--library-id', libraryId, '--connection-id', connectionId];
}

async function startConnectionService({ libraryId, dispatch, command, argsPrefix = [], settingsDir, supportedTools, hasPaper }) {
  if (!libraryIdValid(libraryId) || typeof dispatch !== 'function' || typeof command !== 'string' || !command) {
    throw new TransportError('invalid_service');
  }
  const requestedRoot = settingsRoot(settingsDir);
  await fs.mkdir(requestedRoot, { recursive: true, mode: 0o700 });
  const root = await rootPath(requestedRoot);
  const folder = path.join(root, libraryId);
  const credentials = path.join(folder, 'credentials');
  await secureSettings(folder, credentials);
  const instanceId = crypto.randomBytes(16).toString('hex');
  const address = pipePath(root, libraryId, instanceId);
  await checkSocketDirectory(address, true);
  const metadata = path.join(folder, 'instance.json');
  const active = new Map();
  const exposed = new Set(supportedTools || TOOL_CAPABILITIES.keys());
  let pendingPairs = Promise.resolve();
  let clients = 0;

  const server = net.createServer(socket => {
    if (++clients > 24) { --clients; socket.destroy(); return; }
    socket.on('close', () => { --clients; });
    socket.on('error', () => {});
    socket.setTimeout(CALL_TIMEOUT + 3000, () => socket.destroy());
    boundedLine(socket, MAX_REQUEST, async request => {
      let response;
      try {
        if (!request || request.libraryId !== libraryId || !secretValid(request.secret)) throw new TransportError('invalid_connection');
        const grant = active.get(request.connectionId);
        if (!grant) throw new TransportError('connection_not_found');
        const assertActive = () => {
          if (!grant || grant.revokedAt || grant.revoking || active.get(grant.connectionId) !== grant) throw new TransportError('connection_revoked');
          assertRecordActive(grant);
          return true;
        };
        if (!crypto.timingSafeEqual(Buffer.from(request.secret), Buffer.from(grant.secret))) throw new TransportError('invalid_connection');
        assertActive();
        const exposedToGrant = name => exposed.has(name) && !(grant.internal && name === 'prt_search_web');
        if (request.method === '$tools') {
          response = { ok: true, value: [...exposed].filter(name => exposedToGrant(name) && grant.capabilities.includes(TOOL_CAPABILITIES.get(name))) };
        } else {
          const capability = TOOL_CAPABILITIES.get(request.method);
          if (!exposedToGrant(request.method) || !capability) throw new TransportError('unsupported_tool');
          if (!grant.capabilities.includes(capability)) throw new TransportError('permission_denied');
          const params = request.params ?? {};
          if (!params || typeof params !== 'object' || Array.isArray(params)) throw new TransportError('invalid_arguments');
          if (params.paperId && grant.paperIds !== '*' && !grant.paperIds.includes(params.paperId)) throw new TransportError('permission_denied');
          const actor = Object.freeze({ ...publicGrant(grant), scopeId: grant.scopeId || grant.connectionId, assertActive });
          grant.inFlight++;
          try {
            const value = await dispatch(request.method, params, actor);
            assertActive();
            response = { ok: true, value };
          } finally {
            grant.inFlight--;
            if (grant.inFlight === 0) grant.drained?.();
          }
        }
      } catch (err) {
        response = { ok: false, error: { code: /^[a-zA-Z_]{1,80}$/.test(err?.code || '') ? err.code : 'operation_failed', ...(err?.details !== undefined ? { details: err.details } : {}) } };
      }
      let output = JSON.stringify(response) + '\n';
      if (Buffer.byteLength(output) > MAX_LINE) output = '{"ok":false,"error":{"code":"result_too_large"}}\n';
      socket.end(output);
    });
  });

  for (const filename of await fs.readdir(credentials)) {
    if (!filename.endsWith('.json')) continue;
    const connectionId = filename.slice(0, -5);
    try {
      const record = await readCredential(root, libraryId, connectionId);
      if (record.internal) await fs.unlink(path.join(credentials, filename)).catch(() => {});
      else active.set(connectionId, { ...record, inFlight: 0 });
    } catch { /* invalid records cannot authorize requests */ }
  }

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(address, () => { server.removeListener('error', reject); resolve(); });
  });
  server.on('error', () => {});
  try {
    await writeRecord(metadata, { libraryId, instanceId, pid: process.pid });
  } catch (error) {
    server.close();
    throw error;
  }

  function pair(body = {}, internal = false) {
      const pair = pendingPairs.then(async () => {
        if ([...active.values()].filter(grant => !grant.revokedAt && grant.expiresAt > Date.now()).length >= MAX_GRANTS) throw new TransportError('too_many_connections');
        const paperIds = body.paperIds;
        const requested = body.capabilities ?? ['read'];
        if ((paperIds !== '*' && !(Array.isArray(paperIds) && (internal || paperIds.length) && paperIds.length <= 250 && paperIds.every(paperIdValid))) ||
            !Array.isArray(requested) || requested.length > 16 || !requested.every(item => CAPABILITIES.has(item))) throw new TransportError('invalid_grant');
        const priorScope = internal ? body.scopePaperIds : undefined;
        if (priorScope !== undefined && (paperIds !== '*' || !Array.isArray(priorScope)
          || priorScope.length > 250 || !priorScope.every(paperIdValid))) throw new TransportError('invalid_grant');
        const windowId = internal ? body.windowId ?? null : null;
        if (windowId !== null && !windowIdValid(windowId)) throw new TransportError('invalid_grant');
        if (internal && !conversationIdValid(body.conversationId)) throw new TransportError('invalid_grant');
        if (paperIds !== '*' && hasPaper) for (const paperId of paperIds) {
          if (!(await hasPaper(paperId))) throw new TransportError('invalid_grant');
        }
        const createdAt = Date.now();
        const expiresAt = body.expiresAt ?? createdAt + 12 * 60 * 60 * 1000;
        if (!Number.isSafeInteger(expiresAt) || expiresAt < createdAt + MIN_GRANT_TIME || expiresAt > createdAt + MAX_GRANT_TIME) {
          throw new TransportError('invalid_expiration');
        }
        const connectionId = 'conn_' + crypto.randomBytes(16).toString('hex');
        const capabilities = requested.filter(item => item !== 'window:control' || !internal || windowId);
        const normalizedPapers = paperIds === '*' ? '*' : [...new Set(paperIds)].sort();
        const scopePapers = priorScope ? [...new Set(priorScope)].sort() : normalizedPapers;
        const scopeId = internal ? 'task_' + crypto.createHash('sha256').update(JSON.stringify([libraryId, body.conversationId, scopePapers])).digest('hex') : null;
        const record = { libraryId, connectionId, expiresAt, createdAt, ...(internal ? { internal: true, windowId, scopeId, conversationId: body.conversationId } : {}),
          paperIds: normalizedPapers, capabilities: [...new Set(['read', ...capabilities])],
          secret: crypto.randomBytes(32).toString('hex') };
        await writeRecord(path.join(credentials, `${connectionId}.json`), record);
        active.set(connectionId, { ...record, inFlight: 0 });
        const args = [...argsPrefix, ...grantArgs(libraryId, connectionId)];
        const name = 'prt_' + libraryId.slice(4);
        const config = `[mcp_servers.${name}]\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify(args)}\n`;
        return { ...publicGrant(record), command, args, config, serverName: name, claudeCommand: claudeCommand(command, args),
          t3Config: JSON.stringify({ mcpServers: { [name]: { command, args } } }, null, 2) };
      });
      pendingPairs = pair.catch(() => {});
      return pair;
  }
  return {
    libraryId,
    pair,
    pairInternal(body) { return pair(body, true); },
    list() { return { connections: [...active.values()].filter(grant => !grant.internal).map(publicGrant) }; },
    revoke({ connectionId } = {}) {
      const revoke = pendingPairs.then(async () => {
        if (!connectionIdValid(connectionId)) throw new TransportError('invalid_connection');
        const grant = active.get(connectionId);
        if (!grant) throw new TransportError('connection_not_found');
        if (grant.revokedAt) return publicGrant(grant);
        grant.revoking = true;
        try {
          // Older approved operations finish or abort before revocation is acknowledged.
          if (grant.inFlight) await new Promise(resolve => { grant.drained = resolve; });
          const revokedAt = Date.now();
          await writeRecord(path.join(credentials, `${connectionId}.json`), { ...publicGrant(grant), ...(grant.internal ? { internal: true } : {}), secret: grant.secret, revokedAt });
          grant.revokedAt = revokedAt;
          return publicGrant(grant);
        } finally { grant.revoking = false; }
      });
      pendingPairs = revoke.catch(() => {});
      return revoke;
    },
    close() { return new Promise(resolve => server.close(resolve)); },
  };
}

async function callConnection({ libraryId, connectionId, root = settingsRoot(), method, params, signal }) {
  try { root = await rootPath(root); }
  catch (error) { throw new TransportError(error.code === 'ENOENT' ? 'connection_not_found' : 'connection_unavailable'); }
  const record = await readCredential(root, libraryId, connectionId);
  assertRecordActive(record);
  let instance;
  try { instance = await readRecord(path.join(root, libraryId, 'instance.json')); }
  catch { throw new TransportError('app_not_running'); }
  if (instance.libraryId !== libraryId || !/^[0-9a-f]{32}$/.test(instance.instanceId || '') || instance.instanceId.length !== 32) {
    throw new TransportError('app_not_running');
  }
  const request = JSON.stringify({ libraryId, connectionId, secret: record.secret, method, params }) + '\n';
  if (Buffer.byteLength(request) > MAX_REQUEST) throw new TransportError('request_too_large');
  if (signal?.aborted) throw new TransportError('request_cancelled');
  const address = pipePath(root, libraryId, instance.instanceId);
  // Validate ownership before a client sends its credential to the endpoint.
  await checkSocketDirectory(address);
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(address);
    let connected = false;
    const abort = () => { reject(new TransportError('request_cancelled')); socket.destroy(); };
    signal?.addEventListener('abort', abort, { once: true });
    socket.setTimeout(CALL_TIMEOUT, () => { reject(new TransportError(connected ? 'outcome_unknown' : 'app_not_running')); socket.destroy(); });
    socket.on('connect', () => { connected = true; socket.write(request); });
    socket.on('error', () => reject(new TransportError(connected ? 'outcome_unknown' : 'app_not_running')));
    socket.on('close', () => {
      signal?.removeEventListener('abort', abort);
      reject(new TransportError(connected ? 'outcome_unknown' : 'app_not_running'));
    });
    boundedLine(socket, MAX_LINE, message => {
      if (message?.ok === true) resolve(message.value);
      else reject(new TransportError(message?.error?.code || 'outcome_unknown', message?.error?.details));
      socket.destroy();
    });
  });
}

module.exports = { startConnectionService, callConnection, settingsRoot, TransportError, TOOL_DEFINITIONS, MAX_REQUEST };

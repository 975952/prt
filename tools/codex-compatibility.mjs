#!/usr/bin/env node
/**
 * Isolated Codex App Server compatibility probe. No prt library is opened.
 * Default: handshake, declared configuration, native MCP image round trip.
 * --live: also make two short model turns and interrupt a third one. Uses the
 * runtime's normal login through official RPCs, never reads/copies auth files.
 * This is an engineering probe, not the production adapter or a sandbox proof.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomInt, createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';

const SELF = fileURLToPath(import.meta.url);
const LIMIT = 8 * 1024 * 1024;
export const DISABLED_FEATURES = ['apps', 'plugins', 'hooks', 'memories', 'shell_tool',
  'shell_snapshot', 'browser_use', 'browser_use_external', 'computer_use',
  'in_app_browser', 'image_generation', 'multi_agent', 'multi_agent_v2',
  'skill_search', 'skill_mcp_dependency_install', 'workspace_dependencies'];

export function probeEnvironment(source = process.env) {
  const allowed = /^(PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|USERPROFILE|HOMEDRIVE|HOMEPATH|HOME|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES|PROGRAMFILES\(X86\)|CODEX_HOME|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|LANG|LC_ALL)$/i;
  return Object.fromEntries(Object.entries(source).filter(([key]) => allowed.test(key)));
}

/** JSON strings are valid TOML basic strings for these controlled values. */
export function toml(value) {
  if (Array.isArray(value)) return `[${value.map(toml).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}=${toml(v)}`).join(',')}}`;
  return JSON.stringify(value);
}

export function configOverrides(workdir, fixture, disableServers = []) {
  const values = {
    approval_policy: 'never', sandbox_mode: 'read-only', web_search: 'disabled',
    project_doc_max_bytes: 0, developer_instructions: '', notify: [],
    model_instructions_file: path.join(workdir, 'instructions.txt'),
    mcp_servers: { ...Object.fromEntries(disableServers.map(name => [name, { enabled: false }])), prt_probe: {
      command: process.execPath, args: [SELF, '--mcp-stdio', fixture], cwd: workdir,
      enabled: true, required: true, startup_timeout_sec: 15, tool_timeout_sec: 20,
      enabled_tools: ['prt_probe_image'],
    } },
  };
  for (const name of DISABLED_FEATURES) values[`features.${name}`] = false;
  return Object.entries(values).flatMap(([key, value]) => ['-c', `${key}=${toml(value)}`]);
}

export class RpcClient extends EventEmitter {
  constructor(command, args, { cwd, env, timeout = 20000, maxLineBytes = LIMIT } = {}) {
    super();
    this.nextId = 0;
    this.pending = new Map();
    this.messages = [];
    this.timeout = timeout;
    this.stderrBytes = 0;
    this.protocolErrors = 0;
    this.child = spawn(command, args, { cwd, env, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
    this.closed = false;
    this.exit = new Promise(resolve => this.child.once('close', (code, signal) => {
      this.closed = true;
      this.fail(new Error(`App Server exited (${code ?? signal ?? 'unknown'}).`));
      resolve({ code, signal });
    }));
    this.child.on('error', error => this.fail(new Error(`Cannot start App Server (${error.code || 'spawn failed'}).`)));
    this.child.stdin.on('error', () => this.fail(new Error('App Server input pipe closed.')));
    this.child.stderr.on('data', chunk => { this.stderrBytes += chunk.length; });
    let buffered = '';
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', chunk => {
      buffered += chunk;
      if (Buffer.byteLength(buffered, 'utf8') > maxLineBytes) {
        this.protocolErrors++;
        buffered = '';
        this.fail(new Error('App Server protocol line exceeded the limit.'));
        this.child.kill();
        return;
      }
      let newline;
      while ((newline = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, newline).replace(/\r$/, '');
        buffered = buffered.slice(newline + 1);
        if (!line) continue;
        let message;
        try { message = JSON.parse(line); } catch {
          this.protocolErrors++;
          this.fail(new Error('Non-JSON output on App Server stdout.'));
          continue;
        }
        if (message.method && Object.hasOwn(message, 'id')) {
          // A diagnostic must never approve side effects or execute unknown tools.
          if (['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(message.method)) this.send({ id: message.id, result: { decision: 'decline' } });
          else this.send({ id: message.id, error: { code: -32601, message: 'Unsupported in compatibility probe' } });
          this.emit('serverRequest', message.method);
        } else if (Object.hasOwn(message, 'id')) {
          const item = this.pending.get(message.id);
          if (!item) continue;
          this.pending.delete(message.id);
          clearTimeout(item.timer);
          if (message.error) {
            const error = new Error(`RPC ${item.method} failed (${message.error.code ?? 'unknown'}): ${message.error.message || 'unspecified'}`);
            error.rpcCode = message.error.code;
            item.reject(error);
          } else item.resolve(message.result);
        } else if (message.method) {
          // Bounded retention supports notifications that precede an RPC reply.
          this.messages.push(message);
          if (this.messages.length > 1000) this.messages.shift();
          this.emit('notification', message);
        }
      }
    });
  }
  fail(error) {
    this.failure = error;
    for (const item of this.pending.values()) { clearTimeout(item.timer); item.reject(error); }
    this.pending.clear();
    this.emit('failure', error);
  }
  send(message) {
    if (this.closed || !this.child.stdin.writable) throw new Error('App Server is not running.');
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }
  request(method, params = {}, timeout = this.timeout) {
    if (this.failure) return Promise.reject(this.failure);
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`RPC ${method} timed out.`)); }, timeout);
      this.pending.set(id, { resolve, reject, timer, method });
      try { this.send({ id, method, params }); } catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }
  waitFor(predicate, timeout = this.timeout) {
    const existing = this.messages.find(predicate);
    if (existing) return Promise.resolve(existing);
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      const cleanup = () => { clearTimeout(timer); this.off('notification', listener); this.off('failure', failed); };
      const listener = message => { if (predicate(message)) { cleanup(); resolve(message); } };
      const failed = error => { cleanup(); reject(error); };
      const timer = setTimeout(() => { cleanup(); reject(new Error('Notification timed out.')); }, timeout);
      this.on('notification', listener);
      this.on('failure', failed);
    });
  }
  async initialize() {
    const result = await this.request('initialize', { clientInfo: { name: 'prt_compatibility_probe', title: 'prt compatibility probe', version: '0.1.0' }, capabilities: { experimentalApi: false } });
    this.send({ method: 'initialized', params: {} });
    return result;
  }
  async close() {
    if (this.closed) return { graceful: true, exited: true };
    this.child.stdin.end();
    let timer;
    const ended = await Promise.race([this.exit.then(() => true), new Promise(resolve => { timer = setTimeout(() => resolve(false), 2500); })]);
    clearTimeout(timer);
    if (!ended) {
      if (process.platform === 'win32' && this.child.pid && !this.closed) {
        // Only the process tree launched by this instance is targeted.
        spawnSync('taskkill.exe', ['/PID', String(this.child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 10000 });
      } else if (!this.closed) this.child.kill('SIGKILL');
      await Promise.race([this.exit, new Promise(resolve => { timer = setTimeout(resolve, 2000); })]);
      clearTimeout(timer);
    }
    return { graceful: ended, exited: this.closed };
  }
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) { crc ^= byte; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0); }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const result = Buffer.alloc(data.length + 12);
  result.writeUInt32BE(data.length, 0); result.write(type, 4); data.copy(result, 8);
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
  return result;
}
const DIGITS = ['11111/10001/10011/10101/11001/10001/11111', '00100/01100/00100/00100/00100/00100/01110',
  '11111/00001/00001/11111/10000/10000/11111', '11111/00001/00001/01111/00001/00001/11111',
  '10001/10001/10001/11111/00001/00001/00001', '11111/10000/10000/11111/00001/00001/11111',
  '11111/10000/10000/11111/10001/10001/11111', '11111/00001/00010/00100/01000/01000/01000',
  '11111/10001/10001/11111/10001/10001/11111', '11111/10001/10001/11111/00001/00001/11111'];
export function challengePng(answer) {
  if (!/^\d{5}$/.test(answer)) throw new Error('Expected exactly five digits.');
  const scale = 12, width = 420, height = 132, stride = 1 + width * 3;
  const pixels = Buffer.alloc(stride * height, 255);
  for (let y = 0; y < height; y++) pixels[y * stride] = 0;
  for (let d = 0; d < answer.length; d++) {
    const rows = DIGITS[Number(answer[d])].split('/');
    for (let y = 0; y < 7; y++) for (let x = 0; x < 5; x++) if (rows[y][x] === '1') {
      for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
        const offset = (24 + y * scale + dy) * stride + 1 + (24 + d * 78 + x * scale + dx) * 3;
        pixels.fill(18, offset, offset + 3);
      }
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

export async function serveMcp(fixture) {
  const image = await fs.readFile(fixture);
  if (image.length > 1024 * 1024 || !image.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) throw new Error('Invalid probe PNG.');
  const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const respond = (id, result, error) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...(error ? { error } : { result }) })}\n`);
  input.on('line', line => {
    if (Buffer.byteLength(line) > 65536) return;
    let request; try { request = JSON.parse(line); } catch { return respond(null, null, { code: -32700, message: 'Parse error' }); }
    if (!Object.hasOwn(request, 'id')) return;
    if (request.method === 'initialize') return respond(request.id, { protocolVersion: request.params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'prt-compatibility-image', version: '0.1.0' } });
    if (request.method === 'ping') return respond(request.id, {});
    if (request.method === 'tools/list') return respond(request.id, { tools: [{ name: 'prt_probe_image', description: 'Return the diagnostic image. Read the five digits directly from the attached image; no text transcript is available.', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } }] });
    if (request.method === 'tools/call' && request.params?.name === 'prt_probe_image') {
      if (Object.keys(request.params.arguments || {}).length) return respond(request.id, { isError: true, content: [{ type: 'text', text: 'This tool accepts no arguments.' }] });
      return respond(request.id, { content: [{ type: 'image', data: image.toString('base64'), mimeType: 'image/png' }] });
    }
    if (request.method === 'resources/list') return respond(request.id, { resources: [] });
    if (request.method === 'resources/templates/list') return respond(request.id, { resourceTemplates: [] });
    return respond(request.id, null, { code: -32601, message: 'Method not found' });
  });
}

function assert(condition, message) { if (!condition) throw new Error(message); }
export function verifyImageResult(result, png) {
  const content = result?.content ?? result?.result?.content;
  const image = content?.find(item => item.type === 'image' && item.mimeType === 'image/png');
  assert(image && Buffer.from(image.data, 'base64').equals(png), 'Native MCP image payload did not match the original PNG.');
  return { mimeType: image.mimeType, bytes: png.length, sha256: createHash('sha256').update(png).digest('hex') };
}
function cleanError(error) {
  // Never retain paths, account identifiers, URLs, environment values or raw logs.
  const message = String(error?.message || error);
  if (['EEXIST', 'ENOENT', 'EACCES', 'EPERM'].includes(error?.code)) return `FILESYSTEM_${error.code}`;
  if (/not logged|unauth|401|auth.*required/i.test(message)) return 'LOGIN_REQUIRED';
  if (/quota|rate.limit|429|usage.limit/i.test(message)) return 'PROVIDER_LIMIT';
  if (/timed out/i.test(message)) return 'TIMEOUT';
  if (/RPC (\S+) failed/.test(message)) return `RPC_FAILED:${message.match(/RPC (\S+) failed/)[1]}:${error.rpcCode ?? 'unknown'}`;
  if (/non-JSON/i.test(message)) return 'INVALID_STDIO';
  if (/Cannot start/.test(message)) return 'RUNTIME_NOT_AVAILABLE';
  return message.replace(/[A-Za-z]:[\\/][^\s]*/g, '[local path]').replace(/https?:\/\/[^\s]*/g, '[url]').slice(0, 200);
}

export async function runProbe({ command = 'codex', live = false, cancelOnly = false, model, onProgress = () => {} } = {}) {
  if (cancelOnly) live = true;
  const report = { schemaVersion: 1, startedAt: new Date().toISOString(), live, scope: cancelOnly ? 'cancel-only' : live ? 'full-live' : 'transport', checks: [], restrictions: 'Configuration and observed tool inventory checked; not an operating-system isolation proof.' };
  const record = (name, detail = {}) => { report.checks.push({ name, passed: true, ...detail }); onProgress(name); };
  const workdir = await fs.mkdtemp(path.join(os.tmpdir(), 'prt-codex-probe-'));
  const answer = String(randomInt(10000, 100000));
  const png = challengePng(answer), fixture = path.join(workdir, 'challenge.png');
  await fs.writeFile(fixture, png);
  await fs.writeFile(path.join(workdir, 'instructions.txt'), 'You are running a synthetic prt compatibility test. Use only the prt_probe image tool when requested. Do not access other files, tools, accounts or network resources. Keep replies concise.\n', 'utf8');
  let client, threadId, selectedModel, activeTurn;
  let disableServers = [];
  const launch = async () => {
    const rpc = new RpcClient(command, ['app-server', '--stdio', ...configOverrides(workdir, fixture, disableServers)], { cwd: workdir, env: probeEnvironment(), timeout: 30000 });
    try { await rpc.initialize(); return rpc; }
    catch (error) { await rpc.close(); throw error; }
  };
  try {
    const version = spawnSync(command, ['--version'], { windowsHide: true, shell: false, encoding: 'utf8', timeout: 10000, env: probeEnvironment() });
    assert(version.status === 0 && /^codex-cli\s+\S+/.test(version.stdout || ''), 'RUNTIME_NOT_AVAILABLE');
    report.runtimeVersion = version.stdout.trim().split(/\r?\n/)[0];
    client = await launch(); record('initialize');
    let effective = await client.request('config/read', { includeLayers: false });
    // Configuration tables merge with the existing profile. Never assume a
    // fresh mcp_servers table removes inherited connections. Discover only via
    // the official read API, restart before creating a thread, then verify.
    disableServers = Object.keys(effective.config?.mcp_servers || {}).filter(name => name !== 'prt_probe');
    if (disableServers.length) {
      await client.close(); client = await launch();
      effective = await client.request('config/read', { includeLayers: false });
    }
    const config = effective.config || {};
    const enabled = Object.entries(config.mcp_servers || {}).filter(([, value]) => value?.enabled !== false).map(([key]) => key);
    assert(enabled.length === 1 && enabled[0] === 'prt_probe', 'Unexpected MCP configuration; probe stopped before starting a thread.');
    assert(DISABLED_FEATURES.every(key => config.features?.[key] === false), 'Requested disabled features were not confirmed in effective configuration.');
    record('configuration', { mcpServers: enabled, inheritedConnectionsDisabled: disableServers.length, disabledFeatures: DISABLED_FEATURES, webSearch: config.web_search });
    const account = await client.request('account/read', { refreshToken: false });
    report.account = { available: Boolean(account.account), type: account.account?.type || null, requiresOpenaiAuth: account.requiresOpenaiAuth ?? null };
    const modelResult = await client.request('model/list', { limit: 100, includeHidden: false });
    const models = modelResult.data || [];
    selectedModel = model ? models.find(item => item.model === model || item.id === model) : models.find(item => item.isDefault) || models[0];
    assert(selectedModel, 'No compatible model was returned by model/list.');
    report.model = selectedModel.model || selectedModel.id;
    record('model/list', { count: models.length });
    const start = await client.request('thread/start', { cwd: workdir, model: report.model, sandbox: 'read-only', approvalPolicy: 'never', ephemeral: !live || cancelOnly, baseInstructions: 'You are a concise synthetic compatibility test assistant.', developerInstructions: 'Use only the provided prt_probe tool. Never inspect files or other services. Return exactly the requested short result.' });
    threadId = start.thread?.id; assert(threadId, 'thread/start did not return a thread id.'); record('thread/start');
    const inventory = await client.request('mcpServerStatus/list', { threadId, limit: 100 });
    const servers = inventory.data || [];
    const probeServer = servers.find(server => server.name === 'prt_probe');
    // Disabled connections remain in this version's status list with no tools.
    const unexpected = servers.filter(server => server.name !== 'prt_probe' &&
      (!disableServers.includes(server.name) || Object.keys(server.tools || {}).length || server.resources?.length || server.resourceTemplates?.length));
    assert(!unexpected.length && !inventory.nextCursor, 'Unexpected MCP tool inventory.');
    assert(Object.hasOwn(probeServer?.tools || {}, 'prt_probe_image'), 'Probe image tool was not discovered.');
    record('mcpServerStatus/list', { activeServerCount: 1, disabledServerCount: servers.length - 1 });
    if (!cancelOnly) {
      const imageResult = await client.request('mcpServer/tool/call', { threadId, server: 'prt_probe', tool: 'prt_probe_image', arguments: {} });
      record('nativeMcpImage', verifyImageResult(imageResult, png));
      const read = await client.request('thread/read', { threadId, includeTurns: false });
      assert(read.thread?.id === threadId, 'thread/read returned a different thread.'); record('thread/read');
    }
    if (live) {
      assert(account.account || account.requiresOpenaiAuth === false, 'LOGIN_REQUIRED');
      const effort = selectedModel.supportedReasoningEfforts?.some(item => item.reasoningEffort === 'low') ? 'low' : selectedModel.defaultReasoningEffort;
      const run = async text => {
        const turn = await client.request('turn/start', { threadId, input: [{ type: 'text', text }], ...(effort ? { effort } : {}) });
        activeTurn = turn.turn?.id; assert(activeTurn, 'turn/start did not return an id.');
        const completed = await client.waitFor(event => event.method === 'turn/completed' && event.params?.turn?.id === activeTurn, 120000);
        const status = completed.params.turn.status;
        assert(status === 'completed', `Model turn did not complete (${status}).`);
        const id = activeTurn; activeTurn = null;
        const messages = client.messages.filter(event => event.method === 'item/completed' && event.params?.turnId === id).map(event => event.params.item);
        return { text: messages.filter(item => item?.type === 'agentMessage').map(item => item.text).join('\n'), mcpCalls: messages.filter(item => item?.type === 'mcpToolCall') };
      };
      if (!cancelOnly) {
        const vision = await run('Call prt_probe_image exactly once. Read the five digits in its returned image. Reply with those five digits only. Do not guess if the image is unavailable.');
        assert(vision.mcpCalls.some(item => item.tool === 'prt_probe_image' && item.status === 'completed'), 'Model did not complete the image MCP tool.');
        assert(vision.text.trim() === answer, 'Model did not correctly read the native MCP image.'); record('modelConsumesNativeMcpImage', { answerMatched: true });
        const shutdown = await client.close(); record('firstProcessExit', shutdown);
        client = await launch();
        const resumed = await client.request('thread/resume', { threadId, cwd: workdir, model: report.model, sandbox: 'read-only', approvalPolicy: 'never', developerInstructions: 'Continue the same synthetic test. Do not access files or unrelated tools.' });
        assert(resumed.thread?.id === threadId, 'thread/resume returned a different thread.'); record('thread/resumeAfterProcessRestart');
        const recall = await run('Without calling any tools, repeat the five digits you read in the previous image. Reply with those five digits only.');
        assert(recall.text.trim() === answer && recall.mcpCalls.length === 0, 'Resumed model did not preserve prior turn context.'); record('modelFollowupAfterRestart', { answerMatched: true });
      }
      const pending = await client.request('turn/start', { threadId, input: [{ type: 'text', text: 'Count upward in words from one through two hundred, one item per line. Do not call any tools.' }], ...(effort ? { effort } : {}) });
      activeTurn = pending.turn?.id; assert(activeTurn, 'Cancellation test did not start.');
      // 0.146.0 can acknowledge turn/start before it has an active turn. An
      // immediate interrupt returns -32600 while the model later keeps running.
      await client.waitFor(event => event.method === 'turn/started' && event.params?.turn?.id === activeTurn, 30000);
      await client.request('turn/interrupt', { threadId, turnId: activeTurn });
      const stopped = await client.waitFor(event => event.method === 'turn/completed' && event.params?.turn?.id === activeTurn, 30000);
      assert(stopped.params.turn.status === 'interrupted', `Interrupt race ended as ${stopped.params.turn.status}; not counted as cancellation proof.`);
      activeTurn = null; record('turn/interrupt');
      if (!cancelOnly) { await client.request('thread/archive', { threadId }); record('archiveSyntheticThread'); }
    }
    report.passed = true;
    report.liveModelVerified = live && !cancelOnly;
    report.liveCancellationVerified = live;
  } catch (error) {
    report.passed = false; report.error = cleanError(error);
    if (activeTurn && client) await client.request('turn/interrupt', { threadId, turnId: activeTurn }, 5000).catch(() => {});
    if (threadId && live && !cancelOnly && client) {
      try { await client.request('thread/archive', { threadId }, 5000); report.syntheticThreadArchived = true; }
      catch { report.syntheticThreadArchived = false; }
    }
  } finally {
    if (client) report.processCleanup = await client.close();
    // A mkdtemp-owned directory contains only synthetic inputs created above.
    await fs.rm(workdir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    report.completedAt = new Date().toISOString();
  }
  return report;
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === '--mcp-stdio') return serveMcp(args[1]);
  if (args.includes('--help')) {
    console.log('Usage: node tools/codex-compatibility.mjs [--live | --live-cancel] [--codex ABSOLUTE_EXE] [--model MODEL] [--report NEW_JSON]\nDefault checks do not start a model turn. --live makes short paid/quota-consuming diagnostic turns. --live-cancel tests only cancellation. No prt library is accessed.');
    return;
  }
  const value = name => { const index = args.indexOf(name); if (index < 0) return undefined; if (!args[index + 1] || args[index + 1].startsWith('--')) throw new Error(`Missing value for ${name}`); return args[index + 1]; };
  const command = value('--codex') || 'codex', model = value('--model'), reportPath = value('--report');
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--live' || args[i] === '--live-cancel') continue;
    if (['--codex', '--model', '--report'].includes(args[i])) { i++; continue; }
    throw new Error(`Unknown option: ${args[i]}`);
  }
  // Reserve a new report before any model activity; an existing file must not
  // cause expensive checks to run and only fail at the final write.
  const output = reportPath ? await fs.open(path.resolve(reportPath), 'wx') : null;
  try {
    const report = await runProbe({ command, model, live: args.includes('--live'), cancelOnly: args.includes('--live-cancel'), onProgress: name => process.stderr.write(`Verified ${name}\n`) });
    const json = JSON.stringify(report, null, 2) + '\n';
    if (output) await output.writeFile(json, 'utf8');
    process.stdout.write(json);
    if (!report.passed) process.exitCode = 1;
  } finally { await output?.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main().catch(error => { process.stderr.write(`${cleanError(error)}\n`); process.exitCode = 1; });

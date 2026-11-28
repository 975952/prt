/** Offline protocol checks. No Codex executable, login or model is needed. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { RpcClient, challengePng, configOverrides, probeEnvironment, verifyImageResult, toml } from '../tools/codex-compatibility.mjs';

const SELF = fileURLToPath(import.meta.url);

async function fixture(mode) {
  const lines = readline.createInterface({ input: process.stdin });
  const send = value => process.stdout.write(JSON.stringify(value) + '\n');
  let approvalId;
  lines.on('line', line => {
    const message = JSON.parse(line);
    if (Object.hasOwn(message, 'result') && message.id === 900) {
      send({ id: approvalId, result: message.result }); return;
    }
    if (!Object.hasOwn(message, 'id')) return;
    if (message.method === 'initialize') return send({ id: message.id, result: { userAgent: 'fixture' } });
    if (message.method === 'fragmented') {
      const data = Buffer.from(JSON.stringify({ id: message.id, result: '中文 🚀' }) + '\r\n');
      process.stdout.write(data.subarray(0, data.length - 5));
      setTimeout(() => process.stdout.write(data.subarray(data.length - 5)), 5); return;
    }
    if (message.method === 'first') { setTimeout(() => send({ id: message.id, result: 'first' }), 25); return; }
    if (message.method === 'second') return send({ id: message.id, result: 'second' });
    if (message.method === 'wait') return;
    if (message.method === 'bad') return process.stdout.write('not json\n');
    if (message.method === 'exit') return process.exit(4);
    if (message.method === 'large') return process.stdout.write('x'.repeat(20000));
    if (message.method === 'permission') {
      approvalId = message.id;
      return send({ id: 900, method: 'item/commandExecution/requestApproval', params: {} });
    }
    if (message.method === 'early') {
      send({ method: 'turn/completed', params: { turn: { id: 't1', status: 'completed' } } });
      return send({ id: message.id, result: {} });
    }
    if (message.method === 'turn/start') {
      send({ id: message.id, result: { turn: { id: 't2', status: 'inProgress' } } });
      setTimeout(() => { fixture.active = true; send({ method: 'turn/started', params: { turn: { id: 't2', status: 'inProgress' } } }); }, 25);
      return;
    }
    if (message.method === 'turn/interrupt') {
      if (!fixture.active) return send({ id: message.id, error: { code: -32600, message: 'no active turn to interrupt' } });
      send({ id: message.id, result: {} });
      send({ method: 'turn/completed', params: { turn: { id: 't2', status: 'interrupted' } } }); return;
    }
    send({ id: message.id, error: { code: -32601, message: 'missing' } });
  });
  if (mode === 'stubborn') { lines.on('close', () => {}); setInterval(() => {}, 1000); }
}

async function tests() {
  let passed = 0;
  const check = async (label, fn) => { await fn(); passed++; console.log(`PASS ${label}`); };
  const withRpc = async fn => {
    const rpc = new RpcClient(process.execPath, [SELF, '--fixture'], { timeout: 1000 });
    try { await rpc.initialize(); await fn(rpc); } finally { await rpc.close(); }
  };
  await check('environment drops API keys and unrelated inherited values', () => {
    assert.deepEqual(probeEnvironment({ PATH: 'ok', SystemRoot: 'ok2', OPENAI_API_KEY: 'secret', PRT_TOKEN: 'secret', CUSTOM_SECRET: 'secret', HTTPS_PROXY: 'proxy' }), { PATH: 'ok', SystemRoot: 'ok2', HTTPS_PROXY: 'proxy' });
  });
  await check('TOML encoding preserves spaces, backslashes and Unicode', () => {
    assert.equal(toml('C:\\a b\\图.png'), '"C:\\\\a b\\\\图.png"');
    assert.equal(toml({ 'server.with.dot': { enabled: false } }), '{"server.with.dot"={"enabled"=false}}');
  });
  await check('inherited MCP connections are disabled explicitly', () => {
    const args = configOverrides('C:/test', 'C:/test/image.png', ['other', 'with.dot']);
    const mcp = args.find(item => item.startsWith('mcp_servers='));
    assert.match(mcp, /"other"=\{"enabled"=false\}/);
    assert.match(mcp, /"with\.dot"=\{"enabled"=false\}/);
    assert.match(mcp, /"prt_probe"=/);
    assert(args.includes('features.shell_tool=false'));
    assert(args.includes('notify=[]'));
  });
  await check('PNG is complete, decompressible and does not include answer text', () => {
    const first = challengePng('19372'), second = challengePng('57321');
    assert.notDeepEqual(first, second); assert.equal(first.includes(Buffer.from('19372')), false);
    assert.equal(first.readUInt32BE(16), 420); assert.equal(first.readUInt32BE(20), 132);
    const dataLength = first.readUInt32BE(33);
    const raw = inflateSync(first.subarray(41, 41 + dataLength));
    assert.equal(raw.length, 132 * (1 + 420 * 3));
    assert.throws(() => challengePng('abcde'));
    assert.throws(() => challengePng('1234'));
  });
  await check('fragmented UTF-8 and CRLF stdout', () => withRpc(async rpc => {
    assert.equal(await rpc.request('fragmented'), '中文 🚀');
    assert.equal(rpc.protocolErrors, 0);
  }));
  await check('parallel responses resolve the correct request', () => withRpc(async rpc => {
    assert.deepEqual(await Promise.all([rpc.request('first'), rpc.request('second')]), ['first', 'second']);
    assert.equal(rpc.pending.size, 0);
  }));
  await check('early completion notification is retained', () => withRpc(async rpc => {
    await rpc.request('early');
    const event = await rpc.waitFor(message => message.method === 'turn/completed');
    assert.equal(event.params.turn.status, 'completed');
  }));
  await check('startup cancellation waits for real turn/started', () => withRpc(async rpc => {
    const result = await rpc.request('turn/start');
    await assert.rejects(rpc.request('turn/interrupt'), /no active turn/);
    await rpc.waitFor(event => event.method === 'turn/started' && event.params.turn.id === result.turn.id);
    await rpc.request('turn/interrupt');
    const stopped = await rpc.waitFor(event => event.method === 'turn/completed' && event.params.turn.id === result.turn.id);
    assert.equal(stopped.params.turn.status, 'interrupted');
  }));
  await check('server approvals are declined', () => withRpc(async rpc => {
    assert.deepEqual(await rpc.request('permission'), { decision: 'decline' });
  }));
  await check('timeout removes only its pending request', () => withRpc(async rpc => {
    await assert.rejects(rpc.request('wait', {}, 30), /timed out/);
    assert.equal(rpc.pending.size, 0);
    assert.equal(await rpc.request('second'), 'second');
  }));
  await check('invalid stdout rejects pending requests', () => withRpc(async rpc => {
    await assert.rejects(rpc.request('bad'), /Non-JSON/); assert.equal(rpc.protocolErrors, 1);
  }));
  await check('unexpected exit rejects pending requests', () => withRpc(async rpc => {
    await assert.rejects(rpc.request('exit'), /exited/);
  }));
  await check('oversized protocol lines fail closed', async () => {
    const rpc = new RpcClient(process.execPath, [SELF, '--fixture'], { timeout: 1000, maxLineBytes: 4096 });
    try { await rpc.initialize(); await assert.rejects(rpc.request('large'), /exceeded/); }
    finally { await rpc.close(); }
  });
  await check('native MCP image is identical and argument validation works', async () => {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'prt-codex-test-'));
    const png = challengePng('92846'), file = path.join(temp, 'image.png'); await fs.writeFile(file, png);
    const rpc = new RpcClient(process.execPath, [path.resolve(path.dirname(SELF), '../tools/codex-compatibility.mjs'), '--mcp-stdio', file]);
    try {
      const init = await rpc.request('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
      assert.equal(init.protocolVersion, '2025-03-26');
      const list = await rpc.request('tools/list'); assert.equal(list.tools.length, 1); assert.equal(list.tools[0].annotations.readOnlyHint, true);
      const result = await rpc.request('tools/call', { name: 'prt_probe_image', arguments: {} });
      assert.equal(verifyImageResult(result, png).bytes, png.length);
      assert.throws(() => verifyImageResult(result, challengePng('12345')), /did not match/);
      const invalid = await rpc.request('tools/call', { name: 'prt_probe_image', arguments: { path: 'forbidden' } });
      assert.equal(invalid.isError, true);
      await assert.rejects(rpc.request('tools/call', { name: 'arbitrary' }), /missing|not found/i);
    } finally { const cleanup = await rpc.close(); assert.equal(cleanup.exited, true); await fs.rm(temp, { recursive: true, force: true }); }
  });
  console.log(`PASS ${passed} Codex compatibility offline checks; no model called.`);
}

if (process.argv[2] === '--fixture') await fixture(process.argv[3]);
else await tests();

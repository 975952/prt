/** Production Windows desktop routes and stdio, using a temporary paper library. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { RpcClient } from '../tools/codex-compatibility.mjs';
import puppeteer from 'puppeteer-core';

const executable = path.resolve(process.argv[2] || path.join(import.meta.dirname, '../desktop/target/debug/prt.exe'));
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'prt-desktop-wire-'));
const dirs = Object.fromEntries(['data', 'papers', 'settings'].map(name => [name, path.join(root, name)]));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let app, mcp, browser, workerBrowser;
async function freePort() {
  const reserve = net.createServer();
  await new Promise(resolve => reserve.listen(0, '127.0.0.1', resolve));
  const port = reserve.address().port;
  await new Promise(resolve => reserve.close(resolve));
  return port;
}
async function waitFor(label, test, timeout = 30000) {
  const stop = Date.now() + timeout;
  while (Date.now() < stop) {
    try { const result = await test(); if (result) return result; } catch {}
    await sleep(150);
  }
  throw new Error(label + ' timed out');
}
function pdf(text) {
  const stream = 'BT /F1 24 Tf 50 100 Td (' + text + ') Tj ET\n1 0 0 rg 100 200 200 100 re f';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    '<< /Length ' + Buffer.byteLength(stream) + ' >>\nstream\n' + stream + '\nendstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((value, i) => { offsets.push(Buffer.byteLength(out)); out += (i + 1) + ' 0 obj\n' + value + '\nendobj\n'; });
  const xref = Buffer.byteLength(out);
  return out + 'xref\n0 6\n0000000000 65535 f \n' + offsets.map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('')
    + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
}
async function main() {
try {
  await fs.access(executable);
  await Promise.all(Object.values(dirs).map(dir => fs.mkdir(dir)));
  await fs.writeFile(path.join(dirs.papers, 'test.pdf'), pdf('Verified native WebView PDF worker'));
  const port = await freePort();
  const base = 'http://127.0.0.1:' + port, token = 'e'.repeat(64);
  const env = { ...process.env, PRT_DATA_DIR: dirs.data, PRT_PAPERS_DIR: dirs.papers,
    PRT_INTEGRATION_SETTINGS_DIR: dirs.settings, PRT_API_TOKEN: token, PRT_REQUIRE_TOKEN: '1',
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0' };
  app = spawn(executable, ['--background', '--port', String(port)], { cwd: root, windowsHide: true, env,
    stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  app.stderr.on('data', chunk => { stderr += chunk; });
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(base + '/api/health', { signal: AbortSignal.timeout(1000) })).ok) break; } catch {}
    if (app.exitCode !== null || i === 119) throw new Error('Desktop startup failed: ' + stderr);
    await sleep(100);
  }
  async function request(route, value, added = {}) {
    const result = await fetch(base + route, { method: value === undefined ? 'GET' : 'POST',
      headers: { 'X-PRT-Token': token, 'Content-Type': 'application/json', ...added },
      body: value === undefined ? undefined : JSON.stringify(value), signal: AbortSignal.timeout(60000) });
    if (added.Origin) return result;
    const data = await result.json();
    assert.equal(result.status, 200, JSON.stringify(data));
    return data;
  }
  const call = (method, params = {}) => request('/api/integration/call', { method, params });
  const codex = (method, params = {}) => request('/api/codex/call', { method, params });
  const state = await call('status');
  const paper = (await call('prt_list_papers')).papers[0];
  assert.match(paper.paperId, /^paper_[a-f0-9]{32}$/);
  const conversation = { conversationId: 'fixture-desktop' };
  const config = await request('/api/integration/conversation', { action: 'configure', ...conversation, provider: 'codex',
    model: '', paperIds: [paper.paperId], expectedRevision: 0 });
  assert.equal(config.revision, 1);
  assert.equal(config.accessMode, 'read-only');
  assert.deepEqual(await request('/api/integration/conversation', { action: 'get', ...conversation }), config);
  const deniedElevation = await request('/api/codex/call', { method: 'start', params: { ...conversation, accessMode: 'full' } }, { Origin: base });
  assert.equal((await deniedElevation.json()).error.code, 'PERMISSION_DENIED');
  const accessOptions = { action: 'configure', conversationId: 'native-access-toggle', provider: 'codex', model: '', paperIds: '*' };
  const saved = await request('/api/integration/conversation', { ...accessOptions, accessMode: 'full', expectedRevision: 0 });
  assert.equal(saved.accessMode, 'full');
  assert.equal((await request('/api/integration/conversation', { ...accessOptions, expectedRevision: 1 })).accessMode, 'full');
  assert.equal((await request('/api/integration/conversation', { ...accessOptions, accessMode: 'read-only', expectedRevision: 2 })).accessMode, 'read-only');
  // The chosen connection stays the default for new conversations; automatic preparation does not overwrite it.
  // The last chosen permission is remembered too (read-only here, after the toggle above ended on read-only).
  const inherited = await request('/api/integration/conversation', { action: 'get', conversationId: 'fixture-desktop-next' });
  assert.equal(inherited.accessMode, 'read-only');
  assert.deepEqual([inherited.provider, inherited.paperIds, inherited.revision], ['codex', '*', 0]);
  await request('/api/integration/conversation', { action: 'configure', conversationId: 'fixture-desktop-legacy', provider: 'local',
    model: '', paperIds: [], expectedRevision: 0, remember: false });
  assert.equal((await request('/api/integration/conversation', { action: 'get', conversationId: 'fixture-desktop-after' })).provider, 'codex');
  const worker = await request('/api/integration/worker/bootstrap', {});
  assert.equal(worker.native, true);
  const workerUrl = new URL(worker.url);
  assert.notEqual(workerUrl.origin, base);
  assert.equal((await request('/api/integration/call', { method: 'status', params: {} }, { Origin: workerUrl.origin })).status, 403);
  assert.equal((await request('/api/config', undefined, { Origin: workerUrl.origin })).status, 403);
  const workerResponse = await fetch(workerUrl);
  assert.equal(workerResponse.status, 200);
  assert.equal(workerResponse.headers.get('set-cookie'), null);
  assert.equal((await fetch(workerUrl.origin + '/js/app.js')).status, 404);
  assert.equal((await fetch(workerUrl.origin + '/api/integration/worker/poll', { method: 'POST', body: '{}' })).status, 403);

  const grant = await request('/api/integration/connections/pair', { paperIds: [paper.paperId] });
  mcp = new RpcClient(executable, ['--mcp', '--library-id', state.libraryId, '--connection-id', grant.connectionId],
    { cwd: root, env, timeout: 55000 });
  const mcpRequest = async (method, params) => {
    const id = ++mcp.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { mcp.pending.delete(id); reject(new Error('MCP request timed out')); }, 55000);
      mcp.pending.set(id, { resolve, reject, timer, method });
      mcp.send({ jsonrpc: '2.0', id, method, params });
    });
  };
  const init = await mcpRequest('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(init.protocolVersion, '2025-11-25');
  mcp.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  const tools = await mcpRequest('tools/list', {});
  assert(tools.tools.some(item => item.name === 'prt_render_page_image'));
  assert(!tools.tools.some(item => item.name === 'prt_create_note'));
  const argumentsForPage = { paperId: paper.paperId, documentRevision: paper.documentRevision, pdfPage: 1 };
  const read = await mcpRequest('tools/call', { name: 'prt_read_page_text', arguments: argumentsForPage });
  assert.equal(read.structuredContent.status, 'completed', JSON.stringify(read.structuredContent));
  assert.match(read.structuredContent.text, /Verified native WebView/);
  const rendered = await mcpRequest('tools/call', { name: 'prt_render_page_image', arguments: { ...argumentsForPage, maxDim: 900 } });
  assert.equal(rendered.structuredContent.status, 'completed', JSON.stringify(rendered.structuredContent));
  const image = rendered.content.find(item => item.type === 'image');
  assert.equal(image.mimeType, 'image/jpeg');
  assert.deepEqual(Buffer.from(image.data, 'base64').subarray(0, 3), Buffer.from([255,216,255]));
  // App-tool relay: a fake reader window answers the relayed call over the production routes.
  if (!tools.tools.some(item => item.name === 'prt_list_folders')) console.log('SKIP app-tool relay: executable predates app tools; rebuild prt.exe');
  else {
    const windowView = { windowId: 'wire_window', viewRevision: 1, focused: true };
    // The exe's own reader window also polls; a focused, freshly polled fake window wins routing.
    await request('/api/integration/window/poll', windowView);
    const folders = mcpRequest('tools/call', { name: 'prt_list_folders', arguments: {} });
    const appCall = await waitFor('relayed appCall', async () => (await request('/api/integration/window/poll', windowView)).appCall, 15000);
    assert.equal(appCall.tool, 'prt_list_folders');
    assert.equal(appCall.access.internal, false);
    assert.deepEqual(appCall.access.paperIds, [paper.paperId]);
    const wrong = await request('/api/integration/window/app-result', { windowId: 'wire_window', callId: 'appcall_wrong', ok: true, value: {} }, { Origin: base });
    assert.equal((await wrong.json()).error.code, 'command_expired');
    await request('/api/integration/window/app-result', { windowId: 'wire_window', callId: appCall.callId, ok: true, value: { folders: [{ path: 'wire', paperCount: 1 }] } });
    assert.deepEqual((await folders).structuredContent.folders, [{ path: 'wire', paperCount: 1 }]);
    await request('/api/integration/window/poll', windowView);
    const failing = mcpRequest('tools/call', { name: 'prt_search_in_paper', arguments: { paperId: paper.paperId, query: 'x' } });
    const second = await waitFor('second appCall', async () => (await request('/api/integration/window/poll', windowView)).appCall, 15000);
    await request('/api/integration/window/app-result', { windowId: 'wire_window', callId: second.callId, ok: false, error: { code: 'no_text', message: 'Scanned' } });
    const failed = await failing;
    assert.equal(failed.isError, true);
    assert.equal(failed.structuredContent.code, 'no_text');
    const missing = await mcpRequest('tools/call', { name: 'prt_read_page_text', arguments: { pdfPage: 1 } });
    assert.match(missing.structuredContent.message, /prt_search_papers/);
  }
  if (process.argv.includes('--native-lifecycle')) {
    async function connect(directory) {
      const candidates = [path.join(dirs.data, directory), path.join(dirs.data, directory, 'EBWebView')];
      return waitFor('isolated WebView connection for ' + directory, async () => {
        for (const base of candidates) {
          const port = (await fs.readFile(path.join(base, 'DevToolsActivePort'), 'utf8').catch(() => '')).split('\n')[0].trim();
          if (port) return puppeteer.connect({ browserURL: 'http://127.0.0.1:' + port, defaultViewport: null });
        }
      });
    }
    browser = await connect('webview2');
    workerBrowser = await connect('webview2-integration');
    const readerPage = async () => (await browser.pages()).find(page => page.url().startsWith(base));
    const workerPage = await waitFor('worker WebView', async () =>
      (await workerBrowser.pages()).find(page => page.url().startsWith(workerUrl.origin)));
    const workerCdp = await workerPage.createCDPSession();
    // Pausing only worker JavaScript makes the native owner exercise its missing-heartbeat logic.
    await workerCdp.send('Debugger.enable');
    await workerCdp.send('Debugger.pause');
    void workerPage.evaluate(() => 1).catch(() => {});
    const replacement = await waitFor('native worker credential rotation', async () => {
      const current = await request('/api/integration/worker/bootstrap', {});
      return current.workerId !== worker.workerId && current;
    });
    assert.notEqual(replacement.url, worker.url);
    const freshImage = await mcpRequest('tools/call', { name: 'prt_render_page_image', arguments: { ...argumentsForPage, maxDim: 800 } });
    assert.equal(freshImage.structuredContent.status, 'completed', JSON.stringify(freshImage.structuredContent));
    console.log('PASS native worker watchdog replaced paused WebView and resumed PDF rendering');

    if (process.argv.includes('--live')) {
      const detection = await codex('detect');
      const models = (await codex('models')).models;
      if (process.argv.includes('--expect-desktop')) assert.equal(detection.runtimeSource, 'desktop');
      console.log('Verified runtime model source: ' + JSON.stringify({ source: detection.runtimeSource,
        version: detection.runtimeVersion, configuredDefault: detection.defaultModel, models: models.map(model => model.model) }));
      const selected = (models.find(model => model.isDefault) || models[0])?.model;
      assert(selected);
      const conversationId = 'native-live';
      await request('/api/integration/conversation', { action: 'configure', conversationId, provider: 'codex',
        model: selected, paperIds: [], expectedRevision: 0 });
      const params = { conversationId, context: { libraryId: state.libraryId, paperIds: [] },
        text: 'Without calling any tools, reply with exactly NATIVE_OK.', requestId: 'native-run' };
      const started = await codex('start', params);
      assert.equal((await codex('start', params)).runId, started.runId);
      const reader = await waitFor('native main reader', readerPage);
      await reader.evaluate(() => window.ipc.postMessage(JSON.stringify({ type: 'close' })));
      await reader.waitForFunction(() => [...document.querySelectorAll('.modal button')].some(button =>
        /后台继续|Continue in background/i.test(button.textContent)), { polling: 100, timeout: 15000 });
      await reader.evaluate(() => [...document.querySelectorAll('.modal button')].find(button =>
        /后台继续|Continue in background/i.test(button.textContent)).click());
      await waitFor('closed reader with retained backend', async () => !(await readerPage()) && app.exitCode === null);
      const terminal = await waitFor('native live result with zero reader windows', async () => {
        const result = await codex('events', { conversationId });
        return ['completed','failed','interrupted'].includes(result.run?.status) && result.run;
      }, 120000);
      assert.equal(terminal.status, 'completed', terminal.error);
      assert.equal(terminal.model, selected, 'The selected model must be used for the actual turn.');
      assert(terminal.output.trim() === 'NATIVE_OK', 'Native result did not match.');
      console.log('PASS native Rust App Server ' + detection.runtimeVersion + ' ' + selected + ' completed a real turn in background');
      const relaunch = spawn(executable, [], { cwd: root, env: { ...env, PRT_BACKGROUND: '0' }, windowsHide: true, stdio: 'ignore' });
      assert.equal((await once(relaunch, 'exit', { signal: AbortSignal.timeout(12000) }))[0], 0);
      browser.disconnect();
      browser = await connect('webview2');
      const reopened = await waitFor('reopened native reading window', readerPage);
      assert.equal((await codex('events', { conversationId })).run.output.trim(), 'NATIVE_OK');
      await codex('delete', { conversationId });
      await reopened.evaluate(() => window.ipc.postMessage(JSON.stringify({ type: 'windows-quit' })));
      await waitFor('normal native quit', () => app.exitCode !== null);
      assert.equal(app.exitCode, 0);
      console.log('PASS background reader reopen retrieved the durable result and quit cleanly');
      return;
    }
  }
  await request('/api/integration/connections/revoke', { connectionId: grant.connectionId });
  const denied = await mcpRequest('tools/call', { name: 'prt_get_paper', arguments: { paperId: paper.paperId } });
  assert.equal(denied.isError, true);
  const deleted = await request('/api/codex/call', { method: 'delete', params: conversation });
  assert.equal(deleted.deleted, true);
  const revive = await request('/api/integration/conversation', { action: 'configure', ...conversation, provider: 'codex',
    model: '', paperIds: [paper.paperId], expectedRevision: 1 }, { Origin: base });
  assert.equal((await revive.json()).error.code, 'CONVERSATION_DELETED');
  console.log('PASS desktop authenticated routes, separate origin, native PDF text/image worker, stdio MCP and revocation');
} finally {
  await mcp?.close();
  browser?.disconnect();
  workerBrowser?.disconnect();
  if (app && app.exitCode === null) { const ended = once(app, 'exit'); app.kill(); await ended; }
  await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
}
await main();

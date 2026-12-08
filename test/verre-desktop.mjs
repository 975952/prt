/** Windows acceptance for the single-file build, using synthetic papers and a fresh user profile.
 * Run node test/verre-desktop.mjs for WebView2, or add --edge for headless Edge.
 * --live-claude or --live-codex sends one synthetic passage using that agent's local configuration.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { stageExe, spawnReader, stopChild } from './_exe.mjs';
import { installFixtureAgent } from './_verre.mjs';
import { writeLinkFixture } from './fixtures/make-link-pdf.mjs';

const staged = stageExe('verre');
// Match an installed app even when the checkout inherits a Low integrity label.
execFileSync('icacls.exe', [staged.exe, '/setintegritylevel', 'M'], { stdio: 'ignore', windowsHide: true });
const data = path.join(staged.dir, 'data'), papers = path.join(staged.dir, 'papers'), profile = path.join(staged.dir, 'user');
for (const dir of [data, papers, profile]) fs.mkdirSync(dir);
fs.copyFileSync(path.join(import.meta.dirname, 'fixtures/multipage-sample.pdf'), path.join(papers, 'Fixture.pdf'));
const nodeHost = process.argv.includes('--node');
const useEdge = nodeHost || process.argv.includes('--edge');
const live = process.argv.includes('--live-codex') ? 'Codex' : process.argv.includes('--live-claude') ? 'Claude Code' : '';
// Match the normal integrity level of an installed user's data directory. Under a
// Low-labelled worktree the extracted EXE cannot start agents using a normal user profile.
for (const dir of [data, profile]) execFileSync('icacls.exe', [dir, '/setintegritylevel', '(OI)(CI)M'], { stdio: 'ignore', windowsHide: true });
const fixtureLog = path.join(staged.dir, 'fixture-turns.jsonl');
const external = path.join(profile, 'outside-dsh');
const externalId = 'be0fbd39-8bb1-4c0a-832f-b1fa83b458aa';
const externalName = 'Outside PRT project';
const externalJson = JSON.stringify({ sessionId: externalId, title: externalName, cwd: external });
const configPath = path.join(data, 'config.json');
const modelRequests = [];
const upstream = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks));
  modelRequests.push({ path: req.url, auth: req.headers.authorization, body });
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'Fixture API ' } }] }) + '\n\n');
  await sleep(40);
  res.end('data: ' + JSON.stringify({ choices: [{ delta: { content: 'answer.' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
});
if (!live) {
  installFixtureAgent(data, fixtureLog, { configured: false });
  fs.mkdirSync(external, { recursive: true });
  fs.writeFileSync(path.join(external, 'external-session.json'), externalJson);
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  writeLinkFixture(path.join(papers, 'Visual.pdf'), '3.4.14');
}
const provider = live ? '' : 'http://127.0.0.1:' + upstream.address().port;
const savedConfig = JSON.stringify({ baseURL: provider + '/v1', model: 'fixture-saved-model', apiKey: 'fixture-translation-key' });
if (!live) fs.writeFileSync(configPath, savedConfig);
const token = randomBytes(32).toString('hex');
let app, browser, page, base, savedModelThread;
const errors = [];
const requestFailures = [];
const directModelCalls = [];
async function until(label, job, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try { const result = await job(); if (result) return result; } catch {}
    await sleep(100);
  }
  throw new Error('Timed out waiting for ' + label);
}
async function request(route, value) {
  const reply = await fetch(base + '/api/integration/' + route, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-PRT-Token': token, Origin: base }, body: JSON.stringify(value) });
  assert.equal(reply.status, 200); return reply.json();
}
async function start() {
  const listener = net.createServer();
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const { port } = listener.address();
  await new Promise(resolve => listener.close(resolve));
  base = 'http://127.0.0.1:' + port;
  const portFile = path.join(data, 'webview2/EBWebView/DevToolsActivePort');
  fs.rmSync(portFile, { force: true });
  const env = {
    PRT_DATA_DIR: data, PRT_PAPERS_DIR: papers, PRT_INTEGRATION_SETTINGS_DIR: path.join(staged.dir, 'integration'),
    PRT_API_TOKEN: token, PRT_REQUIRE_TOKEN: '1', PRT_ALLOW_MULTI_INSTANCE: '1', PRT_DIAGNOSTICS: '1',
    ...(useEdge ? { USERPROFILE: profile, HOME: profile } : {}),
    CODEX_HOME: live === 'Codex' ? process.env.CODEX_HOME || path.join(os.homedir(), '.codex') : path.join(profile, '.codex'),
    CLAUDE_CONFIG_DIR: live === 'Claude Code' ? process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude') : path.join(profile, '.claude'),
    GEMINI_CLI_HOME: profile, DSH_HOME: external,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0 --disable-background-timer-throttling --disable-renderer-backgrounding',
  };
  app = nodeHost ? spawn(process.execPath, [path.join(import.meta.dirname, '../server.js')], {
    env: { ...process.env, ...env, PORT: String(port), NO_OPEN: '1' }, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
  }) : spawnReader(staged.exe, { args: ['--port', String(port)], env });
  if (nodeHost) app.stderr.on('data', chunk => process.stderr.write(chunk));
  await until('isolated PRT', async () => (await fetch(base + '/api/health', { headers: { Origin: base, 'X-PRT-Token': token } })).ok);
  if (useEdge) {
    const edge = process.env.EDGE || path.join(process.env['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe');
    browser = await puppeteer.launch({ executablePath: edge, headless: true, defaultViewport: { width: 1400, height: 900 } });
    page = await browser.newPage(); await page.goto(base);
  } else {
    const endpoint = await until('reader DevToolsActivePort', () => {
      const [port, route] = fs.readFileSync(portFile, 'utf8').trim().split(/\r?\n/);
      return /^\d+$/.test(port) && route?.startsWith('/devtools/browser/') && 'ws://127.0.0.1:' + port + route;
    });
    browser = await puppeteer.connect({ browserWSEndpoint: endpoint, defaultViewport: null, protocolTimeout: 45000 });
    page = await until('native reader page', async () => (await browser.pages()).find(item => item.url().startsWith(base)));
    const cdp = await page.createCDPSession();
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  }
  page.on('pageerror', e => errors.push(e.name + ': ' + e.message));
  page.on('requestfailed', request => {
    const failure = request.failure()?.errorText;
    if (failure && failure !== 'net::ERR_ABORTED') requestFailures.push(new URL(request.url()).pathname + ' ' + failure);
  });
  page.on('request', r => { if (new URL(r.url()).pathname === '/api/chat') directModelCalls.push(r.method()); });
  await page.waitForFunction(() => window.__ctx && !document.documentElement.hasAttribute('data-startup'), { polling: 100 });
}
async function stop() {
  if (browser) { if (useEdge) await browser.close(); else await browser.disconnect(); browser = null; }
  if (app) { await stopChild(app); app = null; }
}
async function frame() {
  const handle = await page.waitForSelector('#verreFrameHost iframe');
  const child = await handle.contentFrame();
  await child.waitForFunction(() => !!document.querySelector('button') && document.readyState === 'complete', { polling: 100 });
  return child;
}
async function composer(child) {
  const selector = 'textarea[data-composer]';
  if (!await child.$(selector)) {
    await until('Verre new session control', () => child.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find(item =>
        /新建?对话|新建会话|new (session|chat|thread)/i.test([item.innerText, item.title, item.getAttribute('aria-label')].join(' ')));
      if (btn) { btn.click(); return true; }
    }));
  }
  await until('visible composer', () => child.$eval(selector, el => el.getBoundingClientRect().width > 0));
}

async function selectFirstLine(action) {
  const text = await page.evaluate(async () => {
    const reader = window.__viewer;
    await reader.goToPage(1); await reader.refreshPage(1);
    const line = reader.rendered.get(1).textDiv.querySelector('span').firstChild;
    const range = document.createRange(); range.selectNodeContents(line);
    const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
    document.querySelector('#viewer').dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    return selection.toString();
  });
  await page.waitForFunction(text => window.__state.selection?.page === 1 && window.__state.selection.text === text, {}, text);
  await page.$eval('#bubble [data-act="' + action + '"]', b => b.click());
}
async function clickReference(child, id) {
  // Use browser input so the downstream bridge receives a trusted click.
  await child.evaluate(id => {
    const link = document.createElement('a');
    link.id = 'fixture-source'; link.href = '#prt-source-' + id; link.textContent = 'PDF';
    link.style.cssText = 'position:fixed;top:8px;left:8px;z-index:2147483647;background:white;color:black';
    document.body.append(link);
  }, id);
  await child.click('#fixture-source');
}
function clickButton(child, expression, scope = '[role="dialog"]') {
  return until('enabled button ' + expression, () => child.evaluate((scope, pattern) => {
    const matcher = new RegExp(pattern, 'i');
    const root = scope ? document.querySelector(scope) : document;
    const button = [...(root?.querySelectorAll('button') || [])].find(el =>
      !el.disabled && el.getBoundingClientRect().width && matcher.test(el.textContent.trim()));
    if (!button) return false;
    button.click();
    return true;
  }, scope, expression));
}
async function openSetup(child) {
  if (await child.$('[role="dialog"]')) return;
  await page.click('#verreAiConfig');
  await child.waitForSelector('[role="dialog"]', { visible: true });
}
async function useAgent(child, agent) {
  await openSetup(child);
  await clickButton(child, '使用本机智能体|Use a local agent');
  await clickButton(child, agent);
  await clickButton(child, '^保存$|^Save$');
  await child.waitForSelector('[role="dialog"]', { hidden: true });
}
function aiRpc(child, method, params = {}) {
  return child.evaluate((method, params) => new Promise((resolve, reject) => {
    const socket = new WebSocket('ws://' + location.host + '/api/ws');
    const timeout = setTimeout(() => { socket.close(); reject(new Error(method + ' timed out')); }, 10000);
    const send = (id, method, params) => socket.send(JSON.stringify({ id, method, params }));
    socket.onopen = () => send(1, 'app.hello', {
      protocolVersion: 1, clientName: 'PRT isolated test', session: sessionStorage.getItem('verre:session'),
    });
    socket.onmessage = ({ data }) => {
      const response = JSON.parse(data);
      if (response.id === 1 && response.error) {
        clearTimeout(timeout); socket.close(); reject(new Error(response.error.message));
      } else if (response.id === 1) send(2, method, params);
      if (response.id === 2) { clearTimeout(timeout); socket.close(); resolve(response); }
    };
  }), method, params);
}
async function liveCitation(child, id) {
  const textarea = await child.$('textarea[data-composer]');
  await textarea.focus();
  await textarea.evaluate(el => el.setSelectionRange(el.value.length, el.value.length));
  await page.keyboard.sendCharacter('\n\nReply with one short sentence about this synthetic excerpt and its PDF citation. Use the link exactly as supplied. Use no tools.');
  const send = 'button[aria-label="Send"],button[aria-label="发送"]';
  await until('enabled send button', () => child.$eval(send, b => !b.disabled));
  await child.click(send);
  console.log('Submitted one synthetic PDF passage through Verre to ' + live);
  const replyLink = await until('a PDF citation in the assistant reply', async () => {
    const links = await child.$$('.chat-markdown a[href="#prt-source-' + id + '"]');
    // The user message carries the instruction. Accept a link only in an assistant response.
    for (const link of links) {
      const answer = await link.evaluate(a => {
        const text = a.closest('.chat-markdown')?.innerText || '';
        return !text.includes('Use the link exactly as supplied') && !text.includes('When citing this passage');
      });
      if (answer) return link;
    }
  }, 150000);
  await replyLink.click();
  console.log('PASS clicked a PDF citation generated by ' + live);
}
try {
  await start();
  await until('Verre toolbar entry', () => page.$eval('#verreOpen', el => !el.hidden));
  await page.evaluate(() => window.__ctx.openDoc(window.__state.papers.find(p => p.name === 'Fixture.pdf')));
  await page.waitForFunction(() => window.__viewer?.pdf && window.__state.doc?.documentRevision, { polling: 100 });
  const expected = await until('open Verre with the captured two-page selection', async () => {
    const result = await page.evaluate(async () => {
      const viewer = window.__viewer;
      await viewer.goToPage(1);
      for (const n of [1, 2]) await viewer.refreshPage(n);
      const page2 = viewer.rendered.get(2).textDiv;
      const boundary = page2.getBoundingClientRect().top - viewer.container.getBoundingClientRect().top;
      viewer.container.scrollTop += boundary - viewer.container.clientHeight / 2;
      await new Promise(resolve => setTimeout(resolve, 80));
      const texts = n => [...viewer.rendered.get(n).textDiv.querySelectorAll('span')].map(e => e.firstChild)
        .filter(n => n?.nodeType === 3 && n.length && n.textContent.trim());
      const from = texts(1).at(-1), to = texts(2)[0];
      const range = document.createRange();
      range.setStart(from, 0); range.setEnd(to, to.length);
      const selected = getSelection(); selected.removeAllRanges(); selected.addRange(range);
      const info = viewer.getSelectionInfo();
      if (!info || info.pages.join(',') !== '1,2') return null;
      document.querySelector('#viewer').dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      return { text: info.text, paperId: window.__state.doc.paperId };
    });
    if (!result) return false;
    const captured = await page.waitForFunction((text, menu) => window.__state.selection?.text === text
      && window.__state.selection?.pages?.join(',') === '1,2'
      && (!menu || document.querySelector('#bubble [data-act="add"]').getBoundingClientRect().width > 0),
      { timeout: 1200, polling: 50 }, result.text, useEdge).catch(() => null);
    if (!captured) return false;
    await captured.dispose();
    // Scrolling can dismiss the menu and recycle a text layer. Re-select the intended
    // passage on retry, just as a reader would after the menu disappears.
    await page.$eval('#bubble [data-act="add"]', button => button.click());
    return await page.$eval('#verrePanel', panel => !panel.hidden) ? result : false;
  });
  let child = await frame(); await composer(child);
  await until('reader selection menu closes after attaching its quote', () =>
    page.$eval('#bubble', el => el.getBoundingClientRect().width === 0));
  await child.waitForSelector('[role="dialog"]', { visible: true });
  if (!live) {
    await clickButton(child, '使用模型 API|Use a model API');
    await clickButton(child, '测试连接|Test connection');
    await until('saved API config reaches the model', () => modelRequests.length === 1);
    await child.waitForFunction(() => /模型连接成功|Model connection succeeded/i.test(document.body.innerText));
    assert.equal(modelRequests[0].body.model, 'fixture-saved-model');
    assert.equal(modelRequests[0].auth, 'Bearer fixture-translation-key');
    await child.$$eval('[name="model-source"]', options => options[1].click());
    await child.locator('[role="dialog"] input[type="url"]').fill(provider + '/custom/v1');
    await child.locator('[role="dialog"] input[type="password"]').fill('fixture-chat-key');
    await child.locator('[role="dialog"] input[spellcheck="false"]:not([type="url"])').fill('fixture-custom-model');
    if (process.argv.includes('--screenshots')) await page.screenshot({ path: path.join(staged.dir, 'chat-settings.png') });
    await clickButton(child, '测试连接|Test connection');
    await until('custom API config reaches the model', () => modelRequests.length === 2);
    assert.equal(modelRequests[1].path, '/custom/v1/chat/completions');
    assert.equal(modelRequests[1].auth, 'Bearer fixture-chat-key');
    await clickButton(child, '^保存(?:并新建对话)?$|^Save(?: and start a new chat)?$');
    await child.waitForSelector('[role="dialog"]', { hidden: true });
    assert.equal(fs.readFileSync(configPath, 'utf8'), savedConfig);
    const config = await aiRpc(child, 'reader.settings');
    assert.equal(config.result.mode, 'api');
    assert(!JSON.stringify(config).includes('fixture-chat-key') && !JSON.stringify(config).includes('fixture-translation-key'));
    await openSetup(child);
    await clickButton(child, '使用本机智能体|Use a local agent');
    await clickButton(child, '^Claude Code');
    await clickButton(child, '改用模型 API|Switch to model API');
    await child.waitForSelector('[role="dialog"]', { hidden: true });
    assert.equal((await aiRpc(child, 'reader.settings')).result.mode, 'api');
    await useAgent(child, '^DeepSeek');
    assert.equal((await aiRpc(child, 'reader.settings')).result.mode, 'agent');
    const { result: { agents } } = await aiRpc(child, 'agents.list');
    for (const id of ['codex', 'claude', 'gemini', 'opencode', 'copilot', 'kimi', 'deepseek']) {
      assert(agents.some(agent => agent.id === id), id + ' must remain in the AI settings');
    }
    assert.deepEqual((await aiRpc(child, 'projects.list')).result.projects, []);
    assert.equal((await aiRpc(child, 'threads.open', { threadId: 'deepseek:' + externalId })).error.code, 'not_found');
    assert(!await child.evaluate(name => document.body.innerText.includes(name), externalName));
    assert(!await child.evaluate(() => /\bVerre\b/i.test(document.title + ' ' + document.body.innerText)));
    console.log('PASS first-run API test, saved and custom configurations, local detection, API fallback, and private history');
  }
  assert.equal(await page.$eval('#verrePanel', p => p.dataset.view), 'docked');
  assert.equal(await page.$eval('#composer', el => el.getBoundingClientRect().height), 0);
  assert.equal(await page.$eval('#viewer', el => el.getBoundingClientRect().width > 0 && !el.closest('[inert]')), true);
  if (live) await useAgent(child, live);
  await child.waitForSelector('[data-reader-passage]');
  assert.equal(await child.$eval('textarea[data-composer]', e => e.value), '', 'a selected passage never writes into the editor');
  const id = await child.$eval('[data-reader-passage]', b => b.dataset.readerPassage);
  const draft = 'Explain the selected passage.';
  await child.locator('textarea[data-composer]').fill(draft);
  const { source } = await request('verre-source', { action: 'read', id });
  assert.equal(source.paperId, expected.paperId);
  assert.equal(source.text.replace(/\s+/g, ' ').trim(), expected.text.replace(/\s+/g, ' ').trim());
  assert.deepEqual(Object.keys(source.rects), ['1', '2']);
  assert.equal(await child.$eval('[data-reader-passage]', b => b.textContent), source.label);
  await selectFirstLine('add');
  await child.waitForFunction(() => document.querySelectorAll('[data-reader-passage]').length === 2);
  const extra = await child.$eval('[data-reader-passage]:last-child', b => b.dataset.readerPassage);
  assert.notEqual(extra, id);
  assert.equal(await child.$eval('textarea[data-composer]', e => e.value), draft, 'attaching a second passage preserves all typed text');
  await child.click('[data-reader-passage="' + extra + '"]');
  assert.deepEqual(await child.$$eval('[data-reader-passage]', buttons => buttons.map(b => b.dataset.readerPassage)), [id]);
  if (process.argv.includes('--screenshots')) await page.screenshot({ path: path.join(staged.dir, 'verre-draft.png') });
  const address = (await request('verre-panel', {})).url;
  const width = await page.$eval('#verreFrameHost', el => el.clientWidth);
  const splitter = await page.$eval('#splitRight', el => {
    const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.move(splitter.x, splitter.y); await page.mouse.down();
  await page.mouse.move(splitter.x + 82, splitter.y); await page.mouse.up();
  await until('sidebar release over the Verre frame', () => page.evaluate(before =>
    !document.body.classList.contains('dragging') && document.querySelector('#verreFrameHost').clientWidth < before - 40, width), 2200);
  assert.equal(await child.$eval('textarea[data-composer]', e => e.value), draft);
  await page.click('#verreExpand');
  await until('full width', () => page.$eval('#verreFrameHost', (el, min) => el.clientWidth > min, width));
  assert.equal(await child.$eval('textarea[data-composer]', e => e.value), draft);
  if (process.argv.includes('--screenshots')) await page.screenshot({ path: path.join(staged.dir, 'verre-full.png') });
  await page.click('#verreBack');
  await until('same docked frame', () => page.$eval('#verrePanel', el => el.dataset.view === 'docked' && !el.hidden));
  assert.equal(await child.$eval('textarea[data-composer]', e => e.value), draft);
  assert.equal((await request('verre-panel', {})).url, address);
  const ownPort = String(new URL(address).port);
  const pid = execFileSync('powershell.exe', ['-NoProfile', '-Command',
    '(Get-NetTCPConnection -LocalPort ' + ownPort + ' -State Listen).OwningProcess'], { encoding: 'utf8', windowsHide: true }).trim();
  assert.equal(pid, String(app.pid), 'the reader itself owns the Verre listener');
  assert.equal(fs.existsSync(path.join(data, 'verre/runtime')), false);
  console.log('PASS source-linked in-process Verre, dock/full/dock retain the live composer and draft');
  if (live) await liveCitation(child, id);
  else {
    await child.locator('textarea[data-composer]').fill(draft);
    assert.equal(await child.$eval('[data-reader-passage]', b => b.dataset.readerPassage), id, 'editing the question preserves its source');
    assert.equal(await child.$eval('textarea[data-composer]', e => e.value), draft);
    await child.click('button[aria-label="Send"],button[aria-label="发送"]');
    await until('fixture answer', () => child.evaluate(() => document.body.innerText.includes('Fixture answer.')));
    const records = fs.readFileSync(fixtureLog, 'utf8').trim().split(/\r?\n/).map(JSON.parse);
    assert(records.some(row => row.text.includes(source.text) && row.text.includes('Fixture.pdf') && row.text.includes('#prt-source-')));
    assert(records.every(row => !row.text.includes(extra)), 'a removed passage and its citation are absent from the agent request');
    assert(records.every(row => !row.readerToken));
    assert(records.every(row => row.home.toLowerCase() === path.join(data, 'verre', 'agent-home', 'deepseek').toLowerCase()));
    assert.deepEqual(fs.readdirSync(external), ['external-session.json']);
    assert.equal(fs.readFileSync(path.join(external, 'external-session.json'), 'utf8'), externalJson);
    const sentQuestion = await child.$eval('[data-user-message]', bubble => bubble.innerText.trim());
    assert(sentQuestion.includes(draft) && !sentQuestion.includes('Answer language:') && !sentQuestion.includes(source.label) && !sentQuestion.includes('#prt-source-'),
      'the user message shows only the question');
    const answerLink = await until('rendered citation in the fixture answer', async () => {
      const links = await child.$$('.chat-markdown a[href="#prt-source-' + id + '"]');
      for (const link of links) {
        if (await link.evaluate(a => a.closest('.chat-markdown')?.textContent.includes('Fixture answer.'))) return link;
      }
    });
    await answerLink.click();
  }
  await page.waitForFunction(() => !!document.querySelector('#viewer .quote-hit'), { polling: 100 });
  const hits = await page.evaluate(async () => {
    const viewer = window.__viewer;
    await viewer.refreshPage(2); return [1, 2].map(n => !!viewer.rendered.get(n)?.quoteLayer.querySelector('.quote-hit'));
  });
  assert.deepEqual(hits, [true, true]);
  if (process.argv.includes('--screenshots')) await page.screenshot({ path: path.join(staged.dir, 'verre-citation.png') });
  assert.equal(await page.$eval('#mainRow', el => el.inert), false);
  console.log('PASS trusted citation returns to the reader and highlights both PDF pages');
  if (!live) {
    const turns = () => fs.readFileSync(fixtureLog, 'utf8').trim().split(/\r?\n/).map(JSON.parse);
    await selectFirstLine('explain');
    await until('direct explanation turn', () => turns().length >= 2);
    assert(turns().at(-1).text.includes('Fixture.pdf'));
    const captureButton = 'button[data-reader-capture]';
    const chatDraft = child.locator('textarea[data-composer]');
    await chatDraft.fill('Explain this screenshot');
    const captureRegion = async () => {
      await child.waitForSelector(captureButton, { visible: true });
      await child.click(captureButton);
      await page.waitForSelector('#regionOverlay:not(.hidden)');
      await child.waitForFunction(selector => document.querySelector(selector)?.getAttribute('aria-pressed') === 'true', {}, captureButton);
      const rect = await page.$eval('#viewer', v => {
        const r = v.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 55 };
      });
      await page.mouse.move(rect.x, rect.y); await page.mouse.down();
      await page.mouse.move(rect.x + 95, rect.y + 55, { steps: 6 }); await page.mouse.up();
      await child.waitForSelector('[data-composer-attachments] img[src^="data:image"]');
      await child.waitForFunction(selector => document.querySelector(selector)?.getAttribute('aria-pressed') === 'false', {}, captureButton);
      assert.equal(await child.$eval('textarea[data-composer]', input => input.value), 'Explain this screenshot',
        'attaching a screenshot preserves the current question');
    };
    await child.waitForSelector(captureButton, { visible: true });
    await child.click(captureButton);
    await page.waitForSelector('#regionOverlay:not(.hidden)');
    await child.waitForFunction(selector => document.querySelector(selector)?.getAttribute('aria-pressed') === 'true', {}, captureButton);
    await page.click('#regionCancelCapture');
    await child.waitForFunction(selector => document.querySelector(selector)?.getAttribute('aria-pressed') === 'false', {}, captureButton);
    assert.equal(await child.$eval('textarea[data-composer]', input => input.value), 'Explain this screenshot',
      'cancelling capture preserves the question and clears the active state');
    assert.equal(await child.$('[data-composer-attachments] img[src^="data:image"]'), null,
      'cancelling capture does not attach an image');
    await captureRegion();
    await child.locator('[data-composer-attachments] button[aria-label]').click();
    await child.waitForFunction(() => !document.querySelector('[data-composer-attachments] img'));
    await captureRegion();
    await child.locator('button[aria-label="Send"],button[aria-label="发送"]').click();
    await until('screenshot received by agent', () => turns().some(turn => turn.image));
    assert.ok(turns().find(turn => turn.image).text.startsWith('Explain this screenshot'),
      'the question is submitted alongside the screenshot context');
    await child.waitForFunction(() => !document.querySelector('[data-composer-attachments] img'));
    assert.match(turns().find(turn => turn.image).text, /Fixture\.pdf · (?:Screenshot|截图) p\.1/);
    const expectedImage = await page.evaluate(async () => {
      const { paperAccess } = await import('/js/pdfview.js');
      const paper = __state.papers.find(p => p.name === 'Visual.pdf');
      const { dataUrl } = await paperAccess.renderPageImage(paper.url, 2, { maxDim: 1800, quality: .9 });
      const bytes = Uint8Array.from(atob(dataUrl.split(',')[1]), c => c.charCodeAt(0));
      return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
    });
    const ask = async text => {
      await child.locator('textarea[data-composer]').fill(text);
      await child.locator('button[aria-label="Send"],button[aria-label="发送"]').click();
      return until('agent receives ' + text, () => turns().find(row => row.text.startsWith(text)));
    };
    const named = await ask('请看 Visual.pdf 的图题 3.4.14。');
    assert.match(named.text, /Visual\.pdf · p\. 2\/2/);
    assert.deepEqual(named.images, [expectedImage], 'numbered figure in another PDF reaches the agent as the correct rendered page');
    await page.evaluate(async () => {
      await __ctx.openDoc(__state.papers.find(p => p.name === 'Visual.pdf'));
      await __viewer.goToPage(2); await __viewer.refreshPage(2);
    });
    await page.waitForFunction(() => __viewer.currentVisiblePage() === 2);
    const current = await ask('这道题怎么做？');
    assert.deepEqual(current.images, [expectedImage], 'question with text and a drawing sends the drawing without requiring the word figure');
    const visualBubble = await until('visual question in history', () => child.evaluate(() =>
      [...document.querySelectorAll('[data-user-message]')].find(el => el.textContent.includes('这道题怎么做？'))?.innerHTML));
    assert(!/prt-reader-context|Answer language|<img\b/i.test(visualBubble), 'automatic page context and page images stay out of the question bubble');
    const plain = await ask('What does the word striped mean?');
    assert.deepEqual(plain.images, [], 'an ordinary vocabulary question on the same illustrated page stays text-only');
    await child.locator('textarea[data-composer]').fill('请讲 Visual.pdf 第999页的图');
    await child.locator('button[aria-label="Send"],button[aria-label="发送"]').click();
    await until('invalid page reported in Verre', () => child.evaluate(() => [...document.querySelectorAll('[role="alert"]')]
      .some(el => el.textContent.includes('999'))));
    assert.equal(await child.$eval('textarea[data-composer]', e => e.value), '请讲 Visual.pdf 第999页的图');
    assert(!turns().some(row => row.text.includes('999页')));
    assert(await child.$eval('button[aria-label="Send"],button[aria-label="发送"]', b => {
      const rect = b.getBoundingClientRect();
      return b.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    }), 'the visible error leaves the sidebar Send button clickable');
    console.log('PASS correct PDF image bytes, cross-file figure lookup, mixed text/figure page, and retained draft on missing evidence');
    await page.click('#homeBtn');
    await page.click('#homeOrganize');
    await page.locator('#paperOrganizer .po-options summary').click();
    await page.waitForSelector('#paperOrganizerInstructions:enabled', { visible: true });
    await page.type('#paperOrganizerInstructions', 'PRT_FIXTURE_GROUP');
    assert.equal(await page.$eval('#paperOrganizerInstructions', input => input.value), 'PRT_FIXTURE_GROUP');
    await page.click('#paperOrganizerClassify');
    await until('reviewable AI classification', () => page.evaluate(() =>
      [...document.querySelectorAll('dialog input')].some(input => input.value === 'Fixture group')));
    assert(turns().some(turn => turn.text.includes('PRT_FIXTURE_GROUP')));
    assert.deepEqual(directModelCalls, []);
    console.log('PASS local explanation, screenshot and classification use private agent storage');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#paperOrganizer[open]', { hidden: true });
    await page.click('#verreOpen');
    await openSetup(child);
    await clickButton(child, '使用模型 API|Use a model API');
    await clickButton(child, '^保存(?:并新建对话)?$|^Save(?: and start a new chat)?$');
    await child.waitForSelector('[role="dialog"]', { hidden: true });
    await clickButton(child, '^新对话$|^New chat$', '');
    const modelQuestion = '请分析 Visual.pdf 第2页的电路图。';
    await child.locator('textarea[data-composer]').fill(modelQuestion);
    await child.locator('button[aria-label="Send"],button[aria-label="发送"]').click();
    await until('streamed API answer', () => child.evaluate(() => document.body.innerText.includes('Fixture API answer.')));
    const modelTurn = modelRequests.at(-1);
    const parts = modelTurn.body.messages.at(-1).content;
    assert.equal(modelTurn.body.model, 'fixture-custom-model');
    assert.equal(modelTurn.auth, 'Bearer fixture-chat-key');
    assert.equal(parts[0].text, modelQuestion);
    assert(parts.some(part => part.text?.includes('Visual.pdf · p. 2/2')));
    const image = parts.find(part => part.type === 'image_url').image_url.url;
    assert.equal(createHash('sha256').update(Buffer.from(image.split(',')[1], 'base64')).digest('hex'), expectedImage);
    savedModelThread = (await aiRpc(child, 'threads.list', { limit: 50 })).result.threads.find(thread => thread.title === modelQuestion)?.id;
    assert(savedModelThread?.startsWith('model:'));
    assert.deepEqual(directModelCalls, []);
    console.log('PASS same chat interface delivers the rendered PDF image and streams the model API answer');
  }
  await stop(); await start();
  assert.deepEqual((await request('verre-source', { action: 'read', id })).source, source);
  const after = new URL((await request('verre-panel', {})).url);
  assert.equal(after.origin, new URL(address).origin);
  assert(/^#token=[a-f0-9]{32,128}$/i.test(after.hash));
  console.log('PASS source survives PRT restart and port change, Verre keeps its local origin');
  fs.copyFileSync(path.join(import.meta.dirname, 'fixtures/cn-sample.pdf'), path.join(papers, 'Fixture.pdf'));
  await until('replacement PDF revision', async () => {
    const response = await fetch(base + '/api/papers', { headers: { Origin: base, 'X-PRT-Token': token } });
    const listing = await response.json();
    return listing.papers.some(paper => paper.name === 'Fixture.pdf' && paper.documentRevision !== source.revision);
  });
  await page.click('#verreOpen'); child = await frame();
  if (savedModelThread) {
    await child.waitForSelector('textarea[data-composer]');
    const savedChat = await aiRpc(child, 'threads.open', { threadId: savedModelThread });
    assert.equal(savedChat.result.thread.id, savedModelThread);
    assert(savedChat.result.items.some(item => item.type === 'agent_message' && item.text === 'Fixture API answer.'));
    assert(!(await aiRpc(child, 'threads.list', { limit: 50 })).result.threads.some(thread => thread.title === externalName));
    console.log('PASS API conversation reloads from PRT storage after restart');
  }
  await clickReference(child, id);
  await until('stale citation feedback', () => page.$eval('#verreStatus', e => /source could not|无法定位/i.test(e.textContent)));
  assert.equal(await page.$eval('#verrePanel', el => el.hidden), false);
  console.log('PASS replaced PDF gives visible feedback and the reader never highlights a different revision');
  assert.deepEqual(errors, []);
  assert.deepEqual(requestFailures, []);
  console.log('PASS ' + (nodeHost ? 'Node in-process add-on' : useEdge ? 'Edge' : 'native WebView2') + ' Verre end-to-end checks');
} finally {
  await stop();
  if (upstream.listening) await new Promise(resolve => upstream.close(resolve));
}

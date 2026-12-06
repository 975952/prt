/** Windows acceptance for the single-file build, using synthetic papers and a fresh user profile.
 * Run node test/verre-desktop.mjs for WebView2, or add --edge for headless Edge.
 * --live-claude or --live-codex sends one synthetic passage using that agent's local configuration.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { stageExe, spawnReader, stopChild } from './_exe.mjs';
import { installFixtureAgent } from './_verre.mjs';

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
if (!live) installFixtureAgent(data, fixtureLog);
const token = randomBytes(32).toString('hex');
let app, browser, page, base;
const errors = [];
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
        /新建会话|新建对话|new (session|chat|thread)/i.test([item.innerText, item.title, item.getAttribute('aria-label')].join(' ')));
      if (btn) { btn.click(); return true; }
    }));
  }
  await until('visible composer', () => child.$eval(selector, el => el.getBoundingClientRect().width > 0));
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
async function useAgent(child, agent) {
  const picker = 'button[aria-label="Agent"],button[aria-label="智能体"],button[aria-label="代理"],button[aria-label="助手"]';
  const selected = await until('agent picker', () => child.$eval(picker, b => b.innerText.trim()));
  if (selected.includes(agent)) return;
  await child.click(picker);
  await until('available ' + agent, () => child.evaluate(name => {
    const row = [...document.querySelectorAll('[role="menuitemradio"]')].find(el => el.textContent.includes(name));
    if (row && row.getAttribute('aria-disabled') !== 'true') { row.click(); return true; }
  }, agent));
  await until('selected ' + agent, () => child.$eval(picker, (b, name) => b.innerText.includes(name), agent));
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
  await page.evaluate(() => window.__ctx.openDoc(window.__state.papers[0]));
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
  assert.equal(await page.$eval('#bubble', el => el.getBoundingClientRect().width), 0, 'reader selection menu stays inside the reader');
  assert.equal(await page.$eval('#verrePanel', p => p.dataset.view), 'docked');
  assert.equal(await page.$eval('#composer', el => el.getBoundingClientRect().height), 0);
  assert.equal(await page.$eval('#viewer', el => el.getBoundingClientRect().width > 0 && !el.closest('[inert]')), true);
  if (live) await useAgent(child, live);
  await child.waitForFunction(() => document.querySelector('textarea[data-composer]')?.value.includes('#prt-source-'), { polling: 100 });
  const draft = await child.$eval('textarea[data-composer]', e => e.value);
  const id = draft.match(/#prt-source-([\da-f-]{36})/)[1];
  const { source } = await request('verre-source', { action: 'read', id });
  assert.equal(source.paperId, expected.paperId);
  assert.equal(source.text.replace(/\s+/g, ' ').trim(), expected.text.replace(/\s+/g, ' ').trim());
  assert.deepEqual(Object.keys(source.rects), ['1', '2']);
  assert(draft.includes(source.text));
  if (process.argv.includes('--screenshots')) await page.screenshot({ path: path.join(staged.dir, 'verre-draft.png') });
  const address = (await request('verre-panel', {})).url;
  const width = await page.$eval('#verreFrameHost', el => el.clientWidth);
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
    await useAgent(child, 'Reader fixture');
    await child.click('button[aria-label="Send"],button[aria-label="发送"]');
    await until('fixture answer', () => child.evaluate(() => document.body.innerText.includes('Fixture answer.')));
    const records = fs.readFileSync(fixtureLog, 'utf8').trim().split(/\r?\n/).map(JSON.parse);
    assert(records.some(row => row.text.includes(source.text) && row.text.includes('Fixture.pdf') && row.text.includes('#prt-source-')));
    assert(records.every(row => !row.readerToken));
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
    await page.evaluate(async () => {
      const reader = window.__viewer;
      await reader.goToPage(1); await reader.refreshPage(1);
      const passage = reader.rendered.get(1).textDiv.querySelector('span').firstChild;
      const range = document.createRange(); range.selectNodeContents(passage);
      const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
      document.querySelector('#viewer').dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    await page.waitForFunction(() => window.__state.selection?.page === 1);
    await page.$eval('#bubble [data-act="explain"]', b => b.click());
    await until('direct explanation turn', () => turns().length >= 2);
    assert(turns().at(-1).text.includes('Fixture.pdf'));
    await page.click('#verreCapture');
    const rect = await page.$eval('#viewer', v => { const r = v.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 55 }; });
    await page.mouse.move(rect.x, rect.y); await page.mouse.down();
    await page.mouse.move(rect.x + 95, rect.y + 55, { steps: 6 }); await page.mouse.up();
    await child.waitForSelector('img[src^="data:image"]');
    await child.click('button[aria-label="Send"],button[aria-label="发送"]');
    await until('screenshot received by agent', () => turns().some(turn => turn.image));
    await page.click('#homeBtn');
    await page.click('#homeOrganize');
    await page.locator('#paperOrganizer .po-options summary').click();
    await page.waitForSelector('#paperOrganizerInstructions:enabled', { visible: true });
    await page.type('#paperOrganizerInstructions', 'PRT_FIXTURE_GROUP');
    assert.equal(await page.$eval('#paperOrganizerInstructions', input => input.value), 'PRT_FIXTURE_GROUP');
    await page.click('#paperOrganizerClassify');
    await until('reviewable Verre classification', () => page.evaluate(() =>
      [...document.querySelectorAll('dialog input')].some(input => input.value === 'Fixture group')));
    assert(turns().some(turn => turn.text.includes('PRT_FIXTURE_GROUP')));
    assert.deepEqual(directModelCalls, []);
    console.log('PASS explanation, screenshot and classification use Verre; the translation API received zero chat turns');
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
  await clickReference(child, id);
  await until('stale citation feedback', () => page.$eval('#verreStatus', e => /source could not|无法定位/i.test(e.textContent)));
  assert.equal(await page.$eval('#verrePanel', el => el.hidden), false);
  console.log('PASS replaced PDF gives visible feedback and the reader never highlights a different revision');
  assert.deepEqual(errors, []);
  console.log('PASS ' + (nodeHost ? 'Node in-process add-on' : useEdge ? 'Edge' : 'native WebView2') + ' Verre end-to-end checks');
} finally { await stop(); }

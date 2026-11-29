/**
 * Send range (整篇论文 / 联网搜索) — current product behaviour.
 *   node test/send-range.mjs
 *
 * The composer scope chip was removed on 2026-11-04. What remains, and is tested here:
 *  · Settings → 交互与发送 has two defaults (整篇论文, 联网搜索); they decide each send's range;
 *  · the composer hint (#composerHint) states what this send will include;
 *  · scripts can override one send's range with __ctx.setScopeRange (four combinations);
 *  · a sent request freezes its own range: retry/restore reuse it even after the range changes;
 *  · without an open paper, the full-paper part is reported as unavailable instead of sending nothing silently.
 * Isolated server + data dir; the model endpoint is unreachable on purpose (no paid model call).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { assertIsolatedDataDir, ROOT, SANDBOX } from './_env.mjs';

fs.mkdirSync(SANDBOX, { recursive: true });
const scratch = fs.mkdtempSync(path.join(SANDBOX, 'send-range-'));
const DATA = path.join(scratch, 'data');
const PAPERS = path.join(scratch, 'papers');
assertIsolatedDataDir(DATA);
fs.mkdirSync(DATA);
fs.mkdirSync(PAPERS);
fs.copyFileSync(path.join(import.meta.dirname, 'fixtures', 'multipage-sample.pdf'), path.join(PAPERS, 'range-fixture.pdf'));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const check = (n, ok, d = '') => { checks.push({ n, ok }); console.log(`  ${ok ? '✅' : '❌'} ${n}${d ? `  — ${d}` : ''}`); };

async function findPort() {
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const p = probe.address().port;
  await new Promise((r) => probe.close(r));
  return p;
}

let browser;
let server;
try {
  const port = await findPort();
  server = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: { ...process.env, PORT: String(port), PRT_DATA_DIR: DATA, PRT_PAPERS_DIR: PAPERS, PRT_INTEGRATION_SETTINGS_DIR: path.join(scratch, 'settings'),
      NO_OPEN: '1', PRT_REQUIRE_TOKEN: '0', PRT_DIAGNOSTICS: '1' },
    stdio: 'ignore',
  });
  const BASE = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 80 && !ready; i++) { await wait(100); try { ready = (await fetch(`${BASE}/api/health`)).ok; } catch { /* wait */ } }
  check('隔离服务启动', ready);
  if (!ready) throw new Error('服务没起来');
  // Unreachable model: a send fails fast and locally, never reaching a paid API.
  await fetch(`${BASE}/api/config`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ baseURL: 'http://127.0.0.1:1/v1', model: 'range-mock', apiKey: 'range-key' }),
  });

  const candidates = [process.env.CHROME, 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].filter(Boolean);
  const executablePath = candidates.find(p => fs.existsSync(p));
  browser = await puppeteer.launch({ executablePath, headless: 'shell', args: ['--no-sandbox', '--disable-gpu'],
    defaultViewport: { width: 1500, height: 950 } });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('dialog', (d) => d.type() === 'beforeunload' ? d.accept() : d.dismiss());
  await page.evaluateOnNewDocument(() => { localStorage.setItem('reader.locale', 'zh-CN'); localStorage.setItem('reader.agentRead', '0'); });
  const modelCalls = [];
  page.on('request', (req) => { if (/\/api\/chat(?:\?|$)/.test(req.url())) modelCalls.push(req.url()); });

  await page.goto(`${BASE}/?open=${encodeURIComponent('range-fixture.pdf')}&topbar=static`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.page[data-page="1"] canvas', { timeout: 30000 });
  await page.waitForFunction(() => !!window.__ctx?.setScopeRange, { timeout: 15000 });
  await page.evaluate(() => window.__ctx.setPanelVisible('chat', true));
  await wait(400);
  const hint = () => page.evaluate(() => document.querySelector('#composerHint')?.textContent || '');

  /* ① 范围芯片已移除；默认值来自设置页两个开关（默认都开） */
  check('① 输入框旁不再有范围芯片（2026-11-04 移除）', await page.evaluate(() => !document.querySelector('#composerScope')));
  const initial = await page.evaluate(() => ({ range: window.__ctx.scopeRange, full: window.__state.useFullText, web: window.__state.useWeb }));
  check('① 默认范围是「论文 + 联网」', initial.range === 'paper-web' && initial.full && initial.web, JSON.stringify(initial));
  // Progress notes (e.g. 已准备好整篇论文) may hold the hint until the user next touches the composer.
  // Full-text preparation finishes in the background and may post its note after the first touch,
  // so touch the composer again until the steady scope summary is shown (bounded).
  let h0 = '';
  for (let i = 0; i < 20; i++) {
    await page.evaluate(() => { const input = document.querySelector('#chatInput'); input.focus(); input.dispatchEvent(new Event('input', { bubbles: true })); });
    await wait(150);
    h0 = await hint();
    if (/当前页上下文/.test(h0)) break;
  }
  check('① 输入框下的短状态写明这次会发什么', /当前页上下文/.test(h0) && /整篇论文/.test(h0) && /联网搜索/.test(h0), h0);

  /* ② 设置页两个默认值即时生效 */
  const settings = await page.evaluate(async () => {
    document.querySelector('#settingsBtn').click();
    await new Promise((r) => setTimeout(r, 200));
    const full = document.querySelector('#cfgUseFullText');
    const web = document.querySelector('#cfgUseWeb');
    const before = { full: full.checked, web: web.checked };
    full.checked = false; full.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 150));
    const webOnly = window.__ctx.scopeRange;
    web.checked = false; web.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 150));
    const none = window.__ctx.scopeRange;
    full.checked = true; full.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 150));
    const paperOnly = window.__ctx.scopeRange;
    web.checked = true; web.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 150));
    const restored = window.__ctx.scopeRange;
    document.querySelector('#closeSettings')?.click();
    return { before, webOnly, none, paperOnly, restored };
  });
  check('② 设置页两个开关默认都勾选', settings.before.full && settings.before.web, JSON.stringify(settings.before));
  check('② 关掉「整篇论文」→ 只联网', settings.webOnly === 'web', settings.webOnly);
  check('② 两个都关 → 当前内容', settings.none === 'current', settings.none);
  check('② 只开「整篇论文」→ 整篇论文', settings.paperOnly === 'paper', settings.paperOnly);
  check('② 两个都开回到「论文 + 联网」', settings.restored === 'paper-web', settings.restored);

  /* ③ 脚本可临时改这次发送的范围；短状态跟着变 */
  const overviews = {};
  for (const range of ['current', 'paper', 'web', 'paper-web']) {
    await page.evaluate((r) => window.__ctx.setScopeRange(r), range);
    overviews[range] = { hint: await hint(), state: await page.evaluate(() => ({ full: window.__state.useFullText, web: window.__state.useWeb })) };
  }
  check('③ 当前内容：只说当前页，不带整篇/联网',
    !/整篇论文|联网/.test(overviews.current.hint) && !overviews.current.state.full && !overviews.current.state.web, overviews.current.hint);
  check('③ 整篇论文：带整篇、不联网',
    /整篇论文/.test(overviews.paper.hint) && !/联网/.test(overviews.paper.hint) && overviews.paper.state.full && !overviews.paper.state.web, overviews.paper.hint);
  check('③ 联网搜索：联网、不带整篇',
    /联网搜索/.test(overviews.web.hint) && !/整篇论文/.test(overviews.web.hint) && overviews.web.state.web && !overviews.web.state.full, overviews.web.hint);
  check('③ 论文 + 联网：两者都带', /整篇论文/.test(overviews['paper-web'].hint) && /联网搜索/.test(overviews['paper-web'].hint), overviews['paper-web'].hint);
  await page.evaluate(() => window.__ctx.setScopeRange('nonsense'));
  check('③ 未知范围被忽略', (await page.evaluate(() => window.__ctx.scopeRange)) === 'paper-web');

  /* ④ 已发出的请求把自己的范围固定下来：之后改范围不影响它的重试 */
  await page.evaluate(() => {
    window.__ctx.setScopeRange('web');
    const input = document.querySelector('#chatInput');
    input.value = 'range freeze probe'; input.dispatchEvent(new Event('input', { bubbles: true }));
    window.__rangeSend = window.__ctx.send();
  });
  await page.waitForFunction(() => window.__state.sessionEntries.some(row => row.kind !== 'user' && row.retry?.question === 'range freeze probe'),
    { timeout: 15000, polling: 100 });
  await page.evaluate(() => window.__ctx.setScopeRange('current'));
  await page.evaluate(() => window.__rangeSend).catch(() => {});
  await page.waitForFunction(() => !window.__state.busy, { timeout: 30000, polling: 100 });
  const frozen = await page.evaluate(() => window.__state.sessionEntries.find(row => row.kind !== 'user' && row.retry?.question === 'range freeze probe')?.retry);
  check('④ 待发记录固定了发送时的范围（联网、不带整篇）',
    frozen?.scopeRange === 'web' && frozen.useWeb === true && frozen.useFullText === false, JSON.stringify(frozen && { scopeRange: frozen.scopeRange, web: frozen.useWeb, full: frozen.useFullText }));
  check('④ 之后改范围只影响下一次发送', (await page.evaluate(() => window.__ctx.scopeRange)) === 'current');
  check('④ 模型请求只发往本地不可达的测试地址（不调用付费模型）', modelCalls.every(url => url.startsWith(BASE)), String(modelCalls.length));

  /* ⑤ 没打开论文时，整篇论文如实标注为不可提取 */
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!window.__ctx?.setScopeRange, { timeout: 15000 });
  await wait(400);
  const noDoc = await page.evaluate(() => { window.__ctx.setScopeRange('paper'); return window.__ctx.rangeOverview(); });
  check('⑤ 没有打开论文时「整篇论文」标注为暂不可提取', /整篇论文（暂不可提取）/.test(noDoc), noDoc);

  check('整页无 JS 报错', errors.length === 0, errors.slice(0, 2).join(' | '));

  console.log('\n════════════════════════════════════════');
  const failed = checks.filter((c) => !c.ok);
  console.log(`发送范围（设置默认值 + 输入框提示 + 单次范围固定）：${checks.length} 条断言，失败 ${failed.length} 条`);
  if (failed.length) { failed.forEach((c) => console.log(`  · ${c.n}`)); process.exitCode = 1; } else { console.log('全部通过。'); }
} finally {
  await browser?.close().catch(() => {});
  server?.kill();
}

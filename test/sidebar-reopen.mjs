import puppeteer from 'puppeteer-core';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
const root = path.resolve(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prt-reopen-'));
for (const dir of ['data', 'papers']) fs.mkdirSync(path.join(tmp, dir));
const exe = path.join(tmp, 'reader.exe');
fs.copyFileSync(path.join(root, 'prt.exe'), exe);
const dataDir = path.join(tmp, 'data');
const papersDir = path.join(tmp, 'papers');
// 自己的服务靠「papers 里这篇独有命名的论文」识别（Rust 版 /api/papers 不返回 dir 字段）；
// 同时也让后续「点文件列表打开论文」有东西可点。
const marker = `sidebar-marker-${path.basename(tmp)}.pdf`;
fs.copyFileSync(path.join(import.meta.dirname, 'fixtures', 'multipage-sample.pdf'), path.join(papersDir, marker));
const child = spawn(exe, ['--background'], { windowsHide: true, stdio: 'ignore', env: { ...process.env, PRT_DATA_DIR: dataDir, PRT_PAPERS_DIR: papersDir, PRT_REQUIRE_TOKEN: '0' } });
let browser;
try {
  let base;
  for (let attempt = 0; attempt < 60 && !base; attempt++) {
    await new Promise(r => setTimeout(r, 300));
    for (let port = 8760; port < 8860; port++) {
      try {
        const candidate = `http://127.0.0.1:${port}`;
        const listing = await fetch(candidate + '/api/papers', { signal: AbortSignal.timeout(150) }).then((r) => r.json());
        if ((listing.papers || []).some((p) => p.name === marker)) { base = candidate; break; }
      } catch {}
    }
  }
  assert.ok(base, 'isolated exe listening');
  const chrome = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(fs.existsSync);
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, userDataDir: path.join(tmp, 'profile') });
  const page = await browser.newPage();
  await page.setViewport({ width: 1400, height: 900 });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  // The reader window polls the integration broker continuously, so the network never idles.
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__ctx && !document.documentElement.hasAttribute('data-startup'), { timeout: 30000 });
  // Startup opens the Library by default (d5d9ba7); the left rails belong to the reader view.
  await page.evaluate(marker => window.__ctx.openDoc(window.__state.papers.find(paper => paper.name === marker)), marker);
  await page.waitForSelector('[data-rail="files"]', { visible: true, timeout: 20000 });
  assert.equal(await (await fetch(base + '/js/app.js')).text(), fs.readFileSync(path.join(root, 'public/js/app.js'), 'utf8'), 'embedded source matches');
  const leftOpen = () => document.body.classList.contains('no-left') === false
    && document.querySelector('#leftSide').getBoundingClientRect().width > 0;
  const panelShown = id => !document.querySelector(`[data-panel="${id}"]`).classList.contains('hidden');
  for (const [rail, id] of [['files', 'files'], ['outline', 'outline'], ['notes', 'notes']]) {
    // Rails switch the left panel; the topbar toggle is the single close/reopen control
    // (per-panel hide buttons were removed in e7c3d8c).
    if (!await page.evaluate(id => !document.body.classList.contains('no-left')
      && !document.querySelector(`[data-panel="${id}"]`).classList.contains('hidden'), id)) await page.click(`[data-rail="${rail}"]`);
    await page.waitForFunction(`(${leftOpen})() && (${panelShown})(${JSON.stringify(id)})`);
    await page.click('#topbarLeftToggle');
    await page.waitForFunction(() => document.body.classList.contains('no-left'));
    await page.click('#topbarLeftToggle');
    await page.waitForFunction(`(${leftOpen})() && (${panelShown})(${JSON.stringify(id)})`);
    // Clicking the active rail again collapses the side; the topbar brings the same panel back.
    await page.click(`[data-rail="${rail}"]`);
    await page.waitForFunction(() => document.body.classList.contains('no-left'));
    await page.click('#topbarLeftToggle');
    await page.waitForFunction(`(${leftOpen})() && (${panelShown})(${JSON.stringify(id)})`);
    console.log(`PASS ${id}: rail open -> topbar close -> reopen -> rail collapse -> topbar reopen`);
  }
  assert.deepEqual(errors, []);
  console.log('PASS embedded source and zero page errors');
} finally {
  await browser?.close();
  try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  try { child.kill(); } catch {}
}

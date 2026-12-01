/** 空闲 + 打开大 PDF 期间，页面向后端发了多少请求、各占多少时间（真 exe，隔离沙箱）。 */
import fs from 'node:fs'; import path from 'node:path'; import net from 'node:net';
import puppeteer from 'puppeteer-core';
import { stageExe, spawnReader, stopChild } from '../_exe.mjs';
import { assertIsolatedDataDir } from '../_env.mjs';
const srcPapers = process.argv[2]; const big = process.argv[3];
const staged = stageExe('perf-idle'); const dataDir = assertIsolatedDataDir(path.join(staged.dir, 'data')); const papersDir = path.join(staged.dir, 'papers');
fs.mkdirSync(dataDir, { recursive: true }); fs.cpSync(srcPapers, papersDir, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, l, t = 120000) => { const s = Date.now(); while (Date.now() - s < t) { try { const r = await fn(); if (r) return r; } catch {} await sleep(100); } throw new Error('Timeout ' + l); };
const s0 = net.createServer(); await new Promise((r) => s0.listen(0, '127.0.0.1', r)); const port = s0.address().port; await new Promise((r) => s0.close(r));
const base = `http://127.0.0.1:${port}`; const portFile = path.join(dataDir, 'webview2', 'EBWebView', 'DevToolsActivePort');
const child = spawnReader(staged.exe, { args: ['--port', String(port)], env: { PRT_DATA_DIR: dataDir, PRT_PAPERS_DIR: papersDir, PRT_REQUIRE_TOKEN: '0', WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0' } });
let browser;
try {
  await until(async () => (await fetch(base + '/api/health')).ok, 'HTTP');
  const dp = await until(() => { const v = fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0].trim(); return /^\d+$/.test(v) ? v : null; }, 'cdp');
  const ws = await until(async () => (await (await fetch(`http://127.0.0.1:${dp}/json/version`)).json()).webSocketDebuggerUrl, 'ws');
  browser = await puppeteer.connect({ browserWSEndpoint: ws, defaultViewport: null, protocolTimeout: 300000 });
  const page = await until(async () => (await browser.pages()).find((p) => p.url().startsWith(base)), 'page');
  const client = await page.createCDPSession(); await client.send('Network.enable');
  let bucket = {}; const open = new Map();
  client.on('Network.requestWillBeSent', (e) => open.set(e.requestId, { u: e.request.url, t: e.timestamp }));
  client.on('Network.loadingFinished', (e) => { const o = open.get(e.requestId); if (!o) return; open.delete(e.requestId);
    const k = new URL(o.u).pathname; const b = (bucket[k] ||= { n: 0, ms: 0, max: 0 }); const d = (e.timestamp - o.t) * 1000; b.n++; b.ms += d; b.max = Math.max(b.max, d); });
  const dump = (label) => { console.log(`\n== ${label}`); Object.entries(bucket).sort((a, b) => b[1].ms - a[1].ms).slice(0, 10).forEach(([k, v]) => console.log(`  ${String(v.n).padStart(4)} 次  合计 ${Math.round(v.ms).toString().padStart(6)} ms  最慢 ${Math.round(v.max)} ms  ${k}`)); bucket = {}; };
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#home .home-item, #fileList li', { timeout: 120000 });
  await sleep(8000); dump('书架出现后 8 秒（含启动期请求）');
  await sleep(10000); dump('完全空闲 10 秒');
  if (big) {
    const rel = path.basename(big);
    await page.evaluate((name) => { const li = [...document.querySelectorAll('#fileList li')].find((x) => x.textContent.includes(name.slice(0, 6))); li?.click(); }, rel);
    await until(() => page.evaluate(() => !!window.__viewer?.pdf), 'open', 200000);
    await sleep(6000); dump('打开大 PDF 后 6 秒');
    await sleep(10000); dump('阅读页空闲 10 秒');
  }
} finally { try { await browser?.disconnect(); } catch {} await stopChild(child); }

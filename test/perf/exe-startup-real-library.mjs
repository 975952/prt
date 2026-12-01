/**
 * 用用户书架的只读拷贝（隔离 data）启动真 exe，量：启动到 /api/health、首次/再次 /api/papers、
 * 书架出现。不碰用户的 data/papers，不碰用户正在用的实例。
 *   node test/perf/exe-startup-real-library.mjs "<papers 目录>"
 */
import fs from 'node:fs'; import path from 'node:path'; import net from 'node:net';
import puppeteer from 'puppeteer-core';
import { stageExe, spawnReader, stopChild } from '../_exe.mjs';
import { assertIsolatedDataDir } from '../_env.mjs';
const srcPapers = process.argv[2];
if (!srcPapers || !fs.existsSync(srcPapers)) throw new Error('给 papers 目录');
const staged = stageExe('perf-startup-lib');
const dataDir = assertIsolatedDataDir(path.join(staged.dir, 'data'));
const papersDir = path.join(staged.dir, 'papers');
fs.mkdirSync(dataDir, { recursive: true });
const t = Date.now(); fs.cpSync(srcPapers, papersDir, { recursive: true });
console.log(`拷贝 ${Math.round((Date.now() - t) / 1000)} s`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, label, timeout = 120000) => { const s = Date.now(); while (Date.now() - s < timeout) { try { const r = await fn(); if (r) return r; } catch {} await sleep(100); } throw new Error('Timeout ' + label); };
const free = async () => { const s = net.createServer(); await new Promise((r) => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise((r) => s.close(r)); return p; };
const port = await free(); const base = `http://127.0.0.1:${port}`;
const portFile = path.join(dataDir, 'webview2', 'EBWebView', 'DevToolsActivePort');
const run = async (label) => {
  fs.rmSync(portFile, { force: true });
  const t0 = Date.now();
  const child = spawnReader(staged.exe, { args: ['--port', String(port)], env: { PRT_DATA_DIR: dataDir, PRT_PAPERS_DIR: papersDir, PRT_REQUIRE_TOKEN: '0',
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0' } });
  let browser;
  try {
    await until(async () => (await fetch(base + '/api/health')).ok, 'HTTP');
    const tHealth = Date.now() - t0;
    const times = [];
    for (let i = 0; i < 3; i++) { const s = Date.now(); const r = await fetch(base + '/api/papers'); const j = await r.json(); times.push(Date.now() - s); if (!i) console.log(`  /api/papers 返回 ${j.papers?.length} 篇`); }
    const dp = await until(() => { const v = fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0].trim(); return /^\d+$/.test(v) ? v : null; }, 'cdp port');
    const ws = await until(async () => (await (await fetch(`http://127.0.0.1:${dp}/json/version`)).json()).webSocketDebuggerUrl, 'cdp');
    browser = await puppeteer.connect({ browserWSEndpoint: ws, defaultViewport: null, protocolTimeout: 300000 });
    const page = await until(async () => (await browser.pages()).find((p) => p.url().startsWith(base)), 'page');
    await page.waitForSelector('#home .home-item, #fileList li', { timeout: 120000 });
    const tShelf = Date.now() - t0;
    const long = await page.evaluate(() => new Promise((res) => { const l = []; try { new PerformanceObserver((x) => x.getEntries().forEach((e) => l.push(Math.round(e.duration)))).observe({ entryTypes: ['longtask'] }); } catch {} setTimeout(() => res(l), 4000); }));
    console.log(`${label}：/api/health ${tHealth} ms；书架出现 ${tShelf} ms；/api/papers ${times.join('/')} ms；之后 4 s 内长任务 ${long.length} 个 共 ${long.reduce((a, b) => a + b, 0)} ms`);
    const c0 = Date.now(); await browser.disconnect(); browser = null;
    await stopChild(child); console.log(`  结束进程 ${Date.now() - c0} ms`);
  } finally { try { await browser?.disconnect(); } catch {} await stopChild(child); }
};
await run('首次启动（无缓存）');
await sleep(1500);
await run('再次启动');

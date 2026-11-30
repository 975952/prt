/**
 * 真 exe（Rust 后端 + WebView2）里打开大 PDF 的耗时：点卡片 → pdf 打开 → 第一页画布。
 * 沙箱副本 + 隔离 data/papers，绝不碰用户正在用的实例。
 *
 *   node test/perf/exe-open-big.mjs "<pdf 路径>"        （EXE=… 可换被测 exe）
 */
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import puppeteer from 'puppeteer-core';
import { stageExe, spawnReader, stopChild } from '../_exe.mjs';
import { assertIsolatedDataDir } from '../_env.mjs';

const src = process.argv[2];
if (!src || !fs.existsSync(src)) throw new Error('给一个 PDF 路径');
const staged = stageExe('perf-exe-open');
const dataDir = assertIsolatedDataDir(path.join(staged.dir, 'data'));
const papersDir = path.join(staged.dir, 'papers');
fs.mkdirSync(dataDir, { recursive: true }); fs.mkdirSync(papersDir, { recursive: true });
fs.copyFileSync(src, path.join(papersDir, path.basename(src)));
console.log(`exe：${process.env.EXE || 'prt.exe'}；论文 ${(fs.statSync(src).size / 1048576).toFixed(1)} MB`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function freePort() { const s = net.createServer(); await new Promise((r) => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise((r) => s.close(r)); return p; }
async function until(fn, label, timeout = 60000) {
  const start = Date.now();
  while (Date.now() - start < timeout) { try { const r = await fn(); if (r) return r; } catch { /* retry */ } await sleep(100); }
  throw new Error(`Timeout: ${label}`);
}
const httpPort = await freePort();
const base = `http://127.0.0.1:${httpPort}`;
const portFile = path.join(dataDir, 'webview2', 'EBWebView', 'DevToolsActivePort');
const child = spawnReader(staged.exe, { args: ['--port', String(httpPort)], env: {
  PRT_DATA_DIR: dataDir, PRT_PAPERS_DIR: papersDir, PRT_REQUIRE_TOKEN: '0',
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0' } });
let browser;
try {
  await until(async () => (await fetch(base + '/api/health')).ok, 'HTTP');
  const debugPort = await until(() => { const v = fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0].trim(); return /^\d+$/.test(v) ? v : null; }, 'CDP port');
  const ws = await until(async () => (await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json()).webSocketDebuggerUrl, 'CDP');
  browser = await puppeteer.connect({ browserWSEndpoint: ws, defaultViewport: null, protocolTimeout: 600000 });
  const page = await until(async () => (await browser.pages()).find((p) => p.url().startsWith(base)), 'page');
  await page.waitForSelector('#fileList li', { timeout: 60000 });
  await sleep(1500);
  const t0 = Date.now();
  await page.evaluate(() => document.querySelector('#fileList li').click());
  const at = {};
  const mark = async (label, fn) => { await until(() => page.evaluate(fn), label, 300000); at[label] = Date.now() - t0; };
  await mark('pdf 打开', () => !!window.__viewer?.pdf);
  await mark('第一页画布', () => !!window.__viewer?.rendered?.get(1)?.canvas);
  console.log('打开耗时（ms）：', at);
  // 打开期间界面是否还能响应：量一次 /api/health 往返
  const h0 = Date.now(); await fetch(base + '/api/health'); console.log('打开后 /api/health 往返', Date.now() - h0, 'ms');
} finally {
  try { await browser?.disconnect(); } catch { /* ignore */ }
  await stopChild(child);
}

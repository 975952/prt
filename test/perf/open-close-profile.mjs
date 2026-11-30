/**
 * 打开 / 关闭 大文件的 CPU 画像：用真实的大论文，记录
 *   ① 点卡片 → 第一页可见 的分段耗时
 *   ② 这段时间里主线程的长任务，以及 CPU profile 里最耗时的自家函数
 *   ③ 关闭标签（切回书架）的耗时与长任务
 * 只读拷贝用户论文到 artifacts，隔离的 data/papers，不碰用户数据。
 *
 *   node test/perf/open-close-profile.mjs ["论文路径"]
 */
import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const OUT = path.join(ROOT, 'test', 'artifacts', 'perf-open-close');
const DATA = path.join(OUT, 'data');
const PAPERS = path.join(OUT, 'papers');
const PORT = Number(process.env.PORT || 8981);
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = process.env.CHROME
  || ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'].find((p) => fs.existsSync(p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const src = process.argv[2] || process.env.PAPER;
if (!src || !fs.existsSync(src)) throw new Error('给一个 PDF 路径：node test/perf/open-close-profile.mjs "<path>"');
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(DATA, { recursive: true }); fs.mkdirSync(PAPERS, { recursive: true });
const NAME = path.basename(src);
fs.copyFileSync(src, path.join(PAPERS, NAME));
const MB = (fs.statSync(src).size / 1048576).toFixed(1);
console.log(`论文：${NAME}（${MB} MB，只读拷贝）`);

const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { stdio: 'ignore',
  env: { ...process.env, PORT: String(PORT), PRT_DATA_DIR: DATA, PRT_PAPERS_DIR: PAPERS, NO_OPEN: '1', PRT_REQUIRE_TOKEN: '0' } });
process.on('exit', () => { try { server.kill(); } catch { /* ignore */ } });
let up = false;
for (let i = 0; i < 50 && !up; i++) { await sleep(400); up = await fetch(`${BASE}/api/health`).then((r) => r.ok).catch(() => false); }
if (!up) throw new Error('server 没起来');

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'shell', protocolTimeout: 600000,
  args: ['--no-sandbox', '--window-size=1500,950'], defaultViewport: { width: 1500, height: 950, deviceScaleFactor: 1 } });
const page = await browser.newPage();
const pdfReqs = [];
page.on('requestfinished', (rq) => {
  if (!rq.url().includes('/api/pdf')) return;
  const t = rq.timing?.();
  pdfReqs.push({ range: rq.headers().range || 'full', ms: t ? Math.round(t.receiveHeadersEnd) : -1 });
});
const client = await page.createCDPSession();
await client.send('Profiler.enable');
await client.send('Profiler.setSamplingInterval', { interval: 200 });

const marks = async () => page.evaluate(() => ({
  pdf: !!window.__viewer?.pdf, pages: window.__viewer?.numPages || 0,
  first: !!window.__viewer?.rendered?.get(1)?.canvas,
  text: window.__viewer?.rendered?.get(1)?.textDiv?.childElementCount || 0,
}));

await page.goto(`${BASE}/?topbar=static`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#fileList li', { timeout: 30000 });
await page.evaluate(() => { window.__long = []; try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__long.push({ d: Math.round(e.duration), at: Math.round(e.startTime) }); }).observe({ entryTypes: ['longtask'] }); } catch { /* */ } });
await sleep(1500);

/* ── 打开 ── */
await client.send('Profiler.start');
const t0 = Date.now();
await page.evaluate(() => document.querySelector('#fileList li').click());
const stamp = {};
const waitFor = async (label, fn, timeout = 180000) => {
  const start = Date.now();
  while (Date.now() - start < timeout) { if (await page.evaluate(fn)) { stamp[label] = Date.now() - t0; return; } await sleep(50); }
  stamp[label] = null;
};
await waitFor('pdf 打开', () => !!window.__viewer?.pdf);
await waitFor('第一页画布', () => !!window.__viewer?.rendered?.get(1)?.canvas);
await waitFor('文本层', () => (window.__viewer?.rendered?.get(1)?.textDiv?.childElementCount || 0) > 0);
await sleep(3000);
const openProfile = await client.send('Profiler.stop');
const openLong = await page.evaluate(() => { const l = window.__long.slice(); window.__long = []; return l; });
console.log('\n打开耗时（ms，从点击算起）：', stamp, '页数：', (await marks()).pages);

/* ── 关闭（切回书架）── */
await sleep(1000);
await client.send('Profiler.start');
const c0 = Date.now();
await page.evaluate(() => {
  const back = document.querySelector('#homeBtn, [data-nav="home"], #navHome, .workspace-nav [data-screen="home"]');
  if (back) back.click(); else window.__ctx?.showScreen?.('home');
});
let closed = null;
for (let i = 0; i < 400 && closed === null; i++) {
  await sleep(50);
  if (await page.evaluate(() => !!document.querySelector('#home:not(.hidden)'))) closed = Date.now() - c0;
}
await sleep(2500);
const closeProfile = await client.send('Profiler.stop');
const closeLong = await page.evaluate(() => window.__long.slice());
console.log('回到书架耗时（ms）：', closed);

/* ── profile → 自家函数 self time ── */
function top(profile, label) {
  const nodes = new Map(profile.profile.nodes.map((n) => [n.id, n]));
  const self = new Map();
  const dt = profile.profile.timeDeltas || [];
  const samples = profile.profile.samples || [];
  let total = 0;
  for (let i = 0; i < samples.length; i++) {
    const n = nodes.get(samples[i]); if (!n) continue;
    const ms = (dt[i] || 0) / 1000; total += ms;
    const f = n.callFrame;
    const file = (f.url || '').split('/').pop() || '(native)';
    const key = `${file}:${f.functionName || '(anonymous)'}:${f.lineNumber + 1}`;
    self.set(key, (self.get(key) || 0) + ms);
  }
  const rows = [...self].sort((a, b) => b[1] - a[1]);
  const mine = rows.filter(([k]) => /^(app|pdfview|pdf-|shelf-|agent|prefs|startup|util|tabs|library|glass|immersive|citation|composer|image-viewer)/.test(k));
  console.log(`\n=== ${label}：采样总计 ${Math.round(total)} ms`);
  console.log('— 最耗时（含 pdf.js / 浏览器内部）');
  for (const [k, v] of rows.slice(0, 12)) console.log(`   ${Math.round(v).toString().padStart(6)} ms  ${k}`);
  console.log('— 只看本项目代码');
  for (const [k, v] of mine.slice(0, 15)) console.log(`   ${Math.round(v).toString().padStart(6)} ms  ${k}`);
}
const sum = (l) => l.reduce((a, b) => a + b.d, 0);
console.log(`\n长任务：打开 ${openLong.length} 个共 ${sum(openLong)} ms（最长 ${Math.max(0, ...openLong.map((x) => x.d))} ms）；`
  + `关闭 ${closeLong.length} 个共 ${sum(closeLong)} ms（最长 ${Math.max(0, ...closeLong.map((x) => x.d))} ms）`);
top(openProfile, '打开');
top(closeProfile, '关闭');

fs.writeFileSync(path.join(OUT, 'open.cpuprofile'), JSON.stringify(openProfile.profile));
fs.writeFileSync(path.join(OUT, 'close.cpuprofile'), JSON.stringify(closeProfile.profile));
console.log(`\nprofile 已存：${OUT}`);
await browser.close(); server.kill();

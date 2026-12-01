/**
 * 放大后单页重画到底卡在哪一步：getPage / 文本内容 / 栅格化 / 文本层。
 *   PAPER=bench.pdf SCALE=3.5 node perf/zoom-render-probe.mjs
 * 只读拷贝论文到隔离目录，不碰用户数据。
 */
import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const OUT = path.join(import.meta.dirname, '..', 'artifacts', 'perf-zoom-probe');
const DATA = path.join(OUT, 'data');
const PAPERS = path.join(OUT, 'papers');
const PORT = Number(process.env.PORT || 8981);
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = process.env.CHROME || 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe';
const SCALE = Number(process.env.SCALE || 3.5);
const GPU = process.env.GPU === '1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(PAPERS, { recursive: true });
const SRC = path.join(ROOT, 'papers', process.env.PAPER || 'bench.pdf');
const from = fs.existsSync(SRC) ? SRC : path.join(ROOT, 'test', 'fixtures', 'multipage-sample.pdf');
fs.copyFileSync(from, path.join(PAPERS, path.basename(from)));
console.log(`论文 ${path.basename(from)}，SCALE=${SCALE}，GPU=${GPU}`);

const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
  stdio: 'ignore',
  env: { ...process.env, PORT: String(PORT), PRT_DATA_DIR: DATA, PRT_PAPERS_DIR: PAPERS, NO_OPEN: '1', PRT_REQUIRE_TOKEN: '0', PRT_DIAGNOSTICS: '1' },
});
process.on('exit', () => { try { server.kill(); } catch { /* ignore */ } });
let up = false;
for (let i = 0; i < 40 && !up; i++) { await sleep(400); up = await fetch(`${BASE}/api/health`).then((r) => r.ok).catch(() => false); }
if (!up) throw new Error('server 没起来');

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'shell', protocolTimeout: 120000,
  args: ['--no-sandbox', '--window-size=1500,950', ...(GPU ? [] : ['--disable-gpu'])],
  defaultViewport: { width: 1500, height: 950, deviceScaleFactor: 1 },
});
try {
  const page = await browser.newPage();
  page.on('console', (m) => { if (m.type() === 'warning' || m.type() === 'error') console.log('  [page]', m.text().slice(0, 200)); });
  await page.goto(`${BASE}/?topbar=static`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#fileList li', { timeout: 20000 });
  await page.evaluate(() => document.querySelector('#fileList li').click());
  await page.waitForFunction(() => window.__viewer?.pdf, { timeout: 60000 });
  await sleep(3000);

  // 在页面里给每一步打点（只包装，不改逻辑）
  await page.evaluate(() => {
    const v = window.__viewer;
    window.__steps = [];
    const mark = (s) => window.__steps.push(`${Math.round(performance.now())} ${s}`);
    const origRender = v.pdf.getPage.bind(v.pdf);
    v.pdf.getPage = async (n) => {
      const p = await origRender(n);
      if (!p.__wrapped) {
        p.__wrapped = true;
        const r = p.render.bind(p);
        p.render = (opts) => {
          const c = opts.canvasContext.canvas;
          const t = performance.now();
          mark(`p${n} raster 开始 ${c.width}×${c.height}`);
          const task = r(opts);
          task.promise.then(() => mark(`p${n} raster 完成 ${Math.round(performance.now() - t)}ms`),
            (e) => mark(`p${n} raster 失败 ${e?.name}`));
          return task;
        };
        const tc = p.getTextContent.bind(p);
        p.getTextContent = async (o) => { const t = performance.now(); const x = await tc(o); mark(`p${n} 文本内容 ${Math.round(performance.now() - t)}ms`); return x; };
      }
      return p;
    };
    window.__longs = [];
    try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__longs.push(Math.round(e.duration)); }).observe({ entryTypes: ['longtask'] }); } catch { /* */ }
  });

  /* 主线程被占满时 page.evaluate 也回不来，所以用调试器中断去抓栈：
     Debugger.pause 由调试线程处理，JS 正忙也能打断。 */
  const cdp = await page.createCDPSession();
  await cdp.send('Debugger.enable');
  const t0 = Date.now();
  await page.evaluate((s) => { setTimeout(() => window.__viewer.setScale(s, { keepCenter: true }), 0); }, SCALE);
  for (let k = 0; k < 8; k++) {
    await sleep(k === 0 ? 4000 : 3000);
    const paused = new Promise((r) => cdp.once('Debugger.paused', r));
    await cdp.send('Debugger.pause');
    const ev = await paused;
    console.log(`\n--- +${((Date.now() - t0) / 1000).toFixed(0)}s 中断，栈顶：`);
    if (!ev.callFrames.length) console.log('    (空闲，没在跑 JS)');
    for (const f of ev.callFrames.slice(0, 12)) {
      console.log(`    ${f.functionName || '(anon)'}  ${f.url.split('/').pop()}:${f.location.lineNumber + 1}`);
    }
    await cdp.send('Debugger.resume');
  }
  const report = await page.evaluate(() => ({
    longs: window.__longs.splice(0),
    steps: window.__steps.splice(0),
  }));
  for (const s of report.steps) console.log('    ', s);
  const total = report.longs.reduce((a, b) => a + b, 0);
  console.log(`\n长任务 ${report.longs.length} 个，合计 ${total}ms，最长 ${Math.max(0, ...report.longs)}ms`);
  console.log('    ', report.longs.join(','));
} finally {
  await browser.close();
  server.kill();
}
process.exit(0);

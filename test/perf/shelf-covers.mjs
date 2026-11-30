/**
 * Library cover loading cost, measured in an isolated library (never the user's books).
 * Counts PDF documents fetched by the page and main-thread long tasks while the shelf
 * loads, scrolls, re-renders (search typing) and relaunches.
 *
 *   node test/perf/shelf-covers.mjs            # current checkout
 *   SERVER_ROOT=<other checkout> node test/perf/shelf-covers.mjs   # compare another build
 *
 * Needs Edge or Chrome (CHROME=...). Starts its own server.js; no desktop.mjs required.
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import { ROOT, SANDBOX, assertIsolatedDataDir } from '../_env.mjs';

const SERVER_ROOT = path.resolve(process.env.SERVER_ROOT || ROOT);
const COUNT = Number(process.env.SHELF_PAPERS) || 48;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
fs.mkdirSync(SANDBOX, { recursive: true });
const scratch = fs.mkdtempSync(path.join(SANDBOX, 'shelf-covers-'));
const data = assertIsolatedDataDir(path.join(scratch, 'data'));
const papersDir = path.join(scratch, 'papers');
fs.mkdirSync(data); fs.mkdirSync(papersDir);
const sources = ['multipage-sample.pdf', 'cn-sample.pdf', 'image-sample.pdf'].map(name => path.join(ROOT, 'test/fixtures', name));
for (let i = 0; i < COUNT; i++) {
  const folder = ['', 'Alpha', 'Alpha/Sub', 'Beta'][i % 4];
  fs.mkdirSync(path.join(papersDir, folder), { recursive: true });
  fs.copyFileSync(sources[i % sources.length], path.join(papersDir, folder, `paper ${String(i).padStart(3, '0')}.pdf`));
}

const probe = http.createServer(); await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, [path.join(SERVER_ROOT, 'server.js')], { windowsHide: true, stdio: 'ignore',
  env: { ...process.env, PORT: String(port), PRT_DATA_DIR: data, PRT_PAPERS_DIR: papersDir, PRT_REQUIRE_TOKEN: '0', NO_OPEN: '1' } });
let browser;
try {
  let ready = false;
  for (let i = 0; i < 150 && !ready; i++) { try { ready = (await fetch(`${base}/api/health`)).ok; } catch {} if (!ready) await wait(100); }
  if (!ready) throw new Error('server did not start');
  browser = await puppeteer.launch({ executablePath: process.env.CHROME || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    headless: true, args: ['--no-sandbox'], defaultViewport: { width: 1440, height: 960, deviceScaleFactor: 1 } });
  const page = await browser.newPage();
  const pdfRequests = [];
  page.on('request', request => { if (request.url().includes('/api/pdf?')) pdfRequests.push(request.url()); });
  await page.evaluateOnNewDocument(() => {
    window.__longTasks = 0;
    try { new PerformanceObserver(list => { for (const e of list.getEntries()) window.__longTasks += e.duration; }).observe({ type: 'longtask', buffered: true }); } catch {}
  });
  const boot = async () => {
    await page.waitForFunction(() => window.__ctx && !document.documentElement.hasAttribute('data-startup'), { timeout: 30000 });
    if (await page.$('#agentWelcomeSkip')) await page.click('#agentWelcomeSkip').catch(() => {});
  };
  const coversShown = () => page.$$eval('.hi-preview img', nodes => nodes.filter(img => img.naturalWidth > 0).length);
  const visibleLoaded = () => page.waitForFunction(() => {
    const shelf = document.querySelector('.home-content').getBoundingClientRect();
    const visible = [...document.querySelectorAll('.hi-preview img')].filter(img => {
      const rect = img.parentElement.getBoundingClientRect();
      return rect.top < shelf.bottom && rect.bottom > shelf.top;
    });
    return visible.length > 0 && visible.every(img => img.naturalWidth > 0);
  }, { timeout: 60000, polling: 50 });
  const phase = async (label, work, { navigates = false } = {}) => {
    const before = pdfRequests.length;
    const longBefore = navigates ? 0 : await page.evaluate(() => window.__longTasks || 0).catch(() => 0);
    const started = Date.now();
    await work();
    const elapsed = Date.now() - started;
    const longTasks = await page.evaluate(() => window.__longTasks);
    const fetched = pdfRequests.slice(before);
    console.log(`${label.padEnd(34)} ${String(new Set(fetched).size).padStart(4)} PDFs opened (${String(fetched.length).padStart(4)} requests)  ${String(Math.round(longTasks - longBefore)).padStart(6)} ms long tasks  ${String(elapsed).padStart(6)} ms`);
  };
  console.log(`server: ${SERVER_ROOT}\npapers: ${COUNT}\n`);
  await phase('first launch, visible covers', async () => {
    await page.goto(base, { waitUntil: 'domcontentloaded' }); await boot(); await visibleLoaded();
  }, { navigates: true });
  await phase('scroll to the end', async () => {
    await page.$eval('.home-content', node => node.scrollTo({ top: node.scrollHeight, behavior: 'instant' }));
    await wait(300); await visibleLoaded();
  });
  await phase('scroll back to the top', async () => {
    await page.$eval('.home-content', node => node.scrollTo({ top: 0, behavior: 'instant' }));
    await wait(300); await visibleLoaded();
  });
  await phase('10 re-renders (search typing)', async () => {
    for (const text of ['p', 'pa', 'pap', 'pape', 'paper', 'pape', 'pap', 'pa', 'p', '']) {
      await page.$eval('#homeSearch', (node, value) => { node.value = value; node.dispatchEvent(new Event('input', { bubbles: true })); }, text);
      await wait(40);
    }
    await wait(300); await visibleLoaded();
  });
  await wait(1500);
  await phase('relaunch, visible covers', async () => {
    await page.reload({ waitUntil: 'domcontentloaded' }); await boot(); await visibleLoaded();
  }, { navigates: true });
  console.log(`\ncovers shown: ${await coversShown()}`);
} finally {
  await browser?.close().catch(() => {});
  server.kill();
  await wait(200);
  fs.rmSync(scratch, { recursive: true, force: true });
}

/** Mixed-size PDF: page shells must follow each page's real viewport while loading,
 *  so a rendered canvas can never spill over the next placeholder. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import { ROOT, SANDBOX, assertIsolatedDataDir } from './_env.mjs';
import { stageExe, spawnReader, stopChild } from './_exe.mjs';

const desktop = process.argv.includes('--desktop');
fs.mkdirSync(SANDBOX, { recursive: true });
const scratch = fs.mkdtempSync(path.join(SANDBOX, `reader-page-sizing-${desktop ? 'desktop' : 'node'}-`));
const data = assertIsolatedDataDir(path.join(scratch, 'data')), papers = path.join(scratch, 'papers');
fs.mkdirSync(data); fs.mkdirSync(papers);
// Deliberately mixed sizes: a page bigger than its neighbours used to paint outside
// its shell until the background size probe finished, visually covering the next page.
const sizes = [[400, 560], [900, 1200], [600, 800], [400, 560], [760, 1020], [520, 720], [640, 480], [400, 560]];
const objects = ['<< /Type /Catalog /Pages 2 0 R >>',
  `<< /Type /Pages /Count ${sizes.length} /Kids [${sizes.map((_, i) => `${3 + i * 2} 0 R`).join(' ')}] >>`];
for (const [index, [width, height]] of sizes.entries()) {
  objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 ${3 + sizes.length * 2} 0 R >> >> /Contents ${4 + index * 2} 0 R >>`);
  const content = `0 g BT /F1 22 Tf 36 ${height - 60} Td (Mixed size page ${index + 1}) Tj ET\n`;
  objects.push(`<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream`);
}
objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
const chunks = [Buffer.from('%PDF-1.4\n')], offsets = [0]; let length = chunks[0].length;
objects.forEach((object, i) => {
  offsets.push(length);
  const chunk = Buffer.from(`${i + 1} 0 obj\n${object}\nendobj\n`);
  chunks.push(chunk); length += chunk.length;
});
chunks.push(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`));
fs.writeFileSync(path.join(papers, 'Mixed.pdf'), Buffer.concat(chunks));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
let reader, browser;
try {
  const probe = http.createServer(); await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  const env = { PORT: String(port), PRT_DATA_DIR: data, PRT_PAPERS_DIR: papers, PRT_REQUIRE_TOKEN: '0', NO_OPEN: '1', PRT_DIAGNOSTICS: '1' };
  reader = desktop ? spawnReader(stageExe('reader-page-sizing').exe, { args: ['--port', String(port)], env })
    : spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: { ...process.env, ...env }, stdio: 'ignore', windowsHide: true });
  let ready = false;
  for (let i = 0; i < 100 && !ready; i++) { try { ready = (await fetch(`${base}/api/health`)).ok; } catch { /* starting */ } if (!ready) await pause(100); }
  assert.ok(ready, 'isolated reader starts');
  browser = await puppeteer.launch({ executablePath: process.env.CHROME || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    headless: 'shell', args: ['--no-sandbox', '--disable-gpu'], defaultViewport: { width: 1400, height: 950 } });
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  await page.goto(`${base}/?open=Mixed.pdf&topbar=static`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__viewer?.rendered.get(1)?.complete
    && document.getElementById('docLoading').classList.contains('hidden')
    && !document.documentElement.hasAttribute('data-startup'));
  await page.waitForFunction(() => window.__viewer?.numPages === 8);

  const geometry = () => page.evaluate(() => {
    const viewer = window.__viewer;
    const pages = viewer.pageEls.slice(1).map(node => {
      const r = node.getBoundingClientRect();
      return { page: Number(node.dataset.page), top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
    });
    const canvases = [...viewer.rendered].map(([pageNumber, entry]) => {
      const shell = viewer.pageEls[pageNumber].getBoundingClientRect(), canvas = entry.canvas.getBoundingClientRect();
      return { page: pageNumber, inside: canvas.top >= shell.top - 1 && canvas.bottom <= shell.bottom + 1
        && canvas.left >= shell.left - 1 && canvas.right <= shell.right + 1,
        shell: { width: shell.width, height: shell.height }, canvas: { width: canvas.width, height: canvas.height } };
    });
    const overlaps = pages.filter((box, index) => index > 0 && box.top < pages[index - 1].bottom - 1)
      .map(box => ({ page: box.page, previous: pages[box.page - 2]?.page, top: box.top, previousBottom: pages[box.page - 2]?.bottom }));
    return { pages, canvases, overlaps, baseSizes: viewer.baseSizes.slice(1), hasTwoUp: !!document.querySelector('#footTwoUp') };
  });

  const initial = await geometry();
  assert.equal(initial.hasTwoUp, false, 'continuous reading no longer offers a two-page button');
  assert.deepEqual(initial.canvases.filter(item => !item.inside), [], 'the first rendered page stays inside its shell');

  // Prefetch measures a page separately from rendering it. Reproduce the gap
  // where its size cache is current but its DOM shell still uses an estimate.
  const measuredBeforePaint = await page.evaluate(async () => {
    const viewer = window.__viewer;
    clearTimeout(viewer._sizeLoadTimer);
    viewer._cancelPrefetch();
    const schedule = viewer._schedulePrefetch;
    viewer._schedulePrefetch = () => {};
    try {
      await Promise.all([...viewer.renderTasks.values()]);
      const shell = viewer.pageEls[5], first = viewer.pageEls[1];
      viewer._teardownPage(5);
      shell.style.width = first.style.width;
      shell.style.height = first.style.height;
      delete viewer.baseSizes[5];
      viewer._sizeHints = null;
      await viewer._measurePageSize(5);
      await viewer._renderPage(5);
      const paper = shell.getBoundingClientRect();
      const canvas = viewer.rendered.get(5).canvas.getBoundingClientRect();
      return { inside: canvas.right <= paper.right + 1 && canvas.bottom <= paper.bottom + 1,
        measuredWidth: viewer.baseSizes[5].width,
        shell: { width: paper.width, height: paper.height },
        canvas: { width: canvas.width, height: canvas.height } };
    } finally { viewer._schedulePrefetch = schedule; }
  });
  assert.equal(measuredBeforePaint.measuredWidth, sizes[4][0], 'prefetch already knows the real page size');
  assert.equal(measuredBeforePaint.inside, true,
    `a measured page must update its shell before painting: ${JSON.stringify(measuredBeforePaint)}`);

  // Reproduce the slow-measurement window: a larger page still carries the first
  // page's shell size when rendering starts. The render path must measure and
  // relayout before painting, not let the canvas spill over the next page.
  await page.evaluate(() => {
    const viewer = window.__viewer, first = viewer.pageEls[1], second = viewer.pageEls[2];
    viewer._teardownPage(2);
    second.style.width = first.style.width;
    second.style.height = first.style.height;
    delete viewer.baseSizes[2];
    viewer._sizeHints = null;
  });
  await page.evaluate(() => {
    const viewer = window.__viewer;
    viewer.container.scrollTop = viewer.pageEls[2].offsetTop;
    viewer._renderVisible(true);
  });
  await page.waitForFunction(() => window.__viewer.rendered.get(2)?.complete);
  await pause(120);
  const corrected = await geometry();
  assert.deepEqual(corrected.canvases.filter(item => !item.inside), [], 'a stale placeholder is corrected before the page is painted');
  assert.deepEqual(corrected.overlaps, [], 'the corrected page does not bleed into the next placeholder');

  for (const target of [5, 7]) {
    await page.evaluate(async n => { await window.__viewer.goToPage(n); }, target);
    await page.waitForFunction(n => window.__viewer.rendered.get(n)?.complete, {}, target);
    await pause(120);
    const state = await geometry();
    assert.deepEqual(state.canvases.filter(item => !item.inside), [], `page ${target}: every canvas fits its shell`);
    assert.deepEqual(state.overlaps, [], `page ${target}: placeholder/paper boxes do not overlap`);
    const measured = state.baseSizes[target - 1];
    assert.ok(measured && Math.abs(measured.height - sizes[target - 1][1]) < 1, `page ${target} uses its real PDF height`);
  }
  assert.deepEqual(errors, []);
  await page.screenshot({ path: path.join(scratch, 'mixed-page-sizing.png') });
  console.log(`PASS mixed page shells follow real PDF viewports without overlap; ${scratch}`);
} finally { await browser?.close(); if (reader) await stopChild(reader); }

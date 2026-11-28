/** Real PDF.js + headless browser verification. Serves only public assets and
 * generated PDFs; never starts prt against the user's library or calls AI. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import puppeteer from 'puppeteer-core';

const root = path.resolve(import.meta.dirname, '../public');
function makePdf(width, height, text = false) {
  const stream = text ? 'BT /F1 24 Tf 50 100 Td (Integration text fixture) Tj ET'
    : `.8 .1 .1 rg ${width / 10} ${height / 10} ${width * .8} ${height * .8} re f`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>`,
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let output = '%PDF-1.4\n', offsets = [0];
  for (let i = 0; i < objects.length; i++) { offsets.push(Buffer.byteLength(output)); output += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`; }
  const xref = Buffer.byteLength(output);
  output += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  output += offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  output += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(output);
}
const fixtures = new Map([['/fixture-large.pdf', makePdf(100000, 200000)], ['/fixture-text.pdf', makePdf(600, 800, true)]]);
const server = http.createServer((req, res) => {
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname); }
  catch { res.writeHead(400).end(); return; }
  if (pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><html data-theme="dark"><title>Isolated PDF test</title><body></body></html>'); return; }
  if (fixtures.has(pathname)) { res.writeHead(200, { 'Content-Type': 'application/pdf' }).end(fixtures.get(pathname)); return; }
  const file = path.resolve(root, `.${pathname}`), relative = path.relative(root, file);
  if (relative.startsWith('..') || path.isAbsolute(relative) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404).end(); return;
  }
  const type = /\.m?js$/.test(file) ? 'text/javascript' : file.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': type }); fs.createReadStream(file).pipe(res);
});
let browser;
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const candidates = [process.env.CHROME, 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].filter(Boolean);
  const executablePath = candidates.find(file => fs.existsSync(file));
  if (!executablePath) throw new Error('Set CHROME to a headless Chromium browser executable');
  browser = await puppeteer.launch({ executablePath, headless: true, args: ['--disable-gpu'], defaultViewport: { width: 900, height: 700 } });
  const page = await browser.newPage(), external = [];
  await page.setRequestInterception(true);
  page.on('request', request => {
    if (request.url().startsWith(base + '/') || /^(data|blob):/.test(request.url())) request.continue();
    else { external.push(request.url()); request.abort(); }
  });
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  const result = await page.evaluate(async () => {
    const { createPdfPaperAccess } = await import('/js/pdfview.js');
    const { createIntegrationReader } = await import('/js/integration-read.js');
    const access = createPdfPaperAccess({ idleMs: 0, defaultTimeoutMs: 15000 });
    const request = { libraryId: 'lib_fixture', paperId: 'paper_fixture', documentRevision: 'rev_1' };
    const reader = createIntegrationReader({ access, authorizeRead: async r => ({ ...r, url: '/fixture-large.pdf' }) });
    try {
      const originalCreate = document.createElement.bind(document), allocated = [];
      document.createElement = function (tag, ...args) {
        const element = originalCreate(tag, ...args);
        if (tag.toLowerCase() === 'canvas') {
          const originalContext = element.getContext.bind(element);
          element.getContext = function (...args) { allocated.push([element.width, element.height]); return originalContext(...args); };
        }
        return element;
      };
      const raw = await reader.renderImage(request, 1, { maxDim: 1400 });
      document.createElement = originalCreate;
      const img = new Image(); img.src = `data:${raw.mimeType};base64,${raw.data}`; await img.decode();
      const canvas = document.createElement('canvas'); canvas.width = img.width; canvas.height = img.height;
      const ctx = canvas.getContext('2d'); ctx.drawImage(img, 0, 0);
      const corner = [...ctx.getImageData(0, 0, 1, 1).data], center = [...ctx.getImageData(Math.floor(img.width / 2), Math.floor(img.height / 2), 1, 1).data];
      let emptyCode;
      try { await reader.readText(request, 1); } catch (error) { emptyCode = error.code; }
      const text = await access.readPage('/fixture-text.pdf', 1);
      const thumbnail = await access.renderPageImage('/fixture-large.pdf', 1, { maxDim: 120 });
      let bytesCode;
      try { await access.renderPageImage('/fixture-large.pdf', 1, { maxBytes: 1 }); } catch (error) { bytesCode = error.code; }
      return { width: raw.width, height: raw.height, byteLength: raw.byteLength, source: raw.source, allocated,
        corner, center, emptyCode, text: text.text, thumbnail: [thumbnail.width, thumbnail.height], bytesCode };
    } finally { await access.clear(); }
  });
  assert.deepEqual([result.width, result.height], [700, 1400]);
  assert(result.allocated.length > 0 && result.allocated.every(([w, h]) => w <= 1400 && h <= 1400 && w * h <= 4000000));
  assert(result.corner.slice(0, 3).every(n => n > 245), 'original page stays white in dark theme');
  assert(result.center[0] > 180 && result.center[1] < 50 && result.center[2] < 50, 'original red figure is preserved');
  assert.equal(result.emptyCode, 'NO_TEXT_LAYER'); assert.match(result.text, /Integration text fixture/);
  // PDF.js floating-point viewports can floor 59.999999 to 59 pixels.
  assert(result.thumbnail[0] >= 59 && result.thumbnail[0] <= 60 && result.thumbnail[1] >= 119 && result.thumbnail[1] <= 120);
  assert.equal(result.bytesCode, 'IMAGE_LIMIT_EXCEEDED');
  assert.deepEqual(external, []); assert.equal(result.source.documentRevision, 'rev_1');
  console.log('PASS real PDF.js: huge-page canvas bounds, raw colors, text/no-text split, thumbnails, byte cap, local-only requests');
  console.log(JSON.stringify({ dimensions: [result.width, result.height], byteLength: result.byteLength, canvasAllocations: result.allocated.length }));
} finally {
  await browser?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
}

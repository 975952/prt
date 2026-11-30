import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const repo = path.resolve(import.meta.dirname, '..');
const binary = process.argv[2] && path.resolve(process.argv[2]);
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'prt-library-http-'));
const token = 'f'.repeat(64);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const pdf = '%PDF-1.7\nfixture-1';
const other = '%PDF-1.7\nfixture-2';

async function check(backend) {
  const home = path.join(root, backend);
  const data = path.join(home, 'data'), papers = path.join(home, 'papers'), settings = path.join(home, 'settings');
  await Promise.all([data, papers, settings].map(directory => fs.mkdir(directory, { recursive: true })));
  const reserve = net.createServer();
  await new Promise(resolve => reserve.listen(0, '127.0.0.1', resolve));
  const port = reserve.address().port;
  await new Promise(resolve => reserve.close(resolve));
  const base = 'http://127.0.0.1:' + port;
  const env = { ...process.env, PORT: String(port), NO_OPEN: '1', PRT_BACKGROUND: '1', PRT_DATA_DIR: data, PRT_PAPERS_DIR: papers,
    PRT_INTEGRATION_SETTINGS_DIR: settings, PRT_API_TOKEN: token, PRT_REQUIRE_TOKEN: '1' };
  let app;
  if (backend === 'desktop') {
    app = spawn(binary, ['--background', '--port', String(port)], { cwd: home, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  } else {
    const preload = path.join(home, 'public-pdf-fixture.cjs');
    const modulePath = JSON.stringify(path.join(repo, 'integration', 'pdf-download.js'));
    await fs.writeFile(preload, [
      'const service = require(' + modulePath + ');',
      'const actual = service.downloadPublicPdf;',
      'service.downloadPublicPdf = async (url, options) => url === "https://example.com/fixture.pdf"',
      '  ? { bytes: Buffer.from(' + JSON.stringify(pdf) + '), sourceHost: "example.com", finalUrl: url, disposition: "" }',
      '  : actual(url, options);',
    ].join('\n'));
    app = spawn(process.execPath, ['--require', preload, path.join(repo, 'server.js')],
      { cwd: home, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  }
  let logs = '';
  app.stdout.on('data', chunk => { logs += chunk; });
  app.stderr.on('data', chunk => { logs += chunk; });
  const halt = once(app, 'close');
  const raw = (route, init = {}) => fetch(base + route, { ...init, signal: AbortSignal.timeout(20000),
    headers: { Origin: base, 'X-PRT-Token': token, ...init.headers } });
  async function request(route, method = 'GET', body, status = 200) {
    const payload = body === undefined ? {} : typeof body === 'string'
      ? { body, headers: { 'Content-Type': 'application/pdf' } }
      : { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } };
    const response = await raw(route, { method, ...payload });
    const value = await response.json();
    assert.equal(response.status, status, JSON.stringify({ backend, route, value }));
    return value;
  }
  const call = (method, params = {}, status = 200) => request('/api/integration/call', 'POST', { method, params }, status);
  try {
    for (let attempt = 0; attempt < 120; attempt++) {
      try { if ((await raw('/api/health')).ok) break; } catch {}
      if (app.exitCode !== null || attempt === 119) throw new Error('Backend failed to start: ' + logs);
      await sleep(100);
    }
    await request('/api/folders?name=source', 'POST', {});
    await request('/api/folders?name=target', 'POST', {});
    const initial = await request('/api/upload?folder=source&name=same.pdf', 'POST', pdf);
    const different = await request('/api/upload?folder=source&name=same.pdf', 'POST', other);
    assert.notEqual(initial.paperId, different.paperId);
    assert.notEqual(initial.path, different.path);
    assert.equal(await fs.readFile(path.join(papers, initial.path), 'utf8'), pdf);
    assert.equal(await fs.readFile(path.join(papers, different.path), 'utf8'), other);
    const legacyProgress = { page: 3, scale: 1, ts: 15 };
    await request('/api/state', 'POST', { docs: { [initial.docId]: legacyProgress }, lastDoc: initial.docId });
    const legacyNote = { id: 'legacy-note', page: 1, rects: [], text: '', note: 'before migration', ts: 1 };
    const legacyRoute = '/api/notes?doc=' + encodeURIComponent(initial.docId);
    await request(legacyRoute, 'POST', { items: [legacyNote] });
    const preview = await call('preview_migration');
    let resolveHeld;
    const heldResponse = new Promise((resolve, reject) => {
      const held = http.request(base + legacyRoute, { method: 'POST', headers: {
        Origin: base, 'X-PRT-Token': token, 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked',
      } }, response => {
        const parts = [];
        response.on('data', part => parts.push(part));
        response.on('end', () => resolve({ status: response.statusCode, value: JSON.parse(Buffer.concat(parts)) }));
      });
      held.on('error', reject);
      held.write('{"items":');
      resolveHeld = () => held.end('[]}');
    });
    await sleep(100);
    await call('enable_migration', { digest: preview.digest });
    resolveHeld();
    const staleNoteWrite = await heldResponse;
    assert.equal(staleNoteWrite.status, 409);
    assert.equal(staleNoteWrite.value.error.code, 'ENTITY_WRITE_REQUIRED');
    assert.equal((await request(legacyRoute)).items[0].id, legacyNote.id);
    assert.equal(JSON.parse(await fs.readFile(path.join(data, 'notes-' + initial.docId + '.json'), 'utf8'))[0].id, legacyNote.id);
    const discoveredProgress = await request('/api/state');
    assert.equal(discoveredProgress.docs[initial.paperId].page, 3);
    assert.equal(discoveredProgress.lastDoc, initial.paperId);
    assert.equal((await request('/api/state?doc=' + initial.paperId, 'DELETE')).removed, true);
    const clearedProgress = await request('/api/state');
    assert.equal(clearedProgress.docs[initial.paperId], undefined);
    assert.equal(clearedProgress.docs[initial.docId], undefined);
    assert.equal(clearedProgress.lastDoc, null);
    await request('/api/state', 'POST', { ...discoveredProgress, _integrationProgressTombstones: {} });
    const replayedProgress = await request('/api/state');
    assert.equal(replayedProgress.docs[initial.paperId], undefined);
    assert.equal(replayedProgress.lastDoc, null);
    await sleep(5);
    await request('/api/state', 'POST', { docs: { [initial.paperId]: { page: 5, scale: 1, ts: Date.now() } }, lastDoc: initial.paperId });
    assert.equal((await request('/api/state')).docs[initial.paperId].page, 5);
    assert.equal(JSON.parse(await fs.readFile(path.join(data, 'state.json'), 'utf8')).docs[initial.docId].page, 3);
    const mutation = { paperId: initial.paperId, documentRevision: initial.documentRevision, operationId: 'http-note',
      noteId: 'http-note', item: { id: 'http-note', page: 1, rects: [], text: '', note: 'same owner', ts: 1 } };
    await call('prt_create_note', mutation);
    const moved = await request('/api/move', 'POST', { from: initial.path, to: 'target' });
    assert.equal(moved.to, 'target/same.pdf');
    await request('/api/folders', 'PATCH', { from: 'target', to: 'renamed' });
    const listing = await request('/api/papers');
    const current = listing.papers.find(entry => entry.paperId === initial.paperId);
    assert.equal(current.path, 'renamed/same.pdf');
    assert.equal(current.docId, initial.paperId);
    assert.equal((await call('prt_list_notes', { paperId: initial.paperId })).items.find(item => item.id === 'http-note').note, 'same owner');
    const range = await raw(current.url, { headers: { Range: 'bytes=0-4' } });
    assert.equal(range.status, 206);
    assert.equal(await range.text(), '%PDF-');
    // pdf.js 对大文件按块来几百个 Range 请求，后端现在复用同一份已校验字节（修前每块都
    // 重读 + 重算整份 SHA-256，94 MB 的书要 62 s 才打开）。耗时由 test/perf/exe-open-big.mjs 量；
    // 这里盯正确性：复用缓存后的分块必须拼回原文件，文件被换掉时不能再交旧字节。
    const whole = Buffer.from(await (await raw(current.url)).arrayBuffer());
    const chunks = [];
    const step = Math.max(1, Math.floor(whole.length / 12));
    for (let i = 0; i < 12; i++) {
      const start = i * step, end = i === 11 ? whole.length - 1 : start + step - 1;
      const slice = await raw(current.url, { headers: { Range: `bytes=${start}-${end}` } });
      assert.equal(slice.status, 206);
      chunks.push(Buffer.from(await slice.arrayBuffer()));
    }
    assert.deepEqual(Buffer.concat(chunks), whole, 'cached ranges must reassemble the exact file');
    // 文件被换掉时缓存不能继续交旧字节：改内容后同一个 revision 必须报 409。
    const pdfOnDisk = path.join(papers, 'renamed', 'same.pdf');
    const original = await fs.readFile(pdfOnDisk);
    await fs.writeFile(pdfOnDisk, Buffer.concat([original, Buffer.from('\n% changed\n')]));
    assert.equal((await raw(current.url, { headers: { Range: 'bytes=0-4' } })).status, 409);
    await fs.writeFile(pdfOnDisk, original);
    await request('/api/folders?path=renamed&mode=recursive', 'DELETE');
    assert(!((await request('/api/papers')).papers.some(entry => entry.paperId === initial.paperId)));
    const history = await call('list_operations');
    assert(history.operations.some(entry => entry.method === 'prt_apply_library_change' && entry.status === 'applied'));
    const restored = await call('prt_plan_library_change', { action: 'restore_folder', sourcePath: 'renamed' });
    const approval = { planId: restored.planId, digest: restored.digest };
    await call('approve_library_change', approval);
    await call('prt_apply_library_change', { ...approval, operationId: 'http-restore' });
    assert.equal((await call('prt_get_paper', { paperId: initial.paperId })).path, current.path);
    assert.equal((await raw('/api/pdf?path=.__prt_integration_trash%2Ffake.pdf')).status, 400);
    await request('/api/import-pdf?url=' + encodeURIComponent('http://127.0.0.1/fixture.pdf'), 'GET', undefined, 400);
    const privatePlan = await call('prt_plan_library_change', { action: 'import', destinationPath: 'private.pdf', sourceUrl: 'http://127.0.0.1/fixture.pdf' }, 403);
    assert.equal(privatePlan.error.code, 'IMPORT_ADDRESS_DENIED');
    if (backend === 'node') {
      const imported = await request('/api/import-pdf?url=' + encodeURIComponent('https://example.com/fixture.pdf'));
      assert.equal(await fs.readFile(path.join(papers, imported.path), 'utf8'), pdf);
      const plan = await call('prt_plan_library_change', { action: 'import', destinationPath: 'staged.pdf', sourceUrl: 'https://example.com/fixture.pdf' });
      await assert.rejects(fs.lstat(path.join(papers, 'staged.pdf')), { code: 'ENOENT' });
      const approval = { planId: plan.planId, digest: plan.digest };
      await call('approve_library_change', approval);
      assert.equal((await call('prt_apply_library_change', { ...approval, operationId: 'http-stage' })).paper.path, 'staged.pdf');
    }
    console.log('PASS ' + backend + ' HTTP upload, duplicate-byte-size isolation, stable move/rename, notes, range, folder recovery and import');
  } finally {
    if (app.exitCode === null) app.kill();
    await halt;
  }
}
try {
  await check('node');
  if (binary) await check('desktop');
} finally {
  await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
}

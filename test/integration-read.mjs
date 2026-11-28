/** Isolated worker contract: no model, UI, user PDF or filesystem access. */
import assert from 'node:assert/strict';
import { createPaperAccess } from '../public/js/paper-access.js';
import { createIntegrationReader } from '../public/js/integration-read.js';

const base = { libraryId: 'lib_test', paperId: 'paper_A', documentRevision: 'rev_1' };
const deferred = () => Promise.withResolvers();
const wait = () => new Promise(resolve => setTimeout(resolve, 0));
let checks = 0;
async function check(name, fn) { await fn(); checks++; console.log(`PASS ${name}`); }
function fixture(options = {}) {
  let revision = 'rev_1', allowed = true, authCalls = 0, calls = 0;
  const log = [];
  const access = createPaperAccess({ idleMs: 0, openDocument: async url => {
    log.push(url);
    return { numPages: 3, destroy() {}, async readPageText() { calls++; return options.read ? options.read(url) : url; },
      async renderPageImage(page) { calls++; return { page, numPages: 3, width: 2, height: 2, dataUrl: 'data:image/jpeg;base64,YWJj' }; } };
  } });
  const reader = createIntegrationReader({ access, maxConcurrent: options.maxConcurrent ?? 2, maxPending: options.maxPending ?? 16,
    async authorizeRead(request) {
      authCalls++;
      if (!allowed) throw Object.assign(new Error('revoked'), { code: 'PERMISSION_DENIED' });
      return { ...request, documentRevision: revision, url: '/paper/test.pdf' };
    } });
  return { reader, access, log, setRevision: value => revision = value, revoke: () => allowed = false,
    counts: () => ({ calls, authCalls }) };
}
await check('same physical URL gets a distinct resource/cache for each content revision', async () => {
  const f = fixture();
  const first = await f.reader.readText(base, 1);
  f.setRevision('rev_2');
  const second = await f.reader.readText({ ...base, documentRevision: 'rev_2' }, 1);
  assert.equal(f.log.length, 2); assert.notEqual(first.text, second.text);
  assert.equal(first.source.documentRevision, 'rev_1'); assert.equal(second.source.documentRevision, 'rev_2');
  await assert.rejects(f.reader.readText(base, 1), { code: 'DOCUMENT_CHANGED' });
  await f.access.clear();
});
await check('cached text still requires an active grant and does not leak after revocation', async () => {
  const f = fixture(); await f.reader.readText(base, 1); await f.reader.readText(base, 1);
  assert.equal(f.counts().calls, 1); assert.equal(f.counts().authCalls, 6);
  f.revoke(); await assert.rejects(f.reader.readText(base, 1), { code: 'PERMISSION_DENIED' });
  assert.equal(f.counts().calls, 1); await f.access.clear();
});
await check('content replacement during extraction rejects the late result', async () => {
  const gate = deferred(), f = fixture({ read: () => gate.promise });
  const task = f.reader.readText(base, 1);
  await wait(); f.setRevision('rev_2'); gate.resolve('old text');
  await assert.rejects(task, { code: 'DOCUMENT_CHANGED' });
  assert.deepEqual(f.reader.stats(), { active: 0, pending: 0 }); await f.access.clear();
});
await check('permission revocation during extraction also rejects the result', async () => {
  const gate = deferred(), f = fixture({ read: () => gate.promise });
  const task = f.reader.readText(base, 1);
  await wait(); f.revoke(); gate.resolve('private text');
  await assert.rejects(task, { code: 'PERMISSION_DENIED' }); await f.access.clear();
});
await check('empty text returns NO_TEXT_LAYER and images return raw data without another model', async () => {
  const f = fixture({ read: () => ' \n' });
  await assert.rejects(f.reader.readText(base, 1), { code: 'NO_TEXT_LAYER' });
  const image = await f.reader.renderImage(base, 2);
  assert.equal(image.kind, 'image'); assert.equal(image.data, 'YWJj'); assert.equal(image.byteLength, 3);
  assert.equal(image.mimeType, 'image/jpeg'); assert.equal(image.source.paperId, 'paper_A');
  assert.equal(image.extractionMethod, 'pdf-render'); await f.access.clear();
});
await check('queue and concurrency are bounded; cancelled queued work never opens a PDF', async () => {
  const gate = deferred(), f = fixture({ read: () => gate.promise, maxConcurrent: 1, maxPending: 1 });
  const active = f.reader.readText(base, 1); await wait();
  const ctl = new AbortController(), queued = f.reader.readText({ ...base, paperId: 'paper_B' }, 1, { signal: ctl.signal });
  const rejected = assert.rejects(queued, { name: 'AbortError' }); await wait();
  assert.deepEqual(f.reader.stats(), { active: 1, pending: 1 });
  await assert.rejects(f.reader.readText({ ...base, paperId: 'paper_C' }, 1), { code: 'RESOURCE_BUSY' });
  ctl.abort(); await rejected; assert.equal(f.log.length, 1);
  gate.resolve('text'); await active; assert.deepEqual(f.reader.stats(), { active: 0, pending: 0 }); await f.access.clear();
});
await check('queued authorization is checked again when the previous job finishes', async () => {
  const gate = deferred(), f = fixture({ read: () => gate.promise, maxConcurrent: 1 });
  const first = f.reader.readText(base, 1), failedFirst = assert.rejects(first, { code: 'PERMISSION_DENIED' });
  await wait(); const queued = f.reader.readText({ ...base, paperId: 'paper_B' }, 1);
  const failedQueued = assert.rejects(queued, { code: 'PERMISSION_DENIED' }); await wait();
  f.revoke(); gate.resolve('text'); await Promise.all([failedFirst, failedQueued]);
  assert.equal(f.log.length, 1); await f.access.clear();
});
await check('caller cannot select a URL, mismatched paper, noninteger page or external read handle', async () => {
  const f = fixture();
  assert.throws(() => f.reader.readText(base, '1'), { code: 'INVALID_ARGUMENT' });
  for (const suffix of ['\n', '\r', '\r\n', '\u2028', '\u2029']) {
    await assert.rejects(f.reader.readText({ ...base, documentRevision: base.documentRevision + suffix }, 1), { code: 'INVALID_ARGUMENT' });
  }
  await f.reader.readText({ ...base, url: 'http://attacker.invalid/' }, 1);
  assert(f.log[0].startsWith('/paper/test.pdf?'));
  for (const url of ['//attacker.invalid/x', '/\\attacker.invalid/x', 'https://attacker.invalid/', '/x#fragment']) {
    const reader = createIntegrationReader({ access: f.access, authorizeRead: async () => ({ ...base, url }) });
    await assert.rejects(reader.readText(base, 1), { code: 'INVALID_READ_HANDLE' });
  }
  const wrong = createIntegrationReader({ access: f.access, authorizeRead: async () => ({ ...base, paperId: 'other', url: '/test.pdf' }) });
  await assert.rejects(wrong.readText(base, 1), { code: 'PERMISSION_DENIED' }); await f.access.clear();
});
await check('a hung authorization check obeys cancellation and the total read deadline', async () => {
  let reads = 0;
  const reader = createIntegrationReader({ access: { readPage() { reads++; } }, authorizeRead: () => new Promise(() => {}) });
  const ctl = new AbortController(), pending = reader.readText(base, 1, { signal: ctl.signal });
  const rejected = assert.rejects(pending, { name: 'AbortError' }); await wait(); ctl.abort(); await rejected;
  await assert.rejects(reader.readText(base, 1, { timeoutMs: 10 }), { name: 'TimeoutError' });
  assert.equal(reads, 0); assert.deepEqual(reader.stats(), { active: 0, pending: 0 });
});
await check('a queued deadline removes the request without disturbing the active reader', async () => {
  const gate = deferred(), f = fixture({ read: () => gate.promise, maxConcurrent: 1 });
  const first = f.reader.readText(base, 1); await wait();
  await assert.rejects(f.reader.readText({ ...base, paperId: 'paper_B' }, 1, { timeoutMs: 10 }), { name: 'TimeoutError' });
  assert.deepEqual(f.reader.stats(), { active: 1, pending: 0 });
  gate.resolve('text'); await first; assert.equal(f.log.length, 1); await f.access.clear();
});
await check('an adapter ignoring cancellation keeps its resource slot until the actual work settles', async () => {
  const gate = deferred(); let started = 0;
  const reader = createIntegrationReader({ maxConcurrent: 1, maxPending: 0,
    access: { readPage() { started++; return gate.promise; } },
    authorizeRead: async request => ({ ...request, url: '/fixture.pdf' }) });
  await assert.rejects(reader.readText(base, 1, { timeoutMs: 10 }), { name: 'TimeoutError' });
  await wait(); assert.deepEqual(reader.stats(), { active: 1, pending: 0 });
  for (let i = 0; i < 3; i++) await assert.rejects(reader.readText(base, 1, { timeoutMs: 10 }), { code: 'RESOURCE_BUSY' });
  assert.equal(started, 1, 'timing out cannot accumulate unbounded workers');
  gate.resolve({ page: 1, numPages: 1, text: 'late result' }); await wait();
  assert.deepEqual(reader.stats(), { active: 0, pending: 0 });
});
console.log(`PASS integration reader: ${checks} checks`);

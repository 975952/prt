/** Bookshelf subfolder sections and the cover cache in front of pdf.js.
 *  Pure logic only — no server, no browser.
 *
 *    node test/shelf-sections.mjs
 */
import assert from 'node:assert/strict';
import { shelfSections, createSectionCollapse } from '../public/js/shelf-sections.js';
import { shelfThumbnailWidth, shelfThumbnailKey, createShelfThumbnails } from '../public/js/shelf-thumbnails.js';

let checks = 0;
const check = label => { checks++; console.log(`PASS ${label}`); };
const paper = (folder, name) => ({ folder, name, path: folder ? `${folder}/${name}` : name, mtime: 1, size: 2 });

/* ── sections inside a folder ── */
const scope = '计算机视觉';
const papers = [
  paper(scope, 'b.pdf'), paper(`${scope}/子目录`, 'c.pdf'), paper(scope, 'a.pdf'),
  paper(`${scope}/综述`, 'd.pdf'), paper(`${scope}/子目录/深层`, 'e.pdf'),
];
const grouped = shelfSections(papers, scope, { folderOrder: [`${scope}/综述`, `${scope}/子目录`] });
assert.deepEqual(grouped.direct.map(p => p.name), ['b.pdf', 'a.pdf']);
check('papers directly in the folder keep their order and come first');
assert.deepEqual(grouped.sections.map(s => s.path), [`${scope}/综述`, `${scope}/子目录`]);
check('library order decides the section order');
assert.deepEqual(grouped.sections.find(s => s.name === '子目录').papers.map(p => p.name), ['c.pdf', 'e.pdf']);
check('a section covers its own nested papers too');
const byName = shelfSections(papers, scope, { folderOrder: [], compareNames: (a, b) => a.localeCompare(b, 'zh') });
assert.deepEqual(byName.sections.map(s => s.name), ['子目录', '综述'].sort((a, b) => a.localeCompare(b, 'zh')));
check('sorted views order sections by name');
const root = shelfSections([paper('', 'r.pdf'), paper('Transformer', 't.pdf')], '', { folderOrder: ['Transformer'] });
assert.deepEqual([root.direct.length, root.sections.map(s => s.name)], [1, ['Transformer']]);
check('the library root groups top-level folders the same way');
assert.deepEqual(shelfSections(papers, '不存在'), { direct: papers, sections: [] });
check('papers outside the scope stay in the ungrouped list instead of vanishing');
// Search keeps whole sections: filtering happens before grouping, so only matching sections survive.
const matches = papers.filter(p => p.name === 'c.pdf');
assert.deepEqual(shelfSections(matches, scope).sections.map(s => s.name), ['子目录']);
assert.equal(shelfSections(matches, scope).direct.length, 0);
check('a filtered list only produces sections that have matches');

/* ── durable collapse state ── */
const store = new Map();
const storage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)) };
const collapse = createSectionCollapse(storage);
assert.equal(collapse.has(`${scope}/子目录`), false);
assert.equal(collapse.toggle(`${scope}/子目录`), true);
assert.equal(createSectionCollapse(storage).has(`${scope}/子目录`), true);
check('collapsing a section survives a restart');
collapse.set(`${scope}/子目录`, false);
assert.equal(createSectionCollapse(storage).has(`${scope}/子目录`), false);
check('expanding a section is persisted as well');
storage.setItem('reader.shelfSections.collapsed.v1', '{not json');
assert.equal(createSectionCollapse(storage).has(`${scope}/子目录`), false);
check('corrupt collapse state starts fully expanded');
const broken = createSectionCollapse({ getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } });
broken.set('x', true);
assert.equal(broken.has('x'), true);
check('disabled storage keeps the collapse state in memory');

/* ── cover width buckets ── */
assert.equal(shelfThumbnailWidth(210, 1), 384, 'small cards still get a readable cover');
assert.equal(shelfThumbnailWidth(400, 2), 896);
assert.equal(shelfThumbnailWidth(410, 2), 896, 'nearby widths reuse the same render');
assert.equal(shelfThumbnailWidth(1000, 4), 1792, 'the render stays inside the image budget');
assert.ok(shelfThumbnailWidth(300, 2) >= 600, 'a cover is never smaller than the physical pixels it fills');
check('cover widths follow real device pixels in 128px steps');
assert.equal(shelfThumbnailKey({ path: 'a/b.pdf', mtime: 7, size: 9 }), 'a/b.pdf:7:9');
assert.notEqual(shelfThumbnailKey({ path: 'a/b.pdf', mtime: 8, size: 9 }), shelfThumbnailKey({ path: 'a/b.pdf', mtime: 7, size: 9 }));
check('an edited PDF never reuses the old cover');

/* ── cover queue: cache first, bounded concurrency, cancellation ── */
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const settle = async () => { for (let i = 0; i < 10; i++) await tick(); };
function makeThumbnails({ store: disk = null, concurrency = 2 } = {}) {
  const renders = [];
  const covers = createShelfThumbnails({
    store: disk, concurrency, schedule: fn => setTimeout(fn, 0),
    createUrl: blob => `blob:${blob.id}`, revokeUrl: () => {},
    render: (url, { signal, width }) => new Promise((resolve, reject) => {
      const job = { url, width, resolve: numPages => resolve({ blob: { id: `${url}@${width}` }, numPages }), reject };
      signal.addEventListener('abort', () => { job.aborted = true; reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); });
      renders.push(job);
    }),
  });
  return { covers, renders };
}

{
  const { covers, renders } = makeThumbnails();
  const first = covers.request({ key: 'k1', url: '/a.pdf', width: 384 });
  await tick();
  assert.equal(renders.length, 1);
  renders[0].resolve(12);
  assert.deepEqual(await first, { url: 'blob:/a.pdf@384', width: 384, numPages: 12 });
  const again = await covers.request({ key: 'k1', url: '/a.pdf', width: 384 });
  assert.equal(again.url, 'blob:/a.pdf@384');
  assert.equal(renders.length, 1, 'a second card with the same key opens no PDF');
  assert.deepEqual([covers.stats.rendered, covers.stats.memoryHits], [1, 1]);
  check('a rendered cover is reused from memory without touching pdf.js');
  const sharper = covers.request({ key: 'k1', url: '/a.pdf', width: 896 });
  await tick();
  assert.equal(renders.length, 2, 'a sharper cover is rendered when the card grows');
  renders[1].resolve(12);
  assert.equal((await sharper).width, 896);
  assert.equal((await covers.request({ key: 'k1', url: '/a.pdf', width: 384 })).width, 896, 'the sharper cover answers smaller requests');
  check('cover requests upgrade with the card and never downgrade');
}
{
  const { covers, renders } = makeThumbnails({ concurrency: 2 });
  const jobs = ['a', 'b', 'c', 'd'].map(key => covers.request({ key, url: `/${key}.pdf`, width: 384 }));
  await tick();
  assert.equal(renders.length, 2, 'at most two PDFs are open at once');
  renders[0].resolve(3); renders[1].resolve(3);
  await Promise.all(jobs.slice(0, 2));
  await tick(); await tick();
  assert.equal(renders.length, 4);
  renders[2].resolve(3); renders[3].resolve(3);
  await Promise.all(jobs);
  check('the cover queue keeps at most two renders in flight');
}
{
  const { covers, renders } = makeThumbnails({ concurrency: 1 });
  let wantedB = true;
  const a = covers.request({ key: 'a', url: '/a.pdf', width: 384 });
  const b = covers.request({ key: 'b', url: '/b.pdf', width: 384, wanted: () => wantedB });
  await tick();
  assert.equal(renders.length, 1);
  wantedB = false;
  covers.cancelUnwanted();
  assert.equal(await b, null, 'a card scrolled out of view drops its queued cover');
  renders[0].resolve(5);
  await a;
  await tick(); await tick();
  assert.equal(renders.length, 1, 'the dropped cover never opens its PDF');
  assert.equal(covers.stats.skipped, 1);
  check('covers for cards that left the viewport are dropped before opening a PDF');
}
{
  const { covers, renders } = makeThumbnails({ concurrency: 1 });
  let wanted = true;
  const pending = covers.request({ key: 'a', url: '/a.pdf', width: 384, wanted: () => wanted });
  await tick();
  wanted = false;
  covers.cancelUnwanted();
  renders[0].resolve(4);
  assert.equal((await pending).numPages, 4, 'a render already in flight finishes instead of being thrown away');
  assert.equal(renders[0].aborted, undefined);
  const reuse = await covers.request({ key: 'a', url: '/a.pdf', width: 384 });
  assert.equal(reuse.numPages, 4);
  assert.equal(renders.length, 1, 'the finished cover is cached for the card that comes back');
  check('a cover render in flight is kept and cached, not restarted');
}
{
  const { covers, renders } = makeThumbnails({ concurrency: 1 });
  const pending = covers.request({ key: 'a', url: '/a.pdf', width: 384 });
  const queued = covers.request({ key: 'b', url: '/b.pdf', width: 384 });
  await tick();
  covers.cancelAll();
  assert.equal(await pending, null);
  assert.equal(await queued, null);
  assert.equal(renders[0].aborted, true, 'deleting a paper aborts its running cover render');
  check('cancelAll stops queued and running cover work');
}
{
  // Disk cache: a reload finds every cover without opening a single PDF.
  const rows = new Map();
  const disk = {
    get: async key => rows.get(key) || null,
    put: async (key, row) => { rows.set(key, row); },
  };
  const first = makeThumbnails({ store: disk });
  const warm = first.covers.request({ key: 'k', url: '/a.pdf', width: 384 });
  await settle();
  first.renders[0].resolve(8);
  await warm;
  await settle();
  assert.equal(rows.size, 1, 'a fresh cover is written to the persistent cache');
  const next = makeThumbnails({ store: disk });
  const record = await next.covers.request({ key: 'k', url: '/a.pdf', width: 384 });
  assert.deepEqual([record.width, record.numPages], [384, 8]);
  assert.equal(next.renders.length, 0, 'the cached cover opens no PDF after a restart');
  assert.deepEqual([next.covers.stats.diskHits, next.covers.stats.rendered], [1, 0]);
  check('the persistent cover cache removes all PDF work on relaunch');
  const partial = makeThumbnails({ store: disk });
  const upgraded = partial.covers.request({ key: 'k', url: '/a.pdf', width: 896 });
  await settle();
  assert.equal(partial.renders.length, 1, 'a sharper cover still renders');
  partial.renders[0].resolve(8);
  assert.equal((await upgraded).width, 896);
  check('a cached cover smaller than the card is shown first, then replaced');
}
{
  const { covers, renders } = makeThumbnails();
  const failing = covers.request({ key: 'k', url: '/bad.pdf', width: 384 });
  await tick();
  renders[0].reject(new Error('broken PDF'));
  await assert.rejects(failing, /broken PDF/);
  assert.equal(covers.stats.failed, 1);
  const retry = covers.request({ key: 'k', url: '/bad.pdf', width: 384 });
  await tick();
  assert.equal(renders.length, 2, 'a failed cover can be retried later');
  renders[1].resolve(2);
  assert.equal((await retry).numPages, 2);
  check('a broken PDF fails its own card only');
}
console.log(`\n${checks} checks passed`);

import assert from 'node:assert/strict';
import { captureVerreSource, createVerrePanel, validateVerrePanelUrl } from '../public/js/verre-panel.js';

const origin = 'http://127.0.0.1:3000';
const childOrigin = 'http://127.0.0.1:3001';
const url = childOrigin + '/#token=' + 'a'.repeat(64);
const id = '1c2dc520-10c8-4a80-9ed8-d48dd64aa2da';
assert.equal(validateVerrePanelUrl(url, origin), url);
for (const bad of [url.replace('3001', '3000'), url.replace('3001', '0'), url.replace('127.0.0.1', 'localhost'),
  url.replace('127.0.0.1', '127.0.0.1.example.org'), url.replace('/#', '/?p=1#'), url.replace('token=', 'invalid='), null]) {
  assert.equal(validateVerrePanelUrl(bad, origin), null);
}
const paper = { paperId: 'paper_' + 'a'.repeat(32), docId: 'example', name: 'Example.pdf', documentRevision: 'one' };
const selection = { docId: paper.docId, cleanText: 'A two-page passage', page: 1,
  rectsByPage: { 1: [{ x: .1, y: .8, w: .4, h: .01 }], 2: [{ x: .1, y: .1, w: .3, h: .01 }] } };
const source = captureVerreSource(paper, selection);
assert.deepEqual(source.rects, { 1: [[.1, .8, .4, .01]], 2: [[.1, .1, .3, .01]] });
assert.equal(source.label, 'Example.pdf · p. 1–2');
const split = captureVerreSource(paper, { ...selection, rectsByPage: { 1: selection.rectsByPage[1], 3: selection.rectsByPage[2] } });
assert.equal(split.label, 'Example.pdf · p. 1, 3');
assert.deepEqual(Object.keys(split.rects), ['1', '3']);
assert.deepEqual(captureVerreSource(paper, { ...selection, text: '', cleanText: 'x'.repeat(24001) }), { tooLong: true });
assert.equal(captureVerreSource(paper, { ...selection, docId: 'other' }), null);
assert.equal(captureVerreSource(paper, { ...selection, source: 'right' }), null);

function node() {
  const events = new Map(), attributes = new Map();
  return { hidden: true, addEventListener: (name, fn) => events.set(name, fn), fire: (name, e) => events.get(name)?.(e),
    setAttribute: (name, v) => attributes.set(name, v), focus() {}, replaceChildren(...v) { this.children = v; } };
}
const elements = new Map(), frames = [], outbound = [], follows = [];
const byId = key => { if (!elements.has(key)) elements.set(key, node()); return elements.get(key); };
const host = { ...node(), location: { origin }, setTimeout: (...args) => setTimeout(...args).unref(), clearTimeout };
const doc = { getElementById: byId, createElement(tag) {
  assert.equal(tag, 'iframe');
  const frame = { ...node(), contentWindow: { postMessage: (...args) => outbound.push(args) } };
  frames.push(frame); return frame;
} };
let start, saves = 0;
const panel = createVerrePanel({ doc, host, getSelection: () => source, follow: id => follows.push(id), request: (route, body) => {
  if (route === 'verre-panel') return new Promise(resolve => { start = resolve; });
  assert.equal(route, 'verre-source'); assert.deepEqual(body.source, source); saves++; return Promise.resolve({ id });
} });
async function show(address = url) { const result = panel.open(source); start({ url: address }); await result; }
const notify = (type, extra = {}, from = frames.at(-1), origin = childOrigin) =>
  host.fire('message', { origin, source: from.contentWindow, data: { type, ...extra } });
const receipt = () => notify('verre/prt-inserted', { id });
const ready = () => notify('verre/prt-draft-ready', { ready: true });
let opened = panel.open(source);
panel.close(); start({ url }); await opened;
assert.equal(frames.length, 0, 'closing during start preserves the reader');
await show(null);
assert.equal(frames.length, 0, 'unavailable service displays the recovery controls');
await show();
assert.equal(byId('mainRow').inert, true);
assert.equal(frames[0].src, url + '&prtOrigin=' + encodeURIComponent(origin));
await notify('verre/prt-loaded'); await notify('verre/prt-draft-ready', { ready: true }, frames[0], origin);
assert.equal(byId('verreInsertSelection').disabled, true, 'ignore unrelated origins');
await ready();
assert.equal(outbound.length, 0, 'opening the view never sends a passage');
await byId('verreInsertSelection').fire('click');
await byId('verreInsertSelection').fire('click');
assert.equal(saves, 1); assert.equal(outbound.length, 1);
assert.equal(outbound[0][0].text, selection.cleanText); assert.equal(outbound[0][1], childOrigin);
await receipt(); assert.equal(byId('verreInsertSelection').hidden, true);
await notify('verre/prt-citation', { id }); await notify('verre/prt-citation', { id: '../other' });
assert.deepEqual(follows, [id]);
panel.close(); assert.equal(byId('mainRow').inert, false);
await notify('verre/prt-citation', { id }); assert.deepEqual(follows, [id]);
await show(); assert.equal(frames.length, 1, 'a healthy session keeps its iframe and draft');
panel.close();
await show(url.replace('3001', '3002'));
assert.equal(frames.length, 2, 'reopening replaces a dead backend');
await notify('verre/prt-citation', { id }, frames[0]); assert.deepEqual(follows, [id]);
await notify('verre/prt-loaded', {}, frames[1], 'http://127.0.0.1:3002'); panel.close();
console.log('PASS Verre source capture, distinct origins, draft receipts, view isolation, stable frame and restart recovery');

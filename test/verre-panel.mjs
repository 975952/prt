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

function element(id) {
  const events = new Map(), css = new Set();
  return { id, hidden: true, children: [], dataset: {}, classList: {
    add: name => css.add(name), remove: name => css.delete(name), contains: name => css.has(name) },
    addEventListener: (name, fn) => events.set(name, fn), fire: (name, e) => events.get(name)?.(e),
    setAttribute() {}, focus() {}, replaceChildren(...v) { this.children = v; } };
}
globalThis.MutationObserver = class { observe() {} };
const elements = new Map(), frames = [], outbound = [], follows = [];
const byId = key => { if (!elements.has(key)) elements.set(key, element(key)); return elements.get(key); };
byId('mainRow').children = [byId('viewer'), byId('rightCols')];
const host = { ...element(), location: { origin }, setTimeout: (...args) => setTimeout(...args).unref(), clearTimeout };
const doc = { body: element('body'), getElementById: byId, createElement() {
  const frame = { ...element(), contentWindow: { postMessage: (...args) => outbound.push(args) } };
  frames.push(frame); return frame;
} };
const tick = () => new Promise(resolve => setImmediate(resolve));
const notify = (type, extra = {}, from = childOrigin) =>
  host.fire('message', { origin: from, source: frames[0].contentWindow, data: { type, ...extra } });
const panel = createVerrePanel({ doc, host, getSelection: () => source, getContext: async () => 'page one',
  showDock: () => { doc.body.classList.add('reading'); byId('rightSide').dataset.activePanel = 'chat'; },
  follow: id => follows.push(id), request: async (route, body) => {
    if (route === 'verre-panel') return { url };
    assert.deepEqual(body.source, source); return { id };
  } });
panel.open(source); await tick();
assert(byId('viewer').inert);
assert(frames[0].src.startsWith(url + '&prtOrigin=' + encodeURIComponent(origin) + '&prtLang='));
assert.equal(outbound.length, 0);
panel.close();
panel.deliver({ source, text: 'Explain', send: true });
await notify('verre/prt-loaded'); await notify('verre/prt-draft-ready', { ready: true }, origin);
assert(!outbound.some(([msg]) => msg.type === 'prt/input'));
await notify('verre/prt-draft-ready', { ready: true }); await tick();
const input = outbound.find(([msg]) => msg.type === 'prt/input');
assert.equal(input[0].passage.text, source.text); assert.equal(input[0].context, 'page one'); assert.equal(input[1], childOrigin);
await notify('verre/prt-receipt', { id: input[0].id });
await notify('verre/prt-citation', { id }); await notify('verre/prt-citation', { id: '../other' });
assert.deepEqual(follows, [id]);
panel.open(); panel.close(); assert.equal(frames.length, 1); assert.equal(byId('viewer').inert, false);
console.log('PASS Verre source anchors, trusted messages, direct turns and shared sidebar/workspace frame');

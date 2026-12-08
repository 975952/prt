import assert from 'node:assert/strict';
import { captureVerreSource, createVerrePanel, validateVerrePanelUrl } from '../public/js/verre-panel.js';
import { refersToPdfFigure, verrePageEvidence } from '../public/js/verre-reading.js';

const pageImage = 'data:image/png;base64,test';
const evidence = { page: 1, visibleDocument: true, reader: { getPageText: async () => 'Find the current.',
  capturePageImage: async () => ({ dataUrl: pageImage }) }, search: () => assert.fail('Unexpected full-document lookup') };
assert.equal((await verrePageEvidence({ ...evidence, question: '这道题怎么做？' })).image, pageImage, 'exercise with an uncaptioned vector drawing');
assert.equal((await verrePageEvidence({ ...evidence, hasUserImage: true, question: '这道题怎么做？' })).image, '', 'the attached crop supplies the figure');
assert.equal((await verrePageEvidence({ ...evidence, question: '请解释', selectedText: '如图所示的电路' })).image, pageImage,
  'an attached excerpt can request a diagram without putting its text in the user question');
assert.equal((await verrePageEvidence({ ...evidence, hasUserImage: true, namedDocument: true, question: '对照电路图' })).image, pageImage);
assert.equal((await verrePageEvidence({ ...evidence, question: '介绍 Python 3.11.5' })).image, '');
assert.equal(refersToPdfFigure('介绍 Python 3.11.5'), false);
assert.equal(refersToPdfFigure('3.4.14 怎么做'), true);
assert.equal(refersToPdfFigure('电路如图，求电流'), true);
assert.equal(refersToPdfFigure('什么是串联电路？'), false);
await assert.rejects(() => verrePageEvidence({ ...evidence, visibleDocument: false, namedDocument: true, question: '请讲图题 7.8.9',
  search: async () => ({ hits: [], complete: true }) }), /7\.8\.9/, 'a missing figure in another document cannot fall back to its first page');
await assert.rejects(() => verrePageEvidence({ ...evidence, question: '请讲图题 7.8.9',
  search: async () => ({ hits: [], complete: true }) }), /7\.8\.9/, 'an unrelated visible page cannot replace a missing numbered figure');
await assert.rejects(() => verrePageEvidence({ ...evidence, question: '这道题怎么做？',
  reader: { ...evidence.reader, capturePageImage: async () => null } }), /PDF/, 'a page render failure blocks the figure request');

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
const host = { ...element(), location: { origin }, setTimeout: (...args) => setTimeout(...args).unref(), clearTimeout,
  requestAnimationFrame: callback => setTimeout(callback, 0) };
const doc = { body: element('body'), getElementById: byId, createElement() {
  const frame = { ...element(), contentWindow: { postMessage: (...args) => outbound.push(args) } };
  frames.push(frame); return frame;
} };
const tick = () => new Promise(resolve => setImmediate(resolve));
const notify = (type, extra = {}, from = childOrigin) =>
  host.fire('message', { origin: from, source: frames[0].contentWindow, data: { type, ...extra } });
let receivedCapture, cancelledCaptures = 0;
const panel = createVerrePanel({ doc, host, getSelection: () => source, getContext: async () => 'page one',
  capture: done => { receivedCapture = done; },
  cancelCapture: () => { cancelledCaptures++; },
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
const availability = outbound.find(([msg]) => msg.type === 'prt/capture-state');
assert.deepEqual(availability[0], { type: 'prt/capture-state', available: true, active: false },
  'the composer receives capture availability only while the PDF panel is open');
await notify('verre/prt-capture', { id }, origin);
assert.equal(receivedCapture, undefined, 'a request from an unrelated origin is ignored');
await notify('verre/prt-capture', { id });
assert.equal(typeof receivedCapture, 'function', 'the visible composer capture request starts a region selection');
receivedCapture({ image: 'data:image/png;base64,YQ==', imageLabel: 'Example.pdf · Screenshot p.1' });
assert.deepEqual(outbound.at(-1)[0], { type: 'prt/capture-result', id,
  image: 'data:image/png;base64,YQ==', imageLabel: 'Example.pdf · Screenshot p.1' });
panel.captureState(true);
assert.deepEqual(outbound.at(-1)[0], { type: 'prt/capture-state', available: true, active: true });
await notify('verre/prt-capture-cancel');
assert.equal(cancelledCaptures, 1, 'the trusted composer can cancel an active region capture');
assert.deepEqual(outbound.at(-1)[0], { type: 'prt/capture-cancelled' });
panel.captureState(false);
assert.deepEqual(outbound.at(-1)[0], { type: 'prt/capture-state', available: true, active: false });
assert(!outbound.some(([msg]) => msg.type === 'prt/input'));
await notify('verre/prt-draft-ready', { ready: true }); await tick();
const input = outbound.find(([msg]) => msg.type === 'prt/input');
assert.equal(input[0].passage.text, source.text); assert.equal(input[0].context, 'page one'); assert.equal(input[1], childOrigin);
await notify('verre/prt-receipt', { id: input[0].id });
panel.deliver({ text: '', passage: { text: 'Original\nThe passage\n\nTranslation\nLa traducción', label: 'Translation comparison' } });
await tick();
const comparison = outbound.findLast(([msg]) => msg.type === 'prt/input');
assert.equal(comparison[0].text, '', 'translation context never becomes typed composer text');
assert.deepEqual(comparison[0].passage, { text: 'Original\nThe passage\n\nTranslation\nLa traducción', label: 'Translation comparison', id: undefined },
  'a translation comparison is attached as a removable passage');
await notify('verre/prt-receipt', { id: comparison[0].id });
await notify('verre/prt-citation', { id }); await notify('verre/prt-citation', { id: '../other' });
assert.deepEqual(follows, [id]);
panel.open(); panel.close(); assert.equal(frames.length, 1); assert.equal(byId('viewer').inert, false);
console.log('PASS Verre source anchors, trusted messages, direct turns and shared sidebar/workspace frame');

import assert from 'node:assert/strict';
import { createEntityNotes } from '../public/js/integration-client.js';
import { createIntegrationWindow } from '../public/js/integration-window.js';

const paper = { docId: 'paper_A', paperId: 'paper_A', documentRevision: 'rev_1', notesReady: true };
const item = { id: 'n1', page: 1, rects: [], text: 'source', note: 'original', ts: 1, revision: 1 };
let values = [structuredClone(item)], sequence = 0, failAfterCommit = false;
const receipts = new Map(), stored = new Map(), sent = [];
const storage = { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value) };
const call = async (method, params) => {
  if (method === 'prt_list_notes') return { items: structuredClone(values) };
  sent.push(structuredClone(params));
  if (receipts.has(params.operationId)) return receipts.get(params.operationId);
  const old = values.find(row => row.id === params.noteId);
  if (method !== 'prt_create_note' && params.expectedRevision !== old?.revision) throw Object.assign(new Error('conflict'), { code: 'REVISION_CONFLICT' });
  const entity = { item: params.item || old, revision: (old?.revision || 0) + 1, deleted: method === 'prt_delete_note' };
  values = values.filter(row => row.id !== params.noteId);
  if (!entity.deleted) values.push({ ...entity.item, revision: entity.revision });
  const receipt = { status: 'applied', operationId: params.operationId, entity };
  receipts.set(params.operationId, receipt);
  if (failAfterCommit) { failAfterCommit = false; throw new Error('reply lost'); }
  return receipt;
};
const notes = createEntityNotes({ call, storage, uuid: () => 'op' + ++sequence });
await notes.read(paper);
// An agent-added note absent from the old UI snapshot must not be deleted.
values.push({ ...item, id: 'external', note: 'agent note' });
const task = notes.prepare(paper, [{ ...item, note: 'human edit' }]);
failAfterCommit = true;
await assert.rejects(notes.save(task), /reply lost/);
assert.equal(notes.drafts().length, 1);
paper.paperId = 'paper_B'; paper.docId = 'paper_B';
await notes.save(task);
assert.equal(values.length, 2); assert.equal(receipts.size, 1);
assert.equal(sent[0].operationId, sent[1].operationId);
assert(sent.every(params => params.paperId === 'paper_A'));
assert.equal(notes.drafts().length, 0);
const original = { ...paper, docId: 'paper_A', paperId: 'paper_A' };
const snapshot = await notes.read(original), editing = structuredClone(snapshot.items.find(row => row.id === 'n1'));
values.find(row => row.id === 'n1').revision++;
values.find(row => row.id === 'n1').note = 'other window';
await notes.read(original);
const stale = notes.edit(original, { ...editing, note: 'saved draft' }, editing.revision);
await assert.rejects(notes.save(stale), error => error.code === 'REVISION_CONFLICT');
assert.equal(values.find(row => row.id === 'n1').note, 'other window');
assert.equal(notes.drafts()[0].operations[0].params.item.note, 'saved draft');
const reloaded = createEntityNotes({ call, storage, uuid: () => 'op' + ++sequence });
assert.equal(reloaded.drafts().length, 1);
assert.equal((await reloaded.read(original)).items.find(row => row.id === 'n1').note, 'saved draft');

let context = { tabId: 'tab1', paperId: 'paper_A', documentRevision: 'rev_1', pdfPage: 1 }, navigated = 0;
const acknowledgements = [];
const window = createIntegrationWindow({ windowId: 'window1', getContext: () => context,
  getPaper: async () => ({ paperId: 'paper_A', documentRevision: 'rev_1' }),
  openPaper: async () => { context = { ...context, paperId: 'paper_B' }; },
  navigate: async () => { navigated++; }, locateQuote: async () => true,
  call: async (route, value) => { if (route === 'window/ack') acknowledgements.push(value); return { authorized: true }; },
});
const current = window.context();
await window.execute({ ...current, commandId: 'command1', method: 'paper.open', expectedPaperId: 'paper_A', expectedDocumentRevision: 'rev_1', pdfPage: 3, deadlineAt: Date.now() + 1000 });
assert.equal(navigated, 0); assert.equal(acknowledgements[0].status, 'conflict');
await window.execute({ ...window.context(), commandId: 'command2', method: 'paper.navigate', deadlineAt: Date.now() - 1 });
assert.equal(navigated, 0); assert.equal(acknowledgements[1].status, 'conflict');
// Opening may await refresh/session save. A switch during that await must not
// allow the stale command to seize the reader after its earlier authorization.
let openedAfterSwitch = false;
const delayedWindow = createIntegrationWindow({ windowId: 'window2', getContext: () => context,
  getPaper: async () => ({ paperId: 'paper_A', documentRevision: 'rev_1' }),
  openPaper: async (_paper, { isCurrent }) => {
    await Promise.resolve(); context = { ...context, navigationEpoch: 100 };
    if (!isCurrent()) throw Object.assign(new Error('changed before open'), { code: 'CONTEXT_STALE' });
    openedAfterSwitch = true;
  }, navigate: async () => { navigated++; }, locateQuote: async () => true,
  call: async (route, value) => { if (route === 'window/ack') acknowledgements.push(value); return { authorized: true }; },
});
await delayedWindow.execute({ ...delayedWindow.context(), commandId: 'command3', paperId: 'paper_A', method: 'paper.open', deadlineAt: Date.now() + 1000 });
assert.equal(openedAfterSwitch, false); assert.equal(acknowledgements.at(-1).status, 'conflict');
console.log('PASS frozen note retries, commit replay, concurrent edits, recoverable drafts and window-switch/deadline guards');

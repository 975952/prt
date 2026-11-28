/** Authenticated local UI client. Model calls never receive this authority. */
export async function integrationRequest(route, value = {}, { signal } = {}) {
  const response = await fetch('/api/integration/' + route, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value), signal });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error?.message || `HTTP ${response.status}`), { code: data.error?.code, status: response.status });
  return data;
}
export const integrationCall = (method, params = {}, options) => integrationRequest('call', { method, params }, options);
export async function codexCall(method, params = {}, { signal } = {}) {
  const response = await fetch('/api/codex/call', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, params }), signal });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error?.message || `HTTP ${response.status}`), { code: data.error?.code, status: response.status });
  return data;
}

const copy = value => JSON.parse(JSON.stringify(value));
const cleanItem = item => Object.fromEntries(['id', 'page', 'rects', 'text', 'note', 'ts', 'source']
  .filter(key => item[key] !== undefined).map(key => [key, copy(item[key])]));
const keyOf = doc => `${doc.paperId || doc.docId}:${doc.documentRevision || 'legacy'}`;
const versioned = doc => doc.notesReady === true && !!doc.paperId;

/** Every retry retains the original document, entity version and operation ID. */
export function createEntityNotes({ call = integrationCall, legacyFetch = globalThis.fetch, storage = globalThis.localStorage,
  uuid = () => crypto.randomUUID(), changed = () => {} } = {}) {
  const baselines = new Map(), pending = new Map();
  const storageKey = 'prt.integration.note-drafts.v1';
  try {
    const saved = JSON.parse(storage?.getItem(storageKey) || '[]');
    if (Array.isArray(saved)) for (const task of saved.slice(0, 100)) {
      if (task?.id && task.doc && Array.isArray(task.operations) && task.operations.length <= 5000) pending.set(task.id, task);
    }
  } catch { /* Invalid local drafts cannot authorize a server write. */ }
  function persist() {
    const value = JSON.stringify([...pending.values()]);
    if (value.length <= 4 * 1024 * 1024) storage?.setItem(storageKey, value);
  }
  async function read(doc) {
    const frozen = copy(doc), key = keyOf(frozen);
    let snapshot;
    if (versioned(frozen)) snapshot = await call('prt_list_notes', { paperId: frozen.paperId, documentRevision: frozen.documentRevision });
    else {
      const response = await legacyFetch(`/api/notes?doc=${encodeURIComponent(frozen.docId)}`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      snapshot = await response.json();
    }
    baselines.set(key, copy(snapshot.items || []));
    const visible = new Map((snapshot.items || []).map(item => [item.id, copy(item)]));
    for (const task of pending.values()) if (keyOf(task.doc) === key) for (const operation of task.operations) {
      if (operation.done) continue;
      if (operation.params.item) visible.set(operation.params.noteId, { ...copy(operation.params.item), revision: operation.params.expectedRevision });
      // A failed delete remains visible until its durable receipt exists.
    }
    return { ...snapshot, items: [...visible.values()] };
  }
  function taskFor(doc, operations, legacyItems) {
    const task = { id: uuid(), doc: copy(doc), operations, ...(legacyItems ? { legacyItems: copy(legacyItems) } : {}) };
    pending.set(task.id, task); persist(); return task;
  }
  function operation(doc, action, item, expectedRevision) {
    return { method: `prt_${action}_note`, params: { paperId: doc.paperId, documentRevision: doc.documentRevision,
      operationId: uuid(), noteId: item.id, ...(action === 'create' ? {} : { expectedRevision }),
      ...(action === 'delete' ? {} : { item: cleanItem(item) }) }, done: false };
  }
  function prepare(doc, items) {
    if (!doc) throw new Error('No note document');
    if (!versioned(doc)) return taskFor(doc, [], items);
    const previous = baselines.get(keyOf(doc));
    if (!previous) throw Object.assign(new Error('Reload notes before editing'), { code: 'NOTES_NOT_LOADED' });
    const before = new Map(previous.map(item => [item.id, item]));
    const after = new Map(items.map(item => [item.id, item]));
    const operations = [];
    for (const item of items) {
      const old = before.get(item.id);
      if (!old) operations.push(operation(doc, 'create', item));
      else if (JSON.stringify(cleanItem(old)) !== JSON.stringify(cleanItem(item))) operations.push(operation(doc, 'update', item, old.revision));
    }
    for (const old of previous) if (!after.has(old.id)) operations.push(operation(doc, 'delete', old, old.revision));
    return taskFor(doc, operations);
  }
  function edit(doc, item, expectedRevision) {
    if (!versioned(doc)) {
      const previous = baselines.get(keyOf(doc));
      if (!previous) throw new Error('Reload notes before editing');
      return prepare(doc, [...previous.filter(row => row.id !== item.id), item]);
    }
    return taskFor(doc, [operation(doc, expectedRevision ? 'update' : 'create', item, expectedRevision)]);
  }
  function remove(doc, item) {
    if (!versioned(doc)) {
      const previous = baselines.get(keyOf(doc));
      if (!previous) throw new Error('Reload notes before editing');
      return prepare(doc, previous.filter(row => row.id !== item.id));
    }
    return taskFor(doc, [operation(doc, 'delete', item, item.revision)]);
  }
  async function save(task) {
    if (task.saving) return task.saving;
    const work = (async () => {
      if (task.legacyItems) {
        const response = await legacyFetch(`/api/notes?doc=${encodeURIComponent(task.doc.docId)}`, { method: 'POST',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items: task.legacyItems }) });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        baselines.set(keyOf(task.doc), copy(task.legacyItems));
      } else for (const operation of task.operations) {
        if (operation.done) continue;
        const receipt = await call(operation.method, operation.params);
        if (receipt.status !== 'applied' || receipt.operationId !== operation.params.operationId) throw new Error('Missing durable note receipt');
        operation.done = true; operation.receipt = receipt;
        const rows = (baselines.get(keyOf(task.doc)) || []).filter(item => item.id !== receipt.entity.item.id);
        if (!receipt.entity.deleted) rows.push({ ...receipt.entity.item, revision: receipt.entity.revision });
        baselines.set(keyOf(task.doc), rows);
        persist();
      }
      pending.delete(task.id); persist();
      changed(task.doc, task.operations.map(operation => operation.receipt).filter(Boolean));
      return task;
    })();
    // Do not serialize promises into a recoverable draft.
    Object.defineProperty(task, 'saving', { value: work, configurable: true, writable: true, enumerable: false });
    try { return await work; } finally { task.saving = null; }
  }
  return { read, prepare, edit, remove, save, drafts: () => [...pending.values()], discard(task) { pending.delete(task.id); persist(); } };
}

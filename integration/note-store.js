'use strict';

/**
 * Experimental entity note store. Not connected to the application's legacy API.
 * The caller owns the library's single-writer lock and supplies a trusted scope;
 * neither scope nor storageRoot may come from an MCP tool's arguments.
 *
 * One atomic snapshot contains entities, tombstones AND operation receipts.
 * Idempotency is scoped to (paperId, scopeId, operationId), not the whole library.
 * Receipts are never automatically pruned; bounded capacity fails closed. A future
 * coordinator must reserve cross-paper operation IDs before exposing this store.
 * Writing requires both notes:read and notes:write because mutation/replay
 * receipts include the entity's content; write-only grants are rejected.
 * Scope expiry is checked again immediately before commit and before returning
 * data, but grant revocation needs the future authoritative grant coordinator.
 * The queue is process-local: it is not the cross-process library lock (A27).
 * No lock files are created. Crash-left temporary files are never replayed or
 * automatically removed on restart; the validated final snapshot is authoritative.
 * File fsync + same-directory replace is process-crash safe in the Windows tests;
 * this does not establish durability across power loss or filesystem failure.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const LIMITS = Object.freeze({ items: 5000, operations: 10000, bytes: 32 * 1024 * 1024, text: 65536, rects: 4096 });
const queues = new Map();
// JavaScript `$` also matches before a final line terminator. Use an absolute
// end assertion so identifiers serialized here remain valid in the Rust store.
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}(?![\s\S])/;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}(?![\s\S])/;
const HASH = /^[a-f0-9]{64}(?![\s\S])/;
const ITEM_KEYS = ['id', 'page', 'rects', 'text', 'note', 'ts', 'source'];

class NoteStoreError extends Error {
  constructor(code, message) { super(message || code); this.name = 'NoteStoreError'; this.code = code; }
}
function fail(code, message) { throw new NoteStoreError(code, message); }
function object(value) { return !!value && typeof value === 'object' && !Array.isArray(value) && [null, Object.prototype].includes(Object.getPrototypeOf(value)); }
function keys(value, allowed) {
  if (!object(value) || Object.keys(value).some(k => !allowed.includes(k))) fail('INVALID_ARGUMENT', 'Unexpected object fields.');
}
function id(value) { if (typeof value !== 'string' || !ID.test(value)) fail('INVALID_ARGUMENT', 'Invalid identifier.'); return value; }
function version(value) { if (typeof value !== 'string' || !VERSION.test(value)) fail('INVALID_ARGUMENT', 'Invalid document revision.'); return value; }
function integer(value, max = Number.MAX_SAFE_INTEGER) { return Number.isSafeInteger(value) && value >= 0 && value <= max; }
function clone(value) { return JSON.parse(JSON.stringify(value)); }
function canonical(value) {
  // Binary IEEE-754 tokens avoid JS/Rust decimal-format differences (e.g. 1e-6).
  if (typeof value === 'number') { const bits = Buffer.alloc(8); bits.writeDoubleBE(value === 0 ? 0 : value); return 'n' + bits.toString('hex'); }
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (object(value)) return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  return JSON.stringify(value);
}
function digest(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function receiptKey(scopeId, operationId) { return digest(scopeId + '\0' + operationId); }

function item(value) {
  keys(value, ITEM_KEYS);
  id(value.id);
  if (!integer(value.page, 1000000) || !integer(value.ts)) fail('INVALID_ARGUMENT', 'Invalid note page or time.');
  for (const key of ['text', 'note']) if (typeof value[key] !== 'string' || Buffer.byteLength(value[key], 'utf8') > LIMITS.text
    || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value[key])) fail('INVALID_ARGUMENT', 'Invalid note text.');
  if (value.source !== undefined && value.source !== 'answer') fail('INVALID_ARGUMENT', 'Unsupported note source.');
  if (!Array.isArray(value.rects) || value.rects.length > LIMITS.rects) fail('INVALID_ARGUMENT', 'Invalid note rectangles.');
  for (const rect of value.rects) {
    keys(rect, ['x', 'y', 'w', 'h']);
    if (!['x', 'y', 'w', 'h'].every(k => typeof rect[k] === 'number' && Number.isFinite(rect[k]) && rect[k] >= 0 && rect[k] <= 1)
      || rect.x + rect.w > 1.000001 || rect.y + rect.h > 1.000001) fail('INVALID_ARGUMENT', 'Rectangles must be normalized page coordinates.');
  }
  return clone(value);
}
function authorize(scope, paperId, capability, now) {
  keys(scope, ['scopeId', 'paperIds', 'capabilities', 'expiresAt']);
  id(scope.scopeId);
  if (!Array.isArray(scope.paperIds) || !scope.paperIds.every(p => typeof p === 'string' && ID.test(p))
    || !Array.isArray(scope.capabilities) || !scope.capabilities.every(c => ['notes:read', 'notes:write'].includes(c))
    || !integer(scope.expiresAt)) fail('PERMISSION_DENIED', 'A trusted scope is required.');
  if (scope.expiresAt <= now || !scope.paperIds.includes(paperId) || !scope.capabilities.includes(capability)
    || (capability === 'notes:write' && !scope.capabilities.includes('notes:read'))) fail('PERMISSION_DENIED', 'Scope expired or does not permit this operation. Writing requires read permission for entity receipts.');
}
function request(value) {
  keys(value, ['operationId', 'documentRevision', 'action', 'noteId', 'expectedRevision', 'item', 'targetOperationId']);
  id(value.operationId); version(value.documentRevision); id(value.noteId);
  if (!['create', 'update', 'delete', 'undo'].includes(value.action)) fail('INVALID_ARGUMENT', 'Unknown note action.');
  if (value.action === 'create') {
    if (value.expectedRevision !== undefined || value.targetOperationId !== undefined || item(value.item).id !== value.noteId) fail('INVALID_ARGUMENT', 'Invalid create request.');
  } else {
    if (!integer(value.expectedRevision) || value.expectedRevision < 1) fail('INVALID_ARGUMENT', 'Expected entity revision is required.');
    if (value.action === 'update') {
      if (value.targetOperationId !== undefined || item(value.item).id !== value.noteId) fail('INVALID_ARGUMENT', 'Invalid update request.');
    } else if (value.item !== undefined) fail('INVALID_ARGUMENT', 'This action does not accept note data.');
    if (value.action === 'undo') id(value.targetOperationId);
    else if (value.targetOperationId !== undefined) fail('INVALID_ARGUMENT', 'Unexpected undo target.');
  }
  return clone(value);
}
function publicSnapshot(snapshot) {
  return { paperId: snapshot.paperId, documentRevision: snapshot.documentRevision, revision: snapshot.revision,
    items: Object.keys(snapshot.entities).sort().filter(k => !snapshot.entities[k].deleted).map(k => ({ ...snapshot.entities[k].item, revision: snapshot.entities[k].revision })) };
}
function validateSnapshot(value, paperId) {
  try {
    keys(value, ['format', 'paperId', 'documentRevision', 'revision', 'entities', 'operations']);
    if (value.format !== 1 || value.paperId !== paperId || !integer(value.revision) || !object(value.entities) || !object(value.operations)) throw new Error();
    version(value.documentRevision);
    if (Object.keys(value.entities).length > LIMITS.items || Object.keys(value.operations).length > LIMITS.operations || Object.keys(value.operations).length !== value.revision) throw new Error();
    for (const [key, entity] of Object.entries(value.entities)) {
      keys(entity, ['item', 'revision', 'deleted']);
      if (item(entity.item).id !== key || !integer(entity.revision) || entity.revision < 1 || typeof entity.deleted !== 'boolean') throw new Error();
    }
    for (const [key, receipt] of Object.entries(value.operations)) {
      keys(receipt, ['scopeId', 'operationId', 'fingerprint', 'result', 'before']);
      id(receipt.scopeId); id(receipt.operationId);
      if (key !== receiptKey(receipt.scopeId, receipt.operationId) || typeof receipt.fingerprint !== 'string' || !HASH.test(receipt.fingerprint)) throw new Error();
      const result = receipt.result;
      keys(result, ['status', 'operationId', 'paperId', 'documentRevision', 'storeRevision', 'entity']);
      if (result.status !== 'applied' || result.operationId !== receipt.operationId || result.paperId !== paperId || result.documentRevision !== value.documentRevision
        || !integer(result.storeRevision) || result.storeRevision < 1 || result.storeRevision > value.revision) throw new Error();
      for (const entity of [result.entity, receipt.before].filter(e => e !== null)) {
        keys(entity, ['item', 'revision', 'deleted']);
        item(entity.item);
        if (!integer(entity.revision) || entity.revision < 1 || typeof entity.deleted !== 'boolean') throw new Error();
      }
      if (!result.entity || !Object.hasOwn(value.entities, result.entity.item.id) || result.entity.revision > value.entities[result.entity.item.id].revision
        || (receipt.before && (receipt.before.item.id !== result.entity.item.id || receipt.before.revision + 1 !== result.entity.revision))) throw new Error();
    }
  } catch { fail('STORE_CORRUPT', 'The note snapshot is invalid; recovery is required.'); }
  return value;
}
async function rejectLinks(target) {
  let current = target;
  while (true) {
    try { if ((await fs.lstat(current)).isSymbolicLink()) fail('UNSAFE_PATH', 'Links are not allowed in the note store path.'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

class NoteStore {
  constructor(storageRoot, options = {}) {
    if (typeof storageRoot !== 'string' || !path.isAbsolute(storageRoot)) fail('INVALID_ARGUMENT', 'Use an absolute trusted storage root.');
    this.root = path.resolve(storageRoot);
    // Fault injection and clock are dependencies for isolated verification only.
    this.now = options.now || Date.now;
    this.fault = options.fault || (async () => {});
  }
  async queued(paperId, action, create = false) {
    id(paperId);
    const file = path.join(this.root, `notes-${paperId}.json`);
    const key = process.platform === 'win32' ? file.toLowerCase() : file;
    const task = (queues.get(key) || Promise.resolve()).catch(() => {}).then(async () => {
      await rejectLinks(this.root);
      if (create) await fs.mkdir(this.root, { recursive: true });
      await rejectLinks(file);
      return action(file);
    });
    queues.set(key, task);
    try { return await task; }
    catch (error) { if (error instanceof NoteStoreError) throw error; fail('STORE_IO_ERROR', 'The note snapshot could not be read or committed.'); }
    finally { if (queues.get(key) === task) queues.delete(key); }
  }
  async load(file, paperId) {
    let handle;
    try {
      handle = await fs.open(file, 'r');
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > LIMITS.bytes) fail('STORE_CORRUPT', 'Invalid note snapshot size or type.');
      const raw = await handle.readFile('utf8');
      if (Buffer.byteLength(raw, 'utf8') > LIMITS.bytes) fail('STORE_CORRUPT');
      let value;
      try { value = JSON.parse(raw); } catch { fail('STORE_CORRUPT', 'The note snapshot could not be parsed.'); }
      return validateSnapshot(value, paperId);
    } catch (error) {
      if (error.code === 'ENOENT') fail('NOT_INITIALIZED', 'This paper has no explicitly initialized note snapshot.');
      throw error;
    } finally { if (handle) await handle.close(); }
  }
  async commit(file, snapshot, scope) {
    const bytes = Buffer.from(JSON.stringify(snapshot), 'utf8');
    if (bytes.length > LIMITS.bytes) fail('STORE_CAPACITY', 'Note snapshot capacity reached; no receipts were removed.');
    const tmp = file + '.' + crypto.randomUUID() + '.tmp';
    let handle;
    let committed = false;
    try {
      handle = await fs.open(tmp, 'wx', 0o600);
      await handle.writeFile(bytes);
      await handle.sync();
      await handle.close(); handle = null;
      await this.fault('afterTempSync');
      authorize(scope, snapshot.paperId, 'notes:write', this.now());
      await rejectLinks(file);
      await fs.rename(tmp, file); // Never delete the previous snapshot first.
      committed = true;
      await this.fault('afterCommit');
    } catch (error) {
      if (committed) fail('RESULT_UNKNOWN', 'Commit completed but its reply was lost; query the original operation ID.');
      throw error;
    } finally {
      if (handle) await handle.close().catch(() => {});
      if (!committed) await fs.rm(tmp, { force: true }).catch(() => {});
    }
  }
  authorizeCommittedResult(scope, paperId) {
    try { authorize(scope, paperId, 'notes:write', this.now()); }
    catch { fail('COMMITTED_PERMISSION_DENIED', 'The commit was saved, but its data cannot be returned after scope expiry. Reauthorize and query the original operation or initialized snapshot.'); }
  }
  async initialize(input, scope) {
    keys(input, ['paperId', 'documentRevision', 'legacyItems']);
    const paperId = id(input.paperId), documentRevision = version(input.documentRevision);
    const legacy = input.legacyItems === undefined ? [] : input.legacyItems;
    if (!Array.isArray(legacy) || legacy.length > LIMITS.items) fail('INVALID_ARGUMENT', 'Invalid legacy note collection.');
    const entities = Object.create(null);
    for (const original of legacy) {
      // Explicit import accepts only the existing known note fields. No source file is changed.
      const validated = item(original);
      if (Object.hasOwn(entities, validated.id)) fail('INVALID_ARGUMENT', 'Duplicate legacy note ID.');
      entities[validated.id] = { item: validated, revision: 1, deleted: false };
    }
    authorize(scope, paperId, 'notes:write', this.now());
    const frozenScope = clone(scope);
    return this.queued(paperId, async file => {
      authorize(frozenScope, paperId, 'notes:write', this.now());
      try { await fs.lstat(file); fail('ALREADY_INITIALIZED', 'Initialization never overwrites a snapshot.'); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      const snapshot = { format: 1, paperId, documentRevision, revision: 0, entities, operations: {} };
      await this.commit(file, snapshot, frozenScope);
      this.authorizeCommittedResult(frozenScope, paperId);
      return publicSnapshot(snapshot);
    }, true);
  }
  async read(paperId, scope) {
    authorize(scope, id(paperId), 'notes:read', this.now());
    const frozenScope = clone(scope);
    return this.queued(paperId, async file => {
      const snapshot = await this.load(file, paperId);
      authorize(frozenScope, paperId, 'notes:read', this.now());
      return publicSnapshot(snapshot);
    });
  }
  async getOperation(paperId, operationId, scope) {
    id(operationId);
    authorize(scope, id(paperId), 'notes:read', this.now());
    const frozenScope = clone(scope);
    return this.queued(paperId, async file => {
      const snapshot = await this.load(file, paperId);
      authorize(frozenScope, paperId, 'notes:read', this.now());
      const receipt = snapshot.operations[receiptKey(frozenScope.scopeId, operationId)];
      if (!receipt) fail('OPERATION_NOT_FOUND', 'No receipt exists for this paper and trusted scope.');
      return clone(receipt.result);
    });
  }
  async apply(paperId, input, scope, targetScopeId) {
    const req = request(input);
    authorize(scope, id(paperId), 'notes:write', this.now());
    const undoScopeId = id(targetScopeId ?? scope.scopeId);
    const frozenScope = clone(scope);
    return this.queued(paperId, async file => {
      authorize(frozenScope, paperId, 'notes:write', this.now());
      const snapshot = await this.load(file, paperId);
      const fingerprint = digest(canonical(req));
      const key = receiptKey(frozenScope.scopeId, req.operationId);
      const receipt = snapshot.operations[key];
      if (receipt) {
        authorize(frozenScope, paperId, 'notes:write', this.now());
        if (receipt.fingerprint !== fingerprint) fail('OPERATION_MISMATCH', 'This operation ID was already used with different arguments.');
        return clone(receipt.result);
      }
      if (snapshot.documentRevision !== req.documentRevision) fail('DOCUMENT_CHANGED', 'The PDF content revision has changed.');
      if (Object.keys(snapshot.operations).length >= LIMITS.operations || snapshot.revision === Number.MAX_SAFE_INTEGER) fail('STORE_CAPACITY', 'Receipt capacity reached; existing IDs remain reserved.');
      const before = Object.hasOwn(snapshot.entities, req.noteId) ? snapshot.entities[req.noteId] : null;
      let after;
      if (req.action === 'create') {
        if (before) fail('ENTITY_EXISTS', 'This note ID already exists or has a deletion tombstone.');
        if (Object.keys(snapshot.entities).length >= LIMITS.items) fail('STORE_CAPACITY', 'Entity capacity reached; tombstones were not deleted.');
        after = { item: req.item, revision: 1, deleted: false };
      } else {
        if (!before) fail('ENTITY_NOT_FOUND', 'The requested note does not exist.');
        if (before.revision !== req.expectedRevision) fail('REVISION_CONFLICT', 'The note was changed after it was read.');
        if (before.revision === Number.MAX_SAFE_INTEGER) fail('STORE_CAPACITY');
        if (req.action === 'undo') {
          const original = snapshot.operations[receiptKey(undoScopeId, req.targetOperationId)];
          if (!original) fail('OPERATION_NOT_FOUND', 'The original receipt is not available in this scope.');
          if (original.result.entity.item.id !== req.noteId || canonical(original.result.entity) !== canonical(before)) fail('REVISION_CONFLICT', 'Undo would replace a later change.');
          after = original.before ? { ...clone(original.before), revision: before.revision + 1 }
            : { ...clone(before), revision: before.revision + 1, deleted: true };
        } else {
          if (before.deleted) fail('ENTITY_DELETED', 'Restore the deleted note explicitly before editing.');
          after = { item: req.action === 'update' ? req.item : before.item, revision: before.revision + 1, deleted: req.action === 'delete' };
        }
      }
      snapshot.revision++;
      snapshot.entities[req.noteId] = after;
      const result = { status: 'applied', operationId: req.operationId, paperId, documentRevision: snapshot.documentRevision, storeRevision: snapshot.revision, entity: clone(after) };
      snapshot.operations[key] = { scopeId: frozenScope.scopeId, operationId: req.operationId, fingerprint, result, before: clone(before) };
      await this.commit(file, snapshot, frozenScope);
      this.authorizeCommittedResult(frozenScope, paperId);
      return clone(result);
    });
  }
}

function validateLegacyItems(values) {
  if (!Array.isArray(values) || values.length > LIMITS.items) fail('INVALID_ARGUMENT');
  const ids = new Set();
  for (const value of values) {
    const validated = item(value);
    if (ids.has(validated.id)) fail('INVALID_ARGUMENT');
    ids.add(validated.id);
  }
}

module.exports = { NoteStore, NoteStoreError, LIMITS, validateLegacyItems };

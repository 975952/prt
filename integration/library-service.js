'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { executeRegistryCommand } = require('./paper-registry');
const { NoteStore, validateLegacyItems } = require('./note-store');
const { downloadPublicPdf } = require('./pdf-download');
const {
  LibraryError, fail, hash, newId, id, pdfPath, pathKey, legacyId, sameFile, fileId,
  optionalMetadata, directory, validateChain, rootPath, ensureSubdirectory, regular, stamp,
  readVerified, readJson, writeJson, lockLibrary, MAX_PDF, MAX_JSON, TRASH,
} = require('./library-fs');

const ROOT = 'codex-integration-v1';
const LIMIT = 20000;
const FOLDER_ACTIONS = new Set(['rename_folder', 'move_folder', 'remove_folder', 'restore_folder']);
const STAGED_MAX_PDF = 32 * 1024 * 1024;
const STAGED_MAX_FILES = 8;
const NOTE_METHODS = new Map(Object.entries({
  prt_create_note: 'create', prt_update_note: 'update', prt_delete_note: 'delete', prt_undo_operation: 'undo',
  prt_create_annotation: 'create', prt_update_annotation: 'update', prt_delete_annotation: 'delete',
  undo_operation: 'undo',
}));
const textCompare = (a, b) => a < b ? -1 : a > b ? 1 : 0;

function canonical(value) {
  if (typeof value === 'number') {
    const bytes = Buffer.alloc(8);
    bytes.writeDoubleBE(value === 0 ? 0 : value);
    return 'n' + bytes.toString('hex');
  }
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}
function digest(value) { return hash(canonical(value)); }
function keys(value, allowed) {
  if (!value || ![Object.prototype, null].includes(Object.getPrototypeOf(value))
    || Object.keys(value).some(key => !allowed.includes(key))) fail('INVALID_ARGUMENT');
}
function hasScope(actor, paperId) {
  return actor.paperIds === '*' || Array.isArray(actor.paperIds) && actor.paperIds.includes(paperId);
}
function authorize(actor, capability = 'read', paperId) {
  if (!actor || !Number.isSafeInteger(actor.expiresAt) || actor.expiresAt <= Date.now()
    || !Array.isArray(actor.capabilities) || !actor.capabilities.includes('read') || !actor.capabilities.includes(capability)
    || paperId && !hasScope(actor, paperId)) fail('PERMISSION_DENIED');
  id(actor.scopeId);
  if (actor.assertActive && actor.assertActive() === false) fail('PERMISSION_DENIED');
}
function localAdmin(actor) {
  authorize(actor);
  if (actor.localAdmin !== true || actor.paperIds !== '*') fail('PERMISSION_DENIED');
}
function noteActor(actor, paperId, write = false) {
  return { scopeId: actor.scopeId, paperIds: [paperId], expiresAt: actor.expiresAt,
    capabilities: write ? ['notes:read', 'notes:write'] : ['notes:read'] };
}
function execute(registry, command) {
  const reply = executeRegistryCommand(registry, command);
  if (!reply.ok) fail(reply.error.code);
  return reply;
}
function taskKey(actor, operationId) { return hash(actor.scopeId + '\0' + id(operationId)); }
function legacyName(value) {
  if (typeof value !== 'string' || !value || Buffer.byteLength(value) > 256 || /[\\/:\u0000-\u001f\u007f]/.test(value)) fail('INVALID_ARGUMENT');
  return value;
}
function revision(value) {
  if (typeof value !== 'string' || !/^rev_[1-9][0-9]{0,15}(?![\s\S])/.test(value)
    || !Number.isSafeInteger(Number(value.slice(4)))) fail('INVALID_ARGUMENT');
  return value;
}
function next(subject, key) {
  if (!Number.isSafeInteger(subject[key]) || subject[key] === Number.MAX_SAFE_INTEGER) fail('REVISION_EXHAUSTED');
  subject[key]++;
}
function folderPath(value, internal = false) {
  if (typeof value !== 'string' || !value) fail('INVALID_ARGUMENT');
  pdfPath(value + '/placeholder.pdf', internal);
  if (!internal && value.split('/').some(part => part.toLowerCase() === TRASH)) fail('UNSAFE_PATH');
  return value;
}
function scopeAll(actor) {
  authorize(actor, 'library:write');
  if (actor.paperIds !== '*') fail('PERMISSION_DENIED');
}
function fullInternal(actor) {
  return actor.internal === true && actor.paperIds === '*' && actor.capabilities.includes('library:write');
}
function isAnnotation(item) {
  return !!item && item.source === undefined && Number.isInteger(item.page) && item.page >= 1
    && Array.isArray(item.rects) && item.rects.length > 0;
}
function entityPermissions(method, action, item, previous, targetRecord) {
  if (action === 'undo') return targetRecord?.extraCapabilities || [];
  if (method.endsWith('_annotation')) {
    if (action !== 'create' && previous && !isAnnotation(previous)
      || action !== 'delete' && !isAnnotation(item)) fail('INVALID_ARGUMENT');
    const nextText = action === 'delete' ? '' : item.note;
    if (nextText !== (previous?.note ?? '')) return ['notes:write'];
  } else if (isAnnotation(previous) || isAnnotation(item)) {
    if (action !== 'update' || !isAnnotation(previous) || !isAnnotation(item)
      || previous.page !== item.page || digest(previous.rects) !== digest(item.rects)) return ['annotations:write'];
  }
  return [];
}

class IntegrationLibrary {
  constructor({ dataDir, papersDir, downloadPdf = downloadPublicPdf }) {
    this.dataDir = dataDir;
    this.papersDir = papersDir;
    this.downloadPdf = downloadPdf;
    this.queue = Promise.resolve();
    this.cache = new Map();
    this.state = null;
  }

  run(action) {
    const result = this.queue.then(async () => {
      try {
        await this.load();
        await this.recover();
        return await action();
      } catch (error) {
        if (error instanceof LibraryError || error.name === 'NoteStoreError') throw error;
        throw new LibraryError('LIBRARY_IO_ERROR');
      }
    });
    this.queue = result.catch(() => { this.state = null; });
    return result;
  }

  async load() {
    if (this.state) return;
    this.data = await rootPath(this.dataDir);
    this.papers = await rootPath(this.papersDir);
    if (pathKey(this.data) === pathKey(this.papers)) fail('UNSAFE_PATH');
    this.root = await ensureSubdirectory(this.data, ROOT);
    this.stateFile = path.join(this.root, 'library.json');
    if (await optionalMetadata(this.stateFile)) {
      const { value } = await readJson(this.stateFile);
      if (value?.format !== 1 || !value.registry || !value.plans || !value.removed || !value.operations
        || !Object.hasOwn(value, 'migration') || !Object.hasOwn(value, 'pending')) fail('STORE_CORRUPT');
      const checked = executeRegistryCommand(value.registry, { type: 'migrationPlan', legacyDocIds: [] });
      if (!checked.ok) fail('STORE_CORRUPT');
      this.state = value;
    } else {
      const { registry } = execute(null, { type: 'init', libraryId: newId('lib_') });
      await this.save({ format: 1, registry, migration: null, plans: {}, removed: {}, operations: {}, pending: null });
    }
  }

  async save(state, check) {
    await writeJson(this.stateFile, state, check);
    this.state = state;
  }

  migrationEnabled() { return this.run(() => this.state.migration?.enabled === true); }

  async scan() {
    const entries = [], skipped = [], nextCache = new Map();
    let visited = 0;
    const walk = async (folder, depth = 0) => {
      if (depth > 63) fail('CAPACITY_EXCEEDED');
      const absolute = folder ? path.join(this.papers, folder) : this.papers;
      const chain = await directory(absolute);
      const names = await fs.readdir(absolute, { encoding: 'buffer' });
      const validNames = names.map(name => {
        try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(name); }
        catch { fail('UNSAFE_PATH'); }
      }).sort(textCompare);
      for (const name of validNames) {
        if (++visited > LIMIT * 4) fail('CAPACITY_EXCEEDED');
        if (!folder && pathKey(name) === pathKey(TRASH)) continue;
        const rel = folder ? folder + '/' + name : name;
        const candidate = path.join(this.papers, rel);
        const stat = await optionalMetadata(candidate);
        if (!stat) fail('FILE_CHANGED');
        if (stat.isSymbolicLink()) { skipped.push({ path: rel, code: 'UNSAFE_PATH' }); continue; }
        if (stat.isDirectory()) { await walk(rel, depth + 1); continue; }
        if (!/\.pdf(?![\s\S])/i.test(name)) continue;
        try {
          pdfPath(rel);
          const verified = await readVerified(candidate, MAX_PDF, { keep: false, pdf: true, cache: this.cache });
          nextCache.set(candidate, verified);
          entries.push({ path: rel, pathKey: pathKey(rel), legacyDocId: legacyId(name), contentHash: 'sha256:' + verified.hash });
        } catch (error) {
          if (!['INVALID_PDF', 'FILE_TOO_LARGE', 'UNSAFE_PATH'].includes(error.code)) throw error;
          skipped.push({ path: rel, code: error.code });
        }
      }
      await validateChain(chain);
    };
    await walk('');
    this.cache = nextCache;
    const known = new Set(this.state.registry.papers.map(paper => paper.pathKey));
    for (const entry of entries) if (!known.has(entry.pathKey)) entry.newPaperId = newId('paper_');
    const { registry, result } = execute(this.state.registry, {
      type: 'reconcile', expectedRegistryRevision: this.state.registry.revision, complete: true, entries,
    });
    if (result.changed) await this.save({ ...this.state, registry });
    return skipped;
  }

  rawPaper(paperId, allowRemoved = false) {
    id(paperId);
    const paper = this.state.registry.papers.find(candidate => candidate.paperId === paperId);
    if (!paper) fail('PAPER_NOT_FOUND');
    if (paper.status !== 'active' && !(allowRemoved && this.state.removed[paperId])) fail('NEEDS_RECONCILIATION');
    return paper;
  }
  aliasOwners() {
    const aliases = Object.create(null);
    if (this.state.migration?.enabled && this.state.migration.aliases) {
      return Object.assign(aliases, this.state.migration.aliases, this.state.migration.assignments);
    }
    for (const paper of this.state.registry.papers) {
      for (const alias of paper.legacyDocIds) aliases[alias] = Object.hasOwn(aliases, alias) ? null : paper.paperId;
    }
    return Object.assign(aliases, this.state.migration?.assignments);
  }
  publicPaper(paper, aliases = this.aliasOwners()) {
    const { paperId, path: relativePath, legacyDocIds, documentRevision, locationRevision } = paper;
    const libraryId = this.state.registry.libraryId;
    const name = relativePath.split('/').at(-1);
    // The first alias owns pre-existing state. A later alias cannot resolve
    // ambiguity in that original assignment.
    const legacyDocId = aliases[legacyDocIds[0]] === paperId ? legacyDocIds[0] : null;
    const notesReady = this.state.migration?.enabled === true && !this.state.migration.blockedPaperIds.includes(paperId)
      && paper.status === 'active';
    return { libraryId, paperId, path: relativePath, relativePath, name, title: name.slice(0, -4),
      documentRevision, locationRevision, legacyDocIds, legacyDocId, notesReady,
      status: this.state.removed[paperId] ? 'removed' : paper.status };
  }
  async journal(actor, params, method) {
    const key = taskKey(actor, params.operationId);
    const fingerprint = digest({ method, params });
    const prior = this.state.operations[key];
    if (prior && prior.fingerprint !== fingerprint) fail('OPERATION_MISMATCH');
    if (Object.keys(this.state.operations).length >= LIMIT && !prior) fail('STORE_CAPACITY');
    return { key, fingerprint, prior };
  }

  async prepareNotes(paper, actor, capability = 'read', check = () => authorize(actor, capability, paper.paperId)) {
    if (!this.publicPaper(paper).notesReady) fail(this.state.migration?.enabled ? 'AMBIGUOUS_LEGACY_ID' : 'MIGRATION_REQUIRED');
    check();
    const write = capability !== 'read';
    const notes = await this.noteStore(paper.documentRevision, check, !write);
    const scope = noteActor(actor, paper.paperId, write);
    let snapshot;
    try { snapshot = await notes.read(paper.paperId, scope); }
    catch (error) {
      if (error.code !== 'NOT_INITIALIZED') throw error;
      snapshot = write
        ? await notes.initialize({ paperId: paper.paperId, documentRevision: paper.documentRevision }, scope)
        : { paperId: paper.paperId, documentRevision: paper.documentRevision, revision: 0, items: [] };
    }
    return { notes, scope, snapshot };
  }
  async noteStore(documentRevision, check = () => {}, existing = false) {
    revision(documentRevision);
    const parent = existing ? path.join(this.root, 'notes') : await ensureSubdirectory(this.root, 'notes');
    const root = existing ? path.join(parent, documentRevision) : await ensureSubdirectory(parent, documentRevision);
    return new NoteStore(root, { fault: async phase => { if (phase === 'afterTempSync') check(); } });
  }

  async noteMutation(method, params, actor, skipped) {
    const action = NOTE_METHODS.get(method);
    const admin = method === 'undo_operation';
    const fields = ['paperId', 'documentRevision', 'operationId', 'noteId', 'expectedRevision', 'item', 'targetOperationId'];
    if (admin) fields.push('scopeId');
    keys(params, fields);
    const { paperId, scopeId, ...request } = params;
    id(paperId);
    const targetScopeId = admin ? id(scopeId) : actor.scopeId;
    if (admin) localAdmin(actor);
    const targetActor = { ...actor, scopeId: targetScopeId };
    const targetRecord = action === 'undo' ? this.state.operations[taskKey(targetActor, params.targetOperationId)] : null;
    const capability = method.endsWith('_annotation') || targetRecord?.capability === 'annotations:write' ? 'annotations:write' : 'notes:write';
    authorize(actor, capability, paperId);
    const entry = await this.journal(actor, params, method);
    if (entry.prior) {
      const old = await this.operation(params, actor).catch(error => {
        if (error.code === 'OPERATION_NOT_FOUND') return null;
        throw error;
      });
      if (old) return old;
    }
    const paper = this.rawPaper(paperId);
    if (request.documentRevision !== paper.documentRevision) fail('DOCUMENT_CHANGED');
    await this.ensureCodexMigration(actor, skipped);
    let extraCapabilities = [];
    const check = () => {
      authorize(actor, capability, paperId);
      for (const required of extraCapabilities) authorize(actor, required, paperId);
    };
    const { notes, scope, snapshot } = await this.prepareNotes(paper, actor, capability, check);
    const existing = snapshot.items.find(item => item.id === params.noteId);
    if (action === 'undo') {
      if (!targetRecord || targetRecord.paperId !== paperId || targetRecord.kind !== 'note') fail('OPERATION_NOT_FOUND');
    }
    extraCapabilities = entityPermissions(method, action, params.item, existing, targetRecord);
    check();
    if (!entry.prior) {
      const record = { kind: 'note', paperId, documentRevision: paper.documentRevision, fingerprint: entry.fingerprint,
        scopeId: actor.scopeId, operationId: params.operationId, createdAt: Date.now(), method, capability, extraCapabilities };
      await this.save({ ...this.state, operations: { ...this.state.operations, [entry.key]: record } },
        check);
    }
    const result = await notes.apply(paperId, { ...request, action }, scope, targetScopeId);
    try { check(); }
    catch { fail('COMMITTED_PERMISSION_DENIED'); }
    return result;
  }
  async operation(params, actor) {
    const record = this.state.operations[taskKey(actor, params.operationId)];
    if (!record || params.paperId && params.paperId !== record.paperId) fail('OPERATION_NOT_FOUND');
    if (!record.paperId && actor.paperIds !== '*') fail('PERMISSION_DENIED');
    authorize(actor, 'read', record.paperId);
    if (record.kind === 'library' && record.result) return record.result;
    if (record.kind !== 'note') fail('OPERATION_NOT_FOUND');
    const notes = await this.noteStore(record.documentRevision, undefined, true);
    const result = await notes.getOperation(record.paperId, params.operationId, noteActor(actor, record.paperId));
    authorize(actor, 'read', record.paperId);
    return result;
  }
  async adminOperation(params, actor) {
    keys(params, ['scopeId', 'operationId', 'paperId']);
    localAdmin(actor);
    return this.operation(params, { ...actor, scopeId: id(params.scopeId) });
  }
  async listOperations(params, actor) {
    keys(params, ['limit']);
    localAdmin(actor);
    const limit = params.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) fail('INVALID_ARGUMENT');
    const records = Object.values(this.state.operations).filter(record => record.operationId && record.scopeId)
      .sort((a, b) => b.createdAt - a.createdAt || textCompare(b.operationId, a.operationId)).slice(0, limit);
    const operations = [];
    for (const { scopeId, operationId, paperId, documentRevision, kind, createdAt, method } of records) {
      const result = await this.operation({ operationId }, { ...actor, scopeId }).catch(error => {
        if (['OPERATION_NOT_FOUND', 'NOT_INITIALIZED'].includes(error.code)) return null;
        throw error;
      });
      operations.push({ scopeId, operationId, paperId, documentRevision, kind, createdAt, method,
        status: result?.status || 'pending' });
    }
    localAdmin(actor);
    return { operations };
  }

  async previewMigration(skipped) {
    const files = (await fs.readdir(this.data)).filter(name => name.startsWith('notes-') && name.endsWith('.json')).sort(textCompare);
    if (files.length > LIMIT) fail('CAPACITY_EXCEEDED');
    const candidates = new Map(), imports = new Map(), entries = [], aliases = new Map();
    for (const paper of this.state.registry.papers) {
      for (const alias of paper.legacyDocIds) {
        if (!aliases.has(alias)) aliases.set(alias, []);
        aliases.get(alias).push(paper);
      }
    }
    for (const name of files) {
      const alias = legacyName(name.slice(6, -5));
      const pages = aliases.get(alias) || [];
      const candidatePaperIds = pages.map(paper => paper.paperId);
      let status = pages.length === 0 ? 'unresolved' : pages.length === 1 && pages[0].status === 'active'
        ? 'mapped' : 'needs_reconciliation';
      let sourceHash = null;
      if (status !== 'unresolved') {
        try {
          const { value, hash: verifiedHash } = await readJson(path.join(this.data, name));
          try { validateLegacyItems(value); }
          catch { fail('STORE_CORRUPT'); }
          sourceHash = verifiedHash;
          if (status === 'mapped') {
            const list = candidates.get(pages[0].paperId) || [];
            list.push(entries.length);
            candidates.set(pages[0].paperId, list);
          }
          imports.set(alias, value);
        } catch (error) {
          if (!['UNSAFE_PATH', 'STORE_CORRUPT', 'FILE_TOO_LARGE'].includes(error.code)) throw error;
          status = 'invalid_source';
        }
      }
      entries.push({ legacyDocId: alias, status, candidatePaperIds, sourceHash });
    }
    for (const indexes of candidates.values()) {
      if (indexes.length > 1) for (const index of indexes) entries[index].status = 'needs_reconciliation';
    }
    const blockedPaperIds = [...new Set(entries.filter(e => e.status !== 'mapped').flatMap(e => e.candidatePaperIds))].sort();
    const { libraryId, revision: registryRevision } = this.state.registry;
    const summary = { libraryId, registryRevision, entries, blockedPaperIds, skipped };
    return { preview: { ...summary, digest: digest(summary), migrationEnabled: this.state.migration?.enabled === true }, imports };
  }
  async ensureCodexMigration(actor, skipped) {
    if (this.state.migration?.enabled || !fullInternal(actor)) return;
    const { preview } = await this.previewMigration(skipped);
    if (preview.entries.some(entry => entry.status === 'invalid_source')) fail('INVALID_LEGACY_NOTE_SOURCE');
    if (preview.entries.some(entry => entry.status === 'unresolved')) fail('UNMAPPED_LEGACY_NOTES');
    if (preview.blockedPaperIds.length) fail('AMBIGUOUS_LEGACY_ID');
    if (preview.entries.length && skipped.length) fail('INCOMPLETE_MIGRATION_SCAN');
    await this.enableMigration({ digest: preview.digest }, actor, skipped, true);
  }
  async checkMigratedSnapshot(notes, paper, scope, legacyItems, required = false) {
    let snapshot;
    try { snapshot = await notes.read(paper.paperId, scope); }
    catch (error) { if (error.code !== 'NOT_INITIALIZED' || required) throw error; return; }
    const expectedItems = legacyItems.map(item => ({ ...item, revision: 1 })).sort((a, b) => textCompare(a.id, b.id));
    if (snapshot.documentRevision !== paper.documentRevision || snapshot.revision !== 0
      || digest(snapshot.items) !== digest(expectedItems)) fail('LEGACY_NOTE_SNAPSHOT_CONFLICT');
  }
  async enableMigration(params, actor, skipped, automatic = false) {
    if (this.state.migration?.enabled) {
      if (this.state.migration.digest !== params.digest) fail('MIGRATION_ALREADY_ENABLED');
      return this.status(skipped);
    }
    const { preview, imports } = await this.previewMigration(skipped);
    if (preview.digest !== params.digest || this.state.migration && this.state.migration.digest !== params.digest) fail('MIGRATION_PREVIEW_CHANGED');
    const migration = { digest: preview.digest, blockedPaperIds: preview.blockedPaperIds, enabled: false,
      aliases: this.aliasOwners(), assignments: {} };
    const check = automatic ? () => scopeAll(actor) : () => localAdmin(actor);
    if (automatic) {
      for (const entry of preview.entries) {
        const paper = this.rawPaper(entry.candidatePaperIds[0]);
        const notes = await this.noteStore(paper.documentRevision, check, true);
        await this.checkMigratedSnapshot(notes, paper, noteActor(actor, paper.paperId), imports.get(entry.legacyDocId));
      }
    }
    if (!this.state.migration) await this.save({ ...this.state, migration }, check);
    for (const entry of preview.entries) {
      const [paperId] = entry.candidatePaperIds;
      if (entry.status !== 'mapped' || preview.blockedPaperIds.includes(paperId)) continue;
      const paper = this.rawPaper(paperId);
      const notes = await this.noteStore(paper.documentRevision, check);
      const legacyItems = imports.get(entry.legacyDocId);
      const scope = noteActor(actor, paperId, true);
      try {
        await notes.initialize({ paperId, documentRevision: paper.documentRevision, legacyItems }, scope);
      } catch (error) {
        if (error.code !== 'ALREADY_INITIALIZED') throw error;
        if (automatic) await this.checkMigratedSnapshot(notes, paper, scope, legacyItems, true);
      }
    }
    if (automatic && (await this.previewMigration(await this.scan())).preview.digest !== preview.digest) fail('MIGRATION_PREVIEW_CHANGED');
    await this.save({ ...this.state, migration: { ...migration, enabled: true } }, check);
    return this.status(skipped);
  }

  status(skipped) {
    return { libraryId: this.state.registry.libraryId, registryRevision: this.state.registry.revision,
      migrationEnabled: this.state.migration?.enabled === true, migrationPending: this.state.migration?.enabled === false,
      blockedPaperIds: this.state.migration?.blockedPaperIds || [], aliasOwners: this.aliasOwners(), skipped };
  }
  async assignLegacy(params, actor, skipped) {
    keys(params, ['legacyDocId', 'paperId', 'expectedDigest']);
    const check = () => localAdmin(actor);
    check();
    if (!this.state.migration?.enabled) fail('MIGRATION_REQUIRED');
    const alias = legacyName(params.legacyDocId), paperId = id(params.paperId);
    const oldOwner = this.state.migration.assignments?.[alias];
    if (oldOwner) {
      if (oldOwner !== paperId) fail('ALIAS_ALREADY_ASSIGNED');
      return this.status(skipped);
    }
    const { preview, imports } = await this.previewMigration(skipped);
    if (preview.digest !== params.expectedDigest) fail('MIGRATION_PREVIEW_CHANGED');
    const matching = preview.entries.find(entry => entry.legacyDocId === alias);
    const paper = this.rawPaper(paperId);
    const owner = this.aliasOwners()[alias];
    if (!paper.legacyDocIds.includes(alias) || owner && owner !== paperId || matching?.status === 'invalid_source') fail('INVALID_ARGUMENT');
    const pending = { legacyDocId: alias, paperId, expectedDigest: params.expectedDigest };
    const prior = this.state.migration.assignmentPending;
    if (prior && digest(prior) !== digest(pending)) fail('MIGRATION_ASSIGNMENT_PENDING');
    if (imports.has(alias)) {
      const notes = await this.noteStore(paper.documentRevision, check);
      const scope = noteActor(actor, paperId, true);
      if (!prior) {
        try {
          await notes.read(paperId, scope);
          fail('NOTE_STORE_ALREADY_INITIALIZED');
        } catch (error) { if (error.code !== 'NOT_INITIALIZED') throw error; }
        await this.save({ ...this.state, migration: { ...this.state.migration, assignmentPending: pending } }, check);
      }
      try {
        await notes.initialize({ paperId, documentRevision: paper.documentRevision, legacyItems: imports.get(alias) }, scope);
      } catch (error) { if (error.code !== 'ALREADY_INITIALIZED') throw error; }
    }
    const assignments = { ...this.state.migration.assignments, [alias]: paperId };
    const blockedPaperIds = [...new Set(preview.entries.filter(entry => entry.status !== 'mapped' && !Object.hasOwn(assignments, entry.legacyDocId))
      .flatMap(entry => entry.candidatePaperIds))].sort();
    await this.save({ ...this.state, migration: { ...this.state.migration, assignments, blockedPaperIds, assignmentPending: null } }, check);
    return this.status(skipped);
  }

  async plan(params, actor) {
    if (actor.localAdmin !== true && !fullInternal(actor) && !this.state.migration?.enabled) fail('MIGRATION_REQUIRED');
    if (params.action === 'import') return this.planImport(params, actor);
    await this.clearExpiredImports();
    if (FOLDER_ACTIONS.has(params.action)) return this.planFolder(params, actor);
    keys(params, ['action', 'paperId', 'documentRevision', 'locationRevision', 'destinationPath']);
    const { action, paperId, documentRevision, locationRevision } = params;
    authorize(actor, 'library:write', id(paperId));
    if (!['move', 'rename', 'remove', 'restore'].includes(action) || action === 'remove' && params.destinationPath !== undefined) fail('INVALID_ARGUMENT');
    const paper = this.rawPaper(paperId, action === 'restore');
    const removed = this.state.removed[paperId];
    if ((action === 'restore') !== !!removed) fail('LOCATION_CONFLICT');
    if (paper.documentRevision !== documentRevision) fail('DOCUMENT_CHANGED');
    if (paper.locationRevision !== locationRevision) fail('LOCATION_CONFLICT');
    const sourcePath = removed ? removed.trashPath : paper.path;
    const destinationPath = action === 'remove' ? TRASH + '/' + paperId + '-' + newId('') + '.pdf'
      : pdfPath(params.destinationPath ?? (removed ? removed.originalPath : undefined));
    if (action === 'rename' && path.posix.dirname(sourcePath) !== path.posix.dirname(destinationPath)) fail('INVALID_ARGUMENT');
    if (pathKey(sourcePath) === pathKey(destinationPath)) fail('PATH_CONFLICT');
    await this.verifyDestination(destinationPath, paperId, action);
    const expiresAt = Math.min(actor.expiresAt, Date.now() + 5 * 60 * 1000);
    const plan = { planId: newId('plan_'), scopeId: actor.scopeId, libraryId: this.state.registry.libraryId,
      action, paperId, documentRevision, locationRevision, sourcePath, destinationPath, contentHash: paper.contentHash, expiresAt };
    const signature = digest(plan);
    const plans = Object.fromEntries(Object.entries(this.state.plans).filter(([, saved]) => saved.plan.expiresAt > Date.now()));
    if (Object.keys(plans).length >= 1000) fail('STORE_CAPACITY');
    plans[plan.planId] = { plan, digest: signature, approved: false };
    await this.save({ ...this.state, plans }, () => authorize(actor, 'library:write', paperId));
    return { ...plan, digest: signature, approved: false };
  }
  async folderSnapshot(sourcePath, internal = false) {
    const root = path.join(this.papers, folderPath(sourcePath, internal));
    const entries = [];
    const walk = async (absolute, prefix = '') => {
      const chain = await directory(absolute);
      const names = (await fs.readdir(absolute, { encoding: 'buffer' })).map(name => {
        try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(name); }
        catch { fail('UNSAFE_PATH'); }
      }).sort(textCompare);
      for (const name of names) {
        const relative = prefix + name;
        folderPath(relative);
        if (entries.length >= LIMIT) fail('CAPACITY_EXCEEDED');
        const target = path.join(absolute, name);
        const metadata = await optionalMetadata(target);
        if (!metadata || metadata.isSymbolicLink()) fail('UNSAFE_PATH');
        const entry = { path: relative, fileId: fileId(metadata), hash: null, kind: metadata.isDirectory() ? 'folder' : 'file' };
        entries.push(entry);
        if (metadata.isDirectory()) { await walk(target, relative + '/'); continue; }
        regular(metadata, MAX_PDF);
        if (/\.pdf$/i.test(name)) entry.hash = 'sha256:' + (await readVerified(target, MAX_PDF, { keep: false, pdf: true, cache: this.cache })).hash;
      }
      await validateChain(chain);
    };
    const chain = await directory(root);
    await walk(root);
    return { fileId: fileId(chain[0][1]), entries };
  }
  folderAffected(entries, sourcePath, destinationPath, action) {
    const known = new Map(this.state.registry.papers.map(paper => [paper.pathKey, paper]));
    const trashed = new Map(Object.entries(this.state.removed).map(([paperId, removed]) => [pathKey(removed.trashPath), paperId]));
    const affected = [];
    for (const entry of entries) {
      if (!entry.hash) continue;
      const source = sourcePath + '/' + entry.path, destination = destinationPath + '/' + entry.path;
      const paper = action === 'restore_folder' ? this.rawPaper(trashed.get(pathKey(source)), true) : known.get(pathKey(source));
      if (!paper || paper.contentHash !== entry.hash || (action === 'restore_folder' ? paper.status !== 'missing' : paper.status !== 'active')) fail('FOLDER_CHANGED');
      if (action !== 'remove_folder') {
        pdfPath(destination);
        const occupied = known.get(pathKey(destination));
        if (occupied && occupied.paperId !== paper.paperId) fail('PATH_CONFLICT');
      }
      affected.push({ paperId: paper.paperId, path: paper.path, documentRevision: paper.documentRevision,
        locationRevision: paper.locationRevision, destinationPath: destination });
    }
    return affected;
  }
  async folderDestination(destinationPath, action) {
    const destination = path.join(this.papers, folderPath(destinationPath, action === 'remove_folder'));
    if (await optionalMetadata(destination)) fail('PATH_CONFLICT');
    if (action !== 'remove_folder') await directory(path.dirname(destination));
    return destination;
  }
  async planFolder(params, actor) {
    keys(params, ['action', 'sourcePath', 'destinationPath']);
    scopeAll(actor);
    const { action } = params;
    const requested = folderPath(params.sourcePath);
    const removedKey = hash(pathKey(requested));
    const removed = this.state.removedFolders?.[removedKey];
    if (action === 'restore_folder' && !removed || action === 'remove_folder' && (params.destinationPath !== undefined || removed)) fail('INVALID_ARGUMENT');
    const sourcePath = action === 'restore_folder' ? removed.trashPath : requested;
    const planId = newId('plan_');
    const destinationPath = action === 'remove_folder' ? TRASH + '/folder-' + planId
      : folderPath(params.destinationPath ?? (action === 'restore_folder' ? removed.originalPath : undefined));
    const [a, b] = [pathKey(sourcePath), pathKey(destinationPath)];
    if (a === b || a.startsWith(b + '/') || b.startsWith(a + '/')) fail('PATH_CONFLICT');
    if (action === 'rename_folder' && path.posix.dirname(a) !== path.posix.dirname(b)) fail('INVALID_ARGUMENT');
    await this.folderDestination(destinationPath, action);
    const { fileId, entries } = await this.folderSnapshot(sourcePath, action === 'restore_folder');
    const affected = this.folderAffected(entries, sourcePath, destinationPath, action);
    const plan = { planId, scopeId: actor.scopeId, libraryId: this.state.registry.libraryId, action, sourcePath,
      destinationPath, originalPath: requested, affected, entryCount: entries.length, treeDigest: digest(entries), fileId,
      expiresAt: Math.min(actor.expiresAt, Date.now() + 5 * 60 * 1000) };
    const signature = digest(plan);
    const plans = Object.fromEntries(Object.entries(this.state.plans).filter(([, saved]) => saved.plan.expiresAt > Date.now()));
    if (Object.keys(plans).length >= 1000) fail('STORE_CAPACITY');
    plans[planId] = { plan, digest: signature, approved: false };
    await this.save({ ...this.state, plans }, () => scopeAll(actor));
    return { ...plan, digest: signature, approved: false };
  }
  async verifyFolderPlan(plan) {
    const { sourcePath, destinationPath, action } = plan;
    const destination = await this.folderDestination(destinationPath, action);
    const snapshot = await this.folderSnapshot(sourcePath, action === 'restore_folder');
    if (snapshot.fileId !== plan.fileId || digest(snapshot.entries) !== plan.treeDigest
      || digest(this.folderAffected(snapshot.entries, sourcePath, destinationPath, action)) !== digest(plan.affected)) fail('FOLDER_CHANGED');
    return destination;
  }
  async verifyDestination(destinationPath, paperId, action) {
    pdfPath(destinationPath, action === 'remove');
    const destination = path.join(this.papers, destinationPath);
    if (this.state.registry.papers.some(paper => paper.paperId !== paperId && paper.pathKey === pathKey(destinationPath))) fail('PATH_CONFLICT');
    if (await optionalMetadata(destination)) fail('PATH_CONFLICT');
    if (action !== 'remove') await directory(path.dirname(destination));
  }
  savedPlan(params) {
    const saved = this.state.plans[id(params.planId)];
    if (!saved || saved.digest !== params.digest || saved.digest !== digest(saved.plan)) fail('PLAN_MISMATCH');
    if (saved.plan.expiresAt <= Date.now()) fail('PLAN_EXPIRED');
    return saved;
  }
  async approve(params, actor) {
    localAdmin(actor);
    const saved = this.savedPlan(params);
    const { plan } = saved;
    if (plan.action === 'import') {
      await this.verifyImportPlan(plan);
    } else if (FOLDER_ACTIONS.has(plan.action)) {
      await this.verifyFolderPlan(plan);
    } else {
      const paper = this.rawPaper(plan.paperId, plan.action === 'restore');
      if (paper.documentRevision !== plan.documentRevision) fail('DOCUMENT_CHANGED');
      if (paper.locationRevision !== plan.locationRevision) fail('LOCATION_CONFLICT');
      await this.verifyDestination(plan.destinationPath, plan.paperId, plan.action);
    }
    const approval = { ...saved, approved: true };
    await this.save({ ...this.state, plans: { ...this.state.plans, [plan.planId]: approval } }, () => localAdmin(actor));
    return this.publicPlan(plan, saved.digest, true);
  }
  async applyChange(params, actor) {
    keys(params, ['planId', 'digest', 'operationId']);
    authorize(actor, 'library:write');
    const entry = await this.journal(actor, params, 'prt_apply_library_change');
    if (entry.prior?.result) return this.operation(params, actor);
    const saved = this.savedPlan(params);
    const { plan } = saved;
    authorize(actor, 'library:write', plan.paperId);
    if (plan.scopeId !== actor.scopeId) fail('PERMISSION_DENIED');
    const autonomous = fullInternal(actor);
    if (!saved.approved && !autonomous) fail('APPROVAL_REQUIRED');
    if (actor.localAdmin !== true && !autonomous && !this.state.migration?.enabled) fail('MIGRATION_REQUIRED');
    if (plan.action === 'import') return this.applyImportPlan(entry, plan, params, actor);
    if (FOLDER_ACTIONS.has(plan.action)) return this.applyFolder(entry, plan, params, actor);
    const paper = this.rawPaper(plan.paperId, plan.action === 'restore');
    if (paper.documentRevision !== plan.documentRevision || paper.contentHash !== plan.contentHash) fail('DOCUMENT_CHANGED');
    if (paper.locationRevision !== plan.locationRevision) fail('LOCATION_CONFLICT');
    await this.verifyDestination(plan.destinationPath, plan.paperId, plan.action);
    if (plan.action === 'remove') await ensureSubdirectory(this.papers, TRASH);
    const source = path.join(this.papers, pdfPath(plan.sourcePath, plan.action === 'restore'));
    const destination = path.join(this.papers, plan.destinationPath);
    const sourceChain = await directory(path.dirname(source));
    const destinationChain = await directory(path.dirname(destination));
    const pinned = await readVerified(source, MAX_PDF, { keep: false, pdf: true });
    if ('sha256:' + pinned.hash !== plan.contentHash) fail('DOCUMENT_CHANGED');
    const check = () => authorize(actor, 'library:write', paper.paperId);
    const record = { kind: 'library', paperId: paper.paperId, documentRevision: paper.documentRevision, fingerprint: entry.fingerprint,
      scopeId: actor.scopeId, operationId: params.operationId, createdAt: Date.now(), method: 'prt_apply_library_change' };
    const pending = { plan, fileId: pinned.fileId, key: entry.key, operationId: params.operationId };
    await this.save({ ...this.state, pending, operations: { ...this.state.operations, [entry.key]: record } }, check);
    // The link is an atomic create-only publication. The journal recovers the
    // temporary two-name state if the process exits before source removal.
    await validateChain(sourceChain);
    await validateChain(destinationChain);
    const original = await optionalMetadata(source);
    if (!original || stamp(original) !== pinned.stamp) fail('FILE_CHANGED');
    regular(original, MAX_PDF);
    check();
    try { await fs.link(source, destination); }
    catch (error) {
      if (error.code === 'EEXIST') fail('PATH_CONFLICT');
      if (error.code === 'EXDEV') fail('CROSS_VOLUME_MOVE');
      if (['ENOTSUP', 'EPERM'].includes(error.code)) fail('ATOMIC_MOVE_UNSUPPORTED');
      throw error;
    }
    const result = await this.recover(true);
    try { check(); }
    catch { fail('COMMITTED_PERMISSION_DENIED'); }
    return result;
  }
  async applyFolder(entry, plan, params, actor) {
    scopeAll(actor);
    const check = () => scopeAll(actor);
    if (plan.action === 'remove_folder') await ensureSubdirectory(this.papers, TRASH);
    const destination = await this.verifyFolderPlan(plan);
    const source = path.join(this.papers, plan.sourcePath);
    const sourceChain = await directory(source);
    const destinationChain = await directory(path.dirname(destination));
    const record = { kind: 'library', paperId: null, documentRevision: null, fingerprint: entry.fingerprint,
      scopeId: actor.scopeId, operationId: params.operationId, createdAt: Date.now(), method: 'prt_apply_library_change' };
    const pending = { plan, fileId: plan.fileId, key: entry.key, operationId: params.operationId };
    await this.save({ ...this.state, pending, operations: { ...this.state.operations, [entry.key]: record } }, check);
    await validateChain(sourceChain);
    await validateChain(destinationChain);
    if (await optionalMetadata(destination)) fail('PATH_CONFLICT');
    check();
    try { await fs.rename(source, destination); }
    catch (error) {
      if (error.code === 'EXDEV') fail('CROSS_VOLUME_MOVE');
      throw error;
    }
    const result = await this.recoverFolder(pending, true);
    try { check(); } catch { fail('COMMITTED_PERMISSION_DENIED'); }
    return result;
  }
  async recoverFolder(pending, committing) {
    const { plan, key, operationId } = pending;
    const source = path.join(this.papers, folderPath(plan.sourcePath, plan.action === 'restore_folder'));
    const destination = path.join(this.papers, folderPath(plan.destinationPath, plan.action === 'remove_folder'));
    const before = await optionalMetadata(source), after = await optionalMetadata(destination);
    if (!committing && before?.isDirectory() && !before.isSymbolicLink() && fileId(before) === plan.fileId
      && (!after || fileId(after) !== plan.fileId)) {
      await this.save({ ...this.state, pending: null });
      return null;
    }
    if (before || !after || fileId(after) !== plan.fileId) fail('RECOVERY_REQUIRED');
    const snapshot = await this.folderSnapshot(plan.destinationPath, plan.action === 'remove_folder');
    if (snapshot.fileId !== plan.fileId || digest(snapshot.entries) !== plan.treeDigest) fail('RECOVERY_REQUIRED');
    const registry = structuredClone(this.state.registry), removed = { ...this.state.removed },
      removedFolders = { ...this.state.removedFolders };
    const papers = new Map(registry.papers.map(paper => [paper.paperId, paper]));
    for (const affected of plan.affected) {
      const paper = papers.get(affected.paperId);
      if (!paper || affected.documentRevision !== paper.documentRevision || affected.locationRevision !== paper.locationRevision) fail('RECOVERY_REQUIRED');
      if (plan.action === 'remove_folder') {
        paper.status = 'missing';
        removed[paper.paperId] = { originalPath: paper.path, trashPath: affected.destinationPath };
      } else {
        paper.status = 'active';
        paper.path = affected.destinationPath;
        paper.pathKey = pathKey(paper.path);
        delete removed[paper.paperId];
      }
      next(paper, 'locationRevision');
    }
    const folderKey = hash(pathKey(plan.originalPath));
    if (plan.action === 'remove_folder') {
      removedFolders[folderKey] = { originalPath: plan.originalPath, trashPath: plan.destinationPath };
    } else if (plan.action === 'restore_folder') delete removedFolders[folderKey];
    next(registry, 'revision');
    const result = { status: 'applied', operationId, action: plan.action, sourcePath: plan.sourcePath,
      path: plan.action === 'remove_folder' ? plan.originalPath : plan.destinationPath, affected: plan.affected.length };
    const operations = { ...this.state.operations, [key]: { ...this.state.operations[key], result } };
    const plans = { ...this.state.plans };
    delete plans[plan.planId];
    await this.save({ ...this.state, registry, removed, removedFolders, operations, plans, pending: null });
    return result;
  }
  async recover(committing = false) {
    const pending = this.state.pending;
    if (!pending) return null;
    if (FOLDER_ACTIONS.has(pending.plan.action)) return this.recoverFolder(pending, committing);
    if (pending.plan.action === 'import_pdf' || pending.plan.action === 'import') return this.recoverImport(pending, committing);
    const { plan, key, operationId } = pending;
    const source = path.join(this.papers, pdfPath(plan.sourcePath, plan.action === 'restore'));
    const destination = path.join(this.papers, pdfPath(plan.destinationPath, plan.action === 'remove'));
    const sourceChain = await directory(path.dirname(source));
    const destinationChain = await directory(path.dirname(destination));
    const before = await optionalMetadata(source), after = await optionalMetadata(destination);
    if (!committing && before && (!after || fileId(after) !== pending.fileId) && fileId(before) === pending.fileId && before.nlink === 1n) {
      await this.save({ ...this.state, pending: null });
      return null;
    }
    if (!after || fileId(after) !== pending.fileId || before && !sameFile(before, after)) fail('RECOVERY_REQUIRED');
    regular(after, MAX_PDF, before ? 2 : 1);
    await validateChain(sourceChain);
    await validateChain(destinationChain);
    if (before) {
      regular(before, MAX_PDF, 2);
      const current = await optionalMetadata(source), target = await optionalMetadata(destination);
      if (!current || !target || !sameFile(current, before) || !sameFile(target, after)) fail('RECOVERY_REQUIRED');
      await fs.unlink(source);
    }
    const verified = await readVerified(destination, MAX_PDF, { keep: false, pdf: true });
    if (verified.fileId !== pending.fileId || 'sha256:' + verified.hash !== plan.contentHash) fail('RECOVERY_REQUIRED');
    const registry = structuredClone(this.state.registry);
    const paper = registry.papers.find(candidate => candidate.paperId === plan.paperId);
    if (!paper || paper.documentRevision !== plan.documentRevision || paper.locationRevision !== plan.locationRevision) fail('RECOVERY_REQUIRED');
    const removed = { ...this.state.removed };
    if (plan.action === 'remove') {
      paper.status = 'missing';
      removed[paper.paperId] = { originalPath: paper.path, trashPath: plan.destinationPath };
    } else {
      paper.status = 'active';
      paper.path = plan.destinationPath;
      paper.pathKey = pathKey(plan.destinationPath);
      const alias = legacyId(plan.destinationPath.split('/').at(-1));
      if (!paper.legacyDocIds.includes(alias)) paper.legacyDocIds.push(alias);
      delete removed[paper.paperId];
    }
    next(paper, 'locationRevision');
    next(registry, 'revision');
    const result = { status: 'applied', operationId, paperId: paper.paperId, action: plan.action,
      documentRevision: paper.documentRevision, locationRevision: paper.locationRevision,
      path: paper.path, removed: plan.action === 'remove' };
    const operations = { ...this.state.operations, [key]: { ...this.state.operations[key], result } };
    const plans = { ...this.state.plans };
    delete plans[plan.planId];
    await this.save({ ...this.state, registry, removed, operations, plans, pending: null });
    return result;
  }

  async clearExpiredImports() {
    const expired = Object.values(this.state.plans).filter(saved => saved.plan.action === 'import' && saved.plan.expiresAt <= Date.now());
    for (const { plan } of expired) {
      const source = path.join(this.papers, pdfPath(plan.sourcePath, true));
      const chain = await directory(path.dirname(source));
      const current = await optionalMetadata(source);
      if (current && fileId(current) === plan.fileId) {
        regular(current, STAGED_MAX_PDF);
        await validateChain(chain);
        await fs.unlink(source);
      }
    }
  }
  async planImport(params, actor) {
    keys(params, ['action', 'sourceUrl', 'destinationPath']);
    const check = () => scopeAll(actor);
    check();
    const destinationPath = pdfPath(params.destinationPath);
    const paperId = newId('paper_');
    await this.verifyDestination(destinationPath, paperId, 'import');
    await this.clearExpiredImports();
    const plans = Object.fromEntries(Object.entries(this.state.plans).filter(([, saved]) => saved.plan.expiresAt > Date.now()));
    if (Object.keys(plans).length >= 1000 || Object.values(plans).filter(saved => saved.plan.action === 'import').length >= STAGED_MAX_FILES) fail('STORE_CAPACITY');
    const { bytes, sourceHost } = await this.downloadPdf(params.sourceUrl, { maxBytes: STAGED_MAX_PDF, check });
    if (!Buffer.isBuffer(bytes) || bytes.length > STAGED_MAX_PDF || !bytes.subarray(0, 1024).includes('%PDF-')
      || typeof sourceHost !== 'string' || !sourceHost.length || sourceHost.length > 253) fail('INVALID_PDF');
    await this.verifyDestination(destinationPath, paperId, 'import');
    const stage = await ensureSubdirectory(this.papers, TRASH);
    const planId = newId('plan_');
    const fileName = 'stage-' + planId + '.pdf';
    const sourcePath = TRASH + '/' + fileName;
    const source = path.join(stage, fileName);
    const handle = await fs.open(source, 'wx', 0o600);
    let saved = false;
    try {
      await handle.writeFile(bytes);
      await handle.sync();
      const metadata = await handle.stat({ bigint: true });
      await handle.close();
      const current = await optionalMetadata(source);
      if (!current || stamp(current) !== stamp(metadata)) fail('FILE_CHANGED');
      const plan = { action: 'import', planId, scopeId: actor.scopeId, libraryId: this.state.registry.libraryId,
        sourcePath, sourceHost, destinationPath, byteLength: bytes.length, contentHash: 'sha256:' + hash(bytes),
        fileId: fileId(metadata), paperId, documentRevision: 'rev_1', expiresAt: Math.min(actor.expiresAt, Date.now() + 5 * 60 * 1000) };
      const signature = digest(plan);
      plans[planId] = { plan, digest: signature, approved: false };
      await this.save({ ...this.state, plans }, check);
      saved = true;
      return this.publicPlan(plan, signature, false);
    } finally {
      await handle.close().catch(() => {});
      if (!saved) await fs.rm(source, { force: true }).catch(() => {});
    }
  }
  publicPlan(plan, signature, approved) {
    if (plan.action !== 'import') return { ...plan, digest: signature, approved };
    const { sourcePath, fileId, ...display } = plan;
    return { ...display, digest: signature, approved };
  }
  async verifyImportPlan(plan) {
    await this.verifyDestination(plan.destinationPath, plan.paperId, 'import');
    const stage = path.join(this.papers, pdfPath(plan.sourcePath, true));
    const verified = await readVerified(stage, STAGED_MAX_PDF, { keep: false, pdf: true });
    if (verified.fileId !== plan.fileId || 'sha256:' + verified.hash !== plan.contentHash) fail('IMPORT_SOURCE_CHANGED');
    return verified;
  }
  async applyImportPlan(entry, plan, params, actor) {
    const check = () => scopeAll(actor);
    check();
    if (this.state.registry.papers.length >= LIMIT) fail('STORE_CAPACITY');
    const staged = await this.verifyImportPlan(plan);
    const source = path.join(this.papers, plan.sourcePath);
    const destination = path.join(this.papers, plan.destinationPath);
    const sourceChain = await directory(path.dirname(source));
    const destinationChain = await directory(path.dirname(destination));
    const record = { kind: 'library', paperId: plan.paperId, documentRevision: 'rev_1', fingerprint: entry.fingerprint,
      scopeId: actor.scopeId, operationId: params.operationId, createdAt: Date.now(), method: 'prt_apply_library_change' };
    const pending = { plan, fileId: staged.fileId, key: entry.key, operationId: params.operationId };
    await this.save({ ...this.state, pending, operations: { ...this.state.operations, [entry.key]: record } }, check);
    await validateChain(sourceChain);
    await validateChain(destinationChain);
    const current = await optionalMetadata(source);
    if (!current || stamp(current) !== staged.stamp) fail('IMPORT_SOURCE_CHANGED');
    check();
    try { await fs.link(source, destination); }
    catch (error) {
      if (error.code === 'EEXIST') fail('PATH_CONFLICT');
      if (error.code === 'EXDEV') fail('CROSS_VOLUME_MOVE');
      if (['ENOTSUP', 'EPERM'].includes(error.code)) fail('ATOMIC_MOVE_UNSUPPORTED');
      throw error;
    }
    const result = await this.recoverImport(pending, true);
    try { check(); } catch { fail('COMMITTED_PERMISSION_DENIED'); }
    return result;
  }
  importPdf(params, actor) {
    return this.run(async () => {
      localAdmin(actor);
      keys(params, ['destinationPath', 'bytes', 'operationId']);
      const destinationPath = pdfPath(params.destinationPath);
      const operationId = id(params.operationId);
      if (!Buffer.isBuffer(params.bytes) || params.bytes.length > MAX_PDF || !params.bytes.subarray(0, 1024).includes('%PDF-')) fail('INVALID_PDF');
      const contentHash = 'sha256:' + hash(params.bytes);
      const request = { destinationPath, operationId, contentHash };
      const entry = await this.journal(actor, request, 'import_pdf');
      if (entry.prior?.result) return entry.prior.result.paper;
      await this.scan();
      if (this.state.registry.papers.length >= LIMIT) fail('STORE_CAPACITY');
      const paperId = newId('paper_');
      await this.verifyDestination(destinationPath, paperId, 'import_pdf');
      const directoryPath = await ensureSubdirectory(this.papers, TRASH);
      const temporary = 'import-' + newId('') + '.pdf';
      const sourcePath = TRASH + '/' + temporary;
      const source = path.join(directoryPath, temporary);
      const destination = path.join(this.papers, destinationPath);
      const sourceChain = await directory(directoryPath);
      const destinationChain = await directory(path.dirname(destination));
      const handle = await fs.open(source, 'wx', 0o600);
      let saved = false;
      try {
        await handle.writeFile(params.bytes);
        await handle.sync();
        const metadata = await handle.stat({ bigint: true });
        await handle.close();
        regular(metadata, MAX_PDF);
        const staged = await optionalMetadata(source);
        if (!staged || stamp(staged) !== stamp(metadata)) fail('FILE_CHANGED');
        const check = () => localAdmin(actor);
        const plan = { action: 'import_pdf', paperId, destinationPath, sourcePath, contentHash };
        const pending = { plan, fileId: fileId(metadata), key: entry.key, operationId };
        const record = { kind: 'library', paperId, documentRevision: 'rev_1', fingerprint: entry.fingerprint,
          scopeId: actor.scopeId, operationId, createdAt: Date.now(), method: 'import_pdf' };
        await this.save({ ...this.state, pending, operations: { ...this.state.operations, [entry.key]: record } }, check);
        saved = true;
        await validateChain(sourceChain);
        await validateChain(destinationChain);
        const current = await optionalMetadata(source);
        if (!current || stamp(current) !== stamp(staged)) fail('FILE_CHANGED');
        check();
        try { await fs.link(source, destination); }
        catch (error) {
          if (error.code === 'EEXIST') fail('PATH_CONFLICT');
          if (error.code === 'EXDEV') fail('CROSS_VOLUME_MOVE');
          if (['ENOTSUP', 'EPERM'].includes(error.code)) fail('ATOMIC_MOVE_UNSUPPORTED');
          throw error;
        }
        const result = await this.recoverImport(pending, true);
        try { check(); } catch { fail('COMMITTED_PERMISSION_DENIED'); }
        return result.paper;
      } finally {
        await handle.close().catch(() => {});
        if (!saved) await fs.rm(source, { force: true }).catch(() => {});
      }
    });
  }
  async recoverImport(pending, committing) {
    const { plan, key, operationId } = pending;
    const source = path.join(this.papers, pdfPath(plan.sourcePath, true));
    const destination = path.join(this.papers, pdfPath(plan.destinationPath));
    const sourceChain = await directory(path.dirname(source));
    const destinationChain = await directory(path.dirname(destination));
    const before = await optionalMetadata(source), after = await optionalMetadata(destination);
    if (!committing && before && before.nlink === 1n && fileId(before) === pending.fileId && (!after || fileId(after) !== pending.fileId)) {
      regular(before, MAX_PDF);
      await validateChain(sourceChain);
      await this.save({ ...this.state, pending: null });
      if (plan.action !== 'import') await fs.rm(source, { force: true }).catch(() => {});
      return null;
    }
    if (!after || fileId(after) !== pending.fileId || before && !sameFile(before, after)) fail('RECOVERY_REQUIRED');
    regular(after, MAX_PDF, before ? 2 : 1);
    await validateChain(sourceChain);
    await validateChain(destinationChain);
    if (before) await fs.unlink(source);
    const verified = await readVerified(destination, MAX_PDF, { keep: false, pdf: true });
    if (verified.fileId !== pending.fileId || 'sha256:' + verified.hash !== plan.contentHash) fail('RECOVERY_REQUIRED');
    const registry = structuredClone(this.state.registry);
    if (registry.papers.length >= LIMIT || registry.papers.some(paper => paper.pathKey === pathKey(plan.destinationPath) || paper.paperId === plan.paperId)) fail('RECOVERY_REQUIRED');
    const paper = { paperId: plan.paperId, path: plan.destinationPath, pathKey: pathKey(plan.destinationPath),
      legacyDocIds: [legacyId(plan.destinationPath.split('/').at(-1))], contentHash: plan.contentHash,
      documentRevision: 'rev_1', locationRevision: 1, status: 'active' };
    registry.papers.push(paper);
    registry.papers.sort((a, b) => textCompare(a.paperId, b.paperId));
    next(registry, 'revision');
    const aliases = this.aliasOwners();
    const alias = paper.legacyDocIds[0];
    if (!this.state.migration?.enabled) {
      if (!Object.hasOwn(aliases, alias)) aliases[alias] = paper.paperId;
      else if (!Object.hasOwn(this.state.migration?.assignments || {}, alias)) aliases[alias] = null;
    }
    const result = { status: 'applied', operationId, action: 'import', paperId: paper.paperId, path: paper.path,
      documentRevision: paper.documentRevision, paper: this.publicPaper(paper, aliases) };
    const operations = { ...this.state.operations, [key]: { ...this.state.operations[key], result } };
    const plans = { ...this.state.plans };
    if (plan.planId) delete plans[plan.planId];
    await this.save({ ...this.state, registry, operations, plans, pending: null });
    return result;
  }

  call(method, params, actor) {
    if (method === 'paper.get') method = 'prt_get_paper';
    return this.run(async () => {
      authorize(actor);
      if (!params || ![Object.prototype, null].includes(Object.getPrototypeOf(params))) fail('INVALID_ARGUMENT');
      if (method === 'prt_get_operation') {
        keys(params, ['paperId', 'operationId']);
        return this.operation(params, actor);
      }
      if (method === 'get_operation') return this.adminOperation(params, actor);
      if (method === 'list_operations') return this.listOperations(params, actor);
      const isAdmin = ['status', 'preview_migration', 'enable_migration', 'resolve_legacy', 'approve_library_change',
        'assign_legacy', 'list_library_plans'].includes(method);
      if (isAdmin) localAdmin(actor);
      const skipped = await this.scan();
      authorize(actor);
      switch (method) {
        case 'status': keys(params, []); return this.status(skipped);
        case 'preview_migration': keys(params, []); return (await this.previewMigration(skipped)).preview;
        case 'enable_migration': keys(params, ['digest']); return this.enableMigration(params, actor, skipped);
        case 'approve_library_change': keys(params, ['planId', 'digest']); return this.approve(params, actor);
        case 'assign_legacy': return this.assignLegacy(params, actor, skipped);
        case 'list_library_plans':
          keys(params, []);
          return { plans: Object.values(this.state.plans).filter(saved => saved.plan.expiresAt > Date.now())
            .map(saved => this.publicPlan(saved.plan, saved.digest, saved.approved)) };
        case 'resolve_legacy': {
          keys(params, ['path', 'legacyDocId']);
          if (Object.hasOwn(params, 'path') === Object.hasOwn(params, 'legacyDocId')) fail('INVALID_ARGUMENT');
          if (Object.hasOwn(params, 'path')) {
            const key = pathKey(pdfPath(params.path));
            const paper = this.state.registry.papers.find(candidate => candidate.pathKey === key);
            if (!paper) fail('PAPER_NOT_FOUND');
            return this.publicPaper(this.rawPaper(paper.paperId));
          }
          const owner = this.aliasOwners()[legacyName(params.legacyDocId)];
          if (owner === null) fail('AMBIGUOUS_LEGACY_ID');
          if (!owner) fail('PAPER_NOT_FOUND');
          return this.publicPaper(this.rawPaper(owner));
        }
        case 'prt_list_papers':
        case 'prt_search_papers': {
          keys(params, ['query', 'folder', 'limit', 'cursor', 'includeRemoved']);
          const query = params.query ?? '';
          const limit = params.limit ?? 100;
          const folder = params.folder ?? '';
          const includeRemoved = params.includeRemoved ?? false;
          const maxResults = actor.localAdmin === true && actor.paperIds === '*' ? LIMIT : 500;
          if (typeof query !== 'string' || Buffer.byteLength(query) > 1000 || !Number.isInteger(limit) || limit < 1 || limit > maxResults
            || typeof includeRemoved !== 'boolean' || typeof folder !== 'string' || method === 'prt_search_papers' && !query) fail('INVALID_ARGUMENT');
          if (folder) pdfPath(folder + '/placeholder.pdf');
          const filters = digest({ libraryId: this.state.registry.libraryId, revision: this.state.registry.revision,
            scopeId: actor.scopeId, query: query.toLowerCase(), folder, includeRemoved });
          let offset = 0;
          if (params.cursor !== undefined) {
            const match = typeof params.cursor === 'string' && /^([a-f0-9]{64}):([0-9]{1,6})(?![\s\S])/.exec(params.cursor);
            if (!match || Number(match[2]) > LIMIT) fail('INVALID_ARGUMENT');
            if (match[1] !== filters) fail('CURSOR_STALE');
            offset = Number(match[2]);
          }
          const aliases = this.aliasOwners();
          const papers = this.state.registry.papers.filter(paper => hasScope(actor, paper.paperId)
            && (paper.status === 'active' || includeRemoved && this.state.removed[paper.paperId])
            && (!folder || pathKey(paper.path.split('/').slice(0, -1).join('/')) === pathKey(folder))
            && paper.path.toLowerCase().includes(query.toLowerCase()))
            .sort((a, b) => textCompare(a.path, b.path));
          const nextCursor = offset + limit < papers.length ? filters + ':' + (offset + limit) : null;
          return { libraryId: this.state.registry.libraryId, registryRevision: this.state.registry.revision,
            migrationEnabled: this.state.migration?.enabled === true, total: papers.length,
            papers: papers.slice(offset, offset + limit).map(paper => this.publicPaper(paper, aliases)),
            searchMode: 'path', scope: actor.paperIds === '*' ? 'library' : 'granted_papers',
            coverage: { matched: papers.length, returned: Math.max(0, Math.min(limit, papers.length - offset)),
              skipped: actor.paperIds === '*' ? skipped.length : null, complete: !skipped.length, truncated: !!nextCursor },
            nextCursor };
        }
        case 'prt_get_paper':
        case 'prt_list_notes':
        case 'prt_list_annotations': {
          keys(params, ['paperId', 'documentRevision']);
          authorize(actor, 'read', id(params.paperId));
          const paper = this.rawPaper(params.paperId);
          if (params.documentRevision !== undefined && params.documentRevision !== paper.documentRevision) fail('DOCUMENT_CHANGED');
          if (method === 'prt_get_paper') return this.publicPaper(paper);
          await this.ensureCodexMigration(actor, skipped);
          const { snapshot } = await this.prepareNotes(paper, actor);
          authorize(actor, 'read', paper.paperId);
          return method === 'prt_list_annotations' ? { ...snapshot, items: snapshot.items.filter(isAnnotation) } : snapshot;
        }
        case 'prt_plan_library_change': return this.plan(params, actor);
        case 'prt_apply_library_change': return this.applyChange(params, actor);
        default:
          if (NOTE_METHODS.has(method)) return this.noteMutation(method, params, actor, skipped);
          fail('METHOD_NOT_FOUND');
      }
    });
  }

  pinPdf(params, actor) {
    return this.run(async () => {
      keys(params, ['paperId', 'documentRevision']);
      authorize(actor, 'read', id(params.paperId));
      const requested = revision(params.documentRevision);
      // 已经取过的同一份文件（Range 请求会来几百次）跳过整库扫描：下面的
      // pinnedBytes 仍会 stat 一次身份戳，contentHash 也仍要对上，文件被换掉照样报错。
      let paper = this.pinned
        ? this.state.registry.papers.find((candidate) => candidate.paperId === params.paperId && candidate.status === 'active')
        : null;
      if (!paper || paper.documentRevision !== requested
        || this.pinned.target !== path.join(this.papers, pdfPath(paper.path))) {
        await this.scan();
        paper = this.rawPaper(params.paperId);
      }
      if (requested !== paper.documentRevision) fail('DOCUMENT_CHANGED');
      const target = path.join(this.papers, pdfPath(paper.path));
      const verified = await this.pinnedBytes(target);
      if ('sha256:' + verified.hash !== paper.contentHash) {
        this.pinned = null;
        fail('DOCUMENT_CHANGED');
      }
      authorize(actor, 'read', paper.paperId);
      return { paper: this.publicPaper(paper), bytes: verified.bytes };
    });
  }

  /**
   * 已校验的 PDF 字节，只留最近一份。/api/pdf 的 Range 请求一次打开要来几百次，
   * 每次都重读 + 重算整份 SHA-256 的话，上百 MB 的书要卡上一分钟。
   * 身份戳（文件 ID / 长度 / 修改时间）没变就复用，变了才整份重读。
   */
  async pinnedBytes(target) {
    const saved = this.pinned?.target === target ? this.pinned : null;
    if (saved) {
      const probe = new Map([[target, { hash: saved.hash, stamp: saved.stamp, fileId: saved.fileId }]]);
      const fresh = await readVerified(target, MAX_PDF, { keep: false, pdf: true, cache: probe });
      if (fresh.stamp === saved.stamp && fresh.hash === saved.hash) return { ...fresh, bytes: saved.bytes };
    }
    this.pinned = null;
    const verified = await readVerified(target, MAX_PDF, { keep: true, pdf: true });
    this.pinned = { target, hash: verified.hash, stamp: verified.stamp, fileId: verified.fileId, bytes: verified.bytes };
    return verified;
  }

  legacyNotes(params, actor) {
    localAdmin(actor);
    return this.run(async () => {
      localAdmin(actor);
      keys(params, ['legacyDocId', 'paperId', 'action', 'items']);
      const alias = legacyName(params.legacyDocId);
      const { action } = params;
      if (!['read', 'write', 'delete'].includes(action)) fail('INVALID_ARGUMENT');
      const migration = this.state.migration;
      if (migration?.enabled) {
        const aliases = this.aliasOwners();
        const paperId = params.paperId || aliases[alias];
        if (paperId) {
          if (action !== 'read') fail('ENTITY_WRITE_REQUIRED');
          await this.scan();
          return (await this.prepareNotes(this.rawPaper(paperId), actor)).snapshot;
        }
        if (Object.hasOwn(aliases, alias)) fail('AMBIGUOUS_LEGACY_ID');
      } else {
        if (params.paperId) fail('MIGRATION_REQUIRED');
        if (migration && action !== 'read') fail('MIGRATION_PENDING');
      }
      const file = path.join(this.data, 'notes-' + alias + '.json');
      if (action === 'read') {
        try { return { items: (await readJson(file)).value }; }
        catch (error) { if (error.code === 'ENOENT') return { items: [] }; throw error; }
      }
      const check = () => localAdmin(actor);
      if (action === 'write') {
        if (!Array.isArray(params.items)) fail('INVALID_ARGUMENT');
        await writeJson(file, params.items, check);
      } else {
        const chain = await directory(this.data);
        const existing = await optionalMetadata(file);
        if (existing) {
          regular(existing, MAX_JSON);
          await validateChain(chain);
          check();
          await fs.unlink(file);
        }
      }
      return { ok: true };
    });
  }
}

module.exports = { IntegrationLibrary, LibraryError, lockLibrary };

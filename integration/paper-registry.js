'use strict';

/** Pure identity rules for the future operation service. Not a scanner, storage
 * layer, migration executor, or authorization boundary. A trusted scanner must
 * verify PDF identity/content, links/reparse points and filesystem leases, and
 * supply platform-canonical pathKey values. Production does not load this file.
 * The coordinator must persist a successful result using a cross-process CAS.
 */
const MAX = Number.MAX_SAFE_INTEGER;
const LIMIT = 20000;
const PAPER_ID = /^paper_[0-9a-f]{32}$/;
const LIBRARY_ID = /^lib_[0-9a-f]{32}$/;
const HASH = /^sha256:[0-9a-f]{64}$/;
const REVISION = /^rev_([1-9][0-9]*)$/;
const has = (value, key) => Object.hasOwn(value, key);
const object = value => !!value && typeof value === 'object' && !Array.isArray(value)
  && [null, Object.prototype].includes(Object.getPrototypeOf(value));
const integer = value => Number.isSafeInteger(value) && value >= 0;
const clone = value => JSON.parse(JSON.stringify(value));
function fail(code) { throw Object.assign(new Error(code), { registryCode: code }); }
function keys(value, allowed) {
  if (!object(value) || Object.keys(value).some(key => !allowed.includes(key))) fail('INVALID_ARGUMENT');
}
function string(value, max = 1000) {
  return typeof value === 'string' && value.length > 0 && Buffer.byteLength(value, 'utf8') <= max
    && !/[\u0000-\u001f\u007f]/.test(value)
    && [...value].every(char => char.codePointAt(0) < 0xd800 || char.codePointAt(0) > 0xdfff);
}
function identifier(value, pattern) { if (typeof value !== 'string' || pattern.exec(value)?.[0] !== value) fail('INVALID_ARGUMENT'); }
function legacy(value) { if (!string(value, 256) || /[\\/:]/.test(value)) fail('INVALID_ARGUMENT'); }
function location(value) {
  if (!string(value, 4096) || /[\\:]/.test(value) || value.startsWith('/') || value.endsWith('/')) fail('INVALID_ARGUMENT');
  if (value.split('/').some(part => !part || part === '.' || part === '..')) fail('INVALID_ARGUMENT');
}
function revision(value) {
  const match = typeof value === 'string' && REVISION.exec(value);
  if (!match || match[0] !== value || !integer(Number(match[1])) || Number(match[1]) < 1) fail('INVALID_ARGUMENT');
  return Number(match[1]);
}
function next(value) { if (!integer(value) || value === MAX) fail('REVISION_EXHAUSTED'); return value + 1; }
function aliasList(value) {
  if (!Array.isArray(value) || !value.length || value.length > LIMIT || new Set(value).size !== value.length) fail('INVALID_ARGUMENT');
  value.forEach(legacy);
}
function validate(snapshot) {
  keys(snapshot, ['schemaVersion', 'libraryId', 'revision', 'papers']);
  if (snapshot.schemaVersion !== 1 || !integer(snapshot.revision) || !Array.isArray(snapshot.papers) || snapshot.papers.length > LIMIT) fail('INVALID_ARGUMENT');
  identifier(snapshot.libraryId, LIBRARY_ID);
  const ids = new Set(), paths = new Set();
  for (const paper of snapshot.papers) {
    keys(paper, ['paperId', 'path', 'pathKey', 'legacyDocIds', 'contentHash', 'documentRevision', 'locationRevision', 'status']);
    identifier(paper.paperId, PAPER_ID); identifier(paper.contentHash, HASH);
    location(paper.path); location(paper.pathKey); aliasList(paper.legacyDocIds); revision(paper.documentRevision);
    if (!integer(paper.locationRevision) || paper.locationRevision < 1 || !['active', 'missing', 'needs_reconciliation'].includes(paper.status)
      || ids.has(paper.paperId) || paths.has(paper.pathKey)) fail('INVALID_ARGUMENT');
    ids.add(paper.paperId); paths.add(paper.pathKey);
  }
}
function expected(snapshot, command) {
  if (!integer(command.expectedRegistryRevision)) fail('INVALID_ARGUMENT');
  if (snapshot.revision !== command.expectedRegistryRevision) fail('REVISION_CONFLICT');
}
function aliases(snapshot, id) { return snapshot.papers.filter(paper => paper.legacyDocIds.includes(id)); }
function active(paper) {
  if (!paper) fail('PAPER_NOT_FOUND');
  if (paper.status !== 'active') fail('NEEDS_RECONCILIATION');
  return paper;
}
function resultPaper(snapshot, paper) {
  return { paper: clone(paper), legacyAmbiguous: paper.legacyDocIds.some(id => aliases(snapshot, id).length !== 1) };
}

/** JSON in/out contract shared with integration_registry.rs. Inputs are never
 * mutated. Invalid/incomplete scans cannot clear the registry. Caller-generated
 * newPaperId values are required for unknown paths; hashes never assign identity.
 */
function executeRegistryCommand(snapshot, command) {
  try {
    if (!object(command) || typeof command.type !== 'string') fail('INVALID_ARGUMENT');
    if (command.type === 'init') {
      keys(command, ['type', 'libraryId']); identifier(command.libraryId, LIBRARY_ID);
      if (snapshot !== null) fail('ALREADY_INITIALIZED');
      return { ok: true, registry: { schemaVersion: 1, libraryId: command.libraryId, revision: 0, papers: [] }, result: { changed: true } };
    }
    validate(snapshot);
    const registry = clone(snapshot);
    let result;
    if (command.type === 'reconcile') {
      keys(command, ['type', 'expectedRegistryRevision', 'complete', 'entries']); expected(snapshot, command);
      if (command.complete !== true) fail('PARTIAL_SCAN');
      if (!Array.isArray(command.entries) || command.entries.length > LIMIT) fail('INVALID_ARGUMENT');
      const seen = new Set(), ids = new Set(registry.papers.map(p => p.paperId));
      const changedPapers = [], missingPapers = [], addedPapers = [];
      for (const entry of command.entries) {
        keys(entry, ['path', 'pathKey', 'legacyDocId', 'contentHash', 'newPaperId']);
        location(entry.path); location(entry.pathKey); legacy(entry.legacyDocId); identifier(entry.contentHash, HASH);
        if (seen.has(entry.pathKey)) fail('DUPLICATE_PATH');
        seen.add(entry.pathKey);
        let paper = registry.papers.find(p => p.pathKey === entry.pathKey);
        if (paper) {
          if (has(entry, 'newPaperId') && entry.newPaperId !== paper.paperId) fail('IDENTITY_CONFLICT');
          const before = JSON.stringify(paper);
          if (paper.path !== entry.path) { paper.path = entry.path; paper.locationRevision = next(paper.locationRevision); }
          if (!paper.legacyDocIds.includes(entry.legacyDocId)) paper.legacyDocIds.push(entry.legacyDocId);
          if (paper.contentHash !== entry.contentHash) {
            paper.contentHash = entry.contentHash;
            paper.documentRevision = `rev_${next(revision(paper.documentRevision))}`;
          }
          if (paper.status === 'missing') { paper.status = 'needs_reconciliation'; paper.locationRevision = next(paper.locationRevision); }
          if (before !== JSON.stringify(paper)) changedPapers.push(paper.paperId);
        } else {
          identifier(entry.newPaperId, PAPER_ID);
          if (ids.has(entry.newPaperId)) fail('IDENTITY_CONFLICT');
          ids.add(entry.newPaperId);
          paper = { paperId: entry.newPaperId, path: entry.path, pathKey: entry.pathKey, legacyDocIds: [entry.legacyDocId],
            contentHash: entry.contentHash, documentRevision: 'rev_1', locationRevision: 1, status: 'active' };
          registry.papers.push(paper); addedPapers.push(paper.paperId);
        }
      }
      if (registry.papers.length > LIMIT) fail('CAPACITY_EXCEEDED');
      for (const paper of registry.papers) {
        if (!seen.has(paper.pathKey) && paper.status !== 'missing') {
          paper.status = 'missing'; paper.locationRevision = next(paper.locationRevision); missingPapers.push(paper.paperId);
        }
      }
      const changed = addedPapers.length + changedPapers.length + missingPapers.length > 0;
      if (changed) registry.revision = next(registry.revision);
      registry.papers.sort((a, b) => a.paperId < b.paperId ? -1 : a.paperId > b.paperId ? 1 : 0);
      result = { changed, addedPapers: addedPapers.sort(), changedPapers: changedPapers.sort(), missingPapers: missingPapers.sort() };
    } else if (command.type === 'resolve') {
      keys(command, ['type', 'paperId', 'legacyDocId']);
      if (has(command, 'paperId') === has(command, 'legacyDocId')) fail('INVALID_ARGUMENT');
      let paper;
      if (has(command, 'paperId')) {
        identifier(command.paperId, PAPER_ID); paper = registry.papers.find(p => p.paperId === command.paperId);
      } else {
        legacy(command.legacyDocId);
        const candidates = aliases(registry, command.legacyDocId);
        if (candidates.length > 1) fail('AMBIGUOUS_LEGACY_ID');
        paper = candidates[0];
      }
      result = resultPaper(registry, active(paper));
    } else if (command.type === 'move') {
      keys(command, ['type', 'expectedRegistryRevision', 'paperId', 'expectedDocumentRevision', 'expectedLocationRevision', 'path', 'pathKey', 'legacyDocId']);
      expected(snapshot, command); identifier(command.paperId, PAPER_ID); revision(command.expectedDocumentRevision);
      location(command.path); location(command.pathKey); legacy(command.legacyDocId);
      if (!integer(command.expectedLocationRevision) || command.expectedLocationRevision < 1) fail('INVALID_ARGUMENT');
      const paper = active(registry.papers.find(p => p.paperId === command.paperId));
      if (paper.documentRevision !== command.expectedDocumentRevision) fail('DOCUMENT_CHANGED');
      if (paper.locationRevision !== command.expectedLocationRevision) fail('LOCATION_CONFLICT');
      if (registry.papers.some(p => p.paperId !== paper.paperId && p.pathKey === command.pathKey)) fail('PATH_CONFLICT');
      const changed = paper.path !== command.path || paper.pathKey !== command.pathKey || !paper.legacyDocIds.includes(command.legacyDocId);
      if (changed) {
        paper.path = command.path; paper.pathKey = command.pathKey;
        if (!paper.legacyDocIds.includes(command.legacyDocId)) paper.legacyDocIds.push(command.legacyDocId);
        paper.locationRevision = next(paper.locationRevision); registry.revision = next(registry.revision);
      }
      result = { changed, ...resultPaper(registry, paper) };
    } else if (command.type === 'migrationPlan') {
      keys(command, ['type', 'legacyDocIds']);
      if (!Array.isArray(command.legacyDocIds) || command.legacyDocIds.length > LIMIT || new Set(command.legacyDocIds).size !== command.legacyDocIds.length) fail('INVALID_ARGUMENT');
      const entries = command.legacyDocIds.map(id => {
        legacy(id); const candidates = aliases(registry, id);
        const status = !candidates.length ? 'unresolved' : candidates.length === 1 && candidates[0].status === 'active' ? 'mapped' : 'needs_reconciliation';
        const entry = { legacyDocId: id, status, candidatePaperIds: candidates.map(p => p.paperId).sort() };
        if (status === 'mapped') entry.paperId = candidates[0].paperId;
        return entry;
      });
      result = { entries, canEnableLegacyWrites: entries.every(entry => entry.status === 'mapped') };
    } else fail('INVALID_ARGUMENT');
    return { ok: true, registry, result };
  } catch (error) {
    if (!error.registryCode) throw error;
    return { ok: false, error: { code: error.registryCode, message: error.registryCode } };
  }
}

module.exports = { executeRegistryCommand };

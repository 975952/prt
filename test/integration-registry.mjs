/** Pure identity contract. Synthetic manifests only: never reads user PDFs or
 * app storage. --emit-fixtures explicitly regenerates the shared Rust vectors.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
const { executeRegistryCommand: run } = createRequire(import.meta.url)('../integration/paper-registry.js');

const libraryId = 'lib_' + '0'.repeat(32);
const id1 = 'paper_' + '1'.repeat(32), id2 = 'paper_' + '2'.repeat(32), id3 = 'paper_' + '3'.repeat(32);
const hash1 = 'sha256:' + 'a'.repeat(64), hash2 = 'sha256:' + 'b'.repeat(64);
const paper = (extra = {}) => ({ paperId: id1, path: 'A/Paper.pdf', pathKey: 'a/paper.pdf', legacyDocIds: ['Paper-111111'],
  contentHash: hash1, documentRevision: 'rev_1', locationRevision: 1, status: 'active', ...extra });
const registry = (papers = [], revision = 0) => ({ schemaVersion: 1, libraryId, revision, papers });
const entry = (extra = {}) => ({ path: 'A/Paper.pdf', pathKey: 'a/paper.pdf', legacyDocId: 'Paper-111111', contentHash: hash1, ...extra });
const empty = registry(), one = registry([paper()], 1);
const duplicate = registry([paper(), paper({ paperId: id2, path: 'B/Paper.pdf', pathKey: 'b/paper.pdf' })], 2);
const missing = registry([paper({ status: 'missing', locationRevision: 2 })], 2);
const moved = registry([paper({ path: 'C/Renamed.pdf', pathKey: 'c/renamed.pdf', legacyDocIds: ['Paper-111111', 'Renamed-222222'], locationRevision: 2 })], 2);
const commandMove = { type: 'move', expectedRegistryRevision: 1, paperId: id1, expectedDocumentRevision: 'rev_1', expectedLocationRevision: 1,
  path: 'C/Renamed.pdf', pathKey: 'c/renamed.pdf', legacyDocId: 'Renamed-222222' };
const success = (registry, result) => ({ ok: true, registry, result });
const error = code => ({ ok: false, error: { code, message: code } });
const scanResult = (addedPapers = [], changedPapers = [], missingPapers = [], changed = true) => ({ changed, addedPapers, changedPapers, missingPapers });
const cases = [
  { name: 'initialize stable library identity', snapshot: null, command: { type: 'init', libraryId }, expected: success(empty, { changed: true }) },
  { name: 'do not overwrite initialized registry', snapshot: one, command: { type: 'init', libraryId }, expected: error('ALREADY_INITIALIZED') },
  { name: 'first trusted manifest assigns explicit ID', snapshot: empty,
    command: { type: 'reconcile', expectedRegistryRevision: 0, complete: true, entries: [entry({ newPaperId: id1 })] },
    expected: success(one, scanResult([id1])) },
  { name: 'unchanged rescan is a no-op', snapshot: one,
    command: { type: 'reconcile', expectedRegistryRevision: 1, complete: true, entries: [entry()] },
    expected: success(one, scanResult([], [], [], false)) },
  { name: 'same bytes and name in two folders retain separate identities', snapshot: one,
    command: { type: 'reconcile', expectedRegistryRevision: 1, complete: true, entries: [entry(), entry({ path: 'B/Paper.pdf', pathKey: 'b/paper.pdf', newPaperId: id2 })] },
    expected: success(duplicate, scanResult([id2])) },
  { name: 'ambiguous legacy identifier cannot resolve to first match', snapshot: duplicate,
    command: { type: 'resolve', legacyDocId: 'Paper-111111' }, expected: error('AMBIGUOUS_LEGACY_ID') },
  { name: 'explicit ID exposes legacy ambiguity without guessing ownership', snapshot: duplicate,
    command: { type: 'resolve', paperId: id1 }, expected: success(duplicate, { paper: paper(), legacyAmbiguous: true }) },
  { name: 'legacy migration never copies ambiguous metadata to both papers', snapshot: duplicate,
    command: { type: 'migrationPlan', legacyDocIds: ['Paper-111111', 'Unknown-333333'] },
    expected: success(duplicate, { entries: [
      { legacyDocId: 'Paper-111111', status: 'needs_reconciliation', candidatePaperIds: [id1, id2] },
      { legacyDocId: 'Unknown-333333', status: 'unresolved', candidatePaperIds: [] },
    ], canEnableLegacyWrites: false }) },
  { name: 'unique legacy metadata receives a plan only', snapshot: one,
    command: { type: 'migrationPlan', legacyDocIds: ['Paper-111111'] },
    expected: success(one, { entries: [{ legacyDocId: 'Paper-111111', status: 'mapped', candidatePaperIds: [id1], paperId: id1 }], canEnableLegacyWrites: true }) },
  { name: 'content replacement invalidates old evidence version', snapshot: one,
    command: { type: 'reconcile', expectedRegistryRevision: 1, complete: true, entries: [entry({ contentHash: hash2 })] },
    expected: success(registry([paper({ contentHash: hash2, documentRevision: 'rev_2' })], 2), scanResult([], [id1])) },
  { name: 'restoring old bytes still advances content incarnation', snapshot: registry([paper({ contentHash: hash2, documentRevision: 'rev_2' })], 2),
    command: { type: 'reconcile', expectedRegistryRevision: 2, complete: true, entries: [entry()] },
    expected: success(registry([paper({ documentRevision: 'rev_3' })], 3), scanResult([], [id1])) },
  { name: 'explicit move preserves identity content and old alias', snapshot: one, command: commandMove,
    expected: success(moved, { changed: true, paper: moved.papers[0], legacyAmbiguous: false }) },
  { name: 'old deep link follows explicitly moved paper', snapshot: moved, command: { type: 'resolve', legacyDocId: 'Paper-111111' },
    expected: success(moved, { paper: moved.papers[0], legacyAmbiguous: false }) },
  { name: 'stale content version blocks move', snapshot: one, command: { ...commandMove, expectedDocumentRevision: 'rev_2' }, expected: error('DOCUMENT_CHANGED') },
  { name: 'stale location version blocks move', snapshot: one, command: { ...commandMove, expectedLocationRevision: 2 }, expected: error('LOCATION_CONFLICT') },
  { name: 'stale registry snapshot blocks move', snapshot: one, command: { ...commandMove, expectedRegistryRevision: 0 }, expected: error('REVISION_CONFLICT') },
  { name: 'stale registry snapshot blocks scan', snapshot: one,
    command: { type: 'reconcile', expectedRegistryRevision: 0, complete: true, entries: [] }, expected: error('REVISION_CONFLICT') },
  { name: 'target collision never overwrites another identity', snapshot: duplicate,
    command: { ...commandMove, expectedRegistryRevision: 2, path: 'B/Paper.pdf', pathKey: 'b/paper.pdf' }, expected: error('PATH_CONFLICT') },
  { name: 'partial scan cannot mark unscanned papers missing', snapshot: one,
    command: { type: 'reconcile', expectedRegistryRevision: 1, complete: false, entries: [] }, expected: error('PARTIAL_SCAN') },
  { name: 'missing paper keeps identity and aliases for reconciliation', snapshot: one,
    command: { type: 'reconcile', expectedRegistryRevision: 1, complete: true, entries: [] }, expected: success(missing, scanResult([], [], [id1])) },
  { name: 'missing source cannot be resolved as an active PDF', snapshot: missing,
    command: { type: 'resolve', paperId: id1 }, expected: error('NEEDS_RECONCILIATION') },
  { name: 'unknown external rename never inherits old ID by hash', snapshot: one,
    command: { type: 'reconcile', expectedRegistryRevision: 1, complete: true,
      entries: [entry({ path: 'C/Renamed.pdf', pathKey: 'c/renamed.pdf', legacyDocId: 'Renamed-222222', newPaperId: id2 })] },
    expected: success(registry([missing.papers[0], paper({ paperId: id2, path: 'C/Renamed.pdf', pathKey: 'c/renamed.pdf', legacyDocIds: ['Renamed-222222'] })], 2), scanResult([id2], [], [id1])) },
  { name: 'reappearing path does not silently revive old associations', snapshot: missing,
    command: { type: 'reconcile', expectedRegistryRevision: 2, complete: true, entries: [entry()] },
    expected: success(registry([paper({ status: 'needs_reconciliation', locationRevision: 3 })], 3), scanResult([], [id1])) },
  { name: 'missing identity still participates in legacy collision check', snapshot: registry([missing.papers[0], duplicate.papers[1]], 3),
    command: { type: 'resolve', legacyDocId: 'Paper-111111' }, expected: error('AMBIGUOUS_LEGACY_ID') },
  { name: 'caller cannot replace known paper identity', snapshot: one,
    command: { type: 'reconcile', expectedRegistryRevision: 1, complete: true, entries: [entry({ newPaperId: id2 })] }, expected: error('IDENTITY_CONFLICT') },
  { name: 'new identity cannot reuse a missing ID', snapshot: missing,
    command: { type: 'reconcile', expectedRegistryRevision: 2, complete: true, entries: [entry({ path: 'B/Paper.pdf', pathKey: 'b/paper.pdf', newPaperId: id1 })] }, expected: error('IDENTITY_CONFLICT') },
  { name: 'scanner must explicitly allocate an ID for a new path', snapshot: empty,
    command: { type: 'reconcile', expectedRegistryRevision: 0, complete: true, entries: [entry()] }, expected: error('INVALID_ARGUMENT') },
  { name: 'duplicate canonical paths reject entire manifest', snapshot: empty,
    command: { type: 'reconcile', expectedRegistryRevision: 0, complete: true, entries: [entry({ newPaperId: id1 }), entry({ path: 'a/PAPER.pdf', newPaperId: id2 })] }, expected: error('DUPLICATE_PATH') },
  { name: 'syntactic traversal rejected before future scanner integration', snapshot: one,
    command: { ...commandMove, path: '../outside.pdf' }, expected: error('INVALID_ARGUMENT') },
  { name: 'alternate data stream rejected', snapshot: one,
    command: { ...commandMove, path: 'C/Paper.pdf:stream' }, expected: error('INVALID_ARGUMENT') },
  { name: 'revision exhaustion cannot wrap into a valid old snapshot', snapshot: registry([paper()], Number.MAX_SAFE_INTEGER),
    command: { ...commandMove, expectedRegistryRevision: Number.MAX_SAFE_INTEGER }, expected: error('REVISION_EXHAUSTED') },
  { name: 'legacy filename is not a new paper ID', snapshot: one,
    command: { type: 'resolve', paperId: 'Paper-111111' }, expected: error('INVALID_ARGUMENT') },
  { name: 'unknown explicit paper ID is not guessed from content', snapshot: one,
    command: { type: 'resolve', paperId: id3 }, expected: error('PAPER_NOT_FOUND') },
  { name: 'unknown command properties fail closed', snapshot: one,
    command: { type: 'resolve', paperId: id1, approved: true }, expected: error('INVALID_ARGUMENT') },
  { name: 'identifier cannot hide trailing line breaks', snapshot: one,
    command: { type: 'resolve', paperId: id1 + '\n' }, expected: error('INVALID_ARGUMENT') },
  { name: 'library identifier cannot hide trailing line breaks', snapshot: null,
    command: { type: 'init', libraryId: libraryId + '\n' }, expected: error('INVALID_ARGUMENT') },
  { name: 'revision cannot hide trailing line breaks', snapshot: one,
    command: { ...commandMove, expectedDocumentRevision: 'rev_1\n' }, expected: error('INVALID_ARGUMENT') },
  { name: 'Unicode paths and aliases have the same UTF8 byte boundary', snapshot: empty,
    command: { type: 'reconcile', expectedRegistryRevision: 0, complete: true, entries: [entry({ path: '论文/模型.pdf', pathKey: '论文/模型.pdf', legacyDocId: '模型-123456', newPaperId: id1 })] },
    expected: success(registry([paper({ path: '论文/模型.pdf', pathKey: '论文/模型.pdf', legacyDocIds: ['模型-123456'] })], 1), scanResult([id1])) },
  { name: 'well-formed emoji paths and aliases survive both runtimes', snapshot: empty,
    command: { type: 'reconcile', expectedRegistryRevision: 0, complete: true, entries: [entry({ path: '论文🙂/模型📄.pdf', pathKey: '论文🙂/模型📄.pdf', legacyDocId: '模型🙂-123456', newPaperId: id1 })] },
    expected: success(registry([paper({ path: '论文🙂/模型📄.pdf', pathKey: '论文🙂/模型📄.pdf', legacyDocIds: ['模型🙂-123456'] })], 1), scanResult([id1])) },
  { name: 'registry rejects duplicate stored identities', snapshot: registry([paper(), paper({ path: 'B/Paper.pdf', pathKey: 'b/paper.pdf' })], 1),
    command: { type: 'resolve', paperId: id1 }, expected: error('INVALID_ARGUMENT') },
  { name: 'missing papers cannot produce an executable legacy migration', snapshot: missing,
    command: { type: 'migrationPlan', legacyDocIds: ['Paper-111111'] }, expected: success(missing, {
      entries: [{ legacyDocId: 'Paper-111111', status: 'needs_reconciliation', candidatePaperIds: [id1] }], canEnableLegacyWrites: false,
    }) },
];

for (const [label, suffix] of [['LF', '\n'], ['CR', '\r'], ['CRLF', '\r\n'], ['LS', '\u2028'], ['PS', '\u2029']]) {
  for (const [field, snapshot, command] of [
    ['paperId', one, { type: 'resolve', paperId: id1 + suffix }],
    ['libraryId', null, { type: 'init', libraryId: libraryId + suffix }],
    ['documentRevision', one, { ...commandMove, expectedDocumentRevision: 'rev_1' + suffix }],
    ['contentHash', one, { type: 'reconcile', expectedRegistryRevision: 1, complete: true, entries: [entry({ contentHash: hash1 + suffix })] }],
  ]) cases.push({ name: `${field} rejects trailing ${label}`, snapshot, command, expected: error('INVALID_ARGUMENT') });
}

for (const test of cases) {
  const snapshotBefore = structuredClone(test.snapshot), commandBefore = structuredClone(test.command);
  assert.deepEqual(run(test.snapshot, test.command), test.expected, test.name);
  assert.deepEqual(test.snapshot, snapshotBefore, `${test.name}: snapshot immutable`);
  assert.deepEqual(test.command, commandBefore, `${test.name}: command immutable`);
}
// JSON.parse permits lone UTF16 surrogates in JavaScript; Rust's JSON decoder
// rejects them before a Value reaches the engine. Keep these outside the shared
// JSON fixture, which must itself remain decodable by both runtimes.
let malformedUnicodeCases = 0;
for (const invalid of ['\ud800', '\udfff']) {
  for (const field of ['path', 'pathKey', 'legacyDocId']) {
    const command = { type: 'reconcile', expectedRegistryRevision: 0, complete: true,
      entries: [entry({ newPaperId: id1, [field]: invalid + (field === 'legacyDocId' ? '-123456' : '.pdf') })] };
    assert.deepEqual(run(empty, JSON.parse(JSON.stringify(command))), error('INVALID_ARGUMENT'), `${field}: malformed UTF16 rejected`);
    malformedUnicodeCases++;
  }
}
const fixturesPath = new URL('./fixtures/integration-registry.json', import.meta.url);
if (process.argv.includes('--emit-fixtures')) fs.writeFileSync(fixturesPath, JSON.stringify(cases, null, 2) + '\n', 'utf8');
assert.deepEqual(JSON.parse(fs.readFileSync(fixturesPath, 'utf8')), cases, 'shared Rust fixture vectors match independent assertions');
console.log(`PASS ${cases.length} registry contracts and ${malformedUnicodeCases} malformed Unicode rejections; immutable inputs and explicit migration plans`);

if (process.argv.includes('--rust')) {
  // Build only this pure module in an isolated crate. Never starts the desktop
  // application or links the new engine into production routes.
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'prt-registry-contract-'));
  try {
    fs.mkdirSync(path.join(scratch, 'src'));
    fs.writeFileSync(path.join(scratch, 'Cargo.toml'), '[package]\nname="prt-registry-contract"\nversion="0.0.0"\nedition="2021"\n[dependencies]\nserde_json={version="1",features=["preserve_order","float_roundtrip"]}\n', 'utf8');
    const rustSource = fileURLToPath(new URL('../desktop/src/integration_registry.rs', import.meta.url)).replaceAll('\\', '/');
    fs.writeFileSync(path.join(scratch, 'src/main.rs'), `#[path = ${JSON.stringify(rustSource)}]\nmod integration_registry;\nuse std::io::{self,BufRead};\nfn main(){ for line in io::stdin().lock().lines(){ let value:serde_json::Value=serde_json::from_str(&line.unwrap()).unwrap(); println!("{}",integration_registry::execute_registry_command(&value["snapshot"],&value["command"])); } }\n`, 'utf8');
    for (const action of ['test', 'run']) {
      const result = spawnSync('cargo', [action, '--offline', '--quiet', '--manifest-path', path.join(scratch, 'Cargo.toml')], {
        encoding: 'utf8', windowsHide: true, timeout: 120000, maxBuffer: 8 * 1024 * 1024,
        env: { ...process.env, CARGO_TARGET_DIR: path.join(scratch, 'target') },
        ...(action === 'run' ? { input: cases.map(test => JSON.stringify(test)).join('\n') + '\n' } : {}),
      });
      assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
      if (action === 'run') {
        const outputs = result.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
        assert.equal(outputs.length, cases.length);
        outputs.forEach((output, index) => assert.deepEqual(output, cases[index].expected, `Rust parity: ${cases[index].name}`));
      }
    }
    console.log(`PASS ${cases.length} Rust/Node JSON results and native Rust contract test`);
  } finally {
    // Only the freshly allocated, task-specific temporary crate is removed.
    assert.equal(path.dirname(scratch), os.tmpdir());
    assert(path.basename(scratch).startsWith('prt-registry-contract-'));
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

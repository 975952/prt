/** Isolated phase-one note-store checks. No user library or server is opened. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { NoteStore } = require('../integration/note-store.js');
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'prt-integration-notes-'));
const paperId = 'paper_test';
const documentRevision = 'sha256:test1';
const scope = { scopeId: 'scope_user', paperIds: [paperId], capabilities: ['notes:read', 'notes:write'], expiresAt: Number.MAX_SAFE_INTEGER };
const other = { ...scope, scopeId: 'scope_agent' };
const note = (id, text = '正文与笔记') => ({ id, page: 2, rects: [{ x: 0.000001, y: 0.2, w: 0.3, h: 0.1 }], text, note: '保存证据', ts: 1700000000000 });
const req = (action, noteId, operationId, extra = {}) => ({ operationId, documentRevision, action, noteId, ...extra });
const initialize = store => store.initialize({ paperId, documentRevision }, scope);
const expectCode = (promise, code) => assert.rejects(promise, e => e.code === code, code);
let groups = 0;
function pass(label) { groups++; console.log('PASS ' + label); }

try {
  const storePath = path.join(root, 'primary');
  const store = new NoteStore(storePath);
  await expectCode(store.read(paperId, scope), 'NOT_INITIALIZED');
  await assert.rejects(fs.stat(storePath), e => e.code === 'ENOENT');
  const legacy = note('legacy');
  const source = JSON.stringify([legacy]);
  const sourceFile = path.join(root, 'legacy-original.json');
  await fs.writeFile(sourceFile, source, 'utf8');
  const imported = await store.initialize({ paperId, documentRevision, legacyItems: JSON.parse(source) }, scope);
  assert.equal(imported.items[0].revision, 1);
  assert.equal(await fs.readFile(sourceFile, 'utf8'), source);
  await expectCode(initialize(store), 'ALREADY_INITIALIZED');
  pass('explicit legacy import preserves original content; reads never initialize storage');

  const peer = new NoteStore(storePath);
  await Promise.all(Array.from({ length: 24 }, (_, i) => (i % 2 ? store : peer).apply(paperId,
    req('create', 'note' + i, 'create' + i, { item: note('note' + i) }), i % 2 ? scope : other)));
  assert.equal((await store.read(paperId, scope)).items.length, 25);
  const updates = await Promise.allSettled([
    store.apply(paperId, req('update', 'note1', 'race1', { expectedRevision: 1, item: note('note1', 'user') }), scope),
    peer.apply(paperId, req('update', 'note1', 'race2', { expectedRevision: 1, item: note('note1', 'agent') }), other),
  ]);
  assert.equal(updates.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal(updates.find(x => x.status === 'rejected').reason.code, 'REVISION_CONFLICT');
  pass('concurrent distinct creates all survive; competing updates return one revision conflict');

  const originalReq = req('create', 'retry', 'repeat', { item: note('retry') });
  const original = await store.apply(paperId, originalReq, scope);
  assert.deepEqual(await peer.apply(paperId, { ...originalReq, item: { ...originalReq.item } }, scope), original);
  await expectCode(store.apply(paperId, { ...originalReq, item: note('retry', 'changed') }, scope), 'OPERATION_MISMATCH');
  await expectCode(store.getOperation(paperId, 'repeat', other), 'OPERATION_NOT_FOUND');
  await expectCode(store.apply(paperId, req('update', 'retry', 'content_change', { documentRevision: 'sha256:wrong', expectedRevision: 1, item: note('retry') }), scope), 'DOCUMENT_CHANGED');
  assert.deepEqual(await new NoteStore(storePath).getOperation(paperId, 'repeat', scope), original);
  pass('retries and restart return the original receipt; changed arguments and document revisions fail');

  await store.apply(paperId, req('update', 'retry', 'later', { expectedRevision: 1, item: note('retry', 'new manual edit') }), other);
  await expectCode(store.apply(paperId, req('undo', 'retry', 'unsafe_undo', { expectedRevision: 2, targetOperationId: 'repeat' }), scope), 'REVISION_CONFLICT');
  const deletion = await store.apply(paperId, req('delete', 'retry', 'delete_retry', { expectedRevision: 2 }), scope);
  assert.equal(deletion.entity.deleted, true);
  assert(!(await store.read(paperId, scope)).items.some(x => x.id === 'retry'));
  const restored = await store.apply(paperId, req('undo', 'retry', 'restore_retry', { expectedRevision: 3, targetOperationId: 'delete_retry' }), scope);
  assert.equal(restored.entity.item.text, 'new manual edit');
  assert.equal(restored.entity.revision, 4);
  await expectCode(store.apply(paperId, req('create', 'retry', 'reuse_entity', { item: note('retry') }), scope), 'ENTITY_EXISTS');
  await store.apply(paperId, req('create', 'undo_created', 'new_note', { item: note('undo_created') }), scope);
  const undone = await store.apply(paperId, req('undo', 'undo_created', 'undo_new', { expectedRevision: 1, targetOperationId: 'new_note' }), scope);
  assert(undone.entity.deleted);
  await expectCode(store.apply(paperId, req('create', 'undo_created', 'reuse_tombstone', { item: note('undo_created') }), scope), 'ENTITY_EXISTS');
  pass('conditional undo preserves subsequent edits, restores deletions, and retains entity tombstones');

  const protectedFile = path.join(storePath, `notes-${paperId}.json`);
  const beforeFailure = await fs.readFile(protectedFile);
  const broken = new NoteStore(storePath, { fault(stage) { if (stage === 'afterTempSync') throw new Error('injected disk/rename failure'); } });
  const failureReq = req('create', 'failure', 'failure_op', { item: note('failure') });
  await expectCode(broken.apply(paperId, failureReq, scope), 'STORE_IO_ERROR');
  assert.deepEqual(await fs.readFile(protectedFile), beforeFailure);
  assert.equal((await fs.readdir(storePath)).filter(x => x.endsWith('.tmp')).length, 0);
  await expectCode(store.getOperation(paperId, 'failure_op', scope), 'OPERATION_NOT_FOUND');
  await store.apply(paperId, failureReq, scope);
  const lostReply = new NoteStore(storePath, { fault(stage) { if (stage === 'afterCommit') throw new Error('lost reply'); } });
  const lostReq = req('create', 'lost', 'lost_op', { item: note('lost') });
  await expectCode(lostReply.apply(paperId, lostReq, scope), 'RESULT_UNKNOWN');
  const received = await new NoteStore(storePath).apply(paperId, lostReq, scope);
  assert.equal(received.entity.item.id, 'lost');
  assert.equal((await store.read(paperId, scope)).items.filter(x => x.id === 'lost').length, 1);
  pass('injected pre-commit failure preserves the old snapshot; lost post-commit reply never duplicates a note');

  for (const [stage, exitCode] of [['afterTempSync', 73], ['afterCommit', 74]]) {
    const crashPath = path.join(root, stage);
    const crashStore = new NoteStore(crashPath); await initialize(crashStore);
    const crashReq = req('create', 'crashed', 'crash_op', { item: note('crashed') });
    const script = `const {NoteStore}=require(${JSON.stringify(path.resolve(import.meta.dirname, '../integration/note-store.js'))});
      new NoteStore(${JSON.stringify(crashPath)}, {fault(stage){if(stage===${JSON.stringify(stage)}) process.exit(${exitCode})}})
        .apply(${JSON.stringify(paperId)},${JSON.stringify(crashReq)},${JSON.stringify(scope)}).catch(e=>{console.error(e.code);process.exit(99)});`;
    const child = spawnSync(process.execPath, ['-e', script], { windowsHide: true, encoding: 'utf8', timeout: 10000 });
    assert.equal(child.status, exitCode, child.stderr);
    const afterRestart = new NoteStore(crashPath);
    assert.equal((await afterRestart.read(paperId, scope)).items.length, stage === 'afterCommit' ? 1 : 0);
    const first = await afterRestart.apply(paperId, crashReq, scope);
    const replayed = await afterRestart.apply(paperId, crashReq, scope);
    assert.deepEqual(first, replayed);
    assert.equal((await afterRestart.read(paperId, scope)).items.length, 1);
  }
  pass('real process exits on either side of rename recover to one coherent snapshot and one note');

  await expectCode(store.apply(paperId, req('create', 'blocked', 'blocked_op', { item: note('blocked') }), { ...scope, expiresAt: 0 }), 'PERMISSION_DENIED');
  await expectCode(store.read(paperId, { ...scope, paperIds: ['other_paper'] }), 'PERMISSION_DENIED');
  await expectCode(store.apply(paperId, req('create', 'blocked', 'blocked_op', { item: note('blocked') }), { ...scope, capabilities: ['notes:read'] }), 'PERMISSION_DENIED');
  const writeOnly = { ...scope, capabilities: ['notes:write'] };
  await expectCode(new NoteStore(path.join(root, 'write-only-init')).initialize({ paperId, documentRevision }, writeOnly), 'PERMISSION_DENIED');
  await expectCode(store.apply(paperId, req('create', 'blocked', 'blocked_op', { item: note('blocked') }), writeOnly), 'PERMISSION_DENIED');
  await expectCode(store.apply(paperId, req('update', 'retry', 'blocked_update', { expectedRevision: 4, item: note('retry') }), writeOnly), 'PERMISSION_DENIED');
  await expectCode(store.apply(paperId, req('delete', 'retry', 'blocked_delete', { expectedRevision: 4 }), writeOnly), 'PERMISSION_DENIED');
  await expectCode(store.apply(paperId, originalReq, writeOnly), 'PERMISSION_DENIED');
  let time = 1;
  const expiryRoot = path.join(root, 'expiry');
  const expiring = new NoteStore(expiryRoot, { now: () => time, fault(stage) { if (stage === 'afterTempSync' && time === 2) time = 10; } });
  const timedScope = { ...scope, expiresAt: 5 }; await expiring.initialize({ paperId, documentRevision }, timedScope);
  time = 2;
  await expectCode(expiring.apply(paperId, req('create', 'expired', 'expired_op', { item: note('expired') }), timedScope), 'PERMISSION_DENIED');
  assert.equal((await new NoteStore(expiryRoot).read(paperId, scope)).items.length, 0);
  pass('read/write scope checks and expiry are rechecked before the atomic commit');

  let postTime = 1, expireAfterCommit = false;
  const postPath = path.join(root, 'post-commit-expiry');
  const postStore = new NoteStore(postPath, { now: () => postTime, fault(stage) { if (stage === 'afterCommit' && expireAfterCommit) postTime = 10; } });
  await postStore.initialize({ paperId, documentRevision }, timedScope);
  expireAfterCommit = true;
  const committedReq = req('create', 'committed', 'committed_expired', { item: note('committed') });
  await expectCode(postStore.apply(paperId, committedReq, timedScope), 'COMMITTED_PERMISSION_DENIED');
  const reauthorized = new NoteStore(postPath);
  const committedReceipt = await reauthorized.getOperation(paperId, 'committed_expired', scope);
  assert.equal(committedReceipt.entity.item.id, 'committed');
  assert.deepEqual(await reauthorized.apply(paperId, committedReq, scope), committedReceipt);
  assert.equal((await reauthorized.read(paperId, scope)).items.length, 1);
  postTime = 1;
  const expiredInitPath = path.join(root, 'expired-initialization');
  const expiredInit = new NoteStore(expiredInitPath, { now: () => postTime, fault(stage) { if (stage === 'afterCommit') postTime = 10; } });
  await expectCode(expiredInit.initialize({ paperId, documentRevision, legacyItems: [note('imported')] }, timedScope), 'COMMITTED_PERMISSION_DENIED');
  assert.equal((await new NoteStore(expiredInitPath).read(paperId, scope)).items[0].id, 'imported');
  pass('post-commit expiry withholds data and reports saved status; reauthorization retrieves one existing commit');

  await expectCode(store.read('../escape', scope), 'INVALID_ARGUMENT');
  await expectCode(store.apply(paperId, req('create', 'bad', 'bad', { item: { ...note('bad'), unexpected: true } }), scope), 'INVALID_ARGUMENT');
  await expectCode(store.apply(paperId, req('create', 'bad', 'bad', { item: note('bad', '\ud800') }), scope), 'INVALID_ARGUMENT');
  await expectCode(store.apply(paperId, req('create', 'bad', 'bad', { item: { ...note('bad'), note: '\udc00' } }), scope), 'INVALID_ARGUMENT');
  const validUnicode = req('create', 'unicode', 'valid_unicode', { item: note('unicode', '中文与 emoji 😀 𐐀') });
  await store.apply(paperId, validUnicode, scope);
  await expectCode(store.apply(paperId, req('create', 'bad', 'bad', { item: { ...note('bad'), rects: [{ x: 1, y: 0, w: 1, h: 1 }] } }), scope), 'INVALID_ARGUMENT');
  for (const ending of ['\n', '\r', '\r\n', '\u2028', '\u2029']) {
    await expectCode(store.read(paperId + ending, scope), 'INVALID_ARGUMENT');
    await expectCode(store.read(paperId, { ...scope, scopeId: scope.scopeId + ending }), 'INVALID_ARGUMENT');
    await expectCode(store.read(paperId, { ...scope, paperIds: [paperId, paperId + ending] }), 'PERMISSION_DENIED');
    await expectCode(store.apply(paperId, req('create', 'bad', 'bad' + ending, { item: note('bad') }), scope), 'INVALID_ARGUMENT');
    await expectCode(store.apply(paperId, req('create', 'bad' + ending, 'bad', { item: note('bad' + ending) }), scope), 'INVALID_ARGUMENT');
    await expectCode(store.apply(paperId, req('create', 'bad', 'bad', { item: note('bad'), documentRevision: documentRevision + ending }), scope), 'INVALID_ARGUMENT');
  }
  await store.apply(paperId, req('create', 'constructor', 'prototype_safe', { item: note('constructor') }), scope);
  const corruptRoot = path.join(root, 'corrupt'); const corruptStore = new NoteStore(corruptRoot); await initialize(corruptStore);
  const corruptFile = path.join(corruptRoot, `notes-${paperId}.json`);
  for (const corrupt of ['{', '[]', '{"format":1,"paperId":"paper_test"}']) {
    await fs.writeFile(corruptFile, corrupt, 'utf8');
    await expectCode(corruptStore.read(paperId, scope), 'STORE_CORRUPT');
    await expectCode(corruptStore.apply(paperId, req('create', 'bad', 'bad', { item: note('bad') }), scope), 'STORE_CORRUPT');
    assert.equal(await fs.readFile(corruptFile, 'utf8'), corrupt);
  }
  const validSnapshot = JSON.parse(await fs.readFile(protectedFile, 'utf8'));
  for (const invalidFingerprint of ['a'.repeat(64) + '\n', ['a'.repeat(64)]]) {
    const snapshot = structuredClone(validSnapshot);
    Object.values(snapshot.operations)[0].fingerprint = invalidFingerprint;
    await fs.writeFile(corruptFile, JSON.stringify(snapshot), 'utf8');
    await expectCode(corruptStore.read(paperId, scope), 'STORE_CORRUPT');
  }
  pass('invalid arguments, traversal, malformed snapshots and prototype-like IDs are handled explicitly');

  const linked = path.join(root, 'linked'), outside = path.join(root, 'outside');
  await fs.mkdir(outside);
  await fs.symlink(outside, linked, process.platform === 'win32' ? 'junction' : 'dir');
  await expectCode(initialize(new NoteStore(linked)), 'UNSAFE_PATH');
  assert.deepEqual(await fs.readdir(outside), []);
  pass('junction/symlink store roots are rejected before creating or changing data');

  if (process.argv.includes('--rust')) {
    const project = path.join(root, 'rust-project'); await fs.mkdir(project);
    const harness = path.resolve(import.meta.dirname, 'integration-notes-rust.rs').replaceAll('\\', '/');
    await fs.writeFile(path.join(project, 'Cargo.toml'), `[package]\nname="prt-integration-notes-test"\nversion="0.0.0"\nedition="2021"\n[[bin]]\nname="notes-contract"\npath=${JSON.stringify(harness)}\n[dependencies]\nserde_json={version="1",features=["float_roundtrip","preserve_order"]}\nsha2="0.10"\n`, 'utf8');
    const build = spawnSync('cargo', ['build', '--offline', '--manifest-path', path.join(project, 'Cargo.toml')], { windowsHide: true, encoding: 'utf8', timeout: 120000 });
    assert.equal(build.status, 0, build.stdout + build.stderr);
    const binary = path.join(project, 'target/debug/notes-contract' + (process.platform === 'win32' ? '.exe' : ''));
    const rustRoot = path.join(root, 'rust-shared');
    const crossStore = new NoteStore(rustRoot); await initialize(crossStore);
    const crossReq = req('create', 'shared', 'shared_create', { item: note('shared') });
    const createdByNode = await crossStore.apply(paperId, crossReq, scope);
    const commands = [
      { method: 'apply', paperId, input: crossReq, scope },
      { method: 'apply', paperId, input: req('update', 'shared', 'rust_update', { expectedRevision: 1, item: note('shared', 'Rust 修改') }), scope },
      { method: 'apply', paperId, input: req('delete', 'shared', 'stale', { expectedRevision: 1 }), scope },
      { method: 'getOperation', paperId, operationId: 'shared_create', scope },
      { method: 'read', paperId, scope },
      { method: 'apply', paperId, input: req('create', 'extra', 'denied', { item: note('extra') }), scope: { ...scope, expiresAt: 0 } },
    ];
    const run = spawnSync(binary, [rustRoot], { input: commands.map(x => JSON.stringify(x)).join('\n') + '\n', encoding: 'utf8', windowsHide: true, timeout: 15000 });
    assert.equal(run.status, 0, run.stderr);
    const out = run.stdout.trim().split('\n').map(x => JSON.parse(x));
    assert.deepEqual(out[0].ok, createdByNode);
    assert.equal(out[1].ok.entity.item.text, 'Rust 修改');
    assert.equal(out[2].error.code, 'REVISION_CONFLICT');
    assert.deepEqual(out[3].ok, createdByNode);
    assert.equal(out[4].ok.items[0].revision, 2);
    assert.equal(out[5].error.code, 'PERMISSION_DENIED');
    assert.deepEqual(await crossStore.apply(paperId, commands[1].input, scope), out[1].ok);
    const undone = await crossStore.apply(paperId, req('undo', 'shared', 'node_undo', { expectedRevision: 2, targetOperationId: 'rust_update' }), scope);
    assert.equal(undone.entity.item.text, note('shared').text);
    const rustReplay = spawnSync(binary, [rustRoot], { input: JSON.stringify({ method: 'getOperation', paperId, operationId: 'node_undo', scope }) + '\n', encoding: 'utf8', windowsHide: true, timeout: 15000 });
    assert.equal(rustReplay.status, 0, rustReplay.stderr);
    assert.deepEqual(JSON.parse(rustReplay.stdout).ok, undone);
    pass('Rust compiles independently; Node and Rust share snapshots, fingerprints, conflict results and undo receipts');

    const matrix = [
      { method: 'initialize', input: { paperId, documentRevision, legacyItems: [note('legacy')] } },
      { method: 'initialize', input: { paperId, documentRevision } },
      { method: 'apply', input: req('create', 'constructor', 'create_contract', { item: note('constructor') }) },
      { method: 'apply', input: req('create', 'constructor', 'create_contract', { item: note('constructor') }) },
      { method: 'apply', input: req('create', 'constructor', 'create_contract', { item: note('constructor', 'different') }) },
      { method: 'apply', input: req('update', 'constructor', 'update_contract', { expectedRevision: 1, item: note('constructor', 'changed') }) },
      { method: 'apply', input: req('delete', 'constructor', 'stale_delete', { expectedRevision: 1 }) },
      { method: 'apply', input: req('delete', 'constructor', 'delete_contract', { expectedRevision: 2 }) },
      { method: 'apply', input: req('undo', 'constructor', 'unsafe_contract', { expectedRevision: 3, targetOperationId: 'create_contract' }) },
      { method: 'apply', input: req('undo', 'constructor', 'restore_contract', { expectedRevision: 3, targetOperationId: 'delete_contract' }) },
      { method: 'getOperation', operationId: 'delete_contract' },
      { method: 'getOperation', operationId: 'missing' },
      { method: 'apply', input: req('create', 'bad', 'invalid_contract', { item: { ...note('bad'), page: -1 } }) },
      { method: 'apply', input: req('create', 'bad', 'invalid_contract', { item: { ...note('bad'), unknown: true } }) },
      { method: 'apply', input: req('create', 'bad', 'wrong_document', { item: note('bad'), documentRevision: 'changed' }) },
      { method: 'apply', input: req('create', 'denied', 'denied_contract', { item: note('denied') }), scope: { ...scope, capabilities: ['notes:read'] } },
      { method: 'read' },
      { method: 'read', scope: { ...scope, expiresAt: 0 } },
      { method: 'read', paperId: '../escape' },
      { method: 'initialize', input: { paperId, documentRevision }, scope: writeOnly },
      { method: 'apply', input: req('create', 'bad', 'write_only_create', { item: note('bad') }), scope: writeOnly },
      { method: 'apply', input: req('update', 'constructor', 'write_only_update', { expectedRevision: 4, item: note('constructor') }), scope: writeOnly },
      { method: 'apply', input: req('delete', 'constructor', 'write_only_delete', { expectedRevision: 4 }), scope: writeOnly },
      { method: 'apply', input: req('create', 'constructor', 'create_contract', { item: note('constructor') }), scope: writeOnly },
      ...['\n', '\r', '\r\n', '\u2028', '\u2029'].flatMap(ending => [
        { method: 'read', paperId: paperId + ending },
        { method: 'read', scope: { ...scope, scopeId: scope.scopeId + ending } },
        { method: 'read', scope: { ...scope, paperIds: [paperId, paperId + ending] } },
        { method: 'apply', input: req('create', 'bad', 'bad' + ending, { item: note('bad') }) },
        { method: 'apply', input: req('create', 'bad' + ending, 'bad', { item: note('bad' + ending) }) },
        { method: 'apply', input: req('create', 'bad', 'bad', { item: note('bad'), documentRevision: documentRevision + ending }) },
        { method: 'apply', input: req('undo', 'constructor', 'bad', { expectedRevision: 4, targetOperationId: 'create_contract' + ending }) },
        { method: 'initialize', input: { paperId: paperId + ending, documentRevision } },
      ]),
    ].map(command => ({ paperId, scope, ...command }));
    const matrixNode = new NoteStore(path.join(root, 'matrix-node'));
    const expected = [];
    for (const command of matrix) {
      try {
        const value = command.method === 'initialize' ? await matrixNode.initialize(command.input, command.scope)
          : command.method === 'apply' ? await matrixNode.apply(command.paperId, command.input, command.scope)
          : command.method === 'getOperation' ? await matrixNode.getOperation(command.paperId, command.operationId, command.scope)
          : await matrixNode.read(command.paperId, command.scope);
        expected.push({ ok: value });
      } catch (error) { expected.push({ error: { code: error.code } }); }
    }
    const matrixRun = spawnSync(binary, [path.join(root, 'matrix-rust')], { input: matrix.map(c => JSON.stringify(c)).join('\n') + '\n', encoding: 'utf8', windowsHide: true, timeout: 15000 });
    assert.equal(matrixRun.status, 0, matrixRun.stderr);
    assert.deepEqual(matrixRun.stdout.trim().split('\n').map(s => JSON.parse(s)), expected);
    pass(`${matrix.length} identical requests have matching Node/Rust results, including strict line-terminator rejection`);
    for (const invalidFingerprint of ['a'.repeat(64) + '\n', ['a'.repeat(64)]]) {
      const snapshot = JSON.parse(await fs.readFile(path.join(rustRoot, `notes-${paperId}.json`), 'utf8'));
      Object.values(snapshot.operations)[0].fingerprint = invalidFingerprint;
      await fs.writeFile(path.join(rustRoot, `notes-${paperId}.json`), JSON.stringify(snapshot), 'utf8');
      const readCommand = { method: 'read', paperId, scope };
      const invalidRead = spawnSync(binary, [rustRoot], { input: JSON.stringify(readCommand) + '\n', encoding: 'utf8', windowsHide: true, timeout: 15000 });
      assert.equal(invalidRead.status, 0, invalidRead.stderr);
      assert.equal(JSON.parse(invalidRead.stdout).error.code, 'STORE_CORRUPT');
      await expectCode(crossStore.read(paperId, scope), 'STORE_CORRUPT');
    }
    pass('both backends reject malformed receipt fingerprints instead of accepting a corrupt shared snapshot');

    const expiryCommands = [
      { method: 'initialize', input: { paperId, documentRevision, legacyItems: [note('legacy')] }, scope: timedScope, clockSequence: [1, 1, 1, 10] },
      { method: 'read', paperId, scope },
      { method: 'apply', paperId, input: committedReq, scope: timedScope, clockSequence: [1, 1, 1, 10] },
      { method: 'getOperation', paperId, operationId: committedReq.operationId, scope },
      { method: 'apply', paperId, input: committedReq, scope },
      { method: 'read', paperId, scope },
    ];
    const expiryRun = spawnSync(binary, [path.join(root, 'rust-expiry')], { input: expiryCommands.map(c => JSON.stringify(c)).join('\n') + '\n', encoding: 'utf8', windowsHide: true, timeout: 15000 });
    assert.equal(expiryRun.status, 0, expiryRun.stderr);
    const expiryResults = expiryRun.stdout.trim().split('\n').map(s => JSON.parse(s));
    assert.deepEqual(expiryResults[0], { error: { code: 'COMMITTED_PERMISSION_DENIED' } });
    assert.equal(expiryResults[1].ok.items[0].id, 'legacy');
    assert.deepEqual(expiryResults[2], { error: { code: 'COMMITTED_PERMISSION_DENIED' } });
    assert.equal(expiryResults[3].ok.entity.item.id, 'committed');
    assert.deepEqual(expiryResults[4], expiryResults[3]);
    assert.equal(expiryResults[5].ok.items.length, 2);
    const unicodeRun = spawnSync(binary, [storePath], { input: JSON.stringify({ method: 'getOperation', paperId, operationId: validUnicode.operationId, scope }) + '\n', encoding: 'utf8', windowsHide: true, timeout: 15000 });
    assert.equal(unicodeRun.status, 0, unicodeRun.stderr);
    assert.equal(JSON.parse(unicodeRun.stdout).ok.entity.item.text, validUnicode.item.text);
    pass('Rust also withholds expired post-commit results and reads Node snapshots containing valid CJK and emoji');
  }
  console.log(`PASS ${groups} isolated integration-note verification groups`);
} finally {
  await fs.rm(root, { recursive: true, force: true });
}

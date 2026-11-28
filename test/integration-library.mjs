import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { IntegrationLibrary, lockLibrary } from '../integration/library-service.js';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'prt-library-'));
const data = path.join(root, 'data');
const papers = path.join(root, 'papers');
const alternate = path.join(root, 'alternate');
const pdf = '%PDF-1.7\nfixture-one';
const other = '%PDF-1.7\nfixture-two';
const item = (id, note = 'fixture note') => ({ id, page: 1, rects: [], text: '', note, ts: 123 });
const actor = { scopeId: 'owner', paperIds: '*', capabilities: ['read', 'notes:write', 'annotations:write', 'library:write'],
  expiresAt: Date.now() + 600000, localAdmin: true };
const expect = (promise, code) => assert.rejects(promise, { code });
let child;
let lock;

try {
  await Promise.all([data, papers, alternate, path.join(papers, 'a'), path.join(papers, 'b')].map(folder => fs.mkdir(folder, { recursive: true })));
  await fs.writeFile(path.join(papers, 'a', 'same.pdf'), pdf);
  await fs.writeFile(path.join(papers, 'b', 'same.pdf'), other);
  await fs.writeFile(path.join(papers, 'bad.pdf'), 'garbage');
  await fs.writeFile(path.join(data, 'config.json'), '{"private":"fixture"}');
  let binary;
  if (process.argv.includes('--rust')) {
    const project = path.join(root, 'cargo');
    await fs.mkdir(project);
    const harness = path.join(import.meta.dirname, 'integration-library-rust.rs').replaceAll('\\', '/');
    const manifest = path.join(project, 'Cargo.toml');
    await fs.writeFile(manifest, [
      '[package]', 'name="prt-integration-library-test"', 'version="0.0.0"', 'edition="2021"', '[[bin]]', 'name="library-contract"',
      'path=' + JSON.stringify(harness), '[dependencies]', 'serde_json={version="1",features=["float_roundtrip","preserve_order"]}', 'sha2="0.10"',
      'url="2"', 'ureq={version="2",default-features=false,features=["native-tls"]}',
    ].join('\n'));
    const build = spawnSync('cargo', ['build', '--offline', '--manifest-path', manifest], { windowsHide: true, encoding: 'utf8', timeout: 120000 });
    assert.equal(build.status, 0, build.stderr || build.error?.message);
    binary = path.join(project, 'target', 'debug', process.platform === 'win32' ? 'library-contract.exe' : 'library-contract');
  }
  lock = await lockLibrary(data, papers);
  const library = new IntegrationLibrary({ dataDir: data, papersDir: papers });
  const call = (method, params = {}, scopedActor = actor) => library.call(method, params, scopedActor);
  await expect(lockLibrary(data, alternate), 'LIBRARY_BUSY');
  await expect(lockLibrary(alternate, papers), 'LIBRARY_BUSY');
  if (binary) {
    const busy = spawnSync(binary, [data, alternate], { encoding: 'utf8', timeout: 15000, windowsHide: true });
    assert.equal(busy.status, 0, busy.stderr);
    assert.deepEqual(JSON.parse(busy.stdout), { error: 'LIBRARY_BUSY' });
  }
  const list = await call('prt_list_papers');
  assert.equal(list.total, 2);
  const [a, b] = list.papers;
  const [legacyDocId] = a.legacyDocIds;
  assert.notEqual(a.paperId, b.paperId);
  assert.equal(a.legacyDocId, null);
  assert.equal(b.legacyDocId, null);
  assert.equal(a.documentRevision, 'rev_1');
  assert.equal((await call('prt_list_papers', { folder: 'b' })).papers[0].paperId, b.paperId);
  const first = await call('prt_list_papers', { limit: 1 });
  assert.deepEqual((await call('prt_list_papers', { cursor: first.nextCursor })).papers, [b]);
  await expect(call('resolve_legacy', { legacyDocId }), 'AMBIGUOUS_LEGACY_ID');
  assert.equal((await call('resolve_legacy', { path: b.path })).paperId, b.paperId);
  const pinned = { paperId: a.paperId, documentRevision: a.documentRevision };
  await expect(library.pinPdf(pinned, { ...actor, paperIds: [b.paperId] }), 'PERMISSION_DENIED');
  assert.equal((await library.pinPdf(pinned, actor)).bytes.toString(), pdf);
  const legacyFile = path.join(data, 'notes-' + legacyDocId + '.json');
  const originalNotes = JSON.stringify([item('old')]);
  await fs.writeFile(legacyFile, originalNotes);
  const internal = { ...actor, scopeId: 'codex-full', localAdmin: false, internal: true };
  await expect(call('prt_list_notes', pinned, internal), 'AMBIGUOUS_LEGACY_ID');
  assert.equal(await library.migrationEnabled(), false);
  const preview = await call('preview_migration');
  assert.equal(preview.entries[0].status, 'needs_reconciliation');
  assert.deepEqual(new Set(preview.entries[0].candidatePaperIds), new Set([a.paperId, b.paperId]));
  await expect(call('enable_migration', { digest: 'wrong' }), 'MIGRATION_PREVIEW_CHANGED');
  await call('enable_migration', { digest: preview.digest });
  await expect(call('prt_list_notes', pinned), 'AMBIGUOUS_LEGACY_ID');
  const assigned = await call('assign_legacy', { legacyDocId, paperId: a.paperId, expectedDigest: preview.digest });
  assert.equal(assigned.aliasOwners[legacyDocId], a.paperId);
  assert.equal((await call('prt_list_notes', pinned)).items[0].id, 'old');
  assert.equal((await call('prt_list_notes', { paperId: b.paperId })).items.length, 0);
  assert.equal(await fs.readFile(legacyFile, 'utf8'), originalNotes);
  const note = { ...pinned, operationId: 'create', noteId: 'new', item: item('new') };
  const created = await call('prt_create_note', note);
  assert.deepEqual(await call('prt_create_note', note), created);
  await expect(call('prt_create_note', { ...note, paperId: b.paperId }), 'OPERATION_MISMATCH');
  await call('prt_update_note', { ...note, operationId: 'edit', expectedRevision: 1, item: item('new', 'changed') });
  await expect(call('prt_undo_operation', { ...pinned, noteId: 'new', operationId: 'undo-stale',
    expectedRevision: 2, targetOperationId: 'create' }), 'REVISION_CONFLICT');
  await call('prt_undo_operation', { ...pinned, noteId: 'new', operationId: 'undo-edit', expectedRevision: 2, targetOperationId: 'edit' });
  const annotator = { ...actor, scopeId: 'annotator', localAdmin: false, capabilities: ['read', 'annotations:write'] };
  const highlight = { ...item('highlight', ''), rects: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.1 }] };
  const annotation = { ...pinned, operationId: 'mark', noteId: highlight.id, item: highlight };
  await expect(call('prt_create_annotation', { ...annotation, item: { ...highlight, note: 'private editing' } }, annotator), 'PERMISSION_DENIED');
  await call('prt_create_annotation', annotation, annotator);
  await expect(call('prt_get_operation', { operationId: 'mark' }), 'OPERATION_NOT_FOUND');
  await expect(call('get_operation', { operationId: 'mark', scopeId: 'annotator' }, annotator), 'PERMISSION_DENIED');
  assert.equal((await call('get_operation', { operationId: 'mark', scopeId: 'annotator' })).entity.item.id, highlight.id);
  assert.equal((await call('prt_list_annotations', pinned)).items[0].id, highlight.id);
  assert.equal((await call('list_operations')).operations.find(entry => entry.operationId === 'mark').status, 'applied');
  await call('undo_operation', { ...pinned, noteId: highlight.id, operationId: 'undo-other', expectedRevision: 1,
    targetOperationId: 'mark', scopeId: 'annotator' });
  assert.deepEqual((await call('prt_list_annotations', pinned)).items, []);
  const plan = await call('prt_plan_library_change', { ...pinned, action: 'move', locationRevision: a.locationRevision, destinationPath: 'b/renamed.pdf' });
  const apply = { planId: plan.planId, digest: plan.digest, operationId: 'move' };
  await expect(call('prt_apply_library_change', apply), 'APPROVAL_REQUIRED');
  await expect(call('approve_library_change', { planId: plan.planId, digest: 'wrong' }), 'PLAN_MISMATCH');
  await call('approve_library_change', { planId: plan.planId, digest: plan.digest });
  const moved = await call('prt_apply_library_change', apply);
  assert.equal(moved.path, 'b/renamed.pdf');
  assert.deepEqual(await call('prt_apply_library_change', apply), moved);
  assert.equal(await fs.readFile(path.join(papers, moved.path), 'utf8'), pdf);
  await expect(fs.stat(path.join(papers, a.path)), 'ENOENT');
  assert.equal((await call('prt_get_paper', pinned)).legacyDocId, legacyDocId);
  assert.equal((await call('prt_list_notes', pinned)).items.find(entry => entry.id === 'new').note, 'fixture note');
  const remove = await call('prt_plan_library_change', { ...pinned, action: 'remove', locationRevision: moved.locationRevision });
  const removeInput = { planId: remove.planId, digest: remove.digest };
  await call('approve_library_change', removeInput);
  const removed = await call('prt_apply_library_change', { ...removeInput, operationId: 'remove' });
  assert.equal((await call('prt_list_papers')).total, 1);
  assert.equal((await call('prt_list_papers', { includeRemoved: true })).papers.find(entry => entry.paperId === a.paperId).status, 'removed');
  const restore = await call('prt_plan_library_change', { ...pinned, action: 'restore', locationRevision: removed.locationRevision });
  const restoreInput = { planId: restore.planId, digest: restore.digest };
  await call('approve_library_change', restoreInput);
  const restored = await call('prt_apply_library_change', { ...restoreInput, operationId: 'restore' });
  assert.equal(restored.path, moved.path);
  const applyFolder = async (action, sourcePath, destinationPath) => {
    const params = { action, sourcePath };
    if (destinationPath) params.destinationPath = destinationPath;
    const plan = await call('prt_plan_library_change', params);
    const approval = { planId: plan.planId, digest: plan.digest };
    await call('approve_library_change', approval);
    return call('prt_apply_library_change', { ...approval, operationId: action });
  };
  await applyFolder('rename_folder', 'b', 'documents');
  assert.equal((await call('prt_get_paper', pinned)).path, 'documents/renamed.pdf');
  assert.equal((await applyFolder('remove_folder', 'documents')).affected, 2);
  assert.equal((await call('prt_list_papers')).total, 0);
  await applyFolder('restore_folder', 'documents', 'b');
  assert.equal((await call('prt_get_paper', pinned)).path, restored.path);
  const imported = await library.importPdf({ destinationPath: 'same.pdf', operationId: 'import', bytes: Buffer.from(pdf) }, actor);
  assert.equal(imported.legacyDocId, null);
  assert.equal((await call('status')).aliasOwners[legacyDocId], a.paperId);
  assert.equal(imported.documentRevision, 'rev_1');
  assert.deepEqual(await library.importPdf({ destinationPath: 'same.pdf', operationId: 'import', bytes: Buffer.from(pdf) }, actor), imported);
  await expect(library.importPdf({ destinationPath: 'same.pdf', operationId: 'import-other', bytes: Buffer.from(other) }, actor), 'PATH_CONFLICT');
  assert.equal(await fs.readFile(path.join(papers, 'same.pdf'), 'utf8'), pdf);
  const parityCalls = [['prt_list_papers', {}], ['prt_get_paper', pinned], ['prt_list_notes', pinned],
    ['prt_get_operation', { operationId: 'create' }], ['prt_get_operation', { operationId: 'move' }],
    ['preview_migration', {}], ['status', {}], ['list_operations', {}], ['get_operation', { operationId: 'mark', scopeId: 'annotator' }]];
  const expected = [];
  for (const [method, params] of parityCalls) expected.push({ ok: await call(method, params) });
  if (binary) {
    await lock.close();
    lock = undefined;
    child = spawn(binary, [data, papers], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    const lines = createInterface(child.stdout)[Symbol.asyncIterator]();
    assert.deepEqual(JSON.parse((await lines.next()).value), { status: 'ready' });
    await expect(lockLibrary(alternate, papers), 'LIBRARY_BUSY');
    const rust = async (method, params = {}) => {
      child.stdin.write(JSON.stringify({ method, params, actor }) + '\n');
      return JSON.parse((await lines.next()).value);
    };
    for (let i = 0; i < parityCalls.length; i++) assert.deepEqual(await rust(...parityCalls[i]), JSON.parse(JSON.stringify(expected[i])));
    assert.deepEqual(await rust('pinPdf', pinned), { ok: { bytes: pdf } });
    assert.equal((await rust('prt_create_note', { ...pinned, noteId: 'rust', operationId: 'rust-note', item: item('rust') })).ok.entity.item.id, 'rust');
    const currentPaper = (await rust('prt_get_paper', pinned)).ok;
    const planned = (await rust('prt_plan_library_change', { ...pinned, action: 'rename', locationRevision: currentPaper.locationRevision,
      destinationPath: 'b/final.pdf' })).ok;
    assert.ok(planned, 'Rust could create a rename plan');
    const selection = { planId: planned.planId, digest: planned.digest };
    assert.equal((await rust('approve_library_change', selection)).ok.approved, true);
    const finished = (await rust('prt_apply_library_change', { ...selection, operationId: 'rust-rename' })).ok;
    assert.equal(finished.path, 'b/final.pdf');
    const rustFolder = (await rust('prt_plan_library_change', { action: 'rename_folder', sourcePath: 'b', destinationPath: 'rust-folder' })).ok;
    const folderSelection = { planId: rustFolder.planId, digest: rustFolder.digest };
    assert.equal((await rust('approve_library_change', folderSelection)).ok.approved, true);
    assert.equal((await rust('prt_apply_library_change', { ...folderSelection, operationId: 'rust-folder' })).ok.affected, 2);
    const rustImported = (await rust('importPdf', { destinationPath: 'rust-import.pdf', operationId: 'rust-import', bytes: other })).ok;
    assert.equal(rustImported.documentRevision, 'rev_1');
    const closed = once(child, 'close');
    child.kill();
    await closed;
    child = null;
    lock = await lockLibrary(data, papers);
    const reopened = new IntegrationLibrary({ dataDir: data, papersDir: papers });
    assert.equal((await reopened.call('prt_get_paper', pinned, actor)).path, 'rust-folder/final.pdf');
    assert.equal((await reopened.call('prt_get_paper', { paperId: rustImported.paperId }, actor)).path, 'rust-import.pdf');
    assert.equal((await reopened.call('prt_get_operation', { operationId: 'rust-note' }, actor)).entity.item.id, 'rust');
    console.log('PASS Node/Rust ownership in both directions, shared state, migration digest, PDF pin, notes and approved changes');
  }
  const current = new IntegrationLibrary({ dataDir: data, papersDir: papers });
  const actual = await current.call('prt_get_paper', pinned, actor);
  await fs.writeFile(path.join(papers, actual.path), other);
  await expect(current.pinPdf(pinned, actor), 'DOCUMENT_CHANGED');
  assert.equal((await current.call('prt_get_paper', { paperId: a.paperId }, actor)).documentRevision, 'rev_2');
  assert.equal((await current.call('prt_get_operation', { operationId: 'create' }, actor)).entity.item.id, 'new');
  const downloader = async (url, { check }) => {
    assert.equal(new URL(url).hostname, 'fixture.example.com');
    check();
    return { sourceHost: 'fixture.example.com', bytes: Buffer.from(pdf) };
  };
  const staging = new IntegrationLibrary({ dataDir: data, papersDir: papers, downloadPdf: downloader });
  const external = { ...actor, localAdmin: false, scopeId: 'external-import' };
  const planImport = destinationPath => staging.call('prt_plan_library_change', { action: 'import', destinationPath,
    sourceUrl: 'https://fixture.example.com/file.pdf?private-token=never-store' }, external);
  const staged = await planImport('staged.pdf');
  assert.equal(staged.sourceHost, 'fixture.example.com');
  assert.equal(staged.byteLength, Buffer.byteLength(pdf));
  assert.equal(staged.sourcePath, undefined);
  const input = { planId: staged.planId, digest: staged.digest, operationId: 'import-network' };
  await expect(fs.lstat(path.join(papers, 'staged.pdf')), 'ENOENT');
  await expect(staging.call('prt_apply_library_change', input, external), 'APPROVAL_REQUIRED');
  await expect(staging.call('approve_library_change', { planId: staged.planId, digest: 'changed' }, actor), 'PLAN_MISMATCH');
  const localApprove = plan => staging.call('approve_library_change', { planId: plan.planId, digest: plan.digest }, actor);
  await localApprove(staged);
  const networkReceipt = await staging.call('prt_apply_library_change', input, external);
  assert.equal(networkReceipt.paper.paperId, staged.paperId);
  assert.equal(await fs.readFile(path.join(papers, 'staged.pdf'), 'utf8'), pdf);
  assert.deepEqual(await staging.call('prt_apply_library_change', input, external), networkReceipt);
  const tamper = await planImport('tampered.pdf');
  await localApprove(tamper);
  const storage = path.join(data, 'codex-integration-v1', 'library.json');
  const raw = await fs.readFile(storage, 'utf8');
  assert(!raw.includes('private-token'));
  const saved = JSON.parse(raw).plans[tamper.planId].plan;
  await fs.writeFile(path.join(papers, saved.sourcePath), other);
  await expect(staging.call('prt_apply_library_change', { planId: tamper.planId, digest: tamper.digest, operationId: 'tampered' }, external),
    'IMPORT_SOURCE_CHANGED');
  await expect(fs.lstat(path.join(papers, 'tampered.pdf')), 'ENOENT');
  const recoveryPdf = await staging.importPdf({ destinationPath: 'recovery.pdf', bytes: Buffer.from(pdf), operationId: 'recovery-seed' }, actor);
  const safeRevision = { paperId: recoveryPdf.paperId, documentRevision: recoveryPdf.documentRevision };
  if (process.platform === 'win32') {
    const planned = await staging.call('prt_plan_library_change', { ...safeRevision, locationRevision: recoveryPdf.locationRevision,
      action: 'rename', destinationPath: 'locked-target.pdf' }, actor);
    const approval = { planId: planned.planId, digest: planned.digest };
    await staging.call('approve_library_change', approval, actor);
    const holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', [
      '$stream = [IO.File]::Open($env:PRT_TEST_LOCKED_PDF, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::None);',
      'try { [Console]::WriteLine("locked"); [void][Console]::ReadLine() } finally { $stream.Dispose() }',
    ].join(' ')], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'],
      env: { ...process.env, PRT_TEST_LOCKED_PDF: path.join(papers, recoveryPdf.path) } });
    const ended = once(holder, 'close');
    const output = createInterface(holder.stdout)[Symbol.asyncIterator]();
    try {
      assert.equal((await output.next()).value, 'locked');
      await expect(staging.call('prt_apply_library_change', { ...approval, operationId: 'locked-file' }, actor), 'LIBRARY_IO_ERROR');
    } finally {
      holder.stdin.end('\n');
      await ended;
    }
    assert.equal(await fs.readFile(path.join(papers, recoveryPdf.path), 'utf8'), pdf);
    await expect(fs.lstat(path.join(papers, 'locked-target.pdf')), 'ENOENT');
    assert.equal((await staging.call('prt_get_paper', safeRevision, actor)).path, recoveryPdf.path);
    console.log('PASS Windows FileShare.None rejects the move with source bytes unchanged');
  }
  const worker = [
    "const fs=require('node:fs/promises');",
    "const { IntegrationLibrary, lockLibrary }=require(process.argv[1]);",
    "const [data,papers,actorJSON,requestJSON,mode]=process.argv.slice(2);",
    "const actor=JSON.parse(actorJSON), params=JSON.parse(requestJSON);",
    "const key=mode==='after-unlink'?'unlink':'link', underlying=fs[key];",
    "fs[key]=async (...args)=>{",
    " if (['EXDEV','ENOTSUP','ENOSPC'].includes(mode)) throw Object.assign(new Error(mode),{code:mode});",
    " await underlying(...args); process.exit(86);",
    "};",
    "(async()=>{const lock=await lockLibrary(data,papers);try{",
    "  const library=new IntegrationLibrary({dataDir:data,papersDir:papers});",
    "  const result=await library.call('prt_apply_library_change',params,actor);",
    "  process.stdout.write(JSON.stringify({result}));",
    "}catch(error){ process.stdout.write(JSON.stringify({error:error.code})); }finally{ await lock.close(); }",
    "})().catch(error=>{console.error(error);process.exitCode=1;});",
  ].join('\n');
  const serviceModule = path.resolve(import.meta.dirname, '../integration/library-service.js');
  let from = 'recovery.pdf', latest = recoveryPdf;
  let recoveredLibrary = staging;
  for (const mode of ['EXDEV', 'ENOTSUP', 'ENOSPC', 'after-link', 'after-unlink']) {
    const next = 'recovered-' + mode + '.pdf';
    const plan = await recoveredLibrary.call('prt_plan_library_change', { ...safeRevision, locationRevision: latest.locationRevision,
      action: 'rename', destinationPath: next }, actor);
    const params = { planId: plan.planId, digest: plan.digest, operationId: 'recover-' + mode };
    await recoveredLibrary.call('approve_library_change', { planId: plan.planId, digest: plan.digest }, actor);
    await lock.close();
    lock = undefined;
    const interrupted = spawnSync(process.execPath, ['-e', worker, serviceModule, data, papers, JSON.stringify(actor), JSON.stringify(params), mode],
      { windowsHide: true, timeout: 10000, encoding: 'utf8' });
    if (mode.startsWith('after-')) {
      assert.equal(interrupted.status, 86, interrupted.stderr);
      assert.equal(await fs.readFile(path.join(papers, next), 'utf8'), pdf);
      if (binary) {
        const checked = spawnSync(binary, [data, papers], { input: JSON.stringify({ method: 'prt_get_operation',
          params: { operationId: params.operationId }, actor }) + '\n', windowsHide: true, timeout: 15000, encoding: 'utf8' });
        assert.equal(checked.status, 0, checked.stderr);
        assert.equal(JSON.parse(checked.stdout.trim().split('\n').at(-1)).ok.path, next);
      }
    } else {
      assert.equal(interrupted.status, 0, interrupted.stderr);
      const failureCodes = { EXDEV: 'CROSS_VOLUME_MOVE', ENOTSUP: 'ATOMIC_MOVE_UNSUPPORTED', ENOSPC: 'LIBRARY_IO_ERROR' };
      assert.equal(JSON.parse(interrupted.stdout).error, failureCodes[mode]);
    }
    lock = await lockLibrary(data, papers);
    recoveredLibrary = new IntegrationLibrary({ dataDir: data, papersDir: papers });
    latest = await recoveredLibrary.call('prt_get_paper', safeRevision, actor);
    if (mode.startsWith('after-')) {
      assert.equal(latest.path, next);
      await expect(fs.lstat(path.join(papers, from)), 'ENOENT');
      assert.equal((await recoveredLibrary.call('prt_get_operation', { operationId: params.operationId }, actor)).path, next);
      from = next;
    } else {
      assert.equal(latest.path, from);
      assert.equal(await fs.readFile(path.join(papers, from), 'utf8'), pdf);
      await expect(fs.lstat(path.join(papers, next)), 'ENOENT');
    }
  }
  console.log('PASS journal recovery after actual child exit at link and unlink boundaries, and injected EXDEV/ENOTSUP/ENOSPC');
  for (const backend of binary ? ['node', 'rust'] : ['node']) {
    const fixtureData = path.join(root, backend + '-autonomous-data');
    const fixturePapers = path.join(root, backend + '-autonomous-papers');
    await Promise.all([fs.mkdir(fixtureData), fs.mkdir(fixturePapers)]);
    await fs.writeFile(path.join(fixturePapers, 'source.pdf'), pdf);
    const fixture = new IntegrationLibrary({ dataDir: fixtureData, papersDir: fixturePapers });
    let invoke = (method, params, grant) => fixture.call(method, params, grant);
    if (backend === 'rust') {
      child = spawn(binary, [fixtureData, fixturePapers], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
      const lines = createInterface(child.stdout)[Symbol.asyncIterator]();
      assert.deepEqual(JSON.parse((await lines.next()).value), { status: 'ready' });
      invoke = async (method, params, grant) => {
        child.stdin.write(JSON.stringify({ method, params, actor: grant }) + '\n');
        const result = JSON.parse((await lines.next()).value);
        if (result.error) throw Object.assign(new Error(result.error), { code: result.error });
        return result.ok;
      };
    }
    const { papers: [paper] } = await invoke('prt_list_papers', {}, internal);
    const reference = { paperId: paper.paperId, documentRevision: paper.documentRevision };
    const legacyPath = path.join(fixtureData, `notes-${paper.legacyDocIds[0]}.json`);
    await fs.writeFile(legacyPath, originalNotes);
    const orphan = path.join(fixtureData, 'notes-unmapped.json');
    await fs.writeFile(orphan, originalNotes);
    await expect(invoke('prt_list_notes', reference, internal), 'UNMAPPED_LEGACY_NOTES');
    await fs.unlink(orphan);
    await fs.mkdir(path.join(fixturePapers, 'folder'));
    const plan = await invoke('prt_plan_library_change', { ...reference, action: 'move', locationRevision: paper.locationRevision,
      destinationPath: 'folder/renamed.pdf' }, internal);
    assert.equal(plan.approved, false);
    const request = { planId: plan.planId, digest: plan.digest, operationId: 'autonomous-move' };
    await expect(invoke('prt_apply_library_change', { ...request, digest: 'wrong' }, internal), 'PLAN_MISMATCH');
    await expect(invoke('prt_apply_library_change', request, { ...internal, scopeId: 'another-codex' }), 'PERMISSION_DENIED');
    const applied = await invoke('prt_apply_library_change', request, internal);
    assert.equal(applied.path, 'folder/renamed.pdf');
    assert.deepEqual(await invoke('prt_apply_library_change', request, internal), applied);
    assert.equal((await invoke('status', {}, actor)).migrationEnabled, false);
    const scoped = { ...internal, paperIds: [paper.paperId] };
    await expect(invoke('prt_list_notes', reference, scoped), 'MIGRATION_REQUIRED');
    const notes = await invoke('prt_list_notes', reference, internal);
    assert.deepEqual(notes.items, [{ ...item('old'), revision: 1 }]);
    assert.equal((await invoke('status', {}, actor)).migrationEnabled, true);
    const edit = { ...reference, noteId: 'old', expectedRevision: 1, item: item('old', 'local edit') };
    await invoke('prt_update_note', { ...edit, operationId: 'local-edit' }, actor);
    await expect(invoke('prt_update_note', { ...edit, operationId: 'stale-codex-edit', item: item('old', 'codex edit') }, internal),
      'REVISION_CONFLICT');
    assert.equal((await invoke('prt_list_notes', reference, internal)).items[0].note, 'local edit');
    assert.equal(await fs.readFile(legacyPath, 'utf8'), originalNotes);
    const external = { ...internal, internal: false, scopeId: 'external-write' };
    const rename = destinationPath => ({ ...reference, action: 'rename', locationRevision: applied.locationRevision, destinationPath });
    const externalPlan = await invoke('prt_plan_library_change', rename('folder/external.pdf'), external);
    await expect(invoke('prt_apply_library_change', { planId: externalPlan.planId, digest: externalPlan.digest,
      operationId: 'external-rename' }, external), 'APPROVAL_REQUIRED');
    const stale = await invoke('prt_plan_library_change', rename('folder/stale.pdf'), internal);
    await fs.writeFile(path.join(fixturePapers, applied.path), other);
    await expect(invoke('prt_apply_library_change', { planId: stale.planId, digest: stale.digest, operationId: 'stale-rename' }, internal),
      'DOCUMENT_CHANGED');
    assert.equal(await fs.readFile(path.join(fixturePapers, applied.path), 'utf8'), other);
    if (child) {
      const closed = once(child, 'close');
      child.stdin.end();
      assert.equal((await closed)[0], 0);
      child = null;
    }
    console.log(`PASS ${backend} internal plan/apply, separate approval, migration source preservation and revision conflicts`);
  }
  assert.equal(await fs.readFile(path.join(data, 'config.json'), 'utf8'), '{"private":"fixture"}');
  console.log('PASS scope, ambiguous legacy assignment, pinned revisions, conditional note undo and file change plans');
} finally {
  if (child) {
    const closed = once(child, 'close');
    child.kill();
    await closed;
  }
  await lock?.close();
  await fs.rm(root, { recursive: true, force: true });
}

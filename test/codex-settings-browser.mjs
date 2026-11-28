import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const publicDir = path.resolve(import.meta.dirname, '../public');
const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
  if (pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/css/codex-integration.css">
      <main id="settingsPaneCodex" class="settings-pane" style="overflow:auto;height:100vh;max-width:680px;margin:auto;padding:10px 16px"></main>`);
    return;
  }
  const file = path.resolve(publicDir, `.${pathname}`);
  if (!file.startsWith(publicDir + path.sep) || !fs.existsSync(file)) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'Content-Type': file.endsWith('.css') ? 'text/css' : 'text/javascript' });
  fs.createReadStream(file).pipe(res);
});
let browser;
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const executablePath = [process.env.CHROME, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].find(file => file && fs.existsSync(file));
  browser = await puppeteer.launch({ executablePath, headless: true, args: ['--disable-gpu'], defaultViewport: { width: 420, height: 720 } });
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const result = await page.evaluate(async () => {
    const { createCodexSettings } = await import('/js/codex-settings.js');
    const root = document.querySelector('main');
    const paper = { paperId: 'paper_fixture', name: 'Alpha PDF' };
    const saved = { id: 'fixture', provider: 'local', revision: 3, paperIds: [] };
    const mutations = [];
    let enabled = false;
    let paired = false;
    let approved = false;
    let current = 'running';
    let saveGate;
    let saveAttempts = 0;
    let drafts = [{ id: 'draft_one', doc: paper, operations: [{ method: 'prt_update_note', params: {
      operationId: 'op_original', item: { id: 'note', note: '<img onerror="throw 1">' },
    } }] }];
    const run = () => ({ runId: 'run_1', status: current });
    const settings = createCodexSettings({ root, getPapers: () => [paper], getConversation: async () => ({ ...saved }),
      onProviderChange: async next => {
        saveAttempts++;
        if (saveGate) await saveGate;
        mutations.push(['provider', next]);
        Object.assign(saved, next, { revision: saved.revision + 1 });
      },
      onMigration: async () => mutations.push(['migration-refreshed']),
      notes: { drafts: () => drafts, save: task => { mutations.push(['retry', task.operations[0].params.operationId]); drafts = []; } },
      call: async (method, params) => {
        if (method === 'status') return { registryRevision: 'rev_1', migrationEnabled: enabled };
        if (method === 'preview_migration') return { digest: 'frozen-migration', migrationEnabled: enabled, entries: [] };
        if (method === 'enable_migration') { enabled = true; mutations.push(['migrate', params.digest]); return { migrationEnabled: true }; }
        if (method === 'list_library_plans') return { plans: [{ planId: 'plan_1', digest: 'frozen-plan', action: 'import', sourceHost: 'fixture.example',
          destinationPath: 'Papers/B.pdf', contentHash: 'sha256:' + 'e'.repeat(64), byteLength: 12345, expiresAt: Date.now() + 72000, approved }] };
        if (method === 'approve_library_change') { approved = true; mutations.push(['approve', params]); }
        if (method === 'list_operations') return { operations: [{ operationId: 'applied-note', scopeId: 'conn_fixture', paperId: paper.paperId,
          documentRevision: 'rev_1', kind: 'note', method: 'prt_create_note', status: 'applied', createdAt: Date.now() }] };
        if (method === 'get_operation') return { status: 'applied', entity: { item: { id: 'changed-note', note: '<img onerror="throw 1">' }, revision: 7 } };
        if (method === 'undo_operation') {
          const { operationId, ...payload } = params;
          mutations.push(['undo', { ...payload, hasOperationId: !!operationId }]);
          throw Object.assign(new Error('REVISION_CONFLICT'), { code: 'REVISION_CONFLICT' });
        }
      },
      request: async (route, params) => {
        const grant = { connectionId: 'conn_fixture', paperIds: '*', capabilities: ['read'], expiresAt: Date.now() + 72000 };
        if (route === 'connections/list') return { connections: paired ? [grant] : [] };
        if (route === 'connections/pair') { paired = true; mutations.push(['pair', params.paperIds]); return { ...grant, config: '[mcp_servers.fixture]' }; }
        if (route === 'connections/revoke') { paired = false; mutations.push(['revoke', params.connectionId]); }
      },
      runtime: async (method, params) => {
        if (method === 'status' || method === 'detect') return { status: 'ready', runtimeVersion: 'codex-cli fixture',
          runtimeSource: 'desktop', defaultModel: 'configured-model', account: { type: 'apiKey' } };
        if (method === 'models') return { models: [{ id: 'fixture-model', displayName: 'Fixture Model' }] };
        if (method === 'events') return { run: run() };
        if (method === 'cancel') { current = 'cancelling'; mutations.push(['cancel', params.runId]); return { run: run() }; }
      },
    });
    const find = (tag, name) => [...root.querySelectorAll(tag)].find(item => item.textContent.trim() === name);
    const wait = async test => {
      for (let i = 0; i < 40; i++) { const value = test(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 20)); }
      throw new Error('UI action did not settle');
    };
    const click = name => wait(() => find('button', name)).then(button => button.click());
    await settings.refresh();
    if (!root.textContent.includes('Codex desktop runtime fixture')) throw new Error('Desktop runtime source is not visible');
    if (![...root.querySelectorAll('option')].some(option => option.value === '' && option.textContent === 'Default model (configured-model)')) {
      throw new Error('Configured default model is not visible');
    }
    const provider = [...root.querySelectorAll('select')].find(input => [...input.options].some(option => option.value === 'codex'));
    provider.value = 'codex';
    provider.dispatchEvent(new Event('change'));
    find('label', paper.name).querySelector('input').click();
    const model = [...root.querySelectorAll('select')].find(input => [...input.options].some(option => option.value === 'fixture-model'));
    model.value = 'fixture-model';
    model.dispatchEvent(new Event('change'));
    saved.revision = 4;
    await settings.refresh();
    if (!root.textContent.includes('Your selections are kept') || !find('button', 'Save conversation settings').disabled) throw new Error('Stale draft was not preserved');
    await click('Load current conversation settings');
    await wait(() => !find('button', 'Save conversation settings').disabled);
    const refreshedProvider = [...root.querySelectorAll('select')].find(input => [...input.options].some(option => option.value === 'codex'));
    refreshedProvider.value = 'codex';
    refreshedProvider.dispatchEvent(new Event('change'));
    find('label', paper.name).querySelector('input').click();
    const refreshedModel = [...root.querySelectorAll('select')].find(input => [...input.options].some(option => option.value === 'fixture-model'));
    refreshedModel.value = 'fixture-model';
    refreshedModel.dispatchEvent(new Event('change'));
    const draftScope = find('label', paper.name).querySelector('input');
    let rejectSave;
    saveGate = new Promise((_, reject) => { rejectSave = reject; });
    const firstSave = settings.saveDraft().catch(error => error.message);
    await wait(() => saveAttempts === 1);
    if (!refreshedProvider.disabled || !refreshedModel.disabled || !draftScope.disabled || !find('button', 'Save conversation settings').disabled) {
      throw new Error('The connection draft can be edited while the settings footer is saving');
    }
    draftScope.click();
    if (!draftScope.checked) throw new Error('Pending save did not block scope changes');
    rejectSave(new Error('Save failed'));
    if (await firstSave !== 'Save failed' || !settings.hasDraft() || draftScope.disabled || !draftScope.checked) {
      throw new Error('Failed save did not restore the editable draft');
    }
    saveGate = null;
    await click('Save conversation settings');
    await wait(() => find('button', 'Stop task'));
    if (settings.hasDraft()) throw new Error('Successful save did not clear the committed draft');
    await click('Stop task');
    await wait(() => root.textContent.includes('Task status: Stopping'));
    await click('Preview migration');
    await click('Enable reviewed migration');
    await wait(() => root.textContent.includes('Versioned notes are enabled.'));
    find('label', 'Entire library').querySelector('input').click();
    await click('Create connection');
    await wait(() => root.querySelector('textarea')?.value.includes('fixture'));
    await click('Revoke connection');
    await wait(() => !root.querySelector('textarea'));
    if (!root.textContent.includes('fixture.example') || !root.textContent.includes('12,345')) throw new Error('Network import audit details are missing');
    await click('Approve this change');
    await wait(() => root.textContent.includes('Approved, awaiting execution'));
    await click('View operation receipt');
    await click('Undo this operation');
    await wait(() => root.textContent.includes('Unable to undo because the note or paper has changed.'));
    const injected = !!root.querySelector('img');
    await click('Retry original operation');
    await wait(() => root.textContent.includes('No drafts to recover'));
    return { mutations, injected, overflow: root.scrollWidth > root.clientWidth };
  });
  assert.deepEqual(result.mutations, [
    ['provider', { conversationId: 'fixture', provider: 'codex', model: 'fixture-model', paperIds: ['paper_fixture'], expectedRevision: 4 }],
    ['cancel', 'run_1'], ['migrate', 'frozen-migration'], ['migration-refreshed'], ['pair', '*'], ['revoke', 'conn_fixture'],
    ['approve', { planId: 'plan_1', digest: 'frozen-plan' }],
    ['undo', { scopeId: 'conn_fixture', paperId: 'paper_fixture', documentRevision: 'rev_1', noteId: 'changed-note',
      expectedRevision: 7, targetOperationId: 'applied-note', hasOperationId: true }], ['retry', 'op_original'],
  ]);
  assert.equal(result.injected, false);
  assert.equal(result.overflow, false);
  if (process.env.PRT_CODEX_SETTINGS_SCREENSHOT) {
    const opts = { fullPage: false };
    await page.screenshot({ ...opts, path: path.resolve(process.env.PRT_CODEX_SETTINGS_SCREENSHOT, 'settings-mobile.png') });
    await page.setViewport({ width: 1050, height: 800 });
    await page.screenshot({ ...opts, path: path.resolve(process.env.PRT_CODEX_SETTINGS_SCREENSHOT, 'settings-desktop.png') });
  }
  console.log('Codex settings scoped configuration, cancellation, migration, pairing, approval, and frozen draft retry passed.');
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}

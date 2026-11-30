/**
 * Durable preferences (public/js/prefs.js) and the per-window / shared split in
 * public/js/window-storage.js. No DOM, no server: this suite runs with plain `node`.
 */
import assert from 'node:assert/strict';

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

const { PREFS_STAMP_KEY, DURABLE_KEYS, isDurablePref, restoreDurablePrefs, pendingMigration, createPrefsMirror } =
  await import('../public/js/prefs.js');

/* ---- which keys are durable ---- */
assert.ok(isDurablePref('reader.ui'), 'appearance (theme, colours, font sizes) is durable');
assert.ok(isDurablePref('reader.session.scopeMode'), 'the conversation sharing mode is durable');
assert.ok(isDurablePref('reader.locale') && isDurablePref('reader.startupPage'));
for (const perWindow of ['reader.workspace.v1', 'reader.activeSession', 'reader.panels', 'reader.currentFolder.v1',
  'reader.window.main.progress', 'reader.fullText']) {
  assert.equal(isDurablePref(perWindow), false, `${perWindow} is per-window or a cache, not a durable preference`);
}
assert.equal(isDurablePref(undefined), false);
assert.equal(isDurablePref('__proto__'), false);

/* ---- restoring a wiped or fresh origin ---- */
{
  // The whole point: a new local port means a new origin with empty localStorage.
  const storage = fakeStorage();
  const written = restoreDurablePrefs(storage, {
    'reader.ui': '{"style":{"theme":"dark","uiFontSize":16}}', 'reader.locale': 'en',
    'reader.activeSession': '{"a":"b"}', 'bad': 'x', [PREFS_STAMP_KEY]: '1700000000000',
  });
  assert.deepEqual(written.sort(), ['reader.locale', 'reader.ui']);
  assert.equal(storage.getItem('reader.ui'), '{"style":{"theme":"dark","uiFontSize":16}}');
  assert.equal(storage.getItem('reader.activeSession'), null, 'per-window state is never restored');
  assert.equal(storage.getItem('bad'), null);
  assert.equal(storage.getItem(PREFS_STAMP_KEY), '1700000000000');
}
{
  // A newer local choice is not overwritten by an older backend copy.
  const storage = fakeStorage({ 'reader.locale': 'de', [PREFS_STAMP_KEY]: '2000' });
  assert.deepEqual(restoreDurablePrefs(storage, { 'reader.locale': 'en', [PREFS_STAMP_KEY]: '1000' }), []);
  assert.equal(storage.getItem('reader.locale'), 'de');
  assert.deepEqual(restoreDurablePrefs(storage, {}), [], 'a page served without saved prefs changes nothing');
  assert.deepEqual(restoreDurablePrefs(null, { [PREFS_STAMP_KEY]: '3000' }), []);
}

/* ---- one-time migration of values the backend does not have yet ---- */
{
  const storage = fakeStorage({ 'reader.ui': '{"style":{"theme":"light"}}', 'reader.panels': '{}' });
  assert.deepEqual(pendingMigration(storage, {}), { 'reader.ui': '{"style":{"theme":"light"}}' });
  assert.deepEqual(pendingMigration(storage, { 'reader.ui': '{"style":{"theme":"light"}}' }), {},
    'nothing to migrate once the backend already holds the same value');
  assert.deepEqual(pendingMigration(storage, { [PREFS_STAMP_KEY]: '9' }), {},
    'a newer backend copy was just restored, so local values are not pushed back');
}

/* ---- debounced mirror ---- */
{
  const sent = [];
  let fail = false;
  const timers = (() => {
    let next = 1;
    const queued = new Map();
    return {
      setTimeout: (fn) => { const id = next++; queued.set(id, fn); return id; },
      clearTimeout: (id) => queued.delete(id),
      run: () => { const todo = [...queued.values()]; queued.clear(); for (const fn of todo) fn(); },
      size: () => queued.size,
    };
  })();
  const mirror = createPrefsMirror({
    send: async (prefs) => { if (fail) throw new Error('offline'); sent.push(prefs); },
    timers, now: () => 5000,
  });
  mirror.record('reader.ui', '{"style":{"theme":"dark"}}', 5000);
  mirror.record('reader.ui', '{"style":{"theme":"glass"}}', 5001);
  mirror.record('reader.locale', 'en', 5002);
  assert.equal(sent.length, 0, 'writes are batched, not sent per keystroke');
  timers.run();
  await mirror.flush();
  assert.deepEqual(sent, [{ 'reader.ui': '{"style":{"theme":"glass"}}', 'reader.locale': 'en', [PREFS_STAMP_KEY]: '5002' }]);

  mirror.record('reader.locale', null, 5003);
  timers.run();
  await mirror.flush();
  assert.equal(sent.at(-1)['reader.locale'], null, 'removing a preference is mirrored as a deletion');

  fail = true;
  mirror.record('reader.startupPage', 'library', 5004);
  timers.run();
  await mirror.flush();
  assert.deepEqual(mirror.pending(), { 'reader.startupPage': 'library' }, 'a failed send keeps the value for the next attempt');
  fail = false;
  await mirror.flush();
  assert.equal(sent.at(-1)['reader.startupPage'], 'library');
  assert.deepEqual(mirror.pending(), {});
  assert.equal(timers.size(), 0, 'no timer is left running');
}

/* ---- per-window vs shared storage ---- */
{
  const store = fakeStorage();
  globalThis.localStorage = store;
  globalThis.__PRT_WINDOW_ID = 'main';
  const main = await import('../public/js/window-storage.js?main');
  globalThis.__PRT_WINDOW_ID = 'w2';
  const second = await import('../public/js/window-storage.js?w2');

  assert.equal(main.windowId, 'main');
  assert.equal(second.windowId, 'w2');
  assert.equal(second.storageKey('reader.activeSession'), 'reader.window.w2.reader.activeSession');
  assert.equal(second.storageKey('reader.session.scopeMode'), 'reader.session.scopeMode',
    'the conversation sharing mode is one shared choice, not a per-window one');

  main.windowStorage.setItem('reader.ui', JSON.stringify({ leftW: 200, style: { theme: 'dark', uiFontSize: 16 } }));
  const inherited = JSON.parse(second.windowStorage.getItem('reader.ui'));
  assert.deepEqual(inherited.style, { theme: 'dark', uiFontSize: 16 }, 'a new window inherits the appearance');

  second.windowStorage.setItem('reader.ui', JSON.stringify({ leftW: 900, style: { theme: 'light', uiFontSize: 16 } }));
  assert.equal(JSON.parse(store.getItem('reader.ui')).style.theme, 'light', 'appearance changed in any window is shared');
  assert.equal(JSON.parse(store.getItem('reader.ui')).leftW, 200, 'the main window keeps its own layout');
  assert.equal(JSON.parse(store.getItem('reader.window.w2.reader.ui')).leftW, 900);
  assert.equal(JSON.parse(main.windowStorage.getItem('reader.ui')).style.theme, 'light');

  // Durable prefs must survive a window whose own record predates the shared one.
  store.setItem('reader.window.w2.reader.ui', JSON.stringify({ style: { theme: 'glass' } }));
  store.setItem('reader.ui', JSON.stringify({ style: { theme: 'dark' } }));
  assert.equal(JSON.parse(second.windowStorage.getItem('reader.ui')).style.theme, 'dark', 'the shared style wins');

  delete globalThis.__PRT_WINDOW_ID;
  delete globalThis.localStorage;
}

/* ---- every key the window split keeps local is either per-window state or durable, never both ---- */
for (const key of ['reader.workspace.v1', 'reader.panels', 'reader.activeSession', 'reader.currentFolder.v1', 'reader.session.scope']) {
  assert.equal(DURABLE_KEYS.has(key), false, `${key} is per-window state`);
}

console.log('PASS durable preferences: restore, migration, debounced mirror, per-window split');

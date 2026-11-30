/**
 * Durable preferences: a backend-persisted mirror of the long-lived localStorage keys.
 *
 * Why: WebView localStorage is scoped to the page origin (http://127.0.0.1:<port>).
 * desktop/src/server.rs falls back to the next free port when 8787 is taken, which is a
 * different origin with empty storage, so every preference used to vanish on such a launch.
 * The backend copy (data/preferences.json via /api/prefs) survives that.
 *
 * Flow:
 *   1. The server injects the saved copy into each page as window.__PRT_PREFS__.
 *   2. startup.js (a classic script, before any module or paint) calls restoreDurablePrefs()'s
 *      inline twin and writes newer backend values into localStorage, so existing synchronous
 *      readers see them immediately and the startup background already has the right theme.
 *   3. installDurablePrefs() watches writes to durable keys (one hook on Storage.prototype,
 *      so every module is covered without changing each call site), stamps them, and posts
 *      debounced patches. It also pushes local values the backend lacks (one-time migration).
 *
 * Only genuinely durable settings are listed. Per-window state (open tabs, active session,
 * current folder, panel layout of a secondary window) and caches stay local by design.
 *
 * Pure parts are exported for Node tests; nothing here touches the DOM at import time.
 */
export const PREFS_STAMP_KEY = 'prt.prefs.updatedAt';

export const DURABLE_KEYS = new Set([
  'reader.ui',                       // theme, accent/paper colours, reading & interface font sizes, glass material…
  'reader.locale', 'reader.responseLanguage', 'reader.startupPage',
  'reader.session.scopeMode', 'reader.session.aiTitle', 'reader.session.onEnter', 'reader.session.historyMode',
  'reader.followUpDirect', 'reader.agentRead', 'reader.translate.targetLang',
  'reader.library.sort', 'reader.library.sidebarWidth', 'reader.searchScope', 'reader.tabs', 'reader.settings.pane',
  'reader.translationOriginalOpen.v1', 'reader.translationCardSize.v1', 'prt.readingToolbar.v1',
  'reader.agent.profile.v1', 'reader.agent.name', 'reader.agent.welcome.v1', 'reader.agent.namingSeen',
  'reader.updates.autoCheck',
  'prt.codex.speed.default', 'reader.codex.scopeNotice.v1',
]);

export const isDurablePref = (key) => typeof key === 'string' && DURABLE_KEYS.has(key);

const stampOf = (value) => { const n = Number(value); return Number.isFinite(n) && n > 0 ? n : 0; };

/**
 * Backend → local. Newer backend values win (covers a fresh or stale origin); when the local
 * stamp is newer the local values are kept and later pushed by the mirror. Returns the keys written.
 * startup.js carries an inline copy of this logic because it must run before modules load.
 */
export function restoreDurablePrefs(storage, remote) {
  if (!storage || !remote || typeof remote !== 'object') return [];
  const remoteStamp = stampOf(remote[PREFS_STAMP_KEY]);
  const localStamp = stampOf(storage.getItem(PREFS_STAMP_KEY));
  if (!remoteStamp || remoteStamp <= localStamp) return [];
  const written = [];
  for (const [key, value] of Object.entries(remote)) {
    if (key === PREFS_STAMP_KEY || !isDurablePref(key) || typeof value !== 'string') continue;
    if (storage.getItem(key) !== value) { storage.setItem(key, value); written.push(key); }
  }
  storage.setItem(PREFS_STAMP_KEY, String(remoteStamp));
  return written;
}

/** Local values that the backend copy is missing or holds an older version of. */
export function pendingMigration(storage, remote = {}) {
  const out = {};
  if (!storage) return out;
  const remoteStamp = stampOf(remote?.[PREFS_STAMP_KEY]);
  const localStamp = stampOf(storage.getItem(PREFS_STAMP_KEY));
  if (remoteStamp > localStamp) return out;
  for (const key of DURABLE_KEYS) {
    const value = storage.getItem(key);
    if (value !== null && remote?.[key] !== value) out[key] = value;
  }
  return out;
}

/**
 * Debounced writer. `record` captures the value at write time (not at flush time), so a
 * later write from another window cannot be sent under this window's stamp by accident.
 */
export function createPrefsMirror({ send, delay = 300, now = () => Date.now(), timers = globalThis } = {}) {
  let pending = {};
  let timer = null;
  let stamp = 0;
  let chain = Promise.resolve();
  const flush = ({ keepalive = false } = {}) => {
    if (timer) { timers.clearTimeout(timer); timer = null; }
    const keys = Object.keys(pending);
    if (!keys.length) return chain;
    const prefs = { ...pending, [PREFS_STAMP_KEY]: String(stamp || now()) };
    pending = {};
    chain = chain.catch(() => {}).then(() => send(prefs, { keepalive })).catch(() => {
      // Keep failed values for the next attempt unless something newer replaced them.
      for (const key of keys) if (!Object.hasOwn(pending, key)) pending[key] = prefs[key];
    });
    return chain;
  };
  return {
    record(key, value, at = now()) {
      pending[key] = value === null || value === undefined ? null : String(value);
      stamp = Math.max(stamp, at);
      if (timer) timers.clearTimeout(timer);
      timer = timers.setTimeout(() => { timer = null; void flush(); }, delay);
    },
    queue(values, at = 0) {
      for (const [key, value] of Object.entries(values)) pending[key] = value;
      if (at) stamp = Math.max(stamp, at);
      if (Object.keys(pending).length && !timer) timer = timers.setTimeout(() => { timer = null; void flush(); }, delay);
    },
    flush,
    pending: () => ({ ...pending }),
  };
}

let installed = null;

/** Browser wiring. Idempotent; storage failures never break the reader. */
export function installDurablePrefs({ win = globalThis.window, fetcher } = {}) {
  if (installed || !win?.Storage?.prototype) return installed;
  const storage = (() => { try { return win.localStorage; } catch { return null; } })();
  if (!storage) return null;
  const proto = win.Storage.prototype;
  const rawSet = proto.setItem, rawRemove = proto.removeItem;
  const doFetch = fetcher || ((...args) => win.fetch(...args));
  const mirror = createPrefsMirror({
    send: async (prefs, { keepalive }) => {
      const res = await doFetch('/api/prefs', { method: 'POST', keepalive,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prefs }) });
      if (!res.ok) throw new Error(`prefs ${res.status}`);
    },
  });
  const stamp = (at) => { try { rawSet.call(storage, PREFS_STAMP_KEY, String(at)); } catch { /* memory only */ } };
  proto.setItem = function setItem(key, value) {
    const result = rawSet.call(this, key, value);
    if (this === storage && isDurablePref(String(key))) { const at = Date.now(); stamp(at); mirror.record(String(key), String(value), at); }
    return result;
  };
  proto.removeItem = function removeItem(key) {
    const result = rawRemove.call(this, key);
    if (this === storage && isDurablePref(String(key))) { const at = Date.now(); stamp(at); mirror.record(String(key), null, at); }
    return result;
  };
  try {
    const remote = win.__PRT_PREFS__ && typeof win.__PRT_PREFS__ === 'object' ? win.__PRT_PREFS__ : {};
    const migrate = pendingMigration(storage, remote);
    if (Object.keys(migrate).length) mirror.queue(migrate, stampOf(storage.getItem(PREFS_STAMP_KEY)) || Date.now());
  } catch { /* Migration retries on the next launch. */ }
  win.addEventListener?.('pagehide', () => { void mirror.flush({ keepalive: true }); });
  installed = { mirror, flush: mirror.flush };
  return installed;
}

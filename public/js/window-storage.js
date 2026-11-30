// Pure storage adapter: safe to import from Node-based prompt tests.
export const windowId = globalThis.__PRT_WINDOW_ID
  || (typeof location !== 'undefined' ? new URL(location.href).searchParams.get('readerWindow') : '') || 'main';
// Genuinely per-window state: which tabs/paper/conversation/folder this window shows and its panel layout.
// Durable preferences (theme, colours, font sizes, conversation sharing mode…) are never listed here:
// a new window must inherit them instead of starting from defaults.
const localKeys = new Set(['reader.workspace.v1', 'reader.ui', 'reader.panels', 'reader.activeSession',
  'reader.currentFolder.v1', 'reader.session.scope']);
// `reader.ui` mixes per-window layout (side widths, collapsed sides) with the durable `style`
// object. Secondary windows keep their own layout but read and write the one shared `style`
// stored in the main `reader.ui` record (which is also what the backend mirror persists).
const SHARED_UI_KEY = 'reader.ui';
export const storageKey = (key, id = windowId) => id === 'main' || !localKeys.has(key) ? key : `reader.window.${id}.${key}`;
const parse = (raw) => { try { const v = JSON.parse(raw || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; } };

function getItem(key, id = windowId) {
  const store = globalThis.localStorage;
  const own = store?.getItem(storageKey(key, id)) ?? null;
  if (key !== SHARED_UI_KEY || id === 'main' || !store) return own;
  const shared = parse(store.getItem(SHARED_UI_KEY)).style;
  if (!shared) return own;
  const local = parse(own);
  return JSON.stringify({ ...local, style: { ...(local.style || {}), ...shared } });
}

function setItem(key, value, id = windowId) {
  const store = globalThis.localStorage;
  store?.setItem(storageKey(key, id), value);
  if (key !== SHARED_UI_KEY || id === 'main' || !store) return;
  const style = parse(value).style;
  if (!style) return;
  const main = parse(store.getItem(SHARED_UI_KEY));
  store.setItem(SHARED_UI_KEY, JSON.stringify({ ...main, style: { ...(main.style || {}), ...style } }));
}

export const windowStorage = {
  getItem: (key) => getItem(key),
  setItem: (key, value) => setItem(key, value),
  removeItem: (key) => globalThis.localStorage?.removeItem(storageKey(key)),
};
export const sharedUiStorage = { getItem, setItem };

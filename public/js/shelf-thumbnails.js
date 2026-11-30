/** Library cover thumbnails: memory + IndexedDB cache in front of a small render queue.
 * Keys carry path + mtime + size, so an edited PDF never shows a stale cover.
 * No DOM access here; the caller owns cards and decides which requests are still wanted. */

const idle = fn => (typeof globalThis.requestIdleCallback === 'function'
  ? globalThis.requestIdleCallback(fn, { timeout: 60 }) : setTimeout(fn, 16));

/** Physical cover width for a card image, in 128px steps so small layout changes reuse a render. */
export function shelfThumbnailWidth(cssWidth, devicePixelRatio = 1) {
  const pixels = Math.max(0, Number(cssWidth) || 0) * Math.max(1, Number(devicePixelRatio) || 1);
  return Math.min(1792, Math.max(384, Math.ceil(pixels / 128) * 128));
}

export const shelfThumbnailKey = paper => `${paper?.path || paper?.name || ''}:${paper?.mtime || ''}:${paper?.size || ''}`;

/** IndexedDB store of { key, blob, width, numPages, at }. Every failure degrades to a cache miss. */
export function createIdbThumbnailStore({ indexedDB = globalThis.indexedDB, name = 'prt-shelf-thumbnails', maxEntries = 600 } = {}) {
  let opening = null;
  const open = () => opening ||= new Promise(resolve => {
    if (!indexedDB) return resolve(null);
    let request;
    try { request = indexedDB.open(name, 1); } catch { return resolve(null); }
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore('covers', { keyPath: 'key' });
      store.createIndex('at', 'at');
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); opening = null; };
      resolve(db);
    };
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
  const transact = async (mode, work) => {
    const db = await open();
    if (!db) return null;
    return new Promise(resolve => {
      let result = null;
      try {
        const tx = db.transaction('covers', mode);
        const request = work(tx.objectStore('covers'));
        if (request) request.onsuccess = () => { result = request.result ?? null; };
        tx.oncomplete = () => resolve(result);
        tx.onerror = tx.onabort = () => resolve(null);
      } catch { resolve(null); }
    });
  };
  const prune = () => transact('readwrite', store => {
    const count = store.count();
    count.onsuccess = () => {
      let extra = count.result - maxEntries;
      if (extra <= 0) return;
      const cursor = store.index('at').openCursor();
      cursor.onsuccess = () => {
        const row = cursor.result;
        if (!row || extra-- <= 0) return;
        row.delete();
        row.continue();
      };
    };
    return null;
  });
  let writes = 0;
  return {
    async get(key) {
      const row = await transact('readonly', store => store.get(key));
      return row && typeof Blob !== 'undefined' && row.blob instanceof Blob && row.width > 0 ? row : null;
    },
    async put(key, { blob, width, numPages }) {
      await transact('readwrite', store => store.put({ key, blob, width, numPages, at: Date.now() }));
      if (++writes % 20 === 1) await prune();
    },
  };
}

/**
 * render(url, { signal, width }) -> Promise<{ blob, numPages }>
 * request({ key, url, width, wanted, onPartial }) -> Promise<{ url, width, numPages } | null>
 *   wanted(): checked right before a render starts and when cancelUnwanted() runs.
 *   onPartial(record): a smaller cached cover to show while the sharper one renders.
 */
export function createShelfThumbnails({
  render, store = null, concurrency = 2, memoryLimit = 240, schedule = idle,
  createUrl = blob => URL.createObjectURL(blob), revokeUrl = url => URL.revokeObjectURL(url), inUse = () => false,
} = {}) {
  const memory = new Map();
  const pending = new Map();
  const queue = [];
  const running = new Set();
  const stats = { requests: 0, memoryHits: 0, diskHits: 0, rendered: 0, skipped: 0, failed: 0 };
  let active = 0;
  let scheduled = false;

  const drop = record => { if (record && !inUse(record.url)) revokeUrl(record.url); };
  const touch = (key, record) => { memory.delete(key); memory.set(key, record); return record; };
  const remember = (key, blob, width, numPages) => {
    const previous = memory.get(key);
    if (previous && previous.width >= width) return touch(key, previous);
    const record = { url: createUrl(blob), width, numPages: Number(numPages) || 0 };
    memory.delete(key);
    memory.set(key, record);
    drop(previous);
    while (memory.size > memoryLimit) {
      const [oldKey, old] = memory.entries().next().value;
      memory.delete(oldKey);
      drop(old);
    }
    return record;
  };
  const wantedJob = job => job.wanters.some(wanted => { try { return wanted(); } catch { return false; } });
  const finish = (job, value, error) => {
    if (pending.get(job.key) === job) pending.delete(job.key);
    if (error) job.reject(error); else job.resolve(value);
  };

  const start = () => {
    while (active < concurrency && queue.length) {
      const job = queue.shift();
      if (!wantedJob(job)) { stats.skipped++; finish(job, null); continue; }
      const cached = memory.get(job.key);
      if (cached && cached.width >= job.width) { finish(job, touch(job.key, cached)); continue; }
      active++;
      stats.rendered++;
      const controller = new AbortController();
      const entry = { job, controller };
      job.entry = entry;
      running.add(entry);
      Promise.resolve().then(() => render(job.url, { signal: controller.signal, width: job.width }))
        .then(({ blob, numPages }) => {
          if (controller.signal.aborted) { finish(job, null); return; }
          const record = remember(job.key, blob, job.width, numPages);
          if (store) schedule(() => { store.put(job.key, { blob, width: job.width, numPages }).catch(() => {}); });
          finish(job, record);
        })
        .catch(error => {
          if (controller.signal.aborted) finish(job, null);
          else { stats.failed++; finish(job, null, error); }
        })
        .finally(() => { running.delete(entry); active--; pump(); });
    }
  };
  // Starting a render waits for an idle slot so scrolling and typing stay ahead of cover work.
  const pump = () => {
    if (scheduled || active >= concurrency || !queue.length) return;
    scheduled = true;
    schedule(() => { scheduled = false; start(); pump(); });
  };

  return {
    stats,
    peek: key => memory.get(key) || null,
    async request({ key, url, width, wanted = () => true, onPartial = null }) {
      stats.requests++;
      const hit = memory.get(key);
      if (hit && hit.width >= width) { stats.memoryHits++; return touch(key, hit); }
      const inflight = pending.get(key);
      if (inflight && inflight.width >= width) { inflight.wanters.push(wanted); return inflight.promise; }
      if (hit) onPartial?.(hit);
      const row = store ? await store.get(key).catch(() => null) : null;
      if (row) {
        const record = remember(key, row.blob, row.width, row.numPages);
        if (row.width >= width) { stats.diskHits++; return record; }
        onPartial?.(record);
      }
      const again = pending.get(key);
      if (again && again.width >= width) { again.wanters.push(wanted); return again.promise; }
      if (!wanted()) { stats.skipped++; return null; }
      const job = { key, url, width, wanters: [wanted] };
      job.promise = new Promise((resolve, reject) => { job.resolve = resolve; job.reject = reject; });
      pending.set(key, job);
      queue.push(job);
      pump();
      return job.promise;
    },
    /** Drop queued work no card wants any more. Renders already running (at most `concurrency`)
     *  finish into the cache: aborting would throw away a cover that is nearly done. */
    cancelUnwanted() {
      for (let i = queue.length - 1; i >= 0; i--) {
        if (!wantedJob(queue[i])) { stats.skipped++; finish(queue.splice(i, 1)[0], null); }
      }
    },
    /** Stop everything, e.g. before a PDF on the shelf is moved or deleted. */
    cancelAll() {
      for (const job of queue.splice(0)) finish(job, null);
      for (const entry of running) entry.controller.abort();
    },
    get active() { return active; },
    get queued() { return queue.length; },
  };
}

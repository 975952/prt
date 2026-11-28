/** Dedicated, separate-origin PDF service. No app.js, credentials or model API. */
import { createPdfPaperAccess } from './pdfview.js';
import { normalizePdfImageOptions } from './pdf-image-budget.js';

const bootstrap = new URLSearchParams(location.hash.slice(1));
const token = bootstrap.get('token') || '';
const workerId = bootstrap.get('workerId') || crypto.randomUUID();
history.replaceState(null, '', location.pathname);
if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid PDF service authorization');
// PDF.js schedules canvas work with animation frames. Hidden frames and native
// service windows can suspend them even while their authenticated jobs are live.
window.requestAnimationFrame = callback => setTimeout(() => callback(performance.now()), 0);
window.cancelAnimationFrame = handle => clearTimeout(handle);
const nativeFetch = window.fetch.bind(window);
window.fetch = (input, init = {}) => {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const url = new URL(raw, location.href);
  if (url.protocol === 'blob:') return nativeFetch(input, { ...init, credentials: 'omit' });
  if (url.origin !== location.origin) return Promise.reject(new Error('PDF service only accesses its own origin'));
  const headers = new Headers(input instanceof Request ? input.headers : init.headers);
  if (url.pathname.startsWith('/api/integration/worker/')) headers.set('X-PRT-Worker', token);
  return nativeFetch(input, { ...init, headers, credentials: 'omit' });
};
const jobs = new Map();
let stopped = false;
async function rpc(path, body) {
  const response = await fetch('/api/integration/worker/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(12000),
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error?.message || 'PDF service unavailable'), { code: data.error?.code });
  return data;
}
async function execute(job) {
  if (jobs.has(job.jobId) || jobs.size >= 2) return;
  const controller = new AbortController();
  const access = createPdfPaperAccess({ maxDocuments: 1, maxCachedPages: 4, idleMs: 0, defaultTimeoutMs: 30000 });
  const record = { controller, access };
  jobs.set(job.jobId, record);
  const remaining = Math.max(1, Math.min(45000, job.deadlineAt - Date.now()));
  const timer = setTimeout(() => controller.abort(new DOMException('PDF work deadline exceeded', 'TimeoutError')), remaining);
  let acknowledgement;
  try {
    if (job.deadlineAt <= Date.now() || !Number.isInteger(job.pdfPage) || job.pdfPage < 1) throw new Error('Expired or invalid PDF job');
    const url = `/api/integration/worker/pdf?workerId=${encodeURIComponent(workerId)}&ticket=${encodeURIComponent(job.ticket)}`;
    let result;
    if (job.method === 'paper.text') {
      const row = await access.readPage(url, job.pdfPage, { signal: controller.signal, timeoutMs: remaining });
      result = { text: row.text, pdfPage: row.page, pageCount: row.numPages, extractionMethod: 'pdf-text' };
    } else if (job.method === 'paper.image') {
      const limits = normalizePdfImageOptions({ maxDim: job.maxDim ?? 1400 });
      const image = await access.renderPageImage(url, job.pdfPage, { ...limits, signal: controller.signal, timeoutMs: remaining });
      result = { data: image.dataUrl.slice('data:image/jpeg;base64,'.length), mimeType: 'image/jpeg', width: image.width,
        height: image.height, pdfPage: image.page, pageCount: image.numPages, extractionMethod: 'pdf-render' };
    } else throw new Error('Unknown PDF job');
    if (controller.signal.aborted) throw controller.signal.reason;
    acknowledgement = { status: 'completed', result };
  } catch (error) {
    acknowledgement = { status: controller.signal.aborted ? 'cancelled' : 'failed',
      error: { code: error.code || (error.name === 'TimeoutError' ? 'RENDER_TIMEOUT' : 'PDF_READ_FAILED'), message: String(error.message || 'PDF read failed').slice(0, 400) } };
  } finally {
    clearTimeout(timer);
    await access.clear();
    // The slot is only released after retiring the actual PDF resource.
    jobs.delete(job.jobId);
  }
  try { await rpc('ack', { workerId, jobId: job.jobId, ...acknowledgement }); } catch { /* Broker expires unacknowledged jobs. */ }
}
async function poll() {
  while (!stopped) {
    try {
      const response = await rpc('poll', { workerId, capacity: 2 - jobs.size });
      for (const id of response.cancel || []) jobs.get(id)?.controller.abort(new DOMException('Cancelled', 'AbortError'));
      if (response.job) void execute(response.job);
    } catch { /* Retry heartbeat; no local job is replayed. */ }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
}
addEventListener('pagehide', () => { stopped = true; for (const job of jobs.values()) job.controller.abort(); });
void poll();

import { checkPdfImageBytes, normalizePdfImageOptions, pdfImageSize } from './pdf-image-budget.js';
import { runWithDeadline } from './task-deadline.js';

/** Integration worker building block, deliberately not connected to app.js or
 * an HTTP endpoint yet. authorizeRead is a trusted backend adapter: on EVERY
 * call it must check the grant and current content revision and return a
 * version-pinned, same-origin PDF URL. A query/cache key alone cannot freeze
 * PDF range reads; the future backend must enforce the read handle as well. */
const fail = (code, message) => Object.assign(new Error(message), { code });
const checkAbort = signal => { if (signal?.aborted) throw signal.reason || new DOMException('Cancelled', 'AbortError'); };
const identity = value => {
  if (typeof value !== 'string' || !value.length || value.length > 128 || /[^A-Za-z0-9_-]/.test(value)) throw fail('INVALID_ARGUMENT', 'Invalid document identity');
  return value;
};
function requestOf(request) {
  return Object.freeze({ libraryId: identity(request?.libraryId), paperId: identity(request?.paperId),
    documentRevision: identity(request?.documentRevision) });
}
function assertSnapshot(snapshot, request) {
  if (!snapshot || snapshot.libraryId !== request.libraryId || snapshot.paperId !== request.paperId) {
    throw fail('PERMISSION_DENIED', 'The authorized document does not match this request');
  }
  if (snapshot.documentRevision !== request.documentRevision) throw fail('DOCUMENT_CHANGED', 'The document content has changed');
}
function resourceUrl(snapshot) {
  const raw = snapshot.url;
  if (typeof raw !== 'string' || !raw.startsWith('/') || raw.startsWith('//') || /[\\\u0000-\u0020#]/.test(raw)) {
    throw fail('INVALID_READ_HANDLE', 'Expected an authorized same-origin PDF read handle');
  }
  const url = new URL(raw, 'http://prt.invalid');
  if (url.origin !== 'http://prt.invalid') throw fail('INVALID_READ_HANDLE', 'Read handle must remain on the prt service');
  // Cache keys include library, business identity and content revision. These
  // are not credentials and do not replace backend authorization.
  url.searchParams.set('prtLibraryId', snapshot.libraryId);
  url.searchParams.set('prtPaperId', snapshot.paperId);
  url.searchParams.set('prtDocumentRevision', snapshot.documentRevision);
  return `${url.pathname}${url.search}`;
}
function pageNumber(value) {
  if (!Number.isInteger(value) || value < 1) throw fail('INVALID_ARGUMENT', 'PDF page must be a positive integer');
  return value;
}

export function createIntegrationReader({ access, authorizeRead, maxConcurrent = 2, maxPending = 16 } = {}) {
  if (!access || typeof authorizeRead !== 'function') throw new TypeError('PDF access and a trusted authorization adapter are required');
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 4 ||
      !Number.isInteger(maxPending) || maxPending < 0 || maxPending > 64) throw new RangeError('Invalid PDF work limits');
  let active = 0;
  const pending = [];
  function drain() {
    while (active < maxConcurrent && pending.length) {
      const job = pending.shift();
      job.signal?.removeEventListener('abort', job.cancel);
      if (job.signal?.aborted) { job.reject(job.signal.reason || new DOMException('Cancelled', 'AbortError')); continue; }
      active++;
      job.resolve(() => { active--; drain(); });
    }
  }
  function enter(signal) {
    checkAbort(signal);
    if (active < maxConcurrent) { active++; return Promise.resolve(() => { active--; drain(); }); }
    if (pending.length >= maxPending) return Promise.reject(fail('RESOURCE_BUSY', 'PDF work queue is full'));
    return new Promise((resolve, reject) => {
      const job = { signal, resolve, reject };
      job.cancel = () => {
        const index = pending.indexOf(job);
        if (index >= 0) pending.splice(index, 1);
        signal?.removeEventListener('abort', job.cancel);
        reject(signal.reason || new DOMException('Cancelled', 'AbortError'));
      };
      pending.push(job);
      signal?.addEventListener('abort', job.cancel, { once: true });
      if (signal?.aborted) job.cancel();
    });
  }
  async function authorize(request, signal) {
    checkAbort(signal);
    const snapshot = await runWithDeadline(child => authorizeRead(request, { signal: child }), { signal, timeoutMs: 120000 });
    checkAbort(signal); assertSnapshot(snapshot, request);
    return { ...request, url: resourceUrl({ ...snapshot, ...request }) };
  }
  async function run(input, options, operation) {
    const request = requestOf(input), timeoutMs = options?.timeoutMs ?? 30000;
    if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) throw fail('INVALID_ARGUMENT', 'Invalid read deadline');
    return runWithDeadline(async signal => {
      // An unauthorized request never consumes a work slot or accesses a cache.
      await authorize(request, signal);
      const leave = await enter(signal);
      let operationPending = false, consumerDone = false, released = false;
      const releaseWhenSettled = () => {
        if (consumerDone && !operationPending && !released) { released = true; leave(); }
      };
      try {
        const snapshot = await authorize(request, signal); // The grant may expire while queued.
        operationPending = true;
        const work = Promise.resolve().then(() => {
          checkAbort(signal);
          return operation(snapshot.url, { ...options, signal });
        });
        // A timeout releases the caller, not a still-running worker's slot.
        // Quarantine a misbehaving adapter until its work really settles; the
        // host may only replace it after a confirmed worker-destruction ack.
        const settled = () => { operationPending = false; releaseWhenSettled(); };
        work.then(settled, settled);
        const result = await runWithDeadline(() => work, { signal, timeoutMs });
        checkAbort(signal);
        await authorize(request, signal); // Also protects cache hits and late completion.
        return { ...result, source: request };
      } finally { consumerDone = true; releaseWhenSettled(); }
    }, { signal: options?.signal, timeoutMs });
  }
  return Object.freeze({
    readText(request, pdfPage, options = {}) {
      const n = pageNumber(pdfPage);
      return run(request, options, async (url, scoped) => {
        const result = await access.readPage(url, n, scoped);
        if (result.page !== n || !Number.isInteger(result.numPages) || n > result.numPages || typeof result.text !== 'string') {
          throw fail('INVALID_PDF_RESULT', 'PDF text result does not match the requested page');
        }
        if (!result.text.trim()) throw fail('NO_TEXT_LAYER', 'This page has no usable text layer; request its original image');
        return { kind: 'text', pdfPage: n, numPages: result.numPages, text: result.text, extractionMethod: 'pdf-text' };
      });
    },
    renderImage(request, pdfPage, options = {}) {
      const n = pageNumber(pdfPage), limits = normalizePdfImageOptions(options);
      return run(request, options, async (url, scoped) => {
        const result = await access.renderPageImage(url, n, { ...scoped, ...limits });
        if (result.page !== n || !Number.isInteger(result.numPages) || n > result.numPages) {
          throw fail('INVALID_PDF_RESULT', 'PDF image result does not match the requested page');
        }
        const size = pdfImageSize(result, limits);
        const byteLength = checkPdfImageBytes(result.dataUrl, limits.maxBytes);
        return { kind: 'image', pdfPage: n, numPages: result.numPages, ...size, byteLength,
          mimeType: 'image/jpeg', data: result.dataUrl.slice('data:image/jpeg;base64,'.length), extractionMethod: 'pdf-render' };
      });
    },
    stats() { return { active, pending: pending.length }; },
  });
}

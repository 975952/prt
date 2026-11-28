'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const WINDOW_METHODS = { prt_open_paper: 'paper.open', prt_navigate: 'paper.navigate', prt_locate_quote: 'paper.locate' };
const JOB_METHODS = { prt_read_page_text: 'paper.text', prt_render_page_image: 'paper.image' };
const BROKER_METHODS = new Set([...Object.keys(WINDOW_METHODS), ...Object.keys(JOB_METHODS),
  'prt_get_context', 'prt_get_job', 'prt_cancel_job', 'prt_resolve_evidence']);
const WINDOW_TTL = 7000;
const COMMAND_TTL = 8000;
const JOB_TTL = 45000;
const RETENTION = 24 * 60 * 60 * 1000;
const MAX_PAPER_BYTES = 256 * 1024 * 1024;
const MAX_IMAGE_B64 = 5592408;
const MAX_TEXT = 262144;
const JOB_FILE_NAME = /^job_[0-9a-f]{32}\.json(?![\s\S])/;
const MAX_JOB_FILES = 256;
const MAX_JOB_STORE_BYTES = 128 * 1024 * 1024;
const JOB_RESERVATION = 7 * 1024 * 1024;
const id = (prefix) => `${prefix}_${crypto.randomBytes(16).toString('hex')}`;
const identifier = (value) => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value) && !value.endsWith('\n');
const revision = (value) => identifier(value) || Number.isSafeInteger(value) && value >= 0;
const page = (value) => Number.isSafeInteger(value) && value > 0 && value <= 1000000;
const elapsed = (deadlineAt) => deadlineAt <= Date.now();

class BrokerError extends Error {
  constructor(code, details) { super(code); this.code = code; this.details = details; }
}

function guard(actor, capability = 'read', paperId) {
  if (actor?.assertActive?.() === false || !Number.isSafeInteger(actor?.expiresAt) || elapsed(actor.expiresAt)) throw new BrokerError('connection_expired');
  if (actor.localAdmin === true) return;
  if (!actor?.capabilities?.includes('read') || !actor.capabilities.includes(capability) ||
      (paperId && actor.paperIds !== '*' && !actor.paperIds?.includes(paperId))) throw new BrokerError('permission_denied');
}

function sameView(one, two) {
  return ['windowId', 'tabId', 'paperId', 'documentRevision', 'viewRevision', 'pdfPage'].every(field => one[field] === two[field]) &&
    JSON.stringify(one.selection ?? null) === JSON.stringify(two.selection ?? null);
}

function selectionFrom(body) {
  if (body.selection == null) return null;
  const { text, pdfPage, rects } = body.selection;
  if (!body.paperId || !body.documentRevision || typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > 8192 || !page(pdfPage) ||
      (rects != null && (!Array.isArray(rects) || rects.length > 128))) throw new BrokerError('invalid_context');
  const selection = { text, pdfPage };
  if (rects != null) selection.rects = rects.map(rect => {
    const { x, y, w, h } = rect || {};
    if (![x, y, w, h].every(n => Number.isFinite(n) && n >= 0 && n <= 1) || !w || !h || x + w > 1.000001 || y + h > 1.000001) {
      throw new BrokerError('invalid_context');
    }
    return { x, y, w, h };
  });
  return selection;
}

function contextFrom(body) {
  if (!identifier(body?.windowId) || !revision(body.viewRevision) ||
      !['tabId', 'paperId', 'documentRevision'].every(field => body[field] == null || identifier(body[field])) ||
      body.pdfPage != null && body.pdfPage !== 0 && !page(body.pdfPage)) throw new BrokerError('invalid_context');
  return { windowId: body.windowId, tabId: body.tabId ?? null, paperId: body.paperId ?? null,
    documentRevision: body.documentRevision ?? null, viewRevision: body.viewRevision, pdfPage: body.pdfPage ?? null,
    selection: selectionFrom(body), focused: body.focused === true, updatedAt: Date.now() };
}

function terminal(record, outcome) {
  if (!record.outcome) { record.outcome = outcome; record.notify?.(); }
}

const waitUntil = (record) => record.outcome ? Promise.resolve() : new Promise(resolve => {
  const timeout = setTimeout(resolve, Math.max(0, record.deadlineAt - Date.now()));
  record.notify = () => { clearTimeout(timeout); resolve(); };
});

function checkedResult(method, result) {
  if (!result || typeof result !== 'object') throw new BrokerError('invalid_worker_result');
  const numPages = result.numPages ?? result.pageCount;
  const extras = page(numPages) ? { numPages } : {};
  if (method === 'paper.text') {
    if (typeof result.text !== 'string' || Buffer.byteLength(result.text) > MAX_TEXT) throw new BrokerError('invalid_worker_result');
    return { ...extras, text: result.text, textStatus: result.text.trim() ? 'available' : 'no_text' };
  }
  const { mimeType, data, width, height } = result;
  if (typeof data !== 'string' || data.length > MAX_IMAGE_B64 || data.length < 12 || data.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(data) || !page(width) || !page(height) || width > 4096 || height > 4096 ||
      width * height > 4_000_000) throw new BrokerError('invalid_worker_result');
  const prefix = Buffer.from(data.slice(0, 12), 'base64');
  const png = prefix.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const jpeg = prefix[0] === 255 && prefix[1] === 216 && prefix[2] === 255;
  if (!(mimeType === 'image/png' && png) && !(mimeType === 'image/jpeg' && jpeg)) throw new BrokerError('invalid_worker_result');
  return { ...extras, width, height, image: { mimeType, data } };
}

class OperationBroker {
  constructor({ getPaper, pinPdf, stateDir } = {}) {
    this.getPaper = getPaper;
    this.pinPdf = pinPdf;
    this.stateDir = stateDir;
    this.windows = new Map();
    this.commands = new Map();
    this.jobs = new Map();
    this.runningJob = null;
    if (stateDir) {
      fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
      this.pruneJobStore();
    }
  }

  windowPoll(body) {
    const context = contextFrom(body);
    for (const [windowId, item] of this.windows) if (elapsed(item.updatedAt + WINDOW_TTL)) this.windows.delete(windowId);
    if (this.windows.size >= 64 && !this.windows.has(context.windowId)) throw new BrokerError('too_many_windows');
    this.windows.set(context.windowId, context);
    const command = this.commands.get(context.windowId);
    if (!command || command.dispatched || command.outcome || elapsed(command.deadlineAt)) return { command: null };
    try { guard(command.actor, 'window:control', command.params.paperId); }
    catch { terminal(command, { status: 'permission_denied' }); return { command: null }; }
    if (!sameView(context, command.expected)) { terminal(command, { status: 'conflict' }); return { command: null }; }
    command.dispatched = true;
    const { params } = command;
    return { command: { commandId: command.commandId, method: command.method, deadlineAt: command.deadlineAt,
      windowId: context.windowId, tabId: context.tabId, viewRevision: context.viewRevision,
      expectedPaperId: context.paperId, expectedDocumentRevision: context.documentRevision, expectedPdfPage: context.pdfPage,
      paperId: params.paperId, documentRevision: params.documentRevision, pdfPage: params.pdfPage ?? 1,
      relativePath: command.relativePath, ...(params.quote ? { quote: params.quote } : {}) } };
  }

  async windowAuthorize({ windowId, commandId, context } = {}) {
    const command = this.commands.get(windowId);
    if (!command?.dispatched || command.commandId !== commandId || command.outcome || elapsed(command.deadlineAt)) throw new BrokerError('command_expired');
    guard(command.actor, 'window:control', command.params.paperId);
    if (context && !sameView(command.expected, contextFrom(context))) throw new BrokerError('command_conflict');
    await this.getPaper(command.params, command.actor);
    guard(command.actor, 'window:control', command.params.paperId);
    if (elapsed(command.deadlineAt) || this.commands.get(windowId) !== command || command.outcome) throw new BrokerError('command_expired');
    return { authorized: true };
  }

  windowAck({ commandId, windowId, status, context } = {}) {
    const command = this.commands.get(windowId);
    if (!command?.dispatched || command.commandId !== commandId || command.outcome || elapsed(command.deadlineAt)) throw new BrokerError('command_expired');
    if (!['applied', 'conflict', 'failed'].includes(status)) throw new BrokerError('invalid_command_result');
    const actual = contextFrom(context);
    if (actual.windowId !== windowId) throw new BrokerError('invalid_command_result');
    if (status === 'applied' && (actual.paperId !== command.params.paperId || actual.documentRevision !== command.params.documentRevision ||
        actual.pdfPage !== (command.params.pdfPage ?? 1) || (command.method !== 'paper.open' && actual.tabId !== command.expected.tabId))) {
      status = 'conflict';
    }
    this.windows.set(windowId, actual);
    terminal(command, { status, ...(status === 'applied' ? { context: actual } : {}) });
    return { accepted: true };
  }

  async workerPoll({ workerId } = {}) {
    if (!identifier(workerId)) throw new BrokerError('invalid_worker');
    if (this.runningJob) {
      const job = this.runningJob;
      let stop = job.outcome || elapsed(job.deadlineAt);
      try { guard(job.actor, 'read', job.paperId); } catch { stop = true; }
      return { job: null, cancel: stop && job.workerId === workerId ? [job.jobId] : [] };
    }
    for (const job of this.jobs.values()) {
      if (job.outcome || job.workerId) continue;
      if (elapsed(job.deadlineAt)) { this.finishJob(job, { status: 'expired' }); continue; }
      job.workerId = workerId;
      this.runningJob = job;
      try {
        guard(job.actor, 'read', job.paperId);
        const pinned = await this.pinPdf({ paperId: job.paperId, documentRevision: job.documentRevision }, job.actor);
        guard(job.actor, 'read', job.paperId);
        if (!Buffer.isBuffer(pinned.bytes) || pinned.bytes.length > MAX_PAPER_BYTES) throw new BrokerError('pdf_too_large');
        if (elapsed(job.deadlineAt) || job.outcome || this.runningJob !== job) throw new BrokerError('job_expired');
        job.bytes = pinned.bytes;
        job.ticket = id('ticket');
        return { job: { jobId: job.jobId, method: job.method, paperId: job.paperId, documentRevision: job.documentRevision,
          pdfPage: job.pdfPage, maxDim: job.maxDim, ticket: job.ticket, deadlineAt: job.deadlineAt }, cancel: [] };
      } catch (err) {
        if (job.outcome?.status === 'cancelling') this.setJobOutcome(job, { status: 'cancelled' });
        else this.finishJob(job, { status: 'failed', code: err.code || 'pdf_unavailable' });
        if (this.runningJob === job) this.runningJob = null;
        this.releaseJob(job);
      }
    }
    return { job: null, cancel: [] };
  }

  workerRange(workerId, ticket) {
    const job = this.runningJob;
    if (!job?.ticket || job.ticket !== ticket || job.workerId !== workerId || job.outcome || elapsed(job.deadlineAt)) throw new BrokerError('invalid_pdf_ticket');
    guard(job.actor, 'read', job.paperId);
    return job.bytes;
  }

  async workerAck({ workerId, jobId, status, result } = {}) {
    const job = this.runningJob;
    if (!job || !job.ticket || job.workerId !== workerId || job.jobId !== jobId || job.acknowledging) throw new BrokerError('job_not_found');
    if (!['completed', 'failed', 'cancelled'].includes(status)) throw new BrokerError('invalid_worker_result');
    job.acknowledging = true;
    try {
      if (job.outcome) return { accepted: true };
      if (elapsed(job.deadlineAt)) { this.finishJob(job, { status: 'expired' }); return { accepted: true }; }
      const params = { paperId: job.paperId, documentRevision: job.documentRevision };
      guard(job.actor, 'read', job.paperId);
      if (status === 'completed') {
        await this.getPaper(params, job.actor);
        guard(job.actor, 'read', job.paperId);
        if (elapsed(job.deadlineAt) || job.outcome || this.runningJob !== job) throw new BrokerError('job_expired');
        this.finishJob(job, { status, ...checkedResult(job.method, result), evidenceId: job.jobId });
      } else {
        const code = status === 'failed' && /^[a-z_]{1,64}$/.test(result?.code || '') ? result.code : undefined;
        this.finishJob(job, { status, ...(code ? { code } : {}) });
      }
    } catch (err) {
      this.finishJob(job, { status: 'failed', code: err.code || 'pdf_unavailable' });
    } finally {
      if (job.outcome?.status === 'cancelling') this.setJobOutcome(job, { status: 'cancelled' });
      if (this.runningJob === job) this.runningJob = null;
      job.bytes = null;
      this.releaseJob(job);
    }
    return { accepted: true };
  }

  workerGone(workerId) {
    const job = this.runningJob;
    if (!job || job.workerId !== workerId) return;
    if (job.ticket) this.runningJob = null;
    job.bytes = null;
    if (job.outcome?.status === 'cancelling') this.setJobOutcome(job, { status: 'cancelled' });
    else this.finishJob(job, { status: 'failed', code: 'worker_lost' });
    this.releaseJob(job);
  }

  releaseJob(job) {
    if (this.stateDir && !job.waiting && this.runningJob !== job) this.jobs.delete(job.jobId);
  }

  pruneJobStore() {
    if (!this.stateDir) return;
    let count = 0, bytes = 0, reserved = 0;
    for (const name of fs.readdirSync(this.stateDir)) {
      if (!JOB_FILE_NAME.test(name)) continue;
      const filename = path.join(this.stateDir, name);
      const stat = fs.lstatSync(filename);
      if (!stat.isFile()) continue;
      const job = this.jobs.get(name.slice(0, -5));
      if (!job && elapsed(stat.mtimeMs + RETENTION)) {
        fs.unlinkSync(filename);
        continue;
      }
      if (job && !job.outcome) reserved += JOB_RESERVATION;
      count++;
      bytes += stat.size;
    }
    return { count, bytes, reserved };
  }

  jobRecord(job) {
    return { jobId: job.jobId, paperId: job.paperId, documentRevision: job.documentRevision, pdfPage: job.pdfPage,
      ...(job.outcome || { status: job.workerId ? 'running' : 'queued' }) };
  }

  persistJob(job, outcome) {
    if (!this.stateDir) return;
    const record = { jobId: job.jobId, paperId: job.paperId, documentRevision: job.documentRevision, pdfPage: job.pdfPage,
      scopeId: job.scopeId, createdAt: job.createdAt, outcome };
    const filename = path.join(this.stateDir, `${job.jobId}.json`);
    const tmp = `${filename}.${crypto.randomUUID()}.tmp`;
    const fd = fs.openSync(tmp, 'wx', 0o600);
    try {
      try { fs.writeFileSync(fd, JSON.stringify(record)); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); }
      fs.renameSync(tmp, filename);
    }
    finally { try { fs.unlinkSync(tmp); } catch {} }
  }

  finishJob(job, outcome) {
    if (job.outcome) return;
    this.setJobOutcome(job, outcome);
  }

  setJobOutcome(job, outcome) {
    try { this.persistJob(job, outcome); }
    catch { outcome = { status: 'failed', code: 'job_store_failed' }; }
    job.outcome = outcome;
    job.notify?.();
  }

  findJob(jobId, actor) {
    if (!identifier(jobId) || !/^job_[0-9a-f]{32}$/.test(jobId)) throw new BrokerError('job_not_found');
    let job = this.jobs.get(jobId);
    if (!job && this.stateDir) {
      try {
        const filename = path.join(this.stateDir, `${jobId}.json`);
        const stat = fs.lstatSync(filename);
        if (!stat.isFile() || stat.size > JOB_RESERVATION || elapsed(stat.mtimeMs + RETENTION)) throw new Error('size or age');
        job = JSON.parse(fs.readFileSync(filename, 'utf8'));
        if (!job.outcome || job.outcome.status === 'cancelling') job.outcome = { status: 'interrupted', code: 'app_restarted' };
      } catch { throw new BrokerError('job_not_found'); }
    }
    if (!job || job.scopeId !== actor.scopeId || elapsed(job.createdAt + RETENTION)) throw new BrokerError('job_not_found');
    guard(actor, 'read', job.paperId);
    return job;
  }

  async call(method, params = {}, actor) {
    guard(actor);
    if (method === 'prt_get_context') {
      const candidates = [...this.windows.values()].filter(item => !elapsed(item.updatedAt + WINDOW_TTL) &&
        (!actor.internal || item.windowId === actor.windowId) &&
        (!params.windowId || item.windowId === params.windowId));
      const windows = candidates.filter(item => !item.paperId || actor.localAdmin || actor.paperIds === '*' || actor.paperIds.includes(item.paperId));
      // Only an internal conversation may learn that its own bound reader is
      // showing an unauthorized paper. Never disclose that paper's identity,
      // page or selection, or the existence of another restricted window.
      const readerStatus = windows.some(item => item.paperId) ? 'ready' : windows.length ? 'no_paper'
        : actor.internal ? (candidates.length ? 'paper_not_authorized' : 'window_unavailable') : 'no_authorized_window';
      const paperAccess = actor.localAdmin || actor.paperIds === '*' ? 'all' : actor.paperIds.length ? 'selected' : 'none';
      guard(actor);
      return { windows, readerStatus, paperAccess };
    }
    if (['prt_get_job', 'prt_cancel_job', 'prt_resolve_evidence'].includes(method)) {
      const job = this.findJob(params.jobId ?? params.evidenceId, actor);
      if (method === 'prt_cancel_job' && !job.outcome) this.finishJob(job, { status: job.workerId ? 'cancelling' : 'cancelled' });
      if (job.outcome?.status === 'completed') await this.getPaper({ paperId: job.paperId, documentRevision: job.documentRevision }, actor);
      guard(actor, 'read', job.paperId);
      return this.jobRecord(job);
    }
    if (!identifier(params.paperId) || !identifier(params.documentRevision)) throw new BrokerError('invalid_paper');
    if (Object.hasOwn(WINDOW_METHODS, method)) {
      guard(actor, 'window:control', params.paperId);
      if (actor.internal && params.windowId !== actor.windowId) throw new BrokerError('permission_denied');
      if (!identifier(params.windowId) || !revision(params.viewRevision) ||
          (method !== 'prt_open_paper' || params.pdfPage != null) && !page(params.pdfPage) ||
          method === 'prt_locate_quote' && (typeof params.quote !== 'string' || !params.quote.trim() || params.quote.length > 4096)) {
        throw new BrokerError('invalid_arguments');
      }
      const expected = this.windows.get(params.windowId);
      if (!expected || elapsed(expected.updatedAt + WINDOW_TTL)) throw new BrokerError('window_offline');
      if (expected.viewRevision !== params.viewRevision || (params.tabId ?? null) !== expected.tabId ||
          (method !== 'prt_open_paper' && (expected.paperId !== params.paperId || expected.documentRevision !== params.documentRevision))) return { status: 'conflict' };
      if (expected.paperId) guard(actor, 'window:control', expected.paperId);
      const paper = await this.getPaper(params, actor);
      guard(actor, 'window:control', params.paperId);
      if (elapsed(expected.updatedAt + WINDOW_TTL) || !sameView(expected, this.windows.get(params.windowId) || {})) return { status: 'conflict' };
      if (this.commands.has(params.windowId)) throw new BrokerError('window_busy');
      const command = { expected, params, actor, method: WINDOW_METHODS[method], commandId: id('command'),
        relativePath: paper.relativePath ?? paper.path, deadlineAt: Math.min(Date.now() + COMMAND_TTL, actor.expiresAt) };
      this.commands.set(params.windowId, command);
      try {
        await waitUntil(command);
        guard(actor, 'window:control', params.paperId);
        if (command.outcome?.status === 'applied') await this.getPaper(params, actor);
        guard(actor, 'window:control', params.paperId);
        return { commandId: command.commandId, ...(command.outcome || { status: command.dispatched ? 'outcome_unknown' : 'expired' }) };
      } finally { this.commands.delete(params.windowId); }
    }
    if (!Object.hasOwn(JOB_METHODS, method)) throw new BrokerError('unsupported_tool');
    guard(actor, 'read', params.paperId);
    if (!page(params.pdfPage) || params.maxDim != null && (!page(params.maxDim) || params.maxDim > 4096)) throw new BrokerError('invalid_arguments');
    await this.getPaper(params, actor);
    guard(actor, 'read', params.paperId);
    for (const [jobId, item] of this.jobs) if (item.outcome && item !== this.runningJob && elapsed(item.createdAt + 60000)) this.jobs.delete(jobId);
    if ([...this.jobs.values()].filter(job => !job.outcome).length >= 8 || this.jobs.size >= 64) throw new BrokerError('job_queue_full');
    if (this.stateDir) {
      let space;
      try { space = this.pruneJobStore(); } catch { throw new BrokerError('job_store_failed'); }
      if (space.count >= MAX_JOB_FILES || space.bytes + space.reserved + JOB_RESERVATION > MAX_JOB_STORE_BYTES) throw new BrokerError('job_store_full');
    }
    const createdAt = Date.now();
    const job = { paperId: params.paperId, documentRevision: params.documentRevision, pdfPage: params.pdfPage,
      maxDim: params.maxDim, method: JOB_METHODS[method], jobId: id('job'), actor, scopeId: actor.scopeId,
      createdAt, deadlineAt: Math.min(createdAt + JOB_TTL, actor.expiresAt), waiting: true };
    try { this.persistJob(job, null); } catch { throw new BrokerError('job_store_failed'); }
    this.jobs.set(job.jobId, job);
    await waitUntil(job);
    if (!job.outcome) this.finishJob(job, { status: 'expired' });
    job.waiting = false;
    this.releaseJob(job);
    const result = this.jobRecord(job);
    guard(actor, 'read', job.paperId);
    if (job.outcome?.status === 'completed') await this.getPaper({ paperId: job.paperId, documentRevision: job.documentRevision }, actor);
    guard(actor, 'read', job.paperId);
    return result;
  }
}

module.exports = { OperationBroker, BrokerError, BROKER_METHODS };

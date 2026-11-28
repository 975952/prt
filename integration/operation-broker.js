'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const WINDOW_METHODS = { prt_open_paper: 'paper.open', prt_navigate: 'paper.navigate', prt_locate_quote: 'paper.locate' };
const JOB_METHODS = { prt_read_page_text: 'paper.text', prt_render_page_image: 'paper.image' };
const TOOL_DEFINITIONS = require('./mcp-tools.json');
// App tools are executed by a live prt window with its existing frontend code.
const APP_TOOLS = new Set(['prt_search_web', 'prt_discover_papers', 'prt_search_library_text', 'prt_search_in_paper', 'prt_read_pages',
  'prt_get_outline', 'prt_get_selection', 'prt_read_memory', 'prt_list_folders', 'prt_create_folder', 'prt_move_paper']);
const APP_TOOL_SPECS = new Map(TOOL_DEFINITIONS.filter(([name]) => APP_TOOLS.has(name)).map(([name, , capability, fields]) => [name, { capability, fields }]));
const SLOW_APP_TOOLS = new Set(['prt_search_web', 'prt_discover_papers', 'prt_search_library_text']);
const APP_ENUMS = { mode: ['auto', 'known', 'topic'], scope: ['all', 'folder'] };
const BROKER_METHODS = new Set([...Object.keys(WINDOW_METHODS), ...Object.keys(JOB_METHODS), ...APP_TOOLS,
  'prt_get_context', 'prt_get_job', 'prt_cancel_job', 'prt_resolve_evidence']);
const APP_QUEUE = 8;
const APP_TIMEOUT_SLOW = 90000;
const APP_TIMEOUT = 45000;
const MAX_APP_RESULT = 1024 * 1024;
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
const live = (view) => !!view && !elapsed(view.updatedAt + WINDOW_TTL);

class BrokerError extends Error {
  constructor(code, details) { super(code); this.code = code; this.details = details; }
}

function guard(actor, capability = 'read', paperId) {
  if (actor?.assertActive?.() === false || !Number.isSafeInteger(actor?.expiresAt) || elapsed(actor.expiresAt)) throw new BrokerError('connection_expired');
  if (actor.localAdmin === true) return;
  if (!actor?.capabilities?.includes('read') || !actor.capabilities.includes(capability) ||
      (paperId && actor.paperIds !== '*' && !actor.paperIds?.includes(paperId))) throw new BrokerError('permission_denied');
}

/** Validates app-tool arguments against the shared catalog; the field types match mcp-bridge.js. */
function appArguments(method, params) {
  const { fields } = APP_TOOL_SPECS.get(method);
  const bad = field => new BrokerError('invalid_arguments', { field, message: `Invalid or missing argument "${field}" for ${method}.` });
  for (const key of Object.keys(params)) if (!Object.hasOwn(fields, key)) throw bad(key);
  const args = {};
  for (const [key, spec] of Object.entries(fields)) {
    const value = params[key];
    if (value === undefined || value === null) { if (spec.endsWith('!')) throw bad(key); continue; }
    const type = spec.replace('!', '');
    const ok = type === 'id' ? identifier(value) : type === 'int' ? page(value) :
      type === 'bool' ? typeof value === 'boolean' :
        type === 'strings' ? Array.isArray(value) && value.length <= 8 && value.every(item => typeof item === 'string' && item.length >= 1 && item.length <= 400) :
          typeof value === 'string' && value.trim().length >= 1 && value.length <= 4096 && (!APP_ENUMS[key] || APP_ENUMS[key].includes(value));
    if (!ok) throw bad(key);
    args[key] = value;
  }
  if (method === 'prt_read_pages' && args.toPage != null && (args.toPage < args.fromPage || args.toPage - args.fromPage >= 12)) {
    throw new BrokerError('invalid_arguments', { field: 'toPage', message: 'toPage must be >= fromPage and at most 11 pages after it (12 pages per call).' });
  }
  if (method === 'prt_read_pages' && args.maxChars > 60000) args.maxChars = 60000;
  if (method === 'prt_search_web' && args.limit > 20) args.limit = 20;
  if (method === 'prt_search_library_text' && args.scope === 'folder' && !args.folder) throw bad('folder');
  return args;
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
    this.appCalls = new Map();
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
    const appCall = this.dispatchAppCall(context.windowId);
    const command = this.commands.get(context.windowId);
    if (!command || command.dispatched || command.outcome || elapsed(command.deadlineAt)) return { command: null, appCall };
    try { guard(command.actor, 'window:control', command.params.paperId); }
    catch { terminal(command, { status: 'permission_denied' }); return { command: null, appCall }; }
    if (!sameView(context, command.expected)) { terminal(command, { status: 'conflict' }); return { command: null, appCall }; }
    command.dispatched = true;
    const { params } = command;
    return { appCall, command: { commandId: command.commandId, method: command.method, deadlineAt: command.deadlineAt,
      windowId: context.windowId, tabId: context.tabId, viewRevision: context.viewRevision,
      expectedPaperId: context.paperId, expectedDocumentRevision: context.documentRevision, expectedPdfPage: context.pdfPage,
      paperId: params.paperId, documentRevision: params.documentRevision, pdfPage: params.pdfPage ?? 1,
      relativePath: command.relativePath, ...(params.quote ? { quote: params.quote } : {}) } };
  }

  /** An internal actor's bound window (if it has one), else the focused or most recently updated live window. */
  pickWindow(actor) {
    if (actor?.internal && actor.windowId) return live(this.windows.get(actor.windowId)) ? this.windows.get(actor.windowId) : null;
    const views = [...this.windows.values()].filter(live);
    views.sort((a, b) => (Number(b.focused) - Number(a.focused)) || (b.updatedAt - a.updatedAt));
    return views[0] || null;
  }

  dispatchAppCall(windowId) {
    const queue = this.appCalls.get(windowId);
    if (!queue) return null;
    for (const call of [...queue]) {
      if (!call.outcome && elapsed(call.deadlineAt)) terminal(call, { ok: false, error: { code: 'app_call_expired' } });
    }
    const open = queue.filter(call => !call.outcome);
    if (!open.length || open.some(call => call.dispatched)) return null;
    for (const next of open) {
      try { guard(next.actor, next.capability, next.args.paperId); }
      catch (err) { terminal(next, { ok: false, error: { code: err.code || 'permission_denied' } }); continue; }
      next.dispatched = true;
      return { callId: next.callId, tool: next.tool, args: next.args, deadlineAt: next.deadlineAt, access: next.access };
    }
    return null;
  }

  windowAppResult({ windowId, callId, ok, value, error } = {}) {
    const call = identifier(callId) ? this.appCalls.get(windowId)?.find(item => item.callId === callId) : null;
    if (!call?.dispatched || call.outcome || elapsed(call.deadlineAt)) throw new BrokerError('command_expired');
    if (typeof ok !== 'boolean') throw new BrokerError('invalid_command_result');
    if (ok) {
      const result = value === undefined ? null : value;
      if (Buffer.byteLength(JSON.stringify(result)) > MAX_APP_RESULT) throw new BrokerError('result_too_large');
      terminal(call, { ok: true, value: result });
    } else {
      const code = /^[a-zA-Z_]{1,64}$/.test(error?.code || '') ? error.code : 'app_tool_failed';
      const message = typeof error?.message === 'string' && error.message ? error.message.slice(0, 1000) : undefined;
      terminal(call, { ok: false, error: { code, ...(message ? { message } : {}) } });
    }
    return { accepted: true };
  }

  async appCall(method, params, actor) {
    const { capability } = APP_TOOL_SPECS.get(method);
    guard(actor, capability, params.paperId);
    const args = appArguments(method, params);
    const view = this.pickWindow(actor);
    if (!view) throw new BrokerError('app_window_offline', { message: 'No prt reader window is open. Ask the user to open prt and retry.' });
    const queue = this.appCalls.get(view.windowId) || [];
    if (queue.filter(call => !call.outcome).length >= APP_QUEUE) throw new BrokerError('app_queue_full');
    const call = { callId: id('appcall'), tool: method, args, actor, capability, windowId: view.windowId,
      deadlineAt: Math.min(Date.now() + (SLOW_APP_TOOLS.has(method) ? APP_TIMEOUT_SLOW : APP_TIMEOUT), actor.expiresAt),
      access: { paperIds: actor.localAdmin ? '*' : actor.paperIds, capabilities: [...(actor.capabilities || [])],
        internal: actor.internal === true, conversationId: actor.conversationId ?? null } };
    queue.push(call);
    this.appCalls.set(view.windowId, queue);
    // A window that stops polling cannot answer; fail before the deadline.
    const watch = setInterval(() => {
      if (elapsed(call.deadlineAt)) terminal(call, { ok: false, error: { code: 'app_call_expired' } });
      else if (!live(this.windows.get(call.windowId))) terminal(call, { ok: false, error: { code: 'app_window_offline' } });
    }, 1000);
    try { await waitUntil(call); }
    finally {
      clearInterval(watch);
      const rest = this.appCalls.get(call.windowId);
      if (rest) {
        const index = rest.indexOf(call);
        if (index >= 0) rest.splice(index, 1);
        if (!rest.length) this.appCalls.delete(call.windowId);
      }
    }
    const outcome = call.outcome || { ok: false, error: { code: 'app_call_expired' } };
    guard(actor, capability, params.paperId);
    if (!outcome.ok) throw new BrokerError(outcome.error.code, outcome.error.message ? { message: outcome.error.message } : undefined);
    return outcome.value;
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
    if (APP_TOOLS.has(method)) return this.appCall(method, params, actor);
    if (!identifier(params.paperId)) throw new BrokerError('invalid_paper', { message: 'paperId is required; get it from prt_search_papers, prt_list_papers or prt_get_context.' });
    if (params.documentRevision == null) {
      // Default to the current revision; callers may still pin one.
      guard(actor, Object.hasOwn(WINDOW_METHODS, method) ? 'window:control' : 'read', params.paperId);
      const current = await this.getPaper({ paperId: params.paperId }, actor);
      params = { ...params, documentRevision: current?.documentRevision };
    }
    if (!identifier(params.documentRevision)) throw new BrokerError('invalid_paper', { message: 'Invalid documentRevision; call prt_get_paper for the current one.' });
    if (Object.hasOwn(WINDOW_METHODS, method)) {
      guard(actor, 'window:control', params.paperId);
      if (params.windowId == null) {
        const view = this.pickWindow(actor);
        if (!view) throw new BrokerError('window_offline', { message: 'No live prt reader window. Ask the user to open prt, then call prt_get_context.' });
        params = { ...params, windowId: view.windowId };
      }
      if (params.viewRevision == null) {
        const view = this.windows.get(params.windowId);
        if (!live(view)) throw new BrokerError('window_offline', { message: 'That reader window is not reporting. Call prt_get_context for live windows.' });
        params = { ...params, viewRevision: view.viewRevision, tabId: params.tabId ?? view.tabId };
      }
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

module.exports = { OperationBroker, BrokerError, BROKER_METHODS, APP_TOOLS };

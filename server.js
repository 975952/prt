#!/usr/bin/env node
'use strict';

const http = require('http');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const sec = require('./security');
const modelProfiles = require('./model-profiles');
const { convertPowerPoint, conversionStatus } = require('./powerpoint');
const { createAppService, sameOrigin } = require('./integration/app-service');
const { downloadPublicPdf, MAX_REDIRECTS } = require('./integration/pdf-download');
const { directory: trustedDirectory } = require('./integration/library-fs');
let integrationApp = null;
let integrationAliases = Object.create(null);
const isStablePaperId = value => typeof value === 'string' && value.length === 38 && /^paper_[0-9a-f]{32}$/.test(value);

async function decorateIntegrationPapers(body) {
  if (!integrationApp) return body;
  const status = await integrationApp.refresh();
  integrationAliases = status.migrationEnabled ? status.aliasOwners || Object.create(null) : Object.create(null);
  const listing = await integrationApp.library.call('prt_list_papers', { limit: 20000 }, integrationApp.localActor());
  const mapped = new Map(listing.papers.map(paper => [paper.path, paper]));
  for (const paper of body.papers) {
    const record = mapped.get(paper.path);
    if (!record) { paper.integrationUnavailable = true; continue; }
    Object.assign(paper, { paperId: record.paperId, libraryId: record.libraryId, documentRevision: record.documentRevision,
      locationRevision: record.locationRevision, legacyDocId: record.legacyDocId, notesReady: record.notesReady });
    paper.url = `/api/pdf?paperId=${encodeURIComponent(record.paperId)}&documentRevision=${encodeURIComponent(record.documentRevision)}`;
    if (status.migrationEnabled) paper.docId = record.paperId;
  }
  body.integration = { libraryId: status.libraryId, migrationEnabled: status.migrationEnabled };
  return body;
}

const PROGRESS_TOMBSTONES = '_integrationProgressTombstones';
let progressQueue = Promise.resolve();
function queueProgress(task) {
  const queued = progressQueue.then(task);
  progressQueue = queued.catch(() => {});
  return queued;
}
async function currentProgressAliases() {
  const status = await integrationApp.refresh();
  return status.migrationEnabled ? status.aliasOwners : {};
}
function progressTime(value) {
  return Number.isSafeInteger(value?.ts) && value.ts >= 0 ? value.ts : 0;
}
function mapIntegrationProgress(value, aliases) {
  const { [PROGRESS_TOMBSTONES]: deleted = {}, ...copy } = value;
  if (!Object.keys(aliases).length && !Object.keys(deleted).length) return copy;
  copy.docs = { ...value.docs };
  for (const [legacy, paperId] of Object.entries(aliases)) {
    if (!paperId) continue;
    const floor = deleted[paperId];
    if (floor !== undefined) {
      delete copy.docs[legacy];
      if (copy.lastDoc === legacy) Object.assign(copy, { lastDoc: null, lastUrl: null, lastName: null });
      continue;
    }
    if (value.docs?.[legacy] && (!copy.docs[paperId] || progressTime(value.docs[legacy]) > progressTime(copy.docs[paperId]))) copy.docs[paperId] = value.docs[legacy];
    if (copy.lastDoc === legacy) copy.lastDoc = paperId;
  }
  for (const [paperId, floor] of Object.entries(deleted)) {
    if (progressTime(copy.docs[paperId]) > floor) continue;
    delete copy.docs[paperId];
    if (copy.lastDoc === paperId) Object.assign(copy, { lastDoc: null, lastUrl: null, lastName: null });
  }
  return copy;
}

async function applyTrustedLibraryChange(params, operationId = crypto.randomUUID()) {
  const actor = integrationApp.localActor();
  const plan = await integrationApp.library.call('prt_plan_library_change', params, actor);
  await integrationApp.library.call('approve_library_change', { planId: plan.planId, digest: plan.digest }, actor);
  return integrationApp.dispatch('prt_apply_library_change', { planId: plan.planId, digest: plan.digest, operationId }, actor);
}

async function moveStablePaper(from, destinationPath, action = 'move') {
  const paper = await integrationApp.library.call('resolve_legacy', { path: from }, integrationApp.localActor());
  return applyTrustedLibraryChange({ action, paperId: paper.paperId, documentRevision: paper.documentRevision,
    locationRevision: paper.locationRevision, ...(destinationPath ? { destinationPath } : {}) });
}

async function importStablePaper(absDir, name, folder, bytes) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const final = await uniquePdfNameInDir(absDir, name);
    const destinationPath = folder ? `${folder}/${final}` : final;
    try {
      const paper = await integrationApp.library.importPdf({ destinationPath, bytes, operationId: crypto.randomUUID() }, integrationApp.localActor());
      integrationApp.markChanged('library');
      const stat = await fsp.stat(path.join(absDir, final));
      return { ...paper, ok: true, name: final, folder, path: destinationPath, size: stat.size, mtime: stat.mtimeMs,
        docId: integrationApp.status.migrationEnabled ? paper.paperId : docIdOf(final),
        url: `/api/pdf?paperId=${encodeURIComponent(paper.paperId)}&documentRevision=${encodeURIComponent(paper.documentRevision)}` };
    } catch (error) { if (error.code !== 'PATH_CONFLICT') throw error; }
  }
  throw Object.assign(new Error('Too many simultaneous imports'), { code: 'PATH_CONFLICT' });
}

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const PAPERS_DIR = process.env.PRT_PAPERS_DIR || path.join(ROOT, 'papers');
const DATA_DIR = process.env.PRT_DATA_DIR || path.join(ROOT, 'data');
const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT || 8787);
/** 导入 PDF 的大小上限 */
const MAX_UPLOAD = 256 * 1024 * 1024;
/**
 * 单张截图附件的上限（POST /api/attachment）。
 * 与 security.js 的 BODY_LIMITS.attachment、Rust 的 limits::BODY_ATTACHMENT 三处一致。
 * 图片是单独存的（data/attachments/），不进会话 JSON，所以这个上限只约束单张图。
 */
const ATTACHMENT_LIMIT = 8 * 1024 * 1024;
const DIAGNOSTICS = process.env.PRT_DIAGNOSTICS === '1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

/* ------------------------------------------------------------------ utils */

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}

function sendJson(res, status, obj) {
  send(res, status, JSON.stringify(obj), { 'Content-Type': MIME['.json'] });
}

async function readBody(req, limit = sec.BODY_LIMITS.chat) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let over = false;
    req.on('data', (c) => {
      if (over) return;
      size += c.length;
      if (size > limit) {
        over = true;
        chunks.length = 0;
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (over) {
        const err = new Error('请求体过大');
        err.code = 'PAYLOAD_TOO_LARGE';
        err.limit = limit;
        reject(err);
        return;
      }
      resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

async function readJsonBody(req, limit) {
  const raw = await readBody(req, limit);
  if (!raw.length) return {};
  return JSON.parse(raw.toString('utf8'));
}

/**
 * 按接口读 JSON 请求体：超限 / 解析失败分别给出 413 / 400。
 * 返回 null 表示已经回过响应，调用方直接 return。
 * 审计 §P1：超限必须 413，且一个字都不能写盘（调用方拿到 null 就结束）。
 */
async function readJsonBodyOrReq(req, res, limit) {
  try {
    return await readJsonBody(req, limit);
  } catch (e) {
    if (e && e.code === 'PAYLOAD_TOO_LARGE') {
      sendJson(res, 413, {
        error: { message: `请求体过大（上限 ${Math.round(limit / 1024)}KB），已拒绝，未写入任何数据` },
      });
      return null;
    }
    sendJson(res, 400, { error: { message: sec.sanitizeMessage(`请求体解析失败: ${e.message}`, '请求体解析失败') } });
    return null;
  }
}

/** 把用户传入的相对路径安全地解析到 base 目录内，越界返回 null */
function safeJoin(base, rel) {
  const cleaned = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('\0')) return null;
  if (base === PAPERS_DIR && cleaned.split('/').some(part => part.toLowerCase() === '.__prt_integration_trash')) return null;
  const abs = path.resolve(base, cleaned);
  const relToBase = path.relative(base, abs);
  if (relToBase.startsWith('..') || path.isAbsolute(relToBase)) return null;
  return abs;
}

const DOC_ID_RE = /^(.{1,64})-([0-9a-f]{6,10})$/;
function docIdOf(name) {
  const s = String(name);
  if (isStablePaperId(s)) return s;
  if (DOC_ID_RE.test(s)) return s;          // 已经是 docId → 幂等返回
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  const slug = s.replace(/\.[^.]+$/, '').replace(/[^\w\u4e00-\u9fa5-]+/g, '_').slice(0, 48);
  return `${slug}-${h.toString(16)}`;
}

function docKeyCandidates(doc) {
  if (isStablePaperId(doc)) {
    const aliases = Object.entries(integrationAliases).filter(([, owner]) => owner === doc).map(([alias]) => alias);
    return [...new Set([doc, ...aliases.flatMap(alias => docKeyCandidates(alias))])];
  }
  const out = [];
  const push = (v) => { if (v && !out.includes(v)) out.push(v); };
  // ① 新键：幂等 docIdOf（传 docId 会原样返回，传文件名会哈希）
  push(docIdOf(doc));
  // ② 老键：把 doc 当纯字符串再哈希一次（= 老实现眼里"前端传 docId"的那条路）
  const s = String(doc);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  const slug = s.replace(/\.[^.]+$/, '').replace(/[^\w\u4e00-\u9fa5-]+/g, '_').slice(0, 48);
  push(`${slug}-${h.toString(16)}`);
  // ③ 连文件名形式也认一下（老前端可能传的是 'xxx.pdf'）
  if (!/\.pdf$/i.test(s)) { push(docIdOf(`${s}.pdf`)); push(docIdOf(s.replace(/-[0-9a-f]{6,10}$/, '.pdf'))); }
  return out;
}

/* ------------------------------------------------------------------- data */

async function ensureDirs() {
  await fsp.mkdir(PUBLIC_DIR, { recursive: true });
  await fsp.mkdir(PAPERS_DIR, { recursive: true });
  await fsp.mkdir(DATA_DIR, { recursive: true });
}

async function readDataFile(name, fallback) {
  try {
    const raw = await fsp.readFile(path.join(DATA_DIR, name), 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

let writeChain = Promise.resolve();
let profileWriteChain = Promise.resolve();
let prefsWriteChain = Promise.resolve();
/** Serialize writes that touch the same physical file or logical conversation. */
const sessionWriteChains = new Map();
// Reserve both slots synchronously: nested one-key locks could deadlock when
// two windows move conversations in opposite directions.
function queueSessionWrites(files, operation) {
  const keys = [...new Set(files)].sort();
  const prior = keys.map(key => (sessionWriteChains.get(key) || Promise.resolve()).catch(() => {}));
  const task = Promise.all(prior).then(operation);
  for (const key of keys) sessionWriteChains.set(key, task);
  const release = () => { for (const key of keys) if (sessionWriteChains.get(key) === task) sessionWriteChains.delete(key); };
  task.then(release, release);
  return task;
}
const SESSION_DELETED = Symbol('session deleted');
const deletedSessionFile = file => `deleted-${file}`;
const isChatSid = sid => typeof sid === 'string' && /^[\w-]{1,40}$/.test(sid) && sid !== '__translate';
const deletedChatFile = sid => `deleted-chat-${sid}.json`;
const chatLockKeys = sid => isChatSid(sid) ? [deletedChatFile(sid)] : [];
const legacyGlobalDeletes = new Set();
const sessionName = (fileKey, sid) => `session-${fileKey}${sid ? '-' + sid : ''}.json`;
const sharedSessionName = sid => `session-${sid}.json`;

// Old records have only their file name. The document key ends in a hex hash;
// the sid can itself contain dashes. New writes store the exact split.
function storedSessionSid(stem, record) {
  const saved = record?.storageSid;
  if (typeof saved === 'string' && /^[\w-]{0,40}$/.test(saved)
    && (!saved || stem === saved || stem.endsWith('-' + saved))) return saved;
  const legacy = /-[0-9a-f]{1,10}-(legacy-[0-9a-f]{8})$/.exec(stem);
  if (legacy) return legacy[1];
  if (DOC_ID_RE.test(stem)) return '';
  const split = /^.+-[0-9a-f]{6,10}-([\w-]{1,40})$/.exec(stem)
    || /^.+-[0-9a-f]{1,5}-([\w-]{1,40})$/.exec(stem);
  return split?.[1] || '';
}

function sessionStorageOwner(stem, sid, data) {
  if (typeof data.storageDoc === 'string' && /^[\w\u4e00-\u9fa5-]{1,120}$/.test(data.storageDoc)) return data.storageDoc;
  if (sid && stem === sid) return docIdOf('default');
  return sid && stem.endsWith('-' + sid) ? stem.slice(0, -(sid.length + 1)) : stem;
}

async function loadLegacyGlobalDeletes() {
  const globalKeys = [...new Set(['default', '__global__'].flatMap(docKeyCandidates))].sort((a, b) => b.length - a.length);
  for (const name of await fsp.readdir(DATA_DIR)) {
    if (!name.startsWith('deleted-session-') || !name.endsWith('.json')) continue;
    const stem = name.slice('deleted-session-'.length, -5);
    if (globalKeys.includes(stem)) continue;
    const key = globalKeys.find(key => stem.startsWith(key + '-'));
    if (!key) continue;
    const sid = stem.slice(key.length + 1);
    if (!isChatSid(sid)) continue;
    const old = await readDataFile(name, null);
    if (old?.v === 1 && old.deletedAt > 0 && !Object.hasOwn(old, 'scope') && !Object.hasOwn(old, 'movedTo')) legacyGlobalDeletes.add(sid);
  }
}

async function chatWasDeleted(sid) {
  return isChatSid(sid) && (legacyGlobalDeletes.has(sid) || await existingPath(path.join(DATA_DIR, deletedChatFile(sid))));
}
async function sessionWasDeleted(file, sid) {
  return await existingPath(path.join(DATA_DIR, deletedSessionFile(file))) || await chatWasDeleted(sid);
}

async function deleteChatCopies(file, sid) {
  // All writers and transfers for this sid take the same lock, including ones
  // addressed to an owner that has never saved the conversation before.
  return queueSessionWrites([file, ...chatLockKeys(sid)], async () => {
    const marker = deletedChatFile(sid);
    const previous = await readDataFile(marker, null);
    const owners = new Map();
    function add(fileKey) {
      if (typeof fileKey === 'string' && fileKey && !/[/\\:]/.test(fileKey))
        owners.set(fileKey, { fileKey, sid });
    }
    for (const row of previous?.owners || []) if (row.sid === sid) add(row.fileKey);
    const suffix = '-' + sid + '.json';
    if (file !== sharedSessionName(sid)) add(file.slice('session-'.length, -suffix.length));
    const shared = await readDataFile(sharedSessionName(sid), null);
    if (shared?.storageSid === sid) add(sessionStorageOwner(sid, sid, shared));
    for (const name of await fsp.readdir(DATA_DIR)) {
      if (!name.startsWith('session-') || !name.endsWith(suffix)) continue;
      const stem = name.slice('session-'.length, -5);
      if (storedSessionSid(stem, await readDataFile(name, null)) === sid) add(name.slice('session-'.length, -suffix.length));
    }
    const rows = [...owners.values()];
    await writeDataFile(marker, { v: 1, deletedAt: previous?.deletedAt || Date.now(), owners: rows });
    if (shared?.storageSid === sid) await fsp.rm(path.join(DATA_DIR, sharedSessionName(sid)), { force: true });
    await fsp.rm(path.join(DATA_DIR, 'attachments', sid), { recursive: true, force: true });
    for (const { fileKey } of rows) {
      await fsp.rm(path.join(DATA_DIR, sessionName(fileKey, sid)), { force: true });
      await fsp.rm(path.join(DATA_DIR, 'attachments', fileKey + '-' + sid), { recursive: true, force: true });
    }
    return rows;
  });
}
const deletedSessionResponse = () => ({ code: 'SESSION_DELETED', error: {
  code: 'SESSION_DELETED', message: '会话已删除，请新建会话后继续。' } });
/** 串行化写盘，避免并发请求交叉写坏 JSON */
function writeDataFile(name, obj) {
  // 注意先 catch：否则一次写失败会让整条 Promise 链永久处于 rejected 状态，
  // 之后所有的保存（设置/进度/笔记）都会静默失效
  writeChain = writeChain.catch(() => {}).then(async () => {
    const target = path.join(DATA_DIR, name);
    const tmp = `${target}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(obj, null, 2), 'utf8');
    // Windows 上目标文件可能正被另一个请求读取（EPERM/EBUSY），rename 偶发失败。
    // 这里退避重试几次，避免「拖动排序保存失败」这种假故障（用户实测过）。
    let lastErr = null;
    for (let i = 0; i < 12; i++) {
      try {
        await fsp.rename(tmp, target);
        return;
      } catch (e) {
        lastErr = e;
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) break;
        await new Promise((r) => setTimeout(r, 25 + i * 15));
      }
    }
    try { await fsp.unlink(tmp); } catch { /* ignore */ }
    throw lastErr || new Error('writeDataFile failed');
  });
  return writeChain;
}

/* --------------------------------------------------- 图片附件（单独存） */

const ATTACHMENT_EXTS = ['png', 'jpg', 'webp'];
const ATTACHMENT_ID_RE = /^[0-9a-f]{32}$/;

/** Named chats share an attachment directory across workspaces. */
function attachmentSessionKey(doc, sid) {
  const safeSid = String(sid || '').replace(/[^\w-]/g, '').slice(0, 40);
  if (isChatSid(safeSid)) return safeSid;
  const key = docKeyCandidates(doc).find(candidate => !/[/\\:]/.test(candidate)) || docIdOf('default');
  return safeSid ? `${key}-${safeSid}` : key;
}
function attachmentDir(doc, sid) {
  return path.join(DATA_DIR, 'attachments', attachmentSessionKey(doc, sid));
}

/** 只看文件头判断图片类型（扩展名/Content-Type 都不可信；只接受截图会用的三种） */
function sniffImageExt(buf) {
  if (!buf || buf.length < 12) return '';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
    && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF'
    && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return '';
}

/** 从会话 payload 里收集所有还被引用的附件 id（用户条目的 shots[] + retry 里的图片附件） */
function collectAttachmentIds(payload) {
  const ids = new Set();
  const take = (v) => { if (typeof v === 'string' && ATTACHMENT_ID_RE.test(v)) ids.add(v); };
  const entries = Array.isArray(payload?.entries) ? payload.entries : [];
  for (const e of entries) {
    if (Array.isArray(e?.shots)) for (const s of e.shots) take(s?.id);
    const atts = e?.retry?.attachments;
    if (Array.isArray(atts)) for (const a of atts) if (a?.kind === 'image') take(a?.id);
  }
  return ids;
}

/** 会话保存成功之后的 GC：删掉本会话目录里不再被 payload 引用的图（失败不报错，下次再清） */
async function pruneAttachments(doc, sid, payload) {
  const dir = attachmentDir(doc, sid);
  let names = [];
  try { names = await fsp.readdir(dir); } catch { return; }
  const alive = collectAttachmentIds(payload);
  await Promise.all(names.map(async (name) => {
    const m = /^([0-9a-f]{32})\.(png|jpg|webp)$/.exec(name);
    if (!m || alive.has(m[1])) return;
    try { await fsp.rm(path.join(dir, name), { force: true }); } catch { /* 下次保存再清 */ }
  }));
  // 空目录也收掉：清空会话之后 data/attachments/ 下不留一堆空文件夹
  try {
    const left = await fsp.readdir(dir);
    if (!left.length) await fsp.rmdir(dir);
  } catch { /* 忽略（目录可能已经不在了） */ }
}

/** 删掉一个会话的整个附件目录（删除会话时用） */
async function removeAttachmentDir(doc, sid) {
  try { await fsp.rm(attachmentDir(doc, sid), { recursive: true, force: true }); } catch { /* 忽略 */ }
}

function sessionMoveError(status, code, message) { return Object.assign(new Error(message), { status, code }); }
async function existingPath(file) {
  try { await fsp.access(file); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
async function attachmentFile(doc, sid, id) {
  const root = path.join(DATA_DIR, 'attachments');
  const find = async dirs => {
    for (const dir of dirs) {
      for (const ext of ATTACHMENT_EXTS) {
        const file = path.join(dir, `${id}.${ext}`);
        try { if ((await fsp.stat(file)).isFile()) return file; }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
    }
    return null;
  };
  const safeSid = String(sid || '').replace(/[^\w-]/g, '').slice(0, 40);
  const paths = new Set([attachmentDir(doc, safeSid)]);
  for (const key of docKeyCandidates(doc)) {
    if (!/[/\\:]/.test(key)) paths.add(path.join(root, safeSid ? `${key}-${safeSid}` : key));
  }
  const direct = await find(paths);
  if (direct || !isChatSid(safeSid)) return direct;
  const dirs = await fsp.readdir(root, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const suffix = '-' + safeSid;
  return find(dirs.filter(dir => dir.isDirectory() && dir.name.endsWith(suffix)
    && DOC_ID_RE.test(dir.name.slice(0, -suffix.length)))
    .map(dir => path.join(root, dir.name)).filter(dir => !paths.has(dir)));
}

/** Single-conversation transfer. Evidence doc/page fields are never rewritten.
 * Old paper-owned images retain their original owner; source-owned images are
 * copied before publishing the destination. Source files stay recoverable until
 * the final tombstone commits, and source images remain for pre-existing refs. */
async function moveSession(body) {
  const fromDoc = typeof body?.fromDoc === 'string' ? body.fromDoc.trim() : '';
  const toDoc = typeof body?.toDoc === 'string' ? body.toDoc.trim() : '';
  const fromSid = body?.fromSid, toSid = body?.toSid;
  if (!fromDoc || !toDoc || fromDoc.length > 240 || toDoc.length > 240
    || typeof fromSid !== 'string' || !/^[A-Za-z0-9_-]{0,40}$/.test(fromSid)
    || typeof toSid !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(toSid)
    || fromSid === '__translate' || toSid === '__translate'
    || typeof body.folderPath !== 'string' || body.folderPath.length > 400
    || docIdOf(fromDoc) === docIdOf(toDoc)) {
    throw sessionMoveError(400, 'SESSION_MOVE_INVALID', '会话转换参数不合法');
  }
  const fromFile = await resolveSessionFileName(fromDoc, fromSid);
  const toFile = await resolveSessionFileName(toDoc, toSid);
  return queueSessionWrites([fromFile, toFile, ...chatLockKeys(fromSid), ...chatLockKeys(toSid)], async () => {
    const fromFile = await resolveSessionFileName(fromDoc, fromSid);
    const toFile = await resolveSessionFileName(toDoc, toSid);
    if (await sessionWasDeleted(fromFile, fromSid)) throw sessionMoveError(409, 'SESSION_DELETED', '原会话已删除或已转换');
    const saved = await readDataFile(fromFile, null);
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw sessionMoveError(404, 'SESSION_NOT_FOUND', '原会话不存在');
    const fromStem = fromFile.slice('session-'.length, -5);
    const sourceOwner = sessionStorageOwner(fromStem, fromSid, saved);
    if (!docKeyCandidates(fromDoc).includes(sourceOwner)) throw sessionMoveError(404, 'SESSION_NOT_FOUND', '原会话不存在');
    // Check the locked, latest snapshot: another window may still be streaming.
    if ((Array.isArray(saved.entries) ? saved.entries : []).some(entry => entry?.kind !== 'user' && entry?.status === 'pending')) {
      throw sessionMoveError(409, 'SESSION_GENERATING', '会话仍有未完成的回答，请等待完成；若上次已中断，请先恢复并重试，再完成或停止后移动。');
    }
    const targetDir = attachmentDir(toDoc, toSid);
    if (await sessionWasDeleted(toFile, toSid) || await existingPath(path.join(DATA_DIR, toFile)) || await existingPath(targetDir)
      || await findLegacySessions(toSid)) {
      throw sessionMoveError(409, 'SESSION_TARGET_EXISTS', '目标会话已存在，请重新转换');
    }
    const next = JSON.parse(JSON.stringify(saved));
    next.storageSid = toSid;
    next.storageDoc = docIdOf(toDoc);
    next.folderPath = body.folderPath;
    const draftOwner = { docId: `session:${docIdOf(toDoc)}:${toSid}`, mode: 'chat' };
    next.draftOwner = draftOwner;
    const copies = new Map();
    const isSource = (doc, sid) => docIdOf(doc) === docIdOf(fromDoc) && sid === fromSid;
    async function relocate(owner, ids, fallbackDoc, fallbackSid) {
      if (!owner || typeof owner !== 'object') return;
      const explicit = typeof owner.attachmentDoc === 'string' && owner.attachmentDoc;
      let doc = explicit || fallbackDoc || fromDoc;
      let sid = typeof owner.attachmentSid === 'string' ? owner.attachmentSid : fallbackSid;
      const refs = [...new Set(ids.filter(id => typeof id === 'string' && ATTACHMENT_ID_RE.test(id)))];
      let files = await Promise.all(refs.map(id => attachmentFile(doc, sid, id)));
      // Some old user rows carry the evidence paper but stored images under the
      // conversation scope. Fall back only when the entire group is available.
      if (!explicit && files.some(file => !file)) {
        const scoped = await Promise.all(refs.map(id => attachmentFile(fromDoc, fromSid, id)));
        if (scoped.every(Boolean)) { doc = fromDoc; sid = fromSid; files = scoped; }
      }
      if (files.some(file => !file)) throw sessionMoveError(409, 'SESSION_ATTACHMENT_MISSING', '原会话的截图附件不完整，暂时无法转换');
      if (isSource(doc, sid) || (isChatSid(fromSid) && sid === fromSid
        && files.length && files.every(file => path.dirname(file) === attachmentDir(fromDoc, fromSid)))) {
        for (const file of files) copies.set(path.basename(file), file);
        if (explicit || refs.length) { owner.attachmentDoc = toDoc; owner.attachmentSid = toSid; }
      } else if (refs.length) {
        owner.attachmentDoc = doc; owner.attachmentSid = sid;
      }
    }
    for (const entry of Array.isArray(next.entries) ? next.entries : []) {
      const retry = entry?.retry;
      const originalRetryDoc = retry?.attachmentDoc || retry?.docId || entry?.docId || fromDoc;
      const originalRetrySid = typeof retry?.attachmentSid === 'string' ? retry.attachmentSid : fromSid;
      await relocate(entry, (Array.isArray(entry?.shots) ? entry.shots : []).map(shot => shot?.id),
        retry?.attachmentDoc || entry?.docId || retry?.docId || fromDoc, originalRetrySid);
      if (retry && typeof retry === 'object') {
        await relocate(retry, (Array.isArray(retry.attachments) ? retry.attachments : [])
          .filter(attachment => attachment?.kind === 'image' || attachment?.screenshot).map(attachment => attachment?.id),
        originalRetryDoc, originalRetrySid);
        if ((retry.kind || 'chat') === 'chat') retry.composerOwner = { ...draftOwner };
      }
    }
    const stageDir = `${targetDir}.moving-${crypto.randomBytes(8).toString('hex')}`;
    let publishedImages = false, publishedSession = false, committed = false;
    try {
      if (copies.size) {
        await fsp.mkdir(stageDir, { recursive: true });
        for (const [name, source] of copies) {
          const target = path.join(stageDir, name);
          await fsp.copyFile(source, target, fs.constants.COPYFILE_EXCL);
          if ((await fsp.stat(source)).size !== (await fsp.stat(target)).size) throw new Error('Incomplete attachment copy');
        }
        await fsp.rename(stageDir, targetDir);
        publishedImages = true;
      }
      await writeDataFile(toFile, next);
      publishedSession = true;
      const marker = isChatSid(fromSid) ? deletedChatFile(fromSid) : deletedSessionFile(fromFile);
      await writeDataFile(marker, { v: 1, deletedAt: Date.now(), movedTo: { doc: toDoc, sid: toSid } });
      committed = true;
      // Failure to remove a hidden backup must not undo a committed transfer.
      try { await fsp.rm(path.join(DATA_DIR, fromFile), { force: true }); } catch { /* tombstone hides it */ }
      return { ok: true, doc: toDoc, sid: toSid, draftOwner };
    } finally {
      if (!committed && publishedSession) await fsp.rm(path.join(DATA_DIR, toFile), { force: true }).catch(() => {});
      if (!committed && publishedImages) await fsp.rm(targetDir, { recursive: true, force: true }).catch(() => {});
      await fsp.rm(stageDir, { recursive: true, force: true }).catch(() => {});
    }
  });
}

async function handleAttachment(req, res, url) {
  const doc = url.searchParams.get('doc') || 'default';
  const sid = (url.searchParams.get('sid') || '').replace(/[^\w-]/g, '').slice(0, 40);
  if (req.method === 'POST') {
    let body;
    try {
      body = await readBody(req, ATTACHMENT_LIMIT);
    } catch (e) {
      if (e && e.code === 'PAYLOAD_TOO_LARGE') {
        return sendJson(res, 413, { error: { message: `图片过大（上限 ${Math.round(ATTACHMENT_LIMIT / 1048576)}MB）` } });
      }
      return sendJson(res, 400, { error: { message: '图片读取失败' } });
    }
    const ext = sniffImageExt(body);
    if (!ext) return sendJson(res, 400, { error: { message: '只支持 PNG / JPEG / WebP 截图' } });
    const id = crypto.randomBytes(16).toString('hex');
    try {
      const saved = await queueSessionWrites(chatLockKeys(sid), async () => {
        if (await chatWasDeleted(sid)) return SESSION_DELETED;
        const dir = attachmentDir(doc, sid);
        await fsp.mkdir(dir, { recursive: true });
        await fsp.writeFile(path.join(dir, `${id}.${ext}`), body);
      });
      if (saved === SESSION_DELETED) return sendJson(res, 409, deletedSessionResponse());
    } catch (e) {
      sec.diag(`保存截图附件失败: ${e && e.message}`);
      return sendJson(res, 500, { error: { message: '保存截图失败（磁盘空间或目录权限）' } });
    }
    return sendJson(res, 200, { ok: true, id, mime: MIME[`.${ext}`] || 'application/octet-stream' });
  }
  if (req.method === 'GET') {
    const id = String(url.searchParams.get('id') || '');
    if (!ATTACHMENT_ID_RE.test(id)) return sendJson(res, 400, { error: { message: '附件 id 不合法' } });
    try {
      const abs = await attachmentFile(doc, sid, id);
      if (abs) {
        const bytes = await fsp.readFile(abs);
        return send(res, 200, bytes, { 'Content-Type': MIME[path.extname(abs)] || 'application/octet-stream', 'Content-Length': String(bytes.length) });
      }
    } catch {
      return sendJson(res, 500, { error: { message: '读取截图片失败' } });
    }
    return sendJson(res, 404, { error: { message: '附件不存在（可能已被清理）' } });
  }
  return send(res, 405, 'Method Not Allowed');
}


const DEFAULT_CONFIG = {
  baseURL: 'https://api.deepseek.com/v1',
  apiKey: '',
  model: 'deepseek-flash',
  visionModel: '',
  targetLang: '中文',
  temperature: 0.2,
  theme: 'light',
  fontSize: 15,
  autoTranslate: true,
  stream: true,
  glossary: '',
  idleMs: 60000,
  // 用户手写的长期记忆（对应 Codex 的全局 AGENTS.md）：只进 prompt，不当论文证据
  longTermMemory: '',
};

/* ---------------------------------------------------------------- papers */

const PAPER_ORDER_FILE = 'papers-order.json';

async function readPaperOrder() {
  const cur = await readDataFile(PAPER_ORDER_FILE, {});
  if (!Array.isArray(cur?.order)) return [];
  return cur.order.filter((n) => typeof n === 'string' && n);
}

async function writePaperOrder(order) {
  await writeDataFile(PAPER_ORDER_FILE, { order });
}

/** 校验前端传来的顺序数组：收 papers/ 里合法相对路径（根 PDF、文件夹、夹内 PDF）。
 *  允许 '/'（文件夹层级），拒绝 \、控制符、..、隐藏路径段。 */
function sanitizePaperOrder(raw) {
  if (!raw || !Array.isArray(raw.order)) return null;
  const out = [];
  const seen = new Set();
  for (const v of raw.order) {
    if (typeof v !== 'string') continue;
    const p = v.trim();
    if (!p || p.length > 200) continue;
    if (/\\|\u0000|\.\.|(^|\/)\./.test(p)) continue;
    if (p.includes('/') && (p.startsWith('/') || p.endsWith('/'))) continue;
    if (seen.has(p)) continue;
    seen.add(p);
    out.push(p);
    if (out.length >= 5000) break;
  }
  return out;
}

/** 用户传来的相对路径规范化：\ 归一为 /、去前导 /、去首尾空白（安全边界由 safeJoin 兜底） */
function normalizeRel(p) {
  return String(p || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
}

/** 递归收集 papers/ 的文件夹树。rel 统一用 '/' 分隔，根目录 rel = ''。
 *  返回 { folders: [{name,path,count}], papers: [{name,folder,path,size,mtime,docId,url}] }
 *  排序：手动排过序（papers-order.json）的按它；没排过的**保持目录扫描顺序、排在已排序项之后**，
 *  并且首次列目录时把看到的顺序写进 order 冻结下来 —— 用户口径「左侧文档不应该做自动排序」，
 *  新导入的文件因此追加在末尾，不会因为修改时间被自动插到最前面。 */
async function listPapers() {
  const folders = [];
  const papers = [];
  const order = await readPaperOrder();
  const rank = new Map(order.map((p, i) => [p, i]));

  /** 扫描一层目录，返回直接子项（含文件夹与 PDF），已按 order 排序 */
  async function scanDir(absDir, rel) {
    let entries = [];
    try {
      entries = await fsp.readdir(absDir, { withFileTypes: true });
    } catch {
      return [];
    }
    const items = [];
    for (const e of entries) {
      if (/[\\/\u0000]/.test(e.name)) continue;
      if (e.name.toLowerCase() === '.__prt_integration_trash' || e.isSymbolicLink()) continue;
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      const st = await fsp.stat(path.join(absDir, e.name)).catch(() => null);
      if (!st) continue;
      if (e.isDirectory()) {
        items.push({ kind: 'folder', name: e.name, rel: childRel, mtime: st.mtimeMs });
      } else if (e.isFile() && /\.pdf$/i.test(e.name)) {
        items.push({ kind: 'file', name: e.name, rel: childRel, mtime: st.mtimeMs, size: st.size });
      }
    }
    items.forEach((it, i) => { it.__i = i; });
    items.sort((a, b) => {
      const ra = rank.has(a.rel) ? rank.get(a.rel) : -1;
      const rb = rank.has(b.rel) ? rank.get(b.rel) : -1;
      if (ra === -1 && rb === -1) return a.__i - b.__i;   // 都没排过：保持扫描顺序（不按时间重排）
      if (ra === -1) return 1;                             // 新出现的排到已排序项之后
      if (rb === -1) return -1;
      return ra - rb;
    });
    return items;
  }

  async function walk(absDir, rel) {
    const items = await scanDir(absDir, rel);
    for (const it of items) {
      if (it.kind === 'folder') {
        folders.push({ name: it.name, path: it.rel });
        await walk(path.join(absDir, it.name), it.rel);
      } else {
        papers.push({
          name: it.name,
          folder: rel,
          path: it.rel,
          size: it.size,
          mtime: it.mtime,
          docId: docIdOf(it.name),
          url: `/api/pdf?path=${encodeURIComponent(it.rel)}`,
        });
      }
    }
  }

  await walk(PAPERS_DIR, '');
  // count = 直接子 PDF 数（不含子文件夹里的）
  const byDir = new Map();
  for (const p of papers) byDir.set(p.folder, (byDir.get(p.folder) || 0) + 1);
  for (const f of folders) f.count = byDir.get(f.path) || 0;

  /* 「不做自动排序」：把这次看到的完整顺序冻结进 order 文件（已有的条目保持原顺序，
     新条目按它们出现的位置追加到末尾）。之后只有用户手动拖拽才会改变顺序。 */
  const seen = [...folders.map((f) => f.path), ...papers.map((p) => p.path)];
  const seenSet = new Set(seen);
  const kept = order.filter((rel) => seenSet.has(rel));
  const keptSet = new Set(kept);
  const missing = seen.filter((rel) => !keptSet.has(rel));
  if (missing.length || kept.length !== order.length) {
    const next = [...kept, ...missing];
    await writePaperOrder(next).catch(() => {});
    next.forEach((rel, i) => rank.set(rel, i));
  }
  return { folders, papers };
}

/** Never identify duplicate papers from a filename or byte length. */
async function uniquePdfNameInDir(absDir, base, size) {
  const ext = path.extname(base);
  const stem = base.slice(0, base.length - ext.length);
  for (let i = 1; i < 200; i++) {
    const candidate = i === 1 ? base : `${stem} (${i})${ext}`;
    const abs = path.join(absDir, candidate);
    try {
      const st = await fsp.stat(abs);
      void st;
    } catch {
      return candidate;
    }
  }
  return `${stem}-${Date.now()}${ext}`;
}

/** 在指定目录里找不重名的文件夹名（重名加 (2)(3)） */
async function uniqueFolderName(absDir, base) {
  for (let i = 1; i < 200; i++) {
    const candidate = i === 1 ? base : `${base} (${i})`;
    try {
      await fsp.stat(path.join(absDir, candidate));
    } catch {
      return candidate;
    }
  }
  return `${base}-${Date.now()}`;
}

/** 文件夹名清洗：去掉路径分隔符与控制符，返回干净的 basename 或 null */
function sanitizeFolderName(name) {
  const n = String(name || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/^[.\s]+/, '')
    .replace(/[.\s]+$/, '')
    .trim();
  if (!n || n === '.' || n === '..') return null;
  return n.slice(0, 80);
}

/** 解析目标文件夹：''=根；非空必须是存在的文件夹（不存在则尝试创建，供导入用） */
async function resolveTargetDir(folderRel) {
  if (!folderRel) return PAPERS_DIR;
  const abs = safeJoin(PAPERS_DIR, folderRel);
  if (!abs) return null;
  try {
    const st = await fsp.stat(abs);
    if (!st.isDirectory()) return null;
    return abs;
  } catch {
    try {
      await fsp.mkdir(abs, { recursive: true });
      return abs;
    } catch {
      return null;
    }
  }
}

/** 全库按 basename 找 PDF（旧 ?name= 链接回退用），取第一个命中的绝对路径 */
async function findPdfByBasename(base) {
  let hit = null;
  async function walk(dir) {
    if (hit) return;
    let entries = [];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (hit) return;
      if (e.isDirectory()) await walk(path.join(dir, e.name));
      else if (e.isFile() && e.name === base) {
        hit = path.join(dir, e.name);
        return;
      }
    }
  }
  await walk(PAPERS_DIR);
  return hit;
}

/** 解析 PDF 请求路径：?path= 直接定位；?name= 先看根目录，找不到按 basename 全库回退 */
async function resolvePdfPath(rel, isNameFallback) {
  if (!rel) return null;
  const abs = safeJoin(PAPERS_DIR, rel);
  if (!abs) return null;
  if (!isNameFallback) return abs;
  try {
    const st = await fsp.stat(abs);
    if (st.isFile()) return abs;
  } catch { /* 落到全库回退 */ }
  return findPdfByBasename(path.basename(rel));
}

async function handleDeletePaper(req, res, url) {
  const rel = normalizeRel(url.searchParams.get('path') ?? url.searchParams.get('name'));
  const abs = safeJoin(PAPERS_DIR, rel);
  if (!abs || !/\.pdf$/i.test(path.basename(abs))) {
    return sendJson(res, 400, { error: { message: '非法文件名' } });
  }
  try {
    const st = await fsp.stat(abs);
    if (!st.isFile()) throw Object.assign(new Error('not a file'), { code: 'ENOENT' });
  } catch (e) {
    if (e && e.code === 'ENOENT') return sendJson(res, 404, { error: { message: '文件不存在（可能已被手动删除）' } });
    return sendJson(res, 500, { error: { message: '读取文件失败，请重试' } });
  }
  try {
    if (integrationApp) await moveStablePaper(rel, null, 'remove');
    else await fsp.unlink(abs);
  } catch (e) {
    sec.diag(`删除 papers/ 文件失败: ${e && e.message}`);
    return sendJson(res, 500, { error: { message: '删除失败：文件可能正被其它程序占用' } });
  }
  const order = (await readPaperOrder()).filter((n) => n !== rel);
  await writePaperOrder(order);
  console.log(`[delete] ${rel}`);
  return sendJson(res, 200, { ok: true, name: rel });
}

/* ----------------------------------------------------------- 文件夹管理 */

async function handleCreateFolder(req, res, url) {
  const name = sanitizeFolderName(url.searchParams.get('name'));
  const parent = normalizeRel(url.searchParams.get('parent')); // '' = 根
  if (!name) return sendJson(res, 400, { error: { message: '文件夹名不合法' } });
  const absParent = parent ? safeJoin(PAPERS_DIR, parent) : PAPERS_DIR;
  if (!absParent || absParent === PAPERS_DIR && parent) {
    return sendJson(res, 400, { error: { message: '父文件夹路径不合法' } });
  }
  try {
    const st = await fsp.stat(absParent);
    if (!st.isDirectory()) return sendJson(res, 400, { error: { message: '父文件夹不存在' } });
  } catch {
    return sendJson(res, 404, { error: { message: '父文件夹不存在' } });
  }
  try {
    await trustedDirectory(absParent, true);
    const final = await uniqueFolderName(absParent, name);
    await fsp.mkdir(path.join(absParent, final));
    const rel = parent ? `${parent}/${final}` : final;
    console.log(`[mkdir] ${rel}`);
    return sendJson(res, 200, { ok: true, name: final, path: rel });
  } catch (e) {
    sec.diag(`创建文件夹失败: ${e && e.message}`);
    return sendJson(res, 500, { error: { message: '创建文件夹失败：请检查磁盘空间与目录权限' } });
  }
}

async function handleRenameFolder(req, res, url) {
  const raw = await readJsonBodyOrReq(req, res, sec.BODY_LIMITS.papers);
  if (raw === null) return undefined;
  const from = normalizeRel(raw.from);
  const to = sanitizeFolderName(raw.to);
  if (!from || !to) return sendJson(res, 400, { error: { message: '参数不合法' } });
  const absFrom = safeJoin(PAPERS_DIR, from);
  if (!absFrom || absFrom === PAPERS_DIR) return sendJson(res, 400, { error: { message: '非法路径' } });
  try {
    const st = await fsp.stat(absFrom);
    if (!st.isDirectory()) return sendJson(res, 400, { error: { message: '目标不是文件夹' } });
  } catch {
    return sendJson(res, 404, { error: { message: '文件夹不存在' } });
  }
  const absTo = path.join(path.dirname(absFrom), to);
  try {
    await fsp.stat(absTo);
    return sendJson(res, 409, { error: { message: `已存在同名文件夹「${to}」` } });
  } catch { /* 无冲突，可用 */ }
  try {
    if (integrationApp) await applyTrustedLibraryChange({ action: 'rename_folder', sourcePath: from,
      destinationPath: path.posix.join(path.posix.dirname(from), to) });
    else await fsp.rename(absFrom, absTo);
  } catch (e) {
    sec.diag(`重命名文件夹失败: ${e && e.message}`);
    return sendJson(res, 500, { error: { message: '重命名失败：文件夹可能正被其它程序占用' } });
  }
  const idx = from.lastIndexOf('/');
  const toRel = idx >= 0 ? `${from.slice(0, idx)}/${to}` : to;
  const order = (await readPaperOrder()).map((n) => {
    if (n === from) return toRel;
    if (n.startsWith(`${from}/`)) return `${toRel}${n.slice(from.length)}`;
    return n;
  });
  await writePaperOrder(order);
  console.log(`[rename] ${from} -> ${toRel}`);
  return sendJson(res, 200, { ok: true, from, to: toRel });
}

async function handleDeleteFolder(req, res, url) {
  if (url.searchParams.get('mode') === 'empty') {
    const pending = organizerMoveChain.catch(() => {}).then(() => deleteEmptyFolderTree(url.searchParams.get('path')));
    organizerMoveChain = pending;
    try { return sendJson(res, 200, await pending); }
    catch (error) { return sendJson(res, error.status || 500, { error: { message: error.status ? error.message : '删除空文件夹失败，文件已保留' } }); }
  }
  const rel = normalizeRel(url.searchParams.get('path'));
  const mode = url.searchParams.get('mode') === 'recursive' ? 'recursive' : 'to-root';
  if (!rel) return sendJson(res, 400, { error: { message: '缺少 path' } });
  const abs = safeJoin(PAPERS_DIR, rel);
  if (!abs || abs === PAPERS_DIR) return sendJson(res, 400, { error: { message: '非法路径' } });
  try {
    const st = await fsp.stat(abs);
    if (!st.isDirectory()) return sendJson(res, 400, { error: { message: '目标不是文件夹' } });
  } catch {
    return sendJson(res, 404, { error: { message: '文件夹不存在' } });
  }
  // 收集该文件夹树下的所有 PDF
  const pdfs = [];
  async function collect(dirAbs, dirRel) {
    let entries = [];
    try {
      entries = await fsp.readdir(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (/[\\/\u0000]/.test(e.name)) continue;
      const childRel = dirRel ? `${dirRel}/${e.name}` : e.name;
      const childAbs = path.join(dirAbs, e.name);
      if (e.isDirectory()) await collect(childAbs, childRel);
      else if (e.isFile() && /\.pdf$/i.test(e.name)) pdfs.push({ rel: childRel, abs: childAbs });
    }
  }
  await collect(abs, rel);
  try {
    if (integrationApp) {
      if (mode === 'recursive') await applyTrustedLibraryChange({ action: 'remove_folder', sourcePath: rel });
      else {
        for (const paper of pdfs) {
          const final = await uniquePdfNameInDir(PAPERS_DIR, path.basename(paper.abs));
          await moveStablePaper(paper.rel, final);
        }
        await deleteEmptyFolderTree(rel);
      }
    } else {
    if (mode === 'to-root') {
      // PDF 移到根（同名自动加后缀），再删空文件夹树
      for (const p of pdfs) {
        const final = await uniquePdfNameInDir(PAPERS_DIR, path.basename(p.abs));
        await fsp.rename(p.abs, path.join(PAPERS_DIR, final)).catch(() => {});
      }
    } else {
      // recursive：连同 PDF 一起删（data/ 里按 docId 的笔记/会话/进度保留）
      for (const p of pdfs) {
        await fsp.unlink(p.abs).catch(() => {});
      }
    }
    await fsp.rm(abs, { recursive: true, force: true });
    }
  } catch (e) {
    sec.diag(`删除文件夹失败: ${e && e.message}`);
    return sendJson(res, 500, { error: { message: '删除文件夹失败：文件夹可能正被其它程序占用' } });
  }
  const next = (await readPaperOrder()).filter((n) => n !== rel && !n.startsWith(`${rel}/`));
  await writePaperOrder(next);
  console.log(`[rmdir] ${rel} mode=${mode} pdfs=${pdfs.length}`);
  return sendJson(res, 200, { ok: true, path: rel, mode, moved: pdfs.length });
}

async function updatePaperOrderAfterMove(from, newRel, isFolder = false) {
  const order = await readPaperOrder();
  const next = [];
  const seen = new Set();
  for (const n of order) {
    let v = n;
    if (n === from) v = newRel;
    else if (isFolder && n.startsWith(`${from}/`)) v = `${newRel}${n.slice(from.length)}`;
    if (!seen.has(v)) { seen.add(v); next.push(v); }
  }
  await writePaperOrder(next);
}

const organizerMoveError = (status, message) => Object.assign(new Error(message), { status });
function organizerPath(value, allowEmpty = false) {
  if (typeof value !== 'string' || value.length > 1000 || value !== value.trim()
    || /[\\\u0000-\u001f\u007f-\u009f:*?"<>|]/.test(value)
    || (!value && !allowEmpty)) throw organizerMoveError(400, '整理路径不合法');
  if (!value) return '';
  for (const part of value.split('/')) {
    if (!part || part.length > 255 || part.startsWith('.') || /[.\s]$/.test(part)
      || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)) {
      throw organizerMoveError(400, '整理路径不合法');
    }
  }
  return value;
}

/** Walk existing components without following links; create destinations one
 * checked component at a time instead of recursive mkdir through a junction. */
async function organizerDirectory(root, relative, create = false) {
  let current = root;
  for (const part of relative ? relative.split('/') : []) {
    current = path.join(current, part);
    let metadata;
    try { metadata = await fsp.lstat(current); }
    catch (error) {
      if (error.code !== 'ENOENT') throw organizerMoveError(500, '无法检查整理文件夹');
      if (!create) throw organizerMoveError(404, '源文件夹不存在');
      try { await fsp.mkdir(current); }
      catch (error) { if (error.code !== 'EEXIST') throw organizerMoveError(500, '无法创建整理文件夹'); }
      metadata = await fsp.lstat(current);
    }
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) throw organizerMoveError(400, '整理路径必须是本地普通文件夹');
    const resolved = await fsp.realpath(current);
    const inside = path.relative(root, resolved);
    if (inside.startsWith('..') || path.isAbsolute(inside)) throw organizerMoveError(400, '整理路径超出论文目录');
    current = resolved;
  }
  return current;
}

/** Preflight the complete tree before removing any directory. Never unlink a
 * file or recursively remove a path, including after a failed earlier move. */
async function deleteEmptyFolderTree(value) {
  const relative = organizerPath(value);
  const metadata = await fsp.lstat(PAPERS_DIR);
  if (metadata.isSymbolicLink() || !metadata.isDirectory()) throw organizerMoveError(400, '论文目录必须是本地普通文件夹');
  const root = await fsp.realpath(PAPERS_DIR), directories = [];
  await organizerDirectory(root, relative);
  async function inspect(current) {
    const absolute = await organizerDirectory(root, current);
    const entries = await fsp.readdir(absolute, { withFileTypes: true });
    for (const entry of entries) {
      const child = `${current}/${entry.name}`;
      const item = await fsp.lstat(path.join(absolute, entry.name));
      if (item.isSymbolicLink() || !item.isDirectory()) throw organizerMoveError(409, '文件夹仍包含文件或链接，已保留所有内容');
      await inspect(child);
    }
    directories.push(current);
  }
  await inspect(relative);
  for (const current of directories) {
    // Recheck ancestors so a replaced directory cannot redirect removal.
    const absolute = await organizerDirectory(root, current);
    try { await fsp.rmdir(absolute); }
    catch (error) {
      if (error.code === 'ENOTEMPTY' || error.code === 'EEXIST') throw organizerMoveError(409, '文件夹仍包含文件，已保留文件');
      throw organizerMoveError(500, '删除空文件夹失败：目录可能被占用，文件已保留');
    }
  }
  const order = (await readPaperOrder()).filter(item => item !== relative && !item.startsWith(`${relative}/`));
  await writePaperOrder(order).catch(error => sec.diag(`空文件夹排序保存失败: ${error.message}`));
  return { ok: true, path: relative, mode: 'empty', moved: 0 };
}

let organizerMoveChain = Promise.resolve();
let organizerHistoryChain = Promise.resolve();
async function readOrganizerHistory() {
  try {
    const value = JSON.parse(await fsp.readFile(path.join(DATA_DIR, 'organizer-history.json'), 'utf8'));
    validateOrganizerHistory(value);
    return value;
  } catch (error) {
    if (error.code === 'ENOENT') return { revision: 0, records: [] };
    throw new Error('整理记录无法读取，原记录已保留');
  }
}

function validateOrganizerHistory(value) {
  if (!value || !Number.isSafeInteger(value.revision) || value.revision < 0 || !Array.isArray(value.records)
    || value.records.length > 10) throw new Error('Invalid organizer history');
  let total = 0;
  for (const record of value.records) {
    if (!record || typeof record.id !== 'string' || record.id.length > 100 || typeof record.date !== 'string'
      || record.date.length > 100 || !['running', 'complete', 'restoring', 'partial', 'restored'].includes(record.status)
      || !Array.isArray(record.entries) || !Array.isArray(record.folders) || !Array.isArray(record.cleanup)
      || record.folders.length > 10000 || record.cleanup.length > 10000) throw new Error('Invalid organizer history');
    total += record.entries.length;
    if (total > 20000) throw new Error('Organizer history is too large');
    for (const folder of [...record.folders, ...record.cleanup]) organizerPath(folder);
    for (const entry of record.entries) {
      if (!entry || !['pending', 'moving', 'moved', 'restoring', 'restored'].includes(entry.state)
        || !Number.isFinite(entry.size) || entry.size < 0 || !Number.isFinite(entry.mtime)
        || !/\.pdf$/i.test(organizerPath(entry.from)) || !/\.pdf$/i.test(organizerPath(entry.to))) throw new Error('Invalid organizer history');
    }
  }
}
async function organizeMovePdf(raw) {
  const from = organizerPath(raw.from), to = organizerPath(raw.to, true);
  if (!/\.pdf$/i.test(from)) throw organizerMoveError(400, '整理只支持 PDF 文件');
  const rootMetadata = await fsp.lstat(PAPERS_DIR);
  if (rootMetadata.isSymbolicLink() || !rootMetadata.isDirectory()) throw organizerMoveError(400, '论文目录必须是本地普通文件夹');
  const root = await fsp.realpath(PAPERS_DIR);
  const sourceParent = from.includes('/') ? from.slice(0, from.lastIndexOf('/')) : '';
  const sourceDirectory = await organizerDirectory(root, sourceParent);
  const name = path.basename(from), source = path.join(sourceDirectory, name);
  let metadata;
  try { metadata = await fsp.lstat(source); }
  catch (error) {
    if (error.code === 'ENOENT') throw organizerMoveError(404, '源不存在（可能已被删除）');
    throw organizerMoveError(500, '无法检查源文件');
  }
  if (metadata.isSymbolicLink() || !metadata.isFile()) throw organizerMoveError(400, '整理只支持本地普通 PDF 文件');
  const destinationDirectory = await organizerDirectory(root, to, true);
  if (sourceDirectory === destinationDirectory) return { ok: true, from, to: from, name, moved: false };
  const destination = path.join(destinationDirectory, name);
  if (integrationApp) {
    const newRel = to ? `${to}/${name}` : name;
    try {
      await moveStablePaper(from, newRel);
      await updatePaperOrderAfterMove(from, newRel);
      return { ok: true, from, to: newRel, name, moved: true };
    } catch (error) { throw organizerMoveError(409, error.code || '书架已改变，请刷新后重试'); }
  }
  // link is an atomic no-clobber operation. Never infer duplicate contents from
  // equal sizes, and never rename a PDF whose name owns its notes and progress.
  try { await fsp.link(source, destination); }
  catch (error) {
    let exists = error.code === 'EEXIST';
    if (!exists) { try { await fsp.lstat(destination); exists = true; } catch { /* absent */ } }
    if (exists) throw organizerMoveError(409, '目标已有同名文件，请选择其他文件夹');
    throw organizerMoveError(500, '移动失败：无法安全创建目标文件，原文件已保留');
  }
  try { await fsp.unlink(source); }
  catch {
    await fsp.unlink(destination).catch(() => {});
    throw organizerMoveError(500, '移动失败：原文件可能被占用，原文件已保留');
  }
  const newRel = to ? `${to}/${name}` : name;
  await updatePaperOrderAfterMove(from, newRel).catch(error => sec.diag(`整理排序保存失败: ${error.message}`));
  return { ok: true, from, to: newRel, name, moved: true };
}

async function handleMove(req, res, url) {
  const raw = await readJsonBodyOrReq(req, res, sec.BODY_LIMITS.papers);
  if (raw === null) return undefined;
  if (raw.conflict === 'error') {
    const pending = organizerMoveChain.catch(() => {}).then(() => organizeMovePdf(raw));
    organizerMoveChain = pending;
    try { return sendJson(res, 200, await pending); }
    catch (error) { return sendJson(res, error.status || 500, { error: { message: error.status ? error.message : '整理移动失败，原文件已保留' } }); }
  }
  const from = normalizeRel(raw.from);
  const to = normalizeRel(raw.to); // '' = 根
  if (!from) return sendJson(res, 400, { error: { message: '缺少 from' } });
  const absFrom = safeJoin(PAPERS_DIR, from);
  if (!absFrom) return sendJson(res, 400, { error: { message: '非法路径' } });
  let st;
  try {
    st = await fsp.stat(absFrom);
  } catch {
    return sendJson(res, 404, { error: { message: '源不存在（可能已被删除）' } });
  }
  const isFolder = st.isDirectory();

  let absToDir = PAPERS_DIR;
  if (to) {
    const absTo = safeJoin(PAPERS_DIR, to);
    if (!absTo) return sendJson(res, 400, { error: { message: '非法目标路径' } });
    try {
      const tst = await fsp.stat(absTo);
      if (!tst.isDirectory()) return sendJson(res, 400, { error: { message: '目标不是文件夹' } });
    } catch {
      return sendJson(res, 404, { error: { message: '目标文件夹不存在' } });
    }
    absToDir = absTo;
  }
  // 文件夹移动禁区：不能移到自己或自己的子孙目录里
  if (isFolder && (to === from || to.startsWith(`${from}/`))) {
    return sendJson(res, 400, { error: { message: '不能把文件夹移到自己的子目录里' } });
  }

  // 移到自身所在目录：无操作（排序交给 /api/papers；绝不能走「同名同 size 去重」把源文件删了）
  if (absToDir === path.dirname(absFrom)) {
    return sendJson(res, 200, { ok: true, from, to, name: path.basename(absFrom), moved: false });
  }

  let finalName = path.basename(absFrom);
  const targetAbs = path.join(absToDir, finalName);
  try {
    const tst = await fsp.stat(targetAbs);
    if (isFolder) {
      finalName = await uniqueFolderName(absToDir, finalName);
    } else {
      finalName = await uniquePdfNameInDir(absToDir, finalName);
    }
  } catch { /* 目标无同名文件，直接用原名 */ }

  const absNew = path.join(absToDir, finalName);
  try {
    if (integrationApp) {
      if (isFolder) await applyTrustedLibraryChange({ action: 'move_folder', sourcePath: from, destinationPath: to ? `${to}/${finalName}` : finalName });
      else await moveStablePaper(from, to ? `${to}/${finalName}` : finalName);
    } else await fsp.rename(absFrom, absNew);
  } catch (e) {
    sec.diag(`移动失败: ${e && e.message}`);
    return sendJson(res, 500, { error: { message: '移动失败：文件可能正被其它程序占用' } });
  }
  // order 前缀替换 + 去重
  const newRel = to ? `${to}/${finalName}` : finalName;
  await updatePaperOrderAfterMove(from, newRel, isFolder);
  console.log(`[move] ${from} -> ${newRel}`);
  return sendJson(res, 200, { ok: true, from, to: newRel, name: finalName, moved: true });
}

function streamFile(res, absPath, opts) {
  const rs = fs.createReadStream(absPath, opts);
  rs.on('error', () => { try { res.destroy(); } catch { /* ignore */ } });
  res.on('close', () => { try { rs.destroy(); } catch { /* ignore */ } });
  rs.pipe(res);
}

/** 支持 Range 的 PDF 读取，大文件不用一次性加载进内存 */
function servePdf(req, res, absPath) {
  let stat;
  try {
    stat = fs.statSync(absPath);
  } catch {
    return send(res, 404, 'PDF 不存在');
  }
  const total = stat.size;
  const range = req.headers.range;
  const baseHeaders = {
    'Content-Type': 'application/pdf',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
  };
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    if (m) {
      let start;
      let end;
      if (m[1] === '') {
        // 后缀区间 bytes=-N：最后 N 字节
        const n = parseInt(m[2] || '0', 10);
        if (!n) {
          res.writeHead(416, { 'Content-Range': `bytes */${total}` });
          return res.end();
        }
        start = Math.max(0, total - n);
        end = total - 1;
      } else {
        start = parseInt(m[1], 10);
        end = m[2] ? parseInt(m[2], 10) : total - 1;
      }
      if (Number.isNaN(start) || start < 0) start = 0;
      if (Number.isNaN(end) || end >= total) end = total - 1;
      if (start > end || start >= total) {
        res.writeHead(416, { 'Content-Range': `bytes */${total}` });
        return res.end();
      }
      res.writeHead(206, {
        ...baseHeaders,
        'Content-Range': `bytes ${start}-${end}/${total}`,
        'Content-Length': end - start + 1,
      });
      if (req.method === 'HEAD') return res.end();
      return streamFile(res, absPath, { start, end });
    }
  }
  res.writeHead(200, { ...baseHeaders, 'Content-Length': total });
  if (req.method === 'HEAD') return res.end();
  streamFile(res, absPath);
}

/* ------------------------------------------------------------------- chat */

function normalizeChatUrl(baseURL) {
  let base = String(baseURL || '').trim().replace(/\/+$/, '');
  if (!base) throw new Error('没有配置 API 地址');
  if (!/^https?:\/\//i.test(base)) throw new Error('API 地址必须以 http:// 或 https:// 开头');
  if (/\/chat\/completions$/i.test(base)) return base;
  return `${base}/chat/completions`;
}

async function handleChat(req, res) {
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (e) {
    return sendJson(res, 400, { error: { message: sec.sanitizeMessage(`请求体解析失败: ${e.message}`, '请求体解析失败') } });
  }

  const forbidden = sec.CHAT_FORBIDDEN.filter((k) => Object.prototype.hasOwnProperty.call(payload, k));
  if (forbidden.length) {
    sec.diag(`/api/chat 请求体里的 ${forbidden.join(', ')} 已忽略（只能来自 data/config.json）`);
  }
  const unknown = Object.keys(payload).filter((k) => !sec.CHAT_FIELDS.has(k) && !sec.CHAT_FORBIDDEN.includes(k));
  if (unknown.length) sec.diag(`/api/chat 忽略未知字段: ${unknown.join(', ')}`);

  const stored = await readDataFile('config.json', {});
  const baseURL = stored.baseURL || DEFAULT_CONFIG.baseURL;
  const apiKey = stored.apiKey || '';
  // 视觉模型：前端只传 useVision 标记，模型名仍只从本机 config 取（请求体里的 model 被忽略）。
  const wantsVision = payload.useVision === true || payload.useVision === '1';
  const model = (wantsVision && stored.visionModel) ? stored.visionModel : (stored.model || DEFAULT_CONFIG.model);

  let url;
  try {
    url = normalizeChatUrl(baseURL);
  } catch (e) {
    return sendJson(res, 400, { error: { message: e.message } });
  }

  if (!Array.isArray(payload.messages) || payload.messages.length === 0) {
    return sendJson(res, 400, { error: { message: 'messages 不能为空' } });
  }

  /** temperature：必须落在 [0,2]，超范围直接 400（不静默改写用户请求） */
  const temp = sec.pickTemperature(payload.temperature, DEFAULT_CONFIG.temperature);
  if (temp.error) return sendJson(res, 400, { error: { message: temp.error } });

  /** max_tokens：正整数且在上限内 */
  const mt = sec.pickMaxTokens(payload.max_tokens);
  if (mt.error) return sendJson(res, 400, { error: { message: mt.error } });

  /** A 线 P2.5：只读工具的受限透传（形状/大小校验，不合规 400） */
  const tools = sec.pickTools(payload.tools);
  if (tools.error) return sendJson(res, 400, { error: { message: tools.error } });
  const toolChoice = sec.pickToolChoice(payload.tool_choice, tools.value);
  if (toolChoice.error) return sendJson(res, 400, { error: { message: toolChoice.error } });

  /** idleMs：请求体可以缩短看门狗，但同样要夹在范围内 */
  const idleMs = sec.clampNumber(payload.idleMs, sec.LIMITS.idleMs.min, sec.LIMITS.idleMs.max)
    ?? sec.clampNumber(Number(stored.idleMs), sec.LIMITS.idleMs.min, sec.LIMITS.idleMs.max)
    ?? DEFAULT_CONFIG.idleMs;

  const body = {
    model,
    messages: payload.messages,
    stream: payload.stream !== false,
    temperature: temp.value,
  };
  // GPT-6 Luna 的 Chat Completions 工具调用要求 none；同时避免默认 medium 思考拖慢交互。
  // 模型选择仍只来自本机配置，消息内容不参与分流。
  if (/^gpt-6-luna(?:-\d{4}-\d{2}-\d{2})?$/.test(String(model).split('/').at(-1))) body.reasoning_effort = 'none';
  if (mt.value !== null) body.max_tokens = mt.value;
  if (tools.value) {
    body.tools = tools.value;
    if (toolChoice.value !== null) body.tool_choice = toolChoice.value;
    if (payload.parallel_tool_calls === false) body.parallel_tool_calls = false;
  }

  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  headers['User-Agent'] = 'prt/1.0';

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  req.on('aborted', onAbort);
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  let upstream;
  try {
    upstream = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (e) {
    if (controller.signal.aborted) return;
    // 审计 §P2：不回显完整上游 URL 和底层网络异常原文，细节只进本地诊断日志
    sec.diag(`连接上游失败 url=${url} err=${e && e.message}`);
    return sendJson(res, 502, {
      error: { message: `连接 API 地址失败：${sec.sanitizeMessage(e && e.message, '网络请求失败')}。请到设置页检查 API 地址 / 网络 / 代理。` },
    });
  }

  if (!upstream.ok) {
    const text = await upstream.text().catch(() => '');
    let msg = text;
    try {
      const j = JSON.parse(text);
      msg = j?.error?.message || j?.message || text;
    } catch {
      /* 保持原文 */
    }
    sec.diag(`上游返回 ${upstream.status}: ${sec.sanitizeMessage(msg, '')}`);
    return sendJson(res, upstream.status, {
      error: { message: sec.sanitizeMessage(msg, `上游返回 ${upstream.status}`) },
    });
  }

  if (!body.stream) {
    const type = upstream.headers.get('content-type') || 'application/json; charset=utf-8';
    const text = await upstream.text();
    return send(res, 200, text, { 'Content-Type': type });
  }

  // 上游可能忽略 stream:true 直接回普通 JSON。
  // 这时绝不能给它贴上 text/event-stream —— 前端会当成 SSE 去解析，
  // 结果一个 data: 行都没有，表现为「模型没有返回任何内容」的空白气泡。
  const upstreamType = (upstream.headers.get('content-type') || '').toLowerCase();
  if (!upstreamType.includes('event-stream')) {
    const text = await upstream.text();
    return send(res, 200, text, {
      'Content-Type': upstreamType || 'application/json; charset=utf-8',
    });
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  // 上游空闲超时：一段时间一个字节都收不到就主动收尾，
  // 否则连接会一直挂着，前端看起来就是「卡住了」
  // idleMs 已经在上面按 [LIMITS.idleMs] 范围校验过，这里直接用
  let idleTimer = null;
  let idled = false;
  const onIdle = () => {
    idled = true;
    try { controller.abort(); } catch { /* ignore */ }
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify({ error: { message: `上游超过 ${Math.round(idleMs / 1000)} 秒没有返回任何数据` } })}\n\n`);
      res.end();
    }
  };
  const bumpIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(onIdle, idleMs);
  };

  bumpIdle();
  try {
    for await (const chunk of Readable.fromWeb(upstream.body)) {
      bumpIdle();
      res.write(chunk);
    }
  } catch (e) {
    if (!controller.signal.aborted && !idled) {
      sec.diag(`读取上游流失败: ${e && e.message}`);
      res.write(`data: ${JSON.stringify({ error: { message: `读取上游流失败：${sec.sanitizeMessage(e && e.message, '网络中断')}` } })}\n\n`);
    }
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
    if (!res.writableEnded) res.end();
  }
}

/* ---------------------------------------------------------- 文献检索 */

const FETCH_TIMEOUT = 9000;

async function getText(url, accept = '*/*', ua = 'prt/1.0 (local; reference lookup)', timeoutMs = FETCH_TIMEOUT) {
  const r = await fetch(url, {
    headers: { 'User-Agent': ua, Accept: accept, 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
}


const REF_VENUE_RE = /^(in|proceedings|proc\.?|advances|journal|transactions|conference|workshop|symposium|arxiv|corr|pages?|vol\.?|pp\.?|press|ieee|acm|springer|elsevier|wiley|neurips|nips|icml|iclr|cvpr|iccv|eccv|acl|emnlp|naacl|aaai|ijcai|kdd|sigir|www)\b/i;
const REF_CJK_RE = /[\u4e00-\u9fa5]/;

/** 按「句末点号」切段，但 `V.` `J. R.` 这类**缩写点不切**（就是本 bug 的根因） */
function splitRefSegments(s) {
  const out = [];
  let buf = '';
  const push = () => { const t = buf.trim(); if (t) out.push(t); buf = ''; };
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '。' || ch === '．' || ch === '！' || ch === '？') { push(); continue; }
    if (ch === '.' && (i + 1 >= s.length || /\s/.test(s[i + 1]))) {
      // `V. Sindhwani` 的 `V.` 不切；但 `Hochreiter, S. Long short-term memory` 里的
      // `S.` 前面有逗号 —— 那是「姓, 名首字母」这种完整的作者写法，该切。
      const tail = buf.replace(/\s+$/, '');
      const initial = /(^|\s)[A-Z]$/.test(tail);
      const surnameInitial = /,\s*[A-Z]$/.test(tail);
      if (!initial || surnameInitial) { push(); continue; }
    }
    buf += ch;
  }
  push();
  return out;
}

/** 这一段像不像「作者列表」 */
function looksLikeAuthors(seg) {
  const t = String(seg).trim();
  if (!t) return false;
  if (/^[A-Z]\.?(\s+[A-Z]\.?)*$/.test(t)) return true;                    // 纯缩写：V. T. S.
  if (/^(and|&)\s+[^,]+$/i.test(t) && t.split(/\s+/).length <= 6) return true;   // 作者列表被切成两段的后半截
  if (/,[ ]*[A-Z]\.?$/.test(t)) return true;                              // 「姓, 名首字母」被切成一段：Hochreiter, S
  if (/(^|\s)et\s+al\.?$|等人$|等$/i.test(t)) return true;                 // et al. / 等
  const words = t.split(/\s+/).filter(Boolean);
  if (words.length > 16) return false;                                    // 太长不像作者
  const commas = (t.match(/[,，、]/g) || []).length;
  const ands = /\band\b|&/i.test(t);
  if (commas >= 2) return true;                                           // A, B, C
  if (commas >= 1 && (ands || (REF_CJK_RE.test(t) && t.length <= 20))) return true;
  if (/(^|\s)[A-Z]\.[\s,]/.test(t)) {                                     // 带缩写的人名：J. Smith
    const names = words.filter((w) => /^[A-Z]\.?$/.test(w) || /^[A-Z][A-Za-z'’-]+[,.]?$/.test(w)).length;
    if (names >= words.length - 1) return true;
  }
  return false;
}

/** 这一段像不像「标题」（而不是出版信息 / 期刊名 / 页码） */
function looksLikeTitle(seg) {
  const t = String(seg).trim();
  if (!t || REF_VENUE_RE.test(t)) return false;
  const letters = (t.match(/[A-Za-z\u4e00-\u9fa5]/g) || []).length;
  if (REF_CJK_RE.test(t)) return t.length >= 6;                           // 中文标题没空格，按字数
  return letters >= 12 && t.split(/\s+/).filter(Boolean).length >= 2;
}

function guessTitle(ref) {
  const s = String(ref).replace(/^\[\d+\]\s*/, '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  const segs = splitRefSegments(s);
  if (!segs.length) return '';
  let i = 0;
  while (i < segs.length - 1 && i < 6 && looksLikeAuthors(segs[i])) i++;
  for (let j = i; j < segs.length; j++) if (looksLikeTitle(segs[j])) return cleanTitle(segs[j]);
  return cleanTitle(segs[i]);
}

function cleanTitle(t) {
  return String(t).replace(/^[\s.,;:，。；：]+|[\s.,;:，。；：]+$/g, '').slice(0, 160);
}

/** 猜出来的标题能不能拿去检索：单字母 / 一两个词的碎片不算 */
function titleIsSearchable(t) {
  const s = String(t || '').trim();
  const letters = (s.match(/[A-Za-z\u4e00-\u9fa5]/g) || []).length;
  if (REF_CJK_RE.test(s)) return letters >= 4;                            // 中文标题没空格，4 个字就够
  if (letters < 6) return false;
  const words = s.split(/\s+/).filter(Boolean);
  return words.length >= 2 || letters >= 8;                               // 单个长词（AlphaFold）也算
}

/** 归一化成一堆词（小写、只留字母数字汉字） */
function normWords(x) {
  return String(x).toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, ' ').trim().split(' ').filter(Boolean);
}

function titleScore(a, b) {
  const A = new Set(normWords(a));
  const B = new Set(normWords(b));
  if (!A.size || !B.size) return 0;
  let hit = 0;
  for (const w of A) if (B.has(w)) hit++;
  return hit / Math.max(A.size, B.size);
}

function resultMatchesTitle(searchTitle, confident, candTitle) {
  const Q = new Set(normWords(searchTitle));
  const C = new Set(normWords(candTitle));
  if (!Q.size || !C.size) return false;
  let hit = 0;
  for (const w of C) if (Q.has(w)) hit++;
  if (!confident) return hit / C.size >= 0.8;
  return hit / Math.max(Q.size, C.size) >= 0.34;
}

function openAlexAbstract(work) {
  const index = work?.abstract_inverted_index;
  if (!index || typeof index !== 'object') return '';
  const words = [];
  for (const [word, positions] of Object.entries(index)) {
    for (const p of Array.isArray(positions) ? positions : []) {
      if (Number.isInteger(p) && p >= 0 && p < 10000) words.push([p, word]);
    }
  }
  return words.sort((a, b) => a[0] - b[0]).slice(0, 800).map((w) => w[1]).join(' ').slice(0, 4000);
}

async function searchReference(q, { reading = false } = {}) {
  const raw = String(q).replace(/\s+/g, ' ').trim().slice(0, 300);
  const guessed = guessTitle(raw);
  // 标题认不出来（单字母 / 碎片）就别拿它去搜 —— 退回整条文献串。
  // 事故回顾：`V. Sindhwani, …` 猜成 `V`，arXiv 就按「标题含 V」返回了一堆无关论文。
  const confident = titleIsSearchable(guessed);
  const title = confident ? guessed : raw;
  const results = [];
  const read = (url, accept) => getText(url, accept, undefined, reading ? 2500 : FETCH_TIMEOUT);

  // 1) arXiv：先按标题精确搜，没有再退回全文搜
  for (const query of [`ti:"${title}"`, `all:"${title}"`].slice(0, reading ? 1 : 2)) {
    try {
      const xml = await read(
        `https://export.arxiv.org/api/query?search_query=${encodeURIComponent(query)}&max_results=3`,
        'application/atom+xml',
      );
      for (const e of xml.split('<entry>').slice(1)) {
        const t = (/<title>([\s\S]*?)<\/title>/.exec(e)?.[1] || '').replace(/\s+/g, ' ').trim();
        const id = (/<id>([\s\S]*?)<\/id>/.exec(e)?.[1] || '').trim();
        const year = (/<published>(\d{4})/.exec(e)?.[1]) || '';
        if (!/arxiv\.org\/abs\//.test(id)) continue;
        const snippet = stripTags((/<summary>([\s\S]*?)<\/summary>/.exec(e)?.[1] || '')).slice(0, 4000);
        results.push({ source: 'arXiv', title: t, year, venue: 'arXiv', url: id, pdfUrl: id.replace('/abs/', '/pdf/'), snippet, excerptKind: 'abstract' });
      }
      if (results.length) break;
    } catch { /* 换下一个源 */ }
  }

  // 2) OpenAlex：免费无密钥，而且有开放获取直链
  if (!(reading && results.some((r) => r.snippet && resultMatchesTitle(title, confident, r.title)))) try {
    const j = JSON.parse(await read(
      `https://api.openalex.org/works?search=${encodeURIComponent(title)}&per-page=4&select=title,publication_year,doi,open_access,primary_location,abstract_inverted_index`,
      'application/json',
    ));
    for (const w of j.results || []) {
      const oa = w.open_access?.oa_url || '';
      results.push({
        source: 'OpenAlex',
        title: w.title || '',
        year: w.publication_year ? String(w.publication_year) : '',
        venue: w.primary_location?.source?.display_name || '',
        url: w.doi || w.primary_location?.landing_page_url || '',
        pdfUrl: /\.pdf(\?|$)/i.test(oa) ? oa : '',
        oaUrl: oa,
        snippet: openAlexAbstract(w), excerptKind: 'abstract',
      });
    }
  } catch { /* 忽略 */ }

  // 3) Crossref：用整条文献串检索，覆盖最广
  if (!reading) try {
    const j = JSON.parse(await read(
      `https://api.crossref.org/works?query.bibliographic=${encodeURIComponent(raw.slice(0, 220))}&rows=3&select=title,DOI,URL,issued,container-title`,
      'application/json',
    ));
    for (const w of j.message?.items || []) {
      const doi = w.DOI || '';
      results.push({
        source: 'Crossref',
        title: (w.title || [])[0] || '',
        year: w.issued?.['date-parts']?.[0]?.[0] ? String(w.issued['date-parts'][0][0]) : '',
        venue: (w['container-title'] || [])[0] || '',
        url: w.URL || (doi ? `https://doi.org/${doi}` : ''),
        pdfUrl: '',
      });
    }
  } catch { /* 忽略 */ }

  // 4) Semantic Scholar：能通就补一条（经常 429，失败无所谓）
  if (!reading) try {
    const j = JSON.parse(await read(
      `https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(title)}&limit=3&fields=title,year,venue,url,openAccessPdf`,
      'application/json',
    ));
    for (const p of j.data || []) {
      results.push({
        source: 'Semantic Scholar',
        title: p.title || '',
        year: p.year ? String(p.year) : '',
        venue: p.venue || '',
        url: p.url || '',
        pdfUrl: p.openAccessPdf?.url || '',
      });
    }
  } catch { /* 忽略 */ }

  // 去重 → 丢掉和标题无关的 → 按「标题相似度 + 有没有 PDF 直链」排序
  const seen = new Set();
  const uniq = [];
  let dropped = 0;
  results.sort((a, b) => Number(!!b.snippet) - Number(!!a.snippet));
  for (const r of results) {
    const key = (r.title || r.url || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, '').slice(0, 60);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (!resultMatchesTitle(title, confident, r.title)) { dropped++; continue; }
    r.score = titleScore(title, r.title) + (r.pdfUrl ? 0.35 : 0) + (r.url?.includes('doi.org') || r.url?.includes('arxiv.org') ? 0.1 : 0);
    uniq.push(r);
  }
  uniq.sort((a, b) => b.score - a.score);

  return {
    query: raw,
    title,
    titleGuessed: confident,     // false = 没认出标题，这次是拿整条文献串搜的
    dropped,                     // 被相关性判据丢掉的条数（前端据此解释「为什么是空的」）
    results: uniq.slice(0, 6).map(({ score, ...r }) => r),
    searchUrl: `https://www.bing.com/search?q=${encodeURIComponent(`${title} pdf`)}`,
    scholarUrl: `https://scholar.google.com/scholar?q=${encodeURIComponent(title)}`,
  };
}
/* ---------------------------------------------------------- 联网搜索 */

const SEARCH_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const searchCache = new Map();     // q -> { at, data }
const SEARCH_TTL = 5 * 60 * 1000;

function stripTags(s) {
  return String(s)
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&ensp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/\s+/g, ' ')
    .trim();
}

/** Bing 的结果块最规整：直链 + 摘要 */
function parseBing(html) {
  const out = [];
  for (const b of html.split(/<li class="b_algo"/).slice(1)) {
    const m = /<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(b);
    if (!m) continue;
    const url = stripTags(m[1]);
    const title = stripTags(m[2]);
    let snippet = '';
    const sm = /<p[^>]*>([\s\S]*?)<\/p>/.exec(b);
    if (sm) snippet = stripTags(sm[1]);
    if (title && /^https?:\/\//.test(url)) out.push({ title, url, snippet });
  }
  return out;
}

function parseSogou(html) {
  const out = [];
  for (const b of html.split(/<div class="vrwrap"/).slice(1)) {
    const m = /<h3[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(b);
    if (!m) continue;
    let url = stripTags(m[1]);
    if (url.startsWith('/link')) url = `https://www.sogou.com${url}`;
    const title = stripTags(m[2]);
    let snippet = '';
    const sm = /<div class="text-layout[^"]*"[^>]*>([\s\S]*?)<\/div>/.exec(b) || /<p[^>]*class="star-wiki"[^>]*>([\s\S]*?)<\/p>/.exec(b);
    if (sm) snippet = stripTags(sm[1]);
    if (title && /^https?:\/\//.test(url)) out.push({ title, url, snippet });
  }
  return out;
}

function parseBaidu(html) {
  const out = [];
  for (const b of html.split(/<div[^>]*class="result[^"]*"/).slice(1)) {
    const m = /<h3[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(b);
    if (!m) continue;
    const url = stripTags(m[1]);
    const title = stripTags(m[2]);
    let snippet = '';
    const sm = /class="c-abstract[^"]*"[^>]*>([\s\S]*?)<\/span>/.exec(b);
    if (sm) snippet = stripTags(sm[1]);
    if (title && /^https?:\/\//.test(url)) out.push({ title, url, snippet });
  }
  return out;
}

function queryTokens(q) {
  const s = String(q || '').toLowerCase();
  const toks = new Set();
  for (const w of s.match(/[a-z][a-z0-9+#._-]*/g) || []) if (w.length >= 2) toks.add(w);
  const cjk = s.replace(/[^\u4e00-\u9fa5]+/g, ' ');
  for (const run of cjk.split(/\s+/)) {
    for (let i = 0; i + 2 <= run.length; i++) toks.add(run.slice(i, i + 2));   // 所有二字组
  }
  return [...toks];
}

function looksRelevant(query, results) {
  const toks = queryTokens(query);
  if (!toks.length) return true;           // 纯符号之类的查询，没法判断，放行
  const hit = results.filter((r) => {
    const hay = `${r.title || ''} ${r.snippet || ''}`.toLowerCase();
    return toks.some((t) => hay.includes(t));
  }).length;
  // 要求「过半数结果都沾边」。只要求 1 条的话，长问句几乎必然蒙中一个二字组
  // （问句里的二字组太多了），兜底就形同虚设。
  return hit >= Math.max(2, Math.ceil(results.length / 2));
}

/**
 * 联网搜索。依次试 Bing(cn) → 搜狗 → 百度，谁先给出够用的结果就用谁。
 * 都是公开页面、不需要密钥；结果缓存 5 分钟，避免同一个问题反复打人家。
 */
async function webSearch(q, n = 6) {
  const query = String(q || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!query) return { query, provider: '', results: [] };

  const key = query.toLowerCase();
  const hit = searchCache.get(key);
  if (hit && Date.now() - hit.at < SEARCH_TTL) return hit.data;

  const engines = [
    ['Bing', `https://cn.bing.com/search?q=${encodeURIComponent(query)}&setlang=zh-CN`, parseBing],
    ['搜狗', `https://www.sogou.com/web?query=${encodeURIComponent(query)}`, parseSogou],
    ['百度', `https://www.baidu.com/s?wd=${encodeURIComponent(query)}`, parseBaidu],
  ];
  let dropped = 0;
  for (const [name, url, parse] of engines) {
    try {
      const html = await getText(url, 'text/html,application/xhtml+xml', SEARCH_UA);
      const all = parse(html);
      const results = all.slice(0, n);
      if (results.length >= 2 && looksRelevant(query, results)) {
        const data = { query, provider: name, results };
        if (searchCache.size > 200) searchCache.clear();
        searchCache.set(key, { at: Date.now(), data });
        return data;
      }
      if (results.length >= 2) dropped++;
    } catch { /* 换下一个引擎 */ }
  }
  // 这里不能写「反正别的引擎失败了，就把这批不相关的先给出去」。
  // 之前留过这么一个兜底，结果 Bing 退化成单字查询时，一堆「这」字的字典释义
  // 照样被当成来源返回给模型和用户。宁可不给，也别给错的。
  return {
    query, provider: '', results: [],
    error: dropped
      ? '搜到的结果和问题对不上，已丢弃（换个更具体的问法试试）'
      : '几个搜索引擎都没返回可用结果（可能被限流或断网）',
  };
}

/* --------------------------------------------------------------- 联网导入 */

/** 一次性导入的大小上限（比拖拽上传小一些，够放任何论文了） */
const MAX_IMPORT = 128 * 1024 * 1024;

/**
 * IPv4 点分四段 → [a,b,c,d]；不合法的段返回 [256,...]（调用方按「内网」处理）。
 */
function parseIPv4Quad(s) {
  const parts = String(s).split('.');
  if (parts.length !== 4) return null;
  const out = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : 256));
  return out;
}

function isPrivateHost(hostname) {
  let h = String(hostname || '').toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  // 结尾的点：`http://localhost./` 完全合法，DNS 上等价于 `localhost`（实测解析到 ::1），
  // 但 `h === 'localhost'` / `endsWith('.localhost')` 都拦不住它。
  h = h.replace(/\.+$/, '');
  if (!h) return true;

  // 主机名形态
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')
    || h.endsWith('.home.arpa') || h.endsWith('.lan') || h.endsWith('.intranet')) return true;

  // IPv6（只在确实是 IPv6 字面量时才按前缀判，避免 `fc` / `fd` 开头的主机名被误伤）
  if (h.includes(':')) {
    if (h === '::1' || h === '::') return true;
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h);
    if (mappedHex) {
      const v = (parseInt(mappedHex[1], 16) * 65536) + parseInt(mappedHex[2], 16);
      const quad = [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
      return isPrivateIPv4(quad);
    }
    const mappedDotted = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(h);
    if (mappedDotted) return isPrivateIPv4(parseIPv4Quad(mappedDotted[1]));
    if (h.startsWith('fe80:') || h.startsWith('fec0:')) return true;   // 链路本地 / 站点本地
    if (/^f[cd][0-9a-f]{0,2}:/.test(h)) return true;                    // fc00::/7 唯一本地地址
    if (h.startsWith('ff')) return true;                                // 组播
    if (/^2001:0?db8:/.test(h)) return true;                            // 文档用网段
    if (/^64:ff9b:/.test(h) || /^2002:/.test(h)) return true;           // NAT64 / 6to4（可能映射到内网）
    return false;
  }

  // IPv4
  const quad = parseIPv4Quad(h);
  if (!quad) return false;
  return isPrivateIPv4(quad);
}

/** [a,b,c,d] 是不是回环 / 私网 / 链路本地 / 保留地址 */
function isPrivateIPv4(quad) {
  if (!quad) return true;
  if (quad.some((n) => n > 255)) return true;        // 不合法的字面量一律当内网（宁严勿松）
  const [a, b] = quad;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;           // 链路本地 + 云元数据 169.254.169.254
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;   // 基准测试网段
  if (a >= 224) return true;                          // 组播 / 保留
  return false;
}

function checkFetchUrl(raw, checkPrivate = true) {
  let u;
  try {
    u = new URL(String(raw || '').trim());
  } catch {
    return { error: 'url 格式不对' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { error: '只支持 http/https 链接' };
  }
  if (u.username || u.password) {
    return { error: 'url 不允许携带用户名密码' };
  }
  if (checkPrivate && isPrivateHost(u.hostname)) {
    return { error: '内网地址不允许导入' };
  }
  return { url: u };
}

/** 重定向跳数上限（审计 §P1：例如最多 3 跳） */

/** 从 URL 或 Content-Disposition 里猜一个像样的文件名 */
function guessPdfName(finalUrl, disposition) {
  const cd = String(disposition || '');
  let raw = '';
  const star = /filename\*\s*=\s*([^;]+)/i.exec(cd);
  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(cd);
  if (star) {
    // filename*=UTF-8''%E8%AE%BA%E6%96%87.pdf
    const v = star[1].trim().replace(/^[^']*'[^']*'/, '');
    try { raw = decodeURIComponent(v); } catch { raw = v; }
  } else if (plain) {
    raw = plain[1].trim();
  }
  if (!raw) {
    try {
      const p = decodeURIComponent(new URL(finalUrl).pathname);
      raw = p.split('/').filter(Boolean).pop() || '';
    } catch { raw = ''; }
  }
  raw = raw.replace(/\.(pdf|PDF)(\?.*)?$/, '.pdf');
  if (!/\.pdf$/i.test(raw)) raw = `${raw || 'imported'}.pdf`;
  return raw;
}

/**
 * GET /api/import-pdf?url=<http(s) 链接>[&name=...]
 * 把远处的 PDF 抓回来存进 papers/，前端刷新列表就能读。
 * 只认真正的 PDF（校验文件头），网页/登录页一律拒绝。
 */
async function handleImportPdf(res, url) {
  const target = (url.searchParams.get('url') || '').trim();
  if (!target) return sendJson(res, 400, { error: { message: '缺少 url' } });
  if (target.length > 2000) return sendJson(res, 400, { error: { message: 'url 过长' } });

  const checked = checkFetchUrl(target);
  if (checked.error) return sendJson(res, 400, { error: { message: checked.error } });
  let downloaded;
  try { downloaded = await downloadPublicPdf(target, { maxBytes: MAX_IMPORT }); }
  catch (error) {
    const errors = {
      IMPORT_URL_INVALID: [400, '链接格式无效'],
      IMPORT_ADDRESS_DENIED: [400, '内网地址不允许导入'],
      FILE_TOO_LARGE: [413, 'PDF 文件超过大小限制'],
      INVALID_PDF: [400, '这个链接不是 PDF，请检查 PDF 直链'],
    };
    const [status, message] = errors[error.code] || [502, '下载 PDF 失败，请检查链接后重试'];
    return sendJson(res, status, { error: { code: error.code || 'IMPORT_DOWNLOAD_FAILED', message } });
  }
  const { bytes: body, finalUrl, disposition } = downloaded;
  const wanted = sanitizePdfName(url.searchParams.get('name') || guessPdfName(finalUrl, disposition));
  const name = sanitizePdfName(wanted) || 'imported.pdf';
  const folderRel = normalizeRel(url.searchParams.get('folder'));
  const absDir = await resolveTargetDir(folderRel);
  if (!absDir) return sendJson(res, 400, { error: { message: '目标文件夹不存在或不可写' } });

  try {
    if (integrationApp) return sendJson(res, 200, await importStablePaper(absDir, name, folderRel, body));
    const final = await uniquePdfNameInDir(absDir, name, body.length);
    await fsp.writeFile(path.join(absDir, final), body);
    const st = await fsp.stat(path.join(absDir, final));
    const rel = folderRel ? `${folderRel}/${final}` : final;
    // 日志里不打印完整 URL 的查询串（可能带 token / 签名），只留主机 + 文件名
    console.log(`[import] ${rel} (${Math.round(body.length / 1024)}KB) <- ${hostLabel(finalUrl)}`);
    return sendJson(res, 200, {
      ok: true,
      name: final,
      folder: folderRel,
      path: rel,
      size: st.size,
      mtime: st.mtimeMs,
      docId: docIdOf(final),
      url: `/api/pdf?path=${encodeURIComponent(rel)}`,
    });
  } catch (e) {
    sec.diag(`写入 papers/ 失败: ${e && e.message}`);
    return sendJson(res, 500, { error: { message: '写入 papers/ 失败：请检查磁盘空间与目录权限' } });
  }
}

/** 日志里用的「主机名」标签：去掉 path / query，避免把签名或 token 写进日志 */
function hostLabel(rawUrl) {
  try {
    return new URL(rawUrl).host;
  } catch {
    return 'unknown-host';
  }
}

/* ----------------------------------------------------------------- upload */

/** 文件名洗净：去掉路径分隔符和控制字符，保证以 .pdf 结尾 */
function sanitizePdfName(name) {
  let n = String(name || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/^[.\s]+/, '')
    .trim();
  if (!n) return null;
  if (!/\.pdf$/i.test(n)) n += '.pdf';
  const ext = path.extname(n);
  const stem = n.slice(0, n.length - ext.length).slice(0, 140);
  return `${stem || 'uploaded'}${ext}`;
}

/** 同名同大小 → 认为已经导入过，直接复用；否则加 (2)(3) 后缀（根目录版，兼容旧调用） */
async function uniquePdfName(base, size) {
  return uniquePdfNameInDir(PAPERS_DIR, base, size);
}

async function handleUpload(req, res, url) {
  const rawName = url.searchParams.get('name') || '';
  const isPresentation = /\.pptx?$/i.test(rawName);
  const name = sanitizePdfName(isPresentation ? rawName.replace(/\.pptx?$/i, '.pdf') : rawName);
  if (!name) return sendJson(res, 400, { error: { message: '文件名不合法' } });
  const folderRel = normalizeRel(url.searchParams.get('folder'));
  const absDir = await resolveTargetDir(folderRel);
  if (!absDir) return sendJson(res, 400, { error: { message: '目标文件夹不存在或不可写' } });

  let body;
  try {
    body = await readBody(req, MAX_UPLOAD);
  } catch (e) {
    if (e && e.code === 'PAYLOAD_TOO_LARGE') {
      return sendJson(res, 413, { error: { message: `请求体过大（上限 ${Math.round(MAX_UPLOAD / 1048576)}MB），已拒绝，未写入任何数据` } });
    }
    return sendJson(res, 400, { error: { message: '请求体读取失败' } });
  }
  if (!body.length) return sendJson(res, 400, { error: { message: '空文件' } });
  if (isPresentation) {
    try { body = await convertPowerPoint(body, rawName, url.searchParams.get('taskId')); }
    catch (e) { return sendJson(res, e.status || 500, { error: { message: e.status ? e.message : 'PowerPoint 转换失败，请检查磁盘空间与目录权限' } }); }
  }
  if (body.subarray(0, 5).toString('latin1') !== '%PDF-') {
    return sendJson(res, 400, { error: { message: '这不是一个 PDF 文件' } });
  }

  try {
    if (integrationApp) return sendJson(res, 200, await importStablePaper(absDir, name, folderRel, body));
    let final = await uniquePdfNameInDir(absDir, name, isPresentation ? -1 : body.length);
    if (isPresentation) {
      // Publish a complete PDF atomically; never reuse an unrelated same-size PDF.
      const temp = path.join(absDir, `.ppt-${crypto.randomUUID()}.tmp`);
      try {
        await fsp.writeFile(temp, body, { flag: 'wx' });
        for (;;) {
          try {
            try { await fsp.link(temp, path.join(absDir, final)); }
            catch (e) {
              if (!['ENOTSUP', 'EPERM', 'EINVAL', 'ENOSYS'].includes(e.code)) throw e;
              // FAT/exFAT portable drives do not support hard links.
              await fsp.copyFile(temp, path.join(absDir, final), fs.constants.COPYFILE_EXCL);
            }
            break;
          }
          catch (e) { if (e.code !== 'EEXIST') throw e; final = await uniquePdfNameInDir(absDir, name, -1); }
        }
      } finally { await fsp.unlink(temp).catch(() => {}); }
    } else await fsp.writeFile(path.join(absDir, final), body);
    const st = await fsp.stat(path.join(absDir, final));
    const rel = folderRel ? `${folderRel}/${final}` : final;
    console.log(`[upload] ${rel} (${Math.round(body.length / 1024)}KB)`);
    return sendJson(res, 200, {
      ok: true,
      name: final,
      folder: folderRel,
      path: rel,
      size: st.size,
      mtime: st.mtimeMs,
      docId: docIdOf(final),
      url: `/api/pdf?path=${encodeURIComponent(rel)}`,
    });
  } catch (e) {
    // 审计 §P2：磁盘错误里带完整路径，只进本地诊断日志
    sec.diag(`写入 papers/ 失败: ${e && e.message}`);
    return sendJson(res, 500, { error: { message: '写入 papers/ 失败：请检查磁盘空间与目录权限' } });
  }
}

/* ------------------------------------------- 会话 meta（P0 会话系统 v4） */

/** 用户手改标题的上限 */
const SESSION_TITLE_MAX = 120;
/** 自动派生标题上限（设计文档：首条用户消息 28 字） */
const SESSION_DERIVED_TITLE_MAX = 28;
const SESSION_TS_MIN = 1e11;
const SESSION_TS_MAX = 1e14;

function collapsWs(s) {
  return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
}

/** 合法的毫秒时间戳；0 表示没有/不合法 */
function sessionTs(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > SESSION_TS_MIN && n < SESSION_TS_MAX ? Math.round(n) : 0;
}

/**
 * 会话内容指纹：只回答「这次保存是不是真的改了内容」。
 * 规则故意保持简单：条目数 + 最后一条文本前 80 字 + history 长度 + summary 长度 +
 * summaryCovered + ops 数。desktop/src/api.rs 有完全相同的实现 ——
 * 换后端（Node ↔ Rust）不能造成 updatedAt 抖动。
 */
function sessionContentFingerprint(data) {
  const entries = Array.isArray(data?.entries) ? data.entries : [];
  const lastWithText = [...entries].reverse().find((e) => e && typeof e.text === 'string' && e.text);
  const history = Array.isArray(data?.history) ? data.history : [];
  const ops = Array.isArray(data?.ops) ? data.ops : [];
  return [
    entries.length,
    String(lastWithText ? lastWithText.text : '').slice(0, 80),
    history.length,
    String(data?.summary || '').length,
    Number(data?.summaryCovered) || 0,
    ops.length,
  ].join('\u0001');
}

function sessionEntries(data) {
  return Array.isArray(data?.entries) ? data.entries : [];
}

function sessionFirstUserText(data) {
  const hit = sessionEntries(data).find((e) => e && e.kind === 'user' && typeof e.text === 'string' && e.text.trim());
  return hit ? hit.text : '';
}

function sessionLastEntryText(data) {
  const hit = [...sessionEntries(data)].reverse().find((e) => e && typeof e.text === 'string' && e.text.trim());
  return hit ? hit.text : '';
}

/** 标题：用户改过就用用户的；否则用首条用户消息；旧「解释/翻译」会话没有用户消息时
 *  退到首条有文字的助手消息，再退到首条 quote。都去掉【…】界面标记后截 28 字。
 *  desktop/src/api.rs 的 session_title_of 必须保持一致。 */
function sessionTitleOf(data) {
  const saved = collapsWs(data?.title);
  if (saved) return saved.slice(0, SESSION_TITLE_MAX);
  const clean = (s) => collapsWs(collapsWs(s).replace(/【[^】]{0,60}】/g, ' '));
  const userHit = sessionFirstUserText(data);
  if (collapsWs(userHit)) return clean(userHit).slice(0, SESSION_DERIVED_TITLE_MAX);
  for (const e of sessionEntries(data)) {
    if (e && typeof e.text === 'string' && e.text.trim()) return clean(e.text).slice(0, SESSION_DERIVED_TITLE_MAX);
  }
  for (const e of sessionEntries(data)) {
    if (e && typeof e.quote === 'string' && e.quote.trim()) return clean(e.quote).slice(0, SESSION_DERIVED_TITLE_MAX);
  }
  return '';
}

/** docIds/docTitles 按 docId 合并去重（旧文件的引用也不能丢），最多留 12 个 */
function mergeSessionDocRefs(oldData, incoming) {
  const ids = [];
  const titles = [];
  const add = (id, title) => {
    const key = collapsWs(id).slice(0, 120);
    if (!key) return;
    const i = ids.indexOf(key);
    if (i >= 0) { if (!titles[i]) titles[i] = collapsWs(title).slice(0, 200); return; }
    ids.push(key);
    titles.push(collapsWs(title).slice(0, 200));
  };
  const oldIds = Array.isArray(oldData?.docIds) ? oldData.docIds : [];
  const oldTitles = Array.isArray(oldData?.docTitles) ? oldData.docTitles : [];
  oldIds.forEach((id, i) => add(id, oldTitles[i]));
  const newIds = Array.isArray(incoming?.docIds) ? incoming.docIds : [];
  const newTitles = Array.isArray(incoming?.docTitles) ? incoming.docTitles : [];
  newIds.forEach((id, i) => add(id, newTitles[i]));
  return { docIds: ids.slice(-12), docTitles: titles.slice(-12) };
}

/**
 * 多窗口并发保存：按条目 id 合并两份会话内容（merge=1）。
 * - 同 id 条目选「更完整」的版本（用户/complete 优先，其次 text 更长）；
 * - 旧文件里没有 id 的条目按内容指纹兜底认领，避免首轮保存出现重复；
 * - 顺序保持旧文件在前、本次新增追加在后；history/ops/teaching/summary 也各自合并。
 * desktop/src/api.rs 的 merge_session_payload 要保持同一套规则。
 */
// Stable IDs for pre-ID sessions; identical legacy rows retain separate identities.
function sessionWithEntryIds(payload) {
  const seen = new Map();
  const entries = (Array.isArray(payload?.entries) ? payload.entries : []).map((row) => {
    if (collapsWs(row?.id)) return row;
    const key = ['block', 'kind', 'tag', 'page', 'quote', 'text'].map(k => collapsWs(row?.[k])).join('\u0001');
    let hash = 0xcbf29ce484222325n;
    for (const byte of Buffer.from(key, 'utf8')) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
    const stem = hash.toString(16).padStart(16, '0');
    const occurrence = seen.get(stem) || 0;
    seen.set(stem, occurrence + 1);
    return { ...row, id: `legacy-${stem}-${occurrence}` };
  });
  return { ...payload, entries };
}

function applySessionDeletions(payload, old = {}) {
  const deletedEntryIds = [...new Set([...(old?.deletedEntryIds || []), ...(payload?.deletedEntryIds || [])]
    .filter(id => typeof id === 'string' && id.trim()).map(id => collapsWs(id).slice(0, 80)))];
  const deleted = new Set(deletedEntryIds);
  const normalized = sessionWithEntryIds(payload);
  return { ...normalized, deletedEntryIds, entries: normalized.entries.filter(row => !deleted.has(collapsWs(row?.id).slice(0, 80))) };
}

function replaceSessionPayload(payload, old) {
  if (Array.isArray(payload?.entries) && !payload.entries.length && (!payload.history || !payload.history.length)) {
    // Clear keeps the conversation usable, but old windows cannot restore the
    // entries that the reader deliberately removed.
    const removed = sessionWithEntryIds(old).entries.map(row => collapsWs(row?.id).slice(0, 80)).filter(Boolean);
    payload = { ...payload, deletedEntryIds: [...(payload.deletedEntryIds || []), ...removed] };
  }
  return applySessionDeletions(payload, old);
}

function sessionEntryGeneration(row) {
  return Number.isSafeInteger(row?.generation) && row.generation >= 0 ? row.generation : 0;
}
function sessionEntryGenerationId(row) {
  return sessionEntryGeneration(row) > 0 && typeof row?.generationId === 'string'
    && /^[A-Za-z0-9_-]{1,80}$/.test(row.generationId) ? row.generationId : '';
}
function compareSessionGeneration(a, b) {
  const ga = sessionEntryGeneration(a), gb = sessionEntryGeneration(b);
  if (ga !== gb) return ga > gb ? 1 : -1;
  const ia = sessionEntryGenerationId(a), ib = sessionEntryGenerationId(b);
  return ia === ib ? 0 : ia > ib ? 1 : -1;
}
const sessionHistoryEntryId = row => collapsWs(row?.entryId).slice(0, 80);

/** Migrate only uniquely identifiable legacy question/answer pairs. Repeated
 * identical pairs remain untagged rather than guessing their ownership. */
function sessionHistoryWithEntryIds(data) {
  const pairs = [];
  let user = null;
  for (const entry of sessionWithEntryIds(data).entries) {
    if (entry?.block !== 'chat') continue;
    if (entry.kind === 'user') { user = entry; continue; }
    if (!entry.text) continue;
    const question = String(entry.retry?.question || user?.text || '').slice(0, 12000);
    const answer = String(entry.text || '').slice(0, 12000);
    const entryId = collapsWs(entry.id).slice(0, 80);
    if (entryId && question) pairs.push({ question, answer, entryId,
      generation: sessionEntryGeneration(entry), generationId: sessionEntryGenerationId(entry) });
  }
  const history = (Array.isArray(data?.history) ? data.history : []).map(row => ({ ...row }));
  for (let i = 0; i + 1 < history.length; i++) {
    const a = history[i], b = history[i + 1];
    if (a.role !== 'user' || b.role !== 'assistant' || sessionHistoryEntryId(a) || sessionHistoryEntryId(b)) continue;
    const hits = pairs.filter(pair => pair.question === String(a.content || '') && pair.answer === String(b.content || ''));
    if (hits.length !== 1) continue;
    const { entryId, generation, generationId } = hits[0];
    Object.assign(a, { entryId, generation, generationId });
    Object.assign(b, { entryId, generation, generationId });
  }
  return history;
}

function mergeSessionPayload(old, incoming) {
  const oldData = old && typeof old === 'object' && !Array.isArray(old) ? old : {};
  const next = incoming && typeof incoming === 'object' && !Array.isArray(incoming) ? incoming : {};
  const oldEntries = sessionWithEntryIds(oldData).entries;
  const newEntries = sessionWithEntryIds(next).entries;
  const idOf = (e) => collapsWs(e?.id).slice(0, 80);
  const contentKey = (e) => [e?.block, e?.kind, e?.tag, e?.page, e?.quote, e?.text]
    .map((v) => collapsWs(v).slice(0, 300)).join('\u0001');
  const rank = (e) => {
    if (e?.kind === 'user' || e?.status === 'user') return 3;
    if (e?.status === 'complete') return 2;
    return e?.status === 'pending' ? 0 : 1;
  };
  const richer = (a, b) => {
    if (!a) return { ...b };
    if (!b) return { ...a };
    // A deliberate regeneration is a new attempt. Its shorter/pending output
    // must supersede a previous complete answer and resist stale window saves.
    const version = compareSessionGeneration(a, b);
    if (version) return version > 0 ? { ...b, ...a } : { ...a, ...b };
    const ra = rank(a); const rb = rank(b);
    const pick = ra !== rb ? (ra > rb ? a : b)
      : (String(b?.text || '').length >= String(a?.text || '').length ? b : a);
    const other = pick === a ? b : a;
    return { ...other, ...pick };
  };
  const oldById = new Map();
  const oldByContent = new Map();
  oldEntries.forEach((e) => {
    const id = idOf(e);
    if (id) oldById.set(id, e);
    const ck = contentKey(e);
    if (!oldByContent.has(ck)) oldByContent.set(ck, e);
  });
  const slotOf = new Map(oldEntries.map((e, i) => [e, i]));
  const merged = oldEntries.map((e) => ({ ...e }));
  const used = new Set();
  const appended = [];
  for (const e of newEntries) {
    const id = idOf(e);
    let hit = id ? oldById.get(id) : null;
    if (!hit) {
      // 只有「至少一方没有 id」时才按内容认领，否则同文的两个不同消息会被误并成一条
      const candidate = oldByContent.get(contentKey(e));
      if (candidate && !(id && idOf(candidate))) hit = candidate;
    }
    if (hit && consumedSafe(used, slotOf.get(hit))) {
      const i = slotOf.get(hit);
      used.add(i);
      const keepId = idOf(hit) || id;
      merged[i] = { ...richer(hit, e), ...(keepId ? { id: keepId } : {}) };
    } else {
      appended.push({ ...e });
    }
  }
  const entries = [...merged, ...appended];
  // A history turn belongs to the same answer attempt as its entry. Replacing
  // an answer must replace its old model context too, even after a stale save.
  const historyKey = (m) => [m?.role, m?.kind, collapsWs(m?.content).slice(0, 300), m?.page || '', m?.docId || ''].join('\u0001');
  const history = [];
  const historySlots = new Map();
  const winningEntries = new Map(entries.map(entry => [idOf(entry), entry]));
  const deleted = new Set([...(oldData.deletedEntryIds || []), ...(next.deletedEntryIds || [])].map(id => collapsWs(id).slice(0, 80)));
  for (const original of [...sessionHistoryWithEntryIds(oldData), ...sessionHistoryWithEntryIds(next)]) {
    const entryId = sessionHistoryEntryId(original), winner = winningEntries.get(entryId);
    if (entryId && (deleted.has(entryId) || (winner && compareSessionGeneration(original, winner) < 0))) continue;
    const row = { ...original };
    if (entryId && winner?.status === 'complete' && row.role === 'assistant' && compareSessionGeneration(row, winner) === 0) {
      row.content = String(winner.text || '').slice(0, 12000);
    }
    const key = entryId ? `entry:${JSON.stringify([entryId, row.role])}` : `legacy:${historyKey(row)}`;
    const index = historySlots.get(key);
    if (index === undefined) { historySlots.set(key, history.length); history.push(row); }
    else if (entryId && compareSessionGeneration(row, history[index]) >= 0) history[index] = { ...history[index], ...row };
  }
  // ops：按 id 取较新的一份（at 更大的胜），不丢任何一边的 AI 结果记录
  const ops = [];
  const opIndex = new Map();
  for (const row of [...(Array.isArray(oldData.ops) ? oldData.ops : []), ...(Array.isArray(next.ops) ? next.ops : [])]) {
    const key = String(row?.id || '');
    if (!key) { ops.push(row); continue; }
    const prev = opIndex.get(key);
    if (prev === undefined) { opIndex.set(key, ops.length); ops.push(row); continue; }
    if (Number(row?.at || 0) >= Number(ops[prev]?.at || 0)) ops[prev] = row;
  }
  // teaching：取 walk.updatedAt 更新的那份（两边都在「读懂论文」时以最近一步为准）
  const teachAt = (t) => { const v = Date.parse(String(t?.walk?.updatedAt || '')); return Number.isFinite(v) ? v : 0; };
  const teaching = teachAt(next.teaching) >= teachAt(oldData.teaching) ? next.teaching : oldData.teaching;
  const oldSummary = String(oldData.summary || '');
  const newSummary = String(next.summary || '');
  const summary = newSummary.length >= oldSummary.length ? newSummary : oldSummary;
  const summaryCovered = summary === newSummary ? Math.max(Number(next.summaryCovered) || 0, 0) : Math.max(Number(oldData.summaryCovered) || 0, 0);
  return applySessionDeletions({ ...oldData, ...next, entries, history, ops, teaching: teaching ?? null, summary, summaryCovered }, oldData);
}
function consumedSafe(used, index) { return index !== undefined && !used.has(index); }

/**
 * POST /api/session 落盘前的整理：把 meta 补进 payload。
 * - updatedAt 只在内容真的变了时才更新（指纹没变就沿用旧值）；
 * - createdAt / pinned / archived / title 等客户端没传时沿用旧文件；
 * - 永远不丢 payload 里的内容字段。
 */
function prepareSessionRecord(payload, oldData, now) {
  const old = oldData && typeof oldData === 'object' && !Array.isArray(oldData) ? oldData : null;
  const fp = sessionContentFingerprint(payload);
  const prevFp = old ? (typeof old.contentFp === 'string' ? old.contentFp : sessionContentFingerprint(old)) : '';
  const changed = !old || fp !== prevFp;
  const refs = mergeSessionDocRefs(old, payload);
  const pinned = old?.pinned === true || payload?.pinned === true;
  const archived = old?.archived === true || payload?.archived === true;
  const createdAt = sessionTs(old?.createdAt) || sessionTs(payload?.createdAt) || now;
  const updatedAt = changed ? (sessionTs(payload?.updatedAt) || now) : (sessionTs(old?.updatedAt) || now);
  const title = collapsWs(payload?.title || old?.title).slice(0, SESSION_TITLE_MAX);
  // 标题来源优先级：user（手动改名）> ai（自动生成）> auto（首问派生）。
  // 普通内容保存不带 titleSource，沿用旧来源；手动改名永远优先，不能被自动标题覆盖。
  const oldSource = old?.titleSource === 'user' ? 'user' : (old?.titleSource === 'ai' ? 'ai' : 'auto');
  let titleSource;
  if (oldSource === 'user') titleSource = 'user';
  else if (payload?.titleSource === 'user') titleSource = 'user';
  else if (payload?.titleSource === 'ai') titleSource = 'ai';
  else if (payload?.titleSource === 'auto') titleSource = 'auto';
  else titleSource = oldSource;
  // 记忆系统：合并新旧记忆，按 id 去重（取更新的版本）
  const memoryIndex = new Map();
  const allMemories = [
    ...(Array.isArray(old?.memories) ? old.memories : []),
    ...(Array.isArray(payload?.memories) ? payload.memories : [])
  ];
  for (const mem of allMemories) {
    const memId = String(mem?.id || '');
    if (!memId) continue;
    const existing = memoryIndex.get(memId);
    if (!existing || (mem?.updatedAt || 0) >= (existing.updatedAt || 0)) {
      memoryIndex.set(memId, mem);
    }
  }
  const memories = [...memoryIndex.values()].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  return {
    ...payload,
    v: 4,
    folderPath: typeof payload?.folderPath === 'string' ? payload.folderPath.slice(0, 400)
      : (typeof old?.folderPath === 'string' ? old.folderPath : ''),
    title,
    titleSource,
    createdAt,
    updatedAt,
    lastOpenedAt: sessionTs(payload?.lastOpenedAt) || sessionTs(old?.lastOpenedAt) || updatedAt,
    pinned,
    memories: memories.length ? memories : undefined,
    pinnedAt: pinned ? (sessionTs(old?.pinnedAt) || sessionTs(payload?.pinnedAt) || updatedAt) : 0,
    archived,
    archivedAt: archived ? (sessionTs(old?.archivedAt) || sessionTs(payload?.archivedAt) || updatedAt) : 0,
    docIds: refs.docIds,
    docTitles: refs.docTitles,
    contentRev: (Number(old?.contentRev) || 0) + (changed ? 1 : 0),
    contentFp: fp,
  };
}

async function findLegacySessions(sid) {
  let latest = null;
  let latestTime = -1;
  const suffix = `-${sid}.json`;
  for (const name of await fsp.readdir(DATA_DIR)) {
    if (!name.startsWith('session-') || !name.endsWith(suffix) || name === sharedSessionName(sid)) continue;
    const data = await readDataFile(name, null);
    if (!data || storedSessionSid(name.slice('session-'.length, -5), data) !== sid || await sessionWasDeleted(name, sid)) continue;
    const time = sessionTs(data.updatedAt);
    if (time > latestTime) { latest = name; latestTime = time; }
  }
  return latest;
}

/** Keep old scoped records addressable while storing new named chats by SID. */
async function resolveSessionFileName(doc, sid) {
  const keys = docKeyCandidates(doc).filter(key => !/[/\\:]/.test(key));
  const shared = isChatSid(sid) ? sharedSessionName(sid) : null;
  if (shared) {
    if (await chatWasDeleted(sid)) return shared;
    const data = await readDataFile(shared, null);
    if (data?.storageSid === sid) return shared;
  }
  for (const key of keys) {
    const name = sessionName(key, sid);
    if (await sessionWasDeleted(name)) return name;
    if (await existingPath(path.join(DATA_DIR, name))) return name;
  }
  const scoped = sessionName(keys[0] || docIdOf('default'), sid);
  if (!shared) return scoped;
  return await findLegacySessions(sid) || (await existingPath(path.join(DATA_DIR, shared))
    || await sessionWasDeleted(shared, sid) ? scoped : shared);
}

async function writableSessionFile(file, sid) {
  const shared = sharedSessionName(sid);
  if (!isChatSid(sid) || file === shared || await existingPath(path.join(DATA_DIR, shared))) return file;
  return shared;
}

async function handle(req, res) {
  const host = String(req.headers.host || '').toLowerCase();
  const allowedHosts = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`, `[::1]:${PORT}`]);
  if (!allowedHosts.has(host)) return sendJson(res, 403, { error: { message: '非法 Host' } });
  const url = new URL(req.url, `http://${req.headers.host || HOST}`);
  const pathname = decodeURIComponent(url.pathname);

  if (pathname.startsWith('/api/') && !sameOrigin(req, PORT)) {
    return sendJson(res, 403, { error: { code: 'CROSS_ORIGIN_DENIED', message: '拒绝其他来源的请求' } });
  }
  const integrationRoute = pathname.startsWith('/api/integration/') || pathname === '/api/codex/call';
  if (integrationRoute && !sec.authorized(req, pathname)) return sec.unauthorized(res, sendJson);

  if (pathname.startsWith('/api/') && sec.isEnforced()) {
    if (!sec.authorized(req, pathname)) {
      return sec.unauthorized(res, sendJson);
    }
    // Origin / Referer 白名单只是附加防线，token 才是主防线（审计 §P0 第 4 条）
    if (!sec.originAllowed(req)) {
      return sendJson(res, 403, { error: { message: '拒绝跨站请求：Origin 不在允许列表内' } });
    }
  }

  if (['/api/integration/verre-panel', '/api/integration/verre-source', '/api/integration/verre-document'].includes(pathname)) {
    if (req.method !== 'POST') return send(res, 405, 'Method Not Allowed');
    const body = await readJsonBodyOrReq(req, res, 1024 * 1024);
    if (!body) return;
    try {
      if (pathname.endsWith('/verre-document')) {
        const paper = await integrationApp.library.call('prt_get_paper', body, integrationApp.localActor());
        const file = safeJoin(PAPERS_DIR, paper.path);
        if (!file) return sendJson(res, 404, { error: { code: 'NOT_FOUND' } });
        return sendJson(res, 200, { path: file });
      }
      return sendJson(res, 200, await require('./integration/verre-host').route(pathname.split('/').pop(), body, DATA_DIR, PORT));
    } catch (error) {
      const code = error.message === 'INVALID_ARGUMENT' ? error.message : 'VERRE_UNAVAILABLE';
      return sendJson(res, code === 'INVALID_ARGUMENT' ? 400 : 503, { error: { code, message: code } });
    }
  }
  if (integrationApp && await integrationApp.route(req, res, url)) return;

  // ---- AI 代理
  if (pathname === '/api/chat') {
    if (req.method !== 'POST') return send(res, 405, 'Method Not Allowed');
    return handleChat(req, res);
  }

  // ---- 论文目录 / 文件夹 / 排序 / 删除 / 移动
  if (pathname === '/api/papers') {
    if (req.method === 'GET') {
      const body = await decorateIntegrationPapers(await listPapers());
      // 审计 §P2：默认不返回本机绝对路径；只有显式开启诊断才给
      if (DIAGNOSTICS) body.dir = PAPERS_DIR;
      return sendJson(res, 200, body);
    }
    if (req.method === 'POST') {
      // 保存拖拽后的书架顺序；只写 data/papers-order.json，不动文件本身
      const raw = await readJsonBodyOrReq(req, res, sec.BODY_LIMITS.papers);
      if (raw === null) return undefined;
      const order = sanitizePaperOrder(raw);
      if (!order) return sendJson(res, 400, { error: { message: '请求体缺少 order 数组' } });
      try {
        await writePaperOrder(order);
      } catch (e) {
        sec.diag(`保存 papers-order.json 失败: ${e && e.message}`);
        return sendJson(res, 500, { error: { message: '保存文件顺序失败，请检查磁盘空间与目录权限' } });
      }
      return sendJson(res, 200, { ok: true, count: order.length });
    }
    if (req.method === 'DELETE') return handleDeletePaper(req, res, url);
    return send(res, 405, 'Method Not Allowed');
  }

  // ---- 文件夹管理：POST 新建 / PATCH 重命名 / DELETE 删除
  if (pathname === '/api/folders') {
    if (req.method === 'POST') return handleCreateFolder(req, res, url);
    if (req.method === 'PATCH') return handleRenameFolder(req, res, url);
    if (req.method === 'DELETE') return handleDeleteFolder(req, res, url);
    return send(res, 405, 'Method Not Allowed');
  }

  // ---- 移动 PDF / 文件夹（含拖出拖入）
  if (pathname === '/api/move') {
    if (req.method !== 'POST') return send(res, 405, 'Method Not Allowed');
    return handleMove(req, res, url);
  }

  /**
   * GET /api/open-url?url=<http(s) 链接>
   * 页面里的外链统一走这里交给系统默认浏览器。
   * （桌面版是 WebView2 外壳，`<a target="_blank">` 默认不会有任何反应。）
   */
  if (pathname === '/api/open-url') {
    const target = (url.searchParams.get('url') || '').trim();
    if (!target) return sendJson(res, 400, { error: '缺少 url' });
    if (target.length > 2000) return sendJson(res, 400, { error: 'url 过长' });
    // http(s) 交给浏览器；PDF 里的 mailto: 交给邮件程序（不允许空白 / 引号 / 控制字符）
    const mailto = /^mailto:[^\s"\u0000-\u001f\u007f]+$/i.test(target);
    if (!/^https?:\/\//i.test(target) && !mailto) return sendJson(res, 400, { error: '只允许打开 http/https/mailto 链接' });
    openBrowser(target);
    // 日志只留主机名：外链查询串里可能带签名 / 会话标识；邮件地址一律不记
    console.log(`[open] 已交给系统浏览器: ${mailto ? 'mailto:…' : hostLabel(target)}`);
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/pdf') {
    if (integrationApp && url.searchParams.has('paperId')) {
      try {
        const { bytes } = await integrationApp.library.pinPdf({ paperId: url.searchParams.get('paperId'), documentRevision: url.searchParams.get('documentRevision') }, integrationApp.localActor());
        let start = 0, end = bytes.length - 1, code = 200;
        const headers = { 'Content-Type': 'application/pdf', 'Accept-Ranges': 'bytes' };
        if (req.headers.range) {
          const match = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range);
          if (!match || (start = Number(match[1])) >= bytes.length || (end = match[2] ? Number(match[2]) : end) < start || end >= bytes.length) return send(res, 416, '', { 'Content-Range': `bytes */${bytes.length}` });
          code = 206; headers['Content-Range'] = `bytes ${start}-${end}/${bytes.length}`;
        }
        headers['Content-Length'] = end - start + 1;
        return send(res, code, req.method === 'HEAD' ? '' : bytes.subarray(start, end + 1), headers);
      } catch (error) { return sendJson(res, 409, { error: { code: error.code || 'DOCUMENT_CHANGED', message: 'PDF 已更新，请刷新书架后重新打开。' } }); }
    }
    const hasPath = url.searchParams.has('path');
    const rel = normalizeRel(hasPath ? url.searchParams.get('path') : url.searchParams.get('name'));
    const abs = await resolvePdfPath(rel, !hasPath);
    if (!abs) return send(res, 400, '非法文件名');
    return servePdf(req, res, abs);
  }

  // ---- 联网搜索
  if (pathname === '/api/web-search') {
    const q = url.searchParams.get('q') || '';
    const n = Math.min(10, Math.max(1, Number(url.searchParams.get('n')) || 6));
    if (!q.trim()) return sendJson(res, 400, { error: { message: '缺少 q' } });
    try {
      return sendJson(res, 200, await webSearch(q, n));
    } catch (e) {
      sec.diag(`/api/web-search 失败: ${e && e.message}`);
      return sendJson(res, 200, { query: q, provider: '', results: [], error: '搜索失败（网络或限流），稍后再试' });
    }
  }

  // ---- 导入 PDF：把拖进来的文件存进 papers/，下次打开还在
  if (pathname === '/api/upload') {
    if (req.method !== 'POST') return send(res, 405, 'Method Not Allowed');
    return handleUpload(req, res, url);
  }
  if (pathname === '/api/upload-status') {
    if (req.method !== 'GET') return send(res, 405, 'Method Not Allowed');
    return sendJson(res, 200, { status: conversionStatus(url.searchParams.get('taskId')) });
  }

  if (pathname === '/api/import-pdf') return handleImportPdf(res, url);

  // ---- 设置
  if (pathname === '/api/config') {
    if (req.method === 'GET') {
      const cfg = { ...DEFAULT_CONFIG, ...(await readDataFile('config.json', {})) };
      // 密钥不回传给前端，前端只需要知道「有没有配」
      return sendJson(res, 200, modelProfiles.publicConfig(cfg));
    }
    if (req.method === 'POST') {
      // 审计 §P1：1MB 上限；超限直接 413，绝不写盘
      const raw = await readJsonBodyOrReq(req, res, sec.BODY_LIMITS.config);
      if (raw === null) return undefined;
      // 审计 §P1：严格字段白名单 + 范围限制，未知字段忽略
      const { patch, ignored, capped } = sec.sanitizeConfigPatch(raw);
      const unknown = ignored.filter(k => !modelProfiles.controlFields.includes(k));
      if (unknown.length) sec.diag(`/api/config 忽略字段: ${unknown.join(', ')}`);
      /**
       * 超长字段返回 400，绝不截断保存（审计 §验收：「超限返回 413/400，
       * 不截断后静默保存」）。从前一个 5000 字的 model 会被悄悄存成 256 字、
       * 接口还回 200 —— 用户以为保存成功了，设置其实已经被改坏。
       */
      if (capped.length) {
        const detail = capped.map((c) => `${c.field}（上限 ${c.limit} 字符）`).join('、');
        return sendJson(res, 400, { error: { message: `字段超长：${detail}。请缩短后重试（未保存任何改动）` } });
      }
      return modelProfiles.withSaveLock(async () => {
        let cur;
        try {
          cur = JSON.parse(await fsp.readFile(path.join(DATA_DIR, 'config.json'), 'utf8'));
        } catch (e) {
          if (e && e.code === 'ENOENT') cur = {};
          else {
            sec.diag(`读取 config.json 失败: ${e && e.message}`);
            return sendJson(res, 500, { error: { message: '配置文件损坏，已拒绝覆盖，请先修复 config.json' } });
          }
        }
        const next = { ...DEFAULT_CONFIG, ...cur, ...patch };
        if (!patch.apiKey) next.apiKey = cur.apiKey || '';
        try { modelProfiles.saveProfiles({ ...DEFAULT_CONFIG, ...cur }, next, raw, patch); }
        catch (e) { return sendJson(res, 400, { error: { message: e.message } }); }
        await writeDataFile('config.json', next);
        return sendJson(res, 200, { ok: true, hasApiKey: !!next.apiKey, config: modelProfiles.publicConfig(next) });
      });
    }
    return send(res, 405, 'Method Not Allowed');
  }

  if (pathname === '/api/profile') {
    if (req.method === 'GET') {
      const saved = await readDataFile('learning-profile.json', null);
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) return sendJson(res, 200, saved);
      return sendJson(res, 200, { version: 1, revision: 0, updatedAt: '', selfReport: '', selfReportAt: '', items: [] });
    }
    if (req.method === 'POST') {
      const raw = await readJsonBodyOrReq(req, res, sec.BODY_LIMITS.profile);
      if (raw === null) return undefined;
      const checked = sec.checkProfile(raw);
      if (checked.error) return sendJson(res, 400, { error: { message: checked.error } });
      profileWriteChain = profileWriteChain.catch(() => {}).then(async () => {
        try {
          const expected = req.headers['if-match'];
          if (expected !== undefined) {
            const current = await readDataFile('learning-profile.json', {});
            const revision = current?.revision || 0;
            if (!/^\d+$/.test(expected) || Number(expected) !== revision || checked.value.revision !== revision + 1) {
              return sendJson(res, 409, { error: { message: '学习记忆已更新，请重新读取' } });
            }
          }
          await writeDataFile('learning-profile.json', checked.value);
          return sendJson(res, 200, { ok: true, revision: checked.value.revision });
        } catch (e) {
          sec.diag(`保存学习档案失败: ${e && e.message}`);
          return sendJson(res, 500, { error: { message: '保存学习档案失败，请重试' } });
        }
      });
      return profileWriteChain;
    }
    return send(res, 405, 'Method Not Allowed');
  }

  // ---- 界面偏好（主题、颜色、字号、会话归属……）：前端 localStorage 的持久镜像。
  // 端口换了 = origin 换了 = localStorage 清空；这里的副本让偏好跨重启保留。与 Rust 版 api::prefs 一致。
  if (pathname === '/api/prefs') {
    if (req.method === 'GET') {
      const merged = sec.mergePrefs(await readDataFile('preferences.json', {}), { prefs: {} });
      return sendJson(res, 200, merged.value || { version: 1, prefs: {} });
    }
    if (req.method === 'POST') {
      const patch = await readJsonBodyOrReq(req, res, sec.BODY_LIMITS.prefs);
      if (patch === null) return undefined;
      prefsWriteChain = prefsWriteChain.catch(() => {}).then(async () => {
        const merged = sec.mergePrefs(await readDataFile('preferences.json', {}), patch);
        if (merged.error) return sendJson(res, 400, { error: { message: merged.error } });
        try {
          await writeDataFile('preferences.json', merged.value);
          return sendJson(res, 200, { ok: true });
        } catch (e) {
          sec.diag(`保存界面偏好失败: ${e && e.message}`);
          return sendJson(res, 500, { error: { message: '保存界面偏好失败，请重试' } });
        }
      });
      return prefsWriteChain;
    }
    return send(res, 405, 'Method Not Allowed');
  }

  if (pathname === '/api/organizer-history') {
    if (req.method === 'GET') return sendJson(res, 200, await readOrganizerHistory());
    if (req.method !== 'POST') return send(res, 405, 'Method Not Allowed');
    const payload = await readJsonBodyOrReq(req, res, 8 * 1024 * 1024);
    if (payload === null) return;
    try { validateOrganizerHistory(payload); }
    catch { return sendJson(res, 400, { error: { message: '整理记录无效或过大，原记录已保留' } }); }
    const pending = organizerHistoryChain.catch(() => {}).then(async () => {
      const current = await readOrganizerHistory();
      if (current.revision !== payload.revision) return sendJson(res, 409, { error: { message: '整理记录已在其他窗口更新，请刷新后重试' } });
      const next = { revision: current.revision + 1, records: payload.records };
      await writeDataFile('organizer-history.json', next);
      return sendJson(res, 200, { ok: true, revision: next.revision });
    });
    organizerHistoryChain = pending;
    return pending;
  }

  // ---- 阅读进度 / 上次打开的文件
  if (pathname === '/api/state') {
    if (req.method === 'GET') {
      const value = await queueProgress(async () => mapIntegrationProgress(await readDataFile('state.json', {}), await currentProgressAliases()));
      return sendJson(res, 200, value);
    }
    if (req.method === 'POST') {
      // 审计 §P1：state < 1MB；超限 413，旧的 state.json 原样保留
      const patch = await readJsonBodyOrReq(req, res, sec.BODY_LIMITS.state);
      if (patch === null) return undefined;
      await queueProgress(async () => {
        const cur = await readDataFile('state.json', {});
        const incoming = { ...patch };
        delete incoming[PROGRESS_TOMBSTONES];
        const next = { ...cur, ...incoming };
        const deleted = cur[PROGRESS_TOMBSTONES] || {};
        if (incoming.docs && typeof incoming.docs === 'object') {
          next.docs = { ...incoming.docs };
          const aliases = await currentProgressAliases();
          for (const [legacy, paperId] of Object.entries(aliases)) {
            if (!paperId || !Object.hasOwn(deleted, paperId)) continue;
            if (Object.hasOwn(cur.docs || {}, legacy)) next.docs[legacy] = cur.docs[legacy];
            else delete next.docs[legacy];
          }
          for (const [paperId, floor] of Object.entries(deleted)) {
            if (progressTime(next.docs[paperId]) <= floor) delete next.docs[paperId];
          }
        }
        await writeDataFile('state.json', next);
      });
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'DELETE') {
      const doc = url.searchParams.get('doc') || '';
      if (!doc) return sendJson(res, 400, { error: { message: '缺少 doc' } });
      const existed = await queueProgress(async () => {
        const cur = await readDataFile('state.json', {});
        const aliases = await currentProgressAliases();
        const paperId = isStablePaperId(doc) ? doc : aliases[doc];
        const key = paperId || doc;
        const before = mapIntegrationProgress(cur, aliases);
        const docs = { ...cur.docs };
        delete docs[key];
        const next = { ...cur, docs };
        if (paperId) {
          const deleted = { ...cur[PROGRESS_TOMBSTONES] };
          deleted[paperId] = Math.max(Date.now(), progressTime(before.docs?.[paperId]), deleted[paperId] || 0);
          next[PROGRESS_TOMBSTONES] = deleted;
        }
        if (before.lastDoc === key) Object.assign(next, { lastDoc: null, lastUrl: null, lastName: null });
        await writeDataFile('state.json', next);
        return Object.hasOwn(before.docs || {}, key);
      });
      return sendJson(res, 200, { ok: true, removed: existed });
    }
    return send(res, 405, 'Method Not Allowed');
  }

  // ---- 高亮 / 笔记（按文档存）
  if (pathname === '/api/notes') {
    const doc = url.searchParams.get('doc') || 'default';
    const action = { GET: 'read', POST: 'write', DELETE: 'delete' }[req.method];
    if (!action) return send(res, 405, 'Method Not Allowed');
    const params = { legacyDocId: docIdOf(doc), action };
    if (isStablePaperId(doc)) params.paperId = doc;
    if (action === 'write') {
      const payload = await readJsonBodyOrReq(req, res, sec.BODY_LIMITS.notes);
      if (payload === null) return undefined;
      params.items = Array.isArray(payload.items) ? payload.items : [];
      const bad = sec.checkNotes(params.items);
      if (bad) return sendJson(res, 413, { error: { message: bad } });
    }
    try {
      return sendJson(res, 200, await integrationApp.library.legacyNotes(params, integrationApp.localActor()));
    } catch (error) {
      const code = error.code || 'NOTES_UNAVAILABLE';
      const message = code === 'ENTITY_WRITE_REQUIRED' ? '笔记已启用版本保护，请刷新后使用逐条保存。'
        : code === 'AMBIGUOUS_LEGACY_ID' ? '同名资料需要先核对归属。' : '笔记资料库暂不可用，请重试。';
      return sendJson(res, code === 'INVALID_ARGUMENT' ? 400 : /IO_ERROR|UNAVAILABLE/.test(code) ? 500 : 409, { error: { code, message } });
    }
  }

  if (pathname === '/api/session') {
    const doc = url.searchParams.get('doc') || 'default';
    const sid = (url.searchParams.get('sid') || '').replace(/[^\w-]/g, '').slice(0, 40);
    const file = await resolveSessionFileName(doc, sid);
    if (req.method === 'GET') {
      if (await sessionWasDeleted(file, sid)) return sendJson(res, 200, { entries: [], history: [], ops: [], deleted: true, code: 'SESSION_DELETED' });
      return sendJson(res, 200, applySessionDeletions(await readDataFile(file, { entries: [], history: [], ops: [] })));
    }
    if (req.method === 'POST') {
      // 审计 §P1：条目数 + 总字符数 + 附件元数据大小
      const payload = await readJsonBodyOrReq(req, res, sec.BODY_LIMITS.session);
      if (payload === null) return undefined;
      const bad = sec.checkSession(payload);
      if (bad) return sendJson(res, 413, { error: { message: bad } });
      // 多窗口：merge=1 时和磁盘旧内容按条目 id 合并，两个窗口同时保存不会互相覆盖。
      const merge = url.searchParams.get('merge') === '1';
      // 同一会话文件的 read-modify-write 串行化：否则并发 POST 各读旧内容，后写者抹掉先写者。
      const job = queueSessionWrites([file, ...chatLockKeys(sid)], async () => {
        const file = await resolveSessionFileName(doc, sid);
        if (await sessionWasDeleted(file, sid)) return SESSION_DELETED;
        const old = await readDataFile(file, null);
        const merged = merge ? mergeSessionPayload(old, payload) : replaceSessionPayload(payload, old);
        const stem = file.slice('session-'.length, -5);
        const storageDoc = old ? sessionStorageOwner(stem, sid, old) : docIdOf(doc);
        if (old && isChatSid(sid) && !docKeyCandidates(doc).includes(storageDoc)) {
          merged.folderPath = old.folderPath;
        }
        const record = prepareSessionRecord(merged, old, Date.now());
        record.storageSid = sid;
        record.storageDoc = storageDoc;
        const target = await writableSessionFile(file, sid);
        await writeDataFile(target, record);
        if (!isChatSid(sid) || target === sharedSessionName(sid)) await pruneAttachments(doc, sid, record);
        return record;
      });
      let stored;
      try {
        stored = await job;
      } catch (e) {
        sec.diag(`保存阅读会话失败: ${e && e.message}`);
        return sendJson(res, 500, { error: { message: '保存阅读会话失败，请重试' } });
      }
      // 图片单独存：会话写成功之后按「还引用着的 id」清理本会话的附件目录
      // （清空会话 = 没有引用 → 图全删；发送失败留下的孤儿图也在这里被清掉）
      if (stored === SESSION_DELETED) return sendJson(res, 409, deletedSessionResponse());
      return sendJson(res, 200, { ok: true, updatedAt: stored.updatedAt, contentRev: stored.contentRev });
    }
    if (req.method === 'PATCH') {
      // P0 会话系统：只允许改 meta 白名单字段（标题/置顶/归档/最后打开时间），不许借此改内容
      const patch = await readJsonBodyOrReq(req, res, sec.BODY_LIMITS.sessionPatch);
      if (patch === null) return undefined;
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        return sendJson(res, 400, { error: { message: '会话 meta 必须是对象' } });
      }
      const hasMemories = Object.prototype.hasOwnProperty.call(patch, 'memories');
      if (hasMemories && (!Array.isArray(patch.memories) || patch.memories.length > 200)) {
        return sendJson(res, 400, { error: { message: '会话记忆列表不合法' } });
      }
      let memoryOp = null;
      if (Object.prototype.hasOwnProperty.call(patch, 'memoryOp')) {
        const candidate = patch.memoryOp;
        const action = String(candidate?.action || '');
        if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)
          || !['add', 'edit', 'remove', 'clear'].includes(action)) {
          return sendJson(res, 400, { error: { message: '会话记忆操作不合法' } });
        }
        if (action === 'add' || action === 'edit') {
          const raw = candidate.memory;
          const id = String(raw?.id || '');
          const content = typeof raw?.content === 'string' ? raw.content.trim().slice(0, 2000) : '';
          if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !/^[\w-]{1,80}$/.test(id) || !content) {
            return sendJson(res, 400, { error: { message: '会话记忆内容不合法' } });
          }
          memoryOp = { action, memory: {
            id,
            content,
            category: String(raw.category || 'note').trim().slice(0, 50) || 'note',
            createdAt: sessionTs(raw.createdAt),
            updatedAt: sessionTs(raw.updatedAt),
          } };
        } else if (action === 'remove') {
          const id = String(candidate.memory?.id || '');
          if (!/^[\w-]{1,80}$/.test(id)) return sendJson(res, 400, { error: { message: '会话记忆编号不合法' } });
          memoryOp = { action, id };
        } else {
          memoryOp = { action };
        }
      }
      let next;
      try { next = await queueSessionWrites([file, ...chatLockKeys(sid)], async () => {
      const file = await resolveSessionFileName(doc, sid);
      if (await sessionWasDeleted(file, sid)) return SESSION_DELETED;
      const cur = await readDataFile(file, null);
      const now = Date.now();
      const canCreate = memoryOp?.action === 'add' || (hasMemories && patch.memories.length > 0);
      if ((!cur || typeof cur !== 'object' || Array.isArray(cur)) && !canCreate) return null;
      const previous = cur && typeof cur === 'object' && !Array.isArray(cur) ? cur : null;
      const next = previous ? { ...previous } : { entries: [], history: [], ops: [], createdAt: now, updatedAt: now };
      next.storageSid = sid;
      next.storageDoc = previous
        ? sessionStorageOwner(file.slice('session-'.length, -5), sid, previous)
        : docIdOf(doc);
      if (Object.prototype.hasOwnProperty.call(patch, 'title')) {
        const t = collapsWs(patch.title).slice(0, SESSION_TITLE_MAX);
        // 带 titleSource='ai' 的是自动标题；普通改名保持 user（手动最优先）
        if (t) { next.title = t; next.titleSource = patch.titleSource === 'ai' ? 'ai' : 'user'; }
        else { delete next.title; next.titleSource = 'auto'; }
      }
      if (Object.prototype.hasOwnProperty.call(patch, 'titleSource') && patch.titleSource !== 'ai') {
        next.titleSource = patch.titleSource === 'user' ? 'user' : 'auto';
        if (!next.title && next.titleSource === 'user') next.titleSource = 'auto';
      }
      if (Object.prototype.hasOwnProperty.call(patch, 'pinned')) {
        next.pinned = patch.pinned === true;
        next.pinnedAt = next.pinned ? (sessionTs(previous?.pinnedAt) || now) : 0;
      }
      if (Object.prototype.hasOwnProperty.call(patch, 'archived')) {
        next.archived = patch.archived === true;
        next.archivedAt = next.archived ? (sessionTs(previous?.archivedAt) || now) : 0;
      }
      if (Object.prototype.hasOwnProperty.call(patch, 'lastOpenedAt')) {
        const t = sessionTs(patch.lastOpenedAt);
        if (t) next.lastOpenedAt = t;
      }
      if (hasMemories) {
        const oldById = new Map((Array.isArray(previous?.memories) ? previous.memories : []).map(memory => [String(memory?.id || ''), memory]));
        const memories = patch.memories.filter(memory => memory && typeof memory === 'object' && !Array.isArray(memory))
          .map(memory => {
            const id = String(memory.id || '');
            const content = typeof memory.content === 'string' ? memory.content.trim().slice(0, 2000) : '';
            if (!/^[\w-]{1,80}$/.test(id) || !content) return null;
            const oldMemory = oldById.get(id);
            return {
              id,
              content,
              category: String(memory.category || 'note').trim().slice(0, 50) || 'note',
              createdAt: sessionTs(memory.createdAt) || sessionTs(oldMemory?.createdAt) || now,
              updatedAt: sessionTs(memory.updatedAt) || now,
            };
          }).filter(Boolean);
        if (memories.length !== patch.memories.length) return null;
        next.memories = memories.length ? memories : undefined;
      }
      if (memoryOp) {
        const memories = Array.isArray(next.memories) ? [...next.memories] : [];
        if (memoryOp.action === 'clear') next.memories = undefined;
        else if (memoryOp.action === 'remove') {
          next.memories = memories.filter(memory => String(memory?.id || '') !== memoryOp.id);
          if (!next.memories.length) next.memories = undefined;
        } else {
          const index = memories.findIndex(memory => String(memory?.id || '') === memoryOp.memory.id);
          if (memoryOp.action === 'edit' && index < 0) return null;
          const oldMemory = index >= 0 ? memories[index] : null;
          const saved = {
            ...memoryOp.memory,
            createdAt: memoryOp.memory.createdAt || sessionTs(oldMemory?.createdAt) || now,
            updatedAt: now,
          };
          if (index >= 0) memories[index] = saved;
          else memories.push(saved);
          memories.sort((a, b) => b.createdAt - a.createdAt);
          next.memories = memories;
        }
        next.updatedAt = now;
        next.contentRev = (Number(previous?.contentRev) || 0) + 1;
      }
      next.v = 4;
      if (!sessionTs(next.createdAt)) next.createdAt = sessionTs(previous?.updatedAt) || now;
      await writeDataFile(await writableSessionFile(file, sid), next);
      return next;
      }); }
      catch (e) {
        sec.diag(`更新会话失败: ${e && e.message}`);
        return sendJson(res, 500, { error: { message: '更新会话失败，请重试' } });
      }
      if (next === SESSION_DELETED) return sendJson(res, 409, deletedSessionResponse());
      if (!next) return sendJson(res, 404, { error: { message: '会话不存在或已被删除' } });
      return sendJson(res, 200, {
        ok: true,
        session: {
          sid,
          title: sessionTitleOf(next),
          titleSource: next.titleSource === 'user' ? 'user' : (next.titleSource === 'ai' && next.title ? 'ai' : 'auto'),
          pinned: next.pinned === true,
          pinnedAt: sessionTs(next.pinnedAt),
          archived: next.archived === true,
          archivedAt: sessionTs(next.archivedAt),
          lastOpenedAt: sessionTs(next.lastOpenedAt),
        },
      });
    }
    if (req.method === 'DELETE') {
      try {
        if (isChatSid(sid) && sid === url.searchParams.get('sid')) {
          const owners = await deleteChatCopies(file, sid);
          return sendJson(res, 200, { ok: true, owners });
        }
        await queueSessionWrites([file, ...chatLockKeys(sid)], async () => {
          const file = await resolveSessionFileName(doc, sid);
          const marker = deletedSessionFile(file);
          if (!await existingPath(path.join(DATA_DIR, marker))) await writeDataFile(marker, { v: 1, deletedAt: Date.now(), scope: 'file' });
          await fsp.rm(path.join(DATA_DIR, file), { force: true });
          await removeAttachmentDir(doc, sid);
        });
      } catch (e) {
        sec.diag(`删除阅读会话失败: ${e && e.message}`);
        return sendJson(res, 500, { error: { message: '删除阅读会话失败，请重试' } });
      }
      // 会话没了，它单独存的截图附件也一起删（否则会变成永远没人引用的垃圾文件）
      return sendJson(res, 200, { ok: true });
    }
    return send(res, 405, 'Method Not Allowed');
  }

  if (pathname === '/api/sessions/move') {
    if (req.method !== 'POST') return send(res, 405, 'Method Not Allowed');
    const body = await readJsonBodyOrReq(req, res, sec.BODY_LIMITS.sessionPatch);
    if (body === null) return undefined;
    try { return sendJson(res, 200, await moveSession(body)); }
    catch (error) {
      sec.diag(`转换会话失败: ${error && error.message}`);
      const code = error.status ? error.code : 'SESSION_MOVE_FAILED';
      return sendJson(res, error.status || 500, { code, error: { code,
        message: error.status ? error.message : '转换会话失败，原会话已保留，请重试' } });
    }
  }

  /**
   * P0 会话系统：文件夹改名/移动后把该文件夹的会话复制到新键。
   * 复制而不是移动：旧文件保留作为回退备份（本机 disk 成本可忽略）。
   * 截图附件目录也复制一份到新键，否则老会话里的截图会 404。
   */
  if (pathname === '/api/sessions/move-folder') {
    if (req.method !== 'POST') return send(res, 405, 'Method Not Allowed');
    const body = await readJsonBodyOrReq(req, res, sec.BODY_LIMITS.sessionPatch);
    if (body === null) return undefined;
    const fromKey = String(body.fromKey || '').trim();
    const toKey = String(body.toKey || '').trim();
    const toPath = typeof body.toPath === 'string' ? body.toPath.slice(0, 400) : '';
    if (!/^[A-Za-z0-9._-]{1,120}$/.test(fromKey) || !/^[A-Za-z0-9._-]{1,120}$/.test(toKey) || fromKey === toKey) {
      return sendJson(res, 400, { error: { message: '迁移参数不合法' } });
    }
    const fromDocKey = docIdOf(fromKey);
    const toDocKey = docIdOf(toKey);
    let names = [];
    try { names = await fsp.readdir(DATA_DIR); } catch { names = []; }
    let migrated = 0;
    try {
      for (const name of names) {
        const m = /^session-(.+)\.json$/.exec(name);
        if (!m) continue;
        const stem = m[1], snapshot = await readDataFile(name, null);
        if (!snapshot) continue;
        const sid = storedSessionSid(stem, snapshot);
        if (sid === '__translate' || sessionStorageOwner(stem, sid, snapshot) !== fromDocKey) continue;
        const scopedTarget = sessionName(toDocKey, sid);
        await queueSessionWrites([name, scopedTarget, ...chatLockKeys(sid)], async () => {
          const source = await resolveSessionFileName(fromDocKey, sid);
          if (source !== name || await sessionWasDeleted(source, sid)) return;
          const data = await readDataFile(source, null);
          if (!data || typeof data !== 'object' || Array.isArray(data)) return;
          const target = isChatSid(sid) ? await writableSessionFile(source, sid) : scopedTarget;
          if (await sessionWasDeleted(target, sid)) return;
          await writeDataFile(target, { ...data, v: 4, storageSid: sid, storageDoc: toDocKey, folderPath: toPath });
          migrated += 1;
        });
      }
    } catch (e) {
      sec.diag(`迁移会话失败: ${e && e.message}`);
      return sendJson(res, 500, { error: { message: '迁移会话失败，请重试' } });
    }
    let attachments = 0;
    const attRoot = path.join(DATA_DIR, 'attachments');
    let attNames = [];
    try { attNames = await fsp.readdir(attRoot); } catch { attNames = []; }
    for (const dirName of attNames) {
      let tail = '';
      if (dirName === fromDocKey) tail = '';
      else if (dirName.startsWith(`${fromDocKey}-`)) tail = dirName.slice(fromDocKey.length);
      else continue;
      const fromDir = path.join(attRoot, dirName);
      const toDir = path.join(attRoot, `${toDocKey}${tail}`);
      if (fromDir === toDir) continue;
      const sid = tail ? tail.slice(1) : '';
      try { await queueSessionWrites(chatLockKeys(sid), async () => {
        if (await sessionWasDeleted(sessionName(fromDocKey, sid), sid) || await sessionWasDeleted(sessionName(toDocKey, sid), sid)) return;
        await fsp.cp(fromDir, toDir, { recursive: true, force: true }); attachments += 1;
      }); }
      catch (e) { sec.diag(`迁移截图附件失败: ${e && e.message}`); }
    }
    return sendJson(res, 200, { ok: true, migrated, attachments });
  }

  if (pathname === '/api/attachment') return handleAttachment(req, res, url);

  if (pathname === '/api/sessions') {
    const doc = url.searchParams.get('doc');
    const keys = doc ? docKeyCandidates(doc) : [];
    const folderPath = (url.searchParams.get('folderPath') || '').slice(0, 400);
    const scope = url.searchParams.get('scope') === 'all' ? 'all' : 'folder';
    const archivedParam = url.searchParams.get('archived');
    const archivedFilter = archivedParam === '1' || archivedParam === '0' ? archivedParam : 'all';
    const q = collapsWs(url.searchParams.get('q') || '').toLowerCase().slice(0, 200);
    const limit = Math.max(1, Math.min(500, Number(url.searchParams.get('limit')) || 200));
    let names = [];
    try { names = await fsp.readdir(DATA_DIR); } catch { names = []; }
    const out = [];
    const records = new Map();
    const shared = new Set();
    for (const fileName of names) {
      const match = /^session-(.+)\.json$/.exec(fileName);
      if (!match || match[1].endsWith('-__translate') || match[1] === '__translate') continue;
      const data = await readDataFile(fileName, null);
      if (!data || typeof data !== 'object' || Array.isArray(data)) continue;
      const stem = match[1], sid = storedSessionSid(stem, data);
      if (sid === '__translate' || await sessionWasDeleted(fileName, sid)) continue;
      if (sid && stem === sid) shared.add(sid);
      records.set(fileName, { stem, sid, data });
    }
    for (const [fileName, { stem, sid, data }] of records) {
      if (shared.has(sid) && stem !== sid) continue;
      const fileKey = sessionStorageOwner(stem, sid, data);
      const dataFolder = (typeof data.folderPath === 'string' && data.folderPath) || (doc && keys.includes(fileKey) ? folderPath : '');
      if (scope === 'folder' && (doc ? !keys.includes(fileKey) : dataFolder !== folderPath)) continue;
      let stat = null;
      try { stat = await fsp.stat(path.join(DATA_DIR, fileName)); } catch { stat = null; }
      const mtime = stat ? Math.round(stat.mtimeMs) : 0;
      const createdFallback = stat && stat.birthtimeMs ? Math.round(stat.birthtimeMs) : 0;
      const updatedAt = sessionTs(data.updatedAt) || mtime;
      out.push({
        sid,
        fileKey,
        folderPath: dataFolder,
        title: sessionTitleOf(data),
        titleSource: data.titleSource === 'user' ? 'user' : (data.titleSource === 'ai' && collapsWs(data.title) ? 'ai' : 'auto'),
        preview: collapsWs(sessionLastEntryText(data)).slice(0, 80),
        count: sessionEntries(data).length,
        createdAt: sessionTs(data.createdAt) || createdFallback || updatedAt,
        updatedAt,
        lastOpenedAt: sessionTs(data.lastOpenedAt) || updatedAt,
        pinned: data.pinned === true,
        pinnedAt: sessionTs(data.pinnedAt),
        archived: data.archived === true,
        archivedAt: sessionTs(data.archivedAt),
        docIds: Array.isArray(data.docIds) ? data.docIds.slice(0, 12) : [],
        docTitles: Array.isArray(data.docTitles) ? data.docTitles.slice(0, 12) : [],
        contentRev: Number(data.contentRev) || 0,
      });
    }
    let items = out;
    if (archivedFilter === '0') items = items.filter((s) => !s.archived);
    else if (archivedFilter === '1') items = items.filter((s) => s.archived);
    if (q) items = items.filter((s) => `${s.title}\n${s.preview}\n${s.folderPath}`.toLowerCase().includes(q));
    items.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (a.pinned && b.pinned) return (b.pinnedAt || 0) - (a.pinnedAt || 0);
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
    const total = items.length;
    items = items.slice(0, limit);
    return sendJson(res, 200, { sessions: items, scope, total });
  }

  if (pathname === '/api/health') return sendJson(res, 200, { ok: true, port: PORT });

  // ---- 参考文献检索：给一条文献条目找它的 PDF / 链接
  if (pathname === '/api/ref-search') {
    const q = (url.searchParams.get('q') || '').trim();
    if (!q) return sendJson(res, 400, { error: { message: '缺少 q' } });
    try {
      const out = await searchReference(q, { reading: url.searchParams.get('scope') === 'reading' });
      return sendJson(res, 200, out);
    } catch (e) {
      sec.diag(`/api/ref-search 失败: ${e && e.message}`);
      return sendJson(res, 200, { results: [], error: '文献检索失败（网络或限流），稍后再试' });
    }
  }

  // ---- 静态文件
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method Not Allowed');
  let rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const abs = safeJoin(PUBLIC_DIR, rel);
  if (!abs) return send(res, 400, 'Bad path');
  const dirIndex = (rel === '' || rel.endsWith('/'))
    ? path.join(rel, 'index.html')
    : (fs.existsSync(abs) && fs.statSync(abs).isDirectory() ? path.join(rel, 'index.html') : '');
  if (dirIndex) {
    const idxAbs = safeJoin(PUBLIC_DIR, dirIndex);
    if (idxAbs && fs.existsSync(idxAbs) && fs.statSync(idxAbs).isFile()) {
      return serveHtml(req, res, idxAbs);
    }
  }
  return fsp
    .stat(abs)
    .then((st) => {
      if (st.isDirectory()) throw new Error('dir');
      // 应用自己的页面：注入 token（审计 §P0 第 2 条：只注入本应用页面）
      if (path.extname(abs).toLowerCase() === '.html') {
        return serveHtml(req, res, abs);
      }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream',
        'Content-Length': st.size,
        'Cache-Control': 'no-cache',
      });
      if (req.method === 'HEAD') return res.end();
      streamFile(res, abs);
    })
    .catch(() => {
      // 前端是单页应用：未知路径回落到 index.html
      const index = path.join(PUBLIC_DIR, 'index.html');
      if (fs.existsSync(index) && !path.extname(rel)) {
        return serveHtml(req, res, index);
      }
      send(res, 404, 'Not Found');
    });
}

/* --------------------------------------------------------- 页面 token 注入 */

const TOKEN_SNIPPET = `<!-- prt-auth: 本地 API 令牌（勿外传，刷新即失效） -->
<meta name="prt-token" content="@@PRT_TOKEN@@" />
<meta name="prt-verre" content="1" />
<script>
(function () {
  var T = "@@PRT_TOKEN@@";
  var H = "x-prt-token";
  try { Object.defineProperty(window, "__PRT_TOKEN__", { value: T, enumerable: false, configurable: false, writable: false }); }
  catch (e) { window.__PRT_TOKEN__ = T; }
  function withToken(input, init) {
    var url = (typeof input === "string") ? input : (input && input.url) || "";
    if (url.indexOf("/api/") !== 0 && url.indexOf(location.origin + "/api/") !== 0) return init;
    var next = Object.assign({}, init || {});
    var h = new Headers((init && init.headers) || (typeof input !== "string" && input && input.headers) || {});
    if (!h.has(H)) h.set(H, T);
    next.headers = h;
    return next;
  }
  var native = window.fetch ? window.fetch.bind(window) : null;
  if (native) {
    window.fetch = function (input, init) { return native(input, withToken(input, init)); };
  }
  window.apiFetch = function (input, init) { return window.fetch(input, init); };
  document.addEventListener("DOMContentLoaded", function () {
    var m = document.querySelector('meta[name="prt-token"]');
    if (m && m.content !== T) m.content = T;
  });
})();
</script>
`;

/** 注入点：`<head>` 之后（越早越好，必须在任何 module 脚本之前） */
function injectToken(html) {
  const snippet = TOKEN_SNIPPET.replace(/@@PRT_TOKEN@@/g, sec.getToken());
  const m = /<head[^>]*>/i.exec(html);
  if (m) return html.slice(0, m.index + m[0].length) + '\n' + snippet + html.slice(m.index + m[0].length);
  return snippet + html;
}

/**
 * 已保存的界面偏好注入页面 `<head>` 最前面（早于 startup.js 与任何 module），
 * 换了端口 / origin 的首帧也能直接用上已保存的主题与字号。与 Rust 版 api::prefs_script 一致。
 */
function scriptSafeJson(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}
function injectPrefs(html) {
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'preferences.json'), 'utf8')); } catch { /* no saved prefs yet */ }
  const prefs = sec.mergePrefs(saved, { prefs: {} }).value?.prefs || {};
  const snippet = `<script>window.__PRT_PREFS__=${scriptSafeJson(prefs)};</script>`;
  const m = /<head[^>]*>/i.exec(html);
  if (m) return html.slice(0, m.index + m[0].length) + '\n' + snippet + html.slice(m.index + m[0].length);
  return snippet + html;
}

/** 返回注入了 token 的 HTML（Content-Length 按注入后的字节数算） */
function serveHtml(req, res, absPath) {
  let html;
  try {
    html = fs.readFileSync(absPath, 'utf8');
  } catch {
    return send(res, 404, 'Not Found');
  }
  const out = Buffer.from(injectPrefs(injectToken(html)), 'utf8');
  res.writeHead(200, {
    'Content-Type': MIME['.html'],
    'Content-Length': out.length,
    'Cache-Control': 'no-cache',
    // 子资源通道：/api/pdf 的 GET/HEAD 允许用它替代自定义头
    'Set-Cookie': sec.sessionCookieHeader(),
  });
  if (req.method === 'HEAD') return res.end();
  res.end(out);
}

/* ------------------------------------------------------------------- boot */

/** 启动后自动打开浏览器（设 NO_OPEN=1 可关闭） */
function openBrowser(url) {
  const { spawn } = require('child_process');
  try {
    if (process.platform === 'win32') {
      // 不用 `cmd /c start`：cmd 会把 URL 里的 & 当命令分隔符，
      // 搜索结果链接经常带查询串（?q=a&b=c），会被截断。
      // 优先 rundll32（完全不过 shell），失败再退回 explorer，最后才是 cmd。
      const tries = [
        ['rundll32.exe', ['url.dll,FileProtocolHandler', url]],
        ['explorer.exe', [url]],
        ['cmd', ['/c', 'start', '', `"${url.replace(/"/g, '')}"`]],
      ];
      for (const [exe, args] of tries) {
        try {
          spawn(exe, args, { detached: true, stdio: 'ignore' }).unref();
          return;
        } catch { /* 试下一个 */ }
      }
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch { /* 打不开就让用户自己点链接 */ }
}

async function main() {
  await ensureDirs();
  integrationApp = await createAppService({ dataDir: DATA_DIR, papersDir: PAPERS_DIR, publicDir: PUBLIC_DIR });
  integrationAliases = integrationApp.status.migrationEnabled ? integrationApp.status.aliasOwners || Object.create(null) : Object.create(null);
  await loadLegacyGlobalDeletes();
  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      // 审计 §P2：未处理的异常里可能带本机路径 / 上游 URL，细节只进本地诊断日志
      sec.diag(`未处理异常 ${req.method} ${req.url}: ${e && e.stack ? e.stack : e}`);
      if (!res.headersSent) sendJson(res, 500, { error: { message: '服务器内部错误，请重试' } });
      else res.end();
    });
  });
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    server.closeAllConnections();
    server.close();
    await integrationApp.close().catch(() => {});
    require('./integration/verre-host').close();
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  // 兜底：任何漏网的异常都不该让本地服务直接退出
  process.on('uncaughtException', (e) => sec.diag(`uncaughtException: ${e && e.stack ? e.stack : e}`));
  process.on('unhandledRejection', (e) => sec.diag(`unhandledRejection: ${e && e.stack ? e.stack : e}`));
  // 用 Node 默认超时即可：requestTimeout 只管「收完请求体」，不会掐断长时间的流式响应，
  // 设成 0 反而会让卡住的连接永远占着不放。
  server.listen(PORT, HOST, () => {
    const url = `http://${HOST}:${PORT}`;
    console.log('');
    console.log('  📖  prt 已启动');
    console.log(`      打开： ${url}`);
    console.log(`      论文目录： ${PAPERS_DIR}`);
    console.log(`      配置文件： ${path.join(DATA_DIR, 'config.json')}`);
    // 审计 §P0：明确告诉操作者当前认证状态（绝不打印 token 本身）
    console.log(`      API 令牌校验： ${sec.isEnforced() ? '已启用（所有 /api/* 需带 X-PRT-Token；/api/health 免认证）' : '已关闭（PRT_REQUIRE_TOKEN=0）'}`);
    /**
     * 机器可读的 token 行：给「自己 spawn 隔离服务」的测试套件用。
     * 只此一行，且 PRT_API_TOKEN（调用方已知）或 PRT_QUIET_TOKEN=1（交付版）时不打印。
     */
    const announce = sec.tokenAnnouncement();
    if (announce) console.log(announce);
    console.log('      按 Ctrl+C 停止');
    console.log('');
    if (process.env.NO_OPEN !== '1') openBrowser(url);
  });
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') {
      console.error('');
      console.error(`  [!] 端口 ${PORT} 已经被占用了。`);
      console.error('      很可能阅读器已经在跑 —— 直接打开 http://127.0.0.1:8787 看看。');
      console.error(`      想换端口的话：  set PORT=8899 && node server.js`);
      console.error('');
      process.exit(1);
    }
    throw e;
  });
}

/**
 * 只在**直接执行**时启动服务。
 *
 * 被 `require()` 时不启动 —— 否则 test/artifacts 下的单元脚本一 require 就会去
 * `listen(PORT)`，而默认 PORT 是 8787（用户真机安装版的端口）。实测踩过：
 * require 一下就会打印「端口 8787 已经被占用了」，等于平白去撞用户的线上实例。
 */
if (require.main === module) {
  main().catch(error => { console.error('prt 启动失败：' + (error.code || 'STARTUP_FAILED')); process.exitCode = 1; });
}

/**
 * 自检出口：给 test/artifacts 下的单元脚本用。
 */
module.exports.__test = { isPrivateHost, isPrivateIPv4, checkFetchUrl, MAX_REDIRECTS, mergeSessionPayload };

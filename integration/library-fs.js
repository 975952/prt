'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');

const MAX_PDF = 256 * 1024 * 1024;
const MAX_JSON = 32 * 1024 * 1024;
const TRASH = '.__prt_integration_trash';
const WINDOWS = process.platform === 'win32';

class LibraryError extends Error {
  constructor(code) { super(code); this.code = code; }
}
function fail(code) { throw new LibraryError(code); }
function hash(value) { return createHash('sha256').update(value).digest('hex'); }
function newId(prefix) { return prefix + randomBytes(16).toString('hex'); }
function pathKey(value) { return WINDOWS ? value.toLowerCase() : value; }
function id(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}(?![\s\S])/.test(value)) fail('INVALID_ARGUMENT');
  return value;
}
function pdfPath(value, internal = false) {
  if (typeof value !== 'string' || Buffer.byteLength(value) > 4096 || !/\.pdf(?![\s\S])/i.test(value)) fail('INVALID_ARGUMENT');
  const parts = value.split('/');
  if (parts.length > 64 || (!internal && parts[0].toLowerCase() === TRASH)) fail('UNSAFE_PATH');
  for (const part of parts) {
    if (!part || part === '.' || /[. ](?![\s\S])/.test(part) || /[<>:"\\|?*\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(part)
      || /^(?:CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³])(?:\.|$)/i.test(part)) fail('UNSAFE_PATH');
  }
  return value;
}
function legacyId(name) {
  let hash = 5381;
  for (let i = 0; i < name.length; i++) hash = ((hash * 33) ^ name.charCodeAt(i)) >>> 0;
  return name.replace(/\.[^.]+$/, '').replace(/[^\w\u4e00-\u9fa5-]+/g, '_').slice(0, 48) + '-' + hash.toString(16);
}
function sameFile(a, b) { return a.ino !== 0n && b.ino !== 0n && a.dev === b.dev && a.ino === b.ino; }
function fileId(stat) { return stat.dev.toString(16) + ':' + stat.ino.toString(16); }
function stamp(stat) { return [fileId(stat), stat.nlink, stat.size, stat.mtimeNs, stat.ctimeNs].join(':'); }
async function metadata(target) { return fs.lstat(target, { bigint: true }); }
async function optionalMetadata(target) {
  try { return await metadata(target); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
async function directory(target, allowAlias = false) {
  const chain = [];
  for (let next = target;;) {
    const stat = await metadata(next);
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.ino === 0n) fail('UNSAFE_PATH');
    chain.push([next, stat]);
    const parent = path.dirname(next);
    if (parent === next) break;
    next = parent;
  }
  const real = await fs.realpath(target);
  if ((!allowAlias && pathKey(real) !== pathKey(target)) || !sameFile(await metadata(real), chain[0][1])) fail('UNSAFE_PATH');
  return chain;
}
async function validateChain(chain) {
  for (const [target, expected] of chain) {
    const current = await metadata(target);
    if (!current.isDirectory() || current.isSymbolicLink() || !sameFile(current, expected)) fail('UNSAFE_PATH');
  }
}
async function rootPath(target) {
  if (typeof target !== 'string' || !path.isAbsolute(target)) fail('INVALID_ARGUMENT');
  const normalized = path.resolve(target);
  const real = await fs.realpath(normalized);
  await directory(normalized, true);
  await directory(real);
  return real;
}
async function ensureSubdirectory(parent, name) {
  const chain = await directory(parent);
  const target = path.join(parent, name);
  try { await fs.mkdir(target, { mode: 0o700 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  await directory(target);
  await validateChain(chain);
  return target;
}
function regular(stat, max, links = 1) {
  if (!stat.isFile() || stat.isSymbolicLink() || stat.ino === 0n || stat.nlink !== BigInt(links)) fail('UNSAFE_PATH');
  if (stat.size > BigInt(max)) fail('FILE_TOO_LARGE');
}

async function readVerified(target, max, { keep = true, pdf = false, cache } = {}) {
  const chain = await directory(path.dirname(target));
  const before = await metadata(target);
  regular(before, max);
  const saved = cache?.get(target);
  if (!keep && saved?.stamp === stamp(before)) {
    await validateChain(chain);
    return saved;
  }
  const handle = await fs.open(target, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const opened = await handle.stat({ bigint: true });
    if (stamp(before) !== stamp(opened)) fail('FILE_CHANGED');
    const hasher = createHash('sha256');
    const length = Number(opened.size);
    const buffer = Buffer.allocUnsafe(keep ? length : Math.min(length, 1024 * 1024));
    let offset = 0, headerChecked = !pdf;
    while (offset < length) {
      const { bytesRead } = await handle.read(buffer, keep ? offset : 0, Math.min(length - offset, 1024 * 1024), offset);
      if (!bytesRead) fail('FILE_CHANGED');
      const chunk = keep ? buffer.subarray(offset, offset + bytesRead) : buffer.subarray(0, bytesRead);
      if (!headerChecked) {
        if (!chunk.subarray(0, 1024).includes('%PDF-')) fail('INVALID_PDF');
        headerChecked = true;
      }
      hasher.update(chunk);
      offset += bytesRead;
    }
    if (!headerChecked) fail('INVALID_PDF');
    if (stamp(await handle.stat({ bigint: true })) !== stamp(opened) || stamp(await metadata(target)) !== stamp(opened)) fail('FILE_CHANGED');
    await validateChain(chain);
    const verified = { hash: hasher.digest('hex'), stamp: stamp(opened), fileId: fileId(opened) };
    if (cache) cache.set(target, verified);
    if (keep) verified.bytes = buffer;
    return verified;
  } finally { await handle.close(); }
}

async function readJson(target) {
  const verified = await readVerified(target, MAX_JSON);
  try {
    return { value: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(verified.bytes)), hash: verified.hash };
  } catch { fail('STORE_CORRUPT'); }
}
async function writeJson(target, value, check = () => {}) {
  const chain = await directory(path.dirname(target));
  const previous = await optionalMetadata(target);
  if (previous) regular(previous, MAX_JSON);
  const bytes = Buffer.from(JSON.stringify(value));
  if (bytes.length > MAX_JSON) fail('STORE_CAPACITY');
  const tmp = target + '.' + newId('') + '.tmp';
  let handle;
  try {
    handle = await fs.open(tmp, 'wx', 0o600);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = null;
    await validateChain(chain);
    const current = await optionalMetadata(target);
    if ((previous || current) && (!previous || !current || stamp(previous) !== stamp(current))) fail('FILE_CHANGED');
    check();
    await fs.rename(tmp, target);
  } catch (error) {
    if (handle) await handle.close().catch(() => {});
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}

async function claim(key) {
  const server = net.createServer(socket => socket.destroy());
  const endpoint = WINDOWS ? { path: '\\\\.\\pipe\\prt-library-v1-' + key }
    : { host: '127.0.0.1', port: 20000 + parseInt(key.slice(0, 8), 16) % 40000 };
  return new Promise((resolve, reject) => {
    server.once('error', () => reject(new LibraryError('LIBRARY_BUSY')));
    server.listen({ ...endpoint, exclusive: true }, () => {
      server.unref();
      resolve(server);
    });
  });
}
async function lockLibrary(dataDir, papersDir) {
  const roots = [await rootPath(dataDir), await rootPath(papersDir)];
  if (pathKey(roots[0]) === pathKey(roots[1])) fail('UNSAFE_PATH');
  const keys = [...new Set(roots.map(root => hash(pathKey(root))))].sort();
  const claims = [];
  const close = async () => Promise.all(claims.map(server => new Promise(resolve => server.close(resolve))));
  try {
    for (const key of keys) claims.push(await claim(key));
    return { close };
  } catch (error) { await close(); throw error; }
}

module.exports = { LibraryError, fail, hash, newId, id, pdfPath, pathKey, legacyId, sameFile, fileId, stamp, metadata,
  optionalMetadata, directory, validateChain, rootPath, ensureSubdirectory, regular, readVerified, readJson, writeJson,
  lockLibrary, MAX_PDF, MAX_JSON, TRASH };

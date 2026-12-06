// Node development server loads the same Rust library that is linked into prt.exe.
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { Module } = require('node:module');

const file = process.platform === 'win32' ? 'prt_verre_host.dll'
  : process.platform === 'darwin' ? 'libprt_verre_host.dylib' : 'libprt_verre_host.so';
const library = path.join(__dirname, '../desktop/target/release', file);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
let native;

exports.route = async (route, body, dataDir, port) => {
  const root = path.join(dataDir, 'verre');
  if (route === 'verre-panel') {
    if (!native) {
      const addon = new Module(library);
      process.dlopen(addon, library);
      if (typeof addon.exports.startReaderAssistant !== 'function') throw new Error('VERRE_BUILD_REQUIRED');
      native = addon.exports;
    }
    let preferred = 0;
    const portPath = path.join(root, 'port.json');
    try { preferred = JSON.parse(fs.readFileSync(portPath)); } catch { /* first launch */ }
    const url = native.startReaderAssistant(root, Number.isInteger(preferred) && preferred >= 1024 && preferred <= 65535 && preferred !== port ? preferred : 0);
    const assigned = Number(new URL(url).port);
    if (assigned !== preferred) fs.writeFileSync(portPath, JSON.stringify(assigned));
    return { url };
  }
  const sourceDir = path.join(root, 'sources');
  if (body.action === 'read' && uuid.test(body.id)) {
    try { return { source: JSON.parse(await fs.promises.readFile(path.join(sourceDir, body.id + '.json'), 'utf8')) }; }
    catch (error) { if (error.code === 'ENOENT') return { source: null }; throw error; }
  }
  const s = body.source;
  if (body.action !== 'save' || !s || !/^paper_[a-f0-9]{32}$/i.test(s.paperId)
      || typeof s.revision !== 'string' || !s.revision || s.revision.length > 160 || !Number.isSafeInteger(s.page) || s.page < 1
      || typeof s.text !== 'string' || !s.text.trim() || s.text.length > 24000) throw new Error('INVALID_ARGUMENT');
  const id = crypto.randomUUID();
  await fs.promises.mkdir(sourceDir, { recursive: true });
  await fs.promises.writeFile(path.join(sourceDir, id + '.json'), JSON.stringify(s), { flag: 'wx' });
  return { id };
};
exports.close = () => native?.stopReaderAssistant();

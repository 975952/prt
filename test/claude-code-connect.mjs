/**
 * Claude Code end-to-end connection check (no model is called).
 *
 * Starts an isolated copy of prt.exe on a sandbox library, creates a
 * Claude Code connection through the real pairing route, registers the
 * returned `claude mcp add …` command in a throwaway Claude config
 * (CLAUDE_CONFIG_DIR), then asks the real `claude mcp list` / `claude mcp get`
 * to health-check it. Finally it drives the same stdio MCP command directly:
 * tools/list contains the new app tools and tools/call reads a page.
 *
 * Usage: node test/claude-code-connect.mjs [path\to\prt.exe]
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const root = path.resolve(import.meta.dirname, '..');
const executable = path.resolve(process.argv[2] || path.join(root, 'desktop/target/release/prt.exe'));
const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), 'prt-claude-'));
const dirs = { data: path.join(sandbox, 'data'), papers: path.join(sandbox, 'papers'), settings: path.join(sandbox, 'settings'), claude: path.join(sandbox, 'claude') };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let app;

function pdf(text) {
  const stream = `BT /F1 18 Tf 72 720 Td (${text}) Tj ET`;
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    '<< /Length ' + Buffer.byteLength(stream) + ' >>\nstream\n' + stream + '\nendstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((value, i) => { offsets.push(Buffer.byteLength(out)); out += (i + 1) + ' 0 obj\n' + value + '\nendobj\n'; });
  const xref = Buffer.byteLength(out);
  return out + 'xref\n0 6\n0000000000 65535 f \n' + offsets.map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('')
    + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
}
const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
  server.on('error', reject);
});
/** Split the copyable command back into argv, honouring the double quotes it uses on Windows. */
function splitCommand(line) {
  const out = [];
  for (const match of line.matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)) out.push(match[1] !== undefined ? match[1].replace(/\\"/g, '"') : match[2]);
  return out;
}

try {
  await fs.access(executable);
  await Promise.all(Object.values(dirs).map(dir => fs.mkdir(dir)));
  await fs.writeFile(path.join(dirs.papers, 'claude-check.pdf'), pdf('Claude Code reads this prt page'));
  const port = await freePort();
  const base = 'http://127.0.0.1:' + port, token = 'c'.repeat(64);
  const env = { ...process.env, PRT_DATA_DIR: dirs.data, PRT_PAPERS_DIR: dirs.papers,
    PRT_INTEGRATION_SETTINGS_DIR: dirs.settings, PRT_API_TOKEN: token, PRT_REQUIRE_TOKEN: '1' };
  app = spawn(executable, ['--background', '--port', String(port)], { cwd: sandbox, windowsHide: true, env, stdio: 'ignore' });
  for (let i = 0; ; i++) {
    try { if ((await fetch(base + '/api/health', { signal: AbortSignal.timeout(1000) })).ok) break; } catch {}
    if (app.exitCode !== null || i > 150) throw new Error('prt did not start');
    await sleep(100);
  }
  const post = async (route, value) => {
    const response = await fetch(base + route, { method: 'POST', headers: { 'X-PRT-Token': token, 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
    const data = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data));
    return data;
  };
  const grant = await post('/api/integration/connections/pair', { paperIds: '*',
    capabilities: ['read', 'notes:write', 'annotations:write', 'library:write', 'window:control'] });
  assert.equal(typeof grant.claudeCommand, 'string', 'pairing returns a Claude Code command');
  const argv = splitCommand(grant.claudeCommand);
  assert.deepEqual(argv.slice(0, 3), ['claude', 'mcp', 'add']);
  console.log('PASS pairing returns:', grant.claudeCommand.replace(/conn_[0-9a-f]+/, 'conn_…'));

  // Register in a throwaway Claude Code config so the user's own config is untouched.
  const claudeEnv = { ...process.env, ...env, CLAUDE_CONFIG_DIR: dirs.claude };
  const claude = (...args) => spawnSync('claude', args, { env: claudeEnv, encoding: 'utf8', shell: true, timeout: 90000, cwd: sandbox });
  const added = claude(...argv.slice(1).map(arg => /\s/.test(arg) ? `"${arg}"` : arg));
  assert.equal(added.status, 0, added.stderr || added.stdout);
  const listed = claude('mcp', 'list');
  console.log(listed.stdout.trim());
  assert.match(listed.stdout, /prt:.*Connected/i, 'claude mcp list reports prt as connected');
  console.log('PASS claude mcp list: prt connected');

  // Drive the exact registered stdio command as an MCP client.
  const dash = argv.indexOf('--');
  const [command, ...args] = argv.slice(dash + 1);
  const child = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  let buffer = '';
  const waiting = new Map();
  child.stdout.on('data', chunk => {
    buffer += chunk;
    for (let index; (index = buffer.indexOf('\n')) >= 0;) {
      const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
      if (!line.trim()) continue;
      const message = JSON.parse(line);
      waiting.get(message.id)?.(message); waiting.delete(message.id);
    }
  });
  let nextId = 0;
  const rpc = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => reject(new Error(method + ' timed out')), 60000);
    waiting.set(id, message => { clearTimeout(timer); message.error ? reject(new Error(JSON.stringify(message.error))) : resolve(message.result); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'prt-check', version: '1' } });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const { tools } = await rpc('tools/list');
  const names = tools.map(tool => tool.name);
  for (const name of ['prt_search_papers', 'prt_read_page_text', 'prt_read_pages', 'prt_search_web', 'prt_discover_papers',
    'prt_search_library_text', 'prt_get_outline', 'prt_list_folders', 'prt_move_paper', 'prt_create_note', 'prt_open_paper']) {
    assert(names.includes(name), 'tool listed: ' + name);
  }
  console.log(`PASS tools/list: ${names.length} prt tools`);
  const found = (await rpc('tools/call', { name: 'prt_search_papers', arguments: { query: 'claude-check' } })).structuredContent;
  const paperId = (found.papers || found.results || [])[0]?.paperId;
  assert.match(String(paperId), /^paper_/, JSON.stringify(found));
  const page = await rpc('tools/call', { name: 'prt_read_page_text', arguments: { paperId, pdfPage: 1 } });
  assert.match(page.structuredContent.text, /Claude Code reads this prt page/, JSON.stringify(page.structuredContent));
  console.log('PASS tools/call: search -> read page 1 without documentRevision');
  child.kill();
  console.log('PASS Claude Code connection end to end');
} finally {
  if (app && app.exitCode === null) spawnSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' });
  await sleep(300);
  await fs.rm(sandbox, { recursive: true, force: true }).catch(() => {});
}

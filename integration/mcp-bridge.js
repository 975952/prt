#!/usr/bin/env node
'use strict';

const { callConnection, TOOL_DEFINITIONS, MAX_REQUEST } = require('./connection-service');

const ERROR_HINTS = require('./mcp-error-hints.json');

const PROTOCOLS = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'];
const TOOLS = TOOL_DEFINITIONS.map(([name, description, capability, fields]) => {
  const properties = {};
  const required = [];
  for (const [key, value] of Object.entries(fields)) {
    if (value.endsWith('!')) required.push(key);
    const type = value.replace('!', '');
    properties[key] = type === 'revision' ? { anyOf: [{ type: 'integer', minimum: 0 }, { type: 'string', minLength: 1 }] } :
      type === 'int' ? { type: 'integer', minimum: 1 } : type === 'object' ? { type: 'object' } : type === 'bool' ? { type: 'boolean' } :
        type === 'strings' ? { type: 'array', maxItems: 8, items: { type: 'string', minLength: 1, maxLength: 400 } } :
        { type: 'string', minLength: 1, maxLength: type === 'id' ? 128 : 4096 };
  }
  return {
    name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false },
    annotations: {
      readOnlyHint: capability === 'read' && !['prt_undo_operation', 'prt_cancel_job'].includes(name),
      destructiveHint: /apply_library|delete_|undo_/.test(name),
      openWorldHint: name === 'prt_search_web' || name === 'prt_discover_papers',
    },
  };
});

/** Tool error with a next step the agent can act on. */
function errorContent(err) {
  const code = err?.code || 'operation_failed';
  const details = err?.details;
  const message = typeof details?.message === 'string' ? details.message : ERROR_HINTS[code];
  return resultContent({ code, ...(message ? { message } : {}), ...(details !== undefined ? { details } : {}) }, true);
}

function resultContent(value, isError = false) {
  if (!isError && value?.image && ['image/png', 'image/jpeg'].includes(value.image.mimeType) && typeof value.image.data === 'string') {
    const { image, ...metadata } = value;
    return { content: [{ type: 'text', text: JSON.stringify(metadata) }, { type: 'image', data: image.data, mimeType: image.mimeType }], structuredContent: metadata };
  }
  const structuredContent = value && typeof value === 'object' && !Array.isArray(value) ? value : { value };
  return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent, ...(isError ? { isError: true } : {}) };
}

function parseArgs(args) {
  if (args.length !== 4) return null;
  const entries = new Map([[args[0], args[1]], [args[2], args[3]]]);
  const libraryId = entries.get('--library-id');
  const connectionId = entries.get('--connection-id');
  if (!/^lib_[0-9a-f]{32}$/.test(libraryId || '') || libraryId.length !== 36 ||
      !/^conn_[0-9a-f]{32}$/.test(connectionId || '') || connectionId.length !== 37) return null;
  return { libraryId, connectionId };
}

function runMcp(args, { input = process.stdin, output = process.stdout, diagnostics = process.stderr } = {}) {
  const ids = parseArgs(args);
  if (!ids) {
    diagnostics.write('Usage: mcp-bridge.js --library-id ID --connection-id ID\n');
    return 2;
  }
  let initialized = false;
  let pending = Buffer.alloc(0);
  let oversized = false;
  let work = 0;
  const outstanding = new Map();
  const reply = (id, result, error) => output.write(JSON.stringify({ jsonrpc: '2.0', id, ...(error ? { error } : { result }) }) + '\n');

  async function onMessage(message) {
    if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      reply(null, undefined, { code: -32600, message: 'Invalid Request' });
      return;
    }
    const { id, method, params } = message;
    if (method === 'notifications/cancelled') {
      outstanding.get(params?.requestId)?.abort();
      return;
    }
    if (!Object.hasOwn(message, 'id')) return;
    if (typeof id !== 'string' && !Number.isSafeInteger(id)) {
      reply(null, undefined, { code: -32600, message: 'Invalid Request' });
      return;
    }
    if (method === 'initialize') {
      if (initialized || typeof params?.protocolVersion !== 'string') {
        reply(id, undefined, { code: -32602, message: 'Invalid initialization' });
        return;
      }
      initialized = true;
      reply(id, {
        protocolVersion: PROTOCOLS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOLS.at(-1),
        capabilities: { tools: {} }, serverInfo: { name: 'prt', version: '1.0.0' },
      });
      return;
    }
    if (method === 'ping') { reply(id, {}); return; }
    if (!initialized) { reply(id, undefined, { code: -32002, message: 'Server not initialized' }); return; }
    if (method !== 'tools/list' && method !== 'tools/call') { reply(id, undefined, { code: -32601, message: 'Method not found' }); return; }
    if (work >= 16 || outstanding.has(id)) {
      reply(id, undefined, { code: -32001, message: 'Server busy' });
      return;
    }
    const abort = new AbortController();
    outstanding.set(id, abort);
    work++;
    try {
      if (method === 'tools/list') {
        const names = await callConnection({ ...ids, method: '$tools', signal: abort.signal }).catch(() => ['prt_get_status']);
        if (!abort.signal.aborted) reply(id, { tools: TOOLS.filter(tool => names.includes(tool.name)) });
        return;
      }
      const tool = TOOLS.find(tool => tool.name === params?.name);
      const args = params?.arguments ?? {};
      if (!tool || !args || typeof args !== 'object' || Array.isArray(args)) {
        reply(id, undefined, { code: -32602, message: 'Invalid tool or arguments' });
        return;
      }
      try {
        const value = await callConnection({ ...ids, method: params.name, params: args, signal: abort.signal });
        if (!abort.signal.aborted) reply(id, resultContent(value));
      } catch (err) {
        if (!abort.signal.aborted) reply(id, errorContent(err));
      }
    } finally {
      outstanding.delete(id);
      work--;
    }
  }

  input.on('data', bytes => {
    const chunk = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline < 0 ? chunk.length : newline;
      if (pending.length + end - start > MAX_REQUEST) { oversized = true; pending = Buffer.alloc(0); }
      if (!oversized) pending = Buffer.concat([pending, chunk.subarray(start, end)]);
      if (newline < 0) break;
      if (oversized) reply(null, undefined, { code: -32700, message: 'Message too large' });
      else if (pending.length) {
        try { void onMessage(JSON.parse(pending.toString('utf8'))); }
        catch { reply(null, undefined, { code: -32700, message: 'Parse error' }); }
      }
      pending = Buffer.alloc(0);
      oversized = false;
      start = newline + 1;
    }
  });
  input.on('end', () => { for (const abort of outstanding.values()) abort.abort(); });
  return 0;
}

if (require.main === module) process.exitCode = runMcp(process.argv.slice(2));
module.exports = { runMcp, TOOLS, errorContent };

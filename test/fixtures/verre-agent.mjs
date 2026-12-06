// Offline ACP provider. Records only synthetic prompts from the isolated reader test.
import fs from 'node:fs';
import readline from 'node:readline';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';

if (process.argv.includes('--version')) { console.log('1.0.0'); process.exit(0); }
const acceptsImages = !process.argv.includes('--text-only');
const output = data => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n');
for await (const line of readline.createInterface({ input: process.stdin })) {
  const { id, method, params = {} } = JSON.parse(line);
  if (id == null) continue;
  let result = {};
  if (method === 'initialize') result = { protocolVersion: 1, agentInfo: { name: acceptsImages ? 'Reader fixture' : 'Text fixture', version: '1' },
    agentCapabilities: { loadSession: true, promptCapabilities: { image: acceptsImages }, sessionCapabilities: { list: {}, close: {} } } };
  if (method === 'session/list') {
    const marker = path.join(process.env.DSH_HOME, 'external-session.json');
    result = { sessions: fs.existsSync(marker) ? [JSON.parse(fs.readFileSync(marker))] : [] };
  }
  if (method === 'session/new') result = { sessionId: randomUUID(), configOptions: [] };
  if (method === 'session/prompt') {
    const text = params.prompt.filter(p => p.type === 'text').map(p => p.text).join('\n');
    const images = params.prompt.filter(p => p.type === 'image').map(p => createHash('sha256').update(Buffer.from(p.data, 'base64')).digest('hex'));
    const home = process.env.DSH_HOME;
    fs.mkdirSync(path.join(home, 'sessions'), { recursive: true });
    fs.appendFileSync(path.join(home, 'sessions', params.sessionId + '.jsonl'), JSON.stringify({ text }) + '\n');
    fs.appendFileSync(process.env.FIXTURE_LOG, JSON.stringify({ text, image: images.length > 0, images, home,
      cwd: process.cwd(), readerToken: !!process.env.PRT_API_TOKEN }) + '\n');
    const link = text.match(/\[PDF\]\(#prt-source-[\da-f-]{36}\)/)?.[0] || '';
    const answer = text.includes('PRT_FIXTURE_GROUP')
      ? JSON.stringify({ groups: [{ folder: 'Fixture group', papers: [1] }],
        keep: JSON.parse(text.split('\n').at(-1)).papers.slice(1).map(p => p.index), unknown: [] }) : 'Fixture answer. ' + link;
    output({ method: 'session/update', params: { sessionId: params.sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: answer } } } });
    result = { stopReason: 'end_turn' };
  }
  output({ id, result });
}

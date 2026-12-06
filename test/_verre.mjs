import fs from 'node:fs';
import path from 'node:path';

export function installFixtureAgent(data, log) {
  const dir = path.join(data, 'verre');
  fs.mkdirSync(dir, { recursive: true });
  const builtins = ['codex', 'claude', 'antigravity', 'devin', 'kiro', 'gemini', 'opencode', 'cursor',
    'copilot', 'goose', 'cline', 'kimi', 'qwen-code', 'droid', 'amp', 'auggie', 'vibe', 'kilo',
    'grok', 'deepseek', 'codebuddy', 'pi'];
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    agents: Object.fromEntries(builtins.map(id => [id, { enabled: false }])),
    customAcpAgents: [{ id: 'reader-fixture', name: 'Reader fixture', command: process.execPath,
      args: [path.join(import.meta.dirname, 'fixtures/verre-agent.mjs')], env: { FIXTURE_LOG: log } }],
  }));
}

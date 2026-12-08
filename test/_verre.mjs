import fs from 'node:fs';
import path from 'node:path';

export function installFixtureAgent(data, log, { configured = true } = {}) {
  const dir = path.join(data, 'verre');
  fs.mkdirSync(dir, { recursive: true });
  const runner = path.join(dir, 'fixture-agent.cmd');
  fs.writeFileSync(runner, ['@echo off', `set "FIXTURE_LOG=${log}"`,
    `"${process.execPath}" "${path.join(import.meta.dirname, 'fixtures/verre-agent.mjs')}" %*`, ''].join('\r\n'));
  const absent = ['codex', 'claude', 'antigravity', 'devin', 'kiro', 'gemini', 'opencode', 'cursor',
    'copilot', 'goose', 'cline', 'kimi', 'qwen-code', 'droid', 'amp', 'auggie', 'vibe', 'kilo',
    'grok', 'codebuddy', 'pi'];
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    agents: {
      ...Object.fromEntries(absent.map(id => [id, { binaryPath: path.join(dir, 'missing-' + id + '.exe') }])),
      deepseek: { binaryPath: runner },
    },
  }));
  if (configured) {
    fs.mkdirSync(path.join(dir, 'model'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'model/settings.json'), JSON.stringify({ mode: 'agent', agentId: 'deepseek' }));
  }
}

import fs from 'node:fs';
import path from 'node:path';

export function installFixtureAgent(data, log, { configured = true } = {}) {
  const dir = path.join(data, 'verre');
  fs.mkdirSync(dir, { recursive: true });
  const runner = path.join(dir, 'fixture-agent.cmd');
  fs.writeFileSync(runner, ['@echo off', `set "FIXTURE_LOG=${log}"`,
    `"${process.execPath}" "${path.join(import.meta.dirname, 'fixtures/verre-agent.mjs')}" %*`, ''].join('\r\n'));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    agents: { deepseek: { binaryPath: runner }, claude: { binaryPath: path.join(dir, 'missing-claude.exe') } },
  }));
  if (configured) {
    fs.mkdirSync(path.join(dir, 'model'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'model/settings.json'), JSON.stringify({ mode: 'agent', agentId: 'deepseek' }));
  }
}

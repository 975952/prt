/** Portable, dependency-free checks used by contributors and GitHub Actions. */
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const suites = ['agent-unit.mjs', 'ai-stream.mjs', 'task-deadline.mjs', 'pdf-lifecycle.mjs', 'paper-access.mjs', 'paper-target.mjs', 'chat-source.mjs', 'session-lifecycle.mjs', 'session-memory.mjs', 'session-memory-lifecycle.mjs', 'session-regeneration.mjs', 'reading-source.mjs', 'output-flow.mjs', 'composer-drafts.mjs', 'composer-collapse.mjs', 'citation-display.mjs', 'translation-queue.mjs', 'paper-titles.mjs', 'shelf-sections.mjs', 'paper-organizer.mjs', 'paper-organizer-ai.mjs', 'paper-organizer-flat.mjs', 'organizer-history.mjs', 'selection-reading-order.mjs', 'pdf-reading-theme.mjs', 'pdf-links.mjs', 'i18n.mjs', 'prefs.mjs', 'prompts-manifest.mjs', 'repository-check.mjs'];
suites.unshift('agent-profile.mjs', 'verre-panel.mjs');
suites.unshift('import-queue.mjs', 'folder-import.mjs');
suites.unshift('child-cleanup.mjs');
suites.unshift('pdf-image-budget.mjs', 'integration-read.mjs', 'integration-registry.mjs', 'integration-notes.mjs', 'codex-compatibility.mjs');
suites.unshift('integration-ui.mjs', 'integration-library.mjs', 'integration-download.mjs', 'integration-transport.mjs', 'integration-conversation-race.mjs', 'codex-runtime.mjs');
for (const suite of suites) {
  console.log(`\nRunning ${suite}`);
  const result = spawnSync(process.execPath, [path.join(import.meta.dirname, suite)], { stdio: 'inherit' });
  if (result.error) console.error(result.error.message);
  if (result.status !== 0) process.exit(result.status || 1);
}
console.log(`\nPASS ${suites.length} check suites`);

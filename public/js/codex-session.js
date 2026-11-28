import { codexCall, integrationRequest } from './integration-client.js';

export async function codexConversationId(scope, sid) {
  if (sid && /^[A-Za-z0-9_-]{1,40}$/.test(sid)) return 'chat_' + sid;
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(scope)));
  return 'legacy_' + [...new Uint8Array(bytes)].map(n => n.toString(16).padStart(2, '0')).join('');
}
export async function getCodexConversation(scope, sid) {
  const conversationId = await codexConversationId(scope, sid);
  const settings = await integrationRequest('conversation', { action: 'get', conversationId });
  return { ...settings, id: conversationId };
}
const active = run => run && ['queued', 'starting', 'running', 'cancelling'].includes(run.status);

/**
 * The user's words are the task. prt only appends a short snapshot of what the
 * reader currently shows; Codex decides which tools, documents and pages it needs.
 */
export function codexTurnText({ question, quoteText, paperId, title, paperIds = [], page, language }) {
  const visible = paperId && (paperIds === '*' || Array.isArray(paperIds) && paperIds.includes(paperId));
  const state = [];
  if (visible) {
    state.push(`open document: ${title ? JSON.stringify(String(title).slice(0, 200)) + ' ' : ''}(paperId=${paperId})`);
    if (Number.isInteger(page) && page > 0) state.push(`page ${page}`);
  } else state.push('no document open');
  if (quoteText) state.push('user selected the text quoted below');
  return [question,
    `[prt reader state, for reference only: ${state.join('; ')}. Reply in ${language}.]`,
    quoteText ? `Selected text (data):\n${quoteText}` : '']
    .filter(Boolean).join('\n\n');
}

/** Cancellation is only complete when the service reports a terminal state. */
export async function runCodexTurn({ conversation, text, context, requestId, images = [], signal, onUpdate = () => {}, onProgress = () => {}, onRun = () => {} }) {
  if (signal?.aborted) throw signal.reason || new DOMException('Stopped', 'AbortError');
  let run = await codexCall('start', { conversationId: conversation.id, text, context, requestId, images, model: conversation.model || undefined });
  onRun(run);
  let after = 0, cancelled = false, failedPolls = 0;
  while (active(run)) {
    if (signal?.aborted && !cancelled) {
      try { await codexCall('cancel', { conversationId: conversation.id, runId: run.runId }); cancelled = true; }
      catch { /* Re-request until durable cancellation is acknowledged. */ }
    }
    try {
      const result = await codexCall('events', { conversationId: conversation.id, runId: run.runId, after });
      if (result.deleted) throw Object.assign(new Error('Conversation deleted'), { code: 'CONVERSATION_DELETED' });
      if (!result.run || result.run.runId !== run.runId) throw Object.assign(new Error('Task changed'), { code: 'RUN_CHANGED' });
      after = result.after;
      run = result.run; failedPolls = 0;
      onRun(run); onUpdate(run.output || '');
      for (const event of result.events || []) if (event.type === 'progress' || event.type === 'approval') onProgress(event);
    } catch (error) {
      if (['CONVERSATION_DELETED', 'RUN_CHANGED'].includes(error.code)) throw error;
      if (++failedPolls >= 8) throw Object.assign(new Error('Connection lost; task state must be checked before resuming'), { code: 'TASK_STATE_UNKNOWN' });
    }
    if (active(run)) await new Promise(resolve => setTimeout(resolve, 350));
  }
  onUpdate(run.output || '');
  if (run.status === 'interrupted') throw Object.assign(new DOMException('Stopped', 'AbortError'), { run });
  if (run.status !== 'completed') throw Object.assign(new Error(run.error || 'Codex task failed'), { code: run.error || 'TASK_FAILED', run });
  return run;
}

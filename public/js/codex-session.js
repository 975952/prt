import { codexCall, integrationRequest } from './integration-client.js';
import { t } from './i18n.js';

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
export const CODEX_TIMELINE_TYPES = new Set(['progress', 'approval', 'reasoning', 'plan', 'thread_recovered']);
export function codexRunError(run) {
  const error = run?.error;
  if (error === 'THREAD_NOT_FOUND') return t('Codex 找不到原会话。请新建会话继续；prt 里的聊天记录仍然保留。');
  if (error === 'THREAD_IN_USE') return t('另一个 Codex 进程正在使用此会话。等它结束后再重试。');
  if (error === 'RUNTIME_RPC_FAILED') {
    switch (run.rpcStage) {
      case 'thread/resume': return t('Codex 无法恢复原会话。请重试。');
      case 'thread/fork': return t('原会话正在使用，Codex 无法从已有历史继续。请稍后重试。');
      case 'turn/start': return t('Codex 未能启动本轮请求。请重试。');
      case 'thread/start': return t('Codex 未能创建会话。请重试。');
      case 'turn/completed': return t('Codex 在处理本轮请求时出错。请重试。');
      default: return t('Codex 运行时请求失败。请重试。');
    }
  }
  return typeof error === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(error) ? error : t('Codex 任务失败，请重试。');
}
const active = run => run && ['queued', 'starting', 'running', 'cancelling'].includes(run.status);
// The last explicit choice is also the default for conversations that have none yet,
// so a new conversation does not silently switch back to the fast mode.
const SPEED_DEFAULT_KEY = 'prt.codex.speed.default';
export function codexFastMode(conversationId) {
  try {
    const own = localStorage.getItem('prt.codex.speed.' + conversationId);
    return (own || localStorage.getItem(SPEED_DEFAULT_KEY)) !== 'configured';
  }
  catch { return true; }
}
export function saveCodexFastMode(conversationId, fast) {
  localStorage.setItem('prt.codex.speed.' + conversationId, fast ? 'fast' : 'configured');
  try { localStorage.setItem(SPEED_DEFAULT_KEY, fast ? 'fast' : 'configured'); } catch { /* per-conversation choice is saved */ }
}

/**
 * The user's words are the task. prt only appends a short snapshot of what the
 * reader currently shows; Codex decides which tools, documents and pages it needs.
 * `preferences` (teaching/profile style) and `webSearch` ('allowed'|'off') are optional.
 */
export function codexTurnText({ question, quoteText, paperId, title, paperIds = [], page, language, preferences, webSearch }) {
  const visible = paperId && (paperIds === '*' || Array.isArray(paperIds) && paperIds.includes(paperId));
  const state = [];
  if (visible) {
    state.push(`open document: ${title ? JSON.stringify(String(title).slice(0, 200)) + ' ' : ''}(paperId=${paperId})`);
    if (Number.isInteger(page) && page > 0) state.push(`page ${page}`);
  } else state.push('no document open');
  if (quoteText) state.push('user selected the text quoted below');
  if (webSearch === 'allowed') state.push('native web search allowed');
  else if (webSearch === 'off') state.push('web search turned off by the user');
  const style = typeof preferences === 'string' ? preferences.trim().slice(0, 2000) : '';
  return [question,
    `[prt reader state, for reference only: ${state.join('; ')}. Reply in ${language}.]`,
    style ? `[prt user preferences, for tone/level only: ${style}]` : '',
    quoteText ? `Selected text (data):\n${quoteText}` : '']
    .filter(Boolean).join('\n\n');
}

/** Cancellation is only complete when the service reports a terminal state. */
export async function runCodexTurn({ conversation, text, context, requestId, images = [], webSearch, fastMode, signal, onUpdate = () => {}, onProgress = () => {}, onRun = () => {} }) {
  if (signal?.aborted) throw signal.reason || new DOMException('Stopped', 'AbortError');
  let run = await codexCall('start', { conversationId: conversation.id, text, context, requestId, images, webSearch, fastMode, model: conversation.model || undefined });
  onRun(run);
  let after = 0, cancelled = false, failedPolls = 0, lastOutput = '';
  const seen = new Set();
  while (active(run)) {
    if (signal?.aborted && !cancelled) {
      try { await codexCall('cancel', { conversationId: conversation.id, runId: run.runId }); cancelled = true; }
      catch { /* Re-request until durable cancellation is acknowledged. */ }
    }
    try {
      const result = await codexCall('events', { conversationId: conversation.id, runId: run.runId, after });
      if (result.deleted) throw Object.assign(new Error('Conversation deleted'), { code: 'CONVERSATION_DELETED' });
      if (!result.run || result.run.runId !== run.runId) throw Object.assign(new Error('Task changed'), { code: 'RUN_CHANGED' });
      const changed = result.run.status !== run.status || result.run.turnId !== run.turnId;
      after = result.after;
      run = result.run; failedPolls = 0;
      if (changed) onRun(run);
      if ((run.output || '') !== lastOutput) {
        lastOutput = run.output || '';
        onUpdate(lastOutput);
      }
      // Reasoning and plan events are replaced in the runtime log, so a newer seq carries the newer state.
      for (const event of result.events || []) {
        if (!CODEX_TIMELINE_TYPES.has(event.type) || seen.has(event.seq)) continue;
        seen.add(event.seq);
        onProgress(event);
      }
    } catch (error) {
      if (['CONVERSATION_DELETED', 'RUN_CHANGED'].includes(error.code)) throw error;
      if (++failedPolls >= 8) throw Object.assign(new Error('Connection lost; task state must be checked before resuming'), { code: 'TASK_STATE_UNKNOWN' });
    }
    if (active(run)) await new Promise(resolve => setTimeout(resolve, 350));
  }
  if ((run.output || '') !== lastOutput) onUpdate(run.output || '');
  if (run.status === 'interrupted') throw Object.assign(new DOMException('Stopped', 'AbortError'), { run });
  if (run.status !== 'completed') throw Object.assign(new Error(codexRunError(run)), { code: run.error || 'TASK_FAILED', run });
  return run;
}

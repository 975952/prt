/** Window-bound UI commands; transport only reports success after our ack. */
export function createIntegrationWindow({ windowId, getContext, getPaper, openPaper, navigate, locateQuote, call,
  onChanged = () => {}, pollMs = 350 } = {}) {
  let stopped = false, started = false, lastFingerprint = '', viewRevision = 0, executing = false, seenChange = null;
  function context() {
    const raw = getContext() || {};
    const fingerprint = JSON.stringify([raw.tabId || '', raw.paperId || '', raw.documentRevision || '', raw.pdfPage || 0, raw.navigationEpoch || 0, raw.selection || null]);
    if (fingerprint !== lastFingerprint) { viewRevision++; lastFingerprint = fingerprint; }
    return { windowId, tabId: raw.tabId || null, paperId: raw.paperId || null, documentRevision: raw.documentRevision || null,
      viewRevision, pdfPage: raw.pdfPage || 0, selection: raw.selection || null, focused: typeof document === 'undefined' ? false : document.hasFocus() };
  }
  function matches(command, current) {
    return command.windowId === windowId && command.viewRevision === current.viewRevision
      && (!command.tabId || command.tabId === current.tabId)
      && (!command.expectedPaperId || command.expectedPaperId === current.paperId)
      && (!command.expectedDocumentRevision || command.expectedDocumentRevision === current.documentRevision);
  }
  async function execute(command) {
    if (executing) return;
    executing = true;
    let status = 'failed', error;
    try {
      if (command.deadlineAt <= Date.now()) throw Object.assign(new Error('Window command expired'), { code: 'EXPIRED' });
      const initial = context();
      if (!matches(command, initial)) throw Object.assign(new Error('Reader context changed'), { code: 'CONTEXT_STALE' });
      const target = await getPaper(command.paperId, command.documentRevision);
      if (command.deadlineAt <= Date.now() || !matches(command, context())) throw Object.assign(new Error('Reader context changed'), { code: 'CONTEXT_STALE' });
      await call('window/authorize', { windowId, commandId: command.commandId, context: context() });
      if (command.deadlineAt <= Date.now() || !matches(command, context())) throw Object.assign(new Error('Reader context changed'), { code: 'CONTEXT_STALE' });
      if (command.method === 'paper.open') {
        const isCurrent = () => command.deadlineAt > Date.now() && matches(command, context());
        await openPaper(target, { isCurrent });
      } else if (initial.paperId !== command.paperId || initial.documentRevision !== command.documentRevision) {
        throw Object.assign(new Error('The target paper is no longer displayed'), { code: 'CONTEXT_STALE' });
      }
      const opened = context();
      if (command.deadlineAt <= Date.now() || opened.paperId !== command.paperId || opened.documentRevision !== command.documentRevision) {
        throw Object.assign(new Error('Reader context changed during opening'), { code: 'CONTEXT_STALE' });
      }
      if (command.method === 'paper.locate') {
        if (!await locateQuote(command.quote, command.pdfPage, target, opened)) throw Object.assign(new Error('Quote was not found on the requested page'), { code: 'QUOTE_NOT_FOUND' });
      } else if (command.method === 'paper.open' || command.method === 'paper.navigate') {
        await navigate(command.pdfPage || 1, target, opened);
      } else throw new Error('Unsupported reader command');
      const final = context();
      if (command.deadlineAt <= Date.now() || final.paperId !== command.paperId || final.documentRevision !== command.documentRevision
        || (command.pdfPage && final.pdfPage !== command.pdfPage)) {
        throw Object.assign(new Error('Reader did not reach the requested state'), { code: 'CONTEXT_STALE' });
      }
      status = 'applied';
    } catch (failure) {
      error = { code: failure.code || 'WINDOW_COMMAND_FAILED', message: failure.message || 'Reader command failed' };
      if (error.code === 'CONTEXT_STALE' || error.code === 'EXPIRED') status = 'conflict';
    } finally { executing = false; }
    await call('window/ack', { commandId: command.commandId, windowId, status, error, context: context() });
  }
  async function loop() {
    while (!stopped) {
      try {
        const response = await call('window/poll', { ...context(), seenChange });
        if (response.changed) { await onChanged(response.changed); seenChange = response.changed; }
        if (response.command) await execute(response.command);
      } catch { /* An unreachable server does not authorize any local command. */ }
      await new Promise(resolve => setTimeout(resolve, pollMs));
    }
  }
  return { context, execute, start() { if (!stopped && !started) { started = true; void loop(); } }, stop() { stopped = true; } };
}

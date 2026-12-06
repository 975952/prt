import { integrationCall, integrationRequest, codexCall } from './integration-client.js';
import { intlLocale, localizedError, t } from './i18n.js';
import { codexFastMode, saveCodexFastMode, codexRunError } from './codex-session.js';

const ACTIVE = new Set(['queued', 'starting', 'submitted', 'running', 'cancelling']);
const STATUS = {
  queued: '排队中', starting: '正在启动', submitted: '已提交', running: '运行中', cancelling: '正在停止',
  cancelled: '已取消', interrupted: '已中断', completed: '已完成', failed: '失败',
  mapped: '归属已确认', unresolved: '未找到归属', needs_reconciliation: '归属待确认', invalid_source: '原始记录无效',
  move: '移动', rename: '重命名', remove: '移到回收区', restore: '恢复', import: '导入网络 PDF',
  rename_folder: '重命名文件夹', remove_folder: '移除文件夹', create_folder: '新建文件夹',
};
const CAPABILITIES = {
  read: '读取论文', 'window:control': '控制阅读窗口', 'notes:write': '编辑笔记',
  'annotations:write': '编辑批注', 'library:write': '提出书架变更',
};
const visiblePaper = paper => paper?.name || paper?.title || paper?.path || paper?.paperId;
const labelFor = (values, key) => Object.hasOwn(values, key) ? t(values[key]) : String(key || '');
const timestamp = value => new Date(value).toLocaleString(intlLocale);

export function createCodexSettings({ root, getPapers, getConversation, onProviderChange, onMigration, notes, onContinue, onNewConversation, libraryToolsOnly = false,
  call = integrationCall, request = integrationRequest, runtime = codexCall } = {}) {
  if (!root) return { refresh: async () => {}, hasDraft: () => false, saveDraft: async () => false };
  const doc = root.ownerDocument;
  let generation = 0;
  let timer;
  let pending = false;
  let preview;
  let runtimeState;
  let models = [];
  let library;
  let connectionList = [];
  let plans = [];
  let operations = [];
  const undoRequests = new Map();
  let newConfig;
  let conversation;
  let conversationDraft;
  let draftSaving = null;
  let updateDraftControls = () => {};
  let externalSelected = new Set();
  let externalAll = false;
  let externalCapabilities = new Set(['read']);
  const CLAUDE_CODE_CAPABILITIES = ['read', 'notes:write', 'annotations:write', 'library:write', 'window:control'];
  let hours = 12;

  function node(tag, text, className) {
    const element = doc.createElement(tag);
    if (text != null) element.textContent = text;
    if (className) element.className = className;
    return element;
  }
  function actions(...children) {
    const row = node('div', null, 'codex-settings-actions');
    row.append(...children.filter(Boolean));
    return row;
  }
  const heading = node('h2', t('对话连接'), 'settings-pane-title');
  const notice = node('p', '', 'codex-settings-state');
  notice.setAttribute('role', 'status');
  const contents = node('div');
  root.replaceChildren(...(libraryToolsOnly ? [] : [heading]), notice, contents);

  function message(text = '', failed = false) {
    notice.textContent = text;
    notice.dataset.error = String(failed);
  }
  function errorText(error) { return localizedError(error) || String(error?.code || t('失败')); }
  function button(title, work, { disabled = false, danger = false, refreshAfter = false } = {}) {
    const item = node('button', t(title), 'model-profile-button');
    item.type = 'button';
    item.disabled = disabled;
    if (danger) item.classList.add('danger');
    item.addEventListener('click', async () => {
      if (pending) return;
      pending = true;
      item.disabled = true;
      message();
      try {
        await work();
        if (refreshAfter) await refresh({ clearMessage: false });
      } catch (err) { message(errorText(err), true); }
      finally { pending = false; item.disabled = disabled; }
    });
    return item;
  }
  function select(options, current, change) {
    const input = node('select');
    for (const [value, label] of options) {
      const option = node('option', label);
      option.value = value;
      input.append(option);
    }
    input.value = current;
    if (change) input.addEventListener('change', () => change(input.value));
    return input;
  }
  function field(title, input) {
    const label = node('label', null, 'field');
    label.append(node('span', t(title)), input);
    return label;
  }
  function group(title, ...children) {
    const section = node('section', null, 'codex-settings-group');
    section.append(node('h3', t(title)), ...children.filter(Boolean));
    return section;
  }
  function checkbox(title, checked, change) {
    const input = node('input');
    input.type = 'checkbox';
    input.checked = checked;
    input.addEventListener('change', () => change(input.checked));
    const label = node('label');
    label.append(input, node('span', title));
    return label;
  }
  function papers() {
    return (getPapers?.() || []).filter(paper => paper?.paperId && paper.status !== 'removed');
  }
  function paperPicker(selected, { hidden = false, disabled = false, limit = 250, onChange } = {}) {
    const section = node('div', null, 'codex-settings-group');
    const input = node('input');
    input.type = 'search';
    const results = node('ul', null, 'codex-settings-list codex-settings-papers');
    const count = node('small');
    count.setAttribute('aria-live', 'polite');
    function updateCount() { count.textContent = selected.size === 1 ? t('已选 1 篇论文') : t('已选 {0} 篇论文', selected.size); }
    function updateRows() {
      const query = input.value.trim().toLocaleLowerCase();
      const rows = papers().filter(paper => [paper.title, paper.name, paper.path].some(value => String(value || '').toLocaleLowerCase().includes(query)));
      results.replaceChildren(...rows.slice(0, 300).map(paper => {
        const li = node('li');
        const label = checkbox(visiblePaper(paper), selected.has(paper.paperId), checked => {
          if (checked && selected.size >= limit) {
            label.querySelector('input').checked = false;
            message(t('最多选择 {0} 篇论文', limit), true);
            return;
          }
          if (checked) selected.add(paper.paperId);
          else selected.delete(paper.paperId);
          onChange?.();
          updateCount();
        });
        label.querySelector('input').disabled = disabled;
        li.append(label);
        return li;
      }));
      if (!rows.length) results.append(node('li', t('没有匹配的论文')));
      if (rows.length > 300) results.append(node('li', t('还有 {0} 篇论文，请缩小搜索范围。', rows.length - 300)));
      updateCount();
    }
    input.addEventListener('input', updateRows);
    section.append(field('搜索论文', input), count, results);
    section.hidden = hidden;
    updateRows();
    return section;
  }

  async function detect() {
    try {
      runtimeState = await runtime('detect');
      models = (await runtime('models')).models || [];
    } catch (err) {
      runtimeState = { status: 'unavailable', error: err.code || err.message };
      models = [];
    }
    render();
  }
  function renderRuntime() {
    const account = runtimeState?.account;
    const login = runtimeState?.login;
    const detail = runtimeState?.status === 'ready' ? (runtimeState.runtimeSource === 'desktop'
      ? t('Codex 桌面端运行时 {0}', String(runtimeState.runtimeVersion || '').replace(/^codex-cli\s+/, ''))
      : t('Codex CLI {0}', runtimeState.runtimeVersion || '')) :
      runtimeState?.status === 'unavailable' ? t('Codex 运行时不可用（{0}）', runtimeState.error || '') : t('尚未检测 Codex 运行时');
    const accountLine = account ? node('p', account.type === 'chatgpt' ? t('已登录 ChatGPT') :
      account.type === 'apiKey' ? t('使用 API 密钥连接') : account.requiresOpenaiAuth === false ?
        t('当前提供方无需 ChatGPT 登录') : t('未检测到 ChatGPT 登录')) : null;
    let loginLink;
    if (login?.status === 'pending') {
      try {
        const url = new URL(login.authUrl);
        if (url.protocol === 'https:' && !url.username && !url.password && ['auth.openai.com', 'auth0.openai.com', 'chatgpt.com'].includes(url.hostname)) {
          loginLink = node('a', t('在浏览器中完成登录'), 'model-profile-button');
          loginLink.href = url.href;
          loginLink.target = '_blank';
          loginLink.rel = 'noreferrer noopener';
        }
      } catch {}
    }
    return group('Codex 运行时', node('p', detail), accountLine,
      actions(button('检测 Codex', detect), runtimeState?.status === 'ready' && account?.type !== 'chatgpt' && login?.status !== 'pending' ?
        button('登录 ChatGPT', async () => { runtimeState.login = await runtime('login', { action: 'start' }); render(); schedule(); }) : null,
      loginLink, login?.status === 'pending' ? button('取消登录', async () => { runtimeState.login = await runtime('login', { action: 'cancel' }); render(); }) : null));
  }

  function renderConversation() {
    updateDraftControls = () => {};
    if (!conversation?.id || !conversationDraft) return group('当前会话', node('p', t('打开或新建会话后选择助手。')),
      onNewConversation ? actions(button('新建会话', async () => { await onNewConversation(); await refresh(); }, { disabled: !!draftSaving })) : null);
    const draft = conversationDraft;
    const busy = !!conversation.busy;
    const expectedRevision = draft.revision;
    const stale = conversation.revision !== expectedRevision;
    const codex = () => draft.provider === 'codex';
    const fields = node('div', null, 'codex-settings-grid');
    const provider = select([['local', t('原有模型接口')], ['codex', 'Codex']], draft.provider, value => {
      draft.provider = value;
      if (value === 'codex' && conversation.provider !== 'codex') draft.paperIds = '*';
      draft.dirty = true;
      modelField.hidden = !codex();
      speedField.hidden = !codex();
      permissionField.hidden = !codex();
      access.hidden = !codex();
    });
    const defaultLabel = t('默认模型') + (runtimeState?.defaultModel ? ` (${runtimeState.defaultModel})` : '');
    const modelOptions = [['', defaultLabel], ...models.map(model => [model.model || model.id, model.displayName || model.model || model.id])];
    if (draft.model && !modelOptions.some(([id]) => id === draft.model)) modelOptions.push([draft.model, draft.model]);
    const model = select(modelOptions, draft.model, value => { draft.model = value; draft.dirty = true; });
    const modelField = field('Codex 模型', model);
    const speed = select([['fast', t('快速（低推理强度）')], ['configured', t('跟随 Codex 配置')]],
      draft.fastMode ? 'fast' : 'configured', value => { draft.fastMode = value === 'fast'; draft.dirty = true; });
    const speedField = field('推理速度', speed);
    const permission = select([['read-only', t('只读')], ['full', t('完全访问')]], draft.accessMode, value => {
      draft.accessMode = value; draft.dirty = true;
    });
    const permissionField = field('Codex 访问权限', permission);
    const permissionHelp = node('small', t('完全访问允许本会话以当前用户的权限读写本机文件、运行命令。'));
    permissionHelp.id = 'codexAccessHelp';
    permission.setAttribute('aria-describedby', permissionHelp.id);
    permissionField.append(permissionHelp);
    const legacyScope = conversation.provider === 'codex' && conversation.paperIds !== '*';
    const legacyPaperCount = legacyScope ? conversation.paperIds?.length || 0 : 0;
    const promote = legacyScope ? button('允许 Codex 使用整个资料库', () => {
      draft.paperIds = '*';
      draft.dirty = true;
      return saveDraft(draft);
    }, { disabled: busy || stale }) : null;
    const access = node('div', null, 'codex-settings-access');
    access.hidden = !codex();
    access.append(node('p', legacyScope ? (legacyPaperCount ? t('当前会话仅可访问已授权的论文。') : t('当前会话尚无论文访问权限。'))
      : t('Codex 可使用整个资料库。')),
      node('p', t('整个资料库权限允许 Codex 搜索和阅读论文、查看页图、操作阅读窗口，并使用笔记、批注和书架工具。')),
      node('p', t('Codex 当前配置的提供方会接收按需读取的论文文本或页图。prt 授权仅限制 prt 工具的访问。')));
    if (promote) access.append(actions(promote));
    modelField.hidden = !codex();
    speedField.hidden = !codex();
    permissionField.hidden = !codex();
    fields.append(field('对话连接', provider), modelField, speedField, permissionField);
    const task = node('div');
    task.dataset.codexTask = '';
    const save = button('保存会话设置', () => saveDraft(draft), { disabled: busy || stale });
    const reload = stale ? button('载入最新会话设置', async () => { conversationDraft = null; await refresh(); }) : null;
    const start = onNewConversation ? button('新建会话', async () => { await onNewConversation(); conversationDraft = null; await refresh(); }) : null;
    updateDraftControls = () => {
      const saving = !!draftSaving;
      provider.disabled = busy || saving;
      model.disabled = busy || saving;
      speed.disabled = busy || saving;
      permission.disabled = busy || saving;
      save.disabled = busy || stale || saving;
      if (promote) promote.disabled = busy || stale || saving;
      if (reload) reload.disabled = saving;
      if (start) start.disabled = saving;
    };
    updateDraftControls();
    return group('当前会话', stale ? node('p', t('会话设置已在别处修改。本地选择仍保留。')) : null, fields, access, actions(save,
      reload, start), task);
  }

  const hasDraft = () => conversationDraft?.dirty === true;
  function saveDraft(target = conversationDraft) {
    if (!target?.dirty) return Promise.resolve(false);
    if (draftSaving) return draftSaving;
    const codex = target.provider === 'codex';
    const paperIds = target.paperIds === '*' ? '*' : [...target.paperIds];
    const next = { conversationId: target.id, expectedRevision: target.revision, provider: target.provider,
      model: codex ? target.model : '', paperIds: codex ? paperIds : [], accessMode: codex ? target.accessMode : 'read-only' };
    draftSaving = (async () => {
      const current = await getConversation?.();
      if (current?.id !== next.conversationId || target !== conversationDraft) throw new Error(t('当前会话已切换。'));
      if (current.revision !== next.expectedRevision) throw new Error(t('会话设置已在别处修改。本地选择仍保留。'));
      if (current.busy) throw new Error(t('请先停止当前任务'));
      // A started conversation cannot change provider in place; the app opens a new one.
      const result = await onProviderChange?.(next);
      if (codex) saveCodexFastMode(result?.conversationId || target.id, target.fastMode);
      if (target === conversationDraft) conversationDraft = null;
      message(result?.switchedConversation ? t('已新建会话并保存设置') : t('已保存会话设置'));
      await refresh({ clearMessage: false });
      return true;
    })().finally(() => { draftSaving = null; updateDraftControls(); });
    updateDraftControls();
    return draftSaving;
  }

  async function updateTask(token = generation) {
    const id = conversation?.id;
    if (conversation?.provider !== 'codex' || !id) return;
    const events = await runtime('events', { conversationId: id }).catch(() => null);
    if (token !== generation || id !== conversation?.id) return;
    const target = contents.querySelector('[data-codex-task]');
    const run = events?.run;
    if (!target || !run) return;
    target.replaceChildren(actions(node('p', t('任务状态：{0}', labelFor(STATUS, run.status))),
      run.error || run.status === 'failed' ? node('small', codexRunError(run)) : null,
      ACTIVE.has(run.status) ? button('停止任务', async () => {
        await runtime('cancel', { conversationId: id, runId: run.runId }); await updateTask();
      }, { disabled: run.status === 'cancelling', danger: true }) : onContinue ? button('继续会话', onContinue) : null));
    if (ACTIVE.has(run.status)) schedule();
  }

  function renderMigration() {
    const list = node('ul', null, 'codex-settings-list');
    if (preview) {
      for (const entry of preview.entries || []) {
        const row = node('li');
        row.append(node('strong', entry.legacyDocId), node('small', labelFor(STATUS, entry.status)));
        if (entry.status === 'needs_reconciliation' && preview.migrationEnabled && !library?.aliasOwners?.[entry.legacyDocId] && entry.candidatePaperIds?.length) {
          const choose = select([['', t('选择归属论文')], ...entry.candidatePaperIds.map(id => [id, visiblePaper(papers().find(p => p.paperId === id)) || id])], '');
          row.append(actions(choose, button('确认归属', async () => {
            if (!choose.value) throw new Error(t('请选择归属论文。'));
            library = await call('assign_legacy', { legacyDocId: entry.legacyDocId, paperId: choose.value, expectedDigest: preview.digest });
            preview = await call('preview_migration');
            await onMigration?.();
            render();
          })));
        }
        list.append(row);
      }
    }
    return group('旧笔记迁移', node('p', library?.migrationEnabled ? t('版本化笔记已启用。') : t('版本化笔记尚未启用。')),
      actions(button('预览迁移', async () => { preview = await call('preview_migration'); render(); }),
        preview && !preview.migrationEnabled ? button('启用已预览的迁移', async () => {
          library = await call('enable_migration', { digest: preview.digest });
          preview = await call('preview_migration');
          await onMigration?.();
          render();
        }) : null),
      preview ? node('p', t('旧笔记记录 {0} 项，待确认论文 {1} 篇。', preview.entries?.length || 0, preview.blockedPaperIds?.length || 0)) : null,
      list.childElementCount ? list : null);
  }

  function renderConnections() {
    const picker = paperPicker(externalSelected, { hidden: externalAll });
    const checks = node('div', null, 'codex-settings-options');
    checks.append(checkbox(t('整个资料库'), externalAll, checked => { externalAll = checked; picker.hidden = checked; }));
    for (const [capability, title] of Object.entries(CAPABILITIES)) {
      const option = checkbox(t(title), externalCapabilities.has(capability), checked => {
        if (checked) externalCapabilities.add(capability);
        else externalCapabilities.delete(capability);
      });
      option.querySelector('input').disabled = capability === 'read';
      checks.append(option);
    }
    const expires = select([['1', t('{0} 小时', 1)], ['12', t('{0} 小时', 12)], ['24', t('{0} 天', 1)], ['168', t('{0} 天', 7)]], String(hours), value => { hours = Number(value); });
    const connections = node('ul', null, 'codex-settings-list');
    for (const item of connectionList) {
      const li = node('li');
      const expired = Date.now() >= item.expiresAt;
      const state = item.revokedAt ? t('已撤销') : expired ? t('已到期') : t('有效至 {0}', timestamp(item.expiresAt));
      li.append(node('code', item.connectionId), node('small', [state, item.paperIds === '*' ? t('整个资料库') : t('已选 {0} 篇论文', item.paperIds?.length || 0),
        ...(item.capabilities || []).map(value => labelFor(CAPABILITIES, value))].join(' · ')));
      if (!item.revokedAt) li.append(actions(button('撤销连接', async () => {
        await request('connections/revoke', { connectionId: item.connectionId });
        if (newConfig?.connectionId === item.connectionId) newConfig = null;
      }, { danger: true, refreshAfter: true })));
      connections.append(li);
    }
    function copyable(value, copyTitle, copiedTitle) {
      const text = node('textarea', null, 'codex-settings-config');
      text.readOnly = true;
      text.value = value;
      return [text, actions(button(copyTitle, async () => {
        if (!doc.defaultView.navigator.clipboard?.writeText) { text.select(); return; }
        await doc.defaultView.navigator.clipboard.writeText(value);
        message(t(copiedTitle));
      }))];
    }
    let configuration;
    if (newConfig?.config) {
      configuration = group('MCP 配置', ...copyable(newConfig.config, '复制 MCP 配置', '已复制 MCP 配置'),
        ...(newConfig.claudeCommand ? [node('h3', t('Claude Code 命令')),
          node('p', t('在终端中运行此命令，将 prt 添加到 Claude Code。')),
          ...copyable(newConfig.claudeCommand, '复制 Claude Code 命令', '已复制 Claude Code 命令')] : []),
        ...(newConfig.t3Config ? [node('h3', t('T3 Code 配置')),
          node('p', t('把此段合并进 T3 Code 的 ~/.t3/userdata/settings.json，新开的助手会话即可使用 prt。')),
          ...copyable(newConfig.t3Config, '复制 T3 Code 配置', '已复制 T3 Code 配置')] : []));
    }
    const pairClaudeCode = button('为 Claude Code 创建连接', async () => {
      newConfig = await request('connections/pair', { paperIds: '*', capabilities: CLAUDE_CODE_CAPABILITIES,
        expiresAt: Date.now() + hours * 60 * 60 * 1000 });
      connectionList = (await request('connections/list')).connections || [];
      render();
    });
    pairClaudeCode.title = t('整个资料库，可读取论文、编辑笔记和批注、整理书架并控制阅读窗口。');
    return group('配对外部 Codex', checks, picker, field('授权时长', expires), actions(button('创建连接', async () => {
      if (!externalAll && !externalSelected.size) throw new Error(t('请至少选择一篇论文。'));
      newConfig = await request('connections/pair', { paperIds: externalAll ? '*' : [...externalSelected],
        capabilities: [...externalCapabilities], expiresAt: Date.now() + hours * 60 * 60 * 1000 });
      connectionList = (await request('connections/list')).connections || [];
      render();
    }), pairClaudeCode), configuration, connections.childElementCount ? connections : node('p', t('暂无外部连接')));
  }

  function renderPlans() {
    const list = node('ul', null, 'codex-settings-list');
    for (const plan of plans) {
      const row = node('li');
      const location = plan.action === 'import' ? t('来源：{0}，目标：{1}', plan.sourceHost, plan.destinationPath) :
        [plan.sourcePath, plan.destinationPath].filter(Boolean).join(' → ');
      row.append(node('strong', labelFor(STATUS, plan.action)), node('p', location),
        ...(plan.action === 'import' ? [node('small', t('文件大小：{0} 字节', new Intl.NumberFormat(intlLocale).format(plan.byteLength))), node('code', plan.contentHash)] : []),
        node('code', plan.digest), node('small', t('有效至 {0}', timestamp(plan.expiresAt))),
        actions(plan.approved ? node('small', t('已批准，等待执行')) : button('批准此变更', async () => {
          await call('approve_library_change', { planId: plan.planId, digest: plan.digest });
        }, { refreshAfter: true })));
      list.append(row);
    }
    return group('书架变更审批', list.childElementCount ? list : node('p', t('暂无待审变更')));
  }

  function renderOperations() {
    const list = node('ul', null, 'codex-settings-list codex-settings-papers');
    for (const operation of operations) {
      const row = node('li');
      const paper = papers().find(item => item.paperId === operation.paperId);
      const details = node('div');
      const key = `${operation.scopeId}/${operation.operationId}`;
      row.append(node('strong', visiblePaper(paper) || operation.paperId), node('small',
        [operation.method, labelFor(STATUS, operation.status), timestamp(operation.createdAt)].join(' · ')),
      actions(button('查看操作回执', async () => {
        const { scopeId, paperId, operationId } = operation;
        const receipt = await call('get_operation', { scopeId, paperId, operationId });
        const entity = receipt.entity;
        details.replaceChildren(node('code', operationId), node('p', entity?.item?.note || entity?.item?.text || labelFor(STATUS, receipt.status)));
        if (receipt.status !== 'applied' || operation.kind !== 'note' || !entity?.item?.id || !Number.isSafeInteger(entity.revision)) return;
        const undo = button('撤销此操作', async () => {
          let frozen = undoRequests.get(key);
          if (!frozen) {
            frozen = { scopeId, paperId, documentRevision: operation.documentRevision, noteId: entity.item.id,
              expectedRevision: entity.revision, operationId: crypto.randomUUID(), targetOperationId: operationId };
            undoRequests.set(key, frozen);
          }
          let answer;
          try { answer = await call('undo_operation', frozen); }
          catch (err) {
            if (['REVISION_CONFLICT', 'DOCUMENT_CHANGED'].includes(err.code)) {
              message(t('无法撤销，笔记或论文已更新。'), true);
              return;
            }
            throw err;
          }
          if (answer.status !== 'applied') throw new Error(t('无法确认撤销结果。'));
          message(t('操作已撤销'));
          await refresh({ clearMessage: false });
        }, { danger: true });
        details.append(actions(undo));
      })), details);
      list.append(row);
    }
    return group('操作历史', list.childElementCount ? list : node('p', t('暂无操作回执')));
  }

  function renderDrafts() {
    const list = node('ul', null, 'codex-settings-list');
    for (const draft of notes?.drafts?.() || []) {
      const row = node('li');
      const open = draft.operations?.find(operation => !operation.done && operation.params.item)?.params.item;
      row.append(node('strong', visiblePaper(draft.doc) || draft.doc?.docId),
        ...(open ? [node('p', open.note || open.text)] : []),
        actions(button('重试原操作', () => notes.save(draft), { refreshAfter: true }), open ? button('另存为新笔记', async () => {
          const copy = notes.edit(draft.doc, { ...open, id: crypto.randomUUID(), ts: Date.now() });
          await notes.save(copy);
          await refresh();
        }) : null, button('丢弃本地草稿', () => notes.discard(draft), { danger: true, refreshAfter: true })));
      list.append(row);
    }
    return group('笔记草稿', list.childElementCount ? list : node('p', t('暂无待恢复草稿')));
  }

  function render() {
    if (libraryToolsOnly) {
      contents.replaceChildren(renderMigration(), renderConnections(), renderPlans(), renderOperations(), renderDrafts());
      return;
    }
    contents.replaceChildren(renderRuntime(), renderConversation(), renderMigration(), renderConnections(), renderPlans(), renderOperations(), renderDrafts());
    void updateTask();
  }
  function schedule() {
    clearTimeout(timer);
    if (root.classList.contains('hidden') || root.closest('[hidden], .modal.hidden')) return;
    timer = setTimeout(async () => {
      if (root.classList.contains('hidden') || root.closest('[hidden], .modal.hidden')) return;
      if (runtimeState?.login?.status === 'pending') {
        const login = await runtime('login', { action: 'status' }).catch(() => null);
        if (login && login.status !== 'pending') { runtimeState.login = login; await detect(); }
      }
      await updateTask();
      if (runtimeState?.login?.status === 'pending') schedule();
    }, 1500);
  }
  async function refresh({ clearMessage = true } = {}) {
    const token = ++generation;
    if (clearMessage) message();
    const results = await Promise.allSettled([
      Promise.resolve().then(() => getConversation?.()), call('status'), request('connections/list'), call('list_library_plans'),
      libraryToolsOnly ? null : runtime('status'), call('list_operations'),
    ]);
    if (token !== generation) return;
    const [current, lib, connections, pendingPlans, available, history] = results.map(result => result.status === 'fulfilled' ? result.value : null);
    if (current?.id !== conversation?.id || !conversationDraft || !conversationDraft.dirty && current?.revision !== conversationDraft.revision) conversationDraft = current?.id ? {
      id: current.id, provider: current.provider || 'local', model: current.model || '', fastMode: codexFastMode(current.id),
      accessMode: current.accessMode === 'full' ? 'full' : 'read-only',
      paperIds: current.paperIds === '*' ? '*' : [...(current.paperIds || [])], revision: current.revision, dirty: false,
    } : null;
    conversation = current;
    if (library && lib?.registryRevision !== library.registryRevision) preview = null;
    library = lib;
    connectionList = connections?.connections || [];
    plans = pendingPlans?.plans || [];
    operations = history?.operations || [];
    runtimeState = available;
    const failure = results.find((result, index) => index !== 4 && result.status === 'rejected');
    if (failure) message(errorText(failure.reason), true);
    render();
    if (runtimeState?.status === 'ready' && !models.length) {
      const found = await runtime('models').catch(() => null);
      if (token === generation && found?.models?.length) { models = found.models; render(); }
    }
    if (runtimeState?.login?.status === 'pending') schedule();
  }
  return { refresh, hasDraft, saveDraft };
}

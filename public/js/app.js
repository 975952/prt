// Must stay first: durable preferences are mirrored before any module writes one.
import './prefs-boot.js';
import { t as tr, locale, localizeStaticDocument, localizedError, LOCALE_KEY, RESPONSE_LANGUAGE_KEY, storedLocale, responseLanguage, translateForLocale } from './i18n.js';
import { isSupportedLocale, languageInfo, translationTarget } from './languages.js';
import { windowStorage as localStorage, storageKey, windowId, desktopWindows, startWindows, finishWindowBoot, windowReady, openReaderWindow, canWrite, allowEdit, isWindowClosed, releaseDocument, notifySessionSaved } from './windows.js';
import { $, $$, el, appendAll, toast, toastAction, cleanText, renderMarkdown, escapeHtml, debounce, throttle, clamp, fmtSize } from './util.js';
import { iconEl, iconHTML, hasIcon } from './icons.js';
import { initReaderToolbar, placeToolMenu } from './reader-toolbar.js';
import { sessionMemory } from './session-memory.js';
import { SessionMemoryPanel } from './session-memory-ui.js';
import { createAppUpdates } from './app-updates.js';
import { integrationCall, integrationRequest, codexCall, createEntityNotes } from './integration-client.js';
import { createIntegrationWindow } from './integration-window.js';
import { createCodexSettings } from './codex-settings.js';
import { captureVerreSource, createVerrePanel } from './verre-panel.js';
import { getCodexConversation, codexConversationId, codexTurnText, runCodexTurn, codexFastMode, CODEX_TIMELINE_TYPES, codexRunError } from './codex-session.js';
import { renderCodexTimeline } from './codex-timeline.js';
import { createAppToolExecutor } from './app-tools.js';
import { createImportQueue } from './import-queue.js';
import { createImportPanel } from './import-panel.js';
import { collectExternalDrop, scanDirectoryEntry, importScannedFolderTree, isImportableFileName } from './folder-import.js';
import { completedMarkdownEnd, splitAnswerSections, unfinishedDisplayMathStart } from './output-flow.js';
import { createComposerDraftStore } from './composer-drafts.js';
import { createDraftPersistence } from './draft-persistence.js';
import { createSessionWriteQueue } from './session-lifecycle.js';
import { createAgentWorkspace } from './agent-workspace.js';
import { discoverLocalPapers } from './paper-discovery.js';
import { findOnlinePapers, paperDiscoveryIntent, safePaperLink } from './paper-discovery-online.js';
import { renderPaperDiscovery, normalizePaperDiscovery } from './paper-discovery-ui.js';
import { isPaperNavigationRequest, normalizePaperSearchPlan, PAPER_SEARCH_PLAN_PROMPT } from './paper-request.js';
import { AGENT_PROFILE_KEY, readAgentProfile, writeAgentProfile, agentDisplayName } from './agent-profile.js';
import { modelSetupReply, isModelSetupError } from './model-onboarding.js';
import { createTranslationBatch, runTranslationBatch, stopTranslationBatch } from './translation-queue.js';
import { createTranslationCard, getTranslationOriginalOpen, setTranslationOriginalOpen, TRANSLATION_ORIGINAL_OPEN_EVENT } from './translation-card.js';
import { createTranslationAlignment, translationGeometry } from './translation-alignment.js';
import { createImmersiveReading } from './immersive-reading.js';
import { PdfViewer, clampZoomSpeed, ZOOM_SPEED_MIN, ZOOM_SPEED_MAX, readPdfPages, renderPdfPageImage, readPdfTitle, paperAccess, initPdfjs } from './pdfview.js';
import { disposePdfDocument } from './pdf-lifecycle.js';
import { createPdfLinkActions } from './pdf-link-actions.js';
import { resolvePaperTarget, snapshotPaperTarget } from './paper-target.js';
import { runWithDeadline } from './task-deadline.js';
import { createLibraryReader } from './chat-source.js';
import { createPaperTitleIndex } from './paper-titles.js';
import { createPaperOrganizer } from './paper-organizer.js';
import { initLibrarySidebar } from './library-sidebar.js';
import { createShelfThumbnails, createIdbThumbnailStore, shelfThumbnailWidth, shelfThumbnailKey } from './shelf-thumbnails.js';
import { shelfSections, createSectionCollapse } from './shelf-sections.js';
import { createOrganizerHistory } from './organizer-history.js';
import { groupPaperCollection } from './paper-classifier.js';
import { CARD_MATERIAL_DEFAULTS, updateTranslationMaterial, beginDragEffects } from './glass-material.js';
import { tabsFeatureEnabled, loadWorkspace, saveWorkspace, createTabBar, pushClosedTab, popClosedTab, TABS_MAX } from './tabs.js';
import { OPS, opById } from './ops.js';
import {
  TEACHING_OPS, teachingOpById, TEACHING_PROMPT_VERSION, PROMPT_SYSTEM_VERSION, WALK_CONTINUE_SYS, walkReteachSys,
  PREREQ_ONE_SYS, splitPrtBlock, hideStreamTail, parsePrereqItems, detectPageObjects,
  pageTextOf, collectDocObjects, sanitiseChips, clipChipLabel,
} from './teaching.js';
import { profileStore, buildProfileBlock, nowISO, nowContext, findItem, selectProfileItems } from './profile.js';
import { createLearningMemory, parseMemorySuggestions, explicitIdentityFacts, withMemoryObservations } from './learning-memory.js';
import {
  Settings, streamChat, testConnection, targetLangFor, searchTerms,
  translateMessages, translateShotMessages, askMessages, explainMessages,
  digestMessages, webQueryFor, filterWebResults, opMessages, teachMessages, condenseMessages,
  scanPageMessages, sessionSummaryMessages, sessionTitleMessages,
} from './ai.js';
import { readingIntent, resolveReadingRequest, resolvePageRole, snapshotReadingRequest, snapshotHistory, readingTurn,
  restoreReadingHistory, replaceReadingTurn, citedSources, stripPageLabels } from './reading-context.js';
import { validateCitations, collectAvailablePages, planFor, pagesFromText, formatPageList, CITATION_RE, validatePaperCitations, paperCitationKey } from './citation-validator.js';
import { compactCitationDisplay, transformCitationHtml } from './citation-display.js';
import { createComposerCollapse } from './composer-collapse.js';
import { runAgentLoop, agentStats, AGENT_TOOL_SPECS, AGENT_SYSTEM_NOTE, toolStepLabel, stripAgentMarkup } from './agent.js';
import { lastPromptDebug as __promptDebug } from './prompts/index.js';
import {
  initSessions, sessionsOnFolderEntered, sessionsOnDocOpened, sessionsOnSessionChanged,
  sessionsMigrateFolder, sessionsRefreshHeader, sessionsSetBusy,
  sessionsIsEntryMode, sessionsLeaveEntryForNewSession, sessionsEntryCardEl, sessionsHideEntryCard,
  sessionsOpenLatestForOutput,
  sessionsApplyMeta, sessionsGetEnterMode, sessionsSetEnterMode,
  sessionsGetHistoryMode, sessionsSetHistoryMode, sessionsGetList,
  sessionsOpenWorkspace, sessionsCloseOverlays, sessionsConfirm, sessionsMoveCurrent,
} from './sessions.js';

/** 两个布尔开关存在 localStorage 里，重启/换论文都保留 */
function readFlag(key, dflt = false) {
  try {
    const v = localStorage.getItem(key);
    return v === null ? dflt : v === '1';
  } catch { return dflt; }
}
function writeFlag(key, on) {
  try { localStorage.setItem(key, on ? '1' : '0'); } catch { /* 忽略 */ }
}

/** 等一帧。页面被隐藏（自动化 `--background` 窗口）时 rAF 不触发，用定时器兜底。 */
function nextFrame(ms = 120) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    requestAnimationFrame(finish);
    setTimeout(finish, ms);
  });
}

/** AI 区的分块定义。默认一个都不显示，用到哪块就自动出现，也可以手动增删。 */
const AI_BLOCKS = [
  { id: 'translate', title: tr("译文"), hint: tr("翻译选文、粘贴的文字或截图") },
  { id: 'chat', title: tr("问答"), hint: tr("围绕论文提问，或选中一段文字深入讨论") },
];


/** 只许待在右栏的面板（= PANEL_DEFS 里 dock:'right' 的那两个） */
const isRightPanel = (id) => PANEL_IDS_RIGHT.includes(id);
/** 右栏的结果区。参数 n 是历史遗留（曾经有第 2 栏），现恒为 1，保留签名以免改动 30+ 处调用点 */
const rightAreaEl = (_n) => document.getElementById('aiArea');
/** 右栏的 <aside>。参数 n 同上，恒为 1 */
const rightColEl = (_n) => document.getElementById('rightSide');
const rightColsWanted = () => 1;
/** 右栏面板的列归属：恒为第 1 栏（见上） */
const colOf = (_id) => 1;
let panelParkEl = null;
function panelPark() {
  if (!panelParkEl) panelParkEl = el('div', { id: 'panelPark', 'aria-hidden': 'true' });
  return panelParkEl;
}
/**
 * 面板节点此刻应该在哪个容器里：可见且右栏没被收起 → 结果区；否则 → 停放区。
 * 只有这一份可见的那个面板进结果区（一栏只开一个），其余一律停放。
 */
function dockedAreaFor(id) {
  const p = state.panels?.[id];
  if (!p || !isRightPanel(id)) return null;
  if (!p.visible) return panelPark();
  if (p.dock !== 'right') return panelPark();          // 模型被外部改坏时的兜底
  if (document.body.classList.contains('no-right')) return panelPark();
  return rightPanelInCol(1) === id ? rightAreaEl(1) : panelPark();
}
function rememberBodyScroll(id) {
  const box = state.blockMeta[id]?.body;
  // 只在还在文档里的时候读：节点一旦离开文档，scrollTop 会被浏览器归零，
  // 这时候读到的 0 会把真正的位置覆盖掉（R12 实测踩过：想要 794，存下来的是 0）。
  if (box && box.isConnected && box.clientHeight > 0) box.__prtScrollTop = box.scrollTop;
}
/** 重新挂回文档之后把滚动位置放回去（clientHeight 为 0 时读回也没用，所以要求它排过版） */
function applyBodyScroll(id) {
  const box = state.blockMeta[id]?.body;
  if (box && box.clientHeight > 0 && box.__prtScrollTop > 0) box.scrollTop = box.__prtScrollTop;
}
/** Reopen chat at the latest message. The translation list keeps its paper position. */
function scrollBodyToBottom(id) {
  if (id === 'translate') return;
  const box = state.blockMeta[id]?.body;
  if (!box || box.clientHeight <= 0) return;
  scrollToNewest(box);
}
/** 把节点搬进目标容器（同一个节点，内容与滚动位置都不动）；已经在里面就什么都不做 */
function parkRightPanel(id, target) {
  const node = state.blockEls[id];
  if (!node || !target) return;
  const parked = target === panelPark();
  // 停放态同时挂 hidden 属性：节点虽然脱离文档，但样式上也不该有任何显示机会
  //（写 CSS 的隐藏容器也挡不住 position:fixed 之类的历史残留，属性这一层是最后一道保险）。
  if (parked) node.setAttribute('hidden', '');
  else node.removeAttribute('hidden');
  if (node.parentElement === target) return;
  rememberBodyScroll(id);
  withPanelMove([node], () => target.append(node));
  // 同一帧内就把位置补回去：只靠 setPanelVisible 里那个 requestAnimationFrame 太晚 ——
  // 调用方（包括自动化套件）完全可能在下一帧之前就读 scrollTop，读到的会是 0。
  if (!parked) applyBodyScroll(id);
}



/** 六个面板的固定 id 与默认值：左栏文件/目录/笔记/参考文献，右栏译文/问答 */
const PANEL_DEFS = [
  { id: 'files', title: tr("文件"), dock: 'left' },
  { id: 'outline', title: tr("目录"), dock: 'left', visible: false },
  { id: 'notes', title: tr("笔记"), dock: 'left', visible: false },
  // 参考文献同理：默认只留图标入口；列表按需解析
  //（见 ensureRelationsBuilt），打开论文时不再后台跑全文引用抽取。
  // 老用户保存过 reader.panels 的展开状态仍按存档恢复（见 readPanelDescriptor），
  // 但会被 normalizeLeftPanels() 收敛成「只有一块可见」。
  { id: 'relations', title: tr("参考文献"), dock: 'left', visible: false, collapsed: true },
  { id: 'translate', title: tr("译文"), dock: 'right', visible: false },
  { id: 'chat', title: tr("问答"), dock: 'right', visible: false },
];
const PANEL_IDS = PANEL_DEFS.map((d) => d.id);
/** 右栏面板 id（顺序与旧 AI_BLOCKS 一致，兼容老 reader.ai 的 order 数组） */
const PANEL_IDS_RIGHT = PANEL_DEFS.filter((d) => d.dock === 'right').map((d) => d.id);
/**
 * 六个面板的默认描述符（每次现算一份新对象，别让调用方改到模板上）。
 * 注意是 function 而不是 const 箭头函数：state = { panels: loadPanels() } 在模块求值时就会跑到
 * 这里，那时 const 还在 TDZ 里，会直接抛 "Cannot access before initialization"。
 */
function defaultPanels() {
  return Object.fromEntries(PANEL_DEFS.map((d, i) => [d.id, {
    id: d.id, dock: d.dock, home: d.dock, order: i, visible: d.visible !== false,
    collapsed: d.collapsed === true, size: null,
  }]));
}

const panelTitle = (id) => (PANEL_DEFS.find((d) => d.id === id) || {}).title || id;
function panelEl(id) {
  if (PANEL_IDS_RIGHT.includes(id)) return state.blockEls?.[id] || null;
  return document.querySelector(`[data-panel="${id}"]`);
}
/** 收起时还剩标题栏的那个节点（左栏 .sec-head / 右栏 .ai-head / 文件块 .side-head）。
 * 文件面板本身就是 .side-head，不能只用 querySelector 查后代，否则它永远不会绑定拖拽。
 */
const panelHeadEl = (id) => {
  const root = panelEl(id);
  if (!root) return null;
  return root.matches?.('.side-head, .sec-head, .ai-head')
    ? root
    : root.querySelector('.side-head, .sec-head, .ai-head');
};

const PANEL_DOCKS = ['left', 'right', 'hidden'];

/** 读一份合法描述符：非法值全部回落到默认值，宁可用默认值也不能出 NaN / undefined */
function readPanelDescriptor(id, raw, fallback) {
  const dock = PANEL_DOCKS.includes(raw?.dock) ? raw.dock : fallback.dock;
  const size = Number(raw?.size);
  const home = PANEL_DOCKS.includes(raw?.home) ? raw.home : fallback.home;
  return {
    id,
    dock,
    home,
    order: Number.isFinite(raw?.order) ? raw.order : fallback.order,
    visible: typeof raw?.visible === 'boolean' ? raw.visible : fallback.visible,
    collapsed: typeof raw?.collapsed === 'boolean' ? raw.collapsed : fallback.collapsed,
    size: Number.isFinite(size) && size > 0 ? size : null,
  };
}

function loadPanels() {
  const panels = defaultPanels();
  let raw = null;
  try { raw = JSON.parse(localStorage.getItem('reader.panels') || 'null'); } catch { raw = null; }

  if (raw && typeof raw === 'object') {
    for (const id of PANEL_IDS) panels[id] = readPanelDescriptor(id, raw[id], panels[id]);
    return panels;
  }
  // 新 key 不存在：试着从老的 reader.ai 迁移
  let legacy = null;
  try { legacy = JSON.parse(localStorage.getItem('reader.ai') || 'null'); } catch { legacy = null; }
  if (!legacy || typeof legacy !== 'object') return panels;

  const applyLegacy = (src) => {
    if (!src || typeof src !== 'object') return;
    for (const id of PANEL_IDS_RIGHT) {
      if (typeof src.visible?.[id] === 'boolean') panels[id].visible = src.visible[id];
      const size = Number(src.size?.[id]);
      if (Number.isFinite(size) && size > 0) panels[id].size = size;
    }
    const rightOrder = (Array.isArray(src.order) ? src.order : []).filter((x) => PANEL_IDS_RIGHT.includes(x));
    if (!rightOrder.length) return;
    for (const id of PANEL_IDS_RIGHT) if (!rightOrder.includes(id)) rightOrder.push(id);
    rightOrder.forEach((id, i) => { panels[id].order = 4 + i; });   // 左栏 0..3，右栏接在后面
  };
  applyLegacy(legacy);
  // byDoc 覆盖：docId 优先取 ?open=（可能是 docId，也可能是文件名）、再取左栏列表里的当前项，
  // 都认不出来就留给 applyPanelMigration() 在 boot 后续（拿到服务端 lastDoc 之后）补一次
  const byDoc = legacy.byDoc && typeof legacy.byDoc === 'object' ? legacy.byDoc : null;
  const docId = byDoc ? resolvePanelDocId(byDoc) : '';
  if (docId && byDoc[docId]) applyLegacy(byDoc[docId]);
  else if (byDoc) state._aiMigrated = legacy;
  savePanels(panels);
  return panels;
}

function applyPanelMigration() {
  const legacy = state._aiMigrated;
  state._aiMigrated = null;
  if (!legacy || !state.panels) return false;
  const byDoc = legacy.byDoc && typeof legacy.byDoc === 'object' ? legacy.byDoc : null;
  const docId = byDoc ? resolvePanelDocId(byDoc) : '';
  const src = docId ? byDoc[docId] : null;
  if (!src || typeof src !== 'object') return false;
  let changed = false;
  for (const panel of PANEL_IDS_RIGHT) {
    const p = state.panels[panel];
    if (typeof src.visible?.[panel] === 'boolean' && p.visible !== src.visible[panel]) {
      p.visible = src.visible[panel];
      changed = true;
    }
    const size = Number(src.size?.[panel]);
    if (Number.isFinite(size) && size > 0 && p.size !== size) { p.size = size; changed = true; }
  }
  const rightOrder = (Array.isArray(src.order) ? src.order : []).filter((x) => PANEL_IDS_RIGHT.includes(x));
  for (const panel of PANEL_IDS_RIGHT) if (!rightOrder.includes(panel)) rightOrder.push(panel);
  if (rightOrder.length) {
    const base = Math.min(...PANEL_IDS_RIGHT.map((panel) => state.panels[panel].order));
    rightOrder.forEach((panel, i) => {
      if (state.panels[panel].order !== base + i) { state.panels[panel].order = base + i; changed = true; }
    });
  }
  if (changed) savePanels();
  return changed;
}

/** 找出 byDoc 里属于「当前这篇论文」的那一条（拿不到就返回空串） */
function resolvePanelDocId(byDoc) {
  const keys = Object.keys(byDoc);
  if (!keys.length) return '';
  let open = '';
  try { open = new URL(location.href).searchParams.get('open') || ''; } catch { /* 忽略 */ }
  const candidates = [
    open,
    serverState.lastDoc || '',
    state.doc?.docId || '',
    $$('#fileList li').find((li) => li.classList.contains('active'))?.dataset.id || '',
  ].filter(Boolean);
  for (const c of candidates) {
    if (byDoc[c]) return c;
    // ?open= 有时给的是文件名：按「去扩展名后的 slug」去配 docId（docId 形如 slug-xxxxxxxx）
    const slug = c.replace(/\.pdf$/i, '').toLowerCase();
    const hit = keys.find((k) => k.toLowerCase().startsWith(`${slug}-`));
    if (hit) return hit;
  }
  return '';
}

/** 写回 reader.panels（整份快照，不再按论文分叉）。
 *  别的窗口改了同一份存档时由 initPanelSync() 的 storage 监听收回来。 */
function savePanels(panels = state.panels) {
  try {
    localStorage.setItem('reader.panels', JSON.stringify(panels));
  } catch { /* 忽略 */ }
}

function applyPanelPatch(id, raw) {
  if (!PANEL_IDS.includes(id) || !raw || typeof raw !== 'object' || !state.panels?.[id]) return;
  state.panels[id] = { ...state.panels[id], ...raw, id };
  applyPanels();
  if (id === 'translate' || id === 'chat') fitBlockSizes();
}

function initPanelSync() {
  window.addEventListener('storage', (e) => {
    if (e.key !== storageKey('reader.panels') || !e.newValue) return;
    try {
      const panels = JSON.parse(e.newValue);
      if (panels && typeof panels === 'object') for (const id of PANEL_IDS) applyPanelPatch(id, panels[id]);
    } catch { /* 忽略损坏的旧存档 */ }
  });
}

/** 同一 dock 内按 order 排好的面板 id（order 相同时按注册表顺序，稳定排序） */
const panelsOfDock = (dock) => PANEL_IDS
  .filter((id) => state.panels[id].dock === dock)
  .sort((a, b) => (state.panels[a].order - state.panels[b].order) || (PANEL_IDS.indexOf(a) - PANEL_IDS.indexOf(b)));
const visiblePanelsOfDock = (dock) => (state.panels ? panelsOfDock(dock).filter((id) => state.panels[id].visible) : []);

/** 右栏「在右栏里」的全部面板（输入框上面那排「译文 / 问答」开关要用它） */
const rightPanelsAll = () => PANEL_IDS
  .filter((id) => state.panels[id].dock === 'right')
  .sort((a, b) => (state.panels[a].order - state.panels[b].order) || (PANEL_IDS.indexOf(a) - PANEL_IDS.indexOf(b)));

/** 右栏当前显示的面板签名（可见集合变了才重排右栏，见 applyPanels 的 ③） */
const rightPanelsSig = () => `${rightColsWanted()}|${PANEL_IDS_RIGHT.map((id) => `${id}#${colOf(id)}${state.panels[id].visible ? '1' : '0'}`).join(',')}`;

function applyPanels() {
  for (const id of PANEL_IDS) {
    const p = state.panels[id];
    const node = panelEl(id);
    if (!node) continue;
    node.dataset.panel = id;
    node.dataset.dock = p.dock;
    const panelHidden = !p.visible || p.dock === 'hidden';
    node.classList.toggle('hidden', panelHidden);
    // 文件面板的拖入区 / 文件列表是它的兄弟节点：只藏标题栏会留下半截侧栏
    if (id === 'files') for (const part of panelParts('files')) part.classList.toggle('hidden', panelHidden);
    node.classList.toggle('panel-collapsed', p.collapsed);
    if (p.collapsed) node.setAttribute('data-collapsed', '');
    else node.removeAttribute('data-collapsed');
    const head = panelHeadEl(id);
    if (head) head.setAttribute('aria-expanded', String(!p.collapsed));
  }

  // 左栏活动栏的高亮跟着「此刻真正显示的是哪一块」走（一次只开一个 → 高亮唯一）
  try { syncRailActive(); } catch { /* 活动栏还没装好（boot 早期）时忽略 */ }
  // 左栏没有任何可见面板时，不保留一整块只有背景色的空栏；活动栏仍作为入口
  document.body.classList.toggle('left-empty', visiblePanelsOfDock('left').length === 0);
  // 右栏同理：译文与问答都关掉以后，右栏收成右侧活动栏（图标仍在，点一下就能拉回来）
  document.body.classList.toggle('right-empty', visiblePanelsOfDock('right').length === 0);

  // ② 左栏按 order 重排。搬的是同一批节点，走 withPanelMove：滚动位置 / 焦点 / 输入内容一个都不丢
  //（面板头常常是当前有焦点的节点，被搬走时浏览器会 blur 它，搬完必须 focus 回去）
  const leftEl = $('#leftSide');
  if (leftEl) {
    const shownIds = panelsOfDock('left');
    const hiddenIds = PANEL_IDS.filter((id) => state.panels[id].dock === 'hidden');
    const parts = [...shownIds, ...hiddenIds].flatMap((id) => panelParts(id));
    if (parts.length) {
      withPanelMove(parts, () => {
        for (const id of shownIds) for (const part of panelParts(id)) leftEl.append(part);
        // dock='hidden' 的面板节点收进左栏待着：display:none 不占地方，重新显示时它还在文档里
        for (const id of hiddenIds) for (const part of panelParts(id)) leftEl.append(part);
      });
    }
  }

  // ③ 右栏：无条件走一遍。renderCol() 内部对「已经是对的那块」有短路，
  // 真正的 replaceChildren 只在换块 / 变空态时发生，所以不会把消息和滚动位置洗掉。
  state._aiVisibleSig = rightPanelsSig();
  renderCols();
}

/* 说明：applyPanels 走到这里就结束了。原来跟在后面的「④c 底部停靠区」「⑤ 顶栏 ▤ 小圆点」
   以及 applyBottomDock / ensureDockCell / ensureDockSplit / renderRightSlots 四个函数，
   都在批次一里随面板管理器与底部停靠区一起删除。 */

function togglePanelCollapsed(id) {
  const p = state.panels[id];
  p.collapsed = !p.collapsed;
  savePanels();
  applyPanels();
  // 折叠只是显示/隐藏，右栏块高度要重新夹一次（否则折叠那个块的高度还占着）
  if (p.dock === 'right') fitBlockSizes();
}

function setPanelVisible(id, on) {
  const p = state.panels[id];
  if (!p) return;
  const wasVisible = p.visible;
  p.visible = !!on;
  // 右栏两块只有「在右栏」这一种去向；左栏面板重新显示时从 hidden 回到左栏
  if (isRightPanel(id) && p.dock !== 'right') p.dock = 'right';
  if (!isRightPanel(id) && on && p.dock === 'hidden') p.dock = 'left';
  // 同一栏一次只放一块：右栏两块互斥（「一栏只开一个 + 底部标签切换」）
  if (on && isRightPanel(id)) {
    for (const other of PANEL_IDS_RIGHT) {
      if (other === id || !state.panels[other].visible) continue;
      if (state.panels[other].dock === 'right') state.panels[other].visible = false;
    }
  }
  // 左栏更严，而且更早：整个左栏一次只显示一块（用户口径 2026-10-03：
  //   「左侧应该也做成一次只能打开一个」）—— 打开哪一块，其余三块自动收起，
  //   但每块自己的折叠状态（p.collapsed）不动，那是另一回事。
  if (on && !isRightPanel(id) && p.dock === 'left') {
    for (const other of PANEL_IDS) {
      if (other === id || isRightPanel(other)) continue;
      if (state.panels[other].dock === 'left' && state.panels[other].visible) state.panels[other].visible = false;
    }
  }
  // 自动打开一个右栏面板 = 用户明确要这一侧，别让它被自动收起（2.1 的临时豁免）
  if (on && p.dock === 'right') sideIntent.pinned.right = true;
  // 隐藏是 display:none，滚动容器量不到高度、scrollTop 会归零：
  // 先把这一块 body 的滚动位置记下来，重新显示之后再放回去。
  if (!on && wasVisible) rememberBodyScroll(id);
  savePanels();
  applyPanels();
  applyResponsiveLayout();
  // 关闭左栏最后一个面板时同步收起整栏，保留活动栏作为明确的展开入口。
  if (!on && !isRightPanel(id) && visiblePanelsOfDock('left').length === 0
      && !document.body.classList.contains('no-left')) {
    setSideCollapsed('left', true);
  }
  if (on && !wasVisible) requestAnimationFrame(() => {
    applyBodyScroll(id);
    scrollBodyToBottom(id);
  });
}

/* ── 面板部件 ── */

function panelParts(id) {
  let node = panelEl(id);
  if (!node && PANEL_IDS_RIGHT.includes(id)) {
    ensureBlock(id);
    node = panelEl(id);
  }
  if (!node) return [];
  if (id !== 'files') return [node];
  return [node, $('#dropzone'), $('#fileList')].filter(Boolean);
}
/** 各条动效的时长（ms）——都在用户要求的 100–260ms 区间内 */
const ANIM = { flip: 200 };
const EASE = 'cubic-bezier(.2,.7,.3,1)';   // 短 ease-out，不做弹跳、不做长缓动

/** 用户要求减少动态效果吗（读不到就当 false；测试里可以用 page.emulateMediaFeatures 切） */
function prefersReducedMotion() {
  try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
}
const motionMs = (ms) => (prefersReducedMotion() ? 0 : ms);


function capturePanelMove(nodes) {
  const scrolls = [];
  const seen = new Set();
  const keep = (n) => {
    if (!n || seen.has(n)) return;
    seen.add(n);
    // 右栏的 .ai-body 有一个「离开文档时也不能丢」的位置（__prtScrollTop，见 rememberBodyScroll）：
    // 节点一旦脱离文档，n.scrollTop 已经是 0，照抄它就会把真正的位置覆盖成 0 —— 换栏时实测就丢在这儿。
    const top = n.__prtScrollTop > 0 ? n.__prtScrollTop : n.scrollTop;
    scrolls.push([n, top]);
  };
  const walk = (n) => { keep(n); for (const child of n.children) walk(child); };
  for (const n of nodes) {
    walk(n);
    for (let up = n.parentElement; up && up !== document.body; up = up.parentElement) keep(up);
  }
  const active = document.activeElement;
  const input = $('#chatInput');
  return {
    scrolls,
    active: active && active !== document.body && nodes.some((n) => n.contains(active)) ? active : null,
    input: input ? { value: input.value, start: input.selectionStart, end: input.selectionEnd,
      owner: composerOwner, revision: composerRevision } : null,
    msgCount: document.querySelectorAll('#aiArea .msg').length,
  };
}

/**
 * capturePanelMove() 的快照还原：滚动位置 / 焦点元素 / #chatInput 内容与光标。
 * 搬的还是同一批节点，所以这里能直接用元素引用，不需要任何选择器。
 */
function restorePanelMove(snap) {
  if (!snap) return;
  /** 把记下来的滚动位置放回去；返回「是不是已经全部对上了」 */
  const putScrolls = () => {
    let all = true;
    for (const [node, top] of snap.scrolls) {
      if (!node.isConnected) continue;
      if (node.scrollTop !== top) node.scrollTop = top;
      if (node.scrollTop !== top) all = false;    // 放不下时浏览器会夹住，这一趟没对上
    }
    return all;
  };
  const put = () => {
    putScrolls();
    if (snap.active && snap.active.isConnected && document.activeElement !== snap.active) {
      snap.active.focus?.({ preventScroll: true });
    }
    const input = $('#chatInput');
    if (input && snap.input && snap.input.owner === composerOwner && snap.input.revision === composerRevision
      && input.value !== snap.input.value) {
      input.value = snap.input.value;
      try { input.setSelectionRange(snap.input.start, snap.input.end); } catch { /* 忽略 */ }
    }
  };
  put();
  let stopped = false;
  const stop = () => { stopped = true; };
  const opts = { once: true, capture: true, passive: true };
  document.addEventListener('pointerdown', stop, opts);
  document.addEventListener('wheel', stop, opts);
  document.addEventListener('keydown', stop, { once: true, capture: true });
  let frames = 0;
  const tick = () => {
    if (stopped) return;
    for (const [node, top] of snap.scrolls) {
      if (node.isConnected && node.scrollTop < top) node.scrollTop = top;
    }
    frames += 1;
    if (frames < 40) requestAnimationFrame(tick);
    else {
      document.removeEventListener('pointerdown', stop, opts);
      document.removeEventListener('wheel', stop, opts);
      document.removeEventListener('keydown', stop, opts);
    }
  };
  requestAnimationFrame(tick);
  setTimeout(putScrolls, ANIM.flip + 60);
}

/**
 * 面板搬家的统一入口：先拍快照 → 执行搬动 → 还原位置与焦点。
 */
function withPanelMove(nodes, fn) {
  const snap = capturePanelMove(nodes);
  fn();
  restorePanelMove(snap);
  return snap;
}

/* ── 键盘：焦点在哪个面板上 ── */

/** 当前聚焦（或最近点过）的面板 id（现由 Esc / 快捷键路径复用） */
function currentPanelId() {
  const active = document.activeElement;
  const inPanel = active?.closest?.('[data-panel]')?.dataset?.panel;
  if (inPanel && state.panels?.[inPanel]) return inPanel;
  if (state._activePanel && state.panels?.[state._activePanel]) return state._activePanel;
  return '';
}

/** 面板头左侧的点开区域：Enter/Space 折叠展开、Alt+H 隐藏 */
function bindPanelHead(id, head) {
  head.tabIndex = 0;
  head.setAttribute('role', 'button');
  head.setAttribute('aria-expanded', String(!state.panels[id].collapsed));
  head.addEventListener('keydown', (e) => {
    // 这些组合由面板头自己处理：别让文档级快捷键再抢一次（比如 Alt+H 落到无修饰的 h）
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
      e.preventDefault();
      e.stopPropagation();
      togglePanelCollapsed(id);
      return;
    }
    if (e.altKey && e.key.toLowerCase() === 'h') {
      e.preventDefault();
      e.stopPropagation();
      setPanelVisible(id, false);
      toast(tr("已隐藏「{0}」", panelTitle(id)), '', 1600);
    }
  });
}

/**
 * 标题栏右侧的直接操作（VS Code 式）：常用动作直接摆在标题栏上；
 * 参数是 icons.js 的 id —— 图标本身不承担语义，title / aria-label 照旧给全。
 */
function panelIcon(iconId, title, onclick, extra) {
  return el('button', {
    type: 'button', class: `tbtn tiny panel-icon ${extra || ''}`.trim(), title,
    'aria-label': title,
    onclick: (e) => { e.stopPropagation(); onclick(); },
  }, iconEl(iconId));
}
/** 右栏两块只有「在右栏里 / 藏着」两种去向，左栏四块同理 —— 所以标题栏只留一个「隐藏」。
 *  再打开走左栏底部的图标坞（左栏面板）或右栏底部的「译文 / 问答」切换器。 */
function panelActions(id) {
  return el('div', { class: 'panel-actions' });
}

/* 左栏底部的小图标坞（连同 PANEL_DOCK_ICON / dockButton）已整体删除（2026-10）。
   用户口径：「A 只留最左边那条窄活动栏」+「那几个点不动……直接删掉就行」。
   左栏的面板入口现在只剩常驻的 `#railLeft`（`syncRailActive()` 负责高亮）。 */

function bindPanelToggleGestures(btn, id, { onClick = null } = {}) {
  btn.addEventListener('click', (e) => {
    if (onClick) onClick(e);
    else toggleDockPanel(id);
  });
  return btn;
}

/** 右栏「面板切换器」容器（恒为第 1 栏；参数保留以免改动调用点） */
const aiBarEl = (_n) => document.getElementById('aiBar');

/* 左栏图标坞（#panelDock / syncPanelDock / dockButton / PANEL_DOCK_ICON）
   已整体删除。
   左栏的面板入口现在只有常驻的 `#railLeft` 那一条，左右两侧不再各有一套图标。 */

/** 点图标：显示 / 收起（右栏「一栏只开一个」的互斥由 setPanelVisible 保证） */
function normalizeLeftPanels() {
  const vis = PANEL_IDS
    .filter((id) => !isRightPanel(id) && state.panels?.[id]?.dock === 'left' && state.panels[id].visible)
    .sort((a, b) => (state.panels[a].order - state.panels[b].order) || (PANEL_IDS.indexOf(a) - PANEL_IDS.indexOf(b)));
  if (vis.length <= 1) return false;
  for (const id of vis.slice(1)) state.panels[id].visible = false;
  return true;
}

function toggleDockPanel(id) {
  const p = state.panels[id];
  if (!p) return;
  if (p.visible) return;              // 已开 → 不做反应（不再关掉它）
  setPanelVisible(id, true);
  // 打开左栏图标坞里的「参考文献」= 按需整理的触发点
  if (id === 'relations') ensureRelationsBuilt();
}

/**
 * 六个面板统一走这一条渲染路径。
 * 左栏四块不重写内部结构：文件块用 .side-head 当标题栏，其余三块沿用 section.sec + .sec-head，
 * 只补 data-panel 与标题栏上的折叠 / 隐藏控件（内部所有 id 一个都没动）。
 */
function initPanels() {
  // 六个面板统一入模：先补上标题栏控件与折叠开关，再按注册表排一遍
  for (const d of PANEL_DEFS) ensurePanel(d.id, d);
  // 「最近碰过哪个面板」供快捷键用
  const rememberPanel = (e) => {
    const id = e.target?.closest?.('[data-panel]')?.dataset?.panel;
    if (id) state._activePanel = id;
  };
  document.addEventListener('pointerdown', rememberPanel, true);
  document.addEventListener('focusin', rememberPanel);
  applyPanels();
}

const DEFAULT_UI_STYLE = Object.freeze({
  theme: 'glass', density: 'standard', fontSize: 17, lineHeight: 1.72,
  codeSize: 12, maxWidth: 916, opacity: 1,
  glassTransparency: 16, glassSurfaceTransparency: 100, glassFrost: 48, glassRadius: 28,
  glassBrightness: 0, glassTone: 1, glassShadow: 100, glassCrystal: 100, appearanceVersion: 4,
  glassCardMode: 'liquid', glassCardTransparency: 35, glassCardBlur: 11.4, glassCardRefraction: 99,
  nightSaturation: 65, nightBrightness: 95, motion: true,
  // PDF 纸张默认跟随阅读器的暖色纸面；设置里可切换为纯白。
  paper: 'tint',
  // 界面尺度：uiFontSize = 界面字号 px（--ui-fs），controlSize = 控件大小 %（--ctl-scale）。
  // 这两个和上面的 fontSize（阅读/结果字号 --ai-fs）是互相独立的三套刻度。
  uiFontSize: 13.5, controlSize: 100, homeZoom: 140, agentZoom: 100,
  showPage: true, showQuote: true, showSources: false,
  useFullText: true, useWeb: true,
  zoomSpeed: 1,
  // 引用显示：inline = 页码留在句中（默认）；paragraph / section = 收进段落或小节末尾的来源行。
  citationDisplay: 'inline',
});
let uiStyle = { ...DEFAULT_UI_STYLE };
const CITATION_DISPLAY_MODES = ['inline', 'paragraph', 'section'];
const citationDisplayMode = () => (CITATION_DISPLAY_MODES.includes(uiStyle.citationDisplay) ? uiStyle.citationDisplay : 'inline');

const GLASS_CONTROLS = Object.freeze({
  glassTransparency: { id: 'uiGlassTransparency', min: 0, max: 100, unit: '%' },
  glassSurfaceTransparency: { id: 'uiGlassSurfaceTransparency', min: 0, max: 100, unit: '%' },
  glassFrost: { id: 'uiGlassFrost', min: 0, max: 48, unit: 'px' },
  glassRadius: { id: 'uiGlassRadius', min: 0, max: 32, unit: 'px' },
  glassBrightness: { id: 'uiGlassBrightness', min: 0, max: 100, unit: '%' },
  glassTone: { id: 'uiGlassTone', min: 0, max: 100, unit: '%' },
  glassShadow: { id: 'uiGlassShadow', min: 0, max: 100, unit: '%' },
  glassCrystal: { id: 'uiGlassCrystal', min: 0, max: 100, unit: '%' },
  glassCardTransparency: { id: 'uiGlassCardTransparency', min: 15, max: 85, unit: '%' },
  glassCardBlur: { id: 'uiGlassCardBlur', min: 0, max: 28, unit: 'px' },
  glassCardRefraction: { id: 'uiGlassCardRefraction', min: 0, max: 100, unit: '%' },
  nightSaturation: { id: 'uiNightSaturation', min: 0, max: 100, unit: '%' },
  nightBrightness: { id: 'uiNightBrightness', min: 65, max: 100, unit: '%' },
});

const READ_FS_MIN = 12;
const READ_FS_MAX = 30;

const TEXT_COL_MIN = 320;
const TEXT_COL_MAX = 1600;

/** 界面字号：老存档（localStorage reader.ui）里没有这个字段时回落默认值，不能变 NaN。
 *  设置里是四档（小 / 标准 / 大 / 特大），范围 12–20px；只走 --ui-fs-app，不碰 PDF 渲染比例。 */
const UI_FS_MIN = 12;
const UI_FS_MAX = 20;
const UI_FS_STEPS = [12, 13.5, 16, 19];
const uiFontSizePx = (v) => clamp(Number(v) || DEFAULT_UI_STYLE.uiFontSize, UI_FS_MIN, UI_FS_MAX);
/** 存档里的任意值对回最近的一档，老存档（13.5 以外的数）也能让 select 显示正确的档位 */
const nearestUiFontStep = (v) => UI_FS_STEPS.reduce((best, step) =>
  Math.abs(step - uiFontSizePx(v)) < Math.abs(best - uiFontSizePx(v)) ? step : best, UI_FS_STEPS[0]);
/** 控件大小：存档里是百分比（80–130），CSS 里是缩放系数（0.8–1.3） */
const ctlScaleOf = (v) => clamp(Number(v) || DEFAULT_UI_STYLE.controlSize, 80, 130) / 100;

const composerDrafts = createComposerDraftStore();
const draftPersistence = createDraftPersistence({ windowId });
const composerDraftStates = new Map();
let composerOwner = null;
let composerRevision = 0;
// 折叠输入框（Gemini 风格药丸）：初始化在 initComposer 里
let composerCollapse = null;
const translationBatches = new Map();
let activeTranslationBatch = null;
let agentWorkspace = null;
let agentReadingCoverRequest = null;
let agentSessionOverride = null;
let agentFolderOverride = null;
let agentPaperOverride = '';
// Opening reading material must not silently move the conversation that opened it.
let agentPinnedOwner = null;
// Each workspace can temporarily display a conversation stored under another owner.
const historySessionOwners = new Map();
let agentWorkspaceView = 'closed';
let verrePanel;
let agentLandingActive = false;
// Library temporarily hides the workspace; only an explicit New conversation
// action replaces its current conversation with a fresh landing.
let agentGlobalLanding = null;
let agentNavigationBusy = false;
let conversationMoveBusy = false;
let pendingMainView = null;
let mainViewDrain = null;
let activeMainView = null;
let moveTargetNavigation = '';
let agentHandoff = null;
let agentName = '';
const effectiveSessionScopeMode = () => agentSessionOverride || readSessionScopeMode();
const hasChatScope = () => !!state.doc || !!agentSessionOverride || effectiveSessionScopeMode() === 'global';
const sessionFolderPath = () => agentFolderOverride ?? currentFolderPath();
function chatReadingPaper() {
  const paper = state.doc;
  if (!paper || agentWorkspaceView !== 'full') return paper;
  const mode = effectiveSessionScopeMode();
  if (mode === 'global') return null;
  if (agentPinnedOwner) return paper;
  if (mode === 'paper') return paper.docId === sessionScopeKey() ? paper : null;
  return (paper.folder || String(paper.path || '').split('/').slice(0, -1).join('/')) === sessionFolderPath() ? paper : null;
}

const state = {
  doc: null,
  viewerDocId: null,
  // 响应式布局：窗口太窄导致的自动收起。只在内存里，绝不写进 reader.ui
  //（reader.ui.noLeft/noRight 是用户意图，两者混在一起会导致「窄窗用过一次就永久收起」）
  autoCollapse: { left: false, right: false },
  papers: [],
  folders: [],          // 文件夹树：{name,path,count}（服务端返回）
  folderOpen: new Set(), // 展开的文件夹 path 集合（localStorage 持久化）
  selection: null,
  quote: null,          // 对话引用 {page, text}
  _dragSelecting: false,   // 正在正文里拖选（用于「松手在窗口外」的兜底）
  _downAt: null,           // 这次按下的坐标，用来区分「单击」和「拖选」
  history: [],          // 已完成的问答与解释，包含各轮阅读对象
  sessionEntries: [],
  highlights: [],
  cache: new Map(),     // 翻译缓存
  abort: null,
  abortReason: '',
  busy: false,
  search: { hits: [], idx: 0, query: '' },
  jumpHistory: new Map(), // docId -> [{ scrollTop, scale }]
  activeSendScope: '',
  /* 发送框当前范围（四选项之一，2026-10 第 2 步）：只对下一次发送生效，之后沿用。
     初始值由设置页的「默认发送范围」偏好决定（syncScopePrefs → rangeFromPrefs）。 */
  scopeRange: 'paper-web',
  /* 发送框当前范围（四选项之一，2026-10 第 2 步）：只对下一次发送生效，之后沿用。
     初始值由设置页的「默认发送范围」偏好决定（syncScopePrefs → rangeFromPrefs）。 */
  scopeRange: 'paper-web',
  // 统一面板注册表（左栏四块 + 右栏两块）：见「面板注册表」一节。
  // 右栏两块的高度（px）就存在各自的 size 里，缺省=自适应平分。
  // 真正的值在 boot() 第一步由 loadPanels() 装进来（那时才拿得到当前论文，迁移要用）。
  panels: null,
  // 阶段 2.2b：浮窗动效日志（自动化探针逐条核对时长 / 缓动用的原始证据）、
  // 「最近碰过的面板」（Esc、Ctrl+Alt+←/→ 作用在它身上）、浮窗层叠序号。
  _panelAnimLog: [],
  _activePanel: '',
  _floatZ: 0,
  attachments: [],      // 待发送的附件：{id,kind:'text'|'image',page,text?,dataUrl?,w?,h?,label?}
  blockEls: {},
  blockMeta: {},
  splitEls: {},
  dragBlock: null,
  useFullText: DEFAULT_UI_STYLE.useFullText,
  useWeb: DEFAULT_UI_STYLE.useWeb,
  docText: null,
  docTextDoc: null,
  docDigest: null,
  /* 页型扫描结果（文本页 / 扫描页 / 图表页）：打开论文后后台算一次，按文件指纹缓存 */
  docProfile: null,
  docProfileDoc: null,
  docProfilePromise: null,
  /* 扫描件的「图片阅读索引」：逐页转写后拼成的文本，教学能力当全文用（按指纹缓存在 localStorage） */
  scanDigest: null,
  scanDigestDoc: null,
  scanDigestPromise: null,
  scanNoticeShown: {},
  /* 记忆：会话滚动摘要（compaction）/ 本论文之前的讨论 / 用户手写的长期记忆（在 Settings.data） */
  sessionSummary: '',
  summaryCovered: 0,
  paperMemory: '',
  lastSources: [],
  // 参考文献：本文的参考文献列表（按需解析，见 ensureRelationsBuilt）
  refs: [],
  refsDoc: null,
  refsParsing: null,
  relGen: 0,
  refsSeq: 0,
  /** 阶段 3：列表视图（搜索 / 筛选 / 排序 / 分组折叠）—— 只存内存，切论文重置，不写 localStorage */
  relView: { q: '', filter: 'all', sort: 'num', fold: { lib: false, pdf: false, todo: false, cited: false } },
  /** 关系面板顶部那一行的临时进度（解析 / 扫描 / 批量查询），单独存一份免得被重绘覆盖 */
  relHint: '',
  /** 正文引用卡片 [n] 当前在看哪一条：{ n, ref } */
  cite: null,
  // 论文操作：结果按 docId:opId 缓存（用缓存就不再花钱）；opsDone 只用于菜单里标「已生成」
  opsCache: new Map(),
  opsDone: {},
  opsDoc: null,
  // B 线 P3：会话文件里读到的条目缓存（按文档；热切换时随视图停放/恢复），以及它属于哪篇文档
  _fileEntries: [],
  _fileDocId: '',
  /** 当前文件夹（一次只处理一个文件夹；文件可跨文件夹转移） */
  currentFolder: '',
  /** 这个文件夹是否已被「完全关闭」（回到首页/所有标签关闭）→ 再进来默认新会话 */
  folderClosed: false,
  teaching: { walk: null, current: null },
  teachingCache: new Map(),
  /** 左栏文件多选（批量删除 / 批量移动）；存相对路径，仅 PDF，不含文件夹 */
  fileSel: new Set(),
  fileSelAnchor: null,
};

let viewer = null;
/** PDF 自带链接 / 图片看大图 / 回答里的图片（见 pdf-link-actions.js） */
let pdfLinkActions = null;
const entityNotes = createEntityNotes({ changed: doc => notifySessionSaved({ kind: 'notes', docId: doc.docId, paperId: doc.paperId }) });
let integrationWindow = null;
let codexSettings = null;
let integrationStatus = null;
const conversationConnections = new Map();
const conversationConnectionReads = new Set();
/** Codex turns running in this window, by conversationId: relayed app tools publish
 * discovery cards into that answer and honour its web-search setting. */
const activeCodexTurns = new Map();
let appTools = null;

/** Runtime events re-arrive under new seqs: reasoning is replaced per item, plan as a whole. */
function mergeCodexEvent(list, event) {
  const events = Array.isArray(list) ? list : [];
  if (!event || !CODEX_TIMELINE_TYPES.has(event.type)) return events;
  let next = events;
  if (event.type === 'reasoning') next = events.filter(row => !(row.type === 'reasoning' && row.data?.itemId === event.data?.itemId));
  else if (event.type === 'plan') next = events.filter(row => row.type !== 'plan');
  else if (Number.isSafeInteger(event.seq) && events.some(row => row.seq === event.seq && row.runId === event.runId)) return events;
  next = [...next, event];
  return next.length > 64 ? next.slice(-64) : next;
}
const mergeCodexEvents = (events = []) => (Array.isArray(events) ? events : []).reduce(mergeCodexEvent, []);

/** Pages Codex actually read (progress summaries), per paperId, across the given answers. */
function codexReadPages(records) {
  const read = new Map();
  const add = (paperId, page) => {
    if (typeof paperId !== 'string' || !paperId || !Number.isSafeInteger(page) || page < 1) return;
    if (!read.has(paperId)) read.set(paperId, new Set());
    read.get(paperId).add(page);
  };
  for (const record of records) {
    for (const event of record?.codex?.events || []) {
      if (event?.type !== 'progress' || event.data?.status !== 'completed') continue;
      for (const row of Array.isArray(event.data.summary?.pages) ? event.data.summary.pages : []) add(row?.paperId, row?.pdfPage);
      const receipt = event.data.receipt;
      if (receipt?.evidenceId) add(receipt.paperId, receipt.pdfPage);
    }
  }
  return read;
}

/** Web sources of a Codex answer: its markdown links, titled from the web-search results. */
function codexSources(text, events = []) {
  const searched = [];
  for (const event of events) {
    if (event?.type !== 'progress' || !Array.isArray(event.data?.summary?.sources)) continue;
    for (const row of event.data.summary.sources) if (typeof row?.url === 'string') searched.push(row);
  }
  const linked = [...String(text || '').matchAll(/\[([^\]\n]{1,300})\]\((https?:\/\/[^\s)]+)\)/g)].map(m => ({ title: m[1], url: m[2] }));
  const out = [], seen = new Set();
  for (const row of linked.length ? linked : searched) {
    if (!/^https?:\/\//i.test(row.url) || seen.has(row.url)) continue;
    seen.add(row.url);
    const known = searched.find(item => item.url === row.url);
    out.push({ title: String(known?.title || row.title || row.url).slice(0, 300), url: row.url, snippet: '' });
    if (out.length >= 8) break;
  }
  return out;
}

const citationPaperByKey = key => (state.papers || []).find(paper => (paper.paperId || paper.docId) === key) || null;
/**
 * Citation audit for a Codex answer. Paper citations 〔《paperId》p.N‖quote〕 are
 * checked against the pages Codex read in this conversation; short 〔p.N〕 refs
 * against the reader's own paper. Quotes are matched in the real PDF text.
 */
async function auditCodexAnswer(text, { readPages = new Map(), paperId = '', reader = null, signal } = {}) {
  const pageText = async (paper, n) => (await paperAccess.readPage(paper.url, n, { signal, timeoutMs: 10000 })).text;
  const papers = await validatePaperCitations(text, {
    resolvePaper: name => { const matches = matchingCitationPapers(name); return matches.length === 1 ? matches[0].paperId || matches[0].docId : null; },
    availablePages: readPages,
    totalPagesFor: async key => { const paper = citationPaperByKey(key); return paper?.url ? (await paperAccess.info(paper.url, { signal, timeoutMs: 10000 })).numPages : 0; },
    pageTextFor: async (key, n) => { const paper = citationPaperByKey(key); return paper?.url ? pageText(paper, n) : ''; },
  });
  const own = paperId ? citationPaperByKey(paperId) : null;
  const plain = await validateCitations(text, {
    totalPages: Number(reader?.numPages) || 0,
    // Short refs belong to the open paper; with no recorded reads only the quote text is checked.
    availablePages: paperId && readPages.get(paperId)?.size ? [...readPages.get(paperId)] : null,
    pageTextFor: own?.url ? n => pageText(own, n) : null,
  });
  return { papers, plain };
}
const compactPlan = plan => [...(plan instanceof Map ? plan : new Map())].slice(0, 200).map(([key, item]) => [String(key).slice(0, 600), item.level]);
const expandPlan = rows => new Map((Array.isArray(rows) ? rows : []).filter(row => Array.isArray(row) && typeof row[0] === 'string')
  .map(([key, level]) => [key, { level }]));
/** Restored Codex answers render with the verification decisions saved at completion. */
function codexRenderJob(record) {
  const audit = record?.codex?.audit;
  return audit ? { citationPlan: expandPlan(audit.refs), paperCitationPlan: expandPlan(audit.papers), reader: null } : null;
}
function renderCodexBody(entry, record) {
  const previous = renderingChatJob;
  renderingChatJob = entry.root.__chatJob?.paperCitationPlan ? entry.root.__chatJob : codexRenderJob(record);
  try { updateRenderedContent(entry.body, renderAnswerHTML(record.text || '')); } finally { renderingChatJob = previous; }
}
/** Short profile/teaching preferences for the Codex turn text (empty when none exist). */
function codexPreferences(job, pending) {
  const profile = askProfileBlock('', pending.question, { docId: pending.docId || '', paperMemory: '', summary: '', memoryWrite: job.memoryWrite || '' });
  return [profile, job.teaching].filter(Boolean).join('\n').replace(/\n{2,}/g, '\n').trim();
}
/** In-app Codex turns respect the conversation's 联网 switch; external agents decide for themselves. */
function codexWebAllowed(access) {
  if (access?.internal !== true || !access.conversationId) return true;
  const turn = activeCodexTurns.get(access.conversationId);
  if (turn) return turn.web !== false;
  const records = [...state.sessionEntries, ...[...chatViews.values()].flatMap(view => view.entries || [])];
  const last = records.filter(row => row?.codex?.conversationId === access.conversationId && row.codex.web).at(-1);
  return last ? last.codex.web !== 'off' : true;
}

function rememberConversationConnection(scope, sid, value) {
  const key = chatOwnerKey(scope, sid);
  conversationConnections.delete(key);
  conversationConnections.set(key, value);
  if (conversationConnections.size > 100) conversationConnections.delete(conversationConnections.keys().next().value);
  return value;
}

async function currentCodexConversation() {
  const scope = sessionScopeKey(), sid = activeSidFor(state.doc?.docId);
  const info = await getCodexConversation(scope, sid);
  if (info.revision === 0 && state.sessionEntries.some(row => row.block === 'chat' && row.text)
    && !state.sessionEntries.some(row => row.codex)) info.provider = 'local';
  const events = info.provider === 'codex' ? await codexCall('events', { conversationId: info.id }) : null;
  return rememberConversationConnection(scope, sid, { ...info, scopeLocked: !!events?.run,
    busy: chatJobs.has(chatOwnerKey(scope, sid)) || ['queued', 'starting', 'running', 'cancelling'].includes(events?.run?.status) });
}

async function prepareConversationConnection(scope, sid, paperId, legacy) {
  let info = await getCodexConversation(scope, sid);
  if (info.revision === 0) {
    try {
      const provider = legacy ? 'local' : info.provider;
      // New Codex conversations use the whole library; an older session that already has local answers stays local.
      const paperIds = provider === 'codex' ? (info.paperIds === '*' ? '*' : paperId ? [paperId] : []) : [];
      const configured = await integrationRequest('conversation', { action: 'configure', conversationId: info.id,
        provider, model: info.model || '', paperIds, expectedRevision: 0, remember: false });
      info = { ...configured, id: info.id };
    } catch (error) {
      if (error.code !== 'REVISION_CONFLICT') throw error;
      info = await getCodexConversation(scope, sid);
    }
  }
  return rememberConversationConnection(scope, sid, info);
}

function renderCodexReceipts(entry, events = []) {
  entry.root.querySelector('.codex-receipts')?.remove();
  // Page reads appear in the timeline with their own page buttons; keep write/window receipts here.
  const receipts = events.map(event => event.data?.result || event.data?.receipt || event.data?.evidence)
    .filter(receipt => receipt && !(receipt.evidenceId && !receipt.operationId));
  if (!receipts.length) return;
  const box = el('div', { class: 'codex-receipts' });
  const seen = new Set();
  for (const receipt of receipts) {
    const id = receipt.operationId || receipt.evidenceId || receipt.commandId;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label = receipt.operationId ? (receipt.status === 'applied' ? tr('已保存，收到操作回执') : tr('操作状态：{0}', receipt.status))
      : receipt.evidenceId ? tr('已读取 PDF 第 {0} 页', receipt.pdfPage || '—') : tr('窗口操作：{0}', receipt.status);
    const row = el('div', { class: 'codex-receipt', text: label, title: id });
    if (receipt.paperId && receipt.pdfPage) row.append(el('button', { type: 'button', text: tr('查看来源'), onclick: async () => {
      try {
        const paper = await integrationCall('prt_get_paper', { paperId: receipt.paperId, documentRevision: receipt.documentRevision });
        await refreshPaperList(); const listed = state.papers.find(item => item.paperId === paper.paperId);
        if (!listed || listed.documentRevision !== paper.documentRevision) throw new Error(tr('资料版本已改变'));
        await openDoc(listed);
        if (state.doc?.paperId === paper.paperId && state.doc.documentRevision === paper.documentRevision) {
          await jumpToPageWithHistory(receipt.pdfPage, { smooth: false });
        }
      } catch (error) { toast(error?.message || tr('操作失败，请重试。'), 'err'); }
    } }));
    box.append(row);
  }
  if (box.childNodes.length) entry.root.append(box);
}

function restoreCodexTask(entry, record) {
  const codex = record.codex;
  if (!codex?.conversationId || (!codex.runId && !codex.requestId)) return;
  codex.events = mergeCodexEvents(codex.events);
  const wasActive = ['queued', 'starting', 'running', 'cancelling'].includes(codex.status);
  renderCodexTimeline(entry.root, codex.events, { running: wasActive });
  if (record.text) renderCodexBody(entry, record);
  renderCodexReceipts(entry, codex.events);
  const status = el('div', { class: 'codex-task-status', role: 'status' });
  const label = el('span'); status.append(label); entry.root.append(status);
  const owner = { ...captureSessionOwner(), folder: sessionStorageFolderPath() };
  const key = chatOwnerKey(owner.scope, owner.sid);
  const current = () => !entry.root.__deleted && entry.root.__sessionRecord === record && !deletedChatKeys.has(key)
    && (state.sessionEntries.includes(record) || chatViews.get(key)?.entries.includes(record));
  let stopped = false, failedPolls = 0;
  const refresh = async () => {
    if (stopped || !current()) return;
    try {
      const latest = await codexCall('events', { conversationId: codex.conversationId,
        ...(codex.runId ? { runId: codex.runId } : { requestId: codex.requestId }) });
      if (!current()) return;
      failedPolls = 0;
      if (!codex.runId && latest.run?.requestId === codex.requestId) codex.runId = latest.run.runId;
      if (!codex.runId && !latest.deleted) {
        stopped = true;
        label.textContent = tr('尚未确认这次请求是否提交；检查状态不会重新发送。');
        status.querySelector('button')?.remove();
        status.append(el('button', { type: 'button', text: tr('检查任务状态'), onclick: () => { stopped = false; void refresh(); } }));
        return;
      }
      if (latest.deleted || latest.run?.runId !== codex.runId) { stopped = true; status.remove(); return; }
      const run = latest.run, active = ['queued', 'starting', 'running', 'cancelling'].includes(run.status);
      label.textContent = active ? tr('Codex 任务仍在进行') : run.status === 'interrupted' ? tr('任务已中断，可在输入框继续追问')
        : run.status === 'completed' ? tr('Codex 任务已完成') : codexRunError(run);
      const output = typeof run.output === 'string' ? run.output : record.text;
      const events = mergeCodexEvents([...codex.events, ...(latest.events || [])]);
      const eventsChanged = JSON.stringify(events.map(row => [row.seq, row.type])) !== JSON.stringify(codex.events.map(row => [row.seq, row.type]));
      if (record.text !== output || codex.status !== run.status || eventsChanged) {
        const finishing = !active && (codex.status !== run.status || !codex.audit) && run.status === 'completed';
        record.text = output || ''; codex.status = run.status; codex.events = events;
        record.status = active ? 'pending' : run.status === 'completed' ? 'complete' : 'stopped';
        if (finishing) {
          // A turn that finished while this window was closed gets the same audit as a live one.
          const records = [...(state.sessionEntries.includes(record) ? state.sessionEntries : chatViews.get(key)?.entries || [])]
            .filter(row => row.codex?.conversationId === codex.conversationId);
          const audit = await auditCodexAnswer(record.text, { readPages: codexReadPages(records), paperId: record.docId && citationPaperByKey(record.docId)?.paperId || '' }).catch(() => null);
          if (!current()) return;
          codex.audit = { refs: compactPlan(audit?.plain.plan), papers: compactPlan(audit?.papers.plan) };
        }
        renderCodexTimeline(entry.root, codex.events, { running: active });
        renderCodexBody(entry, record);
        if (!active && record.text) finishEntry(entry, record.text, { status: record.status === 'complete' ? 'complete' : 'stopped',
          sources: codexSources(record.text, codex.events), basis: record.basis || tr('本次由 Codex 回答'), restore: true,
          retryLabel: tr('继续会话'), onRetry: () => { $('#chatInput').focus(); } });
        if (!active) record.sources = codexSources(record.text, codex.events);
        renderCodexReceipts(entry, codex.events);
        if (currentChatKey() === key && state.sessionEntries.includes(record)) persistSession();
        else {
          const view = chatViews.get(key);
          if (view?.entries.includes(record)) await saveChatJob({ ...owner, key, view, finished: !active });
        }
      }
      status.querySelector('button')?.remove();
      if (active) status.append(el('button', { type: 'button', text: tr('停止'), onclick: async () => {
        await codexCall('cancel', { conversationId: codex.conversationId, runId: codex.runId });
        label.textContent = tr('正在停止…');
      } }));
      if (!active) stopped = true;
    } catch {
      if (!current()) return;
      label.textContent = tr('暂时无法确认任务状态，请稍后查看');
      if (++failedPolls >= 8) {
        stopped = true;
        status.querySelector('button')?.remove();
        status.append(el('button', { type: 'button', text: tr('检查任务状态'), onclick: () => {
          stopped = false; failedPolls = 0; void refresh();
        } }));
      }
    }
    if (!stopped) setTimeout(refresh, 2000);
  };
  void refresh();
}

async function chooseCodexClose(signal) {
  if (!desktopWindows) return 'stop';
  const status = await codexCall('status');
  if (!status.activeSessions) return 'stop';
  return new Promise((resolve, reject) => {
    const mask = el('div', { class: 'modal' });
    const box = el('div', { class: 'modal-box', role: 'dialog', 'aria-modal': 'true', 'aria-label': tr('关闭时如何处理 Codex 任务') });
    const finish = value => { signal?.removeEventListener('abort', abort); mask.remove(); resolve(value); };
    const abort = () => { mask.remove(); reject(new DOMException('Close cancelled', 'AbortError')); };
    box.append(el('div', { class: 'modal-head', text: tr('Codex 任务还在进行') }),
      el('p', { text: tr('后台继续会关闭阅读窗口，保留任务；再次打开 prt 可查看结果。') }),
      el('button', { type: 'button', text: tr('后台继续'), onclick: () => finish('background') }),
      el('button', { type: 'button', text: tr('停止任务并关闭'), onclick: () => finish('stop') }),
      el('button', { type: 'button', text: tr('取消关闭'), onclick: () => finish('cancel') }));
    mask.append(box); document.body.append(mask); signal?.addEventListener('abort', abort, { once: true });
    box.querySelector('button')?.focus();
  });
}

async function initIntegration() {
  integrationStatus = await integrationCall('status');
  const worker = await integrationRequest('worker/bootstrap');
  if (!worker.native) {
    const frame = document.createElement('iframe');
    frame.hidden = true; frame.title = 'prt PDF service'; frame.referrerPolicy = 'no-referrer';
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    frame.src = worker.url; document.body.append(frame);
  }
  const displayed = () => {
    const doc = state.doc;
    const visible = !!doc && state.viewerDocId === doc.docId && !!viewer?.pdf && document.body.classList.contains('reading');
    const selected = visible && state.selection?.docId === doc.docId && state.selection.source !== 'right' ? state.selection : null;
    const selectionText = selected?.textByPage?.[selected.page] || (selected?.endPage === selected?.page || !selected?.endPage ? selected?.cleanText || selected?.text : '');
    const selection = selectionText && Number.isInteger(selected.page) && selected.page > 0
      ? { text: [...selectionText].slice(0, 2000).join(''), pdfPage: selected.page,
        rects: (selected.rectsByPage?.[selected.page] || selected.rects || []).slice(0, 128).map(({ x, y, w, h }) => ({ x, y, w, h })) } : null;
    return { tabId: visible ? doc.paperId || doc.docId : null, paperId: visible ? doc.paperId : null,
      documentRevision: visible ? doc.documentRevision : null, pdfPage: visible ? viewer.current : 0, navigationEpoch: documentViewSeq, selection };
  };
  appTools = createAppToolExecutor({
    getPapers: () => state.papers,
    getFolders: () => state.folders,
    refreshPapers: async () => { await refreshPaperList(); if (!document.body.classList.contains('reading')) renderHome({ navigation: false }); },
    webSearch: (query, signal) => webSearch(query, signal),
    discoverPapers: (query, keywords, options) => discoverPapersForQuery(query, keywords, {
      ...options, timeBudgetMs: Number(window.__agentTestLimits?.discoveryBudgetMs) || 25000 }),
    publishDiscovery: (result, { conversationId, internal }) => {
      // Only the in-app turn that made the call gets the cards; external agents have no answer entry here.
      const turn = internal && conversationId ? activeCodexTurns.get(conversationId) : null;
      if (turn && !turn.job.discarded && !turn.entry.root.__deleted) publishPaperDiscovery(turn.entry, result);
    },
    searchLibraryPages: (query, scope, options) => searchLibraryPages(query, scope, options),
    searchInPaper: (paper, query, { signal, maxHits }) => paperAccess.search(paper.url, query, { signal, timeBudgetMs: 30000, maxHits,
      matchPage: row => pageHitsInPaper(paper, { pages: [row] }, query, maxHits) }),
    readPages: async (paper, pages, { signal }) => {
      const info = await paperAccess.info(paper.url, { signal, timeoutMs: 30000 });
      const wanted = pages.filter(n => n <= info.numPages);
      if (!wanted.length) return { numPages: info.numPages, pages: [] };
      return paperAccess.readPages(paper.url, { pages: wanted, signal, timeoutMs: 60000 });
    },
    readOutline: async (paper, { signal }) => {
      // Outline needs the PDF.js document itself; it is opened read-only and released at once.
      const lib = await runWithDeadline(() => initPdfjs(), { signal, timeoutMs: 10000 });
      const task = lib.getDocument({ url: paper.url, cMapUrl: '/vendor/cmaps/', cMapPacked: true, standardFontDataUrl: '/vendor/standard_fonts/',
        wasmUrl: '/vendor/wasm/', useSystemFonts: true, isEvalSupported: false, disableAutoFetch: true, disableStream: true });
      try {
        return await runWithDeadline(async () => {
          const pdf = await task.promise;
          const outline = await PdfViewer.prototype.getOutline.call({ pdf });
          return { pageCount: pdf.numPages, outline: outline.map(row => ({ title: row.title, pdfPage: row.page, level: row.level })) };
        }, { signal, timeoutMs: 30000 });
      } finally { await disposePdfDocument(task); }
    },
    getSelection: () => {
      const view = displayed(), selection = view.selection;
      if (!selection?.text || !view.paperId) return null;
      return { paperId: view.paperId, title: state.doc?.name || '', pdfPage: selection.pdfPage, text: selection.text };
    },
    readMemory: async topic => createAgentRuntime({ docId: '', question: topic, chatJob: null, reading: null }).readMemory(topic),
    createFolder: (name, parent) => createLibraryFolder(name, parent),
    movePaper: async (from, to) => { await organizePaperMove({ from, to }); },
    webAllowed: access => codexWebAllowed(access),
  });
  integrationWindow = createIntegrationWindow({ windowId, getContext: displayed, call: integrationRequest,
    executeAppTool: appCall => appTools.execute(appCall),
    getPaper: (paperId, documentRevision) => integrationCall('prt_get_paper', { paperId, documentRevision }),
    openPaper: async (paper, { isCurrent }) => {
      await refreshPaperList();
      requireNavigationContext(isCurrent);
      const listed = state.papers.find(row => row.paperId === paper.paperId && row.documentRevision === paper.documentRevision);
      if (!listed) throw Object.assign(new Error('Paper changed'), { code: 'CONTEXT_STALE' });
      await openDoc(listed, { isCurrent });
    },
    navigate: async (page, paper, opened) => {
      const epoch = documentViewSeq;
      const current = () => state.doc?.paperId === paper.paperId && state.doc?.documentRevision === paper.documentRevision
        && state.viewerDocId === state.doc.docId && documentViewSeq === epoch;
      if (!current() || page > viewer.numPages) throw Object.assign(new Error('Page unavailable'), { code: 'CONTEXT_STALE' });
      await jumpToPageWithHistory(page, { smooth: false, isCurrent: current });
      if (!current()) throw Object.assign(new Error('Reader changed'), { code: 'CONTEXT_STALE' });
    },
    locateQuote: async (quote, page, paper) => {
      const epoch = documentViewSeq;
      const current = () => state.doc?.paperId === paper.paperId && state.doc?.documentRevision === paper.documentRevision && documentViewSeq === epoch;
      if (!current() || page > viewer.numPages) return false;
      // Full normalized text must exist on the requested page; fuzzy snippets are not evidence.
      const text = await viewer.getPageText(page);
      if (!current() || !text.replace(/\s+/g, ' ').includes(String(quote).replace(/\s+/g, ' ').trim())) return false;
      return viewer.highlightQuote(page, quote, { isCurrent: current });
    },
    onChanged: async changed => {
      if (changed.library) {
        integrationStatus = await integrationCall('status');
        await refreshPaperList();
        if (!document.body.classList.contains('reading')) renderHome({ navigation: false });
      }
      if ((changed.library || changed.notes) && state.doc?.notesReady && !state.editingNote) await renderNotes();
    },
  });
  integrationWindow.start();
  if (window.__ctx) window.__ctx.integration = { context: integrationWindow.context, notes: entityNotes, getConversation: currentCodexConversation,
    executeAppTool: appCall => appTools.execute(appCall) };
  codexSettings = createCodexSettings({ root: $('#settingsPaneCodex'), getPapers: () => state.papers,
    getConversation: currentCodexConversation, getCurrentPaper: chatReadingPaper, notes: entityNotes,
    onProviderChange: async next => {
      const sourceKey = currentChatKey();
      let saved = await currentCodexConversation();
      if (sourceKey !== currentChatKey() || next.conversationId !== saved.id) throw new Error(tr('当前会话已切换。'));
      if (next.expectedRevision !== saved.revision) throw new Error(tr('会话设置已在另一窗口改变，请刷新后重试。'));
      if (saved.busy) throw new Error(tr('请先停止当前任务'));
      // Changing the connection of a conversation that already has answers would hand the
      // other provider this one's history, so prt starts the new conversation itself instead
      // of asking the user to do it. The old conversation keeps its own connection and content.
      let expectedRevision = next.expectedRevision;
      const started = saved.provider !== next.provider
        && (sessionsIsEntryMode() || state.sessionEntries.some(row => row.block === 'chat' && row.text));
      if (started) {
        await newSession({ silent: true });
        const owner = captureSessionOwner();
        saved = await currentCodexConversation();
        if (!sessionOwnerCurrent(owner) || saved.id === next.conversationId) throw new Error(tr('当前会话已切换。'));
        expectedRevision = saved.revision;
      }
      const scope = sessionScopeKey(), sid = activeSidFor(state.doc?.docId);
      const result = await integrationRequest('conversation', { action: 'configure', conversationId: saved.id, expectedRevision,
        provider: next.provider, model: next.model || '', paperIds: next.paperIds || [], accessMode: next.accessMode });
      rememberConversationConnection(scope, sid, { ...result, id: saved.id });
      updateComposerHint();
      if (started) toast(tr('已新建会话并切换为{0}', next.provider === 'codex' ? 'Codex' : tr('原有模型接口')), 'ok', 2600);
      return { ...result, switchedConversation: started };
    },
    onContinue: () => { closeSettings(); $('#chatInput')?.focus(); },
    onNewConversation: async () => { await newSession(); return currentCodexConversation(); },
    onNewPaperConversation: async ({ paperId, model }) => {
      const previous = await currentCodexConversation();
      if (previous.busy) throw new Error(tr('请先停止当前任务'));
      if (chatReadingPaper()?.paperId !== paperId) throw new Error(tr('当前会话已切换。'));
      await newSession({ silent: true });
      const owner = captureSessionOwner();
      const next = await currentCodexConversation();
      if (!sessionOwnerCurrent(owner) || next.id === previous.id || next.revision !== 0 || chatReadingPaper()?.paperId !== paperId) {
        throw new Error(tr('当前会话已切换。'));
      }
      const result = await integrationRequest('conversation', { action: 'configure', conversationId: next.id,
        provider: 'codex', model: model || '', paperIds: [paperId], expectedRevision: 0 });
      rememberConversationConnection(owner.scope, owner.sid, { ...result, id: next.id });
      if (sessionOwnerCurrent(owner)) updateComposerHint();
    },
    onMigration: async () => {
      await saveSessionNow(); await saveProgressNow({ silent: true });
      const path = state.doc?.path;
      await refreshPaperList(); await loadServerState();
      integrationStatus = await integrationCall('status');
      const paper = path && state.papers.find(item => item.path === path);
      if (paper) await openDoc(paper);
    },
  });
  // Background changes refresh idle notes without replacing an open editor draft.
  setInterval(() => {
    if (state.doc?.notesReady && document.visibilityState === 'visible' && !state.editingNote) void renderNotes();
  }, 4000);
}
let serverState = {};
let sessionMemoryPanel = null;
let appUpdates = null;
const sessionMemoryWriteChains = new Map();
const sessionMemoryOwners = new Map();
const sessionMemoryVersions = new Map();
const deletedSessionMemoryKeys = new Set();


(async function boot() {
  localizeStaticDocument();
  await Settings.load();
  // 清理 R1 以前可能留下的持久化偏好；「整篇」不再跨论文 / 跨会话记忆。
  try { localStorage.removeItem('reader.fullText'); } catch { /* ignore */ }
  fillSettings();
  // 第一件事：装面板注册表（必要时把老的 reader.ai 迁过来）。必须在 initLayout / initPanels 之前，
  // 因为两边栏的自动收展规则（dockHasPinned）与面板渲染都要读它。
  state.panels = loadPanels();
  // 老存档可能把左栏多块都存成可见（用户实测「一打开有四个」），启动时收敛成一块。
  // 必须在 initLayout / initPanels 之前，否则会先按多块渲染一帧再跳。
  if (normalizeLeftPanels()) {
    try { savePanels(); } catch { /* 忽略 */ }
  }
  // 「系统级独立窗口」已经删除：老版本可能把这个键留在存档里，启动时直接清掉，
  // 免得它躺在 localStorage 里被误读成「某个面板暂离中」。之后主窗口一律按
  // reader.panels 里的 visible / dock 渲染，不需要任何恢复逻辑。
  try { localStorage.removeItem('reader.detachedWindows'); } catch { /* 忽略 */ }
  initLayout();
  syncScopePrefs();
  initPanels();
  initTopbar();
  startWindows({
    page: () => viewer?.pdf ? viewer.current : null,
    restorePage: (page) => viewer?.goToPage(page),
    current: () => (!tabsFeatureEnabled() || tabsStore.tabs.length) ? state.doc : null,
    closeTab,
    hasTab: (docId) => tabsStore.tabs.some((t) => t.docId === docId),
    sessionSaved: onRemoteSessionSaved,
    notify: (message) => toast(message, 'err', 6500),
    resources: () => state.doc && (!tabsFeatureEnabled() || tabsStore.tabs.length) ? {
      '问答': `/api/session?${sessionQuery(sessionScopeKey(), activeSidFor(state.doc.docId))}`,
      '译文': `/api/session?${sessionQuery(state.doc.docId, TRANSLATE_SID)}`,
      '笔记': `/api/notes?doc=${encodeURIComponent(state.doc.docId)}`,
    } : {},
    save: async () => {
      if (!state.doc) return;
      if (state.busy) throw new Error(tr("请先停止生成，再打开新窗口"));
      persistSession.cancel?.();
      if (sessionSaveInFlight) await sessionSaveInFlight;
      await saveSessionNow();
      await saveProgressNow({ silent: true });
      tabsPersist();
    },
    close: async ({ signal, updating = false } = {}) => {
      const decision = updating ? 'stop' : await chooseCodexClose(signal);
      if (decision === 'cancel') throw new Error(tr('已取消关闭'));
      window.ipc?.postMessage(JSON.stringify({ type: 'integration-background', on: decision === 'background' }));
      if (decision !== 'background') abortStream('window-close');
      persistSession.cancel?.(); saveProgress.cancel?.();
      if (sessionSaveInFlight) await runWithDeadline(() => sessionSaveInFlight, { signal, timeoutMs: 0 });
      await runWithDeadline(() => saveSessionNow(), { signal, timeoutMs: 0 });
      await runWithDeadline(() => profileStore.writeQueue.catch(() => {}), { signal, timeoutMs: 0 });
      await runWithDeadline(() => saveProgressNow({ silent: true }), { signal, timeoutMs: 0 });
      tabsPersist();
      try { await runWithDeadline(() => flushComposerDrafts(), { signal, timeoutMs: 0 }); }
      catch { throw new Error(tr("草稿尚未保存，请稍后重试关闭窗口。")); }
    },
  });
  initWindowChrome();     // 应用内标题栏：窗口按钮 / 拖动 / 八向缩放（无 IPC 时整块隐藏）
  initPanelSync();
  initViewer();
  initFiles();
  initFolderSwitch();
  initSelection();
  initNoteBox();
  initCiteBox();
  initAiArea();
  initTextEdgeHandle();
  initComposer();
  initRegion();
  initSearch();
  initSettings();
  appUpdates = createAppUpdates({ root: $('#settingsPaneUpdates'),
    notify: (version) => toastAction(tr('发现新版本 {0}', version), tr('查看更新'), async () => {
      await openSettings(); showSettingsPane('updates');
    }, 'ok', 12000),
  });
  void appUpdates.start();
  // 设置页那两个「默认发送范围」偏好也是即时生效控件（第 2 步起范围回到发送框，两个入口必须同一套语义）
  ['cfgUseFullText', 'cfgUseWeb']
    .forEach((id) => document.getElementById(id)?.addEventListener('input', applyUiSettingsFromControls));
  initShortcuts();
  initExternalLinks();
  pdfLinkActions = createPdfLinkActions({
    getViewer: () => viewer,
    jumpToDest: (dest) => jumpToDestWithHistory(dest, { smooth: true }),
    goBack: () => returnToPreviousPosition(),
    canGoBack: () => !!(state.doc && state.jumpHistory.get(state.doc.docId)?.length && viewer?.pdf && state.viewerDocId === state.doc.docId),
    openExternal,
    toast,
    hasSelection: () => !!state.selection,
    backHost: () => $('#viewer')?.parentElement,
  });
  initDraggableCards();
  initRelations();
  initOps();
  initPageRefs();
  // 会话系统 P0：会话头 / 快速切换 / 历史面板 / 进文件夹选择卡片（sessions.js 需要 app.js 注入回调）
  initSessions(sessionsContext());
  initSessionMemoryPanel();
  renderSessionBar();
  initAgentWorkspace();
  if (document.querySelector('meta[name="prt-verre"]')) {
    verrePanel = createVerrePanel({ getSelection: () => {
      const source = document.body.classList.contains('reading') && agentWorkspaceView !== 'full'
        ? captureVerreSource(state.doc, state.selection || selectionForAction()) : null;
      hideBubble();
      return source;
    }, follow: followVerreSource });
  }
  initReadingTools();

  await profileStore.load();
  await loadServerState();
  state.folderOpen = loadFolderOpen();
  // 服务端记住的「上次打开哪篇」这时才拿到：如果刚才的 reader.ai 迁移还没能认出当前论文，
  // 这里补一次 byDoc 覆盖（只在「刚迁移过」时发生，之后用户怎么摆就怎么算）
  const migrated = applyPanelMigration();
  if (migrated) { applyPanels(); applyResponsiveLayout(); }
  await refreshPaperList();
  await initFolderContext();
  initTabs();
  const shellPath = new URL(location.href).searchParams.get('shellPdf');
  if (shellPath) {
    const paper = state.papers.find(p => (p.path || p.name) === shellPath);
    if (!paper) throw new Error(tr("未找到指定文档，可能已经移动或删除"));
    await openDoc(paper);
    setSideCollapsed('left', true);
    setSideCollapsed('right', true);
  } else if (tabsFeatureEnabled()) await bootTabWorkspace();
  else await maybeReopenLast();
  checkConfigWarning();
  if (sessionStorage.getItem('reader.reopenLanguageSettings')) {
    const resume = JSON.parse(sessionStorage.getItem('reader.languageResume') || 'null');
    sessionStorage.removeItem('reader.languageResume');
    if (resume?.docId === state.doc?.docId) {
      if (!resume.entryMode) {
        sessionsHideEntryCard();
        await switchSession(resume.sid, { force: true });
      }
      if (resume.page) await viewer.goToPage(resume.page);
    }
    sessionStorage.removeItem('reader.reopenLanguageSettings');
    await openSettings();
    showSettingsPane('language');
  }
  await prepareStartupDisplay();
  await initIntegration().catch(error => { console.warn('prt integration unavailable', error.code || error.message); });
  window.__prtStartup?.finish();
  finishWindowBoot();
  // Codex is the single conversation entry. Legacy persona setup stays optional
  // in settings and does not interrupt first launch or require another model.
})().catch(error => window.__prtStartup?.fail(error));

/** Boot restores sessions and panels after loading the PDF. Publish only the
 * final layout and visible bitmaps, including a saved page beyond page one. */
async function prepareStartupDisplay() {
  await document.fonts.ready;
  await nextFrame();
  if (!viewer?.pdf || !document.body.classList.contains('reading') || document.body.classList.contains('agent-full')) return;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (viewer._fitMode) viewer.fitWidth();
    await nextFrame();
    const width = viewer.container.clientWidth, height = viewer.container.clientHeight, scale = viewer.scale;
    const [first, last] = viewer._visibleRange();
    await Promise.all(Array.from({ length: last - first + 1 }, (_, i) => viewer.refreshPage(first + i)));
    await nextFrame();
    const current = viewer._visibleRange();
    if (width === viewer.container.clientWidth && height === viewer.container.clientHeight && scale === viewer.scale
      && first === current[0] && last === current[1]) {
      if (Array.from({ length: last - first + 1 }, (_, i) => viewer._hasCurrentPageBitmap(first + i)).every(Boolean)) return;
    }
  }
  throw new Error('The initial reading layout could not settle.');
}


/* ------------------------------------------------------------ B 线：多标签工作区（P1 冷切换） */
const tabsStore = { tabs: [], active: '', bar: null, booted: false };

/* B 线 P2：已挂起文档句柄（docId → PdfViewer.detach() 的返回值）。
   切标签时先 detach 旧的、再 attach 新的，避免每次切换重新下载+解析 PDF；上限 10 个（=标签上限）。 */
const pdfHandles = new Map();
let pdfHotAttaches = 0;


/* B 线 P2：已打开文档的「视图停放区」。切走时把右栏各块的 DOM 与会话状态整体停放在这里，
   切回时直接挂回去（不重放 restoreSession、不重建目录/笔记），做到「已经打开的不重复渲染」。 */
const docViews = new Map();

/* B 线 P3：全局问答会话的版本号。**任何**会改变全局会话内容的事情都要 +1（新增问答、旧会话迁移进全局、
   换/新建/删除/清空会话…）；切回旧标签时停放视图版本落后就不能直接挂回，要按最新会话重放。
   只认「新增聊天消息」是不够的：别的论文打开时懒迁移会把旧聊天并进全局会话，停放视图没收到通知，
   一挂回就会显示旧内容、且下一次保存把旧内容写回全局文件（实测踩过：切文件会把迁移进来的聊天覆盖掉）。 */
let chatVersion = 0;

/** 全局会话「内容指纹」：冷恢复读到全局文件后用它判断内容是否变过（并发回答可能更新列表中间的条目）。 */
let globalChatSig = '';
function chatSigOf(sid, entries) {
  return JSON.stringify([sid || '', entries.map((e) => [e?.id || '', e?.kind || '', e?.status || '', e?.text || '', e?.discoveries || e?.discovery || null])]);
}
/* B 线 P3.1：问答块是**全局共用**的，切换论文时不重绘它。
   chatDomSig = 当前聊天 DOM 里已经渲染的全局会话指纹；冷切换文档时只有指纹变了才重放整块（其余情况 DOM 原样保留）。 */
let chatDomSig = '';
// A conversation, rather than the visible PDF, owns its DOM and generation.
const chatViews = new Map();
const chatJobs = new Map();
const retiredChatPdfs = new Set();
const sessionWrites = createSessionWriteQueue();
const pendingSessionMutations = new Set();
const deletedChatKeys = new Set();
let sessionNavigationSeq = 0;
// 视图导航与文档任务分开：首页/重选当前标签只作废迟到的打开，不停止生成。
let documentViewSeq = 0;
let displayedChatKey = '';
let renderingChatJob = null;
const chatOwnerKey = (scope, sid) => JSON.stringify([scope, sid || '']);
const currentChatKey = () => chatOwnerKey(sessionScopeKey(), activeSidFor(state.doc?.docId));
const sessionMutationPending = (key = currentChatKey()) => pendingSessionMutations.has(key);
function matchesDeletedConversation(scope, sid, copies, otherScope, otherSid) {
  return otherSid === sid && ((copies && !!sid) || scopeDocIdOf(otherScope) === scopeDocIdOf(scope));
}
function retireDeletedConversation(scope, sid, { copies = false, announce = true } = {}) {
  retireSessionMemories(scope, sid);
  const matches = (otherScope, otherSid) => matchesDeletedConversation(scope, sid, copies, otherScope, otherSid);
  const matchesKey = key => key && matches(...JSON.parse(key));
  const active = hasChatScope() && matches(sessionScopeKey(), activeSidFor(state.doc?.docId));
  const keys = new Set([chatOwnerKey(scope, sid), displayedChatKey, ...chatJobs.keys(), ...chatViews.keys()]);
  for (const key of keys) {
    if (!matchesKey(key)) continue;
    deletedChatKeys.add(key); sessionWrites.invalidate(key);
    const job = chatJobs.get(key);
    if (job) { job.discarded = true; clearTimeout(job.saveTimer); job.controller.abort('session-deleted'); chatJobs.delete(key); }
    chatViews.delete(key);
  }
  for (const [docId, view] of docViews) {
    if (matchesKey(view.chatKey)) docViews.delete(docId);
    else if (view.sessionList) view.sessionList = view.sessionList.filter(row => !matches(row.fileKey, row.sid));
  }
  // Parked papers can still point at the deleted conversation after leaving Alina.
  const pointers = readActiveSessions();
  const currentSlot = active ? activeSessionSlot(state.doc?.docId) : null;
  let updatedPointers = false;
  for (const [slot, value] of Object.entries(pointers)) {
    if (slot === currentSlot) continue; // newSession switches the visible slot and its draft together.
    const key = slot === 'global' ? 'default' : slot.startsWith('doc:') ? slot.slice(4) : slot;
    if (!matches(key, value)) continue;
    pointers[slot] = newSid();
    activeSessionFallback.set(slot, pointers[slot]);
    updatedPointers = true;
  }
  if (updatedPointers) {
    try { localStorage.setItem(SESSION_KEY, JSON.stringify(pointers)); activeSessionFallback.clear(); } catch { /* memory only */ }
  }
  for (const [slot, owner] of historySessionOwners) {
    if (matches(owner.scope, owner.sid)) historySessionOwners.delete(slot);
  }
  releaseRetiredChatPdfs();
  if (active || matchesKey(displayedChatKey)) {
    persistSession.cancel?.();
    clearChatBlock();
    state.sessionEntries = state.sessionEntries.filter(row => row?.block === 'translate');
    state.history = []; state.sessionSummary = ''; state.summaryCovered = 0;
    displayedChatKey = ''; refreshChatJobState();
    if (announce) toast(tr("这段会话已被删除，已停止旧任务并打开新会话。"), 'ok', 5000);
    if (active) return newSession({ silent: true, fromEntry: true });
  }
}
async function sessionWriteRequest(url, options, scope, sid) {
  if (deletedChatKeys.has(chatOwnerKey(scope, sid))) return null;
  const response = await runWithDeadline(signal => fetch(url, { ...options, signal }), { timeoutMs: 15000 });
  if (response.status === 409) {
    const body = await response.clone().json().catch(() => null);
    if (body?.code === 'SESSION_DELETED') { retireDeletedConversation(scope, sid); return null; }
  }
  return response;
}
function beginDocumentNavigation() {
  state.stopRegion?.();
  documentViewSeq += 1;
  sessionNavigationSeq += 1;
  return (state.openSeq = (state.openSeq || 0) + 1);
}
function captureSessionOwner() {
  return { docId: state.doc?.docId || '', scope: sessionScopeKey(), sid: activeSidFor(state.doc?.docId),
    openSeq: state.openSeq, sessionSeq: sessionNavigationSeq };
}
function sessionOwnerCurrent(owner) {
  return owner.docId === (state.doc?.docId || '') && owner.scope === sessionScopeKey()
    && owner.sid === activeSidFor(owner.docId) && owner.openSeq === state.openSeq && owner.sessionSeq === sessionNavigationSeq;
}
function parkChatSession({ allowEmpty = false } = {}) {
  if (!hasChatScope() || !displayedChatKey) return;
  if (sessionMutationPending(displayedChatKey)) return;
  if (!allowEmpty && !chatViews.has(displayedChatKey) && !sessionHasChatContent()) return;
  const view = chatViews.get(displayedChatKey) || {};
  Object.assign(view, { nodes: [...(state.blockMeta.chat?.body?.children || [])],
    entries: state.sessionEntries.filter(row => row?.block !== 'translate'),
    history: state.history, summary: state.sessionSummary, summaryCovered: state.summaryCovered,
    ops: [...state.opsCache.entries()].map(([id, value]) => ({ id, ...value })), teaching: serializeTeachingState(),
    scrollTop: state.blockMeta.chat?.body?.scrollTop || 0 });
  chatViews.set(displayedChatKey, view);
}
function mountChatSession(scope = sessionScopeKey(), sid = activeSidFor(state.doc?.docId)) {
  const key = chatOwnerKey(scope, sid), view = chatViews.get(key);
  displayedChatKey = key;
  if (!view) { clearChatBlock(); refreshChatJobState(); return false; }
  ensureBlock('chat');
  const body = state.blockMeta.chat.body;
  if (body.firstElementChild !== view.nodes[0] || body.children.length !== view.nodes.length) body.replaceChildren(...view.nodes);
  state.sessionEntries = [...view.entries, ...state.sessionEntries.filter(row => row?.block === 'translate')];
  state.history = view.history; state.sessionSummary = view.summary || ''; state.summaryCovered = view.summaryCovered || 0;
  state.opsCache.clear();
  state.opsDone = {};
  for (const op of view.ops || []) {
    state.opsCache.set(op.id, { text: op.text, at: op.at, page: op.page });
    const prefix = `${state.doc?.docId}:`;
    if (op.id?.startsWith(prefix)) {
      const [opId, language = 'zh-CN'] = op.id.slice(prefix.length).split(':');
      if (language === responseLanguage()) state.opsDone[opId] = true;
    }
  }
  state.teaching = view.teaching ? structuredClone(view.teaching) : { walk: null, current: null };
  body.scrollTop = view.scrollTop || 0;
  refreshChatJobState();
  return true;
}
function snapshotChatReader() {
  // PDF.js handles and text caches stay attached to the originating PDF even
  // when the visible viewer detaches it to display another tab.
  const reader = Object.assign(Object.create(Object.getPrototypeOf(viewer)), viewer);
  reader.textCache = new Map(viewer.textCache);
  reader.scanCache = new Map(viewer.scanCache);
  reader._pageImageCache = new Map(viewer._pageImageCache);
  reader.currentVisiblePage = () => reader.current;
  return reader;
}
function chatJobVisible(job) { return displayedChatKey === job.key; }
function refreshChatJobState() {
  const job = chatJobs.get(displayedChatKey);
  if (job) { state.abort = job.controller; primaryBusy = true; }
  else if (state.abort?.__chatJob) { state.abort = null; primaryBusy = false; }
  refreshBusyState();
}
function chatJobPayload(job) {
  const view = job.view;
  const payload = { entries: view.entries.map(row => ({ ...row, discovery: normalizePaperDiscovery(row.discovery), discoveries: paperDiscoveryGroups(row), retry: serialiseRetryPayload(row.retry) })), history: snapshotHistory(view.history),
    ops: view.ops || [], teaching: view.teaching || null,
    summary: view.summary || '', summaryCovered: view.summaryCovered || 0, summaryPrompt: PROMPT_SYSTEM_VERSION,
    folderPath: job.folder, docIds: [...new Set(view.entries.map(row => row.docId).filter(Boolean))],
    docTitles: [...new Set(view.entries.map(row => row.docTitle).filter(Boolean))], updatedAt: Date.now() };
  let encoded = JSON.stringify(payload);
  while (new TextEncoder().encode(encoded).byteLength > 350000 && payload.entries.length > 1) { payload.entries.shift(); encoded = JSON.stringify(payload); }
  return encoded;
}
async function saveChatJob(job) {
  if (job.discarded) return;
  const payload = chatJobPayload(job);
  const response = await (job.writeInFlight = sessionWrites.enqueue(job.key, () => job.discarded ? null
    : sessionWriteRequest(`/api/session?${sessionQuery(job.scope, job.sid)}&merge=1`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload }, job.scope, job.sid)));
  if (!response) return;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  notifySessionSaved({ kind: 'chat', docId: job.docId, scope: job.scope, sid: job.sid });
  refreshSavedConversationList(job.scope, job.sid, { completed: job.finished });
}
function scheduleChatJobSave(job) {
  if (job.discarded) return;
  clearTimeout(job.saveTimer);
  job.saveTimer = setTimeout(() => { job.saveTimer = 0; job.saveChain = (job.saveChain || Promise.resolve()).catch(() => {}).then(() => saveChatJob(job)).catch(error => {
    toastAction(tr("会话保存失败，当前内容仍保留。"), tr("重试"), () => saveChatJob(job), 'err', 12000);
  }); }, 500);
}
function releaseRetiredChatPdfs() {
  for (const pdf of retiredChatPdfs) {
    if ([...chatJobs.values()].some(job => job.reader?.pdf === pdf)) continue;
    retiredChatPdfs.delete(pdf);
    if (viewer?.pdf === pdf || [...pdfHandles.values()].some(handle => handle.pdf === pdf)) continue;
    void disposePdfDocument(pdf).catch(error => console.warn('PDF cleanup failed', error));
  }
}
async function discardChatSession(scope, sid) {
  const key = chatOwnerKey(scope, sid), job = chatJobs.get(key);
  pendingSessionMutations.add(key);
  sessionWrites.invalidate(key);
  if (job) {
    job.discarded = true;
    clearTimeout(job.saveTimer);
    job.controller.abort('session-delete');
    await (job.saveChain || Promise.resolve()).catch(() => {});
    await job.writeInFlight?.catch(() => {});
    if (chatJobs.get(key) === job) chatJobs.delete(key);
  }
  await sessionWrites.drain(key);
  chatViews.delete(key);
  for (const [docId, view] of docViews) if (view.chatKey === key) docViews.delete(docId);
  releaseRetiredChatPdfs();
  refreshChatJobState();
}
function finishChatSessionDiscard(scope, sid) { pendingSessionMutations.delete(chatOwnerKey(scope, sid)); }
const currentChatSig = () => chatSigOf(
  state.doc ? activeSidFor(state.doc.docId) : '',
  (state.sessionEntries || []).filter((e) => e && e.block === 'chat'),
);

/** 切走前：停放当前文档的右栏 DOM + 会话状态 + 目录/笔记 HTML + 滚动位置 */
function parkDocView(docId) {
  if (!docId || !state.doc || state.doc.docId !== docId || state.viewerDocId !== docId) return;
  const blocks = {};
  for (const block of AI_BLOCKS) {
    // 问答块是全局会话共用的，切换论文时 DOM 原样保留（不参与停放/挂回，也就不会重绘）
    if (block.id === 'chat') continue;
    const meta = state.blockMeta?.[block.id];
    if (!meta?.body) continue;
    blocks[block.id] = {
      nodes: Array.from(meta.body.children),
      scrollTop: meta.body.scrollTop || 0,
    };
  }
  docViews.set(docId, {
    chatVersion,
    chatKey: displayedChatKey,
    blocks,
    // 文件缓存条目也按文档停放：热切回后保存会话要能拿到这篇的译文条目，不能串到别篇
    fileEntries: (Array.isArray(state._fileEntries) ? state._fileEntries : []).slice(),
    sessionEntries: state.sessionEntries.slice(),
    history: state.history.slice(),
    sessionSummary: state.sessionSummary,
    summaryCovered: state.summaryCovered,
    teaching: state.teaching ? JSON.parse(JSON.stringify(state.teaching)) : null,
    outlineHTML: $('#outlineList')?.innerHTML || '',
    notesHTML: $('#notesList')?.innerHTML || '',
    // 会话列表（chips 菜单数据）也属于这篇文档：热切回时直接复用，不再 GET /api/sessions
    sessionList: Array.isArray(sessionStore?.list) ? sessionStore.list.map((s) => ({ ...s })) : [],
    at: Date.now(),
  });
  // 上限：标签上限 10 → 停放区最多留 20 份，超出淘汰最旧（其 PDF 句柄也一并释放）
  while (docViews.size > TABS_MAX * 2) {
    const oldest = [...docViews.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (!oldest) break;
    docViews.delete(oldest[0]);
  }
}

/** 切回时：把停放的 DOM/状态挂回去；返回 true 表示走「热恢复」路径（不重放会话） */
function unparkDocView(docId) {
  const view = docViews.get(docId);
  if (!view) return false;
  if (!chatViews.has(currentChatKey())) return false;
  // 全局会话被别的标签更新过：停放的 DOM 已经过期，丢弃并走正常重放（保证会话内容完整）
  if (view.chatVersion !== chatVersion) {
    docViews.delete(docId);
    return false;
  }
  for (const block of AI_BLOCKS) {
    // 问答块不参与停放（全局共用）；只把这篇的译文块 DOM 挂回去
    if (block.id === 'chat') continue;
    const saved = view.blocks?.[block.id];
    const meta = state.blockMeta?.[block.id];
    if (!saved || !meta?.body) continue;
    meta.body.replaceChildren(...saved.nodes);
    const originalOpen = getTranslationOriginalOpen();
    for (const details of meta.body.querySelectorAll('.translation-original')) {
      if (details.dataset.defaultOpen !== String(originalOpen)) {
        details.open = originalOpen; details.dataset.defaultOpen = String(originalOpen);
      }
    }
    try { meta.body.scrollTop = saved.scrollTop || 0; } catch { /* ignore */ }
  }
  const liveChat = chatViews.get(currentChatKey());
  state.sessionEntries = [...(liveChat?.entries || view.sessionEntries.filter(row => row?.block !== 'translate')), ...view.sessionEntries.filter(row => row?.block === 'translate')];
  state._fileEntries = Array.isArray(view.fileEntries) ? view.fileEntries.slice() : [];
  state._fileDocId = docId;
  state.history = liveChat?.history || view.history.slice();
  state.sessionSummary = liveChat?.summary || view.sessionSummary || '';
  state.summaryCovered = liveChat?.summaryCovered || view.summaryCovered || 0;
  mountChatSession();
  state.teaching = view.teaching ? JSON.parse(JSON.stringify(view.teaching)) : state.teaching;
  if (view.outlineHTML && $('#outlineList')) $('#outlineList').innerHTML = view.outlineHTML;
  if (view.notesHTML && $('#notesList')) $('#notesList').innerHTML = view.notesHTML;
  if (Array.isArray(view.sessionList)) sessionStore.list = view.sessionList.map((s) => ({ ...s }));
  refreshCounts?.();
  return true;
}

function dropDocView(docId) {
  docViews.delete(docId);
}

function dropPdfHandle(docId) {
  const handle = pdfHandles.get(docId);
  if (!handle) return;
  pdfHandles.delete(docId);
  if ([...chatJobs.values()].some(job => job.reader?.pdf === handle.pdf)) { retiredChatPdfs.add(handle.pdf); return; }
  void disposePdfDocument(handle.pdf).catch(error => console.warn('PDF cleanup failed', error));
}


function tabsPersist() {
  saveWorkspace({ tabs: tabsStore.tabs, active: tabsStore.active });
}

function syncHomeBtnVisibility() {
  const home = $('#homeBtn');
  if (!home) return;
  home.classList.remove('hidden');
  const label = tr('书架');
  home.querySelector('span').textContent = label;
  home.title = label;
  home.setAttribute('aria-label', home.title);
  if (document.body.classList.contains('reading')) home.removeAttribute('aria-current');
  else home.setAttribute('aria-current', 'page');
}

function tabsSyncBar() {
  windowReady();
  if (tabsStore.bar) tabsStore.bar.render(tabsStore.tabs, document.body.classList.contains('reading') && agentWorkspaceView !== 'full' ? tabsStore.active : '');
  syncHomeBtnVisibility();
}

function tabFor(target) {
  return {
    docId: String(target.docId || ''),
    name: String(target.name || ''),
    url: String(target.url || ''),
    path: String(target.path || target.name || ''),
    ...(target.paperId ? { paperId: target.paperId, documentRevision: target.documentRevision,
      locationRevision: target.locationRevision, libraryId: target.libraryId, notesReady: target.notesReady } : {}),
  };
}

const VIEWER_MIN = 420;
const RAIL_W = 40;
const SPLIT_W = 5;

/** 拖动松手时的「收起阈值」：最终宽度比它小，就把这一侧直接收起来 */
const COLLAPSE_BELOW = { left: 140, right: 200 };

/** 右栏的历史最宽值（拖动 / 键盘微调共用的默认上限，见 rightSideMaxW 的说明） */
const RIGHT_MAX_CLASSIC = 720;

function rightSideMaxW() {
  return Math.max(RIGHT_MAX_CLASSIC, Math.round(window.innerWidth / 2));
}

/** 宽度带 .14s 过渡，量正文宽度要等它走完（键盘微调这种宽度真的在变的路径用） */
const REFIT_AFTER_MS = 200;

const sideIntent = { noLeft: false, noRight: false, pinned: { left: false, right: false } };

const sideBaseW = { left: 241, right: 436 };

/** 读一个 px 令牌的数值（读不到就用兜底值） */
function cssPx(name, dflt) {
  const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name));
  return Number.isFinite(v) ? v : dflt;
}

/** 正文重排：适配宽度模式重新按窗口算比例，手动缩放模式只重画可见页 */
function refitViewer(delay = 0) {
  const run = () => { if (viewer?._fitMode) viewer.fitWidth(); else viewer?._renderVisible(true); };
  if (delay > 0) setTimeout(run, delay); else run();
}

const PIN_INSET = 3;   // 与 style.css 里 .hl-pin 的 `right` 基准值必须一致

/**
 * 阅读区真正可见的右边界。
 * 不能用 `rect.right`：滚动容器的 rect 含竖向滚动条占的那一条，
 * 按 rect.right 夹取会把书签塞到滚动条底下，还是点不到。
 */
function viewerVisibleRight(el) {
  const vr = el.getBoundingClientRect();
  return vr.left + el.clientLeft + el.clientWidth;
}

let pinClampRaf = 0;

/** 把每一页的书签向左夹到阅读区可见右边界内侧（rAF 合并，一次只跑一遍） */
function clampPins() {
  pinClampRaf = 0;
  const el = document.getElementById('viewer');
  // 没有书签就立刻返回：这个函数挂在滚动 + MutationObserver 上，会被叫得很频繁
  if (!el || !el.querySelector('.hl-pin')) return;
  const visibleRight = viewerVisibleRight(el);
  // 先读后写：把每一页的右边缘读成一批，再统一写变量，避免读写交替触发多次重排
  const targets = [];
  for (const page of el.querySelectorAll('.page')) {
    if (!page.querySelector('.hl-pin')) continue;   // 只有带书签的页需要夹取
    targets.push([page, page.getBoundingClientRect().right]);
  }
  for (const [page, pageRight] of targets) {
    // 纸面右边缘（再加上书签自己的 3px 内缩）超出可见右边界多少，就把它往左推多少
    const over = pageRight + PIN_INSET - visibleRight;
    const want = over > 0 ? `${Math.ceil(over)}px` : '';
    /* 同值不回写：下面的 MutationObserver 也在看 style 变化，
       不回写这一条就会变成「写变量 → 观察者回调 → 再写变量」的自激循环。 */
    if ((page.style.getPropertyValue('--pin-clamp') || '') === want) continue;
    if (want) page.style.setProperty('--pin-clamp', want);
    else page.style.removeProperty('--pin-clamp');
  }
}

function schedulePinClamp() {
  if (pinClampRaf) return;
  pinClampRaf = requestAnimationFrame(clampPins);
}

const dockHasPinned = (dock) => PANEL_IDS.some((id) => state.panels?.[id]?.dock === dock && state.panels?.[id]?.pinned);

function applyResponsiveLayout() {
  const innerW = window.innerWidth;
  const baseLeftW = sideBaseW.left;
  const baseRightW = sideBaseW.right;
  const viewerMin = cssPx('--viewer-min', VIEWER_MIN);
  // 侧栏先「让宽」再「整条消失」（见下方 sideWanted 的注释）
  const SIDE_MIN = 220;

  const VIEWER_HARD_MIN = viewerMin;

  // 两侧栏占掉的横向空间（右栏恒为一栏，不再有第 2 栏那份账）
  const chromeOf = (noLeft, noRight, lw = baseLeftW, rw = baseRightW) =>
    (noLeft ? 0 : lw + SPLIT_W) + (noRight ? 0 : rw + SPLIT_W);

  let leftApplied = baseLeftW;
  let rightApplied = baseRightW;
  const chrome = (noLeft, noRight, lw, rw) => chromeOf(noLeft, noRight, lw, rw);
  {
    // 宽度刚好卡在「正文最小宽度」附近时，两侧栏各让一半，尽量谁都别消失。
    const need = innerW - chrome(sideIntent.noLeft, false, baseLeftW, baseRightW);
    if (!sideIntent.noRight && need < viewerMin) {
      const deficit = viewerMin - need;
      leftApplied = Math.max(SIDE_MIN, baseLeftW - deficit / 2);
      rightApplied = Math.max(SIDE_MIN, baseRightW - deficit / 2);
      // 两边都压到最小还不够：把差额继续从右栏让它（正文保底 VIEWER_HARD_MIN）
      if (innerW - chrome(sideIntent.noLeft, false, leftApplied, rightApplied) < VIEWER_HARD_MIN) {
        rightApplied = Math.max(SIDE_MIN, innerW - chrome(sideIntent.noLeft, false, leftApplied, SIDE_MIN) - VIEWER_HARD_MIN + SIDE_MIN);
      }
    }
  }
  {
    const cap = Math.max(SIDE_MIN, rightSideMaxW());
    if (rightApplied > cap
      && innerW - chrome(sideIntent.noLeft, false, leftApplied, cap) >= viewerMin) {
      rightApplied = cap;
    }
  }
  const fits = (noLeft, noRight) => innerW - chrome(noLeft, noRight, leftApplied, rightApplied) >= Math.min(viewerMin, VIEWER_HARD_MIN);

  let noLeft = sideIntent.noLeft;
  let noRight = sideIntent.noRight;
  if (fits(noLeft, noRight)) {
    // 放得下：用户刚「明确展开过」的临时豁免完成使命
    sideIntent.pinned.left = false;
    sideIntent.pinned.right = false;
  } else {
    const pinLeft = dockHasPinned('left');
    const pinRight = dockHasPinned('right');
    const order = pinRight && !pinLeft ? ['left', 'right'] : ['right', 'left'];
    // ① 先收顺序里的第一侧（默认是右栏：输出区是可选项，优先牺牲它）
    if (order[0] === 'right') {
      if (!noRight && !sideIntent.pinned.right) noRight = true;
    } else if (!noLeft && !sideIntent.pinned.left) noLeft = true;
    // ② 还是放不下，才收另一侧
    if (order[1] === 'right') {
      if (!noRight && !sideIntent.pinned.right && !fits(noLeft, noRight)) noRight = true;
    } else if (!noLeft && !sideIntent.pinned.left && !fits(noLeft, noRight)) noLeft = true;
  }

  // At phone widths the docked conversation overlays the PDF. It consumes no
  // horizontal space, so the two-column fit calculation must not dismiss it.
  if (agentWorkspaceView === 'docked' && innerW <= 700) noRight = sideIntent.noRight;

  // 先把「让宽」的结果写到 CSS 变量上，再决定收不收 —— 顺序不能反：
  // fits() 是按实际宽度算的（cssPx 读的就是这两个变量），先写后判，判断才和屏幕上一致。
  const leftFinal = noLeft ? baseLeftW : leftApplied;
  const rightFinal = noRight ? baseRightW : rightApplied;
  const setVar = (name, v) => document.documentElement.style.setProperty(name, `${Math.round(v)}px`);
  // 只在真的需要让宽时动它：写的是实际生效值，窗口一放宽，上面算出的
  // leftApplied/rightApplied 自动回到用户原宽度，不需要任何额外的复位逻辑。
  if (Math.round(leftFinal) !== Math.round(cssPx('--left-w', baseLeftW))) setVar('--left-w', leftFinal);
  if (Math.round(rightFinal) !== Math.round(cssPx('--right-w', baseRightW))) setVar('--right-w', rightFinal);

  // right-empty 只看「有没有内容」，不看栏宽 —— 否则窄窗下活动栏会一直显示、栏永远回不来
  document.body.classList.toggle('right-empty', visiblePanelsOfDock('right').length === 0);

  state.autoCollapse = { left: noLeft && !sideIntent.noLeft, right: noRight && !sideIntent.noRight };
  const wasNoLeft = document.body.classList.contains('no-left');
  const wasNoRight = document.body.classList.contains('no-right');
  document.body.classList.toggle('no-left', noLeft);
  document.body.classList.toggle('no-right', noRight);
  syncSideToggleButtons();
  syncRailActive();
  // 右栏被收起 / 放开都会改「哪些块真的有地方放」：节点的停放与结果区的重排必须跟着走，
  // 否则会出现「栏收起来了，块还赖在 DOM 里」。
  renderCols();
  // 右栏是 display:none 的时候量不到高度，窗口 resize 里的 fitBlockSizes() 会把结果块
  // 压成 60px 保底值。这里（右栏刚好重新显示、布局已经能量了）补一次，恢复成记忆高度。
  if (wasNoRight && !noRight) fitBlockSizes();
  return wasNoLeft !== noLeft || wasNoRight !== noRight;
}

/**
 * 用户手动设置某一侧的收展（会写进 reader.ui），然后按窗口宽度重算。
 * pin=true 表示「用户明确要展开这一侧」（活动栏 / 顶栏 ▤ 用的是这个）。
 */
function setSideCollapsed(side, collapsed, pin = false) {
  if (side === 'right' && !collapsed) hideTranslationCard();
  if (side === 'left') sideIntent.noLeft = !!collapsed;
  else sideIntent.noRight = !!collapsed;
  sideIntent.pinned[side] = !collapsed && !!pin;
  if (!collapsed && pin) sideIntent.pinned[side === 'left' ? 'right' : 'left'] = false;
  const changed = applyResponsiveLayout();
  saveUi();
  // 收起 / 展开是 display 切换，宽度瞬间到位：立刻重排就不会出现「正文停在旧尺寸」
  refitViewer(changed ? 0 : REFIT_AFTER_MS);
  if (side === 'right' && !collapsed) requestAnimationFrame(() => {
    const id = rightPanelInCol(1);
    if (id) {
      scrollBodyToBottom(id);
      requestAnimationFrame(() => scrollBodyToBottom(id));
      setTimeout(() => scrollBodyToBottom(id), 0);
    }
  });
}

/** 顶栏像 VS Code 一样提供左右栏的独立收展按钮。 */
function syncSideToggleButtons() {
  for (const side of ['left', 'right']) {
    const btn = document.getElementById(side === 'left' ? 'topbarLeftToggle' : 'topbarRightToggle');
    if (!btn) continue;
    const collapsed = document.body.classList.contains(`no-${side}`);
    const label = collapsed ? tr("展开{0}栏", side === 'left' ? tr("左") : tr("右")) : tr("收起{0}栏", side === 'left' ? tr("左") : tr("右"));
    const icon = collapsed
      ? (side === 'left' ? 'panel-expand-left' : 'panel-expand-right')
      : (side === 'left' ? 'panel-collapse-left' : 'panel-collapse-right');
    btn.replaceChildren(iconEl(icon));
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.setAttribute('aria-pressed', String(!collapsed));
  }
}

function revealRightPanelFromToggle() {
  const last = readRightChoice() || 'chat';
  const id = PANEL_IDS_RIGHT.includes(last) ? last : 'chat';
  if (!state.panels?.[id]) return;
  sideIntent.noRight = false;          // 用户明确要这一边
  sideIntent.pinned.right = true;
  setPanelVisible(id, true);
  applyPanels();                        // 清掉 right-empty（它只在「没有可见面板」时为真）
  applyResponsiveLayout();
}

function bindSideToggleButton(side, btn) {
  if (!btn) return;
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const collapsed = document.body.classList.contains(`no-${side}`)
      || visiblePanelsOfDock(side).length === 0;
    if (collapsed && side === 'left' && visiblePanelsOfDock('left').length === 0) {
      setPanelVisible(readLeftChoice() || 'files', true);
    }
    setSideCollapsed(side, !collapsed, collapsed);
    if (side === 'right' && collapsed && rightPanelInCol(1) === '') {
      revealRightPanelFromToggle();
    }
  });
}

function initLayout() {
  const saved = readUi();
  uiStyle = { ...DEFAULT_UI_STYLE, ...(saved.style || {}) };
  // Upgrade untouched legacy glass defaults once; retain deliberately adjusted values.
  if ((saved.style?.appearanceVersion || 0) < 2 && (!saved.style?.theme || ['glass', 'mist'].includes(saved.style.theme))) {
    const previous = { glassTransparency: 76, glassSurfaceTransparency: 80, glassFrost: 32, glassBrightness: 93, glassShadow: 35 };
    for (const [key, value] of Object.entries(previous)) if (saved.style?.[key] === value) uiStyle[key] = DEFAULT_UI_STYLE[key];
    uiStyle.appearanceVersion = 2;
    try { localStorage.setItem('reader.ui', JSON.stringify({ ...saved, style: uiStyle })); } catch {}
  }
  if ((saved.style?.appearanceVersion || 0) < 3) {
    for (const [key, oldDefault] of Object.entries({ glassRadius: 24, glassShadow: 48, glassCrystal: 55 })) {
      if (uiStyle[key] === oldDefault) uiStyle[key] = DEFAULT_UI_STYLE[key];
    }
    uiStyle.appearanceVersion = 3;
    try { localStorage.setItem('reader.ui', JSON.stringify({ ...saved, style: uiStyle })); } catch {}
  }
  // Normalize the old narrow slider while preserving its light-theme colors.
  if ((saved.style?.appearanceVersion || 0) < 4) {
    if (Number.isFinite(Number(saved.style?.glassBrightness))) {
      const legacyDefault = (saved.style.appearanceVersion || 0) < 2
        && (!saved.style.theme || ['glass', 'mist'].includes(saved.style.theme)) && saved.style.glassBrightness === 93;
      uiStyle.glassBrightness = legacyDefault ? 0 : Math.round(clamp((Number(saved.style.glassBrightness) - 92) / 8 * 100, 0, 100));
    }
    uiStyle.appearanceVersion = 4;
    try { localStorage.setItem('reader.ui', JSON.stringify({ ...saved, style: uiStyle })); } catch {}
  }
  const brightness = glassValue('glassBrightness');
  if (uiStyle.glassBrightness !== brightness) {
    uiStyle.glassBrightness = brightness;
    try { localStorage.setItem('reader.ui', JSON.stringify({ ...saved, style: uiStyle })); } catch {}
  }
  applyUiStyle();
  // 外观是所有窗口共用的长期偏好：别的窗口改了（storage 事件只发给其他窗口），这里当场跟上，
  // 也避免本窗口下次 saveUi() 用过期的 uiStyle 把别人刚改的主题 / 字号写回去。
  window.addEventListener('storage', syncUiStyleFromStorage);
  if (saved.leftW) { sideBaseW.left = saved.leftW; document.documentElement.style.setProperty('--left-w', `${saved.leftW}px`); }
  if (saved.rightW) {
    /**
     * 存档里的宽度先按当前窗口的上限夹一下：右栏的上限随窗口变（大屏最多半屏，
     * 见 rightSideMaxW）。比如在 2560 宽的窗口上拖过 1280，换到 1920 的窗口打开时
     * 不该一上来就占掉 2/3 —— 夹到 960，本次打开按这个宽度算，存档里的原值不动。
     */
    const rightW = Math.min(saved.rightW, rightSideMaxW());
    sideBaseW.right = rightW;
    document.documentElement.style.setProperty('--right-w', `${rightW}px`);
  }
  // 只恢复「用户意图」；自动收起由 applyResponsiveLayout() 按当前窗口宽度当场算
  sideIntent.noLeft = !!saved.noLeft;
  sideIntent.noRight = !!saved.noRight;
  const dockedRightVisible = PANEL_IDS_RIGHT.some((id) => state.panels[id]?.visible && state.panels[id].dock === 'right');
  if (dockedRightVisible && saved.noRight === undefined) sideIntent.noRight = false;
  applyResponsiveLayout();

  bindSideToggleButton('left', $('#topbarLeftToggle'));
  bindSideToggleButton('right', $('#topbarRightToggle'));
  syncSideToggleButtons();

  bindSplitter($('#splitLeft'), '--left-w', 150, 520, COLLAPSE_BELOW.left);
  // 右栏上限是函数：大屏幕上跟着窗口变宽（最多到窗口一半），见 rightSideMaxW
  bindSplitter($('#splitRight'), '--right-w', 240, rightSideMaxW, COLLAPSE_BELOW.right);
  initRails();

  // 窗口尺寸变化：先让「明确展开」的豁免作废（自动规则重新生效），再重算
  window.addEventListener('resize', debounce(() => {
    sideIntent.pinned.left = false;
    sideIntent.pinned.right = false;
    if (applyResponsiveLayout()) refitViewer(0);
  }, 120));
}

function initRails() {
  const targets = { files: 'files', outline: 'outline', notes: 'notes', rel: 'relations' };
  $$('#railLeft .rail-btn').forEach((btn) => {
    btn.onclick = () => {
      const id = targets[btn.dataset.rail];
      if (!id) return;
      const expanded = !document.body.classList.contains('no-left');
      const wasVisible = !!state.panels?.[id]?.visible;
      if (expanded && wasVisible) {
        setSideCollapsed('left', true, true);
        syncRailActive();
        return;
      }
      rememberLeftChoice(id);            // 点活动栏出来的就是点的这一个，并且记住它
      setSideCollapsed('left', false, true);
      setPanelVisible(id, true);         // 内部会把左栏其余三块收起（一次只开一个）
      if (id === 'relations') ensureRelationsBuilt();   // 打开「参考文献」= 按需整理的触发点
      syncRailActive();
      // 展开是 display 切换，同步量一次布局就能滚（roll 的是 .side.left 这个滚动容器）。
      // 面板正浮着的时候别去滚它 —— 浮窗是 fixed 的，滚它只会把外层容器带偏。
      if (state.panels?.[id]?.dock !== 'float') {
        const target = panelEl(id);
        if (target) target.scrollIntoView({ block: 'start' });
      }
    };
  });
  const rightBtn = $('#railRightBtn');
  function openRightPanelFromRail() {
    const last = readRightChoice() || 'chat';
    const id = PANEL_IDS_RIGHT.includes(last) ? last : 'chat';
    const p = state.panels?.[id];
    if (!p) return;
    sideIntent.noRight = false;          // 用户明确要这一边
    sideIntent.pinned.right = true;
    setPanelVisible(id, true);
    applyPanels();                        // 清掉 right-empty（它只在「没有可见面板」时为真）
    applyResponsiveLayout();
  }
  if (rightBtn) rightBtn.onclick = () => {
    if (document.body.classList.contains('right-empty')) {
      openRightPanelFromRail();
    } else {
      const id = rightPanelInCol(1) || rightPanelInCol(2) || '';
      if (id) rememberRightChoice(id);
      setSideCollapsed('right', false, true);
    }
  };
  syncRailActive();
}



const WINDOW_IPC = typeof window !== 'undefined'
  && !!window.ipc && typeof window.ipc.postMessage === 'function';

function windowAction(type, extra) {
  if (!WINDOW_IPC) return;
  try { window.ipc.postMessage(JSON.stringify({ type, ...(extra || {}) })); } catch { /* 壳没接住就算了 */ }
}

/* ------------------------------------------------------------ 全屏
   桌面壳里走窗口 IPC（tao 真正无边框全屏，盖住任务栏；退出恢复原窗口大小）；
   浏览器里降级用 Fullscreen API。只改变窗口大小，导航与阅读控件保持可用，Esc 退出。 */
function fullscreenActive() {
  return !!(document.fullscreenElement || document.body.classList.contains('window-fullscreen'));
}

function applyFullscreenUi(on) {
  const active = !!on;
  document.body.classList.toggle('window-fullscreen', active);
  const btn = $('#fullscreenBtn');
  if (!btn) return;
  btn.classList.toggle('on', active);
  btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  btn.setAttribute('aria-label', active ? tr("退出全屏") : tr("进入全屏"));
  btn.title = active ? tr("退出全屏（Esc）") : tr("全屏　F11");
}

let nativeFullscreenRequest = null;
function waitForNativeFullscreen(want) {
  return new Promise(resolve => {
    let acknowledged = false, quietSince = performance.now(), frame = 0, stableFrames = 0;
    let width = innerWidth, height = innerHeight;
    const changed = () => { quietSince = performance.now(); stableFrames = 0; };
    const stateChanged = event => { acknowledged = event.detail?.fullscreen === want; changed(); };
    const done = ok => {
      clearTimeout(timeout); cancelAnimationFrame(frame);
      window.removeEventListener('resize', changed);
      window.removeEventListener('prt:window-state', stateChanged);
      resolve(ok);
    };
    const check = () => {
      if (innerWidth !== width || innerHeight !== height) { width = innerWidth; height = innerHeight; changed(); }
      if (acknowledged && performance.now() - quietSince >= 80 && ++stableFrames >= 2) { done(true); return; }
      frame = requestAnimationFrame(check);
    };
    window.addEventListener('resize', changed);
    window.addEventListener('prt:window-state', stateChanged);
    const timeout = setTimeout(() => done(false), 2200);
    frame = requestAnimationFrame(check);
  });
}
async function toggleFullscreen(force) {
  const want = force === undefined ? !fullscreenActive() : !!force;
  if (WINDOW_IPC) {
    if (nativeFullscreenRequest) {
      if (nativeFullscreenRequest.want === want) return nativeFullscreenRequest.promise;
      await nativeFullscreenRequest.promise;
    }
    if (want === fullscreenActive()) return true;
    // IPC dispatch is not completion: WebView2 must receive the final native
    // size before Book view measures and renders its new page layout.
    const promise = waitForNativeFullscreen(want);
    const request = nativeFullscreenRequest = { want, promise };
    windowAction('fullscreen', { on: want });
    try { return await promise; }
    finally { if (nativeFullscreenRequest === request) nativeFullscreenRequest = null; }
  }
  try {
    if (want) {
      if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen();
      }
      applyFullscreenUi(true);
      flashHint(tr("已进入全屏 · 按 Esc 退出"));
    } else {
      if (document.fullscreenElement && document.exitFullscreen) await document.exitFullscreen();
      applyFullscreenUi(false);
    }
  } catch {
    // 浏览器拒绝（比如没有用户手势）不假装成功
    flashHint(tr("当前窗口不允许全屏"));
  }
}

document.addEventListener('fullscreenchange', () => {
  if (!WINDOW_IPC) applyFullscreenUi(!!document.fullscreenElement);
  if (!document.fullscreenElement && !WINDOW_IPC && immersiveReading?.active) void immersiveReading.setActive(false);
});

/** Rust 侧窗口状态变化时用 evaluate_script 调它（最大化图标 / 全屏沉浸式布局） */
window.__prtWindowState = (state) => {
  document.body.classList.toggle('window-maximized', !!(state && state.maximized));
  applyFullscreenUi(!!(state && state.fullscreen));
  window.dispatchEvent(new CustomEvent('prt:window-state', { detail: state }));
};

function initWindowChrome() {
  // 全屏按钮两种环境都要能点（浏览器里没有窗口控件，但有 Fullscreen API）
  $('#fullscreenBtn')?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    toggleFullscreen();
  });

  // 没有壳：不显示窗口控件，也不装拖动热区（浏览器里这些动作没有意义）
  if (!WINDOW_IPC) { document.body.classList.add('no-window-chrome'); return; }

  for (const btn of document.querySelectorAll('[data-window-control]')) {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      windowAction(btn.dataset.windowControl);
    });
  }

  /* 标题区 = 顶栏上没有控件的那些地方（VS Code 的 drag-region 也是这个口径：
     按钮/输入框/链接自己在上面，其余整条可拖）。 */
  const bar = $('#topbar');
  const isChromeBlank = (t) => !(t instanceof Element)
    || !t.closest('button, input, select, textarea, a, label, [role=tab], [contenteditable], [data-no-drag]');
  if (bar) {
    bar.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || !isChromeBlank(e.target)) return;
      e.preventDefault();
      windowAction('drag');
    });
    bar.addEventListener('dblclick', (e) => {
      if (!isChromeBlank(e.target)) return;
      e.preventDefault();
      windowAction('maximize');
    });
  }

  for (const dir of ['n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se']) {
    const strip = el('div', { class: 'win-resize', dataset: { dir }, 'aria-hidden': 'true' });
    strip.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      windowAction('resize', { dir });
    });
    document.body.append(strip);
  }

  // 窗口失焦 → 标题栏整体变淡（VS Code 的 `.titlebar.inactive > * { opacity:.6 }`）
  const syncFocus = () => document.body.classList.toggle('window-blurred', !document.hasFocus());
  window.addEventListener('focus', syncFocus);
  window.addEventListener('blur', syncFocus);
  syncFocus();
}

function initTopbar() {
  if (!$('#topbar')) return;
  document.body.classList.remove('topbar-auto', 'topbar-near');
  document.body.classList.add('topbar-static');
  initReaderToolbar();
  $('#themeToggle').onclick = () => {
    const theme = uiStyle.theme === 'dark' ? (uiStyle.lastLightTheme === 'light' ? 'light' : 'glass') : 'dark';
    uiStyle = { ...uiStyle, theme };
    applyUiStyle();
    saveUi();
    fillUiSettings();
    viewer?.refreshPaper?.();
  };
  const home = $('#homeBtn');
  if (home) home.onclick = () => {
    const intendedView = pendingMainView?.view || activeMainView
      || (agentWorkspaceView === 'full' ? 'alina' : document.body.classList.contains('reading') ? 'reader' : 'library');
    if (intendedView === 'library') {
      if (readablePaper()) void returnToReader();
      return;
    }
    void showHome();
  };
  // sessions.js owns the header menu; one click must open only one surface.
}

/** 左栏当前该高亮哪个图标：优先「此刻真正显示着的那一块」，都没有就退回上次的选择 */
function leftActiveId() {
  const shown = PANEL_IDS.find((id) => !isRightPanel(id) && state.panels?.[id]?.dock === 'left' && state.panels[id].visible);
  return shown || readLeftChoice();
}

/** 把高亮落到图标上（aria-current 也一起，读屏能跟上） */
function syncRailActive() {
  const active = leftActiveId();
  for (const btn of $$('#railLeft .rail-btn')) {
    const id = { files: 'files', outline: 'outline', notes: 'notes', rel: 'relations' }[btn.dataset.rail];
    const on = id === active && !document.body.classList.contains('no-left');
    btn.classList.toggle('active', on);
    if (on) btn.setAttribute('aria-current', 'true');
    else btn.removeAttribute('aria-current');
  }
}

function ensurePanel(id, def) {
  const p = state.panels[id];
  let node = panelEl(id);
  if (!node) {
    // 文件块：DOM 里就是左栏顶部那条 .side-head（筛选框 / 拖入区 / 文件列表是它的兄弟节点，
    // 所以收起时用 CSS 的 .side-head[data-collapsed] + 相邻兄弟规则把它们一起收起来）
    if (id === 'files') {
      node = $('#leftSide .side-head');
      if (!node) return null;
      node.classList.add('panel');
    } else {
      // 左栏三块的节点按结构位置认领（第 1 个 section.sec = 目录、第 2 个 = 笔记、
      // 第 3 个 = 参考文献）。这里不能只靠 [data-panel] 查：那段属性是本函数第一次跑时才写上去的，
      // 第一次进来时 DOM 里根本还没有这个标记，查不到就会把三个面板全漏掉、顺序也排不动。
      const idx = PANEL_DEFS.filter((d) => d.dock === 'left').findIndex((d) => d.id === id) - 1;
      if (idx >= 0) node = $$('#leftSide > section.sec')[idx] || null;
      // 右栏两块不在这里建：它们由 ensureBlock() 现建（本来就不是静态 DOM）
      if (!node) return null;
    }
  }
  node.dataset.panel = id;
  node.dataset.dock = p.dock;

  const head = panelHeadEl(id);
  if (head && !head.dataset.panelBound) {
    head.dataset.panelBound = '1';
    bindPanelHead(id, head);
    // VS Code 式操作行：✕ 隐藏
    if (!head.querySelector(':scope > .panel-actions')) head.append(panelActions(id));
  }
  // 参考文献默认只露出标题栏；标题本身就是明确入口，点击即可展开。
  // 展开这一下是「按需整理」的触发点之一（另一处是左栏活动栏的图标）：用户真的打开了
  // 这一块才去解析全文引用，打开论文本身不再后台跑一遍。
  // 其它面板保留原来的标题栏行为，避免误触改变文件/目录/笔记的布局。
  if (id === 'relations' && head && !head.dataset.relationClickBound) {
    head.dataset.relationClickBound = '1';
    head.title = tr("点击展开或收起参考文献");
    head.addEventListener('click', (e) => {
      if (e.target?.closest?.('button, input, select, a')) return;
      togglePanelCollapsed(id);
      if (!state.panels[id].collapsed) ensureRelationsBuilt();
    });
  }
  node.classList.toggle('hidden', !p.visible);
  node.classList.toggle('panel-collapsed', p.collapsed);
  if (p.collapsed) node.setAttribute('data-collapsed', '');
  else node.removeAttribute('data-collapsed');
  if (head) head.setAttribute('aria-expanded', String(!p.collapsed));
  // 折叠 = 把 .ai-body（可滚动的那一层）从布局里摘掉，滚动位置本来会跟着丢；记一下补回来。
  // 位置同样挂在节点自己的 __prtScrollTop 上（与 rememberBlockScroll 一套口径）。
  if (p.dock !== 'right') return node;
  const body = state.blockMeta[id]?.body;
  if (!body) return node;
  if (p.collapsed) body.__prtScrollTop = body.scrollTop;
  else if (body.__prtScrollTop > 0) body.scrollTop = body.__prtScrollTop;
  return node;
}

function bindSplitter(node, cssVar, min, max, collapseBelow) {
  if (!node) return;
  const isLeft = cssVar === '--left-w';
  const side = isLeft ? 'left' : 'right';
  /**
   * 上限允许传函数：右栏的上限跟着窗口宽度变（大屏最多半屏，见 rightSideMaxW），
   * 左栏还是常量。函数每次用到的那一刻才求值 —— 拖动途中窗口尺寸变了，
   * 也不会拿着旧上限把宽度夹回去。
   */
  const maxOf = () => (typeof max === 'function' ? max() : max);
  // 拖动 / 键盘微调 = 用户在改宽度意图，同步记进 sideBaseW。
  // （布局自动让宽走的是 document.documentElement.style.setProperty，不经过这里，
  //   所以「用户的宽度」和「这一刻生效的宽度」不会被搅在一起。）
  const setW = (px) => {
    const v = Math.round(px);
    document.documentElement.style.setProperty(cssVar, `${v}px`);
    sideBaseW[side] = v;
  };
  /**
   * 拖动时的下限：允许拖进「收起判定区」（比 min 再低一点）。
   * 否则 min=150/240 永远够不到 140/200 的阈值，4.4 就是死代码。
   * 注意这没改「展开后」的下限 —— 松手落在 [拖动下限, min) 之间会被夹回 min。
   */
  const dragFloor = Math.min(min, collapseBelow - 1);

  node.tabIndex = 0;
  node.setAttribute('role', 'separator');
  node.setAttribute('aria-orientation', 'vertical');
  node.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    const current = parseInt(getComputedStyle(document.documentElement).getPropertyValue(cssVar), 10) || min;
    const delta = (isLeft ? (e.key === 'ArrowRight' ? 16 : -16) : (e.key === 'ArrowLeft' ? 16 : -16));
    setW(clamp(current + delta, min, maxOf()));
    saveUi();
    refitViewer(REFIT_AFTER_MS);   // 宽度带过渡，等它走完再量正文
  });

  let startX = 0;
  let startW = 0;
  let dragFrame = 0;
  let pendingW = null;
  let endEffects = null;
  let lastDownAt = 0;      // 双击判定：两次 pointerdown 挨得很近、且位置几乎没动
  let lastDownX = 0;
  let lastToggleAt = 0;    // pointerdown 自检和原生 dblclick 只能有一个生效，别翻两次

  /** 双击分隔条 = 切换该侧收起 / 展开（用户手动行为，写 reader.ui） */
  const toggleSide = () => {
    const now = Date.now();
    if (now - lastToggleAt < 300) return;
    lastToggleAt = now;
    setSideCollapsed(side, !(side === 'left' ? sideIntent.noLeft : sideIntent.noRight));
  };

  const move = (e) => {
    const dx = e.clientX - startX;
    if (Math.abs(dx) > 4) lastDownAt = 0;   // 这是一次真拖动，别让下一次 pointerdown 被当成双击
    // 左栏往右拖变宽；右栏往左拖才是变宽
    const w = clamp(isLeft ? startW + dx : startW - dx, dragFloor, maxOf());
    pendingW = w;
    if (!dragFrame) dragFrame = requestAnimationFrame(() => {
      dragFrame = 0;
      if (pendingW !== null) { setW(pendingW); pendingW = null; }
      if (viewer?._fitMode && viewer.container.clientWidth !== viewer._fitViewportWidth) viewer.fitWidth();
    });
    node.classList.toggle('will-collapse', w < collapseBelow);
  };
  const up = () => {
    if (dragFrame) cancelAnimationFrame(dragFrame);
    dragFrame = 0;
    if (pendingW !== null) { setW(pendingW); pendingW = null; }
    endEffects?.(); endEffects = null;
    node.classList.remove('dragging', 'will-collapse');
    document.body.classList.remove('dragging');
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    window.removeEventListener('blur', up);
    const finalW = cssPx(cssVar, startW);
    if (finalW < collapseBelow) {
      // 拖到阈值以下 = 用户主动把这一侧拖没了：等同手动收起，要写进 reader.ui；
      // 宽度恢复成这一侧的记忆宽度（这次拖动开始前的宽度），下次展开还是这么宽
      setW(startW);
      setSideCollapsed(side, true);
      viewer?.setViewportResizing(false);
      return;
    }
    const settled = clamp(finalW, min, maxOf());
    setW(settled);
    applyResponsiveLayout();
    saveUi();
    // 只有「从收起判定区夹回 min」这种宽度真的在动的情况才需要等过渡结束
    refitViewer(Math.abs(settled - finalW) > .5 ? REFIT_AFTER_MS : 0);
    viewer?.setViewportResizing(false);
  };
  node.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    // 双击：不要产生一次 0px 的拖动（虽然 0px 拖动本身不会误判成收起，但会白存一次 reader.ui）
    const now = Date.now();
    if (now - lastDownAt < 350 && Math.abs(e.clientX - lastDownX) <= 4) {
      lastDownAt = 0;
      toggleSide();
      return;
    }
    lastDownAt = now;
    lastDownX = e.clientX;
    startX = e.clientX;
    startW = parseInt(getComputedStyle(document.documentElement).getPropertyValue(cssVar), 10) || 240;
    node.classList.add('dragging');
    document.body.classList.add('dragging');
    endEffects?.(); endEffects = beginDragEffects();
    viewer?.setViewportResizing(true);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    window.addEventListener('blur', up);
  });
  // 原生 dblclick 兜底（pointerdown 上 preventDefault 之后，各浏览器行为不完全一致）
  node.addEventListener('dblclick', (e) => { e.preventDefault(); toggleSide(); });
}

function readUi() {
  try { return JSON.parse(localStorage.getItem('reader.ui') || '{}'); } catch { return {}; }
}

function syncUiStyleFromStorage(event) {
  // The shared style lives in the main record; secondary windows read it through windowStorage.
  if (event.key !== 'reader.ui' || event.storageArea !== window.localStorage) return;
  const style = readUi().style;
  if (!style || typeof style !== 'object') return;
  const old = uiStyle;
  uiStyle = { ...DEFAULT_UI_STYLE, ...style };
  applyUiStyle();
  if (old.theme !== uiStyle.theme || old.paper !== uiStyle.paper || old.nightSaturation !== uiStyle.nightSaturation
    || old.nightBrightness !== uiStyle.nightBrightness) viewer?.refreshPaper?.();
  if (!$('#settingsModal')?.classList.contains('hidden')) fillUiSettings();
}

/**
 * 左栏「上次选中的是哪一块」。用途只有一个：活动栏收起时，点已被选中的那个图标要能
 * 原样展开回同一块，而不是随便挑一个。所以它必须持久化，跟着 reader.ui 一起走。
 * （点活动栏里别的图标会立刻改写它；点左栏内部那块图标则会把它清空，语义交给「此刻显示谁」。）
 */
function readLeftChoice() {
  const v = readUi().leftActive;
  return ['files', 'outline', 'notes', 'relations'].includes(v) ? v : 'files';
}
function rememberLeftChoice(id) {
  if (!['files', 'outline', 'notes', 'relations'].includes(id)) return;
  try {
    const old = readUi();
    old.leftActive = id;
    localStorage.setItem('reader.ui', JSON.stringify(old));
  } catch { /* 忽略 */ }
}

/** 右栏的对应项：右侧活动栏按钮「打开一块」时用哪一块（与左栏 leftActive 对称）。 */
function readRightChoice() {
  const v = readUi().rightActive;
  return ['translate', 'chat'].includes(v) ? v : '';
}
function rememberRightChoice(id) {
  if (!['translate', 'chat'].includes(id)) return;
  try {
    const old = readUi();
    old.rightActive = id;
    localStorage.setItem('reader.ui', JSON.stringify(old));
  } catch { /* 忽略 */ }
}

function saveUi() {
  const old = readUi();
  localStorage.setItem('reader.ui', JSON.stringify({
    ...old,
    // 存用户意图的宽度（sideBaseW），不是这一刻实际生效的宽度 ——
    // 窄窗下侧栏会让宽，把让宽后的值存下来等于把用户拖好的宽度改掉（同 autoCollapse 的纪律）。
    leftW: Math.round(sideBaseW.left) || 241,
    rightW: Math.round(sideBaseW.right) || 436,
    // 只存「用户意图」：窗口太窄导致的自动收起（state.autoCollapse）不能写进来，
    // 否则窄窗用过一次之后，下次开宽窗也还是收起的
    noLeft: !!sideIntent.noLeft,
    noRight: !!sideIntent.noRight,
    // 左栏活动栏「上次选中的是哪一块」（见 readLeftChoice 的注释）
    leftActive: readLeftChoice(),
    style: { ...old.style, ...uiStyle },
  }));
}

/** 浅色主题下的纸面米白 —— 深色主题下也用它（常量必须在 applyUiStyle 之前定义） */
const PAPER_TINT_LIGHT = (v) => {
  const s = String(v || '').trim();
  if (!/^#[0-9a-fA-F]{6}$/.test(s)) return '#F8F1DF';
  const r = parseInt(s.slice(1, 3), 16), g = parseInt(s.slice(3, 5), 16), b = parseInt(s.slice(5, 7), 16);
  // 太深的纸色（深色主题的 #2A2721）不能当纸面用：白纸黑字的文档一旦变成深纸黑字就没法读了
  return ((r * 299 + g * 587 + b * 114) / 1000) < 140 ? '#F8F1DF' : s;
};

function applyUiStyle() {
  const root = document.documentElement;
  const style = uiStyle;
  const retiredTheme = { sand: 'light', mist: 'glass', sage: 'light', fjord: 'dark', plum: 'dark', graphite: 'dark', black: 'dark',
    system: window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'glass' }[style.theme];
  if (retiredTheme) {
    style.theme = retiredTheme;
    try {
      const saved = readUi();
      saved.style = { ...saved.style, theme: retiredTheme };
      localStorage.setItem('reader.ui', JSON.stringify(saved));
    } catch { /* 存储不可用时仍应用对应主题 */ }
  }
  if (!['light', 'dark', 'glass'].includes(style.theme)) style.theme = 'glass';
  root.dataset.theme = style.theme;
  root.dataset.citationDisplay = citationDisplayMode();
  if (style.theme !== 'dark') style.lastLightTheme = style.theme;
  $('#themeToggle')?.setAttribute('aria-pressed', String(style.theme === 'dark'));
  document.body.dataset.density = ['compact', 'standard', 'comfortable'].includes(style.density) ? style.density : 'standard';
  root.style.setProperty('--ai-fs', `${clamp(Number(style.fontSize) || DEFAULT_UI_STYLE.fontSize, READ_FS_MIN, READ_FS_MAX)}px`);
  root.style.setProperty('--ai-lh', `${clamp(Number(style.lineHeight) || 1.72, 1.45, 2.05)}`);
  root.style.setProperty('--ai-code-fs', `${clamp(Number(style.codeSize) || 12, 10, 15)}px`);
  // 文字列宽：可以直接拖右栏里文字块的左右边沿改（见 initTextEdgeHandle），
  // 写的就是 uiStyle.maxWidth —— 夹取范围与拖动那边共用常量，不会出现「拖到 1200 却只生效 920」。
  root.style.setProperty('--ai-max-width', `${clamp(Number(style.maxWidth) || DEFAULT_UI_STYLE.maxWidth, TEXT_COL_MIN, TEXT_COL_MAX)}px`);
  root.style.setProperty('--ai-opacity', `${clamp(Number(style.opacity) || 1, .82, 1)}`);
  root.style.setProperty('--surface-opacity', `${clamp(Number(style.opacity) || 1, .82, 1)}`);
  // 界面尺度：--ui-fs-app 只带界面文字（设置里的「界面字号」；--ui-fs 及其派生档由它 calc 出来，
  // 不碰 --ai-fs，也不影响控件高度与 PDF 渲染比例），
  // --ctl-scale 只带控件尺寸（不影响界面文字，也不影响阅读字号）
  root.style.setProperty('--ui-fs-app', `${uiFontSizePx(style.uiFontSize)}px`);
  root.style.setProperty('--ctl-scale', `${ctlScaleOf(style.controlSize)}`);
  root.style.setProperty('--home-scale', String(clamp(Number(style.homeZoom) || DEFAULT_UI_STYLE.homeZoom, 70, 160) / 100));
  root.style.setProperty('--agent-scale', String(clamp(Number(style.agentZoom) || DEFAULT_UI_STYLE.agentZoom, 70, 160) / 100));
  root.style.setProperty('--glass-paper-opacity', String(1 - glassValue('glassTransparency') / 100));
  root.style.setProperty('--glass-surface-opacity', String(1 - glassValue('glassSurfaceTransparency') / 100));
  // Menus and controls retain a quiet shadow; PDF elevation is independent.
  root.style.setProperty('--glass-shadow-strength', String(48 / 35));
  root.style.setProperty('--glass-crystal', String(glassValue('glassCrystal') / 100));
  root.style.setProperty('--glass-frost', `${glassValue('glassFrost')}px`);
  root.style.setProperty('--glass-radius', `${glassValue('glassRadius')}px`);
  const elevation = glassValue('glassShadow') / 100;
  const shadowInk = style.theme === 'dark' ? '0 0 0' : '84 66 44';
  root.style.setProperty('--pdf-float-shadow', `0 ${2 + elevation * 29}px ${8 + elevation * 48}px ${-2 - elevation * 12}px rgb(${shadowInk} / ${.025 + elevation * .28}), 0 ${1 + elevation * 5}px ${3 + elevation * 10}px -3px rgb(${shadowInk} / ${.02 + elevation * .13})`);
  if (!Object.hasOwn(CARD_MATERIAL_DEFAULTS, style.glassCardMode)) style.glassCardMode = 'liquid';
  root.dataset.cardMaterial = style.glassCardMode;
  updateTranslationMaterial({ enabled: style.theme === 'glass', mode: style.glassCardMode,
    transparency: glassValue('glassCardTransparency'), blur: glassValue('glassCardBlur'), refraction: glassValue('glassCardRefraction') });
  $('#glassCardAppearanceControls')?.classList.toggle('hidden', style.theme !== 'glass');
  $('#glassCardRefractionField')?.classList.toggle('hidden', style.glassCardMode !== 'liquid');
  const backgroundLevel = glassValue('glassBrightness') / 100;
  root.style.setProperty('--workspace-night-level', `${glassValue('glassBrightness')}%`);
  const lightLevel = .92 + backgroundLevel * .08;
  const glassColor = rgb => `rgb(${rgb.map(v => Math.round(v * lightLevel)).join(' ')})`;
  // 20 preserves the accepted subtly warm palette; zero is neutral white.
  const tone = glassValue('glassTone');
  const toneColor = (neutral, subtle, warm) => {
    const [a, b, t] = tone <= 20 ? [neutral, subtle, tone / 20] : [subtle, warm, (tone - 20) / 80];
    return a.map((v, i) => Math.round(v + (b[i] - v) * t));
  };
  const glassBg = glassColor(toneColor([253, 253, 253], [252, 250, 247], [255, 244, 224]));
  const glassBgLow = glassColor(toneColor([248, 248, 248], [246, 242, 235], [248, 231, 203]));
  root.style.setProperty('--glass-tint-rgb', toneColor([239, 239, 239], [239, 227, 208], [242, 208, 151]).join(', '));
  root.style.setProperty('--glass-panel-rgb', toneColor([249, 249, 249], [249, 246, 240], [253, 242, 221]).join(', '));
  root.style.setProperty('--glass-edge-rgb', toneColor([136, 136, 136], [145, 132, 112], [161, 127, 76]).join(', '));
  root.style.setProperty('--glass-bg', glassBg);
  root.style.setProperty('--glass-bg-low', glassBgLow);
  const palette = style.theme === 'dark' ? [[28, 30, 32], [24, 26, 28]] : [[248, 245, 235], [241, 237, 224]];
  const adjusted = rgb => `rgb(${rgb.map(v => Math.round(clamp(v * (style.theme === 'dark' ? backgroundLevel : lightLevel / .93), 0, 255))).join(' ')})`;
  root.style.setProperty('--appearance-bg', style.theme === 'glass' ? glassBg : adjusted(palette[0]));
  root.style.setProperty('--appearance-bg-low', style.theme === 'glass' ? glassBgLow : adjusted(palette[1]));
  root.style.setProperty('--appearance-elev', style.theme === 'dark' ? adjusted([43, 46, 49])
    : glassColor(style.theme === 'glass' ? [255, 254, 252] : [253, 251, 245]));
  root.style.setProperty('--night-paper', '#' + [34, 36, 38].map(v => Math.round(v * backgroundLevel).toString(16).padStart(2, '0')).join(''));
  root.style.setProperty('--night-surface-rgb', [76, 80, 84].map(v => Math.round(v * backgroundLevel)).join(', '));
  $('#glassCrystalField')?.classList.toggle('hidden', style.theme !== 'glass');
  $('#glassToneField')?.classList.toggle('hidden', style.theme !== 'glass');
  root.dataset.nightSaturation = String(glassValue('nightSaturation'));
  root.dataset.nightBrightness = String(glassValue('nightBrightness'));
  const nightInk = (rgb) => `rgb(${rgb.map(v => Math.round(v * glassValue('nightBrightness') / 100)).join(' ')})`;
  root.style.setProperty('--night-ink', nightInk([226, 228, 230]));
  root.style.setProperty('--night-ink-dim', nightInk([186, 189, 192]));
  root.style.setProperty('--night-ink-faint', nightInk([156, 160, 164]));
  root.dataset.motion = style.motion === false ? 'off' : 'on';
  const paperMode = style.paper === 'white' ? 'white' : 'tint';
  const paperTint = getComputedStyle(root).getPropertyValue('--paper-tint').trim();
  // 截图和导出仍用实色纸底；透明只在阅读画布和它独立的玻璃底层生效。
  const exportPaper = style.theme !== 'light' || paperMode === 'white' ? '#FFFFFF' : PAPER_TINT_LIGHT(paperTint);
  root.style.setProperty('--paper', exportPaper);
  root.style.setProperty('--reading-paper', glassColor([1, 3, 5].map(i => parseInt(exportPaper.slice(i, i + 2), 16))));
  $('#nightAppearanceControls')?.classList.toggle('hidden', style.theme !== 'dark');
  /* 双指缩放速度也得跟着 uiStyle 走。设置页改动那条路走 applyUiSettingsFromControls，
     但「恢复默认设置」是直接换 uiStyle 再 applyUiStyle() —— 两条路都要把值推给 viewer，
     否则点完「恢复默认」滑杆回到 1.0、实际手势还是旧速度。 */
  viewer?.setZoomSpeed?.(uiStyle.zoomSpeed);
  applyMessageVisibility();
}

function applyMessageVisibility() {
  for (const node of $$('#aiArea .msg')) {
    node.querySelector('.ref')?.classList.toggle('hidden', !uiStyle.showQuote);
    node.querySelectorAll('.pg, .role .tbtn').forEach((n) => n.classList.toggle('hidden', !uiStyle.showPage));
    node.querySelectorAll('.source-details').forEach((n) => { n.open = !!uiStyle.showSources; });
    const role = node.querySelector('.role');
    if (role) role.classList.toggle('hidden', !node.querySelector('.ava, .pg, .role .tbtn'));
  }
}


function initViewer() {
  viewer = new PdfViewer($('#viewer'), {
    onPageChange: (cur, total) => {
      $('#pageInput').value = String(cur);
      $('#pageCount').textContent = String(total || 0);
      syncFootPage(cur, total);
      immersiveReading?.sync();
      saveProgress();
      // 翻到别的页 = 离开引用所在页：自动清掉橙色高亮（同页内的滚动不触发这里）
      if (quoteState.page && cur !== quoteState.page) clearQuoteHighlight();
    },
    onStatus: (s) => { $('#docName')?.setAttribute('data-status', s || ''); },
    onProgress: (done, total) => {
      const busy = done < total;
      $('#pageInput')?.classList.toggle('busy', busy);
      const box = $('#pageInput');
      if (box) box.title = busy ? tr("正在解析 {0}/{1} 页…", done, total) : '';
    },
    onScale: (scale) => syncZoom(scale),
    /* 双指缩放速度：开局就把存档里的值交给 viewer（触摸屏捏合的跟手倍率），
       之后设置页改动走 viewer.setZoomSpeed()。这样不依赖「先 applyUiStyle 再建 viewer」的顺序。 */
    zoomSpeed: clampZoomSpeed(uiStyle.zoomSpeed),
    onNoteClick: (id) => openNoteEditorById(id),
    /* 正文 [n] 的点击不再走 viewer 回调：热点是 pointer-events:none 的，
       点击由 initSelection 里的 mouseup 用 viewer.citeAt(x,y) 判命中后直接 handleCite()
       （见 2026-10-06「稳定选词」的说明）。 */
  });
  window.__viewer = viewer;
  window.__settings = Settings;   // 方便调试 / 自动化测试
  window.__state = state;

  /* 书签夹取（见 clampPins 的注释）：三类时机各算一次 ——
       · 横向滚动：纸面与阅读区的差值在变；
       · 阅读区尺寸变化：右栏开/关、拖分隔条、改窗口宽度都会让纸面从「放得下」变成「溢出」；
       · 书签被重画：虚拟化换页、缩放重渲染、保存笔记都会删掉重建 `.hl-pin` 节点，
         新节点同样要夹（变量在 .page 上，重建后 CSS 自动生效，这里只是补算新几何）。 */
  const viewerEl = $('#viewer');
  viewerEl.addEventListener('scroll', schedulePinClamp, { passive: true });
  window.addEventListener('resize', schedulePinClamp);
  if (window.ResizeObserver) new ResizeObserver(schedulePinClamp).observe(viewerEl);
  if (window.MutationObserver) {
    new MutationObserver(schedulePinClamp).observe(viewerEl, {
      childList: true, subtree: true, attributes: true, attributeFilter: ['style'],
    });
  }
  // 供自动化测试直接验证「全文上下文」和「相关段落检索」这两块纯逻辑
  window.__ctx = {
    buildDocContext, pickRelevantPages, webSearch, renderScopeMenu, PICK_K, openExternal,
    alignProbe: selectionAlignProbe, clearSelectionState,
    OPS, opById, runOperation, doTranslate, doExplain, send, restoreSession, saveSessionNow, chatJobs, chatViews,
    // 「读懂论文」：四项教学能力 + 学习档案（自动化直接点这些入口，不必去点菜单）
    TEACHING_OPS, teachingOpById, runTeaching, continueWalk, runPrereqItem, runVisual,
    openVisualPicker, detectPageObjects, pageTextOf, collectDocObjects, parsePrereqItems,
    splitPrtBlock, hideStreamTail, renderAnswerHTML, splitNumberedQuestions, renderTeachingExtras, teachingEntryFor,
    get teaching() { return state.teaching; },
    get profile() { return profileStore.data; },
    get profileEnabled() { return profileStore.enabled; },
    profileStore, scheduleMemoryExtraction, parseMemorySuggestions,
    memoryIdle: () => learningMemory.idle(),
    // 扫描件：页型扫描 / 页图 / 图片阅读索引（自动化直接验这条链路）
    startDocProfileScan, ensureScanDigest, pickScanPages, attachPageImages, sendScopeText,
    get docProfile() { return state.docProfile; },
    set docProfile(v) { state.docProfile = v; },
    // 记忆：长期记忆 / 本篇讨论 / 会话滚动摘要（自动化验注入块与清理）
    askProfileBlock, sessionSummaryBlock, paperMemoryBlock, longTermMemoryBlock,
    scheduleSessionSummary, loadPaperMemory, isPaperMemoryOff, setPaperMemoryOff,
    get sessionSummary() { return state.sessionSummary; },
    get paperMemory() { return state.paperMemory; },
    get FULL_LIMIT() { return FULL_LIMIT; },
    jumpToPageWithHistory, jumpToDestWithHistory, returnToPreviousPosition,
    // 引用定位：〔p.N‖原文片段〕 → 跳页 + 橙色高亮 + 取消
    jumpToQuote, clearQuoteHighlight, decoratePageRefs,
    // 引用显示偏好（inline / paragraph / section）：自动化切换后验证排版
    get citationDisplay() { return citationDisplayMode(); },
    setCitationDisplay(mode) {
      if (!CITATION_DISPLAY_MODES.includes(mode)) return citationDisplayMode();
      uiStyle.citationDisplay = mode; applyUiStyle(); saveUi(); fillUiSettings(); rerenderAnswerCitations();
      return citationDisplayMode();
    },
    // 折叠输入框：自动化读状态 / 程序改完内容后重算
    get composerCollapsed() { return !!composerCollapse?.collapsed; },
    syncComposerCollapse: () => composerCollapse?.sync(),
    get quoteState() { return { ...quoteState }; },
    // B 线多标签工作区（P1）：标签列表 / 活动标签 / 开关 / 直接操作
    get tabs() { return tabsStore.tabs.slice(); },
    get activeTab() { return tabsStore.active; },
    get tabsEnabled() { return tabsFeatureEnabled(); },
    get pdfHotAttaches() { return pdfHotAttaches; },
    get pdfHandleCount() { return pdfHandles.size; },
    get docViewCount() { return docViews.size; },
    get currentFolderKey() { return currentFolderKey(); },
    get currentFolder() { return currentFolderPath(); },
    get chatVersion() { return chatVersion; },
    get translateSid() { return TRANSLATE_SID; },
    get lastHotTrace() { return window.__lastHotTrace || null; },
    openDoc, closeTab, activateTab, moveTab, reopenClosedTab, goWelcome, openReaderWindow, windowId,
    get immersiveReading() { return immersiveReading; },
    get activeSession() { return activeSidFor(state.doc?.docId); },
    openAgentWorkspace, openAgentPaper,
    discoverPapers: (query, keywords = [], options = {}) => discoverPapersForQuery(query, keywords, options),
    agentWorkspaceState: () => ({ view: agentWorkspaceView, scope: sessionScopeKey(),
      sid: activeSidFor(state.doc?.docId), name: agentName, handoff: !!agentHandoff, landing: agentLandingActive }),
    newSession, switchSession, deleteSession, clearCurrentSession, loadSessionList, switchFolder,
    // P2.5 Agent 读取：开关（写 localStorage）、默认值、最近一次运行统计
    get agentRead() { return agentReadEnabled(); },
    setAgentRead(on) { writeFlag('reader.agentRead', !!on); return agentReadEnabled(); },
    get agentReadDefault() { return AGENT_READ_DEFAULT; },
    get lastAgent() { return window.__lastAgent || null; },
    agentLoop: runAgentLoop, agentStats, AGENT_TOOL_SPECS,
    // A 线 P3：最近一次提示词渲染的 debug manifest（id/version/hash/tokens/trim；只读，不渲染给用户）
    get promptDebug() {
      try { return __promptDebug(); } catch { return null; }
    },
    // P1.5 引用核验：统计与降级结果（只读，自动化断言用）
    validateCitations, collectAvailablePages, formatPageList,
    get citationStats() { return lastCitationStats; },
    get citationPlan() { return activeCitationPlan ? [...activeCitationPlan.values()] : []; },
    updateSendScope, runSearch, stepHit, searchLibrary, searchLibraryPages, searchScopeLabel,
    get searchScope() { return currentSearchScope(); },
    setSearchScope(scope) { const v = writeSearchScope(scope); try { $('#searchScope')?.querySelectorAll('[data-scope]').forEach((btn) => btn.setAttribute('aria-pressed', btn.dataset.scope === v ? 'true' : 'false')); } catch { /* ignore */ } return v; },
    addToChat, addToTranslate, addImageToChat, removeAttach, flushComposerDrafts,
    // 截图框选（自动化直接验证长截图/双页/缩放；真实入口还是鼠标拖框）
    captureRegionShot,
    renderAttachments, refreshReturnButton,
    // 发送范围（脚本接口；输入框旁的芯片已移除，默认值在设置页「交互与发送」）
    setScopeRange, SCOPE_RANGES, rangeOverview, currentRange,
    get scopeRange() { return currentRange(); },
    // 结果区排布 / 滚动：译文块是 column-reverse（最近的在最上面）
    scrollToNewest, markReversedBodies,
    // 流式渲染目标（自动化造「一条已完成的结果」时走它，与真实链路同一个契约）
    streamTarget,
    // 回答存笔记：允许自动化直接验证存储结构与写入结果
    answerNoteButton, openAnswerNoteEditor, confirmAnswerNote, syncAllAnswerNoteButtons,
    addEntry, finishEntry,
    // 右栏划词：自动化直接验证「问答回答 / 译文里的选区有没有气泡、按钮集对不对」
    rightSelectionHost, onRightSelectionChanged, showBubble, hideBubble,
    // 布局常量：CSS 的 .splitter 宽度与这里的 SPLIT_W 必须一致（有断言盯着）
    SPLIT_W, VIEWER_MIN, RAIL_W,
    get highlights() { return state.highlights; },
    get uiStyle() { return uiStyle; },
    applyUiSettingsFromControls, resetSettings, fillUiSettings,
    // 面板：显隐与重启布局（自动化测试直接用这两条，不必去点界面）
    resetPanels, setPanelVisible,
    // 右栏恒为一栏：译文 / 问答的归属与「这一栏现在开着谁」
    rightColsWanted, colOf, rightPanelInCol,
    // 强制重排
    applyPanels,
    // 测试用：把「多长算太长」调小，才能在没有超长 PDF 的情况下验证索引分支
    setFullLimit(n) { FULL_LIMIT = n; },
  };

  // #returnPosition 已从顶栏删除：「返回原位置」不再占顶栏一格。
  // 逐步回退阅读位置这个能力仍然保留（引用跳转、目录跳转都还在用 jumpToPageWithHistory），
  // 只是不再有那个显式按钮 —— 所以这里用可选链，元素不在也不会抛。
  const retBtn = $('#returnPosition');
  if (retBtn) retBtn.onclick = () => returnToPreviousPosition();

  $('#footPrevPage').onclick = () => viewer.stepPage(-1);
  $('#footNextPage').onclick = () => viewer.stepPage(1);
  $('#footZoomIn').onclick = () => viewer.setScale(viewer.scale * 1.15);
  $('#footZoomOut').onclick = () => viewer.setScale(viewer.scale / 1.15);
  $('#footFitWidth').onclick = () => viewer.fitWidth();

  $('#pageInput')?.addEventListener('change', (e) => {
    const n = parseInt(e.target.value, 10);
    if (!Number.isNaN(n)) viewer.goToPage(n);
    else e.target.value = String(viewer.current);
  });
  $('#pageInput')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } });

  const range = $('#zoomRange');
  if (range) {
    range.addEventListener('input', () => viewer.previewScale(Number(range.value) / 100));
    range.addEventListener('change', () => viewer.commitZoomPreview());
    range.addEventListener('pointerup', () => viewer.commitZoomPreview());
    range.addEventListener('blur', () => viewer.commitZoomPreview());
    range.addEventListener('dblclick', () => viewer.fitWidth());
  }

  let pinchPixels = 0;
  let pinchPoint = null;
  let pinchPdf = null;
  let pinchFrame = 0;
  const flushPinch = () => {
    pinchFrame = 0;
    if (!viewer?.pdf || viewer.pdf !== pinchPdf || !pinchPixels) return;
    // Apply the full gesture in the next display frame. No easing or trailing animation.
    const pixels = pinchPixels;
    pinchPixels = 0;
    const speed = clampZoomSpeed(uiStyle.zoomSpeed);
    viewer.zoomAt(viewer.scale * Math.exp(-pixels * 0.0022 * speed), pinchPoint.x, pinchPoint.y);
  };
  document.addEventListener('wheel', (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    if (!viewer?.pdf || !viewer.container.contains(e.target)) return;
    // Touchpads send Ctrl+wheel for pinch. Ordinary two-finger wheel stays native scrolling.
    const pixels = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? viewer.container.clientHeight : 1);
    if (viewer.pdf !== pinchPdf) pinchPixels = 0;
    pinchPdf = viewer.pdf;
    pinchPixels += pixels;
    pinchPoint = { x: e.clientX, y: e.clientY };
    if (!pinchFrame) pinchFrame = requestAnimationFrame(flushPinch);
  }, { capture: true, passive: false });
}

function refreshReturnButton() {
  refreshReadingEntries();
  // 顶栏那个「返回原位置」按钮已删除，所以这里没有按钮可刷 —— 直接返回。
  // 保留函数本身：__ctx 仍导出它、跳转历史（state.jumpHistory）仍由 recordReaderJump 维护，
  // 测试与将来的入口都还能用。
  const button = $('#returnPosition');
  if (!button) return;
  const stack = state.doc ? state.jumpHistory.get(state.doc.docId) || [] : [];
  button.classList.toggle('hidden', !viewer?.pdf || state.viewerDocId !== state.doc?.docId || !stack.length);
  button.title = stack.length > 1
    ? tr("逐步返回之前的 {0} 个阅读位置", stack.length)
    : tr("返回跳转前的阅读位置");
}

function recordReaderJump() {
  const docId = state.doc?.docId;
  if (!docId || state.viewerDocId !== docId || !viewer?.pdf) return;
  const stack = state.jumpHistory.get(docId) || [];
  stack.push({ docId, ...viewer.capturePosition() });
  if (stack.length > 50) stack.shift();
  state.jumpHistory.set(docId, stack);
  refreshReturnButton();
}

function pageJumpWouldMove(page) {
  const target = clamp(Math.round(Number(page) || 1), 1, viewer?.numPages || 1);
  const top = Number(viewer?.offsets?.[target]);
  const currentTop = Number(viewer?.container?.scrollTop || 0);
  return viewer?.current !== target || !Number.isFinite(top) || Math.abs(currentTop - top) > 4;
}

async function jumpToPageWithHistory(page, options = {}) {
  if (!viewer?.pdf || state.viewerDocId !== state.doc?.docId) return;
  if (pageJumpWouldMove(page)) recordReaderJump();
  return viewer.goToPage(page, options);
}

async function jumpToDestWithHistory(dest, options = {}) {
  if (!viewer?.pdf || state.viewerDocId !== state.doc?.docId) return;
  recordReaderJump();
  return viewer.goToDest(dest, options);
}

async function returnToPreviousPosition() {
  const docId = state.doc?.docId;
  const stack = docId ? state.jumpHistory.get(docId) : null;
  if (!stack?.length || !viewer?.pdf || state.viewerDocId !== docId) return;
  const previous = stack.pop();
  if (previous.docId !== state.doc?.docId) return;
  await viewer.restorePosition(previous);
  refreshReturnButton();
}

function syncFootPage(cur, total) {
  const box = $('#pageInput');
  const tot = $('#pageCount');
  if (box && cur != null) box.value = String(cur);
  if (tot && total != null) tot.textContent = String(total || 0);
}

function syncZoom(scale) {
  const pct = Math.round(scale * 100);
  const lbl = $('#zoomLabel');
  if (lbl) lbl.textContent = `${pct}%`;
  const r = $('#zoomRange');
  if (r && document.activeElement !== r) r.value = String(clamp(pct, Number(r.min), Number(r.max)));
}

async function loadServerState() {
  try {
    const r = await fetch('/api/state');
    if (r.ok) serverState = await r.json();
  } catch { serverState = {}; }
}

let progressSaveChain = Promise.resolve();
function queueProgressSave(payload) {
  const pending = progressSaveChain.catch(() => {}).then(async () => {
    const r = await runWithDeadline(signal => fetch('/api/state', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal,
    }), { timeoutMs: 15000 });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
  });
  progressSaveChain = pending;
  return pending;
}

const saveProgress = debounce(async () => {
  if (!state.doc || !viewer?.pdf || state.viewerDocId !== state.doc.docId || !document.body.classList.contains('reading') || agentWorkspaceView === 'full') return;
  const docs = { ...(serverState.docs || {}) };
  docs[state.doc.docId] = { page: viewer.current, scale: Number(viewer.scale.toFixed(3)), fit: !!viewer._fitMode, ts: Date.now(), name: state.doc.name };
  serverState = { ...serverState, docs, lastDoc: state.doc.docId, lastUrl: state.doc.url, lastName: state.doc.name };
  try {
    await queueProgressSave(serverState);
  } catch (e) {
    toastAction(tr("阅读进度保存失败，当前进度仍在内存中。"), tr("重试"), () => saveProgressNow(), 'err', 10000);
  }
}, 500);

async function saveProgressNow({ silent = false } = {}) {
  if (!state.doc || !viewer?.pdf || state.viewerDocId !== state.doc.docId || !document.body.classList.contains('reading') || agentWorkspaceView === 'full') return;
  const docs = { ...(serverState.docs || {}) };
  docs[state.doc.docId] = { page: viewer.current, scale: Number(viewer.scale.toFixed(3)), fit: !!viewer._fitMode, ts: Date.now(), name: state.doc.name };
  const payload = { ...serverState, docs, lastDoc: state.doc.docId, lastUrl: state.doc.url, lastName: state.doc.name };
  serverState = payload;
  await queueProgressSave(payload);
  if (!silent) toast(tr("阅读进度已保存"), 'ok');
}

let homeReadingState = null;
const agentReaderAnchors = new WeakMap();
const organizerReadingPositions = new Map();

/** Library and Alina temporarily cover the same reader. Only visible reading
 * can replace its snapshot; switching between those surfaces must keep it. */
function rememberReadingWorkspace() {
  if (!document.body.classList.contains('reading') || agentWorkspaceView === 'full'
      || !viewer?.pdf || state.viewerDocId !== state.doc?.docId) return;
  viewer.commitZoomPreview?.();
  homeReadingState = {
    docId: state.doc.docId, path: state.doc.path, pdf: viewer.pdf, page: viewer.current,
    ...viewer.capturePosition(), scrollLeft: viewer.container.scrollLeft,
    fitMode: viewer._fitMode, anchor: viewer._captureAnchor(), agentView: agentWorkspaceView,
    sessionOverride: agentSessionOverride,
    conversation: { pinnedOwner: agentPinnedOwner, folderOverride: agentFolderOverride, paperOverride: agentPaperOverride },
    panels: AI_BLOCKS.map(block => {
      const body = state.blockMeta?.[block.id]?.body;
      return body ? { body, top: body.scrollTop, atEnd: body.scrollHeight - body.clientHeight - body.scrollTop < 60 } : null;
    }).filter(Boolean),
  };
  void saveProgressNow({ silent: true }).catch(() => {
    toast(tr("阅读进度保存失败，当前进度仍在内存中。"), 'err', 5000);
  });
}

function requestMainView(view, options) {
  verrePanel?.close();
  pendingMainView = { view, options };
  return flushMainViewNavigation();
}
function flushMainViewNavigation() {
  if (mainViewDrain || agentNavigationBusy || conversationMoveBusy) return mainViewDrain || Promise.resolve();
  mainViewDrain = (async () => {
    while (pendingMainView && !agentNavigationBusy && !conversationMoveBusy) {
      const next = pendingMainView;
      pendingMainView = null;
      activeMainView = next.view;
      try {
        if (next.view === 'library') await performShowHome();
        else if (next.view === 'alina') await performOpenAgentWorkspace(next.options);
        else await performReturnToReader();
      } catch (error) {
        toast(tr('切换界面失败：{0}', error.message), 'err', 5000);
      } finally {
        activeMainView = null;
      }
    }
  })().finally(() => {
    mainViewDrain = null;
    if (pendingMainView && !agentNavigationBusy && !conversationMoveBusy) void flushMainViewNavigation();
  });
  return mainViewDrain;
}
function readablePaper() {
  const loaded = viewer?.pdf && state.viewerDocId === state.doc?.docId
    && (state.papers.find(paper => (paper.path || paper.name) === state.doc.path)
      || (state.doc.url?.startsWith('blob:') ? state.doc : null));
  const moved = organizerReadingPositions.has(state.doc?.path)
    ? state.papers.find(paper => (paper.path || paper.name) === state.doc.path) : null;
  return loaded || moved || recentDocs()[0] || null;
}
function returnToReader() { return requestMainView('reader'); }
async function performReturnToReader() {
  if (agentNavigationBusy || conversationMoveBusy) return;
  const loaded = viewer?.pdf && state.viewerDocId === state.doc?.docId
    && (state.papers.find(paper => (paper.path || paper.name) === state.doc.path)
      || (state.doc.url?.startsWith('blob:') ? state.doc : null));
  const paper = readablePaper();
  if (!paper) { toast(tr("还没有阅读记录")); return; }
  const saved = homeReadingState?.path === paper.path ? homeReadingState : null;
  const fromAlina = agentWorkspaceView === 'full';
  let readerRevealed = false;
  const reveal = () => {
    const update = () => {
      setAgentWorkspaceView(saved?.agentView === 'docked' ? 'docked' : 'closed');
      setView('reading');
    };
    if (fromAlina && !readerRevealed) agentWorkspace.revealReader(update);
    else update();
    readerRevealed = true;
  };
  agentNavigationBusy = true;
  const surface = $('#rightSide');
  if (surface) surface.inert = true;
  agentWorkspace?.setTransitioning(true);
  try {
    const parking = parkAgentConversation();
    // The PDF is already in memory. Reveal it in this click's frame instead of
    // holding the previous workspace on screen while conversation writes finish.
    if (loaded) {
      sessionsCloseOverlays();
      agentWorkspace?.closePapers();
      dismissAgentHandoff();
      reveal();
    }
    await parking;
    await changeAgentScope(saved?.sessionOverride ?? null, saved?.conversation);
    sessionsCloseOverlays();
    agentWorkspace?.closePapers();
    dismissAgentHandoff();
    if (loaded) await sessionsOpenWorkspace({ choose: !chatViews.has(currentChatKey()) });
    await openDoc(paper);
    if (state.viewerDocId !== paper.docId || !viewer?.pdf) {
      setAgentWorkspaceView('closed');
      setView('home');
      return;
    }
    reveal();
    activateComposerDraft('chat');
    await viewer.refreshPage?.(viewer.current);
  } catch (error) {
    toast(tr("返回阅读失败：{0}", error.message), 'err', 5000);
  } finally {
    if (surface) surface.inert = false;
    agentNavigationBusy = false;
    agentWorkspace?.setTransitioning(false);
    void flushMainViewNavigation();
  }
}

function refreshReadingEntries() {
  const loaded = !!(viewer?.pdf && state.viewerDocId === state.doc?.docId);
  const paper = loaded ? state.doc : recentDocs()[0];
  const label = loaded || homeReadingState ? tr('回到阅读区') : tr('继续阅读');
  const paperName = paper ? paperTitles.label(paper) || paper.label || paper.name : tr('还没有阅读记录');
  const savedPosition = homeReadingState?.path === paper?.path ? homeReadingState : null;
  const page = loaded ? viewer.current : savedPosition?.page || paper?.page || 0;
  const ts = loaded ? Number(serverState.docs?.[paper?.docId]?.ts) || 0 : Number(paper?.ts) || 0;
  const detail = [page ? tr('第 {0} 页', page) : '', ts ? relTime(ts) : ''].filter(Boolean).join(' · ');
  for (const id of ['homeReadingEntry', 'agentReadingEntry']) {
    const button = $(`#${id}`);
    if (!button) continue;
    button.querySelector('.home-reading-kicker, .agent-resume-kicker').textContent = label;
    button.querySelector('.home-reading-title, .agent-resume-name').textContent = paperName;
    button.querySelector('.home-reading-meta, .agent-resume-meta').textContent = detail;
    button.disabled = !paper;
    button.hidden = !paper;
    button.title = paper ? `${label} · ${paper.name}` : tr('还没有阅读记录');
    button.setAttribute('aria-label', button.title);
    button.onclick = () => void returnToReader();
  }
  updateAgentReadingCover(agentWorkspaceView === 'full' ? paper : null);
}

function updateAgentReadingCover(paper) {
  const host = document.querySelector('#agentReadingEntry .agent-resume-icon');
  if (!host) return;
  const book = paper && (state.papers.find(p => p.url === paper.url) || paper);
  const key = book?.url ? JSON.stringify([book.url, book.mtime, book.size]) : '';
  if ((host.dataset.cover || '') === key) return;
  host.dataset.cover = key;
  agentReadingCoverRequest?.abort();
  agentReadingCoverRequest = null;
  host.querySelector('img')?.remove();
  if (!key) return;
  const cached = shelfCovers.peek(shelfThumbnailKey(book));
  const show = dataUrl => {
    if (host.dataset.cover === key) host.append(el('img', { src: dataUrl, alt: '', decoding: 'async' }));
  };
  if (cached?.url) { show(cached.url); return; }
  const request = new AbortController();
  agentReadingCoverRequest = request;
  renderPdfPageImage(book.url, 1, { signal: request.signal, maxDim: 120, quality: .7 })
    .then(({ dataUrl }) => { if (!request.signal.aborted) show(dataUrl); })
    .catch(() => { /* The title and actual last page remain available. */ })
    .finally(() => { if (agentReadingCoverRequest === request) agentReadingCoverRequest = null; });
}

async function followVerreSource(id, current) {
  let { source } = await integrationRequest('verre-source', { action: 'read', id });
  // Keep links created by the original preview readable on the same origin.
  source ??= JSON.parse(localStorage.getItem('verre-source-' + id) || 'null');
  if (!source) throw new Error('Missing source');
  const live = await integrationCall('prt_get_paper', { paperId: source.paperId, documentRevision: source.revision });
  if (!current()) return;
  if (live.documentRevision !== source.revision) throw new Error('Paper changed');
  let paper = citationPaperByKey(source.paperId);
  if (!paper || paper.documentRevision !== source.revision || paper.path !== live.path) {
    await refreshPaperList();
    paper = citationPaperByKey(source.paperId);
  }
  if (!current()) return;
  if (!paper || paper.documentRevision !== source.revision) throw new Error('Paper changed');
  verrePanel.close();
  setAgentWorkspaceView('closed');
  setView('reading');
  await openDoc(paper);
  const epoch = documentViewSeq;
  const same = () => !verrePanel.active && documentViewSeq === epoch && state.viewerDocId === paper.docId
    && state.doc?.paperId === source.paperId && state.doc.documentRevision === source.revision;
  if (same() && !await viewer.highlightQuote(source.page, source.text, { isCurrent: same, rectsByPage: source.rects }) && same()) {
    toast(tr('无法定位这条引用，论文可能已被替换或移除。'), 'err');
  }
}

function setAgentWorkspaceView(view) {
  if (view === 'full' && agentWorkspaceView !== 'full' && viewer?.pdf
    && viewer.container.clientWidth > 0 && viewer.container.clientHeight > 0) {
    viewer.commitZoomPreview?.();
    agentReaderAnchors.set(viewer.pdf, { anchor: viewer._captureAnchor(), scrollLeft: viewer.container.scrollLeft });
  }
  agentWorkspaceView = view;
  if (view !== 'full') setAgentLanding(false);
  agentWorkspace?.setView(view);
  refreshReadingEntries();
  tabsSyncBar();
  if ($('#chatInput') && rightPanelInCol(1) !== 'translate') {
    $('#chatInput').placeholder = view === 'full' ? tr('描述想找的论文，或直接聊聊…') : tr('问点什么…');
  }
  renderSessionBar();
  updateComposerHint();
}
function updateAgentRecentSessions() {
  if (!agentWorkspace) return;
  const full = agentWorkspaceView === 'full';
  agentWorkspace.setRecentConversations(full ? sessionsGetList() : [], full ? activeSidFor(state.doc?.docId) : '');
}
function latestAgentConversation() {
  return sessionsGetList().filter(row => !row.archived && row.count > 0)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0] || null;
}
function setAgentLanding(on) {
  agentLandingActive = !!on;
  if (agentWorkspaceView === 'full' && effectiveSessionScopeMode() === 'global') agentGlobalLanding = !!on;
  const recent = on ? latestAgentConversation() : null;
  agentWorkspace?.setLanding(!!on, { hasRecent: !!recent, recentTitle: recent?.title || '',
    recentDetail: recent ? tr('{0} 条消息 · {1}', recent.count, relTime(recent.updatedAt)) : '' });
  composerCollapse?.sync();
}
function dismissAgentHandoff() {
  agentHandoff = null;
  agentWorkspace?.hideHandoff();
}
function finishAgentNaming() {
  writeFlag('reader.agent.namingSeen', true);
  agentWorkspace?.closeNameSetup();
}
function refreshAgentTitle() {
  if (agentWorkspaceView !== 'full') return;
  const label = effectiveSessionScopeMode() === 'folder' ? `${agentName} · ${folderDisplayName(sessionFolderPath())}` : agentName;
  $('#docName').textContent = label;
  $('#docName').title = label;
  document.title = `${label} · prt`;
}
async function parkAgentConversation() {
  saveComposerDraft();
  persistSession.cancel?.();
  if (sessionSaveInFlight) await sessionSaveInFlight;
  if (hasChatScope() && !sessionsIsEntryMode() && sessionHasChatContent()) await saveSessionNow();
  parkChatSession();
}
async function changeAgentScope(next, { pinnedOwner = null, folderOverride = null, paperOverride = '' } = {}) {
  if (agentSessionOverride === next && agentPinnedOwner === pinnedOwner
      && agentFolderOverride === folderOverride && agentPaperOverride === paperOverride) return;
  await parkAgentConversation();
  sessionNavigationSeq += 1;
  sessionsCloseOverlays();
  sessionsHideEntryCard();
  agentSessionOverride = next;
  agentPinnedOwner = pinnedOwner;
  agentFolderOverride = folderOverride;
  agentPaperOverride = paperOverride;
  state.history = []; state.sessionSummary = ''; state.summaryCovered = 0; state.paperMemory = '';
  state.sessionEntries = state.sessionEntries.filter(row => row?.block === 'translate');
  mountChatSession();
  activateComposerDraft('chat');
}
function initAgentWorkspace() {
  const profile = readAgentProfile();
  agentName = agentDisplayName(profile);
  agentWorkspace = createAgentWorkspace({
    onOpen: () => (pendingMainView?.view || activeMainView || (agentWorkspaceView === 'full' ? 'alina' : 'reader')) === 'alina'
      ? (readablePaper() ? returnToReader() : showHome()) : openAgentWorkspace(),
    onExpand: () => openAgentWorkspace({ landing: false }),
    onLanding: () => openAgentWorkspace({ landing: true }),
    onStartSearch: () => $('#chatInput').focus({ preventScroll: true }),
    onResume: async () => {
      const row = latestAgentConversation();
      if (!row) return;
      sessionsHideEntryCard();
      await openSessionFromHistory(row, { force: true });
      setAgentLanding(false);
      $('#chatInput').focus({ preventScroll: true });
    },
    onHistory: () => { $('#sessHist').click(); },
    onMoveCurrent: sessionsMoveCurrent,
    onSessionSelect: async row => {
      if (!row || typeof row.sid !== 'string') return;
      sessionsHideEntryCard();
      await openSessionFromHistory(row, { force: true });
      setAgentLanding(false);
      updateAgentRecentSessions();
    },
    onSettings: async () => {
      await openSettings(); showSettingsPane('codex');
      setTimeout(() => document.querySelector('.settings-nav-item[data-pane="codex"]')?.focus(), 60);
    },
    onBack: async () => { await parkAgentConversation(); showHome(); },
    onOpenPaper: openAgentPaper,
    onOpenPapers: sessionsCloseOverlays,
    onContinue: dismissAgentHandoff,
    onRestore: () => chooseAgentLocalConversation(false),
    onNew: () => chooseAgentLocalConversation(true),
    getPapers: () => state.papers.map(paper => ({ ...paper, label: paperTitles.label(paper) })),
    describeSourcePaper: (record, name) => {
      const matches = name ? matchingCitationPapers(name) : [];
      const paper = name ? (matches.length === 1 ? matches[0] : null)
        : record?.docId ? paperForSessionSource(record) : state.doc;
      const key = paper?.path || name || record?.docPath || record?.docId;
      return key ? { key, label: paper ? paperTitles.label(paper) : name || record.docTitle || key } : null;
    },
    onProfileChange: value => {
      const saved = writeAgentProfile(value);
      agentName = agentDisplayName(saved);
      refreshAgentTitle();
      finishAgentNaming();
    },
    onConfigureModel: openModelKeySettings,
    onNameDismiss: finishAgentNaming,
  });
  agentWorkspace.setProfile(profile);
  window.addEventListener('storage', event => {
    if (event.key !== AGENT_PROFILE_KEY) return;
    const updated = readAgentProfile();
    agentName = agentDisplayName(updated);
    agentWorkspace.setProfile(updated);
    refreshAgentTitle();
  });
}
function openAgentWorkspace(options) { return requestMainView('alina', options); }
async function performOpenAgentWorkspace({ landing } = {}) {
  if (immersiveReading?.active) await immersiveReading.setActive(false);
  if (agentNavigationBusy) return;
  agentNavigationBusy = true;
  const surface = $('#rightSide');
  if (surface) surface.inert = true;
  agentWorkspace?.setTransitioning(true);
  try {
    rememberReadingWorkspace();
    const fresh = landing === true;
    const expanding = landing === false;
    landing ??= agentGlobalLanding ?? true;
    const from = agentWorkspaceView === 'docked' ? agentWorkspace.captureRect() : null;
    const parkGlobal = landing && agentSessionOverride === 'global';
    const changeScope = !expanding || agentWorkspaceView === 'closed';
    // Returning from Library restores the last global view. Expanding a docked
    // chat keeps its current owner, conversation and unsent draft.
    dismissAgentHandoff();
    const update = () => {
      setPanelVisible('chat', true);
      setAgentWorkspaceView('full');
      setAgentLanding(landing);
      setView('reading');
    };
    const prepare = async () => {
      if (parkGlobal) await parkAgentConversation();
      if (changeScope) await changeAgentScope('global');
      await sessionsOpenWorkspace({ choose: false });
      // Give the landing its own empty conversation before accepting input.
      // Otherwise the first question is saved as the previous conversation's
      // draft and copied to a new sid only when sent, leaving a stale copy behind.
      if (landing && (fresh || !activeSidFor(state.doc?.docId) || sessionHasChatContent())) {
        await newSession({ silent: true });
      }
      setAgentLanding(landing);
      activateComposerDraft('chat');
      updateAgentRecentSessions();
    };
    if (from) await agentWorkspace.transitionLayout(update, { direction: 'expand', prepare });
    else { update(); await prepare(); }
  } finally {
    if (surface) surface.inert = false;
    agentNavigationBusy = false;
    agentWorkspace?.setTransitioning(false);
    void flushMainViewNavigation();
  }
}
async function openAgentPaper(paper, sourceElement = null, { isCurrent } = {}) {
  requireNavigationContext(isCurrent);
  if (agentNavigationBusy || !paper?.docId) return;
  agentNavigationBusy = true;
  agentWorkspace.beginPaperMotion(sourceElement);
  const originalDoc = state.doc;
  const originalView = agentWorkspaceView;
  const originalLanding = agentLandingActive;
  agentWorkspace.setTransitioning(true);
  try {
    await parkAgentConversation();
    requireNavigationContext(isCurrent);
    if (!agentPinnedOwner && effectiveSessionScopeMode() !== 'global') {
      const mode = effectiveSessionScopeMode();
      agentPinnedOwner = { scope: workspaceSessionScopeKey(), slot: activeSessionSlot(state.doc?.docId),
        paperId: state.doc?.docId || '', folder: sessionFolderPath() };
      agentSessionOverride = mode;
      if (mode === 'folder') agentFolderOverride = agentPinnedOwner.folder;
    }
    pendingSessionOpen = true;
    await openDoc(paper, { isCurrent });
    if (state.viewerDocId !== paper.docId || !viewer?.pdf) {
      if (originalDoc && state.viewerDocId !== originalDoc.docId) {
        pendingSessionOpen = true;
        await openDoc(originalDoc);
      }
      mountChatSession();
      activateComposerDraft('chat');
      setAgentWorkspaceView(originalView);
      if (originalView === 'full') setView('reading');
      setAgentLanding(originalLanding);
      throw new Error(tr('论文未能打开，对话已保留，请重试。'));
    }
    const readingPage = viewer.current;
    const readingPosition = agentReaderAnchors.get(viewer.pdf);
    await agentWorkspace.transitionLayout(() => {
      setPanelVisible('chat', true);
      setAgentWorkspaceView('docked');
      setView('reading');
    }, { direction: 'dock', prepare: async () => {
      if (viewer._fitMode) viewer.fitWidth();
      else viewer.layout();
      // Loading behind the full workspace cannot scroll a hidden reader.
      // Restore its visible geometry before revealing the PDF, including the
      // page-internal position when returning from an expanded conversation.
      if (readingPosition) {
        viewer._restoreAnchor(readingPosition.anchor);
        viewer.container.scrollLeft = readingPosition.scrollLeft;
        await viewer.restorePosition({ scrollTop: viewer.container.scrollTop });
      } else await viewer.goToPage(readingPage);
      await viewer.refreshPage?.(viewer.current);
    } });
    agentHandoff = { docId: paper.docId };
    agentWorkspace.showHandoff({ paperLabel: paperTitles.label(paper),
      scopeLabel: readSessionScopeMode() === 'folder' ? tr('此文件夹的对话') : tr('此论文的对话') });
  } finally {
    pendingSessionOpen = false;
    agentNavigationBusy = false;
    agentWorkspace.endPaperMotion();
    agentWorkspace.setTransitioning(false);
    void flushMainViewNavigation();
  }
}
async function chooseAgentLocalConversation(fresh) {
  if (agentNavigationBusy || !state.doc) return;
  agentNavigationBusy = true;
  try {
    // A global preference has no local owner; use a temporary paper owner here.
    await changeAgentScope(readSessionScopeMode() === 'global' ? 'paper' : null);
    dismissAgentHandoff();
    if (fresh) {
      sessionsHideEntryCard(); await newSession({ silent: true });
      await sessionsOpenWorkspace({ choose: false });
    }
    else await sessionsOpenWorkspace({ choose: true });
    activateComposerDraft('chat');
  } finally { agentNavigationBusy = false; void flushMainViewNavigation(); }
}

/** 首页只是工作区的另一视图：保留标签、PDF 与会话任务，作废迟到的打开回调。 */
function showHome() { return requestMainView('library'); }
async function performShowHome() {
  if (immersiveReading?.active) await immersiveReading.setActive(false);
  if (conversationMoveBusy) return;
  rememberReadingWorkspace();
  if (agentWorkspaceView !== 'closed') {
    saveComposerDraft(); parkChatSession(); dismissAgentHandoff();
    setAgentWorkspaceView('closed');
  }
  documentViewSeq += 1;
  cancelSearch({ clearInput: true, close: true, focus: false });
  hideDocLoading();
  hideBubble();
  hideTranslationCard();
  hideOpsMenu();
  tabsStore.bar?.closeMenu();
  $('#citeBox')?.classList.add('hidden');
  const surface = $('#rightSide');
  if (surface) surface.inert = false;
  agentWorkspace?.setTransitioning(false);
  agentWorkspace?.closePapers?.();
  setView('home');
}

function setView(view) {
  const home = view === 'home';
  if (home) state.stopRegion?.();
  document.body.classList.toggle('reading', !home);
  $('#home')?.classList.toggle('hidden', !home);
  tabsSyncBar();
  syncFootEnabled(!home);
  if (!home) {
    if (agentWorkspaceView === 'full') refreshAgentTitle();
    else if (state.doc) {
      $('#docName').textContent = state.doc.name;
      $('#docName').title = state.doc.name;
      document.title = `${state.doc.name} · prt`;
    }
    applyResponsiveLayout();
    refitViewer(0);
    // A full Alina workspace still uses the reading layout underneath it.
    // Restore the snapshot only when the PDF itself becomes visible again.
    const saved = agentWorkspaceView !== 'full' ? homeReadingState : null;
    if (saved && saved.docId === state.doc?.docId && saved.pdf === viewer?.pdf) {
      homeReadingState = null;
      if (saved.fitMode) {
        viewer.fitWidth();
        viewer._restoreAnchor(saved.anchor);
      } else {
        viewer.setScale(saved.scale, { keepCenter: false });
        viewer._fitMode = false;
        viewer.layout();
        viewer.container.scrollTop = saved.scrollTop;
        viewer.container.scrollLeft = saved.scrollLeft;
      }
      viewer._handleScroll();
      for (const panel of saved.panels) panel.body.scrollTop = panel.atEnd ? panel.body.scrollHeight : panel.top;
    }
    return;
  }
  // 首页由样式临时隐藏阅读侧栏，不把首页布局保存成用户的阅读偏好。
  $('#docName').textContent = tr('书架');
  $('#docName').title = '';
  document.title = 'prt';
  state.homeReady = true;
  renderHome();
}

function syncFootEnabled(on) {
  const usable = !!on && !!viewer?.pdf && state.viewerDocId === state.doc?.docId;
  for (const id of ['footPrevPage', 'footNextPage', 'footZoomIn', 'footZoomOut', 'footFitWidth', 'pageInput', 'zoomRange']) {
    const node = document.getElementById(id);
    if (node) node.disabled = !usable;
  }
}

/** 相对时间：首页每行只给「刚看过 / N 分钟前 / N 小时前 / N 天前」 */
function relTime(ts) {
  const ms = Date.now() - (Number(ts) || 0);
  if (!Number.isFinite(ms) || ms < 0) return tr("刚看过");
  const min = Math.floor(ms / 60000);
  if (min < 1) return tr("刚看过");
  if (min < 60) return tr("{0} 分钟前", min);
  const hour = Math.floor(min / 60);
  if (hour < 24) return tr("{0} 小时前", hour);
  return tr("{0} 天前", Math.floor(hour / 24));
}

/**
 * 阅读记录（state.json 的 docs）→ 首页要用的行。
 * 按 ts 倒序；只保留 papers/ 里还在的文件 —— 被移走 / 删掉的记录不出现在首页，
 * 也不留死链接（对应设计里的状态 5）。
 */
function recentDocs() {
  const docs = serverState.docs || {};
  const byId = new Map((state.papers || []).map((p) => [p.docId, p]));
  const rows = [];
  for (const [docId, rec] of Object.entries(docs)) {
    const paper = (docId === serverState.lastDoc && (state.papers || []).find(p => p.docId === docId && p.url === serverState.lastUrl)) || byId.get(docId);
    if (!paper) continue;
    rows.push({
      docId,
      rec,
      name: paper.name,
      label: paperTitles.label(paper),
      url: paper.url,
      path: paper.path,
      page: Math.max(1, Number(rec?.page) || 1),
      ts: Number(rec?.ts) || 0,
    });
  }
  rows.sort((a, b) => b.ts - a.ts);
  return rows;
}

// 首页的筛选只作用于书架视图，不改变阅读工作区的当前文件夹与会话。
const homeView = { filter: 'all', folder: null, query: '' };
const paperTitles = createPaperTitleIndex({ storage: localStorage, readTitle: readPdfTitle,
  onChange: debounce(() => { if (!document.body.classList.contains('reading')) renderHome({ navigation: false }); }, 120),
});

/** Prompt metadata can use the indexed title while file paths keep identifying the real document. */
function paperPromptTitle(paper = state.doc) {
  const source = paper?.sourcePaper || paper;
  if (!source) return '';
  const docId = source.docId || '';
  const filePath = source.path || source.docPath || '';
  const fileName = source.name || source.docTitle || filePath.split(/[\\/]/).pop() || '';
  const known = (state.papers || []).find((item) => filePath
    ? (item.path || item.name) === filePath : docId && item.docId === docId);
  const identity = filePath || known?.path || fileName;
  const title = paperTitles.label(known || { ...source, name: fileName });
  return title && identity && title !== identity ? `${title}（文件：${identity}）` : title || identity;
}

let homeThumbnailObserver = null;
let homeThumbnailResizeObserver = null;
let stopHomeThumbnailDensityWatch = null;
let homeThumbnailGeneration = 0;
// Previews near the Library viewport. Only these may start or keep a cover render.
const homeThumbnailNearby = new Set();
// Covers come from memory, then IndexedDB (path + mtime + size), and only then from pdf.js.
const shelfCovers = createShelfThumbnails({
  store: createIdbThumbnailStore(),
  concurrency: 2,
  render: async (url, { signal, width }) => {
    const { dataUrl, numPages } = await renderPdfPageImage(url, 1, { signal, targetWidth: width, maxDim: 2400, quality: .9 });
    return { blob: await fetch(dataUrl).then(response => response.blob()), numPages };
  },
});

function showHomeThumbnail(target, thumbnail) {
  const img = target.querySelector('img');
  if (img.getAttribute('src') !== thumbnail.url) img.src = thumbnail.url;
  target.classList.add('has-preview');
  target.classList.remove('preview-fallback');
  const page = Number(target.dataset.page);
  if (!page || !thumbnail.numPages || page > thumbnail.numPages) return;
  const status = target.closest('.home-item').querySelector('.hi-status');
  status.textContent = `${page} / ${thumbnail.numPages}`;
  status.title = tr('第 {0} 页，共 {1} 页', page, thumbnail.numPages);
  target.style.setProperty('--read-position', `${100 * page / thumbnail.numPages}%`);
  target.classList.add('has-progress');
}

function stopHomeThumbnailWork() {
  homeThumbnailGeneration++;
  homeThumbnailObserver?.disconnect();
  homeThumbnailObserver = null;
  homeThumbnailResizeObserver?.disconnect();
  homeThumbnailResizeObserver = null;
  stopHomeThumbnailDensityWatch?.();
  stopHomeThumbnailDensityWatch = null;
  homeThumbnailNearby.clear();
  shelfCovers.cancelAll();
  return homeThumbnailGeneration;
}

function requestHomeThumbnail(target) {
  const key = target.dataset.cacheKey;
  const img = target.querySelector('img');
  // The image fills the preview's content width and its bounds include Library zoom.
  // Before the preview is laid out, estimate from the card box the grid already sized.
  let css = img.getBoundingClientRect().width;
  if (!(css > 0)) css = (target.closest('.home-item')?.getBoundingClientRect().width || 0) * .78;
  if (!(css > 0)) return;
  const width = shelfThumbnailWidth(css, window.devicePixelRatio || 1);
  if (width <= (Number(target.dataset.previewWidth) || 0)) return;
  target.dataset.previewWidth = width;
  const generation = homeThumbnailGeneration;
  const current = () => generation === homeThumbnailGeneration && target.isConnected && target.dataset.cacheKey === key;
  const wanted = () => current() && homeThumbnailNearby.has(target) && Number(target.dataset.previewWidth) === width;
  const early = shelfCovers.peek(key);
  if (early) showHomeThumbnail(target, early);
  shelfCovers.request({ key, url: target.dataset.url, width, wanted,
    onPartial: record => { if (current()) showHomeThumbnail(target, record); } })
    .then(record => {
      if (record && current()) showHomeThumbnail(target, record);
      // Dropped while off screen: allow a later request when the card comes back.
      else if (!record && current() && Number(target.dataset.previewWidth) === width) delete target.dataset.previewWidth;
    })
    .catch(() => { if (current()) target.classList.add('preview-fallback'); });
}

/** (Re)attach cover observers after renderHome; reused cards keep their covers and in-flight renders. */
function observeHomeThumbnails(list) {
  homeThumbnailObserver?.disconnect();
  homeThumbnailResizeObserver?.disconnect();
  homeThumbnailObserver = homeThumbnailResizeObserver = null;
  for (const target of homeThumbnailNearby) if (!target.isConnected) homeThumbnailNearby.delete(target);
  shelfCovers.cancelUnwanted();
  const generation = homeThumbnailGeneration;
  const items = [...list.querySelectorAll('.home-item')].filter(item => item.querySelector('.hi-preview[data-url]'));
  if (!items.length) return;
  const preview = item => item.querySelector('.hi-preview');
  if ('ResizeObserver' in window) {
    homeThumbnailResizeObserver = new ResizeObserver(entries => {
      if (generation !== homeThumbnailGeneration) return;
      for (const entry of entries) requestHomeThumbnail(entry.target);
    });
  }
  const box = window.ResizeObserverEntry && 'devicePixelContentBoxSize' in ResizeObserverEntry.prototype
    ? { box: 'device-pixel-content-box' } : undefined;
  const near = target => {
    homeThumbnailNearby.add(target);
    if (homeThumbnailResizeObserver) homeThumbnailResizeObserver.observe(target, box);
    requestHomeThumbnail(target);
  };
  if (!stopHomeThumbnailDensityWatch) {
    // Moving the window between displays can change density without a layout resize.
    const watchDensity = () => {
      if (generation !== homeThumbnailGeneration) return;
      const query = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      query.addEventListener('change', watchDensity, { once: true });
      stopHomeThumbnailDensityWatch = () => query.removeEventListener('change', watchDensity);
      homeThumbnailNearby.forEach(requestHomeThumbnail);
    };
    watchDensity();
  }
  if (!('IntersectionObserver' in window)) {
    items.forEach(item => near(preview(item)));
    return;
  }
  // Observe the card: one observer entry per paper, and its box is sized by the grid.
  homeThumbnailObserver = new IntersectionObserver(entries => {
    if (generation !== homeThumbnailGeneration) return;
    for (const entry of entries) {
      const target = preview(entry.target);
      if (!target) continue;
      if (entry.isIntersecting) near(target);
      else if (homeThumbnailNearby.delete(target)) homeThumbnailResizeObserver?.unobserve(target);
    }
    shelfCovers.cancelUnwanted();
  }, { root: $('#home .home-content'), rootMargin: '200px 0px' });
  items.forEach(item => homeThumbnailObserver.observe(item));
}

function chooseHomeView(filter, folder = null) {
  homeView.filter = filter;
  homeView.folder = folder;
  homeView.query = '';
  if ($('#homeSearch')) $('#homeSearch').value = '';
  renderHome({ navigation: false });
  $('#home .home-content')?.scrollTo({ top: 0 });
}

// Use the full path so equally named subfolders keep distinct identities.
function homeFolderDot(folder) {
  let hash = 0;
  for (const ch of folder) hash = (Math.imul(hash, 31) + ch.codePointAt(0)) >>> 0;
  return el('span', {
    class: 'home-folder-dot', 'aria-hidden': 'true',
    style: folder ? `--folder-color:hsl(${hash % 360} 42% 52%)` : '',
  });
}

// Collapsed subfolder sections in folder views, remembered across launches.
const shelfSectionCollapse = createSectionCollapse(localStorage);
// 侧栏文件夹树：集合里记录的是「已展开」的文件夹，默认全部收起。
const sidebarFolderOpen = createSectionCollapse(localStorage, 'reader.sidebarFolders.open.v1');

/** 书架来自磁盘文件，阅读状态来自 serverState；所有入口共用 openDoc。 */
function renderHome({ navigation = true } = {}) {
  refreshReadingEntries();
  initLibrarySidebar($('#home'), { storage: localStorage, label: tr('调整 Library 侧栏宽度'), resetLabel: tr('拖动调整宽度，双击恢复默认；方向键微调') });
  const list = $('#homeList');
  if (!list) return;
  // Cards are reused below, so cover work for papers that stay on the shelf keeps running.
  const rows = recentDocs();
  const recById = new Map(rows.map((r) => [r.docId, r]));
  const allPapers = state.papers || [];
  $('#home').classList.toggle('home-onboarding', !allPapers.length);
  const recent = $('#homeRecent');
  const folders = [...(state.folders || [])];
  // 根目录与缺少文件夹条目的服务端结果也有明确的导航入口。
  if (allPapers.some(p => !p.folder)) folders.unshift({ path: '', name: tr("未分组") });
  for (const p of allPapers) {
    if (p.folder && !folders.some(f => f.path === p.folder)) folders.push({ path: p.folder, name: p.folder.split('/').pop() });
  }
  const inFolder = (p, folder) => (p.folder || '') === folder || (!!folder && (p.folder || '').startsWith(`${folder}/`));
  if (homeView.folder !== null && !folders.some(f => f.path === homeView.folder)) homeView.folder = null;
  const heading = homeView.folder !== null ? folders.find(f => f.path === homeView.folder)?.name
    : homeView.filter === 'recent' ? tr("最近阅读") : homeView.filter === 'unread' ? tr("未读论文") : tr("全部论文");
  $('#homeHeading').textContent = heading;
  if (!document.body.classList.contains('reading') && $('#docName')) $('#docName').textContent = tr('书架');
  if (recent) recent.setAttribute('aria-label', heading || 'Library');
  if ($('#docName') && !document.body.classList.contains('reading')) $('#docName').title = '';
  const readCount = allPapers.filter(p => recById.has(p.docId)).length;
  for (const [id, count] of [['homeAllCount', allPapers.length], ['homeReadCount', readCount], ['homeUnreadCount', allPapers.length - readCount]]) {
    if ($(`#${id}`)) $(`#${id}`).textContent = String(count);
  }
  const folderNav = $('#homeFolders');
  if ($('#homeNewFolder')) $('#homeNewFolder').onclick = () => startInlineCreate('');
  if (navigation && folderNav) {
    folderNav.replaceChildren();
    const hasChildren = path => !!path && folders.some(f => f.path.startsWith(`${path}/`));
    // 默认只显示顶层；展开状态记在本地，当前所选文件夹的祖先始终可见。
    const ancestorOf = (path, of) => !!of && !!path && of.startsWith(`${path}/`);
    const shown = path => {
      for (let i = path.lastIndexOf('/'); i > 0; i = path.lastIndexOf('/', i - 1)) {
        const parent = path.slice(0, i);
        if (!sidebarFolderOpen.has(parent) && !ancestorOf(parent, homeView.folder)) return false;
      }
      return true;
    };
    for (const folder of folders) {
      if (folder.path && !shown(folder.path)) continue;
      const count = allPapers.filter(p => inFolder(p, folder.path)).length;
      const depth = folder.path ? Math.min(3, folder.path.split('/').length - 1) : 0;
      const folderButton = el('button', {
        type: 'button', class: 'home-nav-btn', dataset: { homeFolder: folder.path }, title: folder.path || folder.name,
        style: `--depth:${depth}`, onclick: () => chooseHomeView('all', folder.path),
      }, homeFolderDot(folder.path),
      el('span', { text: folder.name }), el('span', { class: 'home-nav-count', text: String(count) }));
      const target = folder.path ? { kind: 'folder', path: folder.path, name: folder.name } : { kind: 'blank' };
      const actions = el('button', { type: 'button', class: 'home-folder-action', text: '…',
        title: tr('文件夹操作：{0}', folder.name), 'aria-label': tr('文件夹操作：{0}', folder.name),
        onclick: event => { event.stopPropagation(); const rect = event.currentTarget.getBoundingClientRect(); showFileCtx(rect.left, rect.bottom, target); },
      });
      const open = sidebarFolderOpen.has(folder.path) || ancestorOf(folder.path, homeView.folder);
      const caret = hasChildren(folder.path)
        ? el('button', { type: 'button', class: `home-folder-caret${open ? ' is-open' : ''}`, text: '▸', 'aria-expanded': String(open),
          title: open ? tr('收起文件夹「{0}」', folder.name) : tr('展开文件夹「{0}」', folder.name),
          'aria-label': open ? tr('收起文件夹「{0}」', folder.name) : tr('展开文件夹「{0}」', folder.name),
          onclick: event => { event.stopPropagation(); sidebarFolderOpen.set(folder.path, !open); renderHome(); } })
        : el('span', { class: 'home-folder-caret-gap', 'aria-hidden': 'true' });
      folderNav.append(el('div', { class: 'home-folder-row', dataset: { folderPath: folder.path }, style: `--depth:${depth}`,
        oncontextmenu: event => { event.preventDefault(); event.stopPropagation(); showFileCtx(event.clientX, event.clientY, target); },
      }, caret, folderButton, actions));
    }
    if (!folders.length) folderNav.append(el('div', { class: 'home-folders-empty', text: tr("导入后在这里整理") }));
  }
  for (const button of $$('#home [data-home-filter]')) button.setAttribute('aria-pressed', String(homeView.folder === null && button.dataset.homeFilter === homeView.filter));
  for (const button of $$('#home [data-home-folder]')) button.setAttribute('aria-pressed', String(button.dataset.homeFolder === homeView.folder));

  // Inside a folder, papers directly in it come first, then one collapsible section per subfolder.
  const query = homeView.query.trim().toLocaleLowerCase();
  const visible = allPapers.filter(p => {
    if (homeView.folder !== null && !inFolder(p, homeView.folder)) return false;
    if (homeView.filter === 'recent' && !recById.has(p.docId)) return false;
    if (homeView.filter === 'unread' && recById.has(p.docId)) return false;
    return !query || `${paperTitles.label(p)} ${p.name} ${p.folder || ''}`.toLocaleLowerCase().includes(query);
  });
  const resultCount = $('#homeResultCount');
  if (resultCount) {
    const showCount = !!query || homeView.filter !== 'all' || homeView.folder !== null;
    resultCount.hidden = !showCount;
    resultCount.textContent = showCount ? query ? tr("找到 {0} 篇论文", visible.length) : tr("{0} 篇论文", visible.length) : '';
  }
  if (!visible.length) {
    list.replaceChildren();
    list.classList.remove('home-card-list', 'home-shelf-sections');
    observeHomeThumbnails(list);
    if (!allPapers.length) {
      list.append(el('li', { class: 'home-start' },
        el('h2', { text: tr('从一篇论文，或一个问题开始') }),
        el('p', { text: tr('打开 PDF，就能开始阅读、标注和整理思路。还没选好论文？也可以先和助手聊聊。') }),
        el('div', { class: 'home-start-actions' },
          el('button', { id: 'homeStartPdf', type: 'button', class: 'workspace-action workspace-action-primary', text: tr('打开第一份 PDF'), onclick: () => $('#fileInput')?.click() }),
          el('button', { id: 'homeStartChat', type: 'button', class: 'workspace-action', text: tr('直接与助手聊天'), onclick: () => openAgentWorkspace({ landing: true }) })),
        el('span', { class: 'home-start-note', text: tr('也可以把 PDF 拖到这里。阅读文件不需要 API Key。') })));
      return;
    }
    const emptyTitle = !allPapers.length ? tr("还没有论文") : query ? tr("没有找到匹配的论文")
      : homeView.filter === 'recent' ? tr("还没有阅读记录") : homeView.filter === 'unread' ? tr("所有论文都已开始阅读") : tr("这个文件夹还没有论文");
    const emptyHint = !allPapers.length || homeView.folder !== null && !query ? tr("点「打开 PDF / PPT」选择文件，或直接拖进来")
      : query ? tr("试试其他关键词，或返回全部论文。") : tr("在全部论文中选择一篇，开始阅读。");
    list.append(el('li', { class: 'home-empty' },
      el('span', { class: 'home-empty-icon', 'aria-hidden': 'true' }, iconEl(query ? 'search' : 'book', { size: 26 })),
      el('div', { text: emptyTitle }),
      el('div', { class: 'home-empty-sub', text: emptyHint }),
      allPapers.length ? el('button', { type: 'button', class: 'home-reset', text: tr("查看全部论文"), onclick: () => chooseHomeView('all') }) : null));
    return;
  }
  const sort = $('#homeSort').value;
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
  if (sort !== 'library') visible.sort((a, b) => {
    const newerFirst = sort === 'recent' ? (recById.get(b.docId)?.ts || 0) - (recById.get(a.docId)?.ts || 0)
      : sort === 'modified' ? (b.mtime || 0) - (a.mtime || 0) : 0;
    return newerFirst || collator.compare(paperTitles.label(a), paperTitles.label(b));
  });
  // Incremental update: unchanged papers keep their card node, cover image and in-flight cover work.
  const previousCards = new Map([...list.querySelectorAll('.home-item')].map(node => [node.dataset.cardKey, node]));
  const card = paper => {
    const rec = recById.get(paper.docId);
    const page = rec ? Math.max(1, Number(rec.page) || 1) : 0;
    const title = paperTitles.label(paper);
    const folder = paper.folder || '';
    const folderLabel = folder.split('/').pop() || tr('未分组');
    const position = rec ? tr('第 {0} 页', page) : tr('未读');
    const cacheKey = shelfThumbnailKey(paper);
    const cardKey = JSON.stringify([cacheKey, paper.docId, paper.url, paper.paperId || '', paper.documentRevision || '']);
    let item = previousCards.get(cardKey);
    previousCards.delete(cardKey);
    const reused = !!item;
    if (!item) {
      item = el('li', { class: 'home-item', dataset: { cardKey } },
        el('button', { type: 'button', class: 'home-item-go' },
          el('span', { class: 'hi-preview', dataset: { url: paper.url, cacheKey }, 'aria-hidden': 'true' },
            el('span', { class: 'hi-placeholder' }, iconEl('book', { size: 20 })),
            el('img', { class: 'hi-page', alt: '', decoding: 'async' })),
          el('span', { class: 'hi-main' },
            el('span', { class: 'hi-name' }),
            el('span', { class: 'hi-meta' },
              homeFolderDot(folder), el('span', { class: 'hi-folder' }), el('span', { class: 'hi-status' })))),
        el('button', { type: 'button', class: 'home-item-x', 'aria-hidden': 'false' }, iconEl('trash', { size: 14 })));
    }
    item.dataset.id = paper.docId;
    item.dataset.path = paper.path || paper.name;
    const go = item.querySelector('.home-item-go');
    go.title = `${paper.path || paper.name}${rec ? tr(" · 第 {0} 页", page) : ''}`;
    go.setAttribute('aria-label', `${title} · ${folder || folderLabel} · ${position}`);
    go.onclick = () => openDoc({ name: paper.name, url: paper.url, docId: paper.docId, path: paper.path });
    const remove = item.querySelector('.home-item-x');
    remove.title = tr("删除「{0}」", paper.name);
    remove.setAttribute('aria-label', tr("删除「{0}」", paper.name));
    remove.onclick = (e) => { e.stopPropagation(); void deletePaper(paper); };
    const name = item.querySelector('.hi-name');
    if (name.textContent !== title) name.textContent = title;
    const folderNode = item.querySelector('.hi-folder');
    folderNode.textContent = folderLabel;
    folderNode.title = folder || folderLabel;
    const preview = item.querySelector('.hi-preview');
    const status = item.querySelector('.hi-status');
    const pageChanged = preview.dataset.page !== String(page);
    preview.dataset.page = String(page);
    status.classList.toggle('is-unread', !rec);
    if (!reused || pageChanged || !preview.classList.contains('has-progress')) {
      status.textContent = position;
      status.title = position;
      preview.classList.remove('has-progress');
      const cover = shelfCovers.peek(cacheKey);
      if (cover) showHomeThumbnail(preview, cover);
    }
    return item;
  };
  const scope = homeView.folder;
  const grouped = scope === null ? { direct: visible, sections: [] }
    : shelfSections(visible, scope, { folderOrder: folders.map(f => f.path),
      compareNames: sort === 'library' ? null : (a, b) => collator.compare(a, b) });
  if (!grouped.sections.length) {
    list.replaceChildren(...grouped.direct.map(card));
    list.classList.remove('home-shelf-sections');
    list.classList.add('home-card-list');
  } else {
    const grid = papers => el('ul', { class: 'home-list home-card-list' }, papers.map(card));
    const blocks = grouped.direct.length ? [el('li', { class: 'home-section home-section-direct' }, grid(grouped.direct))] : [];
    for (const section of grouped.sections) {
      // A search shows every section that has matches, whatever its saved state.
      const collapsed = !query && shelfSectionCollapse.has(section.path);
      const action = collapsed ? tr('展开文件夹「{0}」', section.name) : tr('收起文件夹「{0}」', section.name);
      const count = tr('{0} 篇论文', section.papers.length);
      blocks.push(el('li', { class: `home-section${collapsed ? ' is-collapsed' : ''}`, dataset: { section: section.path } },
        el('button', {
          type: 'button', class: 'home-section-head', 'aria-expanded': String(!collapsed), title: `${section.path} · ${action}`,
          'aria-label': `${action} · ${count}`,
          onclick: () => { shelfSectionCollapse.toggle(section.path); renderHome({ navigation: false }); },
        },
        el('span', { class: 'home-section-caret', 'aria-hidden': 'true' }, iconEl('next', { size: 12 })),
        homeFolderDot(section.path),
        el('span', { class: 'home-section-name', text: section.name }),
        el('span', { class: 'home-section-count', text: count })),
        collapsed ? null : grid(section.papers)));
    }
    list.replaceChildren(...blocks);
    list.classList.remove('home-card-list');
    list.classList.add('home-shelf-sections');
  }
  observeHomeThumbnails(list);
}

const FOLDER_OPEN_KEY = 'prt.folderOpen.v1';
function loadFolderOpen() {
  try { return new Set(JSON.parse(localStorage.getItem(FOLDER_OPEN_KEY) || '[]')); }
  catch { return new Set(); }
}
function saveFolderOpen() {
  try { localStorage.setItem(FOLDER_OPEN_KEY, JSON.stringify([...state.folderOpen])); } catch { /* 忽略 */ }
}

async function refreshPaperList() {
  try {
    const r = await fetch('/api/papers');
    if (r.ok) {
      const j = await r.json();
      const nextPapers = Array.isArray(j.papers) ? j.papers : [];
      for (const previous of state.papers || []) {
        const next = nextPapers.find(paper => previous.paperId ? paper.paperId === previous.paperId
          : (paper.path || paper.name) === (previous.path || previous.name));
        const sameContent = next && (previous.documentRevision ? next.documentRevision === previous.documentRevision
          : next.size === previous.size && next.mtime === previous.mtime);
        if (!sameContent) {
          paperAccess.release(previous.url);
          paperTextCache.delete(previous.docId);
          dropPdfHandle(previous.docId);
          dropDocView(previous.docId);
          if (state.doc?.paperId === previous.paperId && previous.paperId && state.viewerDocId === state.doc.docId) {
            if (next) toastAction(tr('论文内容已更新，重新打开后继续阅读。'), tr('重新打开'), () => openDoc(next), 'err', 12000);
            else toast(tr('当前论文已不在原位置，请检查书架。'), 'err', 8000);
          }
        } else {
          const handle = pdfHandles.get(previous.docId);
          if (handle && (!handle.documentRevision || handle.documentRevision === next.documentRevision)) {
            handle.sourcePath = next.path; handle.url = next.url; handle.documentRevision = next.documentRevision;
          }
          if (state.doc?.docId === next.docId && (!state.doc.documentRevision || state.doc.documentRevision === next.documentRevision)) {
            Object.assign(state.doc, next);
            if (state.viewerDocId === next.docId && viewer?.pdf) {
              viewer.url = next.url;
              document.title = `${next.name} · prt`;
              $('#docName').textContent = next.name; $('#docName').title = next.name;
            }
          }
        }
      }
      state.papers = nextPapers;
      const tabsBefore = JSON.stringify(tabsStore.tabs);
      for (const tab of tabsStore.tabs) {
        const next = nextPapers.find(paper => tab.paperId ? paper.paperId === tab.paperId : paper.docId === tab.docId);
        if (next && next.docId === tab.docId) Object.assign(tab, tabFor(next));
      }
      // Re-rendering replaces every tab node; skip it when nothing changed so an in-flight click still lands.
      if (tabsStore.booted && JSON.stringify(tabsStore.tabs) !== tabsBefore) { tabsSyncBar(); tabsPersist(); }
      migrateIntegrationIdentities(nextPapers);
      state.folders = j.folders || [];
    } else { state.papers = []; state.folders = []; }
  } catch { state.papers = []; state.folders = []; }
  renderPaperList();
  renderFolderSwitch();
  paperTitles.update(state.papers);
}

function migrateIntegrationIdentities(papers) {
  const aliases = new Map(papers.filter(paper => paper.docId === paper.paperId && paper.legacyDocId).map(paper => [paper.legacyDocId, paper.paperId]));
  if (!aliases.size) return;
  const raw = window.localStorage;
  for (const key of Object.keys(raw)) {
    if (!/^(?:reader\.(?:window\.[^.]+\.)?(?:workspace\.v1|activeSession)|reader\.window\..+\.progress)$/.test(key)) continue;
    try {
      const original = raw.getItem(key), value = JSON.parse(original);
      if (Array.isArray(value.tabs)) {
        const beforeActive = value.active;
        value.tabs = value.tabs.map(tab => {
          const match = papers.find(paper => paper.path === tab.path && (paper.docId === tab.docId || paper.legacyDocId === tab.docId));
          if (match && beforeActive === tab.docId) value.active = match.docId;
          return match ? { ...tab, docId: match.docId, url: match.url, name: match.name, path: match.path } : tab;
        });
      }
      for (const [oldId, paperId] of aliases) {
        if (value.docs?.[oldId] && !value.docs[paperId]) value.docs[paperId] = value.docs[oldId];
        if (value.lastDoc === oldId) value.lastDoc = paperId;
        if (value['doc:' + oldId] && !value['doc:' + paperId]) value['doc:' + paperId] = value['doc:' + oldId];
      }
      const updated = JSON.stringify(value);
      if (updated !== original) raw.setItem(key, updated);
    } catch { /* Preserve unreadable legacy state. */ }
  }
  for (const [oldId, paperId] of aliases) {
    if (serverState.docs?.[oldId] && !serverState.docs[paperId]) serverState.docs[paperId] = serverState.docs[oldId];
    if (serverState.lastDoc === oldId) serverState.lastDoc = paperId;
  }
}

const PAPER_GRIP_SVG = '<svg viewBox="0 0 24 24" width="10" height="16" fill="currentColor" aria-hidden="true" focusable="false"><circle cx="9" cy="6" r="1.5"/><circle cx="15" cy="6" r="1.5"/><circle cx="9" cy="12" r="1.5"/><circle cx="15" cy="12" r="1.5"/><circle cx="9" cy="18" r="1.5"/><circle cx="15" cy="18" r="1.5"/></svg>';
const PAPER_X_SVG = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M6.5 6.5 17.5 17.5"/><path d="M17.5 6.5 6.5 17.5"/></svg>';
/* 文件夹行图标：线性风格与全站 SVG 一致（stroke 1.8，currentColor） */
const FOLDER_ICON_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M3.4 6.6a1.7 1.7 0 0 1 1.7-1.7h4.1l2.2 2.5h7.5a1.7 1.7 0 0 1 1.7 1.7v8.1a1.7 1.7 0 0 1-1.7 1.7H5.1a1.7 1.7 0 0 1-1.7-1.7Z"/></svg>';
const FOLDER_ARROW_OPEN_SVG = '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m6.5 9.2 5.5 5.6 5.5-5.6"/></svg>';
const FOLDER_ARROW_CLOSED_SVG = '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M9.2 6.5 14.8 12 9.2 17.5"/></svg>';

/** 一个 PDF 行；flat=true 表示筛选扁平视图（名称前缀所在文件夹） */
function paperRow(p, flat) {
  const display = (flat && p.folder ? `${p.folder}/${p.name}` : p.name).replace(/\.pdf$/i, '');
  const path = p.path || p.name;
  const li = el('li', {
    title: tr("{0}{1}\n{2}\n按住拖动：同目录调整顺序，拖到文件夹行移入；Ctrl/Shift 点击可多选", flat && p.folder ? p.folder + '/' : '', p.name, fmtSize(p.size)),
    dataset: { id: p.docId, name: p.name, path },
    draggable: 'true',
    onclick: (e) => {
      if (e.target.closest?.('.file-row-x, .file-grip')) return;
      // Ctrl/⌘ 点：加选/取消；Shift 点：从锚点整段选（都不会打开论文）
      if (e.ctrlKey || e.metaKey) { e.preventDefault(); toggleFileSelection(path); return; }
      if (e.shiftKey) { e.preventDefault(); selectFileRangeTo(path); return; }
      if (state.fileSel.size) clearFileSelection();
      openDoc({ name: p.name, url: p.url, docId: p.docId, path });
    },
  },
    // 左侧细条 = 框选起点（文件管理器式：按住拖出矩形批量选文件）
    el('span', { class: 'file-grip', title: tr("按住拖动框选多个文件"), 'aria-hidden': 'true', html: PAPER_GRIP_SVG }),
    el('span', { class: 'file-name', text: display }),
    el('button', {
      type: 'button', class: 'file-row-x', html: PAPER_X_SVG,
      title: tr("删除「{0}」（只删 papers/ 里的这个文件）", p.name),
      'aria-label': tr("删除「{0}」", p.name),
      onclick: (e) => { e.stopPropagation(); deletePaper(p); },
    }));
  if (state.doc?.docId === p.docId) li.classList.add('active');
  if (state.fileSel.has(path)) li.classList.add('selected');
  return li;
}

/**
 * 渲染某一层的子项（顺序完全由服务端 papers-order 决定；文件夹与 PDF 都不在前端重排，
 * 用户口径：左侧文件夹里的文档不做自动排序）。
 * 返回 DocumentFragment；无任何子项返回 null。
 */
function renderTreeLevel(folderPath, depth) {
  const prefix = folderPath ? `${folderPath}/` : '';
  const subs = (state.folders || []).filter((f) => {
    if (folderPath === '') return !f.path.includes('/');
    return f.path.startsWith(prefix) && !f.path.slice(prefix.length).includes('/');
  });
  const pdfs = (state.papers || []).filter((p) => p.folder === folderPath);
  if (!subs.length && !pdfs.length) return null;

  const frag = document.createDocumentFragment();
  for (const f of subs) {
    const open = state.folderOpen.has(f.path);
    const li = el('li', {
      class: 'folder',
      dataset: { folder: f.name, path: f.path },
      draggable: 'true',
    },
      el('span', {
        class: 'folder-arrow', 'aria-hidden': 'true',
        html: open ? FOLDER_ARROW_OPEN_SVG : FOLDER_ARROW_CLOSED_SVG,
        onclick: (e) => { e.stopPropagation(); toggleFolder(f.path); },
      }),
      el('span', { class: 'folder-ico', 'aria-hidden': 'true', html: FOLDER_ICON_SVG }),
      el('span', {
        class: 'folder-name', text: f.name,
        title: tr("{0}（{1} 篇 PDF）", f.path, f.count),
        ondblclick: (e) => { e.stopPropagation(); startInlineRename(f.path, f.name); },
      }),
      el('span', { class: 'folder-count', text: f.count ? String(f.count) : '' }));
    frag.append(li);
    if (open) {
      const sub = renderTreeLevel(f.path, depth + 1);
      if (sub) {
        const ul = el('ul', { class: 'folder-children', dataset: { parent: f.path } });
        ul.append(sub);
        frag.append(ul);
      }
    }
  }
  for (const p of pdfs) frag.append(paperRow(p, false));
  return frag;
}

function toggleFolder(path) {
  if (state.folderOpen.has(path)) state.folderOpen.delete(path);
  else state.folderOpen.add(path);
  saveFolderOpen();
  renderPaperList();
}

function renderPaperList() {
  const list = $('#fileList');
  if (!list) return;
  const filter = ($('#fileFilter').value || '').trim().toLowerCase();
  list.innerHTML = '';

  if (filter) {
    // 筛选激活：扁平过滤结果（每行前缀显示所在文件夹），库内拖拽由 bindPaperDrag 禁用
    const hits = (state.papers || []).filter((p) => p.name.toLowerCase().includes(filter));
    if (!hits.length) {
      list.append(el('li', {
        class: 'empty',
        text: state.papers.length ? tr("没有找到论文，试试其他关键词") : tr("导入 PDF，开始阅读"),
      }));
      syncFileSelection();
      return;
    }
    for (const p of hits) list.append(paperRow(p, true));
    syncFileSelection();
    return;
  }

  const frag = renderTreeLevel('', 0);
  if (!frag) {
    list.append(el('li', { class: 'empty', text: tr("导入 PDF，开始阅读") }));
    syncFileSelection();
    return;
  }
  list.append(frag);
  syncFileSelection();
}

/* ───────────────── 文件列表：批量导入 / 拖拽排序 / 删除（2026-10） ───────────────── */

/** 从 FileList / DataTransfer 里挑出可导入文件（大小写不敏感） */
function pdfFilesFrom(files) {
  return Array.from(files || []).filter((f) => f && isImportableFileName(f.name));
}

/* ───────────────── 文件列表：多选（Ctrl/Shift 点击、左侧细条拖框）+ 批量操作 ───────────────── */

function fileRowPath(li) { return li?.dataset?.path || li?.dataset?.name || ''; }
/** 当前可见的 PDF 行（筛选/文件夹展开后的 DOM 顺序） */
function fileSelRows() { return $$('#fileList li[data-path]:not(.folder)'); }

function syncFileSelection() {
  for (const li of fileSelRows()) li.classList.toggle('selected', state.fileSel.has(fileRowPath(li)));
  document.body.classList.toggle('files-multi', state.fileSel.size > 0);
}

function clearFileSelection() {
  if (!state.fileSel.size) return;
  state.fileSel.clear();
  state.fileSelAnchor = null;
  syncFileSelection();
}

function setFileSelection(paths, { anchor = null } = {}) {
  state.fileSel = new Set(paths.filter(Boolean));
  if (anchor !== null) state.fileSelAnchor = anchor;
  syncFileSelection();
}

function toggleFileSelection(path) {
  if (!path) return;
  if (state.fileSel.has(path)) state.fileSel.delete(path);
  else state.fileSel.add(path);
  state.fileSelAnchor = path;
  syncFileSelection();
}

/** Shift+点击：从锚点到这一行的可见范围整段选中（只选 PDF，文件夹不参与批量操作） */
function selectFileRangeTo(path) {
  const rows = fileSelRows();
  const to = rows.findIndex((li) => fileRowPath(li) === path);
  if (to < 0) return;
  let from = rows.findIndex((li) => fileRowPath(li) === state.fileSelAnchor);
  if (from < 0) from = to;
  const [a, b] = from <= to ? [from, to] : [to, from];
  setFileSelection(rows.slice(a, b + 1).map(fileRowPath), { anchor: state.fileSelAnchor || path });
}

/** 批量删除所选 PDF（只删 papers/ 文件；笔记 / 会话保留） */
async function deleteSelectedFiles() {
  const paths = [...state.fileSel];
  if (!paths.length) return;
  if (!confirm(tr("删除所选的 {0} 个 PDF？\n只删 papers/ 里的文件，笔记和会话保留。", paths.length))) return;
  let ok = 0;
  let failed = 0;
  for (const rel of paths) {
    try {
      const r = await fetch(`/api/papers?path=${encodeURIComponent(rel)}`, { method: 'DELETE' });
      if (r.ok) ok += 1; else failed += 1;
    } catch { failed += 1; }
  }
  clearFileSelection();
  await refreshPaperList();
  toast(tr("已删除 {0} 个文件{1}", ok, failed ? tr("（{0} 个失败）", failed) : ''), failed ? 'err' : 'ok', 3200);
}

/** 批量移动所选 PDF 到某个文件夹（''=根目录） */
async function moveSelectedFiles(to) {
  const paths = [...state.fileSel];
  if (!paths.length) return;
  await moveFilesTo(paths, to);
}

/**
 * 框选多个文件（文件管理器式）：
 *  - 按住某一行**左侧的细条**（.file-grip）拖动，或从列表空白处拖动，拉出矩形；
 *  - 矩形碰到的 PDF 行即被选中（按住 Ctrl/⌘ 是追加选择）；
 *  - 选好后右键 / Delete 做批量删除、批量移动。
 */
function initFileMarquee() {
  const box = el('div', { class: 'file-marquee hidden' });
  document.body.append(box);
  let start = null;

  const hitRow = (rect, row) => {
    const r = row.getBoundingClientRect();
    return r.right > rect.left && r.left < rect.right && r.bottom > rect.top && r.top < rect.bottom;
  };
  const update = (x, y) => {
    const left = Math.min(start.x, x);
    const top = Math.min(start.y, y);
    const w = Math.abs(x - start.x);
    const h = Math.abs(y - start.y);
    box.style.left = `${left}px`;
    box.style.top = `${top}px`;
    box.style.width = `${w}px`;
    box.style.height = `${h}px`;
    const rect = { left, top, right: left + w, bottom: top + h };
    const picked = start.base.slice();
    for (const row of fileSelRows()) if (hitRow(rect, row)) picked.push(fileRowPath(row));
    const unique = [...new Set(picked)];
    setFileSelection(unique, { anchor: state.fileSelAnchor || unique[0] || null });
  };
  const finish = () => {
    if (!start) return;
    const moved = Math.hypot(start.lastX - start.x, start.lastY - start.y) > 3;
    start = null;
    box.classList.add('hidden');
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('mouseup', onUp, true);
    if (!moved) {
      // 只是点了一下细条/空白：不当作「点到别处」，否则会把之前的选择清掉
      state._fileMarqueeJustEnded = true;
      setTimeout(() => { state._fileMarqueeJustEnded = false; }, 0);
    }
  };
  const onMove = (e) => {
    if (!start) return;
    e.preventDefault();
    start.lastX = e.clientX;
    start.lastY = e.clientY;
    update(e.clientX, e.clientY);
  };
  const onUp = (e) => {
    if (!start) return;
    e.preventDefault();
    update(e.clientX, e.clientY);
    finish();
  };

  document.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    if (!e.target.closest?.('#fileList')) return;
    const grip = e.target.closest?.('.file-grip');
    const row = e.target.closest?.('li');
    if (row && !grip) return;            // 点在行体上：交给点击打开 / 拖拽排序
    e.preventDefault();                  // 细条或空白：开始框选，并阻止原生拖拽
    const additive = e.ctrlKey || e.metaKey;
    start = {
      x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY,
      base: additive ? [...state.fileSel] : [],
    };
    if (!additive) clearFileSelection();
    state._fileMarqueeJustEnded = false;
    box.classList.remove('hidden');
    box.style.left = `${e.clientX}px`;
    box.style.top = `${e.clientY}px`;
    box.style.width = '0px';
    box.style.height = '0px';
    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('mouseup', onUp, true);
  }, true);

  // 框选结束浏览器还会补一个 click：别让它把刚选中的结果清掉
  document.addEventListener('click', (e) => {
    if (!state._fileMarqueeJustEnded) return;
    if (e.target.closest?.('#fileList')) { e.preventDefault(); e.stopPropagation(); }
  }, true);
  // 点列表以外 / 右键菜单以外 → 清空多选
  document.addEventListener('mousedown', (e) => {
    if (e.target.closest?.('#fileList') || e.target.closest?.('#fileCtx')) return;
    clearFileSelection();
  }, true);
  // Esc 清空多选；Delete 批量删除
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.fileSel.size) { clearFileSelection(); return; }
    const typing = /^(input|textarea|select)$/i.test(e.target.tagName || '') || e.target.isContentEditable;
    if (!typing && (e.key === 'Delete' || e.key === 'Backspace') && state.fileSel.size) {
      e.preventDefault();
      deleteSelectedFiles();
    }
  });
}

function initFiles() {
  document.body.dataset.jsVer = '20261031-dnd';
  const dz = $('#dropzone');
  $('#fileFilter').addEventListener('input', debounce(renderPaperList, 150));
  $('#folderNew')?.addEventListener('click', () => startInlineCreate(''));
  // 多选：一次选多个 PDF 一起导入（原来只取 files[0]）
  $('#fileInput').addEventListener('change', (e) => {
    const pdfs = pdfFilesFrom(e.target.files);
    e.target.value = '';
    if (pdfs.length) importLocalFiles(pdfs);
  });
  for (const ev of ['dragenter', 'dragover']) {
    dz.addEventListener(ev, (e) => {
      if (!isExternalFileDrag(e)) return;
      e.preventDefault();
      dz.classList.add('over');
    });
  }
  for (const ev of ['dragleave', 'drop']) dz.addEventListener(ev, () => dz.classList.remove('over'));
  dz.addEventListener('drop', (e) => {
    if (!isExternalFileDrag(e)) return;   // 内部拖动排序：交给文件列表自己处理
    e.preventDefault();
    importExternalDrop(e.dataTransfer, '');
  });
  /**
   * 全页面拖拽接管（document 捕获阶段）。
   *
   * 只拦 dragover 是不够的：光标**刚进入**一个新元素时浏览器先派发 dragenter，
   * 如果 dragenter 没被 preventDefault，Chrome 在那一帧会显示「禁止圆环」，
   * 紧接着下一帧 dragover 被接管又变回 move —— 拖动经过一行行文件/文件夹时看起来就是一直闪。
   * 这里在捕获阶段同时接管 dragenter 和 dragover（捕获阶段先于任何 stopPropagation），
   * 任何位置、任何拖拽类型都 preventDefault 并显式设置 dropEffect，代码层面不留 no-drop 帧。
   */
  const acceptAnyDrag = (e) => {
    e.preventDefault();
    try {
      const dt = e.dataTransfer;
      if (!dt) return;
      // 内部移动 move；外部文件 copy；其他类型（拖文字等）也给 move，避免落到 none
      dt.dropEffect = isInternalPrtDrag(e) ? 'move' : (isExternalFileDrag(e) ? 'copy' : 'move');
    } catch { /* dropEffect 在个别环境只读，忽略 */ }
  };
  for (const type of ['dragenter', 'dragover']) document.addEventListener(type, acceptAnyDrag, true);
  window.addEventListener('drop', (e) => {
    if (e.defaultPrevented) return; // 已被文件列表 / 拖入区 / 左栏兜底处理，避免重复
    // 内部拖拽的 drop 只由 #fileList / #leftSide 自己处理；窗口级只接「从资源管理器拖进来」。
    // 这里再兜一次内部 drop，会把文件夹里正常排序的文件误当成「拖到左栏外」移到根目录。
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    const homeFolderRow = e.target?.closest?.('#homeFolders [data-folder-path]');
    const target = homeFolderRow ? (homeFolderRow.dataset.folderPath || '')
      : (!document.body.classList.contains('reading') && homeView.folder ? homeView.folder : '');
    importExternalDrop(e.dataTransfer, target);
  });

  $('#homeOpen')?.addEventListener('click', () => $('#fileInput')?.click());
  $('#homeOrganize')?.addEventListener('click', () => { void openPaperOrganizer(); });
  const homeSort = $('#homeSort');
  const savedSort = localStorage.getItem('reader.library.sort');
  if ([...homeSort.options].some(option => option.value === savedSort)) homeSort.value = savedSort;
  homeSort.addEventListener('change', () => {
    localStorage.setItem('reader.library.sort', homeSort.value);
    renderHome({ navigation: false });
  });
  for (const node of $$('#home [data-home-icon]')) node.append(iconEl(node.dataset.homeIcon));
  for (const button of $$('#home [data-home-filter]')) button.addEventListener('click', () => chooseHomeView(button.dataset.homeFilter));
  $('#homeSearch')?.addEventListener('input', (e) => {
    homeView.query = e.target.value;
    renderHome({ navigation: false });
  });
  $('#homeSearch')?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      e.preventDefault();
      if (!e.target.value) { e.target.blur(); return; }
      e.target.value = homeView.query = '';
      renderHome({ navigation: false });
    }
  });
  const drop = $('#homeDrop');
  if (drop) {
    for (const ev of ['dragenter', 'dragover']) {
      drop.addEventListener(ev, (e) => {
        if (!isExternalFileDrag(e)) return;
        e.preventDefault();
        drop.classList.add('over');
      });
    }
    for (const ev of ['dragleave', 'drop']) drop.addEventListener(ev, () => drop.classList.remove('over'));
    // 拖放区只处理拖入，不再绑定点击打开文件选择器。
    // 「打开 PDF」是唯一的点击选文件入口，两个入口保持明确分工。
  }

  bindPaperDrag($('#fileList'));
  initFileMarquee();
  initFileContextMenu();

  // 左栏拖拽接管（与 #fileList 处理「完全连起来」）：内部拖拽经过左栏任意位置
  // 都 preventDefault + move 光标，彻底消除 no-drop 圆环闪现。
  // #fileList 内的高亮/排序/移入由 bindPaperDrag 自己处理（子元素事件先到，已 preventDefault，
  // 冒泡到这里再防一次无害）；列表之外（拖入区/面板头/目录笔记等）落到 drop 统一视为移到根。
  $('#leftSide').addEventListener('dragover', (e) => {
    if (!isInternalPrtDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  });
  $('#leftSide').addEventListener('drop', (e) => {
    if (e.defaultPrevented) return;          // 列表内 drop 已处理（并 stopPropagation 兜底）
    if (e.target.closest?.('#fileList')) return; // 列表内的 drop 已由 bindPaperDrag 处理
    let payload = null;
    try { payload = JSON.parse(e.dataTransfer?.getData(PRT_DRAG_MIME) || 'null'); } catch { /* 忽略 */ }
    if (!payload) return;
    e.preventDefault();
    if (payload.kind === 'files') { moveFilesTo(payload.paths, ''); return; }
    moveItem(payload.path, '');
  });
}

/** 内部拖拽数据 MIME：与外部文件拖入（Files）严格区分 */
const PRT_DRAG_MIME = 'application/x-prt-paper';

/** 是否为项目内部拖拽（左栏文件/文件夹之间的移动/排序） */
function isInternalPrtDrag(e) {
  try { return Array.from(e.dataTransfer?.types || []).includes(PRT_DRAG_MIME); } catch { return false; }
}

function dragPayload(e) {
  try {
    const raw = e.dataTransfer?.getData(PRT_DRAG_MIME);
    if (raw) return JSON.parse(raw);
  } catch { /* 忽略 */ }
  return null;
}

/** 是不是「从资源管理器拖文件/文件夹进来」——内部拖拽（PRT_DRAG_MIME）不算 */
function isExternalFileDrag(e) {
  try {
    const types = Array.from(e.dataTransfer?.types || []);
    return types.includes('Files') && !types.includes(PRT_DRAG_MIME);
  } catch {
    return false;
  }
}

/** 相对路径里取所在文件夹（''=根） */
function folderOf(relPath) {
  const i = String(relPath || '').lastIndexOf('/');
  return i >= 0 ? relPath.slice(0, i) : '';
}

/** 拖放落点：命中展开文件夹的子区 → 移入该文件夹；否则根 */
function dropTargetFolder(e) {
  const ul = e.target.closest?.('ul.folder-children[data-parent]');
  return ul ? ul.dataset.parent : '';
}

function bindPaperDrag(list) {
  if (!list) return;
  let from = null; // { path, kind }
  let startPt = null; // 拖拽起点（判断「轻轻一拖」用）
  let endEffects = null;
  // 落点处理可能同步重绘列表、把源 <li> 摘掉，之后 dragend 就冒不到 list 上了：
  // 所以 window 捕获阶段的 drop 也要收尾，别让 is-dragging 卡住。
  const stopEffects = () => {
    endEffects?.(); endEffects = null;
    window.removeEventListener('drop', stopEffects, true);
  };
  let shownMark = null; // { node, cls }：dragover 每 ~50ms 触发一次，落点没变就别动 DOM
  const clearMarks = () => {
    shownMark = null;
    for (const n of list.querySelectorAll('li:is(.dragging, .drop-before, .drop-after, .folder-target, .drag-no)')) {
      n.classList.remove('dragging', 'drop-before', 'drop-after', 'folder-target', 'drag-no');
    }
    list.classList.remove('root-target');
  };
  const showMark = (node, cls) => {
    if (shownMark && shownMark.node === node && shownMark.cls === cls) return;
    clearMarks();
    node.classList.add(cls);
    shownMark = { node, cls };
  };

  list.addEventListener('dragstart', (e) => {
    const li = e.target.closest?.('li[data-path], li[data-name]');
    if (!li) return;
    if (e.target.closest?.('.file-row-x')) { e.preventDefault(); return; }
    const filterActive = ($('#fileFilter').value || '').trim() !== '';
    if (filterActive) {
      e.preventDefault();
      toast(tr("请先清空筛选，再进行拖拽排序/移动"), 'err', 3600);
      return;
    }
    const path = li.dataset.path || li.dataset.name || '';
    if (!path) return;
    const kind = li.classList.contains('folder') ? 'folder' : 'file';
    // 拖的是「已框选/多选」里的文件 → 整组一起拖（否则只拖这一行）
    const group = kind === 'file' && state.fileSel.has(path) && state.fileSel.size > 1
      ? [...state.fileSel]
      : null;
    from = { path, kind, paths: group };
    startPt = { x: Number(e.clientX) || 0, y: Number(e.clientY) || 0 };
    li.classList.add('dragging');
    for (const other of list.querySelectorAll('li.selected')) other.classList.add('dragging');
    stopEffects(); endEffects = beginDragEffects();
    window.addEventListener('drop', stopEffects, true);
    e.dataTransfer.effectAllowed = 'move';
    try {
      e.dataTransfer.setData(PRT_DRAG_MIME, JSON.stringify(group ? { kind: 'files', paths: group } : { path, kind }));
      e.dataTransfer.setData('text/plain', path);
    } catch { /* 忽略 */ }
  });
  list.addEventListener('dragend', () => { from = null; startPt = null; stopEffects(); clearMarks(); });

  list.addEventListener('dragover', (e) => {
    // 无条件 preventDefault + 显式 dropEffect：fileList 内部任何位置都不弹 no-drop。
    // （与左栏兜底、window 兜底三级连成一片，整个页面任意坐标都不会出现禁止圆环）
    e.preventDefault();
    const internal = isInternalPrtDrag(e);
    e.dataTransfer.dropEffect = (internal || from) ? 'move' : 'copy';
    if (!internal && !from && !isExternalFileDrag(e)) return; // 无关拖拽：仅 preventDefault，不渲染高亮
    // 先算落点（只读），落点真的变了才改 class（showMark），避免每次 dragover 先写后读强制重排
    // 1. 文件夹行 → 移入该文件夹
    const folderLi = e.target.closest?.('li.folder[data-path]');
    if (folderLi) {
      if (from?.kind === 'folder'
        && (from.path === folderLi.dataset.path || folderLi.dataset.path.startsWith(`${from.path}/`))) {
        showMark(folderLi, 'drag-no'); // 禁区：自身/子孙
      } else {
        showMark(folderLi, 'folder-target');
      }
      return;
    }
    // 2. PDF 行
    const li = e.target.closest?.('li[data-path]:not(.folder)');
    if (li) {
      if (from?.kind === 'file') {
        if (folderOf(from.path) === folderOf(li.dataset.path)) {
          // 同目录 → 排序插入线
          const r = li.getBoundingClientRect();
          showMark(li, e.clientY > r.top + r.height / 2 ? 'drop-after' : 'drop-before');
        } else {
          showMark(li, 'folder-target'); // 跨目录 → 移入该行所在文件夹
        }
      } else {
        showMark(li, 'folder-target');
      }
      return;
    }
    // 3. 根区域空白
    showMark(list, 'root-target');
  });

  list.addEventListener('dragleave', (e) => {
    if (!list.contains(e.relatedTarget)) clearMarks();
  });

  list.addEventListener('drop', async (e) => {
    e.preventDefault();
    // 关键：drop 处理完要 stopPropagation。#fileList 里的排序会同步重绘列表，
    // 等事件冒泡到 #leftSide / window 时 e.target 已经脱离 DOM，closest('#fileList') 判不出来，
    // 会被当成「拖到左栏外」→ 把文件移到根目录（用户实测：文件夹里拖动排序，文件却跑到根目录）。
    e.stopPropagation();
    const payload = dragPayload(e);
    clearMarks();
    if (!payload && !isExternalFileDrag(e)) return;
    const filterActive = ($('#fileFilter').value || '').trim() !== '';
    if (filterActive) { toast(tr("请先清空筛选，再进行拖拽排序/移动"), 'err', 3600); return; }

    // 外部拖入（资源管理器）：落到文件夹行直接导入该文件夹；落到文件行导入其所在文件夹
    if (!payload) {
      const extFolderLi = e.target.closest?.('li.folder[data-path]');
      const extRowLi = e.target.closest?.('li[data-path]:not(.folder)');
      const target = extFolderLi ? extFolderLi.dataset.path
        : extRowLi ? folderOf(extRowLi.dataset.path)
        : dropTargetFolder(e);
      return importExternalDrop(e.dataTransfer, target);
    }

    // 内部拖拽。先看落点是不是「文件行」——文件夹里的文件互相拖是排序，
  // 不能因为 ul.folder-children[data-parent] 把落点算成「自己所在的文件夹」而提前 return
  //（用户实测：文件夹里的文件根本拖不动）。
    const rowLi = e.target.closest?.('li[data-path]:not(.folder)');
    const folderLi = e.target.closest?.('li.folder[data-path]');
    const blankFolder = !rowLi && !folderLi ? dropTargetFolder(e) : '';

    // 多选（框选/toggle）后拖动：整组移动到目标文件夹 / 根目录
    if (payload.kind === 'files') {
      let to = '';
      if (folderLi) to = folderLi.dataset.path;
      else if (rowLi) to = folderOf(rowLi.dataset.path);
      else {
        const moved = startPt ? Math.hypot((Number(e.clientX) || 0) - startPt.x, (Number(e.clientY) || 0) - startPt.y) : 999;
        if (moved < 40) return;
        to = blankFolder || '';
      }
      const targets = payload.paths.filter((p) => folderOf(p) !== to);
      if (!targets.length) return;
      await moveFilesTo(targets, to);
      return;
    }

    if (payload.kind === 'file') {
      // 落在文件行上：同目录 → 排序；跨目录 → 移入那一行所在的文件夹
      if (rowLi) {
        if (fileRowPath(rowLi) === payload.path) return;
        if (folderOf(rowLi.dataset.path) === folderOf(payload.path)) {
          const r = rowLi.getBoundingClientRect();
          applyPaperOrder(payload.path, rowLi.dataset.path, e.clientY > r.top + r.height / 2);
          return;
        }
        await moveItem(payload.path, folderOf(rowLi.dataset.path));
        return;
      }
      // 落在文件夹行上：移入（目标就是自己所在目录 → no-op）
      if (folderLi) {
        if (folderLi.dataset.path === folderOf(payload.path)) return;
        await moveItem(payload.path, folderLi.dataset.path);
        return;
      }
      // 落在空白处：拖在「本文件夹自己的空白区」= 没动；距离不够近（轻轻一拖）或本来就在根目录
      // 也视为取消，避免文件被甩到最下面 / 甩出文件夹。
      if (blankFolder && blankFolder === folderOf(payload.path)) return;
      const moved = startPt ? Math.hypot((Number(e.clientX) || 0) - startPt.x, (Number(e.clientY) || 0) - startPt.y) : 999;
      if (moved < 60 || folderOf(payload.path) === '') return;
      await moveItem(payload.path, blankFolder || '');
      return;
    }

    // 文件夹拖拽：改变层级（禁区前端先拦，服务端二次校验）
    if (payload.kind === 'folder') {
      const to = folderLi ? folderLi.dataset.path : (blankFolder || '');
      if (to === payload.path || to.startsWith(`${payload.path}/`) || to === folderOf(payload.path)) return;
      await moveItem(payload.path, to);
    }
  });
}

let paperOrganizer = null;
const organizerHistory = createOrganizerHistory({
  movePaper: organizePaperMove,
  refresh: async () => {
    await refreshPaperList();
    if (homeView.folder && !state.folders.some(folder => folder.path === homeView.folder)) homeView.folder = null;
    renderHome();
  },
});
let organizerRollbackBusy = false;
async function renderOrganizerHistory() {
  const status = $('#organizerHistoryStatus'), list = $('#organizerHistoryList'), button = $('#organizerRollback');
  if (!status || !list || !button) return;
  button.disabled = true;
  try {
    const history = await organizerHistory.load();
    list.replaceChildren();
    for (const record of [...history.records].reverse()) {
      const label = record.status === 'restored' ? tr('已回退') : record.status === 'complete' ? tr('已整理') : tr('未完成，可回退');
      list.append(el('p', { text: `${new Date(record.date).toLocaleString()} · ${tr('{0} 篇论文', record.entries.length)} · ${label}` }));
    }
    const available = history.records.some(record => record.status !== 'restored');
    status.textContent = available ? tr('回退最近一次未回退的整理，恢复原目录和论文位置。同名或已修改的文件会保留，可处理冲突后重试。')
      : tr('没有可回退的整理记录。旧版本的整理未保存原位置，无法恢复；新整理会自动记录。');
    button.disabled = organizerRollbackBusy || !available;
  } catch (error) { status.textContent = error.message; }
}
async function rollbackOrganizer() {
  if (organizerRollbackBusy) return;
  const confirmed = await sessionsConfirm({ title: tr('回退最近一次 PDF 整理？'),
    body: tr('将论文放回整理前的位置，并恢复清理掉的旧目录。不会覆盖同名文件。'), okText: tr('回退整理') });
  if (!confirmed) return;
  const wasReading = document.body.classList.contains('reading') && agentWorkspaceView !== 'full';
  organizerRollbackBusy = true; $('#organizerRollback').disabled = true;
  $('#organizerHistoryStatus').textContent = tr('正在回退整理…');
  try {
    await refreshPaperList();
    const result = await organizerHistory.rollback();
    organizerRollbackBusy = false;
    await renderOrganizerHistory();
    $('#organizerHistoryStatus').textContent = tr('已恢复 {0} 篇，{1} 项冲突或文件已变化；未覆盖任何文件。', result.restored, result.conflicts.length)
      + (result.conflicts.length ? `\n${result.conflicts.join('\n')}` : '');
  } catch (error) { $('#organizerHistoryStatus').textContent = tr('回退未完成：{0}。记录已保留，可重试。', error.message); $('#organizerRollback').disabled = false; }
  finally {
    organizerRollbackBusy = false;
    if (wasReading && !viewer?.pdf && organizerReadingPositions.has(state.doc?.path)) await openDoc({ ...state.doc });
  }
}
async function openPaperOrganizer() {
  if (conversationMoveBusy) return;
  paperOrganizer ||= createPaperOrganizer({
    getPapers: async () => { await refreshPaperList(); return state.papers; },
    getFolders: () => state.folders,
    getLabel: paper => paperTitles.label(paper),
    checkAIReady: () => {
      if (!Settings.ready) throw new Error(tr("请先在设置中配置 AI 模型，再运行分类。"));
    },
    groupCollection: options => groupPaperCollection({ ...options,
      chat: request => streamChat({ idleMs: Number(Settings.data.idleMs) || 120000, ...request }),
      readFirstPage: async (paper, { signal }) => {
        const reader = await createLibraryReader(paper, { signal, page: 1 });
        let text = '';
        try { text = await reader.getPageText(1, { signal }); }
        catch (error) { if (signal.aborted || error.name === 'AbortError') throw error; }
        return { text, getImage: extra => reader.capturePageImage(1, { ...extra, maxDim: 1600 }) };
      },
    }),
    movePaper: organizePaperMove,
    runMoves: (tasks, execute, options) => organizerHistory.runBatch(tasks, execute, options),
    onComplete: async () => { await refreshPaperList(); renderHome(); },
  });
  try { await paperOrganizer.open(); }
  catch (error) { toast(tr("整理失败：{0}", error.message), 'err', 5000); }
}

/** The organizer preserves filenames and only accepts an exclusive move.
 * Keep every live reader/tab pointing at the new path after each success. */
async function organizePaperMove({ from, to }) {
  const paper = state.papers.find(item => (item.path || item.name) === from);
  if (!paper) throw new Error(tr("文件已不存在，请刷新后重试"));
  const beingRead = () => ((state.doc?.path || state.doc?.name) === from
      && (regionCaptureCount > 0 || activeTranslationBatch?.docId === paper.docId
        || [...translationJobs].some(job => !job.controller.signal.aborted
          && (!job.entry.root.__sessionRecord?.docId || job.entry.root.__sessionRecord.docId === paper.docId))))
    || [...chatJobs.values()].some(job => !job.finished && !job.discarded
    && (job.docId === paper.docId || job.reader?.url === paper.url
      || job.papers?.some(item => (item.path || item.name) === from)));
  if (beingRead()) throw new Error(tr("正在生成中，等它跑完或者点停止"));
  stopHomeThumbnailWork();
  const rangeLoaded = Number(paper.size) > 20 * 1024 * 1024;
  if (!rangeLoaded) {
    // Small documents stream in full. Finish that stream before removing its
    // source path so existing reader proxies remain safe to reuse afterwards.
    const pdfs = new Set([...pdfHandles.values()].filter(handle => handle.sourcePath === from).map(handle => handle.pdf));
    if ((state.doc?.path || state.doc?.name) === from && viewer?.pdf) pdfs.add(viewer.pdf);
    await runWithDeadline(() => Promise.all([...pdfs].map(pdf => pdf.getDownloadInfo())), { timeoutMs: 15000 });
    if (beingRead()) throw new Error(tr("正在生成中，等它跑完或者点停止"));
  }
  // Range transports can issue background requests while /api/move is in
  // flight. Stop them before the source disappears, retaining positions under
  // the original path so a failed move can reopen the unchanged source safely.
  const obsoletePdfs = new Set();
  const invalidateRanges = rangeLoaded && folderOf(from) !== to;
  if (invalidateRanges && (state.doc?.path || state.doc?.name) === from && viewer?.pdf) {
    const position = homeReadingState?.path === from ? homeReadingState : {
      page: viewer.current, ...viewer.capturePosition(), scrollLeft: viewer.container.scrollLeft,
      fitMode: viewer._fitMode, anchor: viewer._captureAnchor(),
    };
    organizerReadingPositions.set(from, { ...position, pdf: null, path: from });
    const handle = viewer.detach();
    if (handle?.pdf) obsoletePdfs.add(handle.pdf);
    state.viewerDocId = null;
  }
  if (invalidateRanges) for (const [docId, handle] of pdfHandles) {
    if (handle.sourcePath === from) {
      if (!organizerReadingPositions.has(from)) organizerReadingPositions.set(from, {
        page: handle.page, scale: handle.scale, fitMode: handle.fitMode, scrollTop: handle.scrollTop, scrollLeft: 0,
      });
      pdfHandles.delete(docId);
      obsoletePdfs.add(handle.pdf);
    }
  }
  await Promise.all([...obsoletePdfs].map(pdf => disposePdfDocument(pdf)));
  await paperAccess.release(paper.url);
  if (beingRead()) throw new Error(tr("正在生成中，等它跑完或者点停止"));
  const response = await fetch('/api/move', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to, conflict: 'error' }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result?.error?.message || `HTTP ${response.status}`);
  if (!result.moved) return result;
  const movedPath = result.to;
  const movedUrl = paper.paperId && paper.documentRevision ? paper.url : `/api/pdf?path=${encodeURIComponent(movedPath)}`;
  const oldUrl = paper.url;
  for (const handle of pdfHandles.values()) {
    if (handle.sourcePath === from) { handle.sourcePath = movedPath; handle.url = movedUrl; }
  }
  if (organizerReadingPositions.has(from)) {
    organizerReadingPositions.set(movedPath, organizerReadingPositions.get(from));
    organizerReadingPositions.delete(from);
  }
  paper.path = movedPath; paper.url = movedUrl; paper.folder = folderOf(movedPath);
  if ((state.doc?.path || state.doc?.name) === from) {
    state.doc.path = movedPath;
    state.doc.url = movedUrl;
    viewer.url = movedUrl;
  }
  for (const tab of tabsStore.tabs) {
    if ((tab.path || tab.name) === from) { tab.path = movedPath; tab.url = movedUrl; }
  }
  if (homeReadingState?.path === from) homeReadingState.path = movedPath;
  state.fileSel.delete(from);
  tabsSyncBar(); tabsPersist();
  if (serverState.lastUrl === oldUrl) {
    serverState = { ...serverState, lastUrl: movedUrl };
    await queueProgressSave(serverState).catch(() => {
      toast(tr("阅读进度保存失败，当前进度仍在内存中。"), 'err', 5000);
    });
  }
  return result;
}

/** 批量移动一组 PDF 到目标文件夹（''=根）；完成一次刷新 + 一条提示 */
async function moveFilesTo(paths, to) {
  const list = (paths || []).filter(Boolean);
  if (!list.length) return;
  let ok = 0;
  let failed = 0;
  for (const rel of list) {
    try {
      const r = await fetch('/api/move', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: rel, to: to || '' }),
      });
      if (r.ok) ok += 1; else failed += 1;
    } catch { failed += 1; }
  }
  clearFileSelection();
  await refreshPaperList();
  toast(tr("已移动 {0} 个文件到「{1}」{2}", ok, to || tr("根目录"), failed ? tr("（{0} 个失败）", failed) : ''), failed ? 'err' : 'ok', 3200);
}

/** POST /api/move 移动 PDF / 文件夹；成功后刷新列表并同步打开中文件的内部路径 */
async function moveItem(from, to) {
  to = to || '';
  const isFolder = state.folders.some(folder => folder.path === from);
  if (to === folderOf(from) || isFolder && (to === from || to.startsWith(`${from}/`))) return;
  const wasReading = document.body.classList.contains('reading') && agentWorkspaceView !== 'full';
  try {
    const j = isFolder ? await relocateLibraryFolder(from, () => fetch('/api/move', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ from, to: to || '' }),
    })) : await organizePaperMove({ from, to: to || '' });
    const label = from.split('/').pop();
    const finalName = j.name || label;
    const renamed = finalName !== label ? `（${finalName}）` : '';
    toast(tr("已移动 {0} → {1}{2}", label, to || tr("根目录"), renamed), 'ok', 3000);
    await refreshPaperList();
    renderHome();
  } catch (e) {
    toast(tr("移动失败：{0}", e.message), 'err', 5000);
    await refreshPaperList();
  } finally {
    if (wasReading && !viewer?.pdf && organizerReadingPositions.has(state.doc?.path)) await openDoc({ ...state.doc });
  }
}

let folderMutationBusy = false;
const pathInFolder = (path, folder) => path === folder || path?.startsWith(`${folder}/`);
function setFolderMutationBusy(busy) {
  folderMutationBusy = busy;
  $('#homeFolders')?.setAttribute('aria-busy', String(busy));
  for (const node of $$('#homeFolders button, #homeFolders .inline-name, #homeNewFolder')) node.disabled = busy;
}

/** Folder renames move every descendant at once, so retire range readers
 * before mutation and update all paths only after the server succeeds. */
async function relocateLibraryFolder(from, request, { nested = false } = {}) {
  if (!nested && folderMutationBusy) throw new Error(tr('正在处理文件夹，请稍后再试'));
  if (!nested) setFolderMutationBusy(true);
  const wasReading = document.body.classList.contains('reading') && agentWorkspaceView !== 'full';
  try {
    const papers = state.papers.filter(paper => pathInFolder(paper.path || paper.name, from));
    const ids = new Set(papers.map(paper => paper.docId)), paths = new Set(papers.map(paper => paper.path || paper.name));
    const busy = () => [...chatJobs.values()].some(job => !job.finished && !job.discarded
      && (ids.has(job.docId) || job.papers?.some(paper => paths.has(paper.path || paper.name))))
      || ids.has(state.doc?.docId) && (regionCaptureCount > 0 || activeTranslationBatch
        || [...translationJobs].some(job => !job.controller.signal.aborted));
    if (busy()) throw new Error(tr('正在生成中，等它跑完或者点停止'));
    await saveSessionNow();
    await saveProgressNow({ silent: true });
    stopHomeThumbnailWork();
    const downloads = new Set(), obsolete = new Set();
    for (const paper of papers) {
      const source = paper.path || paper.name;
      const large = Number(paper.size) > 20 * 1024 * 1024;
      if (state.doc?.path === source && viewer?.pdf) {
        if (!large) downloads.add(viewer.pdf);
        else {
          const position = homeReadingState?.path === source ? homeReadingState : {
            page: viewer.current, ...viewer.capturePosition(), scrollLeft: viewer.container.scrollLeft,
            fitMode: viewer._fitMode, anchor: viewer._captureAnchor(),
          };
          organizerReadingPositions.set(source, { ...position, path: source, pdf: null });
          const handle = viewer.detach(); if (handle?.pdf) obsolete.add(handle.pdf);
          state.viewerDocId = null;
        }
      }
      for (const [id, handle] of pdfHandles) {
        if (handle.sourcePath !== source) continue;
        if (!large) downloads.add(handle.pdf);
        else {
          if (!organizerReadingPositions.has(source)) organizerReadingPositions.set(source, {
            page: handle.page, scale: handle.scale, fitMode: handle.fitMode, scrollTop: handle.scrollTop, scrollLeft: 0,
          });
          obsolete.add(handle.pdf); pdfHandles.delete(id);
        }
      }
    }
    await Promise.all([...obsolete].map(pdf => disposePdfDocument(pdf)));
    await Promise.all(papers.map(paper => paperAccess.release(paper.url)));
    await runWithDeadline(() => Promise.all([...downloads].map(pdf => pdf.getDownloadInfo())), { timeoutMs: 15000 });
    if (busy()) throw new Error(tr('正在生成中，等它跑完或者点停止'));
    const response = await request(), result = await response.json();
    if (!response.ok) throw new Error(result?.error?.message || `HTTP ${response.status}`);
    if (result.moved === false) return result;
    const to = result.to;
    if (typeof to !== 'string' || !to) throw new Error(tr('文件夹路径未返回，请刷新列表'));
    const remap = value => pathInFolder(value, from) ? to + value.slice(from.length) : value;
    const oldFolders = state.folders.filter(folder => pathInFolder(folder.path, from)).map(folder => folder.path);
    for (const paper of papers) {
      const oldUrl = paper.url, next = remap(paper.path || paper.name), url = paper.paperId && paper.documentRevision
        ? paper.url : `/api/pdf?path=${encodeURIComponent(next)}`;
      paper.path = next; paper.url = url; paper.folder = folderOf(next);
      if (serverState.lastUrl === oldUrl) serverState = { ...serverState, lastUrl: url };
    }
    if (pathInFolder(state.doc?.path, from)) {
      state.doc.path = remap(state.doc.path);
      if (!state.doc.paperId || !state.doc.documentRevision) state.doc.url = `/api/pdf?path=${encodeURIComponent(state.doc.path)}`;
      viewer.url = state.doc.url;
    }
    for (const tab of tabsStore.tabs) if (pathInFolder(tab.path, from)) {
      tab.path = remap(tab.path);
      if (!tab.paperId || !tab.documentRevision) tab.url = `/api/pdf?path=${encodeURIComponent(tab.path)}`;
    }
    for (const handle of pdfHandles.values()) if (pathInFolder(handle.sourcePath, from)) {
      handle.sourcePath = remap(handle.sourcePath);
      if (!handle.documentRevision) handle.url = `/api/pdf?path=${encodeURIComponent(handle.sourcePath)}`;
    }
    for (const [path, position] of [...organizerReadingPositions]) if (pathInFolder(path, from)) {
      organizerReadingPositions.delete(path); organizerReadingPositions.set(remap(path), { ...position, path: remap(path) });
    }
    if (homeReadingState?.path) homeReadingState.path = remap(homeReadingState.path);
    const remapOwner = owner => {
      if (!owner || !pathInFolder(owner.folder, from)) return owner;
      const oldKey = folderKeyOf(owner.folder), nextFolder = remap(owner.folder), nextKey = folderKeyOf(nextFolder);
      return { ...owner, folder: nextFolder, scope: owner.scope === oldKey ? nextKey : owner.scope,
        slot: owner.slot === oldKey ? nextKey : owner.slot };
    };
    agentPinnedOwner = remapOwner(agentPinnedOwner);
    const remappedSlots = new Map(oldFolders.map(folder => [folderKeyOf(folder), folderKeyOf(remap(folder))]));
    for (const [slot, owner] of [...historySessionOwners]) {
      historySessionOwners.delete(slot);
      historySessionOwners.set(remappedSlots.get(slot) || slot, remapOwner(owner));
    }
    if (agentFolderOverride !== null) agentFolderOverride = remap(agentFolderOverride);
    if (homeReadingState?.conversation) {
      homeReadingState.conversation = { ...homeReadingState.conversation,
        pinnedOwner: remapOwner(homeReadingState.conversation.pinnedOwner),
        folderOverride: homeReadingState.conversation.folderOverride === null ? null : remap(homeReadingState.conversation.folderOverride) };
    }
    if (homeView.folder !== null) homeView.folder = remap(homeView.folder);
    state.fileSel = new Set([...state.fileSel].map(remap));
    state.folderOpen = new Set([...state.folderOpen].map(remap)); saveFolderOpen();
    state.currentFolder = remap(currentFolderPath()); persistCurrentFolder();
    tabsSyncBar(); tabsPersist();
    await queueProgressSave(serverState).catch(() => toast(tr('阅读进度保存失败，当前进度仍在内存中。'), 'err', 5000));
    for (const folder of oldFolders) {
      try { await sessionsMigrateFolder(folder, remap(folder)); }
      catch { toast(tr('会话迁移失败，原会话仍已保留。'), 'err', 5000); }
    }
    return result;
  } finally {
    if (!nested) {
      setFolderMutationBusy(false);
      if (wasReading && !viewer?.pdf && organizerReadingPositions.has(state.doc?.path)) await openDoc({ ...state.doc });
    }
  }
}

let paperOrderSave = Promise.resolve();
/** 同目录排序：order 升级为相对路径数组，未排序项保持原有位置（不再被挤到末尾） */
function applyPaperOrder(from, target, after) {
  // 拖到自己身上 = 没有移动：必须直接返回，否则「移除后找不到 target」会把它塞到最下面
  //（用户实测：轻轻拖一点、松手落在自己那一行，文件直接跑到列表最下面）。
  if (!from || from === target) return;
  const paths = (state.papers || []).map((p) => p.path || p.name);
  const i = paths.indexOf(from);
  if (i < 0) return;
  paths.splice(i, 1);
  const t = paths.indexOf(target);
  // 目标不在了（被删/被移走）：放回原来的位置，绝不 append 到末尾
  if (t < 0) paths.splice(i, 0, from);
  else paths.splice(after ? t + 1 : t, 0, from);
  const by = new Map((state.papers || []).map((p) => [p.path || p.name, p]));
  state.papers = paths.map((n) => by.get(n)).filter(Boolean);
  renderPaperList();
  paperOrderSave = paperOrderSave.catch(() => {}).then(async () => {
    try {
      const r = await fetch('/api/papers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order: paths }),
      });
      let j = {};
      try { j = await r.json(); } catch { /* 非 JSON */ }
      if (!r.ok) throw new Error(j?.error?.message || `HTTP ${r.status}`);
    } catch (e) {
      toast(tr("顺序保存失败：{0}", e.message), 'err', 4200);
      await refreshPaperList();
    }
  });
}

/* ───────────────── 文件面板：右键菜单 / 内联新建 / 重命名 / 删除 ───────────────── */

/** 文件名/夹名前端清洗（服务端会再洗一遍） */
function sanitizeClientFolderName(name) {
  const n = String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
  return n ? n.slice(0, 80) : null;
}

function initFileContextMenu() {
  const menu = $('#fileCtx');
  if (!menu) return;
  // Library hides the reader's left sidebar; its shared menu must live outside it.
  document.body.append(menu);
  const close = () => { menu.hidden = true; menu.innerHTML = ''; };
  document.addEventListener('click', (e) => { if (!menu.hidden && !menu.contains(e.target)) close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  window.addEventListener('blur', close);
  // 只接管文件列表 / 拖入区 / 筛选框的右键
  document.addEventListener('contextmenu', (e) => {
    if (!e.target.closest?.('#fileList, #dropzone, #fileFilter, #homeFolders, #homeNewFolder')) return;
    e.preventDefault();
    const folderLi = e.target.closest?.('li.folder[data-path]');
    const fileLi = e.target.closest?.('li[data-path]:not(.folder)');
    // 已多选：右键落在某个已选文件上（或在多选状态里右键别的文件）→ 批量菜单
    if (fileLi && state.fileSel.size > 1) {
      const path = fileLi.dataset.path;
      if (!state.fileSel.has(path)) setFileSelection([path], { anchor: path });
      else syncFileSelection();
      showBatchFileCtx(e.clientX, e.clientY);
      return;
    }
    const target = folderLi
      ? { kind: 'folder', path: folderLi.dataset.path, name: folderLi.dataset.folder }
      : fileLi
        ? { kind: 'file', path: fileLi.dataset.path, name: fileLi.dataset.name }
        : { kind: 'blank' };
    showFileCtx(e.clientX, e.clientY, target);
  });
}

/** 多选后的右键菜单：批量删除 / 批量移动 / 取消选择 */
function showBatchFileCtx(x, y) {
  const menu = $('#fileCtx');
  if (!menu) return;
  const paths = [...state.fileSel];
  menu.hidden = false;
  menu.innerHTML = '';
  const item = (label, fn, danger) => el('button', {
    type: 'button',
    class: `ctx-item${danger ? ' danger' : ''}`,
    text: label,
    onclick: (e) => { e.stopPropagation(); menu.hidden = true; fn(); },
  });
  menu.append(el('div', { class: 'ctx-title', text: tr("已选 {0} 个文件", paths.length) }));
  menu.append(item(tr("删除所选（{0}）", paths.length), () => deleteSelectedFiles(), true));
  menu.append(item(tr("移动到…"), () => showBatchMoveTargets(menu, paths)));
  menu.append(item(tr("取消选择"), () => clearFileSelection()));
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, window.innerWidth - r.width - 8)}px`;
  menu.style.top = `${Math.min(y, window.innerHeight - r.height - 8)}px`;
}

/** 批量移动的目标文件夹列表（根 + 所有文件夹） */
function showBatchMoveTargets(menu, paths) {
  menu.hidden = false;   // 同 showMoveTargets：换列表时把菜单重新显示出来
  menu.innerHTML = '';
  menu.append(el('div', { class: 'ctx-title', text: tr("移动 {0} 个文件到", paths.length) }));
  const pick = (to) => { menu.hidden = true; moveSelectedFiles(to); };
  menu.append(el('button', { type: 'button', class: 'ctx-item', text: tr("根目录"), onclick: () => pick('') }));
  for (const f of state.folders || []) {
    menu.append(el('button', { type: 'button', class: 'ctx-item', text: f.path, onclick: () => pick(f.path) }));
  }
  const r = menu.getBoundingClientRect();
  menu.style.top = `${Math.min(parseFloat(menu.style.top) || 0, window.innerHeight - r.height - 8)}px`;
}

function showFileCtx(x, y, target) {
  const menu = $('#fileCtx');
  if (!menu) return;
  menu.hidden = false;
  menu.innerHTML = '';
  const item = (label, fn, danger) => el('button', {
    type: 'button',
    class: `ctx-item${danger ? ' danger' : ''}`,
    text: label,
    onclick: (e) => { e.stopPropagation(); menu.hidden = true; fn(); },
  });
  if (target.kind === 'blank') {
    menu.append(item(tr("新建文件夹"), () => startInlineCreate('')));
  } else if (target.kind === 'folder') {
    menu.append(item(tr('新建子文件夹'), () => startInlineCreate(target.path)));
    menu.append(item(tr("重命名"), () => startInlineRename(target.path, target.name)));
    menu.append(item(tr('删除文件夹（保留论文）'), () => deleteFolder(target.path, target.name), true));
    menu.append(item(tr("移动到…"), () => showMoveTargets(menu, target)));
  } else {
    menu.append(item(tr("在新窗口打开"), () => openReaderWindow((state.papers || []).find((p) => (p.path || p.name) === target.path))));
    menu.append(item(tr("移动到…"), () => showMoveTargets(menu, target)));
    menu.append(item(tr("删除"), () => {
      const p = (state.papers || []).find((pp) => (pp.path || pp.name) === target.path);
      if (p) deletePaper(p);
    }, true));
  }
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, window.innerWidth - r.width - 8)}px`;
  menu.style.top = `${Math.min(y, window.innerHeight - r.height - 8)}px`;
}

/** 「移动到…」：菜单原地换成目标列表（根 + 各文件夹；文件夹移动跳过自身/子孙） */
function showMoveTargets(menu, target) {
  menu.hidden = false;   // 菜单项点击时先 hidden=true 再回调：换目标列表必须重新显示，否则看起来「没反应」
  menu.innerHTML = '';
  menu.append(el('div', { class: 'ctx-title', text: tr("移动「{0}」到", target.name) }));
  const pick = (to) => { menu.hidden = true; moveItem(target.path, to); };
  menu.append(el('button', { type: 'button', class: 'ctx-item', text: tr("根目录"), onclick: () => pick('') }));
  for (const f of state.folders || []) {
    if (target.kind === 'folder' && (f.path === target.path || f.path.startsWith(`${target.path}/`))) continue;
    menu.append(el('button', { type: 'button', class: 'ctx-item', text: f.path, onclick: () => pick(f.path) }));
  }
  const r = menu.getBoundingClientRect();
  menu.style.top = `${Math.min(parseFloat(menu.style.top) || 0, window.innerHeight - r.height - 8)}px`;
}

/** 内联新建文件夹（根下或指定父夹下） */
function startInlineCreate(parentPath) {
  const inLibrary = !document.body.classList.contains('reading');
  const redraw = () => { renderPaperList(); renderHome(); };
  if (parentPath && !state.folderOpen.has(parentPath)) {
    state.folderOpen.add(parentPath);
    saveFolderOpen();
  }
  redraw();
  const list = inLibrary ? $('#homeFolders') : $('#fileList');
  if (!list) return;
  const input = el('input', { class: 'inline-name', placeholder: tr("新文件夹名，Enter 确认") });
  const li = el(inLibrary ? 'div' : 'li', { class: inLibrary ? 'home-folder-row inline-create' : 'folder inline-create' }, input);
  if (inLibrary && parentPath) {
    const parent = [...list.querySelectorAll('[data-folder-path]')].find(node => node.dataset.folderPath === parentPath);
    if (parent) parent.after(li); else list.prepend(li);
  } else if (!parentPath) {
    list.prepend(li);
  } else {
    const ul = [...$$('#fileList ul.folder-children')].find((u) => u.dataset.parent === parentPath);
    (ul || list).prepend(li);
  }
  input.focus();
  let done = false;
  const commit = async () => {
    if (done) return;
    done = true;
    const name = input.value.trim();
    if (!name) { redraw(); return; }
    try {
      const q = new URLSearchParams({ name });
      if (parentPath) q.set('parent', parentPath);
      const r = await fetch(`/api/folders?${q}`, { method: 'POST' });
      let j = {};
      try { j = await r.json(); } catch { /* 非 JSON */ }
      if (!r.ok) throw new Error(j?.error?.message || `HTTP ${r.status}`);
      if (parentPath && !state.folderOpen.has(parentPath)) { state.folderOpen.add(parentPath); saveFolderOpen(); }
      await refreshPaperList();
      renderHome();
      toast(tr("已创建文件夹「{0}」", j.path || j.name), 'ok', 2400);
    } catch (e) {
      toast(tr("创建文件夹失败：{0}", e.message), 'err', 4200);
      redraw();
    }
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') commit();
    else if (e.key === 'Escape') { done = true; redraw(); }
  });
  input.addEventListener('blur', commit);
}

/** 内联重命名文件夹（改磁盘真实目录名；内部 PDF 的 docId / 笔记 / 会话不受影响） */
function startInlineRename(folderPath, name) {
  const inLibrary = !document.body.classList.contains('reading');
  const redraw = () => { renderPaperList(); renderHome(); };
  const li = inLibrary ? [...$$('#homeFolders [data-folder-path]')].find(node => node.dataset.folderPath === folderPath)
    : [...$$('#fileList li.folder')].find((x) => x.dataset.path === folderPath);
  if (!li) return;
  const input = el('input', { class: 'inline-name', value: name });
  li.classList.add('renaming');
  li.replaceChildren(input);
  input.focus();
  input.select();
  let done = false;
  const commit = async () => {
    if (done) return;
    done = true;
    const to = input.value.trim();
    if (!to || to === name) { redraw(); return; }
    try {
      await relocateLibraryFolder(folderPath, () => fetch('/api/folders', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: folderPath, to }),
      }));
      await refreshPaperList();
      renderHome();
      toast(tr("已重命名「{0}」→「{1}」", name, to), 'ok', 2600);
    } catch (e) {
      toast(tr("重命名失败：{0}", e.message), 'err', 4200);
      redraw();
    }
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') commit();
    else if (e.key === 'Escape') { done = true; redraw(); }
  });
  input.addEventListener('blur', commit);
}

function directSubfoldersOf(folderPath) {
  const prefix = `${folderPath}/`;
  const children = new Set();
  for (const folder of state.folders || []) {
    const p = folder.path || '';
    if (!p.startsWith(prefix)) continue;
    const rest = p.slice(prefix.length);
    if (rest) children.add(`${prefix}${rest.split('/')[0]}`);
  }
  for (const paper of state.papers || []) {
    const p = folderOf(paper.path || paper.name);
    if (!p.startsWith(prefix)) continue;
    const rest = p.slice(prefix.length);
    if (rest) children.add(`${prefix}${rest.split('/')[0]}`);
  }
  return [...children].sort();
}

async function deleteFolder(folderPath, name) {
  const count = state.papers.filter(paper => pathInFolder(paper.path || paper.name, folderPath)).length;
  const subfolders = directSubfoldersOf(folderPath);
  if (subfolders.length) {
    const parent = folderOf(folderPath);
    const parentLabel = parent ? parent.split('/').pop() : tr('根目录');
    const choice = await sessionsConfirm({
      title: tr('删除文件夹「{0}」？', name),
      body: tr('包含 {0} 个子文件夹与 {1} 篇论文。保留内部结构会把子文件夹和论文上移到「{2}」；打平会把全部论文移到根目录。同名子文件夹自动编号；论文冲突或其他文件会保留原文件夹。',
        subfolders.length, count, parentLabel),
      okText: tr('保留内部结构'),
      secondaryText: tr('打平到根目录'),
      cancelText: tr('取消'),
    });
    if (choice === 'primary') await doDeleteFolder(folderPath, { preserveStructure: true });
    else if (choice === 'secondary') await doDeleteFolder(folderPath, { preserveStructure: false });
    return;
  }
  const ok = await sessionsConfirm({ title: tr('删除文件夹「{0}」？', name),
    body: count ? tr('其中 {0} 篇论文将移到根目录；同名冲突或其他文件会保留原文件夹。', count)
      : tr('只删除空文件夹；其他文件会保留，取消不会删除任何内容。'), okText: tr('删除文件夹（保留论文）') });
  if (ok) await doDeleteFolder(folderPath, { preserveStructure: false });
}

async function doDeleteFolder(folderPath, { preserveStructure = false } = {}) {
  if (folderMutationBusy) { toast(tr('正在处理文件夹，请稍后再试')); return; }
  const wasReading = document.body.classList.contains('reading') && agentWorkspaceView !== 'full';
  setFolderMutationBusy(true);
  try {
    const destParent = preserveStructure ? folderOf(folderPath) : '';
    let movedPaperCount = 0;
    if (preserveStructure) {
      const subfolders = directSubfoldersOf(folderPath);
      for (const sub of subfolders) {
        await relocateLibraryFolder(sub, () => fetch('/api/move', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ from: sub, to: destParent }),
        }), { nested: true });
      }
      const directPapers = state.papers.filter(paper => folderOf(paper.path || paper.name) === folderPath);
      movedPaperCount = directPapers.length;
      for (const paper of directPapers) await organizePaperMove({ from: paper.path || paper.name, to: destParent });
    } else {
      const papers = state.papers.filter(paper => pathInFolder(paper.path || paper.name, folderPath));
      movedPaperCount = papers.length;
      for (const paper of papers) await organizePaperMove({ from: paper.path || paper.name, to: '' });
    }
    const r = await fetch(`/api/folders?path=${encodeURIComponent(folderPath)}&mode=empty`, { method: 'DELETE' });
    let j = {};
    try { j = await r.json(); } catch { /* 非 JSON */ }
    if (!r.ok) throw new Error(j?.error?.message || `HTTP ${r.status}`);
    const label = folderPath.split('/').pop();
    if (preserveStructure) {
      toast(tr('已删除文件夹「{0}」，子文件夹与论文已保留结构并移至「{1}」', label, destParent ? destParent.split('/').pop() : tr('根目录')), 'ok', 3200);
    } else {
      toast(movedPaperCount ? tr('已删除文件夹「{0}」，其中 {1} 篇 PDF 移到根目录', label, movedPaperCount)
        : tr('已删除文件夹「{0}」', label), 'ok', 3200);
    }
    state.folderOpen = new Set([...state.folderOpen].filter(path => !pathInFolder(path, folderPath)));
    saveFolderOpen();
    if (pathInFolder(currentFolderPath(), folderPath)) {
      state.currentFolder = destParent; persistCurrentFolder(); renderFolderSwitch();
    }
    if (homeView.folder !== null && pathInFolder(homeView.folder, folderPath)) homeView.folder = destParent;
  } catch (e) {
    toast(tr("删除文件夹失败：{0}", e.message), 'err', 5000);
  } finally {
    try {
      await refreshPaperList(); renderHome();
      if (wasReading && !viewer?.pdf && organizerReadingPositions.has(state.doc?.path)) await openDoc({ ...state.doc });
    } finally { setFolderMutationBusy(false); }
  }
}

/** 删除一篇 PDF（只删文件；笔记 / 会话 / 进度留在 data/，重新导入还能看到） */
const pendingPaperDeletes = new Set();
async function deletePaper(p) {
  const path = p.path || p.name;
  if (!path || pendingPaperDeletes.has(path)) return;
  pendingPaperDeletes.add(path);
  const isCurrent = () => !!state.doc && (state.doc.path || state.doc.name) === path;
  try {
    const ok = await sessionsConfirm({
      title: tr("删除「{0}」", p.name),
      body: tr("将删除文件「{0}」，不可恢复。笔记、问答会话与阅读进度会保留。", path),
      okText: tr("删除"), danger: true,
    });
    if (!ok) return;
    // Save the currently displayed document before removing its file; a failed
    // save leaves the file and reader intact.
    if (isCurrent()) {
      await saveSessionNow();
      await saveProgressNow({ silent: true });
    }
    const q = new URLSearchParams({ path });
    const r = await runWithDeadline(signal => fetch(`/api/papers?${q}`, { method: 'DELETE', signal }), { timeoutMs: 15000 });
    let j = {};
    try { j = await r.json(); } catch { /* 非 JSON */ }
    if (!r.ok) throw new Error(j?.error?.message || `HTTP ${r.status}`);
    state.papers = state.papers.filter((x) => (x.path || x.name) !== path);
    tabsStore.tabs = tabsStore.tabs.filter(tab => (tab.path || tab.name) !== path);
    if (!tabsStore.tabs.some(tab => tab.docId === tabsStore.active)) tabsStore.active = '';
    if (isCurrent()) closeDeletedDoc();
    dropDocView(p.docId);
    dropPdfHandle(p.docId);
    paperAccess.release(p.url);
    paperTextCache.delete(p.docId);
    state.fileSel.delete(path);
    tabsSyncBar();
    tabsPersist();
    // Keep the saved per-paper progress, but prevent stale-last-document cleanup
    // on the next boot from interpreting this intentional deletion as lost data.
    if (serverState.lastDoc === p.docId) {
      serverState = { ...serverState, lastDoc: null, lastUrl: null, lastName: null };
      await queueProgressSave(serverState).catch(() => {
        toast(tr("阅读进度保存失败，当前进度仍在内存中。"), 'err', 5000);
      });
    }
    renderPaperList();
    renderHome();
    toast(tr("已删除「{0}」", p.name), 'ok', 2800);
  } catch (e) {
    toast(tr("删除失败：{0}", e.message), 'err', 5000);
  } finally {
    pendingPaperDeletes.delete(path);
  }
}

/** 正在读的那篇被删掉：清理阅读态及在途加载，回到首页。 */
function closeDeletedDoc() {
  beginDocumentNavigation();
  homeReadingState = null;
  cancelSearch({ clearInput: true, close: true, focus: false });
  hideDocLoading();
  parkChatSession();
  abortStream('paper-deleted', 'document');
  persistSession.cancel?.();
  saveProgress.cancel?.();
  // Detach the canvas without destroying a PDF still owned by an active chat.
  const handle = viewer?.detach();
  if (handle && state.doc?.docId) {
    pdfHandles.set(state.doc.docId, handle);
    dropPdfHandle(state.doc.docId);
  } else viewer?.close();
  state.doc = null;
  syncComposerMode();
  state.viewerDocId = null;
  displayedChatKey = '';
  refreshChatJobState();
  document.title = 'prt';
  const nameEl = $('#docName');
  if (nameEl) { nameEl.textContent = tr("未打开文档"); nameEl.title = ''; }
  const page = $('#pageInput');
  if (page) page.value = '–';
  const count = $('#pageCount');
  if (count) count.textContent = '–';
  for (const li of $$('#fileList li')) li.classList.remove('active');
  setView('home');
}

let fileImportQueue = null;
let localObjectUrl = null;
function enqueueImports(files, folder = '', open = false) {
  if (!fileImportQueue) {
    const showPdf = j => openDoc({ name: j.name, url: j.url, docId: j.docId, path: j.path || j.name });
    const panel = createImportPanel({ open: showPdf, retry: task => fileImportQueue.retry(task), clear: () => fileImportQueue.clearFinished() });
    fileImportQueue = createImportQueue({
      run: (task, progress) => uploadPdfFile(task.file, task.folder, task.id, progress),
      changed: tasks => panel.render(tasks), duplicate: task => panel.duplicate(task),
      completed: async task => { await refreshPaperList(); if (task.open) await showPdf(task.result); },
      failed: async task => {
        if (!task.open || task.presentation) return;
        toast(tr("导入失败（{0}），先用临时方式打开", task.error), 'err', 5000);
        if (localObjectUrl) URL.revokeObjectURL(localObjectUrl);
        localObjectUrl = URL.createObjectURL(task.file);
        await openDoc({ name: task.name, url: localObjectUrl, docId: `local-${task.name}-${task.file.size}` });
      },
    });
    fileImportQueue.show = () => panel.show();
    window.addEventListener('beforeunload', event => {
      if (fileImportQueue.hasPending()) { event.preventDefault(); event.returnValue = ''; }
    });
  }
  fileImportQueue.show();
  fileImportQueue.add(files, folder, open);
}

/** 上传一个 PDF 到 papers/（folder=''=根；返回服务端落盘信息） */
async function uploadPdfFile(file, folder = '', taskId = '', progress = () => {}) {
  if (file.size > 256 * 1024 * 1024) throw new Error(tr('文件超过 256MB，无法导入'));
  const presentation = /\.pptx?$/i.test(file.name);
  const buf = await file.arrayBuffer();
  const q = new URLSearchParams({ name: file.name, taskId });
  if (folder) q.set('folder', folder);
  let stopped = false, polling = false;
  const poll = async () => {
    if (polling || stopped) return;
    polling = true;
    try {
      const r = await fetch(`/api/upload-status?${new URLSearchParams({ taskId })}`, { signal: AbortSignal.timeout(3000) });
      if (r.ok) {
        const info = await r.json();
        if (!stopped && ['waiting', 'converting'].includes(info.status)) progress(info.status);
      }
    } catch { /* The upload response remains authoritative. */ }
    finally { polling = false; }
  };
  const timer = presentation ? setInterval(poll, 700) : null;
  try {
    if (presentation) progress('waiting');
    const r = await fetch(`/api/upload?${q}`, {
      method: 'POST',
      headers: { 'Content-Type': presentation ? 'application/octet-stream' : 'application/pdf' },
      body: buf,
      // The server starts its conversion deadline only after this job reaches PowerPoint.
      ...(presentation ? {} : { signal: AbortSignal.timeout(60000) }),
    });
    let j = {};
    try { j = await r.json(); } catch { /* 非 JSON */ }
    if (!r.ok) throw new Error(localizedError(j?.error?.message || `HTTP ${r.status}`));
    return j;
  } finally { stopped = true; clearInterval(timer); }
}

/** 外部拖入（资源管理器）：PDF/PPT 导入目标夹；文件夹递归扫描并按原目录结构导入所有可导入文件 */
async function importExternalDrop(dt, targetFolder) {
  const { files: pdfFiles, dirs, skippedFiles } = collectExternalDrop(dt);
  if (pdfFiles.length) {
    if (targetFolder) await importPdfsToFolder(pdfFiles, targetFolder);
    else await importLocalFiles(pdfFiles);
  }
  for (const dirEntry of dirs) {
    try { await importExternalFolder(dirEntry, targetFolder); }
    catch (error) { toast(tr('读取文件夹「{0}」失败：{1}', dirEntry.name, error?.message || String(error)), 'err', 4800); }
  }
  if (!pdfFiles.length && !dirs.length && skippedFiles > 0) {
    toast(tr("支持 PDF、PPT 和 PPTX 文件"), 'err', 3600);
    return;
  }
  await refreshPaperList();
}

async function createLibraryFolder(name, parent = '') {
  const q = new URLSearchParams({ name });
  if (parent) q.set('parent', parent);
  const r = await fetch(`/api/folders?${q}`, { method: 'POST' });
  let j = {};
  try { j = await r.json(); } catch { /* 非 JSON */ }
  if (!r.ok) throw new Error(localizedError(j?.error?.message || `HTTP ${r.status}`));
  return j.path || j.name;
}

/** 外部文件夹 → 递归扫描所有可导入文件（PDF/PPT/PPTX），按原目录结构在 papers/ 下建夹并批量入队 */
async function importExternalFolder(entry, parent) {
  const tree = await scanDirectoryEntry(entry);
  if (tree.truncatedDirs > 0) {
    toast(tr("有 {0} 个过深子文件夹超出层级限制，已跳过", tree.truncatedDirs), 'info', 4200);
  }
  if (!tree.totalFiles) {
    toast(tr("「{0}」里没有可导入的文件（支持 PDF、PPT 和 PPTX）", entry.name), 'info', 4200);
    return;
  }
  const result = await importScannedFolderTree(tree, parent, {
    createFolder: createLibraryFolder,
    enqueueFiles: (files, folderPath) => importPdfsToFolder(files, folderPath),
  });
  for (const failure of result.failedFolders) {
    if (failure.reason === 'invalid-name') {
      toast(tr("忽略非法文件夹名「{0}」", failure.name), 'err', 3600);
    } else {
      toast(tr("创建文件夹「{0}」失败：{1}", failure.name, failure.error), 'err', 4200);
    }
  }
  if (result.rootPath) {
    if (parent) state.folderOpen.add(parent);
    if (result.createdFolders.length <= 8) {
      for (const folderPath of result.createdFolders) {
        state.folderOpen.add(folderPath);
        // Also open all parent folders so nested structure is visible
        const parts = folderPath.split('/');
        for (let i = 1; i < parts.length; i++) {
          state.folderOpen.add(parts.slice(0, i).join('/'));
        }
      }
    } else {
      state.folderOpen.add(result.rootPath);
      // Open all parents of root so it's visible
      const parts = result.rootPath.split('/');
      for (let i = 1; i < parts.length; i++) {
        state.folderOpen.add(parts.slice(0, i).join('/'));
      }
    }
    saveFolderOpen();
    renderPaperList();
  }
  if (result.queuedFiles > 0) {
    if (result.skippedFiles > 0) {
      toast(tr("已按目录结构加入导入队列：{0} 个文件（{1} 个文件夹），跳过 {2} 个不支持的文件",
        result.queuedFiles, result.createdFolders.length, result.skippedFiles), 'info', 4800);
    } else {
      toast(tr("已按目录结构加入导入队列：{0} 个文件（{1} 个文件夹）",
        result.queuedFiles, result.createdFolders.length), 'info', 4200);
    }
  }
}

async function importPdfsToFolder(pdfs, folder) {
  enqueueImports(pdfs, folder);
}

async function importLocalFiles(files) {
  const supported = pdfFilesFrom(files);
  if (!supported.length) { toast(tr("支持 PDF、PPT 和 PPTX 文件"), "err"); return; }
  enqueueImports(supported, "", supported.length === 1);
}

/**
 * 打开文档（多标签包装）：B 线 P1 的冷切换 —— 真正的加载/状态清理仍由 openDocColdSwitch 完成，
 * 这里只维护「工作区标签列表 + 活动标签 + 持久化」。
 */
function requireNavigationContext(isCurrent) {
  if (isCurrent && !isCurrent()) throw Object.assign(new Error('Reader context changed'), { code: 'CONTEXT_STALE' });
}
async function openDoc(target = {}, { isCurrent } = {}) {
  verrePanel?.close();
  requireNavigationContext(isCurrent);
  const listed = state.papers.find(paper => target.paperId ? paper.paperId === target.paperId : paper.docId === target.docId && paper.path === (target.path || target.name));
  if (listed) target = { ...target, ...listed };
  if (immersiveReading?.active && target.docId && target.docId !== state.doc?.docId) await immersiveReading.setActive(false);
  requireNavigationContext(isCurrent);
  if (conversationMoveBusy && target.docId !== moveTargetNavigation) return;
  if (agentWorkspaceView === 'full' && !agentNavigationBusy) return openAgentPaper(target, null, { isCurrent });
  if (agentWorkspaceView === 'closed' && agentSessionOverride && !agentNavigationBusy) {
    await changeAgentScope(null);
    requireNavigationContext(isCurrent);
    if (target.docId === state.viewerDocId) await sessionsOpenWorkspace({ choose: !chatViews.has(currentChatKey()) });
  }
  requireNavigationContext(isCurrent);
  // 回首页时保留的文档先恢复几何，随后切到别篇也能正确停放原阅读位置。
  if (!document.body.classList.contains('reading') && homeReadingState
      && state.viewerDocId === state.doc?.docId && viewer?.pdf === homeReadingState.pdf) setView('reading');
  const docId = String(target.docId || '');
  if (docId && state.doc?.docId === docId && state.viewerDocId === docId && viewer?.pdf
      && state.doc.path === (target.path || target.name) && state.doc.documentRevision === target.documentRevision) {
    documentViewSeq += 1;
    if (tabsFeatureEnabled() && tabsStore.tabs.some(tab => tab.docId === docId)) tabsStore.active = docId;
    if (!document.body.classList.contains('reading')) setView('reading');
    tabsSyncBar();
    tabsPersist();
    return;
  }
  const navigation = beginDocumentNavigation();
  const viewNavigation = documentViewSeq;
  const current = () => state.openSeq === navigation && documentViewSeq === viewNavigation;
  if (!tabsFeatureEnabled() || !tabsStore.booted) return openDocColdSwitch(target, { navigation });
  if (!docId) return openDocColdSwitch(target, { navigation });
  if (tabsStore.tabs.some((t) => t.docId === docId)) {
    await openDocColdSwitch(target, { navigation });
    if (current() && state.doc?.docId === docId) {
      const existing = tabsStore.tabs.find(tab => tab.docId === docId);
      if (existing) Object.assign(existing, tabFor(target));
      else tabsStore.tabs.push(tabFor(target));
      tabsStore.active = docId;
      tabsSyncBar();
      tabsPersist();
    }
    return;
  }
  if (tabsStore.tabs.length >= TABS_MAX) {
    toast(tr("最多同时打开 ") + TABS_MAX + tr(" 篇论文，先关掉一个标签再打开"), 'err', 4000);
    return;
  }
  await openDocColdSwitch(target, { navigation });
  if (!current() || state.doc?.docId !== docId) return;
  if (!tabsStore.tabs.some(tab => tab.docId === docId)) tabsStore.tabs.push(tabFor(target));
  tabsStore.active = docId;
  tabsSyncBar();
  tabsPersist();
}

/** 关闭标签：删列表 → 有邻居就切过去（冷切换）→ 最后一个回 Welcome */
async function closeTab(docId) {
  const id = String(docId || '');
  let idx = tabsStore.tabs.findIndex((t) => t.docId === id);
  if (idx < 0) return;
  if (state.doc?.docId === id) {
    const navigation = beginDocumentNavigation();
    const viewNavigation = documentViewSeq;
    const superseded = () => state.openSeq !== navigation || documentViewSeq !== viewNavigation;
    parkChatSession();
    abortStream('tab-close', 'document');
    persistSession.cancel?.(); saveProgress.cancel?.();
    try {
      if (sessionSaveInFlight) await sessionSaveInFlight;
      if (superseded()) return;
      await saveSessionNow();
      if (superseded()) return;
      await saveProgressNow({ silent: true });
    } catch {
      toast(tr("保存失败，标签已保留，请重试"), 'err', 5000); return;
    }
    if (superseded()) return;
  }
  idx = tabsStore.tabs.findIndex(tab => tab.docId === id);
  if (idx < 0) return;
  const [tab] = tabsStore.tabs.splice(idx, 1);
  pushClosedTab(tab);
  dropPdfHandle(tab.docId);   // B 线 P2：关掉的标签不再保留 PDF 句柄
  dropDocView(tab.docId);

  const wasActive = state.doc?.docId === id;
  if (!tabsStore.tabs.length) {
    await goWelcome();
    dropDocView(id); dropPdfHandle(id); releaseDocument(id);
    return;
  }
  const next = tabsStore.tabs[Math.min(idx, tabsStore.tabs.length - 1)];
  if (wasActive) {
    tabsStore.active = next.docId;
    await openDocColdSwitch({ name: next.name, url: next.url, docId: next.docId, path: next.path });
    if (state.doc?.docId === id) {
      tabsStore.tabs.splice(idx, 0, tab); tabsStore.active = id; tabsSyncBar(); tabsPersist(); return;
    }
    if (state.doc?.docId !== next.docId) tabsStore.tabs = tabsStore.tabs.filter((t) => t.docId !== next.docId);
  }
  if (!tabsStore.tabs.length) {
    await goWelcome();
    dropDocView(id); dropPdfHandle(id); releaseDocument(id);
    return;
  }
  if (!tabsStore.tabs.some((t) => t.docId === state.doc?.docId)) tabsStore.active = tabsStore.tabs[0].docId;
  tabsSyncBar();
  tabsPersist();
  dropDocView(id); dropPdfHandle(id); releaseDocument(id);
}

/** 激活标签（与 openDoc 同一条路：已打开就只激活，切文档走冷切换） */
async function activateTab(docId) {
  const tab = tabsStore.tabs.find((t) => t.docId === docId);
  if (tab) await openDoc({ name: tab.name, url: tab.url, docId: tab.docId, path: tab.path });
}

/** 拖拽排序 */
function moveTab(docId, index) {
  const from = tabsStore.tabs.findIndex((t) => t.docId === docId);
  if (from < 0) return;
  const [tab] = tabsStore.tabs.splice(from, 1);
  const to = Math.max(0, Math.min(Number(index) || 0, tabsStore.tabs.length));
  tabsStore.tabs.splice(to, 0, tab);
  tabsSyncBar();
  tabsPersist();
}

/** Ctrl+Shift+T：重开最近关闭的标签 */
async function reopenClosedTab() {
  const tab = popClosedTab();
  if (!tab) return;
  await openDoc({ name: tab.name, url: tab.url, docId: tab.docId, path: tab.path });
}

/** 关掉全部标签 → Welcome（现有 #home 书架页；文档对象保留，只是不在工作区里） */
async function goWelcome({ skipSave = false } = {}) {
  homeReadingState = null;
  const navigation = beginDocumentNavigation();
  const viewNavigation = documentViewSeq;
  cancelSearch({ clearInput: true, close: true, focus: false });
  parkChatSession();
  abortStream('document-switch', 'document');
  hideDocLoading();
  // B 线 P2：回 Welcome 也把当前文档挂起（PDF 句柄 + 右栏 DOM），之后切回来是热切换
  if (state.doc?.docId) parkDocView(state.doc.docId);
  if (state.doc?.docId && state.viewerDocId === state.doc.docId && viewer?.pdf) {
    try {
      const handle = viewer.detach();
      if (handle) {
        handle.sourcePath = state.doc.path;
        handle.documentRevision = state.doc.documentRevision;
        pdfHandles.set(state.doc.docId, handle);
        while (pdfHandles.size > TABS_MAX) dropPdfHandle(pdfHandles.keys().next().value);
      }
    } catch { /* 挂起失败不影响回首页 */ }
  }
  if (state.doc && !skipSave) {
    try { await saveSessionNow(); } catch { /* 保存失败不挡回首页 */ }
  }
  if (state.openSeq !== navigation || documentViewSeq !== viewNavigation) return;
  state.viewerDocId = null;
  displayedChatKey = '';
  refreshChatJobState();
  tabsStore.active = '';
  tabsStore.tabs = [];
  tabsSyncBar();
  tabsPersist();
  state.folderClosed = true;   // 这个文件夹已完全关闭：下次打开默认新会话
  cleanStaleLastDoc();
  setView('home');
  $('#docName').textContent = tr('书架');
  $('#docName').title = '';
  document.title = 'prt';
  refreshReturnButton();
  renderScopeMenu();
  checkConfigWarning();
}

/** 标签条 + 快捷键（boot 调用；没挂载点或开关关掉就退回旧行为） */
function initTabs() {
  const mount = $('#tabBarMount');
  if (!mount || !tabsFeatureEnabled()) {
    if (mount) mount.remove();
    tabsStore.booted = true;
    syncHomeBtnVisibility();
    return;
  }
  tabsStore.bar = createTabBar({
    mount,
    onActivate: (docId) => activateTab(docId),
    onClose: (docId) => closeTab(docId),
    onReorder: (docId, index) => moveTab(docId, index),
    onNewWindow: (docId, move) => openReaderWindow(tabsStore.tabs.find((t) => t.docId === docId), { move }),
    onOpenDoc: (doc) => openDoc({ name: doc.name, url: doc.url, docId: doc.docId, path: doc.path }),
    getCurrentFolder: () => !document.body.classList.contains('reading') && homeView.folder !== null
      ? homeView.folder : currentFolderPath(),
    listFolderDocs: () => (state.papers || []).map((paper) => ({
      ...paper,
      folder: String(paper.path || '').includes('/') ? String(paper.path).slice(0, String(paper.path).lastIndexOf('/')) : '',
    })),
  });
  tabsStore.bar.render([], '');
  installTabsShortcuts();
  tabsStore.booted = true;
  syncHomeBtnVisibility();
}

/** 快捷键：Ctrl+W 关闭 / Ctrl+Shift+T 重开 / Ctrl+Tab·PageUp/Down 切换 / Ctrl+1..9 直达 */
function installTabsShortcuts() {
  document.addEventListener('keydown', (e) => {
    if (!tabsFeatureEnabled() || !tabsStore.booted) return;
    if (!(e.ctrlKey || e.metaKey)) return;
    const list = tabsStore.tabs;
    const key = String(e.key || '').toLowerCase();
    if (key === 'w' && !e.shiftKey && !e.altKey) {
      const id = state.doc?.docId || tabsStore.active;
      if (id && list.some((t) => t.docId === id)) { e.preventDefault(); e.stopPropagation(); closeTab(id); }
      return;
    }
    if (key === 't' && e.shiftKey) { e.preventDefault(); e.stopPropagation(); reopenClosedTab(); return; }
    if (key === 'tab' || e.key === 'PageDown' || e.key === 'PageUp') {
      if (!list.length || (list.length < 2 && document.body.classList.contains('reading'))) return;
      e.preventDefault();
      e.stopPropagation();
      const cur = list.findIndex((t) => t.docId === (state.doc?.docId || tabsStore.active));
      const step = (e.shiftKey || e.key === 'PageUp') ? -1 : 1;
      const next = list[(cur + step + list.length) % list.length];
      if (next && (next.docId !== state.doc?.docId || !document.body.classList.contains('reading'))) activateTab(next.docId);
      return;
    }
    if (/^[1-9]$/.test(e.key) && !e.shiftKey && !e.altKey) {
      const num = Number(e.key);
      const target = num === 9 ? list[list.length - 1] : list[num - 1];
      if (target && (target.docId !== state.doc?.docId || !document.body.classList.contains('reading'))) { e.preventDefault(); e.stopPropagation(); activateTab(target.docId); }
    }
  }, true);
}

function startupPagePreference() {
  try {
    const value = localStorage.getItem('reader.startupPage');
    return ['library', 'resume', 'agent'].includes(value) ? value : 'library';
  } catch { return 'library'; }
}

async function showStartupPage() {
  setView('home');
  if (startupPagePreference() === 'agent') await openAgentWorkspace({ landing: true });
}

/** Restore tab identities without forcing a PDF open when starting in Library. */
async function bootTabWorkspace() {
  cleanStaleLastDoc();
  const ws = loadWorkspace();
  const url = new URL(location.href);
  const openName = url.searchParams.get('open');
  const openId = url.searchParams.get('document');
  const papers = state.papers || [];
  const byId = new Map(papers.map((paper) => [paper.docId, paper]));
  const named = openId ? papers.find((paper) => paper.docId === openId) || null : openName
    ? papers.find((paper) => paper.name === openName || paper.name.replace(/\.pdf$/i, '') === openName) || null
    : null;
  if (openId && !named) toast(tr("未找到指定文档，可能已经移动或删除"), 'err', 4500);
  if (openName && !named) toast(tr("papers/ 里没有找到 ") + openName, 'err', 4000);

  // ① 先恢复上次的工作区（文件还在的标签才恢复；打开顺序不变）
  const restorable = ws.tabs.filter((t) => byId.has(t.docId));
  if (restorable.length) {
    // tabFor keeps the integration identity, so the first paper-list refresh does not rebuild the strip.
    tabsStore.tabs = restorable.map((t) => tabFor(byId.get(t.docId))).slice(0, TABS_MAX);
    tabsStore.active = '';
    tabsSyncBar();
  }
  // Explicit document links and a language-change reload retain their destination.
  if (!openName && !openId && !sessionStorage.getItem('reader.reopenLanguageSettings') && startupPagePreference() !== 'resume') {
    tabsStore.active = tabsStore.tabs.some(tab => tab.docId === ws.active) ? ws.active : tabsStore.tabs[0]?.docId || '';
    tabsSyncBar();
    await showStartupPage();
    return;
  }
  // ② 这次要打开哪篇：?open 指定 > 上次活动标签 > 第一个标签
  const wanted = named
    ? (tabsStore.tabs.find((t) => t.docId === named.docId) || tabFor({ ...named, path: named.path || named.name }))
    : (tabsStore.tabs.find((t) => t.docId === ws.active) || tabsStore.tabs[0]
      || (startupPagePreference() === 'resume' && byId.has(serverState.lastDoc) ? tabFor(byId.get(serverState.lastDoc)) : null));
  if (!wanted) { await goWelcome(); return; }
  if (!tabsStore.tabs.some((t) => t.docId === wanted.docId)) {
    if (tabsStore.tabs.length >= TABS_MAX) { await goWelcome(); return; }
    tabsStore.tabs.push(wanted);
    tabsSyncBar();
  }
  await openDocColdSwitch({ name: wanted.name, url: wanted.url, docId: wanted.docId, path: wanted.path },
    { resumeWorkspace: restorable.some(tab => tab.docId === wanted.docId) });
  if (state.doc?.docId !== wanted.docId) {
    tabsStore.tabs = tabsStore.tabs.filter((t) => t.docId !== wanted.docId);
    if (!tabsStore.tabs.length) await goWelcome();
    else { tabsSyncBar(); tabsPersist(); }
    return;
  }
  tabsStore.active = wanted.docId;
  tabsSyncBar();
  tabsPersist();
}

async function openDocColdSwitch({ name, url, docId, path }, { navigation = beginDocumentNavigation(), resumeWorkspace = false } = {}) {
  const myOpen = navigation;
  const viewNavigation = documentViewSeq;
  const superseded = () => myOpen !== state.openSeq || viewNavigation !== documentViewSeq;
  if (superseded()) return;
  cancelSearch({ clearInput: true, close: true, focus: false });
  parkChatSession();
  abortStream('document-switch', 'document');
  if (hasChatScope() && state.sessionEntries.length) {
    persistSession.cancel?.();
    try {
      if (sessionSaveInFlight) await sessionSaveInFlight;
      if (superseded()) return;
      await saveSessionNow();
    } catch (e) {
      if (superseded()) return;
      toastAction(tr("当前会话保存失败，仍停留在「{0}」。", state.doc?.name || agentName), tr("重试"), async () => {
        await saveSessionNow();
        toast(tr("会话已保存，现在可以切换论文"), 'ok');
      }, 'err', 12000);
      return;
    }
  }
  if (superseded()) return;
  const prevDocId = state.doc?.docId || null;
  const prevDocumentRevision = state.doc?.documentRevision;
  const prevPath = state.doc?.path || '';
  const prevReady = state.viewerDocId === prevDocId;
  // B 线 P2：切走前把上一篇的右栏 DOM 与会话状态整体停放，切回来直接挂回（不重放渲染）
  if (prevDocId) parkDocView(prevDocId);
  // 阅读上下文跟随目标文档；标签属于整个工作区，不随文件夹切换关闭。
  ensureFolderForDoc(docId, path || name, { resumeWorkspace });
  const targetRevision = state.papers.find(paper => paper.docId === docId && paper.path === (path || name))?.documentRevision;
  if (prevDocId === docId && (prevPath !== (path || name) || prevDocumentRevision !== targetRevision)) { dropPdfHandle(docId); dropDocView(docId); }
  hideTranslationCard();
  clearQuoteHighlight();          // 换论文：引用高亮属于上一篇，必须清掉
  state.selection = null;
  state.doc = { ...(state.papers.find(paper => paper.docId === docId && paper.path === (path || name)) || {}), name, url, docId, path: path || name };
  // 面板布局不再按论文分叉（阶段 2.2a）：换论文不重载 state.panels
  state.viewerDocId = null;
  refreshReturnButton();
  document.title = `${name} · prt`;
  $('#docName').textContent = name;
  $('#docName').title = name;
  // 注意：这里不切视图。真正切到阅读态是在 viewer.load() 成功之后 ——
  // 加载失败要能退回首页，中间过程也不该先露出一个空白正文区。
  // 换论文：只清译文块（每篇各自一份）；问答块是全局会话共用的，保留 DOM 不重绘
  clearTranslateBlock();
  syncComposerMode();
  viewer.paintSelection(null);
  // 换论文后上一篇的「释 / 译 / ＋对话」浮动气泡作废：否则会拿着上一篇的选区提问
  hideBubble();
  hideTranslationCard();

  state.history = [];
  state.sessionSummary = '';
  state.summaryCovered = 0;
  state.sessionEntries = [];
  mountChatSession();
  state.cache.clear();
  // 换论文了：整篇文本和阅读索引都作废；单次范围也随论文切换复位。
  state.docText = null;
  state.docTextDoc = null;
  state.docDigest = null;
  // 页型扫描结果 / 扫描件阅读索引：换论文即作废（缓存仍按文件指纹留在 localStorage）
  state.docProfile = null;
  state.docProfileDoc = null;
  state.docProfilePromise = null;
  state.scanDigest = null;
  state.scanDigestDoc = null;
  state.scanDigestPromise = null;
  // 让 state 的两个标记重新对齐当前范围（同一套推导，不重复实现）
  applyRangeForSend(currentRange());
  // 换论文了：参考文献列表作废，等用户再打开这一块时才重新解析（按需，不在这里跑）。
  // 阶段 3：先把代际令牌抬一格，再清状态 —— 旧论文在途的解析 / 查询回来时
  // 会发现自己是上一代，整批丢弃，一个字都不写进新论文（R1/R2/R3/R5）。
  relBumpGen();
  state.refs = [];
  state.refsDoc = null;
  state.refsParsing = null;
  state.relHint = '';
  resetRelView();               // 搜索 / 分组折叠只活在内存里，换论文即重置
  // 换文档时关闭上一篇论文的引用卡片。
  state.cite = null;
  $('#citeBox')?.classList.add('hidden');
  // 换论文：操作结果不再适用（缓存按 docId 存，别串到新论文头上）
  state.opsDone = {};
  state.opsDoc = null;
  // 「读懂论文」的教学进度 / 教学对象 / 教学缓存也属于上一篇论文
  resetTeachingState();
  hideOpsMenu();
  renderRelations();
  // 换论文时把「这次会发什么」重新播报一遍（范围没变，但可用性变了：整篇要有一篇装好的论文）
  updateComposerHint();
  renderScopeMenu();
  for (const li of $$('#fileList li')) li.classList.toggle('active', li.dataset.id === docId);

  // B 线 P2：热切换状态（在 try 外声明，加载成功后的首屏/会话阶段也要用）
  let hotSwitch = false;
  const hotTrace = window.__hotTrace ? {} : null;
  const hotMark = (key, t0) => { if (hotTrace) hotTrace[key] = Math.round(performance.now() - t0); };
  // 第一次打开这篇（没有挂起的 PDF 句柄）→ 正文区显示加载提示；热切换不显示，避免「闪一下」
  if (!pdfHandles.get(docId)) showDocLoading(name);
  try {
    // B 线 P2：热切换 —— 先把上一篇挂起成句柄（同一篇下次切回来直接 attach）
    if (prevReady && prevDocId && prevDocId !== docId && viewer?.pdf) {
      try {
        const handle = viewer.detach();
        if (handle) {
          handle.sourcePath = prevPath;
          handle.documentRevision = prevDocumentRevision;
          pdfHandles.set(prevDocId, handle);
          while (pdfHandles.size > TABS_MAX) dropPdfHandle(pdfHandles.keys().next().value);
        }
      } catch { /* 挂起失败就退回冷加载 */ }
    }
    let cachedHandle = pdfHandles.get(docId) || null;
    if (cachedHandle && (cachedHandle.sourcePath !== (path || name) || cachedHandle.documentRevision !== targetRevision)) { dropPdfHandle(docId); cachedHandle = null; }
    hotSwitch = !!cachedHandle;
    const tAttach = performance.now();
    // 把文件大小传给 viewer：几十/上百 MB 的 PDF 走「只取需要的字节范围」策略
    const paperMeta = (state.papers || []).find((p) => p && (p.path || p.name) === (path || name));
    const paperSize = Number(paperMeta?.size) || 0;
    let r;
    try {
      r = hotSwitch ? await viewer.attach(cachedHandle) : await viewer.load(url, name, { size: paperSize });
    } catch (e) {
      // 本地文件服务偶发返回非 200/206（PDF.js 会抛 `Unexpected server response (NNN)`）：
      // 实测多由「同时开了两个阅读器窗口、共用同一份 data」引起（第二个窗口抢 WebView2
      // 用户数据目录，本地服务也可能读到正在被重写的文件）。冷加载重试一次；热切换失败
      // 则退回完整冷加载，不把一次偶发失败直接甩给用户。
      if (superseded() || isAbortish(e)) throw e;
      const status = /Unexpected server response \((\d+)\)/.exec(String(e?.message || e))?.[1] || '';
      console.warn('[openDoc] PDF 首次加载失败，准备重试', { docId, status, err: e });
      if (cachedHandle) {
        pdfHandles.delete(docId);
        cachedHandle = null;
      }
      hotSwitch = false;
      await new Promise((res) => setTimeout(res, 300));
      if (superseded()) return;
      r = await viewer.load(url, name, { size: paperSize });
    }
    hotMark('attach', tAttach);
    if (cachedHandle) {
      pdfHandles.delete(docId);
      pdfHotAttaches += 1;
    }
    if (superseded()) return;
    if (r?.stale) return;
  } catch (e) {
    // 被后一次打开顶替了、或者这次加载本来就被中断 → 一律不动界面（加载提示由新的那次打开接管）
    if (superseded() || isAbortish(e)) return;
    hideDocLoading();
    const msg = String(e?.message || e);
    const code = /Unexpected server response \((\d+)\)/.exec(msg)?.[1] || '';
    // 给一句可执行的解释：这是本地文件服务没返回 200/206，而不是论文损坏 /
    // 网络问题（如果同时开着两个阅读器窗口，它们会抢同一份 data，关掉多余的再试）。
    const hint = code
      ? tr("：本地文件服务返回 {0}，请确认文件仍在书架中后重试", code)
      : '';
    toast(tr("打开失败：{0}{1}", msg, hint), 'err', code ? 9000 : 6000);
    console.warn('[openDoc] 打开失败', { docId, err: e });
    state.doc = null;
    state.viewerDocId = null;
    document.title = 'prt';
    $('#docName').textContent = tr('书架');
    $('#docName').title = '';
    // 打开失败退回首页（不再是一个既不像欢迎页、又不像错误页的模糊容器）
    setView('home');
    $('#pageInput').value = '–';
    $('#pageCount').textContent = '–';
    for (const li of $$('#fileList li')) li.classList.remove('active');
    refreshReturnButton();
    renderScopeMenu();
    checkConfigWarning();
    return;
  }
  if (superseded()) return;
  // PDF 真的加载出来了才切到阅读态（见上面「不切视图」的说明）
  setView('reading');
  const saved = serverState.docs?.[docId];
  const userZoomed = !!(saved && saved.fit === false && saved.scale > 0.2);
  if (userZoomed) {
    viewer.setScale(saved.scale, { keepCenter: false });
    viewer._fitMode = false;   // setScale 可能因为数值相同而提前返回，这里补一刀
  } else {
    viewer.fitWidth();
  }
  if (superseded()) return;
  // 侧栏状态和正文宽度在打开后才最终稳定；首页先前可能按旧宽度留下低密度位图。
  // 等一帧布局完成后重画第一页，避免出现「第一页糊、第二页清楚」的首屏差异。
  // （页面被隐藏时 rAF 不触发 —— 自动化 `--background` 窗口 —— 用定时器兜底。）
  await nextFrame();
  if (superseded()) return;
  // B 线 P2：热切换时 attach 已经渲染了可见页，不再拆掉重画首屏（这是切换耗时的大头）
  if (!hotSwitch) await viewer.refreshPage?.(1);
  if (superseded()) return;
  // 首屏已经画出来了：撤掉加载提示（后面的目录/笔记/会话恢复在阅读视图里继续，不挡正文）
  hideDocLoading();
  syncZoom(viewer.scale);
  // 底栏的页码也要在打开时立刻有值：`onPageChange` 不保证在这个时点已经触发过
  //（实测首次打开时底栏还停在占位符「–」，而顶栏已经是 1/16）。直接同步一次。
  syncFootPage(viewer.current, viewer.numPages);
  let tStage = performance.now();
  const hotView = hotSwitch ? unparkDocView(docId) : false;
  if (hotView) hotMark('restoreSessionList', tStage);
  if (hotView) {
    // 已打开过：右栏 DOM/会话/目录/笔记直接从停放区挂回，不再重放（用户口径：已经打开的就不要每次都重新渲染）
    hotMark('restoreView', tStage);
    tStage = performance.now();
  } else {
    await renderOutline();
    hotMark('outline', tStage);
    tStage = performance.now();
    await renderNotes();
    hotMark('notes', tStage);
    if (superseded()) return;
    tStage = performance.now();
    // 只恢复文档级译文；问答归属由 sessions.js 决定（恢复上次 / 新建 / 显示选择卡片，用户拍板 B）
    await restoreSession(docId, { only: 'translate' });
    if (superseded()) return;
    await sessionsOnDocOpened(docId);
    hotMark('session', tStage);
    if (superseded()) return;
  }
  // 每篇论文独立模式：问答区各论文各一份。热切回时停放的只是这篇的会话状态，
  // 屏幕上的聊天 DOM 可能还是上一篇的 —— 必须按这篇论文自己的会话重放一次。
  // 目标论文键下可能还没有这段会话（例如刚切到按论文模式）：读不到就清掉错误指针，
  // 按正常流程重新接上这篇论文自己的会话（新建或恢复）。
  if (hotView && effectiveSessionScopeMode() === 'paper') {
    try {
      await restoreSession(docId, { only: 'chat' });
    } catch {
      setActiveSidFor(docId, '');
      await sessionsOnDocOpened(docId).catch(() => {});
    }
    sessionsOnSessionChanged({ refresh: false });
    if (superseded()) return;
  }
  // 热切回不会走 sessionsOnDocOpened，入口标记必须在打开结束时清掉，别让下一次冷开误判。
  // 极端情况（文件夹切换后第一篇正好命中热切回）仍要补一次「打开文件夹时」的策略执行。
  if (hotView) {
    const wasFolderEntry = folderEntryPending;
    folderEntryPending = false;
    pendingSessionOpen = false;
    if (wasFolderEntry) {
      folderEntryPending = true;
      await sessionsOnDocOpened(docId);
      if (superseded()) return;
    }
  }
  // 换论文了：会话条要跟着换成这一篇的当前会话名（热切回直接用停放区的列表，不再请求）
  tStage = performance.now();
  if (!hotView) await loadSessionList();
  if (superseded()) return;
  hotMark('sessionList', tStage);
  if (hotTrace) { hotTrace.hot = hotSwitch; window.__lastHotTrace = hotTrace; }
  renderSessionBar();
  // 新会话（历史为空）时，带上这篇论文之前会话的摘要；切换论文/会话后重新算
  loadPaperMemory();
  if (saved?.page && saved.page > 1) await viewer.goToPage(saved.page);
  if (superseded()) return;
  const movedPosition = organizerReadingPositions.get(path || name);
  if (movedPosition) {
    await viewer.goToPage(movedPosition.page || 1);
    if (superseded()) return;
    if (movedPosition.fitMode) viewer.fitWidth();
    else { viewer.setScale(movedPosition.scale, { keepCenter: false }); viewer._fitMode = false; }
    viewer.layout();
    viewer.container.scrollTop = movedPosition.scrollTop || 0;
    viewer.container.scrollLeft = movedPosition.scrollLeft || 0;
    if (movedPosition.anchor && agentWorkspaceView !== 'full') viewer._restoreAnchor(movedPosition.anchor);
    viewer._handleScroll();
    if (homeReadingState?.path === (path || name)) homeReadingState.pdf = viewer.pdf;
    organizerReadingPositions.delete(path || name);
    await viewer.refreshPage?.(viewer.current);
    if (superseded()) return;
    syncZoom(viewer.scale);
    syncFootPage(viewer.current, viewer.numPages);
  }
  state.viewerDocId = docId;
  translationAlignment.refresh();
  // 底栏控件到这一刻才真的可用（`syncFootEnabled` 要求 viewerDocId === doc.docId）
  syncFootEnabled(true);
  refreshReturnButton();
  saveProgress();
  renderScopeMenu();
  // 后台判定页型（是否有文本层 / 是否扫描件）：不阻塞首屏，扫描件提示只在结果出来后才弹。
  // 之后「问答带不带页图」「读懂论文能不能按图理解」都依赖它。
  startDocProfileScan(docId);
  if (state.useFullText) warmDocText();
}

/** pdf.js 在加载任务被销毁时会抛这类异常，属于「这次加载作废了」，不是真失败 */
const isAbortish = (e) => /abort|destroy|cancel|stale/i.test(`${e?.name || ''} ${e?.message || ''}`);


async function renderOutline() {
  const list = $('#outlineList');
  const myDoc = state.doc?.docId;
  list.innerHTML = '';
  $('#outlineCount').textContent = '';
  if (!viewer?.pdf) return;
  let items = [];
  try { items = await viewer.getOutline(); } catch { items = []; }
  if (state.doc?.docId !== myDoc) return;
  if (!items.length) {
    list.append(el('li', { class: 'empty', text: tr("这篇论文没有内置目录，可用全文搜索定位内容") }));
    return;
  }
  $('#outlineCount').textContent = `(${items.length})`;
  for (const it of items) {
    list.append(el('li', {
      class: `lv${Math.min(5, it.level)}`,
      title: it.top !== null && it.top !== undefined ? tr("{0}（点它标题会顶到最上面）", it.title) : it.title,
      text: it.title,
      // 有目标 Y 就精确停在标题上；没有（Fit/FitV 这类）才退回滚到页顶
      onclick: () => { if (it.page) jumpToDestWithHistory(it, { smooth: true }); },
    }));
  }
}

async function renderNotes() {
  const list = $('#notesList');
  const myDoc = state.doc?.docId;
  const targetDoc = state.doc && { ...state.doc };
  list.innerHTML = '';
  if (!myDoc) return;
  try {
    const snapshot = await entityNotes.read(targetDoc);
    if (state.doc?.docId !== myDoc) return;
    state.highlights = snapshot.items || [];
  } catch { /* 忽略 */ }
  if (state.doc?.docId !== myDoc) return;
  viewer?.setHighlights(state.highlights);
  $('#notesCount').textContent = state.highlights.length ? `(${state.highlights.length})` : '';
  // 笔记可能在别处被删（左栏删除 / 换论文），回答卡片上的图标要跟着回到「未保存」
  syncAllAnswerNoteButtons();
  if (!state.highlights.length) {
    list.append(el('li', { class: 'empty', text: tr("选中文字或收藏回答，留下第一条笔记") }));
    return;
  }
  for (const h of [...state.highlights].sort((a, b) => (b.ts || 0) - (a.ts || 0))) {
    list.append(el('li', {
      dataset: { id: h.id },
      title: h.note || h.text || '',
      onclick: (e) => {
        if (e.target.closest('.nact')) return;
        if (h.page) jumpToPageWithHistory(h.page, { smooth: true });
      },
    },
      el('div', { class: 'np', text: `p.${h.page}${h.note ? tr(" · 有笔记") : ''}` }),
      // 回答存下来的笔记标一下来源，免得和「正文划选收藏」混在一起（只是一个提示词，不是新数据）
      h.source === 'answer' ? el('div', { class: 'nflag', text: tr("来自回答") }) : null,
      el('div', { class: 'nt', text: h.text }),
      h.note ? el('div', { class: 'nt nnote', text: h.note }) : null,
      el('div', { class: 'nact' },
        el('button', { title: tr("写 / 改笔记"), onclick: () => openNoteEditor(h) }, iconEl('pencil', { size: 14 })),
        el('button', { class: 'del', title: tr("删除"), onclick: () => deleteNoteItem(h.id) }, iconEl('close', { size: 14 })),
      ),
    ));
  }
}

async function saveNotes(task = entityNotes.prepare(state.doc, state.highlights)) {
  await entityNotes.save(task);
  if (state.doc?.docId === task.doc.docId) await renderNotes();
  return task;
}

async function addHighlight(sel, note = '') {
  const targetDoc = state.doc && { ...state.doc };
  if (!await allowEdit(tr("笔记"))) return;
  if (!targetDoc || state.doc?.docId !== targetDoc.docId) return;
  if (!sel) return;
  const text = sel.cleanText || cleanText(sel.text || '');
  const groups = sel.rectsByPage && Object.keys(sel.rectsByPage).length
    ? sel.rectsByPage
    : { [sel.page || viewer?.current || 1]: sel.rects || [] };
  const added = [];
  for (const [pageStr, rects] of Object.entries(groups)) {
    added.push({
      id: `h${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      page: Number(pageStr),
      rects: rects || [],
      text: text.slice(0, 2000),
      note: added.length === 0 ? note : '',
      ts: Date.now(),
    });
  }
  if (!added.length) return;
  state.highlights.push(...added);
  viewer?.setHighlights(state.highlights);
  const task = entityNotes.prepare(targetDoc, state.highlights);
  try { await saveNotes(task); }
  catch (error) {
    toastAction(tr('笔记保存失败，草稿已保留：{0}', error.message), tr('重试'), () => saveNotes(task), 'err', 12000);
    throw error;
  }
  await renderNotes();
  return added[0];
}


/** 这篇论文里，byId 对应的那条笔记还在不在（可能在左栏被删掉了） */
function findAnswerNote(byId) {
  if (!byId) return null;
  return state.highlights.find((h) => h.id === byId) || null;
}

/** 回答卡片的笔记按钮：已保存态用同一张纸把加号换成对勾，并常亮强调色 */
function answerNoteButton(entry) {
  const saved = !!findAnswerNote(entry.root.__noteId);
  const label = saved ? tr("已在笔记中") : tr("添加到笔记");
  const btn = el('button', {
    class: `act-icon note-act${saved ? ' saved' : ''}`,
    title: label,
    'aria-label': label,
    onclick: () => openAnswerNoteEditor(entry),
  }, iconEl(saved ? 'note-check' : 'note-plus'));
  entry.root.__noteBtn = btn;
  return btn;
}

/** 状态 2：窄标题行（默认就是用户的问题），右侧只有确认 / 取消两个图标 */
function openAnswerNoteEditor(entry) {
  const root = entry.root;
  if (root.__noteEditor) { root.__noteEditor.querySelector('input')?.focus(); return; }
  const existing = findAnswerNote(root.__noteId);
  root.__noteTarget = state.doc && { ...state.doc };
  root.__noteOriginal = existing && JSON.parse(JSON.stringify(existing));
  const input = el('input', {
    class: 'note-title',
    type: 'text',
    value: (existing?.text || root.__question || '').slice(0, 120),
    placeholder: tr("笔记标题（默认用你的问题）"),
    'aria-label': tr("笔记标题"),
  });
  const row = el('div', { class: 'note-edit' },
    el('span', { class: 'ic' }, iconEl('note-plus', { size: 14 })),
    input,
    el('span', { class: 'note-edit-acts' },
      el('button', {
        class: 'act-icon', title: tr("保存笔记"), 'aria-label': tr("保存笔记"),
        onclick: () => confirmAnswerNote(entry),
      }, iconEl('check')),
      el('button', {
        class: 'act-icon', title: tr("取消"), 'aria-label': tr("取消保存笔记"),
        onclick: () => { closeAnswerNoteEditor(entry); toast(tr("已取消，没有写入笔记"), '', 1400); },
      }, iconEl('close')),
    ),
  );
  row.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); confirmAnswerNote(entry); }
    if (e.key === 'Escape') { e.preventDefault(); closeAnswerNoteEditor(entry); }
  });
  root.__noteEditor = row;
  root.append(row);
  setTimeout(() => { input.focus(); input.select(); }, 20);
}

function closeAnswerNoteEditor(entry) {
  const row = entry.root.__noteEditor;
  if (row) { row.remove(); entry.root.__noteEditor = null; }
}

/** 状态 3/4：写进 notes 存储 → 按钮变已保存 → 左栏列表同步增加一项 */
async function confirmAnswerNote(entry) {
  if (!await allowEdit(tr("笔记"))) return;
  const root = entry.root;
  const row = root.__noteEditor;
  if (!row) return;
  const targetDoc = root.__noteTarget;
  if (!targetDoc) return;
  const rec = root.__sessionRecord || {};
  const question = String(root.__question || rec.quote || '').trim();
  const answer = String(rec.text || '').trim();
  if (!answer) { toast(tr("这条回答还没有内容，先等它生成完"), 'err', 2200); return; }
  const title = (row.querySelector('input')?.value || '').trim() || question || tr("来自回答的笔记");
  // 只记一个主依据页：优先记录里那一页（发问时那一页 / 引用所在页），退回当前页
  const page = Number(rec.page || (state.doc?.docId === targetDoc.docId ? viewer?.current : 0) || 0) || 0;

  const existing = root.__noteOriginal;
  const item = existing || {
    id: `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    source: 'answer',
    rects: [],
    ts: Date.now(),
  };
  item.text = title.slice(0, 2000);
  item.note = answer.slice(0, 8000);
  item.page = page;
  item.ts = Date.now();
  const task = entityNotes.edit(targetDoc, item, existing?.revision);
  root.__noteId = item.id;
  closeAnswerNoteEditor(entry);

  try {
    await saveNotes(task);
    await renderNotes();
    syncAnswerNoteButton(root);
    toast(tr("已存进笔记"), 'ok', 1300);
  } catch (e) {
    toastAction(tr("笔记保存失败：{0}，内容仍保留在这一条上。", e.message), tr("重试"),
      async () => { await saveNotes(task); syncAnswerNoteButton(root); toast(tr("已存进笔记"), 'ok'); },
      'err', 12000);
  }
}
/** 按当前是否已保存，把按钮切到「加号 / 对勾」两态之一 */
function syncAnswerNoteButton(root) {
  const btn = root.__noteBtn;
  if (!btn) return;
  const saved = !!findAnswerNote(root.__noteId);
  const label = saved ? tr("已在笔记中") : tr("添加到笔记");
  btn.replaceChildren(iconEl(saved ? 'note-check' : 'note-plus'));
  btn.title = label;
  btn.setAttribute('aria-label', label);
  btn.classList.toggle('saved', saved);
}

/** 会话恢复 / 左栏删除笔记之后，让按钮重新对上真实状态（找不到就是未保存） */
function syncAllAnswerNoteButtons() {
  for (const node of $$('#aiArea .msg.assistant')) {
    if (node.__noteBtn) syncAnswerNoteButton(node);
  }
}

/* 点正文里的 [12]：跳到文末那条参考文献，并可以一键去 arXiv/OpenAlex/Crossref 找它的 PDF */

function initCiteBox() {
  $('#citeClose').onclick = () => $('#citeBox').classList.add('hidden');
  $('#citeSearch').onclick = () => searchCite();
  $('#citeReturn').onclick = async () => {
    await returnToPreviousPosition();
    $('#citeBox').classList.add('hidden');
  };
  // 阶段 3：详情面板（从关系列表点进来时没有「返回原位置」这个语义，改用「跳回正文」）
  $('#citeJump').onclick = () => jumpToCiteInBody();
  $('#citeCopy').onclick = () => copyText(state.cite?.ref?.text || '');
  document.addEventListener('mousedown', (e) => {
    if ($('#citeBox').classList.contains('hidden')) return;
    if (e.target.closest('#citeBox') || e.target.closest('.cite-link')) return;
    // 热点自己不吃鼠标事件，`e.target` 不再是 `.cite-link`（见 style.css），按坐标再判一次，
    // 免得「点 [n] 时先把卡片关掉、再重新打开」闪一下
    if (viewer?.citeAt?.(e.clientX, e.clientY)) return;
    $('#citeBox').classList.add('hidden');
  });
}

/** 详情面板的「跳回正文」：到 PDF 里这条参考文献所在的页面去，并收起卡片 */
function jumpToCiteInBody() {
  const page = Number(state.cite?.ref?.page) || 0;
  $('#citeBox').classList.add('hidden');
  if (page > 0) jumpToPageWithHistory(page, { smooth: true });
}

async function handleCite({ nums, page, anchor }) {
  const n = nums[0];
  const citeSeq = (state.citeSeq = (state.citeSeq || 0) + 1);
  const ref = await viewer.findReference(n);
  // 连点不同引用时，旧请求不能把新卡片覆盖掉。
  if (citeSeq !== state.citeSeq) return;
  if (!ref) { toast(tr("正文里没找到 [{0}] 对应的文献条目", n), 'err', 3000); return; }
  // 只比较「这一个编号的条目」是否就在当前页。不能因为同页存在其它参考文献条目，
  // 就把结论段/表格里的正文引用误判成已经在文献表页。
  const onReferencePage = ref.page === page;
  showCiteBox(n, ref, anchor, { canReturn: !onReferencePage });
  if (!onReferencePage) jumpToPageWithHistory(ref.page, { smooth: true });
}

function placeBox(box, anchor) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const w = Math.min(400, vw - 24);
  const left = clamp(anchor ? anchor.left : vw - w - 30, 10, Math.max(10, vw - w - 10));
  let top = anchor ? anchor.bottom + 10 : 90;
  if (top > vh - 240 && anchor) top = Math.max(52, anchor.top - 250);
  top = clamp(top, 52, Math.max(52, vh - 240));
  box.style.width = `${w}px`;
  // 用户把这个卡片拖动过就沿用它挪到的位置，否则按锚点自动摆
  const p = applyCardPos(box, left, top);
  box.style.left = `${p.left}px`;
  box.style.top = `${p.top}px`;
}

function showCiteBox(n, ref, anchor, { canReturn = true } = {}) {
  state.cite = { n, ref };
  const box = $('#citeBox');
  box.classList.remove('hidden');
  $('#citeReturn').classList.toggle('hidden', !canReturn);
  $('#citeTitle').textContent = tr("参考文献 [{0}] · p.{1}", n, ref.page);
  $('#citeText').textContent = ref.text;
  renderCiteDetail();
  placeBox(box, anchor);
}

function renderCiteDetail() {
  const out = $('#citeDetail');
  if (!out) return;
  out.replaceChildren();
  const ref = state.cite?.ref;
  if (!ref) return;
  if (ref.lib) {
    out.append(el('div', { class: 'cite-item' },
      el('div', { class: 'ci-top' }, el('span', { class: 'ci-badge', text: tr("书架已有") })),
      el('div', { class: 'cd-name', text: ref.lib.name.replace(/\.pdf$/i, '') }),
      el('div', { class: 'ci-acts' },
        el('button', {
          text: tr("打开"),
          onclick: () => {
            $('#citeBox').classList.add('hidden');
            openDoc({ name: ref.lib.name, url: ref.lib.url, docId: ref.lib.docId });
          },
        }))));
  }

}

/** Manual paper lookup leaves the reader immediately; no internal result list. */
function searchPaperInBrowser(ref) {
  const query = String(ref?.text || '').replace(/^\s*\[\d+\]\s*/, '').replace(/\s+/g, ' ').trim();
  if (!query) return false;
  return openExternal('https://www.bing.com/search?q=' + encodeURIComponent(query));
}

function searchCite() { return searchPaperInBrowser(state.cite?.ref); }

/* 点气泡上的「✎」= 收藏这段文字，然后立刻弹出编辑框写笔记；
   正文右边缘会出现一个小书签，点它就能随时读 / 改这条笔记。 */

function initNoteBox() {
  $('#noteSave').onclick = () => saveNoteBox();
  $('#noteClose').onclick = () => saveNoteBox();          // 关闭即保存，不会白写
  $('#noteDelete').onclick = () => deleteNoteBox();
  $('#noteText').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); saveNoteBox(); }
    if (e.key === 'Escape') { e.preventDefault(); saveNoteBox(); }
  });
  // 点到别处也保存关闭，避免笔记丢失
  document.addEventListener('mousedown', (e) => {
    if ($('#noteBox').classList.contains('hidden')) return;
    if (e.target.closest('#noteBox') || e.target.closest('.hl-pin')) return;
    saveNoteBox();
  });
}

function openNoteEditor(item, anchorBox) {
  if (!item) return;
  state.editingId = item.id;
  state.editingNote = { doc: { ...state.doc }, item: JSON.parse(JSON.stringify(item)) };
  const box = $('#noteBox');
  box.classList.remove('hidden');
  $('#noteTitle').textContent = tr("笔记 · p.{0}", item.page);
  $('#noteQuote').textContent = item.text || '';
  $('#noteText').value = item.note || '';
  $('#noteHint').textContent = tr("Ctrl+Enter 保存 · 留空也会保存这段文字");

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const w = Math.min(380, vw - 24);
  const left = clamp(anchorBox ? anchorBox.left : vw - w - 30, 10, Math.max(10, vw - w - 10));
  let top = anchorBox ? anchorBox.bottom + 10 : 90;
  if (top > vh - 230 && anchorBox) top = Math.max(52, anchorBox.top - 250);
  top = clamp(top, 52, Math.max(52, vh - 230));
  box.style.width = `${w}px`;
  // 拖动过的位置优先，没拖过才按锚点自动摆
  const pos = applyCardPos(box, left, top);
  box.style.left = `${pos.left}px`;
  box.style.top = `${pos.top}px`;
  setTimeout(() => $('#noteText').focus(), 30);
}

function openNoteEditorById(id) {
  const item = state.highlights.find((x) => x.id === id);
  if (item) openNoteEditor(item);
}

function closeNoteBox() {
  $('#noteBox').classList.add('hidden');
  state.editingId = null;
  state.editingNote = null;
}

async function saveNoteBox() {
  const editing = state.editingNote;
  const val = $('#noteText').value.trim();
  if (!await allowEdit(tr("笔记"))) return;
  if (!editing || state.editingNote !== editing) return;
  const item = editing.item;
  closeNoteBox();
  if (!item) return;
  if ((item.note || '') === val) return;      // 没改就不写盘
  item.note = val;
  const task = entityNotes.edit(editing.doc, item, item.revision);
  try {
    await saveNotes(task);
    viewer?.setHighlights(state.highlights);
    await renderNotes();
    toast(val ? tr("笔记已保存") : tr("已收藏这段文字"), 'ok', 1300);
  } catch (e) {
    toastAction(tr("笔记保存失败：{0}，内容仍保留。", e.message), tr("重试"), async () => {
      await saveNotes(task); toast(tr("笔记已保存"), 'ok');
    }, 'err', 12000);
  }
}

async function deleteNoteBox() {
  const editing = state.editingNote;
  if (!await allowEdit(tr("笔记"))) return;
  if (state.editingNote !== editing) return;
  closeNoteBox();
  if (editing) await deleteNoteItem(editing.item.id, editing);
}

async function deleteNoteItem(id, frozen = null) {
  const target = frozen || { doc: state.doc && { ...state.doc }, item: state.highlights.find(item => item.id === id) };
  if (!target.doc || !target.item) return;
  const task = entityNotes.remove(target.doc, JSON.parse(JSON.stringify(target.item)));
  if (!await allowEdit(tr("笔记"))) return;
  try { await saveNotes(task); syncAllAnswerNoteButtons(); }
  catch (e) {
    syncAllAnswerNoteButtons();
    toastAction(tr("删除未保存：{0}，笔记已恢复。", e.message), tr("重试"), () => saveNotes(task), 'err', 12000);
  }
}

function deferSelectionChanged(options = {}, delay = 10) {
  const docId = state.doc?.docId;
  const openSeq = state.openSeq;
  setTimeout(() => {
    if (docId === state.doc?.docId && openSeq === state.openSeq) onSelectionChanged(options);
  }, delay);
}

function selectionForAction(fresh = viewer?.getSelectionInfo()) {
  const saved = state.selection;
  if (saved?.docId && saved.docId !== state.doc?.docId) return null;
  if (!fresh) return saved;
  if (saved?.parts?.length && saved.tailText === fresh.text) return { ...saved, box: fresh.box };
  return { ...fresh, cleanText: cleanText(fresh.text), docId: state.doc?.docId || '' };
}

function initSelection() {
  const v = $('#viewer');
  // 原生 ::selection 已设成透明，这里自己画不重叠的方块（拖动过程中也在刷新）
  document.addEventListener('selectionchange', throttle(() => {
    if (state._dragSelecting && state._downAt && state._lastPt) {
      viewer?.repairSelectionEnds?.({ anchor: state._downAt, focus: state._lastPt, allowCollapsed: true });
    }
    const info = viewer?.getSelectionInfo();
    // 只在「确实有一个新选区」时更新方块。
    // 选区为空时故意不动：虚拟化把页面卸掉时浏览器也会顺手把选区清空，
    // 那时若跟着清，滚回来就再也看不到刚才选的是哪一段了（用户反馈的 bug）。
    // 真正的「取消选择」由点击别处 / Esc / 做出新选择来触发。
    if (info) viewer?.paintSelection(selectionForAction(info)?.rectsByPage || info.rectsByPage);
  }, 50));
  v.addEventListener('touchend', () => deferSelectionChanged({}, 60));
  document.addEventListener('copy', (event) => {
    if (!event.clipboardData || !viewer?.getSelectionInfo()) return;
    const selected = selectionForAction();
    if (!selected?.cleanText) return;
    event.clipboardData.setData('text/plain', selected.cleanText);
    event.preventDefault();
  });

  document.addEventListener('mouseup', (e) => {
    if (e.target?.closest?.('#bubble, #citeBox, #noteBox, #settingsModal')) return;
    const down = state._downAt;
    const moved = down
      ? Math.hypot(e.clientX - down.x, e.clientY - down.y)
      : 999;
    const isClick = moved < 5;
    const onControl = !!e.target?.closest?.('button, input, select, textarea, label, a');
    state._downAt = null;
    state._lastPt = null;
    /* 右栏回答 / 译文里的选区：走同一个气泡，但只保留「加入问答 / 直接解释 / 复制」。
       和正文选区互斥（浏览器只允许一个 DOM 选区，切过来时正文选区已经没了）。 */
    if (rightSelectionHost()) {
      state._dragSelecting = false;
      setTimeout(() => onRightSelectionChanged({ deselect: isClick && !onControl }), 10);
      return;
    }
    /* 正文 [n] 热点：`.cite-link` 是 pointer-events:none 的（不然 mousedown 落在 div 上，
       浏览器给不出真正的文字锚点，一次小拖选能选出跨页的 2700 多字），
       所以点击改成在这里按坐标判命中。 */
    if (isClick && !onControl) {
      const cite = viewer?.citeAt?.(e.clientX, e.clientY);
      if (cite) {
        // 单击热点和「点空白」一样会把浏览器选区塌掉，这里照样清一遍（否则气泡没了、
        // state.selection 还在，按 T 会翻出旧文字）
        onSelectionChanged({ deselect: true });
        scheduleCiteAction(cite, e.detail || 1);
        return;
      }
      /* PDF 自带的链接（目录 / 图表引用 / 网址）与图片区域：同样按坐标判命中。
         命中链接时不要再走「点空白」那条路，不然刚跳过去就被清一遍状态。 */
      if (pdfLinkActions?.handleClick(e)) {
        onSelectionChanged({ deselect: true });
        return;
      }
    }
    deferSelectionChanged({
      deselect: isClick && !onControl,
      down,
      up: { x: e.clientX, y: e.clientY },
    });
  });

  /* 记录拖动中的实时位置：选区跑偏时要靠它算「终点该落在哪个字上」 */
  document.addEventListener('mousemove', (e) => {
    if (state._downAt) state._lastPt = { x: e.clientX, y: e.clientY };
  }, { passive: true });

  /* 双击的那一下会先走一次单击路径 —— 卡片一开就会跳到文末，用户再也选不了这个 [5]。
     所以延迟一点点再开卡片；第二下（或 dblclick）一来就取消。 */
  document.addEventListener('dblclick', () => cancelCiteAction());

  /**
   * 拖着选到窗口外面松手，页面里根本收不到 mouseup。
   * 鼠标一离开窗口就当作松手处理（此时选区已经成型了）。
   */
  document.documentElement.addEventListener('mouseleave', () => {
    if (!state._dragSelecting) return;
    state._dragSelecting = false;
    // 把最后两个已知落点带上：选区一端若被浏览器算成容器位置，出窗口前也要纠正一次
    const down = state._downAt;
    const up = state._lastPt;
    state._downAt = null;
    state._lastPt = null;
    deferSelectionChanged({ down, up });
  });

  document.addEventListener('mousedown', (e) => {
    const t = e.target;
    if (t?.closest?.('#bubble, #citeBox, #noteBox, #settingsModal')) return;
    state._downAt = { x: e.clientX, y: e.clientY };
    // 在正文里按下 = 准备开始新的选择，标记一下防止漏掉「窗口外松手」
    if (t?.closest?.('#viewer')) state._dragSelecting = true;
  });

  // 只有正文区、整个文档或右栏结果区滚动时才收起气泡。
  // scroll 不冒泡，但 capture 阶段 window 能收到所有元素的滚动事件，
  // 不加判断的话，右侧面板流式输出时自动滚动会把气泡误关掉。
  window.addEventListener('scroll', (e) => {
    const t = e.target;
    if (t === document || t === document.documentElement || t === document.body
      || t === $('#viewer') || (t?.closest && t.closest('#aiArea'))) hideBubble();
  }, true);

  // 点气泡按钮时别把选区弄丢
  $('#bubble').addEventListener('mousedown', (e) => e.preventDefault());
  $('#bubble').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    // Keep the passage that opened this menu if PDF.js has rebuilt a text layer.
    if (btn.dataset.act === 'verre') {
      hideBubble();
      await verrePanel?.open(captureVerreSource(state.doc, state.selection));
      return;
    }
    // 用最新选区：用户可能在气泡弹出后又调整了选择范围
    const sel = selectionForAction();
    if (!sel?.cleanText) return;
    state.selection = sel;
    hideBubble();
    switch (btn.dataset.act) {
      case 'translate': doTranslate(sel); break;
      case 'add-translate': await addToTranslate(sel); break;
      case 'explain': doExplain(sel); break;
      case 'add': addToChat(sel); break;
      case 'note': {
        const item = await addHighlight(sel);
        if (item) openNoteEditor(item, sel.box);
        break;
      }
      case 'copy': copyText(sel.cleanText); break;
      default: break;
    }
  });
}

function onSelectionChanged({ deselect = false, down = null, up = null, retry = true } = {}) {
  state._dragSelecting = false;
  if (verrePanel?.active) return;
  if (down && up) viewer?.repairSelectionEnds?.({ anchor: down, focus: up, allowCollapsed: true });
  const info = viewer?.getSelectionInfo();
  if (!info) {
    const dragged = !!(down && up) && Math.hypot(up.x - down.x, up.y - down.y) >= 4;
    /* 文本层的 span 正在重建时（虚拟化重画、切片刷新）算不出字符位置，
       这一次纠正就会落空 —— 表现是「拖了半天一个字都没选出来」。
       这种时候给一次 90ms 后的重试（只重试一次，不会无限循环）。 */
    if (retry && dragged && !deselect) {
      deferSelectionChanged({ deselect: false, down, up, retry: false }, 90);
      return;
    }
    if (deselect) clearSelectionState();
    else hideBubble();
    return;
  }
  let text = cleanText(info.text);
  if (!text) {
    if (deselect) clearSelectionState();
    else hideBubble();
    return;
  }
  // Ctrl/⌘ + 划选：把上一次选区拼到前面（对付被图表/换栏切开的句子）
  const pending = state._pendingMerge;
  state._pendingMerge = null;
  if (pending && pending.docId === (state.doc?.docId || '')) {
    const part = { text, page: info.page, endPage: info.endPage, pages: info.pages, rectsByPage: info.rectsByPage, readingStart: info.readingStart };
    const parts = pending.parts || [{ text: pending.cleanText, page: pending.page,
      endPage: pending.endPage, pages: pending.pages, rectsByPage: pending.rectsByPage, readingStart: pending.readingStart }];
    if (!parts.some((p) => p.text === text && JSON.stringify(p.rectsByPage) === JSON.stringify(part.rectsByPage))) {
      info.parts = [...parts, part];
    } else info.parts = parts;
    info.tailText = info.text;
    text = info.parts.map((p) => p.text).join('\n\n');
    const rectsByPage = {};
    for (const p of info.parts) for (const [page, rects] of Object.entries(p.rectsByPage || {})) {
      (rectsByPage[page] ||= []).push(...rects);
    }
    info.rectsByPage = rectsByPage;
    info.pages = Object.keys(rectsByPage).map(Number).sort((a, b) => a - b);
    info.page = info.parts[0].page;
    info.rects = rectsByPage[info.page] || [];
    viewer?.paintSelection(rectsByPage);
  }
  info.cleanText = text;
  info.docId = state.doc?.docId || '';
  state.selection = info;
  showBubble(info);
}

function showBubble(sel) {
  if (verrePanel?.active) return;
  hideTranslationCard();
  const b = $('#bubble');
  const right = sel?.source === 'right';
  b.querySelector('[data-act="verre"]').hidden = right || !verrePanel || !state.doc?.documentRevision;
  b.dataset.source = right ? 'right' : 'body';
  // 同一套气泡：右栏里翻译 / 写笔记无意义（笔记需要正文锚点），只换文案
  const addTranslate = b.querySelector('button[data-act="add-translate"]');
  if (addTranslate) {
    addTranslate.title = immersiveReading?.active
      ? tr("加入译文：先收集多个选段，提交后每段单独显示")
      : tr("分段加入译文，跳过图注或脚注，最后合并翻译");
  }
  const add = b.querySelector('button[data-act="add"]');
  if (add) {
    const label = add.querySelector('span');
    if (label) label.textContent = right ? tr("加入问答") : tr("对话");
    add.title = right
      ? tr("加入问答区：可以继续加多段文字（不改正文选区）")
      : tr("加入对话：可以连续加多段文字，也可以加图片 (Q)");
  }
  b.classList.remove('hidden');
  const w = b.offsetWidth || 158;
  const h = b.offsetHeight || 32;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  // 选区被滚出视口时 box 可能是负数，必须钳进视口，否则气泡会飞到屏幕外点不到
  const left = clamp(sel.box.left + sel.box.width / 2 - w / 2, 8, Math.max(8, vw - w - 8));
  let top = sel.box.top - h - 8;
  if (top < 52) top = sel.box.bottom + 8;
  top = clamp(top, 52, Math.max(52, vh - h - 8));
  b.style.left = `${Math.round(left)}px`;
  b.style.top = `${Math.round(top)}px`;
}

function hideBubble() { $('#bubble').classList.add('hidden'); }

/**
 * 当前 DOM 选区是否落在右栏的回答 / 译文正文里。
 * 返回最近的 `.msg .text` 节点（用户自己发的消息不提供入口），否则 null。
 */
function rightSelectionHost() {
  const area = $('#aiArea');
  const sel = window.getSelection();
  if (!area || !sel || !sel.rangeCount || sel.isCollapsed) return null;
  const node = sel.getRangeAt(0).commonAncestorContainer;
  const el = node?.nodeType === 1 ? node : node?.parentElement;
  const textEl = el?.closest?.('.msg .text');
  if (!textEl || !area.contains(textEl)) return null;
  if (textEl.closest('.msg.user')) return null;
  return textEl;
}

/** 右栏选区：复用同一个气泡，只显示「加入问答 / 直接解释 / 复制」 */
function onRightSelectionChanged({ deselect = false } = {}) {
  if (!rightSelectionHost()) {
    if (deselect) clearSelectionState();
    else hideBubble();
    return;
  }
  const selection = window.getSelection();
  const text = cleanText(selection?.toString() || '');
  if (!text) {
    if (deselect) clearSelectionState();
    else hideBubble();
    return;
  }
  let rect = null;
  try { rect = selection.getRangeAt(0).getBoundingClientRect(); } catch { /* 选区中途失效 */ }
  if (!rect || (!rect.width && !rect.height)) { hideBubble(); return; }
  const sel = {
    text,
    cleanText: text,
    // 右栏文字是对话内容，不是 PDF 某页的原文：绝不能挂页码冒充「第 N 页原文」
    //（用户实测过：把上一轮回答里划的词标成第 2 页原文，模型对着第 2 页图片才发现对不上）。
    page: null,
    source: 'right',
    // 右栏选区没有正文那种跨页 rect 结构，直接用 DOM 选区矩形定位气泡
    box: {
      left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom,
      width: rect.width, height: rect.height,
    },
  };
  state.selection = sel;
  showBubble(sel);
}

let translationCardVersion = 0;
let translationCardStream = null;
let translationCardUI = null;
let immersiveReading = null;
const translationAlignment = createTranslationAlignment({
  getViewer: () => viewer, getBody: () => state.blockMeta.translate?.body, getDocId: () => state.doc?.docId,
  isReady: () => !!viewer?.pdf && state.viewerDocId === state.doc?.docId,
  jumpPage: jumpToPageWithHistory, fallback: navigateEntrySource,
  showTranslation: row => {
    if (immersiveReading?.active) { translationCardUI?.select(row.__sessionRecord); return; }
    revealTranslatePanel();
    requestAnimationFrame(() => {
      if (!row.isConnected) return;
      row.scrollIntoView({ block: 'nearest' });
      row.querySelector('.translation-position')?.focus({ preventScroll: true });
    });
  },
});
function translationRoot(record) {
  return [...(state.blockMeta.translate?.body?.children || [])].find(node => node.__sessionRecord?.id === record.id);
}
function initReadingTools() {
  let layoutBeforeBook = null;
  translationAlignment.bindSourceHover(viewer.container);
  const setComparisonMode = open => {
    $('#translationBoth').setAttribute('aria-pressed', String(open));
    $('#translationOnly').setAttribute('aria-pressed', String(!open));
    state.blockMeta.translate?.body.querySelectorAll('.translation-original').forEach(details => {
      details.open = open; details.dataset.defaultOpen = String(open);
    });
  };
  $('#translationBoth').onclick = () => setTranslationOriginalOpen(true);
  $('#translationOnly').onclick = () => setTranslationOriginalOpen(false);
  setComparisonMode(getTranslationOriginalOpen());
  window.addEventListener(TRANSLATION_ORIGINAL_OPEN_EVENT, event => setComparisonMode(!!event.detail));
  $('#readerImport').onclick = () => $('#fileInput').click();
  translationCardUI = createTranslationCard({
    getRecords: () => state.sessionEntries.filter(row => row.block === 'translate' && (!row.docId || row.docId === state.doc?.docId)),
    beforeSelect: hideTranslationCard, render: renderMarkdown, onCopy: copyText,
    getTargetLanguage: selectedTranslateTarget,
    getDocumentKey: () => state.doc?.docId || '',
    onTranslate: translateCardDraft,
    onTargetLanguageChange: value => { $('#translateTargetLang').value = value; $('#translateTargetLang').dispatchEvent(new Event('change', { bubbles: true })); },
    onCapture: () => state.startRegion?.('translate', { inCard: true }),
    onSave: async record => {
      const root = translationRoot(record); if (!root) return;
      const entry = { root }; openAnswerNoteEditor(entry); await confirmAnswerNote(entry);
    },
    onDelete: record => { const root = translationRoot(record); if (root) deleteTranslationEntry(root); },
    onStop: record => translationRoot(record)?.__translationController?.abort('user'),
    onRetry: record => restoreRetryCallback(record, { root: translationRoot(record) })?.(),
    onLocate: record => translationAlignment.locate(translationRoot(record)),
  });
  immersiveReading = createImmersiveReading({
    getViewer: () => viewer, isFullscreen: fullscreenActive,
    enterFullscreen: () => toggleFullscreen(true), leaveFullscreen: () => toggleFullscreen(false),
    openTranslations: () => translationCardUI.open(),
    beforeEnter: () => { layoutBeforeBook = { panels: structuredClone(state.panels), side: structuredClone(sideIntent) }; },
    prepareChat: () => { showAiBlock('chat'); applyPanels(); },
    restoreLayout: () => {
      if (layoutBeforeBook) {
        state.panels = layoutBeforeBook.panels; Object.assign(sideIntent, layoutBeforeBook.side); layoutBeforeBook = null;
        savePanels(); saveUi();
      }
      applyPanels(); applyResponsiveLayout();
    },
    onExit: () => { state.stopRegion?.(); hideTranslationCard(); saveProgress(); },
    onError: error => toast(tr('阅读模式切换失败：{0}', error.message || String(error)), 'err'),
  });
}
async function translateCardDraft({ text, targetLang, images = [], passages = [] }) {
  const docId = state.doc?.docId || '', openSeq = state.openSeq, viewSeq = documentViewSeq;
  let cardVersion = translationCardVersion;
  let cardEntryId = $('#translationCard').dataset.entryId || '';
  const current = () => docId === (state.doc?.docId || '') && openSeq === state.openSeq
    && viewSeq === documentViewSeq && cardVersion === translationCardVersion
    && !$('#translationCard').classList.contains('hidden') && $('#translationCard').dataset.cardView !== 'history'
    && ($('#translationCard').dataset.entryId || '') === cardEntryId;
  const remaining = (status, passageIndex = 0, imageIndex = 0, remainingText = '') => ({
    status, remainingText, remainingPassages: passages.slice(passageIndex), remainingImages: images.slice(imageIndex),
  });
  const selectCard = record => {
    if (!current()) return;
    translationCardUI?.select(record);
    cardVersion = translationCardVersion;
    cardEntryId = record?.id || $('#translationCard').dataset.entryId || '';
  };
  const ownCard = ({ version, entryId }) => { cardVersion = version; cardEntryId = entryId || ''; };
  if (text) {
    if (!current()) return remaining('stopped', 0, 0, text);
    const result = await doTranslateText({ text, targetLang, inCard: true, selectCard });
    if (result?.status !== 'complete') return { ...(result || { status: 'failed' }), ...remaining(result?.status || 'failed', 0, 0, result?.remainingText ?? text) };
  }
  for (let index = 0; index < passages.length; index++) {
    if (!current()) return remaining('stopped', index);
    const piece = passages[index];
    const selection = { ...piece, text: piece.text, cleanText: piece.text,
      page: piece.page || null, endPage: piece.endPage || piece.page || null,
      pages: piece.pages || (piece.page ? [piece.page] : []), docId };
    const result = await doTranslate(selection, { targetLang, cardGuard: current, onCardOwner: ownCard });
    if (result === false || result?.status === 'stopped') return remaining('stopped', index);
    if (index < passages.length - 1 && !current()) return remaining('stopped', index + 1);
  }
  for (let index = 0; index < images.length; index++) {
    if (!current()) return remaining('stopped', passages.length, index);
    const result = await doTranslateShot({ ...images[index], targetLang, docId, inCard: true, selectCard });
    if (result?.status !== 'complete') return {
      ...(result || { status: 'failed' }), ...remaining(result?.status || 'failed', passages.length, index),
    };
  }
  return { status: 'complete' };
}
function hideTranslationCard() {
  translationCardVersion += 1;
  translationCardStream?.dispose();
  translationCardStream = null;
  const card = $('#translationCard');
  card?.classList.add('hidden');
  if (card) delete card.dataset.entryId;
}

function showTranslationCard(sel) {
  const card = $('#translationCard');
  const wasOpen = !card.classList.contains('hidden');
  hideTranslationCard();
  const body = $('#translationCardText');
  $('#translationCardQuote').textContent = sel.cleanText || sel.text || '';
  body.innerHTML = '';
  translationCardUI?.resetView();
  card.classList.remove('hidden');
  if (wasOpen) return body;
  const box = sel.box || { left: window.innerWidth / 2, right: window.innerWidth / 2, top: 80, bottom: 80 };
  const w = card.offsetWidth;
  const h = card.offsetHeight;
  const gap = 12;
  const left = box.right + gap + w <= window.innerWidth - 8
    ? box.right + gap
    : box.left - gap - w >= 8 ? box.left - gap - w : box.left;
  const top = box.bottom + gap + h <= window.innerHeight - 8
    ? box.bottom + gap : box.top - gap - h;
  placeCard(card, left, top, false);
  return body;
}

let citeActionTimer = 0;
function scheduleCiteAction(cite, detail = 1) {
  cancelCiteAction();
  if (detail >= 2) return;            // 已经是双击的一部分：不抢这一次
  citeActionTimer = setTimeout(() => {
    citeActionTimer = 0;
    handleCite(cite);
  }, 300);
}
function cancelCiteAction() {
  if (!citeActionTimer) return;
  clearTimeout(citeActionTimer);
  citeActionTimer = 0;
}

/**
 * 忘掉当前选区：气泡、页面上的方块、state.selection 三样必须一起清，
 * 只清一部分就会出现「屏幕上没选区，按 T 却翻出旧文字」。
 */
function clearSelectionState() {
  hideBubble();
  state.selection = null;
  state._pendingMerge = null;
  viewer?.paintSelection(null);
}

/* 这两块就是 state.panels 里的 translate / chat：
   显示与否看 visible，顺序看 order，高度看 size。
   分块区仍然是「可选」的：默认一块都不显示，用到哪块自动出现；
   每块都能 ✕ 移除、用底部按钮加回来；块与块之间可以拖动调高度、拖块头上下交换位置。
   注意：**切换显示/位置时绝不重建节点**（只改 DOM 顺序与 hidden 类），否则消息与滚动位置会丢。 */

const blockTitle = (id) => panelTitle(id);
const visibleBlocks = () => visiblePanelsOfDock('right');

/** 确保某个块是打开的（比如有截图进来时自动打开「问答」） */
function showAiBlock(id) {
  if (!state.panels[id].visible) setPanelVisible(id, true);
}

function initAiArea() {
  state._aiVisibleSig = rightPanelsSig();
  renderAiArea();
  // 窗口一变矮，原来拖好的块高度就可能装不下 —— 重新夹一次，别让底部被裁掉
  window.addEventListener('resize', debounce(() => fitBlockSizes(), 150));
}

const TEXT_EDGE_HIT = 5;         // Narrow hit area outside the text column.
const TEXT_EDGE_GAP = 12;        // Keep the resize rail clear of text and bubbles.
const TEXT_EDGE_BAR_H = 110;     // 悬停提示条的高度（只要一小段，不要整栏）

function initTextEdgeHandle() {
  const side = $('#rightSide');
  const area = $('#aiArea');
  if (!side || !area) return;
  const bar = el('div', { class: 'text-edge-hint', 'aria-hidden': 'true' });
  side.append(bar);

  let drag = null;     // 拖动中的快照：{ edge, width, startX, moved }
  let raf = 0;
  let lastX = 0;
  let lastY = 0;

  /** 这一刻文字列的几何；没有消息 / 侧栏没显示 → null */
  const geo = () => {
    if (document.body.classList.contains('agent-landing')) return null;
    const sr = side.getBoundingClientRect();
    if (sr.width < 20) return null;
    const body = area.querySelector('.ai-block:not(.hidden) > .ai-body');
    // Questions are right-aligned bubbles; the adjustable column is the answer.
    const msg = body?.querySelector(':scope > .msg.assistant');
    if (!body || !msg) return null;
    const br = body.getBoundingClientRect();
    const mr = msg.getBoundingClientRect();
    if (mr.width < 20 || br.height < 40) return null;
    const cs = getComputedStyle(body);
    const padL = parseFloat(cs.paddingLeft) || 0;
    const padR = parseFloat(cs.paddingRight) || 0;
    // 可拖到的最宽 = .ai-body 的内容宽度（拖满就两侧留白为 0）
    const contentW = Math.max(1, body.clientWidth - padL - padR);
    const scale = br.width / body.offsetWidth || 1;
    return {
      sr, br, contentW, scale,
      left: mr.left, right: mr.right,
      center: (mr.left + mr.right) / 2,
    };
  };

  const railX = (m, edge, width = (m.right - m.left) / m.scale) => {
    const direction = edge === 'left' ? -1 : 1;
    return clamp(m.center + direction * (width / 2 + TEXT_EDGE_GAP) * m.scale,
      m.sr.left + 6 * m.scale, m.sr.right - 6 * m.scale);
  };

  /** 光标贴在哪条边沿上（不在 .ai-body 的纵向范围内就不算） */
  const edgeAt = (m, x, y) => {
    if (y < m.br.top || y > m.br.bottom) return null;
    if (x >= m.left && x <= m.right) return null;
    const dl = Math.abs(x - railX(m, 'left'));
    const dr = Math.abs(x - railX(m, 'right'));
    if (Math.min(dl, dr) > TEXT_EDGE_HIT * m.scale) return null;
    return dl <= dr ? 'left' : 'right';
  };

  /** 把那一小段渐变提示条放到某条边沿的某个高度上（相对 #rightSide 定位） */
  const placeBar = (edgeX, clientY, { on = true, dragging = false } = {}) => {
    const sr = side.getBoundingClientRect();
    const scaleX = sr.width / side.offsetWidth || 1;
    const scaleY = sr.height / side.offsetHeight || 1;
    const x = (edgeX - sr.left) / scaleX - side.clientLeft + side.scrollLeft;
    const top = clamp((clientY - sr.top) / scaleY - side.clientTop + side.scrollTop - TEXT_EDGE_BAR_H / 2,
      4, Math.max(4, side.clientHeight - TEXT_EDGE_BAR_H - 4));
    bar.style.left = `${Math.round(x)}px`;
    bar.style.top = `${Math.round(top)}px`;
    bar.classList.toggle('on', !!on);
    bar.classList.toggle('dragging', !!dragging);
  };
  const hideBar = () => {
    bar.classList.remove('on', 'dragging');
    side.classList.remove('text-edge-hot');
  };

  const paint = () => {
    raf = 0;
    const m = geo();
    if (!m) { hideBar(); return; }
    if (drag) {
      // Resize from the grab position so the outside gap never causes a jump.
      const delta = (lastX - drag.startX) / m.scale * (drag.edge === 'right' ? 1 : -1);
      const lo = Math.min(TEXT_COL_MIN, m.contentW);
      const hi = Math.max(lo, Math.min(m.contentW, TEXT_COL_MAX));
      drag.width = Math.round(clamp(drag.startWidth + 2 * delta, lo, hi));
      if (drag.moved) {
        // 拖动途中直接写 CSS 变量（不走 applyUiStyle，避免每帧重算整套样式）；
        // 松手时再落到 uiStyle.maxWidth / localStorage。
        document.documentElement.style.setProperty('--ai-max-width', `${drag.width}px`);
      }
      placeBar(railX(m, drag.edge, drag.width), lastY, { on: true, dragging: true });
      return;
    }
    const edge = edgeAt(m, lastX, lastY);
    if (!edge) { hideBar(); return; }
    side.classList.add('text-edge-hot');
    placeBar(railX(m, edge), lastY);
  };
  const schedule = () => { if (!raf) raf = requestAnimationFrame(paint); };

  const moveDuringDrag = (e) => {
    if (!drag) return;
    if (Math.abs(e.clientX - drag.startX) > 2) drag.moved = true;
    lastX = e.clientX;
    lastY = e.clientY;
    schedule();
  };

  const endDrag = () => {
    if (!drag) return;
    // 收尾时先按当前位置算最后一次：不能让"最后一帧还没跑"导致宽度停在上一帧
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    paint();
    const changed = drag.moved && Number.isFinite(drag.width);
    const width = drag.width;
    drag = null;
    window.removeEventListener('pointermove', moveDuringDrag);
    window.removeEventListener('pointerup', endDrag);
    window.removeEventListener('pointercancel', endDrag);
    window.removeEventListener('blur', endDrag);
    endTextEdgeEffects?.(); endTextEdgeEffects = null;
    document.body.classList.remove('text-edge-dragging');
    side.classList.remove('text-edge-dragging');
    if (changed) {
      // 走同一条样式出口：uiStyle → --ai-max-width，顺手持久化（刷新 / 重开论文还在）
      uiStyle = { ...uiStyle, maxWidth: width };
      applyUiStyle();
      saveUi();
    }
    hideBar();
  };

  let endTextEdgeEffects = null;
  const startIfNear = (e) => {
    if (drag || e.button !== 0 || e.pointerType === 'touch') return;
    const m = geo();
    if (!m) return;
    const edge = edgeAt(m, e.clientX, e.clientY);
    if (!edge) return;
    // 贴边按下 = 拉边沿：别让它变成选字，也别触发消息里的按钮
    e.preventDefault();
    e.stopPropagation();
    lastX = e.clientX;
    lastY = e.clientY;
    const startWidth = (m.right - m.left) / m.scale;
    drag = { edge, width: Math.round(startWidth), startWidth, startX: e.clientX, moved: false };
    endTextEdgeEffects?.(); endTextEdgeEffects = beginDragEffects();
    document.body.classList.add('text-edge-dragging');
    side.classList.add('text-edge-dragging');
    window.addEventListener('pointermove', moveDuringDrag);
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
    window.addEventListener('blur', endDrag);
    paint();
  };

  // ⚠️ pointerdown 用捕获阶段：要比文本选择 / 消息里的按钮更早拿到按下事件，
  // 只在真的贴边时才拦（e.preventDefault + stopPropagation），其余点击照旧。
  side.addEventListener('pointerdown', startIfNear, true);
  side.addEventListener('pointermove', (e) => {
    if (drag) return;
    lastX = e.clientX;
    lastY = e.clientY;
    schedule();
  }, { passive: true });
  side.addEventListener('pointerleave', () => { if (!drag) hideBar(); });
  // 面板滚走 / 切窗口 / 失焦：别把一条渐变条孤零零留在屏幕上
  window.addEventListener('blur', () => { if (!drag) hideBar(); });
}

function clearAllBlocks() {
  for (const meta of Object.values(state.blockMeta)) meta.body.innerHTML = '';
  translationAlignment.refresh();
  chatDomSig = '';
  refreshCounts();
}

/** 换论文时只清译文块：问答块是全局会话共用的，切换论文不重绘它 */
function clearTranslateBlock() {
  const meta = state.blockMeta.translate;
  if (meta) meta.body.innerHTML = '';
  translationAlignment.refresh();
  refreshCounts();
}

function clearChatBlock() {
  const meta = state.blockMeta.chat;
  if (meta) meta.body.innerHTML = '';
  chatDomSig = '';
  refreshCounts();
}

function createReadingWelcome(id) {
  const translating = id === 'translate';
  if (!translating && !chatReadingPaper()) {
    return el('div', { class: 'ai-hint reading-welcome scope-welcome' },
      el('h3', { text: effectiveSessionScopeMode() === 'folder' ? folderDisplayName(sessionFolderPath()) : agentName }),
      el('p', { text: tr("直接提问，或描述你想找的论文。") }));
  }
  const actions = translating
    ? [el('button', { type: 'button', class: 'welcome-action', text: tr("截图翻译"), onclick: () => {
      state.startRegion?.('translate');
    } })]
    : [
      [tr("解释当前页"), tr("请解释当前页的核心概念。")],
      [tr("梳理论文思路"), tr("请梳理这篇论文的问题、方法和主要结论。")],
    ].map(([text, prompt]) => el('button', { type: 'button', class: 'welcome-action', text, onclick: () => {
      if (state.busy) return;
      const input = $('#chatInput');
      input.value = input.value.trim() ? `${input.value}\n${prompt}` : prompt;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
    } }));
  return el('div', { class: 'ai-hint reading-welcome' },
    el('h3', { text: translating ? tr("读懂每一段") : tr("从这里读懂论文") }),
    el('p', { text: translating ? tr("选中原文即可翻译，也可以在下方粘贴文字。") : tr("在下方提问，或选中正文中的一段深入讨论。") }),
    el('div', { class: 'welcome-actions' }, ...actions));
}

function ensureBlock(id) {
  if (state.blockEls[id]) return state.blockEls[id];
  const count = el('span', { class: 'ai-count' });
  const hint = createReadingWelcome(id);
  const body = el('div', { class: 'ai-body' }, hint);
  const root = el('section', { class: 'ai-block', dataset: { block: id, panel: id } }, body);

  // R7：滚动时刷新底部渐隐（滚到底就摘掉标记）
  body.addEventListener('scroll', updateScrollFades, { passive: true });

  state.blockEls[id] = root;
  state.blockMeta[id] = { body, count };
  // 排布方向（译文块是 column-reverse）要等节点进文档、拿到计算样式之后才知道
  requestAnimationFrame(markReversedBodies);
  return root;
}

function clearDropMarks() {
  for (const node of Object.values(state.blockEls)) node.classList.remove('drop-before', 'drop-after');
}

function visibleSplitPair(belowId) {
  const vis = visibleBlocks();
  const i = vis.indexOf(belowId);
  if (i <= 0) return null;
  const above = vis[i - 1];
  const a = state.blockEls[above];
  const b = state.blockEls[belowId];
  if (!a?.isConnected || !b?.isConnected) return null;
  if (a.classList.contains('hidden') || b.classList.contains('hidden')) return null;
  return { above, below: belowId };
}

/** 两块之间的高度分隔条：拖动时同时改上下两块的高度（只作用于当前可见的那一对） */
function ensureSplit(belowId) {
  if (state.splitEls[belowId]) return state.splitEls[belowId];
  let startAbove = null;      // 按下那一刻上面那一块是谁（拖动途中它变了就说明基准失效）
  let startY = 0;
  let aboveH = 0;
  let belowH = 0;

  let endEffects = null;
  let frame = 0;
  let lastY = 0;
  // fitBlockSizes() 会读写布局：一帧最多算一次
  const move = (e) => {
    lastY = e.clientY;
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; apply(); });
  };
  const apply = () => {
    if (startAbove === null) return;
    const pair = visibleSplitPair(belowId);
    // 可见集合在拖动途中变过（两块里有一块被藏/被换）：两个基准高度都对不上了，整次拖动作废
    if (!pair || pair.above !== startAbove) return;
    const min = 60;
    const dy = lastY - startY;
    let a = aboveH + dy;
    let b = belowH - dy;
    if (a < min) { b -= min - a; a = min; }
    if (b < min) { a -= min - b; b = min; }
    if (a < min || b < min) return;
    state.panels[pair.above].size = Math.round(a);
    state.panels[pair.below].size = Math.round(b);
    fitBlockSizes();
  };
  const up = () => {
    if (frame) { cancelAnimationFrame(frame); frame = 0; apply(); }
    endEffects?.(); endEffects = null;
    node.classList.remove('dragging');
    document.body.classList.remove('row-dragging');
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    window.removeEventListener('blur', up);
    startAbove = null;
    savePanels();
  };
  const node = el('div', { class: 'ai-split', title: tr("拖动调整上下两块的高度"), tabIndex: 0, role: 'separator', 'aria-orientation': 'horizontal' });
  node.addEventListener('keydown', (e) => {
    if (!['ArrowUp', 'ArrowDown'].includes(e.key)) return;
    const pair = visibleSplitPair(belowId);
    if (!pair) return;
    e.preventDefault();
    const delta = e.key === 'ArrowDown' ? 24 : -24;
    const ah = state.panels[pair.above].size || state.blockEls[pair.above]?.getBoundingClientRect().height || 120;
    const bh = state.panels[pair.below].size || state.blockEls[pair.below]?.getBoundingClientRect().height || 120;
    if (ah + delta < 60 || bh - delta < 60) return;
    state.panels[pair.above].size = Math.round(ah + delta);
    state.panels[pair.below].size = Math.round(bh - delta);
    fitBlockSizes(); savePanels();
  });
  node.addEventListener('pointerdown', (e) => {
    const pair = visibleSplitPair(belowId);
    if (!pair) return;
    e.preventDefault();
    startAbove = pair.above;
    startY = e.clientY;
    aboveH = state.blockEls[pair.above].getBoundingClientRect().height;
    belowH = state.blockEls[pair.below].getBoundingClientRect().height;
    lastY = e.clientY;
    endEffects?.(); endEffects = beginDragEffects();
    node.classList.add('dragging');
    document.body.classList.add('row-dragging');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    window.addEventListener('blur', up);
  });
  state.splitEls[belowId] = node;
  return node;
}

/** 拖块头换位：把 from 插到 to 的前 / 后，然后按右栏的新顺序重排 order（同一套注册表） */
function moveBlock(from, to, after) {
  const slots = panelsOfDock('right');                 // 右栏所有块（含隐藏的）占的 order 槽位
  const orderValues = slots.map((id) => state.panels[id].order);   // 先把槽位号抄下来再改
  const list = slots.filter((x) => state.panels[x].visible);
  const rest = list.filter((x) => x !== from);
  let idx = rest.indexOf(to);
  if (idx < 0) return;
  if (after) idx += 1;
  rest.splice(idx, 0, from);
  slots.forEach((slotId, i) => {
    const nextId = rest[i];
    if (nextId) state.panels[nextId].order = orderValues[i];
  });
  savePanels();
  applyPanels();
}

/** 显示 / 隐藏一个右栏块（等价于 setPanelVisible，名字留着给 2.1 的调用点用） */
function setBlockVisible(id, on) {
  setPanelVisible(id, on);
}

function fitBlockSizes() {
  // 每一栏各自有一个结果块；高度由 .ai / .ai-block 的 flex 链接管，
  // 不再把旧存档 size 写回 DOM。
  for (const n of [1, 2]) {
    const id = rightPanelInCol(n);
    const node = id ? state.blockEls[id] : null;
    if (!node) continue;
    node.classList.remove('sized');
    node.style.height = '';
  }
  // R7：块高变了 → 是否还能滚动也会变，下一帧刷新底部渐隐
  requestAnimationFrame(updateScrollFades);
}

function refreshCounts() {
  for (const [id, meta] of Object.entries(state.blockMeta)) {
    const n = meta.body.querySelectorAll('.msg').length;
    meta.count.textContent = n ? `(${n})` : '';
    let hint = meta.body.querySelector('.ai-hint');
    if (!hint && !n) { hint = createReadingWelcome(id); meta.body.append(hint); }
    hint?.classList.toggle('hidden', n > 0);
  }
  updateScrollFades();
}

function updateScrollFades() {
  for (const node of Object.values(state.blockEls)) {
    if (!node) continue;
    const body = node.querySelector('.ai-body');
    if (!body) continue;
    const more = body.scrollHeight - body.clientHeight - body.scrollTop > 2;
    node.classList.toggle('has-scroll', more);
  }
}

/** 同一栏里真有几块在显示？超过一块就按 order 只留最靠前的那块（一栏只开一个） */
function enforceOnePerColumn() {
  for (const n of [1, 2]) {
    const list = PANEL_IDS_RIGHT
      .filter((id) => colOf(id) === n && state.panels[id].visible && state.panels[id].dock === 'right')
      .sort((a, b) => (state.panels[a].order - state.panels[b].order) || (PANEL_IDS.indexOf(a) - PANEL_IDS.indexOf(b)));
    for (const id of list.slice(1)) {
      state.panels[id].visible = false;
      flushPanelVisibility(id, false);
      rememberBodyScroll(id);          // 它马上要被停进脱离文档的停放区
    }
  }
}

/**
 * 把「模型里说不可见」落到节点上：挂 hidden 类 + data-dock。
 * 不能整个 applyPanels 递归一遍（enforceOnePerColumn 就在 applyPanels 里面），所以这里只做这两件事。
 */
function flushPanelVisibility(id, visible) {
  const node = panelEl(id);
  if (!node) return;
  node.classList.toggle('hidden', !visible);
  node.dataset.dock = state.panels[id].dock;
}

function rightPanelInCol(n) {
  const list = PANEL_IDS_RIGHT
    .filter((id) => colOf(id) === n && state.panels[id].visible && state.panels[id].dock === 'right')
    .sort((a, b) => (state.panels[a].order - state.panels[b].order) || (PANEL_IDS.indexOf(a) - PANEL_IDS.indexOf(b)));
  return list[0] || '';
}

function composerMode() { return rightPanelInCol(1) === 'translate' ? 'translate' : 'chat'; }

function sameComposerOwner(a, b) { return !!a && !!b && a.docId === b.docId && a.mode === b.mode; }
function currentComposerOwner(mode = composerMode()) {
  if (mode === 'chat') {
    const scope = sessionScopeKey(), sid = activeSidFor(state.doc?.docId);
    const moved = movedSessionDraftOwner(scope, sid);
    if (moved) return moved;
    if (isAgentGlobalSessionKey(scope)) return { docId: `agent:${scope}:${sid || 'new'}`, mode };
    const historyOwner = historySessionOwners.get(activeSessionSlot());
    if (historyOwner) return { docId: historyOwner.paperId, mode };
  }
  return { docId: (mode === 'chat' && agentPinnedOwner ? agentPinnedOwner.paperId : state.doc?.docId) || '', mode };
}
const movedDraftOwners = new Map();
const activeSessionFallback = new Map();
function movedSessionDraftOwner(scope, sid) {
  const key = chatOwnerKey(scopeDocIdOf(scope), sid);
  if (movedDraftOwners.has(key)) return { docId: movedDraftOwners.get(key), mode: 'chat' };
  try {
    const owners = JSON.parse(localStorage.getItem('reader.session.draftOwners.v1') || '{}');
    const docId = owners[key];
    return typeof docId === 'string' && docId.startsWith('session:') ? { docId, mode: 'chat' } : null;
  } catch { return null; }
}
function registerMovedSessionDraft(scope, sid, owner) {
  if (owner?.mode !== 'chat' || typeof owner.docId !== 'string' || !owner.docId.startsWith('session:')) return;
  const key = chatOwnerKey(scopeDocIdOf(scope), sid);
  movedDraftOwners.set(key, owner.docId);
  let owners;
  try { owners = JSON.parse(localStorage.getItem('reader.session.draftOwners.v1') || '{}'); } catch { owners = {}; }
  if (!owners || typeof owners !== 'object' || Array.isArray(owners)) owners = {};
  owners[key] = owner.docId;
  try { localStorage.setItem('reader.session.draftOwners.v1', JSON.stringify(owners)); } catch { /* The session payload also persists the draft owner. */ }
}
function composerDraftState(owner) {
  const key = JSON.stringify([owner.docId || '', owner.mode]);
  if (!composerDraftStates.has(key)) composerDraftStates.set(key, {
    owner: { ...owner }, revision: 0, loaded: false, dirty: false, loading: null, saving: null, timer: null, error: '',
  });
  return composerDraftStates.get(key);
}
function sameComposerDraft(a, b) {
  return a.text === b.text && a.attachments.length === b.attachments.length
    && a.attachments.every((item, i) => {
      const other = b.attachments[i];
      const keys = new Set([...Object.keys(item), ...Object.keys(other)]);
      return [...keys].every((key) => item[key] === other[key]);
    });
}
function renderDraftStorage() {
  const row = $('#draftStorage');
  if (!row || !composerOwner) return;
  const info = composerDraftState(composerOwner);
  const status = info.error ? 'error' : info.loading ? 'loading' : info.dirty || info.saving ? 'saving' : 'saved';
  row.dataset.status = status;
  // Autosave stays silent during typing and hydration. Only failures need action.
  row.classList.toggle('hidden', status !== 'error');
  $('#draftStorageText').textContent = info.error === 'load' ? tr("上次草稿未能读取，当前输入已保留")
    : info.error ? tr("草稿尚未保存，关闭前请重试") : '';
  const retry = $('#draftStorageRetry');
  retry.classList.toggle('hidden', !info.error);
  retry.onclick = () => {
    info.error = '';
    const work = info.loaded ? persistComposerDraft(info) : loadComposerDraft(info.owner);
    work.catch(() => {});
    renderDraftStorage();
  };
}
function queueComposerDraftSave(info) {
  if (info.timer) clearTimeout(info.timer);
  if (!info.loaded || info.error) return;
  info.timer = setTimeout(() => { info.timer = null; persistComposerDraft(info).catch(() => {}); }, 180);
}
function writeComposerDraft(owner, draft, { edited = false } = {}) {
  const previous = composerDrafts.read(owner);
  const next = composerDrafts.write(owner, draft);
  if (!edited && sameComposerDraft(previous, next)) return next;
  const info = composerDraftState(owner);
  info.revision += 1;
  info.dirty = true;
  if (info.loaded) queueComposerDraftSave(info);
  else if (!info.loading && !info.error) loadComposerDraft(owner).catch(() => {});
  renderDraftStorage();
  return next;
}
async function loadComposerDraft(owner) {
  const info = composerDraftState(owner);
  if (info.loaded) return;
  if (info.loading) return info.loading;
  const revision = info.revision;
  info.loading = (async () => {
    try {
      const saved = await draftPersistence.load(owner);
      // 显式输入/删除优先于迟到的存档；初次显示空框本身不算编辑。
      if (!info.dirty && info.revision === revision) {
        if (sameComposerOwner(owner, composerOwner)) saveComposerDraft();
        if (!info.dirty && info.revision === revision) {
          composerDrafts.write(owner, saved);
          if (sameComposerOwner(owner, composerOwner)) {
            $('#chatInput').value = saved.text;
            state.attachments = saved.attachments;
            composerRevision += 1;
            resizeComposer();
            renderAttachments();
          }
        }
      }
      info.loaded = true;
      info.error = '';
    } catch (error) {
      info.error = 'load';
      throw error;
    } finally {
      info.loading = null;
      if (info.loaded && info.dirty) queueComposerDraftSave(info);
      renderDraftStorage();
    }
  })();
  renderDraftStorage();
  return info.loading;
}
async function persistComposerDraft(info) {
  if (info.timer) { clearTimeout(info.timer); info.timer = null; }
  if (!info.loaded) await loadComposerDraft(info.owner);
  if (info.saving) return info.saving;
  if (!info.dirty) return;
  const revision = info.revision;
  const snapshot = composerDrafts.read(info.owner);
  info.saving = (async () => {
    try {
      await draftPersistence.save(info.owner, snapshot);
      if (revision === info.revision) info.dirty = false;
      info.error = '';
    } catch (error) {
      info.error = 'save';
      throw error;
    } finally {
      info.saving = null;
      if (info.dirty && !info.error) queueComposerDraftSave(info);
      renderDraftStorage();
    }
  })();
  renderDraftStorage();
  return info.saving;
}
async function flushComposerDrafts() {
  saveComposerDraft();
  while ([...composerDraftStates.values()].some((info) => info.dirty || info.saving)) {
    await Promise.all([...composerDraftStates.values()].filter((info) => info.dirty || info.saving)
      .map((info) => persistComposerDraft(info)));
  }
  await draftPersistence.flush();
}
function hasUnsavedComposerDrafts() {
  return [...composerDraftStates.values()].some((info) => info.dirty || info.saving);
}
function saveComposerDraft({ edited = false } = {}) {
  if (!composerOwner) return;
  writeComposerDraft(composerOwner, { text: $('#chatInput')?.value || '', attachments: state.attachments }, { edited });
}
function resizeComposer() {
  const input = $('#chatInput');
  if (!input) return;
  input.style.height = 'auto';
  input.style.height = `${Math.min(130, input.scrollHeight)}px`;
  // 程序写入草稿（恢复 / 切换会话 / 发送后清空）都会走这里：折叠状态跟着内容重算
  composerCollapse?.sync();
}
function activateComposerDraft(mode) {
  const owner = currentComposerOwner(mode);
  if (sameComposerOwner(owner, composerOwner)) return;
  saveComposerDraft();
  composerOwner = owner;
  composerRevision += 1;
  const draft = composerDrafts.read(owner);
  state.attachments = draft.attachments;
  const input = $('#chatInput');
  if (input) input.value = draft.text;
  resizeComposer();
  renderAttachments();
  loadComposerDraft(owner).catch(() => {});
  renderDraftStorage();
}
function changeDraftAttachments(owner, change) {
  if (sameComposerOwner(owner, composerOwner)) saveComposerDraft();
  const draft = composerDrafts.read(owner);
  draft.attachments = change(draft.attachments);
  writeComposerDraft(owner, draft);
  if (sameComposerOwner(owner, composerOwner)) {
    state.attachments = draft.attachments;
    renderAttachments();
  }
}

const pendingImageImports = new WeakMap();
const imageByteLimit = 8 * 1024 * 1024;
function imageDataBytes(url) {
  const start = url.indexOf(',') + 1;
  return (url.length - start) / 4 * 3 - (url.endsWith('==') ? 2 : url.endsWith('=') ? 1 : 0);
}

async function readComposerImage(file) {
  // Use the file signature. Clipboard and file picker MIME labels can be missing or wrong.
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const magic = String.fromCharCode(...header);
  let type;
  if (magic.startsWith('\x89PNG\r\n\x1a\n')) type = 'image/png';
  else if (magic.startsWith('\xff\xd8\xff')) type = 'image/jpeg';
  else if (magic.startsWith('RIFF') && magic.slice(8, 12) === 'WEBP') type = 'image/webp';
  else throw new Error(tr('只支持 PNG / JPEG / WebP 截图'));
  let bitmap;
  try { bitmap = await createImageBitmap(file); }
  catch { throw new Error(tr('读取图片失败')); }
  const { width, height } = bitmap;
  bitmap.close();
  if (Math.max(width, height) > 8192 || width * height > 16000000) {
    throw new Error(tr('图片尺寸超过限制（最长边 8192 像素，最多 1600 万像素）'));
  }
  return { id: uid(), kind: 'image', page: null, pages: 1, w: width, h: height,
    dataUrl: await blobToDataUrl(file.slice(0, file.size, type)), label: file.name || tr('截图') };
}

function importComposerImages(files, owner, key) {
  const current = () => owner && owner === composerOwner && key === currentChatKey() && !conversationMoveBusy;
  if (!files.length || !current() || (state.busy && composerMode() !== 'translate')) return;
  const checkBudget = (items) => {
    const images = items.filter(item => item.kind === 'image');
    const bytes = images.reduce((sum, item) => sum + imageDataBytes(item.dataUrl || ''), 0);
    if (images.length + files.length > 4 || bytes + files.reduce((sum, file) => sum + file.size, 0) > imageByteLimit) {
      throw new Error(tr('每次最多发送 4 张图片，合计不超过 8 MB'));
    }
  };
  const task = (pendingImageImports.get(owner) || Promise.resolve()).then(async () => {
    if (!current()) return false;
    checkBudget(state.attachments);
    const entries = await Promise.all(files.map(readComposerImage));
    if (!current()) return false;
    checkBudget(state.attachments);
    changeDraftAttachments(owner, items => [...items, ...entries]);
    return true;
  }).catch(error => { if (current()) toast(error.message, 'err'); return false; });
  pendingImageImports.set(owner, task);
  void task.finally(() => { if (pendingImageImports.get(owner) === task) pendingImageImports.delete(owner); });
}

/** 划词、文本、截图翻译共用这一份目标语言；旧记录默认中文。 */
function selectedTranslateTarget() {
  const v = $('#translateTargetLang')?.value;
  return translationTarget(v, '中文');
}
/** 显式传了就用显式的（重试/恢复要用当时的目标语言），否则跟随当前「译成」选择。 */
function resolveTranslateTarget(pref) {
  return translationTarget(pref, selectedTranslateTarget());
}
function syncComposerMode(id = rightPanelInCol(1)) {
  const translating = id === 'translate';
  activateComposerDraft(translating ? 'translate' : 'chat');
  const input = $('#chatInput');
  const clip = $('#clipBtn');
  const sendBtn = $('#sendBtn');
  if (input) {
    input.placeholder = translating ? tr("粘贴原文…") : agentWorkspaceView === 'full' ? tr('描述想找的论文，或直接聊聊…') : tr("问点什么…");
    input.setAttribute('aria-label', translating ? tr("翻译原文") : tr("问题"));
    if (translating) input.maxLength = 20000;
    else input.removeAttribute('maxlength');
  }
  if (clip) {
    // 问答 / 译文都用同一个截图入口：截图先放进下方输入框，和问答一致（用户 m05190）。
    clip.title = translating ? tr("截图翻译：框选后放进输入框，再按 Enter 翻译") : tr("截图 / 长截图，加进对话");
    clip.classList.remove('hidden');
  }
  if (sendBtn) sendBtn.title = translating ? tr("翻译（Enter）· Shift+Enter 换行") : tr("发送（Enter）· Shift+Enter 换行");
  const target = $('#translateTargetLang');
  if (target && !target.dataset.ready) {
    try {
      const saved = localStorage.getItem('reader.translate.targetLang');
      target.value = translationTarget(saved, languageInfo(locale).target);
      if (!saved) localStorage.setItem('reader.translate.targetLang', target.value);
    } catch { /* 忽略 */ }
    target.addEventListener('change', () => { try { localStorage.setItem('reader.translate.targetLang', target.value); } catch { /* 忽略 */ } });
    target.dataset.ready = '1';
  }
  renderTranslationBatch();
  updateComposerHint();
}

/** 一列的结果区长什么样（只改 DOM，不改导航） */
function renderCol(n) {
  const area = rightAreaEl(n);
  if (!area) return;
  const id = rightPanelInCol(n);
  // 把当前面板写到 <aside>：问答与译文共用常驻 composer，由模式切换提示、目标语言和发送行为。
  const col = rightColEl(n);
  if (col) {
    if (id) col.dataset.activePanel = id;
    else delete col.dataset.activePanel;
  }
  if (n === 1) syncComposerMode(id);
  if (!id) {
    if (n === 1) {
      // 空态：译文 / 问答一块都没开。文案改成右键也能开第 2 栏（入口在图标坞上）
      const empty = area.querySelector(':scope > .ai-empty');
      if (empty && area.children.length === 1) return;
      area.replaceChildren(el('div', { class: 'ai-empty' },
        el('div', { text: tr("结果会出现在这里") }),
        el('div', { text: tr("选中正文，开始翻译或提问。") }),
      ));
    } else {
      area.replaceChildren(el('div', { class: 'ai-empty' },
        el('div', { text: tr("这一栏还空着") }),
        el('div', { text: tr("选择一个工具，开始阅读。") }),
      ));
    }
    return;
  }
  // 会话选择卡片模式：chat 栏优先挂「继续上次 / 新建」卡片（sessions.js 动态创建，不写死进 index.html）
  if (id === 'chat') {
    const card = sessionsEntryCardEl();
    if (card && card.dataset.show === '1') {
      if (area.children.length === 1 && area.firstElementChild === card) return;
      rememberBodyScroll('chat');
      area.replaceChildren(card);
      applyBodyScroll('chat');
      return;
    }
  }
  const block = ensureBlock(id);
  if (area.children.length === 1 && area.firstElementChild === block) return;
  rememberBodyScroll(id);          // 换块 / 变空态之前先记位置（节点会短暂离开文档）
  area.replaceChildren(block);
  applyBodyScroll(id);             // 同一帧补回（见 parkRightPanel 的注释）
}

/**
 * 右栏结果区重排（applyPanels 的第 ③ 步走这一条）：先按「谁该在结果区」把两块面板
 * 各自停到该在的容器里，再渲染第 1 栏。右栏恒为一栏，不再有第 2 栏。
 */
function renderCols() {
  for (const id of PANEL_IDS_RIGHT) parkRightPanel(id, dockedAreaFor(id));
  renderCol(1);
  fitBlockSizes();
  refreshCounts();
  renderAiBar();
  // 会话条跟着「问答块开没开」走（译文页不该挂着会话信息）
  renderSessionBar();
}

function renderAiArea() {
  renderCols();
}

function renderAiBar() {
  const host = aiBarEl(1);
  if (!host) return;
  // 顺序 = 右栏面板的 order
  const ids = PANEL_IDS_RIGHT
    .slice()
    .sort((a, b) => (state.panels[a].order - state.panels[b].order) || (PANEL_IDS.indexOf(a) - PANEL_IDS.indexOf(b)));
  const here = rightPanelInCol(1);
  host.replaceChildren(...ids.map((id) => {
    const meta = AI_BLOCKS.find((b) => b.id === id) || {};
    const on = here === id;
    const label = blockTitle(id);
    const btn = el('button', {
      type: 'button',
      class: `aibar-btn${on ? ' on' : ''}`,
      role: 'tab',
      'aria-selected': on ? 'true' : 'false',
      'aria-pressed': on ? 'true' : 'false',
      dataset: { block: id, col: '1' },
      text: label,
      title: on ? tr("「{0}」（当前）", label) : tr("打开「{0}」 —— {1}", label, meta.hint || ''),
    });
    bindPanelToggleGestures(btn, id, {
      onClick: () => { if (!on) setPanelVisible(id, true); },
    });
    return btn;
  }));
}


/**
 * 一条消息（Copilot 风格扁平结构）：
 *   角色行（小圆标 + 类型 + 页码 + 回跳） / 引用原文（细竖线，不做盒子） / 截图 / 正文 / 底部小动作
 * 没有边框卡片，也没有任何折叠。
 */
let entryIdSeq = 0;
/** 每条会话记录的稳定 id：跨窗口合并靠它识别同一条消息（旧数据没有 id 时现场补）。 */
function newEntryId() {
  entryIdSeq += 1;
  try { if (crypto?.randomUUID) return crypto.randomUUID(); } catch { /* 回退 */ }
  return `${windowId}-${Date.now().toString(36)}-${entryIdSeq.toString(36)}`;
}
// Keep local deletions by document until the server has merged them, including late stream saves.
const translationDeletions = new Map();
function deleteTranslationEntry(root) {
  const record = root.__sessionRecord;
  const docId = record?.docId || state.doc?.docId;
  if (!record?.id || record.block !== 'translate' || docId !== state.doc?.docId || root.__deleted) return;
  const deleted = translationDeletions.get(docId) || new Set();
  deleted.add(record.id);
  translationDeletions.set(docId, deleted);
  root.__deleted = true;
  const batch = translationBatches.get(docId);
  const item = batch?.items.find(item => item.entry?.root.__sessionRecord?.id === record.id);
  if (item) item.deleted = true;
  root.__translationController?.abort('entry-deleted');
  if ($('#translationCard')?.dataset.entryId === record.id) hideTranslationCard();
  state.sessionEntries = state.sessionEntries.filter(row => row.id !== record.id);
  state._fileEntries = state._fileEntries.filter(row => row.id !== record.id);
  dropDocView(docId);
  const nextButton = root.nextElementSibling?.querySelector('.translation-delete')
    || root.previousElementSibling?.querySelector('.translation-delete');
  const hadFocus = root.contains(document.activeElement);
  root.remove();
  translationAlignment.refresh();
  if (hadFocus) (nextButton || $('#chatInput'))?.focus({ preventScroll: true });
  refreshCounts();
  renderTranslationBatch();
  scheduleSessionSave();
  persistSession.flush();
}

function addEntry({ id = '', block = 'chat', tag, page, quote, imageSrc, thumbs, kind = 'assistant', text, retry, restore = false, reveal = true, docId = '', docTitle = '' }) {
  if (!restore && reveal && block === 'chat' && immersiveReading?.active) immersiveReading.showChat(true);
  // 恢复历史时只把内容装回对应块，不强行打开右栏；用户可从下方开关按需展开。
  if (!restore && reveal && !state.panels[block].visible) setPanelVisible(block, true);
  // A translation card can record a result before its sidebar block has ever been opened.
  if (!state.blockMeta[block] && isRightPanel(block)) {
    ensureBlock(block);
    parkRightPanel(block, panelPark());
  }
  const bodyEl = state.blockMeta[block].body;
  const isUser = kind === 'user';
  /** 译文条目使用轻量标题与原文对照。 */
  const isTranslateEntry = block === 'translate';

  const refText = quote && uiStyle.showQuote ? quote : '';
  /** 点页码标签时优先高亮这条消息里同一页的带片段引用；没有就用这条消息自己的原文引用 */
  const quoteForPage = (btn) => {
    const msg = btn?.closest?.('.msg');
    const qref = msg?.querySelector?.(`.page-ref.quote-ref[data-page="${page}"]`);
    return qref?.dataset.fragment || refText;
  };
  const role = el('div', { class: `role${isTranslateEntry || (!isUser && !page) ? ' hidden' : ''}` },
    tag ? el('span', { class: 'tag', text: tr(tag), 'aria-hidden': 'true' }) : null,
    page && uiStyle.showPage ? el('button', {
      class: 'pg', type: 'button', text: tr("第{0}页", page),
      title: tr("回到第{0}页原文并高亮对应内容", page),
      'aria-label': tr("回到第{0}页原文并高亮对应内容", page),
      onclick: (e) => { e.preventDefault(); e.stopPropagation(); navigateEntrySource(root, root.__sessionRecord?.page || page, quoteForPage(e.currentTarget)); },
    }) : null,
    // 译文块不要动作按钮（「最纯净的界面」）：连 role 行里这个「回原文」图标也去掉，
    // 跳回原文统一由下面那块可点击的原文引用承担。
    !isUser && page && uiStyle.showPage && !isTranslateEntry ? el('button', {
      class: 'tbtn',
      title: tr("回到第{0}页原文", page),
      'aria-label': tr("回到第{0}页原文", page),
      onclick: () => navigateEntrySource(root, root.__sessionRecord?.page || page),
    }, iconEl('jump-back')) : null,
  );
  const refClickable = !!refText && !!page && !isUser;
  const ref = refText
    ? el(refClickable ? 'button' : 'div', {
      class: `ref${refClickable ? ' ref-jump' : ''}`,
      type: refClickable ? 'button' : null,
      title: refClickable ? tr("回到第 {0} 页并高亮原文：{1}", page, refText) : refText,
      'aria-label': refClickable ? tr("回到第 {0} 页并高亮原文", page) : null,
      onclick: refClickable ? (e) => { e.preventDefault(); jumpAndHighlight(page, refText); } : null,
    }, refText)
    : null;
  const shots = (imageSrc ? [imageSrc] : (thumbs || [])).filter(Boolean);
  const shot = shots.length
    ? el('div', { class: 'shots' }, ...shots.map((src, i) => el('div', { class: 'shot-item' },
      el('span', { class: 'shot-index', text: tr("图 {0}", i + 1) }),
      el('img', { class: 'shot-img', src, alt: tr("附件图片 {0}", i + 1) }),
    )))
    : null;
  const textEl = el('div', {
    class: 'text',
    // 还没有任何输出时先显示「思考中…」：用户口径「没输出在思考就显示思考中或者什么」
    html: text !== undefined ? renderAnswerHTML(text) : tr("<span class=\"thinking\">思考中…</span>"),
  });
  const acts = el('div', { class: 'acts hidden' });
  const root = el('div', { class: `msg ${isUser ? 'user' : 'assistant'}`, dataset: { operation: tag || '', page: page || '' } }, role, ref, shot, textEl, acts);
  if (block === 'translate' && tag === 'translation') {
    root.classList.add('msg-translation');
    const targetLang = retry?.targetLang || (retry?.kind === 'translate' ? targetLangFor(String(quote || '')) : '中文');
    const sourceText = retry?.kind === 'translate-text' || retry?.kind === 'translate'
      ? String(retry.text || quote || '') : (!shots.length ? String(quote || '') : '');
    const sourceSegments = snapshotTranslationSegments(retry?.segments);
    // Keep the result first. Source, language and actions share one quiet footer.
    const direction = el('div', { class: 'translation-direction' });
    const caption = el('span', { class: 'translation-language', text: `→ ${tr(targetLang)}` });
    if (sourceText) {
      root.querySelector('.ref')?.remove();
      const original = el('details', { class: 'translation-original' },
        el('summary', { title: tr("原文对照") }, el('span', { text: tr("原文") }), caption),
        el('div', { class: 'translation-source', text: sourceText }),
        sourceSegments.length ? el('div', { class: 'translation-segment-sources' }, ...sourceSegments.map((part, index) => part.page &&
          el('button', { type: 'button', class: 'translation-locate', text: tr("选段 {0} · 第{1}页", index + 1, (part.pages.length ? part.pages : [part.page]).join('、')),
            onclick: () => translationAlignment.locate(root, index),
          }))) : null,
        page && !sourceSegments.length ? el('button', {
          type: 'button', class: 'translation-locate', text: tr("第{0}页", page), title: tr("定位原文"),
          onclick: () => translationAlignment.locate(root),
        }) : null,
      );
      original.open = getTranslationOriginalOpen();
      original.dataset.defaultOpen = String(original.open);
      direction.append(original);
    } else {
      direction.append(caption);
      if (page) direction.append(el('button', { type: 'button', class: 'translation-locate', text: tr("第{0}页", page),
        onclick: () => navigateEntrySource(root, page) }));
    }
    root.append(direction);
    direction.append(acts);
  }
  // 全局序号：分块之后 DOM 顺序 ≠ 时间顺序，取「最新一条」要靠它
  state.msgSeq = (state.msgSeq || 0) + 1;
  root.dataset.seq = String(state.msgSeq);
  if (!isTranslateEntry) bodyEl.append(root);
  const record = { id: id || newEntryId(), block, tag: tag || '', page: page || null, quote: quote || '', kind, text: text || '', screenshot: !!shots.length, sources: [], meta: '',
    // B 线 P3：消息带来源文档（问答会话全局共享，恢复时能看出每条是哪篇论文下问的）
    docId: String(docId || (block === 'chat' ? chatReadingPaper()?.docId : state.doc?.docId) || ''),
    docTitle: String(docTitle || (block === 'chat' ? chatReadingPaper()?.name : state.doc?.name) || ''),
    status: isUser ? 'user' : (text !== undefined ? 'complete' : 'pending'), retry: retry || null };
  root.__sessionRecord = record;
  if (isTranslateEntry) {
    translationAlignment.insert(bodyEl, root);
    let header = root.querySelector('.translation-direction');
    if (!header) { header = el('div', { class: 'translation-direction' }); root.prepend(header); }
    header.append(el('button', { class: 'translation-delete', type: 'button', title: tr("删除这条翻译"),
      'aria-label': tr("删除这条翻译"), onclick: () => deleteTranslationEntry(root) }, iconEl('trash')));
  }
  if (!restore) {
    // 只有真正新增的问答消息才算全局会话变化（回放历史不算，否则停放的 DOM 会被误判过期）
    if (block === 'chat') {
      chatVersion += 1;
      state.sessionEntries.push(record);
      // 聊天 DOM 刚同步追加了一条：记下新指纹，切论文时不会因为「DOM 与磁盘不一致」再重放一次
      chatDomSig = currentChatSig();
      scheduleSessionSave();
    } else {
      state.sessionEntries.push(record);
      scheduleSessionSave();
    }
  }
  // Show a requested translation without disturbing the reader during history replay.
  if (!isTranslateEntry) scrollEntryToTop(bodyEl, root);
  else if (!restore && reveal) requestAnimationFrame(() => {
    if (root.isConnected) root.scrollIntoView({ block: 'nearest' });
  });
  refreshCounts();
  if (isTranslateEntry && !restore && reveal && immersiveReading?.active) translationCardUI?.select(record);
  return { root, body: textEl, acts, role };
}

function paperForSessionSource(record) {
  const exact = record?.docPath && state.papers.find(paper => paper.path === record.docPath && paper.docId === record.docId);
  if (exact) return exact;
  // Moving a PDF preserves its ID. Older saved conversations still contain the
  // original path; only recover it when the surviving identity is unambiguous.
  const candidates = state.papers.filter(paper => paper.docId === record?.docId);
  return candidates.length === 1 ? candidates[0] : null;
}

function navigateEntrySource(root, page, fragment = '') {
  const record = root?.__sessionRecord;
  if (record?.docId && (agentWorkspaceView === 'full' || record.docId !== state.doc?.docId || (record.docPath && record.docPath !== state.doc?.path))) {
    const paper = paperForSessionSource(record);
    if (paper) return openOtherPaperRef(paper.path || paper.docId, page, fragment);
    toast(tr("找不到《{0}》这篇论文（可能已移出 papers 文件夹）", record.docTitle || record.docId), 'err', 4500);
    return;
  }
  jumpAndHighlight(page, fragment);
}

function setChatEntrySource(entry, paper, page) {
  const record = entry?.root?.__sessionRecord;
  if (!record) return;
  record.docId = String(paper.docId || '');
  record.docPath = String(paper.path || paper.name || '');
  record.docTitle = String(paper.path || paper.name || '');
  record.page = page || null;
  entry.root.dataset.page = String(page || '');
  if (!page || !uiStyle.showPage) return;
  entry.role.classList.remove('hidden');
  let button = entry.role.querySelector('.pg');
  if (!button) {
    button = el('button', { class: 'pg', type: 'button' });
    entry.role.append(button);
  }
  button.textContent = `${paper.name} · ${tr("第{0}页", page)}`;
  button.title = `${paper.path || paper.name} · PDF ${page}`;
  button.onclick = event => { event.preventDefault(); event.stopPropagation(); navigateEntrySource(entry.root, record.page); };
}

function finishEntry(entry, fullText, { page, onAsk, onRetry, retryLabel = '', sources, meta, status = 'complete', basis = '', restore = false } = {}) {
  if (entry.root.__deleted) return;
  const rec = entry.root.__sessionRecord;
  if (rec && !restore) {
    rec.text = String(fullText || '').slice(0, 48000);
    rec.page = page || rec.page;
    rec.sources = (sources || []).slice(0, 8);
    rec.meta = meta || '';
    rec.basis = String(basis || rec.basis || '').slice(0, 240);
    rec.status = status;
  }
  translationCardUI?.refresh();
  // R7：内容长出来之后刷新底部渐隐（下一帧量，等布局落定）
  requestAnimationFrame(updateScrollFades);
  // 同一个条目可能被收尾多次（典型：操作「重试」复用同一条），
  // 先把上一次的元信息行与来源列表摘掉，否则会叠出两行、旧的那行还写着「N 页失败」。
  entry.root.querySelectorAll('.entry-meta, .source-details, .src-list').forEach((node) => node.remove());
  // P1.5：回答上方的「本次依据」只读小字（不可点、不参与交互）。
  entry.root.querySelectorAll('.entry-basis').forEach((node) => node.remove());
  const basisText = String(basis || rec?.basis || '').trim();
  entry.acts.replaceChildren();
  entry.acts.classList.remove('hidden');
  const bare = entry.root.dataset.operation === 'translation';
  const translationCopy = bare
    ? el('button', { class: 'act-icon', title: tr("复制译文"), 'aria-label': tr("复制译文"), onclick: () => copyText(fullText) }, iconEl('copy'))
    : null;
  appendAll(entry.acts,
    rec?.tag === 'model-setup' ? el('button', { type: 'button', class: 'model-setup-link', text: tr('设置 API Key'), onclick: openModelKeySettings }) : null,
    bare ? translationCopy : el('button', {
      class: 'act-icon', title: tr("复制这段回答"), 'aria-label': tr("复制这段回答"),
      onclick: () => copyText(fullText),
    }, iconEl('copy')),
    // 回答存笔记：与复制、回原文并排的小图标；已保存态变对勾
    bare ? null : answerNoteButton(entry),
    !bare && entry.body.querySelector('.page-ref') ? el('button', { type: 'button', class: 'agent-answer-sources',
      text: tr('本轮引用'), onclick: () => agentWorkspace?.showAnswerSources(entry.root) }) : null,
    !bare && page ? el('button', {
      class: 'act-icon', title: tr("回到第 {0} 页原文", page), 'aria-label': tr("回到第 {0} 页原文", page),
      onclick: () => navigateEntrySource(entry.root, page),
    }, iconEl('jump-back')) : null,
    bare ? null : (onAsk ? el('button', { text: tr("接着问"), onclick: onAsk }) : null),
    onRetry ? el('button', { class: bare && status === 'complete' ? 'act-icon' : '',
      text: bare && status === 'complete' ? null : retryLabel || (status === 'stopped' ? tr("重新生成") : tr("重试")),
      title: retryLabel || tr("重试"), 'aria-label': retryLabel || tr("重试"), onclick: onRetry },
    bare && status === 'complete' ? iconEl('refresh') : null) : null,
  );
  if (basisText && !/^(?:本次依据：(?:现有材料与对话|仅问题本身)|Sources:\s*(?:available material and conversation|Question only))$/i.test(basisText)) {
    entry.acts.append(el('details', { class: 'entry-basis-details' },
      el('summary', { text: tr('回答依据') }), el('span', { class: 'entry-basis', text: basisText.slice(0, 240) })));
  }
  const extra = [];
  if (sources?.length) extra.push(renderSources(sources));
  // 精简层级：正文写完本身就是「完成」信号，不再单独占一行播报「回答完成」。
  // 只有在「被停止」或有实质元信息（已带全文 N 字 / 联网 N 条）时才渲染这一行，两者都空就整行不渲染。
  const stateParts = [];
  if (status === 'stopped') stateParts.push(bare ? tr("已停止 · 已保留当前译文") : tr("已停止 · 已保留当前回答"));
  if (stateParts.length) extra.push(el('div', { class: `entry-meta${status === 'stopped' ? ' stopped' : ''}`, text: stateParts.join(' · ') }));
  if (extra.length) entry.root.append(...extra);
  renderEntryPaperDiscovery(entry);
  if (!restore) { if (entry.root.__chatJob) scheduleChatJobSave(entry.root.__chatJob); else scheduleSessionSave(); }
  scrollBody(entry.root.closest('.ai-body'));
}

function addFailureRetry(entry, message, onRetry) {
  if (entry.root.__deleted) return;
  const rec = entry.root.__sessionRecord;
  const partial = entry.root.__partialText || '';
  if (rec) { rec.status = 'failed'; rec.text = partial; rec.meta = ''; }
  translationCardUI?.refresh();
  if (rec?.block === 'translate') {
    renderTranslationInterruption(entry, { text: partial, message, onRetry });
    scheduleSessionSave();
    return;
  }
  entry.root.classList.toggle('err', !partial);
  entry.acts.replaceChildren(el('button', { text: tr("重试这次发送"), onclick: onRetry }));
  entry.acts.classList.remove('hidden');
  entry.root.querySelectorAll('.entry-meta').forEach((node) => node.remove());
  entry.root.append(el('div', { class: 'entry-meta failed', text: tr("生成中断：{0}{1} · 可重试本次请求", message, partial ? tr(" · 已保留收到的内容") : '') }));
  if (entry.root.__chatJob) scheduleChatJobSave(entry.root.__chatJob); else scheduleSessionSave();
}

function renderTranslationInterruption(entry, { text = '', message = '', onRetry, waiting = false } = {}) {
  // Stream errors and restored records use the same single notice. Keep the
  // saved original/retry payload intact and show any received translation.
  entry.body.innerHTML = renderAnswerHTML(text);
  entry.root.classList.remove('err');
  entry.root.querySelectorAll('.entry-meta, .stream-error').forEach(node => node.remove());
  const label = waiting ? tr("正在翻译…") : tr("翻译未完成，原文已保留");
  const notice = el('div', { class: `entry-meta translation-notice${waiting ? '' : ' failed'}`, text: label,
    title: message || null, role: 'status' });
  entry.root.insertBefore(notice, entry.root.querySelector('.translation-direction'));
  entry.acts.replaceChildren(...(onRetry ? [el('button', { type: 'button', text: tr("重试"), onclick: onRetry })] : []));
  entry.acts.classList.toggle('hidden', !onRetry);
}

/**
 * 可恢复请求的最小持久化描述。截图不存图片本体（那是单独存的，见 uploadAttachment），
 * 只记附件 id + 尺寸 + 名称 —— 跨重启恢复时按 id 把原图取回来；老会话没有 id 的，
 * 退化成「截图未保存」提示。这样会话 JSON 不会被 base64 图片撑爆。
 */
function serialiseRetryPayload(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const kind = String(raw.kind || 'chat');
  if (kind === 'chat') {
    return {
      kind, docId: String(raw.docId || '').slice(0, 240), docTitle: String(raw.docTitle || '').slice(0, 240), docPath: String(raw.docPath || '').slice(0, 500),
      attachmentDoc: String(raw.attachmentDoc || raw.docId || '').slice(0, 240),
      attachmentSid: String(raw.attachmentSid || '').slice(0, 80),
      composerOwner: raw.composerOwner ? { docId: String(raw.composerOwner.docId || '').slice(0, 300), mode: 'chat' } : null,
      inputValue: String(raw.inputValue || '').slice(0, 6000), question: String(raw.question || '').slice(0, 6000),
      quoteText: String(raw.quoteText || '').slice(0, 6000), firstPage: raw.firstPage || null,
      selectionSource: raw.selectionSource === 'right' ? 'right' : '',
      useFullText: !!raw.useFullText, useWeb: !!raw.useWeb,
      scopeRange: String(raw.scopeRange || Object.values(SCOPE_RANGES).find((r) => r.full === !!raw.useFullText && r.web === !!raw.useWeb)?.key || ''),
      reading: snapshotReadingRequest(raw.reading),
      previousDiscovery: paperSearchContext(raw.previousDiscovery),
      history: snapshotHistory(raw.history || []).slice(-6).map((m) => ({ ...m, content: m.content.slice(0, 6000) })),
      attachments: (Array.isArray(raw.attachments) ? raw.attachments : []).slice(0, 12).map((a) => {
        const kind0 = a?.kind === 'image' || a?.screenshot ? 'image' : 'text';
        // 草稿中的 ID 与图片文件 ID 是两种身份，重试后只消费同一份草稿附件。
        const draftId = String(a?.draftId || (a?.screenshot ? '' : a?.id) || '').slice(0, 80);
        return kind0 === 'image'
          ? {
            kind: 'image', draftId, page: a?.page || null, label: String(a?.label || tr("截图")).slice(0, 120),
            w: Number(a?.w) || 0, h: Number(a?.h) || 0,
            // 图片单独存：只记 id（32 位十六进制）；取不到 id 的旧附件保留 screenshot 标记走旧提示
            id: validAttachmentId(a?.ref) ? a.ref : (a?.screenshot && validAttachmentId(a?.id) ? a.id : ''),
            screenshot: true,
          }
          : { kind: 'text', draftId, page: a?.from === 'right' ? null : a?.page || null,
            from: a?.from === 'right' ? 'right' : '', text: String(a?.text || '').slice(0, 3000) };
      }),
    };
  }
  if (kind === 'translate' || kind === 'explain') {
    return { kind, docId: String(raw.docId || '').slice(0, 240), text: String(raw.text || '').slice(0, 6000), page: raw.page || null,
      ...(kind === 'translate' ? { ...translationGeometry(raw), ...(raw.segments?.length ? { segments: snapshotTranslationSegments(raw.segments) } : {}) } : {}),
      targetLang: translationTarget(raw.targetLang),
      source: raw.source === 'right' ? 'right' : '' };
  }
  if (kind === 'translate-shot') {
    // 截图翻译：不存图片本体（单独存附件），只记附件 id + 页码 + 标签，重试/恢复时按 id 取回原图
    return {
      kind, docId: String(raw.docId || '').slice(0, 240), sid: String(raw.sid || '').slice(0, 40),
      page: raw.page || null, label: String(raw.label || tr("截图")).slice(0, 120),
      targetLang: translationTarget(raw.targetLang),
      refId: validAttachmentId(raw.refId) ? raw.refId : '',
    };
  }
  if (kind === 'translate-text') {
    // 文本输入翻译（2026-11-03）：原文直接存在 payload 里（不依赖 PDF 选区），重试/恢复后原样再翻
    return {
      kind, docId: String(raw.docId || '').slice(0, 240),
      text: String(raw.text || '').slice(0, 20000),
      targetLang: translationTarget(raw.targetLang, '中文'),
      segments: snapshotTranslationSegments(raw.segments),
    };
  }
  if (kind === 'operation') {
    return { kind, docId: String(raw.docId || '').slice(0, 240), opId: String(raw.opId || '').slice(0, 120), block: String(raw.block || 'chat').slice(0, 40) };
  }
  if (kind === 'teaching') {
    return {
      kind, docId: String(raw.docId || '').slice(0, 240), opId: String(raw.opId || '').slice(0, 120),
      responseLanguage: isSupportedLocale(raw.responseLanguage) ? raw.responseLanguage : 'zh-CN',
      block: String(raw.block || 'chat').slice(0, 40),
      ask: String(raw.ask || '').slice(0, 500),
      extraUser: String(raw.extraUser || '').slice(0, 4000),
      teaching: raw.teaching && typeof raw.teaching === 'object' ? {
        kind: String(raw.teaching.kind || '').slice(0, 40),
        name: String(raw.teaching.name || '').slice(0, 160),
        boundary: String(raw.teaching.boundary || '').slice(0, 2000),
        page: raw.teaching.page || null,
      } : null,
    };
  }
  return null;
}

let sessionSaveInFlight = null;
let sessionEditVersion = 0;
let savedSessionEditVersion = 0;
const persistSession = debounce(() => {
  sessionSaveInFlight = saveSessionNow().catch((e) => {
    toastAction(tr("会话保存失败，当前内容仍保留。"), tr("重试"), saveSessionNow, 'err', 12000);
  });
}, 800);
function scheduleSessionSave() {
  if (!hasChatScope()) return;
  sessionEditVersion += 1;
  persistSession();
  // 会话有了第一轮完整回答后，后台生成一个更清楚的标题（手动改名永远优先）
  scheduleSessionTitle();
}

const SESSION_KEY = 'reader.activeSession';
const CURRENT_FOLDER_KEY = 'reader.currentFolder.v1';

/* 会话归属（2026-11-02 用户拍板）：
   - **问答会话属于文件夹**：每次只处理一个文件夹；换文件夹 = 换一套标签/会话，只显示这个文件夹里开过的会话；
   - 重新进入一个文件夹（切回来 / 完全关掉后再打开 / 重启）默认**新开一个会话**（旧会话文件保留在列表里可选）；
   - 译文仍按文档（doc=<docId>&sid=__translate）；
   - 老的「按文档」会话文件懒迁移进所属文件夹；旧的全局会话启动时按 docId→文件夹 拆分导入（复制，不删旧文件）。 */
const LEGACY_GLOBAL_SESSION_DOC = '__global__';
const TRANSLATE_SID = '__translate';
const FOLDER_MIGRATE_FLAG_PREFIX = 'reader.migrated.folder.v3.';
const GLOBAL_SPLIT_FLAG = 'reader.migrated.globalToFolder.v1';

function fnv1a8(str) {
  let h = 0x811c9dc5;
  const s = String(str);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}
/** 文件夹稳定键（可直接当 /api/session 的 doc 参数；不含用户路径原文） */
function folderKeyOf(path) { return `folder-${fnv1a8(`/${String(path || '')}`)}`; }
function currentFolderPath() { return state.currentFolder || ''; }
function currentFolderKey() { return folderKeyOf(currentFolderPath()); }
/** 论文所属文件夹（'' = papers 根目录） */
function folderOfDoc(docId) {
  const p = (state.papers || []).find((x) => x && x.docId === docId);
  return p ? String(p.folder || '') : '';
}
function folderDisplayName(path) {
  if (!path) return tr("未分组");
  return path.replace(/\//g, ' / ');
}
function persistCurrentFolder() {
  try { localStorage.setItem(CURRENT_FOLDER_KEY, currentFolderPath()); } catch { /* 忽略 */ }
}

/* 会话归属方式（设置 → 会话，2026-11-04）：让不同使用习惯的人自己选会话「属于谁」。
   - folder（默认）：会话属于文件夹，同一文件夹的多篇论文可以接着同一段会话问；
   - paper：每篇论文一份自己的会话清单，换论文自动接上那篇自己的对话，不串上下文；
   - global：所有论文共用一个会话空间，换论文、换文件夹也不丢上下文。（文档级译文不受影响。）
   存储：folder 按文件夹键；paper 按论文 docId；global 统一存到 doc=default。 */
const SESSION_SCOPE_MODE_KEY = 'reader.session.scopeMode';
/** 默认「所有论文共用」：换论文、换文件夹都接着同一段对话（2026-11-30 起的默认） */
const SESSION_SCOPE_DEFAULT = 'global';
const SESSION_SCOPE_NOTICE_KEY = 'reader.codex.scopeNotice.v1';
const AI_TITLE_KEY = 'reader.session.aiTitle';
function readSessionScopeMode() {
  try {
    const v = localStorage.getItem(SESSION_SCOPE_MODE_KEY);
    if (['paper', 'folder', 'global'].includes(v)) return v;
  } catch { /* fall through to the default */ }
  return SESSION_SCOPE_DEFAULT;
}
function writeSessionScopeMode(mode) {
  const next = ['paper', 'folder', 'global'].includes(mode) ? mode : SESSION_SCOPE_DEFAULT;
  try { localStorage.setItem(SESSION_SCOPE_MODE_KEY, next); } catch { /* 忽略 */ }
  return next;
}
/**
 * 「会话归属」第一次被用到时（首次打开 Codex 设置 / 首次进入设置的会话分类）解释一次：
 * 默认是「所有论文共用」，并说明改的地方。只提示一次，标记跟着长期偏好走（见 prefs.js）。
 */
function noticeSessionScopeDefault() {
  try { if (localStorage.getItem(SESSION_SCOPE_NOTICE_KEY)) return; } catch { return; }
  try { localStorage.setItem(SESSION_SCOPE_NOTICE_KEY, '1'); } catch { /* 存不下就下次再提示 */ }
  toastAction(tr("会话默认「所有论文共用」：换论文也接着同一段对话。可在设置 → 会话 → 会话归属里改。"),
    tr("去设置"), async () => { await openSettings(); showSettingsPane('session'); }, 'ok', 9000);
}
/** 问答会话存到哪个 doc 键：folder 按文件夹；paper 真正按论文（docId）；global 统一 default。
 *  传 docId 时按那篇论文算（切换文档过程中 state.doc 可能已经换过，但旧的会话仍要写回旧 scope）。 */
function workspaceSessionScopeKey(docId = '') {
  if (agentPinnedOwner) return agentPinnedOwner.scope;
  const mode = effectiveSessionScopeMode();
  if (mode === 'global') return 'default';
  if (mode === 'paper') return String(docId || state.doc?.docId || agentPaperOverride || '') || currentFolderKey();
  return folderKeyOf(sessionFolderPath());
}
function sessionScopeKey(docId = '') {
  return historySessionOwners.get(activeSessionSlot(docId))?.scope || workspaceSessionScopeKey(docId);
}
function sessionStorageFolderPath() {
  return historySessionOwners.get(activeSessionSlot())?.folder ?? sessionFolderPath();
}
/** 服务端保存会话时会把 doc 参数规范成 docId 形式的键（全局 'default' → 'default-<hash>'，
 *  见 server.js 的 docIdOf）。历史行里的 fileKey 是规范后的键，这里按同一算法判断
 *  「某个 fileKey 是不是当前归属键」。 */
function scopeDocIdOf(name) {
  const s = String(name);
  if (/^(.{1,64})-([0-9a-f]{6,10})$/.test(s)) return s;
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  const slug = s.replace(/\.[^.]+$/, '').replace(/[^\w\u4e00-\u9fa5-]+/g, '_').slice(0, 48);
  return `${slug}-${h.toString(16)}`;
}
function isScopeFileKey(fileKey) {
  return !!fileKey && scopeDocIdOf(fileKey) === scopeDocIdOf(sessionScopeKey());
}
function isAgentGlobalSessionKey(fileKey) {
  return !!fileKey && [scopeDocIdOf('default'), scopeDocIdOf(LEGACY_GLOBAL_SESSION_DOC)].includes(scopeDocIdOf(fileKey));
}
function describeSessionScope(row) {
  const key = scopeDocIdOf(row?.fileKey || sessionScopeKey());
  if (isAgentGlobalSessionKey(key)) return { mode: 'global', label: tr('全局对话') };
  const paper = state.papers.find(p => scopeDocIdOf(p.docId) === key);
  if (paper) return { mode: 'paper', docId: paper.docId, folderPath: paper.folder || '', label: paperTitles.label(paper) };
  const paths = [...new Set(['', row?.folderPath, ...state.folders.map(f => f.path)].filter(p => typeof p === 'string'))];
  const folder = paths.find(path => scopeDocIdOf(folderKeyOf(path)) === key);
  if (folder !== undefined || key.startsWith('folder-')) {
    return { mode: 'folder', folderPath: folder ?? row?.folderPath ?? '', label: folderDisplayName(folder ?? row?.folderPath ?? '') };
  }
  return { mode: 'paper', docId: row?.docIds?.[0] || '', label: row?.docTitles?.[0] || tr('原论文') };
}
async function moveConversation(row, target) {
  if (agentNavigationBusy || state.busy) throw new Error(tr('请等待当前回答完成后再移动会话。'));
  const fromDoc = String(row?.fileKey || ''), fromSid = String(row?.sid || '');
  if ([...chatJobs.values()].some(job => !job.finished && !job.discarded && job.sid === fromSid
    && scopeDocIdOf(job.scope) === scopeDocIdOf(fromDoc))) throw new Error(tr('请等待当前回答完成后再移动会话。'));
  if (!fromDoc || !(row?.count > 0)) throw new Error(tr('请先选择一段已有内容的会话。'));
  const mode = target?.mode;
  if (!['global', 'folder', 'paper'].includes(mode)) throw new Error(tr('请选择会话的目标归属。'));
  const targetPaper = mode === 'paper' ? state.papers.find(p => p.docId === target.docId) : null;
  if (mode === 'paper' && !targetPaper) throw new Error(tr('目标论文已不在书架中，请重新选择。'));
  const folder = mode === 'folder' ? String(target.folderPath || '') : targetPaper?.folder || '';
  const toDoc = mode === 'global' ? 'default' : mode === 'folder' ? folderKeyOf(folder) : targetPaper.docId;
  if (scopeDocIdOf(fromDoc) === scopeDocIdOf(toDoc)) throw new Error(tr('这段会话已经属于所选位置。'));
  const sourceIsCurrent = isScopeFileKey(fromDoc) && activeSidFor(state.doc?.docId) === fromSid;
  const source = describeSessionScope(row);
  const sourceSlot = source.mode === 'global' ? 'global' : source.mode === 'folder' ? folderKeyOf(source.folderPath) : `doc:${source.docId}`;
  const sourceDraftOwner = sourceIsCurrent ? currentComposerOwner('chat') : movedSessionDraftOwner(fromDoc, fromSid)
    || (source.mode === 'global' ? { docId: `agent:default:${fromSid || 'new'}`, mode: 'chat' } : null);
  agentNavigationBusy = true;
  conversationMoveBusy = true;
  updateComposerHint();
  try {
    await parkAgentConversation();
    await flushComposerDrafts();
    if (sourceDraftOwner) await loadComposerDraft(sourceDraftOwner);
    const toSid = newSid();
    const response = await fetch('/api/sessions/move', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fromDoc, fromSid, toDoc, toSid, folderPath: folder }) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error?.message || result.error || `HTTP ${response.status}`);
    // Input remains editable while disk work runs: carry the latest draft, not
    // the snapshot taken before the request began.
    saveComposerDraft();
    const sourceDraft = sourceDraftOwner ? composerDrafts.read(sourceDraftOwner) : null;
    let sourceDraftRevision = sourceDraftOwner ? composerDraftState(sourceDraftOwner).revision : 0;
    for (const [slot, owner] of historySessionOwners) {
      if (matchesDeletedConversation(fromDoc, fromSid, false, owner.scope, owner.sid)) historySessionOwners.delete(slot);
    }
    // The server committed the move. Old queues and parked views must never resurrect it.
    retireSessionMemories(fromDoc, fromSid);
    for (const key of new Set([...chatViews.keys(), currentChatKey(), chatOwnerKey(fromDoc, fromSid)])) {
      const [scope, sid] = JSON.parse(key);
      if (sid !== fromSid || scopeDocIdOf(scope) !== scopeDocIdOf(fromDoc)) continue;
      const job = chatJobs.get(key);
      if (job) { job.discarded = true; clearTimeout(job.saveTimer); job.controller.abort('session-moved'); chatJobs.delete(key); }
      deletedChatKeys.add(key); sessionWrites.invalidate(key); chatViews.delete(key);
      for (const [id, view] of docViews) if (view.chatKey === key) docViews.delete(id);
    }
    const pointers = readActiveSessions();
    if (pointers[sourceSlot] === fromSid) {
      delete pointers[sourceSlot];
      try { localStorage.setItem(SESSION_KEY, JSON.stringify(pointers)); activeSessionFallback.delete(sourceSlot); }
      catch { activeSessionFallback.set(sourceSlot, null); }
    }
    notifySessionSaved({ kind: 'chat', scope: fromDoc, sid: fromSid, deleted: true });
    const draftOwner = result.draftOwner || { docId: `session:${scopeDocIdOf(toDoc)}:${toSid}`, mode: 'chat' };
    registerMovedSessionDraft(toDoc, toSid, draftOwner);
    if (sourceDraft) {
      sourceDraft.attachments = sourceDraft.attachments.map(attachment => {
        const copy = { ...attachment };
        if (copy.kind === 'image') delete copy.ref;
        return copy;
      });
      writeComposerDraft(draftOwner, sourceDraft, { edited: true });
      try { await persistComposerDraft(composerDraftState(draftOwner)); }
      catch { /* The moved draft remains in memory and the source draft remains durable. */ }
    }
    sessionNavigationSeq += 1;
    sessionsCloseOverlays(); sessionsHideEntryCard(); dismissAgentHandoff();
    // Save the old input under its old owner before changing any scope or pointer.
    saveComposerDraft();
    if (sourceDraftOwner && composerDraftState(sourceDraftOwner).revision !== sourceDraftRevision) {
      const latest = composerDrafts.read(sourceDraftOwner);
      latest.attachments = latest.attachments.map(item => { const copy = { ...item }; if (copy.kind === 'image') delete copy.ref; return copy; });
      writeComposerDraft(draftOwner, latest, { edited: true });
      sourceDraftRevision = composerDraftState(sourceDraftOwner).revision;
    }
    agentPinnedOwner = null;
    agentSessionOverride = mode;
    agentFolderOverride = mode === 'folder' ? folder : null;
    agentPaperOverride = mode === 'paper' ? targetPaper.docId : '';
    state.history = []; state.sessionSummary = ''; state.summaryCovered = 0; state.paperMemory = '';
    state.sessionEntries = state.sessionEntries.filter(e => e?.block === 'translate');
    displayedChatKey = ''; clearChatBlock();
    const readingPaper = targetPaper || (mode === 'folder' ? state.papers.find(p => (p.folder || '') === folder) : null);
    setActiveSidFor(readingPaper?.docId || state.doc?.docId, toSid);
    activateComposerDraft('chat');
    pendingSessionOpen = true;
    if (readingPaper) {
      moveTargetNavigation = readingPaper.docId;
      await openDoc(readingPaper);
      moveTargetNavigation = '';
      setActiveSidFor(state.doc?.docId || readingPaper.docId, toSid);
    }
    setPanelVisible('chat', true);
    setAgentWorkspaceView(mode === 'global' || !readingPaper || state.viewerDocId !== readingPaper.docId ? 'full' : 'docked');
    setView('reading');
    await sessionsOpenWorkspace({ choose: false });
    activateComposerDraft('chat');
    try { await persistComposerDraft(composerDraftState(draftOwner)); }
    catch { /* Keep the original durable draft until the destination is saved. */ }
    if (sourceDraftOwner && sourceDraftOwner.docId !== draftOwner.docId && !composerDraftState(draftOwner).error
      && composerDraftState(sourceDraftOwner).revision === sourceDraftRevision) {
      writeComposerDraft(sourceDraftOwner, { text: '', attachments: [] }, { edited: true });
    }
    notifySessionSaved({ kind: 'chat', scope: toDoc, sid: toSid });
    return result;
  } finally {
    pendingSessionOpen = false; agentNavigationBusy = false; conversationMoveBusy = false; moveTargetNavigation = '';
    void flushMainViewNavigation();
    refreshBusyState(); updateComposerHint();
  }
}
/** 「当前会话」指针存哪一格：按文件夹 / 每篇论文 / 全局 */
function activeSessionSlot(docId) {
  if (agentPinnedOwner) return agentPinnedOwner.slot;
  const mode = effectiveSessionScopeMode();
  if (mode === 'global') return 'global';
  if (mode === 'paper') return `doc:${String(docId || state.doc?.docId || agentPaperOverride || '')}`;
  return folderKeyOf(sessionFolderPath());
}
/** AI 自动标题开关（默认开；关闭后沿用服务端「首条问题」自动标题） */
function aiTitleEnabled() {
  try { return localStorage.getItem(AI_TITLE_KEY) !== '0'; } catch { return true; }
}
function setAiTitleEnabled(on) {
  try { localStorage.setItem(AI_TITLE_KEY, on ? '1' : '0'); } catch { /* 忽略 */ }
}

/* 「打开文件夹时」策略（选择卡片 / 自动恢复 / 总是新会话）只应该在**真正进文件夹**的那一刻生效：
   - 切文件夹、从首页进入、完全关闭后再打开、重启后首次打开文档 → beginFolderEntry() 置标记；
   - 同一文件夹里切换论文是「换论文」不是「换文件夹」：不弹卡片、不新建会话，
     由「会话归属」决定接上哪个会话（文件夹会话 / 这篇论文自己的 / 全局共用的）。
   没有这个标记时，sessionsOnDocOpened 一律按「自动接上」处理。 */
let folderEntryPending = false;
/* 历史面板 / 选择卡片指定了要打开的会话：打开文档过程中别再弹选择卡片或另开新会话 */
let pendingSessionOpen = false;


function readActiveSessions() {
  let map;
  try { map = JSON.parse(localStorage.getItem(SESSION_KEY) || '{}'); } catch { map = {}; }
  if (!map || typeof map !== 'object' || Array.isArray(map)) map = {};
  for (const [key, sid] of activeSessionFallback) { if (sid === null) delete map[key]; else map[key] = sid; }
  // Earlier scoped session lists could expose the document's translation store as a chat.
  for (const key of Object.keys(map)) if (map[key] === TRANSLATE_SID) delete map[key];
  return map;
}
/** 活动会话 sid：跟着「会话归属方式」记一格（文件夹 / 每篇论文 / 全局） */
function activeSidFor(docId) {
  const key = activeSessionSlot(docId);
  const historyOwner = historySessionOwners.get(key);
  if (historyOwner) return historyOwner.sid;
  const map = readActiveSessions();
  if (windowId !== 'main' && typeof map[key] !== 'string') {
    map[key] = newSid();
    setActiveSidFor(docId, map[key]);
  }
  return typeof map[key] === 'string' ? map[key] : '';
}
function setActiveSidFor(docId, sid) {
  const map = readActiveSessions();
  const key = activeSessionSlot(docId);
  historySessionOwners.delete(key);
  // Empty sid is a real legacy conversation, including in secondary windows.
  if (typeof sid === 'string') map[key] = sid; else delete map[key];
  try { localStorage.setItem(SESSION_KEY, JSON.stringify(map)); activeSessionFallback.delete(key); }
  catch { activeSessionFallback.set(key, typeof sid === 'string' ? sid : null); }
}
/** 新会话的 sid：时间戳 + 随机后缀，够用且不会撞 */
function newSid() {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}
/** 当前论文的会话查询串（带 sid；老会话就是不带 sid） */
function sessionQuery(docId, sid) {
  const base = `doc=${encodeURIComponent(docId)}`;
  return sid ? `${base}&sid=${encodeURIComponent(sid)}` : base;
}

const ATTACHMENT_ID_RE = /^[0-9a-f]{32}$/;
const validAttachmentId = (v) => ATTACHMENT_ID_RE.test(String(v || ''));

/** dataURL → Blob（上传用；本机服务只收原始图片字节，不收 base64） */
function dataUrlToBlob(dataUrl) {
  const m = /^data:([^;,]+)?(;base64)?,/i.exec(String(dataUrl || ''));
  if (!m) return null;
  try {
    const mime = m[1] || 'image/png';
    const body = String(dataUrl).slice(m[0].length);
    if (m[2]) {
      const bin = atob(body);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      return new Blob([bytes], { type: mime });
    }
    return new Blob([new TextEncoder().encode(decodeURIComponent(body))], { type: mime });
  } catch { return null; }
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error(tr("读取图片失败")));
    reader.readAsDataURL(blob);
  });
}

/** 把一张截图单独存到服务端；失败返回 ''（不挡提问） */
async function uploadAttachment(dataUrl, docId, sid) {
  const blob = dataUrlToBlob(dataUrl);
  if (!blob) return '';
  try {
    const r = await fetch(`/api/attachment?${sessionQuery(docId, sid)}`, {
      method: 'POST',
      headers: { 'Content-Type': blob.type || 'image/png' },
      body: blob,
    });
    if (!r.ok) return '';
    const out = await r.json();
    return validAttachmentId(out?.id) ? out.id : '';
  } catch { return ''; }
}

/** 按附件 id 取回原图（dataURL）；失败返回 '' */
async function fetchAttachmentDataUrl(ref, docId, sid) {
  if (!validAttachmentId(ref)) return '';
  try {
    const r = await fetch(`/api/attachment?${sessionQuery(docId, sid)}&id=${encodeURIComponent(ref)}`);
    if (!r.ok) return '';
    return await blobToDataUrl(await r.blob());
  } catch { return ''; }
}

/** 按会话条目里的 shots[] 取回图片；返回 { thumbs, missing } */
async function hydrateShotThumbs(shots, docId, sid) {
  const rows = (Array.isArray(shots) ? shots : []).slice(0, 6);
  const urls = await Promise.all(rows.map((s) => s && validAttachmentId(s.id)
    ? fetchAttachmentDataUrl(s.id, docId, sid) : Promise.resolve('')));
  // 保留原始索引；过滤缺失项会把图 2 挪成图 1，重新生成时造成错配。
  const missingThumb = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120"><rect width="100%" height="100%" fill="#888" opacity=".12"/><text x="50%" y="50%" text-anchor="middle" dominant-baseline="middle" fill="#777" font-size="14">${tr('截图文件缺失')}</text></svg>`,
  );
  const thumbs = urls.map((url) => url || missingThumb);
  return { thumbs, missing: urls.some((url) => !url) };
}

/** 一张附件图片 → 会话里存的最小描述 { id, w, h, label } */
function shotRefOf(im) {
  if (!im || !validAttachmentId(im.ref)) return null;
  return {
    id: im.ref,
    w: Number(im.w) || 0,
    h: Number(im.h) || 0,
    label: String(im.label || tr("截图")).slice(0, 120),
  };
}

/** 教学状态存档：只存当前论文当前会话的「带我一步步读」进度与续讲历史 */
function serializeTeachingState() {
  const walk = activeWalk();
  if (!walk) return null;
  return {
    walk: {
      docId: walk.docId,
      sid: walk.sid || '',
      step: walk.step || 1,
      routeCount: walk.routeCount || null,
      updatedAt: walk.updatedAt || nowISO(),
      messages: (walk.messages || []).slice(-16).map((m) => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: String(m.content || '').slice(0, 12000),
      })),
    },
  };
}

/** 构建会话 payload 并按归属拆分：文件夹问答（当前文件夹共用）+ 文档译文（__translate 伪会话）。 */
function buildSessionPayload() {
  if (!hasChatScope()) return null;
  const docId = state.doc?.docId || '';
  const entries = state.sessionEntries.slice(-90).map((x) => {
    if (!x.id) x.id = newEntryId();
    return {
    id: String(x.id || '').slice(0, 80),
    block: String(x.block || 'chat'), tag: String(x.tag || '').slice(0, 120), page: x.page || null,
    quote: String(x.quote || '').slice(0, 3000), kind: x.kind === 'user' ? 'user' : 'assistant',
    text: String(x.text || '').slice(0, 48000), screenshot: !!x.screenshot,
    // P3：消息带来源文档标注（全局会话里能看出这条是哪篇论文下问的）
    docId: String(x.docId || '').slice(0, 240), docTitle: String(x.docTitle || '').slice(0, 300), docPath: String(x.docPath || '').slice(0, 500),
    ...(x.attachmentDoc ? { attachmentDoc: String(x.attachmentDoc).slice(0, 240), attachmentSid: String(x.attachmentSid || '').slice(0, 40) } : {}),
    // 截图附件单独存：这里只留 id 引用（几十字节），恢复会话时按 id 取回原图
    shots: (Array.isArray(x.shots) ? x.shots : [])
      .filter((s) => s && validAttachmentId(s.id))
      .slice(0, 6)
      .map((s) => ({ id: s.id, w: Number(s.w) || 0, h: Number(s.h) || 0, label: String(s.label || tr("截图")).slice(0, 120) })),
    status: ['pending', 'complete', 'stopped', 'failed', 'user'].includes(x.status) ? x.status : (x.kind === 'user' ? 'user' : 'complete'),
    generation: Number.isSafeInteger(x.generation) && x.generation >= 0 ? x.generation : 0,
    generationId: typeof x.generationId === 'string' ? x.generationId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80) : '',
    sources: (Array.isArray(x.sources) ? x.sources : []).slice(0, 8).map((s) => ({ title: String(s.title || '').slice(0, 500), url: String(s.url || '').slice(0, 2000), number: s.number || null })),
    discovery: normalizePaperDiscovery(x.discovery),
    discoveries: paperDiscoveryGroups(x),
    meta: String(x.meta || '').slice(0, 500),
    basis: String(x.basis || '').slice(0, 240),
    retry: serialiseRetryPayload(x.retry),
    // 「读懂论文」的教学按钮 / 教学对象：恢复会话后「继续下一步 / 这个我懂了」仍然可用
    chips: (Array.isArray(x.chips) ? x.chips : []).slice(0, 4).map((c) => ({ label: clipChipLabel(c.label), prompt: String(c.prompt || '').slice(0, 200), op: ['evidence', 'limits'].includes(c.op) ? c.op : '' })),
    teaching: x.teaching && typeof x.teaching === 'object' ? {
      kind: String(x.teaching.kind || '').slice(0, 40), name: String(x.teaching.name || '').slice(0, 160),
      boundary: String(x.teaching.boundary || '').slice(0, 2000), page: x.teaching.page || null,
    } : null,
  }; });
  const inMemory = new Set(entries.map((e) => `${e.tag}\u0000${e.text}`));
  // 文件缓存只对「它所属的那篇文档」有效：热切换后 _fileEntries 可能还是上一篇的，不能串用
  const kept = (state._fileDocId === docId && Array.isArray(state._fileEntries) ? state._fileEntries : [])
    .filter((e) => e && e.block !== 'chat')
    .filter((e) => !inMemory.has(`${String(e.tag || '').slice(0, 120)}\u0000${String(e.text || '').slice(0, 12000)}`))
    .slice(-40)
    .map((e) => ({ ...e, id: e.id || newEntryId(), block: String(e.block || 'translate') }));
  const allEntries = [...kept, ...entries];
  /* AI 功能记录（深入阅读等）属于**本次文件夹会话**：换会话/重新进文件夹时清空，
     这样新会话里 AI 功能菜单不会显示「已生成」，点它会重新算。 */
  const ops = [...state.opsCache.entries()].slice(-40)
    .map(([key, value]) => ({ id: key, text: String(value.text || '').slice(0, 12000), at: value.at || Date.now(), page: value.page || null }));
  // ① 文件夹问答会话：chat 条目 + 历史 + 摘要 + 教学进度 + AI 功能记录
  const chat = {
    entries: allEntries.filter((e) => e.block !== 'translate'),
    history: snapshotHistory(state.history),
    ops,
    teaching: serializeTeachingState(),
    updatedAt: Date.now(),
    // P0 会话系统 v4：归属文件夹 + 涉及文档（服务端派生 meta、跨文件夹列表要用）
    folderPath: sessionStorageFolderPath(),
    draftOwner: movedSessionDraftOwner(sessionScopeKey(), activeSidFor(docId)) || undefined,
    docIds: [...new Set(allEntries.filter(e => e.block !== 'translate').map(e => e.docId).filter(Boolean))],
    docTitles: [...new Set(allEntries.filter(e => e.block !== 'translate').map(e => e.docTitle).filter(Boolean))],
    summary: String(state.sessionSummary || '').slice(0, 2000),
    summaryCovered: Math.max(0, Number(state.summaryCovered) || 0),
    // A 线 P3：摘要所属提示词版本（读取时版本不同视为旧摘要，可重算）
    summaryPrompt: PROMPT_SYSTEM_VERSION,
  };
  // ② 文档级译文伪会话：只放 translate 条目（AI 功能记录已归会话）
  const translate = {
    entries: allEntries.filter((e) => e.block === 'translate' && !translationDeletions.get(docId)?.has(e.id)),
    deletedEntryIds: [...(translationDeletions.get(docId) || [])],
    history: [],
    ops: [],
    teaching: null,
    updatedAt: Date.now(),
    summary: '',
    summaryCovered: 0,
    summaryPrompt: PROMPT_SYSTEM_VERSION,
  };
  const clampPayload = (payload) => {
    let encoded = JSON.stringify(payload);
    const encodedBytes = () => new TextEncoder().encode(encoded).byteLength;
    while (encodedBytes() > 350000 && payload.entries.length > 1) { payload.entries.shift(); encoded = JSON.stringify(payload); }
    while (encodedBytes() > 350000 && payload.ops.length) { payload.ops.shift(); encoded = JSON.stringify(payload); }
    while (encodedBytes() > 350000 && payload.history.length) { payload.history.shift(); encoded = JSON.stringify(payload); }
    return encoded;
  };
  return { chat: clampPayload(chat), translate: docId ? clampPayload(translate) : null };
}

/** 保存：文件夹问答 → doc=<folderKey>；本文档译文 → doc=<docId>&sid=__translate（复用现有接口）。
 *  merge=1：服务端按条目 id 合并，多窗口同时写同一会话不会互相覆盖；保存成功后广播给其它窗口。 */
async function saveSessionNow() {
  await flushSessionMemoryWrites();
  if (!hasChatScope()) return;
  const owner = captureSessionOwner();
  const editVersion = sessionEditVersion;
  const both = buildSessionPayload();
  if (!both) return;
  const docId = state.doc?.docId || '';
  const sid = activeSidFor(docId);
  const scope = sessionScopeKey();
  const headers = { 'Content-Type': 'application/json' };

  const chatURL = `/api/session?${sessionQuery(scope, sid)}&merge=1`;
  const translateURL = `/api/session?${sessionQuery(docId, TRANSLATE_SID)}&merge=1`;
  const writeChat = !sessionsIsEntryMode() && !sessionMutationPending(chatOwnerKey(scope, sid)) && sessionHasChatContent();
  const [chatRes, translateRes] = await Promise.all([
    writeChat ? sessionWrites.enqueue(chatOwnerKey(scope, sid), () => sessionWriteRequest(chatURL, { method: 'POST', headers, body: both.chat }, scope, sid)) : Promise.resolve(null),
    docId && both.translate ? sessionWrites.enqueue(chatOwnerKey(docId, TRANSLATE_SID), () => sessionWriteRequest(translateURL, { method: 'POST', headers, body: both.translate }, docId, TRANSLATE_SID)) : Promise.resolve(null),
  ]);
  if (chatRes && !chatRes.ok) throw new Error(`HTTP ${chatRes.status}`);
  if (translateRes && !translateRes.ok) throw new Error(tr("译文保存失败 HTTP {0}", translateRes.status));
  // 记住「刚存进去的文件夹会话指纹」：下次冷恢复读到同样的内容时就不用作废停放视图（热切换仍可复用 DOM）
  if (sessionOwnerCurrent(owner)) {
    try { globalChatSig = chatSigOf(sid, JSON.parse(both.chat).entries); } catch { globalChatSig = ''; }
    savedSessionEditVersion = Math.max(savedSessionEditVersion, editVersion);
  }
  // 通知其它窗口：只有「当前正显示同一会话」的窗口会刷新（见 applyRemoteSessionSaved）
  if (chatRes) {
    notifySessionSaved({ kind: 'chat', docId, scope, sid });
    refreshSavedConversationList(scope, sid);
  }
  if (translateRes) notifySessionSaved({ kind: 'translate', docId });
  scheduleRemoteSession();
}

/** 其它窗口保存了会话：只在当前窗口正显示同一会话时重放刷新；不主动切会话、不弹窗。 */
var remoteSessionPending = [];
var remoteSessionTimer = 0;
var remoteSessionApplying = false;
function scheduleRemoteSession() {
  if (!remoteSessionPending.length || state.busy || remoteSessionApplying) return;
  clearTimeout(remoteSessionTimer);
  remoteSessionTimer = setTimeout(() => { applyRemoteSessionSaved(); }, 120);
}
function onRemoteSessionSaved(data) {
  if (!data || data.sender === windowId) return;
  if (data.kind === 'profile') {
    profileStore.memoryEditRevision++;
    profileStore.load();
    return;
  }
  if (data.kind === 'memory') {
    const scope = scopeDocIdOf(data.scope) === scopeDocIdOf('default') ? 'default' : data.scope;
    const key = sessionMemoryKey(scope, data.sid);
    const version = sessionMemoryVersions.get(key);
    fetch('/api/session?' + new URLSearchParams({ doc: scope, sid: data.sid }))
      .then(response => response.ok ? response.json() : null)
      .then(saved => {
        if (!saved || version !== sessionMemoryVersions.get(key)) return;
        if (saved.deleted) { retireDeletedConversation(scope, data.sid, { copies: !!data.sid }); return; }
        loadSessionMemories(scope, data.sid, saved.memories);
        refreshSavedConversationList(scope, data.sid);
      }).catch(() => {});
    return;
  }
  if (data.kind === 'chat' && data.deleted) {
    retireDeletedConversation(data.scope, data.sid, { copies: !!data.copies });
    refreshConversationList();
    return;
  }
  if (data.kind === 'translate') dropDocView(data.docId);
  if (data.kind === 'chat') {
    const scope = scopeDocIdOf(data.scope) === scopeDocIdOf('default') ? 'default' : data.scope;
    const key = chatOwnerKey(scope, data.sid);
    if (key !== displayedChatKey && !chatJobs.has(key)) chatViews.delete(key);
    if (agentWorkspaceView === 'full') refreshConversationList();
  }
  remoteSessionPending.push(data);
  scheduleRemoteSession();
}
async function applyRemoteSessionSaved() {
  if (!hasChatScope() || state.busy || remoteSessionApplying) return;
  // 生成结束后可能还有一次防抖保存。先把本窗的完成记录合并进磁盘，再读取远端更新。
  if (sessionEditVersion !== savedSessionEditVersion) {
    persistSession.flush();
    return; // 保存成功会重新调度；保存失败时保留本窗内容。
  }
  const pending = remoteSessionPending.splice(0);
  const docId = state.doc?.docId || '';
  const openSeq = state.openSeq;
  const scope = sessionScopeKey(docId);
  const sid = activeSidFor(docId);
  const editVersion = sessionEditVersion;
  const sameSession = () => (state.doc?.docId || '') === docId && state.openSeq === openSeq
    && activeSidFor(docId) === sid && sessionScopeKey(docId) === scope;
  const canApply = () => sameSession() && !state.busy && editVersion === sessionEditVersion;
  const chat = !sessionsIsEntryMode() && pending.some((e) => e.kind === 'chat'
    && matchesDeletedConversation(scope, sid, false, e.scope, e.sid));
  const translate = !!docId && pending.some((e) => e.kind === 'translate' && e.docId === docId);
  remoteSessionApplying = true;
  try {
    if (chat || translate) {
      await restoreSession(docId, { only: chat && translate ? 'all' : chat ? 'chat' : 'translate',
        skipReplayIfSame: true, canApply });
    }
    if (docId && canApply() && pending.some((e) => e.kind === 'notes' && e.docId === docId)) await renderNotes();
  } finally {
    if (sameSession() && !canApply()) remoteSessionPending.unshift(...pending);
    remoteSessionApplying = false;
    scheduleRemoteSession();
  }
}

/**
 * 懒迁移：旧「按文档」会话 → **所属文件夹**的默认会话 + 文档译文（复制，不删旧文件；失败下次打开再试）。
 * 幂等：localStorage 标记成功迁移的文档；旧 chat 按 kind|text|page 去重，旧 translate 同理。
 */
async function migrateLegacySession(docId) {
  if (!docId) return;
  const flag = `${FOLDER_MIGRATE_FLAG_PREFIX}${docId}`;
  try { if (localStorage.getItem(flag)) return; } catch { /* ignore */ }
  const dedupeKey = (e) => `${e?.kind || ''}|${e?.text || ''}|${e?.page || ''}`;
  const headers = { 'Content-Type': 'application/json' };
  try {
    const r = await fetch(`/api/session?doc=${encodeURIComponent(docId)}`);
    if (!r.ok) { try { localStorage.setItem(flag, '1'); } catch { /* ignore */ } return; }
    const old = await r.json();
    const oldEntries = Array.isArray(old.entries) ? old.entries : [];
    if (!oldEntries.length && !Array.isArray(old.ops)) { try { localStorage.setItem(flag, '1'); } catch { /* ignore */ } return; }
    // ① 译文条目 + 本文档 ops → __translate
    const oldTranslate = oldEntries.filter((e) => e && e.block === 'translate');
    if (oldTranslate.length || (Array.isArray(old.ops) && old.ops.length)) {
      const trRes = await fetch(`/api/session?${sessionQuery(docId, TRANSLATE_SID)}`);
      const trSaved = trRes.ok ? await trRes.json() : {};
      const existing = new Set((trSaved.entries || []).map(dedupeKey));
      const merged = [...(trSaved.entries || [])];
      for (const e of oldTranslate) {
        const key = dedupeKey(e);
        if (existing.has(key)) continue;
        merged.push(e); existing.add(key);
      }
      const ops = [...(Array.isArray(trSaved.ops) ? trSaved.ops : [])];
      for (const op of (Array.isArray(old.ops) ? old.ops : [])) {
        if (op && op.id && !ops.some((x) => x.id === op.id)) ops.push(op);
      }
      const saveRes = await fetch(`/api/session?${sessionQuery(docId, TRANSLATE_SID)}`, {
        method: 'POST', headers,
        body: JSON.stringify({
          entries: merged.slice(-120), history: [], ops: ops.slice(-30), teaching: null,
          updatedAt: Date.now(), summary: '', summaryCovered: 0,
        }),
      });
      if (!saveRes.ok) return;   // 失败不标记，下次重试
    }
    // ② chat 条目 → 所属文件夹里的一个会话（每个旧文档一条，用稳定 sid 保证重试幂等）
    const oldChat = oldEntries.filter((e) => e && e.block !== 'translate');
    if (oldChat.length) {
      const folderPath = folderOfDoc(docId);
      const folderKey = folderKeyOf(folderPath);
      // 旧「按文档」会话迁进文件夹后必须有真实 sid：如果写进无 sid 的默认文件，
      // 列表里 sid='' 会和「没有活动会话」的空串撞在一起（头像标题、当前行判断全乱）。
      const legacySid = `legacy-${fnv1a8(docId)}`;
      const gRes = await fetch(`/api/session?${sessionQuery(folderKey, legacySid)}`);
      const gSaved = gRes.ok ? await gRes.json() : {};
      const existing = new Set((gSaved.entries || []).map(dedupeKey));
      const merged = [...(gSaved.entries || [])];
      for (const e of oldChat) {
        const key = dedupeKey(e);
        if (existing.has(key)) continue;
        const docTitle = state.doc?.docId === docId ? String(state.doc?.name || '') : '';
        merged.push({ ...e, docId, docTitle: docTitle.slice(0, 300) });
        existing.add(key);
      }
      // 旧文件里的 ops（深入阅读缓存）按 docId:opId 搬进会话，旧会话才会显示「已生成」
      const oldOps = (Array.isArray(old.ops) ? old.ops : [])
        .filter((op) => op && op.id && typeof op.text === 'string')
        .map((op) => ({ id: `${docId}:${op.id}`, text: op.text.slice(0, 12000), at: op.at || Date.now(), page: op.page || null }));
      const mergedOps = [...(Array.isArray(gSaved.ops) ? gSaved.ops : [])];
      for (const op of oldOps) if (!mergedOps.some((x) => x.id === op.id)) mergedOps.push(op);
      const saveRes = await fetch(`/api/session?${sessionQuery(folderKey, legacySid)}`, {
        method: 'POST', headers,
        body: JSON.stringify({
          ...gSaved,
          entries: merged.slice(-180),
          ops: mergedOps.slice(-40),
          teaching: gSaved.teaching || null,
          folderPath,
          docIds: [docId],
          docTitles: state.doc?.docId === docId && state.doc?.name ? [state.doc.name] : [],
          updatedAt: Date.now(),
        }),
      });
      if (!saveRes.ok) return;
    }
    try { localStorage.setItem(flag, '1'); } catch { /* ignore */ }
  } catch { /* 迁移失败：保留旧文件，下次打开这篇再试 */ }
}

/* ── 文件夹上下文仅决定阅读与会话归属，打开的标签独立保留 ── */

/** 清掉 AI 功能记录（换会话/新会话/重新进文件夹时） */
function resetFolderAiRecords() {
  state.opsCache.clear();
  state.opsDone = {};
  state.opsDoc = null;
  state.teachingCache.clear();
  state.teaching = { walk: null, current: null };
}

/** 进文件夹时重置「会话视图状态」（不动 activeSid；choose / resume 档共用） */
function resetSessionViewState() {
  globalChatSig = '';
  chatDomSig = '';
  chatVersion += 1;
  clearChatBlock();
  resetFolderAiRecords();
  state.sessionEntries = [];
  state.history = [];
  state.sessionSummary = '';
  state.summaryCovered = 0;
  state._fileEntries = [];
  state._fileDocId = '';
}

/** 为当前文件夹开启一个**新会话**（旧会话文件保留，可在会话菜单里选回） */
function startFolderSession() {
  setActiveSidFor(null, newSid());
  resetSessionViewState();
}

/** 用户拍板 B（2026-11-03）：进文件夹默认显示「空态选择卡片」；
 *  reader.session.onEnter = choose（默认）/ resume（自动恢复上次）/ new（旧行为：总是新会话） */
function sessionOnEnterMode() {
  try {
    const v = localStorage.getItem('reader.session.onEnter');
    return v === 'resume' || v === 'new' ? v : 'choose';
  } catch { return 'choose'; }
}

/** 进入文件夹：按默认策略处理 activeSid；具体「恢复/卡片/新会话」由 sessions.js 在文档打开后决定 */
function beginFolderEntry() {
  if (agentSessionOverride) { folderEntryPending = false; return; }
  folderEntryPending = true;         // 这一次才是真正的「打开文件夹」，onEnter 策略只在这里生效
  // 「按论文」模式下会话指针挂在每篇论文自己的槽位上，进文件夹时没法预置：
  // 具体接哪一篇/新建哪一个由 sessionsOnDocOpened 拿到 docId 后再决定。
  if (sessionOnEnterMode() === 'new' && effectiveSessionScopeMode() !== 'paper') setActiveSidFor(null, newSid());
  resetSessionViewState();
  sessionsOnFolderEntered(currentFolderPath());
}

/**
 * 确保「当前文件夹」与 docId 所属文件夹一致。
 * - 已在工作区中的文件夹/全局会话：接回原会话，不重新执行进入策略；
 * - 首次进入或工作区完全关闭后再进入：执行设置中的进入策略；
 * - 文件夹改变不会关闭标签，也不会释放其他文件的 PDF 或会话视图。
 * 返回 true 表示发生了文件夹切换。
 */
function ensureFolderForDoc(docId, sourcePath = '', { resumeWorkspace = false } = {}) {
  const exact = sourcePath && state.papers.find(paper => (paper.path || paper.name) === sourcePath);
  const path = exact ? String(exact.folder || '') : docId ? folderOfDoc(docId) : '';
  const changed = path !== currentFolderPath();
  const resume = !!agentSessionOverride || resumeWorkspace || (!state.folderClosed && (
    tabsStore.tabs.some(tab => folderOfDoc(tab.docId) === path)
    || (effectiveSessionScopeMode() === 'global' && tabsStore.tabs.length > 0)));
  const enter = () => {
    if (!resume) { beginFolderEntry(); return; }
    folderEntryPending = false;
    if (!agentSessionOverride) sessionsOnFolderEntered(path);
  };
  if (!changed) {
    if (state.folderClosed) {
      state.folderClosed = false;
      enter();
    }
    return false;
  }
  state.currentFolder = path;
  state.folderClosed = false;
  persistCurrentFolder();
  enter();
  renderFolderSwitch();
  flashHint(tr("已切换文件夹：{0}", folderDisplayName(path)));
  return true;
}

/** 选择文件夹只浏览该目录；选定 PDF 后才切换阅读和会话归属。 */
function switchFolder(path) {
  const target = String(path || '');
  if (target === currentFolderPath() && document.body.classList.contains('reading')) return;
  showHome();
  chooseHomeView('all', target);
}

/** 左栏「当前文件夹」按钮的文案 */
function renderFolderSwitch() {
  const btn = $('#folderSwitch');
  if (!btn) return;
  btn.replaceChildren(iconEl('folder'), el('span', { text: folderDisplayName(currentFolderPath()) }));
  btn.title = tr("切换文件夹 · {0}", folderDisplayName(currentFolderPath()));
}

/** 左栏文件夹切换菜单 */
function initFolderSwitch() {
  const btn = $('#folderSwitch');
  const menu = $('#folderSwitchMenu');
  if (!btn || !menu) return;
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!menu.classList.contains('hidden')) { menu.classList.add('hidden'); return; }
    const rows = [{ path: '', name: tr("未分组") }];
    for (const f of (state.folders || [])) rows.push({ path: f.path, name: `${f.path.replace(/\//g, ' / ')}/` });
    menu.replaceChildren(...rows.map((row) => {
      const count = (state.papers || []).filter((p) => String(p.folder || '') === row.path).length;
      const on = row.path === currentFolderPath();
      return el('button', {
        type: 'button',
        class: `folder-switch-item${on ? ' on' : ''}`,
        title: `papers/${row.path ? `${row.path}/` : ''}`,
        onclick: () => { menu.classList.add('hidden'); switchFolder(row.path); },
      },
      el('span', { class: 'fsi-name', text: row.name }),
      el('span', { class: 'fsi-count', text: tr("{0} 篇", count) }),
      on ? el('span', { class: 'fsi-on', text: tr("当前") }) : null);
    }));
    menu.classList.remove('hidden');
  });
  document.addEventListener('click', (e) => {
    if (menu.classList.contains('hidden')) return;
    if (e.target.closest('#folderSwitchMenu') || e.target.closest('#folderSwitch')) return;
    menu.classList.add('hidden');
  });
}

/** 启动时初始化当前文件夹；并把旧的「全局会话」按 docId→文件夹 拆分导入（复制，不删旧文件） */
async function initFolderContext() {
  let folder = '';
  try { folder = String(localStorage.getItem(CURRENT_FOLDER_KEY) || ''); } catch { /* ignore */ }
  if (!folder && serverState.lastDoc) folder = folderOfDoc(serverState.lastDoc);
  // 存储的文件夹可能已经被删掉了：落回根目录
  const exists = !folder || (state.folders || []).some((f) => f.path === folder);
  state.currentFolder = exists ? folder : '';
  state.folderClosed = true;   // 重启后重新进入 → 默认新会话
  persistCurrentFolder();
  renderFolderSwitch();
  await migrateGlobalSessionsToFolders();
}

/** 旧「全局会话」→ 各文件夹会话：按条目里的 docId 找所属文件夹，复制导入（只做一次） */
async function migrateGlobalSessionsToFolders() {
  try { if (localStorage.getItem(GLOBAL_SPLIT_FLAG)) return; } catch { return; }
  const headers = { 'Content-Type': 'application/json' };
  const dedupe = (e) => `${e?.kind || ''}|${e?.text || ''}|${e?.page || ''}`;
  try {
    const listRes = await fetch(`/api/sessions?doc=${encodeURIComponent(LEGACY_GLOBAL_SESSION_DOC)}`);
    if (!listRes.ok) return;
    const list = (await listRes.json()).sessions || [];
    for (const s of list) {
      const sid = String(s.sid || '');
      const r = await fetch(`/api/session?${sessionQuery(LEGACY_GLOBAL_SESSION_DOC, sid)}`);
      if (!r.ok) continue;
      const data = await r.json();
      const entries = (Array.isArray(data.entries) ? data.entries : []).filter((e) => e && e.block !== 'translate');
      if (!entries.length) continue;
      const byFolder = new Map();
      for (const e of entries) {
        const folder = folderOfDoc(e.docId);
        if (!byFolder.has(folder)) byFolder.set(folder, []);
        byFolder.get(folder).push(e);
      }
      for (const [folder, rows] of byFolder) {
        const folderKey = folderKeyOf(folder);
        const targetSid = sid || newSid();
        const cur = await fetch(`/api/session?${sessionQuery(folderKey, targetSid)}`);
        const saved = cur.ok ? await cur.json() : {};
        const existing = new Set((saved.entries || []).map(dedupe));
        const merged = [...(saved.entries || [])];
        for (const e of rows) {
          const key = dedupe(e);
          if (existing.has(key)) continue;
          merged.push(e);
          existing.add(key);
        }
        await fetch(`/api/session?${sessionQuery(folderKey, targetSid)}`, {
          method: 'POST', headers,
          body: JSON.stringify({ ...saved, entries: merged.slice(-180), ops: [], teaching: null, updatedAt: Date.now() }),
        });
      }
    }
    try { localStorage.setItem(GLOBAL_SPLIT_FLAG, '1'); } catch { /* ignore */ }
  } catch { /* 下次启动再试 */ }
}

/** 已有结果直接定位：打开对应结果块 → 滚到那条消息 → 闪一下 */
function focusExistingResult(entry, label = '') {
  if (!entry) return false;
  // 传进来的可能是「会话记录」而不是 addEntry 返回的 entry（记录上没有 .root）：按 __sessionRecord 找回 DOM
  let root = entry.root || null;
  if (!root) {
    const blockId = entry.block === 'translate' ? 'translate' : 'chat';
    // 结果块可能还没挂载（例如一直待在译文面板）：先确保块存在，否则会把「有记录」误判成「没有」
    ensureBlock(blockId);
    const body = state.blockMeta?.[blockId]?.body;
    root = [...(body?.querySelectorAll?.('.msg') || [])].find((node) => node.__sessionRecord === entry) || null;
  }
  if (!root) return false;
  const block = root.closest('.ai-block')?.dataset?.block || 'chat';
  showAiBlock(block);
  // 立即执行一次、再用定时器补一次：无头/后台窗口里 rAF 可能不触发，面板刚切过去布局也要落定
  const apply = () => {
    if (!root.isConnected) return;
    try { root.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch { root.scrollIntoView?.({ block: 'nearest' }); }
    root.classList.remove('result-flash');
    void root.offsetWidth;
    root.classList.add('result-flash');
    clearTimeout(root.__flashTimer);
    root.__flashTimer = setTimeout(() => root.classList.remove('result-flash'), 1600);
  };
  apply();
  setTimeout(apply, 80);
  if (label) toast(tr("「{0}」已在结果区（已定位过去），点「重新生成」才会重跑", label), 'ok', 3000);
  return true;
}

function restoreComposerFallback(question, payload = null) {
  revealPanel('chat');
  const ta = $('#chatInput');
  if (!ta) return;
  const text = String(payload?.inputValue ?? question ?? '').trim();
  ta.value = text;
  ta.style.height = 'auto';
  ta.style.height = `${Math.min(130, ta.scrollHeight)}px`;
  if (payload) {
    state.useFullText = !!payload.useFullText;
    state.useWeb = !!payload.useWeb;
    const textAttachments = (Array.isArray(payload.attachments) ? payload.attachments : [])
      .filter((a) => a?.kind === 'text' && String(a.text || '').trim())
      .map((a) => ({ id: String(a.draftId || '') || uid(), kind: 'text', page: a.from === 'right' ? null : a.page || null,
        text: String(a.text).slice(0, 3000), from: a.from || '' }));
    state.attachments = textAttachments;
    renderAttachments();
    renderScopeMenu();
  }
  updateSendScope();
  saveComposerDraft();
  ta.focus();
}

function restoreRetryCallback(row, entry, priorUser) {
  const payload = row?.retry && typeof row.retry === 'object' ? row.retry : null;
  const fallbackQuestion = String(priorUser?.text || row?.quote || '').replace(/\n\n【截图附件未保存，请重新添加截图】$/, '').slice(0, 6000);
  if (!payload) {
    return () => {
      restoreComposerFallback(fallbackQuestion);
      toast(tr("已恢复问题到输入框；旧会话没有保存可自动重试的范围。"), 'ok', 4200);
    };
  }
  return async () => {
    const chatRetry = (payload.kind || 'chat') === 'chat';
    if (!chatRetry && payload.docId && payload.docId !== state.doc?.docId) {
      toast(tr("这条请求属于另一篇论文，请切回原论文后重试"), 'err', 3200);
      return;
    }
    if (payload.kind === 'translate' || payload.kind === 'explain') {
      const sel = { page: payload.page || null, text: payload.text || '', cleanText: payload.text || '',
        source: payload.source === 'right' ? 'right' : '' };
      if (!sel.cleanText) { restoreComposerFallback(fallbackQuestion); return; }
      if (payload.kind === 'translate') doTranslate({ ...sel, ...translationGeometry(payload), parts: payload.segments }, { targetLang: payload.targetLang || '', force: true });
      else doExplain(sel);
      return;
    }
    if (payload.kind === 'translate-shot') {
      retryTranslateShot(payload);
      return;
    }
    if (payload.kind === 'translate-text') {
      // 文本输入翻译：原文存在 payload 里，直接原样再翻一次
      doTranslateText({ text: payload.text || '', targetLang: translationTarget(payload.targetLang, '中文'),
        segments: payload.segments || [], force: true, inCard: !$('#translationCard').classList.contains('hidden') });
      return;
    }
    if (payload.kind === 'operation') {
      runOperation(payload.opId, { force: true, block: payload.block || 'chat', retryEntry: entry });
      return;
    }
    if (payload.kind === 'teaching') {
      runTeaching(payload.opId, {
        force: true, retryEntry: entry,
        ask: payload.ask || '', extraUser: payload.extraUser || '',
        teaching: payload.teaching || null,
      });
      return;
    }
    const rawAttachments = Array.isArray(payload.attachments) ? payload.attachments : [];
    /** 截图附件单独存：有 id 的可以取回原图；只有 screenshot 标记的老会话才真的丢了 */
    const imageRows = rawAttachments.filter((a) => a?.kind === 'image' || a?.screenshot);
    const recoverable = imageRows.filter((a) => validAttachmentId(a?.id));
    const lostShots = imageRows.length > recoverable.length;
    const docId = Object.prototype.hasOwnProperty.call(payload, 'docId') ? payload.docId || null : state.doc?.docId || null;
    const sid = activeSidFor(docId);
    const sessionOwner = captureSessionOwner();
    const openSeq = state.openSeq;
    const retryOwner = composerOwner;
    const retryRevision = composerRevision;
    const retryDraft = captureRetryDraft(entry, docId);
    let imageAttachments = [];
    if (recoverable.length) {
      const urls = await Promise.all(recoverable.map((a) => fetchAttachmentDataUrl(a.id,
        payload.attachmentDoc || docId || sessionOwner.scope,
        typeof payload.attachmentSid === 'string' ? payload.attachmentSid : sid)));
      if (!sessionOwnerCurrent(sessionOwner)) return;
      if (urls.some((u) => !u)) {
        if (retryOwner !== composerOwner || retryRevision !== composerRevision) {
          toast(tr("截图文件已不在；已保留当前草稿，请重新添加截图后发送"), 'err', 4200);
          return;
        }
        // 图片文件被清掉了（比如另一个会话清空时 GC 掉了）：退回「重新添加」的老路
        restoreComposerFallback(payload.question || fallbackQuestion, payload);
        toast(tr("截图文件已不在，问题和文字附件已恢复；请重新添加截图后再发送。"), 'ok', 5200);
        return;
      }
      imageAttachments = recoverable.map((a, i) => ({
        id: String(a.draftId || '') || uid(), kind: 'image', page: a.page || null, dataUrl: urls[i],
        w: Number(a.w) || 0, h: Number(a.h) || 0,
        label: String(a.label || tr("截图")).slice(0, 120), ref: a.id,
      }));
    }
    if (lostShots && !imageAttachments.length) {
      restoreComposerFallback(payload.question || fallbackQuestion, payload);
      toast(tr("问题和文字附件已恢复；截图未保存，请重新添加截图后再发送。"), 'ok', 5200);
      return;
    }
    const attachments = [
      ...rawAttachments
        .filter((a) => a?.kind === 'text' && String(a.text || '').trim())
        .map((a) => ({ id: String(a.draftId || '') || uid(), kind: 'text', page: a.from === 'right' ? null : a.page || null,
          text: String(a.text).slice(0, 3000), from: a.from || '' })),
      ...imageAttachments,
    ];
    const pending = {
      inputValue: String(payload.inputValue ?? payload.question ?? ''),
      question: String(payload.question || fallbackQuestion || tr("请解释我加进来的这段内容。")),
      previousDiscovery: paperSearchContext(payload.previousDiscovery) || previousPaperDiscovery(row.id),
      attachments,
      quoteText: String(payload.quoteText || attachments.map((a) => (a.page ? tr("[第{0}页] ", a.page) : '') + (a.text || '')).join('\n\n')),
      firstPage: payload.firstPage || attachments[0]?.page || entry.root.dataset.page || null,
      pageRole: ['selection', 'explicit', 'topic', 'screen'].includes(payload.pageRole) ? payload.pageRole : null,
      selectionSource: payload.selectionSource === 'right' ? 'right' : '',
      docId,
      docTitle: payload.docTitle || (docId && state.doc?.docId === docId ? state.doc.name : ''),
      docPath: payload.docPath || payload.reading?.focus?.document?.path || (docId && state.doc?.docId === docId ? state.doc.path : '') || '',
      composerOwner: payload.composerOwner || currentComposerOwner('chat'),
      sessionOwner,
      attachmentDoc: payload.attachmentDoc || docId || sessionOwner.scope,
      attachmentSid: typeof payload.attachmentSid === 'string' ? payload.attachmentSid : sid,
      history: snapshotHistory(payload.history || state.history),
      reading: snapshotReadingRequest(payload.reading),
      openSeq, sid,
      useFullText: !!payload.useFullText,
      useWeb: !!payload.useWeb,
      scopeRange: payload.scopeRange || Object.values(SCOPE_RANGES).find((r) => r.full === !!payload.useFullText && r.web === !!payload.useWeb)?.key,
      entry,
      userEntry: null,
    };
    if (!ensureReady()) {
      if (retryOwner !== composerOwner || retryRevision !== composerRevision) return;
      restoreComposerFallback(pending.question, payload);
      toast(tr("已恢复问题；先配置模型接口，再点发送。"), 'ok', 4200);
      return;
    }
    send(pending, retryDraft);
  };
}

async function restoreSession(docId, { only = 'all', skipReplayIfSame = false, canApply = null } = {}) {
  docId = String(docId || '');
  if (!hasChatScope()) return;
  if (!docId) {
    if (only === 'translate') return;
    only = 'chat';
  }
  const owner = captureSessionOwner();
  if (owner.docId !== docId) return;
  const current = () => sessionOwnerCurrent(owner) && (!canApply || canApply());
  if (only !== 'translate' && sessionMutationPending(chatOwnerKey(owner.scope, owner.sid))) return;
  if (!canApply && only !== 'translate' && mountChatSession(sessionScopeKey(), activeSidFor(docId))) {
    if (only === 'chat') return;
    only = 'translate';
  }
  try {
    // B 线 P3：首次打开旧数据 → 懒迁移（旧按文档会话 → 全局问答 + 文档译文，复制不删）
    if (!canApply && docId && !agentSessionOverride) await migrateLegacySession(docId);
    if (!current()) return;
    const { sid, scope } = owner;
    const memoryVersion = sessionMemoryVersions.get(sessionMemoryKey(scope, sid));
    // 当前文件夹的问答会话 + 本文档译文伪会话（文档级）
    const [chatRes, translateRes] = await Promise.all([
      fetch(`/api/session?${sessionQuery(scope, sid)}`),
      docId && only !== 'chat' ? fetch(`/api/session?${sessionQuery(docId, TRANSLATE_SID)}`) : Promise.resolve(null),
    ]);
    if (!chatRes.ok) throw new Error(`HTTP ${chatRes.status}`);
    const savedChat = await chatRes.json();
    const savedTranslate = translateRes?.ok ? await translateRes.json() : {};
    if (!current()) return;
    if (savedChat.deleted) { retireDeletedConversation(scope, sid); return; }
    if (only !== 'translate' && memoryVersion === sessionMemoryVersions.get(sessionMemoryKey(scope, sid))) {
      loadSessionMemories(scope, sid, savedChat.memories);
    }
    if (savedChat.draftOwner && only !== 'translate') {
      registerMovedSessionDraft(scope, sid, savedChat.draftOwner);
      activateComposerDraft('chat');
    }
    const keepChat = only === 'translate';
    // 只恢复问答时，译文 DOM 保留，记录对象也必须保持同一份，否则续译只更新旧 DOM。
    const keepTranslate = only === 'chat';
    const chatEntries = keepChat ? state.sessionEntries.filter((e) => e?.block !== 'translate')
      : (Array.isArray(savedChat.entries) ? savedChat.entries.filter(row => row?.block !== 'translate') : []);
    const translateEntries = keepTranslate ? state.sessionEntries.filter((e) => e?.block === 'translate')
      : (Array.isArray(savedTranslate.entries) ? savedTranslate.entries : []);
    // Older stores can contain repeated copies of the same ID after an
    // accidental chat restore. The last version owns that translation.
    const translationsById = new Map();
    for (const row of translateEntries) {
      if (row && (!row.block || row.block === 'translate') && !translationDeletions.get(docId)?.has(row.id)) {
        translationsById.set(row.id || row, row);
      }
    }
    const combined = [...chatEntries, ...translationsById.values()];
    // 远端同步先取齐附件，再一次性替换视图。附件加载期间可能开始新一轮发送。
    const remoteThumbs = new Map();
    {
      if (!current()) return;
      await Promise.all(combined.slice(-90).map(async (row) => {
        const refs = Array.isArray(row?.shots) ? row.shots.slice(0, 6) : [];
        if (!refs?.length || (only === 'chat' && row.block !== 'chat')
          || (only === 'translate' && row.block !== 'translate')) return;
        const origin = row?.retry?.kind === 'translate-shot' ? row.retry : null;
        remoteThumbs.set(row, await hydrateShotThumbs(refs,
          origin?.docId || row?.retry?.attachmentDoc || row?.attachmentDoc || row?.retry?.docId || row?.docId || docId || scope,
          typeof origin?.sid === 'string' ? origin.sid
            : typeof row?.retry?.attachmentSid === 'string' ? row.retry.attachmentSid
              : typeof row?.attachmentSid === 'string' ? row.attachmentSid : sid));
      }));
      if (!current()) return;
    }
    /* 会话内容变过（换过会话 / 迁移）→ 让所有停放视图失效，否则热切回会挂回旧 DOM。 */
    const sig = chatSigOf(sid, chatEntries);
    /* 同一段会话、聊天 DOM 也已经是它（同一文件夹/全局共用换论文）：完全不用重放，
       连 chatVersion 都不动 —— 否则每切一次标签就把所有热切换停放视图作废，右栏全量重渲染。 */
    const sameLoaded = !!globalChatSig && sig === globalChatSig;
    const sameDom = !!chatDomSig && chatDomSig === sig;
    const replayChat = only === 'chat'
      ? !(skipReplayIfSame && sameLoaded && sameDom)
      : (only !== 'translate' && chatDomSig !== sig);
    const bumpChatVersion = only === 'chat'
      ? !(skipReplayIfSame && sameLoaded && sameDom)
      : !!globalChatSig && sig !== globalChatSig;
    if (!keepChat) {
      if (bumpChatVersion) chatVersion += 1;
      globalChatSig = sig;
    }
    /* 问答块是全局共用的：切换论文时**不重绘**它。只有两种情况才重放问答：
       ① 换会话（only='chat'）：会话内容换了；② 聊天 DOM 和磁盘上的全局会话对不上（首次打开/迁移过）。
       译文块永远是按文档的：换论文时清空后重放，换会话时原样保留。 */
    // P0 会话选择卡片：only='translate' 时只恢复文档级译文，问答留到用户选了会话/开始新会话再重放
    if (replayChat) clearChatBlock();
    if (only !== 'chat') clearTranslateBlock();
    // 换会话（only='chat'）只重放问答：译文 DOM 没被清，不能再插一遍（下面重放循环按 only 过滤）。
    // 但译文条目必须留在内存与文件缓存里，否则下一次保存会把文档级译文（__translate）覆盖成空。
    state._fileEntries = combined;
    state._fileDocId = docId;
    // 保留未重放消息的记录对象，现有 DOM 上的重试回调仍引用它们。
    const liveChat = canApply && !replayChat && !keepChat
      ? new Map(state.sessionEntries.filter((row) => row?.id && row.block === 'chat').map((row) => [row.id, row]))
      : null;
    state.sessionEntries = combined.slice(-90).map((row) => row?.block === 'chat' ? liveChat?.get(row.id) || row : row);
    if (!keepChat) {
      state.history = restoreReadingHistory(savedChat.history, state.sessionEntries);
      // 会话滚动摘要：老会话没有这个字段，按「没有摘要」处理
      state.sessionSummary = typeof savedChat.summary === 'string' ? savedChat.summary.slice(0, 2000) : '';
      state.summaryCovered = Math.max(0, Math.min(Number(savedChat.summaryCovered) || 0, state.history.length));
      // 旧版本提示词生成的摘要不复用（版本升级 → 等下一次自动重算）
      if (savedChat.summary && savedChat.summaryPrompt && savedChat.summaryPrompt !== PROMPT_SYSTEM_VERSION) {
        state.sessionSummary = '';
        state.summaryCovered = 0;
      }
      state.opsDone = {};
      state.opsDoc = docId;
      // 「带我一步步读」的进度随全局会话存盘（状态自带 docId，切换文档时按当前文档过滤）
      state.teaching = { walk: null, current: null };
      const savedWalk = savedChat?.teaching?.walk;
      if (savedWalk && savedWalk.docId === docId && (savedWalk.sid || '') === sid) {
        state.teaching.walk = {
          docId, sid, step: Number(savedWalk.step) || 1, routeCount: savedWalk.routeCount || null,
          updatedAt: savedWalk.updatedAt || nowISO(),
          messages: (Array.isArray(savedWalk.messages) ? savedWalk.messages : []).slice(-16)
            .map((m) => ({ role: m?.role === 'assistant' ? 'assistant' : 'user', content: String(m?.content || '').slice(0, 12000) })),
        };
      }
      /* AI 功能记录跟着文件夹会话走：先清空内存缓存，再装回这个会话里的记录（兼容旧 id 格式） */
      state.opsCache.clear();
      state.opsDone = {};
      for (const op of Array.isArray(savedChat.ops) ? savedChat.ops : []) {
        if (!op?.id || typeof op.text !== 'string') continue;
        const key = String(op.id).includes(':') ? String(op.id) : `${docId}:${op.id}`;
        state.opsCache.set(key, { text: op.text.slice(0, 12000), at: op.at || Date.now(), page: op.page || null });
        if (key.startsWith(`${docId}:`)) {
          const [opId, language = 'zh-CN'] = key.slice(docId.length + 1).split(':');
          if (language === responseLanguage()) state.opsDone[opId] = true;
        }
      }
    }
    for (let rowIndex = 0; rowIndex < state.sessionEntries.length; rowIndex += 1) {
      let row = state.sessionEntries[rowIndex];
      if (!row || typeof row !== 'object') continue;
      /**
       * 换会话时（`only: 'chat'`）只重放问答：译文那一块的 DOM 没被清，再插一遍就会重复。
       * 换论文时：译文块清空后重放；问答块只在「聊天 DOM 与全局会话对不上」时才重放（否则保留 DOM 不重绘）。
       */
      if (only === 'chat' && row.block !== 'chat') continue;
      if (keepChat && row.block !== 'translate') continue;
      if (row.block === 'chat' && !replayChat) continue;
      const remoteHydrated = remoteThumbs.get(row);
      const safeBlock = AI_BLOCKS.some((b) => b.id === row.block) ? row.block : 'chat';
      // 右栏按需创建：恢复历史不能因为默认 hidden 就访问不存在的 blockMeta。
      ensureBlock(safeBlock);
      if (row.block !== safeBlock) {
        row = { ...row, block: safeBlock };
        state.sessionEntries[rowIndex] = row;
      }
      /**
       * 截图附件单独存：会话里只记了 id，这里按 id 把原图取回来（本机 HTTP）再渲染；
       * 取不到（图片被清掉 / 老会话没有 id）才退回原来的「截图附件未保存」提示。
       */
      const shotRefs = (Array.isArray(row.shots) ? row.shots : []).slice(0, 6);
      let thumbs = [];
      let shotsLost = false;
      if (row.screenshot || shotRefs.length) {
        if (shotRefs.length) {
          const origin = row?.retry?.kind === 'translate-shot' ? row.retry : null;
          const hydrated = remoteHydrated || { thumbs: [], missing: true };
          thumbs = hydrated.thumbs;
          shotsLost = hydrated.missing;
        } else {
          shotsLost = true;   // 老会话：只存了「有过截图」的标记，没有图片本体
        }
      }
      const text = `${String(row.text || '').slice(0, 48000)}${shotsLost ? tr("\n\n【截图附件未保存，请重新添加截图】") : ''}`;
      const entry = addEntry({ ...row, text, thumbs, restore: true });
      entry.root.__sessionRecord = row;
      renderEntryPaperDiscovery(entry);
      if (row.block === 'chat' && row.kind !== 'user' && row.docPath) {
        setChatEntrySource(entry, { docId: row.docId, path: row.docPath, name: row.docPath.split('/').at(-1) }, row.page);
      }
      // 截图翻译条目：恢复后也要让失败/停止时的「重试截图翻译」按钮可见
      // （译文块默认隐藏 .acts，只靠这个类打开 override，见 style.css）
      if (row.retry && row.retry.kind === 'translate-shot') entry.root.classList.add('msg-shot-translate');
      const priorUser = [...state.sessionEntries.slice(0, rowIndex)].reverse().find((x) => x?.kind === 'user');
      // 恢复出来的回答也要能存笔记：标题默认用上一条用户消息（重放时补上 __question）
      if (row.kind !== 'user' && priorUser) entry.root.__question = String(priorUser.text || '').slice(0, 600);
      if (row.codex) {
        if (row.status === 'complete') finishEntry(entry, text, { status: 'complete', sources: row.sources, basis: row.basis,
          restore: true, retryLabel: tr('继续会话'), onRetry: () => { $('#chatInput').focus(); } });
        restoreCodexTask(entry, row);
        continue;
      }
      const retry = restoreRetryCallback(row, entry, priorUser);
      // 用户口径：恢复出来的回答下面也要有「重新生成」按钮（只要有当时的请求记录）
      const canRegenerate = row.kind !== 'user'
        && row.retry && typeof row.retry === 'object';
      if (row.kind !== 'user' && row.status !== 'failed' && row.status !== 'pending'
        && (row.text || row.status === 'stopped' || row.status === 'complete')) finishEntry(entry, row.text || '', {
        page: row.page, sources: row.sources, meta: row.meta, basis: row.basis,
        status: row.status === 'stopped' ? 'stopped' : 'complete',
        onRetry: (row.status === 'stopped' || (row.status === 'complete' && canRegenerate)) ? retry : null,
        retryLabel: row.block === 'translate' ? tr("重新翻译") : tr("重新生成"), restore: true,
      });
      else if (row.kind !== 'user' && row.status === 'failed') {
        if (row.block === 'translate') {
          renderTranslationInterruption(entry, { text, onRetry: retry });
          continue;
        }
        if (!row.text) entry.body.textContent = tr("上次生成未完成。问题和附件保留在请求中，可以重试。");
        entry.root.classList.toggle('err', !row.text);
        entry.acts.replaceChildren(el('button', { text: tr("重试这次发送"), onclick: retry }));
        entry.acts.classList.remove('hidden');
        entry.root.append(el('div', { class: 'entry-meta failed', text: tr("上次生成中断{0} · 问题和附件仍保留在请求里", row.text ? tr(" · 已保留收到的内容") : '') }));
      } else if (row.kind !== 'user' && row.status === 'pending') {
        if (row.block === 'translate') {
          renderTranslationInterruption(entry, { text, waiting: !!canApply, onRetry: canApply ? null : retry });
          continue;
        }
        entry.body.textContent = canApply ? tr("正在等待另一窗口的回答…") : tr("上次回答尚未完成。");
        if (canApply) continue;
        entry.acts.replaceChildren(el('button', { text: tr("恢复并重试"), onclick: retry }));
        entry.acts.classList.remove('hidden');
        entry.root.append(el('div', { class: 'entry-meta stopped', text: tr("未完成 · 点「恢复并重试」继续") }));
      }
      // 教学类条目：补回「继续下一步 / 讲第 N 项 / 这个我懂了」等按钮
      if (row.kind !== 'user' && row.status !== 'pending' && row.status !== 'failed') restoreTeachingEntry(entry, row);
    }
    // 问答 DOM 已与磁盘上的全局会话对齐，记下指纹：下次切论文时不需要再重放
    if (replayChat) chatDomSig = sig;
    if (!keepChat) parkChatSession({ allowEmpty: true });
    refreshChatJobState();
    // AI 自动标题：只有「服务端自动标题」（首条问题）才升级；手动改名（user）绝不覆盖
    if (!canApply && String(savedChat.titleSource || 'auto') === 'auto') scheduleSessionTitle();
  } catch (e) { if (current()) toast(tr("读取当前论文会话失败：{0}", e.message), 'err', 5000); }
}

/** 当前会话里有没有「问答」内容（只剩译文条目不算）：空会话不落盘，避免列表被空会话刷屏 */
function sessionHasChatContent() {
  return state.sessionEntries.some((e) => e && (e.block || 'chat') !== 'translate');
}

/* ── 会话系统 P0 适配层：把 app.js 内部的会话动作包装成 sessions.js 需要的 ctx ──
   sessions.js 只管列表/会话头/历史面板/选择卡片这些「一等公民」界面；
   真正的会话读写、AI 区渲染、忙闲守卫仍由 app.js 负责，避免循环 import。 */
function sessionsContext() {
  return {
    isBusy: () => !!state.busy || conversationMoveBusy,
    canSwitchWhileBusy: () => !conversationMoveBusy && !!chatJobs.get(displayedChatKey),
    hasLiveConversation: () => chatViews.has(currentChatKey()),
    hasDoc: () => hasChatScope(),
    doc: () => (state.doc ? { docId: state.doc.docId, name: state.doc.name } : null),
    currentSid: () => activeSidFor(state.doc?.docId || ''),
    folderPath: () => sessionFolderPath(),
    folderKey: () => folderKeyOf(sessionFolderPath()),
    scopeKey: () => sessionScopeKey(),
    scopeMode: () => effectiveSessionScopeMode(),
    isAgentWorkspace: () => agentWorkspaceView === 'full',
    onOpenHistory: () => agentWorkspace?.closePapers(),
    // 历史行里的 fileKey 是服务端规范化后的键（全局 default → default-<hash>）：
    // sessions.js 用它在两种排列下判断「这一行是不是当前归属的副本」
    isScopeFileKey: (fk) => isScopeFileKey(fk),
    // sessions.js 用：这次打开文档是不是「真正进文件夹」；是不是「用户指定了要打开的会话」
    consumeFolderEntry: () => { const v = folderEntryPending; folderEntryPending = false; return v; },
    consumeSessionOpen: () => { const v = pendingSessionOpen; pendingSessionOpen = false; return v; },
    folderKeyOf: (path) => folderKeyOf(path),
    folderDisplayName: (path) => folderDisplayName(path),
    papers: () => state.papers || [],
    folders: () => state.folders || [],
    describeSessionScope,
    moveSession: moveConversation,
    currentSessionMeta: () => ({ fileKey: sessionScopeKey(), sid: activeSidFor(state.doc?.docId),
      count: state.sessionEntries.filter(e => e?.block === 'chat').length,
      title: $('#sessLabel')?.textContent || '', folderPath: sessionStorageFolderPath() }),
    toast,
    createReadingWelcome,
    adoptList: (rows) => {
      sessionStore.list = rows;
      if (agentWorkspaceView === 'full') updateAgentRecentSessions();
    },
    showChatAndRender: () => { showAiBlock('chat'); renderAiArea(); },
    renderAi: () => renderAiArea(),
    continueSession: async (sid, opts) => { await switchSession(sid, opts || {}); setAgentLanding(false); },
    openSessionFromHistory: async (row, opts) => { await openSessionFromHistory(row, opts || {}); setAgentLanding(false); },
    startNewSession: async (opts) => { await newSession(opts || {}); },
    deleteSession: (sid, scope) => deleteSession(sid, { confirm: false, scope }),
    clearCurrentSession: () => clearCurrentSession({ confirm: false }),
    saveNow: () => saveSessionNow(),
    // 会话头/历史面板里的「会话设置」按钮：直接打开设置里的「会话」分类
    openSessionSettings: async () => { await openSettings(); showSettingsPane('session'); },
    paperMemoryOff: () => isPaperMemoryOff(state.doc?.docId || ''),
    togglePaperMemory: () => togglePaperMemory(),
    restoreChatOnly: () => restoreChatOnly(),
    // 同一段会话跟着换论文（folder / global 模式）：聊天 DOM 已一致时不重放，
    // 避免 chatVersion 失效丢掉其它论文的停放视图（右栏每次切标签都整块重渲染）。
    followCurrentSession: () => followCurrentSession(),
  };
}

/** 选择卡片 →「继续上次」/切回同 sid 时只重放问答（译文已经在文档打开时恢复过了） */
async function restoreChatOnly() {
  if (!hasChatScope()) return;
  await restoreSession(state.doc?.docId || '', { only: 'chat' });
  renderSessionBar();
  updateSendScope();
  loadPaperMemory();
}

/** 换论文但归属模式决定「还是同一段会话」时调用：内容一致就只对齐内存，不动 DOM/聊天版本 */
async function followCurrentSession() {
  if (!hasChatScope()) return;
  await restoreSession(state.doc?.docId || '', { only: 'chat', skipReplayIfSame: true });
  renderSessionBar();
  updateSendScope();
  loadPaperMemory();
}

async function clearCurrentSession({ confirm: askConfirm = true } = {}) {
  const owner = captureSessionOwner();
  if (!await allowEdit(tr("问答"))) return;
  if (!hasChatScope() || !sessionOwnerCurrent(owner)) return;
  if (askConfirm && !confirm(tr("清空「{0}」的对话和 AI 结果？", agentSessionOverride === 'global' ? tr("全局助手") : state.doc?.name || tr("会话")))) return;
  closeSessionMenu();
  persistSession.cancel?.();
  await discardChatSession(owner.scope, owner.sid);
  if (sessionOwnerCurrent(owner)) {
  // 只清问答；译文条目留在内存里（文档级，不属于任何会话），下次保存不会被覆盖成空
  state.sessionEntries = state.sessionEntries.filter((e) => e && e.block === 'translate');
  state.history = [];
  state.sessionSummary = '';
  state.summaryCovered = 0;
  // 清空会话 = 清掉问答 + 这个会话里的 AI 功能记录（译文不动）
  resetFolderAiRecords();
  resetTeachingState();
  // 只清问答；译文属于文档级（__translate），DOM 和文件都不动
  clearChatBlock();
  chatVersion += 1;                 // 全局会话被清空：作废所有停放视图
  globalChatSig = '';
  }
  try {
    // 只清全局问答会话；本文档译文（__translate）不动
    const r = await sessionWrites.enqueue(chatOwnerKey(owner.scope, owner.sid), () => fetch(`/api/session?${sessionQuery(owner.scope, owner.sid)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ entries: [], history: [], ops: [], teaching: null, summary: '', summaryCovered: 0, updatedAt: Date.now() }) }));
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    toast(tr("当前论文会话已清空"), 'ok');
    if (sessionOwnerCurrent(owner)) { loadPaperMemory(); sessionsOnSessionChanged({ refresh: false }); }
  } catch (e) { toast(tr("清空失败：{0}", e.message), 'err', 10000); }
  finally { finishChatSessionDiscard(owner.scope, owner.sid); }
}


/** 正在显示的会话（只在 store 里活；关掉就没了） */
const sessionStore = { open: false, list: [], busySid: null };

const refreshConversationList = debounce(async () => {
  await sessionsOnSessionChanged({ refresh: true });
  updateAgentRecentSessions();
}, 120);
function refreshSavedConversationList(scope, sid, { completed = false } = {}) {
  const ownerKey = scopeDocIdOf(scope);
  if (!hasChatScope() || (agentWorkspaceView !== 'full' && ownerKey !== scopeDocIdOf(sessionScopeKey()))) return;
  // Publish a newly saved conversation locally as well as to other windows.
  // Only metadata is refreshed: streaming nodes and the selected draft stay put.
  if (completed || !sessionsGetList().some(row => row.sid === sid && scopeDocIdOf(row.fileKey) === ownerKey)) refreshConversationList();
}

function closeSessionMenu() {
  sessionStore.open = false;
  const menu = $('#sessionMenu');
  if (menu) { menu.classList.add('hidden'); menu.replaceChildren(); }
  $('#sessBtn')?.setAttribute('aria-expanded', 'false');
}

/** 拉这篇论文的会话列表（只取元信息，不取正文） */
async function loadSessionList() {
  if (!hasChatScope()) return [];
  const owner = captureSessionOwner();
  try {
    const r = await fetch(`/api/sessions?${new URLSearchParams({ doc: owner.scope, scope: 'folder', limit: '500' })}`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const rows = (await r.json()).sessions || [];
    if (!sessionOwnerCurrent(owner)) return [];
    sessionStore.list = rows;
  } catch { if (sessionOwnerCurrent(owner)) sessionStore.list = []; }
  if (agentWorkspaceView === 'full') updateAgentRecentSessions();
  return sessionStore.list;
}

/** 会话菜单标题：按「会话归属方式」说清楚这段会话属于谁 */
function sessionListHeadText() {
  const mode = effectiveSessionScopeMode();
  if (mode === 'global') return tr("全部论文共用的会话");
  if (mode === 'paper') return tr("「{0}」的会话", state.doc?.name || '');
  return tr("「{0}」的会话", folderDisplayName(sessionFolderPath()));
}

/** 画会话菜单：一行一个会话（标题 + 条数 + 时间），底部是「新建会话」 */
function renderSessionMenu() {
  const menu = $('#sessionMenu');
  if (!menu) return;
  const cur = activeSidFor(state.doc?.docId || '');
  const rel = (ts) => {
    const min = Math.floor((Date.now() - (Number(ts) || 0)) / 60000);
    if (!Number.isFinite(min) || min < 1) return tr("刚看过");
    if (min < 60) return tr("{0} 分钟前", min);
    const h = Math.floor(min / 60);
    return h < 24 ? tr("{0} 小时前", h) : tr("{0} 天前", Math.floor(h / 24));
  };
  const rows = sessionStore.list.map((s) => {
    const on = (s.sid || '') === cur;
    const label = s.title || (s.count ? tr("（无标题会话）") : tr("新会话"));
    const row = el('div', { class: `sess-row${on ? ' on' : ''}` },
      el('button', {
        type: 'button', class: 'sess-go', title: label,
        onclick: () => switchSession(s.sid || ''),
      },
      el('span', { class: 'sess-title', text: label }),
      // 条数与时间放在标题下面一行：菜单里要能一眼看出哪条是刚才在聊的
      el('span', { class: 'sess-meta', text: [s.count ? tr("{0} 条", s.count) : '', rel(s.ts)].filter(Boolean).join(' · ') })),
      el('button', {
        type: 'button', class: 'sess-del',
        title: tr("删除这个会话（不影响论文和笔记）"),
        'aria-label': tr("删除会话「{0}」", label),
        onclick: (e) => { e.stopPropagation(); deleteSession(s.sid || ''); },
      }, iconEl('close', { size: 14 })));
    return row;
  });
  if (!rows.length) rows.push(el('div', { class: 'sess-empty', text: tr("还没有会话") }));
  menu.replaceChildren(
    el('div', { class: 'sess-head', text: sessionListHeadText() }),
    ...rows,
    el('button', {
      type: 'button', class: 'sess-mem',
      text: isPaperMemoryOff(state.doc?.docId || '') ? tr("本篇对话记忆：已关闭（点开启）") : tr("本篇对话记忆：开（点关闭）"),
      title: tr("新会话是否参考这篇论文之前会话的摘要；不影响各会话自己的历史"),
      onclick: () => togglePaperMemory(),
    }),
    el('button', {
      type: 'button', class: 'sess-clear', text: tr("清空当前会话"),
      onclick: () => clearCurrentSession(),
    }),
    el('button', {
      type: 'button', class: 'sess-new', text: tr("新建会话"),
      onclick: () => newSession(),
    }),
  );
}

/** 切换「本篇对话记忆」开关（只影响注入，不删任何会话） */
function togglePaperMemory() {
  const docId = state.doc?.docId;
  if (!docId) return;
  const off = !isPaperMemoryOff(docId);
  setPaperMemoryOff(docId, off);
  renderSessionMenu();
  if (off) {
    state.paperMemory = '';
    toast(tr("已关闭：新会话不再参考本篇之前的讨论"), 'ok', 2200);
  } else {
    loadPaperMemory().then(() => toast(tr("已开启：新会话会参考本篇之前的讨论"), 'ok', 2200));
  }
}

async function toggleSessionMenu() {
  const menu = $('#sessionMenu');
  if (!menu) return;
  if (sessionStore.open) { closeSessionMenu(); return; }
  sessionStore.open = true;
  menu.classList.remove('hidden');
  $('#sessBtn')?.setAttribute('aria-expanded', 'true');
  menu.replaceChildren(el('div', { class: 'sess-empty', text: tr("读取中…") }));
  await loadSessionList();
  if (sessionStore.open) renderSessionMenu();
}

/** 把当前会话存盘后，切到另一个 sid（空串 = 老的单会话文件）
 *  force=true：选择卡片里点「继续上次」时即使 sid 相同也要重新重放问答 */
async function switchSession(sid, { force = false, storageOwner = null } = {}) {
  if (conversationMoveBusy) return;
  if (!hasChatScope()) return;
  if (state.busy && !chatJobs.has(displayedChatKey)) {
    toast(tr("正在生成中，先等它跑完或点停止再切换会话"), 'err', 3200);
    return;
  }
  sessionNavigationSeq += 1;
  const owner = captureSessionOwner();
  const docId = state.doc?.docId || '';
  const targetScope = storageOwner?.scope || sessionScopeKey();
  const targetKey = chatOwnerKey(targetScope, sid);
  if (currentChatKey() === targetKey && (chatViews.has(targetKey) || (!force && displayedChatKey === targetKey))) {
    if (chatViews.has(currentChatKey())) mountChatSession();
    closeSessionMenu(); renderSessionBar(); return;
  }
  // force=true 来自「进文件夹选择卡片」：此时问答根本还没从磁盘装回来，
  // 先 saveSessionNow 会把当前空条目写进目标会话（实测会清空！）——必须跳过。
  // 空会话（只有译文条目）也不存，避免新建后没说话就留下一堆空会话文件。
  if ((!force || chatViews.has(displayedChatKey)) && sessionHasChatContent()) {
    persistSession.cancel?.();
    try { if (sessionSaveInFlight) await sessionSaveInFlight; if (!sessionOwnerCurrent(owner)) return; await saveSessionNow(); } catch { /* 存不下也允许切 */ }
  }
  if (!sessionOwnerCurrent(owner)) return;
  // Forced startup/entry restoration has not loaded this conversation yet.
  // Do not cache that empty placeholder over the session we are about to read.
  if (!force || displayedChatKey !== targetKey || chatViews.has(displayedChatKey)) parkChatSession();
  if (storageOwner || historySessionOwners.has(activeSessionSlot(docId))) {
    selectSessionOwner(docId, sid, storageOwner || historySessionOwners.get(activeSessionSlot(docId)));
  } else {
    setActiveSidFor(docId, sid || '');
  }
  setSessionMemoryContext();
  activateComposerDraft('chat');
  displayedChatKey = currentChatKey();
  refreshChatJobState();
  clearChatBlock();                 // 会话只管问答，译文留着
  chatVersion += 1;                 // 换了会话 = 全局会话内容变了：作废所有停放视图（否则切回旧标签还是旧会话）
  // 译文条目留在内存里：切会话后还会保存，不能因为换会话把文档级译文覆盖成空
  state.sessionEntries = state.sessionEntries.filter((e) => e && e.block === 'translate');
  state.history = [];
  state.sessionSummary = '';
  state.summaryCovered = 0;
  resetFolderAiRecords();
  const targetOwner = captureSessionOwner();
  await restoreSession(docId, { only: 'chat' });
  if (!sessionOwnerCurrent(targetOwner)) return;
  loadPaperMemory();
  closeSessionMenu();
  renderSessionBar();
  updateSendScope();
  toast(tr("已切换会话"), 'ok', 1600);
  const known = sessionsGetList().some(r => r.sid === sid && isScopeFileKey(r.fileKey));
  await sessionsOnSessionChanged({ refresh: !known || owner.scope !== targetScope });
}

function selectSessionOwner(docId, sid, owner) {
  if (scopeDocIdOf(owner.scope) === scopeDocIdOf(workspaceSessionScopeKey(docId))) {
    setActiveSidFor(docId, sid);
  } else {
    historySessionOwners.set(activeSessionSlot(docId), { ...owner, sid });
  }
}

/** 全屏工作区原地打开历史；阅读区按论文分组或会话引用切换 PDF。 */
async function openSessionFromHistory(row, { force = false, docIdHint = '' } = {}) {
  if (!row || !hasChatScope()) return;
  if (state.busy && !chatJobs.has(displayedChatKey)) {
    toast(tr("正在生成中，先等它跑完或点停止再切换会话"), 'err', 3200);
    return;
  }
  const sid = String(row.sid || '');
  const fileKey = row.fileKey || sessionScopeKey();
  const scope = scopeDocIdOf(fileKey) === scopeDocIdOf('default') ? 'default' : fileKey;
  const storage = describeSessionScope(row);
  const folder = storage.folderPath ?? String(row.folderPath || '');
  const ids = Array.isArray(row.docIds) ? row.docIds.map(String).filter(Boolean) : [];
  const currentId = state.doc?.docId || '';
  const hintId = String(docIdHint || '');
  const stay = agentWorkspaceView === 'full' || effectiveSessionScopeMode() === 'global' || storage.mode === 'global'
    || isScopeFileKey(scope) || ids.includes(currentId) || hintId === currentId;
  const paper = stay ? null : [hintId, ...ids, storage.docId]
    .map(id => state.papers.find(item => item.docId === id)).find(Boolean);
  if (paper && paper.docId !== currentId) {
    pendingSessionOpen = true;
    try { await openDoc(paper); }
    finally { pendingSessionOpen = false; }
    if (state.doc?.docId !== paper.docId || state.viewerDocId !== paper.docId) return;
  }
  sessionsHideEntryCard();
  const readingId = state.doc?.docId || '';
  const paperId = storage.docId || (folderOfDoc(readingId) === folder && readingId) || ids[0] || '';
  try {
    await switchSession(sid, { force: force || !chatViews.has(chatOwnerKey(scope, sid)),
      storageOwner: { scope, folder, paperId } });
  } catch {
    toast(tr("这段会话读取失败（文件可能已被删除），历史列表已刷新"), 'err', 3800);
    await loadSessionList().catch(() => {});
  }
}

/** 新建一个空会话并切过去；silent=true：进文件夹自动新建（不弹提示）
 *  fromEntry=true：从「进文件夹选择卡片」进来，问答还没装回内存 —— 不能先保存（会把空条目写进旧会话） */
async function newSession({ silent = false, fromEntry = false } = {}) {
  if (conversationMoveBusy) return;
  if (!hasChatScope()) return;
  if (state.busy && !chatJobs.has(displayedChatKey)) {
    toast(tr("正在生成中，先等它跑完或点停止再新建会话"), 'err', 3200);
    return;
  }
  sessionNavigationSeq += 1;
  const owner = captureSessionOwner();
  const docId = state.doc?.docId || '';
  // 先把当前会话存盘，再换 sid（顺序不能反，否则那几轮对话就存到新会话名下了）
  // fromEntry=true：问答还没从磁盘装回内存，保存会写空条目，必须跳过
  if (!fromEntry && sessionHasChatContent()) {
    persistSession.cancel?.();
    try { if (sessionSaveInFlight) await sessionSaveInFlight; if (!sessionOwnerCurrent(owner)) return; await saveSessionNow(); } catch { /* 存不下也允许新建 */ }
  }
  if (!sessionOwnerCurrent(owner)) return;
  parkChatSession();
  saveComposerDraft();
  const entryDraft = fromEntry ? composerDrafts.read(currentComposerOwner('chat')) : null;
  const sid = newSid();
  sessionsHideEntryCard();
  sessionMemory.import(sid, []);
  setActiveSidFor(docId, sid);
  setSessionMemoryContext();
  if (entryDraft && effectiveSessionScopeMode() === 'global') writeComposerDraft(currentComposerOwner('chat'), entryDraft);
  activateComposerDraft('chat');
  displayedChatKey = currentChatKey();
  refreshChatJobState();
  clearChatBlock();                 // 新建会话 = 清空问答区；译文不动（它不属于任何会话）
  chatVersion += 1;                 // 新建会话 = 全局会话内容变了：作废所有停放视图
  state.sessionEntries = state.sessionEntries.filter((e) => e && e.block === 'translate');
  state.history = [];
  state.sessionSummary = '';
  state.summaryCovered = 0;
  // 新会话 = 清掉 AI 功能记录（深入阅读/教学缓存），菜单里不再显示「已生成」
  resetFolderAiRecords();
  parkChatSession({ allowEmpty: true });
  // 新会话先不落盘：首次发消息时 addEntry/finishEntry 会 scheduleSessionSave，
  // 那时才在服务端创建文件（设计 §3.5.3）。空会话不进列表，也就不会出现
  //「新建了几个空会话、继续上次却是空白」的问题。
  const targetOwner = captureSessionOwner();
  await loadSessionList();
  if (!sessionOwnerCurrent(targetOwner)) return;
  loadPaperMemory();
  closeSessionMenu();
  renderSessionBar();
  updateSendScope();
  if (!silent) toast(tr("已新建会话"), 'ok', 1600);
  sessionsOnSessionChanged({ refresh: owner.scope !== targetOwner.scope });
  setAgentLanding(agentWorkspaceView === 'full' && effectiveSessionScopeMode() === 'global');
}

/** The history row supplies its actual owner, even when another workspace is visible. */
async function deleteSession(sid, { confirm: askConfirm = true, scope = sessionScopeKey() } = {}) {
  if (!hasChatScope() || !scope || sid === TRANSLATE_SID) return false;
  if (state.busy) {
    toast(tr("正在生成中，先等它跑完或点停止再删除会话"), 'err', 3200);
    return false;
  }
  if (askConfirm && !confirm(tr("删除这个会话？论文和笔记不受影响。"))) return false;
  const copies = !!sid;
  const keys = [...new Set([chatOwnerKey(scope, sid), displayedChatKey, ...chatViews.keys(), ...chatJobs.keys()])]
    .filter(key => key && matchesDeletedConversation(scope, sid, copies, ...JSON.parse(key)));
  try {
    await Promise.all(keys.map(key => discardChatSession(...JSON.parse(key))));
    for (const key of keys) {
      const [owner, sessionId] = JSON.parse(key);
      const conversationId = await codexConversationId(owner, sessionId);
      await codexCall('delete', { conversationId });
    }
    const query = new URLSearchParams({ doc: scope, sid });
    if (copies) query.set('copies', '1');
    const r = await fetch(`/api/session?${query}`, { method: 'DELETE' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
  } catch (e) {
    toast(tr("删除失败：{0}", e.message), 'err', 4000);
    return false;
  } finally {
    for (const key of keys) finishChatSessionDiscard(...JSON.parse(key));
  }
  notifySessionSaved({ kind: 'chat', scope, sid, deleted: true, copies });
  await retireDeletedConversation(scope, sid, { copies, announce: false });
  await sessionsOnSessionChanged({ refresh: true });
  renderSessionMenu();
  renderSessionBar();
  toast(tr("会话已删除"), 'ok', 1600);
  return true;
}

function initSessionMemoryPanel() {
  const container = $('#settingsMemoryContent');
  if (!container) return;
  sessionMemoryPanel = new SessionMemoryPanel(sessionMemory, { profileStore });
  profileStore.onChange((_profile, kind) => {
    if (kind === 'commit') notifySessionSaved({ kind: 'profile' });
  });
  sessionMemoryPanel.init([], { container, retry: key => flushSessionMemoryWrite(key).catch(() => {}) });
  sessionMemory.onChange(({ sid: key, memory, action }) => {
    const owner = sessionMemoryOwners.get(key);
    if (!owner || deletedSessionMemoryKeys.has(key)) return;
    sessionMemoryVersions.set(key, (sessionMemoryVersions.get(key) || 0) + 1);
    const queue = sessionMemoryWriteChains.get(key) || { owner, pending: [], task: null };
    queue.pending.push({ action, memory: memory ? { ...memory } : null });
    sessionMemoryWriteChains.set(key, queue);
    flushSessionMemoryWrite(key).catch(error => toast(tr('记忆保存失败：{0}', error.message), 'err', 5000));
  });
}

// Named conversations share their SID; old unnamed conversations still belong to a scope.
function sessionMemoryKey(scope, sid) { return sid || 'legacy:' + scopeDocIdOf(scope); }

function retireSessionMemories(scope, sid) {
  const deletedKey = sessionMemoryKey(scope, sid);
  const keys = new Set([deletedKey, ...sessionMemoryOwners.keys(), ...sessionMemoryWriteChains.keys()]);
  for (const key of keys) {
    const queue = sessionMemoryWriteChains.get(key);
    const owner = queue?.owner || sessionMemoryOwners.get(key);
    if (key !== deletedKey && (!owner || !matchesDeletedConversation(scope, sid, !!sid, owner.scope, owner.sid))) continue;
    deletedSessionMemoryKeys.add(key);
    sessionMemoryVersions.set(key, (sessionMemoryVersions.get(key) || 0) + 1);
    if (queue) {
      queue.retired = true;
      queue.pending.length = 0;
      queue.controller?.abort('session-deleted');
      if (sessionMemoryWriteChains.get(key) === queue) sessionMemoryWriteChains.delete(key);
    }
    sessionMemoryOwners.delete(key);
    sessionMemory.import(key, []);
    sessionMemoryPanel?.setSaveState(key, '');
    if (sessionMemoryPanel?.currentSid === key) sessionMemoryPanel.setSession(null);
  }
}

function setSessionMemoryContext(available = true) {
  if (!sessionMemoryPanel) return;
  if (!available) { sessionMemoryPanel.setSession(null); return; }
  const owner = { docId: state.doc?.docId || '', scope: sessionScopeKey(), sid: activeSidFor(state.doc?.docId || '') };
  const key = sessionMemoryKey(owner.scope, owner.sid);
  if (deletedSessionMemoryKeys.has(key)) { sessionMemoryPanel.setSession(null); return; }
  sessionMemoryOwners.set(key, owner);
  sessionMemoryPanel.setSession(key, { docId: owner.docId });
}

function loadSessionMemories(scope, sid, memories) {
  const key = sessionMemoryKey(scope, sid);
  // A late read must not discard a local edit that has not reached disk yet.
  if (deletedSessionMemoryKeys.has(key) || sessionMemoryWriteChains.get(key)?.pending.length) return;
  sessionMemory.import(key, memories || []);
  sessionMemoryPanel?.render();
}

function flushSessionMemoryWrite(key) {
  const queue = sessionMemoryWriteChains.get(key);
  if (!queue?.pending.length || queue.retired) return Promise.resolve();
  if (queue.task) return queue.task;
  const current = () => sessionMemoryWriteChains.get(key) === queue && !queue.retired;
  queue.controller = new AbortController();
  sessionMemoryPanel?.setSaveState(key, 'saving');
  queue.task = (async () => {
    const { owner } = queue;
    while (current() && queue.pending.length) {
      const { response, result } = await runWithDeadline(async signal => {
        const response = await fetch('/api/session?' + new URLSearchParams({ doc: owner.scope, sid: owner.sid }), {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ memoryOp: queue.pending[0] }), signal,
        });
        return { response, result: await response.json().catch(() => ({})) };
      }, { signal: queue.controller.signal, timeoutMs: 15000 });
      if (!current()) return;
      if (response.status === 409 && (result?.code || result?.error?.code) === 'SESSION_DELETED') {
        await retireDeletedConversation(owner.scope, owner.sid, { copies: !!owner.sid });
        return;
      }
      if (!response.ok) throw new Error(result?.error?.message || 'HTTP ' + response.status);
      queue.pending.shift();
      // Invalidate reads started before this operation reached disk, even if
      // the pending queue has drained by the time their snapshot arrives.
      sessionMemoryVersions.set(key, (sessionMemoryVersions.get(key) || 0) + 1);
    }
    if (!current()) return;
    notifySessionSaved({ kind: 'memory', ...owner });
    refreshSavedConversationList(owner.scope, owner.sid);
    sessionMemoryPanel?.setSaveState(key, 'saved');
  })().catch(error => {
    if (!current()) return;
    sessionMemoryPanel?.setSaveState(key, 'error');
    throw error;
  }).finally(() => {
    queue.task = null;
    queue.controller = null;
    if (current() && !queue.pending.length) sessionMemoryWriteChains.delete(key);
  });
  return queue.task;
}

function flushSessionMemoryWrites() {
  return Promise.all([...sessionMemoryWriteChains.keys()].map(flushSessionMemoryWrite));
}

function renderSessionBar() {
  windowReady();
  const bar = $('#sessBar');
  if (!bar) return;
  // 会话头只在问答块开着的时候出现（译文页不该挂着会话信息）
  const chatActive = hasChatScope() && rightPanelInCol(1) === 'chat';
  setSessionMemoryContext(hasChatScope() && (agentWorkspaceView === 'full' || chatActive));
  bar.classList.toggle('hidden', !chatActive);
  if (chatActive) sessionsRefreshHeader();
  updateAgentRecentSessions();
}

/** 回答下面的来源列表：编号 + 标题（只提供外链） */
function renderSources(sources) {
  const list = el('ol', { class: 'src-list' }, ...sources.map((s, i) => {
    const a = el('a', {
      href: s.url,
      target: '_blank',
      rel: 'noreferrer',
      text: s.title || s.url,
      title: `${s.title || ''}\n${s.url}`,
    });
    // 标成「来源1」而不是「[1]」：论文正文里的 [27] 是它自己的参考文献编号，两者不能混
    const li = el('li', {}, el('span', { class: 'src-n', text: tr('[来源{0}]', s.number || i + 1) }), a);
    return li;
  }));
  const details = el('details', { class: 'source-details' },
    el('summary', { text: tr("来源 {0} 条", sources.length) }), list,
  );
  if (uiStyle.showSources) details.open = true;
  return details;
}


const cardPos = new Map();

/**
 * 夹住卡片的位置：
 *   · 装得下就整张留在屏幕里（别出现「按钮被切掉一半」）；
 *   · 卡片比视口还大时才允许露到外面，但至少留 28px 抓手，免得再也拖不回来。
 */
function clampCard(el, left, top) {
  const w = el.offsetWidth || 220;
  const h = el.offsetHeight || 60;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const minL = w <= vw ? 0 : vw - w;
  const maxL = w <= vw ? vw - w : Math.max(0, vw - 48);
  const minT = 0;
  const maxT = h <= vh ? vh - h : Math.max(0, vh - 28);
  return {
    left: Math.round(clamp(left, Math.min(minL, maxL), Math.max(minL, maxL))),
    top: Math.round(clamp(top, Math.min(minT, maxT), Math.max(minT, maxT))),
  };
}

/** 把卡片放到指定位置；remember=true 时记下来供下次弹出使用 */
function placeCard(el, left, top, remember = true) {
  const p = clampCard(el, left, top);
  el.style.left = `${p.left}px`;
  el.style.top = `${p.top}px`;
  el.style.right = 'auto';
  el.style.bottom = 'auto';
  if (remember && el.id) cardPos.set(el.id, p);
  return p;
}

function rememberedCardPos(el) {
  return el?.id ? cardPos.get(el.id) || null : null;
}

function makeDraggable(el, handleSel, { fromAnywhere = false, remember = true } = {}) {
  if (!el) return;
  const handle = handleSel ? el.querySelector(handleSel) : el;
  if (!handle) return;

  let dragging = false;
  let armed = false;      // 已按下，但还没越过阈值
  let sx = 0; let sy = 0; let ox = 0; let oy = 0;
  let suppressClick = false;
  let frame = 0; let px = 0; let py = 0;
  let endEffects = null;

  const begin = () => {
    const r = el.getBoundingClientRect();
    dragging = true;
    armed = false;
    endEffects?.(); endEffects = beginDragEffects();
    el.classList.add('dragging');
    // 设置弹窗平时是靠 flex 居中的，要拖它得先转成 fixed 定位；
    // 用测量到的 rect 当 left/top，视觉上原地不动。
    if (getComputedStyle(el).position !== 'fixed') {
      el.style.position = 'fixed';
      el.style.margin = '0';
    }
    el.style.left = `${Math.round(r.left)}px`;
    el.style.top = `${Math.round(r.top)}px`;
    el.style.right = 'auto';
    el.style.bottom = 'auto';
    ox = r.left;
    oy = r.top;
  };

  /** 指针捕获要等「真的开始拖」了再要 */
  const capture = (pointerId) => {
    try { handle.setPointerCapture(pointerId); } catch { /* 忽略 */ }
  };
  const release = (pointerId) => {
    try { handle.releasePointerCapture(pointerId); } catch { /* 忽略 */ }
  };

  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    // 输入框里按下不算拖动，否则正文没法选字
    if (e.target.closest('input, textarea')) return;
    // 手柄上的按钮（复制/停止/关闭）要能正常点，别被拖动吃掉；
    // 气泡整条都是按钮，所以它用 fromAnywhere：按钮上也「预备」，但要走够 5px 才算拖。
    const onControl = e.target.closest('button, a, select, label, .no-drag');
    if (onControl && !fromAnywhere) return;
    if (el.id === 'translationCard') e.preventDefault();
    armed = true;
    sx = e.clientX;
    sy = e.clientY;
    if (!fromAnywhere) {
      begin();
      capture(e.pointerId);
    }
    // 注意：这里绝对不能无条件 setPointerCapture ——
    // 指针一旦被捕获，后续 click 的目标会变成捕获元素本身，
    // 气泡上的「译 / 释 / ＋对话 / ✎」就全都点不动了（真实鼠标点，不是脚本 click）。
  });

  handle.addEventListener('pointermove', (e) => {
    if (!armed && !dragging) return;
    const dx = e.clientX - sx;
    const dy = e.clientY - sy;
    if (armed && !dragging) {
      if (Math.abs(dx) + Math.abs(dy) < 5) return;   // 还在点击的抖动范围内
      begin();
      capture(e.pointerId);
      suppressClick = true;
    }
    // placeCard 先量卡片尺寸再写 left/top：每帧一次就够，别跟着每个指针事件跑
    px = ox + dx; py = oy + dy;
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; if (dragging) placeCard(el, px, py, remember); });
  });

  const end = (e) => {
    if (!dragging && !armed) return;
    if (frame) { cancelAnimationFrame(frame); frame = 0; if (dragging) placeCard(el, px, py, remember); }
    endEffects?.(); endEffects = null;
    armed = false;
    dragging = false;
    el.classList.remove('dragging');
    release(e.pointerId);
  };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);

  // 拖完那一下会顺手触发 click，得吃掉，不然会误触卡片上的按钮
  el.addEventListener('click', (e) => {
    if (!suppressClick) return;
    suppressClick = false;
    e.preventDefault();
    e.stopPropagation();
  }, true);

  // 双击手柄 = 忘掉拖过的位置，回到自动摆放
  handle.addEventListener('dblclick', (e) => {
    if (e.target.closest('input, textarea')) return;
    if (!cardPos.has(el.id)) return;
    cardPos.delete(el.id);
    toast(tr("已恢复自动位置"));
  });

  if (handleSel) handle.style.cursor = 'grab';
  el.classList.add('draggable-card');
}

function initTranslationCardResize() {
  const card = $('#translationCard'), grip = $('#translationCardResize');
  if (!card || !grip) return;
  const key = 'reader.translationCardSize.v1';
  let preferred = null, drag = null;
  try {
    const saved = JSON.parse(localStorage.getItem(key) || 'null');
    if (saved && Number.isFinite(saved.width) && Number.isFinite(saved.height)) preferred = saved;
  } catch { /* Use the content-sized card. */ }
  const fit = () => {
    if (preferred) {
      card.dataset.sized = 'true';
      card.style.width = `${clamp(preferred.width, Math.min(260, innerWidth - 16), innerWidth - 16)}px`;
      card.style.height = `${clamp(preferred.height, Math.min(150, innerHeight - 16), innerHeight - 16)}px`;
    }
    if (!card.classList.contains('hidden')) {
      const r = card.getBoundingClientRect();
      placeCard(card, clamp(r.left, 8, Math.max(8, innerWidth - r.width - 8)),
        clamp(r.top, 8, Math.max(8, innerHeight - r.height - 8)), false);
    }
  };
  const resize = (width, height) => {
    const r = card.getBoundingClientRect();
    const maxW = Math.max(1, innerWidth - Math.max(8, r.left) - 8);
    const maxH = Math.max(1, innerHeight - Math.max(8, r.top) - 8);
    preferred = { width: clamp(width, Math.min(260, maxW), maxW), height: clamp(height, Math.min(150, maxH), maxH) };
    fit();
  };
  const save = () => { try { localStorage.setItem(key, JSON.stringify(preferred)); } catch {} };
  grip.addEventListener('pointerdown', e => {
    if (e.button !== 0 || drag) return;
    e.preventDefault(); e.stopPropagation();
    const r = card.getBoundingClientRect();
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, width: r.width, height: r.height };
    card.classList.add('resizing'); grip.setPointerCapture(e.pointerId);
  });
  grip.addEventListener('pointermove', e => {
    if (!drag || drag.id !== e.pointerId) return;
    resize(drag.width + e.clientX - drag.x, drag.height + e.clientY - drag.y);
  });
  const end = e => {
    if (!drag || drag.id !== e.pointerId) return;
    drag = null; card.classList.remove('resizing');
    if (grip.hasPointerCapture(e.pointerId)) grip.releasePointerCapture(e.pointerId);
    save();
  };
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) grip.addEventListener(event, end);
  grip.addEventListener('keydown', e => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault(); e.stopPropagation();
    const r = card.getBoundingClientRect(), step = e.shiftKey ? 40 : 10;
    resize(r.width + (e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0),
      r.height + (e.key === 'ArrowDown' ? step : e.key === 'ArrowUp' ? -step : 0));
    save();
  });
  window.addEventListener('resize', fit);
  new ResizeObserver(() => { if (!drag) fit(); }).observe(card);
  fit();
}

function initDraggableCards() {
  // 气泡整条都是按钮，所以用「按下后移动才算拖」的模式；它不记位置，每次贴新的选区
  makeDraggable($('#bubble'), null, { fromAnywhere: true, remember: false });
  makeDraggable($('#translationCard'), '.pop-head', { remember: false });
  initTranslationCardResize();
  $('#translationCardClose')?.addEventListener('click', hideTranslationCard);
  makeDraggable($('#citeBox'), '.pop-head');
  makeDraggable($('#noteBox'), '.pop-head');
  makeDraggable($('.modal-box'), '.modal-head');
  // 双击气泡上的空白处也能把它放回选区旁边
  $('#bubble')?.addEventListener('dblclick', () => hideBubble());
}

/** 浮层重新定位时用：拖动过就用拖动后的位置，没拖过才用自动算出来的 */
function applyCardPos(el, left, top) {
  const savedPos = rememberedCardPos(el);
  if (savedPos) {
    // 卡片尺寸可能变了（比如换了一段译文），重新夹一次别让它跑出屏幕
    return placeCard(el, savedPos.left, savedPos.top, false);
  }
  return { left: Math.round(left), top: Math.round(top) };
}


function initOps() {
  const btn = $('#opsBtn');
  const menu = $('#opsMenu');
  if (!btn || !menu) return;

  const build = () => {
    menu.replaceChildren();
    menu.append(
      el('div', { class: 'ops-head' },
        el('div', { class: 'ops-head-title', text: tr("读懂论文{0}", state.doc ? '' : tr("（先打开一篇）")) }),
        el('div', { class: 'ops-head-note', text: tr("结果会进右侧问答栏；每一项都能接着追问") })),
    );

    const opButton = (op) => {
      const walk = activeWalk();
      const progress = op.id === 'walk' && walk ? tr(" · 进行到第 {0} 步", walk.step) : '';
      return el('button', {
        class: 'ops-item',
        type: 'button',
        title: op.hint,
        dataset: { op: op.id },
        onclick: () => {
          hideOpsMenu();
          if (op.id === 'visual') { openVisualPicker({}); return; }
          runTeaching(op.id, { force: false });
        },
      },
      el('span', { class: 'ops-icon' }, iconEl(hasIcon(op.icon) ? op.icon : 'ops')),
      el('span', { class: 'ops-text' },
        el('span', { class: 'ops-title', text: tr(op.title) + progress }),
        el('span', { class: 'ops-hint', text: op.hint })));
    };
    for (const op of TEACHING_OPS) menu.append(opButton(op));
  };

  btn.onclick = (e) => {
    e.stopPropagation();
    const hidden = menu.classList.contains('hidden');
    if (hidden) {
      const overflow = btn.closest('#readerMoreMenu');
      if (overflow) overflow.hidePopover();
      build();
      menu.classList.remove('hidden');
      placeToolMenu(menu, overflow ? $('#readerMore') : btn);
    } else hideOpsMenu();
  };
  document.addEventListener('click', (e) => {
    if (menu.classList.contains('hidden')) return;
    if (e.target.closest('#opsMenu') || e.target.closest('#opsBtn')) return;
    hideOpsMenu();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideOpsMenu(); });
}

function hideOpsMenu() { $('#opsMenu')?.classList.add('hidden'); }


/** 当前论文 + 当前会话下有效的 walk 进度（换论文/换会话自动失效） */
function activeWalk() {
  const walk = state.teaching?.walk;
  if (!walk || !state.doc) return null;
  if (walk.docId !== state.doc.docId) return null;
  if ((walk.sid || '') !== activeSidFor(state.doc.docId)) return null;
  return walk;
}

function walkSid() {
  return state.doc ? activeSidFor(state.doc.docId) : '';
}

/** 当前会话里找到「当前这篇论文」某能力最近一条已完成回答（跨论文/跨会话都不算命中） */
function teachingEntryFor(opId) {
  const op = teachingOpById(opId);
  if (!op) return null;
  const docId = state.doc?.docId || '';
  if (!docId) return null;
  return [...state.sessionEntries].reverse().find((x) => x?.block === 'chat' && x?.tag === op.title
    && (x.retry?.responseLanguage || 'zh-CN') === responseLanguage()
    && (x.status === 'complete' || x.status === 'stopped') && x?.kind !== 'user'
    && (x.docId || '') === docId) || null;
}

/** 重置教学状态（换会话 / 新建会话 / 清空会话时调用） */
function resetTeachingState() {
  state.teaching = { walk: null, current: null };
  const prefix = state.doc ? `${state.doc.docId}:` : '';
  for (const key of state.teachingCache.keys()) if (!prefix || key.startsWith(prefix)) state.teachingCache.delete(key);
}

/** 把「当前教学对象」写进 system（自由追问时让模型知道还在讲哪一步） */
function teachingProgressBlock() {
  const walk = activeWalk();
  if (!walk) return '';
  return `【当前教学进度】正在用「带我一步步读」，已经讲到第 ${walk.step} 步（共 ${walk.route?.length || walk.routeCount || '?'} 步）。`
    + '用户是在这一步的基础上提问：先解答提问，不要擅自推进到下一步。';
}

/** 当前问题该用哪段论文文本来筛学习档案（有全文用全文，没有用页文本） */
function profileSelectionText(question = '') {
  const docText = state.docText || '';
  return { docText, question };
}

/* ------------------------------------------------------------ 记忆：长期 / 论文讨论 / 会话摘要 */

/** 用户手写「长期记忆」：只影响回答方式与背景，不冒充论文证据 */
function longTermMemoryBlock() {
  const text = String(Settings.data.longTermMemory || '').trim().slice(0, 4000);
  if (!text) return '';
  return `【长期记忆（用户手写，长期有效）】\n${text}\n（以上是用户写的背景与要求；与论文事实冲突时以论文原文为准，用户当前指令优先。）`;
}

/** 这篇论文之前的会话摘要（新会话首轮带上，避免每次从零开始） */
function paperMemoryBlock() {
  const text = String(state.paperMemory || '').trim();
  if (!text) return '';
  return `【这篇论文之前的讨论摘要（由阅读器自动生成，不等于论文原文，不要当证据引用）】\n${text}`;
}

/** 本次会话早先内容的滚动摘要（compaction） */
function sessionSummaryBlock() {
  const text = String(state.sessionSummary || '').trim();
  if (!text) return '';
  return `【本次会话早先内容摘要（由阅读器自动生成，可能不完整；原文仍以最近几轮为准）】\n${text}`;
}

/** 所有问答 / 教学请求共用的「记忆块」：学习画像 + 长期记忆 + 论文讨论 + 会话摘要 */
function askProfileBlock(docText = '', question = '', { docId = '', paperMemory = state.paperMemory, summary = state.sessionSummary, memoryWrite = '' } = {}) {
  return [
    buildProfileBlock(profileStore.data, docText, question, { docId }),
    longTermMemoryBlock(),
    paperMemory ? `【这篇论文之前的讨论摘要（由阅读器自动生成，不等于论文原文，不要当证据引用）】\n${String(paperMemory).trim()}` : '',
    summary ? `【本次会话早先内容摘要（由阅读器自动生成，可能不完整；原文仍以最近几轮为准）】\n${String(summary).trim()}` : '',
    memoryWrite,
  ].filter(Boolean).join('\n\n');
}

/** 组一份「教学类回答」的档案块（调用前确保 state.docText 已按需加载） */
function teachingProfileBlock(question = '') {
  const { docText } = profileSelectionText(question);
  return askProfileBlock(docText, question, { docId: state.doc?.docId });
}

/** 本论文「之前的讨论记忆」开关（默认开；关掉后不再注入，也不影响会话本身） */
function paperMemoryOffKey(docId) { return `reader.paperMemory.off:${docId}`; }
function isPaperMemoryOff(docId) {
  try { return localStorage.getItem(paperMemoryOffKey(docId)) === '1'; } catch { return false; }
}
function setPaperMemoryOff(docId, off) {
  try {
    if (off) localStorage.setItem(paperMemoryOffKey(docId), '1');
    else localStorage.removeItem(paperMemoryOffKey(docId));
  } catch { /* ignore */ }
}

/** 读取这篇论文最近两个会话的摘要，作为新会话的「之前的讨论」 */
async function loadPaperMemory() {
  const owner = captureSessionOwner();
  const docId = state.doc?.docId;
  state.paperMemory = '';
  if (agentSessionOverride === 'global') return '';
  if (!docId || state.history.length) return '';
  if (isPaperMemoryOff(docId)) return '';
  try {
    const list = sessionStore.list.length ? sessionStore.list : await loadSessionList();
    if (!sessionOwnerCurrent(owner)) return '';
    const current = owner.sid;
    // 「本篇之前的讨论」优先用真的读过这篇论文的会话；没有时再退回当前归属范围内的最近会话
    const touchesDoc = (s) => Array.isArray(s.docIds) && s.docIds.map(String).includes(String(docId));
    const scoped = list.filter(touchesDoc);
    const pool = scoped.length ? scoped : list;
    const candidates = pool
      .filter((s) => (s.sid || '') !== current && (s.count || 0) > 0)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .slice(0, 2);
    const parts = [];
    for (const s of candidates) {
      const r = await fetch(`/api/session?doc=${encodeURIComponent(owner.scope)}&sid=${encodeURIComponent(s.sid || '')}`);
      if (!r.ok) continue;
      const data = await r.json();
      const summary = String(data?.summary || '').trim();
      if (summary) parts.push(`· ${s.title || tr("之前会话")}：${summary.slice(0, 700)}`);
    }
    if (!sessionOwnerCurrent(owner)) return '';
    state.paperMemory = parts.join('\n').slice(0, 1800);
    return state.paperMemory;
  } catch { return ''; }
}

let sessionSummaryBusy = false;
/** 会话滚动摘要：历史超过 8 条、比上次摘要多出 ≥4 条时，后台把早先内容合并成摘要 */
function scheduleSessionSummary() {
  if (state.sessionEntries?.some(row => row.codex)) return;
  if (sessionSummaryBusy) return;
  if (!Settings.ready) return;
  const history = Array.isArray(state.history) ? state.history : [];
  if (history.length <= 8) return;
  const target = history.length - 6;              // 最近 6 条原样发送，更早的进摘要
  const covered = Math.max(0, Math.min(Number(state.summaryCovered) || 0, target));
  if (target - covered < 4) return;
  const docId = state.doc?.docId || '';
  const sid = activeSidFor(docId);
  const previous = state.sessionSummary || '';
  const turns = history.slice(covered, target).map((m) => {
    const who = m.role === 'user' ? '读者' : '助手';
    const content = String(m.content || '').replace(/\s+/g, ' ').slice(0, 900);
    return `${who}：${content}`;
  }).join('\n');
  sessionSummaryBusy = true;
  (async () => {
    try {
      const text = await chat({
        messages: sessionSummaryMessages({ previous, turns }),
        stream: false,
        temperature: 0,
        signal: state.abort?.signal,
        idleMs: 30000,
      });
      if (state.doc?.docId !== docId || activeSidFor(docId) !== sid) return;
      const clean = String(text || '').trim().slice(0, 1200);
      if (!clean) return;
      state.sessionSummary = clean;
      state.summaryCovered = target;
      const view = chatViews.get(currentChatKey());
      if (view) { view.summary = clean; view.summaryCovered = target; }
      scheduleSessionSave();
    } catch { /* 摘要失败静默：下一次轮次还会再试 */ }
    finally { sessionSummaryBusy = false; }
  })();
}

/* ── AI 自动标题 ────────────────────────────────────────────────
   会话标题默认由服务端取首条问题（最多 28 字）；这里在后台让模型总结一个
   干净、简短、能区分不同会话的标题。规则：
   · 手动改名（titleSource='user'）永远优先，不再覆盖；
   · 每个会话只生成一次（内存里记 done），失败最多试 2 次；
   · 结果不合格（太长/只有论文名/不像标题）就保留服务端自动标题；
   · 生成过程中用户换了会话/论文，结果直接丢弃。 */
const sessionTitleState = new Map();  // `${scopeKey}::${sid}` → { attempts, done, inflight, hash }
let sessionTitleTimer = null;

function scheduleSessionTitle() {
  if (state.sessionEntries?.some(row => row.codex)) return;
  if (!aiTitleEnabled() || !Settings.ready) return;
  if (sessionTitleTimer) return;
  sessionTitleTimer = setTimeout(() => {
    sessionTitleTimer = null;
    runSessionTitle();
  }, 1600);
}

function runSessionTitle() {
  if (state.sessionEntries?.some(row => row.codex)) return;
  if (state.busy || !state.doc) return;
  const docId = state.doc.docId;
  const sid = activeSidFor(docId);
  if (!sid) return;                       // 老的无 sid 默认文件不改名，避免和历史默认会话抢名字
  const entries = Array.isArray(state.sessionEntries) ? state.sessionEntries : [];
  const firstUser = entries.find((e) => e && (e.block || 'chat') === 'chat'
    && e.kind === 'user' && String(e.text || '').trim());
  const firstAnswer = entries.find((e) => e && (e.block || 'chat') === 'chat'
    && e.kind === 'assistant' && e.status === 'complete' && String(e.text || '').trim());
  if (!firstUser || !firstAnswer) return;
  // 归属键在发起时定下：生成期间换论文/换归属方式，不能把标题写到别的会话文件里
  const scopeKey = sessionScopeKey();
  const key = `${scopeKey}::${sid}`;
  let st = sessionTitleState.get(key);
  if (!st) { st = { attempts: 0, done: false, inflight: false, hash: '' }; sessionTitleState.set(key, st); }
  if (st.done || st.inflight) return;
  const hash = `${String(firstUser.text).slice(0, 200)}|${String(firstAnswer.text).slice(0, 200)}`;
  if (st.attempts >= 2 || st.hash === hash) return;
  st.attempts += 1;
  st.hash = hash;
  st.inflight = true;
  const question = String(firstUser.text || '').replace(/\s+/g, ' ').slice(0, 400);
  const answer = String(firstAnswer.text || '').replace(/\s+/g, ' ').slice(0, 900);
  const paper = state.doc?.name || '';
  (async () => {
    try {
      // 先看磁盘上的 meta：手动标题或已生成过的 AI 标题不再重复请求模型
      const head = await fetch(`/api/session?${sessionQuery(scopeKey, sid)}`);
      if (!head.ok) return;
      const headData = await head.json().catch(() => ({}));
      const src = String(headData?.titleSource || 'auto');
      if (src === 'user' || src === 'ai') { st.done = true; return; }
      if (state.sessionEntries?.some(row => row.codex)) return;
      if (sessionScopeKey() !== scopeKey || state.doc?.docId !== docId || activeSidFor(docId) !== sid) return;
      const raw = await chat({
        messages: sessionTitleMessages({ paper, question, answer }),
        stream: false,
        temperature: 0,
        signal: state.abort?.signal,
        idleMs: 25000,
      });
      // 生成期间换了会话/论文/归属方式：这个结果不属于当前会话，丢弃
      if (state.doc?.docId !== docId || activeSidFor(docId) !== sid || sessionScopeKey() !== scopeKey) return;
      const title = cleanSessionTitle(raw, paper);
      if (!title) return;
      const r = await fetch(`/api/session?${sessionQuery(scopeKey, sid)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, titleSource: 'ai' }),
      });
      if (!r.ok) return;
      const j = await r.json().catch(() => ({}));
      st.done = true;
      sessionsApplyMeta(sid, { title: String(j?.session?.title || title), titleSource: 'ai' });
      renderSessionBar();
    } catch { /* 标题生成失败静默：保留首问自动标题，下次有新内容再试 */ }
    finally { st.inflight = false; }
  })();
}

/** 把模型输出收拾成像标题的一行：去引号/书名号/前缀、去标点尾巴、限长 */
function cleanSessionTitle(raw, paperName = '') {
  let s = String(raw || '').split(/\r?\n/)[0] || '';
  s = s.replace(/^(会话标题|标题|题目)\s*[:：]\s*/, '').replace(/\s+/g, ' ').trim();
  // 模型偶尔套好几层：如 「《标题》。」——括号和尾部标点交替剥，最多剥 4 轮
  for (let i = 0; i < 4; i += 1) {
    s = s.replace(/^[\s"'“”‘’《「『【\[（(]+/, '').replace(/[\s"'“”‘’》」』】\]）)]+$/, '');
    s = s.replace(/^[。．.!！?？:：;；,，、]+/, '').replace(/[。．.!！?？:：;；,，、]+$/, '');
    s = s.trim();
    if (!s) return '';
  }
  if (s.length > 28) s = s.slice(0, 28).replace(/[。．.!！?？:：;；,，、\s]+$/, '').trim();
  const bare = (v) => String(v || '').replace(/\.pdf$/i, '').replace(/[《》\s]/g, '');
  if (paperName && bare(s) === bare(paperName)) return '';   // 只复述论文名没有信息量
  if (!/[\u4e00-\u9fa5a-zA-Z0-9]/.test(s)) return '';
  return s;
}


function teachingCacheKey(docId, opId, suffix = '') {
  // A 线 P3：缓存键统一带系统版本（改提示词 → 自动失效；旧键自然不再命中）
  return `${docId}:${opId}:@${PROMPT_SYSTEM_VERSION}:p${profileStore.data.revision}:${responseLanguage()}${suffix ? `:${suffix}` : ''}`;
}

function teachingCacheGet(docId, opId) {
  return state.teachingCache.get(teachingCacheKey(docId, opId)) || null;
}

function teachingCacheSet(docId, opId, value) {
  state.teachingCache.set(teachingCacheKey(docId, opId), value);
}

/**
 * 「先给我讲明白」交给 AI 自己定讲法：把读者位置、当前页对象、选中文字交给它，
 * 讲解偏好 / 理解边界 / 长期记忆 / 论文旧讨论 / 会话摘要都在 profileBlock 里，
 * 最近几轮对话在 history 里——它据此判断这次该从哪儿讲、讲什么、怎么讲。
 */
async function buildAutoTeachExtra(page) {
  const total = Number(viewer?.numPages) || 0;
  const pct = total ? Math.round((Number(page) / total) * 100) : 0;
  const lines = [
    `【读者当前阅读位置】第 ${page} 页${total ? ` / 共 ${total} 页（约 ${pct}%）` : ''}`,
    '【讲法由你判断】结合上面的材料、记忆与阅读位置自己决定怎么讲（入门总览 / 先补前置 / 接着当前进度 / 讲当前页图表公式…），'
      + '开头可用一句说明选择，然后直接开始；不要问读者想听哪种。',
  ];
  try {
    const docText = await ensureDocTextForObjects();
    const objects = detectPageObjects(pageTextOf(docText || '', page), page);
    if (objects.length) {
      lines.push(`【当前页识别出的图表公式】${objects.map((o) => `${o.label}${o.title ? `（${o.title.slice(0, 40)}）` : ''}`).join('、')}`);
    }
  } catch { /* 对象识别失败不影响讲解 */ }
  const sel = state.selection?.cleanText || '';
  if (sel) lines.push(`【正文里当前选中的文字】${sel.slice(0, 500)}`);
  return lines.join('\n');
}


async function runTeaching(opId, {
  force = false, retryEntry = null, extraUser = '', ask = '', history = [],
  tag = '', teaching = null,
} = {}) {
  if (!await allowEdit(tr("问答"))) return;
  const op = teachingOpById(opId);
  if (!op) return null;
  if (!state.doc || !viewer?.pdf) { toast(tr("先打开一篇论文"), 'err', 3000); return null; }
  if (state.busy) { toast(tr("正在生成中，等它跑完或者点停止"), 'err', 3000); return null; }

  const docId = state.doc.docId;
  const entryTag = tag || op.title;
  // 「先给我讲明白」= AI 自己定讲法：依赖论文内容 + 阅读位置 + 记忆，不能套模板缓存
  //（用户口径：让 AI 根据实际的内容、根据记忆这些背景信息来判断应该如何讲解）。
  const autoDirected = opId === 'intro';
  const teachPage = autoDirected ? (viewer?.currentVisiblePage?.() ?? viewer.current) : viewer.current;

  // 点击语义（用户拍板）：没打开会话 → 先建一个新会话再生成；
  // 会话已打开、且当前这篇论文在这条会话里已有结果 → 直接定位过去；
  // 没有（或结果节点已不在）→ 直接重新生成。内存缓存不再冒充「已生成」。
  if (!force && !retryEntry && !history.length) {
    if (sessionsIsEntryMode()) {
      const left = await sessionsLeaveEntryForNewSession();
      if (!left) return null;
    } else {
      const existing = opId !== 'visual' ? teachingEntryFor(opId) : null;
      if (existing && focusExistingResult(existing, autoDirected ? tr("先给我讲明白") : tr(op.title))) {
        return { text: String(existing.text || '') };
      }
    }
  }

  if (!ensureReady()) return null;
  const entry = retryEntry || addEntry({
    block: 'chat', tag: entryTag, kind: 'assistant',
    retry: { kind: 'teaching', docId, opId, responseLanguage: responseLanguage(), block: 'chat', ask: String(ask || '').slice(0, 500), extraUser: String(extraUser || '').slice(0, 4000), ...(teaching ? { teaching } : {}) },
  });
  if (retryEntry) {
    entry.body.replaceChildren();
    entry.acts.replaceChildren();
    entry.acts.classList.add('hidden');
    entry.root.classList.remove('err', 'error');
    entry.root.querySelectorAll('.entry-meta, .source-details, .src-list').forEach((node) => node.remove());
    const record = entry.root.__sessionRecord;
    if (record) { record.text = ''; record.meta = ''; record.status = 'pending'; record.chips = []; record.teaching = teaching || null; }
  }
  const target = streamTarget(entry.body);
  const ctl = makeController();
  if (!ctl) return null;
  setBusy(true, `0s · ${tr(entryTag)}`);
  let received = '';
  try {
    // 「先给我讲明白」：最近几轮对话算记忆，读者的当前位置、当前页对象也算材料
    const convHistory = autoDirected ? (history.length ? history : snapshotHistory(state.history)) : history;
    const autoExtra = autoDirected ? await buildAutoTeachExtra(teachPage).catch(() => '') : '';
    const mergedExtra = [extraUser, autoExtra].filter(Boolean).join('\n\n');
    // 讲法判断需要「整篇论文的主线」；拿单个问题的相关段落会把讲解带偏
    const ctxQuery = autoDirected ? '研究问题 核心方法 关键公式 图表 实验 结论 论文整体' : op.ask;
    const ctx = await buildDocContext(ctxQuery, mergedExtra, { forTeaching: true, page: teachPage });
    const scanned = !!ctx?.profile?.scanned || ctx?.mode === 'scan-digest' || ctx?.mode === 'scan';
    const citationMat = citationMaterialsFor({
      docCtx: ctx, scanned,
      pending: { firstPage: teachPage, reading: null }, pageRole: 'screen',
    });
    activeCitationPlan = null;
    const messages = teachMessages(op, {
      docTitle: paperPromptTitle(),
      fullText: ctx?.text,
      digest: state.docDigest,
      extraUser: mergedExtra,
      ask,
      history: convHistory,
      pageImages: ctx?.pageImages || [],
      profileBlock: teachingProfileBlock(ask || op.ask),
      availablePages: citationMat.availablePages,
    });
    attachPageImages(messages, ctx?.pageImages);
    warnIfNoVisionModel((ctx?.pageImages || []).length > 0);
    const full = await chat({
      messages,
      signal: ctl.signal,
      onDelta: (piece, all) => { received = all; target.push(all); },
      onTick: (ms) => setBusy(true, `${(ms / 1000).toFixed(0)}s · ${tr(entryTag)}`),
    });
    if (state.doc?.docId !== docId) return null;
    const split = splitPrtBlock(full);
    const clean = split.text || full;
    await auditAnswerCitations(clean, { availablePages: citationMat.availablePages, scanned });
    if (state.doc?.docId !== docId) return null;
    target.done(clean);
    finishEntry(entry, clean, {
      page: teachPage, retryLabel: tr("重新生成"), basis: citationMat.basis,
      onRetry: () => runTeaching(opId, { force: true, retryEntry: entry, extraUser, ask, tag, teaching }),
    });
    renderTeachingExtras(entry, { opId, chips: split.chips, teaching });
    if (opId === 'walk' && !history.length) startWalkSession(clean, entry);
    if (autoDirected) {
      // 本轮讲解进会话记忆：之后的追问（「继续」「这里没懂」）和下一次讲解都能接上
      const request = resolveReadingRequest({ question: op.ask, page: teachPage });
      state.history = snapshotHistory([...state.history, ...readingTurn(request, clean)]);
      scheduleSessionSummary();
    } else if (opId !== 'visual' && !history.length) {
      teachingCacheSet(docId, opId, { text: clean, at: Date.now(), page: viewer.current, chips: split.chips, teaching });
    }
    state.teaching.current = teaching || null;
    scheduleSessionSave();
    return { text: clean, chips: split.chips };
  } catch (e) {
    if (state.doc?.docId !== docId) return null;
    if (isAbort(e)) {
      target.done(received);
      finishEntry(entry, received, {
        page: teachPage, status: 'stopped',
        onRetry: () => runTeaching(opId, { force: true, retryEntry: entry, extraUser, ask, tag, teaching }),
      });
    } else {
      target.fail(errText(e));
      addFailureRetry(entry, errText(e), () => runTeaching(opId, { force: true, retryEntry: entry, extraUser, ask, tag, teaching }));
    }
    return null;
  } finally {
    if (state.abort === ctl) { state.abort = null; state.abortReason = ''; setBusy(false); }
  }
}


/** 把 chips 画成按钮（prt 块解析出来的自由操作） */
function renderChips(entry, chips) {
  for (const chip of chips) {
    if (chip.op) {
      entry.acts.append(el('button', {
        class: 'act-chip', type: 'button', text: chip.label,
        onclick: () => runOperation(chip.op, { force: false }),
      }));
    } else {
      entry.acts.append(el('button', {
        class: 'act-chip', type: 'button', text: chip.label,
        onclick: () => sendTeachingPrompt(chip.prompt),
      }));
    }
  }
}

/** chip 的 prompt 走普通发送（继承对话历史与当前教学进度） */
function sendTeachingPrompt(prompt) {
  revealPanel('chat');
  const ta = $('#chatInput');
  if (!ta) return;
  ta.value = String(prompt || '').slice(0, 2000);
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  ta.focus();
  $('#sendBtn')?.click();
}

function renderTeachingExtras(entry, { opId, chips = [], teaching = null } = {}) {
  const record = entry.root.__sessionRecord;
  if (record) {
    record.chips = sanitiseChips(chips);
    record.teaching = teaching ? { kind: teaching.kind || '', name: String(teaching.name || '').slice(0, 160), boundary: String(teaching.boundary || '').slice(0, 2000), page: teaching.page || null } : null;
  }
  const add = (label, onclick, cls = '') => entry.acts.append(el('button', { class: `act-chip ${cls}`.trim(), type: 'button', text: label, onclick }));
  const walk = activeWalk();

  if (opId === 'intro') {
    add(tr("讲简单一点"), () => sendTeachingPrompt(tr("上面这一段讲得太细了，请用更简单的话把「这篇论文在做什么」再讲一遍，保留关键页码。")));
    add(tr("给个例子"), () => sendTeachingPrompt(tr("给一个更具体的教学例子，把这篇论文要解决的问题说明白（标明是教学例子，不是论文实验）。")));
    add(tr("再压短"), () => condenseEntry(entry));
    add(tr("看实验够不够"), () => runOperation('evidence', { force: false }), 'deep');
    add(tr("它有什么局限"), () => runOperation('limits', { force: false }), 'deep');
    renderChips(entry, chips.filter((c) => c.op !== 'evidence' && c.op !== 'limits'));
  } else if (opId === 'prereq' && teaching?.kind === 'prereq-item') {
    // 单项前置知识：只留「再讲一次 / 再压短」；没有「讲第 N 项」（这一条就是从清单点进来的）
    renderChips(entry, chips);
    add(tr("再压短"), () => condenseEntry(entry));
  } else if (opId === 'prereq') {
    // 优先用模型给的 chips；没有再解析回答里的加粗名称兜底
    const chipItems = chips.filter((c) => c.prompt && !c.op);
    if (chipItems.length) renderChips(entry, chipItems);
    else {
      const names = parsePrereqItems(record?.text || '');
      names.forEach((name, i) => add(tr("讲第 {0} 项", i + 1), () => runPrereqItem(name, entry)));
    }
    add(tr("大概都懂了，开始读"), () => runTeaching('walk', { force: false }));
    add(tr("再压短"), () => condenseEntry(entry));
    renderChips(entry, chips.filter((c) => c.op));
  } else if (opId === 'walk') {
    add(tr("继续下一步"), () => continueWalk('continue', entry));
    add(tr("讲简单一点"), () => continueWalk('simpler', entry));
    add(tr("给个例子"), () => continueWalk('example', entry));
    add(tr("重新规划路线"), () => { state.teaching.walk = null; scheduleSessionSave(); runTeaching('walk', { force: true }); });
    add(tr("再压短"), () => condenseEntry(entry));
    renderChips(entry, chips.filter((c) => c.op));
  } else if (opId === 'visual') {
    add(tr("换一个对象"), () => openVisualPicker({ replace: true }));
    add(tr("讲简单一点"), () => sendTeachingPrompt(tr("刚才这个图表/公式讲得有点难，请用更简单的说法再讲一遍重点。")));
    add(tr("再压短"), () => condenseEntry(entry));
    renderChips(entry, chips);
  } else {
    renderChips(entry, chips);
  }

  if (teaching?.name) add(tr("这里没懂"), () => reexplainTeaching(teaching), 'dunno');
}

/* 后台任务不占用前台 busy/stop 状态；失败静默，绝不污染回答或主动确认。 */
const learningMemory = createLearningMemory({
  store: profileStore,
  extract: async (messages) => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000);
    try {
      return await streamChat({ messages, stream: false, temperature: 0, signal: controller.signal, idleMs: 25000 });
    } finally { clearTimeout(timeout); }
  },
});

/** 明确要求保存称呼时，回答必须等实际写入结果，不能把模型承诺当保存回执。 */
async function rememberExplicitIdentity(question, source = null) {
  const facts = explicitIdentityFacts(question);
  if (!facts.length) return '';
  const heading = '【本轮记忆保存结果】';
  if (!profileStore.enabled) return heading + '记忆已关闭，本轮未保存；不能声称已记住。';
  const src = source || { docId: state.doc?.docId || '', paper: state.doc?.name || '', capability: 'chat' };
  try {
    const saved = await profileStore.update((current) => withMemoryObservations(current, facts, { source: src, at: nowISO() }));
    if (!facts.every(fact => saved.items.some(item => item.memory?.kind === 'identity'
      && item.memory.scope === 'global' && item.level === fact.level))) {
      return heading + '保存期间记忆已被修改或删除，本轮称呼当前未保存；不能声称已记住，以当前记忆卡片为准。';
    }
    return heading + '已保存到长期记忆，记忆卡片可查看。可以简短确认已记住称呼；不要主动播报时间或解释内部规则。';
  } catch (error) {
    toast(tr('记忆保存失败：{0}', error.message), 'err', 5000);
    return heading + '保存失败，本轮称呼未能保存；应明确告知未保存，不能声称已记住或编造保存时间。';
  }
}

async function scheduleMemoryExtraction({ question = '', answer = '', history = [], topic = '', source = null, capability = 'chat', identityHandled = false } = {}) {
  if (!Settings.ready || !profileStore.enabled) return Promise.resolve();
  const src = source || { docId: state.doc?.docId || '', paper: state.doc?.name || '', capability };
  // 已处理的称呼不重复保存/提取，避免用户刚删掉的卡片被回答结束后的任务重新添加。
  if (explicitIdentityFacts(question).length) {
    if (!identityHandled) await rememberExplicitIdentity(question, src);
    return;
  }
  return learningMemory.observe({ question, answer, history, topic, source: src });
}

/** 反馈直接走正常追问，由后台从用户的明确原话更新理解边界。 */
function reexplainTeaching(teaching) {
  state.teaching.current = teaching;
  sendTeachingPrompt(tr("这里没懂：「") + teaching.name + tr("」没听懂。请先不往下推进，换一种更基础的说法，从我可能缺的最基础的一步讲起，并给一个最小例子。"));
}

/** 点列表里的某一项：单独讲这一项前置知识 */
async function runPrereqItem(name, listEntry) {
  if (!state.doc || state.busy) return;
  const item = findItem(profileStore.data, name);
  const teaching = {
    kind: 'prereq-item', name,
    level: item?.level || '',
    boundary: item?.boundary || '能用自己的话说清它是什么、本文为什么需要它',
    page: viewer?.current || null,
  };
  const extraUser = [
    `【用户点开的前置知识】${name}`,
    '【要求】只讲这一项，不要重复整份清单；结尾回到论文原文（章节 + 页码）。',
  ].join('\n');
  await runTeaching('prereq', {
    force: true, extraUser, ask: tr("讲第几项：{0}", name), tag: `先懂一点：${name}`,
    teaching,
  });
}

/** 压缩上一条回答（「再压短」） */
async function condenseEntry(entry) {
  if (!state.doc || state.busy) return;
  const rec = entry.root.__sessionRecord;
  const answer = String(rec?.text || '').trim();
  if (!answer) return;
  if (!ensureReady()) return;
  const shortEntry = addEntry({ block: 'chat', tag: '精简版', kind: 'assistant' });
  const target = streamTarget(shortEntry.body);
  const ctl = makeController();
  if (!ctl) return;
  setBusy(true, tr("0s · 精简版"));
  let received = '';
  try {
    const full = await chat({
      messages: condenseMessages({ answer, docTitle: state.doc?.name }),
      signal: ctl.signal,
      onDelta: (piece, all) => { received = all; target.push(all); },
      onTick: (ms) => setBusy(true, tr("{0}s · 精简版", (ms / 1000).toFixed(0))),
    });
    target.done(full);
    finishEntry(shortEntry, full, { page: rec?.page || viewer.current, onRetry: () => condenseEntry(entry) });
  } catch (e) {
    if (isAbort(e)) { target.done(received); finishEntry(shortEntry, received, { status: 'stopped' }); }
    else { target.fail(errText(e)); addFailureRetry(shortEntry, errText(e), () => condenseEntry(entry)); }
  } finally {
    if (state.abort === ctl) { state.abort = null; state.abortReason = ''; setBusy(false); }
  }
}


/**
 * 点「继续下一步 / 讲简单一点 / 给个例子」。
 * 三类操作共用一条续讲链路，只有 system 与用户指令不同；「继续」才推进 step。
 */
async function continueWalk(kind, entry) {
  if (!await allowEdit(tr("问答"))) return;
  if (!state.doc || state.busy) return;
  const walk = activeWalk();
  if (!walk) { toast(tr("教学进度已失效，请重新点「带我一步步读」"), 'err', 3200); return; }
  if (!ensureReady()) return;
  const nextStep = walk.step + 1;
  const instruction = kind === 'continue' ? tr("继续下一步。")
    : kind === 'example' ? tr("这一步给一个具体例子，不要推进到下一步。")
      : tr("这一步讲简单一点，不要推进到下一步。");
  const sys = kind === 'continue' ? WALK_CONTINUE_SYS : walkReteachSys(kind);
  const tag = kind === 'continue' ? tr("第 {0} 步", nextStep) : (kind === 'example' ? tr("给个例子") : tr("讲简单一点"));
  const newEntry = addEntry({ block: 'chat', tag, kind: 'assistant', retry: { kind: 'teaching', docId: state.doc.docId, opId: 'walk', block: 'chat' } });
  const target = streamTarget(newEntry.body);
  const ctl = makeController();
  if (!ctl) return;
  setBusy(true, `0s · ${tag}`);
  let received = '';
  try {
    const ctx = await buildDocContext(tr("继续下一步"), '', { forTeaching: true, page: viewer.current });
    const history = walk.messages.map((m) => ({ role: m.role, content: String(m.content || '').slice(0, 12000) }));
    const messages = teachMessages({ sys, ask: instruction }, {
      docTitle: paperPromptTitle(),
      fullText: ctx?.text,
      digest: state.docDigest,
      history,
      ask: instruction,
      pageImages: ctx?.pageImages || [],
      profileBlock: teachingProfileBlock(instruction),
    });
    attachPageImages(messages, ctx?.pageImages);
    warnIfNoVisionModel((ctx?.pageImages || []).length > 0);
    const full = await chat({
      messages,
      signal: ctl.signal,
      onDelta: (piece, all) => { received = all; target.push(all); },
      onTick: (ms) => setBusy(true, `${(ms / 1000).toFixed(0)}s · ${tag}`),
    });
    const split = splitPrtBlock(full);
    const clean = split.text || full;
    target.done(clean);
    finishEntry(newEntry, clean, { page: viewer.current });
    // 只有「继续」才推进；讲简单/给例子仍停在这一步
    walk.messages.push({ role: 'user', content: instruction }, { role: 'assistant', content: clean });
    if (kind === 'continue') walk.step = nextStep;
    walk.updatedAt = nowISO();
    scheduleSessionSave();
    renderTeachingExtras(newEntry, { opId: 'walk', chips: split.chips, teaching: null });
    if (kind !== 'continue') scheduleMemoryExtraction({ question: instruction, answer: clean,
      history, topic: String(walk.route?.[walk.step - 1]?.title || ''),
      source: { docId: walk.docId, paper: state.doc?.name || '', capability: 'walk:' + kind } });
  } catch (e) {
    if (isAbort(e)) {
      target.done(received);
      finishEntry(newEntry, received, { status: 'stopped', onRetry: () => continueWalk(kind, newEntry) });
    } else {
      target.fail(errText(e));
      addFailureRetry(newEntry, errText(e), () => continueWalk(kind, newEntry));
    }
  } finally {
    if (state.abort === ctl) { state.abort = null; state.abortReason = ''; setBusy(false); }
  }
}

/** 「带我一步步读」首轮结束：初始化/覆盖教学进度 */
function startWalkSession(cleanText, entry) {
  const walk = activeWalk() || { docId: state.doc.docId, sid: walkSid(), step: 0, messages: [] };
  walk.step = 1;
  walk.updatedAt = nowISO();
  walk.routeCount = (String(cleanText).match(/^\s*(?:\d+[.、)]|[-*])\s+/gm) || []).length || null;
  // 首轮消息：用户初始任务 + 助手回答（续讲时作为历史发回模型）
  walk.messages = [
    { role: 'user', content: tr("带我一步步读这篇论文：先给路线，再开始第一步。") },
    { role: 'assistant', content: String(cleanText || '').slice(0, 12000) },
  ];
  state.teaching.walk = walk;
  scheduleSessionSave();
}


/** 确保整篇文本已抽出（对象识别要用；不触发模型索引） */
async function ensureDocTextForObjects() {
  if (state.docText && state.docTextDoc === state.doc?.docId) return state.docText;
  if (!viewer?.pdf) return '';
  try {
    const text = await viewer.getAllText();
    if (state.doc?.docId) { state.docText = text; state.docTextDoc = state.doc.docId; }
    return text;
  } catch { return state.docText || ''; }
}

async function openVisualPicker({ replace = false } = {}) {
  if (!state.doc || !viewer?.pdf) { toast(tr("先打开一篇论文"), 'err', 3000); return; }
  const menu = $('#opsMenu');
  if (!menu) return;
  menu.classList.remove('hidden');
  menu.replaceChildren(el('div', { class: 'ops-head' },
    el('div', { class: 'ops-head-title', text: tr("讲懂图表与公式") }),
    el('div', { class: 'ops-head-note', text: tr("正在读取第 {0} 页的对象…", viewer.current) })));
  const docText = await ensureDocTextForObjects();
  const page = viewer.current;
  const objects = detectPageObjects(pageTextOf(docText, page), page);
  const fullList = () => {
    const all = collectDocObjects(docText);
    menu.replaceChildren(
      el('div', { class: 'ops-head' },
        el('div', { class: 'ops-head-title', text: tr("全文的图表与公式") }),
        el('div', { class: 'ops-head-note', text: tr("选一个：会先跳到那一页，再讲懂它") })),
      el('button', { type: 'button', class: 'ops-back', text: tr("← 回到当前页"), onclick: () => openVisualPicker({ replace: true }) }),
      ...(all.length ? all.map((obj) => el('button', {
        type: 'button', class: 'ops-item ops-obj',
        onclick: () => { hideOpsMenu(); jumpToPageWithHistory(Number(obj.page) || page, { smooth: true }); setTimeout(() => runVisual(obj), 260); },
      },
      el('span', { class: 'ops-icon' }, iconEl(obj.kind === 'table' ? 'chart' : obj.kind === 'formula' ? 'formula' : 'explain')),
      el('span', { class: 'ops-text' },
        el('span', { class: 'ops-title', text: `${obj.label}${obj.page ? tr(" · 第 {0} 页", obj.page) : ''}` }),
        el('span', { class: 'ops-hint', text: obj.title || obj.snippet || tr("查看并解释") })))) : [
        el('div', { class: 'ops-empty', text: tr("未找到图表编号。可以截图提问。") }),
      ]),
    );
  };
  const head = [
    el('div', { class: 'ops-head-title', text: tr("讲懂图表与公式") }),
    el('div', { class: 'ops-head-note', text: tr("第 {0} 页 · 选择要理解的图表或公式", page) }),
  ];
  const items = objects.map((obj) => el('button', {
    type: 'button', class: 'ops-item ops-obj',
    onclick: () => { hideOpsMenu(); runVisual(obj); },
  },
  el('span', { class: 'ops-icon' }, iconEl(obj.kind === 'table' ? 'chart' : obj.kind === 'formula' ? 'formula' : 'explain')),
  el('span', { class: 'ops-text' },
    el('span', { class: 'ops-title', text: obj.label }),
    el('span', { class: 'ops-hint', text: obj.title || obj.snippet || tr("查看并解释") }))));
  const extras = [
    el('button', { type: 'button', class: 'ops-back', text: tr("看全文的图表清单"), onclick: fullList }),
  ];
  if (!objects.length) {
    menu.replaceChildren(
      el('div', { class: 'ops-head' }, ...head),
      el('div', { class: 'ops-empty', text: tr("第 {0} 页未找到图表或公式编号。", page) }),
      el('button', { type: 'button', class: 'ops-back', text: tr("看全文的图表清单"), onclick: fullList }),
      el('div', { class: 'ops-empty', text: tr("用输入框旁的截图按钮，选中想问的区域。") }),
    );
    return;
  }
  if (objects.length === 1) {
    hideOpsMenu();
    runVisual(objects[0]);
    return;
  }
  menu.replaceChildren(el('div', { class: 'ops-head' }, ...head), ...items, ...extras);
}

/** 选中对象后真正跑「讲懂图表与公式」 */
async function runVisual(obj) {
  if (!state.doc || !viewer?.pdf) { toast(tr("先打开一篇论文"), 'err', 3000); return; }
  const page = Number(obj.page) || viewer.current;
  let pageText = pageTextOf(state.docText || '', page);
  if (!pageText) {
    await ensureDocTextForObjects();
    pageText = pageTextOf(state.docText || '', page);
  }
  const kindName = obj.kind === 'table' ? tr("表格") : obj.kind === 'formula' ? tr("公式") : obj.kind === 'algorithm' ? tr("算法") : tr("图");
  const extraUser = [
    `【当前页】p.${page}`,
    `【用户选择的对象】${obj.label}（${kindName}）${obj.title ? `：${obj.title}` : ''}`,
    '【当前页识别出的对象】' + (detectPageObjects(pageText, page).map((o) => o.label).join('、') || '（只有这一个）'),
    '【当前页文本（供定位；图内标签可能缺失）】',
    '"""',
    String(pageText || '').slice(0, 8000),
    '"""',
  ].join('\n');
  const teaching = { kind: `visual-${obj.kind}`, name: obj.label, boundary: '知道这个图/表/公式在表达什么、怎么看', page };
  await runTeaching('visual', {
    force: true, extraUser, ask: tr("讲懂第 {0} 页的 {1}", page, obj.label),
    tag: `讲懂：${obj.label}`, teaching,
  });
}

/** 深入阅读按钮的「后续建议」标签（保留给自动化测试识别） */
function teachingDeepButtons() { return [tr("看实验够不够"), tr("它有什么局限")]; }

/**
 * 恢复会话时给教学条目补回按钮（普通 finishEntry 只画「复制 / 填笔记 / 重新生成」）。
 * 只补静态按钮，不再重新请求模型。
 */
function restoreTeachingEntry(entry, row) {
  if (!row || row.kind === 'user') return;
  const op = TEACHING_OPS.find((o) => o.title === row.tag);
  const teach = row.teaching || null;
  const chips = Array.isArray(row.chips) ? sanitiseChips(row.chips) : [];
  if (op) {
    renderTeachingExtras(entry, { opId: op.id, chips, teaching: teach });
    if (op.id === 'walk' && activeWalk() && row.tag === TEACHING_OPS.find((o) => o.id === 'walk').title) {
      // 首轮回答：初始化 walk（老的存档没有 teaching 字段也能接上）
      if (!activeWalk()) startWalkSession(row.text || entry.root.__sessionRecord?.text || '', entry);
    }
  } else if (row.tag === '精简版') {
    // 无需额外按钮
  } else if (teach) {
    renderTeachingExtras(entry, { opId: 'prereq', chips, teaching: teach });
  }
}

/**
 * 跑一个操作。
 * 材料走 buildDocContext()：它已经处理好「全文 / 超长降级成索引+相关段落 / 按 docId 缓存」，
 * 操作不需要各自再实现一遍。
 */
async function runOperation(opId, { force = false, block = 'chat', retryEntry = null } = {}) {
  if (!await allowEdit(block === 'translate' ? tr("译文") : tr("问答"))) return;
  const op = opById(opId);
  if (!op) return null;
  if (!state.doc || !viewer?.pdf) { toast(tr("先打开一篇论文"), 'err', 3000); return null; }
  if (state.busy) { toast(tr("正在生成中，等它跑完或者点停止"), 'err', 3000); return null; }

  const docId = state.doc.docId;
  const cacheKey = `${docId}:${opId}:${responseLanguage()}`;
  const hit = state.opsCache.get(cacheKey);

  // 已经跑过就直接用缓存，不再花钱（除非点「重新生成」）
  if (hit && !force) {
    const existing = [...state.sessionEntries].reverse().find((x) => x?.block === block && x?.tag === op.title
      && x?.status === 'complete' && (x.retry?.opId === opId || String(x.text || '') === String(hit.text || '').slice(0, 12000)));
    if (existing) {
      state.opsDone[opId] = true;
      focusExistingResult(existing, tr(op.title));
      return hit;
    }
    // 旧会话可能只保留了缓存而没有 DOM 记录：复用缓存，不凭空追加第二条结果。
    state.opsDone[opId] = true;
    toast(tr("「{0}」已恢复，点「重新生成」可以重跑", tr(op.title)), 'ok', 3000);
    return hit;
  }

  if (!ensureReady()) return null;
  const entry = retryEntry || addEntry({ block, tag: op.title,
    retry: { kind: 'operation', docId, opId, block } });
  if (retryEntry) {
    entry.body.replaceChildren();
    entry.acts.replaceChildren();
    entry.acts.classList.add('hidden');
    entry.root.classList.remove('err', 'error');
    entry.root.querySelectorAll('.entry-meta, .source-details, .src-list').forEach((node) => node.remove());
    const record = entry.root.__sessionRecord;
    if (record) { record.text = ''; record.meta = ''; record.status = 'pending'; }
  }
  const target = streamTarget(entry.body);
  const ctl = makeController();
  if (!ctl) return null;
  setBusy(true, `0s · ${tr(op.title)}`);
  let received = '';
  try {
    const ctx = await buildDocContext(op.ask, '', { forTeaching: true, page: viewer.current });
    const scanned = !!ctx?.profile?.scanned || ctx?.mode === 'scan-digest' || ctx?.mode === 'scan';
    const citationMat = citationMaterialsFor({
      docCtx: ctx, scanned, pending: { firstPage: viewer.current, reading: null }, pageRole: 'screen',
    });
    activeCitationPlan = null;
    const messages = opMessages(op, {
      docTitle: paperPromptTitle(),
      fullText: ctx?.text,
      digest: state.docDigest,
      pageImages: ctx?.pageImages || [],
      profileBlock: teachingProfileBlock(op.ask),
      availablePages: citationMat.availablePages,
    });
    attachPageImages(messages, ctx?.pageImages);
    warnIfNoVisionModel((ctx?.pageImages || []).length > 0);
    const full = await chat({
      messages,
      signal: ctl.signal,
      onDelta: (piece, all) => { received = all; target.push(all); },
      onTick: (ms) => setBusy(true, `${(ms / 1000).toFixed(0)}s · ${tr(op.title)}`),
    });
    if (state.doc?.docId !== docId) return null;
    await auditAnswerCitations(full, { availablePages: citationMat.availablePages, scanned });
    if (state.doc?.docId !== docId) return null;
    target.done(full);
    state.opsCache.set(cacheKey, { text: full, at: Date.now(), page: viewer.current });
    state.opsDone[opId] = true;
    if (state.opsDoc !== docId) { state.opsDoc = docId; }
    finishEntry(entry, full, {
      page: viewer.current,
      basis: citationMat.basis,
      onAsk: () => { state.quote = { page: viewer.current, text: full.slice(0, 2000) }; toast(tr("已设为引用，直接提问即可"), 'ok', 2500); },
    });
    entry.acts.append(el('button', { text: tr("重新生成"), onclick: () => runOperation(opId, { force: true, block, retryEntry: entry }) }));
    return { text: full };
  } catch (e) {
    if (state.doc?.docId !== docId) return null;
    if (isAbort(e)) {
      target.done(received);
      finishEntry(entry, received, {
        page: viewer.current, status: 'stopped',
        onRetry: () => runOperation(opId, { force: true, block, retryEntry: entry }),
      });
    } else {
      target.fail(errText(e));
      addFailureRetry(entry, errText(e), () => runOperation(opId, { force: true, block, retryEntry: entry }));
    }
    return null;
  } finally {
    if (state.abort === ctl) { state.abort = null; state.abortReason = ''; setBusy(false); }
  }
}

/** 归一化标题：只留字母数字和汉字，用来判断「这条文献是不是书架里的某篇」 */
function titleKey(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '');
}

/** 书架论文的标题索引。要求 ≥8 个字符：太短的文件名（bert.pdf）误判率太高，不参与匹配 */
function libIndex() {
  const out = [];
  for (const p of state.papers) {
    const key = titleKey(p.name.replace(/\.pdf$/i, ''));
    if (key.length >= 8) out.push({ key, paper: p });
  }
  return out;
}

function findInLibrary(text, idx) {
  const t = titleKey(text);
  if (t.length < 8) return null;
  for (const { key, paper } of idx) if (t.includes(key)) return paper;
  return null;
}

/**
 * 顶部那一行的临时进度。单独存在 state.relHint 里，是为了让 renderRelations() 重绘时
 * 不把进度覆盖掉（以前 relHint 写完就被 renderRelations 的 innerHTML 冲掉，进度一闪而过）。
 */
function relHint(t) {
  state.relHint = t || '';
  const node = $('#relSummary');
  if (node && state.relHint) node.textContent = state.relHint;
}

const REL_STATUS = {
  local: { tag: '书架已有', cls: 'lib', group: 'lib' },
  idle: { tag: '', cls: '', group: 'todo' },
};
const REL_GROUPS = [
  { id: 'lib', title: tr("书架已有") },
  { id: 'todo', title: tr("其他参考文献") },
];
function relKey(ref) {
  return String(Number(ref?.num) || 0) + ':' + String(ref?.text || '').slice(0, 60);
}
function relStatusOf(docId, ref) { return ref?.lib ? 'local' : 'idle'; }

/**
 * 换论文：代际 +1。所有异步收尾都必须过 relStale 这一关。
 * 「↻ 重新解析」不走这里（它不换论文，在途查询要能落回新列表）。
 */
function relBumpGen() {
  state.relGen = (state.relGen || 0) + 1;
  state.refsSeq = (state.refsSeq || 0) + 1;   // 旧的解析也一并作废
  return state.relGen;
}

/** 这次异步是不是属于已经被换掉的那篇论文 */
function relStale(docId, gen) {
  return gen !== state.relGen || !docId || docId !== state.doc?.docId;
}

/** 视图状态（搜索词 / 分组折叠）：只活在内存里，切论文重置 */
function relView() {
  if (!state.relView) resetRelView();
  return state.relView;
}

function resetRelView() {
  state.relView = { q: '', fold: { lib: false, pdf: false, todo: false } };
}

/** 条目里的年份（搜索用）：取最后一个 4 位年份 */
function relYear(text) {
  const m = String(text || '').match(/(?:19|20)\d{2}/g);
  return m ? Number(m[m.length - 1]) : 0;
}

async function buildRelations({ force = false } = {}) {
  if (!state.doc || !viewer?.pdf) { renderRelations(); return; }
  const docId = state.doc.docId;
  if (!force && state.refsDoc === docId) { renderRelations(); return; }
  if (state.refsParsing === docId) return;      // 同一篇已经有一趟在解析，别重复起
  const myGen = state.relGen;
  // 「解析 vs 解析」的先后：连点两次 ↻ 时，只有最后发起的这次算数
  const mySeq = (state.refsSeq = (state.refsSeq || 0) + 1);
  const parseStale = () => relStale(docId, myGen) || mySeq !== state.refsSeq;
  relHint(tr("正在解析本文的参考文献…"));
  state.refsParsing = docId;
  try {
    const refs = await viewer.findAllReferences((p, total, n) => {
      if (parseStale()) return;
      relHint(tr("正在解析参考文献… p.{0}/{1}（已找到 {2} 条）", p, total, n));
    });
    if (parseStale()) return;                     // 代际 + docId + 本次解析序号，三重校验
    const idx = libIndex();
    for (const r of refs) {
      r.lib = findInLibrary(r.text, idx);
    }
    state.refs = refs;
    state.refsDoc = docId;
    viewer.setReferencePages(refs);
  } catch {
    if (parseStale()) return;
    state.refs = [];
    state.refsDoc = docId;
    viewer.setReferencePages([]);
  } finally {
    if (state.refsParsing === docId) state.refsParsing = null;
  }
  relHint('');
  renderRelations();
}

/**
 * 「参考文献」是按需整理的唯一入口：只有用户真的打开这一块（点标题栏展开、点左栏的
 * 参考文献图标、点左栏图标坞）时才解析，打开论文本身不再在后台跑全文引用抽取。
 * 已经在解析 / 已经解析过这一篇时什么都不做。
 */
function ensureRelationsBuilt({ force = false } = {}) {
  if (!state.doc || !viewer?.pdf) return;
  if (!force && (state.refsDoc === state.doc.docId || state.refsParsing === state.doc.docId)) return;
  buildRelations({ force });
}

/** 把工具条控件对齐到内存里的视图状态（值相同就不写，免得把光标顶到末尾） */
function syncRelTools(view) {
  const q = $('#relSearch');
  if (q && q.value !== view.q) q.value = view.q;
}

/** 按搜索词过滤：编号 / 条目文本 / 年份 */
function relMatch(ref, q) {
  if (!q) return true;
  if (String(ref.num).includes(q) || `[${ref.num}]`.includes(q)) return true;
  if (String(ref.text || '').toLowerCase().includes(q)) return true;
  const y = relYear(ref.text);
  return y > 0 && String(y).includes(q);
}

function showRefDetail(ref) {
  if (!ref) return;
  showCiteBox(ref.num, ref, null, { canReturn: false });
}

/** 一行引用：结构与阶段 2 完全一致（.rt > .rn + 文本，.rrow > .rbtn + .rel-tag），只是多了一个「点行开详情」 */
function relItemRow(docId, row) {
  const { ref: r, status } = row;
  const meta = REL_STATUS[status] || REL_STATUS.idle;

  const rr = el('div', { class: 'rrow' });

  if (status === 'local') {
    rr.append(el('button', {
      class: 'rbtn primary', text: tr("打开"),
      onclick: () => openDoc({ name: r.lib.name, url: r.lib.url, docId: r.lib.docId }),
    }));
  } else {
    rr.append(el('button', {
      class: 'rbtn', text: tr("浏览器搜索论文"),
      onclick: () => searchPaperInBrowser(r),
    }));
  }
  if (meta.tag) rr.append(el('span', { class: 'rel-tag ' + meta.cls, text: tr(meta.tag) }));
  rr.append(el('span', { class: 'rel-tag', text: `p.${r.page}` }));

  const li = el('li', {
    class: 'rel-item',
    dataset: { key: relKey(r), status },
    onclick: (e) => { if (!e.target.closest('button, a')) showRefDetail(r); },
  },
    el('div', { class: 'rt', title: tr("{0}\n（点这一行看详情）", r.text) },
      el('span', { class: 'rn', text: `[${r.num}]` }),
      document.createTextNode(r.text)),
    rr);
  return li;
}

/** 一个可折叠分组：标题带计数，组内是 .rel-item */
function relGroupEl(group, rows, view) {
  const folded = !!view.fold[group.id];
  const head = el('button', {
    class: 'rel-group-head', type: 'button', dataset: { group: group.id },
    'aria-expanded': folded ? 'false' : 'true',
  },
    el('span', { class: 'rg-caret' }, iconEl('caret-down', { size: 14 })),
    el('span', { class: 'rg-title', text: group.title }),
    el('span', { class: 'rg-count', text: `(${rows.length})` }));
  const ul = el('ul', { class: 'rel-group-list' });
  for (const row of rows) ul.append(relItemRow(state.doc.docId, row));
  const li = el('li', {
    class: `rel-group${folded ? ' collapsed' : ''}`,
    dataset: { group: group.id },
  }, head, ul);
  return li;
}

function renderRelations() {
  const sum = $('#relSummary');
  const list = $('#relList');
  const cnt = $('#relCount');
  if (!sum || !list) return;
  const view = relView();
  syncRelTools(view);

  if (!state.doc) {
    sum.textContent = tr("打开一篇论文后，打开这一块时整理");
    list.replaceChildren();
    if (cnt) cnt.textContent = '';
    return;
  }
  const docId = state.doc.docId;
  const refs = state.refsDoc === docId ? state.refs : null;
  if (!refs) {
    sum.textContent = state.relHint || tr("还没整理，点右上角 ↻");
    list.replaceChildren();
    if (cnt) cnt.textContent = '';
    return;
  }

  // 每条引用的显式状态 → 三个引用分组
  const rows = refs.map((ref) => ({ ref, status: relStatusOf(docId, ref) }));
  const byGroup = { lib: [], todo: [] };
  for (const row of rows) (byGroup[REL_STATUS[row.status]?.group || 'todo']).push(row);

  const bits = [
    tr("本文引用 <b>{0}</b> 篇", refs.length),
    tr("书架已有 <b>{0}</b> 篇", byGroup.lib.length),
    tr("书架外文献 <b>{0}</b> 条", byGroup.todo.length),
  ];
  // 进度里可能带文件名，一律走 textContent，不进 innerHTML
  if (state.relHint) sum.textContent = state.relHint;
  else sum.innerHTML = bits.join(' · ');
  if (cnt) cnt.textContent = refs.length ? `(${refs.length})` : '';

  const out = [];
  // 结论行：`.rel-cited` 这个类与文案都保持不变
  if (refs.length) {
    const h = el('li', { class: 'rel-cited' });
    h.innerHTML = byGroup.lib.length
      ? tr("本文引用了书架里的：{0}", byGroup.lib.map((x) => `<b>${esc(x.ref.lib.name.replace(/\.pdf$/i, ''))}</b>`).join('、'))
      : tr("本文没有引用书架里已有的论文");
    out.push(h);
  }

  for (const group of (refs.length ? REL_GROUPS : [])) {
    const rowsG = byGroup[group.id].filter((x) => relMatch(x.ref, view.q));
    // 有搜索词时空组不画（0 条没有信息量）；没有搜索词时三组都出现，
    // 哪怕是 0 —— 用户要看得到「一条都没有」这个结论
    if (!rowsG.length && view.q) continue;
    out.push(relGroupEl(group, rowsG, view));
  }

  list.replaceChildren(...out);

  if (!refs.length) {
    list.append(el('li', { class: 'empty', text: tr("未识别到参考文献。可选中正文中的引用查询；扫描件可截图提问。") }));
  }
}

function initRelations() {
  // ↻ = 用户明确要重解析（唯一会 force 的入口）
  $('#relRescan').onclick = () => {
    state.refsDoc = null;
    state.refsParsing = null;
    ensureRelationsBuilt({ force: true });
  };
  // 搜索：只改内存里的视图状态再重绘，不写 localStorage
  const q = $('#relSearch');
  if (q) q.addEventListener('input', () => { relView().q = q.value.trim().toLowerCase(); renderRelations(); });
  // 分组折叠用事件委托 —— 列表每次重绘都会 replaceChildren，逐组绑监听会全丢
  $('#relList').addEventListener('click', (e) => {
    const head = e.target.closest('.rel-group-head');
    if (!head) return;
    const g = head.dataset.group;
    const v = relView();
    v.fold[g] = !v.fold[g];
    renderRelations();
  });
  renderRelations();
}


function openExternal(target) {
  const u = String(target || '').trim();
  // mailto: 只来自 PDF 正文里的链接（pdf-links.js 已校验），后端同样只放行这三种
  if (!/^(?:https?:\/\/|mailto:)/i.test(u)) return false;
  // 本地应用自身的 URL 必须留在 WebView 内，不能被当成外链交给 /api/open-url ——
  // 否则点应用内的链接会莫名其妙跳到系统浏览器里。
  try {
    if (new URL(u, location.href).origin === location.origin) return false;
  } catch { return false; }
  fetch(`/api/open-url?url=${encodeURIComponent(u)}`)
    .then((r) => { if (!r.ok) throw new Error(String(r.status)); })
    .catch(() => {
      // 后端打不开时至少把地址给用户，不至于点了一点反馈都没有
      copyText(u);
      toast(tr("打不开系统浏览器，链接已复制到剪贴板"), 'err', 5000);
    });
  return true;
}

/**
 * 测试用：量一量画出来的「选中方块」是不是真的压在选中的文字上。
 * 做法是拿选区里的几个词去正文里找对应的 span，再看每个 span 的中心有没有被方块盖住。
 * 缩放之后浏览器自己的选区已经没了，所以只能这样独立地验。
 */
function selectionAlignProbe() {
  const marks = [...document.querySelectorAll('.sel-mark')].map((m) => m.getBoundingClientRect());
  const sel = state.selection;
  if (!sel || !marks.length) return { marks: marks.length, total: 0, hit: 0, ratio: 0 };
  const pageEl = document.querySelector(`.page[data-page="${sel.page}"]`);
  const spans = pageEl ? [...pageEl.querySelectorAll('.textLayer span:not(.markedContent)')] : [];
  const words = String(sel.cleanText || '').split(/\s+/).filter((w) => w.length >= 4).slice(0, 8);
  let hit = 0;
  for (const w of words) {
    const span = spans.find((s) => (s.textContent || '').includes(w));
    if (!span) continue;
    const r = span.getBoundingClientRect();
    const cx = (r.left + r.right) / 2;
    const cy = (r.top + r.bottom) / 2;
    if (marks.some((m) => cx >= m.left - 4 && cx <= m.right + 4 && cy >= m.top - 4 && cy <= m.bottom + 4)) hit++;
  }
  return { marks: marks.length, total: words.length, hit, ratio: words.length ? hit / words.length : 0 };
}

function initExternalLinks() {
  // 捕获阶段拦，抢在别的处理函数之前
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
    const a = e.target?.closest?.('a[href]');
    if (!a) return;
    const href = a.getAttribute('href') || '';
    if (!/^https?:\/\//i.test(href)) return;    // 站内相对链接照常走
    e.preventDefault();
    openExternal(href);
  }, true);

  // window.open 也走同一条路（看大图之类用的是它）
  const nativeOpen = window.open.bind(window);
  window.open = (target, ...rest) => {
    if (typeof target === 'string' && openExternal(target)) return null;
    return nativeOpen(target, ...rest);
  };
}

/** 只在用户已经贴着「最新」时才自动跟随，往回翻旧结果时不抢滚动条。
 *  方向感知：译文块是 column-reverse（最新在 scrollTop = 0），问答流是普通列（最新在底部）。 */
function scrollBody(node) {
  if (!node || node === state.blockMeta.translate?.body) return;
  const reversed = node.dataset?.reversed === '1'
    || getComputedStyle(node).flexDirection === 'column-reverse';
  const near = reversed
    ? node.scrollTop < 100
    : node.scrollHeight - node.scrollTop - node.clientHeight < 100;
  if (near) requestAnimationFrame(() => { scrollToNewest(node); });
}

function scrollEntryToTop(body, entry) {
  if (!body || !entry) return;
  requestAnimationFrame(() => {
    if (!body.isConnected) return;
    const reversed = body.dataset?.reversed === '1'
      || getComputedStyle(body).flexDirection === 'column-reverse';
    if (reversed) {
      // 反转排布：最新那条本来就在最上面，滚到顶就够（不用算 offsetTop）
      body.scrollTop = 0;
    } else if (entry.isConnected) {
      body.scrollTop = Math.max(0, entry.offsetTop);
    }
  });
}

function scrollToNewest(el) {
  const body = el?.closest?.('.ai-body') || el;
  if (!body) return;
  const reversed = body.dataset?.reversed === '1'
    || (typeof getComputedStyle === 'function' && getComputedStyle(body).flexDirection === 'column-reverse');
  body.scrollTop = reversed ? 0 : body.scrollHeight;
}

/** 把「最新那一端在哪个方向」写到容器上（免得每处都去算计算样式）。
 *  译文块 = 新在上（app.js 的 addEntry 用 prepend + style.css 的 margin-bottom:auto），
 *  所以它的「最新」是 scrollTop = 0，与问答流（普通列、最新在底部）相反。 */
function markReversedBodies() {
  for (const id of Object.keys(state.blockEls || {})) {
    const block = state.blockEls[id];
    const body = block?.querySelector?.('.ai-body');
    if (!body) continue;
    const newestOnTop = id === 'translate' || getComputedStyle(body).flexDirection === 'column-reverse';
    body.dataset.reversed = newestOnTop ? '1' : '0';
  }
}

/**
 * 回答正文渲染：先剥掉 prt 隐藏块，再把 〔p.N〕 / 〔p.N–M〕 / 〔p.N‖原文片段〕 变成可点击页码。
 * 带 ‖ 片段的引用点击后会跳到该页并高亮片段（橙色），再点同一个引用可取消。
 * 渲染失败/页码越界时保持普通文字，不影响回答本身。
 */
/**
 * 引用片段的两种形态：
 *  - text：纯文本（用于 data-fragment / title / 纸面高亮匹配）；
 *  - html：原来的行内 HTML（markdown 粗体、KaTeX 公式在片段里也能正常显示）。
 * 只对行内内容保留 HTML；片段被 markdown 段落/列表切断时退回纯文本，避免嵌套块级元素。
 */
function quoteFragmentParts(html) {
  const raw = String(html || '');
  const holder = document.createElement('div');
  holder.innerHTML = raw;
  // 公式片段里 KaTeX 会同时输出 MathML（给读屏）和可见 HTML；纯文本口径只取可见那份，
  // 否则 textContent 会把同一公式拼成「E=mc2E=mc^2E=mc2」。
  const visible = holder.cloneNode(true);
  visible.querySelectorAll('.katex-mathml').forEach((node) => node.remove());
  const text = (visible.textContent || '').replace(/\s+/g, ' ').trim();
  const blocky = /<(?:p|div|ul|ol|li|pre|blockquote|h[1-6]|table|thead|tbody|tr|td|th|section)\b/i.test(raw);
  // 行内片段正常保留 HTML（公式/粗体仍能显示）；块级结构或有异常长文本时退回纯文本
  if (blocky || text.length > 8000) return { text: text.slice(0, 8000), html: escapeHtml(text.slice(0, 8000)) };
  return { text, html: raw.trim() };
}

/* ------------------------------------------------------------ P2.5 Agent 读取内容 */

/** 默认开启（2026-11-01 P2.5 真实 API 验收通过后开启；仍可用 reader.agentRead=0 关掉，失败自动回退） */
const AGENT_READ_DEFAULT = true;
function agentReadEnabled() {
  return readFlag('reader.agentRead', AGENT_READ_DEFAULT);
}

/* 连贯追问的讲法偏好；不再控制模型能否调用工具。 */
const FOLLOW_UP_DIRECT_DEFAULT = true;
function followUpDirectEnabled() {
  return readFlag('reader.followUpDirect', FOLLOW_UP_DIRECT_DEFAULT);
}
/** 工具决策也流式接收：正文可以立即显示，工具参数等接收完整后再执行。 */
async function agentModelCall({ messages, tools, timeoutMs = 60000, signal = null, onDelta, onTick }) {
  return streamChat({ messages, tools, signal, onDelta, stream: true, rawResponse: true, idleMs: timeoutMs,
    onTick: onTick || ((ms) => setBusy(true, `${(ms / 1000).toFixed(0)}s`)) });
}

/** 把图片直接放进首次用户消息，让模型自行决定回答还是查阅。 */
function attachAnswerImages(messages, images = [], pageImages = [], question = '') {
  if (!images.length && !pageImages.length) return;
  const last = messages[messages.length - 1];
  // 多图必须显式建立「标签 → 紧随其后的图片」一一对应。旧做法先把所有标签
  // 合并成一段、再把图片连着追加，导致多张图时来源错配（例如把 Stable 当成单摆）。
  const parts = [{
    type: 'text',
    text: `${last.content}\n\n【多图对应规则】本条消息里的每张图片都是独立材料。按下面编号逐张查看，只能把紧邻编号对应的图作为该项证据；不要把一张图中的文字、物体、页码或结论套用到另一张图。用户截图与论文页图是不同来源，回答时分开说明。\n\n【强制逐图核对】回答前在内部逐张核对图像内容与紧邻标签，先判断图 1 的内容，再判断图 2，以此类推；如果用户问两图差异，只能比较对应序号下实际看到的内容。若某张图不可读取，明确指出具体序号，不要拿另一张图代替。不要输出核对过程，只给结论。`,
  }];
  images.forEach((im, i) => {
    const pageLabel = im.page ? `；截取自第 ${im.page} 页` : '';
    const label = String(im.label || '用户添加的截图').replace(/[\r\n]/g, ' ').slice(0, 100);
    parts.push({ type: 'text', text: `【用户截图 ${i + 1}/${images.length}${pageLabel}${label ? `；${label}` : ''}】下一张图片是此截图。` });
    parts.push({ type: 'image_url', image_url: { url: im.dataUrl } });
  });
  pageImages.forEach((im, i) => {
    const label = String(im.label || (im.page ? tr("第 {0} 页", im.page) : tr("论文页图 {0}", i + 1))).replace(/[\r\n]/g, ' ').slice(0, 120);
    parts.push({ type: 'text', text: `【论文上下文页图 ${i + 1}/${pageImages.length}；${label}】下一张图片是论文页面上下文，不是用户截图。` });
    parts.push({ type: 'image_url', image_url: { url: im.dataUrl } });
  });
  if (question) parts.push({ type: 'text', text: `【读者此刻的问题】${String(question).slice(0, 6000)}${images.length ? '\n请结合本轮新截图与上文讨论对象理解这句追问；先回应图片与本轮问题的对应关系，不要先重讲上一轮概念，也不要脱离上文另起话题。不能默认两张图就是同一问题的两个备选方案。' : ''}` });
  last.content = parts;
}

/** 整篇文本按页切（Agent 的 search_paper / read_page 用；按需抽取一次并缓存） */
async function ensureAgentDocText() {
  const myDoc = state.doc?.docId || null;
  if (!myDoc || !viewer?.pdf) return '';
  if (state.docText && state.docTextDoc === myDoc) return state.docText;
  if (state.docTextPromise) return state.docTextPromise;
  state.docTextPromise = (async () => {
    try {
      const text = await viewer.getAllText();
      if (state.doc?.docId === myDoc) { state.docText = text; state.docTextDoc = myDoc; }
      return text;
    } catch {
      return '';
    } finally {
      state.docTextPromise = null;
    }
  })();
  return state.docTextPromise;
}

/** 在整篇文本里按词频找相关页（Agent 的 search_paper） */
function agentSearchPages(text, query, k = 4) {
  const terms = searchTerms(query).map((t) => t.toLowerCase()).filter((t) => t.length >= 2);
  const pages = [];
  const re = /=====\s*p\.(\d+)\s*=====/g;
  const marks = [];
  let m;
  while ((m = re.exec(text))) marks.push({ page: Number(m[1]), at: m.index, bodyAt: m.index + m[0].length });
  for (let i = 0; i < marks.length; i++) {
    const body = text.slice(marks[i].bodyAt, i + 1 < marks.length ? marks[i + 1].at : text.length);
    const lower = body.toLowerCase();
    let score = 0;
    let firstAt = -1;
    for (const term of terms) {
      let from = 0;
      for (;;) {
        const at = lower.indexOf(term, from);
        if (at < 0) break;
        score += 1;
        if (firstAt < 0 || at < firstAt) firstAt = at;
        from = at + term.length;
      }
    }
    if (score > 0) pages.push({ page: marks[i].page, score, firstAt, body });
  }
  pages.sort((a, b) => b.score - a.score || a.page - b.page);
  return pages.slice(0, k).map((row) => {
    const start = Math.max(0, row.firstAt - 120);
    return { page: row.page, snippet: row.body.slice(start, start + 480).replace(/\s+/g, ' ').trim() };
  });
}

/** Agent 工具运行时（全部只读；不写任何状态，除了「读过哪些页」的记录） */
function createAgentRuntime(pending, { scannedDoc = false, signal = null } = {}) {
  const taskReader = pending.chatReader || viewer;
  const numPages = Number(taskReader?.numPages) || 0;
  const reading = pending.reading || null;
  /* 跨论文读取：papers 文件夹里所有已导入论文（懒加载一次；图片材料收集起来随最终回答一起发） */
  const other = { papers: pending.chatJob?.papers?.map((paper, i) => ({ ...paper, index: i + 1 })) || null, loading: null, images: [] };
  const pageReadings = new Map();
  const readImage = async (key, label, capture, operationSignal = signal) => {
    if (pageReadings.has(key)) return pageReadings.get(key);
    const task = (async () => {
      const shot = await capture();
      const text = await streamChat({
        messages: [{ role: 'user', content: [
          { type: 'text', text: `请读取${label}，忠实转写可见标题、正文、公式和页码，尤其关注用户问题：${String(pending.question || '').slice(0, 3000)}。看不清的内容明确标注，不要猜测。` },
          { type: 'image_url', image_url: { url: shot.dataUrl } },
        ] }], stream: true, temperature: 0, signal: operationSignal, idleMs: 60000,
      });
      return { text: String(text || '').slice(0, 8000), note: '视觉模型对该页的识读，可能有误，无法辨认处未核实' };
    })();
    pageReadings.set(key, task);
    try { return await task; }
    catch (e) { pageReadings.delete(key); throw e; }
  };
  const loadPapers = async () => {
    if (other.papers) return other.papers;
    if (other.loading) return other.loading;
    other.loading = (async () => {
      const r = await fetch('/api/papers', { signal });
      if (!r.ok) throw new Error(`读取 papers 文件夹失败 HTTP ${r.status}`);
      const j = await r.json();
      other.papers = (Array.isArray(j.papers) ? j.papers : []).map((p, i) => ({
        index: i + 1, name: p.name, folder: p.folder || '', path: p.path || p.name,
        docId: p.docId || '', url: p.url || `/api/pdf?path=${encodeURIComponent(p.path || p.name)}`,
      }));
      return other.papers;
    })();
    try { return await other.loading; }
    finally { other.loading = null; }
  };
  const findPaper = (nameArg) => {
    const raw = String(nameArg || '').replace(/\s+/g, ' ').trim();
    const q = raw.toLowerCase();
    const list = other.papers || [];
    const exact = list.filter((p) => p.docId === raw || p.path.toLowerCase() === q);
    if (exact.length === 1) return exact[0];
    const hits = list.filter((p) => p.name.toLowerCase() === q || p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q));
    return hits.length === 1 ? hits[0] : null;
  };
  /** 识读当前页，同页的并发调用共享一次识读。 */
  const attachCurrentPageImage = async (page, options = {}) => {
    const n = Number(page) || 1;
    if (n < 1 || (numPages && n > numPages)) return { page: n, error: tr("页码超出范围（1–{0}）", numPages || '?') };
    try {
      const operationSignal = options.signal || signal;
      return { page: n, ...await readImage(`current:${n}`, `《${pending.sourcePaper?.path || pending.docTitle}》PDF 第 ${n} 页`,
        () => taskReader.capturePageImage(n, { maxDim: 1400, signal: operationSignal }), operationSignal) };
    } catch (e) {
      return { page: n, error: `取第 ${n} 页页图失败：${e?.message || e}` };
    }
  };
  const paperBrief = (p) => ({ name: p.name, folder: p.folder, path: p.path, index: p.index });
  return {
    numPages,
    async discoverPapers(args, options = {}) {
      const operationSignal = options.signal || signal;
      return discoverPapersForQuery(args.query, args.keywords, {
        mode: args.mode, titles: args.titles, aliases: args.aliases,
        useWeb: pending.useWeb, signal: operationSignal,
        timeBudgetMs: Number(window.__agentTestLimits?.discoveryBudgetMs) || 25000,
        onResult: result => {
          if (!operationSignal?.aborted && readingRequestCurrent(pending)) publishPaperDiscovery(pending.entry, result);
        },
      });
    },
    async searchWeb(args, options = {}) {
      if (!pending.useWeb) return { error: '本轮没有开启联网，不能检索网络。用户可在发送范围开启联网。' };
      if (pending.discoveryIntent) return { error: '本次是在寻找论文，必须使用 discover_papers 先核对本地书架。' };
      const results = await webSearch(args.query, options.signal || signal);
      pending.agentWebSources = results;
      return { query: args.query, results };
    },
    /** 跨论文：已加入页图材料（send() 会把它们附到最终回答） */
    extraImages: other.images,
    get hasPageReadings() { return pageReadings.size > 0; },
    async listPapers() {
      const list = await loadPapers();
      return {
        count: list.length,
        papers: list.slice(0, 80).map((p) => ({ index: p.index, name: p.name, folder: p.folder, path: p.path, docId: p.docId })),
        current: pending.sourcePaper?.path || pending.docTitle || '',
        note: '顺序与左侧文件树一致；用户说「第 N 篇」按 index 数。',
      };
    },
    async searchPapers(args = {}, options = {}) {
      const query = String(args.query || '').trim();
      if (query.length < 2) return { error: 'query 至少 2 个字' };
      await loadPapers();
      const scope = args.scope === 'all' || (!pending.docId && !pending.chatJob?.folder) ? 'all' : 'folder';
      try {
        const result = await searchLibraryPages(query, scope, {
          papers: other.papers, maxHits: 60, timeBudgetMs: 18000,
          folder: pending.sourcePaper?.folder ?? pending.chatJob?.folder ?? currentFolderPath(), activeId: pending.sourcePaper?.docId || pending.docId,
          signal: options.signal || signal,
        });
        const hits = result.hits.slice(0, 24).map((h) => ({
          name: h.docName, folder: h.folder, page: h.page, snippet: String(h.snippet || '').slice(0, 420),
        }));
        return {
          query, scope,
          scopeLabel: scope === 'all' ? tr("全部论文") : `当前文件夹（${pending.sourcePaper?.folder || pending.chatJob?.folder || 'papers/'}）`,
          papersScanned: result.scanned, papersTotal: result.total, truncated: result.truncated,
          count: hits.length, hits,
          note: hits.length
            ? (result.truncated ? '结果较多/时间到，只扫了部分论文；缩小范围或换更具体的关键词会更快' : '')
            : '没有命中：可以换关键词（用论文里的原文词），或先用 list_papers 看有哪些论文',
        };
      } catch (e) {
        return { error: `论文库检索失败：${e?.message || e}` };
      }
    },
    async readOtherPaper(args = {}, options = {}) {
      await loadPapers();
      const paper = findPaper(args.name);
      if (!paper) return { error: `没有找到论文「${String(args.name || '').slice(0, 60)}」，请先用 list_papers 看有哪些文件`, papers: (other.papers || []).slice(0, 20).map(paperBrief) };
      const operationSignal = options.signal || signal;
      if (args.query) {
        // 整篇检索（不再只看前 30 页）：命中靠后的章节也能找到
        const result = await paperAccess.search(paper.url, args.query, { signal: operationSignal, timeBudgetMs: 18000, maxHits: 8,
          matchPage: row => pageHitsInPaper(paper, { pages: [row] }, args.query, 8) });
        const hits = result.hits.map(h => ({ page: h.page, snippet: String(h.snippet || '').slice(0, 420) }));
        return {
          name: paper.path || paper.name, folder: paper.folder, numPages: result.numPages, query: args.query, hits,
          scannedPages: result.scanned, truncated: result.truncated,
          note: result.truncated ? '仅检索了部分页面；不能据此认定整篇没有相关内容' : hits.length ? '' : '整篇没有命中，可以换词或直接给 page 读那一页',
        };
      }
      const page = Number(args.page) || 1;
      const row = await paperAccess.readPage(paper.url, page, { signal: operationSignal });
      const text = String(row.text || '').slice(0, 8000);
      return {
        name: paper.path || paper.name, folder: paper.folder, index: paper.index, page, numPages: row.numPages,
        chars: text.length, text,
        scanned: text.length < 40,
        note: text.length < 40 ? '这一页几乎没有文本层（可能是扫描件），可用 read_other_paper_image 取页图' : '',
      };
    },
    async readOtherPaperImage(args = {}, options = {}) {
      await loadPapers();
      const paper = findPaper(args.name);
      if (!paper) return { error: `没有找到论文「${String(args.name || '').slice(0, 60)}」，请先用 list_papers` };
      const page = Number(args.page) || 1;
      const operationSignal = options.signal || signal;
      return { name: paper.path || paper.name, page, ...await readImage(`${paper.path}:${page}`, `《${paper.path || paper.name}》第 ${page} 页`,
        () => renderPdfPageImage(paper.url, page, { signal: operationSignal }), operationSignal) };
    },
    async getReadingState() {
      return {
        docTitle: paperPromptTitle(pending),
        numPages,
        currentPage: pending.sourcePaper || pending.docId ? pending.firstPage || taskReader?.current || null : null,
        scanned: !!scannedDoc,
        hasTextLayer: !scannedDoc,
        selection: reading?.selection ? { page: reading?.focus?.page || null, text: String(reading.selection).slice(0, 600) } : null,
        currentTopic: reading?.inherited ? { page: reading?.focus?.page || null, text: String(reading?.focus?.text || '').slice(0, 600) } : null,
      };
    },
    async readPage(page, options = {}) {
      if (!pending.sourcePaper && !pending.docId) return { error: '没有指定当前论文，请使用 read_other_paper 并提供完整路径。' };
      /* 扫描件没有文本层：不先报错再让模型重试 —— 直接自动改取页图（少一轮往返、过程列表也少一条失败）。 */
      const text = await taskReader.getPageText(page, options);
      if (String(text || "").trim().length < 40) return attachCurrentPageImage(page, options);
      return { page, chars: String(text || '').length, text: String(text || '').slice(0, 6000) };
    },
    async searchPaper(query, options = {}) {
      const paper = pending.sourcePaper || other.papers?.find(p => p.docId === pending.docId);
      if (!paper?.url) return { error: '目标文件不可用，请先用 list_papers 确认文件' };
      const result = await paperAccess.search(paper.url, query, {
        signal: options.signal || signal, timeBudgetMs: 18000, maxHits: 4,
        matchPage: row => pageHitsInPaper(paper, { pages: [row] }, query, 4),
      });
      return { query, pages: result.hits.map(hit => ({ page: hit.page, snippet: hit.snippet })),
        scannedPages: result.scanned, numPages: result.numPages, truncated: result.truncated,
        note: result.truncated ? '仅检索了部分页面；不能据此认定整篇没有相关内容' : result.hits.length ? '' : '没有命中，可以换个词或直接 read_page' };
    },
    async readScanPage(page, options = {}) {
      if (!pending.sourcePaper && !pending.docId) return { error: '没有指定当前论文，请使用 read_other_paper_image。' };
      return attachCurrentPageImage(page, options);
    },
    async readPageImage(page, options = {}) {
      if (!pending.sourcePaper && !pending.docId) return { error: '没有指定当前论文，请使用 read_other_paper_image。' };
      if (!Number.isInteger(page)) return { error: 'page 必须是整数' };
      return attachCurrentPageImage(page, options);
    },
    async readMemory(topic) {
      const items = selectProfileItems(profileStore.data, String(topic), '', 6, { docId: pending.docId || '' });
      return {
        items: items.map(({ item }) => ({
          topic: item.topic, kind: item.memory?.kind || 'knowledge',
          level: item.level.slice(0, 110), boundary: item.boundary.slice(0, 160),
        })),
      };
    },
  };
}

/**
 * 跑一次「AI 自己决定读哪些页」：成功返回 { messages, pages, imagePages, basis, stats }；
 * 不支持 tools / 超时 / 任何异常 → 返回 null（调用方静默回退 P1.5 预装路径）。
 */
async function runAgentReadPath({ pending, reading, context, references, sources, images, scannedDoc, baseMaterials, signal, onStep, onDelta, deferAnswer = false }) {
  // 允许测试注入更短的超时，避免用例等 25 秒
  const limits = window.__agentTestLimits && typeof window.__agentTestLimits === 'object' ? window.__agentTestLimits : {};
  // 跨论文读取要临时打开别的 PDF，比只看当前文档慢，总预算放宽
  // 用户口径（2026-11-02）：工具轮次要够——模型发现读错页／页不够时应该能继续调用，而不是停在最后一轮。
  const totalTimeoutMs = Math.max(1000, Number(limits.totalTimeoutMs) || 1800000);
  const callTimeoutMs = Math.max(500, Number(limits.callTimeoutMs) || Number(Settings.data.idleMs) || 60000);
  try {
    const base = askMessages({ ...baseMaterials, availablePages: baseMaterials.availablePages || [], scopeLabel: tr("AI 自行读取"), objectLabel: objectLabelFor(pending, reading) });
    const system = String(base[0]?.content || '');
    const folderLine = `【目标文件夹】${(pending.sourcePaper?.folder ?? pending.chatJob?.folder ?? '') || 'papers/'}。默认读取本次目标文件及其文件夹的材料；` +
      '用户要求在本文件夹的 PDF 中查找时，应检索并读取当前文件夹里的其他 PDF；用户指定全部论文或其他文件夹时才扩大范围。';
    base[0] = { role: 'system', content: `${system}\n\n${AGENT_SYSTEM_NOTE}\n${folderLine}` };
    base[0].content += `\n【本次目标文件】${pending.sourcePaper?.path || pending.docTitle || '未指定'}。工具 read_page/search_paper 绑定此文件，不随屏幕切换。所有页号默认指 PDF 页面序号，尚未核对印刷页码。`;
    base[0].content += `\n【已导入文件】${(pending.chatJob?.papers || []).slice(0, 80).map(p => p.path || p.name).join('；')}。需要其他文件时按唯一完整路径调用工具。`;
    if (pending.sourcePapers?.length > 1) base[0].content += `\n【本次明确指定多个文件】${pending.sourcePapers.map(p => p.path || p.name).join('；')}。必须分别读取这些文件再比较，首段材料仅来自第一份文件。后续文件用 read_other_paper/read_other_paper_image，不得假定它们内容相同。`;
    base[0].content += pending.sourcePaper || pending.docId
      ? `\n【当前阅读】PDF 共 ${pending.chatReader?.numPages || '?'} 页，所在 PDF 页码 ${pending.firstPage || '?'}；所在页材料为空时可自行决定是否读取页图。`
      : '\n【当前阅读】本轮没有指定论文，不使用屏幕后方的旧论文。你可以正常聊天、查找和读取书架中的论文。';
    base[0].content += `\n【联网权限】${pending.useWeb ? '本轮允许联网。找论文先调用 discover_papers。' : '本轮未开启联网，只查本地；不得声称已经查过网络。'}`;
    if (followUpDirectEnabled()) base[0].content += '\n连贯追问优先沿用上文，是否需要重新查证仍由你判断，不要因为输入只有问号就自动检查论文。';
    if (pending.forceFull) base[0].content += '\n读者要求重新生成，请重新审视前一回答；需要核实时自行调用工具。';
    attachAnswerImages(base, images, pending.chatJob?.initialPageImages || [], pending.question);
    // 多题只共享一次材料读取，解题交给后面的并发请求，避免先完整解一遍又逐题重做。
    const gatherIndex = base.length;
    if (deferAnswer) base.push({ role: 'user', content: '本轮只为上述全部题目收集必要材料，不解题。材料足够时只回复「材料已备齐」，随后程序会逐题发起解答。' });
    const runtime = createAgentRuntime(pending, { scannedDoc, signal });
    const run = await runAgentLoop({
      messages: base,
      runtime,
      callModel: (req) => agentModelCall({ ...req,
        onDelta: deferAnswer ? null : (...args) => { if (!req.signal.aborted && !signal?.aborted && readingRequestCurrent(pending)) onDelta?.(...args); },
        onTick: ms => { if (!req.signal.aborted && !signal?.aborted && (!pending.chatJob || chatJobVisible(pending.chatJob))) setBusy(true, `${(ms / 1000).toFixed(0)}s`); } }),
      signal,
      onStep,
      totalTimeoutMs,
      callTimeoutMs,
      callManagesIdleTimeout: true,
      tools: AGENT_TOOL_SPECS.filter(spec => (pending.sourcePaper || pending.docId
        || !['read_page', 'search_paper', 'read_scan_page', 'read_page_image'].includes(spec.function.name))
        && (pending.useWeb || spec.function.name !== 'search_web')),
    });
    const stats = agentStats(run);
    window.__lastAgent = { ok: run.ok, stats, at: Date.now() };
    const content = String(stripAgentMarkup(run.directContent || '')).trim();
    const readyOnly = /^(?:[（(]?)(?:材料|资料)(?:已|已经)?(?:备齐|读够|齐全|收集完毕|准备好|足够)[了。.!！）)\s]*$/.test(content);
    const directContent = deferAnswer || readyOnly ? '' : content;
    if (signal?.aborted) throw new DOMException(tr("已停止"), 'AbortError');
    if ((!run.ok && !stats.calls) || (stats.calls === 0 && (deferAnswer || !directContent))) return null;
    const messages = run.messages.slice();
    if (deferAnswer) messages.splice(gatherIndex, 1);
    /* 用户口径（2026-11-02）：模型抱怨「本轮材料已经定下、不能再调用」是轮次用完导致的。
       这里把两种结束原因分清楚：正常读完 vs 轮次用完；后者不说「材料已经读够」，并明确禁止再写工具标记。 */
    const forcedHint = !run.ok
      ? '（后续读取或模型请求未完成。保留上面已取得的材料，只据此回答；明确说明未能核实的文件和页码，不得改用其他文件冒充目标材料，也不要重复调用工具。）'
      : run.reason === 'max-rounds'
      ? '（本次工具轮次已经用完。请只基于上面已经读到的材料和初始材料直接给出最终回答；如果确实缺少关键页，直接说明缺哪几页、为什么需要。不要再调用工具，也不要输出工具调用标记或 XML。）'
      : '（材料已经读够，请直接给出最终回答；不要再调用工具，也不要输出工具调用标记或 XML。）';
    messages.push({ role: 'user', content: forcedHint });
    const basisPages = [...new Set(run.pages)].sort((a, b) => a - b);
    return {
      messages,
      // 短答案与不需要工具的直答也可直接采用，不以字数触发第二次生成。
      directContent,
      pages: basisPages,
      imagePages: run.imagePages || [],
      /* 跨论文读取时加入的其它论文页图（已渲染好 dataURL，交给 send() 附到最终请求） */
      extraImages: runtime.extraImages || [],
      hasPageReadings: runtime.hasPageReadings,
      imagesProvided: true,
      basis: pending.entry.root.__sessionRecord.discovery ? tr('本次依据：书架检索与来源结果')
        : stats.calls ? tr("本次依据：AI 自行读取 {0}（{1} 轮 / {2} 次工具）", basisPages.length ? `p.${basisPages.join('、')}` : tr("（未读页）"), run.rounds, stats.calls)
        : images.length ? tr("本次依据：本轮 {0} 张截图与对话", images.length) : tr("本次依据：现有材料与对话"),
      stats,
    };
  } catch (error) {
    if (signal?.aborted || isAbort(error)) throw error;
    return null;
  } finally {
    if (!pending.chatJob || chatJobVisible(pending.chatJob)) setHint('');
  }
}

/* ------------------------------------------------------------ P1.5 引用核验 / 依据回执 */

/** 当前这条回答的引用校验结果（收尾时算一次；渲染器按 raw 查表）。null = 还没算，按旧行为渲染 */
let activeCitationPlan = null;
let lastCitationStats = null;

/** 扫描件的「图片阅读索引」按页取转写文本（格式：===== p.N =====\n…） */
function pageTextFromScanDigest(digest, page) {
  const text = String(digest || '');
  if (!text || !page) return '';
  const re = /=====\s*p\.(\d+)\s*=====/g;
  const marks = [];
  let m;
  while ((m = re.exec(text))) marks.push({ page: Number(m[1]), at: m.index, bodyAt: m.index + m[0].length });
  const i = marks.findIndex((mk) => mk.page === Number(page));
  if (i < 0) return '';
  return text.slice(marks[i].bodyAt, i + 1 < marks.length ? marks[i + 1].at : text.length);
}

/** 本次材料的「对象 / 范围」一句话（给近因指令用） */
function objectLabelFor(pending, reading) {
  const screenshots = (pending?.attachments || []).filter((a) => a.kind === 'image').length;
  if (screenshots) return `本轮新发的 ${screenshots} 张截图与当前问题`;
  const question = String(pending?.question || '');
  if ([...question.matchAll(/(?:^|\n)\s*(?:\(\s*\d+\s*\)|（\s*\d+\s*）|\d+[.、])\s*/g)].length > 1) {
    return '用户输入的全部题目';
  }
  const text = String(reading?.selection || reading?.focus?.text || question)
    .replace(/\s+/g, ' ').trim();
  if (!text) return '读者当前的问题';
  if (reading?.inherited) return `上一轮话题：${text.slice(0, 24)}`;
  if (reading?.selection) return `选中文本：${text.slice(0, 24)}`;
  return text.slice(0, 40);
}

/** Only explicit independent-question requests may be split into parallel calls.
 * Ordinary numbered steps stay together so later steps can use earlier results. */
function splitNumberedQuestions(input) {
  const text = String(input || '');
  const marks = [...text.matchAll(/(?:^|\n)[ \t]*(?:\(\s*(\d+)\s*\)|（\s*(\d+)\s*）|(\d+)[.、])[ \t]*/g)];
  if (marks.length < 2 || marks.some((m, i) => Number(m[1] || m[2] || m[3]) !== i + 1)) return null;
  const intro = text.slice(0, marks[0].index).trim();
  if (!/(?:各题|每题|题目|问题).{0,6}(?:相互独立|互相独立|独立作答|独立回答)|(?:独立的|相互独立|互相独立).{0,6}(?:题目|问题)|\bindependent\s+(?:questions|problems)\b/i.test(intro)) return null;
  return { intro, questions: marks.map((m, i) => text.slice(m.index + m[0].length, marks[i + 1]?.index ?? text.length).trim()) };
}

/** 本次发送范围（整篇 / 当前页 / 联网 / 截图） */
function scopeLabelFor(pending, { scanned = false, images = [] } = {}) {
  const bits = [];
  bits.push(pending?.useFullText ? (scanned ? tr("整篇页图") : tr("整篇")) : (scanned ? tr("当前页页图") : tr("当前页")));
  if (pending?.useWeb) bits.push(tr("联网"));
  if (images?.length) bits.push(tr("{0} 张截图", images.length));
  return bits.join(' + ');
}

/**
 * 程序事实：本次材料真实提供了哪些页（白名单），以及「本次依据」只读回执。
 * 白名单来源：整篇全文的分页标记 / 页图页码 / 所在页上下文里的页标记 / 选区页 / 参考文献页。
 */
function citationMaterialsFor({ docCtx = null, context = '', references = [], scanned = false, pending = null,
  sources = [], images = [], pageRole = '' } = {}) {
  const fullText = docCtx?.mode === 'digest' ? '' : (docCtx?.text || '');
  const pageImages = docCtx?.pageImages || [];
  const scanPages = scanned ? [...pagesFromText(pending?.chatJob ? pending.chatJob.scanDigest : state.scanDigest)] : [];
  const availablePages = collectAvailablePages({
    fullText, pageImages, contexts: context ? [context] : [],
    selectionPage: pending?.reading?.selection ? (pending?.reading?.focus?.page || null) : null,
    focusPage: pending?.reading?.focus?.page || null,
    currentPage: pending?.firstPage || null,
    references, scanPages,
  });
  // 兜底：一个页码都算不出来时（例如索引模式没有分页标记），至少把当前页当白名单，
  // 避免把全部引用都判成非法；真正编出来的页仍然会被拦。
  if (!availablePages.length && pending?.firstPage) availablePages.push(Number(pending.firstPage));
  const basis = [];
  const focusPage = pending?.reading?.focus?.page || null;
  if (pending?.reading?.selection) basis.push(focusPage ? tr("p.{0} 选区", focusPage) : tr("选区"));
  if (context) {
    const p = pending?.firstPage || viewer?.current || viewer?.currentVisiblePage?.() || null;
    const who = pageRole === 'topic' ? tr("话题页") : pageRole === 'explicit' ? tr("指定页") : tr("当前页");
    basis.push(p ? `${who} p.${p}` : who);
  }
  if (docCtx?.mode === 'full') basis.push(tr("整篇原文"));
  else if (docCtx?.mode === 'digest') basis.push(tr("整篇索引"));
  if (pageImages.length) basis.push(tr("p.{0} 页图", pageImages.map((im) => im.page).join('、')));
  if (sources?.length) basis.push(tr("联网 {0} 条", sources.length));
  if (images?.length) basis.push(tr("{0} 张截图", images.length));
  return { availablePages, basis: tr("本次依据：{0}", basis.length ? basis.join(' / ') : tr("仅问题本身")) };
}

/** 引用核验：流式结束后算一次，渲染器按 raw 查表降级/拦截 */
async function auditAnswerCitations(answer, { availablePages = null, scanned = false, reader = viewer, scanDigest = state.scanDigest, publish = true } = {}) {
  try {
    const totalPages = Number(reader?.numPages) || 0;
    const pageTextFor = scanned
      ? (p) => pageTextFromScanDigest(scanDigest, p)
      : (p) => (reader?.getPageText ? reader.getPageText(p) : '');
    const result = await validateCitations(answer, {
      totalPages,
      availablePages: availablePages?.length ? availablePages : null,
      pageTextFor,
      scanned,
    });
    if (publish) { activeCitationPlan = result.plan; lastCitationStats = result.stats; }
    return result;
  } catch {
    if (publish) { activeCitationPlan = null; lastCitationStats = null; }
    return null;
  }
}

/** 教学/操作/解释路径共用：把校验结果写进当前渲染状态，返回统计 */
async function auditForRenderedAnswer(answer, { docCtx = null, context = '', references = [], scanned = false, page = null } = {}) {
  const mat = citationMaterialsFor({
    docCtx, context, references, scanned, pageRole: 'screen',
    pending: { firstPage: page || viewer?.current || null, reading: null },
  });
  await auditAnswerCitations(answer, { availablePages: mat.availablePages, scanned });
  return mat;
}

function decoratePageRefs(html) {
  return transformCitationHtml(html, decorateProsePageRefs);
}

function decorateProsePageRefs(html, restoreMarkup = value => value) {
  const pages = Number((renderingChatJob?.reader || viewer)?.numPages) || 0;
  const plan = renderingChatJob ? renderingChatJob.citationPlan : activeCitationPlan;
  // 组合引用〔p.21–26, p.23, p.37〕：逐项渲染成页码按钮；任何一项越界/被核验拦截时整段保持原文，
  // 避免「一半可点一半是文字」的错位观感。必须在单条引用替换之前跑（单条正则不会误吃组合括号）。
  const listRe = /〔\s*p\s*\.\s*\d{1,4}(?:\s*[–\-—]\s*\d{1,4})?(?:\s*[,，、;；]\s*p\s*\.\s*\d{1,4}(?:\s*[–\-—]\s*\d{1,4})?)+\s*〕/g;
  const itemRe = /p\s*\.\s*(\d{1,4})(?:\s*[–\-—]\s*(\d{1,4}))?/g;
  const combined = String(html || '').replace(listRe, (raw) => {
    const buttons = [];
    const items = new RegExp(itemRe.source, 'g');
    let im;
    while ((im = items.exec(raw))) {
      const a = Number(im[1]);
      const b = im[2] ? Number(im[2]) : null;
      if (!Number.isInteger(a) || a < 1 || (pages && a > pages)) return raw;
      if (b !== null && (!Number.isInteger(b) || b < a || (pages && b > pages))) return raw;
      const decision = plan ? planFor(plan, String(im[0] || '').replace(/\s+/g, '')) : null;
      if (decision && decision.level === 'drop') return raw;
      const label = b !== null ? `p.${a}–${b}` : `p.${a}`;
      if (decision && decision.level === 'page-only') {
        const title = tr("跳到第 {0} 页（原文片段未核对，不画高亮）", a);
        buttons.push(`<button type="button" class="page-ref page-ref-unverified" data-page="${a}"${b ? ` data-page-end="${b}"` : ''} data-unverified="1" title="${escapeHtml(title)}">${label}</button>`);
      } else {
        const title = b !== null ? tr("跳到第 {0}–{1} 页", a, b) : tr("跳到第 {0} 页", a);
        buttons.push(`<button type="button" class="page-ref" data-page="${a}"${b ? ` data-page-end="${b}"` : ''} title="${escapeHtml(title)}">${label}</button>`);
      }
    }
    return buttons.length ? buttons.join(' ') : raw;
  });
  // 兼容模型的各种写法：p. 前后带空格、半角/全角竖线、长破折号；片段长度按「可见文字」算，
  // HTML 上限放宽（行内公式的 KaTeX 标记可能上千字符），避免「带公式的引用不渲染」
  return combined.replace(
    new RegExp(CITATION_RE.source, CITATION_RE.flags),
    (raw, aPipe, bPipe, frag, aPlain, bPlain) => {
      // P1.5：程序核验过的不合法引用不渲染按钮（drop），片段核不上的降级成纯页码（page-only）。
      const decision = plan ? planFor(plan, restoreMarkup(raw)) : null;
      if (decision && decision.level === 'drop') return raw;
      const a = aPipe || aPlain;
      const b = aPipe ? bPipe : bPlain;
      const p = Number(a);
      if (!Number.isInteger(p) || p < 1 || (pages && p > pages)) return raw;
      if (b && (Number(b) < p || (pages && Number(b) > pages))) return raw;
      const rangeAttr = b ? ` data-page-end="${Number(b)}"` : '';
      const label = b ? `p.${a}–${b}` : `p.${a}`;
      if (decision && decision.level === 'page-only') {
        const title = tr("跳到第 {0} 页（原文片段未核对，不画高亮）", p);
        return `<button type="button" class="page-ref page-ref-unverified" data-page="${p}"${rangeAttr} data-unverified="1" title="${escapeHtml(title)}">${label}</button>`;
      }
      const parts = aPipe ? quoteFragmentParts(restoreMarkup(frag)) : null;
      const fragment = parts?.text || '';
      if (!fragment) {
        const title = b ? tr("跳到第 {0}–{1} 页", a, b) : tr("跳到第 {0} 页", a);
        return `<button type="button" class="page-ref" data-page="${p}"${rangeAttr} title="${escapeHtml(title)}">${label}</button>`;
      }
      const title = tr("跳到第 {0} 页并定位原文：{1}", p, fragment.slice(0, 80));
      // 片段必须跟着显示出来：之前只塞进 title，渲染后正文只剩 p.5，引用的原句被「吞掉」了
      //（用户实测：老师手写答案变成连续四个 p.5）。文字保持可选中复制；
      // 只有前面的页码按钮负责跳页 + 高亮。
      return `<button type="button" class="page-ref quote-ref" data-page="${p}"${rangeAttr} data-fragment="${escapeHtml(fragment)}" title="${escapeHtml(title)}">${label}</button>`
        + ` <span class="quote-inline">${parts.html}</span>`;
    });
}

/** 其它论文的引用：〔《文件名》p.N‖原文片段〕 → 可点击标签。
 *  点击会自动打开那篇论文（没打开过就先打开）、跳到第 N 页，有原文片段就画高亮。
 *  注意：必须在 decoratePageRefs 之后跑 —— 当前论文的 〔p.N〕 已经先被处理掉，两边不会互相抢。 */
const OTHER_PAPER_REF_RE = /〔\s*《([^》]{1,160})》\s*(?:p\s*[.．]\s*|第\s*)(\d{1,4})(?:\s*[–\-—−－~～至到]\s*(?:p\s*[.．]\s*|第\s*)?(\d{1,4}))?\s*页?(?:\s*(?:\|\||‖|｜)\s*([^〕]{1,8000}))?\s*〕/gi;
function decorateOtherPaperRefs(html) {
  // Codex answers carry a verification plan keyed by paper + page + quote. Without a
  // plan (the original model path) every resolvable reference renders as before.
  const plan = renderingChatJob?.paperCitationPlan || null;
  return transformCitationHtml(html, (markup, restoreMarkup) => markup.replace(OTHER_PAPER_REF_RE, (raw, name, page, pageEnd, frag) => {
    const p = Number(page);
    const end = pageEnd ? Number(pageEnd) : null;
    const paper = String(name || '').trim();
    if (!paper || !Number.isInteger(p) || p < 1 || (end !== null && end < p)) return raw;
    const parts = frag ? quoteFragmentParts(restoreMarkup(frag)) : null;
    let fragment = parts?.text || '';
    // The renderer sees escaped HTML; the plan was keyed on the answer's plain text.
    const plainName = paper.replace(/&(amp|lt|gt|quot|#39);/g, (_, code) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[code]);
    const decision = plan ? plan.get(paperCitationKey(plainName, p, end, fragment)) || { level: 'page-only' } : null;
    if (decision?.level === 'drop') return raw;
    const unverified = decision?.level === 'page-only';
    // prt paperIds are identities, not names: show the paper's title instead.
    const byId = (state.papers || []).find(row => row.paperId && row.paperId === paper);
    const display = byId ? paperTitles.label(byId) || byId.name || paper : paper;
    const short = escapeHtml(String(display).replace(/\.pdf$/i, '').slice(0, 80));
    const quoted = fragment;
    if (unverified) fragment = '';
    const title = unverified ? tr("跳到第 {0} 页（原文片段未核对，不画高亮）", p)
      : tr("打开《{0}》并跳到第 {1} 页{2}", display, p, fragment ? tr("，定位原文：{0}", fragment.slice(0, 80)) : '');
    return `<button type="button" class="page-ref other-paper-ref${unverified ? ' page-ref-unverified' : ''}" data-paper="${escapeHtml(paper)}" data-page="${p}"${end !== null ? ` data-page-end="${end}"` : ''}`
      + `${fragment ? ` data-fragment="${escapeHtml(fragment)}"` : ''}${unverified ? ' data-unverified="1"' : ''}`
      + ` title="${escapeHtml(title)}">《${short}》p.${p}${end !== null ? `–${end}` : ''}</button>`
      + (quoted ? ` <span class="quote-inline${unverified ? ' quote-unverified' : ''}">${parts.html}</span>` : '');
  }));
}

function renderStreamingMarkdown(text) {
  const mathStart = unfinishedDisplayMathStart(text);
  return mathStart < 0 ? renderMarkdown(text)
    : tr("{0}<span class=\"thinking\">公式生成中…</span>", renderMarkdown(text.slice(0, mathStart)));
}

function renderAnswerHTML(text, view = {}) {
  const split = splitPrtBlock(String(text || ''));
  const source = split.text || '';
  const render = (s) => {
    const html = decorateOtherPaperRefs(decoratePageRefs(view.streaming ? renderStreamingMarkdown(s) : renderMarkdown(s)));
    const mode = citationDisplayMode();
    return view.streaming || mode === 'inline' ? html : compactCitationDisplay(html, { label: tr('来源'), mode });
  };
  // Only the explicit multi-question heading contract activates cards; ordinary sections stay intact.
  const grouped = splitAnswerSections(source);
  if (!grouped) return render(source);
  const continuous = view.mode === 'continuous';
  const index = Math.max(0, Math.min(grouped.sections.length - 1, Number(view.index) || 0));
  const cards = grouped.sections.map((body, i) => `<section class="answer-card"${!continuous && i !== index ? ' hidden' : ''}>${render(body)}</section>`).join('');
  return `${render(grouped.intro)}<div class="answer-cards" data-mode="${continuous ? 'continuous' : 'cards'}" data-index="${index}">${cards}`
    + tr("<div class=\"answer-card-controls\"><button type=\"button\" data-card-action=\"prev\"{0}{1}>上一题</button>", continuous ? ' hidden' : '', index === 0 ? ' disabled' : '')
    + `<span class="answer-card-count" aria-live="polite"${continuous ? ' hidden' : ''}>${index + 1} / ${grouped.sections.length}</span>`
    + tr("<button type=\"button\" data-card-action=\"next\"{0}{1}>下一题</button>", continuous ? ' hidden' : '', index === grouped.sections.length - 1 ? ' disabled' : '')
    + tr("<button type=\"button\" data-card-action=\"toggle\">切换为{0}模式</button></div></div>", continuous ? tr("卡片") : tr("连续"));
}

/** Keep unchanged rendered nodes in place so selection, focus and reading position survive updates. */
function updateRenderedContent(node, html) {
  const template = document.createElement('template');
  template.innerHTML = html;
  const sync = (parent, desired) => {
    const wanted = [...desired.childNodes];
    for (let i = 0; i < wanted.length; i++) {
      const next = wanted[i];
      const old = parent.childNodes[i];
      if (!old) { parent.append(next.cloneNode(true)); continue; }
      if (old.isEqualNode(next)) continue;
      if (old.nodeType !== next.nodeType || old.nodeName !== next.nodeName) {
        old.replaceWith(next.cloneNode(true)); continue;
      }
      if (old.nodeType === Node.TEXT_NODE) { old.nodeValue = next.nodeValue; continue; }
      if (old.nodeType !== Node.ELEMENT_NODE) { old.replaceWith(next.cloneNode(true)); continue; }
      for (const attr of [...old.attributes]) if (!next.hasAttribute(attr.name)) old.removeAttribute(attr.name);
      for (const attr of [...next.attributes]) if (old.getAttribute(attr.name) !== attr.value) old.setAttribute(attr.name, attr.value);
      sync(old, next);
    }
    while (parent.childNodes.length > wanted.length) parent.lastChild.remove();
  };
  sync(node, template.content);
}

/** 引用高亮的当前状态（点正文 / Esc / 再点同一引用 / 翻页 / 切文档时清空） */
let quoteState = { page: null, fragment: '', btn: null };

/** 取消引用高亮（橙色块 + 按钮激活态一起清掉） */
function clearQuoteHighlight() {
  if (quoteState.btn) quoteState.btn.classList.remove('active');
  const had = !!quoteState.page;
  quoteState = { page: null, fragment: '', btn: null };
  viewer?.clearQuoteHighlight?.();
  return had;
}

/** 点击带原文片段的引用：跳页 + 高亮；再点同一个 = 取消。
 *  只记返回历史，真正的定位（一次即时跳转 + 必要时才滚动）全交给 viewer.highlightQuote，
 *  避免「先平滑滚到页顶、再刷新重绘、再滚到句子」的闪动。 */
async function jumpToQuote(page, fragment, btn) {
  const same = quoteState.page === page && quoteState.fragment === fragment && quoteState.btn === btn;
  if (same) { clearQuoteHighlight(); return; }
  clearQuoteHighlight();
  if (pageJumpWouldMove(page)) recordReaderJump();
  quoteState = { page, fragment, btn: btn || null };
  btn?.classList.add('active');
  let ok = false;
  try { ok = await viewer?.highlightQuote?.(page, fragment); } catch { /* 定位失败不影响跳页 */ }
  // 期间被取消（用户又点了别处）或界面里根本找不到这段原文：别留一个假的激活态
  if (quoteState.page !== page || quoteState.fragment !== fragment) { btn?.classList.remove('active'); return; }
  if (!ok) clearQuoteHighlight();
}

/** 点击问答里的页码标签 / 原文引用块：跳到对应页，有原文就画橙色高亮（没有就只跳页）。
 *  高亮取消方式与引用一致：点正文 / 再点一次 / 翻页 / 换文档。 */
function jumpAndHighlight(page, text) {
  const p = Number(page);
  if (!p) return;
  const fragment = stripPageLabels(String(text || '')).replace(/\s+/g, ' ').trim().slice(0, 8000);
  if (fragment) jumpToQuote(p, fragment, null);
  else jumpToPageWithHistory(p, { smooth: true });
}

function matchingCitationPapers(name) {
  const raw = String(name || '').trim().replace(/^《|》$/g, '');
  const q = raw.toLowerCase();
  if (!q) return [];
  const papers = Array.isArray(state.papers) ? state.papers : [];
  // Codex cites by prt paperId: an exact identity wins over any name match.
  const byId = papers.filter(p => p.paperId && p.paperId === raw);
  if (byId.length) return byId;
  const exact = papers.filter(p => String(p.docId || '').toLowerCase() === q || String(p.path || '').toLowerCase() === q);
  const matches = exact.length ? exact : papers.filter(p => String(p.name || '').toLowerCase() === q);
  return matches.length ? matches : papers.filter(p => String(p.name || '').toLowerCase().includes(q) || String(p.path || '').toLowerCase().includes(q));
}
/** 点其它论文的页码标签：打开原文并沿用同一套页码及引文定位。 */
async function openOtherPaperRef(name, page, fragment) {
  const candidates = matchingCitationPapers(name);
  const target = candidates.length === 1 ? candidates[0] : null;
  if (candidates.length > 1) {
    toast(tr("找到多份匹配文件，请使用完整文件名或路径：{0}", candidates.map(p => p.path || p.name).join('；')), 'err', 6000);
    return;
  }
  if (!target) {
    toast(tr("找不到《{0}》这篇论文（可能已移出 papers 文件夹）", name), 'err', 4500);
    return;
  }
  if (agentWorkspaceView === 'full') {
    try { await openAgentPaper(target); } catch { return; }
    if (state.viewerDocId !== target.docId) return;
  }
  if (state.doc?.docId !== target.docId || state.doc?.path !== (target.path || target.name)) {
    try {
      await openDoc({ ...target, name: target.name, url: target.url, docId: target.docId, path: target.path || target.name });
    } catch { /* openDoc 内部已有失败提示 */ }
    if (state.doc?.docId !== target.docId || state.doc?.path !== (target.path || target.name)) return;
    const owner = captureSessionOwner();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    if (!sessionOwnerCurrent(owner) || state.viewerDocId !== target.docId || state.doc?.path !== (target.path || target.name)) return;
  }
  jumpAndHighlight(page, fragment || '');
}

/** 页码按钮：按住委托，流式重绘也不用重绑 */
function initPageRefs() {
  // Codex timeline: titles for paperIds and its "open this page" buttons.
  window.__prtPaperTitle = paperId => {
    const paper = (state.papers || []).find(row => row.paperId && row.paperId === paperId);
    return paper ? paperTitles.label(paper) || paper.name || null : null;
  };
  document.addEventListener('prt:open-paper-page', event => {
    const { paperId, pdfPage } = event.detail || {};
    const page = Number(pdfPage);
    if (typeof paperId !== 'string' || !paperId || !Number.isInteger(page) || page < 1) return;
    void openOtherPaperRef(paperId, page, '');
  });
  document.addEventListener('click', (e) => {
    const cardButton = e.target.closest('[data-card-action]');
    if (cardButton) {
      const box = cardButton.closest('.answer-cards');
      const cards = [...box.querySelectorAll(':scope > .answer-card')];
      let index = Number(box.dataset.index) || 0;
      const action = cardButton.dataset.cardAction;
      if (action === 'toggle') box.dataset.mode = box.dataset.mode === 'cards' ? 'continuous' : 'cards';
      if (action === 'prev') index = Math.max(0, index - 1);
      if (action === 'next') index = Math.min(cards.length - 1, index + 1);
      box.dataset.index = String(index);
      const continuous = box.dataset.mode === 'continuous';
      cards.forEach((card, i) => { card.hidden = !continuous && i !== index; });
      box.querySelector('[data-card-action="prev"]').hidden = continuous;
      box.querySelector('[data-card-action="next"]').hidden = continuous;
      box.querySelector('[data-card-action="prev"]').disabled = index === 0;
      box.querySelector('[data-card-action="next"]').disabled = index === cards.length - 1;
      box.querySelector('.answer-card-count').hidden = continuous;
      box.querySelector('.answer-card-count').textContent = `${index + 1} / ${cards.length}`;
      box.querySelector('[data-card-action="toggle"]').textContent = continuous ? tr("切换为卡片模式") : tr("切换为连续模式");
      return;
    }
    const btn = e.target.closest('.page-ref, .citation-quote-link');
    if (!btn) {
      // 点正文/界面上任意处（右栏里点字不算）取消引用高亮；右栏里点其他引用按钮照常处理
      if (quoteState.page && !e.target?.closest?.('#aiArea')) clearQuoteHighlight();
      return;
    }
    const page = Number(btn.dataset.page);
    if (!Number.isInteger(page) || page < 1) return;
    e.preventDefault();
    const fragment = btn.dataset.fragment || '';
    const sourceRecord = btn.closest('.msg')?.__sessionRecord;
    const sourceDocId = sourceRecord?.docId;
    if (!btn.dataset.paper && sourceDocId && (agentWorkspaceView === 'full' || sourceDocId !== state.doc?.docId || (sourceRecord.docPath && sourceRecord.docPath !== state.doc?.path))) {
      const paper = paperForSessionSource(sourceRecord);
      if (paper) { openOtherPaperRef(paper.path || paper.docId, page, fragment); return; }
      toast(tr("找不到《{0}》这篇论文（可能已移出 papers 文件夹）", sourceDocId), 'err', 4500);
      return;
    }
    // 其它论文的引用：自动打开那篇论文再跳页/高亮（当前论文的引用不会有 data-paper）
    if (btn.dataset.paper) { openOtherPaperRef(btn.dataset.paper, page, fragment); return; }
    if (agentWorkspaceView === 'full' && state.doc) {
      openOtherPaperRef(state.doc.path || state.doc.docId, page, fragment); return;
    }
    if (fragment) { jumpToQuote(page, fragment, btn); return; }
    jumpToPageWithHistory(page, { smooth: true });
  });
}

function streamTarget(node) {
  let pending = null;
  let rawNode = null;
  let paintedText = '';
  let started = false;
  let active = true;
  let following = true;
  let followEl = null;
  let lastContent = '';
  let cardsActive = false;
  let raf = 0;
  let timer = 0;
  const bodyEl = node.closest('.ai-body');
  const blockEl = node.closest('.ai-block');
  const entryEl = node.closest('.msg');
  const renderForEntry = (text, view) => {
    const previous = renderingChatJob;
    renderingChatJob = entryEl?.__chatJob || null;
    try { return renderAnswerHTML(text, view); } finally { renderingChatJob = previous; }
  };
  if (entryEl) delete entryEl.__partialText;
  const stopTimers = () => {
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    if (timer) { clearTimeout(timer); timer = 0; }
  };
  const ensureTail = () => {
    if (rawNode?.parentNode === node) return;
    rawNode = el('div', { class: 'stream-tail' });
    node.append(rawNode);
  };
  const reversedBody = () => {
    if (!bodyEl) return false;
    return bodyEl.dataset?.reversed === '1'
      || (typeof getComputedStyle === 'function' && getComputedStyle(bodyEl).flexDirection === 'column-reverse');
  };
  /** 「跟随输出」的目标位置：短回答停在这一条顶部；长回答跟着消息底部一起往下走 */
  const followTop = () => {
    if (!bodyEl || !entryEl) return 0;
    if (reversedBody()) return 0;
    const visible = bodyEl.clientHeight || 0;
    const offset = entryEl.offsetTop || 0;
    const height = entryEl.offsetHeight || 0;
    if (height <= visible) return Math.max(0, offset);
    return Math.max(0, offset + height - visible + 16);
  };
  const ownsFollow = () => !!entryEl?.isConnected && bodyEl?.contains(entryEl)
    && (!entryEl.__chatJob || chatJobVisible(entryEl.__chatJob))
    && (!entryEl.classList.contains('msg-translation') || bodyEl?.firstElementChild === entryEl);
  const scrollFollow = () => { if (bodyEl && ownsFollow()) bodyEl.scrollTop = followTop(); };
  const ensureFollowBtn = () => {
    if (!blockEl) return null;
    if (!followEl) {
      followEl = el('button', {
        type: 'button',
        class: 'ai-follow-btn hidden',
        title: tr("继续跟随输出（跳到最新）"),
        'aria-label': tr("继续跟随输出"),
      }, '↓');
      followEl.addEventListener('click', () => {
        following = true;
        hideFollow();
        scrollFollow();
      });
      blockEl.append(followEl);
    }
    return followEl;
  };
  const showFollow = () => { if (ownsFollow()) ensureFollowBtn()?.classList.remove('hidden'); };
  const hideFollow = () => { followEl?.classList.add('hidden'); };
  /* 用户向上滚（离开跟随位置）→ 停止自动跟随并出现悬浮的「↓」按钮；点按钮回来继续跟随 */
  const onBodyScroll = () => {
    if (!active || !ownsFollow()) { hideFollow(); return; }
    following = Math.abs((bodyEl?.scrollTop || 0) - followTop()) < 90;
    if (following) hideFollow(); else showFollow();
  };
  bodyEl?.addEventListener('scroll', onBodyScroll, { passive: true });
  const paint = () => {
    stopTimers();
    if (pending === null) return;
    // 回答末尾的 prt 隐藏块（程序用）不能露给用户看：出现就截断
    const display = hideStreamTail(pending);
    // 第一次真正输出：把「思考中…」占位换掉（顺便重置增量渲染状态）
    if (!started) {
      started = true;
      node.replaceChildren();
      rawNode = null;
      paintedText = '';
    } else if (!display.startsWith(paintedText)) {
      node.replaceChildren();
      rawNode = null;
      paintedText = '';
    }
    if (splitAnswerSections(display)) {
      const current = node.querySelector('.answer-cards');
      updateRenderedContent(node, renderForEntry(display, { ...current?.dataset, streaming: true }));
      cardsActive = true;
      rawNode = null;
      paintedText = '';
      if (following) requestAnimationFrame(() => { if (active) scrollFollow(); });
      return;
    }
    if (cardsActive) { node.replaceChildren(); rawNode = null; paintedText = ''; cardsActive = false; }
    ensureTail();
    const safeEnd = completedMarkdownEnd(display, paintedText.length);
    if (safeEnd > paintedText.length) {
      const template = document.createElement('template');
      template.innerHTML = renderMarkdown(display.slice(paintedText.length, safeEnd));
      node.insertBefore(template.content, rawNode);
      paintedText = display.slice(0, safeEnd);
    }
    updateRenderedContent(rawNode, renderStreamingMarkdown(display.slice(paintedText.length)));
    if (following) requestAnimationFrame(() => { if (active) scrollFollow(); });
  };
  return {
    dispose() {
      stopTimers(); pending = null; active = false; hideFollow();
      bodyEl?.removeEventListener('scroll', onBodyScroll);
    },
    status(text) {
      if (!active) return;
      // Waiting, tool lookup and fallback share the answer's existing slot.
      // Cancel a queued paint so stale pre-tool text cannot overwrite this status.
      stopTimers(); pending = null; lastContent = ''; started = false;
      rawNode = null; paintedText = ''; cardsActive = false;
      let label = node.querySelector(':scope > .thinking');
      if (!label) {
        label = el('span', { class: 'thinking', role: 'status' });
        node.replaceChildren(label);
      }
      label.setAttribute('role', 'status');
      label.textContent = text;
      if (entryEl?.__chatJob && entryEl.__sessionRecord?.text) {
        entryEl.__sessionRecord.text = '';
        scheduleChatJobSave(entryEl.__chatJob);
      }
      if (following) requestAnimationFrame(() => { if (active) scrollFollow(); });
    },
    push(text) {
      if (!active) return;
      // 工具调用标记（DSML / XML）绝不显示给用户：流式期间也实时剥离
      pending = stripAgentMarkup(text);
      lastContent = pending;
      if (entryEl?.__chatJob && entryEl.__sessionRecord) {
        entryEl.__sessionRecord.text = hideStreamTail(pending).slice(0, 48000);
        if (!entryEl.__chatJob.saveTimer) scheduleChatJobSave(entryEl.__chatJob);
      }
      if (entryEl?.__sessionRecord?.block === 'translate') {
        entryEl.__sessionRecord.text = hideStreamTail(pending).slice(0, 48000);
        translationCardUI?.refresh();
      }
      if (raf || timer) return;
      raf = requestAnimationFrame(paint);
      timer = setTimeout(paint, 120);   // rAF 被节流时的兜底
    },
    done(finalText) {
      stopTimers();
      pending = null;
      const wasFollowing = following;
      active = false;
      const view = node.querySelector('.answer-cards')?.dataset || {};
      updateRenderedContent(node, renderForEntry(stripAgentMarkup(finalText), view));
      rawNode = null; paintedText = '';
      hideFollow();
      bodyEl?.removeEventListener('scroll', onBodyScroll);
      // 输出结束：悬浮按钮消失；一直跟随的话停在最新处，不再跳回顶部
      if (wasFollowing) scrollFollow();
    },
    fail(msg) {
      stopTimers();
      pending = null;
      active = false;
      const partial = hideStreamTail(stripAgentMarkup(lastContent));
      if (entryEl) {
        entryEl.__partialText = partial;
        if (entryEl.__sessionRecord) entryEl.__sessionRecord.text = partial;
      }
      const view = node.querySelector('.answer-cards')?.dataset || {};
      updateRenderedContent(node, `${renderForEntry(partial, view)}<p class="stream-error">${esc(msg)}</p>`);
      rawNode = null; paintedText = '';
      hideFollow();
      bodyEl?.removeEventListener('scroll', onBodyScroll);
      if (following) scrollBody(bodyEl);
    },
  };
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}


function ensureReady() {
  const d = Settings.data;
  if (!d.baseURL) { openSettings(); return false; }
  const local = /127\.0\.0\.1|localhost/.test(d.baseURL);
  if (!d.hasApiKey && !local) { openSettings(tr("先填 API Key")); return false; }
  return true;
}

/** 统一入口：注入空闲超时，避免界面像卡死一样一直转。
 *  用户记录里出现过「接口暂时不可用，请检查连接后重试」连着弹两次（上游偶发 5xx / 网络断一下）；
 *  这里在「还没有任何内容到达」时自动等 0.9s 重试一次，用户不用手动点重试。 */
function chat(opts) {
  const run = (wrapped) => streamChat({ idleMs: Number(Settings.data.idleMs) || 60000, ...wrapped });
  return (async () => {
    let started = false;
    const wrapped = {
      ...opts,
      onDelta: (piece, all) => { started = true; opts.onDelta?.(piece, all); },
      onReasoning: (piece, all) => { started = true; opts.onReasoning?.(piece, all); },
    };
    try {
      return await run(wrapped);
    } catch (e) {
      if (started || opts.signal?.aborted) throw e;
      const msg = String(e?.message || '');
      const transient = /HTTP\s*(?:5\d\d|429)|接口暂时不可用|网络|failed to fetch|fetch failed|socket|ECONN|EAI_AGAIN|upstream|temporar|unavailable|overload|bad gateway|gateway|rate.?limit|限流|繁忙/i.test(msg);
      if (!transient) throw e;
      await new Promise((r) => setTimeout(r, 900));
      if (opts.signal?.aborted) throw e;
      return run(wrapped);
    }
  })();
}

// Translation requests own their abort controller and queue slot. Keeping this
// separate from the chat controller lets another selection start immediately.
const translationJobs = new Set();
const TRANSLATION_CONCURRENCY = 3;
let primaryBusy = false;
let regionCaptureCount = 0;
function pumpTranslationJobs() {
  let active = [...translationJobs].filter(job => job.active).length;
  for (const job of translationJobs) {
    if (active >= TRANSLATION_CONCURRENCY) break;
    if (job.active || job.controller.signal.aborted) continue;
    job.active = true; active += 1;
    job.entry.body.textContent = tr("翻译中…");
    job.resolve(true);
  }
}
function beginTranslationJob(entry, controller = new AbortController()) {
  let resolve;
  const ready = new Promise(done => { resolve = done; });
  const job = { entry, controller, active: false, resolve, ready };
  const end = () => {
    if (!translationJobs.delete(job)) return;
    controller.signal.removeEventListener('abort', end);
    if (!job.active) resolve(false);
    pumpTranslationJobs(); refreshBusyState();
  };
  job.end = end;
  entry.root.__translationController = controller;
  translationJobs.add(job);
  controller.signal.addEventListener('abort', end, { once: true });
  if (controller.signal.aborted) end(); else pumpTranslationJobs();
  if (!job.active && !controller.signal.aborted) entry.body.textContent = tr("排队中…");
  refreshBusyState();
  return job;
}

function makeController() {
  if (state.busy) return null;
  const ctl = new AbortController();
  state.abort = ctl;
  state.abortReason = '';
  return ctl;
}

function abortStream(reason = 'user', scope = 'all') {
  if (scope !== 'primary') {
    if (activeTranslationBatch) stopTranslationBatch(activeTranslationBatch, reason);
    for (const job of [...translationJobs]) job.controller.abort(reason);
  }
  const ctl = state.abort;
  if (scope === 'all') for (const job of chatJobs.values()) job.controller.abort(reason);
  if (ctl && !(scope === 'document' && ctl.__chatJob) && (scope !== 'translate' || ctl === activeTranslationBatch?.controller)
    && (scope !== 'primary' || ctl !== activeTranslationBatch?.controller)) {
    state.abortReason = reason;
    try { ctl.abort(); } catch { /* ignore */ }
  }
}
function userStopScope() {
  return activeTranslationBatch || !state.abort || (composerMode() === 'translate' && translationJobs.size)
    ? 'translate' : 'primary';
}

function setBusy(on, hint = '') {
  primaryBusy = !!on;
  refreshBusyState(hint);
}
function refreshBusyState(hint = '') {
  const on = primaryBusy || translationJobs.size > 0 || regionCaptureCount > 0;
  state.busy = on;
  if ($('#answerLanguage')) $('#answerLanguage').disabled = on;
  if (!on) state.activeSendScope = '';
  if (!on) scheduleRemoteSession();
  $('#stopBtn')?.classList.toggle('hidden', !on || (!state.abort && !translationJobs.size));
  if ($('#stopBtn')) $('#stopBtn').title = activeTranslationBatch ? tr("停止整批翻译") : tr("停止生成");
  const translationInput = composerMode() === 'translate';
  $('#sendBtn').disabled = on && !translationInput;
  $('#clipBtn').disabled = on && !translationInput;
  $('#chatImageBtn').disabled = on && !translationInput;
  if (on && hint) setHint(hint);
  else if (on && !primaryBusy) setHint(tr("翻译中…"));
  else updateComposerHint();
  const regionTop = $('#regionBtn');
  if (regionTop) regionTop.disabled = on && !translationInput;
  $$('#attachRow .at-x').forEach((button) => { button.disabled = on && !translationInput; });
  const clearBtn = $('#clearSession');
  if (clearBtn) clearBtn.disabled = on;
  updateSendScope();
  sessionsSetBusy(on);
  renderTranslationBatch();
  composerCollapse?.sync();
}

function renderTranslationBatch() {
  const row = $('#translationBatch');
  if (!row) return;
  const batch = translationBatches.get(state.doc?.docId || '');
  const visible = composerMode() === 'translate' && batch && batch.status !== 'complete';
  row.classList.toggle('hidden', !visible);
  if (!visible) return;
  const done = batch.items.filter((item) => item.status === 'complete' || item.deleted).length;
  const running = batch.status === 'running';
  const title = running ? tr("翻译中") : batch.status === 'failed' ? tr("翻译中断") : tr("已暂停");
  $('#translationBatchStatus').textContent = tr("{0} · 已完成 {1}/{2} 项 · {3}", title, done, batch.items.length, batch.targetLang);
  const resume = $('#translationBatchResume');
  const back = $('#translationBatchReturn');
  resume.classList.toggle('hidden', running);
  back.classList.toggle('hidden', running);
  resume.disabled = state.busy;
  back.disabled = state.busy;
  resume.onclick = () => resumeTranslationBatch(batch);
  back.onclick = () => returnTranslationBatchToDraft(batch);
}

function returnTranslationBatchToDraft(batch) {
  if (primaryBusy || batch.status === 'running' || batch.docId !== (state.doc?.docId || '')) return;
  const owner = { docId: batch.docId, mode: 'translate' };
  saveComposerDraft();
  const draft = composerDrafts.read(owner);
  const remaining = batch.items.filter((item) => item.status !== 'complete' && !item.deleted);
  const text = remaining.filter((item) => item.kind === 'text')
    .map((item) => Array.isArray(item.segments) ? item.inputText || '' : item.text).filter(Boolean).join('\n\n');
  if (text) draft.text = draft.text ? `${text}\n\n${draft.text}` : text;
  const ids = new Set(draft.attachments.map((a) => a.id));
  const segments = remaining.filter((item) => item.kind === 'text').flatMap((item) => item.segments || [])
    .filter((part) => !ids.has(part.id)).map((part) => structuredClone(part));
  draft.attachments = [...segments, ...remaining.filter((item) => item.kind === 'image' && !ids.has(item.id))
    // 新一轮发送可能已经换了会话；原图仍在内存，重新上传，不能复用旧 sid 的 ref。
    .map(({ id, dataUrl, w, h, pages, page, label }) => ({ id, kind: 'image', dataUrl, w, h, pages, page, label })), ...draft.attachments];
  writeComposerDraft(owner, draft);
  if (sameComposerOwner(owner, composerOwner)) {
    $('#chatInput').value = draft.text;
    state.attachments = draft.attachments;
    resizeComposer();
    renderAttachments();
  }
  translationBatches.delete(batch.docId);
  renderTranslationBatch();
}

async function resumeTranslationBatch(batch) {
  if (primaryBusy || activeTranslationBatch || batch.docId !== (state.doc?.docId || '')) return;
  if (!await allowEdit(tr("译文")) || !ensureReady()) return;
  if (primaryBusy || batch.docId !== (state.doc?.docId || '')) return;
  const openSeq = state.openSeq;
  const isCurrent = () => batch.docId === (state.doc?.docId || '') && state.openSeq === openSeq;
  activeTranslationBatch = batch;
  try {
    // Reserve all results before work starts; upload/response timing cannot
    // reorder them and queued screenshots are immediately visible.
    for (const item of batch.items) {
      if (item.deleted || item.status === 'complete' || item.entry?.root?.isConnected) continue;
      const textItem = item.kind === 'text';
      const source = String(textItem ? item.text : item.label || tr("截图"));
      item.entry = addEntry({ block: 'translate', tag: 'translation', page: textItem ? null : item.page,
        quote: source.length > 400 ? `${source.slice(0, 400)}…` : source,
        thumbs: textItem ? [] : [item.dataUrl], retry: textItem
          ? { kind: 'translate-text', docId: batch.docId, text: item.text, targetLang: batch.targetLang, segments: snapshotTranslationSegments(item.segments) }
          : translateShotRetryPayload({ docId: batch.docId, sid: batch.sid, page: item.page, label: item.label, refId: item.ref || '', targetLang: batch.targetLang }),
        reveal: false });
      item.entry.body.textContent = tr("排队中…");
    }
    await runTranslationBatch(batch, {
      concurrency: TRANSLATION_CONCURRENCY,
      isCurrent,
      onChange: () => {
        if (batch.status === 'running') {
          state.abort = batch.controller;
          state.abortReason = '';
          setBusy(true, tr("翻译中…"));
        }
        renderTranslationBatch();
      },
      runItem: async (item, { signal }) => {
        if (!isCurrent() || signal.aborted) return { status: 'stopped' };
        const controller = new AbortController();
        const stop = () => controller.abort(signal.reason);
        signal.addEventListener('abort', stop, { once: true });
        const task = { item, batch, controller, isCurrent };
        try {
          if (item.kind === 'text') return await doTranslateText({ text: item.text, segments: item.segments || [], targetLang: batch.targetLang, task });
          return await doTranslateShot({ shot: { dataUrl: item.dataUrl, width: item.w, height: item.h },
            page: item.page, label: item.label, refId: item.ref || '', docId: batch.docId,
            sid: batch.sid, targetLang: batch.targetLang, task });
        } finally { signal.removeEventListener('abort', stop); }
      },
    });
  } finally {
    if (activeTranslationBatch === batch) {
      activeTranslationBatch = null;
      if (state.abort === batch.controller) { state.abort = null; state.abortReason = ''; }
      setBusy(false);
    }
    if (batch.status === 'complete' && translationBatches.get(batch.docId) === batch) {
      translationBatches.delete(batch.docId);
    } else if (batch.status === 'failed' && batch.items.length === 1
      && translationBatches.get(batch.docId) === batch) {
      // 单项翻译失败时不应留下一个 0/1 队列长期占住输入框。
      // 原文自动回到草稿，失败结果仍保留自己的「重新翻译」入口；用户可立即改写、删除或发送新内容。
      returnTranslationBatchToDraft(batch);
    }
    renderTranslationBatch();
  }
}

function resetTranslationTaskEntry(entry) {
  entry.body.replaceChildren();
  entry.acts.replaceChildren();
  entry.acts.classList.add('hidden');
  entry.root.classList.remove('err', 'error');
  entry.root.querySelectorAll('.entry-meta').forEach((node) => node.remove());
  const record = entry.root.__sessionRecord;
  if (record) { record.status = 'pending'; record.text = ''; record.meta = ''; }
}

function translationTaskEntry(task) {
  const previous = task?.item.entry;
  if (!previous) return null;
  const id = previous.root.__sessionRecord?.id;
  const root = [...(state.blockMeta.translate?.body?.children || [])].find((row) => row.__sessionRecord?.id === id);
  if (!root) return null;
  const liveRecord = state.sessionEntries.find((row) => row?.id === id);
  if (liveRecord) root.__sessionRecord = liveRecord;
  const entry = { root, body: root.querySelector('.text'), acts: root.querySelector('.acts'), role: root.querySelector('.role') };
  resetTranslationTaskEntry(entry);
  return entry;
}

/** 输入框旁边那句范围提示（`#composerHint`）：只讲这次会发什么，不再讲带了几轮历史。 */
function sendScopeText({ attachments, history, useFullText, useWeb, query, docId, fullMode, contextIncluded, contextHint = '', scanned = false, scanPageCount = 0 } = {}) {
  const rows = attachments || [];
  const quotes = rows.filter((a) => a.kind === 'text');
  const images = rows.filter((a) => a.kind === 'image');
  const parts = [];
  if (quotes.length) parts.push(tr("选区 {0} 段", quotes.length));
  if (images.length) parts.push(tr("图片 {0} 张", images.length));
  const hasDoc = !!docId && !!viewer?.pdf && state.doc?.docId === docId && state.viewerDocId === docId;
  if (hasDoc && (contextIncluded === undefined ? true : contextIncluded)) {
    parts.push(scanPageCount ? tr("页图 {0} 张", scanPageCount)
      : (quotes.length ? (contextHint || tr("附近上下文")) : (contextHint || tr("当前页上下文"))));
  }
  if (hasDoc && useFullText) {
    let mode = fullMode;
    if (!mode && state.docTextDoc === docId) {
      mode = !state.docText ? 'unavailable' : (state.docText.length > FULL_LIMIT ? 'digest' : 'full');
    }
    if (mode === 'full') parts.push(tr("整篇论文"));
    else if (mode === 'digest') parts.push(tr("整篇论文索引 + {0} 段相关原文", PICK_K));
    else if (mode === 'scan-digest') parts.push(tr("整篇论文（图片阅读索引）"));
    else if (mode === 'scan-digest') parts.push(tr("整篇论文（图片阅读索引）"));
    else if (mode === 'scan') parts.push(tr("整篇论文（按页图理解）"));
    else if (mode === 'unavailable') parts.push(scanned ? tr("整篇论文（按页图理解）") : tr("整篇论文暂不可提取"));
    else parts.push(tr("整篇论文（将增加读取 / 请求量）"));
  }
  if (useWeb && String(query || '').trim()) parts.push(tr("联网搜索"));
  if (!parts.length && String(query || '').trim()) parts.push(tr("仅当前问题"));
  return parts.join(' · ');
}

function updateSendScope() {
  updateComposerHint();
}

function syncScopePrefs() {
  state.useFullText = uiStyle.useFullText !== false;
  state.useWeb = uiStyle.useWeb !== false;
  // 设置页的两个勾 = 每次问答的默认范围；输入框旁的临时切换按钮已于 2026-11-04 移除。
  state.scopeRange = rangeFromPrefs();
  updateComposerHint();
}

function revealPanel(id) {
  if (immersiveReading?.active) {
    if (id === 'chat') immersiveReading.showChat(true);
    else translationCardUI?.open();
    return;
  }
  const p = state.panels[id];
  if (!p) return;
  hideTranslationCard();
  showAiBlock(id);                                 // visible = true；同栏互斥由 setPanelVisible 保证
  if (document.body.classList.contains('no-right')) setSideCollapsed('right', false, true);
  if (isRightPanel(id)) document.querySelector('#rightSide')?.setAttribute('data-active-panel', id);
  applyPanels();
}

/** 兼容旧名字：译文结果走的就是 revealPanel('translate') */
function revealTranslatePanel() { revealPanel('translate'); }

function snapshotTranslationSegments(segments) {
  return (Array.isArray(segments) ? segments : []).filter((part) => part && typeof part.text === 'string').map((part) => ({
    id: String(part.id || ''), kind: 'text', text: part.text,
    docId: String(part.docId || ''), page: Number(part.page) || null, endPage: Number(part.endPage || part.page) || null,
    pages: (Array.isArray(part.pages) ? part.pages : [part.page]).map(Number).filter((p) => Number.isInteger(p) && p > 0),
    ...translationGeometry(part),
  }));
}

function translationDraftText(inputText, segments) {
  return [...segments.map((part) => String(part.text || '').trim()), String(inputText || '').trim()].filter(Boolean).join('\n\n');
}

function translationSegmentLabel(part, index) {
  const pages = part.pages?.length ? part.pages : [part.page].filter(Boolean);
  const location = pages.length ? tr(" · 第{0}页", pages.join('、')) : '';
  return `${index + 1}${location} · ${part.text.replace(/\s+/g, ' ').slice(0, 90)}`;
}

/** 按加入顺序收集正文；只翻译明确选中的片段，不补入中间的图注/脚注。 */
async function addToTranslate(sel) {
  if (!sel || sel.source === 'right') return;
  const docId = state.doc?.docId || '';
  if (sel.docId && sel.docId !== docId) return;
  const openSeq = state.openSeq;
  const pieces = (sel.parts || [sel]).map((part) => ({ ...structuredClone(part),
    id: uid(), kind: 'text', text: part.cleanText || cleanText(part.text || ''), docId,
  })).filter((part) => part.text);
  if (!pieces.length) return;
  /* 翻书模式先把选段累计在浮动卡片里，提交后再逐段翻译。 */
  if (immersiveReading?.active) {
    if (!translationCardUI?.addPassages(pieces, docId)) {
      toast(tr("合并原文最多 20,000 字，请减少选段后重试"), 'err', 4200);
    }
    return;
  }
  const owner = { docId, mode: 'translate' };
  revealTranslatePanel();
  await loadComposerDraft(owner).catch(() => {});
  if (docId !== (state.doc?.docId || '') || openSeq !== state.openSeq) return;
  if (sameComposerOwner(owner, composerOwner)) saveComposerDraft();
  const draft = composerDrafts.read(owner);
  const segments = [...draft.attachments.filter((a) => a.kind === 'text'), ...pieces];
  if (translationDraftText(draft.text, segments).length > 20000) {
    toast(tr("合并原文最多 20,000 字；请先翻译已有选段，再加入这一段"), 'err', 4200); return;
  }
  changeDraftAttachments(owner, (items) => [...items, ...pieces]);
  if (sameComposerOwner(owner, composerOwner)) updateComposerHint();
}

function renderTranslationSegment(part, index, segments) {
  const summary = el('summary', { text: translationSegmentLabel(part, index), title: tr("展开检查或编辑原文") });
  const owner = { ...composerOwner };
  const editor = el('textarea', { class: 'at-edit', 'aria-label': tr("第 {0} 段原文", index + 1), maxlength: 20000,
    oninput: (event) => {
      if (!sameComposerOwner(owner, composerOwner)) return;
      const current = state.attachments.find((item) => item.id === part.id);
      if (!current) return;
      current.text = event.target.value;
      summary.textContent = translationSegmentLabel(current, index);
      composerRevision += 1;
      saveComposerDraft({ edited: true });
      updateComposerHint();
    },
  });
  editor.value = part.text;
  const move = (direction) => {
    if (!sameComposerOwner(owner, composerOwner)) return;
    const list = state.attachments.filter((item) => item.kind === 'text');
    const at = list.findIndex((item) => item.id === part.id);
    const other = list[at + direction];
    if (!other) return;
    const a = state.attachments.findIndex((item) => item.id === part.id);
    const b = state.attachments.findIndex((item) => item.id === other.id);
    [state.attachments[a], state.attachments[b]] = [state.attachments[b], state.attachments[a]];
    renderAttachments();
  };
  return el('details', { class: 'attach text translation-segment', dataset: { id: part.id } }, summary, editor,
    el('div', { class: 'at-tools' },
      el('button', { type: 'button', class: 'at-up', text: tr("上移"), disabled: index === 0,
        'aria-label': tr("上移第 {0} 段", index + 1), onclick: () => move(-1) }),
      el('button', { type: 'button', class: 'at-down', text: tr("下移"), disabled: index === segments.length - 1,
        'aria-label': tr("下移第 {0} 段", index + 1), onclick: () => move(1) }),
      el('button', { type: 'button', class: 'at-x', text: tr("移除"), 'aria-label': tr("移除第 {0} 段", index + 1), onclick: () => removeAttach(part.id) }),
    ));
}

/**
 * 文本输入翻译（2026-11-03 用户要求）：粘贴/手输文字直接翻，不依赖 PDF 选区。
 * 与划词/截图翻译共用 translateMessages 与同一条流式管线，结果仍按时间堆在译文面板。
 */
function translationCacheScope({ page = null, context = '' } = {}) {
  const cfg = Settings.data;
  return hashStr(JSON.stringify([state.doc?.docId || '', page, context,
    cfg.activeProfile || '', cfg.baseURL || '', cfg.model || '', cfg.visionModel || '', cfg.temperature]));
}

async function doTranslateText({ text, targetLang = '', force = false, task = null, segments = [], inCard = false,
  selectCard = record => translationCardUI?.select(record) } = {}) {
  if (!task && !await allowEdit(tr("译文"))) return false;
  const raw = String(text || '').replace(/\r\n?/g, '\n').trim();
  if (!raw) return false;
  if (task && (task.controller.signal.aborted || !task.isCurrent())) return { status: 'stopped' };
  if (!ensureReady()) return false;
  const docId = state.doc?.docId || '';
  const openSeq = state.openSeq;
  const isCurrent = task?.isCurrent || (() => docId === (state.doc?.docId || '') && openSeq === state.openSeq);
  if (raw.length > 20000) { toast(tr("合并原文最多 20,000 字，请减少内容后重试；原文已保留"), 'err'); return { status: 'failed', error: tr("原文超过 20,000 字") }; }
  const body = raw;
  const sourceSegments = snapshotTranslationSegments(segments);
  const lang = resolveTranslateTarget(targetLang);
  if (!task && !inCard) revealTranslatePanel();
  const retryOf = () => ({
    kind: 'translate-text', docId: docId || null,
    text: body, targetLang: lang, segments: sourceSegments,
  });
  const retry = () => {
    if (docId !== (state.doc?.docId || '')) { toast(tr("请切回原论文后重新翻译"), 'err'); return; }
    return doTranslateText({ text: body, targetLang: lang, force: true, segments: sourceSegments, inCard });
  };
  const retryUnfinished = task ? () => translationBatches.get(docId) === task.batch
    ? resumeTranslationBatch(task.batch) : retry() : retry;
  const key = `translate.input@${PROMPT_SYSTEM_VERSION}::${lang}::${body.length}-${hashStr(body)}::${translationCacheScope()}`;
  const cached = force ? null : state.cache.get(key);
  if (cached) {
    const existing = [...state.sessionEntries].reverse().find((x) => x?.block === 'translate'
      && x?.tag === 'translation' && x?.status === 'complete' && String(x?.text || '') === String(cached)
      && String(x?.retry?.kind || '') === 'translate-text' && x.retry.text === body && x.retry.targetLang === lang
      && JSON.stringify(x.retry.segments || []) === JSON.stringify(sourceSegments));
    if (existing) {
      const row = [...(state.blockMeta.translate?.body?.children || [])].find((n) => n.__sessionRecord?.id === existing.id);
      if (inCard) selectCard(existing);
      else row?.scrollIntoView({ block: 'nearest' });
      toast(tr("这段文字翻过，直接用原结果"), 'ok', 1800);
      if (task?.item.entry) deleteTranslationEntry(task.item.entry.root);
      return { status: 'complete' };
    }
  }
  const quote = body.length > 400 ? `${body.slice(0, 400)}…` : body;
  const entry = translationTaskEntry(task) || addEntry({ block: 'translate', tag: 'translation', page: null, quote,
    retry: retryOf(), reveal: !task && !inCard });
  if (task) task.item.entry = entry;
  if (inCard) selectCard(entry.root.__sessionRecord);
  entry.root.classList.add('msg-text-translate');
  if (cached) {
    entry.body.innerHTML = renderMarkdown(cached);
    finishEntry(entry, cached, { retryLabel: tr("重新翻译"), onRetry: retry });
    toast(tr("这段文字翻过，直接用缓存"), 'ok', 1500);
    return { status: 'complete' };
  }
  const target = streamTarget(entry.body);
  const job = beginTranslationJob(entry, task?.controller);
  const ctl = job.controller;
  let received = '';
  try {
    if (!await job.ready || ctl.signal.aborted || !isCurrent()) throw new DOMException(tr("已停止"), 'AbortError');
    const full = await chat({
      messages: translateMessages({ text: body, targetLang: lang, context: '', page: null, docTitle: state.doc?.name }),
      signal: ctl.signal,
      onDelta: (piece, all) => { if (isCurrent() && !ctl.signal.aborted) { received = all; target.push(all); } },
      onTick: () => refreshBusyState(),
    });
    if (ctl.signal.aborted || !isCurrent()) throw new DOMException(tr("已停止"), 'AbortError');
    const clean = full.trim();
    target.done(clean);
    state.cache.set(key, clean);
    // 完成后保留复制、重新翻译和独立删除入口。
    finishEntry(entry, clean, { retryLabel: tr("重新翻译"), onRetry: retry });
    return { status: 'complete' };
  } catch (e) {
    if (isAbort(e) || ctl.signal.aborted || !isCurrent()) {
      target.done(received);
      const rec = entry.root.__sessionRecord;
      if (rec) { rec.status = 'stopped'; rec.text = received; }
      finishEntry(entry, received, { status: 'stopped', retryLabel: task ? tr("继续未完成") : tr("重新翻译"),
        onRetry: retryUnfinished, restore: !isCurrent() });
      return { status: 'stopped' };
    } else {
      target.fail(errText(e));
      addFailureRetry(entry, errText(e), retryUnfinished);
      return { status: 'failed' };
    }
  } finally {
    job.end();
    entry.root.__translationController = null;
  }
}

async function doTranslate(sel, { targetLang = '', force = false, cardGuard = null, onCardOwner = null } = {}) {
  if (!await allowEdit(tr("译文"))) return false;
  const text = sel.cleanText || cleanText(sel.text);
  if (!text || !ensureReady()) return false;
  // 目标语言以输入框旁「译成」的选择为准；重试时沿用当时记录的目标语言
  // （用户 m10802：切了 English 仍出中文）
  const lang = resolveTranslateTarget(targetLang);
  const docId = state.doc?.docId || null;
  const openSeq = state.openSeq;
  const isCurrent = () => docId === (state.doc?.docId || null) && openSeq === state.openSeq;
  const docTitle = state.doc?.name;
  const retry = () => { if (isCurrent()) return doTranslate(sel, { targetLang: lang, force: true }); };
  const inCard = immersiveReading?.active || document.body.classList.contains('no-right') || document.body.classList.contains('right-empty');
  const cardBody = inCard && (!cardGuard || cardGuard()) ? showTranslationCard(sel) : null;
  if (!inCard) revealTranslatePanel();

  const sourcePosition = sel.parts?.length ? { segments: snapshotTranslationSegments(sel.parts) } : translationGeometry(sel);
  const entry = addEntry({ block: 'translate', tag: 'translation', page: sel.page, quote: text,
    retry: { kind: 'translate', docId: state.doc?.docId || null, text, page: sel.page || null, targetLang: lang, ...sourcePosition }, reveal: !inCard });
  const cardVersion = translationCardVersion;
  if (cardBody) {
    $('#translationCard').dataset.entryId = entry.root.__sessionRecord.id;
    onCardOwner?.({ version: translationCardVersion, entryId: entry.root.__sessionRecord.id });
  }
  const ownsCard = () => cardBody && cardVersion === translationCardVersion;
  const target = streamTarget(entry.body);
  const cardTarget = cardBody ? streamTarget(cardBody) : null;
  if (cardTarget) translationCardStream = cardTarget;
  const job = beginTranslationJob(entry), ctl = job.controller;
  if (ownsCard()) cardBody.textContent = tr(job.active ? "翻译中…" : "排队中…");
  let received = '';
  try {
    if (!await job.ready || ctl.signal.aborted || !isCurrent()) throw new DOMException(tr("已停止"), 'AbortError');
    if (ownsCard()) cardBody.textContent = tr("翻译中…");
    const context = sel.page ? await viewer.getContextAround(sel.page, text).catch(() => '') : '';
    if (ctl.signal.aborted || !isCurrent()) throw new DOMException(tr("已停止"), 'AbortError');
    const key = `translate.selection@${PROMPT_SYSTEM_VERSION}::${lang}::${text.length}-${hashStr(text)}::${translationCacheScope({ page: sel.page, context })}`;
    const cached = force ? null : state.cache.get(key);
    if (cached) {
      const existing = state.sessionEntries.find(x => x !== entry.root.__sessionRecord && x?.block === 'translate'
        && x?.tag === 'translation' && x?.status === 'complete' && x?.quote === text && x?.text === cached
        && x.page === (sel.page || null) && x.retry?.targetLang === lang
        && JSON.stringify(x.retry?.segments || x.retry?.rectsByPage || {}) === JSON.stringify(sourcePosition.segments || sourcePosition.rectsByPage || {}));
      if (existing) {
        if (ownsCard()) {
          cardTarget.done(cached); $('#translationCard').dataset.entryId = existing.id;
          onCardOwner?.({ version: cardVersion, entryId: existing.id });
        }
        else [...(state.blockMeta.translate?.body?.children || [])].find(n => n.__sessionRecord?.id === existing.id)?.scrollIntoView({ block: 'nearest' });
        target.dispose(); deleteTranslationEntry(entry.root); return { status: 'complete' };
      }
      target.done(cached); if (ownsCard()) cardTarget.done(cached);
      finishEntry(entry, cached, { page: sel.page, retryLabel: tr("重新翻译"), onRetry: retry });
      return { status: 'complete' };
    }
    const full = await chat({
      messages: translateMessages({ text, targetLang: lang, context, page: sel.page, docTitle }),
      signal: ctl.signal,
      onDelta: (piece, all) => { if (isCurrent() && !ctl.signal.aborted && !entry.root.__deleted) {
        received = all; target.push(all); if (ownsCard()) cardTarget.push(all);
      } },
      onTick: () => refreshBusyState(),
    });
    if (ctl.signal.aborted || entry.root.__deleted || !isCurrent()) throw new DOMException(tr("已停止"), 'AbortError');
    const clean = full.trim();
    target.done(clean);
    if (ownsCard()) cardTarget.done(clean);
    state.cache.set(key, clean);
    finishEntry(entry, clean, { page: sel.page, retryLabel: tr("重新翻译"), onRetry: retry });
  } catch (e) {
    if (isAbort(e) || ctl.signal.aborted || !isCurrent()) {
      target.done(received);
      if (ownsCard()) cardTarget.done(received);
      const record = entry.root.__sessionRecord;
      if (record) { record.text = received; record.status = 'stopped'; }
      finishEntry(entry, received, { page: sel.page, status: 'stopped', retryLabel: tr("重新翻译"), onRetry: retry, restore: !isCurrent() });
      return { status: 'stopped' };
    }
    else {
      target.fail(errText(e));
      if (ownsCard()) cardTarget.fail(errText(e));
      addFailureRetry(entry, errText(e), retry);
      return { status: 'failed' };
    }
  } finally {
    job.end(); entry.root.__translationController = null;
  }
  return { status: 'complete' };
}

/** 截图翻译的重试描述（只存附件 id + 页码/标签/目标语言，不存 base64 图片本体） */
function translateShotRetryPayload({ docId, sid, page, label, refId = '', targetLang = '' }) {
  return {
    kind: 'translate-shot',
    docId: String(docId || ''),
    sid: String(sid || '').slice(0, 40),
    page: page || null,
    label: String(label || tr("截图")).slice(0, 120),
    targetLang: translationTarget(targetLang),
    refId: validAttachmentId(refId) ? refId : '',
  };
}

/**
 * 截图翻译（2026-11-03）：把框选到的 PDF 区域当图片发给模型，直接翻译图里的文字。
 * 与划词翻译的区别：选区来自像素而不是文本层，所以图表、公式、扫描页也能翻。
 * 目标语言跟随输入框旁「译成」的选择（用户 m10802：之前写死中文，切 English 也出中文）。
 */
async function doTranslateShot({ shot, page = null, label = tr("截图"), refId = '', sid = null, docId = '', targetLang = '', task = null, inCard = false,
  selectCard = record => translationCardUI?.select(record) } = {}) {
  if (!task && !await allowEdit(tr("译文"))) return false;
  const dataUrl = String(shot?.dataUrl || '');
  if (!dataUrl) return false;
  if (task && (task.controller.signal.aborted || !task.isCurrent())) return { status: 'stopped' };
  const curDocId = state.doc?.docId || null;
  const targetDoc = String(docId || '') || curDocId;
  if (!targetDoc) { toast(tr("先打开一篇论文，再框选截图翻译"), 'err'); return false; }
  if (targetDoc !== curDocId) { toast(tr("这张截图属于另一篇论文，请切回原论文后重试"), 'err', 3200); return false; }
  if (!ensureReady()) return false;
  if (!task && !inCard) revealTranslatePanel();
  const openSeq = state.openSeq;
  const isCurrent = task?.isCurrent || (() => targetDoc === (state.doc?.docId || '') && openSeq === state.openSeq);
  const lang = resolveTranslateTarget(targetLang);
  const pageNo = Number(page) > 0 ? Number(page) : null;
  const label0 = String(label || tr("截图")).slice(0, 120);
  const sessionSid = task ? task.batch.sid : typeof sid === 'string' ? sid : activeSidFor(targetDoc);
  let finalRef = validAttachmentId(refId) ? refId : '';
  const retryOf = (rid) => translateShotRetryPayload({ docId: targetDoc, sid: sessionSid, page: pageNo, label: label0, refId: rid || '', targetLang: lang });

  const entry = translationTaskEntry(task) || addEntry({
    block: 'translate', tag: 'translation', page: pageNo, quote: label0,
    thumbs: [dataUrl], retry: retryOf(finalRef), reveal: !task && !inCard,
  });
  if (task) task.item.entry = entry;
  if (inCard) selectCard(entry.root.__sessionRecord);
  const retryUnfinished = () => task && translationBatches.get(targetDoc) === task.batch
    ? resumeTranslationBatch(task.batch) : retryTranslateShot(retryOf(finalRef));
  // 译文块默认隐藏 .acts（「最纯净的界面」）：截图翻译失败/被停止时要让重试按钮可见
  entry.root.classList.add('msg-shot-translate');

  const target = streamTarget(entry.body);
  const job = beginTranslationJob(entry, task?.controller), ctl = job.controller;
  let received = '';
  try {
    if (!await job.ready || ctl.signal.aborted || !isCurrent()) throw new DOMException(tr("已停止"), 'AbortError');
    // 图片单独存：会话 JSON 只记 {id,w,h,label}，恢复/重试时按 id 取回原图
    if (!finalRef) {
      finalRef = await uploadAttachment(dataUrl, targetDoc, sessionSid);
      if (task) task.item.ref = finalRef;
    }
    // 复用已保存原图时，新建/恢复的结果条目也必须携带 shots，重启后才能显示缩略图。
    const rec = entry.root.__sessionRecord;
    if (finalRef && rec) {
      rec.screenshot = true;
      rec.shots = [{ id: finalRef, w: Number(shot?.width) || 0, h: Number(shot?.height) || 0, label: label0 }];
      rec.retry = retryOf(finalRef);
    }
    if (rec && isCurrent()) scheduleSessionSave();
    if (ctl.signal.aborted || !isCurrent()) throw new DOMException(tr("已停止"), 'AbortError');
    warnIfNoVisionModel(true);
    const messages = translateShotMessages({
      page: pageNo, docTitle: state.doc?.name || '', label: label0, targetLang: lang,
    });
    const last = messages[messages.length - 1];
    if (last && typeof last.content === 'string') {
      last.content = [
        { type: 'text', text: last.content },
        { type: 'image_url', image_url: { url: dataUrl } },
      ];
    }
    const full = await chat({
      messages,
      signal: ctl.signal,
      onDelta: (piece, all) => { if (isCurrent() && !ctl.signal.aborted) { received = all; target.push(all); } },
      onTick: () => refreshBusyState(),
    });
    if (ctl.signal.aborted || !isCurrent()) throw new DOMException(tr("已停止"), 'AbortError');
    const clean = String(full || '').trim();
    target.done(clean);
    finishEntry(entry, clean, { page: pageNo, retryLabel: tr("重新翻译"), onRetry: () => retryTranslateShot(retryOf(finalRef)) });
    return { status: 'complete' };
  } catch (e) {
    if (isAbort(e) || ctl.signal.aborted || !isCurrent()) {
      target.done(received);
      const rec = entry.root.__sessionRecord;
      if (rec) { rec.status = 'stopped'; rec.text = received; }
      finishEntry(entry, received, { page: pageNo, status: 'stopped', onRetry: retryUnfinished,
        retryLabel: task ? tr("继续未完成") : tr("重新翻译"), restore: !isCurrent() });
      return { status: 'stopped' };
    } else {
      target.fail(errText(e));
      addFailureRetry(entry, errText(e), retryUnfinished);
      return { status: 'failed' };
    }
  } finally {
    job.end();
    scrollBody(entry.root.closest('.ai-body'));
    entry.root.__translationController = null;
  }
}

/** 重试截图翻译：按附件 id 取回原图再跑（原图已被清理时提示重新框选） */
function retryTranslateShot(payload) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const inCard = !$('#translationCard').classList.contains('hidden');
  const docId = p.docId || state.doc?.docId || '';
  if (!docId || docId !== state.doc?.docId) { toast(tr("这张截图属于另一篇论文，请切回原论文后重试"), 'err', 3200); return; }
  const sid = typeof p.sid === 'string' ? p.sid : activeSidFor(docId);
  const openSeq = state.openSeq;
  const refId = validAttachmentId(p.refId) ? p.refId : '';
  if (!refId) { toast(tr("截图没有保存下来，请重新框选翻译"), 'err', 4200); return; }
  (async () => {
    const dataUrl = await fetchAttachmentDataUrl(refId, docId, sid);
    if (docId !== state.doc?.docId || openSeq !== state.openSeq) return;
    if (!dataUrl) { toast(tr("截图文件已不在，请重新框选翻译"), 'ok', 5200); return; }
    await doTranslateShot({ shot: { dataUrl, width: 0, height: 0 }, page: p.page || null, label: p.label || tr("截图"),
      refId, sid, docId, targetLang: p.targetLang || '', inCard });
  })();
}

async function doExplain(sel) {
  if (!await allowEdit(tr("问答"))) return;
  if (state.busy) return;
  const text = sel.cleanText || cleanText(sel.text);
  if (!text || !ensureReady()) return;
  /* 解释结果写在问答面板里。如果问答那边还停在「选择会话」卡片上（比如用户只在译文面板
     里划词，从没点过会话），直接输出会写进看不见的空会话、事后选会话时又整段丢掉。
     先把最近的会话打开（没有就新建），再继续解释 —— 结果会接在那段对话后面。 */
  if (sessionsIsEntryMode()) {
    const ok = await sessionsOpenLatestForOutput();
    if (!ok) return;
  }
  const docId = state.doc?.docId || null;
  const openSeq = state.openSeq;
  const sid = activeSidFor(docId);
  const history = snapshotHistory(state.history);
  const fromRight = sel.source === 'right';
  const reading = resolveReadingRequest({ question: tr("请解释这段内容涉及的知识。"), selection: text, page: sel.page, history,
    selectionSource: fromRight ? 'right' : '' });
  // 「释」直接写在侧栏里，不弹浮层 —— 解释是要读的，不是瞄一眼的
  revealPanel('chat');
  const entry = addEntry({ block: 'chat', tag: 'explanation', page: sel.page, quote: text,
    retry: { kind: 'explain', docId: state.doc?.docId || null, text, page: sel.page || null,
      source: fromRight ? 'right' : '' } });
  const target = streamTarget(entry.body);
  const ctl = makeController();
  if (!ctl) return;
  setBusy(true, '0s');
  let received = '';
  try {
    const context = sel.page ? await viewer.getContextAround(sel.page, text) : '';
    const references = await readingReferences(text);
    if (!readingRequestCurrent({ docId, openSeq, sid })) return;
    if (ctl.signal.aborted) throw new DOMException(tr("已停止"), 'AbortError');
    const citationMat = citationMaterialsFor({
      context, references, scanned: false, pageRole: 'selection',
      pending: { firstPage: sel.page || null, reading },
    });
    activeCitationPlan = null;
    const full = await chat({
      messages: explainMessages({ selection: text, context, page: sel.page, docTitle: state.doc?.name, history, reading, references,
        selectionSource: fromRight ? 'right' : '',
        profileBlock: askProfileBlock(text + "\n" + context, reading.question, { docId }),
        availablePages: citationMat.availablePages,
        scopeLabel: tr("选区"), objectLabel: objectLabelFor({ question: reading.question }, reading) }),
      signal: ctl.signal,
      onDelta: (piece, all) => { received = all; target.push(all); },
      onTick: (ms) => setBusy(true, `${(ms / 1000).toFixed(0)}s`),
    });
    if (!readingRequestCurrent({ docId, openSeq, sid })) return;
    await auditAnswerCitations(full, { availablePages: citationMat.availablePages, scanned: false });
    if (!readingRequestCurrent({ docId, openSeq, sid })) return;
    target.done(full);
    state.history = snapshotHistory([...state.history, ...readingTurn(reading, full)]);
    scheduleSessionSummary();
    finishEntry(entry, full, { page: sel.page, basis: citationMat.basis, onAsk: () => addToChat(sel) });
  } catch (e) {
    if (!readingRequestCurrent({ docId, openSeq, sid })) return;
    if (isAbort(e)) {
      target.done(received);
      finishEntry(entry, received, { page: sel.page, status: 'stopped', onAsk: () => addToChat(sel), onRetry: () => doExplain(sel) });
    }
    else {
      target.fail(errText(e));
      addFailureRetry(entry, errText(e), () => doExplain(sel));
    }
  } finally {
    if (state.abort === ctl) { state.abort = null; state.abortReason = ''; setBusy(false); }
  }
}


const uid = () => `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** 把选中的文字加进「待发送附件」，可以连续加多段，也可以再加图片 */
function addToChat(sel) {
  if (!sel || state.busy) return;
  const text = sel.cleanText || cleanText(sel.text || '');
  if (!text) return;
  revealPanel('chat');
  const fromRight = sel.source === 'right';
  state.attachments.push({
    id: uid(), kind: 'text',
    // 右栏文字不挂页码；正文选区自带页，兜底也按屏幕实际页现算（viewer.current 有滚动节流，会慢一拍）
    page: fromRight ? null : (sel.page || viewer?.currentVisiblePage?.() || viewer?.current || null),
    text,
    // 来源只用于附件行的提示：正文划选 / 右栏回答或译文里划选
    from: fromRight ? 'right' : '',
  });
  renderAttachments();
  revealPanel('chat');            // 必须把「问答」切到当前标签，否则输入框是 display:none，focus 白调
  $('#chatInput').focus();
  flashHint(tr("已加入问答区（共 {0} 项，可以继续加）", state.attachments.length));
}

/** 把一张截图加进附件 */
function addImageToChat(shot, page, label, { allowBusy = false, owner = null } = {}) {
  if (state.busy && !allowBusy && composerMode() !== 'translate') return;
  const target = owner || currentComposerOwner();
  if (!owner && composerMode() !== 'translate') revealPanel('chat');
  changeDraftAttachments(target, (items) => [...items, {
    id: uid(), kind: 'image', page, dataUrl: shot.dataUrl,
    w: shot.width, h: shot.height, pages: shot.pages || 1, label,
  }]);
  if (!sameComposerOwner(target, composerOwner)) return;
  // 译文面板里框选的截图也留在下方输入框（截图先放框里、再按 Enter 翻译，和问答一致，用户 m05190）
  if (rightPanelInCol(1) !== 'translate') revealPanel('chat');
  $('#chatInput').focus();
  flashHint(tr("已加入截图{0}，共 {1} 项", shot.pages > 1 ? tr("（跨 {0} 页）", shot.pages) : '', state.attachments.length));
}

function removeAttach(id) {
  if (state.busy && composerMode() !== 'translate') return;
  state.attachments = state.attachments.filter((a) => a.id !== id);
  renderAttachments();
}

function takeAttachments() {
  const list = state.attachments.slice();
  state.attachments = [];
  renderAttachments();
  return list;
}

function captureRetryDraft(entry, docId) {
  const owner = entry?.root.__sessionRecord?.retry?.composerOwner || currentComposerOwner('chat');
  if (sameComposerOwner(owner, composerOwner)) saveComposerDraft();
  return { owner, revision: composerDraftState(owner).revision,
    consumeText: entry?.root.__sessionRecord?.status === 'failed' };
}

function dropSentAttachments(pending, retryDraft = null) {
  const ids = new Set((pending?.attachments || []).map((a) => a && a.id).filter(Boolean));
  const owner = pending.composerOwner || { docId: pending.docId || '', mode: 'chat' };
  if (sameComposerOwner(owner, composerOwner)) saveComposerDraft();
  const draft = composerDrafts.read(owner);
  draft.attachments = draft.attachments.filter((a) => !ids.has(a.id));
  // 仅失败回填的原问题可被重试消费；重新生成和等待期间的新编辑保持原样。
  if (retryDraft?.consumeText && sameComposerOwner(owner, retryDraft.owner)
      && composerDraftState(owner).revision === retryDraft.revision
      && pending.inputValue && draft.text === pending.inputValue) draft.text = '';
  writeComposerDraft(owner, draft);
  if (sameComposerOwner(owner, composerOwner)) {
    $('#chatInput').value = draft.text;
    state.attachments = draft.attachments;
    resizeComposer();
    renderAttachments();
  }
}

/** 发送失败：回填原问答草稿；用户已写的下一条问题保持原样。 */
function restoreSentAttachments(pending) {
  const owner = pending.composerOwner || { docId: pending.docId || '', mode: 'chat' };
  if (sameComposerOwner(owner, composerOwner)) saveComposerDraft();
  const recoverable = (pending?.attachments || []).map((a) => {
    const copy = { ...a };
    // 草稿不属于某个会话；再发送时按当时的 sid 保存。原请求仍可复用自己的 ref 重试。
    if (copy.kind === 'image') delete copy.ref;
    return copy;
  });
  const draft = composerDrafts.restoreAttachments(owner, recoverable);
  if (!draft.text) draft.text = String(pending.inputValue || '');
  writeComposerDraft(owner, draft, { edited: true });
  if (sameComposerOwner(owner, composerOwner)) {
    $('#chatInput').value = draft.text;
    state.attachments = draft.attachments;
    resizeComposer();
    renderAttachments();
  }
}

function renderAttachments() {
  composerRevision += 1;
  saveComposerDraft();
  const row = $('#attachRow');
  if (!row) return;
  if (!state.attachments.length) {
    row.classList.add('hidden');
    row.replaceChildren();
    updateSendScope();
    composerCollapse?.sync();
    return;
  }
  row.classList.remove('hidden');
  const segments = composerMode() === 'translate' ? state.attachments.filter((a) => a.kind === 'text') : [];
  row.classList.toggle('has-translation-segments', segments.length > 0);
  row.replaceChildren(...state.attachments.map((a) => segments.includes(a)
    ? renderTranslationSegment(a, segments.indexOf(a), segments) : el('div', { class: `attach ${a.kind}` },
    a.kind === 'image'
      ? el('img', { src: a.dataUrl, title: tr("点开看大图"), onclick: () => window.open(a.dataUrl, '_blank') })
      : null,
    el('span', { class: 'at-meta' },
      a.page ? el('b', { text: tr("第{0}页", a.page) }) : null,
      a.from === 'right' ? el('b', { class: 'at-from', text: tr("右栏") }) : null,
      el('span', { class: 'at-text', text: a.kind === 'image' ? (a.label || tr("截图")) : a.text.replace(/\s+/g, ' ') }),
    ),
    el('button', { type: 'button', class: 'at-x', title: tr("移除"), onclick: () => removeAttach(a.id) }, iconEl('close', { size: 13 })),
  )));
  $$('#attachRow .at-x').forEach((button) => { button.disabled = state.busy && composerMode() !== 'translate'; });
  updateSendScope();
  composerCollapse?.sync();
}

let hintTimer = null;
function flashHint(msg, ms = 3200) {
  const node = $('#composerHint');
  node.textContent = msg;
  if (hintTimer) clearTimeout(hintTimer);
  hintTimer = setTimeout(() => { hintTimer = null; if (!state.busy) updateComposerHint(); }, ms);
}

/* ── 第一次打开/切换论文的加载提示（热切换不显示，避免「点了没反应」） ── */
let docLoadingTimer = 0;
function showDocLoading(name) {
  const box = $('#docLoading');
  if (!box) return;
  const label = String(name || '').replace(/\.pdf$/i, '');
  const text = $('#docLoadingText');
  if (text) text.textContent = label ? tr("正在打开《{0}》…", label) : tr("正在打开…");
  box.classList.remove('hidden');
  if (docLoadingTimer) clearTimeout(docLoadingTimer);
  // 安全兜底：任何异常路径都不能让这层一直盖着正文
  docLoadingTimer = setTimeout(hideDocLoading, 25000);
}
function hideDocLoading() {
  const box = $('#docLoading');
  if (box) box.classList.add('hidden');
  if (docLoadingTimer) { clearTimeout(docLoadingTimer); docLoadingTimer = 0; }
}


function initComposer() {
  $('#composer').addEventListener('submit', (e) => { e.preventDefault(); send(); });
  syncComposerMode();
  $('#stopBtn').onclick = () => {
    abortStream('user', userStopScope()); setHint(tr("正在停止…"));
  };
  $('#clipBtn').onclick = () => state.startRegion?.(composerMode());
  const picker = $('#chatImageFiles');
  let pickerOwner, pickerChat;
  $('#chatImageBtn').onclick = () => {
    pickerOwner = composerOwner;
    pickerChat = currentChatKey();
    picker.click();
  };
  picker.addEventListener('change', () => {
    const files = [...picker.files];
    picker.value = '';
    importComposerImages(files, pickerOwner, pickerChat);
  });
  // 「清空会话」不再常驻在输入框下面，改挂在会话菜单里。
  // 这里的绑定用可选链，元素不在也不抛。
  const clearBtn = $('#clearSession');
  if (clearBtn) clearBtn.onclick = clearCurrentSession;
  renderAttachments();

  const ta = $('#chatInput');
  ta.addEventListener('paste', event => {
    const files = [...(event.clipboardData?.files || [])].filter(file => file.type.startsWith('image/'));
    if (!files.length || $('#chatImageBtn').disabled) return;
    if (!event.clipboardData.getData('text/plain')) event.preventDefault();
    importComposerImages(files, composerOwner, currentChatKey());
  });
  ta.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
  });
  ta.addEventListener('input', () => {
    composerRevision += 1;
    saveComposerDraft({ edited: true });
    resizeComposer();
    updateSendScope();
  });
  /* 不用的时候收成一行药丸；点击 / 聚焦 / Tab / 拖文件进来就展开（见 composer-collapse.js）。
     起始页那只大输入框是主角，不参与折叠。 */
  composerCollapse = createComposerCollapse({
    form: $('#composer'),
    input: ta,
    // 生成中 / 截图中 / 有待发附件或整批翻译时保持展开，避免停止按钮与附件跟着跳动
    hasPending: () => !!state.busy || !!state.attachments?.length || !!activeTranslationBatch
      || !$('#translationBatch')?.classList.contains('hidden'),
    allowed: () => !document.body.classList.contains('agent-landing'),
  });
  composerCollapse.sync();
}


/** 整篇论文此刻能不能开：要有一篇真的装好的论文 */
const fullScopeAvailable = () => !!state.doc && !!viewer?.pdf && state.viewerDocId === state.doc?.docId;


const SCOPE_RANGES = {
  current: { key: 'current', short: tr("当前内容"), icon: 'region', full: false, web: false,
    desc: tr("只发送你选中的文字；没有选中就发送当前页上下文") },
  paper: { key: 'paper', short: tr("整篇论文"), icon: 'book', full: true, web: false,
    desc: tr("发送整篇论文作为上下文") },
  web: { key: 'web', short: tr("联网搜索"), icon: 'link', full: false, web: true,
    desc: tr("带论文片段的同时联网查一次资料") },
  'paper-web': { key: 'paper-web', short: tr("论文 + 联网"), icon: 'book', full: true, web: true,
    desc: tr("发送整篇论文，并先联网查一次资料") },
};

/** 设置页两个偏好 → 初始范围（沿用老存档语义，不改变既有默认「整篇 + 联网」）
 *  ⚠️ 只读 uiStyle（偏好本身），不要读 state.useFullText：那是「当次发送」的运行时值，
 *  混用会出现「默认开着整篇、范围却是当前内容」这种自相矛盾的初始态。 */
function rangeFromPrefs() {
  const full = uiStyle.useFullText !== false;
  const web = uiStyle.useWeb !== false;
  if (full && web) return 'paper-web';
  if (full) return 'paper';
  if (web) return 'web';
  return 'current';
}

function currentRange() {
  return SCOPE_RANGES[state.scopeRange] ? state.scopeRange : 'paper-web';
}

/** 按给定范围开关 state 的两个标记（发送前 / 换论文后调用；同一套推导，不重复实现） */
function applyRangeForSend(rangeKey) {
  const r = SCOPE_RANGES[rangeKey] || SCOPE_RANGES['paper-web'];
  state.useFullText = r.full;
  state.useWeb = r.web;
  return r;
}

/** 这次到底会发什么 —— 给发送框那句短状态用（不让人猜范围） */
function rangeOverview() {
  const connection = conversationConnections.get(currentChatKey());
  if (integrationStatus && (connection ? connection.provider === 'codex' : state.sessionEntries.some(row => row.codex))) {
    if (connection) {
      if (connection.paperIds === '*') return tr('Codex · 可使用整个资料库');
      const count = connection.paperIds.length, paper = chatReadingPaper();
      if (!count) return tr('Codex · 仅聊天，尚未授权论文');
      if (paper?.paperId) return connection.paperIds.includes(paper.paperId)
        ? tr('Codex · 当前论文可读（已选 {0} 篇）', count) : tr('Codex · 当前论文未授权（已选 {0} 篇）', count);
      return tr('Codex · 已授权 {0} 篇论文', count);
    }
    return tr('Codex 按会话授权读取论文；在“设置 → 对话连接”中选择资料范围。');
  }
  const r = SCOPE_RANGES[currentRange()];
  if (agentWorkspaceView === 'full' && !chatReadingPaper()) return sendScopeText({ attachments: state.attachments,
    history: state.history, useFullText: false, useWeb: r.web, query: $('#chatInput')?.value || '', docId: null });
  const sel = String(state.selection || '').replace(/\s+/g, ' ').trim();
  const head = sel ? tr("选中 {0}{1}", sel.slice(0, 24), sel.length > 24 ? '…' : '') : tr("当前页上下文");
  const tail = [];
  if (r.full) tail.push(fullScopeAvailable() ? tr("整篇论文") : tr("整篇论文（暂不可提取）"));
  if (r.web) tail.push(tr("联网搜索"));
  return tail.length ? `${head} · ${tail.join(' · ')}` : head;
}

function updateComposerHint() {
  $('#chatImageBtn').disabled = conversationMoveBusy || (state.busy && composerMode() !== 'translate');
  if (conversationMoveBusy) {
    $('#sendBtn').disabled = true;
    $('#clipBtn').disabled = true;
    return;
  }
  if (state.busy) {
    const translating = composerMode() === 'translate';
    $('#sendBtn').disabled = !translating;
    $('#clipBtn').disabled = !translating;
    return;
  }
  if (composerMode() === 'translate') {
    const segments = state.attachments.filter((a) => a.kind === 'text');
    const text = translationDraftText($('#chatInput')?.value || '', segments);
    const images = state.attachments.filter((a) => a.kind === 'image').length;
    $('#sendBtn').title = tr("{0}（Enter）· Shift+Enter 换行", segments.length ? tr("合并翻译") : tr("翻译"));
    $('#chatInput').placeholder = segments.length ? tr("继续补充原文…") : tr("粘贴原文…");
    setHint(segments.length ? tr("将合并翻译 {0} 段选文{1}", segments.length, images ? tr(" · {0} 张截图另译", images) : '')
      : images ? tr("{0} 张截图{1}将分别翻译", images, text ? tr("与输入文字") : '') : '');
    return;
  }
  setHint(rangeOverview());
  const key = currentChatKey(), connection = conversationConnections.get(key);
  if (integrationStatus && !connection && !conversationConnectionReads.has(key)) {
    const scope = sessionScopeKey(), sid = activeSidFor(state.doc?.docId);
    conversationConnectionReads.add(key);
    void getCodexConversation(scope, sid).then(info => {
      // A settings save may have installed a newer revision while this read was pending.
      if ((conversationConnections.get(key)?.revision ?? -1) <= info.revision) rememberConversationConnection(scope, sid, info);
      if (currentChatKey() === key && !state.busy) updateComposerHint();
    }).catch(() => {}).finally(() => conversationConnectionReads.delete(key));
  }
  if (connection?.provider === 'codex' || !connection && state.sessionEntries.some(row => row.codex)) {
    $('#composerHint')?.append(el('button', { type: 'button', class: 'composer-scope-link', text: tr('设置资料范围'), onclick: async () => {
      await openSettings(); showSettingsPane('codex');
    } }));
  }
}

/** 兼容旧调用点：发送范围芯片移除后，这里只刷新输入框旁边那句提示。 */
function renderScopeMenu() {
  updateComposerHint();
}

/** 脚本/自动化可直接改这一次发送的范围（输入框旁的芯片已于 2026-11-04 移除，
 *  界面上只保留设置页「交互与发送」里的两个默认值）。 */
function setScopeRange(key) {
  if (!SCOPE_RANGES[key]) return;
  state.scopeRange = key;
  applyRangeForSend(key);
  updateComposerHint();
}

/** 输入框下面那行小字，用于显示进度；传空字符串清掉 */
function setHint(t) {
  const h = $('#composerHint');
  if (h) h.textContent = t || '';
}

/* ------------------------------------------------------------ 扫描件：页型 / 页图 / 图片阅读索引 */

// A 线 P3：页型识别与图片阅读索引的缓存键都带提示词系统版本（提示词/转写规则一改就失效）
// 页型扫描缓存版本：v1 的实现里 profile.version 跟这个常量对不上，等于缓存永远不命中、每次打开都重扫；
// 这里升到 scan2 并让 saveCachedDocProfile 写入匹配版本，同时大文件改用抽样扫描（见 pdfview.scanDocProfile）。
const DOC_PROFILE_VERSION = `${PROMPT_SYSTEM_VERSION}-scan2`;
const SCAN_DIGEST_VERSION = PROMPT_SYSTEM_VERSION;
/** 扫描件一次问答带几张页图（整篇类问题） */
const SCAN_PAGES_MAX = 5;
/** 生成图片阅读索引时最多转写几页 */
const SCAN_DIGEST_PAGES = 8;

/** 论文文件指纹：换文件（大小/mtime 变了）就让页型缓存和阅读索引失效 */
function paperFingerprint(docId) {
  const p = (state.papers || []).find((x) => x && x.docId === docId);
  if (!p) return '';
  return `${p.size || 0}:${Math.round(Number(p.mtime) || 0)}`;
}
function docProfileCacheKey(docId) {
  const fp = paperFingerprint(docId);
  return fp ? `reader.docProfile.${DOC_PROFILE_VERSION}:${docId}:${fp}` : '';
}
function scanDigestCacheKey(docId) {
  const fp = paperFingerprint(docId);
  return fp ? `reader.scanDigest.${SCAN_DIGEST_VERSION}:${docId}:${fp}` : '';
}
function loadCachedDocProfile(docId) {
  try {
    const key = docProfileCacheKey(docId);
    if (!key) return null;
    const parsed = JSON.parse(localStorage.getItem(key) || 'null');
    return parsed && parsed.version === DOC_PROFILE_VERSION && Array.isArray(parsed.pages) ? parsed : null;
  } catch { return null; }
}
function saveCachedDocProfile(docId, profile) {
  try {
    const key = docProfileCacheKey(docId);
    if (key) localStorage.setItem(key, JSON.stringify({ ...profile, version: DOC_PROFILE_VERSION }));
  } catch { /* localStorage 满了也不影响阅读 */ }
}
function loadCachedScanDigest(docId) {
  try {
    const key = scanDigestCacheKey(docId);
    if (!key) return '';
    const parsed = JSON.parse(localStorage.getItem(key) || 'null');
    return parsed && parsed.version === SCAN_DIGEST_VERSION && typeof parsed.text === 'string' ? parsed.text : '';
  } catch { return ''; }
}
function saveCachedScanDigest(docId, text) {
  try {
    const key = scanDigestCacheKey(docId);
    if (key) localStorage.setItem(key, JSON.stringify({ version: SCAN_DIGEST_VERSION, text, at: Date.now() }));
  } catch { /* 同上 */ }
}

/** 应用页型扫描结果：扫描件提示一次，并刷新发送范围提示 */
function applyDocProfile(docId, profile) {
  if (state.doc?.docId !== docId) return;
  state.docProfile = profile;
  state.docProfileDoc = docId;
  updateSendScope();
  if (profile?.scanned && !state.scanNoticeShown[docId]) {
    state.scanNoticeShown[docId] = true;
    // 主模型支持视觉时（如 deepseek-flash）直接读页面图；单独配了视觉模型更稳。
    // 用户口径（2026-11-02）：右下角只弹问题类提示，扫描件说明属于信息类 → 放到输入框下方的小字里，不弹窗。
    setHint(tr("扫描件 · 请使用支持图片的模型理解页面"));
  }
}

/** 打开论文后后台跑一次页型扫描（命中本地缓存就直接用） */
function startDocProfileScan(docId) {
  const myDoc = docId || state.doc?.docId;
  if (!myDoc || !viewer?.pdf) return Promise.resolve(null);
  if (state.docProfile && state.docProfileDoc === myDoc) return Promise.resolve(state.docProfile);
  if (state.docProfilePromise) return state.docProfilePromise;
  const cached = loadCachedDocProfile(myDoc);
  if (cached) { applyDocProfile(myDoc, cached); return Promise.resolve(cached); }
  state.docProfilePromise = (async () => {
    try {
      const profile = await viewer.scanDocProfile();
      if (!profile || state.doc?.docId !== myDoc) return null;
      saveCachedDocProfile(myDoc, profile);
      applyDocProfile(myDoc, profile);
      return profile;
    } catch { return null; }
    finally { state.docProfilePromise = null; }
  })();
  return state.docProfilePromise;
}

/** 扫描件一次问答带哪些页的图片 */
function pickScanPages(profile, { question = '', page = null, whole = false } = {}) {
  const total = Number(profile?.numPages) || viewer?.numPages || 1;
  const current = clamp(Number(page) || viewer?.current || 1, 1, total);
  const set = new Set([current]);
  const wholeQ = whole || /这篇论文|本文|整篇|全文|整体|方法|结论|实验|总结|贡献|摘要|abstract|conclusion/i.test(String(question || ''));
  if (wholeQ) {
    for (const p of [1, 2, total - 1, total]) if (p >= 1 && p <= total) set.add(p);
    const scanned = (profile?.scanPages || []).filter((p) => p !== current);
    const step = Math.max(1, Math.ceil(scanned.length / Math.max(1, SCAN_PAGES_MAX - set.size)));
    for (let i = 0; i < scanned.length; i += step) set.add(scanned[i]);
  } else {
    if (current > 1) set.add(current - 1);
    if (current < total) set.add(current + 1);
  }
  return [...set].sort((a, b) => a - b).slice(0, SCAN_PAGES_MAX);
}

/** 逐页渲染成图片（并发 3 张，页数少所以很快；失败跳过该页） */
async function renderScanPages(pages = []) {
  const list = [...new Set((pages || []).map((p) => Number(p)).filter((p) => Number.isInteger(p) && p >= 1))];
  const out = [];
  let cursor = 0;
  const worker = async () => {
    while (cursor < list.length) {
      const p = list[cursor++];
      try {
        const shot = await viewer.capturePageImage(p, { maxDim: 1400 });
        out.push({ page: p, ...shot });
      } catch { /* 单页渲染失败不挡整次请求 */ }
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, list.length) }, worker));
  return out.sort((a, b) => a.page - b.page);
}

/** 把页面图片追加到本轮最后一条 user 消息（文本 + image_url 多段内容） */
function attachPageImages(messages, pageImages = []) {
  if (!Array.isArray(messages) || !messages.length || !pageImages.length) return messages;
  const last = messages[messages.length - 1];
  if (!last || last.role !== 'user') return messages;
  const parts = Array.isArray(last.content)
    ? last.content
    : [{ type: 'text', text: String(last.content || '') }];
  if (!Array.isArray(last.content)) last.content = parts;
  const label = pageImages.map((im) => `【第${im.page}页原图】见附图`).join('\n');
  const first = parts.find((p) => p && p.type === 'text');
  if (first) first.text = `${first.text || ''}\n\n${label}`;
  else parts.unshift({ type: 'text', text: label });
  for (const im of pageImages) {
    if (im?.dataUrl) parts.push({ type: 'image_url', image_url: { url: im.dataUrl } });
  }
  return messages;
}

let visionWarned = false;
/** 发图前提醒一次：没配视觉模型时图片仍会走主模型，不支持图片的模型会报错 */
function warnIfNoVisionModel(hasImages) {
  if (!hasImages || visionWarned) return;
  if (String(Settings.data.visionModel || '').trim()) return;
  visionWarned = true;
  flashHint(tr("未配置「视觉模型」：图片会交给主模型；如果它不支持读图，请到设置里填一个视觉模型"));
}

/** 图片阅读索引要转写的页：首 2 页 + 扫描页采样 + 末 2 页 */
function sampleScanPages(profile) {
  const total = Number(profile?.numPages) || viewer?.numPages || 1;
  const set = new Set();
  for (const p of [1, 2, total - 1, total]) if (p >= 1 && p <= total) set.add(p);
  const scanned = (profile?.scanPages || []).filter((p) => p >= 1 && p <= total);
  const step = Math.max(1, Math.ceil(scanned.length / Math.max(1, SCAN_DIGEST_PAGES - set.size)));
  for (let i = 0; i < scanned.length && set.size < SCAN_DIGEST_PAGES; i += step) set.add(scanned[i]);
  return [...set].sort((a, b) => a - b).slice(0, SCAN_DIGEST_PAGES);
}

/**
 * 扫描件的「图片阅读索引」：逐页 AI 转写 → 拼成可当作全文用的文本。
 * @deprecated 2026-11-02：用户口径「直接读图，本来就能看图」——扫描件不再做逐页 AI 转写
 *   （旧路径首次要串行 8 次视觉模型调用，十几秒到一分钟）。教学与 Agent 都已改为直接带页图，
 *   这里保留实现 + 页级缓存，仅作为以后「模型不支持看图」时的兜底；当前没有调用点。
 */
async function ensureScanDigest(docId, profile) {
  const myDoc = docId || state.doc?.docId;
  if (!myDoc) return '';
  if (state.scanDigest && state.scanDigestDoc === myDoc) return state.scanDigest;
  const cached = loadCachedScanDigest(myDoc);
  if (cached) { state.scanDigest = cached; state.scanDigestDoc = myDoc; return cached; }
  if (state.scanDigestPromise) return state.scanDigestPromise;
  const pages = sampleScanPages(profile);
  const myTitle = state.doc?.name || '';
  state.scanDigestPromise = (async () => {
    const rows = [];
    try {
      for (let i = 0; i < pages.length; i++) {
        if (state.doc?.docId !== myDoc) return '';
        setHint(tr("扫描件：正在阅读第 {0} 页（{1}/{2}）…", pages[i], i + 1, pages.length));
        const shot = await viewer.capturePageImage(pages[i], { maxDim: 1400 });
        if (state.doc?.docId !== myDoc) return '';
        let text = '';
        try {
          text = await chat({
            messages: attachPageImages(scanPageMessages({ page: pages[i], docTitle: myTitle }), [shot]),
            signal: state.abort?.signal,
            stream: false,
            temperature: 0,
          });
        } catch (e) {
          if (isAbort(e)) return '';
          text = '';
        }
        const clean = String(text || '').trim();
        if (clean) rows.push(`===== p.${pages[i]} =====\n${clean}`);
      }
      if (!rows.length) return '';
      const combined = `【扫描件图片阅读索引 · 由页面图片逐页转写，可能有错字】\n${rows.join('\n\n')}`.slice(0, 24000);
      if (state.doc?.docId !== myDoc) return '';
      saveCachedScanDigest(myDoc, combined);
      state.scanDigest = combined;
      state.scanDigestDoc = myDoc;
      return combined;
    } finally {
      state.scanDigestPromise = null;
      setHint('');
    }
  })();
  return state.scanDigestPromise;
}

/** 用户明确选择「整篇」后读取文本，默认打开论文不触发全文提取。 */
async function warmDocText() {
  if (!viewer?.pdf || !state.doc) return;
  const myDoc = state.doc.docId;
  if (state.docText && state.docTextDoc === myDoc) return;
  // 扫描件没有文本层：不白跑一遍全文抽取，直接把「按页图理解」告诉用户
  const profile = state.docProfileDoc === myDoc ? state.docProfile : await startDocProfileScan(myDoc);
  if (profile?.scanned) {
    state.docText = '';
    state.docTextDoc = myDoc;
    updateSendScope();
    setHint(tr("扫描件 · 将通过图片理解页面"));
    return;
  }
  try {
    setHint(tr("正在读取整篇论文…"));
    const text = await viewer.getAllText((i, n) => setHint(tr("正在读取整篇论文 {0}/{1} 页", i, n)));
    // 抽的过程中可能已经换了论文：那就丢掉，别把空串记到新文档头上
    if (state.doc?.docId !== myDoc) return;
    state.docText = text;
    state.docTextDoc = myDoc;
    updateSendScope();
    // 用户在读取过程中取消了这次范围，就不要把过时的完成提示写回输入框。
    if (!state.useFullText) return;
    setHint(text ? tr("已准备好整篇论文") : tr("这篇文章抽不出文本（可能是扫描件），改用框选截图问"));
  } catch {
    if (state.doc?.docId !== myDoc) return;
    setHint(tr("读取整篇论文失败，这次提问只带选中内容和当前页上下文"));
    updateSendScope();
  }
}

/** 超过这个字数就不原样发全文了，改发「阅读索引 + 相关段落」 */
let FULL_LIMIT = 100000;
/** 索引模式下一次取几段原文 */
const PICK_K = 6;

async function renderChatJobPages(job, pages = []) {
  const list = [...new Set(pages.map(Number))].filter(page => Number.isInteger(page) && page >= 1 && page <= job.reader.numPages);
  const out = [];
  let cursor = 0;
  const worker = async () => {
    while (cursor < list.length) {
      if (job.controller.signal.aborted) throw new DOMException(tr("已停止"), 'AbortError');
      const page = list[cursor++];
      try { out.push({ page, ...await job.reader.capturePageImage(page, { maxDim: 1400 }) }); }
      catch (error) { if (isAbort(error)) throw error; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, list.length) }, worker));
  return out.sort((a, b) => a.page - b.page);
}

async function buildChatJobContext(job, question, selection, { page = null, whole = false } = {}) {
  const reader = job.reader;
  const check = () => { if (job.controller.signal.aborted) throw new DOMException(tr("已停止"), 'AbortError'); };
  const hint = text => { if (chatJobVisible(job)) setHint(text); };
  check();
  const profile = await reader.scanDocProfile().catch(() => null);
  check();
  if (profile?.scanned || job.pending.scanned) {
    hint(tr("扫描件：正在准备页面图片…"));
    const pages = pickScanPages({ ...profile, numPages: reader.numPages }, {
      question, page: page || job.pending.firstPage || reader.current || 1, whole,
    });
    const pageImages = await renderChatJobPages(job, pages);
    check();
    hint('');
    return { text: '', mode: 'scan', chars: 0, profile, pageImages };
  }
  if (!job.docText) job.docText = await reader.getAllText((i, n) => { check(); hint(tr("正在读取整篇论文 {0}/{1} 页", i, n)); });
  check();
  const text = job.docText || '';
  if (!text) { hint(''); return null; }
  if (text.length <= FULL_LIMIT) { hint(''); return { text, mode: 'full', chars: text.length }; }
  if (!job.docDigest) {
    hint(tr("整篇论文较长，正在生成阅读索引（只做一次）…"));
    job.docDigest = await chat({ messages: digestMessages({ text: text.slice(0, 240000), docTitle: job.docTitle }),
      signal: job.controller.signal, onTick: () => hint(tr("正在生成阅读索引…")) });
  }
  check();
  hint('');
  return { text: `【阅读索引】\n${job.docDigest}\n\n【与本次问题最相关的原文段落】\n${pickRelevantPages(text, `${question}\n${selection || ''}`, PICK_K)}`,
    mode: 'digest', chars: text.length };
}

async function buildDocContext(question, selection, { page = null, forTeaching = false, whole = false } = {}) {
  if (!state.doc) return null;
  const myDoc = state.doc.docId;
  const myTitle = state.doc.name;
  const myOpen = state.openSeq;
  const stillCurrent = () => state.doc?.docId === myDoc && (myOpen == null || state.openSeq === myOpen)
    && (!state.viewerDocId || state.viewerDocId === myDoc);
  const stale = () => {
    const e = new Error(tr("论文已切换，丢弃旧论文上下文"));
    e.name = 'AbortError';
    return e;
  };
  // ① 扫描件：没有文本层 → 带页面图片（教学类再补图片阅读索引）
  const profile = await startDocProfileScan(myDoc).catch(() => null);
  if (!stillCurrent()) throw stale();
  if (profile?.scanned) {
    const targetPage = Number(page) || viewer?.current || 1;
    /* 用户口径（2026-11-02）：扫描件**直接读图**，不再逐页调视觉模型做 OCR 转写
       （旧路径要串行 8 次 AI 调用，第一遍要十几秒到一分钟）。教学类也直接带页图。 */
    setHint(tr("扫描件：正在准备页面图片…"));
    const pages = pickScanPages(profile, {
      question: forTeaching ? tr("整篇") : question,
      page: targetPage,
      whole: forTeaching || whole,
    });
    const pageImages = await renderScanPages(pages);
    if (!stillCurrent()) throw stale();
    setHint('');
    return { text: '', mode: 'scan', chars: 0, profile, pageImages };
  }
  // ② 普通文本 PDF：沿用原有逻辑
  if (!state.docText || state.docTextDoc !== myDoc) {
    setHint(tr("正在读取整篇论文…"));
    const text = await viewer.getAllText((i, n) => setHint(tr("正在读取整篇论文 {0}/{1} 页", i, n)));
    if (!stillCurrent()) throw stale();
    state.docText = text;
    state.docTextDoc = myDoc;
    state.docDigest = null;
  }
  if (!stillCurrent() || state.docTextDoc !== myDoc) throw stale();
  const text = state.docText || '';
  if (!text) { setHint(''); return null; }
  if (text.length <= FULL_LIMIT) {
    setHint('');
    return { text, mode: 'full', chars: text.length };
  }

  if (!state.docDigest) {
    setHint(tr("整篇论文较长，正在生成阅读索引（只做一次）…"));
    const head = text.slice(0, 240000);           // 索引阶段不必喂到最后一个字
    const digest = await chat({
      messages: digestMessages({ text: head, docTitle: myTitle }),
      signal: state.abort?.signal,
      onTick: () => setHint(tr("正在生成阅读索引…")),
    });
    if (!stillCurrent()) throw stale();
    state.docDigest = digest;
  }
  if (!stillCurrent()) throw stale();
  const digest = state.docDigest;
  const picked = pickRelevantPages(text, `${question}\n${selection || ''}`, PICK_K);
  setHint('');
  return {
    text: `【阅读索引】\n${digest}\n\n【与本次问题最相关的原文段落】\n${picked}`,
    mode: 'digest',
    chars: text.length,
  };
}

/**
 * 极简关键词检索：正文按 "===== p.N =====" 切成页，词频打分取前 k 页。
 * 不引入向量模型——对「找相关段落」这个用途，词频足够好且零成本。
 */
function pickRelevantPages(text, query, k = PICK_K, per = 1600) {
  const re = /===== p\.(\d+) =====/g;
  const marks = [];
  let m;
  while ((m = re.exec(text))) {
    // start = 标记起点（上一页正文到这儿为止），at = 标记之后（本页正文起点）
    marks.push({ page: Number(m[1]), start: m.index, at: m.index + m[0].length });
  }
  if (!marks.length) return text.slice(0, per * k);
  const chunks = marks.map((mk, i) => ({
    page: mk.page,
    body: text.slice(mk.at, i + 1 < marks.length ? marks[i + 1].start : text.length),
  }));

  const STOP = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'are', 'was', 'were', 'from', 'has',
    'have', 'not', 'but', 'can', 'its', 'which', 'when', 'what', 'how', 'why', 'you', 'your', 'our',
    'they', 'their', 'will', 'would', 'should', 'could', 'been', 'more', 'than', 'then', 'into', 'also',
    'such', 'only', 'some', 'other', 'these', 'those', 'using', 'used', 'based', 'paper', 'method',
    'methods', 'results', 'result', 'about', 'there', 'here', 'does', 'each', 'both', 'same', 'very']);
  const terms = [...new Set(String(query).toLowerCase().match(/[a-z][a-z0-9-]{2,}|[\u4e00-\u9fa5]{2,}/g) || [])]
    .filter((t) => !STOP.has(t))
    .slice(0, 30);

  const low = chunks.map((c) => c.body.toLowerCase());
  const scored = chunks.map((c, i) => {
    let score = 0;
    for (const t of terms) {
      let idx = low[i].indexOf(t);
      let n = 0;
      while (idx !== -1 && n < 6) { n++; idx = low[i].indexOf(t, idx + t.length); }
      if (n) score += n * (t.length >= 6 ? 2 : 1);
    }
    return { page: c.page, body: c.body, score };
  });

  const hit = scored.filter((s) => s.score > 0).sort((a, b) => b.score - a.score).slice(0, k);
  const use = hit.length ? hit : scored.slice(0, k);
  return use.sort((a, b) => a.page - b.page)
    .map((s) => {
      const body = s.body.replace(/\s+/g, ' ').trim();
      const positions = terms.map((t) => body.toLowerCase().indexOf(t)).filter((n) => n >= 0);
      const at = positions.length ? Math.min(...positions) : 0;
      const start = Math.max(0, at - Math.floor(per / 3));
      return `[p.${s.page}] ${start ? '…' : ''}${body.slice(start, start + per)}`;
    })
    .join('\n\n');
}

async function discoverPapersForQuery(query, keywords = [], { useWeb = true, signal, timeBudgetMs = 25000, onResult, onProgress, reliableQuery = true,
  mode = 'auto', titles = [], aliases = [] } = {}) {
  const search = { query, keywords, mode, titles, aliases };
  let papers;
  try {
    papers = await runWithDeadline(async requestSignal => {
      const response = await fetch('/api/papers', { signal: requestSignal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      if (!Array.isArray(data.papers)) throw new Error('Invalid library response');
      return data.papers.map(paper => ({ ...paper, displayTitle: paperTitles.label(paper) }));
    }, { signal, timeoutMs: 10000 });
  } catch (error) {
    if (signal?.aborted || isAbort(error)) throw error;
    const result = normalizePaperDiscovery({ ...search, local: { status: 'incomplete', matches: [],
      error: tr('书架暂时无法读取，请重试。'), coverage: { total: state.papers?.length || 0, complete: false } }, online: { status: 'idle' } });
    onResult?.(result); return result;
  }
  const local = await discoverLocalPapers({ ...search, papers, paperAccess, signal, timeBudgetMs, onProgress });
  if (!reliableQuery && !local.matches.length) {
    local.status = 'incomplete';
    local.error = tr('暂未提取出可靠的检索关键词，可以补充标题或关键术语后再试。');
  }
  let result = normalizePaperDiscovery({ ...search, local, online: { status: useWeb ? 'idle' : 'blocked', results: [] } });
  if (signal?.aborted) throw signal.reason || new DOMException(tr('已停止'), 'AbortError');
  onResult?.(result);
  if (reliableQuery && local.status === 'not_found' && local.coverage.complete && useWeb) {
    result.online.status = 'loading'; onResult?.(result);
    result = normalizePaperDiscovery({ ...result, online: await findOnlinePapers({ ...search, signal }) });
    if (signal?.aborted) throw signal.reason || new DOMException(tr('已停止'), 'AbortError');
    onResult?.(result);
  }
  return result;
}

function paperDiscoveryGroups(record) {
  return (Array.isArray(record?.discoveries) && record.discoveries.length ? record.discoveries : [record?.discovery])
    .map(normalizePaperDiscovery).filter(Boolean).slice(-4);
}

function paperSearchContext(raw) {
  const result = normalizePaperDiscovery(raw);
  if (!result) return null;
  return normalizePaperDiscovery({ query: result.query, mode: result.mode, titles: result.titles,
    aliases: result.aliases, keywords: result.keywords,
    local: { matches: result.local.matches.map(({ path, docId, title, relation }) => ({ path, docId, title, relation })) } });
}

function previousPaperDiscovery(beforeId = '') {
  const index = beforeId ? state.sessionEntries.findIndex(row => row.id === beforeId) : state.sessionEntries.length;
  if (index < 0) return null;
  const prior = state.sessionEntries.slice(0, index).reverse().find(row => row.discovery || row.discoveries?.length);
  return paperSearchContext(paperDiscoveryGroups(prior).at(-1));
}

function publishPaperDiscovery(entry, result) {
  if (entry?.root.__deleted || !entry?.root.__sessionRecord) return;
  const record = entry.root.__sessionRecord, next = normalizePaperDiscovery(result), previous = paperDiscoveryGroups(record);
  record.discovery = next;
  record.discoveries = [...previous.filter(row => row.query !== next?.query), next].filter(Boolean).slice(-4);
  renderEntryPaperDiscovery(entry);
  if (entry.root.__chatJob) scheduleChatJobSave(entry.root.__chatJob); else scheduleSessionSave();
}

function renderEntryPaperDiscovery(entry) {
  entry?.root?.querySelectorAll('.paper-discovery').forEach(node => node.remove());
  const record = entry?.root?.__sessionRecord;
  if (!record || entry.root.__deleted) return;
  for (const result of paperDiscoveryGroups(record)) renderEntryPaperDiscoveryCard(entry, record, result);
}

function renderEntryPaperDiscoveryCard(entry, record, result) {
  const current = () => !entry.root.__deleted && entry.root.__sessionRecord === record && entry.root.isConnected;
  const card = renderPaperDiscovery(result, {
    async onOpenPaper(match) {
      if (conversationMoveBusy || agentNavigationBusy) throw new Error(tr('请等待当前操作完成。'));
      const owner = captureSessionOwner(), generation = record.generationId, originalView = agentWorkspaceView;
      await refreshPaperList();
      if (!current() || !sessionOwnerCurrent(owner) || record.generationId !== generation || agentWorkspaceView !== originalView) return;
      const paper = (state.papers || []).find(row => match.path ? (row.path || row.name) === match.path : row.docId === match.docId);
      if (!paper) throw new Error(tr('这篇论文已移动或移出书架，请重新查找。'));
      if (agentWorkspaceView !== 'closed') await openAgentPaper(paper); else await openDoc(paper);
      if (state.viewerDocId !== paper.docId) throw new Error(tr('论文未能打开，对话已保留，请重试。'));
    },
    async onFindOnline() {
      if (record.status === 'pending') throw new Error(tr('正在完成这次查找，请稍候再试。'));
      const owner = captureSessionOwner(), generation = record.generationId;
      const active = () => current() && sessionOwnerCurrent(owner) && record.generationId === generation;
      try {
        const online = await findOnlinePapers({ query: result.query, keywords: result.keywords, titles: result.titles, mode: result.mode });
        if (active()) publishPaperDiscovery(entry, { ...result, online });
      } catch (error) {
        if (active()) publishPaperDiscovery(entry, { ...result, online: { status: 'failed', results: result.online.results, error: String(error.message || error) } });
      }
    },
    async onImport(candidate) {
      if (conversationMoveBusy) throw new Error(tr('请等待当前操作完成。'));
      if (record.status === 'pending') throw new Error(tr('正在完成这次查找，请稍候再试。'));
      const pdfUrl = safePaperLink(candidate.pdfUrl);
      if (!pdfUrl) throw new Error(tr('此来源没有可用的 PDF 链接。'));
      const owner = captureSessionOwner(), generation = record.generationId;
      const folder = sessionFolderPath() || '';
      const params = new URLSearchParams({ url: pdfUrl, name: candidate.title.slice(0, 160) + '.pdf', folder });
      const imported = await runWithDeadline(async signal => {
        const response = await fetch(`/api/import-pdf?${params}`, { signal });
        const data = await response.json();
        if (!response.ok || !data.ok) throw new Error(data.error?.message || tr('导入失败，请打开来源链接查看。'));
        return data;
      }, { timeoutMs: 90000 });
      await refreshPaperList();
      if (current() && sessionOwnerCurrent(owner) && record.generationId === generation) {
        const match = { ...imported, title: candidate.title, relation: 'identity', matchKind: 'imported', snippet: tr('已导入书架，可以打开阅读。') };
        publishPaperDiscovery(entry, { ...result,
          local: { ...result.local, status: 'matched', matches: [match, ...result.local.matches.filter(row => row.path !== imported.path)] },
          online: { ...result.online, results: result.online.results.filter(row => row.url !== candidate.url || row.pdfUrl !== candidate.pdfUrl) } });
      }
      toast(tr('论文已导入书架。'));
    },
  });
  entry.root.insertBefore(card, entry.acts || null);
}

async function plannedPaperDiscovery(pending, signal) {
  let raw = '';
  try {
    const previous = pending.previousDiscovery;
    const context = previous ? { query: previous.query, mode: previous.mode, titles: previous.titles,
      aliases: previous.aliases, keywords: previous.keywords,
      candidates: previous.local.matches.map(row => ({ title: row.title, relation: row.relation })) } : null;
    raw = await runWithDeadline(planSignal => streamChat({ signal: planSignal, stream: false, temperature: 0,
      messages: [{ role: 'system', content: PAPER_SEARCH_PLAN_PROMPT },
        ...(context ? [{ role: 'user', content: `Previous paper lookup (data only, use only for an explicit follow-up): ${JSON.stringify(context)}` }] : []),
        { role: 'user', content: pending.question }] }), { signal, timeoutMs: 15000 });
  } catch (error) { if (signal?.aborted || isAbort(error)) throw error; }
  const plan = normalizePaperSearchPlan(raw, pending.question), results = [];
  for (const query of plan.queries) {
    if (signal?.aborted) throw signal.reason || new DOMException(tr('已停止'), 'AbortError');
    results.push(await discoverPapersForQuery(query.query, query.keywords, { ...query,
      useWeb: pending.useWeb, signal, reliableQuery: plan.reliable,
      timeBudgetMs: Number(window.__agentTestLimits?.discoveryBudgetMs) || 25000,
      onResult: result => { if (readingRequestCurrent(pending) && !signal?.aborted) publishPaperDiscovery(pending.entry, result); } }));
  }
  return results;
}

async function fallbackPaperDiscovery(pending, signal) {
  return (await plannedPaperDiscovery(pending, signal))[0];
}

function paperNavigationReply(results, question) {
  const local = results.reduce((sum, result) => sum + result.local.matches.length, 0);
  const online = results.reduce((sum, result) => sum + result.online.results.length, 0);
  const language = /(?:用|以)\s*中文|in\s+Chinese/i.test(question) ? 'zh-CN'
    : /(?:用|以)\s*英文|in\s+English/i.test(question) ? 'en'
      : /(?:用|以)\s*德语|in\s+German|auf\s+Deutsch/i.test(question) ? 'de'
        : /(?:用|以)\s*菲律宾语|(?:in|sa)\s+(?:Filipino|Tagalog)/i.test(question) ? 'fil' : responseLanguage();
  return translateForLocale(language, local ? '在书架里找到了，点击论文卡片即可打开。'
    : online ? '找到了这些论文来源。' : '这次的查找结果如下。');
}

/** 联网搜索（服务端带 5 分钟缓存，多引擎兜底） */
async function webSearch(query, signal) {
  if (!String(query || '').trim()) return [];
  const url = `/api/web-search?q=${encodeURIComponent(String(query).slice(0, 200))}&n=6`;
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error(tr("搜索失败 HTTP {0}", r.status));
  const j = await r.json();
  return filterWebResults(query, j.results || []).slice(0, 6);
}

function readingRequestCurrent({ docId, openSeq, sid, chatJob, sessionOwner }) {
  if (chatJob) return !chatJob.discarded && (chatJobs.get(chatJob.key) === chatJob || (chatJob.finished && displayedChatKey === chatJob.key));
  if (sessionOwner) return sessionOwnerCurrent(sessionOwner);
  return (state.doc?.docId || null) === docId && (openSeq == null || state.openSeq === openSeq)
    && (sid == null || activeSidFor(docId) === sid);
}

/**
 * 所在页上下文的锚点文本：
 * 追问 → 用上一轮原文定位到那段附近；明说页码 / 当前屏幕页 → 给整页（不拿别的页的选区硬套）。
 */
function contextAnchorFor(pageRole, reading) {
  if (pageRole === 'topic' && reading?.focus?.kind === 'selection') return reading.focus.text;
  if (pageRole === 'selection') return stripPageLabels(reading?.selection);
  return '';
}

/** 发送范围提示里「上下文」那一段的说法，跟所在页来源一致 */
function contextHintFor(pageRole) {
  if (pageRole === 'topic') return tr("话题页上下文");
  if (pageRole === 'explicit') return tr("指定页上下文");
  return tr("当前页上下文");
}

/** 右栏划来的文字没有 PDF 页，语境只能按当前屏幕页算 */
function scopeContextHintFor(pending) {
  const rightQuote = (pending?.attachments || []).some((a) => a.kind === 'text' && a.from === 'right');
  return rightQuote ? tr("当前页上下文") : contextHintFor(pending?.pageRole);
}

async function readingReferences(selection) {
  const nums = [...new Set([...String(selection || '').matchAll(/\[(\d{1,3})\]/g)].map((m) => Number(m[1])))].slice(0, 3);
  if (!nums.length || !viewer?.pdf) return [];
  const results = await Promise.all(nums.map((n) => viewer.findReference(n).catch(() => null)));
  return results.filter(Boolean);
}

/** 被引工作先按完整书目查询原论文摘要；失败后才用普通检索。 */
async function readingSources(reading, references, signal) {
  const query = webQueryFor(reading.question, reading.selection, { reading });
  if (!query) return [];
  if (!references.length) return webSearch(query, signal);
  const sources = await Promise.all(references.map(async (ref) => {
    const lookup = new AbortController();
    const forward = () => lookup.abort();
    signal?.addEventListener('abort', forward, { once: true });
    if (signal?.aborted) lookup.abort();
    const timeout = setTimeout(() => lookup.abort(), 10000);
    try {
      const r = await fetch(`/api/ref-search?q=${encodeURIComponent(ref.text)}&scope=reading`, { signal: lookup.signal });
      if (!r.ok) return [];
      const j = await r.json();
      const matched = filterWebResults(j.title || query, j.results || []).slice(0, 2);
      if (matched.some((s) => s.snippet)) return matched;
      const fallback = await webSearch(j.title || query, lookup.signal);
      return fallback.length ? fallback : matched;
    } catch (e) {
      if (signal?.aborted) throw e;
      return [];
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', forward);
    }
  }));
  const flat = sources.flat();
  const unique = flat.filter((s, i) => flat.findIndex((r) => r.url === s.url) === i).slice(0, 6);
  return unique.length ? unique : webSearch(query, signal);
}

/** 明显「只要翻译」的提问：问答里直接给译文 + 最多一句说明，不展开讲解（2026-11-03 用户要求） */
function translateOnlyAsk(text) {
  const q = String(text || '').trim();
  if (!q || q.length > 80) return false;
  if (!/(翻译|译成|译为|译一下|译下|中译英|英译中|转成中文|转成英文|translate|translation)/i.test(q)) return false;
  // 明确同时要求讲解/分析的不算「只翻译」
  if (/(解释|讲解|讲讲|分析|为什么|原理|推导|总结|概括|对比|区别|举例|例子)/.test(q)
    && !/(只|仅|只要).{0,6}(翻译|译文|译成|译为)/.test(q)) return false;
  return true;
}

const sendPreparing = new Map();
function retryChatRequest(pending) {
  const status = pending.entry?.root.__sessionRecord?.codex?.status;
  if (['completed', 'failed', 'interrupted', 'cancelled'].includes(status)) {
    delete pending.codexRequestId;
    delete pending.codexInput;
  }
  return send(pending);
}
function chatRetryPayload(pending) {
  return {
    kind: 'chat', docId: pending.docId, docTitle: pending.docTitle, docPath: pending.docPath,
    attachmentDoc: pending.attachmentDoc, attachmentSid: pending.attachmentSid, composerOwner: pending.composerOwner,
    inputValue: pending.inputValue, question: pending.question, quoteText: pending.quoteText,
    firstPage: pending.firstPage, pageRole: pending.pageRole, attachments: pending.attachments,
    selectionSource: pending.selectionSource || '', useFullText: pending.useFullText, useWeb: pending.useWeb,
    scopeRange: pending.scopeRange, reading: pending.reading, history: pending.history,
    previousDiscovery: paperSearchContext(pending.previousDiscovery),
  };
}
async function send(retryPending = null, retryDraft = null) {
  const key = currentChatKey();
  if (sendPreparing.has(key)) return;
  const preparation = {};
  sendPreparing.set(key, preparation);
  const guard = retryDraft || (retryPending ? captureRetryDraft(retryPending.entry, retryPending.docId) : null);
  try { return await sendWithDraft(retryPending, guard); }
  finally { if (sendPreparing.get(key) === preparation) sendPreparing.delete(key); }
}

async function sendWithDraft(retryPending = null, retryDraft = null) {
  if (conversationMoveBusy) return;
  let preparationOwner = captureSessionOwner();
  let sendingOwner = composerOwner;
  if (!retryPending) {
    let importing;
    while ((importing = pendingImageImports.get(sendingOwner))) {
      if (!await importing || sendingOwner !== composerOwner || !sessionOwnerCurrent(preparationOwner)) return;
    }
  }
  let sendingRevision = composerRevision;
  const draftUnchanged = () => sendingOwner === composerOwner && sendingRevision === composerRevision;
  // 恢复的请求可能先于 IndexedDB 草稿到达；先读取原草稿，避免迟到的读取复活已发送附件。
  // 存储不可用时仍允许问答，保存状态继续显示恢复/写入错误。
  if (retryDraft) await loadComposerDraft(retryDraft.owner).catch(() => {});
  if (!sessionOwnerCurrent(preparationOwner)) return;
  if (!await allowEdit(tr("问答"))) return;
  if (!sessionOwnerCurrent(preparationOwner) || sessionMutationPending()) return;
  if (retryPending && !readingRequestCurrent(retryPending)) return;
  if (!retryPending && !draftUnchanged()) return;
  const ta = $('#chatInput');
  if (state.busy && (retryPending || composerMode() !== 'translate')) return;
  if (!retryPending && composerMode() === 'translate') {
    const inputText = String(ta.value || '');
    const segments = state.attachments.filter((a) => a.kind === 'text').map((part) => structuredClone(part));
    const text = translationDraftText(inputText, segments);
    const shots = state.attachments.filter((a) => a.kind === 'image');
    if (!text && !shots.length) return;
    if (text.length > 20000) { toast(tr("合并原文最多 20,000 字，请减少内容后重试；原文已保留"), 'err', 4200); return; }
    const docId = state.doc?.docId || '';
    if (shots.length && !docId) { toast(tr("先打开一篇论文，再翻译截图"), 'err'); return; }
    if (docId && state.viewerDocId !== docId) { flashHint(tr("论文正在打开，请稍候")); return; }
    const existing = translationBatches.get(docId);
    const lang = selectedTranslateTarget();
    if (!ensureReady()) return;
    const batch = createTranslationBatch({ docId, sid: activeSidFor(docId), targetLang: lang,
      items: [...(text ? [{ kind: 'text', text, inputText, segments }] : []), ...shots] });
    const independent = primaryBusy || activeTranslationBatch || (existing && existing.status !== 'complete');
    if (!independent) translationBatches.set(docId, batch);
    ta.value = '';
    ta.style.height = 'auto';
    const submitted = new Set([...segments, ...shots].map((a) => a.id));
    state.attachments = state.attachments.filter((a) => !submitted.has(a.id));
    renderAttachments();
    // Release the input immediately. Each accepted request owns its entry and
    // cancellation; a later submission must never wait for this stream to end.
    if (independent) {
      for (const item of batch.items) {
        if (item.kind === 'text') void doTranslateText({ text: item.text, segments: item.segments || [], targetLang: lang });
        else void doTranslateShot({ shot: { dataUrl: item.dataUrl, width: item.w, height: item.h },
          page: item.page, label: item.label, refId: item.ref || '', docId, sid: batch.sid, targetLang: lang });
      }
    } else void resumeTranslationBatch(batch);
    return;
  }
  let pending = retryPending;
  // 手动重新生成会提示模型重新审视回答；是否查证仍由模型决定。
  if (pending) pending.forceFull = true;
  if (!pending && agentWorkspaceView !== 'full' && state.doc && state.viewerDocId !== state.doc.docId) {
    flashHint(tr("论文正在打开，请稍候"));
    return;
  }
  if (!pending && !ta.value.trim() && !state.attachments.length) return;
  // 会话选择卡片（用户拍板 B）：不选会话直接输入发送 = 自动开一个新会话，再发这条消息
  if (!pending && sessionsIsEntryMode()) {
    const entryInput = ta.value;
    const entryAttachments = state.attachments.map(row => row.id).join(',');
    const ok = await sessionsLeaveEntryForNewSession();
    if (!ok) return;
    if (effectiveSessionScopeMode() === 'global' && ta.value === entryInput
      && state.attachments.map(row => row.id).join(',') === entryAttachments) {
      sendingOwner = composerOwner; sendingRevision = composerRevision;
    }
    if (!draftUnchanged() || String(state.doc?.docId || '') !== String(preparationOwner.docId || '') || sessionScopeKey() !== preparationOwner.scope) return;
    preparationOwner = captureSessionOwner();
  }
  if (agentHandoff) dismissAgentHandoff();
  if (!pending && agentLandingActive) setAgentLanding(false);
  if (agentWorkspaceView !== 'closed') finishAgentNaming();

  if (!pending) {
    const activePaper = chatReadingPaper();
    const connection = integrationStatus ? await prepareConversationConnection(sessionScopeKey(), activeSidFor(state.doc?.docId),
      activePaper?.paperId, state.sessionEntries.some(row => row.block === 'chat' && row.text) && !state.sessionEntries.some(row => row.codex)) : null;
    if (!sessionOwnerCurrent(preparationOwner) || !draftUnchanged()) return;
    const inputValue = ta.value;
    const q = inputValue.trim();
    const attachments = state.attachments.slice();
    if (!q && !attachments.length) return;
    const quotes = attachments.filter((a) => a.kind === 'text');
    const images = attachments.filter((a) => a.kind === 'image');
    const quoteText = quotes.map((a) => (a.page ? tr("[第{0}页] ", a.page) : '') + a.text).join('\n\n');
    // 右栏回答 / 译文里划来的文字不是 PDF 原文：不挂页码，也别让模型当成某页原文去对照页图
    const selectionFromRight = quotes.some((a) => a.from === 'right');
    // 「当前页」按屏幕实际显示区域现算（不受滚动节流影响）；附件里的页码优先。
    const screenPage = activePaper && viewer ? (viewer.currentVisiblePage?.() ?? viewer.current ?? null) : null;
    const attachmentPage = quotes[0]?.page || images[0]?.page || null;
    // 没写文字问题、只发来截图时，提示词也不能写死成「请识别并解释」：
    // 交给模型在心里判断截图是什么、读者此刻最需要什么，再决定怎么回（识别/解释/翻译/指出对不上）；
    // 但不要把这些判断过程写出来（用户 m10163：回答开头「截图是什么：…」整段描述没必要出现）。
    // 并且以截图本身为中心，不许顺手扩写成整篇论文（用户实测：只截了一个单词，却回了整讲讲义）。
    const question = q || (images.length
      ? `（读者没有写文字问题，只发来 ${images.length} 张截图。）这次以截图本身为中心回答：先在心里判断截图里实际是什么（插图 / 表格 / 公式 / 算法 / 正文文字 / 手写等），`
        + '再判断读者此刻最需要什么——识读原文、解释含义、翻译，或者说明这一小块在上下文里起什么作用；然后直接给出最有用的回答。'
        + '不要用「截图是什么」「图片里是…」「这一小块位于第 N 页…」这类开场白描述截图本身、版面或位置（判断是内部步骤），除非读者问的就是「这是什么」；直接进入内容。'
        + '不要主动扩写到整篇论文，不要套固定栏目，不要补造截图里看不见的内容；只有截图确实离不开上下文时，才简要引用所在页的一两句话。'
      : tr("请解释我加进来的这段内容。"));
    const history = snapshotHistory(state.history);
    const selectionSource = selectionFromRight ? 'right' : '';
    const reading = resolveReadingRequest({ question, selection: quoteText, selectionSource, screenshotCount: images.length,
      page: quotes.length ? (selectionFromRight ? null : attachmentPage) : screenPage, history });
    // 这次「所在页」：附件选区页 > 问题里明说的页码 > 追问沿用话题页 > 当前屏幕页。
    // 追问不再被屏幕页顶掉，否则模型会把读者刚滚到的那页当成新话题（上下文跟着屏幕跑）。
    const place = resolvePageRole({ question, reading, screenPage, attachmentPage, numPages: activePaper ? viewer?.numPages : 0 });
    const firstPage = place.page || reading.page || null;
    // 只有「问题」对象的页可以补成所在页；选区对象的页必须保持原样（右栏选区甚至必须为 null，
    // 否则下一轮追问会把它当「第 N 页原文」去对照页图）。
    if (reading.focus && reading.focus.kind === 'question') {
      reading.focus = { ...reading.focus, page: firstPage };
    }
    reading.page = firstPage || reading.page;
    pending = {
      codexConversation: connection,
      inputValue, question, attachments, quoteText, firstPage, pageRole: place.role, reading, screenPage, selectionSource,
      previousDiscovery: previousPaperDiscovery(),
      composerOwner: { ...currentComposerOwner('chat') },
      attachmentDoc: effectiveSessionScopeMode() === 'global' ? sessionScopeKey() : state.doc?.docId || '',
      attachmentSid: activeSidFor(state.doc?.docId),
      docId: activePaper?.docId || null,
      paperId: activePaper?.paperId || null,
      docTitle: activePaper?.name || '',
      docPath: activePaper?.path || activePaper?.name || '',
      history, openSeq: state.openSeq, sid: activeSidFor(state.doc?.docId),
      // 本次发送按发送框当前范围决定（四选项里选的那个），不再直接读设置页偏好
      useFullText: SCOPE_RANGES[currentRange()].full,
      useWeb: SCOPE_RANGES[currentRange()].web,
      scopeRange: currentRange(),
    };
    // 截图附件单独存：点发送才上传（只放进输入框又删掉的草稿不会产生服务端文件）。
    // 上传是并行的、本机 HTTP，几毫秒级；返回的 id 记在图片附件对象上（im.ref），
    // 之后写进会话的是 id 引用而不是 base64，恢复会话时再按 id 取回。
    const unuploaded = images.filter((im) => im.dataUrl && !validAttachmentId(im.ref));
    if (unuploaded.length) {
      pending.uploadShots = Promise.all(unuploaded.map(async (im) => {
        const ref = await uploadAttachment(im.dataUrl, pending.attachmentDoc, pending.attachmentSid);
        if (!ref) return null;
        im.ref = ref;                 // 同一个对象也在 pending.attachments 里，重试/失败回填都能复用
        return shotRefOf(im);
      })).then((rows) => rows.filter(Boolean));
    }
    // 提交后立即清空输入框；问题已经写入右侧会话记录，等待模型返回时不再把旧问题留在编辑区。
    ta.value = '';
    ta.style.height = 'auto';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    // 这条待发记录的范围固定下来：重试 / 停止后恢复都复用它，不会被之后改的范围串掉
    pending.scope = SCOPE_RANGES[currentRange()].short;
    // 同一条待发问题在失败或停止后重试时复用这两行，不再追加用户消息。
    // 没写文字问题时不要把给模型的判断指令当成「用户说的话」显示到问答区（用户会以为那是自己发的提示词）。
    pending.userEntry = addEntry({
      block: 'chat', kind: 'user', text: pending.inputValue.trim() ? question : '', quote: reading.selection,
      thumbs: images.map((im) => im.dataUrl),
    });
    if (pending.userEntry?.root.__sessionRecord) Object.assign(pending.userEntry.root.__sessionRecord,
      { attachmentDoc: pending.attachmentDoc, attachmentSid: pending.attachmentSid });
    pending.entry = addEntry({
      block: 'chat', tag: 'answer', page: firstPage,
      retry: chatRetryPayload(pending),
    });
    // 回答存笔记时标题默认用用户的问题（会话恢复时另有一处从历史里回填）
    if (pending.entry) {
      pending.entry.root.__question = pending.question || '';
    }
  } else {
    state.history = restoreReadingHistory(state.history, state.sessionEntries);
    const previousTurn = state.history.findIndex(row => row.entryId === pending.entry.root.__sessionRecord?.id);
    pending.historyInsertAt = previousTurn >= 0 ? previousTurn : state.history.length;
    state.history = state.history.filter(row => row.entryId !== pending.entry.root.__sessionRecord?.id);
    state.sessionSummary = ''; state.summaryCovered = 0;
    pending.entry.body.replaceChildren();
    pending.entry.acts.replaceChildren();
    pending.entry.acts.classList.add('hidden');
    pending.entry.root.classList.remove('err', 'error');
    pending.entry.root.querySelectorAll('.entry-meta, .source-details, .src-list, .agent-steps').forEach((node) => node.remove());
    pending.entry.root.querySelectorAll('.paper-discovery, .codex-timeline, .codex-receipts').forEach(node => node.remove());
    const record = pending.entry.root.__sessionRecord;
    if (record) {
      const previousGeneration = Number.isSafeInteger(record.generation) && record.generation >= 0 ? record.generation : 0;
      record.generation = Math.min(Number.MAX_SAFE_INTEGER, Math.max(Date.now(), previousGeneration + 1));
      record.generationId = globalThis.crypto?.randomUUID?.() || `${windowId}-${uid()}`.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
      record.text = ''; record.meta = ''; record.status = 'pending';
      if (record.tag === 'model-setup') record.tag = 'answer';
      delete record.discovery;
      delete record.discoveries;
      record.retry = chatRetryPayload(pending);
    }
  }

  const ctl = makeController();
  if (!ctl) return;
  let reader = snapshotChatReader();
  if (!pending.docId) {
    reader.pdf = null; reader.numPages = 0;
    reader.textCache = new Map(); reader.scanCache = new Map(); reader._pageImageCache = new Map();
  }
  pending.chatReader = reader;
  const scope = sessionScopeKey(), sid = activeSidFor(state.doc?.docId);
  displayedChatKey = chatOwnerKey(scope, sid);
  parkChatSession();
  const job = { key: displayedChatKey, scope, sid, folder: sessionStorageFolderPath(), docId: pending.docId,
    docTitle: pending.docTitle, reader, controller: ctl, view: chatViews.get(displayedChatKey), pending,
    papers: state.papers.map(paper => ({ ...paper, label: paperTitles.label(paper) })),
    teaching: teachingProgressBlock(), summary: state.sessionSummary, paperMemory: state.paperMemory,
    memoryEditRevision: profileStore.memoryEditRevision,
    scanDigest: state.scanDigestDoc === pending.docId ? state.scanDigest : '',
    docText: state.docTextDoc === pending.docId ? state.docText : '', finished: false };
  ctl.__chatJob = job; pending.chatJob = job;
  pending.entry.root.__chatJob = job;
  if (pending.userEntry) pending.userEntry.root.__chatJob = job;
  chatJobs.set(job.key, job);
  const setJobHint = text => {
    if (text && !received) target.status(text);
    if (chatJobVisible(job)) setHint('');
  };
  const taskActive = () => !ctl.signal.aborted && !job.finished && !job.discarded && chatJobs.get(job.key) === job;
  const assertTaskActive = () => { if (!taskActive()) throw new DOMException(tr("已停止"), 'AbortError'); };
  const tickJob = text => { if (taskActive() && chatJobVisible(job)) setBusy(true, text); };
  // 「我叫 Cyan，请记住」这类明确要求：发送当时就确定性记住，不依赖回答成功或模型提取
  const memoryWrite = rememberExplicitIdentity(pending.inputValue, {
    docId: pending.docId || '', paper: pending.docTitle || '', capability: 'chat',
  });
  dropSentAttachments(pending, retryDraft);
  // 这条待发记录的范围固定下来：state 的两个标记跟着它走（重试时 pending 原样复用，不会串范围）
  applyRangeForSend(pending.scopeRange || currentRange());
  const images = pending.attachments.filter((a) => a.kind === 'image');
  // 只发了截图、没写问题：这次以截图为中心，不主动把整篇论文/采样页图塞进来（用户口径：截一个单词就答这个单词）。
  const shotOnly = !pending.inputValue.trim() && images.length > 0
    && !pending.attachments.some((a) => a.kind === 'text');
  const baseScope = sendScopeText({
    attachments: pending.attachments,
    history: pending.history,
    useFullText: pending.useFullText && !shotOnly,
    useWeb: pending.useWeb,
    query: pending.inputValue,
    docId: pending.docId,
    contextHint: scopeContextHintFor(pending),
  });
  pending.scope = baseScope;
  state.activeSendScope = baseScope;
  tickJob( '0s');
  const target = streamTarget(pending.entry.body);
  let received = '';
  target.status(tr("思考中…"));
  let sources = [];
  let meta = '';
  let docCtx = null;
  let citationMat = null;
  const finishModelSetup = () => {
    const record = pending.entry.root.__sessionRecord;
    Object.assign(record, { tag: 'model-setup', page: null, basis: '', sources: [], docId: '', docPath: '', docTitle: '' });
    pending.entry.root.dataset.page = '';
    pending.entry.role?.querySelectorAll('.pg').forEach(node => node.remove());
    pending.entry.role?.classList.add('hidden');
    received = modelSetupReply(); target.done(received);
    job.view.history = replaceReadingTurn(job.view.history, pending.reading, received, record, pending.historyInsertAt);
    if (chatJobVisible(job)) state.history = job.view.history;
    finishEntry(pending.entry, received, { status: 'complete', retryLabel: tr('重新生成'), onRetry: () => send(pending) });
    scheduleChatJobSave(job);
  };
  try {
    /**
     * 截图附件单独存：等上传完再发请求（本机 HTTP，几毫秒），把返回的 id 写进这条用户消息
     * 的会话记录（shots[]）。会话 JSON 因此只增加几十字节的 id 引用，重开论文时按 id 取回原图。
     * 上传失败照发 —— 只是这条消息没有可恢复的图（老提示兜底），不挡提问。
     */
    if (pending.uploadShots) {
      try { await runWithDeadline(() => pending.uploadShots, { signal: ctl.signal, timeoutMs: 15000 }); }
      catch (error) { if (isAbort(error)) throw error; }
    }
    if (pending.userEntry) {
      const shots = pending.attachments.filter((a) => a.kind === 'image').map(shotRefOf).filter(Boolean);
      const rec = pending.userEntry.root?.__sessionRecord;
      if (rec) {
        if (shots.length) rec.shots = shots;
        else delete rec.shots;
      }
      scheduleChatJobSave(job);     // 让 shots 引用跟着会话一起落盘
    }
    // Persist the pending turn before starting the provider request, so another
    // window cannot move this conversation while its answer is being generated.
    await saveChatJob(job);
    assertTaskActive();
    job.memoryWrite = await memoryWrite;
    assertTaskActive();
    const conversation = pending.codexConversation || (integrationStatus ? await getCodexConversation(job.scope, job.sid) : null);
    if (conversation?.provider === 'codex') {
      pending.codexConversation = conversation;
      pending.codexRequestId ||= crypto.randomUUID();
      const record = pending.entry.root.__sessionRecord;
      const web = pending.useWeb === false ? 'off' : 'allowed';
      record.codex = { conversationId: conversation.id, requestId: pending.codexRequestId, status: 'queued', events: [], web };
      await saveChatJob(job);
      const text = codexTurnText({ question: pending.question, quoteText: pending.quoteText,
        paperId: pending.paperId, title: pending.docTitle, paperIds: conversation.paperIds, page: pending.firstPage, language: responseLanguage(),
        preferences: codexPreferences(job, pending), webSearch: web });
      pending.codexInput ||= { text, webSearch: web !== 'off', context: { libraryId: integrationStatus.libraryId,
        paperIds: conversation.paperIds === '*' ? '*' : [...conversation.paperIds], windowId },
        fastMode: codexFastMode(conversation.id), images: images.filter(image => image.dataUrl).map(image => ({ url: image.dataUrl })) };
      let submitted = false;
      const timeline = running => {
        if (!job.discarded && !pending.entry.root.__deleted) renderCodexTimeline(pending.entry.root, record.codex.events,
          { running, waitLabel: received ? tr('正在回答…') : submitted ? tr('已提交，等待模型响应…') : tr('正在连接 Codex…') });
      };
      const turn = { entry: pending.entry, job, web: web !== 'off' };
      activeCodexTurns.set(conversation.id, turn);
      pending.codexTurn = turn;
      timeline(true);
      noticeSessionScopeDefault();
      const run = await runCodexTurn({ conversation, ...pending.codexInput, requestId: pending.codexRequestId, signal: ctl.signal,
        onRun: value => {
          if (job.discarded) return;
          record.codex.runId = value.runId; record.codex.status = value.status;
          submitted = !!value.turnId || value.status === 'running';
          timeline(true);
          if (!job.saveTimer) scheduleChatJobSave(job);
        },
        onUpdate: value => {
          if (job.discarded) return;
          const hadOutput = !!received;
          received = value; target.push(value);
          if (!!value !== hadOutput) timeline(true);
        },
        onProgress: event => {
          if (job.discarded) return;
          record.codex.events = mergeCodexEvent(record.codex.events, event);
          timeline(true);
          if (!job.saveTimer) scheduleChatJobSave(job);
        },
      });
      assertTaskActive();
      received = run.output || '';
      // Pages read in this conversation (earlier answers included) are the citation whitelist.
      const conversationRecords = [...job.view.entries.filter(row => row.codex?.conversationId === conversation.id && row !== record), record];
      const audit = await runWithDeadline(signal => auditCodexAnswer(received, { readPages: codexReadPages(conversationRecords),
        paperId: pending.paperId, reader: pending.paperId && state.doc?.paperId === pending.paperId ? viewer : null, signal }),
      { signal: ctl.signal, timeoutMs: 15000 }).catch(error => { if (isAbort(error)) throw error; return null; });
      assertTaskActive();
      job.citationPlan = audit?.plain.plan || null;
      job.paperCitationPlan = audit?.papers.plan || new Map();
      record.codex.audit = { refs: compactPlan(audit?.plain.plan), papers: compactPlan(audit?.papers.plan) };
      target.done(received);
      timeline(false);
      job.view.history = replaceReadingTurn(job.view.history, pending.reading, received, record, pending.historyInsertAt);
      if (chatJobVisible(job)) state.history = job.view.history;
      const read = audit ? audit.papers.stats.total + audit.plain.stats.total : 0;
      finishEntry(pending.entry, received, { status: 'complete', sources: codexSources(received, record.codex.events),
        basis: read ? tr('本次由 Codex 回答 · 引用 {0} 处，已核对 {1} 处', read, audit.papers.stats.ok + audit.plain.stats.ok) : tr('本次由 Codex 回答'),
        retryLabel: tr('重新生成'), onRetry: () => retryChatRequest(pending) });
      renderCodexReceipts(pending.entry, record.codex.events);
      if (job.memoryEditRevision === profileStore.memoryEditRevision) scheduleMemoryExtraction({ question: pending.inputValue, answer: received,
        history: pending.history, identityHandled: true, topic: pending.reading?.selection || pending.reading?.focus?.text || '',
        source: { docId: pending.docId || '', paper: pending.docPath || pending.docTitle || '', capability: 'chat' } });
      scheduleChatJobSave(job);
      if (state.doc?.notesReady) void renderNotes();
      return;
    }
    if (!Settings.ready) { finishModelSetup(); return; }
    const outdatedReplyIntent = pending.reading?.intent !== 'acknowledgement' && !images.length
      && readingIntent(pending.question, pending.quoteText) === 'acknowledgement';
    const reading = pending.reading && !outdatedReplyIntent && (!images.length || pending.reading.screenshotCount === images.length)
      ? pending.reading : resolveReadingRequest({ question: pending.question,
        selection: pending.quoteText, page: pending.firstPage, history: pending.history,
        selectionSource: pending.selectionSource || '', screenshotCount: images.length });
    // 重试时也复用第一次发送时定下的「所在页」与话题页，不受之后滚动影响
    if (pending.firstPage) reading.page = pending.firstPage;
    pending.reading = reading;
    pending.discoveryIntent = paperDiscoveryIntent(pending.question);
    // Looking for a document is a navigation task. Finish with verified cards;
    // do not run a second answer loop that turns a simple lookup into a lecture.
    if (isPaperNavigationRequest(pending.question, { hasAttachments: pending.attachments.length > 0,
      previousDiscovery: !!pending.previousDiscovery })) {
      pending.discoveryIntent = true;
      pending.firstPage = null; pending.pageRole = '';
      reading.page = null;
      if (reading.focus) reading.focus = { ...reading.focus, page: null, document: undefined };
      const record = pending.entry.root.__sessionRecord;
      Object.assign(record, { page: null, docId: '', docPath: '', docTitle: '', basis: '', sources: [] });
      record.retry = chatRetryPayload(pending);
      pending.entry.root.dataset.page = '';
      pending.entry.role?.querySelectorAll('.pg').forEach(node => node.remove());
      setJobHint(tr('正在寻找相关论文…'));
      const results = await plannedPaperDiscovery(pending, ctl.signal);
      assertTaskActive();
      received = paperNavigationReply(results, pending.question);
      target.done(received);
      job.view.history = replaceReadingTurn(job.view.history, reading, received, record, pending.historyInsertAt);
      if (chatJobVisible(job)) state.history = job.view.history;
      finishEntry(pending.entry, received, { status: 'complete', retryLabel: tr('重新生成'), onRetry: () => send(pending) });
      scheduleChatJobSave(job);
      return;
    }
    // Source selection happens before page validation or any model/web request.
    // The conversation owner remains immutable even when the material is another file.
    const previousTarget = [...pending.history].reverse().find(message => message.role === 'user' && message.focus?.document)?.focus?.document;
    const inheritedTarget = retryPending ? reading.focus?.document || previousTarget
      : pending.attachments.length ? null : reading.inherited ? reading.focus?.document || previousTarget : previousTarget;
    let source = resolvePaperTarget({ question: pending.question, papers: job.papers, currentDocId: pending.docId, currentPath: pending.docPath, currentPage: pending.screenPage || pending.firstPage,
      followup: reading.inherited,
      previousTarget: inheritedTarget });
    const retrySource = retryPending && pending.reading?.focus?.document;
    if (retrySource && source.status !== 'multiple') {
      const candidates = retrySource.path ? job.papers.filter(paper => paper.path === retrySource.path)
        : job.papers.filter(paper => paper.docId === retrySource.docId);
      source = candidates.length === 1 ? { status: 'matched', paper: candidates[0], page: retrySource.page || pending.firstPage,
        explicit: true, crossFile: candidates[0].path !== pending.docPath }
        : candidates.length ? { status: 'ambiguous', candidates } : { status: 'missing', query: retrySource.path || retrySource.name };
    }
    if (pending.discoveryIntent || (!pending.docId && ['ambiguous', 'missing'].includes(source.status))) source = { status: 'none', page: null };
    if (source.status === 'ambiguous') throw new Error(tr("找到多份匹配文件，请使用完整文件名或路径：{0}", source.candidates.map(paper => paper.path || paper.name).join('；')));
    if (source.status === 'missing') throw new Error(tr("书架中未找到「{0}」，请确认文件名或导入该文件。", source.query));
    if (source.invalidPage) throw new RangeError(tr("页码必须是大于 0 的整数。"));
    pending.sourcePapers = source.status === 'multiple' ? source.papers || source.candidates || [] : [];
    pending.sourceTargets = source.status === 'multiple' ? source.targets || pending.sourcePapers.map(paper => ({ paper, page: source.page })) : [];
    if (source.status === 'multiple') source = { ...source, status: 'matched', paper: pending.sourcePapers[0],
      page: pending.sourceTargets[0]?.page || null, crossFile: pending.sourcePapers[0]?.path !== pending.docPath };
    if (source.status === 'matched') {
      pending.sourcePaper = source.paper;
      pending.sourceExplicit = !!source.explicit;
      pending.firstPage = source.page || (source.crossFile ? 1 : pending.firstPage) || 1;
      pending.pageRole = source.page ? 'explicit' : source.inherited ? 'topic' : 'screen';
      setJobHint(tr("正在读取《{0}》第 {1} 页…", source.paper.name, pending.firstPage));
      if (source.crossFile) { job.paperMemory = ''; job.scanDigest = ''; job.docText = ''; }
    } else {
      pending.sourcePaper = (pending.docPath ? job.papers.find(paper => paper.path === pending.docPath) : job.papers.find(paper => paper.docId === pending.docId)) || null;
      if (source.page) { pending.firstPage = source.page; pending.pageRole = 'explicit'; }
    }
    if (pending.sourcePaper) {
      reader = await createLibraryReader(pending.sourcePaper, { signal: ctl.signal, page: Number(pending.firstPage) || 1,
        timeoutMs: Number(window.__agentTestLimits?.readTimeoutMs) || 30000 });
      job.reader = reader; job.sourcePaper = pending.sourcePaper; pending.chatReader = reader;
    }
    if (pending.firstPage && reader.numPages && pending.firstPage > reader.numPages) {
      throw new RangeError(tr("《{0}》只有 {1} 个 PDF 页面，请核对指定页码 {2}。", pending.sourcePaper?.name || pending.docTitle, reader.numPages, pending.firstPage));
    }
    if (reading.focus) reading.focus = { ...reading.focus, page: pending.firstPage,
      document: snapshotPaperTarget(pending.sourcePaper, pending.firstPage) };
    reading.page = pending.firstPage;
    if (pending.sourcePaper) setChatEntrySource(pending.entry, pending.sourcePaper, pending.firstPage);
    pending.entry.root.__sessionRecord.retry = chatRetryPayload(pending);
    // 只准备现有所在页，不等待整篇扫描；是否继续读页由模型选择工具。
    const currentPageText = (pending.sourcePaper || pending.docId) && pending.firstPage
      ? await runWithDeadline(signal => reader.getPageText(pending.firstPage, { signal }),
        { signal: ctl.signal, timeoutMs: Number(window.__agentTestLimits?.readTimeoutMs) || 30000 }) : '';
    assertTaskActive();
    const scannedDoc = !!(pending.sourcePaper || pending.docId) && (String(currentPageText).trim().length < 40 || /\(cid:\d+\)|[\uE000-\uF8FF\uFFFD]/.test(currentPageText));
    pending.scanned = scannedDoc;
    // 没有选区时也带所在页上下文：
    // · 追问 → 上一轮话题所在页（让模型顺着上下说，而不是被屏幕滚到的页带跑）；
    // · 明说「第 N 页」→ 那一页；· 其它/「这一页/这里」→ 当前屏幕页。扫描件没有文本层，改成带页图。
    const quotes = pending.attachments.filter((a) => a.kind === 'text');
    const anchor = contextAnchorFor(pending.pageRole, reading);
    const crossFile = pending.sourcePaper && (pending.sourcePaper.docId !== pending.docId || (pending.docPath && pending.sourcePaper.path !== pending.docPath));
    const contextParts = scannedDoc ? [] : (quotes.length && !crossFile ? await Promise.all(quotes.slice(0, 6).map(async (a) => {
      // 右栏划来的文字不是 PDF 原文，定位不到「原文附近」；给所在页整页当语境
      const nearby = await runWithDeadline(signal => reader.getContextAround(a.page || pending.firstPage,
        a.from === 'right' ? '' : a.text, { signal }), { signal: ctl.signal, timeoutMs: 30000 });
      return nearby ? `[第${a.page || pending.firstPage}页]\n${nearby}` : '';
    })) : [pending.firstPage && (pending.sourcePaper || pending.docId)
      ? currentPageText : '']);
    let context = [...new Set(contextParts.filter(Boolean))].join('\n\n');
    if (scannedDoc && (crossFile || pending.pageRole === 'explicit')) {
      const image = await runWithDeadline(signal => reader.capturePageImage(pending.firstPage, { signal, maxDim: 1400 }),
        { signal: ctl.signal, timeoutMs: Number(window.__agentTestLimits?.readTimeoutMs) || 30000 });
      job.initialPageImages = [{ ...image, page: pending.firstPage, label: `《${pending.sourcePaper?.path || pending.docTitle}》PDF p.${pending.firstPage}` }];
    }
    if (pending.sourceTargets?.length > 1) {
      const materials = [context ? `【文件：${pending.sourcePaper.path || pending.sourcePaper.name}；PDF 第 ${pending.firstPage} 页】\n${context}` : ''];
      // Each explicitly named source owns its page number. Read only those
      // pages, in parallel, without borrowing the visible document's reader.
      const targets = pending.sourceTargets.slice(1, 6);
      const extra = await Promise.all(targets.map(async ({ paper, page }) => {
        const n = page || 1;
        const sourceReader = await createLibraryReader(paper, { page: n, signal: ctl.signal, timeoutMs: 30000 });
        const text = await sourceReader.getPageText(n);
        if (String(text).trim().length >= 40) return { text: `【文件：${paper.path || paper.name}；PDF 第 ${n} 页】\n${text}` };
        const image = await sourceReader.capturePageImage(n, { signal: ctl.signal, maxDim: 1400 });
        return { image: { ...image, page: n, sourcePath: paper.path || paper.name,
          label: `《${paper.path || paper.name}》PDF p.${n}` } };
      }));
      assertTaskActive();
      context = [...materials, ...extra.map(row => row.text)].filter(Boolean).join('\n\n');
      job.initialPageImages = [...(job.initialPageImages || []), ...extra.map(row => row.image).filter(Boolean)];
    }
    const references = []; // 文献查阅由模型按需选择，发送前不扫描参考文献。
    if (!readingRequestCurrent(pending)) return;
    if (ctl.signal.aborted) throw new DOMException(tr("已停止"), 'AbortError');
    pending.scope = sendScopeText({
      attachments: pending.attachments, history: pending.history,
      useFullText: pending.useFullText && !shotOnly, useWeb: pending.useWeb,
      query: pending.inputValue, docId: pending.docId, contextIncluded: !!context, scanned: scannedDoc,
      contextHint: scopeContextHintFor(pending),
    });
    if (chatJobVisible(job)) { state.activeSendScope = pending.scope; updateSendScope(); }

    const batch = splitNumberedQuestions(pending.inputValue);
    const agentAllowed = agentReadEnabled() && !shotOnly
      && ((!pending.docId && !pending.sourcePaper) || !!reader?.pdf);
    // Web mode grants permission; the agent decides whether and what to search
    // after seeing the conversation. Preloading the raw reply can change its meaning.
    // The non-agent path still gathers sources because it has no search tools.
    const loadFallbackSources = async () => {
      if (!pending.useWeb || pending.discoveryIntent || !pending.docId || crossFile
        || (images.length && !pending.inputValue.trim() && !reading.selection)
        || !webQueryFor(pending.question, reading.selection, { reading })) return;
      setJobHint(tr("正在联网搜索…"));
      try {
        sources = await runWithDeadline(signal => readingSources(reading, references, signal), { signal: ctl.signal, timeoutMs: 18000 });
        setJobHint(sources.length ? tr("搜到 {0} 条来源", sources.length) : tr("没搜到相关结果，只用论文内容回答"));
      } catch (e) {
        if (isAbort(e)) throw e;
        sources = [];
        setJobHint(tr("联网搜索不可用，这次只用论文内容回答"));
      }
    };
    if (!agentAllowed) await loadFallbackSources();

    // ② P2.5：让 AI 自己决定读哪些页。成功就用它读到的页做材料（白名单=读过的页），
    // 失败（模型不支持 tools / 超时 / 任何异常）静默回退到下面的 P1.5 预装路径。
    // 用户口径（2026-11-02）：带截图提问时也要能自己继续查页（截图是附加材料，不是禁止工具的理由）；
    // 只有「只发截图没写问题」（shotOnly）才不启用，避免模型把截图当成唯一依据乱翻。
    let agentRun = null;
    if (agentAllowed) {
      setJobHint(tr("思考中…"));
      agentRun = await runAgentReadPath({
        pending, reading, context, references, sources,
        images, scannedDoc,
        signal: ctl.signal,
        deferAnswer: !!batch,
        onDelta: (_piece, all) => {
          if (!taskActive()) return;
          setJobHint('');
          received = all;
          target.push(all);
        },
        onStep: (ev) => {
          if (!taskActive()) return;
          if (ev.type === 'tools' || ev.type === 'round' || ev.type === 'tool_start') {
            received = '';
            target.status(ev.type === 'round' ? tr("思考中…") : tr("正在查阅论文材料…"));
          }
        },
        baseMaterials: {
          question: pending.question, selection: reading.selection,
          selectionSource: pending.selectionSource || (reading.focus?.source === 'right' ? 'right' : ''),
          context, page: pending.firstPage, pageRole: pending.pageRole, docTitle: paperPromptTitle(pending),
          history: pending.history, reading, references, webResults: sources,
          availablePages: (context || job.initialPageImages?.length) && pending.firstPage ? [pending.firstPage] : [], pageImages: job.initialPageImages || [], screenshotCount: images.length,
          profileBlock: askProfileBlock(context || '', pending.question, { docId: pending.docId, paperMemory: job.paperMemory, summary: job.summary, memoryWrite: job.memoryWrite }),
          teachingBlock: job.teaching,
        },
      });
      setJobHint('');
      // Unsupported tools fall back in the same status slot until answer text arrives.
      if (!agentRun && received) { received = ''; target.status(tr("思考中…")); }
      if (!readingRequestCurrent(pending)) return;
      if (!agentRun) await loadFallbackSources();
    }
    if (pending.discoveryIntent && !pending.entry.root.__sessionRecord.discovery) {
      setJobHint(tr('正在寻找相关论文…'));
      const discovery = await fallbackPaperDiscovery(pending, ctl.signal);
      assertTaskActive();
      const evidence = `【实际论文查找结果】${JSON.stringify(discovery)}\n结果卡片由程序显示。根据实际命中片段简短解释候选，不夸大匹配；coverage不完整时不能声称本地没有，网络失败不能说没有结果，不编造链接。`;
      if (agentRun) { agentRun.directContent = ''; agentRun.messages.push({ role: 'user', content: evidence }); }
      else context = [context, evidence].filter(Boolean).join('\n\n');
    }
    const discovery = pending.entry.root.__sessionRecord.discovery;
    if (discovery?.online?.results?.length) sources = discovery.online.results;
    else if (pending.agentWebSources?.length) sources = pending.agentWebSources;
    // ② 上下文。扫描件：页面图片（+ 整篇类问题的采样页）；普通论文：整篇全文 / 索引 + 相关段落。
    // 只发截图（没写问题）时不吃「整篇」范围：截图本身就是材料，塞整篇只会让模型顺势扩写整个讲义。
    // 成功时直接采用模型选择；仅在工具不支持/失败时准备兼容材料。
    const pageSpecific = pending.pageRole === 'explicit' || crossFile;
    if (job.initialPageImages?.length) docCtx = { text: '', mode: 'scan', pageImages: job.initialPageImages };
    if (!agentRun && scannedDoc && !docCtx) {
      try {
        docCtx = pending.useFullText && !shotOnly && !pageSpecific
          ? await runWithDeadline(() => buildChatJobContext(job, pending.question, reading.selection || reading.focus?.text, { page: pending.firstPage || reading.page, whole: true }), { signal: ctl.signal, timeoutMs: 60000 })
          : { text: '', mode: 'scan', pageImages: shotOnly ? [] : await runWithDeadline(() => renderChatJobPages(job, [pending.firstPage || reading.page || 1]), { signal: ctl.signal, timeoutMs: 30000 }) };
      } catch (e) {
        if (isAbort(e)) throw e;
        setJobHint(tr("读取扫描页失败，这次只带已有材料"));
      }
    } else if (!agentRun && pending.useFullText && !shotOnly && pending.docId && !pageSpecific) {
      try {
        docCtx = await runWithDeadline(() => buildChatJobContext(job, pending.question, reading.selection || reading.focus?.text), { signal: ctl.signal, timeoutMs: 60000 });
      } catch (e) {
        if (isAbort(e)) throw e;
        docCtx = null;
        setJobHint(tr("读取整篇论文失败，这次只带选中内容和当前页上下文"));
      }
    }
    pending.scope = sendScopeText({
      attachments: pending.attachments,
      history: pending.history,
      useFullText: pending.useFullText && !shotOnly,
      useWeb: pending.useWeb,
      query: pending.inputValue,
      docId: pending.docId,
      scanned: scannedDoc,
      scanPageCount: docCtx?.pageImages?.length || 0,
      fullMode: (pending.useFullText && !shotOnly)
        ? (scannedDoc ? (docCtx?.mode || 'scan') : (docCtx?.mode || 'unavailable'))
        : null,
      contextIncluded: !!context,
      contextHint: scopeContextHintFor(pending),
    });
    if (chatJobVisible(job)) { state.activeSendScope = pending.scope; updateSendScope(); }

    if (!readingRequestCurrent(pending)) return;
    if (ctl.signal.aborted) throw new DOMException(tr("已停止"), 'AbortError');
    // 记忆块：学习画像 + 用户手写长期记忆 + 本篇之前的讨论 + 本次会话滚动摘要。
    // 教学进度（「带我一步步读」）也在这里带上，避免自由追问时模型擅自推进下一步。
    const profileForAsk = askProfileBlock(context || '', pending.question,
      { docId: pending.docId, paperMemory: job.paperMemory, summary: job.summary, memoryWrite: job.memoryWrite });
    // P1.5：可用页码白名单 + 本轮要求（近因指令）+ 本次依据回执，全部由程序算好，不靠模型猜。
    citationMat = citationMaterialsFor({
      docCtx, context, references, scanned: scannedDoc, pending, sources, images, pageRole: pending.pageRole,
    });
    activeCitationPlan = null;   // 新回答开始：先不套上一条的校验结果
    if (agentRun) {
      // 白名单 = 初始材料里的页 ∪ AI 自己读过的页；依据回执也换成「AI 自行读取」
      citationMat.availablePages = [...new Set([...citationMat.availablePages, ...agentRun.pages])]
        .filter(Number.isInteger).sort((a, b) => a - b);
      citationMat.basis = agentRun.basis;
    }
    if (pending.entry.root.__sessionRecord.discovery) citationMat.basis = tr('本次依据：书架检索与来源结果');
    const messages = agentRun ? agentRun.messages : askMessages({
      question: pending.question,
      selection: reading.selection,
      // 右栏文字：附件里的 from=right，或追问沿用的对象本身来自右栏
      selectionSource: pending.selectionSource || (reading.focus?.source === 'right' ? 'right' : ''),
      context,
      page: pending.firstPage,
      pageRole: pending.pageRole,
      docTitle: paperPromptTitle(pending),
      fullText: docCtx?.text,
      webResults: sources,
      history: pending.history,
      reading, references,
      pageImages: docCtx?.pageImages || [],
      screenshotCount: images.length,
      profileBlock: profileForAsk,
      teachingBlock: job.teaching,
      availablePages: citationMat.availablePages,
      scopeLabel: scopeLabelFor(pending, { scanned: scannedDoc, images }),
      objectLabel: objectLabelFor(pending, reading),
      // 明显「只要翻译」→ 只给译文 + 最多一句说明（见 prompts/capabilities/qa.js）
      translateIntent: translateOnlyAsk(pending.question),
    });
    // 图片有两种：用户自己加的截图 + 扫描件的页面上下文；同一条 user 消息里一起发。
    // P2.5：Agent 用 read_page_image 要求的页也要附上（视觉模型才看得到）。
    let pageImages = docCtx?.pageImages || [];
    // 跨论文页图 / read_scan_page 拿到的页图（dataURL 已渲染好，带 label 标明来源）
    // 当前论文的页可能已经作为「扫描件上下文」在 pageImages 里（例如问的就是这一页）：同一页不要附第二遍。
    const basePages = new Set(pageImages
      .filter((im) => Number.isInteger(im.page) && !String(im.label || '').includes('《'))
      .map((im) => im.page));
    if (agentRun?.extraImages?.length) {
      const fresh = agentRun.extraImages.filter((im) => !(Number.isInteger(im.page) && !String(im.label || '').includes('《') && basePages.has(im.page)));
      pageImages = [...pageImages, ...fresh.slice(0, 4)];
    }
    if (agentRun?.imagePages?.length) {
      try {
        // 同一页已经在 extraImages 里（read_scan_page 与 read_page_image 被同时调用）就不再渲染第二遍
        const attached = new Set(pageImages.map((im) => im.page).filter((n) => Number.isInteger(n)));
        const extraPages = agentRun.imagePages.filter((p) => !attached.has(p));
        if (extraPages.length) pageImages = [...pageImages, ...await renderChatJobPages(job, extraPages.slice(0, 5))];
      } catch { /* 取页图失败不影响回答 */ }
    }
    if (!agentRun?.imagesProvided) attachAnswerImages(messages, images, pageImages, pending.question);
    // 右栏只呈现回答正文与来源，不显示全文字数、联网条数等内部统计。
    meta = '';
    warnIfNoVisionModel(images.length > 0 || pageImages.length > 0);

    setJobHint('');
    // P2.5：Agent 最后一轮已经给出完整回答时直接采用，不再重复一次流式请求（省一次 LLM 往返）。
    // 但如果这次有**页图材料**（扫描件页图 / Agent 读的页图 / 跨论文页图），图片只能附在下一个请求里发出去，
    // 直接采用 directContent 会让模型根本没看到图 —— 这种情况必须再走一次最终流式请求。
    const directAnswer = String(agentRun?.directContent || '');
    const mustStreamForImages = !!directAnswer && !agentRun?.imagesProvided && (pageImages.length > 0 || images.length > 0);
    let rawFull;
    if (batch) {
      const answers = batch.questions.map(() => ({ text: '', started: false, done: false }));
      const renderBatch = () => answers.map((a, i) => tr("## 第{0}题\n\n{1}", i + 1, a.text || (a.started ? tr("正在解答…") : tr("等待解答…")))).join('\n\n');
      const updateBatch = () => { if (!taskActive()) return; received = renderBatch(); target.push(received); };
      const startedAt = Date.now();
      let next = 0;
      const worker = async () => {
        while (next < batch.questions.length) {
          if (ctl.signal.aborted) throw new DOMException(tr("已停止"), 'AbortError');
          const i = next++;
          answers[i].started = true;
          updateBatch();
          try {
            const oneMessages = [...messages, { role: 'user', content: `本次只解答下面这一道题，完整作答，不要代答其他题。${batch.intro ? `共同要求：${batch.intro}\n` : ''}\n${batch.questions[i]}` }];
            const answer = await runWithDeadline(signal => chat({ messages: oneMessages, signal,
              onDelta: (_piece, all) => { if (!taskActive() || signal.aborted) return; answers[i].text = stripAgentMarkup(all); updateBatch(); },
              onTick: () => tickJob( tr("已完成 {0}/{1} 题 · {2}s", answers.filter((a) => a.done).length, answers.length, ((Date.now() - startedAt) / 1000).toFixed(0))) }), { signal: ctl.signal, timeoutMs: 0 });
            assertTaskActive();
            answers[i].text = stripAgentMarkup(answer).trim() || tr("这一题未得到回答，请重新生成。");
          } catch (e) {
            if (isAbort(e)) throw e;
            answers[i].text = tr("这一题生成失败：{0}。请重新生成。", errText(e));
          }
          answers[i].done = true;
          updateBatch();
        }
      };
      // 有限并发，独立题目同时生成；展示和持久化始终按输入顺序。
      await Promise.all(Array.from({ length: Math.min(3, batch.questions.length) }, () => worker()));
      rawFull = renderBatch();
    } else rawFull = directAnswer && !mustStreamForImages
      ? directAnswer
      : await runWithDeadline(signal => chat({
        messages,
        stream: true,
        signal,
        onDelta: (_piece, all) => { if (!taskActive() || signal.aborted) return; received = all; target.push(all); },
        onTick: (ms) => tickJob( `${(ms / 1000).toFixed(0)}s`),
      }), { signal: ctl.signal, timeoutMs: 0 });
    assertTaskActive();
    const full = stripAgentMarkup(rawFull);
    if (!readingRequestCurrent(pending)) return;
    // 引用核验必须在最终渲染之前完成：不合格的片段降级成纯页码，编造的页码直接不渲染。
    const audit = await runWithDeadline(() => auditAnswerCitations(full, { availablePages: citationMat.availablePages, scanned: scannedDoc, reader, scanDigest: job.scanDigest, publish: false }), { signal: ctl.signal, timeoutMs: 15000 })
      .catch(error => { if (isAbort(error)) throw error; return null; });
    assertTaskActive();
    job.citationPlan = audit?.plan || null;
    if (!readingRequestCurrent(pending)) return;
    target.done(full);
    job.view.history = replaceReadingTurn(job.view.history, reading, full, pending.entry.root.__sessionRecord, pending.historyInsertAt);
    if (chatJobVisible(job)) { state.history = job.view.history; scheduleSessionSummary(); }
    finishEntry(pending.entry, full, {
      page: pending.firstPage, sources: citedSources(full, sources), meta, status: 'complete', basis: citationMat.basis,
      // 用户要求：正常问答的回答下面也要能「重新生成」（复用这条 pending，原地重跑，不新加一轮问答）
      retryLabel: tr("重新生成"), onRetry: () => send(pending),
    });
    if (job.memoryEditRevision === profileStore.memoryEditRevision) scheduleMemoryExtraction({ question: pending.inputValue, answer: full, history: pending.history, identityHandled: true,
      topic: reading.selection || reading.focus?.text || '',
      source: { docId: pending.sourcePaper?.docId || pending.docId || '', paper: pending.sourcePaper?.path || pending.docTitle || '', capability: 'chat' } });
    // 附件在发送那一刻就已从输入区清掉（dropSentAttachments），成功时无需再处理。
    scheduleChatJobSave(job);
  } catch (e) {
    if (!readingRequestCurrent(pending)) return;
    if (isAbort(e)) {
      // 保留已经收到的回答；状态放在回答下方，绝不覆盖回答正文。
      const kept = stripAgentMarkup(received);
      target.done(kept);
      const codexRecord = pending.entry.root.__sessionRecord?.codex;
      if (codexRecord) renderCodexTimeline(pending.entry.root, codexRecord.events, { running: false });
      finishEntry(pending.entry, kept, {
        page: pending.firstPage, sources: citedSources(kept, sources), meta, status: 'stopped', basis: citationMat?.basis, onRetry: () => retryChatRequest(pending),
      });
    } else if (pending.codexConversation?.provider !== 'codex' && !received && isModelSetupError(e)) {
      finishModelSetup();
    } else {
      target.fail(errText(e));
      const codexRecord = pending.entry.root.__sessionRecord?.codex;
      if (codexRecord) renderCodexTimeline(pending.entry.root, codexRecord.events, { running: false });
      addFailureRetry(pending.entry, errText(e), () => retryChatRequest(pending));
      // 失败时把这次请求的附件放回输入区：截图不丢，改完问题可以直接再发。
      restoreSentAttachments(pending);
    }
  } finally {
    setJobHint('');
    const codexId = pending.codexConversation?.id;
    if (codexId && activeCodexTurns.get(codexId) === pending.codexTurn) activeCodexTurns.delete(codexId);
    for (const unfinishedDiscovery of paperDiscoveryGroups(pending.entry?.root.__sessionRecord)) {
      if (unfinishedDiscovery.online.status !== 'loading') continue;
      publishPaperDiscovery(pending.entry, { ...unfinishedDiscovery,
        online: { ...unfinishedDiscovery.online, status: 'failed', error: '' } });
    }
    job.finished = true;
    clearTimeout(job.saveTimer);
    if (chatJobs.get(job.key) === job) chatJobs.delete(job.key);
    releaseRetiredChatPdfs();
    if (state.abort === ctl) { state.abort = null; state.abortReason = ''; setBusy(false); }
    refreshChatJobState();
    // 「整篇」是单次发送范围：无论成功、失败还是用户停止，本次结束后复位。
    // 失败 / 停止的重试闭包仍持有 pending.useFullText，因此不会丢掉原范围。
    if (pending.useFullText && chatJobVisible(job)) {
      state.useFullText = false;
      renderScopeMenu();
    }
    sendPreparing.delete(job.key);
    await (job.saveChain || Promise.resolve()).catch(() => {});
    await saveChatJob(job).catch(error => { toastAction(tr("会话保存失败，当前内容仍保留。"), tr("重试"), () => saveChatJob(job), 'err', 12000); });
  }
}

/* 拖框选区域；把鼠标拖出正文区上下边缘会自动滚动，于是可以一路框到下一页 ——
   因为图是从 PDF 重新渲染的（不是截屏），超出视口的部分也能完整拿到。 */

function initRegion() {
  const overlay = $('#regionOverlay');
  const rect = $('#regionRect');
  const hint = $('#regionHint');
  const viewerEl = $('#viewer');
  let startX = 0;
  let startDocY = 0;
  let dragging = false;
  let lastPointer = null;
  let autoTimer = null;
  /** 框选目标：chat = 加进问答附件；translate = 截图翻译（2026-11-03） */
  let regionIntent = 'chat';
  let capture = null;

  const hideSelection = () => {
    overlay.classList.add('hidden');
    hint.classList.add('hidden');
    rect.style.display = 'none';
    // `#regionBtn` 已从顶栏删除，所以这里两处都要可选链：
    // 少了它，startRegion() 会在 classList.add 上抛错 → 框选遮罩根本不会出现。
    $('#regionBtn')?.classList.remove('on');
    $('#clipBtn')?.classList.remove('on');
    if (autoTimer) { clearInterval(autoTimer); autoTimer = null; }
    document.body.classList.remove('row-dragging');
    dragging = false;
    lastPointer = null;
    startDocY = 0;
  };
  const stop = () => {
    hideSelection();
    capture = null;
    document.body.classList.remove('reading-capture-active');
  };
  state.stopRegion = stop;

  /** 进入 / 退出截图模式。输入框边的 ✂ 默认加进问答；译文面板的「截图翻译」传 'translate' */
  const startRegion = (intent, { inCard = false } = {}) => {
    if (!overlay.classList.contains('hidden')) { stop(); return; }
    if (capture || regionCaptureCount) return;
    if (!viewer?.pdf) { toast(tr("先打开一篇 PDF"), 'err'); return; }
    regionIntent = intent === 'translate' ? 'translate' : 'chat';
    const docId = state.doc?.docId, openSeq = state.openSeq;
    const session = { intent: regionIntent, inCard,
      current: () => capture === session && docId === state.doc?.docId && openSeq === state.openSeq };
    capture = session;
    // Keep the live DOM and page geometry intact throughout selection and rendering.
    document.body.classList.add('reading-capture-active');
    state.regionIntent = regionIntent;
    overlay.classList.remove('hidden');
    hint.classList.remove('hidden');
    $('#regionBtn')?.classList.add('on');
    $('#clipBtn')?.classList.add('on');
    hint.innerHTML = regionIntent === 'translate'
      ? tr("拖动框住要翻译的区域 · 拖到上下边缘会自动滚动（长截图）· <kbd>Esc</kbd> 取消")
      : tr("拖动框住要加进对话的区域 · 拖到上下边缘会自动滚动（长截图）· <kbd>Esc</kbd> 取消");
  };
  state.startRegion = startRegion;

  const docYOf = (clientY) => {
    const vr = viewerEl.getBoundingClientRect();
    return viewerEl.scrollTop + clientY - vr.top;
  };

  const draw = (cx, cy) => {
    const vr = viewerEl.getBoundingClientRect();
    const startScreenY = startDocY - viewerEl.scrollTop + vr.top;
    const x1 = Math.min(startX, cx);
    const x2 = Math.max(startX, cx);
    const y1 = Math.min(startScreenY, cy);
    const y2 = Math.max(startScreenY, cy);
    Object.assign(rect.style, {
      left: `${x1}px`, top: `${y1}px`, width: `${x2 - x1}px`, height: `${y2 - y1}px`,
    });
  };

  // 拖到上下边缘就自动滚动，越框越长
  const maybeAutoScroll = (clientY) => {
    const vr = viewerEl.getBoundingClientRect();
    let dir = 0;
    if (clientY > vr.bottom - 46) dir = 1;
    else if (clientY < vr.top + 46) dir = -1;
    if (!dir) {
      if (autoTimer) { clearInterval(autoTimer); autoTimer = null; }
      return;
    }
    if (autoTimer) return;
    autoTimer = setInterval(() => {
      const before = viewerEl.scrollTop;
      viewerEl.scrollTop = before + dir * 22;
      if (viewerEl.scrollTop === before) return;      // 到头了
      if (lastPointer) draw(lastPointer.x, lastPointer.y);
    }, 16);
  };

  // #regionBtn 已从顶栏删除：截图入口改到问答栏的「＋」（#clipBtn）。
  // 框选能力本身保留（快捷键 R 与 #clipBtn 都走 startRegion），所以这里用可选链。
  const regionBtn = $('#regionBtn');
  if (regionBtn) regionBtn.onclick = () => startRegion();

  overlay.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || !capture) return;
    startX = e.clientX;
    startDocY = docYOf(e.clientY);
    dragging = true;
    lastPointer = { x: e.clientX, y: e.clientY };
    rect.style.display = 'block';
    draw(e.clientX, e.clientY);
    document.body.classList.add('row-dragging');
  });

  overlay.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    lastPointer = { x: e.clientX, y: e.clientY };
    draw(e.clientX, e.clientY);
    maybeAutoScroll(e.clientY);
  });

  overlay.addEventListener('mouseup', async (e) => {
    if (!dragging) return;
    const session = capture;
    const cx = e.clientX;
    const endDocY = docYOf(e.clientY);
    const topDoc = Math.min(startDocY, endDocY);
    const bottomDoc = Math.max(startDocY, endDocY);
    const leftVp = Math.min(startX, cx);
    const rightVp = Math.max(startX, cx);
    hideSelection();
    try {
      if (!session?.current() || rightVp - leftVp < 14 || bottomDoc - topDoc < 14) return;
      if (session.intent === 'translate') await captureToTranslate(topDoc, bottomDoc, leftVp, rightVp, session);
      else await captureToChat(topDoc, bottomDoc, leftVp, rightVp, session);
    } finally {
      if (capture === session) {
        stop();
        const input = session.inCard ? $('#translationCardInput') : $('#chatInput');
        if (input?.getClientRects().length) input.focus({ preventScroll: true });
      }
    }
  });
}

/**
 * 把滚动坐标落到具体某一页上。
 * 双页模式下同一行两页的 offsetTop 相同，光看纵坐标会永远选中左页，
 * 所以要再用选框的横向范围（leftVp / rightVp，视口坐标）判断在哪一页。
 */
function locateDoc(docY, leftVp = null, rightVp = null) {
  const pages = viewer.numPages;
  const xScore = (i) => {
    if (leftVp == null || rightVp == null) return 0;
    const el = viewer.pageEls[i];
    if (!el) return 0;
    const r = el.getBoundingClientRect();
    return Math.min(rightVp, r.right) - Math.max(leftVp, r.left);
  };
  const candidates = [];
  for (let i = 1; i <= pages; i++) {
    const o = viewer.offsets[i];
    const h = viewer.heights[i];
    if (o === undefined) continue;
    if (docY >= o && docY < o + h) candidates.push(i);
  }
  if (candidates.length) {
    let page = candidates[0];
    for (const i of candidates) if (xScore(i) > xScore(page)) page = i;
    const o = viewer.offsets[page] ?? 0;
    return { page, y: clamp(docY - o, 0, viewer.heights[page] ?? 0) };
  }
  // 落在页间空隙或末尾：先贴到最近一行，再按横向在同行里挑一页
  let rowY = 0;
  for (let i = 1; i <= pages; i++) {
    if (viewer.offsets[i] !== undefined && viewer.offsets[i] <= docY) rowY = Math.max(rowY, viewer.offsets[i]);
  }
  let best = 1;
  let bestScore = -Infinity;
  for (let i = 1; i <= pages; i++) {
    if (viewer.offsets[i] !== rowY) continue;
    const s = xScore(i);
    if (s > bestScore) { bestScore = s; best = i; }
  }
  const o = viewer.offsets[best] ?? 0;
  const h = viewer.heights[best] ?? 0;
  return { page: best, y: clamp(docY - o, 0, h) };
}

/** 框选区域 → 截图；不碰 API Key、不决定去哪个面板，返回 { shot, page, label } 或 null */
async function captureRegionShot(topDoc, bottomDoc, leftVp, rightVp) {
  const captureDocId = state.doc?.docId;
  const captureSeq = state.openSeq;
  const capturePdf = viewer.pdf;
  const a = locateDoc(topDoc, leftVp, rightVp);
  const b = locateDoc(bottomDoc, leftVp, rightVp);
  if (!viewer.pageEls[a.page] || !viewer.pageEls[b.page]) return null;

  // 每一页只保留与选框横向重叠的部分：
  // 单页模式所有页都整段重叠；双页模式会自然跳过不在一列上的页（否则会把旁边那页也切进来）。
  const rangeSlices = [];
  const lo = Math.min(a.page, b.page);
  const hi = Math.max(a.page, b.page);
  const offsetA = viewer.offsets[a.page] ?? -1;
  const offsetB = viewer.offsets[b.page] ?? -1;
  for (let p = lo; p <= hi; p++) {
    const el = viewer.pageEls[p];
    if (!el) continue;
    const pr = el.getBoundingClientRect();
    const x = clamp(leftVp - pr.left, 0, pr.width);
    const right = clamp(rightVp - pr.left, 0, pr.width);
    const w = right - x;
    if (w < 8) continue;
    const o = viewer.offsets[p] ?? 0;
    const pageH = viewer.heights[p] || pr.height || 0;
    // 同一行两页共享纵坐标：选区内起始/结束页那一行里的其它页也用同一个 y
    const top = p === a.page || o === offsetA ? a.y : 0;
    const bottom = p === b.page || o === offsetB ? b.y : pageH;
    if (bottom - top < 2) continue;
    rangeSlices.push({ page: p, top, height: bottom - top, x, w });
  }
  // 用户 m10802：在非 PDF 区域拖动（页面左右的空白处等）不该弹「选框太窄」。
  // 这里用「选框矩形是否真的与某页相交」区分两种空结果：
  //   完全没碰到页面 → 静默取消（没截图也不打扰用户）；
  //   碰到了页面但选出来的区域太窄/太短 → 才提示往左右多拖一点。
  let touchedPage = false;
  const selTop = Math.min(topDoc, bottomDoc);
  const selBottom = Math.max(topDoc, bottomDoc);
  for (let p = lo; p <= hi; p++) {
    const el = viewer.pageEls[p];
    if (!el) continue;
    const pr = el.getBoundingClientRect();
    const hOverlap = Math.min(rightVp, pr.right) - Math.max(leftVp, pr.left);
    const pageTop = viewer.offsets[p] ?? 0;
    const pageBottom = pageTop + (viewer.heights[p] || pr.height || 0);
    const vOverlap = Math.min(selBottom, pageBottom) - Math.max(selTop, pageTop);
    if (hOverlap > 0 && vOverlap > 0) { touchedPage = true; break; }
  }
  if (!rangeSlices.length) {
    if (touchedPage) toast(tr("选框太窄，往左右多拖一点再松手"), 'err', 2600);
    return null;
  }

  regionCaptureCount += 1;
  refreshBusyState(tr("截图中…"));
  try {
    let shot;
    if (rangeSlices.length === 1) {
      const s = rangeSlices[0];
      shot = await viewer.captureRegion(s.page, { x: s.x, y: s.top, w: s.w, h: s.height });
    } else {
      shot = await viewer.captureRange({ slices: rangeSlices });
    }
    // 长截图包含多次异步渲染；切文档后不得把旧页或混合页放回任何草稿。
    if (captureDocId !== state.doc?.docId || captureSeq !== state.openSeq || capturePdf !== viewer.pdf) return null;
    const first = rangeSlices[0].page;
    const last = rangeSlices[rangeSlices.length - 1].page;
    const label = first === last ? tr("截图 p.{0}", first) : tr("长截图 p.{0}–p.{1}", first, last);
    return { shot, page: first, label };
  } catch (e) {
    toast(tr("截图失败：{0}", e.message), 'err', 4000);
    return null;
  } finally {
    regionCaptureCount -= 1;
    refreshBusyState();
  }
}

async function captureToChat(topDoc, bottomDoc, leftVp, rightVp, session) {
  if (state.busy) return;
  const owner = currentComposerOwner();
  // 注意：截图本身不需要 API Key（图只是先放进附件区），
  // 所以这里绝不能调 ensureReady()，否则没配密钥时截图会被静默拦掉
  const captured = await captureRegionShot(topDoc, bottomDoc, leftVp, rightVp);
  if (!captured || !session.current()) return;
  addImageToChat(captured.shot, captured.page, captured.label, { allowBusy: true, owner });
}

/** 截图翻译：截图先进下方输入框（和问答一样），再按 Enter / 发送翻译图中文字（2026-11-03 用户 m05190） */
async function captureToTranslate(topDoc, bottomDoc, leftVp, rightVp, session) {
  if (regionCaptureCount) return;
  const owner = currentComposerOwner('translate');
  const captured = await captureRegionShot(topDoc, bottomDoc, leftVp, rightVp);
  if (!captured || !session.current()) return;
  if (session.inCard) {
    translationCardUI?.addCapture(captured, state.doc?.docId || '');
    return;
  }
  addImageToChat(captured.shot, captured.page, captured.label, { allowBusy: true, owner });
  flashHint(tr("截图已放进输入框 · 按 Enter 翻译截图，可同时输入要翻译的文字"));
}


/* ---- 全文搜索范围：本文 / 当前文件夹 / 全部论文 -------------------------
   本文沿用原有 viewer.search（虚拟滚动命中、跳页最准）；文件夹和全部用
   pdf.js 逐篇抽文本再检索，结果按论文分组。抽出的页文本按论文缓存，重复
   搜索不再解析 PDF；缓存只活在本次页面里，不写盘。 */
const SEARCH_SCOPE_KEY = 'reader.searchScope';
const paperTextCache = new Map();

function readSearchScope() {
  try {
    const v = localStorage.getItem(SEARCH_SCOPE_KEY);
    return v === 'folder' || v === 'all' ? v : 'doc';
  } catch { return 'doc'; }
}

function writeSearchScope(scope) {
  const v = scope === 'folder' || scope === 'all' ? scope : 'doc';
  try { localStorage.setItem(SEARCH_SCOPE_KEY, v); } catch { /* 隐私模式下忽略 */ }
  return v;
}

function currentSearchScope() { return readSearchScope(); }

function searchScopeLabel(scope) {
  return scope === 'all' ? tr("全部论文") : scope === 'folder' ? tr("当前文件夹") : tr("本文");
}

/** 抽一篇论文的整本页文本（内存缓存，跨论文搜索与 Agent 读取共用）。 */
async function paperText(paper) {
  const key = String(paper?.docId || paper?.path || paper?.url || '');
  if (!key) throw new Error(tr("论文缺少标识"));
  const cached = paperTextCache.get(key);
  if (cached) return cached;
  const got = await readPdfPages(paper.url, { maxPages: 999 });
  const entry = {
    numPages: got.numPages,
    pages: (got.pages || []).map((row) => ({ page: row.page, text: String(row.text || '') })),
  };
  paperTextCache.set(key, entry);
  return entry;
}

/** 所有词都出现时返回最早命中位置，否则 -1。 */
function searchTermsAllHit(lower, terms) {
  const indexes = terms.map((t) => lower.indexOf(t));
  return indexes.every((i) => i >= 0) ? Math.min(...indexes) : -1;
}

/** 在一篇论文的页文本里找命中：优先整串精确匹配，否则要求所有搜索词都出现。 */
function pageHitsInPaper(paper, entry, query, limit = 12) {
  const q = String(query || '').trim();
  const full = q.toLowerCase();
  const terms = searchTerms(q).map((t) => t.toLowerCase()).filter((t) => t.length >= 2);
  if (!full) return [];
  const hits = [];
  for (const row of entry.pages) {
    const text = String(row.text || '');
    const lower = text.toLowerCase();
    if (!lower) continue;
    let at = full ? lower.indexOf(full) : -1;
    let len = at >= 0 ? full.length : 0;
    if (at < 0 && terms.length) {
      at = searchTermsAllHit(lower, terms);
      if (at >= 0) len = Math.max(1, terms.find((t) => lower.indexOf(t) === at)?.length || 1);
    }
    if (at < 0) continue;
    const start = Math.max(0, at - 60);
    const end = Math.min(text.length, at + len + 160);
    hits.push({
      docId: paper.docId,
      docName: paper.name,
      folder: paper.folder || '',
      page: row.page,
      pageIndex: 0,
      before: text.slice(start, at).replace(/\s+/g, ' '),
      match: text.slice(at, at + len).replace(/\s+/g, ' '),
      after: text.slice(at + len, end).replace(/\s+/g, ' '),
      snippet: text.slice(start, end).replace(/\s+/g, ' ').trim(),
    });
    if (hits.length >= limit) break;
  }
  return hits;
}

async function searchLibraryPages(query, scope = readSearchScope(), { onProgress, papers, maxHits = 120, timeBudgetMs = 30000, folder = currentFolderPath(), activeId = state.doc?.docId, signal } = {}) {
  const q = String(query || '').trim();
  if (!q) return { hits: [], scanned: 0, total: 0, truncated: false };
  const all = (papers || state.papers || []).filter((p) => p && p.url);
  const targets = (scope === 'all' ? all : all.filter((p) => String(p.folder || '') === folder))
    .slice()
    .sort((a, b) => Number(b.docId === activeId) - Number(a.docId === activeId));
  const hits = [];
  const startedAt = Date.now();
  let scanned = 0;
  let truncated = false;
  for (let i = 0; i < targets.length; i += 1) {
    if (signal?.aborted) throw new DOMException(tr("已停止"), 'AbortError');
    const remaining = Math.max(0, (timeBudgetMs || 30000) - (Date.now() - startedAt));
    if (remaining < 1) { truncated = true; break; }
    onProgress?.(i, targets.length, targets[i]);
    let result;
    try {
      result = await paperAccess.search(targets[i].url, q, {
        signal, timeBudgetMs: remaining, maxHits: maxHits - hits.length,
        matchPage: row => pageHitsInPaper(targets[i], { pages: [row] }, q, maxHits - hits.length),
      });
    } catch (error) { if (signal?.aborted || isAbort(error)) throw error; truncated = true; scanned += 1; continue; }
    hits.push(...result.hits);
    truncated ||= !!result.truncated;
    scanned += 1;
    if (hits.length >= maxHits) { truncated ||= scanned < targets.length; break; }
  }
  return { hits: hits.slice(0, maxHits), scanned, total: targets.length, truncated };
}

/** 自动化脚本 / Agent 用的简版：只返回命中数组。 */
async function searchLibrary(query, scope = currentSearchScope()) {
  const result = await searchLibraryPages(query, scope);
  return result.hits;
}

let searchToken = 0;
let searchDebounced = null;

function cancelSearch({ clearInput = false, close = false, focus = false } = {}) {
  searchToken++;
  searchDebounced?.cancel?.();
  state.search = { hits: [], idx: 0, query: '' };
  viewer?.setActiveQuery('');
  const results = $('#searchResults');
  if (results) { results.replaceChildren(); results.classList.add('hidden'); }
  const count = $('#searchCount');
  if (count) count.textContent = '';
  if (clearInput) $('#searchInput').value = '';
  if (close) $('#searchBar').classList.add('hidden');
  if (focus) viewer?.container.focus();
}

function initSearch() {
  const bar = $('#searchBar');
  const input = $('#searchInput');
  const scopeBox = $('#searchScope');
  const syncScope = () => {
    const scope = currentSearchScope();
    scopeBox?.querySelectorAll('[data-scope]').forEach((btn) => {
      btn.setAttribute('aria-pressed', btn.dataset.scope === scope ? 'true' : 'false');
    });
    input.placeholder = scope === 'all' ? tr("在全部论文里搜索…")
      : scope === 'folder' ? tr("在当前文件夹里搜索…") : tr("在全文里搜索…");
  };
  syncScope();
  scopeBox?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-scope]');
    if (!btn) return;
    writeSearchScope(btn.dataset.scope);
    syncScope();
    const q = input.value.trim();
    if (!q) return;
    searchDebounced?.cancel?.();
    runSearch(q);
  });
  $('#searchBtn').onclick = () => {
    if (bar.classList.contains('hidden')) { bar.classList.remove('hidden'); input.focus(); }
    else cancelSearch({ clearInput: true, close: true, focus: true });
  };
  $('#searchClose').onclick = () => cancelSearch({ clearInput: true, close: true, focus: true });
  $('#searchPrev').onclick = () => stepHit(-1);
  $('#searchNext').onclick = () => stepHit(1);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const q = input.value.trim();
      if (state.search.query !== q || !state.search.hits.length) {
        searchDebounced?.cancel?.();
        runSearch(q);
      } else stepHit(e.shiftKey ? -1 : 1);
    }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); $('#searchClose').click(); }
  });
  searchDebounced = debounce((q) => runSearch(q), 260);
  input.addEventListener('input', () => {
    searchToken++;
    state.search = { hits: [], idx: 0, query: '' };
    viewer?.setActiveQuery('');
    $('#searchResults').replaceChildren();
    $('#searchResults').classList.add('hidden');
    const q = input.value.trim();
    const scope = currentSearchScope();
    // 文件夹/全部只依赖 papers 列表，不需要当前论文已经打开
    const ready = scope === 'doc'
      ? (!!viewer?.pdf && state.viewerDocId === state.doc?.docId)
      : !!(state.papers || []).length;
    $('#searchCount').textContent = q ? (ready ? tr("搜索中…")
      : (scope === 'doc' ? (state.doc ? tr("论文正在打开") : tr("先打开一篇论文")) : tr("还没有可搜索的论文"))) : '';
    if (q && ready) searchDebounced(q);
  });
}

async function runSearch(q) {
  const count = $('#searchCount');
  q = String(q || '').trim();
  const my = ++searchToken;
  const scope = currentSearchScope();
  if (scope === 'doc') viewer?.setActiveQuery(q);
  else viewer?.setActiveQuery('');
  const docReady = !!viewer?.pdf && state.viewerDocId === state.doc?.docId;
  const libraryReady = !!(state.papers || []).length;
  if (!q) {
    count.textContent = '';
    state.search = { hits: [], idx: 0, query: '' };
    $('#searchResults').replaceChildren();
    $('#searchResults').classList.add('hidden');
    return;
  }
  if (scope !== 'doc') {
    if (!libraryReady) {
      count.textContent = tr("还没有可搜索的论文");
      state.search = { hits: [], idx: 0, query: '' };
      $('#searchResults').replaceChildren();
      $('#searchResults').classList.add('hidden');
      return;
    }
    count.textContent = tr("搜索中…");
    $('#searchResults').replaceChildren();
    $('#searchResults').classList.add('hidden');
    const result = await searchLibraryPages(q, scope, {
      onProgress: (i, total) => { if (my === searchToken) count.textContent = tr("搜索中 {0}/{1} 篇…", Math.min(i + 1, total), total); },
    });
    if (my !== searchToken) return;
    state.search = { hits: result.hits, idx: 0, query: q, scope };
    renderSearchResults();
    updateSearchCount();
    // 文件夹/全部范围只列出结果，不自动跳转：命中的论文可能还没打开，
    // 用户点某一条时才切论文并翻页（见 showSearchHit）。
    if (result.truncated) count.textContent = tr("只搜了 {0}/{1} 篇（结果较多）", result.scanned, result.total);
    else if (!result.hits.length) count.textContent = tr("无结果（已搜 {0} 篇）", result.scanned);
    return;
  }
  if (!docReady) {
    count.textContent = state.doc ? tr("论文正在打开") : tr("先打开一篇论文");
    state.search = { hits: [], idx: 0, query: '' };
    $('#searchResults').replaceChildren();
    $('#searchResults').classList.add('hidden');
    return;
  }
  count.textContent = tr("搜索中…");
  $('#searchResults').replaceChildren();
  $('#searchResults').classList.add('hidden');
  const docId = state.doc?.docId;
  let result;
  try { result = await viewer.search(q); }
  catch (e) {
    if (my === searchToken && docId === state.doc?.docId) count.textContent = tr("搜索失败：{0}", e.message);
    return;
  }
  // 慢的旧搜索后返回不能覆盖新结果；换文档后的结果直接丢弃
  if (my !== searchToken || result.stale || docId !== state.doc?.docId) return;
  state.search = { hits: result.hits, idx: 0, query: q, scope: 'doc' };
  renderSearchResults();
  if (result.hits.length) await showSearchHit(0, true);
  else count.textContent = tr("无结果");
}

function renderSearchResults() {
  const results = $('#searchResults');
  const hits = state.search.hits;
  results.replaceChildren();
  results.classList.toggle('hidden', !hits.length);
  let lastDoc = null;
  hits.forEach((hit, i) => {
    if (hit.docId && hit.docId !== lastDoc) {
      lastDoc = hit.docId;
      results.append(el('div', { class: 'search-result-doc', text: hit.docName || tr("未命名论文") }));
    }
    const button = el('button', {
      type: 'button', class: `search-result${i === state.search.idx ? ' current' : ''}`,
      role: 'option', 'aria-selected': i === state.search.idx ? 'true' : 'false',
      onclick: () => showSearchHit(i, true),
    });
    button.append(
      el('span', { class: 'sr-page', text: `p.${hit.page}` }),
      el('span', { class: 'sr-snippet' }, document.createTextNode(hit.before || ''),
        el('mark', { text: hit.match }), document.createTextNode(hit.after || '')),
    );
    results.append(button);
  });
}

function updateSearchCount() {
  const { hits, idx, scope } = state.search;
  const hit = hits[idx];
  if (!hit) return;
  const doc = scope && scope !== 'doc' && hit.docName
    ? ` · ${String(hit.docName).replace(/\.pdf$/i, '').slice(0, 14)}` : '';
  $('#searchCount').textContent = tr("{0}/{1} 条{2} · p.{3}", idx + 1, hits.length, doc, hit.page);
}

async function showSearchHit(index, record = true) {
  const hit = state.search.hits[index];
  if (!hit) return;
  state.search.idx = index;
  renderSearchResults();
  updateSearchCount();
  if (record) recordReaderJump();
  const scope = state.search.scope || 'doc';
  let my = searchToken;
  // 文件夹/全部：命中可能在另一篇论文里 —— 先打开它，再把当前页翻过去
  if (scope !== 'doc' && hit.docId) {
    if (hit.docId !== state.doc?.docId) {
      const paper = (state.papers || []).find((p) => p.docId === hit.docId);
      if (!paper) return;
      const saved = { hits: state.search.hits.slice(), idx: index, query: state.search.query, scope };
      await openDoc(paper);
      if (hit.docId !== state.doc?.docId) return;
      // 打开新论文会清空搜索状态（openDocColdSwitch 里 cancelSearch）；
      // 这里恢复结果并重新打开搜索栏，方便继续用上/下一个按钮翻结果。
      state.search = saved;
      $('#searchBar')?.classList.remove('hidden');
      renderSearchResults();
      updateSearchCount();
      my = searchToken;
    }
    if (!viewer?.pdf || state.viewerDocId !== state.doc?.docId) return;
    const docId = state.doc?.docId;
    const q = state.search.query;
    let exact = null;
    try { const found = await viewer.search(q); exact = found?.hits?.find((h) => h.page === hit.page) || null; } catch { /* 退化为只跳页 */ }
    if (my !== searchToken || docId !== state.doc?.docId) return;
    if (exact) await viewer.gotoHit(exact.page, exact.pageIndex,
      () => my === searchToken && docId === state.doc?.docId && state.search.hits[index] === hit);
    else await viewer.goToPage(hit.page);
    return;
  }
  if (!viewer?.pdf || state.viewerDocId !== state.doc?.docId) return;
  const docId = state.doc?.docId;
  await viewer.gotoHit(hit.page, hit.pageIndex,
    () => my === searchToken && docId === state.doc?.docId && state.search.hits[index] === hit);
  if (docId !== state.doc?.docId) return;
}

function stepHit(dir) {
  const { hits, idx } = state.search;
  if (!hits.length) return;
  showSearchHit((idx + dir + hits.length) % hits.length, true);
}


const ENDPOINT_SHORT = {
  'https://api.deepseek.com/v1': 'api.deepseek.com',
  'https://api.openai.com/v1': 'api.openai.com',
  'https://openrouter.ai/api/v1': 'openrouter.ai',
  'https://api.siliconflow.cn/v1': 'siliconflow.cn',
  'http://127.0.0.1:11434/v1': tr("本地 Ollama"),
};

let settingsProfileId = '';
let settingsModelBaseline = '';
let settingsOperation = '';
let settingsOpening = false;
let settingsTestAbort = null;
const MODEL_INPUTS = ['cfgProfileName', 'cfgBaseURL', 'cfgApiKey', 'cfgModel', 'cfgVisionModel'];
const profileLabel = (p) => p?.name || p?.model || tr("未命名配置");
const modelDraft = () => JSON.stringify(MODEL_INPUTS.map(id => $(`#${id}`).value));
const modelDraftDirty = () => modelDraft() !== settingsModelBaseline;

function settingsStatus(text = '', kind = '') {
  $('#testResult').className = `test-result ${kind}`;
  $('#testResult').textContent = text;
}

function updateModelControls() {
  const d = Settings.data;
  const active = (d.modelProfiles || []).find(p => p.id === d.activeProfile);
  const dirty = modelDraftDirty();
  const current = !!settingsProfileId && settingsProfileId === d.activeProfile;
  $('#profileState').textContent = active ? tr("当前使用：{0}{1}", profileLabel(active), active.name && active.name !== active.model ? ` · ${active.model}` : '') : tr("当前未启用模型配置");
  $('#profileHint').textContent = !settingsProfileId ? tr("填写后保存，即可启用。")
    : dirty ? tr("请先保存修改，再测试连接。")
    : !current ? tr("保存并使用后切换到此配置。") : tr("测试连接会发送一条简短请求。");
  MODEL_INPUTS.forEach(id => { $(`#${id}`).disabled = !!settingsOperation; });
  $('#cfgProfile').disabled = !!settingsOperation;
  $('#newProfile').disabled = !!settingsOperation;
  $('#deleteProfile').disabled = !!settingsOperation || !settingsProfileId;
  $('#saveSettings').disabled = !!settingsOperation;
  $('#testModel').disabled = !!settingsOperation || !current || dirty;
}

function fillModelSettings(id = Settings.data.activeProfile || '') {
  const d = Settings.data;
  const list = d.modelProfiles || [];
  const selected = list.find(p => p.id === id);
  settingsProfileId = selected?.id || '';
  const profiles = $('#cfgProfile');
  profiles.replaceChildren(...list.map(p => {
    const option = document.createElement('option');
    option.value = p.id;
    let endpoint = ENDPOINT_SHORT[p.baseURL] || p.baseURL;
    try { endpoint = ENDPOINT_SHORT[p.baseURL] || new URL(p.baseURL).host; } catch { /* legacy value */ }
    option.textContent = `${profileLabel(p)} · ${endpoint}${p.id === d.activeProfile ? tr("（当前使用）") : ''}`;
    return option;
  }));
  if (!selected) profiles.add(new Option(tr("新配置（未保存）"), ''));
  profiles.value = settingsProfileId;
  $('#cfgProfileName').value = selected?.name || '';
  $('#cfgModel').value = selected?.model || '';
  $('#cfgVisionModel').value = selected?.visionModel || '';
  $('#cfgBaseURL').value = selected?.baseURL || '';
  $('#cfgApiKey').value = '';
  $('#cfgApiKey').placeholder = selected?.hasApiKey ? tr("此配置已保存密钥，留空则保留") : tr("填写此配置的密钥；本地免密接口可留空");
  settingsModelBaseline = modelDraft();
  updateModelControls();
}

function fillSettings() {
  $('#startupPage').value = startupPagePreference();
  fillModelSettings();
  $('#cfgLongTermMemory').value = Settings.data.longTermMemory || '';
  fillUiSettings();
  fillSessionSettings();
}

function fillUiSettings() {
  const theme = $('#uiTheme');
  if (theme) theme.value = uiStyle.theme;
  const size = $('#uiFontSize');
  if (size) size.value = uiStyle.fontSize;
  const interfaceSize = $('#uiInterfaceSize');
  if (interfaceSize) interfaceSize.value = String(nearestUiFontStep(uiStyle.uiFontSize));
  const zoom = $('#uiZoomSpeed');
  if (zoom) zoom.value = String(clampZoomSpeed(uiStyle.zoomSpeed));
  if ($('#uiGlassCardMode')) $('#uiGlassCardMode').value = uiStyle.glassCardMode;
  if ($('#uiCitationDisplay')) $('#uiCitationDisplay').value = citationDisplayMode();
  for (const [key, { id }] of Object.entries(GLASS_CONTROLS)) {
    const input = document.getElementById(id);
    if (input) input.value = String(glassValue(key));
  }
  if ($('#uiMotion')) $('#uiMotion').checked = uiStyle.motion !== false;
  // 发送范围两个开关：默认开着，存档里显式关掉才关（`!== false`，缺字段按默认 true）
  const full = $('#cfgUseFullText');
  if (full) full.checked = uiStyle.useFullText !== false;
  const web = $('#cfgUseWeb');
  if (web) web.checked = uiStyle.useWeb !== false;
  // 追问直答开关（默认开，存在 localStorage 的独立 flag 里）
  const follow = $('#cfgFollowUpDirect');
  if (follow) follow.checked = followUpDirectEnabled();
  updateUiRangeLabels();
}

/* 会话设置（设置 → 会话）：这些只影响本机的会话行为，切换/勾选就生效，
   不需要点「保存」。 */
function fillSessionSettings() {
  const scope = $('#settScopeMode');
  if (scope) scope.value = readSessionScopeMode();
  const title = $('#settAiTitle');
  if (title) title.checked = aiTitleEnabled();
  const enter = $('#settOnEnter');
  if (enter) enter.value = sessionsGetEnterMode();
  const hist = $('#settHistoryMode');
  if (hist) hist.value = sessionsGetHistoryMode();
  updateSessionSettingHints();
}

/** 每个选项下面那行「选了之后实际会怎样」：跟着 select/checkbox 即时更新，
 *  把「换论文时是否重来」「打开文件夹才生效」这些容易误解的点直接写出来。 */
function updateSessionSettingHints() {
  const set = (id, text) => {
    const span = document.querySelector(`#${id} span`);
    if (span) span.textContent = text;
  };
  const mode = readSessionScopeMode();
  set('settScopeHint', mode === 'paper'
    ? tr("每篇论文保留独立对话，切换论文时接上各自的进度。")
    : mode === 'global'
      ? tr("所有论文共享对话，适合跨论文、跨文件夹讨论。")
      : tr("同一文件夹内换论文时继续当前对话，适合按课题阅读。"));
  set('settTitleHint', aiTitleEnabled()
    ? tr("首次回答后生成标题，会额外请求一次模型；手动修改的标题会保留。")
    : tr("使用首条问题作为标题，随时可以重命名。"));
  const enter = sessionsGetEnterMode();
  set('settEnterHint', enter === 'resume'
    ? tr("自动继续最近会话；超过 7 天或 60 条消息时，先由你选择。")
    : enter === 'new'
      ? tr("打开文件夹时开始新会话，原来的对话保留在历史中。")
      : tr("打开文件夹时选择继续或新建；同一文件夹内换论文不再询问。"));
  set('settHistoryHint', sessionsGetHistoryMode() === 'time'
    ? tr("最近聊过的会话排在前面。")
    : tr("按论文整理会话，便于回到对应的阅读内容。"));
}

/** 修改打开论文的默认会话方式，同时保留当前会话的存储归属。 */
async function applySessionScopeMode(mode) {
  const owner = captureSessionOwner();
  const docId = state.doc?.docId || '';
  const prev = readSessionScopeMode();
  const want = mode === 'paper' || mode === 'global' ? mode : 'folder';
  if (prev === want) { updateSessionSettingHints(); return; }
  if (chatJobs.has(displayedChatKey)) { toast(tr("正在生成中，先等它跑完或点停止再切换会话"), 'err', 3200); fillSessionSettings(); return; }
  persistSession.cancel?.();
  if (docId) { try { await saveSessionNow(); } catch { /* 存不下也继续 */ } }
  if (!sessionOwnerCurrent(owner)) return;
  const oldSlot = activeSessionSlot(docId);
  const storage = { scope: owner.scope, folder: sessionStorageFolderPath(), paperId: currentComposerOwner('chat').docId };
  sessionNavigationSeq += 1;
  parkChatSession();
  const next = writeSessionScopeMode(want);
  if (docId && oldSlot !== activeSessionSlot(docId)) {
    if (owner.sid || sessionHasChatContent()) selectSessionOwner(docId, owner.sid, storage);
    else mountChatSession();
    activateComposerDraft('chat');
  }
  updateSessionSettingHints();
  const label = next === 'global' ? tr("全局共用（所有论文接同一段对话）")
    : (next === 'paper' ? tr("按论文（每篇论文各接自己那一段）") : tr("按文件夹（同文件夹里的论文接同一段）"));
  toast(tr("换论文时对话怎么接：{0}", label), 'ok', 2600);
  const finalOwner = captureSessionOwner();
  loadSessionList().then(() => {
    if (!sessionOwnerCurrent(finalOwner)) return;
    renderSessionMenu();
    renderSessionBar();
    sessionsOnSessionChanged({ refresh: true });
  });
}

function glassValue(key, value = uiStyle[key]) {
  const { min, max } = GLASS_CONTROLS[key];
  const n = Number(value);
  return clamp(Number.isFinite(n) ? n : DEFAULT_UI_STYLE[key], min, max);
}

// 材质滑杆只更新 CSS；彩色文字鲜艳度合并快速拖动后重绘 PDF，保留阅读位置。
function applyGlassSettingsFromControls() {
  const oldSaturation = uiStyle.nightSaturation;
  const oldBrightness = uiStyle.nightBrightness;
  const oldBackground = uiStyle.glassBrightness;
  for (const [key, { id }] of Object.entries(GLASS_CONTROLS)) {
    const input = document.getElementById(id);
    if (input) uiStyle[key] = glassValue(key, input.value);
  }
  if ($('#uiMotion')) uiStyle.motion = $('#uiMotion').checked;
  applyUiStyle();
  saveUi();
  updateUiRangeLabels();
  if ((oldSaturation !== uiStyle.nightSaturation || oldBrightness !== uiStyle.nightBrightness
    || oldBackground !== uiStyle.glassBrightness) && uiStyle.theme === 'dark') refreshNightInk();
}

const refreshNightInk = debounce(() => viewer?.refreshPaper?.(), 160);

function resetAppearanceEffects() {
  for (const key of Object.keys(GLASS_CONTROLS)) uiStyle[key] = DEFAULT_UI_STYLE[key];
  const preset = CARD_MATERIAL_DEFAULTS[uiStyle.glassCardMode] || CARD_MATERIAL_DEFAULTS.liquid;
  uiStyle.glassCardTransparency = preset.transparency;
  uiStyle.glassCardBlur = preset.blur;
  uiStyle.glassCardRefraction = preset.refraction;
  uiStyle.glassCardPresets = {};
  uiStyle.motion = DEFAULT_UI_STYLE.motion;
  applyUiStyle();
  saveUi();
  fillUiSettings();
  if (uiStyle.theme === 'dark') refreshNightInk();
  toast(tr("已恢复默认效果"), 'ok');
}

function changeCardMaterial() {
  const next = $('#uiGlassCardMode')?.value;
  if (!Object.hasOwn(CARD_MATERIAL_DEFAULTS, next) || next === uiStyle.glassCardMode) return;
  const presets = { ...uiStyle.glassCardPresets, [uiStyle.glassCardMode]: {
    transparency: glassValue('glassCardTransparency'), blur: glassValue('glassCardBlur'), refraction: glassValue('glassCardRefraction'),
  } };
  const target = { ...CARD_MATERIAL_DEFAULTS[next], ...presets[next] };
  uiStyle.glassCardMode = next;
  uiStyle.glassCardPresets = presets;
  uiStyle.glassCardTransparency = glassValue('glassCardTransparency', target.transparency);
  uiStyle.glassCardBlur = glassValue('glassCardBlur', target.blur);
  uiStyle.glassCardRefraction = glassValue('glassCardRefraction', target.refraction);
  applyUiStyle(); saveUi(); fillUiSettings();
}

function updateUiRangeLabels() {
  for (const { id, unit } of Object.values(GLASS_CONTROLS)) {
    const input = document.getElementById(id);
    const output = document.getElementById(`${id}Value`);
    if (input && output) {
      const label = `${input.value}${unit}`;
      output.textContent = label;
      input.setAttribute('aria-valuetext', label);
    }
  }
  const size = $('#uiFontSize');
  if (size && $('#uiFontSizeValue')) $('#uiFontSizeValue').textContent = `${size.value}px`;
  const zoom = $('#uiZoomSpeed');
  if (zoom && $('#uiZoomSpeedValue')) {
    /* 1.00× 时直接把「默认」写出来 —— 用户调完想知道自己有没有调过头，
       看这个字比看数字快。 */
    const v = Number(zoom.value);
    $('#uiZoomSpeedValue').textContent = Math.abs(v - 1) < 0.001 ? tr("1.0×（默认）") : `${v.toFixed(2)}×`;
  }
}

/**
 * Ctrl/⌘ + =（+）/ - 的落点：只改「阅读字号」（结果正文 --ai-fs），
 * 不动界面字号、不动控件大小；范围与设置里的滑杆一致（12–30），并同步面板与 toast。
 */
function setHomeZoom(value) {
  uiStyle = { ...uiStyle, homeZoom: clamp(Math.round(value / 10) * 10, 70, 160) };
  applyUiStyle(); saveUi();
  toast(tr("首页缩放 {0}%", uiStyle.homeZoom), '', 1200);
}

function setAgentZoom(value) {
  uiStyle = { ...uiStyle, agentZoom: clamp(Math.round(value / 10) * 10, 70, 160) };
  applyUiStyle(); saveUi();
  toast(tr("对话界面缩放 {0}%", uiStyle.agentZoom), '', 1200);
}

function setReadingFontSize(px) {
  const next = clamp(Math.round(Number(px) || DEFAULT_UI_STYLE.fontSize), READ_FS_MIN, READ_FS_MAX);
  uiStyle = { ...uiStyle, fontSize: next };
  applyUiStyle();
  saveUi();
  const range = $('#uiFontSize');
  if (range) range.value = String(next);
  updateUiRangeLabels();
  toast(tr("阅读字号 {0}px", next), '', 1600);
}

/** 通用设置即时生效；玻璃滑杆另走轻量样式更新。没有界面入口的旧字段保留原值。 */
function applyUiSettingsFromControls() {
  const oldPaper = uiStyle.paper === 'white' ? 'white' : 'tint';
  const oldTheme = uiStyle.theme;
  const theme = $('#uiTheme');
  const size = $('#uiFontSize');
  const full = $('#cfgUseFullText');
  const web = $('#cfgUseWeb');
  const follow = $('#cfgFollowUpDirect');
  const zoom = $('#uiZoomSpeed');
  const citations = $('#uiCitationDisplay');
  const oldCitations = citationDisplayMode();
  const wasFullText = state.useFullText;
  if (follow) writeFlag('reader.followUpDirect', !!follow.checked);
  uiStyle = {
    ...uiStyle,
    ...(theme ? { theme: theme.value } : {}),
    ...(size ? { fontSize: clamp(Number(size.value), READ_FS_MIN, READ_FS_MAX) } : {}),
    ...($('#uiInterfaceSize') ? { uiFontSize: uiFontSizePx($('#uiInterfaceSize').value) } : {}),
    ...(full ? { useFullText: !!full.checked } : {}),
    ...(web ? { useWeb: !!web.checked } : {}),
    ...(zoom ? { zoomSpeed: clampZoomSpeed(zoom.value) } : {}),
    ...(citations && CITATION_DISPLAY_MODES.includes(citations.value) ? { citationDisplay: citations.value } : {}),
  };
  /* 缩放速度当场推给 viewer：触摸屏捏合下一帧就用新速度，不用重开论文、不打断手势 */
  viewer?.setZoomSpeed?.(uiStyle.zoomSpeed);
  applyUiStyle();
  if (oldPaper !== uiStyle.paper || oldTheme !== uiStyle.theme) viewer?.refreshPaper?.();
  saveUi();
  // 发送范围偏好一改就当场生效（输入框上方那句「本次发送」同步刷新）
  syncScopePrefs();
  /**
   * 用户刚把「读整篇论文」打开，而论文已经开着：直接把全文读进来，
   * 免得第一次提问时才发现还在抽文本。（读失败不影响提问，只是不带全文。）
   */
  if (!wasFullText && state.useFullText && state.doc) warmDocText();
  renderAiArea();
  if (oldCitations !== citationDisplayMode()) rerenderAnswerCitations();
  updateUiRangeLabels();
}

/** 「引用显示」改了以后，已显示的完整回答按新排版重画；原始回答文本不变，流式中的回答由它自己的渲染循环接手。 */
function rerenderAnswerCitations() {
  for (const node of $$('#aiArea .msg.assistant')) {
    const record = node.__sessionRecord;
    const body = node.querySelector(':scope > .text');
    if (!record || !body || record.status === 'pending' || record.block === 'translate' || !String(record.text || '').trim()) continue;
    const previous = renderingChatJob;
    renderingChatJob = node.__chatJob?.paperCitationPlan ? node.__chatJob : (codexRenderJob(record) || node.__chatJob || null);
    try { updateRenderedContent(body, renderAnswerHTML(record.text)); } finally { renderingChatJob = previous; }
  }
}

function resetPanels() {
  // 复位宽度意图与实际宽度都要回默认（sideBaseW 是「用户意图」，两边一起写才一致）
  sideBaseW.left = 241;
  sideBaseW.right = 436;
  document.documentElement.style.setProperty('--left-w', '241px');
  document.documentElement.style.setProperty('--right-w', '436px');
  // 「恢复默认布局」= 两边都展开：清掉用户意图和临时豁免，再按窗口宽度重算
  sideIntent.noLeft = false;
  sideIntent.noRight = false;
  sideIntent.pinned.left = false;
  sideIntent.pinned.right = false;
  state.panels = defaultPanels();
  savePanels();
  applyResponsiveLayout();
  applyPanels();
  saveUi();
  renderAiArea();
  refitViewer(REFIT_AFTER_MS);
}

/** 「恢复默认设置」：一次把样式与布局都复位（原来分成「恢复默认布局」+「恢复默认样式」两个按钮）。
    只动「壳」：论文、会话、消息一条都不碰，API Key / 模型名 / 接口地址也不碰。 */
function resetSettings() {
  uiStyle = { ...DEFAULT_UI_STYLE };
  writeFlag('reader.followUpDirect', FOLLOW_UP_DIRECT_DEFAULT);
  applyUiStyle();
  viewer?.refreshPaper?.();
  fillUiSettings();
  resetPanels();          // 面板显隐 / 顺序 / 两侧栏宽度 / 收起意图
  saveUi();
  toast(tr("已重置外观与阅读偏好，模型配置和阅读记录已保留"), 'ok');
}

const SETTINGS_PANE_KEY = 'reader.settings.pane';
const SETTINGS_PANES = ['language', 'codex', 'model', 'agent', 'appearance', 'behavior', 'session', 'memory', 'updates', 'library'];

/**
 * 设置弹窗两栏切换：左列竖排分类，右侧只显示对应面板。
 * 分类名同时写在两端 id 里（settingsNavModel / settingsPaneModel），
 * 这里按 data-pane 匹配，新增分类不用改这段逻辑。
 */
/** chosen=true 表示这次是用户主动点进来的分类（点左列、或某个入口指过来），
 *  不是打开设置时恢复上次停留的分类——只有主动进来才解释「会话归属」。 */
function showSettingsPane(name, chosen = true) {
  const pane = SETTINGS_PANES.includes(name) ? name : 'codex';
  document.querySelectorAll('.settings-nav-item').forEach((item) => {
    const on = item.dataset.pane === pane;
    item.classList.toggle('on', on);
    item.setAttribute('aria-selected', on ? 'true' : 'false');
    item.tabIndex = on ? 0 : -1;
  });
  document.querySelectorAll('.settings-pane').forEach((el) => {
    el.classList.toggle('hidden', el.dataset.pane !== pane);
  });
  const box = document.querySelector('.settings-box');
  if (box) box.dataset.settingsPane = pane;
  $('#saveSettings').textContent = pane === 'model' ? tr("保存并测试") : tr("保存");
  try { localStorage.setItem(SETTINGS_PANE_KEY, pane); } catch (e) { /* 隐私模式写不了，忽略 */ }
  if (pane === 'library') void renderOrganizerHistory();
  if (pane === 'updates') void appUpdates?.refresh();
  if (pane === 'codex') { void codexSettings?.refresh(); if (chosen) noticeSessionScopeDefault(); }
  if (pane === 'session' && chosen) noticeSessionScopeDefault();
  if (pane === 'memory') {
    setSessionMemoryContext(hasChatScope());
    void profileStore.load();
  }
}

async function openSettings(hint) {
  if (settingsOperation || settingsOpening) return;
  settingsOpening = true;
  try { await Settings.load(); } finally { settingsOpening = false; }
  const modal = $('#settingsModal');
  agentWorkspace?.resetProfileDraft();
  const box = modal.querySelector('.modal-box');
  for (const property of ['position', 'margin', 'left', 'top', 'right', 'bottom']) box?.style.removeProperty(property);
  modal.classList.remove('hidden');
  fillSettings();
  settingsStatus();
  let pane = 'codex';
  try { pane = localStorage.getItem(SETTINGS_PANE_KEY) || 'codex'; } catch (e) { pane = 'codex'; }
  if (hint) pane = 'model';
  showSettingsPane(pane, false);
  if (hint) { $('#testResult').className = 'test-result err'; $('#testResult').textContent = hint; }
  // 模型面板先聚焦配置选择器；其他面板聚焦当前分类。
  setTimeout(() => {
    if (pane === 'model') $('#cfgProfile')?.focus();
    else document.querySelector(`.settings-nav-item[data-pane="${pane}"]`)?.focus();
  }, 50);
}

function closeSettings() {
  settingsTestAbort?.abort();
  agentWorkspace?.resetProfileDraft();
  // A chosen connection / model / permission must not be lost by closing the dialog:
  // without this, picking 完全权限 and closing looked like the choice reverted by itself.
  if (codexSettings?.hasDraft()) {
    codexSettings.saveDraft().catch(error => toast(errText(error), 'err', 4500));
  }
  $('#settingsModal').classList.add('hidden');
  $('#testResult').textContent = '';
}

async function changeInterfaceLanguage(next) {
  if (!isSupportedLocale(next) || next === locale) return;
  if (state.busy || settingsOperation || remoteSessionApplying) {
    toast(tr('请先停止生成，再切换界面语言。'), 'err');
    return;
  }
  if (modelDraftDirty() || agentWorkspace?.hasProfileDraft() || codexSettings?.hasDraft() || $('#cfgLongTermMemory').value !== (Settings.data.longTermMemory || '')
    || !$('#noteBox').classList.contains('hidden')) {
    toast(tr('请先保存正在编辑的设置或笔记，再切换语言。'), 'err');
    return;
  }
  $('#applyLanguage').disabled = true;
  try {
    persistSession.cancel?.();
    saveProgress.cancel?.();
    if (sessionSaveInFlight) await sessionSaveInFlight;
    await flushComposerDrafts();
    await saveSessionNow();
    await saveProgressNow({ silent: true });
    tabsPersist();
    sessionStorage.setItem('reader.languageResume', JSON.stringify({ docId: state.doc?.docId,
      sid: state.doc ? activeSidFor(state.doc.docId) : '', entryMode: sessionsIsEntryMode(), page: viewer?.current }));
    sessionStorage.setItem('reader.reopenLanguageSettings', '1');
    localStorage.setItem(LOCALE_KEY, next);
    location.reload();
  } catch (error) {
    $('#applyLanguage').disabled = false;
    toast(tr('语言切换失败：{0}', error.message), 'err');
  }
}

function initSettings() {
  $('#startupPage').value = startupPagePreference();
  $('#startupPage').addEventListener('change', event => {
    localStorage.setItem('reader.startupPage', event.target.value);
  });
  $('#uiLanguage').value = locale;
  $('#answerLanguage').value = localStorage.getItem(RESPONSE_LANGUAGE_KEY) || 'auto';
  $('#answerLanguage').addEventListener('change', (event) => {
    localStorage.setItem(RESPONSE_LANGUAGE_KEY, event.target.value);
  });
  $('#applyLanguage').onclick = () => changeInterfaceLanguage($('#uiLanguage').value);
  window.addEventListener('storage', (event) => {
    if (event.key === LOCALE_KEY && storedLocale() !== locale) {
      $('#uiLanguage').value = storedLocale();
      toastAction(tr('其他窗口已更改语言，刷新此窗口即可应用。'), tr('应用语言'), () => changeInterfaceLanguage(storedLocale()), '', 30000);
    }
    if (event.key === RESPONSE_LANGUAGE_KEY) $('#answerLanguage').value = event.newValue || 'auto';
  });
  $('#cfgProfile').onchange = () => {
    const select = $('#cfgProfile');
    if (modelDraftDirty() && !window.confirm(tr("当前配置有未保存的修改，确定放弃并查看其他配置吗？"))) {
      select.value = settingsProfileId;
      return;
    }
    fillModelSettings(select.value);
    settingsStatus();
  };
  MODEL_INPUTS.forEach(id => $(`#${id}`).addEventListener('input', () => { settingsStatus(); updateModelControls(); }));
  $('#newProfile').onclick = () => {
    if (modelDraftDirty() && !window.confirm(tr("当前配置有未保存的修改，确定放弃并新增配置吗？"))) return;
    fillModelSettings('');
    settingsStatus();
    $('#cfgProfileName').focus();
  };
  $('#deleteProfile').onclick = async () => {
    if (settingsOperation || !settingsProfileId) return;
    const list = Settings.data.modelProfiles || [];
    const index = list.findIndex(p => p.id === settingsProfileId);
    const selected = list[index];
    if (!selected) return;
    const remaining = list.filter(p => p.id !== settingsProfileId);
    const next = remaining[Math.min(index, remaining.length - 1)];
    const effect = settingsProfileId !== Settings.data.activeProfile ? tr("当前正在使用的配置不受影响。")
      : next ? tr("删除后将使用“{0}”。", profileLabel(next)) : tr("这是最后一份配置。删除后需重新配置才能使用 AI。");
    if (!window.confirm(tr("删除配置“{0}”及其已保存的密钥？\n{1}{2}", profileLabel(selected), effect, modelDraftDirty() ? tr("\n未保存的修改也会丢弃。") : ''))) return;
    settingsOperation = 'delete';
    updateModelControls();
    try {
      await Settings.save({ profileAction: 'delete', profileId: settingsProfileId });
      fillModelSettings();
      checkConfigWarning();
      settingsStatus(tr("配置已删除。"), 'ok');
    } catch (e) {
      settingsStatus(e.message, 'err');
    } finally { settingsOperation = ''; updateModelControls(); }
  };
  $('#testModel').onclick = async () => {
    if (settingsOperation || !settingsProfileId || modelDraftDirty() || settingsProfileId !== Settings.data.activeProfile) return;
    settingsOperation = 'test';
    const ctl = settingsTestAbort = new AbortController();
    updateModelControls();
    settingsStatus(tr("正在测试当前配置…"));
    try {
      const r = await testConnection({ signal: ctl.signal });
      if (!ctl.signal.aborted) settingsStatus(tr("连接正常 · {0} · {1}ms", r.model, r.ms), 'ok');
    } catch (e) {
      if (!ctl.signal.aborted) settingsStatus(tr("连接测试失败：{0}。配置仍已保存，可修改后重试。", e.message), 'err');
    } finally { settingsTestAbort = null; settingsOperation = ''; updateModelControls(); }
  };
  $('#settingsBtn').onclick = () => openSettings();
  $('#organizerRollback').onclick = rollbackOrganizer;
  // 左列分类：点击切换；键盘 ↑/↓/Home/End 也能在分类间走动（panel 内部 Tab 正常）
  const settingsNav = document.querySelector('.settings-nav');
  settingsNav?.addEventListener('click', (e) => {
    const item = e.target.closest?.('.settings-nav-item');
    if (item) showSettingsPane(item.dataset.pane);
  });
  settingsNav?.addEventListener('keydown', (e) => {
    const items = [...settingsNav.querySelectorAll('.settings-nav-item')];
    const at = items.indexOf(document.activeElement);
    let next = -1;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') next = (at + 1) % items.length;
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') next = (at - 1 + items.length) % items.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = items.length - 1;
    if (next < 0) return;
    e.preventDefault();
    showSettingsPane(items[next].dataset.pane);
    items[next].focus();
  });
  $('#closeSettings').onclick = closeSettings;
  $('#settingsModal').addEventListener('mousedown', (e) => { if (e.target.id === 'settingsModal') closeSettings(); });
  // 设置页里「即时生效」的控件：主题、阅读字号、双指缩放速度，以及两个默认发送范围偏好
  // （输入框旁的临时切换按钮已于 2026-11-04 移除；这里的两个勾就是唯一入口，
  //   勾选走 applyUiSettingsFromControls → syncScopePrefs → updateComposerHint）。
  ['uiTheme', 'uiInterfaceSize', 'uiFontSize', 'uiCitationDisplay', 'uiZoomSpeed', 'cfgUseFullText', 'cfgUseWeb', 'cfgFollowUpDirect']
    .forEach((id) => document.getElementById(id)?.addEventListener('input', applyUiSettingsFromControls));
  [...Object.values(GLASS_CONTROLS).map(({ id }) => id), 'uiMotion']
    .forEach((id) => document.getElementById(id)?.addEventListener('input', applyGlassSettingsFromControls));
  $('#resetAppearanceEffects')?.addEventListener('click', resetAppearanceEffects);
  $('#uiGlassCardMode')?.addEventListener('change', changeCardMaterial);
  // 「会话」分类：四项都只影响本机行为，切换/勾选立刻生效。
  $('#settScopeMode')?.addEventListener('change', () => applySessionScopeMode($('#settScopeMode').value));
  $('#settAiTitle')?.addEventListener('change', () => {
    const on = !!$('#settAiTitle').checked;
    setAiTitleEnabled(on);
    updateSessionSettingHints();
    if (on) scheduleSessionTitle();
    toast(on ? tr("已开启 AI 自动标题") : tr("已关闭 AI 自动标题，标题沿用首条问题"), 'ok', 2400);
  });
  $('#settOnEnter')?.addEventListener('change', () => {
    sessionsSetEnterMode($('#settOnEnter').value);
    updateSessionSettingHints();
  });
  $('#settHistoryMode')?.addEventListener('change', () => {
    sessionsSetHistoryMode($('#settHistoryMode').value);
    updateSessionSettingHints();
  });
  $('#resetSettings').onclick = () => resetSettings();

  $('#saveSettings').onclick = async () => {
    if (settingsOperation) return;
    if (codexSettings?.hasDraft()) {
      settingsOperation = true;
      try { await codexSettings.saveDraft(); }
      catch (error) { toast(errText(error), 'err', 4500); return; }
      finally { settingsOperation = false; }
    }
    const key = $('#cfgApiKey').value.trim();
    const model = $('#cfgModel').value.trim();
    const visionModel = $('#cfgVisionModel').value.trim();
    const longTermMemory = $('#cfgLongTermMemory').value.slice(0, 4000);
    const baseURL = $('#cfgBaseURL').value.trim();
    const saveModel = modelDraftDirty() || (document.querySelector('.settings-box')?.dataset.settingsPane === 'model' && settingsProfileId !== Settings.data.activeProfile);
    const patch = {};
    if (longTermMemory !== (Settings.data.longTermMemory || '')) patch.longTermMemory = longTermMemory;
    if (!saveModel && !Object.keys(patch).length) { closeSettings(); return; }
    if (saveModel) {
      if (!model || !baseURL) {
        settingsStatus(tr("请填写模型名和接口地址。"), 'err');
        showSettingsPane('model');
        $(!baseURL ? '#cfgBaseURL' : '#cfgModel').focus();
        return;
      }
      try {
        const url = new URL(baseURL);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error();
      } catch {
        settingsStatus(tr("请输入有效的 http 或 https 接口地址；密钥请填在 API Key 中。"), 'err');
        showSettingsPane('model');
        $('#cfgBaseURL').focus();
        return;
      }
      Object.assign(patch, { profileAction: settingsProfileId ? 'save' : 'create', profileId: settingsProfileId,
        profileName: $('#cfgProfileName').value.trim(), model, visionModel, baseURL, ...(key ? { apiKey: key } : {}) });
    }
    settingsOperation = 'save';
    updateModelControls();
    settingsStatus(tr("正在保存…"));
    try {
      await Settings.save(patch);
      fillSettings();
      checkConfigWarning();
      settingsStatus(tr("设置已保存。"), 'ok');
      if (saveModel && !$('#settingsModal').classList.contains('hidden')) {
        settingsOperation = '';
        await $('#testModel').onclick();
      }
    } catch (e) {
      settingsStatus(e.message, 'err');
    } finally { settingsOperation = ''; updateModelControls(); }
  };
}

async function openModelKeySettings() {
  if ($('#settingsModal').classList.contains('hidden')) await openSettings();
  showSettingsPane('model');
  setTimeout(() => {
    if ($('#settingsModal').classList.contains('hidden') || $('#settingsPaneModel').classList.contains('hidden')) return;
    $('#cfgApiKey').scrollIntoView({ block: 'center' });
    $('#cfgApiKey').focus({ preventScroll: true });
  }, 80);
}

async function openMemorySettings() {
  if ($('#settingsModal').classList.contains('hidden')) await openSettings();
  showSettingsPane('memory');
  $('#settingsNavMemory')?.focus({ preventScroll: true });
}

function checkConfigWarning() {
  const warn = $('#welcomeWarn');
  if (!warn) return;
  const need = !Settings.data.hasApiKey && !/127\.0\.0\.1|localhost/.test(Settings.data.baseURL || '');
  warn.classList.toggle('hidden', !need);
  if (need) {
    warn.replaceChildren(
      el('span', { text: tr("已可以阅读 PDF。连接模型后，可使用翻译和问答。") }),
      el('button', { type: 'button', class: 'welcome-action', text: tr("连接模型"), onclick: async () => {
        await openSettings(); showSettingsPane('model');
      } }));
  }
}


function initShortcuts() {
  document.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable;
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'm') {
      e.preventDefault();
      void openMemorySettings();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k'
      && !document.body.matches('.reading, .agent-full') && !e.defaultPrevented
      && ![...document.querySelectorAll('[role="dialog"], [aria-modal="true"], dialog[open]')].some(dialog => dialog.getClientRects().length)) {
      e.preventDefault();
      const input = $('#homeSearch');
      input.focus();
      input.select();
      return;
    }

    if (e.key === 'Escape') {
      if (document.body.classList.contains('reading-capture-active')) { e.preventDefault(); state.stopRegion?.(); return; }
      if (!$('#settingsModal').classList.contains('hidden')) { closeSettings(); return; }
      if (!$('#noteBox').classList.contains('hidden')) { saveNoteBox(); return; }
      if (immersiveReading?.active) {
        e.preventDefault();
        if (!$('#translationCard').classList.contains('hidden')) hideTranslationCard();
        else if (document.body.classList.contains('immersive-chat-open')) immersiveReading.showChat(false);
        else void immersiveReading.setActive(false);
        return;
      }
      // 工具弹层关闭后，Esc 退出当前阅读模式；引用高亮仍由正文点击取消。
      if (fullscreenActive()) { e.preventDefault(); toggleFullscreen(false); return; }
      if (!$('#searchBar').classList.contains('hidden')) { $('#searchClose').click(); return; }
      if (state.abort || translationJobs.size) {
        abortStream('user', userStopScope());
        $('#composerHint').textContent = tr("正在停止…"); return;
      }
      // 引用高亮不随 Esc 取消：点正文任意处 / 再点同一个引用 / 翻页 / 换文档时清
      // Esc 是明确的「不要这个选区了」：连方块和记住的选区一起清掉
      if (state.selection || viewer?.getSelectionInfo()) { clearSelectionState(); viewer?.clearSelection(); return; }
      hideBubble();
      return;
    }
    // 全屏切换：F11（浏览器里也照常用；桌面壳走窗口 IPC）
    if (e.key === 'F11') { e.preventDefault(); if (immersiveReading?.active) void immersiveReading.setActive(false); else toggleFullscreen(); return; }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && ['=', '+', '-', '_', '0'].includes(e.key)) {
      e.preventDefault();
      const reset = e.key === '0', step = ['=', '+'].includes(e.key) ? 1 : -1;
      if (agentWorkspaceView === 'full') setAgentZoom(reset ? DEFAULT_UI_STYLE.agentZoom : (Number(uiStyle.agentZoom) || DEFAULT_UI_STYLE.agentZoom) + step * 10);
      else if (!document.body.classList.contains('reading')) setHomeZoom(reset ? DEFAULT_UI_STYLE.homeZoom : (Number(uiStyle.homeZoom) || DEFAULT_UI_STYLE.homeZoom) + step * 10);
      else setReadingFontSize(reset ? DEFAULT_UI_STYLE.fontSize : uiStyle.fontSize + step);
      return;
    }

    if (typing) return;

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); $('#searchBtn').click(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key === 'c') return;
    // 其余单键快捷键一律不能带修饰键，否则 Ctrl+A（全选）会被当成「问」真的发一次付费请求
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    const selected = selectionForAction();
    const hasSel = selected?.cleanText;
    if (e.key === 't' || e.key === 'T') { if (hasSel) { e.preventDefault(); doTranslate(selected); } return; }
    if (e.key === 'e' || e.key === 'E') { if (hasSel) { e.preventDefault(); doExplain(selected); } return; }
    if (e.key === 'q' || e.key === 'Q') { if (hasSel) { e.preventDefault(); addToChat(selected); } return; }
    if (e.key === 'r' || e.key === 'R') {
      e.preventDefault();
      // 在译文面板里按 R = 截图翻译；其它情况仍是「框选加进问答」
      state.startRegion?.(rightPanelInCol(1) === 'translate' ? 'translate' : 'chat');
      return;
    }
    if (e.key === '+' || e.key === '=') { viewer?.setScale(viewer.scale * 1.15); return; }
    if (e.key === '-' || e.key === '_') { viewer?.setScale(viewer.scale / 1.15); return; }
    if (e.key === '0') { viewer?.fitWidth(); return; }
    if (e.key === 'PageDown') { e.preventDefault(); viewer?.stepPage(1); return; }
    if (e.key === 'PageUp') { e.preventDefault(); viewer?.stepPage(-1); return; }
    if (e.key === 'Home') { e.preventDefault(); viewer?.goToPage(1); return; }
    if (e.key === 'End') { e.preventDefault(); viewer?.goToPage(viewer.numPages); return; }
  });

  // Ctrl/⌘ + 划选 = 拼接上一次选区。
  // 只在这里打标记，真正的合并交给 onSelectionChanged 做 ——
  // 否则 10ms 后那次回调会用新选区把合并结果覆盖掉。
  $('#viewer').addEventListener('mouseup', (e) => {
    state._pendingMerge = (e.ctrlKey || e.metaKey) && state.selection?.source !== 'right' ? state.selection : null;
  });
}


// 只有用户主动停止（fetch 被 abort）才算「已停止」；超时是 TimeoutError，必须显示成错误
const isAbort = (e) => e?.name === 'AbortError';
function errText(e) {
  const raw = String(e?.message || '').trim();
  if (!raw) return tr("暂时没有生成结果");
  // 空闲看门狗抛的是 TimeoutError + 中文说明（ai.js 的 stale()），
  // 必须放在最前面原样透出：否则会被下面的 /网络|fetch/ 规则抢先命中，
  // 用户看到的就成了「接口暂时不可用」，完全对不上「卡住 / 超时」这个事实。
  if (e?.name === 'TimeoutError' || /没有收到任何数据|没有返回数据|超时/.test(raw)) {
    return raw.length > 200 ? `${raw.slice(0, 197)}…` : raw;
  }
  if (/timeout|timed out|idle/i.test(raw)) return tr("等待模型回应超时，可以重试。");
  if (/HTTP 401|unauthorized|invalid api key/i.test(raw)) return tr("接口没有接受密钥，请检查设置后重试。");
  if (/HTTP 429|rate limit|too many/i.test(raw)) return tr("接口暂时繁忙，请稍后再试。");
  if (/HTTP 5\d\d|网络|fetch|failed to fetch/i.test(raw)) return tr("接口暂时不可用，请检查连接后重试。");
  return raw.length > 180 ? `${raw.slice(0, 177)}…` : raw;
}

async function copyText(text) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    toast(tr("已复制"), 'ok', 1100);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;opacity:0';
    document.body.append(ta);
    ta.select();
    try { document.execCommand('copy'); toast(tr("已复制"), 'ok', 1100); } catch { toast(tr("复制失败"), 'err'); }
    ta.remove();
  }
}

async function maybeReopenLast() {
  const url = new URL(location.href);
  const openName = url.searchParams.get('open');
  const openId = url.searchParams.get('document');
  if (openName || openId) {
    const found = state.papers.find((p) => openId ? p.docId === openId : p.name === openName || p.name.replace(/\.pdf$/i, '') === openName);
    if (found) {
      await openDoc({ name: found.name, url: found.url, docId: found.docId });
      return;
    }
    toast(tr("papers/ 里没有找到 {0}", openName), 'err', 4000);
  }

  // 停在首页。顺手清掉「上次那篇已经被删掉/移走」的陈旧标记（多标签 Welcome 路径共用）。
  cleanStaleLastDoc();
  if (startupPagePreference() === 'resume') {
    const last = state.papers.find(p => p.docId === serverState.lastDoc);
    if (last) { await openDoc(last); return; }
  }
  await showStartupPage();
}

/**
 * 清掉「上次那篇已经被删掉/移走」的陈旧标记（对应设计里的状态 5）。
 * B 线 P1：多标签模式不再走 maybeReopenLast，但这条清理必须照常执行，所以抽成函数。
 */
function cleanStaleLastDoc() {
  const stale = serverState.lastDoc
    && !state.papers.some((p) => p.docId === serverState.lastDoc || p.name === serverState.lastName);
  if (!stale) return;
  // Missing files are already excluded by recentDocs(). Keep their progress
  // so importing the same paper again can restore it, even after a failed save.
  serverState = { ...serverState, lastDoc: null, lastUrl: null, lastName: null };
  queueProgressSave(serverState).catch(() => { /* 下次启动重试清理指针，不删除阅读进度 */ });
}

function saveOnUnload(url, text) {
  try {
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: text,
      keepalive: true,
    }).catch(() => { /* 关页途中失败只能放弃 */ });
  } catch { /* 尽力而为 */ }
}

window.addEventListener('beforeunload', (event) => {
  if (isWindowClosed()) return;
  saveComposerDraft();
  const draftPending = hasUnsavedComposerDrafts();
  flushComposerDrafts().catch(() => {});
  const memoryPending = [...sessionMemoryWriteChains.values()].some(queue => queue.pending.length);
  if (memoryPending) flushSessionMemoryWrites().catch(() => {});
  if (draftPending || memoryPending) { event.preventDefault(); event.returnValue = ''; }
  // 不能只是 cancel：那样刚翻的那页进度就丢了。用 keepalive fetch 保证送达。
  saveProgress.cancel?.();
  persistSession.flush?.();
  for (const job of chatJobs.values()) {
    if (!job.discarded) saveOnUnload(`/api/session?${sessionQuery(job.scope, job.sid)}&merge=1`, chatJobPayload(job));
  }
  if (hasChatScope()) {
    try {
      // B 线 P3：unload 时分别保存全局问答与本文档译文（都走 keepalive）
      const both = buildSessionPayload();
      if (both) {
        if (!sessionsIsEntryMode() && sessionHasChatContent()) saveOnUnload(`/api/session?${sessionQuery(sessionScopeKey(), activeSidFor(state.doc?.docId || ''))}&merge=1`, both.chat);
        if (state.doc && both.translate) saveOnUnload(`/api/session?${sessionQuery(state.doc.docId, TRANSLATE_SID)}&merge=1`, both.translate);
      }
    } catch { /* unload fallback */ }
  }
  if (!state.doc || !viewer?.pdf || !document.body.classList.contains('reading') || agentWorkspaceView === 'full') return;
  try {
    const docs = { ...(serverState.docs || {}) };
    docs[state.doc.docId] = { page: viewer.current, scale: Number(viewer.scale.toFixed(3)), fit: !!viewer._fitMode, ts: Date.now(), name: state.doc.name };
    const payload = { ...serverState, docs, lastDoc: state.doc.docId, lastUrl: state.doc.url, lastName: state.doc.name };
    saveOnUnload('/api/state', JSON.stringify(payload));
  } catch { /* 尽力而为 */ }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushComposerDrafts().catch(() => {});
});

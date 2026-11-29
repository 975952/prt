import { t as tr } from './i18n.js';

/**
 * Codex-desktop-like activity timeline for one Codex answer.
 * Input is the runtime event list (progress / approval / reasoning / plan, see
 * integration/codex-runtime.js). Rendering is idempotent: every call rebuilds the
 * single `.codex-timeline` container placed before the answer body, keeping the
 * user's expanded/collapsed choices.
 */

const MAX_STEPS = 64;

function paperName(paperId) {
  if (typeof paperId !== 'string' || !paperId) return tr('论文');
  let title = null;
  try { title = globalThis.window?.__prtPaperTitle?.(paperId); } catch { /* fall back to the id */ }
  if (typeof title === 'string' && title.trim()) return title.trim().slice(0, 80);
  return paperId.length > 14 ? paperId.slice(0, 12) + '…' : paperId;
}
const text = (value, size = 60) => {
  const raw = typeof value === 'string' ? value.trim() : Array.isArray(value) ? value.filter(v => typeof v === 'string').join(', ') : '';
  return raw.length > size ? raw.slice(0, size) + '…' : raw;
};
const page = value => Number.isSafeInteger(value) && value > 0 ? value : null;
function pageRange(args) {
  const from = page(args.fromPage) ?? page(args.pdfPage);
  const to = page(args.toPage);
  if (!from) return '—';
  return to && to !== from ? `${from}–${to}` : String(from);
}

/** Human label of a prt tool call. Chinese source strings are translated through tr(). */
export function toolLabel(tool, args = {}) {
  const a = args && typeof args === 'object' ? args : {};
  const paper = () => paperName(a.paperId);
  switch (tool) {
    case 'prt_get_status': return tr('检查 prt 连接');
    case 'prt_get_context': return tr('查看阅读器状态');
    case 'prt_list_papers': return a.folder ? tr('列出「{0}」中的论文', text(a.folder)) : tr('列出书架中的论文');
    case 'prt_search_papers': return tr('搜索论文「{0}」', text(a.query));
    case 'prt_get_paper': return tr('查看《{0}》的信息', paper());
    case 'prt_read_page_text': return tr('读取《{0}》第 {1} 页', paper(), pageRange(a));
    case 'prt_read_pages': return tr('读取《{0}》第 {1} 页', paper(), pageRange(a));
    case 'prt_render_page_image': return tr('查看《{0}》第 {1} 页的页面图像', paper(), pageRange(a));
    case 'prt_resolve_evidence': return tr('核对引用证据');
    case 'prt_open_paper': return tr('在阅读器中打开《{0}》', paper());
    case 'prt_navigate': return tr('跳转到《{0}》第 {1} 页', paper(), pageRange(a));
    case 'prt_locate_quote': return tr('在《{0}》第 {1} 页定位原文', paper(), pageRange(a));
    case 'prt_list_notes': return tr('查看《{0}》的笔记', paper());
    case 'prt_create_note': return tr('为《{0}》添加笔记', paper());
    case 'prt_update_note': return tr('修改《{0}》的笔记', paper());
    case 'prt_delete_note': return tr('删除《{0}》的笔记', paper());
    case 'prt_list_annotations': return tr('查看《{0}》的批注', paper());
    case 'prt_create_annotation': return tr('为《{0}》添加批注', paper());
    case 'prt_update_annotation': return tr('修改《{0}》的批注', paper());
    case 'prt_delete_annotation': return tr('删除《{0}》的批注', paper());
    case 'prt_plan_library_change': return tr('准备书架变更');
    case 'prt_apply_library_change': return tr('应用已确认的书架变更');
    case 'prt_get_operation': return tr('查询操作结果');
    case 'prt_undo_operation': return tr('撤销一次操作');
    case 'prt_get_job': return tr('查询 PDF 任务');
    case 'prt_cancel_job': return tr('取消 PDF 任务');
    case 'web_search':
    case 'prt_search_web': return tr('联网搜索「{0}」', text(a.query));
    case 'prt_discover_papers': return tr('查找论文「{0}」', text(a.query));
    case 'prt_search_library_text': return tr('在书架全文中搜索「{0}」', text(a.query));
    case 'prt_search_in_paper': return tr('在《{0}》中搜索「{1}」', paper(), text(a.query));
    case 'prt_get_outline': return tr('查看《{0}》的目录', paper());
    case 'prt_get_selection': return tr('读取当前选中的文字');
    case 'prt_read_memory': return tr('回顾学习记录「{0}」', text(a.topic));
    case 'prt_list_folders': return tr('列出文件夹');
    case 'prt_create_folder': return tr('新建文件夹「{0}」', text(a.path));
    case 'prt_move_paper': return tr('将《{0}》移到「{1}」', paper(), text(a.folder));
    default: return tr('调用工具 {0}', typeof tool === 'string' ? tool : '—');
  }
}

function duration(ms) {
  const seconds = Math.max(1, Math.round(ms / 1000));
  return seconds < 60 ? tr('{0} 秒', seconds) : tr('{0} 分 {1} 秒', Math.floor(seconds / 60), seconds % 60);
}

/** Merge started/completed progress events into steps; keep the latest reasoning per item and the latest plan. */
export function timelineModel(events = []) {
  const steps = [];
  const byItem = new Map();
  const reasoning = new Map();
  let plan = null, approvals = 0, recovered = false, first = null, last = null;
  for (const event of Array.isArray(events) ? events : []) {
    if (!event || typeof event !== 'object') continue;
    if (Number.isFinite(event.at)) { first ??= event.at; last = event.at; }
    const data = event.data || {};
    if (event.type === 'reasoning' && typeof data.text === 'string') {
      reasoning.set(data.itemId || 'reasoning', { itemId: data.itemId || 'reasoning', text: data.text, seq: event.seq });
    } else if (event.type === 'plan' && Array.isArray(data.steps)) plan = data.steps;
    else if (event.type === 'approval') approvals++;
    else if (event.type === 'thread_recovered' && event.reason === 'active_writer') recovered = true;
    else if (event.type === 'progress') {
      let step = data.itemId ? byItem.get(data.itemId) : null;
      if (!step && !data.itemId && data.status !== 'running') {
        step = steps.find(item => !item.itemId && item.tool === data.tool && item.status === 'running');
      }
      if (!step) {
        if (steps.length >= MAX_STEPS) continue;
        step = { itemId: data.itemId || null, tool: data.tool, seq: event.seq, startedAt: event.at };
        steps.push(step);
        if (data.itemId) byItem.set(data.itemId, step);
      }
      Object.assign(step, { status: data.status || 'running', endedAt: event.at,
        args: data.args || step.args || {}, summary: data.summary || step.summary || null,
        receipt: data.receipt || step.receipt || null, error: data.error || null });
    }
  }
  return { steps, reasoning: [...reasoning.values()], plan, approvals, recovered, elapsed: first !== null && last !== null ? last - first : 0 };
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children) if (child) node.append(child);
  return node;
}

function stepPages(step) {
  const pages = Array.isArray(step.summary?.pages) ? step.summary.pages.filter(item => item?.paperId && page(item.pdfPage)) : [];
  if (pages.length || !['prt_read_page_text', 'prt_read_pages', 'prt_render_page_image', 'prt_navigate', 'prt_locate_quote', 'prt_open_paper'].includes(step.tool)) return pages;
  const at = page(step.args?.pdfPage) ?? page(step.args?.fromPage) ?? page(step.receipt?.pdfPage);
  const paperId = step.args?.paperId || step.receipt?.paperId;
  return at && paperId ? [{ paperId, pdfPage: at }] : [];
}

function stepDetail(step) {
  if (step.status === 'failed') return step.error ? tr('失败：{0}', String(step.error).slice(0, 120)) : tr('失败');
  const summary = step.summary || {};
  const parts = [];
  if (Array.isArray(summary.sources)) parts.push(tr('来源 {0} 个', summary.sources.length));
  else if (Number.isSafeInteger(summary.count) && step.tool !== 'prt_read_pages') parts.push(tr('结果 {0} 条', summary.count));
  if (summary.textStatus === 'no_text') parts.push(tr('无文字层'));
  if (summary.truncated === true) parts.push(tr('已截断'));
  return parts.join(' · ');
}

function openPage(paperId, pdfPage) {
  document.dispatchEvent(new CustomEvent('prt:open-paper-page', { detail: { paperId, pdfPage } }));
}

function stepRow(step) {
  const status = step.status === 'completed' ? 'done' : step.status === 'failed' ? 'failed' : 'running';
  const label = toolLabel(step.tool, step.args);
  const detail = status === 'running' ? '' : stepDetail(step);
  const row = el('li', { class: `codex-step is-${status}`, dataset: { tool: step.tool || '', status } },
    el('span', { class: 'codex-step-icon', 'aria-hidden': 'true', text: status === 'done' ? '✓' : status === 'failed' ? '✗' : '' }),
    el('span', { class: 'codex-step-label', text: status === 'running' ? tr('正在{0}…', label) : label, title: label }),
    detail ? el('span', { class: 'codex-step-detail', text: detail }) : null);
  const pages = status === 'done' ? stepPages(step).slice(0, 6) : [];
  if (pages.length) {
    const links = el('span', { class: 'codex-step-pages' });
    for (const item of pages) {
      links.append(el('button', { type: 'button', class: 'codex-step-page', text: tr('第{0}页', item.pdfPage),
        title: tr('打开《{0}》第 {1} 页', paperName(item.paperId), item.pdfPage),
        onclick: event => { event.preventDefault(); event.stopPropagation(); openPage(item.paperId, item.pdfPage); } }));
    }
    row.append(links);
  }
  if (Array.isArray(step.summary?.sources) && step.summary.sources.length) {
    const sources = el('span', { class: 'codex-step-sources' });
    for (const source of step.summary.sources.slice(0, 4)) {
      let host = source.url;
      try { host = new URL(source.url).hostname.replace(/^www\./, ''); } catch { /* keep the url */ }
      sources.append(el('a', { class: 'codex-step-source', href: source.url, target: '_blank', rel: 'noopener noreferrer',
        title: source.title || source.url, text: host }));
    }
    row.append(sources);
  }
  return row;
}

function reasoningRow(item, open) {
  // Reasoning summaries are short markdown; show them as plain text without emphasis markers.
  const plain = item.text.replace(/\*\*(.+?)\*\*/g, '$1');
  const lines = plain.split(/\n+/).map(line => line.trim()).filter(Boolean);
  const heading = lines[0] || '';
  const details = el('details', { class: 'codex-reasoning', dataset: { item: item.itemId }, open: open || null },
    el('summary', {}, el('span', { class: 'codex-reasoning-label', text: tr('思考') }),
      heading ? el('span', { class: 'codex-reasoning-head', text: heading.slice(0, 120) }) : null),
    el('div', { class: 'codex-reasoning-text', text: plain }));
  return el('li', { class: 'codex-step is-reasoning' }, details);
}

function planBlock(plan) {
  const list = el('ol', { class: 'codex-plan-steps' });
  for (const step of plan.slice(0, 20)) {
    const status = step.status === 'completed' ? 'completed' : step.status === 'inProgress' ? 'active' : 'pending';
    list.append(el('li', { class: `codex-plan-step is-${status}` },
      el('span', { class: 'codex-plan-box', 'aria-hidden': 'true', text: status === 'completed' ? '✓' : '' }),
      el('span', { class: 'codex-plan-text', text: String(step.step || '') })));
  }
  const done = plan.filter(step => step.status === 'completed').length;
  return el('div', { class: 'codex-plan' },
    el('div', { class: 'codex-plan-title', text: tr('计划 {0}/{1}', done, plan.length) }), list);
}

/**
 * @param {Element} entryRoot  answer `.msg` element
 * @param {Array} events       runtime events
 * @param {{running?: boolean}} options
 */
export function renderCodexTimeline(entryRoot, events, { running = false, waitLabel = '' } = {}) {
  if (!entryRoot) return null;
  const model = timelineModel(events);
  let box = entryRoot.querySelector(':scope > .codex-timeline');
  const empty = !model.steps.length && !model.reasoning.length && !model.plan && !model.approvals;
  if (empty && !running && !model.recovered) { box?.remove(); return null; }
  if (!box) {
    box = el('div', { class: 'codex-timeline' });
    const body = entryRoot.querySelector(':scope > .text');
    if (body) body.before(box); else entryRoot.append(box);
  }
  const openReasoning = new Set([...box.querySelectorAll('details.codex-reasoning[open]')].map(node => node.dataset.item));
  const expanded = box.dataset.expanded === 'true';
  box.replaceChildren();
  box.dataset.running = running ? 'true' : 'false';
  box.setAttribute('aria-live', running ? 'polite' : 'off');
  if (model.recovered) {
    box.append(el('p', { class: 'codex-task-status', text: tr('原会话正在使用，Codex 已从其聊天记录继续。') }));
    if (empty && !running) return box;
  }

  const list = el('ol', { class: 'codex-steps' });
  // Reasoning sits before the first tool step it preceded, ordered by seq.
  const rows = [...model.steps.map(step => ({ seq: step.seq ?? 0, node: () => stepRow(step) })),
    ...model.reasoning.map(item => ({ seq: item.seq ?? 0, node: () => reasoningRow(item, openReasoning.has(item.itemId)) }))]
    .sort((a, b) => a.seq - b.seq);
  for (const row of rows) list.append(row.node());
  if (model.approvals) list.append(el('li', { class: 'codex-step is-failed' },
    el('span', { class: 'codex-step-icon', 'aria-hidden': 'true', text: '✗' }),
    el('span', { class: 'codex-step-label', text: tr('需要确认的操作已拒绝，可在设置中查看') })));

  if (running) {
    const current = [...model.steps].reverse().find(step => step.status === 'running');
    if (!current) {
      list.append(el('li', { class: 'codex-step is-running is-idle' },
        el('span', { class: 'codex-step-icon', 'aria-hidden': 'true' }),
        el('span', { class: 'codex-step-label', text: waitLabel || tr('正在思考…') })));
    }
    if (model.plan) box.append(planBlock(model.plan));
    box.append(list);
    return box;
  }

  const count = model.steps.length;
  const time = model.elapsed > 0 ? duration(model.elapsed) : '';
  const label = count ? (time ? tr('已执行 {0} 步 · 用时 {1}', count, time) : tr('已执行 {0} 步', count))
    : time ? tr('已思考 · 用时 {0}', time) : tr('已思考');
  const failed = model.steps.filter(step => step.status === 'failed').length;
  const toggle = el('button', { type: 'button', class: 'codex-timeline-toggle', 'aria-expanded': expanded ? 'true' : 'false',
    onclick: () => {
      const next = box.dataset.expanded !== 'true';
      box.dataset.expanded = next ? 'true' : 'false';
      toggle.setAttribute('aria-expanded', next ? 'true' : 'false');
    } },
  el('span', { class: 'codex-timeline-chevron', 'aria-hidden': 'true' }),
  el('span', { class: 'codex-timeline-summary', text: label }),
  failed ? el('span', { class: 'codex-timeline-failed', text: tr('{0} 步失败', failed) }) : null);
  box.dataset.expanded = expanded ? 'true' : 'false';
  const panel = el('div', { class: 'codex-timeline-body' });
  if (model.plan) panel.append(planBlock(model.plan));
  panel.append(list);
  box.append(toggle, panel);
  return box;
}

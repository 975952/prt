/**
 * 正文里 PDF 自带链接与图片的点击行为（与 app.js 之间只隔几个回调）：
 * - 文内链接（目录 / 图表引用 / 作者年份式引用）：跳到目标位置，并出现一个临时的「返回」按钮；
 *   Alt+← 随时回到跳转前的位置（复用 app.js 的阅读位置历史）。
 * - 外链：只放行 http(s) / mailto，交给系统浏览器 / 邮件程序。
 * - 图片：单击（没拖选、原先也没有选区）→ 把这块区域高清渲染后用看大图打开。
 * - 问答回答里的图片：同一个看大图。
 *
 * 和 [n] 热点一样，判命中全靠坐标（viewer.linkAt / figureAt），热点本身不吃鼠标事件，
 * 所以拖选文字的手感完全不变。
 */
import { t as tr } from './i18n.js';
import { openImageViewer, imageViewerOpen } from './image-viewer.js';

const BACK_VISIBLE_MS = 8000;
const CLICK_DELAY_MS = 260;   // 等一下看是不是双击（双击是选词，不该跳走）

export function createPdfLinkActions({
  getViewer, jumpToDest, goBack, canGoBack, openExternal, toast = () => {}, backHost, hasSelection = () => false,
} = {}) {
  let timer = 0;
  let downHadSelection = false;
  let backButton = null;
  let backTimer = 0;

  const cancel = () => { if (timer) clearTimeout(timer); timer = 0; };
  const selectionText = () => {
    try { const sel = window.getSelection?.(); return sel && !sel.isCollapsed ? String(sel).trim() : ''; } catch { return ''; }
  };

  function hideBack() {
    if (backTimer) clearTimeout(backTimer);
    backTimer = 0;
    backButton?.classList.add('hidden');
  }

  function showBack() {
    const host = backHost?.();
    if (!host || !canGoBack()) return;
    if (!backButton || !backButton.isConnected) {
      backButton = document.createElement('button');
      backButton.type = 'button';
      backButton.className = 'link-back hidden';
      backButton.textContent = `← ${tr("返回")}`;
      backButton.title = tr("返回跳转前的位置（Alt+←）");
      backButton.setAttribute('aria-label', tr("返回跳转前的位置（Alt+←）"));
      backButton.addEventListener('click', () => { void back(); });
      host.append(backButton);
    }
    backButton.classList.remove('hidden');
    if (backTimer) clearTimeout(backTimer);
    backTimer = setTimeout(hideBack, BACK_VISIBLE_MS);
  }

  async function back() {
    hideBack();
    if (!canGoBack()) return false;
    await goBack();
    return true;
  }

  async function follow(link) {
    const viewer = getViewer();
    const target = await viewer?.resolveLinkTarget?.(link);
    if (!target) { toast(tr("这个链接指向的位置在文档里找不到"), 'err', 2600); return; }
    if (target.kind === 'external') {
      if (!openExternal(target.url)) toast(tr("这个链接不能在应用外打开"), 'err', 2600);
      return;
    }
    if (target.kind === 'back') { await back(); return; }
    await jumpToDest({ page: target.page, top: target.top });
    showBack();
  }

  async function openFigure(hit) {
    const viewer = getViewer();
    if (!viewer?.captureRegion) return;
    try {
      const canvas = await viewer.captureRegion(hit.page, hit.rect);
      if (viewer !== getViewer()) return;   // 等渲染期间换了文档
      openImageViewer({ canvas, title: tr("第 {0} 页的图片", hit.page) });
    } catch (error) {
      toast(tr("图片渲染失败：{0}", error?.message || error), 'err', 3000);
    }
  }

  /**
   * 正文 mouseup（已确认是点击、不是拖选）时调用。
   * 返回 true 表示点在链接上，调用方不要再按「点空白」处理。
   */
  function handleClick(e) {
    cancel();
    if (e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return false;
    if (!e.target?.closest?.('#viewer') || document.body.classList.contains('reading-capture-active')) return false;
    const viewer = getViewer();
    const detail = e.detail || 1;
    if (detail >= 2) return false;   // 双击 / 三击是在选词选段
    const link = viewer?.linkAt?.(e.clientX, e.clientY);
    if (link) {
      timer = setTimeout(() => { timer = 0; void follow(link.link); }, CLICK_DELAY_MS);
      return true;
    }
    if (downHadSelection) return false;   // 这一下只是把原来的选区点掉
    const figure = viewer?.figureAt?.(e.clientX, e.clientY);
    if (figure) {
      timer = setTimeout(() => {
        timer = 0;
        if (!selectionText()) void openFigure(figure);
      }, CLICK_DELAY_MS);
    }
    return false;
  }

  document.addEventListener('mousedown', (e) => {
    // 浏览器选区之外还有「画出来的选区」（缩放 / 滚动后浏览器选区已经没了，方块还在）
    if (e.button === 0) downHadSelection = !!selectionText() || !!hasSelection();
  }, true);
  document.addEventListener('dblclick', cancel);

  // Alt+←：回到跳转前的位置（和浏览器「后退」一个手势）
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) return;
    if (imageViewerOpen() || !document.body.classList.contains('reading') || !canGoBack()) return;
    e.preventDefault();
    void back();
  });

  // 回答 / 附件里的图片：点开看大图（捕获阶段拦，抢在缩略图自己的 onclick 之前）
  document.addEventListener('click', (e) => {
    if (e.button !== 0 || e.defaultPrevented) return;
    const img = e.target?.closest?.('.msg :is(.text, .shots) img, #attachRow .attach img');
    if (!img || img.closest('a[href], button')) return;
    const src = img.currentSrc || img.src;
    if (!src) return;
    e.preventDefault();
    e.stopPropagation();
    openImageViewer({ src, title: img.alt || tr("查看图片") });
  }, true);

  return { handleClick, cancel, back, showBack, hideBack };
}

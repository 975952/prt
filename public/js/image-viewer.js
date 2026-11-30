/**
 * 看大图：零依赖的全屏图片查看器（滚轮 / 双指缩放、拖动平移、双击切换「适应窗口 ↔ 100%」）。
 *
 * 为什么不引第三方库：项目是零依赖的，panzoom / PhotoSwipe 之类都要再 vendor 一份
 * 构建产物（新文件还得重编 exe），而这里只要「缩放 + 平移 + 焦点陷阱」这点功能。
 *
 * 用法：openImageViewer({ canvas | src, title })，Esc / 点背景 / 点关闭都能关掉。
 */
import { t as tr } from './i18n.js';
import { clamp } from './util.js';

export const MIN_SCALE = 0.1;
export const MAX_SCALE = 12;

/** 让图片完整落在视口里的比例（图比视口小也不放大） */
export function fitScale(image, view) {
  const iw = Number(image?.width) || 0;
  const ih = Number(image?.height) || 0;
  const vw = Number(view?.width) || 0;
  const vh = Number(view?.height) || 0;
  if (!(iw > 0 && ih > 0 && vw > 0 && vh > 0)) return 1;
  return clamp(Math.min(vw / iw, vh / ih, 1), MIN_SCALE, MAX_SCALE);
}

/** 滚轮一格 / 双指一步之后的比例 */
export function zoomStep(scale, delta, { speed = 0.0022 } = {}) {
  return clamp((Number(scale) || 1) * Math.exp(-(Number(delta) || 0) * speed), MIN_SCALE, MAX_SCALE);
}

/**
 * 平移范围：图片比视口大时允许拖到边缘，比视口小时锁在中间。
 * 返回夹紧后的位移（以视口中心为原点的 CSS 像素）。
 */
export function clampPan(offset, image, view, scale) {
  const iw = (Number(image?.width) || 0) * (Number(scale) || 1);
  const ih = (Number(image?.height) || 0) * (Number(scale) || 1);
  const vw = Number(view?.width) || 0;
  const vh = Number(view?.height) || 0;
  const limitX = Math.max(0, (iw - vw) / 2);
  const limitY = Math.max(0, (ih - vh) / 2);
  return {
    x: clamp(Number(offset?.x) || 0, -limitX, limitX),
    y: clamp(Number(offset?.y) || 0, -limitY, limitY),
  };
}

/** 以某个点为锚缩放后的新位移（锚点下的像素保持不动） */
export function zoomAbout(offset, scale, next, point, view) {
  const cx = (Number(view?.width) || 0) / 2;
  const cy = (Number(view?.height) || 0) / 2;
  const px = (Number.isFinite(point?.x) ? point.x : cx) - cx;
  const py = (Number.isFinite(point?.y) ? point.y : cy) - cy;
  const k = next / (Number(scale) || 1);
  return { x: px - (px - (Number(offset?.x) || 0)) * k, y: py - (py - (Number(offset?.y) || 0)) * k };
}

let active = null;

/** 当前是否打开着看大图（快捷键 / Esc 分流用） */
export const imageViewerOpen = () => !!active;

export function closeImageViewer() {
  if (!active) return false;
  const { root, restoreFocus, onKey, onResize } = active;
  active = null;
  document.removeEventListener('keydown', onKey, true);
  window.removeEventListener('resize', onResize);
  root.remove();
  document.body.classList.remove('image-viewer-open');
  try { restoreFocus?.focus?.({ preventScroll: true }); } catch { /* 原来的焦点没了就算了 */ }
  return true;
}

/**
 * @param {{canvas?:HTMLCanvasElement, src?:string, title?:string}} source
 */
export function openImageViewer(source = {}) {
  closeImageViewer();
  const root = document.createElement('div');
  root.className = 'image-viewer';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-label', source.title || tr("查看图片"));
  root.tabIndex = -1;

  const stage = document.createElement('div');
  stage.className = 'image-viewer-stage';
  const media = source.canvas || document.createElement('img');
  if (!source.canvas) {
    media.alt = source.title || tr("查看图片");
    media.decoding = 'async';
    media.src = source.src || '';
  }
  media.classList.add('image-viewer-media');
  media.draggable = false;
  stage.append(media);

  const bar = document.createElement('div');
  bar.className = 'image-viewer-bar';
  const label = document.createElement('span');
  label.className = 'image-viewer-title';
  label.textContent = source.title || tr("查看图片");
  const hint = document.createElement('span');
  hint.className = 'image-viewer-hint';
  hint.textContent = tr("滚轮缩放 · 拖动平移 · 双击切换原始大小 · Esc 关闭");
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'image-viewer-close';
  close.title = tr("关闭");
  close.setAttribute('aria-label', tr("关闭"));
  close.textContent = '✕';
  bar.append(label, hint, close);
  root.append(bar, stage);

  const state = { scale: 1, fit: 1, offset: { x: 0, y: 0 }, natural: { width: 0, height: 0 } };
  const view = () => ({ width: stage.clientWidth, height: stage.clientHeight });
  const paint = () => {
    state.offset = clampPan(state.offset, state.natural, view(), state.scale);
    media.style.transform = `translate(calc(-50% + ${state.offset.x}px), calc(-50% + ${state.offset.y}px)) scale(${state.scale})`;
    root.dataset.zoom = String(Math.round(state.scale * 100));
  };
  const measure = ({ keepScale = false } = {}) => {
    state.natural = {
      width: source.canvas ? media.width : media.naturalWidth || media.width,
      height: source.canvas ? media.height : media.naturalHeight || media.height,
    };
    media.style.width = `${state.natural.width}px`;
    media.style.height = `${state.natural.height}px`;
    state.fit = fitScale(state.natural, view());
    if (!keepScale) { state.scale = state.fit; state.offset = { x: 0, y: 0 }; }
    paint();
  };
  const zoomTo = (next, point) => {
    const target = clamp(next, Math.min(MIN_SCALE, state.fit), MAX_SCALE);
    state.offset = zoomAbout(state.offset, state.scale, target, point, view());
    state.scale = target;
    paint();
  };

  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    const pixels = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? view().height : 1);
    const box = stage.getBoundingClientRect();
    zoomTo(zoomStep(state.scale, pixels), { x: e.clientX - box.left, y: e.clientY - box.top });
  }, { passive: false });

  /* 拖动平移 + 触摸双指缩放：都走 pointer events，鼠标 / 触摸 / 笔一套代码 */
  const points = new Map();
  let drag = null;
  let pinch = null;
  stage.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    points.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { stage.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    if (points.size === 1) {
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
    } else if (points.size === 2) {
      const [a, b] = [...points.values()];
      pinch = { distance: Math.hypot(a.x - b.x, a.y - b.y) || 1, scale: state.scale };
      drag = null;
    }
  });
  stage.addEventListener('pointermove', (e) => {
    if (!points.has(e.pointerId)) return;
    points.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && points.size >= 2) {
      const [a, b] = [...points.values()];
      const distance = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const box = stage.getBoundingClientRect();
      zoomTo(pinch.scale * (distance / pinch.distance), {
        x: (a.x + b.x) / 2 - box.left, y: (a.y + b.y) / 2 - box.top,
      });
      return;
    }
    if (!drag || drag.id !== e.pointerId) return;
    state.offset = { x: state.offset.x + (e.clientX - drag.x), y: state.offset.y + (e.clientY - drag.y) };
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 2) drag.moved = true;
    drag.x = e.clientX;
    drag.y = e.clientY;
    root.classList.add('panning');
    paint();
  });
  let lastTap = null;
  let suppressClick = false;
  const endPointer = (e) => {
    points.delete(e.pointerId);
    if (points.size < 2) pinch = null;
    if (drag?.id === e.pointerId) {
      suppressClick = drag.moved;
      // 触屏双击：浏览器不一定发 dblclick（touch-action: none），自己认一下「两次轻点」
      if (e.type === 'pointerup' && e.pointerType !== 'mouse' && !drag.moved) {
        const now = performance.now();
        if (lastTap && now - lastTap.at < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) {
          lastTap = null;
          toggleZoom(e);
        } else lastTap = { at: now, x: e.clientX, y: e.clientY };
      }
      drag = null;
    }
    root.classList.remove('panning');
  };
  stage.addEventListener('pointerup', endPointer);
  stage.addEventListener('pointercancel', endPointer);

  // 双击：适应窗口 ↔ 100%（原图已经比窗口小、适应窗口就是 100% 时放大到 2 倍）
  function toggleZoom(e) {
    const box = stage.getBoundingClientRect();
    const point = { x: e.clientX - box.left, y: e.clientY - box.top };
    if (Math.abs(state.scale - state.fit) < 0.01) zoomTo(Math.abs(state.fit - 1) < 0.01 ? 2 : 1, point);
    else { state.scale = state.fit; state.offset = { x: 0, y: 0 }; paint(); }
  }
  stage.addEventListener('dblclick', (e) => {
    e.preventDefault();
    if (e.sourceCapabilities?.firesTouchEvents) return;   // 触屏已在 pointerup 里处理
    toggleZoom(e);
  });

  // 点背景（不是图片本身）关掉；拖动后松手不算点击
  stage.addEventListener('click', (e) => {
    if (suppressClick) { suppressClick = false; return; }
    if (e.target === stage) closeImageViewer();
  });
  close.addEventListener('click', () => closeImageViewer());

  /* 焦点陷阱：只有关闭按钮和舞台可聚焦，Tab 在两者之间循环 */
  const onKey = (e) => {
    if (!active) return;
    // 模态框：键盘只归看大图，不让 T / R / PageDown 之类落到底下的阅读器
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); closeImageViewer(); return; }
    if (e.key === 'Tab') {
      e.preventDefault();
      (document.activeElement === close ? root : close).focus({ preventScroll: true });
      return;
    }
    if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomTo(state.scale * 1.2); return; }
    if (e.key === '-' || e.key === '_') { e.preventDefault(); zoomTo(state.scale / 1.2); return; }
    if (e.key === '0') { e.preventDefault(); state.scale = state.fit; state.offset = { x: 0, y: 0 }; paint(); }
  };
  document.addEventListener('keydown', onKey, true);
  const onResize = () => {
    if (!active) return;
    const wasFit = Math.abs(state.scale - state.fit) < 0.01;
    measure({ keepScale: !wasFit });
  };
  window.addEventListener('resize', onResize);

  document.body.append(root);
  document.body.classList.add('image-viewer-open');
  active = { root, onKey, onResize, restoreFocus: document.activeElement, state };
  root.focus({ preventScroll: true });
  if (!source.canvas && !media.complete) media.addEventListener('load', () => { if (root.isConnected) measure(); }, { once: true });
  measure();
  return { close: closeImageViewer, state };
}

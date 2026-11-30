/**
 * Pure helpers for in-document PDF links and figure regions.
 *
 * Everything here works in PDF user space (the coordinate system of the page's
 * content stream and of annotation rects). pdfview.js converts the results to
 * page-local CSS pixels with the page viewport, so they follow zoom, rotation and
 * re-renders without being recomputed.
 */

const SAFE_PROTOCOLS = /^(?:https?:\/\/|mailto:)/i;

/** Only http(s) and mailto links may leave the app; anything else is ignored. */
export function safeLinkUrl(url) {
  const value = String(url || '').trim();
  if (!value || value.length > 2000 || !SAFE_PROTOCOLS.test(value)) return '';
  // Control characters and whitespace inside a URL are never legitimate here.
  if (/[\u0000-\u001f\u007f\s]/.test(value)) return '';
  try {
    const parsed = new URL(value);
    if (!/^(?:https?|mailto):$/.test(parsed.protocol)) return '';
    if (parsed.protocol === 'mailto:' ? !parsed.pathname : !parsed.hostname) return '';
  } catch { return ''; }
  return value;
}

function normalizeRect(rect) {
  if (!Array.isArray(rect) || rect.length < 4 || !rect.slice(0, 4).every(Number.isFinite)) return null;
  const [x1, y1, x2, y2] = rect;
  return [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
}

const NAMED_ACTIONS = new Set(['NextPage', 'PrevPage', 'FirstPage', 'LastPage', 'GoBack']);

/**
 * Reduce a pdf.js annotation to a link the viewer can follow, or null.
 * Internal targets keep the raw `dest` (named string or explicit array) so the
 * viewer can resolve it lazily against the open document.
 */
export function linkFromAnnotation(annotation) {
  if (!annotation || annotation.subtype !== 'Link') return null;
  const rect = normalizeRect(annotation.rect);
  if (!rect || rect[2] - rect[0] < 0.5 || rect[3] - rect[1] < 0.5) return null;
  const url = safeLinkUrl(annotation.url);
  if (url) return { rect, url };
  const dest = annotation.dest;
  if (typeof dest === 'string' && dest) return { rect, dest };
  if (Array.isArray(dest) && dest.length) return { rect, dest };
  if (NAMED_ACTIONS.has(annotation.action)) return { rect, action: annotation.action };
  return null;
}

/** Vertical position of an explicit destination in PDF user space (null = page top). */
export function destinationTop(dest) {
  if (!Array.isArray(dest)) return null;
  const kind = (dest[1] && typeof dest[1] === 'object' && dest[1].name)
    || (typeof dest[1] === 'string' ? dest[1] : '');
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  if (kind === 'XYZ') return num(dest[3]);
  if (kind === 'FitH' || kind === 'FitBH') return num(dest[2]);
  if (kind === 'FitR') return num(dest[5]);
  return null;
}

function multiply(m, n) {
  return [
    m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

function unitSquareBox(ctm) {
  const pts = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => [
    ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5],
  ]);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  return box.every(Number.isFinite) ? box : null;
}

const isMatrix = (m) => Array.isArray(m) && m.length >= 6 && m.slice(0, 6).every(Number.isFinite);

/**
 * Bounding boxes (PDF user space) of raster images painted by an operator list.
 * Tracks save/restore/transform and form XObject matrices. Vector-only figures
 * have no image operators and are not reported.
 */
export function imageBoxesFromOperatorList(opList, OPS) {
  const fnArray = opList?.fnArray || [];
  const argsArray = opList?.argsArray || [];
  if (!OPS || !fnArray.length) return [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack = [];
  const boxes = [];
  const push = (m) => { const b = unitSquareBox(m); if (b) boxes.push(b); };
  for (let k = 0; k < fnArray.length; k++) {
    const fn = fnArray[k];
    const args = argsArray[k];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    else if (fn === OPS.transform) { if (isMatrix(args)) ctm = multiply(ctm, args); }
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push(ctm);
      if (isMatrix(args?.[0])) ctm = multiply(ctm, args[0]);
    } else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) push(ctm);
    else if (fn === OPS.paintImageXObjectRepeat) {
      const [, sx, sy, positions] = args || [];
      if (Number.isFinite(sx) && Number.isFinite(sy) && positions?.length) {
        for (let p = 0; p + 1 < positions.length; p += 2) push(multiply(ctm, [sx, 0, 0, sy, positions[p], positions[p + 1]]));
      }
    } else if (fn === OPS.paintInlineImageXObjectGroup) {
      for (const entry of args?.[1] || []) if (isMatrix(entry?.transform)) push(multiply(ctm, entry.transform));
    }
  }
  return boxes;
}

/**
 * Keep clickable figure boxes: merge touching tiles, drop tiny decorations
 * (logos, bullets) and page-sized backgrounds (scans), clip to the page.
 * `view` is the page's [x1, y1, x2, y2] in user space.
 */
export function figureBoxes(boxes, view, { minArea = 0.004, minSide = 0.03, maxArea = 0.85, gap = 0.004 } = {}) {
  const page = normalizeRect(view);
  if (!page) return [];
  const pw = page[2] - page[0];
  const ph = page[3] - page[1];
  if (!(pw > 0 && ph > 0)) return [];
  let list = (boxes || []).map(normalizeRect).filter(Boolean).map((b) => [
    Math.max(page[0], b[0]), Math.max(page[1], b[1]), Math.min(page[2], b[2]), Math.min(page[3], b[3]),
  ]).filter((b) => b[2] > b[0] && b[3] > b[1]
    // 整页底图（扫描件 / 背景）先剔掉，否则它会把页上所有图都并成一整块
    && ((b[2] - b[0]) * (b[3] - b[1])) / (pw * ph) <= maxArea);
  const gx = gap * pw;
  const gy = gap * ph;
  let merged = true;
  while (merged && list.length > 1) {
    merged = false;
    outer: for (let a = 0; a < list.length; a++) {
      for (let b = a + 1; b < list.length; b++) {
        const A = list[a], B = list[b];
        if (A[0] - gx <= B[2] && B[0] - gx <= A[2] && A[1] - gy <= B[3] && B[1] - gy <= A[3]) {
          list[a] = [Math.min(A[0], B[0]), Math.min(A[1], B[1]), Math.max(A[2], B[2]), Math.max(A[3], B[3])];
          list.splice(b, 1);
          merged = true;
          break outer;
        }
      }
    }
  }
  return list.filter((b) => {
    const w = (b[2] - b[0]) / pw;
    const h = (b[3] - b[1]) / ph;
    return w * h >= minArea && w * h <= maxArea && Math.min(w, h) >= minSide;
  });
}

/** Convert a user-space rect to an axis-aligned rect in viewport units. */
export function viewportBox(viewport, rect) {
  const r = normalizeRect(rect);
  if (!r || !viewport?.convertToViewportRectangle) return null;
  const v = viewport.convertToViewportRectangle(r);
  const box = { x: Math.min(v[0], v[2]), y: Math.min(v[1], v[3]), w: Math.abs(v[2] - v[0]), h: Math.abs(v[3] - v[1]) };
  return [box.x, box.y, box.w, box.h].every(Number.isFinite) ? box : null;
}

/** Offline checks for in-document PDF links, figure detection and the image viewer math.
 *  No browser, no user data, no bookshelf contents. */
import assert from 'node:assert/strict';
import {
  safeLinkUrl, linkFromAnnotation, destinationTop, imageBoxesFromOperatorList, figureBoxes, viewportBox,
} from '../public/js/pdf-links.js';

/* ── 外链白名单：只有 http(s) 和 mailto 能离开应用 ── */
assert.equal(safeLinkUrl('https://arxiv.org/abs/1706.03762'), 'https://arxiv.org/abs/1706.03762');
assert.equal(safeLinkUrl('  http://example.com/a?b=1&c=2 '), 'http://example.com/a?b=1&c=2');
assert.equal(safeLinkUrl('mailto:author@example.com?subject=Paper'), 'mailto:author@example.com?subject=Paper');
for (const bad of [
  'javascript:alert(1)', 'file:///C:/Windows/win.ini', 'data:text/html,<script>1</script>',
  'ftp://example.com/x', 'mailto:', 'https://', 'http://exa\nmple.com', '', null,
  `https://example.com/${'x'.repeat(2100)}`,
]) assert.equal(safeLinkUrl(bad), '', `rejected: ${bad}`);

/* ── 注释 → 链接 ── */
assert.deepEqual(linkFromAnnotation({ subtype: 'Link', rect: [10, 700, 60, 712], url: 'https://doi.org/10.1/x' }),
  { rect: [10, 700, 60, 712], url: 'https://doi.org/10.1/x' });
assert.deepEqual(linkFromAnnotation({ subtype: 'Link', rect: [60, 712, 10, 700], dest: 'section.3' }),
  { rect: [10, 700, 60, 712], dest: 'section.3' }, 'rects are normalised');
assert.deepEqual(linkFromAnnotation({ subtype: 'Link', rect: [1, 2, 3, 4], dest: [{ num: 9, gen: 0 }, { name: 'XYZ' }, 72, 600, null] })?.dest?.[2], 72);
assert.deepEqual(linkFromAnnotation({ subtype: 'Link', rect: [1, 2, 50, 20], action: 'NextPage' }),
  { rect: [1, 2, 50, 20], action: 'NextPage' });
assert.equal(linkFromAnnotation({ subtype: 'Link', rect: [1, 2, 50, 20], url: 'javascript:alert(1)' }), null,
  'an unsafe URI never becomes a clickable link');
assert.equal(linkFromAnnotation({ subtype: 'Widget', rect: [1, 2, 50, 20], url: 'https://example.com' }), null);
assert.equal(linkFromAnnotation({ subtype: 'Link', rect: [1, 2, 1.2, 2.1], dest: 'x' }), null, 'degenerate rect');
assert.equal(linkFromAnnotation({ subtype: 'Link', rect: [1, 2, 50, 20] }), null, 'no target at all');
assert.equal(linkFromAnnotation(null), null);

/* ── 显式目标里的 Y ── */
assert.equal(destinationTop([{}, { name: 'XYZ' }, 72, 614.5, 0]), 614.5);
assert.equal(destinationTop([{}, { name: 'FitH' }, 500]), 500);
assert.equal(destinationTop([{}, { name: 'FitR' }, 10, 20, 30, 480]), 480);
assert.equal(destinationTop([{}, { name: 'Fit' }]), null);
assert.equal(destinationTop([{}, 'XYZ', 0, null, 0]), null, 'a missing Y means "page top"');
assert.equal(destinationTop('section.1'), null);

/* ── 算子表 → 图片框 ── */
const OPS = {
  save: 10, restore: 11, transform: 12, paintFormXObjectBegin: 74, paintFormXObjectEnd: 75,
  paintImageXObject: 85, paintInlineImageXObject: 86, paintInlineImageXObjectGroup: 87, paintImageXObjectRepeat: 88,
};
const operatorList = {
  fnArray: [
    OPS.save, OPS.transform, OPS.paintImageXObject, OPS.restore,          // 200x100 图，落在 (50,400)
    OPS.save, OPS.transform, OPS.paintInlineImageXObject, OPS.restore,    // 翻转矩阵（负高）也要算对
    OPS.paintImageXObject,                                               // 没有变换：单位正方形
  ],
  argsArray: [
    null, [200, 0, 0, 100, 50, 400], ['img_a'], null,
    null, [40, 0, 0, -40, 100, 300], ['img_b'], null,
    ['img_c'],
  ],
};
assert.deepEqual(imageBoxesFromOperatorList(operatorList, OPS), [
  [50, 400, 250, 500],
  [100, 260, 140, 300],
  [0, 0, 1, 1],
], 'save/restore isolate each image transform; flipped matrices are normalised');

// 表单 XObject 里的图片要带上表单自己的矩阵
assert.deepEqual(imageBoxesFromOperatorList({
  fnArray: [OPS.paintFormXObjectBegin, OPS.transform, OPS.paintImageXObject, OPS.paintFormXObjectEnd, OPS.paintImageXObject],
  argsArray: [[[1, 0, 0, 1, 10, 10], [0, 0, 100, 100]], [20, 0, 0, 20, 0, 0], ['img'], null, ['img']],
}, OPS), [[10, 10, 30, 30], [0, 0, 1, 1]]);

// 平铺与内联图组
assert.deepEqual(imageBoxesFromOperatorList({
  fnArray: [OPS.paintImageXObjectRepeat, OPS.paintInlineImageXObjectGroup],
  argsArray: [['img', 10, 10, [0, 0, 20, 20]], [{}, [{ transform: [5, 0, 0, 5, 1, 1] }]]],
}, OPS), [[0, 0, 10, 10], [20, 20, 30, 30], [1, 1, 6, 6]]);

assert.deepEqual(imageBoxesFromOperatorList({ fnArray: [], argsArray: [] }, OPS), []);
assert.deepEqual(imageBoxesFromOperatorList(null, OPS), []);

/* ── 可点图片区域：合并相邻切片，丢掉装饰与整页底图 ── */
const view = [0, 0, 600, 800];
const figures = figureBoxes([
  [100, 500, 300, 700],     // 一张正经的插图
  [300, 500, 460, 700],     // 紧挨着的第二块切片 → 应当并进去
  [10, 10, 24, 24],         // 小图标
  [0, 0, 600, 800],         // 整页底图
], view);
assert.deepEqual(figures, [[100, 500, 460, 700]]);
assert.deepEqual(figureBoxes([[100, 500, 300, 700]], null), []);
assert.deepEqual(figureBoxes([[-50, -50, 200, 200]], view), [[0, 0, 200, 200]], 'boxes are clipped to the page');

/* ── 用户坐标 → 视口矩形（旋转/缩放由 viewport 负责，这里只校验归一化） ── */
const viewport = {
  convertToViewportRectangle: ([x1, y1, x2, y2]) => [x1 * 2, (800 - y1) * 2, x2 * 2, (800 - y2) * 2],
};
assert.deepEqual(viewportBox(viewport, [100, 500, 300, 700]), { x: 200, y: 200, w: 400, h: 400 });
assert.equal(viewportBox(viewport, [Number.NaN, 1, 2, 3]), null);
assert.equal(viewportBox(null, [1, 2, 3, 4]), null);

/* ── 看大图的缩放 / 平移算术 ── */
globalThis.localStorage = { getItem: () => null, setItem: () => {} };
const { fitScale, zoomStep, clampPan, zoomAbout, MIN_SCALE, MAX_SCALE } = await import('../public/js/image-viewer.js');

assert.equal(fitScale({ width: 2000, height: 1000 }, { width: 500, height: 500 }), 0.25);
assert.equal(fitScale({ width: 100, height: 50 }, { width: 500, height: 500 }), 1, 'small images are never blown up by "fit"');
assert.equal(fitScale({ width: 0, height: 0 }, { width: 500, height: 500 }), 1);

assert.ok(zoomStep(1, -100) > 1 && zoomStep(1, 100) < 1, 'scrolling up zooms in');
assert.equal(zoomStep(MAX_SCALE, -10000), MAX_SCALE);
assert.equal(zoomStep(MIN_SCALE, 10000), MIN_SCALE);

const image = { width: 1000, height: 1000 };
const stage = { width: 400, height: 400 };
assert.deepEqual(clampPan({ x: 9999, y: -9999 }, image, stage, 1), { x: 300, y: -300 });
assert.deepEqual(clampPan({ x: 50, y: 50 }, image, stage, 0.2), { x: 0, y: 0 }, 'an image smaller than the stage stays centred');

// 以某点为锚缩放：锚点下的像素不动
const before = { x: 0, y: 0 };
const after = zoomAbout(before, 1, 2, { x: 300, y: 200 }, stage);
const pixelUnder = (offset, scale) => ({ x: (300 - stage.width / 2 - offset.x) / scale, y: (200 - stage.height / 2 - offset.y) / scale });
assert.deepEqual(pixelUnder(after, 2), pixelUnder(before, 1));
assert.deepEqual(zoomAbout({ x: 0, y: 0 }, 1, 2, null, stage), { x: 0, y: 0 }, 'no anchor means the stage centre');

console.log('PASS pdf link targets, figure regions and image-viewer zoom/pan math');

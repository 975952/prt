/** Pixel and byte limits are checked before allocating untrusted PDF canvases. */
import assert from 'node:assert/strict';
import { PDF_IMAGE_LIMITS, normalizePdfImageOptions, pdfImagePlan, pdfImageSize, checkPdfImageBytes } from '../public/js/pdf-image-budget.js';
import { createPaperAccess } from '../public/js/paper-access.js';

let checks = 0;
function check(name, fn) { fn(); checks++; console.log(`PASS ${name}`); }
check('a huge page shrinks below one-half scale and obeys both budgets', () => {
  const base = { width: 100000, height: 200000 }, plan = pdfImagePlan(base);
  assert(plan.scale < .5);
  const size = pdfImageSize({ width: base.width * plan.scale, height: base.height * plan.scale }, plan);
  assert(size.width <= 1400 && size.height <= 1400 && size.width * size.height <= PDF_IMAGE_LIMITS.maxPixels);
});
check('large square pages obey the total pixel budget, not just each side', () => {
  const plan = pdfImagePlan({ width: 10000, height: 10000 }, { maxDim: 4096 });
  assert.deepEqual(pdfImageSize({ width: 10000 * plan.scale, height: 10000 * plan.scale }, plan), { width: 2000, height: 2000 });
});
check('thumbnails and target widths remain bounded without a minimum-scale floor', () => {
  const base = { width: 600, height: 900 }, plan = pdfImagePlan(base, { maxDim: 120 });
  assert.deepEqual(pdfImageSize({ width: base.width * plan.scale, height: base.height * plan.scale }, plan), { width: 80, height: 120 });
  const targeted = pdfImagePlan(base, { targetWidth: 400, maxDim: 2400 });
  assert.equal(base.width * targeted.scale, 400);
});
check('nonfinite, negative, extreme and zero PDF dimensions fail before allocation', () => {
  for (const n of [0, -1, NaN, Infinity, '600', 10000001]) {
    assert.throws(() => pdfImagePlan({ width: n, height: 800 }), { code: 'INVALID_PAGE_DIMENSIONS' });
  }
  assert.throws(() => pdfImageSize({ width: Infinity, height: 1 }), { code: 'INVALID_PAGE_DIMENSIONS' });
  assert.throws(() => pdfImageSize({ width: 4000, height: 4000 }, { maxDim: 4096 }), { code: 'IMAGE_LIMIT_EXCEEDED' });
});
check('caller limits cannot increase hard budgets', () => {
  for (const options of [{ maxDim: Infinity }, { maxDim: -1 }, { maxDim: 4097 }, { maxPixels: 4000001 },
    { quality: 2 }, { targetWidth: Infinity }, { maxBytes: PDF_IMAGE_LIMITS.maxBytes + 1 }]) {
    assert.throws(() => normalizePdfImageOptions(options), { code: 'IMAGE_LIMIT_EXCEEDED' });
  }
});
check('encoded image limits use decoded bytes and reject failed canvas output', () => {
  assert.equal(checkPdfImageBytes('data:image/jpeg;base64,YQ==', 1), 1);
  assert.equal(checkPdfImageBytes('data:image/jpeg;base64,YWI=', 2), 2);
  assert.throws(() => checkPdfImageBytes('data:image/jpeg;base64,YWJj', 2), { code: 'IMAGE_LIMIT_EXCEEDED' });
  for (const image of ['data:,', 'data:image/jpeg;base64,', 'data:image/jpeg;base64,a', 'data:image/png;base64,YWJj', 'data:image/jpeg;base64,YQ=\n']) {
    assert.throws(() => checkPdfImageBytes(image), { code: 'IMAGE_ENCODING_FAILED' });
  }
});
let opened = false;
const access = createPaperAccess({ openDocument() { opened = true; throw new Error('must not open'); } });
assert.throws(() => access.renderPageImage('/bad.pdf', 1, { maxDim: Infinity }), { code: 'IMAGE_LIMIT_EXCEEDED' });
assert.equal(opened, false); checks++;
console.log(`PASS PDF image budgets: ${checks} checks`);

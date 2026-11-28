/** Hard bounds for background PDF images. These limits apply before a canvas
 * is allocated, including when a caller asks for an unusually large preview. */
export const PDF_IMAGE_LIMITS = Object.freeze({ maxDim: 4096, maxPixels: 4_000_000, maxBytes: 4 * 1024 * 1024 });

function bounded(value, fallback, min, max, name, integer = false) {
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) {
    throw Object.assign(new RangeError(`Invalid PDF image ${name}`), { code: 'IMAGE_LIMIT_EXCEEDED' });
  }
  return n;
}

export function normalizePdfImageOptions(options = {}) {
  return {
    maxDim: bounded(options.maxDim, 1400, 1, PDF_IMAGE_LIMITS.maxDim, 'maxDim', true),
    targetWidth: bounded(options.targetWidth, 0, 0, PDF_IMAGE_LIMITS.maxDim, 'targetWidth'),
    quality: bounded(options.quality, .82, .05, 1, 'quality'),
    maxPixels: bounded(options.maxPixels, PDF_IMAGE_LIMITS.maxPixels, 1, PDF_IMAGE_LIMITS.maxPixels, 'maxPixels', true),
    maxBytes: bounded(options.maxBytes, PDF_IMAGE_LIMITS.maxBytes, 1, PDF_IMAGE_LIMITS.maxBytes, 'maxBytes', true),
  };
}

export function pdfImagePlan(base, options = {}) {
  const normalized = normalizePdfImageOptions(options);
  const { width, height } = base || {};
  if (![width, height].every(n => typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= 10_000_000)) {
    throw Object.assign(new RangeError('Invalid PDF page dimensions'), { code: 'INVALID_PAGE_DIMENSIONS' });
  }
  const { maxDim, targetWidth, maxPixels } = normalized;
  // There is deliberately no minimum scale: a huge valid page must shrink.
  const scale = Math.min(targetWidth ? Infinity : 2.2, maxDim / width, maxDim / height,
    Math.sqrt(maxPixels / width / height), targetWidth ? targetWidth / width : Infinity);
  return { ...normalized, scale };
}

export function pdfImageSize(viewport, options = {}) {
  const { maxDim, maxPixels } = normalizePdfImageOptions(options);
  if (![viewport?.width, viewport?.height].every(n => Number.isFinite(n) && n > 0)) {
    throw Object.assign(new RangeError('Invalid rendered PDF dimensions'), { code: 'INVALID_PAGE_DIMENSIONS' });
  }
  const width = Math.max(1, Math.floor(viewport.width)), height = Math.max(1, Math.floor(viewport.height));
  if (width > maxDim || height > maxDim || width * height > maxPixels) {
    throw Object.assign(new RangeError('Rendered PDF image exceeds the pixel budget'), { code: 'IMAGE_LIMIT_EXCEEDED' });
  }
  return { width, height };
}

export function checkPdfImageBytes(dataUrl, maxBytes = PDF_IMAGE_LIMITS.maxBytes) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/jpeg;base64,')) {
    throw Object.assign(new Error('PDF canvas did not produce a JPEG image'), { code: 'IMAGE_ENCODING_FAILED' });
  }
  const payload = dataUrl.slice('data:image/jpeg;base64,'.length);
  const bytes = payload.length / 4 * 3 - (payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0);
  if (!payload || payload.length % 4 || /^[A-Za-z0-9+/]+={0,2}$/.exec(payload)?.[0] !== payload) {
    throw Object.assign(new Error('PDF canvas produced invalid image data'), { code: 'IMAGE_ENCODING_FAILED' });
  }
  if (bytes > maxBytes) {
    throw Object.assign(new RangeError('PDF image exceeds the encoded byte budget'), { code: 'IMAGE_LIMIT_EXCEEDED' });
  }
  return bytes;
}

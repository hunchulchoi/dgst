const DEFAULT_BYPASS_MAX_BYTES = 16 * 1024 * 1024;
const WEBP_MAX_DIMENSION = 16383;

/**
 * Determine how client-side `browser-image-compression` should handle an image.
 *
 * `browser-image-compression`'s `maxWidthOrHeight` constrains the longer side,
 * which crushes the width of tall vertical scroll captures (e.g. 1080x9770 -> 283x2560).
 * When a tall image would lose horizontal resolution below `minPreservedWidth`, bypass
 * client resizing for reasonably sized files so server-side Sharp (width-only 1400px cap)
 * preserves full readability; for very large tall files, raise `maxWidthOrHeight` so the
 * width stays at least `minPreservedWidth`.
 *
 * @param {{
 *   width: number;
 *   height: number;
 *   fileSizeBytes: number;
 *   maxWidthOrHeight: number;
 *   minPreservedWidth: number;
 *   bypassMaxBytes?: number;
 * }} params
 * @returns {{ action: 'bypass' } | { action: 'compress'; maxWidthOrHeight: number }}
 */
export function resolveClientImageCompressionPlan({
  width,
  height,
  fileSizeBytes,
  maxWidthOrHeight,
  minPreservedWidth,
  bypassMaxBytes = DEFAULT_BYPASS_MAX_BYTES
}) {
  if (!(width > 0) || !(height > 0)) {
    return { action: 'compress', maxWidthOrHeight };
  }

  const longest = Math.max(width, height);
  const scale = longest > maxWidthOrHeight ? maxWidthOrHeight / longest : 1;
  const projectedWidth = width * scale;
  const desiredMinWidth = Math.min(width, minPreservedWidth);

  if (height > width && projectedWidth < desiredMinWidth) {
    if (fileSizeBytes <= bypassMaxBytes) {
      return { action: 'bypass' };
    }
    const widthPreservingMaxSide = Math.min(
      WEBP_MAX_DIMENSION,
      Math.max(maxWidthOrHeight, Math.ceil((desiredMinWidth / width) * height))
    );
    return { action: 'compress', maxWidthOrHeight: widthPreservingMaxSide };
  }

  return { action: 'compress', maxWidthOrHeight };
}

/**
 * Read natural pixel dimensions of an image Blob/File in the browser.
 * Returns null if decoding fails or runs outside a browser environment.
 *
 * @param {Blob} file
 * @returns {Promise<{ width: number; height: number } | null>}
 */
export async function readBrowserImageDimensions(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      const dims = { width: bitmap.width, height: bitmap.height };
      bitmap.close?.();
      if (dims.width > 0 && dims.height > 0) return dims;
    } catch {
      // Fallback to HTMLImageElement below
    }
  }

  if (typeof Image === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) {
    return null;
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    return await new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        resolve(
          img.naturalWidth > 0 && img.naturalHeight > 0
            ? { width: img.naturalWidth, height: img.naturalHeight }
            : null
        );
      };
      img.onerror = () => resolve(null);
      img.src = objectUrl;
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

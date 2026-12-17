/** @type {Record<string, string>} */
const IMAGE_EXTENSIONS = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/avif': 'avif'
};

/** @param {File} file */
function normalizeClipboardFile(file) {
  if (/\.[^./\\]+$/.test(file.name)) return file;
  const extension = IMAGE_EXTENSIONS[file.type.toLowerCase()];
  if (!extension) return file;
  return new File([file], `${file.name || 'clipboard-image'}.${extension}`, {
    type: file.type,
    lastModified: file.lastModified
  });
}

/** @param {string} dataUrl @param {string} [filename] */
export function dataUrlToFile(dataUrl, filename = 'clipboard-image') {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return null;
  const header = dataUrl.slice(0, commaIdx);
  const base64 = dataUrl.slice(commaIdx + 1);
  const mimeMatch = header.match(/:(.*?);/);
  const type = mimeMatch ? mimeMatch[1] : 'image/png';
  const ext = IMAGE_EXTENSIONS[type.toLowerCase()] || 'png';
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new File([bytes], `${filename}.${ext}`, { type, lastModified: Date.now() });
  } catch {
    return null;
  }
}

/**
 * Mobile keyboards can send beforeinput instead of a ClipboardEvent.
 * @param {{ type?: string, clipboardData?: DataTransfer | null, dataTransfer?: DataTransfer | null, data?: string | null }} event
 */
export function readPasteData(event) {
  const transfer = event.clipboardData ?? event.dataTransfer;
  let files = Array.from(transfer?.files ?? []);
  if (files.length === 0) {
    files = Array.from(transfer?.items ?? [])
      .filter((item) => item.kind === 'file')
      .map((item) => item.getAsFile())
      .filter((file) => file !== null);
  }
  if (files.length === 0) {
    const html = transfer?.getData('text/html') || '';
    if (html) {
      const match = html.match(/<img[^>]+src=["'](data:image\/[^"']+)["']/i);
      if (match) {
        const file = dataUrlToFile(match[1]);
        if (file) files = [file];
      }
    }
  }
  return {
    files: files.map(normalizeClipboardFile),
    text: transfer?.getData('text/plain') || event.data || ''
  };
}

/**
 * Leave typing, deletion and IME composition to the browser. Only a real paste
 * or a keyboard event carrying a file should enter the attachment handler.
 * @param {{ type?: string, inputType?: string, isComposing?: boolean, dataTransfer?: DataTransfer | null }} event
 */
export function isAttachmentPasteEvent(event) {
  if (event.type === 'paste') return true;
  if (event.type !== 'beforeinput' || event.isComposing) return false;
  if (event.inputType?.startsWith('insertFromPaste')) return true;
  if (!event.inputType?.startsWith('insert') || event.inputType.includes('Composition'))
    return false;
  return readPasteData(event).files.length > 0;
}

/**
 * Read image files asynchronously from the Async Clipboard API (navigator.clipboard.read()).
 * Critical for mobile browsers (e.g. Samsung Galaxy / Android Chrome) where ClipboardEvent.clipboardData
 * or InputEvent.dataTransfer contains no files synchronously.
 * @returns {Promise<File[]>}
 */
export async function readClipboardImageFiles() {
  if (typeof navigator === 'undefined' || typeof navigator.clipboard?.read !== 'function')
    return [];
  try {
    const items = await navigator.clipboard.read();
    /** @type {File[]} */
    const files = [];
    for (const item of items) {
      const imageType = item.types.find((type) => type.startsWith('image/'));
      if (imageType) {
        const blob = await item.getType(imageType);
        const ext = IMAGE_EXTENSIONS[imageType.toLowerCase()] || 'png';
        files.push(
          new File([blob], `clipboard-image.${ext}`, {
            type: imageType,
            lastModified: Date.now()
          })
        );
      }
    }
    return files;
  } catch (error) {
    console.warn('Failed to read image from clipboard:', error);
    return [];
  }
}

/**
 * @param {{ type?: string, inputType?: string, clipboardData?: DataTransfer | null, dataTransfer?: DataTransfer | null, data?: string | null }} event
 * @returns {Promise<{ files: File[], text: string }>}
 */
export async function readPasteDataAsync(event) {
  const syncData = readPasteData(event);
  if (syncData.files.length > 0) {
    return syncData;
  }

  // If there's text, it's a text paste rather than an image paste
  if (syncData.text.trim()) {
    return syncData;
  }

  const asyncFiles = await readClipboardImageFiles();
  if (asyncFiles.length > 0) {
    return {
      files: asyncFiles,
      text: ''
    };
  }

  return syncData;
}

const SINGLE_URL_RE = /^https?:\/\/[^\s<>]+$/i;
const SHARED_URL_LINE_RE = /^(?:[-*•·]\s*)?(https?:\/\/[^\s<>]+)$/i;
const MARKDOWN_NON_SHARE_RE =
  /^(?:#{1,6}\s|>\s|```|\d+\.\s|[-*]\s+(?!https?:\/\/))|\[[^\]]+\]\(https?:\/\/[^)]+\)/;
const MAX_SHARED_LINES = 3;
const MAX_SHARED_PREFIX_CHARS = 200;

/**
 * Validate http(s) URL string.
 * @param {string} value
 * @returns {string | null}
 */
function parseHttpUrl(value) {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return value;
  } catch {
    return null;
  }
}

/**
 * Extract a URL from pasted plain text when the paste is either a standalone URL
 * or a short mobile-app share snippet (1~2 title/label lines followed by `- https://...`
 * or `https://...`, such as Naver/Clip/Map/YouTube share copy).
 * Returns null for multi-paragraph prose, markdown documents, or multi-URL text.
 *
 * @param {string} text
 * @returns {string | null}
 */
export function extractPastedUrl(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return null;

  if (SINGLE_URL_RE.test(trimmed)) {
    return parseHttpUrl(trimmed);
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0 || lines.length > MAX_SHARED_LINES) return null;

  const lastMatch = lines[lines.length - 1].match(SHARED_URL_LINE_RE);
  if (!lastMatch) return null;

  const prefixLines = lines.slice(0, -1);
  if (prefixLines.join(' ').length > MAX_SHARED_PREFIX_CHARS) return null;

  for (const line of prefixLines) {
    if (/https?:\/\//i.test(line)) return null;
    if (MARKDOWN_NON_SHARE_RE.test(line)) return null;
  }

  return parseHttpUrl(lastMatch[1]);
}

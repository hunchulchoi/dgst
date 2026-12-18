const URL_PATTERN =
  /https?:\/\/(?:www\.)?[-a-zA-Z0-9@:%._+~#=]{1,256}\.[a-zA-Z0-9()]{1,6}\b(?:(?:&amp;)|[-a-zA-Z0-9()@:%_.+~#?&/=;])*/g;

const HTML_TAG_PATTERN = /(<[^>]+>)/g;
const MAX_DISPLAY_URL_LENGTH = 50;

/** @param {string} value */
function escapeHtml(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/** @param {string} value */
function decodeRawUrl(value) {
  return value.replaceAll('&amp;', '&');
}

/**
 * 긴 URL은 화면 표시 텍스트만 `도메인/경로…` 형태로 간결하게 줄인다.
 * 실제 링크 대상(`href`)은 원본 그대로 유지한다.
 *
 * @param {string} rawUrl
 * @param {number} [maxLength]
 * @returns {string}
 */
export function formatDisplayUrl(rawUrl, maxLength = MAX_DISPLAY_URL_LENGTH) {
  const clean = decodeRawUrl(String(rawUrl ?? ''));
  if (clean.length <= maxLength) return clean;

  try {
    const parsed = new URL(clean);
    const host = parsed.hostname.replace(/^www\./i, '');
    let path = parsed.pathname === '/' ? '' : parsed.pathname;
    try {
      path = decodeURIComponent(path);
    } catch {
      // keep raw pathname if percent-encoding is malformed
    }
    const base = `${host}${path}`;
    const hasExtra = Boolean(parsed.search || parsed.hash);

    if (base.length > maxLength) {
      return `${base.slice(0, maxLength - 1)}…`;
    }
    if (hasExtra) {
      return base.length + 1 > maxLength ? `${base.slice(0, maxLength - 1)}…` : `${base}…`;
    }
    return base;
  } catch {
    return `${clean.slice(0, maxLength - 1)}…`;
  }
}

/** @param {string} text */
function linkifyText(text) {
  return text.replace(URL_PATTERN, (url) => {
    const raw = decodeRawUrl(url);
    const href = escapeHtml(raw);
    const label = escapeHtml(formatDisplayUrl(raw));
    const titleAttr = label !== href ? ` title="${href}"` : '';
    return `<a href="${href}"${titleAttr} target="_blank" rel="noopener noreferrer">${label}</a>`;
  });
}

/** @param {string} html */
export function linkifyPlainUrls(html) {
  let inAnchor = false;

  return String(html ?? '')
    .split(HTML_TAG_PATTERN)
    .map((part) => {
      if (!part) return part;

      if (part.startsWith('<')) {
        if (/^<a(?:\s|>)/i.test(part)) inAnchor = true;
        if (/^<\/a\s*>/i.test(part)) inAnchor = false;
        return part;
      }

      return inAnchor ? part : linkifyText(part);
    })
    .join('');
}

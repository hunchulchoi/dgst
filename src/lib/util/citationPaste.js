// AI 검색 답변을 복사하면 출처가 "[1] (https://…)" 꼴의 긴 주소로 붙는다.
const CITATION_PATTERN = /\[(\d{1,3})\][ \t]*\((https?:\/\/[^\s()]+)\)/g;

/**
 * Split pasted text into plain text and "[n] (url)" source citations.
 * Returns null when the text has no citation.
 * @param {string} text
 * @returns {Array<{ type: 'text', text: string } | { type: 'citation', label: string, url: string }> | null}
 */
export function splitCitationText(text) {
  const source = String(text ?? '');
  /** @type {Array<{ type: 'text', text: string } | { type: 'citation', label: string, url: string }>} */
  const parts = [];
  let last = 0;
  let found = false;

  for (const match of source.matchAll(CITATION_PATTERN)) {
    found = true;
    if (match.index > last) parts.push({ type: 'text', text: source.slice(last, match.index) });
    parts.push({ type: 'citation', label: `[${match[1]}]`, url: match[2] });
    last = match.index + match[0].length;
  }

  if (!found) return null;
  if (last < source.length) parts.push({ type: 'text', text: source.slice(last) });
  return parts;
}

/**
 * Turn "[n] (url)" citations into markdown links so the long address is hidden.
 * @param {string} text
 */
export function citationsToMarkdownLinks(text) {
  return String(text ?? '').replace(CITATION_PATTERN, '[\\[$1\\]]($2)');
}

/**
 * Remove "[n] (url)" citations, e.g. before looking for a link to preview.
 * @param {string} text
 */
export function stripCitations(text) {
  return String(text ?? '').replace(CITATION_PATTERN, '');
}

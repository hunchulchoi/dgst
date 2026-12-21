import sanitizeHtml from 'sanitize-html';

/** @type {Record<string, unknown>} */
const ARTICLE_SANITIZE_OPTIONS = {
  allowedTags: [
    'p',
    'br',
    'strong',
    'em',
    'u',
    's',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'ul',
    'ol',
    'li',
    'blockquote',
    'a',
    'img',
    'video',
    'audio',
    'iframe',
    'div',
    'span',
    'pre',
    'code'
  ],
  allowedAttributes: {
    blockquote: ['class', 'data-instgrm-permalink', 'style'],
    iframe: [
      'src',
      'width',
      'height',
      'class',
      'frameborder',
      'allow',
      'allowfullscreen',
      'style',
      'position',
      'data-yt-summary',
      'data-yt-duration'
    ],
    video: ['src', 'controls', 'style', 'width', 'height'],
    audio: ['src', 'controls', 'style'],
    a: ['href', 'target', 'rel', 'class'],
    img: ['src', 'alt', 'width', 'height', 'style', 'class'],
    div: ['class', 'style', 'position', 'data-lexical-html-block'],
    span: ['style', 'class'],
    strong: ['class'],
    pre: ['class'],
    code: ['class']
  },
  allowedStyles: {
    '*': {
      'text-align': [/^left$/, /^right$/, /^center$/, /^justify$/],
      color: [/^#(?:[0-9a-fA-F]{3,4}){1,2}$/, /^rgb\(/, /^rgba\(/, /^hsl\(/, /^hsla\(/, /^[a-z]+$/],
      'background-color': [
        /^#(?:[0-9a-fA-F]{3,4}){1,2}$/,
        /^rgb\(/,
        /^rgba\(/,
        /^hsl\(/,
        /^hsla\(/,
        /^[a-z]+$/
      ],
      'font-size': [/^\d+(?:px|em|rem|%)$/],
      width: [/^\d+(?:px|em|rem|%)$/],
      height: [/^\d+(?:px|em|rem|%)$/],
      'max-width': [/^\d+(?:px|em|rem|%)$/],
      'aspect-ratio': [/.*/],
      margin: [/.*/],
      display: [/.*/],
      position: [/.*/],
      top: [/.*/],
      left: [/.*/],
      'padding-bottom': [/.*/]
    }
  }
};

/**
 * 게시글 본문 HTML을 서버에서 정화 (저장·표시 규칙 공유).
 * @param {string} htmlContent
 * @returns {string}
 */
export function sanitizeArticleContent(htmlContent) {
  return sanitizeHtml(String(htmlContent ?? ''), ARTICLE_SANITIZE_OPTIONS);
}

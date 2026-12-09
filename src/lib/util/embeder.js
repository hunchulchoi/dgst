import sanitizeHtml from 'sanitize-html';
import { marked } from 'marked';
import { linkifyPlainUrls } from './linkifyPlainUrls.js';
import { splitCitationText } from './citationPaste.js';

/** @param {string} value */
function escapeAttribute(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

marked.use({ breaks: true });

/** @param {string} url */
function youtubeEmbeder(url) {
  url = url.replace('https://', '').replace('http://', '').replace('www.', '');

  const youtubeUrls = [
    /^youtube\.com\/shorts\/([\w-]+)(?:\?si=[\w-]+)?/, // Shorts 우선 처리
    /^(?:m\.)?youtube\.com\/watch\?v=([\w-]+)(?:&t=(\d+))?/,
    /^(?:m\.)?youtube\.com\/v\/([\w-]+)(?:\?t=(\d+))?/,
    /^youtube\.com\/embed\/([\w-]+)(?:\?start=(\d+))?/,
    /^youtu\.be\/([\w-]+)(?:\?t=(\d+))?/
  ];

  for (let i = 0; i < youtubeUrls.length; i++) {
    const _match = url.match(youtubeUrls[i]);

    if (_match) {
      const id = _match[1];
      const time = _match[2];

      const paddingBottom = i === 0 ? '177.77%' : '56.25%';
      const width = i === 0 ? '320px' : '560px';
      const isShorts = i === 0;
      const wrapperClass = isShorts ? ' class="youtube-shorts-wrapper"' : '';
      const iframeClass = isShorts ? ' class="youtube-shorts-embed"' : '';
      const wrapperWidth = isShorts ? '100%; max-width: 320px' : width;

      return `<div${wrapperClass} style="max-width: 100%; width: ${wrapperWidth}; margin: 0 auto;">
           <div style="position: relative; width: 100%; height: 0; padding-bottom: ${paddingBottom};">
            <iframe${iframeClass} src="https://www.youtube.com/embed/${id}${time ? `?start=${time}` : ''}"
              style="position: absolute; width: 100%; height: 100%; top: 0; left: 0;"
              loading="lazy"
              frameborder="0" allow="autoplay; encrypted-media" allowfullscreen>
            </iframe>
          </div>
        </div>`;
    }
  }

  return null;
}

/** @param {string} text */
export function isMarkdownContent(text) {
  if (!text) return false;
  // 제목, 리스트, 인용구, 코드, 볼드체/이탤릭체, 링크, 표 등 다양한 마크다운 식별
  return /(^#{1,6}\s+|^\s*[-*+]\s+|^>\s+|^\d+\.\s+|^\[[^\]]+\]\s+|`[^`]+`|\*\*[^*]+\*\*|_[^_]+_|\[[^\]]+\]\([^)]+\)|!\[[^\]]*\]\([^)]+\))/m.test(
    text
  );
}

/** @param {string} comment */
export function viewComment(comment) {
  // AI 검색 답변의 "[1] (https://…)" 출처는 짧은 "[1]" 링크로 보여 준다.
  // 주소가 본문에 남으면 유튜브 임베드·긴 링크로 바뀌므로 먼저 빼 두었다가 마지막에 넣는다.
  /** @type {string[]} */
  const citationLinks = [];
  const citationParts = splitCitationText(comment);
  if (citationParts) {
    comment = citationParts
      .map((part) => {
        if (part.type === 'text') return part.text.replace(/[\uE000\uE001]/g, '');
        citationLinks.push(
          `<a href="${escapeAttribute(part.url)}" target="_blank" rel="noopener noreferrer">${part.label}</a>`
        );
        return `\uE000${citationLinks.length - 1}\uE001`;
      })
      .join('');
  }

  // 마크다운 문법 감지
  const isMarkdown = isMarkdownContent(comment);

  if (isMarkdown) {
    // 동기식 변환 지원 후 article 태그로 래핑
    let parsedHtml = /** @type {string} */ (marked.parse(comment, { breaks: true }));
    // Prism-themes는 pre 태그에 'language-' 클래스가 있어야 배경색/패딩이 정상 적용되므로 클래스 복사
    parsedHtml = parsedHtml.replace(
      /<pre><code class="([^"]+)">/g,
      '<pre class="$1"><code class="$1">'
    );
    comment = `<article class="markdown-body">${parsedHtml}</article>`;
  } else {
    comment = comment.replace(/(?:\r\n|\r|\n)/g, '<br>');
  }

  // 안전 태그 (Instagram 임베드 허용 및 마크다운 관련 태그 추가)
  comment = sanitizeHtml(comment, {
    allowedTags: [
      'br',
      'strong',
      'em',
      'u',
      's',
      'p',
      'div',
      'blockquote',
      'img',
      'iframe',
      'a',
      'span',
      'article',
      'h1',
      'h2',
      'h3',
      'h4',
      'h5',
      'h6',
      'ul',
      'ol',
      'li',
      'code',
      'pre',
      'hr',
      'audio'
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
        'loading',
        'data-yt-summary',
        'data-yt-duration'
      ],
      div: ['style', 'class'],
      article: ['class'],
      pre: ['class'],
      code: ['class'],
      a: ['href', 'target', 'rel'],
      img: ['src', 'alt', 'width', 'height', 'style', 'loading', 'decoding'],
      audio: ['src', 'controls', 'style'],
      span: ['style', 'class']
    },
    transformTags: {
      img: /** @type {(tagName: string, attribs: Record<string, string>) => { tagName: string, attribs: Record<string, string> }} */ (
        (tagName, attribs) => ({
          tagName,
          attribs: { loading: 'lazy', decoding: 'async', ...attribs }
        })
      ),
      iframe:
        /** @type {(tagName: string, attribs: Record<string, string>) => { tagName: string, attribs: Record<string, string> }} */ (
          (tagName, attribs) => ({
            tagName,
            attribs: { loading: 'lazy', ...attribs }
          })
        )
    },
    // XSS 방지를 위한 프로토콜 철저한 차단 (javascript: 스키마 차단 등)
    allowedSchemes: ['http', 'https', 'ftp', 'mailto', 'tel'],
    allowedSchemesByTag: {
      img: ['http', 'https', 'data'],
      audio: ['http', 'https']
    },
    allowedStyles: {
      '*': {
        'aspect-ratio': [/.*/],
        width: [/.*/],
        height: [/.*/],
        'max-width': [/.*/],
        margin: [/.*/],
        display: [/.*/],
        position: [/.*/],
        'padding-bottom': [/.*/]
      }
    }
  });

  const httpRegexG =
    /https?:\/\/(?:www\.)?[-a-zA-Z0-9@:%._+~#=]{1,256}\.[a-zA-Z0-9()]{1,6}\b(?:[-a-zA-Z0-9()@:%_.+~#?&/=]*)/g;

  const matched = comment.match(httpRegexG);

  if (matched) {
    matched.forEach((m) => {
      // YouTube 임베드 우선 처리
      const youtubeEmbed = youtubeEmbeder(m);
      if (youtubeEmbed) {
        comment = comment.replace(m, youtubeEmbed);
        return;
      }
    });

    // 일반 링크는 마크다운이 아닐 때만 본문 링크로 유지한다.
    // 마크다운에서는 a 태그가 그대로 동작해야 함
    if (!isMarkdown) {
      comment = linkifyPlainUrls(comment);
    }
  }

  if (citationLinks.length > 0) {
    comment = comment.replace(
      /\uE000(\d+)\uE001/g,
      (_, index) => citationLinks[Number(index)] ?? ''
    );
  }

  return comment;
}

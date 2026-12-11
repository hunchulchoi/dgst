/**
 * 봇에게 유튜브를 보여주는 도우미. 영상 자체는 못 보니 제목·채널(oEmbed)과 썸네일만.
 * scripts/bot-cli.js에서도 쓰므로 $lib import 없이 둔다.
 */

const ID_RE = /^[\w-]{11}$/;
const OEMBED_TIMEOUT_MS = 5_000;
const DETAILS_TIMEOUT_MS = 6_000;
const THUMB_MAX_BYTES = 2 * 1024 * 1024;
const CACHE_MAX = 500;
const DESCRIPTION_MAX_CHARS = 400;
const TRANSCRIPT_MAX_CHARS = 1_800;
const RICH_TRANSCRIPT_MIN_CHARS = 250;

const WATCH_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const INNERTUBE_CLIENT = {
  clientName: 'ANDROID',
  clientVersion: '20.10.38',
  androidSdkVersion: 34,
  hl: 'ko',
  gl: 'KR'
};
const INNERTUBE_USER_AGENT = 'com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip';

/** @type {Map<string, { id: string, title: string, channel: string } | null>} */
const infoCache = new Map();

/**
 * @typedef {{
 *   id: string,
 *   title: string,
 *   channel: string,
 *   lengthSeconds: number,
 *   description: string,
 *   transcript: string,
 *   hasRichTranscript: boolean
 * }} YoutubeDetails
 */

/** @type {Map<string, YoutubeDetails | null>} */
const detailsCache = new Map();

/** @param {string} url */
export function youtubeIdFromUrl(url) {
  let u;
  try {
    u = new URL(String(url).replace(/&amp;/g, '&'));
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^(www|m)\./, '');
  let id = null;
  if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    const m = /^\/(?:embed|shorts|live|v)\/([^/?#]+)/.exec(u.pathname);
    id = m ? m[1] : u.pathname === '/watch' ? u.searchParams.get('v') : null;
  }
  return id && ID_RE.test(id) ? id : null;
}

/**
 * 본문 HTML에 들어간 유튜브 영상 id (iframe, 링크, 맨 URL 순서대로, 중복 제거).
 * @param {string} html
 * @returns {string[]}
 */
export function youtubeIds(html) {
  /** @type {string[]} */
  const out = [];
  const re = /https?:\/\/(?:www\.|m\.)?(?:youtube(?:-nocookie)?\.com|youtu\.be)\/[^\s"'<>]+/gi;
  for (const m of String(html ?? '').matchAll(re)) {
    const id = youtubeIdFromUrl(m[0]);
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

/** @param {string} id */
export const youtubeWatchUrl = (id) => `https://www.youtube.com/watch?v=${id}`;

/** @param {string} id */
export const youtubeThumbUrl = (id) => `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;

export const GEMINI_YOUTUBE_MAX_SECONDS = 60;
export const GEMINI_YOUTUBE_FPS = 0.5;

/**
 * Gemini generateContent contents[].parts 에 넣을 유튜브 영상 파트 생성.
 * 앞부분 maxSeconds 초까지만 낮은 fps로 읽어 토큰·지연을 제한한다.
 * @param {{ url: string, label: string }[]} videos
 * @param {{ maxSeconds?: number, fps?: number }} [options]
 */
export function buildGeminiYoutubeParts(
  videos,
  { maxSeconds = GEMINI_YOUTUBE_MAX_SECONDS, fps = GEMINI_YOUTUBE_FPS } = {}
) {
  return (videos ?? []).flatMap((v, i) => [
    { text: `첨부 유튜브 영상 ${i + 1}: ${v.label}` },
    {
      fileData: { fileUri: v.url },
      videoMetadata: { endOffset: `${maxSeconds}s`, fps }
    }
  ]);
}

/**
 * 제목과 채널명. 실패하면 null (비공개·삭제 영상 등).
 * @param {string} id
 */
export async function fetchYoutubeInfo(id) {
  if (!ID_RE.test(id)) return null;
  if (infoCache.has(id)) return infoCache.get(id) ?? null;
  let info = null;
  try {
    const url = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(
      `https://www.youtube.com/watch?v=${id}`
    )}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(OEMBED_TIMEOUT_MS) });
    if (res.ok) {
      const data = await res.json();
      const title = String(data?.title ?? '').trim();
      if (title) info = { id, title, channel: String(data?.author_name ?? '').trim() };
    }
  } catch {
    info = null;
  }
  if (infoCache.size >= CACHE_MAX) infoCache.delete(infoCache.keys().next().value ?? '');
  infoCache.set(id, info);
  return info;
}

/**
 * @param {string} id
 * @returns {Promise<string | null>} base64 JPEG
 */
export async function loadYoutubeThumb(id) {
  if (!ID_RE.test(id)) return null;
  try {
    const res = await fetch(youtubeThumbUrl(id), {
      signal: AbortSignal.timeout(OEMBED_TIMEOUT_MS)
    });
    if (!res.ok || !(res.headers.get('content-type') || '').startsWith('image/jpeg')) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length && buf.length <= THUMB_MAX_BYTES ? buf.toString('base64') : null;
  } catch {
    return null;
  }
}

/** @param {{ title: string, channel: string } | null} info */
export const youtubeLabel = (info) =>
  info ? `"${info.title}"${info.channel ? ` - ${info.channel}` : ''}` : '(제목 모름)';

/**
 * 본문 HTML의 유튜브 iframe을 `[유튜브 N: "제목" - 채널]` 글자로 바꾸고, 영상 목록을 돌려준다.
 * iframe에 숨겨진 `data-yt-summary`가 있으면 요약 텍스트도 함께 추출해 포함한다.
 * 링크로만 들어간 유튜브도 목록에는 넣는다.
 * @param {string} html
 * @param {number} [max]
 */
export async function describeYoutube(html, max = 4) {
  const srcHtml = String(html ?? '');
  /** @type {Map<string, { summary: string, duration: string }>} */
  const embeddedMeta = new Map();
  for (const m of srcHtml.matchAll(/<iframe\b[^>]*\bsrc="([^"]+)"[^>]*>/gi)) {
    const id = youtubeIdFromUrl(m[1]);
    if (!id || embeddedMeta.has(id)) continue;
    const sumMatch = /\bdata-yt-summary="([^"]+)"/i.exec(m[0]);
    if (!sumMatch) continue;
    const summary = decodeXmlEntities(sumMatch[1]).replace(/\s+/g, ' ').trim();
    if (!summary) continue;
    const durMatch = /\bdata-yt-duration="([^"]+)"/i.exec(m[0]);
    const duration = durMatch ? decodeXmlEntities(durMatch[1]).trim() : '';
    embeddedMeta.set(id, { summary, duration });
  }

  const ids = youtubeIds(srcHtml).slice(0, max);
  const videos = await Promise.all(
    ids.map(async (id, i) => {
      const meta = embeddedMeta.get(id);
      /** @type {{ n: number, id: string, info: { id: string, title: string, channel: string } | null, summary?: string, duration?: string }} */
      const entry = { n: i + 1, id, info: await fetchYoutubeInfo(id) };
      if (meta?.summary) entry.summary = meta.summary;
      if (meta?.duration) entry.duration = meta.duration;
      return entry;
    })
  );
  const byId = new Map(videos.map((v) => [v.id, v]));
  const replaced = srcHtml.replace(
    /<iframe\b[^>]*\bsrc="([^"]+)"[^>]*>(?:\s*<\/iframe>)?/gi,
    (tag, src) => {
      const v = byId.get(youtubeIdFromUrl(src) ?? '');
      if (!v) return tag;
      if (v.summary) {
        const dur = v.duration ? ` (${v.duration})` : '';
        return ` [유튜브 ${v.n}: ${youtubeLabel(v.info)}${dur} | 요약: ${v.summary}] `;
      }
      return ` [유튜브 ${v.n}: ${youtubeLabel(v.info)}] `;
    }
  );
  return { html: replaced, videos };
}

/** @param {string} s */
function decodeXmlEntities(s) {
  return String(s ?? '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

/**
 * YouTube timedtext XML (format="3" <p><s>...</s></p> 및 구형 <text>...</text>)에서 본문 추출.
 * @param {string} xml
 */
export function parseTimedTextXml(xml) {
  const src = String(xml ?? '');
  /** @type {string[]} */
  const parts = [];
  for (const m of src.matchAll(/<(?:s|text)\b[^>]*>([^<]*)<\/(?:s|text)>/g)) {
    parts.push(decodeXmlEntities(m[1]));
  }
  if (!parts.length) {
    for (const m of src.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/g)) {
      parts.push(decodeXmlEntities(m[1].replace(/<[^>]+>/g, '')));
    }
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * 자막이 영상 스트림을 대체할 만큼 충분한 말하기 텍스트인지 판별한다.
 * 노래·연주·짧은 무언 영상은 false를 돌려 Gemini 60초 영상 시청으로 fallback하게 한다.
 * @param {string} text
 * @param {number} [minChars]
 */
export function isRichTranscript(text, minChars = RICH_TRANSCRIPT_MIN_CHARS) {
  const raw = String(text ?? '');
  if (!raw.trim()) return false;
  const musicTags = (raw.match(/\[(?:음악|노래|박수|Music|Singing|Applause)\]/gi) || []).length;
  const cleaned = raw
    .replace(/\[[^\]]{1,20}\]/g, ' ')
    .replace(/>>+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length < minChars) return false;
  // 100자당 음악/노래 태그가 2.5회 이상이면 노래·공연 위주 영상으로 본다
  if (musicTags / (cleaned.length / 100) >= 2.5) return false;
  return true;
}

/**
 * 긴 자막은 앞부분(주제·도입)과 뒷부분(결론·마무리)을 함께 남긴다.
 * @param {string} text
 * @param {number} [maxChars]
 */
export function truncateTranscript(text, maxChars = TRANSCRIPT_MAX_CHARS) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  const headLen = Math.floor(maxChars * 0.67);
  const tailLen = Math.max(0, maxChars - headLen - 7);
  return `${clean.slice(0, headLen).trim()} [...] ${clean.slice(-tailLen).trim()}`;
}

/**
 * @param {Array<{ languageCode?: string, kind?: string, baseUrl?: string }>} tracks
 */
function pickCaptionTrack(tracks) {
  if (!Array.isArray(tracks) || !tracks.length) return null;
  return (
    tracks.find((t) => t.languageCode === 'ko' && !t.kind) ||
    tracks.find((t) => t.languageCode === 'ko') ||
    tracks.find((t) => t.languageCode?.startsWith('en') && !t.kind) ||
    tracks.find((t) => t.languageCode?.startsWith('en')) ||
    tracks[0]
  );
}

/**
 * 유튜브 설명란·길이·자막을 가져온다 (실패 시 null, 예외를 던지지 않음).
 * watch 페이지에서 INNERTUBE_API_KEY를 얻어 Android player 응답의 자막 트랙을 읽는다.
 * @param {string} id
 * @returns {Promise<YoutubeDetails | null>}
 */
export async function fetchYoutubeDetails(id) {
  if (!ID_RE.test(id)) return null;
  if (detailsCache.has(id)) return detailsCache.get(id) ?? null;

  /** @type {YoutubeDetails | null} */
  let details = null;
  try {
    const watchRes = await fetch(`https://www.youtube.com/watch?v=${id}&hl=ko`, {
      headers: {
        'user-agent': WATCH_USER_AGENT,
        'accept-language': 'ko-KR,ko;q=0.9,en;q=0.8'
      },
      signal: AbortSignal.timeout(DETAILS_TIMEOUT_MS)
    });
    if (watchRes.ok) {
      const html = await watchRes.text();
      const keyMatch = /"INNERTUBE_API_KEY":"([^"]+)"/.exec(html);
      if (keyMatch) {
        const playerRes = await fetch(
          `https://www.youtube.com/youtubei/v1/player?key=${encodeURIComponent(keyMatch[1])}`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'user-agent': INNERTUBE_USER_AGENT
            },
            body: JSON.stringify({ videoId: id, context: { client: INNERTUBE_CLIENT } }),
            signal: AbortSignal.timeout(DETAILS_TIMEOUT_MS)
          }
        );
        if (playerRes.ok) {
          const pd = await playerRes.json();
          const vd = pd?.videoDetails;
          if (vd && pd?.playabilityStatus?.status === 'OK') {
            const rawDesc = String(vd.shortDescription ?? '')
              .replace(/\s+/g, ' ')
              .trim();
            const description =
              rawDesc.length > DESCRIPTION_MAX_CHARS
                ? `${rawDesc.slice(0, DESCRIPTION_MAX_CHARS).trim()}…`
                : rawDesc;
            const tracks = pd?.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? [];
            const track = pickCaptionTrack(tracks);
            let rawTranscript = '';
            if (track?.baseUrl) {
              try {
                const capRes = await fetch(track.baseUrl, {
                  signal: AbortSignal.timeout(DETAILS_TIMEOUT_MS)
                });
                if (capRes.ok) {
                  rawTranscript = parseTimedTextXml(await capRes.text());
                }
              } catch {
                rawTranscript = '';
              }
            }
            const hasRichTranscript = isRichTranscript(rawTranscript);
            details = {
              id,
              title: String(vd.title ?? '').trim(),
              channel: String(vd.author ?? '').trim(),
              lengthSeconds: Number(vd.lengthSeconds) || 0,
              description,
              transcript: rawTranscript ? truncateTranscript(rawTranscript) : '',
              hasRichTranscript
            };
          }
        }
      }
    }
  } catch {
    details = null;
  }

  if (detailsCache.size >= CACHE_MAX) detailsCache.delete(detailsCache.keys().next().value ?? '');
  detailsCache.set(id, details);
  return details;
}

/** @param {number} seconds */
function formatDuration(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  if (!s) return '';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  /** @param {number} n */
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(rem)}` : `${m}:${pad(rem)}`;
}

/**
 * 프롬프트에 넣을 유튜브 설명·자막 참고 블록. 내용이 없으면 빈 문자열.
 * @param {Array<{ label: string, details: YoutubeDetails | null }>} items
 */
export function formatYoutubeContextBlock(items) {
  const blocks = [];
  for (const item of items ?? []) {
    const d = item?.details;
    if (!d || (!d.description && !d.transcript)) continue;
    const dur = formatDuration(d.lengthSeconds);
    const lines = [`[${item.label}${dur ? ` · ${dur}` : ''}]`];
    if (d.description) lines.push(`설명: ${d.description}`);
    if (d.transcript) lines.push(`자막 발췌: ${d.transcript}`);
    blocks.push(lines.join('\n'));
  }
  if (!blocks.length) return '';
  return `<유튜브 참고 정보>\n${blocks.join('\n\n')}\n</유튜브 참고 정보>\n\n`;
}

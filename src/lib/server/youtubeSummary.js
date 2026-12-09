import { fetchYoutubeDetails, youtubeIdFromUrl } from './mcp/botYoutube.js';

const DEFAULT_GEMINI_MODEL = 'gemini-flash-latest';
const GEMINI_TIMEOUT_MS = 12_000;
const MAX_SUMMARY_LINES = 3;
const MAX_LINE_CHARS = 90;

const SUMMARY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['lines'],
  properties: {
    lines: {
      type: 'array',
      minItems: 2,
      maxItems: 3,
      items: { type: 'string' }
    }
  }
};

/** @param {number} seconds */
export function formatYoutubeDuration(seconds) {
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
 * 모델 출력에서 불릿 기호와 공백을 정리해 최대 3줄의 간결한 문장으로 정규화한다.
 * @param {unknown} rawLines
 * @returns {string[]}
 */
export function normalizeSummaryLines(rawLines) {
  const arr = Array.isArray(rawLines)
    ? rawLines
    : typeof rawLines === 'string'
      ? rawLines.split(/\r?\n/)
      : [];
  /** @type {string[]} */
  const out = [];
  for (const item of arr) {
    const cleaned = String(item ?? '')
      .replace(/^\s*(?:[-*•·]|\d+[.)])\s*/, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned) continue;
    out.push(
      cleaned.length > MAX_LINE_CHARS ? `${cleaned.slice(0, MAX_LINE_CHARS - 1).trim()}…` : cleaned
    );
    if (out.length >= MAX_SUMMARY_LINES) break;
  }
  return out;
}

/**
 * 유튜브 URL 또는 11자리 videoId를 받아 자막 기반 한국어 2~3줄 요약을 생성한다.
 * - 자막이 충분하지 않은 음악·무언 영상은 skipped: true 를 반환한다.
 * - API 키가 없거나 외부 호출이 실패하면 null 을 반환한다.
 *
 * @param {string} urlOrId
 * @param {{ apiKey?: string; model?: string; fetcher?: typeof fetch; getDetails?: typeof fetchYoutubeDetails }} [options]
 */
export async function summarizeYoutubeVideo(
  urlOrId,
  {
    apiKey = process.env.GEMINI_API_KEY,
    model = process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL,
    fetcher = fetch,
    getDetails = fetchYoutubeDetails
  } = {}
) {
  const raw = String(urlOrId ?? '').trim();
  const videoId = /^[\w-]{11}$/.test(raw) ? raw : youtubeIdFromUrl(raw);
  if (!videoId || !apiKey) return null;

  const details = await getDetails(videoId);
  if (!details) return null;

  const durationLabel = formatYoutubeDuration(details.lengthSeconds);
  if (!details.hasRichTranscript || !details.transcript) {
    return {
      videoId,
      skipped: true,
      reason: 'no_rich_transcript',
      durationLabel,
      lines: []
    };
  }

  const prompt = `다음 유튜브 영상의 제목, 설명, 자막을 보고 한국어로 핵심만 2~3줄로 요약하라.
- 과장·추측 없이 영상에 나온 사실만 적는다.
- 모든 문장은 "~합니다." 또는 "~입니다."로 통일하고, 각 줄은 60자 이내 한 문장으로 간결하게 쓴다.
- 불릿 기호나 번호는 붙이지 않는다.

제목: ${details.title}
채널: ${details.channel}
길이: ${durationLabel || `${details.lengthSeconds}초`}
설명: ${details.description || '(없음)'}
자막 발췌: ${details.transcript}`;

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const res = await fetcher(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
    signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        responseJsonSchema: SUMMARY_SCHEMA,
        maxOutputTokens: 1000,
        thinkingConfig: { thinkingLevel: 'low' }
      }
    })
  });

  if (!res.ok) return null;
  const body = await res.json().catch(() => null);
  /** @type {Array<{ thought?: boolean; text?: unknown }>} */
  const parts = body?.candidates?.[0]?.content?.parts ?? [];
  const text = parts
    .filter((p) => !p.thought && typeof p.text === 'string')
    .map((p) => String(p.text))
    .join('')
    .trim();
  if (!text) return null;

  let lines = [];
  try {
    const parsed = JSON.parse(text);
    lines = normalizeSummaryLines(parsed?.lines);
  } catch {
    lines = normalizeSummaryLines(text);
  }
  if (!lines.length) return null;

  return {
    videoId,
    skipped: false,
    title: details.title,
    channel: details.channel,
    lengthSeconds: details.lengthSeconds,
    durationLabel,
    lines
  };
}

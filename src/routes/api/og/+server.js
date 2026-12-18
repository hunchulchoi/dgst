import { error, json } from '@sveltejs/kit';
import { assertSafeFetchUrl } from '#lib/server/fetchUrlSafety.js';
import { getJson, setJson } from '#lib/server/cache/pgCache.js';
import {
  decodeOgTextFields,
  isYouTubeUrl,
  ogFromYouTubeOEmbed,
  parseOpenGraphData,
  youTubeOEmbedUrl
} from '#lib/server/ogMetadata.js';

const OG_NS = 'og';
const OG_CACHE_TTL_SECONDS = 10800;
const OG_FALLBACK_CACHE_TTL_SECONDS = 900;
import logger from '#lib/util/logger.js';

/**
 * Open Graph 데이터를 가져오는 API
 * @param {import('@sveltejs/kit').RequestEvent} event - 요청 이벤트 객체
 * @returns {Promise<Response>} OG 데이터 JSON 응답
 */
export async function GET({ url, locals }) {
  const session = await locals.auth();
  if (!session?.user?.nickname) {
    throw error(401, '로그인이 필요합니다.');
  }

  const targetUrl = url.searchParams.get('url');

  if (!targetUrl) {
    return json({ error: 'URL parameter is required' }, { status: 400 });
  }

  return await fetchOGData(targetUrl);
}

/**
 * POST 요청으로 Open Graph 데이터를 가져오는 API
 * @param {import('@sveltejs/kit').RequestEvent} event - 요청 이벤트 객체
 * @returns {Promise<Response>} OG 데이터 JSON 응답
 */
export async function POST({ request, locals }) {
  const session = await locals.auth();
  if (!session?.user?.nickname) {
    throw error(401, '로그인이 필요합니다.');
  }

  try {
    const { url: targetUrl } = await request.json();

    if (!targetUrl) {
      return json({ error: 'URL is required' }, { status: 400 });
    }

    return await fetchOGData(targetUrl);
  } catch {
    return json({ error: 'Invalid JSON body' }, { status: 400 });
  }
}

/**
 * Open Graph 데이터를 실제로 가져오는 공통 함수
 * @param {string} targetUrl - 대상 URL
 * @returns {Promise<Response>} OG 데이터 JSON 응답
 */
async function fetchOGData(targetUrl) {
  const urlCheck = await assertSafeFetchUrl(targetUrl);
  if (!urlCheck.ok) {
    return json({ error: urlCheck.message }, { status: urlCheck.status });
  }
  const safeUrl = urlCheck.url.href;

  const cacheKey = `og_cache:${safeUrl}`;
  try {
    const cached =
      /** @type {{ title?: string; description?: string; image?: string; url?: string; siteName?: string; favicon?: string; fallback?: boolean } | null} */ (
        await getJson(cacheKey, OG_NS)
      );
    if (cached) {
      console.log(`✅ [pgCache Hit] OG 데이터 반환: ${safeUrl}`);
      return json({
        ...decodeOgTextFields(cached),
        ...(cached.fallback ? { fallback: true } : {})
      });
    } else {
      logger.warn({
        message: `🐌 [pgCache Miss] 캐시가 없습니다. 외부 서버 통신을 시도합니다.`,
        targetUrl: safeUrl,
        endpoint: '/api/og'
      });
    }
  } catch (err) {
    console.error(`🚨 pgCache 조회 실패 (${safeUrl}):`, err);
  }

  if (isYouTubeUrl(safeUrl)) {
    const ogData = await fetchYouTubeOEmbed(safeUrl);
    if (ogData) {
      try {
        await setJson(cacheKey, ogData, 10800, OG_NS);
      } catch (cacheError) {
        console.error(`🚨 pgCache 저장 실패 (${safeUrl}):`, cacheError);
      }
      return json(ogData);
    }
    // YouTube 페이지 HTML은 응답 헤더가 커서 Node fetch가 항상 실패하므로 바로 폴백
    return json(fallbackOgData(safeUrl));
  }

  try {
    // 타겟 URL에서 HTML 가져오기
    const response = await fetch(safeUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; DGSTBot/1.0; +https://dgst.me)',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'ko-KR,ko;q=0.9,en;q=0.8',
        'Accept-Encoding': 'gzip, deflate',
        DNT: '1',
        Connection: 'keep-alive',
        'Upgrade-Insecure-Requests': '1'
      },
      signal: AbortSignal.timeout(3000) // 3초 타임아웃
    });

    if (!response.ok) {
      // 4xx 응답(예: 네이버쇼핑 418 봇 차단, 403, 404 등)은 반복 외부 요청을 막기 위해 짧게 캐시
      if (response.status >= 400 && response.status < 500) {
        const fallback = fallbackOgData(safeUrl);
        try {
          await setJson(cacheKey, fallback, OG_FALLBACK_CACHE_TTL_SECONDS, OG_NS);
        } catch (cacheError) {
          console.error(`🚨 pgCache 폴백 저장 실패 (${safeUrl}):`, cacheError);
        }
        console.error(`OG 데이터 가져오기 실패 (${safeUrl}): HTTP ${response.status}`);
        return json(fallback);
      }
      throw new Error(`HTTP ${response.status}`);
    }

    const html = await response.text();

    // Open Graph 메타 태그 파싱
    const ogData = decodeOgTextFields(parseOpenGraphData(html, safeUrl));

    // 성공한 데이터에 한정해 3시간(10800초) 캐시
    try {
      await setJson(cacheKey, ogData, OG_CACHE_TTL_SECONDS, OG_NS);
      console.log(`💾 [pgCache Miss] OG 데이터 캐싱 완료: ${safeUrl}`);
    } catch (cacheError) {
      console.error(`🚨 pgCache 저장 실패 (${safeUrl}):`, cacheError);
    }

    return json(ogData);
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    console.error(`OG 데이터 가져오기 실패 (${safeUrl}):`, errorMessage);

    // 에러 발생 시 500 대신 기본 폴백 데이터를 반환하도록 수정 (의도적인 봇 차단 등 방어)
    return json(fallbackOgData(safeUrl));
  }
}

/**
 * 외부 사이트를 못 읽었을 때의 폴백. fallback 표시가 있으면 에디터는 글 제목을 덮어쓰지 않는다.
 * @param {string} safeUrl
 */
function fallbackOgData(safeUrl) {
  let hostname = safeUrl;
  try {
    hostname = new URL(safeUrl).hostname;
  } catch {}

  return {
    ...decodeOgTextFields({
      title: hostname,
      description: '',
      image: '',
      url: safeUrl,
      siteName: hostname,
      favicon: ''
    }),
    fallback: true
  };
}

const YOUTUBE_OEMBED_ATTEMPTS = 2;
const YOUTUBE_OEMBED_TIMEOUT_MS = 4000;

/**
 * @param {string} url
 */
async function fetchYouTubeOEmbed(url) {
  for (let attempt = 1; attempt <= YOUTUBE_OEMBED_ATTEMPTS; attempt++) {
    try {
      const response = await fetch(youTubeOEmbedUrl(url), {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(YOUTUBE_OEMBED_TIMEOUT_MS)
      });
      if (!response.ok) {
        console.error(`YouTube oEmbed 가져오기 실패 (${url}): HTTP ${response.status}`);
        // 비공개·삭제 영상 등은 다시 시도해도 같다
        if (response.status < 500) return null;
        continue;
      }
      const ogData = ogFromYouTubeOEmbed(await response.json(), url);
      return ogData ? decodeOgTextFields(ogData) : null;
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      console.error(
        `YouTube oEmbed 가져오기 실패 (${url}) ${attempt}/${YOUTUBE_OEMBED_ATTEMPTS}:`,
        errorMessage
      );
    }
  }
  return null;
}

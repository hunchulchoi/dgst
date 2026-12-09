import { json } from '@sveltejs/kit';
import { getJson, setJson } from '#lib/server/cache/pgCache.js';
import { isYouTubeUrl } from '#lib/server/ogMetadata.js';
import { youtubeIdFromUrl } from '#lib/server/mcp/botYoutube.js';
import { summarizeYoutubeVideo } from '#lib/server/youtubeSummary.js';
import logger from '#lib/util/logger.js';

const SUMMARY_NS = 'yt_summary';
const SUMMARY_TTL_SECONDS = 7 * 24 * 3600;
const SKIPPED_TTL_SECONDS = 24 * 3600;

/** @type {import('./$types').RequestHandler} */
export async function POST({ request, locals }) {
  const session = await locals.auth?.();
  if (!session?.user) {
    return json({ error: '로그인이 필요합니다.' }, { status: 401 });
  }

  let url = '';
  try {
    const body = await request.json();
    url = typeof body?.url === 'string' ? body.url.trim() : '';
  } catch {
    return json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  if (!url || !isYouTubeUrl(url)) {
    return json({ skipped: true, lines: [], durationLabel: '' });
  }

  const videoId = youtubeIdFromUrl(url);
  if (!videoId) {
    return json({ skipped: true, lines: [], durationLabel: '' });
  }

  try {
    const cached = /** @type {Record<string, unknown> | null} */ (
      await getJson(videoId, SUMMARY_NS)
    );
    if (cached && Array.isArray(cached.lines)) {
      return json({
        videoId,
        skipped: Boolean(cached.skipped),
        durationLabel: typeof cached.durationLabel === 'string' ? cached.durationLabel : '',
        lines: cached.lines,
        cached: true
      });
    }
  } catch (err) {
    logger.warn({
      message: '[youtube-summary] pgCache read failed',
      videoId,
      error: String(err)
    });
  }

  try {
    const result = await summarizeYoutubeVideo(videoId);
    if (!result) {
      return json({ videoId, skipped: true, durationLabel: '', lines: [], cached: false });
    }

    const payload = {
      videoId: result.videoId,
      skipped: result.skipped,
      durationLabel: result.durationLabel,
      lines: result.lines
    };
    const ttl = result.skipped ? SKIPPED_TTL_SECONDS : SUMMARY_TTL_SECONDS;
    try {
      await setJson(videoId, payload, ttl, SUMMARY_NS);
    } catch (cacheErr) {
      logger.warn({
        message: '[youtube-summary] pgCache write failed',
        videoId,
        error: String(cacheErr)
      });
    }

    return json({ ...payload, cached: false });
  } catch (err) {
    logger.warn({
      message: '[youtube-summary] summarize failed',
      videoId,
      error: String(err)
    });
    return json({ videoId, skipped: true, durationLabel: '', lines: [], cached: false });
  }
}

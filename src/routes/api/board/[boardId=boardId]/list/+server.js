import { json } from '@sveltejs/kit';
import { getBoardListPayload } from '#lib/server/boardListLoad.js';
import logger from '#lib/util/logger.js';
import { traceFromUnknown } from '#lib/util/formatErrorTrace.js';

const HEADERS = { 'Cache-Control': 'private, no-store' };

/** 글 상세 아래 목록만 다시 불러온다 (상세 load를 다시 돌리지 않는다) */
export async function GET({ params, url, locals }) {
  try {
    const session = await locals.auth();
    const pageNo = parseInt(url.searchParams.get('page') || '1', 10);
    const payload = await getBoardListPayload(
      params.boardId,
      pageNo,
      session?.user?.email || undefined
    );
    return json(payload, { headers: HEADERS });
  } catch (err) {
    logger.error({
      message: '[board-list-refresh] failed',
      boardId: params.boardId,
      trace: traceFromUnknown(err) || undefined
    });
    return json({ message: '목록을 불러오지 못했습니다.' }, { status: 500, headers: HEADERS });
  }
}

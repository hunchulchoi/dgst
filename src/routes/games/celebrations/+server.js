import { json } from '@sveltejs/kit';
import { getBoardCelebrations } from '#lib/server/boardCelebrations.js';
import { getGameChoice } from '#lib/server/gameAccessRequestRepo.js';

const HEADERS = { 'Cache-Control': 'private, no-store, max-age=0' };

/** 자유게시판 폭죽용. 게임 이용을 신청한 회원에게만 보낸다. */
export async function GET({ locals }) {
  try {
    const email = (await locals.auth())?.user?.email;
    if (!email || (await getGameChoice(email)) !== 'applied') {
      return json({ celebrations: [] }, { headers: HEADERS });
    }
    const celebrations = await getBoardCelebrations();
    return json({ celebrations }, { headers: HEADERS });
  } catch (err) {
    console.error('[celebrations GET]', err);
    return json({ celebrations: [] }, { headers: HEADERS });
  }
}

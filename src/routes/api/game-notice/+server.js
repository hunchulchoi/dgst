import { error, json } from '@sveltejs/kit';
import { hasAnsweredGameNotice, saveGameNoticeChoice } from '#lib/server/gameAccessRequestRepo.js';
import logger from '#lib/util/logger.js';
import { isGameNoticeOpen } from '#lib/util/gameNoticePeriod.js';

const HEADERS = { 'Cache-Control': 'private, no-store' };

/** 가입을 마친 회원의 email. 아니면 undefined @param {App.Locals} locals */
async function memberEmail(locals) {
  const session = await locals.auth();
  return session?.user?.nickname ? (session.user.email ?? undefined) : undefined;
}

export async function GET({ locals }) {
  if (!isGameNoticeOpen()) return json({ show: false }, { headers: HEADERS });
  const email = await memberEmail(locals);
  const show = !!email && !(await hasAnsweredGameNotice(email));
  return json({ show }, { headers: HEADERS });
}

export async function POST({ locals, request }) {
  const email = await memberEmail(locals);
  if (!email) throw error(401, '로그인 해 주세요');
  if (!isGameNoticeOpen()) throw error(410, '신청 기간이 끝났습니다.');

  const choice = (await request.json().catch(() => null))?.choice;
  if (choice !== 'applied' && choice !== 'declined') throw error(400, '잘못된 요청입니다.');

  await saveGameNoticeChoice(email, choice);
  logger.info({ message: 'Game notice answered', event: 'game-notice.answered', choice });
  return json({ success: true }, { headers: HEADERS });
}

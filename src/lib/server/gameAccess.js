import { json, redirect } from '@sveltejs/kit';
import { getGameChoice } from '#lib/server/gameAccessRequestRepo.js';
import { isLocalGameSmokeSessionEnabled } from '#lib/server/localGameSmokeSession.js';
import { isGameNoticeOpen } from '#lib/util/gameNoticePeriod.js';

/**
 * 게임 페이지와 게임 API인지. 자유게시판 폭죽 데이터(/games/celebrations)는 막지 않고
 * 그 경로 안에서 신청한 회원에게만 내용을 준다.
 * @param {string | null | undefined} routeId
 */
export function isGameRoute(routeId) {
  if (!routeId || routeId === '/games/celebrations') return false;
  return /^\/games?(\/|$)/.test(routeId);
}

/**
 * 게임을 쓸 수 있는지. 마감 전에는 "괜찮습니다"를 누른 회원만 막고,
 * 마감 뒤에는 신청한 회원만 쓸 수 있다.
 * @param {string | null | undefined} email
 */
export async function canUseGames(email) {
  const open = isGameNoticeOpen();
  if (!email) return open;
  const choice = await getGameChoice(email);
  return open ? choice !== 'declined' : choice === 'applied';
}

/**
 * 게임을 쓸 수 없는 사람의 게임 요청을 막는다. 페이지는 첫 화면으로 보내고 API는 403.
 * 막을 요청이 아니면 null. locals.auth를 쓰므로 Auth 핸들러 안에서 불러야 한다.
 * @param {import('@sveltejs/kit').RequestEvent} event
 */
export async function blockGameRequest(event) {
  if (!isGameRoute(event.route.id)) return null;
  // 로컬 스모크 테스트 세션 (운영에서는 항상 꺼져 있다)
  if (isLocalGameSmokeSessionEnabled(event)) return null;
  if (await canUseGames((await event.locals.auth())?.user?.email)) return null;

  const { method, headers } = event.request;
  const isPage =
    event.isDataRequest ||
    (method === 'GET' && (headers.get('accept') ?? '').includes('text/html'));
  if (isPage) redirect(303, '/');
  return json(
    { message: '게임 이용을 신청하지 않으셨습니다.' },
    { status: 403, headers: { 'Cache-Control': 'private, no-store' } }
  );
}

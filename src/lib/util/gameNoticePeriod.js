/** 신청 마감이자 폐쇄형 전환: 금요일(2026-12-04)이 끝나는 때, 한국시간 토요일 0시 */
export const GAME_NOTICE_CLOSES_AT = Date.parse('2026-12-05T00:00:00+09:00');

/** @param {number} [now] */
export function isGameNoticeOpen(now = Date.now()) {
  return now < GAME_NOTICE_CLOSES_AT;
}

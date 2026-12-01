/**
 * 오랜만에 글을 쓴 회원을 알아보는 도우미.
 * scripts/bot-cli.js에서도 쓰므로 #lib import 없이 둔다.
 */

const HOUR_MS = 60 * 60 * 1000;

/** 이만큼 글·댓글이 없다가 돌아오면 오랜만에 온 것으로 본다 */
export const RETURN_GAP_DAYS = 30;

/** 돌아온 날의 다른 글·댓글은 예전 활동으로 치지 않는다 */
export const RETURN_SAME_VISIT_HOURS = 24;

/**
 * 이 글의 "예전 활동"을 찾을 기준 시각. 이 시각보다 앞선 글·댓글만 본다.
 * @param {Date} postedAt
 */
export function returnCutoff(postedAt) {
  return new Date(postedAt.getTime() - RETURN_SAME_VISIT_HOURS * HOUR_MS);
}

/**
 * 쉬었다 온 날 수. 오랜만이 아니거나 예전 활동이 없으면(새 회원) 0.
 * @param {Date} postedAt
 * @param {Array<Date | null | undefined>} lastActivities 기준 시각 이전의 마지막 글·댓글 시각들
 */
export function returningDays(postedAt, lastActivities) {
  const times = lastActivities.filter((d) => d instanceof Date).map((d) => d.getTime());
  if (!times.length) return 0;
  const days = Math.floor((postedAt.getTime() - Math.max(...times)) / (24 * HOUR_MS));
  return days >= RETURN_GAP_DAYS ? days : 0;
}

/** 봇에게는 날짜·날 수 대신 어림말만 준다 @param {number} days */
export function returningLabel(days) {
  if (days >= 365) return '1년 넘게';
  if (days >= 180) return '반년 넘게';
  if (days >= 60) return '몇 달';
  return '한 달 넘게';
}

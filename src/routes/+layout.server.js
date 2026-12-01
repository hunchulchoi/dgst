import { KAKAO_CLIENT_ID, KAKAO_CLIENT_SECRET, BLUE_DGST_HOST } from '$app/env/private';
import { getUnreadAlarmCount } from '#lib/server/alarm/alarmService.js';
import { canUseGames } from '#lib/server/gameAccess.js';
import { isBoardHtmlPath } from '#lib/util/boardPaths.js';
import logger from '#lib/util/logger.js';
import { traceFromUnknown } from '#lib/util/formatErrorTrace.js';
import {
  DISPLAY_TIME_ZONE,
  isValidTimeZone,
  TIME_ZONE_COOKIE_NAME
} from '#lib/util/formatRelativeTime.js';

/** @param {string | null | undefined} host */
function normalizeHost(host) {
  return (host ?? '').split(',')[0].trim().replace(/:\d+$/, '').toLowerCase();
}

export const load = async (event) => {
  const boardRoute = isBoardHtmlPath(event.url.pathname);
  const cookieTimeZone = event.cookies?.get(TIME_ZONE_COOKIE_NAME);
  const hasTimeZoneCookie = isValidTimeZone(cookieTimeZone);
  const timeZone = hasTimeZoneCookie ? cookieTimeZone : DISPLAY_TIME_ZONE;

  try {
    event.setHeaders(
      boardRoute
        ? {
            'Cache-Control': 'private, no-store, must-revalidate, max-age=0',
            'CDN-Cache-Control': 'no-store'
          }
        : {
            'Cache-Control': 'private, no-cache'
          }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if (!message.includes('already set')) {
      throw err;
    }
  }

  /** @type {import('@auth/sveltekit').Session | null} */
  let session = null;
  try {
    session = await event.locals.auth();
  } catch (err) {
    logger.warn({
      message: '[layout] auth() failed — continuing without session',
      pathname: event.url.pathname,
      errorMessage: err instanceof Error ? err.message : String(err),
      trace: traceFromUnknown(err)
    });
  }

  let unreadAlarmCount = 0;
  let gamesAllowed = true;
  if (session?.user?.email) {
    [unreadAlarmCount, gamesAllowed] = await Promise.all([
      getUnreadAlarmCount(session.user.email),
      canUseGames(session.user.email).catch((err) => {
        // 메뉴 표시용이라 실패해도 페이지는 띄운다. 접속 차단은 hooks에서 따로 한다.
        logger.warn({
          message: '[layout] game access lookup failed',
          errorMessage: err instanceof Error ? err.message : String(err)
        });
        return true;
      })
    ]);
  }

  const kakaoId =
    KAKAO_CLIENT_ID ?? (typeof process !== 'undefined' ? process.env?.KAKAO_CLIENT_ID : undefined);
  const kakaoSecret =
    KAKAO_CLIENT_SECRET ??
    (typeof process !== 'undefined' ? process.env?.KAKAO_CLIENT_SECRET : undefined);
  const kakaoEnabled = !!(kakaoId && kakaoSecret);
  const blueDgstHost =
    BLUE_DGST_HOST ?? (typeof process !== 'undefined' ? process.env?.BLUE_DGST_HOST : undefined);
  const blueDgstHostName = normalizeHost(blueDgstHost);
  const requestHostName = normalizeHost(event.request?.headers.get('host'));
  const forwardedHostName = normalizeHost(event.request?.headers.get('x-forwarded-host'));
  const urlHostName = normalizeHost(event.url.hostname);
  const isBlueDgstHost =
    !!blueDgstHostName &&
    [forwardedHostName, requestHostName, urlHostName].includes(blueDgstHostName);

  return {
    session,
    unreadAlarmCount,
    gamesHidden: !gamesAllowed,
    kakaoEnabled,
    isBlueDgstHost,
    timeZone,
    hasTimeZoneCookie
  };
};

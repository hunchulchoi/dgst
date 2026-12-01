import { normalizeFreeBoardPath } from '#lib/util/boardPaths.js';

export const load = ({ url, data }) => {
  const { pathname, search } = url;

  return {
    pathname: normalizeFreeBoardPath(pathname, search || ''),
    session: data.session,
    unreadAlarmCount: data.unreadAlarmCount ?? 0,
    gamesHidden: data.gamesHidden ?? false,
    isBlueDgstHost: data.isBlueDgstHost ?? false,
    timeZone: data.timeZone,
    hasTimeZoneCookie: data.hasTimeZoneCookie
  };
};

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const repo = vi.hoisted(() => ({ getGameChoice: vi.fn() }));
const smoke = vi.hoisted(() => ({ isLocalGameSmokeSessionEnabled: vi.fn() }));
vi.mock('#lib/server/gameAccessRequestRepo.js', () => repo);
vi.mock('#lib/server/localGameSmokeSession.js', () => smoke);

import { blockGameRequest, isGameRoute } from '../src/lib/server/gameAccess.js';

/** @param {string} routeId @param {{ accept?: string, method?: string, data?: boolean, user?: object | null }} [o] */
const event = (routeId, { accept = '*/*', method = 'GET', data = false, user } = {}) =>
  /** @type {any} */ ({
    route: { id: routeId },
    isDataRequest: data,
    request: new Request('http://localhost/x', { method, headers: { accept } }),
    locals: { auth: async () => (user === null ? null : { user: user ?? { email: 'm' } }) }
  });

describe('game access', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    repo.getGameChoice.mockResolvedValue('declined');
    smoke.isLocalGameSmokeSessionEnabled.mockReturnValue(false);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-04T23:59:59+09:00') });
  });
  afterEach(() => vi.useRealTimers());

  it('recognizes game routes', () => {
    for (const id of ['/games/slot', '/games/slot/comment', '/game/[gameId]'])
      expect(isGameRoute(id)).toBe(true);
    for (const id of ['/', '/games/celebrations', '/board/alarm', '/api/game-notice', null])
      expect(isGameRoute(id)).toBe(false);
  });

  it('sends declined members away from game pages', async () => {
    for (const o of [{ accept: 'text/html,*/*' }, { data: true }])
      await expect(blockGameRequest(event('/games/slot', o))).rejects.toMatchObject({
        status: 303,
        location: '/'
      });
  });

  it('rejects game APIs for declined members', async () => {
    expect((await blockGameRequest(event('/games/slot')))?.status).toBe(403);
    const post = event('/games/slot/comment', { method: 'POST', accept: 'text/html' });
    expect((await blockGameRequest(post))?.status).toBe(403);
  });

  it('leaves everyone else and other pages alone', async () => {
    expect(await blockGameRequest(event('/board/alarm'))).toBeNull();
    expect(await blockGameRequest(event('/games/slot', { user: null }))).toBeNull();
    expect(repo.getGameChoice).not.toHaveBeenCalled();
    for (const choice of [null, 'applied']) {
      repo.getGameChoice.mockResolvedValue(choice);
      expect(await blockGameRequest(event('/games/slot'))).toBeNull();
    }
  });

  it('allows only applicants from Saturday 00:00 KST', async () => {
    vi.setSystemTime(Date.parse('2026-12-05T00:00:00+09:00'));
    for (const choice of ['declined', null]) {
      repo.getGameChoice.mockResolvedValue(choice);
      expect((await blockGameRequest(event('/games/slot')))?.status).toBe(403);
    }
    expect((await blockGameRequest(event('/games/slot', { user: null })))?.status).toBe(403);
    await expect(
      blockGameRequest(event('/game/[gameId]', { user: null, accept: 'text/html' }))
    ).rejects.toMatchObject({ location: '/' });

    repo.getGameChoice.mockResolvedValue('applied');
    expect(await blockGameRequest(event('/games/slot'))).toBeNull();
  });

  it('does not block the local smoke session', async () => {
    vi.setSystemTime(Date.parse('2026-12-06T00:00:00+09:00'));
    smoke.isLocalGameSmokeSessionEnabled.mockReturnValue(true);
    expect(await blockGameRequest(event('/games/slot', { user: null }))).toBeNull();
  });
});

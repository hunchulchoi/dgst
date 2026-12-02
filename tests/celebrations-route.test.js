import { beforeEach, describe, expect, it, vi } from 'vitest';

const repo = vi.hoisted(() => ({ getGameChoice: vi.fn() }));
const cele = vi.hoisted(() => ({ getBoardCelebrations: vi.fn() }));
vi.mock('#lib/server/gameAccessRequestRepo.js', () => repo);
vi.mock('#lib/server/boardCelebrations.js', () => cele);

import { GET } from '../src/routes/games/celebrations/+server.js';

const ITEM = { id: 'rank1:tetris:2026-12-02T00:00:00.000Z', kind: 'rank1', game: 'tetris' };

/** @param {object | null} user */
const call = async (user) => {
  const res = await GET(
    /** @type {any} */ ({ locals: { auth: async () => (user ? { user } : null) } })
  );
  return { body: await res.json(), cache: res.headers.get('cache-control') };
};

describe('board celebrations route', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    cele.getBoardCelebrations.mockResolvedValue([ITEM]);
  });

  it('shows celebrations to members who applied for games', async () => {
    repo.getGameChoice.mockResolvedValue('applied');
    const { body, cache } = await call({ email: 'a@example.com' });
    expect(body.celebrations).toEqual([ITEM]);
    expect(cache).toContain('private');
  });

  it('shows nothing to guests, undecided and declined members', async () => {
    /** @type {Array<[{ email: string } | null, string | null]>} */
    const cases = [
      [null, null],
      [{ email: 'u@example.com' }, null],
      [{ email: 'd@example.com' }, 'declined']
    ];
    for (const [user, choice] of cases) {
      repo.getGameChoice.mockResolvedValue(choice);
      expect((await call(user)).body.celebrations).toEqual([]);
    }
    expect(cele.getBoardCelebrations).not.toHaveBeenCalled();
  });
});

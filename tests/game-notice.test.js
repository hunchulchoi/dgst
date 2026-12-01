import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const repo = vi.hoisted(() => ({
  getGameChoice: vi.fn(),
  saveGameNoticeChoice: vi.fn()
}));
const swal = vi.hoisted(() => ({ swalFire: vi.fn() }));
vi.mock('#lib/server/gameAccessRequestRepo.js', () => repo);
vi.mock('#lib/util/swal.js', () => swal);
vi.mock('#lib/util/logger.js', () => ({ default: { info: vi.fn() } }));

import { GET, POST } from '../src/routes/api/game-notice/+server.js';
import { promptGameNotice } from '../src/lib/util/gameNotice.js';

const member = { email: 'member-hash', nickname: '회원' };

/** @param {object | null} user @param {unknown} [body] */
const event = (user, body) =>
  /** @type {any} */ ({
    locals: { auth: async () => (user ? { user } : null) },
    request: new Request('http://localhost/api/game-notice', {
      method: 'POST',
      body: JSON.stringify(body ?? {})
    })
  });

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-04T23:59:59+09:00') });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('game notice API', () => {
  it('shows only to members who have not answered', async () => {
    repo.getGameChoice.mockResolvedValue(null);
    expect(await (await GET(event(member))).json()).toEqual({ show: true });
    repo.getGameChoice.mockResolvedValue('declined');
    expect(await (await GET(event(member))).json()).toEqual({ show: false });
    expect(await (await GET(event(null))).json()).toEqual({ show: false });
    expect(await (await GET(event({ email: 'x' }))).json()).toEqual({ show: false });
  });

  it('saves the choice and rejects other input', async () => {
    expect((await POST(event(member, { choice: 'applied' }))).status).toBe(200);
    expect(repo.saveGameNoticeChoice).toHaveBeenCalledExactlyOnceWith('member-hash', 'applied');
    await expect(POST(event(member, { choice: 'x' }))).rejects.toMatchObject({ status: 400 });
    await expect(POST(event(null, { choice: 'applied' }))).rejects.toMatchObject({ status: 401 });
  });

  it('closes at Saturday 00:00 KST', async () => {
    vi.setSystemTime(Date.parse('2026-12-05T00:00:00+09:00'));
    expect(await (await GET(event(member))).json()).toEqual({ show: false });
    await expect(POST(event(member, { choice: 'applied' }))).rejects.toMatchObject({ status: 410 });
    expect(repo.saveGameNoticeChoice).not.toHaveBeenCalled();
  });
});

describe('game notice popup', () => {
  /** @param {{ show?: boolean, saved?: boolean }} [options] */
  function stubFetch({ show = true, saved = true } = {}) {
    const fetchMock = vi.fn(async (_url, init) =>
      init?.method === 'POST'
        ? new Response('{}', { status: saved ? 200 : 500 })
        : Response.json({ show })
    );
    vi.stubGlobal('fetch', fetchMock);
    return () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');
  }

  it.each([
    [{ isConfirmed: true }, 'applied'],
    [{ isConfirmed: false, dismiss: 'cancel' }, 'declined']
  ])('saves %o as %s', async (result, choice) => {
    const posts = stubFetch();
    swal.swalFire.mockResolvedValueOnce(result).mockResolvedValue({});
    const onDeclined = vi.fn();
    await promptGameNotice({ onDeclined });
    expect(onDeclined).toHaveBeenCalledTimes(choice === 'declined' ? 1 : 0);
    expect(swal.swalFire.mock.calls[0][0]).toMatchObject({
      confirmButtonText: '신청',
      cancelButtonText: '괜찮습니다',
      allowOutsideClick: false,
      allowEscapeKey: false
    });
    expect(posts()).toHaveLength(1);
    expect(JSON.parse(posts()[0][1].body)).toEqual({ choice });
  });

  it('saves nothing when the popup closes without a button', async () => {
    const posts = stubFetch();
    swal.swalFire.mockResolvedValue({ isConfirmed: false, dismiss: undefined });
    await promptGameNotice();
    expect(posts()).toHaveLength(0);
  });

  it('stays quiet after answering and reports a failed save', async () => {
    stubFetch({ show: false });
    await promptGameNotice();
    expect(swal.swalFire).not.toHaveBeenCalled();

    stubFetch({ saved: false });
    swal.swalFire.mockResolvedValueOnce({ isConfirmed: true }).mockResolvedValue({});
    await promptGameNotice();
    expect(swal.swalFire).toHaveBeenLastCalledWith(expect.objectContaining({ icon: 'error' }));
  });
});

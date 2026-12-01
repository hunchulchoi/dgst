// @ts-nocheck
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const boardList = vi.hoisted(() => ({ getBoardListPayload: vi.fn() }));
vi.mock('#lib/server/boardListLoad.js', () => boardList);
vi.mock('#lib/util/logger.js', () => ({ default: { error: vi.fn() } }));

const { GET } = await import('../src/routes/api/board/[boardId=boardId]/list/+server.js');

const request = (email, search = '?page=2') =>
  GET({
    params: { boardId: 'free' },
    url: new URL(`http://localhost/api/board/free/list${search}`),
    locals: { auth: async () => (email ? { user: { email } } : null) }
  });

describe('board list refresh API', () => {
  beforeEach(() => {
    boardList.getBoardListPayload.mockReset().mockResolvedValue({ articles: [], pageNo: 2 });
  });

  it('returns the requested page for the viewer without caching', async () => {
    const res = await request('member@example.com');
    expect(boardList.getBoardListPayload).toHaveBeenCalledWith('free', 2, 'member@example.com');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(await res.json()).toEqual({ articles: [], pageNo: 2 });
  });

  it('leaves author emails out', async () => {
    boardList.getBoardListPayload.mockResolvedValue({
      articles: [{ _id: 'a', email: 'author@example.com' }]
    });
    expect(await (await request(null)).json()).toEqual({ articles: [{ _id: 'a' }] });
  });

  it('treats visitors as anonymous and defaults to page 1', async () => {
    await request(null, '');
    expect(boardList.getBoardListPayload).toHaveBeenCalledWith('free', 1, undefined);
  });

  it('answers 500 when the list cannot be loaded', async () => {
    boardList.getBoardListPayload.mockRejectedValue(new Error('db'));
    expect((await request(null)).status).toBe(500);
  });
});

describe('article page list refresh', () => {
  const page = readFileSync(
    'src/routes/board/[boardId=boardId]/[[pageNo=integer]]/[articleId]/+page.svelte',
    'utf8'
  );

  it('refreshes the list after comments reload and renders the refreshed list', () => {
    const body = page.slice(page.indexOf('async function comments()'));
    expect(body.slice(0, body.indexOf('} catch'))).toContain('refreshBoardList()');
    expect(page).toContain('<BoardList data={listData}');
  });
});

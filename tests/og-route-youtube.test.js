import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const cache = vi.hoisted(() => ({ getJson: vi.fn(), setJson: vi.fn() }));
vi.mock('#lib/server/cache/pgCache.js', () => cache);
vi.mock('#lib/server/fetchUrlSafety.js', () => ({
  assertSafeFetchUrl: async (/** @type {string} */ u) => ({ ok: true, url: new URL(u) })
}));
vi.mock('#lib/util/logger.js', () => ({ default: { warn: vi.fn(), error: vi.fn() } }));

import { POST } from '../src/routes/api/og/+server.js';

const SHORTS = 'https://youtube.com/shorts/CK_bT794qtQ?si=k5qSm14P4EeeG5Lm';

/** @param {string} url */
const call = async (url) => {
  const res = await POST(
    /** @type {any} */ ({
      request: new Request('http://x/api/og', { method: 'POST', body: JSON.stringify({ url }) }),
      locals: { auth: async () => ({ user: { nickname: 'n' } }) }
    })
  );
  return res.json();
};

const oembed = () =>
  new Response(JSON.stringify({ title: '쇼츠 제목', author_name: '채널' }), {
    headers: { 'content-type': 'application/json' }
  });

describe('/api/og YouTube titles', () => {
  /** @type {import('vitest').MockInstance} */
  let fetchMock;
  beforeEach(() => {
    vi.resetAllMocks();
    cache.getJson.mockResolvedValue(null);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    fetchMock = vi.spyOn(globalThis, 'fetch');
  });
  afterEach(() => vi.restoreAllMocks());

  it('retries oEmbed once when YouTube is slow', async () => {
    fetchMock
      .mockRejectedValueOnce(new Error('The operation was aborted due to timeout'))
      .mockResolvedValueOnce(oembed());
    const og = await call(SHORTS);
    expect(og.title).toBe('쇼츠 제목');
    expect(og.fallback).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('marks the result as fallback so the editor keeps the title', async () => {
    fetchMock.mockRejectedValue(new Error('The operation was aborted due to timeout'));
    const og = await call(SHORTS);
    expect(og).toMatchObject({ title: 'youtube.com', fallback: true });
    // oEmbed 두 번만, YouTube HTML 페이지는 요청하지 않음
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(cache.setJson).not.toHaveBeenCalled();
  });

  it('does not retry a video YouTube refuses', async () => {
    fetchMock.mockResolvedValue(new Response('Not Found', { status: 404 }));
    const og = await call(SHORTS);
    expect(og.fallback).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('marks failed non-YouTube pages as fallback too', async () => {
    fetchMock.mockRejectedValue(new Error('fetch failed'));
    const og = await call('https://example.com/a');
    expect(og).toMatchObject({ title: 'example.com', fallback: true });
    expect(cache.setJson).not.toHaveBeenCalled();
  });

  it('short-caches deterministic 4xx bot-blocked responses (e.g. HTTP 418) and preserves fallback flag on hit', async () => {
    const blockedUrl = 'https://search.shopping.naver.com/catalog/52628065036';
    fetchMock.mockResolvedValue(new Response('teapot', { status: 418 }));
    const og = await call(blockedUrl);
    expect(og).toMatchObject({ title: 'search.shopping.naver.com', fallback: true });
    expect(cache.setJson).toHaveBeenCalledWith(
      `og_cache:${blockedUrl}`,
      expect.objectContaining({ fallback: true }),
      900,
      'og'
    );

    cache.getJson.mockResolvedValueOnce(og);
    const cachedOg = await call(blockedUrl);
    expect(cachedOg).toMatchObject({ title: 'search.shopping.naver.com', fallback: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

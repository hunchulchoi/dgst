import { describe, expect, it, vi } from 'vitest';

vi.mock('#lib/server/minioStorage.js', () => ({
  getUploadObject: vi.fn(),
  statUploadObject: vi.fn()
}));

import {
  imageObjectKey,
  siteImagePaths,
  toSiteImagePath
} from '../src/lib/server/mcp/botImages.js';

describe('bot image paths', () => {
  it('accepts site images with Korean file names', () => {
    const src = '/images/jjal/2026/12/2/ghebms9z_스크린샷_2026__1796176239596.webp';
    expect(toSiteImagePath(src)).toBe(src);
    expect(toSiteImagePath(`https://www.dgst.me${src}`)).toBe(src);
    expect(siteImagePaths(`<div><img src="${src}" alt="" /></div>`)).toEqual([src]);
  });

  it('still accepts plain and %-encoded names', () => {
    expect(toSiteImagePath('/images/profiles/2026/2/18/a_b-1.animated.webp')).toBe(
      '/images/profiles/2026/2/18/a_b-1.animated.webp'
    );
    expect(toSiteImagePath('/images/a/%EB%8D%B0%EA%B2%8C.webp')).toBe(
      '/images/a/%EB%8D%B0%EA%B2%8C.webp'
    );
  });

  it('rejects other sites, traversal and odd characters', () => {
    for (const src of [
      'https://evil.example/images/a.webp',
      '/images/../etc/passwd',
      '/images/a b.webp',
      '/images/a.webp?x=1',
      '/images/a"b.webp',
      '/static/a.webp'
    ])
      expect(toSiteImagePath(src)).toBeNull();
  });

  it('looks up the decoded storage key like the image route does', () => {
    expect(imageObjectKey('/images/a/%EB%8D%B0%EA%B2%8C.webp')).toBe('a/데게.webp');
    expect(imageObjectKey('/images/jjal/스크린샷.webp')).toBe('jjal/스크린샷.webp');
    expect(imageObjectKey('/images/a/100%.webp')).toBe('a/100%.webp');
  });
});

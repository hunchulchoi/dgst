import { describe, expect, it } from 'vitest';
import { formatDisplayUrl, linkifyPlainUrls } from '../src/lib/util/linkifyPlainUrls.js';

describe('formatDisplayUrl', () => {
  it('keeps short URLs unchanged', () => {
    expect(formatDisplayUrl('https://naver.me/xuFj11EV')).toBe('https://naver.me/xuFj11EV');
    expect(formatDisplayUrl('https://example.com/post')).toBe('https://example.com/post');
  });

  it('shortens long Naver Shopping tracking URLs to host + path with ellipsis', () => {
    const url =
      'https://search.shopping.naver.com/catalog/52628065036?cat_id=50001601&frm=NVSCPRO&query=%EC%83%8C%EB%94%94%EC%8A%A4%ED%81%AC+1%ED%85%8C%EB%9D%BC&NaPm=ct%3Dmxsimbug';
    expect(formatDisplayUrl(url)).toBe('search.shopping.naver.com/catalog/52628065036…');
  });

  it('truncates very long paths cleanly within maxLength', () => {
    const url =
      'https://www.example.com/very/long/path/segment/with/many/parts/that/exceeds/fifty/chars';
    const out = formatDisplayUrl(url);
    expect(out.length).toBeLessThanOrEqual(50);
    expect(out.startsWith('example.com/very/long/')).toBe(true);
    expect(out.endsWith('…')).toBe(true);
  });

  it('decodes percent-encoded Korean paths safely', () => {
    const url =
      'https://ko.wikipedia.org/wiki/%EB%8C%80%ED%95%9C%EB%AF%BC%EA%B5%AD?utm_source=test&utm_medium=share';
    expect(formatDisplayUrl(url)).toBe('ko.wikipedia.org/wiki/대한민국…');
  });
});

describe('linkifyPlainUrls', () => {
  it('preserves full href while displaying shortened label and title tooltip', () => {
    const longUrl =
      'https://search.shopping.naver.com/catalog/52628065036?cat_id=50001601&amp;frm=NVSCPRO&amp;query=test';
    const html = linkifyPlainUrls(`${longUrl} 비싸서 몬 버려유`);
    expect(html).toContain(
      'href="https://search.shopping.naver.com/catalog/52628065036?cat_id=50001601&amp;frm=NVSCPRO&amp;query=test"'
    );
    expect(html).toContain(
      'title="https://search.shopping.naver.com/catalog/52628065036?cat_id=50001601&amp;frm=NVSCPRO&amp;query=test"'
    );
    expect(html).toContain('>search.shopping.naver.com/catalog/52628065036…</a>');
    expect(html).toContain(' 비싸서 몬 버려유');
  });

  it('does not touch URLs already inside anchor tags', () => {
    const existing = '<a href="https://example.com/long">https://example.com/long</a>';
    expect(linkifyPlainUrls(existing)).toBe(existing);
  });
});

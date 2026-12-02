import { describe, expect, it } from 'vitest';

import {
  isYouTubeUrl,
  ogFromYouTubeOEmbed,
  youTubeOEmbedUrl
} from '../src/lib/server/ogMetadata.js';

describe('YouTube link titles', () => {
  it('recognizes YouTube links, including shorts and youtu.be', () => {
    expect(isYouTubeUrl('https://youtube.com/shorts/IjRhRZDZjas?si=abc')).toBe(true);
    expect(isYouTubeUrl('https://youtu.be/gXAKrwlpPA4')).toBe(true);
    expect(isYouTubeUrl('https://m.youtube.com/watch?v=dQw4w9WgXcQ')).toBe(true);
    expect(isYouTubeUrl('https://notyoutube.com/watch?v=x')).toBe(false);
    expect(isYouTubeUrl('https://youtube.com.evil.example/watch')).toBe(false);
    expect(isYouTubeUrl('not a url')).toBe(false);
  });

  it('always asks the fixed YouTube oEmbed endpoint', () => {
    const endpoint = new URL(youTubeOEmbedUrl('https://youtu.be/abc?si=1&x=2'));
    expect(endpoint.origin).toBe('https://www.youtube.com');
    expect(endpoint.pathname).toBe('/oembed');
    expect(endpoint.searchParams.get('url')).toBe('https://youtu.be/abc?si=1&x=2');
  });

  it('uses the video title, channel and thumbnail', () => {
    const og = ogFromYouTubeOEmbed(
      {
        title: '12월 1일에 꼭 봐야하는 영상',
        author_name: '국뽕찬다',
        thumbnail_url: 'https://i.ytimg.com/vi/IjRhRZDZjas/hq2.jpg',
        provider_name: 'YouTube'
      },
      'https://youtube.com/shorts/IjRhRZDZjas'
    );
    expect(og).toEqual({
      title: '12월 1일에 꼭 봐야하는 영상',
      description: '국뽕찬다',
      image: 'https://i.ytimg.com/vi/IjRhRZDZjas/hq2.jpg',
      url: 'https://youtube.com/shorts/IjRhRZDZjas',
      siteName: 'YouTube',
      favicon: ''
    });
  });

  it('gives up when oEmbed has no title so the page fetch can try', () => {
    expect(ogFromYouTubeOEmbed({}, 'https://youtu.be/abc')).toBeNull();
    expect(ogFromYouTubeOEmbed({ title: '  ' }, 'https://youtu.be/abc')).toBeNull();
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildGeminiYoutubeParts,
  describeYoutube,
  fetchYoutubeDetails,
  formatYoutubeContextBlock,
  GEMINI_YOUTUBE_FPS,
  GEMINI_YOUTUBE_MAX_SECONDS,
  isRichTranscript,
  parseTimedTextXml,
  truncateTranscript,
  youtubeIdFromUrl,
  youtubeIds,
  youtubeWatchUrl
} from '../src/lib/server/mcp/botYoutube.js';

afterEach(() => vi.unstubAllGlobals());

describe('bot youtube', () => {
  it('extracts video ids from embeds, links and shorts', () => {
    expect(youtubeIdFromUrl('https://www.youtube.com/embed/AbizqujZr90')).toBe('AbizqujZr90');
    expect(youtubeIdFromUrl('https://youtu.be/pV0Pl4WQ59I?t=3')).toBe('pV0Pl4WQ59I');
    expect(youtubeIdFromUrl('https://m.youtube.com/watch?v=QVcbSssI-8M&amp;t=1')).toBe(
      'QVcbSssI-8M'
    );
    expect(youtubeIdFromUrl('https://www.youtube.com/shorts/QVcbSssI-8M')).toBe('QVcbSssI-8M');
    expect(youtubeIdFromUrl('https://evil.example/embed/AbizqujZr90')).toBeNull();
    expect(youtubeIdFromUrl('https://www.youtube.com/embed/short')).toBeNull();
    expect(
      youtubeIds(
        '<iframe src="https://www.youtube.com/embed/AbizqujZr90"></iframe> https://youtu.be/AbizqujZr90'
      )
    ).toEqual(['AbizqujZr90']);
  });

  it('replaces youtube iframes with title and channel', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ title: '인스타360 리뷰', author_name: '코왕' })
      })
    );
    const { html, videos } = await describeYoutube(
      '<p>이거 봐</p><iframe src="https://www.youtube.com/embed/AbizqujZr90" width="560"></iframe><iframe src="https://player.example/x"></iframe>'
    );
    expect(html).toContain('[유튜브 1: "인스타360 리뷰" - 코왕]');
    expect(html).toContain('player.example');
    expect(videos).toEqual([
      {
        n: 1,
        id: 'AbizqujZr90',
        info: { id: 'AbizqujZr90', title: '인스타360 리뷰', channel: '코왕' }
      }
    ]);
  });

  it('builds Gemini YouTube fileData parts with duration and fps caps', () => {
    expect(GEMINI_YOUTUBE_MAX_SECONDS).toBe(60);
    const url = youtubeWatchUrl('AbizqujZr90');
    expect(url).toBe('https://www.youtube.com/watch?v=AbizqujZr90');
    expect(buildGeminiYoutubeParts([{ url, label: '유튜브 1 ("인스타360 리뷰" - 코왕)' }])).toEqual(
      [
        { text: '첨부 유튜브 영상 1: 유튜브 1 ("인스타360 리뷰" - 코왕)' },
        {
          fileData: { fileUri: 'https://www.youtube.com/watch?v=AbizqujZr90' },
          videoMetadata: {
            endOffset: `${GEMINI_YOUTUBE_MAX_SECONDS}s`,
            fps: GEMINI_YOUTUBE_FPS
          }
        }
      ]
    );
    expect(buildGeminiYoutubeParts([])).toEqual([]);
  });

  it('parses timedtext XML and classifies rich speech transcripts vs music/short clips', () => {
    const xml =
      '<?xml version="1.0" encoding="utf-8" ?><timedtext format="3"><body><p><s>안녕 &amp; 반가워요</s><s> &#39;리뷰&#39; 시작합니다.</s></p></body></timedtext>';
    expect(parseTimedTextXml(xml)).toBe("안녕 & 반가워요 '리뷰' 시작합니다.");

    const longSpeech = '오늘은 카메라 렌즈 화질과 AF 성능을 실제 야외 촬영 결과물로 비교해 보겠습니다. '.repeat(
      10
    );
    expect(isRichTranscript(longSpeech)).toBe(true);
    expect(isRichTranscript('[음악] [노래] 사랑을 할 때만 피는 꽃 [음악]')).toBe(false);
    expect(isRichTranscript('да')).toBe(false);
    expect(isRichTranscript('')).toBe(false);

    const truncated = truncateTranscript('가'.repeat(300) + '나'.repeat(300), 100);
    expect(truncated).toContain('[...]');
    expect(truncated.startsWith('가')).toBe(true);
    expect(truncated.endsWith('나')).toBe(true);
    expect(truncated.length).toBeLessThanOrEqual(100);
  });

  it('fetches YouTube details (description + transcript) and formats context block', async () => {
    const speech = '이번 영상에서는 여명의 눈동자 작품의 역사적 배경과 연출을 자세히 다뤄보겠습니다. '.repeat(
      8
    );
    const fetchMock = vi.fn(async (url) => {
      const s = String(url);
      if (s.includes('/watch?v=')) {
        return { ok: true, text: async () => '{"INNERTUBE_API_KEY":"fake_key_123"}' };
      }
      if (s.includes('/youtubei/v1/player')) {
        return {
          ok: true,
          json: async () => ({
            playabilityStatus: { status: 'OK' },
            videoDetails: {
              title: '드라마 리뷰',
              author: '리뷰채널',
              lengthSeconds: '698',
              shortDescription: '역사 드라마 핵심 요약입니다.'
            },
            captions: {
              playerCaptionsTracklistRenderer: {
                captionTracks: [
                  { languageCode: 'en', kind: 'asr', baseUrl: 'https://yt.test/cap-en' },
                  { languageCode: 'ko', kind: 'asr', baseUrl: 'https://yt.test/cap-ko' }
                ]
              }
            }
          })
        };
      }
      if (s === 'https://yt.test/cap-ko') {
        return {
          ok: true,
          text: async () => `<timedtext format="3"><body><p><s>${speech}</s></p></body></timedtext>`
        };
      }
      return { ok: false };
    });
    vi.stubGlobal('fetch', fetchMock);

    const details = await fetchYoutubeDetails('XLs4WQ8a0q1');
    expect(details).not.toBeNull();
    expect(details?.lengthSeconds).toBe(698);
    expect(details?.description).toBe('역사 드라마 핵심 요약입니다.');
    expect(details?.hasRichTranscript).toBe(true);
    expect(details?.transcript).toContain('여명의 눈동자');

    const block = formatYoutubeContextBlock([
      { label: '유튜브 1 ("드라마 리뷰" - 리뷰채널)', details }
    ]);
    expect(block).toContain('<유튜브 참고 정보>');
    expect(block).toContain('11:38');
    expect(block).toContain('설명: 역사 드라마 핵심 요약입니다.');
    expect(block).toContain('자막 발췌:');
    expect(formatYoutubeContextBlock([{ label: 'empty', details: null }])).toBe('');
  });

  it('extracts hidden data-yt-summary and data-yt-duration from iframe even when visible quote is removed', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ title: '여명의 눈동자 리뷰', author_name: '총충카' })
      })
    );
    const { html, videos } = await describeYoutube(
      '<iframe src="https://www.youtube.com/embed/XLs4WQ8a0qg" data-yt-summary="일제강점기부터 6.25까지 다룬 드라마입니다. / 1~4화 주요 장면을 소개합니다." data-yt-duration="36:28"></iframe>'
    );
    expect(html).toContain(
      '[유튜브 1: "여명의 눈동자 리뷰" - 총충카 (36:28) | 요약: 일제강점기부터 6.25까지 다룬 드라마입니다. / 1~4화 주요 장면을 소개합니다.]'
    );
    expect(videos[0]).toMatchObject({
      id: 'XLs4WQ8a0qg',
      summary: '일제강점기부터 6.25까지 다룬 드라마입니다. / 1~4화 주요 장면을 소개합니다.',
      duration: '36:28'
    });
  });
});

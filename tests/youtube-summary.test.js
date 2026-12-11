import { beforeEach, describe, expect, it, vi } from 'vitest';

const cache = vi.hoisted(() => ({ getJson: vi.fn(), setJson: vi.fn() }));
const summaryMock = vi.hoisted(() => ({ summarizeYoutubeVideo: vi.fn() }));

vi.mock('#lib/server/cache/pgCache.js', () => cache);
vi.mock('#lib/util/logger.js', () => ({ default: { warn: vi.fn(), error: vi.fn() } }));
vi.mock('#lib/server/youtubeSummary.js', async (orig) => {
  const actual = /** @type {typeof import('../src/lib/server/youtubeSummary.js')} */ (await orig());
  return {
    ...actual,
    summarizeYoutubeVideo: summaryMock.summarizeYoutubeVideo
  };
});

import { sanitizeArticleContent } from '../src/lib/server/sanitizeArticleContent.js';
import { POST } from '../src/routes/api/og/youtube-summary/+server.js';

const {
  extractRichDescription,
  formatYoutubeDuration,
  normalizeSummaryLines,
  summarizeYoutubeVideo: realSummarizeYoutubeVideo
} = /** @type {typeof import('../src/lib/server/youtubeSummary.js')} */ (
  await vi.importActual('../src/lib/server/youtubeSummary.js')
);

const VIDEO_URL = 'https://www.youtube.com/watch?v=XLs4WQ8a0qg';

/** @param {Record<string, unknown>} body @param {boolean} [authed] */
const callPost = async (body, authed = true) =>
  POST(
    /** @type {any} */ ({
      request: new Request('http://x/api/og/youtube-summary', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
      }),
      locals: { auth: async () => (authed ? { user: { nickname: 'choi' } } : null) }
    })
  );

describe('youtubeSummary helper', () => {
  it('formats duration and normalizes bullet lines', () => {
    expect(formatYoutubeDuration(698)).toBe('11:38');
    expect(formatYoutubeDuration(3665)).toBe('1:01:05');
    expect(formatYoutubeDuration(0)).toBe('');

    expect(
      normalizeSummaryLines([
        '- 첫 번째 요약입니다.',
        '* 두 번째 요약입니다.',
        '3. 세 번째입니다.',
        '4. 제외'
      ])
    ).toEqual(['첫 번째 요약입니다.', '두 번째 요약입니다.', '세 번째입니다.']);
  });

  it('skips Gemini call when transcript is not rich', async () => {
    const fetcher = vi.fn();
    const res = await realSummarizeYoutubeVideo(VIDEO_URL, {
      apiKey: 'test-key',
      fetcher,
      getDetails: async () => ({
        id: 'XLs4WQ8a0qg',
        title: '노래 쇼츠',
        channel: '뮤직',
        lengthSeconds: 29,
        description: '',
        transcript: '[음악]',
        hasRichTranscript: false
      })
    });
    expect(res).toEqual({
      videoId: 'XLs4WQ8a0qg',
      skipped: true,
      reason: 'no_rich_transcript',
      durationLabel: '0:29',
      lines: []
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('calls Gemini and parses structured summary lines', async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  { text: 'thinking...', thought: true },
                  {
                    text: JSON.stringify({
                      lines: ['드라마 핵심 배경을 설명합니다.', '1~4화 주요 장면을 정리합니다.']
                    })
                  }
                ]
              }
            }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const res = await realSummarizeYoutubeVideo(VIDEO_URL, {
      apiKey: 'test-key',
      fetcher,
      getDetails: async () => ({
        id: 'XLs4WQ8a0qg',
        title: '여명의 눈동자 리뷰',
        channel: '리뷰채널',
        lengthSeconds: 2188,
        description: '역사 드라마 리뷰',
        transcript: '긴 자막 내용 '.repeat(60),
        hasRichTranscript: true
      })
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({
      videoId: 'XLs4WQ8a0qg',
      skipped: false,
      durationLabel: '36:28',
      lines: ['드라마 핵심 배경을 설명합니다.', '1~4화 주요 장면을 정리합니다.']
    });
  });

  it('summarizes short narrated clips whose transcript is between 100 and 249 chars', async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      lines: [
                        '학생들이 선생님의 과거 사진을 찾아 사인을 요청합니다.',
                        '선생님들이 각기 다른 반응을 보이며 웃음을 자아냅니다.'
                      ]
                    })
                  }
                ]
              }
            }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const shortNarration =
      '청순해 보이기만 하던 선생님의 과거 사진을 구한 학생은 [음악] 사인을 부탁했고 다른 선생님에게도 강제로 시간 여행을 시켜주는데요. 모든 선생님들은 까맣게 잊고 살던 과거 사진에 각양각색 리액션을 보여줬습니다.';
    const res = await realSummarizeYoutubeVideo(VIDEO_URL, {
      apiKey: 'test-key',
      fetcher,
      getDetails: async () => ({
        id: 'XLs4WQ8a0qg',
        title: '담임쌤들 과거 사진을 파묘하자 벌어진 일',
        channel: '쇼츠채널',
        lengthSeconds: 36,
        description: '',
        transcript: shortNarration,
        hasRichTranscript: false
      })
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({
      videoId: 'XLs4WQ8a0qg',
      skipped: false,
      durationLabel: '0:36',
      lines: [
        '학생들이 선생님의 과거 사진을 찾아 사인을 요청합니다.',
        '선생님들이 각기 다른 반응을 보이며 웃음을 자아냅니다.'
      ]
    });
  });

  it('extracts substantive prose descriptions and filters promo/music descriptions', () => {
    const newsDesc =
      '문학동네 계열 인문·사회과학 출판사 글항아리가 최근 출간한 책의 영어 원문 전체를 AI로 번역하고 가짜 번역가를 내세웠던 사실이 뒤늦게 드러났습니다. 출판사 측은 판매를 중단하고 전문 번역자를 섭외해 재출간하겠다고 사과했습니다. #문학동네 #글항아리 https://example.com/news';
    expect(extractRichDescription(newsDesc)).toContain('글항아리가 최근 출간한');
    expect(extractRichDescription(newsDesc)).not.toContain('#문학동네');
    expect(extractRichDescription(newsDesc)).not.toContain('https://');

    expect(
      extractRichDescription(
        'Soundtrack from the 1992 Ridley Scott film "1492: Conquest of Paradise," with Gerard Depardieu and others. HD Film Tributes channel.'
      )
    ).toBe('');
    expect(
      extractRichDescription(
        'Music video by Vangelis performing Chariots Of Fire. (C) 1981 Universal Music International BV http://vevo.ly/icpo2E'
      )
    ).toBe('');
    expect(
      extractRichDescription(
        '#가수아이큐 #음악 ★연안부두 라이브 https://youtu.be/abc ★트로트특집 https://youtu.be/def'
      )
    ).toBe('');
    expect(
      extractRichDescription(
        '대학 교양 수업에서 처음 만난 두 남녀 첫만남부터 데이트를 하자구요??!! #대학교 #데이트 #브이로그'
      )
    ).toBe('');
  });

  it('falls back to rich description when captions are absent', async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      lines: [
                        '글항아리 출판사가 AI 번역과 가짜 번역가 표기 논란으로 사과했습니다.',
                        '출판사는 판매를 중단하고 전문 번역가로 재출간하기로 했습니다.'
                      ]
                    })
                  }
                ]
              }
            }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const res = await realSummarizeYoutubeVideo(VIDEO_URL, {
      apiKey: 'test-key',
      fetcher,
      getDetails: async () => ({
        id: 'XLs4WQ8a0qg',
        title: 'AI로 번역하고 가짜 번역자 내세웠다 [자막뉴스]',
        channel: '채널A',
        lengthSeconds: 58,
        description:
          '문학동네 계열 인문·사회과학 출판사 글항아리가 최근 출간한 책의 영어 원문 전체를 AI로 번역하고 가짜 번역가를 내세웠던 사실이 뒤늦게 드러났습니다. 출판사는 판매를 중단하고 전문 번역자를 섭외해 다시 출간하기로 했습니다. #문학동네 #글항아리',
        transcript: '',
        hasRichTranscript: false
      })
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({
      videoId: 'XLs4WQ8a0qg',
      skipped: false,
      durationLabel: '0:58',
      lines: [
        '글항아리 출판사가 AI 번역과 가짜 번역가 표기 논란으로 사과했습니다.',
        '출판사는 판매를 중단하고 전문 번역가로 재출간하기로 했습니다.'
      ]
    });
  });

  it('returns skipped when description fallback yields empty lines from Gemini', async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ lines: [] }) }] } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const res = await realSummarizeYoutubeVideo(VIDEO_URL, {
      apiKey: 'test-key',
      fetcher,
      getDetails: async () => ({
        id: 'XLs4WQ8a0qg',
        title: '채널 소개',
        channel: '채널',
        lengthSeconds: 120,
        description:
          '안녕하세요 이 채널은 매일 다양한 음악과 라이브 방송을 들려드리는 공간입니다. 구독과 좋아요, 알림 설정 부탁드리며 멤버십에 가입하시면 매주 신청곡과 비하인드 영상 등 다양한 혜택을 드립니다. 앞으로도 많은 관심과 응원 부탁드립니다.',
        transcript: '',
        hasRichTranscript: false
      })
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(res).toEqual({
      videoId: 'XLs4WQ8a0qg',
      skipped: true,
      reason: 'no_substantive_description',
      durationLabel: '2:00',
      lines: []
    });
  });
});

describe('POST /api/og/youtube-summary', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    cache.getJson.mockResolvedValue(null);
  });

  it('rejects unauthenticated requests with 401', async () => {
    const res = await callPost({ url: VIDEO_URL }, false);
    expect(res.status).toBe(401);
  });

  it('returns cached summary without invoking Gemini', async () => {
    cache.getJson.mockResolvedValue({
      videoId: 'XLs4WQ8a0qg',
      skipped: false,
      durationLabel: '36:28',
      lines: ['캐시된 요약입니다.', '두 번째 줄입니다.']
    });
    const res = await callPost({ url: VIDEO_URL });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      videoId: 'XLs4WQ8a0qg',
      skipped: false,
      durationLabel: '36:28',
      lines: ['캐시된 요약입니다.', '두 번째 줄입니다.'],
      cached: true
    });
    expect(summaryMock.summarizeYoutubeVideo).not.toHaveBeenCalled();
  });

  it('generates and caches summary for 7 days', async () => {
    summaryMock.summarizeYoutubeVideo.mockResolvedValue({
      videoId: 'XLs4WQ8a0qg',
      skipped: false,
      durationLabel: '36:28',
      lines: ['핵심 요약 1입니다.', '핵심 요약 2입니다.']
    });
    const res = await callPost({ url: VIDEO_URL });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      videoId: 'XLs4WQ8a0qg',
      skipped: false,
      durationLabel: '36:28',
      lines: ['핵심 요약 1입니다.', '핵심 요약 2입니다.'],
      cached: false
    });
    expect(cache.setJson).toHaveBeenCalledWith(
      'XLs4WQ8a0qg',
      {
        videoId: 'XLs4WQ8a0qg',
        skipped: false,
        durationLabel: '36:28',
        lines: ['핵심 요약 1입니다.', '핵심 요약 2입니다.']
      },
      7 * 24 * 3600,
      'yt_summary'
    );
  });

  it('skips non-YouTube URLs cleanly', async () => {
    const res = await callPost({ url: 'https://example.com/post' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ skipped: true, lines: [], durationLabel: '' });
  });

  it('preserves hidden data-yt-summary and data-yt-duration attributes through article sanitizer', () => {
    const raw =
      '<iframe src="https://www.youtube.com/embed/XLs4WQ8a0qg" data-yt-summary="핵심 1입니다. / 핵심 2입니다." data-yt-duration="36:28" width="560" height="315"></iframe>';
    const sanitized = sanitizeArticleContent(raw);
    expect(sanitized).toContain('data-yt-summary="핵심 1입니다. / 핵심 2입니다."');
    expect(sanitized).toContain('data-yt-duration="36:28"');
  });
});

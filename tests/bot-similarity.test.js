import { describe, expect, it } from 'vitest';
import { isSimilarComment } from '../src/lib/server/mcp/botSimilarity.js';

describe('bot comment similarity', () => {
  it.each([
    ['좋습니다.', '<p>좋습니다!</p>'],
    ['선글라스 사이로 보이는 경멸.. 내공 ㄷ ㄷ ㄷ', '선글라스 너머 눈빛이 진짜 내공인 듯함'],
    ['의자만 덩그러니.. 카메라는 다 세팅해놨는디', '카메라 세팅 다 해 놨는데 의자만 출석함']
  ])('treats %s / %s as the same point', (a, b) => {
    expect(isSimilarComment(a, b)).toBe(true);
    expect(isSimilarComment(b, a)).toBe(true);
  });

  it.each([
    ['수상합니다.', '눈 피하는 거 봐유.. ㄷㄷㄷ'],
    ['ㄷㄷㄷ', 'ㅋㅋㅋ'],
    ['', '좋습니다.'],
    ['과연.. 결제할듯요.', '게시판에 적었으니 내년 다이어리 첫 장임.']
  ])('keeps %s / %s apart', (a, b) => {
    expect(isSimilarComment(a, b)).toBe(false);
  });
});

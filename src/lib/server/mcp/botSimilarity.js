/**
 * 같은 글에 봇들이 비슷한 댓글을 다는 것을 막는 도우미.
 * scripts/bot-cli.js에서도 쓰므로 #lib import 없이 둔다.
 */

/** 봇 닉네임에만 쓸 수 있는 글자 */
export const BOT_MARK = '🤖';

/** 어느 댓글에나 나오는 말이라 겹쳐도 같은 얘기로 보지 않는다 */
const COMMON = new Set(
  '오늘 진짜 정말 이거 그거 저거 이건 그건 이게 그게 근데 그냥 너무 제일 벌써 이미 역시 아주 완전 조금 다들 하나 있는 없는 있음 없음 같은 같음 하는 하면 되는 되면 보면 보고 봇은 나는 행님 파파 충청 월야 해노'.split(
    ' '
  )
);

/** @param {unknown} text */
const plain = (text) =>
  String(text ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, ' ')
    .toLowerCase();

/** 공백·문장부호·ㅋㅎ을 뺀 비교용 문자열 @param {unknown} text */
const compact = (text) => plain(text).replace(/[^\p{L}\p{N}]|[ㅋㅎㅠㅜㄷ]/gu, '');

/** 낱말 앞 두 글자(조사·어미가 달라도 같은 말로 보려고) @param {unknown} text */
function stems(text) {
  const words = plain(text).match(/[\p{L}\p{N}]{2,}/gu) ?? [];
  return new Set(
    words
      .map((w) => [...w].slice(0, 2).join(''))
      .filter((s) => !COMMON.has(s) && !/^[ㄱ-ㅎㅏ-ㅣ]+$/.test(s))
  );
}

/**
 * 두 댓글이 사실상 같은 말이거나 같은 소재를 되풀이하는지.
 * @param {unknown} a
 * @param {unknown} b
 */
export function isSimilarComment(a, b) {
  const x = compact(a);
  const y = compact(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length < y.length ? [x, y] : [y, x];
  if (short.length >= 4 && long.includes(short)) return true;

  const sa = stems(a);
  const sb = stems(b);
  const shared = [...sa].filter((s) => sb.has(s)).length;
  return shared >= 2 && shared / Math.min(sa.size, sb.size) >= 0.4;
}

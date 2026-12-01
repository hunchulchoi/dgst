/**
 * 화면으로 보내는 글·댓글에서 회원 이메일을 뺀다.
 * 내 것인지(mine), 내가 따봉했는지(liked)만 알려준다.
 *
 * @template {Record<string, unknown>} T
 * @param {T & { email?: string | null, modifiedEmail?: string | null, likes?: string[] | null }} item
 * @param {string | null | undefined} viewerEmail
 * @returns {Omit<T, 'email' | 'modifiedEmail' | 'likes'> & { mine: boolean, liked: boolean }}
 */
export function forViewer(item, viewerEmail) {
  const { email, likes, ...rest } = item;
  delete rest.modifiedEmail;
  return /** @type {any} */ ({
    ...rest,
    mine: Boolean(viewerEmail && email === viewerEmail),
    liked: Boolean(viewerEmail && likes?.includes(viewerEmail))
  });
}

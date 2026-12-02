import { createHmac, randomBytes } from 'node:crypto';

/** 서버가 다시 뜰 때마다 바뀌어, 구분값에서 이메일을 되짚을 수 없다 */
const SALT = randomBytes(32);

/** @param {string} email */
function memberKey(email) {
  return createHmac('sha256', SALT).update(email).digest('base64url').slice(0, 16);
}

/**
 * 화면으로 보내는 랭킹에서 회원 이메일을 뺀다.
 * `_id`는 같은 회원을 알아보는 구분값, `mine`은 내 순위인지다.
 *
 * @template {{ _id: string, email?: string | null }} T
 * @param {T[]} rows `_id`가 이메일인 랭킹
 * @param {string | null | undefined} viewerEmail
 * @returns {Array<Omit<T, 'email'> & { _id: string, mine: boolean }>}
 */
export function publicRank(rows, viewerEmail) {
  return rows.map((row) => {
    const { email: _email, ...rest } = row;
    void _email;
    return {
      ...rest,
      _id: memberKey(row._id),
      mine: Boolean(viewerEmail && row._id === viewerEmail)
    };
  });
}

import { getPrisma } from '#lib/database/prisma.js';

/**
 * 안내 팝업에서 고른 값. 아직 답하지 않았으면 null.
 * @param {string} email
 * @returns {Promise<string | null>}
 */
export async function getGameChoice(email) {
  const row = await getPrisma().gameAccessRequest.findUnique({
    where: { email },
    select: { choice: true }
  });
  return row?.choice ?? null;
}

/**
 * 첫 선택만 저장한다. 다른 탭에서 먼저 답했으면 그대로 둔다.
 * @param {string} email
 * @param {'applied' | 'declined'} choice
 */
export async function saveGameNoticeChoice(email, choice) {
  await getPrisma().gameAccessRequest.createMany({
    data: [{ email, choice }],
    skipDuplicates: true
  });
}

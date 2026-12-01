import { getPrisma } from '#lib/database/prisma.js';

/** @param {string} email */
export async function hasAnsweredGameNotice(email) {
  const row = await getPrisma().gameAccessRequest.findUnique({
    where: { email },
    select: { email: true }
  });
  return row !== null;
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

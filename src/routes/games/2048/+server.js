import { error, json } from '@sveltejs/kit';
import { publicRank } from '#lib/server/publicRank.js';
import { getPrisma } from '#lib/database/prisma.js';
import { getToday2048Stats } from '#lib/server/game2048Stats.js';
import { attachGameProfilePhotos } from '#lib/server/gameProfilePhotos.js';
import { getGameSession, isLocalGameSmokeSession } from '#lib/server/localGameSmokeSession.js';
import { normalizeToIsoString } from '#lib/util/formatRelativeTime.js';

/**
 * 전체 기간 email별 최고점 Top10. 게임오버/레벨 통과 시점 점수만 인정(누적 아님).
 */
async function getRankTop10() {
  /** @type {Array<{ email: string; nickname: string; score: number; createdAt: Date }>} */
  const rows = await getPrisma().$queryRaw`
    SELECT email, nickname, score, created_at AS "createdAt"
    FROM (
      SELECT email, nickname, score, created_at,
        ROW_NUMBER() OVER (PARTITION BY email ORDER BY score DESC, created_at ASC) AS rn
      FROM game_score_2048
    ) t
    WHERE rn = 1
    ORDER BY score DESC, created_at DESC
    LIMIT 10
  `;
  return attachGameProfilePhotos(
    rows.map((r) => ({
      _id: r.email,
      nickname: r.nickname,
      score: Number(r.score),
      createdAt: normalizeToIsoString(r.createdAt)
    }))
  );
}

export async function GET(event) {
  const { url } = event;
  const session = await getGameSession(event);
  const user = session?.user;
  const email = typeof user?.email === 'string' ? user.email : '';
  if (!email) throw error(401, '로그인이 필요합니다.');

  if (url.searchParams.get('rank')) {
    const [rank, myDocResult, todayStats] = await Promise.all([
      getRankTop10(),
      (async () => {
        const myDoc = await getPrisma().gameScore2048.findFirst({
          where: { email },
          orderBy: [{ score: 'desc' }, { createdAt: 'asc' }],
          select: { score: true, createdAt: true }
        });
        return myDoc
          ? { score: Number(myDoc.score), createdAt: normalizeToIsoString(myDoc.createdAt) }
          : null;
      })(),
      getToday2048Stats()
    ]);
    return json(
      { rank: publicRank(rank, email), myBest: myDocResult, todayStats },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  }
  return json({});
}

export async function POST(event) {
  const { request } = event;
  const session = await getGameSession(event);
  const user = session?.user;
  const email = typeof user?.email === 'string' ? user.email : '';
  if (!email) throw error(401, '로그인이 필요합니다.');

  let body;
  try {
    body = await request.json();
  } catch {
    throw error(400, 'Invalid JSON');
  }
  const score = Number(body?.score);
  if (!Number.isFinite(score) || score < 0) {
    throw error(400, '유효한 점수를 보내 주세요.');
  }
  if (isLocalGameSmokeSession(session)) return json({ success: true, score, smoke: true });

  const nickname =
    typeof user === 'object' && 'nickname' in user && typeof user.nickname === 'string'
      ? user.nickname
      : 'anonymous';

  await getPrisma().gameScore2048.createMany({
    data: { email, nickname, score },
    skipDuplicates: true
  });
  return json({ success: true, score });
}

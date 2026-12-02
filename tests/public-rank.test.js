// @ts-nocheck
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { publicRank } from '../src/lib/server/publicRank.js';

const rows = [
  { _id: 'a@example.com', email: 'a@example.com', nickname: 'a', balance: 2 },
  { _id: 'b@example.com', email: 'b@example.com', nickname: 'b', balance: 1 }
];

describe('publicRank', () => {
  it('replaces emails with a stable key and marks the viewer', () => {
    const rank = publicRank(rows, 'b@example.com');
    expect(rank.map((r) => [r.nickname, r.balance, r.mine])).toEqual([
      ['a', 2, false],
      ['b', 1, true]
    ]);
    expect(JSON.stringify(rank)).not.toContain('@');
    expect(rank[0]).not.toHaveProperty('email');
    expect(new Set(rank.map((r) => r._id)).size).toBe(2);
    expect(publicRank(rows, null).map((r) => r._id)).toEqual(rank.map((r) => r._id));
  });

  it('marks nothing for visitors', () => {
    expect(publicRank([{ _id: '' }], '')[0].mine).toBe(false);
    expect(publicRank(rows, undefined).some((r) => r.mine)).toBe(false);
  });

  it('is used by every game route that sends a ranking', () => {
    const files = readdirSync('src/routes/games', { recursive: true })
      .filter((f) => /\+(page\.)?server\.js$/.test(f))
      .map((f) => [f, readFileSync(`src/routes/games/${f}`, 'utf8')])
      .filter(([, source]) => /get\w*Rank\w*\(10\)|getRankTop10|_id: \w+\.email/.test(source));
    expect(files.length).toBeGreaterThanOrEqual(13);
    for (const [file, source] of files) expect(source, file).toContain('publicRank(');
  });
});

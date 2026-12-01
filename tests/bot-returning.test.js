import { describe, expect, it } from 'vitest';
import { returnCutoff, returningDays, returningLabel } from '../src/lib/server/mcp/botReturning.js';

const posted = new Date('2026-11-30T12:00:00Z');
const daysBefore = (/** @type {number} */ n) =>
  new Date(posted.getTime() - n * 24 * 60 * 60 * 1000);

describe('returning members', () => {
  it('counts the days since the latest activity', () => {
    expect(returningDays(posted, [daysBefore(266), daysBefore(300)])).toBe(266);
    expect(returningDays(posted, [daysBefore(89), null])).toBe(89);
    expect(returningDays(posted, [daysBefore(30)])).toBe(30);
  });

  it('ignores active and new members', () => {
    expect(returningDays(posted, [daysBefore(300), daysBefore(2)])).toBe(0);
    expect(returningDays(posted, [daysBefore(29)])).toBe(0);
    expect(returningDays(posted, [null, undefined])).toBe(0);
  });

  it('leaves the same visit out of earlier activity', () => {
    expect(returnCutoff(posted).toISOString()).toBe('2026-11-29T12:00:00.000Z');
  });

  it('describes the gap loosely', () => {
    expect([30, 89, 266, 400].map(returningLabel)).toEqual([
      '한 달 넘게',
      '몇 달',
      '반년 넘게',
      '1년 넘게'
    ]);
  });
});

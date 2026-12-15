import { describe, expect, it } from 'vitest';
import { resolveClientImageCompressionPlan } from '../src/lib/util/clientImageCompression.js';

describe('resolveClientImageCompressionPlan', () => {
  it('bypasses client resize for tall mobile scroll captures within bypass size limit', () => {
    // 1080x9770 (9.05:1 scroll capture) would otherwise shrink to 283x2560
    const plan = resolveClientImageCompressionPlan({
      width: 1080,
      height: 9770,
      fileSizeBytes: 3 * 1024 * 1024,
      maxWidthOrHeight: 2560,
      minPreservedWidth: 1400
    });
    expect(plan).toEqual({ action: 'bypass' });
  });

  it('bypasses client resize for tall comment screenshots that would shrink below 800px wide', () => {
    const plan = resolveClientImageCompressionPlan({
      width: 1170,
      height: 2532,
      fileSizeBytes: 2 * 1024 * 1024,
      maxWidthOrHeight: 800,
      minPreservedWidth: 800
    });
    expect(plan).toEqual({ action: 'bypass' });
  });

  it('preserves width via raised maxWidthOrHeight for oversized tall images above bypass limit', () => {
    const plan = resolveClientImageCompressionPlan({
      width: 2000,
      height: 10000,
      fileSizeBytes: 24 * 1024 * 1024,
      maxWidthOrHeight: 2560,
      minPreservedWidth: 1400
    });
    expect(plan).toEqual({ action: 'compress', maxWidthOrHeight: 7000 });
  });

  it('keeps normal 2560px compression for portrait camera photos that stay above 1400px wide', () => {
    const plan = resolveClientImageCompressionPlan({
      width: 3024,
      height: 4032,
      fileSizeBytes: 5 * 1024 * 1024,
      maxWidthOrHeight: 2560,
      minPreservedWidth: 1400
    });
    expect(plan).toEqual({ action: 'compress', maxWidthOrHeight: 2560 });
  });

  it('keeps normal compression for landscape photos', () => {
    const plan = resolveClientImageCompressionPlan({
      width: 6000,
      height: 4000,
      fileSizeBytes: 10 * 1024 * 1024,
      maxWidthOrHeight: 2560,
      minPreservedWidth: 1400
    });
    expect(plan).toEqual({ action: 'compress', maxWidthOrHeight: 2560 });
  });

  it('falls back to default compression when dimensions are unavailable', () => {
    const plan = resolveClientImageCompressionPlan({
      width: 0,
      height: 0,
      fileSizeBytes: 3 * 1024 * 1024,
      maxWidthOrHeight: 2560,
      minPreservedWidth: 1400
    });
    expect(plan).toEqual({ action: 'compress', maxWidthOrHeight: 2560 });
  });
});

import { describe, it, expect, beforeEach } from 'vitest';
import { AdaptiveDRSController } from '../AdaptiveDRS';

describe('AdaptiveDRSController', () => {
  let adrs: AdaptiveDRSController;

  beforeEach(() => {
    // Defaults: minScale=0.125, maxScale=1.0, targetMs=14.0
    adrs = new AdaptiveDRSController();
    adrs.reset();
  });

  it('sustained gpuMs > target causes renderScale to step down each frame', () => {
    expect(adrs.update(10)).toBe(1.0);

    // One heavy frame (> 14 * 1.1 = 15.4)
    expect(adrs.update(16)).toBeCloseTo(0.9);

    // Another heavy frame
    expect(adrs.update(16)).toBeCloseTo(0.8);
  });

  it('sustained gpuMs < target * 0.75 for 5 frames causes renderScale to step up', () => {
    // Drop to minScale (0.125)
    for (let i = 0; i < 12; i++) {
      adrs.update(20);
    }
    expect(adrs.update(20)).toBeCloseTo(0.125);

    // Send 4 fast frames (< 14 * 0.75 = 10.5): not yet recovered
    for (let i = 0; i < 4; i++) {
      expect(adrs.update(10)).toBeCloseTo(0.125);
    }
    // 5th fast frame triggers upgrade by +0.1
    expect(adrs.update(10)).toBeCloseTo(0.225);

    // Next 5 fast frames trigger second upgrade
    for (let i = 0; i < 4; i++) adrs.update(10);
    expect(adrs.update(10)).toBeCloseTo(0.325);
  });

  it('never leaves [minScale, maxScale]', () => {
    // Try to upgrade beyond maxScale
    for (let i = 0; i < 100; i++) adrs.update(5);
    expect(adrs.update(5)).toBe(1.0);

    // Try to degrade beyond minScale
    for (let i = 0; i < 100; i++) adrs.update(20);
    expect(adrs.update(20)).toBe(0.125);
  });

  it('reset() restores defaults regardless of current state', () => {
    adrs.update(20);
    adrs.update(20);
    adrs.reset();

    expect(adrs.update(14)).toBe(1.0); // Provide neutral frame
  });

  it('first call with gpuMs = -1 leaves state unchanged', () => {
    expect(adrs.update(-1)).toBe(1.0);

    // Even if degraded, -1 should do nothing
    adrs.update(20);
    expect(adrs.update(-1)).toBeCloseTo(0.9);
  });

  it('resets recoveryFrames on spikes when building up', () => {
    adrs.update(20);
    adrs.update(20);
    adrs.update(20); // degrade to 0.7

    // 4 good frames
    adrs.update(5);
    adrs.update(5);
    adrs.update(5);
    adrs.update(5);

    // 1 bad frame -> drops to 0.6 and resets recovery counter
    adrs.update(20);

    // Needs 5 more good frames, not 1
    expect(adrs.update(5)).toBeCloseTo(0.6);
  });

  it('drops renderScale proportionally on severe GPU spikes (> 2x target)', () => {
    // 200ms frame vs 14ms target -> sqrt(14/200) ≈ 0.265 -> drops directly below 0.35 in 1 frame
    const scale1 = adrs.update(200);
    expect(scale1).toBeLessThan(0.35);
    expect(scale1).toBeGreaterThanOrEqual(0.125);

    // Second severe spike clamps cleanly to minScale (0.125)
    const scale2 = adrs.update(200);
    expect(scale2).toBeCloseTo(0.125);
  });

  it('getScale() returns current renderScale without mutating recovery state', () => {
    expect(adrs.getScale()).toBe(1.0);

    adrs.update(20);
    expect(adrs.getScale()).toBeCloseTo(0.9);

    // Repeated getScale() reads must not advance recoveryFrames or alter scale
    for (let i = 0; i < 10; i++) {
      expect(adrs.getScale()).toBeCloseTo(0.9);
    }

    adrs.reset();
    expect(adrs.getScale()).toBe(1.0);
  });
});

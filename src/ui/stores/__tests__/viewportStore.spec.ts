import { describe, it, expect, beforeEach } from 'vitest';
import {
  computeDiveTargetZoom,
  MAX_ZOOM_EXP,
  MIN_DEEP_ZOOM_EXP,
  viewportStore,
} from '../viewportStore';
import { renderStore } from '../renderStore';
import {
  FLOAT_EXP_ZERO,
  floatExpCompare,
  floatExpFromNumber,
  floatExpFromPowerOf10,
  floatExpLog10,
  floatExpToNumber,
} from '../../../util/floatExp';

describe('viewportStore landmark targeting & dive actions', () => {
  beforeEach(() => {
    viewportStore
      .getState()
      .setAnchorsAndDeltas('0.0', '0.0', '-0.8', '0.156', 0, 0, 0, 0, 1.5, 0.0, 2.0, 0, 'planar');
    viewportStore.getState().resetHistoryToCurrent();
    renderStore.getState().setRenderMode('auto');
  });

  describe('computeDiveTargetZoom', () => {
    it('returns null for null, zero, negative, or non-finite sizeExp', () => {
      expect(computeDiveTargetZoom(null)).toBeNull();
      expect(computeDiveTargetZoom(FLOAT_EXP_ZERO)).toBeNull();
      expect(computeDiveTargetZoom(floatExpFromNumber(-0.01))).toBeNull();
      expect(computeDiveTargetZoom({ mantissa: Number.NaN, exp: 0 })).toBeNull();
      expect(computeDiveTargetZoom({ mantissa: 0.5, exp: Number.POSITIVE_INFINITY })).toBeNull();
    });

    it('scales sizeExp by 4x and clamps to [MIN_DEEP_ZOOM_EXP, MAX_ZOOM_EXP]', () => {
      const normal = computeDiveTargetZoom(floatExpFromNumber(0.019));
      expect(normal).not.toBeNull();
      expect(floatExpToNumber(normal!)).toBeCloseTo(0.076, 10);

      // Deep minibrot at 1e-40 -> framing zoom ~4e-40
      const deep = computeDiveTargetZoom(floatExpFromPowerOf10(-40));
      expect(deep).not.toBeNull();
      expect(floatExpLog10(deep!)).toBeCloseTo(-40 + Math.log10(4), 6);

      // Large cardioid (size=2.0 -> 8.0) clamps to MAX_ZOOM_EXP (5.0)
      const clampedMax = computeDiveTargetZoom(floatExpFromNumber(2.0));
      expect(clampedMax).not.toBeNull();
      expect(floatExpCompare(clampedMax!, MAX_ZOOM_EXP)).toBe(0);

      // Ultra-deep size below MIN_DEEP_ZOOM_EXP clamps to MIN_DEEP_ZOOM_EXP
      const clampedMin = computeDiveTargetZoom(floatExpFromPowerOf10(-1500));
      expect(clampedMin).not.toBeNull();
      expect(floatExpCompare(clampedMin!, MIN_DEEP_ZOOM_EXP)).toBe(0);
    });
  });

  it('snapToLandmark centers on nucleus or misiurewicz and clears residual pan/delta offsets', () => {
    viewportStore.getState().panAndZoom(0.25, -0.15, 1.0, 0.0);
    expect(viewportStore.getState().deltaCr).not.toBe(0);

    const sizeExp = floatExpFromNumber(0.019);
    viewportStore.getState().snapToLandmark('-1.75487766624669276', '0.0', {
      kind: 'nucleus',
      period: 3,
      preperiod: 0,
      sizeExp,
    });

    const s1 = viewportStore.getState();
    expect(s1.anchorCr).toBe('-1.75487766624669276');
    expect(s1.anchorCi).toBe('0.0');
    expect(s1.deltaCr).toBe(0);
    expect(s1.deltaCi).toBe(0);
    expect(s1.panOffsetX).toEqual(FLOAT_EXP_ZERO);
    expect(s1.panOffsetY).toEqual(FLOAT_EXP_ZERO);
    expect(s1.hasDeepOrbit).toBe(false);
    expect(s1.lastLandmarkResult).toEqual({
      kind: 'nucleus',
      period: 3,
      preperiod: 0,
      sizeExp,
      converged: true,
      cr: '-1.75487766624669276',
      ci: '0.0',
    });

    viewportStore.getState().snapToLandmark('-1.54368901269207636', '0.0', {
      kind: 'misiurewicz',
      period: 1,
      preperiod: 3,
      sizeExp: null,
    });
    expect(viewportStore.getState().lastLandmarkResult).toEqual({
      kind: 'misiurewicz',
      period: 1,
      preperiod: 3,
      sizeExp: null,
      converged: true,
      cr: '-1.54368901269207636',
      ci: '0.0',
    });
  });

  it('diveToMinibrot updates anchor + zoomExp, promotes manual f32/ds render modes, and supports history undo', () => {
    renderStore.getState().setRenderMode('f32');
    const targetZoom = floatExpFromPowerOf10(-25);
    const sizeExp = floatExpFromPowerOf10(-26, 2.5);

    viewportStore
      .getState()
      .diveToMinibrot('-1.75487766624669276004950889', '0.0', targetZoom, 3, sizeExp);
    viewportStore.getState().recordNavigationSnapshot();

    const s = viewportStore.getState();
    expect(s.anchorCr).toBe('-1.75487766624669276004950889');
    expect(s.anchorCi).toBe('0.0');
    expect(floatExpLog10(s.zoomExp)).toBeCloseTo(-25, 6);
    expect(s.paletteMaxIter).toBeGreaterThan(5000);
    expect(s.hasDeepOrbit).toBe(false);
    expect(s.lastLandmarkResult).toEqual({
      kind: 'nucleus',
      period: 3,
      preperiod: 0,
      sizeExp,
      converged: true,
      cr: '-1.75487766624669276004950889',
      ci: '0.0',
    });
    // Manual f32 mode must be promoted to auto for deep-zoom perturbation
    expect(renderStore.getState().renderMode).toBe('auto');

    // Navigation history back restores pre-dive viewport cleanly
    expect(viewportStore.getState().navigateBack()).toBe(true);
    expect(viewportStore.getState().anchorCr).toBe('-0.8');
    expect(viewportStore.getState().zoom).toBeCloseTo(1.5, 6);
    expect(viewportStore.getState().lastLandmarkResult).toBeNull();
  });
});

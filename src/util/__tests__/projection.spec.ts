import { describe, it, expect } from 'vitest';
import {
  expMapDragToZoomAndRoll,
  normalizeRoll,
  rotateScreenNdcToWorld,
  screenNdcToComplexOffset,
} from '../projection';
import {
  FLOAT_EXP_ZERO,
  floatExpFromNumber,
  floatExpFromPowerOf10,
  floatExpLog10,
  floatExpToNumber,
} from '../floatExp';

describe('projection helpers', () => {
  describe('normalizeRoll', () => {
    it('wraps arbitrary angles into (-PI, PI]', () => {
      expect(normalizeRoll(0)).toBe(0);
      expect(normalizeRoll(Math.PI / 2)).toBeCloseTo(Math.PI / 2, 12);
      expect(normalizeRoll(-Math.PI / 2)).toBeCloseTo(-Math.PI / 2, 12);
      expect(normalizeRoll(Math.PI)).toBeCloseTo(Math.PI, 12);
      expect(normalizeRoll(-Math.PI)).toBeCloseTo(Math.PI, 12);
      expect(normalizeRoll(2 * Math.PI)).toBeCloseTo(0, 12);
      expect(normalizeRoll(-2 * Math.PI)).toBeCloseTo(0, 12);
      expect(normalizeRoll(1.5 * Math.PI)).toBeCloseTo(-Math.PI / 2, 12);
      expect(normalizeRoll(-1.5 * Math.PI)).toBeCloseTo(Math.PI / 2, 12);
      expect(normalizeRoll(3 * Math.PI)).toBeCloseTo(Math.PI, 12);
      expect(normalizeRoll(-5 * Math.PI)).toBeCloseTo(Math.PI, 12);
      expect(normalizeRoll(10 * Math.PI + 0.25)).toBeCloseTo(0.25, 10);
    });

    it('normalizes -0 to +0 and returns 0 for non-finite inputs', () => {
      expect(Object.is(normalizeRoll(-0), 0)).toBe(true);
      expect(Object.is(normalizeRoll(0), 0)).toBe(true);
      expect(normalizeRoll(Number.NaN)).toBe(0);
      expect(normalizeRoll(Number.POSITIVE_INFINITY)).toBe(0);
      expect(normalizeRoll(Number.NEGATIVE_INFINITY)).toBe(0);
    });
  });

  describe('rotateScreenNdcToWorld', () => {
    it('returns unchanged coordinates at 0 roll', () => {
      expect(rotateScreenNdcToWorld(1.25, -0.75, 0)).toEqual({ dx: 1.25, dy: -0.75 });
    });

    it('rotates by +90 degrees and +180 degrees matching projection.wgsl', () => {
      const r90 = rotateScreenNdcToWorld(1, 0, Math.PI / 2);
      expect(r90.dx).toBeCloseTo(0, 12);
      expect(r90.dy).toBeCloseTo(1, 12);

      const r90y = rotateScreenNdcToWorld(0, 1, Math.PI / 2);
      expect(r90y.dx).toBeCloseTo(-1, 12);
      expect(r90y.dy).toBeCloseTo(0, 12);

      const r180 = rotateScreenNdcToWorld(0.6, -0.8, Math.PI);
      expect(r180.dx).toBeCloseTo(-0.6, 12);
      expect(r180.dy).toBeCloseTo(0.8, 12);
    });

    it('rotates arbitrary angles and preserves vector magnitude', () => {
      const angle = (37 * Math.PI) / 180;
      const vx = 0.9;
      const vy = -0.4;
      const out = rotateScreenNdcToWorld(vx, vy, angle);
      expect(out.dx).toBeCloseTo(vx * Math.cos(angle) - vy * Math.sin(angle), 12);
      expect(out.dy).toBeCloseTo(vx * Math.sin(angle) + vy * Math.cos(angle), 12);
      expect(Math.hypot(out.dx, out.dy)).toBeCloseTo(Math.hypot(vx, vy), 12);
    });
  });

  describe('expMapDragToZoomAndRoll', () => {
    it('maps horizontal drag to zoomFactor and vertical drag to deltaRoll with 1:1 tracking', () => {
      const h = 1000;
      const zero = expMapDragToZoomAndRoll(0, 0, h);
      expect(zero.zoomFactor).toBe(1);
      expect(zero.deltaRoll).toBe(0);

      // Dragging right by h / (2*PI) shifts u_nat by +1 -> zoom scales by e^-1
      const right = expMapDragToZoomAndRoll(h / (2 * Math.PI), 0, h);
      expect(right.zoomFactor).toBeCloseTo(Math.exp(-1), 12);
      expect(right.deltaRoll).toBe(0);

      // Dragging left by h / (2*PI) -> zoom scales by e^+1
      const left = expMapDragToZoomAndRoll(-h / (2 * Math.PI), 0, h);
      expect(left.zoomFactor).toBeCloseTo(Math.E, 12);
      expect(left.deltaRoll).toBe(0);

      // Dragging vertically by full viewport height rotates theta by 2*PI
      const down = expMapDragToZoomAndRoll(0, h, h);
      expect(down.zoomFactor).toBe(1);
      expect(down.deltaRoll).toBeCloseTo(2 * Math.PI, 12);

      const up = expMapDragToZoomAndRoll(0, -h / 4, h);
      expect(up.deltaRoll).toBeCloseTo(-Math.PI / 2, 12);
    });

    it('guards against non-positive or non-finite viewport height', () => {
      expect(expMapDragToZoomAndRoll(100, 50, 0)).toEqual({ zoomFactor: 1, deltaRoll: 0 });
      expect(expMapDragToZoomAndRoll(100, 50, -500)).toEqual({ zoomFactor: 1, deltaRoll: 0 });
      expect(expMapDragToZoomAndRoll(100, 50, Number.NaN)).toEqual({ zoomFactor: 1, deltaRoll: 0 });
    });
  });

  describe('screenNdcToComplexOffset', () => {
    it('maps screen center (0, 0) to zero FloatExp offsets', () => {
      const res = screenNdcToComplexOffset(0, 0, 16 / 9, 0.7, floatExpFromNumber(1.5));
      expect(res.offsetX).toEqual(FLOAT_EXP_ZERO);
      expect(res.offsetY).toEqual(FLOAT_EXP_ZERO);
    });

    it('applies aspect ratio and roll matching rotateScreenNdcToWorld', () => {
      const aspect = 16 / 9;
      const roll = Math.PI / 2;
      const zoom = floatExpFromNumber(2.0);
      // Screen (+0.5, +0.25) -> aspect-scaled (+8/9, +0.25) -> +90deg roll -> (-0.25, +8/9) -> *2
      const res = screenNdcToComplexOffset(0.5, 0.25, aspect, roll, zoom);
      expect(floatExpToNumber(res.offsetX)).toBeCloseTo(-0.5, 12);
      expect(floatExpToNumber(res.offsetY)).toBeCloseTo(16 / 9, 12);
    });

    it('preserves extended-exponent precision at deep zoom (1e-400) without f64 underflow', () => {
      const deepZoom = floatExpFromPowerOf10(-400);
      const res = screenNdcToComplexOffset(0.5, -0.5, 2.0, 0, deepZoom);
      // offsetX = 0.5 * 2.0 * 1e-400 = 1e-400
      // offsetY = -0.5 * 1e-400 = -5e-401
      expect(res.offsetX.mantissa).toBeGreaterThan(0);
      expect(floatExpLog10(res.offsetX)).toBeCloseTo(-400, 6);
      expect(res.offsetY.mantissa).toBeLessThan(0);
      expect(
        floatExpLog10({ mantissa: Math.abs(res.offsetY.mantissa), exp: res.offsetY.exp }),
      ).toBeCloseTo(-400 + Math.log10(0.5), 6);
    });

    it('falls back to aspect=1 for non-positive or non-finite aspect', () => {
      const zoom = floatExpFromNumber(1.0);
      const res = screenNdcToComplexOffset(0.5, -0.25, 0, 0, zoom);
      expect(floatExpToNumber(res.offsetX)).toBeCloseTo(0.5, 12);
      expect(floatExpToNumber(res.offsetY)).toBeCloseTo(-0.25, 12);
    });
  });
});

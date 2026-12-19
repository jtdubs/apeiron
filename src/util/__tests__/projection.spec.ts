import { describe, it, expect } from 'vitest';
import { expMapDragToZoomAndRoll, normalizeRoll, rotateScreenNdcToWorld } from '../projection';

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
});

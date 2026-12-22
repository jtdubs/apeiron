import { describe, it, expect } from 'vitest';
import {
  formatMathTierLabel,
  isPerturbationMathMode,
  resolveEffectiveMathMode,
  type MathTierViewportInput,
} from '../mathTier';
import { floatExpFromNumber, floatExpFromPowerOf10, floatExpToNumber } from '../../util/floatExp';

function makeViewport(overrides: Partial<MathTierViewportInput> = {}): MathTierViewportInput {
  const zoomExp = overrides.zoomExp ?? floatExpFromNumber(overrides.zoom ?? 1.5);
  return {
    exponent: 2.0,
    sliceAngle: 0.0,
    hasDeepOrbit: false,
    zoom: floatExpToNumber(zoomExp),
    zoomExp,
    ...overrides,
  };
}

describe('mathTier', () => {
  describe('resolveEffectiveMathMode (auto)', () => {
    it('selects F32 at shallow zooms (>= 5e-4)', () => {
      const mode = resolveEffectiveMathMode(makeViewport({ zoom: 1.5 }), { renderMode: 'auto' });
      expect(mode).toBe(0);
      expect(formatMathTierLabel(mode)).toBe('F32');
      expect(isPerturbationMathMode(mode)).toBe(false);

      const boundary = resolveEffectiveMathMode(makeViewport({ zoom: 5e-4 }), {
        renderMode: 'auto',
      });
      expect(boundary).toBe(0);
    });

    it('selects DS between 5e-4 and 1e-11 for exponent 2.0 (preventing HiDPI f32 quantization)', () => {
      const feigenbaumOuter = resolveEffectiveMathMode(
        makeViewport({ zoom: 1.2559432157547872e-5 }),
        { renderMode: 'auto' },
      );
      expect(feigenbaumOuter).toBe(1);
      expect(formatMathTierLabel(feigenbaumOuter)).toBe('DS');

      const mode = resolveEffectiveMathMode(makeViewport({ zoom: 5e-6 }), { renderMode: 'auto' });
      expect(mode).toBe(1);
      expect(formatMathTierLabel(mode)).toBe('DS');
      expect(isPerturbationMathMode(mode)).toBe(false);
    });

    it('falls back to F32 for non-standard exponent even at deep zoom', () => {
      const zoomExp = floatExpFromPowerOf10(-15);
      const mode = resolveEffectiveMathMode(
        makeViewport({ zoomExp, exponent: 2.5, hasDeepOrbit: true }),
        { renderMode: 'auto' },
      );
      expect(mode).toBe(0);
    });

    it('falls back to DS at deep zoom when deep orbit is not ready yet or sliceAngle is oblique', () => {
      const zoomExp = floatExpFromPowerOf10(-20);
      expect(
        resolveEffectiveMathMode(makeViewport({ zoomExp, hasDeepOrbit: false }), {
          renderMode: 'auto',
        }),
      ).toBe(1);
      expect(
        resolveEffectiveMathMode(
          makeViewport({ zoomExp, hasDeepOrbit: true, sliceAngle: Math.PI / 4 }),
          { renderMode: 'auto' },
        ),
      ).toBe(1);
    });

    it('selects Perturb F32 (mode 3) for Mandelbrot 1e-11..1e-28 and Julia 1e-11..~1e-17 with deep orbit', () => {
      const zoomExp = floatExpFromPowerOf10(-20);
      const mandelbrot = resolveEffectiveMathMode(makeViewport({ zoomExp, hasDeepOrbit: true }), {
        renderMode: 'auto',
      });
      expect(mandelbrot).toBe(3);
      expect(formatMathTierLabel(mandelbrot)).toBe('Perturb F32');
      expect(isPerturbationMathMode(mandelbrot)).toBe(true);

      // Exact Mandelbrot boundary: exp = -93 -> Tier 2 (3), exp = -94 -> Tier 3 (2)
      expect(
        resolveEffectiveMathMode(
          makeViewport({ zoomExp: { mantissa: 0.5, exp: -93 }, hasDeepOrbit: true }),
          { renderMode: 'auto' },
        ),
      ).toBe(3);
      expect(
        resolveEffectiveMathMode(
          makeViewport({ zoomExp: { mantissa: 0.5, exp: -94 }, hasDeepOrbit: true }),
          { renderMode: 'auto' },
        ),
      ).toBe(2);

      // Exact Julia boundary: exp = -55 -> Tier 2 (3), exp = -56 / 1e-22 -> Tier 3 (2)
      expect(
        resolveEffectiveMathMode(
          makeViewport({
            zoomExp: { mantissa: 0.5, exp: -55 },
            sliceAngle: Math.PI / 2,
            hasDeepOrbit: true,
          }),
          { renderMode: 'auto' },
        ),
      ).toBe(3);
      expect(
        resolveEffectiveMathMode(
          makeViewport({
            zoomExp: { mantissa: 0.5, exp: -56 },
            sliceAngle: Math.PI / 2,
            hasDeepOrbit: true,
          }),
          { renderMode: 'auto' },
        ),
      ).toBe(2);
      expect(
        resolveEffectiveMathMode(
          makeViewport({
            zoomExp: floatExpFromPowerOf10(-22),
            sliceAngle: Math.PI / 2,
            hasDeepOrbit: true,
          }),
          { renderMode: 'auto' },
        ),
      ).toBe(2);
    });

    it('selects Perturb Exp (mode 2) below 1e-28 (exp < -93) including beyond f64 underflow', () => {
      const zoom45 = floatExpFromPowerOf10(-45);
      const mode45 = resolveEffectiveMathMode(
        makeViewport({ zoomExp: zoom45, hasDeepOrbit: true }),
        { renderMode: 'auto' },
      );
      expect(mode45).toBe(2);
      expect(formatMathTierLabel(mode45)).toBe('Perturb Exp');
      expect(isPerturbationMathMode(mode45)).toBe(true);

      const zoom400 = floatExpFromPowerOf10(-400);
      expect(floatExpToNumber(zoom400)).toBe(0);
      const mode400 = resolveEffectiveMathMode(
        makeViewport({ zoomExp: zoom400, hasDeepOrbit: true }),
        { renderMode: 'auto' },
      );
      expect(mode400).toBe(2);
    });
  });

  describe('resolveEffectiveMathMode (manual overrides)', () => {
    it('respects manual f32 and ds overrides', () => {
      const zoomExp = floatExpFromPowerOf10(-40);
      expect(
        resolveEffectiveMathMode(makeViewport({ zoomExp, hasDeepOrbit: true }), {
          renderMode: 'f32',
        }),
      ).toBe(0);
      expect(
        resolveEffectiveMathMode(makeViewport({ zoomExp, hasDeepOrbit: true }), {
          renderMode: 'ds',
        }),
      ).toBe(1);
      // DS falls back to F32 when exponent != 2.0
      expect(
        resolveEffectiveMathMode(makeViewport({ zoomExp, exponent: 3.0 }), { renderMode: 'ds' }),
      ).toBe(0);
    });

    it('respects manual perturbation override and falls back cleanly when unavailable', () => {
      expect(
        resolveEffectiveMathMode(makeViewport({ zoom: 1.5, hasDeepOrbit: true }), {
          renderMode: 'perturbation',
        }),
      ).toBe(3);
      expect(
        resolveEffectiveMathMode(
          makeViewport({ zoomExp: floatExpFromPowerOf10(-50), hasDeepOrbit: true }),
          { renderMode: 'perturbation' },
        ),
      ).toBe(2);
      expect(
        resolveEffectiveMathMode(makeViewport({ zoom: 1.5, hasDeepOrbit: false }), {
          renderMode: 'perturbation',
        }),
      ).toBe(1);
      expect(
        resolveEffectiveMathMode(makeViewport({ zoom: 1.5, hasDeepOrbit: false, exponent: 2.5 }), {
          renderMode: 'perturbation',
        }),
      ).toBe(0);
    });
  });

  describe('resolveEffectiveMathMode (expmap projection)', () => {
    it('shifts auto-tier thresholds up by 10^3 (f32 -> DS at 1e-2, DS -> Perturb Exp at 1e-8)', () => {
      // Shallow (>= 1e-2) stays F32
      expect(
        resolveEffectiveMathMode(makeViewport({ zoom: 2e-2, projectionMode: 'expmap' }), {
          renderMode: 'auto',
        }),
      ).toBe(0);

      // Below 1e-2 shifts to DS (whereas planar stays F32 at 5e-3)
      expect(
        resolveEffectiveMathMode(makeViewport({ zoom: 5e-3, projectionMode: 'planar' }), {
          renderMode: 'auto',
        }),
      ).toBe(0);
      expect(
        resolveEffectiveMathMode(makeViewport({ zoom: 5e-3, projectionMode: 'expmap' }), {
          renderMode: 'auto',
        }),
      ).toBe(1);

      // Below 1e-8 with deep orbit routes directly to Perturb Exp (mode 2), never Perturb F32 (mode 3)
      const zoomExp = floatExpFromPowerOf10(-9);
      expect(
        resolveEffectiveMathMode(
          makeViewport({ zoomExp, hasDeepOrbit: true, projectionMode: 'planar' }),
          { renderMode: 'auto' },
        ),
      ).toBe(1);
      expect(
        resolveEffectiveMathMode(
          makeViewport({ zoomExp, hasDeepOrbit: true, projectionMode: 'expmap' }),
          { renderMode: 'auto' },
        ),
      ).toBe(2);

      // Without deep orbit, falls back to DS
      expect(
        resolveEffectiveMathMode(
          makeViewport({ zoomExp, hasDeepOrbit: false, projectionMode: 'expmap' }),
          { renderMode: 'auto' },
        ),
      ).toBe(1);
    });

    it('routes manual perturbation in expmap directly to Perturb Exp (mode 2)', () => {
      expect(
        resolveEffectiveMathMode(
          makeViewport({ zoom: 1.5, hasDeepOrbit: true, projectionMode: 'expmap' }),
          { renderMode: 'perturbation' },
        ),
      ).toBe(2);
      expect(
        resolveEffectiveMathMode(
          makeViewport({
            zoomExp: floatExpFromPowerOf10(-20),
            hasDeepOrbit: true,
            projectionMode: 'expmap',
          }),
          { renderMode: 'perturbation' },
        ),
      ).toBe(2);
    });
  });
});

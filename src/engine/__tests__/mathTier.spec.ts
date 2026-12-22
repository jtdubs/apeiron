import { describe, it, expect } from 'vitest';
import {
  formatMathTierLabel,
  isPerturbationMathMode,
  isWaitingForInitialOrbit,
  resolveEffectiveMathMode,
  type MathTierViewportInput,
} from '../mathTier';
import {
  computeExpmapEffectiveZoom,
  DEEP_ZOOM_PERTURB_THRESHOLD,
  PLANAR_DS_THRESHOLD,
} from '../../ui/stores/viewportStore';
import {
  floatExpCompare,
  floatExpFromNumber,
  floatExpFromPowerOf10,
  floatExpToNumber,
} from '../../util/floatExp';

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
    it('selects F32 at shallow zooms (>= 1e-3)', () => {
      const mode = resolveEffectiveMathMode(makeViewport({ zoom: 1.5 }), { renderMode: 'auto' });
      expect(mode).toBe(0);
      expect(formatMathTierLabel(mode)).toBe('F32');
      expect(isPerturbationMathMode(mode)).toBe(false);

      const boundary = resolveEffectiveMathMode(makeViewport({ zoom: PLANAR_DS_THRESHOLD }), {
        renderMode: 'auto',
      });
      expect(boundary).toBe(0);
    });

    it('selects DS between 1e-3 and 1e-10 for exponent 2.0 (preserving 4K/5K + 16x AA ULP headroom)', () => {
      const belowPlanarDs = resolveEffectiveMathMode(makeViewport({ zoom: 9e-4 }), {
        renderMode: 'auto',
      });
      expect(belowPlanarDs).toBe(1);
      expect(formatMathTierLabel(belowPlanarDs)).toBe('DS');

      const feigenbaumOuter = resolveEffectiveMathMode(
        makeViewport({ zoom: 1.2559432157547872e-5 }),
        { renderMode: 'auto' },
      );
      expect(feigenbaumOuter).toBe(1);
      expect(formatMathTierLabel(feigenbaumOuter)).toBe('DS');

      const atPerturbBoundary = resolveEffectiveMathMode(
        makeViewport({ zoomExp: DEEP_ZOOM_PERTURB_THRESHOLD, hasDeepOrbit: true }),
        { renderMode: 'auto' },
      );
      expect(atPerturbBoundary).toBe(1);
      expect(isPerturbationMathMode(atPerturbBoundary)).toBe(false);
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
    it('computes aspect-aware left-edge scale zoom * exp(-pi * max(aspect, 1)) without f64 underflow', () => {
      const shallow = computeExpmapEffectiveZoom(floatExpFromNumber(1.0), 1.0);
      expect(floatExpToNumber(shallow)).toBeCloseTo(Math.exp(-Math.PI), 10);

      // Portrait aspect clamps to 1.0
      const portrait = computeExpmapEffectiveZoom(floatExpFromNumber(1.0), 9 / 16);
      expect(floatExpCompare(portrait, shallow)).toBe(0);

      // Widescreen 16:9 and 21:9 compress the left edge dramatically
      const wide16x9 = computeExpmapEffectiveZoom(floatExpFromNumber(1.0), 16 / 9);
      expect(floatExpToNumber(wide16x9)).toBeCloseTo(Math.exp((-Math.PI * 16) / 9), 10);

      const ultra21x9 = computeExpmapEffectiveZoom(floatExpFromNumber(1.0), 21 / 9);
      expect(floatExpToNumber(ultra21x9)).toBeCloseTo(Math.exp((-Math.PI * 21) / 9), 10);

      // Arbitrary depth (1e-500) never underflows FloatExp
      const deep = computeExpmapEffectiveZoom(floatExpFromPowerOf10(-500), 21 / 9);
      expect(deep.mantissa).toBeGreaterThan(0);
      expect(deep.exp).toBeLessThan(-1660);
    });

    it('escalates F32 -> DS -> Perturb Exp using aspect-aware left-edge scale', () => {
      // Square (1:1): exp(-pi) ≈ 0.04321 -> DS below ~0.0231, Perturb below ~2.31e-9
      expect(
        resolveEffectiveMathMode(
          makeViewport({ zoom: 5e-2, projectionMode: 'expmap' }),
          { renderMode: 'auto' },
          1.0,
        ),
      ).toBe(0);

      expect(
        resolveEffectiveMathMode(
          makeViewport({ zoom: 1e-2, projectionMode: 'planar' }),
          { renderMode: 'auto' },
          1.0,
        ),
      ).toBe(0);
      expect(
        resolveEffectiveMathMode(
          makeViewport({ zoom: 1e-2, projectionMode: 'expmap' }),
          { renderMode: 'auto' },
          1.0,
        ),
      ).toBe(1);

      // Below 2.31e-9 at 1:1 with deep orbit routes directly to Perturb Exp (mode 2), never Perturb F32 (mode 3)
      const zoomExp = floatExpFromPowerOf10(-9);
      expect(
        resolveEffectiveMathMode(
          makeViewport({ zoomExp, hasDeepOrbit: true, projectionMode: 'planar' }),
          { renderMode: 'auto' },
          1.0,
        ),
      ).toBe(1);
      expect(
        resolveEffectiveMathMode(
          makeViewport({ zoomExp, hasDeepOrbit: true, projectionMode: 'expmap' }),
          { renderMode: 'auto' },
          1.0,
        ),
      ).toBe(2);

      // Without deep orbit, falls back to DS
      expect(
        resolveEffectiveMathMode(
          makeViewport({ zoomExp, hasDeepOrbit: false, projectionMode: 'expmap' }),
          { renderMode: 'auto' },
          1.0,
        ),
      ).toBe(1);

      // 16:9 widescreen: exp(-pi * 16/9) ≈ 3.75e-3 -> DS below ~0.266, Perturb below ~2.66e-8
      expect(
        resolveEffectiveMathMode(
          makeViewport({ zoom: 0.1, projectionMode: 'expmap' }),
          { renderMode: 'auto' },
          1.0,
        ),
      ).toBe(0);
      expect(
        resolveEffectiveMathMode(
          makeViewport({ zoom: 0.1, projectionMode: 'expmap' }),
          { renderMode: 'auto' },
          16 / 9,
        ),
      ).toBe(1);
      expect(
        resolveEffectiveMathMode(
          makeViewport({
            zoomExp: floatExpFromNumber(1e-8),
            hasDeepOrbit: true,
            projectionMode: 'expmap',
          }),
          { renderMode: 'auto' },
          1.0,
        ),
      ).toBe(1);
      expect(
        resolveEffectiveMathMode(
          makeViewport({
            zoomExp: floatExpFromNumber(1e-8),
            hasDeepOrbit: true,
            projectionMode: 'expmap',
          }),
          { renderMode: 'auto' },
          16 / 9,
        ),
      ).toBe(2);

      // 21:9 ultrawide: exp(-pi * 21/9) ≈ 6.55e-4 -> DS below ~1.526, Perturb below ~1.526e-7
      expect(
        resolveEffectiveMathMode(
          makeViewport({ zoom: 1.0, projectionMode: 'expmap' }),
          { renderMode: 'auto' },
          16 / 9,
        ),
      ).toBe(0);
      expect(
        resolveEffectiveMathMode(
          makeViewport({ zoom: 1.0, projectionMode: 'expmap' }),
          { renderMode: 'auto' },
          21 / 9,
        ),
      ).toBe(1);
      expect(
        resolveEffectiveMathMode(
          makeViewport({
            zoomExp: floatExpFromNumber(1e-7),
            hasDeepOrbit: true,
            projectionMode: 'expmap',
          }),
          { renderMode: 'auto' },
          16 / 9,
        ),
      ).toBe(1);
      expect(
        resolveEffectiveMathMode(
          makeViewport({
            zoomExp: floatExpFromNumber(1e-7),
            hasDeepOrbit: true,
            projectionMode: 'expmap',
          }),
          { renderMode: 'auto' },
          21 / 9,
        ),
      ).toBe(2);

      // isWaitingForInitialOrbit mirrors aspect-aware ExpMap escalation
      expect(
        isWaitingForInitialOrbit(
          {
            ...makeViewport({
              zoomExp: floatExpFromNumber(1e-7),
              hasDeepOrbit: false,
              projectionMode: 'expmap',
            }),
            isWorkerBusy: true,
          },
          { renderMode: 'auto' },
          16 / 9,
        ),
      ).toBe(false);
      expect(
        isWaitingForInitialOrbit(
          {
            ...makeViewport({
              zoomExp: floatExpFromNumber(1e-7),
              hasDeepOrbit: false,
              projectionMode: 'expmap',
            }),
            isWorkerBusy: true,
          },
          { renderMode: 'auto' },
          21 / 9,
        ),
      ).toBe(true);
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

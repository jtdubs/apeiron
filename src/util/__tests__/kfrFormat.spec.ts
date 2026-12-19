import { describe, expect, it } from 'vitest';
import {
  floatExpFromNumber,
  floatExpFromPowerOf10,
  floatExpLog10,
  floatExpToNumber,
} from '../floatExp';
import { formatKfr, isLikelyKfrText, parseKfr, type KfrViewportInput } from '../kfrFormat';
import { MAX_ZOOM_EXP, MIN_DEEP_ZOOM_EXP } from '../../ui/stores/viewportStore';

const DEEP_CR_60_DIGITS = '-0.743643887037158704752191506114774123456789012345678901234567';
const DEEP_CI_60_DIGITS = '0.131825904205311970493132056385139987654321098765432109876543';

function makeBaseViewport(overrides: Partial<KfrViewportInput> = {}): KfrViewportInput {
  return {
    anchorZr: '0.0',
    anchorZi: '0.0',
    anchorCr: '-0.75',
    anchorCi: '0.1',
    deltaZr: 0,
    deltaZi: 0,
    deltaCr: 0,
    deltaCi: 0,
    zoomExp: floatExpFromNumber(1.5),
    sliceAngle: 0,
    exponent: 2,
    paletteMaxIter: 500,
    ...overrides,
  };
}

describe('kfrFormat', () => {
  describe('parseKfr — Mandelbrot & basic syntax', () => {
    it('parses a standard Mandelbrot .kfr file and ignores Iterations/Rotation/unknown keys', () => {
      const kfr = [
        '# Kalles Fraktaler location',
        'Re: -0.7436438870371587',
        'Im: 0.131825904205312',
        'Zoom: 1000',
        'Iterations: 25000',
        'Rotation: 45',
        'Colors: 0,0,0,255,255,255',
        'SmoothMethod: 1',
      ].join('\n');

      const res = parseKfr(kfr);
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.isJulia).toBe(false);
      expect(res.sliceAngle).toBe(0);
      expect(res.anchorCr).toBe('-0.7436438870371587');
      expect(res.anchorCi).toBe('0.131825904205312');
      expect(res.anchorZr).toBe('0.0');
      expect(res.anchorZi).toBe('0.0');
      expect(res.deltaCr).toBe(0);
      expect(res.deltaCi).toBe(0);
      expect(res.deltaZr).toBe(0);
      expect(res.deltaZi).toBe(0);
      expect(res.exponent).toBe(2);
      expect(res.roll).toBe(0);
      expect(res.projectionMode).toBe('planar');
      expect(res.clamped).toBe(false);
      expect(res.warning).toBeUndefined();
      // apeironZoom = 2.0 / 1000 = 0.002
      expect(floatExpToNumber(res.zoomExp)).toBeCloseTo(0.002, 12);
    });

    it('handles CRLF line endings, UTF-8 BOM, case-insensitive keys, and comment lines', () => {
      const kfr =
        '\uFEFF; comment\r\n// another comment\r\n  re : -0.5 \r\n  im : 0.25 \r\n  zoom : 4 \r\n';
      const res = parseKfr(kfr);
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.anchorCr).toBe('-0.5');
      expect(res.anchorCi).toBe('0.25');
      expect(floatExpToNumber(res.zoomExp)).toBeCloseTo(0.5, 12);
    });

    it('preserves 60+ digit arbitrary-precision anchors verbatim', () => {
      const kfr = `Re: ${DEEP_CR_60_DIGITS}\nIm: ${DEEP_CI_60_DIGITS}\nZoom: 1E50\n`;
      const res = parseKfr(kfr);
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.anchorCr).toBe(DEEP_CR_60_DIGITS);
      expect(res.anchorCi).toBe(DEEP_CI_60_DIGITS);
    });
  });

  describe('parseKfr — arbitrary-exponent Zoom & clamping', () => {
    it('parses ultra-deep scientific notation (1.5E250, 2.5e+500, 2E1000) without f64 overflow', () => {
      const res250 = parseKfr('Re: -0.75\nIm: 0.1\nZoom: 1.5E250\n');
      expect(res250.ok).toBe(true);
      if (res250.ok) {
        // apeironZoom = 2 / (1.5e250) = (4/3)e-250
        expect(floatExpLog10(res250.zoomExp)).toBeCloseTo(-250 + Math.log10(2 / 1.5), 9);
        expect(res250.clamped).toBe(false);
      }

      const res500 = parseKfr('Re: -0.75\nIm: 0.1\nZoom: 2.5e+500\n');
      expect(res500.ok).toBe(true);
      if (res500.ok) {
        expect(floatExpLog10(res500.zoomExp)).toBeCloseTo(-500 + Math.log10(2 / 2.5), 9);
        expect(res500.clamped).toBe(false);
      }

      const res1000 = parseKfr('Re: -0.75\nIm: 0.1\nZoom: 2E1000\n');
      expect(res1000.ok).toBe(true);
      if (res1000.ok) {
        // apeironZoom = 2 / (2e1000) = 1e-1000 == MIN_DEEP_ZOOM_EXP
        expect(floatExpLog10(res1000.zoomExp)).toBeCloseTo(-1000, 8);
      }
    });

    it('parses 400+ digit plain-integer Zoom values without passing through parseFloat', () => {
      const zoom405 = `2${'0'.repeat(405)}`; // 2 * 10^405 -> apeironZoom = 1e-405
      const res = parseKfr(`Re: -0.75\nIm: 0.1\nZoom: ${zoom405}\n`);
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.clamped).toBe(false);
      expect(floatExpLog10(res.zoomExp)).toBeCloseTo(-405, 9);
    });

    it('clamps Zoom deeper than 1e-1000 to MIN_DEEP_ZOOM_EXP with clamped=true and warning', () => {
      const res = parseKfr('Re: -0.75\nIm: 0.1\nZoom: 1E1500\n');
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.clamped).toBe(true);
      expect(res.warning).toBeDefined();
      expect(res.zoomExp).toEqual(MIN_DEEP_ZOOM_EXP);
    });

    it('clamps very small magnification (Zoom < 0.4) to MAX_ZOOM_EXP with clamped=true and warning', () => {
      const res = parseKfr('Re: 0\nIm: 0\nZoom: 0.1\n');
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      // 2.0 / 0.1 = 20.0 > MAX_ZOOM_EXP (5.0)
      expect(res.clamped).toBe(true);
      expect(res.warning).toBeDefined();
      expect(res.zoomExp).toEqual(MAX_ZOOM_EXP);
    });

    it('rejects Zoom <= 0 and non-numeric Zoom strings', () => {
      for (const badZoom of ['0', '0.000', '-1', '-1E50', 'NaN', 'Infinity', 'abc']) {
        const res = parseKfr(`Re: 0\nIm: 0\nZoom: ${badZoom}\n`);
        expect(res.ok).toBe(false);
      }
    });
  });

  describe('parseKfr — Julia sets', () => {
    it('treats Julia: 0 as Mandelbrot even if JuliaReal/JuliaImag are present', () => {
      const kfr = [
        'Re: -0.75',
        'Im: 0.1',
        'Zoom: 2',
        'Julia: 0',
        'JuliaReal: -0.8',
        'JuliaImag: 0.156',
      ].join('\n');
      const res = parseKfr(kfr);
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.isJulia).toBe(false);
      expect(res.sliceAngle).toBe(0);
      expect(res.anchorCr).toBe('-0.75');
      expect(res.anchorCi).toBe('0.1');
      expect(res.anchorZr).toBe('0.0');
      expect(res.anchorZi).toBe('0.0');
    });

    it('parses Julia: 1 with JuliaReal/JuliaImag mapped to anchorCr/anchorCi and Re/Im to anchorZr/anchorZi', () => {
      const kfr = [
        'Re: 0.12345',
        'Im: -0.6789',
        'Zoom: 1E20',
        'Julia: 1',
        'JuliaReal: -0.8',
        'JuliaImag: 0.156',
      ].join('\n');
      const res = parseKfr(kfr);
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.isJulia).toBe(true);
      expect(res.sliceAngle).toBeCloseTo(Math.PI / 2, 12);
      expect(res.anchorCr).toBe('-0.8');
      expect(res.anchorCi).toBe('0.156');
      expect(res.anchorZr).toBe('0.12345');
      expect(res.anchorZi).toBe('-0.6789');
      expect(res.roll).toBe(0);
      expect(res.projectionMode).toBe('planar');
    });

    it('rejects Julia: 1 when JuliaReal or JuliaImag is missing or invalid', () => {
      expect(parseKfr('Re: 0\nIm: 0\nZoom: 2\nJulia: 1\n').ok).toBe(false);
      expect(parseKfr('Re: 0\nIm: 0\nZoom: 2\nJulia: 1\nJuliaReal: -0.8\n').ok).toBe(false);
      expect(
        parseKfr('Re: 0\nIm: 0\nZoom: 2\nJulia: 1\nJuliaReal: nope\nJuliaImag: 0.1\n').ok,
      ).toBe(false);
      expect(parseKfr('Re: 0\nIm: 0\nZoom: 2\nJulia: 2\n').ok).toBe(false);
    });
  });

  describe('parseKfr — FractalType, Power & malformed inputs', () => {
    it('accepts FractalType: 0 and rejects unsupported FractalType values', () => {
      expect(parseKfr('Re: 0\nIm: 0\nZoom: 2\nFractalType: 0\n').ok).toBe(true);

      const burningShip = parseKfr('Re: 0\nIm: 0\nZoom: 2\nFractalType: 1\n');
      expect(burningShip.ok).toBe(false);
      if (!burningShip.ok) {
        expect(burningShip.error).toMatch(/FractalType/i);
      }

      expect(parseKfr('Re: 0\nIm: 0\nZoom: 2\nFractalType: 2\n').ok).toBe(false);
      expect(parseKfr('Re: 0\nIm: 0\nZoom: 2\nFractalType: burning_ship\n').ok).toBe(false);
    });

    it('enforces Power bounds [1.0, 6.0] at shallow zoom and Power === 2 at deep zoom', () => {
      const shallowCubic = parseKfr('Re: 0\nIm: 0\nZoom: 2\nPower: 3\n');
      expect(shallowCubic.ok).toBe(true);
      if (shallowCubic.ok) {
        expect(shallowCubic.exponent).toBe(3);
      }

      expect(parseKfr('Re: 0\nIm: 0\nZoom: 2\nPower: 1\n').ok).toBe(true);
      expect(parseKfr('Re: 0\nIm: 0\nZoom: 2\nPower: 6\n').ok).toBe(true);
      expect(parseKfr('Re: 0\nIm: 0\nZoom: 2\nPower: 0.5\n').ok).toBe(false);
      expect(parseKfr('Re: 0\nIm: 0\nZoom: 2\nPower: 7\n').ok).toBe(false);
      expect(parseKfr('Re: 0\nIm: 0\nZoom: 2\nPower: NaN\n').ok).toBe(false);

      // Deep zoom (< 1e-12): Power 3 rejected, Power 2 accepted.
      const deepCubic = parseKfr('Re: 0\nIm: 0\nZoom: 1E20\nPower: 3\n');
      expect(deepCubic.ok).toBe(false);
      if (!deepCubic.ok) {
        expect(deepCubic.error).toMatch(/Power/i);
      }

      const deepQuadratic = parseKfr('Re: 0\nIm: 0\nZoom: 1E500\nPower: 2\n');
      expect(deepQuadratic.ok).toBe(true);
    });

    it('rejects empty text, missing required fields, and malformed coordinates', () => {
      expect(parseKfr('').ok).toBe(false);
      expect(parseKfr('   \n  ').ok).toBe(false);
      expect(parseKfr('Re: 0\nIm: 0\n').ok).toBe(false);
      expect(parseKfr('Re: 0\nZoom: 2\n').ok).toBe(false);
      expect(parseKfr('Im: 0\nZoom: 2\n').ok).toBe(false);
      expect(parseKfr('Re: 1.2.3\nIm: 0\nZoom: 2\n').ok).toBe(false);
      expect(parseKfr('Re: 0\nIm: NaN\nZoom: 2\n').ok).toBe(false);
    });
  });

  describe('formatKfr — serialization & round-trips', () => {
    it('folds deltas at shallow zoom and preserves 60-digit anchors verbatim at deep zoom', () => {
      const shallow = formatKfr(
        makeBaseViewport({
          anchorCr: '-0.75',
          anchorCi: '0.1',
          deltaCr: 0.05,
          deltaCi: -0.02,
          zoomExp: floatExpFromNumber(0.5),
        }),
      );
      expect(shallow.ok).toBe(true);
      if (shallow.ok) {
        const parsed = parseKfr(shallow.text);
        expect(parsed.ok).toBe(true);
        if (parsed.ok) {
          expect(Number(parsed.anchorCr)).toBeCloseTo(-0.7, 12);
          expect(Number(parsed.anchorCi)).toBeCloseTo(0.08, 12);
          expect(floatExpToNumber(parsed.zoomExp)).toBeCloseTo(0.5, 12);
        }
      }

      const deep = formatKfr(
        makeBaseViewport({
          anchorCr: DEEP_CR_60_DIGITS,
          anchorCi: DEEP_CI_60_DIGITS,
          deltaCr: 1e-18,
          deltaCi: -1e-18,
          zoomExp: floatExpFromPowerOf10(-500),
        }),
      );
      expect(deep.ok).toBe(true);
      if (deep.ok) {
        expect(deep.text).toContain(`Re: ${DEEP_CR_60_DIGITS}`);
        expect(deep.text).toContain(`Im: ${DEEP_CI_60_DIGITS}`);
        expect(deep.text).toContain('Zoom: 2E500');
      }
    });

    it('rejects oblique 4D slices on export', () => {
      const res = formatKfr(makeBaseViewport({ sliceAngle: Math.PI / 4 }));
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error).toMatch(/oblique/i);
      }
    });

    it('emits Power only when exponent != 2 and serializes Julia fields for sliceAngle = PI/2', () => {
      const cubic = formatKfr(makeBaseViewport({ exponent: 3 }));
      expect(cubic.ok).toBe(true);
      if (cubic.ok) {
        expect(cubic.text).toContain('Power: 3');
      }

      const quadratic = formatKfr(makeBaseViewport({ exponent: 2 }));
      expect(quadratic.ok).toBe(true);
      if (quadratic.ok) {
        expect(quadratic.text).not.toContain('Power:');
      }

      const julia = formatKfr(
        makeBaseViewport({
          sliceAngle: Math.PI / 2,
          anchorCr: '-0.8',
          anchorCi: '0.156',
          anchorZr: '0.1',
          anchorZi: '-0.2',
          zoomExp: floatExpFromNumber(0.25),
        }),
      );
      expect(julia.ok).toBe(true);
      if (julia.ok) {
        expect(julia.text).toContain('Julia: 1');
        expect(julia.text).toContain('JuliaReal: -0.8');
        expect(julia.text).toContain('JuliaImag: 0.156');
        expect(julia.text).toContain('Re: 0.1');
        expect(julia.text).toContain('Im: -0.2');
      }
    });

    it('round-trips Mandelbrot and Julia anchors and zoomExp accurately from 1e0 to 1e-1000', () => {
      const testScales = [
        floatExpFromNumber(1.5),
        floatExpFromNumber(1e-10),
        floatExpFromPowerOf10(-50, 3.25),
        floatExpFromPowerOf10(-250, 1.75),
        floatExpFromPowerOf10(-500, 4.5),
        floatExpFromPowerOf10(-1000, 1.0),
      ];

      for (const zoomExp of testScales) {
        const mandelExport = formatKfr(
          makeBaseViewport({
            anchorCr: DEEP_CR_60_DIGITS,
            anchorCi: DEEP_CI_60_DIGITS,
            zoomExp,
          }),
        );
        expect(mandelExport.ok).toBe(true);
        if (!mandelExport.ok) continue;

        const mandelParsed = parseKfr(mandelExport.text);
        expect(mandelParsed.ok).toBe(true);
        if (!mandelParsed.ok) continue;

        expect(mandelParsed.anchorCr).toBe(DEEP_CR_60_DIGITS);
        expect(mandelParsed.anchorCi).toBe(DEEP_CI_60_DIGITS);
        expect(floatExpLog10(mandelParsed.zoomExp)).toBeCloseTo(floatExpLog10(zoomExp), 7);
      }

      // Ultra-deep Julia round-trip
      const deepJuliaZoom = floatExpFromPowerOf10(-500, 2.0);
      const juliaExport = formatKfr(
        makeBaseViewport({
          sliceAngle: Math.PI / 2,
          anchorCr: '-0.745428',
          anchorCi: '0.113009',
          anchorZr: DEEP_CR_60_DIGITS,
          anchorZi: DEEP_CI_60_DIGITS,
          zoomExp: deepJuliaZoom,
        }),
      );
      expect(juliaExport.ok).toBe(true);
      if (juliaExport.ok) {
        const juliaParsed = parseKfr(juliaExport.text);
        expect(juliaParsed.ok).toBe(true);
        if (juliaParsed.ok) {
          expect(juliaParsed.isJulia).toBe(true);
          expect(juliaParsed.sliceAngle).toBeCloseTo(Math.PI / 2, 12);
          expect(juliaParsed.anchorCr).toBe('-0.745428');
          expect(juliaParsed.anchorCi).toBe('0.113009');
          expect(juliaParsed.anchorZr).toBe(DEEP_CR_60_DIGITS);
          expect(juliaParsed.anchorZi).toBe(DEEP_CI_60_DIGITS);
          expect(floatExpLog10(juliaParsed.zoomExp)).toBeCloseTo(floatExpLog10(deepJuliaZoom), 7);
        }
      }
    });
  });

  describe('isLikelyKfrText', () => {
    it('returns true for valid or partial .kfr snippets with at least two core keys', () => {
      expect(isLikelyKfrText('Re: -0.75\nIm: 0.1\nZoom: 100\n')).toBe(true);
      expect(isLikelyKfrText('\uFEFFre: -0.75\r\nim: 0.1\r\n')).toBe(true);
      expect(isLikelyKfrText('Re: -0.75\nZoom: -5\n')).toBe(true);
    });

    it('returns false for unrelated clipboard text', () => {
      expect(isLikelyKfrText('')).toBe(false);
      expect(isLikelyKfrText('Hello, world!')).toBe(false);
      expect(isLikelyKfrText('Re: Meeting tomorrow at 3pm')).toBe(false);
      expect(isLikelyKfrText('https://example.com/#v=123')).toBe(false);
      expect(isLikelyKfrText('{"Re": -0.75, "Im": 0.1, "Zoom": 10}')).toBe(false);
    });
  });
});

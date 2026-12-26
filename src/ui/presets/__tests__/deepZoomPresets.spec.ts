import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  DEEP_ZOOM_PRESETS,
  FRACTAL_FAMILY_LABELS,
  applyDeepZoomPreset,
  buildDefaultBookmarkTitle,
  buildUserBookmarkTags,
  classifyFractalFamily,
  filterPresets,
  foldViewportCoordinates,
  resolvePresetThumbnailUrl,
  type DeepZoomPreset,
  type UserBookmarkPreset,
} from '../deepZoomPresets';
import { calculateMaxIter, viewportStore } from '../../stores/viewportStore';
import { THEMES, renderStore } from '../../stores/renderStore';
import { deserializeState, serializeState } from '../../../util/urlSync';
import {
  FLOAT_EXP_ZERO,
  floatExpEquals,
  floatExpFromNumber,
  floatExpFromPowerOf10,
  floatExpLog10,
} from '../../../util/floatExp';

function countFractionalDigits(decimalStr: string): number {
  const parts = decimalStr.trim().split('.');
  return parts.length === 2 ? parts[1].length : 0;
}

describe('deepZoomPresets', () => {
  beforeEach(() => {
    viewportStore
      .getState()
      .setAnchorsAndDeltas('0.0', '0.0', '-0.8', '0.156', 0, 0, 0, 0, 1.5, 0, 2.0);
    renderStore.getState().setRenderMode('auto');
  });

  it('contains 19 curated presets with unique IDs, metadata, and normalized FloatExp zoom', () => {
    expect(DEEP_ZOOM_PRESETS).toHaveLength(19);

    const ids = new Set<string>();
    for (const preset of DEEP_ZOOM_PRESETS) {
      expect(ids.has(preset.id)).toBe(false);
      ids.add(preset.id);

      expect(preset.source).toBe('curated');
      expect(preset.thumbnailPath).toBe(`bookmarks/${preset.id}.png`);
      expect(preset.tags.length).toBeGreaterThan(0);
      expect(FRACTAL_FAMILY_LABELS[preset.fractalFamily]).toBeTruthy();

      expect(preset.zoomExp.mantissa).toBeGreaterThanOrEqual(0.5);
      expect(preset.zoomExp.mantissa).toBeLessThan(1.0);
      expect(Number.isInteger(preset.zoomExp.exp)).toBe(true);
      expect(calculateMaxIter(preset.zoomExp)).toBeGreaterThanOrEqual(150);
    }
  });

  it('has a valid pre-rendered PNG thumbnail under public/ for every preset', () => {
    const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const publicDir = path.resolve(process.cwd(), 'public');

    for (const preset of DEEP_ZOOM_PRESETS) {
      const fullPath = path.resolve(publicDir, preset.thumbnailPath);
      expect(fs.existsSync(fullPath), `Missing thumbnail: ${preset.thumbnailPath}`).toBe(true);
      const bytes = fs.readFileSync(fullPath);
      expect(bytes.length, `Empty thumbnail: ${preset.thumbnailPath}`).toBeGreaterThan(
        pngSignature.length,
      );
      expect(
        bytes.subarray(0, pngSignature.length).equals(pngSignature),
        `Invalid PNG header: ${preset.thumbnailPath}`,
      ).toBe(true);
    }
  });

  it('provides >= |log10(zoom)| + 15 decimal digits for irrational deep-zoom coordinates', () => {
    const irrationalIds = [
      'seahorse-valley',
      'feigenbaum-point',
      'period-3-antenna-spiral',
      'needle-misiurewicz',
      'julia-spiral-100',
    ];
    for (const id of irrationalIds) {
      const preset = DEEP_ZOOM_PRESETS.find((p) => p.id === id);
      expect(preset).toBeDefined();
      const depth = Math.ceil(Math.abs(floatExpLog10(preset!.zoomExp)));
      const minDigits = depth + 15;
      if (preset!.fractalFamily === 'mandelbrot') {
        expect(countFractionalDigits(preset!.anchorCr)).toBeGreaterThanOrEqual(minDigits);
        if (parseFloat(preset!.anchorCi) !== 0) {
          expect(countFractionalDigits(preset!.anchorCi)).toBeGreaterThanOrEqual(minDigits);
        }
      } else {
        expect(countFractionalDigits(preset!.anchorZr)).toBeGreaterThanOrEqual(minDigits);
        expect(countFractionalDigits(preset!.anchorZi)).toBeGreaterThanOrEqual(minDigits);
      }
    }
  });

  it.each(DEEP_ZOOM_PRESETS)(
    'applies preset "$id" into viewportStore and round-trips cleanly through URL serialization',
    (preset: DeepZoomPreset) => {
      applyDeepZoomPreset(preset);

      const v = viewportStore.getState();
      expect(v.anchorZr).toBe(preset.anchorZr);
      expect(v.anchorZi).toBe(preset.anchorZi);
      expect(v.anchorCr).toBe(preset.anchorCr);
      expect(v.anchorCi).toBe(preset.anchorCi);
      expect(v.deltaZr).toBe(0);
      expect(v.deltaZi).toBe(0);
      expect(v.deltaCr).toBe(0);
      expect(v.deltaCi).toBe(0);
      expect(floatExpEquals(v.zoomExp, preset.zoomExp)).toBe(true);
      expect(v.sliceAngle).toBeCloseTo(preset.sliceAngle, 8);
      expect(v.exponent).toBe(preset.exponent);
      expect(v.paletteMaxIter).toBe(calculateMaxIter(preset.zoomExp));

      const hash = serializeState();
      // Reset viewport to a completely different state before deserializing
      viewportStore
        .getState()
        .setAnchorsAndDeltas('0.1', '0.2', '0.3', '0.4', 0, 0, 0, 0, 2.0, 0.5, 3.0);

      expect(deserializeState(`#${hash}`)).toBe(true);
      const restored = viewportStore.getState();
      expect(restored.anchorZr).toBe(preset.anchorZr);
      expect(restored.anchorZi).toBe(preset.anchorZi);
      expect(restored.anchorCr).toBe(preset.anchorCr);
      expect(restored.anchorCi).toBe(preset.anchorCi);
      expect(restored.zoomExp.exp).toBe(preset.zoomExp.exp);
      expect(restored.zoomExp.mantissa).toBeCloseTo(preset.zoomExp.mantissa, 12);
      expect(restored.sliceAngle).toBeCloseTo(preset.sliceAngle, 8);
      expect(restored.exponent).toBe(preset.exponent);
    },
  );

  it('resets manual f32/ds renderMode to auto when applying deep presets (< 1e-11)', () => {
    const deepPreset = DEEP_ZOOM_PRESETS.find((p) => p.id === 'misiurewicz-antenna-400')!;
    const shallowPreset = DEEP_ZOOM_PRESETS.find((p) => p.id === 'classic-mandelbrot')!;

    renderStore.getState().setRenderMode('f32');
    applyDeepZoomPreset(deepPreset);
    expect(renderStore.getState().renderMode).toBe('auto');

    renderStore.getState().setRenderMode('ds');
    applyDeepZoomPreset(deepPreset);
    expect(renderStore.getState().renderMode).toBe('auto');

    // Manual perturbation mode is preserved on deep presets
    renderStore.getState().setRenderMode('perturbation');
    applyDeepZoomPreset(deepPreset);
    expect(renderStore.getState().renderMode).toBe('perturbation');

    // Manual f32 is preserved on shallow presets
    renderStore.getState().setRenderMode('f32');
    applyDeepZoomPreset(shallowPreset);
    expect(renderStore.getState().renderMode).toBe('f32');
  });

  it('preserves user palette, coloring mode, and surface settings when applying any preset', () => {
    const theme = THEMES.cyberpunk;
    const rs = renderStore.getState();
    rs.setPalette(theme.a, theme.b, theme.c, theme.d, 'cyberpunk');
    rs.setColoringMode('stripe');
    rs.setSurfaceMode('soft-glow');
    rs.setColorDensity(2.25);
    rs.setColorPhase(0.42);
    rs.setLighting(120, 35, 0.85, 48, 0.22, 0.3);

    for (const preset of DEEP_ZOOM_PRESETS) {
      applyDeepZoomPreset(preset);
      const after = renderStore.getState();
      expect(after.paletteName).toBe('cyberpunk');
      expect(after.paletteA).toEqual(theme.a);
      expect(after.paletteB).toEqual(theme.b);
      expect(after.paletteC).toEqual(theme.c);
      expect(after.paletteD).toEqual(theme.d);
      expect(after.coloringMode).toBe('stripe');
      expect(after.surfaceMode).toBe('soft-glow');
      expect(after.colorDensity).toBe(2.25);
      expect(after.colorPhase).toBe(0.42);
      expect(after.lightAzimuth).toBe(120);
      expect(after.lightElevation).toBe(35);
      expect(after.heightScale).toBe(0.22);
    }
  });

  describe('filterPresets', () => {
    it('filters accurately by category tab', () => {
      expect(filterPresets(DEEP_ZOOM_PRESETS, { category: 'all' })).toHaveLength(19);
      expect(filterPresets(DEEP_ZOOM_PRESETS, {})).toHaveLength(19);

      const mandelbrot = filterPresets(DEEP_ZOOM_PRESETS, { category: 'mandelbrot' });
      expect(mandelbrot).toHaveLength(10);
      expect(mandelbrot.every((p) => p.fractalFamily === 'mandelbrot')).toBe(true);

      const julia = filterPresets(DEEP_ZOOM_PRESETS, { category: 'julia' });
      expect(julia).toHaveLength(7);
      expect(julia.every((p) => p.fractalFamily === 'julia')).toBe(true);

      const deepZoom = filterPresets(DEEP_ZOOM_PRESETS, { category: 'deep-zoom' });
      expect(deepZoom).toHaveLength(6);
      expect(deepZoom.map((p) => p.id)).toEqual([
        'seahorse-valley',
        'feigenbaum-point',
        'period-3-antenna-spiral',
        'needle-misiurewicz',
        'misiurewicz-antenna-400',
        'julia-spiral-100',
      ]);

      const extended = filterPresets(DEEP_ZOOM_PRESETS, { category: 'extended' });
      expect(extended).toHaveLength(2);
      expect(extended.map((p) => p.id)).toEqual(['cubic-multibrot', 'julibrot-slice-45']);
    });

    it('matches queries case-insensitively across name, description, fractalFamily, and tags', () => {
      // Name match
      expect(filterPresets(DEEP_ZOOM_PRESETS, { query: 'SEAHORSE' }).map((p) => p.id)).toEqual([
        'seahorse-valley',
      ]);

      // Description match
      expect(filterPresets(DEEP_ZOOM_PRESETS, { query: 'golden-ratio' }).map((p) => p.id)).toEqual([
        'siegel-disk',
      ]);

      // Fractal family match
      expect(filterPresets(DEEP_ZOOM_PRESETS, { query: 'multibrot' }).map((p) => p.id)).toEqual([
        'cubic-multibrot',
      ]);

      // Tag match
      const misiurewicz = filterPresets(DEEP_ZOOM_PRESETS, { query: 'misiurewicz' });
      expect(misiurewicz.map((p) => p.id)).toEqual([
        'period-3-antenna-spiral',
        'needle-misiurewicz',
        'misiurewicz-antenna-400',
        'dendrite-julia',
      ]);

      // Combined category + query
      const juliaSpirals = filterPresets(DEEP_ZOOM_PRESETS, {
        category: 'julia',
        query: 'spiral',
      });
      expect(juliaSpirals.map((p) => p.id)).toEqual([
        'douadys-rabbit',
        'electric-filigree',
        'julia-spiral-100',
      ]);

      // Whitespace-only query behaves like empty query
      expect(filterPresets(DEEP_ZOOM_PRESETS, { query: '   ' })).toHaveLength(19);

      // Non-matching query returns empty array
      expect(filterPresets(DEEP_ZOOM_PRESETS, { query: 'nonexistent-fractal-xyz' })).toEqual([]);
    });

    it('filters user bookmarks under the saved category and combines with search queries', () => {
      const userBookmark: UserBookmarkPreset = {
        id: 'user-saved-1',
        name: 'My Custom Spiral',
        fractalFamily: 'mandelbrot',
        tags: ['saved', 'deep-zoom'],
        source: 'user',
        zoomLabel: '1.0e-20',
        description: 'Captured manually',
        anchorZr: '0.0',
        anchorZi: '0.0',
        anchorCr: '-0.75',
        anchorCi: '0.1',
        zoomExp: floatExpFromPowerOf10(-20, 1.0),
        sliceAngle: 0,
        exponent: 2,
        roll: 0.4,
        projectionMode: 'expmap',
        createdAt: 1_700_000_000_000,
        thumbnailUrl: 'blob:user-saved-1',
      };
      const combined: readonly DeepZoomPreset[] = [userBookmark, ...DEEP_ZOOM_PRESETS];

      const savedOnly = filterPresets(combined, { category: 'saved' });
      expect(savedOnly.map((p) => p.id)).toEqual(['user-saved-1']);

      expect(filterPresets(DEEP_ZOOM_PRESETS, { category: 'saved' })).toEqual([]);
      expect(
        filterPresets(combined, { category: 'saved', query: 'custom' }).map((p) => p.id),
      ).toEqual(['user-saved-1']);
      expect(filterPresets(combined, { category: 'saved', query: 'seahorse' })).toEqual([]);
      expect(filterPresets(combined, { query: 'saved' }).map((p) => p.id)).toEqual([
        'user-saved-1',
      ]);
    });
  });

  describe('user bookmark helpers', () => {
    it('resolves thumbnail URLs for user bookmarks, curated presets, and missing thumbnails', () => {
      const curated = DEEP_ZOOM_PRESETS[0];
      expect(resolvePresetThumbnailUrl(curated, '/apeiron/')).toBe(
        `/apeiron/${curated.thumbnailPath}`,
      );
      expect(resolvePresetThumbnailUrl(curated, '/apeiron')).toBe(
        `/apeiron/${curated.thumbnailPath}`,
      );
      expect(resolvePresetThumbnailUrl(curated, '')).toBe(curated.thumbnailPath);

      const userWithBlob: UserBookmarkPreset = {
        ...curated,
        id: 'u-blob',
        source: 'user',
        thumbnailPath: undefined,
        thumbnailUrl: 'blob:thumb-123',
        roll: 0,
        projectionMode: 'planar',
        createdAt: 1,
      };
      expect(resolvePresetThumbnailUrl(userWithBlob, '/apeiron/')).toBe('blob:thumb-123');

      const userWithoutThumb: UserBookmarkPreset = {
        ...userWithBlob,
        thumbnailUrl: undefined,
      };
      expect(resolvePresetThumbnailUrl(userWithoutThumb, '/apeiron/')).toBeNull();
    });

    it('classifies fractal families accurately across planes and exponents', () => {
      expect(classifyFractalFamily(0, 2)).toBe('mandelbrot');
      expect(classifyFractalFamily(0, 3)).toBe('multibrot');
      expect(classifyFractalFamily(Math.PI / 2, 2)).toBe('julia');
      expect(classifyFractalFamily(Math.PI / 2, 4)).toBe('julia');
      expect(classifyFractalFamily(Math.PI / 4, 2)).toBe('julibrot');
      expect(classifyFractalFamily(0.3, 3)).toBe('julibrot');
    });

    it('builds default bookmark titles from converged landmarks or family + zoom', () => {
      expect(
        buildDefaultBookmarkTitle({
          sliceAngle: 0,
          exponent: 2,
          zoomExp: floatExpFromPowerOf10(-25, 1.0),
          lastLandmarkResult: {
            kind: 'nucleus',
            period: 12,
            preperiod: 0,
            sizeExp: null,
            converged: true,
            cr: '-0.75',
            ci: '0.1',
          },
        }),
      ).toBe('Period-12 Minibrot');

      expect(
        buildDefaultBookmarkTitle({
          sliceAngle: 0,
          exponent: 2,
          zoomExp: floatExpFromPowerOf10(-30, 1.0),
          lastLandmarkResult: {
            kind: 'misiurewicz',
            period: 3,
            preperiod: 4,
            sizeExp: null,
            converged: true,
            cr: '-0.1',
            ci: '0.9',
          },
        }),
      ).toBe('M(4, 3) Misiurewicz');

      // Non-converged landmark falls back to <Family> · <zoomLabel>
      expect(
        buildDefaultBookmarkTitle({
          sliceAngle: Math.PI / 2,
          exponent: 2,
          zoomExp: floatExpFromNumber(1.5),
          lastLandmarkResult: {
            kind: 'nucleus',
            period: 5,
            preperiod: 0,
            sizeExp: null,
            converged: false,
            cr: null,
            ci: null,
          },
        }),
      ).toBe('Julia · 1.5e+0');

      expect(
        buildDefaultBookmarkTitle({
          sliceAngle: 0,
          exponent: 2,
          zoomExp: floatExpFromPowerOf10(-400, 1.0),
          lastLandmarkResult: null,
        }),
      ).toBe('Mandelbrot · 1.0e-400');
    });

    it('builds user bookmark tags with saved always present and deep-zoom below 1e-5', () => {
      expect(buildUserBookmarkTags(floatExpFromNumber(1.5))).toEqual(['saved']);
      expect(buildUserBookmarkTags(floatExpFromNumber(1e-5))).toEqual(['saved']);
      expect(buildUserBookmarkTags(floatExpFromPowerOf10(-6, 5.0))).toEqual(['saved', 'deep-zoom']);
      expect(buildUserBookmarkTags(floatExpFromPowerOf10(-200, 1.0))).toEqual([
        'saved',
        'deep-zoom',
      ]);
    });

    it('restores roll, projectionMode, and forwards aspect to promoteRenderModeForDeepZoom', () => {
      const expmapPreset: UserBookmarkPreset = {
        id: 'user-expmap',
        name: 'Expmap Roll',
        fractalFamily: 'mandelbrot',
        tags: ['saved', 'deep-zoom'],
        source: 'user',
        zoomLabel: '1.0e-8',
        description: '',
        anchorZr: '0.0',
        anchorZi: '0.0',
        anchorCr: '-0.75',
        anchorCi: '0.1',
        // At zoom = 1e-8:
        // aspect = 1.0 -> effectiveZoom = 1e-8 * exp(-pi) ≈ 4.32e-10 (>= 1e-10, stays f32)
        // aspect = 2.0 -> effectiveZoom = 1e-8 * exp(-2*pi) ≈ 1.87e-11 (< 1e-10, promotes to auto)
        zoomExp: floatExpFromPowerOf10(-8, 1.0),
        sliceAngle: 0,
        exponent: 2,
        roll: 0.75,
        projectionMode: 'expmap',
        createdAt: 1000,
      };

      renderStore.getState().setRenderMode('f32');
      applyDeepZoomPreset(expmapPreset, 1.0);
      expect(viewportStore.getState().roll).toBeCloseTo(0.75, 8);
      expect(viewportStore.getState().projectionMode).toBe('expmap');
      expect(renderStore.getState().renderMode).toBe('f32');

      renderStore.getState().setRenderMode('f32');
      applyDeepZoomPreset(expmapPreset, 2.0);
      expect(renderStore.getState().renderMode).toBe('auto');

      // Applying a curated preset resets roll to 0 and projectionMode to 'planar'
      applyDeepZoomPreset(DEEP_ZOOM_PRESETS[0]);
      expect(viewportStore.getState().roll).toBe(0);
      expect(viewportStore.getState().projectionMode).toBe('planar');
    });
  });

  describe('foldViewportCoordinates', () => {
    const highPrecisionCr =
      '-0.743643887037158704752191506114774123456789012345678901234567890123456789';
    const highPrecisionCi =
      '0.131825904205311970493132056385139987654321098765432109876543210987654321';

    it('preserves exact anchor strings when panOffset and deltas are zero', async () => {
      const rebaseMock = vi.fn();
      const folded = await foldViewportCoordinates(
        {
          anchorZr: '0.0',
          anchorZi: '0.0',
          anchorCr: highPrecisionCr,
          anchorCi: highPrecisionCi,
          deltaZr: 0,
          deltaZi: 0,
          deltaCr: 0,
          deltaCi: 0,
          panOffsetX: FLOAT_EXP_ZERO,
          panOffsetY: FLOAT_EXP_ZERO,
          zoomExp: floatExpFromPowerOf10(-50, 1.0),
          sliceAngle: 0,
        },
        rebaseMock,
      );

      expect(rebaseMock).not.toHaveBeenCalled();
      expect(folded).toEqual({
        anchorZr: '0.0',
        anchorZi: '0.0',
        anchorCr: highPrecisionCr,
        anchorCi: highPrecisionCi,
      });
    });

    it('folds pure Mandelbrot panOffset via rebaseAnchor and orthogonal deltaZr/Zi via f64', async () => {
      const rebaseMock = vi.fn(async () => ({
        cr: '-0.743643887037158704752191506114775',
        ci: '0.131825904205311970493132056385140',
        zr: '0.0',
        zi: '0.0',
      }));

      const folded = await foldViewportCoordinates(
        {
          anchorZr: '0.25',
          anchorZi: '-0.5',
          anchorCr: highPrecisionCr,
          anchorCi: highPrecisionCi,
          deltaZr: 0.125,
          deltaZi: 0,
          deltaCr: 0,
          deltaCi: 0,
          panOffsetX: floatExpFromPowerOf10(-33, -1.0),
          panOffsetY: floatExpFromPowerOf10(-33, 1.0),
          zoomExp: floatExpFromPowerOf10(-30, 1.0),
          sliceAngle: 0,
        },
        rebaseMock,
      );

      expect(rebaseMock).toHaveBeenCalledTimes(1);
      expect(rebaseMock).toHaveBeenCalledWith(expect.objectContaining({ isJulia: false }));
      expect(folded).toEqual({
        anchorZr: '0.375',
        anchorZi: '-0.5',
        anchorCr: '-0.743643887037158704752191506114775',
        anchorCi: '0.131825904205311970493132056385140',
      });
    });

    it('falls back to f64 addition on pure Mandelbrot when rebaseAnchor is omitted or rejects', async () => {
      const foldedNoRebase = await foldViewportCoordinates({
        anchorZr: '0.0',
        anchorZi: '0.0',
        anchorCr: '-0.5',
        anchorCi: '0.25',
        deltaZr: 0,
        deltaZi: 0,
        deltaCr: 0.125,
        deltaCi: -0.0625,
        panOffsetX: floatExpFromNumber(0.125),
        panOffsetY: floatExpFromNumber(-0.0625),
        zoomExp: floatExpFromNumber(1.0),
        sliceAngle: 0,
      });
      expect(foldedNoRebase).toEqual({
        anchorZr: '0.0',
        anchorZi: '0.0',
        anchorCr: '-0.375',
        anchorCi: '0.1875',
      });

      const failingRebase = vi.fn(async () => {
        throw new Error('bridge unavailable');
      });
      const foldedFallback = await foldViewportCoordinates(
        {
          anchorZr: '0.0',
          anchorZi: '0.0',
          anchorCr: '-0.5',
          anchorCi: '0.25',
          deltaZr: 0,
          deltaZi: 0,
          deltaCr: 0.25,
          deltaCi: 0,
          panOffsetX: floatExpFromNumber(0.25),
          panOffsetY: FLOAT_EXP_ZERO,
          zoomExp: floatExpFromNumber(1.0),
          sliceAngle: 0,
        },
        failingRebase,
      );
      expect(failingRebase).toHaveBeenCalledTimes(1);
      expect(foldedFallback.anchorCr).toBe('-0.25');
      expect(foldedFallback.anchorCi).toBe('0.25');
    });

    it('folds pure Julia panOffset via rebaseAnchor and orthogonal deltaCr/Ci via f64', async () => {
      const rebaseMock = vi.fn(async () => ({
        cr: '-0.8',
        ci: '0.156',
        zr: '-0.527503118643534610789746402444916',
        zi: '0.075912178352287867071814194826349',
      }));

      const folded = await foldViewportCoordinates(
        {
          anchorZr: highPrecisionCr,
          anchorZi: highPrecisionCi,
          anchorCr: '-0.8',
          anchorCi: '0.156',
          deltaZr: 0,
          deltaZi: 0,
          deltaCr: 0.05,
          deltaCi: 0,
          panOffsetX: floatExpFromPowerOf10(-33, -1.0),
          panOffsetY: floatExpFromPowerOf10(-33, 1.0),
          zoomExp: floatExpFromPowerOf10(-30, 1.0),
          sliceAngle: Math.PI / 2,
        },
        rebaseMock,
      );

      expect(rebaseMock).toHaveBeenCalledTimes(1);
      expect(rebaseMock).toHaveBeenCalledWith(expect.objectContaining({ isJulia: true }));
      expect(folded).toEqual({
        anchorZr: '-0.527503118643534610789746402444916',
        anchorZi: '0.075912178352287867071814194826349',
        anchorCr: '-0.75',
        anchorCi: '0.156',
      });
    });

    it('folds all four non-zero deltas directly on oblique 4D slices without calling rebaseAnchor', async () => {
      const rebaseMock = vi.fn();
      const folded = await foldViewportCoordinates(
        {
          anchorZr: '0.1',
          anchorZi: highPrecisionCi,
          anchorCr: '-0.5',
          anchorCi: '0.25',
          deltaZr: 0.25,
          deltaZi: 0,
          deltaCr: -0.125,
          deltaCi: 0.5,
          panOffsetX: floatExpFromNumber(0.5),
          panOffsetY: floatExpFromNumber(0.5),
          zoomExp: floatExpFromNumber(1.0),
          sliceAngle: Math.PI / 4,
        },
        rebaseMock,
      );

      expect(rebaseMock).not.toHaveBeenCalled();
      expect(folded).toEqual({
        anchorZr: '0.35',
        anchorZi: highPrecisionCi,
        anchorCr: '-0.625',
        anchorCi: '0.75',
      });
    });
  });
});

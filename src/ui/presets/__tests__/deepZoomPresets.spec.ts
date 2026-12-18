import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach } from 'vitest';
import {
  DEEP_ZOOM_PRESETS,
  FRACTAL_FAMILY_LABELS,
  applyDeepZoomPreset,
  filterPresets,
  type DeepZoomPreset,
} from '../deepZoomPresets';
import { calculateMaxIter, viewportStore } from '../../stores/viewportStore';
import { THEMES, renderStore } from '../../stores/renderStore';
import { deserializeState, serializeState } from '../../../util/urlSync';
import { floatExpEquals, floatExpLog10 } from '../../../util/floatExp';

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
  });
});

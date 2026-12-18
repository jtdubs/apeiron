import { describe, it, expect, beforeEach } from 'vitest';
import { DEEP_ZOOM_PRESETS, applyDeepZoomPreset, type DeepZoomPreset } from '../deepZoomPresets';
import { calculateMaxIter, viewportStore } from '../../stores/viewportStore';
import { renderStore } from '../../stores/renderStore';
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

  it('contains unique IDs and valid normalized FloatExp zoom and maxIter for every preset', () => {
    const ids = new Set<string>();
    for (const preset of DEEP_ZOOM_PRESETS) {
      expect(ids.has(preset.id)).toBe(false);
      ids.add(preset.id);

      expect(preset.zoomExp.mantissa).toBeGreaterThanOrEqual(0.5);
      expect(preset.zoomExp.mantissa).toBeLessThan(1.0);
      expect(Number.isInteger(preset.zoomExp.exp)).toBe(true);
      expect(calculateMaxIter(preset.zoomExp)).toBeGreaterThanOrEqual(150);
    }
  });

  it('provides >= |log10(zoom)| + 15 decimal digits for irrational deep-zoom coordinates', () => {
    const irrationalIds = [
      'seahorse-valley',
      'needle-misiurewicz',
      'julia-spiral-35',
      'julia-spiral-100',
    ];
    for (const id of irrationalIds) {
      const preset = DEEP_ZOOM_PRESETS.find((p) => p.id === id);
      expect(preset).toBeDefined();
      const depth = Math.ceil(Math.abs(floatExpLog10(preset!.zoomExp)));
      const minDigits = depth + 15;
      if (preset!.fractalType === 'Mandelbrot') {
        expect(countFractionalDigits(preset!.anchorCr)).toBeGreaterThanOrEqual(minDigits);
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
    const deepPreset = DEEP_ZOOM_PRESETS.find((p) => p.id === 'misiurewicz-antenna-100')!;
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
});

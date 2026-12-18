import { DEEP_ZOOM_PERTURB_THRESHOLD, viewportStore } from '../stores/viewportStore';
import { renderStore } from '../stores/renderStore';
import {
  type FloatExp,
  floatExpCompare,
  floatExpFromNumber,
  floatExpFromPowerOf10,
} from '../../util/floatExp';

export interface DeepZoomPreset {
  id: string;
  name: string;
  fractalType: 'Mandelbrot' | 'Julia';
  zoomLabel: string;
  description: string;
  anchorZr: string;
  anchorZi: string;
  anchorCr: string;
  anchorCi: string;
  zoomExp: FloatExp;
  sliceAngle: number;
  exponent: number;
}

// 125-digit repelling fixed point z = (1 - sqrt(1 - 4c)) / 2 for c = -0.8 + 0.156i (|2z| ≈ 1.066 > 1)
const JULIA_SPIRAL_FIXED_ZR =
  '-0.52750311864353461078974640244491533756674594781170816033987519700320301109745138718922408418720970362852781184464702165676755';
const JULIA_SPIRAL_FIXED_ZI =
  '0.07591217835228786707181419482634804636642219484797802253973259344918689150307895990731838855362083579152177367350923940814690';

// 70-digit real root of c^3 + 2c^2 + 2c + 2 = 0 (exact band-merging Misiurewicz point on the real needle)
const NEEDLE_MISIUREWICZ_CR =
  '-1.5436890126920763615708559718017479865252032976509839352408040378311686';

export const DEEP_ZOOM_PRESETS: readonly DeepZoomPreset[] = [
  {
    id: 'classic-mandelbrot',
    name: 'Classic Mandelbrot',
    fractalType: 'Mandelbrot',
    zoomLabel: '1.5e+0',
    description: 'Full overview of the quadratic Mandelbrot set.',
    anchorZr: '0.0',
    anchorZi: '0.0',
    anchorCr: '-0.5',
    anchorCi: '0.0',
    zoomExp: floatExpFromNumber(1.5),
    sliceAngle: 0.0,
    exponent: 2.0,
  },
  {
    id: 'seahorse-valley',
    name: 'Seahorse Valley',
    fractalType: 'Mandelbrot',
    zoomLabel: '5e-14',
    description: 'Double-spiral vortex between the main cardioid and period-2 bulb.',
    anchorZr: '0.0',
    anchorZi: '0.0',
    anchorCr: '-0.743643887037158704752191506114774',
    anchorCi: '0.131825904205311970493132056385139',
    zoomExp: floatExpFromPowerOf10(-14, 5.0),
    sliceAngle: 0.0,
    exponent: 2.0,
  },
  {
    id: 'needle-misiurewicz',
    name: 'Needle Misiurewicz',
    fractalType: 'Mandelbrot',
    zoomLabel: '1e-45',
    description: 'Band-merging Misiurewicz star along the real antenna (c³ + 2c² + 2c + 2 = 0).',
    anchorZr: '0.0',
    anchorZi: '0.0',
    anchorCr: NEEDLE_MISIUREWICZ_CR,
    anchorCi: '0.0',
    zoomExp: floatExpFromPowerOf10(-45, 1.0),
    sliceAngle: 0.0,
    exponent: 2.0,
  },
  {
    id: 'misiurewicz-antenna-100',
    name: 'Misiurewicz Tip',
    fractalType: 'Mandelbrot',
    zoomLabel: '1e-100',
    description: 'Exact real-axis antenna tip at c = -2 with self-similar filaments.',
    anchorZr: '0.0',
    anchorZi: '0.0',
    anchorCr: '-2.0',
    anchorCi: '0.0',
    zoomExp: floatExpFromPowerOf10(-100, 1.0),
    sliceAngle: 0.0,
    exponent: 2.0,
  },
  {
    id: 'misiurewicz-antenna-400',
    name: 'Abyssal Antenna',
    fractalType: 'Mandelbrot',
    zoomLabel: '1e-400',
    description: 'Beyond f64 underflow (~1e-308) using ComplexExp arbitrary-depth perturbation.',
    anchorZr: '0.0',
    anchorZi: '0.0',
    anchorCr: '-2.0',
    anchorCi: '0.0',
    zoomExp: floatExpFromPowerOf10(-400, 1.0),
    sliceAngle: 0.0,
    exponent: 2.0,
  },
  {
    id: 'julia-spiral-35',
    name: 'Julia Spiral Vortex',
    fractalType: 'Julia',
    zoomLabel: '1e-35',
    description: 'Repelling fixed-point spiral of c = -0.8 + 0.156i.',
    anchorZr: JULIA_SPIRAL_FIXED_ZR,
    anchorZi: JULIA_SPIRAL_FIXED_ZI,
    anchorCr: '-0.8',
    anchorCi: '0.156',
    zoomExp: floatExpFromPowerOf10(-35, 1.0),
    sliceAngle: Math.PI / 2,
    exponent: 2.0,
  },
  {
    id: 'julia-spiral-100',
    name: 'Deep Julia Spiral',
    fractalType: 'Julia',
    zoomLabel: '1e-100',
    description: 'Ultra-deep 125-digit repelling fixed-point spiral of c = -0.8 + 0.156i.',
    anchorZr: JULIA_SPIRAL_FIXED_ZR,
    anchorZi: JULIA_SPIRAL_FIXED_ZI,
    anchorCr: '-0.8',
    anchorCi: '0.156',
    zoomExp: floatExpFromPowerOf10(-100, 1.0),
    sliceAngle: Math.PI / 2,
    exponent: 2.0,
  },
];

/**
 * Applies a curated preset to viewportStore (Z before C) and resets manual f32/ds
 * render modes back to 'auto' when jumping into deep-zoom perturbation depths.
 */
export function applyDeepZoomPreset(preset: DeepZoomPreset): void {
  viewportStore
    .getState()
    .setAnchorsAndDeltas(
      preset.anchorZr,
      preset.anchorZi,
      preset.anchorCr,
      preset.anchorCi,
      0.0,
      0.0,
      0.0,
      0.0,
      preset.zoomExp,
      preset.sliceAngle,
      preset.exponent,
    );

  if (floatExpCompare(preset.zoomExp, DEEP_ZOOM_PERTURB_THRESHOLD) < 0) {
    const renderState = renderStore.getState();
    if (renderState.renderMode === 'f32' || renderState.renderMode === 'ds') {
      renderState.setRenderMode('auto');
    }
  }
}

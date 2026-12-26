import {
  isPurePlane,
  viewportStore,
  type ProjectionMode,
  type ViewportState,
} from '../stores/viewportStore';
import { promoteRenderModeForDeepZoom } from '../stores/renderModeHelper';
import type { RebaseAnchorInput, RebaseAnchorResult } from '../../engine/DeepZoomOrchestrator';
import {
  type FloatExp,
  floatExpCompare,
  floatExpFormat,
  floatExpFromNumber,
  floatExpFromPowerOf10,
  floatExpToNumber,
} from '../../util/floatExp';

export type FractalFamily = 'mandelbrot' | 'julia' | 'multibrot' | 'julibrot';

export type PresetSource = 'curated' | 'user';

export type PresetTag =
  | 'overview'
  | 'landmark'
  | 'valley'
  | 'spiral'
  | 'minibrot'
  | 'misiurewicz'
  | 'deep-zoom'
  | 'cascade'
  | 'dendrite'
  | 'siegel'
  | 'filigree'
  | '4d'
  | 'higher-power'
  | 'saved';

export type PresetCategory = 'all' | 'saved' | 'mandelbrot' | 'julia' | 'deep-zoom' | 'extended';

export interface PresetFilterOptions {
  category?: PresetCategory;
  query?: string;
}

export interface DeepZoomPreset {
  id: string;
  name: string;
  fractalFamily: FractalFamily;
  tags: readonly PresetTag[];
  thumbnailPath?: string;
  thumbnailUrl?: string;
  source: PresetSource;
  zoomLabel: string;
  description: string;
  anchorZr: string;
  anchorZi: string;
  anchorCr: string;
  anchorCi: string;
  zoomExp: FloatExp;
  sliceAngle: number;
  exponent: number;
  roll?: number;
  projectionMode?: ProjectionMode;
  createdAt?: number;
}

export interface CuratedPreset extends DeepZoomPreset {
  source: 'curated';
  thumbnailPath: string;
}

export interface UserBookmarkPreset extends DeepZoomPreset {
  source: 'user';
  createdAt: number;
  thumbnailUrl?: string;
  roll: number;
  projectionMode: ProjectionMode;
}

export interface FoldedViewportCoordinates {
  anchorZr: string;
  anchorZi: string;
  anchorCr: string;
  anchorCi: string;
}

export type FoldableViewportState = Pick<
  ViewportState,
  | 'anchorZr'
  | 'anchorZi'
  | 'anchorCr'
  | 'anchorCi'
  | 'deltaZr'
  | 'deltaZi'
  | 'deltaCr'
  | 'deltaCi'
  | 'panOffsetX'
  | 'panOffsetY'
  | 'zoomExp'
  | 'sliceAngle'
>;

export type RebaseAnchorFn = (input: RebaseAnchorInput) => Promise<RebaseAnchorResult>;

export const FRACTAL_FAMILY_LABELS: Record<FractalFamily, string> = {
  mandelbrot: 'Mandelbrot',
  julia: 'Julia',
  multibrot: 'Multibrot',
  julibrot: 'Julibrot',
};

const DEEP_ZOOM_CATEGORY_THRESHOLD = floatExpFromNumber(1e-5);

// 125-digit repelling fixed point z = (1 - sqrt(1 - 4c)) / 2 for c = -0.8 + 0.156i (|2z| ≈ 1.066 > 1)
const JULIA_SPIRAL_FIXED_ZR =
  '-0.52750311864353461078974640244491533756674594781170816033987519700320301109745138718922408418720970362852781184464702165676755';
const JULIA_SPIRAL_FIXED_ZI =
  '0.07591217835228786707181419482634804636642219484797802253973259344918689150307895990731838855362083579152177367350923940814690';

// 70-digit real root of c^3 + 2c^2 + 2c + 2 = 0 (exact band-merging Misiurewicz point on the real needle)
const NEEDLE_MISIUREWICZ_CR =
  '-1.5436890126920763615708559718017479865252032976509839352408040378311686';

// 65-digit exact M_{4,1} Misiurewicz point on the period-3 antenna (root of z_3(c) + z_4(c) = 0, so z_4 = z_5)
const PERIOD_3_ANTENNA_MISIUREWICZ_CR =
  '-0.10109636384562216102578544573862256546380544282625348387693117766';
const PERIOD_3_ANTENNA_MISIUREWICZ_CI =
  '0.95628651080914150077109605772997743580983333651052917003431432150';

// 40-digit Myrberg-Feigenbaum accumulation point of the period-doubling cascade (OEIS A218453)
const FEIGENBAUM_CR = '-1.4011551890920506005238267878938612922263';

// 25-digit real root of c^3 + 2c^2 + c + 1 = 0 (period-3 minibrot center & Airplane Julia parameter)
const AIRPLANE_PERIOD_3_CR = '-1.7548776662466927600495089';

// 25-digit complex root of c^3 + 2c^2 + c + 1 = 0 (Douady's Rabbit Julia parameter)
const DOUADY_RABBIT_CR = '-0.1225611668766536199752456';
const DOUADY_RABBIT_CI = '0.7448617666197442365931704';

// Golden Mean Siegel Disk: c = λ/2 - λ²/4 where λ = exp(2πi * (√5 - 1)/2)
const GOLDEN_SIEGEL_CR = '-0.3905408702184000';
const GOLDEN_SIEGEL_CI = '-0.5867879073469687';

export const DEEP_ZOOM_PRESETS: readonly CuratedPreset[] = [
  // --- Mandelbrot Landmarks (6) ---
  {
    id: 'classic-mandelbrot',
    name: 'Classic Mandelbrot',
    fractalFamily: 'mandelbrot',
    tags: ['overview', 'landmark'],
    thumbnailPath: 'bookmarks/classic-mandelbrot.png',
    source: 'curated',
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
    fractalFamily: 'mandelbrot',
    tags: ['landmark', 'valley', 'spiral', 'deep-zoom'],
    thumbnailPath: 'bookmarks/seahorse-valley.png',
    source: 'curated',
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
    id: 'elephant-valley',
    name: 'Elephant Valley',
    fractalFamily: 'mandelbrot',
    tags: ['landmark', 'valley', 'spiral'],
    thumbnailPath: 'bookmarks/elephant-valley.png',
    source: 'curated',
    zoomLabel: '2e-3',
    description: 'Curling elephant-trunk spirals inside the main cardioid cusp.',
    anchorZr: '0.0',
    anchorZi: '0.0',
    anchorCr: '0.275',
    anchorCi: '0.006',
    zoomExp: floatExpFromPowerOf10(-3, 2.0),
    sliceAngle: 0.0,
    exponent: 2.0,
  },
  {
    id: 'triple-spiral-valley',
    name: 'Triple Spiral Valley',
    fractalFamily: 'mandelbrot',
    tags: ['landmark', 'valley', 'spiral'],
    thumbnailPath: 'bookmarks/triple-spiral-valley.png',
    source: 'curated',
    zoomLabel: '1e-2',
    description: 'Three-armed logarithmic spirals pinching between the cardioid and period-3 bulb.',
    anchorZr: '0.0',
    anchorZi: '0.0',
    anchorCr: '-0.088',
    anchorCi: '0.654',
    zoomExp: floatExpFromPowerOf10(-2, 1.0),
    sliceAngle: 0.0,
    exponent: 2.0,
  },
  {
    id: 'scepter-valley',
    name: 'Scepter Valley',
    fractalFamily: 'mandelbrot',
    tags: ['landmark', 'valley'],
    thumbnailPath: 'bookmarks/scepter-valley.png',
    source: 'curated',
    zoomLabel: '4e-3',
    description: 'Ornamental scepter filaments crowning the period-2 to period-4 neck.',
    anchorZr: '0.0',
    anchorZi: '0.0',
    anchorCr: '-1.25066',
    anchorCi: '0.02012',
    zoomExp: floatExpFromPowerOf10(-3, 4.0),
    sliceAngle: 0.0,
    exponent: 2.0,
  },
  {
    id: 'period-3-minibrot',
    name: 'Period-3 Minibrot',
    fractalFamily: 'mandelbrot',
    tags: ['landmark', 'minibrot'],
    thumbnailPath: 'bookmarks/period-3-minibrot.png',
    source: 'curated',
    zoomLabel: '4e-2',
    description: '"The Island": largest self-similar baby Mandelbrot along the real antenna.',
    anchorZr: '0.0',
    anchorZi: '0.0',
    anchorCr: AIRPLANE_PERIOD_3_CR,
    anchorCi: '0.0',
    zoomExp: floatExpFromPowerOf10(-2, 4.0),
    sliceAngle: 0.0,
    exponent: 2.0,
  },

  // --- Mandelbrot Deep Zoom (4) ---
  {
    id: 'feigenbaum-point',
    name: 'Feigenbaum Point',
    fractalFamily: 'mandelbrot',
    tags: ['deep-zoom', 'cascade', 'landmark'],
    thumbnailPath: 'bookmarks/feigenbaum-point.png',
    source: 'curated',
    zoomLabel: '5e-6',
    description: 'Accumulation limit of the infinite period-doubling cascade on the real axis.',
    anchorZr: '0.0',
    anchorZi: '0.0',
    anchorCr: FEIGENBAUM_CR,
    anchorCi: '0.0',
    zoomExp: floatExpFromPowerOf10(-6, 5.0),
    sliceAngle: 0.0,
    exponent: 2.0,
  },
  {
    id: 'period-3-antenna-spiral',
    name: 'Period-3 Antenna Spiral',
    fractalFamily: 'mandelbrot',
    tags: ['deep-zoom', 'misiurewicz', 'spiral'],
    thumbnailPath: 'bookmarks/period-3-antenna-spiral.png',
    source: 'curated',
    zoomLabel: '1e-35',
    description: 'Exact M₄,₁ Misiurewicz spiral on the period-3 antenna (65-digit algebraic root).',
    anchorZr: '0.0',
    anchorZi: '0.0',
    anchorCr: PERIOD_3_ANTENNA_MISIUREWICZ_CR,
    anchorCi: PERIOD_3_ANTENNA_MISIUREWICZ_CI,
    zoomExp: floatExpFromPowerOf10(-35, 1.0),
    sliceAngle: 0.0,
    exponent: 2.0,
  },
  {
    id: 'needle-misiurewicz',
    name: 'Needle Misiurewicz',
    fractalFamily: 'mandelbrot',
    tags: ['deep-zoom', 'misiurewicz'],
    thumbnailPath: 'bookmarks/needle-misiurewicz.png',
    source: 'curated',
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
    id: 'misiurewicz-antenna-400',
    name: 'Abyssal Antenna',
    fractalFamily: 'mandelbrot',
    tags: ['deep-zoom', 'misiurewicz'],
    thumbnailPath: 'bookmarks/misiurewicz-antenna-400.png',
    source: 'curated',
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

  // --- Julia Sets (7) ---
  {
    id: 'douadys-rabbit',
    name: "Douady's Rabbit",
    fractalFamily: 'julia',
    tags: ['landmark', 'spiral'],
    thumbnailPath: 'bookmarks/douadys-rabbit.png',
    source: 'curated',
    zoomLabel: '1.5e+0',
    description: 'Classic period-3 superattracting Julia set with twin rabbit-ear lobes.',
    anchorZr: '0.0',
    anchorZi: '0.0',
    anchorCr: DOUADY_RABBIT_CR,
    anchorCi: DOUADY_RABBIT_CI,
    zoomExp: floatExpFromNumber(1.5),
    sliceAngle: Math.PI / 2,
    exponent: 2.0,
  },
  {
    id: 'siegel-disk',
    name: 'Golden Mean Siegel Disk',
    fractalFamily: 'julia',
    tags: ['landmark', 'siegel'],
    thumbnailPath: 'bookmarks/siegel-disk.png',
    source: 'curated',
    zoomLabel: '1.5e+0',
    description: 'Irrationally indifferent fixed point with golden-ratio rotational whorls.',
    anchorZr: '0.0',
    anchorZi: '0.0',
    anchorCr: GOLDEN_SIEGEL_CR,
    anchorCi: GOLDEN_SIEGEL_CI,
    zoomExp: floatExpFromNumber(1.5),
    sliceAngle: Math.PI / 2,
    exponent: 2.0,
  },
  {
    id: 'dendrite-julia',
    name: 'Dendrite',
    fractalFamily: 'julia',
    tags: ['landmark', 'dendrite', 'misiurewicz'],
    thumbnailPath: 'bookmarks/dendrite-julia.png',
    source: 'curated',
    zoomLabel: '1.5e+0',
    description: 'Lightning-branch Misiurewicz Julia set with zero interior at c = i.',
    anchorZr: '0.0',
    anchorZi: '0.0',
    anchorCr: '0.0',
    anchorCi: '1.0',
    zoomExp: floatExpFromNumber(1.5),
    sliceAngle: Math.PI / 2,
    exponent: 2.0,
  },
  {
    id: 'san-marco-julia',
    name: 'San Marco',
    fractalFamily: 'julia',
    tags: ['landmark'],
    thumbnailPath: 'bookmarks/san-marco-julia.png',
    source: 'curated',
    zoomLabel: '1.5e+0',
    description: 'Basilica-like parabolic Julia set at the period-2 bifurcation (c = -0.75).',
    anchorZr: '0.0',
    anchorZi: '0.0',
    anchorCr: '-0.75',
    anchorCi: '0.0',
    zoomExp: floatExpFromNumber(1.5),
    sliceAngle: Math.PI / 2,
    exponent: 2.0,
  },
  {
    id: 'airplane-julia',
    name: 'Airplane',
    fractalFamily: 'julia',
    tags: ['landmark'],
    thumbnailPath: 'bookmarks/airplane-julia.png',
    source: 'curated',
    zoomLabel: '1.5e+0',
    description: 'Symmetric real-axis period-3 Julia set corresponding to the Island minibrot.',
    anchorZr: '0.0',
    anchorZi: '0.0',
    anchorCr: AIRPLANE_PERIOD_3_CR,
    anchorCi: '0.0',
    zoomExp: floatExpFromNumber(1.5),
    sliceAngle: Math.PI / 2,
    exponent: 2.0,
  },
  {
    id: 'electric-filigree',
    name: 'Electric Filigree',
    fractalFamily: 'julia',
    tags: ['filigree', 'spiral'],
    thumbnailPath: 'bookmarks/electric-filigree.png',
    source: 'curated',
    zoomLabel: '1.5e+0',
    description: 'Delicate lacy tendrils near the Elephant Valley boundary (c = 0.285 + 0.01i).',
    anchorZr: '0.0',
    anchorZi: '0.0',
    anchorCr: '0.285',
    anchorCi: '0.01',
    zoomExp: floatExpFromNumber(1.5),
    sliceAngle: Math.PI / 2,
    exponent: 2.0,
  },
  {
    id: 'julia-spiral-100',
    name: 'Deep Julia Spiral',
    fractalFamily: 'julia',
    tags: ['deep-zoom', 'spiral'],
    thumbnailPath: 'bookmarks/julia-spiral-100.png',
    source: 'curated',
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

  // --- Extended Modes (2) ---
  {
    id: 'cubic-multibrot',
    name: 'Cubic Multibrot',
    fractalFamily: 'multibrot',
    tags: ['higher-power', 'overview'],
    thumbnailPath: 'bookmarks/cubic-multibrot.png',
    source: 'curated',
    zoomLabel: '1.5e+0',
    description: 'Two-fold symmetric higher-order Mandelbrot set generated by z³ + c.',
    anchorZr: '0.0',
    anchorZi: '0.0',
    anchorCr: '0.0',
    anchorCi: '0.0',
    zoomExp: floatExpFromNumber(1.5),
    sliceAngle: 0.0,
    exponent: 3.0,
  },
  {
    id: 'julibrot-slice-45',
    name: '4D Julibrot Slice',
    fractalFamily: 'julibrot',
    tags: ['4d', 'overview'],
    thumbnailPath: 'bookmarks/julibrot-slice-45.png',
    source: 'curated',
    zoomLabel: '1.5e+0',
    description: 'Oblique 45° (π/4) cross-section bridging the Mandelbrot and Julia planes.',
    anchorZr: '0.0',
    anchorZi: '0.0',
    anchorCr: '-0.5',
    anchorCi: '0.0',
    zoomExp: floatExpFromNumber(1.5),
    sliceAngle: Math.PI / 4,
    exponent: 2.0,
  },
];

/**
 * Resolves the displayable thumbnail URL for either a user bookmark (`thumbnailUrl`)
 * or a curated preset (`thumbnailPath` relative to `baseUrl`). Returns `null` when
 * no thumbnail is available.
 */
export function resolvePresetThumbnailUrl(preset: DeepZoomPreset, baseUrl: string): string | null {
  if (preset.thumbnailUrl && preset.thumbnailUrl.length > 0) {
    return preset.thumbnailUrl;
  }
  if (preset.thumbnailPath && preset.thumbnailPath.length > 0) {
    const normalizedPath = preset.thumbnailPath.replace(/^\/+/, '');
    if (baseUrl.length === 0) {
      return normalizedPath;
    }
    const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
    return `${normalizedBase}${normalizedPath}`;
  }
  return null;
}

/**
 * Classifies the fractal family for a viewport slice angle and exponent.
 */
export function classifyFractalFamily(sliceAngle: number, exponent: number): FractalFamily {
  if (!isPurePlane(sliceAngle)) {
    return 'julibrot';
  }
  if (Math.abs(sliceAngle - Math.PI / 2) < 1e-4) {
    return 'julia';
  }
  if (Math.abs(exponent - 2.0) > 1e-4) {
    return 'multibrot';
  }
  return 'mandelbrot';
}

/**
 * Formats a compact scientific-notation zoom label for bookmark badges and titles.
 */
export function formatBookmarkZoomLabel(zoomExp: FloatExp): string {
  return floatExpFormat(zoomExp, 1);
}

/**
 * Builds a sensible default title for a newly captured user bookmark.
 * Uses the active converged landmark when present; otherwise `<Family> · <zoomLabel>`.
 */
export function buildDefaultBookmarkTitle(
  state: Pick<ViewportState, 'sliceAngle' | 'exponent' | 'zoomExp' | 'lastLandmarkResult'>,
): string {
  const landmark = state.lastLandmarkResult;
  if (landmark && landmark.converged) {
    if (landmark.kind === 'nucleus') {
      return `Period-${landmark.period} Minibrot`;
    }
    return `M(${landmark.preperiod}, ${landmark.period}) Misiurewicz`;
  }
  const family = classifyFractalFamily(state.sliceAngle, state.exponent);
  return `${FRACTAL_FAMILY_LABELS[family]} · ${formatBookmarkZoomLabel(state.zoomExp)}`;
}

/**
 * Computes canonical preset tags for a user bookmark based on its zoom depth.
 */
export function buildUserBookmarkTags(zoomExp: FloatExp): PresetTag[] {
  const tags: PresetTag[] = ['saved'];
  if (floatExpCompare(zoomExp, DEEP_ZOOM_CATEGORY_THRESHOLD) < 0) {
    tags.push('deep-zoom');
  }
  return tags;
}

function foldDecimalF64(anchor: string, delta: number): string {
  if (delta === 0 || !Number.isFinite(delta)) {
    return anchor;
  }
  const base = Number(anchor);
  if (!Number.isFinite(base)) {
    return anchor;
  }
  return String(base + delta);
}

/**
 * Folds live viewport pan offsets and deltas into canonical anchor strings:
 * - Pure Mandelbrot: folds `panOffsetX/Y` into `anchorCr/Ci` (via `rebaseAnchor`
 *   when non-zero and provided; f64 fallback otherwise) and folds any non-zero
 *   `deltaZr/Zi` into `anchorZr/Zi` via f64 addition.
 * - Pure Julia: folds `panOffsetX/Y` into `anchorZr/Zi` (via `rebaseAnchor` when
 *   non-zero and provided; f64 fallback otherwise) and folds any non-zero
 *   `deltaCr/Ci` into `anchorCr/Ci` via f64 addition.
 * - Oblique 4D slice: folds all four non-zero `deltaZr/Zi/Cr/Ci` via f64 addition
 *   directly without calling `rebaseAnchor`.
 */
export async function foldViewportCoordinates(
  state: FoldableViewportState,
  rebaseAnchor?: RebaseAnchorFn,
): Promise<FoldedViewportCoordinates> {
  if (!isPurePlane(state.sliceAngle)) {
    return {
      anchorZr: foldDecimalF64(state.anchorZr, state.deltaZr),
      anchorZi: foldDecimalF64(state.anchorZi, state.deltaZi),
      anchorCr: foldDecimalF64(state.anchorCr, state.deltaCr),
      anchorCi: foldDecimalF64(state.anchorCi, state.deltaCi),
    };
  }

  const isJulia = Math.abs(state.sliceAngle - Math.PI / 2) < 1e-4;
  const hasNonZeroPan = state.panOffsetX.mantissa !== 0 || state.panOffsetY.mantissa !== 0;

  let anchorZr = state.anchorZr;
  let anchorZi = state.anchorZi;
  let anchorCr = state.anchorCr;
  let anchorCi = state.anchorCi;

  if (hasNonZeroPan) {
    let rebased: RebaseAnchorResult | null = null;
    if (rebaseAnchor) {
      try {
        rebased = await rebaseAnchor({
          anchorCr: state.anchorCr,
          anchorCi: state.anchorCi,
          anchorZr: state.anchorZr,
          anchorZi: state.anchorZi,
          panOffsetX: state.panOffsetX,
          panOffsetY: state.panOffsetY,
          zoomExp: state.zoomExp,
          isJulia,
        });
      } catch {
        rebased = null;
      }
    }

    if (rebased) {
      if (isJulia) {
        anchorZr = rebased.zr;
        anchorZi = rebased.zi;
      } else {
        anchorCr = rebased.cr;
        anchorCi = rebased.ci;
      }
    } else if (isJulia) {
      anchorZr = foldDecimalF64(state.anchorZr, floatExpToNumber(state.panOffsetX));
      anchorZi = foldDecimalF64(state.anchorZi, floatExpToNumber(state.panOffsetY));
    } else {
      anchorCr = foldDecimalF64(state.anchorCr, floatExpToNumber(state.panOffsetX));
      anchorCi = foldDecimalF64(state.anchorCi, floatExpToNumber(state.panOffsetY));
    }
  }

  if (isJulia) {
    anchorCr = foldDecimalF64(anchorCr, state.deltaCr);
    anchorCi = foldDecimalF64(anchorCi, state.deltaCi);
  } else {
    anchorZr = foldDecimalF64(anchorZr, state.deltaZr);
    anchorZi = foldDecimalF64(anchorZi, state.deltaZi);
  }

  return { anchorZr, anchorZi, anchorCr, anchorCi };
}

/**
 * Pure filter helper for the Bookmarks Navigator.
 * Supports category tabs and case-insensitive substring matching across
 * name, description, fractalFamily, and tags.
 */
export function filterPresets(
  presets: readonly DeepZoomPreset[],
  options: PresetFilterOptions = {},
): DeepZoomPreset[] {
  const { category = 'all', query = '' } = options;
  const trimmed = query.trim().toLowerCase();

  return presets.filter((preset) => {
    if (category === 'saved' && preset.source !== 'user' && !preset.tags.includes('saved')) {
      return false;
    }
    if (category === 'mandelbrot' && preset.fractalFamily !== 'mandelbrot') {
      return false;
    }
    if (category === 'julia' && preset.fractalFamily !== 'julia') {
      return false;
    }
    if (
      category === 'deep-zoom' &&
      !preset.tags.includes('deep-zoom') &&
      floatExpCompare(preset.zoomExp, DEEP_ZOOM_CATEGORY_THRESHOLD) >= 0
    ) {
      return false;
    }
    if (
      category === 'extended' &&
      preset.fractalFamily !== 'multibrot' &&
      preset.fractalFamily !== 'julibrot'
    ) {
      return false;
    }

    if (!trimmed) {
      return true;
    }

    return (
      preset.name.toLowerCase().includes(trimmed) ||
      preset.description.toLowerCase().includes(trimmed) ||
      preset.fractalFamily.toLowerCase().includes(trimmed) ||
      preset.tags.some((tag) => tag.toLowerCase().includes(trimmed))
    );
  });
}

/**
 * Applies a curated or user bookmark preset to viewportStore (Z before C) and resets
 * manual f32/ds render modes back to 'auto' when jumping into deep-zoom perturbation
 * depths. Preserves the user's active palette, coloring mode, and surface settings.
 */
export function applyDeepZoomPreset(preset: DeepZoomPreset, aspect = 1.0): void {
  const roll = preset.roll ?? 0;
  const projectionMode = preset.projectionMode ?? 'planar';
  const store = viewportStore.getState();
  store.setAnchorsAndDeltas(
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
    roll,
    projectionMode,
  );
  promoteRenderModeForDeepZoom(preset.zoomExp, projectionMode, aspect);
  viewportStore.getState().recordNavigationSnapshot();
}

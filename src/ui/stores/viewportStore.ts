import { createStore } from 'zustand/vanilla';
import type { WebGPUErrorInfo } from '../../engine/webgpuSupport';
import {
  FLOAT_EXP_ZERO,
  type FloatExp,
  floatExpAdd,
  floatExpClamp,
  floatExpCompare,
  floatExpFromNumber,
  floatExpFromPowerOf10,
  floatExpLog10,
  floatExpMulScalar,
  floatExpSub,
  floatExpToNumber,
  normalizeFloatExp,
} from '../../util/floatExp';
import { normalizeRoll } from '../../util/projection';
import { NavigationHistory, type ViewportHistoryEntry } from './navigationHistory';
import { promoteRenderModeForDeepZoom } from './renderModeHelper';

export type ProjectionMode = 'planar' | 'expmap';

export const DEEP_ZOOM_PERTURB_THRESHOLD = floatExpFromNumber(1e-10);
/**
 * Planar F32 -> DS handoff threshold.
 * At |c| <= 2.0 (f32 ULP = 2^-22 ≈ 2.38e-7), pixel spacing (2 * zoom / height_px) drops below
 * 1 f32 ULP on 4K/5K displays with 16x sub-pixel AA around zoom ≈ 5e-4; switching at 1e-3
 * preserves >= 4-8 ULPs per pixel for smooth gradients and jittered AA across 4K/5K resolutions.
 */
export const PLANAR_DS_THRESHOLD = 1e-3;
export const PLANAR_DS_THRESHOLD_EXP = floatExpFromNumber(PLANAR_DS_THRESHOLD);
export const DEEP_ZOOM_LOCK_THRESHOLD = floatExpFromNumber(1e-12);
export const MIN_DEEP_ZOOM_EXP = floatExpFromPowerOf10(-1000);
export const MAX_ZOOM_EXP = floatExpFromNumber(5.0);

/**
 * Computes the effective world scale at the deepest (left) edge of an Exponential Map
 * viewport: `zoom * exp(-π * max(aspect, 1.0))`.
 * Uses `exp2(-π * aspect * LOG2E)` integer/fractional decomposition in `FloatExp` space
 * so it never underflows JS f64 even at arbitrary deep zoom (`1e-1000+`).
 */
export function computeExpmapEffectiveZoom(zoomExp: FloatExp, aspect = 1.0): FloatExp {
  if (zoomExp.mantissa === 0) return FLOAT_EXP_ZERO;
  const effectiveAspect = Number.isFinite(aspect) && aspect > 1.0 ? aspect : 1.0;
  const log2Scale = -Math.PI * effectiveAspect * Math.LOG2E;
  const intPart = Math.floor(log2Scale);
  const fracPart = log2Scale - intPart;
  return normalizeFloatExp(zoomExp.mantissa * Math.pow(2, fracPart), zoomExp.exp + intPart);
}

export function isDeepZoomLocked(zoomExp: FloatExp): boolean {
  return floatExpCompare(zoomExp, DEEP_ZOOM_LOCK_THRESHOLD) < 0;
}

export function isPurePlane(sliceAngle: number): boolean {
  return Math.abs(sliceAngle) < 1e-4 || Math.abs(sliceAngle - Math.PI / 2) < 1e-4;
}

export function isPureMandelbrotPlane(exponent: number, sliceAngle: number): boolean {
  return exponent === 2.0 && Math.abs(sliceAngle) < 1e-4;
}

export function snapSliceAngleToPlane(sliceAngle: number): number {
  return sliceAngle >= Math.PI / 4 ? Math.PI / 2 : 0.0;
}

// Dynamic calculation based on log10 of scale.
// scale = 2.0 -> zoom out. zoom 1e-5 -> highly zoomed in.
export function calculateMaxIter(zoom: FloatExp | number): number {
  const log10Zoom = typeof zoom === 'number' ? Math.log10(zoom) : floatExpLog10(zoom);
  if (!Number.isFinite(log10Zoom) || log10Zoom >= 0.0) return 150;

  // A much steeper ramp for iterations to ensure deep-zoom structures
  // resolve completely into their "hairs" rather than capping out early.
  // zoom = 0.1 (1e-1) -> log10 is -1. 150 + 300 = 450.
  // zoom = 1e-5 -> log10 is -5. 150 + 1500 = 1650.
  const iterations = Math.floor(150 - log10Zoom * 300);

  return Math.min(iterations, 50000);
}

export type InteractionTool = 'pan' | 'box-zoom';

export type LandmarkKind = 'nucleus' | 'misiurewicz';

export interface LandmarkResult {
  kind: LandmarkKind;
  period: number;
  preperiod: number;
  sizeExp: FloatExp | null;
  converged: boolean;
  cr: string | null;
  ci: string | null;
}

/**
 * Computes the framing zoom for diving to a minibrot of estimated `sizeExp`
 * (`~4 * sizeExp` places the minibrot at ~25% viewport width), clamped to
 * `[MIN_DEEP_ZOOM_EXP, MAX_ZOOM_EXP]`. Returns `null` when `sizeExp` is missing,
 * non-positive, or non-finite.
 */
export function computeDiveTargetZoom(sizeExp: FloatExp | null): FloatExp | null {
  if (
    !sizeExp ||
    !Number.isFinite(sizeExp.mantissa) ||
    !Number.isFinite(sizeExp.exp) ||
    sizeExp.mantissa <= 0
  ) {
    return null;
  }
  return floatExpClamp(floatExpMulScalar(sizeExp, 4.0), MIN_DEEP_ZOOM_EXP, MAX_ZOOM_EXP);
}

export interface ViewportState {
  anchorZr: string;
  anchorZi: string;
  anchorCr: string;
  anchorCi: string;

  deltaZr: number;
  deltaZi: number;
  deltaCr: number;
  deltaCi: number;

  /** Residual FloatExp pan offset from the active deep-zoom reference anchor. */
  panOffsetX: FloatExp;
  panOffsetY: FloatExp;
  /** Offset of the smart-selected reference orbit from the viewport anchor (ref - anchor). */
  refOffsetX: FloatExp;
  refOffsetY: FloatExp;
  /** Incremented whenever a new Rust deep-zoom reference orbit + BLA is uploaded. */
  orbitVersion: number;
  /**
   * Monotonic epoch incremented ONLY on discrete anchor/plane/mode resets
   * (bookmarks, URL/file loads, landmark snaps/dives, history back/forward,
   * projection mode toggles, or Mandelbrot<->Julia plane flips — never continuous pan/zoom).
   */
  anchorResetVersion: number;
  /** True once a valid deep-zoom reference orbit has been uploaded to the GPU. */
  hasDeepOrbit: boolean;

  sliceAngle: number;
  /** Authoritative extended-exponent scale (supports arbitrarily deep zooms, 1e-1000+). */
  zoomExp: FloatExp;
  /** Convenience f64 scale derived from zoomExp (underflows to 0 below ~5e-324). */
  zoom: number;
  exponent: number;
  /** 2D viewport roll angle in radians, normalized to `(-Math.PI, Math.PI]`. */
  roll: number;
  /** Screen-to-complex-plane projection mode. */
  projectionMode: ProjectionMode;
  paletteMaxIter: number;

  interactionState: 'STATIC' | 'INTERACT_SAFE' | 'INTERACT_FAST';
  interactionTool: InteractionTool;
  debugViewMode: number;
  isTelemetryOpen: boolean;
  telemetryDock: 'bottom' | 'right' | 'left';
  isHudHidden: boolean;
  isWorkerBusy: boolean;
  lastLandmarkResult: LandmarkResult | null;
  engineError: WebGPUErrorInfo | null;
  canGoBack: boolean;
  canGoForward: boolean;

  setInteractionState: (state: 'STATIC' | 'INTERACT_SAFE' | 'INTERACT_FAST') => void;
  setInteractionTool: (tool: InteractionTool) => void;
  setDebugViewMode: (mode: number) => void;
  setIsTelemetryOpen: (isOpen: boolean) => void;
  setTelemetryDock: (dock: 'bottom' | 'right' | 'left') => void;
  setIsHudHidden: (hidden: boolean) => void;
  setIsWorkerBusy: (busy: boolean) => void;
  setLastLandmarkResult: (result: LandmarkResult | null) => void;
  setEngineError: (error: WebGPUErrorInfo | null) => void;
  recordNavigationSnapshot: () => void;
  resetHistoryToCurrent: () => void;
  navigateBack: () => boolean;
  navigateForward: () => boolean;
  setRoll: (roll: number) => void;
  adjustRoll: (deltaRad: number) => void;
  resetRoll: () => void;
  setProjectionMode: (mode: ProjectionMode) => void;
  snapToLandmark: (
    cr: string,
    ci: string,
    landmark: Omit<LandmarkResult, 'cr' | 'ci' | 'converged'>,
  ) => void;
  diveToMinibrot: (
    cr: string,
    ci: string,
    targetZoomExp: FloatExp,
    period: number,
    sizeExp: FloatExp | null,
  ) => void;
  applyDeepOrbitAnchor: (
    newCr: string,
    newCi: string,
    newZr: string,
    newZi: string,
    appliedPanX: FloatExp,
    appliedPanY: FloatExp,
    refOffsetX?: FloatExp,
    refOffsetY?: FloatExp,
  ) => void;
  setAnchorsAndDeltas: (
    azr: string,
    azi: string,
    acr: string,
    aci: string,
    dzr: number,
    dzi: number,
    dcr: number,
    dci: number,
    zoom: number | FloatExp,
    sliceAngle: number,
    exponent: number,
    roll?: number,
    projectionMode?: ProjectionMode,
    panOffsetX?: FloatExp,
    panOffsetY?: FloatExp,
  ) => void;
  panAndZoom: (ndcDx: number, ndcDy: number, deltaZoom: number, deltaAngle: number) => void;
  updateViewport: (deltaX: number, deltaY: number, deltaZoom: number, deltaAngle: number) => void;
}

const INITIAL_ZOOM_EXP = floatExpFromNumber(1.5);

const INITIAL_HISTORY_ENTRY: ViewportHistoryEntry = {
  anchorZr: '0.0',
  anchorZi: '0.0',
  anchorCr: '-0.8',
  anchorCi: '0.156',
  deltaZr: 0.0,
  deltaZi: 0.0,
  deltaCr: 0.0,
  deltaCi: 0.0,
  panOffsetX: FLOAT_EXP_ZERO,
  panOffsetY: FLOAT_EXP_ZERO,
  zoomExp: INITIAL_ZOOM_EXP,
  sliceAngle: 0.0,
  exponent: 2.0,
  roll: 0,
  projectionMode: 'planar',
};

const navigationHistory = new NavigationHistory(INITIAL_HISTORY_ENTRY);

function extractHistoryEntry(
  state: Pick<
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
    | 'exponent'
    | 'roll'
    | 'projectionMode'
  >,
): ViewportHistoryEntry {
  return {
    anchorZr: state.anchorZr,
    anchorZi: state.anchorZi,
    anchorCr: state.anchorCr,
    anchorCi: state.anchorCi,
    deltaZr: state.deltaZr,
    deltaZi: state.deltaZi,
    deltaCr: state.deltaCr,
    deltaCi: state.deltaCi,
    panOffsetX: state.panOffsetX,
    panOffsetY: state.panOffsetY,
    zoomExp: state.zoomExp,
    sliceAngle: state.sliceAngle,
    exponent: state.exponent,
    roll: state.roll,
    projectionMode: state.projectionMode,
  };
}

function buildRestoredViewportPatch(entry: ViewportHistoryEntry) {
  return {
    anchorZr: entry.anchorZr,
    anchorZi: entry.anchorZi,
    anchorCr: entry.anchorCr,
    anchorCi: entry.anchorCi,
    deltaZr: entry.deltaZr,
    deltaZi: entry.deltaZi,
    deltaCr: entry.deltaCr,
    deltaCi: entry.deltaCi,
    panOffsetX: entry.panOffsetX,
    panOffsetY: entry.panOffsetY,
    refOffsetX: FLOAT_EXP_ZERO,
    refOffsetY: FLOAT_EXP_ZERO,
    hasDeepOrbit: false,
    zoomExp: entry.zoomExp,
    zoom: floatExpToNumber(entry.zoomExp),
    sliceAngle: entry.sliceAngle,
    exponent: entry.exponent,
    roll: entry.roll,
    projectionMode: entry.projectionMode,
    ...(entry.projectionMode === 'expmap' ? { interactionTool: 'pan' as const } : {}),
    paletteMaxIter: calculateMaxIter(entry.zoomExp),
    lastLandmarkResult: null,
    canGoBack: navigationHistory.canGoBack,
    canGoForward: navigationHistory.canGoForward,
  };
}

export const viewportStore = createStore<ViewportState>((set) => ({
  anchorZr: '0.0',
  anchorZi: '0.0',
  anchorCr: '-0.8',
  anchorCi: '0.156',

  deltaZr: 0.0,
  deltaZi: 0.0,
  deltaCr: 0.0,
  deltaCi: 0.0,

  panOffsetX: FLOAT_EXP_ZERO,
  panOffsetY: FLOAT_EXP_ZERO,
  refOffsetX: FLOAT_EXP_ZERO,
  refOffsetY: FLOAT_EXP_ZERO,
  orbitVersion: 0,
  anchorResetVersion: 0,
  hasDeepOrbit: false,

  sliceAngle: 0.0,
  zoomExp: INITIAL_ZOOM_EXP,
  zoom: 1.5,
  exponent: 2.0,
  roll: 0,
  projectionMode: 'planar',
  paletteMaxIter: calculateMaxIter(INITIAL_ZOOM_EXP),

  interactionState: 'STATIC',
  interactionTool: 'pan',
  debugViewMode: 0,
  isTelemetryOpen:
    typeof window !== 'undefined' && localStorage.getItem('apeiron_telemetry_open') === 'true',
  telemetryDock:
    (typeof window !== 'undefined' &&
      (localStorage.getItem('apeiron_telemetry_dock') as 'bottom' | 'right' | 'left')) ||
    'bottom',
  isHudHidden: false,
  isWorkerBusy: false,
  lastLandmarkResult: null,
  engineError: null,
  canGoBack: false,
  canGoForward: false,

  setInteractionState: (interactionState) => set({ interactionState }),
  setInteractionTool: (interactionTool) => set({ interactionTool }),
  setDebugViewMode: (debugViewMode) => set({ debugViewMode }),
  setIsTelemetryOpen: (isTelemetryOpen) => {
    if (typeof window !== 'undefined') {
      localStorage.setItem('apeiron_telemetry_open', String(isTelemetryOpen));
    }
    set({ isTelemetryOpen });
  },
  setTelemetryDock: (telemetryDock) => {
    if (typeof window !== 'undefined') {
      localStorage.setItem('apeiron_telemetry_dock', telemetryDock);
    }
    set({ telemetryDock });
  },
  setIsHudHidden: (isHudHidden) => set({ isHudHidden }),
  setIsWorkerBusy: (isWorkerBusy) => set({ isWorkerBusy }),
  setLastLandmarkResult: (lastLandmarkResult) => set({ lastLandmarkResult }),
  setEngineError: (engineError) => set({ engineError }),
  recordNavigationSnapshot: () =>
    set((state) => {
      navigationHistory.push(extractHistoryEntry(state));
      if (
        state.canGoBack === navigationHistory.canGoBack &&
        state.canGoForward === navigationHistory.canGoForward
      ) {
        return state;
      }
      return {
        canGoBack: navigationHistory.canGoBack,
        canGoForward: navigationHistory.canGoForward,
      };
    }),
  resetHistoryToCurrent: () =>
    set((state) => {
      navigationHistory.reset(extractHistoryEntry(state));
      if (!state.canGoBack && !state.canGoForward) {
        return state;
      }
      return {
        canGoBack: false,
        canGoForward: false,
      };
    }),
  navigateBack: () => {
    const target = navigationHistory.back();
    if (!target) return false;
    promoteRenderModeForDeepZoom(target.zoomExp, target.projectionMode);
    set((state) => ({
      ...buildRestoredViewportPatch(target),
      anchorResetVersion: state.anchorResetVersion + 1,
    }));
    return true;
  },
  navigateForward: () => {
    const target = navigationHistory.forward();
    if (!target) return false;
    promoteRenderModeForDeepZoom(target.zoomExp, target.projectionMode);
    set((state) => ({
      ...buildRestoredViewportPatch(target),
      anchorResetVersion: state.anchorResetVersion + 1,
    }));
    return true;
  },
  setRoll: (roll) => set({ roll: normalizeRoll(roll) }),
  adjustRoll: (deltaRad) => set((state) => ({ roll: normalizeRoll(state.roll + deltaRad) })),
  resetRoll: () => set({ roll: 0 }),
  setProjectionMode: (mode) =>
    set((state) => {
      if (state.projectionMode === mode) {
        return state;
      }
      return {
        projectionMode: mode,
        hasDeepOrbit: false,
        anchorResetVersion: state.anchorResetVersion + 1,
        lastLandmarkResult: null,
        ...(mode === 'expmap' ? { interactionTool: 'pan' as const } : {}),
      };
    }),
  snapToLandmark: (cr, ci, landmark) =>
    set((state) => ({
      anchorCr: cr,
      anchorCi: ci,
      deltaCr: 0.0,
      deltaCi: 0.0,
      panOffsetX: FLOAT_EXP_ZERO,
      panOffsetY: FLOAT_EXP_ZERO,
      refOffsetX: FLOAT_EXP_ZERO,
      refOffsetY: FLOAT_EXP_ZERO,
      hasDeepOrbit: false,
      anchorResetVersion: state.anchorResetVersion + 1,
      lastLandmarkResult: {
        ...landmark,
        converged: true,
        cr,
        ci,
      },
    })),
  diveToMinibrot: (cr, ci, targetZoomExp, period, sizeExp) => {
    const clampedZoomExp = floatExpClamp(targetZoomExp, MIN_DEEP_ZOOM_EXP, MAX_ZOOM_EXP);
    promoteRenderModeForDeepZoom(clampedZoomExp, 'planar');
    set((state) => ({
      anchorCr: cr,
      anchorCi: ci,
      deltaCr: 0.0,
      deltaCi: 0.0,
      panOffsetX: FLOAT_EXP_ZERO,
      panOffsetY: FLOAT_EXP_ZERO,
      refOffsetX: FLOAT_EXP_ZERO,
      refOffsetY: FLOAT_EXP_ZERO,
      hasDeepOrbit: false,
      anchorResetVersion: state.anchorResetVersion + 1,
      zoomExp: clampedZoomExp,
      zoom: floatExpToNumber(clampedZoomExp),
      paletteMaxIter: calculateMaxIter(clampedZoomExp),
      lastLandmarkResult: {
        kind: 'nucleus',
        period,
        preperiod: 0,
        sizeExp,
        converged: true,
        cr,
        ci,
      },
    }));
  },

  applyDeepOrbitAnchor: (
    newCr,
    newCi,
    newZr,
    newZi,
    appliedPanX,
    appliedPanY,
    refOffsetX = FLOAT_EXP_ZERO,
    refOffsetY = FLOAT_EXP_ZERO,
  ) =>
    set((state) => {
      const nextPanOffsetX = floatExpSub(state.panOffsetX, appliedPanX);
      const nextPanOffsetY = floatExpSub(state.panOffsetY, appliedPanY);
      const isJulia = Math.abs(state.sliceAngle - Math.PI / 2) < 1e-4;
      const nextDeltaCr = isJulia ? state.deltaCr : floatExpToNumber(nextPanOffsetX);
      const nextDeltaCi = isJulia ? state.deltaCi : floatExpToNumber(nextPanOffsetY);
      const nextDeltaZr = isJulia ? floatExpToNumber(nextPanOffsetX) : state.deltaZr;
      const nextDeltaZi = isJulia ? floatExpToNumber(nextPanOffsetY) : state.deltaZi;
      const preFoldEntry = extractHistoryEntry(state);
      if (navigationHistory.matchesCurrent(preFoldEntry)) {
        navigationHistory.replaceCurrent({
          ...preFoldEntry,
          anchorCr: newCr,
          anchorCi: newCi,
          anchorZr: newZr,
          anchorZi: newZi,
          deltaCr: nextDeltaCr,
          deltaCi: nextDeltaCi,
          deltaZr: nextDeltaZr,
          deltaZi: nextDeltaZi,
          panOffsetX: nextPanOffsetX,
          panOffsetY: nextPanOffsetY,
        });
      }
      return {
        anchorCr: newCr,
        anchorCi: newCi,
        anchorZr: newZr,
        anchorZi: newZi,
        deltaCr: nextDeltaCr,
        deltaCi: nextDeltaCi,
        deltaZr: nextDeltaZr,
        deltaZi: nextDeltaZi,
        panOffsetX: nextPanOffsetX,
        panOffsetY: nextPanOffsetY,
        refOffsetX,
        refOffsetY,
        hasDeepOrbit: true,
        orbitVersion: state.orbitVersion + 1,
      };
    }),

  setAnchorsAndDeltas: (
    azr,
    azi,
    acr,
    aci,
    dzr,
    dzi,
    dcr,
    dci,
    zoom,
    sliceAngle,
    exponent,
    roll,
    projectionMode,
    panOffsetXOverride,
    panOffsetYOverride,
  ) => {
    const zoomExp = typeof zoom === 'number' ? floatExpFromNumber(zoom) : zoom;
    const zoomNum = typeof zoom === 'number' ? zoom : floatExpToNumber(zoom);
    const isJulia = Math.abs(sliceAngle - Math.PI / 2) < 1e-4;
    const panOffsetX = panOffsetXOverride ?? floatExpFromNumber(isJulia ? dzr : dcr);
    const panOffsetY = panOffsetYOverride ?? floatExpFromNumber(isJulia ? dzi : dci);
    return set((state) => ({
      anchorZr: azr,
      anchorZi: azi,
      anchorCr: acr,
      anchorCi: aci,
      deltaZr: dzr,
      deltaZi: dzi,
      deltaCr: dcr,
      deltaCi: dci,
      panOffsetX,
      panOffsetY,
      refOffsetX: FLOAT_EXP_ZERO,
      refOffsetY: FLOAT_EXP_ZERO,
      hasDeepOrbit: false,
      anchorResetVersion: state.anchorResetVersion + 1,
      zoomExp,
      zoom: zoomNum,
      sliceAngle,
      exponent,
      roll: roll !== undefined ? normalizeRoll(roll) : state.roll,
      projectionMode: projectionMode !== undefined ? projectionMode : state.projectionMode,
      ...(projectionMode === 'expmap' ? { interactionTool: 'pan' as const } : {}),
      paletteMaxIter: calculateMaxIter(zoomExp),
      lastLandmarkResult: null,
    }));
  },

  panAndZoom: (ndcDx, ndcDy, deltaZoom, deltaAngle) =>
    set((state) => {
      const newZoomExp = floatExpClamp(
        floatExpMulScalar(state.zoomExp, deltaZoom),
        MIN_DEEP_ZOOM_EXP,
        MAX_ZOOM_EXP,
      );
      const newZoom = floatExpToNumber(newZoomExp);
      const locked = isDeepZoomLocked(newZoomExp);

      let newAngle = locked
        ? snapSliceAngleToPlane(state.sliceAngle)
        : state.sliceAngle + deltaAngle;
      if (newAngle < 0.0) newAngle = 0.0;
      if (newAngle > Math.PI / 2) newAngle = Math.PI / 2;

      const newExponent = locked ? 2.0 : state.exponent;

      const prevIsJulia = Math.abs(state.sliceAngle - Math.PI / 2) < 1e-4;
      const nextIsJulia = Math.abs(newAngle - Math.PI / 2) < 1e-4;
      const isJuliaFlipped = prevIsJulia !== nextIsJulia;
      const angleChanged = newAngle !== state.sliceAngle;

      // Extended-exponent pan delta works seamlessly down to 1e-1000+.
      const stepX = floatExpMulScalar(state.zoomExp, ndcDx);
      const stepY = floatExpMulScalar(state.zoomExp, ndcDy);

      const mathDx = floatExpToNumber(stepX);
      const mathDy = floatExpToNumber(stepY);
      const cosTheta = Math.cos(newAngle);
      const sinTheta = Math.sin(newAngle);

      const nextDeltaZr = state.deltaZr + mathDx * sinTheta;
      const nextDeltaZi = state.deltaZi + mathDy * sinTheta;
      const nextDeltaCr = state.deltaCr + mathDx * cosTheta;
      const nextDeltaCi = state.deltaCi + mathDy * cosTheta;

      // Keep exact FloatExp pan accumulation on pure Mandelbrot/Julia planes;
      // re-derive from the target plane's delta* when sliceAngle rotates or snaps across planes.
      const keepExactFloatExpPan = !angleChanged && !isJuliaFlipped && isPurePlane(newAngle);
      const panOffsetX = keepExactFloatExpPan
        ? floatExpAdd(state.panOffsetX, stepX)
        : floatExpFromNumber(nextIsJulia ? nextDeltaZr : nextDeltaCr);
      const panOffsetY = keepExactFloatExpPan
        ? floatExpAdd(state.panOffsetY, stepY)
        : floatExpFromNumber(nextIsJulia ? nextDeltaZi : nextDeltaCi);

      return {
        deltaZr: nextDeltaZr,
        deltaZi: nextDeltaZi,
        deltaCr: nextDeltaCr,
        deltaCi: nextDeltaCi,
        panOffsetX,
        panOffsetY,
        ...(isJuliaFlipped
          ? {
              hasDeepOrbit: false,
              refOffsetX: FLOAT_EXP_ZERO,
              refOffsetY: FLOAT_EXP_ZERO,
              anchorResetVersion: state.anchorResetVersion + 1,
            }
          : {}),
        sliceAngle: newAngle,
        exponent: newExponent,
        zoomExp: newZoomExp,
        zoom: newZoom,
        paletteMaxIter: calculateMaxIter(newZoomExp),
        lastLandmarkResult: null,
      };
    }),

  updateViewport: (deltaX, deltaY, deltaZoom, deltaAngle) =>
    set((state) => {
      const newZoomExp = floatExpClamp(
        floatExpMulScalar(state.zoomExp, deltaZoom),
        MIN_DEEP_ZOOM_EXP,
        MAX_ZOOM_EXP,
      );
      const newZoom = floatExpToNumber(newZoomExp);
      const locked = isDeepZoomLocked(newZoomExp);

      let newAngle = locked
        ? snapSliceAngleToPlane(state.sliceAngle)
        : state.sliceAngle + deltaAngle;
      if (newAngle < 0.0) newAngle = 0.0;
      if (newAngle > Math.PI / 2) newAngle = Math.PI / 2;

      const newExponent = locked ? 2.0 : state.exponent;

      const prevIsJulia = Math.abs(state.sliceAngle - Math.PI / 2) < 1e-4;
      const nextIsJulia = Math.abs(newAngle - Math.PI / 2) < 1e-4;
      const isJuliaFlipped = prevIsJulia !== nextIsJulia;
      const angleChanged = newAngle !== state.sliceAngle;

      const cosTheta = Math.cos(newAngle);
      const sinTheta = Math.sin(newAngle);

      const nextDeltaZr = state.deltaZr + deltaX * sinTheta;
      const nextDeltaZi = state.deltaZi + deltaY * sinTheta;
      const nextDeltaCr = state.deltaCr + deltaX * cosTheta;
      const nextDeltaCi = state.deltaCi + deltaY * cosTheta;

      const keepExactFloatExpPan = !angleChanged && !isJuliaFlipped && isPurePlane(newAngle);
      const panOffsetX = keepExactFloatExpPan
        ? floatExpAdd(state.panOffsetX, floatExpFromNumber(deltaX))
        : floatExpFromNumber(nextIsJulia ? nextDeltaZr : nextDeltaCr);
      const panOffsetY = keepExactFloatExpPan
        ? floatExpAdd(state.panOffsetY, floatExpFromNumber(deltaY))
        : floatExpFromNumber(nextIsJulia ? nextDeltaZi : nextDeltaCi);

      return {
        deltaZr: nextDeltaZr,
        deltaZi: nextDeltaZi,
        deltaCr: nextDeltaCr,
        deltaCi: nextDeltaCi,
        panOffsetX,
        panOffsetY,
        ...(isJuliaFlipped
          ? {
              hasDeepOrbit: false,
              refOffsetX: FLOAT_EXP_ZERO,
              refOffsetY: FLOAT_EXP_ZERO,
              anchorResetVersion: state.anchorResetVersion + 1,
            }
          : {}),
        sliceAngle: newAngle,
        exponent: newExponent,
        zoomExp: newZoomExp,
        zoom: newZoom,
        paletteMaxIter: calculateMaxIter(newZoomExp),
        lastLandmarkResult: null,
      };
    }),
}));

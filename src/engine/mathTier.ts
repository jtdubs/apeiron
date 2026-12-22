import {
  DEEP_ZOOM_PERTURB_THRESHOLD,
  PLANAR_DS_THRESHOLD_EXP,
  computeExpmapEffectiveZoom,
  isPurePlane,
  type ViewportState,
} from '../ui/stores/viewportStore';
import { floatExpCompare, floatExpFromNumber } from '../util/floatExp';
import type { RenderState } from '../ui/stores/renderStore';

export type EffectiveMathMode = 0 | 1 | 2 | 3;

export type MathTierViewportInput = Pick<
  ViewportState,
  'exponent' | 'sliceAngle' | 'hasDeepOrbit' | 'zoom'
> & {
  zoomExp?: ViewportState['zoomExp'];
  projectionMode?: ViewportState['projectionMode'];
};

export type MathTierRenderInput = Pick<RenderState, 'renderMode'>;

/**
 * Single source of truth for selecting the active WebGPU compute math tier:
 * - 0: F32 (native single precision)
 * - 1: DS (double-single emulated ~48-bit precision)
 * - 2: Perturb Exp (ComplexExp arbitrary-depth perturbation + BLA, 1e-28 .. 1e-1000+)
 * - 3: Perturb F32 (native f32 perturbation + BLA, 1e-10 .. 1e-28)
 */
export function resolveEffectiveMathMode(
  viewport: MathTierViewportInput,
  render: MathTierRenderInput,
  aspect = 1.0,
): EffectiveMathMode {
  const canPerturb =
    viewport.exponent === 2.0 && isPurePlane(viewport.sliceAngle) && viewport.hasDeepOrbit;
  const isExpmap = viewport.projectionMode === 'expmap';
  const isJulia = Math.abs(viewport.sliceAngle - Math.PI / 2) < 1e-4;
  const zoomExp = viewport.zoomExp ?? floatExpFromNumber(viewport.zoom);
  const effectiveZoomExp = isExpmap ? computeExpmapEffectiveZoom(zoomExp, aspect) : zoomExp;
  const wantsDeepPerturb = floatExpCompare(effectiveZoomExp, DEEP_ZOOM_PERTURB_THRESHOLD) < 0;
  const wantsDs = floatExpCompare(effectiveZoomExp, PLANAR_DS_THRESHOLD_EXP) < 0;
  // Tier 2 native hardware f32 perturbation covers 1e-10 .. 1e-28 (exp >= -93) in planar Mandelbrot,
  // and 1e-10 .. ~1e-17 (exp >= -55) in planar Julia (so Julia never hits f32 squaring FTZ collapse
  // below ~1e-19 when |z_ref| or |dz| is tiny). Exponential Map routes perturbation directly to
  // Tier 3 (Perturb Exp) so the deep end of the log-polar strip never underflows f32.
  const canUseF32Perturb = !isExpmap && zoomExp.exp >= (isJulia ? -55 : -93);

  if (render.renderMode === 'auto') {
    if (wantsDeepPerturb && canPerturb) {
      return canUseF32Perturb ? 3 : 2;
    }
    if (wantsDs && viewport.exponent === 2.0) {
      return 1; // DS
    }
    return 0; // f32
  }

  if (render.renderMode === 'perturbation') {
    return canPerturb ? (canUseF32Perturb ? 3 : 2) : viewport.exponent === 2.0 ? 1 : 0;
  }

  return render.renderMode === 'ds' && viewport.exponent === 2.0 ? 1 : 0;
}

export function isPerturbationMathMode(mode: EffectiveMathMode): boolean {
  return mode === 2 || mode === 3;
}

/**
 * Returns true when the viewport requires perturbation and the Rust worker is actively
 * computing the initial reference orbit (`hasDeepOrbit === false && isWorkerBusy === true`).
 * Used as the single source of truth for both `REBASING_WAIT` gating in `RenderOrchestrator`
 * and the non-blocking loading scrim in `ApeironHUD`.
 */
export function isWaitingForInitialOrbit(
  viewport: MathTierViewportInput & { isWorkerBusy?: boolean },
  render: MathTierRenderInput,
  aspect = 1.0,
): boolean {
  if (viewport.hasDeepOrbit || !viewport.isWorkerBusy) {
    return false;
  }
  if (viewport.exponent !== 2.0 || !isPurePlane(viewport.sliceAngle)) {
    return false;
  }
  const isExpmap = viewport.projectionMode === 'expmap';
  const zoomExp = viewport.zoomExp ?? floatExpFromNumber(viewport.zoom);
  const effectiveZoomExp = isExpmap ? computeExpmapEffectiveZoom(zoomExp, aspect) : zoomExp;
  return (
    render.renderMode === 'perturbation' ||
    (render.renderMode === 'auto' &&
      floatExpCompare(effectiveZoomExp, DEEP_ZOOM_PERTURB_THRESHOLD) < 0)
  );
}

export function formatMathTierLabel(mode: EffectiveMathMode): string {
  switch (mode) {
    case 0:
      return 'F32';
    case 1:
      return 'DS';
    case 2:
      return 'Perturb Exp';
    case 3:
      return 'Perturb F32';
  }
}

const MIN_BUDGET = 5;
export const DEFAULT_MAX_BUDGET = 5000;
export const HARD_MAX_BUDGET = 100_000;
const INITIAL_BUDGET = 1000;
const MAX_UPWARD_RATIO = 2.5;

export class IterationBudgetController {
  private targetMs: number;
  private currentBudget: number;
  private fullFrameBudget: number | null = null;

  constructor(targetMs: number = 14) {
    this.targetMs = targetMs;
    this.currentBudget = INITIAL_BUDGET;
  }

  private clampMaxBudget(maxBudget: number): number {
    if (!Number.isFinite(maxBudget)) {
      return DEFAULT_MAX_BUDGET;
    }
    return Math.min(HARD_MAX_BUDGET, Math.max(MIN_BUDGET, maxBudget));
  }

  /**
   * Updates the budget smoothly based on a fresh GPU timestamp measurement.
   *
   * - Ignores invalid/missing measurements (`gpuMs <= 0` or non-finite).
   * - Extrapolates from `measuredStepLimit` (the budget actually dispatched on the measured pass)
   *   so async timestamp lag never double-counts or drifts.
   * - Caps single-step upward growth (`MAX_UPWARD_RATIO`) while allowing fast downward cuts on spikes.
   * - Tracks a calibrated `fullFrameBudget` from slice-0 (100% active pixel) passes so tail-slice
   *   inflation (when 99% of pixels have already early-exited) never slams the next accumulation sample.
   * - Clamps `calibrated` to `HARD_MAX_BUDGET` (not the per-call `maxBudget`) before EMA averaging
   *   into `fullFrameBudget` so fast views converge cleanly to `maxBudget` without asymptotically
   *   stalling 1 iteration short (EMA Zeno's paradox).
   */
  update(
    gpuMs: number,
    measuredStepLimit?: number,
    isFirstSlice?: boolean,
    maxBudget: number = DEFAULT_MAX_BUDGET,
  ): number {
    const effectiveMax = this.clampMaxBudget(maxBudget);
    if (!Number.isFinite(gpuMs) || gpuMs <= 0) {
      return Math.min(effectiveMax, this.getBudget());
    }

    const safeTargetMs = this.targetMs * 0.95;
    const refBudget =
      measuredStepLimit !== undefined && measuredStepLimit > 0
        ? measuredStepLimit
        : this.currentBudget;

    const rawRatio = safeTargetMs / Math.max(0.5, gpuMs);
    const clampedRatio = Math.min(rawRatio, MAX_UPWARD_RATIO);
    const idealBudget = refBudget * clampedRatio;

    // React aggressively to heavy spikes (> 1.5x target) and fast tail slices (< 0.5x target);
    // smooth gently near the target band. onNewSample() restores fullFrameBudget on clearCheckpoint
    // so tail-slice ramp-up never overshoots the next accumulation sample.
    const smoothing =
      gpuMs > this.targetMs * 1.5 ? 0.35 : gpuMs < this.targetMs * 0.5 ? 0.55 : 0.75;

    this.currentBudget = this.currentBudget * smoothing + idealBudget * (1.0 - smoothing);
    this.currentBudget = Math.max(MIN_BUDGET, Math.min(effectiveMax, this.currentBudget));

    if (isFirstSlice) {
      const calibrated = Math.max(MIN_BUDGET, Math.min(HARD_MAX_BUDGET, refBudget * rawRatio));
      this.fullFrameBudget =
        this.fullFrameBudget === null ? calibrated : this.fullFrameBudget * 0.5 + calibrated * 0.5;
    }

    return Math.floor(this.currentBudget);
  }

  /**
   * Restores the calibrated full-frame budget at the start of a new jittered accumulation sample
   * (`clearCheckpoint === true`), preventing tail-slice budget inflation from causing a 64ms spike
   * when 100% of pixels become active again.
   */
  onNewSample(maxBudget: number = DEFAULT_MAX_BUDGET): number {
    const effectiveMax = this.clampMaxBudget(maxBudget);
    if (this.fullFrameBudget !== null) {
      this.currentBudget = Math.max(
        MIN_BUDGET,
        Math.min(effectiveMax, Math.min(this.currentBudget, this.fullFrameBudget)),
      );
    } else {
      this.currentBudget = Math.min(effectiveMax, Math.min(this.currentBudget, INITIAL_BUDGET));
    }
    return this.getBudget();
  }

  /**
   * Resets the budget and clears full-frame calibration for a new viewport / math context.
   */
  reset(): void {
    this.currentBudget = INITIAL_BUDGET;
    this.fullFrameBudget = null;
  }

  getBudget(): number {
    return Math.floor(this.currentBudget);
  }
}

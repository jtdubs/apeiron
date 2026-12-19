const MIN_BUDGET = 5;
const MAX_BUDGET = 5000;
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

  /**
   * Updates the budget smoothly based on a fresh GPU timestamp measurement.
   *
   * - Ignores invalid/missing measurements (`gpuMs <= 0` or non-finite).
   * - Extrapolates from `measuredStepLimit` (the budget actually dispatched on the measured pass)
   *   so async timestamp lag never double-counts or drifts.
   * - Caps single-step upward growth (`MAX_UPWARD_RATIO`) while allowing fast downward cuts on spikes.
   * - Tracks a calibrated `fullFrameBudget` from slice-0 (100% active pixel) passes so tail-slice
   *   inflation (when 99% of pixels have already early-exited) never slams the next accumulation sample.
   */
  update(gpuMs: number, measuredStepLimit?: number, isFirstSlice?: boolean): number {
    if (!Number.isFinite(gpuMs) || gpuMs <= 0) {
      return this.getBudget();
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
    this.currentBudget = Math.max(MIN_BUDGET, Math.min(MAX_BUDGET, this.currentBudget));

    if (isFirstSlice) {
      const calibrated = Math.max(MIN_BUDGET, Math.min(MAX_BUDGET, refBudget * rawRatio));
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
  onNewSample(): number {
    if (this.fullFrameBudget !== null) {
      this.currentBudget = Math.max(
        MIN_BUDGET,
        Math.min(MAX_BUDGET, Math.min(this.currentBudget, this.fullFrameBudget)),
      );
    } else if (this.currentBudget > INITIAL_BUDGET) {
      this.currentBudget = INITIAL_BUDGET;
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

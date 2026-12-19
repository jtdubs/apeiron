import { describe, it, expect, beforeEach } from 'vitest';
import { IterationBudgetController } from '../IterationBudgetController';

describe('IterationBudgetController', () => {
  let controller: IterationBudgetController;

  beforeEach(() => {
    controller = new IterationBudgetController(14); // Target 14ms
  });

  it('starts at baseline budget of 1000', () => {
    expect(controller.getBudget()).toBe(1000);
  });

  it('smoothly scales budget down when frame times exceed target', () => {
    const newBudget = controller.update(20);
    // 14 * 0.95 = 13.3 target, ratio = 13.3 / 20 = 0.665
    // ideal = 665, smoothed = 1000 * 0.8 + 665 * 0.2 = 800 + 133 = 933
    expect(newBudget).toBeLessThan(1000);
  });

  it('smoothly scales budget up when frame times are safely below target', () => {
    const newBudget = controller.update(5);
    expect(newBudget).toBeGreaterThan(1000);
  });

  it('reacts more aggressively to extreme performance spikes', () => {
    const heavilySpiked = controller.update(30); // smooth 0.5

    controller.reset();
    const slightlySpiked = controller.update(16); // smooth 0.8

    expect(heavilySpiked).toBeLessThan(slightlySpiked);
  });

  it('clamps max budget to 5000', () => {
    for (let i = 0; i < 50; i++) {
      controller.update(1); // Extremely fast
    }
    expect(controller.getBudget()).toBe(5000);
  });

  it('clamps min budget to 5', () => {
    for (let i = 0; i < 50; i++) {
      controller.update(100); // Extremely slow
    }
    expect(controller.getBudget()).toBe(5);
  });

  it('reset floors the budget back to 1000', () => {
    controller.update(5);
    expect(controller.getBudget()).toBeGreaterThan(1000);

    controller.reset();
    expect(controller.getBudget()).toBe(1000);
  });

  it('ignores invalid or missing gpuMs readings (<= 0 or NaN)', () => {
    expect(controller.update(-1)).toBe(1000);
    expect(controller.update(0)).toBe(1000);
    expect(controller.update(Number.NaN)).toBe(1000);
    expect(controller.getBudget()).toBe(1000);
  });

  it('extrapolates from measuredStepLimit and caps single-step upward growth', () => {
    // Even if gpuMs = 1ms (13.3x below target), single-step ratio is capped at 2.5x
    const afterFast = controller.update(1, 500, false);
    // refBudget = 500, ideal = 500 * 2.5 = 1250, smoothed = 1000 * 0.55 + 1250 * 0.45 = 1112.5
    expect(afterFast).toBeGreaterThan(1050);
    expect(afterFast).toBeLessThan(1200);
  });

  it('restores calibrated full-frame budget on onNewSample() after tail-slice inflation', () => {
    // Slice 0 (100% pixels active): stepLimit=1000 took 26.6ms -> calibrated fullFrameBudget ≈ 500
    controller.update(26.6, 1000, true);
    const afterSlice0 = controller.getBudget();
    expect(afterSlice0).toBeLessThan(850);

    // Tail slices (1% pixels active) finish in 2ms, inflating currentBudget well above 500
    for (let i = 0; i < 10; i++) {
      controller.update(2.0, controller.getBudget(), false);
    }
    expect(controller.getBudget()).toBeGreaterThan(1500);

    // Starting the next accumulation sample restores the calibrated ~500 full-frame budget
    const nextSampleBudget = controller.onNewSample();
    expect(nextSampleBudget).toBeLessThanOrEqual(520);
    expect(nextSampleBudget).toBeGreaterThanOrEqual(480);
  });

  it('scales dynamically to 30,150 on fast views without EMA Zeno stalling', () => {
    const maxIter = 30_150;

    // Sample 0, slice 0: 1000 steps in 0.5ms -> calibrated fullFrameBudget = 26,600
    controller.update(0.5, 1000, true, maxIter);
    for (let i = 0; i < 6; i++) {
      controller.update(0.5, controller.getBudget(), false, maxIter);
    }
    expect(controller.getBudget()).toBe(maxIter);

    // Sample 1 starts: restores calibrated ~26,600 (1000 * (14 * 0.95 / 0.5))
    const sample1Start = controller.onNewSample(maxIter);
    expect(sample1Start).toBeGreaterThanOrEqual(26_500);
    expect(sample1Start).toBeLessThan(maxIter);

    // Sample 1, slice 0 finishes 26,600 steps in 0.5ms -> calibrated hits HARD_MAX_BUDGET (100,000),
    // so fullFrameBudget EMA = 0.5 * 26,600 + 0.5 * 100,000 = 63,300 (> 30,150)
    controller.update(0.5, sample1Start, true, maxIter);
    expect(controller.getBudget()).toBe(maxIter);

    // Sample 2 starts: clamps fullFrameBudget (63,300) cleanly to exact maxIter (30,150), NOT 30,149
    const sample2Start = controller.onNewSample(maxIter);
    expect(sample2Start).toBe(maxIter);
  });

  it('enforces HARD_MAX_BUDGET (100,000) and cuts aggressively on frame-time spikes at high budgets', () => {
    // Drive budget to the hard ceiling even if caller requests > 100,000
    for (let i = 0; i < 20; i++) {
      controller.update(0.5, controller.getBudget(), i === 0, 250_000);
    }
    expect(controller.getBudget()).toBe(100_000);

    // Frame-time spike (> 1.5x 14ms target = 42ms) triggers aggressive downward cut
    const afterSpike = controller.update(42, 100_000, true, 100_000);
    expect(afterSpike).toBeLessThan(60_000);
  });

  it('clamps onNewSample(maxBudget) to the provided per-call ceiling', () => {
    // Calibrate fullFrameBudget high (e.g. 26,600) and currentBudget to 30,000
    controller.update(0.5, 1000, true, 30_000);
    for (let i = 0; i < 8; i++) {
      controller.update(0.5, controller.getBudget(), false, 30_000);
    }
    expect(controller.getBudget()).toBe(30_000);

    // Lower per-call ceiling on new sample clamps returned budget immediately
    expect(controller.onNewSample(8000)).toBe(8000);
    // Default ceiling (5000) clamps down to 5000
    expect(controller.onNewSample()).toBe(5000);
  });
});

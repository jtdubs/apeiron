import { describe, it, expect, beforeEach } from 'vitest';
import { ProgressiveRenderScheduler, contextsEqual } from '../ProgressiveRenderScheduler';
import type { MathContext } from '../RenderFrameDescriptor';

function createMockContext(overrides?: Partial<MathContext>): MathContext {
  return {
    zr: 0.0,
    zi: 0.0,
    cr: -0.8,
    ci: 0.156,
    zoom: 1.5,
    computeMaxIter: 200,
    paletteMaxIter: 200,
    sliceAngle: 0,
    exponent: 2,

    effectiveMathMode: overrides?.effectiveMathMode ?? 0,
    skipIter: 0,
    debugViewMode: 0,
    ...overrides,
  };
}

describe('ProgressiveRenderScheduler', () => {
  let scheduler: ProgressiveRenderScheduler;

  beforeEach(() => {
    scheduler = new ProgressiveRenderScheduler();
  });

  it('determines contexts correctly', () => {
    const ctxA = createMockContext({ zr: 1.0, sliceAngle: 0.0 });
    const ctxB = createMockContext({ zr: 1.0, sliceAngle: 0.0 });
    const ctxC = createMockContext({ zr: 2.0, sliceAngle: 0.0 });
    const ctxAngle = createMockContext({ zr: 1.0, sliceAngle: Math.PI / 2 });

    expect(contextsEqual(ctxA, ctxB)).toBe(true);
    expect(contextsEqual(ctxA, ctxC)).toBe(false);
    expect(contextsEqual(ctxA, ctxAngle)).toBe(false);
  });

  it('handles INVALIDATED state gracefully (geometry changed)', () => {
    const initialContext = createMockContext();
    const command1 = scheduler.update(
      initialContext,
      false,
      false,
      0,
      0,
      1.0,
      1920,
      1080,
      10,
      false,
    );
    // Should be a fresh start
    expect(command1?.loadCheckpoint).toBe(false);
    expect(command1?.clearCheckpoint).toBe(false);

    // Now invalidate it by changing the context
    const mutatedContext = createMockContext({ zoom: 1.0 });
    const command2 = scheduler.update(
      mutatedContext,
      false,
      false,
      0,
      0,
      1.0,
      1920,
      1080,
      10,
      false,
    );

    // It should reset the counters
    expect(scheduler.getAccumulationCount()).toBe(0);
    expect(scheduler.getIsDeepening()).toBe(true);
    expect(command2?.loadCheckpoint).toBe(false);
  });

  it('handles INTERACT safe frame locking', () => {
    const ctx = createMockContext();
    const commandInteract = scheduler.update(ctx, true, false, 0, 0, 0.5, 1920, 1080, 10, false);
    expect(commandInteract?.blendWeight).toBe(0.0);
    expect(commandInteract?.renderScale).toBe(0.5);

    // Even if it completes a slice, if it's still interacting next frame, it resets!
    scheduler.update(ctx, true, false, 0, 0, 0.5, 1920, 1080, 10, false);
    expect(scheduler.getAccumulationCount()).toBe(0);
  });

  it('progresses correctly through DEEPENING and ACCUMULATING', () => {
    // Fake a high maxIter to force deepening
    const ctx = createMockContext({ computeMaxIter: 500, paletteMaxIter: 500 });

    // Pass 1: DEEPENING (starts fresh)
    const cmd1 = scheduler.update(ctx, false, false, 0, 0, 1.0, 1920, 1080, 50, false); // fast ms to give high budget but not 500
    expect(cmd1?.loadCheckpoint).toBe(false);

    expect(scheduler.getIsDeepening()).toBe(true);
    expect(scheduler.getAccumulationCount()).toBe(0);

    // Pass 2: DEEPENING resumes
    const cmd2 = scheduler.update(ctx, false, false, 0, 0, 1.0, 1920, 1080, 50, false);
    expect(cmd2?.loadCheckpoint).toBe(true);

    // We manually advance deepening so it reaches final
    // We manually advance deepening so it reaches final
    // modify scheduler internals if we could, but let's just loop until final slice
    while (scheduler.getPipelineMode(false, false) === 'DEEPENING') {
      if (scheduler.getPipelineMode(false, false) === 'ACCUMULATING') break;
      scheduler.update(ctx, false, false, 0, 0, 1.0, 1920, 1080, -1, true); // send isTargetMet=true
    }

    expect(scheduler.getPipelineMode(false, false)).toBe('ACCUMULATING');

    // Now it should hit ACCUMULATING cycle 1
    expect(scheduler.getAccumulationCount()).toBe(1);

    // Pass: ACCUMULATING cycle 1, slice 1
    const cmdAccum = scheduler.update(ctx, false, false, 0, 0, 1.0, 1920, 1080, 10, true);
    expect(cmdAccum?.clearCheckpoint).toBe(true);
    expect(cmdAccum?.blendWeight).toBeCloseTo(0.3333333333333333); // 1 / (2 + 1)

    // Pass: ACCUMULATING cycle 1, slice 2 (Target Not Met)
    const cmdAccumSubslice = scheduler.update(ctx, false, false, 0, 0, 1.0, 1920, 1080, 10, false);
    // The scheduler must cleanly chunk the geometry and neither advance the ping-pong nor clear the checkpoint!
    expect(scheduler.getAccumulationCount()).toBe(2); // Should not advance cycle!
    expect(cmdAccumSubslice?.clearCheckpoint).toBe(false);
    expect(cmdAccumSubslice?.advancePingPong).toBe(false);
  });

  it('does not reset deepening or accumulation on post-process themeVersion changes', () => {
    const ctx = createMockContext({ computeMaxIter: 500, paletteMaxIter: 500 });

    // Start deepening
    const cmd1 = scheduler.update(ctx, false, false, 0, 1, 1.0, 1920, 1080, 50, false);
    expect(cmd1?.loadCheckpoint).toBe(false);
    expect(scheduler.getIsDeepening()).toBe(true);

    // Mid-deepening themeVersion change (e.g. dragging light azimuth) must not reset checkpoint
    const cmd2 = scheduler.update(ctx, false, false, 0, 2, 1.0, 1920, 1080, 50, false);
    expect(cmd2?.loadCheckpoint).toBe(true);
    expect(cmd2?.resolveOnly).toBeFalsy();
    expect(scheduler.getIsDeepening()).toBe(true);

    // Advance into ACCUMULATING
    scheduler.update(ctx, false, false, 0, 2, 1.0, 1920, 1080, 50, true);
    expect(scheduler.getAccumulationCount()).toBe(1);
    expect(scheduler.getIsDeepening()).toBe(false);

    // Mid-accumulation themeVersion change must preserve accumulation progress
    const cmd3 = scheduler.update(ctx, false, false, 0, 3, 1.0, 1920, 1080, 50, true);
    expect(scheduler.getAccumulationCount()).toBe(2);
    expect(cmd3?.resolveOnly).toBeFalsy();
  });

  it('emits a single resolveOnly command when themeVersion changes in RESOLVED state', () => {
    const ctx = createMockContext();

    // Drive scheduler to RESOLVED (1 deepening frame + 16 accumulation frames)
    let cmd = scheduler.update(ctx, false, false, 0, 1, 1.0, 1920, 1080, 200, true);
    while (cmd !== null) {
      cmd = scheduler.update(ctx, false, false, 0, 1, 1.0, 1920, 1080, 200, true);
    }
    expect(scheduler.getAccumulationCount()).toBe(16);

    // Dragging lighting/palette while RESOLVED emits a resolveOnly frame without resetting accumulation
    const resolveCmd = scheduler.update(ctx, false, false, 0, 2, 1.0, 1920, 1080, 200, true);
    expect(resolveCmd).not.toBeNull();
    expect(resolveCmd?.resolveOnly).toBe(true);
    expect(resolveCmd?.stepLimit).toBe(0);
    expect(resolveCmd?.advancePingPong).toBe(false);
    expect(resolveCmd?.clearCheckpoint).toBe(false);
    expect(resolveCmd?.loadCheckpoint).toBe(true);
    expect(resolveCmd?.renderScale).toBe(1.0);
    expect(scheduler.getAccumulationCount()).toBe(16);

    // Next frame with the same themeVersion returns back to RESOLVED (null)
    const idleCmd = scheduler.update(ctx, false, false, 0, 2, 1.0, 1920, 1080, 200, true);
    expect(idleCmd).toBeNull();
  });

  it('invalidates fully when computeColoringMode changes (e.g. toggling stripe coloring)', () => {
    const ctxIter = createMockContext({ computeColoringMode: 0 });
    const ctxStripe = createMockContext({ computeColoringMode: 1 });

    expect(contextsEqual(ctxIter, ctxStripe)).toBe(false);

    // Reach RESOLVED
    let cmd = scheduler.update(ctxIter, false, false, 0, 1, 1.0, 1920, 1080, 200, true);
    while (cmd !== null) {
      cmd = scheduler.update(ctxIter, false, false, 0, 1, 1.0, 1920, 1080, 200, true);
    }
    expect(scheduler.getAccumulationCount()).toBe(16);

    // Switching to stripe must trigger a full compute reset, not resolveOnly
    const stripeCmd = scheduler.update(ctxStripe, false, false, 0, 2, 1.0, 1920, 1080, 200, true);
    expect(stripeCmd).not.toBeNull();
    expect(stripeCmd?.resolveOnly).toBeFalsy();
    expect(stripeCmd?.loadCheckpoint).toBe(false);
    expect(scheduler.getAccumulationCount()).toBe(0);
    expect(scheduler.getIsDeepening()).toBe(true);
  });

  it('replays a fresh non-checkpointed slice if the previous compute dispatch was skipped (cold pipeline)', () => {
    const ctxDs = createMockContext({ effectiveMathMode: 1, computeMaxIter: 4140 });
    const ctxPerturbF32 = createMockContext({
      effectiveMathMode: 3,
      computeMaxIter: 4140,
      orbitVersion: 1,
    });

    // Frame 1: DS renders and dispatches cleanly
    const dsCmd = scheduler.update(ctxDs, false, false, 0, 1, 1.0, 1920, 1080, 1000, false, true);
    expect(dsCmd?.loadCheckpoint).toBe(false);

    // Frame 2: Orbit arrives -> switches to Perturb F32 (cold pipeline).
    // Scheduler emits a fresh slice (loadCheckpoint = false), but PassManager skips dispatch!
    const coldCmd1 = scheduler.update(
      ctxPerturbF32,
      false,
      false,
      0,
      1,
      1.0,
      1920,
      1080,
      1000,
      false,
      true,
    );
    expect(coldCmd1?.loadCheckpoint).toBe(false);
    expect(coldCmd1?.advancePingPong).toBe(true);
    expect(coldCmd1?.blendWeight).toBe(0.0);

    // Frame 3: PassManager reports didLastFrameDispatch = false because pipeline was still compiling.
    // Scheduler MUST replay loadCheckpoint = false so Perturb F32 never loads DS's stale checkpointBuffer!
    const retryCmd = scheduler.update(
      ctxPerturbF32,
      false,
      false,
      0,
      1,
      1.0,
      1920,
      1080,
      1000,
      false,
      false,
    );
    expect(retryCmd?.loadCheckpoint).toBe(false);
    expect(retryCmd?.advancePingPong).toBe(true);
    expect(retryCmd?.blendWeight).toBe(0.0);

    // Frame 4: Pipeline finished compiling and Frame 3 dispatched (didLastFrameDispatch = true).
    // Now slice 1 legitimately resumes from Perturb F32's own checkpoint.
    const resumeCmd = scheduler.update(
      ctxPerturbF32,
      false,
      false,
      0,
      1,
      1.0,
      1920,
      1080,
      1000,
      false,
      true,
    );
    expect(resumeCmd?.loadCheckpoint).toBe(true);
    expect(resumeCmd?.advancePingPong).toBe(false);
  });

  it('emits resolveOnly every tick in IDLE when isColorCycling is true without resetting accumulation, and returns to null when disabled', () => {
    const ctx = createMockContext();

    // Drive scheduler to IDLE / RESOLVED
    let cmd = scheduler.update(ctx, false, false, 0, 1, 1.0, 1920, 1080, 200, true);
    while (cmd !== null) {
      cmd = scheduler.update(ctx, false, false, 0, 1, 1.0, 1920, 1080, 200, true);
    }
    expect(scheduler.getAccumulationCount()).toBe(16);

    // Consecutive ticks with isColorCycling = true emit resolveOnly without resetting accumulation
    for (let i = 0; i < 3; i++) {
      const cycleCmd = scheduler.update(
        ctx,
        false,
        false,
        0,
        1,
        1.0,
        1920,
        1080,
        200,
        true,
        true,
        true,
      );
      expect(cycleCmd).not.toBeNull();
      expect(cycleCmd?.resolveOnly).toBe(true);
      expect(cycleCmd?.stepLimit).toBe(0);
      expect(cycleCmd?.advancePingPong).toBe(false);
      expect(cycleCmd?.clearCheckpoint).toBe(false);
      expect(cycleCmd?.loadCheckpoint).toBe(true);
      expect(scheduler.getAccumulationCount()).toBe(16);
    }

    // Turning isColorCycling back to false immediately returns to null (zero idle GPU work)
    const idleCmd = scheduler.update(
      ctx,
      false,
      false,
      0,
      1,
      1.0,
      1920,
      1080,
      200,
      true,
      true,
      false,
    );
    expect(idleCmd).toBeNull();
    expect(scheduler.getAccumulationCount()).toBe(16);
  });

  it('does not interrupt DEEPENING or ACCUMULATING convergence when isColorCycling is true', () => {
    const ctx = createMockContext({ computeMaxIter: 500, paletteMaxIter: 500 });

    // Start DEEPENING with color cycling enabled
    const cmd1 = scheduler.update(ctx, false, false, 0, 1, 1.0, 1920, 1080, 100, false, true, true);
    expect(cmd1?.resolveOnly).toBeFalsy();
    expect(cmd1?.loadCheckpoint).toBe(false);
    expect(scheduler.getIsDeepening()).toBe(true);
    expect(scheduler.getAccumulationCount()).toBe(0);

    // Deepening slice 2 continues uninterrupted
    const cmd2 = scheduler.update(ctx, false, false, 0, 1, 1.0, 1920, 1080, 100, false, true, true);
    expect(cmd2?.resolveOnly).toBeFalsy();
    expect(cmd2?.loadCheckpoint).toBe(true);
    expect(scheduler.getIsDeepening()).toBe(true);

    // Finish deepening -> transitions into ACCUMULATING
    const cmd3 = scheduler.update(ctx, false, false, 0, 1, 1.0, 1920, 1080, 500, true, true, true);
    expect(cmd3?.resolveOnly).toBeFalsy();
    expect(scheduler.getIsDeepening()).toBe(false);
    expect(scheduler.getAccumulationCount()).toBe(1);

    // Drive remaining accumulation frames (counts 2..15) to convergence while cycling stays true
    for (let i = 1; i < 15; i++) {
      const accumCmd = scheduler.update(
        ctx,
        false,
        false,
        0,
        1,
        1.0,
        1920,
        1080,
        500,
        true,
        true,
        true,
      );
      expect(accumCmd?.resolveOnly).toBeFalsy();
    }
    expect(scheduler.getAccumulationCount()).toBe(15);

    // Once converged (count reaches 16), switches seamlessly to resolveOnly
    const idleCycleCmd = scheduler.update(
      ctx,
      false,
      false,
      0,
      1,
      1.0,
      1920,
      1080,
      500,
      true,
      true,
      true,
    );
    expect(scheduler.getAccumulationCount()).toBe(16);
    expect(idleCycleCmd?.resolveOnly).toBe(true);
  });
});

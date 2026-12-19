import { describe, it, expect, beforeEach } from 'vitest';
import {
  ProgressiveRenderScheduler,
  THEME_SETTLE_DEBOUNCE_MS,
  contextsEqual,
} from '../ProgressiveRenderScheduler';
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
    const ctxDebug = createMockContext({ zr: 1.0, sliceAngle: 0.0, debugViewMode: 1 });

    expect(contextsEqual(ctxA, ctxB)).toBe(true);
    expect(contextsEqual(ctxA, ctxC)).toBe(false);
    expect(contextsEqual(ctxA, ctxAngle)).toBe(false);
    expect(contextsEqual(ctxA, ctxDebug)).toBe(false);

    // Roll & projectionMode defaults and invalidation
    const ctxDefaultExplicit = createMockContext({
      zr: 1.0,
      sliceAngle: 0.0,
      roll: 0,
      projectionMode: 'planar',
    });
    const ctxRolled = createMockContext({ zr: 1.0, sliceAngle: 0.0, roll: 0.25 });
    const ctxExpmap = createMockContext({
      zr: 1.0,
      sliceAngle: 0.0,
      projectionMode: 'expmap',
    });
    expect(contextsEqual(ctxA, ctxDefaultExplicit)).toBe(true);
    expect(contextsEqual(ctxA, ctxRolled)).toBe(false);
    expect(contextsEqual(ctxA, ctxExpmap)).toBe(false);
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
    expect(command1?.loadCheckpoint).toBe(false);
    expect(command1?.clearCheckpoint).toBe(false);
    expect(command1?.writeToScratch).toBe(false);
    expect(command1?.commitAccumSample).toBe(false);
    expect(command1?.presentAccum).toBe(false);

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

    expect(scheduler.getAccumulationCount()).toBe(0);
    expect(scheduler.getIsDeepening()).toBe(true);
    expect(command2?.loadCheckpoint).toBe(false);
    expect(command2?.writeToScratch).toBe(false);
    expect(command2?.presentAccum).toBe(false);
  });

  it('handles INTERACT direct g_buffer_0 rendering without accumulation', () => {
    const ctx = createMockContext();
    const commandInteract = scheduler.update(ctx, true, false, 0, 0, 0.5, 1920, 1080, 10, false);
    expect(commandInteract?.renderScale).toBe(0.5);
    expect(commandInteract?.writeToScratch).toBe(false);
    expect(commandInteract?.commitAccumSample).toBe(false);
    expect(commandInteract?.presentAccum).toBe(false);

    // Even if it completes a slice, if it's still interacting next frame, it resets!
    scheduler.update(ctx, true, false, 0, 0, 0.5, 1920, 1080, 10, true);
    expect(scheduler.getAccumulationCount()).toBe(0);
    expect(scheduler.getIsDeepening()).toBe(true);
  });

  it('progresses through DEEPENING, Sample 0 commit, mid-sample scratch slices, and final resolveOnly commit into IDLE', () => {
    const ctx = createMockContext({ computeMaxIter: 500, paletteMaxIter: 500 });

    // Pass 1: DEEPENING (Sample 0, slice 0) -> g_buffer_0, direct presentation
    const cmd1 = scheduler.update(
      ctx,
      false,
      false,
      0,
      0,
      1.0,
      1920,
      1080,
      50,
      false,
      true,
      false,
      4,
    );
    expect(cmd1?.loadCheckpoint).toBe(false);
    expect(cmd1?.clearCheckpoint).toBe(false);
    expect(cmd1?.writeToScratch).toBe(false);
    expect(cmd1?.commitAccumSample).toBe(false);
    expect(cmd1?.presentAccum).toBe(false);
    expect(scheduler.getIsDeepening()).toBe(true);
    expect(scheduler.getAccumulationCount()).toBe(0);

    // Pass 2: DEEPENING (Sample 0, slice 1) -> resumes checkpoint in g_buffer_0
    const cmd2 = scheduler.update(
      ctx,
      false,
      false,
      0,
      0,
      1.0,
      1920,
      1080,
      50,
      false,
      true,
      false,
      4,
    );
    expect(cmd2?.loadCheckpoint).toBe(true);
    expect(cmd2?.clearCheckpoint).toBe(false);
    expect(cmd2?.writeToScratch).toBe(false);
    expect(cmd2?.commitAccumSample).toBe(false);
    expect(cmd2?.presentAccum).toBe(false);

    // Pass 3: Sample 0 completes (isTargetMet=true) -> commits Sample 0 from g_buffer_0 & starts Sample 1 in scratch
    const cmdS1 = scheduler.update(
      ctx,
      false,
      false,
      0,
      0,
      1.0,
      1920,
      1080,
      50,
      true,
      true,
      false,
      4,
    );
    expect(scheduler.getPipelineMode(false, false)).toBe('ACCUMULATING');
    expect(scheduler.getAccumulationCount()).toBe(1);
    expect(cmdS1?.loadCheckpoint).toBe(true);
    expect(cmdS1?.clearCheckpoint).toBe(true);
    expect(cmdS1?.writeToScratch).toBe(true);
    expect(cmdS1?.commitAccumSample).toBe(true);
    expect(cmdS1?.commitFromScratch).toBe(false);
    expect(cmdS1?.clearAccum).toBe(true);
    expect(cmdS1?.presentAccum).toBe(true);

    // Pass 4: Sample 1 mid-deepening continuation (isTargetMet=false) -> keeps presenting accum_color
    const cmdS1Sub = scheduler.update(
      ctx,
      false,
      false,
      0,
      0,
      1.0,
      1920,
      1080,
      50,
      false,
      true,
      false,
      4,
    );
    expect(scheduler.getAccumulationCount()).toBe(1);
    expect(cmdS1Sub?.loadCheckpoint).toBe(true);
    expect(cmdS1Sub?.clearCheckpoint).toBe(false);
    expect(cmdS1Sub?.writeToScratch).toBe(true);
    expect(cmdS1Sub?.commitAccumSample).toBe(false);
    expect(cmdS1Sub?.presentAccum).toBe(true);
    expect(cmdS1Sub?.skipHistogramDispatch).toBe(true);

    // Pass 5: Sample 1 completes -> commits Sample 1 from scratch & starts Sample 2
    const cmdS2 = scheduler.update(
      ctx,
      false,
      false,
      0,
      0,
      1.0,
      1920,
      1080,
      50,
      true,
      true,
      false,
      4,
    );
    expect(scheduler.getAccumulationCount()).toBe(2);
    expect(cmdS2?.commitAccumSample).toBe(true);
    expect(cmdS2?.commitFromScratch).toBe(true);
    expect(cmdS2?.clearAccum).toBe(false);
    expect(cmdS2?.presentAccum).toBe(true);
    expect(cmdS2?.writeToScratch).toBe(true);
    expect(cmdS2?.clearCheckpoint).toBe(true);
    expect(cmdS2?.skipHistogramDispatch).toBe(true);

    // Pass 6: Sample 2 completes -> commits Sample 2 & starts Sample 3 (final sample)
    const cmdS3 = scheduler.update(
      ctx,
      false,
      false,
      0,
      0,
      1.0,
      1920,
      1080,
      50,
      true,
      true,
      false,
      4,
    );
    expect(scheduler.getAccumulationCount()).toBe(3);
    expect(cmdS3?.resolveOnly).toBeFalsy();

    // Pass 7: Sample 3 completes -> emits final resolveOnly commit into accum_color
    const cmdFinal = scheduler.update(
      ctx,
      false,
      false,
      0,
      0,
      1.0,
      1920,
      1080,
      50,
      true,
      true,
      false,
      4,
    );
    expect(scheduler.getAccumulationCount()).toBe(4);
    expect(cmdFinal?.resolveOnly).toBe(true);
    expect(cmdFinal?.stepLimit).toBe(0);
    expect(cmdFinal?.commitAccumSample).toBe(true);
    expect(cmdFinal?.commitFromScratch).toBe(true);
    expect(cmdFinal?.clearAccum).toBe(false);
    expect(cmdFinal?.presentAccum).toBe(true);

    // Pass 8: IDLE (null)
    const cmdIdle = scheduler.update(
      ctx,
      false,
      false,
      0,
      0,
      1.0,
      1920,
      1080,
      50,
      true,
      true,
      false,
      4,
    );
    expect(cmdIdle).toBeNull();
  });

  it('does not reset Sample 0 deepening on themeVersion change, and falls back to instant g_buffer_0 preview + dtMs settle re-accumulation after Sample 0', () => {
    const ctx = createMockContext({ computeMaxIter: 500, paletteMaxIter: 500 });

    // Start DEEPENING
    const cmd1 = scheduler.update(
      ctx,
      false,
      false,
      0,
      1,
      1.0,
      1920,
      1080,
      50,
      false,
      true,
      false,
      4,
      16,
    );
    expect(cmd1?.loadCheckpoint).toBe(false);
    expect(scheduler.getIsDeepening()).toBe(true);

    // Mid-deepening themeVersion change must not reset checkpoint
    const cmd2 = scheduler.update(
      ctx,
      false,
      false,
      0,
      2,
      1.0,
      1920,
      1080,
      50,
      false,
      true,
      false,
      4,
      16,
    );
    expect(cmd2?.loadCheckpoint).toBe(true);
    expect(cmd2?.resolveOnly).toBeFalsy();
    expect(scheduler.getIsDeepening()).toBe(true);

    // Advance into ACCUMULATING (Sample 0 committed, Sample 1 started)
    const cmdS1 = scheduler.update(
      ctx,
      false,
      false,
      0,
      2,
      1.0,
      1920,
      1080,
      50,
      true,
      true,
      false,
      4,
      16,
    );
    expect(cmdS1?.commitAccumSample).toBe(true);
    expect(scheduler.getAccumulationCount()).toBe(1);

    // Mid-accumulation themeVersion change -> instant 60fps g_buffer_0 preview (resolveOnly, presentAccum=false)
    const scrubCmd = scheduler.update(
      ctx,
      false,
      false,
      0,
      3,
      1.0,
      1920,
      1080,
      50,
      true,
      true,
      false,
      4,
      16,
    );
    expect(scrubCmd?.resolveOnly).toBe(true);
    expect(scrubCmd?.presentAccum).toBe(false);
    expect(scrubCmd?.commitAccumSample).toBe(false);

    // During settle debounce (< 180ms), stays idle (null) on crisp g_buffer_0 preview
    const waitCmd1 = scheduler.update(
      ctx,
      false,
      false,
      0,
      3,
      1.0,
      1920,
      1080,
      50,
      true,
      true,
      false,
      4,
      100,
    );
    expect(waitCmd1).toBeNull();

    // Once dtMs advances past THEME_SETTLE_DEBOUNCE_MS, commits Sample 0 from g_buffer_0 and starts Sample 1
    // WITHOUT recomputing Sample 0 (writeToScratch=true, commitFromScratch=false, clearAccum=true)
    const settleCmd = scheduler.update(
      ctx,
      false,
      false,
      0,
      3,
      1.0,
      1920,
      1080,
      50,
      true,
      true,
      false,
      4,
      THEME_SETTLE_DEBOUNCE_MS,
    );
    expect(settleCmd).not.toBeNull();
    expect(settleCmd?.resolveOnly).toBeFalsy();
    expect(settleCmd?.writeToScratch).toBe(true);
    expect(settleCmd?.commitAccumSample).toBe(true);
    expect(settleCmd?.commitFromScratch).toBe(false);
    expect(settleCmd?.clearAccum).toBe(true);
    expect(settleCmd?.presentAccum).toBe(true);
    expect(settleCmd?.clearCheckpoint).toBe(true);
    expect(scheduler.getAccumulationCount()).toBe(1);
    expect(scheduler.getIsDeepening()).toBe(false);
  });

  it('handles aaSamples cap changes seamlessly (increase continues without double-commit; decrease settles to IDLE)', () => {
    const ctx = createMockContext();

    // Converge to IDLE at aaSamples = 4
    let cmd = scheduler.update(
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
      4,
      16,
    );
    while (cmd !== null) {
      cmd = scheduler.update(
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
        4,
        16,
      );
    }
    expect(scheduler.getAccumulationCount()).toBe(4);

    // Increase aaSamples to 8 -> resumes at Sample 4 WITHOUT double-committing Sample 3
    const resumeCmd = scheduler.update(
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
      8,
      16,
    );
    expect(resumeCmd).not.toBeNull();
    expect(resumeCmd?.resolveOnly).toBeFalsy();
    expect(resumeCmd?.writeToScratch).toBe(true);
    expect(resumeCmd?.clearCheckpoint).toBe(true);
    expect(resumeCmd?.commitAccumSample).toBe(false);
    expect(resumeCmd?.clearAccum).toBe(false);
    expect(resumeCmd?.presentAccum).toBe(true);
    expect(scheduler.getAccumulationCount()).toBe(4);

    // Sample 4 finishes -> commits Sample 4 and starts Sample 5
    const s5Cmd = scheduler.update(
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
      8,
      16,
    );
    expect(s5Cmd?.commitAccumSample).toBe(true);
    expect(s5Cmd?.commitFromScratch).toBe(true);
    expect(scheduler.getAccumulationCount()).toBe(5);

    // Decrease aaSamples back to 4 while at accumulationCount = 5 -> settles immediately to IDLE
    const loweredIdle = scheduler.update(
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
      4,
      16,
    );
    expect(loweredIdle).toBeNull();
  });

  it('invalidates fully when computeColoringMode changes (e.g. toggling stripe coloring)', () => {
    const ctxIter = createMockContext({ computeColoringMode: 0 });
    const ctxStripe = createMockContext({ computeColoringMode: 1 });

    expect(contextsEqual(ctxIter, ctxStripe)).toBe(false);

    // Reach IDLE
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
    expect(stripeCmd?.writeToScratch).toBe(false);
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
    expect(coldCmd1?.writeToScratch).toBe(false);
    expect(coldCmd1?.commitAccumSample).toBe(false);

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
    expect(retryCmd?.writeToScratch).toBe(false);
    expect(retryCmd?.commitAccumSample).toBe(false);

    // Frame 4: Pipeline finished compiling and Frame 3 dispatched (didLastFrameDispatch = true).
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
    expect(resumeCmd?.writeToScratch).toBe(false);
  });

  it('emits 60fps g_buffer_0 resolveOnly during color cycling and re-accumulates after pause settle debounce', () => {
    const ctx = createMockContext();

    // Drive scheduler to IDLE at aaSamples = 4
    let cmd = scheduler.update(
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
      4,
      16,
    );
    while (cmd !== null) {
      cmd = scheduler.update(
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
        4,
        16,
      );
    }
    expect(scheduler.getAccumulationCount()).toBe(4);

    // Consecutive ticks with isColorCycling = true emit resolveOnly presenting g_buffer_0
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
        4,
        16,
      );
      expect(cycleCmd?.resolveOnly).toBe(true);
      expect(cycleCmd?.presentAccum).toBe(false);
      expect(cycleCmd?.commitAccumSample).toBe(false);
    }

    // Pause cycling (isColorCycling -> false): stays idle during 180ms settle debounce
    const pauseWait = scheduler.update(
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
      4,
      16,
    );
    expect(pauseWait).toBeNull();

    // After settle debounce elapses, commits Sample 0 from g_buffer_0 and re-accumulates Samples 1..3
    const reaccumCmd = scheduler.update(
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
      4,
      THEME_SETTLE_DEBOUNCE_MS,
    );
    expect(reaccumCmd?.resolveOnly).toBeFalsy();
    expect(reaccumCmd?.writeToScratch).toBe(true);
    expect(reaccumCmd?.commitAccumSample).toBe(true);
    expect(reaccumCmd?.commitFromScratch).toBe(false);
    expect(reaccumCmd?.clearAccum).toBe(true);
    expect(reaccumCmd?.presentAccum).toBe(true);
  });

  it('bypasses accumulation and settles directly on g_buffer_0 when debugViewMode > 0.5', () => {
    const debugCtx = createMockContext({ debugViewMode: 1 });

    // Sample 0 in g_buffer_0
    const s0 = scheduler.update(
      debugCtx,
      false,
      false,
      0,
      1,
      1.0,
      1920,
      1080,
      200,
      false,
      true,
      false,
      16,
      16,
    );
    expect(s0?.writeToScratch).toBe(false);
    expect(s0?.presentAccum).toBe(false);
    expect(s0?.commitAccumSample).toBe(false);

    // Sample 0 completes -> settles immediately to IDLE without accumulating into scratch/accum_color
    const done = scheduler.update(
      debugCtx,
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
      16,
      16,
    );
    expect(done).toBeNull();

    // Theme change in debug mode emits direct g_buffer_0 resolveOnly without arming re-accumulation
    const themeCmd = scheduler.update(
      debugCtx,
      false,
      false,
      0,
      2,
      1.0,
      1920,
      1080,
      200,
      true,
      true,
      false,
      16,
      16,
    );
    expect(themeCmd?.resolveOnly).toBe(true);
    expect(themeCmd?.presentAccum).toBe(false);
    expect(themeCmd?.commitAccumSample).toBe(false);

    // Even after 200ms, stays IDLE (never re-accumulates in debug mode)
    const afterSettle = scheduler.update(
      debugCtx,
      false,
      false,
      0,
      2,
      1.0,
      1920,
      1080,
      200,
      true,
      true,
      false,
      16,
      200,
    );
    expect(afterSettle).toBeNull();
  });

  it('routes Samples 0..K-1 into cache layers, serves Kx live preview, and resumes at Sample K on settle (or settles immediately if aaSamples <= K)', () => {
    const ctx = createMockContext({ computeMaxIter: 500, paletteMaxIter: 500 });
    const K = 4;

    // Sample 0 -> Layer 0
    const s0 = scheduler.update(
      ctx,
      false,
      false,
      0,
      1,
      1.0,
      1920,
      1080,
      500,
      false,
      true,
      false,
      8,
      16,
      K,
    );
    expect(s0?.writeToScratch).toBe(false);
    expect(s0?.writeLayerIndex).toBe(0);

    // Sample 0 finishes -> commits Layer 0, starts Sample 1 in Layer 1
    const s1 = scheduler.update(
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
      false,
      8,
      16,
      K,
    );
    expect(scheduler.getCachedSampleCount()).toBe(1);
    expect(s1?.commitAccumSample).toBe(true);
    expect(s1?.commitFromScratch).toBe(false);
    expect(s1?.commitLayerIndex).toBe(0);
    expect(s1?.writeToScratch).toBe(false);
    expect(s1?.writeLayerIndex).toBe(1);

    // Sample 1 finishes -> commits Layer 1, starts Sample 2 in Layer 2
    const s2 = scheduler.update(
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
      false,
      8,
      16,
      K,
    );
    expect(scheduler.getCachedSampleCount()).toBe(2);
    expect(s2?.commitFromScratch).toBe(false);
    expect(s2?.commitLayerIndex).toBe(1);
    expect(s2?.writeToScratch).toBe(false);
    expect(s2?.writeLayerIndex).toBe(2);

    // Mid-sample continuation of Sample 2 stays on Layer 2
    const s2Cont = scheduler.update(
      ctx,
      false,
      false,
      0,
      1,
      1.0,
      1920,
      1080,
      500,
      false,
      true,
      false,
      8,
      16,
      K,
    );
    expect(s2Cont?.writeToScratch).toBe(false);
    expect(s2Cont?.writeLayerIndex).toBe(2);
    expect(s2Cont?.clearCheckpoint).toBe(false);

    // Sample 2 finishes -> commits Layer 2, starts Sample 3 in Layer 3
    const s3 = scheduler.update(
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
      false,
      8,
      16,
      K,
    );
    expect(scheduler.getCachedSampleCount()).toBe(3);
    expect(s3?.commitLayerIndex).toBe(2);
    expect(s3?.writeToScratch).toBe(false);
    expect(s3?.writeLayerIndex).toBe(3);

    // Sample 3 finishes -> commits Layer 3, starts Sample 4 in scratch
    const s4 = scheduler.update(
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
      false,
      8,
      16,
      K,
    );
    expect(scheduler.getCachedSampleCount()).toBe(4);
    expect(s4?.commitFromScratch).toBe(false);
    expect(s4?.commitLayerIndex).toBe(3);
    expect(s4?.writeToScratch).toBe(true);
    expect(s4?.writeLayerIndex).toBeUndefined();

    // Theme scrub while 4 layers are cached -> 60fps 4x live preview
    const scrub = scheduler.update(
      ctx,
      false,
      false,
      0,
      2,
      1.0,
      1920,
      1080,
      500,
      true,
      true,
      false,
      8,
      16,
      K,
    );
    expect(scrub?.resolveOnly).toBe(true);
    expect(scrub?.presentAccum).toBe(false);
    expect(scrub?.presentCachedCount).toBe(4);

    // Settle after debounce with aaSamples = 8 -> 1-draw commitCachedCount = 4 + resume directly at Sample 4 in scratch!
    const settle8 = scheduler.update(
      ctx,
      false,
      false,
      0,
      2,
      1.0,
      1920,
      1080,
      500,
      true,
      true,
      false,
      8,
      THEME_SETTLE_DEBOUNCE_MS,
      K,
    );
    expect(settle8?.resolveOnly).toBeFalsy();
    expect(settle8?.commitCachedCount).toBe(4);
    expect(settle8?.clearAccum).toBe(true);
    expect(settle8?.presentAccum).toBe(true);
    expect(settle8?.writeToScratch).toBe(true);
    expect(settle8?.clearCheckpoint).toBe(true);
    expect(scheduler.getAccumulationCount()).toBe(4);

    // Scrub again and settle with aaSamples = 4 (<= K) -> resolveOnly commitCachedCount = 4, ZERO recomputation!
    scheduler.update(ctx, false, false, 0, 3, 1.0, 1920, 1080, 500, true, true, false, 4, 16, K);
    const settle4 = scheduler.update(
      ctx,
      false,
      false,
      0,
      3,
      1.0,
      1920,
      1080,
      500,
      true,
      true,
      false,
      4,
      THEME_SETTLE_DEBOUNCE_MS,
      K,
    );
    expect(settle4?.resolveOnly).toBe(true);
    expect(settle4?.commitCachedCount).toBe(4);
    expect(settle4?.clearAccum).toBe(true);
    expect(settle4?.presentAccum).toBe(true);
    expect(scheduler.getAccumulationCount()).toBe(4);

    // Next tick is IDLE (null)
    expect(
      scheduler.update(ctx, false, false, 0, 3, 1.0, 1920, 1080, 500, true, true, false, 4, 16, K),
    ).toBeNull();
  });

  it('resumes from IDLE into cache layers when aaSamples increases below K, and rolls back cachedSampleCount on skipped dispatch', () => {
    const ctx = createMockContext();
    const K = 4;

    // Converge to IDLE at aaSamples = 2 (Samples 0 & 1 cached)
    let cmd = scheduler.update(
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
      2,
      16,
      K,
    );
    while (cmd !== null) {
      cmd = scheduler.update(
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
        2,
        16,
        K,
      );
    }
    expect(scheduler.getAccumulationCount()).toBe(2);
    expect(scheduler.getCachedSampleCount()).toBe(2);

    // Increase aaSamples to 4 -> Sample 2 writes to Layer 2 (not scratch!)
    const resume2 = scheduler.update(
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
      4,
      16,
      K,
    );
    expect(resume2?.writeToScratch).toBe(false);
    expect(resume2?.writeLayerIndex).toBe(2);

    // Sample 2 finishes -> advances to Sample 3 in Layer 3
    const s3 = scheduler.update(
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
      4,
      16,
      K,
    );
    expect(s3?.writeToScratch).toBe(false);
    expect(s3?.writeLayerIndex).toBe(3);
    expect(scheduler.getCachedSampleCount()).toBe(3);

    // If s3 dispatch was skipped (didLastFrameDispatch = false), cachedSampleCount rolls back to 2
    const retryS3 = scheduler.update(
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
      false,
      false,
      4,
      16,
      K,
    );
    expect(retryS3?.writeLayerIndex).toBe(3);
    expect(scheduler.getCachedSampleCount()).toBe(3);
  });
});

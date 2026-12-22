import { describe, it, expect, vi, beforeEach } from 'vitest';
import { RenderOrchestrator } from '../RenderOrchestrator';
import type { MathPassTiming } from '../PassManager';
import type { ViewportState } from '../../ui/stores/viewportStore';
import type { RenderState } from '../../ui/stores/renderStore';
import * as adapter from '../../ui/stores/mathContextAdapter';
import { floatExpFromNumber } from '../../util/floatExp';

// Stub out window to avoid reference errors in headless
vi.stubGlobal('window', { devicePixelRatio: 1 });

function makeTiming(
  sampleId: number,
  gpuMs: number,
  stepLimit = 1000,
  isFirstSlice = false,
): MathPassTiming {
  return { sampleId, gpuMs, stepLimit, isFirstSlice };
}

describe('RenderOrchestrator f32 Precision Transition', () => {
  let state: ViewportState;
  let theme: RenderState;

  beforeEach(() => {
    state = {
      anchorZr: '0',
      anchorZi: '0',
      anchorCr: '0',
      anchorCi: '0',
      deltaZr: 0,
      deltaZi: 0,
      deltaCr: 0,
      deltaCi: 0,
      zoom: 0.9e-5,
      exponent: 2.0,
      paletteMaxIter: 1000,
      sliceAngle: 0,
      interactionState: 'STATIC',
    } as ViewportState;

    theme = {
      renderMode: 'auto',
      themeVersion: 1,
    } as RenderState;
  });

  it('shifts to ds before zoom 1e-5 to avoid pixelation', () => {
    const orchestrator = new RenderOrchestrator();

    // Spy on the builder to intercept the computed math mode
    const spy = vi.spyOn(adapter, 'buildMathContext');

    orchestrator.tick(state, theme, makeTiming(1, 16.6), true, 800, 600, 1);

    expect(spy).toHaveBeenCalled();
    const callArgs = spy.mock.calls[0];
    const effectiveMathMode = callArgs[2];

    // mode 1 is DS. If it returns 0, it means we are staying in standard f32 too long.
    expect(effectiveMathMode).toBe(1);
  });

  it('invalidates progressive context but maintains math mode when exponent changes smoothly', () => {
    const orchestrator = new RenderOrchestrator();

    // Force non-interacting and target met so it transitions out of initial frame
    const desc1 = orchestrator.tick(state, theme, makeTiming(1, 16.6), true, 800, 600, 1);
    expect(desc1?.command.loadCheckpoint).toBe(false); // First slice

    // Second tick without change should accumulate/deepen and load checkpoint
    const desc2 = orchestrator.tick(state, theme, makeTiming(2, 16.6), true, 800, 600, 1);
    expect(desc2?.command.loadCheckpoint).toBe(true);

    // Third tick with exponent tweak
    state.exponent = 2.01;
    const spy = vi.spyOn(adapter, 'buildMathContext');
    const desc3 = orchestrator.tick(state, theme, makeTiming(3, 16.6), true, 800, 600, 1);

    expect(spy).toHaveBeenCalled();
    const callArgs = spy.mock.calls[spy.mock.calls.length - 1];
    const effectiveMathMode = callArgs[2];

    // Mode should fallback to 0 (F32) since exponent != 2.0
    expect(effectiveMathMode).toBe(0);

    // Should invalidate scheduler due to context change
    expect(desc3?.command.loadCheckpoint).toBe(false);
  });

  it('does not transition to ACCUMULATING if the previous frame did not dispatch a compute pass', () => {
    const orchestrator = new RenderOrchestrator();
    state.zoom = 1.5;
    state.paletteMaxIter = 150;

    // Frame 1: initial DEEPENING frame, but PassManager skips dispatch (async pipeline compiling)
    const desc1 = orchestrator.tick(state, theme, makeTiming(0, -1), false, 800, 600, 1, false);
    expect(desc1?.command.writeToScratch).toBe(false);
    expect(desc1?.command.commitAccumSample).toBe(false);

    // Frame 2: previous frame did NOT dispatch (didLastFrameDispatch = false).
    // Even though stepLimit (1000) >= computeMaxIter (150), we must NOT jump to ACCUMULATING
    // against an uninitialized zeroed G-Buffer, AND must keep loadCheckpoint = false.
    const desc2 = orchestrator.tick(state, theme, makeTiming(0, -1), false, 800, 600, 1, false);
    expect(desc2?.command.writeToScratch).toBe(false);
    expect(desc2?.command.commitAccumSample).toBe(false);
    expect(desc2?.command.loadCheckpoint).toBe(false);

    // Frame 3: Frame 2 actually dispatched (didLastFrameDispatch = true), so now we can
    // transition to ACCUMULATING (commits Sample 0 from g_buffer_0 and starts Sample 1 in scratch).
    const desc3 = orchestrator.tick(state, theme, makeTiming(1, 12.0), false, 800, 600, 1, true);
    expect(desc3?.command.writeToScratch).toBe(true);
    expect(desc3?.command.commitAccumSample).toBe(true);
    expect(desc3?.command.clearAccum).toBe(true);
    expect(desc3?.command.presentAccum).toBe(true);
  });

  it('replays fresh non-checkpointed slice on cold perturbation pipeline after bookmark jump even with stale isTargetMet', () => {
    const orchestrator = new RenderOrchestrator();

    // 1. Elephant Valley (f32, zoom 2e-3) finishes and sets isTargetMet = true
    state.zoom = 2e-3;
    state.paletteMaxIter = 960;
    state.hasDeepOrbit = false;
    state.orbitVersion = 0;
    const elephant = orchestrator.tick(state, theme, makeTiming(1, 5.0), true, 800, 600, 1, true);
    expect(elephant?.command.loadCheckpoint).toBe(false);

    // 2. Jump to Seahorse Valley (5e-14): before orbit arrives, DS runs and completes
    state.zoom = 5e-14;
    state.paletteMaxIter = 4140;
    state.hasDeepOrbit = false;
    const dsFrame = orchestrator.tick(state, theme, makeTiming(2, 5.0), true, 800, 600, 1, true);
    expect(dsFrame?.context.effectiveMathMode).toBe(1);
    expect(dsFrame?.command.loadCheckpoint).toBe(false);

    // 3. Orbit arrives -> switches to Perturb F32 (mode 3), pipeline is cold so PassManager skips dispatch
    state.hasDeepOrbit = true;
    state.orbitVersion = 1;
    const coldFrame = orchestrator.tick(state, theme, makeTiming(2, 5.0), true, 800, 600, 1, true);
    expect(coldFrame?.context.effectiveMathMode).toBe(3);
    expect(coldFrame?.command.loadCheckpoint).toBe(false);
    expect(coldFrame?.command.writeToScratch).toBe(false);
    expect(coldFrame?.command.commitAccumSample).toBe(false);

    // 4. Next RAF tick: PassManager reports didLastFrameDispatch = false (cold pipeline skipped)
    // while stale isTargetMet = true from DS is still latched. Must NOT load DS checkpoint or commit!
    const retryFrame = orchestrator.tick(
      state,
      theme,
      makeTiming(2, 5.0),
      true,
      800,
      600,
      1,
      false,
    );
    expect(retryFrame?.context.effectiveMathMode).toBe(3);
    expect(retryFrame?.command.loadCheckpoint).toBe(false);
    expect(retryFrame?.command.writeToScratch).toBe(false);
    expect(retryFrame?.command.commitAccumSample).toBe(false);
  });

  it('ignores stale timestamp samples and restores calibrated budget on new accumulation samples', () => {
    const orchestrator = new RenderOrchestrator();
    state.paletteMaxIter = 20000;

    // Frame 1 (sample 0, slice 0): starts at baseline 1000 with no timestamp yet
    const f1 = orchestrator.tick(state, theme, makeTiming(0, -1), false, 800, 600, 1);
    expect(f1?.command.stepLimit).toBe(1000);

    // Frame 2: slice-0 timestamp arrives (26.6ms for 1000 steps -> calibrated fullFrameBudget ≈ 500)
    const f2 = orchestrator.tick(state, theme, makeTiming(1, 26.6, 1000, true), false, 800, 600, 1);
    const budgetAfterSlice0 = f2!.command.stepLimit;
    expect(budgetAfterSlice0).toBeLessThan(1000);

    // Frame 3: SAME stale sampleId=1 repeats -> budget must NOT change again
    const f3 = orchestrator.tick(state, theme, makeTiming(1, 26.6, 1000, true), false, 800, 600, 1);
    expect(f3?.command.stepLimit).toBe(budgetAfterSlice0);

    // Frames 4..10: tail slices finish in 2ms, inflating stepLimit
    let sampleId = 2;
    let lastBudget = budgetAfterSlice0;
    for (let i = 0; i < 7; i++) {
      const f = orchestrator.tick(
        state,
        theme,
        makeTiming(sampleId++, 2.0, lastBudget, false),
        false,
        800,
        600,
        1,
      );
      lastBudget = f!.command.stepLimit;
    }
    expect(lastBudget).toBeGreaterThan(1000);

    // Next accumulation sample starts (isTargetMet=true -> clearCheckpoint=true):
    // stepLimit must snap back to the calibrated ~500 full-frame budget, NOT carry tail inflation!
    const nextSample = orchestrator.tick(
      state,
      theme,
      makeTiming(sampleId, 2.0, lastBudget, false),
      true,
      800,
      600,
      1,
    );
    expect(nextSample?.command.clearCheckpoint).toBe(true);
    expect(nextSample?.command.stepLimit).toBeLessThanOrEqual(520);
    expect(nextSample?.command.stepLimit).toBeGreaterThanOrEqual(480);
  });

  it('emits resolveOnly for lighting/surface changes when RESOLVED and full recompute for stripe toggle', () => {
    const orchestrator = new RenderOrchestrator();
    state.zoom = 1.5;
    state.paletteMaxIter = 150;
    theme = {
      ...theme,
      coloringMode: 'iteration',
      surfaceMode: '3d-topography',
      lightAzimuth: 45,
      themeVersion: 1,
    } as RenderState;

    // Drive to RESOLVED
    let desc = orchestrator.tick(state, theme, makeTiming(1, 5.0), true, 800, 600, 1);
    let safety = 0;
    while (desc !== null && safety < 32) {
      desc = orchestrator.tick(state, theme, makeTiming(1, 5.0), true, 800, 600, 1);
      safety++;
    }
    expect(desc).toBeNull();

    // Scrubbing azimuth while RESOLVED produces a resolveOnly frame
    theme = { ...theme, lightAzimuth: 120, themeVersion: 2 };
    const resolveDesc = orchestrator.tick(state, theme, makeTiming(1, 5.0), true, 800, 600, 1);
    expect(resolveDesc).not.toBeNull();
    expect(resolveDesc?.command.resolveOnly).toBe(true);
    expect(resolveDesc?.command.stepLimit).toBe(0);

    // Subsequent frame with no further change returns to RESOLVED (null)
    expect(orchestrator.tick(state, theme, makeTiming(1, 5.0), true, 800, 600, 1)).toBeNull();

    // Switching to histogram coloring is also resolveOnly
    theme = { ...theme, coloringMode: 'histogram', themeVersion: 3 };
    const histDesc = orchestrator.tick(state, theme, makeTiming(1, 5.0), true, 800, 600, 1);
    expect(histDesc?.command.resolveOnly).toBe(true);

    // Switching to stripe coloring requires a full compute reset
    theme = { ...theme, coloringMode: 'stripe', themeVersion: 4 };
    const stripeDesc = orchestrator.tick(state, theme, makeTiming(1, 5.0), true, 800, 600, 1);
    expect(stripeDesc).not.toBeNull();
    expect(stripeDesc?.command.resolveOnly).toBeFalsy();
    expect(stripeDesc?.command.loadCheckpoint).toBe(false);
  });

  it('does not trigger single-pass shortcut when previous frame dispatched stepLimit < computeMaxIter', () => {
    const orchestrator = new RenderOrchestrator();
    state.zoom = 1.5;
    state.paletteMaxIter = 1500;

    // Frame 1 (slice 0): starts at baseline stepLimit = 1000 (< 1500)
    const f1 = orchestrator.tick(state, theme, makeTiming(0, -1), false, 800, 600, 1, true);
    expect(f1?.command.loadCheckpoint).toBe(false);
    expect(f1?.command.stepLimit).toBe(1000);
    expect(f1?.command.writeToScratch).toBe(false);

    // Frame 2: fast timing arrives (0.5ms for 1000 steps) so next-frame stepLimit ramps up to
    // 1675 (>= computeMaxIter 1500). Because Frame 1 only dispatched 1000 (< 1500) and
    // isTargetMet is false, we MUST NOT prematurely advance to ACCUMULATING!
    const f2 = orchestrator.tick(
      state,
      theme,
      makeTiming(1, 0.5, 1000, true),
      false,
      800,
      600,
      1,
      true,
    );
    expect(f2?.command.stepLimit).toBeGreaterThanOrEqual(1500);
    expect(f2?.command.writeToScratch).toBe(false);
    expect(f2?.command.clearCheckpoint).toBe(false);
    expect(f2?.command.loadCheckpoint).toBe(true);

    // Frame 3: Frame 2 actually dispatched stepLimit >= 1500, so single-pass shortcut now
    // legitimately advances to ACCUMULATING (commits Sample 0 and starts Sample 1 in scratch).
    const f3 = orchestrator.tick(
      state,
      theme,
      makeTiming(1, 0.5, 1000, true),
      false,
      800,
      600,
      1,
      true,
    );
    expect(f3?.command.writeToScratch).toBe(true);
    expect(f3?.command.commitAccumSample).toBe(true);
    expect(f3?.command.clearCheckpoint).toBe(true);
  });

  it('scales dynamic budget ceiling up to paletteMaxIter (30,150) for single-pass fast accumulation', () => {
    const orchestrator = new RenderOrchestrator();
    state.zoom = 1.5;
    state.paletteMaxIter = 30_150;

    let sampleId = 1;
    // Sample 0, slice 0: dispatches baseline 1000
    let desc = orchestrator.tick(state, theme, makeTiming(0, -1), false, 800, 600, 1, true);
    expect(desc?.command.stepLimit).toBe(1000);

    // Fast slices (0.5ms) ramp budget up to 30,150
    for (let i = 0; i < 7; i++) {
      desc = orchestrator.tick(
        state,
        theme,
        makeTiming(sampleId++, 0.5, desc!.command.stepLimit, i === 0),
        false,
        800,
        600,
        1,
        true,
      );
    }
    expect(desc?.command.stepLimit).toBe(30_150);

    // Sample 1 starts via single-pass shortcut (previous frame dispatched 30,150 >= 30,150)
    const sample1Slice0 = orchestrator.tick(
      state,
      theme,
      makeTiming(sampleId++, 0.5, 30_150, false),
      false,
      800,
      600,
      1,
      true,
    );
    expect(sample1Slice0?.command.clearCheckpoint).toBe(true);
    expect(sample1Slice0?.command.stepLimit).toBeGreaterThanOrEqual(26_500);
    expect(sample1Slice0?.command.stepLimit).toBeLessThan(30_150);

    // Sample 1, slice 0 finishes in 0.5ms -> fullFrameBudget EMA exceeds 30,150; slice 1 dispatches 30,150
    const sample1Slice1 = orchestrator.tick(
      state,
      theme,
      makeTiming(sampleId++, 0.5, sample1Slice0!.command.stepLimit, true),
      false,
      800,
      600,
      1,
      true,
    );
    expect(sample1Slice1?.command.clearCheckpoint).toBe(false);
    expect(sample1Slice1?.command.stepLimit).toBe(30_150);

    // Sample 2 starts at exact 30,150 (single-pass accumulation from here on!)
    const sample2 = orchestrator.tick(
      state,
      theme,
      makeTiming(sampleId, 0.5, 30_150, false),
      false,
      800,
      600,
      1,
      true,
    );
    expect(sample2?.command.clearCheckpoint).toBe(true);
    expect(sample2?.command.stepLimit).toBe(30_150);
  });
});

describe('RenderOrchestrator Color Cycling', () => {
  let state: ViewportState;
  let theme: RenderState;

  beforeEach(() => {
    state = {
      anchorZr: '0',
      anchorZi: '0',
      anchorCr: '0',
      anchorCi: '0',
      deltaZr: 0,
      deltaZi: 0,
      deltaCr: 0,
      deltaCi: 0,
      zoom: 1.5,
      exponent: 2.0,
      paletteMaxIter: 150,
      sliceAngle: 0,
      interactionState: 'STATIC',
    } as ViewportState;

    theme = {
      renderMode: 'auto',
      themeVersion: 1,
      colorPhase: 0.25,
      colorCycleEnabled: false,
      colorCycleSpeed: 0.5,
    } as RenderState;
  });

  const driveToIdle = (
    orchestrator: RenderOrchestrator,
    s: ViewportState,
    t: RenderState,
    dtMs = 16,
  ) => {
    let desc = orchestrator.tick(s, t, makeTiming(1, 5.0), true, 800, 600, 1, true, dtMs);
    let safety = 0;
    while (
      desc !== null &&
      (!desc.command.resolveOnly || desc.command.commitAccumSample) &&
      safety < 32
    ) {
      desc = orchestrator.tick(s, t, makeTiming(1, 5.0), true, 800, 600, 1, true, dtMs);
      safety++;
    }
    return desc;
  };

  it('advances colorPhaseOverride with dtMs and clamps dtMs > 100ms to 100ms', () => {
    const orchestrator = new RenderOrchestrator();
    theme = { ...theme, colorPhase: 0.2, colorCycleEnabled: true, colorCycleSpeed: 1.0 };

    // 50ms at 1.0 cycles/sec -> +0.05 -> 0.25
    const f1 = orchestrator.tick(state, theme, makeTiming(1, 5.0), false, 800, 600, 1, true, 50);
    expect(f1?.command.colorPhaseOverride).toBeCloseTo(0.25, 6);
    expect(orchestrator.getEffectiveColorPhase(theme)).toBeCloseTo(0.25, 6);

    // 5000ms (tab backgrounded) must clamp to 100ms -> +0.10 -> 0.35
    const f2 = orchestrator.tick(state, theme, makeTiming(1, 5.0), false, 800, 600, 1, true, 5000);
    expect(f2?.command.colorPhaseOverride).toBeCloseTo(0.35, 6);
    expect(orchestrator.getEffectiveColorPhase(theme)).toBeCloseTo(0.35, 6);

    // Negative dtMs clamps to 0ms -> no backward jump
    const f3 = orchestrator.tick(state, theme, makeTiming(1, 5.0), false, 800, 600, 1, true, -20);
    expect(f3?.command.colorPhaseOverride).toBeCloseTo(0.35, 6);
  });

  it('wraps negative colorCycleSpeed cleanly within [0, 1)', () => {
    const orchestrator = new RenderOrchestrator();
    theme = { ...theme, colorPhase: 0.05, colorCycleEnabled: true, colorCycleSpeed: -1.0 };

    // 100ms at -1.0 cycles/sec -> -0.10 -> 0.05 - 0.10 = -0.05 -> wraps to 0.95
    const f1 = orchestrator.tick(state, theme, makeTiming(1, 5.0), false, 800, 600, 1, true, 100);
    expect(f1?.command.colorPhaseOverride).toBeCloseTo(0.95, 6);
    expect(f1!.command.colorPhaseOverride!).toBeGreaterThanOrEqual(0);
    expect(f1!.command.colorPhaseOverride!).toBeLessThan(1);

    // Another 100ms -> 0.85
    const f2 = orchestrator.tick(state, theme, makeTiming(1, 5.0), false, 800, 600, 1, true, 100);
    expect(f2?.command.colorPhaseOverride).toBeCloseTo(0.85, 6);
  });

  it('emits resolveOnly with advancing colorPhaseOverride once converged in IDLE', () => {
    const orchestrator = new RenderOrchestrator();
    theme = { ...theme, colorPhase: 0.0, colorCycleEnabled: true, colorCycleSpeed: 1.0 };

    // Converge to IDLE while cycling (first resolveOnly frame arrives on convergence)
    const firstResolve = driveToIdle(orchestrator, state, theme, 10);
    expect(firstResolve).not.toBeNull();
    expect(firstResolve?.command.resolveOnly).toBe(true);
    expect(firstResolve?.command.stepLimit).toBe(0);
    const phase1 = firstResolve!.command.colorPhaseOverride!;

    // Next tick stays resolveOnly and advances phase by 50ms * 1.0 = 0.05
    const secondResolve = orchestrator.tick(
      state,
      theme,
      makeTiming(1, 5.0),
      true,
      800,
      600,
      1,
      true,
      50,
    );
    expect(secondResolve?.command.resolveOnly).toBe(true);
    expect(secondResolve?.command.colorPhaseOverride).toBeCloseTo((phase1 + 0.05) % 1.0, 6);
  });

  it('latches frozenPhase on pause transition with zero flicker and consumes once', () => {
    const orchestrator = new RenderOrchestrator();
    // Converge first with cycling off
    const idle = driveToIdle(orchestrator, state, theme);
    expect(idle).toBeNull();
    expect(orchestrator.getEffectiveColorPhase(theme)).toBeCloseTo(0.25, 6);
    expect(orchestrator.consumePausedColorPhase()).toBeNull();

    // Enable cycling and advance 100ms at 0.5 cycles/sec (+0.05 -> 0.30)
    const cyclingTheme = { ...theme, colorCycleEnabled: true, colorCycleSpeed: 0.5 };
    const cycleFrame = orchestrator.tick(
      state,
      cyclingTheme,
      makeTiming(1, 5.0),
      true,
      800,
      600,
      1,
      true,
      100,
    );
    expect(cycleFrame?.command.resolveOnly).toBe(true);
    expect(cycleFrame?.command.colorPhaseOverride).toBeCloseTo(0.3, 6);
    expect(orchestrator.getEffectiveColorPhase(cyclingTheme)).toBeCloseTo(0.3, 6);

    // Pause cycling: transition frame MUST emit resolveOnly with colorPhaseOverride = 0.30
    // so there is zero 1-frame snap-back flicker before the caller commits 0.30 to renderStore.
    const pausedTheme = { ...theme, colorCycleEnabled: false };
    const pauseFrame = orchestrator.tick(
      state,
      pausedTheme,
      makeTiming(1, 5.0),
      true,
      800,
      600,
      1,
      true,
      16,
    );
    expect(pauseFrame).not.toBeNull();
    expect(pauseFrame?.command.resolveOnly).toBe(true);
    expect(pauseFrame?.command.colorPhaseOverride).toBeCloseTo(0.3, 6);

    // Before consuming, getEffectiveColorPhase still returns the latched frozen phase
    expect(orchestrator.getEffectiveColorPhase(pausedTheme)).toBeCloseTo(0.3, 6);

    // consumePausedColorPhase() returns 0.30 once, then null
    expect(orchestrator.consumePausedColorPhase()).toBeCloseTo(0.3, 6);
    expect(orchestrator.consumePausedColorPhase()).toBeNull();

    // Subsequent tick inside settle debounce returns null (crisp g_buffer_0 preview)
    const afterPause = orchestrator.tick(
      state,
      pausedTheme,
      makeTiming(1, 5.0),
      true,
      800,
      600,
      1,
      true,
      16,
    );
    expect(afterPause).toBeNull();

    // Advancing dtMs past the 180ms settle debounce re-accumulates from g_buffer_0
    orchestrator.tick(state, pausedTheme, makeTiming(1, 5.0), true, 800, 600, 1, true, 100);
    const settleFrame = orchestrator.tick(
      state,
      pausedTheme,
      makeTiming(1, 5.0),
      true,
      800,
      600,
      1,
      true,
      100,
    );
    expect(settleFrame).not.toBeNull();
    expect(settleFrame?.command.resolveOnly).toBeFalsy();
    expect(settleFrame?.command.commitAccumSample).toBe(true);
    expect(settleFrame?.command.commitFromScratch).toBe(false);
    expect(settleFrame?.command.clearAccum).toBe(true);
    expect(settleFrame?.command.writeToScratch).toBe(true);
  });

  it('forwards cacheLayers to scheduler for Kx live cycling and 1-draw settle commit', () => {
    const orchestrator = new RenderOrchestrator();
    theme = { ...theme, aaSamples: 8 };

    // Converge to IDLE with cacheLayers = 4
    let desc = orchestrator.tick(state, theme, makeTiming(1, 5.0), true, 800, 600, 1, true, 16, 4);
    let safety = 0;
    while (desc !== null && safety < 32) {
      desc = orchestrator.tick(state, theme, makeTiming(1, 5.0), true, 800, 600, 1, true, 16, 4);
      safety++;
    }
    expect(desc).toBeNull();

    // Enable color cycling -> 4x live preview
    const cyclingTheme = { ...theme, colorCycleEnabled: true, colorCycleSpeed: 0.5 };
    const cycleFrame = orchestrator.tick(
      state,
      cyclingTheme,
      makeTiming(1, 5.0),
      true,
      800,
      600,
      1,
      true,
      16,
      4,
    );
    expect(cycleFrame?.command.resolveOnly).toBe(true);
    expect(cycleFrame?.command.presentCachedCount).toBe(4);

    // Pause cycling and settle -> 1-draw commitCachedCount = 4 + resume at Sample 4
    const pausedTheme = { ...theme, colorCycleEnabled: false };
    orchestrator.tick(state, pausedTheme, makeTiming(1, 5.0), true, 800, 600, 1, true, 16, 4);
    orchestrator.tick(state, pausedTheme, makeTiming(1, 5.0), true, 800, 600, 1, true, 100, 4);
    const settleFrame = orchestrator.tick(
      state,
      pausedTheme,
      makeTiming(1, 5.0),
      true,
      800,
      600,
      1,
      true,
      100,
      4,
    );
    expect(settleFrame?.command.commitCachedCount).toBe(4);
    expect(settleFrame?.command.clearAccum).toBe(true);
    expect(settleFrame?.command.writeToScratch).toBe(true);
  });

  it('waits in REBASING_WAIT instead of dispatching a throwaway DS pass while initial deep orbit is in flight', () => {
    const orchestrator = new RenderOrchestrator();
    state = {
      ...state,
      zoom: 5e-14,
      zoomExp: floatExpFromNumber(5e-14),
      paletteMaxIter: 4140,
      hasDeepOrbit: false,
      isWorkerBusy: true,
      interactionState: 'STATIC',
    };

    // While worker is computing the initial Seahorse Valley orbit, skip throwaway DS compute
    const waiting = orchestrator.tick(state, theme, makeTiming(0, -1), false, 800, 600, 1);
    expect(waiting).toBeNull();

    // Once orbit arrives, dispatch Perturb F32 immediately
    state = { ...state, hasDeepOrbit: true, isWorkerBusy: false };
    const ready = orchestrator.tick(state, theme, makeTiming(0, -1), false, 800, 600, 1);
    expect(ready).not.toBeNull();
    expect(ready?.context.effectiveMathMode).toBe(3);
  });

  it('keeps perturbation interactive stepLimit at paletteMaxIter so panning never yields solid black', () => {
    const orchestrator = new RenderOrchestrator();
    state = {
      ...state,
      zoom: 5e-14,
      zoomExp: floatExpFromNumber(5e-14),
      paletteMaxIter: 4140,
      hasDeepOrbit: true,
      interactionState: 'INTERACT_FAST',
    };

    // Simulate repeated severe GPU spikes so ADRS sheds renderScale to minScale
    let desc = null;
    for (let i = 1; i <= 10; i++) {
      desc = orchestrator.tick(state, theme, makeTiming(i, 200, 4140, true), false, 800, 600, 1);
    }

    expect(desc).not.toBeNull();
    expect(desc?.context.effectiveMathMode).toBe(3);
    expect(desc?.command.renderScale).toBeCloseTo(0.125);
    expect(desc?.command.stepLimit).toBe(4140);
    expect(desc?.context.computeMaxIter).toBe(4140);
  });

  it('keeps DS interactive computeMaxIter and stepLimit at paletteMaxIter on Feigenbaum viewport (cold drag and under GPU spikes)', () => {
    const orchestrator = new RenderOrchestrator();
    state = {
      ...state,
      anchorCr: '-1.4011551890920506005238267878938612922263',
      anchorCi: '0.0',
      deltaCr: -8.006571489844568e-7,
      deltaCi: -7.543712335865454e-7,
      zoom: 6.294627058970818e-7,
      zoomExp: floatExpFromNumber(6.294627058970818e-7),
      paletteMaxIter: 2010,
      hasDeepOrbit: false,
      interactionState: 'INTERACT_SAFE',
    };

    // Frame 1 (cold drag before any reset() or timing readback): must not slash below escape floor (1262)
    const coldDrag = orchestrator.tick(state, theme, makeTiming(0, -1), false, 800, 600, 1);
    expect(coldDrag).not.toBeNull();
    expect(coldDrag?.context.effectiveMathMode).toBe(1); // DS
    expect(coldDrag?.context.computeMaxIter).toBe(2010);
    expect(coldDrag?.command.stepLimit).toBe(2010);

    // Sustained severe GPU spikes: ADRS must shed resolution down to minScale (0.125) without slashing maxIter
    let desc = coldDrag;
    for (let i = 1; i <= 10; i++) {
      desc = orchestrator.tick(state, theme, makeTiming(i, 200, 2010, true), false, 800, 600, 1);
    }
    expect(desc).not.toBeNull();
    expect(desc?.context.effectiveMathMode).toBe(1);
    expect(desc?.command.renderScale).toBeCloseTo(0.125);
    expect(desc?.context.computeMaxIter).toBe(2010);
    expect(desc?.command.stepLimit).toBe(2010);
  });

  it('clamps interactive renderScale <= 1.0 when devicePixelRatio < 1.0 (browser zoom-out)', () => {
    const prevDpr = window.devicePixelRatio;
    try {
      vi.stubGlobal('window', { devicePixelRatio: 0.75 });
      const orchestrator = new RenderOrchestrator();
      state = {
        ...state,
        zoom: 1.5,
        paletteMaxIter: 500,
        interactionState: 'INTERACT_FAST',
      };

      const desc = orchestrator.tick(
        state,
        theme,
        makeTiming(1, 5.0, 500, true),
        false,
        800,
        600,
        1,
      );
      expect(desc).not.toBeNull();
      expect(desc!.command.renderScale).toBeLessThanOrEqual(1.0);
      expect(desc!.command.renderScale).toBe(1.0);
    } finally {
      vi.stubGlobal('window', { devicePixelRatio: prevDpr });
    }
  });

  it('ignores stale timing.sampleId during interactive ticks so ADRS neither double-drops nor prematurely recovers', () => {
    const orchestrator = new RenderOrchestrator();
    state = {
      ...state,
      zoom: 1.5,
      paletteMaxIter: 500,
      interactionState: 'INTERACT_FAST',
    };

    // Single fresh spike (sampleId=1, gpuMs=20 > 14*1.1) drops scale once: 1.0 -> 0.9
    const firstSpike = orchestrator.tick(
      state,
      theme,
      makeTiming(1, 20.0, 500, true),
      false,
      800,
      600,
      1,
    );
    expect(firstSpike?.command.renderScale).toBeCloseTo(0.9);

    // Repeating stale sampleId=1 across 6 more ticks must NOT keep slashing renderScale
    for (let i = 0; i < 6; i++) {
      const stale = orchestrator.tick(
        state,
        theme,
        makeTiming(1, 20.0, 500, true),
        false,
        800,
        600,
        1,
      );
      expect(stale?.command.renderScale).toBeCloseTo(0.9);
    }

    // Single fresh fast sample (sampleId=2, gpuMs=5.0) repeated 10 times must NOT prematurely recover
    for (let i = 0; i < 10; i++) {
      const staleFast = orchestrator.tick(
        state,
        theme,
        makeTiming(2, 5.0, 500, true),
        false,
        800,
        600,
        1,
      );
      expect(staleFast?.command.renderScale).toBeCloseTo(0.9);
    }

    // 4 more distinct fast samples (sampleIds 3..6) complete the 5-frame recovery window -> 1.0
    for (let id = 3; id <= 5; id++) {
      const building = orchestrator.tick(
        state,
        theme,
        makeTiming(id, 5.0, 500, true),
        false,
        800,
        600,
        1,
      );
      expect(building?.command.renderScale).toBeCloseTo(0.9);
    }
    const recovered = orchestrator.tick(
      state,
      theme,
      makeTiming(6, 5.0, 500, true),
      false,
      800,
      600,
      1,
    );
    expect(recovered?.command.renderScale).toBeCloseTo(1.0);
  });
});

import type { ViewportState } from '../ui/stores/viewportStore';
import type { RenderState } from '../ui/stores/renderStore';
import type { RenderFrameDescriptor } from './RenderFrameDescriptor';
import { ProgressiveRenderScheduler } from './ProgressiveRenderScheduler';
import { AdaptiveDRSController } from './AdaptiveDRS';
import {
  DEFAULT_MAX_BUDGET,
  HARD_MAX_BUDGET,
  IterationBudgetController,
} from './IterationBudgetController';
import type { MathPassTiming } from './PassManager';
import { buildMathContext } from '../ui/stores/mathContextAdapter';
import { TelemetryRegistry, type TelemetryChannel } from './debug/TelemetryRegistry';
import {
  isPerturbationMathMode,
  isWaitingForInitialOrbit,
  resolveEffectiveMathMode,
} from './mathTier';

export class RenderOrchestrator {
  private scheduler = new ProgressiveRenderScheduler();
  private adrs = new AdaptiveDRSController();
  private budget = new IterationBudgetController(14);
  private wasInteracting = false;
  private lastTimingSampleId = 0;
  private lastDispatchedStepLimit = 0;
  private cyclePhaseOffset = 0;
  private wasColorCycling = false;
  private pendingFrozenPhase: number | null = null;

  private static normalizePhase(phase: number): number {
    return ((phase % 1.0) + 1.0) % 1.0;
  }

  private devChannels: {
    budget: TelemetryChannel;
    adrsScale: TelemetryChannel;
    adrsIter: TelemetryChannel;
    mathMode: TelemetryChannel;
  };

  constructor() {
    const reg = TelemetryRegistry.getInstance();
    this.devChannels = {
      budget: reg.register({
        id: 'engine.budget',
        label: 'Iteration Budget',
        group: 'FSM',
        type: 'analog',
        retention: 'latch',
        smoothingAlpha: 0.1,
      }),
      adrsScale: reg.register({
        id: 'engine.adrsScale',
        label: 'ADRS Scale',
        group: 'WebGPU',
        type: 'analog',
        retention: 'latch',
      }),
      adrsIter: reg.register({
        id: 'engine.adrsIter',
        label: 'ADRS Max Iter',
        group: 'WebGPU',
        type: 'analog',
        retention: 'latch',
      }),
      mathMode: reg.register({
        id: 'engine.math_mode',
        label: 'Compute Backend',
        group: 'Engine',
        type: 'enum',
        retention: 'latch',
        enumValues: {
          0: 'f32',
          1: 'double-single',
          2: 'perturbation-exp',
          3: 'perturbation-f32',
        },
      }),
    };
  }

  public getEffectiveColorPhase(
    theme: Pick<RenderState, 'colorPhase' | 'colorCycleEnabled'>,
  ): number {
    if (this.pendingFrozenPhase !== null) {
      return this.pendingFrozenPhase;
    }
    const basePhase = theme.colorPhase ?? 0;
    if (theme.colorCycleEnabled) {
      return RenderOrchestrator.normalizePhase(basePhase + this.cyclePhaseOffset);
    }
    return basePhase;
  }

  public consumePausedColorPhase(): number | null {
    const phase = this.pendingFrozenPhase;
    this.pendingFrozenPhase = null;
    return phase;
  }

  public tick(
    state: ViewportState,
    theme: RenderState,
    timing: MathPassTiming,
    isTargetMet: boolean,
    canvasWidth: number,
    canvasHeight: number,
    canvasSizeVersion: number,
    didLastFrameDispatch: boolean = true,
    dtMs: number = 0,
    cacheLayers: number = 1,
  ): RenderFrameDescriptor | null {
    const isInteracting = state.interactionState !== 'STATIC';
    const renderDpr = window.devicePixelRatio || 1;
    const hasFreshTiming = timing.sampleId !== this.lastTimingSampleId && timing.gpuMs > 0;
    if (hasFreshTiming) {
      this.lastTimingSampleId = timing.sampleId;
    }

    const effectiveMathMode = resolveEffectiveMathMode(state, theme);

    this.devChannels.mathMode.set(effectiveMathMode);

    const isPerturbMode = isPerturbationMathMode(effectiveMathMode);

    // Reset controllers on state transition
    // With BLA active (modes 2 & 3), slashing maxIter to 33% cuts below the escape floor and
    // causes solid-black panning while saving almost no GPU work; keep full paletteMaxIter
    // and let ADRS scale resolution instead.
    const targetIter = isPerturbMode
      ? state.paletteMaxIter
      : Math.max(150, Math.floor(state.paletteMaxIter * 0.33));

    if (!isInteracting && this.wasInteracting) {
      this.adrs.reset(targetIter);
      this.budget.reset();
    }
    this.wasInteracting = isInteracting;

    let snapshotRenderScale = 1.0;
    let interactMaxIterOverride: number | null = null;
    let stepLimit: number;
    const dynamicMaxBudget = Math.min(
      HARD_MAX_BUDGET,
      Math.max(DEFAULT_MAX_BUDGET, state.paletteMaxIter),
    );

    if (isInteracting) {
      const adrsState = this.adrs.update(timing.gpuMs, targetIter);
      snapshotRenderScale = adrsState.renderScale / renderDpr;
      interactMaxIterOverride = isPerturbMode ? state.paletteMaxIter : adrsState.effectiveMaxIter;

      // In perturbation mode, keep stepLimit aligned with computeMaxIter (paletteMaxIter)
      // so interactive single-pass frames (loadCheckpoint=false) never yield -2.0 solid black
      // below the escape floor; let ADRS shed load via renderScale instead.
      stepLimit = isPerturbMode ? state.paletteMaxIter : adrsState.effectiveMaxIter;

      this.devChannels.adrsScale.set(adrsState.renderScale);
      this.devChannels.adrsIter.set(interactMaxIterOverride);
      this.devChannels.budget.set(stepLimit);
    } else {
      stepLimit = hasFreshTiming
        ? this.budget.update(timing.gpuMs, timing.stepLimit, timing.isFirstSlice, dynamicMaxBudget)
        : this.budget.getBudget();

      this.devChannels.adrsScale.set(1.0);
      this.devChannels.adrsIter.set(0);
      this.devChannels.budget.set(stepLimit);
    }

    // Isolate context generation
    const context = buildMathContext(state, theme, interactMaxIterOverride, effectiveMathMode);

    if (isInteracting || !didLastFrameDispatch) {
      this.lastDispatchedStepLimit = 0;
    }

    // When the previous frame's dispatched stepLimit >= computeMaxIter, every pixel finished in a
    // single pass—no need to stall 1-2 frames waiting for async completionStagingBuffer.mapAsync()
    // during accumulation! Use lastDispatchedStepLimit (not the newly computed next-frame
    // stepLimit) so an upward budget ramp never falsely claims an under-budget pass finished.
    // Gate both isTargetMet and the single-pass shortcut on didLastFrameDispatch so we never
    // transition to ACCUMULATING if the previous frame skipped compute dispatch (e.g. while an
    // async pipeline was still compiling on initial load or a cold bookmark jump).
    const effectiveTargetMet =
      didLastFrameDispatch &&
      (isTargetMet || (!isInteracting && this.lastDispatchedStepLimit >= context.computeMaxIter));

    const clampedDt = Math.max(0, Math.min(Number.isFinite(dtMs) ? dtMs : 0, 100));
    const isCycling = Boolean(theme.colorCycleEnabled);
    const basePhase = theme.colorPhase ?? 0;
    const cycleSpeed = theme.colorCycleSpeed ?? 0;
    let colorPhaseOverride: number | undefined;
    let requestResolveForCycling = false;

    if (isCycling) {
      this.pendingFrozenPhase = null;
      this.cyclePhaseOffset = (this.cyclePhaseOffset + (clampedDt / 1000) * cycleSpeed) % 1.0;
      colorPhaseOverride = RenderOrchestrator.normalizePhase(basePhase + this.cyclePhaseOffset);
      requestResolveForCycling = true;
    } else if (this.wasColorCycling) {
      const frozenPhase = RenderOrchestrator.normalizePhase(basePhase + this.cyclePhaseOffset);
      this.pendingFrozenPhase = frozenPhase;
      this.cyclePhaseOffset = 0;
      colorPhaseOverride = frozenPhase;
      requestResolveForCycling = true;
    }
    this.wasColorCycling = isCycling;

    // When jumping to a deep-zoom location where perturbation is required and the Rust worker is
    // actively computing the initial reference orbit (hasDeepOrbit === false), wait briefly in
    // REBASING_WAIT rather than dispatching a multi-second throwaway DS pass. Once hasDeepOrbit
    // is true, never stall on worker busy — inline Zhuoran rebasing renders smoothly with panOffset.
    const waitingForInitialOrbit = isWaitingForInitialOrbit(state, theme);

    // Feed FSM
    const command = this.scheduler.update(
      context,
      isInteracting,
      waitingForInitialOrbit,
      canvasSizeVersion,
      theme.themeVersion,
      snapshotRenderScale,
      canvasWidth,
      canvasHeight,
      stepLimit,
      effectiveTargetMet,
      didLastFrameDispatch,
      requestResolveForCycling,
      theme.aaSamples ?? 16,
      clampedDt,
      cacheLayers,
    );

    if (!command) {
      this.lastDispatchedStepLimit = 0;
      return null;
    }

    if (colorPhaseOverride !== undefined) {
      command.colorPhaseOverride = colorPhaseOverride;
    }

    // Prevent tail-slice budget inflation (or a prior lightweight bookmark) from slamming
    // a fresh 100%-active-pixel slice 0 with an oversized stepLimit.
    if (!isInteracting && !command.resolveOnly) {
      if (!command.loadCheckpoint) {
        this.budget.reset();
        command.stepLimit = this.budget.getBudget();
        this.devChannels.budget.set(command.stepLimit);
      } else if (command.clearCheckpoint) {
        command.stepLimit = this.budget.onNewSample(dynamicMaxBudget);
        this.devChannels.budget.set(command.stepLimit);
      }
      this.lastDispatchedStepLimit = command.stepLimit;
    } else {
      this.lastDispatchedStepLimit = 0;
    }

    return {
      context,
      command,
      theme,
    };
  }
}

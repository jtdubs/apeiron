import type { ViewportState } from '../ui/stores/viewportStore';
import type { RenderState } from '../ui/stores/renderStore';
import type { RenderFrameDescriptor } from './RenderFrameDescriptor';
import { ProgressiveRenderScheduler } from './ProgressiveRenderScheduler';
import { AdaptiveDRSController } from './AdaptiveDRS';
import { IterationBudgetController } from './IterationBudgetController';
import { buildMathContext } from '../ui/stores/mathContextAdapter';
import { TelemetryRegistry, type TelemetryChannel } from './debug/TelemetryRegistry';
import { isPerturbationMathMode, resolveEffectiveMathMode } from './mathTier';

export class RenderOrchestrator {
  private scheduler = new ProgressiveRenderScheduler();
  private adrs = new AdaptiveDRSController();
  private budget = new IterationBudgetController(14);
  private wasInteracting = false;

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

  public tick(
    state: ViewportState,
    theme: RenderState,
    gpuMs: number,
    isTargetMet: boolean,
    canvasWidth: number,
    canvasHeight: number,
    canvasSizeVersion: number,
    didLastFrameDispatch: boolean = true,
  ): RenderFrameDescriptor | null {
    const isInteracting = state.interactionState !== 'STATIC';
    const renderDpr = window.devicePixelRatio || 1;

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
    let stepLimit = 1000;

    if (isInteracting) {
      const adrsState = this.adrs.update(gpuMs, targetIter);
      snapshotRenderScale = adrsState.renderScale / renderDpr;
      interactMaxIterOverride = isPerturbMode ? state.paletteMaxIter : adrsState.effectiveMaxIter;

      stepLimit = isPerturbMode
        ? Math.max(adrsState.effectiveMaxIter, 500)
        : adrsState.effectiveMaxIter;

      this.devChannels.adrsScale.set(adrsState.renderScale);
      this.devChannels.adrsIter.set(interactMaxIterOverride);
      this.devChannels.budget.set(stepLimit);
    } else {
      stepLimit = this.budget.update(Math.max(1, gpuMs));

      this.devChannels.adrsScale.set(1.0);
      this.devChannels.adrsIter.set(0);
      this.devChannels.budget.set(stepLimit);
    }

    // Isolate context generation
    const context = buildMathContext(state, theme, interactMaxIterOverride, effectiveMathMode);

    // When stepLimit >= computeMaxIter, every pixel finishes in a single pass—no need to stall
    // 1-2 frames waiting for async completionStagingBuffer.mapAsync() during accumulation!
    // Gate on didLastFrameDispatch so we never transition to ACCUMULATING if the previous frame
    // skipped compute dispatch (e.g. while an async pipeline was still compiling on initial load).
    const effectiveTargetMet =
      isTargetMet ||
      (!isInteracting && didLastFrameDispatch && stepLimit >= context.computeMaxIter);

    // Feed FSM (never stall on worker busy — inline Zhuoran rebasing renders smoothly with panOffset)
    const command = this.scheduler.update(
      context,
      isInteracting,
      false,
      canvasSizeVersion,
      theme.themeVersion,
      snapshotRenderScale,
      canvasWidth,
      canvasHeight,
      stepLimit,
      effectiveTargetMet,
    );

    if (!command) {
      return null;
    }

    return {
      context,
      command,
      theme,
    };
  }
}

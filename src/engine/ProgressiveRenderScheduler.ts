import type { MathContext, ExecutionCommand } from './RenderFrameDescriptor';
import { TelemetryRegistry, type TelemetryChannel } from './debug/TelemetryRegistry';
import { FLOAT_EXP_ZERO, floatExpEquals, floatExpFromNumber } from '../util/floatExp';

export const THEME_SETTLE_DEBOUNCE_MS = 180;

export function contextsEqual(a: MathContext, b: MathContext): boolean {
  const aZoomExp = a.zoomExp ?? floatExpFromNumber(a.zoom);
  const bZoomExp = b.zoomExp ?? floatExpFromNumber(b.zoom);
  const aPanX = a.panOffsetX ?? FLOAT_EXP_ZERO;
  const bPanX = b.panOffsetX ?? FLOAT_EXP_ZERO;
  const aPanY = a.panOffsetY ?? FLOAT_EXP_ZERO;
  const bPanY = b.panOffsetY ?? FLOAT_EXP_ZERO;
  return (
    a.zr === b.zr &&
    a.zi === b.zi &&
    a.cr === b.cr &&
    a.ci === b.ci &&
    a.zoom === b.zoom &&
    floatExpEquals(aZoomExp, bZoomExp) &&
    floatExpEquals(aPanX, bPanX) &&
    floatExpEquals(aPanY, bPanY) &&
    (a.orbitVersion ?? 0) === (b.orbitVersion ?? 0) &&
    a.effectiveMathMode === b.effectiveMathMode &&
    (a.computeColoringMode ?? 0) === (b.computeColoringMode ?? 0) &&
    a.computeMaxIter === b.computeMaxIter &&
    a.paletteMaxIter === b.paletteMaxIter &&
    a.exponent === b.exponent &&
    a.sliceAngle === b.sliceAngle &&
    a.skipIter === b.skipIter &&
    a.debugViewMode === b.debugViewMode
  );
}

interface SchedulerSnapshot {
  accumulationCount: number;
  isDeepening: boolean;
  isFirstSlice: boolean;
  isSettled: boolean;
  isThemePreview: boolean;
  themeSettleMs: number;
  wasColorCycling: boolean;
  cycleJitterX: number;
  cycleJitterY: number;
  lastContext: MathContext | null;
  lastCanvasSizeVersion: number;
  lastThemeVersion: number;
  lastRenderScale: number;
}

export class ProgressiveRenderScheduler {
  private accumulationCount = 0;
  private isDeepening = true;
  private isFirstSlice = true;
  private isSettled = false;
  private isThemePreview = false;
  private themeSettleMs = 0;
  private wasColorCycling = false;
  private cycleJitterX = 0;
  private cycleJitterY = 0;
  private pendingRollback: SchedulerSnapshot | null = null;

  private channels: {
    mode: TelemetryChannel;
    renderscale: TelemetryChannel;
    saSkip: TelemetryChannel;
    zoom: TelemetryChannel;
    computeMaxIter: TelemetryChannel;
    exponent: TelemetryChannel;
    sliceAngle: TelemetryChannel;
    zr: TelemetryChannel;
    zi: TelemetryChannel;
    cr: TelemetryChannel;
    ci: TelemetryChannel;
    stepLimit: TelemetryChannel;
    loadCheckpoint: TelemetryChannel;
    clearCheckpoint: TelemetryChannel;
    jitterX: TelemetryChannel;
    jitterY: TelemetryChannel;
  };

  private lastContext: MathContext | null = null;
  private lastCanvasSizeVersion = -1;
  private lastThemeVersion = -1;
  private lastRenderScale = 1.0;

  constructor() {
    const reg = TelemetryRegistry.getInstance();
    this.channels = {
      mode: reg.register({
        id: 'engine.fsm',
        label: 'FSM Mode',
        group: 'FSM',
        type: 'enum',
        retention: 'latch',
        enumValues: { 0: 'INTERACT', 1: 'DEEPENING', 2: 'ACCUM', 3: 'IDLE', 4: 'REBASING_WAIT' },
      }),
      renderscale: reg.register({
        id: 'engine.renderscale',
        label: 'Canvas Res Scale',
        group: 'System',
        type: 'analog',
        retention: 'latch',
      }),
      saSkip: reg.register({
        id: 'engine.fsm.saSkip',
        label: 'SA Skip Depth',
        group: 'FSM',
        type: 'analog',
        retention: 'latch',
      }),

      zoom: reg.register({
        id: 'math.zoom',
        label: 'Zoom Level',
        group: 'Math',
        type: 'analog',
        retention: 'latch',
      }),
      computeMaxIter: reg.register({
        id: 'math.computeMaxIter',
        label: 'Requested Max Iter',
        group: 'Math',
        type: 'analog',
        retention: 'latch',
      }),
      exponent: reg.register({
        id: 'math.exponent',
        label: 'Exponent',
        group: 'Math',
        type: 'analog',
        retention: 'latch',
      }),
      sliceAngle: reg.register({
        id: 'math.sliceAngle',
        label: 'Slice Angle',
        group: 'Math',
        type: 'analog',
        retention: 'latch',
      }),
      zr: reg.register({
        id: 'math.zr',
        label: 'Z_Real',
        group: 'Math',
        type: 'analog',
        retention: 'latch',
      }),
      zi: reg.register({
        id: 'math.zi',
        label: 'Z_Imag',
        group: 'Math',
        type: 'analog',
        retention: 'latch',
      }),
      cr: reg.register({
        id: 'math.cr',
        label: 'C_Real',
        group: 'Math',
        type: 'analog',
        retention: 'latch',
      }),
      ci: reg.register({
        id: 'math.ci',
        label: 'C_Imag',
        group: 'Math',
        type: 'analog',
        retention: 'latch',
      }),

      stepLimit: reg.register({
        id: 'cmd.stepLimit',
        label: 'Step Limit',
        group: 'Execution',
        type: 'analog',
        retention: 'lapse',
      }),
      loadCheckpoint: reg.register({
        id: 'cmd.loadCheckpoint',
        label: 'Load Checkpoint',
        group: 'Execution',
        type: 'digital',
        retention: 'lapse',
      }),
      clearCheckpoint: reg.register({
        id: 'cmd.clearCheckpoint',
        label: 'Clear Checkpoint',
        group: 'Execution',
        type: 'digital',
        retention: 'lapse',
      }),
      jitterX: reg.register({
        id: 'cmd.jitterX',
        label: 'Jitter X',
        group: 'Execution',
        type: 'analog',
        retention: 'lapse',
      }),
      jitterY: reg.register({
        id: 'cmd.jitterY',
        label: 'Jitter Y',
        group: 'Execution',
        type: 'analog',
        retention: 'lapse',
      }),
    };
  }

  public getAccumulationCount(): number {
    return this.accumulationCount;
  }

  public getIsDeepening(): boolean {
    return this.isDeepening;
  }

  private computeR2Jitter(sampleIndex: number, canvasWidth: number, canvasHeight: number): void {
    // R2 low-discrepancy quasi-random sub-pixel sequence (faster, cleaner convergence than Math.random)
    const rx = ((sampleIndex * 0.7548776662466927) % 1.0) - 0.5;
    const ry = ((sampleIndex * 0.5698402909980532) % 1.0) - 0.5;
    this.cycleJitterX = rx * (2.0 / canvasWidth);
    this.cycleJitterY = ry * (2.0 / canvasHeight);
  }

  private emitComputeCommand(
    context: MathContext,
    isInteracting: boolean,
    canvasSizeVersion: number,
    themeVersion: number,
    snapshotRenderScale: number,
    command: ExecutionCommand,
    preState: SchedulerSnapshot,
  ): ExecutionCommand {
    this.lastContext = context;
    this.lastCanvasSizeVersion = canvasSizeVersion;
    this.lastThemeVersion = themeVersion;
    this.lastRenderScale = snapshotRenderScale;

    const mode = this.getPipelineMode(isInteracting, false);
    const modeVal = mode === 'INTERACT' ? 0 : mode === 'DEEPENING' ? 1 : 2;

    this.channels.mode.set(modeVal);
    this.channels.renderscale.set(snapshotRenderScale);
    this.channels.saSkip.set(context.skipIter);

    this.channels.zoom.set(context.zoom);
    this.channels.computeMaxIter.set(context.computeMaxIter);
    this.channels.exponent.set(context.exponent);
    this.channels.sliceAngle.set(context.sliceAngle);
    this.channels.zr.set(context.zr);
    this.channels.zi.set(context.zi);
    this.channels.cr.set(context.cr);
    this.channels.ci.set(context.ci);

    this.channels.stepLimit.set(command.stepLimit);
    this.channels.loadCheckpoint.set(command.loadCheckpoint ? 1 : 0);
    this.channels.clearCheckpoint.set(command.clearCheckpoint ? 1 : 0);
    this.channels.jitterX.set(command.jitterX);
    this.channels.jitterY.set(command.jitterY);

    this.isFirstSlice = false;
    this.pendingRollback = preState;

    return command;
  }

  public update(
    context: MathContext,
    isInteracting: boolean,
    isWorkerBusy: boolean,
    canvasSizeVersion: number,
    themeVersion: number,
    snapshotRenderScale: number,
    canvasWidth: number,
    canvasHeight: number,
    stepLimit: number,
    isTargetMet: boolean,
    didLastFrameDispatch: boolean = true,
    isColorCycling: boolean = false,
    aaSamples: number = 16,
    dtMs: number = 0,
  ): ExecutionCommand | null {
    // If the previous compute command was skipped by PassManager (e.g. cold async pipeline
    // still compiling), roll back the uncommitted transition so the next frame replays the
    // exact fresh slice (loadCheckpoint=false) rather than resuming from a stale checkpointBuffer
    // belonging to the previous math mode or bookmark.
    if (!didLastFrameDispatch && this.pendingRollback) {
      this.accumulationCount = this.pendingRollback.accumulationCount;
      this.isDeepening = this.pendingRollback.isDeepening;
      this.isFirstSlice = this.pendingRollback.isFirstSlice;
      this.isSettled = this.pendingRollback.isSettled;
      this.isThemePreview = this.pendingRollback.isThemePreview;
      this.themeSettleMs = this.pendingRollback.themeSettleMs;
      this.wasColorCycling = this.pendingRollback.wasColorCycling;
      this.cycleJitterX = this.pendingRollback.cycleJitterX;
      this.cycleJitterY = this.pendingRollback.cycleJitterY;
      this.lastContext = this.pendingRollback.lastContext;
      this.lastCanvasSizeVersion = this.pendingRollback.lastCanvasSizeVersion;
      this.lastThemeVersion = this.pendingRollback.lastThemeVersion;
      this.lastRenderScale = this.pendingRollback.lastRenderScale;
    } else if (didLastFrameDispatch) {
      this.pendingRollback = null;
    }

    const preState: SchedulerSnapshot = {
      accumulationCount: this.accumulationCount,
      isDeepening: this.isDeepening,
      isFirstSlice: this.isFirstSlice,
      isSettled: this.isSettled,
      isThemePreview: this.isThemePreview,
      themeSettleMs: this.themeSettleMs,
      wasColorCycling: this.wasColorCycling,
      cycleJitterX: this.cycleJitterX,
      cycleJitterY: this.cycleJitterY,
      lastContext: this.lastContext,
      lastCanvasSizeVersion: this.lastCanvasSizeVersion,
      lastThemeVersion: this.lastThemeVersion,
      lastRenderScale: this.lastRenderScale,
    };

    const effectiveAaSamples = Math.max(1, Math.floor(aaSamples));
    const isDebugView = context.debugViewMode > 0.5;
    const safeDtMs = Math.max(0, Number.isFinite(dtMs) ? dtMs : 0);

    let invalidated = false;
    if (!this.lastContext) {
      invalidated = true;
    } else if (!contextsEqual(this.lastContext, context)) {
      invalidated = true;
    } else if (this.lastCanvasSizeVersion !== canvasSizeVersion) {
      invalidated = true;
    } else if (this.lastRenderScale !== snapshotRenderScale) {
      invalidated = true;
    }

    const themeChanged = this.lastThemeVersion !== themeVersion;

    // ── 1. Invalidated or Interactive (Sample 0 / Direct g_buffer_0) ─────────
    if (invalidated || isInteracting) {
      this.accumulationCount = 0;
      this.isDeepening = true;
      this.isFirstSlice = true;
      this.isSettled = false;
      this.isThemePreview = false;
      this.themeSettleMs = 0;
      this.wasColorCycling = isColorCycling;
      this.cycleJitterX = 0;
      this.cycleJitterY = 0;

      if (this.getPipelineMode(isInteracting, isWorkerBusy) === 'REBASING_WAIT') {
        this.channels.mode.set(4);
        return null;
      }

      return this.emitComputeCommand(
        context,
        isInteracting,
        canvasSizeVersion,
        themeVersion,
        snapshotRenderScale,
        {
          renderScale: snapshotRenderScale,
          stepLimit,
          loadCheckpoint: false,
          clearCheckpoint: false,
          jitterX: 0,
          jitterY: 0,
          writeToScratch: false,
          commitAccumSample: false,
          commitFromScratch: false,
          clearAccum: false,
          presentAccum: false,
          skipHistogramDispatch: false,
        },
        preState,
      );
    }

    // ── 2. DEEPENING (Sample 0 in g_buffer_0) ────────────────────────────────
    if (this.isDeepening) {
      if (!isTargetMet) {
        if (this.getPipelineMode(false, isWorkerBusy) === 'REBASING_WAIT') {
          this.channels.mode.set(4);
          return null;
        }
        this.wasColorCycling = isColorCycling;
        return this.emitComputeCommand(
          context,
          false,
          canvasSizeVersion,
          themeVersion,
          snapshotRenderScale,
          {
            renderScale: snapshotRenderScale,
            stepLimit,
            loadCheckpoint: true,
            clearCheckpoint: false,
            jitterX: 0,
            jitterY: 0,
            writeToScratch: false,
            commitAccumSample: false,
            commitFromScratch: false,
            clearAccum: false,
            presentAccum: false,
            skipHistogramDispatch: false,
          },
          preState,
        );
      }

      // Sample 0 just completed in g_buffer_0.
      this.isDeepening = false;
      this.lastContext = context;
      this.lastCanvasSizeVersion = canvasSizeVersion;
      this.lastThemeVersion = themeVersion;
      this.lastRenderScale = snapshotRenderScale;

      if (isDebugView) {
        this.accumulationCount = effectiveAaSamples;
        this.isSettled = true;
        this.isThemePreview = false;
        this.themeSettleMs = 0;
        this.wasColorCycling = isColorCycling;
        this.channels.mode.set(3);
        return null;
      }

      if (isColorCycling) {
        this.accumulationCount = 0;
        this.isSettled = false;
        this.isThemePreview = true;
        this.themeSettleMs = THEME_SETTLE_DEBOUNCE_MS;
        this.wasColorCycling = true;
        this.channels.mode.set(3);
        return {
          renderScale: this.lastRenderScale,
          stepLimit: 0,
          loadCheckpoint: true,
          clearCheckpoint: false,
          jitterX: 0,
          jitterY: 0,
          resolveOnly: true,
          writeToScratch: false,
          commitAccumSample: false,
          commitFromScratch: false,
          clearAccum: false,
          presentAccum: false,
          skipHistogramDispatch: false,
        };
      }

      if (effectiveAaSamples <= 1) {
        this.accumulationCount = 1;
        this.isSettled = true;
        this.isThemePreview = false;
        this.themeSettleMs = 0;
        this.wasColorCycling = false;
        this.channels.mode.set(3);
        return {
          renderScale: this.lastRenderScale,
          stepLimit: 0,
          loadCheckpoint: true,
          clearCheckpoint: false,
          jitterX: 0,
          jitterY: 0,
          resolveOnly: true,
          writeToScratch: false,
          commitAccumSample: true,
          commitFromScratch: false,
          clearAccum: true,
          presentAccum: true,
          skipHistogramDispatch: false,
        };
      }

      if (this.getPipelineMode(false, isWorkerBusy) === 'REBASING_WAIT') {
        this.isDeepening = true;
        this.channels.mode.set(4);
        return null;
      }

      // Commit Sample 0 from g_buffer_0 into accum_color and start Sample 1 in g_buffer_scratch.
      this.accumulationCount = 1;
      this.isSettled = false;
      this.isThemePreview = false;
      this.themeSettleMs = 0;
      this.isFirstSlice = true;
      this.wasColorCycling = false;
      this.computeR2Jitter(1, canvasWidth, canvasHeight);

      return this.emitComputeCommand(
        context,
        false,
        canvasSizeVersion,
        themeVersion,
        snapshotRenderScale,
        {
          renderScale: snapshotRenderScale,
          stepLimit,
          loadCheckpoint: true,
          clearCheckpoint: true,
          jitterX: this.cycleJitterX,
          jitterY: this.cycleJitterY,
          writeToScratch: true,
          commitAccumSample: true,
          commitFromScratch: false,
          clearAccum: true,
          presentAccum: true,
          skipHistogramDispatch: false,
        },
        preState,
      );
    }

    // ── 3. Sample 0 is complete: Debug View bypass ───────────────────────────
    if (isDebugView) {
      this.channels.mode.set(3);
      if (themeChanged || isColorCycling) {
        this.lastThemeVersion = themeVersion;
        return {
          renderScale: this.lastRenderScale,
          stepLimit: 0,
          loadCheckpoint: true,
          clearCheckpoint: false,
          jitterX: 0,
          jitterY: 0,
          resolveOnly: true,
          writeToScratch: false,
          commitAccumSample: false,
          commitFromScratch: false,
          clearAccum: false,
          presentAccum: false,
          skipHistogramDispatch: false,
        };
      }
      return null;
    }

    // ── 4. Instant 60fps Theme Scrubbing & Color Cycling (g_buffer_0 preview) ─
    if (themeChanged || isColorCycling) {
      this.lastThemeVersion = themeVersion;
      this.isThemePreview = true;
      this.themeSettleMs = THEME_SETTLE_DEBOUNCE_MS;
      this.wasColorCycling = isColorCycling;
      this.channels.mode.set(3);
      return {
        renderScale: this.lastRenderScale,
        stepLimit: 0,
        loadCheckpoint: true,
        clearCheckpoint: false,
        jitterX: 0,
        jitterY: 0,
        resolveOnly: true,
        writeToScratch: false,
        commitAccumSample: false,
        commitFromScratch: false,
        clearAccum: false,
        presentAccum: false,
        skipHistogramDispatch: false,
      };
    }

    if (this.wasColorCycling) {
      this.wasColorCycling = false;
      this.isThemePreview = true;
      this.themeSettleMs = THEME_SETTLE_DEBOUNCE_MS;
    }

    if (this.isThemePreview) {
      this.themeSettleMs = Math.max(0, this.themeSettleMs - safeDtMs);
      if (this.themeSettleMs > 0) {
        this.channels.mode.set(3);
        return null;
      }

      // Settle debounce expired: re-commit Sample 0 from g_buffer_0 without recomputing Sample 0.
      if (effectiveAaSamples <= 1) {
        this.isThemePreview = false;
        this.isSettled = true;
        this.accumulationCount = 1;
        this.channels.mode.set(3);
        return {
          renderScale: this.lastRenderScale,
          stepLimit: 0,
          loadCheckpoint: true,
          clearCheckpoint: false,
          jitterX: 0,
          jitterY: 0,
          resolveOnly: true,
          writeToScratch: false,
          commitAccumSample: true,
          commitFromScratch: false,
          clearAccum: true,
          presentAccum: true,
          skipHistogramDispatch: false,
        };
      }

      if (this.getPipelineMode(false, isWorkerBusy) === 'REBASING_WAIT') {
        this.channels.mode.set(4);
        return null;
      }

      this.isThemePreview = false;
      this.isSettled = false;
      this.accumulationCount = 1;
      this.isFirstSlice = true;
      this.computeR2Jitter(1, canvasWidth, canvasHeight);

      return this.emitComputeCommand(
        context,
        false,
        canvasSizeVersion,
        themeVersion,
        snapshotRenderScale,
        {
          renderScale: snapshotRenderScale,
          stepLimit,
          loadCheckpoint: true,
          clearCheckpoint: true,
          jitterX: this.cycleJitterX,
          jitterY: this.cycleJitterY,
          writeToScratch: true,
          commitAccumSample: true,
          commitFromScratch: false,
          clearAccum: true,
          presentAccum: true,
          skipHistogramDispatch: false,
        },
        preState,
      );
    }

    // ── 5. Settled / AA Cap Reached (IDLE) ───────────────────────────────────
    if (this.accumulationCount >= effectiveAaSamples) {
      this.isSettled = true;
      this.channels.mode.set(3);
      return null;
    }

    // ── 6. Resuming from IDLE after aaSamples was increased ──────────────────
    if (this.isSettled) {
      if (this.getPipelineMode(false, isWorkerBusy) === 'REBASING_WAIT') {
        this.channels.mode.set(4);
        return null;
      }
      this.isSettled = false;
      this.isFirstSlice = true;
      this.computeR2Jitter(this.accumulationCount, canvasWidth, canvasHeight);

      return this.emitComputeCommand(
        context,
        false,
        canvasSizeVersion,
        themeVersion,
        snapshotRenderScale,
        {
          renderScale: snapshotRenderScale,
          stepLimit,
          loadCheckpoint: true,
          clearCheckpoint: true,
          jitterX: this.cycleJitterX,
          jitterY: this.cycleJitterY,
          writeToScratch: true,
          commitAccumSample: false,
          commitFromScratch: false,
          clearAccum: false,
          presentAccum: true,
          skipHistogramDispatch: true,
        },
        preState,
      );
    }

    // ── 7. ACCUMULATING (Samples 1..aaSamples-1 in g_buffer_scratch) ─────────
    if (isTargetMet) {
      const nextCount = this.accumulationCount + 1;
      if (nextCount >= effectiveAaSamples) {
        // Final sample completed in g_buffer_scratch: emit final resolveOnly commit and settle.
        this.accumulationCount = nextCount;
        this.isSettled = true;
        this.isFirstSlice = false;
        this.channels.mode.set(3);
        return {
          renderScale: this.lastRenderScale,
          stepLimit: 0,
          loadCheckpoint: true,
          clearCheckpoint: false,
          jitterX: 0,
          jitterY: 0,
          resolveOnly: true,
          writeToScratch: false,
          commitAccumSample: true,
          commitFromScratch: true,
          clearAccum: false,
          presentAccum: true,
          skipHistogramDispatch: true,
        };
      }

      if (this.getPipelineMode(false, isWorkerBusy) === 'REBASING_WAIT') {
        this.channels.mode.set(4);
        return null;
      }

      // Commit completed sample from g_buffer_scratch and start computing next sample.
      this.accumulationCount = nextCount;
      this.isFirstSlice = true;
      this.computeR2Jitter(this.accumulationCount, canvasWidth, canvasHeight);

      return this.emitComputeCommand(
        context,
        false,
        canvasSizeVersion,
        themeVersion,
        snapshotRenderScale,
        {
          renderScale: snapshotRenderScale,
          stepLimit,
          loadCheckpoint: true,
          clearCheckpoint: true,
          jitterX: this.cycleJitterX,
          jitterY: this.cycleJitterY,
          writeToScratch: true,
          commitAccumSample: true,
          commitFromScratch: true,
          clearAccum: false,
          presentAccum: true,
          skipHistogramDispatch: true,
        },
        preState,
      );
    }

    // Mid-deepening continuation slice of current sample in g_buffer_scratch:
    // keep presenting accum_color for zero flicker.
    if (this.getPipelineMode(false, isWorkerBusy) === 'REBASING_WAIT') {
      this.channels.mode.set(4);
      return null;
    }

    return this.emitComputeCommand(
      context,
      false,
      canvasSizeVersion,
      themeVersion,
      snapshotRenderScale,
      {
        renderScale: snapshotRenderScale,
        stepLimit,
        loadCheckpoint: true,
        clearCheckpoint: false,
        jitterX: this.cycleJitterX,
        jitterY: this.cycleJitterY,
        writeToScratch: true,
        commitAccumSample: false,
        commitFromScratch: false,
        clearAccum: false,
        presentAccum: true,
        skipHistogramDispatch: true,
      },
      preState,
    );
  }

  public getPipelineMode(
    isInteracting: boolean,
    isWorkerBusy: boolean,
  ): 'INTERACT' | 'ACCUMULATING' | 'DEEPENING' | 'REBASING_WAIT' {
    if (isInteracting) return 'INTERACT';
    if (isWorkerBusy) return 'REBASING_WAIT';
    if (this.isDeepening) return 'DEEPENING';
    return 'ACCUMULATING';
  }
}

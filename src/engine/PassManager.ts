import type { RenderFrameDescriptor } from './RenderFrameDescriptor';
import { FLOAT_EXP_ZERO, floatExpFromNumber } from '../util/floatExp';
import {
  BLA_OFFSETS_WORDS,
  CameraParams_SIZE,
  CameraScaleParams_SIZE,
  CheckpointState_SIZE,
  COMPLEX_EXP_WORDS,
  DEEP_BLA_NODE_WORDS,
  HISTOGRAM_ATOMIC_HEADER_WORDS,
  HISTOGRAM_BINS,
  HistogramHeader_SIZE,
  HistogramParams_SIZE,
  MAX_BLA_LEVELS,
  packCameraParams,
  packCameraScaleParams,
  packHistogramParams,
  packResolveUniforms,
  ResolveUniforms_SIZE,
  ResolveUniforms_BYTE_OFFSET_COLOR_PHASE,
  ResolveUniforms_BYTE_OFFSET_MAX_ITER,
  ResolveUniforms_BYTE_OFFSET_PALETTE_MAX_ITER,
} from './generated/MemoryLayout';

// ─── AccumulationPass ────────────────────────────────────────────────────────

export interface SharedAccumulationPipelines {
  mathModule: GPUShaderModule;
  pipelineCache: Map<string, GPUComputePipeline | Promise<GPUComputePipeline>>;
}

export class AccumulationPass {
  private device: GPUDevice;
  private mathModule: GPUShaderModule;
  private pipelineCache: Map<string, GPUComputePipeline | Promise<GPUComputePipeline>>;
  public uniformsBuffer: GPUBuffer;
  constructor(device: GPUDevice, mathShaderCode: string, shared?: SharedAccumulationPipelines) {
    this.device = device;
    this.mathModule = shared?.mathModule ?? device.createShaderModule({ code: mathShaderCode });
    this.pipelineCache = shared?.pipelineCache ?? new Map();

    this.uniformsBuffer = device.createBuffer({
      size: CameraParams_SIZE * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
  }

  public getSharedPipelines(): SharedAccumulationPipelines {
    return {
      mathModule: this.mathModule,
      pipelineCache: this.pipelineCache,
    };
  }

  public initBackgroundCache() {
    for (let exp = 0; exp <= 2; exp++) {
      for (const pert of [0.0, 1.0]) {
        for (const col of [0.0, 1.0]) {
          this.getPipeline(exp, pert, col);
        }
      }
    }
    // Precompile deep-zoom perturbation modes (2 = ComplexExp, 3 = Native F32) for quadratic (exp = 1).
    for (const pert of [2.0, 3.0]) {
      for (const col of [0.0, 1.0]) {
        this.getPipeline(1.0, pert, col);
      }
    }
  }

  public getPipeline(
    exponentBranchMode: number,
    mathComputeMode: number,
    coloringMode: number,
  ): GPUComputePipeline | null {
    const key = `${exponentBranchMode}_${mathComputeMode}_${coloringMode}`;
    const cached = this.pipelineCache.get(key);

    if (cached) {
      if (cached instanceof Promise) return null;
      return cached;
    }

    const promise = this.device
      .createComputePipelineAsync({
        layout: 'auto',
        compute: {
          module: this.mathModule,
          entryPoint: 'main_compute',
          constants: {
            0: exponentBranchMode,
            1: mathComputeMode,
            2: coloringMode,
          },
        },
      })
      .then((pipeline) => {
        this.pipelineCache.set(key, pipeline);
        return pipeline;
      })
      .catch((err) => {
        console.error('Pipeline compilation failed:', err);
        this.pipelineCache.delete(key);
        throw err;
      });

    this.pipelineCache.set(key, promise);
    return null;
  }

  public async ensurePipeline(
    exponentBranchMode: number,
    mathComputeMode: number,
    coloringMode: number,
  ): Promise<GPUComputePipeline> {
    const key = `${exponentBranchMode}_${mathComputeMode}_${coloringMode}`;
    this.getPipeline(exponentBranchMode, mathComputeMode, coloringMode);
    const entry = this.pipelineCache.get(key);
    if (!entry) {
      throw new Error(`Failed to initiate pipeline compilation for ${key}`);
    }
    return entry instanceof Promise ? await entry : entry;
  }

  public getBindGroup(
    pipeline: GPUComputePipeline,
    checkpointBuffer: GPUBuffer,
    completionFlagBuffer: GPUBuffer,
    targetView: GPUTextureView,
    primaryOrbitBuffer: GPUBuffer,
    criticalOrbitBuffer: GPUBuffer,
    primaryBlaBuffer: GPUBuffer,
    criticalBlaBuffer: GPUBuffer,
    blaOffsetsBuffer: GPUBuffer,
  ): GPUBindGroup {
    return this.device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniformsBuffer } },
        { binding: 5, resource: { buffer: checkpointBuffer } },
        { binding: 6, resource: { buffer: completionFlagBuffer } },
        { binding: 7, resource: targetView },
        { binding: 8, resource: { buffer: primaryOrbitBuffer } },
        { binding: 9, resource: { buffer: criticalOrbitBuffer } },
        { binding: 10, resource: { buffer: primaryBlaBuffer } },
        { binding: 11, resource: { buffer: criticalBlaBuffer } },
        { binding: 12, resource: { buffer: blaOffsetsBuffer } },
      ],
    });
  }

  public execute(
    commandEncoder: GPUCommandEncoder,
    pipeline: GPUComputePipeline,
    bindGroup: GPUBindGroup,
    renderWidth: number,
    renderHeight: number,
    queryActive?: boolean,
    querySet?: GPUQuerySet | null,
  ) {
    const mathPass = commandEncoder.beginComputePass({
      ...(queryActive && querySet
        ? {
            timestampWrites: {
              querySet: querySet,
              beginningOfPassWriteIndex: 0,
              endOfPassWriteIndex: 1,
            },
          }
        : {}),
    });
    mathPass.setPipeline(pipeline);
    mathPass.setBindGroup(0, bindGroup);
    mathPass.dispatchWorkgroups(Math.ceil(renderWidth / 8), Math.ceil(renderHeight / 8));
    mathPass.end();
  }
}

// ─── HistogramPass ───────────────────────────────────────────────────────────

export class HistogramPass {
  private device: GPUDevice;
  private bindGroupLayout: GPUBindGroupLayout;
  private clearPipeline: GPUComputePipeline;
  private minmaxPipeline: GPUComputePipeline;
  private binPipeline: GPUComputePipeline;
  private cdfPipeline: GPUComputePipeline;

  public paramsBuffer: GPUBuffer;
  public atomicBuffer: GPUBuffer;
  public cdfBuffer: GPUBuffer;

  constructor(device: GPUDevice, histogramShaderCode: string) {
    this.device = device;
    const module = device.createShaderModule({ code: histogramShaderCode });

    this.bindGroupLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        {
          binding: 1,
          visibility: GPUShaderStage.COMPUTE,
          texture: { sampleType: 'unfilterable-float' },
        },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });

    const pipelineLayout = device.createPipelineLayout({
      bindGroupLayouts: [this.bindGroupLayout],
    });

    this.clearPipeline = device.createComputePipeline({
      layout: pipelineLayout,
      compute: { module, entryPoint: 'histogram_clear' },
    });
    this.minmaxPipeline = device.createComputePipeline({
      layout: pipelineLayout,
      compute: { module, entryPoint: 'histogram_minmax' },
    });
    this.binPipeline = device.createComputePipeline({
      layout: pipelineLayout,
      compute: { module, entryPoint: 'histogram_bin' },
    });
    this.cdfPipeline = device.createComputePipeline({
      layout: pipelineLayout,
      compute: { module, entryPoint: 'histogram_cdf' },
    });

    this.paramsBuffer = device.createBuffer({
      size: HistogramParams_SIZE * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const atomicWords = HISTOGRAM_ATOMIC_HEADER_WORDS + HISTOGRAM_BINS;
    this.atomicBuffer = device.createBuffer({
      size: atomicWords * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });

    const cdfWords = HistogramHeader_SIZE + HISTOGRAM_BINS;
    this.cdfBuffer = device.createBuffer({
      size: cdfWords * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });

    // Zero-initialize CDF/header buffer so the async-pipeline fallback path never reads uninitialized memory.
    device.queue.writeBuffer(this.cdfBuffer, 0, new Uint32Array(cdfWords));
  }

  public execute(
    commandEncoder: GPUCommandEncoder,
    gBufferView: GPUTextureView,
    drsWidth: number,
    drsHeight: number,
    computeMaxIter: number,
  ) {
    const paramsData = packHistogramParams({
      drs_width: drsWidth,
      drs_height: drsHeight,
      compute_max_iter: computeMaxIter,
      pad: 0,
    });
    this.device.queue.writeBuffer(this.paramsBuffer, 0, paramsData.buffer as ArrayBuffer);

    const bindGroup = this.device.createBindGroup({
      layout: this.bindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: this.paramsBuffer } },
        { binding: 1, resource: gBufferView },
        { binding: 2, resource: { buffer: this.atomicBuffer } },
        { binding: 3, resource: { buffer: this.cdfBuffer } },
      ],
    });

    const wgX = Math.ceil(drsWidth / 16);
    const wgY = Math.ceil(drsHeight / 16);

    const pass = commandEncoder.beginComputePass();
    pass.setBindGroup(0, bindGroup);

    pass.setPipeline(this.clearPipeline);
    pass.dispatchWorkgroups(1);

    pass.setPipeline(this.minmaxPipeline);
    pass.dispatchWorkgroups(wgX, wgY);

    pass.setPipeline(this.binPipeline);
    pass.dispatchWorkgroups(wgX, wgY);

    pass.setPipeline(this.cdfPipeline);
    pass.dispatchWorkgroups(1);

    pass.end();
  }
}

// ─── PresentationPass ────────────────────────────────────────────────────────

export class PresentationPass {
  private device: GPUDevice;
  private resolveCachedBindGroup0Layout: GPUBindGroupLayout;
  private accumLinearBindGroup0Layout: GPUBindGroupLayout;
  private resolveBindGroup1Layout: GPUBindGroupLayout;
  private presentAccumBindGroup0Layout: GPUBindGroupLayout;
  private resolvePipeline: GPURenderPipeline;
  private commitCachedPipeline: GPURenderPipeline;
  private accumLinearPipeline: GPURenderPipeline;
  private presentAccumPipeline: GPURenderPipeline;
  public paletteUniformsBuffer: GPUBuffer;
  /** Dedicated uniform buffer for CameraScaleParams (group 0, binding 1 in the resolve shader). */
  public renderScaleBuffer: GPUBuffer;
  private bindGroup1: GPUBindGroup;

  constructor(
    device: GPUDevice,
    resolveShaderCode: string,
    canvasFormat: GPUTextureFormat,
    histogramCdfBuffer: GPUBuffer,
  ) {
    this.device = device;
    const resolveModule = device.createShaderModule({ code: resolveShaderCode });

    this.paletteUniformsBuffer = device.createBuffer({
      size: ResolveUniforms_SIZE * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    this.renderScaleBuffer = device.createBuffer({
      size: CameraScaleParams_SIZE * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    // Default: full resolution (STATIC), 1 cached layer, safe non-zero DRS clamp bounds.
    const defaultScaleData = packCameraScaleParams({
      render_scale: 1.0,
      debug_view_mode: 0.0,
      cached_layers: 1,
      drs_width: 1,
      drs_height: 1,
      pad1: 0,
      pad2: 0,
      pad3: 0,
    });
    device.queue.writeBuffer(this.renderScaleBuffer, 0, defaultScaleData.buffer as ArrayBuffer);

    this.resolveCachedBindGroup0Layout = device.createBindGroupLayout({
      entries: [
        {
          binding: 1,
          visibility: GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 2,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'unfilterable-float', viewDimension: '2d-array' },
        },
      ],
    });

    this.accumLinearBindGroup0Layout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'unfilterable-float', viewDimension: '2d' },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
      ],
    });

    this.resolveBindGroup1Layout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.FRAGMENT,
          buffer: { type: 'read-only-storage' },
        },
      ],
    });

    const resolveCachedPipelineLayout = device.createPipelineLayout({
      bindGroupLayouts: [this.resolveCachedBindGroup0Layout, this.resolveBindGroup1Layout],
    });

    const accumLinearPipelineLayout = device.createPipelineLayout({
      bindGroupLayouts: [this.accumLinearBindGroup0Layout, this.resolveBindGroup1Layout],
    });

    this.presentAccumBindGroup0Layout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'unfilterable-float', viewDimension: '2d' },
        },
      ],
    });

    const presentAccumPipelineLayout = device.createPipelineLayout({
      bindGroupLayouts: [this.presentAccumBindGroup0Layout],
    });

    const additiveBlendTarget: GPUColorTargetState = {
      format: 'rgba16float',
      blend: {
        color: {
          operation: 'add',
          srcFactor: 'one',
          dstFactor: 'one',
        },
        alpha: {
          operation: 'add',
          srcFactor: 'one',
          dstFactor: 'one',
        },
      },
    };

    this.resolvePipeline = device.createRenderPipeline({
      layout: resolveCachedPipelineLayout,
      vertex: {
        module: resolveModule,
        entryPoint: 'vs_main',
      },
      fragment: {
        module: resolveModule,
        entryPoint: 'fs_main',
        targets: [{ format: canvasFormat }],
      },
      primitive: {
        topology: 'triangle-list',
      },
    });

    this.commitCachedPipeline = device.createRenderPipeline({
      layout: resolveCachedPipelineLayout,
      vertex: {
        module: resolveModule,
        entryPoint: 'vs_main',
      },
      fragment: {
        module: resolveModule,
        entryPoint: 'fs_commit_cached',
        targets: [additiveBlendTarget],
      },
      primitive: {
        topology: 'triangle-list',
      },
    });

    this.accumLinearPipeline = device.createRenderPipeline({
      layout: accumLinearPipelineLayout,
      vertex: {
        module: resolveModule,
        entryPoint: 'vs_main',
      },
      fragment: {
        module: resolveModule,
        entryPoint: 'fs_accum_linear',
        targets: [additiveBlendTarget],
      },
      primitive: {
        topology: 'triangle-list',
      },
    });

    this.presentAccumPipeline = device.createRenderPipeline({
      layout: presentAccumPipelineLayout,
      vertex: {
        module: resolveModule,
        entryPoint: 'vs_main',
      },
      fragment: {
        module: resolveModule,
        entryPoint: 'fs_present_accum',
        targets: [{ format: canvasFormat }],
      },
      primitive: {
        topology: 'triangle-list',
      },
    });

    this.bindGroup1 = device.createBindGroup({
      layout: this.resolveBindGroup1Layout,
      entries: [
        { binding: 0, resource: { buffer: this.paletteUniformsBuffer } },
        { binding: 1, resource: { buffer: histogramCdfBuffer } },
      ],
    });
  }

  /**
   * Build bind group 0 for `fs_main` and `fs_commit_cached`.
   * Binding 1: renderScaleBuffer (CameraScaleParams).
   * Binding 2: 2D-array view of G-buffer cache layers.
   */
  public getResolveCachedBindGroup0(gBufferCacheArrayView: GPUTextureView): GPUBindGroup {
    return this.device.createBindGroup({
      layout: this.resolveCachedBindGroup0Layout,
      entries: [
        { binding: 1, resource: { buffer: this.renderScaleBuffer } },
        { binding: 2, resource: gBufferCacheArrayView },
      ],
    });
  }

  /**
   * Build bind group 0 for single-layer `fs_accum_linear`.
   * Binding 0: 2D view of a single G-buffer layer.
   * Binding 1: renderScaleBuffer (CameraScaleParams).
   */
  public getAccumLinearBindGroup0(gBufferLayer2DView: GPUTextureView): GPUBindGroup {
    return this.device.createBindGroup({
      layout: this.accumLinearBindGroup0Layout,
      entries: [
        { binding: 0, resource: gBufferLayer2DView },
        { binding: 1, resource: { buffer: this.renderScaleBuffer } },
      ],
    });
  }

  /**
   * Build bind group 0 for presenting `accumColorTexture` via `fs_present_accum`.
   */
  public getPresentAccumBindGroup0(accumView: GPUTextureView): GPUBindGroup {
    return this.device.createBindGroup({
      layout: this.presentAccumBindGroup0Layout,
      entries: [{ binding: 0, resource: accumView }],
    });
  }

  public execute(
    commandEncoder: GPUCommandEncoder,
    targetView: GPUTextureView,
    bindGroup0: GPUBindGroup,
    skipDraw = false,
  ) {
    const resolvePass = commandEncoder.beginRenderPass({
      colorAttachments: [
        {
          view: targetView,
          clearValue: { r: 0.0, g: 0.0, b: 0.0, a: 1.0 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });
    if (!skipDraw) {
      resolvePass.setPipeline(this.resolvePipeline);
      resolvePass.setBindGroup(0, bindGroup0);
      resolvePass.setBindGroup(1, this.bindGroup1);
      resolvePass.draw(6);
    }
    resolvePass.end();
  }

  public executeCommitCached(
    commandEncoder: GPUCommandEncoder,
    accumTargetView: GPUTextureView,
    bindGroup0: GPUBindGroup,
    clearAccum: boolean,
  ) {
    const commitPass = commandEncoder.beginRenderPass({
      colorAttachments: [
        {
          view: accumTargetView,
          clearValue: { r: 0.0, g: 0.0, b: 0.0, a: 0.0 },
          loadOp: clearAccum ? 'clear' : 'load',
          storeOp: 'store',
        },
      ],
    });
    commitPass.setPipeline(this.commitCachedPipeline);
    commitPass.setBindGroup(0, bindGroup0);
    commitPass.setBindGroup(1, this.bindGroup1);
    commitPass.draw(6);
    commitPass.end();
  }

  public executeAccumLinear(
    commandEncoder: GPUCommandEncoder,
    accumTargetView: GPUTextureView,
    bindGroup0: GPUBindGroup,
    clearAccum: boolean,
  ) {
    const accumPass = commandEncoder.beginRenderPass({
      colorAttachments: [
        {
          view: accumTargetView,
          clearValue: { r: 0.0, g: 0.0, b: 0.0, a: 0.0 },
          loadOp: clearAccum ? 'clear' : 'load',
          storeOp: 'store',
        },
      ],
    });
    accumPass.setPipeline(this.accumLinearPipeline);
    accumPass.setBindGroup(0, bindGroup0);
    accumPass.setBindGroup(1, this.bindGroup1);
    accumPass.draw(6);
    accumPass.end();
  }

  public executePresentAccum(
    commandEncoder: GPUCommandEncoder,
    targetView: GPUTextureView,
    accumBindGroup0: GPUBindGroup,
    skipDraw = false,
  ) {
    const presentPass = commandEncoder.beginRenderPass({
      colorAttachments: [
        {
          view: targetView,
          clearValue: { r: 0.0, g: 0.0, b: 0.0, a: 1.0 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });
    if (!skipDraw) {
      presentPass.setPipeline(this.presentAccumPipeline);
      presentPass.setBindGroup(0, accumBindGroup0);
      presentPass.draw(6);
    }
    presentPass.end();
  }
}

// ─── PassManager ─────────────────────────────────────────────────────────────

export interface MathPassTiming {
  /** Monotonic sample counter, incremented only when a new GPU timestamp readback resolves. */
  sampleId: number;
  /** GPU math pass duration in milliseconds (-1 if no timestamp has resolved yet). */
  gpuMs: number;
  /** The stepLimit dispatched on the measured pass. */
  stepLimit: number;
  /** True if the measured pass started a fresh full-frame sample (slice 0). */
  isFirstSlice: boolean;
}

export interface PassManagerOptions {
  /** Skip GPU timestamp query setup (used by deterministic offscreen renderers). */
  disableTimestampQueries?: boolean;
  /** Skip eager background precompilation of all compute pipeline variants (used by offscreen renderers). */
  skipBackgroundPrecompile?: boolean;
  /** Reuse compiled math shader module & compute pipelines from another PassManager on the same device. */
  sharedAccumulationPipelines?: SharedAccumulationPipelines;
  /** Number of cached G-buffer array layers (`1..8`, default `1`). */
  cacheLayers?: number;
  /** Invoked when an async out-of-memory fallback reduces active cache layers (e.g. to `1`). */
  onCacheLayersChanged?: (layers: number) => void;
}

export interface DeepZoomOrbitPayload {
  primaryOrbit: Uint32Array;
  primaryLen: number;
  criticalOrbit?: Uint32Array;
  criticalLen?: number;
  primaryBla?: Uint32Array;
  primaryBlaOffsets?: Uint32Array;
  criticalBla?: Uint32Array;
  criticalBlaOffsets?: Uint32Array;
  primaryCycleStart?: number;
  primaryCyclePeriod?: number;
  primaryTrapRSqM?: number;
  primaryTrapRSqExp?: number;
  primaryTrapDcSqM?: number;
  primaryTrapDcSqExp?: number;
  criticalCycleStart?: number;
  criticalCyclePeriod?: number;
  primaryCycleBlaOffset?: number;
  primaryCycleBlaLevels?: number;
  criticalCycleBlaOffset?: number;
  criticalCycleBlaLevels?: number;
  blaMaxDcM?: number;
  blaMaxDcExp?: number;
}

interface CompletionStagingSlot {
  buffer: GPUBuffer;
  pending: boolean;
  readbackPromise: Promise<void> | null;
}

export class PassManager {
  private device: GPUDevice;
  private width: number;
  private height: number;

  private accumPass: AccumulationPass;
  private histogramPass: HistogramPass;
  private presentPass: PresentationPass;

  private cacheLayers: number;
  private onCacheLayersChanged?: (layers: number) => void;
  private gBufferGeneration = 0;

  private gBufferCacheTexture: GPUTexture | null = null;
  private gBufferScratchTexture: GPUTexture | null = null;
  private accumColorTexture: GPUTexture | null = null;
  private checkpointBuffer: GPUBuffer | null = null;
  private primaryOrbitBuffer: GPUBuffer;
  private criticalOrbitBuffer: GPUBuffer;
  private primaryBlaBuffer: GPUBuffer;
  private criticalBlaBuffer: GPUBuffer;
  private blaOffsetsBuffer: GPUBuffer;
  private primaryOrbitLen = 0;
  private criticalOrbitLen = 0;
  private primaryCycleStart = 0;
  private primaryCyclePeriod = 0;
  private primaryTrapRSqM = 0;
  private primaryTrapRSqExp = 0;
  private primaryTrapDcSqM = 0;
  private primaryTrapDcSqExp = 0;
  private criticalCycleStart = 0;
  private criticalCyclePeriod = 0;
  private blaMaxDcM = 0;
  private blaMaxDcExp = 0;
  private lastWriteWasScratch = false;

  // Version counters replace string-based diffing.
  // Incremented externally via invalidate() when a genuine re-render is needed.
  private lastThemeVersion = -1;
  private hadColorPhaseOverride = false;

  private querySet: GPUQuerySet | null = null;
  private resolveBuffer: GPUBuffer | null = null;
  private stagingBuffer: GPUBuffer | null = null;
  private isQueryReady = true;
  private _mathPassTiming: MathPassTiming = {
    sampleId: 0,
    gpuMs: -1,
    stepLimit: 0,
    isFirstSlice: false,
  };

  private completionFlagBuffer: GPUBuffer | null = null;
  private completionStagingSlots: CompletionStagingSlot[] = [];
  private _isIterationTargetMet = false;
  private completionEpoch = 0;
  private completionDispatchSeq = 0;
  private lastAppliedCompletionSeq = 0;
  private isDestroyed = false;

  private _hasEverAccumulated = false;
  private _didLastFrameDispatch = false;
  private histogramCdfDirty = true;

  public get lastMathPassMs(): number {
    return this._mathPassTiming.gpuMs;
  }

  public get mathPassTiming(): MathPassTiming {
    return this._mathPassTiming;
  }

  public get isIterationTargetMet(): boolean {
    return this._isIterationTargetMet;
  }

  public get didLastFrameDispatch(): boolean {
    return this._didLastFrameDispatch;
  }

  public get isComputeInFlight(): boolean {
    return this.completionStagingSlots.some((slot) => slot.pending);
  }

  public getSharedAccumulationPipelines(): SharedAccumulationPipelines {
    return this.accumPass.getSharedPipelines();
  }

  constructor(
    device: GPUDevice,
    width: number,
    height: number,
    canvasFormat: GPUTextureFormat,
    mathShaderCode: string,
    resolveShaderCode: string,
    histogramShaderCode: string,
    options?: PassManagerOptions,
  ) {
    this.device = device;
    this.width = width;
    this.height = height;
    this.cacheLayers = Math.max(1, Math.floor(options?.cacheLayers ?? 1));
    this.onCacheLayersChanged = options?.onCacheLayersChanged;

    this.accumPass = new AccumulationPass(
      device,
      mathShaderCode,
      options?.sharedAccumulationPipelines,
    );
    if (!options?.skipBackgroundPrecompile) {
      this.accumPass.initBackgroundCache();
    }

    this.histogramPass = new HistogramPass(device, histogramShaderCode);

    this.presentPass = new PresentationPass(
      device,
      resolveShaderCode,
      canvasFormat,
      this.histogramPass.cdfBuffer,
    );

    // Initialize minimal dummy orbit + BLA storage buffers so bind group 0 is always valid.
    const dummyOrbitBytes = COMPLEX_EXP_WORDS * 4;
    const dummyBlaBytes = DEEP_BLA_NODE_WORDS * 4;
    const blaOffsetsBytes = BLA_OFFSETS_WORDS * 4;
    this.primaryOrbitBuffer = device.createBuffer({
      size: dummyOrbitBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.criticalOrbitBuffer = device.createBuffer({
      size: dummyOrbitBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.primaryBlaBuffer = device.createBuffer({
      size: dummyBlaBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.criticalBlaBuffer = device.createBuffer({
      size: dummyBlaBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.blaOffsetsBuffer = device.createBuffer({
      size: blaOffsetsBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });

    if (!options?.disableTimestampQueries && device.features.has('timestamp-query')) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const isDeno = typeof (globalThis as any).Deno !== 'undefined';
      if (!isDeno) {
        try {
          this.querySet = device.createQuerySet({ type: 'timestamp', count: 2 });
          this.resolveBuffer = device.createBuffer({
            size: 16,
            usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
          });
          this.stagingBuffer = device.createBuffer({
            size: 16,
            usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
          });
        } catch (err) {
          console.warn('Failed to initialize timestamp query: ', err);
        }
      }
    }

    this.initGBuffer(this.width, this.height);
  }

  public setDeepZoomOrbits(payload: DeepZoomOrbitPayload) {
    const {
      primaryOrbit,
      primaryLen,
      criticalOrbit,
      criticalLen = 0,
      primaryBla,
      primaryBlaOffsets,
      criticalBla,
      criticalBlaOffsets,
      primaryCycleStart = 0,
      primaryCyclePeriod = 0,
      primaryTrapRSqM = 0,
      primaryTrapRSqExp = 0,
      primaryTrapDcSqM = 0,
      primaryTrapDcSqExp = 0,
      criticalCycleStart = 0,
      criticalCyclePeriod = 0,
      primaryCycleBlaOffset = 0,
      primaryCycleBlaLevels = 0,
      criticalCycleBlaOffset = 0,
      criticalCycleBlaLevels = 0,
      blaMaxDcM = 0,
      blaMaxDcExp = 0,
    } = payload;
    const minOrbitBytes = COMPLEX_EXP_WORDS * 4;
    const pBytes = Math.max(primaryOrbit.byteLength, minOrbitBytes);
    if (this.primaryOrbitBuffer.size < pBytes) {
      this.primaryOrbitBuffer.destroy();
      this.primaryOrbitBuffer = this.device.createBuffer({
        size: pBytes,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
    }
    if (primaryOrbit.byteLength > 0) {
      this.device.queue.writeBuffer(
        this.primaryOrbitBuffer,
        0,
        primaryOrbit.buffer,
        primaryOrbit.byteOffset,
        primaryOrbit.byteLength,
      );
    }
    this.primaryOrbitLen = primaryLen;
    this.primaryCycleStart = primaryCycleStart;
    this.primaryCyclePeriod = primaryCyclePeriod;
    this.primaryTrapRSqM = primaryTrapRSqM;
    this.primaryTrapRSqExp = primaryTrapRSqExp;
    this.primaryTrapDcSqM = primaryTrapDcSqM;
    this.primaryTrapDcSqExp = primaryTrapDcSqExp;

    const cBytes = Math.max(criticalOrbit ? criticalOrbit.byteLength : 0, minOrbitBytes);
    if (this.criticalOrbitBuffer.size < cBytes) {
      this.criticalOrbitBuffer.destroy();
      this.criticalOrbitBuffer = this.device.createBuffer({
        size: cBytes,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
    }
    if (criticalOrbit && criticalOrbit.byteLength > 0) {
      this.device.queue.writeBuffer(
        this.criticalOrbitBuffer,
        0,
        criticalOrbit.buffer,
        criticalOrbit.byteOffset,
        criticalOrbit.byteLength,
      );
    }
    this.criticalOrbitLen = criticalLen;
    this.criticalCycleStart = criticalCycleStart;
    this.criticalCyclePeriod = criticalCyclePeriod;
    this.blaMaxDcM = blaMaxDcM;
    this.blaMaxDcExp = blaMaxDcExp;

    const minBlaBytes = DEEP_BLA_NODE_WORDS * 4;
    const pBlaBytes = Math.max(primaryBla ? primaryBla.byteLength : 0, minBlaBytes);
    if (this.primaryBlaBuffer.size < pBlaBytes) {
      this.primaryBlaBuffer.destroy();
      this.primaryBlaBuffer = this.device.createBuffer({
        size: pBlaBytes,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
    }
    if (primaryBla && primaryBla.byteLength > 0) {
      this.device.queue.writeBuffer(
        this.primaryBlaBuffer,
        0,
        primaryBla.buffer,
        primaryBla.byteOffset,
        primaryBla.byteLength,
      );
    }

    const cBlaBytes = Math.max(criticalBla ? criticalBla.byteLength : 0, minBlaBytes);
    if (this.criticalBlaBuffer.size < cBlaBytes) {
      this.criticalBlaBuffer.destroy();
      this.criticalBlaBuffer = this.device.createBuffer({
        size: cBlaBytes,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
    }
    if (criticalBla && criticalBla.byteLength > 0) {
      this.device.queue.writeBuffer(
        this.criticalBlaBuffer,
        0,
        criticalBla.buffer,
        criticalBla.byteOffset,
        criticalBla.byteLength,
      );
    }

    const packedOffsets = new Uint32Array(BLA_OFFSETS_WORDS);
    const pLevels = Math.min(primaryBlaOffsets ? primaryBlaOffsets.length : 0, MAX_BLA_LEVELS);
    for (let i = 0; i < pLevels; i++) {
      packedOffsets[i] = primaryBlaOffsets![i];
    }
    const cLevels = Math.min(criticalBlaOffsets ? criticalBlaOffsets.length : 0, MAX_BLA_LEVELS);
    for (let i = 0; i < cLevels; i++) {
      packedOffsets[MAX_BLA_LEVELS + i] = criticalBlaOffsets![i];
    }
    packedOffsets[2 * MAX_BLA_LEVELS] = pLevels;
    packedOffsets[2 * MAX_BLA_LEVELS + 1] = cLevels;
    packedOffsets[2 * MAX_BLA_LEVELS + 2] = primaryCycleBlaOffset;
    packedOffsets[2 * MAX_BLA_LEVELS + 3] = primaryCycleBlaLevels;
    packedOffsets[2 * MAX_BLA_LEVELS + 4] = criticalCycleBlaOffset;
    packedOffsets[2 * MAX_BLA_LEVELS + 5] = criticalCycleBlaLevels;
    this.device.queue.writeBuffer(this.blaOffsetsBuffer, 0, packedOffsets);
  }

  public getCacheLayers(): number {
    return this.cacheLayers;
  }

  private getCacheLayer2DView(layer = 0): GPUTextureView {
    const clampedLayer = Math.max(0, Math.min(Math.floor(layer), this.cacheLayers - 1));
    return this.gBufferCacheTexture!.createView({
      dimension: '2d',
      baseArrayLayer: clampedLayer,
      arrayLayerCount: 1,
    });
  }

  private getCacheArrayView(): GPUTextureView {
    return this.gBufferCacheTexture!.createView({
      dimension: '2d-array',
      baseArrayLayer: 0,
      arrayLayerCount: this.cacheLayers,
    });
  }

  private getScratch2DView(): GPUTextureView {
    return this.gBufferScratchTexture!.createView({
      dimension: '2d',
      baseArrayLayer: 0,
      arrayLayerCount: 1,
    });
  }

  private getScratchArrayView(): GPUTextureView {
    return this.gBufferScratchTexture!.createView({
      dimension: '2d-array',
      baseArrayLayer: 0,
      arrayLayerCount: 1,
    });
  }

  public initGBuffer(width: number, height: number, cacheLayers?: number) {
    const effectiveCacheLayers = Math.max(1, Math.floor(cacheLayers ?? this.cacheLayers));
    this.width = width;
    this.height = height;
    this.cacheLayers = effectiveCacheLayers;
    this._didLastFrameDispatch = false;
    const gen = ++this.gBufferGeneration;

    if (this.gBufferCacheTexture) this.gBufferCacheTexture.destroy();
    if (this.gBufferScratchTexture) this.gBufferScratchTexture.destroy();
    if (this.accumColorTexture) this.accumColorTexture.destroy();

    const gBufferUsage =
      GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC;

    const useOomScope =
      effectiveCacheLayers > 1 &&
      typeof this.device.pushErrorScope === 'function' &&
      typeof this.device.popErrorScope === 'function';

    if (useOomScope) {
      this.device.pushErrorScope('out-of-memory');
    }
    this.gBufferCacheTexture = this.device.createTexture({
      size: [this.width, this.height, effectiveCacheLayers],
      dimension: '2d',
      format: 'rgba32float',
      usage: gBufferUsage,
    });
    if (useOomScope) {
      void this.device
        .popErrorScope()
        .then((err) => {
          if (err && !this.isDestroyed && gen === this.gBufferGeneration && this.cacheLayers > 1) {
            this.initGBuffer(this.width, this.height, 1);
            this.onCacheLayersChanged?.(1);
          }
        })
        .catch(() => {
          // Ignore error-scope teardown races
        });
    }

    this.gBufferScratchTexture = this.device.createTexture({
      size: [this.width, this.height, 1],
      dimension: '2d',
      format: 'rgba32float',
      usage: gBufferUsage,
    });
    this.accumColorTexture = this.device.createTexture({
      size: [this.width, this.height, 1],
      format: 'rgba16float',
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_SRC,
    });

    if (this.checkpointBuffer) this.checkpointBuffer.destroy();
    this.checkpointBuffer = this.device.createBuffer({
      size: this.width * this.height * CheckpointState_SIZE * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });

    if (this.completionFlagBuffer) this.completionFlagBuffer.destroy();
    this.completionFlagBuffer = this.device.createBuffer({
      size: 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });

    for (const slot of this.completionStagingSlots) {
      slot.pending = false;
      slot.readbackPromise = null;
      slot.buffer.destroy();
    }
    this.completionStagingSlots = [0, 1].map(() => ({
      buffer: this.device.createBuffer({
        size: 4,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      }),
      pending: false,
      readbackPromise: null,
    }));
    this._isIterationTargetMet = false;
    this.completionEpoch++;
    this.lastAppliedCompletionSeq = this.completionDispatchSeq;

    this.lastWriteWasScratch = false;
    this.histogramCdfDirty = true;
  }

  public async waitForCompletion(): Promise<boolean> {
    if (this.isDestroyed) return false;
    await this.device.queue.onSubmittedWorkDone();
    const pendingReadbacks = this.completionStagingSlots
      .map((slot) => slot.readbackPromise)
      .filter((p): p is Promise<void> => p !== null);
    if (pendingReadbacks.length > 0) {
      await Promise.all(pendingReadbacks);
    }
    return this.isDestroyed ? false : this._isIterationTargetMet;
  }

  public destroy(): void {
    if (this.isDestroyed) return;
    this.isDestroyed = true;
    this._isIterationTargetMet = false;
    this.completionEpoch++;

    this.gBufferCacheTexture?.destroy();
    this.gBufferCacheTexture = null;
    this.gBufferScratchTexture?.destroy();
    this.gBufferScratchTexture = null;
    this.accumColorTexture?.destroy();
    this.accumColorTexture = null;
    this.checkpointBuffer?.destroy();
    this.checkpointBuffer = null;
    this.completionFlagBuffer?.destroy();
    this.completionFlagBuffer = null;
    for (const slot of this.completionStagingSlots) {
      slot.pending = false;
      slot.readbackPromise = null;
      slot.buffer.destroy();
    }
    this.completionStagingSlots = [];

    this.primaryOrbitBuffer.destroy();
    this.criticalOrbitBuffer.destroy();
    this.primaryBlaBuffer.destroy();
    this.criticalBlaBuffer.destroy();
    this.blaOffsetsBuffer.destroy();

    this.accumPass.uniformsBuffer.destroy();
    this.histogramPass.paramsBuffer.destroy();
    this.histogramPass.atomicBuffer.destroy();
    this.histogramPass.cdfBuffer.destroy();
    this.presentPass.paletteUniformsBuffer.destroy();
    this.presentPass.renderScaleBuffer.destroy();

    this.querySet?.destroy();
    this.querySet = null;
    this.resolveBuffer?.destroy();
    this.resolveBuffer = null;
    this.stagingBuffer?.destroy();
    this.stagingBuffer = null;
  }

  public async ensurePipeline(
    exponentBranchMode: number,
    mathComputeMode: number,
    coloringMode: number,
  ): Promise<GPUComputePipeline> {
    return this.accumPass.ensurePipeline(exponentBranchMode, mathComputeMode, coloringMode);
  }

  public getActiveGBuffer(): GPUTexture | null {
    return this.lastWriteWasScratch ? this.gBufferScratchTexture : this.gBufferCacheTexture;
  }

  public getAccumColorTexture(): GPUTexture | null {
    return this.accumColorTexture;
  }

  public getHistogramCdfBuffer(): GPUBuffer {
    return this.histogramPass.cdfBuffer;
  }

  /**
   * Render one frame using the provided descriptor.
   *
   * The descriptor is the single source of truth for everything the engine
   * needs to know about this frame. No string diffing, no implicit internal
   * state beyond the GPU buffers themselves.
   *
   * Callers (i.e. the RAF loop in ApeironViewport) are responsible for:
   *   - Scheduling Sample 0 (`g_buffer_0`) vs Samples 1..N (`g_buffer_scratch`) and linear commits
   *   - Deciding whether to call render() at all (skip if nothing changed)
   *   - Resetting their accumulation counter on geometry/mode transitions
   */
  public render(
    targetView: GPUTextureView,
    width: number,
    height: number,
    desc: RenderFrameDescriptor,
  ) {
    if (
      this.isDestroyed ||
      !this.gBufferCacheTexture ||
      !this.gBufferScratchTexture ||
      !this.accumColorTexture
    ) {
      return;
    }

    const renderWidth = Math.max(1, Math.min(width, Math.floor(width * desc.command.renderScale)));
    const renderHeight = Math.max(
      1,
      Math.min(height, Math.floor(height * desc.command.renderScale)),
    );
    const fullWidth = desc.command.fullWidth ?? renderWidth;
    const fullHeight = desc.command.fullHeight ?? renderHeight;
    const aspectRatio =
      desc.command.fullWidth && desc.command.fullHeight
        ? desc.command.fullWidth / desc.command.fullHeight
        : width / height;

    const actualRefMaxIter = desc.context.computeMaxIter;
    const paletteMaxIter = desc.context.computeMaxIter;
    const mathComputeMode = desc.context.effectiveMathMode;

    // ── Camera uniforms (skipped on resolve-only frames) ─────────────────────
    if (!desc.command.resolveOnly) {
      const splitF64 = (a: number) => {
        const hi = Math.fround(a);
        const lo = Math.fround(a - hi);
        return [hi, lo];
      };

      // Split the f64 camera center to retain deep-zoom precision on the GPU
      const [dc_high_x, dc_low_x] = splitF64(desc.context.cr);
      const [dc_high_y, dc_low_y] = splitF64(desc.context.ci);
      const [, dz_low_x] = splitF64(desc.context.zr);
      const [, dz_low_y] = splitF64(desc.context.zi);

      const zoomExp = desc.context.zoomExp ?? floatExpFromNumber(desc.context.zoom);
      const panX = desc.context.panOffsetX ?? FLOAT_EXP_ZERO;
      const panY = desc.context.panOffsetY ?? FLOAT_EXP_ZERO;
      const roll = desc.context.roll ?? 0;
      const cameraData = packCameraParams({
        exponent: desc.context.exponent,
        zr: desc.context.zr,
        zi: desc.context.zi,
        cr: desc.context.cr,
        ci: desc.context.ci,
        dc_high_x,
        dc_high_y,
        dc_low_x,
        dc_low_y,
        dz_low_x,
        dz_low_y,
        scale: desc.context.zoom,
        scale_mantissa: zoomExp.mantissa,
        scale_exp: zoomExp.exp,
        primary_len: this.primaryOrbitLen,
        critical_len: this.criticalOrbitLen,
        is_julia: Math.abs(desc.context.sliceAngle - Math.PI / 2) < 1e-4 ? 1 : 0,
        pan_x_m: panX.mantissa,
        pan_x_exp: panX.exp,
        pan_y_m: panY.mantissa,
        pan_y_exp: panY.exp,
        aspect: aspectRatio,
        compute_max_iter: desc.context.computeMaxIter,
        slice_angle: desc.context.sliceAngle,
        ref_max_iter: actualRefMaxIter,
        jitter_x: desc.command.jitterX,
        jitter_y: desc.command.jitterY,
        render_scale: desc.command.renderScale,
        step_limit: desc.command.stepLimit,
        load_checkpoint: desc.command.loadCheckpoint ? 1.0 : 0.0,
        debug_view_mode: desc.context.debugViewMode,
        canvas_width: width,
        skip_iter: desc.context.skipIter,
        drs_width: renderWidth,
        drs_height: renderHeight,
        tile_offset_x: desc.command.tileOffsetX ?? 0,
        tile_offset_y: desc.command.tileOffsetY ?? 0,
        full_width: fullWidth,
        full_height: fullHeight,
        primary_cycle_start: this.primaryCycleStart,
        primary_cycle_period: this.primaryCyclePeriod,
        primary_trap_r_sq_m: this.primaryTrapRSqM,
        primary_trap_r_sq_exp: this.primaryTrapRSqExp,
        primary_trap_dc_sq_m: this.primaryTrapDcSqM,
        primary_trap_dc_sq_exp: this.primaryTrapDcSqExp,
        critical_cycle_start: this.criticalCycleStart,
        critical_cycle_period: this.criticalCyclePeriod,
        pad: 0,
        roll_cos: Math.cos(roll),
        roll_sin: Math.sin(roll),
        roll_angle: roll,
        projection_mode: desc.context.projectionMode === 'expmap' ? 1 : 0,
        bla_max_dc_m: this.blaMaxDcM,
        bla_max_dc_exp: this.blaMaxDcExp,
        pad2: 0,
        pad3: 0,
      });
      this.device.queue.writeBuffer(
        this.accumPass.uniformsBuffer,
        0,
        cameraData.buffer as ArrayBuffer,
      );
    }

    // ── Palette/resolve uniforms (only on theme change) ──────────────────────
    const themeVersion = desc.theme?.themeVersion ?? -1;
    const themeRepacked = themeVersion !== this.lastThemeVersion;
    if (themeRepacked) {
      this.lastThemeVersion = themeVersion;

      let paletteData: Float32Array;
      if (!desc.theme) {
        paletteData = new Float32Array(ResolveUniforms_SIZE);
        paletteData[ResolveUniforms_BYTE_OFFSET_MAX_ITER / 4] = paletteMaxIter;
        paletteData[ResolveUniforms_BYTE_OFFSET_PALETTE_MAX_ITER / 4] = desc.context.paletteMaxIter;
      } else {
        const t = desc.theme;
        let surfaceParamA = 1.0;
        let surfaceParamB = 1.0;
        if (t.surfaceMode === 'soft-glow') {
          surfaceParamA = t.glowFalloff ?? 20.0;
          surfaceParamB = t.glowScatter ?? 1.0;
        } else if (t.surfaceMode === 'contours') {
          surfaceParamA = t.contourFrequency ?? 20.0;
          surfaceParamB = t.contourThickness ?? 0.8;
        } else if (t.surfaceMode === '3d-topography') {
          surfaceParamA = t.aoStrength ?? 0.35;
          surfaceParamB = t.rimIntensity ?? 0.25;
        }

        paletteData = packResolveUniforms({
          a: [t.paletteA?.[0] ?? 0, t.paletteA?.[1] ?? 0, t.paletteA?.[2] ?? 0, 0.0],
          b: [t.paletteB?.[0] ?? 0, t.paletteB?.[1] ?? 0, t.paletteB?.[2] ?? 0, 0.0],
          c: [t.paletteC?.[0] ?? 0, t.paletteC?.[1] ?? 0, t.paletteC?.[2] ?? 0, 0.0],
          d: [t.paletteD?.[0] ?? 0, t.paletteD?.[1] ?? 0, t.paletteD?.[2] ?? 0, 0.0],
          max_iter: paletteMaxIter,
          light_azimuth: t.lightAzimuth ?? 0,
          light_elevation: t.lightElevation ?? 0,
          diffuse: t.diffuse ?? 0,
          shininess: t.shininess ?? 0,
          height_scale: t.heightScale ?? 0,
          ambient: t.ambient ?? 0,
          coloring_mode:
            t.coloringMode === 'log-de'
              ? 4.0
              : t.coloringMode === 'histogram'
                ? 3.0
                : t.coloringMode === 'banded'
                  ? 2.0
                  : t.coloringMode === 'stripe'
                    ? 1.0
                    : 0.0,
          color_density: t.colorDensity ?? 1.5,
          color_phase: t.colorPhase ?? 0.0,
          surface_mode:
            t.surfaceMode === 'off'
              ? 0.0
              : t.surfaceMode === 'soft-glow'
                ? 2.0
                : t.surfaceMode === 'contours'
                  ? 3.0
                  : 1.0,
          surface_param_a: surfaceParamA,
          surface_param_b: surfaceParamB,
          palette_max_iter: desc.context.paletteMaxIter,
          color_space: t.colorSpace === 'oklch' ? 1.0 : 0.0,
        });
      }
      this.device.queue.writeBuffer(
        this.presentPass.paletteUniformsBuffer,
        0,
        paletteData.buffer as ArrayBuffer,
      );
    }
    if (desc.command.colorPhaseOverride !== undefined) {
      this.device.queue.writeBuffer(
        this.presentPass.paletteUniformsBuffer,
        ResolveUniforms_BYTE_OFFSET_COLOR_PHASE,
        new Float32Array([desc.command.colorPhaseOverride]).buffer as ArrayBuffer,
      );
      this.hadColorPhaseOverride = true;
    } else if (this.hadColorPhaseOverride) {
      if (!themeRepacked) {
        this.device.queue.writeBuffer(
          this.presentPass.paletteUniformsBuffer,
          ResolveUniforms_BYTE_OFFSET_COLOR_PHASE,
          new Float32Array([desc.theme?.colorPhase ?? 0.0]).buffer as ArrayBuffer,
        );
      }
      this.hadColorPhaseOverride = false;
    }
    // Keep paletteMaxIter in sync even when theme version hasn't changed
    // (e.g. refOrbits length changed but theme stayed the same).
    this.device.queue.writeBuffer(
      this.presentPass.paletteUniformsBuffer,
      ResolveUniforms_BYTE_OFFSET_MAX_ITER,
      new Float32Array([paletteMaxIter]).buffer as ArrayBuffer,
    );
    this.device.queue.writeBuffer(
      this.presentPass.paletteUniformsBuffer,
      ResolveUniforms_BYTE_OFFSET_PALETTE_MAX_ITER,
      new Float32Array([desc.context.paletteMaxIter]).buffer as ArrayBuffer,
    );

    // Write render_scale, debug_view_mode, and cached_layers to CameraScaleParams (group 0, binding 1).
    // This must be written every frame so the resolve/commit shaders always have the correct values.
    const commitCachedCount = Math.max(
      0,
      Math.min(Math.floor(desc.command.commitCachedCount ?? 0), this.cacheLayers),
    );
    let cachedLayers: number;
    if (commitCachedCount > 0) {
      cachedLayers = commitCachedCount;
    } else if (desc.command.commitFromScratch && !desc.command.presentAccum) {
      cachedLayers = 1;
    } else {
      cachedLayers = Math.max(
        1,
        Math.min(Math.floor(desc.command.presentCachedCount ?? 1), this.cacheLayers),
      );
    }

    const scaleData = packCameraScaleParams({
      render_scale: desc.command.renderScale,
      debug_view_mode: desc.context.debugViewMode,
      cached_layers: cachedLayers,
      drs_width: renderWidth,
      drs_height: renderHeight,
      pad1: 0,
      pad2: 0,
      pad3: 0,
    });
    this.device.queue.writeBuffer(
      this.presentPass.renderScaleBuffer,
      0,
      scaleData.buffer as ArrayBuffer,
    );

    // ── GPU command submission ───────────────────────────────────────────────
    const commandEncoder = this.device.createCommandEncoder();

    if (desc.command.resolveOnly) {
      if (
        desc.theme?.coloringMode === 'histogram' &&
        !desc.command.skipHistogramDispatch &&
        this.histogramCdfDirty
      ) {
        this.histogramPass.execute(
          commandEncoder,
          this.getCacheLayer2DView(0),
          renderWidth,
          renderHeight,
          desc.context.computeMaxIter,
        );
        this.histogramCdfDirty = false;
      }
      if (this._hasEverAccumulated) {
        if (commitCachedCount > 0) {
          const commitBindGroup0 = this.presentPass.getResolveCachedBindGroup0(
            this.getCacheArrayView(),
          );
          this.presentPass.executeCommitCached(
            commandEncoder,
            this.accumColorTexture.createView(),
            commitBindGroup0,
            Boolean(desc.command.clearAccum),
          );
        } else if (desc.command.commitAccumSample) {
          const commitView = desc.command.commitFromScratch
            ? this.getScratch2DView()
            : this.getCacheLayer2DView(desc.command.commitLayerIndex ?? 0);
          const accumBindGroup0 = this.presentPass.getAccumLinearBindGroup0(commitView);
          this.presentPass.executeAccumLinear(
            commandEncoder,
            this.accumColorTexture.createView(),
            accumBindGroup0,
            Boolean(desc.command.clearAccum),
          );
        }
      }
      if (desc.command.presentAccum && desc.context.debugViewMode <= 0.5) {
        const presentAccumBg0 = this.presentPass.getPresentAccumBindGroup0(
          this.accumColorTexture.createView(),
        );
        this.presentPass.executePresentAccum(
          commandEncoder,
          targetView,
          presentAccumBg0,
          !this._hasEverAccumulated,
        );
      } else {
        const displayArrayView =
          desc.command.commitFromScratch && desc.context.debugViewMode <= 0.5
            ? this.getScratchArrayView()
            : this.getCacheArrayView();
        const resolveBindGroup0 = this.presentPass.getResolveCachedBindGroup0(displayArrayView);
        this.presentPass.execute(
          commandEncoder,
          targetView,
          resolveBindGroup0,
          !this._hasEverAccumulated,
        );
      }
      this.device.queue.submit([commandEncoder.finish()]);
      return;
    }

    const coloringModeConst = desc.theme?.coloringMode === 'stripe' ? 1.0 : 0.0;
    let exponentBranchMode = 0.0;
    if (desc.context.exponent === 2.0) {
      exponentBranchMode = 1.0;
    } else if (Number.isInteger(desc.context.exponent) && desc.context.exponent > 1.0) {
      exponentBranchMode = 2.0;
    }
    const accumPipeline = this.accumPass.getPipeline(
      exponentBranchMode,
      mathComputeMode,
      coloringModeConst,
    );

    if (!accumPipeline) {
      // Pipeline is still compiling async, yield accumulation to prevent stutter
      this._didLastFrameDispatch = false;
      if (
        desc.command.presentAccum &&
        desc.context.debugViewMode <= 0.5 &&
        this._hasEverAccumulated
      ) {
        const presentAccumBg0 = this.presentPass.getPresentAccumBindGroup0(
          this.accumColorTexture.createView(),
        );
        this.presentPass.executePresentAccum(commandEncoder, targetView, presentAccumBg0);
      } else {
        const resolveBindGroup0 = this.presentPass.getResolveCachedBindGroup0(
          this.getCacheArrayView(),
        );
        this.presentPass.execute(
          commandEncoder,
          targetView,
          resolveBindGroup0,
          !this._hasEverAccumulated,
        );
      }
      this.device.queue.submit([commandEncoder.finish()]);
      return;
    }

    // Commit the previously completed G-Buffer layer(s) BEFORE the next compute pass overwrites them.
    if ((commitCachedCount > 0 || desc.command.commitAccumSample) && this._hasEverAccumulated) {
      if (
        desc.theme?.coloringMode === 'histogram' &&
        !desc.command.skipHistogramDispatch &&
        this.histogramCdfDirty
      ) {
        this.histogramPass.execute(
          commandEncoder,
          this.getCacheLayer2DView(0),
          renderWidth,
          renderHeight,
          desc.context.computeMaxIter,
        );
        this.histogramCdfDirty = false;
      }
      if (commitCachedCount > 0) {
        const commitBindGroup0 = this.presentPass.getResolveCachedBindGroup0(
          this.getCacheArrayView(),
        );
        this.presentPass.executeCommitCached(
          commandEncoder,
          this.accumColorTexture.createView(),
          commitBindGroup0,
          Boolean(desc.command.clearAccum),
        );
      } else {
        const commitView = desc.command.commitFromScratch
          ? this.getScratch2DView()
          : this.getCacheLayer2DView(desc.command.commitLayerIndex ?? 0);
        const commitBindGroup0 = this.presentPass.getAccumLinearBindGroup0(commitView);
        this.presentPass.executeAccumLinear(
          commandEncoder,
          this.accumColorTexture.createView(),
          commitBindGroup0,
          Boolean(desc.command.clearAccum),
        );
      }
    }

    this._hasEverAccumulated = true;
    this._didLastFrameDispatch = true;

    if (!desc.command.loadCheckpoint || desc.command.clearCheckpoint) {
      this._isIterationTargetMet = false;
      this.completionEpoch++;
    }

    if (desc.command.clearCheckpoint && this.checkpointBuffer) {
      commandEncoder.clearBuffer(this.checkpointBuffer);
    }

    // Deno WebGPU stub or some browsers might report the feature but lack the function
    const queryActive =
      this.querySet !== null &&
      this.resolveBuffer !== null &&
      this.stagingBuffer !== null &&
      this.isQueryReady &&
      this.stagingBuffer.mapState === 'unmapped';

    const writeToScratch = Boolean(desc.command.writeToScratch);
    const writeLayerIndex = Math.max(
      0,
      Math.min(Math.floor(desc.command.writeLayerIndex ?? 0), this.cacheLayers - 1),
    );
    this.lastWriteWasScratch = writeToScratch;
    const writeView = writeToScratch
      ? this.getScratch2DView()
      : this.getCacheLayer2DView(writeLayerIndex);

    const accumBindGroup = this.accumPass.getBindGroup(
      accumPipeline,
      this.checkpointBuffer!,
      this.completionFlagBuffer!,
      writeView,
      this.primaryOrbitBuffer,
      this.criticalOrbitBuffer,
      this.primaryBlaBuffer,
      this.criticalBlaBuffer,
      this.blaOffsetsBuffer,
    );

    // Initialize completion flag to 1 (true) before the pass
    this.device.queue.writeBuffer(this.completionFlagBuffer!, 0, new Uint32Array([1]));

    this.accumPass.execute(
      commandEncoder,
      accumPipeline,
      accumBindGroup,
      renderWidth,
      renderHeight,
      queryActive,
      this.querySet,
    );
    if (!writeToScratch && writeLayerIndex === 0) {
      this.histogramCdfDirty = true;
    }

    const completionSlot = this.completionStagingSlots.find(
      (slot) => !slot.pending && slot.buffer.mapState === 'unmapped',
    );
    if (completionSlot) {
      commandEncoder.copyBufferToBuffer(this.completionFlagBuffer!, 0, completionSlot.buffer, 0, 4);
    }

    if (queryActive) {
      commandEncoder.resolveQuerySet(this.querySet!, 0, 2, this.resolveBuffer!, 0);
      commandEncoder.copyBufferToBuffer(this.resolveBuffer!, 0, this.stagingBuffer!, 0, 16);
      this.isQueryReady = false;
    }

    // Resolve pass: bind group 0 uses the dedicated renderScaleBuffer at binding 1
    // so the resolve shader reads render_scale / cached_layers from that buffer.
    if (
      desc.theme?.coloringMode === 'histogram' &&
      !desc.command.skipHistogramDispatch &&
      !writeToScratch &&
      writeLayerIndex === 0
    ) {
      this.histogramPass.execute(
        commandEncoder,
        this.getCacheLayer2DView(0),
        renderWidth,
        renderHeight,
        desc.context.computeMaxIter,
      );
      this.histogramCdfDirty = false;
    }
    if (desc.command.presentAccum && desc.context.debugViewMode <= 0.5) {
      const presentAccumBg0 = this.presentPass.getPresentAccumBindGroup0(
        this.accumColorTexture.createView(),
      );
      this.presentPass.executePresentAccum(commandEncoder, targetView, presentAccumBg0);
    } else {
      const resolveBindGroup0 = this.presentPass.getResolveCachedBindGroup0(
        this.getCacheArrayView(),
      );
      this.presentPass.execute(commandEncoder, targetView, resolveBindGroup0);
    }

    const submitTimeMs = performance.now();
    const measuredStepLimit = desc.command.stepLimit;
    const measuredIsFirstSlice =
      (!desc.command.loadCheckpoint || desc.command.clearCheckpoint) &&
      desc.command.renderScale >= 1.0;

    this.device.queue.submit([commandEncoder.finish()]);

    if (queryActive && this.stagingBuffer) {
      const staging = this.stagingBuffer;
      staging
        .mapAsync(GPUMapMode.READ)
        .then(() => {
          if (this.isDestroyed || staging !== this.stagingBuffer) {
            try {
              staging.unmap();
            } catch {
              // Ignore if already destroyed
            }
            return;
          }
          const arrayBuffer = staging.getMappedRange();
          const view = new BigInt64Array(arrayBuffer);
          const time = Number(view[1] - view[0]);
          const gpuMs = time / 1000000.0;
          this._mathPassTiming = {
            sampleId: this._mathPassTiming.sampleId + 1,
            gpuMs,
            stepLimit: measuredStepLimit,
            isFirstSlice: measuredIsFirstSlice,
          };
          staging.unmap();
          this.isQueryReady = true;
        })
        .catch(() => {
          this.isQueryReady = true;
        });
    }

    if (completionSlot) {
      completionSlot.pending = true;
      const staging = completionSlot.buffer;
      const readbackEpoch = this.completionEpoch;
      const dispatchSeq = ++this.completionDispatchSeq;
      const useWallClockTiming = this.querySet === null;
      const readback = staging
        .mapAsync(GPUMapMode.READ)
        .then(() => {
          if (this.isDestroyed || !this.completionStagingSlots.includes(completionSlot)) {
            try {
              staging.unmap();
            } catch {
              // Ignore if already destroyed
            }
            return;
          }
          const arr = new Uint32Array(staging.getMappedRange());
          if (
            readbackEpoch === this.completionEpoch &&
            dispatchSeq > this.lastAppliedCompletionSeq
          ) {
            this._isIterationTargetMet = arr[0] === 1;
            this.lastAppliedCompletionSeq = dispatchSeq;
            if (useWallClockTiming) {
              const wallMs = Math.max(0.5, performance.now() - submitTimeMs);
              this._mathPassTiming = {
                sampleId: this._mathPassTiming.sampleId + 1,
                gpuMs: wallMs,
                stepLimit: measuredStepLimit,
                isFirstSlice: measuredIsFirstSlice,
              };
            }
          }
          try {
            staging.unmap();
          } catch {
            // Ignore if destroyed between getMappedRange and unmap
          }
        })
        .catch(() => {
          // Swallow errors when buffer is destroyed mid-flight
        })
        .finally(() => {
          if (completionSlot.readbackPromise === readback) {
            completionSlot.pending = false;
            completionSlot.readbackPromise = null;
          }
        });
      completionSlot.readbackPromise = readback;
    }
  }
}

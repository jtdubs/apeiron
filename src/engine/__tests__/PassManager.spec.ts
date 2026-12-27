import { describe, it, expect, vi } from 'vitest';
import {
  CameraScaleParams_OFFSET_CACHED_LAYERS,
  CameraScaleParams_OFFSET_DRS_HEIGHT,
  CameraScaleParams_OFFSET_DRS_WIDTH,
  CameraScaleParams_SIZE,
  packCameraParams,
  unpackCameraParams,
  unpackResolveUniforms,
  ResolveUniforms_SIZE,
  ResolveUniforms_BYTE_OFFSET_COLOR_PHASE,
  type CameraParams,
  type ResolveUniforms,
} from '../generated/MemoryLayout';
import { AccumulationPass, PassManager } from '../PassManager';
import type { RenderFrameDescriptor } from '../RenderFrameDescriptor';
import type { RenderState } from '../../ui/stores/renderStore';

globalThis.GPUBufferUsage = {
  MAP_READ: 1,
  COPY_SRC: 4,
  COPY_DST: 8,
  UNIFORM: 64,
  STORAGE: 128,
  QUERY_RESOLVE: 512,
} as unknown as typeof GPUBufferUsage;

globalThis.GPUTextureUsage = {
  COPY_SRC: 1,
  TEXTURE_BINDING: 4,
  STORAGE_BINDING: 8,
  RENDER_ATTACHMENT: 16,
} as unknown as typeof GPUTextureUsage;

globalThis.GPUShaderStage = {
  FRAGMENT: 2,
  COMPUTE: 4,
} as unknown as typeof GPUShaderStage;

globalThis.GPUMapMode = {
  READ: 1,
} as unknown as typeof GPUMapMode;

const createMockDevice = () => {
  return {
    createShaderModule: vi.fn().mockReturnValue({}),
    createBuffer: vi.fn().mockReturnValue({}),
    queue: {
      writeBuffer: vi.fn(),
    },
    createComputePipelineAsync: vi
      .fn()
      .mockImplementation(() => Promise.resolve({ getBindGroupLayout: vi.fn() })),
    createBindGroup: vi.fn(),
  } as unknown as GPUDevice;
};

describe('AccumulationPass Pipeline Caching', () => {
  it('creates a compute pipeline when fetched with new constants', async () => {
    const device = createMockDevice();
    const pass = new AccumulationPass(device, 'mock code');

    expect(pass.getPipeline(2.0, 1.0, 0.0)).toBeNull();

    expect(device.createComputePipelineAsync).toHaveBeenCalledTimes(1);
    expect(device.createComputePipelineAsync).toHaveBeenCalledWith({
      layout: 'auto',
      compute: {
        module: expect.anything(),
        entryPoint: 'main_compute',
        constants: { 0: 2.0, 1: 1.0, 2: 0.0 },
      },
    });
  });

  it('returns a cached pipeline when fetched repeatedly with the same constants', async () => {
    const device = createMockDevice();
    const pass = new AccumulationPass(device, 'mock code');

    pass.getPipeline(2.0, 0.0, 0.0);
    await Promise.resolve(); // Flush microtasks to allow promise to resolve

    const pipeline1 = pass.getPipeline(2.0, 0.0, 0.0);
    const pipeline2 = pass.getPipeline(2.0, 0.0, 0.0);

    expect(pipeline1).toBeTruthy();
    expect(pipeline1).toBe(pipeline2);
    expect(device.createComputePipelineAsync).toHaveBeenCalledTimes(1);
  });

  it('creates distinct pipelines for different constants without bleeding', async () => {
    const device = createMockDevice();
    const pass = new AccumulationPass(device, 'mock code');

    pass.getPipeline(2.0, 1.0, 0.0);
    pass.getPipeline(3.0, 1.0, 0.0);
    pass.getPipeline(2.0, 0.0, 0.0);

    await Promise.resolve();

    const pipeline1 = pass.getPipeline(2.0, 1.0, 0.0);
    const pipeline2 = pass.getPipeline(3.0, 1.0, 0.0);
    const pipeline3 = pass.getPipeline(2.0, 0.0, 0.0);

    expect(device.createComputePipelineAsync).toHaveBeenCalledTimes(3);
    expect(pipeline1).not.toBe(pipeline2);
    expect(pipeline1).not.toBe(pipeline3);
  });

  it('precompiles perturbation compute modes (2 and 3) for quadratic exponent in initBackgroundCache', async () => {
    const device = createMockDevice();
    const pass = new AccumulationPass(device, 'mock code');

    pass.initBackgroundCache();
    await Promise.resolve();

    // Perturbation Exp (mode 2) and Perturbation F32 (mode 3) for exponentBranchMode=1 (quadratic)
    expect(pass.getPipeline(1.0, 2.0, 0.0)).toBeTruthy();
    expect(pass.getPipeline(1.0, 3.0, 0.0)).toBeTruthy();
    expect(pass.getPipeline(1.0, 2.0, 1.0)).toBeTruthy();
    expect(pass.getPipeline(1.0, 3.0, 1.0)).toBeTruthy();
  });

  it('reuses shader module and compiled compute pipelines when constructed with shared pipelines', async () => {
    const device = createMockDevice();
    const livePass = new AccumulationPass(device, 'mock code');
    const livePipeline = await livePass.ensurePipeline(1.0, 2.0, 0.0);

    expect(device.createShaderModule).toHaveBeenCalledTimes(1);
    expect(device.createComputePipelineAsync).toHaveBeenCalledTimes(1);

    const offscreenPass = new AccumulationPass(device, 'mock code', livePass.getSharedPipelines());
    const reusedPipeline = await offscreenPass.ensurePipeline(1.0, 2.0, 0.0);

    expect(reusedPipeline).toBe(livePipeline);
    expect(device.createShaderModule).toHaveBeenCalledTimes(1);
    expect(device.createComputePipelineAsync).toHaveBeenCalledTimes(1);
  });
});

describe('CameraParams FloatExp Packing', () => {
  it('packs and unpacks scale_mantissa (f32) and negative scale_exp (i32) losslessly', () => {
    const packed = packCameraParams({
      scale: 0,
      scale_mantissa: 0.75,
      scale_exp: -1661,
      aspect: 1.5,
    });

    const unpacked: CameraParams = {};
    unpackCameraParams(packed, 0, unpacked);

    expect(unpacked.scale_mantissa).toBeCloseTo(0.75, 6);
    expect(unpacked.scale_exp).toBe(-1661);
    expect(unpacked.aspect).toBeCloseTo(1.5, 6);
  });
});

interface Deferred<T = void> {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
}

const createDeferred = <T = void>(): Deferred<T> => {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

interface MockBuffer {
  size: number;
  usage: number;
  mapState: GPUBufferMapState;
  destroy: ReturnType<typeof vi.fn>;
  mapAsync: ReturnType<typeof vi.fn>;
  getMappedRange: ReturnType<typeof vi.fn>;
  unmap: ReturnType<typeof vi.fn>;
  setData: (data: ArrayBuffer) => void;
  setNextMapDeferred: () => Deferred<void>;
}

const createPassManagerTestEnv = (options?: {
  features?: string[];
  disableTimestampQueries?: boolean;
  cacheLayers?: number;
  onCacheLayersChanged?: (layers: number) => void;
  pushErrorScope?: ReturnType<typeof vi.fn>;
  popErrorScope?: ReturnType<typeof vi.fn>;
}) => {
  const createdBuffers: MockBuffer[] = [];

  const createMockBuffer = (desc: GPUBufferDescriptor): MockBuffer => {
    let data: ArrayBuffer = new Uint32Array([1]).buffer;
    let nextDeferred: Deferred<void> | null = null;
    const buf: MockBuffer = {
      size: desc.size,
      usage: desc.usage,
      mapState: 'unmapped',
      setData(nextData: ArrayBuffer) {
        data = nextData;
      },
      setNextMapDeferred() {
        const d = createDeferred<void>();
        nextDeferred = d;
        return d;
      },
      destroy: vi.fn().mockImplementation(() => {
        buf.mapState = 'unmapped';
      }),
      mapAsync: vi.fn().mockImplementation(() => {
        buf.mapState = 'pending';
        const d = nextDeferred;
        nextDeferred = null;
        const p = d ? d.promise : Promise.resolve();
        return p.then(() => {
          buf.mapState = 'mapped';
        });
      }),
      getMappedRange: vi.fn().mockImplementation(() => data),
      unmap: vi.fn().mockImplementation(() => {
        buf.mapState = 'unmapped';
      }),
    };
    createdBuffers.push(buf);
    return buf;
  };

  const mockPipeline = { getBindGroupLayout: vi.fn().mockReturnValue({}) };
  const mockEncoder = {
    beginComputePass: vi.fn().mockReturnValue({
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      dispatchWorkgroups: vi.fn(),
      end: vi.fn(),
    }),
    beginRenderPass: vi.fn().mockReturnValue({
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
      end: vi.fn(),
    }),
    clearBuffer: vi.fn(),
    copyBufferToBuffer: vi.fn(),
    resolveQuerySet: vi.fn(),
    finish: vi.fn().mockReturnValue({}),
  };

  const device = {
    features: new Set<string>(options?.features ?? []),
    createShaderModule: vi.fn().mockReturnValue({}),
    createBuffer: vi.fn().mockImplementation(createMockBuffer),
    createQuerySet: vi.fn().mockReturnValue({ destroy: vi.fn() }),
    createTexture: vi.fn().mockImplementation(() => ({
      createView: vi.fn().mockReturnValue({}),
      destroy: vi.fn(),
    })),
    createBindGroupLayout: vi.fn().mockReturnValue({}),
    createPipelineLayout: vi.fn().mockReturnValue({}),
    createComputePipeline: vi.fn().mockReturnValue(mockPipeline),
    createComputePipelineAsync: vi.fn().mockResolvedValue(mockPipeline),
    createRenderPipeline: vi.fn().mockReturnValue(mockPipeline),
    createBindGroup: vi.fn().mockReturnValue({}),
    createCommandEncoder: vi.fn().mockReturnValue(mockEncoder),
    ...(options?.pushErrorScope ? { pushErrorScope: options.pushErrorScope } : {}),
    ...(options?.popErrorScope ? { popErrorScope: options.popErrorScope } : {}),
    queue: {
      writeBuffer: vi.fn(),
      submit: vi.fn(),
      onSubmittedWorkDone: vi.fn().mockResolvedValue(undefined),
    },
  } as unknown as GPUDevice;

  const pm = new PassManager(device, 16, 16, 'bgra8unorm', 'math', 'resolve', 'hist', {
    disableTimestampQueries: options?.disableTimestampQueries ?? true,
    cacheLayers: options?.cacheLayers,
    onCacheLayersChanged: options?.onCacheLayersChanged,
  });

  const getCompletionStagingBuffers = () =>
    createdBuffers.filter(
      (b) => b.size === 4 && (b.usage & GPUBufferUsage.MAP_READ) === GPUBufferUsage.MAP_READ,
    );

  const getTimestampStagingBuffers = () =>
    createdBuffers.filter(
      (b) => b.size === 16 && (b.usage & GPUBufferUsage.MAP_READ) === GPUBufferUsage.MAP_READ,
    );

  const makeDesc = (loadCheckpoint: boolean): RenderFrameDescriptor => ({
    context: {
      zr: 0,
      zi: 0,
      cr: -0.5,
      ci: 0,
      zoom: 1.5,
      computeMaxIter: 1000,
      paletteMaxIter: 1000,
      sliceAngle: 0,
      exponent: 2,
      effectiveMathMode: 0,
      skipIter: 0,
      debugViewMode: 0,
    },
    command: {
      renderScale: 1.0,
      stepLimit: 500,
      loadCheckpoint,
      clearCheckpoint: false,
      jitterX: 0,
      jitterY: 0,
    },
    theme: { themeVersion: 1 } as RenderState,
  });

  return {
    pm,
    device,
    mockEncoder,
    targetView: {} as GPUTextureView,
    getCompletionStagingBuffers,
    getTimestampStagingBuffers,
    makeDesc,
  };
};

describe('PassManager Completion Epoch Isolation', () => {
  it('resets isIterationTargetMet on fresh !loadCheckpoint dispatch and ignores stale readbacks', async () => {
    const { pm, device, targetView, getCompletionStagingBuffers, makeDesc } =
      createPassManagerTestEnv();
    await Promise.resolve(); // Let background pipeline cache resolve

    const [slot0, slot1] = getCompletionStagingBuffers();
    expect(slot0).toBeDefined();
    expect(slot1).toBeDefined();

    // 1. Frame 1 (previous bookmark): dispatches and starts async completion readback (epoch 1)
    slot0.setData(new Uint32Array([1]).buffer);
    const frame1Map = slot0.setNextMapDeferred();
    pm.render(targetView, 16, 16, makeDesc(false));
    expect(pm.didLastFrameDispatch).toBe(true);
    expect(slot0.mapAsync).toHaveBeenCalledTimes(1);
    expect(device.queue.onSubmittedWorkDone).not.toHaveBeenCalled();

    // 2. Frame 2 (new bookmark jump, !loadCheckpoint) arrives BEFORE epoch 1 readback resolves!
    // Must advance epoch (to 2) and keep isIterationTargetMet = false even when epoch 1 resolves with 1.
    slot1.setData(new Uint32Array([0]).buffer);
    const frame2Map = slot1.setNextMapDeferred();
    pm.render(targetView, 16, 16, makeDesc(false));
    expect(pm.isIterationTargetMet).toBe(false);
    expect(slot1.mapAsync).toHaveBeenCalledTimes(1);

    // Resolve epoch 1 readback (returns [1] = completed, but from stale epoch 1!)
    // and epoch 2 readback (returns [0] = not yet complete).
    frame1Map.resolve();
    frame2Map.resolve();
    await pm.waitForCompletion();

    expect(pm.isIterationTargetMet).toBe(false);

    // 3. Subsequent slice of epoch 2 completes and sets isIterationTargetMet = true
    slot0.setData(new Uint32Array([1]).buffer);
    pm.render(targetView, 16, 16, makeDesc(true));
    await pm.waitForCompletion();
    expect(pm.isIterationTargetMet).toBe(true);

    // 4. Another fresh bookmark jump (!loadCheckpoint, clearCheckpoint=false) immediately clears it
    pm.render(targetView, 16, 16, makeDesc(false));
    expect(pm.isIterationTargetMet).toBe(false);

    pm.destroy();
  });

  it('calls mapAsync immediately without onSubmittedWorkDone for completion and timestamp readbacks', async () => {
    const {
      pm,
      device,
      mockEncoder,
      targetView,
      getCompletionStagingBuffers,
      getTimestampStagingBuffers,
      makeDesc,
    } = createPassManagerTestEnv({
      features: ['timestamp-query'],
      disableTimestampQueries: false,
    });
    await Promise.resolve();

    const [slot0] = getCompletionStagingBuffers();
    const [tsStaging] = getTimestampStagingBuffers();
    expect(tsStaging).toBeDefined();

    tsStaging.setData(new BigInt64Array([1_000_000n, 3_500_000n]).buffer);
    const tsDeferred = tsStaging.setNextMapDeferred();
    const compDeferred = slot0.setNextMapDeferred();

    pm.render(targetView, 16, 16, makeDesc(false));

    expect(device.queue.onSubmittedWorkDone).not.toHaveBeenCalled();
    expect(tsStaging.mapAsync).toHaveBeenCalledTimes(1);
    expect(tsStaging.mapAsync).toHaveBeenCalledWith(GPUMapMode.READ);
    expect(slot0.mapAsync).toHaveBeenCalledTimes(1);
    expect(slot0.mapAsync).toHaveBeenCalledWith(GPUMapMode.READ);

    // While timestamp staging buffer is pending, a second render must not copy into it
    mockEncoder.resolveQuerySet.mockClear();
    pm.render(targetView, 16, 16, makeDesc(true));
    expect(mockEncoder.resolveQuerySet).not.toHaveBeenCalled();

    tsDeferred.resolve();
    compDeferred.resolve();
    await pm.waitForCompletion();

    expect(pm.lastMathPassMs).toBeCloseTo(2.5, 5);
    expect(pm.mathPassTiming.sampleId).toBe(1);

    pm.destroy();
  });

  it('tracks isComputeInFlight and falls back to wall-clock timing when timestamp-query is unavailable', async () => {
    const { pm, device, targetView, getCompletionStagingBuffers, makeDesc } =
      createPassManagerTestEnv({
        features: [],
        disableTimestampQueries: true,
      });
    await Promise.resolve();

    const [slot0] = getCompletionStagingBuffers();
    expect(pm.isComputeInFlight).toBe(false);
    expect(pm.mathPassTiming.gpuMs).toBe(-1);

    slot0.setData(new Uint32Array([1]).buffer);
    const compDeferred = slot0.setNextMapDeferred();

    pm.render(targetView, 16, 16, makeDesc(false));
    expect(pm.isComputeInFlight).toBe(true);
    expect(device.queue.onSubmittedWorkDone).not.toHaveBeenCalled();

    compDeferred.resolve();
    await pm.waitForCompletion();

    expect(pm.isComputeInFlight).toBe(false);
    expect(pm.mathPassTiming.sampleId).toBe(1);
    expect(pm.mathPassTiming.gpuMs).toBeGreaterThanOrEqual(0.5);
    expect(pm.mathPassTiming.stepLimit).toBe(500);
    expect(pm.mathPassTiming.isFirstSlice).toBe(true);

    pm.destroy();
  });

  it('uses both double-buffered completion staging slots on back-to-back frames without skipping copies', async () => {
    const { pm, mockEncoder, targetView, getCompletionStagingBuffers, makeDesc } =
      createPassManagerTestEnv();
    await Promise.resolve();

    const [slot0, slot1] = getCompletionStagingBuffers();
    const d0 = slot0.setNextMapDeferred();
    const d1 = slot1.setNextMapDeferred();

    // Frame 1 uses slot0
    pm.render(targetView, 16, 16, makeDesc(false));
    expect(mockEncoder.copyBufferToBuffer).toHaveBeenCalledTimes(1);
    expect(mockEncoder.copyBufferToBuffer).toHaveBeenLastCalledWith(
      expect.anything(),
      0,
      slot0,
      0,
      4,
    );

    // Frame 2 while slot0 is still in flight uses slot1 (no skipped copy!)
    pm.render(targetView, 16, 16, makeDesc(true));
    expect(mockEncoder.copyBufferToBuffer).toHaveBeenCalledTimes(2);
    expect(mockEncoder.copyBufferToBuffer).toHaveBeenLastCalledWith(
      expect.anything(),
      0,
      slot1,
      0,
      4,
    );

    // Frame 3 while both slots are pending skips copy safely
    pm.render(targetView, 16, 16, makeDesc(true));
    expect(mockEncoder.copyBufferToBuffer).toHaveBeenCalledTimes(2);

    // Resolve slot0 -> slot0 becomes available again for Frame 4
    d0.resolve();
    await new Promise<void>((r) => setTimeout(r, 0));

    pm.render(targetView, 16, 16, makeDesc(true));
    expect(mockEncoder.copyBufferToBuffer).toHaveBeenCalledTimes(3);
    expect(mockEncoder.copyBufferToBuffer).toHaveBeenLastCalledWith(
      expect.anything(),
      0,
      slot0,
      0,
      4,
    );

    d1.resolve();
    await pm.waitForCompletion();
    pm.destroy();
  });

  it('enforces monotonic sequence ordering when same-epoch readbacks resolve out of order', async () => {
    const { pm, targetView, getCompletionStagingBuffers, makeDesc } = createPassManagerTestEnv();
    await Promise.resolve();

    const [slot0, slot1] = getCompletionStagingBuffers();

    // Frame 1 (epoch 1, seq 1) -> returns 1, Frame 2 (epoch 1, seq 2) -> returns 0
    slot0.setData(new Uint32Array([1]).buffer);
    slot1.setData(new Uint32Array([0]).buffer);
    const seq1Map = slot0.setNextMapDeferred();
    const seq2Map = slot1.setNextMapDeferred();

    pm.render(targetView, 16, 16, makeDesc(false));
    pm.render(targetView, 16, 16, makeDesc(true));

    // Resolve seq 2 BEFORE seq 1
    seq2Map.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(pm.isIterationTargetMet).toBe(false);

    // Now seq 1 resolves late with [1] — must NOT overwrite newer seq 2's [0]!
    seq1Map.resolve();
    await pm.waitForCompletion();
    expect(pm.isIterationTargetMet).toBe(false);

    // Reverse check: seq 3 returns 0, seq 4 returns 1; resolve seq 4 first, then seq 3
    slot0.setData(new Uint32Array([0]).buffer);
    slot1.setData(new Uint32Array([1]).buffer);
    const seq3Map = slot0.setNextMapDeferred();
    const seq4Map = slot1.setNextMapDeferred();

    pm.render(targetView, 16, 16, makeDesc(true));
    pm.render(targetView, 16, 16, makeDesc(true));

    seq4Map.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(pm.isIterationTargetMet).toBe(true);

    seq3Map.resolve();
    await pm.waitForCompletion();
    expect(pm.isIterationTargetMet).toBe(true);

    pm.destroy();
  });

  it('safely handles initGBuffer and destroy mid-flight while completion readbacks are pending', async () => {
    const { pm, targetView, getCompletionStagingBuffers, makeDesc } = createPassManagerTestEnv();
    await Promise.resolve();

    // 1. Mid-flight initGBuffer() destroys both old staging buffers and ignores late resolution
    const [oldSlot0, oldSlot1] = getCompletionStagingBuffers();
    oldSlot0.setData(new Uint32Array([1]).buffer);
    oldSlot1.setData(new Uint32Array([1]).buffer);
    const oldMap0 = oldSlot0.setNextMapDeferred();
    const oldMap1 = oldSlot1.setNextMapDeferred();

    pm.render(targetView, 16, 16, makeDesc(false));
    pm.render(targetView, 16, 16, makeDesc(true));

    pm.initGBuffer(32, 32);
    expect(oldSlot0.destroy).toHaveBeenCalledTimes(1);
    expect(oldSlot1.destroy).toHaveBeenCalledTimes(1);

    // Simulate one rejected (destroyed) and one resolved (raced microtask) readback
    oldMap0.reject(new Error('Buffer destroyed'));
    oldMap1.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(pm.isIterationTargetMet).toBe(false);

    // 2. Mid-flight destroy() cleanly destroys both new staging buffers without unhandled rejections
    const allSlots = getCompletionStagingBuffers();
    const [newSlot0, newSlot1] = allSlots.slice(-2);
    newSlot0.setData(new Uint32Array([1]).buffer);
    newSlot1.setData(new Uint32Array([1]).buffer);
    const newMap0 = newSlot0.setNextMapDeferred();
    const newMap1 = newSlot1.setNextMapDeferred();
    newSlot1.unmap.mockImplementation(() => {
      throw new Error('Already destroyed');
    });

    pm.render(targetView, 32, 32, makeDesc(false));
    pm.render(targetView, 32, 32, makeDesc(true));

    pm.destroy();
    expect(newSlot0.destroy).toHaveBeenCalledTimes(1);
    expect(newSlot1.destroy).toHaveBeenCalledTimes(1);

    newMap0.reject(new Error('Buffer destroyed'));
    newMap1.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(pm.isIterationTargetMet).toBe(false);
    expect(await pm.waitForCompletion()).toBe(false);
  });
});

describe('PassManager ResolveUniforms Packing', () => {
  it('keeps ResolveUniforms at 32 words (128 bytes) and packs log-de, oklch, and 3d-topography AO/rim params', async () => {
    expect(ResolveUniforms_SIZE).toBe(32);

    const { pm, device, targetView, makeDesc } = createPassManagerTestEnv();
    await Promise.resolve();

    const writeBufferMock = device.queue.writeBuffer as ReturnType<typeof vi.fn>;

    const renderWithTheme = (themeOverrides: Partial<RenderState>, version: number) => {
      writeBufferMock.mockClear();
      const desc = makeDesc(false);
      desc.command.resolveOnly = true;
      desc.theme = {
        themeVersion: version,
        paletteA: [0.5, 0.5, 0.5],
        paletteB: [0.5, 0.5, 0.5],
        paletteC: [1.0, 1.0, 1.0],
        paletteD: [0.0, 0.33, 0.67],
        coloringMode: 'iteration',
        colorSpace: 'srgb',
        surfaceMode: '3d-topography',
        aoStrength: 0.35,
        rimIntensity: 0.25,
        ...themeOverrides,
      } as RenderState;

      pm.render(targetView, 16, 16, desc);

      const fullResolveWrite = writeBufferMock.mock.calls.find(
        (call) =>
          call[1] === 0 &&
          call[2] instanceof ArrayBuffer &&
          call[2].byteLength === ResolveUniforms_SIZE * 4,
      );
      expect(fullResolveWrite).toBeDefined();
      const unpacked: ResolveUniforms = {};
      unpackResolveUniforms(new Float32Array(fullResolveWrite![2] as ArrayBuffer), 0, unpacked);
      return unpacked;
    };

    const u1 = renderWithTheme(
      {
        coloringMode: 'log-de',
        colorSpace: 'oklch',
        surfaceMode: '3d-topography',
        aoStrength: 0.72,
        rimIntensity: 0.48,
      },
      10,
    );
    expect(u1.coloring_mode).toBe(4.0);
    expect(u1.color_space).toBe(1.0);
    expect(u1.surface_mode).toBe(1.0);
    expect(u1.surface_param_a).toBeCloseTo(0.72, 6);
    expect(u1.surface_param_b).toBeCloseTo(0.48, 6);

    const u2 = renderWithTheme(
      {
        coloringMode: 'histogram',
        colorSpace: 'srgb',
        surfaceMode: '3d-topography',
        aoStrength: undefined,
        rimIntensity: undefined,
      },
      11,
    );
    expect(u2.coloring_mode).toBe(3.0);
    expect(u2.color_space).toBe(0.0);
    expect(u2.surface_param_a).toBeCloseTo(0.35, 6);
    expect(u2.surface_param_b).toBeCloseTo(0.25, 6);

    expect(renderWithTheme({ coloringMode: 'banded' }, 12).coloring_mode).toBe(2.0);
    expect(renderWithTheme({ coloringMode: 'stripe' }, 13).coloring_mode).toBe(1.0);
    expect(renderWithTheme({ coloringMode: 'iteration' }, 14).coloring_mode).toBe(0.0);

    pm.destroy();
  });

  it('writes 4-byte colorPhaseOverride without repacking theme and restores base colorPhase when cleared', async () => {
    const { pm, device, targetView, makeDesc } = createPassManagerTestEnv();
    await Promise.resolve();

    const writeBufferMock = device.queue.writeBuffer as ReturnType<typeof vi.fn>;
    const baseTheme = {
      themeVersion: 1,
      paletteA: [0.5, 0.5, 0.5],
      paletteB: [0.5, 0.5, 0.5],
      paletteC: [1.0, 1.0, 1.0],
      paletteD: [0.0, 0.33, 0.67],
      coloringMode: 'iteration',
      colorSpace: 'srgb',
      surfaceMode: '3d-topography',
      colorPhase: 0.15,
    } as RenderState;

    // 1. Initial frame packs full ResolveUniforms (themeVersion = 1)
    const desc1 = makeDesc(false);
    desc1.command.resolveOnly = true;
    desc1.theme = baseTheme;
    pm.render(targetView, 16, 16, desc1);

    // 2. Frame with colorPhaseOverride = 0.62 and SAME themeVersion = 1
    writeBufferMock.mockClear();
    const desc2 = makeDesc(false);
    desc2.command.resolveOnly = true;
    desc2.command.colorPhaseOverride = 0.62;
    desc2.theme = baseTheme;
    pm.render(targetView, 16, 16, desc2);

    const fullWrites2 = writeBufferMock.mock.calls.filter(
      (call) =>
        call[1] === 0 &&
        call[2] instanceof ArrayBuffer &&
        call[2].byteLength === ResolveUniforms_SIZE * 4,
    );
    expect(fullWrites2).toHaveLength(0);

    const phaseWrites2 = writeBufferMock.mock.calls.filter(
      (call) => call[1] === ResolveUniforms_BYTE_OFFSET_COLOR_PHASE,
    );
    expect(phaseWrites2).toHaveLength(1);
    expect((phaseWrites2[0][2] as ArrayBuffer).byteLength).toBe(4);
    expect(new Float32Array(phaseWrites2[0][2] as ArrayBuffer)[0]).toBeCloseTo(0.62, 6);

    // 3. Frame with colorPhaseOverride cleared (undefined) and SAME themeVersion = 1
    //    MUST restore base theme.colorPhase (0.15) via 4-byte write!
    writeBufferMock.mockClear();
    const desc3 = makeDesc(false);
    desc3.command.resolveOnly = true;
    desc3.theme = baseTheme;
    pm.render(targetView, 16, 16, desc3);

    const phaseWrites3 = writeBufferMock.mock.calls.filter(
      (call) => call[1] === ResolveUniforms_BYTE_OFFSET_COLOR_PHASE,
    );
    expect(phaseWrites3).toHaveLength(1);
    expect(new Float32Array(phaseWrites3[0][2] as ArrayBuffer)[0]).toBeCloseTo(0.15, 6);

    // 4. Next frame with no override and SAME themeVersion = 1 does NOT redundantly write color_phase
    writeBufferMock.mockClear();
    pm.render(targetView, 16, 16, desc3);
    const phaseWrites4 = writeBufferMock.mock.calls.filter(
      (call) => call[1] === ResolveUniforms_BYTE_OFFSET_COLOR_PHASE,
    );
    expect(phaseWrites4).toHaveLength(0);

    pm.destroy();
  });
});

describe('PassManager Linear Accumulation Pipeline', () => {
  it('allocates, resizes, and destroys rgba16float accumColorTexture and creates all 4 presentation pipelines', () => {
    const { pm, device } = createPassManagerTestEnv();
    const createTextureMock = device.createTexture as ReturnType<typeof vi.fn>;
    const createRenderPipelineMock = device.createRenderPipeline as ReturnType<typeof vi.fn>;

    // 4 presentation pipelines: fs_main, fs_commit_cached, fs_accum_linear, fs_present_accum
    expect(createRenderPipelineMock).toHaveBeenCalledTimes(4);
    const commitCachedPipeDesc = createRenderPipelineMock.mock.calls.find(
      (call) => call[0]?.fragment?.entryPoint === 'fs_commit_cached',
    )?.[0];
    expect(commitCachedPipeDesc).toBeDefined();
    expect(commitCachedPipeDesc.fragment.targets[0].format).toBe('rgba16float');
    expect(commitCachedPipeDesc.fragment.targets[0].blend).toEqual({
      color: { operation: 'add', srcFactor: 'one', dstFactor: 'one' },
      alpha: { operation: 'add', srcFactor: 'one', dstFactor: 'one' },
    });

    const accumPipeDesc = createRenderPipelineMock.mock.calls.find(
      (call) => call[0]?.fragment?.entryPoint === 'fs_accum_linear',
    )?.[0];
    expect(accumPipeDesc).toBeDefined();
    expect(accumPipeDesc.fragment.targets[0].format).toBe('rgba16float');
    expect(accumPipeDesc.fragment.targets[0].blend).toEqual({
      color: { operation: 'add', srcFactor: 'one', dstFactor: 'one' },
      alpha: { operation: 'add', srcFactor: 'one', dstFactor: 'one' },
    });

    const accumTex1 = pm.getAccumColorTexture();
    expect(accumTex1).not.toBeNull();
    const rgba16Calls = createTextureMock.mock.calls.filter(
      (call) => call[0]?.format === 'rgba16float',
    );
    expect(rgba16Calls).toHaveLength(1);
    expect(rgba16Calls[0][0].size).toEqual([16, 16, 1]);

    // Resize destroys old accumColorTexture and allocates a new one
    pm.initGBuffer(32, 24);
    expect(
      (accumTex1 as unknown as { destroy: ReturnType<typeof vi.fn> }).destroy,
    ).toHaveBeenCalledTimes(1);
    const accumTex2 = pm.getAccumColorTexture();
    expect(accumTex2).not.toBeNull();

    // destroy() tears down accumColorTexture and nulls getter
    pm.destroy();
    expect(
      (accumTex2 as unknown as { destroy: ReturnType<typeof vi.fn> }).destroy,
    ).toHaveBeenCalledTimes(1);
    expect(pm.getAccumColorTexture()).toBeNull();
  });

  it('uses clearValue alpha=0 when clearAccum=true and loadOp=load when clearAccum=false, and commits before compute', async () => {
    const { pm, mockEncoder, targetView, makeDesc } = createPassManagerTestEnv();
    await Promise.resolve();

    // 1. Sample 0 compute into g_buffer_0
    const s0 = makeDesc(false);
    s0.command.writeToScratch = false;
    pm.render(targetView, 16, 16, s0);

    // 2. Commit Sample 0 (clearAccum=true) while starting Sample 1 in scratch (writeToScratch=true)
    const callOrder: string[] = [];
    mockEncoder.beginRenderPass.mockClear();
    mockEncoder.beginRenderPass.mockImplementation((desc: GPURenderPassDescriptor) => {
      callOrder.push(
        `render:${(desc.colorAttachments as GPURenderPassColorAttachment[])[0]?.loadOp}`,
      );
      return {
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        draw: vi.fn(),
        end: vi.fn(),
      };
    });
    mockEncoder.beginComputePass.mockImplementation(() => {
      callOrder.push('compute');
      return {
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        dispatchWorkgroups: vi.fn(),
        end: vi.fn(),
      };
    });

    const s1 = makeDesc(false);
    s1.command.writeToScratch = true;
    s1.command.commitAccumSample = true;
    s1.command.commitFromScratch = false;
    s1.command.clearAccum = true;
    s1.command.presentAccum = true;
    pm.render(targetView, 16, 16, s1);

    // Must commit (render:clear) BEFORE compute, then present (render:clear)
    expect(callOrder).toEqual(['render:clear', 'compute', 'render:clear']);
    const firstRenderDesc = mockEncoder.beginRenderPass.mock.calls[0][0] as GPURenderPassDescriptor;
    const firstAttachment = (firstRenderDesc.colorAttachments as GPURenderPassColorAttachment[])[0];
    expect(firstAttachment.loadOp).toBe('clear');
    expect(firstAttachment.clearValue).toEqual({ r: 0, g: 0, b: 0, a: 0 });

    // 3. Final resolveOnly commit with clearAccum=false must use loadOp='load'
    callOrder.length = 0;
    mockEncoder.beginRenderPass.mockClear();
    const finalCommit = makeDesc(false);
    finalCommit.command.resolveOnly = true;
    finalCommit.command.commitAccumSample = true;
    finalCommit.command.commitFromScratch = true;
    finalCommit.command.clearAccum = false;
    finalCommit.command.presentAccum = true;
    pm.render(targetView, 16, 16, finalCommit);

    expect(callOrder).toEqual(['render:load', 'render:clear']);

    pm.destroy();
  });

  it('bypasses presentAccum when debugViewMode > 0.5 and skips commitAccumSample when pipeline is cold', async () => {
    const { pm, device, mockEncoder, targetView, makeDesc } = createPassManagerTestEnv();
    await Promise.resolve();

    const createRenderPipelineMock = device.createRenderPipeline as ReturnType<typeof vi.fn>;
    const fsMainPipeline = createRenderPipelineMock.mock.results[0].value;
    const fsCommitCachedPipeline = createRenderPipelineMock.mock.results[1].value;
    const fsAccumLinearPipeline = createRenderPipelineMock.mock.results[2].value;
    const fsPresentAccumPipeline = createRenderPipelineMock.mock.results[3].value;

    // Give each render pipeline a distinct mock identity
    const resolvePipe = { id: 'fs_main' };
    const commitCachedPipe = { id: 'fs_commit_cached' };
    const accumPipe = { id: 'fs_accum_linear' };
    const presentPipe = { id: 'fs_present_accum' };
    expect(fsMainPipeline).toBeDefined();
    expect(fsCommitCachedPipeline).toBeDefined();
    expect(fsAccumLinearPipeline).toBeDefined();
    expect(fsPresentAccumPipeline).toBeDefined();
    // Recreate a PassManager with distinct pipeline objects so setPipeline calls can be asserted directly
    createRenderPipelineMock.mockReset();
    createRenderPipelineMock
      .mockReturnValueOnce(resolvePipe)
      .mockReturnValueOnce(commitCachedPipe)
      .mockReturnValueOnce(accumPipe)
      .mockReturnValueOnce(presentPipe);

    const pmDistinct = new PassManager(device, 16, 16, 'bgra8unorm', 'math', 'resolve', 'hist', {
      disableTimestampQueries: true,
    });
    await Promise.resolve();

    // Prime _hasEverAccumulated with Sample 0
    const s0 = makeDesc(false);
    s0.command.writeToScratch = false;
    pmDistinct.render(targetView, 16, 16, s0);
    const gBuffer0 = pmDistinct.getActiveGBuffer();

    // Write to scratch updates getActiveGBuffer deterministically
    const s1 = makeDesc(false);
    s1.command.writeToScratch = true;
    pmDistinct.render(targetView, 16, 16, s1);
    const gBufferScratch = pmDistinct.getActiveGBuffer();
    expect(gBufferScratch).not.toBe(gBuffer0);

    // 1. debugViewMode > 0.5 MUST bypass presentAccum (uses fs_main, never fs_present_accum)
    const usedPipelines: unknown[] = [];
    mockEncoder.beginRenderPass.mockImplementation(() => ({
      setPipeline: vi.fn((p: unknown) => usedPipelines.push(p)),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
      end: vi.fn(),
    }));

    const debugDesc = makeDesc(false);
    debugDesc.context.debugViewMode = 1;
    debugDesc.command.resolveOnly = true;
    debugDesc.command.presentAccum = true;
    pmDistinct.render(targetView, 16, 16, debugDesc);
    expect(usedPipelines).toEqual([resolvePipe]);

    // 2. Cold compute pipeline (!accumPipeline) MUST skip commitAccumSample and set didLastFrameDispatch=false
    usedPipelines.length = 0;
    const coldDeferred = createDeferred<GPUComputePipeline>();
    (device.createComputePipelineAsync as ReturnType<typeof vi.fn>).mockReturnValueOnce(
      coldDeferred.promise,
    );

    const coldDesc = makeDesc(false);
    // Request a non-precompiled combination (exponent 2.5 -> branchMode 0, mathMode 2)
    coldDesc.context.exponent = 2.5;
    coldDesc.context.effectiveMathMode = 2;
    coldDesc.command.writeToScratch = true;
    coldDesc.command.commitAccumSample = true;
    coldDesc.command.clearAccum = true;
    coldDesc.command.presentAccum = true;
    pmDistinct.render(targetView, 16, 16, coldDesc);

    expect(pmDistinct.didLastFrameDispatch).toBe(false);
    expect(usedPipelines).not.toContain(accumPipe);
    expect(usedPipelines).toEqual([presentPipe]);

    pmDistinct.destroy();
    pm.destroy();
  });

  it('allocates K-layer cache texture with explicit 2d/2d-array views, packs cached_layers, and runs fs_commit_cached', async () => {
    const { pm, device, mockEncoder, targetView, makeDesc } = createPassManagerTestEnv({
      cacheLayers: 4,
    });
    await Promise.resolve();

    expect(pm.getCacheLayers()).toBe(4);
    const createTextureMock = device.createTexture as ReturnType<typeof vi.fn>;
    const cacheTexCall = createTextureMock.mock.calls.find(
      (call) => call[0]?.format === 'rgba32float' && call[0]?.size?.[2] === 4,
    );
    expect(cacheTexCall).toBeDefined();
    const cacheTex = createTextureMock.mock.results[
      createTextureMock.mock.calls.indexOf(cacheTexCall!)
    ].value as { createView: ReturnType<typeof vi.fn> };

    const writeBufferMock = device.queue.writeBuffer as ReturnType<typeof vi.fn>;

    // Sample 0 into layer 0
    const s0 = makeDesc(false);
    s0.command.writeToScratch = false;
    s0.command.writeLayerIndex = 0;
    s0.command.presentCachedCount = 1;
    pm.render(targetView, 16, 16, s0);

    expect(cacheTex.createView).toHaveBeenCalledWith({
      dimension: '2d',
      baseArrayLayer: 0,
      arrayLayerCount: 1,
    });
    expect(cacheTex.createView).toHaveBeenCalledWith({
      dimension: '2d-array',
      baseArrayLayer: 0,
      arrayLayerCount: 4,
    });

    // Sample 2 into layer 2, live preview with presentCachedCount = 3
    cacheTex.createView.mockClear();
    writeBufferMock.mockClear();
    const s2 = makeDesc(false);
    s2.command.writeToScratch = false;
    s2.command.writeLayerIndex = 2;
    s2.command.presentCachedCount = 3;
    pm.render(targetView, 16, 16, s2);

    expect(cacheTex.createView).toHaveBeenCalledWith({
      dimension: '2d',
      baseArrayLayer: 2,
      arrayLayerCount: 1,
    });
    const scaleWrite = writeBufferMock.mock.calls.find(
      (call) => call[2] instanceof ArrayBuffer && call[2].byteLength === CameraScaleParams_SIZE * 4,
    );
    expect(scaleWrite).toBeDefined();
    const scaleWords = new Uint32Array(scaleWrite![2] as ArrayBuffer);
    expect(scaleWords[CameraScaleParams_OFFSET_CACHED_LAYERS]).toBe(3);
    expect(scaleWords[CameraScaleParams_OFFSET_DRS_WIDTH]).toBe(16);
    expect(scaleWords[CameraScaleParams_OFFSET_DRS_HEIGHT]).toBe(16);

    // Commit 4 cached layers in 1 draw via fs_commit_cached on resolveOnly
    writeBufferMock.mockClear();
    mockEncoder.beginRenderPass.mockClear();
    const commitCmd = makeDesc(false);
    commitCmd.command.resolveOnly = true;
    commitCmd.command.commitCachedCount = 4;
    commitCmd.command.clearAccum = true;
    commitCmd.command.presentAccum = true;
    pm.render(targetView, 16, 16, commitCmd);

    const commitScaleWrite = writeBufferMock.mock.calls.find(
      (call) => call[2] instanceof ArrayBuffer && call[2].byteLength === CameraScaleParams_SIZE * 4,
    );
    const commitScaleWords = new Uint32Array(commitScaleWrite![2] as ArrayBuffer);
    expect(commitScaleWords[CameraScaleParams_OFFSET_CACHED_LAYERS]).toBe(4);
    expect(commitScaleWords[CameraScaleParams_OFFSET_DRS_WIDTH]).toBe(16);
    expect(commitScaleWords[CameraScaleParams_OFFSET_DRS_HEIGHT]).toBe(16);
    expect(mockEncoder.beginRenderPass).toHaveBeenCalledTimes(2); // fs_commit_cached + fs_present_accum

    pm.destroy();
  });

  it('falls back cleanly to cacheLayers = 1 when async out-of-memory error scope triggers', async () => {
    const oomDeferred = createDeferred<GPUError | null>();
    const pushErrorScope = vi.fn();
    const popErrorScope = vi.fn().mockReturnValue(oomDeferred.promise);
    const onCacheLayersChanged = vi.fn();

    const { pm } = createPassManagerTestEnv({
      cacheLayers: 4,
      onCacheLayersChanged,
      pushErrorScope,
      popErrorScope,
    });

    expect(pm.getCacheLayers()).toBe(4);
    expect(pushErrorScope).toHaveBeenCalledWith('out-of-memory');
    expect(popErrorScope).toHaveBeenCalledTimes(1);

    // Simulate GPU reporting out-of-memory asynchronously
    oomDeferred.resolve({ message: 'OOM allocating 4-layer cache' } as GPUError);
    await Promise.resolve();
    await Promise.resolve();

    expect(pm.getCacheLayers()).toBe(1);
    expect(onCacheLayersChanged).toHaveBeenCalledTimes(1);
    expect(onCacheLayersChanged).toHaveBeenCalledWith(1);

    pm.destroy();
  });

  it('skips background precompilation and reuses shared compute pipelines when configured for offscreen renders', async () => {
    const { pm: livePm, device } = createPassManagerTestEnv();
    await Promise.resolve();
    const initialCompileCount = (device.createComputePipelineAsync as ReturnType<typeof vi.fn>).mock
      .calls.length;
    expect(initialCompileCount).toBe(16);

    const shared = livePm.getSharedAccumulationPipelines();
    const offscreenPm = new PassManager(device, 320, 200, 'rgba8unorm', 'math', 'resolve', 'hist', {
      disableTimestampQueries: true,
      skipBackgroundPrecompile: true,
      sharedAccumulationPipelines: shared,
    });

    // Zero additional compute pipelines compiled during construction or ensurePipeline
    expect(device.createComputePipelineAsync).toHaveBeenCalledTimes(initialCompileCount);
    await offscreenPm.ensurePipeline(1.0, 0.0, 0.0);
    await offscreenPm.ensurePipeline(1.0, 2.0, 0.0);
    expect(device.createComputePipelineAsync).toHaveBeenCalledTimes(initialCompileCount);

    offscreenPm.destroy();
    livePm.destroy();
  });
});

import { describe, it, expect, vi } from 'vitest';
import { packCameraParams, unpackCameraParams, type CameraParams } from '../generated/MemoryLayout';
import { AccumulationPass, PassManager } from '../PassManager';
import type { RenderFrameDescriptor } from '../RenderFrameDescriptor';
import type { RenderState } from '../../ui/stores/renderStore';

globalThis.GPUBufferUsage = {
  MAP_READ: 1,
  COPY_SRC: 4,
  COPY_DST: 8,
  UNIFORM: 64,
  STORAGE: 128,
} as unknown as typeof GPUBufferUsage;

globalThis.GPUTextureUsage = {
  COPY_SRC: 1,
  TEXTURE_BINDING: 4,
  STORAGE_BINDING: 8,
  RENDER_ATTACHMENT: 16,
} as unknown as typeof GPUTextureUsage;

globalThis.GPUShaderStage = {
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

describe('PassManager Completion Epoch Isolation', () => {
  it('resets isIterationTargetMet on fresh !loadCheckpoint dispatch and ignores stale readbacks', async () => {
    let resolveWorkDone!: () => void;
    let workDonePromise = new Promise<void>((r) => {
      resolveWorkDone = r;
    });
    const stagingData = new Uint32Array([1]);

    const mockBuffer = () => ({
      size: 64,
      mapState: 'unmapped',
      destroy: vi.fn(),
      mapAsync: vi.fn().mockResolvedValue(undefined),
      getMappedRange: vi.fn().mockReturnValue(stagingData.buffer),
      unmap: vi.fn(),
    });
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
      finish: vi.fn().mockReturnValue({}),
    };

    const device = {
      features: new Set<string>(),
      createShaderModule: vi.fn().mockReturnValue({}),
      createBuffer: vi.fn().mockImplementation(mockBuffer),
      createTexture: vi.fn().mockReturnValue({
        createView: vi.fn().mockReturnValue({}),
        destroy: vi.fn(),
      }),
      createBindGroupLayout: vi.fn().mockReturnValue({}),
      createPipelineLayout: vi.fn().mockReturnValue({}),
      createComputePipeline: vi.fn().mockReturnValue(mockPipeline),
      createComputePipelineAsync: vi.fn().mockResolvedValue(mockPipeline),
      createRenderPipeline: vi.fn().mockReturnValue(mockPipeline),
      createBindGroup: vi.fn().mockReturnValue({}),
      createCommandEncoder: vi.fn().mockReturnValue(mockEncoder),
      queue: {
        writeBuffer: vi.fn(),
        submit: vi.fn(),
        onSubmittedWorkDone: vi.fn().mockImplementation(() => workDonePromise),
      },
    } as unknown as GPUDevice;

    const pm = new PassManager(device, 16, 16, 'bgra8unorm', 'math', 'resolve', 'hist', {
      disableTimestampQueries: true,
    });
    await Promise.resolve(); // Let background pipeline cache resolve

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
        advancePingPong: !loadCheckpoint,
        clearCheckpoint: false,
        blendWeight: 0.0,
        jitterX: 0,
        jitterY: 0,
      },
      theme: { themeVersion: 1 } as RenderState,
    });

    const targetView = {} as GPUTextureView;

    // 1. Frame 1 (previous bookmark): dispatches and starts async completion readback (epoch 1)
    pm.render(targetView, 16, 16, makeDesc(false));
    expect(pm.didLastFrameDispatch).toBe(true);

    // 2. Frame 2 (new bookmark jump, !loadCheckpoint) arrives BEFORE epoch 1 readback resolves!
    // Must advance epoch (to 2) and keep isIterationTargetMet = false even when epoch 1 resolves with 1.
    pm.render(targetView, 16, 16, makeDesc(false));
    expect(pm.isIterationTargetMet).toBe(false);

    // Resolve epoch 1 readback (returns [1] = completed, but from stale epoch 1!)
    resolveWorkDone();
    await pm.waitForCompletion();

    expect(pm.isIterationTargetMet).toBe(false);

    // 3. Subsequent slice of epoch 2 completes and sets isIterationTargetMet = true
    workDonePromise = Promise.resolve();
    pm.render(targetView, 16, 16, makeDesc(true));
    await pm.waitForCompletion();
    expect(pm.isIterationTargetMet).toBe(true);

    // 4. Another fresh bookmark jump (!loadCheckpoint, clearCheckpoint=false) immediately clears it
    pm.render(targetView, 16, 16, makeDesc(false));
    expect(pm.isIterationTargetMet).toBe(false);

    pm.destroy();
  });
});

import { describe, it, expect, vi } from 'vitest';
import { packCameraParams, unpackCameraParams, type CameraParams } from '../generated/MemoryLayout';
import { AccumulationPass } from '../PassManager';

globalThis.GPUBufferUsage = {
  UNIFORM: 64,
  COPY_DST: 8,
  STORAGE: 128,
} as unknown as typeof GPUBufferUsage;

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

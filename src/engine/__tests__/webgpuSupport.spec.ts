import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  MIN_STORAGE_BUFFERS_PER_SHADER_STAGE,
  WebGPUInitError,
  checkAdapterLimits,
  checkWebGPUEnvironment,
  classifyWebGPUError,
  createWebGPUErrorInfo,
  type WebGPUErrorCode,
} from '../webgpuSupport';
import { initEngine } from '../initEngine';

const ALL_ERROR_CODES: WebGPUErrorCode[] = [
  'insecure-context',
  'unsupported-browser',
  'no-adapter',
  'insufficient-limits',
  'device-request-failed',
  'context-failed',
  'device-lost',
];

function createMockDevice(lostPromise?: Promise<GPUDeviceLostInfo>): GPUDevice {
  return {
    lost: lostPromise ?? new Promise<GPUDeviceLostInfo>(() => {}),
    destroy: vi.fn(),
  } as unknown as GPUDevice;
}

function createMockAdapter(
  overrides: {
    maxStorageBuffersPerShaderStage?: number;
    requestDevice?: ReturnType<typeof vi.fn>;
  } = {},
): GPUAdapter {
  const maxStorageBuffersPerShaderStage =
    overrides.maxStorageBuffersPerShaderStage ?? MIN_STORAGE_BUFFERS_PER_SHADER_STAGE + 1;
  return {
    features: new Set<string>(),
    limits: {
      maxStorageBufferBindingSize: 134_217_728,
      maxBufferSize: 268_435_456,
      maxStorageBuffersPerShaderStage,
    },
    requestDevice: overrides.requestDevice ?? vi.fn().mockResolvedValue(createMockDevice()),
  } as unknown as GPUAdapter;
}

describe('webgpuSupport pure diagnostics', () => {
  it('defines structured metadata for all 7 error codes', () => {
    for (const code of ALL_ERROR_CODES) {
      const info = createWebGPUErrorInfo(code);
      expect(info.code).toBe(code);
      expect(info.title.length).toBeGreaterThan(0);
      expect(info.summary.length).toBeGreaterThan(0);
      expect(info.technicalDetails.length).toBeGreaterThan(0);
      expect(typeof info.recoverable).toBe('boolean');
    }

    expect(createWebGPUErrorInfo('insecure-context').recoverable).toBe(false);
    expect(createWebGPUErrorInfo('unsupported-browser').recoverable).toBe(false);
    expect(createWebGPUErrorInfo('insufficient-limits').recoverable).toBe(false);
    expect(createWebGPUErrorInfo('no-adapter').recoverable).toBe(true);
    expect(createWebGPUErrorInfo('device-request-failed').recoverable).toBe(true);
    expect(createWebGPUErrorInfo('context-failed').recoverable).toBe(true);
    expect(createWebGPUErrorInfo('device-lost').recoverable).toBe(true);
  });

  it('classifies environment presence and secure context', () => {
    expect(checkWebGPUEnvironment({ hasGpu: true, isSecureContext: true })).toBeNull();
    expect(checkWebGPUEnvironment({ hasGpu: true, isSecureContext: undefined })).toBeNull();

    const insecure = checkWebGPUEnvironment({ hasGpu: false, isSecureContext: false });
    expect(insecure?.code).toBe('insecure-context');

    const unsupported = checkWebGPUEnvironment({ hasGpu: false, isSecureContext: true });
    expect(unsupported?.code).toBe('unsupported-browser');

    const headlessNoGpu = checkWebGPUEnvironment({ hasGpu: false, isSecureContext: undefined });
    expect(headlessNoGpu?.code).toBe('unsupported-browser');
  });

  it('validates adapter storage buffer limits against MIN_STORAGE_BUFFERS_PER_SHADER_STAGE', () => {
    expect(MIN_STORAGE_BUFFERS_PER_SHADER_STAGE).toBe(7);
    expect(checkAdapterLimits({ maxStorageBuffersPerShaderStage: 8 })).toBeNull();
    expect(checkAdapterLimits({ maxStorageBuffersPerShaderStage: 7 })).toBeNull();

    const err = checkAdapterLimits({ maxStorageBuffersPerShaderStage: 4 });
    expect(err?.code).toBe('insufficient-limits');
    expect(err?.technicalDetails).toContain('4');
    expect(err?.technicalDetails).toContain('7');
  });

  it('classifies WebGPUInitError and raw errors deterministically', () => {
    const wrapped = new WebGPUInitError(createWebGPUErrorInfo('no-adapter', 'custom detail'));
    expect(classifyWebGPUError(wrapped, { hasGpu: true })).toEqual(wrapped.info);

    expect(
      classifyWebGPUError(new Error('missing'), { hasGpu: false, isSecureContext: false }).code,
    ).toBe('insecure-context');

    expect(
      classifyWebGPUError(new Error('missing'), { hasGpu: false, isSecureContext: true }).code,
    ).toBe('unsupported-browser');

    expect(
      classifyWebGPUError(new Error('GPU device lost unexpectedly'), { hasGpu: true }).code,
    ).toBe('device-lost');

    expect(classifyWebGPUError(new Error('Failed to find adapter'), { hasGpu: true }).code).toBe(
      'no-adapter',
    );

    expect(
      classifyWebGPUError(new Error('Failed to get webgpu context'), { hasGpu: true }).code,
    ).toBe('context-failed');

    expect(
      classifyWebGPUError(new Error('Exceeded storage buffer limits'), { hasGpu: true }).code,
    ).toBe('insufficient-limits');

    expect(classifyWebGPUError(new Error('Something unexpected'), { hasGpu: true }).code).toBe(
      'device-request-failed',
    );
  });
});

describe('initEngine WebGPU error & device.lost lifecycle', () => {
  const originalGpuDescriptor = Object.getOwnPropertyDescriptor(navigator, 'gpu');
  const originalSecureContextDescriptor = Object.getOwnPropertyDescriptor(
    window,
    'isSecureContext',
  );

  const setNavigatorGpu = (value: unknown) => {
    Object.defineProperty(navigator, 'gpu', {
      configurable: true,
      writable: true,
      value,
    });
  };

  const setIsSecureContext = (value: boolean) => {
    Object.defineProperty(window, 'isSecureContext', {
      configurable: true,
      value,
    });
  };

  afterEach(() => {
    if (originalGpuDescriptor) {
      Object.defineProperty(navigator, 'gpu', originalGpuDescriptor);
    } else {
      delete (navigator as unknown as Record<string, unknown>).gpu;
    }

    if (originalSecureContextDescriptor) {
      Object.defineProperty(window, 'isSecureContext', originalSecureContextDescriptor);
    }
    vi.restoreAllMocks();
  });

  it('throws insecure-context when navigator.gpu is missing on an insecure origin', async () => {
    setNavigatorGpu(undefined);
    setIsSecureContext(false);

    await expect(initEngine()).rejects.toSatisfy(
      (err: unknown) => err instanceof WebGPUInitError && err.info.code === 'insecure-context',
    );
  });

  it('throws unsupported-browser when navigator.gpu is missing on a secure origin', async () => {
    setNavigatorGpu(undefined);
    setIsSecureContext(true);

    await expect(initEngine()).rejects.toSatisfy(
      (err: unknown) => err instanceof WebGPUInitError && err.info.code === 'unsupported-browser',
    );
  });

  it('throws no-adapter when requestAdapter returns null or rejects', async () => {
    setIsSecureContext(true);
    setNavigatorGpu({
      requestAdapter: vi.fn().mockResolvedValue(null),
      getPreferredCanvasFormat: vi.fn().mockReturnValue('bgra8unorm'),
    });

    await expect(initEngine()).rejects.toSatisfy(
      (err: unknown) => err instanceof WebGPUInitError && err.info.code === 'no-adapter',
    );

    setNavigatorGpu({
      requestAdapter: vi.fn().mockRejectedValue(new Error('driver crash')),
      getPreferredCanvasFormat: vi.fn().mockReturnValue('bgra8unorm'),
    });

    await expect(initEngine()).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof WebGPUInitError &&
        err.info.code === 'no-adapter' &&
        err.info.technicalDetails.includes('driver crash'),
    );
  });

  it('throws insufficient-limits when adapter maxStorageBuffersPerShaderStage < 7', async () => {
    setIsSecureContext(true);
    setNavigatorGpu({
      requestAdapter: vi
        .fn()
        .mockResolvedValue(createMockAdapter({ maxStorageBuffersPerShaderStage: 6 })),
      getPreferredCanvasFormat: vi.fn().mockReturnValue('bgra8unorm'),
    });

    await expect(initEngine()).rejects.toSatisfy(
      (err: unknown) => err instanceof WebGPUInitError && err.info.code === 'insufficient-limits',
    );
  });

  it('throws device-request-failed when adapter.requestDevice rejects', async () => {
    setIsSecureContext(true);
    setNavigatorGpu({
      requestAdapter: vi.fn().mockResolvedValue(
        createMockAdapter({
          requestDevice: vi.fn().mockRejectedValue(new Error('OOM allocating device')),
        }),
      ),
      getPreferredCanvasFormat: vi.fn().mockReturnValue('bgra8unorm'),
    });

    await expect(initEngine()).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof WebGPUInitError &&
        err.info.code === 'device-request-failed' &&
        err.info.technicalDetails.includes('OOM allocating device'),
    );
  });

  it('throws context-failed when canvas.getContext("webgpu") returns null', async () => {
    setIsSecureContext(true);
    setNavigatorGpu({
      requestAdapter: vi.fn().mockResolvedValue(createMockAdapter()),
      getPreferredCanvasFormat: vi.fn().mockReturnValue('bgra8unorm'),
    });

    const mockCanvas = {
      width: 640,
      height: 480,
      getContext: vi.fn().mockReturnValue(null),
    } as unknown as HTMLCanvasElement;

    await expect(initEngine(mockCanvas)).rejects.toSatisfy(
      (err: unknown) => err instanceof WebGPUInitError && err.info.code === 'context-failed',
    );
  });

  it('invokes onDeviceLost on unexpected GPU reset but never after intentional destroy()', async () => {
    setIsSecureContext(true);

    // 1) Unexpected device.lost triggers callback
    let resolveLostUnexpected!: (info: GPUDeviceLostInfo) => void;
    const lostPromiseUnexpected = new Promise<GPUDeviceLostInfo>((resolve) => {
      resolveLostUnexpected = resolve;
    });

    setNavigatorGpu({
      requestAdapter: vi.fn().mockResolvedValue(
        createMockAdapter({
          requestDevice: vi.fn().mockResolvedValue(createMockDevice(lostPromiseUnexpected)),
        }),
      ),
      getPreferredCanvasFormat: vi.fn().mockReturnValue('bgra8unorm'),
    });

    const onDeviceLost1 = vi.fn();
    await initEngine(undefined, '', '', '', { onDeviceLost: onDeviceLost1 });

    resolveLostUnexpected({
      reason: 'unknown',
      message: 'Driver TDR timeout',
    } as GPUDeviceLostInfo);
    await Promise.resolve();
    await Promise.resolve();

    expect(onDeviceLost1).toHaveBeenCalledTimes(1);
    expect(onDeviceLost1.mock.calls[0][0].code).toBe('device-lost');
    expect(onDeviceLost1.mock.calls[0][0].technicalDetails).toContain('Driver TDR timeout');

    // 2) Intentional destroy() suppresses callback even if device.lost resolves afterward
    let resolveLostAfterDestroy!: (info: GPUDeviceLostInfo) => void;
    const lostPromiseAfterDestroy = new Promise<GPUDeviceLostInfo>((resolve) => {
      resolveLostAfterDestroy = resolve;
    });

    setNavigatorGpu({
      requestAdapter: vi.fn().mockResolvedValue(
        createMockAdapter({
          requestDevice: vi.fn().mockResolvedValue(createMockDevice(lostPromiseAfterDestroy)),
        }),
      ),
      getPreferredCanvasFormat: vi.fn().mockReturnValue('bgra8unorm'),
    });

    const onDeviceLost2 = vi.fn();
    const engine = await initEngine(undefined, '', '', '', { onDeviceLost: onDeviceLost2 });
    engine.destroy();

    resolveLostAfterDestroy({
      reason: 'unknown',
      message: 'Teardown',
    } as GPUDeviceLostInfo);
    await Promise.resolve();
    await Promise.resolve();

    expect(onDeviceLost2).not.toHaveBeenCalled();
  });
});

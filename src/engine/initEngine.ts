import type { MathContext, RenderFrameDescriptor } from './RenderFrameDescriptor';
import type { RenderState } from '../ui/stores/renderStore';
import { PassManager, type DeepZoomOrbitPayload, type MathPassTiming } from './PassManager';
import {
  renderOffscreenTiled,
  type OffscreenExportOptions,
  type OffscreenExportResult,
} from './OffscreenExporter';
import {
  checkAdapterLimits,
  checkWebGPUEnvironment,
  createWebGPUErrorInfo,
  readRuntimeWebGPUEnvironment,
  WebGPUInitError,
  type WebGPUErrorInfo,
} from './webgpuSupport';

export interface InitEngineOptions {
  onDeviceLost?: (info: WebGPUErrorInfo) => void;
  cacheLayers?: number;
  onCacheLayersChanged?: (layers: number) => void;
}

export interface ApeironEngine {
  device: GPUDevice;
  adapter: GPUAdapter;
  context: GPUCanvasContext | null;

  renderFrame: (desc: RenderFrameDescriptor) => void;
  setDeepZoomOrbits: (payload: DeepZoomOrbitPayload) => void;
  exportStill: (
    width: number,
    height: number,
    context: MathContext,
    theme: RenderState,
    orbitsOverride?: DeepZoomOrbitPayload,
    options?: OffscreenExportOptions,
  ) => Promise<OffscreenExportResult>;
  resize: (cacheLayers?: number) => void;
  getCacheLayers: () => number;
  setCacheLayers: (layers: number) => void;
  destroy: () => void;
  getMathPassMs: () => number;
  getMathPassTiming: () => MathPassTiming;
  isIterationTargetMet: () => boolean;
  didLastFrameDispatch: () => boolean;
  isComputeInFlight: () => boolean;
}

export async function initEngine(
  canvas?: HTMLCanvasElement,
  compiledMathShaderCode: string = '',
  resolveShaderCode: string = '',
  histogramShaderCode: string = '',
  options?: InitEngineOptions,
): Promise<ApeironEngine> {
  const envError = checkWebGPUEnvironment(readRuntimeWebGPUEnvironment());
  if (envError) {
    throw new WebGPUInitError(envError);
  }

  let adapter: GPUAdapter | null;
  try {
    adapter = await navigator.gpu.requestAdapter();
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new WebGPUInitError(
      createWebGPUErrorInfo('no-adapter', `navigator.gpu.requestAdapter() failed: ${detail}`),
      err,
    );
  }
  if (!adapter) {
    throw new WebGPUInitError(
      createWebGPUErrorInfo(
        'no-adapter',
        'Failed to acquire WebGPU adapter. Hardware acceleration may be disabled or unsupported.',
      ),
    );
  }

  const limitsError = checkAdapterLimits(adapter.limits);
  if (limitsError) {
    throw new WebGPUInitError(limitsError);
  }

  const requiredFeatures: GPUFeatureName[] = [];
  if (adapter.features.has('timestamp-query')) {
    requiredFeatures.push('timestamp-query');
  }

  let device: GPUDevice;
  try {
    device = await adapter.requestDevice({
      requiredFeatures,
      requiredLimits: {
        maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
        maxBufferSize: adapter.limits.maxBufferSize,
        maxStorageBuffersPerShaderStage: adapter.limits.maxStorageBuffersPerShaderStage,
      },
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new WebGPUInitError(
      createWebGPUErrorInfo('device-request-failed', `adapter.requestDevice() failed: ${detail}`),
      err,
    );
  }

  let context: GPUCanvasContext | null = null;
  const canvasFormat: GPUTextureFormat = navigator.gpu.getPreferredCanvasFormat();

  if (canvas) {
    context = canvas.getContext('webgpu') as GPUCanvasContext | null;
    if (!context) {
      throw new WebGPUInitError(
        createWebGPUErrorInfo('context-failed', 'Failed to get webgpu context from canvas.'),
      );
    }
    try {
      context.configure({
        device,
        format: canvasFormat,
        alphaMode: 'opaque',
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new WebGPUInitError(
        createWebGPUErrorInfo('context-failed', `context.configure() failed: ${detail}`),
        err,
      );
    }
  }

  let destroyed = false;
  if (options?.onDeviceLost && device.lost) {
    void device.lost.then((lostInfo) => {
      if (destroyed || lostInfo.reason === 'destroyed') {
        return;
      }
      const detail = lostInfo.message
        ? `GPU device lost (${lostInfo.reason}): ${lostInfo.message}`
        : `GPU device lost (${lostInfo.reason}).`;
      options.onDeviceLost?.(createWebGPUErrorInfo('device-lost', detail));
    });
  }

  let passManager: PassManager | null = null;
  let cachedOrbits: DeepZoomOrbitPayload | undefined = undefined;
  const shaders = {
    mathShader: compiledMathShaderCode,
    resolveShader: resolveShaderCode,
    histogramShader: histogramShaderCode,
  };

  if (canvas) {
    passManager = new PassManager(
      device,
      canvas.width,
      canvas.height,
      canvasFormat,
      compiledMathShaderCode,
      resolveShaderCode,
      histogramShaderCode,
      {
        cacheLayers: options?.cacheLayers,
        onCacheLayersChanged: options?.onCacheLayersChanged,
      },
    );
  }

  const renderFrame = (desc: RenderFrameDescriptor) => {
    if (!context || !passManager || !canvas) return;
    passManager.render(context.getCurrentTexture().createView(), canvas.width, canvas.height, desc);
  };

  const setDeepZoomOrbits = (payload: DeepZoomOrbitPayload) => {
    cachedOrbits = payload;
    if (!passManager) return;
    passManager.setDeepZoomOrbits(payload);
  };

  const exportStill = (
    width: number,
    height: number,
    mathContext: MathContext,
    theme: RenderState,
    orbitsOverride?: DeepZoomOrbitPayload,
    options?: OffscreenExportOptions,
  ): Promise<OffscreenExportResult> => {
    return renderOffscreenTiled(
      device,
      shaders,
      width,
      height,
      mathContext,
      theme,
      orbitsOverride ?? cachedOrbits,
      {
        ...options,
        sharedAccumulationPipelines:
          options?.sharedAccumulationPipelines ?? passManager?.getSharedAccumulationPipelines(),
      },
    );
  };

  const resize = (cacheLayers?: number) => {
    if (context && canvas) {
      context.configure({
        device,
        format: canvasFormat,
        alphaMode: 'opaque',
      });
      if (passManager) {
        passManager.initGBuffer(canvas.width, canvas.height, cacheLayers);
      }
    }
  };

  const getCacheLayers = () => {
    return passManager ? passManager.getCacheLayers() : 1;
  };

  const setCacheLayers = (layers: number) => {
    if (passManager && canvas) {
      passManager.initGBuffer(canvas.width, canvas.height, layers);
    }
  };

  const destroy = () => {
    destroyed = true;
    passManager?.destroy();
    passManager = null;
    cachedOrbits = undefined;
  };

  const EMPTY_TIMING: MathPassTiming = {
    sampleId: 0,
    gpuMs: -1,
    stepLimit: 0,
    isFirstSlice: false,
  };

  const getMathPassMs = () => {
    return passManager ? passManager.lastMathPassMs : -1;
  };

  const getMathPassTiming = (): MathPassTiming => {
    return passManager ? passManager.mathPassTiming : EMPTY_TIMING;
  };

  const isIterationTargetMet = () => {
    return passManager ? passManager.isIterationTargetMet : false;
  };

  const didLastFrameDispatch = () => {
    return passManager ? passManager.didLastFrameDispatch : false;
  };

  const isComputeInFlight = () => {
    return passManager ? passManager.isComputeInFlight : false;
  };

  return {
    device,
    adapter,
    context,

    renderFrame,
    setDeepZoomOrbits,
    exportStill,
    resize,
    getCacheLayers,
    setCacheLayers,
    destroy,
    getMathPassMs,
    getMathPassTiming,
    isIterationTargetMet,
    didLastFrameDispatch,
    isComputeInFlight,
  };
}

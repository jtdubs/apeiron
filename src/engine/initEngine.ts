import type { MathContext, RenderFrameDescriptor } from './RenderFrameDescriptor';
import type { RenderState } from '../ui/stores/renderStore';
import { PassManager, type DeepZoomOrbitPayload, type MathPassTiming } from './PassManager';
import {
  renderOffscreenTiled,
  type OffscreenExportOptions,
  type OffscreenExportResult,
} from './OffscreenExporter';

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
  resize: () => void;
  destroy: () => void;
  getMathPassMs: () => number;
  getMathPassTiming: () => MathPassTiming;
  isIterationTargetMet: () => boolean;
  didLastFrameDispatch: () => boolean;
}

export async function initEngine(
  canvas?: HTMLCanvasElement,
  compiledMathShaderCode: string = '',
  resolveShaderCode: string = '',
  histogramShaderCode: string = '',
): Promise<ApeironEngine> {
  if (!navigator.gpu) {
    throw new Error('WebGPU is not supported in this environment');
  }

  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) {
    throw new Error('Failed to acquire WebGPU adapter. Hardware may not support WebGPU.');
  }

  const requiredFeatures: GPUFeatureName[] = [];
  if (adapter.features.has('timestamp-query')) {
    requiredFeatures.push('timestamp-query');
  }

  const device = await adapter.requestDevice({
    requiredFeatures,
    requiredLimits: {
      maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
      maxBufferSize: adapter.limits.maxBufferSize,
      maxStorageBuffersPerShaderStage: adapter.limits.maxStorageBuffersPerShaderStage,
    },
  });

  let context: GPUCanvasContext | null = null;
  const canvasFormat: GPUTextureFormat = navigator.gpu.getPreferredCanvasFormat();

  if (canvas) {
    context = canvas.getContext('webgpu') as GPUCanvasContext;
    if (!context) {
      throw new Error('Failed to get webgpu context from canvas');
    }
    context.configure({
      device,
      format: canvasFormat,
      alphaMode: 'opaque',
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
      options,
    );
  };

  const resize = () => {
    if (context && canvas) {
      context.configure({
        device,
        format: canvasFormat,
        alphaMode: 'opaque',
      });
      if (passManager) {
        passManager.initGBuffer(canvas.width, canvas.height);
      }
    }
  };

  const destroy = () => {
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

  return {
    device,
    adapter,
    context,

    renderFrame,
    setDeepZoomOrbits,
    exportStill,
    resize,
    destroy,
    getMathPassMs,
    getMathPassTiming,
    isIterationTargetMet,
    didLastFrameDispatch,
  };
}

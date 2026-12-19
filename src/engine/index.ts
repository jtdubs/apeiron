export { initEngine } from './initEngine';
export type { ApeironEngine, InitEngineOptions } from './initEngine';
export {
  MIN_STORAGE_BUFFERS_PER_SHADER_STAGE,
  WebGPUInitError,
  checkAdapterLimits,
  checkWebGPUEnvironment,
  classifyWebGPUError,
  createWebGPUErrorInfo,
  readRuntimeWebGPUEnvironment,
} from './webgpuSupport';
export type { WebGPUEnvironment, WebGPUErrorCode, WebGPUErrorInfo } from './webgpuSupport';

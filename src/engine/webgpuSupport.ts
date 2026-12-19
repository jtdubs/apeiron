export type WebGPUErrorCode =
  | 'insecure-context'
  | 'unsupported-browser'
  | 'no-adapter'
  | 'insufficient-limits'
  | 'device-request-failed'
  | 'context-failed'
  | 'device-lost';

export interface WebGPUErrorInfo {
  code: WebGPUErrorCode;
  title: string;
  summary: string;
  technicalDetails: string;
  recoverable: boolean;
}

export interface WebGPUEnvironment {
  hasGpu: boolean;
  /** Undefined in headless runtimes (e.g. Deno/Node) where `window` does not exist. */
  isSecureContext?: boolean;
  userAgent?: string;
}

/**
 * Minimum `maxStorageBuffersPerShaderStage` required by Apeiron's compute shaders
 * (`core_compute.wgsl` binds 7 storage buffers in the main compute pass).
 */
export const MIN_STORAGE_BUFFERS_PER_SHADER_STAGE = 7;

interface ErrorTemplate {
  title: string;
  summary: string;
  defaultDetails: string;
  recoverable: boolean;
}

const ERROR_TEMPLATES: Record<WebGPUErrorCode, ErrorTemplate> = {
  'insecure-context': {
    title: 'HTTPS Required for WebGPU',
    summary:
      'Apeiron requires WebGPU to compute fractals on your GPU, and browsers only enable WebGPU on secure (HTTPS) origins or localhost.',
    defaultDetails: 'navigator.gpu is unavailable because window.isSecureContext is false.',
    recoverable: false,
  },
  'unsupported-browser': {
    title: 'WebGPU Is Not Supported in This Browser',
    summary:
      'Your current browser does not expose the WebGPU API required by Apeiron’s GPU compute pipeline.',
    defaultDetails: 'navigator.gpu is undefined in this browser environment.',
    recoverable: false,
  },
  'no-adapter': {
    title: 'No Compatible GPU Adapter Found',
    summary:
      'Your browser supports WebGPU, but no compatible graphics adapter could be acquired. Hardware acceleration may be disabled or your GPU driver may need an update.',
    defaultDetails: 'navigator.gpu.requestAdapter() returned null.',
    recoverable: true,
  },
  'insufficient-limits': {
    title: 'GPU Capabilities Below Minimum Requirements',
    summary: `Your graphics adapter does not support enough storage buffers per shader stage (Apeiron requires at least ${MIN_STORAGE_BUFFERS_PER_SHADER_STAGE}).`,
    defaultDetails: `Adapter maxStorageBuffersPerShaderStage is below ${MIN_STORAGE_BUFFERS_PER_SHADER_STAGE}.`,
    recoverable: false,
  },
  'device-request-failed': {
    title: 'Failed to Initialize GPU Device',
    summary:
      'Apeiron found a WebGPU adapter, but acquiring a logical GPU device failed. Closing GPU-heavy tabs or retrying may resolve this.',
    defaultDetails: 'adapter.requestDevice() rejected.',
    recoverable: true,
  },
  'context-failed': {
    title: 'Failed to Create WebGPU Canvas Context',
    summary: 'The browser could not attach a WebGPU rendering surface to the viewport canvas.',
    defaultDetails: 'canvas.getContext("webgpu") returned null.',
    recoverable: true,
  },
  'device-lost': {
    title: 'GPU Device Was Reset',
    summary:
      'The graphics device was lost or reset by the operating system or driver. You can reinitialize the renderer to continue exploring.',
    defaultDetails: 'GPUDevice.lost resolved unexpectedly.',
    recoverable: true,
  },
};

export function createWebGPUErrorInfo(
  code: WebGPUErrorCode,
  technicalDetails?: string,
): WebGPUErrorInfo {
  const template = ERROR_TEMPLATES[code];
  return {
    code,
    title: template.title,
    summary: template.summary,
    technicalDetails: technicalDetails?.trim() || template.defaultDetails,
    recoverable: template.recoverable,
  };
}

export class WebGPUInitError extends Error {
  readonly info: WebGPUErrorInfo;

  constructor(info: WebGPUErrorInfo, cause?: unknown) {
    super(info.technicalDetails || info.summary, cause !== undefined ? { cause } : undefined);
    this.name = 'WebGPUInitError';
    this.info = info;
  }
}

export function readRuntimeWebGPUEnvironment(): WebGPUEnvironment {
  const hasGpu = typeof navigator !== 'undefined' && Boolean(navigator.gpu);
  const isSecureContext =
    typeof window !== 'undefined' && typeof window.isSecureContext === 'boolean'
      ? window.isSecureContext
      : undefined;
  const userAgent =
    typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string'
      ? navigator.userAgent
      : undefined;
  return { hasGpu, isSecureContext, userAgent };
}

/**
 * Pure check of whether the host runtime exposes WebGPU in a usable context.
 * Returns `null` when WebGPU is present; otherwise returns structured error info.
 */
export function checkWebGPUEnvironment(env: WebGPUEnvironment): WebGPUErrorInfo | null {
  if (env.hasGpu) {
    return null;
  }
  if (env.isSecureContext === false) {
    return createWebGPUErrorInfo('insecure-context');
  }
  return createWebGPUErrorInfo('unsupported-browser');
}

/**
 * Verifies that an acquired WebGPU adapter meets Apeiron's minimum shader binding limits.
 */
export function checkAdapterLimits(
  limits: Pick<GPUSupportedLimits, 'maxStorageBuffersPerShaderStage'>,
): WebGPUErrorInfo | null {
  if (limits.maxStorageBuffersPerShaderStage < MIN_STORAGE_BUFFERS_PER_SHADER_STAGE) {
    return createWebGPUErrorInfo(
      'insufficient-limits',
      `Adapter maxStorageBuffersPerShaderStage is ${limits.maxStorageBuffersPerShaderStage}; Apeiron requires at least ${MIN_STORAGE_BUFFERS_PER_SHADER_STAGE}.`,
    );
  }
  return null;
}

/**
 * Normalizes any thrown error during WebGPU initialization into a serializable `WebGPUErrorInfo`.
 */
export function classifyWebGPUError(err: unknown, env?: WebGPUEnvironment): WebGPUErrorInfo {
  if (err instanceof WebGPUInitError) {
    return err.info;
  }

  const rawMessage =
    err instanceof Error ? err.message : typeof err === 'string' ? err : String(err ?? '');

  const resolvedEnv = env ?? readRuntimeWebGPUEnvironment();
  const envError = checkWebGPUEnvironment(resolvedEnv);
  if (envError) {
    return rawMessage ? createWebGPUErrorInfo(envError.code, rawMessage) : envError;
  }

  if (/device\s*lost/i.test(rawMessage)) {
    return createWebGPUErrorInfo('device-lost', rawMessage);
  }
  if (/storage\s*buffer|limits?/i.test(rawMessage)) {
    return createWebGPUErrorInfo('insufficient-limits', rawMessage);
  }
  if (/adapter/i.test(rawMessage)) {
    return createWebGPUErrorInfo('no-adapter', rawMessage);
  }
  if (/context/i.test(rawMessage)) {
    return createWebGPUErrorInfo('context-failed', rawMessage);
  }

  return createWebGPUErrorInfo(
    'device-request-failed',
    rawMessage || 'Unexpected error during WebGPU initialization.',
  );
}

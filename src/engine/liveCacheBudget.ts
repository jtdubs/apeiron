export type LiveCacheMode = 'auto' | 1 | 4 | 8;

export interface LiveCacheCapabilities {
  maxStorageBufferBindingSize: number;
  maxTextureArrayLayers: number;
  deviceMemoryGb?: number;
  isCoarsePointer?: boolean;
}

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;
const LOW_VRAM_STORAGE_THRESHOLD = 128 * MIB;
const INTEGRATED_BUDGET_BYTES = 150 * MIB;
const DISCRETE_BUDGET_BYTES = 300 * MIB;
const AUTO_CANDIDATE_TIERS = [4, 2, 1] as const;

/**
 * Compute the automatic K-layer G-Buffer cache depth (`1 | 2 | 4`) based on
 * viewport resolution and observable WebGPU / device capabilities.
 */
export function computeAutoLiveCacheLayers(
  width: number,
  height: number,
  caps: LiveCacheCapabilities,
): number {
  const bytesPerLayer = Math.max(1, width) * Math.max(1, height) * 16;

  // Mobile / low-VRAM tier: stay at K = 1
  if (
    caps.isCoarsePointer ||
    (caps.deviceMemoryGb !== undefined && caps.deviceMemoryGb <= 4) ||
    caps.maxStorageBufferBindingSize <= LOW_VRAM_STORAGE_THRESHOLD
  ) {
    return 1;
  }

  // Integrated / mid-tier desktop vs discrete / high-end desktop
  const isIntegrated =
    caps.maxStorageBufferBindingSize < GIB ||
    (caps.deviceMemoryGb !== undefined && caps.deviceMemoryGb <= 8);
  const budgetBytes = isIntegrated ? INTEGRATED_BUDGET_BYTES : DISCRETE_BUDGET_BYTES;

  for (const k of AUTO_CANDIDATE_TIERS) {
    if (k <= caps.maxTextureArrayLayers && k * bytesPerLayer <= budgetBytes) {
      return k;
    }
  }

  return 1;
}

/**
 * Resolve the active live G-Buffer cache layer count from user mode + device capabilities.
 */
export function resolveLiveCacheLayers(
  mode: LiveCacheMode,
  width: number,
  height: number,
  caps: LiveCacheCapabilities,
): number {
  if (mode === 'auto') {
    return computeAutoLiveCacheLayers(width, height, caps);
  }
  return Math.max(1, Math.min(mode, caps.maxTextureArrayLayers));
}

/**
 * Safely read runtime WebGPU / device capabilities for cache budget calculation.
 */
export function readRuntimeCacheCapabilities(device: GPUDevice): LiveCacheCapabilities {
  const maxStorageBufferBindingSize =
    device.limits?.maxStorageBufferBindingSize ?? LOW_VRAM_STORAGE_THRESHOLD;
  const maxTextureArrayLayers = device.limits?.maxTextureArrayLayers ?? 256;

  let deviceMemoryGb: number | undefined;
  if (typeof navigator !== 'undefined') {
    const mem = (navigator as Navigator & { deviceMemory?: unknown }).deviceMemory;
    if (typeof mem === 'number' && Number.isFinite(mem) && mem > 0) {
      deviceMemoryGb = mem;
    }
  }

  let isCoarsePointer = false;
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    isCoarsePointer = Boolean(window.matchMedia('(pointer: coarse)')?.matches);
  }

  return {
    maxStorageBufferBindingSize,
    maxTextureArrayLayers,
    deviceMemoryGb,
    isCoarsePointer,
  };
}

import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  computeAutoLiveCacheLayers,
  resolveLiveCacheLayers,
  readRuntimeCacheCapabilities,
  type LiveCacheCapabilities,
} from '../liveCacheBudget';

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

describe('liveCacheBudget', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('computeAutoLiveCacheLayers', () => {
    it('returns 1 for mobile / coarse pointer devices regardless of GPU limits', () => {
      const caps: LiveCacheCapabilities = {
        maxStorageBufferBindingSize: 2 * GIB,
        maxTextureArrayLayers: 256,
        deviceMemoryGb: 16,
        isCoarsePointer: true,
      };
      expect(computeAutoLiveCacheLayers(1920, 1080, caps)).toBe(1);
    });

    it('returns 1 for low deviceMemory (<= 4 GB)', () => {
      const caps: LiveCacheCapabilities = {
        maxStorageBufferBindingSize: 2 * GIB,
        maxTextureArrayLayers: 256,
        deviceMemoryGb: 4,
        isCoarsePointer: false,
      };
      expect(computeAutoLiveCacheLayers(1920, 1080, caps)).toBe(1);
    });

    it('returns 1 for low maxStorageBufferBindingSize (<= 128 MiB)', () => {
      const caps: LiveCacheCapabilities = {
        maxStorageBufferBindingSize: 128 * MIB,
        maxTextureArrayLayers: 256,
        deviceMemoryGb: 16,
        isCoarsePointer: false,
      };
      expect(computeAutoLiveCacheLayers(1920, 1080, caps)).toBe(1);
    });

    it('scales integrated / mid-tier desktop (150 MiB budget) across 1080p, 1440p, and 4K', () => {
      const integratedCaps: LiveCacheCapabilities = {
        maxStorageBufferBindingSize: 512 * MIB,
        maxTextureArrayLayers: 256,
        deviceMemoryGb: 16,
        isCoarsePointer: false,
      };
      // 1080p: 1920*1080*16 ≈ 31.64 MiB/layer -> 4 layers ≈ 126.6 MiB <= 150 MiB -> 4
      expect(computeAutoLiveCacheLayers(1920, 1080, integratedCaps)).toBe(4);
      // 1440p: 2560*1440*16 ≈ 56.25 MiB/layer -> 2 layers ≈ 112.5 MiB <= 150 MiB, 4 layers ≈ 225 MiB > 150 MiB -> 2
      expect(computeAutoLiveCacheLayers(2560, 1440, integratedCaps)).toBe(2);
      // 4K: 3840*2160*16 ≈ 126.56 MiB/layer -> 1 layer <= 150 MiB, 2 layers ≈ 253 MiB > 150 MiB -> 1
      expect(computeAutoLiveCacheLayers(3840, 2160, integratedCaps)).toBe(1);
    });

    it('treats deviceMemoryGb <= 8 as integrated (150 MiB budget) even with >= 1 GiB storage limit', () => {
      const caps: LiveCacheCapabilities = {
        maxStorageBufferBindingSize: 2 * GIB,
        maxTextureArrayLayers: 256,
        deviceMemoryGb: 8,
        isCoarsePointer: false,
      };
      expect(computeAutoLiveCacheLayers(1920, 1080, caps)).toBe(4);
      expect(computeAutoLiveCacheLayers(2560, 1440, caps)).toBe(2);
      expect(computeAutoLiveCacheLayers(3840, 2160, caps)).toBe(1);
    });

    it('scales discrete / high-end desktop (300 MiB budget, capped at 4) across 1080p, 1440p, and 4K', () => {
      const discreteCaps: LiveCacheCapabilities = {
        maxStorageBufferBindingSize: 1 * GIB,
        maxTextureArrayLayers: 256,
        deviceMemoryGb: 16,
        isCoarsePointer: false,
      };
      // 1080p: 4 layers ≈ 126.6 MiB <= 300 MiB -> auto-capped at 4
      expect(computeAutoLiveCacheLayers(1920, 1080, discreteCaps)).toBe(4);
      // 1440p: 4 layers ≈ 225 MiB <= 300 MiB -> 4
      expect(computeAutoLiveCacheLayers(2560, 1440, discreteCaps)).toBe(4);
      // 4K: 2 layers ≈ 253.1 MiB <= 300 MiB, 4 layers ≈ 506.25 MiB > 300 MiB -> 2
      expect(computeAutoLiveCacheLayers(3840, 2160, discreteCaps)).toBe(2);
      // 8K: 7680*4320*16 ≈ 506.25 MiB > 300 MiB -> falls back to 1
      expect(computeAutoLiveCacheLayers(7680, 4320, discreteCaps)).toBe(1);
    });

    it('clamps auto tier to maxTextureArrayLayers', () => {
      const caps: LiveCacheCapabilities = {
        maxStorageBufferBindingSize: 2 * GIB,
        maxTextureArrayLayers: 2,
        isCoarsePointer: false,
      };
      expect(computeAutoLiveCacheLayers(1920, 1080, caps)).toBe(2);

      const capsOne: LiveCacheCapabilities = {
        maxStorageBufferBindingSize: 2 * GIB,
        maxTextureArrayLayers: 1,
        isCoarsePointer: false,
      };
      expect(computeAutoLiveCacheLayers(1920, 1080, capsOne)).toBe(1);
    });
  });

  describe('resolveLiveCacheLayers', () => {
    const discreteCaps: LiveCacheCapabilities = {
      maxStorageBufferBindingSize: 2 * GIB,
      maxTextureArrayLayers: 256,
      deviceMemoryGb: 16,
      isCoarsePointer: false,
    };

    it('delegates to computeAutoLiveCacheLayers when mode is auto', () => {
      expect(resolveLiveCacheLayers('auto', 1920, 1080, discreteCaps)).toBe(4);
      expect(resolveLiveCacheLayers('auto', 3840, 2160, discreteCaps)).toBe(2);
    });

    it('honors explicit 1, 4, and 8 overrides and clamps to maxTextureArrayLayers', () => {
      expect(resolveLiveCacheLayers(1, 1920, 1080, discreteCaps)).toBe(1);
      expect(resolveLiveCacheLayers(4, 3840, 2160, discreteCaps)).toBe(4);
      expect(resolveLiveCacheLayers(8, 3840, 2160, discreteCaps)).toBe(8);

      const lowLayerCaps: LiveCacheCapabilities = {
        maxStorageBufferBindingSize: 2 * GIB,
        maxTextureArrayLayers: 3,
      };
      expect(resolveLiveCacheLayers(8, 1920, 1080, lowLayerCaps)).toBe(3);
      expect(resolveLiveCacheLayers(4, 1920, 1080, lowLayerCaps)).toBe(3);
      expect(resolveLiveCacheLayers(1, 1920, 1080, lowLayerCaps)).toBe(1);
    });
  });

  describe('readRuntimeCacheCapabilities', () => {
    it('reads device limits, optional deviceMemory, and matchMedia coarse pointer safely', () => {
      const mockDevice = {
        limits: {
          maxStorageBufferBindingSize: 1 * GIB,
          maxTextureArrayLayers: 256,
        },
      } as unknown as GPUDevice;

      const origMatchMedia = window.matchMedia;
      window.matchMedia = vi.fn().mockReturnValue({ matches: true });
      try {
        const caps = readRuntimeCacheCapabilities(mockDevice);
        expect(caps.maxStorageBufferBindingSize).toBe(1 * GIB);
        expect(caps.maxTextureArrayLayers).toBe(256);
        expect(caps.isCoarsePointer).toBe(true);
      } finally {
        window.matchMedia = origMatchMedia;
      }
    });
  });
});

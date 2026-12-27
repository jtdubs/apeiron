import type { RenderState } from '../ui/stores/renderStore';
import type { MathContext } from './RenderFrameDescriptor';
import {
  PassManager,
  type DeepZoomOrbitPayload,
  type SharedAccumulationPipelines,
} from './PassManager';
import { CheckpointState_SIZE } from './generated/MemoryLayout';

export interface OffscreenShaderSources {
  mathShader: string;
  resolveShader: string;
  histogramShader: string;
}

export interface OffscreenExportProgress {
  completedTiles: number;
  totalTiles: number;
  phase: 'histogram-prepass' | 'rendering';
}

export interface OffscreenExportOptions {
  /** Supersampling count per pixel (default: 4). */
  samplesPerPixel?: number;
  /** Maximum tile edge length in pixels (default: 1024). */
  maxTileSize?: number;
  /** Maximum iterations per compute dispatch slice (default: 4096). */
  stepLimitPerSlice?: number;
  /** Optional progress callback invoked per tile. */
  onProgress?: (progress: OffscreenExportProgress) => void;
  /** Optional AbortSignal for deterministic cancellation. */
  signal?: AbortSignal;
  /** Optional shared compute pipeline cache from a live PassManager on the same device. */
  sharedAccumulationPipelines?: SharedAccumulationPipelines;
}

export interface OffscreenExportResult {
  width: number;
  height: number;
  pixels: Uint8ClampedArray<ArrayBuffer>;
  tilesRendered: number;
  samplesPerPixel: number;
}

const DEFAULT_MAX_TILE_SIZE = 1024;
const DEFAULT_SAMPLES_PER_PIXEL = 4;
const DEFAULT_STEP_LIMIT_PER_SLICE = 4096;
const HISTOGRAM_PREPASS_MAX_DIM = 1024;

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Offscreen export aborted', 'AbortError');
  }
  const err = new Error('Offscreen export aborted');
  err.name = 'AbortError';
  return err;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createAbortError();
  }
}

/**
 * Deterministic Van der Corput / Halton radical inverse in the given prime base.
 * Returns a value in [0, 1).
 */
export function halton(index: number, base: number): number {
  let result = 0;
  let f = 1 / base;
  let i = index;
  while (i > 0) {
    result += f * (i % base);
    i = Math.floor(i / base);
    f /= base;
  }
  return result;
}

/**
 * Returns deterministic subpixel jitter offsets in NDC space for sample `sampleIndex`.
 * Sample 0 is always centered at (0, 0) so 1x exports match standard single-sample frames bit-for-bit.
 * Subsequent samples use a 2D Halton(2, 3) sequence centered in [-0.5, 0.5] pixels and scaled to NDC
 * using the full image dimensions so tiled and untiled renders produce identical coordinates.
 */
export function getSampleJitterNdc(
  sampleIndex: number,
  fullWidth: number,
  fullHeight: number,
): [number, number] {
  if (sampleIndex <= 0) {
    return [0, 0];
  }
  const ox = halton(sampleIndex, 2) - 0.5;
  const oy = halton(sampleIndex, 3) - 0.5;
  return [ox * (2.0 / fullWidth), oy * (2.0 / fullHeight)];
}

/**
 * Computes VRAM-safe maximum tile edge length bounded by device texture and storage buffer limits.
 */
export function computeMaxTileEdge(device: GPUDevice, requestedMaxTileSize: number): number {
  const checkpointBytesPerPixel = CheckpointState_SIZE * 4;
  const maxStorageBytes = Math.min(
    device.limits.maxStorageBufferBindingSize,
    device.limits.maxBufferSize,
  );
  const maxPixelsByStorage = Math.max(1, Math.floor(maxStorageBytes / checkpointBytesPerPixel));
  const maxEdgeByStorage = Math.max(1, Math.floor(Math.sqrt(maxPixelsByStorage)));
  return Math.max(
    1,
    Math.min(
      Math.floor(requestedMaxTileSize),
      device.limits.maxTextureDimension2D,
      maxEdgeByStorage,
    ),
  );
}

function computeExponentBranchMode(exponent: number): number {
  if (exponent === 2.0) return 1.0;
  if (Number.isInteger(exponent) && exponent > 1.0) return 2.0;
  return 0.0;
}

/**
 * Pure, DOM-free, deterministic tiled offscreen WebGPU renderer.
 *
 * Operates solely on a `GPUDevice` and shader sources (running identically in Deno headless WebGPU
 * and browser WebGPU contexts), partitioning arbitrary target resolutions (e.g. 1080p, 4K, 8K) into
 * VRAM-safe tiles while preserving exact full-image coordinates, DE, jitter, and global histogram CDF.
 */
export async function renderOffscreenTiled(
  device: GPUDevice,
  shaders: OffscreenShaderSources,
  targetWidth: number,
  targetHeight: number,
  context: MathContext,
  theme: RenderState,
  orbits?: DeepZoomOrbitPayload,
  options?: OffscreenExportOptions,
): Promise<OffscreenExportResult> {
  const width = Math.floor(targetWidth);
  const height = Math.floor(targetHeight);
  if (width < 1 || height < 1 || !Number.isFinite(width) || !Number.isFinite(height)) {
    throw new RangeError(`Invalid offscreen target dimensions: ${targetWidth}x${targetHeight}`);
  }

  const signal = options?.signal;
  throwIfAborted(signal);

  const samplesPerPixel = Math.max(
    1,
    Math.floor(options?.samplesPerPixel ?? DEFAULT_SAMPLES_PER_PIXEL),
  );
  const stepLimitPerSlice = Math.max(
    1,
    Math.floor(options?.stepLimitPerSlice ?? DEFAULT_STEP_LIMIT_PER_SLICE),
  );
  const requestedTileSize = Math.max(1, Math.floor(options?.maxTileSize ?? DEFAULT_MAX_TILE_SIZE));
  const maxTileEdge = computeMaxTileEdge(device, requestedTileSize);

  const maxTileW = Math.min(width, maxTileEdge);
  const maxTileH = Math.min(height, maxTileEdge);
  const tilesX = Math.ceil(width / maxTileW);
  const tilesY = Math.ceil(height / maxTileH);
  const totalTiles = tilesX * tilesY;

  const isHistogramMode = theme.coloringMode === 'histogram';
  const maxSlices = Math.max(16, Math.ceil(context.computeMaxIter / stepLimitPerSlice) + 8);

  const outputBuffer = new ArrayBuffer(width * height * 4);
  const pixels = new Uint8ClampedArray(outputBuffer);

  // Determine initial G-Buffer dimensions (histogram pre-pass or tile dimensions).
  let prepassW = 0;
  let prepassH = 0;
  if (isHistogramMode) {
    const prepassCap = computeMaxTileEdge(device, HISTOGRAM_PREPASS_MAX_DIM);
    const scale = Math.min(1.0, prepassCap / Math.max(width, height));
    prepassW = Math.max(1, Math.round(width * scale));
    prepassH = Math.max(1, Math.round(height * scale));
  }

  const initialW = isHistogramMode ? prepassW : maxTileW;
  const initialH = isHistogramMode ? prepassH : maxTileH;

  const passManager = new PassManager(
    device,
    initialW,
    initialH,
    'rgba8unorm',
    shaders.mathShader,
    shaders.resolveShader,
    shaders.histogramShader,
    {
      disableTimestampQueries: true,
      skipBackgroundPrecompile: true,
      sharedAccumulationPipelines: options?.sharedAccumulationPipelines,
    },
  );

  let prepassTargetTex: GPUTexture | null = null;
  let tileTargetTex: GPUTexture | null = null;
  let readbackBuffer: GPUBuffer | null = null;

  try {
    if (orbits) {
      passManager.setDeepZoomOrbits(orbits);
    }

    const exponentBranchMode = computeExponentBranchMode(context.exponent);
    const coloringModeConst = theme.coloringMode === 'stripe' ? 1.0 : 0.0;
    await passManager.ensurePipeline(
      exponentBranchMode,
      context.effectiveMathMode,
      coloringModeConst,
    );
    throwIfAborted(signal);

    // ── 1. Optional global histogram pre-pass ──────────────────────────────────
    if (isHistogramMode) {
      options?.onProgress?.({
        completedTiles: 0,
        totalTiles,
        phase: 'histogram-prepass',
      });

      prepassTargetTex = device.createTexture({
        size: [prepassW, prepassH, 1],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      const prepassView = prepassTargetTex.createView();

      let done = false;
      for (let slice = 0; slice < maxSlices && !done; slice++) {
        throwIfAborted(signal);
        const isFirstSlice = slice === 0;
        passManager.render(prepassView, prepassW, prepassH, {
          context,
          theme,
          command: {
            renderScale: 1.0,
            stepLimit: stepLimitPerSlice,
            loadCheckpoint: !isFirstSlice,
            clearCheckpoint: isFirstSlice,
            jitterX: 0.0,
            jitterY: 0.0,
            tileOffsetX: 0,
            tileOffsetY: 0,
            fullWidth: prepassW,
            fullHeight: prepassH,
            skipHistogramDispatch: false,
            writeToScratch: false,
            commitAccumSample: false,
            presentAccum: false,
          },
        });
        done = await passManager.waitForCompletion();
      }

      prepassTargetTex.destroy();
      prepassTargetTex = null;
      throwIfAborted(signal);

      // Reallocate G-Buffer to tile dimensions while preserving the frozen global histogram CDF buffer.
      if (prepassW !== maxTileW || prepassH !== maxTileH) {
        passManager.initGBuffer(maxTileW, maxTileH);
      }
    }

    // ── 2. Allocate reusable tile render target & readback staging buffer ──────
    tileTargetTex = device.createTexture({
      size: [maxTileW, maxTileH, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const tileTargetView = tileTargetTex.createView();

    const maxBytesPerRow = Math.ceil((maxTileW * 4) / 256) * 256;
    readbackBuffer = device.createBuffer({
      size: maxBytesPerRow * maxTileH,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });

    // ── 3. Render tiles with deterministic supersampling ───────────────────────
    let completedTiles = 0;
    for (let ty = 0; ty < tilesY; ty++) {
      const tileOffsetY = ty * maxTileH;
      const actualTileH = Math.min(maxTileH, height - tileOffsetY);

      for (let tx = 0; tx < tilesX; tx++) {
        throwIfAborted(signal);

        const tileOffsetX = tx * maxTileW;
        const actualTileW = Math.min(maxTileW, width - tileOffsetX);

        for (let s = 0; s < samplesPerPixel; s++) {
          const [jitterX, jitterY] = getSampleJitterNdc(s, width, height);
          const useLinearAccum = samplesPerPixel > 1;

          let done = false;
          for (let slice = 0; slice < maxSlices && !done; slice++) {
            throwIfAborted(signal);
            const isFirstSlice = slice === 0;

            passManager.render(tileTargetView, actualTileW, actualTileH, {
              context,
              theme,
              command: {
                renderScale: 1.0,
                stepLimit: stepLimitPerSlice,
                loadCheckpoint: !isFirstSlice,
                clearCheckpoint: isFirstSlice,
                jitterX,
                jitterY,
                tileOffsetX,
                tileOffsetY,
                fullWidth: width,
                fullHeight: height,
                skipHistogramDispatch: isHistogramMode,
                writeToScratch: useLinearAccum ? s > 0 : false,
                commitAccumSample: false,
                presentAccum: false,
              },
            });
            done = await passManager.waitForCompletion();
          }

          if (useLinearAccum) {
            throwIfAborted(signal);
            passManager.render(tileTargetView, actualTileW, actualTileH, {
              context,
              theme,
              command: {
                renderScale: 1.0,
                stepLimit: 0,
                loadCheckpoint: false,
                clearCheckpoint: false,
                jitterX: 0.0,
                jitterY: 0.0,
                tileOffsetX,
                tileOffsetY,
                fullWidth: width,
                fullHeight: height,
                resolveOnly: true,
                commitFromScratch: s > 0,
                clearAccum: s === 0,
                commitAccumSample: true,
                presentAccum: s === samplesPerPixel - 1,
                skipHistogramDispatch: isHistogramMode,
              },
            });
          }
        }

        throwIfAborted(signal);

        // Copy resolved tile [actualTileW, actualTileH] into staging buffer and unpack rows.
        const bytesPerRow = Math.ceil((actualTileW * 4) / 256) * 256;
        const copyEncoder = device.createCommandEncoder();
        copyEncoder.copyTextureToBuffer(
          { texture: tileTargetTex, origin: { x: 0, y: 0, z: 0 } },
          { buffer: readbackBuffer, bytesPerRow, rowsPerImage: actualTileH },
          { width: actualTileW, height: actualTileH, depthOrArrayLayers: 1 },
        );
        device.queue.submit([copyEncoder.finish()]);
        await device.queue.onSubmittedWorkDone();
        throwIfAborted(signal);

        await readbackBuffer.mapAsync(GPUMapMode.READ);
        try {
          const mapped = new Uint8Array(
            readbackBuffer.getMappedRange(0, bytesPerRow * actualTileH),
          );
          const rowBytes = actualTileW * 4;
          for (let row = 0; row < actualTileH; row++) {
            const srcStart = row * bytesPerRow;
            const dstStart = ((tileOffsetY + row) * width + tileOffsetX) * 4;
            pixels.set(mapped.subarray(srcStart, srcStart + rowBytes), dstStart);
          }
        } finally {
          readbackBuffer.unmap();
        }

        completedTiles++;
        options?.onProgress?.({
          completedTiles,
          totalTiles,
          phase: 'rendering',
        });
      }
    }

    return {
      width,
      height,
      pixels,
      tilesRendered: completedTiles,
      samplesPerPixel,
    };
  } finally {
    if (prepassTargetTex) {
      prepassTargetTex.destroy();
    }
    if (tileTargetTex) {
      tileTargetTex.destroy();
    }
    if (readbackBuffer) {
      try {
        if (readbackBuffer.mapState === 'mapped') {
          readbackBuffer.unmap();
        }
      } catch {
        // Ignore unmap errors on teardown
      }
      readbackBuffer.destroy();
    }
    passManager.destroy();
  }
}

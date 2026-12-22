/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck
/// <reference types="@webgpu/types" />
import path from 'node:path';
import initWasm, {
  compute_deep_zoom_payload,
} from '../../src/engine/math-workers/wasm/rust_math.js';
import { initEngine } from '../../src/engine/initEngine.ts';
import type { DeepZoomOrbitPayload } from '../../src/engine/PassManager.ts';
import {
  renderOffscreenTiled,
  type OffscreenExportProgress,
  type OffscreenShaderSources,
} from '../../src/engine/OffscreenExporter.ts';
import { floatExpFromPowerOf10, floatExpNeg, floatExpToNumber } from '../../src/util/floatExp.ts';
import {
  getCompiledMathShader,
  getHistogramShader,
  getResolveShader,
} from './compileShaderHelper.ts';

interface SharedGpu {
  device: GPUDevice;
  shaders: OffscreenShaderSources;
}

let sharedPromise: Promise<SharedGpu | null> | null = null;

function getShared(): Promise<SharedGpu | null> {
  if (!sharedPromise) {
    sharedPromise = (async () => {
      if (!globalThis.navigator || !globalThis.navigator.gpu) {
        console.warn('⚠️ navigator.gpu is undefined in this environment.');
        return null;
      }
      const wasmPath = path.resolve('./src/engine/math-workers/wasm/rust_math_bg.wasm');
      const wasmBytes = await Deno.readFile(wasmPath);
      await initWasm({ module_or_path: wasmBytes });

      const mathShader = getCompiledMathShader();
      const resolveShader = getResolveShader();
      const histogramShader = getHistogramShader();
      const engine = await initEngine(undefined, mathShader, resolveShader, histogramShader);
      return {
        device: engine.device,
        shaders: { mathShader, resolveShader, histogramShader },
      };
    })();
  }
  return sharedPromise;
}

function makeBaseContext(overrides: Record<string, unknown> = {}) {
  return {
    zr: 0,
    zi: 0,
    cr: -0.745,
    ci: 0.113,
    zoom: 0.08,
    computeMaxIter: 256,
    paletteMaxIter: 256,
    sliceAngle: 0,
    exponent: 2,
    effectiveMathMode: 0,
    skipIter: 0,
    debugViewMode: 0,
    ...overrides,
  };
}

function makeBaseTheme(overrides: Record<string, unknown> = {}) {
  return {
    themeVersion: 1,
    paletteA: [0.5, 0.5, 0.5],
    paletteB: [0.5, 0.5, 0.5],
    paletteC: [1.0, 1.0, 1.0],
    paletteD: [0.0, 0.33, 0.67],
    paletteName: 'watermelon',
    renderMode: 'f32',
    coloringMode: 'iteration',
    surfaceMode: '3d-topography',
    glowFalloff: 20.0,
    glowScatter: 1.0,
    contourFrequency: 20.0,
    contourThickness: 0.8,
    colorDensity: 3.0,
    colorPhase: 0.0,
    lightAzimuth: 45.0,
    lightElevation: 45.0,
    diffuse: 1.0,
    shininess: 32.0,
    heightScale: 0.1,
    ambient: 0.2,
    ...overrides,
  };
}

function assertPixelsIdentical(
  label: string,
  a: Uint8ClampedArray,
  b: Uint8ClampedArray,
  width: number,
) {
  if (a.length !== b.length) {
    throw new Error(`[${label}] Buffer length mismatch: ${a.length} vs ${b.length}`);
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      const px = Math.floor(i / 4);
      const x = px % width;
      const y = Math.floor(px / width);
      const ch = i % 4;
      throw new Error(
        `[${label}] Pixel mismatch at (${x}, ${y}) channel ${ch}: ${a[i]} !== ${b[i]}`,
      );
    }
  }
}

function assertNonTrivialImage(label: string, pixels: Uint8ClampedArray) {
  let nonBlack = 0;
  const uniqueR = new Set<number>();
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i] > 0 || pixels[i + 1] > 0 || pixels[i + 2] > 0) {
      nonBlack++;
    }
    uniqueR.add(pixels[i]);
  }
  if (nonBlack === 0 || uniqueR.size < 4) {
    throw new Error(
      `[${label}] Rendered image appears trivial/blank (nonBlack=${nonBlack}, uniqueR=${uniqueR.size})`,
    );
  }
}

Deno.test({
  name: 'OffscreenExporter: deterministic bit-identical RGBA output across repeated 4x SSAA runs',
  sanitizeOps: false,
  async fn() {
    const shared = await getShared();
    if (!shared) return;

    const width = 128;
    const height = 96;
    const ctx = makeBaseContext();
    const theme = makeBaseTheme();

    shared.device.pushErrorScope('validation');
    const runA = await renderOffscreenTiled(
      shared.device,
      shared.shaders,
      width,
      height,
      ctx,
      theme,
      undefined,
      { samplesPerPixel: 4, maxTileSize: 64, stepLimitPerSlice: 128 },
    );
    const runB = await renderOffscreenTiled(
      shared.device,
      shared.shaders,
      width,
      height,
      ctx,
      theme,
      undefined,
      { samplesPerPixel: 4, maxTileSize: 64, stepLimitPerSlice: 128 },
    );
    const err = await shared.device.popErrorScope();
    if (err) {
      throw new Error(`WebGPU validation error: ${err.message}`);
    }

    if (runA.width !== width || runA.height !== height || runA.tilesRendered !== 4) {
      throw new Error(
        `Unexpected metadata: ${runA.width}x${runA.height}, tiles=${runA.tilesRendered}`,
      );
    }
    assertNonTrivialImage('determinism', runA.pixels);
    assertPixelsIdentical('determinism-4x', runA.pixels, runB.pixels, width);
  },
});

Deno.test({
  name: 'OffscreenExporter: tiled (64px) vs untiled (512px) exact pixel parity on non-multiple 160x110 across surface & coloring modes',
  sanitizeOps: false,
  async fn() {
    const shared = await getShared();
    if (!shared) return;

    const width = 160;
    const height = 110;
    const ctx = makeBaseContext({ computeMaxIter: 200, paletteMaxIter: 200 });

    const cases: Array<{ label: string; theme: Record<string, unknown> }> = [
      {
        label: 'iteration+3d-topography',
        theme: { coloringMode: 'iteration', surfaceMode: '3d-topography' },
      },
      {
        label: 'iteration+soft-glow',
        theme: { coloringMode: 'iteration', surfaceMode: 'soft-glow' },
      },
      {
        label: 'iteration+contours',
        theme: { coloringMode: 'iteration', surfaceMode: 'contours' },
      },
      {
        label: 'stripe+3d-topography',
        theme: { coloringMode: 'stripe', surfaceMode: '3d-topography' },
      },
    ];

    for (const c of cases) {
      const theme = makeBaseTheme(c.theme);
      shared.device.pushErrorScope('validation');
      const untiled = await renderOffscreenTiled(
        shared.device,
        shared.shaders,
        width,
        height,
        ctx,
        theme,
        undefined,
        { samplesPerPixel: 4, maxTileSize: 512, stepLimitPerSlice: 100 },
      );
      const tiled = await renderOffscreenTiled(
        shared.device,
        shared.shaders,
        width,
        height,
        ctx,
        theme,
        undefined,
        { samplesPerPixel: 4, maxTileSize: 64, stepLimitPerSlice: 100 },
      );
      const err = await shared.device.popErrorScope();
      if (err) {
        throw new Error(`[${c.label}] WebGPU validation error: ${err.message}`);
      }

      if (untiled.tilesRendered !== 1 || tiled.tilesRendered !== 6) {
        throw new Error(
          `[${c.label}] Expected 1 untiled and 6 tiled, got ${untiled.tilesRendered} and ${tiled.tilesRendered}`,
        );
      }
      assertNonTrivialImage(c.label, tiled.pixels);
      assertPixelsIdentical(c.label, untiled.pixels, tiled.pixels, width);
    }
  },
});

Deno.test({
  name: 'OffscreenExporter: seamless histogram mode parity across tiles with frozen global CDF pre-pass',
  sanitizeOps: false,
  async fn() {
    const shared = await getShared();
    if (!shared) return;

    const width = 160;
    const height = 110;
    const ctx = makeBaseContext({ computeMaxIter: 256, paletteMaxIter: 256 });
    const theme = makeBaseTheme({
      coloringMode: 'histogram',
      surfaceMode: '3d-topography',
    });

    const phases: OffscreenExportProgress[] = [];
    shared.device.pushErrorScope('validation');
    const untiled = await renderOffscreenTiled(
      shared.device,
      shared.shaders,
      width,
      height,
      ctx,
      theme,
      undefined,
      { samplesPerPixel: 4, maxTileSize: 512 },
    );
    const tiled = await renderOffscreenTiled(
      shared.device,
      shared.shaders,
      width,
      height,
      ctx,
      theme,
      undefined,
      {
        samplesPerPixel: 4,
        maxTileSize: 64,
        onProgress: (p) => phases.push({ ...p }),
      },
    );
    const err = await shared.device.popErrorScope();
    if (err) {
      throw new Error(`WebGPU validation error in histogram export: ${err.message}`);
    }

    if (phases.length === 0 || phases[0].phase !== 'histogram-prepass') {
      throw new Error(
        `Expected histogram-prepass progress event first, got ${JSON.stringify(phases)}`,
      );
    }
    const last = phases[phases.length - 1];
    if (last.phase !== 'rendering' || last.completedTiles !== 6 || last.totalTiles !== 6) {
      throw new Error(`Expected final progress 6/6 rendering, got ${JSON.stringify(last)}`);
    }

    assertNonTrivialImage('histogram-tiled', tiled.pixels);
    assertPixelsIdentical('histogram-tiled-vs-untiled', untiled.pixels, tiled.pixels, width);
  },
});

Deno.test({
  name: 'OffscreenExporter: deep-zoom perturbation (1e-40) tiled vs untiled exact pixel parity',
  sanitizeOps: false,
  async fn() {
    const shared = await getShared();
    if (!shared) return;

    const width = 160;
    const height = 110;
    const aspect = width / height;
    const maxIter = 180;
    const zoomFe = floatExpFromPowerOf10(-40, 1.0);

    // Misiurewicz tip (-2.0 + 0i) at 1e-40 (beyond f32 underflow) with rich mixed escaping + bounded pixels
    const cr = '-2.0';
    const ci = '0.0';
    const payload = compute_deep_zoom_payload(
      cr,
      ci,
      '0',
      '0',
      zoomFe.mantissa,
      zoomFe.exp,
      maxIter,
      false,
      aspect,
      false,
    );

    const orbits: DeepZoomOrbitPayload = {
      primaryOrbit: new Uint32Array(payload.primary_orbit),
      primaryLen: payload.primary_len,
      primaryBla: new Uint32Array(payload.primary_bla),
      primaryBlaOffsets: new Uint32Array(payload.primary_bla_offsets),
      criticalOrbit: new Uint32Array(payload.critical_orbit),
      criticalLen: payload.critical_len,
      criticalBla: new Uint32Array(payload.critical_bla),
      criticalBlaOffsets: new Uint32Array(payload.critical_bla_offsets),
      primaryCycleStart: payload.primary_cycle_start,
      primaryCyclePeriod: payload.primary_cycle_period,
      primaryTrapRSqM: payload.primary_trap_r_sq_m,
      primaryTrapRSqExp: payload.primary_trap_r_sq_exp,
      primaryTrapDcSqM: payload.primary_trap_dc_sq_m,
      primaryTrapDcSqExp: payload.primary_trap_dc_sq_exp,
      criticalCycleStart: payload.critical_cycle_start,
      criticalCyclePeriod: payload.critical_cycle_period,
      primaryCycleBlaOffset: payload.primary_cycle_bla_offset,
      primaryCycleBlaLevels: payload.primary_cycle_bla_levels,
      criticalCycleBlaOffset: payload.critical_cycle_bla_offset,
      criticalCycleBlaLevels: payload.critical_cycle_bla_levels,
      blaMaxDcM: payload.bla_max_dc_m,
      blaMaxDcExp: payload.bla_max_dc_exp,
    };
    const refOffsetX = { mantissa: payload.ref_offset_x_m, exp: payload.ref_offset_x_exp };
    const refOffsetY = { mantissa: payload.ref_offset_y_m, exp: payload.ref_offset_y_exp };
    payload.free();

    const ctx = makeBaseContext({
      cr: 0,
      ci: 0,
      zoom: floatExpToNumber(zoomFe),
      zoomExp: zoomFe,
      panOffsetX: floatExpNeg(refOffsetX),
      panOffsetY: floatExpNeg(refOffsetY),
      computeMaxIter: maxIter,
      paletteMaxIter: maxIter,
      effectiveMathMode: 2,
    });
    const theme = makeBaseTheme({
      renderMode: 'perturbation',
      coloringMode: 'iteration',
      surfaceMode: 'soft-glow',
    });

    shared.device.pushErrorScope('validation');
    const untiled = await renderOffscreenTiled(
      shared.device,
      shared.shaders,
      width,
      height,
      ctx,
      theme,
      orbits,
      { samplesPerPixel: 4, maxTileSize: 512, stepLimitPerSlice: 90 },
    );
    const tiled = await renderOffscreenTiled(
      shared.device,
      shared.shaders,
      width,
      height,
      ctx,
      theme,
      orbits,
      { samplesPerPixel: 4, maxTileSize: 64, stepLimitPerSlice: 90 },
    );
    const err = await shared.device.popErrorScope();
    if (err) {
      throw new Error(`WebGPU validation error in deep-zoom export: ${err.message}`);
    }

    assertNonTrivialImage('deep-zoom-1e-40', tiled.pixels);
    assertPixelsIdentical('deep-zoom-1e-40-tiled-vs-untiled', untiled.pixels, tiled.pixels, width);
  },
});

Deno.test({
  name: 'OffscreenExporter: AbortSignal cancellation cleans up cleanly without WebGPU errors',
  sanitizeOps: false,
  async fn() {
    const shared = await getShared();
    if (!shared) return;

    const width = 128;
    const height = 128;
    const ctx = makeBaseContext();
    const theme = makeBaseTheme();

    // 1) Pre-aborted signal rejects immediately with AbortError
    const preAborted = new AbortController();
    preAborted.abort();
    let caughtPre: Error | null = null;
    try {
      await renderOffscreenTiled(
        shared.device,
        shared.shaders,
        width,
        height,
        ctx,
        theme,
        undefined,
        {
          maxTileSize: 64,
          signal: preAborted.signal,
        },
      );
    } catch (e) {
      caughtPre = e as Error;
    }
    if (!caughtPre || caughtPre.name !== 'AbortError') {
      throw new Error(`Expected AbortError on pre-aborted signal, got ${caughtPre}`);
    }

    // 2) Mid-export abort after first tile completes
    const midAbort = new AbortController();
    let tilesSeen = 0;
    let caughtMid: Error | null = null;

    shared.device.pushErrorScope('validation');
    try {
      await renderOffscreenTiled(
        shared.device,
        shared.shaders,
        width,
        height,
        ctx,
        theme,
        undefined,
        {
          samplesPerPixel: 2,
          maxTileSize: 64,
          signal: midAbort.signal,
          onProgress: (p) => {
            tilesSeen = p.completedTiles;
            if (p.completedTiles >= 1) {
              midAbort.abort();
            }
          },
        },
      );
    } catch (e) {
      caughtMid = e as Error;
    }
    await shared.device.queue.onSubmittedWorkDone();
    const err = await shared.device.popErrorScope();
    if (err) {
      throw new Error(`WebGPU validation error after abort: ${err.message}`);
    }
    if (!caughtMid || caughtMid.name !== 'AbortError') {
      throw new Error(`Expected AbortError on mid-export abort, got ${caughtMid}`);
    }
    if (tilesSeen !== 1) {
      throw new Error(`Expected abort after 1 completed tile, saw ${tilesSeen}`);
    }
  },
});

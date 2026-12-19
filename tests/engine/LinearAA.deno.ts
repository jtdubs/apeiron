/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck
/// <reference types="@webgpu/types" />
import { initEngine } from '../../src/engine/initEngine.ts';
import { PassManager } from '../../src/engine/PassManager.ts';
import {
  getSampleJitterNdc,
  renderOffscreenTiled,
  type OffscreenShaderSources,
} from '../../src/engine/OffscreenExporter.ts';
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

function srgbToLinear(c: number): number {
  const clamped = Math.min(1, Math.max(0, c));
  if (clamped <= 0.04045) return clamped / 12.92;
  return Math.pow((clamped + 0.055) / 1.055, 2.4);
}

function linearToSrgb(c: number): number {
  const clamped = Math.min(1, Math.max(0, c));
  if (clamped <= 0.0031308) return 12.92 * clamped;
  return 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
}

function evalCosineSrgb(
  t: number,
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
  d: [number, number, number],
): [number, number, number] {
  const twoPi = 6.28318530718;
  return [
    Math.min(1, Math.max(0, a[0] + b[0] * Math.cos(twoPi * (c[0] * t + d[0])))),
    Math.min(1, Math.max(0, a[1] + b[1] * Math.cos(twoPi * (c[1] * t + d[1])))),
    Math.min(1, Math.max(0, a[2] + b[2] * Math.cos(twoPi * (c[2] * t + d[2])))),
  ];
}

async function readTextureBytes(
  device: GPUDevice,
  texture: GPUTexture,
  width: number,
  height: number,
  bytesPerPixel: number,
): Promise<ArrayBuffer> {
  const bytesPerRow = Math.ceil((width * bytesPerPixel) / 256) * 256;
  const readBuffer = device.createBuffer({
    size: bytesPerRow * height,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });

  const encoder = device.createCommandEncoder();
  encoder.copyTextureToBuffer({ texture }, { buffer: readBuffer, bytesPerRow }, [width, height, 1]);
  device.queue.submit([encoder.finish()]);
  await device.queue.onSubmittedWorkDone();

  await readBuffer.mapAsync(GPUMapMode.READ);
  const mapped = new Uint8Array(readBuffer.getMappedRange());
  const packed = new Uint8Array(width * height * bytesPerPixel);
  for (let y = 0; y < height; y++) {
    packed.set(
      mapped.subarray(y * bytesPerRow, y * bytesPerRow + width * bytesPerPixel),
      y * width * bytesPerPixel,
    );
  }
  readBuffer.unmap();
  readBuffer.destroy();
  return packed.buffer;
}

function makeBaseContext(overrides: Record<string, unknown> = {}) {
  return {
    zr: 0,
    zi: 0,
    cr: -0.745,
    ci: 0.113,
    zoom: 0.08,
    computeMaxIter: 200,
    paletteMaxIter: 200,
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
    paletteA: [0.5, 0.5, 0.5] as [number, number, number],
    paletteB: [0.5, 0.5, 0.5] as [number, number, number],
    paletteC: [1.0, 1.0, 1.0] as [number, number, number],
    paletteD: [0.0, 0.33, 0.67] as [number, number, number],
    paletteName: 'watermelon',
    renderMode: 'f32',
    coloringMode: 'iteration',
    colorSpace: 'srgb',
    surfaceMode: 'off',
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

Deno.test({
  name: 'LinearAA: boundary halo elimination averages interior (black) + escaped linearly without mid-iter ghost halo',
  sanitizeOps: false,
  async fn() {
    const shared = await getShared();
    if (!shared) return;

    const width = 64;
    const height = 64;
    const maxIter = 128;
    const samples = 4;

    // Frame the period-2 bulb boundary with a palette where low/high t are dark and mid-t (~0.5) is bright white.
    // Raw G-Buffer averaging of interior (iter=128) + low-escaped (iter~10) lands near iter~64 (bright white halo!).
    const ctx = makeBaseContext({
      cr: -1.0,
      ci: 0.0,
      zoom: 0.35,
      computeMaxIter: maxIter,
      paletteMaxIter: maxIter,
    });
    const theme = makeBaseTheme({
      surfaceMode: 'off',
      coloringMode: 'iteration',
      colorDensity: 1.0,
      colorPhase: 0.0,
      paletteA: [0.5, 0.5, 0.5],
      paletteB: [0.5, 0.5, 0.5],
      paletteC: [1.0, 1.0, 1.0],
      paletteD: [0.5, 0.5, 0.5],
    });

    shared.device.pushErrorScope('validation');
    const pm = new PassManager(
      shared.device,
      width,
      height,
      'rgba8unorm',
      shared.shaders.mathShader,
      shared.shaders.resolveShader,
      shared.shaders.histogramShader,
      { disableTimestampQueries: true },
    );
    const targetTex = shared.device.createTexture({
      size: [width, height, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const targetView = targetTex.createView();

    try {
      await pm.ensurePipeline(1.0, 0.0, 0.0);

      const sampleColors: Uint8Array[] = [];
      const sampleIters: Float32Array[] = [];

      for (let s = 0; s < samples; s++) {
        const [jitterX, jitterY] = getSampleJitterNdc(s, width, height);
        // Compute sample s into g_buffer_0 (s=0) or g_buffer_scratch (s>0)
        pm.render(targetView, width, height, {
          context: ctx,
          theme,
          command: {
            renderScale: 1.0,
            stepLimit: maxIter,
            loadCheckpoint: false,
            clearCheckpoint: true,
            jitterX,
            jitterY,
            writeToScratch: s > 0,
            commitAccumSample: false,
            presentAccum: false,
          },
        });
        await pm.waitForCompletion();

        // Capture raw G-Buffer iter values for sample s
        const activeGb = pm.getActiveGBuffer()!;
        const gbFloats = new Float32Array(
          await readTextureBytes(shared.device, activeGb, width, height, 16),
        );
        const iters = new Float32Array(width * height);
        for (let p = 0; p < width * height; p++) {
          iters[p] = gbFloats[p * 4];
        }
        sampleIters.push(iters);

        // Capture 1x direct resolved color for sample s via fs_main
        pm.render(targetView, width, height, {
          context: ctx,
          theme,
          command: {
            renderScale: 1.0,
            stepLimit: 0,
            loadCheckpoint: false,
            clearCheckpoint: false,
            jitterX: 0,
            jitterY: 0,
            resolveOnly: true,
            commitFromScratch: s > 0,
            commitAccumSample: false,
            presentAccum: false,
          },
        });
        sampleColors.push(
          new Uint8Array(await readTextureBytes(shared.device, targetTex, width, height, 4)),
        );

        // Commit sample s into accumColorTexture (present on last sample)
        pm.render(targetView, width, height, {
          context: ctx,
          theme,
          command: {
            renderScale: 1.0,
            stepLimit: 0,
            loadCheckpoint: false,
            clearCheckpoint: false,
            jitterX: 0,
            jitterY: 0,
            resolveOnly: true,
            commitFromScratch: s > 0,
            clearAccum: s === 0,
            commitAccumSample: true,
            presentAccum: s === samples - 1,
          },
        });
      }

      const finalPixels = new Uint8Array(
        await readTextureBytes(shared.device, targetTex, width, height, 4),
      );

      let straddlingCount = 0;
      let haloAvoidedCount = 0;
      let maxDiff = 0;

      for (let p = 0; p < width * height; p++) {
        let interiorCount = 0;
        let escapedCount = 0;
        let iterSum = 0;
        for (let s = 0; s < samples; s++) {
          const it = sampleIters[s][p];
          iterSum += it;
          if (it >= maxIter) interiorCount++;
          else escapedCount++;
        }

        if (interiorCount > 0 && escapedCount > 0) {
          straddlingCount++;

          // Exact expected linear-RGB average of per-sample resolved colors
          let linR = 0;
          let linG = 0;
          let linB = 0;
          for (let s = 0; s < samples; s++) {
            const idx = p * 4;
            linR += srgbToLinear(sampleColors[s][idx] / 255);
            linG += srgbToLinear(sampleColors[s][idx + 1] / 255);
            linB += srgbToLinear(sampleColors[s][idx + 2] / 255);
          }
          const expR = Math.round(linearToSrgb(linR / samples) * 255);
          const expG = Math.round(linearToSrgb(linG / samples) * 255);
          const expB = Math.round(linearToSrgb(linB / samples) * 255);

          const idx = p * 4;
          const diffR = Math.abs(finalPixels[idx] - expR);
          const diffG = Math.abs(finalPixels[idx + 1] - expG);
          const diffB = Math.abs(finalPixels[idx + 2] - expB);
          maxDiff = Math.max(maxDiff, diffR, diffG, diffB);

          if (diffR > 2 || diffG > 2 || diffB > 2) {
            throw new Error(
              `Straddling boundary pixel ${p} diverged from linear average: got (${finalPixels[idx]},${finalPixels[idx + 1]},${finalPixels[idx + 2]}), expected (${expR},${expG},${expB})`,
            );
          }

          // Compare against what raw G-Buffer iteration averaging would have produced
          const meanIter = iterSum / samples;
          const [haloR] = evalCosineSrgb(
            meanIter / maxIter,
            theme.paletteA,
            theme.paletteB,
            theme.paletteC,
            theme.paletteD,
          );
          if (haloR * 255 - finalPixels[idx] > 40) {
            haloAvoidedCount++;
          }
        }
      }

      if (straddlingCount < 10) {
        throw new Error(`Expected >= 10 boundary-straddling pixels, found ${straddlingCount}`);
      }
      if (haloAvoidedCount < 5) {
        throw new Error(
          `Expected >= 5 pixels where ghost halo was eliminated vs raw iter average, found ${haloAvoidedCount}`,
        );
      }
      if (maxDiff > 2) {
        throw new Error(`Unexpected max channel diff: ${maxDiff}`);
      }
    } finally {
      targetTex.destroy();
      pm.destroy();
    }

    const err = await shared.device.popErrorScope();
    if (err) {
      throw new Error(`WebGPU validation error: ${err.message}`);
    }
  },
});

Deno.test({
  name: 'LinearAA: high-density frequency aliasing matches linear_to_srgb(mean(srgb_to_linear(c_i))) rather than palette(mean(iter_i))',
  sanitizeOps: false,
  async fn() {
    const shared = await getShared();
    if (!shared) return;

    const width = 64;
    const height = 64;
    const maxIter = 200;
    const samples = 4;

    const ctx = makeBaseContext({
      cr: -0.745,
      ci: 0.113,
      zoom: 0.08,
      computeMaxIter: maxIter,
      paletteMaxIter: maxIter,
    });
    const theme = makeBaseTheme({
      surfaceMode: 'off',
      coloringMode: 'iteration',
      colorDensity: 64.0,
      colorPhase: 0.0,
    });

    shared.device.pushErrorScope('validation');
    const pm = new PassManager(
      shared.device,
      width,
      height,
      'rgba8unorm',
      shared.shaders.mathShader,
      shared.shaders.resolveShader,
      shared.shaders.histogramShader,
      { disableTimestampQueries: true },
    );
    const targetTex = shared.device.createTexture({
      size: [width, height, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const targetView = targetTex.createView();

    try {
      await pm.ensurePipeline(1.0, 0.0, 0.0);

      const sampleColors: Uint8Array[] = [];
      const sampleIters: Float32Array[] = [];

      for (let s = 0; s < samples; s++) {
        const [jitterX, jitterY] = getSampleJitterNdc(s, width, height);
        pm.render(targetView, width, height, {
          context: ctx,
          theme,
          command: {
            renderScale: 1.0,
            stepLimit: maxIter,
            loadCheckpoint: false,
            clearCheckpoint: true,
            jitterX,
            jitterY,
            writeToScratch: s > 0,
            commitAccumSample: false,
            presentAccum: false,
          },
        });
        await pm.waitForCompletion();

        const activeGb = pm.getActiveGBuffer()!;
        const gbFloats = new Float32Array(
          await readTextureBytes(shared.device, activeGb, width, height, 16),
        );
        const iters = new Float32Array(width * height);
        for (let p = 0; p < width * height; p++) {
          iters[p] = gbFloats[p * 4];
        }
        sampleIters.push(iters);

        pm.render(targetView, width, height, {
          context: ctx,
          theme,
          command: {
            renderScale: 1.0,
            stepLimit: 0,
            loadCheckpoint: false,
            clearCheckpoint: false,
            jitterX: 0,
            jitterY: 0,
            resolveOnly: true,
            commitFromScratch: s > 0,
            commitAccumSample: false,
            presentAccum: false,
          },
        });
        sampleColors.push(
          new Uint8Array(await readTextureBytes(shared.device, targetTex, width, height, 4)),
        );

        pm.render(targetView, width, height, {
          context: ctx,
          theme,
          command: {
            renderScale: 1.0,
            stepLimit: 0,
            loadCheckpoint: false,
            clearCheckpoint: false,
            jitterX: 0,
            jitterY: 0,
            resolveOnly: true,
            commitFromScratch: s > 0,
            clearAccum: s === 0,
            commitAccumSample: true,
            presentAccum: s === samples - 1,
          },
        });
      }

      const finalPixels = new Uint8Array(
        await readTextureBytes(shared.device, targetTex, width, height, 4),
      );

      let escapedAllCount = 0;
      let aliasedDivergenceCount = 0;

      for (let p = 0; p < width * height; p++) {
        let allEscaped = true;
        let iterSum = 0;
        for (let s = 0; s < samples; s++) {
          const it = sampleIters[s][p];
          if (it >= maxIter || it < 0) {
            allEscaped = false;
            break;
          }
          iterSum += it;
        }
        if (!allEscaped) continue;
        escapedAllCount++;

        let linR = 0;
        let linG = 0;
        let linB = 0;
        for (let s = 0; s < samples; s++) {
          const idx = p * 4;
          linR += srgbToLinear(sampleColors[s][idx] / 255);
          linG += srgbToLinear(sampleColors[s][idx + 1] / 255);
          linB += srgbToLinear(sampleColors[s][idx + 2] / 255);
        }
        const expR = Math.round(linearToSrgb(linR / samples) * 255);
        const expG = Math.round(linearToSrgb(linG / samples) * 255);
        const expB = Math.round(linearToSrgb(linB / samples) * 255);

        const idx = p * 4;
        const diff = Math.max(
          Math.abs(finalPixels[idx] - expR),
          Math.abs(finalPixels[idx + 1] - expG),
          Math.abs(finalPixels[idx + 2] - expB),
        );
        if (diff > 2) {
          throw new Error(
            `High-density pixel ${p} diverged from linear RGB average (diff=${diff}): got (${finalPixels[idx]},${finalPixels[idx + 1]},${finalPixels[idx + 2]}), expected (${expR},${expG},${expB})`,
          );
        }

        const meanIter = iterSum / samples;
        const [naiveR, naiveG, naiveB] = evalCosineSrgb(
          (meanIter / maxIter) * theme.colorDensity + theme.colorPhase,
          theme.paletteA,
          theme.paletteB,
          theme.paletteC,
          theme.paletteD,
        );
        const naiveDiff = Math.max(
          Math.abs(Math.round(naiveR * 255) - expR),
          Math.abs(Math.round(naiveG * 255) - expG),
          Math.abs(Math.round(naiveB * 255) - expB),
        );
        if (naiveDiff > 40) {
          aliasedDivergenceCount++;
        }
      }

      if (escapedAllCount < 100) {
        throw new Error(`Expected >= 100 escaped pixels, got ${escapedAllCount}`);
      }
      if (aliasedDivergenceCount < 50) {
        throw new Error(
          `Expected >= 50 high-frequency pixels where palette(mean(iter)) diverges >40 from linear AA, got ${aliasedDivergenceCount}`,
        );
      }
    } finally {
      targetTex.destroy();
      pm.destroy();
    }

    const err = await shared.device.popErrorScope();
    if (err) {
      throw new Error(`WebGPU validation error: ${err.message}`);
    }
  },
});

Deno.test({
  name: 'LinearAA: 1x parity between fs_accum_linear -> fs_present_accum and direct fs_main (±1/255), plus bit-identical 1x OffscreenExporter',
  sanitizeOps: false,
  async fn() {
    const shared = await getShared();
    if (!shared) return;

    const width = 64;
    const height = 64;
    const ctx = makeBaseContext({ computeMaxIter: 200, paletteMaxIter: 200 });
    const theme = makeBaseTheme({
      surfaceMode: '3d-topography',
      coloringMode: 'iteration',
      colorSpace: 'oklch',
    });

    shared.device.pushErrorScope('validation');
    const pm = new PassManager(
      shared.device,
      width,
      height,
      'rgba8unorm',
      shared.shaders.mathShader,
      shared.shaders.resolveShader,
      shared.shaders.histogramShader,
      { disableTimestampQueries: true },
    );
    const targetTex = shared.device.createTexture({
      size: [width, height, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const targetView = targetTex.createView();

    let directFsMain: Uint8Array;
    let accum1xPixels: Uint8Array;

    try {
      await pm.ensurePipeline(1.0, 0.0, 0.0);

      // 1. Direct fs_main render
      pm.render(targetView, width, height, {
        context: ctx,
        theme,
        command: {
          renderScale: 1.0,
          stepLimit: 200,
          loadCheckpoint: false,
          clearCheckpoint: true,
          jitterX: 0.0,
          jitterY: 0.0,
          writeToScratch: false,
          commitAccumSample: false,
          presentAccum: false,
        },
      });
      await pm.waitForCompletion();
      directFsMain = new Uint8Array(
        await readTextureBytes(shared.device, targetTex, width, height, 4),
      );

      // 2. 1-sample fs_accum_linear -> fs_present_accum from the exact same g_buffer_0
      pm.render(targetView, width, height, {
        context: ctx,
        theme,
        command: {
          renderScale: 1.0,
          stepLimit: 0,
          loadCheckpoint: false,
          clearCheckpoint: false,
          jitterX: 0.0,
          jitterY: 0.0,
          resolveOnly: true,
          commitFromScratch: false,
          clearAccum: true,
          commitAccumSample: true,
          presentAccum: true,
        },
      });
      accum1xPixels = new Uint8Array(
        await readTextureBytes(shared.device, targetTex, width, height, 4),
      );
    } finally {
      targetTex.destroy();
      pm.destroy();
    }

    // Verify 1x accum -> present matches direct fs_main within ±1/255
    let maxChannelDiff = 0;
    for (let i = 0; i < directFsMain.length; i++) {
      const d = Math.abs(directFsMain[i] - accum1xPixels[i]);
      if (d > maxChannelDiff) maxChannelDiff = d;
    }
    if (maxChannelDiff > 1) {
      throw new Error(
        `1x fs_accum_linear -> fs_present_accum diverged from fs_main by ${maxChannelDiff}/255 (expected <= 1)`,
      );
    }

    // Verify OffscreenExporter samplesPerPixel=1 (tiled & untiled) is bit-identical to direct fs_main
    const export1xUntiled = await renderOffscreenTiled(
      shared.device,
      shared.shaders,
      width,
      height,
      ctx,
      theme,
      undefined,
      { samplesPerPixel: 1, maxTileSize: 256, stepLimitPerSlice: 200 },
    );
    const export1xTiled = await renderOffscreenTiled(
      shared.device,
      shared.shaders,
      width,
      height,
      ctx,
      theme,
      undefined,
      { samplesPerPixel: 1, maxTileSize: 32, stepLimitPerSlice: 200 },
    );

    const err = await shared.device.popErrorScope();
    if (err) {
      throw new Error(`WebGPU validation error: ${err.message}`);
    }

    for (let i = 0; i < directFsMain.length; i++) {
      if (export1xUntiled.pixels[i] !== directFsMain[i]) {
        throw new Error(
          `OffscreenExporter 1x untiled mismatch at byte ${i}: ${export1xUntiled.pixels[i]} !== ${directFsMain[i]}`,
        );
      }
      if (export1xTiled.pixels[i] !== directFsMain[i]) {
        throw new Error(
          `OffscreenExporter 1x tiled mismatch at byte ${i}: ${export1xTiled.pixels[i]} !== ${directFsMain[i]}`,
        );
      }
    }
  },
});

Deno.test({
  name: 'LinearAA: multi-sample tiled histogram export matches untiled render with zero tile-boundary seams',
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
      colorDensity: 12.0,
    });

    shared.device.pushErrorScope('validation');
    const untiled = await renderOffscreenTiled(
      shared.device,
      shared.shaders,
      width,
      height,
      ctx,
      theme,
      undefined,
      { samplesPerPixel: 4, maxTileSize: 512, stepLimitPerSlice: 128 },
    );
    const tiled = await renderOffscreenTiled(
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

    if (untiled.tilesRendered !== 1 || tiled.tilesRendered !== 6) {
      throw new Error(
        `Unexpected tile counts: untiled=${untiled.tilesRendered}, tiled=${tiled.tilesRendered}`,
      );
    }

    for (let i = 0; i < untiled.pixels.length; i++) {
      if (untiled.pixels[i] !== tiled.pixels[i]) {
        const px = Math.floor(i / 4);
        const x = px % width;
        const y = Math.floor(px / width);
        throw new Error(
          `Tiled histogram mismatch at (${x}, ${y}) ch=${i % 4}: untiled=${untiled.pixels[i]} !== tiled=${tiled.pixels[i]}`,
        );
      }
    }
  },
});

Deno.test({
  name: 'LinearAA: K=4 live multi-layer fs_main matches 4-sample accum_color within ±1/255 across high-density & boundary regions',
  sanitizeOps: false,
  async fn() {
    const shared = await getShared();
    if (!shared) return;

    const width = 64;
    const height = 64;
    const maxIter = 200;
    const K = 4;

    const ctx = makeBaseContext({
      cr: -0.745,
      ci: 0.113,
      zoom: 0.08,
      computeMaxIter: maxIter,
      paletteMaxIter: maxIter,
    });
    const theme = makeBaseTheme({
      surfaceMode: '3d-topography',
      coloringMode: 'iteration',
      colorSpace: 'oklch',
      colorDensity: 48.0,
      colorPhase: 0.25,
    });

    shared.device.pushErrorScope('validation');
    const pm = new PassManager(
      shared.device,
      width,
      height,
      'rgba8unorm',
      shared.shaders.mathShader,
      shared.shaders.resolveShader,
      shared.shaders.histogramShader,
      { disableTimestampQueries: true, cacheLayers: K },
    );
    const targetTex = shared.device.createTexture({
      size: [width, height, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const targetView = targetTex.createView();

    let live4xPixels: Uint8Array;
    let accum4xPixels: Uint8Array;

    try {
      await pm.ensurePipeline(1.0, 0.0, 0.0);

      // Compute Samples 0..3 into cache layers 0..3 and accumulate each via fs_accum_linear
      for (let s = 0; s < K; s++) {
        const [jitterX, jitterY] = getSampleJitterNdc(s, width, height);
        pm.render(targetView, width, height, {
          context: ctx,
          theme,
          command: {
            renderScale: 1.0,
            stepLimit: maxIter,
            loadCheckpoint: false,
            clearCheckpoint: true,
            jitterX,
            jitterY,
            writeToScratch: false,
            writeLayerIndex: s,
            commitAccumSample: false,
            presentAccum: false,
          },
        });
        await pm.waitForCompletion();

        pm.render(targetView, width, height, {
          context: ctx,
          theme,
          command: {
            renderScale: 1.0,
            stepLimit: 0,
            loadCheckpoint: false,
            clearCheckpoint: false,
            jitterX: 0,
            jitterY: 0,
            resolveOnly: true,
            commitFromScratch: false,
            commitLayerIndex: s,
            clearAccum: s === 0,
            commitAccumSample: true,
            presentAccum: s === K - 1,
          },
        });
      }

      accum4xPixels = new Uint8Array(
        await readTextureBytes(shared.device, targetTex, width, height, 4),
      );

      // Now resolve all 4 cached layers live in a single fs_main pass (simulating 60fps scrub/cycle)
      pm.render(targetView, width, height, {
        context: ctx,
        theme,
        command: {
          renderScale: 1.0,
          stepLimit: 0,
          loadCheckpoint: false,
          clearCheckpoint: false,
          jitterX: 0,
          jitterY: 0,
          resolveOnly: true,
          commitAccumSample: false,
          presentAccum: false,
          presentCachedCount: K,
        },
      });
      live4xPixels = new Uint8Array(
        await readTextureBytes(shared.device, targetTex, width, height, 4),
      );
    } finally {
      targetTex.destroy();
      pm.destroy();
    }

    const err = await shared.device.popErrorScope();
    if (err) {
      throw new Error(`WebGPU validation error: ${err.message}`);
    }

    let maxDiff = 0;
    for (let i = 0; i < accum4xPixels.length; i++) {
      const d = Math.abs(live4xPixels[i] - accum4xPixels[i]);
      if (d > maxDiff) maxDiff = d;
    }
    if (maxDiff > 1) {
      throw new Error(
        `K=4 live fs_main diverged from 4-sample accum_color by ${maxDiff}/255 (expected <= 1)`,
      );
    }
  },
});

Deno.test({
  name: 'LinearAA: fs_commit_cached (4 layers in 1 draw) + Samples 4..7 matches uninterrupted 8-sample accum_color within ±1/255',
  sanitizeOps: false,
  async fn() {
    const shared = await getShared();
    if (!shared) return;

    const width = 64;
    const height = 64;
    const maxIter = 200;
    const K = 4;
    const totalSamples = 8;

    const ctx = makeBaseContext({
      cr: -0.745,
      ci: 0.113,
      zoom: 0.08,
      computeMaxIter: maxIter,
      paletteMaxIter: maxIter,
    });
    const theme = makeBaseTheme({
      surfaceMode: '3d-topography',
      coloringMode: 'iteration',
      colorSpace: 'srgb',
      colorDensity: 24.0,
      colorPhase: 0.4,
    });

    shared.device.pushErrorScope('validation');
    const pm = new PassManager(
      shared.device,
      width,
      height,
      'rgba8unorm',
      shared.shaders.mathShader,
      shared.shaders.resolveShader,
      shared.shaders.histogramShader,
      { disableTimestampQueries: true, cacheLayers: K },
    );
    const targetTex = shared.device.createTexture({
      size: [width, height, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const targetView = targetTex.createView();

    let uninterrupted8x: Uint8Array;
    let reseeded8x: Uint8Array;

    try {
      await pm.ensurePipeline(1.0, 0.0, 0.0);

      // 1. Uninterrupted 8-sample accumulation (Samples 0..3 cached in layers 0..3, Samples 4..7 in scratch)
      for (let s = 0; s < totalSamples; s++) {
        const [jitterX, jitterY] = getSampleJitterNdc(s, width, height);
        const inCache = s < K;
        pm.render(targetView, width, height, {
          context: ctx,
          theme,
          command: {
            renderScale: 1.0,
            stepLimit: maxIter,
            loadCheckpoint: false,
            clearCheckpoint: true,
            jitterX,
            jitterY,
            writeToScratch: !inCache,
            writeLayerIndex: inCache ? s : undefined,
            commitAccumSample: false,
            presentAccum: false,
          },
        });
        await pm.waitForCompletion();

        pm.render(targetView, width, height, {
          context: ctx,
          theme,
          command: {
            renderScale: 1.0,
            stepLimit: 0,
            loadCheckpoint: false,
            clearCheckpoint: false,
            jitterX: 0,
            jitterY: 0,
            resolveOnly: true,
            commitFromScratch: !inCache,
            commitLayerIndex: inCache ? s : undefined,
            clearAccum: s === 0,
            commitAccumSample: true,
            presentAccum: s === totalSamples - 1,
          },
        });
      }
      uninterrupted8x = new Uint8Array(
        await readTextureBytes(shared.device, targetTex, width, height, 4),
      );

      // 2. Simulate theme-settle re-seed: commit cached layers 0..3 in 1 draw via fs_commit_cached,
      //    then compute & commit ONLY Samples 4..7 in scratch!
      pm.render(targetView, width, height, {
        context: ctx,
        theme,
        command: {
          renderScale: 1.0,
          stepLimit: 0,
          loadCheckpoint: false,
          clearCheckpoint: false,
          jitterX: 0,
          jitterY: 0,
          resolveOnly: true,
          commitCachedCount: K,
          clearAccum: true,
          presentAccum: false,
        },
      });

      for (let s = K; s < totalSamples; s++) {
        const [jitterX, jitterY] = getSampleJitterNdc(s, width, height);
        pm.render(targetView, width, height, {
          context: ctx,
          theme,
          command: {
            renderScale: 1.0,
            stepLimit: maxIter,
            loadCheckpoint: false,
            clearCheckpoint: true,
            jitterX,
            jitterY,
            writeToScratch: true,
            commitAccumSample: false,
            presentAccum: false,
          },
        });
        await pm.waitForCompletion();

        pm.render(targetView, width, height, {
          context: ctx,
          theme,
          command: {
            renderScale: 1.0,
            stepLimit: 0,
            loadCheckpoint: false,
            clearCheckpoint: false,
            jitterX: 0,
            jitterY: 0,
            resolveOnly: true,
            commitFromScratch: true,
            clearAccum: false,
            commitAccumSample: true,
            presentAccum: s === totalSamples - 1,
          },
        });
      }
      reseeded8x = new Uint8Array(
        await readTextureBytes(shared.device, targetTex, width, height, 4),
      );
    } finally {
      targetTex.destroy();
      pm.destroy();
    }

    const err = await shared.device.popErrorScope();
    if (err) {
      throw new Error(`WebGPU validation error: ${err.message}`);
    }

    let maxDiff = 0;
    for (let i = 0; i < uninterrupted8x.length; i++) {
      const d = Math.abs(reseeded8x[i] - uninterrupted8x[i]);
      if (d > maxDiff) maxDiff = d;
    }
    if (maxDiff > 1) {
      throw new Error(
        `fs_commit_cached(4) + Samples 4..7 diverged from uninterrupted 8x by ${maxDiff}/255 (expected <= 1)`,
      );
    }
  },
});

Deno.test({
  name: 'LinearAA: K=1 fallback fs_commit_cached and fs_main match 1-sample fs_accum_linear within ±1/255',
  sanitizeOps: false,
  async fn() {
    const shared = await getShared();
    if (!shared) return;

    const width = 64;
    const height = 64;
    const maxIter = 200;

    const ctx = makeBaseContext({ computeMaxIter: maxIter, paletteMaxIter: maxIter });
    const theme = makeBaseTheme({
      surfaceMode: 'contours',
      coloringMode: 'log-de',
      colorSpace: 'oklch',
    });

    shared.device.pushErrorScope('validation');
    const pm = new PassManager(
      shared.device,
      width,
      height,
      'rgba8unorm',
      shared.shaders.mathShader,
      shared.shaders.resolveShader,
      shared.shaders.histogramShader,
      { disableTimestampQueries: true, cacheLayers: 1 },
    );
    const targetTex = shared.device.createTexture({
      size: [width, height, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const targetView = targetTex.createView();

    let fsMainPixels: Uint8Array;
    let commitCached1xPixels: Uint8Array;

    try {
      await pm.ensurePipeline(1.0, 0.0, 0.0);

      pm.render(targetView, width, height, {
        context: ctx,
        theme,
        command: {
          renderScale: 1.0,
          stepLimit: maxIter,
          loadCheckpoint: false,
          clearCheckpoint: true,
          jitterX: 0,
          jitterY: 0,
          writeToScratch: false,
          writeLayerIndex: 0,
          commitAccumSample: false,
          presentAccum: false,
          presentCachedCount: 1,
        },
      });
      await pm.waitForCompletion();
      fsMainPixels = new Uint8Array(
        await readTextureBytes(shared.device, targetTex, width, height, 4),
      );

      pm.render(targetView, width, height, {
        context: ctx,
        theme,
        command: {
          renderScale: 1.0,
          stepLimit: 0,
          loadCheckpoint: false,
          clearCheckpoint: false,
          jitterX: 0,
          jitterY: 0,
          resolveOnly: true,
          commitCachedCount: 1,
          clearAccum: true,
          presentAccum: true,
        },
      });
      commitCached1xPixels = new Uint8Array(
        await readTextureBytes(shared.device, targetTex, width, height, 4),
      );
    } finally {
      targetTex.destroy();
      pm.destroy();
    }

    const err = await shared.device.popErrorScope();
    if (err) {
      throw new Error(`WebGPU validation error: ${err.message}`);
    }

    let maxDiff = 0;
    for (let i = 0; i < fsMainPixels.length; i++) {
      const d = Math.abs(commitCached1xPixels[i] - fsMainPixels[i]);
      if (d > maxDiff) maxDiff = d;
    }
    if (maxDiff > 1) {
      throw new Error(
        `K=1 fs_commit_cached diverged from fs_main by ${maxDiff}/255 (expected <= 1)`,
      );
    }
  },
});

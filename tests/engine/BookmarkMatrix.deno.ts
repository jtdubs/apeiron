/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck
/// <reference types="@webgpu/types" />
import path from 'node:path';
import initWasm, {
  compute_deep_zoom_payload,
} from '../../src/engine/math-workers/wasm/rust_math.js';
import { initEngine } from '../../src/engine/initEngine.ts';
import { PassManager, type DeepZoomOrbitPayload } from '../../src/engine/PassManager.ts';
import { resolveEffectiveMathMode, isPerturbationMathMode } from '../../src/engine/mathTier.ts';
import { DEEP_ZOOM_PRESETS, type DeepZoomPreset } from '../../src/ui/presets/deepZoomPresets.ts';
import { calculateMaxIter } from '../../src/ui/stores/viewportStore.ts';
import {
  FLOAT_EXP_ZERO,
  type FloatExp,
  floatExpNeg,
  floatExpToNumber,
} from '../../src/util/floatExp.ts';
import {
  getCompiledMathShader,
  getHistogramShader,
  getResolveShader,
} from './compileShaderHelper.ts';

interface SharedGpu {
  device: GPUDevice;
  mathShader: string;
  resolveShader: string;
  histogramShader: string;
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
      return { device: engine.device, mathShader, resolveShader, histogramShader };
    })();
  }
  return sharedPromise;
}

function makeBaseTheme() {
  return {
    themeVersion: 1,
    paletteA: [0.5, 0.5, 0.5],
    paletteB: [0.5, 0.5, 0.5],
    paletteC: [1.0, 1.0, 1.0],
    paletteD: [0.0, 0.33, 0.67],
    paletteName: 'watermelon',
    renderMode: 'auto',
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
  };
}

function computeExponentBranchMode(exponent: number): number {
  if (exponent === 2.0) return 1;
  if (Number.isInteger(exponent) && exponent > 1.0) return 2;
  return 0;
}

function buildPerturbOrbits(
  preset: DeepZoomPreset,
  maxIter: number,
  aspect: number,
): {
  orbits: DeepZoomOrbitPayload;
  refOffsetX: FloatExp;
  refOffsetY: FloatExp;
} {
  const isJulia = Math.abs(preset.sliceAngle - Math.PI / 2) < 1e-4;
  const payload = compute_deep_zoom_payload(
    preset.anchorCr,
    preset.anchorCi,
    preset.anchorZr,
    preset.anchorZi,
    preset.zoomExp.mantissa,
    preset.zoomExp.exp,
    maxIter,
    isJulia,
    aspect,
    false,
  );
  const orbits: DeepZoomOrbitPayload = {
    primaryOrbit: new Uint32Array(payload.primary_orbit),
    primaryLen: payload.primary_len,
    criticalOrbit: new Uint32Array(payload.critical_orbit),
    criticalLen: payload.critical_len,
    primaryBla: new Uint32Array(payload.primary_bla),
    primaryBlaOffsets: new Uint32Array(payload.primary_bla_offsets),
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
  return { orbits, refOffsetX, refOffsetY };
}

async function readGBufferRGBA32F(
  device: GPUDevice,
  texture: GPUTexture,
  width: number,
  height: number,
): Promise<Float32Array> {
  const bytesPerPixel = 16;
  const bytesPerRow = Math.ceil((width * bytesPerPixel) / 256) * 256;
  const totalBytes = bytesPerRow * height;

  const staging = device.createBuffer({
    size: totalBytes,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });

  const enc = device.createCommandEncoder();
  enc.copyTextureToBuffer(
    { texture },
    { buffer: staging, bytesPerRow, rowsPerImage: height },
    { width, height, depthOrArrayLayers: 1 },
  );
  device.queue.submit([enc.finish()]);
  await device.queue.onSubmittedWorkDone();

  await staging.mapAsync(GPUMapMode.READ);
  const mapped = new Uint8Array(staging.getMappedRange());
  const out = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const rowFloats = new Float32Array(
      mapped.buffer,
      mapped.byteOffset + y * bytesPerRow,
      width * 4,
    );
    out.set(rowFloats, y * width * 4);
  }
  staging.unmap();
  staging.destroy();
  return out;
}

async function readRGBA8(
  device: GPUDevice,
  texture: GPUTexture,
  width: number,
  height: number,
): Promise<Uint8ClampedArray> {
  const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
  const staging = device.createBuffer({
    size: bytesPerRow * height,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });

  const enc = device.createCommandEncoder();
  enc.copyTextureToBuffer(
    { texture },
    { buffer: staging, bytesPerRow, rowsPerImage: height },
    { width, height, depthOrArrayLayers: 1 },
  );
  device.queue.submit([enc.finish()]);
  await device.queue.onSubmittedWorkDone();

  await staging.mapAsync(GPUMapMode.READ);
  const mapped = new Uint8Array(staging.getMappedRange());
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    out.set(mapped.subarray(y * bytesPerRow, y * bytesPerRow + width * 4), y * width * 4);
  }
  staging.unmap();
  staging.destroy();
  return out;
}

function assertValidGBuffer(
  label: string,
  gBuffer: Float32Array,
  maxIter: number,
  activeWidth: number,
  activeHeight: number,
  strideWidth: number,
) {
  let escapedCount = 0;
  let minEscapedIter = Infinity;
  let maxEscapedIter = -Infinity;

  for (let y = 0; y < activeHeight; y++) {
    for (let x = 0; x < activeWidth; x++) {
      const idx = (y * strideWidth + x) * 4;
      const iter = gBuffer[idx];
      const de = gBuffer[idx + 1];
      const nx = gBuffer[idx + 2];
      const ny = gBuffer[idx + 3];

      if (
        !Number.isFinite(iter) ||
        !Number.isFinite(de) ||
        !Number.isFinite(nx) ||
        !Number.isFinite(ny)
      ) {
        throw new Error(
          `[${label}] Non-finite G-Buffer at (${x},${y}): (${iter}, ${de}, ${nx}, ${ny})`,
        );
      }

      if (iter < 0) {
        throw new Error(
          `[${label}] Negative yield sentinel (${iter}) remained at (${x},${y}) after deepening`,
        );
      }

      if (iter > 0 && iter < maxIter - 0.5) {
        escapedCount++;
        if (iter < minEscapedIter) minEscapedIter = iter;
        if (iter > maxEscapedIter) maxEscapedIter = iter;
      }
    }
  }

  if (escapedCount === 0) {
    throw new Error(`[${label}] Blackout: 0 escaped pixels (all interior or zero)`);
  }
  if (maxEscapedIter - minEscapedIter <= 1e-4) {
    throw new Error(
      `[${label}] Flat/quantized escaped iterations: min=${minEscapedIter}, max=${maxEscapedIter}, escaped=${escapedCount}`,
    );
  }
}

Deno.test({
  name: 'BookmarkMatrix: all 19 curated presets render cleanly on their active math tier without NaNs or blackouts',
  sanitizeOps: false,
  async fn() {
    const shared = await getShared();
    if (!shared) return;
    const { device, mathShader, resolveShader, histogramShader } = shared;

    if (DEEP_ZOOM_PRESETS.length !== 19) {
      throw new Error(`Expected 19 curated presets, found ${DEEP_ZOOM_PRESETS.length}`);
    }

    const width = 24;
    const height = 24;
    const aspect = width / height;

    const pm = new PassManager(
      device,
      width,
      height,
      'rgba8unorm',
      mathShader,
      resolveShader,
      histogramShader,
      { disableTimestampQueries: true },
    );
    const targetTex = device.createTexture({
      size: [width, height],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const targetView = targetTex.createView();

    const tierCounts = new Map<number, number>();

    try {
      for (const preset of DEEP_ZOOM_PRESETS) {
        const maxIter = calculateMaxIter(preset.zoomExp);
        const mode = resolveEffectiveMathMode(
          {
            exponent: preset.exponent,
            sliceAngle: preset.sliceAngle,
            hasDeepOrbit: true,
            zoom: floatExpToNumber(preset.zoomExp),
            zoomExp: preset.zoomExp,
            projectionMode: 'planar',
          },
          { renderMode: 'auto' },
          aspect,
        );
        tierCounts.set(mode, (tierCounts.get(mode) ?? 0) + 1);

        let panOffsetX: FloatExp = FLOAT_EXP_ZERO;
        let panOffsetY: FloatExp = FLOAT_EXP_ZERO;

        if (isPerturbationMathMode(mode)) {
          const { orbits, refOffsetX, refOffsetY } = buildPerturbOrbits(preset, maxIter, aspect);
          pm.setDeepZoomOrbits(orbits);
          panOffsetX = floatExpNeg(refOffsetX);
          panOffsetY = floatExpNeg(refOffsetY);
        }

        const branchMode = computeExponentBranchMode(preset.exponent);
        await pm.ensurePipeline(branchMode, mode, 0);

        const stepLimit = Math.min(maxIter, 4096);
        const maxSlices = Math.max(8, Math.ceil(maxIter / stepLimit) + 4);

        device.pushErrorScope('validation');
        let done = false;
        for (let slice = 0; slice < maxSlices && !done; slice++) {
          const isFirst = slice === 0;
          pm.render(targetView, width, height, {
            context: {
              zr: parseFloat(preset.anchorZr),
              zi: parseFloat(preset.anchorZi),
              cr: parseFloat(preset.anchorCr),
              ci: parseFloat(preset.anchorCi),
              zoom: floatExpToNumber(preset.zoomExp),
              zoomExp: preset.zoomExp,
              panOffsetX,
              panOffsetY,
              computeMaxIter: maxIter,
              paletteMaxIter: maxIter,
              sliceAngle: preset.sliceAngle,
              exponent: preset.exponent,
              roll: 0,
              projectionMode: 'planar',
              effectiveMathMode: mode,
              skipIter: 0,
              debugViewMode: 0,
            },
            command: {
              renderScale: 1.0,
              stepLimit,
              loadCheckpoint: !isFirst,
              clearCheckpoint: isFirst,
              jitterX: 0,
              jitterY: 0,
              sampleIndex: 0,
              targetSamples: 1,
              resolveOnly: false,
            },
            theme: makeBaseTheme(),
          });
          done = await pm.waitForCompletion();
        }
        const err = await device.popErrorScope();
        if (err) {
          throw new Error(`[${preset.id}] WebGPU validation error: ${err.message}`);
        }
        if (!done) {
          throw new Error(
            `[${preset.id}] Did not converge within ${maxSlices} slices (maxIter=${maxIter})`,
          );
        }

        const gBuffer = await readGBufferRGBA32F(device, pm.getActiveGBuffer()!, width, height);
        assertValidGBuffer(`${preset.id} (tier ${mode})`, gBuffer, maxIter, width, height, width);
      }

      // Ensure the curated matrix exercises all 4 math tiers (F32=0, DS=1, PerturbExp=2, PerturbF32=3)
      for (const tier of [0, 1, 2, 3]) {
        if ((tierCounts.get(tier) ?? 0) === 0) {
          throw new Error(`Expected curated presets to exercise tier ${tier}, but count was 0`);
        }
      }
    } finally {
      targetTex.destroy();
      pm.destroy();
    }
  },
});

Deno.test({
  name: 'BookmarkMatrix: interactive ADRS renderScale=0.125 on non-power-of-two 73x59 canvas (DS + Perturb Exp)',
  sanitizeOps: false,
  async fn() {
    const shared = await getShared();
    if (!shared) return;
    const { device, mathShader, resolveShader, histogramShader } = shared;

    const width = 73;
    const height = 59;
    const aspect = width / height;
    const renderScale = 0.125;
    const drsW = Math.max(1, Math.min(width, Math.floor(width * renderScale)));
    const drsH = Math.max(1, Math.min(height, Math.floor(height * renderScale)));

    const targetPresetIds = ['feigenbaum-point', 'period-3-antenna-spiral'];
    const presets = targetPresetIds.map((id) => {
      const p = DEEP_ZOOM_PRESETS.find((item) => item.id === id);
      if (!p) throw new Error(`Missing expected preset ${id}`);
      return p;
    });

    const pm = new PassManager(
      device,
      width,
      height,
      'rgba8unorm',
      mathShader,
      resolveShader,
      histogramShader,
      { disableTimestampQueries: true },
    );
    const targetTex = device.createTexture({
      size: [width, height],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const targetView = targetTex.createView();

    try {
      for (const preset of presets) {
        const maxIter = calculateMaxIter(preset.zoomExp);
        const mode = resolveEffectiveMathMode(
          {
            exponent: preset.exponent,
            sliceAngle: preset.sliceAngle,
            hasDeepOrbit: true,
            zoom: floatExpToNumber(preset.zoomExp),
            zoomExp: preset.zoomExp,
            projectionMode: 'planar',
          },
          { renderMode: 'auto' },
          aspect,
        );

        let panOffsetX: FloatExp = FLOAT_EXP_ZERO;
        let panOffsetY: FloatExp = FLOAT_EXP_ZERO;
        if (isPerturbationMathMode(mode)) {
          const { orbits, refOffsetX, refOffsetY } = buildPerturbOrbits(preset, maxIter, aspect);
          pm.setDeepZoomOrbits(orbits);
          panOffsetX = floatExpNeg(refOffsetX);
          panOffsetY = floatExpNeg(refOffsetY);
        }

        await pm.ensurePipeline(computeExponentBranchMode(preset.exponent), mode, 0);

        const stepLimit = Math.min(maxIter, 4096);
        const maxSlices = Math.max(8, Math.ceil(maxIter / stepLimit) + 4);

        device.pushErrorScope('validation');
        let done = false;
        for (let slice = 0; slice < maxSlices && !done; slice++) {
          const isFirst = slice === 0;
          pm.render(targetView, width, height, {
            context: {
              zr: parseFloat(preset.anchorZr),
              zi: parseFloat(preset.anchorZi),
              cr: parseFloat(preset.anchorCr),
              ci: parseFloat(preset.anchorCi),
              zoom: floatExpToNumber(preset.zoomExp),
              zoomExp: preset.zoomExp,
              panOffsetX,
              panOffsetY,
              computeMaxIter: maxIter,
              paletteMaxIter: maxIter,
              sliceAngle: preset.sliceAngle,
              exponent: preset.exponent,
              roll: 0,
              projectionMode: 'planar',
              effectiveMathMode: mode,
              skipIter: 0,
              debugViewMode: 0,
            },
            command: {
              renderScale,
              stepLimit,
              loadCheckpoint: !isFirst,
              clearCheckpoint: isFirst,
              jitterX: 0,
              jitterY: 0,
              sampleIndex: 0,
              targetSamples: 1,
              resolveOnly: false,
            },
            theme: makeBaseTheme(),
          });
          done = await pm.waitForCompletion();
        }
        const err = await device.popErrorScope();
        if (err) {
          throw new Error(`[ADRS ${preset.id}] WebGPU validation error: ${err.message}`);
        }
        if (!done) {
          throw new Error(`[ADRS ${preset.id}] Did not converge within ${maxSlices} slices`);
        }

        // 1) Verify the active DRS G-Buffer sub-region [drsW x drsH] has zero NaNs/sentinels & escaped variance
        const gBuffer = await readGBufferRGBA32F(device, pm.getActiveGBuffer()!, width, height);
        assertValidGBuffer(`ADRS ${preset.id}`, gBuffer, maxIter, drsW, drsH, width);

        // 2) Verify the resolved 73x59 RGBA output is clean, opaque, and non-blackout
        const rgba = await readRGBA8(device, targetTex, width, height);
        let nonBlack = 0;
        const uniqueRgb = new Set<number>();
        for (let i = 0; i < rgba.length; i += 4) {
          const r = rgba[i];
          const g = rgba[i + 1];
          const b = rgba[i + 2];
          const a = rgba[i + 3];
          if (a !== 255) {
            throw new Error(`[ADRS ${preset.id}] Expected opaque alpha=255 at byte ${i}, got ${a}`);
          }
          if (r > 0 || g > 0 || b > 0) {
            nonBlack++;
          }
          uniqueRgb.add((r << 16) | (g << 8) | b);
        }
        if (nonBlack === 0 || uniqueRgb.size < 4) {
          throw new Error(
            `[ADRS ${preset.id}] Resolved RGBA looks blank/flat (nonBlack=${nonBlack}, uniqueRgb=${uniqueRgb.size})`,
          );
        }
      }
    } finally {
      targetTex.destroy();
      pm.destroy();
    }
  },
});

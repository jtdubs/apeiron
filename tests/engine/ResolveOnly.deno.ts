/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck
/// <reference types="@webgpu/types" />
import { initEngine } from '../../src/engine/initEngine.ts';
import { PassManager } from '../../src/engine/PassManager.ts';
import {
  HistogramHeader_SIZE,
  unpackHistogramHeader,
  type HistogramHeader,
} from '../../src/engine/generated/MemoryLayout.ts';
import {
  getCompiledMathShader,
  getHistogramShader,
  getResolveShader,
} from './compileShaderHelper.ts';

async function readTextureRgba8(
  device: GPUDevice,
  texture: GPUTexture,
  width: number,
  height: number,
): Promise<Uint8Array> {
  const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
  const staging = device.createBuffer({
    size: bytesPerRow * height,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });

  const enc = device.createCommandEncoder();
  enc.copyTextureToBuffer({ texture }, { buffer: staging, bytesPerRow }, [width, height, 1]);
  device.queue.submit([enc.finish()]);

  await staging.mapAsync(GPUMapMode.READ);
  const mapped = new Uint8Array(staging.getMappedRange());
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    out.set(mapped.subarray(y * bytesPerRow, y * bytesPerRow + width * 4), y * width * 4);
  }
  staging.unmap();
  staging.destroy();
  return out;
}

async function readGBufferF32(
  device: GPUDevice,
  texture: GPUTexture,
  width: number,
  height: number,
): Promise<Float32Array> {
  const bytesPerRow = Math.ceil((width * 16) / 256) * 256;
  const staging = device.createBuffer({
    size: bytesPerRow * height,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });

  const enc = device.createCommandEncoder();
  enc.copyTextureToBuffer({ texture }, { buffer: staging, bytesPerRow }, [width, height, 1]);
  device.queue.submit([enc.finish()]);

  await staging.mapAsync(GPUMapMode.READ);
  const mapped = new Uint8Array(staging.getMappedRange());
  const out = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const rowSlice = mapped.slice(y * bytesPerRow, y * bytesPerRow + width * 16);
    out.set(new Float32Array(rowSlice.buffer), y * width * 4);
  }
  staging.unmap();
  staging.destroy();
  return out;
}

async function readHistogramHeader(
  device: GPUDevice,
  cdfBuffer: GPUBuffer,
): Promise<HistogramHeader> {
  const headerBytes = HistogramHeader_SIZE * 4;
  const staging = device.createBuffer({
    size: headerBytes,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const enc = device.createCommandEncoder();
  enc.copyBufferToBuffer(cdfBuffer, 0, staging, 0, headerBytes);
  device.queue.submit([enc.finish()]);

  await staging.mapAsync(GPUMapMode.READ);
  const raw = new Float32Array(staging.getMappedRange().slice(0));
  staging.unmap();
  staging.destroy();

  const header: HistogramHeader = {};
  unpackHistogramHeader(raw, 0, header);
  return header;
}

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
      const mathShader = getCompiledMathShader();
      const resolveShader = getResolveShader();
      const histogramShader = getHistogramShader();
      const engine = await initEngine(undefined, mathShader, resolveShader, histogramShader);
      return {
        device: engine.device,
        mathShader,
        resolveShader,
        histogramShader,
      };
    })();
  }
  return sharedPromise;
}

Deno.test({
  name: 'PassManager resolveOnly re-shades existing G-Buffer without re-running compute and refreshes histogram on demand',
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const shared = await getShared();
    if (!shared) return;
    const { device, mathShader, resolveShader, histogramShader } = shared;

    const width = 64;
    const height = 64;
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
    await pm.ensurePipeline(1.0, 0.0, 0.0);

    const target = device.createTexture({
      size: [width, height, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });

    const baseDesc = {
      context: {
        zr: 0,
        zi: 0,
        cr: -0.75,
        ci: 0.1,
        zoom: 0.5,
        computeMaxIter: 200,
        paletteMaxIter: 200,
        sliceAngle: 0,
        exponent: 2,
        effectiveMathMode: 0,
        computeColoringMode: 0,
        skipIter: 0,
        debugViewMode: 0,
      },
      command: {
        renderScale: 1.0,
        stepLimit: 200,
        loadCheckpoint: false,
        advancePingPong: true,
        clearCheckpoint: true,
        blendWeight: 0.0,
        jitterX: 0.0,
        jitterY: 0.0,
      },
      theme: {
        themeVersion: 1,
        paletteA: [0.5, 0.5, 0.5],
        paletteB: [0.5, 0.5, 0.5],
        paletteC: [1.0, 1.0, 1.0],
        paletteD: [0.0, 0.33, 0.67],
        renderMode: 'f32',
        coloringMode: 'iteration',
        surfaceMode: '3d-topography',
        glowFalloff: 20,
        glowScatter: 1,
        contourFrequency: 20,
        contourThickness: 0.8,
        colorDensity: 3.0,
        colorPhase: 0.0,
        lightAzimuth: 45,
        lightElevation: 35,
        diffuse: 1.0,
        shininess: 32.0,
        heightScale: 0.1,
        ambient: 0.2,
      },
    };

    try {
      // 1) Initial full compute + resolve pass with lightAzimuth = 45
      device.pushErrorScope('validation');
      pm.render(target.createView(), width, height, baseDesc);
      await pm.waitForCompletion();
      const err1 = await device.popErrorScope();
      if (err1) throw new Error(`Validation error on initial render: ${err1.message}`);

      const gBufBeforePtr = pm.getActiveGBuffer();
      const gBufBefore = await readGBufferF32(device, gBufBeforePtr!, width, height);
      const rgbaAz45 = await readTextureRgba8(device, target, width, height);

      // 2) Resolve-only pass with lightAzimuth = 225 and a deliberately altered context
      //    (if compute ran, it would overwrite the G-Buffer with a completely different view).
      device.pushErrorScope('validation');
      pm.render(target.createView(), width, height, {
        context: { ...baseDesc.context, cr: 10.0, ci: 10.0 },
        command: {
          renderScale: 1.0,
          stepLimit: 0,
          loadCheckpoint: true,
          advancePingPong: false,
          clearCheckpoint: false,
          blendWeight: 0.0,
          jitterX: 0.0,
          jitterY: 0.0,
          resolveOnly: true,
        },
        theme: { ...baseDesc.theme, themeVersion: 2, lightAzimuth: 225 },
      });
      await device.queue.onSubmittedWorkDone();
      const err2 = await device.popErrorScope();
      if (err2) throw new Error(`Validation error on resolveOnly render: ${err2.message}`);

      // Active G-Buffer pointer and contents must be untouched
      if (pm.getActiveGBuffer() !== gBufBeforePtr) {
        throw new Error('resolveOnly flipped ping-pong G-Buffer unexpectedly');
      }
      const gBufAfter = await readGBufferF32(device, pm.getActiveGBuffer()!, width, height);
      for (let i = 0; i < gBufBefore.length; i++) {
        if (gBufBefore[i] !== gBufAfter[i]) {
          throw new Error(`G-Buffer mutated during resolveOnly at index ${i}`);
        }
      }

      const rgbaResolveOnlyAz225 = await readTextureRgba8(device, target, width, height);

      // Output must differ meaningfully from azimuth=45
      let diffPixels = 0;
      for (let i = 0; i < rgbaAz45.length; i += 4) {
        if (
          Math.abs(rgbaAz45[i] - rgbaResolveOnlyAz225[i]) > 2 ||
          Math.abs(rgbaAz45[i + 1] - rgbaResolveOnlyAz225[i + 1]) > 2 ||
          Math.abs(rgbaAz45[i + 2] - rgbaResolveOnlyAz225[i + 2]) > 2
        ) {
          diffPixels++;
        }
      }
      if (diffPixels < 100) {
        throw new Error(
          `Expected resolveOnly azimuth change to alter shading across the image, only ${diffPixels} pixels differed`,
        );
      }

      // 3) Resolve-only switch from 'iteration' -> 'histogram' must populate CDF from existing G-Buffer
      device.pushErrorScope('validation');
      pm.render(target.createView(), width, height, {
        ...baseDesc,
        command: {
          renderScale: 1.0,
          stepLimit: 0,
          loadCheckpoint: true,
          advancePingPong: false,
          clearCheckpoint: false,
          blendWeight: 0.0,
          jitterX: 0.0,
          jitterY: 0.0,
          resolveOnly: true,
        },
        theme: { ...baseDesc.theme, themeVersion: 3, coloringMode: 'histogram' },
      });
      await device.queue.onSubmittedWorkDone();
      const err3 = await device.popErrorScope();
      if (err3) throw new Error(`Validation error on resolveOnly histogram: ${err3.message}`);

      const header = await readHistogramHeader(device, pm.getHistogramCdfBuffer());
      if (!header.total_escaped || header.total_escaped === 0 || !header.inv_span) {
        throw new Error(
          `Expected resolveOnly switch to histogram to compute CDF, got ${JSON.stringify(header)}`,
        );
      }

      // 4) Compare resolveOnly azimuth=225 output against a full fresh compute+resolve render at azimuth=225
      pm.render(target.createView(), width, height, {
        ...baseDesc,
        theme: { ...baseDesc.theme, themeVersion: 4, lightAzimuth: 225, coloringMode: 'iteration' },
      });
      await pm.waitForCompletion();
      const rgbaFullAz225 = await readTextureRgba8(device, target, width, height);

      for (let i = 0; i < rgbaFullAz225.length; i++) {
        if (rgbaFullAz225[i] !== rgbaResolveOnlyAz225[i]) {
          throw new Error(
            `resolveOnly output diverged from full compute+resolve at byte ${i}: ${rgbaResolveOnlyAz225[i]} vs ${rgbaFullAz225[i]}`,
          );
        }
      }
    } finally {
      target.destroy();
      pm.destroy();
    }
  },
});

Deno.test({
  name: 'PassManager resolveOnly colorPhaseOverride shifts resolved colors with zero G-Buffer mutation and restores base phase',
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const shared = await getShared();
    if (!shared) return;
    const { device, mathShader, resolveShader, histogramShader } = shared;

    const width = 64;
    const height = 64;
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
    await pm.ensurePipeline(1.0, 0.0, 0.0);

    const target = device.createTexture({
      size: [width, height, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });

    const baseDesc = {
      context: {
        zr: 0,
        zi: 0,
        cr: -0.75,
        ci: 0.1,
        zoom: 0.5,
        computeMaxIter: 200,
        paletteMaxIter: 200,
        sliceAngle: 0,
        exponent: 2,
        effectiveMathMode: 0,
        computeColoringMode: 0,
        skipIter: 0,
        debugViewMode: 0,
      },
      command: {
        renderScale: 1.0,
        stepLimit: 200,
        loadCheckpoint: false,
        advancePingPong: true,
        clearCheckpoint: true,
        blendWeight: 0.0,
        jitterX: 0.0,
        jitterY: 0.0,
      },
      theme: {
        themeVersion: 1,
        paletteA: [0.5, 0.5, 0.5],
        paletteB: [0.5, 0.5, 0.5],
        paletteC: [1.0, 1.0, 1.0],
        paletteD: [0.0, 0.33, 0.67],
        renderMode: 'f32',
        coloringMode: 'iteration',
        colorSpace: 'srgb',
        surfaceMode: '3d-topography',
        aoStrength: 0.35,
        rimIntensity: 0.25,
        glowFalloff: 20,
        glowScatter: 1,
        contourFrequency: 20,
        contourThickness: 0.8,
        colorDensity: 3.0,
        colorPhase: 0.0,
        lightAzimuth: 45,
        lightElevation: 35,
        diffuse: 1.0,
        shininess: 32.0,
        heightScale: 0.1,
        ambient: 0.2,
      },
    };

    const countDiffPixels = (a: Uint8Array, b: Uint8Array): number => {
      let diff = 0;
      for (let i = 0; i < a.length; i += 4) {
        if (
          Math.abs(a[i] - b[i]) > 2 ||
          Math.abs(a[i + 1] - b[i + 1]) > 2 ||
          Math.abs(a[i + 2] - b[i + 2]) > 2
        ) {
          diff++;
        }
      }
      return diff;
    };

    try {
      // 1) Initial full compute + resolve pass at base colorPhase = 0.0
      device.pushErrorScope('validation');
      pm.render(target.createView(), width, height, baseDesc);
      await pm.waitForCompletion();
      const err1 = await device.popErrorScope();
      if (err1) throw new Error(`Validation error on initial render: ${err1.message}`);

      const gBufBeforePtr = pm.getActiveGBuffer();
      const gBufBefore = await readGBufferF32(device, gBufBeforePtr!, width, height);
      const rgbaBase = await readTextureRgba8(device, target, width, height);

      // 2) First resolveOnly frame with colorPhaseOverride = 0.25 (same themeVersion = 1)
      device.pushErrorScope('validation');
      pm.render(target.createView(), width, height, {
        ...baseDesc,
        command: {
          renderScale: 1.0,
          stepLimit: 0,
          loadCheckpoint: true,
          advancePingPong: false,
          clearCheckpoint: false,
          blendWeight: 0.0,
          jitterX: 0.0,
          jitterY: 0.0,
          resolveOnly: true,
          colorPhaseOverride: 0.25,
        },
      });
      await device.queue.onSubmittedWorkDone();
      const err2 = await device.popErrorScope();
      if (err2) throw new Error(`Validation error on phase 0.25 resolveOnly: ${err2.message}`);
      const rgbaPhase025 = await readTextureRgba8(device, target, width, height);

      // 3) Second consecutive resolveOnly frame with colorPhaseOverride = 0.65 (same themeVersion = 1)
      device.pushErrorScope('validation');
      pm.render(target.createView(), width, height, {
        ...baseDesc,
        command: {
          renderScale: 1.0,
          stepLimit: 0,
          loadCheckpoint: true,
          advancePingPong: false,
          clearCheckpoint: false,
          blendWeight: 0.0,
          jitterX: 0.0,
          jitterY: 0.0,
          resolveOnly: true,
          colorPhaseOverride: 0.65,
        },
      });
      await device.queue.onSubmittedWorkDone();
      const err3 = await device.popErrorScope();
      if (err3) throw new Error(`Validation error on phase 0.65 resolveOnly: ${err3.message}`);
      const rgbaPhase065 = await readTextureRgba8(device, target, width, height);

      // Verify G-Buffer is completely untouched
      if (pm.getActiveGBuffer() !== gBufBeforePtr) {
        throw new Error('colorPhaseOverride resolveOnly flipped ping-pong G-Buffer');
      }
      const gBufAfter = await readGBufferF32(device, pm.getActiveGBuffer()!, width, height);
      for (let i = 0; i < gBufBefore.length; i++) {
        if (gBufBefore[i] !== gBufAfter[i]) {
          throw new Error(`G-Buffer mutated during colorPhaseOverride resolveOnly at index ${i}`);
        }
      }

      // Verify resolved colors shifted meaningfully across phases
      const diffBaseTo025 = countDiffPixels(rgbaBase, rgbaPhase025);
      const diff025To065 = countDiffPixels(rgbaPhase025, rgbaPhase065);
      if (diffBaseTo025 < 100 || diff025To065 < 100) {
        throw new Error(
          `Expected colorPhaseOverride to shift resolved colors (diffBaseTo025=${diffBaseTo025}, diff025To065=${diff025To065})`,
        );
      }

      // 4) Resolve-only frame with colorPhaseOverride omitted (same themeVersion = 1)
      //    MUST restore base theme.colorPhase = 0.0 and match rgbaBase byte-for-byte
      device.pushErrorScope('validation');
      pm.render(target.createView(), width, height, {
        ...baseDesc,
        command: {
          renderScale: 1.0,
          stepLimit: 0,
          loadCheckpoint: true,
          advancePingPong: false,
          clearCheckpoint: false,
          blendWeight: 0.0,
          jitterX: 0.0,
          jitterY: 0.0,
          resolveOnly: true,
        },
      });
      await device.queue.onSubmittedWorkDone();
      const err4 = await device.popErrorScope();
      if (err4) throw new Error(`Validation error on restored resolveOnly: ${err4.message}`);
      const rgbaRestored = await readTextureRgba8(device, target, width, height);

      for (let i = 0; i < rgbaBase.length; i++) {
        if (rgbaBase[i] !== rgbaRestored[i]) {
          throw new Error(
            `Omitting colorPhaseOverride failed to restore base colorPhase at byte ${i}: expected ${rgbaBase[i]}, got ${rgbaRestored[i]}`,
          );
        }
      }
    } finally {
      target.destroy();
      pm.destroy();
    }
  },
});

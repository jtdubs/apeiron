/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck
/// <reference types="@webgpu/types" />
import { initEngine } from '../../src/engine/initEngine.ts';
import { HistogramPass, PassManager } from '../../src/engine/PassManager.ts';
import {
  HISTOGRAM_BINS,
  HistogramHeader_SIZE,
  unpackHistogramHeader,
  type HistogramHeader,
} from '../../src/engine/generated/MemoryLayout.ts';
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
  histogramPass: HistogramPass;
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
      const histogramPass = new HistogramPass(engine.device, histogramShader);
      return {
        device: engine.device,
        mathShader,
        resolveShader,
        histogramShader,
        histogramPass,
      };
    })();
  }
  return sharedPromise;
}

async function readHistogramCdf(
  device: GPUDevice,
  cdfBuffer: GPUBuffer,
): Promise<{ header: HistogramHeader; cdf: Float32Array }> {
  const totalWords = HistogramHeader_SIZE + HISTOGRAM_BINS;
  const totalBytes = totalWords * 4;
  const staging = device.createBuffer({
    size: totalBytes,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });

  const enc = device.createCommandEncoder();
  enc.copyBufferToBuffer(cdfBuffer, 0, staging, 0, totalBytes);
  device.queue.submit([enc.finish()]);

  await staging.mapAsync(GPUMapMode.READ);
  const raw = new Float32Array(staging.getMappedRange().slice(0));
  staging.unmap();
  staging.destroy();

  const header: HistogramHeader = {};
  unpackHistogramHeader(raw, 0, header);
  const cdf = raw.slice(HistogramHeader_SIZE, HistogramHeader_SIZE + HISTOGRAM_BINS);
  return { header, cdf };
}

function assertCdfInvariants(label: string, header: HistogramHeader, cdf: Float32Array) {
  if (
    !Number.isFinite(header.min_iter!) ||
    !Number.isFinite(header.inv_span!) ||
    !Number.isFinite(header.max_iter_seen!)
  ) {
    throw new Error(`[${label}] Non-finite histogram header: ${JSON.stringify(header)}`);
  }
  if (cdf.length !== HISTOGRAM_BINS) {
    throw new Error(`[${label}] Expected ${HISTOGRAM_BINS} CDF bins, got ${cdf.length}`);
  }
  for (let i = 0; i < cdf.length; i++) {
    const v = cdf[i];
    if (!Number.isFinite(v) || v < 0.0 || v > 1.0) {
      throw new Error(`[${label}] CDF[${i}] out of [0, 1] or non-finite: ${v}`);
    }
    if (i > 0 && v + 1e-6 < cdf[i - 1]) {
      throw new Error(
        `[${label}] CDF not monotonically non-decreasing at ${i}: ${cdf[i - 1]} -> ${v}`,
      );
    }
  }
}

async function runSyntheticHistogram(
  device: GPUDevice,
  histogramPass: HistogramPass,
  texWidth: number,
  texHeight: number,
  drsWidth: number,
  drsHeight: number,
  computeMaxIter: number,
  gBufferData: Float32Array,
): Promise<{ header: HistogramHeader; cdf: Float32Array }> {
  const tex = device.createTexture({
    size: [texWidth, texHeight, 1],
    format: 'rgba32float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });

  device.queue.writeTexture(
    { texture: tex },
    gBufferData,
    { bytesPerRow: texWidth * 16, rowsPerImage: texHeight },
    { width: texWidth, height: texHeight, depthOrArrayLayers: 1 },
  );

  device.pushErrorScope('validation');
  const enc = device.createCommandEncoder();
  histogramPass.execute(enc, tex.createView(), drsWidth, drsHeight, computeMaxIter);
  device.queue.submit([enc.finish()]);
  await device.queue.onSubmittedWorkDone();
  const validationErr = await device.popErrorScope();
  if (validationErr) {
    tex.destroy();
    throw new Error(`WebGPU validation error in HistogramPass: ${validationErr.message}`);
  }

  const result = await readHistogramCdf(device, histogramPass.cdfBuffer);
  tex.destroy();
  return result;
}

Deno.test({
  name: 'Histogram CDF: narrow deep-zoom band (20,000..20,500) spans full [0, 1] range',
  sanitizeOps: false,
  async fn() {
    const shared = await getShared();
    if (!shared) return;

    const w = 64;
    const h = 64;
    const totalPixels = w * h;
    const data = new Float32Array(totalPixels * 4);
    for (let i = 0; i < totalPixels; i++) {
      data[i * 4] = 20000.0 + (500.0 * i) / (totalPixels - 1);
    }

    const { header, cdf } = await runSyntheticHistogram(
      shared.device,
      shared.histogramPass,
      w,
      h,
      w,
      h,
      25000.0,
      data,
    );
    assertCdfInvariants('narrow-band', header, cdf);

    if (header.total_escaped !== totalPixels) {
      throw new Error(`Expected total_escaped=${totalPixels}, got ${header.total_escaped}`);
    }
    if (Math.abs(header.min_iter! - 20000.0) > 1e-2) {
      throw new Error(`Expected min_iter≈20000, got ${header.min_iter}`);
    }
    if (Math.abs(header.max_iter_seen! - 20500.0) > 1e-2) {
      throw new Error(`Expected max_iter_seen≈20500, got ${header.max_iter_seen}`);
    }
    if (Math.abs(header.inv_span! - 1.0 / 500.0) > 1e-6) {
      throw new Error(`Expected inv_span≈0.002, got ${header.inv_span}`);
    }
    if (Math.abs(cdf[HISTOGRAM_BINS - 1] - 1.0) > 1e-6) {
      throw new Error(`Expected CDF tail == 1.0, got ${cdf[HISTOGRAM_BINS - 1]}`);
    }
    const midCdf = cdf[Math.floor(HISTOGRAM_BINS / 2) - 1];
    if (Math.abs(midCdf - 0.5) > 0.02) {
      throw new Error(`Expected midpoint CDF≈0.5 for uniform band, got ${midCdf}`);
    }
  },
});

Deno.test({
  name: 'Histogram CDF: skewed bimodal distribution allocates CDF mass proportionally',
  sanitizeOps: false,
  async fn() {
    const shared = await getShared();
    if (!shared) return;

    const w = 64;
    const h = 64;
    const totalPixels = w * h;
    const lowCount = Math.floor(totalPixels * 0.75);
    const data = new Float32Array(totalPixels * 4);

    for (let i = 0; i < totalPixels; i++) {
      if (i < lowCount) {
        data[i * 4] = 100.0 + (20.0 * i) / Math.max(1, lowCount - 1);
      } else {
        const j = i - lowCount;
        const hiCount = totalPixels - lowCount;
        data[i * 4] = 980.0 + (20.0 * j) / Math.max(1, hiCount - 1);
      }
    }

    const { header, cdf } = await runSyntheticHistogram(
      shared.device,
      shared.histogramPass,
      w,
      h,
      w,
      h,
      2000.0,
      data,
    );
    assertCdfInvariants('bimodal', header, cdf);

    if (header.total_escaped !== totalPixels) {
      throw new Error(`Expected total_escaped=${totalPixels}, got ${header.total_escaped}`);
    }
    const midCdf = cdf[Math.floor(HISTOGRAM_BINS / 2)];
    if (Math.abs(midCdf - 0.75) > 0.01) {
      throw new Error(`Expected midpoint CDF≈0.75 for 75/25 bimodal split, got ${midCdf}`);
    }
    if (Math.abs(cdf[HISTOGRAM_BINS - 1] - 1.0) > 1e-6) {
      throw new Error(`Expected CDF tail == 1.0, got ${cdf[HISTOGRAM_BINS - 1]}`);
    }
  },
});

Deno.test({
  name: 'Histogram CDF: all-interior frame produces total_escaped=0 without NaN/Inf',
  sanitizeOps: false,
  async fn() {
    const shared = await getShared();
    if (!shared) return;

    const w = 32;
    const h = 32;
    const computeMaxIter = 500.0;
    const data = new Float32Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      data[i * 4] = computeMaxIter;
    }

    const { header, cdf } = await runSyntheticHistogram(
      shared.device,
      shared.histogramPass,
      w,
      h,
      w,
      h,
      computeMaxIter,
      data,
    );
    assertCdfInvariants('all-interior', header, cdf);

    if (header.total_escaped !== 0) {
      throw new Error(`Expected total_escaped=0, got ${header.total_escaped}`);
    }
    if (header.inv_span !== 0 || header.min_iter !== 0 || header.max_iter_seen !== 0) {
      throw new Error(
        `Expected zeroed header on all-interior frame, got ${JSON.stringify(header)}`,
      );
    }
    if (cdf[HISTOGRAM_BINS - 1] !== 0) {
      throw new Error(`Expected zeroed CDF on all-interior frame, got ${cdf[HISTOGRAM_BINS - 1]}`);
    }
  },
});

Deno.test({
  name: 'Histogram CDF: single-iteration frame (min == max) guards inv_span against Inf/NaN',
  sanitizeOps: false,
  async fn() {
    const shared = await getShared();
    if (!shared) return;

    const w = 32;
    const h = 32;
    const computeMaxIter = 500.0;
    const data = new Float32Array(w * h * 4);
    let expectedEscaped = 0;
    for (let i = 0; i < w * h; i++) {
      if (i % 2 === 0) {
        data[i * 4] = 42.5;
        expectedEscaped++;
      } else {
        data[i * 4] = computeMaxIter;
      }
    }

    const { header, cdf } = await runSyntheticHistogram(
      shared.device,
      shared.histogramPass,
      w,
      h,
      w,
      h,
      computeMaxIter,
      data,
    );
    assertCdfInvariants('single-iter', header, cdf);

    if (header.total_escaped !== expectedEscaped) {
      throw new Error(`Expected total_escaped=${expectedEscaped}, got ${header.total_escaped}`);
    }
    if (header.min_iter !== 42.5 || header.max_iter_seen !== 42.5) {
      throw new Error(`Expected min==max==42.5, got ${JSON.stringify(header)}`);
    }
    if (header.inv_span !== 0) {
      throw new Error(`Expected inv_span=0 when min==max, got ${header.inv_span}`);
    }
    if (cdf[0] !== 1.0 || cdf[HISTOGRAM_BINS - 1] !== 1.0) {
      throw new Error(
        `Expected CDF=1.0 for single-iteration frame, got [${cdf[0]}, ${cdf[HISTOGRAM_BINS - 1]}]`,
      );
    }
  },
});

Deno.test({
  name: 'Histogram CDF: excludes diagnostic sentinels, NaN/Inf, and out-of-DRS-rect pixels',
  sanitizeOps: false,
  async fn() {
    const shared = await getShared();
    if (!shared) return;

    const texW = 64;
    const texH = 64;
    const drsW = 32;
    const drsH = 32;
    const computeMaxIter = 1000.0;
    const data = new Float32Array(texW * texH * 4);

    // Fill entire texture outside DRS rect with extreme valid values that must be ignored
    for (let y = 0; y < texH; y++) {
      for (let x = 0; x < texW; x++) {
        const idx = (y * texW + x) * 4;
        data[idx] = (x + y) % 2 === 0 ? 1.0 : 999.0;
      }
    }

    // Populate active DRS rect (32x32) with valid [50, 150] plus sentinels, NaN, Inf, interior
    let expectedValid = 0;
    const sentinels = [
      -5.0,
      -2.0,
      -6.0,
      -7.0,
      -1.0,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      computeMaxIter,
    ];
    for (let y = 0; y < drsH; y++) {
      for (let x = 0; x < drsW; x++) {
        const idx = (y * texW + x) * 4;
        const linear = y * drsW + x;
        if (linear < sentinels.length) {
          data[idx] = sentinels[linear];
        } else {
          const t = (linear - sentinels.length) / (drsW * drsH - sentinels.length - 1);
          data[idx] = 50.0 + 100.0 * t;
          expectedValid++;
        }
      }
    }

    const { header, cdf } = await runSyntheticHistogram(
      shared.device,
      shared.histogramPass,
      texW,
      texH,
      drsW,
      drsH,
      computeMaxIter,
      data,
    );
    assertCdfInvariants('sentinels-and-drs', header, cdf);

    if (header.total_escaped !== expectedValid) {
      throw new Error(`Expected total_escaped=${expectedValid}, got ${header.total_escaped}`);
    }
    if (
      Math.abs(header.min_iter! - 50.0) > 1e-3 ||
      Math.abs(header.max_iter_seen! - 150.0) > 1e-3
    ) {
      throw new Error(
        `Out-of-DRS or sentinel pixels leaked into bounds: min=${header.min_iter}, max=${header.max_iter_seen}`,
      );
    }
  },
});

Deno.test({
  name: 'PassManager histogram mode runs end-to-end and skips histogram dispatch in other modes',
  sanitizeOps: false,
  async fn() {
    const shared = await getShared();
    if (!shared) return;

    const width = 32;
    const height = 32;
    const pm = new PassManager(
      shared.device,
      width,
      height,
      'rgba8unorm',
      shared.mathShader,
      shared.resolveShader,
      shared.histogramShader,
    );
    await pm.ensurePipeline(1.0, 0.0, 0.0);

    const target = shared.device.createTexture({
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
        lightElevation: 45,
        diffuse: 1.0,
        shininess: 32.0,
        heightScale: 0.1,
        ambient: 0.2,
      },
    };

    // 1) In 'iteration' mode, histogram pass must NOT run (CDF buffer stays zero-initialized)
    shared.device.pushErrorScope('validation');
    pm.render(target.createView(), width, height, baseDesc);
    await shared.device.queue.onSubmittedWorkDone();
    const iterErr = await shared.device.popErrorScope();
    if (iterErr) {
      target.destroy();
      throw new Error(`Validation error in iteration mode: ${iterErr.message}`);
    }

    const before = await readHistogramCdf(shared.device, pm.getHistogramCdfBuffer());
    if (before.header.total_escaped !== 0) {
      target.destroy();
      throw new Error(
        `Expected histogram pass to be skipped in iteration mode, but total_escaped=${before.header.total_escaped}`,
      );
    }

    // 2) Switch to 'histogram' mode — must reuse the 0.0 compute pipeline and populate CDF
    shared.device.pushErrorScope('validation');
    pm.render(target.createView(), width, height, {
      ...baseDesc,
      theme: { ...baseDesc.theme, themeVersion: 2, coloringMode: 'histogram' },
    });
    await shared.device.queue.onSubmittedWorkDone();
    const histErr = await shared.device.popErrorScope();
    if (histErr) {
      target.destroy();
      throw new Error(`Validation error in histogram mode: ${histErr.message}`);
    }

    const after = await readHistogramCdf(shared.device, pm.getHistogramCdfBuffer());
    assertCdfInvariants('pass-manager-e2e', after.header, after.cdf);
    if (after.header.total_escaped === 0 || after.header.inv_span! <= 0) {
      target.destroy();
      throw new Error(
        `Expected populated histogram CDF in PassManager histogram mode, got ${JSON.stringify(after.header)}`,
      );
    }

    target.destroy();
  },
});

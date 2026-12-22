/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck
/// <reference types="@webgpu/types" />
import path from 'node:path';
import initWasm, {
  compute_deep_zoom_payload,
} from '../../src/engine/math-workers/wasm/rust_math.js';
import { initEngine } from '../../src/engine/initEngine.ts';
import { PassManager, type DeepZoomOrbitPayload } from '../../src/engine/PassManager.ts';
import { resolveEffectiveMathMode } from '../../src/engine/mathTier.ts';
import {
  DEEP_ZOOM_PERTURB_THRESHOLD,
  PLANAR_DS_THRESHOLD,
} from '../../src/ui/stores/viewportStore.ts';
import {
  FLOAT_EXP_ZERO,
  type FloatExp,
  floatExpFromNumber,
  floatExpNeg,
  floatExpToNumber,
} from '../../src/util/floatExp.ts';
import {
  getCompiledMathShader,
  getHistogramShader,
  getResolveShader,
} from './compileShaderHelper.ts';

let sharedPromise: Promise<{
  device: GPUDevice;
  mathShader: string;
  resolveShader: string;
  histogramShader: string;
} | null> | null = null;

function getShared() {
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

function buildPerturbOrbits(opts: {
  cr: string;
  ci: string;
  zr: string;
  zi: string;
  zoomExp: FloatExp;
  maxIter: number;
  isJulia: boolean;
  aspect: number;
  isExpmap?: boolean;
}): {
  orbits: DeepZoomOrbitPayload;
  refOffsetX: FloatExp;
  refOffsetY: FloatExp;
} {
  const payload = compute_deep_zoom_payload(
    opts.cr,
    opts.ci,
    opts.zr,
    opts.zi,
    opts.zoomExp.mantissa,
    opts.zoomExp.exp,
    opts.maxIter,
    opts.isJulia,
    opts.aspect,
    Boolean(opts.isExpmap),
  );
  const orbits: DeepZoomOrbitPayload = {
    primaryOrbit: payload.primary_orbit,
    primaryLen: payload.primary_len,
    criticalOrbit: payload.critical_orbit,
    criticalLen: payload.critical_len,
    primaryBla: payload.primary_bla,
    primaryBlaOffsets: payload.primary_bla_offsets,
    criticalBla: payload.critical_bla,
    criticalBlaOffsets: payload.critical_bla_offsets,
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

async function renderGBufferTile(opts: {
  width: number;
  height: number;
  tileOffsetX?: number;
  tileOffsetY?: number;
  fullWidth?: number;
  fullHeight?: number;
  cr: number;
  ci: number;
  zr: number;
  zi: number;
  zoomExp: FloatExp;
  panOffsetX?: FloatExp;
  panOffsetY?: FloatExp;
  maxIter: number;
  isJulia: boolean;
  projectionMode?: 'planar' | 'expmap';
  mathMode: 0 | 1 | 2 | 3;
  coloringMode?: 0 | 1;
  orbits?: DeepZoomOrbitPayload;
}): Promise<Float32Array> {
  const shared = await getShared();
  if (!shared) throw new Error('WebGPU unavailable');
  const { device, mathShader, resolveShader, histogramShader } = shared;

  const pm = new PassManager(
    device,
    opts.width,
    opts.height,
    'bgra8unorm',
    mathShader,
    resolveShader,
    histogramShader,
  );
  if (opts.orbits) {
    pm.setDeepZoomOrbits(opts.orbits);
  }

  const dummyTarget = device.createTexture({
    size: [opts.width, opts.height],
    format: 'bgra8unorm',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });

  const desc = {
    context: {
      zr: opts.zr,
      zi: opts.zi,
      cr: opts.cr,
      ci: opts.ci,
      zoom: floatExpToNumber(opts.zoomExp),
      zoomExp: opts.zoomExp,
      panOffsetX: opts.panOffsetX ?? FLOAT_EXP_ZERO,
      panOffsetY: opts.panOffsetY ?? FLOAT_EXP_ZERO,
      computeMaxIter: opts.maxIter,
      paletteMaxIter: opts.maxIter,
      sliceAngle: opts.isJulia ? Math.PI / 2 : 0,
      exponent: 2,
      roll: 0,
      projectionMode: opts.projectionMode ?? 'planar',
      effectiveMathMode: opts.mathMode,
      skipIter: 0,
      debugViewMode: 0,
    },
    command: {
      renderScale: 1.0,
      stepLimit: opts.maxIter,
      loadCheckpoint: false,
      clearCheckpoint: true,
      jitterX: 0,
      jitterY: 0,
      sampleIndex: 0,
      targetSamples: 1,
      resolveOnly: false,
      tileOffsetX: opts.tileOffsetX,
      tileOffsetY: opts.tileOffsetY,
      fullWidth: opts.fullWidth,
      fullHeight: opts.fullHeight,
    },
    theme: {
      ...makeBaseTheme(),
      coloringMode: opts.coloringMode === 1 ? 'stripe' : 'iteration',
    },
  };

  await pm.ensurePipeline(1, opts.mathMode, opts.coloringMode ?? 0);
  pm.render(dummyTarget.createView(), opts.width, opts.height, desc);
  await device.queue.onSubmittedWorkDone();

  const gBuffer = await readGBufferRGBA32F(device, pm.getActiveGBuffer()!, opts.width, opts.height);
  dummyTarget.destroy();
  pm.destroy();
  return gBuffer;
}

function assertGBufferParity(
  label: string,
  a: Float32Array,
  b: Float32Array,
  maxIter: number,
  tols: {
    smoothIterTol: number;
    deRelTol: number;
    normalDotMin: number;
    maxMismatchRate?: number;
  },
) {
  const numPixels = a.length / 4;
  let escapedCount = 0;
  let mismatches = 0;
  let maxSmoothDiff = 0;
  let maxDeRelDiff = 0;
  let minNormalDot = 1.0;

  for (let i = 0; i < numPixels; i++) {
    const ax = a[i * 4];
    const ay = a[i * 4 + 1];
    const az = a[i * 4 + 2];
    const aw = a[i * 4 + 3];

    const bx = b[i * 4];
    const by = b[i * 4 + 1];
    const bz = b[i * 4 + 2];
    const bw = b[i * 4 + 3];

    if (
      !Number.isFinite(ax) ||
      !Number.isFinite(ay) ||
      !Number.isFinite(az) ||
      !Number.isFinite(aw) ||
      !Number.isFinite(bx) ||
      !Number.isFinite(by) ||
      !Number.isFinite(bz) ||
      !Number.isFinite(bw)
    ) {
      throw new Error(
        `[${label}] Non-finite G-buffer pixel ${i}: A=(${ax},${ay},${az},${aw}) B=(${bx},${by},${bz},${bw})`,
      );
    }

    const aInterior = ax >= maxIter - 1;
    const bInterior = bx >= maxIter - 1;
    if (aInterior && bInterior) continue;
    if (aInterior !== bInterior) {
      mismatches++;
      continue;
    }

    escapedCount++;
    const smoothDiff = Math.abs(ax - bx);
    const deDenom = Math.max(Math.abs(ay), Math.abs(by), 1e-6);
    const deRelDiff = Math.abs(ay - by) / deDenom;
    const normalDot = az * bz + aw * bw;

    if (smoothDiff > maxSmoothDiff) maxSmoothDiff = smoothDiff;
    if (deRelDiff > maxDeRelDiff) maxDeRelDiff = deRelDiff;
    if (normalDot < minNormalDot) minNormalDot = normalDot;

    if (
      smoothDiff > tols.smoothIterTol ||
      deRelDiff > tols.deRelTol ||
      normalDot < tols.normalDotMin
    ) {
      mismatches++;
    }
  }

  if (escapedCount < 8) {
    throw new Error(
      `[${label}] Expected >= 8 escaped pixels for seam comparison, got ${escapedCount}`,
    );
  }
  const rate = mismatches / numPixels;
  const maxRate = tols.maxMismatchRate ?? 0.02;
  if (rate > maxRate) {
    throw new Error(
      `[${label}] Seam parity failed: ${mismatches}/${numPixels} (${(rate * 100).toFixed(2)}%) exceeded tolerance ` +
        `(maxSmoothDiff=${maxSmoothDiff.toFixed(4)}, maxDeRelDiff=${maxDeRelDiff.toFixed(4)}, minNormalDot=${minNormalDot.toFixed(4)})`,
    );
  }
}

Deno.test({
  name: 'Tier Seam 1: 4K-equivalent F32 <-> DS parity at PLANAR_DS_THRESHOLD (1e-3)',
  sanitizeOps: false,
  async fn() {
    const shared = await getShared();
    if (!shared) return;

    const zoomExp = floatExpFromNumber(PLANAR_DS_THRESHOLD);
    const baseOpts = {
      width: 16,
      height: 16,
      tileOffsetX: 1912,
      tileOffsetY: 1072,
      fullWidth: 3840,
      fullHeight: 2160,
      cr: -0.7453,
      ci: 0.1127,
      zr: 0,
      zi: 0,
      zoomExp,
      maxIter: 600,
      isJulia: false,
    };

    const gF32 = await renderGBufferTile({ ...baseOpts, mathMode: 0 });
    const gDS = await renderGBufferTile({ ...baseOpts, mathMode: 1 });

    assertGBufferParity('F32<->DS Mandelbrot @ 4K 1e-3', gF32, gDS, baseOpts.maxIter, {
      smoothIterTol: 0.15,
      deRelTol: 0.05,
      normalDotMin: 0.99,
      maxMismatchRate: 0.02,
    });
  },
});

Deno.test({
  name: 'Tier Seam 2: 4K-equivalent DS <-> Perturb F32 parity at DEEP_ZOOM_PERTURB_THRESHOLD (1e-10) for Mandelbrot & Julia',
  sanitizeOps: false,
  async fn() {
    const shared = await getShared();
    if (!shared) return;

    const zoomExp = DEEP_ZOOM_PERTURB_THRESHOLD;
    const fullWidth = 3840;
    const fullHeight = 2160;
    const aspect = fullWidth / fullHeight;

    // A) Mandelbrot seam at 1e-10 (Seahorse Valley escaping filament)
    {
      const cr = -0.7453;
      const ci = 0.1127;
      const maxIter = 2000;
      const { orbits, refOffsetX, refOffsetY } = buildPerturbOrbits({
        cr: cr.toString(),
        ci: ci.toString(),
        zr: '0',
        zi: '0',
        zoomExp,
        maxIter,
        isJulia: false,
        aspect,
      });

      const common = {
        width: 16,
        height: 16,
        tileOffsetX: 1912,
        tileOffsetY: 1072,
        fullWidth,
        fullHeight,
        cr,
        ci,
        zr: 0,
        zi: 0,
        zoomExp,
        maxIter,
        isJulia: false,
      };

      const gDS = await renderGBufferTile({ ...common, mathMode: 1 });
      const gPerturb = await renderGBufferTile({
        ...common,
        panOffsetX: floatExpNeg(refOffsetX),
        panOffsetY: floatExpNeg(refOffsetY),
        mathMode: 3,
        orbits,
      });

      assertGBufferParity('DS<->PerturbF32 Mandelbrot @ 4K 1e-10', gDS, gPerturb, maxIter, {
        smoothIterTol: 0.05,
        deRelTol: 0.05,
        normalDotMin: 0.995,
        maxMismatchRate: 0.02,
      });
    }

    // B) Julia seam at 1e-10 (proves zero +1 derivative normal/DE bias in DS vs Perturb F32)
    {
      const cr = -0.8;
      const ci = 0.156;
      const zr = 0.25123456;
      const zi = -0.11987654;
      const maxIter = 2000;
      const { orbits, refOffsetX, refOffsetY } = buildPerturbOrbits({
        cr: cr.toString(),
        ci: ci.toString(),
        zr: zr.toString(),
        zi: zi.toString(),
        zoomExp,
        maxIter,
        isJulia: true,
        aspect,
      });

      const common = {
        width: 16,
        height: 16,
        tileOffsetX: 1912,
        tileOffsetY: 1072,
        fullWidth,
        fullHeight,
        cr,
        ci,
        zr,
        zi,
        zoomExp,
        maxIter,
        isJulia: true,
      };

      const gDS = await renderGBufferTile({ ...common, mathMode: 1 });
      const gPerturb = await renderGBufferTile({
        ...common,
        panOffsetX: floatExpNeg(refOffsetX),
        panOffsetY: floatExpNeg(refOffsetY),
        mathMode: 3,
        orbits,
      });

      assertGBufferParity('DS<->PerturbF32 Julia @ 4K 1e-10', gDS, gPerturb, maxIter, {
        smoothIterTol: 0.05,
        deRelTol: 0.05,
        normalDotMin: 0.995,
        maxMismatchRate: 0.02,
      });
    }
  },
});

Deno.test({
  name: 'Tier Seam 3: Perturb F32 <-> Perturb Exp parity at exp=-93 (Mandelbrot) and exp=-55 (Julia)',
  sanitizeOps: false,
  async fn() {
    const shared = await getShared();
    if (!shared) return;

    // A) Mandelbrot at exp = -93 (~1e-28, Seahorse Valley escaping filament)
    {
      const zoomExp: FloatExp = { mantissa: 0.5, exp: -93 };
      const cr = '-0.745300000000000000000000000000000';
      const ci = '0.112700000000000000000000000000000';
      const maxIter = 2000;
      const { orbits, refOffsetX, refOffsetY } = buildPerturbOrbits({
        cr,
        ci,
        zr: '0',
        zi: '0',
        zoomExp,
        maxIter,
        isJulia: false,
        aspect: 1.0,
      });

      const common = {
        width: 16,
        height: 16,
        cr: 0,
        ci: 0,
        zr: 0,
        zi: 0,
        zoomExp,
        panOffsetX: floatExpNeg(refOffsetX),
        panOffsetY: floatExpNeg(refOffsetY),
        maxIter,
        isJulia: false,
        orbits,
      };

      const gP32 = await renderGBufferTile({ ...common, mathMode: 3 });
      const gPExp = await renderGBufferTile({ ...common, mathMode: 2 });

      assertGBufferParity('PerturbF32<->PerturbExp Mandelbrot @ exp=-93', gP32, gPExp, maxIter, {
        smoothIterTol: 0.05,
        deRelTol: 0.05,
        normalDotMin: 0.995,
        maxMismatchRate: 0.02,
      });
    }

    // B) Julia at exp = -55 (~1.4e-17)
    {
      const zoomExp: FloatExp = { mantissa: 0.5, exp: -55 };
      const cr = '-0.8';
      const ci = '0.156';
      const zr = '0.251234567890123456';
      const zi = '-0.119876543210987654';
      const maxIter = 3000;
      const { orbits, refOffsetX, refOffsetY } = buildPerturbOrbits({
        cr,
        ci,
        zr,
        zi,
        zoomExp,
        maxIter,
        isJulia: true,
        aspect: 1.0,
      });

      const common = {
        width: 16,
        height: 16,
        cr: 0,
        ci: 0,
        zr: 0,
        zi: 0,
        zoomExp,
        panOffsetX: floatExpNeg(refOffsetX),
        panOffsetY: floatExpNeg(refOffsetY),
        maxIter,
        isJulia: true,
        orbits,
      };

      const gP32 = await renderGBufferTile({ ...common, mathMode: 3 });
      const gPExp = await renderGBufferTile({ ...common, mathMode: 2 });

      assertGBufferParity('PerturbF32<->PerturbExp Julia @ exp=-55', gP32, gPExp, maxIter, {
        smoothIterTol: 0.05,
        deRelTol: 0.05,
        normalDotMin: 0.995,
        maxMismatchRate: 0.02,
      });
    }
  },
});

Deno.test({
  name: 'Tier Seam 4: DS cardioid/bulb boundary (-0.75 + 0i, 0.25 + 0i @ 1e-6) has zero f32-quantized false interior pixels',
  sanitizeOps: false,
  async fn() {
    const shared = await getShared();
    if (!shared) return;

    const sites = [
      // Seahorse neck cardioid boundary (c = 0.5*e^(i*t) - 0.25*e^(2i*t) at ci=0.05 => cr ≈ -0.748125;
      // zoom=1e-6 spans both cardioid interior and escaping pixels with pixel spacing 6.25e-8 < f32 ULP 1.19e-7).
      { name: 'Seahorse neck (-0.748125 + 0.05i)', cr: -0.748125, ci: 0.05, maxIter: 3000 },
      // Elephant valley cardioid boundary near cusp (t=0.2 on c = 0.5*e^(it) - 0.25*e^(2it));
      // zoom=1e-6 straddles interior and escaping pixels near 0.25 + 0i.
      {
        name: 'Elephant valley cardioid (0.25976736 + 0.00198004i)',
        cr: 0.25976736,
        ci: 0.00198004,
        maxIter: 3000,
      },
    ];

    const width = 32;
    const height = 32;
    const zoom = 1e-6;

    for (const site of sites) {
      const maxIter = site.maxIter;
      const gDS = await renderGBufferTile({
        width,
        height,
        cr: site.cr,
        ci: site.ci,
        zr: 0,
        zi: 0,
        zoomExp: floatExpFromNumber(zoom),
        maxIter,
        isJulia: false,
        mathMode: 1,
      });

      let totalEscapedRef = 0;
      let falseInteriors = 0;

      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const uvX = ((x + 0.5) / width) * 2.0 - 1.0;
          const uvY = 1.0 - ((y + 0.5) / height) * 2.0;
          const cRe = site.cr + uvX * zoom;
          const cIm = site.ci + uvY * zoom;

          let zx = 0.0;
          let zy = 0.0;
          let refIter = 0;
          while (refIter < maxIter && zx * zx + zy * zy <= 256.0) {
            const nx = zx * zx - zy * zy + cRe;
            zy = 2.0 * zx * zy + cIm;
            zx = nx;
            refIter++;
          }

          if (refIter < maxIter - 20) {
            totalEscapedRef++;
            const gpuIter = gDS[(y * width + x) * 4];
            if (gpuIter >= maxIter - 1) {
              falseInteriors++;
            }
          }
        }
      }

      if (totalEscapedRef === 0) {
        throw new Error(`[${site.name}] Expected escaping pixels in test grid`);
      }
      if (falseInteriors > 0) {
        throw new Error(
          `[${site.name}] DS analytic cardioid check falsely marked ${falseInteriors}/${totalEscapedRef} escaping pixels as interior`,
        );
      }
    }
  },
});

Deno.test({
  name: 'Tier Seam 5: Widescreen 21:9 ExpMap escalates aspect-aware tier and matches f64 oracle cleanly',
  sanitizeOps: false,
  async fn() {
    const shared = await getShared();
    if (!shared) return;

    const width = 42;
    const height = 18;
    const aspect = width / height; // 21:9 = 2.3333...
    const zoom = 1e-7;
    const zoomExp = floatExpFromNumber(zoom);
    const maxIter = 1500;
    const cr = -0.7453;
    const ci = 0.1127;

    // Verify 21:9 escalates to Perturb Exp (mode 2) while 16:9 stays on DS (mode 1) at zoom=1e-7
    const mode16x9 = resolveEffectiveMathMode(
      {
        exponent: 2.0,
        sliceAngle: 0.0,
        hasDeepOrbit: true,
        zoom,
        zoomExp,
        projectionMode: 'expmap',
      },
      { renderMode: 'auto' },
      16 / 9,
    );
    const mode21x9 = resolveEffectiveMathMode(
      {
        exponent: 2.0,
        sliceAngle: 0.0,
        hasDeepOrbit: true,
        zoom,
        zoomExp,
        projectionMode: 'expmap',
      },
      { renderMode: 'auto' },
      aspect,
    );
    if (mode16x9 !== 1 || mode21x9 !== 2) {
      throw new Error(
        `Expected 16:9->DS(1) and 21:9->PerturbExp(2), got ${mode16x9} and ${mode21x9}`,
      );
    }

    const { orbits, refOffsetX, refOffsetY } = buildPerturbOrbits({
      cr: cr.toString(),
      ci: ci.toString(),
      zr: '0',
      zi: '0',
      zoomExp,
      maxIter,
      isJulia: false,
      aspect,
      isExpmap: true,
    });

    const gExp = await renderGBufferTile({
      width,
      height,
      cr,
      ci,
      zr: 0,
      zi: 0,
      zoomExp,
      panOffsetX: floatExpNeg(refOffsetX),
      panOffsetY: floatExpNeg(refOffsetY),
      maxIter,
      isJulia: false,
      projectionMode: 'expmap',
      mathMode: mode21x9,
      orbits,
    });

    // Verify every pixel against direct f64 ExpMap oracle (using the same f32 log-polar
    // projection coordinates evaluated in projection.wgsl so only math accuracy is tested).
    const PROJ_PI = Math.fround(Math.PI);
    const PROJ_LOG2_E = Math.fround(Math.LOG2E);
    const aspectF32 = Math.fround(aspect);
    let compared = 0;
    let mismatches = 0;
    const sampleDiffs: string[] = [];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const uvX = Math.fround(((x + 0.5) / width) * 2.0 - 1.0);
        const uvY = Math.fround(1.0 - ((y + 0.5) / height) * 2.0);
        const uNat = Math.fround(Math.fround(uvX * PROJ_PI) * aspectF32);
        const theta = Math.fround(uvY * PROJ_PI);
        const uLog2 = Math.fround(uNat * PROJ_LOG2_E);
        const k = Math.floor(uLog2);
        const frac = Math.fround(uLog2 - k);
        const expU = Math.fround(Math.pow(2, frac)) * Math.pow(2, k);
        const r = zoom * expU;
        const cRe = cr + r * Math.fround(Math.cos(theta));
        const cIm = ci + r * Math.fround(Math.sin(theta));

        let zx = 0.0;
        let zy = 0.0;
        let refIter = 0;
        while (refIter < maxIter && zx * zx + zy * zy <= 256.0) {
          const nx = zx * zx - zy * zy + cRe;
          zy = 2.0 * zx * zy + cIm;
          zx = nx;
          refIter++;
        }

        const idx = (y * width + x) * 4;
        const gpuSmooth = gExp[idx];
        const gpuDe = gExp[idx + 1];
        if (!Number.isFinite(gpuSmooth) || !Number.isFinite(gpuDe)) {
          throw new Error(`Non-finite 21:9 ExpMap pixel (${x},${y})`);
        }
        if (refIter < maxIter - 10) {
          compared++;
          const logZn = 0.5 * Math.log(Math.max(zx * zx + zy * zy, 1.0001));
          const nu = Math.log(Math.max(logZn / Math.log(2.0), 1e-6)) / Math.log(2.0);
          const refSmooth = refIter + 1.0 - nu;
          if (Math.abs(gpuSmooth - refSmooth) > 0.25) {
            mismatches++;
            if (sampleDiffs.length < 5) {
              sampleDiffs.push(
                `(${x},${y}) r=${r.toExponential(2)} gpu=${gpuSmooth.toFixed(3)} ref=${refSmooth.toFixed(3)}`,
              );
            }
          }
        }
      }
    }

    if (compared < 50) {
      throw new Error(`Expected >= 50 escaped pixels in 21:9 ExpMap, got ${compared}`);
    }
    if (mismatches / compared > 0.02) {
      throw new Error(
        `21:9 ExpMap PerturbExp diverged from f64 oracle on ${mismatches}/${compared} pixels: ${sampleDiffs.join('; ')}`,
      );
    }
  },
});

function assertStripeGBufferProperties(label: string, buf: Float32Array, maxIter: number) {
  const numPixels = buf.length / 4;
  const stripeVals: number[] = [];
  let positiveDeCount = 0;

  for (let i = 0; i < numPixels; i++) {
    const stripe = buf[i * 4];
    const de = buf[i * 4 + 1];
    const nx = buf[i * 4 + 2];
    const ny = buf[i * 4 + 3];

    if (
      !Number.isFinite(stripe) ||
      !Number.isFinite(de) ||
      !Number.isFinite(nx) ||
      !Number.isFinite(ny)
    ) {
      throw new Error(
        `[${label}] Non-finite stripe G-buffer pixel ${i}: (${stripe}, ${de}, ${nx}, ${ny})`,
      );
    }
    if (stripe >= maxIter - 1) continue; // interior

    if (stripe < 0.0 || stripe > 1.0) {
      throw new Error(
        `[${label}] Escaped pixel ${i} stripe ret.x=${stripe} out of [0.0, 1.0] bounds`,
      );
    }
    if (de <= 0.0) {
      throw new Error(`[${label}] Escaped pixel ${i} lost DE: ret.y=${de} (expected > 0)`);
    }
    stripeVals.push(stripe);
    positiveDeCount++;
  }

  if (stripeVals.length < 8) {
    throw new Error(`[${label}] Expected >= 8 escaped pixels, got ${stripeVals.length}`);
  }
  const mean = stripeVals.reduce((acc, v) => acc + v, 0) / stripeVals.length;
  const variance =
    stripeVals.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / stripeVals.length;
  if (!(variance > 1e-6)) {
    throw new Error(
      `[${label}] Stripe values are flat (mean=${mean.toFixed(6)}, variance=${variance.toExponential(3)})`,
    );
  }
  if (positiveDeCount !== stripeVals.length) {
    throw new Error(`[${label}] Expected all escaped pixels to preserve positive DE`);
  }
}

Deno.test({
  name: 'Tier Seam 6: 4-tier Stripe Average unification (F32, DS, Perturb F32, Perturb Exp) preserves [0,1] stripe & DE',
  sanitizeOps: false,
  async fn() {
    const shared = await getShared();
    if (!shared) return;

    // A) Direct 4-tier parity (F32 <-> DS <-> Perturb F32 <-> Perturb Exp) at PLANAR_DS_THRESHOLD (1e-3)
    {
      const zoomExp = floatExpFromNumber(PLANAR_DS_THRESHOLD);
      const fullWidth = 3840;
      const fullHeight = 2160;
      const aspect = fullWidth / fullHeight;
      const cr = -0.7453;
      const ci = 0.1127;
      const maxIter = 600;
      const { orbits, refOffsetX, refOffsetY } = buildPerturbOrbits({
        cr: cr.toString(),
        ci: ci.toString(),
        zr: '0',
        zi: '0',
        zoomExp,
        maxIter,
        isJulia: false,
        aspect,
      });

      const baseOpts = {
        width: 16,
        height: 16,
        tileOffsetX: 1912,
        tileOffsetY: 1072,
        fullWidth,
        fullHeight,
        cr,
        ci,
        zr: 0,
        zi: 0,
        zoomExp,
        maxIter,
        isJulia: false,
        coloringMode: 1 as const,
      };
      const perturbOpts = {
        ...baseOpts,
        panOffsetX: floatExpNeg(refOffsetX),
        panOffsetY: floatExpNeg(refOffsetY),
        orbits,
      };

      const gF32 = await renderGBufferTile({ ...baseOpts, mathMode: 0 });
      const gDS = await renderGBufferTile({ ...baseOpts, mathMode: 1 });
      const gDSIter = await renderGBufferTile({ ...baseOpts, mathMode: 1, coloringMode: 0 });
      const gP32 = await renderGBufferTile({ ...perturbOpts, mathMode: 3 });
      const gPExp = await renderGBufferTile({ ...perturbOpts, mathMode: 2 });

      assertStripeGBufferProperties('Stripe F32 @ 1e-3', gF32, maxIter);
      assertStripeGBufferProperties('Stripe DS @ 1e-3', gDS, maxIter);
      assertStripeGBufferProperties('Stripe PerturbF32 @ 1e-3', gP32, maxIter);
      assertStripeGBufferProperties('Stripe PerturbExp @ 1e-3', gPExp, maxIter);

      // Verify all 4 tiers agree tightly on ret.x (stripe), ret.y (de), and ret.zw (normals)
      assertGBufferParity('Stripe F32<->DS @ 1e-3', gF32, gDS, maxIter, {
        smoothIterTol: 0.02,
        deRelTol: 0.05,
        normalDotMin: 0.99,
        maxMismatchRate: 0.02,
      });
      assertGBufferParity('Stripe DS<->PerturbF32 @ 1e-3', gDS, gP32, maxIter, {
        smoothIterTol: 0.02,
        deRelTol: 0.05,
        normalDotMin: 0.995,
        maxMismatchRate: 0.02,
      });
      assertGBufferParity('Stripe PerturbF32<->PerturbExp @ 1e-3', gP32, gPExp, maxIter, {
        smoothIterTol: 0.01,
        deRelTol: 0.05,
        normalDotMin: 0.995,
        maxMismatchRate: 0.02,
      });

      // Verify DE in stripe mode matches DE in iteration mode (proving DE is preserved, not overwritten)
      assertGBufferParity('Stripe vs Iter DE on DS @ 1e-3', gDS, gDSIter, maxIter, {
        smoothIterTol: maxIter,
        deRelTol: 1e-4,
        normalDotMin: 0.9999,
        maxMismatchRate: 0.0,
      });
    }

    // B) Deep-zoom 1e-10 parity (Perturb F32 <-> Perturb Exp) on Seahorse Valley with active BLA tables
    // (verifies BLA is bypassed in stripe mode and both deep tiers preserve [0, 1] stripe + finite DE).
    {
      const zoomExp = DEEP_ZOOM_PERTURB_THRESHOLD;
      const width = 16;
      const height = 16;
      const aspect = width / height;
      const cr = -0.7436438870371587;
      const ci = 0.131825904205312;
      const maxIter = 2000;
      const { orbits, refOffsetX, refOffsetY } = buildPerturbOrbits({
        cr: cr.toString(),
        ci: ci.toString(),
        zr: '0',
        zi: '0',
        zoomExp,
        maxIter,
        isJulia: false,
        aspect,
      });

      const perturbCommon = {
        width,
        height,
        cr,
        ci,
        zr: 0,
        zi: 0,
        zoomExp,
        panOffsetX: floatExpNeg(refOffsetX),
        panOffsetY: floatExpNeg(refOffsetY),
        maxIter,
        isJulia: false,
        coloringMode: 1 as const,
        orbits,
      };

      const gP32 = await renderGBufferTile({ ...perturbCommon, mathMode: 3 });
      const gPExp = await renderGBufferTile({ ...perturbCommon, mathMode: 2 });

      assertStripeGBufferProperties('Stripe PerturbF32 @ 1e-10', gP32, maxIter);
      assertStripeGBufferProperties('Stripe PerturbExp @ 1e-10', gPExp, maxIter);

      assertGBufferParity('Stripe PerturbF32<->PerturbExp @ 1e-10', gP32, gPExp, maxIter, {
        smoothIterTol: 0.01,
        deRelTol: 0.05,
        normalDotMin: 0.995,
        maxMismatchRate: 0.02,
      });
    }
  },
});

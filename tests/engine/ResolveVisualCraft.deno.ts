/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck
/// <reference types="@webgpu/types" />
import { initEngine } from '../../src/engine/initEngine.ts';
import { PassManager } from '../../src/engine/PassManager.ts';
import {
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

function makeBaseContext() {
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
    computeColoringMode: 0,
    skipIter: 0,
    debugViewMode: 0,
  };
}

function makeBaseTheme(overrides: Record<string, unknown> = {}) {
  return {
    themeVersion: 1,
    paletteA: [0.5, 0.5, 0.5],
    paletteB: [0.5, 0.5, 0.5],
    paletteC: [1.0, 1.0, 1.0],
    paletteD: [0.0, 0.33, 0.67],
    colorSpace: 'srgb',
    renderMode: 'f32',
    coloringMode: 'iteration',
    surfaceMode: '3d-topography',
    aoStrength: 0.0,
    rimIntensity: 0.0,
    glowFalloff: 20.0,
    glowScatter: 1.0,
    contourFrequency: 20.0,
    contourThickness: 0.8,
    colorDensity: 3.0,
    colorPhase: 0.0,
    lightAzimuth: 45.0,
    lightElevation: 35.0,
    diffuse: 1.0,
    shininess: 32.0,
    heightScale: 0.1,
    ambient: 0.2,
    ...overrides,
  };
}

function resolveOnlyCommand() {
  return {
    renderScale: 1.0,
    stepLimit: 0,
    loadCheckpoint: true,
    advancePingPong: false,
    clearCheckpoint: false,
    blendWeight: 0.0,
    jitterX: 0.0,
    jitterY: 0.0,
    resolveOnly: true,
  };
}

function referenceLinearToSrgb(c: number): number {
  const clamped = Math.min(Math.max(c, 0), 1);
  if (clamped <= 0.0031308) return 12.92 * clamped;
  return 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
}

function referenceOklchToSrgb(L: number, C: number, H: number): [number, number, number] {
  const a = C * Math.cos(H);
  const b = C * Math.sin(H);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  const rLin = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const gLin = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const bLin = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
  return [referenceLinearToSrgb(rLin), referenceLinearToSrgb(gLin), referenceLinearToSrgb(bLin)];
}

function referenceBaselineBlinnPhong(
  base: [number, number, number],
  nx: number,
  ny: number,
  heightScale: number,
  lightAzimuth: number,
  lightElevation: number,
  diffuse: number,
  shininess: number,
  ambient: number,
): [number, number, number] {
  const nLen = Math.hypot(nx, ny, heightScale);
  const Nx = nx / nLen;
  const Ny = ny / nLen;
  const Nz = heightScale / nLen;

  const az = (lightAzimuth * Math.PI) / 180;
  const el = (lightElevation * Math.PI) / 180;
  const Lx = Math.cos(az) * Math.cos(el);
  const Ly = Math.sin(az) * Math.cos(el);
  const Lz = Math.sin(el);

  const diff = Math.max(Nx * Lx + Ny * Ly + Nz * Lz, 0) * diffuse;

  const Hx = Lx;
  const Hy = Ly;
  const Hz = Lz + 1;
  const hLen = Math.hypot(Hx, Hy, Hz);
  const ndoth = Math.max((Nx * Hx + Ny * Hy + Nz * Hz) / hLen, 0);
  const spec = Math.pow(ndoth, shininess);

  return [
    Math.min(Math.max(base[0] * (ambient + diff) + spec, 0), 1),
    Math.min(Math.max(base[1] * (ambient + diff) + spec, 0), 1),
    Math.min(Math.max(base[2] * (ambient + diff) + spec, 0), 1),
  ];
}

Deno.test({
  name: 'ResolveVisualCraft: Log-DE, OKLCH, Sculpted 3D Relief (AO + Rim), and AA Contours',
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const shared = await getShared();
    if (!shared) return;
    const { device, shaders } = shared;

    const width = 64;
    const height = 64;
    const pm = new PassManager(
      device,
      width,
      height,
      'rgba8unorm',
      shaders.mathShader,
      shaders.resolveShader,
      shaders.histogramShader,
      { disableTimestampQueries: true },
    );
    await pm.ensurePipeline(1.0, 0.0, 0.0);

    const target = device.createTexture({
      size: [width, height, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });

    const ctx = makeBaseContext();
    let version = 1;

    try {
      // Initial full compute + resolve pass
      device.pushErrorScope('validation');
      pm.render(target.createView(), width, height, {
        context: ctx,
        command: {
          renderScale: 1.0,
          stepLimit: 256,
          loadCheckpoint: false,
          advancePingPong: true,
          clearCheckpoint: true,
          blendWeight: 0.0,
          jitterX: 0.0,
          jitterY: 0.0,
        },
        theme: makeBaseTheme({ themeVersion: version++, surfaceMode: 'off' }),
      });
      await pm.waitForCompletion();
      const initErr = await device.popErrorScope();
      if (initErr) throw new Error(`Validation error on initial render: ${initErr.message}`);

      const gBufBefore = await readGBufferF32(device, pm.getActiveGBuffer()!, width, height);
      const rgbaIterSrgb = await readTextureRgba8(device, target, width, height);

      // Helper for resolveOnly renders with validation scope
      const runResolveOnly = async (themeOverrides: Record<string, unknown>) => {
        device.pushErrorScope('validation');
        pm.render(target.createView(), width, height, {
          context: ctx,
          command: resolveOnlyCommand(),
          theme: makeBaseTheme({ themeVersion: version++, ...themeOverrides }),
        });
        await device.queue.onSubmittedWorkDone();
        const err = await device.popErrorScope();
        if (err) throw new Error(`Validation error on resolveOnly: ${err.message}`);
        return await readTextureRgba8(device, target, width, height);
      };

      // ── 1. Log-DE Coloring ─────────────────────────────────────────────────
      const rgbaLogDe = await runResolveOnly({
        coloringMode: 'log-de',
        surfaceMode: 'off',
        colorSpace: 'srgb',
      });

      // Verify G-Buffer was NOT mutated
      const gBufAfterLogDe = await readGBufferF32(device, pm.getActiveGBuffer()!, width, height);
      for (let i = 0; i < gBufBefore.length; i++) {
        if (gBufBefore[i] !== gBufAfterLogDe[i]) {
          throw new Error(`Log-DE resolveOnly mutated G-Buffer at index ${i}`);
        }
      }

      const logDeUnique = new Set<number>();
      let logDeDiffFromIter = 0;
      let interiorChecked = 0;
      for (let px = 0; px < width * height; px++) {
        const iter = gBufBefore[px * 4];
        const r = rgbaLogDe[px * 4];
        const g = rgbaLogDe[px * 4 + 1];
        const b = rgbaLogDe[px * 4 + 2];
        const a = rgbaLogDe[px * 4 + 3];
        if (a !== 255) throw new Error(`Log-DE alpha != 255 at px ${px}: ${a}`);
        if (iter >= ctx.computeMaxIter) {
          if (r !== 0 || g !== 0 || b !== 0) {
            throw new Error(`Log-DE interior pixel not black at px ${px}: (${r},${g},${b})`);
          }
          interiorChecked++;
        } else if (iter >= 0) {
          logDeUnique.add((r << 16) | (g << 8) | b);
          if (
            Math.abs(r - rgbaIterSrgb[px * 4]) > 2 ||
            Math.abs(g - rgbaIterSrgb[px * 4 + 1]) > 2 ||
            Math.abs(b - rgbaIterSrgb[px * 4 + 2]) > 2
          ) {
            logDeDiffFromIter++;
          }
        }
      }
      if (interiorChecked === 0) {
        throw new Error('Test view had zero interior pixels');
      }
      if (logDeUnique.size < 32) {
        throw new Error(`Log-DE produced too few unique colors: ${logDeUnique.size}`);
      }
      if (logDeDiffFromIter < 100) {
        throw new Error(
          `Expected Log-DE to differ from iteration coloring, only ${logDeDiffFromIter} pixels differed`,
        );
      }

      // ── 2. OKLCH Color Space ───────────────────────────────────────────────
      const rgbaIterOklch = await runResolveOnly({
        coloringMode: 'iteration',
        surfaceMode: 'off',
        colorSpace: 'oklch',
      });

      let oklchDiffFromSrgb = 0;
      for (let px = 0; px < width * height; px++) {
        const iter = gBufBefore[px * 4];
        if (iter >= 0 && iter < ctx.computeMaxIter - 1) {
          if (
            Math.abs(rgbaIterOklch[px * 4] - rgbaIterSrgb[px * 4]) > 2 ||
            Math.abs(rgbaIterOklch[px * 4 + 1] - rgbaIterSrgb[px * 4 + 1]) > 2 ||
            Math.abs(rgbaIterOklch[px * 4 + 2] - rgbaIterSrgb[px * 4 + 2]) > 2
          ) {
            oklchDiffFromSrgb++;
          }
        }
      }
      if (oklchDiffFromSrgb < 100) {
        throw new Error(
          `Expected OKLCH to produce distinct colors from sRGB, only ${oklchDiffFromSrgb} pixels differed`,
        );
      }

      // Analytical OKLCH achromatic checkpoint: L = 0.7, C = 0.0, H = 0.0
      const rgbaOklchGray = await runResolveOnly({
        coloringMode: 'iteration',
        surfaceMode: 'off',
        colorSpace: 'oklch',
        paletteA: [0.7, 0.0, 0.0],
        paletteB: [0.0, 0.0, 0.0],
        paletteC: [0.0, 0.0, 0.0],
        paletteD: [0.0, 0.0, 0.0],
      });
      const [expGrayR, expGrayG, expGrayB] = referenceOklchToSrgb(0.7, 0.0, 0.0).map((v) =>
        Math.round(v * 255),
      );
      let grayChecked = 0;
      for (let px = 0; px < width * height; px++) {
        const iter = gBufBefore[px * 4];
        if (iter >= 0 && iter < ctx.computeMaxIter - 1) {
          const r = rgbaOklchGray[px * 4];
          const g = rgbaOklchGray[px * 4 + 1];
          const b = rgbaOklchGray[px * 4 + 2];
          if (Math.abs(r - g) > 1 || Math.abs(g - b) > 1) {
            throw new Error(
              `OKLCH achromatic (C=0) not neutral gray at px ${px}: (${r},${g},${b})`,
            );
          }
          if (
            Math.abs(r - expGrayR) > 2 ||
            Math.abs(g - expGrayG) > 2 ||
            Math.abs(b - expGrayB) > 2
          ) {
            throw new Error(
              `OKLCH achromatic mismatch at px ${px}: got (${r},${g},${b}), expected (${expGrayR},${expGrayG},${expGrayB})`,
            );
          }
          grayChecked++;
        }
      }
      if (grayChecked < 100) throw new Error('Too few escaped pixels checked for OKLCH gray');

      // Analytical OKLCH chromatic checkpoint: L = 0.65, raw.y = 0.6 (C = 0.15), raw.z = 0.25 (H = pi/2)
      const rgbaOklchChroma = await runResolveOnly({
        coloringMode: 'iteration',
        surfaceMode: 'off',
        colorSpace: 'oklch',
        paletteA: [0.65, 0.6, 0.25],
        paletteB: [0.0, 0.0, 0.0],
        paletteC: [0.0, 0.0, 0.0],
        paletteD: [0.0, 0.0, 0.0],
      });
      const [expChrR, expChrG, expChrB] = referenceOklchToSrgb(
        0.65,
        0.6 * 0.25,
        0.25 * 2 * Math.PI,
      ).map((v) => Math.round(v * 255));
      for (let px = 0; px < width * height; px++) {
        const iter = gBufBefore[px * 4];
        if (iter >= 0 && iter < ctx.computeMaxIter - 1) {
          const r = rgbaOklchChroma[px * 4];
          const g = rgbaOklchChroma[px * 4 + 1];
          const b = rgbaOklchChroma[px * 4 + 2];
          if (Math.abs(r - expChrR) > 2 || Math.abs(g - expChrG) > 2 || Math.abs(b - expChrB) > 2) {
            throw new Error(
              `OKLCH chromatic mismatch at px ${px}: got (${r},${g},${b}), expected (${expChrR},${expChrG},${expChrB})`,
            );
          }
        }
      }

      // ── 3. Sculpted 3D Relief (Crevice AO + Rim Light + Baseline Parity) ──
      const constColor = [0.6, 0.5, 0.4];
      const topoBaseOverrides = {
        coloringMode: 'iteration',
        surfaceMode: '3d-topography',
        colorSpace: 'srgb',
        paletteA: constColor,
        paletteB: [0.0, 0.0, 0.0],
        paletteC: [0.0, 0.0, 0.0],
        paletteD: [0.0, 0.0, 0.0],
        lightAzimuth: 45.0,
        lightElevation: 35.0,
        diffuse: 1.0,
        shininess: 32.0,
        heightScale: 0.1,
        ambient: 0.2,
      };

      const rgbaTopoBaseline = await runResolveOnly({
        ...topoBaseOverrides,
        aoStrength: 0.0,
        rimIntensity: 0.0,
      });
      const rgbaTopoAo = await runResolveOnly({
        ...topoBaseOverrides,
        aoStrength: 0.85,
        rimIntensity: 0.0,
      });
      const rgbaTopoRim = await runResolveOnly({
        ...topoBaseOverrides,
        aoStrength: 0.0,
        rimIntensity: 0.85,
      });

      let baselineChecked = 0;
      let creviceCount = 0;
      let creviceDarkerSum = 0;
      let grazingCount = 0;
      let grazingBrighterSum = 0;

      for (let px = 0; px < width * height; px++) {
        const iter = gBufBefore[px * 4];
        const de = gBufBefore[px * 4 + 1];
        const nx = gBufBefore[px * 4 + 2];
        const ny = gBufBefore[px * 4 + 3];
        if (iter < 0 || iter >= ctx.computeMaxIter - 1) continue;

        const baseR = rgbaTopoBaseline[px * 4];
        const baseG = rgbaTopoBaseline[px * 4 + 1];
        const baseB = rgbaTopoBaseline[px * 4 + 2];

        // Verify (ao=0, rim=0) matches baseline Blinn-Phong
        const [expR, expG, expB] = referenceBaselineBlinnPhong(
          constColor as [number, number, number],
          nx,
          ny,
          0.1,
          45.0,
          35.0,
          1.0,
          32.0,
          0.2,
        ).map((v) => Math.round(v * 255));
        if (
          Math.abs(baseR - expR) > 2 ||
          Math.abs(baseG - expG) > 2 ||
          Math.abs(baseB - expB) > 2
        ) {
          throw new Error(
            `3D topography (ao=0, rim=0) diverged from baseline Blinn-Phong at px ${px}: got (${baseR},${baseG},${baseB}), expected (${expR},${expG},${expB})`,
          );
        }
        baselineChecked++;

        const baseLuma = baseR + baseG + baseB;
        const aoLuma = rgbaTopoAo[px * 4] + rgbaTopoAo[px * 4 + 1] + rgbaTopoAo[px * 4 + 2];
        const rimLuma = rgbaTopoRim[px * 4] + rgbaTopoRim[px * 4 + 1] + rgbaTopoRim[px * 4 + 2];

        if (de > 0 && de < 0.02 && baseLuma > 10) {
          creviceCount++;
          if (aoLuma > baseLuma + 2) {
            throw new Error(`AO brightened crevice at px ${px}: base=${baseLuma}, ao=${aoLuma}`);
          }
          creviceDarkerSum += baseLuma - aoLuma;
        }

        const nLen = Math.hypot(nx, ny, 0.1);
        const nz = 0.1 / nLen;
        if (nz < 0.4 && baseLuma < 740) {
          grazingCount++;
          if (rimLuma < baseLuma - 2) {
            throw new Error(
              `Rim light darkened grazing normal at px ${px}: base=${baseLuma}, rim=${rimLuma}`,
            );
          }
          grazingBrighterSum += rimLuma - baseLuma;
        }
      }

      if (baselineChecked < 100) {
        throw new Error(`Too few pixels checked for Blinn-Phong baseline: ${baselineChecked}`);
      }
      if (creviceCount < 20 || creviceDarkerSum / creviceCount < 5) {
        throw new Error(
          `Expected DE Crevice AO to meaningfully darken crevices (count=${creviceCount}, avgDrop=${creviceCount > 0 ? creviceDarkerSum / creviceCount : 0})`,
        );
      }
      if (grazingCount < 20 || grazingBrighterSum / grazingCount < 5) {
        throw new Error(
          `Expected Rim Light to meaningfully brighten grazing normals (count=${grazingCount}, avgGain=${grazingCount > 0 ? grazingBrighterSum / grazingCount : 0})`,
        );
      }

      // ── 4. Anti-Aliased Contours ───────────────────────────────────────────
      const rgbaContours = await runResolveOnly({
        coloringMode: 'iteration',
        surfaceMode: 'contours',
        colorSpace: 'srgb',
        paletteA: [1.0, 1.0, 1.0],
        paletteB: [0.0, 0.0, 0.0],
        paletteC: [0.0, 0.0, 0.0],
        paletteD: [0.0, 0.0, 0.0],
        ambient: 0.0,
        contourFrequency: 20.0,
        contourThickness: 0.5,
      });

      let intermediateAaPixels = 0;
      let brightPixels = 0;
      let darkBandPixels = 0;
      for (let px = 0; px < width * height; px++) {
        const iter = gBufBefore[px * 4];
        if (iter < 0 || iter >= ctx.computeMaxIter - 1) continue;
        const r = rgbaContours[px * 4];
        if (r >= 251) {
          brightPixels++;
        } else if (r <= 131) {
          darkBandPixels++;
        } else {
          intermediateAaPixels++;
        }
      }
      if (brightPixels < 50 || darkBandPixels < 50) {
        throw new Error(
          `Expected both bright and dark contour bands (bright=${brightPixels}, dark=${darkBandPixels})`,
        );
      }
      if (intermediateAaPixels < 20) {
        throw new Error(
          `Expected smooth anti-aliased intermediate contour values (got only ${intermediateAaPixels} pixels in [132, 250])`,
        );
      }
    } finally {
      target.destroy();
      pm.destroy();
    }
  },
});

Deno.test({
  name: 'ResolveVisualCraft: AA Contours tiled vs untiled OffscreenExporter continuity',
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const shared = await getShared();
    if (!shared) return;
    const { device, shaders } = shared;

    const width = 160;
    const height = 110;
    const ctx = makeBaseContext();
    const theme = makeBaseTheme({
      coloringMode: 'iteration',
      surfaceMode: 'contours',
      contourFrequency: 20.0,
      contourThickness: 0.7,
    });

    device.pushErrorScope('validation');
    const untiled = await renderOffscreenTiled(
      device,
      shaders,
      width,
      height,
      ctx,
      theme,
      undefined,
      {
        samplesPerPixel: 4,
        maxTileSize: 512,
        stepLimitPerSlice: 128,
      },
    );
    const tiled = await renderOffscreenTiled(
      device,
      shaders,
      width,
      height,
      ctx,
      theme,
      undefined,
      {
        samplesPerPixel: 4,
        maxTileSize: 64,
        stepLimitPerSlice: 128,
      },
    );
    const err = await device.popErrorScope();
    if (err) throw new Error(`Validation error on tiled contours export: ${err.message}`);

    let maxDiff = 0;
    for (let i = 0; i < untiled.pixels.length; i++) {
      const d = Math.abs(untiled.pixels[i] - tiled.pixels[i]);
      if (d > maxDiff) maxDiff = d;
    }
    if (maxDiff > 2) {
      throw new Error(
        `Tiled AA contours diverged from untiled by ${maxDiff} LSB (expected <= 2 LSB)`,
      );
    }
  },
});

import { describe, it, expect, beforeEach } from 'vitest';
import { viewportStore } from '../../ui/stores/viewportStore';
import { renderStore, THEMES } from '../../ui/stores/renderStore';
import { floatExpFromNumber, floatExpFromPowerOf10, floatExpLog10 } from '../floatExp';
import {
  APEIRON_PNG_METADATA_KEYWORD,
  crc32,
  encodeApeironPngMetadata,
  injectPngTextChunk,
} from '../pngMetadata';
import { buildSerializedState } from '../urlSync';
import { importSceneFromFile, importSceneFromText } from '../sceneImport';

const PNG_SIG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) {
    out[4 + i] = type.charCodeAt(i);
  }
  out.set(data, 8);
  const checksum = crc32(out.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, checksum, false);
  return out;
}

function buildMinimalPng(): Uint8Array<ArrayBuffer> {
  const ihdrData = new Uint8Array([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
  const idatData = new Uint8Array([
    0x78, 0x9c, 0x63, 0x60, 0x60, 0x60, 0x60, 0x00, 0x00, 0x00, 0x05, 0x00, 0x01,
  ]);
  const ihdr = makeChunk('IHDR', ihdrData);
  const idat = makeChunk('IDAT', idatData);
  const iend = makeChunk('IEND', new Uint8Array(0));
  const out = new Uint8Array(
    new ArrayBuffer(PNG_SIG.length + ihdr.length + idat.length + iend.length),
  );
  let offset = 0;
  for (const part of [PNG_SIG, ihdr, idat, iend]) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function resetStoresToBaseline() {
  viewportStore
    .getState()
    .setAnchorsAndDeltas(
      '0.0',
      '0.0',
      '-0.8',
      '0.156',
      0,
      0,
      0,
      0,
      floatExpFromNumber(1.5),
      0,
      2.0,
      0,
      'planar',
    );
  viewportStore.getState().resetHistoryToCurrent();

  const rs = renderStore.getState();
  rs.setRenderMode('auto');
  rs.setColoringMode('iteration');
  rs.setSurfaceMode('3d-topography');
  rs.setColorPhase(0);
  rs.setColorDensity(1);
  rs.setPalette(
    THEMES.midnight.a,
    THEMES.midnight.b,
    THEMES.midnight.c,
    THEMES.midnight.d,
    'midnight',
  );
}

describe('sceneImport', () => {
  beforeEach(() => {
    resetStoresToBaseline();
  });

  describe('importSceneFromFile — PNG', () => {
    it('restores full scene state from an Apeiron PNG and pushes navigation history', async () => {
      const targetViewport = {
        ...viewportStore.getState(),
        anchorCr: '-0.743643887037158704752191506114774',
        anchorCi: '0.131825904205311970493132056385139',
        zoomExp: floatExpFromPowerOf10(-25),
        zoom: 1e-25,
        sliceAngle: 0,
        exponent: 2,
        roll: 0.75,
        projectionMode: 'expmap' as const,
      };
      const targetRender = {
        ...renderStore.getState(),
        paletteName: 'fiery',
        renderMode: 'perturbation' as const,
        coloringMode: 'stripe' as const,
        surfaceMode: 'soft-glow' as const,
        colorPhase: 0.42,
        lightAzimuth: 1.25,
      };
      const state = buildSerializedState(targetViewport, targetRender);
      const pngBytes = injectPngTextChunk(
        buildMinimalPng(),
        APEIRON_PNG_METADATA_KEYWORD,
        encodeApeironPngMetadata(state),
      );
      const file = new File([pngBytes], 'apeiron-3840x2160-z1e-25.png', { type: 'image/png' });

      const result = await importSceneFromFile(file);
      expect(result).toEqual({
        ok: true,
        kind: 'png',
        message: 'Loaded scene from apeiron-3840x2160-z1e-25.png',
      });

      const vs = viewportStore.getState();
      expect(vs.anchorCr).toBe(targetViewport.anchorCr);
      expect(vs.anchorCi).toBe(targetViewport.anchorCi);
      expect(floatExpLog10(vs.zoomExp)).toBeCloseTo(-25, 6);
      expect(vs.roll).toBeCloseTo(0.75, 6);
      expect(vs.projectionMode).toBe('expmap');
      expect(vs.canGoBack).toBe(true);

      const rs = renderStore.getState();
      expect(rs.paletteName).toBe('fiery');
      expect(rs.coloringMode).toBe('stripe');
      expect(rs.surfaceMode).toBe('soft-glow');
      expect(rs.colorPhase).toBeCloseTo(0.42, 6);
      expect(rs.lightAzimuth).toBeCloseTo(1.25, 6);

      // Stepping back returns cleanly to the baseline location
      expect(vs.navigateBack()).toBe(true);
      expect(viewportStore.getState().anchorCr).toBe('-0.8');
      expect(viewportStore.getState().projectionMode).toBe('planar');
    });

    it('routes PNGs via 8-byte signature sniffing even without .png extension or MIME type', async () => {
      const state = buildSerializedState(
        {
          ...viewportStore.getState(),
          anchorCr: '-0.5',
          anchorCi: '0.5',
        },
        renderStore.getState(),
      );
      const pngBytes = injectPngTextChunk(
        buildMinimalPng(),
        APEIRON_PNG_METADATA_KEYWORD,
        encodeApeironPngMetadata(state),
      );
      const file = new File([pngBytes], 'clipboard-image.bin', { type: '' });

      const result = await importSceneFromFile(file);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.kind).toBe('png');
      }
      expect(viewportStore.getState().anchorCr).toBe('-0.5');
    });

    it('returns an error without mutating stores when PNG has no Apeiron metadata', async () => {
      const file = new File([buildMinimalPng()], 'plain.png', { type: 'image/png' });

      const result = await importSceneFromFile(file);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.message).toMatch(/No Apeiron scene metadata/i);
      }
      expect(viewportStore.getState().anchorCr).toBe('-0.8');
      expect(viewportStore.getState().canGoBack).toBe(false);
    });

    it('returns an error without mutating stores when PNG metadata is corrupt', async () => {
      const pngBytes = injectPngTextChunk(
        buildMinimalPng(),
        APEIRON_PNG_METADATA_KEYWORD,
        '{"version":999,"app":"other","state":{}}',
      );
      const file = new File([pngBytes], 'corrupt.png', { type: 'image/png' });

      const result = await importSceneFromFile(file);
      expect(result.ok).toBe(false);
      expect(viewportStore.getState().anchorCr).toBe('-0.8');
      expect(viewportStore.getState().canGoBack).toBe(false);
    });
  });

  describe('importSceneFromFile — .kfr', () => {
    it('imports a .kfr file with empty MIME type, promotes deep-zoom renderMode, and records history', async () => {
      viewportStore.getState().setRoll(1.1);
      viewportStore.getState().setProjectionMode('expmap');
      viewportStore.getState().resetHistoryToCurrent();
      renderStore.getState().setRenderMode('f32');

      const kfr = [
        'Re: -0.743643887037158704752191506114774',
        'Im: 0.131825904205311970493132056385139',
        'Zoom: 2E40',
        'Iterations: 50000',
      ].join('\n');
      const file = new File([kfr], 'seahorse.kfr', { type: '' });

      const result = await importSceneFromFile(file);
      expect(result).toEqual({
        ok: true,
        kind: 'kfr',
        message: 'Loaded seahorse.kfr location',
      });

      const vs = viewportStore.getState();
      expect(vs.anchorCr).toBe('-0.743643887037158704752191506114774');
      expect(vs.anchorCi).toBe('0.131825904205311970493132056385139');
      expect(floatExpLog10(vs.zoomExp)).toBeCloseTo(-40, 6);
      expect(vs.roll).toBe(0);
      expect(vs.projectionMode).toBe('planar');
      expect(vs.canGoBack).toBe(true);
      expect(renderStore.getState().renderMode).toBe('auto');
    });

    it('propagates zoom-clamping warnings from parseKfr', async () => {
      const kfr = 'Re: -0.5\nIm: 0.0\nZoom: 1E1500\n';
      const file = new File([kfr], 'ultra.kfr', { type: 'text/plain' });

      const result = await importSceneFromFile(file);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.kind).toBe('kfr');
        expect(result.warning).toMatch(/clamped/i);
      }
    });

    it('returns an error without mutating stores on invalid .kfr content', async () => {
      const file = new File(['Re: -0.5\nIm: 0.2\nZoom: -5\n'], 'bad.kfr', { type: '' });

      const result = await importSceneFromFile(file);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.message).toMatch(/Invalid Zoom/i);
      }
      expect(viewportStore.getState().anchorCr).toBe('-0.8');
      expect(viewportStore.getState().canGoBack).toBe(false);
    });
  });

  describe('importSceneFromFile — unsupported files', () => {
    it('rejects unsupported file types without mutating stores', async () => {
      const file = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], 'photo.jpg', {
        type: 'image/jpeg',
      });

      const result = await importSceneFromFile(file);
      expect(result).toEqual({
        ok: false,
        message: 'Unsupported file type. Drop an Apeiron PNG or .kfr file.',
      });
      expect(viewportStore.getState().anchorCr).toBe('-0.8');
      expect(viewportStore.getState().canGoBack).toBe(false);
    });
  });

  describe('importSceneFromText', () => {
    it('returns null silently for unrelated clipboard text', () => {
      expect(importSceneFromText('Hello world, just pasting some notes')).toBeNull();
      expect(importSceneFromText('https://example.com/fractal')).toBeNull();
      expect(importSceneFromText('')).toBeNull();
      expect(viewportStore.getState().anchorCr).toBe('-0.8');
      expect(viewportStore.getState().canGoBack).toBe(false);
    });

    it('imports valid pasted .kfr text, promotes deep-zoom renderMode, and records history', () => {
      renderStore.getState().setRenderMode('ds');

      const result = importSceneFromText(
        [
          'Re: 0.1',
          'Im: -0.2',
          'Zoom: 2E20',
          'Julia: 1',
          'JuliaReal: -0.8',
          'JuliaImag: 0.156',
        ].join('\n'),
      );
      expect(result).toEqual({
        ok: true,
        kind: 'kfr',
        message: 'Loaded Julia .kfr location',
      });

      const vs = viewportStore.getState();
      expect(vs.anchorZr).toBe('0.1');
      expect(vs.anchorZi).toBe('-0.2');
      expect(vs.anchorCr).toBe('-0.8');
      expect(vs.anchorCi).toBe('0.156');
      expect(vs.sliceAngle).toBeCloseTo(Math.PI / 2, 6);
      expect(vs.canGoBack).toBe(true);
      expect(renderStore.getState().renderMode).toBe('auto');
    });

    it('returns an error without mutating stores when text looks like .kfr but is malformed', () => {
      const result = importSceneFromText('Re: not-a-number\nIm: 0.5\nZoom: 100\n');
      expect(result).not.toBeNull();
      expect(result?.ok).toBe(false);
      expect(viewportStore.getState().anchorCr).toBe('-0.8');
      expect(viewportStore.getState().canGoBack).toBe(false);
    });
  });
});

import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  buildExportFilename,
  buildKfrExportFilename,
  encodeRgbaToBlob,
  triggerBlobDownload,
} from '../imageEncode';
import { FLOAT_EXP_ZERO, floatExpFromNumber, floatExpFromPowerOf10 } from '../floatExp';
import {
  APEIRON_PNG_METADATA_KEYWORD,
  crc32,
  decodeApeironPngMetadata,
  extractPngTextChunk,
} from '../pngMetadata';
import type { SerializedState } from '../urlSync';

function buildMinimalPngBytes(): Uint8Array<ArrayBuffer> {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const makeChunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
    return out;
  };
  const ihdr = makeChunk('IHDR', new Uint8Array([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]));
  const iend = makeChunk('IEND', new Uint8Array(0));
  const out = new Uint8Array(new ArrayBuffer(sig.length + ihdr.length + iend.length));
  out.set(sig, 0);
  out.set(ihdr, sig.length);
  out.set(iend, sig.length + ihdr.length);
  return out;
}

function makeTestPixels(width: number, height: number): Uint8ClampedArray<ArrayBuffer> {
  const buf = new ArrayBuffer(width * height * 4);
  const pixels = new Uint8ClampedArray(buf);
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = 255;
    pixels[i + 1] = 128;
    pixels[i + 2] = 64;
    pixels[i + 3] = 255;
  }
  return pixels;
}

describe('imageEncode', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe('buildExportFilename', () => {
    it('formats shallow zoom filenames cleanly', () => {
      expect(buildExportFilename(1920, 1080, floatExpFromNumber(1.5), 'webp')).toBe(
        'apeiron-1920x1080-z1.50.webp',
      );
      expect(buildExportFilename(1280, 720, floatExpFromNumber(0.025), 'png')).toBe(
        'apeiron-1280x720-z0.03.png',
      );
    });

    it('formats deep and ultra-deep FloatExp zooms without underflow', () => {
      expect(buildExportFilename(3840, 2160, floatExpFromPowerOf10(-42), 'png')).toBe(
        'apeiron-3840x2160-z1e-42.png',
      );
      expect(buildExportFilename(7680, 4320, floatExpFromPowerOf10(-500, 2.5), 'webp')).toBe(
        'apeiron-7680x4320-z2.5e-500.webp',
      );
      expect(buildExportFilename(1920, 1080, floatExpFromPowerOf10(-1200, 3.25), 'png')).toBe(
        'apeiron-1920x1080-z3.25e-1200.png',
      );
    });

    it('handles zero zoom gracefully and produces filesystem-safe names', () => {
      const name = buildExportFilename(1920, 1080, FLOAT_EXP_ZERO, 'png');
      expect(name).toBe('apeiron-1920x1080-z0.png');
      expect(name).toMatch(/^[a-z0-9._-]+$/);
    });
  });

  describe('buildKfrExportFilename', () => {
    it('formats shallow, deep, ultra-deep, and zero zoom .kfr filenames cleanly', () => {
      expect(buildKfrExportFilename(floatExpFromNumber(1.5))).toBe('apeiron-z1.50.kfr');
      expect(buildKfrExportFilename(floatExpFromPowerOf10(-42))).toBe('apeiron-z1e-42.kfr');
      expect(buildKfrExportFilename(floatExpFromPowerOf10(-500, 2.5))).toBe(
        'apeiron-z2.5e-500.kfr',
      );
      expect(buildKfrExportFilename(FLOAT_EXP_ZERO)).toBe('apeiron-z0.kfr');
    });
  });

  describe('encodeRgbaToBlob', () => {
    it('encodes PNG and WebP via OffscreenCanvas when available', async () => {
      const putImageData = vi.fn();
      const convertToBlob = vi.fn(async (opts?: ImageEncodeOptions) => {
        return new Blob(['mock-image'], { type: opts?.type ?? 'image/png' });
      });

      class MockOffscreenCanvas {
        width: number;
        height: number;
        constructor(w: number, h: number) {
          this.width = w;
          this.height = h;
        }
        getContext() {
          return {
            putImageData,
            createImageData: (w: number, h: number) => ({
              width: w,
              height: h,
              data: new Uint8ClampedArray(w * h * 4),
            }),
          };
        }
        convertToBlob = convertToBlob;
      }

      vi.stubGlobal('OffscreenCanvas', MockOffscreenCanvas);

      const pixels = makeTestPixels(4, 2);

      const pngBlob = await encodeRgbaToBlob(pixels, 4, 2, 'png', 0.5);
      expect(pngBlob.type).toBe('image/png');
      expect(convertToBlob).toHaveBeenCalledWith({ type: 'image/png' });
      expect(putImageData).toHaveBeenCalledTimes(1);

      const webpBlob = await encodeRgbaToBlob(pixels, 4, 2, 'webp', 0.85);
      expect(webpBlob.type).toBe('image/webp');
      expect(convertToBlob).toHaveBeenCalledWith({ type: 'image/webp', quality: 0.85 });
      expect(putImageData).toHaveBeenCalledTimes(2);
    });

    it('falls back to HTMLCanvasElement.toBlob when OffscreenCanvas is unavailable', async () => {
      vi.stubGlobal('OffscreenCanvas', undefined);

      const putImageData = vi.fn();
      const toBlob = vi.fn((cb: BlobCallback, type?: string) => {
        cb(new Blob(['fallback-bytes'], { type: type ?? 'image/png' }));
      });

      const originalCreateElement = document.createElement.bind(document);
      vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
        if (tagName === 'canvas') {
          return {
            width: 0,
            height: 0,
            getContext: () => ({
              putImageData,
              createImageData: (w: number, h: number) => ({
                width: w,
                height: h,
                data: new Uint8ClampedArray(w * h * 4),
              }),
            }),
            toBlob,
          } as unknown as HTMLCanvasElement;
        }
        return originalCreateElement(tagName);
      });

      const pixels = makeTestPixels(2, 2);
      const blob = await encodeRgbaToBlob(pixels, 2, 2, 'webp', 0.9);
      expect(blob.type).toBe('image/webp');
      expect(putImageData).toHaveBeenCalledTimes(1);
      expect(toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/webp', 0.9);
    });

    it('rejects invalid dimensions or mismatched RGBA buffer length', async () => {
      const pixels = makeTestPixels(2, 2);
      await expect(encodeRgbaToBlob(pixels, 0, 2, 'png')).rejects.toThrow(RangeError);
      await expect(encodeRgbaToBlob(pixels, 3, 2, 'png')).rejects.toThrow(RangeError);
    });

    it('embeds iTXt scene metadata into PNG blobs and leaves WebP blobs untouched', async () => {
      const minimalPng = buildMinimalPngBytes();
      const mockWebpBytes = new TextEncoder().encode('RIFFxxxxWEBP');

      class MockOffscreenCanvas {
        width: number;
        height: number;
        constructor(w: number, h: number) {
          this.width = w;
          this.height = h;
        }
        getContext() {
          return {
            putImageData: vi.fn(),
            createImageData: (w: number, h: number) => ({
              width: w,
              height: h,
              data: new Uint8ClampedArray(w * h * 4),
            }),
          };
        }
        convertToBlob = vi.fn(async (opts?: ImageEncodeOptions) => {
          if (opts?.type === 'image/webp') {
            return new Blob([mockWebpBytes], { type: 'image/webp' });
          }
          return new Blob([minimalPng], { type: 'image/png' });
        });
      }

      vi.stubGlobal('OffscreenCanvas', MockOffscreenCanvas);

      const sampleMetadata: SerializedState = {
        v: {
          azr: '0.0',
          azi: '0.0',
          acr: '-0.75',
          aci: '0.1',
          dzr: 0,
          dzi: 0,
          dcr: 0,
          dci: 0,
          z: 1.5,
          ze: [1.5, 0],
          sa: 0,
          e: 2,
          rl: 0.5,
          pm: 'expmap',
        },
        r: {
          pn: 'watermelon',
          rm: 'auto',
          cm: 'iteration',
          sm: '3d-topography',
          gf: 20,
          gs: 1,
          cf: 20,
          ct: 0.8,
          cd: 3,
          cp: 0.77,
          la: 45,
          le: 45,
          d: 1,
          s: 32,
          hs: 0.1,
          a: 0.2,
        },
      };

      const pixels = makeTestPixels(2, 2);

      const readBlob = (blob: Blob) =>
        new Promise<Uint8Array>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
          reader.onerror = () => reject(reader.error);
          reader.readAsArrayBuffer(blob);
        });

      // PNG receives embedded iTXt metadata
      const pngBlob = await encodeRgbaToBlob(pixels, 2, 2, 'png', undefined, sampleMetadata);
      expect(pngBlob.type).toBe('image/png');
      const pngBytes = await readBlob(pngBlob);
      const extracted = extractPngTextChunk(pngBytes, APEIRON_PNG_METADATA_KEYWORD);
      expect(extracted).not.toBeNull();
      expect(decodeApeironPngMetadata(extracted!)).toEqual(sampleMetadata);

      // WebP ignores pngMetadata and returns bytes unchanged
      const webpBlob = await encodeRgbaToBlob(pixels, 2, 2, 'webp', 0.9, sampleMetadata);
      expect(webpBlob.type).toBe('image/webp');
      const webpOut = await readBlob(webpBlob);
      expect(Array.from(webpOut)).toEqual(Array.from(mockWebpBytes));
    });
  });

  describe('triggerBlobDownload', () => {
    it('creates an object URL, clicks a hidden download anchor, removes it, and revokes the URL', () => {
      vi.useFakeTimers();

      const createObjectURL = vi.fn(() => 'blob:mock-apeiron-url');
      const revokeObjectURL = vi.fn();
      vi.stubGlobal('URL', {
        ...URL,
        createObjectURL,
        revokeObjectURL,
      });

      const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

      const blob = new Blob(['png-data'], { type: 'image/png' });
      triggerBlobDownload(blob, 'apeiron-3840x2160-z1e-42.png');

      expect(createObjectURL).toHaveBeenCalledWith(blob);
      expect(clickSpy).toHaveBeenCalledTimes(1);
      // Anchor should already be removed from the DOM
      expect(document.body.querySelector('a')).toBeNull();
      // URL revocation is scheduled asynchronously
      expect(revokeObjectURL).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1000);
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-apeiron-url');
    });
  });
});

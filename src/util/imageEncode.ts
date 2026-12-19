import { type FloatExp, floatExpLog10, floatExpToNumber } from './floatExp';
import {
  APEIRON_PNG_METADATA_KEYWORD,
  encodeApeironPngMetadata,
  injectPngTextChunk,
} from './pngMetadata';
import type { SerializedState } from './urlSync';

export type ImageExportFormat = 'png' | 'webp';

const MIME_BY_FORMAT: Record<ImageExportFormat, string> = {
  png: 'image/png',
  webp: 'image/webp',
};

const DEFAULT_WEBP_QUALITY = 0.92;
const REVOKE_DELAY_MS = 1000;

function createImageDataSafe(
  ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D,
  pixels: Uint8ClampedArray<ArrayBuffer>,
  width: number,
  height: number,
): ImageData {
  if (typeof ImageData !== 'undefined') {
    return new ImageData(pixels, width, height);
  }
  const imageData = ctx.createImageData(width, height);
  imageData.data.set(pixels);
  return imageData;
}

async function readBlobBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') {
    return new Uint8Array(await blob.arrayBuffer());
  }
  if (typeof FileReader !== 'undefined') {
    return new Promise<Uint8Array>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (reader.result && typeof reader.result !== 'string') {
          resolve(new Uint8Array(reader.result));
        } else {
          reject(new Error('Failed to read Blob as ArrayBuffer'));
        }
      };
      reader.onerror = () => reject(reader.error ?? new Error('Failed to read Blob'));
      reader.readAsArrayBuffer(blob);
    });
  }
  return new Uint8Array(await new Response(blob).arrayBuffer());
}

/**
 * Encodes raw RGBA8 pixel data into a PNG or WebP Blob using `OffscreenCanvas`
 * when available, falling back cleanly to `HTMLCanvasElement.toBlob`.
 *
 * When `format === 'png'` and `pngMetadata` is provided, embeds an uncompressed
 * UTF-8 `iTXt` chunk (`apeiron:state`) immediately before `IEND`.
 */
export async function encodeRgbaToBlob(
  pixels: Uint8ClampedArray<ArrayBuffer>,
  width: number,
  height: number,
  format: ImageExportFormat,
  quality?: number,
  pngMetadata?: SerializedState,
): Promise<Blob> {
  const w = Math.floor(width);
  const h = Math.floor(height);
  if (w < 1 || h < 1 || !Number.isFinite(w) || !Number.isFinite(h)) {
    throw new RangeError(`Invalid image dimensions: ${width}x${height}`);
  }
  const expectedLength = w * h * 4;
  if (pixels.length !== expectedLength) {
    throw new RangeError(
      `RGBA buffer length mismatch: expected ${expectedLength}, got ${pixels.length}`,
    );
  }

  const mimeType = MIME_BY_FORMAT[format];
  const resolvedQuality =
    format === 'webp' ? Math.min(1, Math.max(0, quality ?? DEFAULT_WEBP_QUALITY)) : undefined;

  let encodedBlob: Blob | null = null;

  if (typeof OffscreenCanvas !== 'undefined') {
    const offscreen = new OffscreenCanvas(w, h);
    const ctx = offscreen.getContext('2d');
    if (ctx && typeof offscreen.convertToBlob === 'function') {
      ctx.putImageData(createImageDataSafe(ctx, pixels, w, h), 0, 0);
      const blobOptions: ImageEncodeOptions =
        resolvedQuality !== undefined
          ? { type: mimeType, quality: resolvedQuality }
          : { type: mimeType };
      encodedBlob = await offscreen.convertToBlob(blobOptions);
    }
  }

  if (!encodedBlob) {
    if (typeof document === 'undefined') {
      throw new Error('Cannot encode image: neither OffscreenCanvas nor DOM canvas is available');
    }

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Failed to acquire 2D canvas context for image encoding');
    }
    ctx.putImageData(createImageDataSafe(ctx, pixels, w, h), 0, 0);

    encodedBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (blob) {
            resolve(blob);
          } else {
            reject(new Error(`Failed to encode ${format.toUpperCase()} image blob`));
          }
        },
        mimeType,
        resolvedQuality,
      );
    });
  }

  if (format === 'png' && pngMetadata !== undefined) {
    const pngBytes = await readBlobBytes(encodedBlob);
    const payload = encodeApeironPngMetadata(pngMetadata);
    const enriched = injectPngTextChunk(pngBytes, APEIRON_PNG_METADATA_KEYWORD, payload);
    return new Blob([enriched], { type: mimeType });
  }

  return encodedBlob;
}

function formatZoomForFilename(zoomExp: FloatExp): string {
  if (
    zoomExp.mantissa === 0 ||
    !Number.isFinite(zoomExp.mantissa) ||
    !Number.isFinite(zoomExp.exp)
  ) {
    return '0';
  }
  const absFe: FloatExp = { mantissa: Math.abs(zoomExp.mantissa), exp: zoomExp.exp };
  const log10Val = floatExpLog10(absFe);
  if (!Number.isFinite(log10Val)) {
    return '0';
  }

  // Shallow zoom range: fixed 2-decimal notation (e.g. "1.50", "0.02")
  if (log10Val >= -3 && log10Val < 4) {
    return floatExpToNumber(absFe).toFixed(2);
  }

  // Deep zoom (or very wide view): compact scientific notation (e.g. "1e-42", "2.5e-500")
  let exp10 = Math.floor(log10Val);
  let coeff = Math.pow(10, log10Val - exp10);
  if (coeff >= 9.995) {
    coeff /= 10;
    exp10 += 1;
  }
  const coeffStr = coeff.toFixed(2).replace(/\.?0+$/, '');
  return `${coeffStr}e${exp10}`;
}

/**
 * Builds a deterministic, filesystem-safe export filename from resolution, zoom depth, and format.
 * Examples:
 * - `apeiron-1920x1080-z1.50.webp`
 * - `apeiron-3840x2160-z1e-42.png`
 */
export function buildExportFilename(
  width: number,
  height: number,
  zoomExp: FloatExp,
  format: ImageExportFormat,
): string {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  const zoomStr = formatZoomForFilename(zoomExp).replace(/[^a-zA-Z0-9.+-]/g, '');
  return `apeiron-${w}x${h}-z${zoomStr}.${format}`;
}

/**
 * Builds a deterministic, filesystem-safe `.kfr` export filename from zoom depth.
 * Examples:
 * - `apeiron-z1.50.kfr`
 * - `apeiron-z1e-42.kfr`
 */
export function buildKfrExportFilename(zoomExp: FloatExp): string {
  const zoomStr = formatZoomForFilename(zoomExp).replace(/[^a-zA-Z0-9.+-]/g, '');
  return `apeiron-z${zoomStr}.kfr`;
}

/**
 * Triggers a browser file download for the encoded Blob and revokes the object URL afterwards.
 */
export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, REVOKE_DELAY_MS);
  }
}

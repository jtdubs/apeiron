import { viewportStore } from '../ui/stores/viewportStore';
import { promoteRenderModeForDeepZoom } from '../ui/stores/renderModeHelper';
import { isLikelyKfrText, parseKfr } from './kfrFormat';
import {
  APEIRON_PNG_METADATA_KEYWORD,
  decodeApeironPngMetadata,
  extractPngTextChunk,
  isPngSignature,
} from './pngMetadata';
import { applySerializedState } from './urlSync';

export type SceneImportResult =
  | {
      readonly ok: true;
      readonly kind: 'png' | 'kfr';
      readonly message: string;
      readonly warning?: string;
    }
  | { readonly ok: false; readonly message: string };

const textDecoder = new TextDecoder('utf-8');

async function readFileBytes(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === 'function') {
    return new Uint8Array(await file.arrayBuffer());
  }
  if (typeof FileReader !== 'undefined') {
    return new Promise<Uint8Array>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (reader.result && typeof reader.result !== 'string') {
          resolve(new Uint8Array(reader.result));
        } else {
          reject(new Error('Failed to read file as ArrayBuffer'));
        }
      };
      reader.onerror = () => reject(reader.error ?? new Error('Failed to read file'));
      reader.readAsArrayBuffer(file);
    });
  }
  return new Uint8Array(await new Response(file).arrayBuffer());
}

function applyKfrText(text: string, sourceName?: string): SceneImportResult {
  const parsed = parseKfr(text);
  if (!parsed.ok) {
    return { ok: false, message: parsed.error };
  }

  viewportStore
    .getState()
    .setAnchorsAndDeltas(
      parsed.anchorZr,
      parsed.anchorZi,
      parsed.anchorCr,
      parsed.anchorCi,
      parsed.deltaZr,
      parsed.deltaZi,
      parsed.deltaCr,
      parsed.deltaCi,
      parsed.zoomExp,
      parsed.sliceAngle,
      parsed.exponent,
      0,
      'planar',
    );
  promoteRenderModeForDeepZoom(parsed.zoomExp, 'planar');
  viewportStore.getState().recordNavigationSnapshot();

  const label = sourceName?.trim() ? sourceName.trim() : parsed.isJulia ? 'Julia .kfr' : '.kfr';

  return {
    ok: true,
    kind: 'kfr',
    message: `Loaded ${label} location`,
    ...(parsed.warning !== undefined ? { warning: parsed.warning } : {}),
  };
}

/**
 * Imports an Apeiron PNG (with embedded `apeiron:state` `iTXt` metadata) or a
 * Kalles Fraktaler `.kfr` parameter file into the active viewport/render stores.
 *
 * Invalid or unsupported files return `{ ok: false, message }` without mutating
 * any store state. Successful imports record a navigation history snapshot.
 */
export async function importSceneFromFile(file: File): Promise<SceneImportResult> {
  let bytes: Uint8Array;
  try {
    bytes = await readFileBytes(file);
  } catch {
    return { ok: false, message: 'Failed to read file.' };
  }

  const lowerName = file.name.toLowerCase();
  const mime = file.type.toLowerCase();

  const isPng = lowerName.endsWith('.png') || mime === 'image/png' || isPngSignature(bytes);
  if (isPng) {
    const rawMetadata = extractPngTextChunk(bytes, APEIRON_PNG_METADATA_KEYWORD);
    if (rawMetadata === null) {
      return {
        ok: false,
        message: 'No Apeiron scene metadata found in PNG.',
      };
    }

    const decoded = decodeApeironPngMetadata(rawMetadata);
    if (!decoded) {
      return {
        ok: false,
        message: 'Invalid or unsupported Apeiron metadata in PNG.',
      };
    }

    if (!applySerializedState(decoded)) {
      return {
        ok: false,
        message: 'Invalid Apeiron scene metadata in PNG.',
      };
    }

    viewportStore.getState().recordNavigationSnapshot();
    const label = file.name.trim()
      ? `Loaded scene from ${file.name.trim()}`
      : 'Loaded scene from PNG';
    return {
      ok: true,
      kind: 'png',
      message: label,
    };
  }

  const isKfr = lowerName.endsWith('.kfr') || mime === 'text/plain';
  if (isKfr) {
    const text = textDecoder.decode(bytes);
    return applyKfrText(text, file.name);
  }

  return {
    ok: false,
    message: 'Unsupported file type. Drop an Apeiron PNG or .kfr file.',
  };
}

/**
 * Attempts to import pasted clipboard text as a Kalles Fraktaler `.kfr` location.
 *
 * Returns `null` when `text` does not look like `.kfr` content so unrelated
 * clipboard pastes are silently ignored without showing an error toast.
 */
export function importSceneFromText(text: string): SceneImportResult | null {
  if (!isLikelyKfrText(text)) {
    return null;
  }
  return applyKfrText(text);
}

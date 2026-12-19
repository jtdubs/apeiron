import { isValidSerializedState, type SerializedState } from './urlSync';

export const APEIRON_PNG_METADATA_KEYWORD = 'apeiron:state';
export const APEIRON_PNG_METADATA_VERSION = 1;

export interface ApeironPngMetadataEnvelope {
  version: typeof APEIRON_PNG_METADATA_VERSION;
  app: 'apeiron';
  state: SerializedState;
}

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ITXT_TYPE = new Uint8Array([0x69, 0x54, 0x58, 0x74]); // "iTXt"

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8');

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

/**
 * Computes the standard IEEE 802.3 CRC-32 checksum used by PNG chunks.
 */
export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Checks whether `bytes` begins with the 8-byte PNG file signature.
 */
export function isPngSignature(bytes: Uint8Array): boolean {
  if (bytes.length < PNG_SIGNATURE.length) return false;
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

interface PngChunkSpan {
  type: string;
  chunkStart: number;
  dataStart: number;
  dataLength: number;
  chunkEnd: number;
}

function walkPngChunks(bytes: Uint8Array): PngChunkSpan[] | null {
  if (!isPngSignature(bytes)) return null;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks: PngChunkSpan[] = [];
  let offset = PNG_SIGNATURE.length;

  while (offset < bytes.length) {
    // Every PNG chunk has at least 4 (length) + 4 (type) + 4 (crc) = 12 bytes.
    if (bytes.length - offset < 12) return null;

    const dataLength = view.getUint32(offset, false);
    if (dataLength > bytes.length - offset - 12) return null;

    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7],
    );
    const dataStart = offset + 8;
    const chunkEnd = dataStart + dataLength + 4;

    chunks.push({
      type,
      chunkStart: offset,
      dataStart,
      dataLength,
      chunkEnd,
    });

    offset = chunkEnd;
    if (type === 'IEND') break;
  }

  return chunks;
}

/**
 * Inserts an uncompressed UTF-8 `iTXt` chunk (`keyword\0\0\0\0\0<utf8 text>`)
 * immediately before the PNG `IEND` chunk, computing a valid CRC-32 over
 * `type + data`.
 */
export function injectPngTextChunk(
  pngBytes: Uint8Array,
  keyword: string,
  text: string,
): Uint8Array<ArrayBuffer> {
  const chunks = walkPngChunks(pngBytes);
  if (!chunks) {
    throw new Error('Cannot inject PNG metadata: invalid or truncated PNG byte stream');
  }

  const iendChunk = chunks.find((c) => c.type === 'IEND');
  if (!iendChunk) {
    throw new Error('Cannot inject PNG metadata: PNG stream is missing an IEND chunk');
  }

  const keywordBytes = textEncoder.encode(keyword);
  if (keywordBytes.length < 1 || keywordBytes.length > 79 || keywordBytes.includes(0)) {
    throw new RangeError(`Invalid PNG iTXt keyword: "${keyword}"`);
  }

  const textBytes = textEncoder.encode(text);
  // iTXt payload: keyword + NUL + compressionFlag(0) + compressionMethod(0) + langTag("") + NUL + translatedKeyword("") + NUL + utf8Text
  const dataLength = keywordBytes.length + 5 + textBytes.length;
  const chunkTotalLength = 4 + 4 + dataLength + 4;

  const chunk = new Uint8Array(chunkTotalLength);
  const chunkView = new DataView(chunk.buffer);
  chunkView.setUint32(0, dataLength, false);
  chunk.set(ITXT_TYPE, 4);

  let pos = 8;
  chunk.set(keywordBytes, pos);
  pos += keywordBytes.length;
  chunk[pos++] = 0; // keyword NUL separator
  chunk[pos++] = 0; // compression flag = 0 (uncompressed)
  chunk[pos++] = 0; // compression method = 0
  chunk[pos++] = 0; // empty language tag NUL terminator
  chunk[pos++] = 0; // empty translated keyword NUL terminator
  chunk.set(textBytes, pos);
  pos += textBytes.length;

  const checksum = crc32(chunk.subarray(4, 8 + dataLength));
  chunkView.setUint32(pos, checksum, false);

  const output = new Uint8Array(new ArrayBuffer(pngBytes.length + chunk.length));
  output.set(pngBytes.subarray(0, iendChunk.chunkStart), 0);
  output.set(chunk, iendChunk.chunkStart);
  output.set(pngBytes.subarray(iendChunk.chunkStart), iendChunk.chunkStart + chunk.length);
  return output;
}

/**
 * Extracts the text payload of the first matching uncompressed UTF-8 `iTXt`
 * or `tEXt` chunk with the given `keyword`. Returns `null` for non-PNGs,
 * truncated streams, or when no matching chunk is present.
 */
export function extractPngTextChunk(pngBytes: Uint8Array, keyword: string): string | null {
  const chunks = walkPngChunks(pngBytes);
  if (!chunks) return null;

  for (const chunk of chunks) {
    if (chunk.type !== 'iTXt' && chunk.type !== 'tEXt') continue;

    const data = pngBytes.subarray(chunk.dataStart, chunk.dataStart + chunk.dataLength);
    const nulIdx = data.indexOf(0);
    if (nulIdx <= 0) continue;

    const chunkKeyword = textDecoder.decode(data.subarray(0, nulIdx));
    if (chunkKeyword !== keyword) continue;

    if (chunk.type === 'tEXt') {
      return textDecoder.decode(data.subarray(nulIdx + 1));
    }

    // iTXt: keyword \0 compressionFlag compressionMethod languageTag \0 translatedKeyword \0 text
    if (nulIdx + 5 > data.length) continue;
    const compressionFlag = data[nulIdx + 1];
    if (compressionFlag !== 0) continue;

    const langNulIdx = data.indexOf(0, nulIdx + 3);
    if (langNulIdx === -1) continue;

    const transNulIdx = data.indexOf(0, langNulIdx + 1);
    if (transNulIdx === -1) continue;

    return textDecoder.decode(data.subarray(transNulIdx + 1));
  }

  return null;
}

/**
 * Wraps a `SerializedState` in the versioned Apeiron PNG metadata JSON envelope.
 */
export function encodeApeironPngMetadata(state: SerializedState): string {
  const envelope: ApeironPngMetadataEnvelope = {
    version: APEIRON_PNG_METADATA_VERSION,
    app: 'apeiron',
    state,
  };
  return JSON.stringify(envelope);
}

/**
 * Parses and validates an Apeiron PNG metadata JSON envelope, returning the
 * inner `SerializedState` or `null` if malformed or unsupported.
 */
export function decodeApeironPngMetadata(json: string): SerializedState | null {
  try {
    const parsed: unknown = JSON.parse(json);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    const record = parsed as Record<string, unknown>;
    if (record.version !== APEIRON_PNG_METADATA_VERSION) return null;
    if (record.app !== 'apeiron') return null;
    if (!isValidSerializedState(record.state)) return null;
    return record.state;
  } catch {
    return null;
  }
}

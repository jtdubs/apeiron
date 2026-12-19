import { describe, it, expect } from 'vitest';
import {
  APEIRON_PNG_METADATA_KEYWORD,
  APEIRON_PNG_METADATA_VERSION,
  crc32,
  decodeApeironPngMetadata,
  encodeApeironPngMetadata,
  extractPngTextChunk,
  injectPngTextChunk,
  isPngSignature,
} from '../pngMetadata';
import type { SerializedState } from '../urlSync';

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

function concatBytes(...arrays: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = arrays.reduce((acc, a) => acc + a.length, 0);
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

/**
 * Builds a minimal, structurally valid 1x1 RGBA PNG byte stream (IHDR + IDAT + IEND).
 */
function buildMinimalPng(extraChunksBeforeIend: Uint8Array[] = []): Uint8Array<ArrayBuffer> {
  // IHDR: 1x1, bit depth 8, color type 6 (RGBA), compression 0, filter 0, interlace 0
  const ihdrData = new Uint8Array([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
  // Minimal zlib stream for 1x1 RGBA pixel (filter byte 0 + 4 zero bytes)
  const idatData = new Uint8Array([
    0x78, 0x9c, 0x63, 0x60, 0x60, 0x60, 0x60, 0x00, 0x00, 0x00, 0x05, 0x00, 0x01,
  ]);
  return concatBytes(
    PNG_SIG,
    makeChunk('IHDR', ihdrData),
    makeChunk('IDAT', idatData),
    ...extraChunksBeforeIend,
    makeChunk('IEND', new Uint8Array(0)),
  );
}

function makeSampleState(overrides?: Partial<SerializedState['v']>): SerializedState {
  return {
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
      ...overrides,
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
      cp: 0.42,
      la: 45,
      le: 45,
      d: 1,
      s: 32,
      hs: 0.1,
      a: 0.2,
      cs: 'oklch',
      ao: 0.35,
      rim: 0.25,
    },
  };
}

describe('pngMetadata', () => {
  describe('crc32', () => {
    it('matches standard IEEE 802.3 test vector ("123456789") and PNG IEND chunk CRC', () => {
      const checkVec = new TextEncoder().encode('123456789');
      expect(crc32(checkVec)).toBe(0xcbf43926);

      // Standard PNG IEND chunk has empty data; CRC of "IEND" is always 0xAE426082
      const iendType = new TextEncoder().encode('IEND');
      expect(crc32(iendType)).toBe(0xae426082);
    });
  });

  describe('injectPngTextChunk & extractPngTextChunk', () => {
    it('injects a valid uncompressed UTF-8 iTXt chunk immediately before IEND and round-trips it', () => {
      const basePng = buildMinimalPng();
      const payload = '{"hello":"world","unicode":"∞ π ζ"}';

      const injected = injectPngTextChunk(basePng, APEIRON_PNG_METADATA_KEYWORD, payload);
      expect(isPngSignature(injected)).toBe(true);

      // Walk all chunks and verify lengths, CRCs, and ordering (iTXt immediately precedes IEND)
      const view = new DataView(injected.buffer, injected.byteOffset, injected.byteLength);
      const chunkTypes: string[] = [];
      let offset = 8;
      while (offset < injected.length) {
        const len = view.getUint32(offset, false);
        const type = String.fromCharCode(
          injected[offset + 4],
          injected[offset + 5],
          injected[offset + 6],
          injected[offset + 7],
        );
        const storedCrc = view.getUint32(offset + 8 + len, false);
        const computedCrc = crc32(injected.subarray(offset + 4, offset + 8 + len));
        expect(storedCrc).toBe(computedCrc);
        chunkTypes.push(type);
        offset += 12 + len;
      }
      expect(offset).toBe(injected.length);
      expect(chunkTypes).toEqual(['IHDR', 'IDAT', 'iTXt', 'IEND']);

      expect(extractPngTextChunk(injected, APEIRON_PNG_METADATA_KEYWORD)).toBe(payload);
      expect(extractPngTextChunk(injected, 'other:keyword')).toBeNull();
    });

    it('reads legacy/external tEXt chunks as a fallback', () => {
      const enc = new TextEncoder();
      const textPayload = concatBytes(
        enc.encode(APEIRON_PNG_METADATA_KEYWORD),
        new Uint8Array([0]),
        enc.encode('{"legacy":"tEXt"}'),
      );
      const pngWithText = buildMinimalPng([makeChunk('tEXt', textPayload)]);
      expect(extractPngTextChunk(pngWithText, APEIRON_PNG_METADATA_KEYWORD)).toBe(
        '{"legacy":"tEXt"}',
      );
    });

    it('skips compressed iTXt chunks cleanly and returns null when missing', () => {
      const enc = new TextEncoder();
      const compressedPayload = concatBytes(
        enc.encode(APEIRON_PNG_METADATA_KEYWORD),
        new Uint8Array([0, 1, 0, 0, 0]), // compressionFlag = 1
        enc.encode('compressed-data'),
      );
      const png = buildMinimalPng([makeChunk('iTXt', compressedPayload)]);
      expect(extractPngTextChunk(png, APEIRON_PNG_METADATA_KEYWORD)).toBeNull();
      expect(extractPngTextChunk(buildMinimalPng(), APEIRON_PNG_METADATA_KEYWORD)).toBeNull();
    });

    it('rejects non-PNG, truncated, and out-of-bounds chunk length streams safely', () => {
      const notPng = new TextEncoder().encode('RIFF....WEBP');
      expect(isPngSignature(notPng)).toBe(false);
      expect(extractPngTextChunk(notPng, APEIRON_PNG_METADATA_KEYWORD)).toBeNull();
      expect(() => injectPngTextChunk(notPng, APEIRON_PNG_METADATA_KEYWORD, '{}')).toThrow();

      // Truncated PNG (cut in the middle of IEND)
      const valid = buildMinimalPng();
      const truncated = valid.subarray(0, valid.length - 5);
      expect(extractPngTextChunk(truncated, APEIRON_PNG_METADATA_KEYWORD)).toBeNull();
      expect(() => injectPngTextChunk(truncated, APEIRON_PNG_METADATA_KEYWORD, '{}')).toThrow();

      // Malicious chunk declaring 0xFFFFFFFF length
      const malicious = new Uint8Array(20);
      malicious.set(PNG_SIG, 0);
      new DataView(malicious.buffer).setUint32(8, 0xffffffff, false);
      malicious.set(new TextEncoder().encode('iTXt'), 12);
      expect(extractPngTextChunk(malicious, APEIRON_PNG_METADATA_KEYWORD)).toBeNull();
      expect(() => injectPngTextChunk(malicious, APEIRON_PNG_METADATA_KEYWORD, '{}')).toThrow();
    });
  });

  describe('encodeApeironPngMetadata & decodeApeironPngMetadata', () => {
    it('round-trips a 500-digit deep-zoom scene with roll, expmap, and custom palette through PNG iTXt', () => {
      const digits500 = '1234567890'.repeat(50);
      const deepCr = `-0.${digits500}`;
      const deepCi = `0.${digits500}`;
      const state: SerializedState = {
        ...makeSampleState({
          acr: deepCr,
          aci: deepCi,
          z: 0,
          ze: [1.25, -1660],
          rl: 1.0471975511965976,
          pm: 'expmap',
        }),
        r: {
          ...makeSampleState().r!,
          pn: 'custom',
          pa: [0.5, 0.4, 0.3],
          pb: [0.2, 0.3, 0.4],
          pc: [1, 1, 1],
          pd: [0.1, 0.2, 0.3],
        },
      };

      const encoded = encodeApeironPngMetadata(state);
      const parsedEnvelope = JSON.parse(encoded);
      expect(parsedEnvelope.version).toBe(APEIRON_PNG_METADATA_VERSION);
      expect(parsedEnvelope.app).toBe('apeiron');

      const png = injectPngTextChunk(buildMinimalPng(), APEIRON_PNG_METADATA_KEYWORD, encoded);
      const extracted = extractPngTextChunk(png, APEIRON_PNG_METADATA_KEYWORD);
      expect(extracted).toBe(encoded);

      const decoded = decodeApeironPngMetadata(extracted!);
      expect(decoded).toEqual(state);
      expect(decoded?.v.acr).toBe(deepCr);
      expect(decoded?.v.acr.length).toBe(503);
      expect(decoded?.v.aci).toBe(deepCi);
      expect(decoded?.v.rl).toBeCloseTo(1.0471975511965976, 12);
      expect(decoded?.v.pm).toBe('expmap');
    });

    it('rejects corrupt JSON, wrong app, unsupported version, and invalid state shapes', () => {
      const validState = makeSampleState();

      expect(decodeApeironPngMetadata('{not-json')).toBeNull();
      expect(decodeApeironPngMetadata('null')).toBeNull();
      expect(decodeApeironPngMetadata('[]')).toBeNull();
      expect(
        decodeApeironPngMetadata(JSON.stringify({ version: 2, app: 'apeiron', state: validState })),
      ).toBeNull();
      expect(
        decodeApeironPngMetadata(
          JSON.stringify({ version: 1, app: 'other-app', state: validState }),
        ),
      ).toBeNull();
      expect(
        decodeApeironPngMetadata(
          JSON.stringify({
            version: 1,
            app: 'apeiron',
            state: { v: { ...validState.v, acr: '' } },
          }),
        ),
      ).toBeNull();
      expect(
        decodeApeironPngMetadata(
          JSON.stringify({
            version: 1,
            app: 'apeiron',
            state: { v: { ...validState.v, ze: ['bad', 0] } },
          }),
        ),
      ).toBeNull();
    });
  });
});

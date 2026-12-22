import {
  FLOAT_EXP_ZERO,
  floatExpAdd,
  floatExpCompare,
  floatExpMul,
  floatExpMulScalar,
  normalizeFloatExp,
  type FloatExp,
} from '../../util/floatExp';

export const DEFAULT_ORBIT_CACHE_MAX_ENTRIES = 32;
export const DEFAULT_ORBIT_CACHE_MAX_BYTES = 64 * 1024 * 1024; // 64 MiB

const MIN_ASPECT = 1 / 1024;
const DECIMAL_ANCHOR_RE = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/;

export interface OrbitCacheOptions {
  maxEntries?: number;
  maxBytes?: number;
}

export interface OrbitCacheLookup {
  anchorCr: string;
  anchorCi: string;
  anchorZr: string;
  anchorZi: string;
  zoomExp: FloatExp;
  maxIter: number;
  isJulia: boolean;
  isExpmap?: boolean;
  aspect: number;
}

export interface CachedOrbitPayload {
  refOffsetX: FloatExp;
  refOffsetY: FloatExp;
  primaryOrbit: Uint32Array;
  primaryLen: number;
  primaryBla: Uint32Array;
  primaryBlaOffsets: Uint32Array;
  criticalOrbit: Uint32Array;
  criticalLen: number;
  criticalBla: Uint32Array;
  criticalBlaOffsets: Uint32Array;
  primaryCycleStart: number;
  primaryCyclePeriod: number;
  primaryTrapRSqM: number;
  primaryTrapRSqExp: number;
  primaryTrapDcSqM: number;
  primaryTrapDcSqExp: number;
  criticalCycleStart: number;
  criticalCyclePeriod: number;
  primaryCycleBlaOffset: number;
  primaryCycleBlaLevels: number;
  criticalCycleBlaOffset: number;
  criticalCycleBlaLevels: number;
  blaMaxDcM: number;
  blaMaxDcExp: number;
  escapedIter: number;
  escaped: boolean;
}

export interface OrbitCacheInsert extends CachedOrbitPayload {
  anchorCr: string;
  anchorCi: string;
  anchorZr: string;
  anchorZi: string;
  zoomExp: FloatExp;
  maxIter: number;
  isJulia: boolean;
  isExpmap?: boolean;
  aspect: number;
}

interface StoredOrbitEntry {
  anchorKey: string;
  isJulia: boolean;
  isExpmap: boolean;
  fracLimbs: number;
  maxIter: number;
  maxDc: FloatExp;
  byteLength: number;
  payload: CachedOrbitPayload;
}

/**
 * Canonicalize an arbitrary-precision decimal anchor string for cache keying:
 * - Trim whitespace
 * - Strip leading `+`
 * - Trim leading integer zeros (keeping a single `0`)
 * - Trim trailing fractional zeros (and trailing `.` if no fractional digits remain)
 * - Normalize `-0` / `-0.0` to `0`
 * - Preserve scientific notation in canonical lowercase `e<int>` form (omitting `e0`)
 */
export function normalizeDecimalAnchor(s: string): string {
  const trimmed = s.trim();
  const match = DECIMAL_ANCHOR_RE.exec(trimmed);
  if (!match) {
    return trimmed;
  }

  const sign = match[1] === '-' ? '-' : '';
  const rawInt = match[2] ?? '0';
  const rawFrac = match[3] ?? match[4] ?? '';
  const rawExp = match[5];

  const intPart = rawInt.replace(/^0+/, '') || '0';
  const fracPart = rawFrac.replace(/0+$/, '');

  if (intPart === '0' && fracPart === '') {
    return '0';
  }

  const mantissa = fracPart.length > 0 ? `${sign}${intPart}.${fracPart}` : `${sign}${intPart}`;
  if (rawExp === undefined) {
    return mantissa;
  }

  const expVal = Number.parseInt(rawExp, 10);
  if (!Number.isFinite(expVal) || expVal === 0) {
    return mantissa;
  }
  return `${mantissa}e${expVal}`;
}

/**
 * Compute the number of 32-bit fractional limbs required for a given zoom scale.
 * Matches `rust-math/src/fixed.rs::frac_limbs_for_zoom` exactly.
 */
export function fracLimbsForZoom(zoom: FloatExp): number {
  const negLog2 =
    zoom.mantissa === 0 ? 64 : Math.max(0, -(Math.log2(Math.abs(zoom.mantissa)) + zoom.exp));
  const bits = Math.ceil(negLog2) + 64;
  return Math.max(2, Math.ceil(bits / 32));
}

function floatExpAbs(fe: FloatExp): FloatExp {
  if (fe.mantissa === 0) return FLOAT_EXP_ZERO;
  return normalizeFloatExp(Math.abs(fe.mantissa), fe.exp);
}

/**
 * Compute `sqrt(a^2 + b^2)` for non-negative normalized `FloatExp` values without `f64` underflow.
 */
function floatExpHypotNonNeg(a: FloatExp, b: FloatExp): FloatExp {
  if (a.mantissa === 0) return b;
  if (b.mantissa === 0) return a;
  const hi = a.exp >= b.exp ? a : b;
  const lo = a.exp >= b.exp ? b : a;
  const diff = hi.exp - lo.exp;
  if (diff > 54) {
    return hi;
  }
  const scaledLo = lo.mantissa * Math.pow(2, -diff);
  return normalizeFloatExp(Math.hypot(hi.mantissa, scaledLo), hi.exp);
}

/**
 * Compute the conservative, rotation-safe maximum `|dc|` across the viewport relative to an
 * offset reference: `|ref_offset| + hypot(aspect * zoom, zoom)`.
 * Matches `rust-math/src/orbit.rs::compute_max_dc_for_offset` in extended-exponent `FloatExp`
 * arithmetic so ultra-deep zooms (`1e-1000+`) never underflow `f64`.
 */
export function computeMaxDcForOffset(
  zoom: FloatExp,
  aspect: number,
  refOffsetX: FloatExp,
  refOffsetY: FloatExp,
): FloatExp {
  const safeAspect = Math.max(aspect, MIN_ASPECT);
  const absZoom = floatExpAbs(zoom);
  const halfW = floatExpMulScalar(absZoom, safeAspect);
  const halfH = absZoom;
  const cornerRadius = floatExpHypotNonNeg(halfW, halfH);
  const offsetDist = floatExpHypotNonNeg(floatExpAbs(refOffsetX), floatExpAbs(refOffsetY));
  return floatExpAdd(offsetDist, cornerRadius);
}

/**
 * Compute the maximum `|dc|` across an Exponential Map (log-polar) strip:
 * `|zoom| * exp(PI * aspect)`.
 * Matches `rust-math/src/orbit.rs::compute_max_dc_expmap` using `exp2` decomposition so
 * ultra-deep zooms (`1e-1000+`) and wide aspects never overflow or underflow `f64`.
 */
export function computeMaxDcExpmap(zoom: FloatExp, aspect: number): FloatExp {
  const absZoom = floatExpAbs(zoom);
  if (absZoom.mantissa === 0) return FLOAT_EXP_ZERO;
  const safeAspect = Number.isFinite(aspect) ? Math.max(aspect, MIN_ASPECT) : 1.0;
  const uNat = Math.PI * safeAspect;
  const log2Val = uNat * Math.LOG2E;
  const intPart = Math.floor(log2Val);
  const fracPart = log2Val - intPart;
  const expU = normalizeFloatExp(Math.pow(2, fracPart), intPart);
  return floatExpMul(absZoom, expU);
}

function buildAnchorKey(
  isJulia: boolean,
  isExpmap: boolean,
  anchorCr: string,
  anchorCi: string,
  anchorZr: string,
  anchorZi: string,
): string {
  const mode = isJulia ? 'J' : 'M';
  const proj = isExpmap ? 'E' : 'P';
  return `${mode}|${proj}|${normalizeDecimalAnchor(anchorCr)}|${normalizeDecimalAnchor(anchorCi)}|${normalizeDecimalAnchor(anchorZr)}|${normalizeDecimalAnchor(anchorZi)}`;
}

function clonePayload(payload: CachedOrbitPayload): CachedOrbitPayload {
  return {
    refOffsetX: { mantissa: payload.refOffsetX.mantissa, exp: payload.refOffsetX.exp },
    refOffsetY: { mantissa: payload.refOffsetY.mantissa, exp: payload.refOffsetY.exp },
    primaryOrbit: payload.primaryOrbit.slice(),
    primaryLen: payload.primaryLen,
    primaryBla: payload.primaryBla.slice(),
    primaryBlaOffsets: payload.primaryBlaOffsets.slice(),
    criticalOrbit: payload.criticalOrbit.slice(),
    criticalLen: payload.criticalLen,
    criticalBla: payload.criticalBla.slice(),
    criticalBlaOffsets: payload.criticalBlaOffsets.slice(),
    primaryCycleStart: payload.primaryCycleStart,
    primaryCyclePeriod: payload.primaryCyclePeriod,
    primaryTrapRSqM: payload.primaryTrapRSqM,
    primaryTrapRSqExp: payload.primaryTrapRSqExp,
    primaryTrapDcSqM: payload.primaryTrapDcSqM,
    primaryTrapDcSqExp: payload.primaryTrapDcSqExp,
    criticalCycleStart: payload.criticalCycleStart,
    criticalCyclePeriod: payload.criticalCyclePeriod,
    primaryCycleBlaOffset: payload.primaryCycleBlaOffset,
    primaryCycleBlaLevels: payload.primaryCycleBlaLevels,
    criticalCycleBlaOffset: payload.criticalCycleBlaOffset,
    criticalCycleBlaLevels: payload.criticalCycleBlaLevels,
    blaMaxDcM: payload.blaMaxDcM,
    blaMaxDcExp: payload.blaMaxDcExp,
    escapedIter: payload.escapedIter,
    escaped: payload.escaped,
  };
}

function computePayloadByteLength(payload: CachedOrbitPayload): number {
  return (
    payload.primaryOrbit.byteLength +
    payload.primaryBla.byteLength +
    payload.primaryBlaOffsets.byteLength +
    payload.criticalOrbit.byteLength +
    payload.criticalBla.byteLength +
    payload.criticalBlaOffsets.byteLength
  );
}

function isEntryCompatible(
  entry: StoredOrbitEntry,
  req: OrbitCacheLookup,
  reqFracLimbs: number,
  halfW: FloatExp,
  halfH: FloatExp,
): boolean {
  const p = entry.payload;

  // 1. Precision: never serve a precision-truncated orbit to a deeper zoom.
  if (entry.fracLimbs < reqFracLimbs) {
    return false;
  }

  // 2. Primary maxIter compatibility.
  if (entry.maxIter < req.maxIter && !p.escaped && p.primaryCyclePeriod === 0) {
    return false;
  }

  // 3. Julia critical orbit truncation guard.
  if (
    req.isJulia &&
    entry.maxIter < req.maxIter &&
    p.criticalLen >= entry.maxIter &&
    p.criticalCyclePeriod === 0
  ) {
    return false;
  }

  const isExpmap = Boolean(req.isExpmap);

  // 4. Smart refOffset must still lie within the requested viewport (or be pole-locked in Exp Map).
  if (isExpmap) {
    if (p.refOffsetX.mantissa !== 0 || p.refOffsetY.mantissa !== 0) {
      return false;
    }
  } else if (
    floatExpCompare(floatExpAbs(p.refOffsetX), halfW) > 0 ||
    floatExpCompare(floatExpAbs(p.refOffsetY), halfH) > 0
  ) {
    return false;
  }

  // 5. Mandelbrot conservative BLA radius check.
  if (!req.isJulia) {
    const reqMaxDc = isExpmap
      ? computeMaxDcExpmap(req.zoomExp, req.aspect)
      : computeMaxDcForOffset(req.zoomExp, req.aspect, p.refOffsetX, p.refOffsetY);
    if (floatExpCompare(reqMaxDc, entry.maxDc) > 0) {
      return false;
    }
  }

  return true;
}

/**
 * Pure, DOM-free, byte-budgeted LRU cache for computed deep-zoom reference orbits and BLA tables.
 *
 * Keyed by `(isJulia, normCr, normCi, normZr, normZi, fracLimbs)` so zooming in to higher
 * precision does not overwrite shallower entries needed for zoom-out revisits. Always clones
 * `Uint32Array` buffers on both `put()` and `get()` so cached `ArrayBuffer`s are never detached
 * by `postMessage(..., transferables)`.
 */
export class OrbitLruCache {
  private readonly _maxEntries: number;
  private readonly _maxBytes: number;
  private readonly entries = new Map<string, StoredOrbitEntry>();
  private totalBytes = 0;

  constructor(options?: OrbitCacheOptions) {
    this._maxEntries = Math.max(
      0,
      Math.floor(options?.maxEntries ?? DEFAULT_ORBIT_CACHE_MAX_ENTRIES),
    );
    this._maxBytes = Math.max(0, Math.floor(options?.maxBytes ?? DEFAULT_ORBIT_CACHE_MAX_BYTES));
  }

  public get size(): number {
    return this.entries.size;
  }

  public get byteLength(): number {
    return this.totalBytes;
  }

  public get maxEntries(): number {
    return this._maxEntries;
  }

  public get maxBytes(): number {
    return this._maxBytes;
  }

  public clear(): void {
    this.entries.clear();
    this.totalBytes = 0;
  }

  public get(req: OrbitCacheLookup): CachedOrbitPayload | null {
    if (this.entries.size === 0) {
      return null;
    }

    const reqFracLimbs = fracLimbsForZoom(req.zoomExp);
    const isExpmap = Boolean(req.isExpmap);
    const anchorKey = buildAnchorKey(
      req.isJulia,
      isExpmap,
      req.anchorCr,
      req.anchorCi,
      req.anchorZr,
      req.anchorZi,
    );
    const safeAspect = Math.max(req.aspect, MIN_ASPECT);
    const absZoom = floatExpAbs(req.zoomExp);
    const halfW = floatExpMulScalar(absZoom, safeAspect);
    const halfH = absZoom;

    // 1. Check exact fracLimbs match first.
    const exactKey = `${anchorKey}|${reqFracLimbs}`;
    const exactEntry = this.entries.get(exactKey);
    if (exactEntry && isEntryCompatible(exactEntry, req, reqFracLimbs, halfW, halfH)) {
      this.promote(exactKey, exactEntry);
      return clonePayload(exactEntry.payload);
    }

    // 2. Scan other entries with the same anchor in MRU-to-LRU order for any compatible
    //    higher-precision entry (`cached.fracLimbs >= reqFracLimbs`).
    const allEntries = Array.from(this.entries.entries());
    for (let i = allEntries.length - 1; i >= 0; i--) {
      const [key, entry] = allEntries[i];
      if (key === exactKey || entry.anchorKey !== anchorKey) {
        continue;
      }
      if (isEntryCompatible(entry, req, reqFracLimbs, halfW, halfH)) {
        this.promote(key, entry);
        return clonePayload(entry.payload);
      }
    }

    return null;
  }

  public put(entry: OrbitCacheInsert): boolean {
    if (this._maxEntries <= 0 || this._maxBytes <= 0) {
      return false;
    }

    const byteLength = computePayloadByteLength(entry);
    if (byteLength > this._maxBytes) {
      // Bypass caching for oversized payloads without evicting useful existing entries.
      return false;
    }

    const fracLimbs = fracLimbsForZoom(entry.zoomExp);
    const isExpmap = Boolean(entry.isExpmap);
    const anchorKey = buildAnchorKey(
      entry.isJulia,
      isExpmap,
      entry.anchorCr,
      entry.anchorCi,
      entry.anchorZr,
      entry.anchorZi,
    );
    const key = `${anchorKey}|${fracLimbs}`;

    const existing = this.entries.get(key);
    if (existing) {
      this.totalBytes -= existing.byteLength;
      this.entries.delete(key);
    }

    while (
      this.entries.size > 0 &&
      (this.entries.size >= this._maxEntries || this.totalBytes + byteLength > this._maxBytes)
    ) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (oldest) {
        this.totalBytes -= oldest.byteLength;
      }
    }

    const maxDc = entry.isJulia
      ? FLOAT_EXP_ZERO
      : isExpmap
        ? computeMaxDcExpmap(entry.zoomExp, entry.aspect)
        : computeMaxDcForOffset(entry.zoomExp, entry.aspect, entry.refOffsetX, entry.refOffsetY);

    const stored: StoredOrbitEntry = {
      anchorKey,
      isJulia: entry.isJulia,
      isExpmap,
      fracLimbs,
      maxIter: entry.maxIter,
      maxDc,
      byteLength,
      payload: clonePayload(entry),
    };

    this.entries.set(key, stored);
    this.totalBytes += byteLength;
    return true;
  }

  private promote(key: string, entry: StoredOrbitEntry): void {
    this.entries.delete(key);
    this.entries.set(key, entry);
  }
}

import {
  type FloatExp,
  floatExpClamp,
  floatExpCompare,
  floatExpDiv,
  floatExpFormat,
  floatExpFromNumber,
  floatExpFromPowerOf10,
  floatExpToNumber,
} from './floatExp';
import {
  DEEP_ZOOM_PERTURB_THRESHOLD,
  MAX_ZOOM_EXP,
  MIN_DEEP_ZOOM_EXP,
  type ProjectionMode,
  calculateMaxIter,
  isDeepZoomLocked,
  isPurePlane,
} from '../ui/stores/viewportStore';

const DECIMAL_ANCHOR_RE = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/;
const INTEGER_RE = /^[+-]?\d+$/;
const KFR_KEY_LINE_RE = /^\s*([A-Za-z][A-Za-z0-9_]*)\s*:/;

const FLOAT_EXP_TWO = floatExpFromNumber(2.0);
const MIN_POWER = 1.0;
const MAX_POWER = 6.0;
const MAX_ABS_DECIMAL_EXP = 1_000_000_000;
const SIGNIFICANT_DIGITS_FOR_F64 = 18;

export interface KfrParseSuccess {
  readonly ok: true;
  readonly anchorZr: string;
  readonly anchorZi: string;
  readonly anchorCr: string;
  readonly anchorCi: string;
  readonly deltaZr: 0;
  readonly deltaZi: 0;
  readonly deltaCr: 0;
  readonly deltaCi: 0;
  readonly zoomExp: FloatExp;
  readonly sliceAngle: number;
  readonly exponent: number;
  readonly roll: 0;
  readonly projectionMode: ProjectionMode;
  readonly isJulia: boolean;
  readonly clamped: boolean;
  readonly warning?: string;
}

export interface KfrParseError {
  readonly ok: false;
  readonly error: string;
}

export type KfrParseResult = KfrParseSuccess | KfrParseError;

export interface KfrViewportInput {
  anchorZr: string;
  anchorZi: string;
  anchorCr: string;
  anchorCi: string;
  deltaZr: number;
  deltaZi: number;
  deltaCr: number;
  deltaCi: number;
  zoomExp: FloatExp;
  sliceAngle: number;
  exponent: number;
  paletteMaxIter?: number;
}

export type KfrExportResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly error: string };

/**
 * Validates an arbitrary-precision decimal anchor string against the same grammar
 * accepted by `OrbitLruCache` and `rust-math`'s `Fixed::from_decimal_str`.
 */
function isValidDecimalAnchor(raw: string): boolean {
  const match = DECIMAL_ANCHOR_RE.exec(raw);
  if (!match) {
    return false;
  }
  const rawExp = match[5];
  if (rawExp !== undefined) {
    const expVal = Number.parseInt(rawExp, 10);
    if (!Number.isSafeInteger(expVal) || Math.abs(expVal) > MAX_ABS_DECIMAL_EXP) {
      return false;
    }
  }
  return true;
}

/**
 * Parses a strictly positive arbitrary-exponent decimal string (plain digits or
 * scientific notation, e.g. 400-digit integer or `"1.5E250"`) directly into a
 * normalized `FloatExp` without passing through `parseFloat` overflow/underflow.
 */
function parsePositiveDecimalToFloatExp(raw: string): FloatExp | null {
  const match = DECIMAL_ANCHOR_RE.exec(raw);
  if (!match) {
    return null;
  }
  if (match[1] === '-') {
    return null;
  }

  const rawInt = match[2] ?? '';
  const rawFrac = match[3] ?? match[4] ?? '';
  const rawExp = match[5];

  let expFromNotation = 0;
  if (rawExp !== undefined) {
    expFromNotation = Number.parseInt(rawExp, 10);
    if (!Number.isSafeInteger(expFromNotation) || Math.abs(expFromNotation) > MAX_ABS_DECIMAL_EXP) {
      return null;
    }
  }

  const digits = rawInt + rawFrac;
  const firstNonZero = digits.search(/[1-9]/);
  if (firstNonZero === -1) {
    return null;
  }

  const sigDigits = digits.slice(firstNonZero, firstNonZero + SIGNIFICANT_DIGITS_FOR_F64);
  const coeffStr = sigDigits.length === 1 ? sigDigits : `${sigDigits[0]}.${sigDigits.slice(1)}`;
  const coeff = Number(coeffStr);
  if (!Number.isFinite(coeff) || coeff <= 0) {
    return null;
  }

  const posExp = rawInt.length - 1 - firstNonZero;
  const totalExp10 = posExp + expFromNotation;
  if (!Number.isSafeInteger(totalExp10) || Math.abs(totalExp10) > MAX_ABS_DECIMAL_EXP) {
    return null;
  }

  const result = floatExpFromPowerOf10(totalExp10, coeff);
  return result.mantissa > 0 ? result : null;
}

function formatKfrZoom(kfrZoom: FloatExp): string {
  // Within normal f64 range (~1e-15 to ~1e15), f64 preserves all 53 bits cleanly.
  if (kfrZoom.exp >= -50 && kfrZoom.exp <= 50) {
    return String(floatExpToNumber(kfrZoom));
  }
  const formatted = floatExpFormat(kfrZoom, 12);
  const [mantissaPart, expPart] = formatted.split('e');
  const trimmedMantissa = mantissaPart.replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
  const normalizedExp = expPart.startsWith('+') ? expPart.slice(1) : expPart;
  return `${trimmedMantissa}E${normalizedExp}`;
}

function resolveExportCoord(anchor: string, delta: number, foldDeltas: boolean): string {
  const trimmed = anchor.trim();
  if (!foldDeltas || delta === 0 || !Number.isFinite(delta)) {
    return trimmed;
  }
  const base = Number(trimmed);
  if (!Number.isFinite(base)) {
    return trimmed;
  }
  return String(base + delta);
}

/**
 * Lightweight detector for clipboard paste handling: returns `true` when `text`
 * contains at least two of the core Kalles Fraktaler keys (`Re`, `Im`, `Zoom`)
 * in line-oriented `Key: Value` format.
 */
export function isLikelyKfrText(text: string): boolean {
  const cleaned = text.startsWith('\uFEFF') ? text.slice(1) : text;
  if (cleaned.trim().length === 0) {
    return false;
  }

  let hasRe = false;
  let hasIm = false;
  let hasZoom = false;

  const lines = cleaned.split(/\r?\n/);
  for (const line of lines) {
    const match = KFR_KEY_LINE_RE.exec(line);
    if (!match) {
      continue;
    }
    const key = match[1].toLowerCase();
    if (key === 're') hasRe = true;
    else if (key === 'im') hasIm = true;
    else if (key === 'zoom') hasZoom = true;

    const count = (hasRe ? 1 : 0) + (hasIm ? 1 : 0) + (hasZoom ? 1 : 0);
    if (count >= 2) {
      return true;
    }
  }

  return false;
}

/**
 * Parses a Kalles Fraktaler `.kfr` parameter file into Apeiron viewport coordinates.
 *
 * Kalles Fraktaler `Zoom` is magnification (`apeironZoom = 2.0 / kfrZoom`), parsed via
 * decimal-string decomposition directly into `FloatExp` to support `1e-1000+` without
 * `f64` overflow or underflow.
 */
export function parseKfr(text: string): KfrParseResult {
  const cleaned = text.startsWith('\uFEFF') ? text.slice(1) : text;
  if (cleaned.trim().length === 0) {
    return { ok: false, error: 'Empty .kfr content.' };
  }

  const fields = new Map<string, string>();
  const lines = cleaned.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (
      line.length === 0 ||
      line.startsWith('#') ||
      line.startsWith(';') ||
      line.startsWith('//')
    ) {
      continue;
    }
    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) {
      continue;
    }
    const key = line.slice(0, colonIdx).trim().toLowerCase();
    const value = line.slice(colonIdx + 1).trim();
    if (key.length > 0) {
      fields.set(key, value);
    }
  }

  // Validate FractalType first so unsupported formulas fail with a clear reason.
  const rawFractalType = fields.get('fractaltype');
  if (rawFractalType !== undefined && rawFractalType.length > 0) {
    if (!INTEGER_RE.test(rawFractalType) || Number.parseInt(rawFractalType, 10) !== 0) {
      return {
        ok: false,
        error: `Unsupported FractalType "${rawFractalType}". Only FractalType: 0 (Mandelbrot/Julia) is supported.`,
      };
    }
  }

  // Validate required fields: Re, Im, Zoom.
  const missing: string[] = [];
  const rawRe = fields.get('re');
  const rawIm = fields.get('im');
  const rawZoom = fields.get('zoom');
  if (!rawRe) missing.push('Re');
  if (!rawIm) missing.push('Im');
  if (!rawZoom) missing.push('Zoom');
  if (missing.length > 0) {
    return {
      ok: false,
      error: `Missing required .kfr field(s): ${missing.join(', ')}.`,
    };
  }

  if (!isValidDecimalAnchor(rawRe!)) {
    return { ok: false, error: `Invalid decimal coordinate for Re: "${rawRe}".` };
  }
  if (!isValidDecimalAnchor(rawIm!)) {
    return { ok: false, error: `Invalid decimal coordinate for Im: "${rawIm}".` };
  }

  const kfrZoom = parsePositiveDecimalToFloatExp(rawZoom!);
  if (!kfrZoom) {
    return {
      ok: false,
      error: `Invalid Zoom value "${rawZoom}". Zoom must be a positive number.`,
    };
  }

  const rawZoomExp = floatExpDiv(FLOAT_EXP_TWO, kfrZoom);
  const zoomExp = floatExpClamp(rawZoomExp, MIN_DEEP_ZOOM_EXP, MAX_ZOOM_EXP);
  const clamped = floatExpCompare(zoomExp, rawZoomExp) !== 0;
  let warning: string | undefined;
  if (clamped) {
    warning =
      floatExpCompare(rawZoomExp, MIN_DEEP_ZOOM_EXP) < 0
        ? 'Zoom depth exceeded Apeiron limit (1e-1000) and was clamped.'
        : 'Zoom scale exceeded Apeiron maximum (5.0) and was clamped.';
  }

  // Validate optional Power.
  let exponent = 2.0;
  const rawPower = fields.get('power');
  if (rawPower !== undefined && rawPower.length > 0) {
    if (!isValidDecimalAnchor(rawPower)) {
      return { ok: false, error: `Invalid Power value "${rawPower}".` };
    }
    const parsedPower = Number(rawPower);
    if (!Number.isFinite(parsedPower) || parsedPower < MIN_POWER || parsedPower > MAX_POWER) {
      return {
        ok: false,
        error: `Unsupported Power "${rawPower}". Power must be between ${MIN_POWER} and ${MAX_POWER}.`,
      };
    }
    exponent = parsedPower;
  }

  if (isDeepZoomLocked(zoomExp) && exponent !== 2.0) {
    return {
      ok: false,
      error: `Unsupported Power "${exponent}" at deep zoom (< 1e-12). Deep zoom only supports Power: 2.`,
    };
  }

  // Validate optional Julia flag.
  let isJulia = false;
  const rawJulia = fields.get('julia');
  if (rawJulia !== undefined && rawJulia.length > 0) {
    if (rawJulia === '1') {
      isJulia = true;
    } else if (rawJulia === '0') {
      isJulia = false;
    } else {
      return {
        ok: false,
        error: `Invalid Julia value "${rawJulia}". Expected 0 (Mandelbrot) or 1 (Julia).`,
      };
    }
  }

  if (isJulia) {
    const rawJuliaReal = fields.get('juliareal');
    const rawJuliaImag = fields.get('juliaimag');
    const missingJulia: string[] = [];
    if (!rawJuliaReal) missingJulia.push('JuliaReal');
    if (!rawJuliaImag) missingJulia.push('JuliaImag');
    if (missingJulia.length > 0) {
      return {
        ok: false,
        error: `Julia .kfr is missing required field(s): ${missingJulia.join(', ')}.`,
      };
    }
    if (!isValidDecimalAnchor(rawJuliaReal!)) {
      return { ok: false, error: `Invalid decimal coordinate for JuliaReal: "${rawJuliaReal}".` };
    }
    if (!isValidDecimalAnchor(rawJuliaImag!)) {
      return { ok: false, error: `Invalid decimal coordinate for JuliaImag: "${rawJuliaImag}".` };
    }

    return {
      ok: true,
      anchorZr: rawRe!,
      anchorZi: rawIm!,
      anchorCr: rawJuliaReal!,
      anchorCi: rawJuliaImag!,
      deltaZr: 0,
      deltaZi: 0,
      deltaCr: 0,
      deltaCi: 0,
      zoomExp,
      sliceAngle: Math.PI / 2,
      exponent,
      roll: 0,
      projectionMode: 'planar',
      isJulia: true,
      clamped,
      ...(warning !== undefined ? { warning } : {}),
    };
  }

  return {
    ok: true,
    anchorZr: '0.0',
    anchorZi: '0.0',
    anchorCr: rawRe!,
    anchorCi: rawIm!,
    deltaZr: 0,
    deltaZi: 0,
    deltaCr: 0,
    deltaCi: 0,
    zoomExp,
    sliceAngle: 0,
    exponent,
    roll: 0,
    projectionMode: 'planar',
    isJulia: false,
    clamped,
    ...(warning !== undefined ? { warning } : {}),
  };
}

/**
 * Serializes a pure Mandelbrot or pure Julia Apeiron viewport state into a
 * Kalles Fraktaler `.kfr` parameter string.
 *
 * Rejects oblique 4D slices (`!isPurePlane(sliceAngle)`). At deep zoom, emits
 * arbitrary-precision `anchor*` strings verbatim without `f64` delta folding so
 * 50+ digit coordinates are never truncated.
 */
export function formatKfr(viewport: KfrViewportInput): KfrExportResult {
  if (!isPurePlane(viewport.sliceAngle)) {
    return {
      ok: false,
      error:
        'Cannot export an oblique 4D slice to .kfr. Switch to the pure Mandelbrot (0°) or Julia (90°) plane first.',
    };
  }

  if (
    !Number.isFinite(viewport.zoomExp.mantissa) ||
    !Number.isFinite(viewport.zoomExp.exp) ||
    viewport.zoomExp.mantissa <= 0
  ) {
    return {
      ok: false,
      error: 'Invalid zoom scale for .kfr export.',
    };
  }

  const isJulia = Math.abs(viewport.sliceAngle - Math.PI / 2) < 1e-4;
  const shouldFoldDeltas =
    !isDeepZoomLocked(viewport.zoomExp) &&
    floatExpCompare(viewport.zoomExp, DEEP_ZOOM_PERTURB_THRESHOLD) >= 0;

  const kfrZoom = floatExpDiv(FLOAT_EXP_TWO, viewport.zoomExp);
  const zoomStr = formatKfrZoom(kfrZoom);
  const iterations = Math.max(
    1,
    Math.round(viewport.paletteMaxIter ?? calculateMaxIter(viewport.zoomExp)),
  );

  const lines: string[] = [];
  if (isJulia) {
    const re = resolveExportCoord(viewport.anchorZr, viewport.deltaZr, shouldFoldDeltas);
    const im = resolveExportCoord(viewport.anchorZi, viewport.deltaZi, shouldFoldDeltas);
    const juliaReal = resolveExportCoord(viewport.anchorCr, viewport.deltaCr, shouldFoldDeltas);
    const juliaImag = resolveExportCoord(viewport.anchorCi, viewport.deltaCi, shouldFoldDeltas);
    lines.push(`Re: ${re}`);
    lines.push(`Im: ${im}`);
    lines.push(`Zoom: ${zoomStr}`);
    lines.push(`Iterations: ${iterations}`);
    lines.push('Julia: 1');
    lines.push(`JuliaReal: ${juliaReal}`);
    lines.push(`JuliaImag: ${juliaImag}`);
  } else {
    const re = resolveExportCoord(viewport.anchorCr, viewport.deltaCr, shouldFoldDeltas);
    const im = resolveExportCoord(viewport.anchorCi, viewport.deltaCi, shouldFoldDeltas);
    lines.push(`Re: ${re}`);
    lines.push(`Im: ${im}`);
    lines.push(`Zoom: ${zoomStr}`);
    lines.push(`Iterations: ${iterations}`);
  }

  if (Number.isFinite(viewport.exponent) && viewport.exponent !== 2.0) {
    lines.push(`Power: ${viewport.exponent}`);
  }

  return {
    ok: true,
    text: `${lines.join('\n')}\n`,
  };
}

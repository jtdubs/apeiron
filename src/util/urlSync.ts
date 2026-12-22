import { viewportStore, type ProjectionMode, type ViewportState } from '../ui/stores/viewportStore';
import { promoteRenderModeForDeepZoom } from '../ui/stores/renderModeHelper';
import {
  renderStore,
  THEMES,
  type ColoringMode,
  type ColorSpace,
  type RenderState,
} from '../ui/stores/renderStore';
import { floatExpFromNumber, normalizeFloatExp } from './floatExp';
import { normalizeRoll } from './projection';

let syncTimeout: number | null = null;
let isInitializing = false;

export type ViewportSerializationSnapshot = Pick<
  ViewportState,
  | 'anchorZr'
  | 'anchorZi'
  | 'anchorCr'
  | 'anchorCi'
  | 'deltaZr'
  | 'deltaZi'
  | 'deltaCr'
  | 'deltaCi'
  | 'panOffsetX'
  | 'panOffsetY'
  | 'zoom'
  | 'zoomExp'
  | 'sliceAngle'
  | 'exponent'
  | 'roll'
  | 'projectionMode'
>;

export type RenderSerializationSnapshot = Pick<
  RenderState,
  | 'paletteName'
  | 'renderMode'
  | 'coloringMode'
  | 'surfaceMode'
  | 'glowFalloff'
  | 'glowScatter'
  | 'contourFrequency'
  | 'contourThickness'
  | 'colorDensity'
  | 'colorPhase'
  | 'lightAzimuth'
  | 'lightElevation'
  | 'diffuse'
  | 'shininess'
  | 'heightScale'
  | 'ambient'
  | 'colorSpace'
  | 'aoStrength'
  | 'rimIntensity'
  | 'paletteA'
  | 'paletteB'
  | 'paletteC'
  | 'paletteD'
>;

// We use short keys to compress the base64 string
export interface SerializedState {
  v: {
    azr: string;
    azi: string;
    acr: string;
    aci: string;
    dzr: number;
    dzi: number;
    dcr: number;
    dci: number;
    z: number;
    ze?: [number, number];
    px?: [number, number];
    py?: [number, number];
    sa: number;
    e: number;
    rl?: number;
    pm?: ProjectionMode;
  };
  r?: {
    pn: string;
    rm: 'auto' | 'f32' | 'ds' | 'perturbation';
    cm: ColoringMode;
    sm: 'off' | '3d-topography' | 'soft-glow' | 'contours';
    gf: number;
    gs: number;
    cf: number;
    ct: number;
    cd: number;
    cp: number;
    la: number;
    le: number;
    d: number;
    s: number;
    hs: number;
    a: number;
    cs?: ColorSpace;
    ao?: number;
    rim?: number;
    pa?: [number, number, number];
    pb?: [number, number, number];
    pc?: [number, number, number];
    pd?: [number, number, number];
  };
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function isNonEmptyString(val: unknown): val is string {
  return typeof val === 'string' && val.trim().length > 0;
}

function isFiniteNumber(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val);
}

function isFiniteVec3(val: unknown): val is [number, number, number] {
  return (
    Array.isArray(val) &&
    val.length === 3 &&
    isFiniteNumber(val[0]) &&
    isFiniteNumber(val[1]) &&
    isFiniteNumber(val[2])
  );
}

const VALID_RENDER_MODES = new Set(['auto', 'f32', 'ds', 'perturbation']);
const VALID_COLORING_MODES = new Set(['iteration', 'stripe', 'banded', 'histogram', 'log-de']);
const VALID_SURFACE_MODES = new Set(['off', '3d-topography', 'soft-glow', 'contours']);

/**
 * Validates that an unknown payload conforms to the required `SerializedState`
 * contract before any store mutation occurs.
 */
export function isValidSerializedState(state: unknown): state is SerializedState {
  if (!isPlainObject(state)) return false;

  const v = state.v;
  if (!isPlainObject(v)) return false;

  if (
    !isNonEmptyString(v.azr) ||
    !isNonEmptyString(v.azi) ||
    !isNonEmptyString(v.acr) ||
    !isNonEmptyString(v.aci)
  ) {
    return false;
  }

  if (
    !isFiniteNumber(v.dzr) ||
    !isFiniteNumber(v.dzi) ||
    !isFiniteNumber(v.dcr) ||
    !isFiniteNumber(v.dci) ||
    !isFiniteNumber(v.z) ||
    !isFiniteNumber(v.sa) ||
    !isFiniteNumber(v.e)
  ) {
    return false;
  }

  if (v.ze !== undefined) {
    if (
      !Array.isArray(v.ze) ||
      v.ze.length !== 2 ||
      !isFiniteNumber(v.ze[0]) ||
      !isFiniteNumber(v.ze[1])
    ) {
      return false;
    }
  }

  if (v.px !== undefined) {
    if (
      !Array.isArray(v.px) ||
      v.px.length !== 2 ||
      !isFiniteNumber(v.px[0]) ||
      !isFiniteNumber(v.px[1])
    ) {
      return false;
    }
  }

  if (v.py !== undefined) {
    if (
      !Array.isArray(v.py) ||
      v.py.length !== 2 ||
      !isFiniteNumber(v.py[0]) ||
      !isFiniteNumber(v.py[1])
    ) {
      return false;
    }
  }

  if (state.r !== undefined && !isPlainObject(state.r)) {
    return false;
  }

  return true;
}

/**
 * Pure serializer converting viewport and render state snapshots into the
 * canonical `SerializedState` shared by URL hash sync and PNG `iTXt` metadata.
 */
export function buildSerializedState(
  v: ViewportSerializationSnapshot,
  r: RenderSerializationSnapshot,
): SerializedState {
  return {
    v: {
      azr: v.anchorZr,
      azi: v.anchorZi,
      acr: v.anchorCr,
      aci: v.anchorCi,
      dzr: v.deltaZr,
      dzi: v.deltaZi,
      dcr: v.deltaCr,
      dci: v.deltaCi,
      z: v.zoom,
      ze: [v.zoomExp.mantissa, v.zoomExp.exp],
      ...(v.panOffsetX.mantissa !== 0 && {
        px: [v.panOffsetX.mantissa, v.panOffsetX.exp] as [number, number],
      }),
      ...(v.panOffsetY.mantissa !== 0 && {
        py: [v.panOffsetY.mantissa, v.panOffsetY.exp] as [number, number],
      }),
      sa: v.sliceAngle,
      e: v.exponent,
      ...(v.roll !== 0 && { rl: v.roll }),
      ...(v.projectionMode !== 'planar' && { pm: v.projectionMode }),
    },
    r: {
      pn: r.paletteName,
      rm: r.renderMode,
      cm: r.coloringMode,
      sm: r.surfaceMode,
      gf: r.glowFalloff,
      gs: r.glowScatter,
      cf: r.contourFrequency,
      ct: r.contourThickness,
      cd: r.colorDensity,
      cp: r.colorPhase,
      la: r.lightAzimuth,
      le: r.lightElevation,
      d: r.diffuse,
      s: r.shininess,
      hs: r.heightScale,
      a: r.ambient,
      cs: r.colorSpace,
      ao: r.aoStrength,
      rim: r.rimIntensity,
      ...(r.paletteName === 'custom' && {
        pa: r.paletteA,
        pb: r.paletteB,
        pc: r.paletteC,
        pd: r.paletteD,
      }),
    },
  };
}

/**
 * Validates and applies a `SerializedState` directly to `viewportStore` and
 * `renderStore`. Does NOT touch `isInitializing`, so callers like PNG drop
 * imports trigger normal debounced URL hash synchronization.
 */
export function applySerializedState(state: SerializedState): boolean {
  if (!isValidSerializedState(state)) {
    return false;
  }

  const parsedZoom = state.v.ze ? normalizeFloatExp(state.v.ze[0], state.v.ze[1]) : state.v.z;
  const parsedZoomExp =
    typeof parsedZoom === 'number' ? floatExpFromNumber(parsedZoom) : parsedZoom;
  const parsedRoll = isFiniteNumber(state.v.rl) ? normalizeRoll(state.v.rl) : 0;
  const parsedProjectionMode: ProjectionMode = state.v.pm === 'expmap' ? 'expmap' : 'planar';
  const parsedPanX = state.v.px ? normalizeFloatExp(state.v.px[0], state.v.px[1]) : undefined;
  const parsedPanY = state.v.py ? normalizeFloatExp(state.v.py[0], state.v.py[1]) : undefined;

  viewportStore
    .getState()
    .setAnchorsAndDeltas(
      state.v.azr,
      state.v.azi,
      state.v.acr,
      state.v.aci,
      state.v.dzr,
      state.v.dzi,
      state.v.dcr,
      state.v.dci,
      parsedZoom,
      state.v.sa,
      state.v.e,
      parsedRoll,
      parsedProjectionMode,
      parsedPanX,
      parsedPanY,
    );

  const hasExplicitRenderMode =
    state.r !== undefined && typeof state.r.rm === 'string' && VALID_RENDER_MODES.has(state.r.rm);
  if (!hasExplicitRenderMode) {
    promoteRenderModeForDeepZoom(parsedZoomExp, parsedProjectionMode);
  }

  if (state.r) {
    const rs = renderStore.getState();
    if (typeof state.r.rm === 'string' && VALID_RENDER_MODES.has(state.r.rm)) {
      rs.setRenderMode(state.r.rm);
    }
    if (typeof state.r.cm === 'string' && VALID_COLORING_MODES.has(state.r.cm)) {
      rs.setColoringMode(state.r.cm);
    }
    if (typeof state.r.sm === 'string' && VALID_SURFACE_MODES.has(state.r.sm)) {
      rs.setSurfaceMode(state.r.sm);
    }
    if (isFiniteNumber(state.r.gf)) rs.setGlowFalloff(state.r.gf);
    if (isFiniteNumber(state.r.gs)) rs.setGlowScatter(state.r.gs);
    if (isFiniteNumber(state.r.cf)) rs.setContourFrequency(state.r.cf);
    if (isFiniteNumber(state.r.ct)) rs.setContourThickness(state.r.ct);
    if (isFiniteNumber(state.r.cd)) rs.setColorDensity(state.r.cd);
    if (isFiniteNumber(state.r.cp)) rs.setColorPhase(state.r.cp);

    if (
      isFiniteNumber(state.r.la) &&
      isFiniteNumber(state.r.le) &&
      isFiniteNumber(state.r.d) &&
      isFiniteNumber(state.r.s) &&
      isFiniteNumber(state.r.hs) &&
      isFiniteNumber(state.r.a)
    ) {
      rs.setLighting(state.r.la, state.r.le, state.r.d, state.r.s, state.r.hs, state.r.a);
    }

    if (state.r.cs === 'srgb' || state.r.cs === 'oklch') {
      rs.setColorSpace(state.r.cs);
    }
    if (isFiniteNumber(state.r.ao)) {
      rs.setAoStrength(state.r.ao);
    }
    if (isFiniteNumber(state.r.rim)) {
      rs.setRimIntensity(state.r.rim);
    }

    if (state.r.pn === 'custom') {
      if (
        isFiniteVec3(state.r.pa) &&
        isFiniteVec3(state.r.pb) &&
        isFiniteVec3(state.r.pc) &&
        isFiniteVec3(state.r.pd)
      ) {
        rs.setPalette(state.r.pa, state.r.pb, state.r.pc, state.r.pd, 'custom');
      }
    } else if (typeof state.r.pn === 'string' && state.r.pn) {
      const theme = THEMES[state.r.pn as keyof typeof THEMES];
      if (theme) {
        rs.setPalette(theme.a, theme.b, theme.c, theme.d, state.r.pn);
      }
    }
  }

  return true;
}

export function serializeState(): string {
  const state = buildSerializedState(viewportStore.getState(), renderStore.getState());
  return btoa(JSON.stringify(state));
}

export function deserializeState(hash: string): boolean {
  try {
    const raw = hash.replace(/^#/, '');
    if (!raw) return false;

    const jsonStr = atob(raw);
    const state = JSON.parse(jsonStr) as SerializedState;

    isInitializing = true;
    try {
      return applySerializedState(state);
    } finally {
      isInitializing = false;
    }
  } catch (e) {
    console.error('Failed to deserialize URL state', e);
    return false;
  }
}

export function initUrlSync() {
  if (typeof window === 'undefined') return;

  // Initial read
  if (window.location.hash) {
    deserializeState(window.location.hash);
  }
  viewportStore.getState().resetHistoryToCurrent();

  // Listen for manual URL hash edits (e.g. pasting a new Apeiron URL and pressing Enter)
  window.addEventListener('hashchange', () => {
    if (isInitializing) return;
    if (syncTimeout !== null) {
      window.clearTimeout(syncTimeout);
      syncTimeout = null;
    }
    if (window.location.hash && deserializeState(window.location.hash)) {
      viewportStore.getState().recordNavigationSnapshot();
    }
  });

  // Set up listeners for subsequent updates
  const syncFunc = () => {
    if (isInitializing) return;

    if (syncTimeout !== null) {
      window.clearTimeout(syncTimeout);
    }

    syncTimeout = window.setTimeout(() => {
      const hash = serializeState();
      window.history.replaceState(null, '', '#' + hash);
    }, 500);
  };

  viewportStore.subscribe(syncFunc);
  renderStore.subscribe(syncFunc);
}

import { viewportStore, type ProjectionMode } from '../ui/stores/viewportStore';
import { renderStore, THEMES, type ColoringMode, type ColorSpace } from '../ui/stores/renderStore';
import { normalizeFloatExp } from './floatExp';
import { normalizeRoll } from './projection';

let syncTimeout: number | null = null;
let isInitializing = false;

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
    sa: number;
    e: number;
    rl?: number;
    pm?: ProjectionMode;
  };
  r: {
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

function isFiniteVec3(val: unknown): val is [number, number, number] {
  return (
    Array.isArray(val) &&
    val.length === 3 &&
    typeof val[0] === 'number' &&
    typeof val[1] === 'number' &&
    typeof val[2] === 'number' &&
    Number.isFinite(val[0]) &&
    Number.isFinite(val[1]) &&
    Number.isFinite(val[2])
  );
}

export function serializeState(): string {
  const v = viewportStore.getState();
  const r = renderStore.getState();

  const state: SerializedState = {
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

  return btoa(JSON.stringify(state));
}

export function deserializeState(hash: string): boolean {
  try {
    const raw = hash.replace(/^#/, '');
    if (!raw) return false;

    const jsonStr = atob(raw);
    const state = JSON.parse(jsonStr) as SerializedState;

    isInitializing = true;

    if (state.v) {
      const parsedZoom =
        Array.isArray(state.v.ze) && state.v.ze.length === 2
          ? normalizeFloatExp(state.v.ze[0], state.v.ze[1])
          : state.v.z;
      const parsedRoll =
        typeof state.v.rl === 'number' && Number.isFinite(state.v.rl)
          ? normalizeRoll(state.v.rl)
          : 0;
      const parsedProjectionMode: ProjectionMode = state.v.pm === 'expmap' ? 'expmap' : 'planar';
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
        );
    }

    if (state.r) {
      const rs = renderStore.getState();
      if (state.r.rm) rs.setRenderMode(state.r.rm as 'auto' | 'f32' | 'ds' | 'perturbation');
      if (state.r.cm) rs.setColoringMode(state.r.cm);
      if (state.r.sm) rs.setSurfaceMode(state.r.sm);
      if (state.r.gf !== undefined) rs.setGlowFalloff(state.r.gf);
      if (state.r.gs !== undefined) rs.setGlowScatter(state.r.gs);
      if (state.r.cf !== undefined) rs.setContourFrequency(state.r.cf);
      if (state.r.ct !== undefined) rs.setContourThickness(state.r.ct);
      if (state.r.cd !== undefined) rs.setColorDensity(state.r.cd);
      if (state.r.cp !== undefined) rs.setColorPhase(state.r.cp);

      if (state.r.la !== undefined) {
        rs.setLighting(state.r.la, state.r.le, state.r.d, state.r.s, state.r.hs, state.r.a);
      }

      if (state.r.cs === 'srgb' || state.r.cs === 'oklch') {
        rs.setColorSpace(state.r.cs);
      }
      if (typeof state.r.ao === 'number' && Number.isFinite(state.r.ao)) {
        rs.setAoStrength(state.r.ao);
      }
      if (typeof state.r.rim === 'number' && Number.isFinite(state.r.rim)) {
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
      } else if (state.r.pn) {
        const theme = THEMES[state.r.pn as keyof typeof THEMES];
        if (theme) {
          rs.setPalette(theme.a, theme.b, theme.c, theme.d, state.r.pn);
        }
      }
    }

    isInitializing = false;
    return true;
  } catch (e) {
    console.error('Failed to deserialize URL state', e);
    isInitializing = false;
    return false;
  }
}

export function initUrlSync() {
  if (typeof window === 'undefined') return;

  // Initial read
  if (window.location.hash) {
    deserializeState(window.location.hash);
  }

  // Listen for manual URL hash edits (e.g. pasting a new Apeiron URL and pressing Enter)
  window.addEventListener('hashchange', () => {
    if (isInitializing) return;
    if (syncTimeout !== null) {
      window.clearTimeout(syncTimeout);
      syncTimeout = null;
    }
    if (window.location.hash) {
      deserializeState(window.location.hash);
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

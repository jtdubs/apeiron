import { createStore } from 'zustand/vanilla';
import { persist } from 'zustand/middleware';
import type { LiveCacheMode } from '../../engine/liveCacheBudget';

export const THEMES = {
  monochrome: {
    a: [0.5, 0.5, 0.5] as [number, number, number],
    b: [0.5, 0.5, 0.5] as [number, number, number],
    c: [1.0, 1.0, 1.0] as [number, number, number],
    d: [0.6, 0.6, 0.6] as [number, number, number],
  },
  midnight: {
    a: [0.5, 0.5, 0.5] as [number, number, number],
    b: [0.5, 0.5, 0.5] as [number, number, number],
    c: [1.0, 1.0, 1.0] as [number, number, number],
    d: [0.6, 0.7, 0.8] as [number, number, number],
  },
  neon: {
    a: [0.1, 0.2, 0.4] as [number, number, number],
    b: [0.9, 0.8, 0.6] as [number, number, number],
    c: [1.0, 1.0, 1.0] as [number, number, number],
    d: [0.9, 0.8, 0.8] as [number, number, number],
  },
  fiery: {
    a: [0.5, 0.5, 0.5] as [number, number, number],
    b: [0.5, 0.5, 0.5] as [number, number, number],
    c: [1.0, 0.7, 0.4] as [number, number, number],
    d: [0.6, 0.57, 0.44] as [number, number, number],
  },
  watermelon: {
    a: [0.5, 0.5, 0.5] as [number, number, number],
    b: [0.5, 0.5, 0.5] as [number, number, number],
    c: [1.0, 1.0, 1.0] as [number, number, number],
    d: [0.6, 0.93, 0.27] as [number, number, number],
  },
  cyberpunk: {
    a: [0.5, 0.5, 0.5] as [number, number, number],
    b: [0.5, 0.5, 0.5] as [number, number, number],
    c: [2.0, 1.0, 0.0] as [number, number, number],
    d: [0.7, 0.8, 0.25] as [number, number, number],
  },
};

export type ColoringMode = 'iteration' | 'stripe' | 'banded' | 'histogram' | 'log-de';
export type ColorSpace = 'srgb' | 'oklch';
export type AaSampleCount = 4 | 8 | 16 | 32;

export interface RenderState {
  // palettes: a, b, c, d
  paletteA: [number, number, number];
  paletteB: [number, number, number];
  paletteC: [number, number, number];
  paletteD: [number, number, number];
  paletteName: string;
  colorSpace: ColorSpace;
  setColorSpace: (space: ColorSpace) => void;

  // lighting config
  lightAzimuth: number;
  lightElevation: number;
  diffuse: number;
  shininess: number;
  heightScale: number;
  ambient: number;
  aoStrength: number;
  rimIntensity: number;
  setAoStrength: (val: number) => void;
  setRimIntensity: (val: number) => void;

  // modes
  renderMode: 'auto' | 'f32' | 'ds' | 'perturbation';
  aaSamples: AaSampleCount;
  liveCacheMode: LiveCacheMode;
  resolvedLiveCacheLayers: number;
  coloringMode: ColoringMode;
  surfaceMode: 'off' | '3d-topography' | 'soft-glow' | 'contours';
  setRenderMode: (mode: 'auto' | 'f32' | 'ds' | 'perturbation') => void;
  setAaSamples: (samples: AaSampleCount) => void;
  setLiveCacheMode: (mode: LiveCacheMode) => void;
  setResolvedLiveCacheLayers: (layers: number) => void;
  setColoringMode: (mode: ColoringMode) => void;
  setSurfaceMode: (mode: 'off' | '3d-topography' | 'soft-glow' | 'contours') => void;

  // surface tweaks
  glowFalloff: number;
  glowScatter: number;
  contourFrequency: number;
  contourThickness: number;
  setGlowFalloff: (val: number) => void;
  setGlowScatter: (val: number) => void;
  setContourFrequency: (val: number) => void;
  setContourThickness: (val: number) => void;

  // coloring
  colorDensity: number;
  colorPhase: number;
  setColorDensity: (val: number) => void;
  setColorPhase: (val: number) => void;

  // color cycling (declarative intent; live phase offset stays in engine rAF loop)
  colorCycleEnabled: boolean;
  colorCycleSpeed: number;
  setColorCycleEnabled: (enabled: boolean) => void;
  setColorCycleSpeed: (speed: number) => void;

  themeVersion: number;

  setPalette: (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    d: [number, number, number],
    name?: string,
  ) => void;
  setLighting: (
    azimuth: number,
    elevation: number,
    diffuse: number,
    shininess: number,
    heightScale: number,
    ambient: number,
  ) => void;
}

export const renderStore = createStore<RenderState>()(
  persist(
    (set) => ({
      themeVersion: 0,
      // Default 'watermelon'
      paletteA: THEMES.watermelon.a,
      paletteB: THEMES.watermelon.b,
      paletteC: THEMES.watermelon.c,
      paletteD: THEMES.watermelon.d,
      paletteName: 'watermelon',
      colorSpace: 'srgb',
      setColorSpace: (space) =>
        set((state) => ({ colorSpace: space, themeVersion: state.themeVersion + 1 })),

      lightAzimuth: 45.0,
      lightElevation: 45.0,
      diffuse: 1.0,
      shininess: 32.0,
      heightScale: 0.1,
      ambient: 0.2,
      aoStrength: 0.35,
      rimIntensity: 0.25,
      setAoStrength: (val) =>
        set((state) => ({ aoStrength: val, themeVersion: state.themeVersion + 1 })),
      setRimIntensity: (val) =>
        set((state) => ({ rimIntensity: val, themeVersion: state.themeVersion + 1 })),

      renderMode: 'auto',
      aaSamples: 16,
      liveCacheMode: 'auto',
      resolvedLiveCacheLayers: 1,
      coloringMode: 'iteration',
      surfaceMode: '3d-topography',
      glowFalloff: 20.0,
      glowScatter: 1.0,
      contourFrequency: 20.0,
      contourThickness: 0.8,
      colorDensity: 3.0,
      colorPhase: 0.0,
      colorCycleEnabled: false,
      colorCycleSpeed: 0.15,
      setColorCycleEnabled: (enabled) => set({ colorCycleEnabled: enabled }),
      setColorCycleSpeed: (speed) => set({ colorCycleSpeed: speed }),
      setAaSamples: (samples) => set({ aaSamples: samples }),
      setLiveCacheMode: (mode) => set({ liveCacheMode: mode }),
      setResolvedLiveCacheLayers: (layers) => set({ resolvedLiveCacheLayers: layers }),
      setRenderMode: (mode) =>
        set((state) => ({ renderMode: mode, themeVersion: state.themeVersion + 1 })),
      setColoringMode: (mode) =>
        set((state) => ({ coloringMode: mode, themeVersion: state.themeVersion + 1 })),
      setSurfaceMode: (mode) =>
        set((state) => ({ surfaceMode: mode, themeVersion: state.themeVersion + 1 })),
      setGlowFalloff: (val) =>
        set((state) => ({ glowFalloff: val, themeVersion: state.themeVersion + 1 })),
      setGlowScatter: (val) =>
        set((state) => ({ glowScatter: val, themeVersion: state.themeVersion + 1 })),
      setContourFrequency: (val) =>
        set((state) => ({ contourFrequency: val, themeVersion: state.themeVersion + 1 })),
      setContourThickness: (val) =>
        set((state) => ({ contourThickness: val, themeVersion: state.themeVersion + 1 })),
      setColorDensity: (val) =>
        set((state) => ({ colorDensity: val, themeVersion: state.themeVersion + 1 })),
      setColorPhase: (val) =>
        set((state) => ({ colorPhase: val, themeVersion: state.themeVersion + 1 })),

      setPalette: (a, b, c, d, name) =>
        set((state) => ({
          paletteA: a,
          paletteB: b,
          paletteC: c,
          paletteD: d,
          ...(name && { paletteName: name }),
          themeVersion: state.themeVersion + 1,
        })),
      setLighting: (azimuth, elevation, diffuse, shininess, heightScale, ambient) =>
        set((state) => ({
          lightAzimuth: azimuth,
          lightElevation: elevation,
          diffuse,
          shininess,
          heightScale,
          ambient,
          themeVersion: state.themeVersion + 1,
        })),
    }),
    {
      name: 'apeiron-render-store',
      // Always resolve built-in preset vectors from THEMES on rehydration so preset
      // updates take effect immediately while preserving 'custom' randomized palettes.
      merge: (persistedState, currentState) => {
        const merged = {
          ...currentState,
          ...(persistedState as Partial<RenderState>),
        };
        if (Object.prototype.hasOwnProperty.call(THEMES, merged.paletteName)) {
          const theme = THEMES[merged.paletteName as keyof typeof THEMES];
          merged.paletteA = theme.a;
          merged.paletteB = theme.b;
          merged.paletteC = theme.c;
          merged.paletteD = theme.d;
        }
        return merged;
      },
      // Persist visual settings (excluding transient colorCycleEnabled and action functions)
      partialize: (state) => ({
        themeVersion: state.themeVersion,
        paletteA: state.paletteA,
        paletteB: state.paletteB,
        paletteC: state.paletteC,
        paletteD: state.paletteD,
        paletteName: state.paletteName,
        colorSpace: state.colorSpace,
        lightAzimuth: state.lightAzimuth,
        lightElevation: state.lightElevation,
        diffuse: state.diffuse,
        shininess: state.shininess,
        heightScale: state.heightScale,
        ambient: state.ambient,
        aoStrength: state.aoStrength,
        rimIntensity: state.rimIntensity,
        renderMode: state.renderMode,
        aaSamples: state.aaSamples,
        liveCacheMode: state.liveCacheMode,
        coloringMode: state.coloringMode,
        surfaceMode: state.surfaceMode,
        glowFalloff: state.glowFalloff,
        glowScatter: state.glowScatter,
        contourFrequency: state.contourFrequency,
        contourThickness: state.contourThickness,
        colorDensity: state.colorDensity,
        colorPhase: state.colorPhase,
        colorCycleSpeed: state.colorCycleSpeed,
      }),
    },
  ),
);

import React, { useState } from 'react';
import { useStore } from 'zustand';
import { renderStore, THEMES, type AaSampleCount, type ColoringMode } from '../stores/renderStore';
import type { LiveCacheMode } from '../../engine/liveCacheBudget';
import { viewportStore } from '../stores/viewportStore';
import { engineBridge } from '../../engine/engineBridge';
import { formatMathTierLabel, resolveEffectiveMathMode } from '../../engine/mathTier';
import { generateRandomPalette } from '../../util/paletteRandomizer';
import { ScrubbableNumber } from './ScrubbableNumber';
import { ExportPanel } from './ExportPanel';

export type SettingsPanelTab = 'color' | 'surface' | 'view' | 'export';

const SETTINGS_TABS: readonly { id: SettingsPanelTab; label: string }[] = [
  { id: 'color', label: 'Color' },
  { id: 'surface', label: 'Surface' },
  { id: 'view', label: 'View' },
  { id: 'export', label: 'Export' },
];

export const ApeironSettingsPanel: React.FC<{
  onClose?: () => void;
  initialTab?: SettingsPanelTab;
}> = ({ onClose, initialTab = 'color' }) => {
  const [activeTab, setActiveTab] = useState<SettingsPanelTab>(initialTab);
  const state = useStore(renderStore);
  const viewportState = useStore(viewportStore);
  const rawRollDeg = Math.round(((viewportState.roll * 180) / Math.PI) * 10) / 10;
  const rollDeg = rawRollDeg === 0 ? 0 : rawRollDeg;
  const viewportRes = engineBridge.getViewportResolution();
  const viewportAspect =
    viewportRes && viewportRes.height > 0 ? viewportRes.width / viewportRes.height : 1.0;
  const effectiveMathMode = resolveEffectiveMathMode(
    viewportState,
    {
      renderMode: state.renderMode,
    },
    viewportAspect,
  );
  const activeMathTierLabel = formatMathTierLabel(effectiveMathMode);

  return (
    <div className="hud-settings-panel">
      <div className="hud-settings-tabs" role="tablist" aria-label="Settings panels">
        {SETTINGS_TABS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={activeTab === id}
            className={`hud-settings-tab ${activeTab === id ? 'is-active' : ''}`}
            onClick={() => setActiveTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {activeTab === 'color' && (
        <div className="hud-settings-section">
          <div className="hud-settings-label">Color Palette</div>
          <select
            aria-label="Color Palette"
            value={state.paletteName}
            onChange={(e) => {
              const key = e.target.value as keyof typeof THEMES;
              const theme = THEMES[key];
              if (theme) state.setPalette(theme.a, theme.b, theme.c, theme.d, key);
            }}
            className="hud-settings-select"
            style={{ marginBottom: 8 }}
          >
            {state.paletteName === 'custom' && <option value="custom">Custom (Randomized)</option>}
            <option value="monochrome">Monochrome</option>
            <option value="midnight">Midnight</option>
            <option value="neon">Neon</option>
            <option value="fiery">Fiery</option>
            <option value="watermelon">Watermelon</option>
            <option value="cyberpunk">Cyberpunk</option>
          </select>

          <div className="hud-settings-palette-controls">
            <div className="hud-settings-segmented" role="group" aria-label="Color Space">
              <button
                type="button"
                aria-pressed={state.colorSpace === 'srgb'}
                className={`hud-settings-seg-btn ${state.colorSpace === 'srgb' ? 'is-active' : ''}`}
                onClick={() => state.setColorSpace('srgb')}
              >
                sRGB
              </button>
              <button
                type="button"
                aria-pressed={state.colorSpace === 'oklch'}
                className={`hud-settings-seg-btn ${state.colorSpace === 'oklch' ? 'is-active' : ''}`}
                onClick={() => state.setColorSpace('oklch')}
              >
                OKLCH
              </button>
            </div>
            <button
              type="button"
              className="hud-settings-action-btn"
              onClick={() => {
                const p = generateRandomPalette(state.colorSpace);
                state.setPalette(p.a, p.b, p.c, p.d, 'custom');
              }}
            >
              Randomize
            </button>
          </div>

          <div className="hud-settings-label">Mapping Mode</div>
          <select
            aria-label="Mapping Mode"
            value={state.coloringMode}
            onChange={(e) => state.setColoringMode(e.target.value as ColoringMode)}
            className="hud-settings-select"
            style={{ marginBottom: 8 }}
          >
            <option value="iteration">Continuous Escape Time</option>
            <option value="histogram">Histogram (Auto-Normalized)</option>
            <option value="banded">Banded (Integer Steps)</option>
            <option value="stripe">Triangle Inequality Average (Stripe)</option>
            <option value="log-de">Log Distance Estimate (DE)</option>
          </select>

          <div className="hud-settings-flex-row">
            <span>Frequency</span>
            <ScrubbableNumber
              value={state.colorDensity}
              onChange={(val) => state.setColorDensity(val)}
              min={0.1}
              max={100.0}
              step={0.1}
              isLogScale={true}
            />
          </div>
          <div className="hud-settings-flex-row">
            <span>Phase Offset</span>
            <ScrubbableNumber
              value={state.colorPhase}
              onChange={(val) => state.setColorPhase(val)}
              step={0.1}
            />
          </div>

          <button
            type="button"
            aria-pressed={state.colorCycleEnabled}
            className={`hud-settings-action-btn hud-settings-cycle-btn ${
              state.colorCycleEnabled ? 'is-active' : ''
            }`}
            onClick={() => state.setColorCycleEnabled(!state.colorCycleEnabled)}
          >
            {state.colorCycleEnabled ? 'Pause Cycle (C)' : 'Cycle Colors (C)'}
          </button>
          <div className="hud-settings-flex-row">
            <span>Cycle Speed</span>
            <ScrubbableNumber
              value={state.colorCycleSpeed}
              onChange={state.setColorCycleSpeed}
              min={-2.0}
              max={2.0}
              step={0.05}
            />
          </div>
        </div>
      )}

      {activeTab === 'surface' && (
        <div className="hud-settings-section">
          <div className="hud-settings-label">Surface Mode</div>
          <select
            value={state.surfaceMode}
            onChange={(e) =>
              state.setSurfaceMode(
                e.target.value as 'off' | '3d-topography' | 'soft-glow' | 'contours',
              )
            }
            className="hud-settings-select"
            style={{ marginBottom: 16 }}
          >
            <option value="off">Off (Flat Color)</option>
            <option value="3d-topography">3D Topography</option>
            <option value="soft-glow">Soft Glow</option>
            <option value="contours">Contours</option>
          </select>

          {state.surfaceMode === '3d-topography' && (
            <>
              <div className="hud-settings-label">Surface Lighting</div>

              <div className="hud-settings-flex-row">
                <span>Azimuth</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: '2px' }}>
                  <ScrubbableNumber
                    value={state.lightAzimuth}
                    onChange={(v) =>
                      state.setLighting(
                        v,
                        state.lightElevation,
                        state.diffuse,
                        state.shininess,
                        state.heightScale,
                        state.ambient,
                      )
                    }
                    step={5}
                    min={0}
                    max={360}
                  />
                  <span>°</span>
                </div>
              </div>

              <div className="hud-settings-flex-row">
                <span>Elevation</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: '2px' }}>
                  <ScrubbableNumber
                    value={state.lightElevation}
                    onChange={(v) =>
                      state.setLighting(
                        state.lightAzimuth,
                        v,
                        state.diffuse,
                        state.shininess,
                        state.heightScale,
                        state.ambient,
                      )
                    }
                    step={5}
                    min={0}
                    max={360}
                  />
                  <span>°</span>
                </div>
              </div>

              <div className="hud-settings-flex-row">
                <span>Diffuse</span>
                <ScrubbableNumber
                  value={state.diffuse}
                  onChange={(v) =>
                    state.setLighting(
                      state.lightAzimuth,
                      state.lightElevation,
                      v,
                      state.shininess,
                      state.heightScale,
                      state.ambient,
                    )
                  }
                  step={0.1}
                  min={0}
                  max={2.0}
                />
              </div>

              <div className="hud-settings-flex-row">
                <span>Shininess</span>
                <ScrubbableNumber
                  value={state.shininess}
                  onChange={(v) =>
                    state.setLighting(
                      state.lightAzimuth,
                      state.lightElevation,
                      state.diffuse,
                      v,
                      state.heightScale,
                      state.ambient,
                    )
                  }
                  step={0.01}
                  min={1}
                  max={128}
                  isLogScale={true}
                  format={(v) => v.toFixed(1)}
                />
              </div>

              <div className="hud-settings-flex-row">
                <span>Height Scale</span>
                <ScrubbableNumber
                  value={state.heightScale}
                  onChange={(v) =>
                    state.setLighting(
                      state.lightAzimuth,
                      state.lightElevation,
                      state.diffuse,
                      state.shininess,
                      v,
                      state.ambient,
                    )
                  }
                  step={0.01}
                  min={0}
                  max={1.0}
                />
              </div>

              <div className="hud-settings-flex-row">
                <span>Ambient</span>
                <ScrubbableNumber
                  value={state.ambient}
                  onChange={(v) =>
                    state.setLighting(
                      state.lightAzimuth,
                      state.lightElevation,
                      state.diffuse,
                      state.shininess,
                      state.heightScale,
                      v,
                    )
                  }
                  step={0.05}
                  min={0}
                  max={1.0}
                />
              </div>

              <div className="hud-settings-flex-row">
                <span>Crevice AO</span>
                <ScrubbableNumber
                  value={state.aoStrength}
                  onChange={state.setAoStrength}
                  step={0.05}
                  min={0}
                  max={1}
                />
              </div>

              <div className="hud-settings-flex-row">
                <span>Rim Light</span>
                <ScrubbableNumber
                  value={state.rimIntensity}
                  onChange={state.setRimIntensity}
                  step={0.05}
                  min={0}
                  max={1}
                />
              </div>
            </>
          )}

          {state.surfaceMode === 'soft-glow' && (
            <>
              <div className="hud-settings-label">Glow Settings</div>
              <div className="hud-settings-flex-row">
                <span>Falloff</span>
                <ScrubbableNumber
                  value={state.glowFalloff}
                  onChange={state.setGlowFalloff}
                  step={0.1}
                  min={0.1}
                  max={100}
                  isLogScale={true}
                />
              </div>
              <div className="hud-settings-flex-row">
                <span>Scatter</span>
                <ScrubbableNumber
                  value={state.glowScatter}
                  onChange={state.setGlowScatter}
                  step={0.05}
                  min={0}
                  max={10}
                />
              </div>
            </>
          )}

          {state.surfaceMode === 'contours' && (
            <>
              <div className="hud-settings-label">Contour Settings</div>
              <div className="hud-settings-flex-row">
                <span>Frequency</span>
                <ScrubbableNumber
                  value={state.contourFrequency}
                  onChange={state.setContourFrequency}
                  step={0.1}
                  min={0.1}
                  max={1000}
                  isLogScale={true}
                />
              </div>
              <div className="hud-settings-flex-row">
                <span>Thickness</span>
                <ScrubbableNumber
                  value={state.contourThickness}
                  onChange={state.setContourThickness}
                  step={0.01}
                  min={0}
                  max={1}
                />
              </div>
            </>
          )}
        </div>
      )}

      {activeTab === 'view' && (
        <>
          {/* Camera Projection & Roll */}
          <div className="hud-settings-section">
            <div className="hud-settings-label">Camera</div>
            <div
              className="hud-settings-segmented"
              role="group"
              aria-label="Projection"
              style={{ marginBottom: 10 }}
            >
              <button
                type="button"
                aria-pressed={viewportState.projectionMode === 'planar'}
                className={`hud-settings-seg-btn ${
                  viewportState.projectionMode === 'planar' ? 'is-active' : ''
                }`}
                onClick={() => {
                  viewportState.setProjectionMode('planar');
                  viewportStore.getState().recordNavigationSnapshot();
                }}
              >
                Planar
              </button>
              <button
                type="button"
                aria-pressed={viewportState.projectionMode === 'expmap'}
                className={`hud-settings-seg-btn ${
                  viewportState.projectionMode === 'expmap' ? 'is-active' : ''
                }`}
                onClick={() => {
                  viewportState.setProjectionMode('expmap');
                  viewportStore.getState().recordNavigationSnapshot();
                }}
              >
                Exp Map
              </button>
            </div>

            <div className="hud-settings-flex-row">
              <span>Roll (°)</span>
              <div className="hud-settings-roll-controls">
                <ScrubbableNumber
                  value={rollDeg}
                  onChange={(deg) => viewportState.setRoll((deg * Math.PI) / 180)}
                  min={-180}
                  max={180}
                  step={1}
                  format={(v) => `${Math.round(v * 10) / 10}`}
                  onInteractionStart={() => viewportState.setInteractionState('INTERACT_SAFE')}
                  onInteractionEnd={() => {
                    const s = viewportStore.getState();
                    s.setInteractionState('STATIC');
                    s.recordNavigationSnapshot();
                  }}
                />
                <button
                  type="button"
                  className="hud-small-btn"
                  disabled={viewportState.roll === 0}
                  onClick={() => {
                    viewportState.resetRoll();
                    viewportStore.getState().recordNavigationSnapshot();
                  }}
                  title="Reset camera roll to 0° (R)"
                >
                  Reset
                </button>
              </div>
            </div>

            {viewportState.projectionMode === 'expmap' && (
              <div className="hud-settings-hint" data-testid="camera-expmap-hint">
                Drag horizontally to dive · vertically to rotate · Find Nucleus to anchor spirals
              </div>
            )}
          </div>

          {/* Engine Modes */}
          <div className="hud-settings-section">
            <div className="hud-settings-flex-row" style={{ marginBottom: 6 }}>
              <div className="hud-settings-label" style={{ marginBottom: 0 }}>
                Render Mode
              </div>
              <span
                className={`hud-tier-badge tier-${effectiveMathMode}`}
                data-testid="settings-math-tier-badge"
                data-math-mode={effectiveMathMode}
                title={`Active compute math tier: ${activeMathTierLabel}`}
              >
                {activeMathTierLabel}
              </span>
            </div>
            <select
              value={state.renderMode}
              onChange={(e) =>
                state.setRenderMode(e.target.value as 'auto' | 'f32' | 'ds' | 'perturbation')
              }
              className="hud-settings-select"
              style={{ marginBottom: 12 }}
            >
              <option value="auto">Auto (Adaptive Precision)</option>
              <option value="f32">F32 (Fast)</option>
              <option value="ds">Double-Single (Medium-Deep)</option>
              <option value="perturbation">Perturbation + BLA (Ultra-Deep)</option>
            </select>

            <div className="hud-settings-label">Anti-Aliasing</div>
            <div
              className="hud-settings-segmented"
              role="group"
              aria-label="Anti-Aliasing"
              style={{ marginBottom: 12 }}
            >
              {([4, 8, 16, 32] as const).map((samples: AaSampleCount) => (
                <button
                  key={samples}
                  type="button"
                  aria-pressed={state.aaSamples === samples}
                  className={`hud-settings-seg-btn ${state.aaSamples === samples ? 'is-active' : ''}`}
                  onClick={() => state.setAaSamples(samples)}
                >
                  {samples}×
                </button>
              ))}
            </div>

            <div className="hud-settings-label">Live Preview AA</div>
            <div className="hud-settings-segmented" role="group" aria-label="Live Preview AA">
              {(['auto', 1, 4, 8] as const).map((mode: LiveCacheMode) => (
                <button
                  key={String(mode)}
                  type="button"
                  aria-pressed={state.liveCacheMode === mode}
                  className={`hud-settings-seg-btn ${state.liveCacheMode === mode ? 'is-active' : ''}`}
                  onClick={() => state.setLiveCacheMode(mode)}
                >
                  {mode === 'auto' ? `Auto (${state.resolvedLiveCacheLayers}×)` : `${mode}×`}
                </button>
              ))}
            </div>
          </div>

          <button
            className="hud-desktop-only"
            style={{
              width: '100%',
              padding: '8px',
              background: '#3b82f6',
              color: 'white',
              border: 'none',
              borderRadius: '4px',
              cursor: 'pointer',
            }}
            onClick={() => {
              viewportState.setIsTelemetryOpen(!viewportState.isTelemetryOpen);
              onClose?.();
            }}
          >
            <span style={{ marginRight: '8px' }}>📊</span>{' '}
            {viewportState.isTelemetryOpen ? 'Close Telemetry' : 'Open Telemetry'}
          </button>
        </>
      )}

      {activeTab === 'export' && <ExportPanel />}
    </div>
  );
};

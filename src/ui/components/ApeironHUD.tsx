import React, { useState, useEffect, useRef } from 'react';
import { useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import {
  computeDiveTargetZoom,
  isDeepZoomLocked,
  isPureMandelbrotPlane,
  viewportStore,
} from '../stores/viewportStore';
import type { ViewportState } from '../stores/viewportStore';
import { renderStore } from '../stores/renderStore';
import { promoteRenderModeForDeepZoom } from '../stores/renderModeHelper';
import { engineBridge } from '../../engine/engineBridge';
import {
  formatMathTierLabel,
  isWaitingForInitialOrbit,
  resolveEffectiveMathMode,
} from '../../engine/mathTier';
import { floatExpCompare, floatExpFormat } from '../../util/floatExp';
import { ScrubbableNumber } from './ScrubbableNumber';
import { ApeironSettingsPanel, type SettingsPanelTab } from './ApeironSettingsPanel';
import { BookmarksNavigator } from './BookmarksNavigator';
import { BookmarkEditorDialog } from './BookmarkEditorDialog';
import './ApeironHUD.css';

/** Normalized viewport units moved per pixel of focus scrubbing (400px = 1.0 NDC). */
const FOCUS_NDC_STEP = 0.0025;
/** Log10 zoom delta per pixel of zoom scrubbing (100px = 10x zoom change). */
const ZOOM_LOG10_STEP = 0.01;

const getAbs = (
  state: Pick<
    ViewportState,
    | 'anchorZr'
    | 'anchorZi'
    | 'anchorCr'
    | 'anchorCi'
    | 'deltaZr'
    | 'deltaZi'
    | 'deltaCr'
    | 'deltaCi'
  >,
) => [
  parseFloat(state.anchorZr) + state.deltaZr,
  parseFloat(state.anchorZi) + state.deltaZi,
  parseFloat(state.anchorCr) + state.deltaCr,
  parseFloat(state.anchorCi) + state.deltaCi,
];

const setAnchors = (
  state: Pick<ViewportState, 'setAnchorsAndDeltas' | 'sliceAngle' | 'exponent'>,
  zr: number,
  zi: number,
  cr: number,
  ci: number,
  zoom: number,
) => {
  state.setAnchorsAndDeltas(
    zr.toString(),
    zi.toString(),
    cr.toString(),
    ci.toString(),
    0.0,
    0.0,
    0.0,
    0.0,
    zoom,
    state.sliceAngle,
    state.exponent,
  );
};

const formatTruncatedAnchor = (raw: string): string => {
  const num = parseFloat(raw);
  if (!Number.isFinite(num)) return raw;
  return num.toFixed(6);
};

const formatPlaneLabel = (sliceAngle: number, exponent: number): string => {
  if (Math.abs(sliceAngle - Math.PI / 2) < 1e-4) return 'Julia';
  if (Math.abs(sliceAngle) < 1e-4) {
    return Math.abs(exponent - 2.0) < 1e-3 ? 'Mandelbrot' : 'Multibrot';
  }
  return '4D Slice';
};

const enterBrowserFullscreen = () => {
  if (typeof document === 'undefined' || document.fullscreenElement) return;
  const root = document.documentElement as HTMLElement & {
    webkitRequestFullscreen?: () => Promise<void> | void;
  };
  try {
    const res = root.requestFullscreen?.() ?? root.webkitRequestFullscreen?.();
    if (res && typeof res.catch === 'function') {
      void res.catch(() => {
        /* ignore fullscreen rejections when unsupported or blocked */
      });
    }
  } catch {
    /* ignore */
  }
};

const exitBrowserFullscreen = () => {
  if (typeof document === 'undefined') return;
  const doc = document as Document & {
    webkitFullscreenElement?: Element | null;
    webkitExitFullscreen?: () => Promise<void> | void;
  };
  if (!doc.fullscreenElement && !doc.webkitFullscreenElement) return;
  try {
    const res = doc.exitFullscreen?.() ?? doc.webkitExitFullscreen?.();
    if (res && typeof res.catch === 'function') {
      void res.catch(() => {
        /* ignore */
      });
    }
  } catch {
    /* ignore */
  }
};

const BoxZoomIcon: React.FC<{ size?: number }> = ({ size = 16 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    aria-hidden="true"
  >
    <rect x="2" y="2" width="12" height="12" rx="1.5" strokeDasharray="3 2" />
    <line x1="8" y1="5" x2="8" y2="11" />
    <line x1="5" y1="8" x2="11" y2="8" />
  </svg>
);

const LandmarkIcon: React.FC<{ size?: number }> = ({ size = 16 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    aria-hidden="true"
  >
    <circle cx="8" cy="8" r="5" />
    <circle cx="8" cy="8" r="1.5" fill="currentColor" stroke="none" />
    <line x1="8" y1="1" x2="8" y2="3.5" />
    <line x1="8" y1="12.5" x2="8" y2="15" />
    <line x1="1" y1="8" x2="3.5" y2="8" />
    <line x1="12.5" y1="8" x2="15" y2="8" />
  </svg>
);

const BookmarksIcon: React.FC<{ size?: number }> = ({ size = 16 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <polygon points="8 1.8 9.9 5.7 14.2 6.3 11.1 9.3 11.8 13.6 8 11.6 4.2 13.6 4.9 9.3 1.8 6.3 6.1 5.7 8 1.8" />
  </svg>
);

const ControlsIcon: React.FC<{ size?: number }> = ({ size = 16 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <line x1="2" y1="4" x2="14" y2="4" />
    <circle cx="5.5" cy="4" r="1.6" fill="#141419" />
    <line x1="2" y1="8" x2="14" y2="8" />
    <circle cx="10.5" cy="8" r="1.6" fill="#141419" />
    <line x1="2" y1="12" x2="14" y2="12" />
    <circle cx="6.5" cy="12" r="1.6" fill="#141419" />
  </svg>
);

const MathIcon: React.FC<{ size?: number }> = ({ size = 16 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M3 4h5.5L3 12h5.5" />
    <path d="M11 3.5c1.2 0 1.8.6 1.8 1.4 0 .6-.4 1.1-1.1 1.4l-.8.4h2.1" />
  </svg>
);

const ZenEnterIcon: React.FC<{ size?: number }> = ({ size = 16 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <polyline points="2 6 2 2 6 2" />
    <polyline points="14 6 14 2 10 2" />
    <polyline points="2 10 2 14 6 14" />
    <polyline points="14 10 14 14 10 14" />
  </svg>
);

const ZenExitIcon: React.FC<{ size?: number }> = ({ size = 16 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <polyline points="6 2 6 6 2 6" />
    <polyline points="10 2 10 6 14 6" />
    <polyline points="6 14 6 10 2 10" />
    <polyline points="10 14 10 10 14 10" />
  </svg>
);

const CloseIcon: React.FC<{ size?: number }> = ({ size = 14 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <line x1="4" y1="4" x2="12" y2="12" />
    <line x1="12" y1="4" x2="4" y2="12" />
  </svg>
);

const getViewportAspect = (): number => {
  const res = engineBridge.getViewportResolution();
  return res && res.height > 0 ? res.width / res.height : 1.0;
};

const OrbitLoadingOverlay: React.FC = () => {
  const viewport = useStore(
    viewportStore,
    useShallow((s) => ({
      exponent: s.exponent,
      sliceAngle: s.sliceAngle,
      hasDeepOrbit: s.hasDeepOrbit,
      zoom: s.zoom,
      zoomExp: s.zoomExp,
      projectionMode: s.projectionMode,
      isWorkerBusy: s.isWorkerBusy,
    })),
  );
  const renderMode = useStore(renderStore, (s) => s.renderMode);

  if (!isWaitingForInitialOrbit(viewport, { renderMode }, getViewportAspect())) {
    return null;
  }

  return (
    <div
      className="hud-orbit-loading-scrim"
      data-testid="hud-orbit-loading-overlay"
      role="status"
      aria-live="polite"
    >
      <div className="hud-orbit-loading-pill">
        <span className="hud-tier-busy" aria-hidden="true" />
        <span>Computing reference orbit…</span>
      </div>
    </div>
  );
};

interface HUDLocationPillProps {
  isOpen: boolean;
  onToggle: () => void;
  buttonRef: React.RefObject<HTMLButtonElement | null>;
}

const HUDLocationPill: React.FC<HUDLocationPillProps> = ({ isOpen, onToggle, buttonRef }) => {
  const viewport = useStore(
    viewportStore,
    useShallow((s) => ({
      exponent: s.exponent,
      sliceAngle: s.sliceAngle,
      hasDeepOrbit: s.hasDeepOrbit,
      zoom: s.zoom,
      zoomExp: s.zoomExp,
      projectionMode: s.projectionMode,
      isWorkerBusy: s.isWorkerBusy,
    })),
  );
  const renderMode = useStore(renderStore, (s) => s.renderMode);
  const effectiveMode = resolveEffectiveMathMode(viewport, { renderMode }, getViewportAspect());
  const tierLabel = formatMathTierLabel(effectiveMode);
  const planeLabel = formatPlaneLabel(viewport.sliceAngle, viewport.exponent);

  return (
    <button
      ref={buttonRef}
      type="button"
      className={`hud-location-pill ${isOpen ? 'is-active' : ''}`}
      onClick={onToggle}
      aria-expanded={isOpen}
      aria-controls="hud-math-inspector"
      data-testid="hud-location-pill"
      title={`Math & Coordinates · Tier: ${tierLabel}${viewport.isWorkerBusy ? ' (computing reference orbit)' : ''}`}
    >
      <span
        className={`hud-status-dot tier-${effectiveMode} ${viewport.isWorkerBusy ? 'is-busy' : ''}`}
        data-testid="hud-math-tier-dot"
        data-math-mode={effectiveMode}
        aria-hidden="true"
      />
      {viewport.isWorkerBusy && (
        <span
          className="hud-sr-only"
          data-testid="hud-worker-busy"
          role="status"
          aria-live="polite"
        >
          Computing reference orbit
        </span>
      )}
      <span className="hud-location-plane">{planeLabel}</span>
      <svg
        className={`hud-location-chevron ${isOpen ? 'is-open' : ''}`}
        width="12"
        height="12"
        viewBox="0 0 12 12"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <polyline points="3 4.5 6 7.5 9 4.5" />
      </svg>
    </button>
  );
};

const HUDTopBarZoom: React.FC = () => {
  const { zoom, zoomExp } = useStore(
    viewportStore,
    useShallow((s) => ({
      zoom: s.zoom,
      zoomExp: s.zoomExp,
    })),
  );
  const deepLocked = isDeepZoomLocked(zoomExp);

  return (
    <div className="hud-topbar-zoom" data-testid="hud-topbar-zoom">
      <span className="hud-topbar-zoom-label">Zoom</span>
      <ScrubbableNumber
        value={zoom}
        onChange={
          deepLocked
            ? undefined
            : (val) => {
                const s = viewportStore.getState();
                s.setAnchorsAndDeltas(
                  s.anchorZr,
                  s.anchorZi,
                  s.anchorCr,
                  s.anchorCi,
                  s.deltaZr,
                  s.deltaZi,
                  s.deltaCr,
                  s.deltaCi,
                  val,
                  s.sliceAngle,
                  s.exponent,
                );
              }
        }
        onDelta={(log10Delta) => {
          viewportStore.getState().panAndZoom(0, 0, Math.pow(10, log10Delta), 0);
        }}
        step={ZOOM_LOG10_STEP}
        min={1e-300}
        max={5.0}
        isLogScale={true}
        allowTextEdit={!deepLocked}
        format={() => floatExpFormat(zoomExp, 2)}
        onInteractionStart={() => viewportStore.getState().setInteractionState('INTERACT_SAFE')}
        onInteractionEnd={() => {
          const s = viewportStore.getState();
          s.setInteractionState('STATIC');
          s.recordNavigationSnapshot();
        }}
      />
    </div>
  );
};

const HUDFullPrecisionPanel: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const state = useStore(
    viewportStore,
    useShallow((s) => ({
      anchorCr: s.anchorCr,
      anchorCi: s.anchorCi,
      anchorZr: s.anchorZr,
      anchorZi: s.anchorZi,
      zoomExp: s.zoomExp,
    })),
  );

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopyCoords = () => {
    const text = [
      `Cr: ${state.anchorCr}`,
      `Ci: ${state.anchorCi}`,
      `Zr: ${state.anchorZr}`,
      `Zi: ${state.anchorZi}`,
      `Zoom: ${floatExpFormat(state.zoomExp, 6)}`,
    ].join('\n');

    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).catch(() => {
        /* ignore clipboard errors in restricted contexts */
      });
    }
    setCopied(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopied(false);
      copyTimerRef.current = null;
    }, 1800);
  };

  return (
    <div
      className="hud-full-precision-panel"
      data-testid="hud-full-precision-panel"
      role="region"
      aria-label="Full-precision coordinates"
    >
      <div className="hud-full-precision-header">
        <span className="hud-settings-label" style={{ marginBottom: 0 }}>
          Full-Precision Anchor Coordinates
        </span>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <button
            type="button"
            className="hud-small-btn"
            onClick={handleCopyCoords}
            data-testid="hud-copy-coords-btn"
          >
            {copied ? 'Copied!' : 'Copy Coords'}
          </button>
          <button
            type="button"
            className="hud-small-btn"
            onClick={onClose}
            aria-label="Close full-precision coordinates"
          >
            ✕
          </button>
        </div>
      </div>
      <div className="hud-precision-grid">
        <span className="hud-precision-key">anchorCr</span>
        <code className="hud-precision-value">{state.anchorCr}</code>
        <span className="hud-precision-key">anchorCi</span>
        <code className="hud-precision-value">{state.anchorCi}</code>
        <span className="hud-precision-key">anchorZr</span>
        <code className="hud-precision-value">{state.anchorZr}</code>
        <span className="hud-precision-key">anchorZi</span>
        <code className="hud-precision-value">{state.anchorZi}</code>
        <span className="hud-precision-key">Zoom</span>
        <code className="hud-precision-value">{floatExpFormat(state.zoomExp, 6)}</code>
      </div>
    </div>
  );
};

interface HUDCoordinatesProps {
  showFullPrecision: boolean;
  onToggleFullPrecision: () => void;
}

const HUDCoordinates: React.FC<HUDCoordinatesProps> = ({
  showFullPrecision,
  onToggleFullPrecision,
}) => {
  const state = useStore(
    viewportStore,
    useShallow((s) => ({
      anchorZr: s.anchorZr,
      anchorZi: s.anchorZi,
      anchorCr: s.anchorCr,
      anchorCi: s.anchorCi,
      deltaZr: s.deltaZr,
      deltaZi: s.deltaZi,
      deltaCr: s.deltaCr,
      deltaCi: s.deltaCi,
      zoom: s.zoom,
      zoomExp: s.zoomExp,
      sliceAngle: s.sliceAngle,
      exponent: s.exponent,
      setAnchorsAndDeltas: s.setAnchorsAndDeltas,
    })),
  );

  const deepLocked = isDeepZoomLocked(state.zoomExp);
  const isPureJulia = Math.abs(state.sliceAngle - Math.PI / 2) < 1e-4;

  const applyFocusDelta = (isC: boolean, axis: 're' | 'im', ndcDelta: number) => {
    const s = viewportStore.getState();
    const pureMandelbrot = Math.abs(s.sliceAngle) < 1e-4;
    const pureJulia = Math.abs(s.sliceAngle - Math.PI / 2) < 1e-4;
    const isActivePurePlane = (isC && pureMandelbrot) || (!isC && pureJulia);
    if (isActivePurePlane) {
      if (axis === 're') s.panAndZoom(ndcDelta, 0, 1.0, 0.0);
      else s.panAndZoom(0, ndcDelta, 1.0, 0.0);
      return;
    }

    const mathDelta = ndcDelta * s.zoom;
    s.setAnchorsAndDeltas(
      s.anchorZr,
      s.anchorZi,
      s.anchorCr,
      s.anchorCi,
      !isC && axis === 're' ? s.deltaZr + mathDelta : s.deltaZr,
      !isC && axis === 'im' ? s.deltaZi + mathDelta : s.deltaZi,
      isC && axis === 're' ? s.deltaCr + mathDelta : s.deltaCr,
      isC && axis === 'im' ? s.deltaCi + mathDelta : s.deltaCi,
      s.zoomExp,
      s.sliceAngle,
      s.exponent,
    );
  };

  const renderCoordinate = (
    x: number,
    y: number,
    rawX: string,
    rawY: string,
    prefix: string,
    isC: boolean,
  ) => {
    const isFixedAtDeepZoom = deepLocked && (isC ? isPureJulia : !isPureJulia);
    if (isFixedAtDeepZoom) {
      const sign = rawY.trim().startsWith('-') ? '-' : '+';
      const absIm = formatTruncatedAnchor(rawY.trim().replace(/^[+-]/, ''));
      const lockTitle = isC
        ? 'Focus C is fixed in deep Julia zoom (< 1e-12)'
        : 'Focus Z is fixed in deep Mandelbrot zoom (< 1e-12)';
      return (
        <span
          className="hud-coord-row"
          title={lockTitle}
          data-testid={isC ? 'hud-focus-c-locked' : 'hud-focus-z-locked'}
        >
          <span className="hud-coord-label">{prefix}</span>
          <span>
            ( <span className="hud-coord-locked">{formatTruncatedAnchor(rawX)}</span>
            <span style={{ margin: '0 4px' }}>{sign}</span>
            <span className="hud-coord-locked">{absIm}</span>i )
          </span>
        </span>
      );
    }

    const onChangeRe = (val: number) => {
      const [absZr, absZi, absCr, absCi] = getAbs(state);
      if (isC) setAnchors(state, absZr, absZi, val, absCi, state.zoom);
      else setAnchors(state, val, absZi, absCr, absCi, state.zoom);
    };

    const onChangeIm = (val: number) => {
      const [absZr, absZi, absCr, absCi] = getAbs(state);
      if (isC) setAnchors(state, absZr, absZi, absCr, val, state.zoom);
      else setAnchors(state, absZr, val, absCr, absCi, state.zoom);
    };

    const imSign = deepLocked ? (rawY.trim().startsWith('-') ? '-' : '+') : y >= 0 ? '+' : '-';
    const absImFormatted = formatTruncatedAnchor(rawY.trim().replace(/^[+-]/, ''));

    return (
      <span className="hud-coord-row" data-testid={isC ? 'hud-focus-c' : 'hud-focus-z'}>
        <span className="hud-coord-label">{prefix}</span>
        <span className="hud-coord-values">
          ({' '}
          <ScrubbableNumber
            value={x}
            onChange={deepLocked ? undefined : onChangeRe}
            onDelta={(ndcDelta) => applyFocusDelta(isC, 're', ndcDelta)}
            step={FOCUS_NDC_STEP}
            allowTextEdit={!deepLocked}
            format={deepLocked ? () => formatTruncatedAnchor(rawX) : (v) => v.toFixed(6)}
            onInteractionStart={() => viewportStore.getState().setInteractionState('INTERACT_SAFE')}
            onInteractionEnd={() => {
              const s = viewportStore.getState();
              s.setInteractionState('STATIC');
              s.recordNavigationSnapshot();
            }}
          />
          <span style={{ margin: '0 4px' }}>{imSign}</span>
          <ScrubbableNumber
            value={y}
            onChange={deepLocked ? undefined : onChangeIm}
            onDelta={(ndcDelta) => applyFocusDelta(isC, 'im', ndcDelta)}
            step={FOCUS_NDC_STEP}
            allowTextEdit={!deepLocked}
            format={deepLocked ? () => absImFormatted : (v) => Math.abs(v).toFixed(6)}
            onInteractionStart={() => viewportStore.getState().setInteractionState('INTERACT_SAFE')}
            onInteractionEnd={() => {
              const s = viewportStore.getState();
              s.setInteractionState('STATIC');
              s.recordNavigationSnapshot();
            }}
          />
          i )
        </span>
      </span>
    );
  };

  return (
    <div className="hud-coordinates">
      {renderCoordinate(
        parseFloat(state.anchorCr) + state.deltaCr,
        parseFloat(state.anchorCi) + state.deltaCi,
        state.anchorCr,
        state.anchorCi,
        'Focus C:',
        true,
      )}
      {renderCoordinate(
        parseFloat(state.anchorZr) + state.deltaZr,
        parseFloat(state.anchorZi) + state.deltaZi,
        state.anchorZr,
        state.anchorZi,
        'Focus Z:',
        false,
      )}
      <span className="hud-coord-row" data-testid="hud-zoom">
        <span className="hud-coord-label">Zoom:</span>
        <span className="hud-coord-values" style={{ gap: '8px' }}>
          <ScrubbableNumber
            value={state.zoom}
            onChange={
              deepLocked
                ? undefined
                : (val) => {
                    const s = viewportStore.getState();
                    s.setAnchorsAndDeltas(
                      s.anchorZr,
                      s.anchorZi,
                      s.anchorCr,
                      s.anchorCi,
                      s.deltaZr,
                      s.deltaZi,
                      s.deltaCr,
                      s.deltaCi,
                      val,
                      s.sliceAngle,
                      s.exponent,
                    );
                  }
            }
            onDelta={(log10Delta) => {
              viewportStore.getState().panAndZoom(0, 0, Math.pow(10, log10Delta), 0);
            }}
            step={ZOOM_LOG10_STEP}
            min={1e-300}
            max={5.0}
            isLogScale={true}
            allowTextEdit={!deepLocked}
            format={() => floatExpFormat(state.zoomExp, 2)}
            onInteractionStart={() => viewportStore.getState().setInteractionState('INTERACT_SAFE')}
            onInteractionEnd={() => {
              const s = viewportStore.getState();
              s.setInteractionState('STATIC');
              s.recordNavigationSnapshot();
            }}
          />
          {deepLocked && (
            <button
              type="button"
              className="hud-small-btn"
              onClick={onToggleFullPrecision}
              aria-expanded={showFullPrecision}
              data-testid="hud-full-precision-toggle"
            >
              {showFullPrecision ? 'Hide Digits ▴' : 'Full Precision ▾'}
            </button>
          )}
        </span>
      </span>
    </div>
  );
};

const HUDEquation: React.FC = () => {
  const exponent = useStore(viewportStore, (s) => s.exponent);
  const zoomExp = useStore(viewportStore, (s) => s.zoomExp);
  const setAnchorsAndDeltas = useStore(viewportStore, (s) => s.setAnchorsAndDeltas);
  const deepLocked = isDeepZoomLocked(zoomExp);

  const onChange = (val: number) => {
    if (deepLocked) return;
    const clamped = Math.max(1.0, Math.min(6.0, val));
    const s = viewportStore.getState();
    setAnchorsAndDeltas(
      s.anchorZr,
      s.anchorZi,
      s.anchorCr,
      s.anchorCi,
      s.deltaZr,
      s.deltaZi,
      s.deltaCr,
      s.deltaCi,
      s.zoomExp,
      s.sliceAngle,
      clamped,
    );
  };

  return (
    <div
      className={`hud-equation ${deepLocked ? 'is-deep-locked' : ''}`}
      title={deepLocked ? 'Deep zoom (< 1e-12) locks z² + c for Mandelbrot & Julia' : undefined}
    >
      <div style={{ display: 'flex', alignItems: 'center' }}>
        <span>
          z<sub style={{ fontSize: '10px' }}>n+1</sub>
        </span>
        <span style={{ margin: '0 6px' }}>=</span>
        <span>
          z<sub style={{ fontSize: '10px' }}>n</sub>
        </span>
        <sup
          style={{
            marginLeft: '2px',
            marginRight: '6px',
            fontSize: '12px',
            position: 'relative',
            top: '-0.4em',
            opacity: deepLocked ? 0.55 : 1.0,
            pointerEvents: deepLocked ? 'none' : 'auto',
          }}
        >
          <ScrubbableNumber
            value={exponent}
            onChange={onChange}
            step={0.01}
            format={(v) => v.toFixed(2)}
            onInteractionStart={() => viewportStore.getState().setInteractionState('INTERACT_SAFE')}
            onInteractionEnd={() => {
              const s = viewportStore.getState();
              s.setInteractionState('STATIC');
              s.recordNavigationSnapshot();
            }}
          />
        </sup>
        <span> + c</span>
      </div>
      {deepLocked && (
        <span className="hud-lock-note" data-testid="hud-equation-lock-note">
          Locked z² + c (&lt; 1e-12)
        </span>
      )}
    </div>
  );
};

const HUDLens: React.FC = () => {
  const sliceAngle = useStore(viewportStore, (s) => s.sliceAngle);
  const zoomExp = useStore(viewportStore, (s) => s.zoomExp);
  const setAnchorsAndDeltas = useStore(viewportStore, (s) => s.setAnchorsAndDeltas);
  const deepLocked = isDeepZoomLocked(zoomExp);

  const setSliceAngle = (angle: number) => {
    if (deepLocked) return;
    const s = viewportStore.getState();
    setAnchorsAndDeltas(
      s.anchorZr,
      s.anchorZi,
      s.anchorCr,
      s.anchorCi,
      s.deltaZr,
      s.deltaZi,
      s.deltaCr,
      s.deltaCi,
      s.zoomExp,
      angle,
      s.exponent,
    );
  };

  const toCPlane = () => {
    const s = viewportStore.getState();
    setAnchorsAndDeltas('0.0', '0.0', '-0.8', '0.156', 0.0, 0.0, 0.0, 0.0, 1.5, 0, s.exponent);
    viewportStore.getState().recordNavigationSnapshot();
  };

  const toZPlane = () => {
    const s = viewportStore.getState();
    setAnchorsAndDeltas(
      '0.0',
      '0.0',
      '-0.8',
      '0.156',
      0.0,
      0.0,
      0.0,
      0.0,
      1.5,
      Math.PI / 2,
      s.exponent,
    );
    viewportStore.getState().recordNavigationSnapshot();
  };

  return (
    <div
      className={`hud-lens ${deepLocked ? 'is-deep-locked' : ''}`}
      title={deepLocked ? '4D oblique slicing is locked below 1e-12' : undefined}
    >
      <div className="hud-lens-controls">
        <div className="hud-lens-labels">
          <button
            type="button"
            onClick={toCPlane}
            style={{
              background: 'none',
              border: 'none',
              padding: 0,
              cursor: 'pointer',
              color: sliceAngle < 0.1 ? '#fff' : '#888',
              transition: 'color 0.2s',
              fontSize: '10px',
              textTransform: 'uppercase',
              letterSpacing: '1px',
              fontWeight: sliceAngle < 0.1 ? 600 : 400,
            }}
          >
            C-Plane
          </button>
          <button
            type="button"
            onClick={toZPlane}
            style={{
              background: 'none',
              border: 'none',
              padding: 0,
              cursor: 'pointer',
              color: sliceAngle > Math.PI / 2 - 0.1 ? '#fff' : '#888',
              transition: 'color 0.2s',
              fontSize: '10px',
              textTransform: 'uppercase',
              letterSpacing: '1px',
              fontWeight: sliceAngle > Math.PI / 2 - 0.1 ? 600 : 400,
            }}
          >
            Z-Plane
          </button>
        </div>
        <div
          aria-disabled={deepLocked}
          data-testid="hud-lens-slider"
          style={{
            position: 'relative',
            width: '100%',
            height: '24px',
            display: 'flex',
            alignItems: 'center',
            cursor: deepLocked ? 'not-allowed' : 'grab',
            opacity: deepLocked ? 0.45 : 1.0,
            touchAction: 'none',
          }}
          onPointerDown={(e) => {
            if (deepLocked) return;
            const target = e.currentTarget;
            target.setPointerCapture(e.pointerId);
            const rect = target.getBoundingClientRect();
            const updateAngle = (clientX: number) => {
              let ratio = (clientX - rect.left) / rect.width;
              ratio = Math.max(0, Math.min(1, ratio));
              setSliceAngle(ratio * (Math.PI / 2));
            };
            updateAngle(e.clientX);
            target.style.cursor = 'grabbing';
            viewportStore.getState().setInteractionState('INTERACT_SAFE');

            const onMove = (ev: PointerEvent) => updateAngle(ev.clientX);
            const onUp = (ev: PointerEvent) => {
              target.style.cursor = 'grab';
              try {
                target.releasePointerCapture(ev.pointerId);
              } catch {
                /* ignore */
              }
              window.removeEventListener('pointermove', onMove);
              window.removeEventListener('pointerup', onUp);
              window.removeEventListener('pointercancel', onUp);
              const s = viewportStore.getState();
              s.setInteractionState('STATIC');
              s.recordNavigationSnapshot();
            };
            window.addEventListener('pointermove', onMove);
            window.addEventListener('pointerup', onUp);
            window.addEventListener('pointercancel', onUp);
          }}
        >
          <div
            style={{
              position: 'absolute',
              width: '100%',
              height: '4px',
              backgroundColor: 'rgba(255,255,255,0.1)',
              borderRadius: '2px',
              pointerEvents: 'none',
            }}
          />
          <div
            style={{
              position: 'absolute',
              left: `${(sliceAngle / (Math.PI / 2)) * 100}%`,
              top: '50%',
              transform: 'translate(-50%, -50%)',
              width: '12px',
              height: '12px',
              backgroundColor: '#4f46e5',
              borderRadius: '50%',
              boxShadow: '0 0 8px rgba(79,70,229,0.8)',
              pointerEvents: 'none',
            }}
          />
        </div>
        {deepLocked && (
          <span className="hud-lock-note" data-testid="hud-lens-lock-note">
            4D slice locked (&lt; 1e-12)
          </span>
        )}
      </div>
    </div>
  );
};

interface HUDMathInspectorProps {
  panelRef: React.RefObject<HTMLDivElement | null>;
  showFullPrecision: boolean;
  onToggleFullPrecision: () => void;
  onCloseFullPrecision: () => void;
  onClose: () => void;
}

const HUDMathInspector: React.FC<HUDMathInspectorProps> = ({
  panelRef,
  showFullPrecision,
  onToggleFullPrecision,
  onCloseFullPrecision,
  onClose,
}) => {
  const viewport = useStore(
    viewportStore,
    useShallow((s) => ({
      exponent: s.exponent,
      sliceAngle: s.sliceAngle,
      hasDeepOrbit: s.hasDeepOrbit,
      zoom: s.zoom,
      zoomExp: s.zoomExp,
      projectionMode: s.projectionMode,
      isWorkerBusy: s.isWorkerBusy,
    })),
  );
  const renderMode = useStore(renderStore, (s) => s.renderMode);
  const effectiveMode = resolveEffectiveMathMode(viewport, { renderMode }, getViewportAspect());
  const tierLabel = formatMathTierLabel(effectiveMode);
  const deepLocked = isDeepZoomLocked(viewport.zoomExp);

  return (
    <div
      id="hud-math-inspector"
      ref={panelRef}
      className="hud-math-inspector"
      data-testid="hud-math-inspector"
      role="region"
      aria-label="Math and Coordinates"
    >
      <div className="hud-inspector-header">
        <span className="hud-inspector-title">Math &amp; Coordinates</span>
        <div className="hud-inspector-header-right">
          <span
            className={`hud-tier-badge tier-${effectiveMode}`}
            data-testid="hud-math-tier-badge"
            data-math-mode={effectiveMode}
            title={`Active compute math tier: ${tierLabel}`}
          >
            {tierLabel}
          </span>
          <button
            type="button"
            className="hud-small-btn"
            onClick={onClose}
            aria-label="Close Math & Coordinates"
          >
            ✕
          </button>
        </div>
      </div>

      <div className="hud-settings-section">
        <div className="hud-settings-label">4D View Plane</div>
        <HUDLens />
      </div>

      <div className="hud-settings-section">
        <div className="hud-settings-label">Formula</div>
        <HUDEquation />
      </div>

      <div className="hud-settings-section">
        <div className="hud-settings-label">Coordinates</div>
        <HUDCoordinates
          showFullPrecision={showFullPrecision}
          onToggleFullPrecision={onToggleFullPrecision}
        />
        {deepLocked && showFullPrecision && (
          <HUDFullPrecisionPanel onClose={onCloseFullPrecision} />
        )}
      </div>
    </div>
  );
};

export interface ApeironHUDProps {
  children?: React.ReactNode;
  disabled?: boolean;
}

export const ApeironHUD: React.FC<ApeironHUDProps> = ({ children, disabled = false }) => {
  const [isMathInspectorOpen, setIsMathInspectorOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<SettingsPanelTab | null>(null);
  const [isBookmarksOpen, setIsBookmarksOpen] = useState(false);
  const [isSaveDialogOpen, setIsSaveDialogOpen] = useState(false);
  const [isLandmarkMenuOpen, setIsLandmarkMenuOpen] = useState(false);
  const [showFullPrecision, setShowFullPrecision] = useState(false);

  const isSaveDialogOpenRef = useRef(isSaveDialogOpen);
  useEffect(() => {
    isSaveDialogOpenRef.current = isSaveDialogOpen;
  }, [isSaveDialogOpen]);

  const locationPillRef = useRef<HTMLButtonElement>(null);
  const mathInspectorRef = useRef<HTMLDivElement>(null);
  const mobileMathBtnRef = useRef<HTMLButtonElement>(null);
  const landmarkMenuRef = useRef<HTMLDivElement>(null);
  const landmarkBtnRef = useRef<HTMLButtonElement>(null);
  const mobileLandmarkBtnRef = useRef<HTMLButtonElement>(null);

  const {
    zoomExp,
    interactionTool,
    projectionMode,
    exponent,
    sliceAngle,
    lastLandmarkResult,
    isHudHidden,
  } = useStore(
    viewportStore,
    useShallow((s) => ({
      zoomExp: s.zoomExp,
      interactionTool: s.interactionTool,
      projectionMode: s.projectionMode,
      exponent: s.exponent,
      sliceAngle: s.sliceAngle,
      lastLandmarkResult: s.lastLandmarkResult,
      isHudHidden: s.isHudHidden,
    })),
  );
  const isExpmap = projectionMode === 'expmap';
  const canFindLandmark =
    isPureMandelbrotPlane(exponent, sliceAngle) && projectionMode === 'planar';
  const showLandmarkPopover = isLandmarkMenuOpen && canFindLandmark;

  const diveTargetZoom =
    lastLandmarkResult?.converged && lastLandmarkResult.kind === 'nucleus'
      ? computeDiveTargetZoom(lastLandmarkResult.sizeExp)
      : null;
  const canDiveToMinibrot =
    canFindLandmark && diveTargetZoom !== null && floatExpCompare(diveTargetZoom, zoomExp) < 0;
  const formattedNucleusSize =
    lastLandmarkResult?.converged &&
    lastLandmarkResult.kind === 'nucleus' &&
    lastLandmarkResult.sizeExp &&
    Number.isFinite(lastLandmarkResult.sizeExp.mantissa) &&
    Number.isFinite(lastLandmarkResult.sizeExp.exp) &&
    lastLandmarkResult.sizeExp.mantissa > 0
      ? floatExpFormat(lastLandmarkResult.sizeExp, 1)
      : null;

  const toggleMathInspector = () => {
    const next = !isMathInspectorOpen;
    setIsMathInspectorOpen(next);
    if (next) {
      setDrawerTab(null);
      setIsBookmarksOpen(false);
      setIsLandmarkMenuOpen(false);
    }
  };

  const toggleLandmarkMenu = () => {
    if (!canFindLandmark) return;
    const next = !showLandmarkPopover;
    setIsLandmarkMenuOpen(next);
    if (next) {
      setIsMathInspectorOpen(false);
      setDrawerTab(null);
      setIsBookmarksOpen(false);
    }
  };

  const toggleBookmarks = () => {
    const next = !isBookmarksOpen;
    setIsBookmarksOpen(next);
    if (next) {
      setIsMathInspectorOpen(false);
      setDrawerTab(null);
      setIsLandmarkMenuOpen(false);
    }
  };

  const toggleSettings = () => {
    const next = drawerTab !== null ? null : 'color';
    setDrawerTab(next);
    if (next !== null) {
      setIsMathInspectorOpen(false);
      setIsBookmarksOpen(false);
      setIsLandmarkMenuOpen(false);
    }
  };

  useEffect(() => {
    if (disabled) return;
    const isEditableTarget = (target: EventTarget | null): boolean => {
      const el = target as HTMLElement | null;
      const tag = el?.tagName;
      return (
        tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(el?.isContentEditable)
      );
    };

    const stepHistory = (direction: 'back' | 'forward') => {
      const state = viewportStore.getState();
      const moved = direction === 'back' ? state.navigateBack() : state.navigateForward();
      if (moved) {
        const next = viewportStore.getState();
        promoteRenderModeForDeepZoom(next.zoomExp, next.projectionMode, getViewportAspect());
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F10') {
        e.preventDefault();
        const state = viewportStore.getState();
        state.setIsTelemetryOpen(!state.isTelemetryOpen);
        return;
      }
      if (e.key === 'Escape' && !e.defaultPrevented) {
        const state = viewportStore.getState();
        if (state.isHudHidden) {
          e.preventDefault();
          state.setIsHudHidden(false);
          exitBrowserFullscreen();
          return;
        }
      }
      if (isEditableTarget(e.target)) {
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          stepHistory('back');
          return;
        }
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          stepHistory('forward');
          return;
        }
      }
      if (e.metaKey && !e.ctrlKey && !e.altKey) {
        if (e.key === '[') {
          e.preventDefault();
          stepHistory('back');
          return;
        }
        if (e.key === ']') {
          e.preventDefault();
          stepHistory('forward');
          return;
        }
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key === 'z' || e.key === 'Z')) {
        e.preventDefault();
        stepHistory(e.shiftKey ? 'forward' : 'back');
        return;
      }
      if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && (e.key === 'y' || e.key === 'Y')) {
        e.preventDefault();
        stepHistory('forward');
        return;
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.key === 'b' || e.key === 'B') {
          const state = viewportStore.getState();
          if (state.projectionMode === 'expmap') {
            return;
          }
          e.preventDefault();
          state.setInteractionTool(state.interactionTool === 'box-zoom' ? 'pan' : 'box-zoom');
          return;
        }
        if (e.key === 'c' || e.key === 'C') {
          e.preventDefault();
          const state = renderStore.getState();
          state.setColorCycleEnabled(!state.colorCycleEnabled);
          return;
        }
        if (e.key === 'h' || e.key === 'H') {
          e.preventDefault();
          const state = viewportStore.getState();
          const nextHidden = !state.isHudHidden;
          if (nextHidden) {
            setIsMathInspectorOpen(false);
            setDrawerTab(null);
            setIsBookmarksOpen(false);
            setIsLandmarkMenuOpen(false);
          } else {
            exitBrowserFullscreen();
          }
          state.setIsHudHidden(nextHidden);
          return;
        }
        if (e.key === 'n' || e.key === 'N') {
          const state = viewportStore.getState();
          if (
            !isPureMandelbrotPlane(state.exponent, state.sliceAngle) ||
            state.projectionMode !== 'planar'
          ) {
            return;
          }
          e.preventDefault();
          setIsLandmarkMenuOpen(false);
          void engineBridge.findNucleus();
          return;
        }
        if (e.key === 'm' || e.key === 'M') {
          const state = viewportStore.getState();
          if (
            !isPureMandelbrotPlane(state.exponent, state.sliceAngle) ||
            state.projectionMode !== 'planar'
          ) {
            return;
          }
          e.preventDefault();
          setIsLandmarkMenuOpen(false);
          void engineBridge.findMisiurewicz();
          return;
        }
        if (e.key === 's' || e.key === 'S') {
          if (
            isSaveDialogOpenRef.current ||
            document.querySelector('[data-testid="bookmark-editor-dialog"]')
          ) {
            return;
          }
          e.preventDefault();
          setIsSaveDialogOpen(true);
          return;
        }
      }
    };

    const handleMouseUp = (e: MouseEvent) => {
      if (isEditableTarget(e.target)) return;
      if (e.button === 3) {
        e.preventDefault();
        stepHistory('back');
      } else if (e.button === 4) {
        e.preventDefault();
        stepHistory('forward');
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [disabled]);

  useEffect(() => {
    if (disabled || !showLandmarkPopover) return;

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (
        landmarkMenuRef.current?.contains(target) ||
        landmarkBtnRef.current?.contains(target) ||
        mobileLandmarkBtnRef.current?.contains(target)
      ) {
        return;
      }
      setIsLandmarkMenuOpen(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setIsLandmarkMenuOpen(false);
      }
    };

    window.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [disabled, showLandmarkPopover]);

  useEffect(() => {
    if (disabled || !isMathInspectorOpen) return;

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (
        mathInspectorRef.current?.contains(target) ||
        locationPillRef.current?.contains(target) ||
        mobileMathBtnRef.current?.contains(target)
      ) {
        return;
      }
      setIsMathInspectorOpen(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setIsMathInspectorOpen(false);
      }
    };

    window.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [disabled, isMathInspectorOpen]);

  return (
    <>
      {disabled ? null : isHudHidden ? (
        <button
          type="button"
          onClick={() => {
            viewportStore.getState().setIsHudHidden(false);
            exitBrowserFullscreen();
          }}
          className="hud-icon-btn hud-zen-exit-btn"
          aria-label="Show HUD (H)"
          title="Show HUD (H or Esc)"
          data-testid="hud-zen-exit-btn"
        >
          <ZenExitIcon />
        </button>
      ) : (
        <div className="hud-container">
          <div className="hud-panel">
            <div className="hud-left">
              <HUDLocationPill
                isOpen={isMathInspectorOpen}
                onToggle={toggleMathInspector}
                buttonRef={locationPillRef}
              />
              <HUDTopBarZoom />
            </div>

            <div className="hud-actions">
              <button
                type="button"
                onClick={() => {
                  const state = viewportStore.getState();
                  if (state.projectionMode === 'expmap') return;
                  state.setInteractionTool(
                    state.interactionTool === 'box-zoom' ? 'pan' : 'box-zoom',
                  );
                }}
                disabled={isExpmap}
                className={`hud-icon-btn hud-desktop-only ${!isExpmap && interactionTool === 'box-zoom' ? 'is-active' : ''}`}
                aria-label="Box-Zoom Tool (B)"
                aria-pressed={!isExpmap && interactionTool === 'box-zoom'}
                title={
                  isExpmap
                    ? 'Box-Zoom is unavailable in Exponential Map mode'
                    : interactionTool === 'box-zoom'
                      ? 'Box-Zoom Active (B to exit, Shift+Drag anytime)'
                      : 'Box-Zoom Tool (B, or Shift+Drag)'
                }
                data-testid="hud-box-zoom-btn"
              >
                <BoxZoomIcon />
              </button>

              <button
                ref={landmarkBtnRef}
                type="button"
                onClick={toggleLandmarkMenu}
                disabled={!canFindLandmark}
                className={`hud-icon-btn hud-desktop-only ${showLandmarkPopover ? 'is-active' : ''}`}
                aria-label="Find Landmark"
                aria-haspopup="menu"
                aria-expanded={showLandmarkPopover}
                title={
                  canFindLandmark
                    ? 'Find Landmark (N: Nucleus, M: Spiral Center)'
                    : 'Find Landmark requires Mandelbrot z² + c C-Plane mode'
                }
                data-testid="hud-landmark-btn"
              >
                <LandmarkIcon />
              </button>

              <button
                type="button"
                onClick={toggleBookmarks}
                className={`hud-icon-btn hud-desktop-only ${isBookmarksOpen ? 'is-active' : ''}`}
                aria-label="Location Bookmarks"
                aria-expanded={isBookmarksOpen}
                title="Location Bookmarks"
                data-testid="hud-bookmarks-btn"
              >
                <BookmarksIcon />
              </button>

              <button
                type="button"
                onClick={toggleSettings}
                className={`hud-icon-btn hud-desktop-only ${drawerTab !== null ? 'is-active' : ''}`}
                aria-label="Render Controls"
                aria-expanded={drawerTab !== null}
                title="Render Controls"
                data-testid="hud-settings-btn"
              >
                {drawerTab !== null ? <CloseIcon /> : <ControlsIcon />}
              </button>

              <button
                type="button"
                onClick={() => {
                  setIsMathInspectorOpen(false);
                  setDrawerTab(null);
                  setIsBookmarksOpen(false);
                  setIsLandmarkMenuOpen(false);
                  viewportStore.getState().setIsHudHidden(true);
                  enterBrowserFullscreen();
                }}
                className="hud-icon-btn"
                aria-label="Clean Fullscreen / Hide HUD (H)"
                title="Clean Fullscreen / Hide HUD (H)"
                data-testid="hud-zen-toggle-btn"
              >
                <ZenEnterIcon />
              </button>
            </div>
          </div>

          {lastLandmarkResult && (
            <div className="hud-overlay-tray">
              <div
                className={`hud-nucleus-status ${lastLandmarkResult.converged ? 'is-found' : 'is-not-found'}`}
                data-testid="hud-nucleus-status"
                role="status"
              >
                <span>
                  {lastLandmarkResult.converged
                    ? lastLandmarkResult.kind === 'misiurewicz'
                      ? `Spiral q=${lastLandmarkResult.preperiod}, p=${lastLandmarkResult.period}`
                      : `Nucleus P=${lastLandmarkResult.period}${formattedNucleusSize ? ` · ~${formattedNucleusSize}` : ''}`
                    : lastLandmarkResult.kind === 'misiurewicz'
                      ? 'No spiral center in view'
                      : 'No nucleus in view'}
                </span>
                {canDiveToMinibrot && (
                  <button
                    type="button"
                    className="hud-landmark-dive-btn"
                    onClick={() => {
                      void engineBridge.diveToMinibrot();
                    }}
                    data-testid="hud-landmark-dive-btn"
                    title="Zoom in to frame this minibrot"
                  >
                    Dive
                  </button>
                )}
                <button
                  type="button"
                  className="hud-nucleus-dismiss"
                  onClick={() => viewportStore.getState().setLastLandmarkResult(null)}
                  aria-label="Dismiss landmark status"
                  data-testid="hud-nucleus-status-dismiss"
                >
                  ✕
                </button>
              </div>
            </div>
          )}

          {isMathInspectorOpen && (
            <HUDMathInspector
              panelRef={mathInspectorRef}
              showFullPrecision={showFullPrecision}
              onToggleFullPrecision={() => setShowFullPrecision((prev) => !prev)}
              onCloseFullPrecision={() => setShowFullPrecision(false)}
              onClose={() => setIsMathInspectorOpen(false)}
            />
          )}

          {showLandmarkPopover && (
            <div
              ref={landmarkMenuRef}
              className="hud-landmark-popover"
              role="menu"
              aria-label="Find Landmark"
              data-testid="hud-landmark-popover"
            >
              <button
                type="button"
                role="menuitem"
                className="hud-landmark-item"
                data-testid="hud-find-nucleus-item"
                onClick={() => {
                  setIsLandmarkMenuOpen(false);
                  void engineBridge.findNucleus();
                }}
              >
                <span>Find Minibrot Nucleus</span>
                <kbd className="hud-kbd">N</kbd>
              </button>
              <button
                type="button"
                role="menuitem"
                className="hud-landmark-item"
                data-testid="hud-find-misiurewicz-item"
                onClick={() => {
                  setIsLandmarkMenuOpen(false);
                  void engineBridge.findMisiurewicz();
                }}
              >
                <span>Find Spiral Center (Misiurewicz)</span>
                <kbd className="hud-kbd">M</kbd>
              </button>
            </div>
          )}

          {drawerTab !== null && (
            <ApeironSettingsPanel
              key={drawerTab}
              initialTab={drawerTab}
              onClose={() => setDrawerTab(null)}
            />
          )}
        </div>
      )}

      {children}

      {!disabled && !isHudHidden && (
        <nav className="hud-mobile-dock" aria-label="Mobile controls" data-testid="hud-mobile-dock">
          <button
            ref={mobileMathBtnRef}
            type="button"
            className={`hud-dock-btn ${isMathInspectorOpen ? 'is-active' : ''}`}
            onClick={toggleMathInspector}
            aria-expanded={isMathInspectorOpen}
            aria-controls="hud-math-inspector"
            data-testid="hud-mobile-math-btn"
          >
            <MathIcon size={18} />
            <span>Math</span>
          </button>

          <button
            type="button"
            className={`hud-dock-btn ${isBookmarksOpen ? 'is-active' : ''}`}
            onClick={toggleBookmarks}
            aria-expanded={isBookmarksOpen}
            data-testid="hud-mobile-bookmarks-btn"
          >
            <BookmarksIcon size={18} />
            <span>Atlas</span>
          </button>

          <button
            ref={mobileLandmarkBtnRef}
            type="button"
            className={`hud-dock-btn ${showLandmarkPopover ? 'is-active' : ''}`}
            onClick={toggleLandmarkMenu}
            disabled={!canFindLandmark}
            aria-haspopup="menu"
            aria-expanded={showLandmarkPopover}
            data-testid="hud-mobile-landmark-btn"
          >
            <LandmarkIcon size={18} />
            <span>Landmark</span>
          </button>

          <button
            type="button"
            className={`hud-dock-btn ${drawerTab !== null ? 'is-active' : ''}`}
            onClick={toggleSettings}
            aria-expanded={drawerTab !== null}
            data-testid="hud-mobile-settings-btn"
          >
            <ControlsIcon size={18} />
            <span>Controls</span>
          </button>
        </nav>
      )}

      {!disabled && <OrbitLoadingOverlay />}
      {!disabled && isSaveDialogOpen && (
        <BookmarkEditorDialog mode="create" onClose={() => setIsSaveDialogOpen(false)} />
      )}
      {!disabled && !isHudHidden && isBookmarksOpen && (
        <BookmarksNavigator onClose={() => setIsBookmarksOpen(false)} />
      )}
    </>
  );
};

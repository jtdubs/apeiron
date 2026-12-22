import React, { useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { engineBridge, type ExportProgress } from '../../engine/engineBridge';
import {
  buildKfrExportFilename,
  triggerBlobDownload,
  type ImageExportFormat,
} from '../../util/imageEncode';
import { formatKfr, type KfrViewportInput } from '../../util/kfrFormat';
import { isPurePlane, viewportStore } from '../stores/viewportStore';

export type ExportResolutionPresetId = '1080p' | '4k' | '8k' | 'viewport';

const RESOLUTION_PRESETS: Array<{
  id: ExportResolutionPresetId;
  label: string;
  width?: number;
  height?: number;
}> = [
  { id: '1080p', label: '1080p (1920×1080)', width: 1920, height: 1080 },
  { id: '4k', label: '4K (3840×2160)', width: 3840, height: 2160 },
  { id: '8k', label: '8K (7680×4320)', width: 7680, height: 4320 },
  { id: 'viewport', label: 'Current Viewport' },
];

const SUPERSAMPLE_OPTIONS = [1, 4, 8, 16] as const;

type ExportStatus =
  | { kind: 'idle' }
  | { kind: 'done'; message: string }
  | { kind: 'cancelled'; message: string }
  | { kind: 'error'; message: string };

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  return 'name' in err && (err as { name?: string }).name === 'AbortError';
}

function resolveViewportFallback(): { width: number; height: number } {
  const live = engineBridge.getViewportResolution();
  if (live && live.width > 0 && live.height > 0) {
    return live;
  }
  if (typeof window !== 'undefined') {
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.floor((window.innerWidth || 1920) * dpr));
    const height = Math.max(1, Math.floor((window.innerHeight || 1080) * dpr));
    return { width, height };
  }
  return { width: 1920, height: 1080 };
}

function formatProgressText(progress: ExportProgress | null): string {
  if (!progress) return 'Preparing export…';
  switch (progress.phase) {
    case 'orbit':
      return 'Computing reference orbit…';
    case 'histogram-prepass':
      return 'Computing global histogram…';
    case 'encoding':
      return 'Encoding image…';
    case 'rendering':
      return `Rendering tile ${progress.completedTiles} / ${progress.totalTiles}`;
  }
}

function computeProgressPercent(progress: ExportProgress | null): number {
  if (!progress) return 0;
  if (progress.phase === 'orbit' || progress.phase === 'histogram-prepass') {
    return 5;
  }
  if (progress.phase === 'encoding') {
    return 98;
  }
  if (progress.totalTiles <= 0) return 0;
  return Math.min(96, Math.round((progress.completedTiles / progress.totalTiles) * 96));
}

export const ExportPanel: React.FC = () => {
  const isPurePlaneView = useStore(viewportStore, (s) => isPurePlane(s.sliceAngle));
  const [preset, setPreset] = useState<ExportResolutionPresetId>('4k');
  const [format, setFormat] = useState<ImageExportFormat>('png');
  const [webpQuality, setWebpQuality] = useState<number>(0.92);
  const [samplesPerPixel, setSamplesPerPixel] = useState<number>(4);
  const [isExporting, setIsExporting] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [status, setStatus] = useState<ExportStatus>({ kind: 'idle' });

  const abortControllerRef = useRef<AbortController | null>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, []);

  const viewportDims = preset === 'viewport' ? resolveViewportFallback() : null;
  const activePresetDef = RESOLUTION_PRESETS.find((p) => p.id === preset);
  const targetWidth =
    preset === 'viewport' ? (viewportDims?.width ?? 1920) : (activePresetDef?.width ?? 3840);
  const targetHeight =
    preset === 'viewport' ? (viewportDims?.height ?? 1080) : (activePresetDef?.height ?? 2160);

  const handleStartExport = async () => {
    if (isExporting) return;

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setIsExporting(true);
    setProgress(null);
    setStatus({ kind: 'idle' });

    try {
      const result = await engineBridge.exportStill({
        width: targetWidth,
        height: targetHeight,
        format,
        quality: format === 'webp' ? webpQuality : undefined,
        samplesPerPixel,
        signal: controller.signal,
        onProgress: (nextProgress) => {
          if (isMountedRef.current) {
            setProgress(nextProgress);
          }
        },
      });

      if (!isMountedRef.current) return;
      setStatus({ kind: 'done', message: `Saved ${result.filename}` });
    } catch (err) {
      if (!isMountedRef.current) return;
      if (isAbortError(err) || controller.signal.aborted) {
        setStatus({ kind: 'cancelled', message: 'Export cancelled' });
      } else {
        const message = err instanceof Error ? err.message : String(err);
        setStatus({ kind: 'error', message });
      }
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      if (isMountedRef.current) {
        setIsExporting(false);
      }
    }
  };

  const handleCancelExport = () => {
    abortControllerRef.current?.abort();
  };

  const handleExportKfr = async () => {
    const state = viewportStore.getState();
    let exportState: KfrViewportInput = state;

    if (state.panOffsetX.mantissa !== 0 || state.panOffsetY.mantissa !== 0) {
      const isJulia = Math.abs(state.sliceAngle - Math.PI / 2) < 1e-4;
      try {
        const rebased = await engineBridge.rebaseAnchor({
          anchorCr: state.anchorCr,
          anchorCi: state.anchorCi,
          anchorZr: state.anchorZr,
          anchorZi: state.anchorZi,
          panOffsetX: state.panOffsetX,
          panOffsetY: state.panOffsetY,
          zoomExp: state.zoomExp,
          isJulia,
        });
        if (!isMountedRef.current) return;
        exportState = {
          ...state,
          anchorCr: rebased.cr,
          anchorCi: rebased.ci,
          anchorZr: rebased.zr,
          anchorZi: rebased.zi,
          deltaCr: isJulia ? state.deltaCr : 0,
          deltaCi: isJulia ? state.deltaCi : 0,
          deltaZr: isJulia ? 0 : state.deltaZr,
          deltaZi: isJulia ? 0 : state.deltaZi,
        };
      } catch (err) {
        if (!isMountedRef.current) return;
        const message = err instanceof Error ? err.message : String(err);
        setStatus({ kind: 'error', message });
        return;
      }
    }

    const result = formatKfr(exportState);
    if (!result.ok) {
      setStatus({ kind: 'error', message: result.error });
      return;
    }
    const filename = buildKfrExportFilename(state.zoomExp);
    const blob = new Blob([result.text], { type: 'text/plain;charset=utf-8' });
    triggerBlobDownload(blob, filename);
    setStatus({ kind: 'done', message: `Saved ${filename}` });
  };

  const percent = computeProgressPercent(progress);

  return (
    <div className="hud-export-panel" data-testid="export-panel">
      <div className="hud-settings-section">
        <div className="hud-settings-label">Resolution</div>
        <select
          aria-label="Export resolution"
          data-testid="export-resolution-select"
          value={preset}
          disabled={isExporting}
          onChange={(e) => setPreset(e.target.value as ExportResolutionPresetId)}
          className="hud-settings-select"
        >
          {RESOLUTION_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.id === 'viewport' && viewportDims
                ? `Current Viewport (${viewportDims.width}×${viewportDims.height})`
                : p.label}
            </option>
          ))}
        </select>
        <div className="hud-export-meta" data-testid="export-target-dims">
          Output: {targetWidth} × {targetHeight} px
        </div>
      </div>

      <div className="hud-settings-section">
        <div className="hud-settings-label">Format</div>
        <div className="hud-export-segmented" role="group" aria-label="Image format">
          <button
            type="button"
            data-testid="export-format-png"
            disabled={isExporting}
            className={`hud-export-seg-btn ${format === 'png' ? 'is-active' : ''}`}
            onClick={() => setFormat('png')}
          >
            PNG
          </button>
          <button
            type="button"
            data-testid="export-format-webp"
            disabled={isExporting}
            className={`hud-export-seg-btn ${format === 'webp' ? 'is-active' : ''}`}
            onClick={() => setFormat('webp')}
          >
            WebP
          </button>
        </div>

        {format === 'png' && (
          <div className="hud-export-caption" data-testid="export-png-metadata-caption">
            PNG embeds scene metadata for drag-and-drop reload
          </div>
        )}

        {format === 'webp' && (
          <div className="hud-export-quality" data-testid="export-webp-quality">
            <div className="hud-settings-flex-row">
              <span>WebP Quality</span>
              <span className="hud-export-quality-val">{Math.round(webpQuality * 100)}%</span>
            </div>
            <input
              type="range"
              aria-label="WebP quality"
              data-testid="export-webp-quality-slider"
              min={0.5}
              max={1}
              step={0.01}
              value={webpQuality}
              disabled={isExporting}
              onChange={(e) => setWebpQuality(parseFloat(e.target.value))}
              className="hud-export-slider"
            />
          </div>
        )}
      </div>

      <div className="hud-settings-section">
        <div className="hud-settings-label">Supersampling</div>
        <div className="hud-export-segmented is-four" role="group" aria-label="Supersampling">
          {SUPERSAMPLE_OPTIONS.map((spp) => (
            <button
              key={spp}
              type="button"
              data-testid={`export-spp-${spp}`}
              disabled={isExporting}
              className={`hud-export-seg-btn ${samplesPerPixel === spp ? 'is-active' : ''}`}
              onClick={() => setSamplesPerPixel(spp)}
            >
              {spp}×
            </button>
          ))}
        </div>
      </div>

      {isExporting && (
        <div className="hud-export-progress-wrap" data-testid="export-progress">
          <div className="hud-settings-flex-row">
            <span>{formatProgressText(progress)}</span>
            <span>{percent}%</span>
          </div>
          <div
            className="hud-export-progress-track"
            role="progressbar"
            aria-valuenow={percent}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div className="hud-export-progress-fill" style={{ width: `${percent}%` }} />
          </div>
        </div>
      )}

      {status.kind !== 'idle' && (
        <div
          className={`hud-export-status is-${status.kind}`}
          data-testid="export-status"
          role={status.kind === 'error' ? 'alert' : 'status'}
        >
          {status.message}
        </div>
      )}

      <div className="hud-export-actions">
        {isExporting ? (
          <button
            type="button"
            data-testid="export-cancel-btn"
            className="hud-export-btn is-cancel"
            onClick={handleCancelExport}
          >
            Cancel Export
          </button>
        ) : (
          <button
            type="button"
            data-testid="export-start-btn"
            className="hud-export-btn is-primary"
            onClick={() => void handleStartExport()}
          >
            Export {format.toUpperCase()}
          </button>
        )}
        <button
          type="button"
          data-testid="export-kfr-btn"
          className="hud-export-btn is-secondary"
          disabled={!isPurePlaneView || isExporting}
          title={
            !isPurePlaneView
              ? 'Export .kfr requires a pure Mandelbrot or Julia plane (not an oblique 4D slice)'
              : 'Export Kalles Fraktaler (.kfr) location file'
          }
          onClick={() => void handleExportKfr()}
        >
          Export .kfr
        </button>
      </div>
    </div>
  );
};

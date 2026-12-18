import React from 'react';
import {
  DEEP_ZOOM_PRESETS,
  FRACTAL_FAMILY_LABELS,
  applyDeepZoomPreset,
  type DeepZoomPreset,
} from '../presets/deepZoomPresets';

interface DeepZoomBookmarksProps {
  onSelect?: (preset: DeepZoomPreset) => void;
}

export const DeepZoomBookmarks: React.FC<DeepZoomBookmarksProps> = ({ onSelect }) => {
  return (
    <div className="hud-bookmarks-list" role="list" aria-label="Deep-zoom bookmarks">
      {DEEP_ZOOM_PRESETS.map((preset) => (
        <button
          key={preset.id}
          type="button"
          className="hud-bookmark-card"
          onClick={() => {
            applyDeepZoomPreset(preset);
            onSelect?.(preset);
          }}
        >
          <div className="hud-bookmark-card-header">
            <span className="hud-bookmark-title">{preset.name}</span>
            <span className="hud-bookmark-badges">
              <span
                className={`hud-bookmark-type ${
                  preset.fractalFamily === 'julia' ? 'is-julia' : 'is-mandelbrot'
                }`}
              >
                {FRACTAL_FAMILY_LABELS[preset.fractalFamily]}
              </span>
              <span className="hud-bookmark-zoom">{preset.zoomLabel}</span>
            </span>
          </div>
          <div className="hud-bookmark-desc">{preset.description}</div>
        </button>
      ))}
    </div>
  );
};

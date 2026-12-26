import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  DEEP_ZOOM_PRESETS,
  FRACTAL_FAMILY_LABELS,
  applyDeepZoomPreset,
  filterPresets,
  type DeepZoomPreset,
  type PresetCategory,
} from '../presets/deepZoomPresets';
import './BookmarksNavigator.css';

interface BookmarksNavigatorProps {
  onClose: () => void;
}

interface CategoryTab {
  id: PresetCategory;
  label: string;
}

const CATEGORY_TABS: readonly CategoryTab[] = [
  { id: 'all', label: 'All' },
  { id: 'mandelbrot', label: 'Mandelbrot' },
  { id: 'julia', label: 'Julia' },
  { id: 'deep-zoom', label: 'Deep Zoom' },
  { id: 'extended', label: '4D & Multibrot' },
];

export const BookmarksNavigator: React.FC<BookmarksNavigatorProps> = ({ onClose }) => {
  const [category, setCategory] = useState<PresetCategory>('all');
  const [query, setQuery] = useState('');

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const categoryCounts = useMemo(() => {
    const counts: Record<PresetCategory, number> = {
      all: 0,
      saved: 0,
      mandelbrot: 0,
      julia: 0,
      'deep-zoom': 0,
      extended: 0,
    };
    for (const tab of CATEGORY_TABS) {
      counts[tab.id] = filterPresets(DEEP_ZOOM_PRESETS, { category: tab.id, query }).length;
    }
    return counts;
  }, [query]);

  const filteredPresets = useMemo(
    () => filterPresets(DEEP_ZOOM_PRESETS, { category, query }),
    [category, query],
  );

  const handleSelectPreset = (preset: DeepZoomPreset) => {
    applyDeepZoomPreset(preset);
    onClose();
  };

  const handleResetFilters = () => {
    setCategory('all');
    setQuery('');
  };

  return createPortal(
    <div
      className="bookmarks-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Location Bookmarks"
      data-testid="bookmarks-navigator"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="bookmarks-shell">
        <header className="bookmarks-header">
          <div className="bookmarks-header-top">
            <div className="bookmarks-title-group">
              <h2 className="bookmarks-title">Location Atlas</h2>
              <span className="bookmarks-subtitle">
                {filteredPresets.length} of {DEEP_ZOOM_PRESETS.length} locations
              </span>
            </div>
            <div className="bookmarks-controls-right">
              <div className="bookmarks-search-wrap">
                <svg
                  className="bookmarks-search-icon"
                  width="15"
                  height="15"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  aria-hidden="true"
                >
                  <circle cx="7" cy="7" r="4.8" />
                  <line x1="10.6" y1="10.6" x2="14.2" y2="14.2" strokeLinecap="round" />
                </svg>
                <input
                  type="search"
                  className="bookmarks-search-input"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search locations, families, tags..."
                  aria-label="Search bookmarks"
                  data-testid="bookmarks-search-input"
                />
                {query.length > 0 && (
                  <button
                    type="button"
                    className="bookmarks-search-clear"
                    onClick={() => setQuery('')}
                    aria-label="Clear search"
                    data-testid="bookmarks-search-clear"
                  >
                    ✕
                  </button>
                )}
              </div>
              <button
                type="button"
                className="bookmarks-close-btn"
                onClick={onClose}
                aria-label="Close Location Bookmarks"
                data-testid="bookmarks-close-btn"
              >
                ✕
              </button>
            </div>
          </div>

          <div className="bookmarks-tabs" role="tablist" aria-label="Bookmark categories">
            {CATEGORY_TABS.map((tab) => {
              const isActive = category === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className={`bookmarks-tab ${isActive ? 'is-active' : ''}`}
                  data-testid={`bookmarks-tab-${tab.id}`}
                  onClick={() => setCategory(tab.id)}
                >
                  <span>{tab.label}</span>
                  <span className="bookmarks-tab-count">{categoryCounts[tab.id]}</span>
                </button>
              );
            })}
          </div>
        </header>

        <div className="bookmarks-content">
          {filteredPresets.length === 0 ? (
            <div className="bookmarks-empty" data-testid="bookmarks-empty-state">
              <p className="bookmarks-empty-text">
                No locations match {query.trim() ? `"${query.trim()}"` : 'the selected category'}.
              </p>
              <button
                type="button"
                className="bookmarks-reset-btn"
                onClick={handleResetFilters}
                data-testid="bookmarks-reset-filters"
              >
                Reset filters
              </button>
            </div>
          ) : (
            <div className="bookmarks-grid" role="list" aria-label="Curated fractal locations">
              {filteredPresets.map((preset) => (
                <div key={preset.id} role="listitem" className="bookmarks-card-item">
                  <button
                    type="button"
                    className="bookmarks-card"
                    data-testid={`bookmark-card-${preset.id}`}
                    onClick={() => handleSelectPreset(preset)}
                  >
                    <div className="bookmarks-card-media">
                      <img
                        className="bookmarks-card-thumb"
                        src={`${import.meta.env.BASE_URL}${preset.thumbnailPath}`}
                        alt={preset.name}
                        width={320}
                        height={200}
                        loading="lazy"
                        decoding="async"
                      />
                    </div>
                    <div className="bookmarks-card-body">
                      <div className="bookmarks-card-header">
                        <span className="bookmarks-card-title">{preset.name}</span>
                        <span className="bookmarks-card-badges">
                          <span className={`bookmarks-card-family is-${preset.fractalFamily}`}>
                            {FRACTAL_FAMILY_LABELS[preset.fractalFamily]}
                          </span>
                          <span className="bookmarks-card-zoom">{preset.zoomLabel}</span>
                        </span>
                      </div>
                      <p className="bookmarks-card-desc">{preset.description}</p>
                    </div>
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
};

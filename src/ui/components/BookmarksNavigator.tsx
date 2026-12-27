import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from 'zustand';
import { engineBridge } from '../../engine/engineBridge';
import { userBookmarkStore, type DeletedBookmarkHandle } from '../stores/userBookmarkStore';
import {
  DEEP_ZOOM_PRESETS,
  FRACTAL_FAMILY_LABELS,
  applyDeepZoomPreset,
  filterPresets,
  resolvePresetThumbnailUrl,
  type DeepZoomPreset,
  type PresetCategory,
  type UserBookmarkPreset,
} from '../presets/deepZoomPresets';
import { BookmarkEditorDialog } from './BookmarkEditorDialog';
import './BookmarksNavigator.css';

interface BookmarksNavigatorProps {
  onClose: () => void;
}

interface CategoryTab {
  id: PresetCategory;
  label: string;
}

const UNDO_TIMEOUT_MS = 5000;

const CATEGORY_TABS: readonly CategoryTab[] = [
  { id: 'all', label: 'All' },
  { id: 'saved', label: 'Saved' },
  { id: 'mandelbrot', label: 'Mandelbrot' },
  { id: 'julia', label: 'Julia' },
  { id: 'deep-zoom', label: 'Deep Zoom' },
  { id: 'extended', label: '4D & Multibrot' },
];

const EditIcon: React.FC = () => (
  <svg
    width="13"
    height="13"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M11.3 2.7a1.5 1.5 0 0 1 2.1 2.1L5.8 12.4 2.5 13.5l1.1-3.3 7.7-7.5Z" />
  </svg>
);

const TrashIcon: React.FC = () => (
  <svg
    width="13"
    height="13"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M2.5 4.5h11" />
    <path d="M6 4.5V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5" />
    <path d="M4 4.5l.7 8.5a1 1 0 0 0 1 .9h4.6a1 1 0 0 0 1-.9l.7-8.5" />
  </svg>
);

type EditorState = { mode: 'create' } | { mode: 'edit'; bookmark: UserBookmarkPreset } | null;

export const BookmarksNavigator: React.FC<BookmarksNavigatorProps> = ({ onClose }) => {
  const [category, setCategory] = useState<PresetCategory>('all');
  const [query, setQuery] = useState('');
  const [editorState, setEditorState] = useState<EditorState>(null);
  const [undoBanner, setUndoBanner] = useState<{ id: string; name: string } | null>(null);

  const userBookmarks = useStore(userBookmarkStore, (s) => s.bookmarks);
  const isMountedRef = useRef(true);
  const pendingUndoRef = useRef<{ handle: DeletedBookmarkHandle; timerId: number } | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    void userBookmarkStore.getState().hydrate();
    return () => {
      isMountedRef.current = false;
      const pending = pendingUndoRef.current;
      if (pending) {
        window.clearTimeout(pending.timerId);
        pending.handle.finalizeRevoke();
        pendingUndoRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const allPresets = useMemo<readonly DeepZoomPreset[]>(
    () => [...userBookmarks, ...DEEP_ZOOM_PRESETS],
    [userBookmarks],
  );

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
      counts[tab.id] = filterPresets(allPresets, { category: tab.id, query }).length;
    }
    return counts;
  }, [allPresets, query]);

  const filteredPresets = useMemo(
    () => filterPresets(allPresets, { category, query }),
    [allPresets, category, query],
  );

  const finalizePendingUndo = useCallback(() => {
    const pending = pendingUndoRef.current;
    if (!pending) return;
    window.clearTimeout(pending.timerId);
    pending.handle.finalizeRevoke();
    pendingUndoRef.current = null;
    if (isMountedRef.current) {
      setUndoBanner(null);
    }
  }, []);

  const handleDeleteBookmark = useCallback(
    async (bookmark: UserBookmarkPreset) => {
      finalizePendingUndo();
      const handle = await userBookmarkStore
        .getState()
        .deleteBookmark(bookmark.id, { deferRevoke: true });
      if (!handle) return;
      if (!isMountedRef.current) {
        handle.finalizeRevoke();
        return;
      }

      const timerId = window.setTimeout(() => {
        finalizePendingUndo();
      }, UNDO_TIMEOUT_MS);

      pendingUndoRef.current = { handle, timerId };
      setUndoBanner({ id: handle.preset.id, name: handle.preset.name });
    },
    [finalizePendingUndo],
  );

  const handleUndoDelete = useCallback(async () => {
    const pending = pendingUndoRef.current;
    if (!pending) return;
    window.clearTimeout(pending.timerId);
    pendingUndoRef.current = null;
    setUndoBanner(null);
    await userBookmarkStore.getState().restoreBookmark(pending.handle.record);
  }, []);

  const handleSelectPreset = (preset: DeepZoomPreset) => {
    const res = engineBridge.getViewportResolution();
    const aspect = res && res.height > 0 ? res.width / res.height : 1.0;
    applyDeepZoomPreset(preset, aspect);
    onClose();
  };

  const handleResetFilters = () => {
    setCategory('all');
    setQuery('');
  };

  const isSavedEmptyState =
    category === 'saved' && query.trim() === '' && filteredPresets.length === 0;

  return (
    <>
      {createPortal(
        <div
          className={`bookmarks-overlay ${editorState ? 'is-obscured' : ''}`}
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
                    {filteredPresets.length} of {allPresets.length} locations
                  </span>
                </div>
                <div className="bookmarks-controls-right">
                  <button
                    type="button"
                    className="bookmarks-save-btn"
                    onClick={() => setEditorState({ mode: 'create' })}
                    data-testid="bookmarks-save-current-btn"
                  >
                    + Save Current View
                  </button>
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
              {isSavedEmptyState ? (
                <div className="bookmarks-empty" data-testid="bookmarks-saved-empty-state">
                  <p className="bookmarks-empty-text">
                    No saved bookmarks yet — press S while exploring or save the current view.
                  </p>
                  <button
                    type="button"
                    className="bookmarks-reset-btn"
                    onClick={() => setEditorState({ mode: 'create' })}
                    data-testid="bookmarks-empty-save-btn"
                  >
                    + Save Current View
                  </button>
                </div>
              ) : filteredPresets.length === 0 ? (
                <div className="bookmarks-empty" data-testid="bookmarks-empty-state">
                  <p className="bookmarks-empty-text">
                    No locations match{' '}
                    {query.trim() ? `"${query.trim()}"` : 'the selected category'}.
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
                <div className="bookmarks-grid" role="list" aria-label="Fractal locations">
                  {filteredPresets.map((preset) => {
                    const thumbUrl = resolvePresetThumbnailUrl(preset, import.meta.env.BASE_URL);
                    const isUserBookmark = preset.source === 'user';
                    const hasDescription = preset.description.trim().length > 0;
                    return (
                      <div key={preset.id} role="listitem" className="bookmarks-card-item">
                        <button
                          type="button"
                          className="bookmarks-card"
                          data-testid={`bookmark-card-${preset.id}`}
                          onClick={() => handleSelectPreset(preset)}
                        >
                          <div className="bookmarks-card-media">
                            {thumbUrl ? (
                              <img
                                className="bookmarks-card-thumb"
                                src={thumbUrl}
                                alt={preset.name}
                                width={320}
                                height={200}
                                loading="lazy"
                                decoding="async"
                              />
                            ) : (
                              <div
                                className="bookmarks-card-thumb-placeholder"
                                data-testid={`bookmark-thumb-placeholder-${preset.id}`}
                                aria-hidden="true"
                              >
                                <span className="bookmarks-card-thumb-placeholder-glyph">✦</span>
                              </div>
                            )}
                          </div>
                          <div className="bookmarks-card-body">
                            <div className="bookmarks-card-header">
                              <span className="bookmarks-card-title">{preset.name}</span>
                              <span className="bookmarks-card-badges">
                                {isUserBookmark && (
                                  <span
                                    className="bookmarks-card-saved-pill"
                                    data-testid={`bookmark-saved-badge-${preset.id}`}
                                  >
                                    Saved
                                  </span>
                                )}
                                <span
                                  className={`bookmarks-card-family is-${preset.fractalFamily}`}
                                >
                                  {FRACTAL_FAMILY_LABELS[preset.fractalFamily]}
                                </span>
                                <span className="bookmarks-card-zoom">{preset.zoomLabel}</span>
                              </span>
                            </div>
                            {hasDescription && (
                              <p className="bookmarks-card-desc">{preset.description}</p>
                            )}
                          </div>
                        </button>

                        {isUserBookmark && (
                          <div className="bookmarks-card-actions">
                            <button
                              type="button"
                              className="bookmarks-card-action-btn"
                              aria-label={`Edit ${preset.name}`}
                              title="Edit bookmark"
                              data-testid={`bookmark-edit-${preset.id}`}
                              onClick={() =>
                                setEditorState({
                                  mode: 'edit',
                                  bookmark: preset as UserBookmarkPreset,
                                })
                              }
                            >
                              <EditIcon />
                            </button>
                            <button
                              type="button"
                              className="bookmarks-card-action-btn is-danger"
                              aria-label={`Delete ${preset.name}`}
                              title="Delete bookmark"
                              data-testid={`bookmark-delete-${preset.id}`}
                              onClick={() =>
                                void handleDeleteBookmark(preset as UserBookmarkPreset)
                              }
                            >
                              <TrashIcon />
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {undoBanner && (
              <div
                className="bookmarks-undo-toast"
                role="status"
                aria-live="polite"
                data-testid="bookmarks-undo-toast"
              >
                <span className="bookmarks-undo-text">Deleted &ldquo;{undoBanner.name}&rdquo;</span>
                <span className="bookmarks-undo-sep" aria-hidden="true">
                  ·
                </span>
                <button
                  type="button"
                  className="bookmarks-undo-btn"
                  onClick={() => void handleUndoDelete()}
                  data-testid="bookmarks-undo-btn"
                >
                  Undo
                </button>
              </div>
            )}
          </div>
        </div>,
        document.body,
      )}

      {editorState &&
        (editorState.mode === 'create' ? (
          <BookmarkEditorDialog mode="create" onClose={() => setEditorState(null)} />
        ) : (
          <BookmarkEditorDialog
            mode="edit"
            bookmark={editorState.bookmark}
            onClose={() => setEditorState(null)}
          />
        ))}
    </>
  );
};

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { engineBridge } from '../../engine/engineBridge';
import { viewportStore } from '../stores/viewportStore';
import { userBookmarkStore } from '../stores/userBookmarkStore';
import {
  FRACTAL_FAMILY_LABELS,
  buildDefaultBookmarkTitle,
  classifyFractalFamily,
  foldViewportCoordinates,
  formatBookmarkZoomLabel,
  resolvePresetThumbnailUrl,
  type FoldedViewportCoordinates,
  type UserBookmarkPreset,
} from '../presets/deepZoomPresets';
import './BookmarkEditorDialog.css';

export type BookmarkEditorDialogProps =
  | {
      mode: 'create';
      onClose: () => void;
      onSaved?: (bookmark: UserBookmarkPreset) => void;
    }
  | {
      mode: 'edit';
      bookmark: UserBookmarkPreset;
      onClose: () => void;
      onSaved?: (bookmark: UserBookmarkPreset) => void;
    };

type CaptureStatus = 'idle' | 'loading' | 'ready' | 'failed';

export const BookmarkEditorDialog: React.FC<BookmarkEditorDialogProps> = (props) => {
  const { mode, onClose, onSaved } = props;
  const editBookmark = mode === 'edit' ? props.bookmark : null;

  const [snapshot] = useState(() => (mode === 'create' ? viewportStore.getState() : null));
  const [title, setTitle] = useState(() =>
    editBookmark
      ? editBookmark.name
      : snapshot
        ? buildDefaultBookmarkTitle(snapshot)
        : 'Saved Location',
  );
  const [description, setDescription] = useState(() =>
    editBookmark ? editBookmark.description : '',
  );
  const [captureStatus, setCaptureStatus] = useState<CaptureStatus>(() =>
    mode === 'create' ? 'loading' : 'idle',
  );
  const [previewUrl, setPreviewUrl] = useState<string | null>(() =>
    editBookmark ? resolvePresetThumbnailUrl(editBookmark, import.meta.env.BASE_URL) : null,
  );
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const titleInputRef = useRef<HTMLInputElement>(null);
  const isMountedRef = useRef(true);
  const capturedBlobRef = useRef<Blob | null>(null);
  const thumbPromiseRef = useRef<Promise<Blob | null> | null>(null);
  const foldPromiseRef = useRef<Promise<FoldedViewportCoordinates> | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    const input = titleInputRef.current;
    if (input) {
      input.focus();
      input.select();
    }
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Capture-phase Escape handler ensures dismissing the editor never closes
  // an underlying BookmarksNavigator or exits Zen mode.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [onClose]);

  useEffect(() => {
    if (mode !== 'create' || !snapshot) {
      return;
    }

    let cancelled = false;
    let tempObjectUrl: string | null = null;
    const controller = new AbortController();

    const foldPromise = foldViewportCoordinates(snapshot, (input) =>
      engineBridge.rebaseAnchor(input),
    );
    foldPromiseRef.current = foldPromise;

    const thumbPromise: Promise<Blob | null> = engineBridge
      .captureThumbnail({ signal: controller.signal })
      .then((res) => {
        if (cancelled) {
          return null;
        }
        capturedBlobRef.current = res.blob;
        if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
          tempObjectUrl = URL.createObjectURL(res.blob);
          setPreviewUrl(tempObjectUrl);
        }
        setCaptureStatus('ready');
        return res.blob;
      })
      .catch(() => {
        if (!cancelled) {
          capturedBlobRef.current = null;
          setCaptureStatus('failed');
        }
        return null;
      });
    thumbPromiseRef.current = thumbPromise;

    return () => {
      cancelled = true;
      controller.abort();
      if (
        tempObjectUrl &&
        typeof URL !== 'undefined' &&
        typeof URL.revokeObjectURL === 'function'
      ) {
        URL.revokeObjectURL(tempObjectUrl);
      }
    };
  }, [mode, snapshot]);

  const fractalFamily = editBookmark
    ? editBookmark.fractalFamily
    : snapshot
      ? classifyFractalFamily(snapshot.sliceAngle, snapshot.exponent)
      : 'mandelbrot';

  const zoomLabel = editBookmark
    ? editBookmark.zoomLabel
    : snapshot
      ? formatBookmarkZoomLabel(snapshot.zoomExp)
      : '1.5e+0';

  const canSave = title.trim().length > 0 && !isSaving;

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!canSave) return;

    setIsSaving(true);
    setSaveError(null);

    try {
      if (mode === 'edit' && editBookmark) {
        const updated = await userBookmarkStore.getState().updateBookmark(editBookmark.id, {
          name: title.trim(),
          description: description.trim(),
        });
        if (!isMountedRef.current) return;
        if (updated) {
          onSaved?.(updated);
        }
        onClose();
        return;
      }

      if (!snapshot) return;

      const coords = foldPromiseRef.current
        ? await foldPromiseRef.current
        : await foldViewportCoordinates(snapshot, (input) => engineBridge.rebaseAnchor(input));
      if (!isMountedRef.current) return;

      let thumbnailBlob = capturedBlobRef.current;
      if (thumbnailBlob === null && thumbPromiseRef.current) {
        thumbnailBlob = await thumbPromiseRef.current;
      }
      if (!isMountedRef.current) return;

      const created = await userBookmarkStore.getState().addBookmark({
        name: title.trim(),
        description: description.trim(),
        anchorZr: coords.anchorZr,
        anchorZi: coords.anchorZi,
        anchorCr: coords.anchorCr,
        anchorCi: coords.anchorCi,
        zoomExp: snapshot.zoomExp,
        sliceAngle: snapshot.sliceAngle,
        exponent: snapshot.exponent,
        roll: snapshot.roll,
        projectionMode: snapshot.projectionMode,
        thumbnailBlob,
      });

      if (!isMountedRef.current) return;
      onSaved?.(created);
      onClose();
    } catch (err) {
      if (!isMountedRef.current) return;
      setSaveError(err instanceof Error ? err.message : 'Failed to save bookmark');
      setIsSaving(false);
    }
  };

  return createPortal(
    <div
      className="bookmark-editor-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="bookmark-editor-heading"
      data-testid="bookmark-editor-dialog"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="bookmark-editor-shell">
        <header className="bookmark-editor-header">
          <h2 id="bookmark-editor-heading" className="bookmark-editor-heading">
            {mode === 'create' ? 'Save Bookmark' : 'Edit Bookmark'}
          </h2>
          <button
            type="button"
            className="bookmark-editor-close"
            onClick={onClose}
            aria-label="Close bookmark editor"
            data-testid="bookmark-editor-close-btn"
          >
            ✕
          </button>
        </header>

        <form className="bookmark-editor-form" onSubmit={handleSubmit}>
          <div className="bookmark-editor-preview">
            {mode === 'create' && captureStatus === 'loading' ? (
              <div
                className="bookmark-editor-shimmer"
                data-testid="bookmark-editor-thumb-loading"
                role="status"
                aria-label="Capturing thumbnail preview"
              >
                <span>Capturing preview…</span>
              </div>
            ) : previewUrl ? (
              <img
                className="bookmark-editor-thumb"
                src={previewUrl}
                alt={title.trim() || 'Bookmark preview'}
                width={320}
                height={200}
                data-testid="bookmark-editor-thumb-img"
              />
            ) : (
              <div
                className="bookmark-editor-placeholder"
                data-testid="bookmark-editor-thumb-placeholder"
              >
                <span className="bookmark-editor-placeholder-title">No preview available</span>
                <span className="bookmark-editor-placeholder-sub">
                  Coordinates will still be saved
                </span>
              </div>
            )}

            <div className="bookmark-editor-meta-badges">
              <span
                className={`bookmark-editor-family is-${fractalFamily}`}
                data-testid="bookmark-editor-family-badge"
              >
                {FRACTAL_FAMILY_LABELS[fractalFamily]}
              </span>
              <span className="bookmark-editor-zoom-badge" data-testid="bookmark-editor-zoom-badge">
                {zoomLabel}
              </span>
            </div>
          </div>

          <label className="bookmark-editor-field">
            <span className="bookmark-editor-label">Title</span>
            <input
              ref={titleInputRef}
              type="text"
              className="bookmark-editor-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={80}
              placeholder="Name this location"
              required
              data-testid="bookmark-editor-title-input"
            />
          </label>

          <label className="bookmark-editor-field">
            <span className="bookmark-editor-label">
              Description <span className="bookmark-editor-optional">(optional)</span>
            </span>
            <textarea
              className="bookmark-editor-textarea"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={240}
              rows={3}
              placeholder="Add notes about this spiral, minibrot, or view..."
              data-testid="bookmark-editor-description-input"
            />
          </label>

          {saveError && (
            <div className="bookmark-editor-error" role="alert" data-testid="bookmark-editor-error">
              {saveError}
            </div>
          )}

          <div className="bookmark-editor-actions">
            <button
              type="button"
              className="bookmark-editor-btn is-secondary"
              onClick={onClose}
              data-testid="bookmark-editor-cancel-btn"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="bookmark-editor-btn is-primary"
              disabled={!canSave}
              data-testid="bookmark-editor-save-btn"
            >
              {isSaving ? 'Saving…' : mode === 'create' ? 'Save Bookmark' : 'Save Changes'}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
};

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  importSceneFromFile,
  importSceneFromText,
  type SceneImportResult,
} from '../../util/sceneImport';
import './SceneDropOverlay.css';

const TOAST_AUTO_DISMISS_MS = 4000;

interface ImportToastState {
  kind: 'success' | 'error';
  message: string;
  warning?: string;
}

function isFileDrag(e: DragEvent): boolean {
  const types = e.dataTransfer?.types;
  if (!types) return false;
  return Array.from(types).includes('Files');
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  return target.isContentEditable;
}

export const SceneDropOverlay: React.FC = () => {
  const [isDragging, setIsDragging] = useState(false);
  const [toast, setToast] = useState<ImportToastState | null>(null);

  const dragDepthRef = useRef(0);
  const toastTimerRef = useRef<number | null>(null);
  const isMountedRef = useRef(true);

  const clearToastTimer = useCallback(() => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
  }, []);

  const dismissToast = useCallback(() => {
    clearToastTimer();
    setToast(null);
  }, [clearToastTimer]);

  const showResultToast = useCallback(
    (result: SceneImportResult) => {
      if (!isMountedRef.current) return;
      clearToastTimer();
      setToast({
        kind: result.ok ? 'success' : 'error',
        message: result.message,
        ...(result.ok && result.warning ? { warning: result.warning } : {}),
      });
      toastTimerRef.current = window.setTimeout(() => {
        if (isMountedRef.current) {
          setToast(null);
        }
        toastTimerRef.current = null;
      }, TOAST_AUTO_DISMISS_MS);
    },
    [clearToastTimer],
  );

  useEffect(() => {
    isMountedRef.current = true;

    const handleDragEnter = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      dragDepthRef.current += 1;
      if (dragDepthRef.current === 1) {
        setIsDragging(true);
      }
    };

    const handleDragOver = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = 'copy';
      }
    };

    const handleDragLeave = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setIsDragging(false);
      }
    };

    const handleDrop = (e: DragEvent) => {
      const hasFiles = isFileDrag(e) || (e.dataTransfer?.files?.length ?? 0) > 0;
      dragDepthRef.current = 0;
      setIsDragging(false);
      if (!hasFiles) return;

      e.preventDefault();
      const file = e.dataTransfer?.files?.[0];
      if (!file) return;

      void importSceneFromFile(file).then((result) => {
        showResultToast(result);
      });
    };

    const handleBlur = () => {
      if (dragDepthRef.current !== 0) {
        dragDepthRef.current = 0;
        setIsDragging(false);
      }
    };

    const handlePaste = (e: ClipboardEvent) => {
      if (isEditableTarget(e.target)) return;
      const clipboardData = e.clipboardData;
      if (!clipboardData) return;

      if (clipboardData.files && clipboardData.files.length > 0) {
        const file = clipboardData.files[0];
        e.preventDefault();
        void importSceneFromFile(file).then((result) => {
          showResultToast(result);
        });
        return;
      }

      const text = clipboardData.getData('text/plain');
      if (!text) return;

      const result = importSceneFromText(text);
      if (result === null) return;

      e.preventDefault();
      showResultToast(result);
    };

    window.addEventListener('dragenter', handleDragEnter);
    window.addEventListener('dragover', handleDragOver);
    window.addEventListener('dragleave', handleDragLeave);
    window.addEventListener('drop', handleDrop);
    window.addEventListener('blur', handleBlur);
    window.addEventListener('paste', handlePaste);

    return () => {
      isMountedRef.current = false;
      clearToastTimer();
      window.removeEventListener('dragenter', handleDragEnter);
      window.removeEventListener('dragover', handleDragOver);
      window.removeEventListener('dragleave', handleDragLeave);
      window.removeEventListener('drop', handleDrop);
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('paste', handlePaste);
    };
  }, [clearToastTimer, showResultToast]);

  if (!isDragging && !toast) {
    return null;
  }

  return (
    <>
      {isDragging && (
        <div className="scene-drop-overlay" data-testid="scene-drop-overlay" aria-live="polite">
          <div className="scene-drop-card">
            <div className="scene-drop-title">Drop Apeiron PNG or .kfr location file</div>
            <div className="scene-drop-subtitle">
              Restores full scene from Apeiron PNGs or jumps to Kalles Fraktaler coordinates
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div
          className={`scene-import-toast is-${toast.kind}`}
          data-testid="scene-import-toast"
          role={toast.kind === 'error' ? 'alert' : 'status'}
        >
          <div className="scene-import-toast-body">
            <span className="scene-import-toast-message">{toast.message}</span>
            {toast.warning && <span className="scene-import-toast-warning">{toast.warning}</span>}
          </div>
          <button
            type="button"
            className="scene-import-toast-dismiss"
            data-testid="scene-import-toast-dismiss"
            aria-label="Dismiss notification"
            onClick={dismissToast}
          >
            ✕
          </button>
        </div>
      )}
    </>
  );
};

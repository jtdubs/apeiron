import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, cleanup, waitFor, act } from '@testing-library/react';
import { BookmarkEditorDialog } from '../BookmarkEditorDialog';
import {
  engineBridge,
  type CaptureThumbnailOptions,
  type CaptureThumbnailResult,
} from '../../../engine/engineBridge';
import { viewportStore } from '../../stores/viewportStore';
import { userBookmarkStore } from '../../stores/userBookmarkStore';
import { floatExpFromNumber, floatExpFromPowerOf10 } from '../../../util/floatExp';

describe('BookmarkEditorDialog', () => {
  let createObjectUrlSpy: ReturnType<typeof vi.spyOn>;
  let revokeObjectUrlSpy: ReturnType<typeof vi.spyOn>;
  let urlCounter = 0;

  beforeEach(() => {
    urlCounter = 0;
    userBookmarkStore.getState().resetForTests();
    viewportStore.setState({
      anchorZr: '0.0',
      anchorZi: '0.0',
      anchorCr: '-0.75',
      anchorCi: '0.1',
      deltaZr: 0,
      deltaZi: 0,
      deltaCr: 0,
      deltaCi: 0,
      panOffsetX: floatExpFromNumber(0),
      panOffsetY: floatExpFromNumber(0),
      zoom: 1e-6,
      zoomExp: floatExpFromPowerOf10(-6, 1.0),
      sliceAngle: 0,
      exponent: 2.0,
      roll: 0.25,
      projectionMode: 'planar',
      lastLandmarkResult: null,
    });

    createObjectUrlSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockImplementation(() => `blob:test-preview-${++urlCounter}`);
    revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  });

  afterEach(() => {
    engineBridge.unregister();
    userBookmarkStore.getState().resetForTests();
    cleanup();
    vi.restoreAllMocks();
  });

  it('captures thumbnail asynchronously, pre-fills default title, and saves bookmark with blank description', async () => {
    let resolveThumb!: (res: CaptureThumbnailResult) => void;
    const captureThumbnail = vi.fn(
      () =>
        new Promise<CaptureThumbnailResult>((resolve) => {
          resolveThumb = resolve;
        }),
    );

    engineBridge.register({
      findNucleus: vi.fn().mockResolvedValue(undefined),
      findMisiurewicz: vi.fn().mockResolvedValue(undefined),
      diveToMinibrot: vi.fn().mockResolvedValue(undefined),
      exportStill: vi.fn().mockResolvedValue({ filename: 'test.png' }),
      captureThumbnail,
      rebaseAnchor: vi.fn().mockResolvedValue({ cr: '-0.75', ci: '0.1', zr: '0.0', zi: '0.0' }),
      getViewportResolution: vi.fn().mockReturnValue({ width: 1280, height: 800 }),
    });

    const onClose = vi.fn();
    const onSaved = vi.fn();
    const { getByTestId, queryByTestId } = render(
      <BookmarkEditorDialog mode="create" onClose={onClose} onSaved={onSaved} />,
    );

    const dialog = getByTestId('bookmark-editor-dialog');
    expect(dialog.parentElement).toBe(document.body);
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');

    // Loading shimmer shown while capture is in flight
    expect(getByTestId('bookmark-editor-thumb-loading')).not.toBeNull();
    expect(getByTestId('bookmark-editor-family-badge').textContent).toBe('Mandelbrot');
    expect(getByTestId('bookmark-editor-zoom-badge').textContent).toBe('1.0e-6');

    const titleInput = getByTestId('bookmark-editor-title-input') as HTMLInputElement;
    expect(titleInput.value).toBe('Mandelbrot · 1.0e-6');
    expect(titleInput.maxLength).toBe(80);

    const descInput = getByTestId('bookmark-editor-description-input') as HTMLTextAreaElement;
    expect(descInput.value).toBe('');
    expect(descInput.maxLength).toBe(240);

    // Resolve thumbnail capture
    const blob = new Blob(['webp-data'], { type: 'image/webp' });
    await act(async () => {
      resolveThumb({ blob, width: 320, height: 200 });
    });

    await waitFor(() => {
      expect(queryByTestId('bookmark-editor-thumb-loading')).toBeNull();
      expect(getByTestId('bookmark-editor-thumb-img').getAttribute('src')).toBe(
        'blob:test-preview-1',
      );
    });

    // Submit with default title and blank description
    fireEvent.click(getByTestId('bookmark-editor-save-btn'));

    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    const saved = userBookmarkStore.getState().bookmarks;
    expect(saved).toHaveLength(1);
    expect(saved[0].name).toBe('Mandelbrot · 1.0e-6');
    expect(saved[0].description).toBe('');
    expect(saved[0].anchorCr).toBe('-0.75');
    expect(saved[0].roll).toBeCloseTo(0.25);
    expect(saved[0].thumbnailUrl).toBe('blob:test-preview-2');
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(2);
  });

  it('shows fallback placeholder and still allows saving when thumbnail capture fails', async () => {
    engineBridge.register({
      findNucleus: vi.fn().mockResolvedValue(undefined),
      findMisiurewicz: vi.fn().mockResolvedValue(undefined),
      diveToMinibrot: vi.fn().mockResolvedValue(undefined),
      exportStill: vi.fn().mockResolvedValue({ filename: 'test.png' }),
      captureThumbnail: vi.fn().mockRejectedValue(new Error('GPU busy')),
      rebaseAnchor: vi.fn().mockResolvedValue({ cr: '-0.75', ci: '0.1', zr: '0.0', zi: '0.0' }),
      getViewportResolution: vi.fn().mockReturnValue({ width: 1280, height: 800 }),
    });

    const onClose = vi.fn();
    const { getByTestId } = render(<BookmarkEditorDialog mode="create" onClose={onClose} />);

    await waitFor(() => {
      expect(getByTestId('bookmark-editor-thumb-placeholder')).not.toBeNull();
    });

    fireEvent.change(getByTestId('bookmark-editor-title-input'), {
      target: { value: 'Fallback Location' },
    });
    fireEvent.click(getByTestId('bookmark-editor-save-btn'));

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    const saved = userBookmarkStore.getState().bookmarks;
    expect(saved).toHaveLength(1);
    expect(saved[0].name).toBe('Fallback Location');
    expect(saved[0].thumbnailUrl).toBeUndefined();
  });

  it('aborts in-flight thumbnail capture and revokes preview URL on unmount', async () => {
    let receivedSignal: AbortSignal | undefined;
    const captureThumbnail = vi.fn((options?: CaptureThumbnailOptions) => {
      receivedSignal = options?.signal;
      return new Promise<CaptureThumbnailResult>(() => {
        /* never resolves */
      });
    });

    engineBridge.register({
      findNucleus: vi.fn().mockResolvedValue(undefined),
      findMisiurewicz: vi.fn().mockResolvedValue(undefined),
      diveToMinibrot: vi.fn().mockResolvedValue(undefined),
      exportStill: vi.fn().mockResolvedValue({ filename: 'test.png' }),
      captureThumbnail,
      rebaseAnchor: vi.fn().mockResolvedValue({ cr: '-0.75', ci: '0.1', zr: '0.0', zi: '0.0' }),
      getViewportResolution: vi.fn().mockReturnValue({ width: 1280, height: 800 }),
    });

    const { unmount } = render(<BookmarkEditorDialog mode="create" onClose={vi.fn()} />);
    expect(receivedSignal).toBeDefined();
    expect(receivedSignal!.aborted).toBe(false);

    unmount();
    expect(receivedSignal!.aborted).toBe(true);
    expect(revokeObjectUrlSpy).not.toHaveBeenCalled();
  });

  it('does not persist a bookmark if cancelled/unmounted while Save is awaiting thumbnail capture', async () => {
    let resolveThumb!: (res: CaptureThumbnailResult) => void;
    const captureThumbnail = vi.fn(
      () =>
        new Promise<CaptureThumbnailResult>((resolve) => {
          resolveThumb = resolve;
        }),
    );

    engineBridge.register({
      findNucleus: vi.fn().mockResolvedValue(undefined),
      findMisiurewicz: vi.fn().mockResolvedValue(undefined),
      diveToMinibrot: vi.fn().mockResolvedValue(undefined),
      exportStill: vi.fn().mockResolvedValue({ filename: 'test.png' }),
      captureThumbnail,
      rebaseAnchor: vi.fn().mockResolvedValue({ cr: '-0.75', ci: '0.1', zr: '0.0', zi: '0.0' }),
      getViewportResolution: vi.fn().mockReturnValue({ width: 1280, height: 800 }),
    });

    const onClose = vi.fn();
    const onSaved = vi.fn();
    const { getByTestId, unmount } = render(
      <BookmarkEditorDialog mode="create" onClose={onClose} onSaved={onSaved} />,
    );

    // Click Save while thumbnail capture is still pending
    fireEvent.click(getByTestId('bookmark-editor-save-btn'));

    // Unmount (simulate cancel/Escape) before thumbnail resolves
    unmount();

    // Now resolve the in-flight capture and flush microtasks
    await act(async () => {
      resolveThumb({
        blob: new Blob(['late-thumb'], { type: 'image/webp' }),
        width: 320,
        height: 200,
      });
      await Promise.resolve();
    });

    expect(userBookmarkStore.getState().bookmarks).toHaveLength(0);
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('edits an existing user bookmark, disables Save on blank title, and persists updated metadata', async () => {
    const existing = await userBookmarkStore.getState().addBookmark({
      name: 'Original Title',
      description: 'Original notes',
      anchorZr: '0.0',
      anchorZi: '0.0',
      anchorCr: '-0.5',
      anchorCi: '0.0',
      zoomExp: floatExpFromNumber(1.5),
      sliceAngle: 0,
      exponent: 2.0,
      roll: 0,
      projectionMode: 'planar',
      thumbnailBlob: new Blob(['img'], { type: 'image/webp' }),
    });

    const onClose = vi.fn();
    const { getByTestId } = render(
      <BookmarkEditorDialog mode="edit" bookmark={existing} onClose={onClose} />,
    );

    const titleInput = getByTestId('bookmark-editor-title-input') as HTMLInputElement;
    const descInput = getByTestId('bookmark-editor-description-input') as HTMLTextAreaElement;
    const saveBtn = getByTestId('bookmark-editor-save-btn') as HTMLButtonElement;

    expect(titleInput.value).toBe('Original Title');
    expect(descInput.value).toBe('Original notes');
    expect(getByTestId('bookmark-editor-thumb-img').getAttribute('src')).toBe(
      existing.thumbnailUrl,
    );

    // Whitespace-only title disables Save
    fireEvent.change(titleInput, { target: { value: '   ' } });
    expect(saveBtn.disabled).toBe(true);

    // Valid title + cleared description persists cleanly
    fireEvent.change(titleInput, { target: { value: 'Renamed Spiral' } });
    fireEvent.change(descInput, { target: { value: 'Updated notes' } });
    expect(saveBtn.disabled).toBe(false);

    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    const updated = userBookmarkStore.getState().bookmarks.find((b) => b.id === existing.id)!;
    expect(updated.name).toBe('Renamed Spiral');
    expect(updated.description).toBe('Updated notes');
  });

  it('stops Escape in capture phase so underlying bubble-phase listeners are not triggered', () => {
    engineBridge.register({
      findNucleus: vi.fn().mockResolvedValue(undefined),
      findMisiurewicz: vi.fn().mockResolvedValue(undefined),
      diveToMinibrot: vi.fn().mockResolvedValue(undefined),
      exportStill: vi.fn().mockResolvedValue({ filename: 'test.png' }),
      captureThumbnail: vi.fn().mockRejectedValue(new Error('skip')),
      rebaseAnchor: vi.fn().mockResolvedValue({ cr: '-0.75', ci: '0.1', zr: '0.0', zi: '0.0' }),
      getViewportResolution: vi.fn().mockReturnValue({ width: 1280, height: 800 }),
    });

    const underlyingEscSpy = vi.fn();
    window.addEventListener('keydown', underlyingEscSpy);
    try {
      const onClose = vi.fn();
      render(<BookmarkEditorDialog mode="create" onClose={onClose} />);

      fireEvent.keyDown(window, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(underlyingEscSpy).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', underlyingEscSpy);
    }
  });
});

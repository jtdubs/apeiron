import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, cleanup, waitFor, act } from '@testing-library/react';
import { BookmarksNavigator } from '../BookmarksNavigator';
import { viewportStore } from '../../stores/viewportStore';
import { renderStore, THEMES } from '../../stores/renderStore';
import { userBookmarkStore } from '../../stores/userBookmarkStore';
import { engineBridge } from '../../../engine/engineBridge';
import * as deepZoomPresetsModule from '../../presets/deepZoomPresets';
import { DEEP_ZOOM_PRESETS, filterPresets } from '../../presets/deepZoomPresets';
import { floatExpFromNumber, floatExpFromPowerOf10 } from '../../../util/floatExp';

describe('BookmarksNavigator', () => {
  beforeEach(() => {
    userBookmarkStore.getState().resetForTests();
    viewportStore.setState({
      anchorZr: '0.0',
      anchorZi: '0.0',
      anchorCr: '-0.5',
      anchorCi: '0.0',
      deltaZr: 0,
      deltaZi: 0,
      deltaCr: 0,
      deltaCi: 0,
      panOffsetX: floatExpFromNumber(0),
      panOffsetY: floatExpFromNumber(0),
      zoom: 1.5,
      zoomExp: floatExpFromNumber(1.5),
      sliceAngle: 0,
      exponent: 2.0,
      roll: 0,
      projectionMode: 'planar',
      hasDeepOrbit: false,
      isWorkerBusy: false,
    });
    const fiery = THEMES.fiery;
    renderStore.getState().setPalette(fiery.a, fiery.b, fiery.c, fiery.d, 'fiery');
    renderStore.getState().setColoringMode('stripe');
    renderStore.getState().setSurfaceMode('3d-topography');
    renderStore.getState().setRenderMode('f32');

    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:mock-user-thumb');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  });

  afterEach(() => {
    engineBridge.unregister();
    userBookmarkStore.getState().resetForTests();
    cleanup();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('renders all curated presets with BASE_URL-prefixed lazy thumbnails and accessible dialog attributes', () => {
    vi.stubEnv('BASE_URL', '/apeiron/');
    const onClose = vi.fn();
    const { getByTestId, getAllByRole } = render(<BookmarksNavigator onClose={onClose} />);

    const dialog = getByTestId('bookmarks-navigator');
    expect(dialog.parentElement).toBe(document.body);
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-label')).toBe('Location Bookmarks');

    const items = getAllByRole('listitem');
    expect(items.length).toBe(DEEP_ZOOM_PRESETS.length);

    for (const preset of DEEP_ZOOM_PRESETS) {
      const card = getByTestId(`bookmark-card-${preset.id}`);
      expect(card.tagName).toBe('BUTTON');
      expect(card.getAttribute('role')).toBeNull();
      const img = card.querySelector('img');
      expect(img).not.toBeNull();
      expect(img!.getAttribute('src')).toMatch(/^\/apeiron\/bookmarks\/.+\.png$/);
      expect(img!.getAttribute('src')).toBe(`/apeiron/${preset.thumbnailPath}`);
      expect(img!.getAttribute('loading')).toBe('lazy');
      expect(img!.getAttribute('decoding')).toBe('async');
    }
  });

  it('filters presets by category tabs including Saved with live counts and tailored Saved empty state', () => {
    const onClose = vi.fn();
    const { getByTestId, getAllByRole } = render(<BookmarksNavigator onClose={onClose} />);

    const savedTab = getByTestId('bookmarks-tab-saved');
    expect(savedTab.textContent).toContain('Saved');
    expect(savedTab.textContent).toContain('0');

    fireEvent.click(savedTab);
    expect(savedTab.getAttribute('aria-selected')).toBe('true');
    expect(getByTestId('bookmarks-saved-empty-state').textContent).toContain(
      'No saved bookmarks yet',
    );
    expect(getByTestId('bookmarks-empty-save-btn')).not.toBeNull();

    const categories = ['all', 'mandelbrot', 'julia', 'deep-zoom', 'extended'] as const;
    for (const category of categories) {
      const tab = getByTestId(`bookmarks-tab-${category}`);
      const expected = filterPresets(DEEP_ZOOM_PRESETS, { category });
      expect(tab.textContent).toContain(String(expected.length));

      fireEvent.click(tab);
      expect(tab.getAttribute('aria-selected')).toBe('true');
      expect(getAllByRole('listitem').length).toBe(expected.length);
    }
  });

  it('filters by search query, supports clear button, and resets from empty state', () => {
    const onClose = vi.fn();
    const { getByTestId, queryByTestId, getAllByRole } = render(
      <BookmarksNavigator onClose={onClose} />,
    );

    const searchInput = getByTestId('bookmarks-search-input') as HTMLInputElement;
    expect(queryByTestId('bookmarks-search-clear')).toBeNull();

    // Search for a specific preset
    fireEvent.change(searchInput, { target: { value: 'Siegel' } });
    expect(getByTestId('bookmarks-search-clear')).not.toBeNull();
    expect(getAllByRole('listitem').length).toBe(1);
    expect(getByTestId('bookmark-card-siegel-disk')).not.toBeNull();

    // Clear search button restores all presets
    fireEvent.click(getByTestId('bookmarks-search-clear'));
    expect(searchInput.value).toBe('');
    expect(getAllByRole('listitem').length).toBe(DEEP_ZOOM_PRESETS.length);

    // Query with 0 matches shows empty state and reset button
    fireEvent.click(getByTestId('bookmarks-tab-julia'));
    fireEvent.change(searchInput, { target: { value: 'zzznonexistentlocationzzz' } });
    expect(getByTestId('bookmarks-empty-state')).not.toBeNull();

    fireEvent.click(getByTestId('bookmarks-reset-filters'));
    expect(searchInput.value).toBe('');
    expect(getByTestId('bookmarks-tab-all').getAttribute('aria-selected')).toBe('true');
    expect(getAllByRole('listitem').length).toBe(DEEP_ZOOM_PRESETS.length);
  });

  it('applies clicked bookmark to viewportStore with live viewport aspect while preserving renderStore style', () => {
    engineBridge.register({
      findNucleus: vi.fn().mockResolvedValue(undefined),
      findMisiurewicz: vi.fn().mockResolvedValue(undefined),
      diveToMinibrot: vi.fn().mockResolvedValue(undefined),
      exportStill: vi.fn().mockResolvedValue({ filename: 'test.png' }),
      captureThumbnail: vi.fn().mockRejectedValue(new Error('unused')),
      rebaseAnchor: vi.fn().mockResolvedValue({ cr: '0', ci: '0', zr: '0', zi: '0' }),
      getViewportResolution: vi.fn().mockReturnValue({ width: 1600, height: 1000 }),
    });
    const applySpy = vi.spyOn(deepZoomPresetsModule, 'applyDeepZoomPreset');

    const onClose = vi.fn();
    const { getByTestId } = render(<BookmarksNavigator onClose={onClose} />);

    const targetPreset = DEEP_ZOOM_PRESETS.find((p) => p.id === 'julia-spiral-100')!;
    fireEvent.click(getByTestId(`bookmark-card-${targetPreset.id}`));

    expect(applySpy).toHaveBeenCalledWith(targetPreset, 1.6);

    const vp = viewportStore.getState();
    expect(vp.anchorZr).toBe(targetPreset.anchorZr);
    expect(vp.anchorZi).toBe(targetPreset.anchorZi);
    expect(vp.anchorCr).toBe(targetPreset.anchorCr);
    expect(vp.anchorCi).toBe(targetPreset.anchorCi);
    expect(vp.zoomExp.exp).toBe(targetPreset.zoomExp.exp);
    expect(vp.sliceAngle).toBeCloseTo(targetPreset.sliceAngle);

    // User's palette, coloring mode, and surface mode are preserved
    const rs = renderStore.getState();
    expect(rs.paletteName).toBe('fiery');
    expect(rs.coloringMode).toBe('stripe');
    expect(rs.surfaceMode).toBe('3d-topography');
    // Manual f32 mode resets to auto for deep-zoom (< 1e-11) presets
    expect(rs.renderMode).toBe('auto');

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders user bookmarks ahead of curated presets with non-nested Edit/Delete buttons, supports editing and Undo delete', async () => {
    const userBm = await userBookmarkStore.getState().addBookmark({
      id: 'user-spiral-1',
      name: 'My Custom Spiral',
      description: '',
      anchorZr: '0.0',
      anchorZi: '0.0',
      anchorCr: '-0.7436',
      anchorCi: '0.1318',
      zoomExp: floatExpFromPowerOf10(-8, 2.0),
      sliceAngle: 0,
      exponent: 2.0,
      roll: 0,
      projectionMode: 'planar',
      thumbnailBlob: null,
      createdAt: 2000,
    });

    const onClose = vi.fn();
    const { getByTestId, queryByTestId, getAllByRole } = render(
      <BookmarksNavigator onClose={onClose} />,
    );

    // User bookmark appears first in All tab and Saved tab shows count 1
    expect(getByTestId('bookmarks-tab-saved').textContent).toContain('1');
    const items = getAllByRole('listitem');
    expect(items.length).toBe(DEEP_ZOOM_PRESETS.length + 1);
    const firstCard = items[0].querySelector('button.bookmarks-card')!;
    expect(firstCard.getAttribute('data-testid')).toBe(`bookmark-card-${userBm.id}`);

    // No nested <button> inside the card button
    expect(firstCard.querySelector('button')).toBeNull();
    // Placeholder rendered when thumbnailBlob is null, Saved pill present, blank description omitted
    expect(getByTestId(`bookmark-thumb-placeholder-${userBm.id}`)).not.toBeNull();
    expect(getByTestId(`bookmark-saved-badge-${userBm.id}`).textContent).toBe('Saved');
    expect(firstCard.querySelector('.bookmarks-card-desc')).toBeNull();

    // Edit user bookmark via sibling Edit button
    fireEvent.click(getByTestId(`bookmark-edit-${userBm.id}`));
    expect(getByTestId('bookmark-editor-dialog')).not.toBeNull();

    // Pressing Escape closes ONLY the editor dialog, NOT BookmarksNavigator
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(queryByTestId('bookmark-editor-dialog')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    // Re-open Edit and save a renamed title + description
    fireEvent.click(getByTestId(`bookmark-edit-${userBm.id}`));
    fireEvent.change(getByTestId('bookmark-editor-title-input'), {
      target: { value: 'Edited Spiral' },
    });
    fireEvent.change(getByTestId('bookmark-editor-description-input'), {
      target: { value: 'Deep seahorse vortex' },
    });
    fireEvent.click(getByTestId('bookmark-editor-save-btn'));

    await waitFor(() => {
      expect(queryByTestId('bookmark-editor-dialog')).toBeNull();
    });
    expect(getByTestId(`bookmark-card-${userBm.id}`).textContent).toContain('Edited Spiral');
    expect(getByTestId(`bookmark-card-${userBm.id}`).textContent).toContain('Deep seahorse vortex');

    // Delete with Undo toast
    fireEvent.click(getByTestId(`bookmark-delete-${userBm.id}`));
    await waitFor(() => {
      expect(queryByTestId(`bookmark-card-${userBm.id}`)).toBeNull();
      expect(getByTestId('bookmarks-undo-toast').textContent).toContain('Deleted “Edited Spiral”');
    });

    // Click Undo restores the bookmark
    fireEvent.click(getByTestId('bookmarks-undo-btn'));
    await waitFor(() => {
      expect(queryByTestId('bookmarks-undo-toast')).toBeNull();
      expect(getByTestId(`bookmark-card-${userBm.id}`)).not.toBeNull();
    });
  });

  it('opens BookmarkEditorDialog from + Save Current View header button', () => {
    engineBridge.register({
      findNucleus: vi.fn().mockResolvedValue(undefined),
      findMisiurewicz: vi.fn().mockResolvedValue(undefined),
      diveToMinibrot: vi.fn().mockResolvedValue(undefined),
      exportStill: vi.fn().mockResolvedValue({ filename: 'test.png' }),
      captureThumbnail: vi.fn().mockRejectedValue(new Error('skip')),
      rebaseAnchor: vi.fn().mockResolvedValue({ cr: '-0.5', ci: '0.0', zr: '0.0', zi: '0.0' }),
      getViewportResolution: vi.fn().mockReturnValue({ width: 1280, height: 800 }),
    });

    const onClose = vi.fn();
    const { getByTestId, queryByTestId } = render(<BookmarksNavigator onClose={onClose} />);
    const overlay = getByTestId('bookmarks-navigator');
    expect(overlay.classList.contains('is-obscured')).toBe(false);

    fireEvent.click(getByTestId('bookmarks-save-current-btn'));
    expect(getByTestId('bookmark-editor-dialog')).not.toBeNull();
    expect(overlay.classList.contains('is-obscured')).toBe(true);

    fireEvent.click(getByTestId('bookmark-editor-cancel-btn'));
    expect(queryByTestId('bookmark-editor-dialog')).toBeNull();
    expect(overlay.classList.contains('is-obscured')).toBe(false);
  });

  it('dismisses on Escape key, Close button, and backdrop click (but not inner container clicks)', () => {
    const onClose = vi.fn();
    const { getByTestId } = render(<BookmarksNavigator onClose={onClose} />);

    // Clicking inside the dialog shell does not close
    fireEvent.click(getByTestId('bookmarks-search-input'));
    expect(onClose).not.toHaveBeenCalled();

    // Pressing Escape dismisses
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Clicking Close button dismisses
    fireEvent.click(getByTestId('bookmarks-close-btn'));
    expect(onClose).toHaveBeenCalledTimes(2);

    // Clicking the backdrop overlay dismisses
    fireEvent.click(getByTestId('bookmarks-navigator'));
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('finalizes undo toast after 5 seconds', async () => {
    vi.useFakeTimers();
    const userBm = await userBookmarkStore.getState().addBookmark({
      id: 'user-expire-1',
      name: 'Expiring Bookmark',
      description: '',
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

    const { getByTestId, queryByTestId } = render(<BookmarksNavigator onClose={vi.fn()} />);

    await act(async () => {
      fireEvent.click(getByTestId(`bookmark-delete-${userBm.id}`));
    });
    expect(getByTestId('bookmarks-undo-toast')).not.toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    expect(queryByTestId('bookmarks-undo-toast')).toBeNull();
  });
});

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, cleanup } from '@testing-library/react';
import { BookmarksNavigator } from '../BookmarksNavigator';
import { viewportStore } from '../../stores/viewportStore';
import { renderStore, THEMES } from '../../stores/renderStore';
import { DEEP_ZOOM_PRESETS, filterPresets } from '../../presets/deepZoomPresets';
import { floatExpFromNumber } from '../../../util/floatExp';

describe('BookmarksNavigator', () => {
  beforeEach(() => {
    viewportStore.setState({
      anchorZr: '0.0',
      anchorZi: '0.0',
      anchorCr: '-0.5',
      anchorCi: '0.0',
      deltaZr: 0,
      deltaZi: 0,
      deltaCr: 0,
      deltaCi: 0,
      zoom: 1.5,
      zoomExp: floatExpFromNumber(1.5),
      sliceAngle: 0,
      exponent: 2.0,
      hasDeepOrbit: false,
      isWorkerBusy: false,
    });
    const fiery = THEMES.fiery;
    renderStore.getState().setPalette(fiery.a, fiery.b, fiery.c, fiery.d, 'fiery');
    renderStore.getState().setColoringMode('stripe');
    renderStore.getState().setSurfaceMode('3d-topography');
    renderStore.getState().setRenderMode('f32');
  });

  afterEach(() => {
    cleanup();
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

  it('filters presets by category tabs with live counts', () => {
    const onClose = vi.fn();
    const { getByTestId, getAllByRole } = render(<BookmarksNavigator onClose={onClose} />);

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

  it('applies clicked bookmark to viewportStore while preserving renderStore palette/coloring and closes overlay', () => {
    const onClose = vi.fn();
    const { getByTestId } = render(<BookmarksNavigator onClose={onClose} />);

    const targetPreset = DEEP_ZOOM_PRESETS.find((p) => p.id === 'julia-spiral-100')!;
    fireEvent.click(getByTestId(`bookmark-card-${targetPreset.id}`));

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
});

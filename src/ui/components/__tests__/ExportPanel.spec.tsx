import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, cleanup, act, waitFor } from '@testing-library/react';
import { ExportPanel } from '../ExportPanel';
import { ApeironSettingsPanel } from '../ApeironSettingsPanel';
import {
  engineBridge,
  type ExportStillRequest,
  type ExportStillResponse,
} from '../../../engine/engineBridge';
import type { RebaseAnchorInput, RebaseAnchorResult } from '../../../engine/DeepZoomOrchestrator';
import * as imageEncode from '../../../util/imageEncode';
import { viewportStore } from '../../stores/viewportStore';
import { floatExpFromNumber, floatExpFromPowerOf10 } from '../../../util/floatExp';

describe('ExportPanel', () => {
  let exportStillMock: ReturnType<
    typeof vi.fn<(req: ExportStillRequest) => Promise<ExportStillResponse>>
  >;
  let rebaseAnchorMock: ReturnType<
    typeof vi.fn<(input: RebaseAnchorInput) => Promise<RebaseAnchorResult>>
  >;
  let getViewportResolutionMock: ReturnType<
    typeof vi.fn<() => { width: number; height: number } | null>
  >;

  beforeEach(() => {
    viewportStore
      .getState()
      .setAnchorsAndDeltas(
        '0.0',
        '0.0',
        '-0.8',
        '0.156',
        0,
        0,
        0,
        0,
        floatExpFromNumber(1.5),
        0,
        2.0,
        0,
        'planar',
      );
    exportStillMock = vi
      .fn<(req: ExportStillRequest) => Promise<ExportStillResponse>>()
      .mockResolvedValue({ filename: 'apeiron-3840x2160-z1.50.png' });
    rebaseAnchorMock = vi
      .fn<(input: RebaseAnchorInput) => Promise<RebaseAnchorResult>>()
      .mockImplementation(async (input) => ({
        cr: input.anchorCr,
        ci: input.anchorCi,
        zr: input.anchorZr,
        zi: input.anchorZi,
      }));
    getViewportResolutionMock = vi
      .fn<() => { width: number; height: number } | null>()
      .mockReturnValue({ width: 1440, height: 900 });
    engineBridge.register({
      findNucleus: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
      findMisiurewicz: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
      diveToMinibrot: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
      exportStill: exportStillMock,
      captureThumbnail: vi.fn().mockResolvedValue({
        blob: new Blob(['thumb'], { type: 'image/webp' }),
        width: 320,
        height: 200,
      }),
      rebaseAnchor: rebaseAnchorMock,
      getViewportResolution: getViewportResolutionMock,
    });
  });

  afterEach(() => {
    engineBridge.unregister();
    cleanup();
    vi.restoreAllMocks();
  });

  it('switches presets (1080p, 4K, 8K, Current Viewport) and dispatches expected export options', async () => {
    const { getByTestId } = render(<ExportPanel />);

    const select = getByTestId('export-resolution-select') as HTMLSelectElement;
    expect(select.value).toBe('4k');
    expect(getByTestId('export-target-dims').textContent).toContain('3840 × 2160');

    fireEvent.change(select, { target: { value: '8k' } });
    expect(getByTestId('export-target-dims').textContent).toContain('7680 × 4320');

    fireEvent.change(select, { target: { value: 'viewport' } });
    expect(getByTestId('export-target-dims').textContent).toContain('1440 × 900');

    fireEvent.change(select, { target: { value: '1080p' } });
    fireEvent.click(getByTestId('export-spp-8'));
    fireEvent.click(getByTestId('export-start-btn'));

    await waitFor(() => {
      expect(exportStillMock).toHaveBeenCalledTimes(1);
    });
    const req = exportStillMock.mock.calls[0][0] as ExportStillRequest;
    expect(req.width).toBe(1920);
    expect(req.height).toBe(1080);
    expect(req.format).toBe('png');
    expect(req.quality).toBeUndefined();
    expect(req.samplesPerPixel).toBe(8);
    expect(req.signal).toBeInstanceOf(AbortSignal);
  });

  it('shows WebP quality slider only when WebP is selected and forwards quality', async () => {
    const { getByTestId, queryByTestId } = render(<ExportPanel />);

    expect(queryByTestId('export-webp-quality')).toBeNull();

    fireEvent.click(getByTestId('export-format-webp'));
    expect(getByTestId('export-webp-quality')).not.toBeNull();

    const slider = getByTestId('export-webp-quality-slider') as HTMLInputElement;
    expect(slider.value).toBe('0.92');

    fireEvent.change(slider, { target: { value: '0.8' } });
    fireEvent.click(getByTestId('export-start-btn'));

    await waitFor(() => {
      expect(exportStillMock).toHaveBeenCalledTimes(1);
    });
    const req = exportStillMock.mock.calls[0][0] as ExportStillRequest;
    expect(req.format).toBe('webp');
    expect(req.quality).toBeCloseTo(0.8, 5);

    fireEvent.click(getByTestId('export-format-png'));
    expect(queryByTestId('export-webp-quality')).toBeNull();
  });

  it('displays live per-tile progress and completion status', async () => {
    let resolveExport!: (res: { filename: string }) => void;
    let capturedReq!: ExportStillRequest;
    exportStillMock.mockImplementation((req: ExportStillRequest) => {
      capturedReq = req;
      return new Promise((resolve) => {
        resolveExport = resolve;
      });
    });

    const { getByTestId, queryByTestId } = render(<ExportPanel />);

    fireEvent.click(getByTestId('export-start-btn'));
    expect(getByTestId('export-progress')).not.toBeNull();
    expect(getByTestId('export-cancel-btn')).not.toBeNull();

    act(() => {
      capturedReq.onProgress?.({ completedTiles: 0, totalTiles: 12, phase: 'orbit' });
    });
    expect(getByTestId('export-progress').textContent).toContain('Computing reference orbit');

    act(() => {
      capturedReq.onProgress?.({ completedTiles: 6, totalTiles: 12, phase: 'rendering' });
    });
    expect(getByTestId('export-progress').textContent).toContain('Rendering tile 6 / 12');

    act(() => {
      resolveExport({ filename: 'apeiron-3840x2160-z1e-42.png' });
    });

    await waitFor(() => {
      expect(queryByTestId('export-progress')).toBeNull();
      expect(getByTestId('export-status').textContent).toContain(
        'Saved apeiron-3840x2160-z1e-42.png',
      );
    });
  });

  it('aborts an in-flight export via AbortController when Cancel is clicked', async () => {
    let capturedSignal: AbortSignal | undefined;
    exportStillMock.mockImplementation((req: ExportStillRequest) => {
      capturedSignal = req.signal;
      return new Promise((_resolve, reject) => {
        req.signal?.addEventListener('abort', () => {
          reject(new DOMException('Export aborted', 'AbortError'));
        });
      });
    });

    const { getByTestId, queryByTestId } = render(<ExportPanel />);
    fireEvent.click(getByTestId('export-start-btn'));

    expect(capturedSignal?.aborted).toBe(false);
    fireEvent.click(getByTestId('export-cancel-btn'));
    expect(capturedSignal?.aborted).toBe(true);

    await waitFor(() => {
      expect(queryByTestId('export-progress')).toBeNull();
      expect(getByTestId('export-status').textContent).toContain('Export cancelled');
    });
  });

  it('aborts an in-flight export cleanly on unmount', () => {
    let capturedSignal: AbortSignal | undefined;
    exportStillMock.mockImplementation((req: ExportStillRequest) => {
      capturedSignal = req.signal;
      return new Promise(() => {});
    });

    const { getByTestId, unmount } = render(<ExportPanel />);
    fireEvent.click(getByTestId('export-start-btn'));
    expect(capturedSignal?.aborted).toBe(false);

    unmount();
    expect(capturedSignal?.aborted).toBe(true);
  });

  it('surfaces export errors cleanly in export-status', async () => {
    exportStillMock.mockRejectedValue(new Error('GPU device lost'));

    const { getByTestId } = render(<ExportPanel />);
    fireEvent.click(getByTestId('export-start-btn'));

    await waitFor(() => {
      const status = getByTestId('export-status');
      expect(status.textContent).toContain('GPU device lost');
      expect(status.getAttribute('role')).toBe('alert');
    });
  });

  it('is accessible as the Export tab inside ApeironSettingsPanel', () => {
    const { getByRole, getByTestId } = render(<ApeironSettingsPanel />);
    const exportTab = getByRole('tab', { name: 'Export' });
    fireEvent.click(exportTab);
    expect(exportTab.getAttribute('aria-selected')).toBe('true');
    expect(getByTestId('export-panel')).not.toBeNull();
  });

  it('shows the PNG metadata caption only when PNG format is selected', () => {
    const { getByTestId, queryByTestId } = render(<ExportPanel />);
    expect(getByTestId('export-png-metadata-caption').textContent).toContain(
      'PNG embeds scene metadata for drag-and-drop reload',
    );

    fireEvent.click(getByTestId('export-format-webp'));
    expect(queryByTestId('export-png-metadata-caption')).toBeNull();

    fireEvent.click(getByTestId('export-format-png'));
    expect(queryByTestId('export-png-metadata-caption')).not.toBeNull();
  });

  it('exports a .kfr file via triggerBlobDownload with deterministic filename and status', () => {
    const downloadSpy = vi
      .spyOn(imageEncode, 'triggerBlobDownload')
      .mockImplementation(() => undefined);

    const { getByTestId } = render(<ExportPanel />);
    const kfrBtn = getByTestId('export-kfr-btn') as HTMLButtonElement;
    expect(kfrBtn.disabled).toBe(false);

    fireEvent.click(kfrBtn);

    expect(downloadSpy).toHaveBeenCalledTimes(1);
    const [blob, filename] = downloadSpy.mock.calls[0];
    expect(blob).toBeInstanceOf(Blob);
    expect(filename).toBe('apeiron-z1.50.kfr');
    expect(getByTestId('export-status').textContent).toContain('Saved apeiron-z1.50.kfr');
  });

  it('disables Export .kfr with an explanatory tooltip on oblique 4D slices', () => {
    const { getByTestId } = render(<ExportPanel />);
    const kfrBtn = getByTestId('export-kfr-btn') as HTMLButtonElement;
    expect(kfrBtn.disabled).toBe(false);

    act(() => {
      viewportStore
        .getState()
        .setAnchorsAndDeltas(
          '0.0',
          '0.0',
          '-0.8',
          '0.156',
          0,
          0,
          0,
          0,
          floatExpFromNumber(1.5),
          Math.PI / 4,
          2.0,
          0,
          'planar',
        );
    });

    expect(kfrBtn.disabled).toBe(true);
    expect(kfrBtn.title).toMatch(/pure Mandelbrot or Julia plane/i);

    act(() => {
      viewportStore
        .getState()
        .setAnchorsAndDeltas(
          '0.0',
          '0.0',
          '-0.8',
          '0.156',
          0,
          0,
          0,
          0,
          floatExpFromNumber(1.5),
          Math.PI / 2,
          2.0,
          0,
          'planar',
        );
    });

    expect(kfrBtn.disabled).toBe(false);
  });

  it('folds non-zero deep-zoom panOffset via engineBridge.rebaseAnchor before formatting .kfr', async () => {
    const downloadSpy = vi
      .spyOn(imageEncode, 'triggerBlobDownload')
      .mockImplementation(() => undefined);

    const deepZoom = floatExpFromPowerOf10(-40);
    viewportStore
      .getState()
      .setAnchorsAndDeltas('0.0', '0.0', '-1.75', '0.0', 0, 0, 0, 0, deepZoom, 0, 2.0, 0, 'planar');
    viewportStore.getState().panAndZoom(0.25, -0.5, 1.0, 0.0);

    rebaseAnchorMock.mockResolvedValue({
      cr: '-1.749999999999999999999999999999999999999975',
      ci: '-0.00000000000000000000000000000000000000005',
      zr: '0.0',
      zi: '0.0',
    });

    const { getByTestId } = render(<ExportPanel />);
    fireEvent.click(getByTestId('export-kfr-btn'));

    await waitFor(() => {
      expect(downloadSpy).toHaveBeenCalledTimes(1);
    });

    expect(rebaseAnchorMock).toHaveBeenCalledTimes(1);
    const [blob, filename] = downloadSpy.mock.calls[0];
    expect(filename).toBe('apeiron-z1e-40.kfr');
    const text = await blob.text();
    expect(text).toContain('Re: -1.749999999999999999999999999999999999999975');
    expect(text).toContain('Im: -0.00000000000000000000000000000000000000005');
  });
});

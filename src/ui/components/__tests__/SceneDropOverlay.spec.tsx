import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, cleanup, act, waitFor } from '@testing-library/react';
import { SceneDropOverlay } from '../SceneDropOverlay';
import { viewportStore } from '../../stores/viewportStore';
import { floatExpFromNumber } from '../../../util/floatExp';

function createDragEvent(
  type: 'dragenter' | 'dragover' | 'dragleave' | 'drop',
  options: { types?: string[]; files?: File[] } = {},
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const dataTransfer = {
    types: options.types ?? [],
    files: options.files ?? [],
    dropEffect: 'none',
  };
  Object.defineProperty(event, 'dataTransfer', {
    value: dataTransfer,
    configurable: true,
  });
  return event;
}

function createPasteEvent(options: { text?: string; files?: File[] } = {}): Event {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  const clipboardData = {
    files: options.files ?? [],
    getData: (format: string) => (format === 'text/plain' ? (options.text ?? '') : ''),
  };
  Object.defineProperty(event, 'clipboardData', {
    value: clipboardData,
    configurable: true,
  });
  return event;
}

describe('SceneDropOverlay', () => {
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
    viewportStore.getState().resetHistoryToCurrent();
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders nothing when idle (zero permanent chrome)', () => {
    const { container } = render(<SceneDropOverlay />);
    expect(container.firstChild).toBeNull();
  });

  it('shows and hides the drag overlay using a drag-depth counter and ignores non-file drags', () => {
    const { queryByTestId, getByTestId } = render(<SceneDropOverlay />);

    // Non-file drag should be ignored
    act(() => {
      window.dispatchEvent(createDragEvent('dragenter', { types: ['text/plain'] }));
    });
    expect(queryByTestId('scene-drop-overlay')).toBeNull();

    // Nested file dragenter / dragleave
    act(() => {
      window.dispatchEvent(createDragEvent('dragenter', { types: ['Files'] }));
    });
    expect(getByTestId('scene-drop-overlay').textContent).toContain(
      'Drop Apeiron PNG or .kfr location file',
    );

    act(() => {
      window.dispatchEvent(createDragEvent('dragenter', { types: ['Files'] }));
      window.dispatchEvent(createDragEvent('dragleave', { types: ['Files'] }));
    });
    expect(queryByTestId('scene-drop-overlay')).not.toBeNull();

    act(() => {
      window.dispatchEvent(createDragEvent('dragleave', { types: ['Files'] }));
    });
    expect(queryByTestId('scene-drop-overlay')).toBeNull();
  });

  it('calls preventDefault on dragover/drop and imports a dropped .kfr file with a status toast', async () => {
    const { getByTestId, queryByTestId } = render(<SceneDropOverlay />);

    const dragOver = createDragEvent('dragover', { types: ['Files'] });
    act(() => {
      window.dispatchEvent(createDragEvent('dragenter', { types: ['Files'] }));
      window.dispatchEvent(dragOver);
    });
    expect(dragOver.defaultPrevented).toBe(true);

    const kfrFile = new File(['Re: -0.75\nIm: 0.1\nZoom: 1000\n'], 'spiral.kfr', { type: '' });
    const dropEvent = createDragEvent('drop', { types: ['Files'], files: [kfrFile] });
    act(() => {
      window.dispatchEvent(dropEvent);
    });
    expect(dropEvent.defaultPrevented).toBe(true);
    expect(queryByTestId('scene-drop-overlay')).toBeNull();

    await waitFor(() => {
      const toast = getByTestId('scene-import-toast');
      expect(toast.getAttribute('role')).toBe('status');
      expect(toast.textContent).toContain('Loaded spiral.kfr location');
    });

    expect(viewportStore.getState().anchorCr).toBe('-0.75');
    expect(viewportStore.getState().anchorCi).toBe('0.1');
  });

  it('shows an error alert toast when dropping an unsupported file without mutating stores', async () => {
    const { getByTestId } = render(<SceneDropOverlay />);

    const jpgFile = new File([new Uint8Array([0xff, 0xd8])], 'photo.jpg', { type: 'image/jpeg' });
    const dropEvent = createDragEvent('drop', { types: ['Files'], files: [jpgFile] });
    act(() => {
      window.dispatchEvent(dropEvent);
    });
    expect(dropEvent.defaultPrevented).toBe(true);

    await waitFor(() => {
      const toast = getByTestId('scene-import-toast');
      expect(toast.getAttribute('role')).toBe('alert');
      expect(toast.textContent).toContain('Unsupported file type');
    });
    expect(viewportStore.getState().anchorCr).toBe('-0.8');
  });

  it('imports pasted .kfr text and shows a status toast', () => {
    const { getByTestId } = render(<SceneDropOverlay />);

    const pasteEvent = createPasteEvent({ text: 'Re: -0.25\nIm: 0.65\nZoom: 500\n' });
    act(() => {
      window.dispatchEvent(pasteEvent);
    });

    expect(pasteEvent.defaultPrevented).toBe(true);
    const toast = getByTestId('scene-import-toast');
    expect(toast.getAttribute('role')).toBe('status');
    expect(toast.textContent).toContain('Loaded .kfr location');
    expect(viewportStore.getState().anchorCr).toBe('-0.25');
  });

  it('silently ignores unrelated clipboard pastes', () => {
    const { queryByTestId } = render(<SceneDropOverlay />);

    const pasteEvent = createPasteEvent({ text: 'Just some normal clipboard text' });
    act(() => {
      window.dispatchEvent(pasteEvent);
    });

    expect(pasteEvent.defaultPrevented).toBe(false);
    expect(queryByTestId('scene-import-toast')).toBeNull();
    expect(viewportStore.getState().anchorCr).toBe('-0.8');
  });

  it('ignores paste events dispatched from editable inputs', () => {
    const { getByTestId, queryByTestId } = render(
      <div>
        <input data-testid="search-input" />
        <SceneDropOverlay />
      </div>,
    );

    const input = getByTestId('search-input');
    const pasteEvent = createPasteEvent({ text: 'Re: -0.25\nIm: 0.65\nZoom: 500\n' });
    act(() => {
      input.dispatchEvent(pasteEvent);
    });

    expect(pasteEvent.defaultPrevented).toBe(false);
    expect(queryByTestId('scene-import-toast')).toBeNull();
    expect(viewportStore.getState().anchorCr).toBe('-0.8');
  });

  it('supports manual toast dismissal and automatic dismissal after timeout', () => {
    vi.useFakeTimers();
    const { getByTestId, queryByTestId } = render(<SceneDropOverlay />);

    // Manual dismiss
    act(() => {
      window.dispatchEvent(createPasteEvent({ text: 'Re: -0.25\nIm: 0.65\nZoom: 500\n' }));
    });
    expect(getByTestId('scene-import-toast')).not.toBeNull();

    fireEvent.click(getByTestId('scene-import-toast-dismiss'));
    expect(queryByTestId('scene-import-toast')).toBeNull();

    // Auto dismiss
    act(() => {
      window.dispatchEvent(createPasteEvent({ text: 'Re: -0.5\nIm: 0.25\nZoom: 1000\n' }));
    });
    expect(getByTestId('scene-import-toast')).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(4100);
    });
    expect(queryByTestId('scene-import-toast')).toBeNull();
  });
});

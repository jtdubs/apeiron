import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, fireEvent, cleanup } from '@testing-library/react';
import { WebGPUFallback } from '../WebGPUFallback';
import { createWebGPUErrorInfo, type WebGPUErrorCode } from '../../../engine/webgpuSupport';

const ALL_ERROR_CODES: WebGPUErrorCode[] = [
  'insecure-context',
  'unsupported-browser',
  'no-adapter',
  'insufficient-limits',
  'device-request-failed',
  'context-failed',
  'device-lost',
];

describe('WebGPUFallback', () => {
  afterEach(() => {
    cleanup();
  });

  it.each(ALL_ERROR_CODES)('renders tailored headline and guidance for %s', (code) => {
    const error = createWebGPUErrorInfo(code, `detail-for-${code}`);
    const { getByTestId } = render(<WebGPUFallback error={error} onRetry={vi.fn()} />);

    const root = getByTestId('webgpu-fallback');
    expect(root.getAttribute('data-error-code')).toBe(code);
    expect(getByTestId('webgpu-fallback-title').textContent).toBe(error.title);
    expect(getByTestId('webgpu-fallback-summary').textContent).toBe(error.summary);
    expect(getByTestId('webgpu-fallback-badge').textContent?.trim().length).toBeGreaterThan(0);
    expect(getByTestId('webgpu-fallback-steps').querySelectorAll('li').length).toBeGreaterThan(0);
  });

  it('shows Retry button and invokes onRetry for recoverable errors', () => {
    const onRetry = vi.fn();
    const error = createWebGPUErrorInfo('device-lost', 'Driver reset');
    const { getByTestId } = render(<WebGPUFallback error={error} onRetry={onRetry} />);

    const retryBtn = getByTestId('webgpu-fallback-retry');
    fireEvent.click(retryBtn);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('hides Retry button for non-recoverable errors', () => {
    const error = createWebGPUErrorInfo('unsupported-browser');
    const { queryByTestId } = render(<WebGPUFallback error={error} onRetry={vi.fn()} />);

    expect(queryByTestId('webgpu-fallback-retry')).toBeNull();
  });

  it('links to the User Guide and exposes diagnostic info inside Technical Details', () => {
    const error = createWebGPUErrorInfo('no-adapter', 'requestAdapter returned null');
    const { getByTestId } = render(<WebGPUFallback error={error} onRetry={vi.fn()} />);

    const docsLink = getByTestId('webgpu-fallback-docs') as HTMLAnchorElement;
    expect(docsLink.getAttribute('href')).toBe(`${import.meta.env.BASE_URL}docs/`);
    expect(docsLink.getAttribute('target')).toBe('_blank');

    const details = getByTestId('webgpu-fallback-details') as HTMLDetailsElement;
    expect(details.tagName).toBe('DETAILS');
    expect(getByTestId('webgpu-fallback-diag-code').textContent).toBe('no-adapter');
    expect(getByTestId('webgpu-fallback-diag-message').textContent).toBe(
      'requestAdapter returned null',
    );
    expect(getByTestId('webgpu-fallback-diag-secure').textContent).toBeTruthy();
    expect(getByTestId('webgpu-fallback-diag-ua').textContent).toBeTruthy();
  });
});

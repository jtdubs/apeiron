import React from 'react';
import {
  MIN_STORAGE_BUFFERS_PER_SHADER_STAGE,
  type WebGPUErrorCode,
  type WebGPUErrorInfo,
} from '../../engine/webgpuSupport';
import './WebGPUFallback.css';

export interface WebGPUFallbackProps {
  error: WebGPUErrorInfo;
  onRetry?: () => void;
}

interface GuidanceEntry {
  badge: string;
  steps: string[];
}

const ERROR_GUIDANCE: Record<WebGPUErrorCode, GuidanceEntry> = {
  'insecure-context': {
    badge: 'Secure Context Required',
    steps: [
      'Open Apeiron over HTTPS (https://) or from localhost.',
      'Browsers restrict navigator.gpu on plain HTTP pages for security.',
    ],
  },
  'unsupported-browser': {
    badge: 'WebGPU Unavailable',
    steps: [
      'Switch to a WebGPU-capable browser such as Chrome/Edge 113+ or Safari 26+.',
      'On Firefox, enable dom.webgpu.enabled in about:config or try Firefox Nightly.',
    ],
  },
  'no-adapter': {
    badge: 'No GPU Adapter',
    steps: [
      'Ensure hardware/graphics acceleration is enabled in your browser settings.',
      'Update your GPU drivers (Vulkan on Linux/Windows, Metal on macOS).',
      'On Linux Chromium/Chrome, enable chrome://flags/#enable-unsafe-webgpu and restart.',
    ],
  },
  'insufficient-limits': {
    badge: 'Insufficient GPU Limits',
    steps: [
      `Apeiron requires at least ${MIN_STORAGE_BUFFERS_PER_SHADER_STAGE} storage buffers per shader stage.`,
      'Update your graphics driver or switch to a dedicated/discrete GPU if available.',
    ],
  },
  'device-request-failed': {
    badge: 'Device Init Failed',
    steps: [
      'Close other GPU-intensive browser tabs and click Retry Initialization.',
      'If the issue persists, restart your browser or update your graphics driver.',
    ],
  },
  'context-failed': {
    badge: 'Canvas Context Failed',
    steps: [
      'Click Retry Initialization or reload the page to re-acquire a WebGPU canvas surface.',
      'Verify that browser hardware acceleration is enabled.',
    ],
  },
  'device-lost': {
    badge: 'GPU Device Reset',
    steps: [
      'Your operating system or graphics driver reset the GPU device.',
      'Click Retry Initialization to rebuild the WebGPU pipeline and resume exploring.',
    ],
  },
};

const BROWSER_MATRIX = [
  {
    name: 'Chrome / Edge 113+',
    detail: 'Enabled by default on Windows, macOS, ChromeOS, and Android.',
  },
  {
    name: 'Safari 26+',
    detail: 'Supported on macOS and iOS with Metal backend.',
  },
  {
    name: 'Firefox',
    detail: 'Enable dom.webgpu.enabled in about:config (or use Firefox Nightly).',
  },
  {
    name: 'Linux Chromium / Chrome',
    detail: 'Enable Vulkan via chrome://flags/#enable-unsafe-webgpu.',
  },
];

export const WebGPUFallback: React.FC<WebGPUFallbackProps> = ({ error, onRetry }) => {
  const guidance = ERROR_GUIDANCE[error.code];
  const baseUrl = import.meta.env.BASE_URL || '/apeiron/';
  const userGuideUrl = `${baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`}docs/`;

  const isSecureContextStr =
    typeof window !== 'undefined' && typeof window.isSecureContext === 'boolean'
      ? String(window.isSecureContext)
      : 'unknown';
  const userAgentStr =
    typeof navigator !== 'undefined' && navigator.userAgent ? navigator.userAgent : 'unknown';

  return (
    <div
      className="webgpu-fallback"
      role="alert"
      data-testid="webgpu-fallback"
      data-error-code={error.code}
    >
      <div className="webgpu-fallback-card">
        <div className="webgpu-fallback-header">
          <span className="webgpu-fallback-brand">APEIRON</span>
          <span className="webgpu-fallback-badge" data-testid="webgpu-fallback-badge">
            {guidance.badge}
          </span>
        </div>

        <h1 className="webgpu-fallback-title" data-testid="webgpu-fallback-title">
          {error.title}
        </h1>
        <p className="webgpu-fallback-summary" data-testid="webgpu-fallback-summary">
          {error.summary}
        </p>

        <section className="webgpu-fallback-section" aria-label="Recommended next steps">
          <h2 className="webgpu-fallback-section-title">How to fix this</h2>
          <ul className="webgpu-fallback-steps" data-testid="webgpu-fallback-steps">
            {guidance.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ul>
        </section>

        <section className="webgpu-fallback-section" aria-label="Browser setup tips">
          <h2 className="webgpu-fallback-section-title">Supported Browsers &amp; Setup</h2>
          <div className="webgpu-fallback-browsers">
            {BROWSER_MATRIX.map((item) => (
              <div key={item.name} className="webgpu-fallback-browser-item">
                <div className="webgpu-fallback-browser-name">{item.name}</div>
                <div className="webgpu-fallback-browser-detail">{item.detail}</div>
              </div>
            ))}
          </div>
        </section>

        <div className="webgpu-fallback-actions">
          {error.recoverable && onRetry && (
            <button
              type="button"
              className="webgpu-fallback-btn webgpu-fallback-btn-primary"
              onClick={onRetry}
              data-testid="webgpu-fallback-retry"
            >
              Retry Initialization
            </button>
          )}
          <a
            className="webgpu-fallback-btn webgpu-fallback-btn-secondary"
            href={userGuideUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="webgpu-fallback-docs"
          >
            User Guide
          </a>
        </div>

        <details className="webgpu-fallback-details" data-testid="webgpu-fallback-details">
          <summary className="webgpu-fallback-details-summary">Technical Details</summary>
          <dl className="webgpu-fallback-diag-list">
            <dt>Error Code</dt>
            <dd data-testid="webgpu-fallback-diag-code">{error.code}</dd>
            <dt>Diagnostic</dt>
            <dd data-testid="webgpu-fallback-diag-message">{error.technicalDetails}</dd>
            <dt>Secure Context</dt>
            <dd data-testid="webgpu-fallback-diag-secure">{isSecureContextStr}</dd>
            <dt>User Agent</dt>
            <dd data-testid="webgpu-fallback-diag-ua">{userAgentStr}</dd>
          </dl>
        </details>
      </div>
    </div>
  );
};

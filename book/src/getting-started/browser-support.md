# Browser & WebGPU Requirements

Apeiron runs all fractal evaluation, histogram normalization, and deferred shading directly on your GPU using **WebGPU**, paired with an in-browser **WebAssembly** arbitrary-precision core. Nothing is sent to a server.

## Supported Browsers

| Browser | Status | Notes |
| :--- | :--- | :--- |
| **Chrome / Chromium 113+** | Supported | Enabled by default on Windows, macOS, and ChromeOS. On Linux, enable `chrome://flags/#enable-unsafe-webgpu` or launch with `--enable-features=Vulkan` if needed. |
| **Microsoft Edge 113+** | Supported | Same WebGPU engine as Chromium. |
| **Safari 26+ (macOS / iOS)** | Supported | WebGPU is enabled by default on Safari 26+ (and available via *Settings → Feature Flags → WebGPU* on Safari 18+). |
| **Firefox** | Experimental | Enable `dom.webgpu.enabled` in `about:config`. |

## Secure Context & Fallback Diagnostics

- **HTTPS or `localhost` Required**: Browsers only expose `navigator.gpu` in secure contexts (`https://` or `http://localhost`).
- **Built-in Fallback Screen**: If WebGPU is unavailable, hardware acceleration is disabled, or the GPU device resets, Apeiron displays a tailored diagnostic screen with browser setup steps, a **Retry** action for recoverable errors, and an expandable **Technical Details** panel for bug reports.

## Hardware Notes

- **Discrete or Integrated GPU**: Any modern Vulkan, Metal, or Direct3D 12 GPU works. Apeiron's Adaptive Dynamic Resolution Scaling (ADRS) automatically scales resolution during interactive pan/zoom to keep frame rates responsive on integrated graphics and laptops, then refines to full native resolution (plus supersampling) as soon as you pause.
- **High-DPI Displays**: Apeiron renders at your display's native `devicePixelRatio` when settled.

If Apeiron reports that WebGPU is unavailable, see [Troubleshooting WebGPU](../reference/troubleshooting.md).

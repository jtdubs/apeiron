# Troubleshooting WebGPU

When Apeiron cannot initialize WebGPU, it displays a diagnostic fallback screen instead of a blank canvas. Expand **Technical Details** on that screen to view the exact error code and message.

## Common Fallback Errors

- **Secure Context Required (`insecure-context`)**: WebGPU is only exposed over `https://` or `http://localhost`. If you are serving Apeiron over a LAN IP on plain `http://`, switch to `https://` or access it via `localhost`.
- **Browser Unsupported (`unsupported-browser`)**:
  1. Use **Chrome / Edge 113+**, **Safari 26+** (or Safari 18+ with *Settings → Feature Flags → WebGPU*), or **Firefox** with `dom.webgpu.enabled = true` in `about:config`.
  2. On **Linux Chromium / Chrome**, enable `chrome://flags/#enable-unsafe-webgpu` and verify `WebGPU: Hardware accelerated` in `chrome://gpu`.
- **No GPU Adapter Found (`no-adapter`)**:
  1. Confirm hardware acceleration is enabled (*Settings → System → Use graphics acceleration when available*).
  2. Update your GPU drivers (Vulkan on Linux/Windows, Metal on macOS) and click **Retry**.
- **GPU Device Lost (`device-lost`)**: The browser or OS reset the GPU driver (e.g., after sleep or a heavy shader timeout). Click **Retry** to reinitialize the engine cleanly without reloading the page.

## Slow Rendering or High Fan Usage on Laptops

- Leave **Render Mode** on **`auto`** so Apeiron uses native `f32` at shallow zooms and only engages `DS` or `ComplexExp` perturbation when zoom depth requires it.
- During deep zooms (`< 1e-40`), the initial reference orbit calculation runs in a background Rust/WASM WebWorker (`deepZoom.worker.ts`) and is cached in an LRU orbit cache for instant revisits; a brief pause on the first visit to a new deep coordinate is normal.

## Reporting an Issue

If you encounter a visual glitch, WebGPU validation error, or precision artifact:
1. Click **Copy Share URL** in the HUD to capture the exact coordinates and settings (or copy the **Technical Details** from the fallback screen).
2. Open DevTools (`F12`) and check the Console tab for any WebGPU messages.
3. File a report using our [Bug Report template](https://github.com/jtdubs/apeiron/issues/new?template=bug_report.yml).

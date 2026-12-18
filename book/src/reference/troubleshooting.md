# Troubleshooting WebGPU

## "WebGPU is not supported in this browser"

1. **Check browser version**: Use Chrome/Edge 113+, Safari 18+, or Firefox Nightly.
2. **Linux Chromium / Chrome**: WebGPU may require enabling Vulkan in `chrome://flags`:
   - Set `#enable-unsafe-webgpu` to **Enabled**
   - Ensure hardware acceleration is enabled under *Settings → System → Use graphics acceleration when available*
   - Check `chrome://gpu` to confirm `WebGPU: Hardware accelerated`
3. **Firefox**: Open `about:config` and set `dom.webgpu.enabled` to `true`.
4. **Safari**: On macOS/iOS, verify *Settings → Feature Flags → WebGPU* is enabled.

## Slow Rendering or High Fan Usage on Laptops

- Leave **Render Mode** on **`auto`** so Apeiron uses native `f32` at shallow zooms and only engages `DS` or `ComplexExp` perturbation when zoom depth requires it.
- During deep zooms (`< 1e-40`), the initial reference orbit calculation runs in a background Rust/WASM WebWorker; a brief pause before the new deep tile sharpens is normal.

## Reporting an Issue

If you encounter a visual glitch, WebGPU validation error, or precision artifact:
1. Click **Copy Share URL** in the HUD to capture the exact coordinates and settings.
2. Open DevTools (`F12`) and check the Console tab for any WebGPU messages.
3. File a report using our [Bug Report template](https://github.com/jtdubs/apeiron/issues/new?template=bug_report.yml).

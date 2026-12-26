# Apeiron UI/UX Design

The application prioritizes the visual beauty and exploration of fractals through a sleek,
minimalist aesthetic. The interface should feel more like an unobstructed viewport than a
traditional application dashboard.

## 1. Visual Hierarchy

- **Non-Overlapping Adaptive Docked Chrome & Viewport:** The primary Heads-Up Display (HUD) uses
  opaque dark bars (`#141419`) docked flush around the WebGPU canvas (`flex-direction: column`).
  The canvas fills 100% of the remaining viewport height, avoiding wasted fractal compute/fragment
  pixels behind chrome, eliminating compositor `backdrop-filter` blur overhead over the live WebGPU
  swapchain at rest, and keeping the mathematical center aligned with the visual center of the
  unobstructed canvas:
  - **Desktop (`> 768px`):** A single slim (~44px) docked top bar with an interactive **Location &
    Busy Pill** plus an inline scrubbable **Zoom** control on the left and 5 unified 16px SVG action
    buttons on the right (**Box-Zoom**, **Find Landmark**, **Location Atlas**, **Render Controls**,
    and **Zen Mode**).
  - **Mobile (`≤ 768px`):** Splits into a razor-thin (~40px) **docked top readout strip** (Location
    & Busy Pill + inline scrubbable Zoom + Zen Mode) and a thumb-reachable **docked opaque bottom
    bar** (~52px + `env(safe-area-inset-bottom)`) housing 4 actions (**Math**, **Atlas**,
    **Landmark**, and **Controls**). Box-Zoom is omitted on touch devices where pinch-to-zoom is
    primary.
- **Clean Fullscreen (Zen Mode):** Pressing `H` or clicking the fullscreen toggle hides the docked
  top bar, mobile bottom bar, and any docked telemetry pane so the WebGPU canvas expands to fill
  100% of the window without remounting the viewport. Clicking the fullscreen toggle also requests
  native browser fullscreen (`requestFullscreen`) where supported to hide mobile browser URL bars;
  a minimal, low-opacity restore button in the top-right corner (or `H` / `Esc`) exits fullscreen
  and returns to the docked layout.
- **Overlay Popovers & Mobile Bottom Sheets:** Secondary panels (**Math & Coordinates Inspector**,
  **Render Controls / Export**, and **Find Landmark**) float over the canvas as dropdown popovers
  on desktop and as full-width bottom sheets anchored above the mobile bottom dock on narrow
  viewports, so opening them never resizes the canvas or triggers G-buffer rebuilds.

## 2. Navigation & Interaction (Canvas)

Exploration must feel tactile, immediate, and firmly rooted in pointer/touch events:

- **Pan & Zoom:** Click-and-drag (or single-finger drag) anywhere on the canvas to pan; scroll wheel
  or two-finger pinch to zoom and rotate around the cursor/centroid.
- **Right-Click & Mobile Long-Press Landmark Targeting:** In pure Mandelbrot ($z^2 + c$) planar
  mode, right-clicking (desktop) or single-finger long-pressing (~450ms, cancelled on drag > 8px or
  pinch) anywhere on the canvas opens a compact glassmorphic context menu clamped to the viewport
  bounds (without initiating panning or ADRS downscaling):
  - **Snap to Minibrot Nucleus:** Runs arbitrary-precision Newton targeting around the targeted
    complex coordinate (accounting for viewport aspect ratio and 2D roll) and snaps dead-center
    onto the nearest minibrot nucleus.
  - **Snap to Spiral Center (Misiurewicz):** Runs the arbitrary-precision pre-periodic solver
    around the targeted coordinate and snaps onto the nearest spiral center.
  - Dismisses cleanly on `Esc`, outside click/tap, wheel scroll, or pointer drag, and works
    seamlessly in Zen Mode (`H`). Outside pure Mandelbrot planar mode (Julia, multibrot, oblique 4D
    slices, or Exponential Map), the native browser context menu is left untouched.
- **Find Landmark Menu & Shortcuts (`N` / `M`):** The crosshair icon in the desktop top bar (and
  **Landmark** button in the mobile bottom dock) opens a compact **Find Landmark** menu offering
  center-of-view **Find Minibrot Nucleus** (`N`) and **Find Spiral Center (Misiurewicz)** (`M`).
  Global `N` and `M` shortcuts remain active in Zen Mode and respect editable inputs and modifier
  keys.
- **Landmark Status Pill & Dive-to-Minibrot:** Landmark searches surface a floating status pill in
  the HUD overlay tray (`Nucleus P=<p> · ~<size>`, `Spiral q=<q>, p=<p>`, or not-found feedback).
  When a converged minibrot's estimated framing zoom (`~4 × size`) is deeper than the current
  viewport zoom, the pill reveals a **Dive** button that refines the nucleus to target precision
  and jumps straight to a ~25% viewport framing while recording navigation history.

## 3. Control Surface & Inspectors

- **Location & Busy Pill + Inline Scrubbable Zoom:** The pill displays the active plane
  (`Mandelbrot`, `Multibrot`, `Julia`, or `4D Slice`) alongside a compact status dot tinted by the
  active compute math tier that pulses amber whenever the worker is computing a reference orbit;
  clicking/tapping opens the **Math & Coordinates Inspector**. Right beside it sits a directly
  scrubbable **Zoom** control for smooth multiplicative zooming around the current focus.
- **Math & Coordinates Inspector:** Houses the **4D View Plane Crossfader** (`C-Plane` ↔ `Z-Plane`),
  **Exponent Operator** ($z_{n+1} = z_n^d + c$), **Coordinate Readouts** (`Focus C`, `Focus Z`,
  `Zoom`), expandable **Full-Precision Anchor Coordinates** (below `1e-12`), and the active compute
  math tier badge.
- **Render Controls Drawer (`Color / Surface / View / Export`):** Houses color palettes, color space
  (`sRGB` / `OKLCH`), mapping modes, surface shading, camera projection & roll, render mode (with
  active math tier readout), anti-aliasing, telemetry toggle, and still/KFR export.
- **Location Atlas & User Bookmarks (`S`):** Clicking the star icon opens the full-screen
  glassmorphic **Location Atlas** combining curated landmarks with user-saved bookmarks (newest-first)
  and a dedicated **`Saved`** category tab with live counts. Pressing `S` while exploring (in either
  normal view or Zen Mode) or clicking **`+ Save Current View`** in the Atlas header opens the
  **Save Bookmark** modal, which captures an offscreen 320×200 WebP thumbnail (with PNG fallback and
  graceful placeholder if unavailable), folds live viewport offsets into canonical arbitrary-precision
  anchors, pre-fills a smart title, and persists to IndexedDB (`apeiron-user-bookmarks`). User
  bookmark cards expose non-nested **Edit** and **Delete** controls (with a 5-second glassmorphic
  **Undo** toast inside the Atlas) and preserve the user's active visual theme on jump.

## 4. Responsive Design & Mobile

- **Container Queries & Flexbox/Grid First:** Layout adapts via CSS `@container (max-width: 768px)`
  on `.scene-container` with `display: flex` and `display: grid`, avoiding `order` hacks or
  conditional viewport remounts.
- **Fluid Layouts & Safe Areas:** Uses modern CSS sizing (`clamp()`, `min()`, `dvh`) and
  `env(safe-area-inset-bottom)` so mobile viewports down to 320px fit with zero horizontal overflow.
- **Standardized State Reconciliation:** UI panels subscribe via scoped `Zustand` selectors so React
  reconciliation stays completely decoupled from the WebGPU rendering loop.

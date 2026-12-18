# Bookmarks Navigator & Curated Atlas Work Plan

Operational batch plan for expanding Apeiron's curated fractal bookmarks into a ~19-location **Location Atlas** with pre-rendered headless WebGPU thumbnails and a responsive full-screen **Bookmarks Navigator** (desktop multi-column thumbnail grid + mobile left-thumbnail/right-text list), structured cleanly for future fractal families (Tricorn, Burning Ship, Buddhabrot) and user-saved favorites.

---

## Design Invariants

- **Preserve User Palette by Default**: Selecting a curated bookmark updates viewport coordinates, zoom, slice angle, and exponent (plus resets manual `f32`/`ds` render mode to `auto` on deep presets `< 1e-11`), while keeping the user's active color palette, coloring mode, and surface lighting untouched.
- **Zero React DOM in Hot Paths**: The full-screen navigator mounts as a top-level translucent overlay above the live WebGPU canvas without unmounting `ApeironViewport` or touching the `requestAnimationFrame` loop.
- **Extensible Preset Schema**: Use `fractalFamily` + `tags` + `source: 'curated'` (no dead `fractalType` shims) so upcoming Phase 24+ fractal families and future user-saved favorites slot into the same card component and filter bar.
- **Deterministic Engine-Rendered Thumbnails**: Pre-rendered thumbnails are generated directly by Apeiron's own headless WebGPU Deno pipeline into `public/bookmarks/<id>.png`, referenced via `import.meta.env.BASE_URL` so both local Vite dev and GitHub Pages (`/apeiron/`) resolve cleanly.

---

## Batches

- [x] **Batch 1: Expanded Curated Catalog, Generalized Preset Model & Filter Helpers**
  - **Scope & Primary Files**:
    - Update `src/ui/presets/deepZoomPresets.ts`:
      - Refactor `DeepZoomPreset` to replace `fractalType` with `fractalFamily: 'mandelbrot' | 'julia' | 'multibrot' | 'julibrot'`, `tags: readonly PresetTag[]`, `thumbnailPath: string` (`bookmarks/<id>.png`), and `source: 'curated'`.
      - Consolidate the two existing duplicate coordinate pairs (drop `misiurewicz-antenna-100` in favor of `misiurewicz-antenna-400`; drop `julia-spiral-35` in favor of `julia-spiral-100`) and expand `DEEP_ZOOM_PRESETS` to **19 visually distinct curated locations**:
        - *Mandelbrot Landmarks (6)*: Classic Mandelbrot (`1.5e+0`), Seahorse Valley (`5e-14`), Elephant Valley (`2e-3`), Triple Spiral Valley (`1e-2`), Scepter Valley (`4e-3`), Period-3 Minibrot / "The Island" (`4e-2`).
        - *Mandelbrot Deep Zoom (4)*: Feigenbaum Point (`1e-12`, 30+ digits), Period-3 Antenna Misiurewicz Spiral (`1e-35`, 55+ exact algebraic digits), Needle Misiurewicz (`1e-45`, existing 70-digit root), Abyssal Antenna (`1e-400`, existing `c = -2.0`).
        - *Julia Sets (7)*: Douady's Rabbit (`1.5e+0`), Golden Mean Siegel Disk (`1.5e+0`), Dendrite (`c = i`, `1.5e+0`), San Marco (`c = -0.75`, `1.5e+0`), Airplane (`c ≈ -1.7549`, `1.5e+0`), Electric Filigree (`c = 0.285 + 0.01i`, `1.5e+0`), Deep Julia Spiral (`1e-100`, existing 125-digit fixed point).
        - *Extended Modes (2)*: Cubic Multibrot (`z³ + c`, `1.5e+0`), 4D Julibrot Slice (`sliceAngle = π/4`, `1.5e+0`).
      - Keep `applyDeepZoomPreset(preset)` strictly preserving the user's active palette, coloring mode, and surface settings.
      - Export pure filtering helper `filterPresets(presets, { category, query })` supporting category tabs (`'all' | 'mandelbrot' | 'julia' | 'deep-zoom' | 'extended'`) and case-insensitive substring matching across `name`, `description`, `fractalFamily`, and `tags`.
    - Update all existing callers in lockstep: `src/ui/components/DeepZoomBookmarks.tsx` (temporarily updated to `fractalFamily` so Batch 1 stays independently green), `scripts/renderBookAssets.ts` (update `julia-spiral` shot from `julia-spiral-35` to `julia-spiral-100` **and** update line 315 `preset.fractalType === 'Julia'` → `preset.fractalFamily === 'julia'`).
    - Update `src/ui/presets/__tests__/deepZoomPresets.spec.ts` — verify unique IDs, normalized `FloatExp`, `>= |log10(zoom)| + 15` decimal digits for all irrational deep-zoom presets (checking both `anchorCr` and non-zero `anchorCi` for off-axis Mandelbrot presets, and both `anchorZr`/`anchorZi` for Julia presets), URL serialization round-trip for every preset, palette/coloring preservation on `applyDeepZoomPreset`, and `filterPresets` behavior across categories, tags, and search queries.
  - **Key Invariants / Acceptance Criteria**:
    - Every preset round-trips cleanly through `serializeState()` / `deserializeState()`.
    - Every irrational deep-zoom preset has at least `|log10(zoom)| + 15` fractional digits.
    - Applying any preset never mutates `renderStore` palette, coloring mode, or surface settings (only resets manual `f32`/`ds` render mode to `auto` below `1e-11`).
    - `npm run presubmit:tier1` passes cleanly.
  - **Verification Tier**: Tier 1: Pure Host
  - **Suggested Worktree Name**: `.worktrees/bookmarks-catalog`

- [ ] **Batch 2: Headless WebGPU Thumbnail Generator & Pre-Rendered Assets**
  - **Scope & Primary Files**:
    - Create `scripts/generateBookmarkThumbnails.ts` (Deno + WebGPU, mirroring `scripts/renderBookAssets.ts`'s ESLint/TS header):
      - Renders every entry in `DEEP_ZOOM_PRESETS` at `320×200` (16:10) with 4× jittered supersampling through Apeiron's headless WebGPU pipeline (`OffscreenExporter` + `rust-math` WASM `compute_deep_zoom_payload` when `isPerturbationMathMode(effectiveMathMode)`) using `resolveEffectiveMathMode` from `src/engine/mathTier.ts` (SSOT), zeroing `cr/ci/zr/zi` with `panOffsetX/Y = floatExpNeg(refOffsetX/Y)` in perturbation modes, populating all 8 Phase 23 periodicity & trap fields on `DeepZoomOrbitPayload`, capping thumbnail `maxIter` at `Math.min(calculateMaxIter(preset.zoomExp), 4000)`, and encoding PNGs via pure `node:zlib` `deflateSync` into `public/bookmarks/<id>.png`.
      - Support `--only <id1,id2>` CLI flag for fast incremental regeneration when future bookmarks are added.
      - Assert non-degenerate output (pixel luminance variance above a sanity floor) for every rendered thumbnail so generation doubles as a headless GPU render verification pass for all 19 presets.
    - Add `"render:thumbnails": "deno run --unstable-webgpu --allow-read --allow-env --allow-write --no-check scripts/generateBookmarkThumbnails.ts"` to `package.json`.
    - Generate and commit `public/bookmarks/<id>.png` for all 19 presets.
    - Add a filesystem parity test in `src/ui/presets/__tests__/deepZoomPresets.spec.ts` asserting that every preset's `thumbnailPath` exists under `public/` (preventing missing thumbnails when future presets are added).
  - **Key Invariants / Acceptance Criteria**:
    - Every preset in `DEEP_ZOOM_PRESETS` renders cleanly through the headless WebGPU engine with non-degenerate variance and produces a valid `320×200` PNG under `public/bookmarks/`.
    - No external image encoder dependencies added (`node:zlib` PNG encoding matches `scripts/renderBookAssets.ts`).
    - `npm run presubmit` (including Tier 2 headless WebGPU tests) passes cleanly.
  - **Verification Tier**: Tier 2: Headless WebGPU / Deno
  - **Suggested Worktree Name**: `.worktrees/bookmarks-thumbnails`

- [ ] **Batch 3: Full-Screen Bookmarks Navigator UI (Desktop Grid & Mobile List)**
  - **Scope & Primary Files**:
    - Create `src/ui/components/BookmarksNavigator.tsx` and `src/ui/components/BookmarksNavigator.css`:
      - Full-screen translucent glassmorphic overlay (`role="dialog"`, `aria-modal="true"`, `aria-label="Location Bookmarks"`, `position: fixed; inset: 0; pointer-events: auto; z-index: 3000` so it stacks cleanly above `.hud-container` at `2000` and `TelemetryDashboard` at `1000`) mounted over the live canvas.
      - Sticky header with title, search input (with clear button), category tabs (`All`, `Mandelbrot`, `Julia`, `Deep Zoom`, `4D & Multibrot`) displaying live counts, and Close (`✕`) button.
      - Dismisses on bookmark click (immediately applying the preset), `Escape` key, Close button, or backdrop click.
      - **Desktop (`>= 640px`)**: Responsive multi-column card grid (`repeat(auto-fill, minmax(230px, 1fr))`) with `16:10` lazy-loaded thumbnail (`${import.meta.env.BASE_URL}${preset.thumbnailPath}`, `loading="lazy"`, `decoding="async"`), zoom badge, family badge, title, and description.
      - **Mobile (`< 640px`)**: Vertically scrolling single-column list with a compact thumbnail on the left and title + badges + description on the right, plus horizontally scrollable category pills.
      - Empty-search state with a one-click "Reset filters" action.
    - Update `src/ui/components/ApeironHUD.tsx` — wire `hud-bookmarks-btn` directly to toggle `BookmarksNavigator` (and close the settings popover if open), and symmetrically close `BookmarksNavigator` when opening `hud-settings-btn`.
    - Update `src/ui/components/ApeironSettingsPanel.tsx` and `src/ui/components/ApeironHUD.css` — remove the `bookmarks` tab (returning the settings popover to a focused 2-tab `Controls` | `Export` layout) and delete obsolete `src/ui/components/DeepZoomBookmarks.tsx` and unused `.hud-bookmark-*` rules.
    - Create `src/ui/components/__tests__/BookmarksNavigator.spec.tsx` and update `src/ui/components/__tests__/ApeironHUD.spec.tsx` — verify opening/closing via HUD button, `Escape` key, backdrop click, category tab filtering, search filtering + empty-state reset, bookmark selection preserving user palette, and `BASE_URL`-prefixed thumbnail URLs.
  - **Key Invariants / Acceptance Criteria**:
    - Opening and closing the navigator never unmounts `ApeironViewport` or triggers React per-frame work.
    - All thumbnail URLs respect Vite `base: '/apeiron/'` via `import.meta.env.BASE_URL`.
    - Zero dead code or obsolete `DeepZoomBookmarks` wrappers remain.
    - `npm run presubmit` and `npm run build` pass cleanly.
  - **Verification Tier**: Tier 3: Interactive Browser / Visual
  - **Suggested Worktree Name**: `.worktrees/bookmarks-navigator-ui`

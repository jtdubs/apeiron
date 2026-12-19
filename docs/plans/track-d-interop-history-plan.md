# Track D: Zero-Chrome Community Interop & Navigation History — Work Plan

Operational batch plan for **Track D** of [docs/backlog/feature-analysis.md](../backlog/feature-analysis.md) (built on top of Track C's `roll`, `projectionMode`, and 4-tab settings drawer):
1. `.kfr` (Kalles Fraktaler) Drag-and-Drop / Clipboard Import & Export
2. Metadata-Embedded PNG Exports (`iTXt` chunk) & Drag-and-Drop Reload
3. Viewport Navigation History (Back / Forward Stack)

## Confirmed Design Decisions

- **Navigation History & Browser Integration**: Pure in-memory bounded ring stack (`max = 50`) in `viewportStore` + `Alt+←` / `Alt+→` (`Cmd+[` / `Cmd+]` on macOS), `Cmd/Ctrl+Z` / `Cmd/Ctrl+Shift+Z` (and `Ctrl+Y`), plus best-effort mouse side-button (`button === 3 / 4`) interception. Browser tab history stays clean (`replaceState` only).
- **Navigation History Scope**: Viewport navigation only (anchors, deltas, `panOffset`, `zoomExp`, `sliceAngle`, `exponent`, `roll`, `projectionMode`), preserving active visual theme/lighting tweaks when stepping Back/Forward.
- **`.kfr` Export Placement & `Iterations`**: Export `.kfr` lives inside the existing **Settings → Export** tab (`ExportPanel.tsx`), adding zero top-bar chrome. On `.kfr` import, `Iterations:` is ignored in favor of Apeiron's automatic zoom-scaled iteration budget (`calculateMaxIter` + `IterationBudgetController`).
- **Image Metadata Format & Restore Scope**: PNG `iTXt` chunk only (WebP unchanged). Dropping an Apeiron-exported PNG restores **full scene state** (location + projection/roll + palette + lighting/surface settings).

## Key Architectural Invariants

- **Zero React DOM in Hot Paths**: Navigation history lives in the vanilla Zustand `viewportStore`; keyboard/mouse/drag handlers read `viewportStore.getState()` imperatively and never trigger per-frame React renders.
- **Single Source of Truth for Scene Serialization**: URL hash sync (`src/util/urlSync.ts`) and PNG `iTXt` metadata share `buildSerializedState` / `applySerializedState` helpers—no duplicated serialization schemas. `applySerializedState` validates required fields before mutating stores and does **not** set `isInitializing` (only `deserializeState` suppresses URL sync during hash reads).
- **`OrbitLruCache` Hit Preservation**: When `applyDeepOrbitAnchor` folds residual `panOffset` into canonical `(anchorCr, anchorCi)`, it compares the current history head against pre-fold `state` (`anchor*`, `zoomExp`, `sliceAngle`, `exponent`, `roll`, `projectionMode`, `panOffsetX/Y`) and replaces the head in-place only when it matches—so stepping Back/Forward restores exact cached anchors with `panOffset = 0`.
- **Export Metadata Fidelity**: `exportStill` tracks `let exportViewportSnapshot = s`, updates it with `orbitRes` anchors + zeroed deltas/pan when `needsExportOrbit` runs, and passes `exportViewportSnapshot` to both `buildMathContext` and `buildSerializedState(exportViewportSnapshot, exportTheme)` (with effective `colorPhase`) so the embedded PNG metadata matches the rendered pixels.
- **`.kfr` Mathematical Conventions**: Kalles Fraktaler `Zoom` is magnification (`apeironZoom = 2.0 / kfrZoom`, `kfrZoom = 2.0 / apeironZoom`), parsed via decimal-string decomposition directly into `FloatExp` (never `parseFloat`) to support `1e-1000+` without `f64` overflow/underflow.

---

## Implementation Batches

- [x] **Batch 1: `.kfr` Parser, Serializer & Validation**
  - **Scope & Primary Files**:
    - Create `src/util/kfrFormat.ts` (pure, DOM-free TS):
      - `parseKfr(text: string): KfrParseResult` — parses line-oriented `Key: Value` pairs (`Re`, `Im`, `Zoom`, optional `Julia` where `0` = Mandelbrot and `1` = Julia, `JuliaReal`, `JuliaImag`, `Power`, `FractalType`, ignoring `Iterations`, `Rotation`, and unknown keys in v1).
      - Parses arbitrary-exponent `Zoom` magnification strings (including 400+ digit plain integers and scientific notation like `1.5E250`, `2.5e+500`) via decimal-string decomposition into `FloatExp` (rejecting `<= 0` or non-numeric), converts to Apeiron half-height `2.0 / kfrZoom`, and clamps to `[MIN_DEEP_ZOOM_EXP, MAX_ZOOM_EXP]` with a warning flag when clamped.
      - Validates arbitrary-precision decimal strings for `Re`/`Im`/`JuliaReal`/`JuliaImag` (matching `OrbitLruCache`'s decimal anchor grammar).
      - Supports Mandelbrot (`sliceAngle = 0`) and Julia (`Julia: 1` → `sliceAngle = Math.PI / 2`, `JuliaReal`/`JuliaImag` → `anchorCr`/`anchorCi`, `Re`/`Im` → `anchorZr`/`anchorZi`), resetting `roll = 0` and `projectionMode = 'planar'` on import.
      - Rejects unsupported `FractalType` (anything other than `0`), non-finite or out-of-range `Power` (must be in `[1.0, 6.0]` at shallow zoom, and `=== 2` when `< 1e-12`) with clear, actionable error messages.
      - `formatKfr(viewport: KfrViewportInput): KfrExportResult` — serializes pure Mandelbrot or pure Julia viewport state to standard `.kfr` text (`Re:`, `Im:`, `Zoom:`, `Iterations:`, plus `Julia: 1` / `JuliaReal:` / `JuliaImag:` for Julia). Only folds `delta*` via `f64` addition at shallow zoom (`!isDeepZoomLocked(zoomExp)` / `>= DEEP_ZOOM_PERTURB_THRESHOLD`); at deep zoom emits arbitrary-precision `anchor*` strings verbatim so 50+ digit anchors are never truncated. Rejects oblique 4D slices (`!isPurePlane(sliceAngle)`).
      - `isLikelyKfrText(text: string): boolean` — lightweight detector for clipboard paste handling.
    - Create `src/util/__tests__/kfrFormat.spec.ts` covering standard Mandelbrot `.kfr`, ultra-deep `1e500`+ magnification (both scientific and plain-digit) round-trips, `Julia: 0` & `Julia: 1`, shallow-zoom delta folding vs deep-zoom verbatim anchor preservation, `Iterations` & `Rotation` ignore behavior, zoom clamping & `Zoom <= 0` rejection, `Power` bounds, malformed inputs, unsupported `FractalType`, and oblique 4D slice export rejection.
  - **Key Invariants / Acceptance Criteria**:
    - Round-trip `formatKfr` → `parseKfr` preserves arbitrary-precision anchors and `zoomExp` within `FloatExp` precision across `1e0` to `1e-1000`.
    - Zero DOM or WebGPU dependencies; `npm run presubmit:tier1` passes cleanly.
  - **Verification Tier**: `Tier 1: Pure Host`
  - **Suggested Worktree Name**: `.worktrees/track-d-kfr-format`

- [ ] **Batch 2: PNG `iTXt` Metadata Codec & Export Pipeline Integration**
  - **Scope & Primary Files**:
    - Refactor `src/util/urlSync.ts` to export pure `buildSerializedState(viewportSnapshot, renderSnapshot)` and `applySerializedState(state)` helpers:
      - `applySerializedState(state)` validates required `state.v` fields (`azr`/`azi`/`acr`/`aci` strings, finite numeric `dzr`/`dzi`/`dcr`/`dci`/`z`/`sa`/`e`, optional `[finite, finite]` `ze`) before mutating stores, preserves `rl` and `pm`, and does **not** set `isInitializing` (so PNG drops trigger normal debounced URL sync).
      - `deserializeState(hash)` wraps `applySerializedState` inside `isInitializing = true; try { ... } finally { isInitializing = false; }`.
      - Update `src/util/__tests__/urlSync.spec.ts` to cover `buildSerializedState`, `applySerializedState` validation, and `isInitializing` behavior.
    - Create `src/util/pngMetadata.ts` (pure, zero-dependency binary PNG chunk codec):
      - IEEE 802.3 CRC-32 calculation, PNG 8-byte signature validation, and chunk walker.
      - `injectPngTextChunk(pngBytes: Uint8Array, keyword: string, text: string): Uint8Array<ArrayBuffer>` — inserts an uncompressed UTF-8 `iTXt` chunk immediately before `IEND`.
      - `extractPngTextChunk(pngBytes: Uint8Array, keyword: string): string | null` — reads matching `iTXt` (uncompressed UTF-8) or `tEXt` chunk.
      - `encodeApeironPngMetadata(state: SerializedState): string` and `decodeApeironPngMetadata(json: string): SerializedState | null` using versioned JSON envelope `{ version: 1, app: 'apeiron', state }` under keyword `apeiron:state`.
    - Create `src/util/__tests__/pngMetadata.spec.ts` testing CRC-32 correctness, valid PNG injection/extraction round-trips, non-PNG rejection, missing-chunk handling, corrupt/unsupported schema version rejection, and full-precision 500-digit coordinate preservation.
    - Update `src/util/imageEncode.ts` & `src/util/__tests__/imageEncode.spec.ts`: accept optional `pngMetadata?: SerializedState` in `encodeRgbaToBlob` (skip chunk injection when omitted so existing mock-blob tests remain valid; inject only when `format === 'png'`; WebP untouched). Also export `buildKfrExportFilename(zoomExp: FloatExp): string` reusing `formatZoomForFilename`.
    - Update `src/ui/components/ApeironViewport.tsx` (`exportStill` handler) & `src/ui/components/__tests__/ApeironViewport.spec.tsx`: track `let exportViewportSnapshot = s`, update it with `orbitRes` anchors + zeroed deltas/pan when `needsExportOrbit` runs, pass `exportViewportSnapshot` to both `buildMathContext` and `buildSerializedState(exportViewportSnapshot, exportTheme)`, and pass the resulting `pngMetadata` to `encodeRgbaToBlob` when `req.format === 'png'`. Assert in `ApeironViewport.spec.tsx` that `encodeRgbaToBlob` receives `pngMetadata` with live `colorPhase`.
  - **Key Invariants / Acceptance Criteria**:
    - Exported PNG bytes remain strictly valid PNGs (valid signature, chunk lengths, CRCs, and trailing `IEND`) and round-trip exact `SerializedState` (including `roll` and `projectionMode`) through `extractPngTextChunk` → `decodeApeironPngMetadata`.
    - Color cycling phase and deep-zoom rebased anchors at export time match the embedded metadata.
    - `npm run presubmit` passes cleanly.
  - **Verification Tier**: `Tier 1: Pure Host`
  - **Suggested Worktree Name**: `.worktrees/track-d-png-metadata`

- [ ] **Batch 3: Navigation History Stack & Keyboard/Mouse Shortcuts**
  - **Scope & Primary Files**:
    - Create `src/ui/stores/navigationHistory.ts` — pure bounded ring-stack (`DEFAULT_HISTORY_LIMIT = 50`) for `ViewportHistoryEntry` (`anchorZr/Zi/Cr/Ci`, `deltaZr/Zi/Cr/Ci`, `panOffsetX/Y`, `zoomExp`, `sliceAngle`, `exponent`, `roll`, `projectionMode`):
      - `push(entry)` (deduplicates consecutive identical snapshots, truncates forward stack on branch, drops oldest entry when exceeding capacity).
      - `back()` / `forward()`, `canGoBack` / `canGoForward`, `reset(entry)`.
      - `replaceCurrent(entry)` and `matchesCurrent(entry)` for safe in-place canonicalization when `applyDeepOrbitAnchor` folds `panOffset` into `(anchorCr, anchorCi)`.
    - Create `src/ui/stores/__tests__/navigationHistory.spec.ts` verifying push/back/forward/branch-truncation, capacity eviction, duplicate suppression, reset, and in-place head canonicalization.
    - Extract a small shared helper `promoteRenderModeForDeepZoom(zoomExp, projectionMode)` (e.g. in `src/ui/stores/renderModeHelper.ts` or `renderStore.ts`) used by `applyDeepZoomPreset`, navigation history stepping, and Batch 4's `sceneImport.ts` (respecting both `DEEP_ZOOM_PERTURB_THRESHOLD` and `EXPMAP_PERTURB_THRESHOLD`) without coupling `viewportStore` directly to `renderStore`.
    - Update `src/ui/stores/viewportStore.ts`:
      - Seed initial history entry with the store's initial viewport state.
      - Expose `canGoBack`, `canGoForward`, `recordNavigationSnapshot()`, `resetHistoryToCurrent()`, `navigateBack()`, and `navigateForward()`.
      - `navigateBack()` / `navigateForward()` restore `ViewportHistoryEntry` directly via `set(...)` (preserving `FloatExp` `panOffsetX/Y`, `roll`, `projectionMode`, setting `hasDeepOrbit: false`, `refOffsetX/Y: FLOAT_EXP_ZERO`, `lastNucleusResult: null`, `paletteMaxIter: calculateMaxIter(entry.zoomExp)`, and `interactionTool: 'pan'` when `expmap`).
      - In `applyDeepOrbitAnchor`, compare the current history head against pre-fold `state` (`anchor*`, `zoomExp`, `sliceAngle`, `exponent`, `roll`, `projectionMode`, `panOffsetX/Y`), and replace the head in-place with post-fold anchors + residual pan only when it matches so `OrbitLruCache` hits on subsequent Back/Forward.
    - Coordinate startup URL sync in `src/util/urlSync.ts`: call `resetHistoryToCurrent()` after initial `window.location.hash` load in `initUrlSync()`, and `recordNavigationSnapshot()` after mid-session `hashchange` deserialization.
    - Wire discrete history commits:
      - `src/ui/components/ApeironViewport.tsx`: record snapshot on pointer pan/pinch/slice/roll settle (`pointerup`), box-zoom commit, nucleus snap, wheel-zoom & `Shift+Wheel` roll settle (with a ~600ms coalesce window scheduled before the `e.shiftKey` early return), `R` key (`resetRoll`), and keyboard roll release (`keyup` + `onWindowBlur` when `heldRollKeys.size > 0`).
      - `src/ui/presets/deepZoomPresets.ts`: record snapshot after `applyDeepZoomPreset`.
      - `src/ui/components/ScrubbableNumber.tsx`: invoke `onInteractionEnd` (or an `onCommit` callback) on double-click text-edit commit (`handleBlur`) so typed Focus/Zoom/Exponent/Roll edits record history.
      - `src/ui/components/ApeironHUD.tsx` & `src/ui/components/ApeironSettingsPanel.tsx`: record snapshot on discrete coordinate/lens/equation/roll/projection edits (`toCPlane`, `toZPlane`, `setProjectionMode`, `resetRoll`, scrub interaction end).
    - Wire global shortcuts in `src/ui/components/ApeironHUD.tsx` (active even in Zen Mode, ignored when focus is inside `INPUT`/`TEXTAREA`/`SELECT`/`contentEditable`):
      - `Alt+ArrowLeft` / `Alt+ArrowRight` (and `Cmd+[` / `Cmd+]` on macOS)
      - `Cmd/Ctrl+Z` (Back) and `Cmd/Ctrl+Shift+Z` / `Ctrl+Y` (Forward)
      - Best-effort `mouseup` intercept for mouse side buttons `3` (Back) and `4` (Forward).
      - Call `promoteRenderModeForDeepZoom` after stepping Back/Forward.
    - Update `src/ui/components/__tests__/ApeironHUD.spec.tsx` and `src/ui/components/__tests__/ApeironViewport.spec.tsx` to cover shortcuts, editable-target guards, Zen Mode support, and settle recording.
  - **Key Invariants / Acceptance Criteria**:
    - Opening a shared URL starts with `canGoBack === false` and the URL location as the history root.
    - Navigating Back/Forward across deep-zoom locations hits `OrbitLruCache` without recomputing the reference orbit.
    - `Cmd/Ctrl+Z` inside text inputs (e.g. `ScrubbableNumber` edit or Bookmarks search) is never hijacked.
    - Zero new permanent HUD chrome; `npm run presubmit` passes cleanly.
  - **Verification Tier**: `Tier 3: Interactive Browser / Visual`
  - **Suggested Worktree Name**: `.worktrees/track-d-navigation-history`

- [ ] **Batch 4: Zero-Chrome Canvas Drag-and-Drop / Clipboard Import & `.kfr` Export UI**
  - **Scope & Primary Files**:
    - Create `src/util/sceneImport.ts` & `src/util/__tests__/sceneImport.spec.ts`:
      - `importSceneFromFile(file: File): Promise<SceneImportResult>` — routes `.png` (by `.png` extension, `image/png` MIME, or 8-byte PNG signature sniff) through `extractPngTextChunk` → `decodeApeironPngMetadata` → `applySerializedState`, and `.kfr` (by `.kfr` extension or `text/plain` MIME) through `parseKfr` → `viewportStore.setAnchorsAndDeltas(..., 0, 'planar')` + `promoteRenderModeForDeepZoom`.
      - `importSceneFromText(text: string): SceneImportResult | null` — returns `null` (silently ignored, no error toast) when `!isLikelyKfrText(text)`; otherwise parses and applies `.kfr` text.
      - Records a navigation history snapshot on successful import so `Alt+←` / `Cmd+Z` immediately returns to the prior view.
    - Create `src/ui/components/SceneDropOverlay.tsx` (+ CSS) & `src/ui/components/__tests__/SceneDropOverlay.spec.tsx`:
      - Ephemeral full-viewport drag-and-drop overlay (invisible when idle — zero permanent chrome) attaching `dragenter`/`dragover`/`dragleave`/`drop` on `window` with a drag-depth counter and `e.preventDefault()` on `dragover`/`drop` so drops over the HUD bar or unsupported files never navigate the tab away.
      - Global `paste` listener (ignoring editable targets) delegating to `importSceneFromText` (and checking `clipboardData.files` for `.kfr`/`.png`).
      - Renders its own transient auto-dismissing (~4s, manually dismissible) status/error toast inside `viewport-stage` so it works identically in both normal and Zen Mode without coupling into `ApeironHUD`.
    - Update `src/ui/App.tsx`: mount `SceneDropOverlay` inside `.viewport-stage` when `!engineError`.
    - Update `src/ui/components/ExportPanel.tsx` & `src/ui/components/__tests__/ExportPanel.spec.tsx`:
      - Add a secondary **"Export `.kfr`"** button in the Export tab (downloads via `formatKfr` + `buildKfrExportFilename` + `triggerBlobDownload`), subscribing only to the boolean `useStore(viewportStore, (s) => isPurePlane(s.sliceAngle))` and disabling with an explanatory tooltip on oblique 4D slices.
      - Add a subtle inline caption under the PNG format selector noting that PNG exports embed drag-and-drop scene metadata.
  - **Key Invariants / Acceptance Criteria**:
    - Dropping an Apeiron-exported PNG restores exact coordinates, zoom, roll, projection mode, palette, and lighting (and updates the URL hash); pressing `Alt+←` or `Cmd/Ctrl+Z` steps back to the previous location.
    - Dropping or pasting a community `.kfr` file jumps directly to the deep-zoom location (with `renderMode` promoted to `'auto'` if needed); unrelated clipboard pastes are silently ignored; invalid `.kfr` or metadata-free PNG shows a clear non-blocking error toast without mutating viewport state.
    - Zero new buttons in the top HUD bar; `npm run presubmit` passes cleanly.
  - **Verification Tier**: `Tier 3: Interactive Browser / Visual`
  - **Suggested Worktree Name**: `.worktrees/track-d-interop-ui`

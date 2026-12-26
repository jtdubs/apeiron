# User Bookmarks Implementation Plan

Operational work plan for capturing, persisting, browsing, editing, and deleting user-captured fractal bookmarks (with 320×200 thumbnails) inside Apeiron's Location Atlas.

## Design Summary

- **Location-Only Semantics**: User bookmarks preserve the user's active visual styling (palette, lighting, coloring mode, surface mode), matching curated presets. They capture canonical arbitrary-precision coordinates (`anchorZr`, `anchorZi`, `anchorCr`, `anchorCi`), `zoomExp`, `sliceAngle`, `exponent`, `roll`, and `projectionMode`.
- **Storage**: IndexedDB (`apeiron-user-bookmarks`, v1) storing bookmark metadata + native binary WebP `thumbnailBlob: Blob | null` (with PNG fallback and graceful in-memory fallback when IndexedDB is unavailable), exposed via a reactive Zustand store (`userBookmarkStore`) managing `URL.createObjectURL` / `URL.revokeObjectURL` lifecycles.
- **Thumbnail Capture**: Offscreen GPU capture via `engineBridge.captureThumbnail(options?)` (supporting `AbortSignal`) reusing `engine.exportStill(320, 200, ...)` (`samplesPerPixel: 2`) and `encodeRgbaToBlob(..., 'webp', 0.82)` so the live rAF hot path is untouched and thumbnails are always crisp 16:10 renders without UI overlays. If capture fails, the bookmark can still be saved with `thumbnailBlob: null` and a clean card placeholder.
- **Atlas Integration & Management**: Dedicated `'saved'` tag + **`Saved`** category tab in `BookmarksNavigator`, `+ Save Current View` button in the Atlas header, `S` keyboard shortcut (works in normal and Zen modes), unified `BookmarkEditorDialog` (create + edit with auto-generated default title and optional blank description), non-nested card Edit/Delete controls on `source === 'user'` cards, and 5-second Undo toast on delete.

---

## Batches

- [x] **Batch 1: Bookmark Storage, Zustand Store & Preset Model**
  - **Scope & Primary Files**:
    - Create `src/util/bookmarkStorage.ts` — Typed IndexedDB wrapper (`apeiron-user-bookmarks`, object store `bookmarks` keyed by `id`, indexed by `createdAt`) with `listBookmarks`, `putBookmark`, `updateBookmarkMetadata`, `deleteBookmark`, supporting `thumbnailBlob: Blob | null`, and graceful in-memory fallback when `indexedDB` is unavailable or blocked.
    - Create `src/ui/stores/userBookmarkStore.ts` — Vanilla Zustand store (`userBookmarkStore`) with `bookmarks: UserBookmarkPreset[]`, `isHydrated: boolean`, `storageMode: 'indexeddb' | 'memory'`, `hydrate()`, `addBookmark()`, `updateBookmark()`, `deleteBookmark()`, `restoreBookmark()`, and `resetForTests()`. Manages `blob:` object URL creation and revocation cleanly (deferring revocation for undoable deletions until finalized).
    - Update `src/ui/presets/deepZoomPresets.ts`:
      - Add `'saved'` to `PresetTag` and `'saved'` to `PresetCategory`.
      - Make `thumbnailPath?: string` optional on `DeepZoomPreset`, add optional `thumbnailUrl?: string`, `roll?: number`, `projectionMode?: ProjectionMode`, and `createdAt?: number`. Define `CuratedPreset extends DeepZoomPreset { source: 'curated'; thumbnailPath: string }` and `UserBookmarkPreset extends DeepZoomPreset { source: 'user'; createdAt: number; thumbnailUrl?: string; roll: number; projectionMode: ProjectionMode }`, and narrow `DEEP_ZOOM_PRESETS: readonly CuratedPreset[]`.
      - Add pure helpers:
        - `resolvePresetThumbnailUrl(preset: DeepZoomPreset, baseUrl: string): string | null`
        - `classifyFractalFamily(sliceAngle: number, exponent: number): FractalFamily`
        - `buildDefaultBookmarkTitle(viewportState): string` (uses active converged `lastLandmarkResult` when present, otherwise `<Family> · <zoomLabel>`)
        - `buildUserBookmarkTags(zoomExp: FloatExp): PresetTag[]` (always includes `'saved'`, plus `'deep-zoom'` when `zoomExp < 1e-5`)
        - `foldViewportCoordinates(viewportState, rebaseAnchor?): Promise<{ anchorZr, anchorZi, anchorCr, anchorCi }>`:
          - **Pure Mandelbrot** (`isPurePlane(sliceAngle)` && `!isJulia`): fold `panOffsetX/Y` into `anchorCr/Ci` (via `rebaseAnchor` when non-zero & provided; f64 fallback otherwise), **and** fold any non-zero `deltaZr/Zi` into `anchorZr/Zi` via f64 addition (preserving exact string when `delta === 0`).
          - **Pure Julia** (`isPurePlane(sliceAngle)` && `isJulia`): fold `panOffsetX/Y` into `anchorZr/Zi` (via `rebaseAnchor` when non-zero & provided; f64 fallback otherwise), **and** fold any non-zero `deltaCr/Ci` into `anchorCr/Ci` via f64 addition (preserving exact string when `delta === 0`).
          - **Oblique 4D slice** (`!isPurePlane(sliceAngle)`): fold all four non-zero `deltaZr/Zi/Cr/Ci` via f64 addition directly without calling `rebaseAnchor`.
      - Update `filterPresets()` to handle `category === 'saved'` (`preset.source === 'user'` or `preset.tags.includes('saved')`).
      - Update `applyDeepZoomPreset(preset: DeepZoomPreset, aspect = 1.0)` to pass `preset.roll ?? 0` and `preset.projectionMode ?? 'planar'` into `viewportStore.setAnchorsAndDeltas(...)` and forward `aspect` to `promoteRenderModeForDeepZoom(preset.zoomExp, preset.projectionMode ?? 'planar', aspect)`, while preserving `renderStore` visual settings.
    - Lockstep update in `src/ui/components/BookmarksNavigator.tsx`: add `saved: 0` to `categoryCounts` (`Record<PresetCategory, number>`) so `tsc -b` stays green in Batch 1.
    - Add topical Vitest unit tests:
      - `src/util/__tests__/bookmarkStorage.spec.ts` (IndexedDB mock/fallback CRUD, ordering, `null` thumbnail, corrupt-record resilience).
      - `src/ui/stores/__tests__/userBookmarkStore.spec.ts` (hydration, add/update/delete/restore lifecycle, `URL.createObjectURL` / `URL.revokeObjectURL` cleanup).
      - Extend `src/ui/presets/__tests__/deepZoomPresets.spec.ts` (`'saved'` tag/category filtering, `roll`/`projectionMode`/`aspect` restore, default title generation, family classification, coordinate folding across pure Mandelbrot, pure Julia, orthogonal shallow deltas, and oblique 4D slices).
  - **Key Invariants / Acceptance Criteria**:
    - All 19 curated presets and existing tests remain green with zero regressions.
    - `applyDeepZoomPreset()` never mutates `renderStore` visual style (palette, coloring, surface, lighting) except `promoteRenderModeForDeepZoom()`.
    - Coordinate folding preserves exact strings when deltas/panOffsets are zero and folds all active/orthogonal axes accurately across Mandelbrot, Julia, and 4D slices.
    - `npm run presubmit` passes cleanly.
  - **Verification Tier**: `Tier 1: Pure Host`
  - **Suggested Worktree Name**: `.worktrees/user-bookmarks-store`

- [x] **Batch 2: Thumbnail Capture, Bookmark Editor Dialog & Location Atlas UI**
  - **Scope & Primary Files**:
    - Update `src/engine/engineBridge.ts`, `src/ui/components/ApeironViewport.tsx`, and lockstep test mocks (`src/ui/components/__tests__/ExportPanel.spec.tsx`, `src/ui/components/__tests__/ApeironHUD.spec.tsx`):
      - Add `CaptureThumbnailOptions` (`width?: number`, `height?: number`, `quality?: number`, `signal?: AbortSignal`) / `CaptureThumbnailResult` (`blob: Blob`, `width: number`, `height: number`) and `engineBridge.captureThumbnail(options?)`.
      - Implement in `ApeironViewport.tsx` by reusing `engine.exportStill(320, 200, ...)` (`samplesPerPixel: 2`, passing `signal`) with the active `effectiveColorPhase` and cached deep-zoom orbit (computing an export orbit only when needed, sharing helper logic with `exportStill`), encoded via `encodeRgbaToBlob(..., 'webp', 0.82)` with automatic PNG fallback if WebP encoding fails or yields non-WebP.
    - Create `src/ui/components/BookmarkEditorDialog.tsx` & `src/ui/components/BookmarkEditorDialog.css`:
      - Unified glassmorphic modal supporting `mode: 'create'` and `mode: 'edit'` rendered via `createPortal(..., document.body)`.
      - Create mode: triggers `captureThumbnail({ signal })` + `foldViewportCoordinates(..., engineBridge.rebaseAnchor)` on open (aborting capture and revoking preview URL on unmount/cancel), renders 16:10 thumbnail preview (with loading shimmer and graceful fallback placeholder if capture fails), pre-fills and auto-selects default title, allows optional blank description, shows read-only family + zoom badges, and saves to `userBookmarkStore` on submit/`Enter` (even if thumbnail is `null`).
      - Edit mode: shows existing thumbnail (or placeholder) + family/zoom badges, pre-fills current title and description, disables Save when title is blank/whitespace, updates metadata in place via `userBookmarkStore.updateBookmark()`.
      - Registers `Escape` listener in the **capture phase** (`window.addEventListener('keydown', ..., true)`) calling `e.preventDefault(); e.stopPropagation()` so dismissing the dialog never closes an underlying `BookmarksNavigator` or exits Zen mode.
    - Update `src/ui/components/BookmarksNavigator.tsx`, `src/ui/components/BookmarksNavigator.css`, and `src/ui/App.tsx`:
      - Hydrate `userBookmarkStore` on startup in `src/ui/App.tsx` (and ensure idempotent hydration in `BookmarksNavigator`).
      - Merge user bookmarks (newest-first) ahead of `DEEP_ZOOM_PRESETS`.
      - Pass live viewport aspect (`engineBridge.getViewportResolution()`) to `applyDeepZoomPreset(preset, aspect)`.
      - Guard `BookmarksNavigator`'s `Escape` listener with `if (e.key === 'Escape' && !e.defaultPrevented)`.
      - Add **`Saved`** tab right after `All` in `CATEGORY_TABS` with live count badge.
      - Add **`+ Save Current View`** button in the Atlas header (opening `BookmarkEditorDialog` in create mode), with responsive wrapping/compact sizing on narrow mobile viewports (`< 640px`).
      - Render `source === 'user'` cards with a **`Saved`** pill badge, optional description (omitted cleanly when blank), thumbnail placeholder when `thumbnailUrl` is `null`, and non-nested sibling **Edit** and **Delete** icon buttons (hover/focus-within reveal on `@media (hover: hover)` desktop, always visible on touch/mobile).
      - Implement immediate delete with a 5-second glassmorphic **Undo** toast banner (`Deleted "<name>" · Undo`) inside the Atlas shell; finalize blob/URL revocation when the timer expires or Atlas closes.
      - Add tailored empty state for the `Saved` tab when 0 user bookmarks exist (with `+ Save Current View` CTA).
    - Update `src/ui/components/ApeironHUD.tsx`:
      - Add global `S` keyboard shortcut (ignored in editable targets, when modifiers are held, or when `BookmarkEditorDialog` is already open; works in normal view and Zen mode) to open `BookmarkEditorDialog` in create mode.
      - Render `BookmarkEditorDialog` outside the `!isHudHidden` guard (alongside `<OrbitLoadingOverlay />`) so `S` works seamlessly in Zen mode.
    - Update `docs/design/interface/user-experience.md` to document user bookmark capture (`S` / Atlas `+ Save Current View`), `Saved` tab filtering, and edit/delete with undo.
    - Add/update Vitest component tests:
      - `src/ui/components/__tests__/BookmarkEditorDialog.spec.tsx` (create flow with async thumbnail capture & default title, failed capture fallback, AbortSignal cancellation on unmount, edit flow, blank description, validation, capture-phase Escape isolation).
      - Extend `src/ui/components/__tests__/BookmarksNavigator.spec.tsx` (reset `userBookmarkStore` in `beforeEach`/`afterEach` for test isolation; test `Saved` tab + counts, user bookmark rendering, non-nested Edit/Delete buttons, edit persistence, delete + Undo restore, tailored `Saved` empty state, `+ Save Current View` trigger, `aspect` forwarding on click).
      - Extend `src/ui/components/__tests__/ApeironHUD.spec.tsx` (`S` shortcut opens save dialog in normal and Zen mode, respects editable targets/modifiers, no-op when already open, Escape closes only dialog in Zen mode).
  - **Key Invariants / Acceptance Criteria**:
    - Zero React DOM or React state introduced into the WebGPU rAF render loop.
    - No nested `<button>` elements inside bookmark cards (HTML/a11y compliant).
    - All `engineBridge.register(...)` callers and test mocks updated in lockstep.
    - `npm run presubmit` (Tier 1 + Tier 2 headless WebGPU) passes cleanly.
    - Concrete Tier 3 browser smoke-test checklist included in handoff.
  - **Verification Tier**: `Tier 3: Interactive Browser / Visual`
  - **Suggested Worktree Name**: `.worktrees/user-bookmarks-ui`

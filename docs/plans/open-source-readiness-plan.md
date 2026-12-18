# Open-Source Readiness Plan

Operational batch plan to prepare **Apeiron** for public open-source release on GitHub (`https://github.com/jtdubs/apeiron`), matching the standards of our public peer repositories (`leaf`, `fullstack`).

- **License**: `MIT-0` (MIT No Attribution)
- **Tagline**: `Boundless fractal exploration in the browser.`
- **GitHub Pages Layout**: Live WebGPU app at `https://jtdubs.github.io/apeiron/`; `mdBook` guide & tutorial at `https://jtdubs.github.io/apeiron/docs/`.

---

## Wave 1 — Foundation, Governance & Pipelines (No Phase 21 Dependency)

- [x] **Batch 1: Hygiene, Licensing & Dependency Audits**
  - **Objective**: Remove third-party PDFs and stale `external/` scratch notes from `HEAD`, fold prior-art references and paper citations into `docs/reference/README.md`, add `MIT-0` `LICENSE`, align package metadata, and enforce permissive dependency licensing.
  - **Scope & Primary Files**: `LICENSE`, `package.json`, `rust-math/Cargo.toml`, `rust-math/deny.toml`, `scripts/checkLicenses.js`, `docs/reference/README.md`, `docs/README.md`, removal of `external/` and `docs/reference/*.pdf`.
  - **Verification Tier**: Tier 1 (`npm run presubmit:tier1` + `npm run lint:licenses`).

- [x] **Batch 2: Community Health, Governance & GitHub Templates**
  - **Objective**: Add contributor, security, conduct, changelog, issue/PR templates, and Dependabot configuration.
  - **Scope & Primary Files**: `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, `CHANGELOG.md`, `.github/ISSUE_TEMPLATE/{bug_report,feature_request,config}.yml`, `.github/pull_request_template.md`, `.github/dependabot.yml`.
  - **Verification Tier**: Tier 1 (`npm run presubmit:tier1`).

- [x] **Batch 3: CI & Release Pipeline Hardening**
  - **Objective**: Add Prettier check and license checks to `presubmit:tier1` and `ci.yml`; upgrade `release.yml` with version-match guard, `presubmit:tier1` gate, `CHANGELOG.md` GitHub Release creation (with pre-release support), and `dist/docs/` staging support; add `docs/releasing.md` and update `.agents/skills/release/SKILL.md`.
  - **Scope & Primary Files**: `.github/workflows/ci.yml`, `.github/workflows/release.yml`, `package.json`, `docs/releasing.md`, `docs/README.md`, `.agents/skills/release/SKILL.md`.
  - **Verification Tier**: Tier 1 (`npm run presubmit:tier1` + `npm run build`).

---

## Wave 2 — User-Facing Assets, Book & Public Launch (Blocked on Phase 21)

- [x] **Batch 4: Headless Asset Renderer & Root `README.md`**
  - **Objective**: Extend `TestRenderSession` with `scripts/renderBookAssets.ts` (`npm run render:docs`) to deterministically render hero and tutorial fractal PNG/WebP stills from Phase 21 presets + Histogram Coloring (with multi-frame supersampling), capture HUD/Telemetry screenshots, and author the root `README.md`.
  - **Scope & Primary Files**: `scripts/renderBookAssets.ts`, `assets/`, `README.md`, `package.json`.
  - **Verification Tier**: Tier 2 (headless WebGPU render script + `npm run presubmit`).

- [x] **Batch 5: `mdBook` Guide & Interactive Tutorial (`book/`)**
  - **Objective**: Author an `mdBook` user guide and 5-part tutorial with live deep links directly into `https://jtdubs.github.io/apeiron/#...`, validate `mdbook build book` in `ci.yml`, and bundle `book/book` into `dist/docs/` in `release.yml` (plus `docs.yml` for `book/**` updates on `main`).
  - **Scope & Primary Files**: `book/book.toml`, `book/src/**`, `book/theme/**`, `.github/workflows/ci.yml`, `.github/workflows/release.yml`, `.github/workflows/docs.yml`, `README.md`.
  - **Verification Tier**: Tier 1 (`mdbook build book` + `npm run presubmit:tier1` + `npm run build`).

- [ ] **Batch 6: Pre-Public History Purge, GitHub Metadata & `v0.1.0` Launch**
  - **Objective**: Once all worktrees are pruned, rewrite git history with `git-filter-repo` to purge the 3 third-party PDFs from older commits, force-push `main`, configure GitHub About box (`Boundless fractal exploration in the browser.`, homepage `https://jtdubs.github.io/apeiron/`, curated topics, disable Wiki), enable branch protection & Private Vulnerability Reporting, flip visibility to `PUBLIC`, and cut `v0.1.0` via `/release`.
  - **Scope & Primary Files**: Git history & GitHub repository settings (no source edits).
  - **Verification Tier**: GitHub Actions `ci.yml` + `release.yml` green, live app & docs verified at `https://jtdubs.github.io/apeiron/` and `https://jtdubs.github.io/apeiron/docs/`.

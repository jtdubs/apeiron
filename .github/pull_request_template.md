## Summary

<!-- Briefly describe what this PR changes and why. -->

## Verification

- [ ] `npm run presubmit:tier1` (`build:deps`, Prettier, `cargo fmt`, `tsc -b`, ESLint, Clippy, license checks, Rust tests, Vitest) passes locally
- [ ] If touching shaders, WebGPU passes, or deep-zoom math, `npm run presubmit` (including `lint:wgsl`, `test:engine`, and `test:deep-zoom`) passes locally
- [ ] Architectural boundaries preserved (Zero React DOM in hot paths, math strictly in Rust/WGSL, buffer layouts in `schema/MemoryLayout.json`)
- [ ] Relevant documentation updated (`docs/`, `CHANGELOG.md` if user-facing)
- [ ] If touching interactive canvas/HUD/visuals, describe browser smoke-testing performed below:

<!-- Optional: browser/GPU smoke-test notes. -->

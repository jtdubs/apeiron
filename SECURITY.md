# Security Policy

## Supported Versions

Security fixes are applied to the latest release on the `main` branch (and deployed to GitHub Pages).

| Version | Supported |
| :--- | :--- |
| Latest release / `main` | Yes |
| Older releases | No |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

Instead, please report them privately using [GitHub Private Vulnerability Reporting](https://github.com/jtdubs/apeiron/security/advisories/new).

When reporting an issue, please include:
- A clear description of the vulnerability and its potential impact
- Steps to reproduce or a minimal proof of concept
- Affected Apeiron version or commit hash, plus browser/OS details if applicable

### Areas of Particular Security Interest

Apeiron runs entirely client-side in the browser with no backend server, so security-relevant boundaries include:
- **URL hash / deep-link parsing**: Untrusted URL parameters causing DOM injection (XSS), prototype pollution, or unbounded memory/CPU allocation in the UI or WebWorker.
- **Rust/WASM math core (`rust-math/`)**: Memory-safety issues, integer overflows, or denial-of-service panics triggered by malformed arbitrary-precision coordinate strings.
- **WebGPU shader & buffer bounds**: Out-of-bounds buffer indexing or GPU driver hangs/TDR crashes triggered by crafted viewport parameters.
- **Supply chain**: Compromised npm or Cargo dependencies.

## Disclosure Process

We aim to acknowledge security reports within 72 hours and will work with you to validate, fix, and coordinate disclosure once a patch is available.

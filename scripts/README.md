# Scripts

## Overview

Build and packaging scripts for the PipoApply Chrome Manifest V3 (MV3) extension. Currently contains the extension compilation script that runs the Vite/Bun build, verifies required output artifacts, and generates `dist/manifest.json`.

## Interface

- `compile-extension.js` (CLI script, executed via `node scripts/compile-extension.js` or `bun scripts/compile-extension.js`): Top-level build orchestrator; exits with code `0` on success or `1` on failure.
- `compile-extension.js:rootDir`: Resolved workspace root (`path.resolve(import.meta.dirname, "..")`).
- `compile-extension.js:distDir`: Resolved build output directory (`path.resolve(rootDir, "dist")`).
- `compile-extension.js:requiredArtifacts`: List of build outputs verified after `bun run build` (`background.js`, `content.js`, `pdf.worker.min.mjs`, `sidepanel.html`, `dashboard.html`).
- `compile-extension.js:manifest`: Generated MV3 manifest object populated with `../package.json` version (fallback `"0.1.0"`), permissions, host permissions, content script rules, and web-accessible resources.

## Invariants

- All five entries in `compile-extension.js:requiredArtifacts` must exist in `dist/` after `bun run build`; any missing file throws an error and aborts before `manifest.json` is written.
- `dist/manifest.json` always targets `manifest_version: 3` with `sidepanel.html` as the default side panel, `background.js` as the service worker, `content.js` injected at `document_idle` across all frames on supported ATS domains (`greenhouse.io`, `lever.co`, `ashbyhq.com`, `myworkdayjobs.com`), and `pdf.worker.min.mjs` exposed as a web-accessible resource.
- Version is sourced from `../package.json` (`pkg.version || "0.1.0"`).

## Side Effects

- Executes `bun run build` synchronously in `rootDir` with inherited stdio, mutating `dist/`.
- Reads `../package.json` and checks existence of files in `dist/`.
- Writes `dist/manifest.json` (UTF-8, 2-space indented JSON with trailing newline).
- Writes status logs to `stdout`/`stderr` and calls `process.exit(1)` on any caught error.

## Verification

Run the repository test suite from the workspace root:

```bash
bun test
```

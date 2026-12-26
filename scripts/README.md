# Scripts

## Overview

Build, packaging, documentation validation, and browser attachment scripts for the PipoApply Chrome Manifest V3 (MV3) extension. Contains the extension compilation script (`compile-extension.js`) that runs the Vite/Bun build, verifies required output artifacts, and generates `dist/manifest.json`, the zero-dependency EGM v0.2.0 documentation validator (`check-egm-docs.js`), and the Windows Playwright Chrome CDP attachment helper (`playwright-attach.ps1`).

## Interface

- `compile-extension.js` (CLI script, executed via `node scripts/compile-extension.js` or `bun scripts/compile-extension.js`): Top-level build orchestrator; exits with code `0` on success or `1` on failure.
- `compile-extension.js:rootDir`: Resolved workspace root (`path.resolve(import.meta.dirname, "..")`).
- `compile-extension.js:distDir`: Resolved build output directory (`path.resolve(rootDir, "dist-e2e")` when `PIPO_E2E_LOCALHOST=1`, otherwise `path.resolve(rootDir, "dist")`).
- `compile-extension.js:requiredArtifacts`: List of build outputs verified after `bun run build` (`dist/background.js`, `dist/content.js`, `dist/pdf.worker.min.mjs`, `dist/theme-init.js`, `dist/sidepanel.html`, `dist/dashboard.html`, or their `dist-e2e/` equivalents when `PIPO_E2E_LOCALHOST=1`).
- `compile-extension.js:manifest`: Generated MV3 manifest object populated with `../package.json` version (fallback `"0.1.0"`), permissions, host permissions, content script rules, and web-accessible resources. When `PIPO_E2E_LOCALHOST=1` is set in the environment, compiles into `dist-e2e/` and appends `"http://127.0.0.1/*"` to `host_permissions` and `content_scripts[0].matches` for local Tier 1 E2E fixture testing; default builds write to `dist/` and omit all localhost entries.
- `check-egm-docs.js` (CLI script & ES module, executed via `bun run check:docs`, `node scripts/check-egm-docs.js [rootDir]`, or `bun scripts/check-egm-docs.js [rootDir]`): Standalone EGM v0.2.0 validator exporting `REQUIRED_HEADINGS`, `TEST_COVERAGE_SUBDIRS`, `TOP_LEVEL_EGM_READMES`, `findEgmDirectories`, `findEgmReadmes`, `extractHeadings`, `extractRelativeLinks`, `extractExportedSymbols`, `hasChildDirectoryReference`, `extractBacktickedSiblingFiles`, `extractBacktickedTestFiles`, and `validateEgmDocs(rootDir)`. Rejects unknown CLI flags starting with `-` (and extra positional arguments) with an error on `stderr` and exit code `1`; otherwise exits with code `0` when all checks pass or `1` with file-level diagnostics on any failure.
- `playwright-attach.ps1` (PowerShell helper, executed via `pwsh scripts/playwright-attach.ps1 [-ProfileName "<name>"] [<playwright-cli commands...>]`): Attaches `playwright-cli` to an authenticated Chrome profile via the Playwright Extension (`extension://chrome/<ProfileName>`, defaulting to `PLAYWRIGHT_CHROME_PROFILE` or `"Profile 13"`), loading `PLAYWRIGHT_MCP_EXTENSION_TOKEN` from the environment or gitignored `.env.playwright` / `scratch/.env.playwright`, and runs any passed `playwright-cli -s=chrome` commands in the same session so the daemon stays alive on Windows.

## Invariants

- All six entries in `compile-extension.js:requiredArtifacts` must exist in `dist/` after `bun run build`; any missing file throws an error and aborts before `dist/manifest.json` is written.
- `dist/manifest.json` always targets `manifest_version: 3` with `sidepanel.html` as the default side panel, `dist/background.js` as the service worker, `host_permissions` merging `builtinAtsPortals`, `requiredAiOrigins`, and `jobDiscoveryOrigins` from [`src/core/permissions/originRegistry.json`](../src/core/permissions/originRegistry.json), `optional_host_permissions` set to `["https://*/*"]`, `commands` defining `fill-page` (`Alt+Shift+F`) and `toggle-sidepanel` (`Alt+Shift+P`), `content_scripts` injecting `dist/content.js` at `document_idle` across all frames scoped strictly to `builtinAtsPortals` match patterns, and `pdf.worker.min.mjs` exposed as a web-accessible resource. Default (production) builds never include `http://127.0.0.1/*` unless `PIPO_E2E_LOCALHOST=1` is explicitly set.
- Version is sourced from `../package.json` (`pkg.version || "0.1.0"`).
- `check-egm-docs.js` depends only on Node.js built-in modules (`node:fs` and `node:path`), never mutates workspace files or `dist/`, and enforces:
  - Five required EGM v0.2.0 headings (`Overview`, `Interface`, `Invariants`, `Side Effects`, `Verification`) and valid relative Markdown links across top-level contract files (`README.md`, `tests/README.md`, `.github/workflows/README.md`, `docs/README.md`) without requiring recursive `README.md` files under `tests/` or `docs/`.
  - Dedicated `tests/` coverage on `tests/README.md` verifying that every test, helper, and fixture file (`.ts`, `.tsx`, `.js`, `.cjs`, `.html`) under `tests/unit/`, `tests/e2e/`, and `tests/fixtures/` is indexed and flagging stale backticked test or fixture filenames (ignoring fenced code blocks).
  - Mandatory `README.md` presence in every directory under `src/` and `scripts/`, plus direct child-directory indexing in every parent `README.md`.
  - Sibling non-barrel file coverage (`.ts`, `.tsx`, `.cjs`, `.js`, `.css`, `.json`, excluding `index.ts`, `main.tsx`, and `*.test.*`/`*.spec.*` files), exported symbol coverage for `.ts`/`.tsx` files, and stale sibling file reference detection for backticked bare filenames (ignoring fenced code blocks and cross-directory paths).
  - Strict CLI argument parsing that rejects unknown flags starting with `-` or extra positional arguments with exit code `1` instead of treating flags as directory paths.

## Side Effects

- `compile-extension.js`: Executes `bun run build` synchronously in `rootDir` with inherited stdio (passing `PIPO_OUT_DIR=dist-e2e` when `PIPO_E2E_LOCALHOST=1`), mutating `dist/` (or `dist-e2e/` for Tier 1 E2E builds); reads `../package.json` and `src/core/permissions/originRegistry.json`; writes `dist/manifest.json` (or `dist-e2e/manifest.json`, UTF-8, 2-space indented JSON with trailing newline); writes status logs to `stdout`/`stderr` and calls `process.exit(1)` on any caught error.
- `check-egm-docs.js`: Read-only filesystem inspection of `README.md`, `tests/README.md`, `tests/unit/`, `tests/e2e/`, `tests/fixtures/`, `.github/workflows/README.md`, `docs/README.md`, `src/`, and `scripts/`; writes pass/failure diagnostics to `stdout`/`stderr` and calls `process.exit(1)` on invalid CLI arguments or validation failures.
- `playwright-attach.ps1`: When `PLAYWRIGHT_MCP_EXTENSION_TOKEN` is unset, reads the first existing `.env.playwright` or `scratch/.env.playwright` file at the repository root and assigns parsed entries to `Env:` process environment variables; attaches `playwright-cli` to Chrome CDP at `extension://chrome/<ProfileName>`; and runs `playwright-cli -s=chrome tab-list` (when no commands are passed) or executes each passed command via `Invoke-Expression`.

## Verification

Run the EGM documentation check and repository test suite from the workspace root:

```bash
bun run check:docs
bun test
```

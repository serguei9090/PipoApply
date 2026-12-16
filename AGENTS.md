# Agent and Contributor Guidelines

## Prerequisites

- **Bun** (for dependency installation, typechecking, unit tests, and Vite builds)
- **Node.js 22** (required alongside Bun by `scripts/compile-extension.cjs` for building the Chrome MV3 extension)

## Local Setup

Install dependencies using the frozen lockfile to match CI:

```bash
bun install --frozen-lockfile
```

## Verification Commands (CI-Matched)

Run all three verification checks locally before pushing or opening a pull request. These commands match the `typecheck`, `test`, and `build-extension` jobs in `.github/workflows/ci.yml`:

```bash
bun run lint
bun test
bun run build:extension
```

- `bun run lint` — Runs strict TypeScript typechecking (`tsc --noEmit`).
- `bun test` — Runs the Bun unit test suite.
- `bun run build:extension` — Compiles the Chrome MV3 extension via `node scripts/compile-extension.cjs` and verifies `dist/background.js`, `dist/content.js`, `dist/pdf.worker.min.mjs`, `dist/sidepanel.html`, `dist/dashboard.html`, and `dist/manifest.json`.

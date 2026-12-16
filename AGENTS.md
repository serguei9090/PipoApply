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

## Formatting (`biome.json`)

Code formatting, import organization, and recommended lint rules are configured in [`biome.json`](./biome.json):

```bash
bun run format
```

- `bun run format` — Runs `biome check --write .` to format files (tabs, 100-character line width, double quotes), organize imports, and apply Biome checks.
- `bun run check` — Runs `biome check .` without writing changes.

## EGM v0.2.0 Documentation Synchronization

Major top-level directories (`scripts/`, `src/`, `tests/`, `.github/workflows/`, `docs/`) and `src/` subsystems maintain local EGM v0.2.0 `README.md` contracts with five standard sections: `Overview`, `Interface`, `Invariants`, `Side Effects`, and `Verification`.

- Read the relevant directory `README.md` contract before modifying implementation files in that area.
- When adding, renaming, or removing directories, public exports, build scripts, or workflows, update both the local `README.md` and its parent index (`README.md`, `src/README.md`, etc.) in the same pull request.
- Keep `AGENTS.md` as the single source of truth for prerequisites, formatting, and verification commands.

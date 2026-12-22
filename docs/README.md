# `docs`

## Overview

Repository reference documentation directory holding PipoApply's UI design system specification and historical architecture blueprint under `docs/designs/`.

## Interface

### `docs/designs/`

- `DESIGN.md` — UI & Visual Design System specification covering the Light-first and Dark theme strategy, `src/styles/tokens.css` token architecture, Local (Teal) vs. AI (Indigo) visual separation, and layout specifications for the Side Panel, Full-Page Dashboard, and Shadow DOM Overlay.
- `IMPLEMENTATION_PLAN.md` — Historical 4-phase architecture and implementation blueprint referencing `concepts_brief.md` and `DESIGN.md`.

## Invariants

- **Documentation-Only Directory:** `docs/` contains static Markdown reference documents and zero runtime TypeScript, CSS, or extension build inputs.
- **Contract Precedence:** Live runtime behavior and directory contracts are governed by source code and local EGM v0.2.0 `README.md` files; design documents in `docs/designs/` provide architectural and visual context.

## Side Effects

- None. Files in `docs/` are not read by `vite.config.ts`, `scripts/compile-extension.js`, or the Chrome MV3 runtime.

## Verification

Verify that relative Markdown links resolve and that repository checks remain green:

```bash
bun run check:docs
bun run lint
bun test
bun run build:extension
```

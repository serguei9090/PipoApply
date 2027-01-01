# `src/styles`

## Overview

Single-source styling layer for the PipoApply Chrome Manifest V3 extension. Holds `tokens.css`, which defines all semantic color, typography, radius, elevation, and z-index CSS custom properties for Light and Dark modes, bridges them into Tailwind CSS v4 utility tokens, and ensures visual parity across the Side Panel, full-page Dashboard, and in-page Shadow DOM Overlay.

## Interface

- `tokens.css` — Canonical stylesheet imported by UI entrypoints:
  - `@import "tailwindcss";` — Loads Tailwind CSS v4 utilities for the Side Panel and Dashboard.
  - `:root, :host` — Default Light theme custom properties and `color-scheme: light`:
    - Cool Slate neutrals (`--bg-canvas`, `--bg-surface`, `--bg-subtle`, `--bg-overlay`, `--border-default`, `--border-strong`, `--border-overlay`, `--text-primary`, `--text-secondary`, `--text-muted`).
    - Deep Teal brand primary (`--color-primary`, `--color-primary-hover`, `--color-primary-soft`, `--color-primary-text`).
    - Semantic states: Emerald success (`--color-success*`), Amber warning (`--color-warning*`), Rose danger (`--color-danger*`), and Indigo AI-only accent (`--color-ai*`).
    - Focus, elevation, typography, radii, and layering (`--color-focus-ring`, `--shadow-sm`, `--shadow-md`, `--shadow-overlay`, `--font-sans`, `--font-mono`, `--radius-sm`, `--radius-md`, `--radius-lg`, `--radius-full`, `--z-overlay`).
    - Scroll-safe offsets (`--scroll-offset-top`, `--scroll-offset-bottom`, `--scroll-offset-buffer`) for WCAG 2.2 SC 2.4.11 Focus Not Obscured (`scroll-padding-top` / `scroll-padding-bottom` applied on `:root` and `.scroll-safe-container` per Technique C43).
  - `[data-theme="dark"], :host([data-theme="dark"])` — Dark theme overrides (`color-scheme: dark`) for all neutral, brand, semantic, focus, and shadow tokens.
  - `@media (prefers-color-scheme: dark)` (`:root:not([data-theme])`) — Pre-paint dark fallback applying `color-scheme: dark` and dark tokens before `data-theme` is initialized.
  - `@theme` — Tailwind v4 bridge mapping CSS custom properties to utility tokens (`--color-canvas`, `--color-surface`, `--color-subtle`, `--color-overlay`, `--color-border`, `--color-border-strong`, `--color-border-overlay`, `--color-ink`, `--color-ink-secondary`, `--color-ink-muted`, `--color-brand`, `--color-brand-hover`, `--color-brand-soft`, `--color-ok`, `--color-warn`, `--color-err`, `--color-ai-accent`, `--font-sans`, `--font-mono`).
  - Global browser polish & scroll-safe utilities — `::selection` highlight, `input`/`textarea`/`select` `caret-color`, `.scroll-safe-container`, `.sidepanel-shell` (`100vh` fallback before `100dvh`), `.sticky-action-bar`, `@media (max-height: 480px)` short-viewport un-sticking rules (Technique C34), and `@media (prefers-reduced-motion: reduce)` motion reduction rules.

Consumers:
- `src/entrypoints/sidepanel/main.tsx` (direct CSS import)
- `src/entrypoints/dashboard/main.tsx` (direct CSS import)
- `src/entrypoints/contentOverlay.tsx` (imports `src/entrypoints/overlay.css` alongside `src/styles/tokens.css` as CSS text, strips `@import` directives from `tokens.css`, and adopts `[tokensSheet, overlaySheet]` into `shadow.adoptedStyleSheets`, with a `<style>` fallback if constructable stylesheets are unavailable)

## Invariants

- **Single Source of Truth:** All UI surfaces consume design tokens from `src/styles/tokens.css` rather than duplicating palette hex values across components.
- **Dual-Scope Compatibility:** Every theme variable is declared on both `:root` (document surfaces) and `:host` (Shadow DOM overlay), with matching `[data-theme="dark"]` and `:host([data-theme="dark"])` dark-mode selectors.
- **Dark-Theme Selector Parity:** `[data-theme="dark"]`, `:host([data-theme="dark"])`, and `@media (prefers-color-scheme: dark)` (`:root:not([data-theme])`) maintain exact token parity and `color-scheme: dark`, enforced by `tests/unit/uiTokensAndParity.test.tsx`.
- **WCAG 2.2 AA Contrast Thresholds:** Both Light and Dark themes enforce `>= 4.5:1` contrast for text, filled semantic buttons, and semantic soft-surface pairs (SC 1.4.3), and `>= 3.0:1` contrast for borders (`--border-strong`), focus rings (`--color-focus-ring`), and non-text UI controls (SC 1.4.11 & SC 2.4.7), enforced by `tests/unit/uiTokensAndParity.test.tsx`.
- **Shadow DOM Sheet Order:** `ContentOverlayController` adopts `[tokensSheet, overlaySheet]` into `shadow.adoptedStyleSheets` so `tokens.css` custom properties are available to `src/entrypoints/overlay.css` component rules inside the closed Shadow DOM.
- **Local vs. AI Visual Separation:** Deterministic local actions use `--color-primary` (Teal), while AI-assisted actions use `--color-ai` (Indigo).
- **Accessibility:** Respects `prefers-reduced-motion: reduce` by collapsing transitions, animations, and smooth scrolling.

## Side Effects

- Importing `tokens.css` in `sidepanel/main.tsx` and `dashboard/main.tsx` injects global CSS custom properties, Tailwind v4 utilities, selection/caret styles, and reduced-motion rules into those extension pages.
- Adopting `[tokensSheet, overlaySheet]` (`src/styles/tokens.css` and `src/entrypoints/overlay.css`) into `shadow.adoptedStyleSheets` inside `ContentOverlayController` scopes overlay tokens and component styles to the Shadow DOM root without leaking into host ATS pages.

## Verification

```bash
bun test tests/unit/uiTokensAndParity.test.tsx
bun test tests/unit/scrollSafeLayout.test.tsx
bun run lint
bun run build:extension
```

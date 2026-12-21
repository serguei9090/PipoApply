# Shared Component Library (`src/components`)

## Overview
Two-tier shared UI component library for PipoApply:
- `./ui/README.md` — Domain-agnostic accessible primitives (`Badge`, `Button`, `Card`, `ChipRemoveButton`, `Combobox`, `Input`, `LiveStatus`, `Modal`, `NullableBooleanField`, `ProgressBar`, `Select`, `SideDrawer`, `Switch`, `Tabs`, `Textarea`, `Toast`, `ToastProvider`, `ToggleChip`).
- `./common/README.md` — Reusable cross-cutting composites (`ConfirmDialog`, `DataTable`, `EmptyState`, `PageHeader`, `PrivacyBadge`, `StatusPill`) and document theme utilities (`common/theme.ts`).

## Interface
Subtree entry points:
- `ui/index.ts` — Re-exports all 18 UI primitives and their prop/variant types (`Badge`, `Button`, `Card`, `ChipRemoveButton`, `Combobox`, `Input`, `LiveStatus`, `Modal`, `NullableBooleanField`, `ProgressBar`, `Select`, `SideDrawer`, `Switch`, `Tabs`, `Textarea`, `Toast`, `ToastProvider`, `ToastViewport`, `useToast`, `ToggleChip`). See `./ui/README.md`.
- `common/index.ts` — Re-exports all shared composites and theme helpers (`ConfirmDialog`, `DataTable`, `EmptyState`, `PageHeader`, `PrivacyBadge`, `StatusPill`, `getMatchBadgeVariant`, `THEME_CACHE_KEY`, `applyDocumentTheme`, `nextThemeMode`, `resolveEffectiveTheme`, `subscribeToSystemTheme`). See `./common/README.md`.

## Invariants
- **One-way layering:** `common/` may depend on `ui/`, schema types (`../../core/schema`), and engine helpers (`../../core/engine`), while `ui/` remains strictly domain-agnostic with zero imports from `common/` or feature modules.
- **Accessibility by default:** Primitives enforce native HTML semantics, `useId`-linked labels/errors (`aria-invalid`, `aria-describedby`, `role="alert"`), `role="switch"`, `aria-modal="true"`, and `aria-live` regions.
- **Pure presentation:** Components hold at most local UI state (e.g., `DataTable` sort state) and delegate all domain actions via callbacks.

## Side Effects
- DOM/window side effects are isolated to:
  - `ui/Combobox.tsx:Combobox` (focuses the search input, scrolls the active option into view, and attaches `document` `mousedown` and `keydown` listeners while open, cleaning up on close/unmount).
  - `ui/Modal.tsx:Modal` (native `dialog.showModal()` with `open` attribute fallback, `<dialog>` `cancel` listener, dialog focus management, and `previousActive` focus restoration while open, inherited by `common/ConfirmDialog.tsx:ConfirmDialog`).
  - `ui/SideDrawer.tsx:SideDrawer` (`document` `keydown` `Escape` listener, drawer focus transfer, and `previousActive` / `fallbackFocusRef` focus restoration while open).
  - `ui/Tabs.tsx:TabList` (keyboard focus management calling `focus()` on newly activated tab buttons during `ArrowLeft`/`ArrowRight`/`Home`/`End` navigation).
  - `ui/Toast.tsx:Toast` (`window.setTimeout` auto-dismiss timer with hover/focus pause-and-resume).
  - `ui/ToastProvider.tsx:ToastViewport` (`createPortal` mounting the fixed toast viewport into `document.body`).
  - `common/theme.ts:applyDocumentTheme` (`document.documentElement.setAttribute("data-theme", ...)` and `localStorage` paint-cache mirroring).
  - `common/theme.ts:subscribeToSystemTheme` (`window.matchMedia("(prefers-color-scheme: dark)")` `change` listener when `mode === "system"`).

## Verification
```bash
bun test
```

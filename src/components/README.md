# Shared Component Library (`src/components`)

## Overview
Two-tier shared UI component library for PipoApply:
- `./ui/README.md` — Domain-agnostic accessible primitives (`Badge`, `Button`, `Card`, `Input`, `Modal`, `NullableBooleanField`, `Select`, `SideDrawer`, `Switch`, `Textarea`, `Toast`).
- `./common/README.md` — Reusable cross-cutting composites (`ConfirmDialog`, `DataTable`, `EmptyState`, `PageHeader`, `PrivacyBadge`, `StatusPill`) and document theme utilities (`common/theme.ts`).

## Interface
Subtree entry points:
- `ui/index.ts` — Re-exports all UI primitives and their prop/variant types (`Badge`, `Button`, `Card`, `Input`, `Modal`, `NullableBooleanField`, `Select`, `SideDrawer`, `Switch`, `Textarea`, `Toast`). See `./ui/README.md`.
- `common/index.ts` — Re-exports all shared composites and theme helpers (`ConfirmDialog`, `DataTable`, `EmptyState`, `PageHeader`, `PrivacyBadge`, `StatusPill`, `applyDocumentTheme`, `nextThemeMode`, `resolveEffectiveTheme`). See `./common/README.md`.

## Invariants
- **One-way layering:** `common/` may depend on `ui/` and schema types (`../../core/schema`), while `ui/` remains strictly domain-agnostic with zero imports from `common/` or feature modules.
- **Accessibility by default:** Primitives enforce native HTML semantics, `useId`-linked labels/errors (`aria-invalid`, `aria-describedby`, `role="alert"`), `role="switch"`, `aria-modal="true"`, and `aria-live` regions.
- **Pure presentation:** Components hold at most local UI state (e.g., `DataTable` sort state) and delegate all domain actions via callbacks.

## Side Effects
- DOM/window side effects are isolated to:
  - `ui/Modal.tsx:Modal` (native `dialog.showModal()` with `open` attribute fallback, `<dialog>` `cancel` listener, dialog focus management, and `previousActive` focus restoration while open, inherited by `common/ConfirmDialog.tsx:ConfirmDialog`).
  - `ui/SideDrawer.tsx:SideDrawer` (`document` `keydown` `Escape` listener, drawer focus transfer, and `previousActive` / `fallbackFocusRef` focus restoration while open).
  - `ui/Toast.tsx:Toast` (`window.setTimeout` auto-dismiss timer).
  - `common/theme.ts:applyDocumentTheme` (`document.documentElement.setAttribute("data-theme", ...)`).

## Verification
```bash
bun test
```

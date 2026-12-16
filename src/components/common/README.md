# Shared Composites & Theme Utilities (`src/components/common`)

## Overview
Reusable cross-cutting UI composites assembled from `../ui` primitives, plus document theme utilities. All public symbols are re-exported from `index.ts`.

## Interface
Barrel re-exports in `index.ts`:
- `ConfirmDialog.tsx:ConfirmDialog`, `ConfirmDialog.tsx:ConfirmDialogProps` — Confirmation modal wrapping `../ui/Modal:Modal` and `../ui/Button:Button` with `confirmLabel` (default `"Confirm"`), `cancelLabel` (default `"Cancel"`), and `danger` (default `true`, switching confirm button between `"danger"` and `"primary"`).
- `DataTable.tsx:DataTable`, `DataTable.tsx:DataTableProps`, `DataTable.tsx:DataTableColumn` — Generic sortable table with client-side column sorting (`sortable` + `sortValue`), `getRowKey`, `defaultSortKey`, `defaultSortDir` (default `"desc"`), and optional `empty` fallback node.
- `EmptyState.tsx:EmptyState`, `EmptyState.tsx:EmptyStateProps` — Dashed-border empty placeholder with optional `icon`, `title`, `description`, and `action` slot.
- `PageHeader.tsx:PageHeader`, `PageHeader.tsx:PageHeaderProps` — Page title bar (`<h1>`) with optional `subtitle` and right-aligned `actions` slot.
- `PrivacyBadge.tsx:PrivacyBadge`, `PrivacyBadge.tsx:PrivacyBadgeProps` — Displays `"100% Local"` (`Badge` `"success"`) when `aiProvider` is `"none"` (default), or `"AI Active: <provider>"` (`Badge` `"ai"`) for configured `AiProviderId` values (`gemini`, `openrouter`, `openai-compat`, `ollama`, `anthropic`).
- `StatusPill.tsx:StatusPill`, `StatusPill.tsx:StatusPillProps`, `StatusPill.tsx:PillStatus` — Maps application lifecycle statuses (`"filled" | "submitted" | "interview" | "rejected" | "archived" | "needs_check" | "not_logged"`) to `../ui/Badge:Badge` labels and variants.
- `theme.ts:resolveEffectiveTheme` — Resolves `ThemeMode` (`"light" | "dark" | "system"`) to `"light" | "dark"` using `window.matchMedia("(prefers-color-scheme: dark)")` when `"system"`.
- `theme.ts:applyDocumentTheme` — Applies the resolved theme to `document.documentElement`'s `data-theme` attribute.
- `theme.ts:nextThemeMode` — Cycles theme modes in deterministic order: `"system" -> "light" -> "dark" -> "system"`.

## Invariants
- `DataTable.tsx:DataTable` never mutates the input `rows` array; sorting operates on a shallow copy (`[...rows].sort(...)`), using numeric subtraction when both values are numbers and `String.prototype.localeCompare` otherwise.
- `DataTable.tsx:DataTable` renders `empty` directly when `rows.length === 0 && empty` is truthy.
- `PrivacyBadge.tsx:PrivacyBadge` exhaustively maps all non-`"none"` `AiProviderId` keys via `Record<Exclude<AiProviderId, "none">, string>`.
- `StatusPill.tsx:StatusPill` exhaustively maps every `PillStatus` union member via `Record<PillStatus, { label: string; variant: BadgeVariant }>`.
- `theme.ts:resolveEffectiveTheme` and `theme.ts:applyDocumentTheme` guard against non-browser environments (`typeof window === "undefined"` / `typeof document === "undefined"`).

## Side Effects
- `theme.ts:applyDocumentTheme`: Mutates `document.documentElement.setAttribute("data-theme", ...)` in the DOM.
- `ConfirmDialog.tsx:ConfirmDialog`: Inherits `Modal`'s `window` `keydown` listener and dialog focus side effects while `open` is `true`.
- All other exports (`DataTable`, `EmptyState`, `PageHeader`, `PrivacyBadge`, `StatusPill`, `resolveEffectiveTheme`, `nextThemeMode`) have no external side effects.

## Verification
```bash
bun test
```

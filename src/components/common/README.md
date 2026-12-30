# Shared Composites & Theme Utilities (`src/components/common`)

## Overview
Reusable cross-cutting UI composites assembled from `../ui` primitives, plus document theme utilities. All public symbols are re-exported from `index.ts`.

## Interface
Barrel re-exports in `index.ts`:
- `ConfirmDialog.tsx:ConfirmDialog`, `ConfirmDialog.tsx:ConfirmDialogProps` — Confirmation modal wrapping `../ui/Modal:Modal` and `../ui/Button:Button` with `confirmLabel` (default `"Confirm"`), `cancelLabel` (default `"Cancel"`), `danger` (default `true`, switching confirm button between `"danger"` and `"primary"` and focusing the safe `Cancel` button via `initialFocusRef`), optional `confirmDisabled` (default `false`) to disable the confirm button, optional `busy` (default `false`) / `busyLabel` to lock dialog dismissal (`dismissDisabled`), disable both footer buttons, render an inline spinner, and show busy text during in-flight actions, plus optional `fallbackFocusRef` and `shouldRestoreFocus` forwarded to `Modal`.
- `DataTable.tsx:DataTable`, `DataTable.tsx:DataTableProps`, `DataTable.tsx:DataTableColumn` — Generic sortable table with client-side column sorting (`sortable` + `sortValue`), muted `ArrowUpDown` sort cues on unsorted sortable headers with active brand-accented `ArrowUp`/`ArrowDown` indicators, optional visually hidden column headers (`headerVisuallyHidden`), `getRowKey`, `defaultSortKey`, `defaultSortDir` (default `"desc"`), accessible row selection (`selectedRowKey` applying `aria-current="true"`, left accent border `border-l-2 border-l-brand`, and an `sr-only` `"Selected"` cue in the first cell), and optional `empty` fallback node.
- `EmptyState.tsx:EmptyState`, `EmptyState.tsx:EmptyStateProps` — Dashed-border empty placeholder with optional `icon`, `title`, `description`, `action` slot, `headingLevel` (`"h2" | "h3"`, default `"h2"`), and `headingRef` (`Ref<HTMLHeadingElement>`, setting `tabIndex={-1}` on the heading when provided for programmatic focus).
- `PageHeader.tsx:PageHeader`, `PageHeader.tsx:PageHeaderProps` — Page title bar (`<h1>`) with optional `subtitle` and right-aligned `actions` slot.
- `PrivacyBadge.tsx:PrivacyBadge`, `PrivacyBadge.tsx:PrivacyBadgeProps` — Displays local-only (`100% Local`, success badge) vs. external AI (`AI Active: <provider>`, AI badge) status based on `aiProvider`, with `aria-hidden="true"` decorative icons and an optional `compact` mode (`Local` / `AI: <provider>`) that renders visible abbreviated text inside `aria-hidden="true"` paired with an `sr-only` full status label instead of `title`/`aria-label` on a generic `<span>`.
- `StatusPill.tsx:StatusPill`, `StatusPill.tsx:StatusPillProps`, `StatusPill.tsx:PillStatus` — Maps application lifecycle statuses (`"saved" | "filled" | "submitted" | "interview" | "offer" | "rejected" | "archived" | "needs_check" | "not_logged"`) to `../ui/Badge:Badge` labels and variants.
- `matchScoreBadge.ts:getMatchBadgeVariant` — Maps a numeric match score (`number | null | undefined`) to a `BadgeVariant` via `../../core/engine:getMatchScoreBand` (`"high"` -> `"success"`, `"medium"` -> `"warning"`, `"low"` -> `"danger"`, `"unavailable"` -> `"neutral"`).
- `theme.ts:THEME_CACHE_KEY` — `localStorage` key (`"pipoapply-theme"`) used as a synchronous pre-paint cache for `ThemeMode` while `localStore` in `chrome.storage.local` remains authoritative.
- `theme.ts:resolveEffectiveTheme` — Resolves `ThemeMode` (`"light" | "dark" | "system"`) to `"light" | "dark"` using `window.matchMedia("(prefers-color-scheme: dark)")` when `"system"`.
- `theme.ts:applyDocumentTheme` — Applies the resolved theme to `document.documentElement`'s `data-theme` attribute and mirrors the `ThemeMode` into `localStorage` under `THEME_CACHE_KEY` for synchronous pre-paint initialization.
- `theme.ts:subscribeToSystemTheme` — Subscribes to `window.matchMedia("(prefers-color-scheme: dark)")` `"change"` events when `mode === "system"`, re-applying `applyDocumentTheme("system")` on OS theme changes and returning a cleanup function.
- `theme.ts:nextThemeMode` — Cycles theme modes in deterministic order: `"system" -> "light" -> "dark" -> "system"`.

## Invariants
- `DataTable.tsx:DataTable` is wrapped in `React.memo`, never mutates the input `rows` array, and memoizes `sortedRows` on `[rows, activeSortValue, sortDir]` (operating on a shallow copy `[...rows].sort(...)`, using numeric subtraction when both values are numbers and `String.prototype.localeCompare` otherwise).
- `DataTable.tsx:DataTable` renders `empty` directly when `rows.length === 0 && empty` is truthy.
- `DataTable.tsx:DataTable` sets `scope="col"` on all `<th>` column headers (wrapping `header` in `<span className="sr-only">` when `headerVisuallyHidden` is `true`), sets `aria-sort` (`"ascending"`, `"descending"`, or `"none"`) on sortable headers (`sortable && sortValue`), enforces `min-h-6 min-w-6` (24x24px) minimum target sizing on sortable header buttons (including `headerVisuallyHidden` columns), and never sets `tabIndex` or `aria-selected` on `<tr>` elements inside the semantic `<table>`.
- `StatusPill.tsx:StatusPill` exhaustively maps every `PillStatus` union member via `Record<PillStatus, { label: string; variant: BadgeVariant }>`.
- `theme.ts:resolveEffectiveTheme`, `theme.ts:applyDocumentTheme`, and `theme.ts:subscribeToSystemTheme` guard against non-browser environments (`typeof window === "undefined"` / `typeof document === "undefined"` / missing `matchMedia` or `localStorage`).

## Side Effects
- `theme.ts:applyDocumentTheme`: Mutates `document.documentElement.setAttribute("data-theme", ...)` in the DOM and mirrors the `ThemeMode` to `localStorage` under `THEME_CACHE_KEY` (catching storage errors).
- `theme.ts:subscribeToSystemTheme`: Registers and cleans up a `change` event listener on `window.matchMedia("(prefers-color-scheme: dark)")` when `mode === "system"`.
- `ConfirmDialog.tsx:ConfirmDialog`: Inherits `Modal`'s native `dialog.showModal()` (with `open` attribute fallback), `<dialog>` `cancel` listener, dialog focus management, and `previousActive` focus restoration side effects while `open` is `true`.
- All other exports (`DataTable`, `EmptyState`, `PageHeader`, `PrivacyBadge`, `StatusPill`, `resolveEffectiveTheme`, `nextThemeMode`) have no external side effects.

## Verification
```bash
bun test
```

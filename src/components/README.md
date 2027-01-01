# Shared Component Library (`src/components`)

## Overview
Two-tier shared UI component library for PipoApply:
- `./ui/README.md` — Domain-agnostic accessible primitives (`Badge`, `Button`, `Card`, `Checkbox`, `ChipRemoveButton`, `Combobox`, `ExpandableText`, `Input`, `LiveStatus`, `Modal`, `NullableBooleanField`, `Popover`, `ProgressBar`, `Select`, `SideDrawer`, `StickyActionBar`, `Switch`, `Tabs`, `Textarea`, `Toast`, `ToggleChip`), the `createPauseableTimer` and `useFocusManagement` helpers (`focusElementSafely`, `focusFirstValidTarget`, `getAdjacentIndexAfterRemoval`), and the `useNativeDialog`, `usePauseableTimer`, `useRemovalFocus`, and `useTransitionFocus` hooks.
- `./common/README.md` — Reusable cross-cutting composites (`ConfirmDialog`, `DataTable`, `EmptyState`, `PageHeader`, `PrivacyBadge`, `StatusPill`) and document theme utilities (`common/theme.ts`).

## Interface
Subtree entry points:
- `ui/index.ts` — Re-exports all 21 UI primitives, the `STICKY_ACTION_BAR_SHORT_VIEWPORT_QUERY` constant, the `getFocusableElements`, `createPauseableTimer`, and `useFocusManagement` helpers (`focusElementSafely`, `focusFirstValidTarget`, `getAdjacentIndexAfterRemoval`), the `useNativeDialog`, `usePauseableTimer`, `useRemovalFocus`, and `useTransitionFocus` hooks, and their prop/variant/option/control types (`Badge`, `Button`, `Card`, `Checkbox`, `ChipRemoveButton`, `Combobox`, `ExpandableText`, `ExpandableTextProps`, `Input`, `LiveStatus`, `Modal`, `getFocusableElements`, `NullableBooleanField`, `Popover`, `ProgressBar`, `Select`, `SideDrawer`, `StickyActionBar`, `STICKY_ACTION_BAR_SHORT_VIEWPORT_QUERY`, `StickyActionBarElement`, `StickyActionBarProps`, `Switch`, `Tabs`, `TabList`, `Tab`, `TabPanel`, `Textarea`, `Toast`, `createPauseableTimer`, `PauseableTimer`, `PauseableTimerOptions`, `ToggleChip`, `focusElementSafely`, `focusFirstValidTarget`, `getAdjacentIndexAfterRemoval`, `useRemovalFocus`, `useTransitionFocus`, `FocusCandidate`, `FocusElementOptions`, `UseRemovalFocusOptions`, `UseRemovalFocusResult`, `UseTransitionFocusOptions`, `UseTransitionFocusResult`, `useNativeDialog`, `UseNativeDialogOptions`, `usePauseableTimer`, `UsePauseableTimerOptions`, `UsePauseableTimerControls`). See `./ui/README.md`.
- `common/index.ts` — Re-exports all shared composites and theme helpers (`ConfirmDialog`, `DataTable`, `EmptyState`, `PageHeader`, `PrivacyBadge`, `StatusPill`, `getMatchBadgeVariant`, `THEME_CACHE_KEY`, `applyDocumentTheme`, `nextThemeMode`, `resolveEffectiveTheme`, `subscribeToSystemTheme`). See `./common/README.md`.

## Invariants
- **One-way layering:** `common/` may depend on `ui/`, schema types (`../../core/schema`), and engine helpers (`../../core/engine`), while `ui/` remains strictly domain-agnostic with zero imports from `common/` or feature modules.
- **Accessibility by default:** Primitives enforce native HTML semantics, `useId`-linked labels/errors (`aria-invalid`, `aria-describedby`, `role="alert"`), `role="switch"`, `aria-modal="true"`, and `aria-live` regions.
- **Pure presentation:** Components hold at most local UI state (e.g., `DataTable` sort state) and delegate all domain actions via callbacks.

## Side Effects
- DOM/window side effects are isolated to:
  - `ui/Combobox.tsx:Combobox` (focuses the search input, scrolls the active option into view, and attaches `document` `mousedown` and `keydown` listeners while open, cleaning up on close/unmount).
  - `ui/ExpandableText.tsx:ExpandableText` (attaches a `ResizeObserver` to its paragraph element while collapsed to recompute overflow on viewport or zoom changes and disconnects on expand or unmount).
  - `ui/Modal.tsx:Modal` (delegates native `<dialog>` open/cancel/close/focus-restoration lifecycle to `ui/useNativeDialog.ts:useNativeDialog` while keeping `Tab` and `Shift+Tab` focus trapping inside the dialog while open, inherited by `common/ConfirmDialog.tsx:ConfirmDialog`).
  - `ui/useFocusManagement.ts` (`useTransitionFocus` and `useRemovalFocus` synchronously call `focus()` inside post-commit `useEffect` hooks only when explicitly requested via `requestFocus()` or `scheduleFocus(...)`, skipping disconnected, disabled, hidden, or inert targets and never stealing focus on initial mount).
  - `ui/useNativeDialog.ts:useNativeDialog` (native `dialog.showModal()` with `open` attribute fallback, initial dialog focus management, `<dialog>` `cancel` listener, teardown close, and `previousActive` / `fallbackFocusRef` focus restoration while open).
  - `ui/Popover.tsx:Popover` (while open, clamps the disclosure panel horizontally within the viewport via `translateX` on open and `window` `resize`, attaches `document` `mousedown`, capture-phase `document` `keydown` with `preventDefault()` and `stopPropagation()` on `Escape` restoring focus to the trigger, and container `focusout` listeners—ignoring `focusout` events with `relatedTarget === null`, using React `onMouseDown` on the panel to prevent non-interactive clicks from blurring active controls, and removing all listeners on close/unmount).
  - `ui/SideDrawer.tsx:SideDrawer` (`window.matchMedia("(min-width: 1024px)")` `change` listener, delegates native `<dialog aria-modal="true">` open/cancel/close lifecycle management on mobile viewports below `1024px` to `ui/useNativeDialog.ts:useNativeDialog`, focuses `<aside>` on desktop, registers a `document` `keydown` listener for `Escape` and mobile `Tab`/`Shift+Tab` focus trapping below `1024px`, and restores focus to `previousActive` / `fallbackFocusRef` on close/unmount).
  - `ui/StickyActionBar.tsx:StickyActionBar` (while visible, observes its rendered element via `ResizeObserver` and subscribes to `window.matchMedia("(max-height: 480px)")` `change` events to write `--scroll-offset-bottom` on the active scroll container, disconnecting the observer, removing the media-query listener, and resetting `--scroll-offset-bottom` to `"0px"` on hide/unmount).
  - `ui/Tabs.tsx:TabList` (keyboard focus management calling `focus()` on newly activated tab buttons during `ArrowLeft`/`ArrowRight`/`Home`/`End` navigation).
  - `ui/Toast.tsx:Toast` (delegates auto-dismiss countdown timing to `ui/usePauseableTimer.ts:usePauseableTimer`, pauses on hover, focus, and hidden `document.visibilityState`, dismisses on `Escape`, and restores focus to the prior element or a safe fallback container if focus was inside the toast on dismissal).
  - `ui/toastTimer.ts:createPauseableTimer` (schedules and clears `window.setTimeout` and `window.clearTimeout` timers while preserving remaining duration across pause and resume cycles).
  - `ui/usePauseableTimer.ts:usePauseableTimer` (attaches a `document` `visibilitychange` listener while active and cancels its underlying `PauseableTimer` on cleanup).
  - `common/theme.ts:applyDocumentTheme` (`document.documentElement.setAttribute("data-theme", ...)` and `localStorage` paint-cache mirroring).
  - `common/theme.ts:subscribeToSystemTheme` (`window.matchMedia("(prefers-color-scheme: dark)")` `change` listener when `mode === "system"`).

## Verification
```bash
bun test
```

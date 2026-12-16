# Side Panel Entrypoint (`src/entrypoints/sidepanel`)

## Overview

Chrome Side Panel React application (`sidepanel.html`) that inspects the active browser tab, detects ATS platforms and duplicate applications, triggers form autofill with live progress/cancellation, and surfaces custom or missing fields for AI drafting and Dictionary saving.

## Interface

- `SidePanelApp.tsx:SidePanelApp` — Root side-panel component. Manages active-tab scanning (`SCAN_FRAME`), host-permission prompting for non-builtin origins, duplicate-application detection (`findDuplicateApplication`), active resume variant switching, full-page autofill (`FILL_FRAME` / `CANCEL_FILL`), single-field focus/draft/save (`FOCUS_FIELD`, `ASK_AI_DRAFT`, `FILL_SINGLE_FIELD`, `READ_FIELD_VALUE`, `SAVE_DICTIONARY_ENTRY`), application status updates (`UPDATE_APPLICATION_STATUS`), theme toggling, and deep-linking into `dashboard.html#<section>`.
- `FieldAssistantCard.tsx:FieldAssistantCard` — Interactive card listing custom and unfilled required fields split into primary (unfilled non-EEO or session-touched) and collapsible secondary (filled or optional EEO) groups, with per-field focus, "Ask Pipo" / "Redraft" AI drafting, "+ Save" / "Update" Dictionary persistence, and company-specific warnings.
- `FieldAssistantCard.tsx:isCustomAssistantField` — Predicate filtering `DetectedField` items to exclude file inputs and already-filled standard profile fields while always retaining unfilled required fields.
- `main.tsx` — Entrypoint script that imports `../../styles/tokens.css` and mounts `SidePanelApp` into `#root` inside `React.StrictMode`.

## Invariants

- Built-in ATS hosts (`greenhouse.io`, `lever.co`, `ashbyhq.com`, `myworkdayjobs.com`) are scanned directly; non-builtin `https:` origins require `chrome.permissions.contains` before scanning.
- `handleAllowSite` invokes `chrome.permissions.request` synchronously before any `await` to preserve the browser user-gesture context.
- `FieldAssistantCard` ignores unfilled-to-filled transitions during autofill (`isAutoFilling`) and for a 1500 ms trailing window after `fillGeneration` increments so only manual user edits are marked as session-touched.
- Primary fields in `FieldAssistantCard` are deterministically sorted: empty required fields first, then newly manually-filled fields, then optional empty fields.

## Side Effects

- Subscribes to and cleans up `chrome.runtime.onMessage`, `chrome.storage.onChanged`, `chrome.tabs.onActivated`, and `chrome.tabs.onUpdated`.
- Sends runtime messages (`SCAN_FRAME`, `FILL_FRAME`, `CANCEL_FILL`, `FOCUS_FIELD`, `ASK_AI_DRAFT`, `FILL_SINGLE_FIELD`, `READ_FIELD_VALUE`, `SAVE_DICTIONARY_ENTRY`, `UPDATE_APPLICATION_STATUS`) to the background service worker.
- Reads/writes `localStore` (profile active variant, theme settings) and opens dashboard tabs via `chrome.tabs.create`.
- Requests optional host permissions via `chrome.permissions.request`.
- Mutates document theme attributes via `applyDocumentTheme` and mounts a React root into `#root` in `main.tsx`.

## Verification

```powershell
bun test
```

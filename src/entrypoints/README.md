# Extension Entrypoints (`src/entrypoints`)

## Overview

Top-level Chrome Extension MV3 entrypoints coordinating the background service worker, injected content script, Shadow DOM status overlay, and React UI surfaces.

### Sub-Entrypoints (Hay Blueprint)

- [Dashboard Entrypoint](./dashboard/README.md) — Full-page local workspace (`dashboard.html`) for managing profile, resume vault, dictionary, history, permissions, AI providers, tab queue, and settings.
- [Side Panel Entrypoint](./sidepanel/README.md) — Active-tab companion panel (`sidepanel.html`) for scanning ATS forms, running autofill, drafting custom answers, and tracking application status.

### Root Components

- `background.ts` — MV3 service worker handling multi-frame tab scanning and frame election, message routing to elected frames, resume blob retrieval from `blobVault`, dictionary/history persistence, AI provider requests (one-shot runtime messages), and `tabQueueEngine` alarm/state orchestration.
- `content.ts` — Content script injected into job application frames. Scans the DOM via `distillDom`, runs `fillForm` with cancellation and progress reporting, supports single-field fill/read/focus, watches SPA mutations and user edits to push debounced `SCAN_RESULT` updates, and detects passive submission confirmations via `watchForConfirmation`.
- `contentOverlay.tsx` & `overlay.css` — Shadow DOM floating status pill (`#pipoapply-overlay-host`) showing fill counts, missing required field counts, "Jump to Next Missing" navigation, and theme synchronization.

## Interface

- `background.ts` — Side-effecting MV3 service worker registering:
  - `chrome.runtime.onInstalled` (configures `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })`)
  - `chrome.tabs.onRemoved` (cleans up `pipoapply_elected_frames` in `chrome.storage.session`)
  - `chrome.alarms.onAlarm` (dispatches `QUEUE_ALARM_NAME` to `tabQueueEngine.processNextAlarm()`)
  - `chrome.runtime.onConnect` (tracks `pipoapply-sidepanel` ports for the `toggle-sidepanel` command)
  - `chrome.runtime.onMessage` (validates with `PipoMessageSchema` and dispatches `SCAN_FRAME`, `FILL_FRAME`, `CANCEL_FILL`, `FOCUS_FIELD`, `FILL_SINGLE_FIELD`, `READ_FIELD_VALUE`, `CONFIRM_FIELD_REVIEW`, `GET_RESUME_FILE`, `SAVE_DICTIONARY_ENTRY`, `SAVE_DICTIONARY_BATCH`, `UNDO_DICTIONARY_BATCH`, `LOG_APPLICATION`, `UPDATE_APPLICATION_STATUS`, `TEST_AI_CONNECTION`, `PARSE_RESUME_AI`, `ASK_AI_DRAFT`, `QUEUE_*`, `SCAN_RESULT`, `FILL_PROGRESS`, `FILL_COMPLETE` — including dictionary `usageCount` increments)
- `content.ts:initContentScript` — Idempotent initializer (guarded by `window.__PIPOAPPLY_CONTENT_INITIALIZED__`) that wires `ContentOverlayController`, `createMutationWatcher`, `createSessionAnswerTracker`, `watchForConfirmation`, capture-phase `input`/`change`/`click`/`submit` listeners (non-blocking auto-save on submit/confirmation with Undo toast), and `chrome.runtime.onMessage` handlers (`SCAN_FRAME`, `FILL_FRAME`, `CANCEL_FILL`, `FILL_SINGLE_FIELD`, `READ_FIELD_VALUE`, `FOCUS_FIELD`). Invoked immediately at module load.
- `contentOverlay.tsx:OVERLAY_HOST_ID` — Constant DOM ID (`"pipoapply-overlay-host"`) for the Shadow DOM host element.
- `contentOverlay.tsx:OverlayState` — Interface describing overlay visibility, `filledCount`, `totalCount`, `missingFields`, and `saveToast`.
- `contentOverlay.tsx:OverlayCallbacks` — Interface providing `onJumpToField(field: DetectedField): void`.
- `contentOverlay.tsx:ContentOverlayController` — Class managing the Shadow DOM host lifecycle (`mount()`, `updateFillStatus(filledCount, totalCount, missingFields)`, `showSaveToast(message, options?)`, `dismissSaveToast()`, `dismiss()`, `unmount()`) with adopted stylesheets (`tokens.css` and `overlay.css`) and live theme sync.

## Invariants

- All incoming runtime messages in `background.ts` and `content.ts` are validated against `PipoMessageSchema` before dispatch; invalid payloads are ignored or rejected.
- `background.ts` restricts `SCAN_FRAME` and frame-forwarding commands (`FILL_FRAME`, `CANCEL_FILL`, `FOCUS_FIELD`, `FILL_SINGLE_FIELD`, `READ_FIELD_VALUE`) to non-tab senders (extension UI), preventing content scripts from spoofing cross-frame commands.
- Frame election (`electBestFrame`) scores all responding frames per tab, persists the winning `frameId` in `chrome.storage.session`, and falls back to top-frame `company`, `role`, and `jobKey` when an embedded iframe reports generic titles.
- `content.ts:initContentScript` executes at most once per window via `window.__PIPOAPPLY_CONTENT_INITIALIZED__`; starting a new `FILL_FRAME` aborts any in-flight `AbortController`.
- `ContentOverlayController` isolates its styles inside an open Shadow DOM using `adoptedStyleSheets` (stripping `@import` directives from `tokens.css`) and replaces any stale `#pipoapply-overlay-host` node on mount.

## Side Effects

- `background.ts`: Mutates `chrome.storage.session` (`pipoapply_elected_frames`), `localStore` (dictionary, history), and `chrome.tabs` (injects `content.js` on demand via `chrome.scripting.executeScript`, opens `dashboard.html`); reads `blobVault`; performs network requests via `core/ai`; drives `tabQueueEngine` alarms.
- `content.ts`: Attaches DOM mutation observers, confirmation watchers, and capture-phase document event listeners (`input`, `change`, `click`); mutates page form controls during autofill and single-field fill; sends runtime messages (`SCAN_RESULT`, `GET_RESUME_FILE`, `FILL_PROGRESS`, `FILL_COMPLETE`, `LOG_APPLICATION`, `UPDATE_APPLICATION_STATUS`).
- `contentOverlay.tsx`: Appends/removes `#pipoapply-overlay-host` on `document.documentElement`, mounts a React root inside Shadow DOM, reads `chrome.storage.local` (`settings`), and subscribes to `chrome.storage.onChanged` and `window.matchMedia("(prefers-color-scheme: dark)")`.

## Verification

```powershell
bun test
```

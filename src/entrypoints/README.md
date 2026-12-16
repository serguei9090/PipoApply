# Extension Entrypoints (`src/entrypoints`)

## Overview

Top-level Chrome Extension MV3 entrypoints coordinating the background service worker, injected content script, Shadow DOM status overlay, and React UI surfaces.

### Sub-Entrypoints (Hay Blueprint)

- [Dashboard Entrypoint](./dashboard/README.md) — Full-page local workspace (`dashboard.html`) for managing profile, resume vault, dictionary, history, permissions, AI providers, tab queue, and settings.
- [Side Panel Entrypoint](./sidepanel/README.md) — Active-tab companion panel (`sidepanel.html`) for scanning ATS forms, running autofill, drafting custom answers, and tracking application status.

### Root Components

- `background.ts` — MV3 service worker handling multi-frame tab scanning and frame election, message routing to elected frames, resume and cover letter blob retrieval from `blobVault` (`handleGetResumeFile`), dictionary/history persistence, AI provider requests (both one-shot messages and `pipoapply-ai` long-lived ports), per-tab attention badges, keyboard commands, and single-writer tab-queue orchestration via `queueOrchestrator` (`createBackgroundQueueOrchestrator` wrapping `tabQueueEngine`).
- `content.ts` — Content script injected into job application frames. Scans the DOM via `distillDom`, runs `fillForm` with cancellation and progress reporting, supports single-field fill/read/focus, watches SPA mutations and user edits to push debounced `SCAN_RESULT` updates, and detects passive submission confirmations via `watchForConfirmation`.
- `contentOverlay.tsx` & `overlay.css` — Shadow DOM floating status pill (`#pipoapply-overlay-host`) showing fill counts, missing required field counts, "Jump to Next Missing" navigation, and theme synchronization.

See also [../core/README.md](../core/README.md), [../core/queue/README.md](../core/queue/README.md), [../core/messaging/README.md](../core/messaging/README.md), and [../features/queue/README.md](../features/queue/README.md).

## Interface

- `background.ts:updateTabAttentionBadge(tabId, count)` — Updates or clears the per-tab toolbar attention badge count.
- `background.ts` — Side-effecting MV3 service worker instantiating `queueOrchestrator` via `createBackgroundQueueOrchestrator({ engine: tabQueueEngine, scanTab, forwardFillFrame })` and registering:
  - `chrome.runtime.onInstalled` (configures `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })` and runs `handleExtensionInstalled`)
  - `chrome.tabs.onUpdated` (clears the tab attention badge on `"loading"` or URL changes, and delegates `"complete"` events to `queueOrchestrator.handleTabUpdated(tabId, changeInfo)`)
  - `chrome.tabs.onRemoved` (delegates to `queueOrchestrator.handleTabRemoved(tabId)` and cleans up `pipoapply_elected_frames` in `chrome.storage.session`)
  - `chrome.alarms.onAlarm` (dispatches both `QUEUE_ALARM_NAME` and `QUEUE_TIMEOUT_ALARM_NAME` to `queueOrchestrator.handleAlarm(alarm.name)`)
  - `chrome.runtime.onConnect` (tracks `pipoapply-sidepanel` ports for keyboard toggle and handles `pipoapply-ai` port messages: `ASK_AI_DRAFT`, `PARSE_RESUME_AI`, `TEST_AI_CONNECTION`)
  - `chrome.commands.onCommand` (handles `fill-page` and `toggle-sidepanel` keyboard shortcuts)
  - `chrome.runtime.onMessage` (validates with `PipoMessageSchema` and dispatches `SCAN_FRAME`, `FILL_FRAME`, `CANCEL_FILL`, `FOCUS_FIELD`, `FILL_SINGLE_FIELD`, `READ_FIELD_VALUE`, `CONFIRM_FIELD_REVIEW`, `GET_RESUME_FILE` — supporting both `kind: "resume"` via `variant.blobKey` and `kind: "cover_letter"` via `variant.coverLetterBlobKey` in `handleGetResumeFile` — `SAVE_DICTIONARY_ENTRY`, `LOG_APPLICATION`, `UPDATE_APPLICATION_STATUS`, `TEST_AI_CONNECTION`, `PARSE_RESUME_AI`, `ASK_AI_DRAFT`, all seven `QUEUE_*` actions including `QUEUE_ADD_URLS`, `QUEUE_START`, `QUEUE_PAUSE`, `QUEUE_RESUME`, `QUEUE_CLEAR`, `QUEUE_REMOVE_ITEM`, and `QUEUE_GET_STATE` via `queueOrchestrator`, `OPEN_DASHBOARD`, `SCAN_RESULT`, `FILL_PROGRESS`, and `FILL_COMPLETE` which updates the tab attention badge and delegates to `queueOrchestrator.handleFillComplete(message, sender.tab?.id)`)
- `content.ts:initContentScript` — Idempotent initializer (guarded by `window.__PIPOAPPLY_CONTENT_INITIALIZED__`) that wires `ContentOverlayController`, `createMutationWatcher`, `watchForConfirmation`, capture-phase `input`/`change`/`click` listeners, and `chrome.runtime.onMessage` handlers (`SCAN_FRAME`, `FILL_FRAME`, `CANCEL_FILL`, `FILL_SINGLE_FIELD`, `READ_FIELD_VALUE`, `FOCUS_FIELD`). Invoked immediately at module load.
- `contentOverlay.tsx:OVERLAY_HOST_ID` — Constant DOM ID (`"pipoapply-overlay-host"`) for the Shadow DOM host element.
- `contentOverlay.tsx:OverlayState` — Interface describing overlay visibility, `filledCount`, `totalCount`, and `missingFields`.
- `contentOverlay.tsx:OverlayCallbacks` — Interface providing `onJumpToField(field: DetectedField): void`.
- `contentOverlay.tsx:ContentOverlayController` — Class managing the Shadow DOM host lifecycle (`mount()`, `updateFillStatus(filledCount, totalCount, missingFields)`, `dismiss()`, `unmount()`) with adopted stylesheets (`tokens.css` and `overlay.css`) and live theme sync.

## Invariants

- All incoming runtime and port messages in `background.ts` and `content.ts` are validated against `PipoMessageSchema` before dispatch; invalid payloads are ignored or rejected.
- `background.ts` restricts `SCAN_FRAME` and frame-forwarding commands (`FILL_FRAME`, `CANCEL_FILL`, `FOCUS_FIELD`, `FILL_SINGLE_FIELD`, `READ_FIELD_VALUE`, `CONFIRM_FIELD_REVIEW`) to non-tab senders (extension UI), preventing content scripts from spoofing cross-frame commands.
- Frame election (`electBestFrame`) scores all responding frames per tab, persists the winning `frameId` in `chrome.storage.session`, and falls back to top-frame `company`, `role`, and `jobKey` when an embedded iframe reports generic titles.
- `content.ts:initContentScript` executes at most once per window via `window.__PIPOAPPLY_CONTENT_INITIALIZED__`; starting a new `FILL_FRAME` aborts any in-flight `AbortController`.
- `ContentOverlayController` isolates its styles inside an open Shadow DOM using `adoptedStyleSheets` (stripping `@import` directives from `tokens.css`) and replaces any stale `#pipoapply-overlay-host` node on mount.

## Side Effects

- `background.ts`: Mutates `chrome.storage.session` (`pipoapply_elected_frames`), `localStore` (dictionary, history, and `queueState` via `queueOrchestrator`), and `chrome.tabs` (injects `content.js` on demand via `chrome.scripting.executeScript`, opens `dashboard.html`); reads `blobVault` for resumes and cover letters; updates per-tab action badges; performs network requests via `core/ai`; drives `queueOrchestrator` tab lifecycle hooks and cooldown/timeout alarms (`QUEUE_ALARM_NAME`, `QUEUE_TIMEOUT_ALARM_NAME`).
- `content.ts`: Attaches DOM mutation observers, confirmation watchers, and capture-phase document event listeners (`input`, `change`, `click`); mutates page form controls during autofill and single-field fill; sends runtime messages (`SCAN_RESULT`, `GET_RESUME_FILE`, `FILL_PROGRESS`, `FILL_COMPLETE`, `LOG_APPLICATION`, `UPDATE_APPLICATION_STATUS`).
- `contentOverlay.tsx`: Appends/removes `#pipoapply-overlay-host` on `document.documentElement`, mounts a React root inside Shadow DOM, reads `chrome.storage.local` (`settings`), and subscribes to `chrome.storage.onChanged` and `window.matchMedia("(prefers-color-scheme: dark)")`.

## Verification

```powershell
bun test
```

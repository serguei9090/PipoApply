# Extension Entrypoints (`src/entrypoints`)

## Overview

Top-level Chrome Extension MV3 entrypoints coordinating the background service worker, injected content script, Shadow DOM status overlay, and React UI surfaces.

### Sub-Entrypoints (Hay Blueprint)

- [Dashboard Entrypoint](./dashboard/README.md) — Full-page local workspace (`dashboard.html`) for managing profile, resume vault, dictionary, history, permissions, AI providers, tab queue, and settings.
- [Side Panel Entrypoint](./sidepanel/README.md) — Active-tab companion panel (`sidepanel.html`) for scanning ATS forms, running autofill, drafting custom answers, and tracking application status.

### Root Components

- `background.ts` — MV3 service worker handling multi-frame tab scanning and frame election, message routing to elected frames, resume blob retrieval from `blobVault`, dictionary/history persistence, AI provider requests (both one-shot messages and `pipoapply-ai` long-lived ports), and `tabQueueEngine` alarm/state orchestration.
- `content.ts` — Content script injected into job application frames. Scans the DOM via `distillDom`, runs `fillForm` with cancellation, progress reporting, and undo snapshots, supports single-field fill/read/focus and review confirmation, tracks capture-phase `focusin` for overlay AI drafting (`onAskAiDraft`), watches SPA mutations and `event.isTrusted` user edits to push debounced `SCAN_RESULT` updates, and detects passive submission confirmations via `watchForConfirmation` (paused during autofill).
- `contentOverlay.tsx` & `overlay.css` — Shadow DOM floating status pill (`#pipoapply-overlay-host`) showing fill/attention counts, inline `Ask Pipo` AI drafting for the currently focused text field, resume variant switching, Fill/Cancel/Undo controls, "Review Next" navigation, and theme synchronization.

## Interface

- `background.ts` — Side-effecting MV3 service worker registering:
  - `chrome.runtime.onInstalled` (configures `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })`)
  - `chrome.tabs.onRemoved` (cleans up `pipoapply_elected_frames` in `chrome.storage.session`)
  - `chrome.alarms.onAlarm` (dispatches `QUEUE_ALARM_NAME` to `tabQueueEngine.processNextAlarm()`)
  - `chrome.runtime.onConnect` (handles `pipoapply-ai` port messages: `ASK_AI_DRAFT`, `PARSE_RESUME_AI`, `TEST_AI_CONNECTION`)
  - `chrome.runtime.onMessage` (validates with `PipoMessageSchema` and dispatches `SCAN_FRAME`, `FILL_FRAME`, `CANCEL_FILL`, `FOCUS_FIELD`, `CONFIRM_FIELD_REVIEW`, `FILL_SINGLE_FIELD`, `READ_FIELD_VALUE`, `GET_RESUME_FILE`, `SAVE_DICTIONARY_ENTRY`, `LOG_APPLICATION`, `UPDATE_APPLICATION_STATUS`, `TEST_AI_CONNECTION`, `PARSE_RESUME_AI`, `ASK_AI_DRAFT`, `QUEUE_*`, `OPEN_DASHBOARD`, `FILL_PROGRESS`, `FILL_COMPLETE`)
- `content.ts:shouldAutoLogApplication` — Pure helper deciding whether a completed fill run should auto-log to history (`autoLogOnFill`, `filledCount > 0`, not cancelled, no CAPTCHA, zero missing required fields).
- `content.ts:initContentScript` — Idempotent initializer (guarded by `window.__PIPOAPPLY_CONTENT_INITIALIZED__`) that wires `ContentOverlayController` (including `onAskAiDraft`, `onJumpToField`, `onFillPage`, `onCancelFill`, `onSelectVariant`, `onUndoLastFill`, `onDismiss`), `createMutationWatcher`, `watchForConfirmation` (with `{ isPaused: () => isFilling }` and `flushPending()` on fill completion), capture-phase `focusin` tracking (`overlay.setFocusedTextField`), capture-phase `input`/`change`/`click` listeners feeding `schedulePushScan` (filtering on `event.isTrusted` to set `editedFieldId`), and `chrome.runtime.onMessage` handlers (`SCAN_FRAME`, `FILL_FRAME`, `CANCEL_FILL`, `FILL_SINGLE_FIELD`, `READ_FIELD_VALUE`, `FOCUS_FIELD`, `CONFIRM_FIELD_REVIEW`). Invoked immediately at module load.
- `contentOverlay.tsx:OVERLAY_HOST_ID` — Constant DOM ID (`"pipoapply-overlay-host"`) for the Shadow DOM host element.
- `contentOverlay.tsx:OverlayResumeVariant` / `OverlayFillProgress` — Interfaces for overlay resume variant selector items and live fill progress telemetry.
- `contentOverlay.tsx:OverlayState` — Interface describing overlay visibility, `filledCount`, `totalCount`, `missingFields`, `uncertainFields`, `attentionCount`, `focusedTextField`, `hasCaptcha`, `truncatedCount`, `variants`, `activeVariantId`, `filling`, `progress`, `canUndo`, and `statusNotice`.
- `contentOverlay.tsx:OverlayCallbacks` — Interface providing `onJumpToField(field: DetectedField): void` and optional `onAskAiDraft`, `onFillPage`, `onCancelFill`, `onSelectVariant`, `onUndoLastFill`, and `onDismiss`.
- `contentOverlay.tsx:ContentOverlayController` — Class managing the Shadow DOM host lifecycle (`mount()`, `updateFillStatus(...)`, `setVariants(...)`, `setFilling(...)`, `setFillProgress(...)`, `setCanUndo(...)`, `setStatusNotice(...)`, `setFocusedTextField(field)`, `hide()`, `dismiss()`, `isDismissed()`, `getState()`, `unmount()`) with adopted stylesheets (`tokens.css` and `overlay.css`) and live theme sync.

## Invariants

- All incoming runtime and port messages in `background.ts` and `content.ts` are validated against `PipoMessageSchema` before dispatch; invalid payloads are ignored or rejected.
- `background.ts` restricts `SCAN_FRAME` and frame-forwarding commands (`FILL_FRAME`, `CANCEL_FILL`, `FOCUS_FIELD`, `CONFIRM_FIELD_REVIEW`, `FILL_SINGLE_FIELD`, `READ_FIELD_VALUE`) to non-tab senders (extension UI), preventing content scripts from spoofing cross-frame commands.
- Frame election (`electBestFrame`) scores all responding frames per tab, persists the winning `frameId` in `chrome.storage.session`, and falls back to top-frame `company`, `role`, and `jobKey` when an embedded iframe reports generic titles.
- `content.ts:initContentScript` executes at most once per window via `window.__PIPOAPPLY_CONTENT_INITIALIZED__`; starting a new `FILL_FRAME` aborts any in-flight `AbortController`.
- `schedulePushScan` in `content.ts` sets `pendingEditedFieldId` (sent as `SCAN_RESULT.editedFieldId`) only when `!isFilling && event && event.isTrusted`, preventing programmatic autofill mutations from being treated as manual user edits.
- Capture-phase `focusin` tracking updates `ContentOverlayController.setFocusedTextField` only for text-like fields (`text`, `textarea`, `number`), enabling the overlay's `Ask Pipo` button (`onAskAiDraft`) to send `ASK_AI_DRAFT` and insert the drafted answer into the focused field.
- `watchForConfirmation` is paused while autofill runs via `{ isPaused: () => isFilling }`, and `handleFillFrame` calls `stopConfirmationWatcher.flushPending()` in its `finally` block so confirmation signals observed during autofill are evaluated only after filling finishes.
- `ContentOverlayController` isolates its styles inside an open Shadow DOM using `adoptedStyleSheets` (stripping `@import` directives from `tokens.css`) and replaces any stale `#pipoapply-overlay-host` node on mount.

## Side Effects

- `background.ts`: Mutates `chrome.storage.session` (`pipoapply_elected_frames`), `localStore` (dictionary, history), and `chrome.tabs` (injects `content.js` on demand via `chrome.scripting.executeScript`, opens `dashboard.html`); reads `blobVault`; performs network requests via `core/ai`; drives `tabQueueEngine` alarms.
- `content.ts`: Attaches DOM mutation observers, confirmation watchers, and capture-phase document event listeners (`focusin`, `input`, `change`, `click`); mutates page form controls during autofill, single-field fill, and undo; sends runtime messages (`SCAN_RESULT`, `ASK_AI_DRAFT`, `GET_RESUME_FILE`, `FILL_PROGRESS`, `FILL_COMPLETE`, `LOG_APPLICATION`, `UPDATE_APPLICATION_STATUS`).
- `contentOverlay.tsx`: Appends/removes `#pipoapply-overlay-host` on `document.documentElement`, mounts a React root inside Shadow DOM, reads `chrome.storage.local` (`settings`), and subscribes to `chrome.storage.onChanged` and `window.matchMedia("(prefers-color-scheme: dark)")`.

## Verification

```powershell
bun test
```

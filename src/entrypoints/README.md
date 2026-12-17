# Extension Entrypoints (`src/entrypoints`)

## Overview

Top-level Chrome Extension MV3 entrypoints coordinating the background service worker, injected content script, Shadow DOM status overlay, and React UI surfaces.

### Sub-Entrypoints (Hay Blueprint)

- [Dashboard Entrypoint](./dashboard/README.md) — Full-page local workspace (`dashboard.html`) for managing profile, resume vault, dictionary, history, permissions, AI providers, tab queue, and settings.
- [Side Panel Entrypoint](./sidepanel/README.md) — Active-tab companion panel (`sidepanel.html`) for scanning ATS forms, running autofill, drafting custom answers, and tracking application status.

### Root Components

- `background.ts` — MV3 service worker handling multi-frame tab scanning and frame election, message routing to elected frames, resume and cover letter blob retrieval from `blobVault` (`handleGetResumeFile`), dictionary/history persistence, AI provider requests (one-shot runtime messages), per-tab attention badges, keyboard commands, and single-writer tab-queue orchestration via `queueOrchestrator` (`createBackgroundQueueOrchestrator` wrapping `tabQueueEngine`).
- `content.ts` — Content script injected into job application frames. Scans the DOM via `distillDom`, runs `fillForm` with cancellation, progress reporting, and undo snapshots, supports single-field fill/read/focus and review confirmation, tracks capture-phase `focusin` for overlay AI drafting (`onAskAiDraft`), watches SPA mutations and `event.isTrusted` user edits to push debounced `SCAN_RESULT` updates, and detects passive submission confirmations via `watchForConfirmation` (paused during autofill).
- `contentOverlay.tsx` & `overlay.css` — Shadow DOM floating status pill (`#pipoapply-overlay-host`) showing fill/attention counts, inline `Ask Pipo` AI drafting for the currently focused text field, resume variant switching, Fill/Cancel/Undo controls, "Review Next" navigation, and theme synchronization.

See also [../core/README.md](../core/README.md), [../core/queue/README.md](../core/queue/README.md), [../core/messaging/README.md](../core/messaging/README.md), and [../features/queue/README.md](../features/queue/README.md).

## Interface

- `background.ts:updateTabAttentionBadge(tabId, count)` — Updates or clears the per-tab toolbar attention badge count.
- `background.ts:SaveDictionaryBatchResult`, `handleSaveDictionaryBatch`, `handleUndoDictionaryBatch`, `handleIncrementDictionaryUsage`, `handleUpdateApplicationStatus`, `handleBackgroundMessage` — Exported message handler functions and result types for batch dictionary persistence/undo, usage tracking, application status updates, and top-level message dispatch.
- `background.ts` — Side-effecting MV3 service worker instantiating `queueOrchestrator` via `createBackgroundQueueOrchestrator({ engine: tabQueueEngine, scanTab, forwardFillFrame })` and registering:
  - `chrome.runtime.onInstalled` (configures `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })`, runs `handleExtensionInstalled`, and calls `syncCustomOriginContentScripts`)
  - `chrome.runtime.onStartup` (configures `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })` and runs `syncCustomOriginContentScripts`)
  - `chrome.permissions.onAdded` / `chrome.permissions.onRemoved` (calls `registerCustomOriginScript` / `unregisterCustomOriginScript` for granted or revoked host origins)
  - `chrome.tabs.onUpdated` (clears the tab attention badge on `"loading"` or URL changes, and delegates `"complete"` events to `queueOrchestrator.handleTabUpdated(tabId, changeInfo)`)
  - `chrome.tabs.onRemoved` (delegates to `queueOrchestrator.handleTabRemoved(tabId)` and cleans up `pipoapply_elected_frames` in `chrome.storage.session`)
  - `chrome.alarms.onAlarm` (dispatches both `QUEUE_ALARM_NAME` and `QUEUE_TIMEOUT_ALARM_NAME` to `queueOrchestrator.handleAlarm(alarm.name)`)
  - `chrome.runtime.onConnect` (tracks `pipoapply-sidepanel` ports for the `toggle-sidepanel` command)
  - `chrome.commands.onCommand` (handles `fill-page` and `toggle-sidepanel` keyboard shortcuts)
  - `chrome.runtime.onMessage` (validates with `PipoMessageSchema` and dispatches `SCAN_FRAME`, `FILL_FRAME`, `CANCEL_FILL`, `FOCUS_FIELD`, `FILL_SINGLE_FIELD`, `READ_FIELD_VALUE`, `CONFIRM_FIELD_REVIEW`, `GET_RESUME_FILE` — supporting both `kind: "resume"` via `variant.blobKey` and `kind: "cover_letter"` via `variant.coverLetterBlobKey` in `handleGetResumeFile` — `SAVE_DICTIONARY_ENTRY`, `SAVE_DICTIONARY_BATCH`, `UNDO_DICTIONARY_BATCH`, `LOG_APPLICATION` — normalizing and persisting `jobDescription` and `matchScore` on history entries — `UPDATE_APPLICATION_STATUS`, `TEST_AI_CONNECTION`, `PARSE_RESUME_AI`, `ASK_AI_DRAFT`, `REGISTER_CUSTOM_ORIGIN_SCRIPT` (`registerCustomOriginScript`), `UNREGISTER_CUSTOM_ORIGIN_SCRIPT` (`unregisterCustomOriginScript`), all seven `QUEUE_*` actions including `QUEUE_ADD_URLS`, `QUEUE_START`, `QUEUE_PAUSE`, `QUEUE_RESUME`, `QUEUE_CLEAR`, `QUEUE_REMOVE_ITEM`, and `QUEUE_GET_STATE` via `queueOrchestrator`, `SCAN_RESULT`, `FILL_PROGRESS`, and `FILL_COMPLETE` which increments dictionary `usageCount`, updates the tab attention badge, and delegates to `queueOrchestrator.handleFillComplete(message, sender.tab?.id)`)
- `content.ts:shouldAutoLogApplication` — Pure helper deciding whether a completed fill run should auto-log to history (`autoLogOnFill`, `filledCount > 0`, not cancelled, no CAPTCHA, zero missing required fields).
- `content.ts:initContentScript` — Idempotent initializer (guarded by `window.__PIPOAPPLY_CONTENT_INITIALIZED__`) that wires `ContentOverlayController` (including `onAskAiDraft`, `onJumpToField`, `onFillPage`, `onCancelFill`, `onSelectVariant`, `onUndoLastFill`, `onDismiss`), `createMutationWatcher`, `createStepContinuationController` (continuing multi-step SPA fills on DOM step transitions and pausing on CAPTCHA/login gates, cancellation, or submission confirmation), `createSessionAnswerTracker`, `watchForConfirmation` (with `{ isPaused: () => isFilling }` and `flushPending()` on fill completion), capture-phase `focusin` tracking (`overlay.setFocusedTextField`), capture-phase `input`/`change`/`click`/`submit` listeners (filtering on `event.isTrusted` to set `editedFieldId` and performing non-blocking auto-save via `SAVE_DICTIONARY_BATCH` with an Undo toast backed by `UNDO_DICTIONARY_BATCH`), `chrome.storage.onChanged` syncing of `showOverlay`, `autoSaveAnswers`, and `profile` variants, and `chrome.runtime.onMessage` handlers (`SCAN_FRAME`, `FILL_FRAME` — blocking in `handleFillFrame` when `preScan.hasCaptcha` or `preScan.hasLoginWall` is true — `CANCEL_FILL`, `FILL_SINGLE_FIELD`, `READ_FIELD_VALUE`, `FOCUS_FIELD`, `CONFIRM_FIELD_REVIEW`). Invoked immediately at module load.
- `contentOverlay.tsx:OVERLAY_HOST_ID` — Constant DOM ID (`"pipoapply-overlay-host"`) for the Shadow DOM host element.
- `contentOverlay.tsx:OverlayResumeVariant` / `OverlayFillProgress` / `OverlaySaveToast` — Interfaces for overlay resume variant selector items, live fill progress telemetry, and post-save Undo toast notifications.
- `contentOverlay.tsx:OverlayState` — Interface describing overlay visibility, `filledCount`, `totalCount`, `missingFields`, `uncertainFields`, `attentionCount`, `focusedTextField`, `hasCaptcha`, `truncatedCount`, `variants`, `activeVariantId`, `filling`, `progress`, `canUndo`, `statusNotice`, and `saveToast`.
- `contentOverlay.tsx:OverlayCallbacks` — Interface providing `onJumpToField(field: DetectedField): void` and optional `onAskAiDraft`, `onFillPage`, `onCancelFill`, `onSelectVariant`, `onUndoLastFill`, and `onDismiss`.
- `contentOverlay.tsx:ContentOverlayController` — Class managing the Shadow DOM host lifecycle (`mount()`, `updateFillStatus(...)`, `setVariants(...)`, `setFilling(...)`, `setFillProgress(...)`, `setCanUndo(...)`, `setStatusNotice(...)`, `showSaveToast(message, options?)`, `dismissSaveToast()`, `setFocusedTextField(field)`, `setEnabled(enabled)`, `isEnabled()`, `hide()`, `dismiss()`, `isDismissed()`, `getState()`, `unmount()`) with adopted stylesheets (`tokens.css` and `overlay.css`) and live theme sync.

## Invariants

- All incoming runtime messages in `background.ts` and `content.ts` are validated against `PipoMessageSchema` before dispatch; invalid payloads are ignored or rejected.
- `background.ts` restricts `SCAN_FRAME` and frame-forwarding commands (`FILL_FRAME`, `CANCEL_FILL`, `FOCUS_FIELD`, `FILL_SINGLE_FIELD`, `READ_FIELD_VALUE`, `CONFIRM_FIELD_REVIEW`) to non-tab senders (extension UI), preventing content scripts from spoofing cross-frame commands.
- Frame election (`electBestFrame`) scores all responding frames per tab, persists the winning `frameId` in `chrome.storage.session`, and falls back to top-frame `company`, `role`, `jobKey`, and `jobDescription` when an embedded iframe reports generic titles or omits job metadata.
- `LOG_APPLICATION` trims and length-caps `jobDescription` and clamps finite `matchScore` values to `0..100` (or `null`), preserving existing `jobDescription` and `matchScore` values when updating exact-duplicate history entries if the incoming payload omits them.
- `content.ts:initContentScript` executes at most once per window via `window.__PIPOAPPLY_CONTENT_INITIALIZED__`; starting a new `FILL_FRAME` aborts any in-flight `AbortController`.
- `handleFillFrame` checks `preScan.hasCaptcha || preScan.hasLoginWall` before mutating any form controls; when either gate is detected, it pauses `stepContinuation`, syncs the overlay, and emits a `FILL_COMPLETE` payload with `completionStatus: "blocked_captcha"`, `blockedByGate: true`, and the detected `hasCaptcha`/`hasLoginWall` flags.
- `createStepContinuationController` drives multi-step SPA continuations only when no fill is active and neither a CAPTCHA nor login-wall gate is present, and immediately pauses on CAPTCHA/login gates, `CANCEL_FILL`/overlay cancel, or submission confirmation.
- `schedulePushScan` in `content.ts` sets `pendingEditedFieldId` (sent as `SCAN_RESULT.editedFieldId`) only when `!isFilling && event && event.isTrusted`, preventing programmatic autofill mutations from being treated as manual user edits.
- Capture-phase `focusin` tracking ignores untrusted synthetic events (`!event.isTrusted`) and updates `ContentOverlayController.setFocusedTextField` only for text-like fields (`text`, `textarea`, `number`), enabling the overlay's `Ask Pipo` button (`onAskAiDraft`) to send `ASK_AI_DRAFT` and insert the drafted answer into the focused field.
- `watchForConfirmation` is paused while autofill runs via `{ isPaused: () => isFilling }`, and `handleFillFrame` calls `stopConfirmationWatcher.flushPending()` in its `finally` block so confirmation signals observed during autofill are evaluated only after filling finishes.
- `ContentOverlayController` isolates its DOM and styles inside a closed Shadow DOM (`mode: "closed"`, keeping the `ShadowRoot` private inside the controller) using `adoptedStyleSheets` (stripping `@import` directives from `tokens.css`), replaces any stale `#pipoapply-overlay-host` node on mount, and rejects untrusted synthetic events (`!isTrusted`) across all interactive overlay controls.

## Side Effects

- `background.ts`: Mutates `chrome.storage.session` (`pipoapply_elected_frames`), `localStore` (dictionary, history including `jobDescription`/`matchScore`, and `queueState` via `queueOrchestrator`), `chrome.scripting` dynamic content-script registrations (`syncCustomOriginContentScripts`, `registerCustomOriginScript`, `unregisterCustomOriginScript`), and `chrome.tabs` (injects `content.js` on demand via `chrome.scripting.executeScript`, opens `dashboard.html`); reads `blobVault` for resumes and cover letters; updates per-tab action badges; performs network requests via `core/ai`; drives `queueOrchestrator` tab lifecycle hooks and cooldown/timeout alarms (`QUEUE_ALARM_NAME`, `QUEUE_TIMEOUT_ALARM_NAME`).
- `content.ts`: Attaches DOM mutation observers, confirmation watchers, `chrome.storage.onChanged` listeners (`showOverlay`, `autoSaveAnswers`, `profile`), and capture-phase document event listeners (`focusin`, `input`, `change`, `click`, `submit`); mutates page form controls during autofill, single-field fill, and undo; sends runtime messages (`SCAN_RESULT`, `ASK_AI_DRAFT`, `GET_RESUME_FILE`, `FILL_PROGRESS`, `FILL_COMPLETE`, `LOG_APPLICATION`, `UPDATE_APPLICATION_STATUS`, `SAVE_DICTIONARY_BATCH`, `UNDO_DICTIONARY_BATCH`).
- `contentOverlay.tsx`: Appends/removes `#pipoapply-overlay-host` on `document.documentElement`, mounts a React root inside Shadow DOM, reads `chrome.storage.local` (`settings`), and subscribes to `chrome.storage.onChanged` and `window.matchMedia("(prefers-color-scheme: dark)")`.

## Verification

```powershell
bun test
```

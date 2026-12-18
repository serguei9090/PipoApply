# Extension Entrypoints (`src/entrypoints`)

## Overview

Top-level Chrome Extension MV3 entrypoints coordinating the background service worker, injected content script, Shadow DOM status overlay, and React UI surfaces.

### Sub-Entrypoints (Hay Blueprint)

- [Dashboard Entrypoint](./dashboard/README.md) — Full-page local workspace (`dashboard.html`) for managing profile, resume vault, dictionary, history, permissions, AI providers, tab queue, and settings.
- [Side Panel Entrypoint](./sidepanel/README.md) — Active-tab companion panel (`sidepanel.html`) for scanning ATS forms, running autofill, drafting custom answers, and tracking application status.

### Root Components

- `background.ts` — MV3 service worker handling multi-frame tab scanning with a session-backed push frame registry (`FRAME_REGISTRY_KEY`) and frame election (`ELECTED_FRAMES_KEY`), message routing and dead-frame recovery for keyboard shortcuts (`handleFillPageCommand`), resume and cover letter blob retrieval from `blobVault` (`handleGetResumeFile`), dictionary/history persistence, AI provider requests (one-shot runtime messages), centralized toolbar badge coordination via `badgeCoordinator.ts`, keyboard commands, and single-writer tab-queue orchestration via `queueOrchestrator` (`createBackgroundQueueOrchestrator` wrapping `tabQueueEngine`).
- `badgeCoordinator.ts` — Centralized toolbar badge coordinator arbitrating between per-tab field attention counts (`#D97706` amber, numeric text, per-tab tooltip) and global Tab Queue `needs_user_check` counts (`#2563EB` blue, `Q<n>` prefix, queue tooltip) so per-tab and global badges never collide.
- `content.ts` — Content script injected into job application frames. Runs an initial non-blocking scan on load to push `SCAN_RESULT` (even with the overlay disabled and Side Panel closed) and captures the trusted `frameId` from the background acknowledgment, scans the DOM via `distillDom`, runs `fillForm` with cancellation, progress reporting, and undo snapshots, supports single-field fill/read/focus and review confirmation, tracks capture-phase `focusin` for overlay AI drafting (`onAskAiDraft`), watches SPA mutations and `event.isTrusted` user edits to push debounced `SCAN_RESULT` updates, and detects passive submission confirmations via `watchForConfirmation` (paused during autofill).
- `contentOverlay.tsx` & `overlay.css` — Shadow DOM floating status pill (`#pipoapply-overlay-host`) showing fill/attention counts, inline `Ask Pipo` AI drafting for the currently focused text field, resume variant switching, Fill/Cancel/Undo controls, "Review Next" navigation, and theme synchronization.

See also [../core/README.md](../core/README.md), [../core/queue/README.md](../core/queue/README.md), [../core/messaging/README.md](../core/messaging/README.md), and [../features/queue/README.md](../features/queue/README.md).

## Interface

- `background.ts:ELECTED_FRAMES_KEY`, `FRAME_REGISTRY_KEY` — Session storage keys for per-tab elected frame records and push-registered frame maps.
- `background.ts:stripUrlHash(rawUrl)` — Strips the `#hash` fragment from a URL for hash-only navigation detection.
- `background.ts:electBestFrame(summaries)` — Scores frame scan summaries, elects the best frame, and merges top-frame job metadata plus blocking/advisory gate flags, `gateSeverity`, and `gateReasons` onto a winning child iframe.
- `background.ts:updateTabAttentionBadge(tabId, count)` — Updates or clears the per-tab toolbar attention badge via the centralized `badgeCoordinator`.
- `background.ts:handleTabUpdatedEvent(tabId, changeInfo, tab?)`, `handleTabRemovedEvent(tabId)`, `handleScanTab(message)`, `handleFillPageCommand(tab?)` — Exported tab lifecycle, multi-frame scan, and keyboard-shortcut fill handlers (with dead-frame re-scan recovery).
- `background.ts:SaveDictionaryBatchResult`, `handleSaveDictionaryBatch`, `handleUndoDictionaryBatch`, `handleIncrementDictionaryUsage`, `handleUpdateApplicationStatus`, `handleAskAiDraft`, `handleBackgroundMessage` — Exported message handler functions and result types for batch dictionary persistence/undo, usage tracking, application status updates, maxLength-enforced AI field drafting, and top-level message dispatch.
- `badgeCoordinator.ts:TAB_ATTENTION_BADGE_COLOR`, `QUEUE_REVIEW_BADGE_COLOR`, `DEFAULT_ACTION_TITLE`, `BadgeActionApi`, `BadgeCoordinatorState`, `BadgeCoordinator`, `formatTabAttentionBadgeText`, `formatTabAttentionTooltip`, `formatQueueBadgeText`, `formatQueueTooltip`, `createBadgeCoordinator` — Constants, types, formatters, and factory for centralized arbitration between per-tab field attention badges and global Tab Queue badges.
- `background.ts` — Side-effecting MV3 service worker instantiating `queueOrchestrator` via `createBackgroundQueueOrchestrator({ engine: tabQueueEngine, scanTab, forwardFillFrame })` and registering:
  - `chrome.runtime.onInstalled` (configures `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })` and runs `handleExtensionInstalled`)
  - `chrome.tabs.onUpdated` (delegates to `handleTabUpdatedEvent`, which clears `ELECTED_FRAMES_KEY`, `FRAME_REGISTRY_KEY`, and the tab attention badge on `"loading"` or non-hash URL changes while ignoring hash-only anchor changes, and delegates `"complete"` events to `queueOrchestrator.handleTabUpdated(tabId, changeInfo)`)
  - `chrome.tabs.onRemoved` (delegates to `handleTabRemovedEvent`, which notifies `queueOrchestrator.handleTabRemoved(tabId)` and cleans up `pipoapply_elected_frames`, `pipoapply_frame_registry`, and badge coordinator tab state)
  - `chrome.alarms.onAlarm` (dispatches both `QUEUE_ALARM_NAME` and `QUEUE_TIMEOUT_ALARM_NAME` to `queueOrchestrator.handleAlarm(alarm.name)`)
  - `chrome.runtime.onConnect` (tracks `pipoapply-sidepanel` ports for the `toggle-sidepanel` command)
  - `chrome.commands.onCommand` (handles `fill-page` and `toggle-sidepanel` keyboard shortcuts)
  - `chrome.runtime.onMessage` (validates with `PipoMessageSchema` and dispatches `SCAN_FRAME`, `FILL_FRAME`, `CANCEL_FILL`, `FOCUS_FIELD`, `FILL_SINGLE_FIELD`, `READ_FIELD_VALUE`, `CONFIRM_FIELD_REVIEW`, `GET_RESUME_FILE` — supporting both `kind: "resume"` via `variant.blobKey` and `kind: "cover_letter"` via `variant.coverLetterBlobKey` in `handleGetResumeFile` — `SAVE_DICTIONARY_ENTRY`, `SAVE_DICTIONARY_BATCH`, `UNDO_DICTIONARY_BATCH`, `LOG_APPLICATION`, `UPDATE_APPLICATION_STATUS` — which also notifies `queueOrchestrator.markItemSubmitted` when status becomes `"submitted"` — `TEST_AI_CONNECTION`, `PARSE_RESUME_AI`, `ASK_AI_DRAFT`, all ten `QUEUE_*` actions including `QUEUE_ADD_URLS`, `QUEUE_START`, `QUEUE_PAUSE`, `QUEUE_RESUME`, `QUEUE_CLEAR`, `QUEUE_REMOVE_ITEM`, `QUEUE_RETRY_ITEM`, `QUEUE_SKIP_ITEM`, `QUEUE_MARK_SUBMITTED`, and `QUEUE_GET_STATE` via `queueOrchestrator`, `SCAN_RESULT`, `FILL_PROGRESS`, and `FILL_COMPLETE` which increments dictionary `usageCount`, updates the tab attention badge, and delegates to `queueOrchestrator.handleFillComplete(message, sender.tab?.id)`)
- `content.ts:shouldAutoLogApplication` — Pure helper deciding whether a completed fill run should auto-log to history (`autoLogOnFill`, `filledCount > 0`, not cancelled, no CAPTCHA, zero missing required fields).
- `content.ts:initContentScript` — Idempotent initializer (guarded by `window.__PIPOAPPLY_CONTENT_INITIALIZED__`) that wires `ContentOverlayController` (including `onAskAiDraft`, `onJumpToField`, `onFillPage`, `onCancelFill`, `onSelectVariant`, `onUndoLastFill`, `onDismiss`), `createMutationWatcher`, `createSessionAnswerTracker`, `watchForConfirmation` (with `{ isPaused: () => isFilling }` and `flushPending()` on fill completion), capture-phase `focusin` tracking (`overlay.setFocusedTextField`), capture-phase `input`/`change`/`click`/`submit` listeners (filtering on `event.isTrusted` to set `editedFieldId` and performing non-blocking auto-save on submit/confirmation with Undo toast), and `chrome.runtime.onMessage` handlers (`SCAN_FRAME`, `FILL_FRAME`, `CANCEL_FILL`, `FILL_SINGLE_FIELD`, `READ_FIELD_VALUE`, `FOCUS_FIELD`, `CONFIRM_FIELD_REVIEW`). Invoked immediately at module load.
- `contentOverlay.tsx:OVERLAY_HOST_ID` — Constant DOM ID (`"pipoapply-overlay-host"`) for the Shadow DOM host element.
- `contentOverlay.tsx:OverlayResumeVariant` / `OverlayFillProgress` / `OverlaySaveToast` — Interfaces for overlay resume variant selector items, live fill progress telemetry, and post-save Undo toast notifications.
- `contentOverlay.tsx:OverlayState` — Interface describing overlay visibility, `filledCount`, `totalCount`, `missingFields`, `uncertainFields`, `attentionCount`, `focusedTextField`, `hasCaptcha`, `hasLoginWall`, `truncatedCount`, `variants`, `activeVariantId`, `filling`, `progress`, `canUndo`, `statusNotice`, and `saveToast`.
- `contentOverlay.tsx:OverlayCallbacks` — Interface providing `onJumpToField(field: DetectedField): void` and optional `onAskAiDraft`, `onFillPage`, `onCancelFill`, `onSelectVariant`, `onUndoLastFill`, and `onDismiss`.
- `contentOverlay.tsx:ContentOverlayController` — Class managing the Shadow DOM host lifecycle (`mount()`, `updateFillStatus(...)`, `setVariants(...)`, `setFilling(...)`, `setFillProgress(...)`, `setCanUndo(...)`, `setStatusNotice(...)`, `showSaveToast(message, options?)`, `dismissSaveToast()`, `setFocusedTextField(field)`, `setEnabled(enabled)`, `isEnabled()`, `hide()`, `dismiss()`, `isDismissed()`, `getState()`, `unmount()`) with adopted stylesheets (`tokens.css` and `overlay.css`) and live theme sync.

## Invariants

- All incoming runtime messages in `background.ts` and `content.ts` are validated against `PipoMessageSchema` before dispatch; invalid payloads are ignored or rejected.
- `background.ts` restricts `SCAN_FRAME` and frame-forwarding commands (`FILL_FRAME`, `CANCEL_FILL`, `FOCUS_FIELD`, `FILL_SINGLE_FIELD`, `READ_FIELD_VALUE`, `CONFIRM_FIELD_REVIEW`) to non-tab senders (extension UI), preventing content scripts from spoofing cross-frame commands.
- Frame election (`electBestFrame`) scores all responding frames per tab, persists the winning `frameId` in `chrome.storage.session`, and falls back to top-frame `company`, `role`, and `jobKey` when an embedded iframe reports generic titles.
- `content.ts:initContentScript` executes at most once per window via `window.__PIPOAPPLY_CONTENT_INITIALIZED__`; starting a new `FILL_FRAME` aborts any in-flight `AbortController`.
- `schedulePushScan` in `content.ts` queues `pendingEditedFieldIds` (confirming all edited fields and sending the latest as `SCAN_RESULT.editedFieldId`) only when `!isFilling && event && event.isTrusted`, preventing programmatic autofill mutations from being treated as manual user edits.
- Capture-phase `focusin` tracking ignores untrusted synthetic events (`!event.isTrusted`) and updates `ContentOverlayController.setFocusedTextField` only for text-like fields (`text`, `textarea`, `number`), enabling the overlay's `Ask Pipo` button (`onAskAiDraft`) to send `ASK_AI_DRAFT` and insert the drafted answer into the focused field.
- `watchForConfirmation` is paused while autofill runs via `{ isPaused: () => isFilling }`, and `handleFillFrame` calls `stopConfirmationWatcher.flushPending()` in its `finally` block so confirmation signals observed during autofill are evaluated only after filling finishes.
- `ContentOverlayController` isolates its DOM and styles inside a closed Shadow DOM (`mode: "closed"`, keeping the `ShadowRoot` private inside the controller) using `adoptedStyleSheets` (stripping `@import` directives from `tokens.css`), replaces any stale `#pipoapply-overlay-host` node on mount, and rejects untrusted synthetic events (`!isTrusted`) across all interactive overlay controls.

## Side Effects

- `background.ts`: Mutates `chrome.storage.session` (`pipoapply_elected_frames`), `localStore` (dictionary, history, and `queueState` via `queueOrchestrator`), and `chrome.tabs` (injects `content.js` on demand via `chrome.scripting.executeScript`, opens `dashboard.html`); reads `blobVault` for resumes and cover letters; updates per-tab action badges; performs network requests via `core/ai`; drives `queueOrchestrator` tab lifecycle hooks and cooldown/timeout alarms (`QUEUE_ALARM_NAME`, `QUEUE_TIMEOUT_ALARM_NAME`).
- `content.ts`: Attaches DOM mutation observers, confirmation watchers, and capture-phase document event listeners (`focusin`, `input`, `change`, `click`); mutates page form controls during autofill, single-field fill, and undo; sends runtime messages (`SCAN_RESULT`, `ASK_AI_DRAFT`, `GET_RESUME_FILE`, `FILL_PROGRESS`, `FILL_COMPLETE`, `LOG_APPLICATION`, `UPDATE_APPLICATION_STATUS`).
- `contentOverlay.tsx`: Appends/removes `#pipoapply-overlay-host` on `document.documentElement`, mounts a React root inside Shadow DOM, reads `chrome.storage.local` (`settings`), and subscribes to `chrome.storage.onChanged` and `window.matchMedia("(prefers-color-scheme: dark)")`.

## Verification

```powershell
bun test
```

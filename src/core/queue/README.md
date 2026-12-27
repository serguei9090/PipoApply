# `src/core/queue`

## Overview

MV3-resilient sequential tab-queue engine and single-writer background orchestrator that opens queued job application URLs one at a time inside a dedicated Chrome Tab Group (`PipoApply Queue`), enforces randomized inter-tab cooldowns and per-tab timeouts via `chrome.alarms`, coordinates tab-load scanning and autofill dispatch, and updates the extension action badge with the count of tabs requiring user attention.

See also [../README.md](../README.md), [../messaging/README.md](../messaging/README.md), [../../features/queue/README.md](../../features/queue/README.md), and [../../entrypoints/README.md](../../entrypoints/README.md).

## Interface

Barrel re-exports in `index.ts` expose the public API from `tabQueueEngine.ts` and `backgroundQueueOrchestrator.ts`:

- **Constants**
  - `tabQueueEngine.ts:QUEUE_ALARM_NAME` (`"pipoapply-queue-next"`)
  - `tabQueueEngine.ts:QUEUE_TIMEOUT_ALARM_NAME` (`"pipoapply-queue-timeout"`)
  - `tabQueueEngine.ts:QUEUE_TAB_GROUP_TITLE` (`"PipoApply Queue"`)
  - `tabQueueEngine.ts:QUEUE_TAB_GROUP_COLOR` (`"blue"`)
  - `tabQueueEngine.ts:MIN_COOLDOWN_MS` (`3_000`) / `tabQueueEngine.ts:MAX_COOLDOWN_MS` (`8_000`)
  - `tabQueueEngine.ts:DEFAULT_TAB_TIMEOUT_MS` (`45_000`)
  - `backgroundQueueOrchestrator.ts:DEFAULT_SCAN_RETRY_DELAYS_MS` (`[500, 1_000, 2_000, 4_000, 4_000]`)
- **Types**
  - `tabQueueEngine.ts:QueueTabGroupColor`, `QueueChromeTabsApi`, `QueueChromeTabGroupsApi`, `QueueChromeAlarmsApi`, `QueueChromeActionApi`, `QueueChromeApi` — Injectable Chrome API surface.
  - `tabQueueEngine.ts:QueueUrlInput`, `QueueTabMetadata`, `TabQueueEngineDeps`, `TabQueueEngine` — Queue input, tab metadata, dependency injection (including optional `onBadgeCountChange` for centralized badge coordination), and engine method contracts.
  - `backgroundQueueOrchestrator.ts:BackgroundQueueOrchestratorDeps`, `BackgroundQueueOrchestrator`, `HandleScanResultContext` — Dependency injection, background lifecycle orchestration contracts, and elected-frame/merged-gate scan reconciliation context.
- **Functions**
  - `tabQueueEngine.ts:computeCooldownMs(randomFn?): number` — Clamps `randomFn()` to `[0, 1]` and returns an integer delay in `[MIN_COOLDOWN_MS, MAX_COOLDOWN_MS]`.
  - `tabQueueEngine.ts:createTabQueueEngine(deps?): TabQueueEngine` — Factory returning `getState`, `addUrls`, `startQueue`, `pauseQueue`, `resumeQueue`, `clearQueue`, `removeItem`, `retryItem`, `skipItem`, `openItemTab`, `markItemSubmitted`, `markTabFilling`, `markTabNeedsUserCheck`, `markTabFailed`, `markTabFilled`, and `processNextAlarm`.
  - `backgroundQueueOrchestrator.ts:createBackgroundQueueOrchestrator(deps): BackgroundQueueOrchestrator` — Single-writer orchestrator factory wrapping `TabQueueEngine` and returning `getState`, `addUrls`, `startQueue`, `pauseQueue`, `resumeQueue`, `clearQueue`, `removeItem`, `retryItem`, `skipItem`, `openItemTab`, `markItemSubmitted`, `handleTabUpdated`, `handleTabRemoved`, `handleScanResult`, `handleFillComplete`, and `handleAlarm`.

## Invariants

- **Single-Writer & Serialized State Ownership:** All `queueState` mutations flow through `backgroundQueueOrchestrator.ts` and `tabQueueEngine.ts` inside the background service worker, serialized behind an in-process promise queue lock inside `createTabQueueEngine` so concurrent `getQueueState`, transition, alarm, and `setQueueState` sequences never interleave; UI views read state and dispatch `QUEUE_*` runtime messages instead of writing `queueState` directly.
- **URL Deduplication & Validation:** `addUrls` canonicalizes URLs (lowercase host, stripped hash and trailing slash, `http:`/`https:` only) and silently skips invalid or already-queued URLs.
- **Sequential Pacing:** Only one pending item is opened per step (`active: false`); the next pending item is scheduled via `chrome.alarms` (`QUEUE_ALARM_NAME`) only after the current tab is marked `filled`, `needs_user_check`, `failed`, `skipped`, `submitted`, or removed while in flight.
- **Recovery, Tab Rebinding, & Bidirectional Reconciliation:** `openItemTab` focuses an existing item tab or creates a fresh active tab and atomically rebinds `item.tabId`; `canReconcileTabStatus` allows `markTabFilled`, `markTabNeedsUserCheck`, and `handleFillComplete` to reconcile `opening`, `filling`, `filled`, `needs_user_check`, and `failed` items bidirectionally (keeping `submitted` and `skipped` terminal and gating `shouldScheduleNext` on `isInFlightStatus` so post-fill transitions never advance the queue runner). `handleScanResult` wakes active opening-tab readiness waits first, then uses `HandleScanResultContext` (`isElectedFrame`, `isTopFrameGateUpdate`, `mergedGate`) to clear `needs_user_check` back to `filled` when an elected frame reports `fieldCount > 0`, `attentionCount === 0`, and no merged blocking gate, or to transition a `filled` item back to `needs_user_check` when an elected frame or top-frame gate update reports a new blocking gate. `retryItem`, `skipItem`, and `markItemSubmitted` (matching by `tabId`/`itemId`, then `jobKey`, then canonical/raw URL) support inline recovery and submission reconciliation across ATS redirects.
- **Explicit Fill Response Handling & `fillRunId` Idempotency:** `handleTabUpdated` inspects the resolved return value of `forwardFillFrame`: valid `FillCompleteMessage` responses are routed directly through `handleFillComplete`, non-empty `{ error }` objects transition the item immediately to `needs_user_check` and sync the timeout alarm, and thrown transport errors transition to `needs_user_check`. `backgroundQueueOrchestrator.ts` tracks recently handled `fillRunId` values (`handledFillRunIds`) so direct `forwardFillFrame` responses and `FILL_COMPLETE` runtime broadcasts never cause double state transitions or duplicate cooldown alarms.
- **Event-Driven SPA Readiness, Pause Guard, & Cancellation:** `handleTabUpdated` requires `state.status === "running"` in addition to matching an `"opening"` tab (aborting scans, retries, `markTabFilling`, and `FILL_FRAME` dispatch while paused), guards against concurrent `tabs.onUpdated("complete")` events for the same opening tab via an in-memory `processingTabIds` set, and runs a bounded readiness controller combining live `handleScanResult` wake-ups (treating pushed `SCAN_RESULT` arrivals with `fieldCount > 0` or a blocking gate as a wake-up signal that triggers one authoritative `scanTab(tabId)` re-scan—falling back to the woken result merged with `rescanResult`'s gate state via `mergeGateStates` only when the child iframe is temporarily unreachable during re-scan—before checking gates, marking filling, or dispatching `FILL_FRAME`) with adaptive fallback `scanTab` calls (`DEFAULT_SCAN_RETRY_DELAYS_MS`, 11.5 seconds total, well below `DEFAULT_TAB_TIMEOUT_MS`). Any active readiness wait is cancelled immediately on `pauseQueue`, `clearQueue`, `skipItem`, `removeItem`, `retryItem`, `markItemSubmitted`, `handleTabRemoved`, or timeout alarm firing, and wake re-scans re-verify `readiness.cancelled` and `isTabStillOpening(tabId)` before and after `scanTab`. `scanTab` failures mark the item `failed` via `markTabFailed`, while `resumeQueue` invokes `maybeScanAlreadyLoadedTab` after syncing the timeout alarm so any opening tab that finished loading while paused scans immediately on resume.
- **Split Gate Handling:** `backgroundQueueOrchestrator.ts` distinguishes login walls from CAPTCHAs in both `handleTabUpdated` (via `isBlockingGate(summary)`) and `handleFillComplete` (checking `blockedByGate`, `hasCaptcha`, and `hasLoginWall`, unless `gateOverridden` is true): either gate stops zero-field scan retries and marks the item `needs_user_check`, reporting `"Sign-in required"` when only `hasLoginWall` is true (`hasLoginWall && !hasCaptcha`) and `"CAPTCHA detected"` otherwise.
- **Post-Fill `needs_user_check` Gating:** `handleFillComplete` evaluates `message.error`, unoverridden gates, `message.cancelled` (`"Autofill cancelled"`), and any non-null `collectNeedsUserCheckReason` result—routing each to `engine.markTabNeedsUserCheck` before falling through to `engine.markTabFilled`. `collectNeedsUserCheckReason` checks six hold conditions: `missingFields`, manual failures via `getFillCompleteManualFailureLabels`, review labels via `getFillCompleteReviewLabels`, `truncatedFields`, non-empty `warnings`, and `filledCount === 0` (`"No fields filled"`, applied only when no other reason is present).
- **Timeout Guardrail:** `backgroundQueueOrchestrator.ts` arms `QUEUE_TIMEOUT_ALARM_NAME` (`DEFAULT_TAB_TIMEOUT_MS`) whenever the queue is `"running"` with an `"opening"` or `"filling"` item and clears it otherwise; firing the alarm marks the stuck item `needs_user_check` and advances the queue.
- **Two-Phase Tab Opening, Stale Tab Group Recovery, & Ungrouped Fallback:** Tab opening is split into two phases in `tabQueueEngine.ts`: `openNextPendingItemPhase1` creates the tab (`chrome.tabs.create`), marks the item `failed` and schedules the next pending item on creation failure, and persists `tabId` and `"opening"` status before tab grouping so early `tabs.onUpdated("complete")` events are not dropped while `chrome.tabs.group` awaits; `finalizeOpenedTabGrouping` then adds the tab to the existing group, recovers stale groups via `createFreshTabGroup` (which creates a replacement tab group, applies title and color metadata while keeping the grouped tab if metadata updates fail, and falls back to an ungrouped tab if grouping fails), and persists `groupId`.
- **Opening-Tab Fast-Path Cache:** `createBackgroundQueueOrchestrator` maintains an in-memory `openingTabIds` set (kept current via `syncOpeningTabIds` on state transitions/reads and cleared via `invalidateOpeningTabIds` on `local` `queueState` storage changes) so `handleTabUpdated` short-circuits non-queue tab loads without reading `chrome.storage.local` whenever the cache is populated and does not contain `tabId`.
- **State Persistence:** Every state transition is persisted to `LocalStore` (`queueState`) so MV3 service worker suspension never loses queue progress.

## Side Effects

- Reads and writes `queueState` in `LocalStore` (`chrome.storage.local` or injected memory backend), and registers a `chrome.storage.onChanged` listener in `createBackgroundQueueOrchestrator` to invalidate the in-memory `openingTabIds` cache on `local` `queueState` writes.
- Creates background tabs (`chrome.tabs.create`), groups tabs (`chrome.tabs.group`, `chrome.tabGroups.update`), creates/clears `chrome.alarms` (`QUEUE_ALARM_NAME` and `QUEUE_TIMEOUT_ALARM_NAME`), and updates the extension toolbar badge (`chrome.action.setBadgeText`, `setBadgeBackgroundColor`).
- Triggers tab scanning (`scanTab`) and autofill dispatch (`forwardFillFrame`) via injected dependencies in `backgroundQueueOrchestrator.ts`.

## Verification

```bash
bun test
```

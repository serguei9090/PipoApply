# Queue Feature Components (`src/features/queue/components`)

## Overview
Provides the Tab Queue UI for pasting batches of job application URLs, managing queue items, and controlling sequential background tab opening/filling (start, pause, resume, clear, remove item, open tab) through the background worker's single-writer queue orchestrator.

See also [../README.md](../README.md), [../../../core/messaging/README.md](../../../core/messaging/README.md), [../../../core/queue/README.md](../../../core/queue/README.md), and [../../../entrypoints/README.md](../../../entrypoints/README.md).

## Interface
- `index.ts:TabQueueView`, `index.ts:TabQueueViewProps` — barrel re-exports from `TabQueueView.tsx`.
- `TabQueueView.tsx:TabQueueView`, `TabQueueView.tsx:TabQueueViewProps` — queue management view hydrated via `QUEUE_GET_STATE` (with read-only `localStore.getQueueState` fallback) and optional parent-provided `profile` / `settings` props (falling back to `localStore.getProfile`, `localStore.getSettings`, and `chrome.storage.onChanged` updates when mounted standalone); evaluates `evaluateQueueStartPreflight` to disable both `Start` and `Resume` and render an inline amber `<output data-testid="queue-preflight-banner">` with direct `Complete Profile` / `Open Autofill Settings` navigation via `onNavigate`, and tailors `Retry` toasts to explicit `QUEUE_RETRY_ITEM` outcomes (`started`, `queued_running`, `requeued_paused` with inline `Resume`, and `requeued_blocked` with blocker guidance); while `initialLoading` is true, renders a `role="status"` (`aria-label="Loading queued jobs"`) hydration skeleton and hides the header item count.

## Invariants
- **Single-Writer Delegation:** `TabQueueView` never writes queue state to `chrome.storage.local` directly; all queue mutations (`QUEUE_ADD_URLS`, `QUEUE_START`, `QUEUE_PAUSE`, `QUEUE_RESUME`, `QUEUE_CLEAR`, `QUEUE_REMOVE_ITEM`, `QUEUE_RETRY_ITEM`, `QUEUE_SKIP_ITEM`, `QUEUE_MARK_SUBMITTED`, `QUEUE_OPEN_ITEM_TAB`) are sent to the background worker, displaying an inline dismissible error banner with `Retry` when a background command fails.
- Only valid `http:` and `https:` URLs are accepted from the pasted `Textarea` (linked to its helper text `<span>` via `aria-describedby={urlHelpId}`); invalid lines and duplicates (both within the paste and against existing queue items) are skipped automatically and reported with exact counts in the confirmation toast.
- Contextual inline row actions are rendered by item status (`Retry`, `Skip`, and `Mark Done` for `needs_user_check` and `failed`; `Mark Done` for `filled`; `Retry` for `skipped`), alongside `Open Tab` and `Remove`.
- Adding new URLs to a `"completed"` queue resets queue `status` to `"idle"`.
- `Pause`, `Resume`, `Start`, `Add to Queue`, and `Clear` are disabled while `initialLoading` or a queue-level action is in flight; after hydration, `Start` is disabled when no items have `status === "pending"` or `!preflight.canStart` (`pendingCount === 0 || !preflight.canStart`), and `Clear` is disabled when the queue is empty. Row actions (`Retry`, `Skip`, `Mark Done`, `Open Tab`, `Remove`) lock only the active row while in flight.
- Queue header statuses render as plain title-case labels (`Ready`, `Running`, `Paused`, `Finished`), rows without company or role metadata render a single clean host/path line without repeating the raw URL underneath, and error banners/row reasons sanitize raw browser IPC or runtime errors into plain PipoApply guidance.
- Single-item removal shows a persistent non-blocking `Undo` toast (`TabQueueView.tsx` omits `durationMs`, so `Toast` defaults actionable toasts to `0` ms until dismissed) that restores the removed job (`url`, `company`, `role`, `atsPlatform`) via `QUEUE_ADD_URLS`, while bulk `Clear` retains the `"Clear Tab Queue?"` `ConfirmDialog`, which stays open during `QUEUE_CLEAR` (`handleConfirmClear`) with `busy={pendingQueueAction === "clear"}`, `busyLabel="Clearing..."`, blocked cancel while clearing, and inline `role="alert"` error recovery on failure.
- Opening an item tab delegates to the background worker via `QUEUE_OPEN_ITEM_TAB` so existing tabs are focused and closed tabs are recreated with an atomically rebound `item.tabId`, falling back to `window.open` when outside the extension runtime.

## Side Effects
- Hydrates `QueueState` via `QUEUE_GET_STATE` with read-only `localStore.getQueueState` fallback (plus fallback `localStore.getProfile` and `localStore.getSettings` reads when parent `profile` / `settings` props are omitted), and subscribes to `chrome.storage.onChanged` (`local` area) for live `STORAGE_KEYS.queueState`, `STORAGE_KEYS.profile`, and `STORAGE_KEYS.settings` updates.
- Dispatches `QUEUE_GET_STATE`, `QUEUE_ADD_URLS`, `QUEUE_START`, `QUEUE_PAUSE`, `QUEUE_RESUME`, `QUEUE_CLEAR`, `QUEUE_REMOVE_ITEM`, `QUEUE_RETRY_ITEM`, `QUEUE_SKIP_ITEM`, `QUEUE_MARK_SUBMITTED`, and `QUEUE_OPEN_ITEM_TAB` messages via `chrome.runtime.sendMessage`.
- Falls back to `window.open` when outside the Chrome extension runtime, and updates `window.location.hash` (`#profile` / `#settings`) for preflight navigation when `onNavigate` is omitted.

## Verification
```bash
bun test
```

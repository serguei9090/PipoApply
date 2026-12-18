# Queue Feature Components (`src/features/queue/components`)

## Overview
Provides the Tab Queue UI for pasting batches of job application URLs, managing queue items, and controlling sequential background tab opening/filling (start, pause, resume, clear, remove item, open tab) through the background worker's single-writer queue orchestrator.

See also [../README.md](../README.md), [../../../core/messaging/README.md](../../../core/messaging/README.md), [../../../core/queue/README.md](../../../core/queue/README.md), and [../../../entrypoints/README.md](../../../entrypoints/README.md).

## Interface
- `index.ts:TabQueueView`, `index.ts:TabQueueViewProps` — barrel re-exports from `TabQueueView.tsx`.
- `TabQueueView.tsx:TabQueueView` — queue management view supporting both controlled (`queueState` + `onQueueChange`) and uncontrolled (hydrated via `QUEUE_GET_STATE` with read-only `localStore.getQueueState` fallback and `chrome.storage.onChanged` updates) modes, plus optional lifecycle callbacks (`onStart`, `onPause`, `onResume`, `onClear`, `onOpenTab`).
- `TabQueueView.tsx:TabQueueViewProps` — props contract for `TabQueueView`.

## Invariants
- **Single-Writer Delegation:** `TabQueueView` never writes queue state to `chrome.storage.local` directly; all queue mutations (`QUEUE_ADD_URLS`, `QUEUE_START`, `QUEUE_PAUSE`, `QUEUE_RESUME`, `QUEUE_CLEAR`, `QUEUE_REMOVE_ITEM`, `QUEUE_RETRY_ITEM`, `QUEUE_SKIP_ITEM`, `QUEUE_MARK_SUBMITTED`) are sent to the background worker, with controlled `onQueueChange` fallback only when the extension runtime is unavailable and an inline dismissible error banner with `Retry` when a background command fails.
- Only valid `http:` and `https:` URLs are accepted from the pasted textarea; invalid lines and duplicates (both within the paste and against existing queue items) are skipped automatically and reported with exact counts in the confirmation toast.
- Contextual inline row actions are rendered by item status (`Retry`, `Skip`, and `Mark Done` for `needs_user_check` and `failed`; `Mark Done` for `filled`; `Retry` for `skipped`), alongside `Open Tab` and `Remove`.
- Adding new URLs to a `"completed"` queue resets queue `status` to `"idle"`.
- The Start button is disabled when no items have `status === "pending"`; the Clear button is disabled when the queue is empty.
- Opening an item tab activates `item.tabId` if still open, falling back to `chrome.tabs.create` or `window.open` when outside the extension runtime.

## Side Effects
- Hydrates `QueueState` via `QUEUE_GET_STATE` with read-only `localStore.getQueueState` fallback, and subscribes to `chrome.storage.onChanged` (`local` area, `STORAGE_KEYS.queueState`) for live updates in uncontrolled mode.
- Dispatches `QUEUE_GET_STATE`, `QUEUE_ADD_URLS`, `QUEUE_START`, `QUEUE_PAUSE`, `QUEUE_RESUME`, `QUEUE_CLEAR`, `QUEUE_REMOVE_ITEM`, `QUEUE_RETRY_ITEM`, `QUEUE_SKIP_ITEM`, and `QUEUE_MARK_SUBMITTED` messages via `chrome.runtime.sendMessage`.
- Activates or creates browser tabs via `chrome.tabs.update` / `chrome.tabs.create` (or `window.open`).

## Verification
```bash
bun test
```

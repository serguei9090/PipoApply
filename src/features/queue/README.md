# Queue Feature (`src/features/queue`)

## Overview
Domain feature module for batching job application URLs into a guided tab queue that opens and fills applications sequentially while pausing for user review. All queue state mutations are owned by the background worker's single-writer orchestrator rather than written directly by the UI.

See also [./components/README.md](./components/README.md), [../../core/messaging/README.md](../../core/messaging/README.md), [../../core/queue/README.md](../../core/queue/README.md), and [../../entrypoints/README.md](../../entrypoints/README.md).

## Interface
- `components/index.ts:TabQueueView`, `components/index.ts:TabQueueViewProps` — primary tab queue management view and its props contract.

## Invariants
- URL ingestion accepts only valid `http:`/`https:` URLs and deduplicates against existing queue entries.
- Queue state conforms to `QueueStateSchema`; `TabQueueView` never writes queue state to `localStore` directly and instead delegates all mutations to the background worker via runtime messages.
- Queue start and resume are gated by `evaluateQueueStartPreflight`: when profile readiness or active autofill categories are missing, both `Start` and `Resume` are disabled, both `QUEUE_START` and `QUEUE_RESUME` are blocked, and an inline `queue-preflight-banner` notice is shown with direct navigation to the target Dashboard section.
- `QUEUE_RETRY_ITEM` returns explicit `QueueRetryOutcome` values (`started`, `queued_running`, `requeued_paused`, and `requeued_blocked`) so the UI can reflect whether a retried item started immediately, joined a running queue, or remained requeued while paused or preflight-blocked.

## Side Effects
- Hydrates queue state via `QUEUE_GET_STATE` (falling back to read-only `localStore.getQueueState` when the background worker is unavailable), reads `localStore.getProfile` and `localStore.getSettings` when mounted standalone without parent props, and subscribes to `chrome.storage.onChanged` (`local` area) for live `STORAGE_KEYS.queueState`, `STORAGE_KEYS.profile`, and `STORAGE_KEYS.settings` updates.
- Sends `QUEUE_GET_STATE`, `QUEUE_ADD_URLS`, `QUEUE_START`, `QUEUE_PAUSE`, `QUEUE_RESUME`, `QUEUE_CLEAR`, `QUEUE_REMOVE_ITEM`, `QUEUE_RETRY_ITEM`, `QUEUE_SKIP_ITEM`, `QUEUE_MARK_SUBMITTED`, and `QUEUE_OPEN_ITEM_TAB` runtime messages to the background worker and displays an inline error banner with retry when a command fails.
- Activates or opens browser tabs for queued job URLs.

## Verification
```bash
bun test
```

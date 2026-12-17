# Queue Feature (`src/features/queue`)

## Overview
Domain feature module for batching job application URLs into a guided tab queue that opens and fills applications sequentially while pausing for user review. All queue state mutations are owned by the background worker's single-writer orchestrator rather than written directly by the UI.

See also [./components/README.md](./components/README.md), [../../core/messaging/README.md](../../core/messaging/README.md), [../../core/queue/README.md](../../core/queue/README.md), and [../../entrypoints/README.md](../../entrypoints/README.md).

## Interface
- `components/index.ts:TabQueueView` — primary tab queue management view.
- `components/index.ts:TabQueueViewProps` — props interface for `TabQueueView`.

## Invariants
- URL ingestion accepts only valid `http:`/`https:` URLs and deduplicates against existing queue entries.
- Queue state conforms to `QueueStateSchema`; in uncontrolled mode `TabQueueView` never writes queue state to `localStore` directly and instead delegates all mutations to the background worker via runtime messages.

## Side Effects
- Hydrates queue state via `QUEUE_GET_STATE` (falling back to read-only `localStore.getQueueState` when the background worker is unavailable) and subscribes to `chrome.storage.onChanged` (`local` area) for live `queueState` updates.
- Sends `QUEUE_GET_STATE`, `QUEUE_ADD_URLS`, `QUEUE_START`, `QUEUE_PAUSE`, `QUEUE_RESUME`, `QUEUE_CLEAR`, `QUEUE_REMOVE_ITEM`, `QUEUE_RETRY_ITEM`, `QUEUE_SKIP_ITEM`, and `QUEUE_MARK_SUBMITTED` runtime messages to the background worker and displays an inline error banner with retry when a command fails.
- Activates or opens browser tabs for queued job URLs.

## Verification
```bash
bun test
```

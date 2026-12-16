# Queue Feature (`src/features/queue`)

## Overview
Domain feature module for batching job application URLs into a guided tab queue that opens and fills applications sequentially while pausing for user review.

## Interface
- `components/index.ts:TabQueueView` — primary tab queue management view.
- `components/index.ts:TabQueueViewProps` — props interface for `TabQueueView`.

## Invariants
- URL ingestion accepts only valid `http:`/`https:` URLs and deduplicates against existing queue entries.
- Queue state conforms to `QueueStateSchema` and supports both controlled and local-storage-backed operation.

## Side Effects
- Persists `QueueState` in `localStore`.
- Sends `QUEUE_START`, `QUEUE_PAUSE`, `QUEUE_RESUME`, and `QUEUE_CLEAR` runtime messages to the background worker.
- Activates or opens browser tabs for queued job URLs.

## Verification
```bash
bun test
```

# Queue Feature Components (`src/features/queue/components`)

## Overview
Provides the Tab Queue UI for pasting batches of job application URLs, managing queue items, and controlling sequential background tab opening/filling (start, pause, resume, clear, open tab).

## Interface
- `index.ts:TabQueueView`, `index.ts:TabQueueViewProps` — barrel re-exports from `TabQueueView.tsx`.
- `TabQueueView.tsx:TabQueueView` — queue management view supporting both controlled (`queueState` + `onQueueChange`) and uncontrolled (backed by `localStore.getQueueState`) modes, plus optional lifecycle callbacks (`onStart`, `onPause`, `onResume`, `onClear`, `onOpenTab`).
- `TabQueueView.tsx:TabQueueViewProps` — props contract for `TabQueueView`.

## Invariants
- Only valid `http:` and `https:` URLs are accepted from the pasted textarea; invalid lines and duplicates (both within the paste and against existing queue items) are skipped automatically.
- Adding new URLs to a `"completed"` queue resets queue `status` to `"idle"`.
- The Start button is disabled when no items have `status === "pending"`; the Clear button is disabled when the queue is empty.
- Opening an item tab activates `item.tabId` if still open, falling back to `chrome.tabs.create` or `window.open` when outside the extension runtime.

## Side Effects
- Reads/writes `QueueState` via `localStore.getQueueState` and `localStore.setQueueState`.
- Dispatches `QUEUE_START`, `QUEUE_PAUSE`, `QUEUE_RESUME`, and `QUEUE_CLEAR` messages via `chrome.runtime.sendMessage`.
- Activates or creates browser tabs via `chrome.tabs.update` / `chrome.tabs.create` (or `window.open`).

## Verification
```bash
bun test
```

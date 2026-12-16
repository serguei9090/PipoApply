# `src/core/queue`

## Overview

MV3-resilient sequential tab-queue engine that opens queued job application URLs one at a time inside a dedicated Chrome Tab Group (`PipoApply Queue`), enforces randomized inter-tab cooldowns via `chrome.alarms`, and updates the extension action badge with the count of tabs requiring user attention.

## Interface

Barrel re-exports in `index.ts` expose the public API from `tabQueueEngine.ts`:

- **Constants**
  - `tabQueueEngine.ts:QUEUE_ALARM_NAME` (`"pipoapply-queue-next"`)
  - `tabQueueEngine.ts:QUEUE_TAB_GROUP_TITLE` (`"PipoApply Queue"`)
  - `tabQueueEngine.ts:QUEUE_TAB_GROUP_COLOR` (`"blue"`)
  - `tabQueueEngine.ts:MIN_COOLDOWN_MS` (`3_000`) / `tabQueueEngine.ts:MAX_COOLDOWN_MS` (`8_000`)
- **Types**
  - `tabQueueEngine.ts:QueueTabGroupColor`, `QueueChromeTabsApi`, `QueueChromeTabGroupsApi`, `QueueChromeAlarmsApi`, `QueueChromeActionApi`, `QueueChromeApi` — Injectable Chrome API surface.
  - `tabQueueEngine.ts:QueueUrlInput`, `TabQueueEngineDeps`, `TabQueueEngine` — Queue input, dependency injection, and engine method contracts.
- **Functions**
  - `tabQueueEngine.ts:computeCooldownMs(randomFn?): number` — Clamps `randomFn()` to `[0, 1]` and returns an integer delay in `[MIN_COOLDOWN_MS, MAX_COOLDOWN_MS]`.
  - `tabQueueEngine.ts:createTabQueueEngine(deps?): TabQueueEngine` — Factory returning `getState`, `addUrls`, `startQueue`, `pauseQueue`, `resumeQueue`, `clearQueue`, `markTabNeedsUserCheck`, `markTabFilled`, and `processNextAlarm`.

## Invariants

- **URL Deduplication & Validation:** `addUrls` canonicalizes URLs (lowercase host, stripped hash and trailing slash, `http:`/`https:` only) and silently skips invalid or already-queued URLs.
- **Sequential Pacing:** Only one pending item is opened per step (`active: false`); the next pending item is scheduled via `chrome.alarms` only after the current tab is marked `filled` or `needs_user_check`.
- **Stale Tab Group Recovery:** If `chrome.tabs.group` fails with an existing `groupId` (e.g., the user closed the group), `openNextPendingItem` creates a fresh tab group and re-applies the title and color.
- **State Persistence:** Every state transition is persisted to `LocalStore` (`queueState`) so MV3 service worker suspension never loses queue progress.

## Side Effects

- Reads and writes `queueState` in `LocalStore` (`chrome.storage.local` or injected memory backend).
- Creates background tabs (`chrome.tabs.create`), groups tabs (`chrome.tabs.group`, `chrome.tabGroups.update`), creates/clears `chrome.alarms`, and updates the extension toolbar badge (`chrome.action.setBadgeText`, `setBadgeBackgroundColor`).

## Verification

```bash
bun test
```

# `src/core/onboarding`

## Overview

Handles Chrome extension installation and update lifecycle events for first-time onboarding setup and silent storage migration.

See also [../README.md](../README.md), [../storage/README.md](../storage/README.md), and [../../features/onboarding/README.md](../../features/onboarding/README.md).

## Interface

- `installHandler.ts:InstallHandlerDeps` — injectable dependency bag (`store`, `openTab`, `getUrl`) enabling unit testing without a live Chrome runtime.
- `installHandler.ts:handleExtensionInstalled` — async `chrome.runtime.onInstalled` handler taking `{ reason }` and optional `InstallHandlerDeps`, returning `{ openedOnboarding: boolean }`.

## Invariants

- On `reason === "install"`, explicitly persists the candidate profile with `onboardingCompleted: false` via `store.setProfile` and opens `dashboard.html#onboarding`, returning `{ openedOnboarding: true }`.
- On `reason === "update"`, invokes `store.getProfile()` to trigger storage migration silently for existing users without opening the onboarding tab, returning `{ openedOnboarding: false }`.
- All other install reasons perform no storage writes or tab launches and return `{ openedOnboarding: false }`.
- Default `getUrl` and `openTab` implementations guard against undefined `chrome`, `chrome.runtime?.getURL`, and `chrome.tabs?.create` globals so the handler degrades safely outside an extension runtime.

## Side Effects

- Reads and writes `CandidateProfile` in `chrome.storage.local` via `localStore` (or injected `deps.store`).
- Opens the onboarding dashboard route (`dashboard.html#onboarding`) via `chrome.tabs.create` and `chrome.runtime.getURL` on fresh installs.

## Verification

```bash
bun test
```

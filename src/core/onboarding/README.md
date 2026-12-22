# `src/core/onboarding`

## Overview

First-run extension installation and update lifecycle handling for PipoApply. Initializes the local candidate profile on fresh installs and opens the Dashboard onboarding wizard without disrupting existing users on extension updates.

## Interface

- `installHandler.ts:InstallHandlerDeps` — Dependency injection interface (`store`, `openTab`, `getUrl`) enabling deterministic unit testing without a live Chrome runtime.
- `installHandler.ts:handleExtensionInstalled(details, deps?)` — Handles `chrome.runtime.onInstalled` events:
  - On `details.reason === "install"`, checks whether `localStore` already contains a populated profile; if so, preserves it untouched and returns `{ openedOnboarding: false }`. Otherwise persists `onboardingCompleted: false` in `localStore`, opens `dashboard.html#onboarding`, and returns `{ openedOnboarding: true }`.
  - On `details.reason === "update"`, silently triggers `store.getProfile()` to run storage migrations without opening onboarding and returns `{ openedOnboarding: false }`.

## Invariants

- Pre-existing populated profiles in `localStore` are never overwritten with an empty default profile during `reason === "install"`.
- Existing users upgrading the extension (`reason === "update"`) are never redirected to the onboarding wizard.
- All Chrome API calls (`chrome.runtime.getURL`, `chrome.tabs.create`) guard against undefined globals and accept injected overrides via `InstallHandlerDeps`.

## Side Effects

- `installHandler.ts`: Reads/writes the candidate profile in `chrome.storage.local` via `../storage` (`localStore`) and opens a browser tab (`dashboard.html#onboarding`) on fresh installs.

## Verification

```bash
bun test
```

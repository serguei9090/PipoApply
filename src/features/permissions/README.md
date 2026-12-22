# Permissions Feature (`src/features/permissions`)

## Overview
Domain feature module for viewing built-in ATS host permissions and non-revocable manifest-required AI origins (`REQUIRED_AI_ORIGINS`), and for revoking optional Chrome host permissions granted to custom company career sites. See [`components/README.md`](./components/README.md) for component-level contracts.

## Interface
- `components/AllowedSitesView.tsx:AllowedSitesView` — view for listing built-in ATS hosts, non-revocable manifest-required AI origins (`REQUIRED_AI_ORIGINS`), and revocable custom granted origins. See [`components/README.md`](./components/README.md).

## Invariants
- Built-in ATS portals and manifest-required AI origins (`REQUIRED_AI_ORIGINS`) are read-only and cannot be revoked from this view.
- Revoking a custom granted origin requires confirmation through `ConfirmDialog` (naming the exact origin) before calling `chrome.permissions.remove`.
- After revoking a custom origin, its dynamic content script is unregistered via `UNREGISTER_CUSTOM_ORIGIN_SCRIPT` (falling back to `unregisterCustomOriginScript`).
- Gracefully handles environments where `chrome.permissions` is undefined.

## Side Effects
- Reads and revokes browser host permissions via `chrome.permissions.getAll` and `chrome.permissions.remove`.
- Sends `UNREGISTER_CUSTOM_ORIGIN_SCRIPT` via `chrome.runtime.sendMessage` after revoking a custom origin, falling back to direct `unregisterCustomOriginScript(origin)` when messaging is unavailable or fails.

## Verification
```bash
bun test
```

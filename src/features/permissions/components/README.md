# Permissions Feature Components (`src/features/permissions/components`)

## Overview
Displays built-in ATS host permissions, manifest-required AI API origins, and allows the user to inspect and revoke optional Chrome host permissions granted to custom career domains.

## Interface
- `AllowedSitesView.tsx:AllowedSitesView` — self-contained view rendering cards for built-in ATS portals (from `BUILTIN_ATS_PORTALS` in [`src/core/permissions/originRegistry.json`](../../../core/permissions/originRegistry.json)), non-revocable manifest-required AI API origins (`REQUIRED_AI_ORIGINS`), and revocable custom granted origins.

## Invariants
- Built-in ATS hosts and required AI origins declared in [`src/core/permissions/originRegistry.json`](../../../core/permissions/originRegistry.json) are excluded from the revocable custom origins list (via `filterCustomGrantedOrigins`).
- Built-in Job Boards and AI Service Connections chips render as keyboard-focusable `<button type="button">` `Popover` triggers wrapping `Badge` (`wrap`) without hover-only `title` attributes, revealing full `portal.patterns` or `origin.pattern` match patterns on click/Enter/Space and dismissing on `Escape` with focus restoration.
- The `REQUIRED_AI_ORIGINS` card renders under the `"AI Service Connections"` heading with a `"Built-in"` badge and is read-only (cannot be revoked individually).
- While `chrome.permissions.getAll()` is pending, the custom domains section renders a `role="status"` loading skeleton instead of `EmptyState`; if `getAll()` rejects, an inline `role="alert"` error banner with a `Retry` button is shown, and `"No custom sites granted yet"` (`EmptyState`) renders only on a confirmed zero-origin result.
- When `chrome.permissions` is unavailable (e.g., standalone preview or test environment), `origins` safely defaults to an empty array and revoke actions are no-ops.
- Revoking a custom granted origin is gated behind `ConfirmDialog` naming the exact origin before calling `chrome.permissions.remove`, keeping the dialog locked (`busy` / `"Revoking..."`) and row revoke controls disabled with per-origin `"Revoking..."` feedback until permission removal, script unregistration, and `loadOrigins({ silent: true })` finish.
- After a successful `chrome.permissions.remove`, the view unregisters the dynamic content script for the revoked origin and reloads the granted origins list from `chrome.permissions.getAll()`. If permission removal returns `false` or throws, the row remains intact and a danger toast (`variant="danger"`) is displayed; script unregistration failures also surface a danger toast.

## Side Effects
- Queries Chrome optional host permissions via `chrome.permissions.getAll`.
- Revokes host permissions via `chrome.permissions.remove({ origins: [origin] })`.
- Sends the `UNREGISTER_CUSTOM_ORIGIN_SCRIPT` runtime message via `chrome.runtime.sendMessage` after revoking a custom origin, falling back to direct `unregisterCustomOriginScript(origin)` if messaging is unavailable or fails.

## Verification
```bash
bun test
```

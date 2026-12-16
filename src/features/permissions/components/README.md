# Permissions Feature Components (`src/features/permissions/components`)

## Overview
Displays built-in ATS host permissions and allows the user to inspect and revoke optional Chrome host permissions granted to custom career domains.

## Interface
- `AllowedSitesView.tsx:AllowedSitesView` — self-contained view listing built-in ATS portals (`*://*.greenhouse.io/*`, `*://*.lever.co/*`, `*://*.ashbyhq.com/*`) and revocable custom origins.

## Invariants
- Built-in ATS hosts are excluded from the revocable custom origins list.
- When `chrome.permissions` is unavailable (e.g., standalone preview or test environment), `origins` safely defaults to an empty array and revoke actions are no-ops.
- After a successful `chrome.permissions.remove`, the granted origins list is reloaded from `chrome.permissions.getAll()`.

## Side Effects
- Queries Chrome optional host permissions via `chrome.permissions.getAll`.
- Revokes host permissions via `chrome.permissions.remove({ origins: [origin] })`.

## Verification
```bash
bun test
```

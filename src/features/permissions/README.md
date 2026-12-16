# Permissions Feature (`src/features/permissions`)

## Overview
Domain feature module for viewing built-in ATS host permissions and revoking optional Chrome host permissions granted to custom company career sites.

## Interface
- `components/AllowedSitesView.tsx:AllowedSitesView` — view for listing built-in ATS hosts and managing/revoking custom granted origins.

## Invariants
- Built-in ATS portals cannot be revoked from this view.
- Gracefully handles environments where `chrome.permissions` is undefined.

## Side Effects
- Reads and revokes browser host permissions via `chrome.permissions.getAll` and `chrome.permissions.remove`.

## Verification
```bash
bun test
```

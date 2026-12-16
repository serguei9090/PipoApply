# Settings Feature (`src/features/settings`)

## Overview
Domain feature module for managing extension appearance, autofill behavior flags, portable JSON backup/restore, and full local data reset.

## Interface
- `components/SettingsView.tsx:SettingsView` — primary settings and backup screen.
- `components/SettingsView.tsx:SettingsViewProps` — props interface for `SettingsView`.
- `components/JsonBackupPanel.tsx:JsonBackupPanel` — JSON backup export and validated import panel.
- `components/JsonBackupPanel.tsx:JsonBackupPanelProps` — props interface for `JsonBackupPanel`.

## Invariants
- Exported backups exclude API keys.
- Destructive data erasure requires explicit confirmation and clears both `localStore` and IndexedDB `blobVault`.

## Side Effects
- Mutates `localStore`, `blobVault`, document theme state, and triggers browser file downloads/reads.

## Verification
```bash
bun test
```

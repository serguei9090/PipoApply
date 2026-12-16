# Settings Feature (`src/features/settings`)

## Overview
Domain feature module for managing extension appearance, autofill behavior flags, portable JSON backup/restore, platform support and human-in-the-loop disclosures, and full local data reset.

## Interface
- `components/SettingsView.tsx:SettingsView` — primary settings and backup screen, including the Supported Platforms & Disclaimer card (tested on Greenhouse and Ashby; built-in adapters for Lever and Workday; opt-in generic autofill for custom career sites; human-in-the-loop review responsibility without auto-submission or CAPTCHA bypass).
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

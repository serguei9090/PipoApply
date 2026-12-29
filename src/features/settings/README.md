# Settings Feature (`src/features/settings`)

## Overview
Domain feature module for managing extension appearance, autofill behavior flags, per-category Autofill Categories controls, quarantined storage recovery, portable JSON backup/restore, optional Job Discovery API keys, platform support and human-in-the-loop disclosures, and full local data reset.

## Interface
- `components/SettingsView.tsx:SettingsView` — primary settings and backup screen, including `QuarantineRecoverySection`, the Autofill Categories card (five `autofillCategories` switches: `contactPersonal`, `experienceEducation`, `documents`, `workAuthEeo`, `customQa`, backed by `DEFAULT_AUTOFILL_CATEGORIES`, plus a `Reset defaults` button disabled when `allCategoriesEnabled` is true), `JsonBackupPanel`, `AggregatorKeysPanel`, and the Supported Platforms & Disclaimer card (dynamically renders all 10 `BUILTIN_ATS_PORTALS` from `src/core/permissions/originRegistry.json`, plus opt-in autofill for custom career sites and human-in-the-loop review responsibility without auto-submission or CAPTCHA bypass).
- `components/SettingsView.tsx:SettingsViewProps` — props interface for `SettingsView`.
- `components/JsonBackupPanel.tsx:JsonBackupPanel` — JSON backup export and validated import panel with a structured restore preview inside `ConfirmDialog`, operation-specific busy states (`Exporting...`, `Validating...`, `Importing...`), and missing-file warning toasts when referenced files are absent or skipped.
- `components/JsonBackupPanel.tsx:JsonBackupPanelProps` — props interface for `JsonBackupPanel`.
- `components/AggregatorKeysPanel.tsx:AggregatorKeysPanel` — optional Job Discovery API key settings card (Adzuna & JSearch) with on-demand `chrome.permissions.request` host permission requests and backup-stripped local storage via `localStore.getAggregatorConfig()` and `localStore.setAggregatorConfig()`.
- `components/QuarantineRecovery.tsx:STORAGE_KEY_LABELS`, `components/QuarantineRecovery.tsx:downloadQuarantineBackup`, `components/QuarantineRecovery.tsx:QuarantineBanner`, `components/QuarantineRecovery.tsx:QuarantineBannerProps`, `components/QuarantineRecovery.tsx:QuarantineRecoverySection`, `components/QuarantineRecovery.tsx:QuarantineRecoverySectionProps` — alert banner, recovery section, and backup download helpers for inspecting, downloading, and confirmation-gated permanent removal of quarantined storage snapshots with session download tracking and row busy states (`Downloading...`, `Removing...`).

## Invariants
- Exported JSON backups exclude API keys, and `downloadQuarantineBackup` (`localStore.exportQuarantineJson`) strips API keys for `settings` and `aggregatorConfig` (`Job Discovery Config`) quarantine backup downloads while announcing `(API keys stripped)` in status and card copy.
- Destructive data erasure requires explicit confirmation and clears both `localStore` and IndexedDB `blobVault`.

## Side Effects
- Reads and mutates `localStore` (including settings, quarantines, and `aggregatorConfig`), mutates `blobVault` and document theme state, requests optional host permissions via `chrome.permissions.request`, and triggers browser file downloads/reads.

## Verification
```bash
bun test
bun run check:docs
```

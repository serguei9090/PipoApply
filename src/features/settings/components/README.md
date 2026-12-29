# Settings Feature Components (`src/features/settings/components`)

## Overview
Provides extension appearance/behavior controls (theme, auto-logging, floating assistant overlay, and `autoSaveAnswers`), the Autofill Categories card (`autofillCategories` per-category switches and `Reset defaults`), quarantine recovery, portable JSON backup export/import, a Supported Platforms & Disclaimer card (ATS platform coverage and human-in-the-loop responsibility), and a Danger Zone to wipe all local data.

## Interface
- `SettingsView.tsx:SettingsView` — main settings screen with `QuarantineRecoverySection`, theme selector, floating assistant corner selector (`overlayCorner`), behavior toggles (`autoLogOnFill`, `showOverlay`, `autoSaveAnswers`), the Autofill Categories card (five `autofillCategories` switches: `contactPersonal`, `experienceEducation`, `documents`, `workAuthEeo`, `customQa`, backed by `DEFAULT_AUTOFILL_CATEGORIES`, plus a `Reset defaults` button disabled when `allCategoriesEnabled` is true), `JsonBackupPanel`, `AggregatorKeysPanel`, the Supported Platforms & Disclaimer card (dynamically renders all 10 `BUILTIN_ATS_PORTALS` from `src/core/permissions/originRegistry.json`, plus opt-in autofill for custom career sites and human-in-the-loop responsibility stating PipoApply never auto-submits applications or bypasses CAPTCHAs and users must review autofilled answers, AI-drafted responses, attached files, and consent checkboxes before submitting), and confirmed clear-all-data action.
- `SettingsView.tsx:SettingsViewProps` — props contract (`settings`, `onSettingsChange`, `onDataReloaded`, optional `quarantines`, optional `onQuarantinesChanged`, optional `onNavigate`).
- `AggregatorKeysPanel.tsx:AggregatorKeysPanel`, `AggregatorKeysPanel.tsx:AggregatorKeysPanelProps` — Optional Job Discovery API key settings panel (Adzuna & JSearch) supporting standalone `Card` mode (with optional `onOpenJobDiscovery` header button) and `embedded` borderless subsection mode (with optional `onConfigSaved` callback); reads/writes `AggregatorConfig` via `localStore.getAggregatorConfig()` and `localStore.setAggregatorConfig()`, auto-saves credential edits with 300ms debounce plus blur and unmount flushes, isolates provider toggles, subscribes to `chrome.storage.onChanged` (with optional `reloadTrigger` fallback prop), requests on-demand host permissions via `chrome.permissions.request`, and stores secrets stripped from JSON backups.
- `JsonBackupPanel.tsx:JsonBackupPanel` — card component for exporting a non-secret JSON backup file (including attached resume/cover letter files and Job Discovery settings) and importing/validating a backup JSON file with a structured restore preview inside `ConfirmDialog`, operation-specific busy states (`Exporting...`, `Validating...`, `Importing...`), and warning toasts when any referenced files were absent or skipped.
- `JsonBackupPanel.tsx:JsonBackupPanelProps` — props contract (`onImported`).
- `QuarantineRecovery.tsx:STORAGE_KEY_LABELS`, `downloadQuarantineBackup` — display labels for storage keys and helper to download a quarantined JSON snapshot via `localStore.exportQuarantineJson` (stripping API keys for `settings` and `aggregatorConfig` / `Job Discovery Config`).
- `QuarantineRecovery.tsx:QuarantineBanner`, `QuarantineBannerProps`, `QuarantineRecoverySection`, `QuarantineRecoverySectionProps` — alert banner and settings recovery section for inspecting, downloading, and confirmation-gated permanent removal of quarantined storage snapshots with session download tracking and row busy states (`Downloading...`, `Removing...`).

## Invariants
- Exported JSON backups exclude API keys (enforced by `exportBackupJson`), `downloadQuarantineBackup` (`localStore.exportQuarantineJson`) strips API keys for `settings` and `aggregatorConfig` (`Job Discovery Config`) quarantine backup downloads and announces `(API keys stripped)` in status and card copy, and Danger Zone / `ConfirmDialog` copy explicitly lists all wiped data areas and notes that JSON backups do not include API keys.
- Changing `theme` immediately applies the theme to the document via `applyDocumentTheme` in addition to persisting settings; all `SettingsView` settings mutations serialize through a ref-backed promise queue with optimistic updates and roll back to the last persisted snapshot on storage failure.
- Clearing all local data is gated behind `ConfirmDialog` (locked with `busy` / `"Clearing..."` and an in-flight ref guard until `localStore.clear()`, `blobVault.clear()`, `onDataReloaded()`, and quarantine refresh finish) and disables the `Clear All Data` trigger while active.
- Storage and vault mutations in `SettingsView` and `AggregatorKeysPanel` are wrapped in `try/catch` and surface failures as danger toasts (`variant="danger"`).
- Import errors from `importBackupJson` surface as danger toasts without invoking `onImported`.
- When `quarantines` is omitted, `SettingsView` loads and refreshes quarantined snapshots locally via `localStore.listQuarantines()`.
- `AggregatorKeysPanel` only enables Adzuna or JSearch after the corresponding on-demand `chrome.permissions.request` grant succeeds (when running in Chrome extension context), isolates provider toggle writes so toggling one provider never persists unvalidated drafts from the other, validates Adzuna country codes against `VALID_ADZUNA_COUNTRY_CODE_SET` (rendering invalid stored values as disabled `(invalid)` select options and normalizing invalid codes to `"us"` on persist and unmount flush), auto-saves trimmed credentials with 300ms debounce plus blur and unmount flushes, shows inline status badges (`Saving…`, `Save failed` danger badge, `Saved locally`, or missing-field hints), cancels pending debounced writes on external storage changes or clears, and provides show/hide password toggles and consistent primary setup doc links.

## Side Effects
- Writes `ExtensionSettings` via `localStore.setSettings` and mutates document theme attributes via `applyDocumentTheme`.
- `AggregatorKeysPanel` reads and writes `AggregatorConfig` via `localStore.getAggregatorConfig()` and `localStore.setAggregatorConfig()`, subscribes to `chrome.storage.onChanged` for `STORAGE_KEYS.aggregatorConfig` (with `reloadTrigger` fallback from `SettingsView`), and invokes `chrome.permissions.request` on demand for Adzuna (`https://api.adzuna.com/*`) and JSearch (`https://jsearch.p.rapidapi.com/*`) origins when enabling those sources.
- Reads quarantined snapshots via `localStore.listQuarantines()` on mount and after quarantine changes or clear-all when controlled `quarantines` / `onQuarantinesChanged` props are not provided.
- Triggers browser file download via `triggerBlobDownload` (deferred `URL.revokeObjectURL`) on export and reads uploaded `.json` files via `importBackupJson`.
- Wipes `localStore.clear()` and `blobVault.clear()` on confirmed clear-all.

## Verification
```bash
bun test
bun run check:docs
```

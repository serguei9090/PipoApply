# Dashboard Entrypoint (`src/entrypoints/dashboard`)

## Overview

Full-page React application for `dashboard.html` that provides local workspace management across nine navigation sections: Profile, Resume Vault, Dictionary, History, Allowed Sites, AI Providers, Tab Queue, Job Aggregator (Phase 4 placeholder), and Backup & Settings.

## Interface

- `DashboardApp.tsx:DashboardApp` — Root dashboard component. Loads `profile`, `dictionary`, `history`, and `settings` from `localStore`, syncs active navigation section from `window.location.hash` (defaulting to `"profile"`), and renders the sidebar navigation shell plus the active feature view (`ProfileForm`, `ResumeVaultView`, `DictionaryView`, `HistoryView`, `AllowedSitesView`, `AiProvidersView`, `TabQueueView`, `SettingsView`, or `EmptyState`).
- `main.tsx` — Entrypoint script that imports `../../styles/tokens.css` and mounts `DashboardApp` into `#root` inside `React.StrictMode`.

## Invariants

- Initial section selection (`getInitialSectionFromHash`) only accepts known `NavSection` IDs defined in `NAV_ITEMS`; any unknown or empty hash falls back to `"profile"`.
- Feature views are not rendered until all four local stores (`profile`, `dictionary`, `history`, `settings`) have resolved; until then, a loading message is displayed.
- Theme state is kept synchronized with `settings.theme` via `applyDocumentTheme` on every store reload.

## Side Effects

- Reads `profile`, `dictionary`, `history`, and `settings` from `localStore` on mount and whenever `chrome.storage.onChanged` fires.
- Registers and cleans up a `chrome.storage.onChanged` listener.
- Mutates document theme attributes via `applyDocumentTheme`.
- Mounts a React root into `#root` in `main.tsx`.

## Verification

```powershell
bun test
```

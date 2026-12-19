# Dashboard Entrypoint (`src/entrypoints/dashboard`)

## Overview

Full-page React application for `dashboard.html` that provides local workspace management across ten active navigation sections: Setup Wizard, Profile, Resume Vault, Dictionary, History, Allowed Sites, AI Providers, Job Discovery, Tab Queue, and Backup & Settings.

## Interface

- `DashboardApp.tsx:DashboardApp` — Root dashboard component. Loads `profile`, `dictionary`, `history`, `settings`, and quarantine snapshots from `localStore`, syncs active navigation section from `window.location.hash` (defaulting to `"profile"`), guards unsaved profile navigation via a confirmation `Modal` wired to `ProfileForm`'s `ProfileFormHandle` ref and `onDirtyChange` callback, routes same-tab `ProfileStrengthCard` profile checklist clicks to `ProfileFormHandle.focusSection(sectionId)`, wires `ProfileForm`'s `onImportResume` action to `"vault"`, and renders the sidebar navigation shell, `QuarantineBanner`, and active feature view (`OnboardingWizard`, `ProfileStrengthCard` + `ProfileForm`, `ResumeVaultView`, `DictionaryView`, `HistoryView`, `AllowedSitesView`, `AiProvidersView`, `JobDiscoveryView`, `TabQueueView`, or `SettingsView`).
- `main.tsx` — Entrypoint script that imports `../../styles/tokens.css` and mounts `DashboardApp` into `#root` inside `React.StrictMode`.

## Invariants

- Initial section selection (`getInitialSectionFromHash`) only accepts known `NavSection` IDs defined in `NAV_ITEMS`; any unknown or empty hash falls back to `"profile"`.
- Feature views are not rendered until all four local stores (`profile`, `dictionary`, `history`, `settings`) have resolved; until then, a loading message is displayed.
- `chrome.storage.onChanged` ignores non-local areas (`areaName !== "local"`) and reloads only the specific store keys present in `changes` (`STORAGE_KEYS.profile`, `STORAGE_KEYS.dictionary`, `STORAGE_KEYS.history`, `STORAGE_KEYS.settings`, and `QUARANTINE_KEY_PREFIX` keys). Settings reloads are guarded by a monotonic sequence counter so out-of-order `localStore.getSettings()` resolutions cannot overwrite newer state.
- Theme state is synchronized via `applyDocumentTheme` on initial load (`loadAll`) and only when `STORAGE_KEYS.settings` changes in `chrome.storage.onChanged`, and live OS theme changes are tracked via `subscribeToSystemTheme` whenever `settings.theme === "system"`.
- Switching away from `"profile"` while `isProfileDirty` is `true` (reported by `ProfileForm`'s `onDirtyChange`) is intercepted with an unsaved-profile confirmation modal offering `Stay on Profile`, `Discard & Switch`, and `Save & Switch` (which invokes `ProfileFormHandle.save()` and completes navigation only if saving succeeds).

## Side Effects

- Reads `profile`, `dictionary`, `history`, `settings`, and quarantine snapshots from `localStore` on mount (`loadAll`), and performs key-filtered reloads for changed `areaName === "local"` keys when `chrome.storage.onChanged` fires.
- Registers and cleans up `chrome.storage.onChanged` and `window` `hashchange` listeners.
- Mutates document theme attributes via `applyDocumentTheme` on initial load and `STORAGE_KEYS.settings` updates.
- Mounts a React root into `#root` in `main.tsx`.

## Verification

```powershell
bun test
```

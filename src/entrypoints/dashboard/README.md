# Dashboard Entrypoint (`src/entrypoints/dashboard`)

## Overview

Full-page React application for `dashboard.html` that provides local workspace management across ten active navigation sections: Setup Wizard, Profile, Resume Vault, Dictionary, History, Allowed Sites, AI Providers, Job Discovery, Tab Queue, and Backup & Settings.

## Interface

- `DashboardApp.tsx:DashboardApp` — Root dashboard component. Loads `profile`, `dictionary`, `history`, `settings`, and quarantine snapshots from `localStore` (with error recovery UI and retry on failure), instantiates `useDashboardTriageStore` above `renderContent` to preserve Job Discovery and History triage state plus hydrated aggregator/queue data across section switches while keeping inactive sections unmounted, bidirectionally syncs active navigation section with `window.location.hash` (auto-routing bare `dashboard.html` loads to `"onboarding"` when `profile.onboardingCompleted === false`, otherwise defaulting to `"profile"`), guards unsaved profile navigation for both sidebar clicks and `hashchange` events via a confirmation `Modal` wired to `ProfileForm`'s `ProfileFormHandle` ref and `onDirtyChange` callback, routes same-tab `ProfileStrengthCard` profile checklist clicks and `OnboardingWizard` Step 3 `onComplete(..., "profile", sectionId)` exits to `ProfileFormHandle.focusSection(sectionId)`, wires `ProfileForm`'s `onImportResume` action to `"vault"`, passes `onNavigate={handleSelectSection}` to `JobDiscoveryView` (alongside `onProfileChange={setProfile}`) and `SettingsView`, and renders the sidebar navigation shell (moving `Setup Wizard` into a separated footer utility link once `onboardingCompleted` is `true`), `QuarantineBanner`, and active feature view (`OnboardingWizard`, `ProfileStrengthCard` + `ProfileForm`, `ResumeVaultView`, `DictionaryView`, `HistoryView`, `AllowedSitesView`, `AiProvidersView`, `JobDiscoveryView`, `TabQueueView`, or `SettingsView`).
- `dashboardTriageStore.ts:DASHBOARD_TRIAGE_STORAGE_KEY`, `dashboardTriageStore.ts:PersistedDashboardTriageFilters`, `dashboardTriageStore.ts:UseDashboardTriageStoreOptions`, `dashboardTriageStore.ts:DashboardTriageStore`, `dashboardTriageStore.ts:readPersistedDashboardTriageFilters`, `dashboardTriageStore.ts:writePersistedDashboardTriageFilters`, `dashboardTriageStore.ts:useDashboardTriageStore` — Dashboard-scoped triage state store that retains Job Discovery filters, pagination, selection, batch checkboxes, and hydrated `aggregatorConfig`/`aggregatorCache`/`queueState`/`hasLoaded` state (skipping return-visit skeletons and rescoring on active resume variant changes) alongside History `query`, `statusFilter`, and `selectedEntryId` across section switches, with safe `window.sessionStorage` persistence for serializable filter fields that falls back silently to in-memory React state.
- `main.tsx` — Entrypoint script that imports `../../styles/tokens.css` and mounts `DashboardApp` into `#root` inside `React.StrictMode`.

## Invariants

- Initial section selection (`getInitialSectionFromHash`) only accepts known `NavSection` IDs defined in `NAV_ITEMS`; any unknown or empty hash falls back to `"profile"`, and bare `dashboard.html` loads (empty hash) automatically route to `"onboarding"` (via `history.replaceState`) once `profile` resolves with `onboardingCompleted === false`.
- All user-initiated section switches (clean sidebar clicks, `Discard & Switch`, `Save & Switch`, and `OnboardingWizard` `onComplete`) synchronize `window.location.hash` to `#<section>` without hash-write feedback loops.
- Feature views are not rendered until all four local stores (`profile`, `dictionary`, `history`, `settings`) have resolved; during initial hydration, section-matched `role="status"` loading skeletons render for the active section, and if `loadAll` rejects, an accessible `role="alert"` error card with a `Retry` button replaces the loading skeleton until storage reloads cleanly.
- `chrome.storage.onChanged` ignores non-local areas (`areaName !== "local"`) and reloads only the specific store keys present in `changes` (`STORAGE_KEYS.profile`, `STORAGE_KEYS.dictionary`, `STORAGE_KEYS.history`, `STORAGE_KEYS.settings`, and `QUARANTINE_KEY_PREFIX` keys). Settings reloads are guarded by a monotonic sequence counter so out-of-order `localStore.getSettings()` resolutions cannot overwrite newer state.
- Theme state is synchronized via `applyDocumentTheme` on initial load (`loadAll`) and only when `STORAGE_KEYS.settings` changes in `chrome.storage.onChanged`, and live OS theme changes are tracked via `subscribeToSystemTheme` whenever `settings.theme === "system"`.
- Switching away from `"profile"` while `isProfileDirty` is `true` (reported by `ProfileForm`'s `onDirtyChange`) or from `"history"` while `isHistoryDirty` is `true` (reported by `HistoryView`'s `onDirtyChange`) is intercepted for both sidebar clicks and `hashchange` events (restoring `#profile` or `#history` via `history.replaceState` until confirmed) with a section-specific unsaved-changes confirmation modal offering `Stay on Profile` / `Stay on History`, `Discard & Switch`, and `Save & Switch` (which invokes `ProfileFormHandle.save()` or `HistoryViewHandle.save()` and completes navigation only if saving succeeds).
- `Setup Wizard` stays at the top of `<nav aria-label="Dashboard sections">` while `profile?.onboardingCompleted` is falsy, and remains inside the single `<nav aria-label="Dashboard sections">` landmark pinned near the bottom with a top divider on desktop (and inline in the horizontally scrollable strip with subtle edge fade cues on narrow viewports) once `profile.onboardingCompleted === true`. The desktop `<nav>` scrolls vertically (`md:min-h-0 md:overflow-y-auto`) so all 10 items stay reachable on short viewports.

## Side Effects

- Reads `profile`, `dictionary`, `history`, `settings`, and quarantine snapshots from `localStore` on mount (`loadAll`) and on retry, and performs key-filtered reloads for changed `areaName === "local"` keys when `chrome.storage.onChanged` fires.
- Registers and cleans up `chrome.storage.onChanged` and `window` `hashchange` listeners, and updates `window.location.hash` / `window.history.replaceState` during section navigation, dirty-guard restoration, and initial onboarding routing.
- Mutates document theme attributes via `applyDocumentTheme` on initial load and `STORAGE_KEYS.settings` updates.
- Mounts a React root into `#root` in `main.tsx`.

## Verification

```powershell
bun test
```

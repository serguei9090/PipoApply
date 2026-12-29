# `src/core/navigation`

## Overview

Shared, allowlist-sanitized Dashboard URL routing and single-tab handoff helpers used by the Side Panel, background service worker, Dashboard entrypoint, and Profile form to reuse an existing `dashboard.html` tab and carry optional profile-section focus targets (`#profile?focus=<sectionId>`).

See also [../README.md](../README.md), [../../entrypoints/README.md](../../entrypoints/README.md), [../../entrypoints/dashboard/README.md](../../entrypoints/dashboard/README.md), and [../../entrypoints/sidepanel/README.md](../../entrypoints/sidepanel/README.md).

## Interface

Barrel re-exports in `index.ts` from `dashboardHandoff.ts`:

- `dashboardHandoff.ts:DASHBOARD_NAV_SECTIONS` / `dashboardHandoff.ts:DashboardNavSection` — Canonical allowlist of the ten Dashboard navigation sections (`onboarding`, `profile`, `vault`, `dictionary`, `history`, `permissions`, `ai`, `discovery`, `queue`, `settings`).
- `dashboardHandoff.ts:PROFILE_FOCUS_SECTION_IDS` / `dashboardHandoff.ts:ProfileFocusSectionId` — Canonical allowlist of the four focusable `ProfileForm` section card IDs (`contact`, `workAuthorization`, `linksDefaults`, `experienceEducation`).
- `dashboardHandoff.ts:ParsedDashboardHash` — Result shape returned by `parseDashboardHash` (`section`, `focusSectionId`, `isEmpty`).
- `dashboardHandoff.ts:OpenOrFocusDashboardOptions`, `dashboardHandoff.ts:OpenOrFocusDashboardResult`, `dashboardHandoff.ts:DashboardHandoffChromeApi` — Options, result, and injectable Chrome API contract for `openOrFocusDashboard`.
- `dashboardHandoff.ts:sanitizeDashboardSection` — Validates a candidate section string against `DASHBOARD_NAV_SECTIONS`, returning `null` for unknown values.
- `dashboardHandoff.ts:sanitizeProfileFocusSectionId` — Validates a candidate profile section ID against `PROFILE_FOCUS_SECTION_IDS`, returning `null` for non-card or unknown values (such as `"resume"`).
- `dashboardHandoff.ts:buildDashboardHash` / `dashboardHandoff.ts:buildDashboardUrl` — Builds a sanitized Dashboard hash (`#<section>` or `#profile?focus=<sectionId>`) and full extension URL.
- `dashboardHandoff.ts:parseDashboardHash` — Parses `window.location.hash` into a sanitized `DashboardNavSection`, optional `ProfileFocusSectionId` (only when `section === "profile"`), and `isEmpty` flag.
- `dashboardHandoff.ts:openOrFocusDashboard` — Queries open tabs matching `chrome.runtime.getURL("dashboard.html")*`, filters results strictly to `dashboard.html` URLs, updates and activates an existing Dashboard tab plus focuses its window via `chrome.windows.update`, and safely falls back to `chrome.tabs.create` when no tab exists or when tab update / window focus fails.

## Invariants

- Both `section` and `sectionId` are strictly validated against `DASHBOARD_NAV_SECTIONS` and `PROFILE_FOCUS_SECTION_IDS` before building URLs or returning parsed targets.
- `focus` query parameters are encoded and parsed only for the `"profile"` section.
- Tab matching checks `tab.url ?? tab.pendingUrl` against the exact `dashboard.html` base URL (followed by end-of-string, `#`, or `?`) so mock or broad `chrome.tabs.query` responses never hijack unrelated tabs.
- `openOrFocusDashboard` requires no additional Chrome permissions beyond existing `chrome.tabs` and `chrome.windows` capabilities, and degrades cleanly to `chrome.tabs.create` if focusing the window throws.

## Side Effects

- `dashboardHandoff.ts:openOrFocusDashboard` calls `chrome.runtime.getURL`, `chrome.tabs.query`, `chrome.tabs.update`, `chrome.windows.update`, and `chrome.tabs.create` via the global `chrome` object or injected `deps`.
- All sanitization, URL building, and hash parsing helpers are pure and side-effect-free.

## Verification

```bash
bun test tests/unit/dashboardHandoff.test.tsx
```

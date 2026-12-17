# Onboarding Feature Components (`src/features/onboarding/components`)

## Overview

React components implementing PipoApply's 3-step local-first candidate setup wizard and Profile Strength readiness summary card.

See also [../README.md](../README.md) and [../../../core/profile/README.md](../../../core/profile/README.md).

## Interface

- `OnboardingWizard.tsx:OnboardingWizard` — guided 3-step onboarding flow:
  1. **Step 1 (Import Resume):** Offline PDF or Markdown upload via `ResumeUploadDropzone` and `importResumeFile` / `mergeResumeIntoProfile` (with optional AI enhancement when a provider is configured), or skip to manual entry.
  2. **Step 2 (Confirm Details):** Contact info, required `NullableBooleanField` work authorization (`authorizedInUS`, `requiresSponsorship`), and optional application defaults, gated by `canFillPage`.
  3. **Step 3 (Ready to Apply):** Embeds `ProfileStrengthCard` and finalizes onboarding (`onboardingCompleted: true`).
- `OnboardingWizard.tsx:OnboardingWizardProps` — props contract (`profile`, `settings`, `onProfileChange`, `onComplete`).
- `ProfileStrengthCard.tsx:ProfileStrengthCard` — renders the weighted Profile Strength score, progress bar, core-readiness pause banner when `canFillPage` is `false`, per-section checklist with `onNavigate` links, and a compact-mode "Finish Setup Wizard" CTA.
- `ProfileStrengthCard.tsx:ProfileStrengthCardProps` — props contract (`profile`, `compact`, `onNavigate`, `strengthOverride`).

## Invariants

- `OnboardingWizard` computes readiness via `calculateProfileStrength(draft)` and blocks progression from Step 2 to Step 3 whenever `strength.canFillPage` is `false`, surfacing `strength.missingCoreReasons` in an alert banner.
- Editing `firstName` or `lastName` keeps `personal.fullName` synchronized on the local draft.
- `OnboardingWizard` persists profile updates through `localStore.setProfile` on resume import, Step 2 continuation, and final completion (`onboardingCompleted: true`).
- `ProfileStrengthCard` uses `strengthOverride` when supplied and otherwise computes `calculateProfileStrength(profile)` without mutating state.

## Side Effects

- Persists `CandidateProfile` snapshots to `chrome.storage.local` via `localStore.setProfile`.
- Imports resume files into the Resume Vault via `importResumeFile` (writing PDF blobs to `blobVault` and optionally sending `PARSE_RESUME_AI` when `enhanceWithAi` is toggled on).

## Verification

```bash
bun test
```

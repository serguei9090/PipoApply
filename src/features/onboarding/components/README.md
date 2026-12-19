# Onboarding Components (`src/features/onboarding/components`)

## Overview

React components implementing the 3-step first-run onboarding wizard and the Profile Strength readiness card shared across the Dashboard and Side Panel.

## Interface

- `OnboardingWizard.tsx:OnboardingWizardProps` — Props interface (`profile`, optional `settings`, `onProfileChange`, `onComplete`).
- `OnboardingWizard.tsx:OnboardingWizard` — 3-step guided setup wizard:
  1. Offline PDF/Markdown resume upload via `../../vault/components/ResumeUploadDropzone.tsx` and `../../vault/utils/resumeImport.ts` (`importResumeFile`, `mergeResumeIntoProfile`).
  2. Contact details and required legal work-authorization confirmation (`NullableBooleanField` for `authorizedInUS` and `requiresSponsorship`) plus optional application defaults.
  3. Profile Strength review (`ProfileStrengthCard`) and completion (`onboardingCompleted: true`).
- `ProfileStrengthCard.tsx:ProfileStrengthCardProps` — Props interface (`profile`, optional `compact`, optional `collapsible`, optional `defaultCollapsed`, optional `onDismiss`, `onNavigate`, optional `strengthOverride`).
- `ProfileStrengthCard.tsx:ProfileStrengthCard` — Displays the `0`–`100%` Profile Strength progress bar, core autofill readiness warning when `!strength.canFillPage`, per-section checklist with deep-link actions (`onNavigate`), a compact CTA button for Side Panel surfaces, and collapsible/dismissible single-line summary bar behavior when `compact` (or `collapsible`) and `strength.canFillPage` are true.

## Invariants

- Step 2 of `OnboardingWizard` blocks progression until `calculateProfileStrength(draft).canFillPage` is `true`, preventing silent autofill with unconfirmed contact or work-authorization answers.
- `ProfileStrengthCard` is a pure presentational view over `calculateProfileStrength(profile)` (or `strengthOverride`) and delegates navigation via `onNavigate`.

## Side Effects

- `OnboardingWizard.tsx`: Persists imported resumes and confirmed profile updates via `../../../core/storage` (`localStore.setProfile`) and invokes `onProfileChange` / `onComplete` callbacks.
- `ProfileStrengthCard.tsx`: None (pure React rendering and user-triggered `onNavigate` callback).

## Verification

```bash
bun test
```

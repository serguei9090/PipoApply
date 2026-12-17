# Onboarding Feature (`src/features/onboarding`)

## Overview

Domain feature module powering the guided 3-step first-run onboarding wizard and the reusable Profile Strength readiness card displayed across the Dashboard and Side Panel.

See also [./components/README.md](./components/README.md), [../../core/onboarding/README.md](../../core/onboarding/README.md), and [../../core/profile/README.md](../../core/profile/README.md).

## Interface

- `components/OnboardingWizard.tsx:OnboardingWizard` — 3-step local-first onboarding wizard (resume import, contact & work authorization confirmation, readiness summary).
- `components/OnboardingWizard.tsx:OnboardingWizardProps` — props interface for `OnboardingWizard`.
- `components/ProfileStrengthCard.tsx:ProfileStrengthCard` — profile completeness meter and core-readiness checklist with section navigation actions.
- `components/ProfileStrengthCard.tsx:ProfileStrengthCardProps` — props interface for `ProfileStrengthCard`.

## Invariants

- All imported resumes and confirmed candidate profile fields remain strictly local (`localStore` and IndexedDB `blobVault`).
- Advancing past Step 2 is gated by `calculateProfileStrength(draft).canFillPage` so contact info and legal work authorization are explicitly confirmed rather than guessed.
- Finishing onboarding sets `onboardingCompleted: true` and persists the updated `CandidateProfile` before invoking `onComplete`.

## Side Effects

- Persists `CandidateProfile` updates via `localStore.setProfile` and stores uploaded resume files via `importResumeFile` (IndexedDB `blobVault` and optional `PARSE_RESUME_AI` messaging when AI enhancement is enabled).

## Verification

```bash
bun test
```

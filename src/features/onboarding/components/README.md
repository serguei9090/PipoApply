# Onboarding Components (`src/features/onboarding/components`)

## Overview

React components implementing the 3-step first-run onboarding wizard and the Profile Strength readiness card shared across the Dashboard and Side Panel.

## Interface

- `OnboardingWizard.tsx:OnboardingWizardProps` — Props interface (`profile`, optional `settings`, `onProfileChange`, `onComplete`).
- `OnboardingWizard.tsx:OnboardingWizard` — 3-step guided setup wizard with step-navigation buttons marking the active step via `aria-current="step"`:
  1. Offline PDF, DOCX, and Markdown resume upload (`SUPPORTED_RESUME_FORMATS_TEXT`) via `../../vault/components/ResumeUploadDropzone.tsx` and `../../vault/utils/resumeImport.ts` (`importResumeFile`, `mergeResumeIntoProfile`); when the profile is already populated and changes are detected, saves the variant first and gates merges through a prompt and `ProfileDiffView`.
  2. Contact details (with inline per-field `fieldErrors` validation for `firstName`, `lastName`, `email`, and `country`) and conditional US legal work-authorization confirmation (`NullableBooleanField` for `authorizedInUS` and `requiresSponsorship`, required for US or empty country and optional with a skip notice for non-US countries) plus optional application defaults.
  3. Profile Strength review (`ProfileStrengthCard`) and completion (`onboardingCompleted: true`).
- `ProfileStrengthCard.tsx:ProfileStrengthCardProps` — Props interface (`profile`, optional `compact`, optional `collapsible`, optional `defaultCollapsed`, optional `onDismiss`, `onNavigate`, optional `strengthOverride`).
- `ProfileStrengthCard.tsx:ProfileStrengthCard` — Displays the `0`–`100%` Profile Strength score via the shared `ProgressBar` component, core autofill readiness warning when `!strength.canFillPage`, per-section checklist with deep-link actions (`onNavigate(section, sectionId)`), muted optional rows without action buttons for non-applicable sections (such as US Work Authorization for non-US countries with unset US fields), a compact CTA button for Side Panel surfaces, and collapsible/dismissible single-line summary bar behavior when `compact` (or `collapsible`) and `strength.canFillPage` are true.

## Invariants

- Step 1 of `OnboardingWizard` never silently overwrites a populated Master Profile on resume upload; detected changes are gated through `ProfileDiffView` after saving the uploaded variant.
- Step 2 of `OnboardingWizard` validates required contact fields inline via `fieldErrors` and blocks progression until `calculateProfileStrength(draft).canFillPage` is `true`, preventing silent autofill with unconfirmed contact or work-authorization answers.
- `ProfileStrengthCard` is a pure presentational view over `calculateProfileStrength(profile)` (or `strengthOverride`) and delegates navigation via `onNavigate`.

## Side Effects

- `OnboardingWizard.tsx`: Persists imported resumes and confirmed profile updates via `../../../core/storage` (`localStore.setProfile`) and invokes `onProfileChange` / `onComplete` callbacks.
- `ProfileStrengthCard.tsx`: None (pure React rendering and user-triggered `onNavigate` callback).

## Verification

```bash
bun test
```

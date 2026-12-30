# Onboarding Components (`src/features/onboarding/components`)

## Overview

React components implementing the 3-step first-run onboarding wizard and the Profile Strength readiness card shared across the Dashboard and Side Panel.

## Interface

- `OnboardingWizard.tsx:OnboardingWizardProps` — Props interface (`profile`, optional `settings`, `onProfileChange`, `onComplete(next, targetSection?, sectionId?)`).
- `OnboardingWizard.tsx:OnboardingWizard` — 3-step guided setup wizard with step-navigation buttons marking the active step via `aria-current="step"`, unlocking Step 3 whenever `calculateProfileStrength(draft).canFillPage` is `true` (persisting unsaved Step 2 edits before entering Step 3), and clearing validation state on step transitions, resume uploads, and profile diff applications:
  1. Offline PDF, DOCX, and Markdown resume upload (`SUPPORTED_RESUME_FORMATS_TEXT`) via `../../vault/components/ResumeUploadDropzone.tsx` and `../../vault/utils/resumeImport.ts` (`importResumeFile`, `mergeResumeIntoProfile`) with a single state-aware advance CTA (secondary `"Enter details manually"` before import, primary `"Continue to Review"` after import); when the profile is already populated and changes are detected, saves the variant first, delegates profile diff prompting to `../../vault/hooks/useResumeProfileDiffFlow.ts:useResumeProfileDiffFlow` (reading `saving`, `applyError`, and `clearApplyError`), and renders `../../vault/components/ProfileDiffPromptModal.tsx:ProfileDiffPromptModal` before `ProfileDiffView` (passing `saving={savingProfileDiff}`, `error={profileDiffError}`, and `onDismissError={clearProfileDiffError}`).
  2. `<form noValidate>` wrapping contact details (inline per-field validation for trimmed `firstName`, `lastName`, `email` including email format, `country`, and optional `linkedinUrl` `type="url"` validated via `validateProfileUrl` on submit and `onBlur`) and conditional US legal work-authorization confirmation (`NullableBooleanField` with inline `error` messages for `authorizedInUS` and `requiresSponsorship`, required for US or empty country and optional with a skip notice for non-US countries), scrolling smoothly (respecting `prefers-reduced-motion`) and focusing the first invalid control (including `linkedinUrlInputRef` for invalid `linkedinUrl`, falling back to the top `role="alert"` banner) on validation failure, plus optional application defaults.
  3. Profile Strength review (`ProfileStrengthCard`) forwarding `(section, sectionId)` on completion (`onboardingCompleted: true`) so `DashboardApp` can deep-link directly to optional `ProfileForm` sections.
- `ProfileStrengthCard.tsx:ProfileStrengthCardProps` — Props interface (`profile`, optional `compact`, optional `onDismiss`, `onNavigate`, optional `strengthOverride`).
- `ProfileStrengthCard.tsx:ProfileStrengthCard` — Displays the `0`–`100%` Profile Strength score via the shared `ProgressBar` component, core autofill readiness warning when `!strength.canFillPage`, per-section checklist with `aria-hidden="true"` status icons, `sr-only` `", Completed"` status text on completed items, and deep-link actions (`onNavigate(section, sectionId)`), muted optional rows without action buttons for non-applicable sections (such as US Work Authorization for non-US countries with unset US fields), a compact CTA button for Side Panel surfaces, and collapsible/dismissible single-line summary bar behavior when `compact` and `strength.canFillPage` are true.

## Invariants

- Step 1 of `OnboardingWizard` never silently overwrites a populated Master Profile on resume upload; after saving the uploaded variant, detected changes delegate profile diff prompting to `../../vault/hooks/useResumeProfileDiffFlow.ts:useResumeProfileDiffFlow` (reading `saving`, `applyError`, and `clearApplyError`) and render `../../vault/components/ProfileDiffPromptModal.tsx:ProfileDiffPromptModal` before `ProfileDiffView`, wiring `saving={savingProfileDiff}`, `error={profileDiffError}`, and `onDismissError={clearProfileDiffError}` for inline busy and error feedback.
- Step 2 of `OnboardingWizard` validates required contact fields and optional `linkedinUrl` (via `validateProfileUrl` on submit and `onBlur`) inline via `fieldErrors` and blocks progression until `calculateProfileStrength(draft).canFillPage` is `true` and all inline field errors are resolved, preventing silent autofill with unconfirmed contact or work-authorization answers.
- Save failures across `handleContinueFromStep2`, `handleJumpToStep`, and `handleFinish` map `ZodError` issues for `personal.linkedinUrl` and `personal.email` back into `fieldErrors` via `mapZodErrorToStep2FieldErrors` (focusing the first invalid Step 2 control on `handleContinueFromStep2`) and surface structured `ZodError`, storage-quota, and generic error messages via `formatProfileSaveError`.
- `ProfileStrengthCard` is a pure presentational view over `calculateProfileStrength(profile)` (or `strengthOverride`) and delegates navigation via `onNavigate`.

## Side Effects

- `OnboardingWizard.tsx`: Persists imported resumes and confirmed profile updates via `../../../core/storage` (`localStore.setProfile`) and invokes `onProfileChange` / `onComplete` callbacks.
- `ProfileStrengthCard.tsx`: None (pure React rendering and user-triggered `onNavigate` callback).

## Verification

```bash
bun test
```

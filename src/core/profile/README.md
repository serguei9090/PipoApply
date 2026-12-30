# `src/core/profile`

## Overview

Pure domain calculations for candidate profile readiness and completeness. Evaluates a `CandidateProfile` against required core autofill prerequisites (contact details and legal work authorization) and optional enhancement sections (resume, experience/education, and links/defaults).

## Interface

- `profileStrength.ts:ProfileStrengthSectionId` — Union of the 5 evaluated section IDs (`"contact"`, `"resume"`, `"workAuthorization"`, `"experienceEducation"`, `"linksDefaults"`).
- `profileStrength.ts:ProfileStrengthTargetSection` — Dashboard navigation target union (`"onboarding"`, `"profile"`, `"vault"`).
- `profileStrength.ts:ProfileStrengthSection` — Per-section breakdown (`id`, `label`, `weight`, `applicable`, `complete`, `requiredForFill`, `missingItems`, `targetSection`, `actionLabel`).
- `profileStrength.ts:ProfileStrengthResult` — Aggregated score (`0`–`100`), `completedCount`, `totalCount` (counted across applicable sections only), `canFillPage`, `missingCoreReasons`, and `sections`.
- `profileStrength.ts:isUsCountry(country)` — Normalizes and recognizes common US country strings (`"United States"`, `"United States of America"`, `"US"`, `"USA"`, `"U.S."`, `"U.S.A."`).
- `profileStrength.ts:isNonUsCountry(country)` — Returns `true` when `country` is non-empty and not recognized by `isUsCountry`.
- `profileStrength.ts:calculateProfileStrength(profile)` — Deterministic scorer returning a `ProfileStrengthResult` for the given `CandidateProfile`.
- `fillReadiness.ts:PROFILE_INCOMPLETE_NOTICE` — Canonical user-facing status notice shown when `canFillPage` is `false`.
- `fillReadiness.ts:GateReadinessInput`, `fillReadiness.ts:GateReadiness`, `fillReadiness.ts:FillReadinessInput`, `fillReadiness.ts:FillReadiness` — Interfaces for unified page-gate and profile-readiness evaluation.
- `fillReadiness.ts:getGateReadiness(input)` — Resolves `effectiveSeverity`, `isBlockedByGate`, canonical `gateLabel` (`"Sign-In Required"`, `"CAPTCHA Verification Required"`, `"Verification & Sign-In Required"`, or `"Passive Security Check Detected"`), concise `overlayNotice`, screen-reader `liveAnnouncement`, and `sidePanelPausedHelper` copy.
- `fillReadiness.ts:evaluateFillReadiness(input)` — Combines `getGateReadiness` with `calculateProfileStrength(profile).canFillPage` to compute `canFillProfile`, `canFill`, and `profileBlockedReason`.
- `profileSaveErrors.ts:toFriendlyZodIssueMessage(path, issue)` — Converts a single `ZodError` issue into plain-language inline field copy, preserving non-whitespace custom messages and falling back to email, URL, or generic field messages.
- `profileSaveErrors.ts:mapZodErrorToProfileFieldErrors(error)` — Maps `ZodError` issues to dot-joined field-path error strings, skipping empty paths and preserving first-issue precedence when multiple issues target the same path.
- `profileSaveErrors.ts:formatProfileSaveError(error)` — Formats profile persistence failures (`ZodError`, storage quota errors, and generic errors) into safe user-facing toast copy shared by `ProfileForm` and `OnboardingWizard`.

## Invariants

- Section weights sum to `100`: US profiles, empty-country profiles, and non-US profiles with at least one explicitly set US work authorization field use the 5-section scale (`contact: 25`, `workAuthorization: 25`, `resume: 20`, `experienceEducation: 15`, `linksDefaults: 15`); non-US profiles with both `authorizedInUS` and `requiresSponsorship` set to `null` mark `workAuthorization` as `applicable: false` (`weight: 0`, `missingItems: []`) and redistribute weights across the 4 applicable sections (`contact: 35`, `resume: 25`, `experienceEducation: 20`, `linksDefaults: 20`), with `completedCount` and `totalCount` counting applicable sections only.
- `canFillPage` requires `contact` to be complete for all profiles and additionally requires `workAuthorization` (`authorizedInUS` and `requiresSponsorship`) only when `personal.country` is empty or a US country (`isUsCountry`); for non-US countries, `workAuthorization.requiredForFill` is `false` so international applicants are not blocked on US-specific questions. PipoApply never guesses `country`, `authorizedInUS`, or `requiresSponsorship`.
- `getGateReadiness` and `evaluateFillReadiness` serve as the single source of truth for gate labels and profile readiness across Side Panel, Floating Overlay, content script, and background command handlers.
- `formatProfileSaveError`, `toFriendlyZodIssueMessage`, and `mapZodErrorToProfileFieldErrors` serve as the single source of truth for profile save error formatting and Zod field-error mapping across `ProfileForm` and `OnboardingWizard`.
- Completely pure and synchronous with zero storage, DOM, or Chrome API dependencies.

## Side Effects

- None. `profileStrength.ts` performs read-only calculations over the supplied `CandidateProfile`.

## Verification

```bash
bun test
```

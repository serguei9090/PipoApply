# `src/core/profile`

## Overview

Pure domain calculations for candidate profile readiness and completeness. Evaluates a `CandidateProfile` against required core autofill prerequisites (contact details and legal work authorization) and optional enhancement sections (resume, experience/education, and links/defaults).

## Interface

- `profileStrength.ts:ProfileStrengthSectionId` — Union of the 5 evaluated section IDs (`"contact"`, `"resume"`, `"workAuthorization"`, `"experienceEducation"`, `"linksDefaults"`).
- `profileStrength.ts:ProfileStrengthTargetSection` — Dashboard navigation target union (`"onboarding"`, `"profile"`, `"vault"`).
- `profileStrength.ts:ProfileStrengthSection` — Per-section breakdown (`id`, `label`, `weight`, `complete`, `requiredForFill`, `missingItems`, `targetSection`, `actionLabel`).
- `profileStrength.ts:ProfileStrengthResult` — Aggregated score (`0`–`100`), `completedCount`, `totalCount`, `canFillPage`, `missingCoreReasons`, and `sections`.
- `profileStrength.ts:calculateProfileStrength(profile)` — Deterministic scorer returning a `ProfileStrengthResult` for the given `CandidateProfile`.
- `fillReadiness.ts:PROFILE_INCOMPLETE_NOTICE` — Canonical user-facing status notice shown when `canFillPage` is `false`.
- `fillReadiness.ts:GateReadinessInput`, `fillReadiness.ts:GateReadiness`, `fillReadiness.ts:FillReadinessInput`, `fillReadiness.ts:FillReadiness` — Interfaces for unified page-gate and profile-readiness evaluation.
- `fillReadiness.ts:getGateReadiness(input)` — Resolves `effectiveSeverity`, `isBlockedByGate`, canonical `gateLabel` (`"Sign-In Required"`, `"CAPTCHA Verification Required"`, `"Verification & Sign-In Required"`, or `"Passive Security Check Detected"`), concise `overlayNotice`, screen-reader `liveAnnouncement`, and `sidePanelPausedHelper` copy.
- `fillReadiness.ts:evaluateFillReadiness(input)` — Combines `getGateReadiness` with `calculateProfileStrength(profile).canFillPage` to compute `canFillProfile`, `canFill`, and `profileBlockedReason`.

## Invariants

- Section weights sum to `100` (`contact: 25`, `workAuthorization: 25`, `resume: 20`, `experienceEducation: 15`, `linksDefaults: 15`).
- `canFillPage` is `true` if and only if both required core sections (`contact` and `workAuthorization`) are complete; PipoApply never guesses `country`, `authorizedInUS`, or `requiresSponsorship`.
- `getGateReadiness` and `evaluateFillReadiness` serve as the single source of truth for gate labels and profile readiness across Side Panel, Floating Overlay, content script, and background command handlers.
- Completely pure and synchronous with zero storage, DOM, or Chrome API dependencies.

## Side Effects

- None. `profileStrength.ts` performs read-only calculations over the supplied `CandidateProfile`.

## Verification

```bash
bun test
```

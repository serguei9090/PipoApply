# `src/core/profile`

## Overview

Pure domain logic for computing candidate profile completeness ("Profile Strength") and the `canFillPage` autofill readiness gate used across the onboarding wizard, dashboard, and side panel.

See also [../README.md](../README.md), [../schema/README.md](../schema/README.md), and [../../features/onboarding/README.md](../../features/onboarding/README.md).

## Interface

- `profileStrength.ts:ProfileStrengthSectionId` — union of the 5 evaluated section IDs (`"contact" | "resume" | "workAuthorization" | "experienceEducation" | "linksDefaults"`).
- `profileStrength.ts:ProfileStrengthTargetSection` — navigation target union (`"onboarding" | "profile" | "vault"`).
- `profileStrength.ts:ProfileStrengthSection` — per-section evaluation result (`id`, `label`, `weight`, `complete`, `requiredForFill`, `missingItems`, `targetSection`, `actionLabel`).
- `profileStrength.ts:ProfileStrengthResult` — aggregate result (`score`, `completedCount`, `totalCount`, `canFillPage`, `missingCoreReasons`, `sections`).
- `profileStrength.ts:calculateProfileStrength` — pure function mapping a `CandidateProfile` to a `ProfileStrengthResult`.

## Invariants

- **Weighted 5-Section Scoring Model (total = 100):** Contact Info (`25`), Work Authorization (`25`), Resume PDF (`20`), Experience & Education (`15`), and Links & Defaults (`15`).
- **`canFillPage` Readiness Gate:** `canFillPage` is `true` if and only if both `contact` (non-empty name, email, and country) and `workAuthorization` (non-null `authorizedInUS` and `requiresSponsorship`) are complete; missing core requirements populate `missingCoreReasons`.
- **Context-Aware Action Targets:** Core sections (`contact`, `workAuthorization`) route to `"onboarding"` while `profile.onboardingCompleted` is `false` and to `"profile"` once onboarding is complete; `resume` always routes to `"vault"`.
- **Pure & Deterministic:** `calculateProfileStrength` never mutates the input `CandidateProfile` and produces identical output for identical input.

## Side Effects

None. Pure deterministic calculation with no storage, DOM, or browser API calls.

## Verification

```bash
bun test
```

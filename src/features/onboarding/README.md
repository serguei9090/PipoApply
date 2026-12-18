# Onboarding Feature (`src/features/onboarding`)

## Overview

First-run onboarding workflow and Profile Strength summary UI for PipoApply. Guides new users through offline resume import, core contact and work-authorization confirmation, and readiness review before their first autofill.

## Interface

- [components/README.md](./components/README.md) — React UI components for the 3-step onboarding wizard (`components/OnboardingWizard.tsx`) and the reusable Profile Strength readiness card (`components/ProfileStrengthCard.tsx`).

## Invariants

- Core autofill readiness is computed exclusively by `src/core/profile/profileStrength.ts` (`calculateProfileStrength`) so the wizard, Dashboard, and Side Panel share identical rules.
- All profile edits and resume imports remain 100% local in `chrome.storage.local` and IndexedDB unless the user explicitly enables AI enhancement with a configured provider.

## Side Effects

- Delegated to `./components/README.md` (`localStore.setProfile` persistence and resume vault import flows).

## Verification

```bash
bun test
```

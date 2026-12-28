# Vault Feature Hooks (`src/features/vault/hooks`)

## Overview
Shared React hooks coordinating resume-import Master Profile diff confirmation and persistence workflows across Resume Vault and Onboarding.

## Interface
- `useResumeProfileDiffFlow.ts:ProfileDiffAction` — union type (`"added" | "updated"`) describing whether a resume variant was added or updated.
- `useResumeProfileDiffFlow.ts:ProfileDiffStep` — union type (`"prompt" | "review"`) tracking the confirmation modal vs full-page diff review step.
- `useResumeProfileDiffFlow.ts:OpenProfileDiffPromptInput` — input payload for `openPrompt` (`variantName`, optional `action`, `profilePatch`, `diff`, optional caller `meta`).
- `useResumeProfileDiffFlow.ts:PendingProfileDiff` — active diff workflow state combining `variantName`, `action`, `profilePatch`, `diff`, `step`, and optional `meta`.
- `useResumeProfileDiffFlow.ts:UseResumeProfileDiffFlowOptions` — hook configuration (`profile` value or getter, `onProfileChange`, optional `onProfileApplied`, `onToast`, optional `formatAppliedToast`, optional `formatKeepCurrentToast`, optional `applyErrorFallback`).
- `useResumeProfileDiffFlow.ts:UseResumeProfileDiffFlowResult` — returned workflow state and handlers (`pendingDiff`, `saving`, `applyError`, `clearApplyError`, `openPrompt`, `startReview`, `handleApplyProfileDiff`, `handleKeepCurrentProfile`).
- `useResumeProfileDiffFlow.ts:useResumeProfileDiffFlow` — stateful hook managing the `prompt` -> `review` diff workflow, in-flight `saving` state with re-entry ref guard, persistent inline `applyError` state with `clearApplyError`, selective diff application via `applySelectedProfileDiff` inside a `try/catch` block, persistence via `localStore.setProfile`, and caller-customizable success/error toasts.

## Invariants
- `applySelectedProfileDiff` and profile resolution always execute inside the `try` block of `handleApplyProfileDiff` so synchronous or storage failures set `applyError` and surface via `onToast(..., "danger")` without unhandled rejections or clearing `pendingDiff`.
- Concurrent calls to `handleApplyProfileDiff` or `handleKeepCurrentProfile` while an apply write is in flight are ignored via an internal ref lock, and `applyError` is cleared on `openPrompt`, retry, `clearApplyError`, and `handleKeepCurrentProfile`.
- Calling `handleApplyProfileDiff`, `handleKeepCurrentProfile`, or `startReview` when `pendingDiff` is `null` is a safe no-op.

## Side Effects
- Persists updated `CandidateProfile` records via `localStore.setProfile` when `handleApplyProfileDiff` succeeds.
- Invokes caller callbacks (`onProfileApplied`, `onProfileChange`, `onToast`).

## Verification
```bash
bun test tests/unit/resumeProfileDiffFlow.test.tsx
```

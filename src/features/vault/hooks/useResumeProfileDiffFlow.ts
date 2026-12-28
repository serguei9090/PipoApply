import { useRef, useState } from "react";
import type { ToastVariant } from "../../../components/ui";
import type { CandidateProfile } from "../../../core/schema";
import { localStore } from "../../../core/storage";
import {
	type ProfileDiffResult,
	type ProfileDiffSelection,
	type ProfilePatch,
	applySelectedProfileDiff,
} from "../utils/profileDiff";

export type ProfileDiffAction = "added" | "updated";

export type ProfileDiffStep = "prompt" | "review";

export interface OpenProfileDiffPromptInput<TMeta = undefined> {
	variantName: string;
	action?: ProfileDiffAction;
	profilePatch: ProfilePatch;
	diff: ProfileDiffResult;
	meta?: TMeta;
}

export interface PendingProfileDiff<TMeta = undefined> {
	variantName: string;
	action: ProfileDiffAction;
	profilePatch: ProfilePatch;
	diff: ProfileDiffResult;
	step: ProfileDiffStep;
	meta?: TMeta;
}

export interface UseResumeProfileDiffFlowOptions<TMeta = undefined> {
	profile: CandidateProfile | (() => CandidateProfile);
	onProfileChange: (next: CandidateProfile) => void;
	onProfileApplied?: (updated: CandidateProfile, pending: PendingProfileDiff<TMeta>) => void;
	onToast: (toast: { message: string; variant: ToastVariant }) => void;
	formatAppliedToast?: (pending: PendingProfileDiff<TMeta>) => string;
	formatKeepCurrentToast?: (pending: PendingProfileDiff<TMeta>) => string;
	applyErrorFallback?: string;
}

export interface UseResumeProfileDiffFlowResult<TMeta = undefined> {
	pendingDiff: PendingProfileDiff<TMeta> | null;
	saving: boolean;
	applyError: string | null;
	clearApplyError: () => void;
	openPrompt: (input: OpenProfileDiffPromptInput<TMeta>) => void;
	startReview: () => void;
	handleApplyProfileDiff: (selection: ProfileDiffSelection) => Promise<void>;
	handleKeepCurrentProfile: () => void;
}

function getActionVerb(action: ProfileDiffAction): "Added" | "Updated" {
	return action === "updated" ? "Updated" : "Added";
}

function defaultFormatAppliedToast<TMeta>(pending: PendingProfileDiff<TMeta>): string {
	return `${getActionVerb(pending.action)} "${pending.variantName}" and applied selected profile updates.`;
}

function defaultFormatKeepCurrentToast<TMeta>(pending: PendingProfileDiff<TMeta>): string {
	return `${getActionVerb(pending.action)} "${pending.variantName}" in Resume Vault (Master Profile unchanged).`;
}

export function useResumeProfileDiffFlow<TMeta = undefined>({
	profile,
	onProfileChange,
	onProfileApplied,
	onToast,
	formatAppliedToast = defaultFormatAppliedToast,
	formatKeepCurrentToast = defaultFormatKeepCurrentToast,
	applyErrorFallback = "Failed to apply profile updates.",
}: UseResumeProfileDiffFlowOptions<TMeta>): UseResumeProfileDiffFlowResult<TMeta> {
	const [pendingDiff, setPendingDiff] = useState<PendingProfileDiff<TMeta> | null>(null);
	const [saving, setSaving] = useState(false);
	const [applyError, setApplyError] = useState<string | null>(null);
	const applyingRef = useRef(false);

	const clearApplyError = () => {
		setApplyError(null);
	};

	const openPrompt = (input: OpenProfileDiffPromptInput<TMeta>) => {
		setApplyError(null);
		setPendingDiff({
			variantName: input.variantName,
			action: input.action ?? "added",
			profilePatch: input.profilePatch,
			diff: input.diff,
			step: "prompt",
			meta: input.meta,
		});
	};

	const startReview = () => {
		setPendingDiff((prev) => (prev ? { ...prev, step: "review" } : null));
	};

	const handleApplyProfileDiff = async (selection: ProfileDiffSelection) => {
		if (!pendingDiff || applyingRef.current) return;
		const currentPending = pendingDiff;
		applyingRef.current = true;
		setSaving(true);
		setApplyError(null);
		try {
			const currentProfile = typeof profile === "function" ? profile() : profile;
			const updated = applySelectedProfileDiff(
				currentProfile,
				currentPending.profilePatch,
				selection,
			);
			await localStore.setProfile(updated);
			onProfileApplied?.(updated, currentPending);
			onProfileChange(updated);
			setPendingDiff(null);
			onToast({
				message: formatAppliedToast(currentPending),
				variant: "success",
			});
		} catch (err) {
			const message = err instanceof Error ? err.message : applyErrorFallback;
			setApplyError(message);
			onToast({
				message,
				variant: "danger",
			});
		} finally {
			applyingRef.current = false;
			setSaving(false);
		}
	};

	const handleKeepCurrentProfile = () => {
		if (!pendingDiff || applyingRef.current) return;
		const currentPending = pendingDiff;
		setApplyError(null);
		setPendingDiff(null);
		onToast({
			message: formatKeepCurrentToast(currentPending),
			variant: "success",
		});
	};

	return {
		pendingDiff,
		saving,
		applyError,
		clearApplyError,
		openPrompt,
		startReview,
		handleApplyProfileDiff,
		handleKeepCurrentProfile,
	};
}

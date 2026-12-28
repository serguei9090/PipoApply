import { PROFILE_INCOMPLETE_NOTICE, evaluateFillReadiness } from "../profile/fillReadiness";
import {
	type CandidateProfile,
	DEFAULT_AUTOFILL_CATEGORIES,
	type ExtensionSettings,
} from "../schema";

export type QueuePreflightBlockerKind = "profile_incomplete" | "no_active_categories";

export interface QueueStartPreflightInput {
	profile?: CandidateProfile | null;
	settings?: ExtensionSettings | null;
}

export interface QueueStartPreflightResult {
	canStart: boolean;
	blocker: QueuePreflightBlockerKind | null;
	message: string | null;
	actionLabel: string | null;
	targetSection: "profile" | "settings" | null;
}

export const QUEUE_NO_CATEGORIES_NOTICE =
	"Enable at least one autofill category in Settings before starting the queue.";

function formatMissingProfileSummary(missingCoreReasons: string[]): string {
	const cleaned = missingCoreReasons.map((reason) => reason.trim()).filter(Boolean);
	if (cleaned.length === 0) {
		return `Complete your profile before starting the queue — ${PROFILE_INCOMPLETE_NOTICE}`;
	}
	return `Complete your profile before starting the queue — ${cleaned.join("; ")}.`;
}

export function evaluateQueueStartPreflight(
	input: QueueStartPreflightInput,
): QueueStartPreflightResult {
	const readiness = evaluateFillReadiness({ profile: input.profile });
	if (!readiness.canFillProfile) {
		const missingReasons = readiness.profileStrength?.missingCoreReasons ?? [];
		return {
			canStart: false,
			blocker: "profile_incomplete",
			message: formatMissingProfileSummary(missingReasons),
			actionLabel: "Complete Profile",
			targetSection: "profile",
		};
	}

	const effectiveCategories = {
		...DEFAULT_AUTOFILL_CATEGORIES,
		...input.settings?.autofillCategories,
	};
	if (!Object.values(effectiveCategories).some(Boolean)) {
		return {
			canStart: false,
			blocker: "no_active_categories",
			message: QUEUE_NO_CATEGORIES_NOTICE,
			actionLabel: "Open Autofill Settings",
			targetSection: "settings",
		};
	}

	return {
		canStart: true,
		blocker: null,
		message: null,
		actionLabel: null,
		targetSection: null,
	};
}

import type { CandidateProfile, GateSeverity } from "../schema";
import { type ProfileStrengthResult, calculateProfileStrength } from "./profileStrength";

export const PROFILE_INCOMPLETE_NOTICE =
	"Complete contact details and work authorization in Setup before filling.";

export interface GateReadinessInput {
	hasCaptcha?: boolean;
	hasLoginWall?: boolean;
	gateSeverity?: GateSeverity;
}

export interface GateReadiness {
	hasCaptcha: boolean;
	hasLoginWall: boolean;
	effectiveSeverity: GateSeverity;
	isBlockedByGate: boolean;
	gateLabel: string | null;
}

export interface FillReadinessInput extends GateReadinessInput {
	profile?: CandidateProfile | null;
}

export interface FillReadiness extends GateReadiness {
	profileStrength: ProfileStrengthResult | null;
	canFillProfile: boolean;
	canFill: boolean;
	profileBlockedReason: string | null;
}

export function getGateReadiness(input: GateReadinessInput): GateReadiness {
	const hasCaptcha = Boolean(input.hasCaptcha);
	const hasLoginWall = Boolean(input.hasLoginWall);
	const effectiveSeverity: GateSeverity =
		hasCaptcha || hasLoginWall || input.gateSeverity === "blocking"
			? "blocking"
			: input.gateSeverity === "advisory"
				? "advisory"
				: "none";
	const isBlockedByGate = effectiveSeverity === "blocking";

	let gateLabel: string | null = null;
	if (isBlockedByGate) {
		if (hasCaptcha && hasLoginWall) {
			gateLabel = "Verification & Sign-In Required";
		} else if (hasCaptcha || !hasLoginWall) {
			gateLabel = "CAPTCHA Verification Required";
		} else {
			gateLabel = "Sign-In Required";
		}
	} else if (effectiveSeverity === "advisory") {
		gateLabel = "Passive Security Check Detected";
	}

	return {
		hasCaptcha,
		hasLoginWall,
		effectiveSeverity,
		isBlockedByGate,
		gateLabel,
	};
}

export function evaluateFillReadiness(input: FillReadinessInput): FillReadiness {
	const gate = getGateReadiness(input);
	const profileStrength = input.profile ? calculateProfileStrength(input.profile) : null;
	const canFillProfile = Boolean(profileStrength?.canFillPage);
	const profileBlockedReason = canFillProfile ? null : PROFILE_INCOMPLETE_NOTICE;

	return {
		...gate,
		profileStrength,
		canFillProfile,
		canFill: canFillProfile && !gate.isBlockedByGate,
		profileBlockedReason,
	};
}

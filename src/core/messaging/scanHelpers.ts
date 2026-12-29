import { getAttentionSummary } from "../engine/attention";
import type { GateSeverity } from "../schema";
import type { FillCompleteMessage } from "./protocol";

export const GENERIC_SCAN_TITLES: ReadonlySet<string> = new Set([
	"",
	"application",
	"job application",
	"apply",
	"careers",
	"jobs",
	"greenhouse",
	"lever",
	"ashby",
]);

export function isGenericScanTitle(value: string): boolean {
	return GENERIC_SCAN_TITLES.has(value.trim().toLowerCase());
}

export interface GateSeverityInput {
	hasCaptcha?: boolean;
	hasLoginWall?: boolean;
	gateSeverity?: GateSeverity;
}

export interface GateState {
	hasCaptcha: boolean;
	hasLoginWall: boolean;
	gateSeverity: GateSeverity;
	gateReasons: string[];
}

const GATE_SEVERITY_RANK: Record<GateSeverity, number> = {
	none: 0,
	advisory: 1,
	blocking: 2,
};

export function resolveEffectiveGateSeverity(
	gate: GateSeverityInput | null | undefined,
): GateSeverity {
	if (!gate) {
		return "none";
	}
	if (gate.gateSeverity === "blocking" || gate.hasCaptcha || gate.hasLoginWall) {
		return "blocking";
	}
	return gate.gateSeverity === "advisory" ? "advisory" : "none";
}

export function isBlockingGate(gate: GateSeverityInput | null | undefined): boolean {
	return resolveEffectiveGateSeverity(gate) === "blocking";
}

export function mergeGateStates(
	primary: Partial<GateState> | null | undefined,
	secondary: Partial<GateState> | null | undefined,
): GateState {
	const hasCaptcha = Boolean(primary?.hasCaptcha) || Boolean(secondary?.hasCaptcha);
	const hasLoginWall = Boolean(primary?.hasLoginWall) || Boolean(secondary?.hasLoginWall);
	const primarySeverity = resolveEffectiveGateSeverity(primary);
	const secondarySeverity = resolveEffectiveGateSeverity(secondary);
	const gateSeverity: GateSeverity =
		hasCaptcha || hasLoginWall
			? "blocking"
			: GATE_SEVERITY_RANK[secondarySeverity] > GATE_SEVERITY_RANK[primarySeverity]
				? secondarySeverity
				: primarySeverity;
	const gateReasons = Array.from(
		new Set([...(primary?.gateReasons ?? []), ...(secondary?.gateReasons ?? [])]),
	);
	return {
		hasCaptcha,
		hasLoginWall,
		gateSeverity,
		gateReasons,
	};
}

export function stripUrlHash(rawUrl: string): string {
	try {
		const parsed = new URL(rawUrl);
		parsed.hash = "";
		return parsed.toString();
	} catch {
		const hashIdx = rawUrl.indexOf("#");
		return hashIdx === -1 ? rawUrl : rawUrl.slice(0, hashIdx);
	}
}

export function getFillCompleteReviewLabels(message: FillCompleteMessage): string[] {
	if (message.summary && message.summary.fields.length > 0) {
		return getAttentionSummary(message.summary.fields)
			.uncertainFields.filter((field) => field.attentionReason !== "truncated")
			.map((field) => field.label || field.name || field.id);
	}
	return (message.outcomes ?? [])
		.filter(
			(outcome) =>
				outcome.status === "filled" &&
				Boolean(outcome.needsReview) &&
				!outcome.truncated &&
				outcome.attentionReason !== "truncated",
		)
		.map((outcome) => outcome.label || outcome.fieldId);
}

export function getFillCompleteManualFailureLabels(message: FillCompleteMessage): string[] {
	const missingFieldIds = new Set(
		message.missingFields.map((field) => field.fieldId).filter(Boolean),
	);
	const missingSelectors = new Set(
		message.missingFields.map((field) => field.selector).filter(Boolean),
	);
	const isAlreadyMissing = (fieldId?: string, selector?: string): boolean =>
		(Boolean(fieldId) && missingFieldIds.has(fieldId as string)) ||
		(Boolean(selector) && missingSelectors.has(selector as string));

	if (message.summary && message.summary.fields.length > 0) {
		return getAttentionSummary(message.summary.fields)
			.manualFailureFields.filter((field) => !isAlreadyMissing(field.fieldId, field.selector))
			.map((field) => field.label || field.name || field.id || field.fieldId);
	}
	return (message.outcomes ?? [])
		.filter(
			(outcome) =>
				outcome.status === "needs_manual" && !isAlreadyMissing(outcome.fieldId, outcome.selector),
		)
		.map((outcome) => outcome.label || outcome.fieldId);
}

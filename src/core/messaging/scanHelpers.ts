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

export function getFillCompleteReviewLabels(message: FillCompleteMessage): string[] {
	if (message.summary && message.summary.fields.length > 0) {
		return getAttentionSummary(message.summary.fields).uncertainFields.map(
			(field) => field.label || field.name || field.id,
		);
	}
	return (message.outcomes ?? [])
		.filter((outcome) => outcome.status === "filled" && Boolean(outcome.needsReview))
		.map((outcome) => outcome.label || outcome.fieldId);
}

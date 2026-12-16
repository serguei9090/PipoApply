import type { DetectedField, FillSource, MatchTier, ReviewStatus } from "../schema";

export const REVIEW_CONFIDENCE_THRESHOLD = 0.85;

export interface FieldReviewMetadata {
	fillSource: FillSource;
	matchTier: MatchTier | null;
	matchConfidence: number | null;
	needsReview: boolean;
	reviewStatus: ReviewStatus;
	valueApplied?: string;
}

export interface AttentionSummary {
	attentionCount: number;
	uncertainFields: DetectedField[];
	missingRequiredFields: DetectedField[];
	attentionFields: DetectedField[];
}

/**
 * Flags keyword-tier or low-confidence dictionary fills as uncertain so users
 * are prompted to confirm them before submitting.
 */
export function isUncertainMatch(
	matchTier?: MatchTier | null,
	matchConfidence?: number | null,
): boolean {
	if (matchTier === "keyword") return true;
	if (typeof matchConfidence === "number" && matchConfidence < REVIEW_CONFIDENCE_THRESHOLD) {
		return true;
	}
	return false;
}

/**
 * Returns true for auto-filled fields that still require user confirmation.
 */
export function isFieldNeedingReview(field: DetectedField): boolean {
	return Boolean(field.filled && field.needsReview && field.reviewStatus !== "confirmed");
}

/**
 * Returns true for required fields that are currently empty, including required file inputs.
 */
export function isMissingRequiredField(field: DetectedField): boolean {
	return Boolean(field.required && !field.filled);
}

/**
 * Returns true if a field requires user attention (either uncertain fill or missing required).
 * These two sets are mutually exclusive (`filled` vs `!filled`).
 */
export function isFieldNeedingAttention(field: DetectedField): boolean {
	return isFieldNeedingReview(field) || isMissingRequiredField(field);
}

/**
 * Computes the single unified attention summary shared across the Side Panel,
 * in-page status pill, and tab-scoped toolbar badge.
 */
export function getAttentionSummary(fields: readonly DetectedField[]): AttentionSummary {
	const uncertainFields: DetectedField[] = [];
	const missingRequiredFields: DetectedField[] = [];

	for (const field of fields) {
		if (isFieldNeedingReview(field)) {
			uncertainFields.push(field);
		} else if (isMissingRequiredField(field)) {
			missingRequiredFields.push(field);
		}
	}

	return {
		attentionCount: uncertainFields.length + missingRequiredFields.length,
		uncertainFields,
		missingRequiredFields,
		attentionFields: [...uncertainFields, ...missingRequiredFields],
	};
}

export function getFieldMetadataKey(field: Pick<DetectedField, "selector" | "fieldId">): string {
	return field.selector || field.fieldId;
}

/**
 * Applies tracked fill/review metadata onto freshly distilled DOM fields.
 */
export function applyFieldMetadata(
	fields: readonly DetectedField[],
	metadataByKey: ReadonlyMap<string, FieldReviewMetadata>,
): DetectedField[] {
	if (metadataByKey.size === 0) {
		return fields.map((field) => ({
			...field,
			needsReview: field.needsReview ?? false,
			reviewStatus: field.reviewStatus ?? "none",
		}));
	}

	return fields.map((field) => {
		const meta = metadataByKey.get(getFieldMetadataKey(field)) ?? metadataByKey.get(field.fieldId);
		if (!meta) {
			return {
				...field,
				needsReview: field.needsReview ?? false,
				reviewStatus: field.reviewStatus ?? "none",
			};
		}

		if (!field.filled) {
			return {
				...field,
				fillSource: "none",
				matchTier: null,
				matchConfidence: null,
				needsReview: false,
				reviewStatus: "none",
			};
		}

		return {
			...field,
			fillSource: meta.fillSource,
			matchTier: meta.matchTier,
			matchConfidence: meta.matchConfidence,
			needsReview: meta.needsReview && meta.reviewStatus !== "confirmed",
			reviewStatus: meta.reviewStatus,
		};
	});
}

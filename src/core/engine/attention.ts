import type {
	AttentionReason,
	AutofillCategoryKey,
	DetectedField,
	FieldKind,
	FillSource,
	MatchTier,
	ReviewStatus,
} from "../schema";

export const REVIEW_CONFIDENCE_THRESHOLD = 0.85;

export interface FieldMetadataIdentity {
	name: string;
	label: string;
	kind: FieldKind;
}

export interface FieldReviewMetadata {
	fillSource: FillSource;
	matchTier: MatchTier | null;
	matchConfidence: number | null;
	needsReview: boolean;
	reviewStatus: ReviewStatus;
	valueApplied?: string;
	needsManual?: boolean;
	attentionReason?: AttentionReason;
	skippedByCategory?: boolean;
	skippedCategory?: AutofillCategoryKey;
	elementRef?: WeakRef<Element>;
	boundIdentity?: FieldMetadataIdentity;
}

export interface AttentionSummary {
	attentionCount: number;
	uncertainFields: DetectedField[];
	missingRequiredFields: DetectedField[];
	manualFailureFields: DetectedField[];
	truncatedCount: number;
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
 * Returns true for fields flagged `needsManual` (both required and optional),
 * including framework-reverted non-empty values and controls that could not be autofilled.
 */
export function isManualFailureField(field: DetectedField): boolean {
	return Boolean(field.needsManual);
}

/**
 * Returns true for auto-filled fields (including actively unchecked checkboxes) that still require user confirmation.
 * Mutually exclusive with `isManualFailureField` and `isMissingRequiredField` via `!field.needsManual`
 * and `getAttentionSummary` bucket precedence.
 */
export function isFieldNeedingReview(field: DetectedField): boolean {
	const hasTrackedValue =
		field.filled ||
		(field.kind === "checkbox" && Boolean(field.fillSource) && field.fillSource !== "none");
	return Boolean(
		hasTrackedValue &&
			!field.needsManual &&
			field.needsReview &&
			field.reviewStatus !== "confirmed",
	);
}

/**
 * Returns true for required fields that are currently empty or flagged `needsManual`,
 * including required file inputs and framework-reverted non-empty fields,
 * while excluding fields skipped by a disabled autofill category.
 */
export function isMissingRequiredField(field: DetectedField): boolean {
	if (field.skippedByCategory) return false;
	return Boolean(field.required && (!field.filled || field.needsManual));
}

/**
 * Formats a plain user-facing audit reason shared across the Side Panel and in-page overlay.
 */
export function formatAttentionReason(
	field: Pick<
		DetectedField,
		| "attentionReason"
		| "fillSource"
		| "matchTier"
		| "matchConfidence"
		| "needsManual"
		| "required"
		| "filled"
	>,
): string {
	if (field.attentionReason === "truncated") return "Truncated to max length";
	if (field.attentionReason === "value_mismatch") return "Value did not stick";
	if (field.attentionReason === "needs_manual" || field.needsManual) return "Needs manual entry";
	if (field.fillSource === "ai") return "AI draft";
	if (field.matchTier === "keyword") return "Keyword match";
	if (
		typeof field.matchConfidence === "number" &&
		field.matchConfidence < REVIEW_CONFIDENCE_THRESHOLD
	) {
		return `${Math.round(field.matchConfidence * 100)}% match`;
	}
	if (field.attentionReason === "uncertain") return "Needs review";
	if (field.required && !field.filled) return "Required field";
	if (typeof field.matchConfidence === "number") {
		return `${Math.round(field.matchConfidence * 100)}% match`;
	}
	return "Needs review";
}

/**
 * Formats concise manual-entry guidance shared across the Side Panel and in-page overlay.
 * Avoids repeating "Needs manual entry" when that is already the default reason.
 */
export function formatManualGuidance(
	field: Pick<
		DetectedField,
		| "attentionReason"
		| "fillSource"
		| "matchTier"
		| "matchConfidence"
		| "needsManual"
		| "required"
		| "filled"
	>,
): string {
	const reason = formatAttentionReason(field);
	if (reason === "Needs manual entry") {
		return "Enter manually on page";
	}
	return `${reason} — enter manually on page`;
}

/**
 * Formats an inline preview of the currently filled value for reviewable fields
 * shared across the Side Panel and in-page overlay.
 */
export function formatReviewValuePreview(
	field: Pick<DetectedField, "currentValue"> & Partial<Pick<DetectedField, "kind" | "filled">>,
): string {
	const normalized = field.currentValue?.replace(/\s+/g, " ").trim();
	if (normalized) {
		return `Filled: ${normalized}`;
	}
	if (field.kind === "checkbox" && field.filled === false) {
		return "Filled: Unchecked";
	}
	return "Filled: —";
}

/**
 * Computes the single unified attention summary shared across the Side Panel,
 * in-page status pill, and tab-scoped toolbar badge.
 * `uncertainFields`, `missingRequiredFields`, and `manualFailureFields` are mutually exclusive.
 */
export function getAttentionSummary(fields: readonly DetectedField[]): AttentionSummary {
	const uncertainFields: DetectedField[] = [];
	const missingRequiredFields: DetectedField[] = [];
	const manualFailureFields: DetectedField[] = [];

	for (const field of fields) {
		if (isManualFailureField(field)) {
			manualFailureFields.push(field);
		} else if (isFieldNeedingReview(field)) {
			uncertainFields.push(field);
		} else if (isMissingRequiredField(field)) {
			missingRequiredFields.push(field);
		}
	}

	const truncatedCount = uncertainFields.filter(
		(field) => field.attentionReason === "truncated",
	).length;

	return {
		attentionCount:
			uncertainFields.length + missingRequiredFields.length + manualFailureFields.length,
		uncertainFields,
		missingRequiredFields,
		manualFailureFields,
		truncatedCount,
	};
}

export function getFieldMetadataKey(field: Pick<DetectedField, "selector" | "fieldId">): string {
	return field.selector || field.fieldId;
}

/**
 * Checks whether a stored metadata record still matches the live DOM element
 * and field identity attributes (`name`, `label`, `kind`) of a scanned field.
 */
export function isFieldMetadataIdentityMatch(
	meta: FieldReviewMetadata,
	field: Pick<DetectedField, "name" | "label" | "kind">,
	liveElement?: Element | null,
): boolean {
	if (meta.elementRef) {
		const boundEl = meta.elementRef.deref();
		if (!boundEl || !boundEl.isConnected) {
			return false;
		}
		if (liveElement !== undefined && liveElement !== boundEl) {
			return false;
		}
	}
	if (meta.boundIdentity) {
		if (
			meta.boundIdentity.name !== field.name ||
			meta.boundIdentity.label !== field.label ||
			meta.boundIdentity.kind !== field.kind
		) {
			return false;
		}
	}
	return true;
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
		if (!meta || !isFieldMetadataIdentityMatch(meta, field)) {
			return {
				...field,
				needsReview: field.needsReview ?? false,
				reviewStatus: field.reviewStatus ?? "none",
			};
		}

		const {
			needsManual: _prevNeedsManual,
			attentionReason: _prevReason,
			skippedByCategory: _prevSkippedByCategory,
			...baseField
		} = field;

		if (meta.needsManual) {
			if (field.filled && meta.attentionReason !== "value_mismatch") {
				return {
					...baseField,
					fillSource: "none",
					matchTier: null,
					matchConfidence: null,
					needsReview: false,
					reviewStatus: "none",
				};
			}
			return {
				...baseField,
				fillSource: "none",
				matchTier: null,
				matchConfidence: null,
				needsReview: false,
				reviewStatus: "none",
				needsManual: true,
				attentionReason: meta.attentionReason ?? "needs_manual",
			};
		}

		const isTrackedUncheckedCheckbox =
			field.kind === "checkbox" && Boolean(meta.fillSource) && meta.fillSource !== "none";

		if (!field.filled && !isTrackedUncheckedCheckbox) {
			return {
				...baseField,
				fillSource: "none",
				matchTier: null,
				matchConfidence: null,
				needsReview: false,
				reviewStatus: "none",
				...(meta.skippedByCategory ? { skippedByCategory: true } : {}),
			};
		}

		const needsReview = meta.needsReview && meta.reviewStatus !== "confirmed";
		return {
			...baseField,
			fillSource: meta.fillSource,
			matchTier: meta.matchTier,
			matchConfidence: meta.matchConfidence,
			needsReview,
			reviewStatus: meta.reviewStatus,
			...(needsReview && meta.attentionReason ? { attentionReason: meta.attentionReason } : {}),
		};
	});
}

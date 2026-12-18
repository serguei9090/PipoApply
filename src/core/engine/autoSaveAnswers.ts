import type { DictionaryBatchItem } from "../messaging/protocol";
import type { DetectedField, DictionaryFieldType, FieldKind } from "../schema";
import { getFieldMetadataKey } from "./attention";
import { readFieldValue } from "./domDistiller";
import { queryDeepSelector } from "./domUtils";
import { normalizeLabel } from "./normalizeLabel";

export const STANDARD_PROFILE_LABEL_RE =
	/^(first\s*name|last\s*name|full\s*name|legal\s*name|email|e-mail|phone|mobile|telephone|country\s*code|selected\s*country|search(\s+for\s+.*)?|location|city|address|resume|cv|cover\s*letter|linkedin|github|portfolio|website)\b/i;

const PASSWORD_LABEL_RE = /\b(password|passcode|pin)\b/i;

const SUBMIT_BUTTON_TEXT_RE =
	/\b(submit(\s+(your\s+)?application)?|apply(\s+now)?|complete\s+application|send\s+application|finish\s+application)\b/i;

const NON_SUBMIT_BUTTON_TEXT_RE =
	/\b(next|continue|back|previous|cancel|save\s+draft|save\s+and\s+continue|save\s+&\s+continue|add\s+another|remove|delete|upload|attach)\b/i;

const FIELD_KIND_TO_DICTIONARY_TYPE: Record<FieldKind, DictionaryFieldType> = {
	text: "text",
	textarea: "textarea",
	select: "select",
	combobox: "combobox",
	radio: "radio",
	checkbox: "checkbox",
	number: "number",
	date: "date",
	tel: "text",
	url: "text",
	email: "text",
	file: "text",
};

export function mapFieldKindToDictionaryFieldType(kind: FieldKind): DictionaryFieldType {
	return FIELD_KIND_TO_DICTIONARY_TYPE[kind] ?? "text";
}

/**
 * Checks whether a question label or answer text references the current company name.
 * Matches FieldAssistantCard's company-specific warning semantics.
 */
export function mentionsCompany(text: string, company?: string): boolean {
	const cleanCompany = (company ?? "").trim();
	if (cleanCompany.length < 3) return false;
	return text.toLowerCase().includes(cleanCompany.toLowerCase());
}

export function isPasswordField(field: DetectedField, element?: Element | null): boolean {
	if (
		element &&
		element.tagName?.toLowerCase() === "input" &&
		((element as HTMLInputElement).type ?? element.getAttribute("type") ?? "").toLowerCase() ===
			"password"
	) {
		return true;
	}
	const label = (field.label || field.name || "").trim();
	if (PASSWORD_LABEL_RE.test(label)) {
		return true;
	}
	return false;
}

export function isStandardProfileField(field: DetectedField): boolean {
	if (field.kind === "file") return true;
	const cleanLabel = (field.label || field.name || "").replace(/\*/g, "").trim();
	if (!cleanLabel) return true;
	return STANDARD_PROFILE_LABEL_RE.test(cleanLabel);
}

export function isAutoSaveEligibleField(
	field: DetectedField,
	answerValue: string,
	options?: { company?: string; element?: Element | null },
): boolean {
	if (field.kind === "file") return false;
	if (isPasswordField(field, options?.element)) return false;
	if (isStandardProfileField(field)) return false;

	const rawLabel = (field.label || field.name || "").trim();
	if (!normalizeLabel(rawLabel)) return false;

	const trimmedValue = answerValue.trim();
	if (!trimmedValue) return false;

	const company = options?.company;
	if (mentionsCompany(rawLabel, company) || mentionsCompany(trimmedValue, company)) {
		return false;
	}

	return true;
}

/**
 * Detects whether a click target is a form submit button (native or custom SPA button).
 * Never calls preventDefault or interferes with native submission.
 */
export function isSubmitButtonElement(target: EventTarget | null): boolean {
	if (!(target instanceof Element)) return false;

	const button = target.closest('button, input[type="submit"], [role="button"], a[role="button"]');
	if (!button) return false;

	if (button instanceof HTMLInputElement && button.type.toLowerCase() === "submit") {
		return true;
	}

	const rawText = (
		button.getAttribute("aria-label") ||
		button.textContent ||
		(button instanceof HTMLInputElement ? button.value : "")
	)
		.replace(/\s+/g, " ")
		.trim();

	if (button instanceof HTMLButtonElement && button.type.toLowerCase() === "submit") {
		if (
			rawText &&
			NON_SUBMIT_BUTTON_TEXT_RE.test(rawText) &&
			!SUBMIT_BUTTON_TEXT_RE.test(rawText)
		) {
			return false;
		}
		return true;
	}

	if (!rawText) return false;
	if (NON_SUBMIT_BUTTON_TEXT_RE.test(rawText) && !SUBMIT_BUTTON_TEXT_RE.test(rawText)) {
		return false;
	}
	return SUBMIT_BUTTON_TEXT_RE.test(rawText);
}

export interface TrackedSessionAnswer {
	key: string;
	field: DetectedField;
	answerValue: string;
	company: string;
	isPassword: boolean;
	updatedAt: number;
}

export interface SessionAnswerTracker {
	recordEdit: (
		field: DetectedField,
		value: string,
		options?: { company?: string; element?: Element | null },
	) => void;
	refreshFieldValue: (doc: Document, fieldKey: string) => void;
	refreshAllLiveValues: (doc: Document) => void;
	drainEligibleItems: (doc: Document, currentCompany?: string) => DictionaryBatchItem[];
	getTrackedCount: () => number;
	clear: () => void;
}

/**
 * Tracks all trusted user edits to custom fields across a page session,
 * including multi-step SPA transitions where earlier steps unmount from the DOM.
 */
export function createSessionAnswerTracker(): SessionAnswerTracker {
	const tracked = new Map<string, TrackedSessionAnswer>();

	const readLiveDomValue = (
		doc: Document,
		field: DetectedField,
	): { found: boolean; value: string; element: Element | null } => {
		if (!field.selector) {
			return { found: false, value: "", element: null };
		}
		try {
			const el = queryDeepSelector<HTMLElement>(doc, field.selector);
			if (!el) {
				return { found: false, value: "", element: null };
			}
			const value = readFieldValue(el, {
				checkboxFormat: "yesNo",
				comboboxTextFallback: true,
			});
			return { found: true, value, element: el };
		} catch {
			return { found: false, value: "", element: null };
		}
	};

	const recordEdit: SessionAnswerTracker["recordEdit"] = (field, value, options) => {
		if (field.kind === "file") return;
		const password = isPasswordField(field, options?.element);
		if (password) return;
		if (isStandardProfileField(field)) return;

		const key = getFieldMetadataKey(field);
		const existing = tracked.get(key);
		tracked.set(key, {
			key,
			field,
			answerValue: value,
			company: options?.company ?? existing?.company ?? "",
			isPassword: password,
			updatedAt: Date.now(),
		});
	};

	const refreshFieldValue: SessionAnswerTracker["refreshFieldValue"] = (doc, fieldKey) => {
		const entry = tracked.get(fieldKey);
		if (!entry) return;
		const live = readLiveDomValue(doc, entry.field);
		if (!live.found) return;
		if (isPasswordField(entry.field, live.element)) {
			tracked.delete(fieldKey);
			return;
		}
		entry.answerValue = live.value;
		entry.updatedAt = Date.now();
	};

	const refreshAllLiveValues: SessionAnswerTracker["refreshAllLiveValues"] = (doc) => {
		for (const key of Array.from(tracked.keys())) {
			refreshFieldValue(doc, key);
		}
	};

	const drainEligibleItems: SessionAnswerTracker["drainEligibleItems"] = (
		doc,
		currentCompany = "",
	) => {
		if (tracked.size === 0) return [];
		refreshAllLiveValues(doc);

		const items: DictionaryBatchItem[] = [];
		const snapshot = Array.from(tracked.values());
		tracked.clear();

		for (const entry of snapshot) {
			if (entry.isPassword) continue;
			const liveEl = entry.field.selector
				? (() => {
						try {
							return queryDeepSelector(doc, entry.field.selector);
						} catch {
							return null;
						}
					})()
				: null;
			const effectiveCompany = currentCompany || entry.company;
			if (
				!isAutoSaveEligibleField(entry.field, entry.answerValue, {
					company: effectiveCompany,
					element: liveEl,
				})
			) {
				continue;
			}

			items.push({
				label: (entry.field.label || entry.field.name || entry.field.fieldId).trim(),
				answerValue: entry.answerValue.trim(),
				fieldType: mapFieldKindToDictionaryFieldType(entry.field.kind),
				keywords: [],
			});
		}

		return items;
	};

	return {
		recordEdit,
		refreshFieldValue,
		refreshAllLiveValues,
		drainEligibleItems,
		getTrackedCount: () => tracked.size,
		clear: () => tracked.clear(),
	};
}

import type { DictionaryBatchItem } from "../messaging/protocol";
import type { DetectedField, DictionaryFieldType, FieldKind } from "../schema";
import type { AtsAdapter } from "./adapters/types";
import { getFieldMetadataKey } from "./attention";
import { readFieldValue } from "./domDistiller";
import { YESNO_GROUP_SELECTOR, queryDeepSelector } from "./domUtils";
import { normalizeLabel } from "./normalizeLabel";

export const LAST_AUTO_SAVE_UNDO_KEY = "pipoapply_last_auto_save_undo";

export const STANDARD_PROFILE_LABEL_RE =
	/(?:^search(?:\s+for\s+.*)?\b|^(?:(?:current|previous|most\s+recent|highest)\s+)?(?:company|employer|organization|school(?:\s+or\s+university)?|university|college|institution|degree|major|discipline|gpa)(?:\s*\((?:required|optional)\))?$|\b(?:first\s*name|last\s*name|middle\s*name|full\s*name|legal\s*name|preferred\s*name|given\s*name|family\s*name|surname|email|e-mail|phone|mobile|telephone|country\s*code|selected\s*country|location|city|address|zip(?:\s*code)?|postal\s*code|resume|cv|cover\s*letter|linkedin|github|portfolio|website|job\s*title|current\s*title|current\s*company|current\s*employer|company\s*name|role\s*description|job\s*description|work\s*description|(?:i\s+)?currently\s+work\s+here|field\s*of\s*study|grade\s*point\s*average|overall\s*result(?:\s*\(?gpa\)?)?|first\s*year\s*attended|last\s*year\s*attended)\b)/i;

const PASSWORD_LABEL_RE = /\b(password|passcode|pin)\b/i;

const SENSITIVE_OR_EPHEMERAL_LABEL_RE =
	/\b(ssn|social\s*security(?:\s*(?:number|no\.?|#))?|tax\s*(?:id|identification)(?:\s*(?:number|no\.?|#))?|itin|ein|national\s*id|driver'?s?\s*licen[cs]e|date\s*of\s*birth|birth\s*date|birthday|dob|passport(?:\s*(?:number|no\.?|#|id|expir\w*))?|otp|one[- ]?time\s*(?:passcode|password|code)|verification\s*code|security\s*code|auth(?:entication)?\s*code|2fa|mfa|captcha|signature|e[- ]?sign(?:ature)?|sign\s+your\s+name|type\s+your\s+(?:full\s+)?name\s+to\s+sign|today'?s?\s*date|current\s*date|date\s*signed|signature\s*date|submission\s*date|application\s*date)\b/i;

const SENSITIVE_AUTOCOMPLETE_TOKENS = new Set([
	"one-time-code",
	"current-password",
	"new-password",
	"bday",
	"bday-day",
	"bday-month",
	"bday-year",
	"cc-name",
	"cc-given-name",
	"cc-additional-name",
	"cc-family-name",
	"cc-number",
	"cc-exp",
	"cc-exp-month",
	"cc-exp-year",
	"cc-csc",
	"cc-type",
	"postal-code",
	"street-address",
	"address-line1",
	"address-line2",
	"address-line3",
]);

const UNCHECKED_CHECKBOX_VALUE_RE = /^(no|false|0|unchecked)$/i;

const COMPANY_ESSAY_PROMPT_RE =
	/\b(why\s+(?:do\s+you\s+want\s+to\s+(?:join|work\s+(?:at|for|with|here))|are\s+you\s+(?:interested|excited)\s+(?:in|about)\s+(?:this\s+(?:role|position|opportunity|company|team)|working\s+(?:here|at|for)|joining)|this\s+(?:company|role|position|team))|what\s+(?:excites|interests|attracts|motivates)\s+you\s+about\s+(?:this\s+(?:role|position|opportunity|company|team)|working\s+(?:here|at|for)|joining|our\s+(?:company|team|mission)))\b/i;

const MAX_UNKNOWN_COMPANY_TEXTAREA_CHARS = 120;

const GENERIC_ATS_PATH_SEGMENTS = new Set([
	"embed",
	"jobs",
	"job",
	"apply",
	"careers",
	"career",
	"job_app",
	"application",
	"applications",
	"v0",
	"v1",
	"api",
	"en",
	"en-us",
]);

const GENERIC_SUBDOMAINS = new Set([
	"www",
	"boards",
	"job-boards",
	"jobs",
	"apply",
	"ats",
	"careers",
	"career",
	"my",
	"app",
	"embed",
	"portal",
	"hire",
	"recruiting",
]);

const GENERIC_REFERRER_HOSTS = new Set([
	"google",
	"bing",
	"duckduckgo",
	"linkedin",
	"indeed",
	"glassdoor",
	"greenhouse",
	"lever",
	"ashbyhq",
	"myworkdayjobs",
	"workday",
	"bamboohr",
	"icims",
	"smartrecruiters",
	"taleo",
	"workable",
	"rippling",
	"localhost",
]);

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

function normalizeCompanySlug(raw: string): string {
	const cleaned = raw.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
	return cleaned.length >= 3 ? cleaned : "";
}

function extractCompanyFromUrl(rawUrl: string): string {
	if (!rawUrl) return "";
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		return "";
	}

	const host = parsed.hostname.toLowerCase();
	const forParam = parsed.searchParams.get("for");
	if (forParam) {
		const slug = normalizeCompanySlug(forParam);
		if (slug) return slug;
	}

	// ATS path-based company slugs (e.g. boards.greenhouse.io/acmecorp, jobs.lever.co/acmecorp)
	const pathAtsHost =
		/(?:^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|smartrecruiters\.com|rippling\.com)$/i.test(
			host,
		);
	if (pathAtsHost) {
		const segments = parsed.pathname.split("/").filter(Boolean);
		for (const seg of segments) {
			const lower = seg.toLowerCase();
			if (GENERIC_ATS_PATH_SEGMENTS.has(lower)) continue;
			if (/^[0-9a-f-]{8,}$/i.test(seg) || /^\d+$/.test(seg)) continue;
			const slug = normalizeCompanySlug(seg);
			if (slug) return slug;
		}
	}

	// ATS subdomain-based company slugs (e.g. acmecorp.wd5.myworkdayjobs.com, acmecorp.bamboohr.com)
	const subdomainAtsMatch = host.match(
		/^([a-z0-9-]+)\.(?:wd\d+\.)?(myworkdayjobs\.com|bamboohr\.com|greenhouse\.io|lever\.co|ashbyhq\.com|icims\.com|taleo\.net|workable\.com|rippling\.com)$/i,
	);
	if (subdomainAtsMatch?.[1]) {
		const candidate = subdomainAtsMatch[1].toLowerCase();
		if (!GENERIC_SUBDOMAINS.has(candidate)) {
			const slug = normalizeCompanySlug(candidate);
			if (slug) return slug;
		}
	}

	return "";
}

/**
 * Derives a fallback company name from an embedded ATS iframe URL or document.referrer
 * when DOM metadata extraction returns an empty company name.
 */
export function deriveFallbackCompanyName(url: string, referrer?: string): string {
	const fromUrl = extractCompanyFromUrl(url);
	if (fromUrl) return fromUrl;

	if (!referrer) return "";
	const fromReferrerAts = extractCompanyFromUrl(referrer);
	if (fromReferrerAts) return fromReferrerAts;

	let refParsed: URL;
	try {
		refParsed = new URL(referrer);
	} catch {
		return "";
	}

	const host = refParsed.hostname.toLowerCase();
	if (!host || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return "";

	const parts = host.split(".").filter(Boolean);
	if (parts.length < 2) return "";

	// Handle multi-part public suffixes like .co.uk, .com.au
	const secondLast = parts[parts.length - 2] ?? "";
	const last = parts[parts.length - 1] ?? "";
	const isTwoPartTld = last.length === 2 && /^(co|com|org|net|gov|edu|ac)$/.test(secondLast);
	const domainPart = isTwoPartTld ? (parts[parts.length - 3] ?? "") : secondLast;

	if (!domainPart || GENERIC_REFERRER_HOSTS.has(domainPart) || GENERIC_SUBDOMAINS.has(domainPart)) {
		return "";
	}
	return normalizeCompanySlug(domainPart);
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

function hasSensitiveAutocomplete(element?: Element | null): boolean {
	if (!element) return false;
	const raw = element.getAttribute("autocomplete");
	if (!raw) return false;
	const tokens = raw.toLowerCase().trim().split(/\s+/);
	return tokens.some((token) => SENSITIVE_AUTOCOMPLETE_TOKENS.has(token));
}

function isSensitiveOrEphemeralField(field: DetectedField, element?: Element | null): boolean {
	if (field.kind === "date") return true;
	if (isPasswordField(field, element)) return true;
	if (hasSensitiveAutocomplete(element)) return true;
	const label = (field.label || field.name || "").trim();
	if (SENSITIVE_OR_EPHEMERAL_LABEL_RE.test(label)) {
		return true;
	}
	return false;
}

function isUncheckedCheckboxAnswer(
	field: DetectedField,
	trimmedValue: string,
	element?: Element | null,
): boolean {
	if (field.kind !== "checkbox") return false;
	if (element) {
		const yesnoGroup = element.closest(YESNO_GROUP_SELECTOR);
		if (yesnoGroup) {
			return !yesnoGroup.querySelector('button[aria-pressed="true"]');
		}
		if (
			typeof HTMLInputElement !== "undefined" &&
			element instanceof HTMLInputElement &&
			element.type.toLowerCase() === "checkbox"
		) {
			if (!element.checked) return true;
		}
		if (element.getAttribute("role") === "checkbox") {
			if (element.getAttribute("aria-checked") !== "true") return true;
		}
	}
	return UNCHECKED_CHECKBOX_VALUE_RE.test(trimmedValue);
}

function isRepeaterField(
	field: DetectedField,
	adapter?: AtsAdapter | null,
	element?: Element | null,
): boolean {
	if (!adapter?.resolveRepeaterIndex) return false;
	return adapter.resolveRepeaterIndex(field, element) !== null;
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
	options?: { company?: string; element?: Element | null; adapter?: AtsAdapter | null },
): boolean {
	if (field.kind === "file") return false;
	if (isRepeaterField(field, options?.adapter, options?.element)) return false;
	if (isSensitiveOrEphemeralField(field, options?.element)) return false;
	if (isStandardProfileField(field)) return false;

	const rawLabel = (field.label || field.name || "").trim();
	if (!normalizeLabel(rawLabel)) return false;

	const trimmedValue = answerValue.trim();
	if (!trimmedValue) return false;

	if (isUncheckedCheckboxAnswer(field, trimmedValue, options?.element)) {
		return false;
	}

	if (COMPANY_ESSAY_PROMPT_RE.test(rawLabel)) {
		return false;
	}

	const company = (options?.company ?? "").trim();
	if (mentionsCompany(rawLabel, company) || mentionsCompany(trimmedValue, company)) {
		return false;
	}

	if (
		!company &&
		field.kind === "textarea" &&
		trimmedValue.length >= MAX_UNKNOWN_COMPANY_TEXTAREA_CHARS
	) {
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

	const rawText = (
		button.getAttribute("aria-label") ||
		(button instanceof HTMLInputElement ? button.value : button.textContent || "")
	)
		.replace(/\s+/g, " ")
		.trim();

	const isNativeSubmit =
		(button instanceof HTMLInputElement && button.type.toLowerCase() === "submit") ||
		(button instanceof HTMLButtonElement && button.type.toLowerCase() === "submit");

	if (isNativeSubmit) {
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
	field: DetectedField;
	answerValue: string;
	company: string;
	adapter?: AtsAdapter | null;
}

export interface SessionAnswerTracker {
	recordEdit: (
		field: DetectedField,
		value: string,
		options?: { company?: string; element?: Element | null; adapter?: AtsAdapter | null },
	) => void;
	refreshFieldValue: (doc: Document, fieldKey: string, adapter?: AtsAdapter | null) => void;
	drainEligibleItems: (
		doc: Document,
		currentCompany?: string,
		adapter?: AtsAdapter | null,
	) => DictionaryBatchItem[];
	getTrackedCount: () => number;
}

/**
 * Tracks all trusted user edits to custom fields across a page session,
 * including multi-step SPA transitions where earlier steps unmount from the DOM.
 */
export function createSessionAnswerTracker(options?: {
	adapter?: AtsAdapter | null;
}): SessionAnswerTracker {
	const defaultAdapter = options?.adapter ?? null;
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

	const recordEdit: SessionAnswerTracker["recordEdit"] = (field, value, editOptions) => {
		const activeAdapter = editOptions?.adapter ?? defaultAdapter;
		if (field.kind === "file" || field.kind === "date") return;
		if (isRepeaterField(field, activeAdapter, editOptions?.element)) return;
		if (isSensitiveOrEphemeralField(field, editOptions?.element)) return;
		if (isStandardProfileField(field)) return;

		const key = getFieldMetadataKey(field);
		const existing = tracked.get(key);
		tracked.set(key, {
			field,
			answerValue: value,
			company: editOptions?.company ?? existing?.company ?? "",
			adapter: activeAdapter ?? existing?.adapter ?? null,
		});
	};

	const refreshFieldValue: SessionAnswerTracker["refreshFieldValue"] = (doc, fieldKey, adapter) => {
		const entry = tracked.get(fieldKey);
		if (!entry) return;
		const live = readLiveDomValue(doc, entry.field);
		if (!live.found) return;
		const activeAdapter = adapter ?? entry.adapter ?? defaultAdapter;
		if (
			isRepeaterField(entry.field, activeAdapter, live.element) ||
			isSensitiveOrEphemeralField(entry.field, live.element)
		) {
			tracked.delete(fieldKey);
			return;
		}
		entry.answerValue = live.value;
	};

	const drainEligibleItems: SessionAnswerTracker["drainEligibleItems"] = (
		doc,
		currentCompany,
		adapter,
	) => {
		if (tracked.size === 0) return [];
		for (const key of Array.from(tracked.keys())) {
			refreshFieldValue(doc, key, adapter);
		}

		const items: DictionaryBatchItem[] = [];
		const snapshot = Array.from(tracked.values());
		tracked.clear();

		for (const entry of snapshot) {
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
			const activeAdapter = adapter ?? entry.adapter ?? defaultAdapter;
			if (
				!isAutoSaveEligibleField(entry.field, entry.answerValue, {
					company: effectiveCompany,
					element: liveEl,
					adapter: activeAdapter,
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
		drainEligibleItems,
		getTrackedCount: () => tracked.size,
	};
}

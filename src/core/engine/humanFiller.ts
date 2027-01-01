import { isNonUsCountry } from "../profile/profileStrength";
import {
	type AttentionReason,
	type AutofillCategories,
	type AutofillCategoryKey,
	type CandidateProfile,
	DEFAULT_AUTOFILL_CATEGORIES,
	type DetectedField,
	type DictionaryEntry,
	type FieldKind,
	type FillSource,
	type FrameScanSummary,
	type MatchTier,
	type PersonalInfo,
	type ResumeVariant,
} from "../schema";
import {
	classifyFileField,
	collectFileAncestorTokens,
	fieldExplicitlyMentionsUS,
	isCoverLetterTextField,
	isFileAcceptCompatible,
	resolveGenericDateSegment,
	validateCanonicalKeyForField,
} from "./adapters/adapterUtils";
import type { CanonicalFieldKey, DateSegment, FieldIdentity } from "./adapters/types";
import { isUncertainMatch } from "./attention";
import { fillCombobox } from "./comboboxFiller";
import { createDictionaryIndex, matchDictionaryEntryWithIndex } from "./dictionaryMatcher";
import {
	SCALAR_MAX_LENGTH_FIELD_KINDS,
	detectAdapter,
	distillDom,
	findAttachmentContainer,
	getExplicitAttachmentChipNames,
	normalizeLabel,
	readComboboxRenderedValues,
	readComboboxValue,
	resolveInputLabelText,
} from "./domDistiller";
import {
	MAX_SHADOW_DOM_DEPTH,
	YESNO_GROUP_SELECTOR,
	clearScopedAttachmentChip,
	collectOpenShadowRoots,
	findElementByIdInRoot,
	findLabelForInRoot,
	getParentOrHost,
	getTreeRoot,
	getWindow,
	hasScopedAttachmentChip,
	isElementVisible,
	observeShadowRoots,
	queryDeepSelector,
	queryDeepSelectorAll,
	queryNamedRadios,
	queryNamedRadiosForElement,
	readAttachmentChipFileName,
	setCheckboxValue,
	setNativeValue,
} from "./domUtils";
import {
	applyFieldHighlights,
	clearFieldHighlights,
	resolveHighlightTarget,
} from "./fieldHighlights";
import { type FieldUndoSnapshot, captureFieldSnapshot } from "./fillUndo";
import {
	DEFAULT_OPTION_MATCH_THRESHOLD,
	type SelectBestOptionMatchOptions,
	classifyOptionPolarity,
	getMonthAliases,
	hasEeoSynonymMatch,
	hasTextPolarityConflict,
	scoreOptionMatch,
	selectBestOptionMatch,
} from "./optionMatcher";

export interface ResumeFilePayload {
	fileName: string;
	mimeType: string;
	base64Chunks: string[];
}

export interface FillProgressEvent {
	completed: number;
	total: number;
	currentLabel: string;
}

export interface FieldFillOutcome {
	fieldId: string;
	selector?: string;
	label: string;
	status: "filled" | "skipped" | "needs_manual" | "unmatched";
	source: FillSource;
	valueApplied?: string;
	matchTier?: MatchTier | null;
	matchConfidence?: number | null;
	needsReview?: boolean;
	dictionaryEntryId?: string;
	truncated?: boolean;
	originalLength?: number;
	maxLength?: number;
	attentionReason?: AttentionReason;
	skippedCategory?: AutofillCategoryKey;
}

export interface TruncatedFieldInfo {
	fieldId: string;
	label: string;
	originalLength: number;
	maxLength: number;
}

export type FillCompletionStatus = "complete" | "partial" | "blocked_captcha" | "empty";

export interface FillFormOptions {
	profile: CandidateProfile;
	dictionary?: readonly DictionaryEntry[];
	resumeFile?: ResumeFilePayload | null;
	coverLetterFile?: ResumeFilePayload | null;
	loadDocumentFile?: (kind: "resume" | "cover_letter") => Promise<ResumeFilePayload | null>;
	coverLetterText?: string | null;
	overwriteExisting?: boolean;
	replaceDocuments?: boolean;
	ignoreGate?: boolean;
	enabledCategories?: Partial<AutofillCategories>;
	delayRangeMs?: [number, number];
	comboboxTimeoutMs?: number;
	repeaterTimeoutMs?: number;
	rescanTimeoutMs?: number;
	signal?: AbortSignal;
	frameId?: number;
	applyHighlights?: boolean;
	scrollToFirstMissing?: boolean;
	initialSummary?: FrameScanSummary;
	onProgress?: (event: FillProgressEvent) => void;
}

export interface FillFormResult {
	filledCount: number;
	totalCount: number;
	missingFields: DetectedField[];
	truncatedFields: TruncatedFieldInfo[];
	completionStatus: FillCompletionStatus;
	cancelled: boolean;
	hasCaptcha: boolean;
	outcomes: FieldFillOutcome[];
	matchedDictionaryEntryIds: string[];
	undoSnapshots: FieldUndoSnapshot[];
	postScan?: FrameScanSummary;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	if (ms <= 0) return Promise.resolve();
	return new Promise((resolve) => {
		if (signal?.aborted) {
			resolve();
			return;
		}
		const onAbort = () => {
			clearTimeout(timer);
			resolve();
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

function randomDelayMs(range: [number, number]): number {
	const [min, max] = range;
	if (max <= 0) return 0;
	if (max <= min) return min;
	return Math.floor(min + Math.random() * (max - min + 1));
}

export { setNativeValue };

function isSelectOptionDisabled(opt: HTMLOptionElement): boolean {
	if (opt.disabled || opt.hasAttribute("disabled")) return true;
	if (opt.getAttribute("aria-disabled")?.toLowerCase() === "true") return true;
	const parent = opt.parentElement;
	if (
		parent &&
		parent.tagName.toLowerCase() === "optgroup" &&
		((parent as HTMLOptGroupElement).disabled || parent.hasAttribute("disabled"))
	) {
		return true;
	}
	return false;
}

function isRadioControlDisabled(el: Element): boolean {
	if (el.getAttribute("aria-disabled")?.toLowerCase() === "true") return true;
	if (el.hasAttribute("disabled")) return true;
	if ((el as unknown as { disabled?: boolean }).disabled === true) return true;
	return false;
}

export function selectBestOption(
	select: HTMLSelectElement,
	targetValue: string,
	options?: SelectBestOptionMatchOptions,
): string | null {
	const normTarget = normalizeLabel(targetValue);
	if (!normTarget) return null;

	const eligibleOptions = Array.from(select.options).filter(
		(opt) => !isSelectOptionDisabled(opt) && opt.value.trim() !== "",
	);
	if (eligibleOptions.length === 0) return null;

	const match = selectBestOptionMatch(
		targetValue,
		eligibleOptions.map((opt) => ({
			item: opt,
			label: opt.textContent?.trim() ?? "",
			value: opt.value.trim(),
		})),
		options,
	);

	if (!match) return null;
	setNativeValue(select, match.item.value);
	if (select.value !== match.item.value) return null;
	return match.item.textContent?.trim() || match.item.value;
}

function getInputLabelText(doc: Document | null, input: HTMLInputElement): string {
	return resolveInputLabelText(input, doc);
}

export function selectRadioOption(
	doc: Document,
	groupName: string,
	targetValue: string,
	el?: Element | null,
	options?: SelectBestOptionMatchOptions,
): string | null {
	const normTarget = normalizeLabel(targetValue);
	if (!normTarget) return null;

	if (
		el &&
		el.getAttribute("role")?.toLowerCase() === "radiogroup" &&
		queryDeepSelectorAll(el, 'input[type="radio"]').length === 0
	) {
		const ariaRadios = queryDeepSelectorAll<HTMLElement>(el, '[role="radio"]').filter(
			(radio) => !isRadioControlDisabled(radio),
		);
		if (ariaRadios.length === 0) return null;

		const candidates = ariaRadios.map((radio) => {
			const labelText =
				radio.textContent?.trim() ||
				radio.getAttribute("aria-label")?.trim() ||
				radio.getAttribute("data-value")?.trim() ||
				"";
			const dataValue = radio.getAttribute("data-value")?.trim() ?? "";
			return {
				item: { radio, labelText, dataValue },
				label: labelText,
				value: dataValue,
			};
		});

		const match = selectBestOptionMatch(targetValue, candidates, options);
		if (!match) return null;

		if (match.item.radio.getAttribute("aria-checked") !== "true") {
			match.item.radio.click();
		}
		if (match.item.radio.getAttribute("aria-checked") !== "true") {
			return null;
		}
		return match.item.labelText || match.item.dataValue;
	}

	const fallbackRadio =
		el && el.tagName.toLowerCase() === "input" && el.getAttribute("type")?.toLowerCase() === "radio"
			? (el as HTMLInputElement)
			: null;
	const namedRadios = groupName
		? el
			? queryNamedRadiosForElement(el, groupName, doc)
			: queryNamedRadios(doc, groupName)
		: [];
	const radios = (
		namedRadios.length > 0 ? namedRadios : fallbackRadio ? [fallbackRadio] : []
	).filter((radio) => !isRadioControlDisabled(radio));
	if (radios.length === 0) return null;

	const candidates = radios.map((radio) => {
		const labelText = getInputLabelText(doc, radio);
		return {
			item: { radio, labelText },
			label: labelText,
			value: radio.value,
		};
	});

	const match = selectBestOptionMatch(targetValue, candidates, options);
	if (!match) return null;

	match.item.radio.click();
	if (!match.item.radio.checked) {
		setCheckboxValue(match.item.radio, true);
	}
	if (!match.item.radio.checked) {
		return null;
	}
	return match.item.labelText?.trim() || match.item.radio.value;
}

function decodeBase64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
	const binary = atob(base64);
	const buffer = new ArrayBuffer(binary.length);
	const bytes = new Uint8Array(buffer);
	for (let i = 0; i < binary.length; i += 1) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}

const DROPZONE_TARGET_SELECTOR =
	'[class*="dropzone" i], [class*="drop-zone" i], [data-testid*="dropzone" i], [data-automation-id*="dropzone" i], [data-dropzone]';

function findRemountedFileInput(
	container: Element | null,
	doc: Document | null,
	originalId: string,
	originalName: string | null,
): HTMLInputElement | null {
	if (container?.isConnected) {
		const candidates = queryDeepSelectorAll<HTMLInputElement>(
			container,
			'input[type="file"]:not([disabled])',
		);
		if (originalId) {
			const byId = candidates.find((el) => el.id === originalId);
			if (byId) return byId;
		}
		if (originalName) {
			const byName = candidates.find((el) => el.getAttribute("name") === originalName);
			if (byName) return byName;
		}
		if (candidates[0]) {
			return candidates[0];
		}
	}

	if (originalId && doc) {
		const byId = doc.getElementById(originalId);
		if (
			byId &&
			byId.tagName.toLowerCase() === "input" &&
			byId.getAttribute("type")?.toLowerCase() === "file" &&
			!byId.hasAttribute("disabled")
		) {
			return byId as HTMLInputElement;
		}
	}

	return null;
}

function resolveDropzoneEventTarget(input: HTMLInputElement): Element {
	const container = findAttachmentContainer(input);
	if (container) {
		const dropzone = queryDeepSelector(container, DROPZONE_TARGET_SELECTOR);
		if (dropzone && !dropzone.contains(input)) {
			return dropzone;
		}
	}
	return input;
}

function createDragEvent(
	win: Window & typeof globalThis,
	type: "dragenter" | "dragover" | "drop",
	dataTransfer: DataTransfer,
): Event {
	const DragEventCtor = (win as unknown as { DragEvent?: typeof DragEvent }).DragEvent;
	let event: Event;
	if (typeof DragEventCtor === "function") {
		try {
			event = new DragEventCtor(type, {
				bubbles: true,
				cancelable: true,
				dataTransfer,
			});
		} catch {
			event = new win.Event(type, { bubbles: true, cancelable: true });
		}
	} else {
		event = new win.Event(type, { bubbles: true, cancelable: true });
	}
	if (!("dataTransfer" in event) || !(event as DragEvent).dataTransfer) {
		try {
			Object.defineProperty(event, "dataTransfer", {
				value: dataTransfer,
				configurable: true,
			});
		} catch {
			// Ignore if non-configurable in this runtime
		}
	}
	return event;
}

const FILE_HELPER_TEXT_HINT_RE = /\b(?:upload|attach|example|e\.g\.|max|accept|format|allowed)\b/i;
const FILE_ATTACHMENT_EXT_RE = /\.(?:pdf|docx?|txt|rtf)\b/i;
const FILE_NAME_BOUNDARY_CHAR_RE = /[a-z0-9_.-]/i;
const FILE_UPLOAD_SETTLE_TIMEOUT_MS = 350;
const FILE_UPLOAD_SETTLE_POLL_MS = 40;
const CONTAINER_CHIP_CANDIDATE_SELECTOR = "span, p, div, a, li";
const CONTAINER_CHIP_IGNORE_SELECTOR =
	'input, label, [class*="help" i], [class*="hint" i], [class*="description" i], [class*="instruction" i]';

function normalizeFileBasename(raw: string): string {
	const trimmed = raw.trim().replace(/\s+/g, " ");
	if (!trimmed) return "";
	if (/^(?:[a-z]:\\|[\\/])/i.test(trimmed)) {
		const lastSlash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
		if (lastSlash >= 0) {
			return trimmed
				.slice(lastSlash + 1)
				.trim()
				.toLowerCase();
		}
	}
	return trimmed.replace(/^(?:[^\\/\s]+[\\/])+/, "").toLowerCase();
}

function matchesAttachmentFileName(actual: string, expected: string): boolean {
	const expBase = normalizeFileBasename(expected);
	const actBase = normalizeFileBasename(actual);
	if (!expBase || !actBase) return false;
	if (actBase === expBase) return true;

	if (actBase.length > expBase.length + 16) return false;
	if (!FILE_HELPER_TEXT_HINT_RE.test(expBase) && FILE_HELPER_TEXT_HINT_RE.test(actBase)) {
		return false;
	}

	let searchFrom = 0;
	while (searchFrom <= actBase.length - expBase.length) {
		const idx = actBase.indexOf(expBase, searchFrom);
		if (idx === -1) break;
		const before = idx > 0 ? (actBase[idx - 1] ?? "") : "";
		const after = actBase[idx + expBase.length] ?? "";
		const cleanBefore = !before || !FILE_NAME_BOUNDARY_CHAR_RE.test(before);
		const cleanAfter = !after || !FILE_NAME_BOUNDARY_CHAR_RE.test(after);
		if (cleanBefore && cleanAfter) {
			const prefix = actBase.slice(0, idx).trim();
			const suffix = actBase.slice(idx + expBase.length).trim();
			if (!FILE_ATTACHMENT_EXT_RE.test(prefix) && !FILE_ATTACHMENT_EXT_RE.test(suffix)) {
				return true;
			}
		}
		searchFrom = idx + 1;
	}
	return false;
}

function hasMatchingAttachmentChipInContainer(
	container: Element | null | undefined,
	targetFileName: string,
): boolean {
	if (!container?.isConnected || !targetFileName.trim()) {
		return false;
	}
	const explicitNames = getExplicitAttachmentChipNames(container);
	if (explicitNames.some((text) => matchesAttachmentFileName(text, targetFileName))) {
		return true;
	}
	const candidates = queryDeepSelectorAll<HTMLElement>(
		container,
		CONTAINER_CHIP_CANDIDATE_SELECTOR,
	);
	for (const node of candidates) {
		if (node.children.length > 2) continue;
		if (node.matches(CONTAINER_CHIP_IGNORE_SELECTOR)) continue;
		const chipName = readAttachmentChipFileName(node);
		if (chipName && matchesAttachmentFileName(chipName, targetFileName)) {
			return true;
		}
	}
	return false;
}

function inferAttachmentSection(
	input: HTMLInputElement,
	container: Element | null,
): "resume" | "coverLetter" | null {
	const hints = [
		input.id,
		input.getAttribute("name") ?? "",
		input.getAttribute("aria-label") ?? "",
		input.getAttribute("data-automation-id") ?? "",
		container?.getAttribute("data-automation-id") ?? "",
		container?.getAttribute("id") ?? "",
	]
		.join(" ")
		.toLowerCase();
	if (/\bcover[\s_-]*letter\b/i.test(hints)) {
		return "coverLetter";
	}
	if (/\bresume\b|\bcv\b/i.test(hints)) {
		return "resume";
	}
	return null;
}

function hasVerifiedFileAttachmentChip(
	doc: Document | null,
	container: Element | null | undefined,
	section: "resume" | "coverLetter" | null | undefined,
	targetFileName: string,
): boolean {
	if (!targetFileName.trim()) return false;
	if (hasMatchingAttachmentChipInContainer(container, targetFileName)) {
		return true;
	}
	if (!doc) return false;
	if (section === "coverLetter") {
		return hasScopedAttachmentChip(doc, {
			targetSectionRe: /\bcover\s*letter\b/i,
			otherSectionRe: /\bresume\b|\bcv\b/i,
			fileName: targetFileName,
		});
	}
	if (section === "resume") {
		return hasScopedAttachmentChip(doc, {
			targetSectionRe: /\bresume\b|\bcv\b/i,
			otherSectionRe: /\bcover\s*letter\b/i,
			fileName: targetFileName,
		});
	}
	return hasScopedAttachmentChip(doc, {
		targetSectionRe: /\bresume\b|\bcv\b|\bcover[\s_-]*letter\b/i,
		fileName: targetFileName,
	});
}

function attachFileAndDispatchEvents(
	input: HTMLInputElement,
	fileData: ResumeFilePayload,
): "attached" | "cleared_after_dispatch" | "rejected_before_dispatch" {
	const combined = fileData.base64Chunks.join("");
	if (!combined) return "rejected_before_dispatch";

	const targetFileName = fileData.fileName || "resume.pdf";
	const preDispatchContainer = findAttachmentContainer(input);
	const win = getWindow(input);
	const bytes = decodeBase64ToBytes(combined);
	const FileCtor = win.File ?? File;
	const DataTransferCtor = win.DataTransfer ?? DataTransfer;

	const file = new FileCtor([bytes], targetFileName, {
		type: fileData.mimeType || "application/pdf",
	});
	const dt = new DataTransferCtor();
	dt.items.add(file);
	input.files = dt.files;

	const assignedFileName = input.files?.[0]?.name ?? "";
	if (
		(input.files?.length ?? 0) === 0 ||
		!matchesAttachmentFileName(assignedFileName, targetFileName)
	) {
		return "rejected_before_dispatch";
	}

	const dropTarget = resolveDropzoneEventTarget(input);
	dropTarget.dispatchEvent(createDragEvent(win, "dragenter", dt));
	dropTarget.dispatchEvent(createDragEvent(win, "dragover", dt));
	dropTarget.dispatchEvent(createDragEvent(win, "drop", dt));

	input.dispatchEvent(new win.Event("input", { bubbles: true }));
	input.dispatchEvent(new win.Event("change", { bubbles: true }));

	const postFileName = input.files?.[0]?.name ?? "";
	if ((input.files?.length ?? 0) > 0 && matchesAttachmentFileName(postFileName, targetFileName)) {
		return "attached";
	}

	const postDispatchContainer = input.isConnected ? findAttachmentContainer(input) : null;
	if (
		hasMatchingAttachmentChipInContainer(postDispatchContainer, targetFileName) ||
		(preDispatchContainer !== postDispatchContainer &&
			hasMatchingAttachmentChipInContainer(preDispatchContainer, targetFileName))
	) {
		return "attached";
	}

	return "cleared_after_dispatch";
}

async function waitForFileUploadSettle(
	input: HTMLInputElement,
	container: Element | null,
	doc: Document | null,
	section: "resume" | "coverLetter" | null,
	targetFileName: string,
	signal?: AbortSignal,
): Promise<boolean> {
	const checkAttached = (): boolean => {
		const liveFileName = input.files?.[0]?.name ?? "";
		if (
			input.isConnected &&
			(input.files?.length ?? 0) > 0 &&
			matchesAttachmentFileName(liveFileName, targetFileName)
		) {
			return true;
		}
		const liveContainer = input.isConnected ? findAttachmentContainer(input) : null;
		if (hasVerifiedFileAttachmentChip(doc, liveContainer ?? container, section, targetFileName)) {
			return true;
		}
		if (
			container &&
			liveContainer &&
			container !== liveContainer &&
			hasMatchingAttachmentChipInContainer(container, targetFileName)
		) {
			return true;
		}
		return false;
	};

	if (signal?.aborted) return false;
	if (checkAttached()) return true;

	const mutationWaiter = doc ? createDomMutationWaiter(doc) : null;
	const deadline = Date.now() + FILE_UPLOAD_SETTLE_TIMEOUT_MS;
	try {
		while (!signal?.aborted) {
			if (checkAttached()) return true;
			const remaining = deadline - Date.now();
			if (remaining <= 0) break;
			if (mutationWaiter) {
				const mutated = await mutationWaiter.waitForMutation(
					Math.min(remaining, FILE_UPLOAD_SETTLE_POLL_MS),
					signal,
				);
				if (signal?.aborted) return false;
				if (mutated && checkAttached()) return true;
			} else {
				await sleep(Math.min(remaining, FILE_UPLOAD_SETTLE_POLL_MS), signal);
			}
		}
		return !signal?.aborted && checkAttached();
	} finally {
		mutationWaiter?.disconnect();
	}
}

export async function replaceOrAttachFile(
	input: HTMLInputElement,
	fileData: ResumeFilePayload,
	signal?: AbortSignal,
	options?: { forceReplace?: boolean; section?: "resume" | "coverLetter" },
): Promise<"attached" | "already_same" | "failed"> {
	const payloadDescriptor = {
		fileName: fileData.fileName || "resume.pdf",
		mimeType: fileData.mimeType || "application/pdf",
	};
	const initialAccept = input.getAttribute("accept") ?? input.accept ?? "";
	if (!isFileAcceptCompatible(initialAccept, payloadDescriptor)) {
		return "failed";
	}

	const forceReplace = options?.forceReplace === true;
	const targetName = payloadDescriptor.fileName.trim().toLowerCase();
	const currentInputFile = input.files?.[0]?.name?.trim().toLowerCase();
	if (!forceReplace && currentInputFile && currentInputFile === targetName) {
		return "already_same";
	}

	const container = findAttachmentContainer(input);
	const wasConnected = input.isConnected;
	const doc = input.ownerDocument;
	const originalId = input.id;
	const originalName = input.getAttribute("name");
	let targetInput: HTMLInputElement = input;

	if (container) {
		const chipTexts = getExplicitAttachmentChipNames(container);
		const matchesSameChip = chipTexts.some((text) =>
			matchesAttachmentFileName(text, payloadDescriptor.fileName),
		);
		if (!forceReplace && matchesSameChip) {
			return "already_same";
		}

		const hasOtherFile =
			Boolean(currentInputFile) ||
			matchesSameChip ||
			chipTexts.some((text) => FILE_ATTACHMENT_EXT_RE.test(text));
		if (hasOtherFile) {
			const removeBtn = queryDeepSelector<HTMLElement>(
				container,
				'button[aria-label*="remove" i], button[aria-label*="delete" i], button[aria-label*="clear" i], .remove-attachment, [class*="remove"]',
			);
			if (removeBtn) {
				removeBtn.click();
				await sleep(150, signal);
				if (wasConnected && !targetInput.isConnected) {
					const remounted = findRemountedFileInput(container, doc, originalId, originalName);
					if (remounted) {
						targetInput = remounted;
					}
				}
			}
		}
	}

	if (wasConnected && !targetInput.isConnected) {
		return "failed";
	}

	const targetAccept = targetInput.getAttribute("accept") ?? targetInput.accept ?? "";
	if (!isFileAcceptCompatible(targetAccept, payloadDescriptor)) {
		return "failed";
	}

	const activeContainer = findAttachmentContainer(targetInput) ?? container;
	const section = options?.section ?? inferAttachmentSection(targetInput, activeContainer);
	const dispatchStatus = attachFileAndDispatchEvents(targetInput, fileData);
	if (dispatchStatus === "attached") {
		return "attached";
	}
	if (dispatchStatus === "rejected_before_dispatch") {
		return "failed";
	}

	const settled = await waitForFileUploadSettle(
		targetInput,
		activeContainer,
		doc,
		section,
		payloadDescriptor.fileName,
		signal,
	);
	return settled ? "attached" : "failed";
}

export function attachPdfFromBase64(input: HTMLInputElement, fileData: ResumeFilePayload): boolean {
	return attachFileAndDispatchEvents(input, fileData) === "attached";
}

function resolveNullableBoolean(value: boolean | null): "Yes" | "No" | null {
	if (value === null) return null;
	return value ? "Yes" : "No";
}

function resolveNonEmptyString(value: string): string | null {
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : null;
}

function resolveActiveVariant(profile: CandidateProfile): ResumeVariant | null {
	if (profile.activeVariantId) {
		const matched = profile.variants.find((variant) => variant.id === profile.activeVariantId);
		if (matched) return matched;
	}
	return profile.variants[0] ?? null;
}

function resolveStructuredLocation(p: PersonalInfo): string | null {
	const structured = [p.city.trim(), p.state.trim(), p.country.trim()].filter(Boolean).join(", ");
	if (p.city.trim() || p.state.trim()) return structured;
	return resolveNonEmptyString(p.location) || structured || null;
}

function resolveProfileSkills(profile: CandidateProfile): string[] {
	const dedupe = (items: readonly string[]): string[] => {
		const seen = new Set<string>();
		const out: string[] = [];
		for (const item of items) {
			const trimmed = item.trim();
			if (!trimmed) continue;
			const key = trimmed.toLowerCase();
			if (seen.has(key)) continue;
			seen.add(key);
			out.push(trimmed);
		}
		return out;
	};

	const directSkills = dedupe(profile.skills);
	if (directSkills.length > 0) return directSkills;

	const activeVariant = profile.activeVariantId
		? profile.variants.find((variant) => variant.id === profile.activeVariantId)
		: undefined;
	return activeVariant ? dedupe(activeVariant.skills) : [];
}

function isWorkdayMultiselectControl(el: Element): boolean {
	return (
		el.getAttribute("data-automation-id")?.toLowerCase() === "multiselectinputcontainer" ||
		Boolean(el.closest('[data-automation-id="multiselectInputContainer"]'))
	);
}

const CANONICAL_FIELD_CATEGORY: Readonly<Record<CanonicalFieldKey, AutofillCategoryKey>> = {
	firstName: "contactPersonal",
	lastName: "contactPersonal",
	preferredName: "contactPersonal",
	fullName: "contactPersonal",
	email: "contactPersonal",
	phone: "contactPersonal",
	phoneCountryCode: "contactPersonal",
	pronouns: "contactPersonal",
	streetAddress: "contactPersonal",
	location: "contactPersonal",
	city: "contactPersonal",
	state: "contactPersonal",
	country: "contactPersonal",
	postalCode: "contactPersonal",
	linkedinUrl: "contactPersonal",
	githubUrl: "contactPersonal",
	portfolioUrl: "contactPersonal",
	websiteUrl: "contactPersonal",
	authorizedInUS: "workAuthEeo",
	authorizedWithoutSponsorship: "workAuthEeo",
	requiresSponsorship: "workAuthEeo",
	visaStatus: "workAuthEeo",
	willingToRelocate: "workAuthEeo",
	remotePreference: "workAuthEeo",
	noticePeriod: "workAuthEeo",
	salaryExpectation: "workAuthEeo",
	referralSource: "workAuthEeo",
	underNonCompete: "workAuthEeo",
	previouslyEmployed: "workAuthEeo",
	referredBy: "workAuthEeo",
	currentCompany: "experienceEducation",
	currentTitle: "experienceEducation",
	experienceLocation: "experienceEducation",
	experienceStartDate: "experienceEducation",
	experienceEndDate: "experienceEducation",
	experienceCurrent: "experienceEducation",
	experienceDescription: "experienceEducation",
	profileSummary: "experienceEducation",
	school: "experienceEducation",
	degree: "experienceEducation",
	fieldOfStudy: "experienceEducation",
	educationStartDate: "experienceEducation",
	educationEndDate: "experienceEducation",
	gpa: "experienceEducation",
	skills: "experienceEducation",
	gender: "workAuthEeo",
	hispanicLatino: "workAuthEeo",
	raceEthnicity: "workAuthEeo",
	veteranStatus: "workAuthEeo",
	disabilityStatus: "workAuthEeo",
	sexualOrientation: "workAuthEeo",
	resumeFile: "documents",
};

export function getCanonicalFieldCategory(
	canonicalKey: CanonicalFieldKey,
	entryIndex?: number | null,
): AutofillCategoryKey {
	if (canonicalKey === "location" && typeof entryIndex === "number") {
		return "experienceEducation";
	}
	return CANONICAL_FIELD_CATEGORY[canonicalKey];
}

export function resolveProfileValue(
	canonicalKey: CanonicalFieldKey,
	profile: CandidateProfile,
	entryIndex?: number | null,
	field?: FieldIdentity | null,
): string | null {
	const p = profile.personal;
	const w = profile.workAuthorization;
	const d = profile.applicationDefaults;
	const isRepeaterEntry = typeof entryIndex === "number";
	const resolvedIndex = isRepeaterEntry ? entryIndex : 0;
	const exp =
		Number.isInteger(resolvedIndex) && resolvedIndex >= 0
			? profile.experience[resolvedIndex]
			: undefined;
	const edu =
		Number.isInteger(resolvedIndex) && resolvedIndex >= 0
			? profile.education[resolvedIndex]
			: undefined;
	const eeo = profile.eeo;

	switch (canonicalKey) {
		case "firstName":
			return resolveNonEmptyString(p.firstName) || p.fullName.trim().split(/\s+/)[0] || null;
		case "lastName":
			return (
				resolveNonEmptyString(p.lastName) ||
				p.fullName.trim().split(/\s+/).slice(1).join(" ") ||
				null
			);
		case "preferredName":
			return (
				resolveNonEmptyString(p.preferredName) ||
				resolveNonEmptyString(p.firstName) ||
				p.fullName.trim().split(/\s+/)[0] ||
				null
			);
		case "fullName":
			return (
				resolveNonEmptyString(p.fullName) ||
				[p.firstName.trim(), p.lastName.trim()].filter(Boolean).join(" ") ||
				null
			);
		case "email":
			return resolveNonEmptyString(p.email);
		case "phone":
			return resolveNonEmptyString(p.phone);
		case "phoneCountryCode":
			return resolveNonEmptyString(p.phoneCountryCode);
		case "pronouns":
			return resolveNonEmptyString(p.pronouns);
		case "streetAddress":
			return resolveNonEmptyString(p.streetAddress) || resolveStructuredLocation(p);
		case "location": {
			if (isRepeaterEntry) {
				return exp ? resolveNonEmptyString(exp.location) : null;
			}
			return resolveStructuredLocation(p);
		}
		case "city":
			return resolveNonEmptyString(p.city);
		case "state":
			return resolveNonEmptyString(p.state);
		case "country":
			return resolveNonEmptyString(p.country);
		case "postalCode":
			return resolveNonEmptyString(p.postalCode);
		case "linkedinUrl":
			return resolveNonEmptyString(p.linkedinUrl);
		case "githubUrl":
			return resolveNonEmptyString(p.githubUrl);
		case "portfolioUrl":
			return resolveNonEmptyString(p.portfolioUrl) || resolveNonEmptyString(p.websiteUrl);
		case "websiteUrl":
			return resolveNonEmptyString(p.websiteUrl) || resolveNonEmptyString(p.portfolioUrl);
		case "authorizedInUS":
			if (isNonUsCountry(p.country) && (!field || !fieldExplicitlyMentionsUS(field))) {
				return null;
			}
			return resolveNullableBoolean(w.authorizedInUS);
		case "authorizedWithoutSponsorship": {
			if (isNonUsCountry(p.country) && (!field || !fieldExplicitlyMentionsUS(field))) {
				return null;
			}
			if (w.authorizedInUS === false || w.requiresSponsorship === true) {
				return "No";
			}
			if (w.authorizedInUS === true && w.requiresSponsorship === false) {
				return "Yes";
			}
			return null;
		}
		case "requiresSponsorship":
			if (isNonUsCountry(p.country) && (!field || !fieldExplicitlyMentionsUS(field))) {
				return null;
			}
			return resolveNullableBoolean(w.requiresSponsorship);
		case "visaStatus":
			return resolveNonEmptyString(w.visaStatus);
		case "willingToRelocate":
			return resolveNullableBoolean(w.willingToRelocate);
		case "remotePreference":
			return w.remotePreference || null;
		case "noticePeriod":
			return resolveNonEmptyString(w.noticePeriod);
		case "salaryExpectation":
			return (
				resolveNonEmptyString(d.salaryExpectation) || resolveNonEmptyString(w.salaryExpectation)
			);
		case "referralSource":
			return resolveNonEmptyString(d.referralSource);
		case "underNonCompete":
			return resolveNullableBoolean(d.underNonCompete);
		case "previouslyEmployed":
			return resolveNullableBoolean(d.previouslyEmployed);
		case "referredBy":
			return resolveNonEmptyString(d.referredBy);
		case "currentCompany":
			return exp ? resolveNonEmptyString(exp.company) : null;
		case "currentTitle":
			return exp ? resolveNonEmptyString(exp.title) : null;
		case "experienceLocation":
			return exp ? resolveNonEmptyString(exp.location) : null;
		case "experienceStartDate":
			return exp ? resolveNonEmptyString(exp.startDate) : null;
		case "experienceEndDate":
			return exp && !exp.current ? resolveNonEmptyString(exp.endDate) : null;
		case "experienceCurrent":
			return exp ? (exp.current ? "Yes" : "No") : null;
		case "experienceDescription": {
			if (!exp) return null;
			const lines: string[] = [];
			const summaryText = exp.summary.trim();
			if (summaryText) {
				lines.push(summaryText);
			}
			for (const bullet of exp.bullets) {
				const trimmed = bullet.trim();
				if (trimmed) {
					lines.push(trimmed);
				}
			}
			return lines.length > 0 ? lines.join("\n") : null;
		}
		case "profileSummary": {
			const activeVariant = resolveActiveVariant(profile);
			return (
				resolveNonEmptyString(activeVariant?.summary ?? "") ||
				resolveNonEmptyString(profile.experience[0]?.summary ?? "")
			);
		}
		case "school":
			return edu ? resolveNonEmptyString(edu.school) : null;
		case "degree":
			return edu ? resolveNonEmptyString(edu.degree) : null;
		case "fieldOfStudy":
			return edu ? resolveNonEmptyString(edu.fieldOfStudy) : null;
		case "educationStartDate":
			return edu ? resolveNonEmptyString(edu.startDate) : null;
		case "educationEndDate":
			return edu ? resolveNonEmptyString(edu.endDate) : null;
		case "gpa":
			return edu ? resolveNonEmptyString(edu.gpa) : null;
		case "skills": {
			const skills = resolveProfileSkills(profile);
			return skills.length > 0 ? skills.join(", ") : null;
		}
		case "gender":
			return resolveNonEmptyString(eeo.gender);
		case "hispanicLatino":
			return resolveNonEmptyString(eeo.hispanicLatino);
		case "raceEthnicity":
			return resolveNonEmptyString(eeo.raceEthnicity);
		case "veteranStatus":
			return resolveNonEmptyString(eeo.veteranStatus);
		case "disabilityStatus":
			return resolveNonEmptyString(eeo.disabilityStatus);
		case "sexualOrientation":
			return resolveNonEmptyString(eeo.sexualOrientation);
		case "resumeFile":
			return null;
	}
}

const DATE_CANONICAL_KEYS = new Set<CanonicalFieldKey>([
	"experienceStartDate",
	"experienceEndDate",
	"educationStartDate",
	"educationEndDate",
]);

const MONTH_NAME_MAP: Record<string, number> = {
	jan: 1,
	january: 1,
	feb: 2,
	february: 2,
	mar: 3,
	march: 3,
	apr: 4,
	april: 4,
	may: 5,
	jun: 6,
	june: 6,
	jul: 7,
	july: 7,
	aug: 8,
	august: 8,
	sep: 9,
	sept: 9,
	september: 9,
	oct: 10,
	october: 10,
	nov: 11,
	november: 11,
	dec: 12,
	december: 12,
};

export interface ParsedProfileDate {
	year: number;
	month: number | null;
	day: number | null;
}

function isValidDateParts(year: number, month: number | null, day: number | null): boolean {
	if (!Number.isInteger(year) || year < 1900 || year > 2100) return false;
	if (month !== null && (!Number.isInteger(month) || month < 1 || month > 12)) return false;
	if (day !== null && (!Number.isInteger(day) || day < 1 || day > 31)) return false;
	return true;
}

export function parseProfileDate(raw: string): ParsedProfileDate | null {
	const trimmed = raw.trim();
	if (!trimmed || /^(?:present|current|now)$/i.test(trimmed)) return null;

	// ISO: YYYY-MM-DD or YYYY/MM/DD or YYYY-MM or YYYY/MM
	const isoMatch = trimmed.match(/^(\d{4})[-/](\d{1,2})(?:[-/](\d{1,2}))?$/);
	if (isoMatch?.[1] && isoMatch[2]) {
		const year = Number.parseInt(isoMatch[1], 10);
		const month = Number.parseInt(isoMatch[2], 10);
		const day = isoMatch[3] ? Number.parseInt(isoMatch[3], 10) : null;
		return isValidDateParts(year, month, day) ? { year, month, day } : null;
	}

	// MM/YYYY or M/YYYY or MM-YYYY
	const mmYyyyMatch = trimmed.match(/^(\d{1,2})[-/](\d{4})$/);
	if (mmYyyyMatch?.[1] && mmYyyyMatch[2]) {
		const month = Number.parseInt(mmYyyyMatch[1], 10);
		const year = Number.parseInt(mmYyyyMatch[2], 10);
		return isValidDateParts(year, month, null) ? { year, month, day: null } : null;
	}

	// MM/DD/YYYY or M/D/YYYY
	const mmDdYyyyMatch = trimmed.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
	if (mmDdYyyyMatch?.[1] && mmDdYyyyMatch[2] && mmDdYyyyMatch[3]) {
		const month = Number.parseInt(mmDdYyyyMatch[1], 10);
		const day = Number.parseInt(mmDdYyyyMatch[2], 10);
		const year = Number.parseInt(mmDdYyyyMatch[3], 10);
		return isValidDateParts(year, month, day) ? { year, month, day } : null;
	}

	// Year-only: YYYY
	const yyyyMatch = trimmed.match(/^(\d{4})$/);
	if (yyyyMatch?.[1]) {
		const year = Number.parseInt(yyyyMatch[1], 10);
		return isValidDateParts(year, null, null) ? { year, month: null, day: null } : null;
	}

	// Month name + optional day + year: e.g. "May 2023", "Aug. 15, 2020"
	const monthNameMatch = trimmed.match(/^([a-zA-Z]+)\.?\s+(?:(\d{1,2}),?\s+)?(\d{4})$/);
	if (monthNameMatch?.[1] && monthNameMatch[3]) {
		const month = MONTH_NAME_MAP[monthNameMatch[1].toLowerCase()] ?? null;
		const day = monthNameMatch[2] ? Number.parseInt(monthNameMatch[2], 10) : null;
		const year = Number.parseInt(monthNameMatch[3], 10);
		if (month !== null && isValidDateParts(year, month, day)) {
			return { year, month, day };
		}
	}

	return null;
}

export function formatDateForField(
	raw: string,
	segment: DateSegment | null,
	kind: FieldKind,
	inputType?: string | null,
): string | null {
	const parsed = parseProfileDate(raw);
	if (!parsed) {
		return segment ? null : resolveNonEmptyString(raw);
	}

	const pad2 = (n: number) => String(n).padStart(2, "0");
	const normalizedInputType = inputType?.trim().toLowerCase() ?? "";

	if (kind === "date" && (normalizedInputType === "date" || normalizedInputType === "month")) {
		if (normalizedInputType === "month") {
			return parsed.month !== null ? `${parsed.year}-${pad2(parsed.month)}` : null;
		}
		const m = parsed.month ?? 1;
		const d = parsed.day ?? 1;
		return `${parsed.year}-${pad2(m)}-${pad2(d)}`;
	}

	if (segment === "year") {
		return String(parsed.year);
	}
	if (segment === "month") {
		return parsed.month !== null ? pad2(parsed.month) : null;
	}
	if (segment === "day") {
		return parsed.day !== null ? pad2(parsed.day) : null;
	}

	if (kind === "date") {
		const m = parsed.month ?? 1;
		const d = parsed.day ?? 1;
		return `${parsed.year}-${pad2(m)}-${pad2(d)}`;
	}

	if (kind === "number") {
		return String(parsed.year);
	}

	return resolveNonEmptyString(raw);
}

const EXPLICIT_TRUE_RE = /^(true|yes|1|checked|agree)$/i;
const EXPLICIT_FALSE_RE = /^(false|no|0)$/i;

export function parseExplicitBoolean(value: string): boolean | null {
	const trimmed = value.trim();
	if (EXPLICIT_TRUE_RE.test(trimmed)) return true;
	if (EXPLICIT_FALSE_RE.test(trimmed)) return false;
	return null;
}

export interface CheckboxFillResult {
	verified: boolean;
	resolvedIntent: boolean | null;
	isYesNoGroup: boolean;
}

function splitCheckboxTargetTokens(target: string): string[] {
	const trimmed = target.trim();
	if (!trimmed) return [];
	// Keep leading boolean-clause sentences like "Yes, I have a disability" or
	// "No, I do not have a disability" intact instead of splitting off a bare "Yes"/"No" token.
	if (/^(?:yes|no|true|false)\s*,/i.test(trimmed) && !/[;|]/.test(trimmed)) {
		return [trimmed];
	}
	const tokens = trimmed
		.split(/[,;|]+/)
		.map((part) => part.trim())
		.filter(Boolean);
	return tokens.length > 0 ? tokens : [trimmed];
}

function matchesSingleCheckboxToken(
	candidate: string,
	token: string,
	options?: { isEeoContext?: boolean },
): boolean {
	const trimmedCandidate = candidate.trim();
	const trimmedToken = token.trim();
	if (!trimmedCandidate || !trimmedToken) return false;
	if (hasTextPolarityConflict(trimmedToken, trimmedCandidate)) return false;

	const normToken = normalizeLabel(trimmedToken);
	const normCandidate = normalizeLabel(trimmedCandidate);
	if (
		(normToken !== "" && normCandidate === normToken) ||
		trimmedCandidate.toLowerCase() === trimmedToken.toLowerCase()
	) {
		return true;
	}

	const allowScoredMatch =
		options?.isEeoContext === true ||
		(normToken !== "" && normCandidate !== "" && hasEeoSynonymMatch(normToken, normCandidate)) ||
		(classifyOptionPolarity(trimmedToken) === "decline" &&
			classifyOptionPolarity(trimmedCandidate) === "decline");

	if (!allowScoredMatch) {
		return false;
	}

	return scoreOptionMatch(trimmedToken, trimmedCandidate) >= DEFAULT_OPTION_MATCH_THRESHOLD;
}

function getAccessibleLabelCandidates(doc: Document | null, el: Element): string[] {
	const candidates: string[] = [];
	const ariaLabel = el.getAttribute("aria-label")?.trim();
	if (ariaLabel) candidates.push(ariaLabel);

	const labelledBy = el.getAttribute("aria-labelledby");
	if (labelledBy && doc) {
		const texts = labelledBy
			.split(/\s+/)
			.map((refId) =>
				refId ? (findElementByIdInRoot(el, refId, doc)?.textContent?.trim() ?? "") : "",
			)
			.filter(Boolean);
		if (texts.length > 0) candidates.push(texts.join(" "));
	}

	const id = el.getAttribute("id");
	if (id && doc) {
		const labelFor = findLabelForInRoot(el, id, doc)?.textContent?.trim();
		if (labelFor) candidates.push(labelFor);
	}

	const wrappingLabel = el.closest("label")?.textContent?.trim();
	if (wrappingLabel) candidates.push(wrappingLabel);

	return candidates;
}

function resolveNativeCheckboxIntent(
	checkbox: HTMLInputElement,
	targetValue: string,
	options?: { doc?: Document; matchLabelOrValue?: boolean; isEeoContext?: boolean },
): boolean | null {
	const trimmed = targetValue.trim();
	const explicit = parseExplicitBoolean(trimmed);
	if (explicit !== null) return explicit;
	const matchLabelOrValue = options?.matchLabelOrValue ?? true;
	if (!matchLabelOrValue || !trimmed) return null;
	const doc = options?.doc ?? checkbox.ownerDocument;
	const tokens = splitCheckboxTargetTokens(trimmed);
	if (tokens.length === 0) return null;

	const visibleLabels: string[] = [];
	const accessibleCandidates = getAccessibleLabelCandidates(doc, checkbox);
	const labelText = getInputLabelText(doc, checkbox);
	const hasExplicitValueAttr = checkbox.hasAttribute("value");
	if (labelText && (accessibleCandidates.length > 0 || hasExplicitValueAttr)) {
		visibleLabels.push(labelText);
	}
	for (const candidate of accessibleCandidates) {
		if (candidate && !visibleLabels.includes(candidate)) {
			visibleLabels.push(candidate);
		}
	}

	const explicitValueAttr = hasExplicitValueAttr ? checkbox.value.trim() : "";
	const matchOptions = { isEeoContext: options?.isEeoContext };

	for (const token of tokens) {
		if (visibleLabels.some((label) => hasTextPolarityConflict(token, label))) {
			continue;
		}
		if (visibleLabels.some((label) => matchesSingleCheckboxToken(label, token, matchOptions))) {
			return true;
		}
		if (explicitValueAttr && matchesSingleCheckboxToken(explicitValueAttr, token, matchOptions)) {
			return true;
		}
	}
	return null;
}

const EEO_CANONICAL_KEYS: ReadonlySet<CanonicalFieldKey> = new Set([
	"gender",
	"hispanicLatino",
	"raceEthnicity",
	"veteranStatus",
	"disabilityStatus",
	"sexualOrientation",
]);

function resolveCheckboxGroupKey(
	el: Element,
	field: DetectedField,
	doc: Document,
	rootIds: Map<Node, number>,
): Element | string | null {
	const container = el.closest('fieldset, [role="group"]');
	if (container) {
		return container;
	}
	const rawName = (el.getAttribute("name") ?? field.name ?? "").trim();
	if (!rawName) {
		return null;
	}
	const scopeNode: Node = el.closest("form") ?? getTreeRoot(el, doc);
	let scopeId = rootIds.get(scopeNode);
	if (scopeId === undefined) {
		scopeId = rootIds.size + 1;
		rootIds.set(scopeNode, scopeId);
	}
	return `name:${scopeId}:${rawName.toLowerCase()}`;
}

function isCheckboxElementDisabled(el: Element): boolean {
	if (
		(el as HTMLInputElement).disabled ||
		el.hasAttribute("disabled") ||
		el.getAttribute("aria-disabled")?.toLowerCase() === "true"
	) {
		return true;
	}
	let parent = getParentOrHost(el);
	while (parent) {
		if (parent.tagName?.toUpperCase() === "FIELDSET" && parent.hasAttribute("disabled")) {
			return true;
		}
		parent = getParentOrHost(parent);
	}
	return false;
}

export function fillCheckboxControl(
	el: Element,
	targetValue: string,
	options?: { doc?: Document; matchLabelOrValue?: boolean; isEeoContext?: boolean },
): CheckboxFillResult {
	const yesnoGroup = el.closest(YESNO_GROUP_SELECTOR);
	if (isCheckboxElementDisabled(el)) {
		return { verified: false, resolvedIntent: null, isYesNoGroup: Boolean(yesnoGroup) };
	}

	const doc = options?.doc ?? el.ownerDocument;
	const matchLabelOrValue = options?.matchLabelOrValue ?? true;
	const trimmed = targetValue.trim();
	const explicit = parseExplicitBoolean(trimmed);

	if (el.getAttribute("role")?.toLowerCase() === "checkbox") {
		let shouldCheck: boolean | null = explicit;
		if (shouldCheck === null && matchLabelOrValue && trimmed) {
			const candidates = getAccessibleLabelCandidates(doc, el);
			const textContent = el.textContent?.trim();
			if (textContent && !candidates.includes(textContent)) candidates.push(textContent);
			const explicitValue =
				el.getAttribute("data-value")?.trim() || el.getAttribute("value")?.trim() || "";
			const tokens = splitCheckboxTargetTokens(trimmed);
			const matchOptions = { isEeoContext: options?.isEeoContext };
			for (const token of tokens) {
				if (candidates.some((candidate) => hasTextPolarityConflict(token, candidate))) {
					continue;
				}
				if (
					candidates.some((candidate) => matchesSingleCheckboxToken(candidate, token, matchOptions))
				) {
					shouldCheck = true;
					break;
				}
				if (explicitValue && matchesSingleCheckboxToken(explicitValue, token, matchOptions)) {
					shouldCheck = true;
					break;
				}
			}
		}
		if (shouldCheck === null) {
			return { verified: false, resolvedIntent: null, isYesNoGroup: false };
		}
		const isChecked = el.getAttribute("aria-checked") === "true";
		if (isChecked !== shouldCheck) {
			(el as HTMLElement).click();
		}
		const verified = (el.getAttribute("aria-checked") === "true") === shouldCheck;
		return { verified, resolvedIntent: verified ? shouldCheck : null, isYesNoGroup: false };
	}

	if (yesnoGroup) {
		if (explicit === null) {
			return { verified: false, resolvedIntent: null, isYesNoGroup: true };
		}
		const targetOption = explicit ? "yes" : "no";
		const yesnoBtn =
			yesnoGroup.querySelector<HTMLElement>(`button[data-option="${targetOption}"]`) ??
			Array.from(yesnoGroup.querySelectorAll<HTMLElement>("button")).find(
				(b) => normalizeLabel(b.textContent ?? "") === targetOption,
			) ??
			null;
		if (!yesnoBtn || isCheckboxElementDisabled(yesnoBtn)) {
			return { verified: false, resolvedIntent: null, isYesNoGroup: true };
		}
		yesnoBtn.click();
		const isNativeCheckbox =
			el.tagName.toLowerCase() === "input" &&
			(el.getAttribute("type") ?? "").toLowerCase() === "checkbox";
		const verified =
			yesnoBtn.getAttribute("aria-pressed") === "true" ||
			(isNativeCheckbox && (el as HTMLInputElement).checked === explicit);
		return { verified, resolvedIntent: verified ? explicit : null, isYesNoGroup: true };
	}

	if (
		el.tagName.toLowerCase() === "input" &&
		(el.getAttribute("type") ?? "").toLowerCase() === "checkbox"
	) {
		const checkbox = el as HTMLInputElement;
		const shouldCheck = resolveNativeCheckboxIntent(checkbox, targetValue, {
			doc: doc ?? undefined,
			matchLabelOrValue,
			isEeoContext: options?.isEeoContext,
		});
		if (shouldCheck === null) {
			return { verified: false, resolvedIntent: null, isYesNoGroup: false };
		}
		if (checkbox.checked !== shouldCheck) checkbox.click();
		if (checkbox.checked !== shouldCheck) setCheckboxValue(checkbox, shouldCheck);
		const verified = checkbox.checked === shouldCheck;
		return { verified, resolvedIntent: verified ? shouldCheck : null, isYesNoGroup: false };
	}

	return { verified: false, resolvedIntent: null, isYesNoGroup: false };
}

const STRICT_NUMERIC_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

function parseStrictNumericValue(raw: string): number | null {
	const trimmed = raw.trim();
	if (!trimmed) return null;
	const normalized = trimmed
		.replace(/^(?:USD|EUR|GBP|CAD|AUD)\s*/i, "")
		.replace(/\s*(?:USD|EUR|GBP|CAD|AUD)$/i, "")
		.replace(/[$€£¥,\s]/g, "");
	if (!STRICT_NUMERIC_RE.test(normalized)) return null;
	const parsed = Number(normalized);
	return Number.isFinite(parsed) ? parsed : null;
}

function resolveVerificationKind(
	fieldKind: FieldKind,
	dateSegment: DateSegment | null,
	isDateCanonicalKey: boolean,
	valueToApply: string | null,
): FieldKind {
	if (dateSegment !== null) {
		return fieldKind === "select" || fieldKind === "combobox" ? fieldKind : "number";
	}
	if (
		fieldKind === "text" &&
		isDateCanonicalKey &&
		valueToApply !== null &&
		parseProfileDate(valueToApply) !== null
	) {
		return "date";
	}
	return fieldKind;
}

export function sanitizeNumericValue(raw: string): string {
	const trimmed = raw.trim();
	const stripped = trimmed
		.replace(/^(?:USD|EUR|GBP|CAD|AUD)\s*/i, "")
		.replace(/\s*(?:USD|EUR|GBP|CAD|AUD)$/i, "")
		.replace(/[$€£¥,\s]/g, "");
	if (!stripped) return raw;
	const parsed = Number(stripped);
	return Number.isFinite(parsed) ? stripped : raw;
}

const MAX_REPEATER_ADD_CLICKS = 10;
const MAX_RESCAN_PASSES = 3;
const DEFAULT_REPEATER_TIMEOUT_MS = 1000;
const DEFAULT_RESCAN_TIMEOUT_MS = 350;
const RESCAN_SETTLE_QUIET_MS = 60;
const DOM_POLL_INTERVAL_MS = 25;
const CONDITIONAL_FIELD_KINDS = new Set<FieldKind>([
	"combobox",
	"select",
	"radio",
	"checkbox",
	"file",
]);

const RESCAN_OBSERVER_OPTIONS: MutationObserverInit = {
	childList: true,
	subtree: true,
	attributes: true,
	attributeFilter: ["hidden", "aria-hidden", "style", "class", "disabled"],
};

interface DomMutationWaiter {
	waitForMutation: (timeoutMs: number, signal?: AbortSignal) => Promise<boolean>;
	disconnect: () => void;
}

function createDomMutationWaiter(doc: Document): DomMutationWaiter | null {
	const ownerWindow = getWindow(doc);
	const ObserverCtor =
		typeof ownerWindow.MutationObserver === "function" ? ownerWindow.MutationObserver : null;
	const observeRoot = doc.body ?? doc.documentElement;
	if (!ObserverCtor || !observeRoot) {
		return null;
	}

	const observedRoots = new WeakSet<Node>();
	let disconnected = false;
	let hasPendingMutation = false;
	let pendingResolve: ((mutated: boolean) => void) | null = null;

	const observer = new ObserverCtor((mutations) => {
		if (disconnected) return;

		for (const record of mutations) {
			if (record.type !== "childList") continue;
			for (let i = 0; i < record.addedNodes.length; i += 1) {
				const node = record.addedNodes[i];
				if (node && node.nodeType === 1) {
					observeShadowRoots(
						observer,
						collectOpenShadowRoots(node as Element, MAX_SHADOW_DOM_DEPTH),
						observedRoots,
						RESCAN_OBSERVER_OPTIONS,
					);
				}
			}
		}

		if (pendingResolve) {
			const resolve = pendingResolve;
			pendingResolve = null;
			resolve(true);
		} else {
			hasPendingMutation = true;
		}
	});

	try {
		observedRoots.add(observeRoot);
		observer.observe(observeRoot, RESCAN_OBSERVER_OPTIONS);
	} catch {
		observer.disconnect();
		return null;
	}
	observeShadowRoots(
		observer,
		collectOpenShadowRoots(observeRoot, MAX_SHADOW_DOM_DEPTH),
		observedRoots,
		RESCAN_OBSERVER_OPTIONS,
	);

	return {
		waitForMutation(timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
			if (disconnected || signal?.aborted) {
				return Promise.resolve(false);
			}
			if (hasPendingMutation) {
				hasPendingMutation = false;
				return Promise.resolve(true);
			}
			if (timeoutMs <= 0) {
				return Promise.resolve(false);
			}

			return new Promise<boolean>((resolve) => {
				let settled = false;
				const finish = (mutated: boolean) => {
					if (settled) return;
					settled = true;
					clearTimeout(timer);
					signal?.removeEventListener("abort", onAbort);
					if (pendingResolve === onMutation) {
						pendingResolve = null;
					}
					resolve(mutated);
				};
				const onMutation = (mutated: boolean) => finish(mutated);
				const onAbort = () => finish(false);
				pendingResolve = onMutation;
				const timer = setTimeout(() => finish(false), timeoutMs);
				signal?.addEventListener("abort", onAbort, { once: true });
			});
		},
		disconnect() {
			if (disconnected) return;
			disconnected = true;
			observer.disconnect();
			if (pendingResolve) {
				const resolve = pendingResolve;
				pendingResolve = null;
				resolve(false);
			}
		},
	};
}

function getElementRetrySignature(el: Element): string {
	const tag = el.tagName.toLowerCase();
	if (tag === "select") {
		const selectEl = el as HTMLSelectElement;
		return `select:${Array.from(selectEl.options)
			.map((opt) => `${opt.value}=${opt.textContent?.trim() ?? ""}:${opt.disabled ? "1" : "0"}`)
			.join("|")}`;
	}
	if (el.getAttribute("role")?.toLowerCase() === "radiogroup") {
		const radios = Array.from(el.querySelectorAll('[role="radio"]'));
		return `radiogroup:${radios
			.map(
				(r) =>
					`${r.textContent?.trim() ?? ""}:${r.getAttribute("aria-disabled") === "true" ? "1" : "0"}`,
			)
			.join("|")}`;
	}
	const listboxId = el.getAttribute("aria-controls")?.trim();
	const listbox = listboxId && el.ownerDocument ? el.ownerDocument.getElementById(listboxId) : null;
	const listboxOptions = listbox
		? Array.from(listbox.querySelectorAll('[role="option"], .select__option'))
				.map((o) => o.textContent?.trim() ?? "")
				.join("|")
		: "";
	return `${tag}:${el.hasAttribute("disabled") ? "1" : "0"}:${el.getAttribute("placeholder") ?? ""}:${listboxOptions}`;
}

function isNodeVisible(el: Element): boolean {
	if (el.hasAttribute("disabled")) return false;
	return isElementVisible(el);
}

function countRenderedWorkdayRows(
	section: Element,
	prefix: "workExperience" | "education",
): number {
	const rowIndices = new Set<number>();
	const fieldPattern = new RegExp(`^(?:input-\\d+-)?${prefix}-(\\d+)--`, "i");
	const containerPattern = new RegExp(`^${prefix}-(\\d+)$`, "i");

	for (const el of Array.from(
		section.querySelectorAll(
			'input, textarea, select, [role="combobox"], button[aria-haspopup="listbox"]',
		),
	)) {
		if (!isNodeVisible(el)) continue;
		for (const candidate of [el.getAttribute("id"), el.getAttribute("name")]) {
			if (!candidate) continue;
			const match = candidate.match(fieldPattern);
			if (match?.[1]) {
				rowIndices.add(Number.parseInt(match[1], 10));
				break;
			}
		}
	}

	if (rowIndices.size === 0) {
		for (const el of Array.from(section.querySelectorAll("[data-automation-id]"))) {
			if (!isNodeVisible(el)) continue;
			const aid = el.getAttribute("data-automation-id") ?? "";
			const match = aid.match(containerPattern);
			if (match?.[1]) {
				rowIndices.add(Number.parseInt(match[1], 10));
			}
		}
	}

	return rowIndices.size;
}

function findVisibleWorkdayAddButton(section: Element): HTMLElement | null {
	const buttons = Array.from(section.querySelectorAll<HTMLElement>('button, [role="button"]'));
	for (const btn of buttons) {
		if (!isNodeVisible(btn)) continue;
		if (btn.getAttribute("aria-haspopup") === "listbox") continue;
		const automationId = (btn.getAttribute("data-automation-id") ?? "").trim();
		if (/^(?:add|add-button|addanother|add\s+another)$/i.test(automationId)) {
			return btn;
		}
		const label = (btn.getAttribute("aria-label") ?? btn.textContent ?? "").trim();
		if (/^add(?:\s+another)?(?:\s+(?:work\s+experience|education))?$/i.test(label)) {
			return btn;
		}
	}
	return null;
}

async function expandWorkdayRepeaters(
	doc: Document,
	profile: CandidateProfile,
	repeaterTimeoutMs: number,
	signal?: AbortSignal,
): Promise<boolean> {
	const specs: Array<{
		selector: string;
		prefix: "workExperience" | "education";
		targetCount: number;
	}> = [
		{
			selector: '[data-automation-id="workExperienceSection"]',
			prefix: "workExperience",
			targetCount: profile.experience.length,
		},
		{
			selector: '[data-automation-id="educationSection"]',
			prefix: "education",
			targetCount: profile.education.length,
		},
	];

	let expanded = false;
	const timeoutMs = Math.max(0, repeaterTimeoutMs);

	for (const spec of specs) {
		if (signal?.aborted) break;
		if (spec.targetCount <= 0) continue;

		const section = doc.querySelector(spec.selector);
		if (!section || !isNodeVisible(section)) continue;

		let renderedCount = countRenderedWorkdayRows(section, spec.prefix);
		let clicks = 0;

		while (
			renderedCount < spec.targetCount &&
			clicks < MAX_REPEATER_ADD_CLICKS &&
			!signal?.aborted
		) {
			const addBtn = findVisibleWorkdayAddButton(section);
			if (!addBtn) break;

			addBtn.click();
			clicks += 1;

			await Promise.resolve();
			let nextRenderedCount = countRenderedWorkdayRows(section, spec.prefix);
			const deadline = Date.now() + timeoutMs;

			while (nextRenderedCount <= renderedCount && !signal?.aborted) {
				const remaining = deadline - Date.now();
				if (remaining <= 0) break;
				await sleep(Math.min(DOM_POLL_INTERVAL_MS, remaining), signal);
				if (signal?.aborted) break;
				nextRenderedCount = countRenderedWorkdayRows(section, spec.prefix);
			}

			if (signal?.aborted || nextRenderedCount <= renderedCount) {
				break;
			}
			renderedCount = nextRenderedCount;
			expanded = true;
		}
	}

	return expanded;
}

export interface ValueMatchOptions {
	acceptedValues?: readonly string[];
	multiselectValues?: readonly string[];
	intendedValue?: string;
}

function normalizeCollapsedLower(raw: string): string {
	return raw.trim().replace(/\s+/g, " ").toLowerCase();
}

function parseParentheticalDisplay(raw: string): { base: string; code: string } | null {
	const collapsed = raw.trim().replace(/\s+/g, " ");
	const match = /^(.+?)\s*\(([^()]+)\)$/.exec(collapsed);
	if (!match) return null;
	const base = match[1]?.trim() ?? "";
	const code = match[2]?.trim() ?? "";
	if (!base || !code) return null;
	return { base, code };
}

function addAcceptedValue(target: string[], candidate: string | null | undefined): void {
	const trimmed = candidate?.trim();
	if (!trimmed) return;
	const norm = normalizeCollapsedLower(trimmed);
	if (!target.some((existing) => normalizeCollapsedLower(existing) === norm)) {
		target.push(trimmed);
	}
}

function collectRadioAcceptedValues(
	doc: Document,
	groupName: string,
	el: Element,
	applied: string,
): string[] {
	const accepted: string[] = [];
	addAcceptedValue(accepted, applied);

	if (
		el.getAttribute("role")?.toLowerCase() === "radiogroup" &&
		!el.querySelector('input[type="radio"]')
	) {
		const checked = Array.from(el.querySelectorAll<HTMLElement>('[role="radio"]')).find(
			(radio) => radio.getAttribute("aria-checked") === "true",
		);
		if (checked) {
			addAcceptedValue(accepted, checked.textContent);
			addAcceptedValue(accepted, checked.getAttribute("aria-label"));
			addAcceptedValue(accepted, checked.getAttribute("data-value"));
		}
		return accepted;
	}

	const fallbackRadio =
		el.tagName.toLowerCase() === "input" && el.getAttribute("type")?.toLowerCase() === "radio"
			? (el as HTMLInputElement)
			: null;
	const namedRadios = groupName ? queryNamedRadiosForElement(el, groupName, doc) : [];
	const radios = namedRadios.length > 0 ? namedRadios : fallbackRadio ? [fallbackRadio] : [];
	const checked = radios.find((radio) => radio.checked);
	if (checked) {
		const resolvedLabel = getInputLabelText(doc, checked);
		addAcceptedValue(accepted, resolvedLabel);
		if (checked.hasAttribute("value") || accepted.length === 0) {
			addAcceptedValue(accepted, checked.value);
		}
	}
	return accepted;
}

/**
 * Compares an intended value against the live DOM readback value, tolerating
 * harmless formatting such as trimmed/collapsed whitespace, case normalization,
 * phone punctuation masks, numeric formatting, and kind-aware canonical selection
 * metadata for combobox, select, and radio controls.
 */
export function valuesMatchAfterFill(
	expected: string,
	actual: string,
	kind: FieldKind,
	options?: ValueMatchOptions,
): boolean {
	const exp = expected.trim();
	const act = actual.trim();
	if (!exp) return true;
	if (!act) return false;

	if (kind === "select" || kind === "radio" || kind === "combobox") {
		if (hasTextPolarityConflict(exp, act)) return false;
		if (options?.intendedValue && hasTextPolarityConflict(options.intendedValue, act)) {
			return false;
		}
	}

	if (act === exp) return true;
	if (act.toLowerCase() === exp.toLowerCase()) return true;

	const expCollapsed = exp.replace(/\s+/g, " ");
	const actCollapsed = act.replace(/\s+/g, " ");
	if (expCollapsed.toLowerCase() === actCollapsed.toLowerCase()) return true;

	if (kind === "file") {
		return matchesAttachmentFileName(act, exp);
	}

	if (kind === "checkbox") {
		const expBool = parseExplicitBoolean(exp);
		const actBool = parseExplicitBoolean(act);
		return expBool !== null && actBool !== null && expBool === actBool;
	}

	if (kind === "number") {
		const expNum = parseStrictNumericValue(exp);
		const actNum = parseStrictNumericValue(act);
		return expNum !== null && actNum !== null && expNum === actNum;
	}

	if (kind === "date") {
		if (/^\d{1,4}$/.test(exp) && /^\d{1,4}$/.test(act)) {
			return Number.parseInt(exp, 10) === Number.parseInt(act, 10);
		}
		const expDate = parseProfileDate(exp);
		const actDate = parseProfileDate(act);
		if (
			expDate !== null &&
			actDate !== null &&
			expDate.year === actDate.year &&
			expDate.month === actDate.month &&
			expDate.day === actDate.day
		) {
			return true;
		}
		return false;
	}

	if (kind === "select" || kind === "radio" || kind === "combobox") {
		const normAct = normalizeCollapsedLower(act);
		const acceptedValues = options?.acceptedValues ?? [];
		for (const candidate of acceptedValues) {
			const normCandidate = normalizeCollapsedLower(candidate);
			if (normCandidate && normCandidate === normAct) {
				return true;
			}
		}

		if (kind === "combobox") {
			const explicitPills = options?.multiselectValues;
			if (explicitPills && explicitPills.length > 0) {
				const expSet = new Set(explicitPills.map(normalizeCollapsedLower).filter(Boolean));
				const actSet = new Set(act.split(",").map(normalizeCollapsedLower).filter(Boolean));
				if (
					expSet.size > 0 &&
					expSet.size === actSet.size &&
					Array.from(expSet).every((item) => actSet.has(item))
				) {
					return true;
				}
			} else if (exp.includes(",") && act.includes(",")) {
				const expItems = exp.split(",").map(normalizeCollapsedLower).filter(Boolean);
				const actItems = act.split(",").map(normalizeCollapsedLower).filter(Boolean);
				if (expItems.length >= 2 && actItems.length >= 2) {
					const expSet = new Set(expItems);
					const actSet = new Set(actItems);
					if (expSet.size === actSet.size && Array.from(expSet).every((item) => actSet.has(item))) {
						return true;
					}
				}
			}

			const candidates = [exp, ...acceptedValues];
			const parsedAct = parseParentheticalDisplay(act);
			for (const candidate of candidates) {
				const normCand = normalizeCollapsedLower(candidate);
				if (!normCand) continue;
				const parsedCand = parseParentheticalDisplay(candidate);
				if (parsedCand) {
					if (
						normAct === normalizeCollapsedLower(parsedCand.code) ||
						normAct === normalizeCollapsedLower(parsedCand.base)
					) {
						return true;
					}
				}
				if (parsedAct) {
					if (
						normCand === normalizeCollapsedLower(parsedAct.code) ||
						normCand === normalizeCollapsedLower(parsedAct.base)
					) {
						return true;
					}
				}
			}
		}

		return false;
	}

	const expDigits = exp.replace(/\D/g, "");
	const actDigits = act.replace(/\D/g, "");
	if (kind === "tel" || (expDigits.length >= 4 && /^[\d\s()+\-.,$]+$/.test(exp))) {
		if (expDigits.length > 0 && actDigits.length > 0) {
			if (expDigits === actDigits) return true;
			if (
				Math.min(expDigits.length, actDigits.length) >= 7 &&
				(expDigits.endsWith(actDigits) || actDigits.endsWith(expDigits))
			) {
				return true;
			}
		}
	}

	if (kind === "url") {
		const normUrl = (u: string) => u.toLowerCase().replace(/\/+$/, "");
		if (normUrl(exp) === normUrl(act)) return true;
	}

	return false;
}

function collectTruncatedFields(outcomes: readonly FieldFillOutcome[]): TruncatedFieldInfo[] {
	const truncated: TruncatedFieldInfo[] = [];
	for (const outcome of outcomes) {
		if (
			outcome.status === "filled" &&
			outcome.truncated &&
			typeof outcome.originalLength === "number" &&
			typeof outcome.maxLength === "number"
		) {
			truncated.push({
				fieldId: outcome.fieldId,
				label: outcome.label,
				originalLength: outcome.originalLength,
				maxLength: outcome.maxLength,
			});
		}
	}
	return truncated;
}

export function computeCompletionStatus(params: {
	filledCount: number;
	missingCount: number;
	truncatedCount: number;
	needsReviewCount?: number;
	manualFailureCount?: number;
	hasCaptcha: boolean;
	ignoreGate?: boolean;
}): FillCompletionStatus {
	if (params.hasCaptcha && !params.ignoreGate) return "blocked_captcha";
	if (params.filledCount === 0) return "empty";
	if (
		params.missingCount > 0 ||
		params.truncatedCount > 0 ||
		(params.needsReviewCount ?? 0) > 0 ||
		(params.manualFailureCount ?? 0) > 0
	) {
		return "partial";
	}
	return "complete";
}

export function shouldAutoLogApplication(
	result: Pick<FillFormResult, "filledCount" | "cancelled" | "hasCaptcha" | "missingFields"> &
		Partial<Pick<FillFormResult, "outcomes" | "truncatedFields">>,
	autoLogOnFill: boolean,
): boolean {
	const hasPendingReview = (result.outcomes ?? []).some(
		(outcome) =>
			outcome.status === "filled" && (Boolean(outcome.needsReview) || Boolean(outcome.truncated)),
	);
	const hasManualFailure = (result.outcomes ?? []).some(
		(outcome) => outcome.status === "needs_manual",
	);
	const hasTruncatedFields = (result.truncatedFields ?? []).length > 0;
	return (
		autoLogOnFill &&
		result.filledCount > 0 &&
		!result.cancelled &&
		!result.hasCaptcha &&
		result.missingFields.length === 0 &&
		!hasPendingReview &&
		!hasManualFailure &&
		!hasTruncatedFields
	);
}

function findMatchingPostField(
	original: DetectedField,
	postFields: readonly DetectedField[],
): DetectedField | undefined {
	if (original.selector) {
		const isStructuralSelector = original.selector.includes(" > ");
		const bySelector = postFields.find(
			(f) =>
				f.selector === original.selector &&
				(!isStructuralSelector ||
					(f.kind === original.kind && f.normalizedLabel === original.normalizedLabel)),
		);
		if (bySelector) return bySelector;
	}
	if (original.id) {
		const byId = postFields.find((f) => f.id === original.id && f.kind === original.kind);
		if (byId) return byId;
	}
	if (original.name) {
		const byName = postFields.find((f) => f.name === original.name && f.kind === original.kind);
		if (byName) return byName;
	}
	return postFields.find(
		(f) =>
			f.fieldId === original.fieldId &&
			f.kind === original.kind &&
			f.normalizedLabel === original.normalizedLabel &&
			(!original.id || f.id === original.id) &&
			(!original.name || f.name === original.name),
	);
}

/**
 * Deterministically fills an ATS form using profile, dictionary, and resume file.
 * Never auto-submits any form.
 */
export async function fillForm(
	doc: Document,
	url: string,
	options: FillFormOptions,
): Promise<FillFormResult> {
	const {
		profile,
		dictionary = [],
		resumeFile: initialResumeFile = null,
		coverLetterFile: initialCoverLetterFile = null,
		loadDocumentFile,
		coverLetterText = null,
		overwriteExisting = false,
		replaceDocuments = false,
		ignoreGate = false,
		enabledCategories,
		delayRangeMs = [60, 140],
		comboboxTimeoutMs = 1500,
		signal,
		frameId = 0,
		applyHighlights = true,
		scrollToFirstMissing = true,
		initialSummary,
		onProgress,
	} = options;

	const effectiveCategories: AutofillCategories = {
		...DEFAULT_AUTOFILL_CATEGORIES,
		...enabledCategories,
	};
	let resumeFile = initialResumeFile;
	let coverLetterFile = initialCoverLetterFile;
	const lazyDocumentLoaded = new Set<"resume" | "cover_letter">();
	const resolvedCoverLetterText =
		resolveNonEmptyString(coverLetterText ?? "") ||
		resolveNonEmptyString(resolveActiveVariant(profile)?.coverLetterText ?? "");

	if (applyHighlights) {
		clearFieldHighlights(doc);
	}

	// If Greenhouse/ATS unmounted the resume or cover letter <input type="file"> while showing an attached filename + "×",
	// only clear existing chips when overwriting existing values or explicitly replacing documents, using the shared Shadow-DOM-aware helper.
	let removedExistingAttachment = false;
	if (effectiveCategories.documents && (overwriteExisting || replaceDocuments)) {
		let clearedAny = false;
		if (resumeFile?.fileName) {
			const clearedResume = clearScopedAttachmentChip(doc, {
				targetSectionRe: /\bresume\b|\bcv\b/i,
				otherSectionRe: /\bcover\s*letter\b/i,
				skipIfMatchesFileName: resumeFile.fileName,
			});
			if (clearedResume) {
				clearedAny = true;
			}
		}
		if (coverLetterFile?.fileName) {
			const clearedCoverLetter = clearScopedAttachmentChip(doc, {
				targetSectionRe: /\bcover\s*letter\b/i,
				otherSectionRe: /\bresume\b|\bcv\b/i,
				skipIfMatchesFileName: coverLetterFile.fileName,
			});
			if (clearedCoverLetter) {
				clearedAny = true;
			}
		}
		if (clearedAny) {
			await sleep(250, signal);
			removedExistingAttachment = true;
		}
	}

	let summary =
		initialSummary && !removedExistingAttachment ? initialSummary : distillDom(doc, url, frameId);
	const adapter = detectAdapter(url, doc);

	if (adapter.platform === "workday" && effectiveCategories.experienceEducation) {
		const repeaterTimeoutMs = options.repeaterTimeoutMs ?? DEFAULT_REPEATER_TIMEOUT_MS;
		const didExpand = await expandWorkdayRepeaters(doc, profile, repeaterTimeoutMs, signal);
		if (signal?.aborted) {
			return {
				filledCount: 0,
				totalCount: summary.fields.length,
				missingFields: [],
				cancelled: true,
				hasCaptcha: summary.hasCaptcha,
				outcomes: [],
				matchedDictionaryEntryIds: [],
				truncatedFields: [],
				completionStatus: summary.hasCaptcha && !ignoreGate ? "blocked_captcha" : "empty",
				undoSnapshots: [],
			};
		}
		if (didExpand) {
			summary = distillDom(doc, url, frameId);
		}
	}

	const outcomes: FieldFillOutcome[] = [];
	const missingFields: DetectedField[] = [];
	const skippedByCategoryFieldIds = new Set<string>();
	const reconciledSkippedCheckboxFieldIds = new Set<string>();
	const checkboxGroupRootIds = new Map<Node, number>();
	interface CheckboxGroupMember {
		field: DetectedField;
		element: Element;
		source: FillSource;
		resolvedIntent: boolean | null;
		verified: boolean;
		explicitBoolean: boolean;
	}
	const checkboxGroupsByKey = new Map<Element | string, Map<Element, CheckboxGroupMember>>();
	const fieldById = new Map<string, DetectedField>(summary.fields.map((f) => [f.fieldId, f]));
	const settledElements = new Set<Element>();
	const seenElements = new Set<Element>();
	for (const field of summary.fields) {
		const el = field.selector ? queryDeepSelector(doc, field.selector) : null;
		if (el) {
			seenElements.add(el);
		}
	}
	const attemptedUnfilled = new Map<
		Element,
		{ signature: string; status: "needs_manual" | "unmatched"; retried: boolean }
	>();
	const outcomeIndexByElement = new Map<Element, number>();
	const yesnoFieldIds = new Set<string>();
	const checkboxIntentByFieldId = new Map<string, boolean>();
	const verificationKindByFieldId = new Map<string, FieldKind>();
	const auditMetaByFieldId = new Map<string, ValueMatchOptions>();
	const multiselectAuditByFieldId = new Map<
		string,
		{
			preFillChips: string[];
			requestedSkills: string[];
			appliedSkills: string[];
		}
	>();
	const fileUploadAuditByFieldId = new Map<
		string,
		{
			container: Element | null;
			section: "resume" | "coverLetter";
		}
	>();
	const undoSnapshots: FieldUndoSnapshot[] = [];
	const filledSelectors: string[] = [];
	const reviewSelectors: string[] = [];
	let filledCount = 0;
	let completed = 0;
	let total = summary.fields.length;

	const pushFieldOutcome = (
		field: DetectedField,
		outcome: Omit<FieldFillOutcome, "fieldId" | "selector" | "label">,
		element?: Element | null,
	): void => {
		const entry: FieldFillOutcome = {
			fieldId: field.fieldId,
			...(field.selector ? { selector: field.selector } : {}),
			label: field.label,
			...outcome,
		};
		if (element) {
			const existingIdx = outcomeIndexByElement.get(element);
			if (existingIdx !== undefined) {
				outcomes[existingIdx] = entry;
				return;
			}
			outcomeIndexByElement.set(element, outcomes.length);
		}
		outcomes.push(entry);
	};

	const recordCategorySkippedOutcome = (
		field: DetectedField,
		category: AutofillCategoryKey,
		element?: Element | null,
	): void => {
		if (element) {
			settledElements.add(element);
			attemptedUnfilled.delete(element);
		}
		skippedByCategoryFieldIds.add(field.fieldId);
		pushFieldOutcome(
			field,
			{
				status: "skipped",
				source: "none",
				skippedCategory: category,
			},
			element,
		);
		completed += 1;
	};

	const recordUnmatchedOutcome = (field: DetectedField, element?: Element | null): void => {
		if (element) {
			const prev = attemptedUnfilled.get(element);
			attemptedUnfilled.set(element, {
				signature: getElementRetrySignature(element),
				status: "unmatched",
				retried: prev !== undefined,
			});
		}
		if (field.required) missingFields.push(field);
		pushFieldOutcome(
			field,
			{
				status: "unmatched",
				source: "none",
			},
			element,
		);
	};

	const recordNeedsManualOutcome = (
		field: DetectedField,
		attentionReason: AttentionReason = "needs_manual",
		element?: Element | null,
	): void => {
		if (element) {
			const prev = attemptedUnfilled.get(element);
			attemptedUnfilled.set(element, {
				signature: getElementRetrySignature(element),
				status: "needs_manual",
				retried: prev !== undefined,
			});
		}
		if (field.required) missingFields.push(field);
		pushFieldOutcome(
			field,
			{
				status: "needs_manual",
				source: "none",
				attentionReason,
			},
			element,
		);
	};

	const reconcileCheckboxGroups = (): void => {
		const downgradeSiblingToSkipped = (member: CheckboxGroupMember): void => {
			const idx = outcomeIndexByElement.get(member.element);
			if (idx === undefined) return;
			const outcome = outcomes[idx];
			if (!outcome || (outcome.status !== "needs_manual" && outcome.status !== "skipped")) return;
			outcome.status = "skipped";
			outcome.source = member.source;
			outcome.attentionReason = undefined;
			attemptedUnfilled.delete(member.element);
			settledElements.add(member.element);
			reconciledSkippedCheckboxFieldIds.add(member.field.fieldId);
			for (let i = missingFields.length - 1; i >= 0; i -= 1) {
				if (missingFields[i]?.fieldId === member.field.fieldId) {
					missingFields.splice(i, 1);
				}
			}
		};

		for (const membersMap of checkboxGroupsByKey.values()) {
			const members = Array.from(membersMap.values());
			if (members.length < 2) continue;

			const hasVerifiedCheckedSibling = members.some(
				(member) => member.verified && member.resolvedIntent === true,
			);

			if (hasVerifiedCheckedSibling) {
				for (const member of members) {
					if (member.resolvedIntent === null && !member.explicitBoolean) {
						downgradeSiblingToSkipped(member);
					}
				}
				continue;
			}

			// Unmatched multi-checkbox group: keep only the first needs_manual or required skipped
			// sibling flagged so the group is highlighted once instead of every sibling separately.
			let keptRepresentative = false;
			for (const member of members) {
				if (member.resolvedIntent !== null || member.explicitBoolean) continue;
				const idx = outcomeIndexByElement.get(member.element);
				if (idx === undefined) continue;
				const status = outcomes[idx]?.status;
				const isUnmatchedCandidate =
					status === "needs_manual" || (status === "skipped" && member.field.required);
				if (!isUnmatchedCandidate) continue;
				if (!keptRepresentative) {
					keptRepresentative = true;
					continue;
				}
				downgradeSiblingToSkipped(member);
			}
		}
	};

	const finalizeResult = (
		cancelled: boolean,
		overrides?: {
			filledCount: number;
			totalCount?: number;
			missingFields: DetectedField[];
			hasCaptcha: boolean;
			filledSelectors: string[];
			reviewSelectors: string[];
			manualFailureSelectors?: string[];
			postScan?: FrameScanSummary;
		},
	): FillFormResult => {
		const finalFilledCount = overrides ? overrides.filledCount : filledCount;
		const finalTotalCount =
			overrides?.totalCount !== undefined
				? Math.max(overrides.totalCount, finalFilledCount)
				: overrides?.postScan
					? Math.max(overrides.postScan.fields.length, finalFilledCount)
					: Math.max(total, finalFilledCount);
		const finalMissingFields = overrides ? overrides.missingFields : missingFields;
		const finalHasCaptcha = overrides ? overrides.hasCaptcha : summary.hasCaptcha;
		const finalFilledSelectors = overrides ? overrides.filledSelectors : filledSelectors;
		const finalReviewSelectors = overrides ? overrides.reviewSelectors : reviewSelectors;
		const finalManualFailureSelectors =
			overrides?.manualFailureSelectors ??
			outcomes
				.filter((outcome) => outcome.status === "needs_manual")
				.map((outcome) => outcome.selector ?? fieldById.get(outcome.fieldId)?.selector)
				.filter((selector): selector is string => Boolean(selector));
		const finalMissingSelectors = Array.from(
			new Set([
				...finalMissingFields.map((f) => f.selector).filter(Boolean),
				...finalManualFailureSelectors,
			]),
		);
		const truncatedFields = collectTruncatedFields(outcomes);
		const needsReviewCount = outcomes.filter(
			(outcome) => outcome.status === "filled" && Boolean(outcome.needsReview),
		).length;
		const manualFailureCount = outcomes.filter(
			(outcome) => outcome.status === "needs_manual",
		).length;
		const completionStatus = computeCompletionStatus({
			filledCount: finalFilledCount,
			missingCount: finalMissingFields.length,
			truncatedCount: truncatedFields.length,
			needsReviewCount,
			manualFailureCount,
			hasCaptcha: finalHasCaptcha,
			ignoreGate,
		});

		if (
			applyHighlights &&
			(finalFilledSelectors.length > 0 ||
				finalReviewSelectors.length > 0 ||
				finalMissingSelectors.length > 0)
		) {
			applyFieldHighlights(doc, {
				filledSelectors: finalFilledSelectors,
				reviewSelectors: finalReviewSelectors,
				missingSelectors: finalMissingSelectors,
			});
		}
		if (scrollToFirstMissing && !cancelled && finalMissingFields.length > 0) {
			const firstMissing = finalMissingFields[0];
			if (firstMissing?.selector) {
				try {
					const rawEl = queryDeepSelector<HTMLElement>(doc, firstMissing.selector);
					const targetEl = rawEl ? (resolveHighlightTarget(rawEl) ?? rawEl) : null;
					if (targetEl && typeof targetEl.scrollIntoView === "function") {
						targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
					}
				} catch {
					// Ignore invalid selector or unsupported scrollIntoView
				}
			}
		}
		const matchedDictionaryEntryIds = Array.from(
			new Set(
				outcomes
					.filter(
						(outcome) =>
							outcome.status === "filled" &&
							outcome.source === "dictionary" &&
							typeof outcome.dictionaryEntryId === "string" &&
							outcome.dictionaryEntryId.length > 0,
					)
					.map((outcome) => outcome.dictionaryEntryId as string),
			),
		);
		return {
			filledCount: finalFilledCount,
			totalCount: finalTotalCount,
			missingFields: finalMissingFields,
			truncatedFields,
			completionStatus,
			cancelled,
			hasCaptcha: finalHasCaptcha,
			outcomes,
			matchedDictionaryEntryIds,
			undoSnapshots,
			...(overrides?.postScan ? { postScan: overrides.postScan } : {}),
		};
	};

	const dictionaryIndex = createDictionaryIndex(dictionary);
	let currentFields: DetectedField[] = summary.fields;
	for (let pass = 1; pass <= MAX_RESCAN_PASSES; pass += 1) {
		let filledConditionalInPass = false;

		for (const field of currentFields) {
			if (signal?.aborted) {
				return finalizeResult(true);
			}

			onProgress?.({ completed, total, currentLabel: field.label || field.name });

			const el = field.selector ? queryDeepSelector(doc, field.selector) : null;

			// Respect existing values unless overwriteExisting is enabled (file inputs check filename match below)
			if (field.filled && !overwriteExisting && field.kind !== "file") {
				if (el) {
					settledElements.add(el);
					attemptedUnfilled.delete(el);
				}
				pushFieldOutcome(
					field,
					{
						status: "skipped",
						source: "manual",
					},
					el,
				);
				completed += 1;
				continue;
			}

			if (!el) {
				recordUnmatchedOutcome(field);
				completed += 1;
				continue;
			}

			// 1. File input handling (Resume PDF & paired Cover Letter — smart swap on variant change)
			if (field.kind === "file") {
				if (!effectiveCategories.documents) {
					recordCategorySkippedOutcome(field, "documents", el);
					continue;
				}
				const canonicalKey = adapter.resolveCanonicalKey(field, el);
				const isCoverLetter =
					(field.fileCategory ??
						classifyFileField(field, { ancestorTokens: collectFileAncestorTokens(el) })) ===
					"cover_letter";
				const targetSection: "resume" | "coverLetter" | null =
					canonicalKey === "resumeFile" ? "resume" : isCoverLetter ? "coverLetter" : null;
				let targetPayload =
					targetSection === "resume"
						? resumeFile
						: targetSection === "coverLetter"
							? coverLetterFile
							: null;

				if (!targetPayload && targetSection && loadDocumentFile) {
					const documentKind = targetSection === "resume" ? "resume" : "cover_letter";
					if (!lazyDocumentLoaded.has(documentKind)) {
						lazyDocumentLoaded.add(documentKind);
						const loaded = await loadDocumentFile(documentKind);
						if (signal?.aborted) {
							return finalizeResult(true);
						}
						if (documentKind === "resume") {
							resumeFile = loaded;
						} else {
							coverLetterFile = loaded;
						}
						targetPayload = loaded;
					}
				}

				if (targetPayload && targetSection) {
					const snapshot = captureFieldSnapshot(doc, field, el);
					const attachmentContainer = findAttachmentContainer(el);
					const fileRes = await replaceOrAttachFile(el as HTMLInputElement, targetPayload, signal, {
						forceReplace: overwriteExisting || replaceDocuments,
						section: targetSection,
					});
					if (fileRes === "attached") {
						settledElements.add(el);
						attemptedUnfilled.delete(el);
						if (CONDITIONAL_FIELD_KINDS.has(field.kind)) {
							filledConditionalInPass = true;
						}
						fileUploadAuditByFieldId.set(field.fieldId, {
							container: attachmentContainer,
							section: targetSection,
						});
						filledCount += 1;
						undoSnapshots.push(snapshot);
						filledSelectors.push(field.selector);
						pushFieldOutcome(
							field,
							{
								status: "filled",
								source: "resume",
								valueApplied: targetPayload.fileName,
							},
							el,
						);
					} else if (fileRes === "already_same") {
						settledElements.add(el);
						attemptedUnfilled.delete(el);
						pushFieldOutcome(
							field,
							{
								status: "skipped",
								source: "resume",
							},
							el,
						);
					} else {
						recordNeedsManualOutcome(field, "needs_manual", el);
					}
				} else if (!field.filled) {
					recordUnmatchedOutcome(field, el);
				}
				completed += 1;
				await sleep(randomDelayMs(delayRangeMs), signal);
				continue;
			}

			// 2. Resolve value: Repeater fields use indexed Profile only; standalone fields use Dictionary (Tier 1 exact / Tier 2 alias) -> Adapter Canonical Profile -> Dictionary (Tier 3 keyword)
			let valueToApply: string | null = null;
			let source: FillSource = "none";
			let matchTier: MatchTier | null = null;
			let matchConfidence: number | null = null;
			let needsReview = false;
			let matchedDictionaryEntryId: string | undefined;
			let dateSegment: DateSegment | null = null;
			let verificationKind: FieldKind = field.kind;

			const canonicalKey = validateCanonicalKeyForField(
				adapter.resolveCanonicalKey(field, el),
				field,
			);
			const repeaterIndex = adapter.resolveRepeaterIndex?.(field, el) ?? null;
			const resolvedCanonicalKey: CanonicalFieldKey | null = canonicalKey;
			const canonicalCategory = canonicalKey
				? getCanonicalFieldCategory(canonicalKey, repeaterIndex)
				: null;
			const isCoverLetterText = canonicalKey === null && isCoverLetterTextField(field);

			const disabledCategory: AutofillCategoryKey | null =
				canonicalCategory && !effectiveCategories[canonicalCategory]
					? canonicalCategory
					: field.isEeo && !effectiveCategories.workAuthEeo
						? "workAuthEeo"
						: null;
			if (disabledCategory) {
				recordCategorySkippedOutcome(field, disabledCategory, el);
				continue;
			}

			const dictMatch =
				repeaterIndex === null
					? matchDictionaryEntryWithIndex(field, dictionaryIndex, adapter, el)
					: null;
			const isHighConfidenceDictMatch = dictMatch !== null && dictMatch.tier !== "keyword";
			if (isHighConfidenceDictMatch && effectiveCategories.customQa) {
				valueToApply = dictMatch.entry.answerValue;
				source = "dictionary";
				matchTier = dictMatch.tier;
				matchConfidence = dictMatch.confidence;
				needsReview = isUncertainMatch(dictMatch.tier, dictMatch.confidence);
				matchedDictionaryEntryId = dictMatch.entry.id;
			} else {
				if (canonicalKey) {
					const profileVal = resolveProfileValue(canonicalKey, profile, repeaterIndex, field);
					if (profileVal !== null && profileVal !== "") {
						valueToApply = profileVal;
						source = "profile";
						matchConfidence = 1.0;
						needsReview = false;
					}
				}
				if ((valueToApply === null || valueToApply === "") && isCoverLetterText) {
					if (effectiveCategories.documents) {
						if (resolvedCoverLetterText) {
							valueToApply = resolvedCoverLetterText;
							source = "resume";
							matchConfidence = 1.0;
							needsReview = false;
						}
					} else if (!dictMatch) {
						recordCategorySkippedOutcome(field, "documents", el);
						continue;
					}
				}
				if ((valueToApply === null || valueToApply === "") && dictMatch) {
					if (effectiveCategories.customQa) {
						valueToApply = dictMatch.entry.answerValue;
						source = "dictionary";
						matchTier = dictMatch.tier;
						matchConfidence = dictMatch.confidence;
						needsReview = isUncertainMatch(dictMatch.tier, dictMatch.confidence);
						matchedDictionaryEntryId = dictMatch.entry.id;
					} else {
						recordCategorySkippedOutcome(field, "customQa", el);
						continue;
					}
				}
			}

			if (valueToApply !== null && valueToApply !== "") {
				const htmlInputType =
					el.tagName.toLowerCase() === "input"
						? (el.getAttribute("type") ?? "text").toLowerCase()
						: null;
				const isNativeDateControl =
					field.kind === "date" || htmlInputType === "date" || htmlInputType === "month";
				const isDateCanonicalKey =
					resolvedCanonicalKey !== null && DATE_CANONICAL_KEYS.has(resolvedCanonicalKey);
				dateSegment = isNativeDateControl
					? null
					: isDateCanonicalKey
						? (adapter.resolveDateSegment?.(field, el) ?? resolveGenericDateSegment(field, el))
						: (adapter.resolveDateSegment?.(field, el) ?? null);
				if (
					field.kind === "date" ||
					dateSegment !== null ||
					(source === "profile" && isDateCanonicalKey)
				) {
					const shouldFormat =
						source === "profile" ||
						field.kind === "date" ||
						parseProfileDate(valueToApply) !== null;
					if (shouldFormat) {
						valueToApply = formatDateForField(valueToApply, dateSegment, field.kind, htmlInputType);
					}
				}
				verificationKind = resolveVerificationKind(
					field.kind,
					dateSegment,
					isDateCanonicalKey,
					valueToApply,
				);
				verificationKindByFieldId.set(field.fieldId, verificationKind);
			}

			if (valueToApply === null || valueToApply === "") {
				recordUnmatchedOutcome(field, el);
				completed += 1;
				continue;
			}

			// Apply maxLength truncation only for scalar text controls and track truncation metadata
			let truncated = false;
			let originalLength: number | undefined;
			if (
				SCALAR_MAX_LENGTH_FIELD_KINDS.has(field.kind) &&
				field.maxLength !== null &&
				field.maxLength > 0 &&
				valueToApply.length > field.maxLength
			) {
				originalLength = valueToApply.length;
				valueToApply = valueToApply.slice(0, field.maxLength);
				truncated = true;
				needsReview = true;
			}
			const truncationMeta =
				truncated && originalLength !== undefined && field.maxLength
					? { truncated: true, originalLength, maxLength: field.maxLength }
					: {};
			const filledAttentionReason: AttentionReason | undefined = truncated
				? "truncated"
				: needsReview
					? "uncertain"
					: undefined;
			const filledAttentionMeta = filledAttentionReason
				? { attentionReason: filledAttentionReason }
				: {};

			// 3. Dispatch field-kind-specific fill with per-control DOM readback
			const snapshot = captureFieldSnapshot(doc, field, el);
			let fieldFilled = false;
			const recordFilledOutcome = (
				valueApplied: string,
				overrides?: {
					needsReview?: boolean;
					attentionMeta?: { attentionReason?: AttentionReason };
				},
			): void => {
				const effectiveNeedsReview = overrides?.needsReview ?? needsReview;
				const effectiveAttentionMeta = overrides?.attentionMeta ?? filledAttentionMeta;
				fieldFilled = true;
				settledElements.add(el);
				attemptedUnfilled.delete(el);
				filledCount += 1;
				undoSnapshots.push(snapshot);
				if (effectiveNeedsReview) {
					reviewSelectors.push(field.selector);
				} else {
					filledSelectors.push(field.selector);
				}
				pushFieldOutcome(
					field,
					{
						status: "filled",
						source,
						valueApplied,
						matchTier,
						matchConfidence,
						needsReview: effectiveNeedsReview,
						...(matchedDictionaryEntryId ? { dictionaryEntryId: matchedDictionaryEntryId } : {}),
						...truncationMeta,
						...effectiveAttentionMeta,
					},
					el,
				);
			};
			const isLocationField =
				resolvedCanonicalKey !== null
					? resolvedCanonicalKey === "location" ||
						resolvedCanonicalKey === "city" ||
						resolvedCanonicalKey === "state" ||
						resolvedCanonicalKey === "country" ||
						resolvedCanonicalKey === "experienceLocation"
					: /\b(?:location|state|province|country|city)\b/.test(field.normalizedLabel);
			if (field.kind === "combobox") {
				const isSkillsMultiselect =
					isWorkdayMultiselectControl(el) &&
					(resolvedCanonicalKey === "skills" ||
						adapter.resolveCanonicalKey(field, el) === "skills");

				if (isSkillsMultiselect) {
					const preFillChips = readComboboxRenderedValues(el);
					const presentChipKeys = new Set(preFillChips.map((chip) => normalizeLabel(chip)));
					const requestedSkills =
						source === "profile"
							? resolveProfileSkills(profile)
							: valueToApply
									.split(/[,\n]+/)
									.map((item) => item.trim())
									.filter(Boolean);
					const appliedSkills: string[] = [];
					let alreadyPresentCount = 0;
					for (const skill of requestedSkills) {
						if (signal?.aborted) {
							return finalizeResult(true);
						}
						if (presentChipKeys.has(normalizeLabel(skill))) {
							alreadyPresentCount += 1;
							continue;
						}
						const res = await fillCombobox(el as HTMLElement, skill, {
							timeoutMs: comboboxTimeoutMs,
							signal,
						});
						if (res.status === "cancelled") {
							return finalizeResult(true);
						}
						if (res.status === "filled") {
							const appliedSkill = res.matchedText ?? skill;
							appliedSkills.push(appliedSkill);
							presentChipKeys.add(normalizeLabel(appliedSkill));
						}
					}

					const failedSkillCount = Math.max(
						0,
						requestedSkills.length - alreadyPresentCount - appliedSkills.length,
					);

					if (appliedSkills.length > 0) {
						const isPartialFill = failedSkillCount > 0;
						const skillsNeedsReview = needsReview || isPartialFill;
						const skillsAttentionReason: AttentionReason | undefined = truncated
							? "truncated"
							: skillsNeedsReview
								? "uncertain"
								: undefined;
						const skillsAttentionMeta = skillsAttentionReason
							? { attentionReason: skillsAttentionReason }
							: {};

						auditMetaByFieldId.set(field.fieldId, {
							acceptedValues: [appliedSkills.join(", ")],
							multiselectValues: [...appliedSkills],
						});
						multiselectAuditByFieldId.set(field.fieldId, {
							preFillChips,
							requestedSkills,
							appliedSkills,
						});
						recordFilledOutcome(appliedSkills.join(", "), {
							needsReview: skillsNeedsReview,
							attentionMeta: skillsAttentionMeta,
						});
					} else if (alreadyPresentCount > 0 && failedSkillCount === 0) {
						settledElements.add(el);
						attemptedUnfilled.delete(el);
						pushFieldOutcome(
							field,
							{
								status: "skipped",
								source: "manual",
							},
							el,
						);
					} else {
						recordNeedsManualOutcome(field, "needs_manual", el);
					}
				} else {
					const isMonthField = dateSegment === "month";
					const preFillChips = readComboboxRenderedValues(el);
					const res = await fillCombobox(el as HTMLElement, valueToApply, {
						timeoutMs: comboboxTimeoutMs,
						preferFirstMatch:
							resolvedCanonicalKey === "location" || resolvedCanonicalKey === "experienceLocation",
						isLocationContext: isLocationField,
						isMonthContext: isMonthField,
						signal,
					});
					if (res.status === "cancelled") {
						return finalizeResult(true);
					}
					if (res.status === "filled") {
						const appliedValue = res.matchedText ?? valueToApply;
						const comboAccepted: string[] = [];
						addAcceptedValue(comboAccepted, appliedValue);
						if (isMonthField) {
							for (const alias of getMonthAliases(valueToApply)) {
								addAcceptedValue(comboAccepted, alias);
							}
						}
						const parsedCombo = parseParentheticalDisplay(appliedValue);
						if (parsedCombo) {
							addAcceptedValue(comboAccepted, parsedCombo.code);
							addAcceptedValue(comboAccepted, parsedCombo.base);
						}
						const committedReadback = readComboboxValue(el);
						if (
							committedReadback &&
							valuesMatchAfterFill(appliedValue, committedReadback, "combobox", {
								acceptedValues: comboAccepted,
								intendedValue: valueToApply,
							})
						) {
							addAcceptedValue(comboAccepted, committedReadback);
						}
						auditMetaByFieldId.set(field.fieldId, {
							acceptedValues: comboAccepted,
							intendedValue: valueToApply,
						});
						if (preFillChips.length > 0) {
							multiselectAuditByFieldId.set(field.fieldId, {
								preFillChips,
								requestedSkills: [valueToApply],
								appliedSkills: [appliedValue],
							});
						}
						recordFilledOutcome(appliedValue);
					} else {
						recordNeedsManualOutcome(field, "needs_manual", el);
					}
				}
			} else if (field.kind === "select") {
				const isMonthField = dateSegment === "month";
				const selectEl = el as HTMLSelectElement;
				const applied = selectBestOption(selectEl, valueToApply, {
					isLocationContext: isLocationField,
					isMonthContext: isMonthField,
				});
				if (applied) {
					const selectedOpt = selectEl.options[selectEl.selectedIndex];
					const selectAccepted: string[] = [];
					addAcceptedValue(selectAccepted, applied);
					addAcceptedValue(selectAccepted, selectedOpt?.value);
					addAcceptedValue(selectAccepted, selectedOpt?.textContent);
					if (isMonthField) {
						for (const alias of getMonthAliases(valueToApply)) {
							addAcceptedValue(selectAccepted, alias);
						}
					}
					auditMetaByFieldId.set(field.fieldId, {
						acceptedValues: selectAccepted,
						intendedValue: valueToApply,
					});
					recordFilledOutcome(applied);
				} else {
					recordNeedsManualOutcome(field, "needs_manual", el);
				}
			} else if (field.kind === "radio") {
				const applied = selectRadioOption(doc, field.name, valueToApply, el, {
					isLocationContext: isLocationField,
				});
				if (applied) {
					const radioAccepted = collectRadioAcceptedValues(doc, field.name, el, applied);
					auditMetaByFieldId.set(field.fieldId, {
						acceptedValues: radioAccepted,
						intendedValue: valueToApply,
					});
					recordFilledOutcome(applied);
				} else {
					recordNeedsManualOutcome(field, "needs_manual", el);
				}
			} else if (field.kind === "checkbox") {
				const isEeoCheckbox = Boolean(
					field.isEeo ||
						(resolvedCanonicalKey !== null && EEO_CANONICAL_KEYS.has(resolvedCanonicalKey)),
				);
				const checkboxResult = fillCheckboxControl(el, valueToApply, {
					doc,
					matchLabelOrValue: true,
					isEeoContext: isEeoCheckbox,
				});
				if (checkboxResult.isYesNoGroup) {
					yesnoFieldIds.add(field.fieldId);
				} else {
					const groupKey = resolveCheckboxGroupKey(el, field, doc, checkboxGroupRootIds);
					if (groupKey !== null) {
						let members = checkboxGroupsByKey.get(groupKey);
						if (!members) {
							members = new Map<Element, CheckboxGroupMember>();
							checkboxGroupsByKey.set(groupKey, members);
						}
						members.set(el, {
							field,
							element: el,
							source,
							resolvedIntent: checkboxResult.resolvedIntent,
							verified: checkboxResult.verified,
							explicitBoolean: parseExplicitBoolean(valueToApply) !== null,
						});
					}
				}

				if (checkboxResult.verified && checkboxResult.resolvedIntent !== null) {
					checkboxIntentByFieldId.set(field.fieldId, checkboxResult.resolvedIntent);
					recordFilledOutcome(valueToApply);
				} else if (
					checkboxResult.resolvedIntent === null &&
					!checkboxResult.isYesNoGroup &&
					resolvedCanonicalKey !== null &&
					EEO_CANONICAL_KEYS.has(resolvedCanonicalKey) &&
					parseExplicitBoolean(valueToApply) === null
				) {
					pushFieldOutcome(
						field,
						{
							status: "skipped",
							source,
						},
						el,
					);
				} else {
					recordNeedsManualOutcome(field, "needs_manual", el);
				}
			} else {
				const inputEl = el as HTMLInputElement | HTMLTextAreaElement;
				const nativeValue =
					field.kind === "number" ? sanitizeNumericValue(valueToApply) : valueToApply;
				setNativeValue(inputEl, nativeValue);
				const domValue = inputEl.value;
				if (valuesMatchAfterFill(nativeValue, domValue, verificationKind)) {
					recordFilledOutcome(nativeValue);
				} else {
					recordNeedsManualOutcome(field, "value_mismatch", el);
				}
			}

			if (fieldFilled && CONDITIONAL_FIELD_KINDS.has(field.kind)) {
				filledConditionalInPass = true;
			}

			completed += 1;
			onProgress?.({ completed, total, currentLabel: field.label || field.name });

			if (completed < total) {
				await sleep(randomDelayMs(delayRangeMs), signal);
			}
		}

		reconcileCheckboxGroups();

		if (signal?.aborted) {
			return finalizeResult(true);
		}

		if (!filledConditionalInPass || pass >= MAX_RESCAN_PASSES) {
			break;
		}

		const rescanTimeoutMs = Math.max(0, options.rescanTimeoutMs ?? DEFAULT_RESCAN_TIMEOUT_MS);
		const quietWindowMs = Math.min(RESCAN_SETTLE_QUIET_MS, rescanTimeoutMs);
		const collectRescanCandidates = (includeUnchangedNeedsManual: boolean): DetectedField[] => {
			const rescan = distillDom(doc, url, frameId);
			const revealed: DetectedField[] = [];
			for (const candidate of rescan.fields) {
				const candidateEl = candidate.selector ? queryDeepSelector(doc, candidate.selector) : null;
				if (!candidateEl || settledElements.has(candidateEl)) {
					continue;
				}
				const priorAttempt = attemptedUnfilled.get(candidateEl);
				if (priorAttempt) {
					if (candidate.filled) {
						settledElements.add(candidateEl);
						attemptedUnfilled.delete(candidateEl);
						continue;
					}
					const currentSig = getElementRetrySignature(candidateEl);
					const signatureChanged = currentSig !== priorAttempt.signature;
					const allowUnchangedRetry =
						includeUnchangedNeedsManual &&
						priorAttempt.status === "needs_manual" &&
						!priorAttempt.retried;
					if (!signatureChanged && !allowUnchangedRetry) {
						continue;
					}
				}
				revealed.push(candidate);
			}
			return revealed;
		};

		await Promise.resolve();
		if (signal?.aborted) {
			return finalizeResult(true);
		}

		let newlyRevealed = collectRescanCandidates(false);
		const rescanDeadline = Date.now() + rescanTimeoutMs;
		let lastCandidateCount = newlyRevealed.length;
		let lastChangeAt = newlyRevealed.length > 0 ? Date.now() : 0;

		const mutationWaiter = rescanTimeoutMs > 0 ? createDomMutationWaiter(doc) : null;
		try {
			while (!signal?.aborted) {
				const now = Date.now();
				const remaining = rescanDeadline - now;
				let waitMs: number;
				if (newlyRevealed.length > 0) {
					const quietElapsed = now - lastChangeAt;
					if (quietElapsed >= quietWindowMs || remaining <= 0) {
						break;
					}
					waitMs = Math.min(remaining, quietWindowMs - quietElapsed);
				} else {
					if (remaining <= 0) break;
					waitMs = remaining;
				}

				if (mutationWaiter) {
					const mutated = await mutationWaiter.waitForMutation(waitMs, signal);
					if (signal?.aborted) {
						return finalizeResult(true);
					}
					if (!mutated) {
						break;
					}
				} else {
					await sleep(Math.min(DOM_POLL_INTERVAL_MS, waitMs), signal);
					if (signal?.aborted) {
						return finalizeResult(true);
					}
				}

				newlyRevealed = collectRescanCandidates(false);
				if (newlyRevealed.length !== lastCandidateCount) {
					lastCandidateCount = newlyRevealed.length;
					lastChangeAt = newlyRevealed.length > 0 ? Date.now() : 0;
				}
			}
		} finally {
			mutationWaiter?.disconnect();
		}

		if (adapter.platform === "workday" && effectiveCategories.experienceEducation) {
			const repeaterTimeoutMs = options.repeaterTimeoutMs ?? DEFAULT_REPEATER_TIMEOUT_MS;
			const didExpand = await expandWorkdayRepeaters(doc, profile, repeaterTimeoutMs, signal);
			if (signal?.aborted) {
				return finalizeResult(true);
			}
			if (didExpand) {
				newlyRevealed = collectRescanCandidates(false);
			}
		}

		if (newlyRevealed.length === 0 && attemptedUnfilled.size > 0) {
			newlyRevealed = collectRescanCandidates(true);
		}

		if (newlyRevealed.length === 0) {
			break;
		}

		let newlyDiscoveredCount = 0;
		const nextPassFields = newlyRevealed.map((candidate) => {
			const candidateEl = candidate.selector ? queryDeepSelector(doc, candidate.selector) : null;
			if (candidateEl) {
				if (!seenElements.has(candidateEl)) {
					seenElements.add(candidateEl);
					newlyDiscoveredCount += 1;
				}
			} else {
				newlyDiscoveredCount += 1;
			}
			const effectiveField = fieldById.has(candidate.fieldId)
				? { ...candidate, fieldId: `${candidate.fieldId}-p${pass + 1}` }
				: candidate;
			fieldById.set(effectiveField.fieldId, effectiveField);
			return effectiveField;
		});

		total += newlyDiscoveredCount;
		currentFields = nextPassFields;
	}

	if (signal?.aborted) {
		return finalizeResult(true);
	}

	// 4. Post-fill distillDom audit: downgrade fields reverted by framework validation
	// and recompute filledCount, missingFields, and hasCaptcha from the live DOM.
	const postScan = distillDom(doc, url, frameId);
	const downgradedRequiredFieldIds = new Set<string>();
	const auditedManualFailureSelectors: string[] = [];
	const recordAuditedManualFailure = (
		outcome: FieldFillOutcome,
		origField: DetectedField,
		postField: DetectedField,
	) => {
		if (postField.required || origField.required) {
			downgradedRequiredFieldIds.add(postField.fieldId);
		}
		const selector = postField.selector || outcome.selector || origField.selector;
		if (selector) {
			auditedManualFailureSelectors.push(selector);
		}
	};
	const resetOutcome = (
		outcome: FieldFillOutcome,
		status: "needs_manual" | "skipped",
		attentionReason?: AttentionReason,
	): void => {
		outcome.status = status;
		outcome.source = "none";
		outcome.valueApplied = undefined;
		outcome.matchTier = undefined;
		outcome.matchConfidence = undefined;
		outcome.needsReview = undefined;
		outcome.dictionaryEntryId = undefined;
		outcome.truncated = undefined;
		outcome.originalLength = undefined;
		outcome.maxLength = undefined;
		outcome.attentionReason = attentionReason;
	};

	const verifiedMountedFilePostValues = new Map<string, string>();

	for (const outcome of outcomes) {
		if (outcome.status !== "filled" && outcome.status !== "needs_manual") continue;
		const origField = fieldById.get(outcome.fieldId);
		if (!origField) continue;

		const postField = findMatchingPostField(origField, postScan.fields);
		if (!postField) {
			if (outcome.status === "filled") {
				if (origField.kind === "file" && outcome.valueApplied) {
					const fileAudit = fileUploadAuditByFieldId.get(origField.fieldId);
					if (
						hasVerifiedFileAttachmentChip(
							doc,
							fileAudit?.container,
							fileAudit?.section,
							outcome.valueApplied,
						)
					) {
						continue;
					}
				}
				resetOutcome(outcome, "skipped");
			}
			continue;
		}

		if (outcome.status === "needs_manual") {
			if (!outcome.attentionReason) {
				outcome.attentionReason = "needs_manual";
			}
			recordAuditedManualFailure(outcome, origField, postField);
			continue;
		}

		if (origField.kind === "file" && outcome.valueApplied) {
			const readbackMatches =
				postField.filled &&
				valuesMatchAfterFill(outcome.valueApplied, postField.currentValue, "file");
			if (readbackMatches) {
				continue;
			}
			const fileAudit = fileUploadAuditByFieldId.get(origField.fieldId);
			const postEl = postField.selector ? queryDeepSelector(doc, postField.selector) : null;
			const postContainer = postEl ? findAttachmentContainer(postEl) : null;
			const hasMatchingChip =
				hasVerifiedFileAttachmentChip(
					doc,
					fileAudit?.container ?? postContainer,
					fileAudit?.section,
					outcome.valueApplied,
				) ||
				(postContainer !== null &&
					postContainer !== fileAudit?.container &&
					hasMatchingAttachmentChipInContainer(postContainer, outcome.valueApplied));
			if (hasMatchingChip) {
				if (!postField.filled) {
					verifiedMountedFilePostValues.set(postField.fieldId, outcome.valueApplied);
				}
				continue;
			}
			resetOutcome(outcome, "needs_manual", "value_mismatch");
			recordAuditedManualFailure(outcome, origField, postField);
			continue;
		}

		const resolvedCheckboxIntent = checkboxIntentByFieldId.get(origField.fieldId);

		// Native / ARIA checkboxes intentionally set to false read back as empty in distillDom.
		const isIntentionallyUncheckedCheckbox =
			origField.kind === "checkbox" &&
			!yesnoFieldIds.has(origField.fieldId) &&
			resolvedCheckboxIntent === false;

		if (isIntentionallyUncheckedCheckbox) {
			if (postField.filled) {
				resetOutcome(outcome, "needs_manual", "value_mismatch");
				recordAuditedManualFailure(outcome, origField, postField);
			}
			continue;
		}

		const multiselectAudit = multiselectAuditByFieldId.get(origField.fieldId);
		if (multiselectAudit) {
			const postEl = postField.selector ? queryDeepSelector(doc, postField.selector) : null;
			const renderedPostChips = postEl ? readComboboxRenderedValues(postEl) : [];
			const postChips =
				renderedPostChips.length > 0
					? renderedPostChips
					: postField.currentValue
							.split(",")
							.map((chip) => chip.trim())
							.filter(Boolean);
			const allAppliedPresent = multiselectAudit.appliedSkills.every((applied) =>
				postChips.some(
					(chip) =>
						normalizeLabel(chip) === normalizeLabel(applied) ||
						valuesMatchAfterFill(applied, chip, "combobox"),
				),
			);
			if (!postField.filled || !allAppliedPresent) {
				resetOutcome(outcome, "needs_manual", "value_mismatch");
				recordAuditedManualFailure(outcome, origField, postField);
			}
			continue;
		}

		const auditKind: FieldKind = verificationKindByFieldId.get(origField.fieldId) ?? origField.kind;
		const auditExpectedValue =
			origField.kind === "checkbox" && resolvedCheckboxIntent !== undefined
				? String(resolvedCheckboxIntent)
				: outcome.valueApplied;
		const auditMeta = auditMetaByFieldId.get(origField.fieldId);
		const valueMismatch =
			auditExpectedValue !== undefined &&
			!valuesMatchAfterFill(auditExpectedValue, postField.currentValue, auditKind, auditMeta);

		if (!postField.filled || valueMismatch) {
			resetOutcome(outcome, "needs_manual", "value_mismatch");
			recordAuditedManualFailure(outcome, origField, postField);
		}
	}

	const skippedByCategoryPostFieldIds = new Set<string>();
	for (const fieldId of skippedByCategoryFieldIds) {
		const origField = fieldById.get(fieldId);
		if (!origField) continue;
		const postField = findMatchingPostField(origField, postScan.fields);
		if (postField) {
			skippedByCategoryPostFieldIds.add(postField.fieldId);
		}
	}
	const reconciledSkippedCheckboxPostFieldIds = new Set<string>();
	for (const fieldId of reconciledSkippedCheckboxFieldIds) {
		const origField = fieldById.get(fieldId);
		if (!origField) continue;
		const postField = findMatchingPostField(origField, postScan.fields);
		if (postField) {
			reconciledSkippedCheckboxPostFieldIds.add(postField.fieldId);
		}
	}

	const annotatedPostScan: FrameScanSummary =
		skippedByCategoryPostFieldIds.size > 0 ||
		reconciledSkippedCheckboxPostFieldIds.size > 0 ||
		verifiedMountedFilePostValues.size > 0
			? {
					...postScan,
					fields: postScan.fields.map((field) => {
						const isSkipped =
							skippedByCategoryPostFieldIds.has(field.fieldId) ||
							reconciledSkippedCheckboxPostFieldIds.has(field.fieldId);
						const verifiedFileName = verifiedMountedFilePostValues.get(field.fieldId);
						if (!isSkipped && !verifiedFileName) {
							return field;
						}
						return {
							...field,
							...(isSkipped ? { skippedByCategory: true } : {}),
							...(verifiedFileName
								? { filled: true, currentValue: field.currentValue || verifiedFileName }
								: {}),
						};
					}),
				}
			: postScan;

	const auditedFilledCount = outcomes.filter((o) => o.status === "filled").length;
	const auditedMissingFields = annotatedPostScan.fields.filter(
		(f) =>
			f.required &&
			!f.skippedByCategory &&
			!reconciledSkippedCheckboxPostFieldIds.has(f.fieldId) &&
			(!f.filled || downgradedRequiredFieldIds.has(f.fieldId)),
	);
	const auditedFilledSelectors = outcomes
		.filter((o) => o.status === "filled" && !o.needsReview)
		.map((o) => o.selector ?? fieldById.get(o.fieldId)?.selector)
		.filter((selector): selector is string => Boolean(selector));
	const auditedReviewSelectors = outcomes
		.filter((o) => o.status === "filled" && Boolean(o.needsReview))
		.map((o) => o.selector ?? fieldById.get(o.fieldId)?.selector)
		.filter((selector): selector is string => Boolean(selector));

	return finalizeResult(false, {
		filledCount: auditedFilledCount,
		totalCount: Math.max(postScan.fields.length, auditedFilledCount),
		missingFields: auditedMissingFields,
		hasCaptcha: annotatedPostScan.hasCaptcha,
		filledSelectors: auditedFilledSelectors,
		reviewSelectors: auditedReviewSelectors,
		manualFailureSelectors: auditedManualFailureSelectors,
		postScan: annotatedPostScan,
	});
}

import { isSameApplicationUrl } from "../core/ats";
import {
	type FieldReviewMetadata,
	type FieldUndoSnapshot,
	type ResumeFilePayload,
	applyFieldMetadata,
	clearFieldHighlightForElement,
	clearFieldHighlights,
	clearScopedAttachmentChip,
	computeFormStepSignature,
	createMutationWatcher,
	createSessionAnswerTracker,
	createStepContinuationController,
	deriveFallbackCompanyName,
	detectAdapter,
	detectCaptchaOrLoginWall,
	distillDom,
	fillCheckboxControl,
	fillCombobox,
	fillForm,
	findElementByIdInRoot,
	formatDateForField,
	getAttentionSummary,
	getFieldMetadataKey,
	isComboboxElement,
	isFieldMetadataIdentityMatch,
	isMissingRequiredField,
	isSubmitButtonElement,
	queryDeepSelector,
	queryDeepSelectorAll,
	readFieldValue,
	replaceOrAttachFile,
	resolveHighlightTarget,
	sanitizeNumericValue,
	scoreResumeAgainstJd,
	selectBestOption,
	selectFileUploadTargetField,
	selectRadioOption,
	setFieldHighlight,
	setNativeValue,
	shouldAutoLogApplication,
	undoFillRun,
	valuesMatchAfterFill,
	watchForConfirmation,
} from "../core/engine";
import { SCALAR_MAX_LENGTH_FIELD_KINDS } from "../core/engine/domDistiller";
import {
	type AttachGeneratedFileMessage,
	type ConfirmFieldReviewMessage,
	type DictionaryBatchUndoItem,
	type FillCompleteMessage,
	type FillFrameMessage,
	type FillProgressMessage,
	type FillSingleFieldMessage,
	type FocusFieldMessage,
	type GetResumeFileMessage,
	type LogApplicationMessage,
	type OpenDashboardMessage,
	PipoMessageSchema,
	type ReadFieldValueMessage,
	type ResumeFileResponse,
	type SaveDictionaryBatchMessage,
	type ScanResultMessage,
	type UndoDictionaryBatchMessage,
	type UpdateApplicationStatusMessage,
} from "../core/messaging/protocol";
import { type GateState, mergeGateStates, stripUrlHash } from "../core/messaging/scanHelpers";
import { PROFILE_INCOMPLETE_NOTICE, evaluateFillReadiness } from "../core/profile/fillReadiness";
import {
	type AttentionReason,
	type AutofillCategories,
	AutofillCategoriesSchema,
	type AutofillCategoryKey,
	DEFAULT_AUTOFILL_CATEGORIES,
	type DetectedField,
	ExtensionSettingsSchema,
	type FieldKind,
	type FrameScanSummary,
	OverlayCornerSchema,
} from "../core/schema";
import { localStore } from "../core/storage";
import { ContentOverlayController, OVERLAY_HOST_ID } from "./contentOverlay";

declare global {
	interface Window {
		__PIPOAPPLY_CONTENT_INITIALIZED__?: boolean;
	}
}

const SCAN_PUSH_DEBOUNCE_MS = 450;
const DEFAULT_SETTINGS = ExtensionSettingsSchema.parse({});
const DEFAULT_SHOW_OVERLAY = DEFAULT_SETTINGS.showOverlay;
const DEFAULT_OVERLAY_CORNER = DEFAULT_SETTINGS.overlayCorner;
const DEFAULT_AUTO_SAVE_ANSWERS = DEFAULT_SETTINGS.autoSaveAnswers;
const ZERO_CATEGORIES_ACTIVE_NOTICE =
	"Autofill paused: enable at least one category in the Side Panel or Settings.";
const AUTOFILL_CATEGORY_KEYS = Object.keys(DEFAULT_AUTOFILL_CATEGORIES) as AutofillCategoryKey[];

function normalizeAutofillCategories(raw: unknown): AutofillCategories {
	const parsed = AutofillCategoriesSchema.safeParse(raw);
	if (parsed.success) return parsed.data;
	if (raw && typeof raw === "object") {
		const rec = raw as Record<string, unknown>;
		return {
			contactPersonal:
				typeof rec.contactPersonal === "boolean"
					? rec.contactPersonal
					: DEFAULT_AUTOFILL_CATEGORIES.contactPersonal,
			experienceEducation:
				typeof rec.experienceEducation === "boolean"
					? rec.experienceEducation
					: DEFAULT_AUTOFILL_CATEGORIES.experienceEducation,
			documents:
				typeof rec.documents === "boolean" ? rec.documents : DEFAULT_AUTOFILL_CATEGORIES.documents,
			workAuthEeo:
				typeof rec.workAuthEeo === "boolean"
					? rec.workAuthEeo
					: DEFAULT_AUTOFILL_CATEGORIES.workAuthEeo,
			customQa:
				typeof rec.customQa === "boolean" ? rec.customQa : DEFAULT_AUTOFILL_CATEGORIES.customQa,
		};
	}
	return { ...DEFAULT_AUTOFILL_CATEGORIES };
}

function areAutofillCategoriesEqual(a: AutofillCategories, b: AutofillCategories): boolean {
	return AUTOFILL_CATEGORY_KEYS.every((key) => a[key] === b[key]);
}

function areCategoryOverridesEqual(
	a: Partial<AutofillCategories> | null,
	b: Partial<AutofillCategories> | null,
): boolean {
	return AUTOFILL_CATEGORY_KEYS.every((key) => a?.[key] === b?.[key]);
}

export { shouldAutoLogApplication };

function resolveFormForSubmitTarget(target: EventTarget | null): {
	form: HTMLFormElement | null;
	bypassValidation: boolean;
} {
	if (!(target instanceof Element)) return { form: null, bypassValidation: false };
	const button = target.closest('button, input[type="submit"], [role="button"], a[role="button"]');
	if (button instanceof HTMLButtonElement || button instanceof HTMLInputElement) {
		return {
			form: button.form ?? button.closest("form"),
			bypassValidation: button.formNoValidate,
		};
	}
	return {
		form: (button ?? target).closest("form"),
		bypassValidation: false,
	};
}

function canFlushForForm(form: HTMLFormElement | null, bypassValidation = false): boolean {
	if (!form || bypassValidation || form.noValidate) return true;
	if (typeof form.checkValidity === "function") {
		return form.checkValidity();
	}
	return true;
}

function resolveDatepickerInput(target: HTMLElement): HTMLInputElement | null {
	const wrapper =
		target.closest(".react-datepicker-wrapper") ??
		target.closest(".react-datepicker__tab-loop")?.previousElementSibling ??
		target.closest(".react-datepicker-popper")?.previousElementSibling;
	const wrapperInput = wrapper?.querySelector<HTMLInputElement>("input");
	if (wrapperInput) return wrapperInput;
	if (document.activeElement instanceof HTMLInputElement) {
		return document.activeElement;
	}
	return null;
}

function resolveClickedRadioInput(target: HTMLElement): HTMLInputElement | null {
	if (target instanceof HTMLInputElement && target.type.toLowerCase() === "radio") {
		return target;
	}
	const label = target.closest("label");
	if (label) {
		if (label.htmlFor) {
			const control = findElementByIdInRoot(label, label.htmlFor, document);
			if (control instanceof HTMLInputElement && control.type.toLowerCase() === "radio") {
				return control;
			}
		}
		const nested = label.querySelector<HTMLInputElement>('input[type="radio"]');
		if (nested) return nested;
	}
	const roleRadio = target.closest<HTMLElement>('[role="radio"]');
	if (roleRadio) {
		const nested = roleRadio.querySelector<HTMLInputElement>('input[type="radio"]');
		if (nested) return nested;
	}
	return null;
}

function isEligibleAriaCheckbox(el: Element | null): el is HTMLElement {
	if (!(el instanceof HTMLElement)) return false;
	if (el.getAttribute("role")?.toLowerCase() !== "checkbox") return false;
	if (el instanceof HTMLInputElement && el.type.toLowerCase() === "checkbox") return false;
	if (el.getAttribute("aria-disabled")?.toLowerCase() === "true") return false;
	if ("disabled" in el && Boolean((el as HTMLButtonElement).disabled)) return false;
	if (el.querySelector('input[type="checkbox"]')) return false;
	return true;
}

function resolveAriaCheckboxTarget(target: HTMLElement): HTMLElement | null {
	const direct = target.closest<HTMLElement>('[role="checkbox"]');
	if (direct) {
		return isEligibleAriaCheckbox(direct) ? direct : null;
	}
	const label = target.closest("label");
	if (label) {
		const interactive = target.closest("input, textarea, select, button, a[href]");
		if (interactive && label.contains(interactive)) {
			return null;
		}
		if (label.htmlFor) {
			const control = findElementByIdInRoot(label, label.htmlFor, document);
			if (control) {
				return isEligibleAriaCheckbox(control) ? control : null;
			}
		}
		const nested = label.querySelector<HTMLElement>('[role="checkbox"]');
		if (nested) {
			return isEligibleAriaCheckbox(nested) ? nested : null;
		}
	}
	return null;
}

function focusElementBySelector(selector?: string): boolean {
	if (!selector) return false;
	try {
		const el = queryDeepSelector<HTMLElement>(document, selector);
		if (!el) return false;
		const target = resolveHighlightTarget(el) ?? el;
		target.scrollIntoView?.({ behavior: "smooth", block: "center" });
		const isHiddenFileInput =
			el.tagName.toLowerCase() === "input" &&
			(el as HTMLInputElement).type === "file" &&
			target !== el;
		(isHiddenFileInput ? target : el).focus({ preventScroll: true });
		return true;
	} catch {
		return false;
	}
}

interface SingleFieldFillResult {
	ok: boolean;
	valueApplied?: string;
	truncated?: boolean;
	originalLength?: number;
	maxLength?: number;
}

/** Sets a single field's value from the Side Panel (text, textarea, select, radio group, combobox). */
async function fillSingleField(selector: string, value: string): Promise<SingleFieldFillResult> {
	let el: HTMLElement | null = null;
	try {
		el = queryDeepSelector<HTMLElement>(document, selector);
	} catch {
		return { ok: false };
	}
	if (!el) return { ok: false };

	if (isComboboxElement(el)) {
		const res = await fillCombobox(el, value, { preferFirstMatch: false });
		return res.status === "filled" ? { ok: true, valueApplied: value } : { ok: false };
	}
	if (el instanceof HTMLSelectElement) {
		return selectBestOption(el, value) !== null ? { ok: true, valueApplied: value } : { ok: false };
	}
	const role = el.getAttribute("role")?.toLowerCase();
	if (role === "radiogroup") {
		return selectRadioOption(document, el.getAttribute("name") ?? "", value, el)
			? { ok: true, valueApplied: value }
			: { ok: false };
	}
	if (role === "radio") {
		const group = el.closest('[role="radiogroup"]');
		if (group) {
			return selectRadioOption(document, group.getAttribute("name") ?? "", value, group)
				? { ok: true, valueApplied: value }
				: { ok: false };
		}
	}
	if (role === "checkbox" || (el instanceof HTMLInputElement && el.type === "checkbox")) {
		return fillCheckboxControl(el, value, { doc: document, matchLabelOrValue: true }).verified
			? { ok: true, valueApplied: value }
			: { ok: false };
	}
	if (el instanceof HTMLInputElement && el.type === "radio") {
		return selectRadioOption(document, el.name, value, el) !== null
			? { ok: true, valueApplied: value }
			: { ok: false };
	}
	if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
		const inputType =
			el instanceof HTMLInputElement
				? (el.getAttribute("type") ?? el.type ?? "text").toLowerCase()
				: "";
		const kind: FieldKind =
			el instanceof HTMLTextAreaElement
				? "textarea"
				: inputType === "number"
					? "number"
					: inputType === "date" || inputType === "month"
						? "date"
						: inputType === "tel"
							? "tel"
							: inputType === "url"
								? "url"
								: inputType === "email"
									? "email"
									: "text";
		let valueToSet =
			kind === "number"
				? sanitizeNumericValue(value)
				: kind === "date"
					? (formatDateForField(value, null, kind, inputType) ?? value)
					: value;
		let truncated = false;
		let originalLength: number | undefined;
		let maxLength: number | undefined;
		const liveMaxLength =
			SCALAR_MAX_LENGTH_FIELD_KINDS.has(kind) &&
			typeof el.maxLength === "number" &&
			Number.isFinite(el.maxLength) &&
			el.maxLength > 0
				? el.maxLength
				: null;
		if (liveMaxLength !== null && valueToSet.length > liveMaxLength) {
			originalLength = valueToSet.length;
			maxLength = liveMaxLength;
			valueToSet = valueToSet.slice(0, liveMaxLength);
			truncated = true;
		}
		setNativeValue(el, valueToSet);
		const ok = valuesMatchAfterFill(valueToSet, el.value, kind);
		return {
			ok,
			valueApplied: valueToSet,
			...(truncated ? { truncated: true, originalLength, maxLength } : {}),
		};
	}
	return { ok: false };
}

export function initContentScript(): void {
	if (window.__PIPOAPPLY_CONTENT_INITIALIZED__) return;
	window.__PIPOAPPLY_CONTENT_INITIALIZED__ = true;

	const boundWindow = window;
	const boundDocument = document;
	let disposed = false;
	let mutationWatcher: { disconnect: () => void; flushPending: () => void } | null = null;
	let stopConfirmationWatcher: ((() => void) & { flushPending: () => void }) | null = null;

	const isActiveContext = (): boolean =>
		!disposed &&
		typeof window !== "undefined" &&
		window === boundWindow &&
		typeof document !== "undefined" &&
		document === boundDocument;

	let activeAbortController: AbortController | null = null;
	let activeFillGeneration = 0;
	let lastScannedFields: DetectedField[] = [];
	let lastFillSnapshots: FieldUndoSnapshot[] = [];
	let isFilling = false;
	let pendingRouteResetAfterFill = false;
	let showOverlayEnabled = false;
	let autoSaveAnswersEnabled = DEFAULT_AUTO_SAVE_ANSWERS;
	let hasSettingsUpdateFromStorage = false;
	let overlayDismissed = false;
	let currentActiveVariantId: string | null = null;
	let currentFrameId = 0;
	let lastKnownCompany = "";
	let lastKnownRouteBaseUrl = stripUrlHash(boundWindow.location?.href ?? "");
	let scanPushTimer: number | null = null;
	let syncedTopFrameGate: GateState = {
		hasCaptcha: false,
		hasLoginWall: false,
		gateSeverity: "none",
		gateReasons: [],
	};
	let settingsAutofillCategories: AutofillCategories = { ...DEFAULT_AUTOFILL_CATEGORIES };
	let syncedCategoryOverrides: Partial<AutofillCategories> | null = null;

	const getEffectiveAutofillCategories = (): AutofillCategories => ({
		...DEFAULT_AUTOFILL_CATEGORIES,
		...settingsAutofillCategories,
		...(syncedCategoryOverrides ?? {}),
	});

	const resolveOverlayEnabledCategories = async (): Promise<AutofillCategories> => {
		const settings = await localStore.getSettings();
		settingsAutofillCategories = normalizeAutofillCategories(settings.autofillCategories);
		return getEffectiveAutofillCategories();
	};
	const pendingEditedFieldIds = new Set<string>();
	const fieldMetadataByKey = new Map<string, FieldReviewMetadata>();

	const reconcileSkippedCategoryMetadata = (
		prevEffective: AutofillCategories,
		nextEffective: AutofillCategories,
	): { metadataChanged: boolean; effectiveChanged: boolean } => {
		const effectiveChanged = !areAutofillCategoriesEqual(prevEffective, nextEffective);
		const hasNewlyEnabledCategory = AUTOFILL_CATEGORY_KEYS.some(
			(key) => !prevEffective[key] && nextEffective[key],
		);
		let metadataChanged = false;
		for (const [metaKey, meta] of fieldMetadataByKey.entries()) {
			if (!meta.skippedByCategory) continue;
			if (meta.skippedCategory) {
				if (nextEffective[meta.skippedCategory]) {
					fieldMetadataByKey.delete(metaKey);
					metadataChanged = true;
				}
			} else if (hasNewlyEnabledCategory) {
				fieldMetadataByKey.delete(metaKey);
				metadataChanged = true;
			}
		}
		return { metadataChanged, effectiveChanged };
	};
	const sessionAnswerTracker = createSessionAnswerTracker();
	const stepContinuation = createStepContinuationController<FillFrameMessage>({
		prepareContinuationRequest: (request) => ({
			...request,
			variantId: null,
			replaceDocuments: false,
			enabledCategories: undefined,
		}),
	});

	const resolveFieldElement = (selector?: string | null): Element | null => {
		if (!selector) return null;
		try {
			return queryDeepSelector(document, selector);
		} catch {
			return null;
		}
	};

	const buildBoundMetadata = (
		meta: Omit<FieldReviewMetadata, "elementRef" | "boundIdentity">,
		options: {
			field?: DetectedField;
			selector?: string;
			element?: Element | null;
			fallback?: FieldReviewMetadata;
		},
	): FieldReviewMetadata => {
		const el =
			resolveFieldElement(options.selector ?? options.field?.selector) ??
			options.element ??
			options.fallback?.elementRef?.deref() ??
			null;
		const boundIdentity = options.field
			? {
					name: options.field.name,
					label: options.field.label,
					kind: options.field.kind,
				}
			: options.fallback?.boundIdentity;
		return {
			...meta,
			...(el ? { elementRef: new WeakRef(el) } : {}),
			...(boundIdentity ? { boundIdentity } : {}),
		};
	};

	const enrichScanSummary = (raw: FrameScanSummary): FrameScanSummary => {
		if (fieldMetadataByKey.size > 0) {
			const fieldByMetaKey = new Map<string, DetectedField>();
			for (const field of raw.fields) {
				const primaryKey = getFieldMetadataKey(field);
				if (primaryKey) {
					fieldByMetaKey.set(primaryKey, field);
				}
				if (field.fieldId && !fieldByMetaKey.has(field.fieldId)) {
					fieldByMetaKey.set(field.fieldId, field);
				}
			}
			for (const [metaKey, meta] of fieldMetadataByKey.entries()) {
				const matchedField = fieldByMetaKey.get(metaKey);
				if (!matchedField) {
					fieldMetadataByKey.delete(metaKey);
					continue;
				}
				const liveEl = matchedField.selector
					? resolveFieldElement(matchedField.selector)
					: undefined;
				if (!isFieldMetadataIdentityMatch(meta, matchedField, liveEl)) {
					fieldMetadataByKey.delete(metaKey);
				}
			}
		}
		const enrichedFields = applyFieldMetadata(raw.fields, fieldMetadataByKey);
		lastScannedFields = enrichedFields;
		const resolvedCompany =
			raw.company.trim() ||
			deriveFallbackCompanyName(raw.url || window.location.href, document.referrer);
		if (resolvedCompany) {
			lastKnownCompany = resolvedCompany;
		}
		return {
			...raw,
			fields: enrichedFields,
		};
	};

	const buildEnrichedScan = (frameId = currentFrameId): FrameScanSummary => {
		const raw = distillDom(document, window.location.href, frameId);
		return enrichScanSummary(raw);
	};

	const withSyncedTopFrameGate = (summary: FrameScanSummary): FrameScanSummary => {
		if (
			!syncedTopFrameGate.hasCaptcha &&
			!syncedTopFrameGate.hasLoginWall &&
			syncedTopFrameGate.gateSeverity === "none" &&
			syncedTopFrameGate.gateReasons.length === 0
		) {
			return summary;
		}
		const merged = mergeGateStates(summary, syncedTopFrameGate);
		return {
			...summary,
			hasCaptcha: merged.hasCaptcha,
			hasLoginWall: merged.hasLoginWall,
			gateSeverity: merged.gateSeverity,
			gateReasons: merged.gateReasons,
		};
	};

	const syncOverlayFromSummary = (summary: FrameScanSummary): void => {
		if (trackedFocusedTextElement && !trackedFocusedTextElement.isConnected) {
			trackedFocusedTextElement = null;
			overlay.setFocusedTextField(null);
		}
		if (!showOverlayEnabled) {
			overlay.setEnabled(false);
			return;
		}
		const effectiveSummary = withSyncedTopFrameGate(summary);
		const hasActiveGate =
			effectiveSummary.hasCaptcha ||
			effectiveSummary.hasLoginWall ||
			effectiveSummary.gateSeverity === "blocking" ||
			effectiveSummary.gateSeverity === "advisory";
		if (effectiveSummary.fields.length === 0 && !hasActiveGate) {
			overlay.hide();
			return;
		}
		if (overlayDismissed) return;
		const filledCount = effectiveSummary.fields.filter((f) => f.filled).length;
		const attention = getAttentionSummary(effectiveSummary.fields);
		overlay.updateFillStatus(
			filledCount,
			effectiveSummary.fields.length,
			attention.missingRequiredFields,
			attention.uncertainFields,
			{
				hasCaptcha: effectiveSummary.hasCaptcha,
				hasLoginWall: effectiveSummary.hasLoginWall,
				gateSeverity: effectiveSummary.gateSeverity,
				truncatedCount: attention.truncatedCount,
				manualFailureFields: attention.manualFailureFields,
			},
		);
	};

	const getEventTarget = (event: Event): EventTarget | null => {
		if (typeof event.composedPath === "function") {
			const path = event.composedPath();
			if (path.length > 0 && path[0]) {
				return path[0];
			}
		}
		return event.target;
	};

	const findFieldForElement = (el: EventTarget | null): DetectedField | null => {
		if (!(el instanceof HTMLElement)) return null;
		if (lastScannedFields.length === 0) {
			buildEnrichedScan(currentFrameId);
		}
		const elName = "name" in el ? String((el as HTMLInputElement).name || "") : "";
		const elId = el.id || "";
		for (const field of lastScannedFields) {
			if (elId && field.id && field.id === elId) return field;
			if (elName && field.name && field.name === elName) return field;
			try {
				if (field.selector.includes(">>>")) {
					const resolved = queryDeepSelector(document, field.selector);
					if (resolved && (resolved === el || resolved.contains(el))) {
						return field;
					}
				} else if (el.matches(field.selector) || el.closest(field.selector)) {
					return field;
				}
			} catch {
				// Ignore invalid selector
			}
		}
		return null;
	};

	const readLiveValueForField = (field: DetectedField, fallbackEl?: EventTarget | null): string => {
		let targetEl: Element | null = null;
		if (field.selector) {
			try {
				targetEl = queryDeepSelector(document, field.selector);
			} catch {
				targetEl = null;
			}
		}
		if (!targetEl && fallbackEl instanceof Element) {
			targetEl = fallbackEl;
		}
		if (!targetEl) return field.currentValue ?? "";
		return readFieldValue(targetEl, {
			checkboxFormat: "yesNo",
			comboboxTextFallback: true,
		});
	};

	const getActiveAdapter = () => detectAdapter(window.location.href, document);

	const trackUserFieldEdit = (
		field: DetectedField,
		targetEl?: EventTarget | null,
		deferRefresh = false,
	): void => {
		pendingEditedFieldIds.delete(field.fieldId);
		pendingEditedFieldIds.add(field.fieldId);
		const element = targetEl instanceof Element ? targetEl : null;
		const liveValue = readLiveValueForField(field, element);
		const activeAdapter = getActiveAdapter();
		sessionAnswerTracker.recordEdit(field, liveValue, {
			company: lastKnownCompany,
			element,
			adapter: activeAdapter,
		});
		if (deferRefresh) {
			const fieldKey = getFieldMetadataKey(field);
			window.setTimeout(() => {
				sessionAnswerTracker.refreshFieldValue(document, fieldKey, activeAdapter);
			}, 0);
		}
	};

	const flushAutoSaveAnswers = (): void => {
		if (!autoSaveAnswersEnabled) return;
		if (typeof chrome === "undefined" || !chrome.runtime?.id) return;
		const items = sessionAnswerTracker.drainEligibleItems(
			document,
			lastKnownCompany,
			getActiveAdapter(),
		);
		if (items.length === 0) return;

		const batchMsg: SaveDictionaryBatchMessage = {
			type: "SAVE_DICTIONARY_BATCH",
			items,
		};

		try {
			void chrome.runtime
				.sendMessage(batchMsg)
				.then(
					(
						res:
							| {
									ok?: boolean;
									savedCount?: number;
									undoItems?: DictionaryBatchUndoItem[];
							  }
							| undefined,
					) => {
						if (!res?.ok || !res.savedCount || res.savedCount <= 0) return;
						const count = res.savedCount;
						const undoItems = res.undoItems ?? [];
						const label =
							count === 1
								? "Saved 1 custom answer to Dictionary"
								: `Saved ${count} custom answers to Dictionary`;

						overlay.showSaveToast(label, {
							onUndo:
								undoItems.length > 0
									? async () => {
											const undoMsg: UndoDictionaryBatchMessage = {
												type: "UNDO_DICTIONARY_BATCH",
												undoItems,
											};
											try {
												const undoRes = (await chrome.runtime.sendMessage(undoMsg)) as
													| { ok?: boolean; revertedCount?: number }
													| undefined;
												if (undoRes?.ok) {
													const reverted = undoRes.revertedCount ?? undoItems.length;
													overlay.showSaveToast(
														reverted === 1
															? "Reverted 1 saved answer"
															: `Reverted ${reverted} saved answers`,
														{ durationMs: 3000 },
													);
												}
											} catch {
												// Ignore if background is unavailable.
											}
										}
									: undefined,
						});
					},
				)
				.catch(() => {
					// Ignore if background is unavailable.
				});
		} catch {
			// Ignore if extension context was invalidated.
		}
	};

	let trackedFocusedTextElement: HTMLElement | null = null;

	const isOverlayHostNode = (node: unknown): boolean => {
		if (!(node instanceof HTMLElement)) return false;
		return node.id === OVERLAY_HOST_ID || Boolean(node.closest(`#${OVERLAY_HOST_ID}`));
	};

	const isOverlayFocusEvent = (event: Event): boolean => {
		if (isOverlayHostNode(event.target)) {
			return true;
		}
		if (typeof event.composedPath === "function") {
			for (const node of event.composedPath()) {
				if (node instanceof HTMLElement && node.id === OVERLAY_HOST_ID) {
					return true;
				}
			}
		}
		return false;
	};

	const isHostFormControl = (el: EventTarget | null): boolean => {
		if (!(el instanceof HTMLElement)) return false;
		const tag = el.tagName.toLowerCase();
		if (tag === "input" || tag === "select" || tag === "textarea" || tag === "button") {
			return true;
		}
		const role = el.getAttribute("role")?.toLowerCase();
		if (
			role === "checkbox" ||
			role === "radio" ||
			role === "combobox" ||
			role === "listbox" ||
			role === "switch" ||
			role === "slider" ||
			role === "spinbutton" ||
			role === "textbox" ||
			role === "searchbox"
		) {
			return true;
		}
		return isSubmitButtonElement(el);
	};

	const isTextLikeField = (field: DetectedField): boolean =>
		field.kind === "text" || field.kind === "textarea" || field.kind === "number";

	const isAiProviderConfigured = (
		settings:
			| {
					aiProvider?: string;
					apiKeys?: Record<string, string | undefined>;
			  }
			| null
			| undefined,
	): boolean => {
		if (!settings || !settings.aiProvider || settings.aiProvider === "none") return false;
		const provider = settings.aiProvider;
		if (provider === "ollama" || provider === "openai-compat") {
			return true;
		}
		return Boolean(settings.apiKeys?.[provider]?.trim());
	};

	const syncProfileVariantsToOverlay = async () => {
		try {
			const profile = await localStore.getProfile();
			const readiness = evaluateFillReadiness({ profile });
			const effectiveVariantId = profile.activeVariantId ?? profile.variants[0]?.id ?? null;
			currentActiveVariantId = effectiveVariantId;
			overlay.setCanFillProfile(readiness.canFillProfile);
			overlay.setVariants(
				profile.variants.map((v) => ({
					id: v.id,
					name: v.name,
					fileName: v.fileName,
				})),
				effectiveVariantId,
			);
		} catch {
			// Ignore storage read errors if extension context was invalidated.
		}
	};

	const performUndoLastFill = (): {
		ok: boolean;
		restoredCount: number;
		skippedCount: number;
		totalCount: number;
		notice: string;
		canUndo: boolean;
		summary?: FrameScanSummary;
	} => {
		if (lastFillSnapshots.length === 0) {
			overlay.setCanUndo(false);
			return {
				ok: false,
				restoredCount: 0,
				skippedCount: 0,
				totalCount: 0,
				notice: "No recent fill run to undo.",
				canUndo: false,
			};
		}
		const undoResult = undoFillRun(document, lastFillSnapshots);
		lastFillSnapshots = [];
		for (const selector of undoResult.restoredSelectors) {
			fieldMetadataByKey.delete(selector);
			try {
				clearFieldHighlightForElement(queryDeepSelector(document, selector));
			} catch {
				// Ignore invalid selector
			}
		}
		for (const fieldId of undoResult.restoredFieldIds) {
			fieldMetadataByKey.delete(fieldId);
		}
		for (const [metaKey, meta] of fieldMetadataByKey.entries()) {
			if (meta.needsManual || meta.skippedByCategory) {
				fieldMetadataByKey.delete(metaKey);
			}
		}
		overlay.setCanUndo(false);
		if (undoResult.skippedCount === 0) {
			clearFieldHighlights(document);
		}

		const notice =
			undoResult.skippedCount > 0
				? `Undid ${undoResult.restoredCount}/${undoResult.totalCount} (${undoResult.skippedCount} skipped)`
				: `Undid ${undoResult.restoredCount} field${undoResult.restoredCount === 1 ? "" : "s"}`;
		overlay.setStatusNotice(notice);
		const summary = buildEnrichedScan(currentFrameId);
		pushScanToSidePanel(currentFrameId, undefined, summary);
		return {
			ok: true,
			restoredCount: undoResult.restoredCount,
			skippedCount: undoResult.skippedCount,
			totalCount: undoResult.totalCount,
			notice,
			canUndo: false,
			summary,
		};
	};

	const confirmFieldReview = (params: {
		fieldId: string;
		selector?: string;
		frameId?: number;
		tabId?: number;
	}): FrameScanSummary => {
		if (typeof params.frameId === "number") {
			currentFrameId = params.frameId;
		}
		if (lastScannedFields.length === 0) {
			buildEnrichedScan(currentFrameId);
		}
		const targetField = lastScannedFields.find(
			(f) => f.fieldId === params.fieldId || (params.selector && f.selector === params.selector),
		);
		const key =
			params.selector || (targetField ? getFieldMetadataKey(targetField) : params.fieldId);
		const existing = fieldMetadataByKey.get(key) ?? fieldMetadataByKey.get(params.fieldId);
		const wasManualFailure = Boolean(existing?.needsManual || targetField?.needsManual);
		const confirmedSource = existing?.fillSource ?? targetField?.fillSource ?? "dictionary";
		const selectorToClear = params.selector || targetField?.selector;
		const targetEl = resolveFieldElement(selectorToClear);
		fieldMetadataByKey.set(
			key,
			buildBoundMetadata(
				{
					fillSource: confirmedSource,
					matchTier: existing?.matchTier ?? targetField?.matchTier ?? null,
					matchConfidence: existing?.matchConfidence ?? targetField?.matchConfidence ?? null,
					needsReview: false,
					reviewStatus: "confirmed",
					valueApplied: existing?.valueApplied ?? targetField?.currentValue,
					needsManual: false,
					attentionReason: undefined,
				},
				{
					field: targetField,
					selector: selectorToClear,
					element: targetEl,
					fallback: existing,
				},
			),
		);
		if (params.fieldId && params.fieldId !== key) {
			fieldMetadataByKey.delete(params.fieldId);
		}
		if (targetEl) {
			clearFieldHighlightForElement(targetEl);
		}
		if (targetField && confirmedSource === "ai" && !wasManualFailure) {
			const liveValue = readLiveValueForField(targetField, targetEl);
			sessionAnswerTracker.recordEdit(targetField, liveValue, {
				company: lastKnownCompany,
				element: targetEl,
				adapter: getActiveAdapter(),
			});
		}
		const summary = buildEnrichedScan(currentFrameId);
		syncOverlayFromSummary(summary);
		const scanMsg: ScanResultMessage = {
			type: "SCAN_RESULT",
			...(typeof params.tabId === "number" ? { tabId: params.tabId } : {}),
			summary,
			canUndo: lastFillSnapshots.length > 0,
			undoableFieldCount: lastFillSnapshots.length,
		};
		try {
			void chrome.runtime.sendMessage(scanMsg).catch(() => {
				// Ignore if background / side panel is not listening.
			});
		} catch {
			// Ignore if extension context was invalidated.
		}
		return summary;
	};

	const overlay = new ContentOverlayController({
		onJumpToField: (field) => {
			focusElementBySelector(field.selector);
			if (isTextLikeField(field)) {
				const resolved = resolveFieldElement(field.selector);
				trackedFocusedTextElement = resolved instanceof HTMLElement ? resolved : null;
				overlay.setFocusedTextField(field);
			} else {
				trackedFocusedTextElement = null;
				overlay.setFocusedTextField(null);
			}
		},
		onConfirmField: (field) => {
			confirmFieldReview({
				fieldId: field.fieldId,
				selector: field.selector,
				frameId: currentFrameId,
			});
		},
		onSelectVariant: async (variantId) => {
			const nextId = variantId || null;
			currentActiveVariantId = nextId;
			try {
				const profile = await localStore.getProfile();
				await localStore.setProfile({ ...profile, activeVariantId: nextId });
				overlay.setVariants(
					profile.variants.map((v) => ({
						id: v.id,
						name: v.name,
						fileName: v.fileName,
					})),
					nextId,
				);
			} catch {
				// Ignore storage write errors.
			}
		},
		onFillPage: async () => {
			const enabledCategories = await resolveOverlayEnabledCategories();
			if (!Object.values(enabledCategories).some(Boolean)) {
				overlay.setStatusNotice(ZERO_CATEGORIES_ACTIVE_NOTICE, 4500);
				return;
			}
			await handleFillFrame({
				type: "FILL_FRAME",
				frameId: currentFrameId,
				variantId: currentActiveVariantId,
				overwriteExisting: false,
				replaceDocuments: false,
				enabledCategories,
			});
		},
		onFillAnyway: async () => {
			const enabledCategories = await resolveOverlayEnabledCategories();
			if (!Object.values(enabledCategories).some(Boolean)) {
				overlay.setStatusNotice(ZERO_CATEGORIES_ACTIVE_NOTICE, 4500);
				return;
			}
			await handleFillFrame({
				type: "FILL_FRAME",
				frameId: currentFrameId,
				variantId: currentActiveVariantId,
				overwriteExisting: false,
				replaceDocuments: false,
				ignoreGate: true,
				enabledCategories,
			});
		},
		onCancelFill: () => {
			stepContinuation.pause();
			if (activeAbortController) {
				activeAbortController.abort();
			}
		},
		onRescan: () => {
			const summary = buildEnrichedScan(currentFrameId);
			syncOverlayFromSummary(summary);
			pushScanToSidePanel(currentFrameId, undefined, summary);
		},
		onFinishSetup: () => {
			if (typeof chrome === "undefined" || !chrome.runtime?.id) return;
			const openMsg: OpenDashboardMessage = {
				type: "OPEN_DASHBOARD",
				section: "onboarding",
			};
			try {
				void chrome.runtime.sendMessage(openMsg).catch(() => {
					// Ignore if background is unavailable.
				});
			} catch {
				// Ignore if extension context was invalidated.
			}
		},
		onOpenAiSettings: () => {
			if (typeof chrome === "undefined" || !chrome.runtime?.id) return;
			const openMsg: OpenDashboardMessage = {
				type: "OPEN_DASHBOARD",
				section: "ai",
			};
			try {
				void chrome.runtime.sendMessage(openMsg).catch(() => {
					// Ignore if background is unavailable.
				});
			} catch {
				// Ignore if extension context was invalidated.
			}
		},
		onUndoLastFill: () => {
			const result = performUndoLastFill();
			return result.ok ? result.notice : undefined;
		},
		onChangeCorner: async (corner) => {
			overlay.setCorner(corner);
			try {
				const currentSettings = await localStore.getSettings();
				await localStore.setSettings({
					...currentSettings,
					overlayCorner: corner,
				});
			} catch {
				// Ignore storage errors if extension context was invalidated.
			}
		},
		onDismiss: () => {
			overlayDismissed = true;
		},
		onAskAiDraft: async (field) => {
			if (typeof chrome === "undefined" || !chrome.runtime?.id) {
				return { ok: false, error: "Extension reloaded — refresh tab." };
			}
			const targetEl = resolveFieldElement(field.selector);
			if (!targetEl || !targetEl.isConnected) {
				trackedFocusedTextElement = null;
				overlay.setFocusedTextField(null);
				return { ok: false, error: "Focused field is no longer available." };
			}
			const summary = distillDom(document, window.location.href, currentFrameId);
			const res = (await chrome.runtime.sendMessage({
				type: "ASK_AI_DRAFT",
				fieldId: field.fieldId,
				label: field.label || field.name || field.fieldId,
				maxLength: field.maxLength ?? null,
				jobTitle: summary.role ?? "",
				company: summary.company ?? "",
				jobDescriptionSnippet: summary.jobDescription ?? "",
			})) as
				| {
						ok?: boolean;
						text?: string;
						truncated?: boolean;
						originalLength?: number;
						maxLength?: number;
						error?: string;
						code?: string;
				  }
				| undefined;

			if (!res?.ok || !res.text) {
				return {
					ok: false,
					error: res?.error ?? "AI drafting failed.",
					...(res?.code ? { code: res.code } : {}),
				};
			}
			const fillRes = await fillSingleField(field.selector, res.text);
			if (fillRes.ok) {
				const isTruncated = Boolean(res.truncated || fillRes.truncated);
				const effectiveMaxLength =
					fillRes.maxLength ?? res.maxLength ?? field.maxLength ?? undefined;
				const effectiveOriginalLength = res.originalLength ?? fillRes.originalLength;
				const key = getFieldMetadataKey(field);
				fieldMetadataByKey.set(
					key,
					buildBoundMetadata(
						{
							fillSource: "ai",
							matchTier: null,
							matchConfidence: null,
							needsReview: true,
							reviewStatus: "pending",
							valueApplied: fillRes.valueApplied ?? res.text,
							needsManual: false,
							attentionReason: isTruncated ? "truncated" : "uncertain",
						},
						{
							field,
							selector: field.selector,
						},
					),
				);
				setFieldHighlight(document, field.selector, "review");
				pushScanToSidePanel();
				return {
					ok: true,
					...(isTruncated ? { truncated: true } : {}),
					...(isTruncated && effectiveOriginalLength !== undefined
						? { originalLength: effectiveOriginalLength }
						: {}),
					...(isTruncated && effectiveMaxLength !== undefined
						? { maxLength: effectiveMaxLength }
						: {}),
				};
			}
			return { ok: false, error: "Could not insert drafted text." };
		},
	});
	overlay.setEnabled(false);

	const findComboboxForOption = (optionEl: HTMLElement): HTMLElement | null => {
		const listbox = optionEl.closest<HTMLElement>('[role="listbox"]');
		const listboxId = listbox?.getAttribute("id")?.trim();
		if (listboxId) {
			const comboboxes = queryDeepSelectorAll<HTMLElement>(
				document,
				'[role="combobox"], button[aria-haspopup="listbox"]',
			);
			const controlled = comboboxes.find((cb) => {
				const ids = [
					...(cb.getAttribute("aria-controls")?.split(/\s+/) ?? []),
					...(cb.getAttribute("aria-owns")?.split(/\s+/) ?? []),
				];
				return ids.includes(listboxId);
			});
			if (controlled) return controlled;
		}

		const inlineContainer = optionEl.parentElement?.closest(
			".select__container, .select-shell, .select, .field",
		);
		const inlineCombo = inlineContainer?.querySelector<HTMLElement>(
			'[role="combobox"], button[aria-haspopup="listbox"]',
		);
		if (inlineCombo) return inlineCombo;

		const labelledByIds = listbox?.getAttribute("aria-labelledby")?.split(/\s+/).filter(Boolean);
		if (labelledByIds && labelledByIds.length > 0 && listbox) {
			for (const lblId of labelledByIds) {
				const labelEl = findElementByIdInRoot(listbox, lblId, document);
				const forId = labelEl?.getAttribute("for");
				if (forId) {
					const target = findElementByIdInRoot(labelEl ?? listbox, forId, document);
					if (target instanceof HTMLElement) return target;
				}
			}
		}

		return queryDeepSelector<HTMLElement>(
			document,
			'[role="combobox"][aria-expanded="true"], button[aria-haspopup="listbox"][aria-expanded="true"]',
		);
	};

	const pushScanToSidePanel = (
		frameId = currentFrameId,
		tabId?: number,
		preBuiltSummary?: FrameScanSummary,
	) => {
		if (isFilling || !isActiveContext()) return;
		const editedFieldIds = Array.from(pendingEditedFieldIds);
		pendingEditedFieldIds.clear();
		const editedFieldId = editedFieldIds[editedFieldIds.length - 1];

		for (const queuedId of editedFieldIds) {
			const editedField = lastScannedFields.find((f) => f.fieldId === queuedId);
			if (editedField) {
				const key = getFieldMetadataKey(editedField);
				const existing = fieldMetadataByKey.get(key) ?? fieldMetadataByKey.get(editedField.fieldId);
				if (existing) {
					fieldMetadataByKey.set(
						key,
						buildBoundMetadata(
							{
								fillSource: "manual",
								matchTier: existing.matchTier,
								matchConfidence: existing.matchConfidence,
								needsReview: false,
								reviewStatus: "confirmed",
								valueApplied: existing.valueApplied,
								needsManual: false,
								attentionReason: undefined,
								skippedByCategory: undefined,
								skippedCategory: undefined,
							},
							{
								field: editedField,
								selector: editedField.selector,
								fallback: existing,
							},
						),
					);
					if (key !== editedField.fieldId) {
						fieldMetadataByKey.delete(editedField.fieldId);
					}
				}
			}
		}

		const summary =
			preBuiltSummary && !editedFieldId ? preBuiltSummary : buildEnrichedScan(frameId);
		syncOverlayFromSummary(summary);
		if (typeof chrome === "undefined" || !chrome.runtime?.id) return;
		const response: ScanResultMessage = {
			type: "SCAN_RESULT",
			...(typeof tabId === "number" ? { tabId } : {}),
			summary,
			...(editedFieldId ? { editedFieldId } : {}),
			canUndo: lastFillSnapshots.length > 0,
			undoableFieldCount: lastFillSnapshots.length,
		};
		try {
			void chrome.runtime
				.sendMessage(response)
				.then((ack: { ok?: boolean; frameId?: number } | undefined) => {
					if (typeof ack?.frameId === "number") {
						currentFrameId = ack.frameId;
					}
				})
				.catch(() => {
					// Ignore if side panel / background is not listening.
				});
		} catch {
			// Ignore if extension context was invalidated after reload.
		}
	};

	const resetRouteStateAndScheduleScan = (): void => {
		fieldMetadataByKey.clear();
		lastFillSnapshots = [];
		overlay.setCanUndo(false);
		pendingEditedFieldIds.clear();
		lastScannedFields = [];
		trackedFocusedTextElement = null;
		overlay.setFocusedTextField(null);
		clearFieldHighlights(document);
		syncedTopFrameGate = {
			hasCaptcha: false,
			hasLoginWall: false,
			gateSeverity: "none",
			gateReasons: [],
		};
		schedulePushScan();
	};

	const handleRouteTransition = (
		nextRawUrl: string,
		explicitIsSameApplication?: boolean,
	): boolean => {
		const nextBaseUrl = stripUrlHash(nextRawUrl);
		if (!nextBaseUrl) {
			return false;
		}
		if (nextBaseUrl === lastKnownRouteBaseUrl && explicitIsSameApplication !== false) {
			return false;
		}

		const comparisonUrl = stepContinuation.getApplicationUrl() ?? lastKnownRouteBaseUrl;
		const sameApplication =
			typeof explicitIsSameApplication === "boolean"
				? explicitIsSameApplication
				: Boolean(comparisonUrl && isSameApplicationUrl(comparisonUrl, nextBaseUrl));

		if (isFilling) {
			lastKnownRouteBaseUrl = nextBaseUrl;
			if (!sameApplication) {
				stepContinuation.pause();
				pendingRouteResetAfterFill = true;
				return true;
			}
			return false;
		}

		if (stepContinuation.isActive()) {
			if (sameApplication) {
				lastKnownRouteBaseUrl = nextBaseUrl;
				fieldMetadataByKey.clear();
				schedulePushScan();
				return false;
			}
			stepContinuation.pause();
			lastKnownRouteBaseUrl = nextBaseUrl;
			resetRouteStateAndScheduleScan();
			return true;
		}

		lastKnownRouteBaseUrl = nextBaseUrl;
		resetRouteStateAndScheduleScan();
		return true;
	};

	const handlePopState = () => {
		if (!isActiveContext()) {
			teardown();
			return;
		}
		handleRouteTransition(boundWindow.location?.href ?? "");
	};

	const teardown = () => {
		if (disposed) return;
		disposed = true;
		if (scanPushTimer !== null) {
			boundWindow.clearTimeout(scanPushTimer);
			scanPushTimer = null;
		}
		boundWindow.removeEventListener("popstate", handlePopState);
		mutationWatcher?.disconnect();
		mutationWatcher = null;
		stopConfirmationWatcher?.();
	};

	const schedulePushScan = (event?: Event) => {
		if (!isActiveContext()) {
			teardown();
			return;
		}
		if (!isFilling && event && event.isTrusted) {
			const eventTarget = getEventTarget(event);
			if (event.type === "input" || event.type === "change") {
				stepContinuation.pause();
				clearFieldHighlightForElement(eventTarget);
				const field = findFieldForElement(eventTarget);
				if (field) {
					trackUserFieldEdit(field, eventTarget, false);
				}
			} else if (event.type === "click" && eventTarget instanceof HTMLElement) {
				if (isSubmitButtonElement(eventTarget)) {
					const { form, bypassValidation } = resolveFormForSubmitTarget(eventTarget);
					if (canFlushForForm(form, bypassValidation)) {
						flushAutoSaveAnswers();
					}
				}
				const optionEl = eventTarget.closest<HTMLElement>(
					'[role="option"], .select__option, .ant-select-item-option',
				);
				const yesnoGroup = eventTarget.closest(
					'.ashby-application-form-input-yesno, [class*="yesno"]',
				);
				const yesnoInput = yesnoGroup?.querySelector<HTMLInputElement>('input[type="checkbox"]');
				if (optionEl) {
					stepContinuation.pause();
					const comboboxEl = findComboboxForOption(optionEl);
					if (comboboxEl) {
						clearFieldHighlightForElement(comboboxEl);
						const field = findFieldForElement(comboboxEl);
						if (field) trackUserFieldEdit(field, comboboxEl, true);
					}
				} else if (yesnoInput) {
					stepContinuation.pause();
					clearFieldHighlightForElement(yesnoGroup);
					const field = findFieldForElement(yesnoInput);
					if (field) trackUserFieldEdit(field, yesnoInput, true);
				} else if (eventTarget.closest(".react-datepicker")) {
					stepContinuation.pause();
					const dateInput = resolveDatepickerInput(eventTarget);
					const dateField = dateInput ? findFieldForElement(dateInput) : null;
					if (dateField) {
						trackUserFieldEdit(dateField, dateInput, true);
						clearFieldHighlightForElement(dateInput);
					}
				} else {
					const ariaRadioGroup = eventTarget.closest('[role="radiogroup"]');
					if (ariaRadioGroup && !ariaRadioGroup.querySelector('input[type="radio"]')) {
						stepContinuation.pause();
						clearFieldHighlightForElement(ariaRadioGroup);
						const field = findFieldForElement(ariaRadioGroup);
						if (field) trackUserFieldEdit(field, ariaRadioGroup, true);
					} else {
						const clickedRadio = resolveClickedRadioInput(eventTarget);
						if (clickedRadio) {
							stepContinuation.pause();
							clearFieldHighlightForElement(clickedRadio);
							const field = findFieldForElement(clickedRadio);
							if (field) trackUserFieldEdit(field, clickedRadio, true);
						} else {
							const ariaCheckbox = resolveAriaCheckboxTarget(eventTarget);
							if (ariaCheckbox) {
								stepContinuation.pause();
								clearFieldHighlightForElement(ariaCheckbox);
								const field = findFieldForElement(ariaCheckbox);
								if (field) trackUserFieldEdit(field, ariaCheckbox, true);
							}
						}
					}
				}
			} else if (event.type === "keydown" && eventTarget instanceof HTMLElement) {
				const ariaCheckbox = resolveAriaCheckboxTarget(eventTarget);
				if (ariaCheckbox) {
					stepContinuation.pause();
					clearFieldHighlightForElement(ariaCheckbox);
					const field = findFieldForElement(ariaCheckbox);
					if (field) trackUserFieldEdit(field, ariaCheckbox, true);
				}
			}
		}
		if (scanPushTimer !== null) {
			boundWindow.clearTimeout(scanPushTimer);
		}
		scanPushTimer = boundWindow.setTimeout(() => {
			scanPushTimer = null;
			if (!isActiveContext()) {
				teardown();
				return;
			}
			pushScanToSidePanel();
		}, SCAN_PUSH_DEBOUNCE_MS);
	};

	// Multi-step SPA mutation watcher (e.g. Workday, SmartRecruiters, Taleo, iCIMS, Rippling, Ashby, Workable)
	if (boundDocument.body) {
		mutationWatcher = createMutationWatcher(
			boundDocument.body,
			(event) => {
				if (!isActiveContext()) {
					teardown();
					return;
				}
				schedulePushScan();
				const gate = detectCaptchaOrLoginWall(boundDocument);
				const nextRequest = stepContinuation.shouldContinue({
					currentSignature: event.currentSignature,
					fieldCount: event.fieldCount,
					isFilling,
					hasCaptcha:
						gate.hasCaptcha ||
						gate.hasLoginWall ||
						syncedTopFrameGate.hasCaptcha ||
						syncedTopFrameGate.hasLoginWall,
					currentUrl: boundWindow.location?.href ?? "",
				});
				if (nextRequest) {
					void handleFillFrame(nextRequest, false);
				}
			},
			250,
			{
				isPaused: () => {
					if (!isActiveContext()) {
						teardown();
						return true;
					}
					return isFilling;
				},
			},
		);
	}

	// Track focused text/textarea/number fields for the bottom-right pill's "Ask Pipo" button.
	document.addEventListener(
		"focusin",
		(event) => {
			if (!event.isTrusted) return;
			if (isOverlayFocusEvent(event)) {
				if (trackedFocusedTextElement && !trackedFocusedTextElement.isConnected) {
					trackedFocusedTextElement = null;
					overlay.setFocusedTextField(null);
				}
				return;
			}
			const target = getEventTarget(event);
			const field = findFieldForElement(target);
			if (field && isTextLikeField(field)) {
				const resolved =
					target instanceof HTMLElement ? target : resolveFieldElement(field.selector);
				trackedFocusedTextElement = resolved instanceof HTMLElement ? resolved : null;
				overlay.setFocusedTextField(field);
				return;
			}
			if (field || isHostFormControl(target)) {
				trackedFocusedTextElement = null;
				overlay.setFocusedTextField(null);
				return;
			}
			if (trackedFocusedTextElement && !trackedFocusedTextElement.isConnected) {
				trackedFocusedTextElement = null;
				overlay.setFocusedTextField(null);
			}
		},
		true,
	);

	const handleKeyDown = (event: KeyboardEvent) => {
		if (isFilling || !event.isTrusted || event.repeat) return;
		if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
		const isToggleKey =
			event.key === " " ||
			event.key === "Spacebar" ||
			event.key === "Enter" ||
			event.code === "Space";
		if (!isToggleKey) return;
		const eventTarget = getEventTarget(event);
		if (!(eventTarget instanceof HTMLElement)) return;
		if (!resolveAriaCheckboxTarget(eventTarget)) return;
		schedulePushScan(event);
	};

	// Keep the Side Panel's field list in sync as the user types or picks answers.
	document.addEventListener("input", schedulePushScan, true);
	document.addEventListener("change", schedulePushScan, true);
	document.addEventListener("click", schedulePushScan, true);
	document.addEventListener("keydown", handleKeyDown, true);

	// Non-blocking submit capture: auto-save eligible custom answers without delaying native submission.
	document.addEventListener(
		"submit",
		(event) => {
			if (isFilling || event.defaultPrevented) return;
			const form = event.target instanceof HTMLFormElement ? event.target : null;
			if (!canFlushForForm(form)) return;
			flushAutoSaveAnswers();
		},
		true,
	);

	// Passive confirmation detector: upgrades filled -> submitted on explicit confirmation signals
	stopConfirmationWatcher = watchForConfirmation(
		boundDocument,
		() => (isActiveContext() && boundWindow.location ? boundWindow.location.href : ""),
		() => {
			if (!isActiveContext()) {
				teardown();
				return;
			}
			stepContinuation.pause();
			flushAutoSaveAnswers();
			const msg: UpdateApplicationStatusMessage = {
				type: "UPDATE_APPLICATION_STATUS",
				url: boundWindow.location.href,
				status: "submitted",
			};
			void chrome.runtime.sendMessage(msg).catch(() => {
				// Ignore if background is unavailable.
			});
		},
		{
			isPaused: () => {
				if (!isActiveContext()) {
					teardown();
					return true;
				}
				return isFilling;
			},
		},
	);

	boundWindow.addEventListener("popstate", handlePopState);
	boundWindow.addEventListener("pagehide", teardown, { once: true });

	async function handleFillFrame(
		message: FillFrameMessage,
		userInitiated = true,
	): Promise<FillCompleteMessage> {
		if (activeAbortController) {
			activeAbortController.abort();
		}
		const controller = new AbortController();
		activeAbortController = controller;
		const runGeneration = ++activeFillGeneration;
		const isCurrentRun = (): boolean =>
			activeFillGeneration === runGeneration && activeAbortController === controller;
		isFilling = true;
		pendingRouteResetAfterFill = false;
		const fillStartUrl = boundWindow.location?.href ?? "";
		const fillRunId =
			typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
				? crypto.randomUUID()
				: `fill-${Date.now()}-${Math.random().toString(36).slice(2)}`;
		const buildSupersededCompleteMessage = (
			frameId = message.frameId ?? currentFrameId,
			overrides?: Partial<FillCompleteMessage>,
		): FillCompleteMessage => ({
			type: "FILL_COMPLETE",
			tabId: message.tabId,
			fillRunId,
			frameId,
			filledCount: 0,
			totalCount: 0,
			missingFields: [],
			outcomes: [],
			truncatedFields: [],
			completionStatus: "empty",
			cancelled: true,
			hasCaptcha: false,
			hasLoginWall: false,
			blockedByGate: false,
			canUndo: false,
			undoableFieldCount: 0,
			...overrides,
		});
		const preSignature = document.body ? computeFormStepSignature(document.body).signature : "";
		overlayDismissed = false;
		lastFillSnapshots = [];
		overlay.setCanUndo(false);
		overlay.setStatusNotice(null, 0);
		clearFieldHighlights(document);
		let completedPostScan: FrameScanSummary | undefined;

		try {
			const [profile, dictionary, settings] = await Promise.all([
				localStore.getProfile(),
				localStore.getDictionary(),
				localStore.getSettings(),
			]);
			if (!isCurrentRun()) {
				return buildSupersededCompleteMessage();
			}

			showOverlayEnabled = settings.showOverlay;
			autoSaveAnswersEnabled = settings.autoSaveAnswers;
			overlay.setAiConfigured(isAiProviderConfigured(settings));
			overlay.setEnabled(showOverlayEnabled);
			const readiness = evaluateFillReadiness({ profile });
			overlay.setCanFillProfile(readiness.canFillProfile);
			const targetVariantId = message.variantId ?? profile.activeVariantId;
			currentActiveVariantId = targetVariantId ?? profile.variants[0]?.id ?? null;
			overlay.setVariants(
				profile.variants.map((v) => ({
					id: v.id,
					name: v.name,
					fileName: v.fileName,
				})),
				currentActiveVariantId,
			);

			if (typeof message.frameId === "number") {
				currentFrameId = message.frameId;
			}
			const frameId = message.frameId ?? currentFrameId;
			const preScan = withSyncedTopFrameGate(distillDom(document, window.location.href, frameId));
			lastScannedFields = preScan.fields;

			const abortPreFill = (options: {
				completionStatus: NonNullable<FillCompleteMessage["completionStatus"]>;
				blockedByGate: boolean;
				missingFields?: DetectedField[];
				statusNotice?: string;
				error?: string;
			}): FillCompleteMessage => {
				completedPostScan = preScan;
				syncOverlayFromSummary(preScan);
				if (options.statusNotice !== undefined) {
					overlay.setStatusNotice(options.statusNotice, 4500);
				}
				stepContinuation.pause();
				const msg: FillCompleteMessage = {
					type: "FILL_COMPLETE",
					tabId: message.tabId,
					fillRunId,
					frameId,
					filledCount: 0,
					totalCount: preScan.fieldCount,
					missingFields: options.missingFields ?? [],
					outcomes: [],
					summary: preScan,
					truncatedFields: [],
					completionStatus: options.completionStatus,
					cancelled: false,
					hasCaptcha: preScan.hasCaptcha,
					hasLoginWall: preScan.hasLoginWall,
					blockedByGate: options.blockedByGate,
					canUndo: false,
					undoableFieldCount: 0,
					...(options.error !== undefined ? { error: options.error } : {}),
				};
				void chrome.runtime.sendMessage(msg).catch(() => {
					// Ignore when side panel is closed.
				});
				return msg;
			};

			if (!readiness.canFillProfile) {
				const notice = readiness.profileBlockedReason ?? PROFILE_INCOMPLETE_NOTICE;
				return abortPreFill({
					completionStatus: "empty",
					blockedByGate: false,
					statusNotice: notice,
					error: notice,
				});
			}

			if (!message.ignoreGate && (preScan.hasCaptcha || preScan.hasLoginWall)) {
				return abortPreFill({
					completionStatus: "blocked_captcha",
					blockedByGate: true,
					missingFields: preScan.fields.filter(isMissingRequiredField),
				});
			}

			settingsAutofillCategories = normalizeAutofillCategories(settings.autofillCategories);
			const enabledCategories: AutofillCategories = {
				...DEFAULT_AUTOFILL_CATEGORIES,
				...settingsAutofillCategories,
				...(message.enabledCategories ?? syncedCategoryOverrides ?? {}),
			};
			if (!Object.values(enabledCategories).some(Boolean)) {
				return abortPreFill({
					completionStatus: "empty",
					blockedByGate: false,
					statusNotice: ZERO_CATEGORIES_ACTIVE_NOTICE,
					error: ZERO_CATEGORIES_ACTIVE_NOTICE,
				});
			}

			for (const [metaKey, meta] of fieldMetadataByKey.entries()) {
				if (meta.skippedByCategory) {
					fieldMetadataByKey.delete(metaKey);
				}
			}

			const fieldKeyById = new Map<string, string>();
			const fieldById = new Map<string, DetectedField>();
			const fieldBySelector = new Map<string, DetectedField>();
			for (const field of preScan.fields) {
				fieldKeyById.set(field.fieldId, getFieldMetadataKey(field));
				fieldById.set(field.fieldId, field);
				if (field.selector) {
					fieldBySelector.set(field.selector, field);
				}
			}
			if (showOverlayEnabled && preScan.fields.length > 0) {
				overlay.setFilling(true, preScan.fields.length);
			}

			let resumeFile: ResumeFilePayload | null = null;
			let coverLetterFile: ResumeFilePayload | null = null;
			const warnings: string[] = [];
			const targetVariant =
				profile.variants.find((v) => v.id === targetVariantId) ?? profile.variants[0] ?? null;
			const hasDocumentFileInput = preScan.hasDocumentFileInput ?? preScan.hasFileInput;
			const hasDocumentTarget = hasDocumentFileInput || preScan.hasAttachmentChip;
			const shouldLoadResume = enabledCategories.documents && hasDocumentTarget;
			const shouldLoadCoverLetter =
				enabledCategories.documents &&
				hasDocumentTarget &&
				Boolean(targetVariant?.coverLetterBlobKey);
			const documentFilePromises = new Map<
				"resume" | "cover_letter",
				Promise<ResumeFilePayload | null>
			>();
			const loadDocumentFile = (
				kind: "resume" | "cover_letter",
			): Promise<ResumeFilePayload | null> => {
				const cached = documentFilePromises.get(kind);
				if (cached) {
					return cached;
				}
				const promise = (async (): Promise<ResumeFilePayload | null> => {
					if (!enabledCategories.documents) {
						return null;
					}
					if (kind === "cover_letter" && !targetVariant?.coverLetterBlobKey) {
						return null;
					}
					try {
						const res = (await chrome.runtime.sendMessage({
							type: "GET_RESUME_FILE",
							variantId: targetVariantId,
							kind,
						} as GetResumeFileMessage)) as ResumeFileResponse | undefined;
						if (!isCurrentRun()) {
							return null;
						}
						if (res?.found && res.base64Chunks.length > 0) {
							return {
								fileName: res.fileName,
								mimeType: res.mimeType,
								base64Chunks: res.base64Chunks,
							};
						}
						if (kind === "resume") {
							if (res?.error) {
								warnings.push(res.error);
							} else if (res?.found && res.base64Chunks.length === 0) {
								warnings.push("Resume PDF file was empty and could not be attached.");
							} else if (targetVariant?.blobKey) {
								warnings.push("Resume PDF blob not found in local vault.");
							} else {
								warnings.push(
									"No resume PDF found to attach — attach manually or upload in Vault.",
								);
							}
						} else if (res?.error) {
							warnings.push(`Cover letter: ${res.error}`);
						} else if (targetVariant?.coverLetterBlobKey) {
							warnings.push("Cover letter file not found in local vault.");
						}
						return null;
					} catch (err) {
						if (!isCurrentRun()) {
							return null;
						}
						if (kind === "resume") {
							warnings.push(
								err instanceof Error
									? `Failed to load resume file: ${err.message}`
									: "Failed to load resume file from local vault.",
							);
						} else {
							warnings.push(
								err instanceof Error
									? `Failed to load cover letter file: ${err.message}`
									: "Failed to load cover letter file from local vault.",
							);
						}
						return null;
					}
				})();
				documentFilePromises.set(kind, promise);
				return promise;
			};

			if (shouldLoadResume || shouldLoadCoverLetter) {
				[resumeFile, coverLetterFile] = await Promise.all([
					shouldLoadResume ? loadDocumentFile("resume") : Promise.resolve(null),
					shouldLoadCoverLetter ? loadDocumentFile("cover_letter") : Promise.resolve(null),
				]);
			}
			if (!isCurrentRun()) {
				return buildSupersededCompleteMessage(frameId);
			}

			const result = await fillForm(document, window.location.href, {
				profile,
				dictionary: dictionary.entries,
				resumeFile,
				coverLetterFile,
				...(enabledCategories.documents ? { loadDocumentFile } : {}),
				coverLetterText: targetVariant?.coverLetterText ?? null,
				overwriteExisting: message.overwriteExisting,
				replaceDocuments: Boolean(message.replaceDocuments),
				ignoreGate: Boolean(message.ignoreGate),
				enabledCategories,
				signal: controller.signal,
				frameId,
				applyHighlights: true,
				scrollToFirstMissing: true,
				initialSummary: preScan,
				onProgress: (event) => {
					if (!isCurrentRun()) return;
					if (showOverlayEnabled) {
						overlay.setFillProgress(event.completed, event.total, event.currentLabel);
					}
					const progressMsg: FillProgressMessage = {
						type: "FILL_PROGRESS",
						tabId: message.tabId,
						frameId,
						completed: event.completed,
						total: event.total,
						currentLabel: event.currentLabel,
					};
					void chrome.runtime.sendMessage(progressMsg).catch(() => {
						// Ignore when side panel is closed.
					});
				},
			});

			if (!isCurrentRun()) {
				return buildSupersededCompleteMessage(frameId, {
					filledCount: result.filledCount,
					totalCount: result.totalCount,
					outcomes: result.outcomes,
					matchedDictionaryEntryIds: result.matchedDictionaryEntryIds,
					truncatedFields: result.truncatedFields,
					completionStatus: result.completionStatus,
					warnings: warnings.length > 0 ? warnings : undefined,
					cancelled: true,
					hasCaptcha: result.hasCaptcha,
					...(message.ignoreGate ? { gateOverridden: true } : {}),
				});
			}

			const rawPostScan = result.postScan ?? distillDom(document, window.location.href, frameId);
			for (const field of rawPostScan.fields) {
				if (!fieldKeyById.has(field.fieldId)) {
					fieldKeyById.set(field.fieldId, getFieldMetadataKey(field));
				}
				fieldById.set(field.fieldId, field);
				if (field.selector) {
					fieldBySelector.set(field.selector, field);
				}
			}

			for (const outcome of result.outcomes) {
				const key = outcome.selector || fieldKeyById.get(outcome.fieldId) || outcome.fieldId;
				const matchedField =
					(outcome.selector ? fieldBySelector.get(outcome.selector) : undefined) ??
					fieldById.get(outcome.fieldId);
				if (outcome.status === "filled") {
					const needsReview = Boolean(outcome.needsReview);
					const attentionReason =
						outcome.attentionReason ??
						(outcome.truncated ? "truncated" : needsReview ? "uncertain" : undefined);
					fieldMetadataByKey.set(
						key,
						buildBoundMetadata(
							{
								fillSource: outcome.source,
								matchTier: outcome.matchTier ?? null,
								matchConfidence: outcome.matchConfidence ?? null,
								needsReview,
								reviewStatus: needsReview ? "pending" : "none",
								valueApplied: outcome.valueApplied,
								needsManual: false,
								...(needsReview && attentionReason ? { attentionReason } : {}),
							},
							{
								field: matchedField,
								selector: outcome.selector || matchedField?.selector,
							},
						),
					);
					if (outcome.fieldId && outcome.fieldId !== key) {
						fieldMetadataByKey.delete(outcome.fieldId);
					}
				} else if (outcome.status === "needs_manual") {
					fieldMetadataByKey.set(
						key,
						buildBoundMetadata(
							{
								fillSource: "none",
								matchTier: null,
								matchConfidence: null,
								needsReview: false,
								reviewStatus: "none",
								needsManual: true,
								attentionReason: outcome.attentionReason ?? "needs_manual",
							},
							{
								field: matchedField,
								selector: outcome.selector || matchedField?.selector,
							},
						),
					);
					if (outcome.fieldId && outcome.fieldId !== key) {
						fieldMetadataByKey.delete(outcome.fieldId);
					}
				} else if (
					outcome.status === "skipped" &&
					(outcome.source === "none" || matchedField?.skippedByCategory)
				) {
					fieldMetadataByKey.set(
						key,
						buildBoundMetadata(
							{
								fillSource: "none",
								matchTier: null,
								matchConfidence: null,
								needsReview: false,
								reviewStatus: "none",
								needsManual: false,
								skippedByCategory: true,
								...(outcome.skippedCategory ? { skippedCategory: outcome.skippedCategory } : {}),
							},
							{
								field: matchedField,
								selector: outcome.selector || matchedField?.selector,
							},
						),
					);
					if (outcome.fieldId && outcome.fieldId !== key) {
						fieldMetadataByKey.delete(outcome.fieldId);
					}
				} else if (outcome.status === "unmatched") {
					fieldMetadataByKey.delete(key);
					if (outcome.fieldId && outcome.fieldId !== key) {
						fieldMetadataByKey.delete(outcome.fieldId);
					}
				} else if (
					outcome.status === "skipped" &&
					(outcome.source === "manual" || outcome.source === "resume")
				) {
					const existingByKey = fieldMetadataByKey.get(key);
					const existingById =
						outcome.fieldId && outcome.fieldId !== key
							? fieldMetadataByKey.get(outcome.fieldId)
							: undefined;
					if (existingByKey?.needsManual && existingByKey.attentionReason !== "value_mismatch") {
						fieldMetadataByKey.delete(key);
					}
					if (existingById?.needsManual && existingById.attentionReason !== "value_mismatch") {
						fieldMetadataByKey.delete(outcome.fieldId);
					}
				}
			}

			lastFillSnapshots = result.undoSnapshots;
			overlay.setCanUndo(lastFillSnapshots.length > 0);
			overlay.setFilling(false);

			const postScan = enrichScanSummary(rawPostScan);
			completedPostScan = postScan;
			const requiredMissingFields = postScan.fields.filter(isMissingRequiredField);
			syncOverlayFromSummary(postScan);

			if (shouldAutoLogApplication(result, settings.autoLogOnFill)) {
				const selectedVariant =
					profile.variants.find((v) => v.id === targetVariantId) ?? profile.variants[0] ?? null;
				const matchResult = scoreResumeAgainstJd(preScan.jobDescription, selectedVariant);
				const logMsg: LogApplicationMessage = {
					type: "LOG_APPLICATION",
					url: window.location.href,
					company: preScan.company,
					role: preScan.role,
					atsPlatform: preScan.atsPlatform,
					jobKey: preScan.jobKey,
					resumeVariantId: message.variantId ?? profile.activeVariantId,
					status: "filled",
					...(preScan.jobDescription ? { jobDescription: preScan.jobDescription } : {}),
					...(matchResult.score !== null ? { matchScore: matchResult.score } : {}),
				};
				void chrome.runtime.sendMessage(logMsg).catch(() => {
					// Ignore background error.
				});
			}

			const visitedOutcomeKeys = new Set<string>();
			for (const outcome of result.outcomes) {
				if (outcome.selector) visitedOutcomeKeys.add(outcome.selector);
				visitedOutcomeKeys.add(outcome.fieldId);
			}
			const hasUnvisitedNewlyMountedFields = postScan.fields.some(
				(field) =>
					!field.filled &&
					!visitedOutcomeKeys.has(field.selector) &&
					!visitedOutcomeKeys.has(field.fieldId),
			);
			const postSignature = hasUnvisitedNewlyMountedFields
				? ""
				: document.body
					? computeFormStepSignature(document.body).signature
					: preSignature;
			const currentHrefAfterFill = boundWindow.location?.href ?? "";
			const crossedApplicationDuringFill =
				pendingRouteResetAfterFill ||
				Boolean(
					fillStartUrl &&
						currentHrefAfterFill &&
						!isSameApplicationUrl(fillStartUrl, currentHrefAfterFill),
				);
			if (crossedApplicationDuringFill) {
				pendingRouteResetAfterFill = true;
				stepContinuation.pause();
			} else {
				stepContinuation.onFillComplete({
					userInitiated,
					request: message,
					cancelled: result.cancelled,
					hasCaptcha:
						result.hasCaptcha ||
						postScan.hasLoginWall ||
						syncedTopFrameGate.hasCaptcha ||
						syncedTopFrameGate.hasLoginWall,
					preSignature,
					postSignature,
					applicationUrl: fillStartUrl || currentHrefAfterFill,
				});
			}

			const completeMsg: FillCompleteMessage = {
				type: "FILL_COMPLETE",
				tabId: message.tabId,
				fillRunId,
				frameId,
				filledCount: result.filledCount,
				totalCount: result.totalCount,
				missingFields: requiredMissingFields,
				outcomes: result.outcomes,
				matchedDictionaryEntryIds: result.matchedDictionaryEntryIds,
				summary: postScan,
				truncatedFields: result.truncatedFields,
				completionStatus: result.completionStatus,
				warnings: warnings.length > 0 ? warnings : undefined,
				cancelled: result.cancelled,
				hasCaptcha: result.hasCaptcha,
				hasLoginWall: postScan.hasLoginWall,
				blockedByGate: false,
				...(message.ignoreGate ? { gateOverridden: true } : {}),
				canUndo: crossedApplicationDuringFill ? false : lastFillSnapshots.length > 0,
				undoableFieldCount: crossedApplicationDuringFill ? 0 : lastFillSnapshots.length,
			};

			void chrome.runtime.sendMessage(completeMsg).catch(() => {
				// Ignore when side panel is closed.
			});

			return completeMsg;
		} catch (err) {
			if (!isCurrentRun()) {
				return buildSupersededCompleteMessage();
			}
			const errorMsg: FillCompleteMessage = {
				type: "FILL_COMPLETE",
				tabId: message.tabId,
				fillRunId,
				frameId: message.frameId ?? currentFrameId,
				filledCount: 0,
				totalCount: 0,
				missingFields: [],
				outcomes: [],
				truncatedFields: [],
				completionStatus: "empty",
				cancelled: false,
				hasCaptcha: false,
				hasLoginWall: false,
				blockedByGate: false,
				canUndo: false,
				undoableFieldCount: 0,
				error: err instanceof Error ? err.message : "Failed to fill form.",
			};
			if (typeof chrome !== "undefined" && typeof chrome.runtime?.sendMessage === "function") {
				try {
					void chrome.runtime.sendMessage(errorMsg).catch(() => {
						// Ignore when side panel or background is unavailable.
					});
				} catch {
					// Ignore if extension context was invalidated.
				}
			}
			return errorMsg;
		} finally {
			if (isCurrentRun()) {
				isFilling = false;
				overlay.setFilling(false);
				activeAbortController = null;
				stopConfirmationWatcher?.flushPending();
				if (pendingRouteResetAfterFill) {
					pendingRouteResetAfterFill = false;
					stepContinuation.pause();
					resetRouteStateAndScheduleScan();
				} else {
					pushScanToSidePanel(message.frameId ?? currentFrameId, message.tabId, completedPostScan);
				}
				mutationWatcher?.flushPending();
			}
		}
	}

	// Keep overlay visibility and resume variants synced with local storage updates.
	if (typeof chrome !== "undefined" && chrome.storage?.onChanged) {
		chrome.storage.onChanged.addListener((changes, areaName) => {
			if (areaName !== "local") return;
			if (changes.settings) {
				const nextSettings = changes.settings.newValue as
					| {
							showOverlay?: boolean;
							overlayCorner?: string;
							autoSaveAnswers?: boolean;
							aiProvider?: string;
							apiKeys?: Record<string, string | undefined>;
							autofillCategories?: Partial<AutofillCategories>;
					  }
					| undefined;
				const prevEffective = getEffectiveAutofillCategories();
				settingsAutofillCategories = normalizeAutofillCategories(nextSettings?.autofillCategories);
				const nextEffective = getEffectiveAutofillCategories();
				const reconciled = reconcileSkippedCategoryMetadata(prevEffective, nextEffective);
				const nextShowOverlay =
					typeof nextSettings?.showOverlay === "boolean"
						? nextSettings.showOverlay
						: DEFAULT_SHOW_OVERLAY;
				const parsedCorner = OverlayCornerSchema.safeParse(nextSettings?.overlayCorner);
				const nextOverlayCorner = parsedCorner.success ? parsedCorner.data : DEFAULT_OVERLAY_CORNER;
				autoSaveAnswersEnabled =
					typeof nextSettings?.autoSaveAnswers === "boolean"
						? nextSettings.autoSaveAnswers
						: DEFAULT_AUTO_SAVE_ANSWERS;
				hasSettingsUpdateFromStorage = true;
				const wasShowOverlayEnabled = showOverlayEnabled;
				showOverlayEnabled = nextShowOverlay;
				overlay.setCorner(nextOverlayCorner);
				overlay.setAiConfigured(isAiProviderConfigured(nextSettings));
				if (showOverlayEnabled) {
					overlayDismissed = false;
					overlay.resetDismissed();
					if (!wasShowOverlayEnabled) {
						overlay.restore();
					}
				}
				overlay.setEnabled(showOverlayEnabled);
				if ((reconciled.metadataChanged || reconciled.effectiveChanged) && !isFilling) {
					pushScanToSidePanel(currentFrameId);
				} else if (showOverlayEnabled && !overlayDismissed) {
					syncOverlayFromSummary(buildEnrichedScan(currentFrameId));
				}
			}
			if (changes.profile) {
				void syncProfileVariantsToOverlay();
			}
		});
	}

	// Initial form detection: push SCAN_RESULT to register frame and update badge even when overlay is disabled.
	void (async () => {
		try {
			const [settings] = await Promise.all([
				localStore.getSettings(),
				syncProfileVariantsToOverlay(),
			]);
			if (!isActiveContext()) return;
			if (!hasSettingsUpdateFromStorage) {
				showOverlayEnabled = settings.showOverlay;
				autoSaveAnswersEnabled = settings.autoSaveAnswers;
				settingsAutofillCategories = normalizeAutofillCategories(settings.autofillCategories);
				overlay.setCorner(settings.overlayCorner);
				overlay.setAiConfigured(isAiProviderConfigured(settings));
				overlay.setEnabled(showOverlayEnabled);
			}
			pushScanToSidePanel(currentFrameId);
		} catch {
			// Ignore initialization errors if storage is unavailable.
		}
	})();

	chrome.runtime.onMessage.addListener((rawMessage, _sender, sendResponse) => {
		const parsed = PipoMessageSchema.safeParse(rawMessage);
		if (!parsed.success) {
			return false;
		}

		const message = parsed.data;

		switch (message.type) {
			case "SCAN_FRAME": {
				if (typeof message.frameId === "number") {
					currentFrameId = message.frameId;
				}
				const summary = buildEnrichedScan(currentFrameId);
				syncOverlayFromSummary(summary);
				const response: ScanResultMessage = {
					type: "SCAN_RESULT",
					...(typeof message.tabId === "number" ? { tabId: message.tabId } : {}),
					summary,
					canUndo: lastFillSnapshots.length > 0,
					undoableFieldCount: lastFillSnapshots.length,
				};
				sendResponse(response);
				return false;
			}
			case "FILL_FRAME": {
				void handleFillFrame(message, true).then(sendResponse);
				return true;
			}
			case "CANCEL_FILL": {
				stepContinuation.pause();
				if (activeAbortController) {
					activeAbortController.abort();
				}
				sendResponse({ ok: true });
				return false;
			}
			case "UNDO_LAST_FILL": {
				const result = performUndoLastFill();
				sendResponse(result);
				return false;
			}
			case "FILL_SINGLE_FIELD": {
				const single = message as FillSingleFieldMessage;
				void fillSingleField(single.selector, single.value).then((fillRes) => {
					const isTruncated = Boolean(
						single.truncated || single.attentionReason === "truncated" || fillRes.truncated,
					);
					const valueApplied = fillRes.valueApplied ?? single.value;
					if (fillRes.ok) {
						const findSingleTargetField = (): DetectedField | undefined =>
							lastScannedFields.find(
								(f) =>
									(single.selector && f.selector === single.selector) ||
									(single.fieldId && f.fieldId === single.fieldId),
							);
						let targetField = findSingleTargetField();
						if (!targetField) {
							buildEnrichedScan(currentFrameId);
							targetField = findSingleTargetField();
						}
						const key =
							single.selector ||
							(targetField ? getFieldMetadataKey(targetField) : single.fieldId || "");
						const effectiveNeedsReview = Boolean(
							isTruncated || (single.needsReview ?? single.fillSource === "ai"),
						);
						const effectiveAttentionReason: AttentionReason | undefined = isTruncated
							? "truncated"
							: effectiveNeedsReview
								? (single.attentionReason ?? "uncertain")
								: undefined;
						if (single.fillSource === "ai" || effectiveNeedsReview) {
							if (key) {
								fieldMetadataByKey.set(
									key,
									buildBoundMetadata(
										{
											fillSource: single.fillSource ?? (single.needsReview ? "ai" : "manual"),
											matchTier: null,
											matchConfidence: null,
											needsReview: effectiveNeedsReview,
											reviewStatus: effectiveNeedsReview ? "pending" : "none",
											valueApplied,
											needsManual: false,
											...(effectiveAttentionReason
												? { attentionReason: effectiveAttentionReason }
												: {}),
										},
										{
											field: targetField,
											selector: single.selector || targetField?.selector,
										},
									),
								);
								if (single.fieldId && single.fieldId !== key) {
									fieldMetadataByKey.delete(single.fieldId);
								}
							}
							if (effectiveNeedsReview) {
								setFieldHighlight(document, single.selector, "review");
							} else {
								clearFieldHighlightForElement(resolveFieldElement(single.selector));
							}
						} else {
							if (key) {
								const existing =
									fieldMetadataByKey.get(key) ??
									(single.fieldId ? fieldMetadataByKey.get(single.fieldId) : undefined);
								if (existing) {
									fieldMetadataByKey.set(
										key,
										buildBoundMetadata(
											{
												fillSource: single.fillSource ?? "manual",
												matchTier: existing.matchTier,
												matchConfidence: existing.matchConfidence,
												needsReview: false,
												reviewStatus: "confirmed",
												valueApplied,
												needsManual: false,
												attentionReason: undefined,
												skippedByCategory: undefined,
												skippedCategory: undefined,
											},
											{
												field: targetField,
												selector: single.selector || targetField?.selector,
												fallback: existing,
											},
										),
									);
									if (single.fieldId && single.fieldId !== key) {
										fieldMetadataByKey.delete(single.fieldId);
									}
								}
							}
							clearFieldHighlightForElement(resolveFieldElement(single.selector));
						}
					}
					pushScanToSidePanel();
					sendResponse({
						ok: fillRes.ok,
						...(fillRes.ok && isTruncated ? { truncated: true } : {}),
						...(fillRes.ok && fillRes.originalLength !== undefined
							? { originalLength: fillRes.originalLength }
							: {}),
						...(fillRes.ok && fillRes.maxLength !== undefined
							? { maxLength: fillRes.maxLength }
							: {}),
					});
				});
				return true;
			}
			case "ATTACH_GENERATED_FILE": {
				const attachMsg = message as AttachGeneratedFileMessage;
				void (async () => {
					if (lastScannedFields.length === 0) {
						buildEnrichedScan(currentFrameId);
					}
					const isCoverTarget = attachMsg.targetKind !== "resume";
					const resolveTargetField = (): DetectedField | undefined => {
						let field: DetectedField | undefined;
						if (attachMsg.selector) {
							field = lastScannedFields.find((f) => f.selector === attachMsg.selector);
						}
						if (!field && attachMsg.fieldId) {
							field = lastScannedFields.find((f) => f.fieldId === attachMsg.fieldId);
						}
						if (!field) {
							field = selectFileUploadTargetField(
								lastScannedFields,
								isCoverTarget ? "cover_letter" : "resume",
								{
									fileName: attachMsg.fileName,
									mimeType: attachMsg.mimeType || "application/pdf",
								},
							);
						}
						return field;
					};

					const queryFileInput = (sel?: string): HTMLInputElement | null => {
						if (!sel) return null;
						let candidate: HTMLElement | null = null;
						try {
							candidate = queryDeepSelector<HTMLElement>(document, sel);
						} catch {
							candidate = null;
						}
						const isFile =
							candidate !== null &&
							candidate.tagName?.toLowerCase() === "input" &&
							(
								(candidate as HTMLInputElement).type ||
								candidate.getAttribute("type") ||
								""
							).toLowerCase() === "file";
						return isFile ? (candidate as HTMLInputElement) : null;
					};

					let targetField = resolveTargetField();
					let selector = attachMsg.selector || targetField?.selector;
					let el = queryFileInput(selector) ?? queryFileInput(targetField?.selector);

					if (
						!el &&
						clearScopedAttachmentChip(document, {
							targetSectionRe: isCoverTarget ? /\bcover\s*letter\b/i : /\bresume\b|\bcv\b/i,
							otherSectionRe: isCoverTarget ? /\bresume\b|\bcv\b/i : /\bcover\s*letter\b/i,
						})
					) {
						await new Promise((resolve) => setTimeout(resolve, 250));
						buildEnrichedScan(currentFrameId);
						targetField = resolveTargetField();
						selector = targetField?.selector || attachMsg.selector;
						el = queryFileInput(targetField?.selector) ?? queryFileInput(attachMsg.selector);
					}

					if (!selector) {
						sendResponse({
							ok: false,
							error: isCoverTarget
								? "No cover letter upload field detected on this page."
								: "No resume upload field detected on this page.",
						});
						return;
					}
					if (!el) {
						sendResponse({
							ok: false,
							error: "Detected upload field is not a file input.",
						});
						return;
					}

					const payload: ResumeFilePayload = {
						fileName: attachMsg.fileName,
						mimeType: attachMsg.mimeType || "application/pdf",
						base64Chunks: attachMsg.base64Chunks,
					};
					const status = await replaceOrAttachFile(el, payload, undefined, { forceReplace: true });
					if (status === "failed") {
						sendResponse({
							ok: false,
							status,
							error: "Could not attach generated PDF to the file input.",
						});
						return;
					}

					const metaKey = targetField ? getFieldMetadataKey(targetField) : selector;
					fieldMetadataByKey.set(
						metaKey,
						buildBoundMetadata(
							{
								fillSource: "ai",
								matchTier: null,
								matchConfidence: null,
								needsReview: false,
								reviewStatus: "confirmed",
								valueApplied: attachMsg.fileName,
								needsManual: false,
							},
							{
								field: targetField,
								selector,
								element: el,
							},
						),
					);
					clearFieldHighlightForElement(el);
					pushScanToSidePanel();
					sendResponse({
						ok: true,
						status,
						fileName: attachMsg.fileName,
						fieldId: targetField?.fieldId ?? attachMsg.fieldId,
					});
				})();
				return true;
			}
			case "READ_FIELD_VALUE": {
				const readMsg = message as ReadFieldValueMessage;
				let value = "";
				try {
					const el = queryDeepSelector<HTMLElement>(document, readMsg.selector);
					value = el
						? readFieldValue(el, {
								checkboxFormat: "yesNo",
								comboboxTextFallback: true,
							})
						: "";
				} catch {
					value = "";
				}
				sendResponse({ ok: value.length > 0, value });
				return false;
			}
			case "FOCUS_FIELD": {
				const focusMsg = message as FocusFieldMessage;
				const selector =
					focusMsg.selector ??
					lastScannedFields.find((f) => f.fieldId === focusMsg.fieldId)?.selector;
				const focused = focusElementBySelector(selector);
				sendResponse({ ok: focused });
				return false;
			}
			case "CONFIRM_FIELD_REVIEW": {
				const confirmMsg = message as ConfirmFieldReviewMessage;
				const summary = confirmFieldReview({
					fieldId: confirmMsg.fieldId,
					selector: confirmMsg.selector,
					frameId: confirmMsg.frameId,
					tabId: confirmMsg.tabId,
				});
				sendResponse({ ok: true, summary });
				return false;
			}
			case "SHOW_STATUS_NOTICE": {
				overlay.setStatusNotice(message.message, message.durationMs ?? 4500);
				sendResponse({ ok: true });
				return false;
			}
			case "SYNC_TAB_GATE_STATE": {
				syncedTopFrameGate = {
					hasCaptcha: message.hasCaptcha,
					hasLoginWall: message.hasLoginWall,
					gateSeverity: message.gateSeverity,
					gateReasons: [...message.gateReasons],
				};
				syncOverlayFromSummary(buildEnrichedScan(currentFrameId));
				sendResponse({ ok: true });
				return false;
			}
			case "SYNC_TAB_CATEGORY_OVERRIDES": {
				const nextOverrides =
					message.overrides && Object.keys(message.overrides).length > 0
						? { ...message.overrides }
						: null;
				if (!areCategoryOverridesEqual(syncedCategoryOverrides, nextOverrides)) {
					const prevEffective = getEffectiveAutofillCategories();
					syncedCategoryOverrides = nextOverrides;
					const nextEffective = getEffectiveAutofillCategories();
					const reconciled = reconcileSkippedCategoryMetadata(prevEffective, nextEffective);
					if ((reconciled.metadataChanged || reconciled.effectiveChanged) && !isFilling) {
						pushScanToSidePanel(currentFrameId);
					}
				}
				sendResponse({ ok: true });
				return false;
			}
			case "ROUTE_CHANGED": {
				const reset = handleRouteTransition(message.url, message.isSameApplication);
				sendResponse({ ok: true, reset });
				return false;
			}
			default:
				return false;
		}
	});
}

if (
	typeof window !== "undefined" &&
	typeof document !== "undefined" &&
	typeof chrome !== "undefined" &&
	chrome.runtime?.onMessage
) {
	initContentScript();
}

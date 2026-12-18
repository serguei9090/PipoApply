import {
	type FieldReviewMetadata,
	type FieldUndoSnapshot,
	type ResumeFilePayload,
	applyFieldMetadata,
	clearFieldHighlightForElement,
	clearFieldHighlights,
	computeFormStepSignature,
	createMutationWatcher,
	createSessionAnswerTracker,
	createStepContinuationController,
	detectCaptchaOrLoginWall,
	distillDom,
	fillCombobox,
	fillForm,
	getAttentionSummary,
	getFieldMetadataKey,
	isComboboxElement,
	isSubmitButtonElement,
	queryDeepSelector,
	queryDeepSelectorAll,
	readFieldValue,
	resolveHighlightTarget,
	scoreResumeAgainstJd,
	selectRadioOption,
	setFieldHighlight,
	setNativeValue,
	shouldAutoLogApplication,
	undoFillRun,
	valuesMatchAfterFill,
	watchForConfirmation,
} from "../core/engine";
import {
	type ConfirmFieldReviewMessage,
	type DictionaryBatchUndoItem,
	type FillCompleteMessage,
	type FillFrameMessage,
	type FillProgressMessage,
	type FillSingleFieldMessage,
	type FocusFieldMessage,
	type GetResumeFileMessage,
	type LogApplicationMessage,
	PipoMessageSchema,
	type ReadFieldValueMessage,
	type ResumeFileResponse,
	type SaveDictionaryBatchMessage,
	type ScanResultMessage,
	type UndoDictionaryBatchMessage,
	type UpdateApplicationStatusMessage,
} from "../core/messaging/protocol";
import {
	type DetectedField,
	ExtensionSettingsSchema,
	type FieldKind,
	type FrameScanSummary,
} from "../core/schema";
import { localStore } from "../core/storage";
import { ContentOverlayController } from "./contentOverlay";

declare global {
	interface Window {
		__PIPOAPPLY_CONTENT_INITIALIZED__?: boolean;
	}
}

const SCAN_PUSH_DEBOUNCE_MS = 450;
const DEFAULT_SHOW_OVERLAY = ExtensionSettingsSchema.parse({}).showOverlay;

export { shouldAutoLogApplication };

function sanitizeNumericInputValue(raw: string): string {
	const trimmed = raw.trim();
	const stripped = trimmed
		.replace(/^(?:USD|EUR|GBP|CAD|AUD)\s*/i, "")
		.replace(/\s*(?:USD|EUR|GBP|CAD|AUD)$/i, "")
		.replace(/[$€£¥,\s]/g, "");
	if (!stripped) return raw;
	const parsed = Number(stripped);
	return Number.isFinite(parsed) ? stripped : raw;
}

function focusElementBySelector(selector?: string): boolean {
	if (!selector) return false;
	try {
		const el = queryDeepSelector<HTMLElement>(document, selector);
		if (!el) return false;
		const target = resolveHighlightTarget(el) ?? el;
		target.scrollIntoView({ behavior: "smooth", block: "center" });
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

/** Sets a single field's value from the Side Panel (text, textarea, select, radio group, combobox). */
async function fillSingleField(selector: string, value: string): Promise<boolean> {
	let el: HTMLElement | null = null;
	try {
		el = queryDeepSelector<HTMLElement>(document, selector);
	} catch {
		return false;
	}
	if (!el) return false;

	if (isComboboxElement(el)) {
		const res = await fillCombobox(el, value, { preferFirstMatch: false });
		return res.status === "filled";
	}
	if (el instanceof HTMLSelectElement) {
		const target = value.trim().toLowerCase();
		const opt = Array.from(el.options).find(
			(o) => o.text.trim().toLowerCase() === target || o.value.toLowerCase() === target,
		);
		if (!opt) return false;
		setNativeValue(el, opt.value);
		return el.value === opt.value;
	}
	const role = el.getAttribute("role")?.toLowerCase();
	if (role === "radiogroup") {
		return Boolean(selectRadioOption(document, el.getAttribute("name") ?? "", value, el));
	}
	if (role === "radio") {
		const group = el.closest('[role="radiogroup"]');
		if (group) {
			return Boolean(selectRadioOption(document, group.getAttribute("name") ?? "", value, group));
		}
	}
	if (role === "checkbox") {
		const target = value.trim().toLowerCase();
		if (/^(?:true|yes|1|checked|agree|false|no|0)$/i.test(target)) {
			const shouldCheck = /^(?:true|yes|1|checked|agree)$/i.test(target);
			const isChecked = el.getAttribute("aria-checked") === "true";
			if (isChecked !== shouldCheck) {
				el.click();
			}
			return (el.getAttribute("aria-checked") === "true") === shouldCheck;
		}
		return false;
	}
	if (el instanceof HTMLInputElement && el.type === "checkbox") {
		const target = value.trim().toLowerCase();
		if (/^(?:true|yes|1|checked|agree|false|no|0)$/i.test(target)) {
			const shouldCheck = /^(?:true|yes|1|checked|agree)$/i.test(target);
			const yesnoGroup = el.closest('.ashby-application-form-input-yesno, [class*="yesno"]');
			if (yesnoGroup) {
				const btn =
					yesnoGroup.querySelector<HTMLElement>(
						`button[data-option="${shouldCheck ? "yes" : "no"}"]`,
					) ??
					Array.from(yesnoGroup.querySelectorAll<HTMLElement>("button")).find(
						(b) => (b.textContent ?? "").trim().toLowerCase() === (shouldCheck ? "yes" : "no"),
					);
				if (btn) {
					btn.click();
					return btn.getAttribute("aria-pressed") === "true" || el.checked === shouldCheck;
				}
			}
			if (el.checked !== shouldCheck) {
				el.click();
			}
			return el.checked === shouldCheck;
		}
		const labelText =
			(el.id
				? document.querySelector(`label[for="${CSS.escape(el.id)}"]`)?.textContent
				: el.closest("label")?.textContent) ?? el.value;
		if (labelText.trim().toLowerCase() === target || el.value.toLowerCase() === target) {
			if (!el.checked) {
				el.click();
			}
			return el.checked;
		}
		return false;
	}
	if (el instanceof HTMLInputElement && el.type === "radio") {
		return Boolean(selectRadioOption(document, el.name, value, el));
	}
	if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
		const inputType = el instanceof HTMLInputElement ? (el.type || "text").toLowerCase() : "";
		const kind: FieldKind =
			el instanceof HTMLTextAreaElement
				? "textarea"
				: inputType === "number"
					? "number"
					: inputType === "date"
						? "date"
						: inputType === "tel"
							? "tel"
							: inputType === "url"
								? "url"
								: inputType === "email"
									? "email"
									: "text";
		const valueToSet = kind === "number" ? sanitizeNumericInputValue(value) : value;
		setNativeValue(el, valueToSet);
		return valuesMatchAfterFill(valueToSet, el.value, kind);
	}
	return false;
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
	let lastScannedFields: DetectedField[] = [];
	let lastFillSnapshots: FieldUndoSnapshot[] = [];
	let isFilling = false;
	let showOverlayEnabled = false;
	let autoSaveAnswersEnabled = true;
	let hasSettingsUpdateFromStorage = false;
	let overlayDismissed = false;
	let currentActiveVariantId: string | null = null;
	let currentFrameId = 0;
	let lastKnownCompany = "";
	let scanPushTimer: number | null = null;
	const pendingEditedFieldIds = new Set<string>();
	const fieldMetadataByKey = new Map<string, FieldReviewMetadata>();
	const sessionAnswerTracker = createSessionAnswerTracker();
	const stepContinuation = createStepContinuationController<FillFrameMessage>();

	const enrichScanSummary = (raw: FrameScanSummary): FrameScanSummary => {
		const enrichedFields = applyFieldMetadata(raw.fields, fieldMetadataByKey);
		lastScannedFields = enrichedFields;
		if (raw.company) {
			lastKnownCompany = raw.company;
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

	const syncOverlayFromSummary = (summary: FrameScanSummary): void => {
		if (!showOverlayEnabled) {
			overlay.setEnabled(false);
			return;
		}
		if (summary.fields.length === 0) {
			overlay.hide();
			return;
		}
		if (overlayDismissed) return;
		const filledCount = summary.fields.filter((f) => f.filled).length;
		const attention = getAttentionSummary(summary.fields);
		overlay.updateFillStatus(
			filledCount,
			summary.fields.length,
			attention.missingRequiredFields,
			attention.uncertainFields,
			{ hasCaptcha: summary.hasCaptcha, hasLoginWall: summary.hasLoginWall },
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

	const trackUserFieldEdit = (
		field: DetectedField,
		targetEl?: EventTarget | null,
		deferRefresh = false,
	): void => {
		pendingEditedFieldIds.delete(field.fieldId);
		pendingEditedFieldIds.add(field.fieldId);
		const element = targetEl instanceof Element ? targetEl : null;
		const liveValue = readLiveValueForField(field, element);
		sessionAnswerTracker.recordEdit(field, liveValue, {
			company: lastKnownCompany,
			element,
		});
		if (deferRefresh) {
			const fieldKey = getFieldMetadataKey(field);
			window.setTimeout(() => {
				sessionAnswerTracker.refreshFieldValue(document, fieldKey);
			}, 0);
		}
	};

	const flushAutoSaveAnswers = (): void => {
		if (!autoSaveAnswersEnabled) return;
		if (typeof chrome === "undefined" || !chrome.runtime?.id) return;
		const items = sessionAnswerTracker.drainEligibleItems(document, lastKnownCompany);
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
							durationMs: 8000,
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

	const isTextLikeField = (field: DetectedField): boolean =>
		field.kind === "text" || field.kind === "textarea" || field.kind === "number";

	const syncProfileVariantsToOverlay = async () => {
		try {
			const profile = await localStore.getProfile();
			const effectiveVariantId = profile.activeVariantId ?? profile.variants[0]?.id ?? null;
			currentActiveVariantId = effectiveVariantId;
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

	const overlay = new ContentOverlayController({
		onJumpToField: (field) => {
			focusElementBySelector(field.selector);
			overlay.setFocusedTextField(isTextLikeField(field) ? field : null);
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
			await handleFillFrame({
				type: "FILL_FRAME",
				frameId: currentFrameId,
				variantId: currentActiveVariantId,
				overwriteExisting: false,
			});
		},
		onCancelFill: () => {
			stepContinuation.pause();
			if (activeAbortController) {
				activeAbortController.abort();
			}
		},
		onUndoLastFill: () => {
			if (lastFillSnapshots.length === 0) return;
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
			overlay.setCanUndo(false);
			if (undoResult.skippedCount === 0) {
				clearFieldHighlights(document);
			}

			const notice =
				undoResult.skippedCount > 0
					? `Undid ${undoResult.restoredCount}/${undoResult.totalCount} (${undoResult.skippedCount} skipped)`
					: `Undid ${undoResult.restoredCount} field${undoResult.restoredCount === 1 ? "" : "s"}`;
			overlay.setStatusNotice(notice);
			pushScanToSidePanel();
			return notice;
		},
		onDismiss: () => {
			overlayDismissed = true;
			clearFieldHighlights(document);
		},
		onAskAiDraft: async (field) => {
			if (typeof chrome === "undefined" || !chrome.runtime?.id) {
				return { ok: false, error: "Extension reloaded — refresh tab." };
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
			})) as { ok?: boolean; text?: string; error?: string } | undefined;

			if (!res?.ok || !res.text) {
				return { ok: false, error: res?.error ?? "AI drafting failed." };
			}
			const ok = await fillSingleField(field.selector, res.text);
			if (ok) {
				const key = getFieldMetadataKey(field);
				fieldMetadataByKey.set(key, {
					fillSource: "ai",
					matchTier: null,
					matchConfidence: null,
					needsReview: true,
					reviewStatus: "pending",
					valueApplied: res.text,
				});
				setFieldHighlight(document, field.selector, "review");
				pushScanToSidePanel();
				return { ok: true };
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
		if (labelledByIds && labelledByIds.length > 0) {
			for (const lblId of labelledByIds) {
				const labelEl = document.getElementById(lblId);
				const forId = labelEl?.getAttribute("for");
				if (forId) {
					const target = document.getElementById(forId);
					if (target instanceof HTMLElement) return target;
				}
			}
		}

		return document.querySelector<HTMLElement>(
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
				const existing = fieldMetadataByKey.get(key);
				if (existing) {
					fieldMetadataByKey.set(key, {
						...existing,
						fillSource: "manual",
						needsReview: false,
						reviewStatus: "confirmed",
					});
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

	const teardown = () => {
		if (disposed) return;
		disposed = true;
		if (scanPushTimer !== null) {
			boundWindow.clearTimeout(scanPushTimer);
			scanPushTimer = null;
		}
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
				clearFieldHighlightForElement(eventTarget);
				const field = findFieldForElement(eventTarget);
				if (field) {
					trackUserFieldEdit(field, eventTarget, false);
				}
			} else if (event.type === "click" && eventTarget instanceof HTMLElement) {
				if (isSubmitButtonElement(eventTarget)) {
					flushAutoSaveAnswers();
				}
				const optionEl = eventTarget.closest<HTMLElement>(
					'[role="option"], .select__option, .ant-select-item-option',
				);
				const yesnoGroup = eventTarget.closest(
					'.ashby-application-form-input-yesno, [class*="yesno"]',
				);
				const yesnoInput = yesnoGroup?.querySelector<HTMLInputElement>('input[type="checkbox"]');
				if (optionEl) {
					const comboboxEl = findComboboxForOption(optionEl);
					if (comboboxEl) {
						clearFieldHighlightForElement(comboboxEl);
						const field = findFieldForElement(comboboxEl);
						if (field) trackUserFieldEdit(field, comboboxEl, true);
					}
				} else if (yesnoInput) {
					clearFieldHighlightForElement(yesnoGroup);
					const field = findFieldForElement(yesnoInput);
					if (field) trackUserFieldEdit(field, yesnoInput, true);
				} else if (eventTarget.closest(".react-datepicker")) {
					const dateField = lastScannedFields.find(
						(f) => f.kind === "date" || /date/i.test(f.label || f.selector),
					);
					if (dateField) {
						trackUserFieldEdit(dateField, undefined, true);
						if (dateField.selector) {
							try {
								clearFieldHighlightForElement(queryDeepSelector(document, dateField.selector));
							} catch {
								// Ignore invalid selector
							}
						}
					}
				} else {
					const ariaRadioGroup = eventTarget.closest('[role="radiogroup"]');
					if (ariaRadioGroup && !ariaRadioGroup.querySelector('input[type="radio"]')) {
						clearFieldHighlightForElement(ariaRadioGroup);
						const field = findFieldForElement(ariaRadioGroup);
						if (field) trackUserFieldEdit(field, ariaRadioGroup, true);
					} else {
						const radioGroup = eventTarget.closest(
							".ashby-application-form-input-radio-group, fieldset",
						);
						const firstRadio = radioGroup?.querySelector<HTMLInputElement>('input[type="radio"]');
						if (firstRadio) {
							clearFieldHighlightForElement(firstRadio);
							const field = findFieldForElement(firstRadio);
							if (field) trackUserFieldEdit(field, firstRadio, true);
						}
					}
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
					hasCaptcha: gate.hasCaptcha || gate.hasLoginWall,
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
			const field = findFieldForElement(getEventTarget(event));
			overlay.setFocusedTextField(field && isTextLikeField(field) ? field : null);
		},
		true,
	);

	// Keep the Side Panel's field list in sync as the user types or picks answers.
	document.addEventListener("input", schedulePushScan, true);
	document.addEventListener("change", schedulePushScan, true);
	document.addEventListener("click", schedulePushScan, true);

	// Non-blocking submit capture: auto-save eligible custom answers without delaying native submission.
	document.addEventListener(
		"submit",
		() => {
			if (!isFilling) {
				flushAutoSaveAnswers();
			}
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

	boundWindow.addEventListener("pagehide", teardown, { once: true });
	boundWindow.addEventListener("unload", teardown, { once: true });

	async function handleFillFrame(
		message: FillFrameMessage,
		userInitiated = true,
	): Promise<FillCompleteMessage> {
		if (activeAbortController) {
			activeAbortController.abort();
		}
		const controller = new AbortController();
		activeAbortController = controller;
		isFilling = true;
		const fillRunId =
			typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
				? crypto.randomUUID()
				: `fill-${Date.now()}-${Math.random().toString(36).slice(2)}`;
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

			showOverlayEnabled = settings.showOverlay;
			autoSaveAnswersEnabled = settings.autoSaveAnswers;
			overlay.setEnabled(showOverlayEnabled);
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
			const preScan = distillDom(document, window.location.href, frameId);
			lastScannedFields = preScan.fields;

			if (!message.ignoreGate && (preScan.hasCaptcha || preScan.hasLoginWall)) {
				const attention = getAttentionSummary(preScan.fields);
				syncOverlayFromSummary(preScan);
				stepContinuation.pause();
				const blockedMsg: FillCompleteMessage = {
					type: "FILL_COMPLETE",
					tabId: message.tabId,
					fillRunId,
					frameId,
					filledCount: 0,
					totalCount: preScan.fieldCount,
					missingFields: attention.missingRequiredFields,
					outcomes: [],
					summary: preScan,
					truncatedFields: [],
					completionStatus: "blocked_captcha",
					cancelled: false,
					hasCaptcha: preScan.hasCaptcha,
					hasLoginWall: preScan.hasLoginWall,
					blockedByGate: true,
				};
				void chrome.runtime.sendMessage(blockedMsg).catch(() => {
					// Ignore when side panel is closed.
				});
				return blockedMsg;
			}

			const fieldKeyById = new Map<string, string>();
			for (const field of preScan.fields) {
				fieldKeyById.set(field.fieldId, getFieldMetadataKey(field));
			}
			if (showOverlayEnabled && preScan.fields.length > 0) {
				overlay.setFilling(true, preScan.fields.length);
			}

			let resumeFile: ResumeFilePayload | null = null;
			let coverLetterFile: ResumeFilePayload | null = null;
			const warnings: string[] = [];
			if (preScan.hasFileInput) {
				const targetVariant =
					profile.variants.find((v) => v.id === targetVariantId) ?? profile.variants[0] ?? null;
				try {
					const [fileRes, coverRes] = (await Promise.all([
						chrome.runtime.sendMessage({
							type: "GET_RESUME_FILE",
							variantId: targetVariantId,
							kind: "resume",
						} as GetResumeFileMessage),
						chrome.runtime.sendMessage({
							type: "GET_RESUME_FILE",
							variantId: targetVariantId,
							kind: "cover_letter",
						} as GetResumeFileMessage),
					])) as [ResumeFileResponse | undefined, ResumeFileResponse | undefined];

					if (fileRes?.found && fileRes.base64Chunks.length > 0) {
						resumeFile = {
							fileName: fileRes.fileName,
							mimeType: fileRes.mimeType,
							base64Chunks: fileRes.base64Chunks,
						};
					} else if (fileRes?.error) {
						warnings.push(fileRes.error);
					} else if (fileRes?.found && fileRes.base64Chunks.length === 0) {
						warnings.push("Resume PDF file was empty and could not be attached.");
					} else if (targetVariant?.blobKey) {
						warnings.push("Resume PDF blob not found in local vault.");
					} else {
						warnings.push("No resume PDF found to attach — attach manually or upload in Vault.");
					}

					if (coverRes?.found && coverRes.base64Chunks.length > 0) {
						coverLetterFile = {
							fileName: coverRes.fileName,
							mimeType: coverRes.mimeType,
							base64Chunks: coverRes.base64Chunks,
						};
					} else if (coverRes?.error) {
						warnings.push(`Cover letter: ${coverRes.error}`);
					} else if (targetVariant?.coverLetterBlobKey) {
						warnings.push("Cover letter file not found in local vault.");
					}
				} catch (err) {
					warnings.push(
						err instanceof Error
							? `Failed to load resume file: ${err.message}`
							: "Failed to load resume file from local vault.",
					);
				}
			}

			const result = await fillForm(document, window.location.href, {
				profile,
				dictionary: dictionary.entries,
				resumeFile,
				coverLetterFile,
				overwriteExisting: message.overwriteExisting,
				signal: controller.signal,
				frameId,
				applyHighlights: true,
				scrollToFirstMissing: true,
				initialSummary: preScan,
				onProgress: (event) => {
					if (showOverlayEnabled) {
						overlay.setFillProgress(event.completed, event.total, event.currentLabel);
					}
					const progressMsg: FillProgressMessage = {
						type: "FILL_PROGRESS",
						tabId: message.tabId,
						completed: event.completed,
						total: event.total,
						currentLabel: event.currentLabel,
					};
					void chrome.runtime.sendMessage(progressMsg).catch(() => {
						// Ignore when side panel is closed.
					});
				},
			});

			const rawPostScan = result.postScan ?? distillDom(document, window.location.href, frameId);
			for (const field of rawPostScan.fields) {
				if (!fieldKeyById.has(field.fieldId)) {
					fieldKeyById.set(field.fieldId, getFieldMetadataKey(field));
				}
			}

			for (const outcome of result.outcomes) {
				if (outcome.status === "filled") {
					const key = outcome.selector || fieldKeyById.get(outcome.fieldId) || outcome.fieldId;
					const needsReview = Boolean(outcome.needsReview);
					fieldMetadataByKey.set(key, {
						fillSource: outcome.source,
						matchTier: outcome.matchTier ?? null,
						matchConfidence: outcome.matchConfidence ?? null,
						needsReview,
						reviewStatus: needsReview ? "pending" : "none",
						valueApplied: outcome.valueApplied,
					});
				}
			}

			lastFillSnapshots = result.undoSnapshots;
			overlay.setCanUndo(lastFillSnapshots.length > 0);
			overlay.setFilling(false);

			const postScan = enrichScanSummary(rawPostScan);
			completedPostScan = postScan;
			const attention = getAttentionSummary(postScan.fields);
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
			stepContinuation.onFillComplete({
				atsPlatform: preScan.atsPlatform,
				userInitiated,
				request: message,
				cancelled: result.cancelled,
				hasCaptcha: result.hasCaptcha || postScan.hasLoginWall,
				preSignature,
				postSignature,
			});

			const completeMsg: FillCompleteMessage = {
				type: "FILL_COMPLETE",
				tabId: message.tabId,
				fillRunId,
				frameId,
				filledCount: result.filledCount,
				totalCount: result.totalCount,
				missingFields: attention.missingRequiredFields,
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
			};

			void chrome.runtime.sendMessage(completeMsg).catch(() => {
				// Ignore when side panel is closed.
			});

			return completeMsg;
		} catch (err) {
			return {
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
				error: err instanceof Error ? err.message : "Failed to fill form.",
			};
		} finally {
			isFilling = false;
			overlay.setFilling(false);
			if (activeAbortController === controller) {
				activeAbortController = null;
			}
			stopConfirmationWatcher?.flushPending();
			pushScanToSidePanel(message.frameId ?? currentFrameId, message.tabId, completedPostScan);
			mutationWatcher?.flushPending();
		}
	}

	// Keep overlay visibility and resume variants synced with local storage updates.
	if (typeof chrome !== "undefined" && chrome.storage?.onChanged) {
		chrome.storage.onChanged.addListener((changes, areaName) => {
			if (areaName !== "local") return;
			if (changes.settings) {
				const nextSettings = changes.settings.newValue as
					| { showOverlay?: boolean; autoSaveAnswers?: boolean }
					| undefined;
				const nextShowOverlay =
					typeof nextSettings?.showOverlay === "boolean"
						? nextSettings.showOverlay
						: DEFAULT_SHOW_OVERLAY;
				if (typeof nextSettings?.autoSaveAnswers === "boolean") {
					autoSaveAnswersEnabled = nextSettings.autoSaveAnswers;
				}
				hasSettingsUpdateFromStorage = true;
				showOverlayEnabled = nextShowOverlay;
				overlay.setEnabled(showOverlayEnabled);
				if (showOverlayEnabled && !overlayDismissed) {
					if (lastScannedFields.length > 0) {
						const filledCount = lastScannedFields.filter((f) => f.filled).length;
						const attention = getAttentionSummary(lastScannedFields);
						overlay.updateFillStatus(
							filledCount,
							lastScannedFields.length,
							attention.missingRequiredFields,
							attention.uncertainFields,
						);
					} else {
						syncOverlayFromSummary(buildEnrichedScan(currentFrameId));
					}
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
				const response: ScanResultMessage = {
					type: "SCAN_RESULT",
					...(typeof message.tabId === "number" ? { tabId: message.tabId } : {}),
					summary,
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
			case "FILL_SINGLE_FIELD": {
				const single = message as FillSingleFieldMessage;
				void fillSingleField(single.selector, single.value).then((ok) => {
					if (ok) {
						const key = single.selector || single.fieldId || "";
						if (single.fillSource === "ai" || single.needsReview) {
							const needsReview = single.needsReview ?? single.fillSource === "ai";
							if (key) {
								fieldMetadataByKey.set(key, {
									fillSource: single.fillSource ?? "ai",
									matchTier: null,
									matchConfidence: null,
									needsReview,
									reviewStatus: needsReview ? "pending" : "none",
									valueApplied: single.value,
								});
							}
							if (needsReview) {
								setFieldHighlight(document, single.selector, "review");
							} else {
								try {
									clearFieldHighlightForElement(queryDeepSelector(document, single.selector));
								} catch {
									// Ignore invalid selector
								}
							}
						} else {
							if (key) {
								const existing = fieldMetadataByKey.get(key);
								if (existing) {
									fieldMetadataByKey.set(key, {
										...existing,
										fillSource: single.fillSource ?? "manual",
										needsReview: false,
										reviewStatus: "confirmed",
										valueApplied: single.value,
									});
								}
							}
							try {
								clearFieldHighlightForElement(queryDeepSelector(document, single.selector));
							} catch {
								// Ignore invalid selector
							}
						}
					}
					pushScanToSidePanel();
					sendResponse({ ok });
				});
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
				if (typeof confirmMsg.frameId === "number") {
					currentFrameId = confirmMsg.frameId;
				}
				if (lastScannedFields.length === 0) {
					buildEnrichedScan(currentFrameId);
				}
				const targetField = lastScannedFields.find(
					(f) =>
						f.fieldId === confirmMsg.fieldId ||
						(confirmMsg.selector && f.selector === confirmMsg.selector),
				);
				const key =
					confirmMsg.selector ||
					(targetField ? getFieldMetadataKey(targetField) : confirmMsg.fieldId);
				const existing = fieldMetadataByKey.get(key) ?? fieldMetadataByKey.get(confirmMsg.fieldId);
				const confirmedSource = existing?.fillSource ?? targetField?.fillSource ?? "dictionary";
				fieldMetadataByKey.set(key, {
					fillSource: confirmedSource,
					matchTier: existing?.matchTier ?? targetField?.matchTier ?? null,
					matchConfidence: existing?.matchConfidence ?? targetField?.matchConfidence ?? null,
					needsReview: false,
					reviewStatus: "confirmed",
					valueApplied: existing?.valueApplied ?? targetField?.currentValue,
				});
				const selectorToClear = confirmMsg.selector || targetField?.selector;
				let targetEl: Element | null = null;
				if (selectorToClear) {
					try {
						targetEl = queryDeepSelector(document, selectorToClear);
					} catch {
						targetEl = null;
					}
				}
				if (targetEl) {
					clearFieldHighlightForElement(targetEl);
				}
				if (targetField && confirmedSource === "ai") {
					const liveValue = readLiveValueForField(targetField, targetEl);
					sessionAnswerTracker.recordEdit(targetField, liveValue, {
						company: lastKnownCompany,
						element: targetEl,
					});
				}
				const summary = buildEnrichedScan(currentFrameId);
				syncOverlayFromSummary(summary);
				const scanMsg: ScanResultMessage = {
					type: "SCAN_RESULT",
					...(typeof confirmMsg.tabId === "number" ? { tabId: confirmMsg.tabId } : {}),
					summary,
				};
				try {
					void chrome.runtime.sendMessage(scanMsg).catch(() => {
						// Ignore if background / side panel is not listening.
					});
				} catch {
					// Ignore if extension context was invalidated.
				}
				sendResponse({ ok: true, summary });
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

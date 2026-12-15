import {
	type ResumeFilePayload,
	createMutationWatcher,
	distillDom,
	fillForm,
	setNativeValue,
	watchForConfirmation,
} from "../core/engine";
import {
	type AskAiDraftMessage,
	type FillCompleteMessage,
	type FillFrameMessage,
	type FillProgressMessage,
	type FocusFieldMessage,
	type GetResumeFileMessage,
	type LogApplicationMessage,
	PipoMessageSchema,
	type ResumeFileResponse,
	type SaveDictionaryEntryMessage,
	type ScanResultMessage,
	type UpdateApplicationStatusMessage,
} from "../core/messaging/protocol";
import type { DetectedField, DictionaryFieldType } from "../core/schema";
import { localStore } from "../core/storage";
import {
	type AiChipTarget,
	ContentOverlayController,
	OVERLAY_HOST_ID,
	type SaveChipTarget,
} from "./contentOverlay";

const AI_PORT_NAME = "pipoapply-ai";

declare global {
	interface Window {
		__PIPOAPPLY_CONTENT_INITIALIZED__?: boolean;
	}
}

function focusElementBySelector(selector?: string): boolean {
	if (!selector) return false;
	try {
		const el = document.querySelector<HTMLElement>(selector);
		if (!el) return false;
		el.scrollIntoView({ behavior: "smooth", block: "center" });
		el.focus({ preventScroll: true });
		return true;
	} catch {
		return false;
	}
}

function resolveFieldLabel(el: HTMLElement): string {
	const ariaLabel = el.getAttribute("aria-label")?.trim();
	if (ariaLabel) return ariaLabel;

	const id = el.getAttribute("id");
	if (id) {
		const labelEl = document.querySelector(`label[for="${CSS.escape(id)}"]`);
		const text = labelEl?.textContent?.trim();
		if (text) return text;
	}

	const parentLabel = el.closest("label");
	if (parentLabel?.textContent?.trim()) {
		return parentLabel.textContent.trim();
	}

	const placeholder = el.getAttribute("placeholder")?.trim();
	if (placeholder) return placeholder;

	return el.getAttribute("name")?.trim() ?? "";
}

const NON_OPEN_ENDED_INPUT_TYPES = new Set([
	"hidden",
	"password",
	"file",
	"email",
	"tel",
	"url",
	"date",
	"search",
	"submit",
	"button",
	"reset",
	"checkbox",
	"radio",
	"number",
	"color",
	"range",
	"time",
	"datetime-local",
	"month",
	"week",
	"image",
]);

function isNodeInOverlayHost(node: EventTarget | null): boolean {
	if (!(node instanceof Node)) return false;
	if (node instanceof HTMLElement && node.id === OVERLAY_HOST_ID) {
		return true;
	}
	const root = node.getRootNode();
	if (
		root instanceof ShadowRoot &&
		root.host instanceof HTMLElement &&
		root.host.id === OVERLAY_HOST_ID
	) {
		return true;
	}
	if (node instanceof Element && node.closest(`#${OVERLAY_HOST_ID}`)) {
		return true;
	}
	return false;
}

function isEventInsideOverlay(event: Event): boolean {
	if (isNodeInOverlayHost(event.target)) return true;
	if (event instanceof FocusEvent && isNodeInOverlayHost(event.relatedTarget)) return true;
	if (typeof event.composedPath === "function") {
		for (const item of event.composedPath()) {
			if (isNodeInOverlayHost(item)) return true;
		}
	}
	return false;
}

function isComboboxElement(el: HTMLElement): boolean {
	return el.getAttribute("role") === "combobox" || el.closest('[role="combobox"]') !== null;
}

function isEligibleAiTarget(el: EventTarget | null): el is HTMLTextAreaElement | HTMLInputElement {
	if (el instanceof HTMLTextAreaElement) {
		return !el.disabled && !el.readOnly;
	}
	if (el instanceof HTMLInputElement) {
		if (el.disabled || el.readOnly) return false;
		if (isComboboxElement(el)) return false;
		const type = (el.getAttribute("type") ?? "text").toLowerCase();
		return !NON_OPEN_ENDED_INPUT_TYPES.has(type);
	}
	return false;
}

function toChipRect(rect: DOMRect) {
	return {
		top: rect.top,
		right: rect.right,
		bottom: rect.bottom,
		left: rect.left,
	};
}

function mapElementToDictionaryFieldType(el: HTMLElement): DictionaryFieldType | null {
	if (isComboboxElement(el)) return "select";
	const tag = el.tagName.toLowerCase();
	if (tag === "select") return "select";
	if (tag === "input") {
		const type = (el.getAttribute("type") ?? "text").toLowerCase();
		if (
			type === "password" ||
			type === "hidden" ||
			type === "file" ||
			type === "submit" ||
			type === "button" ||
			type === "reset"
		) {
			return null;
		}
		if (type === "radio") return "radio";
		if (type === "checkbox") return "checkbox";
		if (type === "date") return "date";
		if (type === "number") return "number";
		return "text";
	}
	return null;
}

function extractComboboxValue(el: HTMLElement): string {
	const combobox =
		el.getAttribute("role") === "combobox"
			? el
			: (el.closest<HTMLElement>('[role="combobox"]') ?? el);
	const container =
		combobox.closest<HTMLElement>(
			'.select__control, [class*="select__control"], [class*="Control"], .select-shell, .select__container, [class*="select-container"]',
		) ??
		combobox.parentElement?.parentElement ??
		combobox.parentElement;

	if (container) {
		const singleValueEl = container.querySelector<HTMLElement>(
			'.select__single-value, [class*="single-value"], [class*="singleValue"], [class*="multi-value__label"]',
		);
		const singleValueText = singleValueEl?.textContent?.trim();
		if (
			singleValueText &&
			!/^(?:select\.{0,3}|choose\.{0,3}|search(?:\s+for\s+\w+)?|--)$/i.test(singleValueText)
		) {
			return singleValueText;
		}
	}

	if (combobox instanceof HTMLInputElement) {
		return combobox.value.trim();
	}
	return combobox.textContent?.trim() ?? "";
}

function extractElementValue(el: HTMLElement): string {
	if (isComboboxElement(el)) {
		return extractComboboxValue(el);
	}
	if (el instanceof HTMLSelectElement) {
		return el.options[el.selectedIndex]?.text?.trim() || el.value.trim();
	}
	if (el instanceof HTMLInputElement) {
		if (el.type === "checkbox") {
			return el.checked ? "Yes" : "No";
		}
		return el.value.trim();
	}
	return "";
}

export function initContentScript(): void {
	if (window.__PIPOAPPLY_CONTENT_INITIALIZED__) return;
	window.__PIPOAPPLY_CONTENT_INITIALIZED__ = true;

	let activeAbortController: AbortController | null = null;
	let lastScannedFields: DetectedField[] = [];
	let lastScanMeta = { company: "", role: "" };
	let activeAiTargetElement: HTMLTextAreaElement | HTMLInputElement | null = null;
	let currentAiChip: AiChipTarget | null = null;
	let activeSaveTargetElement: HTMLElement | null = null;
	let currentSaveChip: SaveChipTarget | null = null;
	let activeComboboxElement: HTMLElement | null = null;
	let focusOutTimer: number | null = null;
	let isAiDrafting = false;
	let isFilling = false;

	function requestAiDraftOverPort(
		message: AskAiDraftMessage,
	): Promise<{ ok: boolean; text?: string; error?: string }> {
		return new Promise((resolve) => {
			try {
				const port = chrome.runtime.connect({ name: AI_PORT_NAME });
				let settled = false;
				port.onMessage.addListener((response: { ok?: boolean; text?: string; error?: string }) => {
					if (settled) return;
					settled = true;
					port.disconnect();
					resolve({
						ok: Boolean(response?.ok),
						text: response?.text,
						error: response?.error,
					});
				});
				port.onDisconnect.addListener(() => {
					if (!settled) {
						settled = true;
						resolve({ ok: false, error: "AI port disconnected." });
					}
				});
				port.postMessage(message);
			} catch (err) {
				resolve({
					ok: false,
					error: err instanceof Error ? err.message : "Failed to connect to AI service.",
				});
			}
		});
	}

	const overlay = new ContentOverlayController({
		onJumpToField: (field) => {
			focusElementBySelector(field.selector);
		},
		onSaveDictionary: async (target: SaveChipTarget) => {
			try {
				const msg: SaveDictionaryEntryMessage = {
					type: "SAVE_DICTIONARY_ENTRY",
					label: target.label,
					answerValue: target.value,
					fieldType: target.fieldType,
					keywords: [],
				};
				const res = (await chrome.runtime.sendMessage(msg)) as { ok?: boolean } | undefined;
				return Boolean(res?.ok);
			} catch {
				return false;
			}
		},
		onAskAiDraft: async (target: AiChipTarget) => {
			const el = activeAiTargetElement;
			if (!el) return { ok: false, error: "No active field." };
			isAiDrafting = true;
			try {
				const msg: AskAiDraftMessage = {
					type: "ASK_AI_DRAFT",
					fieldId: target.fieldId,
					label: target.label,
					maxLength: target.maxLength,
					jobTitle: lastScanMeta.role,
					company: lastScanMeta.company,
					jobDescriptionSnippet: (document.body?.innerText ?? "").slice(0, 1200),
				};
				const res = await requestAiDraftOverPort(msg);
				if (res.ok && res.text) {
					setNativeValue(el, res.text);
					return { ok: true };
				}
				return { ok: false, error: res.error ?? "Configure AI in Dashboard" };
			} finally {
				isAiDrafting = false;
			}
		},
		onOpenAiSettings: () => {
			void chrome.runtime.sendMessage({ type: "OPEN_DASHBOARD", section: "ai" }).catch(() => {});
		},
	});

	// Multi-step SPA mutation watcher (e.g. Workday step transitions without URL reload)
	if (document.body) {
		createMutationWatcher(document.body, () => {
			if (isFilling) return;
			const summary = distillDom(document, window.location.href, 0);
			lastScannedFields = summary.fields;
			lastScanMeta = { company: summary.company, role: summary.role };
			const response: ScanResultMessage = {
				type: "SCAN_RESULT",
				summary,
			};
			void chrome.runtime.sendMessage(response).catch(() => {
				// Ignore if side panel / background is not listening.
			});
		});
	}

	// Passive confirmation detector: upgrades filled -> submitted on explicit confirmation signals
	watchForConfirmation(
		document,
		() => window.location.href,
		() => {
			const msg: UpdateApplicationStatusMessage = {
				type: "UPDATE_APPLICATION_STATUS",
				url: window.location.href,
				status: "submitted",
			};
			void chrome.runtime.sendMessage(msg).catch(() => {
				// Ignore if background is unavailable.
			});
		},
	);

	const clearSaveChip = () => {
		activeSaveTargetElement = null;
		currentSaveChip = null;
		overlay.setSaveChip(null);
	};

	const clearAiChip = () => {
		activeAiTargetElement = null;
		currentAiChip = null;
		overlay.setAiChip(null);
	};

	const showSaveChipForElement = (target: HTMLElement) => {
		const fieldType = mapElementToDictionaryFieldType(target);
		if (!fieldType) return;

		const value = extractElementValue(target);
		const label = resolveFieldLabel(target);
		if (!value || !label || value.length >= 160) {
			clearSaveChip();
			return;
		}

		const rawRect = target.getBoundingClientRect();
		const isHiddenOrZero = rawRect.width === 0 || rawRect.height === 0;
		const isRadioOrCheckbox =
			target instanceof HTMLInputElement && (target.type === "radio" || target.type === "checkbox");

		let anchorEl: HTMLElement = target;
		if (isComboboxElement(target)) {
			anchorEl =
				target.closest<HTMLElement>(
					".select__control, .select-shell, [class*='select__control']",
				) ?? target;
		} else if (isRadioOrCheckbox || isHiddenOrZero) {
			anchorEl =
				target.closest<HTMLElement>("label") ??
				target.closest<HTMLElement>("fieldset, [class*='field'], .application-field") ??
				target;
		}

		const anchorRect = anchorEl.getBoundingClientRect();
		if (anchorRect.width === 0 && anchorRect.height === 0) {
			clearSaveChip();
			return;
		}

		activeSaveTargetElement = target;
		currentSaveChip = {
			fieldId: target.id || target.getAttribute("name") || label,
			label,
			value,
			fieldType,
			rect: toChipRect(anchorRect),
		};
		overlay.setSaveChip(currentSaveChip);
	};

	// Focused/edited-field "+ Save" chip for short factual inputs (< 160 chars)
	const handleUserEdit = (event: Event) => {
		if (isFilling || isEventInsideOverlay(event)) return;
		const target = event.target;
		if (!(target instanceof HTMLElement)) return;
		showSaveChipForElement(target);
	};

	// Focused <textarea> / open-ended <input type="text"> "✨ Ask Pipo" chip
	const handleFocusIn = (event: Event) => {
		if (isFilling) return;
		if (focusOutTimer !== null) {
			window.clearTimeout(focusOutTimer);
			focusOutTimer = null;
		}
		if (isEventInsideOverlay(event)) {
			return;
		}

		const target = event.target;
		if (target instanceof HTMLElement) {
			if (isComboboxElement(target)) {
				const combobox =
					target.getAttribute("role") === "combobox"
						? target
						: target.closest<HTMLElement>('[role="combobox"]');
				activeComboboxElement = combobox;
				if (combobox) {
					showSaveChipForElement(combobox);
				}
			} else {
				showSaveChipForElement(target);
			}
		}

		if (!isEligibleAiTarget(target)) {
			if (!isAiDrafting) {
				clearAiChip();
			}
			return;
		}

		activeAiTargetElement = target;
		const label = resolveFieldLabel(target);
		const maxLenAttr = target.getAttribute("maxlength");
		const parsedMax = maxLenAttr ? Number.parseInt(maxLenAttr, 10) : Number.NaN;
		const maxLength = Number.isFinite(parsedMax) && parsedMax > 0 ? parsedMax : null;
		currentAiChip = {
			fieldId: target.id || target.getAttribute("name") || label || "field",
			label: label || "Open-ended question",
			maxLength,
			rect: toChipRect(target.getBoundingClientRect()),
		};
		overlay.setAiChip(currentAiChip);
	};

	const handleComboboxOptionClick = (event: Event) => {
		if (isFilling || isEventInsideOverlay(event)) return;
		const target = event.target;
		if (!(target instanceof HTMLElement)) return;
		if (!target.closest('[role="option"], [class*="option"]')) return;
		const combobox = activeComboboxElement;
		if (!combobox || !combobox.isConnected) return;
		window.setTimeout(() => {
			if (!isFilling && combobox.isConnected) {
				showSaveChipForElement(combobox);
			}
		}, 60);
	};

	const handleAshbyYesNoClick = (event: Event) => {
		if (isFilling || isEventInsideOverlay(event)) return;
		const target = event.target;
		if (!(target instanceof HTMLElement)) return;
		const btn = target.closest<HTMLButtonElement>("button");
		if (!btn) return;
		const text = btn.textContent?.trim() ?? "";
		if (!/^(yes|no)$/i.test(text)) return;
		const fieldWrapper = btn.closest<HTMLElement>(
			".ashby-application-form-field-entry, .field, [class*='field']",
		);
		if (!fieldWrapper) return;
		const labelEl = fieldWrapper.querySelector("label, legend, [class*='label']");
		const label = labelEl?.textContent?.trim() ?? "";
		if (!label) return;
		activeSaveTargetElement = btn;
		currentSaveChip = {
			fieldId: btn.id || label,
			label,
			value: /^yes$/i.test(text) ? "Yes" : "No",
			fieldType: "radio",
			rect: toChipRect(btn.getBoundingClientRect()),
		};
		overlay.setSaveChip(currentSaveChip);
	};

	const repositionChips = () => {
		if (activeAiTargetElement?.isConnected && currentAiChip) {
			currentAiChip = {
				...currentAiChip,
				rect: toChipRect(activeAiTargetElement.getBoundingClientRect()),
			};
			overlay.setAiChip(currentAiChip);
		}
		if (activeSaveTargetElement?.isConnected && currentSaveChip) {
			currentSaveChip = {
				...currentSaveChip,
				rect: toChipRect(activeSaveTargetElement.getBoundingClientRect()),
			};
			overlay.setSaveChip(currentSaveChip);
		}
	};

	document.addEventListener("focusin", handleFocusIn, true);
	document.addEventListener("input", handleUserEdit, true);
	document.addEventListener("change", handleUserEdit, true);
	document.addEventListener("click", handleComboboxOptionClick, true);
	document.addEventListener("click", handleAshbyYesNoClick, true);
	window.addEventListener("scroll", repositionChips, true);
	window.addEventListener("resize", repositionChips);
	document.addEventListener(
		"focusout",
		(event: FocusEvent) => {
			if (isEventInsideOverlay(event)) return;
			if (focusOutTimer !== null) {
				window.clearTimeout(focusOutTimer);
			}
			focusOutTimer = window.setTimeout(() => {
				focusOutTimer = null;
				if (isNodeInOverlayHost(document.activeElement)) return;
				if (activeSaveTargetElement && document.activeElement !== activeSaveTargetElement) {
					clearSaveChip();
				}
				if (
					!isAiDrafting &&
					activeAiTargetElement &&
					document.activeElement !== activeAiTargetElement
				) {
					clearAiChip();
				}
			}, 180);
		},
		true,
	);

	async function handleFillFrame(message: FillFrameMessage): Promise<FillCompleteMessage> {
		if (activeAbortController) {
			activeAbortController.abort();
		}
		const controller = new AbortController();
		activeAbortController = controller;
		isFilling = true;
		clearSaveChip();

		try {
			const [profile, dictionary, settings] = await Promise.all([
				localStore.getProfile(),
				localStore.getDictionary(),
				localStore.getSettings(),
			]);

			const preScan = distillDom(document, window.location.href, message.frameId ?? 0);
			lastScannedFields = preScan.fields;
			lastScanMeta = { company: preScan.company, role: preScan.role };

			let resumeFile: ResumeFilePayload | null = null;
			if (preScan.hasFileInput) {
				try {
					const fileReq: GetResumeFileMessage = {
						type: "GET_RESUME_FILE",
						variantId: message.variantId ?? profile.activeVariantId,
					};
					const fileRes = (await chrome.runtime.sendMessage(fileReq)) as
						| ResumeFileResponse
						| undefined;
					if (fileRes?.found && fileRes.base64Chunks.length > 0) {
						resumeFile = {
							fileName: fileRes.fileName,
							mimeType: fileRes.mimeType,
							base64Chunks: fileRes.base64Chunks,
						};
					}
				} catch {
					// Proceed without file attachment if vault fetch fails.
				}
			}

			const result = await fillForm(document, window.location.href, {
				profile,
				dictionary: dictionary.entries,
				resumeFile,
				overwriteExisting: message.overwriteExisting,
				signal: controller.signal,
				frameId: message.frameId ?? 0,
				onProgress: (event) => {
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

			if (settings.showOverlay) {
				overlay.updateFillStatus(result.filledCount, result.totalCount, result.missingFields);
			}

			if (result.filledCount > 0 && settings.autoLogOnFill) {
				const logMsg: LogApplicationMessage = {
					type: "LOG_APPLICATION",
					url: window.location.href,
					company: preScan.company,
					role: preScan.role,
					atsPlatform: preScan.atsPlatform,
					jobKey: preScan.jobKey,
					resumeVariantId: message.variantId ?? profile.activeVariantId,
					status: "filled",
				};
				void chrome.runtime.sendMessage(logMsg).catch(() => {
					// Ignore background error.
				});
			}

			const completeMsg: FillCompleteMessage = {
				type: "FILL_COMPLETE",
				tabId: message.tabId,
				frameId: message.frameId ?? 0,
				filledCount: result.filledCount,
				totalCount: result.totalCount,
				missingFields: result.missingFields,
				cancelled: result.cancelled,
				hasCaptcha: result.hasCaptcha,
			};

			void chrome.runtime.sendMessage(completeMsg).catch(() => {
				// Ignore when side panel is closed.
			});

			return completeMsg;
		} catch (err) {
			return {
				type: "FILL_COMPLETE",
				tabId: message.tabId,
				frameId: message.frameId ?? 0,
				filledCount: 0,
				totalCount: 0,
				missingFields: [],
				cancelled: false,
				hasCaptcha: false,
				error: err instanceof Error ? err.message : "Failed to fill form.",
			};
		} finally {
			isFilling = false;
			if (activeAbortController === controller) {
				activeAbortController = null;
			}
		}
	}

	chrome.runtime.onMessage.addListener((rawMessage, _sender, sendResponse) => {
		const parsed = PipoMessageSchema.safeParse(rawMessage);
		if (!parsed.success) {
			return false;
		}

		const message = parsed.data;

		switch (message.type) {
			case "SCAN_FRAME": {
				const summary = distillDom(document, window.location.href, 0);
				lastScannedFields = summary.fields;
				lastScanMeta = { company: summary.company, role: summary.role };
				const response: ScanResultMessage = {
					type: "SCAN_RESULT",
					summary,
				};
				sendResponse(response);
				return false;
			}
			case "FILL_FRAME": {
				void handleFillFrame(message).then(sendResponse);
				return true;
			}
			case "CANCEL_FILL": {
				if (activeAbortController) {
					activeAbortController.abort();
				}
				sendResponse({ ok: true });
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
			default:
				return false;
		}
	});
}

initContentScript();

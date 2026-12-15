import { type ResumeFilePayload, distillDom, fillForm, watchForConfirmation } from "../core/engine";
import {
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
import { ContentOverlayController, type SaveChipTarget } from "./contentOverlay";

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

function mapElementToDictionaryFieldType(el: HTMLElement): DictionaryFieldType | null {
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

function extractElementValue(el: HTMLElement): string {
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
	let isFilling = false;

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
	});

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

	// Focused/edited-field "+ Save" chip for short factual inputs (< 160 chars)
	const handleUserEdit = (event: Event) => {
		if (isFilling) return;
		const target = event.target;
		if (!(target instanceof HTMLElement)) return;

		const fieldType = mapElementToDictionaryFieldType(target);
		if (!fieldType) return;

		const value = extractElementValue(target);
		const label = resolveFieldLabel(target);
		if (!value || !label || value.length >= 160) {
			overlay.setSaveChip(null);
			return;
		}

		const rect = target.getBoundingClientRect();
		overlay.setSaveChip({
			fieldId: target.id || target.getAttribute("name") || label,
			label,
			value,
			fieldType,
			rect: {
				top: rect.top,
				right: rect.right,
				bottom: rect.bottom,
				left: rect.left,
			},
		});
	};

	document.addEventListener("input", handleUserEdit, true);
	document.addEventListener("change", handleUserEdit, true);
	document.addEventListener(
		"focusout",
		() => {
			window.setTimeout(() => {
				overlay.setSaveChip(null);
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
		overlay.setSaveChip(null);

		try {
			const [profile, dictionary, settings] = await Promise.all([
				localStore.getProfile(),
				localStore.getDictionary(),
				localStore.getSettings(),
			]);

			const preScan = distillDom(document, window.location.href, message.frameId ?? 0);
			lastScannedFields = preScan.fields;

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

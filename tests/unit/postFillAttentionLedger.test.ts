import { afterEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import {
	FIELD_HIGHLIGHT_ATTR,
	type FieldReviewMetadata,
	applyFieldMetadata,
	distillDom,
	fillCombobox,
	fillForm,
	formatAttentionReason,
	getAttentionSummary,
	isFieldMetadataIdentityMatch,
	isFieldNeedingReview,
	isManualFailureField,
	isMissingRequiredField,
	shouldAutoLogApplication,
} from "../../src/core/engine";
import {
	type FillCompleteMessage,
	FillCompleteMessageSchema,
	type ScanResultMessage,
} from "../../src/core/messaging/protocol";
import {
	getFillCompleteManualFailureLabels,
	getFillCompleteReviewLabels,
} from "../../src/core/messaging/scanHelpers";
import {
	CandidateProfileSchema,
	type DetectedField,
	DetectedFieldSchema,
	DictionaryEntrySchema,
	DictionaryStoreSchema,
	ExtensionSettingsSchema,
	FieldFillOutcomeSchema,
	type FrameScanSummary,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";

const BASE_PROFILE = CandidateProfileSchema.parse({
	personal: {
		firstName: "Ada",
		lastName: "Lovelace",
		email: "ada@example.com",
		phone: "555-0100",
		location: "Atlantis, Ocean",
		country: "United Kingdom",
	},
	workAuthorization: {
		authorizedInUS: true,
		requiresSponsorship: false,
	},
});

let activeCleanup: (() => Promise<void>) | null = null;

afterEach(async () => {
	if (activeCleanup) {
		await activeCleanup();
		activeCleanup = null;
	}
});

function setupDomGlobals(html: string, url = "https://boards.greenhouse.io/acme/jobs/99") {
	const prev = {
		window: globalThis.window,
		document: globalThis.document,
		HTMLElement: globalThis.HTMLElement,
		HTMLInputElement: globalThis.HTMLInputElement,
		HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
		HTMLSelectElement: globalThis.HTMLSelectElement,
		HTMLButtonElement: globalThis.HTMLButtonElement,
		Element: globalThis.Element,
		Node: globalThis.Node,
		Event: globalThis.Event,
		FocusEvent: globalThis.FocusEvent,
		MouseEvent: globalThis.MouseEvent,
		KeyboardEvent: globalThis.KeyboardEvent,
		MutationObserver: globalThis.MutationObserver,
		CSS: globalThis.CSS,
		CSSStyleSheet: globalThis.CSSStyleSheet,
		File: globalThis.File,
		DataTransfer: globalThis.DataTransfer,
		chrome: (globalThis as unknown as { chrome?: unknown }).chrome,
	};

	const win = new Window({ url });
	win.document.body.innerHTML = html;

	Object.assign(globalThis, {
		window: win,
		document: win.document,
		HTMLElement: win.HTMLElement,
		HTMLInputElement: win.HTMLInputElement,
		HTMLTextAreaElement: win.HTMLTextAreaElement,
		HTMLSelectElement: win.HTMLSelectElement,
		HTMLButtonElement: win.HTMLButtonElement,
		Element: win.Element,
		Node: win.Node,
		Event: win.Event,
		FocusEvent: win.FocusEvent,
		MouseEvent: win.MouseEvent,
		KeyboardEvent: win.KeyboardEvent,
		MutationObserver: win.MutationObserver,
		File: win.File,
		DataTransfer: win.DataTransfer,
		CSS: {
			escape: (v: string) => v.replace(/([^\w-])/g, "\\$1"),
		},
	});

	return {
		win,
		doc: win.document as unknown as Document,
		cleanup: async () => {
			await new Promise((r) => setTimeout(r, 25));
			await win.close();
			Object.assign(globalThis, prev);
		},
	};
}

function installContentChromeMock(onSendMessage?: (msg: unknown) => unknown | Promise<unknown>) {
	const sentMessages: unknown[] = [];
	const listeners: Array<
		(
			message: unknown,
			sender: unknown,
			sendResponse: (res?: unknown) => void,
		) => boolean | undefined
	> = [];

	const storageData: Record<string, unknown> = {};
	const chromeMock = {
		runtime: {
			id: "test-ext-id",
			sendMessage: async (msg: unknown) => {
				sentMessages.push(msg);
				if (onSendMessage) {
					return await onSendMessage(msg);
				}
				return { ok: true };
			},
			onMessage: {
				addListener: (fn: (typeof listeners)[number]) => {
					listeners.push(fn);
				},
			},
		},
		storage: {
			local: {
				get: async (keys?: string | string[] | Record<string, unknown>) => {
					if (!keys) return { ...storageData };
					if (typeof keys === "string") {
						return keys in storageData ? { [keys]: storageData[keys] } : {};
					}
					if (Array.isArray(keys)) {
						const out: Record<string, unknown> = {};
						for (const k of keys) {
							if (k in storageData) out[k] = storageData[k];
						}
						return out;
					}
					const out: Record<string, unknown> = { ...keys };
					for (const k of Object.keys(keys)) {
						if (k in storageData) out[k] = storageData[k];
					}
					return out;
				},
				set: async (items: Record<string, unknown>) => {
					Object.assign(storageData, items);
				},
			},
			onChanged: {
				addListener: () => {},
			},
		},
	};

	(globalThis as unknown as { chrome: unknown }).chrome = chromeMock;

	const dispatchMessage = async <T = unknown>(message: unknown): Promise<T> => {
		return await new Promise<T>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error("Message handler timed out")), 4000);
			let handled = false;
			for (const listener of listeners) {
				const res = listener(message, {}, (response) => {
					clearTimeout(timer);
					resolve(response as T);
				});
				if (res === true) {
					handled = true;
				}
			}
			if (!handled && listeners.length === 0) {
				clearTimeout(timer);
				reject(new Error("No message listeners registered"));
			}
		});
	};

	return { sentMessages, dispatchMessage, storageData };
}

function patchLocalStore(params: {
	profile?: ReturnType<typeof CandidateProfileSchema.parse>;
	dictionary?: ReturnType<typeof DictionaryEntrySchema.parse>[];
	autoLogOnFill?: boolean;
	showOverlay?: boolean;
}) {
	const origGetProfile = localStore.getProfile.bind(localStore);
	const origGetDictionary = localStore.getDictionary.bind(localStore);
	const origGetSettings = localStore.getSettings.bind(localStore);

	localStore.getProfile = async () => params.profile ?? BASE_PROFILE;
	localStore.getDictionary = async () =>
		DictionaryStoreSchema.parse({
			entries: params.dictionary ?? [],
		});
	localStore.getSettings = async () =>
		ExtensionSettingsSchema.parse({
			showOverlay: params.showOverlay ?? false,
			autoLogOnFill: params.autoLogOnFill ?? true,
		});

	return () => {
		localStore.getProfile = origGetProfile;
		localStore.getDictionary = origGetDictionary;
		localStore.getSettings = origGetSettings;
	};
}

describe("fillCombobox failure & cancellation cleanup", () => {
	test("restores empty input and dispatches Escape/blur/focusout when no options appear", async () => {
		const env = setupDomGlobals(`
			<div class="select__control">
				<input id="loc" role="combobox" aria-expanded="true" value="" />
			</div>
		`);
		activeCleanup = env.cleanup;

		const input = env.doc.getElementById("loc") as HTMLInputElement;
		const events: string[] = [];
		input.addEventListener("keydown", (e) => {
			if ((e as KeyboardEvent).key === "Escape") events.push("Escape");
		});
		input.addEventListener("blur", () => events.push("blur"));
		input.addEventListener("focusout", () => events.push("focusout"));

		const res = await fillCombobox(input, "Atlantis, Ocean", { timeoutMs: 25 });
		expect(res.status).toBe("needs_manual");
		expect(input.value).toBe("");
		expect(events).toContain("Escape");
		expect(events).toContain("blur");
		expect(events).toContain("focusout");
	});

	test("restores pre-existing non-empty input value instead of blanking on low-confidence match", async () => {
		const env = setupDomGlobals(`
			<div class="select__control">
				<input id="loc" role="combobox" aria-controls="lb" value="User Prior City" />
				<div id="lb" role="listbox"></div>
			</div>
		`);
		activeCleanup = env.cleanup;

		const input = env.doc.getElementById("loc") as HTMLInputElement;
		const lb = env.doc.getElementById("lb") as HTMLElement;
		input.addEventListener("input", () => {
			if (input.value === "Atlantis, Ocean") {
				lb.innerHTML =
					'<div role="option">Tokyo, Japan</div><div role="option">Berlin, Germany</div>';
			}
		});

		const res = await fillCombobox(input, "Atlantis, Ocean", { timeoutMs: 100 });
		expect(res.status).toBe("needs_manual");
		expect(input.value).toBe("User Prior City");
	});

	test("restores previous input value when option click does not commit selection", async () => {
		const env = setupDomGlobals(`
			<div class="select__control">
				<input id="loc" role="combobox" aria-controls="lb" aria-expanded="true" value="" />
				<div id="lb" role="listbox"></div>
			</div>
		`);
		activeCleanup = env.cleanup;

		const input = env.doc.getElementById("loc") as HTMLInputElement;
		const lb = env.doc.getElementById("lb") as HTMLElement;
		input.addEventListener("input", () => {
			if (input.value === "London, UK") {
				// Option exists and matches, but clicking it does NOT close listbox or render a single-value
				lb.innerHTML = '<div role="option">London, UK</div>';
			}
		});

		const res = await fillCombobox(input, "London, UK", { timeoutMs: 100 });
		expect(res.status).toBe("needs_manual");
		expect(input.value).toBe("");
	});

	test("restores previous input value when cancelled via AbortSignal mid-wait", async () => {
		const env = setupDomGlobals(`
			<div class="select__control">
				<input id="loc" role="combobox" value="Existing Draft" />
			</div>
		`);
		activeCleanup = env.cleanup;

		const input = env.doc.getElementById("loc") as HTMLInputElement;
		const controller = new AbortController();
		setTimeout(() => controller.abort(), 15);

		const res = await fillCombobox(input, "San Francisco", {
			timeoutMs: 300,
			signal: controller.signal,
		});
		expect(res.status).toBe("cancelled");
		expect(input.value).toBe("Existing Draft");
	});
});

describe("unified attention model & schema compatibility", () => {
	test("keeps uncertainFields, missingRequiredFields, and manualFailureFields mutually exclusive", () => {
		const bothFlags = DetectedFieldSchema.parse({
			fieldId: "req-1",
			kind: "text",
			required: true,
			filled: true,
			needsReview: true,
			reviewStatus: "pending",
			needsManual: true,
			attentionReason: "value_mismatch",
		});

		expect(isManualFailureField(bothFlags)).toBe(true);
		expect(isMissingRequiredField(bothFlags)).toBe(true);
		expect(isFieldNeedingReview(bothFlags)).toBe(false);

		const summary = getAttentionSummary([bothFlags]);
		expect(summary.attentionCount).toBe(1);
		expect(summary.manualFailureFields).toHaveLength(1);
		expect(summary.missingRequiredFields).toHaveLength(0);
		expect(summary.uncertainFields).toHaveLength(0);
		expect(summary.truncatedCount).toBe(0);
	});

	test("counts optional needsManual fields once in manualFailureFields and computes accurate truncatedCount", () => {
		const fields = [
			DetectedFieldSchema.parse({
				fieldId: "trunc-1",
				label: "LinkedIn Profile Summary",
				kind: "textarea",
				required: false,
				filled: true,
				fillSource: "profile",
				needsReview: true,
				reviewStatus: "pending",
				attentionReason: "truncated",
			}),
			DetectedFieldSchema.parse({
				fieldId: "ai-1",
				label: "Why Acme?",
				kind: "textarea",
				required: false,
				filled: true,
				fillSource: "ai",
				needsReview: true,
				reviewStatus: "pending",
				attentionReason: "uncertain",
			}),
			DetectedFieldSchema.parse({
				fieldId: "req-empty",
				label: "Resume",
				kind: "file",
				required: true,
				filled: false,
			}),
			DetectedFieldSchema.parse({
				fieldId: "opt-manual",
				label: "Work Authorization (Optional)",
				kind: "select",
				required: false,
				filled: true,
				currentValue: "Select authorization status...",
				needsManual: true,
				attentionReason: "value_mismatch",
			}),
			DetectedFieldSchema.parse({
				fieldId: "req-manual",
				label: "City",
				kind: "text",
				required: true,
				filled: false,
				needsManual: true,
				attentionReason: "needs_manual",
			}),
			DetectedFieldSchema.parse({
				fieldId: "trunc-confirmed",
				label: "Confirmed Bio",
				kind: "textarea",
				required: false,
				filled: true,
				needsReview: false,
				reviewStatus: "confirmed",
				attentionReason: "truncated",
			}),
		];

		const summary = getAttentionSummary(fields);
		expect(summary.uncertainFields.map((f) => f.fieldId)).toEqual(["trunc-1", "ai-1"]);
		expect(summary.missingRequiredFields.map((f) => f.fieldId)).toEqual(["req-empty"]);
		expect(summary.manualFailureFields.map((f) => f.fieldId)).toEqual(["opt-manual", "req-manual"]);
		expect(summary.attentionCount).toBe(5);
		expect(summary.truncatedCount).toBe(1);
	});

	test("formatAttentionReason maps every AttentionReason and fillSource to plain user labels", () => {
		expect(
			formatAttentionReason({
				attentionReason: "truncated",
				fillSource: "dictionary",
				matchTier: "exact",
				matchConfidence: 1,
				needsManual: false,
				required: false,
				filled: true,
			}),
		).toBe("Truncated to max length");
		expect(
			formatAttentionReason({
				attentionReason: "value_mismatch",
				fillSource: "none",
				matchTier: null,
				matchConfidence: null,
				needsManual: true,
				required: false,
				filled: true,
			}),
		).toBe("Value did not stick");
		expect(
			formatAttentionReason({
				attentionReason: "needs_manual",
				fillSource: "none",
				matchTier: null,
				matchConfidence: null,
				needsManual: true,
				required: true,
				filled: false,
			}),
		).toBe("Needs manual entry");
		expect(
			formatAttentionReason({
				attentionReason: "uncertain",
				fillSource: "ai",
				matchTier: null,
				matchConfidence: null,
				needsManual: false,
				required: false,
				filled: true,
			}),
		).toBe("AI draft");
		expect(
			formatAttentionReason({
				attentionReason: "uncertain",
				fillSource: "dictionary",
				matchTier: "keyword",
				matchConfidence: 0.72,
				needsManual: false,
				required: false,
				filled: true,
			}),
		).toBe("Keyword match");
		expect(
			formatAttentionReason({
				attentionReason: undefined,
				fillSource: "none",
				matchTier: null,
				matchConfidence: null,
				needsManual: false,
				required: true,
				filled: false,
			}),
		).toBe("Required field");
	});

	test("applyFieldMetadata preserves needsManual and attentionReason even when field.filled is true", () => {
		const rawField = DetectedFieldSchema.parse({
			fieldId: "f1",
			selector: "#city",
			kind: "text",
			required: true,
			filled: true,
			currentValue: "Default City",
		});
		const meta = new Map<string, FieldReviewMetadata>([
			[
				"#city",
				{
					fillSource: "none",
					matchTier: null,
					matchConfidence: null,
					needsReview: false,
					reviewStatus: "none",
					needsManual: true,
					attentionReason: "value_mismatch",
				},
			],
		]);

		const enriched = applyFieldMetadata([rawField], meta);
		expect(enriched[0]?.needsManual).toBe(true);
		expect(enriched[0]?.attentionReason).toBe("value_mismatch");
		expect(getAttentionSummary(enriched).manualFailureFields).toHaveLength(1);
		expect(getAttentionSummary(enriched).missingRequiredFields).toHaveLength(0);
		expect(getAttentionSummary(enriched).attentionCount).toBe(1);
	});

	test("DetectedFieldSchema and FieldFillOutcomeSchema stay backward compatible with legacy payloads", () => {
		const legacyField = DetectedFieldSchema.parse({
			fieldId: "legacy-1",
			kind: "text",
		});
		expect(legacyField.needsManual).toBeUndefined();
		expect(legacyField.attentionReason).toBeUndefined();

		const legacyOutcome = FieldFillOutcomeSchema.parse({
			fieldId: "legacy-1",
			label: "First Name",
			status: "filled",
			source: "profile",
		});
		expect(legacyOutcome.truncated).toBeUndefined();
		expect(legacyOutcome.attentionReason).toBeUndefined();
	});
});

describe("post-fill audit & cross-surface attention parity", () => {
	test("failed required combobox clears query text, blocks auto-log, and increments attention across all surfaces", async () => {
		const env = setupDomGlobals(`
			<form>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />
				<div class="select__control">
					<label for="location_cb">Location *</label>
					<input id="location_cb" name="location" role="combobox" required aria-required="true" />
				</div>
			</form>
		`);
		const restoreStore = patchLocalStore({ autoLogOnFill: true });
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		const { sentMessages, dispatchMessage } = installContentChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		const fillRes = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 10,
			frameId: 0,
			overwriteExisting: false,
		});

		const comboEl = env.doc.getElementById("location_cb") as HTMLInputElement;
		expect(comboEl.value).toBe("");
		expect(fillRes.completionStatus).toBe("partial");
		expect(fillRes.missingFields.map((f) => f.id)).toEqual(["location_cb"]);

		const summaryFields = fillRes.summary?.fields ?? [];
		const comboField = summaryFields.find((f) => f.id === "location_cb");
		expect(comboField?.filled).toBe(false);
		expect(comboField?.needsManual).toBe(true);
		expect(comboField?.attentionReason).toBe("needs_manual");

		// Cross-surface parity: badge (getAttentionSummary), Side Panel (filter(isMissingRequiredField)), FILL_COMPLETE
		const attention = getAttentionSummary(summaryFields);
		expect(attention.attentionCount).toBe(1);
		expect(attention.manualFailureFields.map((f) => f.id)).toEqual(["location_cb"]);
		expect(attention.missingRequiredFields).toHaveLength(0);
		expect(summaryFields.filter(isMissingRequiredField).map((f) => f.id)).toEqual(["location_cb"]);

		// Auto-log must NOT have fired
		const autoLogCalls = sentMessages.filter(
			(m) => (m as { type?: string }).type === "LOG_APPLICATION",
		);
		expect(autoLogCalls).toHaveLength(0);
	});

	test("framework-reverted non-empty required field stays in missingRequiredFields across surfaces until user edits or fills it", async () => {
		const env = setupDomGlobals(`
			<form>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />
				<label for="email">Email *</label>
				<input id="email" name="email" type="email" required />
			</form>
		`);
		const restoreStore = patchLocalStore({ autoLogOnFill: true });
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		// Simulate a React/Workday widget reverting #email to a non-empty default string on blur
		const emailEl = env.doc.getElementById("email") as HTMLInputElement;
		let revertActive = true;
		emailEl.addEventListener("blur", () => {
			if (revertActive && emailEl.value === "ada@example.com") {
				emailEl.value = "default@placeholder.org";
			}
		});

		const { sentMessages, dispatchMessage } = installContentChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		const fillRes = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 11,
			frameId: 0,
			overwriteExisting: false,
		});

		expect(emailEl.value).toBe("default@placeholder.org");
		expect(fillRes.completionStatus).toBe("partial");
		expect(fillRes.missingFields.map((f) => f.id)).toEqual(["email"]);

		const emailPostField = fillRes.summary?.fields.find((f) => f.id === "email");
		expect(emailPostField?.filled).toBe(true);
		expect(emailPostField?.needsManual).toBe(true);
		expect(emailPostField?.attentionReason).toBe("value_mismatch");

		// Toolbar badge & Side Panel parity
		const attentionBefore = getAttentionSummary(fillRes.summary?.fields ?? []);
		expect(attentionBefore.attentionCount).toBe(1);
		expect(attentionBefore.manualFailureFields.map((f) => f.id)).toEqual(["email"]);
		expect(attentionBefore.missingRequiredFields).toHaveLength(0);
		expect((fillRes.summary?.fields ?? []).filter(isMissingRequiredField).map((f) => f.id)).toEqual(
			["email"],
		);

		// Auto-log blocked
		expect(
			sentMessages.filter((m) => (m as { type?: string }).type === "LOG_APPLICATION"),
		).toHaveLength(0);

		// Subsequent SCAN_FRAME still preserves needsManual until user edits
		const rescanRes = await dispatchMessage<ScanResultMessage>({
			type: "SCAN_FRAME",
			tabId: 11,
			frameId: 0,
		});
		expect(getAttentionSummary(rescanRes.summary.fields).attentionCount).toBe(1);

		// User manually edits #email on the page -> clears needsManual and drops attentionCount to 0
		revertActive = false;
		emailEl.value = "ada.lovelace@real.org";
		const inputEvent = new Event("input", { bubbles: true });
		Object.defineProperty(inputEvent, "isTrusted", { value: true });
		emailEl.dispatchEvent(inputEvent);

		// Wait for debounced SCAN_PUSH_DEBOUNCE_MS (450ms)
		await new Promise((r) => setTimeout(r, 520));

		const scanMessages = sentMessages.filter(
			(m) => (m as { type?: string }).type === "SCAN_RESULT",
		) as ScanResultMessage[];
		const latestScan = scanMessages[scanMessages.length - 1];
		expect(latestScan).toBeDefined();
		const emailAfterEdit = latestScan?.summary.fields.find((f) => f.id === "email");
		expect(emailAfterEdit?.needsManual).toBeUndefined();
		expect(getAttentionSummary(latestScan?.summary.fields ?? []).attentionCount).toBe(0);
	});

	test("FILL_SINGLE_FIELD and UNDO_LAST_FILL clear needsManual flags cleanly", async () => {
		const env = setupDomGlobals(`
			<form>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />
				<label for="email">Email *</label>
				<input id="email" name="email" type="email" required />
			</form>
		`);
		const restoreStore = patchLocalStore({ autoLogOnFill: false });
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		const emailEl = env.doc.getElementById("email") as HTMLInputElement;
		let revertActive = true;
		emailEl.addEventListener("blur", () => {
			if (revertActive && emailEl.value === "ada@example.com") {
				emailEl.value = "reverted@default.org";
			}
		});

		const { dispatchMessage } = installContentChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		const fillRes = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 12,
			frameId: 0,
			overwriteExisting: false,
		});
		expect(getAttentionSummary(fillRes.summary?.fields ?? []).attentionCount).toBe(1);

		// Single-field Side Panel fill clears needsManual
		revertActive = false;
		const singleRes = await dispatchMessage<{ ok: boolean }>({
			type: "FILL_SINGLE_FIELD",
			selector: "#email",
			fieldId: fillRes.summary?.fields.find((f) => f.id === "email")?.fieldId,
			value: "fixed@example.com",
			fillSource: "manual",
		});
		expect(singleRes.ok).toBe(true);

		const afterSingle = await dispatchMessage<ScanResultMessage>({
			type: "SCAN_FRAME",
			tabId: 12,
			frameId: 0,
		});
		expect(getAttentionSummary(afterSingle.summary.fields).attentionCount).toBe(0);

		// Re-run fill with revert active, then trigger UNDO_LAST_FILL -> clears needsManual
		revertActive = true;
		emailEl.value = "";
		const firstEl = env.doc.getElementById("first_name") as HTMLInputElement;
		firstEl.value = "";
		const secondFill = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 12,
			frameId: 0,
			overwriteExisting: false,
		});
		expect(getAttentionSummary(secondFill.summary?.fields ?? []).attentionCount).toBe(1);

		const undoRes = await dispatchMessage<{ ok: boolean; summary?: ScanResultMessage["summary"] }>({
			type: "UNDO_LAST_FILL",
		});
		expect(undoRes.ok).toBe(true);
		const emailAfterUndo = undoRes.summary?.fields.find((f) => f.id === "email");
		expect(emailAfterUndo?.needsManual).toBeUndefined();
	});

	test("maxLength truncation sets needsReview, blocks auto-logging, and stays in uncertainFields until confirmed", async () => {
		const env = setupDomGlobals(`
			<form>
				<label for="short_bio">Short Bio</label>
				<textarea id="short_bio" name="short_bio" maxlength="10"></textarea>
			</form>
		`);
		const longAnswer = "This is a much longer bio answer that exceeds ten characters.";
		const now = new Date().toISOString();
		const dictEntry = DictionaryEntrySchema.parse({
			id: "bio-entry",
			questionLabel: "Short Bio",
			normalizedLabel: "short bio",
			answerValue: longAnswer,
			fieldType: "textarea",
			createdAt: now,
			updatedAt: now,
		});
		const restoreStore = patchLocalStore({
			dictionary: [dictEntry],
			autoLogOnFill: true,
		});
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		const { sentMessages, dispatchMessage } = installContentChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		const fillRes = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 13,
			frameId: 0,
			overwriteExisting: false,
		});

		const bioEl = env.doc.getElementById("short_bio") as HTMLTextAreaElement;
		expect(bioEl.value).toBe(longAnswer.slice(0, 10));
		expect(bioEl.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("review");
		expect(fillRes.completionStatus).toBe("partial");
		expect(fillRes.truncatedFields).toHaveLength(1);

		const bioOutcome = fillRes.outcomes?.find((o) => o.selector === "#short_bio");
		expect(bioOutcome?.needsReview).toBe(true);
		expect(bioOutcome?.truncated).toBe(true);
		expect(bioOutcome?.attentionReason).toBe("truncated");

		// Auto-logging must be blocked
		expect(
			sentMessages.filter((m) => (m as { type?: string }).type === "LOG_APPLICATION"),
		).toHaveLength(0);

		const bioField = fillRes.summary?.fields.find((f) => f.id === "short_bio");
		expect(bioField?.needsReview).toBe(true);
		expect(bioField?.attentionReason).toBe("truncated");

		const attentionBefore = getAttentionSummary(fillRes.summary?.fields ?? []);
		expect(attentionBefore.attentionCount).toBe(1);
		expect(attentionBefore.truncatedCount).toBe(1);
		expect(attentionBefore.uncertainFields.map((f) => f.id)).toEqual(["short_bio"]);

		// Confirming review clears needsReview and drops attentionCount and truncatedCount to 0
		const confirmRes = await dispatchMessage<{
			ok: boolean;
			summary: ScanResultMessage["summary"];
		}>({
			type: "CONFIRM_FIELD_REVIEW",
			tabId: 13,
			frameId: 0,
			fieldId: bioField?.fieldId ?? "short_bio",
			selector: "#short_bio",
		});
		expect(confirmRes.ok).toBe(true);
		expect(getAttentionSummary(confirmRes.summary.fields).attentionCount).toBe(0);
		expect(getAttentionSummary(confirmRes.summary.fields).truncatedCount).toBe(0);
	});

	test("shouldAutoLogApplication returns false when any outcome is truncated or needsReview", () => {
		expect(
			shouldAutoLogApplication(
				{
					filledCount: 1,
					cancelled: false,
					hasCaptcha: false,
					missingFields: [],
					outcomes: [
						{
							fieldId: "f1",
							label: "Bio",
							status: "filled",
							source: "dictionary",
							truncated: true,
							needsReview: true,
						},
					],
				},
				true,
			),
		).toBe(false);

		expect(
			shouldAutoLogApplication(
				{
					filledCount: 1,
					cancelled: false,
					hasCaptcha: false,
					missingFields: [],
					truncatedFields: [{ fieldId: "f1", label: "Bio", originalLength: 25, maxLength: 10 }],
				},
				true,
			),
		).toBe(false);
	});

	test("fillForm audits needs_manual required combobox into missingFields even if DOM value stays non-empty", async () => {
		const env = setupDomGlobals(`
			<form>
				<div class="select__control">
					<label for="req_combo">Location *</label>
					<input id="req_combo" name="location" role="combobox" required value="Stale Value" />
				</div>
			</form>
		`);
		activeCleanup = env.cleanup;

		const res = await fillForm(env.doc, "https://boards.greenhouse.io/acme/jobs/99", {
			profile: BASE_PROFILE,
			overwriteExisting: true,
			comboboxTimeoutMs: 25,
			delayRangeMs: [0, 0],
		});

		const comboEl = env.doc.getElementById("req_combo") as HTMLInputElement;
		// Pre-existing value was restored rather than blanked
		expect(comboEl.value).toBe("Stale Value");
		expect(distillDom(env.doc, "https://boards.greenhouse.io/acme/jobs/99").fields[0]?.filled).toBe(
			true,
		);
		// Post-fill audit still includes this required combobox in missingFields
		expect(res.missingFields.map((f) => f.id)).toEqual(["req_combo"]);
		expect(res.completionStatus).toBe("empty");
		expect(shouldAutoLogApplication(res, true)).toBe(false);
	});

	test("initContentScript syncs truncatedCount and optional needsManual to overlay and confirms truncated fills inline", async () => {
		const env = setupDomGlobals(`
			<form>
				<label for="short_bio">Short Bio</label>
				<textarea id="short_bio" name="short_bio" maxlength="10"></textarea>
				<label for="opt_email">Secondary Email</label>
				<input id="opt_email" name="email" type="email" />
			</form>
		`);
		const longAnswer = "This is a much longer bio answer that exceeds ten characters.";
		const now = new Date().toISOString();
		const dictEntry = DictionaryEntrySchema.parse({
			id: "bio-entry",
			questionLabel: "Short Bio",
			normalizedLabel: "short bio",
			answerValue: longAnswer,
			fieldType: "textarea",
			createdAt: now,
			updatedAt: now,
		});
		const restoreStore = patchLocalStore({
			dictionary: [dictEntry],
			autoLogOnFill: false,
			showOverlay: true,
		});
		let capturedShadow: ShadowRoot | null = null;
		const origAttachShadow = env.win.HTMLElement.prototype.attachShadow;
		env.win.HTMLElement.prototype.attachShadow = function (init: ShadowRootInit) {
			const shadow = origAttachShadow.call(this, init);
			capturedShadow = shadow as unknown as ShadowRoot;
			return shadow;
		};
		activeCleanup = async () => {
			env.win.HTMLElement.prototype.attachShadow = origAttachShadow;
			restoreStore();
			await env.cleanup();
		};

		// Simulate ATS reverting optional email field on blur
		const optEmailEl = env.doc.getElementById("opt_email") as HTMLInputElement;
		optEmailEl.addEventListener("blur", () => {
			if (optEmailEl.value === "ada@example.com") {
				optEmailEl.value = "reverted@placeholder.org";
			}
		});

		const { sentMessages, dispatchMessage } = installContentChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		const fillRes = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 14,
			frameId: 0,
			overwriteExisting: false,
		});

		// Unified summary counts both truncated bio AND optional reverted email
		const attention = getAttentionSummary(fillRes.summary?.fields ?? []);
		expect(attention.attentionCount).toBe(2);
		expect(attention.truncatedCount).toBe(1);
		expect(attention.uncertainFields.map((f) => f.id)).toEqual(["short_bio"]);
		expect(attention.manualFailureFields.map((f) => f.id)).toEqual(["opt_email"]);

		// Allow React microtask flush for overlay render
		await new Promise((r) => setTimeout(r, 20));
		const shadow = capturedShadow as ShadowRoot | null;
		expect(shadow).not.toBeNull();
		if (!shadow) return;
		expect(shadow.textContent).toContain("PipoApply: 2/2 filled (2 need attention · 1 truncated)");

		const trustedClick = () => {
			const ev = new MouseEvent("click", { bubbles: true, cancelable: true });
			Object.defineProperty(ev, "isTrusted", { value: true });
			return ev;
		};

		// Expand overlay pill and confirm the truncated field inline
		const toggleBtn = shadow.querySelector<HTMLButtonElement>(".pipo-pill-status");
		toggleBtn?.dispatchEvent(trustedClick());
		await new Promise((r) => setTimeout(r, 20));

		const card = shadow.querySelector('[data-testid="pipo-attention-card"]');
		expect(card?.textContent).toContain("Short Bio");
		expect(card?.textContent).toContain("Truncated to max length");

		const confirmBtn = Array.from(shadow.querySelectorAll<HTMLButtonElement>("button")).find(
			(b) => b.textContent?.trim() === "Confirm",
		);
		expect(confirmBtn).toBeDefined();
		confirmBtn?.dispatchEvent(trustedClick());
		await new Promise((r) => setTimeout(r, 20));

		// Truncated field is confirmed; only the optional manual failure remains (1 needs attention, no truncated)
		expect(shadow.textContent).toContain("PipoApply: 2/2 filled (1 needs attention)");
		expect(shadow.textContent).not.toContain("truncated");
		expect(card?.textContent).toContain("Secondary Email");
		expect(card?.textContent).toContain("Value did not stick");

		// SCAN_RESULT was pushed to update Side Panel & toolbar badge parity
		const scanResults = sentMessages.filter(
			(m) => (m as { type?: string }).type === "SCAN_RESULT",
		) as ScanResultMessage[];
		const latestScan = scanResults[scanResults.length - 1];
		expect(getAttentionSummary(latestScan?.summary.fields ?? []).attentionCount).toBe(1);
		expect(getAttentionSummary(latestScan?.summary.fields ?? []).truncatedCount).toBe(0);
	});

	test("applyFieldMetadata and isFieldNeedingReview preserve uncertain review metadata for actively unchecked checkboxes while clearing unfilled non-checkbox fields", () => {
		const uncheckedCheckbox = DetectedFieldSchema.parse({
			fieldId: "cb-uncertain",
			selector: "#opt_in",
			label: "Opt in to marketing emails",
			kind: "checkbox",
			required: false,
			filled: false,
		});
		const untouchedCheckbox = DetectedFieldSchema.parse({
			fieldId: "cb-untouched",
			selector: "#untouched",
			label: "Untouched checkbox",
			kind: "checkbox",
			required: false,
			filled: false,
		});
		const requiredUncheckedCheckbox = DetectedFieldSchema.parse({
			fieldId: "cb-req-uncertain",
			selector: "#req_consent",
			label: "Required consent",
			kind: "checkbox",
			required: true,
			filled: false,
		});
		const manualCheckbox = DetectedFieldSchema.parse({
			fieldId: "cb-manual",
			selector: "#manual_cb",
			label: "Manual checkbox",
			kind: "checkbox",
			required: true,
			filled: false,
		});
		const unfilledText = DetectedFieldSchema.parse({
			fieldId: "txt-empty",
			selector: "#empty_text",
			label: "Empty text",
			kind: "text",
			required: false,
			filled: false,
		});

		const metadataByKey = new Map<string, FieldReviewMetadata>([
			[
				"#opt_in",
				{
					fillSource: "dictionary",
					matchTier: "keyword",
					matchConfidence: 0.72,
					needsReview: true,
					reviewStatus: "pending",
					valueApplied: "No",
					needsManual: false,
					attentionReason: "uncertain",
				},
			],
			[
				"#untouched",
				{
					fillSource: "none",
					matchTier: null,
					matchConfidence: null,
					needsReview: true,
					reviewStatus: "pending",
					needsManual: false,
				},
			],
			[
				"#req_consent",
				{
					fillSource: "dictionary",
					matchTier: "keyword",
					matchConfidence: 0.68,
					needsReview: true,
					reviewStatus: "pending",
					valueApplied: "No",
					needsManual: false,
					attentionReason: "uncertain",
				},
			],
			[
				"#manual_cb",
				{
					fillSource: "dictionary",
					matchTier: "keyword",
					matchConfidence: 0.65,
					needsReview: true,
					reviewStatus: "pending",
					needsManual: true,
					attentionReason: "needs_manual",
				},
			],
			[
				"#empty_text",
				{
					fillSource: "dictionary",
					matchTier: "keyword",
					matchConfidence: 0.7,
					needsReview: true,
					reviewStatus: "pending",
					valueApplied: "Cleared",
					needsManual: false,
					attentionReason: "uncertain",
				},
			],
		]);

		const enriched = applyFieldMetadata(
			[
				uncheckedCheckbox,
				untouchedCheckbox,
				requiredUncheckedCheckbox,
				manualCheckbox,
				unfilledText,
			],
			metadataByKey,
		);

		const [optIn, untouched, reqConsent, manualCb, emptyText] = enriched;
		expect(optIn).toBeDefined();
		expect(untouched).toBeDefined();
		expect(reqConsent).toBeDefined();
		expect(manualCb).toBeDefined();
		expect(emptyText).toBeDefined();
		if (!optIn || !untouched || !reqConsent || !manualCb || !emptyText) return;

		expect(optIn.fillSource).toBe("dictionary");
		expect(optIn.matchTier).toBe("keyword");
		expect(optIn.matchConfidence).toBe(0.72);
		expect(optIn.needsReview).toBe(true);
		expect(optIn.reviewStatus).toBe("pending");
		expect(optIn.attentionReason).toBe("uncertain");
		expect(isFieldNeedingReview(optIn)).toBe(true);

		expect(untouched.fillSource).toBe("none");
		expect(untouched.needsReview).toBe(false);
		expect(untouched.reviewStatus).toBe("none");
		expect(isFieldNeedingReview(untouched)).toBe(false);

		expect(reqConsent.needsReview).toBe(true);
		expect(isFieldNeedingReview(reqConsent)).toBe(true);

		expect(manualCb.needsManual).toBe(true);
		expect(manualCb.needsReview).toBe(false);
		expect(manualCb.fillSource).toBe("none");
		expect(isFieldNeedingReview(manualCb)).toBe(false);

		expect(emptyText.fillSource).toBe("none");
		expect(emptyText.matchTier).toBeNull();
		expect(emptyText.matchConfidence).toBeNull();
		expect(emptyText.needsReview).toBe(false);
		expect(emptyText.reviewStatus).toBe("none");
		expect(emptyText.attentionReason).toBeUndefined();
		expect(isFieldNeedingReview(emptyText)).toBe(false);

		// Required unchecked checkbox with needsReview stays exclusively in uncertainFields,
		// and needsManual takes precedence into manualFailureFields.
		const summary = getAttentionSummary(enriched);
		expect(summary.uncertainFields.map((f) => f.fieldId)).toEqual([
			"cb-uncertain",
			"cb-req-uncertain",
		]);
		expect(summary.missingRequiredFields).toHaveLength(0);
		expect(summary.manualFailureFields.map((f) => f.fieldId)).toEqual(["cb-manual"]);
		expect(summary.attentionCount).toBe(3);

		const reviewLabels = getFillCompleteReviewLabels(
			FillCompleteMessageSchema.parse({
				type: "FILL_COMPLETE",
				tabId: 1,
				frameId: 0,
				filledCount: 2,
				totalCount: enriched.length,
				missingFields: [],
				summary: {
					frameId: 0,
					url: "https://boards.greenhouse.io/acme/jobs/99",
					atsPlatform: "greenhouse",
					company: "Acme",
					role: "Engineer",
					jobKey: "acme-99",
					jobDescription: "",
					fieldCount: enriched.length,
					requiredCount: 2,
					fields: enriched,
				},
			}),
		);
		expect(reviewLabels).toEqual(["Opt in to marketing emails", "Required consent"]);
	});

	test("uncertain unchecked native and ARIA checkboxes retain review metadata through FILL_FRAME, clear on CONFIRM_FIELD_REVIEW, and reset on UNDO_LAST_FILL", async () => {
		const env = setupDomGlobals(`
			<form>
				<label for="native_updates">Receive promotional marketing updates</label>
				<input id="native_updates" name="native_updates" type="checkbox" checked />
				<div
					id="aria_updates"
					role="checkbox"
					aria-checked="true"
					aria-label="Subscribe to newsletter alerts"
					tabindex="0"
				></div>
			</form>
		`);
		const now = new Date().toISOString();
		const nativeEntry = DictionaryEntrySchema.parse({
			id: "cb-native-entry",
			questionLabel: "Receive promotional marketing updates from our company",
			normalizedLabel: "receive promotional marketing updates from our company",
			keywords: ["receive", "promotional", "marketing", "updates"],
			answerValue: "No",
			fieldType: "checkbox",
			createdAt: now,
			updatedAt: now,
		});
		const ariaEntry = DictionaryEntrySchema.parse({
			id: "cb-aria-entry",
			questionLabel: "Subscribe to our newsletter alerts",
			normalizedLabel: "subscribe to our newsletter alerts",
			keywords: ["subscribe", "newsletter", "alerts"],
			answerValue: "No",
			fieldType: "checkbox",
			createdAt: now,
			updatedAt: now,
		});
		const restoreStore = patchLocalStore({
			dictionary: [nativeEntry, ariaEntry],
			autoLogOnFill: false,
		});
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		const ariaEl = env.doc.getElementById("aria_updates") as HTMLElement;
		ariaEl.addEventListener("click", () => {
			const next = ariaEl.getAttribute("aria-checked") === "true" ? "false" : "true";
			ariaEl.setAttribute("aria-checked", next);
		});

		const { dispatchMessage } = installContentChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		const fillRes = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 15,
			frameId: 0,
			overwriteExisting: true,
		});

		const nativeEl = env.doc.getElementById("native_updates") as HTMLInputElement;
		expect(nativeEl.checked).toBe(false);
		expect(ariaEl.getAttribute("aria-checked")).toBe("false");

		const fields = fillRes.summary?.fields ?? [];
		const nativeField = fields.find((f) => f.id === "native_updates");
		const ariaField = fields.find((f) => f.id === "aria_updates");

		expect(nativeField?.filled).toBe(false);
		expect(nativeField?.fillSource).toBe("dictionary");
		expect(nativeField?.matchTier).toBe("keyword");
		expect(nativeField?.needsReview).toBe(true);
		expect(nativeField?.reviewStatus).toBe("pending");
		expect(nativeField?.attentionReason).toBe("uncertain");

		expect(ariaField?.filled).toBe(false);
		expect(ariaField?.fillSource).toBe("dictionary");
		expect(ariaField?.matchTier).toBe("keyword");
		expect(ariaField?.needsReview).toBe(true);
		expect(ariaField?.reviewStatus).toBe("pending");
		expect(ariaField?.attentionReason).toBe("uncertain");

		const attentionBefore = getAttentionSummary(fields);
		expect(attentionBefore.uncertainFields.map((f) => f.id)).toEqual([
			"native_updates",
			"aria_updates",
		]);
		expect(attentionBefore.attentionCount).toBe(2);
		expect(getFillCompleteReviewLabels(fillRes)).toEqual([
			"Receive promotional marketing updates",
			"Subscribe to newsletter alerts",
		]);

		// Confirming the native checkbox removes it from uncertainFields while keeping the ARIA checkbox pending
		const confirmRes = await dispatchMessage<{
			ok: boolean;
			summary: ScanResultMessage["summary"];
		}>({
			type: "CONFIRM_FIELD_REVIEW",
			tabId: 15,
			frameId: 0,
			fieldId: nativeField?.fieldId ?? "native_updates",
			selector: "#native_updates",
		});
		expect(confirmRes.ok).toBe(true);
		const afterConfirm = getAttentionSummary(confirmRes.summary.fields);
		expect(afterConfirm.uncertainFields.map((f) => f.id)).toEqual(["aria_updates"]);
		expect(afterConfirm.attentionCount).toBe(1);

		// Undo restores both checkboxes and clears remaining review metadata
		const undoRes = await dispatchMessage<{
			ok: boolean;
			summary?: ScanResultMessage["summary"];
		}>({
			type: "UNDO_LAST_FILL",
		});
		expect(undoRes.ok).toBe(true);
		expect(nativeEl.checked).toBe(true);
		expect(ariaEl.getAttribute("aria-checked")).toBe("true");
		const afterUndo = getAttentionSummary(undoRes.summary?.fields ?? []);
		expect(afterUndo.uncertainFields).toHaveLength(0);
		expect(afterUndo.attentionCount).toBe(0);
	});
});

describe("fill outcome reconciliation, stale metadata pruning, and applyFieldMetadata precedence", () => {
	test("applyFieldMetadata clears stale needs_manual when field becomes filled without value_mismatch, while keeping value_mismatch and empty-control failures", () => {
		const filledNonMismatch = DetectedFieldSchema.parse({
			fieldId: "f-filled",
			selector: "#location",
			kind: "text",
			required: true,
			filled: true,
			currentValue: "London, UK",
		});
		const filledValueMismatch = DetectedFieldSchema.parse({
			fieldId: "f-mismatch",
			selector: "#email",
			kind: "email",
			required: true,
			filled: true,
			currentValue: "default@placeholder.org",
		});
		const emptyManual = DetectedFieldSchema.parse({
			fieldId: "f-empty",
			selector: "#city",
			kind: "text",
			required: false,
			filled: false,
		});

		const metadataByKey = new Map<string, FieldReviewMetadata>([
			[
				"#location",
				{
					fillSource: "none",
					matchTier: null,
					matchConfidence: null,
					needsReview: false,
					reviewStatus: "none",
					needsManual: true,
					attentionReason: "needs_manual",
				},
			],
			[
				"#email",
				{
					fillSource: "none",
					matchTier: null,
					matchConfidence: null,
					needsReview: false,
					reviewStatus: "none",
					needsManual: true,
					attentionReason: "value_mismatch",
				},
			],
			[
				"#city",
				{
					fillSource: "none",
					matchTier: null,
					matchConfidence: null,
					needsReview: false,
					reviewStatus: "none",
					needsManual: true,
					attentionReason: "needs_manual",
				},
			],
		]);

		const enriched = applyFieldMetadata(
			[filledNonMismatch, filledValueMismatch, emptyManual],
			metadataByKey,
		);
		const [locField, emailField, cityField] = enriched;

		// Filled field with prior needs_manual (non-mismatch) clears needsManual and attentionReason
		expect(locField?.needsManual).toBeUndefined();
		expect(locField?.attentionReason).toBeUndefined();
		expect(locField?.needsReview).toBe(false);

		// Filled field with value_mismatch stays flagged
		expect(emailField?.needsManual).toBe(true);
		expect(emailField?.attentionReason).toBe("value_mismatch");

		// Empty control with needs_manual stays flagged
		expect(cityField?.needsManual).toBe(true);
		expect(cityField?.attentionReason).toBe("needs_manual");

		const attention = getAttentionSummary(enriched);
		expect(attention.manualFailureFields.map((f) => f.fieldId)).toEqual(["f-mismatch", "f-empty"]);
		expect(attention.attentionCount).toBe(2);
	});

	test("re-fill with disabled category (skipped source: none) or cleared profile value (unmatched) clears prior needsManual", async () => {
		const env = setupDomGlobals(`
			<form>
				<label for="first_name">First Name</label>
				<input id="first_name" name="first_name" type="text" />
				<div class="select__control">
					<label for="state_cb">State</label>
					<input id="state_cb" name="state" role="combobox" />
				</div>
			</form>
		`);
		let currentProfile = CandidateProfileSchema.parse({
			...BASE_PROFILE,
			personal: {
				...BASE_PROFILE.personal,
				state: "CA",
			},
		});
		const origGetProfile = localStore.getProfile.bind(localStore);
		const origGetDictionary = localStore.getDictionary.bind(localStore);
		const origGetSettings = localStore.getSettings.bind(localStore);
		localStore.getProfile = async () => currentProfile;
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({ entries: [] });
		localStore.getSettings = async () =>
			ExtensionSettingsSchema.parse({ showOverlay: false, autoLogOnFill: false });

		activeCleanup = async () => {
			localStore.getProfile = origGetProfile;
			localStore.getDictionary = origGetDictionary;
			localStore.getSettings = origGetSettings;
			await env.cleanup();
		};

		const { dispatchMessage } = installContentChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		// Run 1: #state_cb fails with needs_manual
		const run1 = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 30,
			frameId: 0,
			overwriteExisting: false,
		});
		expect(
			getAttentionSummary(run1.summary?.fields ?? []).manualFailureFields.map((f) => f.id),
		).toEqual(["state_cb"]);
		expect(getFillCompleteManualFailureLabels(run1)).toEqual(["State"]);

		// Run 2a: Disable contactPersonal category -> status: "skipped", source: "none" clears needsManual
		const run2Disabled = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 30,
			frameId: 0,
			overwriteExisting: true,
			enabledCategories: {
				contactPersonal: false,
				experienceEducation: true,
				documents: true,
				workAuthEeo: true,
				customQa: true,
			},
		});
		expect(run2Disabled.outcomes?.find((o) => o.selector === "#state_cb")?.status).toBe("skipped");
		expect(run2Disabled.outcomes?.find((o) => o.selector === "#state_cb")?.source).toBe("none");
		expect(
			getAttentionSummary(run2Disabled.summary?.fields ?? []).manualFailureFields,
		).toHaveLength(0);
		expect(getFillCompleteManualFailureLabels(run2Disabled)).toEqual([]);

		// Re-trigger needs_manual on run 2b
		const run2Fail = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 30,
			frameId: 0,
			overwriteExisting: false,
		});
		expect(
			getAttentionSummary(run2Fail.summary?.fields ?? []).manualFailureFields.map((f) => f.id),
		).toEqual(["state_cb"]);

		// Run 3: Clear profile state -> status: "unmatched" clears needsManual
		currentProfile = CandidateProfileSchema.parse({
			...BASE_PROFILE,
			personal: {
				...BASE_PROFILE.personal,
				state: "",
			},
		});
		const run3Unmatched = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 30,
			frameId: 0,
			overwriteExisting: false,
		});
		expect(run3Unmatched.outcomes?.find((o) => o.selector === "#state_cb")?.status).toBe(
			"unmatched",
		);
		expect(
			getAttentionSummary(run3Unmatched.summary?.fields ?? []).manualFailureFields,
		).toHaveLength(0);
		expect(getFillCompleteManualFailureLabels(run3Unmatched)).toEqual([]);
	});

	test("re-fill skipping already-filled fields (source: manual) preserves value_mismatch and pending needsReview until resolved", async () => {
		const env = setupDomGlobals(`
			<form>
				<label for="email">Email *</label>
				<input id="email" name="email" type="email" required />
				<label for="short_bio">Short Bio</label>
				<textarea id="short_bio" name="short_bio" maxlength="10"></textarea>
			</form>
		`);
		const now = new Date().toISOString();
		const dictEntry = DictionaryEntrySchema.parse({
			id: "bio-entry-skip",
			questionLabel: "Short Bio",
			normalizedLabel: "short bio",
			answerValue: "A bio longer than ten characters",
			fieldType: "textarea",
			createdAt: now,
			updatedAt: now,
		});
		const restoreStore = patchLocalStore({
			dictionary: [dictEntry],
			autoLogOnFill: false,
		});
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		const emailEl = env.doc.getElementById("email") as HTMLInputElement;
		let revertActive = true;
		emailEl.addEventListener("blur", () => {
			if (revertActive && emailEl.value === "ada@example.com") {
				emailEl.value = "reverted@default.org";
			}
		});

		const { dispatchMessage } = installContentChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		// Run 1: #email fails with value_mismatch (still non-empty), #short_bio fills with needsReview (truncated)
		const run1 = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 31,
			frameId: 0,
			overwriteExisting: false,
		});
		const attention1 = getAttentionSummary(run1.summary?.fields ?? []);
		expect(attention1.manualFailureFields.map((f) => f.id)).toEqual(["email"]);
		expect(attention1.manualFailureFields[0]?.attentionReason).toBe("value_mismatch");
		expect(attention1.uncertainFields.map((f) => f.id)).toEqual(["short_bio"]);

		// Run 2 with overwriteExisting: false -> both #email and #short_bio emit skipped (source: manual)
		revertActive = false;
		const run2 = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 31,
			frameId: 0,
			overwriteExisting: false,
		});
		expect(run2.outcomes?.find((o) => o.selector === "#email")).toMatchObject({
			status: "skipped",
			source: "manual",
		});
		expect(run2.outcomes?.find((o) => o.selector === "#short_bio")).toMatchObject({
			status: "skipped",
			source: "manual",
		});

		const attention2 = getAttentionSummary(run2.summary?.fields ?? []);
		// Reverted value_mismatch stays flagged on skipped non-overwriting fill
		expect(attention2.manualFailureFields.map((f) => f.id)).toEqual(["email"]);
		expect(attention2.manualFailureFields[0]?.attentionReason).toBe("value_mismatch");
		expect(emailEl.value).toBe("reverted@default.org");
		// Legitimate pending needsReview preserved on skipped filled field
		expect(attention2.uncertainFields.map((f) => f.id)).toEqual(["short_bio"]);
		expect(attention2.attentionCount).toBe(2);

		// Run 3 with overwriteExisting: true -> successful fill replaces value_mismatch and clears manualFailureFields
		const run3 = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 31,
			frameId: 0,
			overwriteExisting: true,
		});
		expect(run3.outcomes?.find((o) => o.selector === "#email")).toMatchObject({
			status: "filled",
		});
		expect(emailEl.value).toBe("ada@example.com");
		const attention3 = getAttentionSummary(run3.summary?.fields ?? []);
		expect(attention3.manualFailureFields).toHaveLength(0);
		expect(attention3.uncertainFields.map((f) => f.id)).toEqual(["short_bio"]);
		expect(attention3.attentionCount).toBe(1);
	});

	test("re-fill skipping already-filled field (source: manual) still clears non-value_mismatch needsManual", async () => {
		const env = setupDomGlobals(`
			<form>
				<label for="state_select">State</label>
				<select id="state_select" name="state">
					<option value="">Select state</option>
					<option value="TX">Texas</option>
				</select>
			</form>
		`);
		const profileWithState = CandidateProfileSchema.parse({
			...BASE_PROFILE,
			personal: {
				...BASE_PROFILE.personal,
				state: "CA",
			},
		});
		const restoreStore = patchLocalStore({
			profile: profileWithState,
			autoLogOnFill: false,
		});
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		const { dispatchMessage } = installContentChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		// Run 1: #state_select fails with non-value_mismatch needs_manual (profile state "CA" not in options)
		const run1 = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 34,
			frameId: 0,
			overwriteExisting: false,
		});
		const attention1 = getAttentionSummary(run1.summary?.fields ?? []);
		expect(attention1.manualFailureFields.map((f) => f.id)).toEqual(["state_select"]);
		expect(attention1.manualFailureFields[0]?.attentionReason).not.toBe("value_mismatch");

		// Field becomes populated without a trusted edit event, then Run 2 skips it as source: "manual"
		const stateSelect = env.doc.getElementById("state_select") as HTMLSelectElement;
		stateSelect.value = "TX";
		const run2 = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 34,
			frameId: 0,
			overwriteExisting: false,
		});
		expect(run2.outcomes?.find((o) => o.selector === "#state_select")).toMatchObject({
			status: "skipped",
			source: "manual",
		});
		const attention2 = getAttentionSummary(run2.summary?.fields ?? []);
		expect(attention2.manualFailureFields).toHaveLength(0);
		expect(attention2.attentionCount).toBe(0);

		// Clearing the select back to empty confirms fieldMetadataByKey deleted the stale needsManual entry
		stateSelect.value = "";
		const postScan = await dispatchMessage<ScanResultMessage>({
			type: "SCAN_FRAME",
			tabId: 34,
			frameId: 0,
		});
		const stateField = postScan.summary.fields.find((f) => f.id === "state_select");
		expect(stateField?.needsManual).toBeUndefined();
		expect(getAttentionSummary(postScan.summary.fields).manualFailureFields).toHaveLength(0);
	});

	test("genuine user edit still clears preserved value_mismatch after a skipped non-overwriting fill", async () => {
		const env = setupDomGlobals(`
			<form>
				<label for="email">Email *</label>
				<input id="email" name="email" type="email" required />
			</form>
		`);
		const restoreStore = patchLocalStore({ autoLogOnFill: false });
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		const emailEl = env.doc.getElementById("email") as HTMLInputElement;
		let revertActive = true;
		emailEl.addEventListener("blur", () => {
			if (revertActive && emailEl.value === "ada@example.com") {
				emailEl.value = "reverted@placeholder.org";
			}
		});

		const { sentMessages, dispatchMessage } = installContentChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		// Run 1 triggers value_mismatch
		const run1 = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 35,
			frameId: 0,
			overwriteExisting: false,
		});
		expect(getAttentionSummary(run1.summary?.fields ?? []).attentionCount).toBe(1);

		// Run 2 skips populated #email (overwriteExisting: false) and preserves value_mismatch
		revertActive = false;
		const run2 = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 35,
			frameId: 0,
			overwriteExisting: false,
		});
		const attention2 = getAttentionSummary(run2.summary?.fields ?? []);
		expect(attention2.manualFailureFields.map((f) => f.id)).toEqual(["email"]);
		expect(attention2.manualFailureFields[0]?.attentionReason).toBe("value_mismatch");
		expect(attention2.attentionCount).toBe(1);

		// Genuine user edit clears value_mismatch via pushScanToSidePanel
		emailEl.value = "ada.lovelace@real.org";
		const inputEvent = new env.win.Event("input", { bubbles: true });
		Object.defineProperty(inputEvent, "isTrusted", { value: true });
		emailEl.dispatchEvent(inputEvent as unknown as Event);

		await new Promise((r) => setTimeout(r, 520));

		const scanMessages = sentMessages.filter(
			(m) => (m as { type?: string }).type === "SCAN_RESULT",
		) as ScanResultMessage[];
		const latestScan = scanMessages[scanMessages.length - 1];
		expect(latestScan).toBeDefined();
		const emailAfterEdit = latestScan?.summary.fields.find((f) => f.id === "email");
		expect(emailAfterEdit?.needsManual).toBeUndefined();
		expect(emailAfterEdit?.attentionReason).toBeUndefined();
		expect(getAttentionSummary(latestScan?.summary.fields ?? []).attentionCount).toBe(0);
	});

	test("re-fill skipping same already-attached resume (source: resume) clears prior needsManual", async () => {
		const env = setupDomGlobals(`
			<form>
				<div class="resume-section">
					<label for="resume_input">Resume *</label>
					<input id="resume_input" name="resume" type="file" required />
				</div>
			</form>
		`);
		const profileWithResume = CandidateProfileSchema.parse({
			...BASE_PROFILE,
			activeVariantId: "v-1",
			variants: [
				{
					id: "v-1",
					name: "Main Resume",
					fileName: "Ada_Resume.pdf",
					blobKey: "blob-1",
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:00:00Z",
				},
			],
		});
		const restoreStore = patchLocalStore({
			profile: profileWithResume,
			autoLogOnFill: false,
		});
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		let failResumeAttach = true;
		const { dispatchMessage } = installContentChromeMock((msg) => {
			if ((msg as { type?: string }).type === "GET_RESUME_FILE") {
				return {
					type: "RESUME_FILE_RESPONSE",
					found: true,
					fileName: "Ada_Resume.pdf",
					mimeType: "application/pdf",
					base64Chunks: failResumeAttach ? [""] : [btoa("%PDF-1.4 resume")],
				};
			}
			return { ok: true };
		});
		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		// Run 1: Empty base64 payload makes attachPdfFromBase64 return false -> needs_manual
		const run1 = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 32,
			frameId: 0,
			overwriteExisting: false,
		});
		failResumeAttach = false;
		expect(
			getAttentionSummary(run1.summary?.fields ?? []).manualFailureFields.map((f) => f.id),
		).toEqual(["resume_input"]);

		// Simulate file now present on the input (same filename)
		const fileInput = env.doc.getElementById("resume_input") as HTMLInputElement;
		const dt = new env.win.DataTransfer();
		dt.items.add(new env.win.File(["%PDF-1.4"], "Ada_Resume.pdf", { type: "application/pdf" }));
		Object.defineProperty(fileInput, "files", { value: dt.files, configurable: true });

		// Run 2: replaceOrAttachFile returns "already_same" -> status: "skipped", source: "resume"
		const run2 = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 32,
			frameId: 0,
			overwriteExisting: false,
		});
		expect(run2.outcomes?.find((o) => o.selector === "#resume_input")).toMatchObject({
			status: "skipped",
			source: "resume",
		});
		expect(getAttentionSummary(run2.summary?.fields ?? []).manualFailureFields).toHaveLength(0);
		expect(getAttentionSummary(run2.summary?.fields ?? []).attentionCount).toBe(0);
	});

	test("same-URL SPA step transition clears prior step metadata even when Step 2 reuses selectors and field IDs", async () => {
		const env = setupDomGlobals(`
			<div id="wizard">
				<h2>Step 1: Contact</h2>
				<form>
					<label for="shared_field">Email *</label>
					<input id="shared_field" name="email" type="email" required />
				</form>
			</div>
		`);
		const restoreStore = patchLocalStore({ autoLogOnFill: false });
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		const step1Input = env.doc.getElementById("shared_field") as HTMLInputElement;
		step1Input.addEventListener("blur", () => {
			if (step1Input.value === "ada@example.com") {
				step1Input.value = "reverted@placeholder.org";
			}
		});

		const { dispatchMessage } = installContentChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		// Step 1 fill fails with value_mismatch on #shared_field
		const step1Fill = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 33,
			frameId: 0,
			overwriteExisting: false,
		});
		expect(
			getAttentionSummary(step1Fill.summary?.fields ?? []).manualFailureFields.map(
				(f) => f.selector,
			),
		).toEqual(["#shared_field"]);

		// Transition to Step 2 on same URL reusing #shared_field (already filled with a Step 2 value)
		const wizard = env.doc.getElementById("wizard") as HTMLElement;
		wizard.innerHTML = `
			<h2>Step 2: Experience</h2>
			<form>
				<label for="shared_field">Portfolio URL</label>
				<input id="shared_field" name="portfolio" type="url" value="https://ada.dev" />
			</form>
		`;

		// Wait past mutationWatcher debounce (250ms) so step change clears fieldMetadataByKey
		await new Promise((r) => setTimeout(r, 350));

		const step2Scan = await dispatchMessage<ScanResultMessage>({
			type: "SCAN_FRAME",
			tabId: 33,
			frameId: 0,
		});
		const step2Field = step2Scan.summary.fields.find((f) => f.selector === "#shared_field");
		expect(step2Field?.needsManual).toBeUndefined();
		expect(step2Field?.needsReview).toBe(false);
		expect(getAttentionSummary(step2Scan.summary.fields).attentionCount).toBe(0);
	});

	test("URL-changing SPA step transition during active stepContinuation clears prior step metadata", async () => {
		const env = setupDomGlobals(
			`
			<div id="wizard">
				<h2>Step 1</h2>
				<form>
					<label for="shared_field">Email *</label>
					<input id="shared_field" name="email" type="email" required />
				</form>
			</div>
		`,
			"https://jobs.ashbyhq.com/acme/role-123/application/step-1",
		);
		const restoreStore = patchLocalStore({ autoLogOnFill: false });
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		const step1Input = env.doc.getElementById("shared_field") as HTMLInputElement;
		step1Input.addEventListener("blur", () => {
			if (step1Input.value === "ada@example.com") {
				step1Input.value = "reverted@placeholder.org";
			}
		});

		const { dispatchMessage } = installContentChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		// Step 1 fill activates stepContinuation and records needsManual on #shared_field
		const step1Fill = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 34,
			frameId: 0,
			overwriteExisting: false,
		});
		expect(
			getAttentionSummary(step1Fill.summary?.fields ?? []).manualFailureFields.map(
				(f) => f.selector,
			),
		).toEqual(["#shared_field"]);

		// Update DOM to Step 2 reusing the exact same selector #shared_field (without waiting for mutationWatcher)
		const wizard = env.doc.getElementById("wizard") as HTMLElement;
		wizard.innerHTML = `
			<h2>Step 1</h2>
			<form>
				<label for="shared_field">Email *</label>
				<input id="shared_field" name="email" type="email" value="step2@example.com" required />
			</form>
		`;

		// ROUTE_CHANGED fires with same-application step URL while stepContinuation is active -> returns reset: false, preserves canUndo, and clears fieldMetadataByKey
		const routeRes = await dispatchMessage<{ ok: boolean; reset: boolean }>({
			type: "ROUTE_CHANGED",
			tabId: 34,
			url: "https://jobs.ashbyhq.com/acme/role-123/application/step-2",
		});
		expect(routeRes).toEqual({ ok: true, reset: false });

		const step2Scan = await dispatchMessage<ScanResultMessage>({
			type: "SCAN_FRAME",
			tabId: 34,
			frameId: 0,
		});
		const step2Field = step2Scan.summary.fields.find((f) => f.selector === "#shared_field");
		expect(step2Field?.needsManual).toBeUndefined();
		expect(step2Field?.needsReview).toBe(false);
		expect(getAttentionSummary(step2Scan.summary.fields).attentionCount).toBe(0);

		// Cross-job ROUTE_CHANGED during active stepContinuation pauses continuation and resets route state
		const crossJobRes = await dispatchMessage<{ ok: boolean; reset: boolean }>({
			type: "ROUTE_CHANGED",
			tabId: 34,
			url: "https://jobs.ashbyhq.com/acme/role-999/application/step-1",
		});
		expect(crossJobRes).toEqual({ ok: true, reset: true });
		const crossJobScan = await dispatchMessage<ScanResultMessage>({
			type: "SCAN_FRAME",
			tabId: 34,
			frameId: 0,
		});
		expect(crossJobScan.canUndo).toBe(false);
		expect(crossJobScan.undoableFieldCount).toBe(0);
	});

	test("enrichScanSummary prunes unmounted keys so remounted controls do not inherit stale metadata", async () => {
		const env = setupDomGlobals(`
			<form id="f">
				<label for="first_name">First Name</label>
				<input id="first_name" name="first_name" type="text" />
				<div id="dynamic_wrap">
					<label for="email">Email *</label>
					<input id="email" name="email" type="email" required />
				</div>
			</form>
		`);
		const restoreStore = patchLocalStore({ autoLogOnFill: false });
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		const emailEl = env.doc.getElementById("email") as HTMLInputElement;
		emailEl.addEventListener("blur", () => {
			if (emailEl.value === "ada@example.com") {
				emailEl.value = "reverted@placeholder.org";
			}
		});

		const { dispatchMessage } = installContentChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		const run1 = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 35,
			frameId: 0,
			overwriteExisting: false,
		});
		expect(
			getAttentionSummary(run1.summary?.fields ?? []).manualFailureFields.map((f) => f.id),
		).toEqual(["email"]);

		// Unmount #email and run SCAN_FRAME -> enrichScanSummary prunes #email from fieldMetadataByKey
		const wrap = env.doc.getElementById("dynamic_wrap") as HTMLElement;
		wrap.innerHTML = "";
		const midScan = await dispatchMessage<ScanResultMessage>({
			type: "SCAN_FRAME",
			tabId: 35,
			frameId: 0,
		});
		expect(midScan.summary.fields.find((f) => f.id === "email")).toBeUndefined();

		// Remount a fresh #email control with a value -> must not inherit stale value_mismatch metadata
		wrap.innerHTML = `
			<label for="email">Email *</label>
			<input id="email" name="email" type="email" value="fresh@example.com" required />
		`;
		const finalScan = await dispatchMessage<ScanResultMessage>({
			type: "SCAN_FRAME",
			tabId: 35,
			frameId: 0,
		});
		const remountedEmail = finalScan.summary.fields.find((f) => f.id === "email");
		expect(remountedEmail?.needsManual).toBeUndefined();
		expect(getAttentionSummary(finalScan.summary.fields).attentionCount).toBe(0);
	});
});

describe("category-skipped field flag (skippedByCategory)", () => {
	test("isMissingRequiredField excludes skippedByCategory fields while preserving needsManual and needsReview exclusivity", () => {
		const skippedRequired = DetectedFieldSchema.parse({
			fieldId: "f-resume",
			label: "Resume",
			kind: "file",
			required: true,
			filled: false,
			skippedByCategory: true,
		});
		const unskippedRequired = DetectedFieldSchema.parse({
			fieldId: "f-email",
			label: "Email",
			kind: "email",
			required: true,
			filled: false,
		});
		const enabledManualFailure = DetectedFieldSchema.parse({
			fieldId: "f-loc",
			label: "Location",
			kind: "combobox",
			required: true,
			filled: false,
			needsManual: true,
			attentionReason: "needs_manual",
		});
		const enabledUncertain = DetectedFieldSchema.parse({
			fieldId: "f-why",
			label: "Why us",
			kind: "textarea",
			required: true,
			filled: true,
			fillSource: "dictionary",
			matchTier: "keyword",
			needsReview: true,
			reviewStatus: "pending",
		});

		expect(isMissingRequiredField(skippedRequired)).toBe(false);
		expect(isMissingRequiredField(unskippedRequired)).toBe(true);

		const summary = getAttentionSummary([
			skippedRequired,
			unskippedRequired,
			enabledManualFailure,
			enabledUncertain,
		]);
		expect(summary.missingRequiredFields.map((f) => f.fieldId)).toEqual(["f-email"]);
		expect(summary.manualFailureFields.map((f) => f.fieldId)).toEqual(["f-loc"]);
		expect(summary.uncertainFields.map((f) => f.fieldId)).toEqual(["f-why"]);
		expect(summary.attentionCount).toBe(3);
	});

	test("applyFieldMetadata preserves skippedByCategory on unfilled fields and clears it when filled or needsManual", () => {
		const metadataByKey = new Map<string, FieldReviewMetadata>([
			[
				"#resume",
				{
					fillSource: "none",
					matchTier: null,
					matchConfidence: null,
					needsReview: false,
					reviewStatus: "none",
					skippedByCategory: true,
				},
			],
			[
				"#gender",
				{
					fillSource: "none",
					matchTier: null,
					matchConfidence: null,
					needsReview: false,
					reviewStatus: "none",
					skippedByCategory: true,
				},
			],
			[
				"#work_auth",
				{
					fillSource: "none",
					matchTier: null,
					matchConfidence: null,
					needsReview: false,
					reviewStatus: "none",
					needsManual: true,
					attentionReason: "needs_manual",
					skippedByCategory: true,
				},
			],
		]);

		const unfilledSkipped = DetectedFieldSchema.parse({
			fieldId: "f-resume",
			selector: "#resume",
			kind: "file",
			required: true,
			filled: false,
		});
		const nowFilledSkipped = DetectedFieldSchema.parse({
			fieldId: "f-gender",
			selector: "#gender",
			kind: "select",
			required: true,
			filled: true,
			currentValue: "Female",
			skippedByCategory: true,
		});
		const manualOverride = DetectedFieldSchema.parse({
			fieldId: "f-auth",
			selector: "#work_auth",
			kind: "select",
			required: true,
			filled: false,
			skippedByCategory: true,
		});

		const enriched = applyFieldMetadata(
			[unfilledSkipped, nowFilledSkipped, manualOverride],
			metadataByKey,
		);
		const [resumeField, genderField, authField] = enriched;

		expect(resumeField?.skippedByCategory).toBe(true);
		expect(isMissingRequiredField(resumeField as DetectedField)).toBe(false);

		expect(genderField?.skippedByCategory).toBeUndefined();
		expect(authField?.skippedByCategory).toBeUndefined();
		expect(authField?.needsManual).toBe(true);

		const attention = getAttentionSummary(enriched);
		expect(attention.missingRequiredFields).toHaveLength(0);
		expect(attention.manualFailureFields.map((f) => f.fieldId)).toEqual(["f-auth"]);
		expect(attention.attentionCount).toBe(1);
	});

	test("fillForm with documents and workAuthEeo disabled stamps skippedByCategory on postScan.fields and yields zero attention", async () => {
		const env = setupDomGlobals(`
			<form>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />
				<label for="email">Email *</label>
				<input id="email" name="email" type="email" required />
				<label for="resume">Resume *</label>
				<input id="resume" name="resume" type="file" required />
				<label for="gender">Gender *</label>
				<select id="gender" name="gender" required>
					<option value="">Select...</option>
					<option value="Female">Female</option>
					<option value="Male">Male</option>
				</select>
			</form>
		`);
		activeCleanup = env.cleanup;

		const result = await fillForm(env.doc, "https://boards.greenhouse.io/acme/jobs/101", {
			profile: BASE_PROFILE,
			dictionary: [],
			enabledCategories: {
				contactPersonal: true,
				experienceEducation: true,
				documents: false,
				workAuthEeo: false,
				customQa: true,
			},
		});

		expect(result.completionStatus).toBe("complete");
		expect(result.missingFields).toHaveLength(0);
		expect(result.postScan).toBeDefined();

		const postFields = result.postScan?.fields ?? [];
		expect(postFields.find((f) => f.id === "resume")?.skippedByCategory).toBe(true);
		expect(postFields.find((f) => f.id === "gender")?.skippedByCategory).toBe(true);
		expect(postFields.find((f) => f.id === "first_name")?.skippedByCategory).toBeUndefined();
		expect(postFields.find((f) => f.id === "email")?.skippedByCategory).toBeUndefined();

		const attention = getAttentionSummary(postFields);
		expect(attention.missingRequiredFields).toHaveLength(0);
		expect(attention.attentionCount).toBe(0);
	});

	test("content script preserves skippedByCategory across rescans, excludes manual skips, and clears on undo, manual edit, and re-enabled fill", async () => {
		const env = setupDomGlobals(`
			<form>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />
				<label for="email">Email *</label>
				<input id="email" name="email" type="email" value="prefilled@example.com" required />
				<label for="resume">Resume *</label>
				<input id="resume" name="resume" type="file" required />
				<label for="gender">Gender *</label>
				<select id="gender" name="gender" required>
					<option value="">Select...</option>
					<option value="Female">Female</option>
					<option value="Male">Male</option>
				</select>
			</form>
		`);
		const profileWithoutEeo = CandidateProfileSchema.parse({
			...BASE_PROFILE,
			eeo: {
				gender: "",
				raceEthnicity: "",
				veteranStatus: "",
				disabilityStatus: "",
			},
		});
		const restoreStore = patchLocalStore({
			profile: profileWithoutEeo,
			autoLogOnFill: false,
		});
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		const { dispatchMessage } = installContentChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		// 1. Fill with documents and workAuthEeo disabled
		const run1 = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 40,
			frameId: 0,
			overwriteExisting: false,
			enabledCategories: {
				contactPersonal: true,
				experienceEducation: true,
				documents: false,
				workAuthEeo: false,
				customQa: true,
			},
		});

		expect(run1.completionStatus).toBe("complete");
		expect(run1.missingFields).toHaveLength(0);
		expect(run1.outcomes?.find((o) => o.selector === "#email")?.status).toBe("skipped");
		expect(run1.outcomes?.find((o) => o.selector === "#email")?.source).toBe("manual");
		expect(run1.summary?.fields.find((f) => f.id === "email")?.skippedByCategory).toBeUndefined();
		expect(run1.summary?.fields.find((f) => f.id === "resume")?.skippedByCategory).toBe(true);
		expect(run1.summary?.fields.find((f) => f.id === "gender")?.skippedByCategory).toBe(true);
		expect(getAttentionSummary(run1.summary?.fields ?? []).attentionCount).toBe(0);

		// 2. Subsequent DOM rescan (SCAN_FRAME) preserves skippedByCategory and zero attention
		const rescan = await dispatchMessage<ScanResultMessage>({
			type: "SCAN_FRAME",
			tabId: 40,
			frameId: 0,
		});
		expect(rescan.summary.fields.find((f) => f.id === "resume")?.skippedByCategory).toBe(true);
		expect(rescan.summary.fields.find((f) => f.id === "gender")?.skippedByCategory).toBe(true);
		expect(getAttentionSummary(rescan.summary.fields).attentionCount).toBe(0);

		// 3. Undo clears skippedByCategory and restores missing required detection
		const undoRes = await dispatchMessage<{ ok: boolean; summary?: FrameScanSummary }>({
			type: "UNDO_LAST_FILL",
			tabId: 40,
			frameId: 0,
		});
		expect(undoRes.ok).toBe(true);
		const afterUndoFields = undoRes.summary?.fields ?? [];
		expect(afterUndoFields.find((f) => f.id === "resume")?.skippedByCategory).toBeUndefined();
		expect(afterUndoFields.find((f) => f.id === "gender")?.skippedByCategory).toBeUndefined();
		expect(
			getAttentionSummary(afterUndoFields)
				.missingRequiredFields.map((f) => f.id)
				.sort(),
		).toEqual(["first_name", "gender", "resume"]);

		// 4. Re-run with disabled categories, then re-run with categories re-enabled
		const run2Disabled = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 40,
			frameId: 0,
			overwriteExisting: false,
			enabledCategories: {
				contactPersonal: true,
				experienceEducation: true,
				documents: false,
				workAuthEeo: false,
				customQa: true,
			},
		});
		expect(getAttentionSummary(run2Disabled.summary?.fields ?? []).attentionCount).toBe(0);

		const run3Reenabled = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 40,
			frameId: 0,
			overwriteExisting: false,
			enabledCategories: {
				contactPersonal: true,
				experienceEducation: true,
				documents: true,
				workAuthEeo: true,
				customQa: true,
			},
		});
		const run3Fields = run3Reenabled.summary?.fields ?? [];
		expect(run3Fields.find((f) => f.id === "resume")?.skippedByCategory).toBeUndefined();
		expect(run3Fields.find((f) => f.id === "gender")?.skippedByCategory).toBeUndefined();
		expect(
			getAttentionSummary(run3Fields)
				.missingRequiredFields.map((f) => f.id)
				.sort(),
		).toEqual(["gender", "resume"]);
	});
});

describe("DOM-bound field metadata identity and mutation resilience", () => {
	test("isFieldMetadataIdentityMatch and applyFieldMetadata validate element connection, live reference, and boundIdentity", () => {
		const env = setupDomGlobals(`
			<form>
				<label for="f1">Email *</label>
				<input id="f1" name="email" type="email" value="ada@example.com" />
				<input id="f2" name="email" type="email" value="other@example.com" />
			</form>
		`);
		activeCleanup = () => env.cleanup();

		const el1 = env.doc.getElementById("f1") as HTMLInputElement;
		const el2 = env.doc.getElementById("f2") as HTMLInputElement;
		const field = DetectedFieldSchema.parse({
			fieldId: "field-1",
			name: "email",
			id: "f1",
			label: "Email *",
			normalizedLabel: "email",
			kind: "email",
			selector: "#f1",
			filled: true,
			currentValue: "ada@example.com",
		});
		const meta: FieldReviewMetadata = {
			fillSource: "ai",
			matchTier: null,
			matchConfidence: null,
			needsReview: true,
			reviewStatus: "pending",
			elementRef: new WeakRef(el1),
			boundIdentity: { name: "email", label: "Email *", kind: "email" },
		};

		// Exact connected element + matching identity -> valid
		expect(isFieldMetadataIdentityMatch(meta, field, el1)).toBe(true);
		// Different live element at selector -> invalid
		expect(isFieldMetadataIdentityMatch(meta, field, el2)).toBe(false);
		expect(isFieldMetadataIdentityMatch(meta, field, null)).toBe(false);
		// Changed name, label, or kind -> invalid
		expect(isFieldMetadataIdentityMatch(meta, { ...field, name: "portfolio" }, el1)).toBe(false);
		expect(isFieldMetadataIdentityMatch(meta, { ...field, label: "Portfolio URL" }, el1)).toBe(
			false,
		);
		expect(isFieldMetadataIdentityMatch(meta, { ...field, kind: "url" }, el1)).toBe(false);

		// applyFieldMetadata applies when connected + matching
		const metaMap = new Map<string, FieldReviewMetadata>([["#f1", meta]]);
		expect(applyFieldMetadata([field], metaMap)[0]?.needsReview).toBe(true);
		// applyFieldMetadata drops when boundIdentity mismatches
		expect(applyFieldMetadata([{ ...field, label: "Other" }], metaMap)[0]?.needsReview).toBe(false);
		// applyFieldMetadata drops when bound element disconnects
		el1.remove();
		expect(isFieldMetadataIdentityMatch(meta, field)).toBe(false);
		expect(applyFieldMetadata([field], metaMap)[0]?.needsReview).toBe(false);
	});

	test("mounting an optional conditional control or toggling disabled after FILL_FRAME preserves untouched needsManual and needsReview flags", async () => {
		const env = setupDomGlobals(`
			<form id="app_form">
				<label for="email">Email *</label>
				<input id="email" name="email" type="email" required />
				<label for="short_name">First Name</label>
				<input id="short_name" name="first_name" type="text" maxlength="2" />
				<label for="toggle_me">Optional Toggle</label>
				<input id="toggle_me" name="toggle_me" type="text" />
			</form>
		`);
		const restoreStore = patchLocalStore({ autoLogOnFill: false });
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		const emailEl = env.doc.getElementById("email") as HTMLInputElement;
		emailEl.addEventListener("blur", () => {
			if (emailEl.value === "ada@example.com") {
				emailEl.value = "reverted@placeholder.org";
			}
		});

		const { sentMessages, dispatchMessage } = installContentChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		const fillRes = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 41,
			frameId: 0,
			overwriteExisting: false,
		});
		const initialAttention = getAttentionSummary(fillRes.summary?.fields ?? []);
		expect(initialAttention.manualFailureFields.map((f) => f.id)).toEqual(["email"]);
		expect(initialAttention.uncertainFields.map((f) => f.id)).toEqual(["short_name"]);
		expect(initialAttention.attentionCount).toBe(2);

		// Mount an optional conditional control and toggle disabled on an unrelated field
		const form = env.doc.getElementById("app_form") as HTMLFormElement;
		const conditionalWrap = env.doc.createElement("div");
		conditionalWrap.innerHTML = `
			<label for="conditional_details">Additional Details</label>
			<input id="conditional_details" name="conditional_details" type="text" />
		`;
		form.appendChild(conditionalWrap);
		const toggleEl = env.doc.getElementById("toggle_me") as HTMLInputElement;
		toggleEl.setAttribute("disabled", "true");

		// Wait past mutationWatcher debounce (250ms) + scan push debounce (450ms)
		await new Promise((r) => setTimeout(r, 800));

		const scanAfterMutation = await dispatchMessage<ScanResultMessage>({
			type: "SCAN_FRAME",
			tabId: 41,
			frameId: 0,
		});
		const afterAttention = getAttentionSummary(scanAfterMutation.summary.fields);
		expect(afterAttention.manualFailureFields.map((f) => f.id)).toEqual(["email"]);
		expect(afterAttention.uncertainFields.map((f) => f.id)).toEqual(["short_name"]);
		expect(afterAttention.attentionCount).toBe(2);

		const pushedScans = sentMessages.filter(
			(m) => (m as { type?: string }).type === "SCAN_RESULT",
		) as ScanResultMessage[];
		const latestPushed = pushedScans[pushedScans.length - 1];
		expect(latestPushed).toBeDefined();
		expect(getAttentionSummary(latestPushed?.summary.fields ?? []).attentionCount).toBe(2);
	});

	test("mounting an unvisited field during fillForm preserves flagged metadata while stepContinuation fills the new field", async () => {
		const env = setupDomGlobals(`
			<form id="dynamic_form">
				<label for="email">Email *</label>
				<input id="email" name="email" type="email" required />
				<label for="first_name">First Name</label>
				<input id="first_name" name="first_name" type="text" maxlength="2" />
				<label for="last_name">Last Name</label>
				<input id="last_name" name="last_name" type="text" />
			</form>
		`);
		const restoreStore = patchLocalStore({ autoLogOnFill: false });
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		const emailEl = env.doc.getElementById("email") as HTMLInputElement;
		emailEl.addEventListener("blur", () => {
			if (emailEl.value === "ada@example.com") {
				emailEl.value = "reverted@placeholder.org";
			}
		});

		// Filling #last_name mounts an unvisited #phone control mid-fill
		let mountedFollowUp = false;
		const lastNameEl = env.doc.getElementById("last_name") as HTMLInputElement;
		lastNameEl.addEventListener("change", () => {
			if (mountedFollowUp) return;
			mountedFollowUp = true;
			const form = env.doc.getElementById("dynamic_form") as HTMLFormElement;
			const wrap = env.doc.createElement("div");
			wrap.innerHTML = `
				<label for="phone">Phone</label>
				<input id="phone" name="phone" type="tel" />
			`;
			form.appendChild(wrap);
		});

		const { dispatchMessage } = installContentChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		const run1 = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 42,
			frameId: 0,
			overwriteExisting: false,
		});
		expect(getAttentionSummary(run1.summary?.fields ?? []).attentionCount).toBe(2);

		// Allow stepContinuation triggered by flushPending() to fill the newly mounted #phone field
		await new Promise((r) => setTimeout(r, 600));

		const phoneEl = env.doc.getElementById("phone") as HTMLInputElement | null;
		expect(phoneEl?.value).toBe("555-0100");

		const postScan = await dispatchMessage<ScanResultMessage>({
			type: "SCAN_FRAME",
			tabId: 42,
			frameId: 0,
		});
		const postAttention = getAttentionSummary(postScan.summary.fields);
		expect(postAttention.manualFailureFields.map((f) => f.id)).toEqual(["email"]);
		expect(postAttention.uncertainFields.map((f) => f.id)).toEqual(["first_name"]);
		expect(postAttention.attentionCount).toBe(2);
	});

	test("mounting an unrelated control after pre-fill AI draft (FILL_SINGLE_FIELD) preserves needsReview state", async () => {
		const env = setupDomGlobals(`
			<form id="essay_form">
				<label for="why_us">Why do you want to work here?</label>
				<textarea id="why_us" name="why_us"></textarea>
			</form>
		`);
		const restoreStore = patchLocalStore({ autoLogOnFill: false });
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		const { dispatchMessage } = installContentChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		// Draft an AI answer BEFORE any Fill Page runs
		const draftRes = await dispatchMessage<{ ok: boolean }>({
			type: "FILL_SINGLE_FIELD",
			selector: "#why_us",
			value: "Excited about PipoApply's mission.",
			fillSource: "ai",
			needsReview: true,
		});
		expect(draftRes.ok).toBe(true);

		// Mount an unrelated control on the page
		const form = env.doc.getElementById("essay_form") as HTMLFormElement;
		const extra = env.doc.createElement("div");
		extra.innerHTML = `
			<label for="referral_note">Referral Note</label>
			<input id="referral_note" name="referral_note" type="text" />
		`;
		form.appendChild(extra);

		// Wait past mutationWatcher debounce (250ms) + scan push debounce (450ms)
		await new Promise((r) => setTimeout(r, 800));

		const scanAfter = await dispatchMessage<ScanResultMessage>({
			type: "SCAN_FRAME",
			tabId: 43,
			frameId: 0,
		});
		const whyField = scanAfter.summary.fields.find((f) => f.id === "why_us");
		expect(whyField?.fillSource).toBe("ai");
		expect(whyField?.needsReview).toBe(true);
		expect(getAttentionSummary(scanAfter.summary.fields).attentionCount).toBe(1);
	});

	test("reusing the exact same DOM node while changing name, label, or kind invalidates stale metadata", async () => {
		const runMutationCase = async (
			mutateInPlace: (doc: Document, input: HTMLInputElement) => void,
		) => {
			const env = setupDomGlobals(`
				<form>
					<label id="shared_label" for="shared_field">Email *</label>
					<input id="shared_field" name="email" type="email" required />
				</form>
			`);
			const restoreStore = patchLocalStore({ autoLogOnFill: false });
			try {
				const input = env.doc.getElementById("shared_field") as HTMLInputElement;
				input.addEventListener("blur", () => {
					if (input.value === "ada@example.com") {
						input.value = "reverted@placeholder.org";
					}
				});

				const { dispatchMessage } = installContentChromeMock();
				const { initContentScript } = await import("../../src/entrypoints/content");
				initContentScript();

				const step1 = await dispatchMessage<FillCompleteMessage>({
					type: "FILL_FRAME",
					tabId: 44,
					frameId: 0,
					overwriteExisting: false,
				});
				expect(getAttentionSummary(step1.summary?.fields ?? []).attentionCount).toBe(1);

				// Mutate the exact same connected DOM node in place
				mutateInPlace(env.doc, input);

				const step2Scan = await dispatchMessage<ScanResultMessage>({
					type: "SCAN_FRAME",
					tabId: 44,
					frameId: 0,
				});
				const field = step2Scan.summary.fields.find((f) => f.selector === "#shared_field");
				expect(field?.needsManual).toBeUndefined();
				expect(field?.needsReview).toBe(false);
				expect(getAttentionSummary(step2Scan.summary.fields).attentionCount).toBe(0);
			} finally {
				restoreStore();
				await env.cleanup();
			}
		};

		await runMutationCase((_doc, input) => {
			input.setAttribute("name", "portfolio");
		});
		await runMutationCase((doc) => {
			const lbl = doc.getElementById("shared_label");
			if (lbl) lbl.textContent = "Portfolio URL";
		});
		await runMutationCase((_doc, input) => {
			input.setAttribute("type", "url");
		});
	});

	test("open Shadow DOM controls preserve metadata on unrelated mutations and prune when replaced", async () => {
		const env = setupDomGlobals(`
			<div id="page">
				<div id="shadow_host"></div>
			</div>
		`);
		const restoreStore = patchLocalStore({ autoLogOnFill: false });
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		const host = env.doc.getElementById("shadow_host") as HTMLElement;
		const shadow = host.attachShadow({ mode: "open" });
		shadow.innerHTML = `
			<label for="shadow_email">Email *</label>
			<input id="shadow_email" name="email" type="email" required />
		`;
		const shadowInput = shadow.getElementById("shadow_email") as HTMLInputElement;
		shadowInput.addEventListener("blur", () => {
			if (shadowInput.value === "ada@example.com") {
				shadowInput.value = "reverted@placeholder.org";
			}
		});

		const { dispatchMessage } = installContentChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		const run1 = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 45,
			frameId: 0,
			overwriteExisting: false,
		});
		const run1Attention = getAttentionSummary(run1.summary?.fields ?? []);
		expect(run1Attention.manualFailureFields).toHaveLength(1);
		expect(run1Attention.manualFailureFields[0]?.selector).toContain(">>>");

		// Add unrelated light-DOM field and wait past mutationWatcher debounce
		const page = env.doc.getElementById("page") as HTMLElement;
		const unrelated = env.doc.createElement("div");
		unrelated.innerHTML = `<label for="note">Note</label><input id="note" name="note" type="text" />`;
		page.appendChild(unrelated);
		await new Promise((r) => setTimeout(r, 350));

		const scanAfterUnrelated = await dispatchMessage<ScanResultMessage>({
			type: "SCAN_FRAME",
			tabId: 45,
			frameId: 0,
		});
		expect(getAttentionSummary(scanAfterUnrelated.summary.fields).manualFailureFields).toHaveLength(
			1,
		);

		// Replace the shadow control with a fresh node reusing #shadow_email
		shadow.innerHTML = `
			<label for="shadow_email">Email *</label>
			<input id="shadow_email" name="email" type="email" value="step2@example.com" required />
		`;
		const scanAfterReplace = await dispatchMessage<ScanResultMessage>({
			type: "SCAN_FRAME",
			tabId: 45,
			frameId: 0,
		});
		const replacedField = scanAfterReplace.summary.fields.find((f) => f.id === "shadow_email");
		expect(replacedField?.needsManual).toBeUndefined();
		expect(getAttentionSummary(scanAfterReplace.summary.fields).attentionCount).toBe(0);
	});
});

describe("single-field truncation propagation and controlled textarea maxLength slicing", () => {
	test("FILL_SINGLE_FIELD preserves upstream truncated AI draft metadata, increments truncatedCount, and formats Truncated to max length", async () => {
		const env = setupDomGlobals(`
			<form>
				<label for="why_acme">Why do you want to join Acme?</label>
				<textarea id="why_acme" name="why_acme" maxlength="40"></textarea>
			</form>
		`);
		const restoreStore = patchLocalStore({ autoLogOnFill: false });
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		const { dispatchMessage } = installContentChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		const trimmedDraft = "Excited to build reliable ATS tooling!!";
		const fillRes = await dispatchMessage<{
			ok: boolean;
			truncated?: boolean;
			originalLength?: number;
			maxLength?: number;
		}>({
			type: "FILL_SINGLE_FIELD",
			selector: "#why_acme",
			value: trimmedDraft,
			fillSource: "ai",
			needsReview: true,
			truncated: true,
			attentionReason: "truncated",
		});

		expect(fillRes.ok).toBe(true);
		expect(fillRes.truncated).toBe(true);
		expect((env.doc.getElementById("why_acme") as HTMLTextAreaElement).value).toBe(trimmedDraft);

		const scan = await dispatchMessage<ScanResultMessage>({
			type: "SCAN_FRAME",
			tabId: 50,
			frameId: 0,
		});
		const field = scan.summary.fields.find((f) => f.id === "why_acme");
		expect(field?.needsReview).toBe(true);
		expect(field?.reviewStatus).toBe("pending");
		expect(field?.attentionReason).toBe("truncated");
		expect(field ? formatAttentionReason(field) : "").toBe("Truncated to max length");

		const attention = getAttentionSummary(scan.summary.fields);
		expect(attention.truncatedCount).toBe(1);
		expect(attention.uncertainFields.map((f) => f.id)).toEqual(["why_acme"]);
	});

	test("FILL_SINGLE_FIELD slices cover letter text to controlled textarea maxLength, avoids readback failure, and marks truncated", async () => {
		const env = setupDomGlobals(`
			<form>
				<label for="cover_letter">Cover Letter</label>
				<textarea id="cover_letter" name="cover_letter" maxlength="50"></textarea>
			</form>
		`);
		const restoreStore = patchLocalStore({ autoLogOnFill: false });
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		// Simulate a controlled React/ATS textarea that clips any input longer than 50 chars
		const textarea = env.doc.getElementById("cover_letter") as HTMLTextAreaElement;
		textarea.addEventListener("input", () => {
			if (textarea.value.length > 50) {
				textarea.value = textarea.value.slice(0, 50);
			}
		});

		const { dispatchMessage } = installContentChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		const longCoverLetter =
			"Dear Hiring Team, I am thrilled to apply for this engineering role and bring deep browser extension experience.";
		const fillRes = await dispatchMessage<{
			ok: boolean;
			truncated?: boolean;
			originalLength?: number;
			maxLength?: number;
		}>({
			type: "FILL_SINGLE_FIELD",
			selector: "#cover_letter",
			value: longCoverLetter,
			fillSource: "ai",
			needsReview: true,
		});

		expect(fillRes.ok).toBe(true);
		expect(fillRes.truncated).toBe(true);
		expect(fillRes.originalLength).toBe(longCoverLetter.length);
		expect(fillRes.maxLength).toBe(50);
		expect(textarea.value).toBe(longCoverLetter.slice(0, 50));

		const scan = await dispatchMessage<ScanResultMessage>({
			type: "SCAN_FRAME",
			tabId: 51,
			frameId: 0,
		});
		const field = scan.summary.fields.find((f) => f.id === "cover_letter");
		expect(field?.needsReview).toBe(true);
		expect(field?.reviewStatus).toBe("pending");
		expect(field?.attentionReason).toBe("truncated");
		expect(field ? formatAttentionReason(field) : "").toBe("Truncated to max length");
		expect(getAttentionSummary(scan.summary.fields).truncatedCount).toBe(1);
	});
});

describe("manual ARIA checkbox clicks and keyboard toggles", () => {
	test("trusted clicks on [role=checkbox], associated <label for>, and wrapping <label> clear highlights and attention metadata on rescan", async () => {
		const env = setupDomGlobals(`
			<form>
				<div
					id="aria_direct"
					role="checkbox"
					aria-checked="true"
					aria-label="Subscribe to newsletter alerts"
					tabindex="0"
				>
					<span id="aria_direct_inner">Newsletter</span>
				</div>
				<label id="aria_for_label" for="aria_for">Receive product release updates</label>
				<div
					id="aria_for"
					role="checkbox"
					aria-checked="true"
					tabindex="0"
				></div>
				<label id="aria_wrap_label">
					<div
						id="aria_wrapped"
						role="checkbox"
						aria-checked="true"
						tabindex="0"
					></div>
					<span id="aria_wrap_text">Enable dark mode theme</span>
				</label>
			</form>
		`);
		const now = new Date().toISOString();
		const entries = [
			DictionaryEntrySchema.parse({
				id: "cb-aria-direct",
				questionLabel: "Subscribe to our newsletter alerts",
				normalizedLabel: "subscribe to our newsletter alerts",
				keywords: ["subscribe", "newsletter", "alerts"],
				answerValue: "No",
				fieldType: "checkbox",
				createdAt: now,
				updatedAt: now,
			}),
			DictionaryEntrySchema.parse({
				id: "cb-aria-for",
				questionLabel: "Receive product release updates from our company",
				normalizedLabel: "receive product release updates from our company",
				keywords: ["receive", "product", "release", "updates"],
				answerValue: "No",
				fieldType: "checkbox",
				createdAt: now,
				updatedAt: now,
			}),
			DictionaryEntrySchema.parse({
				id: "cb-aria-wrapped",
				questionLabel: "Enable our dark mode theme",
				normalizedLabel: "enable our dark mode theme",
				keywords: ["enable", "dark", "mode", "theme"],
				answerValue: "No",
				fieldType: "checkbox",
				createdAt: now,
				updatedAt: now,
			}),
		];
		const restoreStore = patchLocalStore({
			dictionary: entries,
			autoLogOnFill: false,
		});
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		const toggleAria = (el: HTMLElement) => {
			const next = el.getAttribute("aria-checked") === "true" ? "false" : "true";
			el.setAttribute("aria-checked", next);
		};
		const directEl = env.doc.getElementById("aria_direct") as HTMLElement;
		const forEl = env.doc.getElementById("aria_for") as HTMLElement;
		const wrappedEl = env.doc.getElementById("aria_wrapped") as HTMLElement;
		const forLabel = env.doc.getElementById("aria_for_label") as HTMLLabelElement;
		const wrapText = env.doc.getElementById("aria_wrap_text") as HTMLElement;
		const directInner = env.doc.getElementById("aria_direct_inner") as HTMLElement;

		directEl.addEventListener("click", () => toggleAria(directEl));
		forEl.addEventListener("click", () => toggleAria(forEl));
		forLabel.addEventListener("click", () => toggleAria(forEl));
		wrappedEl.addEventListener("click", () => toggleAria(wrappedEl));
		wrapText.addEventListener("click", () => toggleAria(wrappedEl));

		const { sentMessages, dispatchMessage } = installContentChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		const fillRes = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 60,
			frameId: 0,
			overwriteExisting: true,
		});

		expect(getAttentionSummary(fillRes.summary?.fields ?? []).attentionCount).toBe(3);
		expect(directEl.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("review");
		expect(forEl.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("review");
		expect(wrappedEl.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("review");

		const dispatchTrustedClick = (target: HTMLElement) => {
			const ev = new MouseEvent("click", { bubbles: true, cancelable: true });
			Object.defineProperty(ev, "isTrusted", { value: true });
			target.dispatchEvent(ev);
		};

		// 1. Direct click on descendant inside [role="checkbox"]
		dispatchTrustedClick(directInner);
		expect(directEl.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();
		expect(directEl.getAttribute("aria-checked")).toBe("true");

		// 2. Click on associated <label for="aria_for">
		dispatchTrustedClick(forLabel);
		expect(forEl.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();
		expect(forEl.getAttribute("aria-checked")).toBe("true");

		// 3. Click on text inside wrapping <label>
		dispatchTrustedClick(wrapText);
		expect(wrappedEl.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();
		expect(wrappedEl.getAttribute("aria-checked")).toBe("true");

		// Wait for debounced SCAN_RESULT push
		await new Promise((r) => setTimeout(r, 520));

		const scanMessages = sentMessages.filter(
			(m) => (m as { type?: string }).type === "SCAN_RESULT",
		) as ScanResultMessage[];
		const latestScan = scanMessages[scanMessages.length - 1];
		expect(latestScan).toBeDefined();
		expect(getAttentionSummary(latestScan?.summary.fields ?? []).attentionCount).toBe(0);
		for (const id of ["aria_direct", "aria_for", "aria_wrapped"]) {
			const f = latestScan?.summary.fields.find((field) => field.id === id);
			expect(f?.needsReview).toBe(false);
			expect(f?.needsManual).toBeUndefined();
			expect(f?.attentionReason).toBeUndefined();
		}
	});

	test("trusted Space and Enter keydowns toggle ARIA checkboxes and clear highlights/attention while ignoring repeats, modifiers, and unrelated keys", async () => {
		const env = setupDomGlobals(`
			<form>
				<div
					id="aria_space"
					role="checkbox"
					aria-checked="true"
					aria-label="Subscribe to newsletter alerts"
					tabindex="0"
				></div>
				<div
					id="aria_enter"
					role="checkbox"
					aria-checked="true"
					aria-label="Receive product release updates"
					tabindex="0"
				></div>
			</form>
		`);
		const now = new Date().toISOString();
		const restoreStore = patchLocalStore({
			dictionary: [
				DictionaryEntrySchema.parse({
					id: "cb-space",
					questionLabel: "Subscribe to our newsletter alerts",
					normalizedLabel: "subscribe to our newsletter alerts",
					keywords: ["subscribe", "newsletter", "alerts"],
					answerValue: "No",
					fieldType: "checkbox",
					createdAt: now,
					updatedAt: now,
				}),
				DictionaryEntrySchema.parse({
					id: "cb-enter",
					questionLabel: "Receive product release updates from our company",
					normalizedLabel: "receive product release updates from our company",
					keywords: ["receive", "product", "release", "updates"],
					answerValue: "No",
					fieldType: "checkbox",
					createdAt: now,
					updatedAt: now,
				}),
			],
			autoLogOnFill: false,
		});
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		const spaceEl = env.doc.getElementById("aria_space") as HTMLElement;
		const enterEl = env.doc.getElementById("aria_enter") as HTMLElement;
		const wireToggle = (el: HTMLElement) => {
			el.addEventListener("click", () => {
				el.setAttribute(
					"aria-checked",
					el.getAttribute("aria-checked") === "true" ? "false" : "true",
				);
			});
			el.addEventListener("keydown", (e) => {
				const ke = e as KeyboardEvent;
				if (
					ke.isTrusted &&
					!ke.repeat &&
					!ke.ctrlKey &&
					!ke.metaKey &&
					!ke.altKey &&
					!ke.shiftKey
				) {
					if (ke.key === " " || ke.key === "Enter") {
						el.setAttribute(
							"aria-checked",
							el.getAttribute("aria-checked") === "true" ? "false" : "true",
						);
					}
				}
			});
		};
		wireToggle(spaceEl);
		wireToggle(enterEl);

		const { sentMessages, dispatchMessage } = installContentChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		const fillRes = await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 61,
			frameId: 0,
			overwriteExisting: true,
		});
		expect(getAttentionSummary(fillRes.summary?.fields ?? []).attentionCount).toBe(2);
		expect(spaceEl.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("review");
		expect(enterEl.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("review");

		const dispatchTrustedKey = (target: HTMLElement, init: KeyboardEventInit, trusted = true) => {
			const ev = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
			Object.defineProperty(ev, "isTrusted", { value: trusted });
			target.dispatchEvent(ev);
		};

		// Non-toggle keys, repeats, modifier combos, and untrusted events must be ignored
		dispatchTrustedKey(spaceEl, { key: "a" });
		dispatchTrustedKey(spaceEl, { key: "Tab" });
		dispatchTrustedKey(spaceEl, { key: " ", repeat: true });
		dispatchTrustedKey(spaceEl, { key: " ", ctrlKey: true });
		dispatchTrustedKey(spaceEl, { key: "Enter", metaKey: true });
		dispatchTrustedKey(spaceEl, { key: " ", shiftKey: true });
		dispatchTrustedKey(spaceEl, { key: " ", altKey: true });
		dispatchTrustedKey(spaceEl, { key: " " }, false);

		expect(spaceEl.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("review");
		expect(enterEl.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("review");

		// Trusted Space toggles aria_space, trusted Enter toggles aria_enter
		dispatchTrustedKey(spaceEl, { key: " " });
		dispatchTrustedKey(enterEl, { key: "Enter" });

		expect(spaceEl.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();
		expect(enterEl.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();
		expect(spaceEl.getAttribute("aria-checked")).toBe("true");
		expect(enterEl.getAttribute("aria-checked")).toBe("true");

		await new Promise((r) => setTimeout(r, 520));

		const scanMessages = sentMessages.filter(
			(m) => (m as { type?: string }).type === "SCAN_RESULT",
		) as ScanResultMessage[];
		const latestScan = scanMessages[scanMessages.length - 1];
		expect(latestScan).toBeDefined();
		expect(getAttentionSummary(latestScan?.summary.fields ?? []).attentionCount).toBe(0);
	});

	test("skips aria-disabled=true controls and [role=checkbox] wrappers containing native input[type=checkbox]", async () => {
		const env = setupDomGlobals(`
			<form>
				<label id="disabled_label" for="aria_disabled_cb">Subscribe to newsletter alerts</label>
				<div
					id="aria_disabled_cb"
					role="checkbox"
					aria-checked="true"
					tabindex="0"
				></div>
				<div id="aria_wrapper" role="checkbox" aria-checked="true" aria-label="Receive product release updates">
					<input id="native_inside_wrapper" type="checkbox" checked />
				</div>
			</form>
		`);
		const now = new Date().toISOString();
		const restoreStore = patchLocalStore({
			dictionary: [
				DictionaryEntrySchema.parse({
					id: "cb-disabled",
					questionLabel: "Subscribe to our newsletter alerts",
					normalizedLabel: "subscribe to our newsletter alerts",
					keywords: ["subscribe", "newsletter", "alerts"],
					answerValue: "No",
					fieldType: "checkbox",
					createdAt: now,
					updatedAt: now,
				}),
			],
			autoLogOnFill: false,
		});
		activeCleanup = async () => {
			restoreStore();
			await env.cleanup();
		};

		const disabledCb = env.doc.getElementById("aria_disabled_cb") as HTMLElement;
		const disabledLabel = env.doc.getElementById("disabled_label") as HTMLLabelElement;
		const wrapperEl = env.doc.getElementById("aria_wrapper") as HTMLElement;
		disabledCb.addEventListener("click", () => {
			if (disabledCb.getAttribute("aria-disabled") === "true") return;
			disabledCb.setAttribute(
				"aria-checked",
				disabledCb.getAttribute("aria-checked") === "true" ? "false" : "true",
			);
		});

		const { dispatchMessage } = installContentChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		await dispatchMessage<FillCompleteMessage>({
			type: "FILL_FRAME",
			tabId: 62,
			frameId: 0,
			overwriteExisting: true,
		});
		expect(disabledCb.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("review");

		// Mark the ARIA checkbox disabled and highlight the wrapper to verify both are skipped
		disabledCb.setAttribute("aria-disabled", "true");
		wrapperEl.setAttribute(FIELD_HIGHLIGHT_ATTR, "review");

		const clickDisabled = new MouseEvent("click", { bubbles: true });
		Object.defineProperty(clickDisabled, "isTrusted", { value: true });
		disabledCb.dispatchEvent(clickDisabled);

		const clickDisabledLabel = new MouseEvent("click", { bubbles: true });
		Object.defineProperty(clickDisabledLabel, "isTrusted", { value: true });
		disabledLabel.dispatchEvent(clickDisabledLabel);

		const keyDisabled = new KeyboardEvent("keydown", { key: " ", bubbles: true });
		Object.defineProperty(keyDisabled, "isTrusted", { value: true });
		disabledCb.dispatchEvent(keyDisabled);

		const clickWrapper = new MouseEvent("click", { bubbles: true });
		Object.defineProperty(clickWrapper, "isTrusted", { value: true });
		wrapperEl.dispatchEvent(clickWrapper);

		const keyWrapper = new KeyboardEvent("keydown", { key: "Enter", bubbles: true });
		Object.defineProperty(keyWrapper, "isTrusted", { value: true });
		wrapperEl.dispatchEvent(keyWrapper);

		// Neither disabled control nor native-checkbox wrapper should have its highlight cleared
		expect(disabledCb.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("review");
		expect(wrapperEl.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("review");

		// Re-enable the ARIA checkbox and rescan: its review metadata must still be intact
		// because the clicks and keydowns while aria-disabled="true" were ignored
		disabledCb.removeAttribute("aria-disabled");
		const rescan = await dispatchMessage<ScanResultMessage>({
			type: "SCAN_FRAME",
			tabId: 62,
			frameId: 0,
		});
		const disabledField = rescan.summary.fields.find((f) => f.id === "aria_disabled_cb");
		expect(disabledField?.needsReview).toBe(true);
	});
});

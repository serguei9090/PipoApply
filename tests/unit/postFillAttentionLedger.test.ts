import { afterEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import {
	FIELD_HIGHLIGHT_ATTR,
	type FieldReviewMetadata,
	applyFieldMetadata,
	distillDom,
	fillCombobox,
	fillForm,
	getAttentionSummary,
	isFieldNeedingReview,
	isMissingRequiredField,
	shouldAutoLogApplication,
} from "../../src/core/engine";
import type { FillCompleteMessage, ScanResultMessage } from "../../src/core/messaging/protocol";
import {
	CandidateProfileSchema,
	DetectedFieldSchema,
	DictionaryEntrySchema,
	DictionaryStoreSchema,
	ExtensionSettingsSchema,
	FieldFillOutcomeSchema,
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
			showOverlay: false,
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
	test("keeps isFieldNeedingReview and isMissingRequiredField mutually exclusive", () => {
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

		expect(isMissingRequiredField(bothFlags)).toBe(true);
		expect(isFieldNeedingReview(bothFlags)).toBe(false);

		const summary = getAttentionSummary([bothFlags]);
		expect(summary.attentionCount).toBe(1);
		expect(summary.missingRequiredFields).toHaveLength(1);
		expect(summary.uncertainFields).toHaveLength(0);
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
		expect(getAttentionSummary(enriched).missingRequiredFields).toHaveLength(1);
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
		expect(attention.missingRequiredFields.map((f) => f.id)).toEqual(["location_cb"]);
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
		expect(attentionBefore.missingRequiredFields.map((f) => f.id)).toEqual(["email"]);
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
		expect(attentionBefore.uncertainFields.map((f) => f.id)).toEqual(["short_bio"]);

		// Confirming review clears needsReview and drops attentionCount to 0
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
});

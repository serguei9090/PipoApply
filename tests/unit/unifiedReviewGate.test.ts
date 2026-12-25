import { afterEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import {
	FIELD_HIGHLIGHT_ATTR,
	computeCompletionStatus,
	fillForm,
	getAttentionSummary,
	shouldAutoLogApplication,
} from "../../src/core/engine";
import type { FillCompleteMessage, ScanResultMessage } from "../../src/core/messaging/protocol";
import {
	type QueueChromeApi,
	createBackgroundQueueOrchestrator,
	createTabQueueEngine,
} from "../../src/core/queue";
import {
	CandidateProfileSchema,
	DictionaryEntrySchema,
	ExtensionSettingsSchema,
} from "../../src/core/schema";
import { createLocalStore, createMemoryStorageBackend, localStore } from "../../src/core/storage";
import { buildFillCompleteToast } from "../../src/entrypoints/sidepanel/SidePanelApp";

const BASE_PROFILE = CandidateProfileSchema.parse({
	personal: {
		firstName: "Ada",
		lastName: "Lovelace",
		email: "ada@example.com",
		phone: "555-0100",
		location: "London, UK",
		country: "United Kingdom",
	},
	workAuthorization: {
		authorizedInUS: true,
		requiresSponsorship: false,
	},
});

let activeCleanup: (() => Promise<void>) | null = null;
const originalFetch = globalThis.fetch;

afterEach(async () => {
	globalThis.fetch = originalFetch;
	if (activeCleanup) {
		await activeCleanup();
		activeCleanup = null;
	}
});

function setupDomGlobals(html: string, url = "https://boards.greenhouse.io/acme/jobs/42") {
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
			Object.assign(globalThis, prev);
			await win.close();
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
				addListener: (
					fn: (
						message: unknown,
						sender: unknown,
						sendResponse: (res?: unknown) => void,
					) => boolean | undefined,
				) => {
					listeners.push(fn);
				},
			},
		},
		storage: {
			local: {
				get: async (keys?: string | string[]) => {
					if (!keys) return { ...storageData };
					const keyList = Array.isArray(keys) ? keys : [keys];
					const out: Record<string, unknown> = {};
					for (const k of keyList) {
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
				removeListener: () => {},
			},
		},
	};

	(globalThis as unknown as { chrome: unknown }).chrome = chromeMock;

	const dispatchMessage = (msg: unknown): Promise<unknown> =>
		new Promise((resolve) => {
			let responded = false;
			const sendResponse = (res?: unknown) => {
				responded = true;
				resolve(res);
			};
			for (const listener of listeners) {
				const isAsync = listener(msg, {}, sendResponse);
				if (responded || isAsync === true) return;
			}
			if (!responded) resolve(undefined);
		});

	return { sentMessages, dispatchMessage, storageData };
}

function makeBaseFillComplete(overrides: Partial<FillCompleteMessage> = {}): FillCompleteMessage {
	return {
		type: "FILL_COMPLETE",
		tabId: 100,
		frameId: 0,
		filledCount: 2,
		totalCount: 2,
		missingFields: [],
		outcomes: [],
		truncatedFields: [],
		warnings: [],
		completionStatus: "complete",
		cancelled: false,
		hasCaptcha: false,
		hasLoginWall: false,
		blockedByGate: false,
		...overrides,
	};
}

describe("Unified review-gate contract", () => {
	test("uncertain keyword match sets review highlight, partial completion, blocks auto-log, warns in toast, and holds Tab Queue in needs_user_check", async () => {
		const { doc, cleanup } = setupDomGlobals(`
			<form>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />
				<label for="reloc_note">Please explain your relocation preference timeline</label>
				<input id="reloc_note" name="reloc_note" type="text" />
			</form>
		`);
		activeCleanup = cleanup;

		const keywordEntry = DictionaryEntrySchema.parse({
			id: "dict-keyword-1",
			label: "Please explain your relocation preference timeline for this role",
			normalizedLabel: "please explain your relocation preference timeline for this role",
			keywords: ["explain", "relocation", "preference", "timeline"],
			answerValue: "30 days",
			fieldType: "text",
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
		});

		const result = await fillForm(doc, "https://boards.greenhouse.io/acme/jobs/42", {
			profile: BASE_PROFILE,
			dictionary: [keywordEntry],
			delayRangeMs: [0, 0],
			applyHighlights: true,
		});

		// 1. Distinct review highlight for uncertain fill; green filled highlight for confident fill
		const firstNameEl = doc.querySelector("#first_name");
		const relocEl = doc.querySelector("#reloc_note");
		expect(firstNameEl?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("filled");
		expect(relocEl?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("review");

		// 2. Completion status is "partial" and auto-logging is suppressed
		expect(result.completionStatus).toBe("partial");
		expect(
			computeCompletionStatus({
				filledCount: 2,
				missingCount: 0,
				truncatedCount: 0,
				needsReviewCount: 1,
				hasCaptcha: false,
			}),
		).toBe("partial");
		expect(shouldAutoLogApplication(result, true)).toBe(false);

		// 3. Side Panel toast returns warning with review count & sample label
		const fillCompleteMsg = makeBaseFillComplete({
			filledCount: result.filledCount,
			totalCount: result.totalCount,
			outcomes: result.outcomes,
			completionStatus: result.completionStatus,
		});
		const toast = buildFillCompleteToast(fillCompleteMsg);
		expect(toast.variant).toBe("warning");
		expect(toast.message).toContain("1 needs review");
		expect(toast.message).toContain("Please explain your relocation preference timeline");

		// 4. Tab Queue transitions to needs_user_check with descriptive reason
		const store = createLocalStore(createMemoryStorageBackend());
		const chromeApi: QueueChromeApi = {
			tabs: {
				create: async () => ({ id: 100 }),
				group: async () => 500,
			},
			tabGroups: { update: async () => {} },
			alarms: { create: async () => {}, clear: async () => true },
			action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
		};
		const engine = createTabQueueEngine({ store, chromeApi });
		const orchestrator = createBackgroundQueueOrchestrator({
			engine,
			alarms: chromeApi.alarms,
			scanTab: async () => ({
				type: "SCAN_RESULT",
				summary: {
					frameId: 0,
					url: "https://boards.greenhouse.io/acme/jobs/42",
					atsPlatform: "greenhouse",
					company: "Acme",
					role: "Engineer",
					jobKey: "42",
					jobDescription: "",
					fieldCount: 2,
					requiredCount: 1,
					hasFileInput: false,
					hasAttachmentChip: false,
					hasCaptcha: false,
					hasLoginWall: false,
					gateSeverity: "none",
					gateReasons: [],
					fields: [],
				},
			}),
			forwardFillFrame: async () => ({ ok: true }),
		});

		await orchestrator.addUrls(["https://boards.greenhouse.io/acme/jobs/42"]);
		await orchestrator.startQueue();
		await orchestrator.handleTabUpdated(100, { status: "complete" });
		await orchestrator.handleFillComplete(fillCompleteMsg, 100);

		const state = await orchestrator.getState();
		expect(state.items[0]?.status).toBe("needs_user_check");
		expect(state.items[0]?.reason).toContain("Needs review (1)");
		expect(state.items[0]?.reason).toContain("Please explain your relocation preference timeline");
	});

	test("pass-2 conditional field with colliding positional ID retains needsReview and increments uncertainFields in post-fill scan", async () => {
		const { doc, cleanup } = setupDomGlobals(`
			<form id="app-form">
				<label for="has_referral">Were you referred?</label>
				<select id="has_referral" name="has_referral">
					<option value="">Select...</option>
					<option value="yes">Yes</option>
					<option value="no">No</option>
				</select>
			</form>
		`);
		activeCleanup = cleanup;

		// When select changes to "yes", inject a newly revealed field BEFORE it so positional
		// fieldIds collide (f-0-0 -> f-0-0-p2 in humanFiller pass 2).
		const selectEl = doc.querySelector<HTMLSelectElement>("#has_referral");
		const formEl = doc.querySelector("#app-form");
		selectEl?.addEventListener("change", () => {
			if (selectEl.value === "yes" && !doc.querySelector("#referral_details")) {
				const wrapper = doc.createElement("div");
				wrapper.innerHTML = `
					<label for="referral_details">Please explain your relocation preference timeline</label>
					<input id="referral_details" name="referral_details" type="text" />
				`;
				formEl?.insertBefore(wrapper, formEl.firstChild);
			}
		});

		await localStore.setSettings(
			ExtensionSettingsSchema.parse({ showOverlay: false, autoLogOnFill: true }),
		);
		await localStore.setProfile(BASE_PROFILE);
		await localStore.setDictionary({
			schemaVersion: 2,
			entries: [
				DictionaryEntrySchema.parse({
					id: "dict-ref",
					label: "Were you referred?",
					normalizedLabel: "were you referred",
					keywords: ["referred"],
					answerValue: "Yes",
					fieldType: "select",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				}),
				DictionaryEntrySchema.parse({
					id: "dict-reloc",
					label: "Please explain your relocation preference timeline for this role",
					normalizedLabel: "please explain your relocation preference timeline for this role",
					keywords: ["explain", "relocation", "preference", "timeline"],
					answerValue: "30 days",
					fieldType: "text",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				}),
			],
		});

		const chromeMock = installContentChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		const fillRes = (await chromeMock.dispatchMessage({
			type: "FILL_FRAME",
			tabId: 7,
			frameId: 0,
			variantId: null,
			overwriteExisting: false,
		})) as FillCompleteMessage;

		const pass2Outcome = fillRes.outcomes?.find((o) => o.selector === "#referral_details");
		expect(pass2Outcome).toBeDefined();
		expect(pass2Outcome?.fieldId).toContain("-p2");
		expect(pass2Outcome?.needsReview).toBe(true);
		expect(fillRes.completionStatus).toBe("partial");

		// Post-fill summary must retain needsReview: true and count it in uncertainFields
		expect(fillRes.summary).toBeDefined();
		const attention = getAttentionSummary(fillRes.summary?.fields ?? []);
		expect(attention.uncertainFields.length).toBe(1);
		expect(attention.uncertainFields[0]?.selector).toBe("#referral_details");
		expect(attention.uncertainFields[0]?.needsReview).toBe(true);

		// Auto-log must not have fired because pass-2 field needs review
		const logCalls = chromeMock.sentMessages.filter(
			(m) =>
				typeof m === "object" && m !== null && (m as { type?: string }).type === "LOG_APPLICATION",
		);
		expect(logCalls.length).toBe(0);
	});

	test("Tab Queue handleFillComplete marks needs_user_check for zero fills, truncated fields, warnings, and uncertain fills", async () => {
		const scenarios: Array<{
			name: string;
			msg: FillCompleteMessage;
			expectedSubstring: string;
		}> = [
			{
				name: "zero filled fields",
				msg: makeBaseFillComplete({ filledCount: 0, totalCount: 3 }),
				expectedSubstring: "No fields filled",
			},
			{
				name: "truncated fields",
				msg: makeBaseFillComplete({
					truncatedFields: [
						{ fieldId: "f-0-1", label: "Cover Note", originalLength: 600, maxLength: 500 },
					],
				}),
				expectedSubstring: "Truncated fields (1): Cover Note",
			},
			{
				name: "resume warning",
				msg: makeBaseFillComplete({
					warnings: ["No resume PDF found to attach"],
				}),
				expectedSubstring: "No resume PDF found to attach",
			},
			{
				name: "uncertain outcomes",
				msg: makeBaseFillComplete({
					outcomes: [
						{
							fieldId: "f-0-2",
							label: "Expected Salary",
							status: "filled",
							source: "dictionary",
							needsReview: true,
						},
					],
				}),
				expectedSubstring: "Needs review (1): Expected Salary",
			},
		];

		for (const scenario of scenarios) {
			const store = createLocalStore(createMemoryStorageBackend());
			const chromeApi: QueueChromeApi = {
				tabs: {
					create: async () => ({ id: 100 }),
					group: async () => 500,
				},
				tabGroups: { update: async () => {} },
				alarms: { create: async () => {}, clear: async () => true },
				action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
			};
			const engine = createTabQueueEngine({ store, chromeApi });
			const orchestrator = createBackgroundQueueOrchestrator({
				engine,
				alarms: chromeApi.alarms,
				scanTab: async (): Promise<ScanResultMessage> => ({
					type: "SCAN_RESULT",
					summary: {
						frameId: 0,
						url: "https://boards.greenhouse.io/acme/jobs/1",
						atsPlatform: "greenhouse",
						company: "Acme",
						role: "Engineer",
						jobKey: "1",
						jobDescription: "",
						fieldCount: 3,
						requiredCount: 1,
						hasFileInput: false,
						hasAttachmentChip: false,
						hasCaptcha: false,
						hasLoginWall: false,
						gateSeverity: "none",
						gateReasons: [],
						fields: [],
					},
				}),
				forwardFillFrame: async () => ({ ok: true }),
			});

			await orchestrator.addUrls(["https://boards.greenhouse.io/acme/jobs/1"]);
			await orchestrator.startQueue();
			await orchestrator.handleTabUpdated(100, { status: "complete" });
			await orchestrator.handleFillComplete(scenario.msg, 100);

			const state = await orchestrator.getState();
			expect(state.items[0]?.status).toBe("needs_user_check");
			expect(state.items[0]?.reason).toContain(scenario.expectedSubstring);
		}
	});

	test("Tab Queue handles tabs.onUpdated complete while tabs.group is pending and when tab already finished loading", async () => {
		// Case A: tabs.onUpdated("complete") fires while tabs.group is still awaiting
		const storeA = createLocalStore(createMemoryStorageBackend());
		const groupDeferred: { resolve: (groupId: number) => void } = {
			resolve: () => {},
		};
		let scanCallsA = 0;

		const chromeApiA: QueueChromeApi = {
			tabs: {
				create: async () => ({ id: 201 }),
				group: () =>
					new Promise<number>((resolve) => {
						groupDeferred.resolve = resolve;
					}),
			},
			tabGroups: { update: async () => {} },
			alarms: { create: async () => {}, clear: async () => true },
			action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
		};
		const engineA = createTabQueueEngine({ store: storeA, chromeApi: chromeApiA });
		const orchestratorA = createBackgroundQueueOrchestrator({
			engine: engineA,
			alarms: chromeApiA.alarms,
			scanTab: async () => {
				scanCallsA += 1;
				return {
					type: "SCAN_RESULT",
					summary: {
						frameId: 0,
						url: "https://boards.greenhouse.io/acme/jobs/201",
						atsPlatform: "greenhouse",
						company: "Acme",
						role: "SWE",
						jobKey: "201",
						jobDescription: "",
						fieldCount: 2,
						requiredCount: 1,
						hasFileInput: false,
						hasAttachmentChip: false,
						hasCaptcha: false,
						hasLoginWall: false,
						gateSeverity: "none",
						gateReasons: [],
						fields: [],
					},
				};
			},
			forwardFillFrame: async () => ({ ok: true }),
		});

		await orchestratorA.addUrls(["https://boards.greenhouse.io/acme/jobs/201"]);
		const startPromise = orchestratorA.startQueue();
		// Wait a microtask for tabs.create + openingState persistence to complete while tabs.group hangs
		await new Promise((r) => setTimeout(r, 10));

		// Fire tabs.onUpdated("complete") BEFORE tabs.group resolves
		await orchestratorA.handleTabUpdated(201, { status: "complete" });
		await orchestratorA.handleFillComplete(
			makeBaseFillComplete({ tabId: 201, filledCount: 2 }),
			201,
		);
		expect(scanCallsA).toBe(1);

		// Now resolve tabs.group and ensure groupId is stored without clobbering the filled status
		groupDeferred.resolve(777);
		await startPromise;

		const finalStateA = await orchestratorA.getState();
		expect(finalStateA.groupId).toBe(777);
		expect(finalStateA.items[0]?.status).toBe("filled");

		// Case B: tab already completed before tabs.onUpdated listener saw it; getTab reports "complete"
		const storeB = createLocalStore(createMemoryStorageBackend());
		let scanCallsB = 0;
		const chromeApiB: QueueChromeApi = {
			tabs: {
				create: async () => ({ id: 302, status: "complete" }),
				get: async () => ({ id: 302, status: "complete" }),
				group: async () => 888,
			},
			tabGroups: { update: async () => {} },
			alarms: { create: async () => {}, clear: async () => true },
			action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
		};
		const engineB = createTabQueueEngine({ store: storeB, chromeApi: chromeApiB });
		const orchestratorB = createBackgroundQueueOrchestrator({
			engine: engineB,
			alarms: chromeApiB.alarms,
			getTab: async (tabId) => ({ id: tabId, status: "complete" }),
			scanTab: async () => {
				scanCallsB += 1;
				return {
					type: "SCAN_RESULT",
					summary: {
						frameId: 0,
						url: "https://boards.greenhouse.io/acme/jobs/302",
						atsPlatform: "greenhouse",
						company: "Acme",
						role: "SWE",
						jobKey: "302",
						jobDescription: "",
						fieldCount: 1,
						requiredCount: 1,
						hasFileInput: false,
						hasAttachmentChip: false,
						hasCaptcha: false,
						hasLoginWall: false,
						gateSeverity: "none",
						gateReasons: [],
						fields: [],
					},
				};
			},
			forwardFillFrame: async () => ({ ok: true }),
		});

		await orchestratorB.addUrls(["https://boards.greenhouse.io/acme/jobs/302"]);
		const stateB = await orchestratorB.startQueue();
		expect(scanCallsB).toBe(1);
		expect(stateB.items[0]?.status).toBe("filling");
		await orchestratorB.handleFillComplete(
			makeBaseFillComplete({ tabId: 302, filledCount: 1 }),
			302,
		);
		expect((await orchestratorB.getState()).items[0]?.status).toBe("filled");
	});

	test("AI draft truncates to maxLength, sets needsReview + review highlight, and blocks Dictionary auto-save until confirmed", async () => {
		const { doc, cleanup } = setupDomGlobals(`
			<form>
				<label for="why_systems">Why do you want to work in distributed systems?</label>
				<textarea id="why_systems" name="why_systems" maxlength="50"></textarea>
				<button id="submit_btn" type="submit">Submit Application</button>
			</form>
		`);
		activeCleanup = cleanup;
		installContentChromeMock();

		// 1. Test handleAskAiDraft maxLength truncation in background.ts
		await localStore.setSettings(
			ExtensionSettingsSchema.parse({
				aiProvider: "openai-compat",
				apiKeys: { "openai-compat": "sk-test-123" },
				models: { "openai-compat": "gpt-4o-mini" },
				endpoints: { "openai-compat": "https://api.openai.com/v1" },
			}),
		);
		await localStore.setProfile(BASE_PROFILE);

		const longAnswer = "A".repeat(120);
		globalThis.fetch = (async () =>
			new Response(
				JSON.stringify({
					choices: [{ message: { content: longAnswer } }],
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			)) as unknown as typeof fetch;

		const { handleAskAiDraft } = await import("../../src/entrypoints/background");
		const draftRes = await handleAskAiDraft({
			type: "ASK_AI_DRAFT",
			fieldId: "f-0-0",
			label: "Why do you want to work in distributed systems?",
			maxLength: 50,
			jobTitle: "Engineer",
			company: "Acme",
			jobDescriptionSnippet: "",
		});

		expect(draftRes.ok).toBe(true);
		expect(draftRes.text?.length).toBe(50);
		expect(draftRes.truncated).toBe(true);
		expect(draftRes.originalLength).toBe(120);
		expect(draftRes.maxLength).toBe(50);

		// 2. Test FILL_SINGLE_FIELD AI draft in content.ts -> review highlight, needsReview, zero auto-save until CONFIRM_FIELD_REVIEW
		const contentChromeMock = installContentChromeMock();
		await localStore.setSettings(
			ExtensionSettingsSchema.parse({ showOverlay: false, autoSaveAnswers: true }),
		);
		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		const singleRes = (await contentChromeMock.dispatchMessage({
			type: "FILL_SINGLE_FIELD",
			fieldId: "f-0-0",
			selector: "#why_systems",
			value: draftRes.text ?? "",
			fillSource: "ai",
			needsReview: true,
		})) as { ok?: boolean };
		expect(singleRes.ok).toBe(true);

		// Highlight must be "review"
		const textarea = doc.querySelector<HTMLTextAreaElement>("#why_systems");
		expect(textarea?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("review");

		// Latest SCAN_RESULT must mark field as fillSource: "ai", needsReview: true, reviewStatus: "pending"
		const scanResBefore = (await contentChromeMock.dispatchMessage({
			type: "SCAN_FRAME",
			frameId: 0,
		})) as ScanResultMessage;
		const fieldBefore = scanResBefore.summary.fields.find((f) => f.selector === "#why_systems");
		expect(fieldBefore?.fillSource).toBe("ai");
		expect(fieldBefore?.needsReview).toBe(true);
		expect(fieldBefore?.reviewStatus).toBe("pending");

		// Clicking submit BEFORE confirmation must NOT emit SAVE_DICTIONARY_BATCH
		const submitBtn = doc.querySelector<HTMLButtonElement>("#submit_btn");
		const trustedClick = new MouseEvent("click", { bubbles: true });
		Object.defineProperty(trustedClick, "isTrusted", { value: true });
		submitBtn?.dispatchEvent(trustedClick);

		const autoSaveBefore = contentChromeMock.sentMessages.filter(
			(m) =>
				typeof m === "object" &&
				m !== null &&
				(m as { type?: string }).type === "SAVE_DICTIONARY_BATCH",
		);
		expect(autoSaveBefore.length).toBe(0);

		// Confirm review via CONFIRM_FIELD_REVIEW
		const confirmRes = (await contentChromeMock.dispatchMessage({
			type: "CONFIRM_FIELD_REVIEW",
			fieldId: fieldBefore?.fieldId ?? "f-0-0",
			selector: "#why_systems",
		})) as { ok?: boolean; summary?: ScanResultMessage["summary"] };
		expect(confirmRes.ok).toBe(true);
		expect(textarea?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();

		const fieldAfter = confirmRes.summary?.fields.find((f) => f.selector === "#why_systems");
		expect(fieldAfter?.needsReview).toBe(false);
		expect(fieldAfter?.reviewStatus).toBe("confirmed");

		// Now clicking submit SHOULD emit SAVE_DICTIONARY_BATCH with the confirmed AI draft
		const trustedClickAfter = new MouseEvent("click", { bubbles: true });
		Object.defineProperty(trustedClickAfter, "isTrusted", { value: true });
		submitBtn?.dispatchEvent(trustedClickAfter);

		const autoSaveAfter = contentChromeMock.sentMessages.filter(
			(m): m is { type: string; items: Array<{ answerValue: string }> } =>
				typeof m === "object" &&
				m !== null &&
				(m as { type?: string }).type === "SAVE_DICTIONARY_BATCH",
		);
		expect(autoSaveAfter.length).toBe(1);
		expect(autoSaveAfter[0]?.items[0]?.answerValue).toBe(draftRes.text);
	});

	test("optional needs_manual and value_mismatch failures gate completion, auto-log, amber highlights, warning toast, and Tab Queue needs_user_check", async () => {
		const { doc, cleanup } = setupDomGlobals(`
			<form>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />
				<label for="referral_source">Referral Source</label>
				<select id="referral_source" name="referral_source">
					<option value="">Select...</option>
					<option value="website">Company Website</option>
				</select>
				<label for="portfolio_note">Portfolio Note</label>
				<input id="portfolio_note" name="portfolio_note" type="text" />
			</form>
		`);
		activeCleanup = cleanup;

		// Simulate framework validation reverting the optional Portfolio Note field on change/blur.
		const portfolioInput = doc.querySelector<HTMLInputElement>("#portfolio_note");
		portfolioInput?.addEventListener("blur", () => {
			portfolioInput.value = "";
		});

		const referralEntry = DictionaryEntrySchema.parse({
			id: "dict-referral",
			label: "Referral Source",
			normalizedLabel: "referral source",
			keywords: ["referral", "source"],
			answerValue: "Conference Booth",
			fieldType: "select",
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
		});
		const portfolioEntry = DictionaryEntrySchema.parse({
			id: "dict-portfolio",
			label: "Portfolio Note",
			normalizedLabel: "portfolio note",
			keywords: ["portfolio", "note"],
			answerValue: "https://ada.dev",
			fieldType: "text",
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
		});

		const result = await fillForm(doc, "https://boards.greenhouse.io/acme/jobs/42", {
			profile: BASE_PROFILE,
			dictionary: [referralEntry, portfolioEntry],
			delayRangeMs: [0, 0],
			applyHighlights: true,
		});

		// 1. Only the required field filled; missingFields stays restricted to required fields (empty here)
		expect(result.filledCount).toBe(1);
		expect(result.missingFields).toEqual([]);
		const manualOutcomes = result.outcomes.filter((o) => o.status === "needs_manual");
		expect(manualOutcomes.length).toBe(2);
		expect(manualOutcomes.map((o) => o.attentionReason).sort()).toEqual([
			"needs_manual",
			"value_mismatch",
		]);

		// 2. Completion status is "partial" and auto-logging is suppressed
		expect(result.completionStatus).toBe("partial");
		expect(shouldAutoLogApplication(result, true)).toBe(false);
		expect(
			computeCompletionStatus({
				filledCount: 1,
				missingCount: 0,
				truncatedCount: 0,
				manualFailureCount: 2,
				hasCaptcha: false,
			}),
		).toBe("partial");
		// Backward compatibility when manualFailureCount is omitted
		expect(
			computeCompletionStatus({
				filledCount: 1,
				missingCount: 0,
				truncatedCount: 0,
				hasCaptcha: false,
			}),
		).toBe("complete");
		// Backward compatibility when outcomes is omitted
		expect(
			shouldAutoLogApplication(
				{
					filledCount: 1,
					cancelled: false,
					hasCaptcha: false,
					missingFields: [],
				},
				true,
			),
		).toBe(true);

		// 3. Page highlights apply amber "missing" outline to both failed optional fields even with empty missingFields
		expect(doc.querySelector("#first_name")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("filled");
		expect(doc.querySelector("#referral_source")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe(
			"missing",
		);
		expect(doc.querySelector("#portfolio_note")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe(
			"missing",
		);

		// 4. Side Panel toast switches to warning and names both optional fields
		const fillCompleteMsg = makeBaseFillComplete({
			filledCount: result.filledCount,
			totalCount: result.totalCount,
			missingFields: result.missingFields,
			outcomes: result.outcomes,
			completionStatus: result.completionStatus,
		});
		const toast = buildFillCompleteToast(fillCompleteMsg);
		expect(toast.variant).toBe("warning");
		expect(toast.message).toContain("2 need manual entry");
		expect(toast.message).toContain("Referral Source");
		expect(toast.message).toContain("Portfolio Note");

		// 5. Tab Queue marks item needs_user_check with manual-entry reason instead of filled
		const store = createLocalStore(createMemoryStorageBackend());
		const chromeApi: QueueChromeApi = {
			tabs: {
				create: async () => ({ id: 100 }),
				group: async () => 500,
			},
			tabGroups: { update: async () => {} },
			alarms: { create: async () => {}, clear: async () => true },
			action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
		};
		const engine = createTabQueueEngine({ store, chromeApi });
		const orchestrator = createBackgroundQueueOrchestrator({
			engine,
			alarms: chromeApi.alarms,
			scanTab: async () => ({
				type: "SCAN_RESULT",
				summary: {
					frameId: 0,
					url: "https://boards.greenhouse.io/acme/jobs/42",
					atsPlatform: "greenhouse",
					company: "Acme",
					role: "Engineer",
					jobKey: "42",
					jobDescription: "",
					fieldCount: 3,
					requiredCount: 1,
					hasFileInput: false,
					hasAttachmentChip: false,
					hasCaptcha: false,
					hasLoginWall: false,
					gateSeverity: "none",
					gateReasons: [],
					fields: [],
				},
			}),
			forwardFillFrame: async () => ({ ok: true }),
		});

		await orchestrator.addUrls(["https://boards.greenhouse.io/acme/jobs/42"]);
		await orchestrator.startQueue();
		await orchestrator.handleTabUpdated(100, { status: "complete" });
		await orchestrator.handleFillComplete(fillCompleteMsg, 100);

		const state = await orchestrator.getState();
		expect(state.items[0]?.status).toBe("needs_user_check");
		expect(state.items[0]?.reason).toContain("Needs manual entry (2)");
		expect(state.items[0]?.reason).toContain("Referral Source");
		expect(state.items[0]?.reason).toContain("Portfolio Note");
	});

	test("mixed required and optional needs_manual failures deduplicate the required field out of manual-entry clauses", async () => {
		const { doc, cleanup } = setupDomGlobals(`
			<form>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />
				<label for="req_location_type">Work Arrangement</label>
				<select id="req_location_type" name="req_location_type" required>
					<option value="">Select...</option>
					<option value="onsite">Onsite</option>
				</select>
				<label for="opt_referral">Referral Source</label>
				<select id="opt_referral" name="opt_referral">
					<option value="">Select...</option>
					<option value="website">Company Website</option>
				</select>
			</form>
		`);
		activeCleanup = cleanup;

		const reqEntry = DictionaryEntrySchema.parse({
			id: "dict-req-arr",
			label: "Work Arrangement",
			normalizedLabel: "work arrangement",
			keywords: ["work", "arrangement"],
			answerValue: "Remote Only",
			fieldType: "select",
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
		});
		const optEntry = DictionaryEntrySchema.parse({
			id: "dict-opt-ref",
			label: "Referral Source",
			normalizedLabel: "referral source",
			keywords: ["referral", "source"],
			answerValue: "Conference Booth",
			fieldType: "select",
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
		});

		const result = await fillForm(doc, "https://boards.greenhouse.io/acme/jobs/42", {
			profile: BASE_PROFILE,
			dictionary: [reqEntry, optEntry],
			delayRangeMs: [0, 0],
			applyHighlights: true,
		});

		// missingFields contains ONLY the required field
		expect(result.missingFields.map((f) => f.label)).toEqual(["Work Arrangement"]);
		expect(result.completionStatus).toBe("partial");
		expect(shouldAutoLogApplication(result, true)).toBe(false);
		expect(doc.querySelector("#req_location_type")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe(
			"missing",
		);
		expect(doc.querySelector("#opt_referral")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("missing");

		const fillCompleteMsg = makeBaseFillComplete({
			filledCount: result.filledCount,
			totalCount: result.totalCount,
			missingFields: result.missingFields,
			outcomes: result.outcomes,
			completionStatus: result.completionStatus,
		});

		// Toast lists Work Arrangement ONLY in required missing and Referral Source ONLY in manual entry
		const toast = buildFillCompleteToast(fillCompleteMsg);
		expect(toast.variant).toBe("warning");
		expect(toast.message).toContain("1 required missing (Work Arrangement)");
		expect(toast.message).toContain("1 needs manual entry (Referral Source)");
		expect(toast.message.match(/Work Arrangement/g)?.length).toBe(1);

		// Tab Queue reason lists Work Arrangement ONLY under Missing required fields and Referral Source ONLY under Needs manual entry
		const store = createLocalStore(createMemoryStorageBackend());
		const chromeApi: QueueChromeApi = {
			tabs: {
				create: async () => ({ id: 100 }),
				group: async () => 500,
			},
			tabGroups: { update: async () => {} },
			alarms: { create: async () => {}, clear: async () => true },
			action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
		};
		const engine = createTabQueueEngine({ store, chromeApi });
		const orchestrator = createBackgroundQueueOrchestrator({
			engine,
			alarms: chromeApi.alarms,
			scanTab: async () => ({
				type: "SCAN_RESULT",
				summary: {
					frameId: 0,
					url: "https://boards.greenhouse.io/acme/jobs/42",
					atsPlatform: "greenhouse",
					company: "Acme",
					role: "Engineer",
					jobKey: "42",
					jobDescription: "",
					fieldCount: 3,
					requiredCount: 2,
					hasFileInput: false,
					hasAttachmentChip: false,
					hasCaptcha: false,
					hasLoginWall: false,
					gateSeverity: "none",
					gateReasons: [],
					fields: [],
				},
			}),
			forwardFillFrame: async () => ({ ok: true }),
		});

		await orchestrator.addUrls(["https://boards.greenhouse.io/acme/jobs/42"]);
		await orchestrator.startQueue();
		await orchestrator.handleTabUpdated(100, { status: "complete" });
		await orchestrator.handleFillComplete(fillCompleteMsg, 100);

		const state = await orchestrator.getState();
		expect(state.items[0]?.status).toBe("needs_user_check");
		expect(state.items[0]?.reason).toContain("Missing required fields (1): Work Arrangement");
		expect(state.items[0]?.reason).toContain("Needs manual entry (1): Referral Source");
		expect(state.items[0]?.reason?.match(/Work Arrangement/g)?.length).toBe(1);
	});
});

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import {
	type FillCompleteMessage,
	FillCompleteMessageSchema,
	FillProgressMessageSchema,
	type PipoMessage,
	ScanResultMessageSchema,
} from "../../src/core/messaging/protocol";
import {
	CandidateProfileSchema,
	type DetectedField,
	DetectedFieldSchema,
	DictionaryStoreSchema,
	ExtensionSettingsSchema,
	type FrameScanSummary,
	FrameScanSummarySchema,
	HistoryStoreSchema,
} from "../../src/core/schema";
import { STORAGE_KEYS, localStore } from "../../src/core/storage";
import { SidePanelApp } from "../../src/entrypoints/sidepanel/SidePanelApp";

type RuntimeMessageListener = (
	message: PipoMessage,
	sender?: chrome.runtime.MessageSender,
	sendResponse?: (response?: unknown) => void,
) => unknown;

type TabActivatedListener = (activeInfo: chrome.tabs.OnActivatedInfo) => void;
type TabUpdatedListener = (
	tabId: number,
	changeInfo: { status?: string; url?: string },
	tab: chrome.tabs.Tab,
) => void;
type StorageChangedListener = (
	changes: Record<string, chrome.storage.StorageChange>,
	areaName: string,
) => void;

function makeField(overrides: Partial<DetectedField> = {}): DetectedField {
	return DetectedFieldSchema.parse({
		fieldId: "f-0-1",
		frameId: 0,
		label: "Why do you want to work here?",
		name: "why_here",
		id: "why_here",
		kind: "textarea",
		required: true,
		filled: false,
		selector: "#why_here",
		...overrides,
	});
}

function makeSummary(
	url: string,
	company: string,
	role: string,
	fields: DetectedField[],
): FrameScanSummary {
	return FrameScanSummarySchema.parse({
		frameId: 0,
		url,
		atsPlatform: "greenhouse",
		company,
		role,
		jobKey: `greenhouse:${company.toLowerCase()}/1`,
		fieldCount: fields.length,
		requiredCount: fields.filter((f) => f.required).length,
		hasFileInput: fields.some((f) => f.kind === "file"),
		hasCaptcha: false,
		fields,
	});
}

function findButtonByText(container: HTMLElement, text: string): HTMLButtonElement {
	const buttons = Array.from(container.querySelectorAll("button"));
	const button = buttons.find((el) => el.textContent?.trim() === text);
	if (!button) {
		const available = buttons.map((b) => b.textContent?.trim()).join(", ");
		throw new Error(`Button "${text}" not found. Available: ${available}`);
	}
	return button;
}

async function flushMicrotasks() {
	await act(async () => {
		await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

describe("SidePanelApp tab-scoped messaging, FieldAssistantCard remount, and FILL_COMPLETE dedup", () => {
	let happyWindow: Window;
	let container: HTMLDivElement;
	let root: Root | null = null;
	let createRootFn: typeof import("react-dom/client").createRoot;

	let activeTab: { id: number; url: string };
	let scanByTabId: Map<number, FrameScanSummary>;
	let runtimeListeners: Set<RuntimeMessageListener>;
	let tabActivatedListeners: Set<TabActivatedListener>;
	let tabUpdatedListeners: Set<TabUpdatedListener>;
	let storageChangedListeners: Set<StorageChangedListener>;
	let customSendMessage: ((message: PipoMessage) => Promise<unknown>) | null;
	let loadProfileCalls: number;
	let loadDictionaryCalls: number;
	let loadHistoryCalls: number;
	let loadSettingsCalls: number;
	let currentSettings: ReturnType<typeof ExtensionSettingsSchema.parse>;

	const originalGlobals = {
		window: globalThis.window,
		document: globalThis.document,
		navigator: globalThis.navigator,
		HTMLElement: globalThis.HTMLElement,
		HTMLInputElement: globalThis.HTMLInputElement,
		HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
		HTMLSelectElement: globalThis.HTMLSelectElement,
		Event: globalThis.Event,
		CSS: globalThis.CSS,
		chrome: (globalThis as Record<string, unknown>).chrome,
		IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
	};

	const originalLocalStore = {
		getProfile: localStore.getProfile,
		setProfile: localStore.setProfile,
		getDictionary: localStore.getDictionary,
		getHistory: localStore.getHistory,
		setHistory: localStore.setHistory,
		getSettings: localStore.getSettings,
	};

	beforeEach(async () => {
		happyWindow = new Window({ url: "https://example.com/sidepanel.html" });
		runtimeListeners = new Set();
		tabActivatedListeners = new Set();
		tabUpdatedListeners = new Set();
		storageChangedListeners = new Set();
		customSendMessage = null;
		loadProfileCalls = 0;
		loadDictionaryCalls = 0;
		loadHistoryCalls = 0;
		loadSettingsCalls = 0;
		currentSettings = ExtensionSettingsSchema.parse({});

		const tabAUrl = "https://boards.greenhouse.io/alpha/jobs/101";
		const tabBUrl = "https://boards.greenhouse.io/beta/jobs/202";
		activeTab = { id: 101, url: tabAUrl };

		scanByTabId = new Map([
			[
				101,
				makeSummary(tabAUrl, "Alpha Corp", "Staff Engineer", [
					makeField({
						fieldId: "f-0-1",
						label: "Why Alpha Corp?",
						filled: false,
						required: true,
					}),
				]),
			],
			[
				202,
				makeSummary(tabBUrl, "Beta Labs", "Frontend Lead", [
					makeField({
						fieldId: "f-0-1",
						label: "Why Beta Labs?",
						filled: false,
						required: true,
					}),
				]),
			],
		]);

		Object.assign(globalThis, {
			window: happyWindow,
			document: happyWindow.document,
			navigator: happyWindow.navigator,
			HTMLElement: happyWindow.HTMLElement,
			HTMLInputElement: happyWindow.HTMLInputElement,
			HTMLTextAreaElement: happyWindow.HTMLTextAreaElement,
			HTMLSelectElement: happyWindow.HTMLSelectElement,
			Event: happyWindow.Event,
			CSS: happyWindow.CSS ?? { escape: (v: string) => v },
			IS_REACT_ACT_ENVIRONMENT: true,
			chrome: {
				tabs: {
					query: async () => [{ id: activeTab.id, url: activeTab.url, active: true }],
					onActivated: {
						addListener: (fn: TabActivatedListener) => tabActivatedListeners.add(fn),
						removeListener: (fn: TabActivatedListener) => tabActivatedListeners.delete(fn),
					},
					onUpdated: {
						addListener: (fn: TabUpdatedListener) => tabUpdatedListeners.add(fn),
						removeListener: (fn: TabUpdatedListener) => tabUpdatedListeners.delete(fn),
					},
				},
				permissions: {
					contains: async () => true,
				},
				storage: {
					onChanged: {
						addListener: (fn: StorageChangedListener) => storageChangedListeners.add(fn),
						removeListener: (fn: StorageChangedListener) => storageChangedListeners.delete(fn),
					},
				},
				runtime: {
					id: "test-extension-id",
					onMessage: {
						addListener: (fn: RuntimeMessageListener) => runtimeListeners.add(fn),
						removeListener: (fn: RuntimeMessageListener) => runtimeListeners.delete(fn),
					},
					getURL: (path: string) => `chrome-extension://test/${path}`,
					sendMessage: async (message: PipoMessage) => {
						if (customSendMessage) {
							return customSendMessage(message);
						}
						if (message.type === "SCAN_FRAME") {
							const targetId = message.tabId ?? activeTab.id;
							const summary = scanByTabId.get(targetId);
							return summary ? { type: "SCAN_RESULT", tabId: targetId, summary } : undefined;
						}
						if (message.type === "ASK_AI_DRAFT") {
							return { ok: true, fieldId: message.fieldId, text: "Custom AI answer" };
						}
						if (message.type === "FILL_SINGLE_FIELD") {
							return { ok: true };
						}
						if (message.type === "READ_FIELD_VALUE") {
							return { ok: true, value: "Custom AI answer" };
						}
						if (message.type === "SAVE_DICTIONARY_ENTRY") {
							return { ok: true };
						}
						return { ok: true };
					},
				},
			},
		});

		const profile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Ada",
				lastName: "Lovelace",
				fullName: "Ada Lovelace",
				email: "ada@example.com",
				phone: "+1-555-0100",
				location: "San Francisco, CA",
				city: "San Francisco",
				state: "CA",
				country: "United States",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
			activeVariantId: "var-primary",
			variants: [
				{
					id: "var-primary",
					name: "Primary Resume",
					fileName: "ada-resume.pdf",
					blobKey: "blob-1",
					mimeType: "application/pdf",
					sizeBytes: 1024,
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		localStore.getProfile = async () => {
			loadProfileCalls += 1;
			return profile;
		};
		localStore.getDictionary = async () => {
			loadDictionaryCalls += 1;
			return DictionaryStoreSchema.parse({});
		};
		localStore.getSettings = async () => {
			loadSettingsCalls += 1;
			return currentSettings;
		};
		localStore.getHistory = async () => {
			loadHistoryCalls += 1;
			return HistoryStoreSchema.parse({ entries: [] });
		};

		const reactDomClient = await import("react-dom/client");
		createRootFn = reactDomClient.createRoot;

		container = document.createElement("div");
		document.body.appendChild(container);
	});

	afterEach(async () => {
		if (root) {
			await act(async () => {
				root?.unmount();
			});
			root = null;
		}
		container.remove();
		await happyWindow.close();

		localStore.getProfile = originalLocalStore.getProfile;
		localStore.setProfile = originalLocalStore.setProfile;
		localStore.getDictionary = originalLocalStore.getDictionary;
		localStore.getHistory = originalLocalStore.getHistory;
		localStore.setHistory = originalLocalStore.setHistory;
		localStore.getSettings = originalLocalStore.getSettings;

		Object.assign(globalThis, originalGlobals);
	});

	async function mountSidePanel() {
		root = createRootFn(container);
		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks();
	}

	async function emitRuntimeMessage(message: PipoMessage, sender?: chrome.runtime.MessageSender) {
		await act(async () => {
			for (const listener of runtimeListeners) {
				listener(message, sender);
			}
		});
		await flushMicrotasks();
	}

	async function switchActiveTab(nextTabId: number, nextUrl: string) {
		activeTab = { id: nextTabId, url: nextUrl };
		await act(async () => {
			for (const listener of tabActivatedListeners) {
				listener({ tabId: nextTabId, windowId: 1 });
			}
		});
		await flushMicrotasks();
	}

	async function emitStorageChanged(
		changes: Record<string, chrome.storage.StorageChange>,
		areaName: string,
	) {
		await act(async () => {
			for (const listener of storageChangedListeners) {
				listener(changes, areaName);
			}
		});
		await flushMicrotasks();
	}

	it("accepts optional tabId on ScanResultMessageSchema and fillRunId on FillCompleteMessageSchema", () => {
		const scanMsg = ScanResultMessageSchema.parse({
			type: "SCAN_RESULT",
			tabId: 101,
			summary: scanByTabId.get(101),
		});
		expect(scanMsg.tabId).toBe(101);

		const fillMsg = FillCompleteMessageSchema.parse({
			type: "FILL_COMPLETE",
			tabId: 101,
			fillRunId: "run-123",
			frameId: 0,
			filledCount: 3,
			totalCount: 3,
			missingFields: [],
			cancelled: false,
			hasCaptcha: false,
		});
		expect(fillMsg.fillRunId).toBe("run-123");
	});

	it("drops SCAN_RESULT, FILL_PROGRESS, and FILL_COMPLETE messages from inactive tabs", async () => {
		await mountSidePanel();
		expect(container.textContent).toContain("Alpha Corp");
		expect(container.textContent).toContain("Why Alpha Corp?");

		const initialHistoryCalls = loadHistoryCalls;

		// Send SCAN_RESULT from inactive Tab B (202) via sender.tab.id
		const tabBSummary = scanByTabId.get(202);
		if (!tabBSummary) throw new Error("Expected Tab B summary");
		await emitRuntimeMessage(
			{ type: "SCAN_RESULT", summary: tabBSummary, editedFieldId: "f-0-1" },
			{ tab: { id: 202 } as chrome.tabs.Tab },
		);

		expect(container.textContent).toContain("Alpha Corp");
		expect(container.textContent).toContain("Why Alpha Corp?");
		expect(container.textContent).not.toContain("Beta Labs");
		expect(container.textContent).not.toContain("Why Beta Labs?");

		// Send FILL_PROGRESS from inactive Tab B via payload tabId
		await emitRuntimeMessage({
			type: "FILL_PROGRESS",
			tabId: 202,
			completed: 2,
			total: 5,
			currentLabel: "Beta Field",
		});
		expect(container.textContent).not.toContain("Beta Field");

		// Send FILL_COMPLETE from inactive Tab B via sender.tab.id
		await emitRuntimeMessage(
			{
				type: "FILL_COMPLETE",
				tabId: 202,
				fillRunId: "run-tab-b",
				frameId: 0,
				filledCount: 5,
				totalCount: 5,
				missingFields: [],
				summary: tabBSummary,
				cancelled: false,
				hasCaptcha: false,
				hasLoginWall: false,
				blockedByGate: false,
			},
			{ tab: { id: 202 } as chrome.tabs.Tab },
		);

		// Zero state change, zero toast, zero store reload
		expect(container.querySelector('[role="status"]:not(.sr-only)')).toBeNull();
		expect(container.textContent).toContain("Alpha Corp");
		expect(container.textContent).not.toContain("Beta Labs");
		expect(loadHistoryCalls).toBe(initialHistoryCalls);
	});

	it("remounts FieldAssistantCard and clears drafts, saved badges, touched indicators, and dismissals on tab switch even when both tabs share f-0-1", async () => {
		currentSettings = ExtensionSettingsSchema.parse({ aiProvider: "ollama" });
		await mountSidePanel();
		expect(container.textContent).toContain("Why Alpha Corp?");

		// Trigger Ask Pipo draft on Tab A's f-0-1 -> sets draftedTextById & sessionTouchedIds ("Redraft")
		const askBtn = findButtonByText(container, "Ask Pipo");
		await act(async () => {
			askBtn.click();
		});
		await flushMicrotasks();
		expect(container.textContent).toContain("Redraft");

		// Push updated scan on Tab A marking f-0-1 filled & edited so "+ Save" and "Dismiss" appear
		const filledTabASummary = makeSummary(
			"https://boards.greenhouse.io/alpha/jobs/101",
			"Alpha Corp",
			"Staff Engineer",
			[
				makeField({
					fieldId: "f-0-1",
					label: "Why Alpha Corp?",
					filled: true,
					required: true,
					currentValue: "Custom AI answer",
				}),
			],
		);
		await emitRuntimeMessage(
			{ type: "SCAN_RESULT", summary: filledTabASummary, editedFieldId: "f-0-1" },
			{ tab: { id: 101 } as chrome.tabs.Tab },
		);
		expect(container.textContent).toContain("+ Save");

		// Save to dictionary -> sets savedStateById["f-0-1"] = "saved"
		const saveBtn = findButtonByText(container, "+ Save");
		await act(async () => {
			saveBtn.click();
		});
		await flushMicrotasks();
		expect(container.textContent).toContain("Saved");

		// Dismiss the field prompt -> sets dismissedIds.add("f-0-1")
		const dismissBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Dismiss field prompt"]',
		);
		expect(dismissBtn).not.toBeNull();
		await act(async () => {
			dismissBtn?.click();
		});
		await flushMicrotasks();

		// Now switch to Tab B which ALSO uses fieldId "f-0-1" (unfilled)
		await switchActiveTab(202, "https://boards.greenhouse.io/beta/jobs/202");

		expect(container.textContent).toContain("Beta Labs");
		expect(container.textContent).toContain("Why Beta Labs?");
		// Drafted ("Redraft") and Saved badges from Tab A must NOT leak to Tab B's f-0-1
		expect(container.textContent).not.toContain("Redraft");
		expect(container.textContent).toContain("Ask Pipo");
		expect(container.querySelector('button[aria-label="Dismiss field prompt"]')).toBeNull();
	});

	it("preserves FieldAssistantCard state during SPA updates on the same canonical URL", async () => {
		currentSettings = ExtensionSettingsSchema.parse({ aiProvider: "ollama" });
		await mountSidePanel();

		const askBtn = findButtonByText(container, "Ask Pipo");
		await act(async () => {
			askBtn.click();
		});
		await flushMicrotasks();
		expect(container.textContent).toContain("Redraft");

		// Simulate SPA hash/tracking update on the same tab & canonical URL
		activeTab = {
			id: 101,
			url: "https://boards.greenhouse.io/alpha/jobs/101?utm_source=linkedin#step-2",
		};
		await act(async () => {
			for (const listener of tabUpdatedListeners) {
				listener(101, { url: activeTab.url }, {
					id: 101,
					url: activeTab.url,
					active: true,
				} as chrome.tabs.Tab);
			}
		});
		await flushMicrotasks();

		// Local draft state ("Redraft") must remain intact because canonical URL did not change
		expect(container.textContent).toContain("Redraft");
	});

	it("guards in-flight scanActiveTab requests so a slow Tab A scan never overwrites Tab B", async () => {
		let resolveTabAScan: ((value: unknown) => void) | null = null;
		const tabASummary = scanByTabId.get(101);
		const tabBSummary = scanByTabId.get(202);
		if (!tabASummary || !tabBSummary) throw new Error("Expected Tab A and B summaries");

		customSendMessage = (message: PipoMessage) => {
			if (message.type === "SCAN_FRAME" && message.tabId === 101) {
				return new Promise((resolve) => {
					resolveTabAScan = resolve;
				});
			}
			if (message.type === "SCAN_FRAME" && message.tabId === 202) {
				return Promise.resolve({ type: "SCAN_RESULT", tabId: 202, summary: tabBSummary });
			}
			return Promise.resolve({ ok: true });
		};

		// Mount on Tab A (its SCAN_FRAME stays in flight)
		await mountSidePanel();
		expect(resolveTabAScan).not.toBeNull();

		// Rapidly switch to Tab B before Tab A's scan resolves
		await switchActiveTab(202, "https://boards.greenhouse.io/beta/jobs/202");
		expect(container.textContent).toContain("Beta Labs");
		expect(container.textContent).toContain("Why Beta Labs?");

		// Now resolve the stale Tab A scan
		await act(async () => {
			resolveTabAScan?.({ type: "SCAN_RESULT", tabId: 101, summary: tabASummary });
		});
		await flushMicrotasks();

		// Tab B must still be displayed; Tab A's stale scan must not overwrite it
		expect(container.textContent).toContain("Beta Labs");
		expect(container.textContent).toContain("Why Beta Labs?");
		expect(container.textContent).not.toContain("Alpha Corp");
	});

	it("deduplicates FILL_COMPLETE across broadcast and sendResponse, relies on onStorageChanged with zero extra loadStores calls, and refreshes scan.fields immediately", async () => {
		const filledSummary = makeSummary(
			"https://boards.greenhouse.io/alpha/jobs/101",
			"Alpha Corp",
			"Staff Engineer",
			[
				makeField({
					fieldId: "f-0-1",
					label: "Why Alpha Corp?",
					filled: true,
					required: true,
					currentValue: "Great mission",
				}),
			],
		);

		const completeMsg: FillCompleteMessage = {
			type: "FILL_COMPLETE",
			tabId: 101,
			fillRunId: "fill-run-unique-1",
			frameId: 0,
			filledCount: 1,
			totalCount: 1,
			missingFields: [],
			summary: filledSummary,
			cancelled: false,
			hasCaptcha: false,
			hasLoginWall: false,
			blockedByGate: false,
		};

		customSendMessage = async (message: PipoMessage) => {
			if (message.type === "SCAN_FRAME") {
				return { type: "SCAN_RESULT", tabId: 101, summary: scanByTabId.get(101) };
			}
			if (message.type === "FILL_FRAME") {
				// Simulate content.ts broadcasting FILL_COMPLETE AND returning it via sendResponse
				for (const listener of runtimeListeners) {
					listener(completeMsg, { tab: { id: 101 } as chrome.tabs.Tab });
				}
				return completeMsg;
			}
			return { ok: true };
		};

		await mountSidePanel();
		expect(container.textContent).toContain("Needs Attention (1)");
		const profileCallsBeforeFill = loadProfileCalls;
		const dictionaryCallsBeforeFill = loadDictionaryCalls;
		const historyCallsBeforeFill = loadHistoryCalls;
		const settingsCallsBeforeFill = loadSettingsCalls;

		const fillBtn = findButtonByText(container, "Fill Page");
		await act(async () => {
			fillBtn.click();
		});
		await flushMicrotasks();

		// Exactly one completion toast
		const toasts = container.querySelectorAll('[role="status"]:not(.sr-only)');
		expect(toasts.length).toBe(1);
		expect(toasts[0]?.textContent).toContain("Filled 1 of 1 fields.");

		// Zero extra loadStores() reads when chrome.storage.onChanged is available
		expect(loadProfileCalls).toBe(profileCallsBeforeFill);
		expect(loadDictionaryCalls).toBe(dictionaryCallsBeforeFill);
		expect(loadHistoryCalls).toBe(historyCallsBeforeFill);
		expect(loadSettingsCalls).toBe(settingsCallsBeforeFill);

		// scan.fields refreshed immediately so filled field left the primary missing list
		expect(container.textContent).toContain("All Required Fields Filled");
		expect(container.textContent).toContain("No unfilled custom fields remaining on this page.");
	});

	it("resets filling and shows a danger toast when FILL_FRAME returns { ok: false, error }, { error }, or a fallback error object", async () => {
		const responses: Array<Record<string, unknown>> = [
			{ ok: false, error: "Background handler error" },
			{ error: "No active tab found." },
			{ ok: false },
		];
		const expectedMessages = [
			"Background handler error",
			"No active tab found.",
			"Failed to start autofill.",
		];
		let fillCallIndex = 0;

		customSendMessage = async (message: PipoMessage) => {
			if (message.type === "SCAN_FRAME") {
				return { type: "SCAN_RESULT", tabId: 101, summary: scanByTabId.get(101) };
			}
			if (message.type === "FILL_FRAME") {
				const res = responses[fillCallIndex];
				fillCallIndex += 1;
				return res;
			}
			return { ok: true };
		};

		await mountSidePanel();

		for (const expectedMessage of expectedMessages) {
			const fillBtn = findButtonByText(container, "Fill Page");
			await act(async () => {
				fillBtn.click();
			});
			await flushMicrotasks();

			// Filling state must recover: progressbar gone and Fill Page button visible again
			expect(
				container.querySelector('[role="progressbar"][aria-label="Autofill progress"]'),
			).toBeNull();
			expect(findButtonByText(container, "Fill Page")).toBeDefined();

			const alertToast = container.querySelector('[role="alert"]');
			expect(alertToast).not.toBeNull();
			expect(alertToast?.textContent).toContain(expectedMessage);
		}
	});

	it("resets filling in finally even when CANCEL_FILL rejects, without clobbering a newly active tab", async () => {
		const fillResolves: Array<(value: unknown) => void> = [];
		const cancelRejects: Array<(reason?: unknown) => void> = [];

		customSendMessage = (message: PipoMessage) => {
			if (message.type === "SCAN_FRAME") {
				const targetId = message.tabId ?? activeTab.id;
				return Promise.resolve({
					type: "SCAN_RESULT",
					tabId: targetId,
					summary: scanByTabId.get(targetId),
				});
			}
			if (message.type === "FILL_FRAME") {
				return new Promise((resolve) => {
					fillResolves.push(resolve);
				});
			}
			if (message.type === "CANCEL_FILL") {
				return new Promise((_resolve, reject) => {
					cancelRejects.push(reject);
				});
			}
			return Promise.resolve({ ok: true });
		};

		await mountSidePanel();

		// Start fill on Tab A -> enters filling state
		const fillBtn = findButtonByText(container, "Fill Page");
		await act(async () => {
			fillBtn.click();
		});
		await flushMicrotasks();
		expect(
			container.querySelector('[role="progressbar"][aria-label="Autofill progress"]'),
		).not.toBeNull();

		// Click Cancel and reject the CANCEL_FILL runtime call
		const cancelBtn = findButtonByText(container, "Cancel");
		await act(async () => {
			cancelBtn.click();
		});
		const firstCancelReject = cancelRejects.shift();
		expect(firstCancelReject).toBeDefined();
		await act(async () => {
			firstCancelReject?.(new Error("Receiving end does not exist."));
		});
		await flushMicrotasks();

		// UI must recover from filling state despite rejection
		expect(
			container.querySelector('[role="progressbar"][aria-label="Autofill progress"]'),
		).toBeNull();
		expect(findButtonByText(container, "Fill Page")).toBeDefined();

		// Now verify stale-tab guard: start fill + cancel on Tab A, switch to Tab B and start filling, then reject Tab A's cancel
		await act(async () => {
			findButtonByText(container, "Fill Page").click();
		});
		await flushMicrotasks();
		await act(async () => {
			findButtonByText(container, "Cancel").click();
		});
		const staleTabACancelReject = cancelRejects.shift();
		expect(staleTabACancelReject).toBeDefined();

		// Switch to Tab B and receive FILL_PROGRESS on Tab B
		await switchActiveTab(202, "https://boards.greenhouse.io/beta/jobs/202");
		await emitRuntimeMessage({
			type: "FILL_PROGRESS",
			tabId: 202,
			completed: 1,
			total: 3,
			currentLabel: "Email",
		});
		expect(
			container.querySelector('[role="progressbar"][aria-label="Autofill progress"]'),
		).not.toBeNull();

		// Reject Tab A's in-flight CANCEL_FILL -> must NOT reset Tab B's filling state
		await act(async () => {
			staleTabACancelReject?.(new Error("Tab closed"));
		});
		await flushMicrotasks();
		expect(
			container.querySelector('[role="progressbar"][aria-label="Autofill progress"]'),
		).not.toBeNull();
		expect(findButtonByText(container, "Cancel")).toBeDefined();

		// Clean up dangling fill promises
		for (const resolveFill of fillResolves) {
			resolveFill({ ok: false });
		}
	});

	it("syncs filling state on active-tab FILL_PROGRESS broadcasts from external triggers and ignores inactive tabs", async () => {
		await mountSidePanel();

		// Initially not filling: Fill Page is shown, progressbar is absent
		expect(findButtonByText(container, "Fill Page")).toBeDefined();
		expect(
			container.querySelector('[role="progressbar"][aria-label="Autofill progress"]'),
		).toBeNull();

		// Inactive-tab FILL_PROGRESS must NOT toggle filling
		await emitRuntimeMessage({
			type: "FILL_PROGRESS",
			tabId: 202,
			completed: 1,
			total: 4,
			currentLabel: "Inactive Tab Field",
		});
		expect(
			container.querySelector('[role="progressbar"][aria-label="Autofill progress"]'),
		).toBeNull();
		expect(findButtonByText(container, "Fill Page")).toBeDefined();

		// Active-tab FILL_PROGRESS from external surface (e.g. Floating Overlay or keyboard shortcut)
		await emitRuntimeMessage(
			{
				type: "FILL_PROGRESS",
				tabId: 101,
				completed: 2,
				total: 5,
				currentLabel: "Full Name",
			},
			{ tab: { id: 101 } as chrome.tabs.Tab },
		);

		// Side Panel should now show progress bar and Cancel button, and hide Fill Page
		const progressBar = container.querySelector(
			'[role="progressbar"][aria-label="Autofill progress"]',
		);
		expect(progressBar).not.toBeNull();
		expect(progressBar?.getAttribute("aria-valuenow")).toBe("40");
		expect(container.textContent).toContain("Filling 2 / 5 fields...");
		expect(container.textContent).toContain("Full Name");
		expect(findButtonByText(container, "Cancel")).toBeDefined();
		const fillPageButtons = Array.from(container.querySelectorAll("button")).filter(
			(b) => b.textContent?.trim() === "Fill Page",
		);
		expect(fillPageButtons.length).toBe(0);

		// FILL_COMPLETE clears filling state back to idle
		await emitRuntimeMessage(
			{
				type: "FILL_COMPLETE",
				tabId: 101,
				fillRunId: "external-run-1",
				frameId: 0,
				filledCount: 5,
				totalCount: 5,
				missingFields: [],
				cancelled: false,
				hasCaptcha: false,
				hasLoginWall: false,
				blockedByGate: false,
			},
			{ tab: { id: 101 } as chrome.tabs.Tab },
		);
		expect(
			container.querySelector('[role="progressbar"][aria-label="Autofill progress"]'),
		).toBeNull();
		expect(findButtonByText(container, "Fill Page")).toBeDefined();
	});

	it("ignores chrome.storage.session and unrelated local storage keys with zero store reads", async () => {
		await mountSidePanel();

		const initialProfile = loadProfileCalls;
		const initialDictionary = loadDictionaryCalls;
		const initialHistory = loadHistoryCalls;
		const initialSettings = loadSettingsCalls;

		// Session storage writes (e.g. elected frame updates, tab cleanup)
		await emitStorageChanged(
			{
				pipoapply_elected_frames: { oldValue: {}, newValue: { "101": { frameId: 0 } } },
				[STORAGE_KEYS.profile]: { oldValue: null, newValue: {} },
			},
			"session",
		);

		// Unrelated local storage keys (queueState, quarantine snapshots)
		await emitStorageChanged(
			{
				[STORAGE_KEYS.queueState]: { oldValue: null, newValue: { status: "running" } },
				"quarantine:profile": { oldValue: null, newValue: {} },
			},
			"local",
		);

		expect(loadProfileCalls).toBe(initialProfile);
		expect(loadDictionaryCalls).toBe(initialDictionary);
		expect(loadHistoryCalls).toBe(initialHistory);
		expect(loadSettingsCalls).toBe(initialSettings);
	});

	it("reloads only matching stores on single-key and multi-key local storage events and updates document theme on settings change", async () => {
		await mountSidePanel();

		const resetCounts = () => {
			loadProfileCalls = 0;
			loadDictionaryCalls = 0;
			loadHistoryCalls = 0;
			loadSettingsCalls = 0;
		};

		// Single-key: profile
		resetCounts();
		await emitStorageChanged({ [STORAGE_KEYS.profile]: { oldValue: null, newValue: {} } }, "local");
		expect(loadProfileCalls).toBe(1);
		expect(loadDictionaryCalls).toBe(0);
		expect(loadHistoryCalls).toBe(0);
		expect(loadSettingsCalls).toBe(0);

		// Single-key: dictionary
		resetCounts();
		await emitStorageChanged(
			{ [STORAGE_KEYS.dictionary]: { oldValue: null, newValue: {} } },
			"local",
		);
		expect(loadProfileCalls).toBe(0);
		expect(loadDictionaryCalls).toBe(1);
		expect(loadHistoryCalls).toBe(0);
		expect(loadSettingsCalls).toBe(0);

		// Single-key: history
		resetCounts();
		await emitStorageChanged({ [STORAGE_KEYS.history]: { oldValue: null, newValue: {} } }, "local");
		expect(loadProfileCalls).toBe(0);
		expect(loadDictionaryCalls).toBe(0);
		expect(loadHistoryCalls).toBe(1);
		expect(loadSettingsCalls).toBe(0);

		// Single-key: settings (also applies document theme)
		resetCounts();
		currentSettings = ExtensionSettingsSchema.parse({ theme: "dark" });
		await emitStorageChanged(
			{ [STORAGE_KEYS.settings]: { oldValue: { theme: "light" }, newValue: { theme: "dark" } } },
			"local",
		);
		expect(loadProfileCalls).toBe(0);
		expect(loadDictionaryCalls).toBe(0);
		expect(loadHistoryCalls).toBe(0);
		expect(loadSettingsCalls).toBe(1);
		expect(document.documentElement.getAttribute("data-theme")).toBe("dark");

		// Multi-key: profile + history (plus unrelated queueState)
		resetCounts();
		await emitStorageChanged(
			{
				[STORAGE_KEYS.profile]: { oldValue: null, newValue: {} },
				[STORAGE_KEYS.history]: { oldValue: null, newValue: {} },
				[STORAGE_KEYS.queueState]: { oldValue: null, newValue: {} },
			},
			"local",
		);
		expect(loadProfileCalls).toBe(1);
		expect(loadDictionaryCalls).toBe(0);
		expect(loadHistoryCalls).toBe(1);
		expect(loadSettingsCalls).toBe(0);
	});

	it("keeps Autofill TabPanel mounted with hidden and tabIndex=-1 when switching to Profile, preserving CoverLetterCard draft/undo history and FieldAssistantCard drafts", async () => {
		currentSettings = ExtensionSettingsSchema.parse({
			aiProvider: "gemini",
			apiKeys: { gemini: "test-gemini-key" },
		});

		const coverLetterDrafts = [
			"First tailored cover letter draft for Alpha Corp.",
			"Second concise cover letter draft for Alpha Corp.",
		];
		let coverLetterIndex = 0;

		customSendMessage = async (message: PipoMessage) => {
			if (message.type === "SCAN_FRAME") {
				const targetId = message.tabId ?? activeTab.id;
				const summary = scanByTabId.get(targetId);
				return summary ? { type: "SCAN_RESULT", tabId: targetId, summary } : undefined;
			}
			if (message.type === "ASK_AI_COVER_LETTER") {
				const text = coverLetterDrafts[coverLetterIndex] ?? coverLetterDrafts[0];
				coverLetterIndex += 1;
				return { ok: true, text };
			}
			if (message.type === "ASK_AI_DRAFT") {
				return { ok: true, fieldId: message.fieldId, text: "Custom AI answer" };
			}
			if (message.type === "FILL_SINGLE_FIELD") {
				return { ok: true };
			}
			return { ok: true };
		};

		await mountSidePanel();

		const autofillPanel = container.querySelector<HTMLElement>("#sidepanel-panel-autofill");
		expect(autofillPanel).not.toBeNull();
		expect(autofillPanel?.hidden).toBe(false);
		expect(autofillPanel?.getAttribute("tabindex")).toBe("0");

		// Generate initial cover letter draft
		await act(async () => {
			findButtonByText(container, "Generate Cover Letter").click();
		});
		await flushMicrotasks();

		const editorBefore = container.querySelector<HTMLTextAreaElement>(
			'textarea[aria-label="Cover letter editor"]',
		);
		expect(editorBefore?.value).toBe(coverLetterDrafts[0]);

		// Switch tone to Concise and regenerate to populate undo history
		await act(async () => {
			findButtonByText(container, "Concise").click();
		});
		await act(async () => {
			findButtonByText(container, "Regenerate").click();
		});
		await flushMicrotasks();

		expect(
			container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Cover letter editor"]')
				?.value,
		).toBe(coverLetterDrafts[1]);
		expect(container.textContent).toContain("Draft replaced.");

		// Trigger Ask Pipo draft in FieldAssistantCard
		await act(async () => {
			findButtonByText(container, "Ask Pipo").click();
		});
		await flushMicrotasks();
		expect(container.textContent).toContain("Redraft");

		// Switch to Profile tab
		const profileTab = container.querySelector<HTMLButtonElement>("#sidepanel-tab-profile");
		expect(profileTab).not.toBeNull();
		await act(async () => {
			profileTab?.click();
		});
		await flushMicrotasks();

		// Profile panel is visible; Autofill panel stays mounted with hidden + tabIndex=-1
		const profilePanel = container.querySelector<HTMLElement>("#sidepanel-panel-profile");
		expect(profilePanel).not.toBeNull();
		expect(profilePanel?.hidden).toBe(false);
		expect(autofillPanel?.isConnected).toBe(true);
		expect(autofillPanel?.hidden).toBe(true);
		expect(autofillPanel?.getAttribute("tabindex")).toBe("-1");

		// Switch back to Autofill tab
		const autofillTab = container.querySelector<HTMLButtonElement>("#sidepanel-tab-autofill");
		expect(autofillTab).not.toBeNull();
		await act(async () => {
			autofillTab?.click();
		});
		await flushMicrotasks();

		// Profile panel unmounts; Autofill panel is visible and interactive again
		expect(container.querySelector("#sidepanel-panel-profile")).toBeNull();
		expect(autofillPanel?.hidden).toBe(false);
		expect(autofillPanel?.getAttribute("tabindex")).toBe("0");

		// Cover letter draft, selected tone, undo history, and field assistant draft are intact
		expect(
			container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Cover letter editor"]')
				?.value,
		).toBe(coverLetterDrafts[1]);
		expect(findButtonByText(container, "Concise").getAttribute("aria-pressed")).toBe("true");
		expect(container.textContent).toContain("Draft replaced.");
		expect(container.textContent).toContain("Redraft");

		// Undo restores the previous draft saved before the tab switch
		await act(async () => {
			findButtonByText(container, "Undo").click();
		});
		await flushMicrotasks();
		expect(
			container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Cover letter editor"]')
				?.value,
		).toBe(coverLetterDrafts[0]);
	});

	it("clears Autofill drafts when switching browser tabs or changing the page URL while Profile tab is active", async () => {
		currentSettings = ExtensionSettingsSchema.parse({
			aiProvider: "gemini",
			apiKeys: { gemini: "test-gemini-key" },
		});

		let coverLetterCounter = 0;
		customSendMessage = async (message: PipoMessage) => {
			if (message.type === "SCAN_FRAME") {
				const targetId = message.tabId ?? activeTab.id;
				const summary = scanByTabId.get(targetId);
				return summary ? { type: "SCAN_RESULT", tabId: targetId, summary } : undefined;
			}
			if (message.type === "ASK_AI_COVER_LETTER") {
				coverLetterCounter += 1;
				return { ok: true, text: `Cover letter draft #${coverLetterCounter}` };
			}
			if (message.type === "ASK_AI_DRAFT") {
				return { ok: true, fieldId: message.fieldId, text: "Custom AI answer" };
			}
			if (message.type === "FILL_SINGLE_FIELD") {
				return { ok: true };
			}
			return { ok: true };
		};

		await mountSidePanel();

		// Populate CoverLetterCard draft + undo history and FieldAssistantCard draft on Tab A
		await act(async () => {
			findButtonByText(container, "Generate Cover Letter").click();
		});
		await flushMicrotasks();
		await act(async () => {
			findButtonByText(container, "Regenerate").click();
		});
		await flushMicrotasks();
		await act(async () => {
			findButtonByText(container, "Ask Pipo").click();
		});
		await flushMicrotasks();
		expect(
			container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Cover letter editor"]')
				?.value,
		).toBe("Cover letter draft #2");
		expect(container.textContent).toContain("Draft replaced.");
		expect(container.textContent).toContain("Redraft");

		// Switch to Profile tab
		await act(async () => {
			container.querySelector<HTMLButtonElement>("#sidepanel-tab-profile")?.click();
		});
		await flushMicrotasks();

		// Switch browser tabs from Tab A (101) to Tab B (202) while Profile is active
		await switchActiveTab(202, "https://boards.greenhouse.io/beta/jobs/202");

		// Return to Autofill tab -> drafts from Tab A must be cleared
		await act(async () => {
			container.querySelector<HTMLButtonElement>("#sidepanel-tab-autofill")?.click();
		});
		await flushMicrotasks();

		expect(container.textContent).toContain("Beta Labs");
		expect(container.textContent).toContain("Why Beta Labs?");
		expect(
			container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Cover letter editor"]'),
		).toBeNull();
		expect(container.textContent).not.toContain("Draft replaced.");
		expect(container.textContent).not.toContain("Redraft");
		expect(container.textContent).toContain("Ask Pipo");

		// Populate drafts on Tab B, then switch to Profile tab
		await act(async () => {
			findButtonByText(container, "Generate Cover Letter").click();
		});
		await flushMicrotasks();
		await act(async () => {
			findButtonByText(container, "Ask Pipo").click();
		});
		await flushMicrotasks();
		expect(
			container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Cover letter editor"]')
				?.value,
		).toBe("Cover letter draft #3");
		expect(container.textContent).toContain("Redraft");

		await act(async () => {
			container.querySelector<HTMLButtonElement>("#sidepanel-tab-profile")?.click();
		});
		await flushMicrotasks();

		// Navigate Tab B to a new canonical job URL while Profile is active
		const nextJobUrl = "https://boards.greenhouse.io/beta/jobs/303";
		activeTab = { id: 202, url: nextJobUrl };
		scanByTabId.set(
			202,
			makeSummary(nextJobUrl, "Beta Labs", "Principal Engineer", [
				makeField({
					fieldId: "f-0-1",
					label: "Why Principal Engineer?",
					filled: false,
					required: true,
				}),
			]),
		);
		await act(async () => {
			for (const listener of tabUpdatedListeners) {
				listener(202, { url: nextJobUrl }, {
					id: 202,
					url: nextJobUrl,
					active: true,
				} as chrome.tabs.Tab);
			}
			await new Promise((resolve) => setTimeout(resolve, 140));
		});
		await flushMicrotasks();

		// Return to Autofill tab -> drafts from the previous URL must be cleared
		await act(async () => {
			container.querySelector<HTMLButtonElement>("#sidepanel-tab-autofill")?.click();
		});
		await flushMicrotasks();

		expect(container.textContent).toContain("Why Principal Engineer?");
		expect(
			container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Cover letter editor"]'),
		).toBeNull();
		expect(container.textContent).not.toContain("Redraft");
		expect(container.textContent).toContain("Ask Pipo");
	});

	it("updates live when a late child iframe pushes fields while Side Panel is on an empty frame 0, preserving top-frame metadata and merged gate", async () => {
		const tabUrl = "https://careers.acme.com/jobs/101";
		activeTab = { id: 101, url: tabUrl };
		scanByTabId.set(
			101,
			FrameScanSummarySchema.parse({
				frameId: 0,
				url: tabUrl,
				atsPlatform: "custom",
				company: "Acme Corp",
				role: "Staff Engineer",
				jobKey: "acme:101",
				fieldCount: 0,
				requiredCount: 0,
				hasFileInput: false,
				hasCaptcha: true,
				hasLoginWall: false,
				gateSeverity: "blocking",
				gateReasons: ["recaptcha"],
				fields: [],
			}),
		);

		await mountSidePanel();
		expect(container.textContent).toContain("No Fields Found");

		const childField = makeField({
			fieldId: "f-42-1",
			frameId: 0,
			label: "Why do you want to join Acme?",
			required: true,
			filled: false,
		});
		const childPush = FrameScanSummarySchema.parse({
			frameId: 0,
			url: "https://boards.greenhouse.io/embed/job_app?for=acme",
			atsPlatform: "greenhouse",
			company: "Greenhouse",
			role: "Application",
			jobKey: "",
			fieldCount: 1,
			requiredCount: 1,
			hasFileInput: false,
			hasCaptcha: false,
			hasLoginWall: false,
			gateSeverity: "none",
			gateReasons: [],
			fields: [childField],
		});

		// Raw non-elected child SCAN_RESULT alone must not locally promote in SidePanelApp
		await act(async () => {
			for (const listener of runtimeListeners) {
				listener(
					{
						type: "SCAN_RESULT",
						tabId: 101,
						summary: childPush,
					},
					{ tab: { id: 101, url: tabUrl } as chrome.tabs.Tab, frameId: 42 },
				);
			}
		});
		await flushMicrotasks();
		expect(container.textContent).not.toContain("Why do you want to join Acme?");

		// Spoofed SYNC_ELECTED_FRAME from a content script (sender.tab set) must be ignored
		await act(async () => {
			for (const listener of runtimeListeners) {
				listener(
					{
						type: "SYNC_ELECTED_FRAME",
						tabId: 101,
						summary: {
							...childPush,
							frameId: 42,
							company: "Acme Corp",
							role: "Staff Engineer",
							jobKey: "acme:101",
						},
					},
					{ tab: { id: 101, url: tabUrl } as chrome.tabs.Tab, frameId: 42 },
				);
			}
		});
		await flushMicrotasks();
		expect(container.textContent).not.toContain("Why do you want to join Acme?");

		// Background-authoritative SYNC_ELECTED_FRAME promotes the side panel to frame 42
		await act(async () => {
			for (const listener of runtimeListeners) {
				listener({
					type: "SYNC_ELECTED_FRAME",
					tabId: 101,
					summary: {
						...childPush,
						frameId: 42,
						company: "Acme Corp",
						role: "Staff Engineer",
						jobKey: "acme:101",
					},
					topFrameGate: {
						hasCaptcha: true,
						hasLoginWall: false,
						gateSeverity: "blocking",
						gateReasons: ["recaptcha"],
					},
				});
			}
		});
		await flushMicrotasks();

		expect(container.textContent).toContain("Why do you want to join Acme?");
		expect(container.textContent).toContain("Acme Corp");
		expect(container.textContent).toContain("Staff Engineer");
		expect(container.textContent).toContain("Autofill Paused");
	});

	it("accepts optional frameId on FillProgressMessageSchema", () => {
		const withoutFrameId = FillProgressMessageSchema.parse({
			type: "FILL_PROGRESS",
			tabId: 101,
			completed: 1,
			total: 3,
			currentLabel: "Email",
		});
		expect(withoutFrameId.frameId).toBeUndefined();

		const withFrameId = FillProgressMessageSchema.parse({
			type: "FILL_PROGRESS",
			tabId: 101,
			frameId: 42,
			completed: 2,
			total: 3,
			currentLabel: "Phone",
		});
		expect(withFrameId.frameId).toBe(42);
	});

	it("promotes child iframe FILL_PROGRESS and FILL_COMPLETE over an empty frame 0 scan, preserving top-frame metadata, gate, missing fields, and undo", async () => {
		const tabUrl = "https://careers.acme.com/jobs/101";
		activeTab = { id: 101, url: tabUrl };
		scanByTabId.set(
			101,
			FrameScanSummarySchema.parse({
				frameId: 0,
				url: tabUrl,
				atsPlatform: "custom",
				company: "Acme Corp",
				role: "Staff Engineer",
				jobKey: "acme:101",
				fieldCount: 0,
				requiredCount: 0,
				hasFileInput: false,
				hasCaptcha: true,
				hasLoginWall: false,
				gateSeverity: "blocking",
				gateReasons: ["recaptcha"],
				fields: [],
			}),
		);

		const sentMessages: PipoMessage[] = [];
		customSendMessage = async (message) => {
			sentMessages.push(message);
			if (message.type === "SCAN_FRAME") {
				const targetTabId = message.tabId ?? activeTab.id;
				const summary = scanByTabId.get(targetTabId);
				return summary ? { type: "SCAN_RESULT", tabId: targetTabId, summary } : undefined;
			}
			if (message.type === "UNDO_LAST_FILL") {
				return { ok: true, restoredCount: 1, totalCount: 1, canUndo: false };
			}
			return undefined;
		};

		await mountSidePanel();
		expect(container.textContent).toContain("No Fields Found");

		await emitRuntimeMessage(
			{
				type: "FILL_PROGRESS",
				tabId: 101,
				frameId: 42,
				completed: 1,
				total: 2,
				currentLabel: "Full Name",
			},
			{ tab: { id: 101, url: tabUrl } as chrome.tabs.Tab, frameId: 42 },
		);

		expect(
			container.querySelector('[role="progressbar"][aria-label="Autofill progress"]'),
		).not.toBeNull();
		expect(container.textContent).toContain("Filling 1 / 2 fields...");
		expect(findButtonByText(container, "Cancel")).toBeDefined();

		const filledChildField = makeField({
			fieldId: "f-42-1",
			frameId: 0,
			label: "Full Name",
			name: "full_name",
			id: "full_name",
			kind: "text",
			required: true,
			filled: true,
			currentValue: "Jane Doe",
			selector: "#full_name",
		});
		const missingChildField = makeField({
			fieldId: "f-42-2",
			frameId: 0,
			label: "Why do you want to join Acme?",
			name: "why_acme",
			id: "why_acme",
			kind: "textarea",
			required: true,
			filled: false,
			selector: "#why_acme",
		});
		const childSummary = FrameScanSummarySchema.parse({
			frameId: 0,
			url: "https://boards.greenhouse.io/embed/job_app?for=acme",
			atsPlatform: "greenhouse",
			company: "Greenhouse",
			role: "Application",
			jobKey: "",
			fieldCount: 2,
			requiredCount: 2,
			hasFileInput: false,
			hasCaptcha: false,
			hasLoginWall: false,
			gateSeverity: "none",
			gateReasons: [],
			fields: [filledChildField, missingChildField],
		});

		await emitRuntimeMessage(
			{
				type: "FILL_COMPLETE",
				tabId: 101,
				fillRunId: "child-empty-top-1",
				frameId: 42,
				filledCount: 1,
				totalCount: 2,
				missingFields: [missingChildField],
				summary: childSummary,
				cancelled: false,
				hasCaptcha: false,
				hasLoginWall: false,
				blockedByGate: false,
				canUndo: true,
				undoableFieldCount: 1,
			},
			{ tab: { id: 101, url: tabUrl } as chrome.tabs.Tab, frameId: 42 },
		);

		// Background broadcasts authoritative SYNC_ELECTED_FRAME after promoting child iframe 42
		await emitRuntimeMessage({
			type: "SYNC_ELECTED_FRAME",
			tabId: 101,
			summary: {
				...childSummary,
				frameId: 42,
				company: "Acme Corp",
				role: "Staff Engineer",
				jobKey: "acme:101",
			},
			topFrameGate: {
				hasCaptcha: true,
				hasLoginWall: false,
				gateSeverity: "blocking",
				gateReasons: ["recaptcha"],
			},
			canUndo: true,
			undoableFieldCount: 1,
		});

		expect(
			container.querySelector('[role="progressbar"][aria-label="Autofill progress"]'),
		).toBeNull();
		expect(container.textContent).toContain("Acme Corp");
		expect(container.textContent).toContain("Staff Engineer");
		expect(container.textContent).toContain("Why do you want to join Acme?");
		expect(container.textContent).toContain("Autofill Paused");

		const undoBtn = findButtonByText(container, "Undo Last Fill");
		expect(undoBtn.disabled).toBe(false);
		await act(async () => {
			undoBtn.click();
		});
		await flushMicrotasks();

		const undoMsg = sentMessages.find((m) => m.type === "UNDO_LAST_FILL");
		expect(undoMsg).toBeDefined();
		if (undoMsg && undoMsg.type === "UNDO_LAST_FILL") {
			expect(undoMsg.frameId).toBe(42);
		}
	});

	it("promotes child iframe FILL_PROGRESS and FILL_COMPLETE over a non-empty frame 0 scan, preserving top-frame gate and metadata", async () => {
		const tabUrl = "https://careers.acme.com/jobs/202";
		activeTab = { id: 101, url: tabUrl };
		scanByTabId.set(
			101,
			FrameScanSummarySchema.parse({
				frameId: 0,
				url: tabUrl,
				atsPlatform: "custom",
				company: "Acme Corp",
				role: "Principal Engineer",
				jobKey: "acme:202",
				fieldCount: 1,
				requiredCount: 0,
				hasFileInput: false,
				hasCaptcha: false,
				hasLoginWall: false,
				gateSeverity: "advisory",
				gateReasons: ["turnstile"],
				fields: [
					makeField({
						fieldId: "f-0-1",
						frameId: 0,
						label: "Newsletter Email",
						name: "newsletter",
						id: "newsletter",
						kind: "text",
						required: false,
						filled: false,
						selector: "#newsletter",
					}),
				],
			}),
		);

		await mountSidePanel();
		expect(findButtonByText(container, "Fill Page")).toBeDefined();

		await emitRuntimeMessage(
			{
				type: "FILL_PROGRESS",
				tabId: 101,
				frameId: 42,
				completed: 2,
				total: 3,
				currentLabel: "LinkedIn Profile",
			},
			{ tab: { id: 101, url: tabUrl } as chrome.tabs.Tab, frameId: 42 },
		);
		expect(
			container.querySelector('[role="progressbar"][aria-label="Autofill progress"]'),
		).not.toBeNull();
		expect(container.textContent).toContain("Filling 2 / 3 fields...");

		const childMissingField = makeField({
			fieldId: "f-42-3",
			frameId: 0,
			label: "Describe a system you architected",
			name: "system_design",
			id: "system_design",
			kind: "textarea",
			required: true,
			filled: false,
			selector: "#system_design",
		});
		const childSummary = FrameScanSummarySchema.parse({
			frameId: 0,
			url: "https://boards.greenhouse.io/embed/job_app?for=acme",
			atsPlatform: "greenhouse",
			company: "Greenhouse",
			role: "Job Application",
			jobKey: "",
			fieldCount: 3,
			requiredCount: 3,
			hasFileInput: false,
			hasCaptcha: false,
			hasLoginWall: false,
			gateSeverity: "none",
			gateReasons: [],
			fields: [
				makeField({
					fieldId: "f-42-1",
					frameId: 0,
					label: "Full Name",
					kind: "text",
					required: true,
					filled: true,
					currentValue: "Jane Doe",
					selector: "#full_name",
				}),
				makeField({
					fieldId: "f-42-2",
					frameId: 0,
					label: "Email",
					kind: "text",
					required: true,
					filled: true,
					currentValue: "jane@example.com",
					selector: "#email",
				}),
				childMissingField,
			],
		});

		await emitRuntimeMessage(
			{
				type: "FILL_COMPLETE",
				tabId: 101,
				fillRunId: "child-nonempty-top-1",
				frameId: 42,
				filledCount: 2,
				totalCount: 3,
				missingFields: [childMissingField],
				summary: childSummary,
				cancelled: false,
				hasCaptcha: false,
				hasLoginWall: false,
				blockedByGate: false,
				canUndo: true,
				undoableFieldCount: 2,
			},
			{ tab: { id: 101, url: tabUrl } as chrome.tabs.Tab, frameId: 42 },
		);

		// Background broadcasts authoritative SYNC_ELECTED_FRAME after promoting child iframe 42
		await emitRuntimeMessage({
			type: "SYNC_ELECTED_FRAME",
			tabId: 101,
			summary: {
				...childSummary,
				frameId: 42,
				company: "Acme Corp",
				role: "Principal Engineer",
				jobKey: "acme:202",
			},
			topFrameGate: {
				hasCaptcha: false,
				hasLoginWall: false,
				gateSeverity: "advisory",
				gateReasons: ["turnstile"],
			},
			canUndo: true,
			undoableFieldCount: 2,
		});

		expect(
			container.querySelector('[role="progressbar"][aria-label="Autofill progress"]'),
		).toBeNull();
		expect(findButtonByText(container, "Fill Page")).toBeDefined();
		expect(findButtonByText(container, "Undo Last Fill")).toBeDefined();
		expect(container.textContent).toContain("Acme Corp");
		expect(container.textContent).toContain("Principal Engineer");
		expect(container.textContent).toContain("Describe a system you architected");
		expect(container.textContent).toContain("Passive Security Check Detected");
	});

	it("clears filling, updates canUndo, and stamps resolvedFrameId onto missingFields when child FILL_COMPLETE omits summary", async () => {
		const tabUrl = "https://careers.acme.com/jobs/303";
		activeTab = { id: 101, url: tabUrl };
		scanByTabId.delete(101);

		const sentMessages: PipoMessage[] = [];
		customSendMessage = async (message) => {
			sentMessages.push(message);
			if (message.type === "SCAN_FRAME") {
				const targetTabId = message.tabId ?? activeTab.id;
				const summary = scanByTabId.get(targetTabId);
				return summary ? { type: "SCAN_RESULT", tabId: targetTabId, summary } : undefined;
			}
			return undefined;
		};

		await mountSidePanel();

		await emitRuntimeMessage(
			{
				type: "FILL_PROGRESS",
				tabId: 101,
				frameId: 42,
				completed: 1,
				total: 2,
				currentLabel: "Email",
			},
			{ tab: { id: 101, url: tabUrl } as chrome.tabs.Tab, frameId: 42 },
		);
		expect(
			container.querySelector('[role="progressbar"][aria-label="Autofill progress"]'),
		).not.toBeNull();

		const missingChildField = makeField({
			fieldId: "f-42-missing",
			frameId: 0,
			label: "Portfolio Link",
			name: "portfolio",
			id: "portfolio",
			kind: "text",
			required: true,
			filled: false,
			selector: "#portfolio",
		});

		await emitRuntimeMessage(
			{
				type: "FILL_COMPLETE",
				tabId: 101,
				fillRunId: "child-no-summary-1",
				frameId: 42,
				filledCount: 1,
				totalCount: 2,
				missingFields: [missingChildField],
				cancelled: false,
				hasCaptcha: false,
				hasLoginWall: false,
				blockedByGate: false,
				canUndo: true,
				undoableFieldCount: 1,
			},
			{ tab: { id: 101, url: tabUrl } as chrome.tabs.Tab, frameId: 42 },
		);

		expect(
			container.querySelector('[role="progressbar"][aria-label="Autofill progress"]'),
		).toBeNull();
		expect(findButtonByText(container, "Fill Page")).toBeDefined();
		expect(findButtonByText(container, "Undo Last Fill")).toBeDefined();
		expect(container.textContent).toContain("Portfolio Link");

		const focusBtn = findButtonByText(container, "Jump to field");
		await act(async () => {
			focusBtn.click();
		});
		await flushMicrotasks();

		const focusMsg = sentMessages.find((m) => m.type === "FOCUS_FIELD");
		expect(focusMsg).toBeDefined();
		if (focusMsg && focusMsg.type === "FOCUS_FIELD") {
			expect(focusMsg.frameId).toBe(42);
			expect(focusMsg.fieldId).toBe("f-42-missing");
		}
	});

	it("exits filling and restores Fill Page without overwriting a valid scan on cancelled or errored child iframe fills", async () => {
		const tabUrl = "https://careers.acme.com/jobs/404";
		activeTab = { id: 101, url: tabUrl };
		scanByTabId.set(
			101,
			makeSummary(tabUrl, "Acme Corp", "Staff Engineer", [
				makeField({
					fieldId: "f-0-1",
					frameId: 0,
					label: "Top Frame Question",
					required: true,
					filled: false,
				}),
			]),
		);

		await mountSidePanel();
		expect(container.textContent).toContain("Top Frame Question");

		// 1. Cancelled child iframe fill
		await emitRuntimeMessage(
			{
				type: "FILL_PROGRESS",
				tabId: 101,
				frameId: 42,
				completed: 1,
				total: 3,
				currentLabel: "Child Field",
			},
			{ tab: { id: 101, url: tabUrl } as chrome.tabs.Tab, frameId: 42 },
		);
		expect(
			container.querySelector('[role="progressbar"][aria-label="Autofill progress"]'),
		).not.toBeNull();

		await emitRuntimeMessage(
			{
				type: "FILL_COMPLETE",
				tabId: 101,
				fillRunId: "child-cancelled-1",
				frameId: 42,
				filledCount: 0,
				totalCount: 3,
				missingFields: [],
				summary: FrameScanSummarySchema.parse({
					frameId: 42,
					url: "https://boards.greenhouse.io/embed/job_app",
					atsPlatform: "greenhouse",
					company: "Other Corp",
					role: "Other Role",
					jobKey: "",
					fieldCount: 1,
					requiredCount: 1,
					hasFileInput: false,
					hasCaptcha: false,
					fields: [
						makeField({
							fieldId: "f-42-cancelled",
							frameId: 42,
							label: "Child Cancelled Question",
							required: true,
							filled: false,
						}),
					],
				}),
				cancelled: true,
				hasCaptcha: false,
				hasLoginWall: false,
				blockedByGate: false,
			},
			{ tab: { id: 101, url: tabUrl } as chrome.tabs.Tab, frameId: 42 },
		);

		expect(
			container.querySelector('[role="progressbar"][aria-label="Autofill progress"]'),
		).toBeNull();
		expect(findButtonByText(container, "Fill Page")).toBeDefined();
		expect(container.textContent).toContain("Top Frame Question");
		expect(container.textContent).not.toContain("Child Cancelled Question");

		// 2. Errored child iframe fill
		await emitRuntimeMessage(
			{
				type: "FILL_PROGRESS",
				tabId: 101,
				frameId: 42,
				completed: 1,
				total: 3,
				currentLabel: "Child Field",
			},
			{ tab: { id: 101, url: tabUrl } as chrome.tabs.Tab, frameId: 42 },
		);
		expect(
			container.querySelector('[role="progressbar"][aria-label="Autofill progress"]'),
		).not.toBeNull();

		await emitRuntimeMessage(
			{
				type: "FILL_COMPLETE",
				tabId: 101,
				fillRunId: "child-errored-1",
				frameId: 42,
				filledCount: 0,
				totalCount: 3,
				missingFields: [],
				cancelled: false,
				hasCaptcha: false,
				hasLoginWall: false,
				blockedByGate: false,
				error: "Embedded iframe detached",
			},
			{ tab: { id: 101, url: tabUrl } as chrome.tabs.Tab, frameId: 42 },
		);

		expect(
			container.querySelector('[role="progressbar"][aria-label="Autofill progress"]'),
		).toBeNull();
		expect(findButtonByText(container, "Fill Page")).toBeDefined();
		expect(container.textContent).toContain("Top Frame Question");
		expect(container.textContent).toContain("Embedded iframe detached");
	});

	it("isolates unrelated sibling iframes during and after a child iframe fill", async () => {
		const tabUrl = "https://careers.acme.com/jobs/505";
		activeTab = { id: 101, url: tabUrl };

		await mountSidePanel();

		// Child frame 42 starts filling
		await emitRuntimeMessage(
			{
				type: "FILL_PROGRESS",
				tabId: 101,
				frameId: 42,
				completed: 1,
				total: 3,
				currentLabel: "Child 42 Field",
			},
			{ tab: { id: 101, url: tabUrl } as chrome.tabs.Tab, frameId: 42 },
		);
		expect(container.textContent).toContain("Child 42 Field");

		// Sibling frame 99 progress must be ignored while frame 42 is filling
		await emitRuntimeMessage(
			{
				type: "FILL_PROGRESS",
				tabId: 101,
				frameId: 99,
				completed: 2,
				total: 2,
				currentLabel: "Sibling 99 Field",
			},
			{ tab: { id: 101, url: tabUrl } as chrome.tabs.Tab, frameId: 99 },
		);
		expect(container.textContent).toContain("Child 42 Field");
		expect(container.textContent).not.toContain("Sibling 99 Field");

		// Sibling frame 99 completion must be ignored while frame 42 is filling
		await emitRuntimeMessage(
			{
				type: "FILL_COMPLETE",
				tabId: 101,
				fillRunId: "sibling-99-during-42",
				frameId: 99,
				filledCount: 2,
				totalCount: 2,
				missingFields: [],
				cancelled: false,
				hasCaptcha: false,
				hasLoginWall: false,
				blockedByGate: false,
			},
			{ tab: { id: 101, url: tabUrl } as chrome.tabs.Tab, frameId: 99 },
		);
		expect(
			container.querySelector('[role="progressbar"][aria-label="Autofill progress"]'),
		).not.toBeNull();

		// Child frame 42 completes and background broadcasts SYNC_ELECTED_FRAME for frame 42
		const frame42Summary = FrameScanSummarySchema.parse({
			frameId: 42,
			url: "https://boards.greenhouse.io/embed/job_app",
			atsPlatform: "greenhouse",
			company: "Greenhouse",
			role: "Application",
			jobKey: "",
			fieldCount: 1,
			requiredCount: 1,
			hasFileInput: false,
			hasCaptcha: false,
			fields: [
				makeField({
					fieldId: "f-42-question",
					frameId: 42,
					label: "Frame 42 Question",
					required: true,
					filled: false,
				}),
			],
		});
		await emitRuntimeMessage(
			{
				type: "FILL_COMPLETE",
				tabId: 101,
				fillRunId: "child-42-complete",
				frameId: 42,
				filledCount: 2,
				totalCount: 3,
				missingFields: [],
				summary: frame42Summary,
				cancelled: false,
				hasCaptcha: false,
				hasLoginWall: false,
				blockedByGate: false,
			},
			{ tab: { id: 101, url: tabUrl } as chrome.tabs.Tab, frameId: 42 },
		);
		await emitRuntimeMessage({
			type: "SYNC_ELECTED_FRAME",
			tabId: 101,
			summary: frame42Summary,
		});
		expect(
			container.querySelector('[role="progressbar"][aria-label="Autofill progress"]'),
		).toBeNull();
		expect(container.textContent).toContain("Frame 42 Question");

		// After promotion to frame 42, sibling frame 99 FILL_PROGRESS and FILL_COMPLETE must be ignored
		await emitRuntimeMessage(
			{
				type: "FILL_PROGRESS",
				tabId: 101,
				frameId: 99,
				completed: 1,
				total: 1,
				currentLabel: "Sibling 99 Later",
			},
			{ tab: { id: 101, url: tabUrl } as chrome.tabs.Tab, frameId: 99 },
		);
		expect(
			container.querySelector('[role="progressbar"][aria-label="Autofill progress"]'),
		).toBeNull();

		await emitRuntimeMessage(
			{
				type: "FILL_COMPLETE",
				tabId: 101,
				fillRunId: "sibling-99-after-42",
				frameId: 99,
				filledCount: 1,
				totalCount: 1,
				missingFields: [],
				summary: FrameScanSummarySchema.parse({
					frameId: 99,
					url: "https://other.example.com/embed",
					atsPlatform: "custom",
					company: "Other Co",
					role: "Other Role",
					jobKey: "",
					fieldCount: 1,
					requiredCount: 1,
					hasFileInput: false,
					hasCaptcha: false,
					fields: [
						makeField({
							fieldId: "f-99-question",
							frameId: 99,
							label: "Sibling 99 Question",
							required: true,
							filled: false,
						}),
					],
				}),
				cancelled: false,
				hasCaptcha: false,
				hasLoginWall: false,
				blockedByGate: false,
			},
			{ tab: { id: 101, url: tabUrl } as chrome.tabs.Tab, frameId: 99 },
		);
		expect(container.textContent).toContain("Frame 42 Question");
		expect(container.textContent).not.toContain("Sibling 99 Question");
	});

	it("coalesces back-to-back loading/url and complete onTabUpdated events into one SCAN_FRAME and debounces rapid SPA url updates", async () => {
		let scanFrameCalls = 0;
		customSendMessage = async (message: PipoMessage) => {
			if (message.type === "SCAN_FRAME") {
				scanFrameCalls += 1;
				const targetId = message.tabId ?? activeTab.id;
				const summary = scanByTabId.get(targetId);
				return summary ? { type: "SCAN_RESULT", tabId: targetId, summary } : undefined;
			}
			return { ok: true };
		};

		await mountSidePanel();
		expect(scanFrameCalls).toBe(1);

		// Standard navigation: loading + url, url while still loading, then complete -> 1 scan total
		const navUrl = "https://boards.greenhouse.io/alpha/jobs/102";
		activeTab = { id: 101, url: navUrl };
		scanFrameCalls = 0;
		await act(async () => {
			for (const listener of tabUpdatedListeners) {
				listener(101, { status: "loading", url: navUrl }, {
					id: 101,
					url: navUrl,
					active: true,
					status: "loading",
				} as chrome.tabs.Tab);
				listener(101, { url: navUrl }, {
					id: 101,
					url: navUrl,
					active: true,
					status: "loading",
				} as chrome.tabs.Tab);
				listener(101, { status: "complete" }, {
					id: 101,
					url: navUrl,
					active: true,
					status: "complete",
				} as chrome.tabs.Tab);
			}
		});
		await flushMicrotasks();
		expect(scanFrameCalls).toBe(1);

		// Non-loading url followed immediately by complete cancels the pending debounce timer -> 1 scan
		const navUrl2 = "https://boards.greenhouse.io/alpha/jobs/103";
		activeTab = { id: 101, url: navUrl2 };
		scanFrameCalls = 0;
		await act(async () => {
			for (const listener of tabUpdatedListeners) {
				listener(101, { url: navUrl2 }, {
					id: 101,
					url: navUrl2,
					active: true,
				} as chrome.tabs.Tab);
				listener(101, { status: "complete" }, {
					id: 101,
					url: navUrl2,
					active: true,
					status: "complete",
				} as chrome.tabs.Tab);
			}
		});
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 140));
		});
		await flushMicrotasks();
		expect(scanFrameCalls).toBe(1);

		// Rapid SPA non-loading url updates coalesce into 1 debounced scan
		scanFrameCalls = 0;
		const spaUrl1 = "https://boards.greenhouse.io/alpha/jobs/103/step-1";
		const spaUrl2 = "https://boards.greenhouse.io/alpha/jobs/103/step-2";
		activeTab = { id: 101, url: spaUrl2 };
		await act(async () => {
			for (const listener of tabUpdatedListeners) {
				listener(101, { url: spaUrl1 }, {
					id: 101,
					url: spaUrl1,
					active: true,
				} as chrome.tabs.Tab);
				listener(101, { url: spaUrl2 }, {
					id: 101,
					url: spaUrl2,
					active: true,
				} as chrome.tabs.Tab);
			}
		});
		expect(scanFrameCalls).toBe(0);
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 140));
		});
		await flushMicrotasks();
		expect(scanFrameCalls).toBe(1);

		// Pending SPA url scan timer is cancelled when switching tabs via onTabActivated
		scanFrameCalls = 0;
		await act(async () => {
			for (const listener of tabUpdatedListeners) {
				listener(101, { url: "https://boards.greenhouse.io/alpha/jobs/103/step-3" }, {
					id: 101,
					url: "https://boards.greenhouse.io/alpha/jobs/103/step-3",
					active: true,
				} as chrome.tabs.Tab);
			}
		});
		await switchActiveTab(202, "https://boards.greenhouse.io/beta/jobs/202");
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 140));
		});
		await flushMicrotasks();
		expect(scanFrameCalls).toBe(1);
	});

	it("falls back to loadStores on FILL_COMPLETE when chrome.storage.onChanged is absent", async () => {
		const mockChrome = (globalThis as { chrome?: { storage?: unknown } }).chrome;
		if (mockChrome) {
			mockChrome.storage = undefined;
		}

		await mountSidePanel();
		const profileCallsBeforeFill = loadProfileCalls;

		await emitRuntimeMessage(
			{
				type: "FILL_COMPLETE",
				tabId: 101,
				fillRunId: "fill-run-fallback-1",
				frameId: 0,
				filledCount: 1,
				totalCount: 1,
				missingFields: [],
				cancelled: false,
				hasCaptcha: false,
				hasLoginWall: false,
				blockedByGate: false,
			},
			{ tab: { id: 101 } as chrome.tabs.Tab },
		);

		expect(loadProfileCalls).toBe(profileCallsBeforeFill + 1);
	});

	it("switches from non-empty frame 0 to child 42 and then higher-scoring child 77 on SYNC_ELECTED_FRAME, routing FILL_FRAME, FOCUS_FIELD, CONFIRM_FIELD_REVIEW, and UNDO_LAST_FILL to the elected child", async () => {
		const tabUrl = "https://careers.acme.com/jobs/808";
		activeTab = { id: 101, url: tabUrl };
		scanByTabId.set(
			101,
			FrameScanSummarySchema.parse({
				frameId: 0,
				url: tabUrl,
				atsPlatform: "custom",
				company: "Acme Corp",
				role: "Staff Engineer",
				jobKey: "acme:808",
				fieldCount: 1,
				requiredCount: 0,
				hasFileInput: false,
				hasCaptcha: false,
				hasLoginWall: false,
				gateSeverity: "none",
				gateReasons: [],
				fields: [
					makeField({
						fieldId: "f-0-search",
						frameId: 0,
						label: "Job Search",
						name: "search",
						id: "search",
						kind: "text",
						required: false,
						filled: false,
						selector: "#search",
					}),
				],
			}),
		);

		const sentMessages: PipoMessage[] = [];
		let fillResponse: FillCompleteMessage | null = null;
		customSendMessage = async (message) => {
			sentMessages.push(message);
			if (message.type === "SCAN_FRAME") {
				const targetTabId = message.tabId ?? activeTab.id;
				const summary = scanByTabId.get(targetTabId);
				return summary ? { type: "SCAN_RESULT", tabId: targetTabId, summary } : undefined;
			}
			if (message.type === "FILL_FRAME") {
				return fillResponse ?? undefined;
			}
			if (message.type === "CONFIRM_FIELD_REVIEW") {
				return { ok: true };
			}
			if (message.type === "UNDO_LAST_FILL") {
				return { ok: true, restoredCount: 1, totalCount: 1, canUndo: false };
			}
			return { ok: true };
		};

		await mountSidePanel();
		expect(container.textContent).toContain("Acme Corp");

		// 1. Background promotes child iframe 42 over non-empty frame 0 with 1 missing + 1 review field
		const child42ReviewField = makeField({
			fieldId: "f-42-review",
			frameId: 42,
			label: "Preferred Location",
			kind: "text",
			required: false,
			filled: true,
			needsReview: true,
			reviewStatus: "pending",
			currentValue: "Remote",
			selector: "#location",
		});
		const child42MissingField = makeField({
			fieldId: "f-42-missing",
			frameId: 42,
			label: "Why Acme?",
			kind: "textarea",
			required: true,
			filled: false,
			selector: "#why_acme",
		});
		const child42Summary = FrameScanSummarySchema.parse({
			frameId: 42,
			url: "https://boards.greenhouse.io/embed/job_app?for=acme",
			atsPlatform: "greenhouse",
			company: "Acme Corp",
			role: "Staff Engineer",
			jobKey: "acme:808",
			fieldCount: 2,
			requiredCount: 1,
			hasFileInput: false,
			hasCaptcha: false,
			hasLoginWall: false,
			gateSeverity: "none",
			gateReasons: [],
			fields: [child42ReviewField, child42MissingField],
		});

		await emitRuntimeMessage({
			type: "SYNC_ELECTED_FRAME",
			tabId: 101,
			summary: child42Summary,
			canUndo: true,
			undoableFieldCount: 1,
		});

		expect(container.textContent).toContain("Why Acme?");
		expect(container.textContent).toContain("Preferred Location");
		expect(container.textContent).toContain("Needs Attention (2)");

		// Click Fill Page -> routes FILL_FRAME to frame 42, deduplicates direct response + broadcast + SYNC_ELECTED_FRAME
		const fillComplete42: FillCompleteMessage = {
			type: "FILL_COMPLETE",
			tabId: 101,
			fillRunId: "dedup-child-42",
			frameId: 42,
			filledCount: 1,
			totalCount: 2,
			missingFields: [child42MissingField],
			summary: child42Summary,
			cancelled: false,
			hasCaptcha: false,
			hasLoginWall: false,
			blockedByGate: false,
			canUndo: true,
			undoableFieldCount: 1,
		};
		fillResponse = fillComplete42;
		const profileCallsBeforeFill = loadProfileCalls;

		await act(async () => {
			findButtonByText(container, "Fill Page").click();
		});
		await flushMicrotasks();

		// Duplicate runtime FILL_COMPLETE + background SYNC_ELECTED_FRAME must not trigger duplicate store reloads
		await emitRuntimeMessage(fillComplete42, {
			tab: { id: 101, url: tabUrl } as chrome.tabs.Tab,
			frameId: 42,
		});
		await emitRuntimeMessage({
			type: "SYNC_ELECTED_FRAME",
			tabId: 101,
			summary: child42Summary,
			canUndo: true,
			undoableFieldCount: 1,
		});
		expect(loadProfileCalls).toBe(profileCallsBeforeFill);

		const fillFrame42Msg = sentMessages.find((m) => m.type === "FILL_FRAME");
		expect(fillFrame42Msg).toBeDefined();
		if (fillFrame42Msg && fillFrame42Msg.type === "FILL_FRAME") {
			expect(fillFrame42Msg.frameId).toBe(42);
		}

		// Click Jump to field -> routes FOCUS_FIELD to frame 42
		await act(async () => {
			findButtonByText(container, "Jump to field").click();
		});
		await flushMicrotasks();
		const focusMsg = sentMessages.find((m) => m.type === "FOCUS_FIELD");
		expect(focusMsg).toBeDefined();
		if (focusMsg && focusMsg.type === "FOCUS_FIELD") {
			expect(focusMsg.frameId).toBe(42);
		}

		// Click Confirm -> routes CONFIRM_FIELD_REVIEW to frame 42
		await act(async () => {
			findButtonByText(container, "Confirm").click();
		});
		await flushMicrotasks();
		const confirmMsg = sentMessages.find((m) => m.type === "CONFIRM_FIELD_REVIEW");
		expect(confirmMsg).toBeDefined();
		if (confirmMsg && confirmMsg.type === "CONFIRM_FIELD_REVIEW") {
			expect(confirmMsg.frameId).toBe(42);
		}

		// Click Undo Last Fill -> routes UNDO_LAST_FILL to frame 42
		await act(async () => {
			findButtonByText(container, "Undo Last Fill").click();
		});
		await flushMicrotasks();
		const undoMsg = sentMessages.find((m) => m.type === "UNDO_LAST_FILL");
		expect(undoMsg).toBeDefined();
		if (undoMsg && undoMsg.type === "UNDO_LAST_FILL") {
			expect(undoMsg.frameId).toBe(42);
		}

		// 2. Second higher-scoring child iframe 77 is promoted by background -> Side Panel switches to frame 77
		const child77Summary = FrameScanSummarySchema.parse({
			frameId: 77,
			url: "https://jobs.lever.co/acme/embed",
			atsPlatform: "lever",
			company: "Acme Corp",
			role: "Staff Engineer",
			jobKey: "acme:808",
			fieldCount: 1,
			requiredCount: 1,
			hasFileInput: false,
			hasCaptcha: false,
			hasLoginWall: false,
			gateSeverity: "none",
			gateReasons: [],
			fields: [
				makeField({
					fieldId: "f-77-1",
					frameId: 77,
					label: "Lever Portfolio Question",
					required: true,
					filled: false,
					selector: "#lever_portfolio",
				}),
			],
		});
		await emitRuntimeMessage({
			type: "SYNC_ELECTED_FRAME",
			tabId: 101,
			summary: child77Summary,
			canUndo: false,
			undoableFieldCount: 0,
		});

		expect(container.textContent).toContain("Lever Portfolio Question");
		expect(container.textContent).not.toContain("Why Acme?");

		sentMessages.length = 0;
		fillResponse = {
			type: "FILL_COMPLETE",
			tabId: 101,
			fillRunId: "fill-child-77",
			frameId: 77,
			filledCount: 1,
			totalCount: 1,
			missingFields: [],
			summary: child77Summary,
			cancelled: false,
			hasCaptcha: false,
			hasLoginWall: false,
			blockedByGate: false,
		};
		await act(async () => {
			findButtonByText(container, "Fill Page").click();
		});
		await flushMicrotasks();

		const fillFrame77Msg = sentMessages.find((m) => m.type === "FILL_FRAME");
		expect(fillFrame77Msg).toBeDefined();
		if (fillFrame77Msg && fillFrame77Msg.type === "FILL_FRAME") {
			expect(fillFrame77Msg.frameId).toBe(77);
		}
	});
});

describe("content.ts FILL_COMPLETE fillRunId and post-fill SCAN_RESULT refresh", () => {
	const originalGlobals = {
		window: globalThis.window,
		document: globalThis.document,
		HTMLElement: globalThis.HTMLElement,
		HTMLInputElement: globalThis.HTMLInputElement,
		HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
		HTMLSelectElement: globalThis.HTMLSelectElement,
		Node: globalThis.Node,
		Event: globalThis.Event,
		CSS: globalThis.CSS,
		CSSStyleSheet: globalThis.CSSStyleSheet,
		chrome: (globalThis as Record<string, unknown>).chrome,
	};

	const originalLocalStore = {
		getProfile: localStore.getProfile,
		getDictionary: localStore.getDictionary,
		getSettings: localStore.getSettings,
	};

	afterEach(() => {
		localStore.getProfile = originalLocalStore.getProfile;
		localStore.getDictionary = originalLocalStore.getDictionary;
		localStore.getSettings = originalLocalStore.getSettings;
		Object.assign(globalThis, originalGlobals);
	});

	it("emits fillRunId on FILL_COMPLETE and pushes a post-fill SCAN_RESULT in finally", async () => {
		const win = new Window({ url: "https://boards.greenhouse.io/alpha/jobs/101" });
		win.document.write(`
			<html><body>
				<form>
					<label for="email">Email *</label>
					<input id="email" name="email" type="email" required />
				</form>
			</body></html>
		`);
		win.document.close();

		const broadcastedMessages: PipoMessage[] = [];
		let contentOnMessage: RuntimeMessageListener | null = null;

		Object.assign(globalThis, {
			window: win,
			document: win.document,
			HTMLElement: win.HTMLElement,
			HTMLInputElement: win.HTMLInputElement,
			HTMLTextAreaElement: win.HTMLTextAreaElement,
			HTMLSelectElement: win.HTMLSelectElement,
			Node: win.Node,
			Event: win.Event,
			CSS: win.CSS ?? { escape: (v: string) => v },
			CSSStyleSheet: win.CSSStyleSheet,
			chrome: {
				runtime: {
					id: "test-ext",
					onMessage: {
						addListener: (fn: RuntimeMessageListener) => {
							contentOnMessage = fn;
						},
					},
					sendMessage: async (msg: PipoMessage) => {
						broadcastedMessages.push(msg);
						return { ok: true };
					},
				},
				storage: {
					onChanged: { addListener: () => {} },
				},
			},
		});

		localStore.getProfile = async () =>
			CandidateProfileSchema.parse({
				personal: {
					firstName: "Ada",
					lastName: "Lovelace",
					fullName: "Ada Lovelace",
					email: "ada@example.com",
					country: "United States",
				},
				workAuthorization: {
					authorizedInUS: true,
					requiresSponsorship: false,
				},
			});
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getSettings = async () =>
			ExtensionSettingsSchema.parse({ showOverlay: false, autoLogOnFill: false });

		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();
		expect(contentOnMessage).not.toBeNull();

		const fillResponse = await new Promise<FillCompleteMessage>((resolve) => {
			contentOnMessage?.(
				{
					type: "FILL_FRAME",
					tabId: 55,
					frameId: 0,
					variantId: null,
					overwriteExisting: false,
					replaceDocuments: false,
				},
				{},
				(res) => resolve(res as FillCompleteMessage),
			);
		});

		// Wait a tick for finally block to finish pushing SCAN_RESULT
		await new Promise((resolve) => setTimeout(resolve, 10));

		expect(fillResponse.type).toBe("FILL_COMPLETE");
		expect(typeof fillResponse.fillRunId).toBe("string");
		expect(fillResponse.fillRunId?.length).toBeGreaterThan(0);

		const completeIndex = broadcastedMessages.findIndex(
			(m): m is FillCompleteMessage => m.type === "FILL_COMPLETE",
		);
		expect(completeIndex).toBeGreaterThanOrEqual(0);
		const broadcastComplete = broadcastedMessages[completeIndex] as FillCompleteMessage | undefined;
		expect(broadcastComplete?.fillRunId).toBe(fillResponse.fillRunId);

		const postFillScan = broadcastedMessages
			.slice(completeIndex + 1)
			.find((m) => m.type === "SCAN_RESULT");
		expect(postFillScan).toBeDefined();
		if (postFillScan?.type === "SCAN_RESULT") {
			expect(postFillScan.tabId).toBe(55);
			expect(postFillScan.summary.fields.some((f) => f.filled)).toBe(true);
		}

		await win.close();
	});
});

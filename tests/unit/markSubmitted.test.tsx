import { afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import type { PipoMessage } from "../../src/core/messaging/protocol";
import {
	type ApplicationHistoryEntry,
	ApplicationHistoryEntrySchema,
	CandidateProfileSchema,
	DictionaryStoreSchema,
	ExtensionSettingsSchema,
	type FrameScanSummary,
	FrameScanSummarySchema,
	type HistoryStore,
	HistoryStoreSchema,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";
import { SidePanelApp } from "../../src/entrypoints/sidepanel/SidePanelApp";

type BackgroundMessageListener = (
	message: unknown,
	sender: chrome.runtime.MessageSender,
	sendResponse: (response?: unknown) => void,
) => boolean | undefined;

let backgroundOnMessage: BackgroundMessageListener | null = null;

function dispatchToBackground(
	message: unknown,
	sender: chrome.runtime.MessageSender = {},
): Promise<unknown> {
	return new Promise((resolve, reject) => {
		if (!backgroundOnMessage) {
			reject(new Error("Background onMessage listener was not registered."));
			return;
		}
		const handled = backgroundOnMessage(message, sender, (response) => {
			resolve(response);
		});
		if (!handled) {
			resolve(undefined);
		}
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

describe("Mark Submitted on unlogged, logged, failed, and deleted pages", () => {
	let happyWindow: Window;
	let container: HTMLDivElement;
	let root: Root | null = null;
	let createRootFn: typeof import("react-dom/client").createRoot;

	let historyState: HistoryStore;
	let getHistoryCalls: number;
	let sentMessages: PipoMessage[];
	let activeTabUrl: string;
	let activeScanSummary: FrameScanSummary | null;
	let customSendMessage: ((message: PipoMessage) => Promise<unknown>) | null;

	const originalGlobals = {
		window: globalThis.window,
		document: globalThis.document,
		navigator: globalThis.navigator,
		HTMLElement: globalThis.HTMLElement,
		HTMLInputElement: globalThis.HTMLInputElement,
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

	beforeAll(async () => {
		const noop = () => {};
		(globalThis as Record<string, unknown>).chrome = {
			runtime: {
				onInstalled: { addListener: noop },
				onConnect: { addListener: noop },
				onMessage: {
					addListener: (listener: BackgroundMessageListener) => {
						backgroundOnMessage = listener;
					},
					removeListener: noop,
				},
				getURL: (path: string) => `chrome-extension://test/${path}`,
			},
			tabs: {
				onUpdated: { addListener: noop, removeListener: noop },
				onRemoved: { addListener: noop, removeListener: noop },
				onActivated: { addListener: noop, removeListener: noop },
				query: async () => [],
			},
			alarms: {
				onAlarm: { addListener: noop },
			},
			storage: {
				onChanged: { addListener: noop, removeListener: noop },
			},
		};
		const { handleBackgroundMessage } = await import("../../src/entrypoints/background");
		backgroundOnMessage = backgroundOnMessage ?? handleBackgroundMessage;
	});

	beforeEach(async () => {
		happyWindow = new Window({ url: "https://example.com/sidepanel.html" });
		historyState = HistoryStoreSchema.parse({ entries: [] });
		getHistoryCalls = 0;
		sentMessages = [];
		activeTabUrl = "https://boards.greenhouse.io/acme/jobs/123456";
		activeScanSummary = FrameScanSummarySchema.parse({
			frameId: 0,
			url: activeTabUrl,
			atsPlatform: "greenhouse",
			company: "Acme Corp",
			role: "Senior Software Engineer",
			jobKey: "greenhouse:acme/123456",
			fieldCount: 4,
			requiredCount: 2,
			hasFileInput: true,
			hasCaptcha: false,
			fields: [],
		});
		customSendMessage = null;

		const noop = () => {};
		Object.assign(globalThis, {
			window: happyWindow,
			document: happyWindow.document,
			navigator: happyWindow.navigator,
			HTMLElement: happyWindow.HTMLElement,
			HTMLInputElement: happyWindow.HTMLInputElement,
			Event: happyWindow.Event,
			CSS: happyWindow.CSS ?? { escape: (v: string) => v },
			IS_REACT_ACT_ENVIRONMENT: true,
			chrome: {
				tabs: {
					query: async () => [{ id: 42, url: activeTabUrl, active: true }],
					onActivated: { addListener: noop, removeListener: noop },
					onUpdated: { addListener: noop, removeListener: noop },
				},
				permissions: {
					contains: async () => true,
				},
				storage: {
					onChanged: { addListener: noop, removeListener: noop },
				},
				runtime: {
					onMessage: { addListener: noop, removeListener: noop },
					getURL: (path: string) => `chrome-extension://test/${path}`,
					sendMessage: async (message: PipoMessage) => {
						sentMessages.push(message);
						if (message.type === "SCAN_FRAME") {
							return activeScanSummary
								? { type: "SCAN_RESULT", summary: activeScanSummary }
								: undefined;
						}
						if (customSendMessage) {
							return customSendMessage(message);
						}
						return dispatchToBackground(message);
					},
				},
			},
		});

		const profile = CandidateProfileSchema.parse({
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

		localStore.getProfile = async () => profile;
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});
		localStore.getHistory = async () => {
			getHistoryCalls += 1;
			return structuredClone(historyState);
		};
		localStore.setHistory = async (next: HistoryStore) => {
			historyState = structuredClone(next);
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

	it("logs a new submitted entry via LOG_APPLICATION when clicking Mark Submitted on an unlogged page", async () => {
		await mountSidePanel();

		expect(container.textContent).toContain("Not Logged");
		const button = findButtonByText(container, "Mark Submitted");
		expect(button.disabled).toBe(false);

		await act(async () => {
			button.click();
		});
		await flushMicrotasks();

		const logMsg = sentMessages.find((m) => m.type === "LOG_APPLICATION");
		expect(logMsg).toEqual({
			type: "LOG_APPLICATION",
			url: activeTabUrl,
			company: "Acme Corp",
			role: "Senior Software Engineer",
			atsPlatform: "greenhouse",
			jobKey: "greenhouse:acme/123456",
			resumeVariantId: "var-primary",
			status: "submitted",
		});
		expect(sentMessages.some((m) => m.type === "UPDATE_APPLICATION_STATUS")).toBe(false);

		expect(historyState.entries).toHaveLength(1);
		expect(historyState.entries[0]?.status).toBe("submitted");
		expect(historyState.entries[0]?.company).toBe("Acme Corp");
		expect(historyState.entries[0]?.role).toBe("Senior Software Engineer");
		expect(historyState.entries[0]?.resumeVariantId).toBe("var-primary");

		expect(container.textContent).toContain("Submitted");
		expect(findButtonByText(container, "Mark Submitted").disabled).toBe(true);
		const toast = container.querySelector('[role="status"]');
		expect(toast?.textContent).toContain("Marked application as Submitted.");
	});

	it("falls back to empty company/role and extracts URL metadata when scan is null on an unlogged page", async () => {
		activeScanSummary = null;
		await mountSidePanel();

		const button = findButtonByText(container, "Mark Submitted");
		expect(button.disabled).toBe(false);

		await act(async () => {
			button.click();
		});
		await flushMicrotasks();

		const logMsg = sentMessages.find((m) => m.type === "LOG_APPLICATION");
		expect(logMsg).toEqual({
			type: "LOG_APPLICATION",
			url: activeTabUrl,
			company: "",
			role: "",
			atsPlatform: "custom",
			jobKey: "",
			resumeVariantId: "var-primary",
			status: "submitted",
		});

		expect(historyState.entries).toHaveLength(1);
		expect(historyState.entries[0]?.status).toBe("submitted");
		expect(historyState.entries[0]?.atsPlatform).toBe("greenhouse");
		expect(historyState.entries[0]?.jobKey).toBe("greenhouse:123456");
		expect(historyState.entries[0]?.canonicalUrl).toBe(
			"https://boards.greenhouse.io/acme/jobs/123456",
		);
		expect(container.textContent).toContain("Submitted");
	});

	it("updates an already logged entry via UPDATE_APPLICATION_STATUS without creating duplicates", async () => {
		const existing: ApplicationHistoryEntry = ApplicationHistoryEntrySchema.parse({
			id: "entry-existing-1",
			canonicalUrl: "https://boards.greenhouse.io/acme/jobs/123456",
			rawUrl: activeTabUrl,
			jobKey: "greenhouse:acme/123456",
			roleFingerprint: "acme corp|senior software engineer",
			company: "Acme Corp",
			role: "Senior Software Engineer",
			atsPlatform: "greenhouse",
			resumeVariantId: "var-primary",
			status: "filled",
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
		});
		historyState = HistoryStoreSchema.parse({ entries: [existing] });

		await mountSidePanel();

		expect(container.textContent).toContain("Filled");
		const button = findButtonByText(container, "Mark Submitted");
		expect(button.disabled).toBe(false);

		await act(async () => {
			button.click();
		});
		await flushMicrotasks();

		const updateMsg = sentMessages.find((m) => m.type === "UPDATE_APPLICATION_STATUS");
		expect(updateMsg).toEqual({
			type: "UPDATE_APPLICATION_STATUS",
			entryId: "entry-existing-1",
			url: activeTabUrl,
			status: "submitted",
		});
		expect(sentMessages.some((m) => m.type === "LOG_APPLICATION")).toBe(false);

		expect(historyState.entries).toHaveLength(1);
		expect(historyState.entries[0]?.id).toBe("entry-existing-1");
		expect(historyState.entries[0]?.status).toBe("submitted");

		expect(container.textContent).toContain("Submitted");
		expect(findButtonByText(container, "Mark Submitted").disabled).toBe(true);
		const toast = container.querySelector('[role="status"]');
		expect(toast?.textContent).toContain("Marked application as Submitted.");
	});

	it("shows a danger toast and skips store reload when background returns { ok: false }", async () => {
		customSendMessage = async () => ({ ok: false, error: "Storage write failed." });
		await mountSidePanel();

		const historyCallsBeforeClick = getHistoryCalls;
		const button = findButtonByText(container, "Mark Submitted");

		await act(async () => {
			button.click();
		});
		await flushMicrotasks();

		expect(getHistoryCalls).toBe(historyCallsBeforeClick);
		expect(container.querySelector('[role="status"]:not(.sr-only)')).toBeNull();
		const alertToast = container.querySelector('[role="alert"]');
		expect(alertToast?.textContent).toContain("Storage write failed.");
		expect(container.textContent).toContain("Not Logged");
	});

	it("shows a danger toast when chrome.runtime.sendMessage rejects", async () => {
		customSendMessage = async () => {
			throw new Error("Extension context invalidated.");
		};
		await mountSidePanel();

		const historyCallsBeforeClick = getHistoryCalls;
		const button = findButtonByText(container, "Mark Submitted");

		await act(async () => {
			button.click();
		});
		await flushMicrotasks();

		expect(getHistoryCalls).toBe(historyCallsBeforeClick);
		const alertToast = container.querySelector('[role="alert"]');
		expect(alertToast?.textContent).toContain("Extension context invalidated.");
		expect(container.textContent).toContain("Not Logged");
	});

	it("shows a danger toast and does not create an entry when the matched entry was deleted before clicking Mark Submitted", async () => {
		const existing: ApplicationHistoryEntry = ApplicationHistoryEntrySchema.parse({
			id: "entry-deleted-1",
			canonicalUrl: "https://boards.greenhouse.io/acme/jobs/123456",
			rawUrl: activeTabUrl,
			jobKey: "greenhouse:acme/123456",
			roleFingerprint: "acme corp|senior software engineer",
			company: "Acme Corp",
			role: "Senior Software Engineer",
			atsPlatform: "greenhouse",
			resumeVariantId: "var-primary",
			status: "filled",
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
		});
		historyState = HistoryStoreSchema.parse({ entries: [existing] });

		await mountSidePanel();

		// Simulate the user deleting the entry in the Dashboard before clicking Mark Submitted.
		historyState = HistoryStoreSchema.parse({ entries: [] });
		const historyCallsBeforeClick = getHistoryCalls;

		const button = findButtonByText(container, "Mark Submitted");
		await act(async () => {
			button.click();
		});
		await flushMicrotasks();

		expect(sentMessages.some((m) => m.type === "UPDATE_APPLICATION_STATUS")).toBe(true);
		expect(historyState.entries).toHaveLength(0);
		// Background called getHistory once; SidePanelApp should NOT have called loadStores() on failure.
		expect(getHistoryCalls).toBe(historyCallsBeforeClick + 1);
		expect(container.querySelector('[role="status"]:not(.sr-only)')).toBeNull();
		const alertToast = container.querySelector('[role="alert"]');
		expect(alertToast?.textContent).toContain("No matching application entry found.");
	});

	it("disables Mark Submitted on unsupported URLs like chrome://extensions", async () => {
		activeTabUrl = "chrome://extensions";
		activeScanSummary = null;

		await mountSidePanel();

		const button = findButtonByText(container, "Mark Submitted");
		expect(button.disabled).toBe(true);
	});

	it("keeps UPDATE_APPLICATION_STATUS non-creating for passive confirmation on unlogged pages", async () => {
		const response = (await dispatchToBackground({
			type: "UPDATE_APPLICATION_STATUS",
			url: "https://example.com/unrelated-thank-you",
			status: "submitted",
		})) as { ok: boolean; error?: string };

		expect(response).toEqual({
			ok: false,
			error: "No matching application entry found.",
		});
		expect(historyState.entries).toHaveLength(0);
	});
});

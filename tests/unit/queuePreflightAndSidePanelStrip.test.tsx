import { afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import type { PipoMessage } from "../../src/core/messaging/protocol";
import { evaluateQueueStartPreflight } from "../../src/core/queue";
import {
	type CandidateProfile,
	CandidateProfileSchema,
	DictionaryStoreSchema,
	type ExtensionSettings,
	ExtensionSettingsSchema,
	type FrameScanSummary,
	FrameScanSummarySchema,
	type HistoryStore,
	HistoryStoreSchema,
	type QueueState,
	QueueStateSchema,
} from "../../src/core/schema";
import { STORAGE_KEYS, localStore } from "../../src/core/storage";
import { SidePanelApp } from "../../src/entrypoints/sidepanel/SidePanelApp";
import {
	findMatchingQueueItem,
	findNextQueueItem,
	isQueueSessionActive,
} from "../../src/entrypoints/sidepanel/queueSession";
import { TabQueueView } from "../../src/features/queue/components/TabQueueView";

type BackgroundMessageListener = (
	message: unknown,
	sender: chrome.runtime.MessageSender,
	sendResponse: (response?: unknown) => void,
) => boolean | undefined;

type StorageChangeListener = (
	changes: Record<string, chrome.storage.StorageChange>,
	areaName: string,
) => void;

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

function makeReadyProfile(): CandidateProfile {
	return CandidateProfileSchema.parse({
		personal: {
			firstName: "Alex",
			lastName: "Morgan",
			email: "alex.morgan@example.com",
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
				name: "Frontend Resume",
				fileName: "Frontend_Resume_2026.pdf",
				blobKey: "blob-1",
				mimeType: "application/pdf",
				sizeBytes: 2048,
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			},
		],
	});
}

function makeAllDisabledSettings(): ExtensionSettings {
	return ExtensionSettingsSchema.parse({
		autofillCategories: {
			contactPersonal: false,
			experienceEducation: false,
			documents: false,
			workAuthEeo: false,
			customQa: false,
		},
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

async function flushMicrotasks(rounds = 3) {
	for (let i = 0; i < rounds; i += 1) {
		await act(async () => {
			await Promise.resolve();
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
	}
}

describe("Queue preflight helper and Side Panel queue session helpers", () => {
	it("blocks incomplete profile and zero active categories with plain user-facing copy", () => {
		const incomplete = evaluateQueueStartPreflight({
			profile: CandidateProfileSchema.parse({}),
			settings: ExtensionSettingsSchema.parse({}),
		});
		expect(incomplete.canStart).toBe(false);
		expect(incomplete.blocker).toBe("profile_incomplete");
		expect(incomplete.targetSection).toBe("profile");
		expect(incomplete.actionLabel).toBe("Complete Profile");
		expect(incomplete.message).toContain("Complete your profile before starting the queue");
		expect(incomplete.message).not.toMatch(/QUEUE_START|FILL_FRAME|needs_user_check/);

		const noCategories = evaluateQueueStartPreflight({
			profile: makeReadyProfile(),
			settings: makeAllDisabledSettings(),
		});
		expect(noCategories.canStart).toBe(false);
		expect(noCategories.blocker).toBe("no_active_categories");
		expect(noCategories.targetSection).toBe("settings");
		expect(noCategories.actionLabel).toBe("Open Autofill Settings");
		expect(noCategories.message).not.toMatch(/QUEUE_START|FILL_FRAME|needs_user_check/);

		const ready = evaluateQueueStartPreflight({
			profile: makeReadyProfile(),
			settings: ExtensionSettingsSchema.parse({}),
		});
		expect(ready.canStart).toBe(true);
		expect(ready.blocker).toBeNull();
	});

	it("matches active tab and picks next ready or pending queued item", () => {
		const state = QueueStateSchema.parse({
			status: "running",
			activeIndex: 1,
			items: [
				{
					id: "q-1",
					url: "https://boards.greenhouse.io/acme/jobs/1",
					canonicalUrl: "https://boards.greenhouse.io/acme/jobs/1",
					tabId: 10,
					status: "submitted",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
				{
					id: "q-2",
					url: "https://boards.greenhouse.io/acme/jobs/2",
					canonicalUrl: "https://boards.greenhouse.io/acme/jobs/2",
					tabId: 42,
					status: "filled",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
				{
					id: "q-3",
					url: "https://boards.greenhouse.io/acme/jobs/3",
					canonicalUrl: "https://boards.greenhouse.io/acme/jobs/3",
					tabId: 43,
					status: "pending",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
				{
					id: "q-4",
					url: "https://boards.greenhouse.io/acme/jobs/4",
					canonicalUrl: "https://boards.greenhouse.io/acme/jobs/4",
					tabId: 44,
					status: "filled",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		expect(isQueueSessionActive(state)).toBe(true);
		expect(isQueueSessionActive(QueueStateSchema.parse({ status: "idle" }))).toBe(false);

		const match = findMatchingQueueItem(state, {
			tabId: 42,
			url: "https://boards.greenhouse.io/acme/jobs/2",
		});
		expect(match?.item.id).toBe("q-2");
		expect(match?.index).toBe(1);

		// Prefers ready ("filled") item q-4 over pending q-3 when advancing from q-2
		const nextReady = findNextQueueItem(state, "q-2");
		expect(nextReady?.id).toBe("q-4");
	});
});

describe("TabQueueView preflight gate, background QUEUE_START gate, and SidePanelApp queue strip", () => {
	let happyWindow: Window;
	let container: HTMLDivElement;
	let root: Root | null = null;
	let createRootFn: typeof import("react-dom/client").createRoot;

	let profileState: CandidateProfile;
	let settingsState: ExtensionSettings;
	let historyState: HistoryStore;
	let queueState: QueueState;
	let activeTabUrl: string;
	let activeScanSummary: FrameScanSummary | null;
	let sentMessages: PipoMessage[];
	let createdTabs: Array<{ url: string; active?: boolean }>;
	let updatedTabs: Array<{ tabId: number; active?: boolean }>;
	let storageListeners: Set<StorageChangeListener>;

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
		getQueueState: localStore.getQueueState,
		setQueueState: localStore.setQueueState,
		getSettings: localStore.getSettings,
		setSettings: localStore.setSettings,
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
		profileState = makeReadyProfile();
		settingsState = ExtensionSettingsSchema.parse({});
		historyState = HistoryStoreSchema.parse({ entries: [] });
		queueState = QueueStateSchema.parse({});
		activeTabUrl = "https://boards.greenhouse.io/acme/jobs/202";
		activeScanSummary = FrameScanSummarySchema.parse({
			frameId: 0,
			url: activeTabUrl,
			atsPlatform: "greenhouse",
			company: "Acme Corp",
			role: "Senior Frontend Engineer",
			jobKey: "greenhouse:acme/202",
			fieldCount: 4,
			requiredCount: 2,
			hasFileInput: true,
			hasCaptcha: false,
			fields: [],
		});
		sentMessages = [];
		createdTabs = [];
		updatedTabs = [];
		storageListeners = new Set();

		const noop = () => {};
		let nextCreatedTabId = 200;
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
					create: async (props: { url: string; active?: boolean }) => {
						createdTabs.push(props);
						return { id: nextCreatedTabId++ };
					},
					update: async (tabId: number, props: { active?: boolean }) => {
						updatedTabs.push({ tabId, active: props.active });
						return { id: tabId };
					},
					group: async () => 501,
					onActivated: { addListener: noop, removeListener: noop },
					onUpdated: { addListener: noop, removeListener: noop },
				},
				tabGroups: {
					update: async () => {},
				},
				permissions: {
					contains: async () => true,
				},
				storage: {
					onChanged: {
						addListener: (fn: StorageChangeListener) => storageListeners.add(fn),
						removeListener: (fn: StorageChangeListener) => storageListeners.delete(fn),
					},
				},
				action: {
					setBadgeText: async () => {},
					setBadgeBackgroundColor: async () => {},
					setTitle: async () => {},
				},
				alarms: {
					create: async () => {},
					clear: async () => true,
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
						return dispatchToBackground(message);
					},
				},
			},
		});

		localStore.getProfile = async () => structuredClone(profileState);
		localStore.setProfile = async (next: CandidateProfile) => {
			profileState = structuredClone(next);
		};
		localStore.getSettings = async () => structuredClone(settingsState);
		localStore.setSettings = async (next: ExtensionSettings) => {
			settingsState = structuredClone(next);
		};
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => structuredClone(historyState);
		localStore.setHistory = async (next: HistoryStore) => {
			historyState = structuredClone(next);
		};
		localStore.getQueueState = async () => structuredClone(queueState);
		localStore.setQueueState = async (next: QueueState) => {
			queueState = structuredClone(next);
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
		Object.assign(localStore, originalLocalStore);
		await happyWindow.close();
		Object.assign(globalThis, originalGlobals);
	});

	it("blocks QUEUE_START in background.ts without opening any tabs when profile is incomplete or zero categories are active", async () => {
		queueState = QueueStateSchema.parse({
			status: "idle",
			items: [
				{
					id: "q-1",
					url: "https://boards.greenhouse.io/acme/jobs/101",
					canonicalUrl: "https://boards.greenhouse.io/acme/jobs/101",
					status: "pending",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		// 1. Incomplete profile
		profileState = CandidateProfileSchema.parse({});
		const profileBlocked = (await dispatchToBackground({ type: "QUEUE_START" })) as {
			ok: boolean;
			blocked?: boolean;
			blocker?: string;
			error?: string;
		};
		expect(profileBlocked.ok).toBe(false);
		expect(profileBlocked.blocked).toBe(true);
		expect(profileBlocked.blocker).toBe("profile_incomplete");
		expect(profileBlocked.error).toContain("Complete your profile");
		expect(createdTabs).toHaveLength(0);
		expect(queueState.status).toBe("idle");

		// 2. Zero active autofill categories
		profileState = makeReadyProfile();
		settingsState = makeAllDisabledSettings();
		const categoryBlocked = (await dispatchToBackground({ type: "QUEUE_START" })) as {
			ok: boolean;
			blocked?: boolean;
			blocker?: string;
			error?: string;
		};
		expect(categoryBlocked.ok).toBe(false);
		expect(categoryBlocked.blocked).toBe(true);
		expect(categoryBlocked.blocker).toBe("no_active_categories");
		expect(categoryBlocked.error).toContain("autofill category");
		expect(createdTabs).toHaveLength(0);
		expect(queueState.status).toBe("idle");

		// 3. Ready profile + active categories -> starts cleanly and opens tab
		settingsState = ExtensionSettingsSchema.parse({});
		const started = (await dispatchToBackground({ type: "QUEUE_START" })) as {
			ok: boolean;
			state?: QueueState;
		};
		expect(started.ok).toBe(true);
		expect(started.state?.status).toBe("running");
		expect(createdTabs).toHaveLength(1);
	});

	it("disables Start in TabQueueView, navigates via preflight CTA, and enables Start live when fixed", async () => {
		profileState = CandidateProfileSchema.parse({});
		queueState = QueueStateSchema.parse({
			status: "idle",
			items: [
				{
					id: "q-1",
					url: "https://boards.greenhouse.io/acme/jobs/101",
					canonicalUrl: "https://boards.greenhouse.io/acme/jobs/101",
					status: "pending",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		const navigatedTo: string[] = [];
		root = createRootFn(container);
		await act(async () => {
			root?.render(<TabQueueView onNavigate={(section) => navigatedTo.push(section)} />);
		});
		await flushMicrotasks();

		const banner = container.querySelector('[data-testid="queue-preflight-banner"]');
		expect(banner).not.toBeNull();
		expect(banner?.textContent).toContain("Complete your profile before starting the queue");
		expect(findButtonByText(container, "Start").disabled).toBe(true);

		// Click Complete Profile CTA -> invokes Dashboard navigation callback
		await act(async () => {
			findButtonByText(container, "Complete Profile").click();
		});
		expect(navigatedTo).toEqual(["profile"]);

		// Fix profile live via storage.onChanged, but disable all categories
		profileState = makeReadyProfile();
		settingsState = makeAllDisabledSettings();
		await act(async () => {
			for (const listener of storageListeners) {
				listener(
					{
						[STORAGE_KEYS.profile]: { newValue: profileState },
						[STORAGE_KEYS.settings]: { newValue: settingsState },
					},
					"local",
				);
			}
		});
		await flushMicrotasks();

		expect(
			container.querySelector('[data-testid="queue-preflight-banner"]')?.textContent,
		).toContain("autofill category");
		expect(findButtonByText(container, "Start").disabled).toBe(true);
		await act(async () => {
			findButtonByText(container, "Open Autofill Settings").click();
		});
		expect(navigatedTo).toEqual(["profile", "settings"]);

		// Enable categories live via storage.onChanged -> banner disappears and Start enables
		settingsState = ExtensionSettingsSchema.parse({});
		await act(async () => {
			for (const listener of storageListeners) {
				listener({ [STORAGE_KEYS.settings]: { newValue: settingsState } }, "local");
			}
		});
		await flushMicrotasks();

		expect(container.querySelector('[data-testid="queue-preflight-banner"]')).toBeNull();
		expect(findButtonByText(container, "Start").disabled).toBe(false);
	});

	it("hides SidePanelApp queue strip when idle/empty and keeps standard Mark Submitted footer", async () => {
		queueState = QueueStateSchema.parse({ status: "idle", items: [] });

		root = createRootFn(container);
		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		expect(container.querySelector('[data-testid="sidepanel-queue-strip"]')).toBeNull();
		expect(findButtonByText(container, "Mark Submitted")).not.toBeNull();
	});

	it("renders SidePanelApp queue strip with Pause/Resume/Skip/Next and Mark Submitted & Next during active queue run", async () => {
		queueState = QueueStateSchema.parse({
			status: "running",
			activeIndex: 1,
			items: [
				{
					id: "q-1",
					url: "https://boards.greenhouse.io/acme/jobs/101",
					canonicalUrl: "https://boards.greenhouse.io/acme/jobs/101",
					tabId: 41,
					status: "submitted",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
				{
					id: "q-2",
					url: activeTabUrl,
					canonicalUrl: activeTabUrl,
					company: "Acme Corp",
					role: "Senior Frontend Engineer",
					tabId: 42,
					status: "filled",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
				{
					id: "q-3",
					url: "https://boards.greenhouse.io/acme/jobs/303",
					canonicalUrl: "https://boards.greenhouse.io/acme/jobs/303",
					tabId: 43,
					status: "filled",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
				{
					id: "q-4",
					url: "https://boards.greenhouse.io/acme/jobs/404",
					canonicalUrl: "https://boards.greenhouse.io/acme/jobs/404",
					tabId: null,
					status: "pending",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		const strip = container.querySelector('[data-testid="sidepanel-queue-strip"]');
		expect(strip).not.toBeNull();
		expect(strip?.textContent).toContain("Queue 2 of 4");
		expect(strip?.textContent).toContain("Running");

		// Pause -> sends QUEUE_PAUSE and flips to Paused + Resume
		await act(async () => {
			findButtonByText(container, "Pause").click();
		});
		await flushMicrotasks();
		expect(sentMessages.some((m) => m.type === "QUEUE_PAUSE")).toBe(true);
		expect(container.querySelector('[data-testid="sidepanel-queue-strip"]')?.textContent).toContain(
			"Paused",
		);

		// Resume -> sends QUEUE_RESUME and flips back to Running
		await act(async () => {
			findButtonByText(container, "Resume").click();
		});
		await flushMicrotasks();
		expect(sentMessages.some((m) => m.type === "QUEUE_RESUME")).toBe(true);
		expect(container.querySelector('[data-testid="sidepanel-queue-strip"]')?.textContent).toContain(
			"Running",
		);

		// Next -> sends QUEUE_OPEN_ITEM_TAB for q-3 and activates tab 43
		await act(async () => {
			findButtonByText(container, "Next").click();
		});
		await flushMicrotasks();
		expect(sentMessages).toContainEqual({ type: "QUEUE_OPEN_ITEM_TAB", itemId: "q-3" });
		expect(updatedTabs).toContainEqual({ tabId: 43, active: true });

		// Mark Submitted & Next -> submits application, reconciles q-2 to submitted, focuses q-3
		updatedTabs = [];
		const submitNextBtn = findButtonByText(container, "Mark Submitted & Next");
		await act(async () => {
			submitNextBtn.click();
		});
		await flushMicrotasks();

		expect(historyState.entries).toHaveLength(1);
		expect(historyState.entries[0]?.status).toBe("submitted");
		expect(queueState.items[1]?.status).toBe("submitted");
		expect(updatedTabs).toContainEqual({ tabId: 43, active: true });
	});

	it("wires Skip button in SidePanelApp queue strip to QUEUE_SKIP_ITEM", async () => {
		queueState = QueueStateSchema.parse({
			status: "running",
			activeIndex: 0,
			items: [
				{
					id: "q-1",
					url: activeTabUrl,
					canonicalUrl: activeTabUrl,
					tabId: 42,
					status: "needs_user_check",
					reason: "Sign-in required",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
				{
					id: "q-2",
					url: "https://boards.greenhouse.io/acme/jobs/303",
					canonicalUrl: "https://boards.greenhouse.io/acme/jobs/303",
					tabId: 43,
					status: "pending",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		await act(async () => {
			findButtonByText(container, "Skip").click();
		});
		await flushMicrotasks();

		expect(sentMessages).toContainEqual({ type: "QUEUE_SKIP_ITEM", itemId: "q-1" });
		expect(queueState.items[0]?.status).toBe("skipped");
	});

	it("shows only sidepanel-queue-strip on the Profile tab and unsupported URLs during an active queue", async () => {
		queueState = QueueStateSchema.parse({
			status: "running",
			activeIndex: 0,
			items: [
				{
					id: "q-1",
					url: activeTabUrl,
					canonicalUrl: activeTabUrl,
					tabId: 42,
					status: "filled",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
				{
					id: "q-2",
					url: "https://boards.greenhouse.io/acme/jobs/303",
					canonicalUrl: "https://boards.greenhouse.io/acme/jobs/303",
					tabId: 43,
					status: "pending",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		const initialFooter = container.querySelector("footer");
		const initialStrip = container.querySelector('[data-testid="sidepanel-queue-strip"]');
		expect(initialStrip).not.toBeNull();
		expect(initialStrip?.className).toContain("border-b");
		expect(initialFooter?.textContent).toContain("Status:");
		expect(initialFooter?.textContent).toContain("Alt+Shift+P");

		// Switch to Profile tab -> queue strip remains without bottom border, submission row hides
		const profileTab = Array.from(container.querySelectorAll('[role="tab"]')).find(
			(el) => el.textContent?.trim() === "Profile",
		) as HTMLButtonElement | undefined;
		expect(profileTab).toBeDefined();
		await act(async () => {
			profileTab?.click();
		});
		await flushMicrotasks();

		const profileFooter = container.querySelector("footer");
		const profileStrip = container.querySelector('[data-testid="sidepanel-queue-strip"]');
		expect(profileStrip).not.toBeNull();
		expect(profileStrip?.className).not.toContain("border-b");
		expect(profileFooter?.textContent).not.toContain("Status:");
		expect(profileFooter?.textContent).not.toContain("Alt+Shift+P");
		expect(
			Array.from(profileFooter?.querySelectorAll("button") ?? []).some((btn) =>
				btn.textContent?.includes("Mark Submitted"),
			),
		).toBe(false);
		expect(findButtonByText(container, "Pause")).not.toBeNull();

		// Remount on an unsupported chrome:// URL -> queue strip remains without submission row
		await act(async () => {
			root?.unmount();
			root = null;
		});
		activeTabUrl = "chrome://extensions";
		activeScanSummary = null;
		root = createRootFn(container);
		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		const unsupportedFooter = container.querySelector("footer");
		const unsupportedStrip = container.querySelector('[data-testid="sidepanel-queue-strip"]');
		expect(unsupportedStrip).not.toBeNull();
		expect(unsupportedStrip?.className).not.toContain("border-b");
		expect(unsupportedFooter?.textContent).not.toContain("Status:");
		expect(unsupportedFooter?.textContent).not.toContain("Alt+Shift+P");
		expect(
			Array.from(unsupportedFooter?.querySelectorAll("button") ?? []).some((btn) =>
				btn.textContent?.includes("Mark Submitted"),
			),
		).toBe(false);
	});

	it("renders Mark Submitted on the final queued job and swaps to footer-submitted-badge after submission", async () => {
		queueState = QueueStateSchema.parse({
			status: "running",
			activeIndex: 3,
			items: [
				{
					id: "q-1",
					url: "https://boards.greenhouse.io/acme/jobs/101",
					canonicalUrl: "https://boards.greenhouse.io/acme/jobs/101",
					tabId: 41,
					status: "submitted",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
				{
					id: "q-2",
					url: "https://boards.greenhouse.io/acme/jobs/102",
					canonicalUrl: "https://boards.greenhouse.io/acme/jobs/102",
					tabId: 44,
					status: "submitted",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
				{
					id: "q-3",
					url: "https://boards.greenhouse.io/acme/jobs/103",
					canonicalUrl: "https://boards.greenhouse.io/acme/jobs/103",
					tabId: 45,
					status: "skipped",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
				{
					id: "q-4",
					url: activeTabUrl,
					canonicalUrl: activeTabUrl,
					company: "Acme Corp",
					role: "Senior Frontend Engineer",
					tabId: 42,
					status: "filled",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		const strip = container.querySelector('[data-testid="sidepanel-queue-strip"]');
		expect(strip?.textContent).toContain("Queue 4 of 4");
		expect(findButtonByText(container, "Next").disabled).toBe(true);
		expect(
			Array.from(container.querySelectorAll("button")).find(
				(el) => el.textContent?.trim() === "Mark Submitted & Next",
			),
		).toBeUndefined();

		const submitBtn = findButtonByText(container, "Mark Submitted");
		expect(submitBtn.disabled).toBe(false);
		expect(container.querySelector('[data-testid="footer-submitted-badge"]')).toBeNull();

		await act(async () => {
			submitBtn.click();
		});
		await flushMicrotasks();

		expect(historyState.entries).toHaveLength(1);
		expect(historyState.entries[0]?.status).toBe("submitted");
		expect(queueState.items[3]?.status).toBe("submitted");
		expect(updatedTabs).toHaveLength(0);
		expect(
			Array.from(container.querySelectorAll("button")).find((el) =>
				el.textContent?.includes("Mark Submitted"),
			),
		).toBeUndefined();
		const submittedBadge = container.querySelector('[data-testid="footer-submitted-badge"]');
		expect(submittedBadge?.textContent?.trim()).toBe("Submitted");
	});

	it("renders footer-submitted-badge for already submitted queued and unqueued tabs during an active queue", async () => {
		queueState = QueueStateSchema.parse({
			status: "running",
			activeIndex: 0,
			items: [
				{
					id: "q-1",
					url: "https://boards.greenhouse.io/acme/jobs/999",
					canonicalUrl: "https://boards.greenhouse.io/acme/jobs/999",
					tabId: 99,
					status: "filled",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		// Unqueued HTTPS job tab during an active queue -> secondary Mark Submitted swaps to Submitted badge
		root = createRootFn(container);
		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		expect(container.querySelector('[data-testid="sidepanel-queue-strip"]')).not.toBeNull();
		const unqueuedSubmitBtn = findButtonByText(container, "Mark Submitted");
		expect(unqueuedSubmitBtn.disabled).toBe(false);

		await act(async () => {
			unqueuedSubmitBtn.click();
		});
		await flushMicrotasks();

		expect(
			container.querySelector('[data-testid="footer-submitted-badge"]')?.textContent?.trim(),
		).toBe("Submitted");
		expect(
			Array.from(container.querySelectorAll("button")).find((el) =>
				el.textContent?.includes("Mark Submitted"),
			),
		).toBeUndefined();

		// Already-submitted matched queued tab -> renders footer-submitted-badge directly
		await act(async () => {
			root?.unmount();
			root = null;
		});
		queueState = QueueStateSchema.parse({
			status: "running",
			activeIndex: 0,
			items: [
				{
					id: "q-matched",
					url: activeTabUrl,
					canonicalUrl: activeTabUrl,
					tabId: 42,
					status: "submitted",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
				{
					id: "q-next",
					url: "https://boards.greenhouse.io/acme/jobs/303",
					canonicalUrl: "https://boards.greenhouse.io/acme/jobs/303",
					tabId: 43,
					status: "pending",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		expect(container.querySelector('[data-testid="sidepanel-queue-strip"]')).not.toBeNull();
		expect(
			container.querySelector('[data-testid="footer-submitted-badge"]')?.textContent?.trim(),
		).toBe("Submitted");
		expect(
			Array.from(container.querySelectorAll("button")).find((el) =>
				el.textContent?.includes("Mark Submitted"),
			),
		).toBeUndefined();
	});
});

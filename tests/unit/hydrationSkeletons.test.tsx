import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import {
	AggregatorCacheSchema,
	AggregatorConfigSchema,
	CandidateProfileSchema,
	DictionaryStoreSchema,
	DiscoveredJobSchema,
	ExtensionSettingsSchema,
	HistoryStoreSchema,
	QueueStateSchema,
} from "../../src/core/schema";
import { STORAGE_KEYS, localStore } from "../../src/core/storage";

function createDeferred<T>() {
	let resolve!: (value: T | PromiseLike<T>) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

async function flushMicrotasks(rounds = 4) {
	for (let i = 0; i < rounds; i++) {
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
	}
}

describe("View-specific hydration loading skeletons", () => {
	let happyWindow: Window;
	let container: HTMLDivElement;
	let root: Root | null = null;
	let createRootFn: typeof import("react-dom/client").createRoot;

	const origGlobals = new Map<string, unknown>();
	const origGetProfile = localStore.getProfile;
	const origGetDictionary = localStore.getDictionary;
	const origGetHistory = localStore.getHistory;
	const origGetSettings = localStore.getSettings;
	const origGetAggregatorConfig = localStore.getAggregatorConfig;
	const origGetAggregatorCache = localStore.getAggregatorCache;
	const origGetQueueState = localStore.getQueueState;

	beforeEach(async () => {
		happyWindow = new Window({ url: "chrome-extension://test-id/dashboard.html" });
		const keys = [
			"window",
			"document",
			"navigator",
			"HTMLElement",
			"HTMLInputElement",
			"HTMLTextAreaElement",
			"HTMLSelectElement",
			"HTMLDialogElement",
			"Element",
			"Node",
			"Event",
			"KeyboardEvent",
			"MouseEvent",
			"matchMedia",
			"IS_REACT_ACT_ENVIRONMENT",
			"chrome",
		];
		for (const key of keys) {
			origGlobals.set(key, (globalThis as Record<string, unknown>)[key]);
		}

		Object.assign(globalThis, {
			window: happyWindow,
			document: happyWindow.document,
			navigator: happyWindow.navigator,
			HTMLElement: happyWindow.HTMLElement,
			HTMLInputElement: happyWindow.HTMLInputElement,
			HTMLTextAreaElement: happyWindow.HTMLTextAreaElement,
			HTMLSelectElement: happyWindow.HTMLSelectElement,
			HTMLDialogElement: happyWindow.HTMLDialogElement,
			Element: happyWindow.Element,
			Node: happyWindow.Node,
			Event: happyWindow.Event,
			KeyboardEvent: happyWindow.KeyboardEvent,
			MouseEvent: happyWindow.MouseEvent,
			matchMedia: () => ({
				matches: false,
				media: "",
				addEventListener: () => {},
				removeEventListener: () => {},
			}),
			IS_REACT_ACT_ENVIRONMENT: true,
		});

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
		localStore.getProfile = origGetProfile;
		localStore.getDictionary = origGetDictionary;
		localStore.getHistory = origGetHistory;
		localStore.getSettings = origGetSettings;
		localStore.getAggregatorConfig = origGetAggregatorConfig;
		localStore.getAggregatorCache = origGetAggregatorCache;
		localStore.getQueueState = origGetQueueState;

		await happyWindow.close();
		for (const [key, value] of origGlobals.entries()) {
			if (value === undefined) {
				Reflect.deleteProperty(globalThis, key);
			} else {
				(globalThis as Record<string, unknown>)[key] = value;
			}
		}
		origGlobals.clear();
	});

	it("SidePanelApp renders resume skeleton during initial load and scanning placeholder during initial scan without flashing empty states", async () => {
		const profileDeferred = createDeferred<ReturnType<typeof CandidateProfileSchema.parse>>();
		const scanDeferred = createDeferred<unknown>();

		const savedProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Ada",
				lastName: "Lovelace",
				email: "ada@example.com",
				country: "United States",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
			activeVariantId: "var-1",
			variants: [
				{
					id: "var-1",
					name: "Staff Frontend Resume",
					fileName: "ada-frontend.pdf",
					rawText: "TypeScript React CSS",
					skills: ["TypeScript", "React"],
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		localStore.getProfile = () => profileDeferred.promise;
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});

		let storageListener:
			| ((changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void)
			| null = null;
		let scanCallCount = 0;

		(globalThis as Record<string, unknown>).chrome = {
			tabs: {
				query: async () => [
					{ id: 42, url: "https://boards.greenhouse.io/acme/jobs/123", active: true, windowId: 1 },
				],
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
			},
			runtime: {
				sendMessage: async (msg: { type?: string }) => {
					if (msg.type === "SCAN_FRAME") {
						scanCallCount += 1;
						return scanDeferred.promise;
					}
					return undefined;
				},
				onMessage: { addListener: () => {}, removeListener: () => {} },
				getURL: (p: string) => `chrome-extension://test-id/${p}`,
			},
			storage: {
				onChanged: {
					addListener: (
						cb: (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void,
					) => {
						storageListener = cb;
					},
					removeListener: () => {},
				},
			},
		};

		const { SidePanelApp } = await import("../../src/entrypoints/sidepanel/SidePanelApp");

		root = createRootFn(container);
		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks(2);

		// Resume card shows accessible skeleton, never flashes "No resume uploaded yet"
		const resumeSkeleton = container.querySelector(
			'[role="status"][aria-label="Loading resume and profile"]',
		);
		expect(resumeSkeleton).not.toBeNull();
		expect(container.textContent).not.toContain("No resume uploaded yet");

		// Page-status card shows scanning placeholder instead of generic "Custom" / "Job Application Page"
		const scanSkeleton = container.querySelector('[role="status"][aria-label="Scanning page"]');
		expect(scanSkeleton).not.toBeNull();
		expect(scanSkeleton?.textContent).toContain("Scanning page...");
		expect(container.textContent).not.toContain("Job Application Page");
		expect(container.textContent).not.toContain("Custom");

		// Resolve storage & scan
		profileDeferred.resolve(savedProfile);
		scanDeferred.resolve({
			type: "SCAN_RESULT",
			tabId: 42,
			summary: {
				atsPlatform: "greenhouse",
				fieldCount: 5,
				fields: [],
				company: "Acme Corp",
				role: "Senior Frontend Engineer",
				jobKey: "greenhouse:acme:123",
				jobDescription: "TypeScript and React role",
				hasCaptcha: false,
				hasLoginWall: false,
				hasFileInput: true,
				frameId: 0,
			},
		});
		await flushMicrotasks();

		expect(
			container.querySelector('[role="status"][aria-label="Loading resume and profile"]'),
		).toBeNull();
		expect(container.querySelector('[role="status"][aria-label="Scanning page"]')).toBeNull();
		expect(container.textContent).toContain("Senior Frontend Engineer");
		expect(container.textContent).toContain("Acme Corp");
		expect(container.textContent).toContain("ada-frontend.pdf");
		expect(container.textContent).not.toContain("No resume uploaded yet");

		// Subsequent chrome.storage.onChanged updates do not re-trigger the resume skeleton
		localStore.getProfile = async () => savedProfile;
		await act(async () => {
			storageListener?.({ [STORAGE_KEYS.profile]: { newValue: savedProfile } }, "local");
		});
		await flushMicrotasks(2);
		expect(
			container.querySelector('[role="status"][aria-label="Loading resume and profile"]'),
		).toBeNull();
		expect(container.textContent).toContain("ada-frontend.pdf");
		expect(scanCallCount).toBe(1);
	});

	it("SidePanelApp transitions from resume skeleton to empty state when storage has no resume", async () => {
		const profileDeferred = createDeferred<ReturnType<typeof CandidateProfileSchema.parse>>();
		const readyProfileWithoutResume = CandidateProfileSchema.parse({
			personal: {
				firstName: "Ada",
				lastName: "Lovelace",
				email: "ada@example.com",
				country: "United States",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
			variants: [],
		});

		localStore.getProfile = () => profileDeferred.promise;
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});

		const { SidePanelApp } = await import("../../src/entrypoints/sidepanel/SidePanelApp");

		root = createRootFn(container);
		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks(1);

		expect(
			container.querySelector('[role="status"][aria-label="Loading resume and profile"]'),
		).not.toBeNull();
		expect(container.textContent).not.toContain("No resume uploaded yet");

		profileDeferred.resolve(readyProfileWithoutResume);
		await flushMicrotasks();

		expect(
			container.querySelector('[role="status"][aria-label="Loading resume and profile"]'),
		).toBeNull();
		expect(container.textContent).toContain("No resume uploaded yet");
	});

	it("JobDiscoveryView renders split-pane skeleton while loadData is pending, then shows cached jobs without re-triggering on storage updates", async () => {
		const cacheDeferred = createDeferred<ReturnType<typeof AggregatorCacheSchema.parse>>();
		const cachedJobs = AggregatorCacheSchema.parse({
			jobs: [
				DiscoveredJobSchema.parse({
					jobKey: "gh-1",
					title: "Staff Platform Engineer",
					company: "Acme Corp",
					location: "Remote - US",
					remote: true,
					url: "https://boards.greenhouse.io/acme/jobs/1",
					source: "greenhouse",
					atsPlatform: "greenhouse",
					snippet: "TypeScript and distributed systems",
					matchScore: 88,
					matchedKeywords: ["typescript"],
					missingKeywords: [],
				}),
			],
		});

		localStore.getAggregatorConfig = async () => AggregatorConfigSchema.parse({});
		localStore.getAggregatorCache = () => cacheDeferred.promise;
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getQueueState = async () => QueueStateSchema.parse({});
		localStore.getProfile = async () => CandidateProfileSchema.parse({});

		let storageListener:
			| ((changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void)
			| null = null;
		(globalThis as Record<string, unknown>).chrome = {
			storage: {
				onChanged: {
					addListener: (
						cb: (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void,
					) => {
						storageListener = cb;
					},
					removeListener: () => {},
				},
			},
		};

		const { JobDiscoveryView } = await import(
			"../../src/features/aggregator/components/JobDiscoveryView"
		);

		root = createRootFn(container);
		await act(async () => {
			root?.render(<JobDiscoveryView />);
		});
		await flushMicrotasks(1);

		// Filter bar remains visible alongside split-pane skeleton, and EmptyState never flashes
		expect(container.querySelector('input[placeholder*="Filter titles"]')).not.toBeNull();
		const skeleton = container.querySelector('[role="status"][aria-label="Loading cached jobs"]');
		expect(skeleton).not.toBeNull();
		expect(skeleton?.textContent).toContain("Loading cached jobs...");
		expect(container.textContent).not.toContain("No jobs discovered yet");

		// Resolve storage
		cacheDeferred.resolve(cachedJobs);
		await flushMicrotasks();

		expect(container.querySelector('[role="status"][aria-label="Loading cached jobs"]')).toBeNull();
		expect(container.textContent).toContain("Staff Platform Engineer");

		// Subsequent chrome.storage.onChanged updates do not re-trigger the skeleton
		await act(async () => {
			storageListener?.({ [STORAGE_KEYS.aggregatorCache]: { newValue: cachedJobs } }, "local");
		});
		await flushMicrotasks(2);
		expect(container.querySelector('[role="status"][aria-label="Loading cached jobs"]')).toBeNull();
		expect(container.textContent).toContain("Staff Platform Engineer");
	});

	it("JobDiscoveryView transitions cleanly from split-pane skeleton to empty state when cache is empty", async () => {
		const cacheDeferred = createDeferred<ReturnType<typeof AggregatorCacheSchema.parse>>();

		localStore.getAggregatorConfig = async () => AggregatorConfigSchema.parse({});
		localStore.getAggregatorCache = () => cacheDeferred.promise;
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getQueueState = async () => QueueStateSchema.parse({});
		localStore.getProfile = async () => CandidateProfileSchema.parse({});

		const { JobDiscoveryView } = await import(
			"../../src/features/aggregator/components/JobDiscoveryView"
		);

		root = createRootFn(container);
		await act(async () => {
			root?.render(<JobDiscoveryView />);
		});
		await flushMicrotasks(1);

		expect(
			container.querySelector('[role="status"][aria-label="Loading cached jobs"]'),
		).not.toBeNull();

		cacheDeferred.resolve(AggregatorCacheSchema.parse({ jobs: [] }));
		await flushMicrotasks();

		expect(container.querySelector('[role="status"][aria-label="Loading cached jobs"]')).toBeNull();
		expect(container.textContent).toContain("Refresh Jobs");
	});

	it("TabQueueView renders 3-row skeleton and disables header actions while QUEUE_GET_STATE is pending, then shows queued items without re-triggering", async () => {
		localStore.getProfile = async () =>
			CandidateProfileSchema.parse({
				personal: {
					firstName: "Ada",
					lastName: "Lovelace",
					email: "ada@example.com",
					country: "United States",
				},
				workAuthorization: {
					authorizedInUS: true,
					requiresSponsorship: false,
				},
			});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});
		const queueDeferred = createDeferred<{
			ok: boolean;
			state: ReturnType<typeof QueueStateSchema.parse>;
		}>();
		const loadedQueue = QueueStateSchema.parse({
			status: "idle",
			items: [
				{
					id: "q-1",
					url: "https://boards.greenhouse.io/acme/jobs/101",
					status: "pending",
					addedAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		let storageListener:
			| ((changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void)
			| null = null;
		(globalThis as Record<string, unknown>).chrome = {
			runtime: {
				sendMessage: async (msg: { type?: string }) => {
					if (msg.type === "QUEUE_GET_STATE") {
						return queueDeferred.promise;
					}
					return { ok: true, state: loadedQueue };
				},
			},
			storage: {
				onChanged: {
					addListener: (
						cb: (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void,
					) => {
						storageListener = cb;
					},
					removeListener: () => {},
				},
			},
		};

		const { TabQueueView } = await import("../../src/features/queue/components/TabQueueView");

		root = createRootFn(container);
		await act(async () => {
			root?.render(<TabQueueView />);
		});
		await flushMicrotasks(1);

		// URL input card stays visible, Queue card shows 3-row skeleton, and header buttons are disabled
		expect(container.querySelector("textarea")).not.toBeNull();
		const skeleton = container.querySelector('[role="status"][aria-label="Loading queued jobs"]');
		expect(skeleton).not.toBeNull();
		expect(container.textContent).not.toContain("No jobs queued yet");

		const buttons = Array.from(container.querySelectorAll("button"));
		const addBtn = buttons.find((b) => b.textContent?.trim() === "Add to Queue");
		const startBtn = buttons.find((b) => b.textContent?.trim() === "Start");
		const clearBtn = buttons.find((b) => b.textContent?.trim() === "Clear");
		expect(addBtn?.disabled).toBe(true);
		expect(startBtn?.disabled).toBe(true);
		expect(clearBtn?.disabled).toBe(true);

		// Resolve initial queue load
		queueDeferred.resolve({ ok: true, state: loadedQueue });
		await flushMicrotasks();

		expect(container.querySelector('[role="status"][aria-label="Loading queued jobs"]')).toBeNull();
		expect(container.textContent).toContain("boards.greenhouse.io/acme/jobs/101");
		expect(container.textContent).not.toContain("https://boards.greenhouse.io/acme/jobs/101");
		expect(container.textContent).toContain("Queue (1 item)");
		expect(container.textContent).toContain("Ready");

		const hydratedButtons = Array.from(container.querySelectorAll("button"));
		expect(hydratedButtons.find((b) => b.textContent?.trim() === "Add to Queue")?.disabled).toBe(
			false,
		);
		expect(hydratedButtons.find((b) => b.textContent?.trim() === "Start")?.disabled).toBe(false);
		expect(hydratedButtons.find((b) => b.textContent?.trim() === "Clear")?.disabled).toBe(false);

		// Subsequent chrome.storage.onChanged updates do not re-trigger the skeleton
		await act(async () => {
			storageListener?.({ [STORAGE_KEYS.queueState]: { newValue: loadedQueue } }, "local");
		});
		await flushMicrotasks(2);
		expect(container.querySelector('[role="status"][aria-label="Loading queued jobs"]')).toBeNull();
		expect(container.textContent).toContain("boards.greenhouse.io/acme/jobs/101");
	});

	it("TabQueueView transitions cleanly from skeleton to empty state when queue is empty", async () => {
		const queueDeferred = createDeferred<ReturnType<typeof QueueStateSchema.parse>>();
		localStore.getQueueState = () => queueDeferred.promise;

		const { TabQueueView } = await import("../../src/features/queue/components/TabQueueView");

		root = createRootFn(container);
		await act(async () => {
			root?.render(<TabQueueView />);
		});
		await flushMicrotasks(1);

		expect(
			container.querySelector('[role="status"][aria-label="Loading queued jobs"]'),
		).not.toBeNull();
		expect(container.textContent).not.toContain("No jobs queued yet");

		queueDeferred.resolve(QueueStateSchema.parse({}));
		await flushMicrotasks();

		expect(container.querySelector('[role="status"][aria-label="Loading queued jobs"]')).toBeNull();
		expect(container.textContent).toContain("No jobs queued yet");
	});

	it("DashboardApp renders section-matched hydration skeletons for all 10 sections during initial storage load", async () => {
		const never = new Promise<never>(() => {});
		localStore.getProfile = () => never;
		localStore.getDictionary = () => never;
		localStore.getHistory = () => never;
		localStore.getSettings = () => never;

		const { DashboardApp } = await import("../../src/entrypoints/dashboard/DashboardApp");

		const expectedLayouts: Array<{ section: string; layout: string }> = [
			{ section: "profile", layout: "form" },
			{ section: "history", layout: "table" },
			{ section: "vault", layout: "card-grid" },
			{ section: "permissions", layout: "list" },
			{ section: "dictionary", layout: "list" },
			{ section: "queue", layout: "list" },
			{ section: "discovery", layout: "split-list" },
			{ section: "ai", layout: "card-grid" },
			{ section: "settings", layout: "form" },
			{ section: "onboarding", layout: "form" },
		];

		for (const { section, layout } of expectedLayouts) {
			window.history.replaceState(null, "", `/dashboard.html#${section}`);
			root = createRootFn(container);
			await act(async () => {
				root?.render(<DashboardApp />);
			});

			const skeleton = container.querySelector(
				`[role="status"][data-skeleton-section="${section}"]`,
			);
			expect(skeleton).not.toBeNull();
			expect(skeleton?.querySelector(`[data-skeleton-layout="${layout}"]`)).not.toBeNull();
			expect(skeleton?.querySelectorAll(".animate-pulse").length).toBeGreaterThan(0);

			await act(async () => {
				root?.unmount();
			});
			root = null;
		}
	});

	it("JobDiscoverySkeleton conditionally renders role=status, caption, and avoids nested status regions", async () => {
		const { JobDiscoverySkeleton } = await import(
			"../../src/features/aggregator/components/JobDiscoverySkeleton"
		);

		root = createRootFn(container);
		await act(async () => {
			root?.render(<JobDiscoverySkeleton />);
		});

		const bareRoot = container.querySelector('[data-skeleton-layout="split-list"]');
		expect(bareRoot).not.toBeNull();
		expect(bareRoot?.getAttribute("role")).toBeNull();
		expect(bareRoot?.getAttribute("aria-label")).toBeNull();
		expect(container.querySelector('[role="status"]')).toBeNull();
		expect(container.querySelector(".sr-only")).toBeNull();
		expect(bareRoot?.querySelectorAll(".animate-pulse").length).toBe(5);

		await act(async () => {
			root?.render(
				<JobDiscoverySkeleton statusLabel="Loading cached jobs" caption="Loading cached jobs..." />,
			);
		});

		const statusRoot = container.querySelector(
			'[data-skeleton-layout="split-list"][role="status"][aria-label="Loading cached jobs"]',
		);
		expect(statusRoot).not.toBeNull();
		expect(statusRoot?.querySelector(".sr-only")?.textContent).toBe("Loading cached jobs...");
		expect(statusRoot?.querySelector('p[aria-hidden="true"]')?.textContent).toBe(
			"Loading cached jobs...",
		);
	});
});

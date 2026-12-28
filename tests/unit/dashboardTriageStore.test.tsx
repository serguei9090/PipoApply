import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import {
	AggregatorCacheSchema,
	AggregatorConfigSchema,
	CandidateProfileSchema,
	DictionaryStoreSchema,
	type DiscoveredJob,
	DiscoveredJobSchema,
	ExtensionSettingsSchema,
	HistoryStoreSchema,
	QueueStateSchema,
} from "../../src/core/schema";
import { STORAGE_KEYS, localStore } from "../../src/core/storage";
import { DASHBOARD_TRIAGE_STORAGE_KEY } from "../../src/entrypoints/dashboard/dashboardTriageStore";
import { JOB_DISCOVERY_PAGE_SIZE } from "../../src/features/aggregator/components/JobDiscoveryView";

async function flushMicrotasks(rounds = 4) {
	for (let i = 0; i < rounds; i++) {
		await act(async () => {
			await Promise.resolve();
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
	}
}

function setNativeInputValue(input: HTMLInputElement, value: string) {
	const descriptor = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value");
	descriptor?.set?.call(input, value);
	input.dispatchEvent(new window.Event("input", { bubbles: true }));
}

function setNativeSelectValue(select: HTMLSelectElement, value: string) {
	const descriptor = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value");
	descriptor?.set?.call(select, value);
	select.dispatchEvent(new window.Event("change", { bubbles: true }));
}

function makeJob(
	overrides: Partial<DiscoveredJob> & { jobKey: string; title: string },
): DiscoveredJob {
	return DiscoveredJobSchema.parse({
		jobKey: overrides.jobKey,
		title: overrides.title,
		company: overrides.company ?? "Acme Corp",
		location: overrides.location ?? "Remote - US",
		remote: overrides.remote ?? true,
		url: overrides.url ?? `https://boards.greenhouse.io/acme/jobs/${overrides.jobKey}`,
		source: overrides.source ?? "greenhouse",
		atsPlatform: overrides.atsPlatform ?? "greenhouse",
		snippet: overrides.snippet ?? "TypeScript, React, SQL, and Python.",
		...(overrides.description !== undefined ? { description: overrides.description } : {}),
		matchScore: overrides.matchScore === undefined ? 82 : overrides.matchScore,
		matchedKeywords: overrides.matchedKeywords ?? ["typescript", "react"],
		missingKeywords: overrides.missingKeywords ?? [],
	});
}

function clickNavSection(container: HTMLElement, label: string) {
	const nav = container.querySelector('nav[aria-label="Dashboard sections"]');
	const button = Array.from(nav?.querySelectorAll("button") ?? []).find(
		(btn) => btn.textContent?.trim() === label,
	);
	if (!button) {
		throw new Error(`Nav section button "${label}" not found`);
	}
	button.click();
}

function findSwitchByLabel(container: HTMLElement, labelText: string): HTMLButtonElement {
	const switches = Array.from(
		container.querySelectorAll<HTMLButtonElement>('button[role="switch"]'),
	);
	for (const sw of switches) {
		const ariaLabel = sw.getAttribute("aria-label") ?? "";
		const labelledBy = sw.getAttribute("aria-labelledby");
		const labelledEl = labelledBy ? document.getElementById(labelledBy) : null;
		const text = `${ariaLabel} ${labelledEl?.textContent ?? ""} ${sw.parentElement?.textContent ?? ""}`;
		if (text.includes(labelText)) {
			return sw;
		}
	}
	throw new Error(`Switch "${labelText}" not found`);
}

function findComboboxTriggerByLabel(
	container: HTMLElement,
	labelText: string,
): HTMLButtonElement | null {
	const triggers = Array.from(
		container.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="listbox"]'),
	);
	for (const trigger of triggers) {
		const ariaLabel = trigger.getAttribute("aria-label") ?? "";
		const labelledByIds = (trigger.getAttribute("aria-labelledby") ?? "")
			.split(/\s+/)
			.filter(Boolean);
		const labelledText = labelledByIds
			.map((id) => document.getElementById(id)?.textContent ?? "")
			.join(" ");
		if (`${ariaLabel} ${labelledText}`.includes(labelText)) {
			return trigger;
		}
	}
	return null;
}

describe("Dashboard lifted triage store", () => {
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
	const origSetAggregatorCache = localStore.setAggregatorCache;
	const origSetAggregatorConfig = localStore.setAggregatorConfig;
	const origListQuarantines = localStore.listQuarantines;

	beforeEach(async () => {
		happyWindow = new Window({ url: "chrome-extension://test-id/dashboard.html#discovery" });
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
			"MutationObserver",
			"CSSStyleSheet",
			"CSS",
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
			MutationObserver: happyWindow.MutationObserver,
			CSSStyleSheet: happyWindow.CSSStyleSheet,
			CSS: happyWindow.CSS ?? { escape: (v: string) => v },
			matchMedia: () => ({
				matches: true,
				media: "(min-width: 1024px)",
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
		localStore.setAggregatorCache = origSetAggregatorCache;
		localStore.setAggregatorConfig = origSetAggregatorConfig;
		localStore.listQuarantines = origListQuarantines;

		await localStore.clear();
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

	it("preserves Job Discovery filters, pagination, selection, and batch checkboxes across section switches with zero skeleton flash and resets transient overlays", async () => {
		const jobs: DiscoveredJob[] = [];
		for (let i = 1; i <= 45; i++) {
			jobs.push(
				makeJob({
					jobKey: `gh-eng-${i}`,
					title: `Staff Engineer ${i}`,
					company: `Company ${i}`,
					location: "Remote - United States",
					remote: true,
					source: i <= 43 ? "greenhouse" : "lever",
					atsPlatform: i <= 43 ? "greenhouse" : "lever",
					matchScore: 90 - (i % 10),
				}),
			);
		}
		jobs.push(
			makeJob({
				jobKey: "gh-hidden-1",
				title: "Staff Engineer Hidden",
				company: "Hidden Co",
				location: "Remote - United States",
				remote: true,
				source: "greenhouse",
				matchScore: 88,
			}),
		);

		const profile = CandidateProfileSchema.parse({
			onboardingCompleted: true,
			personal: {
				firstName: "Ada",
				lastName: "Lovelace",
				email: "ada@example.com",
				country: "United States",
			},
			activeVariantId: "var-1",
			variants: [
				{
					id: "var-1",
					name: "Staff Frontend",
					fileName: "ada.pdf",
					rawText: "TypeScript React SQL Python",
					skills: ["TypeScript", "React", "SQL", "Python"],
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});
		const config = AggregatorConfigSchema.parse({
			dismissedJobKeys: ["gh-hidden-1"],
		});
		const cache = AggregatorCacheSchema.parse({ jobs });
		const history = HistoryStoreSchema.parse({});
		const queue = QueueStateSchema.parse({});

		let cacheReads = 0;
		let configReads = 0;
		let queueReads = 0;
		let profileReads = 0;
		let historyReads = 0;

		localStore.getProfile = async () => {
			profileReads += 1;
			return profile;
		};
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => {
			historyReads += 1;
			return history;
		};
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});
		localStore.listQuarantines = async () => [];
		localStore.getAggregatorConfig = async () => {
			configReads += 1;
			return config;
		};
		localStore.getAggregatorCache = async () => {
			cacheReads += 1;
			return cache;
		};
		localStore.getQueueState = async () => {
			queueReads += 1;
			return queue;
		};
		localStore.setAggregatorCache = async () => {};

		const { DashboardApp } = await import("../../src/entrypoints/dashboard/DashboardApp");

		root = createRootFn(container);
		await act(async () => {
			root?.render(<DashboardApp />);
		});
		await flushMicrotasks(6);

		// Initial hydration reads profile & history once (owned by DashboardApp), and aggregator/queue once
		expect(profileReads).toBe(1);
		expect(historyReads).toBe(1);
		expect(cacheReads).toBe(1);
		expect(configReads).toBe(1);
		expect(queueReads).toBe(1);

		// Configure all Job Discovery filters
		const searchInput = container.querySelector<HTMLInputElement>(
			'input[placeholder*="Filter titles"]',
		);
		expect(searchInput).not.toBeNull();
		await act(async () => {
			if (searchInput) setNativeInputValue(searchInput, "Staff Engineer");
		});
		const countryTrigger = findComboboxTriggerByLabel(container, "Filter by country");
		expect(countryTrigger).not.toBeNull();
		await act(async () => {
			countryTrigger?.click();
		});
		const usOption = Array.from(document.querySelectorAll('[role="option"]')).find((el) =>
			el.textContent?.includes("United States"),
		);
		expect(usOption).not.toBeNull();
		await act(async () => {
			(usOption as HTMLElement | undefined)?.click();
		});
		const sourceSelect = container.querySelector<HTMLSelectElement>(
			'select[aria-label="Filter by source"]',
		);
		expect(sourceSelect).not.toBeNull();
		await act(async () => {
			if (sourceSelect) setNativeSelectValue(sourceSelect, "greenhouse");
		});
		const scoreSelect = container.querySelector<HTMLSelectElement>(
			'select[aria-label="Minimum match score"]',
		);
		expect(scoreSelect).not.toBeNull();
		await act(async () => {
			if (scoreSelect) setNativeSelectValue(scoreSelect, "75");
		});
		await act(async () => {
			findSwitchByLabel(container, "Remote").click();
			findSwitchByLabel(container, "Hide Applied").click();
			findSwitchByLabel(container, "Show Hidden").click();
		});
		await flushMicrotasks(4);

		// Expand pagination ("Show more")
		const showMoreBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
			btn.textContent?.includes("Show more"),
		);
		expect(showMoreBtn).not.toBeNull();
		await act(async () => {
			showMoreBtn?.click();
		});
		await flushMicrotasks(2);
		expect(container.querySelectorAll('input[type="checkbox"]').length).toBeGreaterThan(
			JOB_DISCOVERY_PAGE_SIZE,
		);

		// Select a specific row and check two batch checkboxes
		const rowButton = Array.from(container.querySelectorAll("button")).find(
			(btn) => btn.textContent?.trim() === "Staff Engineer 2",
		);
		expect(rowButton).not.toBeNull();
		await act(async () => {
			rowButton?.click();
		});
		const cb1 = container.querySelector<HTMLInputElement>(
			'input[aria-label="Select Staff Engineer 1"]',
		);
		const cb2 = container.querySelector<HTMLInputElement>(
			'input[aria-label="Select Staff Engineer 2"]',
		);
		expect(cb1).not.toBeNull();
		expect(cb2).not.toBeNull();
		await act(async () => {
			cb1?.click();
			cb2?.click();
		});
		await flushMicrotasks(2);
		expect(container.textContent).toContain("2 selected");

		// Open transient refresh options popover before switching tabs
		const refreshOptionsBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Refresh options"]',
		);
		expect(refreshOptionsBtn).not.toBeNull();
		await act(async () => {
			refreshOptionsBtn?.click();
		});
		expect(container.textContent).toContain("Force Refresh");

		// Switch away to Tab Queue -> History -> Resume Vault -> Profile
		await act(async () => {
			clickNavSection(container, "Tab Queue");
		});
		await flushMicrotasks(2);
		// Inactive Job Discovery section must remain unmounted
		expect(container.querySelector('input[placeholder*="Filter titles"]')).toBeNull();

		await act(async () => {
			clickNavSection(container, "History");
		});
		await flushMicrotasks(2);
		expect(container.textContent).toContain("Application History");

		await act(async () => {
			clickNavSection(container, "Resume Vault");
		});
		await flushMicrotasks(2);

		await act(async () => {
			clickNavSection(container, "Profile");
		});
		await flushMicrotasks(2);

		// Return to Job Discovery
		const queueReadsBeforeReturn = queueReads;
		await act(async () => {
			clickNavSection(container, "Job Discovery");
		});

		// Zero JobDiscoverySkeleton flash on return (checked immediately after synchronous render!)
		expect(container.querySelector('[role="status"][aria-label="Loading cached jobs"]')).toBeNull();
		await flushMicrotasks(2);

		// No redundant storage reads on Job Discovery remount
		expect(cacheReads).toBe(1);
		expect(configReads).toBe(1);
		expect(queueReads).toBe(queueReadsBeforeReturn);
		expect(profileReads).toBe(1);
		expect(historyReads).toBe(1);

		// Every filter control, pagination, selected job, and batch checkbox is restored
		expect(
			container.querySelector<HTMLInputElement>('input[placeholder*="Filter titles"]')?.value,
		).toBe("Staff Engineer");
		expect(findComboboxTriggerByLabel(container, "Filter by country")?.textContent).toContain(
			"United States",
		);
		expect(
			container.querySelector<HTMLSelectElement>('select[aria-label="Filter by source"]')?.value,
		).toBe("greenhouse");
		expect(
			container.querySelector<HTMLSelectElement>('select[aria-label="Minimum match score"]')?.value,
		).toBe("75");
		expect(findSwitchByLabel(container, "Remote").getAttribute("aria-checked")).toBe("true");
		expect(findSwitchByLabel(container, "Hide Applied").getAttribute("aria-checked")).toBe("false");
		expect(findSwitchByLabel(container, "Show Hidden").getAttribute("aria-checked")).toBe("true");
		expect(container.querySelectorAll('input[type="checkbox"]').length).toBeGreaterThan(
			JOB_DISCOVERY_PAGE_SIZE,
		);
		const restoredRow = Array.from(container.querySelectorAll("button")).find(
			(btn) => btn.textContent?.trim() === "Staff Engineer 2",
		);
		expect(restoredRow?.getAttribute("aria-current")).toBe("true");
		expect(
			container.querySelector<HTMLInputElement>('input[aria-label="Select Staff Engineer 1"]')
				?.checked,
		).toBe(true);
		expect(
			container.querySelector<HTMLInputElement>('input[aria-label="Select Staff Engineer 2"]')
				?.checked,
		).toBe(true);
		expect(container.textContent).toContain("2 selected");

		// Transient overlay (refresh popover) was reset when leaving Job Discovery
		expect(container.textContent).not.toContain("Force Refresh");
	});

	it("reflects background history, queue, cache, and active resume updates on return without wiping filters, and prunes hidden selectedJobKeys", async () => {
		const job1 = makeJob({
			jobKey: "gh-1",
			title: "Frontend Architect",
			url: "https://boards.greenhouse.io/acme/jobs/1",
			snippet: "TypeScript React GraphQL",
			matchScore: 85,
		});
		const job2 = makeJob({
			jobKey: "gh-2",
			title: "Platform Engineer",
			url: "https://boards.greenhouse.io/acme/jobs/2",
			snippet: "Rust Kubernetes Go",
			matchScore: 40,
		});
		const job3 = makeJob({
			jobKey: "gh-3",
			title: "Design Systems Engineer",
			url: "https://boards.greenhouse.io/acme/jobs/3",
			snippet: "TypeScript React CSS",
			matchScore: 80,
		});

		let currentProfile = CandidateProfileSchema.parse({
			onboardingCompleted: true,
			activeVariantId: "var-frontend",
			variants: [
				{
					id: "var-frontend",
					name: "Frontend Resume",
					fileName: "frontend.pdf",
					rawText: "TypeScript React CSS GraphQL",
					skills: ["TypeScript", "React", "CSS", "GraphQL"],
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
				{
					id: "var-infra",
					name: "Infra Resume",
					fileName: "infra.pdf",
					rawText: "Rust Kubernetes Go distributed systems",
					skills: ["Rust", "Kubernetes", "Go"],
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});
		let currentHistory = HistoryStoreSchema.parse({});
		let currentCache = AggregatorCacheSchema.parse({ jobs: [job1, job2, job3] });
		let currentQueue = QueueStateSchema.parse({});

		const listeners: Array<
			(changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void
		> = [];
		(globalThis as Record<string, unknown>).chrome = {
			storage: {
				onChanged: {
					addListener: (
						cb: (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void,
					) => {
						listeners.push(cb);
					},
					removeListener: (
						cb: (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void,
					) => {
						const idx = listeners.indexOf(cb);
						if (idx >= 0) listeners.splice(idx, 1);
					},
				},
			},
		};

		const emitLocalChange = (changes: Record<string, chrome.storage.StorageChange>) => {
			for (const listener of [...listeners]) {
				listener(changes, "local");
			}
		};

		localStore.getProfile = async () => currentProfile;
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => currentHistory;
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});
		localStore.listQuarantines = async () => [];
		localStore.getAggregatorConfig = async () => AggregatorConfigSchema.parse({});
		localStore.getAggregatorCache = async () => currentCache;
		localStore.getQueueState = async () => currentQueue;
		localStore.setAggregatorCache = async (next) => {
			currentCache = next;
		};

		const { DashboardApp } = await import("../../src/entrypoints/dashboard/DashboardApp");

		root = createRootFn(container);
		await act(async () => {
			root?.render(<DashboardApp />);
		});
		await flushMicrotasks(6);

		// Set search filter and check all 3 jobs
		const searchInput = container.querySelector<HTMLInputElement>(
			'input[placeholder*="Filter titles"]',
		);
		await act(async () => {
			if (searchInput) setNativeInputValue(searchInput, "e");
		});
		await flushMicrotasks(2);

		await act(async () => {
			container
				.querySelector<HTMLInputElement>('input[aria-label="Select Frontend Architect"]')
				?.click();
			container
				.querySelector<HTMLInputElement>('input[aria-label="Select Platform Engineer"]')
				?.click();
			container
				.querySelector<HTMLInputElement>('input[aria-label="Select Design Systems Engineer"]')
				?.click();
		});
		await flushMicrotasks(2);
		expect(container.textContent).toContain("3 selected");

		// Switch to History tab
		await act(async () => {
			clickNavSection(container, "History");
		});
		await flushMicrotasks(2);

		// While on History tab:
		// 1. Mark job1 as submitted (applied) -> should hide job1 under hideApplied=true & prune checkbox
		currentHistory = HistoryStoreSchema.parse({
			entries: [
				{
					id: "hist-1",
					canonicalUrl: job1.url,
					company: job1.company,
					role: job1.title,
					atsPlatform: "greenhouse",
					status: "submitted",
					notes: "",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-02T00:00:00.000Z",
				},
			],
		});
		// 2. Queue job2 -> should badge job2 as Queued on return
		currentQueue = QueueStateSchema.parse({
			items: [
				{
					id: "q-2",
					url: job2.url,
					status: "pending",
					addedAt: "2026-01-02T00:00:00.000Z",
					updatedAt: "2026-01-02T00:00:00.000Z",
				},
			],
		});
		// 3. Remove job3 from aggregatorCache -> should prune job3 from selectedJobKeys
		currentCache = AggregatorCacheSchema.parse({ jobs: [job1, job2] });
		// 4. Switch active resume variant to Infra Resume -> should trigger rescore in store
		currentProfile = CandidateProfileSchema.parse({
			...currentProfile,
			activeVariantId: "var-infra",
		});

		await act(async () => {
			emitLocalChange({
				[STORAGE_KEYS.history]: { newValue: currentHistory },
				[STORAGE_KEYS.queueState]: { newValue: currentQueue },
				[STORAGE_KEYS.aggregatorCache]: { newValue: currentCache },
				[STORAGE_KEYS.profile]: { newValue: currentProfile },
			});
		});
		await flushMicrotasks(6);

		// Return to Job Discovery
		await act(async () => {
			clickNavSection(container, "Job Discovery");
		});
		await flushMicrotasks(4);

		// Filter is preserved
		expect(
			container.querySelector<HTMLInputElement>('input[placeholder*="Filter titles"]')?.value,
		).toBe("e");
		// job1 is hidden (applied) and job3 was removed from cache; only job2 remains checked
		expect(container.textContent).not.toContain("Frontend Architect");
		expect(container.textContent).not.toContain("Design Systems Engineer");
		expect(container.textContent).toContain("Platform Engineer");
		expect(container.textContent).toContain("Queued");
		expect(container.textContent).toContain("1 selected");
		expect(container.textContent).toContain("Active Resume: Infra Resume");
	});

	it("preserves History query, statusFilter, and selectedEntryId across section switches, clearing selectedEntryId only if deleted", async () => {
		window.history.replaceState(null, "", "/dashboard.html#history");

		const entry1 = {
			id: "entry-1",
			canonicalUrl: "https://boards.greenhouse.io/acme/jobs/101",
			company: "Acme Labs",
			role: "Staff Frontend Engineer",
			atsPlatform: "greenhouse" as const,
			status: "interview" as const,
			notes: "Panel next week",
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-02T00:00:00.000Z",
		};
		const entry2 = {
			id: "entry-2",
			canonicalUrl: "https://jobs.lever.co/beta/202",
			company: "Beta Systems",
			role: "Backend Engineer",
			atsPlatform: "lever" as const,
			status: "submitted" as const,
			notes: "",
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
		};

		let currentHistory = HistoryStoreSchema.parse({ entries: [entry1, entry2] });
		const listeners: Array<
			(changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void
		> = [];
		(globalThis as Record<string, unknown>).chrome = {
			storage: {
				onChanged: {
					addListener: (
						cb: (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void,
					) => {
						listeners.push(cb);
					},
					removeListener: (
						cb: (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void,
					) => {
						const idx = listeners.indexOf(cb);
						if (idx >= 0) listeners.splice(idx, 1);
					},
				},
			},
		};

		localStore.getProfile = async () => CandidateProfileSchema.parse({ onboardingCompleted: true });
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => currentHistory;
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});
		localStore.listQuarantines = async () => [];
		localStore.getAggregatorConfig = async () => AggregatorConfigSchema.parse({});
		localStore.getAggregatorCache = async () => AggregatorCacheSchema.parse({});
		localStore.getQueueState = async () => QueueStateSchema.parse({});

		const { DashboardApp } = await import("../../src/entrypoints/dashboard/DashboardApp");

		root = createRootFn(container);
		await act(async () => {
			root?.render(<DashboardApp />);
		});
		await flushMicrotasks(6);

		// Set History query, statusFilter, and select entry-1
		const queryInput = container.querySelector<HTMLInputElement>(
			'input[aria-label="Filter application history"]',
		);
		const statusSelect = container.querySelector<HTMLSelectElement>(
			'select[aria-label="Filter by status"]',
		);
		expect(queryInput).not.toBeNull();
		expect(statusSelect).not.toBeNull();

		await act(async () => {
			if (queryInput) setNativeInputValue(queryInput, "Acme");
			if (statusSelect) setNativeSelectValue(statusSelect, "interview");
		});
		await flushMicrotasks(2);

		const rowBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
			btn.textContent?.includes("Acme Labs"),
		);
		expect(rowBtn).not.toBeNull();
		await act(async () => {
			rowBtn?.click();
		});
		await flushMicrotasks(2);
		expect(rowBtn?.getAttribute("aria-expanded")).toBe("true");

		// Switch to Job Discovery and Profile, then return to History
		await act(async () => {
			clickNavSection(container, "Job Discovery");
		});
		await flushMicrotasks(2);
		await act(async () => {
			clickNavSection(container, "Profile");
		});
		await flushMicrotasks(2);
		await act(async () => {
			clickNavSection(container, "History");
		});
		await flushMicrotasks(2);

		expect(
			container.querySelector<HTMLInputElement>('input[aria-label="Filter application history"]')
				?.value,
		).toBe("Acme");
		expect(
			container.querySelector<HTMLSelectElement>('select[aria-label="Filter by status"]')?.value,
		).toBe("interview");
		const restoredRowBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
			btn.textContent?.includes("Acme Labs"),
		);
		expect(restoredRowBtn?.getAttribute("aria-expanded")).toBe("true");

		// Switch away, delete entry-1 via background storage update, and return
		await act(async () => {
			clickNavSection(container, "Profile");
		});
		await flushMicrotasks(2);

		currentHistory = HistoryStoreSchema.parse({ entries: [entry2] });
		await act(async () => {
			for (const listener of [...listeners]) {
				listener({ [STORAGE_KEYS.history]: { newValue: currentHistory } }, "local");
			}
		});
		await flushMicrotasks(4);

		await act(async () => {
			clickNavSection(container, "History");
		});
		await flushMicrotasks(2);

		// Filters stay intact, while deleted selectedEntryId is cleared (no open drawer)
		expect(
			container.querySelector<HTMLInputElement>('input[aria-label="Filter application history"]')
				?.value,
		).toBe("Acme");
		expect(
			container.querySelector<HTMLSelectElement>('select[aria-label="Filter by status"]')?.value,
		).toBe("interview");
		expect(container.querySelector("aside[aria-labelledby]")).toBeNull();
	});

	it("persists serializable filters to sessionStorage across reloads and falls back silently when sessionStorage throws", async () => {
		const jobs = [
			makeJob({
				jobKey: "gh-1",
				title: "Principal Engineer",
				source: "greenhouse",
				matchScore: 88,
			}),
		];

		localStore.getProfile = async () => CandidateProfileSchema.parse({ onboardingCompleted: true });
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});
		localStore.listQuarantines = async () => [];
		localStore.getAggregatorConfig = async () => AggregatorConfigSchema.parse({});
		localStore.getAggregatorCache = async () => AggregatorCacheSchema.parse({ jobs });
		localStore.getQueueState = async () => QueueStateSchema.parse({});

		const { DashboardApp } = await import("../../src/entrypoints/dashboard/DashboardApp");

		root = createRootFn(container);
		await act(async () => {
			root?.render(<DashboardApp />);
		});
		await flushMicrotasks(6);

		const searchInput = container.querySelector<HTMLInputElement>(
			'input[placeholder*="Filter titles"]',
		);
		const sourceSelect = container.querySelector<HTMLSelectElement>(
			'select[aria-label="Filter by source"]',
		);
		await act(async () => {
			if (searchInput) setNativeInputValue(searchInput, "Principal");
			if (sourceSelect) setNativeSelectValue(sourceSelect, "greenhouse");
		});
		await flushMicrotasks(2);

		expect(window.sessionStorage.getItem(DASHBOARD_TRIAGE_STORAGE_KEY)).toContain("Principal");

		// Simulate dashboard reload by unmounting and mounting a fresh DashboardApp
		await act(async () => {
			root?.unmount();
		});
		root = createRootFn(container);
		await act(async () => {
			root?.render(<DashboardApp />);
		});
		await flushMicrotasks(6);

		expect(
			container.querySelector<HTMLInputElement>('input[placeholder*="Filter titles"]')?.value,
		).toBe("Principal");
		expect(
			container.querySelector<HTMLSelectElement>('select[aria-label="Filter by source"]')?.value,
		).toBe("greenhouse");

		// Now simulate throwing sessionStorage -> should fall back to in-memory state without error
		await act(async () => {
			root?.unmount();
		});
		Object.defineProperty(window, "sessionStorage", {
			configurable: true,
			get() {
				throw new Error("SecurityError: sessionStorage unavailable");
			},
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<DashboardApp />);
		});
		await flushMicrotasks(6);

		const fallbackInput = container.querySelector<HTMLInputElement>(
			'input[placeholder*="Filter titles"]',
		);
		await act(async () => {
			if (fallbackInput) setNativeInputValue(fallbackInput, "InMemoryOnly");
		});
		await act(async () => {
			clickNavSection(container, "History");
		});
		await flushMicrotasks(2);
		await act(async () => {
			clickNavSection(container, "Job Discovery");
		});
		await flushMicrotasks(2);

		expect(
			container.querySelector<HTMLInputElement>('input[placeholder*="Filter titles"]')?.value,
		).toBe("InMemoryOnly");
		expect(container.querySelector('[role="alert"]')).toBeNull();
	});
});

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import {
	AggregatorCacheSchema,
	type AggregatorConfig,
	CandidateProfileSchema,
	DEFAULT_AGGREGATOR_CONFIG,
	type DiscoveredJob,
	DiscoveredJobSchema,
	ExtensionSettingsSchema,
} from "../../src/core/schema";
import { STORAGE_KEYS, localStore } from "../../src/core/storage";
import { DashboardApp } from "../../src/entrypoints/dashboard/DashboardApp";
import { JobDiscoveryView } from "../../src/features/aggregator/components/JobDiscoveryView";
import { SettingsView } from "../../src/features/settings/components/SettingsView";

async function flushMicrotasks() {
	await act(async () => {
		await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

function setInputValue(happyWindow: Window, input: HTMLInputElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(
		happyWindow.HTMLInputElement.prototype,
		"value",
	)?.set;
	setter?.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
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
		snippet: overrides.snippet ?? "React, TypeScript, CSS, Node.js, PostgreSQL, Docker",
		description:
			overrides.description ??
			"We are looking for an engineer experienced in React, TypeScript, CSS, Node.js, PostgreSQL, and Docker.",
		matchScore: overrides.matchScore === undefined ? null : overrides.matchScore,
		matchedKeywords: overrides.matchedKeywords ?? [],
		missingKeywords: overrides.missingKeywords ?? [],
	});
}

describe("Job Discovery embedded paid APIs, inline resume switcher, and section navigation", () => {
	let happyWindow: Window;
	let container: HTMLDivElement;
	let root: Root | null = null;
	let createRootFn: typeof import("react-dom/client").createRoot;

	const originalGlobals = {
		window: globalThis.window,
		document: globalThis.document,
		navigator: globalThis.navigator,
		Element: globalThis.Element,
		HTMLElement: globalThis.HTMLElement,
		HTMLInputElement: globalThis.HTMLInputElement,
		HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
		HTMLSelectElement: globalThis.HTMLSelectElement,
		HTMLDialogElement: globalThis.HTMLDialogElement,
		Node: globalThis.Node,
		Event: globalThis.Event,
		FocusEvent: globalThis.FocusEvent,
		MouseEvent: globalThis.MouseEvent,
		KeyboardEvent: globalThis.KeyboardEvent,
		MutationObserver: globalThis.MutationObserver,
		CSSStyleSheet: globalThis.CSSStyleSheet,
		CSS: globalThis.CSS,
		matchMedia: globalThis.matchMedia,
		chrome: (globalThis as Record<string, unknown>).chrome,
		IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
	};

	const originalLocalStore = {
		getAggregatorConfig: localStore.getAggregatorConfig,
		setAggregatorConfig: localStore.setAggregatorConfig,
		getAggregatorCache: localStore.getAggregatorCache,
		setAggregatorCache: localStore.setAggregatorCache,
		getProfile: localStore.getProfile,
		setProfile: localStore.setProfile,
	};

	beforeEach(async () => {
		happyWindow = new Window({ url: "https://example.com/dashboard.html#discovery" });
		Object.assign(globalThis, {
			window: happyWindow,
			document: happyWindow.document,
			navigator: happyWindow.navigator,
			Element: happyWindow.Element,
			HTMLElement: happyWindow.HTMLElement,
			HTMLInputElement: happyWindow.HTMLInputElement,
			HTMLTextAreaElement: happyWindow.HTMLTextAreaElement,
			HTMLSelectElement: happyWindow.HTMLSelectElement,
			HTMLDialogElement: happyWindow.HTMLDialogElement,
			Node: happyWindow.Node,
			Event: happyWindow.Event,
			FocusEvent: happyWindow.FocusEvent,
			MouseEvent: happyWindow.MouseEvent,
			KeyboardEvent: happyWindow.KeyboardEvent,
			MutationObserver: happyWindow.MutationObserver,
			CSSStyleSheet: happyWindow.CSSStyleSheet,
			CSS: happyWindow.CSS ?? { escape: (v: string) => v },
			matchMedia: () => ({
				matches: true,
				media: "",
				addEventListener: () => {},
				removeEventListener: () => {},
			}),
			IS_REACT_ACT_ENVIRONMENT: true,
		});
		container = document.createElement("div");
		document.body.appendChild(container);
		const reactDomClient = await import("react-dom/client");
		createRootFn = reactDomClient.createRoot;
	});

	afterEach(async () => {
		if (root) {
			await act(async () => {
				root?.unmount();
			});
			root = null;
		}
		container.remove();
		localStore.getAggregatorConfig = originalLocalStore.getAggregatorConfig;
		localStore.setAggregatorConfig = originalLocalStore.setAggregatorConfig;
		localStore.getAggregatorCache = originalLocalStore.getAggregatorCache;
		localStore.setAggregatorCache = originalLocalStore.setAggregatorCache;
		localStore.getProfile = originalLocalStore.getProfile;
		localStore.setProfile = originalLocalStore.setProfile;
		await localStore.clear();
		await happyWindow.close();
		Object.assign(globalThis, originalGlobals);
		if (originalGlobals.chrome === undefined) {
			Reflect.deleteProperty(globalThis, "chrome");
		}
	});

	it("embeds Optional Paid API Sources inside Sources card without a nested Card border and syncs keys live to SettingsView via chrome.storage.onChanged", async () => {
		type StorageListener = (
			changes: Record<string, chrome.storage.StorageChange>,
			areaName: string,
		) => void;
		const listeners = new Set<StorageListener>();
		const requestedOrigins: string[] = [];
		let storedConfig: AggregatorConfig = structuredClone(DEFAULT_AGGREGATOR_CONFIG);

		(globalThis as Record<string, unknown>).chrome = {
			permissions: {
				request: async (details: { origins?: string[] }) => {
					if (details.origins) requestedOrigins.push(...details.origins);
					return true;
				},
			},
			storage: {
				onChanged: {
					addListener: (fn: StorageListener) => listeners.add(fn),
					removeListener: (fn: StorageListener) => listeners.delete(fn),
				},
			},
		};

		localStore.getAggregatorConfig = async () => structuredClone(storedConfig);
		localStore.setAggregatorConfig = async (next: AggregatorConfig) => {
			const oldValue = structuredClone(storedConfig);
			storedConfig = structuredClone(next);
			for (const listener of listeners) {
				listener(
					{
						[STORAGE_KEYS.aggregatorConfig]: {
							oldValue,
							newValue: structuredClone(next),
						},
					},
					"local",
				);
			}
		};

		const settings = ExtensionSettingsSchema.parse({});
		const navigatedSections: string[] = [];

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<div>
					<div data-testid="discovery-pane">
						<JobDiscoveryView onNavigate={(section) => navigatedSections.push(section)} />
					</div>
					<div data-testid="settings-pane">
						<SettingsView
							settings={settings}
							onSettingsChange={() => {}}
							onDataReloaded={async () => {}}
							quarantines={[]}
							onNavigate={(section) => navigatedSections.push(section)}
						/>
					</div>
				</div>,
			);
		});
		await flushMicrotasks();

		const discoveryPane = container.querySelector('[data-testid="discovery-pane"]');
		const settingsPane = container.querySelector('[data-testid="settings-pane"]');
		expect(discoveryPane).not.toBeNull();
		expect(settingsPane).not.toBeNull();

		// Open collapsible Sources panel in Job Discovery
		const sourcesBtn = Array.from(
			discoveryPane?.querySelectorAll<HTMLButtonElement>("button") ?? [],
		).find((b) => b.textContent?.includes("Sources (0 watchlist)"));
		expect(sourcesBtn).toBeDefined();

		await act(async () => {
			sourcesBtn?.click();
		});
		await flushMicrotasks();

		const sourcesPanelId = sourcesBtn?.getAttribute("aria-controls") ?? "";
		const sourcesPanel = discoveryPane?.querySelector(`#${CSS.escape(sourcesPanelId)}`);
		expect(sourcesPanel).not.toBeNull();
		expect(sourcesPanel?.textContent ?? "").toContain("Public Remote Boards");
		expect(sourcesPanel?.textContent ?? "").toContain("ATS Company Watchlist");
		expect(sourcesPanel?.textContent ?? "").toContain(
			"Optional Paid API Sources (Adzuna & JSearch)",
		);

		// Embedded paid API controls must not render a nested Card wrapper inside Sources card
		const cardsInsideSourcesPanel = sourcesPanel?.querySelectorAll(
			"div.rounded-\\[var\\(--radius-lg\\)\\].border.border-border.bg-surface",
		);
		expect(cardsInsideSourcesPanel?.length).toBe(1);

		// Enable Adzuna API inside Job Discovery Sources panel
		const adzunaSwitch = Array.from(
			sourcesPanel?.querySelectorAll<HTMLButtonElement>('button[role="switch"]') ?? [],
		).find((b) => b.parentElement?.textContent?.includes("Enable Adzuna API"));
		expect(adzunaSwitch).toBeDefined();

		await act(async () => {
			adzunaSwitch?.click();
		});
		await flushMicrotasks();

		expect(requestedOrigins).toContain("https://api.adzuna.com/*");

		// Enter Adzuna App ID and App Key in Job Discovery and blur to flush
		const adzunaAppIdInput = sourcesPanel?.querySelector<HTMLInputElement>(
			'input[placeholder="e.g. a1b2c3d4"]',
		);
		const adzunaAppKeyInput = sourcesPanel?.querySelector<HTMLInputElement>(
			'input[placeholder="Enter App Key"]',
		);
		expect(adzunaAppIdInput).not.toBeNull();
		expect(adzunaAppKeyInput).not.toBeNull();

		await act(async () => {
			if (adzunaAppIdInput) setInputValue(happyWindow, adzunaAppIdInput, "adzuna-live-id");
			if (adzunaAppKeyInput) setInputValue(happyWindow, adzunaAppKeyInput, "adzuna-live-secret");
		});
		await act(async () => {
			adzunaAppKeyInput?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
		});
		await flushMicrotasks();

		// SettingsView AggregatorKeysPanel should synchronize live without a page reload
		const settingsAdzunaId = settingsPane?.querySelector<HTMLInputElement>(
			'input[placeholder="e.g. a1b2c3d4"]',
		);
		const settingsAdzunaKey = settingsPane?.querySelector<HTMLInputElement>(
			'input[placeholder="Enter App Key"]',
		);
		expect(settingsAdzunaId?.value).toBe("adzuna-live-id");
		expect(settingsAdzunaKey?.value).toBe("adzuna-live-secret");

		// Clicking Open Job Discovery in SettingsView navigates to "discovery"
		const openDiscoveryBtn = Array.from(
			settingsPane?.querySelectorAll<HTMLButtonElement>("button") ?? [],
		).find((b) => b.textContent?.includes("Open Job Discovery"));
		expect(openDiscoveryBtn).toBeDefined();
		await act(async () => {
			openDiscoveryBtn?.click();
		});
		expect(navigatedSections).toContain("discovery");
	});

	it("switches active resume inline in JobDiscoveryView, persists activeVariantId, rescores cached jobs, and links to Resume Vault", async () => {
		const now = new Date().toISOString();
		const initialProfile = CandidateProfileSchema.parse({
			activeVariantId: "var-frontend",
			variants: [
				{
					id: "var-frontend",
					name: "Frontend Resume",
					skills: ["React", "TypeScript", "CSS"],
					rawText: "Senior Frontend Engineer with React, TypeScript, and CSS.",
					createdAt: now,
					updatedAt: now,
				},
				{
					id: "var-fullstack",
					name: "Fullstack Resume",
					skills: ["React", "TypeScript", "CSS", "Node.js", "PostgreSQL", "Docker"],
					rawText:
						"Senior Fullstack Engineer with React, TypeScript, CSS, Node.js, PostgreSQL, and Docker.",
					createdAt: now,
					updatedAt: now,
				},
			],
		});

		await localStore.setProfile(initialProfile);
		await localStore.setAggregatorCache(
			AggregatorCacheSchema.parse({
				jobs: [
					makeJob({
						jobKey: "job-1",
						title: "Staff Fullstack Engineer",
						company: "Linear",
					}),
				],
			}),
		);

		const navigatedSections: string[] = [];
		root = createRootFn(container);
		await act(async () => {
			root?.render(<JobDiscoveryView onNavigate={(section) => navigatedSections.push(section)} />);
		});
		await flushMicrotasks();

		// Initial active resume is Frontend Resume
		const resumeTrigger = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
			(b) => b.textContent?.includes("Active Resume: Frontend Resume"),
		);
		expect(resumeTrigger).toBeDefined();
		expect(container.textContent ?? "").toContain("against Frontend Resume");

		// Capture initial match score for Frontend Resume
		const initialCache = await localStore.getAggregatorCache();
		const frontendScore = initialCache.jobs[0]?.matchScore ?? 0;

		// Open inline resume switcher popover
		await act(async () => {
			resumeTrigger?.click();
		});
		await flushMicrotasks();

		// Both variants and Manage in Resume Vault should be listed
		const menuId = resumeTrigger?.getAttribute("aria-controls") ?? "";
		const menuPanel = container.querySelector(`#${CSS.escape(menuId)}`);
		expect(menuPanel).not.toBeNull();
		expect(menuPanel?.textContent ?? "").toContain("Frontend Resume");
		expect(menuPanel?.textContent ?? "").toContain("Fullstack Resume");
		expect(menuPanel?.textContent ?? "").toContain("Manage in Resume Vault");

		// Select Fullstack Resume
		const fullstackBtn = Array.from(
			menuPanel?.querySelectorAll<HTMLButtonElement>("button") ?? [],
		).find((b) => b.textContent?.includes("Fullstack Resume"));
		expect(fullstackBtn).toBeDefined();

		await act(async () => {
			fullstackBtn?.click();
		});
		await flushMicrotasks();

		// activeVariantId should be persisted to local storage
		const persistedProfile = await localStore.getProfile();
		expect(persistedProfile.activeVariantId).toBe("var-fullstack");

		// Cached jobs should be rescored with higher score for Fullstack Resume
		const rescoredCache = await localStore.getAggregatorCache();
		const fullstackScore = rescoredCache.jobs[0]?.matchScore ?? 0;
		expect(fullstackScore).toBeGreaterThan(frontendScore);

		// Toolbar and Match Breakdown should reflect Fullstack Resume
		expect(container.textContent ?? "").toContain("Active Resume: Fullstack Resume");
		expect(container.textContent ?? "").toContain("against Fullstack Resume");

		// Re-open menu and click Manage in Resume Vault
		const updatedTrigger = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
			(b) => b.textContent?.includes("Active Resume: Fullstack Resume"),
		);
		await act(async () => {
			updatedTrigger?.click();
		});
		await flushMicrotasks();

		const manageBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
			(b) => b.textContent?.includes("Manage in Resume Vault"),
		);
		expect(manageBtn).toBeDefined();
		await act(async () => {
			manageBtn?.click();
		});
		expect(navigatedSections).toEqual(["vault"]);
	});

	it("shows keyboard-accessible Open Resume Vault buttons in both toolbar and JobInspectorPane when no resume variant exists", async () => {
		await localStore.setProfile(
			CandidateProfileSchema.parse({
				activeVariantId: null,
				variants: [],
			}),
		);
		await localStore.setAggregatorCache(
			AggregatorCacheSchema.parse({
				jobs: [
					makeJob({
						jobKey: "job-empty-resume",
						title: "Backend Engineer",
						company: "Stripe",
						matchScore: null,
					}),
				],
			}),
		);

		const navigatedSections: string[] = [];
		root = createRootFn(container);
		await act(async () => {
			root?.render(<JobDiscoveryView onNavigate={(section) => navigatedSections.push(section)} />);
		});
		await flushMicrotasks();

		const vaultButtons = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).filter(
			(b) => b.textContent?.includes("Open Resume Vault"),
		);
		// One in the toolbar and one in JobInspectorPane Match Breakdown
		expect(vaultButtons.length).toBe(2);
		for (const btn of vaultButtons) {
			expect(btn.type).toBe("button");
			expect(btn.className).toContain("focus-visible:outline-[var(--color-focus-ring)]");
		}

		await act(async () => {
			vaultButtons[0]?.click();
		});
		await act(async () => {
			vaultButtons[1]?.click();
		});
		expect(navigatedSections).toEqual(["vault", "vault"]);
	});

	it("wires DashboardApp section navigation between SettingsView, JobDiscoveryView, and ResumeVaultView", async () => {
		happyWindow.location.hash = "#settings";
		await localStore.setProfile(
			CandidateProfileSchema.parse({
				onboardingCompleted: true,
				activeVariantId: null,
				variants: [],
			}),
		);

		root = createRootFn(container);
		await act(async () => {
			root?.render(<DashboardApp />);
		});
		await flushMicrotasks();

		// Click Open Job Discovery inside SettingsView
		const openDiscoveryBtn = Array.from(
			container.querySelectorAll<HTMLButtonElement>("button"),
		).find((b) => b.textContent?.includes("Open Job Discovery"));
		expect(openDiscoveryBtn).toBeDefined();

		await act(async () => {
			openDiscoveryBtn?.click();
		});
		await flushMicrotasks();

		expect(happyWindow.location.hash).toBe("#discovery");

		// Click Open Resume Vault inside JobDiscoveryView toolbar
		const openVaultBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
			(b) => b.textContent?.includes("Open Resume Vault"),
		);
		expect(openVaultBtn).toBeDefined();

		await act(async () => {
			openVaultBtn?.click();
		});
		await flushMicrotasks();

		expect(happyWindow.location.hash).toBe("#vault");
	});
});

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act, createRef } from "react";
import type { Root } from "react-dom/client";
import { EmptyState } from "../../src/components/common/EmptyState";
import {
	AggregatorCacheSchema,
	AggregatorConfigSchema,
	CandidateProfileSchema,
	DictionaryStoreSchema,
	ExtensionSettingsSchema,
	FrameScanSummarySchema,
	HistoryStoreSchema,
	QueueStateSchema,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";
import { DashboardApp } from "../../src/entrypoints/dashboard/DashboardApp";
import { PageStatusCard } from "../../src/entrypoints/sidepanel/PageStatusCard";
import { SidePanelApp } from "../../src/entrypoints/sidepanel/SidePanelApp";
import { JobDiscoveryView } from "../../src/features/aggregator/components/JobDiscoveryView";
import { TabQueueView } from "../../src/features/queue/components/TabQueueView";

async function flushMicrotasks() {
	await act(async () => {
		await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

describe("Landmarks, skip link, document.title, and heading levels (WCAG 2.2)", () => {
	let happyWindow: Window;
	let container: HTMLDivElement;
	let root: Root | null = null;
	let createRootFn: typeof import("react-dom/client").createRoot;

	const originalLocalStore = {
		getProfile: localStore.getProfile,
		setProfile: localStore.setProfile,
		getDictionary: localStore.getDictionary,
		getHistory: localStore.getHistory,
		getSettings: localStore.getSettings,
		listQuarantines: localStore.listQuarantines,
		getQueueState: localStore.getQueueState,
		getAggregatorConfig: localStore.getAggregatorConfig,
		getAggregatorCache: localStore.getAggregatorCache,
	};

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
		KeyboardEvent: globalThis.KeyboardEvent,
		MouseEvent: globalThis.MouseEvent,
		MutationObserver: globalThis.MutationObserver,
		CSSStyleSheet: globalThis.CSSStyleSheet,
		CSS: globalThis.CSS,
		matchMedia: globalThis.matchMedia,
		chrome: (globalThis as Record<string, unknown>).chrome,
		IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
	};

	beforeEach(async () => {
		happyWindow = new Window({ url: "https://example.com/dashboard.html" });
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
			KeyboardEvent: happyWindow.KeyboardEvent,
			MouseEvent: happyWindow.MouseEvent,
			MutationObserver: happyWindow.MutationObserver,
			CSSStyleSheet: happyWindow.CSSStyleSheet,
			CSS: happyWindow.CSS ?? { escape: (v: string) => v },
			matchMedia: () => ({
				matches: false,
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
		Object.assign(localStore, originalLocalStore);
		await happyWindow.close();
		Object.assign(globalThis, originalGlobals);
	});

	it("EmptyState defaults to <h2>, supports headingLevel='h3', and preserves headingRef focus behavior", async () => {
		const h2Ref = createRef<HTMLHeadingElement>();
		const h3Ref = createRef<HTMLHeadingElement>();

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<div>
					<EmptyState title="Default heading" headingRef={h2Ref} />
					<EmptyState title="Nested heading" headingLevel="h3" headingRef={h3Ref} />
				</div>,
			);
		});

		const h2 = container.querySelector("h2");
		const h3 = container.querySelector("h3");
		expect(h2?.textContent).toBe("Default heading");
		expect(h3?.textContent).toBe("Nested heading");
		expect(h2?.getAttribute("tabindex")).toBe("-1");
		expect(h3?.getAttribute("tabindex")).toBe("-1");
		expect(h2Ref.current).toBe(h2);
		expect(h3Ref.current).toBe(h3);
		expect(h2?.className).toBe(h3?.className);
	});

	it("DashboardApp renders a skip link before <aside> that focuses <main> without changing the hash route and syncs document.title", async () => {
		const profile = CandidateProfileSchema.parse({
			onboardingCompleted: true,
			personal: { firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" },
		});
		localStore.getProfile = async () => structuredClone(profile);
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});
		localStore.listQuarantines = async () => [];
		localStore.getQueueState = async () => QueueStateSchema.parse({});
		localStore.getAggregatorConfig = async () => AggregatorConfigSchema.parse({});
		localStore.getAggregatorCache = async () => AggregatorCacheSchema.parse({});

		window.history.replaceState(null, "", "/dashboard.html#history");

		root = createRootFn(container);
		await act(async () => {
			root?.render(<DashboardApp />);
		});
		await flushMicrotasks();

		expect(document.title).toBe("History - PipoApply Dashboard");

		const skipLink = container.querySelector<HTMLAnchorElement>('a[href="#main-content"]');
		const aside = container.querySelector("aside");
		const main = container.querySelector<HTMLElement>("main#main-content");
		expect(skipLink).not.toBeNull();
		expect(skipLink?.textContent).toBe("Skip to main content");
		expect(skipLink?.className).toContain("sr-only");
		expect(skipLink?.className).toContain("focus:not-sr-only");
		expect(aside).not.toBeNull();
		expect(main).not.toBeNull();
		expect(main?.getAttribute("tabindex")).toBe("-1");

		// Skip link appears before <aside> in DOM order
		expect(
			Boolean(
				skipLink &&
					aside &&
					(skipLink.compareDocumentPosition(aside) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
			),
		).toBe(true);

		// Activating the skip link focuses <main> without modifying window.location.hash
		await act(async () => {
			skipLink?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
		});
		expect(document.activeElement).toBe(main);
		expect(window.location.hash).toBe("#history");

		// hashchange with #main-content is ignored and does not reset section to #profile
		await act(async () => {
			window.history.replaceState(null, "", "/dashboard.html#main-content");
			window.dispatchEvent(new Event("hashchange"));
		});
		expect(document.title).toBe("History - PipoApply Dashboard");

		// Switching sections updates document.title
		const queueBtn = Array.from(
			container.querySelectorAll<HTMLButtonElement>('nav[aria-label="Dashboard sections"] button'),
		).find((btn) => btn.textContent?.includes("Tab Queue"));
		expect(queueBtn).toBeDefined();
		await act(async () => {
			queueBtn?.click();
		});
		await flushMicrotasks();
		expect(document.title).toBe("Tab Queue - PipoApply Dashboard");
		expect(window.location.hash).toBe("#queue");
	});

	it("DashboardApp renders an <h1> and updates document.title in the loadError state", async () => {
		localStore.getProfile = async () => {
			throw new Error("Storage read failed");
		};
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});
		localStore.listQuarantines = async () => [];

		root = createRootFn(container);
		await act(async () => {
			root?.render(<DashboardApp />);
		});
		await flushMicrotasks();

		expect(document.title).toBe("Workspace Load Error - PipoApply Dashboard");
		const alert = container.querySelector('[role="alert"]');
		const h1 = alert?.querySelector("h1");
		expect(h1?.textContent).toContain("Couldn't load local workspace");
		expect(alert?.querySelector("h2")).toBeNull();
	});

	it("SidePanelApp wraps TabList in <nav aria-label='Side panel sections'> and PageStatusCard renders ready-state role as <h2>", async () => {
		const profile = CandidateProfileSchema.parse({
			onboardingCompleted: true,
			personal: { firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" },
		});
		localStore.getProfile = async () => structuredClone(profile);
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});
		localStore.getQueueState = async () => QueueStateSchema.parse({});

		(globalThis as Record<string, unknown>).chrome = {
			runtime: {
				id: "test-ext",
				sendMessage: async () => ({ ok: true }),
				onMessage: { addListener: () => {}, removeListener: () => {} },
				connect: () => ({
					postMessage: () => {},
					onMessage: { addListener: () => {}, removeListener: () => {} },
					disconnect: () => {},
				}),
				getURL: (p: string) => `chrome-extension://test-ext/${p}`,
			},
			storage: {
				onChanged: { addListener: () => {}, removeListener: () => {} },
			},
			tabs: {
				query: async () => [{ id: 1, url: "https://boards.greenhouse.io/acme/jobs/1" }],
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
				create: async () => ({}),
			},
			windows: {
				getCurrent: async () => ({ id: 1 }),
			},
			permissions: {
				contains: async () => true,
			},
		};

		root = createRootFn(container);
		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		const nav = container.querySelector('nav[aria-label="Side panel sections"]');
		expect(nav).not.toBeNull();
		expect(nav?.querySelector('[role="tablist"]')).not.toBeNull();

		// Verify PageStatusCard ready state uses <h2>
		const cardHost = document.createElement("div");
		document.body.appendChild(cardHost);
		const cardRoot = createRootFn(cardHost);
		const scan = FrameScanSummarySchema.parse({
			url: "https://boards.greenhouse.io/acme/jobs/1",
			atsPlatform: "greenhouse",
			fieldCount: 5,
			role: "Staff Frontend Engineer",
			company: "Acme Corp",
		});
		await act(async () => {
			cardRoot.render(
				<PageStatusCard
					eligibility="ready"
					tabUrl="https://boards.greenhouse.io/acme/jobs/1"
					scan={scan}
					scanning={false}
					savingJob={false}
					canSaveJob={true}
					isJobBookmarked={false}
					isJobTracked={false}
					matchedStatusLabel={null}
					permissionState="idle"
					permissionError={null}
					canAllowSite={false}
					onSaveJob={() => {}}
					onRescan={() => {}}
					onAllowSite={() => {}}
					onOpenProfile={() => {}}
				/>,
			);
		});
		const readyHeading = cardHost.querySelector("h2");
		expect(readyHeading?.textContent).toBe("Staff Frontend Engineer");
		await act(async () => {
			cardRoot.unmount();
		});
		cardHost.remove();
	});

	it("TabQueueView passes headingLevel='h3' to EmptyState inside the Queue <h2> Card", async () => {
		localStore.getQueueState = async () => QueueStateSchema.parse({});
		const profile = CandidateProfileSchema.parse({
			onboardingCompleted: true,
			personal: { firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" },
		});
		const settings = ExtensionSettingsSchema.parse({});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<TabQueueView profile={profile} settings={settings} />);
		});
		await flushMicrotasks();

		const emptyH3 = container.querySelector("h3");
		expect(emptyH3?.textContent).toBe("No jobs queued yet");
	});

	it("JobDiscoveryView renders visually hidden <h2>Matching Jobs</h2> before job card <h3> titles", async () => {
		const profile = CandidateProfileSchema.parse({
			onboardingCompleted: true,
			personal: { firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" },
		});
		const history = HistoryStoreSchema.parse({});
		const config = AggregatorConfigSchema.parse({});
		const cache = AggregatorCacheSchema.parse({
			jobs: [
				{
					id: "job-1",
					jobKey: "greenhouse:acme:1",
					title: "Senior TypeScript Engineer",
					company: "Acme",
					location: "Remote",
					url: "https://boards.greenhouse.io/acme/jobs/1",
					source: "greenhouse",
					remote: true,
					description: "TypeScript React",
					matchScore: 90,
					matchedKeywords: ["typescript"],
					missingKeywords: [],
					fetchedAt: new Date().toISOString(),
				},
			],
		});
		localStore.getAggregatorConfig = async () => structuredClone(config);
		localStore.getAggregatorCache = async () => structuredClone(cache);
		localStore.getQueueState = async () => QueueStateSchema.parse({});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<JobDiscoveryView profile={profile} history={history} />);
		});
		await flushMicrotasks();

		const headings = Array.from(container.querySelectorAll("h1, h2, h3"));
		const matchingJobsH2 = headings.find(
			(el) => el.tagName === "H2" && el.textContent === "Matching Jobs",
		);
		const jobCardH3 = headings.find(
			(el) => el.tagName === "H3" && el.textContent?.includes("Senior TypeScript Engineer"),
		);
		expect(matchingJobsH2).toBeDefined();
		expect(matchingJobsH2?.className).toContain("sr-only");
		expect(jobCardH3).toBeDefined();
		expect(
			Boolean(
				matchingJobsH2 &&
					jobCardH3 &&
					(matchingJobsH2.compareDocumentPosition(jobCardH3) & Node.DOCUMENT_POSITION_FOLLOWING) !==
						0,
			),
		).toBe(true);
	});
});

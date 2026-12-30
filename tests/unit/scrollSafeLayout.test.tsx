import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Window } from "happy-dom";
import { act, useRef, useState } from "react";
import type { Root } from "react-dom/client";
import { STICKY_ACTION_BAR_SHORT_VIEWPORT_QUERY, StickyActionBar } from "../../src/components/ui";
import {
	AggregatorCacheSchema,
	AggregatorConfigSchema,
	CandidateProfileSchema,
	DictionaryStoreSchema,
	ExtensionSettingsSchema,
	HistoryStoreSchema,
	QueueStateSchema,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";
import { SidePanelApp } from "../../src/entrypoints/sidepanel/SidePanelApp";
import { JobDiscoveryView } from "../../src/features/aggregator/components/JobDiscoveryView";
import { ProfileForm } from "../../src/features/profile/components/ProfileForm";

async function flushMicrotasks(rounds = 6) {
	for (let i = 0; i < rounds; i++) {
		await act(async () => {
			await new Promise((resolvePromise) => setTimeout(resolvePromise, 0));
		});
	}
}

interface MockResizeObserverRecord {
	callback: ResizeObserverCallback;
	targets: Element[];
	disconnected: boolean;
}

describe("Scroll-safe layout tokens and StickyActionBar primitive", () => {
	let happyWindow: Window;
	let container: HTMLDivElement;
	let root: Root | null = null;
	let createRootFn: typeof import("react-dom/client").createRoot;

	const origGlobals = new Map<string, unknown>();
	const origGetProfile = localStore.getProfile;
	const origGetDictionary = localStore.getDictionary;
	const origGetHistory = localStore.getHistory;
	const origGetSettings = localStore.getSettings;
	const origGetQueueState = localStore.getQueueState;
	const origGetAggregatorConfig = localStore.getAggregatorConfig;
	const origGetAggregatorCache = localStore.getAggregatorCache;

	let observerRecords: MockResizeObserverRecord[] = [];
	let shortViewportMatches = false;
	let mediaListeners: Array<(event: MediaQueryListEvent) => void> = [];

	beforeEach(async () => {
		happyWindow = new Window({ url: "https://example.com/dashboard.html" });
		observerRecords = [];
		shortViewportMatches = false;
		mediaListeners = [];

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
			"FocusEvent",
			"KeyboardEvent",
			"MouseEvent",
			"MutationObserver",
			"ResizeObserver",
			"CSSStyleSheet",
			"CSS",
			"matchMedia",
			"getComputedStyle",
			"IS_REACT_ACT_ENVIRONMENT",
			"chrome",
		];
		for (const key of keys) {
			origGlobals.set(key, (globalThis as Record<string, unknown>)[key]);
		}

		class MockResizeObserver implements ResizeObserver {
			private record: MockResizeObserverRecord;
			constructor(callback: ResizeObserverCallback) {
				this.record = { callback, targets: [], disconnected: false };
				observerRecords.push(this.record);
			}
			observe(target: Element) {
				this.record.targets.push(target);
			}
			unobserve(target: Element) {
				this.record.targets = this.record.targets.filter((t) => t !== target);
			}
			disconnect() {
				this.record.disconnected = true;
			}
		}

		const mockMatchMedia = (query: string) =>
			({
				matches: query === STICKY_ACTION_BAR_SHORT_VIEWPORT_QUERY ? shortViewportMatches : false,
				media: query,
				onchange: null,
				addEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
					if (query === STICKY_ACTION_BAR_SHORT_VIEWPORT_QUERY && typeof listener === "function") {
						mediaListeners.push(listener as (event: MediaQueryListEvent) => void);
					}
				},
				removeEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
					mediaListeners = mediaListeners.filter((l) => l !== listener);
				},
				addListener: () => {},
				removeListener: () => {},
				dispatchEvent: () => true,
			}) as unknown as MediaQueryList;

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
			FocusEvent: happyWindow.FocusEvent,
			KeyboardEvent: happyWindow.KeyboardEvent,
			MouseEvent: happyWindow.MouseEvent,
			MutationObserver: happyWindow.MutationObserver,
			ResizeObserver: MockResizeObserver,
			CSSStyleSheet: happyWindow.CSSStyleSheet,
			CSS: happyWindow.CSS ?? { escape: (v: string) => v },
			matchMedia: mockMatchMedia,
			getComputedStyle: happyWindow.getComputedStyle.bind(happyWindow),
			IS_REACT_ACT_ENVIRONMENT: true,
		});
		(happyWindow as unknown as Record<string, unknown>).matchMedia = mockMatchMedia;
		(happyWindow as unknown as Record<string, unknown>).ResizeObserver = MockResizeObserver;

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
		localStore.getProfile = origGetProfile;
		localStore.getDictionary = origGetDictionary;
		localStore.getHistory = origGetHistory;
		localStore.getSettings = origGetSettings;
		localStore.getQueueState = origGetQueueState;
		localStore.getAggregatorConfig = origGetAggregatorConfig;
		localStore.getAggregatorCache = origGetAggregatorCache;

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

	it("defines shared scroll-offset tokens, C43 scroll-padding rules, 100vh/100dvh fallback, and C34 short-viewport media queries in tokens.css", () => {
		const tokensCss = readFileSync(resolve(process.cwd(), "src/styles/tokens.css"), "utf8");

		expect(tokensCss).toContain("--scroll-offset-top: 0px;");
		expect(tokensCss).toContain("--scroll-offset-bottom: 0px;");
		expect(tokensCss).toContain("--scroll-offset-buffer: 16px;");

		expect(tokensCss).toMatch(
			/:root\s*\{[\s\S]*?scroll-padding-top:\s*var\(--scroll-offset-top,\s*0px\);[\s\S]*?scroll-padding-bottom:\s*var\(--scroll-offset-bottom,\s*0px\);/,
		);
		expect(tokensCss).toMatch(
			/\.scroll-safe-container\s*\{[\s\S]*?scroll-padding-top:\s*var\(--scroll-offset-top,\s*0px\);[\s\S]*?scroll-padding-bottom:\s*var\(--scroll-offset-bottom,\s*0px\);/,
		);
		expect(tokensCss).toMatch(
			/\.sidepanel-shell\s*\{[\s\S]*?height:\s*100vh;[\s\S]*?height:\s*100dvh;[\s\S]*?overflow:\s*hidden;/,
		);
		expect(tokensCss).toMatch(
			/@media\s*\(max-height:\s*480px\)\s*\{[\s\S]*?\.sidepanel-shell\s*\{[\s\S]*?overflow:\s*visible;[\s\S]*?\}[\s\S]*?\.sidepanel-main\s*\{[\s\S]*?overflow-y:\s*visible;[\s\S]*?\}[\s\S]*?\.sticky-action-bar\s*\{[\s\S]*?position:\s*static;/,
		);
	});

	it("StickyActionBar updates --scroll-offset-bottom via ResizeObserver, reacts to height wrapping, resets on hide/unmount, and respects short viewports", async () => {
		let setBarVisible: ((next: boolean) => void) | null = null;

		function Harness() {
			const [visible, setVisible] = useState(true);
			setBarVisible = setVisible;
			return (
				<StickyActionBar as="output" aria-live="polite" visible={visible} data-testid="sticky-bar">
					<span>Unsaved changes</span>
				</StickyActionBar>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<Harness />);
		});

		const bar = container.querySelector<HTMLElement>('[data-testid="sticky-bar"]');
		expect(bar).not.toBeNull();
		expect(bar?.tagName.toLowerCase()).toBe("output");
		expect(bar?.getAttribute("aria-live")).toBe("polite");
		expect(bar?.className).toContain("sticky-action-bar");
		expect(observerRecords).toHaveLength(1);
		expect(observerRecords[0]?.targets).toContain(bar as Element);

		// Simulate ResizeObserver reporting single-line height (56px)
		await act(async () => {
			observerRecords[0]?.callback(
				[
					{
						target: bar as Element,
						borderBoxSize: [{ blockSize: 56, inlineSize: 400 }],
						contentBoxSize: [{ blockSize: 56, inlineSize: 400 }],
						contentRect: { height: 56 } as DOMRectReadOnly,
						devicePixelContentBoxSize: [],
					} as unknown as ResizeObserverEntry,
				],
				{} as ResizeObserver,
			);
		});
		expect(document.documentElement.style.getPropertyValue("--scroll-offset-bottom")).toBe(
			"calc(56px + var(--scroll-offset-buffer, 16px))",
		);

		// Simulate bar wrapping onto two lines (96px)
		await act(async () => {
			observerRecords[0]?.callback(
				[
					{
						target: bar as Element,
						borderBoxSize: [{ blockSize: 96, inlineSize: 320 }],
						contentBoxSize: [{ blockSize: 96, inlineSize: 320 }],
						contentRect: { height: 96 } as DOMRectReadOnly,
						devicePixelContentBoxSize: [],
					} as unknown as ResizeObserverEntry,
				],
				{} as ResizeObserver,
			);
		});
		expect(document.documentElement.style.getPropertyValue("--scroll-offset-bottom")).toBe(
			"calc(96px + var(--scroll-offset-buffer, 16px))",
		);

		// Simulate viewport shrinking below max-height: 480px (WCAG C34)
		shortViewportMatches = true;
		await act(async () => {
			for (const listener of mediaListeners) {
				listener({ matches: true } as MediaQueryListEvent);
			}
		});
		expect(document.documentElement.style.getPropertyValue("--scroll-offset-bottom")).toBe("0px");

		// Restore taller viewport and re-fire ResizeObserver
		shortViewportMatches = false;
		await act(async () => {
			observerRecords[0]?.callback(
				[
					{
						target: bar as Element,
						borderBoxSize: [{ blockSize: 64, inlineSize: 480 }],
						contentBoxSize: [{ blockSize: 64, inlineSize: 480 }],
						contentRect: { height: 64 } as DOMRectReadOnly,
						devicePixelContentBoxSize: [],
					} as unknown as ResizeObserverEntry,
				],
				{} as ResizeObserver,
			);
		});
		expect(document.documentElement.style.getPropertyValue("--scroll-offset-bottom")).toBe(
			"calc(64px + var(--scroll-offset-buffer, 16px))",
		);

		// Hiding resets --scroll-offset-bottom to 0px and disconnects observer
		await act(async () => {
			setBarVisible?.(false);
		});
		expect(container.querySelector('[data-testid="sticky-bar"]')).toBeNull();
		expect(observerRecords[0]?.disconnected).toBe(true);
		expect(document.documentElement.style.getPropertyValue("--scroll-offset-bottom")).toBe("0px");
	});

	it("StickyActionBar writes --scroll-offset-bottom to an explicit or ancestor .scroll-safe-container", async () => {
		function Harness() {
			const scrollRef = useRef<HTMLDivElement | null>(null);
			return (
				<div ref={scrollRef} className="scroll-safe-container" data-testid="scroll-host">
					<StickyActionBar
						as="section"
						aria-label="Batch actions"
						scrollContainerRef={scrollRef}
						data-testid="scoped-bar"
					>
						<button type="button">Clear</button>
					</StickyActionBar>
				</div>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<Harness />);
		});

		const host = container.querySelector<HTMLElement>('[data-testid="scroll-host"]');
		const bar = container.querySelector<HTMLElement>('[data-testid="scoped-bar"]');
		expect(bar?.tagName.toLowerCase()).toBe("section");
		expect(bar?.getAttribute("aria-label")).toBe("Batch actions");

		await act(async () => {
			observerRecords[0]?.callback(
				[
					{
						target: bar as Element,
						borderBoxSize: [{ blockSize: 52, inlineSize: 400 }],
						contentBoxSize: [{ blockSize: 52, inlineSize: 400 }],
						contentRect: { height: 52 } as DOMRectReadOnly,
						devicePixelContentBoxSize: [],
					} as unknown as ResizeObserverEntry,
				],
				{} as ResizeObserver,
			);
		});

		expect(host?.style.getPropertyValue("--scroll-offset-bottom")).toBe(
			"calc(52px + var(--scroll-offset-buffer, 16px))",
		);

		// Unmounting resets --scroll-offset-bottom on the scoped container
		await act(async () => {
			root?.unmount();
		});
		root = null;
		expect(host?.style.getPropertyValue("--scroll-offset-bottom")).toBe("0px");
	});

	it("SidePanelApp uses a viewport-bounded flex column with header and footer outside the scrolling main region", async () => {
		const profile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Ada",
				lastName: "Lovelace",
				fullName: "Ada Lovelace",
				email: "ada@example.com",
				country: "United States",
			},
		});
		const queueState = QueueStateSchema.parse({
			status: "running",
			activeItemId: "item-1",
			items: [
				{
					id: "item-1",
					url: "https://boards.greenhouse.io/acme/jobs/123",
					canonicalUrl: "https://boards.greenhouse.io/acme/jobs/123",
					company: "Acme",
					role: "Staff Engineer",
					status: "pending",
					tabId: 101,
					addedAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		localStore.getProfile = async () => profile;
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});
		localStore.getQueueState = async () => queueState;

		(globalThis as Record<string, unknown>).chrome = {
			tabs: {
				query: async () => [
					{ id: 101, windowId: 1, url: "https://boards.greenhouse.io/acme/jobs/123" },
				],
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
			},
			runtime: {
				id: "test-ext",
				sendMessage: async () => ({ ok: true }),
				connect: () => ({
					postMessage: () => {},
					disconnect: () => {},
					onMessage: { addListener: () => {}, removeListener: () => {} },
					onDisconnect: { addListener: () => {}, removeListener: () => {} },
				}),
				onMessage: { addListener: () => {}, removeListener: () => {} },
			},
			storage: {
				onChanged: { addListener: () => {}, removeListener: () => {} },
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

		const shell = container.firstElementChild as HTMLElement | null;
		const header = container.querySelector("header");
		const main = container.querySelector("main");
		const footer = container.querySelector("footer");
		const queueStrip = container.querySelector('[data-testid="sidepanel-queue-strip"]');

		expect(shell?.className).toContain("sidepanel-shell");
		expect(shell?.className).toContain("h-dvh");
		expect(shell?.className).toContain("overflow-hidden");
		expect(shell?.className).not.toContain("min-h-screen");

		expect(header).not.toBeNull();
		expect(header?.className).toContain("shrink-0");
		expect(header?.className).not.toContain("sticky");

		expect(main).not.toBeNull();
		expect(main?.className).toContain("scroll-safe-container");
		expect(main?.className).toContain("sidepanel-main");
		expect(main?.className).toContain("min-h-0");
		expect(main?.className).toContain("overflow-y-auto");
		expect(main?.parentElement?.className).toContain("min-h-0");

		expect(footer).not.toBeNull();
		expect(queueStrip).not.toBeNull();
		expect(footer?.className).toContain("shrink-0");
		expect(footer?.className).not.toContain("sticky");
		expect(main?.contains(header as Node)).toBe(false);
		expect(main?.contains(footer as Node)).toBe(false);
	});

	it("ProfileForm renders its dirty-state StickyActionBar without wrapping interactive controls in a live region and updates --scroll-offset-bottom", async () => {
		const profile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Grace",
				lastName: "Hopper",
				fullName: "Grace Hopper",
				email: "grace@example.com",
				country: "United States",
			},
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<ProfileForm profile={profile} onSaved={() => {}} />);
		});

		// Clean state: no sticky action bar
		expect(container.querySelector(".sticky-action-bar")).toBeNull();

		// Edit First Name to make form dirty
		const firstNameInput = container.querySelector<HTMLInputElement>(
			'input[data-field-path="personal.firstName"]',
		);
		expect(firstNameInput).not.toBeNull();
		await act(async () => {
			if (firstNameInput) {
				const setter = Object.getOwnPropertyDescriptor(
					window.HTMLInputElement.prototype,
					"value",
				)?.set;
				setter?.call(firstNameInput, "Grace Brewster");
				firstNameInput.dispatchEvent(new Event("input", { bubbles: true }));
			}
		});

		const stickyBar = container.querySelector<HTMLElement>(".sticky-action-bar");
		expect(stickyBar).not.toBeNull();
		expect(stickyBar?.tagName.toLowerCase()).toBe("div");
		expect(stickyBar?.textContent).toContain("You have unsaved profile changes.");

		const activeObserver = observerRecords.find((r) => r.targets.includes(stickyBar as Element));
		expect(activeObserver).toBeDefined();
		await act(async () => {
			activeObserver?.callback(
				[
					{
						target: stickyBar as Element,
						borderBoxSize: [{ blockSize: 60, inlineSize: 700 }],
						contentBoxSize: [{ blockSize: 60, inlineSize: 700 }],
						contentRect: { height: 60 } as DOMRectReadOnly,
						devicePixelContentBoxSize: [],
					} as unknown as ResizeObserverEntry,
				],
				{} as ResizeObserver,
			);
		});
		expect(document.documentElement.style.getPropertyValue("--scroll-offset-bottom")).toBe(
			"calc(60px + var(--scroll-offset-buffer, 16px))",
		);
	});

	it("JobDiscoveryView renders its batch-actions StickyActionBar as <section aria-label='Batch actions'> and resets --scroll-offset-bottom when cleared", async () => {
		const profile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Ada",
				lastName: "Lovelace",
				fullName: "Ada Lovelace",
				email: "ada@example.com",
				country: "United States",
			},
			skills: ["TypeScript", "React"],
		});
		const cache = AggregatorCacheSchema.parse({
			jobs: [
				{
					jobKey: "greenhouse:acme/1",
					title: "Senior Frontend Engineer",
					company: "Acme Corp",
					location: "Remote",
					url: "https://boards.greenhouse.io/acme/jobs/1",
					canonicalUrl: "https://boards.greenhouse.io/acme/jobs/1",
					source: "greenhouse",
					description: "TypeScript and React role.",
					matchScore: 92,
					matchedKeywords: ["TypeScript", "React"],
					missingKeywords: [],
					fetchedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		localStore.getAggregatorConfig = async () => AggregatorConfigSchema.parse({});
		localStore.getAggregatorCache = async () => cache;
		localStore.getProfile = async () => profile;
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getQueueState = async () => QueueStateSchema.parse({});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<JobDiscoveryView profile={profile} history={HistoryStoreSchema.parse({})} />);
		});
		await flushMicrotasks();

		expect(container.querySelector('section[aria-label="Batch actions"]')).toBeNull();

		const checkbox = container.querySelector<HTMLInputElement>(
			'input[type="checkbox"][aria-label="Select Senior Frontend Engineer"]',
		);
		expect(checkbox).not.toBeNull();
		await act(async () => {
			checkbox?.click();
		});

		const batchSection = container.querySelector<HTMLElement>(
			'section[aria-label="Batch actions"]',
		);
		expect(batchSection).not.toBeNull();
		expect(batchSection?.className).toContain("sticky-action-bar");

		const activeObserver = observerRecords.find((r) => r.targets.includes(batchSection as Element));
		expect(activeObserver).toBeDefined();
		await act(async () => {
			activeObserver?.callback(
				[
					{
						target: batchSection as Element,
						borderBoxSize: [{ blockSize: 54, inlineSize: 420 }],
						contentBoxSize: [{ blockSize: 54, inlineSize: 420 }],
						contentRect: { height: 54 } as DOMRectReadOnly,
						devicePixelContentBoxSize: [],
					} as unknown as ResizeObserverEntry,
				],
				{} as ResizeObserver,
			);
		});
		expect(document.documentElement.style.getPropertyValue("--scroll-offset-bottom")).toBe(
			"calc(54px + var(--scroll-offset-buffer, 16px))",
		);

		const clearButton = Array.from(batchSection?.querySelectorAll("button") ?? []).find(
			(btn) => btn.textContent?.trim() === "Clear",
		);
		expect(clearButton).not.toBeNull();
		await act(async () => {
			clearButton?.click();
		});

		expect(container.querySelector('section[aria-label="Batch actions"]')).toBeNull();
		expect(document.documentElement.style.getPropertyValue("--scroll-offset-bottom")).toBe("0px");
	});
});

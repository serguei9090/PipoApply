import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { ChipRemoveButton, Combobox, ToggleChip } from "../../src/components/ui";
import {
	AggregatorCacheSchema,
	AggregatorConfigSchema,
	DEFAULT_AGGREGATOR_CONFIG,
	type DiscoveredJob,
	DiscoveredJobSchema,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";
import { CountrySelect } from "../../src/features/aggregator/components/CountrySelect";
import { JobDiscoveryView } from "../../src/features/aggregator/components/JobDiscoveryView";

async function flushMicrotasks() {
	await act(async () => {
		await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

function setNativeInputValue(input: HTMLInputElement, value: string) {
	const descriptor = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value");
	descriptor?.set?.call(input, value);
	input.dispatchEvent(new window.Event("input", { bubbles: true }));
}

function dispatchKey(target: EventTarget, key: string) {
	target.dispatchEvent(
		new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
	);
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
		snippet: overrides.snippet ?? "SQL, Python, and TypeScript.",
		matchScore: overrides.matchScore ?? 82,
		matchedKeywords: overrides.matchedKeywords ?? ["sql", "python"],
	});
}

describe("Combobox, ToggleChip, ChipRemoveButton, CountrySelect, and JobDiscoveryView accessibility", () => {
	let happyWindow: Window;
	let container: HTMLDivElement;
	let root: Root | null = null;
	let createRootFn: typeof import("react-dom/client").createRoot;

	const originalGlobals = {
		window: globalThis.window,
		document: globalThis.document,
		navigator: globalThis.navigator,
		HTMLElement: globalThis.HTMLElement,
		HTMLInputElement: globalThis.HTMLInputElement,
		HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
		HTMLSelectElement: globalThis.HTMLSelectElement,
		HTMLDialogElement: globalThis.HTMLDialogElement,
		Node: globalThis.Node,
		Event: globalThis.Event,
		MouseEvent: globalThis.MouseEvent,
		KeyboardEvent: globalThis.KeyboardEvent,
		MutationObserver: globalThis.MutationObserver,
		CSSStyleSheet: globalThis.CSSStyleSheet,
		CSS: globalThis.CSS,
		matchMedia: globalThis.matchMedia,
		IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
	};

	beforeEach(async () => {
		happyWindow = new Window({ url: "https://example.com/dashboard.html" });
		Object.assign(globalThis, {
			window: happyWindow,
			document: happyWindow.document,
			navigator: happyWindow.navigator,
			HTMLElement: happyWindow.HTMLElement,
			HTMLInputElement: happyWindow.HTMLInputElement,
			HTMLTextAreaElement: happyWindow.HTMLTextAreaElement,
			HTMLSelectElement: happyWindow.HTMLSelectElement,
			HTMLDialogElement: happyWindow.HTMLDialogElement,
			Node: happyWindow.Node,
			Event: happyWindow.Event,
			MouseEvent: happyWindow.MouseEvent,
			KeyboardEvent: happyWindow.KeyboardEvent,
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
		await localStore.clear();
		await happyWindow.close();
		Object.assign(globalThis, originalGlobals);
	});

	it("ToggleChip and ChipRemoveButton enforce native button semantics, aria states, 24x24px target classes, and focus-visible outlines", async () => {
		let pressedState = false;
		let removed = false;

		function Harness() {
			const [pressed, setPressed] = useState(false);
			return (
				<div>
					<ToggleChip
						pressed={pressed}
						onClick={() => {
							setPressed((v) => !v);
							pressedState = !pressed;
						}}
					>
						Remotive
					</ToggleChip>
					<ChipRemoveButton
						aria-label="Remove Stripe"
						tone="danger"
						onClick={() => {
							removed = true;
						}}
					/>
				</div>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<Harness />);
		});

		const chip = container.querySelector<HTMLButtonElement>("button[aria-pressed]");
		expect(chip).not.toBeNull();
		expect(chip?.type).toBe("button");
		expect(chip?.getAttribute("aria-pressed")).toBe("false");
		expect(chip?.className).toContain("min-h-6");
		expect(chip?.className).toContain("focus-visible:outline-[var(--color-focus-ring)]");

		await act(async () => {
			chip?.click();
		});
		expect(pressedState).toBe(true);
		expect(chip?.getAttribute("aria-pressed")).toBe("true");

		const removeBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Remove Stripe"]',
		);
		expect(removeBtn).not.toBeNull();
		expect(removeBtn?.type).toBe("button");
		expect(removeBtn?.className).toContain("min-h-6");
		expect(removeBtn?.className).toContain("min-w-6");
		expect(removeBtn?.className).toContain("focus-visible:outline-[var(--color-focus-ring)]");
		expect(removeBtn?.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");

		await act(async () => {
			removeBtn?.click();
		});
		expect(removed).toBe(true);
	});

	it("CountrySelect exposes linked label, combobox/listbox ARIA semantics, alias search, keyboard navigation, clear button target size, and focus restoration", async () => {
		function Harness() {
			const [country, setCountry] = useState("");
			return (
				<div>
					<CountrySelect label="Country / Region" value={country} onChange={setCountry} />
					<CountrySelect value={country} onChange={setCountry} />
					<Combobox
						label="Custom"
						value=""
						onChange={() => {}}
						options={[{ value: "a", label: "Alpha" }]}
					/>
				</div>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<Harness />);
		});

		const triggers = Array.from(
			container.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="listbox"]'),
		);
		expect(triggers.length).toBe(3);

		const labeledTrigger = triggers[0];
		const unlabeledTrigger = triggers[1];
		if (!labeledTrigger || !unlabeledTrigger) {
			throw new Error("Expected labeled and unlabeled triggers");
		}

		// Visible label linked via aria-labelledby
		const labelledBy = labeledTrigger.getAttribute("aria-labelledby");
		expect(labelledBy).toBeTruthy();
		const labelId = labelledBy?.split(" ")[0] ?? "";
		const labelEl = document.getElementById(labelId);
		expect(labelEl?.textContent).toBe("Country / Region");
		expect(labeledTrigger.getAttribute("aria-expanded")).toBe("false");
		expect(labeledTrigger.getAttribute("aria-controls")).toBeTruthy();

		// Unlabeled trigger falls back to aria-label
		expect(unlabeledTrigger.getAttribute("aria-label")).toBe("Filter by country");

		// Open popup -> focuses search combobox input with visible focus ring (no focus:outline-none)
		await act(async () => {
			labeledTrigger.click();
		});
		expect(labeledTrigger.getAttribute("aria-expanded")).toBe("true");

		const searchInput = container.querySelector<HTMLInputElement>('input[role="combobox"]');
		if (!searchInput) {
			throw new Error("Expected combobox search input");
		}
		expect(document.activeElement).toBe(searchInput);
		expect(searchInput.getAttribute("aria-autocomplete")).toBe("list");
		expect(searchInput.getAttribute("aria-controls")).toBe(
			labeledTrigger.getAttribute("aria-controls"),
		);
		expect(searchInput.className).not.toContain("focus:outline-none");
		expect(searchInput.className).toContain("focus-visible:outline-[var(--color-focus-ring)]");

		// Search input has programmatic label
		const searchLabel = container.querySelector(`label[for="${searchInput.id}"]`);
		expect(searchLabel?.textContent).toBe("Search countries");

		// Listbox and options use role="listbox", role="option", aria-selected
		const listbox = document.getElementById(labeledTrigger.getAttribute("aria-controls") ?? "");
		expect(listbox?.getAttribute("role")).toBe("listbox");
		const initialOptions = Array.from(listbox?.querySelectorAll('[role="option"]') ?? []);
		expect(initialOptions.length).toBeGreaterThan(10);
		expect(initialOptions[0]?.getAttribute("aria-selected")).toBe("true");

		// Keyboard navigation: ArrowDown, ArrowUp, End, Home update aria-activedescendant
		const initialActive = searchInput.getAttribute("aria-activedescendant");
		await act(async () => {
			dispatchKey(searchInput, "ArrowDown");
		});
		const afterDown = searchInput.getAttribute("aria-activedescendant");
		expect(afterDown).not.toBe(initialActive);
		expect(afterDown).toBe(initialOptions[1]?.id ?? null);

		await act(async () => {
			dispatchKey(searchInput, "ArrowUp");
		});
		expect(searchInput.getAttribute("aria-activedescendant")).toBe(initialOptions[0]?.id ?? null);

		await act(async () => {
			dispatchKey(searchInput, "End");
		});
		expect(searchInput.getAttribute("aria-activedescendant")).toBe(
			initialOptions[initialOptions.length - 1]?.id ?? null,
		);

		await act(async () => {
			dispatchKey(searchInput, "Home");
		});
		expect(searchInput.getAttribute("aria-activedescendant")).toBe(initialOptions[0]?.id ?? null);

		// Alias search ("UK" -> "United Kingdom") + Enter selects and restores focus to trigger
		await act(async () => {
			setNativeInputValue(searchInput, "UK");
		});
		const ukOptions = Array.from(listbox?.querySelectorAll('[role="option"]') ?? []);
		expect(ukOptions.length).toBe(1);
		expect(ukOptions[0]?.textContent).toBe("United Kingdom");

		await act(async () => {
			dispatchKey(searchInput, "Enter");
		});
		expect(labeledTrigger.getAttribute("aria-expanded")).toBe("false");
		expect(labeledTrigger.textContent).toContain("United Kingdom");
		expect(document.activeElement).toBe(labeledTrigger);

		// Clear button has 24x24px minimum target classes and restores focus to trigger
		const clearBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Clear country filter"]',
		);
		expect(clearBtn).not.toBeNull();
		expect(clearBtn?.className).toContain("min-h-6");
		expect(clearBtn?.className).toContain("min-w-6");
		await act(async () => {
			clearBtn?.click();
		});
		expect(labeledTrigger.textContent).toContain("Any Country");
		expect(document.activeElement).toBe(labeledTrigger);

		// Zero-match search renders role="status" outside role="listbox", and Escape restores focus
		await act(async () => {
			labeledTrigger.click();
		});
		const reopenedInput = container.querySelector<HTMLInputElement>('input[role="combobox"]');
		if (!reopenedInput) {
			throw new Error("Expected reopened combobox search input");
		}
		await act(async () => {
			setNativeInputValue(reopenedInput, "zzzz-no-country");
		});
		const statusMsg = container.querySelector('[role="status"]');
		expect(statusMsg?.textContent).toBe("No matching countries");
		expect(listbox?.contains(statusMsg)).toBe(false);

		await act(async () => {
			dispatchKey(reopenedInput, "Escape");
		});
		expect(labeledTrigger.getAttribute("aria-expanded")).toBe("false");
		expect(document.activeElement).toBe(labeledTrigger);
	});

	it("JobDiscoveryView exposes disclosure states, toggle chips, 24x24px remove/delete controls, ConfirmDialog guard, labeled filter, polite count, and dismissal focus transfer", async () => {
		const config = AggregatorConfigSchema.parse({
			...DEFAULT_AGGREGATOR_CONFIG,
			enabledPublicSources: ["remotive"],
			watchlist: [
				{ id: "w1", platform: "greenhouse", slug: "stripe", label: "Stripe", enabled: true },
			],
			savedSearches: [
				{
					id: "s1",
					name: "Remote SQL",
					keywords: ["sql"],
					location: "",
					remoteOnly: false,
					excludedTerms: [],
					minMatchScore: 0,
				},
			],
			activeSearchId: null,
		});
		const cache = AggregatorCacheSchema.parse({
			jobs: [
				makeJob({ jobKey: "j1", title: "Senior Data Analyst", company: "Stripe" }),
				makeJob({ jobKey: "j2", title: "Analytics Engineer", company: "Linear" }),
			],
			sourceMeta: {},
			updatedAt: "2026-12-17T00:00:00Z",
		});

		await localStore.setAggregatorConfig(config);
		await localStore.setAggregatorCache(cache);

		root = createRootFn(container);
		await act(async () => {
			root?.render(<JobDiscoveryView />);
		});
		await flushMicrotasks();

		// Sources disclosure button has aria-expanded and aria-controls
		const sourcesBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
			(b) => b.textContent?.includes("Sources (1 watchlist)"),
		);
		expect(sourcesBtn).toBeDefined();
		expect(sourcesBtn?.getAttribute("aria-expanded")).toBe("false");
		const sourcesControls = sourcesBtn?.getAttribute("aria-controls");
		expect(sourcesControls).toBeTruthy();

		await act(async () => {
			sourcesBtn?.click();
		});
		expect(sourcesBtn?.getAttribute("aria-expanded")).toBe("true");
		expect(document.getElementById(sourcesControls ?? "")).not.toBeNull();

		// Public remote board toggles expose aria-pressed
		const remotiveChip = Array.from(
			container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"),
		).find((b) => b.textContent?.trim() === "Remotive");
		const arbeitnowChip = Array.from(
			container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"),
		).find((b) => b.textContent?.trim() === "Arbeitnow");
		expect(remotiveChip?.getAttribute("aria-pressed")).toBe("true");
		expect(arbeitnowChip?.getAttribute("aria-pressed")).toBe("false");

		await act(async () => {
			arbeitnowChip?.click();
		});
		await flushMicrotasks();
		expect(arbeitnowChip?.getAttribute("aria-pressed")).toBe("true");

		// Watchlist remove button enforces 24x24px minimum target
		const removeStripeBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Remove Stripe"]',
		);
		expect(removeStripeBtn).not.toBeNull();
		expect(removeStripeBtn?.className).toContain("min-h-6");
		expect(removeStripeBtn?.className).toContain("min-w-6");

		// New Search disclosure button has aria-expanded and aria-controls
		const newSearchBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
			(b) => b.textContent?.includes("New Search"),
		);
		expect(newSearchBtn?.getAttribute("aria-expanded")).toBe("false");
		const newSearchControls = newSearchBtn?.getAttribute("aria-controls");
		expect(newSearchControls).toBeTruthy();

		await act(async () => {
			newSearchBtn?.click();
		});
		expect(newSearchBtn?.getAttribute("aria-expanded")).toBe("true");
		expect(document.getElementById(newSearchControls ?? "")).not.toBeNull();

		// Saved search pills expose aria-pressed
		const allJobsPill = Array.from(
			container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"),
		).find((b) => b.textContent?.trim() === "All Jobs");
		const savedPill = Array.from(
			container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"),
		).find((b) => b.textContent?.trim() === "Remote SQL");
		expect(allJobsPill?.getAttribute("aria-pressed")).toBe("true");
		expect(savedPill?.getAttribute("aria-pressed")).toBe("false");

		// Saved search delete button enforces 24x24px minimum target and opens ConfirmDialog
		const deleteSearchBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Delete saved search Remote SQL"]',
		);
		expect(deleteSearchBtn).not.toBeNull();
		expect(deleteSearchBtn?.className).toContain("min-h-6");
		expect(deleteSearchBtn?.className).toContain("min-w-6");

		await act(async () => {
			deleteSearchBtn?.click();
		});
		const dialog = container.querySelector<HTMLDialogElement>("dialog");
		expect(dialog).not.toBeNull();
		expect(dialog?.textContent).toContain("Delete saved search");
		expect(dialog?.textContent).toContain("Remote SQL");

		// Canceling ConfirmDialog preserves the saved search
		const cancelBtn = Array.from(dialog?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
			(b) => b.textContent?.trim() === "Cancel",
		);
		await act(async () => {
			cancelBtn?.click();
		});
		expect(container.querySelector("dialog")).toBeNull();
		expect(
			container.querySelector('button[aria-label="Delete saved search Remote SQL"]'),
		).not.toBeNull();

		// Confirming ConfirmDialog deletes the saved search
		await act(async () => {
			deleteSearchBtn?.click();
		});
		const confirmDialog = container.querySelector<HTMLDialogElement>("dialog");
		const confirmBtn = Array.from(
			confirmDialog?.querySelectorAll<HTMLButtonElement>("button") ?? [],
		).find((b) => b.textContent?.trim() === "Delete");
		await act(async () => {
			confirmBtn?.click();
		});
		await flushMicrotasks();
		expect(
			container.querySelector('button[aria-label="Delete saved search Remote SQL"]'),
		).toBeNull();

		// Live filter search input has programmatic label and focus-visible ring
		const filterInput = container.querySelector<HTMLInputElement>(
			'input[placeholder="Filter titles, companies, skills..."]',
		);
		expect(filterInput).not.toBeNull();
		expect(filterInput?.id).toBeTruthy();
		const filterLabel = container.querySelector(`label[for="${filterInput?.id}"]`);
		expect(filterLabel?.textContent).toBe("Filter jobs by title, company, or skills");
		expect(filterInput?.className).toContain("focus-visible:outline-[var(--color-focus-ring)]");

		// Filtered job count renders inside role="status" aria-live="polite" aria-atomic="true"
		const countStatus = Array.from(container.querySelectorAll('[role="status"]')).find((el) =>
			el.textContent?.includes("Showing 2 of 2 cached jobs"),
		);
		expect(countStatus).toBeDefined();
		expect(countStatus?.getAttribute("aria-live")).toBe("polite");
		expect(countStatus?.getAttribute("aria-atomic")).toBe("true");

		// Dismissing first job announces dismissal via polite status Toast and moves focus to next job card heading
		const dismissFirst = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Dismiss Senior Data Analyst"]',
		);
		expect(dismissFirst).not.toBeNull();
		await act(async () => {
			dismissFirst?.click();
		});
		await flushMicrotasks();

		const toastStatus = Array.from(container.querySelectorAll('[role="status"]')).find((el) =>
			el.textContent?.includes('Dismissed "Senior Data Analyst".'),
		);
		expect(toastStatus).toBeDefined();
		expect(toastStatus?.getAttribute("aria-live")).toBe("polite");
		expect(document.activeElement).not.toBe(document.body);
		expect(document.activeElement?.textContent).toBe("Analytics Engineer");

		// Dismissing last job moves focus to the EmptyState heading
		const dismissSecond = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Dismiss Analytics Engineer"]',
		);
		await act(async () => {
			dismissSecond?.click();
		});
		await flushMicrotasks();
		expect(document.activeElement).not.toBe(document.body);
		expect(document.activeElement?.textContent).toBe("No jobs fetched yet");
	});

	it("JobDiscoveryView restores a dismissed job via the 6000ms Undo toast at its prior index, preserves earlier dismissals, and focuses the restored heading", async () => {
		const scheduledDelays: number[] = [];
		const originalSetTimeout = happyWindow.setTimeout.bind(happyWindow);
		happyWindow.setTimeout = ((fn: () => void, delay?: number) => {
			scheduledDelays.push(delay ?? 0);
			return originalSetTimeout(fn, delay);
		}) as unknown as typeof happyWindow.setTimeout;

		const config = AggregatorConfigSchema.parse({
			...DEFAULT_AGGREGATOR_CONFIG,
			dismissedJobKeys: [],
		});
		const cache = AggregatorCacheSchema.parse({
			jobs: [
				makeJob({ jobKey: "j1", title: "Staff Engineer", company: "Stripe" }),
				makeJob({ jobKey: "j2", title: "Senior Data Analyst", company: "Linear" }),
				makeJob({ jobKey: "j3", title: "Analytics Engineer", company: "Vercel" }),
			],
			sourceMeta: {},
			updatedAt: "2026-12-17T00:00:00Z",
		});

		await localStore.setAggregatorConfig(config);
		await localStore.setAggregatorCache(cache);

		root = createRootFn(container);
		await act(async () => {
			root?.render(<JobDiscoveryView />);
		});
		await flushMicrotasks();

		// Dismiss first and second jobs consecutively
		const dismissFirst = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Dismiss Staff Engineer"]',
		);
		await act(async () => {
			dismissFirst?.click();
		});
		await flushMicrotasks();

		const dismissSecond = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Dismiss Senior Data Analyst"]',
		);
		await act(async () => {
			dismissSecond?.click();
		});
		await flushMicrotasks();

		// Both dismissals scheduled 6000ms Undo toasts
		expect(scheduledDelays.filter((d) => d === 6000).length).toBeGreaterThanOrEqual(2);

		const toastEl = Array.from(container.querySelectorAll('[role="status"]')).find((el) =>
			el.textContent?.includes('Dismissed "Senior Data Analyst".'),
		);
		expect(toastEl).toBeDefined();
		const undoBtn = Array.from(toastEl?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
			(b) => b.textContent?.trim() === "Undo",
		);
		expect(undoBtn).toBeDefined();

		await act(async () => {
			undoBtn?.click();
		});
		await flushMicrotasks();

		// Toast closes after Undo
		const remainingDismissToast = Array.from(container.querySelectorAll('[role="status"]')).find(
			(el) => el.textContent?.includes('Dismissed "Senior Data Analyst".'),
		);
		expect(remainingDismissToast).toBeUndefined();

		// Restored job is reinserted before Analytics Engineer while Staff Engineer stays dismissed
		const headings = Array.from(container.querySelectorAll("h3")).map((h) => h.textContent);
		expect(headings).toEqual(["Senior Data Analyst", "Analytics Engineer"]);
		expect(document.activeElement?.textContent).toBe("Senior Data Analyst");

		const persistedConfig = await localStore.getAggregatorConfig();
		const persistedCache = await localStore.getAggregatorCache();
		expect(persistedConfig.dismissedJobKeys).toEqual(["j1"]);
		expect(persistedCache.jobs.map((j) => j.jobKey)).toEqual(["j2", "j3"]);
	});

	it("JobDiscoveryView surfaces Restore dismissed (N) beside job count and inside EmptyState, clears dismissedJobKeys, restores session jobs, and notifies about next refresh", async () => {
		const config = AggregatorConfigSchema.parse({
			...DEFAULT_AGGREGATOR_CONFIG,
			dismissedJobKeys: ["older-session-job"],
		});
		const cache = AggregatorCacheSchema.parse({
			jobs: [
				makeJob({ jobKey: "j1", title: "Senior Data Analyst", company: "Stripe" }),
				makeJob({ jobKey: "j2", title: "Analytics Engineer", company: "Linear" }),
			],
			sourceMeta: {},
			updatedAt: "2026-12-17T00:00:00Z",
		});

		await localStore.setAggregatorConfig(config);
		await localStore.setAggregatorCache(cache);

		root = createRootFn(container);
		await act(async () => {
			root?.render(<JobDiscoveryView />);
		});
		await flushMicrotasks();

		// Restore dismissed (1) appears beside job count for pre-existing dismissed keys
		const initialRestoreBtn = Array.from(
			container.querySelectorAll<HTMLButtonElement>("button"),
		).find((b) => b.textContent?.includes("Restore dismissed (1)"));
		expect(initialRestoreBtn).toBeDefined();

		// Dismiss both jobs in this session to reach EmptyState
		await act(async () => {
			container
				.querySelector<HTMLButtonElement>('button[aria-label="Dismiss Senior Data Analyst"]')
				?.click();
		});
		await flushMicrotasks();
		expect(
			Array.from(container.querySelectorAll<HTMLButtonElement>("button")).some((b) =>
				b.textContent?.includes("Restore dismissed (2)"),
			),
		).toBe(true);

		await act(async () => {
			container
				.querySelector<HTMLButtonElement>('button[aria-label="Dismiss Analytics Engineer"]')
				?.click();
		});
		await flushMicrotasks();

		// EmptyState shows Restore dismissed (3) alongside Refresh Jobs
		expect(container.textContent).toContain("No jobs fetched yet");
		const emptyRestoreBtn = Array.from(
			container.querySelectorAll<HTMLButtonElement>("button"),
		).find((b) => b.textContent?.includes("Restore dismissed (3)"));
		expect(emptyRestoreBtn).toBeDefined();

		await act(async () => {
			emptyRestoreBtn?.click();
		});
		await flushMicrotasks();

		// All dismissedJobKeys cleared, in-session jobs restored in original order, focus moved to first restored job
		const persistedConfig = await localStore.getAggregatorConfig();
		const persistedCache = await localStore.getAggregatorCache();
		expect(persistedConfig.dismissedJobKeys).toEqual([]);
		expect(persistedCache.jobs.map((j) => j.jobKey)).toEqual(["j1", "j2"]);

		const headings = Array.from(container.querySelectorAll("h3")).map((h) => h.textContent);
		expect(headings).toEqual(["Senior Data Analyst", "Analytics Engineer"]);
		expect(document.activeElement?.textContent).toBe("Senior Data Analyst");

		// Restore button is hidden once dismissedJobKeys is empty
		expect(
			Array.from(container.querySelectorAll<HTMLButtonElement>("button")).some((b) =>
				b.textContent?.includes("Restore dismissed"),
			),
		).toBe(false);

		// Toast notes that older dismissed jobs will return on the next refresh
		const restoreToast = Array.from(container.querySelectorAll('[role="status"]')).find((el) =>
			el.textContent?.includes("next refresh"),
		);
		expect(restoreToast).toBeDefined();
		expect(restoreToast?.textContent).toContain("Restored 2 dismissed jobs");
		expect(restoreToast?.textContent).toContain(
			"1 older dismissed job will return on the next refresh",
		);
	});
});

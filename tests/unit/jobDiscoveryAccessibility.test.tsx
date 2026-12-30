import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { Window } from "happy-dom";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { ChipRemoveButton, Combobox, ToggleChip } from "../../src/components/ui";
import { PipoMessageSchema } from "../../src/core/messaging/protocol";
import {
	AggregatorCacheSchema,
	AggregatorConfigSchema,
	DEFAULT_AGGREGATOR_CONFIG,
	type DiscoveredJob,
	DiscoveredJobSchema,
	HistoryStoreSchema,
	QueueStateSchema,
} from "../../src/core/schema";
import { STORAGE_KEYS, localStore } from "../../src/core/storage";
import { CountrySelect } from "../../src/features/aggregator/components/CountrySelect";
import {
	JOB_DISCOVERY_PAGE_SIZE,
	JobDiscoveryView,
} from "../../src/features/aggregator/components/JobDiscoveryView";
import * as historyDedup from "../../src/features/history/utils/historyDedup";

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
		...(overrides.description !== undefined ? { description: overrides.description } : {}),
		matchScore: overrides.matchScore === undefined ? 82 : overrides.matchScore,
		matchedKeywords: overrides.matchedKeywords ?? ["sql", "python"],
		missingKeywords: overrides.missingKeywords ?? [],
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
		chrome: (globalThis as Record<string, unknown>).chrome,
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
		if (originalGlobals.chrome === undefined) {
			Reflect.deleteProperty(globalThis, "chrome");
		}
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
		expect(labeledTrigger.getAttribute("aria-controls")).toBeNull();

		// Unlabeled trigger uses composite aria-labelledby referencing sr-only label + visible value
		expect(unlabeledTrigger.getAttribute("aria-label")).toBeNull();
		const unlabeledLabelledBy = unlabeledTrigger.getAttribute("aria-labelledby");
		expect(unlabeledLabelledBy).toBeTruthy();
		const [unlabeledLabelId, unlabeledValueId] = (unlabeledLabelledBy ?? "").split(" ");
		expect(document.getElementById(unlabeledLabelId ?? "")?.textContent).toBe("Filter by country");
		expect(document.getElementById(unlabeledValueId ?? "")?.textContent).toBe("Any Country");

		// Open popup -> focuses search combobox input with visible focus ring (no focus:outline-none)
		await act(async () => {
			labeledTrigger.click();
		});
		expect(labeledTrigger.getAttribute("aria-expanded")).toBe("true");
		expect(labeledTrigger.getAttribute("aria-controls")).toBeTruthy();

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
		expect(document.activeElement?.textContent).toBe("All cached jobs are hidden");
	});

	it("JobDiscoveryView renders split-pane inspector, batch queue bar, Undo toast, Show Hidden restore, and local rescoring", async () => {
		const sentMessages: unknown[] = [];
		const originalChrome = (globalThis as Record<string, unknown>).chrome;
		(globalThis as Record<string, unknown>).chrome = {
			runtime: {
				sendMessage: async (msg: unknown) => {
					sentMessages.push(msg);
					return { ok: true };
				},
			},
		};

		try {
			const cache = AggregatorCacheSchema.parse({
				jobs: [
					makeJob({
						jobKey: "j1",
						title: "Senior Frontend Engineer",
						company: "Linear",
						location: "Remote (US)",
						url: "https://boards.greenhouse.io/linear/jobs/1",
						description:
							"Build keyboard-first React and TypeScript interfaces.\n\nExperience with GraphQL, Rust, and WebAssembly is a plus.",
						matchScore: 86,
						matchedKeywords: ["TypeScript", "React", "GraphQL"],
						missingKeywords: ["Rust", "WebAssembly"],
					}),
					makeJob({
						jobKey: "j2",
						title: "Staff UI Engineer",
						company: "Vercel",
						location: "Remote (Global)",
						url: "https://boards.greenhouse.io/vercel/jobs/2",
						description:
							"Lead design systems architecture with Next.js, TypeScript, CSS, and Accessibility.",
						matchScore: 82,
						matchedKeywords: ["TypeScript", "Next.js", "CSS"],
						missingKeywords: ["Design Systems"],
					}),
					makeJob({
						jobKey: "j3",
						title: "Principal Frontend Architect",
						company: "Raycast",
						location: "Remote (EU/US)",
						url: "https://jobs.ashbyhq.com/raycast/jobs/3",
						source: "ashby",
						description: "Architect local-first web workspaces in TypeScript and React.",
						matchScore: 71,
						matchedKeywords: ["TypeScript", "React"],
						missingKeywords: ["Swift", "C++"],
					}),
				],
				sourceMeta: {},
				updatedAt: "2026-12-17T00:00:00Z",
				scoredResumeHash: null,
			});

			await localStore.setAggregatorConfig(DEFAULT_AGGREGATOR_CONFIG);
			await localStore.setAggregatorCache(cache);

			root = createRootFn(container);
			await act(async () => {
				root?.render(<JobDiscoveryView />);
			});
			await flushMicrotasks();

			// Right inspector displays first job's full description, matched skills, and missing skills
			expect(container.textContent).toContain("Match Breakdown");
			expect(container.textContent).toContain("3 of 5 required skills matched");
			expect(container.textContent).toContain("WebAssembly");
			expect(container.textContent).toContain(
				"Build keyboard-first React and TypeScript interfaces.",
			);

			// Clicking second row updates the inspector without opening a tab
			const secondRowButton = Array.from(
				container.querySelectorAll<HTMLButtonElement>("h3 button"),
			).find((el) => el.textContent === "Staff UI Engineer");
			expect(secondRowButton).toBeDefined();
			await act(async () => {
				secondRowButton?.click();
			});
			expect(container.textContent).toContain(
				"Lead design systems architecture with Next.js, TypeScript, CSS, and Accessibility.",
			);
			expect(container.textContent).toContain("Design Systems");

			// Checking three rows shows floating batch bar and sends all three URLs via QUEUE_ADD_URLS
			const checkboxes = Array.from(
				container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
			);
			expect(checkboxes.length).toBe(3);
			for (const checkbox of checkboxes) {
				await act(async () => {
					checkbox.click();
				});
			}
			expect(container.textContent).toContain("3 selected");
			const batchQueueBtn = Array.from(
				container.querySelectorAll<HTMLButtonElement>("button"),
			).find((btn) => btn.textContent?.includes("Send 3 to Queue"));
			expect(batchQueueBtn).toBeDefined();
			await act(async () => {
				batchQueueBtn?.click();
			});
			await flushMicrotasks();

			const queueCall = sentMessages.find(
				(m) =>
					typeof m === "object" && m !== null && (m as { type?: string }).type === "QUEUE_ADD_URLS",
			) as { type: string; urls: string[] } | undefined;
			expect(queueCall).toBeDefined();
			expect(queueCall?.urls).toEqual([
				"https://boards.greenhouse.io/linear/jobs/1",
				"https://boards.greenhouse.io/vercel/jobs/2",
				"https://jobs.ashbyhq.com/raycast/jobs/3",
			]);
			const queuedBadges = Array.from(container.querySelectorAll("span")).filter(
				(el) => el.textContent?.trim() === "Queued",
			);
			expect(queuedBadges.length).toBeGreaterThanOrEqual(3);

			// Dismissing selected job keeps it in cache.jobs, shows Undo toast, and Undo restores it
			const dismissBtn = container.querySelector<HTMLButtonElement>(
				'button[aria-label="Dismiss Staff UI Engineer"]',
			);
			expect(dismissBtn).not.toBeNull();
			await act(async () => {
				dismissBtn?.click();
			});
			await flushMicrotasks();

			const storedCacheAfterDismiss = await localStore.getAggregatorCache();
			expect(storedCacheAfterDismiss.jobs).toHaveLength(3);
			expect(container.textContent).toContain("Show Hidden (1)");

			const undoBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
				(btn) => btn.textContent?.trim() === "Undo",
			);
			expect(undoBtn).toBeDefined();
			await act(async () => {
				undoBtn?.click();
			});
			await flushMicrotasks();
			expect(container.textContent).toContain("Show Hidden (0)");

			// Dismiss again and restore via Show Hidden toggle
			const secondButtonAgain = Array.from(
				container.querySelectorAll<HTMLButtonElement>("h3 button"),
			).find((el) => el.textContent === "Staff UI Engineer");
			await act(async () => {
				secondButtonAgain?.click();
			});
			const dismissBtnAgain = container.querySelector<HTMLButtonElement>(
				'button[aria-label="Dismiss Staff UI Engineer"]',
			);
			await act(async () => {
				dismissBtnAgain?.click();
			});
			await flushMicrotasks();
			expect(container.textContent).toContain("Show Hidden (1)");

			const showHiddenSwitch = Array.from(
				container.querySelectorAll<HTMLButtonElement>('button[role="switch"]'),
			).find((btn) => btn.parentElement?.textContent?.includes("Show Hidden (1)"));
			expect(showHiddenSwitch).toBeDefined();
			await act(async () => {
				showHiddenSwitch?.click();
			});
			await flushMicrotasks();

			const restoreBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
				(btn) => btn.textContent?.trim() === "Restore",
			);
			expect(restoreBtn).toBeDefined();
			await act(async () => {
				restoreBtn?.click();
			});
			await flushMicrotasks();
			expect(container.textContent).toContain("Show Hidden (0)");
		} finally {
			(globalThis as Record<string, unknown>).chrome = originalChrome;
		}
	});

	it("surfaces active saved search rules and live filters in summary strip, supports inline edit and form validation, uses shared Select with dynamic sources, recovers from empty filtered state, and explains refresh caching", async () => {
		const config = AggregatorConfigSchema.parse({
			...DEFAULT_AGGREGATOR_CONFIG,
			enabledPublicSources: ["remotive"],
			watchlist: [
				{ id: "w1", platform: "greenhouse", slug: "stripe", label: "Stripe", enabled: true },
				{ id: "w2", platform: "ashby", slug: "disabledco", label: "DisabledCo", enabled: false },
			],
			savedSearches: [
				{
					id: "s1",
					name: "Senior Data Analyst - Remote",
					keywords: ["sql", "python"],
					location: "United States",
					remoteOnly: true,
					excludedTerms: ["intern"],
					minMatchScore: 60,
				},
			],
			activeSearchId: "s1",
		});
		const cache = AggregatorCacheSchema.parse({
			jobs: [
				makeJob({
					jobKey: "j1",
					title: "Senior Data Analyst",
					company: "Stripe",
					location: "United States (Remote)",
					remote: true,
					source: "greenhouse",
					matchScore: 88,
				}),
				makeJob({
					jobKey: "j2",
					title: "Frontend Engineer",
					company: "Linear",
					location: "London, UK",
					remote: false,
					source: "lever",
					matchScore: 50,
				}),
			],
			sourceMeta: {},
			updatedAt: "2026-12-17T00:00:00Z",
		});

		await localStore.setAggregatorConfig(config);
		await localStore.setAggregatorCache(cache);

		const sentMessages: unknown[] = [];
		const originalChrome = (globalThis as Record<string, unknown>).chrome;
		(globalThis as Record<string, unknown>).chrome = {
			runtime: {
				sendMessage: async (msg: unknown) => {
					sentMessages.push(msg);
					const typed = msg as { type?: string; force?: boolean };
					if (typed.type === "AGGREGATOR_REFRESH") {
						return {
							ok: true,
							jobCount: 2,
							fetchedSources: typed.force ? 2 : 0,
							skippedSources: typed.force ? 0 : 2,
							errors: [],
						};
					}
					return { ok: true };
				},
			},
		};

		try {
			root = createRootFn(container);
			await act(async () => {
				root?.render(<JobDiscoveryView />);
			});
			await flushMicrotasks();

			// 1. Active filter summary strip shows all active saved search rules and Clear All Filters
			expect(container.textContent).toContain("Preset: Senior Data Analyst - Remote");
			expect(container.textContent).toContain("Keywords: sql, python");
			expect(container.textContent).toContain("Exclude: intern");
			expect(container.textContent).toContain("Preset location: United States");
			expect(container.textContent).toContain("Preset: Remote only");
			expect(container.textContent).toContain("Preset: 60%+ Match");

			// 2. Both dropdowns use shared Select with focus-visible rings and dynamic sources only
			const sourceSelect = container.querySelector<HTMLSelectElement>(
				'select[aria-label="Filter by source"]',
			);
			const scoreSelect = container.querySelector<HTMLSelectElement>(
				'select[aria-label="Minimum match score"]',
			);
			expect(sourceSelect).not.toBeNull();
			expect(scoreSelect).not.toBeNull();
			expect(sourceSelect?.className).toContain("focus-visible:outline-[var(--color-focus-ring)]");
			expect(scoreSelect?.className).toContain("focus-visible:outline-[var(--color-focus-ring)]");

			const sourceValues = Array.from(sourceSelect?.options ?? []).map((o) => o.value);
			// Enabled watchlist (greenhouse), cached job (lever), enabled public board (remotive)
			expect(sourceValues).toEqual(["all", "greenhouse", "lever", "remotive"]);
			// Unconfigured paid APIs and disabled watchlist platforms must not appear
			expect(sourceValues).not.toContain("adzuna");
			expect(sourceValues).not.toContain("jsearch");
			expect(sourceValues).not.toContain("ashby");

			// 3. Adding a live filter that returns 0 matches shows accurate EmptyState + Clear Filters button
			const filterInput = container.querySelector<HTMLInputElement>(
				'input[placeholder="Filter titles, companies, skills..."]',
			);
			if (!filterInput) throw new Error("Expected filter input");
			await act(async () => {
				setNativeInputValue(filterInput, "nonexistent-role-xyz");
			});
			expect(container.textContent).toContain('Search: "nonexistent-role-xyz"');
			expect(container.textContent).toContain("No jobs match your filters");
			expect(container.textContent).not.toContain("live filter chips");

			const clearFiltersBtn = Array.from(
				container.querySelectorAll<HTMLButtonElement>("button"),
			).find((b) => b.textContent?.trim() === "Clear Filters");
			expect(clearFiltersBtn).toBeDefined();
			await act(async () => {
				clearFiltersBtn?.click();
			});
			await flushMicrotasks();

			// All live filters and activeSearchId are reset; both cached jobs are visible again
			expect(container.textContent).toContain("Showing 2 of 2 cached jobs");
			const updatedAfterClear = await localStore.getAggregatorConfig();
			expect(updatedAfterClear.activeSearchId).toBeNull();

			// 4. Inline Edit on saved search chip pre-fills semantic form and updates storage while keeping it active
			const editSearchBtn = container.querySelector<HTMLButtonElement>(
				'button[aria-label="Edit saved search Senior Data Analyst - Remote"]',
			);
			expect(editSearchBtn).not.toBeNull();
			await act(async () => {
				editSearchBtn?.click();
			});

			const searchForm = container.querySelector<HTMLFormElement>("form");
			expect(searchForm).not.toBeNull();
			const nameInput = container.querySelector<HTMLInputElement>(
				'input[placeholder="e.g. Senior Data Analyst - Remote"]',
			);
			expect(nameInput?.value).toBe("Senior Data Analyst - Remote");

			// Submitting with blank name shows inline error and focuses name input
			if (!nameInput) throw new Error("Expected profile name input");
			await act(async () => {
				setNativeInputValue(nameInput, "   ");
			});
			await act(async () => {
				searchForm?.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
			});
			const alertEl = searchForm?.querySelector('[role="alert"]');
			expect(alertEl?.textContent).toContain("Profile name is required.");
			expect(document.activeElement).toBe(nameInput);

			// Entering a valid updated name and submitting updates storage and keeps profile active
			await act(async () => {
				setNativeInputValue(nameInput, "Staff Data Analyst - US");
			});
			await act(async () => {
				searchForm?.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
			});
			await flushMicrotasks();

			const updatedConfig = await localStore.getAggregatorConfig();
			expect(updatedConfig.savedSearches[0]?.name).toBe("Staff Data Analyst - US");
			expect(updatedConfig.activeSearchId).toBe("s1");
			expect(container.textContent).toContain("Preset: Staff Data Analyst - US");

			// 5. Split Refresh Jobs button shows cache guidance popover without aria-haspopup="true" and 0-fetched refresh shows info toast
			const refreshOptionsBtn = container.querySelector<HTMLButtonElement>(
				'button[aria-label="Refresh options"]',
			);
			expect(refreshOptionsBtn).not.toBeNull();
			expect(refreshOptionsBtn?.getAttribute("aria-expanded")).toBe("false");
			expect(refreshOptionsBtn?.getAttribute("aria-haspopup")).toBeNull();
			await act(async () => {
				refreshOptionsBtn?.click();
			});
			expect(refreshOptionsBtn?.getAttribute("aria-expanded")).toBe("true");
			const popoverId = refreshOptionsBtn?.getAttribute("aria-controls") ?? "";
			const popover = document.getElementById(popoverId);
			expect(popover?.textContent).toContain("6-hour cache");
			expect(popover?.textContent).toContain("12-hour cooldown");

			// Escape closes the Popover and restores focus to Refresh options trigger
			const forceRefreshBtn = Array.from(
				popover?.querySelectorAll<HTMLButtonElement>("button") ?? [],
			).find((b) => b.textContent?.trim() === "Force Refresh");
			forceRefreshBtn?.focus();
			await act(async () => {
				document.dispatchEvent(
					new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
				);
			});
			expect(refreshOptionsBtn?.getAttribute("aria-expanded")).toBe("false");
			expect(document.getElementById(popoverId)).toBeNull();
			expect(document.activeElement).toBe(refreshOptionsBtn ?? null);

			// Reopen popover, then clicking outside (Refresh Jobs) closes it
			await act(async () => {
				refreshOptionsBtn?.click();
			});
			expect(refreshOptionsBtn?.getAttribute("aria-expanded")).toBe("true");

			// Trigger Refresh Jobs (returns fetchedSources: 0, skippedSources: 2) -> info toast
			const refreshJobsBtn = Array.from(
				container.querySelectorAll<HTMLButtonElement>("button"),
			).find((b) => b.textContent?.trim() === "Refresh Jobs");
			await act(async () => {
				refreshJobsBtn?.click();
			});
			await flushMicrotasks();

			const infoToast = Array.from(container.querySelectorAll('[role="status"]')).find((el) =>
				el.textContent?.includes("within their cache window"),
			);
			expect(infoToast).toBeDefined();
			expect(infoToast?.className).toContain("bg-surface");
			expect(infoToast?.className).not.toContain("color-success-soft");
			expect(sentMessages).toContainEqual({ type: "AGGREGATOR_REFRESH", force: false });
		} finally {
			(globalThis as Record<string, unknown>).chrome = originalChrome;
		}
	});

	it("JobDiscoveryView sends a valid top-level LOG_APPLICATION payload, keeps saved cards visible under Hide Applied, and hides only applied statuses", async () => {
		const sentMessages: unknown[] = [];
		(globalThis as Record<string, unknown>).chrome = {
			runtime: {
				sendMessage: async (message: unknown) => {
					sentMessages.push(message);
					return { ok: true };
				},
			},
		};

		const freshJob = makeJob({
			jobKey: "j-fresh",
			title: "Platform Engineer",
			company: "Stripe",
			atsPlatform: "greenhouse",
			matchScore: 88,
			snippet: "Distributed systems with Go and TypeScript.",
		});
		const preSavedJob = makeJob({
			jobKey: "j-saved",
			title: "Saved Role",
			company: "Linear",
		});
		const appliedJob = makeJob({
			jobKey: "j-applied",
			title: "Already Applied Role",
			company: "Vercel",
		});

		await localStore.setAggregatorConfig(
			AggregatorConfigSchema.parse({
				...DEFAULT_AGGREGATOR_CONFIG,
				activeSearchId: null,
			}),
		);
		await localStore.setAggregatorCache(
			AggregatorCacheSchema.parse({
				jobs: [freshJob, preSavedJob, appliedJob],
				sourceMeta: {},
				updatedAt: "2026-12-17T00:00:00Z",
			}),
		);
		await localStore.setHistory(
			HistoryStoreSchema.parse({
				entries: [
					{
						id: "h-saved",
						canonicalUrl: preSavedJob.url,
						rawUrl: preSavedJob.url,
						company: preSavedJob.company,
						role: preSavedJob.title,
						status: "saved",
						createdAt: "2026-12-17T00:00:00Z",
						updatedAt: "2026-12-17T00:00:00Z",
					},
					{
						id: "h-applied",
						canonicalUrl: appliedJob.url,
						rawUrl: appliedJob.url,
						company: appliedJob.company,
						role: appliedJob.title,
						status: "submitted",
						createdAt: "2026-12-17T00:00:00Z",
						updatedAt: "2026-12-17T00:00:00Z",
					},
				],
			}),
		);

		root = createRootFn(container);
		await act(async () => {
			root?.render(<JobDiscoveryView />);
		});
		await flushMicrotasks();

		// With Hide Applied enabled by default: fresh and saved jobs are visible, submitted job is hidden
		const getJobRowButtons = () =>
			Array.from(container.querySelectorAll<HTMLButtonElement>("h3 button"));
		expect(getJobRowButtons().map((b) => b.textContent)).toEqual([
			"Platform Engineer",
			"Saved Role",
		]);

		// Helper to select a job row in the split-pane list and read buttons from the Job Inspector pane
		const selectJobAndGetInspectorButtons = async (title: string) => {
			const rowButton = getJobRowButtons().find((b) => b.textContent === title);
			expect(rowButton).toBeDefined();
			await act(async () => {
				rowButton?.click();
			});
			await flushMicrotasks();
			return Array.from(container.querySelectorAll<HTMLButtonElement>("button"));
		};

		// Pre-saved job renders disabled "Saved" button when inspected
		const preSavedBtn = (await selectJobAndGetInspectorButtons("Saved Role")).find(
			(b) => b.textContent?.trim() === "Saved",
		);
		expect(preSavedBtn).toBeDefined();
		expect(preSavedBtn?.disabled).toBe(true);

		// Click "Save" on fresh job in the inspector
		const saveBtn = (await selectJobAndGetInspectorButtons("Platform Engineer")).find(
			(b) => b.textContent?.trim() === "Save",
		);
		expect(saveBtn).toBeDefined();
		expect(saveBtn?.disabled).toBe(false);

		await act(async () => {
			saveBtn?.click();
		});
		await flushMicrotasks();

		// Payload passes PipoMessageSchema with top-level fields and no nested entry
		expect(sentMessages).toHaveLength(1);
		const payload = sentMessages[0] as Record<string, unknown>;
		expect("entry" in payload).toBe(false);
		const parsed = PipoMessageSchema.safeParse(payload);
		expect(parsed.success).toBe(true);
		expect(payload).toMatchObject({
			type: "LOG_APPLICATION",
			url: freshJob.url,
			company: freshJob.company,
			role: freshJob.title,
			atsPlatform: freshJob.atsPlatform,
			jobKey: freshJob.jobKey,
			status: "saved",
			matchScore: freshJob.matchScore,
			jobDescription: freshJob.snippet,
		});

		// Card stays mounted under Hide Applied with disabled "Saved" button and success toast
		expect(getJobRowButtons().map((b) => b.textContent)).toEqual([
			"Platform Engineer",
			"Saved Role",
		]);
		const updatedSaveBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
			(b) => b.textContent?.trim() === "Saved",
		);
		expect(updatedSaveBtn).toBeDefined();
		expect(updatedSaveBtn?.disabled).toBe(true);

		const successToast = Array.from(container.querySelectorAll('[role="status"]')).find((el) =>
			el.textContent?.includes('Saved "Platform Engineer" to History.'),
		);
		expect(successToast).toBeDefined();

		// Toggling Hide Applied off reveals the applied job with disabled "Saved" button
		const hideAppliedSwitch = Array.from(
			container.querySelectorAll<HTMLButtonElement>('button[role="switch"]'),
		).find((btn) => btn.closest("label, div")?.textContent?.includes("Hide Applied"));
		expect(hideAppliedSwitch).toBeDefined();

		await act(async () => {
			hideAppliedSwitch?.click();
		});
		await flushMicrotasks();

		expect(getJobRowButtons().map((b) => b.textContent)).toEqual([
			"Platform Engineer",
			"Saved Role",
			"Already Applied Role",
		]);
		const appliedSaveBtn = (await selectJobAndGetInspectorButtons("Already Applied Role")).find(
			(b) => b.textContent?.trim() === "Saved",
		);
		expect(appliedSaveBtn).toBeDefined();
		expect(appliedSaveBtn?.disabled).toBe(true);
	});

	it("JobDiscoveryView shows danger toasts and preserves button state when Save or Send to Queue fails", async () => {
		let nextBehavior: "error-response" | "undefined-response" | "reject" = "error-response";
		(globalThis as Record<string, unknown>).chrome = {
			runtime: {
				sendMessage: async () => {
					if (nextBehavior === "error-response") {
						return { ok: false, error: "Background rejected request." };
					}
					if (nextBehavior === "undefined-response") {
						return undefined;
					}
					throw new Error("Extension context invalidated");
				},
			},
		};

		const job = makeJob({ jobKey: "j-fail", title: "Staff Backend Engineer", company: "Acme" });
		await localStore.setAggregatorConfig(
			AggregatorConfigSchema.parse({
				...DEFAULT_AGGREGATOR_CONFIG,
				activeSearchId: null,
			}),
		);
		await localStore.setAggregatorCache(
			AggregatorCacheSchema.parse({
				jobs: [job],
				sourceMeta: {},
				updatedAt: "2026-12-17T00:00:00Z",
			}),
		);

		root = createRootFn(container);
		await act(async () => {
			root?.render(<JobDiscoveryView />);
		});
		await flushMicrotasks();

		const getSaveBtn = () =>
			Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
				(b) => b.textContent?.trim() === "Save" || b.textContent?.trim() === "Saved",
			);
		const getQueueBtn = () =>
			Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
				(b) => b.textContent?.trim() === "Send to Queue" || b.textContent?.trim() === "Queued",
			);

		// 1. Save receives { ok: false, error }
		nextBehavior = "error-response";
		await act(async () => {
			getSaveBtn()?.click();
		});
		await flushMicrotasks();
		expect(getSaveBtn()?.textContent?.trim()).toBe("Save");
		expect(getSaveBtn()?.disabled).toBe(false);
		expect(container.querySelector('[role="alert"]')?.textContent).toContain(
			"Background rejected request.",
		);

		// 2. Save receives undefined (dropped by background validator)
		nextBehavior = "undefined-response";
		await act(async () => {
			getSaveBtn()?.click();
		});
		await flushMicrotasks();
		expect(getSaveBtn()?.textContent?.trim()).toBe("Save");
		expect(getSaveBtn()?.disabled).toBe(false);
		expect(container.querySelector('[role="alert"]')?.textContent).toContain(
			'Failed to save "Staff Backend Engineer" to History.',
		);

		// 3. Send to Queue rejects
		nextBehavior = "reject";
		await act(async () => {
			getQueueBtn()?.click();
		});
		await flushMicrotasks();
		expect(getQueueBtn()?.textContent?.trim()).toBe("Send to Queue");
		expect(getQueueBtn()?.disabled).toBe(false);
		expect(container.querySelector('[role="alert"]')?.textContent).toContain(
			"Extension context invalidated",
		);
	});

	it("JobDiscoveryView shows danger toasts and preserves selection and queue state when batch Send to Queue fails", async () => {
		let nextBehavior: "error-response" | "undefined-response" | "reject" = "error-response";
		(globalThis as Record<string, unknown>).chrome = {
			runtime: {
				sendMessage: async () => {
					if (nextBehavior === "error-response") {
						return { ok: false, error: "Queue capacity exceeded." };
					}
					if (nextBehavior === "undefined-response") {
						return undefined;
					}
					throw new Error("Extension context invalidated");
				},
			},
		};

		const jobOne = makeJob({
			jobKey: "j-batch-1",
			title: "Staff Backend Engineer",
			company: "Acme",
			url: "https://boards.greenhouse.io/acme/jobs/101",
		});
		const jobTwo = makeJob({
			jobKey: "j-batch-2",
			title: "Principal Platform Engineer",
			company: "Beta",
			url: "https://boards.greenhouse.io/beta/jobs/202",
		});
		await localStore.setAggregatorConfig(
			AggregatorConfigSchema.parse({
				...DEFAULT_AGGREGATOR_CONFIG,
				activeSearchId: null,
			}),
		);
		await localStore.setAggregatorCache(
			AggregatorCacheSchema.parse({
				jobs: [jobOne, jobTwo],
				sourceMeta: {},
				updatedAt: "2026-12-17T00:00:00Z",
			}),
		);

		root = createRootFn(container);
		await act(async () => {
			root?.render(<JobDiscoveryView />);
		});
		await flushMicrotasks();

		const getCheckboxes = () =>
			Array.from(container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
		const getBatchQueueBtn = (count: number) =>
			Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((btn) =>
				btn.textContent?.includes(`Send ${count} to Queue`),
			);
		const getInspectorQueueBtn = () =>
			Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
				(b) => b.textContent?.trim() === "Send to Queue" || b.textContent?.trim() === "Queued",
			);
		const getQueuedBadges = () =>
			Array.from(container.querySelectorAll("span")).filter(
				(el) => el.textContent?.trim() === "Queued",
			);

		for (const checkbox of getCheckboxes()) {
			await act(async () => {
				checkbox.click();
			});
		}
		expect(container.textContent).toContain("2 selected");

		const assertBatchStatePreserved = (expectedCount: number) => {
			const checkedBoxes = getCheckboxes().filter((cb) => cb.checked);
			expect(checkedBoxes).toHaveLength(expectedCount);
			expect(container.textContent).toContain(`${expectedCount} selected`);
			expect(getBatchQueueBtn(expectedCount)).toBeDefined();
			expect(getQueuedBadges()).toHaveLength(0);
			expect(getInspectorQueueBtn()?.textContent?.trim()).toBe("Send to Queue");
			expect(getInspectorQueueBtn()?.disabled).toBe(false);
		};

		// 1. Batch receives { ok: false, error }
		nextBehavior = "error-response";
		await act(async () => {
			getBatchQueueBtn(2)?.click();
		});
		await flushMicrotasks();
		expect(container.querySelector('[role="alert"]')?.textContent).toContain(
			"Queue capacity exceeded.",
		);
		assertBatchStatePreserved(2);

		// 2. Batch receives undefined (dropped by background validator)
		nextBehavior = "undefined-response";
		await act(async () => {
			getBatchQueueBtn(2)?.click();
		});
		await flushMicrotasks();
		expect(container.querySelector('[role="alert"]')?.textContent).toContain(
			"Failed to send 2 jobs to Tab Queue.",
		);
		assertBatchStatePreserved(2);

		// 3. Batch sendMessage rejects
		nextBehavior = "reject";
		await act(async () => {
			getBatchQueueBtn(2)?.click();
		});
		await flushMicrotasks();
		expect(container.querySelector('[role="alert"]')?.textContent).toContain(
			"Extension context invalidated",
		);
		assertBatchStatePreserved(2);

		// 4. Missing chrome.runtime.sendMessage API (also checks singular pluralization for 1 job)
		(globalThis as Record<string, unknown>).chrome = { runtime: {} };
		await act(async () => {
			getBatchQueueBtn(2)?.click();
		});
		await flushMicrotasks();
		expect(container.querySelector('[role="alert"]')?.textContent).toContain(
			"Failed to send 2 jobs to Tab Queue.",
		);
		assertBatchStatePreserved(2);

		await act(async () => {
			getCheckboxes()[1]?.click();
		});
		expect(container.textContent).toContain("1 selected");
		await act(async () => {
			getBatchQueueBtn(1)?.click();
		});
		await flushMicrotasks();
		expect(container.querySelector('[role="alert"]')?.textContent).toContain(
			"Failed to send 1 job to Tab Queue.",
		);
		assertBatchStatePreserved(1);
	});

	it("JobDiscoveryView restores a dismissed job via the persistent Undo toast at its prior index, preserves earlier dismissals, and focuses the restored heading", async () => {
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

		// Both dismissals render persistent Undo toasts without scheduling 6000ms auto-dismiss timers
		expect(scheduledDelays.filter((d) => d === 6000)).toEqual([]);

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
		const rowButtons = Array.from(container.querySelectorAll<HTMLButtonElement>("h3 button")).map(
			(b) => b.textContent,
		);
		expect(rowButtons).toEqual(["Senior Data Analyst", "Analytics Engineer"]);
		expect(document.activeElement?.tagName).toBe("BUTTON");
		expect(document.activeElement?.textContent).toBe("Senior Data Analyst");

		const persistedConfig = await localStore.getAggregatorConfig();
		const persistedCache = await localStore.getAggregatorCache();
		expect(persistedConfig.dismissedJobKeys).toEqual(["j1"]);
		expect(persistedCache.jobs.map((j) => j.jobKey)).toEqual(["j1", "j2", "j3"]);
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

		// EmptyState shows Restore dismissed (3) alongside Show Hidden (2)
		expect(container.textContent).toContain("All cached jobs are hidden");
		const emptyRestoreBtn = Array.from(
			container.querySelectorAll<HTMLButtonElement>("button"),
		).find((b) => b.textContent?.includes("Restore dismissed (3)"));
		expect(emptyRestoreBtn).toBeDefined();

		await act(async () => {
			emptyRestoreBtn?.click();
		});
		await flushMicrotasks();

		// ConfirmDialog opens with cached + older counts and preserves dismissedJobKeys on Cancel
		const restoreDialog = container.querySelector<HTMLDialogElement>("dialog");
		expect(restoreDialog).not.toBeNull();
		expect(restoreDialog?.textContent).toContain("Restore all dismissed jobs?");
		expect(restoreDialog?.textContent).toContain("2 cached dismissed jobs");
		expect(restoreDialog?.textContent).toContain("1 older dismissed job");

		const cancelRestoreBtn = Array.from(
			restoreDialog?.querySelectorAll<HTMLButtonElement>("button") ?? [],
		).find((b) => b.textContent?.trim() === "Cancel");
		await act(async () => {
			cancelRestoreBtn?.click();
		});
		await flushMicrotasks();
		expect(container.querySelector("dialog")).toBeNull();
		expect((await localStore.getAggregatorConfig()).dismissedJobKeys).toEqual([
			"older-session-job",
			"j1",
			"j2",
		]);

		// Re-open and confirm Restore all
		await act(async () => {
			emptyRestoreBtn?.click();
		});
		await flushMicrotasks();
		const confirmRestoreDialog = container.querySelector<HTMLDialogElement>("dialog");
		const confirmRestoreBtn = Array.from(
			confirmRestoreDialog?.querySelectorAll<HTMLButtonElement>("button") ?? [],
		).find((b) => b.textContent?.trim() === "Restore all");
		expect(confirmRestoreBtn).toBeDefined();
		await act(async () => {
			confirmRestoreBtn?.click();
		});
		await flushMicrotasks();

		// All dismissedJobKeys cleared, in-session jobs restored in original order, focus moved to first restored job
		const persistedConfig = await localStore.getAggregatorConfig();
		const persistedCache = await localStore.getAggregatorCache();
		expect(persistedConfig.dismissedJobKeys).toEqual([]);
		expect(persistedCache.jobs.map((j) => j.jobKey)).toEqual(["j1", "j2"]);

		const rowButtons = Array.from(container.querySelectorAll<HTMLButtonElement>("h3 button")).map(
			(b) => b.textContent,
		);
		expect(rowButtons).toEqual(["Senior Data Analyst", "Analytics Engineer"]);
		expect(document.activeElement?.tagName).toBe("BUTTON");
		expect(document.activeElement?.textContent).toBe("Senior Data Analyst");

		// Restore button is hidden once dismissedJobKeys is empty
		expect(
			Array.from(container.querySelectorAll<HTMLButtonElement>("button")).some((b) =>
				b.textContent?.includes("Restore dismissed"),
			),
		).toBe(false);

		// Toast notes that older dismissed jobs will return on the next refresh and offers Undo
		const restoreToast = Array.from(container.querySelectorAll('[role="status"]')).find((el) =>
			el.textContent?.includes("next refresh"),
		);
		expect(restoreToast).toBeDefined();
		expect(restoreToast?.textContent).toContain("Restored 2 dismissed jobs");
		expect(restoreToast?.textContent).toContain(
			"1 older dismissed job will return on the next refresh",
		);
		expect(restoreToast?.textContent).toContain("Undo");
	});

	it("JobDiscoveryView renders match badges using canonical getMatchScoreBand thresholds", async () => {
		const jobs = [
			makeJob({ jobKey: "j-high", title: "High Match Role", matchScore: 80 }),
			makeJob({ jobKey: "j-medium", title: "Medium Match Role", matchScore: 75 }),
			makeJob({ jobKey: "j-low-edge", title: "Low Edge Match Role", matchScore: 70 }),
			makeJob({ jobKey: "j-low", title: "Low Match Role", matchScore: 55 }),
			makeJob({ jobKey: "j-unscored", title: "Unscored Role", matchScore: null }),
		];

		await localStore.setAggregatorConfig(
			AggregatorConfigSchema.parse({
				...DEFAULT_AGGREGATOR_CONFIG,
				activeSearchId: null,
			}),
		);
		await localStore.setAggregatorCache(
			AggregatorCacheSchema.parse({
				jobs,
				sourceMeta: {},
				updatedAt: "2026-12-17T00:00:00Z",
			}),
		);

		root = createRootFn(container);
		await act(async () => {
			root?.render(<JobDiscoveryView />);
		});
		await flushMicrotasks();

		const findBadgeByText = (label: string) =>
			Array.from(container.querySelectorAll("span")).find((el) => el.textContent?.trim() === label);

		const highBadge = findBadgeByText("80% Match");
		expect(highBadge).toBeDefined();
		expect(highBadge?.className).toContain("--color-success");

		const mediumBadge = findBadgeByText("75% Match");
		expect(mediumBadge).toBeDefined();
		expect(mediumBadge?.className).toContain("--color-warning");

		const lowEdgeBadge = findBadgeByText("70% Match");
		expect(lowEdgeBadge).toBeDefined();
		expect(lowEdgeBadge?.className).toContain("--color-danger");

		// Selecting the 70% job also updates JobInspectorPane with the canonical danger badge
		const lowEdgeButton = Array.from(
			container.querySelectorAll<HTMLButtonElement>("h3 button"),
		).find((el) => el.textContent === "Low Edge Match Role");
		expect(lowEdgeButton).toBeDefined();
		await act(async () => {
			lowEdgeButton?.click();
		});
		const lowEdgeBadges = Array.from(container.querySelectorAll("span")).filter(
			(el) => el.textContent?.trim() === "70% Match",
		);
		expect(lowEdgeBadges.length).toBeGreaterThanOrEqual(2);
		for (const badge of lowEdgeBadges) {
			expect(badge.className).toContain("--color-danger");
		}

		const lowBadge = findBadgeByText("55% Match");
		expect(lowBadge).toBeDefined();
		expect(lowBadge?.className).toContain("--color-danger");

		const unscoredBadge = findBadgeByText("Unscored");
		expect(unscoredBadge).toBeDefined();
		expect(unscoredBadge?.className).toContain("bg-subtle");
		expect(unscoredBadge?.className).toContain("text-ink-secondary");
	});

	it("JobDiscoveryView separates Applied from Saved badges and disables Send to Queue in both desktop and mobile inspectors", async () => {
		const sentMessages: unknown[] = [];
		(globalThis as Record<string, unknown>).chrome = {
			runtime: {
				sendMessage: async (message: unknown) => {
					sentMessages.push(message);
					return { ok: true };
				},
			},
		};

		const appliedJob = makeJob({
			jobKey: "j-applied-sep",
			title: "Staff Frontend Engineer",
			company: "Stripe",
			matchScore: 88,
		});
		const savedJob = makeJob({
			jobKey: "j-saved-sep",
			title: "Principal UI Engineer",
			company: "Vercel",
			matchScore: 79,
		});

		await localStore.setAggregatorConfig(
			AggregatorConfigSchema.parse({
				...DEFAULT_AGGREGATOR_CONFIG,
				activeSearchId: null,
			}),
		);
		await localStore.setAggregatorCache(
			AggregatorCacheSchema.parse({
				jobs: [appliedJob, savedJob],
				sourceMeta: {},
				updatedAt: "2026-12-17T00:00:00Z",
			}),
		);
		await localStore.setHistory(
			HistoryStoreSchema.parse({
				entries: [
					{
						id: "h-applied-sep",
						canonicalUrl: appliedJob.url,
						rawUrl: appliedJob.url,
						company: appliedJob.company,
						role: appliedJob.title,
						status: "submitted",
						createdAt: "2026-12-17T00:00:00Z",
						updatedAt: "2026-12-17T00:00:00Z",
					},
					{
						id: "h-saved-sep",
						canonicalUrl: savedJob.url,
						rawUrl: savedJob.url,
						company: savedJob.company,
						role: savedJob.title,
						status: "saved",
						createdAt: "2026-12-17T00:00:00Z",
						updatedAt: "2026-12-17T00:00:00Z",
					},
				],
			}),
		);

		root = createRootFn(container);
		await act(async () => {
			root?.render(<JobDiscoveryView />);
		});
		await flushMicrotasks();

		// Turn off Hide Applied to inspect the applied job alongside the saved job
		const hideAppliedSwitch = Array.from(
			container.querySelectorAll<HTMLButtonElement>('button[role="switch"]'),
		).find((btn) => btn.closest("label, div")?.textContent?.includes("Hide Applied"));
		expect(hideAppliedSwitch).toBeDefined();
		await act(async () => {
			hideAppliedSwitch?.click();
		});
		await flushMicrotasks();

		// Applied row shows Applied badge (not Saved); Saved row shows Saved badge (not Applied)
		const rows = Array.from(container.querySelectorAll<HTMLButtonElement>("h3 > button"));
		const appliedRow = rows
			.find((h) => h.textContent === "Staff Frontend Engineer")
			?.closest("div.rounded-\\[var\\(--radius-lg\\)\\]");
		const savedRow = rows
			.find((h) => h.textContent === "Principal UI Engineer")
			?.closest("div.rounded-\\[var\\(--radius-lg\\)\\]");
		expect(appliedRow?.textContent).toContain("Applied");
		expect(appliedRow?.textContent).not.toContain("Saved");
		expect(savedRow?.textContent).toContain("Saved");
		expect(savedRow?.textContent).not.toContain("Applied");

		// Stub mobile viewport so clicking a row opens the mobile dialog alongside the desktop inspector
		happyWindow.matchMedia = (() => ({
			matches: false,
			media: "",
			addEventListener: () => {},
			removeEventListener: () => {},
		})) as unknown as typeof happyWindow.matchMedia;

		// Select Applied job -> opens mobile dialog too, so both desktop and mobile inspectors render
		const appliedHeading = rows.find((h) => h.textContent === "Staff Frontend Engineer");
		await act(async () => {
			appliedHeading?.click();
		});
		await flushMicrotasks();

		// Both desktop and mobile inspectors show Applied badge, disabled Applied queue button, and disabled Saved button
		const appliedButtons = Array.from(
			container.querySelectorAll<HTMLButtonElement>("button"),
		).filter((b) => b.textContent?.trim() === "Applied");
		expect(appliedButtons.length).toBe(2);
		for (const btn of appliedButtons) {
			expect(btn.disabled).toBe(true);
		}
		const savedButtons = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).filter(
			(b) => b.textContent?.trim() === "Saved",
		);
		expect(savedButtons.length).toBe(2);
		for (const btn of savedButtons) {
			expect(btn.disabled).toBe(true);
		}
		const inspectorAppliedBadges = Array.from(container.querySelectorAll("span")).filter(
			(el) => el.textContent?.trim() === "Applied" && el.className.includes("--color-success"),
		);
		// 1 in list row + 1 in desktop inspector + 1 in mobile inspector
		expect(inspectorAppliedBadges.length).toBe(3);

		// Close mobile dialog and select Saved job -> Send to Queue remains enabled
		const backBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
			(b) => b.textContent?.trim() === "Back",
		);
		await act(async () => {
			backBtn?.click();
		});
		const savedHeading = rows.find((h) => h.textContent === "Principal UI Engineer");
		await act(async () => {
			savedHeading?.click();
		});
		await flushMicrotasks();

		const queueButtons = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).filter(
			(b) => b.textContent?.trim() === "Send to Queue",
		);
		expect(queueButtons.length).toBe(2);
		for (const btn of queueButtons) {
			expect(btn.disabled).toBe(false);
		}
		expect(sentMessages).toHaveLength(0);
	});

	it("JobDiscoveryView live-syncs STORAGE_KEYS.history and STORAGE_KEYS.queueState changes from other extension views", async () => {
		const storageListeners: Array<
			(changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void
		> = [];
		(globalThis as Record<string, unknown>).chrome = {
			storage: {
				onChanged: {
					addListener: (
						fn: (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void,
					) => {
						storageListeners.push(fn);
					},
					removeListener: (
						fn: (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void,
					) => {
						const idx = storageListeners.indexOf(fn);
						if (idx >= 0) storageListeners.splice(idx, 1);
					},
				},
			},
		};

		const jobA = makeJob({ jobKey: "j-live-a", title: "Staff Engineer", company: "Stripe" });
		const jobB = makeJob({ jobKey: "j-live-b", title: "Product Engineer", company: "Linear" });

		await localStore.setAggregatorConfig(
			AggregatorConfigSchema.parse({
				...DEFAULT_AGGREGATOR_CONFIG,
				activeSearchId: null,
			}),
		);
		await localStore.setAggregatorCache(
			AggregatorCacheSchema.parse({
				jobs: [jobA, jobB],
				sourceMeta: {},
				updatedAt: "2026-12-17T00:00:00Z",
			}),
		);

		root = createRootFn(container);
		await act(async () => {
			root?.render(<JobDiscoveryView />);
		});
		await flushMicrotasks();

		expect(storageListeners).toHaveLength(1);
		const emitChange = async (
			changes: Record<string, chrome.storage.StorageChange>,
			areaName = "local",
		) => {
			await act(async () => {
				for (const listener of [...storageListeners]) {
					listener(changes, areaName);
				}
			});
			await flushMicrotasks();
		};

		const getHeadings = () =>
			Array.from(container.querySelectorAll<HTMLButtonElement>("h3 > button")).map(
				(h) => h.textContent,
			);
		expect(getHeadings()).toEqual(["Staff Engineer", "Product Engineer"]);

		// 1. Live queueState update marks Product Engineer as Queued
		const nextQueue = QueueStateSchema.parse({
			items: [
				{
					id: "q-1",
					url: jobB.url,
					title: jobB.title,
					status: "pending",
					addedAt: "2026-12-17T00:01:00Z",
					updatedAt: "2026-12-17T00:01:00Z",
				},
			],
		});
		await emitChange({ [STORAGE_KEYS.queueState]: { newValue: nextQueue } });
		expect(container.textContent).toContain("Queued");

		// 2. Live history update marks Staff Engineer as submitted -> hidden automatically under Hide Applied
		const nextHistory = HistoryStoreSchema.parse({
			entries: [
				{
					id: "h-live-1",
					canonicalUrl: jobA.url,
					rawUrl: jobA.url,
					company: jobA.company,
					role: jobA.title,
					status: "submitted",
					createdAt: "2026-12-17T00:02:00Z",
					updatedAt: "2026-12-17T00:02:00Z",
				},
				{
					id: "h-live-2",
					canonicalUrl: jobB.url,
					rawUrl: jobB.url,
					company: jobB.company,
					role: jobB.title,
					status: "saved",
					createdAt: "2026-12-17T00:02:00Z",
					updatedAt: "2026-12-17T00:02:00Z",
				},
			],
		});
		await emitChange({ [STORAGE_KEYS.history]: { newValue: nextHistory } });
		expect(getHeadings()).toEqual(["Product Engineer"]);
		expect(container.textContent).toContain("Saved");

		// 3. Turning off Hide Applied shows Staff Engineer with Applied badge immediately
		const hideAppliedSwitch = Array.from(
			container.querySelectorAll<HTMLButtonElement>('button[role="switch"]'),
		).find((btn) => btn.closest("label, div")?.textContent?.includes("Hide Applied"));
		await act(async () => {
			hideAppliedSwitch?.click();
		});
		await flushMicrotasks();
		expect(getHeadings()).toEqual(["Staff Engineer", "Product Engineer"]);
		expect(container.textContent).toContain("Applied");

		// 4. Clearing queueState removes Queued badge live
		await localStore.setQueueState(QueueStateSchema.parse({ items: [] }));
		await emitChange({ [STORAGE_KEYS.queueState]: { newValue: undefined } });
		const queuedBadges = Array.from(container.querySelectorAll("span")).filter(
			(el) => el.textContent?.trim() === "Queued",
		);
		expect(queuedBadges).toHaveLength(0);
	});

	it("JobDiscoveryView batch bar offers Restore for hidden jobs, excludes applied/queued from batch queue, and skips re-dismissing hidden rows", async () => {
		const sentMessages: Array<Record<string, unknown>> = [];
		(globalThis as Record<string, unknown>).chrome = {
			runtime: {
				sendMessage: async (message: Record<string, unknown>) => {
					sentMessages.push(message);
					return { ok: true };
				},
			},
		};

		const activeJob = makeJob({ jobKey: "j-act", title: "Active Role", company: "Stripe" });
		const appliedJob = makeJob({ jobKey: "j-app", title: "Applied Role", company: "Linear" });
		const queuedJob = makeJob({ jobKey: "j-que", title: "Queued Role", company: "Ashby" });
		const hidden1 = makeJob({ jobKey: "j-hid-1", title: "Hidden Role One", company: "Vercel" });
		const hidden2 = makeJob({ jobKey: "j-hid-2", title: "Hidden Role Two", company: "Figma" });

		await localStore.setAggregatorConfig(
			AggregatorConfigSchema.parse({
				...DEFAULT_AGGREGATOR_CONFIG,
				activeSearchId: null,
				dismissedJobKeys: ["j-hid-1", "j-hid-2"],
			}),
		);
		await localStore.setAggregatorCache(
			AggregatorCacheSchema.parse({
				jobs: [activeJob, appliedJob, queuedJob, hidden1, hidden2],
				sourceMeta: {},
				updatedAt: "2026-12-17T00:00:00Z",
			}),
		);
		await localStore.setHistory(
			HistoryStoreSchema.parse({
				entries: [
					{
						id: "h-batch-app",
						canonicalUrl: appliedJob.url,
						rawUrl: appliedJob.url,
						company: appliedJob.company,
						role: appliedJob.title,
						status: "submitted",
						createdAt: "2026-12-17T00:00:00Z",
						updatedAt: "2026-12-17T00:00:00Z",
					},
				],
			}),
		);
		await localStore.setQueueState(
			QueueStateSchema.parse({
				items: [
					{
						id: "q-batch-1",
						url: queuedJob.url,
						title: queuedJob.title,
						status: "pending",
						addedAt: "2026-12-17T00:00:00Z",
						updatedAt: "2026-12-17T00:00:00Z",
					},
				],
			}),
		);

		root = createRootFn(container);
		await act(async () => {
			root?.render(<JobDiscoveryView />);
		});
		await flushMicrotasks();

		// Turn on Show Hidden and turn off Hide Applied
		const switches = Array.from(
			container.querySelectorAll<HTMLButtonElement>('button[role="switch"]'),
		);
		const showHiddenSwitch = switches.find((btn) =>
			btn.closest("label, div")?.textContent?.includes("Show Hidden"),
		);
		const hideAppliedSwitch = switches.find((btn) =>
			btn.closest("label, div")?.textContent?.includes("Hide Applied"),
		);
		await act(async () => {
			showHiddenSwitch?.click();
			hideAppliedSwitch?.click();
		});
		await flushMicrotasks();

		const toggleCheckbox = async (title: string) => {
			const cb = container.querySelector<HTMLInputElement>(`input[aria-label="Select ${title}"]`);
			expect(cb).not.toBeNull();
			await act(async () => {
				cb?.click();
			});
			await flushMicrotasks();
		};

		// 1. Select only hidden rows -> shows Restore 2 and Clear, no Send to Queue or Dismiss
		await toggleCheckbox("Hidden Role One");
		await toggleCheckbox("Hidden Role Two");

		const batchSection = () =>
			container.querySelector<HTMLElement>('section[aria-label="Batch actions"]');
		expect(batchSection()?.textContent).toContain("2 selected");
		expect(batchSection()?.textContent).toContain("Restore 2");
		expect(batchSection()?.textContent).not.toContain("to Queue");
		expect(batchSection()?.textContent).not.toContain("Dismiss");

		// Click Restore 2 -> restores both hidden keys and clears selection
		const restoreBatchBtn = Array.from(
			batchSection()?.querySelectorAll<HTMLButtonElement>("button") ?? [],
		).find((b) => b.textContent?.trim() === "Restore 2");
		expect(restoreBatchBtn).toBeDefined();
		await act(async () => {
			restoreBatchBtn?.click();
		});
		await flushMicrotasks();

		expect(batchSection()).toBeNull();
		const configAfterRestore = await localStore.getAggregatorConfig();
		expect(configAfterRestore.dismissedJobKeys).toEqual([]);

		// 2. Re-dismiss Hidden Role One so we can test mixed selection with applied + queued + active + hidden
		const dismissHidden1 = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Dismiss Hidden Role One"]',
		);
		// Select Hidden Role One row to show its Dismiss button in inspector
		const hidden1Heading = Array.from(
			container.querySelectorAll<HTMLButtonElement>("h3 > button"),
		).find((h) => h.textContent === "Hidden Role One");
		await act(async () => {
			hidden1Heading?.click();
		});
		await flushMicrotasks();
		const dismissBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Dismiss Hidden Role One"]',
		);
		expect(dismissBtn ?? dismissHidden1).not.toBeNull();
		await act(async () => {
			(dismissBtn ?? dismissHidden1)?.click();
		});
		await flushMicrotasks();

		// Select Active Role + Applied Role + Queued Role + Hidden Role One
		await toggleCheckbox("Active Role");
		await toggleCheckbox("Applied Role");
		await toggleCheckbox("Queued Role");
		await toggleCheckbox("Hidden Role One");

		expect(batchSection()?.textContent).toContain("4 selected");
		// Only Active Role is queueable (Applied, Queued, and Hidden are excluded)
		expect(batchSection()?.textContent).toContain("Send 1 to Queue");
		expect(batchSection()?.textContent).toContain("Restore 1");
		expect(batchSection()?.textContent).toContain("Dismiss");

		// Click Send 1 to Queue -> sends ONLY Active Role URL
		const sendBatchBtn = Array.from(
			batchSection()?.querySelectorAll<HTMLButtonElement>("button") ?? [],
		).find((b) => b.textContent?.trim() === "Send 1 to Queue");
		await act(async () => {
			sendBatchBtn?.click();
		});
		await flushMicrotasks();

		expect(sentMessages).toEqual([{ type: "QUEUE_ADD_URLS", urls: [activeJob.url] }]);

		// 3. Selecting Hidden Role Two (active) + Hidden Role One (already hidden) and clicking Dismiss
		// skips re-dismissing Hidden Role One and only toasts for 1 dismissed job
		await toggleCheckbox("Hidden Role Two");
		await toggleCheckbox("Hidden Role One");
		const dismissBatchBtn = Array.from(
			batchSection()?.querySelectorAll<HTMLButtonElement>("button") ?? [],
		).find((b) => b.textContent?.trim() === "Dismiss");
		await act(async () => {
			dismissBatchBtn?.click();
		});
		await flushMicrotasks();

		const dismissToast = Array.from(container.querySelectorAll('[role="status"]')).find((el) =>
			el.textContent?.includes('Dismissed "Hidden Role Two".'),
		);
		expect(dismissToast).toBeDefined();
		const configAfterDismiss = await localStore.getAggregatorConfig();
		expect(configAfterDismiss.dismissedJobKeys).toEqual(["j-hid-1", "j-hid-2"]);
	});

	it("bounds desktop sticky inspector height, decouples h3 from row buttons, and supports ArrowUp/ArrowDown navigation without breaking checkboxes", async () => {
		const cache = AggregatorCacheSchema.parse({
			jobs: [
				makeJob({
					jobKey: "j1",
					title: "Staff Frontend Architect",
					company: "Vercel",
					description: "Paragraph 1.\n\n".repeat(40),
					matchScore: 95,
				}),
				makeJob({
					jobKey: "j2",
					title: "Senior Frontend Engineer",
					company: "Linear",
					description: "Linear description text.",
					matchScore: 92,
				}),
				makeJob({
					jobKey: "j3",
					title: "Product Engineer",
					company: "Raycast",
					description: "Raycast description text.",
					matchScore: 88,
				}),
			],
			sourceMeta: {},
			updatedAt: "2026-12-17T00:00:00Z",
		});

		await localStore.setAggregatorConfig(DEFAULT_AGGREGATOR_CONFIG);
		await localStore.setAggregatorCache(cache);

		// Simulate desktop viewport (>= 1024px)
		happyWindow.matchMedia = ((query: string) => ({
			matches: query.includes("1024px"),
			media: query,
			onchange: null,
			addListener: () => {},
			removeListener: () => {},
			addEventListener: () => {},
			removeEventListener: () => {},
			dispatchEvent: () => false,
		})) as unknown as typeof happyWindow.matchMedia;

		root = createRootFn(container);
		await act(async () => {
			root?.render(<JobDiscoveryView />);
		});
		await flushMicrotasks();

		// 1. Desktop sticky inspector wrapper is height-bounded with an internally scrollable body region
		const desktopInspectorWrapper = container.querySelector<HTMLDivElement>(
			'div[class*="lg:w-[58%]"]',
		);
		expect(desktopInspectorWrapper).not.toBeNull();
		expect(desktopInspectorWrapper?.className).toContain("lg:sticky");
		expect(desktopInspectorWrapper?.className).toContain("lg:max-h-[calc(100vh-2rem)]");
		const desktopInspectorBody = desktopInspectorWrapper?.querySelector<HTMLDivElement>(
			'div[role="region"][tabindex="0"]',
		);
		expect(desktopInspectorBody).not.toBeNull();
		expect(desktopInspectorBody?.className).toContain("overflow-y-auto");

		// 2. No <h3> is nested inside a <button>
		expect(container.querySelectorAll("button h3").length).toBe(0);
		const rowButtons = Array.from(container.querySelectorAll<HTMLButtonElement>("h3 > button"));
		expect(rowButtons.map((b) => b.textContent)).toEqual([
			"Staff Frontend Architect",
			"Senior Frontend Engineer",
			"Product Engineer",
		]);

		// 3. ArrowDown / ArrowUp moves focus and selection between row buttons
		rowButtons[0]?.focus();
		expect(document.activeElement).toBe(rowButtons[0] ?? null);

		await act(async () => {
			dispatchKey(rowButtons[0] as HTMLButtonElement, "ArrowDown");
		});
		expect(document.activeElement).toBe(rowButtons[1] ?? null);
		expect(rowButtons[1]?.getAttribute("aria-current")).toBe("true");
		expect(container.textContent).toContain("Linear description text.");

		await act(async () => {
			dispatchKey(rowButtons[1] as HTMLButtonElement, "ArrowDown");
		});
		expect(document.activeElement).toBe(rowButtons[2] ?? null);
		expect(rowButtons[2]?.getAttribute("aria-current")).toBe("true");
		expect(container.textContent).toContain("Raycast description text.");

		// Pressing ArrowDown on the last row stays on the last row
		await act(async () => {
			dispatchKey(rowButtons[2] as HTMLButtonElement, "ArrowDown");
		});
		expect(document.activeElement).toBe(rowButtons[2] ?? null);

		await act(async () => {
			dispatchKey(rowButtons[2] as HTMLButtonElement, "ArrowUp");
		});
		expect(document.activeElement).toBe(rowButtons[1] ?? null);
		expect(rowButtons[1]?.getAttribute("aria-current")).toBe("true");

		// 4. Checkbox toggling and sticky batch action bar continue to work
		const firstCheckbox = container.querySelector<HTMLInputElement>(
			'input[type="checkbox"][aria-label="Select Staff Frontend Architect"]',
		);
		expect(firstCheckbox).not.toBeNull();
		await act(async () => {
			firstCheckbox?.click();
		});
		expect(container.querySelector('section[aria-label="Batch actions"]')).not.toBeNull();

		// 5. Dismissing focuses the next remaining interactive row <button>
		const dismissBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Dismiss Senior Frontend Engineer"]',
		);
		await act(async () => {
			dismissBtn?.click();
		});
		await flushMicrotasks();
		expect(document.activeElement?.tagName).toBe("BUTTON");
		expect(document.activeElement?.textContent).toBe("Product Engineer");
	});

	it("opens mobile inspector with showModal(), exposes Back label-in-name, traps Tab focus, dismisses on backdrop/cancel/Escape, and restores focus to triggering row button", async () => {
		const cache = AggregatorCacheSchema.parse({
			jobs: [
				makeJob({
					jobKey: "j1",
					title: "Staff Frontend Architect",
					company: "Vercel",
					description: "Vercel job description.",
				}),
				makeJob({
					jobKey: "j2",
					title: "Senior Frontend Engineer",
					company: "Linear",
					description: "Linear job description.",
				}),
			],
			sourceMeta: {},
			updatedAt: "2026-12-17T00:00:00Z",
		});

		await localStore.setAggregatorConfig(DEFAULT_AGGREGATOR_CONFIG);
		await localStore.setAggregatorCache(cache);

		// Simulate mobile viewport (< 1024px)
		happyWindow.matchMedia = ((query: string) => ({
			matches: false,
			media: query,
			onchange: null,
			addListener: () => {},
			removeListener: () => {},
			addEventListener: () => {},
			removeEventListener: () => {},
			dispatchEvent: () => false,
		})) as unknown as typeof happyWindow.matchMedia;

		let showModalCalls = 0;
		let closeCalls = 0;
		const dialogProto = happyWindow.HTMLDialogElement.prototype;
		const originalShowModal = dialogProto.showModal;
		const originalClose = dialogProto.close;
		dialogProto.showModal = function (this: HTMLDialogElement) {
			showModalCalls += 1;
			this.setAttribute("open", "");
		};
		dialogProto.close = function (this: HTMLDialogElement) {
			closeCalls += 1;
			this.removeAttribute("open");
		};

		try {
			root = createRootFn(container);
			await act(async () => {
				root?.render(<JobDiscoveryView />);
			});
			await flushMicrotasks();

			const rowButtons = Array.from(container.querySelectorAll<HTMLButtonElement>("h3 > button"));
			const secondRowBtn = rowButtons[1];
			expect(secondRowBtn).toBeDefined();

			// ArrowDown on mobile moves focus without opening the mobile modal
			rowButtons[0]?.focus();
			await act(async () => {
				dispatchKey(rowButtons[0] as HTMLButtonElement, "ArrowDown");
			});
			expect(document.activeElement).toBe(secondRowBtn ?? null);
			expect(container.querySelector("dialog")).toBeNull();

			// Clicking the row button opens mobile inspector via showModal()
			await act(async () => {
				secondRowBtn?.click();
			});
			expect(showModalCalls).toBe(1);

			const dialog = container.querySelector<HTMLDialogElement>("dialog");
			expect(dialog).not.toBeNull();
			expect(dialog?.getAttribute("aria-modal")).toBe("true");
			expect(dialog?.hasAttribute("open")).toBe(true);

			// Mobile Back button satisfies WCAG 2.5.3 Label in Name
			const backBtn = Array.from(dialog?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
				(b) => b.textContent?.trim() === "Back",
			);
			expect(backBtn).toBeDefined();
			expect(backBtn?.getAttribute("aria-label")?.startsWith("Back")).toBe(true);

			// Tab / Shift+Tab wraps focus inside the mobile drawer
			const focusable = Array.from(
				dialog?.querySelectorAll<HTMLElement>(
					'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
				) ?? [],
			);
			expect(focusable.length).toBeGreaterThan(1);
			const firstFocusable = focusable[0];
			const lastFocusable = focusable[focusable.length - 1];

			lastFocusable?.focus();
			await act(async () => {
				dialog?.dispatchEvent(
					new window.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }),
				);
			});
			expect(document.activeElement).toBe(firstFocusable ?? null);

			await act(async () => {
				dialog?.dispatchEvent(
					new window.KeyboardEvent("keydown", {
						key: "Tab",
						shiftKey: true,
						bubbles: true,
						cancelable: true,
					}),
				);
			});
			expect(document.activeElement).toBe(lastFocusable ?? null);

			// Clicking backdrop (event.target === dialog) closes dialog and restores focus to triggering row button
			await act(async () => {
				dialog?.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true }));
			});
			expect(container.querySelector("dialog")).toBeNull();
			expect(closeCalls).toBe(1);
			expect(document.activeElement).toBe(secondRowBtn ?? null);

			// Re-open and dismiss via native cancel event -> restores focus
			await act(async () => {
				secondRowBtn?.click();
			});
			expect(showModalCalls).toBe(2);
			const reopenedForCancel = container.querySelector<HTMLDialogElement>("dialog");
			await act(async () => {
				reopenedForCancel?.dispatchEvent(
					new window.Event("cancel", { bubbles: false, cancelable: true }),
				);
			});
			expect(container.querySelector("dialog")).toBeNull();
			expect(document.activeElement).toBe(secondRowBtn ?? null);

			// Re-open and dismiss via Back button -> restores focus
			await act(async () => {
				secondRowBtn?.click();
			});
			expect(showModalCalls).toBe(3);
			const reopenedForBack = container.querySelector<HTMLDialogElement>("dialog");
			const backBtnAgain = Array.from(
				reopenedForBack?.querySelectorAll<HTMLButtonElement>("button") ?? [],
			).find((b) => b.textContent?.trim() === "Back");
			await act(async () => {
				backBtnAgain?.click();
			});
			expect(container.querySelector("dialog")).toBeNull();
			expect(document.activeElement).toBe(secondRowBtn ?? null);

			// Re-open and dismiss the job from inside the mobile drawer -> closes drawer and moves focus cleanly to remaining job row button
			await act(async () => {
				secondRowBtn?.click();
			});
			expect(showModalCalls).toBe(4);
			const reopenedForDismiss = container.querySelector<HTMLDialogElement>("dialog");
			const dismissInDrawer = reopenedForDismiss?.querySelector<HTMLButtonElement>(
				'button[aria-label="Dismiss Senior Frontend Engineer"]',
			);
			expect(dismissInDrawer).not.toBeNull();
			await act(async () => {
				dismissInDrawer?.click();
			});
			await flushMicrotasks();
			expect(container.querySelector("dialog")).toBeNull();
			expect(document.activeElement).not.toBe(document.body);
			expect(document.activeElement?.tagName).toBe("BUTTON");
			expect(document.activeElement?.textContent).toBe("Staff Frontend Architect");
		} finally {
			dialogProto.showModal = originalShowModal;
			dialogProto.close = originalClose;
		}
	});

	it("paginates cached jobs, resets visible count on filter or profile changes, preserves page-boundary dismissal focus, and avoids URL reparsing after initial index build", async () => {
		const totalJobs = JOB_DISCOVERY_PAGE_SIZE * 2 + 15; // 95 jobs
		const jobs = Array.from({ length: totalJobs }, (_, index) =>
			makeJob({
				jobKey: `page-job-${index + 1}`,
				title: `Engineer Role ${index + 1}`,
				company: index % 2 === 0 ? "Acme Corp" : "Orbit Labs",
				location: "Remote - US",
				remote: index < totalJobs - 5,
				url: `https://boards.greenhouse.io/acme/jobs/${index + 1}?utm_source=board&team=core`,
				matchScore: 95 - Math.floor(index / 2),
			}),
		);

		const config = AggregatorConfigSchema.parse({
			...DEFAULT_AGGREGATOR_CONFIG,
			savedSearches: [
				{
					id: "s-acme",
					name: "Acme Roles",
					keywords: ["acme"],
					location: "",
					remoteOnly: false,
					excludedTerms: [],
					minMatchScore: 0,
				},
			],
			activeSearchId: null,
		});
		const cache = AggregatorCacheSchema.parse({
			jobs,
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

		// Initial render mounts only one page of job cards (40) instead of all 95
		expect(container.querySelectorAll("h3 button").length).toBe(JOB_DISCOVERY_PAGE_SIZE);
		const initialStatus = Array.from(container.querySelectorAll('[role="status"]')).find((el) =>
			el.textContent?.includes(`Showing ${JOB_DISCOVERY_PAGE_SIZE} of ${totalJobs} matching`),
		);
		expect(initialStatus).toBeDefined();
		expect(initialStatus?.textContent).toContain(
			`Showing ${JOB_DISCOVERY_PAGE_SIZE} of ${totalJobs} matching (${totalJobs} cached jobs)`,
		);

		const findShowMoreButton = () =>
			Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((btn) =>
				btn.textContent?.includes("Show more"),
			);
		expect(findShowMoreButton()).toBeDefined();

		// Dismissing the 40th card (page boundary) focuses the 41st card heading which slides into view
		const boundaryRowBtn =
			container.querySelectorAll<HTMLButtonElement>("h3 button")[JOB_DISCOVERY_PAGE_SIZE - 1];
		expect(boundaryRowBtn?.textContent).toBe(`Engineer Role ${JOB_DISCOVERY_PAGE_SIZE}`);
		await act(async () => {
			boundaryRowBtn?.click();
		});
		const dismissBoundaryBtn = container.querySelector<HTMLButtonElement>(
			`button[aria-label="Dismiss Engineer Role ${JOB_DISCOVERY_PAGE_SIZE}"]`,
		);
		expect(dismissBoundaryBtn).not.toBeNull();
		await act(async () => {
			dismissBoundaryBtn?.click();
		});
		await flushMicrotasks();
		expect(document.activeElement?.textContent).toBe(
			`Engineer Role ${JOB_DISCOVERY_PAGE_SIZE + 1}`,
		);
		expect(container.querySelectorAll("h3 button").length).toBe(JOB_DISCOVERY_PAGE_SIZE);

		// Spy on normalizeCanonicalUrl after initial cache index build
		const normalizeSpy = spyOn(historyDedup, "normalizeCanonicalUrl");
		try {
			// Clicking Show more reveals the next page (80) and then all remaining (94)
			await act(async () => {
				findShowMoreButton()?.click();
			});
			expect(container.querySelectorAll("h3 button").length).toBe(JOB_DISCOVERY_PAGE_SIZE * 2);
			expect(normalizeSpy).toHaveBeenCalledTimes(0);

			await act(async () => {
				findShowMoreButton()?.click();
			});
			expect(container.querySelectorAll("h3 button").length).toBe(totalJobs - 1);
			expect(findShowMoreButton()).toBeUndefined();
			const allVisibleStatus = Array.from(container.querySelectorAll('[role="status"]')).find(
				(el) =>
					el.textContent?.includes(`Showing ${totalJobs - 1} of ${totalJobs - 1} cached jobs`),
			);
			expect(allVisibleStatus).toBeDefined();
			expect(normalizeSpy).toHaveBeenCalledTimes(0);

			// Typing into search input resets pagination back to page 1 and performs 0 URL parses
			const filterInput = container.querySelector<HTMLInputElement>(
				'input[placeholder="Filter titles, companies, skills..."]',
			);
			expect(filterInput).not.toBeNull();
			await act(async () => {
				setNativeInputValue(filterInput as HTMLInputElement, "Engineer");
			});
			expect(container.querySelectorAll("h3 button").length).toBe(JOB_DISCOVERY_PAGE_SIZE);
			expect(normalizeSpy).toHaveBeenCalledTimes(0);

			// Expand again, then toggle Remote switch -> resets back to page 1 with 0 URL parses
			await act(async () => {
				findShowMoreButton()?.click();
			});
			expect(container.querySelectorAll("h3 button").length).toBe(JOB_DISCOVERY_PAGE_SIZE * 2);

			const remoteSwitch = Array.from(
				container.querySelectorAll<HTMLButtonElement>('button[role="switch"]'),
			).find((btn) => btn.parentElement?.textContent?.trim() === "Remote");
			expect(remoteSwitch).toBeDefined();
			await act(async () => {
				remoteSwitch?.click();
			});
			expect(container.querySelectorAll("h3 button").length).toBe(JOB_DISCOVERY_PAGE_SIZE);
			expect(normalizeSpy).toHaveBeenCalledTimes(0);

			// Expand again, then switch saved search profile -> resets back to page 1 with 0 URL parses
			await act(async () => {
				findShowMoreButton()?.click();
			});
			expect(container.querySelectorAll("h3 button").length).toBe(JOB_DISCOVERY_PAGE_SIZE * 2);

			const savedSearchPill = Array.from(
				container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"),
			).find((btn) => btn.textContent?.trim() === "Acme Roles");
			expect(savedSearchPill).toBeDefined();
			await act(async () => {
				savedSearchPill?.click();
			});
			await flushMicrotasks();
			expect(container.querySelectorAll("h3 button").length).toBe(JOB_DISCOVERY_PAGE_SIZE);
			expect(normalizeSpy).toHaveBeenCalledTimes(0);

			// Selecting rows and toggling checkboxes also perform 0 URL parses
			const firstCheckbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]');
			const secondRowButton = container.querySelectorAll<HTMLButtonElement>("h3 button")[1];
			await act(async () => {
				firstCheckbox?.click();
				secondRowButton?.click();
			});
			expect(normalizeSpy).toHaveBeenCalledTimes(0);
		} finally {
			normalizeSpy.mockRestore();
		}
	});

	it("pins inspector header with labeled EyeOff Dismiss, separates mobile Back bar, makes body keyboard-scrollable with scroll reset, and closes mobile dialog on desktop resize", async () => {
		const cache = AggregatorCacheSchema.parse({
			jobs: [
				makeJob({
					jobKey: "j-pin-1",
					title: "Staff Frontend Architect",
					company: "Vercel",
					description: "Vercel paragraph.\n\n".repeat(40),
					matchScore: 94,
				}),
				makeJob({
					jobKey: "j-pin-2",
					title: "Senior Frontend Engineer",
					company: "Linear",
					description: "Linear paragraph.\n\n".repeat(40),
					matchScore: 89,
				}),
				makeJob({
					jobKey: "j-pin-3",
					title: "Product Engineer",
					company: "Raycast",
					description: "Raycast paragraph.\n\n".repeat(40),
					matchScore: 83,
				}),
			],
			sourceMeta: {},
			updatedAt: "2026-12-17T00:00:00Z",
		});

		await localStore.setAggregatorConfig(DEFAULT_AGGREGATOR_CONFIG);
		await localStore.setAggregatorCache(cache);

		// Controllable matchMedia mock starting at desktop width (>= 1024px)
		let isDesktop = true;
		const changeListeners = new Set<(event: MediaQueryListEvent) => void>();
		happyWindow.matchMedia = ((query: string) => ({
			get matches() {
				return query.includes("1024px") ? isDesktop : false;
			},
			media: query,
			onchange: null,
			addListener: (cb: (event: MediaQueryListEvent) => void) => {
				if (query.includes("1024px")) changeListeners.add(cb);
			},
			removeListener: (cb: (event: MediaQueryListEvent) => void) => {
				changeListeners.delete(cb);
			},
			addEventListener: (type: string, cb: (event: MediaQueryListEvent) => void) => {
				if (type === "change" && query.includes("1024px")) changeListeners.add(cb);
			},
			removeEventListener: (type: string, cb: (event: MediaQueryListEvent) => void) => {
				if (type === "change") changeListeners.delete(cb);
			},
			dispatchEvent: () => false,
		})) as unknown as typeof happyWindow.matchMedia;

		let showModalCalls = 0;
		let closeCalls = 0;
		const dialogProto = happyWindow.HTMLDialogElement.prototype;
		const originalShowModal = dialogProto.showModal;
		const originalClose = dialogProto.close;
		dialogProto.showModal = function (this: HTMLDialogElement) {
			showModalCalls += 1;
			this.setAttribute("open", "");
		};
		dialogProto.close = function (this: HTMLDialogElement) {
			closeCalls += 1;
			this.removeAttribute("open");
		};

		try {
			root = createRootFn(container);
			await act(async () => {
				root?.render(<JobDiscoveryView />);
			});
			await flushMicrotasks();

			const desktopWrapper = container.querySelector<HTMLDivElement>('div[class*="lg:w-[58%]"]');
			expect(desktopWrapper).not.toBeNull();

			// 1. Labeled Dismiss button with EyeOff icon preserves aria-label="Dismiss ${job.title}"
			const dismissBtn = desktopWrapper?.querySelector<HTMLButtonElement>(
				'button[aria-label="Dismiss Staff Frontend Architect"]',
			);
			expect(dismissBtn).not.toBeNull();
			expect(dismissBtn?.textContent?.trim()).toBe("Dismiss");
			expect(dismissBtn?.querySelector("svg.lucide-eye-off")).not.toBeNull();
			expect(dismissBtn?.querySelector("svg.lucide-x")).toBeNull();

			// 2. Scrollable inspector body has tabIndex=0, role="region", descriptive aria-label, and focus-visible ring
			const desktopBody = desktopWrapper?.querySelector<HTMLDivElement>(
				'div[role="region"][tabindex="0"]',
			);
			expect(desktopBody).not.toBeNull();
			expect(desktopBody?.getAttribute("aria-label")).toBe(
				"Job details for Staff Frontend Architect",
			);
			expect(desktopBody?.className).toContain("overflow-y-auto");
			expect(desktopBody?.className).toContain("focus-visible:outline-[var(--color-focus-ring)]");
			// Header with actions is outside the scrollable body so it stays pinned
			expect(desktopBody?.contains(dismissBtn ?? null)).toBe(false);
			expect(desktopBody?.querySelector('section[aria-label="Match Breakdown"]')).not.toBeNull();
			expect(desktopBody?.querySelector('section[aria-label="Job Description"]')).not.toBeNull();

			// 3. Switching jobs via click and ArrowDown/ArrowUp resets desktop body scrollTop to 0
			const rowButtons = Array.from(container.querySelectorAll<HTMLButtonElement>("h3 > button"));
			expect(rowButtons.length).toBe(3);

			if (desktopBody) desktopBody.scrollTop = 320;
			expect(desktopBody?.scrollTop).toBe(320);
			await act(async () => {
				rowButtons[1]?.click();
			});
			expect(desktopBody?.scrollTop).toBe(0);
			expect(desktopBody?.getAttribute("aria-label")).toBe(
				"Job details for Senior Frontend Engineer",
			);

			if (desktopBody) desktopBody.scrollTop = 240;
			rowButtons[1]?.focus();
			await act(async () => {
				dispatchKey(rowButtons[1] as HTMLButtonElement, "ArrowDown");
			});
			expect(desktopBody?.scrollTop).toBe(0);
			expect(desktopBody?.getAttribute("aria-label")).toBe("Job details for Product Engineer");

			if (desktopBody) desktopBody.scrollTop = 180;
			await act(async () => {
				dispatchKey(rowButtons[2] as HTMLButtonElement, "ArrowUp");
			});
			expect(desktopBody?.scrollTop).toBe(0);
			expect(desktopBody?.getAttribute("aria-label")).toBe(
				"Job details for Senior Frontend Engineer",
			);

			// 4. Switch to mobile viewport and open the mobile drawer
			isDesktop = false;
			await act(async () => {
				rowButtons[0]?.click();
			});
			expect(showModalCalls).toBe(1);

			const dialog = container.querySelector<HTMLDialogElement>("dialog");
			expect(dialog).not.toBeNull();
			expect(dialog?.hasAttribute("open")).toBe(true);

			// 5. Mobile Back button is in a dedicated top bar separated from the action row containing Dismiss
			const mobileBackBtn = Array.from(
				dialog?.querySelectorAll<HTMLButtonElement>("button") ?? [],
			).find((b) => b.textContent?.trim() === "Back");
			const mobileDismissBtn = dialog?.querySelector<HTMLButtonElement>(
				'button[aria-label="Dismiss Staff Frontend Architect"]',
			);
			expect(mobileBackBtn).toBeDefined();
			expect(mobileDismissBtn).not.toBeNull();
			expect(mobileDismissBtn?.textContent?.trim()).toBe("Dismiss");
			expect(mobileBackBtn?.parentElement).not.toBe(mobileDismissBtn?.parentElement);
			const mobileHeading = dialog?.querySelector("h2");
			expect(mobileHeading).not.toBeNull();
			// Back button precedes the job title in DOM order (dedicated top bar above job header)
			expect(
				Boolean(
					mobileBackBtn &&
						mobileHeading &&
						mobileBackBtn.compareDocumentPosition(mobileHeading) &
							happyWindow.Node.DOCUMENT_POSITION_FOLLOWING,
				),
			).toBe(true);

			// 6. Mobile scrollable body resets scrollTop when selectedJob.jobKey changes while open
			const mobileBody = dialog?.querySelector<HTMLDivElement>('div[role="region"][tabindex="0"]');
			expect(mobileBody).not.toBeNull();
			if (mobileBody) mobileBody.scrollTop = 275;
			expect(mobileBody?.scrollTop).toBe(275);
			await act(async () => {
				rowButtons[1]?.click();
			});
			expect(mobileBody?.scrollTop).toBe(0);
			expect(mobileBody?.getAttribute("aria-label")).toBe(
				"Job details for Senior Frontend Engineer",
			);

			// 7. Widening viewport to >= 1024px fires matchMedia change -> closes mobile dialog and releases top-layer lock
			isDesktop = true;
			await act(async () => {
				for (const listener of changeListeners) {
					listener({ matches: true, media: "(min-width: 1024px)" } as MediaQueryListEvent);
				}
			});
			expect(container.querySelector("dialog")).toBeNull();
			expect(closeCalls).toBe(1);

			// Desktop controls remain interactive after resize closes the modal
			await act(async () => {
				rowButtons[2]?.click();
			});
			expect(container.querySelector("dialog")).toBeNull();
			expect(desktopBody?.getAttribute("aria-label")).toBe("Job details for Product Engineer");
		} finally {
			dialogProto.showModal = originalShowModal;
			dialogProto.close = originalClose;
		}
	});

	it("gates list-header Restore dismissed behind ConfirmDialog, shows a persistent Undo toast, and merges concurrent dismissals on Undo", async () => {
		const storageListeners: Array<
			(changes: Record<string, chrome.storage.StorageChange>, areaName?: string) => void
		> = [];
		const originalChrome = (globalThis as Record<string, unknown>).chrome;
		(globalThis as Record<string, unknown>).chrome = {
			storage: {
				onChanged: {
					addListener: (
						fn: (changes: Record<string, chrome.storage.StorageChange>, areaName?: string) => void,
					) => {
						storageListeners.push(fn);
					},
					removeListener: (
						fn: (changes: Record<string, chrome.storage.StorageChange>, areaName?: string) => void,
					) => {
						const idx = storageListeners.indexOf(fn);
						if (idx >= 0) storageListeners.splice(idx, 1);
					},
				},
			},
		};

		const recordedTimeouts: number[] = [];
		const originalSetTimeout = happyWindow.setTimeout.bind(happyWindow);
		happyWindow.setTimeout = ((...args: Parameters<typeof happyWindow.setTimeout>) => {
			const delay = args[1];
			if (typeof delay === "number") {
				recordedTimeouts.push(delay);
			}
			return originalSetTimeout(...args);
		}) as typeof happyWindow.setTimeout;

		try {
			const config = AggregatorConfigSchema.parse({
				...DEFAULT_AGGREGATOR_CONFIG,
				dismissedJobKeys: ["older-1", "older-2", "j-hidden"],
			});
			const cache = AggregatorCacheSchema.parse({
				jobs: [
					makeJob({ jobKey: "j-active", title: "Senior Product Designer", company: "Linear" }),
					makeJob({ jobKey: "j-hidden", title: "Staff Frontend Engineer", company: "Vercel" }),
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

			const listHeaderRestoreBtn = Array.from(
				container.querySelectorAll<HTMLButtonElement>("button"),
			).find((b) => b.textContent?.includes("Restore dismissed (3)"));
			expect(listHeaderRestoreBtn).toBeDefined();

			await act(async () => {
				listHeaderRestoreBtn?.click();
			});
			await flushMicrotasks();

			const dialog = container.querySelector<HTMLDialogElement>("dialog");
			expect(dialog).not.toBeNull();
			expect(dialog?.textContent).toContain("Restore all dismissed jobs?");
			expect(dialog?.textContent).toContain(
				"This restores 1 cached dismissed job now and allows 2 older dismissed jobs to return on the next refresh. You can undo right after restoring.",
			);

			const cancelBtn = Array.from(
				dialog?.querySelectorAll<HTMLButtonElement>("button") ?? [],
			).find((b) => b.textContent?.trim() === "Cancel");
			await act(async () => {
				cancelBtn?.click();
			});
			await flushMicrotasks();
			expect(container.querySelector("dialog")).toBeNull();
			expect((await localStore.getAggregatorConfig()).dismissedJobKeys).toEqual([
				"older-1",
				"older-2",
				"j-hidden",
			]);

			// Confirm bulk restore
			recordedTimeouts.length = 0;
			await act(async () => {
				listHeaderRestoreBtn?.click();
			});
			await flushMicrotasks();
			const confirmBtn = Array.from(
				container.querySelectorAll<HTMLButtonElement>("dialog button"),
			).find((b) => b.textContent?.trim() === "Restore all");
			expect(confirmBtn).toBeDefined();
			await act(async () => {
				confirmBtn?.click();
			});
			await flushMicrotasks();

			expect((await localStore.getAggregatorConfig()).dismissedJobKeys).toEqual([]);
			expect(recordedTimeouts.filter((d) => d === 6000 || d === 3500)).toEqual([]);

			// Simulate a concurrent dismissal arriving before Undo is clicked
			const concurrentConfig = AggregatorConfigSchema.parse({
				...config,
				dismissedJobKeys: ["concurrent-dismissed-job"],
			});
			await localStore.setAggregatorConfig(concurrentConfig);
			await act(async () => {
				for (const listener of storageListeners) {
					listener(
						{
							[STORAGE_KEYS.aggregatorConfig]: {
								newValue: concurrentConfig,
								oldValue: { ...config, dismissedJobKeys: [] },
							},
						},
						"local",
					);
				}
			});
			await flushMicrotasks();

			const undoBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
				(b) => b.textContent?.trim() === "Undo",
			);
			expect(undoBtn).toBeDefined();
			await act(async () => {
				undoBtn?.click();
			});
			await flushMicrotasks();

			const afterUndoConfig = await localStore.getAggregatorConfig();
			expect(afterUndoConfig.dismissedJobKeys).toEqual([
				"older-1",
				"older-2",
				"j-hidden",
				"concurrent-dismissed-job",
			]);
			expect(
				Array.from(container.querySelectorAll<HTMLButtonElement>("button")).some(
					(b) => b.textContent?.trim() === "Undo",
				),
			).toBe(false);
		} finally {
			if (root) {
				await act(async () => {
					root?.unmount();
				});
				root = null;
			}
			happyWindow.setTimeout = originalSetTimeout;
			(globalThis as Record<string, unknown>).chrome = originalChrome;
		}
	});

	it("scopes batch selection to visibleJobs and prunes off-page or filtered-out rows on pagination and filter resets", async () => {
		const sentMessages: unknown[] = [];
		const originalChrome = (globalThis as Record<string, unknown>).chrome;
		(globalThis as Record<string, unknown>).chrome = {
			runtime: {
				sendMessage: async (msg: unknown) => {
					sentMessages.push(msg);
					return { ok: true };
				},
			},
		};

		try {
			const totalJobs = JOB_DISCOVERY_PAGE_SIZE + 10;
			const jobs = Array.from({ length: totalJobs }, (_, index) =>
				makeJob({
					jobKey: `j-vis-${index + 1}`,
					title: index === 0 ? "Alpha Lead Engineer" : `Platform Role ${index + 1}`,
					company: "Acme Corp",
					location: "Remote - US",
					remote: true,
					url: `https://boards.greenhouse.io/acme/jobs/j-vis-${index + 1}`,
					matchScore: Math.max(10, 99 - index),
				}),
			);

			await localStore.setAggregatorConfig(
				AggregatorConfigSchema.parse({
					...DEFAULT_AGGREGATOR_CONFIG,
					activeSearchId: null,
				}),
			);
			await localStore.setAggregatorCache(
				AggregatorCacheSchema.parse({
					jobs,
					sourceMeta: {},
					updatedAt: "2026-12-17T00:00:00Z",
				}),
			);

			root = createRootFn(container);
			await act(async () => {
				root?.render(<JobDiscoveryView />);
			});
			await flushMicrotasks();

			const findShowMoreButton = () =>
				Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((btn) =>
					btn.textContent?.includes("Show more"),
				);
			const batchSection = () =>
				container.querySelector<HTMLElement>('section[aria-label="Batch actions"]');

			// Expand to reveal page 2 rows (41..50)
			await act(async () => {
				findShowMoreButton()?.click();
			});
			await flushMicrotasks();
			expect(container.querySelectorAll("h3 button").length).toBe(totalJobs);

			// Check row 1 (page 1) and row 45 (page 2)
			const page1Checkbox = container.querySelector<HTMLInputElement>(
				'input[aria-label="Select Alpha Lead Engineer"]',
			);
			const page2Checkbox = container.querySelector<HTMLInputElement>(
				'input[aria-label="Select Platform Role 45"]',
			);
			expect(page1Checkbox).not.toBeNull();
			expect(page2Checkbox).not.toBeNull();
			await act(async () => {
				page1Checkbox?.click();
				page2Checkbox?.click();
			});
			await flushMicrotasks();
			expect(batchSection()?.textContent).toContain("2 selected");
			expect(batchSection()?.textContent).toContain("Send 2 to Queue");

			// Toggle Remote switch (all jobs are remote, so filteredJobs is unchanged but pagination resets to 40)
			const remoteSwitch = Array.from(
				container.querySelectorAll<HTMLButtonElement>('button[role="switch"]'),
			).find((btn) => btn.parentElement?.textContent?.trim() === "Remote");
			expect(remoteSwitch).toBeDefined();
			await act(async () => {
				remoteSwitch?.click();
			});
			await flushMicrotasks();

			// Visible list resets to 40 and off-page row 45 is pruned from selection
			expect(container.querySelectorAll("h3 button").length).toBe(JOB_DISCOVERY_PAGE_SIZE);
			expect(batchSection()?.textContent).toContain("1 selected");
			expect(batchSection()?.textContent).toContain("Send 1 to Queue");

			// Re-expanding Show more does NOT resurrect the stale checkmark on row 45
			await act(async () => {
				findShowMoreButton()?.click();
			});
			await flushMicrotasks();
			const reExpandedPage2Checkbox = container.querySelector<HTMLInputElement>(
				'input[aria-label="Select Platform Role 45"]',
			);
			expect(reExpandedPage2Checkbox?.checked).toBe(false);
			expect(batchSection()?.textContent).toContain("1 selected");

			// Check row 45 again, reset pagination by toggling Remote off, then run Send to Queue
			await act(async () => {
				reExpandedPage2Checkbox?.click();
			});
			await flushMicrotasks();
			expect(batchSection()?.textContent).toContain("2 selected");

			await act(async () => {
				remoteSwitch?.click();
			});
			await flushMicrotasks();
			expect(batchSection()?.textContent).toContain("1 selected");

			const sendBtn = Array.from(
				batchSection()?.querySelectorAll<HTMLButtonElement>("button") ?? [],
			).find((b) => b.textContent?.trim() === "Send 1 to Queue");
			expect(sendBtn).toBeDefined();
			await act(async () => {
				sendBtn?.click();
			});
			await flushMicrotasks();

			// Only page 1 row URL was queued; off-page row 45 was not touched
			expect(sentMessages).toEqual([
				{
					type: "QUEUE_ADD_URLS",
					urls: ["https://boards.greenhouse.io/acme/jobs/j-vis-1"],
				},
			]);

			// Filter out a checked page-1 row and verify clearing the filter does not resurrect its checkmark
			const row2Checkbox = container.querySelector<HTMLInputElement>(
				'input[aria-label="Select Platform Role 2"]',
			);
			expect(row2Checkbox).not.toBeNull();
			await act(async () => {
				row2Checkbox?.click();
			});
			await flushMicrotasks();
			expect(batchSection()?.textContent).toContain("1 selected");

			const filterInput = container.querySelector<HTMLInputElement>(
				'input[placeholder="Filter titles, companies, skills..."]',
			);
			expect(filterInput).not.toBeNull();
			await act(async () => {
				setNativeInputValue(filterInput as HTMLInputElement, "Alpha Lead");
			});
			await flushMicrotasks();
			expect(batchSection()).toBeNull();

			await act(async () => {
				setNativeInputValue(filterInput as HTMLInputElement, "");
			});
			await flushMicrotasks();
			const row2CheckboxAfterClear = container.querySelector<HTMLInputElement>(
				'input[aria-label="Select Platform Role 2"]',
			);
			expect(row2CheckboxAfterClear?.checked).toBe(false);
			expect(batchSection()).toBeNull();
		} finally {
			(globalThis as Record<string, unknown>).chrome = originalChrome;
		}
	});

	it("JobDiscoveryView displays inline validation error and focuses Board Slug input on empty watchlist submission", async () => {
		await localStore.setAggregatorConfig(
			AggregatorConfigSchema.parse({
				...DEFAULT_AGGREGATOR_CONFIG,
				watchlist: [],
				activeSearchId: null,
			}),
		);
		await localStore.setAggregatorCache(
			AggregatorCacheSchema.parse({
				jobs: [],
				sourceMeta: {},
				updatedAt: "2026-12-17T00:00:00Z",
			}),
		);

		root = createRootFn(container);
		await act(async () => {
			root?.render(<JobDiscoveryView />);
		});
		await flushMicrotasks();

		// Open Sources & Watchlist panel
		const sourcesToggle = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
			(b) => b.textContent?.includes("Sources (0 watchlist)"),
		);
		expect(sourcesToggle).toBeDefined();
		await act(async () => {
			sourcesToggle?.click();
		});
		await flushMicrotasks();

		const slugInput = container.querySelector<HTMLInputElement>(
			'input[placeholder="e.g. stripe, linear"]',
		);
		const addCompanyBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
			(b) => b.textContent?.trim() === "Add Company",
		);
		expect(slugInput).not.toBeNull();
		expect(slugInput?.required).toBe(true);
		expect(addCompanyBtn).toBeDefined();

		// Submitting empty slug shows inline role="alert" error, marks aria-invalid/aria-describedby, and focuses input
		addCompanyBtn?.focus();
		await act(async () => {
			addCompanyBtn?.click();
		});
		await flushMicrotasks();

		expect(slugInput?.getAttribute("aria-invalid")).toBe("true");
		const describedBy = slugInput?.getAttribute("aria-describedby") ?? "";
		expect(describedBy.length).toBeGreaterThan(0);
		const errorEl = document.getElementById(describedBy);
		expect(errorEl).not.toBeNull();
		expect(errorEl?.getAttribute("role")).toBe("alert");
		expect(errorEl?.textContent).toBe("Enter a board slug before adding a company.");
		expect(document.activeElement).toBe(slugInput);

		// Typing into Board Slug clears the inline error
		await act(async () => {
			setNativeInputValue(slugInput as HTMLInputElement, "stripe");
		});
		await flushMicrotasks();
		expect(slugInput?.getAttribute("aria-invalid")).toBeNull();
		expect(document.getElementById(describedBy)).toBeNull();
	});

	it("shows a persistent Undo toast when removing a watchlist company, restores exact entry at original index without duplicates, preserves concurrent config edits, and clears stale banner when no other edits remain", async () => {
		const initialConfig = AggregatorConfigSchema.parse({
			enabledPublicSources: ["remotive", "arbeitnow"],
			autoRefreshEnabled: true,
			watchlist: [
				{
					id: "greenhouse:stripe:1",
					platform: "greenhouse",
					slug: "stripe",
					label: "Stripe",
					enabled: true,
				},
				{
					id: "ashby:linear:2",
					platform: "ashby",
					slug: "linear",
					label: "Linear",
					enabled: true,
				},
				{
					id: "lever:vercel:3",
					platform: "lever",
					slug: "vercel",
					label: "Vercel",
					enabled: true,
				},
			],
		});
		await localStore.setAggregatorConfig(initialConfig);
		await localStore.setAggregatorCache(
			AggregatorCacheSchema.parse({
				jobs: [makeJob({ jobKey: "j-wl-1", title: "Frontend Engineer", company: "Stripe" })],
				lastFullRefreshAt: new Date().toISOString(),
			}),
		);

		root = createRootFn(container);
		await act(async () => {
			root?.render(<JobDiscoveryView />);
		});
		await flushMicrotasks();

		// Open Sources panel
		const sourcesToggle = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
			(b) => b.textContent?.includes("Sources (3 watchlist)"),
		);
		expect(sourcesToggle).toBeDefined();
		await act(async () => {
			sourcesToggle?.click();
		});
		await flushMicrotasks();

		// Remove Linear via ChipRemoveButton
		const removeLinearBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Remove Linear"]',
		);
		expect(removeLinearBtn).not.toBeNull();
		await act(async () => {
			removeLinearBtn?.click();
		});
		await flushMicrotasks();

		// Chip removed, persistent Undo toast and stale-source banner appear
		expect(container.querySelector('button[aria-label="Remove Linear"]')).toBeNull();
		expect(container.textContent).toContain('Removed "Linear" from watchlist.');
		expect(container.textContent).toContain(
			"Sources changed. Refresh jobs to update your feed (free boards use a 6-hour cache).",
		);

		// Concurrent config edit (toggle Auto-refresh) before clicking Undo
		const autoRefreshSwitch = Array.from(
			container.querySelectorAll<HTMLButtonElement>('button[role="switch"]'),
		).find((btn) => btn.closest("label, div")?.textContent?.includes("Auto-refresh every 12h"));
		expect(autoRefreshSwitch).toBeDefined();
		await act(async () => {
			autoRefreshSwitch?.click();
		});
		await flushMicrotasks();

		// Click Undo on toast
		const undoBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
			(b) => b.textContent?.trim() === "Undo",
		);
		expect(undoBtn).toBeDefined();
		await act(async () => {
			undoBtn?.click();
		});
		await flushMicrotasks();

		// Exact item restored at index 1 without duplicates, concurrent autoRefreshEnabled preserved, stale banner cleared
		const restoredConfig = await localStore.getAggregatorConfig();
		expect(restoredConfig.autoRefreshEnabled).toBe(false);
		expect(restoredConfig.watchlist.map((w) => `${w.platform}:${w.slug}:${w.label}`)).toEqual([
			"greenhouse:stripe:Stripe",
			"ashby:linear:Linear",
			"lever:vercel:Vercel",
		]);
		expect(container.querySelector('button[aria-label="Remove Linear"]')).not.toBeNull();
		expect(container.textContent).not.toContain('Removed "Linear" from watchlist.');
		expect(container.textContent).not.toContain("Sources changed.");
	});

	it("shows stale-source banner on public board toggles and watchlist edits without auto-fetching, keeps it visible when Sources is collapsed, clears on Refresh Jobs, and retains it when Undo leaves other source edits", async () => {
		const initialConfig = AggregatorConfigSchema.parse({
			enabledPublicSources: ["remotive", "arbeitnow"],
			watchlist: [
				{
					id: "greenhouse:stripe:1",
					platform: "greenhouse",
					slug: "stripe",
					label: "Stripe",
					enabled: true,
				},
			],
		});
		await localStore.setAggregatorConfig(initialConfig);
		await localStore.setAggregatorCache(
			AggregatorCacheSchema.parse({
				jobs: [makeJob({ jobKey: "j-stale-1", title: "UI Engineer", company: "Stripe" })],
				lastFullRefreshAt: new Date().toISOString(),
			}),
		);

		const sentMessages: unknown[] = [];
		const originalChrome = (globalThis as Record<string, unknown>).chrome;
		(globalThis as Record<string, unknown>).chrome = {
			runtime: {
				sendMessage: async (msg: unknown) => {
					sentMessages.push(msg);
					return {
						ok: true,
						jobCount: 1,
						fetchedSources: 1,
						skippedSources: 0,
						errors: [],
					};
				},
			},
		};

		try {
			root = createRootFn(container);
			await act(async () => {
				root?.render(<JobDiscoveryView />);
			});
			await flushMicrotasks();

			expect(container.textContent).not.toContain("Sources changed.");

			// Expand Sources panel
			const sourcesToggle = Array.from(
				container.querySelectorAll<HTMLButtonElement>("button"),
			).find((b) => b.textContent?.includes("Sources (1 watchlist)"));
			await act(async () => {
				sourcesToggle?.click();
			});
			await flushMicrotasks();

			// Toggle "The Muse" public board -> banner appears, no automatic network call
			const theMuseChip = Array.from(
				container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"),
			).find((b) => b.textContent?.trim() === "The Muse");
			expect(theMuseChip).toBeDefined();
			await act(async () => {
				theMuseChip?.click();
			});
			await flushMicrotasks();

			expect(sentMessages).toEqual([]);
			const findBanner = () =>
				Array.from(container.querySelectorAll<HTMLElement>('[role="status"]')).find((el) =>
					el.textContent?.includes("Sources changed."),
				);
			expect(findBanner()).toBeDefined();
			expect(findBanner()?.textContent).toContain("6-hour cache");

			// Collapse Sources panel -> stale-source banner must remain visible
			const hideSourcesBtn = Array.from(
				container.querySelectorAll<HTMLButtonElement>("button"),
			).find((b) => b.textContent?.trim() === "Hide Sources");
			expect(hideSourcesBtn).toBeDefined();
			await act(async () => {
				hideSourcesBtn?.click();
			});
			await flushMicrotasks();

			const collapsedBanner = findBanner();
			expect(collapsedBanner).toBeDefined();

			// Click Refresh Jobs inside the banner -> calls handleRefresh(false) and hides banner
			const bannerRefreshBtn = Array.from(
				collapsedBanner?.querySelectorAll<HTMLButtonElement>("button") ?? [],
			).find((b) => b.textContent?.trim() === "Refresh Jobs");
			expect(bannerRefreshBtn).toBeDefined();
			await act(async () => {
				bannerRefreshBtn?.click();
			});
			await flushMicrotasks();

			expect(sentMessages).toEqual([{ type: "AGGREGATOR_REFRESH", force: false }]);
			expect(findBanner()).toBeUndefined();

			// Expand Sources again, add a watchlist company, then remove Stripe and click Undo:
			// banner must stay visible because the added company edit still remains
			const reopenSourcesBtn = Array.from(
				container.querySelectorAll<HTMLButtonElement>("button"),
			).find((b) => b.textContent?.includes("Sources (1 watchlist)"));
			await act(async () => {
				reopenSourcesBtn?.click();
			});
			await flushMicrotasks();

			const slugInput = container.querySelector<HTMLInputElement>(
				'input[placeholder="e.g. stripe, linear"]',
			);
			const companyInput = container.querySelector<HTMLInputElement>(
				'input[placeholder="e.g. Stripe"]',
			);
			expect(slugInput).not.toBeNull();
			expect(companyInput).not.toBeNull();
			await act(async () => {
				setNativeInputValue(slugInput as HTMLInputElement, "figma");
				setNativeInputValue(companyInput as HTMLInputElement, "Figma");
			});
			const addCompanyBtn = Array.from(
				container.querySelectorAll<HTMLButtonElement>("button"),
			).find((b) => b.textContent?.trim() === "Add Company");
			await act(async () => {
				addCompanyBtn?.click();
			});
			await flushMicrotasks();

			expect(findBanner()).toBeDefined();
			expect(sentMessages.length).toBe(1);

			const removeStripeBtn = container.querySelector<HTMLButtonElement>(
				'button[aria-label="Remove Stripe"]',
			);
			await act(async () => {
				removeStripeBtn?.click();
			});
			await flushMicrotasks();

			const undoBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
				(b) => b.textContent?.trim() === "Undo",
			);
			await act(async () => {
				undoBtn?.click();
			});
			await flushMicrotasks();

			// Stripe restored, Figma still present -> banner remains visible
			expect(container.querySelector('button[aria-label="Remove Stripe"]')).not.toBeNull();
			expect(container.querySelector('button[aria-label="Remove Figma"]')).not.toBeNull();
			expect(findBanner()).toBeDefined();
		} finally {
			(globalThis as Record<string, unknown>).chrome = originalChrome;
		}
	});

	it("renders a removable Hide Applied pill and Clear All Filters footer whenever Hide Applied is active alone", async () => {
		await localStore.setAggregatorConfig(
			AggregatorConfigSchema.parse({
				enabledPublicSources: ["remotive"],
				watchlist: [],
			}),
		);
		await localStore.setAggregatorCache(
			AggregatorCacheSchema.parse({
				jobs: [makeJob({ jobKey: "j-hide-1", title: "Design Systems Engineer", company: "Acme" })],
				lastFullRefreshAt: new Date().toISOString(),
			}),
		);

		root = createRootFn(container);
		await act(async () => {
			root?.render(<JobDiscoveryView />);
		});
		await flushMicrotasks();

		const findHideAppliedSwitch = () =>
			Array.from(container.querySelectorAll<HTMLButtonElement>('button[role="switch"]')).find(
				(btn) => btn.closest("label, div")?.textContent?.includes("Hide Applied"),
			);
		const findClearAllBtn = () =>
			Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
				(b) => b.textContent?.trim() === "Clear All Filters",
			);
		const findHideAppliedPillRemove = () =>
			container.querySelector<HTMLButtonElement>('button[aria-label="Clear hide applied filter"]');

		// Hide Applied defaults to true -> pill and Clear All Filters footer are visible
		expect(findHideAppliedSwitch()?.getAttribute("aria-checked")).toBe("true");
		expect(findHideAppliedPillRemove()).not.toBeNull();
		expect(findClearAllBtn()).toBeDefined();

		// Clicking the Hide Applied pill remove button turns Hide Applied off and hides footer
		await act(async () => {
			findHideAppliedPillRemove()?.click();
		});
		await flushMicrotasks();

		expect(findHideAppliedSwitch()?.getAttribute("aria-checked")).toBe("false");
		expect(findHideAppliedPillRemove()).toBeNull();
		expect(findClearAllBtn()).toBeUndefined();

		// Enabling only Hide Applied brings back the pill and Clear All Filters footer
		await act(async () => {
			findHideAppliedSwitch()?.click();
		});
		await flushMicrotasks();

		expect(findHideAppliedSwitch()?.getAttribute("aria-checked")).toBe("true");
		expect(findHideAppliedPillRemove()).not.toBeNull();
		expect(findClearAllBtn()).toBeDefined();

		// Clicking Clear All Filters resets hideApplied to false and hides the footer
		await act(async () => {
			findClearAllBtn()?.click();
		});
		await flushMicrotasks();

		expect(findHideAppliedSwitch()?.getAttribute("aria-checked")).toBe("false");
		expect(findHideAppliedPillRemove()).toBeNull();
		expect(findClearAllBtn()).toBeUndefined();
	});

	it("keeps Delete saved search and Restore all dismissed ConfirmDialogs open with busy spinners, blocks dismissal while saving, shows inline errors on failure, and closes on retry success", async () => {
		const initialConfig = AggregatorConfigSchema.parse({
			...DEFAULT_AGGREGATOR_CONFIG,
			savedSearches: [
				{
					id: "s-busy-1",
					name: "Remote Rust",
					keywords: ["rust"],
					location: "",
					remoteOnly: true,
					excludedTerms: [],
					minMatchScore: 0,
				},
			],
			activeSearchId: "s-busy-1",
			dismissedJobKeys: ["j-dismissed-1"],
		});
		const initialCache = AggregatorCacheSchema.parse({
			jobs: [
				makeJob({
					jobKey: "j-dismissed-1",
					title: "Staff Rust Engineer",
					snippet: "Rust systems engineering",
				}),
				makeJob({
					jobKey: "j-visible-1",
					title: "Senior Rust Engineer",
					snippet: "Rust backend services",
				}),
			],
			lastRefreshedAt: "2026-12-20T00:00:00.000Z",
		});

		await localStore.setAggregatorConfig(initialConfig);
		await localStore.setAggregatorCache(initialCache);

		const originalSetConfig = localStore.setAggregatorConfig;
		let saveAttempt = 0;
		let rejectPendingSave: ((err: Error) => void) | null = null;
		let resolvePendingSave: (() => void) | null = null;

		try {
			root = createRootFn(container);
			await act(async () => {
				root?.render(<JobDiscoveryView />);
			});
			await flushMicrotasks();

			localStore.setAggregatorConfig = (next) => {
				saveAttempt += 1;
				if (saveAttempt === 1 || saveAttempt === 3) {
					return new Promise<void>((_resolve, reject) => {
						rejectPendingSave = reject;
					});
				}
				return new Promise<void>((resolve) => {
					resolvePendingSave = () => {
						void originalSetConfig.call(localStore, next).then(resolve);
					};
				});
			};

			// 1. Delete saved search dialog lifecycle
			const deleteTrigger = container.querySelector<HTMLButtonElement>(
				'button[aria-label="Delete saved search Remote Rust"]',
			);
			expect(deleteTrigger).not.toBeNull();
			await act(async () => {
				deleteTrigger?.click();
			});
			await flushMicrotasks();

			const deleteDialog = container.querySelector<HTMLDialogElement>("dialog");
			expect(deleteDialog).not.toBeNull();
			const confirmDeleteBtn = Array.from(
				deleteDialog?.querySelectorAll<HTMLButtonElement>("button") ?? [],
			).find((b) => b.textContent?.trim() === "Delete");
			await act(async () => {
				confirmDeleteBtn?.click();
			});

			const busyDeleteDialog = container.querySelector<HTMLDialogElement>("dialog");
			expect(busyDeleteDialog).not.toBeNull();
			const deletingBtn = Array.from(
				busyDeleteDialog?.querySelectorAll<HTMLButtonElement>("button") ?? [],
			).find((b) => b.textContent?.trim() === "Deleting...");
			const deleteCancelBtn = Array.from(
				busyDeleteDialog?.querySelectorAll<HTMLButtonElement>("button") ?? [],
			).find((b) => b.textContent?.trim() === "Cancel");
			const deleteCloseBtn = busyDeleteDialog?.querySelector<HTMLButtonElement>(
				'button[aria-label="Close dialog"]',
			);
			expect(deletingBtn?.disabled).toBe(true);
			expect(deletingBtn?.getAttribute("aria-busy")).toBe("true");
			expect(deletingBtn?.querySelector(".animate-spin")).not.toBeNull();
			expect(deleteCancelBtn?.disabled).toBe(true);
			expect(deleteCloseBtn?.disabled).toBe(true);

			// Escape and Cancel blocked while deleting
			await act(async () => {
				if (busyDeleteDialog) dispatchKey(busyDeleteDialog, "Escape");
				deleteCancelBtn?.click();
			});
			expect(container.querySelector("dialog")).not.toBeNull();

			// Fail delete -> stays open with inline role="alert"
			await act(async () => {
				rejectPendingSave?.(new Error("Quota exceeded deleting search."));
			});
			await flushMicrotasks();

			const deleteDialogAfterError = container.querySelector<HTMLDialogElement>("dialog");
			expect(deleteDialogAfterError).not.toBeNull();
			const deleteAlert = deleteDialogAfterError?.querySelector('[role="alert"]');
			expect(deleteAlert?.textContent).toContain("Quota exceeded deleting search.");
			expect(
				container.querySelector('button[aria-label="Delete saved search Remote Rust"]'),
			).not.toBeNull();

			// Retry delete -> succeeds and closes dialog
			const retryDeleteBtn = Array.from(
				deleteDialogAfterError?.querySelectorAll<HTMLButtonElement>("button") ?? [],
			).find((b) => b.textContent?.trim() === "Delete");
			await act(async () => {
				retryDeleteBtn?.click();
			});
			expect(container.querySelector('dialog [role="alert"]')).toBeNull();

			await act(async () => {
				resolvePendingSave?.();
			});
			await flushMicrotasks();

			expect(container.querySelector("dialog")).toBeNull();
			expect(
				container.querySelector('button[aria-label="Delete saved search Remote Rust"]'),
			).toBeNull();

			// 2. Restore all dismissed jobs dialog lifecycle
			const restoreTrigger = Array.from(
				container.querySelectorAll<HTMLButtonElement>("button"),
			).find((b) => b.textContent?.includes("Restore dismissed (1)"));
			expect(restoreTrigger).toBeDefined();
			await act(async () => {
				restoreTrigger?.click();
			});
			await flushMicrotasks();

			const restoreDialog = container.querySelector<HTMLDialogElement>("dialog");
			expect(restoreDialog).not.toBeNull();
			const confirmRestoreBtn = Array.from(
				restoreDialog?.querySelectorAll<HTMLButtonElement>("button") ?? [],
			).find((b) => b.textContent?.trim() === "Restore all");
			await act(async () => {
				confirmRestoreBtn?.click();
			});

			const busyRestoreDialog = container.querySelector<HTMLDialogElement>("dialog");
			expect(busyRestoreDialog).not.toBeNull();
			const restoringBtn = Array.from(
				busyRestoreDialog?.querySelectorAll<HTMLButtonElement>("button") ?? [],
			).find((b) => b.textContent?.trim() === "Restoring...");
			const restoreCancelBtn = Array.from(
				busyRestoreDialog?.querySelectorAll<HTMLButtonElement>("button") ?? [],
			).find((b) => b.textContent?.trim() === "Cancel");
			const restoreCloseBtn = busyRestoreDialog?.querySelector<HTMLButtonElement>(
				'button[aria-label="Close dialog"]',
			);
			expect(restoringBtn?.disabled).toBe(true);
			expect(restoringBtn?.getAttribute("aria-busy")).toBe("true");
			expect(restoringBtn?.querySelector(".animate-spin")).not.toBeNull();
			expect(restoreCancelBtn?.disabled).toBe(true);
			expect(restoreCloseBtn?.disabled).toBe(true);

			// Escape and Cancel blocked while restoring
			await act(async () => {
				if (busyRestoreDialog) dispatchKey(busyRestoreDialog, "Escape");
				restoreCancelBtn?.click();
			});
			expect(container.querySelector("dialog")).not.toBeNull();

			// Fail restore -> stays open with inline role="alert" and dismissed job still hidden
			await act(async () => {
				rejectPendingSave?.(new Error("Quota exceeded restoring jobs."));
			});
			await flushMicrotasks();

			const restoreDialogAfterError = container.querySelector<HTMLDialogElement>("dialog");
			expect(restoreDialogAfterError).not.toBeNull();
			const restoreAlert = restoreDialogAfterError?.querySelector('[role="alert"]');
			expect(restoreAlert?.textContent).toContain("Quota exceeded restoring jobs.");

			// Retry restore -> succeeds, closes dialog, restores job
			const retryRestoreBtn = Array.from(
				restoreDialogAfterError?.querySelectorAll<HTMLButtonElement>("button") ?? [],
			).find((b) => b.textContent?.trim() === "Restore all");
			await act(async () => {
				retryRestoreBtn?.click();
			});
			expect(container.querySelector('dialog [role="alert"]')).toBeNull();

			await act(async () => {
				resolvePendingSave?.();
			});
			await flushMicrotasks();

			expect(container.querySelector("dialog")).toBeNull();
			expect(container.textContent).toContain("Staff Rust Engineer");
			expect(container.textContent).toContain("Restored 1 dismissed job.");
		} finally {
			localStore.setAggregatorConfig = originalSetConfig;
		}
	});

	it("renders a persistent Undo toast for Restore all dismissed jobs with no 6000ms timer, supports Undo, Dismiss notification button, and Escape", async () => {
		const scheduledDelays: number[] = [];
		const originalSetTimeout = happyWindow.setTimeout.bind(happyWindow);
		happyWindow.setTimeout = ((fn: () => void, delay?: number) => {
			scheduledDelays.push(delay ?? 0);
			return originalSetTimeout(fn, delay);
		}) as unknown as typeof happyWindow.setTimeout;

		try {
			const config = AggregatorConfigSchema.parse({
				...DEFAULT_AGGREGATOR_CONFIG,
				dismissedJobKeys: ["j1", "j2"],
			});
			const cache = AggregatorCacheSchema.parse({
				jobs: [
					makeJob({ jobKey: "j1", title: "Staff Platform Engineer", company: "Stripe" }),
					makeJob({ jobKey: "j2", title: "Principal Designer", company: "Linear" }),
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

			const confirmRestoreAll = async () => {
				scheduledDelays.length = 0;
				const restoreBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
					(b) => b.textContent?.includes("Restore dismissed ("),
				);
				expect(restoreBtn).toBeDefined();
				await act(async () => {
					restoreBtn?.click();
				});
				await flushMicrotasks();

				const dialog = container.querySelector<HTMLDialogElement>("dialog");
				expect(dialog?.textContent).toContain("Restore all dismissed jobs?");
				const confirmBtn = Array.from(
					dialog?.querySelectorAll<HTMLButtonElement>("button") ?? [],
				).find((b) => b.textContent?.trim() === "Restore all");
				expect(confirmBtn).toBeDefined();
				await act(async () => {
					confirmBtn?.click();
				});
				await flushMicrotasks();
			};

			const findRestoreToast = () =>
				Array.from(container.querySelectorAll<HTMLElement>('[role="status"]')).find((el) =>
					el.textContent?.includes("Restored 2 dismissed jobs."),
				);

			// 1. Confirm restore -> persistent Undo toast with no 6000ms (or 3500ms) timer; Undo re-dismisses and clears toast
			await confirmRestoreAll();
			expect(scheduledDelays.filter((d) => d === 6000 || d === 3500)).toEqual([]);
			expect((await localStore.getAggregatorConfig()).dismissedJobKeys).toEqual([]);

			const restoreToast1 = findRestoreToast();
			expect(restoreToast1).toBeDefined();
			const undoBtn = Array.from(
				restoreToast1?.querySelectorAll<HTMLButtonElement>("button") ?? [],
			).find((b) => b.textContent?.trim() === "Undo");
			expect(undoBtn).toBeDefined();

			await act(async () => {
				undoBtn?.click();
			});
			await flushMicrotasks();

			expect((await localStore.getAggregatorConfig()).dismissedJobKeys).toEqual(["j1", "j2"]);
			expect(findRestoreToast()).toBeUndefined();

			// 2. Confirm restore again -> clicking "Dismiss notification" closes the toast
			await confirmRestoreAll();
			expect(scheduledDelays.filter((d) => d === 6000 || d === 3500)).toEqual([]);

			const restoreToast2 = findRestoreToast();
			expect(restoreToast2).toBeDefined();
			const dismissToastBtn = restoreToast2?.querySelector<HTMLButtonElement>(
				'button[aria-label="Dismiss notification"]',
			);
			expect(dismissToastBtn).toBeDefined();

			await act(async () => {
				dismissToastBtn?.click();
			});
			await flushMicrotasks();
			expect(findRestoreToast()).toBeUndefined();

			// 3. Re-dismiss both jobs, confirm restore again -> pressing Escape inside the toast dismisses it
			for (const title of ["Staff Platform Engineer", "Principal Designer"]) {
				const dismissJobBtn = container.querySelector<HTMLButtonElement>(
					`button[aria-label="Dismiss ${title}"]`,
				);
				expect(dismissJobBtn).not.toBeNull();
				await act(async () => {
					dismissJobBtn?.click();
				});
				await flushMicrotasks();
			}

			await confirmRestoreAll();
			expect(scheduledDelays.filter((d) => d === 6000 || d === 3500)).toEqual([]);

			const restoreToast3 = findRestoreToast();
			expect(restoreToast3).toBeDefined();
			const undoBtn3 = Array.from(
				restoreToast3?.querySelectorAll<HTMLButtonElement>("button") ?? [],
			).find((b) => b.textContent?.trim() === "Undo");
			expect(undoBtn3).toBeDefined();

			await act(async () => {
				undoBtn3?.focus();
				if (undoBtn3) dispatchKey(undoBtn3, "Escape");
			});
			await flushMicrotasks();
			expect(findRestoreToast()).toBeUndefined();
		} finally {
			happyWindow.setTimeout = originalSetTimeout;
		}
	});
});

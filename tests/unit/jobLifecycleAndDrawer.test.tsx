import { afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { StatusPill } from "../../src/components/common";
import {
	type ApplicationHistoryEntry,
	ApplicationHistoryEntrySchema,
	ApplicationStatusSchema,
	CandidateProfileSchema,
	DictionaryStoreSchema,
	ExtensionSettingsSchema,
	type FrameScanSummary,
	FrameScanSummarySchema,
	type HistoryStore,
	HistoryStoreSchema,
	type ResumeVariant,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";
import type * as BackgroundModule from "../../src/entrypoints/background";
import { SidePanelApp } from "../../src/entrypoints/sidepanel/SidePanelApp";
import { HistoryView } from "../../src/features/history/components/HistoryView";

async function flushMicrotasks(): Promise<void> {
	for (let i = 0; i < 6; i += 1) {
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
	}
}

function findButtonByText(container: HTMLElement, text: string): HTMLButtonElement {
	const buttons = Array.from(container.querySelectorAll("button"));
	const button = buttons.find((el) => el.textContent?.trim().includes(text));
	if (!button) {
		throw new Error(
			`Button containing "${text}" not found. Available: ${buttons.map((b) => b.textContent?.trim()).join(", ")}`,
		);
	}
	return button;
}

function setReactInputValue(
	el: HTMLInputElement | HTMLTextAreaElement,
	value: string,
	win: Window,
): void {
	const proto =
		el instanceof win.HTMLTextAreaElement
			? win.HTMLTextAreaElement.prototype
			: win.HTMLInputElement.prototype;
	const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
	if (setter) {
		setter.call(el, value);
	} else {
		el.value = value;
	}
	el.dispatchEvent(new Event("input", { bubbles: true }));
	el.dispatchEvent(new Event("change", { bubbles: true }));
}

function setReactSelectValue(el: HTMLSelectElement, value: string, win: Window): void {
	const setter = Object.getOwnPropertyDescriptor(win.HTMLSelectElement.prototype, "value")?.set;
	if (setter) {
		setter.call(el, value);
	} else {
		el.value = value;
	}
	el.dispatchEvent(new Event("change", { bubbles: true }));
}

describe("Job lifecycle stages, one-click bookmarking, manual Add Job, and detail drawer", () => {
	let happyWindow: Window;
	let container: HTMLDivElement;
	let root: Root | null = null;
	let createRootFn: typeof import("react-dom/client").createRoot;
	let handleLogApplicationFn: typeof BackgroundModule.handleLogApplication;

	const originalGlobals: Record<string, unknown> = {};
	const originalLocalStore = {
		getProfile: localStore.getProfile,
		setProfile: localStore.setProfile,
		getDictionary: localStore.getDictionary,
		getHistory: localStore.getHistory,
		setHistory: localStore.setHistory,
		getSettings: localStore.getSettings,
	};

	let historyState: HistoryStore;
	let activeTabUrl: string;
	let activeScanSummary: FrameScanSummary | null;
	let copiedText: string | null;

	const sampleVariants: ResumeVariant[] = [
		{
			id: "var-fe",
			name: "Frontend Resume v3",
			fileName: "ada-fe.pdf",
			mimeType: "application/pdf",
			fileSizeBytes: 1024,
			blobKey: "blob-fe",
			summary: "Frontend engineer",
			skills: ["TypeScript", "React"],
			rawText: "TypeScript React",
			coverLetterFileName: "",
			coverLetterMimeType: "",
			coverLetterSizeBytes: 0,
			coverLetterBlobKey: null,
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
		},
		{
			id: "var-ds",
			name: "Design Systems CV",
			fileName: "ada-ds.pdf",
			mimeType: "application/pdf",
			fileSizeBytes: 1024,
			blobKey: "blob-ds",
			summary: "Design systems engineer",
			skills: ["CSS", "Accessibility"],
			rawText: "CSS Accessibility",
			coverLetterFileName: "",
			coverLetterMimeType: "",
			coverLetterSizeBytes: 0,
			coverLetterBlobKey: null,
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
		},
	];

	beforeAll(async () => {
		const noop = () => {};
		(globalThis as Record<string, unknown>).chrome = {
			runtime: {
				onInstalled: { addListener: noop },
				onConnect: { addListener: noop },
				onMessage: { addListener: noop, removeListener: noop },
				getURL: (path: string) => `chrome-extension://test/${path}`,
			},
			tabs: {
				onUpdated: { addListener: noop, removeListener: noop },
				onRemoved: { addListener: noop, removeListener: noop },
				onActivated: { addListener: noop, removeListener: noop },
				query: async () => [],
			},
			alarms: { onAlarm: { addListener: noop } },
			storage: { onChanged: { addListener: noop, removeListener: noop } },
		};
		const bg = await import("../../src/entrypoints/background");
		handleLogApplicationFn = bg.handleLogApplication;
	});

	beforeEach(async () => {
		historyState = HistoryStoreSchema.parse({ entries: [] });
		activeTabUrl = "https://careers.stripe.com/jobs/listing/senior-frontend-engineer/12345";
		activeScanSummary = FrameScanSummarySchema.parse({
			frameId: 0,
			url: activeTabUrl,
			atsPlatform: "custom",
			company: "Stripe",
			role: "Senior Frontend Engineer",
			jobKey: "",
			jobDescription: "",
			fieldCount: 0,
			requiredCount: 0,
			fields: [],
		});
		copiedText = null;

		happyWindow = new Window({ url: "https://pipoapply.test/dashboard.html" });
		for (const key of [
			"IS_REACT_ACT_ENVIRONMENT",
			"window",
			"document",
			"navigator",
			"HTMLElement",
			"HTMLInputElement",
			"HTMLTextAreaElement",
			"HTMLSelectElement",
			"HTMLButtonElement",
			"Event",
			"KeyboardEvent",
			"MouseEvent",
			"Node",
			"chrome",
		]) {
			originalGlobals[key] = (globalThis as Record<string, unknown>)[key];
		}

		Object.defineProperty(happyWindow.navigator, "clipboard", {
			configurable: true,
			value: {
				writeText: async (text: string) => {
					copiedText = text;
				},
			},
		});

		const noop = () => {};
		Object.assign(globalThis, {
			IS_REACT_ACT_ENVIRONMENT: true,
			window: happyWindow,
			document: happyWindow.document,
			navigator: happyWindow.navigator,
			HTMLElement: happyWindow.HTMLElement,
			HTMLInputElement: happyWindow.HTMLInputElement,
			HTMLTextAreaElement: happyWindow.HTMLTextAreaElement,
			HTMLSelectElement: happyWindow.HTMLSelectElement,
			HTMLButtonElement: happyWindow.HTMLButtonElement,
			Event: happyWindow.Event,
			KeyboardEvent: happyWindow.KeyboardEvent,
			MouseEvent: happyWindow.MouseEvent,
			Node: happyWindow.Node,
			chrome: {
				tabs: {
					query: async () => [{ id: 10, url: activeTabUrl, active: true }],
					onActivated: { addListener: noop, removeListener: noop },
					onUpdated: { addListener: noop, removeListener: noop },
				},
				permissions: { contains: async () => true },
				storage: { onChanged: { addListener: noop, removeListener: noop } },
				runtime: {
					getURL: (path: string) => `chrome-extension://test/${path}`,
					onMessage: { addListener: noop, removeListener: noop },
					sendMessage: async (message: Record<string, unknown>) => {
						if (message.type === "SCAN_FRAME") {
							return activeScanSummary
								? { type: "SCAN_RESULT", summary: activeScanSummary }
								: undefined;
						}
						if (message.type === "LOG_APPLICATION") {
							return handleLogApplicationFn(
								message as Parameters<typeof handleLogApplicationFn>[0],
							);
						}
						return { ok: true };
					},
				},
			},
		});

		const profile = CandidateProfileSchema.parse({
			onboardingCompleted: true,
			activeVariantId: "var-fe",
			variants: sampleVariants,
		});
		localStore.getProfile = async () => structuredClone(profile);
		localStore.setProfile = async () => {};
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});
		localStore.getHistory = async () => structuredClone(historyState);
		localStore.setHistory = async (next) => {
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

	it("supports saved and offer in ApplicationStatusSchema and StatusPill", async () => {
		expect(ApplicationStatusSchema.parse("saved")).toBe("saved");
		expect(ApplicationStatusSchema.parse("offer")).toBe("offer");

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<div>
					<StatusPill status="saved" />
					<StatusPill status="offer" />
				</div>,
			);
		});
		expect(container.textContent).toContain("Saved");
		expect(container.textContent).toContain("Offer");
	});

	it("preserves filled, submitted, interview, offer, and rejected stages on re-save while updating jobDescription", async () => {
		const stages = ["filled", "submitted", "interview", "offer", "rejected"] as const;
		for (const stage of stages) {
			const url = `https://boards.greenhouse.io/acme/jobs/${stage}-1`;
			const existing = ApplicationHistoryEntrySchema.parse({
				id: `id-${stage}`,
				canonicalUrl: url,
				rawUrl: url,
				company: "Acme",
				role: "Engineer",
				atsPlatform: "greenhouse",
				status: stage,
				jobDescription: "",
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			});
			historyState = HistoryStoreSchema.parse({ entries: [existing] });

			const result = await handleLogApplicationFn({
				type: "LOG_APPLICATION",
				url,
				company: "Acme",
				role: "Engineer",
				atsPlatform: "greenhouse",
				jobKey: "",
				resumeVariantId: "var-fe",
				status: "saved",
				jobDescription: "Newly extracted job description text.",
			});

			expect(result.ok).toBe(true);
			expect(result.entry.status).toBe(stage);
			expect(result.entry.jobDescription).toBe("Newly extracted job description text.");
		}
	});

	it("bookmarks a supported tab without a JD as saved from SidePanelApp and updates button to Saved", async () => {
		root = createRootFn(container);
		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		const saveBtn = findButtonByText(container, "Save Job");
		expect(saveBtn.disabled).toBe(false);

		await act(async () => {
			saveBtn.click();
		});
		await flushMicrotasks();

		expect(historyState.entries).toHaveLength(1);
		expect(historyState.entries[0]?.status).toBe("saved");
		expect(historyState.entries[0]?.company).toBe("Stripe");
		expect(historyState.entries[0]?.role).toBe("Senior Frontend Engineer");
		expect(historyState.entries[0]?.resumeVariantId).toBe("var-fe");
		expect(findButtonByText(container, "Saved")).toBeTruthy();
		expect(container.querySelector('[role="status"]')?.textContent).toContain(
			"Job saved to History.",
		);
	});

	it("renders linked resume badges, filters by Saved/Offer and notes/resume, edits notes & linked resume in drawer, and copies JD", async () => {
		const entries: ApplicationHistoryEntry[] = [
			ApplicationHistoryEntrySchema.parse({
				id: "entry-stripe",
				canonicalUrl: "https://boards.greenhouse.io/stripe/jobs/101",
				company: "Stripe",
				role: "Senior Frontend Engineer",
				atsPlatform: "greenhouse",
				resumeVariantId: "var-fe",
				status: "offer",
				matchScore: 92,
				notes: "Recruiter Sarah confirmed verbal offer details.",
				jobDescription: "Stripe is looking for a Senior Frontend Engineer.",
				createdAt: "2026-02-01T00:00:00.000Z",
				updatedAt: "2026-02-18T00:00:00.000Z",
			}),
			ApplicationHistoryEntrySchema.parse({
				id: "entry-datadog",
				canonicalUrl: "https://boards.greenhouse.io/datadog/jobs/202",
				company: "Datadog",
				role: "Senior UI Engineer",
				atsPlatform: "greenhouse",
				resumeVariantId: "var-ds",
				status: "saved",
				matchScore: 78,
				notes: "Bookmarked from career page.",
				jobDescription: "",
				createdAt: "2026-02-02T00:00:00.000Z",
				updatedAt: "2026-02-08T00:00:00.000Z",
			}),
		];
		historyState = HistoryStoreSchema.parse({ entries });

		function Harness() {
			const [store, setStore] = useState<HistoryStore>(historyState);
			return (
				<HistoryView
					history={store}
					variants={sampleVariants}
					onHistoryChange={(next) => {
						historyState = next;
						setStore(next);
					}}
				/>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<Harness />);
		});
		await flushMicrotasks();

		// Linked resume badges visible in rows
		expect(container.textContent).toContain("Frontend Resume v3");
		expect(container.textContent).toContain("Design Systems CV");

		// Filter by Saved status
		const statusFilter = container.querySelector(
			'select[aria-label="Filter by status"]',
		) as HTMLSelectElement;
		await act(async () => {
			setReactSelectValue(statusFilter, "saved", happyWindow);
		});
		expect(container.textContent).toContain("Datadog");
		expect(container.textContent).not.toContain("Stripe");

		// Filter by Offer status
		await act(async () => {
			setReactSelectValue(statusFilter, "offer", happyWindow);
		});
		expect(container.textContent).toContain("Stripe");
		expect(container.textContent).not.toContain("Datadog");

		// Reset status filter and search by note text
		await act(async () => {
			setReactSelectValue(statusFilter, "all", happyWindow);
		});
		const searchInput = container.querySelector(
			'input[aria-label="Filter application history"]',
		) as HTMLInputElement;
		await act(async () => {
			setReactInputValue(searchInput, "verbal offer", happyWindow);
		});
		expect(container.textContent).toContain("Stripe");
		expect(container.textContent).not.toContain("Datadog");

		// Search by linked resume variant name
		await act(async () => {
			setReactInputValue(searchInput, "Design Systems", happyWindow);
		});
		expect(container.textContent).toContain("Datadog");
		expect(container.textContent).not.toContain("Stripe");

		// Clear search and click Stripe Company & Role trigger button to open detail drawer
		await act(async () => {
			setReactInputValue(searchInput, "", happyWindow);
		});
		const rows = Array.from(container.querySelectorAll("tbody tr"));
		const stripeRow = rows.find((tr) => tr.textContent?.includes("Stripe"));
		expect(stripeRow).toBeTruthy();
		const stripeTrigger = stripeRow?.querySelector<HTMLButtonElement>("button[aria-expanded]");
		expect(stripeTrigger).toBeTruthy();
		expect(stripeTrigger?.getAttribute("aria-expanded")).toBe("false");
		stripeTrigger?.focus();
		await act(async () => {
			stripeTrigger?.click();
		});
		expect(stripeTrigger?.getAttribute("aria-expanded")).toBe("true");

		const drawer = container.querySelector<HTMLElement>("aside[aria-labelledby]");
		expect(drawer).toBeTruthy();
		const titleId = drawer?.getAttribute("aria-labelledby");
		expect(titleId).toBeTruthy();
		expect(document.getElementById(titleId ?? "")?.textContent).toBe("Senior Frontend Engineer");
		expect(drawer?.textContent).toContain("Senior Frontend Engineer");
		expect(drawer?.textContent).toContain("92% Match");
		expect(drawer?.textContent).toContain("Stripe is looking for a Senior Frontend Engineer.");

		// Edit notes and save
		const notesTextarea = drawer?.querySelector("textarea") as HTMLTextAreaElement;
		expect(notesTextarea.value).toContain("verbal offer");
		await act(async () => {
			setReactInputValue(notesTextarea, "Equity band confirmed at $180k.", happyWindow);
		});
		const saveNotesBtn = findButtonByText(drawer as HTMLElement, "Save Notes");
		await act(async () => {
			saveNotesBtn.click();
		});
		await flushMicrotasks();

		expect(historyState.entries.find((e) => e.id === "entry-stripe")?.notes).toBe(
			"Equity band confirmed at $180k.",
		);

		// Change linked resume in drawer
		const linkedResumeSelect = drawer?.querySelector(
			'select[aria-label="Linked resume"]',
		) as HTMLSelectElement;
		await act(async () => {
			setReactSelectValue(linkedResumeSelect, "var-ds", happyWindow);
		});
		await flushMicrotasks();
		expect(historyState.entries.find((e) => e.id === "entry-stripe")?.resumeVariantId).toBe(
			"var-ds",
		);

		// Copy JD
		const copyBtn = findButtonByText(drawer as HTMLElement, "Copy JD");
		await act(async () => {
			copyBtn.click();
		});
		await flushMicrotasks();
		expect(copiedText).toBe("Stripe is looking for a Senior Frontend Engineer.");
	});

	it("validates required company/role and creates a manual job entry via Add Job modal", async () => {
		function Harness() {
			const [store, setStore] = useState<HistoryStore>(historyState);
			return (
				<HistoryView
					history={store}
					variants={sampleVariants}
					onHistoryChange={(next) => {
						historyState = next;
						setStore(next);
					}}
				/>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<Harness />);
		});
		await flushMicrotasks();

		const addJobBtn = findButtonByText(container, "Add Job");
		await act(async () => {
			addJobBtn.click();
		});

		const dialog = container.querySelector("dialog");
		expect(dialog).toBeTruthy();

		// Submit empty -> validation errors
		const saveModalBtn = findButtonByText(dialog as HTMLElement, "Save Job");
		await act(async () => {
			saveModalBtn.click();
		});
		expect(dialog?.textContent).toContain("Company is required.");
		expect(dialog?.textContent).toContain("Role is required.");

		// Fill form and submit
		const inputs = Array.from(dialog?.querySelectorAll("input") ?? []);
		const companyInput = inputs[0] as HTMLInputElement;
		const roleInput = inputs[1] as HTMLInputElement;
		const urlInput = inputs[2] as HTMLInputElement;
		const notesInput = dialog?.querySelector("textarea") as HTMLTextAreaElement;

		await act(async () => {
			setReactInputValue(companyInput, "Linear", happyWindow);
			setReactInputValue(roleInput, "Product Engineer", happyWindow);
			setReactInputValue(urlInput, "https://jobs.ashbyhq.com/linear/abc-12345678", happyWindow);
			setReactInputValue(notesInput, "Referred by Alex via email.", happyWindow);
		});

		await act(async () => {
			saveModalBtn.click();
		});
		await flushMicrotasks();

		expect(historyState.entries).toHaveLength(1);
		expect(historyState.entries[0]?.company).toBe("Linear");
		expect(historyState.entries[0]?.role).toBe("Product Engineer");
		expect(historyState.entries[0]?.atsPlatform).toBe("ashby");
		expect(historyState.entries[0]?.status).toBe("saved");
		expect(historyState.entries[0]?.notes).toBe("Referred by Alex via email.");
		expect(container.textContent).toContain("Linear");
		expect(container.textContent).toContain("Product Engineer");
	});

	it("manages SideDrawer focus on open/close/Escape, guards nested ConfirmDialog Escape, restores fallback focus on delete, and enables keyboard-focusable JD scrolling", async () => {
		const entries: ApplicationHistoryEntry[] = [
			ApplicationHistoryEntrySchema.parse({
				id: "entry-stripe",
				canonicalUrl: "https://boards.greenhouse.io/stripe/jobs/101",
				company: "Stripe",
				role: "Senior Frontend Engineer",
				atsPlatform: "greenhouse",
				resumeVariantId: "var-fe",
				status: "offer",
				matchScore: 92,
				notes: "Offer stage.",
				jobDescription: "Line 1\nLine 2\nLine 3\nDetailed archived job description.",
				createdAt: "2026-02-01T00:00:00.000Z",
				updatedAt: "2026-02-18T00:00:00.000Z",
			}),
			ApplicationHistoryEntrySchema.parse({
				id: "entry-datadog",
				canonicalUrl: "https://boards.greenhouse.io/datadog/jobs/202",
				company: "Datadog",
				role: "Senior UI Engineer",
				atsPlatform: "greenhouse",
				resumeVariantId: "var-ds",
				status: "saved",
				matchScore: 78,
				notes: "Bookmarked.",
				jobDescription: "Datadog JD content.",
				createdAt: "2026-02-02T00:00:00.000Z",
				updatedAt: "2026-02-08T00:00:00.000Z",
			}),
		];
		historyState = HistoryStoreSchema.parse({ entries });

		function Harness() {
			const [store, setStore] = useState<HistoryStore>(historyState);
			return (
				<HistoryView
					history={store}
					variants={sampleVariants}
					onHistoryChange={(next) => {
						historyState = next;
						setStore(next);
					}}
				/>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<Harness />);
		});
		await flushMicrotasks();

		// Semantic table: no <tr> carries tabIndex or aria-selected
		const bodyRows = Array.from(container.querySelectorAll("tbody tr"));
		expect(bodyRows.length).toBe(2);
		for (const tr of bodyRows) {
			expect(tr.getAttribute("tabindex")).toBeNull();
			expect(tr.getAttribute("aria-selected")).toBeNull();
		}

		// Actions column header is visually hidden with accessible name
		const headers = Array.from(container.querySelectorAll("thead th"));
		const actionsHeader = headers[headers.length - 1];
		expect(actionsHeader?.getAttribute("scope")).toBe("col");
		expect(actionsHeader?.querySelector("span.sr-only")?.textContent).toBe("Actions");

		// Open via Company & Role button -> moves focus into SideDrawer
		const stripeRow = bodyRows.find((tr) => tr.textContent?.includes("Stripe"));
		const stripeTrigger = stripeRow?.querySelector<HTMLButtonElement>("button[aria-expanded]");
		expect(stripeTrigger).toBeTruthy();
		stripeTrigger?.focus();
		expect(document.activeElement).toBe(stripeTrigger ?? null);

		await act(async () => {
			stripeTrigger?.click();
		});

		const drawer = container.querySelector<HTMLElement>("aside[aria-labelledby]");
		expect(drawer).toBeTruthy();
		expect(drawer?.contains(document.activeElement)).toBe(true);

		// Scrollable archived job description region is keyboard-focusable with region role and label
		const jdRegion = drawer?.querySelector<HTMLElement>(
			'[role="region"][aria-label="Archived job description"]',
		);
		expect(jdRegion).toBeTruthy();
		expect(jdRegion?.getAttribute("tabindex")).toBe("0");
		expect(jdRegion?.className).toContain("focus-visible:outline-2");
		jdRegion?.focus();
		expect(document.activeElement).toBe(jdRegion ?? null);

		// Press Escape -> closes SideDrawer and restores focus to Company & Role button
		await act(async () => {
			document.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
			);
		});
		expect(container.querySelector("aside")).toBeNull();
		expect(document.activeElement).toBe(stripeTrigger ?? null);

		// Open via View archived JD button -> moves focus into SideDrawer, Close button restores focus
		const viewJdBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="View archived JD for Stripe"]',
		);
		expect(viewJdBtn).toBeTruthy();
		viewJdBtn?.focus();
		await act(async () => {
			viewJdBtn?.click();
		});
		const reopenedDrawer = container.querySelector<HTMLElement>("aside[aria-labelledby]");
		expect(reopenedDrawer).toBeTruthy();
		expect(reopenedDrawer?.contains(document.activeElement)).toBe(true);

		const closeBtn = reopenedDrawer?.querySelector<HTMLButtonElement>(
			'button[aria-label="Close detail drawer"]',
		);
		expect(closeBtn).toBeTruthy();
		await act(async () => {
			closeBtn?.click();
		});
		expect(container.querySelector("aside")).toBeNull();
		expect(document.activeElement).toBe(viewJdBtn);

		// Open drawer for Stripe, then open ConfirmDialog to delete Stripe:
		// Escape while ConfirmDialog is open must NOT close SideDrawer
		stripeTrigger?.focus();
		await act(async () => {
			stripeTrigger?.click();
		});
		expect(container.querySelector("aside")).not.toBeNull();

		const deleteStripeBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Delete Stripe"]',
		);
		expect(deleteStripeBtn).toBeTruthy();
		deleteStripeBtn?.focus();
		await act(async () => {
			deleteStripeBtn?.click();
		});
		const confirmDialog = container.querySelector<HTMLDialogElement>("dialog");
		expect(confirmDialog).not.toBeNull();

		await act(async () => {
			document.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
			);
		});
		// SideDrawer remains open while ConfirmDialog is active
		expect(container.querySelector("aside")).not.toBeNull();

		// Confirm delete -> removes Stripe row, closes SideDrawer, moves focus to fallback filter input
		const confirmDeleteBtn = findButtonByText(confirmDialog as HTMLElement, "Delete");
		await act(async () => {
			confirmDeleteBtn.click();
		});
		await flushMicrotasks();

		expect(container.querySelector("aside")).toBeNull();
		expect(container.querySelector("dialog")).toBeNull();
		const filterInput = container.querySelector<HTMLInputElement>(
			'input[aria-label="Filter application history"]',
		);
		expect(document.activeElement).toBe(filterInput);
	});
});

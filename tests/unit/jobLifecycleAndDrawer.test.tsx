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
import {
	isSafeHttpUrl,
	mergeManualHistoryEntry,
} from "../../src/features/history/utils/historyDedup";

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
			expect(result.entry?.status).toBe(stage);
			expect(result.entry?.jobDescription).toBe("Newly extracted job description text.");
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
		expect(container.querySelector('[role="alert"]')).toBeNull();
		expect(container.textContent).not.toContain("Duplicate Application Detected");

		const savedBtn = findButtonByText(container, "Saved");
		expect(savedBtn.title).toBe("Update this saved job in Application History");

		await act(async () => {
			savedBtn.click();
		});
		await flushMicrotasks();

		expect(container.querySelector('[role="status"]')?.textContent).toContain(
			"Saved job updated in History.",
		);
		expect(container.querySelector('[role="alert"]')).toBeNull();
		expect(historyState.entries[0]?.status).toBe("saved");
	});

	it("renders DuplicateWarningBanner and shows tracked status instead of Saved on header button for submitted and interview entries", async () => {
		const cases = [
			{ status: "submitted", expectedLabel: "Submitted" },
			{ status: "interview", expectedLabel: "Interview" },
		] as const;

		for (const { status, expectedLabel } of cases) {
			historyState = HistoryStoreSchema.parse({
				entries: [
					ApplicationHistoryEntrySchema.parse({
						id: `entry-${status}`,
						canonicalUrl: activeTabUrl,
						rawUrl: activeTabUrl,
						company: "Stripe",
						role: "Senior Frontend Engineer",
						atsPlatform: "custom",
						resumeVariantId: "var-fe",
						status,
						createdAt: "2026-02-10T00:00:00.000Z",
						updatedAt: "2026-02-10T00:00:00.000Z",
					}),
				],
			});

			root = createRootFn(container);
			await act(async () => {
				root?.render(<SidePanelApp />);
			});
			await flushMicrotasks();

			const alertBanner = container.querySelector('[role="alert"]');
			expect(alertBanner).not.toBeNull();
			expect(alertBanner?.textContent).toContain("Duplicate Application Detected");
			expect(alertBanner?.textContent).toContain(`Already ${status} on 2026-02-10`);

			const statusBtn = findButtonByText(container, expectedLabel);
			expect(statusBtn.title).toBe("Update application details in Application History");
			expect(
				Array.from(container.querySelectorAll("button")).some(
					(btn) => btn.textContent?.trim() === "Saved",
				),
			).toBe(false);

			await act(async () => {
				statusBtn.click();
			});
			await flushMicrotasks();

			expect(container.querySelector('[role="status"]')?.textContent).toContain(
				"Application details updated in History.",
			);
			expect(historyState.entries[0]?.status).toBe(status);

			await act(async () => {
				root?.unmount();
			});
			root = null;
		}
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

	it("shows a danger alert toast on clipboard copy failure and resets jdCopied after 2000ms", async () => {
		const entries: ApplicationHistoryEntry[] = [
			ApplicationHistoryEntrySchema.parse({
				id: "entry-copy",
				canonicalUrl: "https://boards.greenhouse.io/stripe/jobs/101",
				company: "Stripe",
				role: "Staff Engineer",
				atsPlatform: "greenhouse",
				status: "saved",
				jobDescription: "Build financial infrastructure.",
				createdAt: "2026-02-01T00:00:00.000Z",
				updatedAt: "2026-02-18T00:00:00.000Z",
			}),
		];
		historyState = HistoryStoreSchema.parse({ entries });

		let shouldFailClipboard = true;
		Object.defineProperty(happyWindow.navigator, "clipboard", {
			configurable: true,
			value: {
				writeText: async (text: string) => {
					if (shouldFailClipboard) {
						throw new Error("Clipboard permission denied");
					}
					copiedText = text;
				},
			},
		});

		const scheduledTimers: Array<{ fn: () => void; ms: number }> = [];
		const originalSetTimeout = happyWindow.setTimeout.bind(happyWindow);
		const originalClearTimeout = happyWindow.clearTimeout.bind(happyWindow);
		let nextTimerId = 1000;
		happyWindow.setTimeout = ((fn: () => void, ms?: number) => {
			if (typeof fn === "function" && ms === 2000) {
				scheduledTimers.push({ fn, ms });
				nextTimerId += 1;
				return nextTimerId;
			}
			return originalSetTimeout(fn, ms);
		}) as unknown as typeof happyWindow.setTimeout;
		happyWindow.clearTimeout = ((id?: unknown) => {
			if (typeof id === "number" && id > 1000) return;
			originalClearTimeout(id as Parameters<typeof originalClearTimeout>[0]);
		}) as unknown as typeof happyWindow.clearTimeout;

		try {
			root = createRootFn(container);
			await act(async () => {
				root?.render(
					<HistoryView
						history={historyState}
						variants={sampleVariants}
						onHistoryChange={(next) => {
							historyState = next;
						}}
					/>,
				);
			});
			await flushMicrotasks();

			const trigger = container.querySelector<HTMLButtonElement>("tbody tr button[aria-expanded]");
			expect(trigger).toBeTruthy();
			await act(async () => {
				trigger?.click();
			});

			const drawer = container.querySelector<HTMLElement>("aside[aria-labelledby]") as HTMLElement;
			const copyBtn = findButtonByText(drawer, "Copy JD");

			// Clipboard failure renders role="alert" danger toast
			await act(async () => {
				copyBtn.click();
			});
			await flushMicrotasks();

			const alertToast = container.querySelector('[role="alert"]');
			expect(alertToast?.textContent).toContain("Could not copy job description.");
			expect(copyBtn.textContent).toContain("Copy JD");

			// Clipboard success sets "Copied" and resets after 2000ms timer fires
			shouldFailClipboard = false;
			await act(async () => {
				copyBtn.click();
			});
			await flushMicrotasks();

			expect(copiedText).toBe("Build financial infrastructure.");
			expect(copyBtn.textContent).toContain("Copied");
			expect(scheduledTimers).toHaveLength(1);

			await act(async () => {
				scheduledTimers[0]?.fn();
			});
			expect(copyBtn.textContent).toContain("Copy JD");
		} finally {
			happyWindow.setTimeout = originalSetTimeout;
			happyWindow.clearTimeout = originalClearTimeout;
		}
	});

	it("shows danger alert toasts without mutating state when localStore.setHistory fails", async () => {
		const entries: ApplicationHistoryEntry[] = [
			ApplicationHistoryEntrySchema.parse({
				id: "entry-fail",
				canonicalUrl: "https://boards.greenhouse.io/stripe/jobs/101",
				company: "Stripe",
				role: "Frontend Engineer",
				atsPlatform: "greenhouse",
				status: "saved",
				notes: "Initial note",
				createdAt: "2026-02-01T00:00:00.000Z",
				updatedAt: "2026-02-18T00:00:00.000Z",
			}),
		];
		historyState = HistoryStoreSchema.parse({ entries });

		let onChangeCalls = 0;
		localStore.setHistory = async () => {
			throw new Error("Quota exceeded");
		};

		function Harness() {
			const [store, setStore] = useState<HistoryStore>(historyState);
			return (
				<HistoryView
					history={store}
					variants={sampleVariants}
					onHistoryChange={(next) => {
						onChangeCalls += 1;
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

		// 1. Failing note save does not mutate state or show "Notes saved"
		const trigger = container.querySelector<HTMLButtonElement>("tbody tr button[aria-expanded]");
		expect(trigger).toBeTruthy();
		await act(async () => {
			trigger?.click();
		});
		const drawer = container.querySelector<HTMLElement>("aside[aria-labelledby]") as HTMLElement;
		const notesTextarea = drawer.querySelector("textarea") as HTMLTextAreaElement;
		await act(async () => {
			setReactInputValue(notesTextarea, "Edited note", happyWindow);
		});
		await act(async () => {
			findButtonByText(drawer, "Save Notes").click();
		});
		await flushMicrotasks();

		expect(onChangeCalls).toBe(0);
		expect(historyState.entries[0]?.notes).toBe("Initial note");
		expect(drawer.textContent).not.toContain("Notes saved");
		expect(container.querySelector('[role="alert"]')?.textContent).toContain(
			"Could not save changes to Application History.",
		);

		// 2. Failing delete keeps entry intact and emits danger toast
		const deleteBtn = container.querySelector(
			'button[aria-label="Delete Stripe"]',
		) as HTMLButtonElement;
		await act(async () => {
			deleteBtn.click();
		});
		const deleteDialog = container.querySelector("dialog") as HTMLElement;
		await act(async () => {
			findButtonByText(deleteDialog, "Delete").click();
		});
		await flushMicrotasks();

		expect(onChangeCalls).toBe(0);
		expect(historyState.entries).toHaveLength(1);
		expect(container.querySelector('[role="alert"]')?.textContent).toContain(
			"Could not delete application entry.",
		);

		// 3. Failing manual job creation keeps modal open and emits danger toast
		await act(async () => {
			findButtonByText(container, "Add Job").click();
		});
		const addDialog = container.querySelector("dialog") as HTMLElement;
		const inputs = Array.from(addDialog.querySelectorAll("input"));
		await act(async () => {
			setReactInputValue(inputs[0] as HTMLInputElement, "Vercel", happyWindow);
			setReactInputValue(inputs[1] as HTMLInputElement, "Staff Engineer", happyWindow);
		});
		await act(async () => {
			findButtonByText(addDialog, "Save Job").click();
		});
		await flushMicrotasks();

		expect(onChangeCalls).toBe(0);
		expect(historyState.entries).toHaveLength(1);
		expect(container.querySelector("dialog")).toBeTruthy();
		expect(container.querySelector('[role="alert"]')?.textContent).toContain(
			"Could not add job to Application History.",
		);
	});

	it("protects unsaved drawer notes on row switch, JD click, and close, but allows direct delete of selected entry", async () => {
		const entries: ApplicationHistoryEntry[] = [
			ApplicationHistoryEntrySchema.parse({
				id: "entry-a",
				canonicalUrl: "https://boards.greenhouse.io/stripe/jobs/101",
				company: "Stripe",
				role: "Frontend Engineer",
				atsPlatform: "greenhouse",
				status: "saved",
				notes: "Original Stripe note",
				jobDescription: "Stripe JD",
				createdAt: "2026-02-01T00:00:00.000Z",
				updatedAt: "2026-02-18T00:00:00.000Z",
			}),
			ApplicationHistoryEntrySchema.parse({
				id: "entry-b",
				canonicalUrl: "https://boards.greenhouse.io/datadog/jobs/202",
				company: "Datadog",
				role: "UI Engineer",
				atsPlatform: "greenhouse",
				status: "interview",
				notes: "Original Datadog note",
				jobDescription: "Datadog JD",
				createdAt: "2026-02-02T00:00:00.000Z",
				updatedAt: "2026-02-19T00:00:00.000Z",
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

		const getRowTrigger = (name: string) => {
			const row = Array.from(container.querySelectorAll("tbody tr")).find((tr) =>
				tr.textContent?.includes(name),
			) as HTMLElement;
			return row.querySelector<HTMLButtonElement>("button[aria-expanded]") as HTMLButtonElement;
		};

		// Select Stripe and edit notes without saving
		await act(async () => {
			getRowTrigger("Stripe").click();
		});
		const drawer = container.querySelector<HTMLElement>("aside[aria-labelledby]") as HTMLElement;
		const notesTextarea = drawer.querySelector("textarea") as HTMLTextAreaElement;
		await act(async () => {
			setReactInputValue(notesTextarea, "Unsaved Stripe draft", happyWindow);
		});
		expect(drawer.textContent).toContain("Unsaved changes");

		// Attempt to switch to Datadog via row trigger click -> confirmation dialog appears
		await act(async () => {
			getRowTrigger("Datadog").click();
		});
		let confirmDialog = container.querySelector("dialog") as HTMLElement;
		expect(confirmDialog).toBeTruthy();
		expect(confirmDialog.textContent).toContain("Discard Unsaved Notes?");

		// Keep editing preserves Stripe and draft notes
		await act(async () => {
			findButtonByText(confirmDialog, "Keep Editing").click();
		});
		expect(container.querySelector("dialog")).toBeNull();
		expect(drawer.textContent).toContain("Stripe");
		expect((drawer.querySelector("textarea") as HTMLTextAreaElement).value).toBe(
			"Unsaved Stripe draft",
		);

		// Attempt to switch via Datadog's JD button -> confirm Discard switches to Datadog
		const datadogJdBtn = container.querySelector(
			'button[aria-label="View archived JD for Datadog"]',
		) as HTMLButtonElement;
		await act(async () => {
			datadogJdBtn.click();
		});
		confirmDialog = container.querySelector("dialog") as HTMLElement;
		expect(confirmDialog.textContent).toContain("Discard Unsaved Notes?");
		await act(async () => {
			findButtonByText(confirmDialog, "Discard").click();
		});
		expect(drawer.textContent).toContain("Datadog");
		expect((drawer.querySelector("textarea") as HTMLTextAreaElement).value).toBe(
			"Original Datadog note",
		);

		// Edit Datadog notes and attempt to close drawer -> cancel keeps drawer open
		await act(async () => {
			setReactInputValue(
				drawer.querySelector("textarea") as HTMLTextAreaElement,
				"Unsaved Datadog draft",
				happyWindow,
			);
		});
		const closeBtn = drawer.querySelector(
			'button[aria-label="Close detail drawer"]',
		) as HTMLButtonElement;
		await act(async () => {
			closeBtn.click();
		});
		confirmDialog = container.querySelector("dialog") as HTMLElement;
		expect(confirmDialog.textContent).toContain("Discard Unsaved Notes?");
		await act(async () => {
			findButtonByText(confirmDialog, "Keep Editing").click();
		});
		expect(container.querySelector("aside[aria-labelledby]")).toBeTruthy();

		// Deleting the currently selected entry with unsaved notes closes drawer directly without unsaved-notes prompt
		const deleteDatadogBtn = container.querySelector(
			'button[aria-label="Delete Datadog"]',
		) as HTMLButtonElement;
		await act(async () => {
			deleteDatadogBtn.click();
		});
		const deleteDialog = container.querySelector("dialog") as HTMLElement;
		expect(deleteDialog.textContent).toContain("Delete Application History Entry");
		await act(async () => {
			findButtonByText(deleteDialog, "Delete").click();
		});
		await flushMicrotasks();

		expect(container.querySelector("aside[aria-labelledby]")).toBeNull();
		expect(container.querySelector("dialog")).toBeNull();
		expect(historyState.entries.map((e) => e.id)).toEqual(["entry-a"]);
	});

	it("validates manual URLs, guards unsafe legacy links, supports Enter-key form submit, filter recovery, and Match column sorting", async () => {
		expect(isSafeHttpUrl("https://boards.greenhouse.io/stripe/jobs/1")).toBe(true);
		expect(isSafeHttpUrl("http://example.com/jobs/1")).toBe(true);
		expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
		expect(isSafeHttpUrl("ftp://files.example.com/job")).toBe(false);
		expect(isSafeHttpUrl("not a url")).toBe(false);
		expect(isSafeHttpUrl("   ")).toBe(false);

		const entries: ApplicationHistoryEntry[] = [
			ApplicationHistoryEntrySchema.parse({
				id: "entry-unsafe",
				canonicalUrl: "javascript:alert(1)",
				company: "LegacyCorp",
				role: "Legacy Engineer",
				atsPlatform: "custom",
				status: "saved",
				matchScore: null,
				createdAt: "2026-02-01T00:00:00.000Z",
				updatedAt: "2026-02-10T00:00:00.000Z",
			}),
			ApplicationHistoryEntrySchema.parse({
				id: "entry-mid",
				canonicalUrl: "https://boards.greenhouse.io/mid/jobs/1",
				company: "MidScoreCo",
				role: "UI Engineer",
				atsPlatform: "greenhouse",
				status: "interview",
				matchScore: 74,
				createdAt: "2026-02-02T00:00:00.000Z",
				updatedAt: "2026-02-12T00:00:00.000Z",
			}),
			ApplicationHistoryEntrySchema.parse({
				id: "entry-high",
				canonicalUrl: "https://boards.greenhouse.io/high/jobs/2",
				company: "HighScoreCo",
				role: "Staff Engineer",
				atsPlatform: "greenhouse",
				status: "offer",
				matchScore: 95,
				createdAt: "2026-02-03T00:00:00.000Z",
				updatedAt: "2026-02-15T00:00:00.000Z",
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

		// Legacy unsafe URL has no <a> link in table or drawer, but displays plain text in drawer
		expect(container.querySelector('a[href="javascript:alert(1)"]')).toBeNull();
		const legacyRow = Array.from(container.querySelectorAll("tbody tr")).find((tr) =>
			tr.textContent?.includes("LegacyCorp"),
		) as HTMLElement;
		const legacyTrigger = legacyRow.querySelector<HTMLButtonElement>(
			"button[aria-expanded]",
		) as HTMLButtonElement;
		await act(async () => {
			legacyTrigger.click();
		});
		const drawer = container.querySelector<HTMLElement>("aside[aria-labelledby]") as HTMLElement;
		expect(drawer.textContent).toContain("javascript:alert(1)");
		expect(drawer.querySelector("a")).toBeNull();

		// Match column sorting (ascending: unscored null first, then 74, then 95; descending: 95, 74, null)
		const matchHeaderBtn = findButtonByText(
			container.querySelector("thead") as HTMLElement,
			"Match",
		);
		await act(async () => {
			matchHeaderBtn.click();
		});
		const ascOrder = Array.from(container.querySelectorAll("tbody tr")).map((tr) =>
			tr.textContent?.includes("LegacyCorp")
				? "LegacyCorp"
				: tr.textContent?.includes("MidScoreCo")
					? "MidScoreCo"
					: "HighScoreCo",
		);
		expect(ascOrder).toEqual(["LegacyCorp", "MidScoreCo", "HighScoreCo"]);

		await act(async () => {
			matchHeaderBtn.click();
		});
		const descOrder = Array.from(container.querySelectorAll("tbody tr")).map((tr) =>
			tr.textContent?.includes("LegacyCorp")
				? "LegacyCorp"
				: tr.textContent?.includes("MidScoreCo")
					? "MidScoreCo"
					: "HighScoreCo",
		);
		expect(descOrder).toEqual(["HighScoreCo", "MidScoreCo", "LegacyCorp"]);

		// Filtered empty state shows "Clear filters" action and recovers rows
		const searchInput = container.querySelector(
			'input[aria-label="Filter application history"]',
		) as HTMLInputElement;
		const statusSelect = container.querySelector(
			'select[aria-label="Filter by status"]',
		) as HTMLSelectElement;
		await act(async () => {
			setReactInputValue(searchInput, "nonexistent-company", happyWindow);
			setReactSelectValue(statusSelect, "rejected", happyWindow);
		});
		expect(container.textContent).toContain("No matching applications");
		const clearFiltersBtn = findButtonByText(container, "Clear filters");
		await act(async () => {
			clearFiltersBtn.click();
		});
		expect(searchInput.value).toBe("");
		expect(statusSelect.value).toBe("all");
		expect(container.querySelectorAll("tbody tr")).toHaveLength(3);

		// Add Job rejects invalid / non-HTTP URLs and submits cleanly via form submit
		await act(async () => {
			findButtonByText(container, "Add Job").click();
		});
		const dialog = container.querySelector("dialog") as HTMLElement;
		const form = dialog.querySelector("form#add-job-form") as HTMLFormElement;
		expect(form).toBeTruthy();

		const inputs = Array.from(form.querySelectorAll("input"));
		const companyInput = inputs[0] as HTMLInputElement;
		const roleInput = inputs[1] as HTMLInputElement;
		const urlInput = inputs[2] as HTMLInputElement;

		await act(async () => {
			setReactInputValue(companyInput, "Figma", happyWindow);
			setReactInputValue(roleInput, "Design Engineer", happyWindow);
			setReactInputValue(urlInput, "javascript:alert(1)", happyWindow);
		});
		await act(async () => {
			form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
		});
		expect(dialog.textContent).toContain("Enter a valid http:// or https:// URL.");
		expect(historyState.entries).toHaveLength(3);

		// Fixing URL to https:// and submitting form creates the entry
		await act(async () => {
			setReactInputValue(urlInput, "https://boards.greenhouse.io/figma/jobs/999", happyWindow);
		});
		await act(async () => {
			form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
		});
		await flushMicrotasks();

		expect(historyState.entries).toHaveLength(4);
		expect(historyState.entries[0]?.company).toBe("Figma");
		expect(historyState.entries[0]?.canonicalUrl).toBe(
			"https://boards.greenhouse.io/figma/jobs/999",
		);
	});

	it("disables Save Notes when unchanged, skips redundant storage writes, honors Discard Unsaved Notes on mobile backdrop click, and isolates Notes and Add Job keystrokes from DataTable", async () => {
		const entries: ApplicationHistoryEntry[] = [
			ApplicationHistoryEntrySchema.parse({
				id: "entry-stripe",
				canonicalUrl: "https://boards.greenhouse.io/stripe/jobs/101",
				company: "Stripe",
				role: "Senior Frontend Engineer",
				atsPlatform: "greenhouse",
				status: "offer",
				matchScore: 92,
				notes: "Initial offer note.",
				jobDescription: "Stripe JD.",
				createdAt: "2026-02-01T00:00:00.000Z",
				updatedAt: "2026-02-18T00:00:00.000Z",
			}),
			ApplicationHistoryEntrySchema.parse({
				id: "entry-linear",
				canonicalUrl: "https://jobs.ashbyhq.com/linear/123",
				company: "Linear",
				role: "Frontend Engineer",
				atsPlatform: "ashby",
				status: "submitted",
				matchScore: 88,
				notes: "",
				jobDescription: "Linear JD.",
				createdAt: "2026-02-02T00:00:00.000Z",
				updatedAt: "2026-02-17T00:00:00.000Z",
			}),
		];
		historyState = HistoryStoreSchema.parse({ entries });

		let setHistoryCalls = 0;
		const originalSetHistory = localStore.setHistory;
		localStore.setHistory = async (next: HistoryStore) => {
			setHistoryCalls += 1;
			await originalSetHistory.call(localStore, next);
		};

		let tableSortCalls = 0;
		const originalArraySort = Array.prototype.sort;
		Array.prototype.sort = function <T>(this: T[], compareFn?: (a: T, b: T) => number) {
			if (
				this.length === 2 &&
				this.every(
					(item) =>
						typeof item === "object" &&
						item !== null &&
						"canonicalUrl" in item &&
						"roleFingerprint" in item,
				)
			) {
				tableSortCalls += 1;
			}
			return originalArraySort.call(this, compareFn);
		};

		try {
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

			// Open Stripe detail drawer
			const stripeBtn = Array.from(
				container.querySelectorAll("tbody tr button[aria-expanded]"),
			).find((btn) => btn.textContent?.includes("Stripe")) as HTMLButtonElement;
			await act(async () => {
				stripeBtn.click();
			});

			const drawer = container.querySelector("aside[aria-labelledby]") as HTMLElement;
			expect(drawer).toBeTruthy();

			// Save Notes is disabled when notes match persisted value and clicking does not write
			const saveNotesBtn = findButtonByText(drawer, "Save Notes");
			expect(saveNotesBtn.disabled).toBe(true);
			await act(async () => {
				saveNotesBtn.click();
			});
			expect(setHistoryCalls).toBe(0);

			// Spy on table mutations / sorts while typing into Notes
			const tbody = container.querySelector("tbody") as HTMLElement;
			const firstRowBefore = tbody.querySelector("tr");
			tableSortCalls = 0;

			const notesTextarea = drawer.querySelector("textarea") as HTMLTextAreaElement;
			await act(async () => {
				setReactInputValue(notesTextarea, "Initial offer note. Negotiating equity.", happyWindow);
			});
			await act(async () => {
				setReactInputValue(
					notesTextarea,
					"Initial offer note. Negotiating equity and sign-on.",
					happyWindow,
				);
			});

			// Zero DataTable sorts and zero row DOM replacements during Notes typing
			expect(tableSortCalls).toBe(0);
			expect(tbody.querySelector("tr")).toBe(firstRowBefore);
			expect(saveNotesBtn.disabled).toBe(false);
			expect(drawer.textContent).toContain("Unsaved changes");

			// Attempting to close drawer while notes are unsaved opens Discard Unsaved Notes dialog
			const closeBtn = drawer.querySelector<HTMLButtonElement>(
				'button[aria-label="Close detail drawer"]',
			);
			expect(closeBtn).not.toBeNull();
			await act(async () => {
				closeBtn?.click();
			});
			const discardDialog = container.querySelector("dialog") as HTMLElement;
			expect(discardDialog).not.toBeNull();
			expect(discardDialog.textContent).toContain("Discard Unsaved Notes?");

			// Keep Editing leaves drawer open with unsaved draft intact
			await act(async () => {
				findButtonByText(discardDialog, "Keep Editing").click();
			});
			expect(container.querySelector("dialog")).toBeNull();
			expect(notesTextarea.value).toBe("Initial offer note. Negotiating equity and sign-on.");

			// Saving notes writes once, displays "Notes saved", and disables Save Notes again
			await act(async () => {
				saveNotesBtn.click();
			});
			await flushMicrotasks();
			expect(setHistoryCalls).toBe(1);
			expect(drawer.textContent).toContain("Notes saved");
			expect(saveNotesBtn.disabled).toBe(true);

			// Open Add Job modal and type across inputs -> zero DataTable sorts
			await act(async () => {
				findButtonByText(container, "Add Job").click();
			});
			const addDialog = container.querySelector("dialog") as HTMLElement;
			const inputs = Array.from(addDialog.querySelectorAll("input"));
			const addNotes = addDialog.querySelector("textarea") as HTMLTextAreaElement;

			tableSortCalls = 0;
			await act(async () => {
				setReactInputValue(inputs[0] as HTMLInputElement, "Vercel", happyWindow);
				setReactInputValue(inputs[1] as HTMLInputElement, "Staff Engineer", happyWindow);
				setReactInputValue(
					inputs[2] as HTMLInputElement,
					"https://boards.greenhouse.io/vercel/jobs/777",
					happyWindow,
				);
				setReactInputValue(addNotes, "Great team chat.", happyWindow);
			});
			expect(tableSortCalls).toBe(0);
		} finally {
			localStore.setHistory = originalSetHistory;
			Array.prototype.sort = originalArraySort;
		}
	});

	it("shows Saving... busy state, guards duplicate note saves, recovers on failure, and applies focus-visible rings on Open and Archived Job Description", async () => {
		const entries: ApplicationHistoryEntry[] = [
			ApplicationHistoryEntrySchema.parse({
				id: "entry-stripe",
				canonicalUrl: "https://boards.greenhouse.io/stripe/jobs/101",
				company: "Stripe",
				role: "Senior Frontend Engineer",
				atsPlatform: "greenhouse",
				status: "interview",
				notes: "Initial notes.",
				jobDescription: "Build resilient checkout experiences.",
				createdAt: "2026-02-01T00:00:00.000Z",
				updatedAt: "2026-02-18T00:00:00.000Z",
			}),
		];
		historyState = HistoryStoreSchema.parse({ entries });

		let setHistoryCalls = 0;
		let pendingSave: {
			resolve: () => void;
			reject: (err: Error) => void;
			next: HistoryStore;
		} | null = null;
		localStore.setHistory = (next: HistoryStore) => {
			setHistoryCalls += 1;
			return new Promise<void>((resolve, reject) => {
				pendingSave = {
					resolve: () => {
						historyState = structuredClone(next);
						resolve();
					},
					reject,
					next,
				};
			});
		};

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

		const stripeBtn = container.querySelector<HTMLButtonElement>(
			"tbody tr button[aria-expanded]",
		) as HTMLButtonElement;
		await act(async () => {
			stripeBtn.click();
		});

		const drawer = container.querySelector<HTMLElement>("aside[aria-labelledby]") as HTMLElement;
		expect(drawer).toBeTruthy();

		// Focus-visible rings on Open external link and Archived Job Description toggle
		const openLink = drawer.querySelector<HTMLAnchorElement>(
			'a[href="https://boards.greenhouse.io/stripe/jobs/101"]',
		);
		expect(openLink).not.toBeNull();
		expect(openLink?.className).toContain("focus-visible:outline-2");
		expect(openLink?.className).toContain("focus-visible:outline-offset-2");
		expect(openLink?.className).toContain("focus-visible:outline-[var(--color-focus-ring)]");

		const jdToggle = findButtonByText(drawer, "Archived Job Description");
		expect(jdToggle.className).toContain("focus-visible:outline-2");
		expect(jdToggle.className).toContain("focus-visible:outline-offset-2");
		expect(jdToggle.className).toContain("focus-visible:outline-[var(--color-focus-ring)]");

		// Edit notes and click Save Notes twice while persistence is in flight
		const notesTextarea = drawer.querySelector("textarea") as HTMLTextAreaElement;
		await act(async () => {
			setReactInputValue(notesTextarea, "Updated interview prep notes.", happyWindow);
		});

		const saveNotesBtn = findButtonByText(drawer, "Save Notes");
		await act(async () => {
			saveNotesBtn.click();
		});
		await act(async () => {
			saveNotesBtn.click();
		});

		expect(setHistoryCalls).toBe(1);
		expect(saveNotesBtn.disabled).toBe(true);
		expect(saveNotesBtn.getAttribute("aria-busy")).toBe("true");
		expect(saveNotesBtn.textContent?.trim()).toBe("Saving...");

		// Failure clears busy state so user can retry without losing draft text
		await act(async () => {
			pendingSave?.reject(new Error("Write failed"));
		});
		await flushMicrotasks();

		expect(saveNotesBtn.disabled).toBe(false);
		expect(saveNotesBtn.getAttribute("aria-busy")).toBeNull();
		expect(saveNotesBtn.textContent?.trim()).toBe("Save Notes");
		expect(notesTextarea.value).toBe("Updated interview prep notes.");

		// Retry succeeds
		await act(async () => {
			saveNotesBtn.click();
		});
		expect(setHistoryCalls).toBe(2);
		expect(saveNotesBtn.textContent?.trim()).toBe("Saving...");

		await act(async () => {
			pendingSave?.resolve();
		});
		await flushMicrotasks();

		expect(saveNotesBtn.disabled).toBe(true);
		expect(saveNotesBtn.getAttribute("aria-busy")).toBeNull();
		expect(saveNotesBtn.textContent?.trim()).toBe("Save Notes");
		expect(drawer.textContent).toContain("Notes saved");
		expect(historyState.entries[0]?.notes).toBe("Updated interview prep notes.");
	});

	it("serializes concurrent status, linked resume, and notes writes and recovers after a failed queued write", async () => {
		const entries: ApplicationHistoryEntry[] = [
			ApplicationHistoryEntrySchema.parse({
				id: "entry-concurrent",
				canonicalUrl: "https://boards.greenhouse.io/stripe/jobs/101",
				company: "Stripe",
				role: "Senior Frontend Engineer",
				atsPlatform: "greenhouse",
				resumeVariantId: "var-fe",
				status: "saved",
				notes: "Initial note.",
				createdAt: "2026-02-01T00:00:00.000Z",
				updatedAt: "2026-02-18T00:00:00.000Z",
			}),
		];
		historyState = HistoryStoreSchema.parse({ entries });

		const deferredWrites: Array<{
			next: HistoryStore;
			resolve: () => void;
			reject: (err: Error) => void;
		}> = [];
		localStore.setHistory = (next: HistoryStore) =>
			new Promise<void>((resolve, reject) => {
				deferredWrites.push({
					next: structuredClone(next),
					resolve: () => {
						historyState = structuredClone(next);
						resolve();
					},
					reject,
				});
			});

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

		const stripeBtn = container.querySelector<HTMLButtonElement>(
			"tbody tr button[aria-expanded]",
		) as HTMLButtonElement;
		await act(async () => {
			stripeBtn.click();
		});

		const drawer = container.querySelector<HTMLElement>("aside[aria-labelledby]") as HTMLElement;
		const statusSelect = drawer.querySelector<HTMLSelectElement>(
			'select[aria-label="Detail status"]',
		) as HTMLSelectElement;
		const resumeSelect = drawer.querySelector<HTMLSelectElement>(
			'select[aria-label="Linked resume"]',
		) as HTMLSelectElement;
		const notesTextarea = drawer.querySelector("textarea") as HTMLTextAreaElement;

		await act(async () => {
			setReactInputValue(notesTextarea, "Combined queued note.", happyWindow);
		});
		const saveNotesBtn = findButtonByText(drawer, "Save Notes");

		// Trigger 3 overlapping mutations before the first write finishes
		await act(async () => {
			setReactSelectValue(statusSelect, "interview", happyWindow);
			setReactSelectValue(resumeSelect, "var-ds", happyWindow);
			saveNotesBtn.click();
		});

		// Strictly serialized: only the first write is in flight initially
		expect(deferredWrites).toHaveLength(1);
		expect(deferredWrites[0]?.next.entries[0]?.status).toBe("interview");

		await act(async () => {
			deferredWrites[0]?.resolve();
		});
		await flushMicrotasks();

		expect(deferredWrites).toHaveLength(2);
		expect(deferredWrites[1]?.next.entries[0]?.status).toBe("interview");
		expect(deferredWrites[1]?.next.entries[0]?.resumeVariantId).toBe("var-ds");

		await act(async () => {
			deferredWrites[1]?.resolve();
		});
		await flushMicrotasks();

		expect(deferredWrites).toHaveLength(3);
		expect(deferredWrites[2]?.next.entries[0]?.status).toBe("interview");
		expect(deferredWrites[2]?.next.entries[0]?.resumeVariantId).toBe("var-ds");
		expect(deferredWrites[2]?.next.entries[0]?.notes).toBe("Combined queued note.");

		await act(async () => {
			deferredWrites[2]?.resolve();
		});
		await flushMicrotasks();

		expect(historyState.entries[0]?.status).toBe("interview");
		expect(historyState.entries[0]?.resumeVariantId).toBe("var-ds");
		expect(historyState.entries[0]?.notes).toBe("Combined queued note.");

		// Queue a failing write followed by a succeeding write -> second still executes against last committed store
		await act(async () => {
			setReactSelectValue(statusSelect, "rejected", happyWindow);
			setReactSelectValue(statusSelect, "offer", happyWindow);
		});

		expect(deferredWrites).toHaveLength(4);
		await act(async () => {
			deferredWrites[3]?.reject(new Error("Transient storage error"));
		});
		await flushMicrotasks();

		expect(deferredWrites).toHaveLength(5);
		expect(deferredWrites[4]?.next.entries[0]?.status).toBe("offer");
		expect(deferredWrites[4]?.next.entries[0]?.resumeVariantId).toBe("var-ds");
		expect(deferredWrites[4]?.next.entries[0]?.notes).toBe("Combined queued note.");

		await act(async () => {
			deferredWrites[4]?.resolve();
		});
		await flushMicrotasks();

		expect(historyState.entries[0]?.status).toBe("offer");
		expect(historyState.entries[0]?.resumeVariantId).toBe("var-ds");
		expect(historyState.entries[0]?.notes).toBe("Combined queued note.");
	});

	it("detects exact URL/jobKey duplicates in AddJobModal and merges in place while preserving JD, matchScore, and existing notes", async () => {
		const existing = ApplicationHistoryEntrySchema.parse({
			id: "entry-stripe-exact",
			canonicalUrl: "https://boards.greenhouse.io/stripe/jobs/5920412",
			rawUrl: "https://boards.greenhouse.io/stripe/jobs/5920412",
			jobKey: "greenhouse:stripe:5920412",
			roleFingerprint: "stripe::senior frontend engineer",
			company: "Stripe",
			role: "Senior Frontend Engineer",
			atsPlatform: "greenhouse",
			resumeVariantId: "var-fe",
			status: "submitted",
			matchScore: 88,
			notes: "Applied via referral link.",
			jobDescription: "Archived Stripe JD text.",
			createdAt: "2026-12-18T10:00:00.000Z",
			updatedAt: "2026-12-18T10:00:00.000Z",
		});
		historyState = HistoryStoreSchema.parse({ entries: [existing] });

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

		await act(async () => {
			findButtonByText(container, "Add Job").click();
		});

		const dialog = container.querySelector<HTMLDialogElement>("dialog") as HTMLDialogElement;
		expect(dialog).toBeTruthy();

		const inputs = Array.from(dialog.querySelectorAll<HTMLInputElement>("input"));
		const companyInput = inputs[0] as HTMLInputElement;
		const roleInput = inputs[1] as HTMLInputElement;
		const urlInput = inputs[2] as HTMLInputElement;
		const selects = Array.from(dialog.querySelectorAll<HTMLSelectElement>("select"));
		const statusSelect = selects[1] as HTMLSelectElement;
		const notesTextarea = dialog.querySelector("textarea") as HTMLTextAreaElement;

		await act(async () => {
			setReactInputValue(companyInput, "Stripe", happyWindow);
			setReactInputValue(roleInput, "Senior Frontend Engineer", happyWindow);
			setReactInputValue(
				urlInput,
				"https://boards.greenhouse.io/stripe/jobs/5920412?utm_source=linkedin",
				happyWindow,
			);
			setReactSelectValue(statusSelect, "interview", happyWindow);
			setReactInputValue(
				notesTextarea,
				"Recruiter reached out for technical screen next Tuesday.",
				happyWindow,
			);
		});

		const alertBanner = dialog.querySelector('[role="alert"]');
		expect(alertBanner).not.toBeNull();
		expect(alertBanner?.textContent).toContain("Duplicate Application Detected");
		expect(alertBanner?.textContent).toContain("Already submitted on 2026-12-18");
		expect(alertBanner?.textContent).toContain("Stripe (Senior Frontend Engineer)");

		const submitBtn = dialog.querySelector<HTMLButtonElement>(
			'button[type="submit"][form="add-job-form"]',
		) as HTMLButtonElement;
		expect(submitBtn.textContent?.trim()).toBe("Merge & Update");

		await act(async () => {
			submitBtn.click();
		});
		await flushMicrotasks();

		expect(container.querySelector("dialog")).toBeNull();
		expect(historyState.entries).toHaveLength(1);
		const merged = historyState.entries[0];
		expect(merged?.id).toBe("entry-stripe-exact");
		expect(merged?.createdAt).toBe("2026-12-18T10:00:00.000Z");
		expect(merged?.updatedAt).not.toBe("2026-12-18T10:00:00.000Z");
		expect(merged?.status).toBe("interview");
		expect(merged?.matchScore).toBe(88);
		expect(merged?.jobDescription).toBe("Archived Stripe JD text.");
		expect(merged?.resumeVariantId).toBe("var-fe");
		expect(merged?.notes).toBe(
			"Applied via referral link.\nRecruiter reached out for technical screen next Tuesday.",
		);
		expect(container.querySelector('[role="status"]')?.textContent).toContain(
			"Existing application updated in Application History.",
		);
	});

	it("handles soft company/role duplicates in AddJobModal with Merge & Update and Save as Separate Job", async () => {
		const existing = ApplicationHistoryEntrySchema.parse({
			id: "entry-linear-soft",
			canonicalUrl: "https://jobs.ashbyhq.com/linear/req-100",
			rawUrl: "https://jobs.ashbyhq.com/linear/req-100",
			jobKey: "ashby:linear:req-100",
			roleFingerprint: "linear::staff product engineer",
			company: "Linear",
			role: "Staff Product Engineer",
			atsPlatform: "ashby",
			resumeVariantId: "var-fe",
			status: "submitted",
			matchScore: 91,
			notes: "Initial submission.",
			jobDescription: "Linear JD.",
			createdAt: "2026-12-16T09:00:00.000Z",
			updatedAt: "2026-12-16T09:00:00.000Z",
		});
		historyState = HistoryStoreSchema.parse({ entries: [existing] });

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

		// 1. Save as Separate Job for a different requisition URL
		await act(async () => {
			findButtonByText(container, "Add Job").click();
		});
		let dialog = container.querySelector<HTMLDialogElement>("dialog") as HTMLDialogElement;
		let inputs = Array.from(dialog.querySelectorAll<HTMLInputElement>("input"));
		await act(async () => {
			setReactInputValue(inputs[0] as HTMLInputElement, "Linear", happyWindow);
			setReactInputValue(inputs[1] as HTMLInputElement, "Staff Product Engineer", happyWindow);
			setReactInputValue(
				inputs[2] as HTMLInputElement,
				"https://jobs.ashbyhq.com/linear/req-200",
				happyWindow,
			);
		});

		const alertBanner = dialog.querySelector('[role="alert"]');
		expect(alertBanner?.textContent).toContain("Possible Duplicate Application");
		expect(alertBanner?.textContent).toContain("Matched by company & role.");
		expect(findButtonByText(alertBanner as HTMLElement, "Open Existing")).toBeTruthy();
		expect(findButtonByText(alertBanner as HTMLElement, "Merge & Update")).toBeTruthy();

		const submitBtn = dialog.querySelector<HTMLButtonElement>(
			'button[type="submit"][form="add-job-form"]',
		) as HTMLButtonElement;
		expect(submitBtn.textContent?.trim()).toBe("Save as Separate Job");

		await act(async () => {
			submitBtn.click();
		});
		await flushMicrotasks();

		expect(historyState.entries).toHaveLength(2);
		expect(container.querySelector('[role="status"]')?.textContent).toContain(
			"Job added to Application History.",
		);

		// 2. Soft match -> click inline Merge & Update button
		await act(async () => {
			findButtonByText(container, "Add Job").click();
		});
		dialog = container.querySelector<HTMLDialogElement>("dialog") as HTMLDialogElement;
		inputs = Array.from(dialog.querySelectorAll<HTMLInputElement>("input"));
		const notesTextarea = dialog.querySelector("textarea") as HTMLTextAreaElement;
		await act(async () => {
			setReactInputValue(inputs[0] as HTMLInputElement, "Linear", happyWindow);
			setReactInputValue(inputs[1] as HTMLInputElement, "Staff Product Engineer", happyWindow);
			setReactInputValue(notesTextarea, "Followed up with hiring manager.", happyWindow);
		});

		const mergeBtn = findButtonByText(
			dialog.querySelector('[role="alert"]') as HTMLElement,
			"Merge & Update",
		);
		await act(async () => {
			mergeBtn.click();
		});
		await flushMicrotasks();

		expect(historyState.entries).toHaveLength(2);
		expect(
			historyState.entries.some((entry) =>
				entry.notes.includes("Followed up with hiring manager."),
			),
		).toBe(true);
		expect(container.querySelector('[role="status"]')?.textContent).toContain(
			"Existing application updated in Application History.",
		);
	});

	it("surfaces saved status duplicates in AddJobModal and opens the matched entry in HistoryDetailDrawer via Open Existing", async () => {
		const savedEntry = ApplicationHistoryEntrySchema.parse({
			id: "entry-saved-vercel",
			canonicalUrl: "https://boards.greenhouse.io/vercel/jobs/8812",
			rawUrl: "https://boards.greenhouse.io/vercel/jobs/8812",
			jobKey: "greenhouse:vercel:8812",
			roleFingerprint: "vercel::senior design engineer",
			company: "Vercel",
			role: "Senior Design Engineer",
			atsPlatform: "greenhouse",
			resumeVariantId: null,
			status: "saved",
			matchScore: 85,
			notes: "Bookmarked to review later.",
			jobDescription: "Vercel Design Engineer JD.",
			createdAt: "2026-12-14T08:00:00.000Z",
			updatedAt: "2026-12-14T08:00:00.000Z",
		});
		historyState = HistoryStoreSchema.parse({ entries: [savedEntry] });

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

		await act(async () => {
			findButtonByText(container, "Add Job").click();
		});
		const dialog = container.querySelector<HTMLDialogElement>("dialog") as HTMLDialogElement;
		const inputs = Array.from(dialog.querySelectorAll<HTMLInputElement>("input"));
		await act(async () => {
			setReactInputValue(
				inputs[2] as HTMLInputElement,
				"https://boards.greenhouse.io/vercel/jobs/8812",
				happyWindow,
			);
		});

		const alertBanner = dialog.querySelector('[role="alert"]');
		expect(alertBanner).not.toBeNull();
		expect(alertBanner?.textContent).toContain("Duplicate Application Detected");
		expect(alertBanner?.textContent).toContain("Already saved on 2026-12-14");
		expect(alertBanner?.textContent).toContain("Vercel (Senior Design Engineer)");

		const openExistingBtn = findButtonByText(alertBanner as HTMLElement, "Open Existing");
		await act(async () => {
			openExistingBtn.click();
		});
		await flushMicrotasks();

		expect(container.querySelector("dialog")).toBeNull();
		const drawer = container.querySelector<HTMLElement>("aside[aria-labelledby]");
		expect(drawer).not.toBeNull();
		expect(drawer?.textContent).toContain("Senior Design Engineer");
		expect(drawer?.textContent).toContain("Bookmarked to review later.");
	});

	it("mergeManualHistoryEntry preserves immutable fields and avoids duplicating identical notes", () => {
		const existing = ApplicationHistoryEntrySchema.parse({
			id: "entry-1",
			canonicalUrl: "https://boards.greenhouse.io/acme/jobs/42",
			rawUrl: "https://boards.greenhouse.io/acme/jobs/42",
			jobKey: "greenhouse:acme:42",
			roleFingerprint: "acme::engineer",
			company: "Acme",
			role: "Engineer",
			atsPlatform: "greenhouse",
			resumeVariantId: "var-fe",
			status: "submitted",
			matchScore: 90,
			notes: "Line one.",
			jobDescription: "Original JD",
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
		});

		const incomingSameNote = ApplicationHistoryEntrySchema.parse({
			id: "entry-new",
			canonicalUrl: "",
			rawUrl: "",
			jobKey: "",
			roleFingerprint: "acme::engineer",
			company: "Acme",
			role: "Engineer",
			atsPlatform: "custom",
			resumeVariantId: null,
			status: "interview",
			matchScore: null,
			notes: "Line one.",
			jobDescription: "",
			createdAt: "2026-02-01T00:00:00.000Z",
			updatedAt: "2026-02-01T00:00:00.000Z",
		});

		const merged = mergeManualHistoryEntry(existing, incomingSameNote, "2026-02-01T12:00:00.000Z");
		expect(merged.id).toBe("entry-1");
		expect(merged.createdAt).toBe("2026-01-01T00:00:00.000Z");
		expect(merged.updatedAt).toBe("2026-02-01T12:00:00.000Z");
		expect(merged.atsPlatform).toBe("greenhouse");
		expect(merged.resumeVariantId).toBe("var-fe");
		expect(merged.jobDescription).toBe("Original JD");
		expect(merged.matchScore).toBe(90);
		expect(merged.status).toBe("interview");
		expect(merged.notes).toBe("Line one.");
	});
});

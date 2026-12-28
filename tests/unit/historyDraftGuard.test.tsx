import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import {
	ApplicationHistoryEntrySchema,
	CandidateProfileSchema,
	DictionaryStoreSchema,
	ExtensionSettingsSchema,
	type HistoryStore,
	HistoryStoreSchema,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";
import { DashboardApp } from "../../src/entrypoints/dashboard/DashboardApp";

function makeHistoryStore(): HistoryStore {
	return HistoryStoreSchema.parse({
		entries: [
			ApplicationHistoryEntrySchema.parse({
				id: "entry-stripe",
				company: "Stripe",
				role: "Senior Frontend Engineer",
				canonicalUrl: "https://careers.stripe.com/jobs/123",
				atsPlatform: "greenhouse",
				status: "interview",
				notes: "Initial recruiter screen completed.",
				updatedAt: "2026-06-01T10:00:00.000Z",
				createdAt: "2026-05-20T10:00:00.000Z",
			}),
			ApplicationHistoryEntrySchema.parse({
				id: "entry-linear",
				company: "Linear",
				role: "Product Engineer",
				canonicalUrl: "https://linear.app/careers/456",
				atsPlatform: "ashby",
				status: "submitted",
				notes: "Applied via referral.",
				updatedAt: "2026-05-28T10:00:00.000Z",
				createdAt: "2026-05-18T10:00:00.000Z",
			}),
		],
	});
}

function setTextareaValue(textarea: HTMLTextAreaElement, value: string) {
	const valueTracker = (
		textarea as unknown as { _valueTracker?: { setValue: (v: string) => void } }
	)._valueTracker;
	const previousValue = textarea.value;
	const nativeSetter = Object.getOwnPropertyDescriptor(
		window.HTMLTextAreaElement.prototype,
		"value",
	)?.set;
	nativeSetter?.call(textarea, value);
	if (valueTracker) {
		valueTracker.setValue(previousValue);
	}
	textarea.dispatchEvent(new window.Event("input", { bubbles: true }));
}

function findTextareaByLabel(container: HTMLElement, labelText: string): HTMLTextAreaElement {
	const labels = Array.from(container.querySelectorAll("label"));
	const label = labels.find((el) => el.textContent?.trim() === labelText);
	if (!label) throw new Error(`Label not found: ${labelText}`);
	const htmlFor = label.getAttribute("for");
	const textarea = htmlFor
		? container.querySelector<HTMLTextAreaElement>(`#${CSS.escape(htmlFor)}`)
		: label.querySelector<HTMLTextAreaElement>("textarea");
	if (!textarea) throw new Error(`Textarea not found for label: ${labelText}`);
	return textarea;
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

function findButtonContainingText(container: HTMLElement, text: string): HTMLButtonElement {
	const buttons = Array.from(container.querySelectorAll("button"));
	const button = buttons.find((el) => el.textContent?.includes(text));
	if (!button) {
		const available = buttons.map((b) => b.textContent?.trim()).join(", ");
		throw new Error(`Button containing "${text}" not found. Available: ${available}`);
	}
	return button;
}

async function flushMicrotasks() {
	for (let i = 0; i < 4; i += 1) {
		await act(async () => {
			await Promise.resolve();
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
	}
}

describe("history notes draft guards (sidebar nav, hashchange, beforeunload, and save errors)", () => {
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
		getSettings: localStore.getSettings,
		listQuarantines: localStore.listQuarantines,
	};

	beforeEach(async () => {
		happyWindow = new Window({ url: "https://example.com/dashboard.html#history" });
		const noop = () => {};

		Object.assign(globalThis, {
			window: happyWindow,
			document: happyWindow.document,
			navigator: happyWindow.navigator,
			HTMLElement: happyWindow.HTMLElement,
			HTMLInputElement: happyWindow.HTMLInputElement,
			HTMLTextAreaElement: happyWindow.HTMLTextAreaElement,
			Event: happyWindow.Event,
			CSS: happyWindow.CSS ?? { escape: (v: string) => v },
			IS_REACT_ACT_ENVIRONMENT: true,
			chrome: {
				storage: {
					onChanged: {
						addListener: noop,
						removeListener: noop,
					},
				},
			},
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
		container.remove();
		await happyWindow.close();

		localStore.getProfile = originalLocalStore.getProfile;
		localStore.setProfile = originalLocalStore.setProfile;
		localStore.getDictionary = originalLocalStore.getDictionary;
		localStore.getHistory = originalLocalStore.getHistory;
		localStore.setHistory = originalLocalStore.setHistory;
		localStore.getSettings = originalLocalStore.getSettings;
		localStore.listQuarantines = originalLocalStore.listQuarantines;

		Object.assign(globalThis, originalGlobals);
	});

	function setupDashboardStore(initialHistory = makeHistoryStore()) {
		let storedHistory = structuredClone(initialHistory);
		let setHistoryCalls = 0;

		localStore.getProfile = async () =>
			CandidateProfileSchema.parse({
				onboardingCompleted: true,
				personal: {
					firstName: "Ada",
					lastName: "Lovelace",
					fullName: "Ada Lovelace",
					email: "ada@example.com",
				},
			});
		localStore.setProfile = async () => {};
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => structuredClone(storedHistory);
		localStore.setHistory = async (next: HistoryStore) => {
			setHistoryCalls += 1;
			storedHistory = structuredClone(next);
		};
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});
		localStore.listQuarantines = async () => [];

		return {
			getStoredHistory: () => storedHistory,
			getSetHistoryCalls: () => setHistoryCalls,
		};
	}

	async function renderHistoryDashboard() {
		root = createRootFn(container);
		await act(async () => {
			root?.render(<DashboardApp />);
		});
		await flushMicrotasks();
	}

	async function openStripeDrawerAndEditNotes(nextNotes: string) {
		await act(async () => {
			findButtonContainingText(container, "Stripe").click();
		});
		const notesTextarea = findTextareaByLabel(container, "Notes");
		await act(async () => {
			setTextareaValue(notesTextarea, nextNotes);
		});
		return notesTextarea;
	}

	it("allows immediate sidebar navigation when clean, and guards unsaved History notes with Stay on History and Discard & Switch", async () => {
		const store = setupDashboardStore();
		await renderHistoryDashboard();

		// Clean navigation from History to Settings does not open a modal
		await act(async () => {
			findButtonByText(container, "Backup & Settings").click();
		});
		expect(container.querySelector("dialog")).toBeNull();
		expect(window.location.hash).toBe("#settings");

		// Navigate back to History and edit notes in the drawer
		await act(async () => {
			findButtonByText(container, "History").click();
		});
		await openStripeDrawerAndEditNotes("Final onsite scheduled for Tuesday.");

		// Clicking Backup & Settings opens the History-specific unsaved-changes modal
		await act(async () => {
			findButtonByText(container, "Backup & Settings").click();
		});
		const dialog = container.querySelector("dialog");
		expect(dialog).not.toBeNull();
		expect(dialog?.textContent).toContain("Unsaved history notes");
		expect(dialog?.textContent).toContain("Application History");
		expect(window.location.hash).toBe("#history");

		// Action 1: Stay on History closes modal and preserves open drawer and draft text
		await act(async () => {
			findButtonByText(container, "Stay on History").click();
		});
		expect(container.querySelector("dialog")).toBeNull();
		expect(window.location.hash).toBe("#history");
		expect(findTextareaByLabel(container, "Notes").value).toBe(
			"Final onsite scheduled for Tuesday.",
		);

		// Action 2: Discard & Switch navigates without persisting changes
		await act(async () => {
			findButtonByText(container, "Profile").click();
		});
		expect(container.querySelector("dialog")).not.toBeNull();

		await act(async () => {
			findButtonByText(container, "Discard & Switch").click();
		});
		expect(container.querySelector("dialog")).toBeNull();
		expect(window.location.hash).toBe("#profile");
		expect(store.getSetHistoryCalls()).toBe(0);
		expect(store.getStoredHistory().entries.find((e) => e.id === "entry-stripe")?.notes).toBe(
			"Initial recruiter screen completed.",
		);
	});

	it("Save & Switch persists edited History notes and navigates on success, or stays with draft and error toast on failure", async () => {
		const store = setupDashboardStore();
		await renderHistoryDashboard();

		await openStripeDrawerAndEditNotes("Hiring manager loved the systems design walkthrough.");

		// Simulate a storage rejection on first Save & Switch
		const workingSetHistory = localStore.setHistory;
		localStore.setHistory = async () => {
			throw new Error("Storage quota exceeded");
		};

		await act(async () => {
			findButtonByText(container, "Backup & Settings").click();
		});
		await act(async () => {
			findButtonByText(container, "Save & Switch").click();
		});
		await flushMicrotasks();

		// Modal closes, user remains on History with draft intact and danger toast shown
		expect(container.querySelector("dialog")).toBeNull();
		expect(window.location.hash).toBe("#history");
		expect(findTextareaByLabel(container, "Notes").value).toBe(
			"Hiring manager loved the systems design walkthrough.",
		);
		const alertEl = container.querySelector('[role="alert"]');
		expect(alertEl).not.toBeNull();
		expect(alertEl?.textContent).toContain("Could not save changes to Application History.");

		// Restore storage and retry Save & Switch
		localStore.setHistory = workingSetHistory;
		await act(async () => {
			findButtonByText(container, "Backup & Settings").click();
		});
		await act(async () => {
			findButtonByText(container, "Save & Switch").click();
		});
		await flushMicrotasks();

		expect(container.querySelector("dialog")).toBeNull();
		expect(window.location.hash).toBe("#settings");
		expect(store.getSetHistoryCalls()).toBe(1);
		expect(store.getStoredHistory().entries.find((e) => e.id === "entry-stripe")?.notes).toBe(
			"Hiring manager loved the systems design walkthrough.",
		);
	});

	it("intercepts hashchange when History notes are unsaved, restores #history, and ignores redundant prompts while saving", async () => {
		const store = setupDashboardStore();
		await renderHistoryDashboard();

		await openStripeDrawerAndEditNotes("Need to follow up with recruiter.");

		// Simulate browser Back / hashchange to #profile while dirty
		await act(async () => {
			window.history.replaceState(null, "", "/dashboard.html#profile");
			window.dispatchEvent(new window.Event("hashchange"));
		});

		expect(container.querySelector("dialog")).not.toBeNull();
		expect(container.textContent).toContain("Unsaved history notes");
		expect(window.location.hash).toBe("#history");
		expect(findTextareaByLabel(container, "Notes").value).toBe("Need to follow up with recruiter.");

		// Stay on History preserves #history and draft
		await act(async () => {
			findButtonByText(container, "Stay on History").click();
		});
		expect(container.querySelector("dialog")).toBeNull();
		expect(window.location.hash).toBe("#history");

		// Trigger hashchange to #settings and choose Save & Switch with a deferred write to test in-flight guard
		let resolveWrite: (() => void) | null = null;
		const workingSetHistory = localStore.setHistory;
		localStore.setHistory = async (next: HistoryStore) => {
			await new Promise<void>((resolve) => {
				resolveWrite = resolve;
			});
			await workingSetHistory(next);
		};

		await act(async () => {
			window.history.replaceState(null, "", "/dashboard.html#settings");
			window.dispatchEvent(new window.Event("hashchange"));
		});
		expect(window.location.hash).toBe("#history");

		await act(async () => {
			findButtonByText(container, "Save & Switch").click();
		});

		// Modal buttons are disabled while saving and redundant hashchange is ignored
		expect(findButtonByText(container, "Stay on History").disabled).toBe(true);
		expect(findButtonByText(container, "Discard & Switch").disabled).toBe(true);
		expect(findButtonByText(container, "Saving...").disabled).toBe(true);

		await act(async () => {
			window.history.replaceState(null, "", "/dashboard.html#profile");
			window.dispatchEvent(new window.Event("hashchange"));
		});
		expect(window.location.hash).toBe("#history");

		// Resolve deferred write — navigates to the original target (#settings) once
		await act(async () => {
			resolveWrite?.();
		});
		await flushMicrotasks();

		expect(store.getSetHistoryCalls()).toBe(1);
		expect(store.getStoredHistory().entries.find((e) => e.id === "entry-stripe")?.notes).toBe(
			"Need to follow up with recruiter.",
		);
		expect(window.location.hash).toBe("#settings");
		expect(container.querySelector("dialog")).toBeNull();
	});

	it("attaches beforeunload only while History notes are unsaved and cleans up on save or unmount", async () => {
		setupDashboardStore();
		await renderHistoryDashboard();

		// Clean state: beforeunload is not prevented
		const cleanUnload = new window.Event("beforeunload", { cancelable: true });
		window.dispatchEvent(cleanUnload);
		expect(cleanUnload.defaultPrevented).toBe(false);

		// Open drawer without edits: still not prevented
		await act(async () => {
			findButtonContainingText(container, "Stripe").click();
		});
		const cleanDrawerUnload = new window.Event("beforeunload", { cancelable: true });
		window.dispatchEvent(cleanDrawerUnload);
		expect(cleanDrawerUnload.defaultPrevented).toBe(false);

		// Edit notes: beforeunload IS prevented
		await act(async () => {
			setTextareaValue(findTextareaByLabel(container, "Notes"), "Edited interview notes");
		});
		const dirtyUnload = new window.Event("beforeunload", { cancelable: true });
		window.dispatchEvent(dirtyUnload);
		expect(dirtyUnload.defaultPrevented).toBe(true);

		// Save notes inline: beforeunload is no longer prevented
		await act(async () => {
			findButtonByText(container, "Save Notes").click();
		});
		await flushMicrotasks();

		const savedUnload = new window.Event("beforeunload", { cancelable: true });
		window.dispatchEvent(savedUnload);
		expect(savedUnload.defaultPrevented).toBe(false);

		// Edit notes again and unmount via Discard & Switch: beforeunload is removed
		await act(async () => {
			setTextareaValue(findTextareaByLabel(container, "Notes"), "Unsaved draft before switch");
		});
		const dirtyAgainUnload = new window.Event("beforeunload", { cancelable: true });
		window.dispatchEvent(dirtyAgainUnload);
		expect(dirtyAgainUnload.defaultPrevented).toBe(true);

		await act(async () => {
			findButtonByText(container, "Profile").click();
		});
		await act(async () => {
			findButtonByText(container, "Discard & Switch").click();
		});
		await flushMicrotasks();

		const afterUnmountUnload = new window.Event("beforeunload", { cancelable: true });
		window.dispatchEvent(afterUnmountUnload);
		expect(afterUnmountUnload.defaultPrevented).toBe(false);
	});

	it("continues guarding local row switches with ConfirmDialog and clears dirty state after discarding locally", async () => {
		setupDashboardStore();
		await renderHistoryDashboard();

		await openStripeDrawerAndEditNotes("Local unsaved edit");

		// Clicking another row opens HistoryView's local ConfirmDialog
		await act(async () => {
			findButtonContainingText(container, "Linear").click();
		});
		expect(container.textContent).toContain("Discard Unsaved Notes?");

		// Discarding switches rows and clears dirty state so sidebar navigation proceeds cleanly
		await act(async () => {
			findButtonByText(container, "Discard").click();
		});
		await flushMicrotasks();

		expect(findTextareaByLabel(container, "Notes").value).toBe("Applied via referral.");

		await act(async () => {
			findButtonByText(container, "Profile").click();
		});
		expect(container.querySelector("dialog")).toBeNull();
		expect(window.location.hash).toBe("#profile");
	});
});

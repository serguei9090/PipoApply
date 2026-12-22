import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { ToastProvider } from "../../src/components/ui";
import {
	type CandidateProfile,
	CandidateProfileSchema,
	DictionaryStoreSchema,
	ExtensionSettingsSchema,
	HistoryStoreSchema,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";
import { DashboardApp } from "../../src/entrypoints/dashboard/DashboardApp";
import { ProfileForm } from "../../src/features/profile/components/ProfileForm";

type StorageChangeListener = (
	changes: Record<string, chrome.storage.StorageChange>,
	areaName: string,
) => void;

function makeProfile(
	overrides: Partial<CandidateProfile["personal"]> = {},
	profileOverrides: Partial<Omit<CandidateProfile, "personal">> = {},
): CandidateProfile {
	return CandidateProfileSchema.parse({
		onboardingCompleted: true,
		...profileOverrides,
		personal: {
			firstName: "Ada",
			lastName: "Lovelace",
			fullName: "Ada Lovelace",
			email: "ada@example.com",
			phone: "+1-555-0100",
			city: "London",
			state: "LN",
			country: "United Kingdom",
			postalCode: "SW1A",
			...overrides,
		},
	});
}

function setInputValue(input: HTMLInputElement, value: string) {
	const valueTracker = (input as unknown as { _valueTracker?: { setValue: (v: string) => void } })
		._valueTracker;
	const previousValue = input.value;
	const nativeSetter = Object.getOwnPropertyDescriptor(
		window.HTMLInputElement.prototype,
		"value",
	)?.set;
	nativeSetter?.call(input, value);
	if (valueTracker) {
		valueTracker.setValue(previousValue);
	}
	input.dispatchEvent(new window.Event("input", { bubbles: true }));
}

function findInputByLabel(container: HTMLElement, labelText: string): HTMLInputElement {
	const labels = Array.from(container.querySelectorAll("label"));
	const label = labels.find((el) => el.textContent?.trim() === labelText);
	if (!label) throw new Error(`Label not found: ${labelText}`);
	const htmlFor = label.getAttribute("for");
	const input = htmlFor
		? container.querySelector<HTMLInputElement>(`#${CSS.escape(htmlFor)}`)
		: label.querySelector<HTMLInputElement>("input");
	if (!input) throw new Error(`Input not found for label: ${labelText}`);
	return input;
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

async function flushMicrotasks() {
	await act(async () => {
		await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

describe("profile draft guards (sync, navigation, beforeunload, and save errors)", () => {
	let happyWindow: Window;
	let container: HTMLDivElement;
	let root: Root | null = null;
	let createRootFn: typeof import("react-dom/client").createRoot;
	let storageListeners: Set<StorageChangeListener>;

	const originalGlobals = {
		window: globalThis.window,
		document: globalThis.document,
		navigator: globalThis.navigator,
		HTMLElement: globalThis.HTMLElement,
		HTMLInputElement: globalThis.HTMLInputElement,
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
		getSettings: localStore.getSettings,
		listQuarantines: localStore.listQuarantines,
	};

	beforeEach(async () => {
		happyWindow = new Window({ url: "https://example.com/dashboard.html" });
		storageListeners = new Set();

		Object.assign(globalThis, {
			window: happyWindow,
			document: happyWindow.document,
			navigator: happyWindow.navigator,
			HTMLElement: happyWindow.HTMLElement,
			HTMLInputElement: happyWindow.HTMLInputElement,
			Event: happyWindow.Event,
			CSS: happyWindow.CSS ?? { escape: (v: string) => v },
			IS_REACT_ACT_ENVIRONMENT: true,
			chrome: {
				storage: {
					onChanged: {
						addListener: (fn: StorageChangeListener) => storageListeners.add(fn),
						removeListener: (fn: StorageChangeListener) => storageListeners.delete(fn),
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
		localStore.getSettings = originalLocalStore.getSettings;
		localStore.listQuarantines = originalLocalStore.listQuarantines;

		Object.assign(globalThis, originalGlobals);
	});

	function emitStorageChange(
		changes: Record<string, chrome.storage.StorageChange>,
		areaName = "local",
	) {
		for (const listener of storageListeners) {
			listener(changes, areaName);
		}
	}

	function setupDashboardStore(initialProfile = makeProfile()) {
		let storedProfile = initialProfile;
		let profileGetCount = 0;
		let historyGetCount = 0;

		localStore.getProfile = async () => {
			profileGetCount += 1;
			return structuredClone(storedProfile);
		};
		localStore.setProfile = async (next: CandidateProfile) => {
			storedProfile = structuredClone(next);
		};
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => {
			historyGetCount += 1;
			return HistoryStoreSchema.parse({});
		};
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});

		return {
			getStoredProfile: () => storedProfile,
			setStoredProfile: (next: CandidateProfile) => {
				storedProfile = structuredClone(next);
			},
			getProfileGetCount: () => profileGetCount,
			getHistoryGetCount: () => historyGetCount,
		};
	}

	it("does not reload or reset profile draft when unrelated local storage keys or non-local areas change", async () => {
		const store = setupDashboardStore();

		root = createRootFn(container);
		await act(async () => {
			root?.render(<DashboardApp />);
		});
		await flushMicrotasks();

		const initialProfileReads = store.getProfileGetCount();
		const firstNameInput = findInputByLabel(container, "First Name");
		expect(firstNameInput.value).toBe("Ada");

		await act(async () => {
			setInputValue(firstNameInput, "Grace");
		});
		expect(firstNameInput.value).toBe("Grace");

		// Unrelated keys in local storage
		await act(async () => {
			emitStorageChange({ history: { oldValue: null, newValue: {} } }, "local");
			emitStorageChange({ dictionary: { oldValue: null, newValue: {} } }, "local");
			emitStorageChange({ settings: { oldValue: null, newValue: {} } }, "local");
			emitStorageChange({ queueState: { oldValue: null, newValue: {} } }, "local");
			// Profile change in sync area should be ignored
			emitStorageChange({ profile: { oldValue: null, newValue: {} } }, "sync");
		});
		await flushMicrotasks();

		expect(store.getProfileGetCount()).toBe(initialProfileReads);
		expect(store.getHistoryGetCount()).toBe(2);
		expect(findInputByLabel(container, "First Name").value).toBe("Grace");
	});

	it("preserves dirty draft and shows inline notice with reload and keep-editing options on external profile update", async () => {
		const store = setupDashboardStore();

		root = createRootFn(container);
		await act(async () => {
			root?.render(<DashboardApp />);
		});
		await flushMicrotasks();

		const firstNameInput = findInputByLabel(container, "First Name");
		await act(async () => {
			setInputValue(firstNameInput, "Grace");
		});
		expect(firstNameInput.value).toBe("Grace");

		// Simulate an external profile write (e.g., backup import)
		const externalProfile = makeProfile({ firstName: "Margaret", fullName: "Margaret Lovelace" });
		store.setStoredProfile(externalProfile);
		await act(async () => {
			emitStorageChange({ profile: { oldValue: null, newValue: externalProfile } }, "local");
		});
		await flushMicrotasks();

		// Local draft is preserved and inline notice is shown
		expect(findInputByLabel(container, "First Name").value).toBe("Grace");
		expect(container.textContent).toContain("Profile data was updated in the background");

		// Choosing "Keep editing" dismisses notice and preserves draft
		await act(async () => {
			findButtonByText(container, "Keep editing").click();
		});
		expect(findInputByLabel(container, "First Name").value).toBe("Grace");
		expect(container.textContent).not.toContain("Profile data was updated in the background");

		// Another external profile write triggers the notice again; choosing "Reload latest" updates draft
		const secondExternalProfile = makeProfile({
			firstName: "Katherine",
			fullName: "Katherine Lovelace",
		});
		store.setStoredProfile(secondExternalProfile);
		await act(async () => {
			emitStorageChange({ profile: { oldValue: null, newValue: secondExternalProfile } }, "local");
		});
		await flushMicrotasks();

		expect(container.textContent).toContain("Profile data was updated in the background");
		await act(async () => {
			findButtonByText(container, "Reload latest").click();
		});
		expect(findInputByLabel(container, "First Name").value).toBe("Katherine");
		expect(container.textContent).not.toContain("Profile data was updated in the background");
	});

	it("allows immediate sidebar navigation when clean, and opens confirmation modal when dirty", async () => {
		setupDashboardStore();

		root = createRootFn(container);
		await act(async () => {
			root?.render(<DashboardApp />);
		});
		await flushMicrotasks();

		// Clean navigation to History does not open modal
		await act(async () => {
			findButtonByText(container, "History").click();
		});
		expect(container.querySelector("dialog")).toBeNull();
		expect(container.textContent).not.toContain("Candidate Profile");

		// Navigate back to Profile and make an edit
		await act(async () => {
			findButtonByText(container, "Profile").click();
		});
		await act(async () => {
			setInputValue(findInputByLabel(container, "First Name"), "Grace");
		});

		// Clicking History opens the unsaved-changes modal and blocks navigation
		await act(async () => {
			findButtonByText(container, "History").click();
		});
		expect(container.querySelector("dialog")).not.toBeNull();
		expect(container.textContent).toContain("Unsaved profile changes");
		expect(container.textContent).toContain("Candidate Profile");

		// Action 1: Stay on Profile closes modal and keeps draft
		await act(async () => {
			findButtonByText(container, "Stay on Profile").click();
		});
		expect(container.querySelector("dialog")).toBeNull();
		expect(findInputByLabel(container, "First Name").value).toBe("Grace");

		// Action 2: Discard & Switch discards draft and navigates to History
		await act(async () => {
			findButtonByText(container, "History").click();
		});
		await act(async () => {
			findButtonByText(container, "Discard & Switch").click();
		});
		expect(container.querySelector("dialog")).toBeNull();
		expect(container.textContent).not.toContain("Candidate Profile");
	});

	it("Save & Switch saves profile and navigates on success, or stays on profile with danger toast on failure", async () => {
		const store = setupDashboardStore();

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<ToastProvider>
					<DashboardApp />
				</ToastProvider>,
			);
		});
		await flushMicrotasks();

		await act(async () => {
			setInputValue(findInputByLabel(container, "First Name"), "Grace");
		});

		// First simulate a save failure
		const workingSetProfile = localStore.setProfile;
		localStore.setProfile = async () => {
			throw new Error("Simulated storage write failure\n    at internalStack:12:34");
		};

		await act(async () => {
			findButtonByText(container, "History").click();
		});
		await act(async () => {
			findButtonByText(container, "Save & Switch").click();
		});
		await flushMicrotasks();

		// Did NOT navigate; kept draft; showed danger alert toast without stack trace
		expect(container.textContent).toContain("Candidate Profile");
		expect(findInputByLabel(container, "First Name").value).toBe("Grace");
		const alertEl = document.body.querySelector('[role="alert"]');
		expect(alertEl).not.toBeNull();
		expect(alertEl?.textContent).toContain("Couldn't save your profile");
		expect(alertEl?.textContent).not.toContain("internalStack");

		// Restore working save and retry Save & Switch
		localStore.setProfile = workingSetProfile;
		await act(async () => {
			findButtonByText(container, "History").click();
		});
		await act(async () => {
			findButtonByText(container, "Save & Switch").click();
		});
		await flushMicrotasks();

		expect(store.getStoredProfile().personal.firstName).toBe("Grace");
		expect(container.querySelector("dialog")).toBeNull();
		expect(container.textContent).not.toContain("Candidate Profile");
	});

	it("registers beforeunload only while dirty and handles rejected setProfile with retry", async () => {
		let shouldFail = true;
		const savedProfiles: CandidateProfile[] = [];
		localStore.setProfile = async (next: CandidateProfile) => {
			if (shouldFail) {
				throw new Error("QuotaExceededError: storage full");
			}
			savedProfiles.push(next);
		};

		const initialProfile = makeProfile();
		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<ToastProvider>
					<ProfileForm
						profile={initialProfile}
						onSaved={(next) => {
							savedProfiles.push(next);
						}}
					/>
				</ToastProvider>,
			);
		});

		// Clean form should NOT prevent beforeunload
		const cleanUnload = new window.Event("beforeunload", { cancelable: true });
		window.dispatchEvent(cleanUnload);
		expect(cleanUnload.defaultPrevented).toBe(false);

		// Dirty form SHOULD prevent beforeunload
		await act(async () => {
			setInputValue(findInputByLabel(container, "First Name"), "Grace");
		});
		const dirtyUnload = new window.Event("beforeunload", { cancelable: true });
		window.dispatchEvent(dirtyUnload);
		expect(dirtyUnload.defaultPrevented).toBe(true);

		// Rejected save keeps draft, clears saving, and displays danger toast
		await act(async () => {
			findButtonByText(container, "Save Profile").click();
		});
		await flushMicrotasks();

		expect(findInputByLabel(container, "First Name").value).toBe("Grace");
		expect(findButtonByText(container, "Save Profile").disabled).toBe(false);
		const alertEl = document.body.querySelector('[role="alert"]');
		expect(alertEl).not.toBeNull();
		expect(alertEl?.textContent).toContain("Browser storage is full");

		// Immediate retry succeeds
		shouldFail = false;
		await act(async () => {
			findButtonByText(container, "Save Profile").click();
		});
		await flushMicrotasks();

		expect(savedProfiles.length).toBe(2);
		expect(savedProfiles[0]?.personal.firstName).toBe("Grace");
		expect(document.body.textContent).toContain("Profile saved locally.");
	});

	it("synchronizes window.location.hash on clean sidebar clicks, Discard & Switch, and Save & Switch", async () => {
		const store = setupDashboardStore();

		root = createRootFn(container);
		await act(async () => {
			root?.render(<DashboardApp />);
		});
		await flushMicrotasks();

		// Clean click updates hash to #vault
		await act(async () => {
			findButtonByText(container, "Resume Vault").click();
		});
		expect(window.location.hash).toBe("#vault");

		// Clean click back to Profile updates hash to #profile
		await act(async () => {
			findButtonByText(container, "Profile").click();
		});
		expect(window.location.hash).toBe("#profile");

		// Dirty edit + Discard & Switch updates hash to #history
		await act(async () => {
			setInputValue(findInputByLabel(container, "First Name"), "Grace");
		});
		await act(async () => {
			findButtonByText(container, "History").click();
		});
		expect(container.querySelector("dialog")).not.toBeNull();
		expect(window.location.hash).toBe("#profile");

		await act(async () => {
			findButtonByText(container, "Discard & Switch").click();
		});
		expect(window.location.hash).toBe("#history");
		expect(container.querySelector("dialog")).toBeNull();

		// Dirty edit + Save & Switch persists and updates hash to #dictionary
		await act(async () => {
			findButtonByText(container, "Profile").click();
		});
		await act(async () => {
			setInputValue(findInputByLabel(container, "First Name"), "Katherine");
		});
		await act(async () => {
			findButtonByText(container, "Dictionary").click();
		});
		await act(async () => {
			findButtonByText(container, "Save & Switch").click();
		});
		await flushMicrotasks();

		expect(store.getStoredProfile().personal.firstName).toBe("Katherine");
		expect(window.location.hash).toBe("#dictionary");
		expect(container.querySelector("dialog")).toBeNull();
	});

	it("intercepts hashchange when Profile is dirty, restores #profile, and supports Stay, Discard & Switch, and Save & Switch", async () => {
		const store = setupDashboardStore();

		root = createRootFn(container);
		await act(async () => {
			root?.render(<DashboardApp />);
		});
		await flushMicrotasks();

		await act(async () => {
			setInputValue(findInputByLabel(container, "First Name"), "Grace");
		});

		// Simulate address-bar / Back-button hashchange to #history while dirty
		await act(async () => {
			window.history.replaceState(null, "", "/dashboard.html#history");
			window.dispatchEvent(new window.Event("hashchange"));
		});

		expect(container.querySelector("dialog")).not.toBeNull();
		expect(container.textContent).toContain("Unsaved profile changes");
		expect(window.location.hash).toBe("#profile");
		expect(findInputByLabel(container, "First Name").value).toBe("Grace");

		// Stay on Profile keeps draft and #profile
		await act(async () => {
			findButtonByText(container, "Stay on Profile").click();
		});
		expect(container.querySelector("dialog")).toBeNull();
		expect(window.location.hash).toBe("#profile");
		expect(findInputByLabel(container, "First Name").value).toBe("Grace");

		// Trigger hashchange to #vault and choose Discard & Switch
		await act(async () => {
			window.history.replaceState(null, "", "/dashboard.html#vault");
			window.dispatchEvent(new window.Event("hashchange"));
		});
		expect(container.querySelector("dialog")).not.toBeNull();
		expect(window.location.hash).toBe("#profile");

		await act(async () => {
			findButtonByText(container, "Discard & Switch").click();
		});
		expect(container.querySelector("dialog")).toBeNull();
		expect(window.location.hash).toBe("#vault");
		expect(container.textContent).not.toContain("Candidate Profile");

		// Return to Profile, make edit, trigger hashchange to #history, and choose Save & Switch
		await act(async () => {
			findButtonByText(container, "Profile").click();
		});
		await act(async () => {
			setInputValue(findInputByLabel(container, "First Name"), "Margaret");
		});
		await act(async () => {
			window.history.replaceState(null, "", "/dashboard.html#history");
			window.dispatchEvent(new window.Event("hashchange"));
		});
		expect(container.querySelector("dialog")).not.toBeNull();
		expect(window.location.hash).toBe("#profile");

		await act(async () => {
			findButtonByText(container, "Save & Switch").click();
		});
		await flushMicrotasks();

		expect(store.getStoredProfile().personal.firstName).toBe("Margaret");
		expect(window.location.hash).toBe("#history");
		expect(container.querySelector("dialog")).toBeNull();
	});

	it("renders an accessible error alert with a Retry button when loadAll fails and recovers on retry", async () => {
		let shouldFail = true;
		const workingProfile = makeProfile();
		localStore.getProfile = async () => {
			if (shouldFail) {
				throw new Error("Storage backend unavailable\n    at storageRead:10:5");
			}
			return structuredClone(workingProfile);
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

		// Loading skeleton is replaced by role="alert" error recovery card
		expect(container.querySelector('[role="status"]')).toBeNull();
		const alert = container.querySelector('[role="alert"]');
		expect(alert).not.toBeNull();
		expect(alert?.textContent).toContain("Couldn't load local workspace");
		expect(alert?.textContent).toContain("Storage backend unavailable");
		expect(alert?.textContent).not.toContain("storageRead:10:5");

		// Retry recovers the workspace once storage succeeds
		shouldFail = false;
		await act(async () => {
			findButtonByText(container, "Retry").click();
		});
		await flushMicrotasks();

		expect(container.querySelector('[role="alert"]')).toBeNull();
		expect(findInputByLabel(container, "First Name").value).toBe("Ada");
	});

	it("auto-routes bare dashboard.html to #onboarding with Setup Wizard first when onboardingCompleted is false, and moves Setup Wizard to sidebar footer when true", async () => {
		// Case 1: New user (onboardingCompleted: false) on bare dashboard.html
		setupDashboardStore(makeProfile({}, { onboardingCompleted: false }));

		root = createRootFn(container);
		await act(async () => {
			root?.render(<DashboardApp />);
		});
		await flushMicrotasks();

		expect(window.location.hash).toBe("#onboarding");
		const newUserNavButtons = Array.from(
			container.querySelectorAll<HTMLButtonElement>('nav[aria-label="Dashboard sections"] button'),
		);
		expect(newUserNavButtons[0]?.textContent?.trim()).toBe("Setup Wizard");
		expect(newUserNavButtons[0]?.getAttribute("aria-current")).toBe("page");
		expect(newUserNavButtons[1]?.textContent?.trim()).toBe("Profile");

		// Unmount and reset URL to bare dashboard.html for returning user
		await act(async () => {
			root?.unmount();
		});
		root = null;
		window.history.replaceState(null, "", "/dashboard.html");

		// Case 2: Returning user (onboardingCompleted: true) on bare dashboard.html
		setupDashboardStore(makeProfile({}, { onboardingCompleted: true }));

		root = createRootFn(container);
		await act(async () => {
			root?.render(<DashboardApp />);
		});
		await flushMicrotasks();

		const navElements = container.querySelectorAll('nav[aria-label="Dashboard sections"]');
		expect(navElements.length).toBe(1);
		const returningNavButtons = Array.from(
			container.querySelectorAll<HTMLButtonElement>('nav[aria-label="Dashboard sections"] button'),
		);
		expect(returningNavButtons[0]?.textContent?.trim()).toBe("Profile");
		expect(returningNavButtons[0]?.getAttribute("aria-current")).toBe("page");
		expect(returningNavButtons[returningNavButtons.length - 1]?.textContent?.trim()).toBe(
			"Setup Wizard",
		);

		// Setup Wizard remains inside the single <nav> landmark with text-ink-secondary contrast
		const footerWizardBtn = returningNavButtons.find(
			(b) => b.textContent?.trim() === "Setup Wizard",
		);
		expect(footerWizardBtn).toBeDefined();
		expect(footerWizardBtn?.closest('nav[aria-label="Dashboard sections"]')).not.toBeNull();
		expect(footerWizardBtn?.className).toContain("text-ink-secondary");
		expect(footerWizardBtn?.className).not.toContain("text-ink-muted");

		// Clicking Setup Wizard switches to #onboarding
		await act(async () => {
			footerWizardBtn?.click();
		});
		expect(window.location.hash).toBe("#onboarding");
		expect(footerWizardBtn?.getAttribute("aria-current")).toBe("page");
	});
});

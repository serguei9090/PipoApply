import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act, createRef } from "react";
import type { Root } from "react-dom/client";
import { OpenDashboardMessageSchema, PipoMessageSchema } from "../../src/core/messaging/protocol";
import {
	type DashboardHandoffChromeApi,
	buildDashboardHash,
	buildDashboardUrl,
	openOrFocusDashboard,
	parseDashboardHash,
	sanitizeDashboardSection,
	sanitizeProfileFocusSectionId,
} from "../../src/core/navigation";
import {
	CandidateProfileSchema,
	DictionaryStoreSchema,
	ExtensionSettingsSchema,
	HistoryStoreSchema,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";
import type { ProfileFormHandle } from "../../src/features/profile/components/ProfileForm";

describe("dashboard handoff URL building, parsing, and sanitization", () => {
	it("sanitizes sections and profile focus targets against strict allowlists", () => {
		expect(sanitizeDashboardSection("profile")).toBe("profile");
		expect(sanitizeDashboardSection("onboarding")).toBe("onboarding");
		expect(sanitizeDashboardSection("ai")).toBe("ai");
		expect(sanitizeDashboardSection("javascript:alert(1)")).toBeNull();
		expect(sanitizeDashboardSection("../evil")).toBeNull();
		expect(sanitizeDashboardSection("")).toBeNull();

		expect(sanitizeProfileFocusSectionId("contact")).toBe("contact");
		expect(sanitizeProfileFocusSectionId("workAuthorization")).toBe("workAuthorization");
		expect(sanitizeProfileFocusSectionId("linksDefaults")).toBe("linksDefaults");
		expect(sanitizeProfileFocusSectionId("experienceEducation")).toBe("experienceEducation");
		expect(sanitizeProfileFocusSectionId("resume")).toBeNull();
		expect(sanitizeProfileFocusSectionId("unknownSection")).toBeNull();
	});

	it("builds and parses #profile?focus=<sectionId> URLs safely", () => {
		expect(buildDashboardHash("profile", "workAuthorization")).toBe(
			"#profile?focus=workAuthorization",
		);
		expect(buildDashboardHash("profile", "resume")).toBe("#profile");
		expect(buildDashboardHash("vault", "workAuthorization")).toBe("#vault");
		expect(buildDashboardHash("invalid", "contact")).toBe("");

		expect(
			buildDashboardUrl("chrome-extension://ext-id/dashboard.html", "profile", "linksDefaults"),
		).toBe("chrome-extension://ext-id/dashboard.html#profile?focus=linksDefaults");

		expect(parseDashboardHash("")).toEqual({
			section: "profile",
			focusSectionId: null,
			isEmpty: true,
		});
		expect(parseDashboardHash("#profile?focus=workAuthorization")).toEqual({
			section: "profile",
			focusSectionId: "workAuthorization",
			isEmpty: false,
		});
		expect(parseDashboardHash("#profile?focus=invalid")).toEqual({
			section: "profile",
			focusSectionId: null,
			isEmpty: false,
		});
		expect(parseDashboardHash("#ai?focus=workAuthorization")).toEqual({
			section: "ai",
			focusSectionId: null,
			isEmpty: false,
		});
		expect(parseDashboardHash("#not-a-section?focus=contact")).toEqual({
			section: "profile",
			focusSectionId: "contact",
			isEmpty: false,
		});
	});

	it("accepts optional sectionId on OpenDashboardMessageSchema", () => {
		const withSectionId = OpenDashboardMessageSchema.safeParse({
			type: "OPEN_DASHBOARD",
			section: "profile",
			sectionId: "workAuthorization",
		});
		expect(withSectionId.success).toBe(true);

		const withoutSectionId = PipoMessageSchema.safeParse({
			type: "OPEN_DASHBOARD",
			section: "ai",
		});
		expect(withoutSectionId.success).toBe(true);

		const invalidSectionId = OpenDashboardMessageSchema.safeParse({
			type: "OPEN_DASHBOARD",
			section: "profile",
			sectionId: "evil",
		});
		expect(invalidSectionId.success).toBe(false);
	});
});

describe("openOrFocusDashboard tab reuse and fallback", () => {
	it("creates a single Dashboard tab when none is open and ignores non-dashboard tabs", async () => {
		const createdUrls: string[] = [];
		const updatedTabs: Array<{ id: number; props: chrome.tabs.UpdateProperties }> = [];

		const deps: DashboardHandoffChromeApi = {
			runtime: {
				getURL: (path) => `chrome-extension://ext-id/${path}`,
			},
			tabs: {
				query: async () => [
					{
						id: 10,
						windowId: 1,
						url: "https://boards.greenhouse.io/acme/jobs/1",
					} as chrome.tabs.Tab,
				],
				update: async (id, props) => {
					updatedTabs.push({ id, props });
					return { id } as chrome.tabs.Tab;
				},
				create: async ({ url }) => {
					if (url) createdUrls.push(url);
					return { id: 99, url } as chrome.tabs.Tab;
				},
			},
			windows: {
				update: async () => ({ id: 1 }) as chrome.windows.Window,
			},
		};

		const result = await openOrFocusDashboard(
			{ section: "profile", sectionId: "workAuthorization" },
			deps,
		);

		expect(result).toEqual({
			ok: true,
			reused: false,
			tabId: 99,
			url: "chrome-extension://ext-id/dashboard.html#profile?focus=workAuthorization",
		});
		expect(updatedTabs).toEqual([]);
		expect(createdUrls).toEqual([
			"chrome-extension://ext-id/dashboard.html#profile?focus=workAuthorization",
		]);
	});

	it("reuses and focuses an existing Dashboard tab instead of creating a duplicate", async () => {
		const createdUrls: string[] = [];
		const updatedTabs: Array<{ id: number; props: chrome.tabs.UpdateProperties }> = [];
		const focusedWindows: Array<{ id: number; info: chrome.windows.UpdateInfo }> = [];

		const deps: DashboardHandoffChromeApi = {
			runtime: {
				getURL: (path) => `chrome-extension://ext-id/${path}`,
			},
			tabs: {
				query: async () => [
					{
						id: 55,
						windowId: 7,
						active: false,
						url: "chrome-extension://ext-id/dashboard.html#profile",
					} as chrome.tabs.Tab,
				],
				update: async (id, props) => {
					updatedTabs.push({ id, props });
					return { id } as chrome.tabs.Tab;
				},
				create: async ({ url }) => {
					if (url) createdUrls.push(url);
					return { id: 100, url } as chrome.tabs.Tab;
				},
			},
			windows: {
				update: async (id, info) => {
					focusedWindows.push({ id, info });
					return { id } as chrome.windows.Window;
				},
			},
		};

		const result = await openOrFocusDashboard({ section: "ai" }, deps);

		expect(result).toEqual({
			ok: true,
			reused: true,
			tabId: 55,
			url: "chrome-extension://ext-id/dashboard.html#ai",
		});
		expect(createdUrls).toEqual([]);
		expect(updatedTabs).toEqual([
			{
				id: 55,
				props: { url: "chrome-extension://ext-id/dashboard.html#ai", active: true },
			},
		]);
		expect(focusedWindows).toEqual([{ id: 7, info: { focused: true } }]);
	});

	it("falls back to chrome.tabs.create if focusing the existing Dashboard window fails", async () => {
		const createdUrls: string[] = [];

		const deps: DashboardHandoffChromeApi = {
			runtime: {
				getURL: (path) => `chrome-extension://ext-id/${path}`,
			},
			tabs: {
				query: async () => [
					{
						id: 55,
						windowId: 7,
						url: "chrome-extension://ext-id/dashboard.html#profile",
					} as chrome.tabs.Tab,
				],
				update: async (id) => ({ id }) as chrome.tabs.Tab,
				create: async ({ url }) => {
					if (url) createdUrls.push(url);
					return { id: 101, url } as chrome.tabs.Tab;
				},
			},
			windows: {
				update: async () => {
					throw new Error("Window not found");
				},
			},
		};

		const result = await openOrFocusDashboard({ section: "onboarding" }, deps);

		expect(result.ok).toBe(true);
		expect(result.reused).toBe(false);
		expect(createdUrls).toEqual(["chrome-extension://ext-id/dashboard.html#onboarding"]);
	});
});

describe("background OPEN_DASHBOARD handler", () => {
	const origChrome = (globalThis as Record<string, unknown>).chrome;

	afterEach(() => {
		(globalThis as Record<string, unknown>).chrome = origChrome;
	});

	it("reuses an open Dashboard tab for authorized content script OPEN_DASHBOARD messages and blocks unauthorized senders", async () => {
		const updatedTabs: Array<{ id: number; props: chrome.tabs.UpdateProperties }> = [];
		const focusedWindows: number[] = [];
		const createdUrls: string[] = [];

		(globalThis as Record<string, unknown>).chrome = {
			runtime: {
				id: "ext-id",
				getURL: (path: string) => `chrome-extension://ext-id/${path}`,
				onInstalled: { addListener: () => {} },
				onStartup: { addListener: () => {} },
				onConnect: { addListener: () => {} },
				onMessage: { addListener: () => {} },
			},
			storage: {
				local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
				session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
				onChanged: { addListener: () => {} },
			},
			permissions: {
				onAdded: { addListener: () => {} },
				onRemoved: { addListener: () => {} },
			},
			tabs: {
				query: async () => [
					{
						id: 77,
						windowId: 3,
						url: "chrome-extension://ext-id/dashboard.html#profile",
					},
				],
				update: async (id: number, props: chrome.tabs.UpdateProperties) => {
					updatedTabs.push({ id, props });
					return { id };
				},
				create: async ({ url }: { url: string }) => {
					createdUrls.push(url);
					return { id: 88, url };
				},
				onUpdated: { addListener: () => {} },
				onRemoved: { addListener: () => {} },
			},
			windows: {
				update: async (id: number) => {
					focusedWindows.push(id);
					return { id };
				},
			},
			alarms: {
				onAlarm: { addListener: () => {} },
			},
			commands: {
				onCommand: { addListener: () => {} },
			},
			sidePanel: {
				setPanelBehavior: async () => {},
			},
		};

		const { handleBackgroundMessage } = await import("../../src/entrypoints/background");

		// Unauthorized sender is still rejected
		const unauthorizedRes = await new Promise<unknown>((resolve) => {
			handleBackgroundMessage(
				{ type: "OPEN_DASHBOARD", section: "ai" },
				{ id: "other-extension" } as chrome.runtime.MessageSender,
				resolve,
			);
		});
		expect(unauthorizedRes).toEqual({ ok: false, error: "Unauthorized message sender." });

		// Authorized content script sender reuses the existing Dashboard tab
		const authorizedRes = await new Promise<unknown>((resolve) => {
			handleBackgroundMessage(
				{ type: "OPEN_DASHBOARD", section: "profile", sectionId: "workAuthorization" },
				{
					id: "ext-id",
					tab: { id: 12 },
					url: "https://boards.greenhouse.io/acme/jobs/123",
				} as chrome.runtime.MessageSender,
				resolve,
			);
		});

		expect(authorizedRes).toEqual({ ok: true, reused: true });
		expect(createdUrls).toEqual([]);
		expect(updatedTabs).toEqual([
			{
				id: 77,
				props: {
					url: "chrome-extension://ext-id/dashboard.html#profile?focus=workAuthorization",
					active: true,
				},
			},
		]);
		expect(focusedWindows).toEqual([3]);
	});
});

describe("UI handoff: ProfileForm, DashboardApp, and SidePanelApp", () => {
	let happyWindow: Window;
	let container: HTMLDivElement;
	let root: Root | null = null;
	let createRootFn: typeof import("react-dom/client").createRoot;

	const savedGlobals: Record<string, unknown> = {};
	const globalKeys = [
		"window",
		"document",
		"HTMLElement",
		"HTMLInputElement",
		"HTMLButtonElement",
		"HTMLTextAreaElement",
		"HTMLSelectElement",
		"Element",
		"Node",
		"Event",
		"CustomEvent",
		"MouseEvent",
		"FocusEvent",
		"KeyboardEvent",
		"navigator",
		"chrome",
		"IS_REACT_ACT_ENVIRONMENT",
	] as const;

	const origGetProfile = localStore.getProfile.bind(localStore);
	const origGetDictionary = localStore.getDictionary.bind(localStore);
	const origGetHistory = localStore.getHistory.bind(localStore);
	const origGetSettings = localStore.getSettings.bind(localStore);
	const origListQuarantines = localStore.listQuarantines.bind(localStore);
	const origSetProfile = localStore.setProfile.bind(localStore);

	const flushMicrotasks = async (ticks = 6) => {
		for (let i = 0; i < ticks; i++) {
			await act(async () => {
				await Promise.resolve();
			});
		}
	};

	beforeEach(async () => {
		for (const key of globalKeys) {
			savedGlobals[key] = (globalThis as Record<string, unknown>)[key];
		}

		happyWindow = new Window({ url: "http://localhost/dashboard.html" });
		Object.assign(globalThis, {
			window: happyWindow,
			document: happyWindow.document,
			HTMLElement: happyWindow.HTMLElement,
			HTMLInputElement: happyWindow.HTMLInputElement,
			HTMLButtonElement: happyWindow.HTMLButtonElement,
			HTMLTextAreaElement: happyWindow.HTMLTextAreaElement,
			HTMLSelectElement: happyWindow.HTMLSelectElement,
			Element: happyWindow.Element,
			Node: happyWindow.Node,
			Event: happyWindow.Event,
			CustomEvent: happyWindow.CustomEvent,
			MouseEvent: happyWindow.MouseEvent,
			FocusEvent: happyWindow.FocusEvent,
			KeyboardEvent: happyWindow.KeyboardEvent,
			navigator: happyWindow.navigator,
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
		localStore.getProfile = origGetProfile;
		localStore.getDictionary = origGetDictionary;
		localStore.getHistory = origGetHistory;
		localStore.getSettings = origGetSettings;
		localStore.listQuarantines = origListQuarantines;
		localStore.setProfile = origSetProfile;

		await happyWindow.close();
		for (const key of globalKeys) {
			if (savedGlobals[key] === undefined) {
				Reflect.deleteProperty(globalThis, key);
			} else {
				(globalThis as Record<string, unknown>)[key] = savedGlobals[key];
			}
		}
	});

	it("ProfileForm focusSection highlights the targeted card, focuses its first control, dismisses on click, and clears on edit", async () => {
		const { ProfileForm } = await import("../../src/features/profile/components/ProfileForm");
		const formRef = createRef<ProfileFormHandle>();
		const profile = CandidateProfileSchema.parse({
			onboardingCompleted: true,
			personal: {
				firstName: "Alex",
				lastName: "Rivera",
				fullName: "Alex Rivera",
				email: "alex@example.com",
				country: "United States",
			},
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<ProfileForm ref={formRef} profile={profile} onSaved={() => {}} />);
		});

		// Focus workAuthorization
		await act(async () => {
			formRef.current?.focusSection("workAuthorization");
		});

		const workAuthCard = container.querySelector<HTMLElement>(
			"#profile-section-work-authorization",
		);
		expect(workAuthCard?.getAttribute("data-highlighted")).toBe("true");
		const cue = container.querySelector<HTMLElement>('[data-testid="profile-section-arrival-cue"]');
		expect(cue?.textContent).toContain("Jumped from checklist");
		expect(cue?.getAttribute("data-section")).toBe("workAuthorization");

		// First interactive control inside Work Authorization is focused, NOT the dismiss button
		const dismissBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Dismiss arrival cue"]',
		);
		expect(dismissBtn).not.toBeNull();
		expect(document.activeElement).not.toBe(dismissBtn);
		expect(workAuthCard?.contains(document.activeElement)).toBe(true);

		// Dismiss button clears the highlight
		await act(async () => {
			dismissBtn?.click();
		});
		expect(workAuthCard?.getAttribute("data-highlighted")).toBeNull();
		expect(container.querySelector('[data-testid="profile-section-arrival-cue"]')).toBeNull();

		// Focus contact and verify editing a field clears the highlight
		await act(async () => {
			formRef.current?.focusSection("contact");
		});
		const contactCard = container.querySelector<HTMLElement>("#profile-section-contact");
		expect(contactCard?.getAttribute("data-highlighted")).toBe("true");

		const firstNameInput = contactCard?.querySelector<HTMLInputElement>(
			'input[data-field-path="personal.firstName"]',
		);
		expect(firstNameInput).not.toBeNull();
		expect(document.activeElement).toBe(firstNameInput ?? null);

		await act(async () => {
			if (firstNameInput) {
				const setter = Object.getOwnPropertyDescriptor(
					happyWindow.HTMLInputElement.prototype,
					"value",
				)?.set;
				setter?.call(firstNameInput, "Jordan");
				firstNameInput.dispatchEvent(new Event("input", { bubbles: true }));
			}
		});
		expect(contactCard?.getAttribute("data-highlighted")).toBeNull();
	});

	it("DashboardApp parses #profile?focus=<sectionId> on load and hashchange while preserving dirty-profile guards", async () => {
		happyWindow.location.hash = "#profile?focus=workAuthorization";

		const profile = CandidateProfileSchema.parse({
			onboardingCompleted: true,
			personal: {
				firstName: "Alex",
				lastName: "Rivera",
				fullName: "Alex Rivera",
				email: "alex@example.com",
				country: "United States",
			},
		});

		localStore.getProfile = async () => profile;
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});
		localStore.listQuarantines = async () => [];

		const { DashboardApp } = await import("../../src/entrypoints/dashboard/DashboardApp");

		root = createRootFn(container);
		await act(async () => {
			root?.render(<DashboardApp />);
		});
		await flushMicrotasks();

		const workAuthCard = container.querySelector<HTMLElement>(
			"#profile-section-work-authorization",
		);
		expect(workAuthCard?.getAttribute("data-highlighted")).toBe("true");
		expect(happyWindow.location.hash).toBe("#profile");

		// Second checklist handoff via hashchange while #profile is already open moves highlight to linksDefaults
		await act(async () => {
			happyWindow.location.hash = "#profile?focus=linksDefaults";
			happyWindow.dispatchEvent(new happyWindow.Event("hashchange"));
		});
		await flushMicrotasks();

		const linksCard = container.querySelector<HTMLElement>("#profile-section-links-defaults");
		expect(linksCard?.getAttribute("data-highlighted")).toBe("true");
		expect(workAuthCard?.getAttribute("data-highlighted")).toBeNull();
		expect(happyWindow.location.hash).toBe("#profile");

		// Dirty the profile form, then trigger hashchange away to #settings -> unsaved modal appears
		const firstNameInput = container.querySelector<HTMLInputElement>(
			'input[data-field-path="personal.firstName"]',
		);
		await act(async () => {
			if (firstNameInput) {
				const setter = Object.getOwnPropertyDescriptor(
					happyWindow.HTMLInputElement.prototype,
					"value",
				)?.set;
				setter?.call(firstNameInput, "EditedName");
				firstNameInput.dispatchEvent(new Event("input", { bubbles: true }));
			}
		});
		await flushMicrotasks();

		await act(async () => {
			happyWindow.location.hash = "#settings";
			happyWindow.dispatchEvent(new happyWindow.Event("hashchange"));
		});
		await flushMicrotasks();

		expect(container.textContent).toContain("Unsaved profile changes");
		expect(happyWindow.location.hash).toBe("#profile");
		expect(firstNameInput?.value).toBe("EditedName");
	});

	it("SidePanelApp forwards ProfileStrengthCard sectionId and reuses an open Dashboard tab", async () => {
		const updatedTabs: Array<{ id: number; props: chrome.tabs.UpdateProperties }> = [];
		const focusedWindows: number[] = [];
		const createdUrls: string[] = [];

		Object.assign(globalThis, {
			chrome: {
				tabs: {
					query: async (queryInfo?: chrome.tabs.QueryInfo) => {
						if (queryInfo?.url) {
							return [
								{
									id: 88,
									windowId: 5,
									url: "chrome-extension://ext-id/dashboard.html#profile",
								},
							];
						}
						return [{ id: 42, url: "https://boards.greenhouse.io/acme/jobs/12345" }];
					},
					update: async (id: number, props: chrome.tabs.UpdateProperties) => {
						updatedTabs.push({ id, props });
						return { id };
					},
					create: async ({ url }: { url: string }) => {
						createdUrls.push(url);
						return { id: 99, url };
					},
					onActivated: { addListener: () => {}, removeListener: () => {} },
					onUpdated: { addListener: () => {}, removeListener: () => {} },
				},
				windows: {
					update: async (id: number) => {
						focusedWindows.push(id);
						return { id };
					},
				},
				runtime: {
					getURL: (path: string) => `chrome-extension://ext-id/${path}`,
					sendMessage: async () => undefined,
					onMessage: { addListener: () => {}, removeListener: () => {} },
				},
				storage: {
					onChanged: { addListener: () => {}, removeListener: () => {} },
				},
			},
		});

		// Profile with contact complete, onboardingCompleted=true, but workAuthorization missing (!canFillProfile)
		const partialProfile = CandidateProfileSchema.parse({
			onboardingCompleted: true,
			personal: {
				firstName: "Alex",
				lastName: "Rivera",
				fullName: "Alex Rivera",
				email: "alex@example.com",
				country: "United States",
			},
		});

		localStore.getProfile = async () => partialProfile;
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});

		const { SidePanelApp } = await import("../../src/entrypoints/sidepanel/SidePanelApp");

		root = createRootFn(container);
		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		const confirmAuthBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Confirm Auth",
		);
		expect(confirmAuthBtn).toBeDefined();

		await act(async () => {
			confirmAuthBtn?.click();
		});
		await flushMicrotasks();

		expect(createdUrls).toEqual([]);
		expect(updatedTabs).toEqual([
			{
				id: 88,
				props: {
					url: "chrome-extension://ext-id/dashboard.html#profile?focus=workAuthorization",
					active: true,
				},
			},
		]);
		expect(focusedWindows).toEqual([5]);
	});
});

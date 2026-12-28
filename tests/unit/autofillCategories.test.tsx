import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { fillForm, getAttentionSummary, getCanonicalFieldCategory } from "../../src/core/engine";
import {
	type FillCompleteMessage,
	FillFrameMessageSchema,
	GetTabCategoryOverridesMessageSchema,
	type PipoMessage,
	type ScanResultMessage,
	SetTabCategoryOverridesMessageSchema,
	SyncTabCategoryOverridesMessageSchema,
} from "../../src/core/messaging/protocol";
import {
	CandidateProfileSchema,
	DEFAULT_AUTOFILL_CATEGORIES,
	DictionaryEntrySchema,
	DictionaryStoreSchema,
	type ExtensionSettings,
	ExtensionSettingsSchema,
	FieldFillOutcomeSchema,
	FrameScanSummarySchema,
	HistoryStoreSchema,
	SCHEMA_VERSION,
} from "../../src/core/schema";
import {
	createLocalStore,
	createMemoryStorageBackend,
	localStore,
	migrateStorageValueWithMetadata,
} from "../../src/core/storage";
import { SidePanelApp, buildFillCompleteToast } from "../../src/entrypoints/sidepanel/SidePanelApp";
import { SettingsView } from "../../src/features/settings/components/SettingsView";

async function flushMicrotasks() {
	await act(async () => {
		await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

function findButtonByText(container: HTMLElement, text: string): HTMLButtonElement {
	const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>("button"));
	const match = buttons.find((b) => b.textContent?.trim() === text);
	if (!match) {
		const available = buttons.map((b) => b.textContent?.trim()).join(", ");
		throw new Error(`Button "${text}" not found. Available: ${available}`);
	}
	return match;
}

describe("Per-category autofill settings, salvage, engine gating, and UI toggles", () => {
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
		HTMLSelectElement: globalThis.HTMLSelectElement,
		HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
		HTMLDialogElement: globalThis.HTMLDialogElement,
		Event: globalThis.Event,
		FocusEvent: globalThis.FocusEvent,
		MouseEvent: globalThis.MouseEvent,
		InputEvent: globalThis.InputEvent,
		KeyboardEvent: globalThis.KeyboardEvent,
		MutationObserver: globalThis.MutationObserver,
		Node: globalThis.Node,
		CSS: globalThis.CSS,
		CSSStyleSheet: globalThis.CSSStyleSheet,
		matchMedia: globalThis.matchMedia,
		chrome: (globalThis as Record<string, unknown>).chrome,
		IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
	};

	const originalLocalStore = {
		getProfile: localStore.getProfile,
		setProfile: localStore.setProfile,
		getDictionary: localStore.getDictionary,
		getHistory: localStore.getHistory,
		getSettings: localStore.getSettings,
		setSettings: localStore.setSettings,
		listQuarantines: localStore.listQuarantines,
	};

	beforeEach(async () => {
		happyWindow = new Window({ url: "https://boards.greenhouse.io/acme/jobs/123" });
		Object.assign(globalThis, {
			window: happyWindow,
			document: happyWindow.document,
			navigator: happyWindow.navigator,
			Element: happyWindow.Element,
			HTMLElement: happyWindow.HTMLElement,
			HTMLInputElement: happyWindow.HTMLInputElement,
			HTMLSelectElement: happyWindow.HTMLSelectElement,
			HTMLTextAreaElement: happyWindow.HTMLTextAreaElement,
			HTMLDialogElement: happyWindow.HTMLDialogElement,
			Event: happyWindow.Event,
			FocusEvent: happyWindow.FocusEvent,
			MouseEvent: happyWindow.MouseEvent,
			InputEvent: happyWindow.InputEvent,
			KeyboardEvent: happyWindow.KeyboardEvent,
			MutationObserver: happyWindow.MutationObserver,
			Node: happyWindow.Node,
			CSS: happyWindow.CSS ?? { escape: (v: string) => v },
			CSSStyleSheet: happyWindow.CSSStyleSheet,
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
		Object.assign(localStore, originalLocalStore);
		Object.assign(globalThis, originalGlobals);
	});

	describe("Schema, protocol, and storage migration", () => {
		it("parses legacy settings without autofillCategories with all five categories enabled and zero quarantines", async () => {
			const backend = createMemoryStorageBackend({
				settings: {
					schemaVersion: SCHEMA_VERSION,
					theme: "dark",
					autoLogOnFill: true,
					showOverlay: true,
					autoSaveAnswers: false,
				},
			});
			const store = createLocalStore(backend);

			const loaded = await store.getSettings();
			const quarantines = await store.listQuarantines();

			expect(loaded.autofillCategories).toEqual({
				contactPersonal: true,
				experienceEducation: true,
				documents: true,
				workAuthEeo: true,
				customQa: true,
			});
			expect(quarantines).toHaveLength(0);
		});

		it("salvages partially invalid autofillCategories without losing valid flags", () => {
			const result = migrateStorageValueWithMetadata("settings", {
				schemaVersion: SCHEMA_VERSION,
				theme: "light",
				autofillCategories: {
					workAuthEeo: false,
					documents: "not-a-boolean",
				},
			});

			expect(result.data.autofillCategories).toEqual({
				contactPersonal: true,
				experienceEducation: true,
				documents: true,
				workAuthEeo: false,
				customQa: true,
			});
			expect(result.issues.some((i) => i.path === "autofillCategories.documents")).toBe(true);
		});

		it("validates optional enabledCategories in FillFrameMessageSchema and tab override sync schemas", () => {
			const parsed = FillFrameMessageSchema.parse({
				type: "FILL_FRAME",
				tabId: 7,
				enabledCategories: { workAuthEeo: false, documents: false },
			});
			expect(parsed.enabledCategories).toEqual({
				workAuthEeo: false,
				documents: false,
			});

			expect(
				GetTabCategoryOverridesMessageSchema.parse({
					type: "GET_TAB_CATEGORY_OVERRIDES",
					tabId: 7,
					url: "https://boards.greenhouse.io/acme/jobs/123",
				}),
			).toEqual({
				type: "GET_TAB_CATEGORY_OVERRIDES",
				tabId: 7,
				url: "https://boards.greenhouse.io/acme/jobs/123",
			});

			expect(
				SetTabCategoryOverridesMessageSchema.parse({
					type: "SET_TAB_CATEGORY_OVERRIDES",
					tabId: 7,
					overrides: { workAuthEeo: false },
				}),
			).toEqual({
				type: "SET_TAB_CATEGORY_OVERRIDES",
				tabId: 7,
				overrides: { workAuthEeo: false },
			});

			expect(
				SyncTabCategoryOverridesMessageSchema.parse({
					type: "SYNC_TAB_CATEGORY_OVERRIDES",
					tabId: 7,
					overrides: null,
				}),
			).toEqual({
				type: "SYNC_TAB_CATEGORY_OVERRIDES",
				tabId: 7,
				overrides: null,
			});
		});

		it("maps location inside repeaters to experienceEducation and personal location to contactPersonal", () => {
			expect(getCanonicalFieldCategory("location", null)).toBe("contactPersonal");
			expect(getCanonicalFieldCategory("location", 0)).toBe("experienceEducation");
			expect(getCanonicalFieldCategory("gender")).toBe("workAuthEeo");
			expect(getCanonicalFieldCategory("resumeFile")).toBe("documents");
			expect(getCanonicalFieldCategory("skills")).toBe("experienceEducation");
		});
	});

	describe("SettingsView Autofill Categories card", () => {
		it("renders five category switches, persists toggles via localStore.setSettings, and resets defaults", async () => {
			const savedSnapshots: ExtensionSettings[] = [];
			localStore.setSettings = async (next) => {
				savedSnapshots.push(next);
			};
			localStore.listQuarantines = async () => [];

			function Wrapper() {
				const [settings, setSettings] = useState<ExtensionSettings>(() =>
					ExtensionSettingsSchema.parse({}),
				);
				return (
					<SettingsView
						settings={settings}
						onSettingsChange={setSettings}
						onDataReloaded={async () => {}}
						quarantines={[]}
					/>
				);
			}

			await act(async () => {
				root = createRootFn(container);
				root.render(<Wrapper />);
			});
			await flushMicrotasks();

			expect(container.textContent).toContain("Autofill Categories");
			const resetBtn = findButtonByText(container, "Reset defaults");
			expect(resetBtn.disabled).toBe(true);

			const labels = Array.from(container.querySelectorAll("label"));
			const eeoLabel = labels.find((l) => l.textContent?.trim() === "Work Authorization & EEO");
			expect(eeoLabel).toBeDefined();
			const eeoSwitchId = eeoLabel?.getAttribute("for");
			expect(eeoSwitchId).toBeTruthy();
			const eeoSwitch = document.getElementById(eeoSwitchId as string) as HTMLButtonElement;
			expect(eeoSwitch.getAttribute("aria-checked")).toBe("true");

			await act(async () => {
				eeoSwitch.click();
			});
			await flushMicrotasks();

			expect(savedSnapshots).toHaveLength(1);
			expect(savedSnapshots[0]?.autofillCategories.workAuthEeo).toBe(false);
			expect(savedSnapshots[0]?.autofillCategories.contactPersonal).toBe(true);
			expect(eeoSwitch.getAttribute("aria-checked")).toBe("false");
			expect(container.textContent).toContain("Settings saved.");
			expect(resetBtn.disabled).toBe(false);

			await act(async () => {
				resetBtn.click();
			});
			await flushMicrotasks();

			expect(savedSnapshots).toHaveLength(2);
			expect(savedSnapshots[1]?.autofillCategories).toEqual(DEFAULT_AUTOFILL_CATEGORIES);
			expect(eeoSwitch.getAttribute("aria-checked")).toBe("true");
			expect(resetBtn.disabled).toBe(true);
		});
	});

	describe("SidePanelApp Autofill Categories drawer", () => {
		it("starts collapsed, overrides FILL_FRAME without mutating Settings, and resets on button or navigation", async () => {
			let activeTab = { id: 42, url: "https://acme.wd1.myworkdayjobs.com/en-US/jobs/1" };
			let onTabUpdatedListener:
				| ((
						id: number,
						changeInfo: { status?: string; url?: string },
						tab: chrome.tabs.Tab,
				  ) => void)
				| null = null;
			const sentFillMessages: PipoMessage[] = [];
			const openedUrls: string[] = [];
			let setSettingsCallCount = 0;

			const profile = CandidateProfileSchema.parse({
				onboardingCompleted: true,
				personal: {
					firstName: "Alex",
					lastName: "Chen",
					email: "alex@example.com",
					phone: "555-0100",
					country: "United States",
				},
				workAuthorization: {
					authorizedInUS: true,
					requiresSponsorship: false,
				},
			});

			localStore.getProfile = async () => profile;
			localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
			localStore.getHistory = async () => HistoryStoreSchema.parse({});
			localStore.getSettings = async () => ExtensionSettingsSchema.parse({});
			localStore.setSettings = async () => {
				setSettingsCallCount += 1;
			};

			const scanSummary = FrameScanSummarySchema.parse({
				frameId: 0,
				url: activeTab.url,
				atsPlatform: "workday",
				company: "Acme Corp",
				role: "Senior Frontend Engineer",
				fieldCount: 4,
				requiredCount: 2,
				fields: [],
			});

			(globalThis as Record<string, unknown>).chrome = {
				tabs: {
					query: async () => [activeTab],
					create: async ({ url }: { url: string }) => {
						openedUrls.push(url);
						return { id: 99, url };
					},
					onActivated: { addListener: () => {}, removeListener: () => {} },
					onUpdated: {
						addListener: (fn: typeof onTabUpdatedListener) => {
							onTabUpdatedListener = fn;
						},
						removeListener: () => {},
					},
				},
				windows: {
					getCurrent: async () => ({ id: 1 }),
				},
				storage: {
					onChanged: { addListener: () => {}, removeListener: () => {} },
				},
				permissions: {
					contains: async () => true,
				},
				runtime: {
					getURL: (path: string) => `chrome-extension://test-id/${path}`,
					onMessage: { addListener: () => {}, removeListener: () => {} },
					connect: () => ({
						postMessage: () => {},
						disconnect: () => {},
						onMessage: { addListener: () => {} },
					}),
					sendMessage: async (msg: PipoMessage) => {
						if (msg.type === "SCAN_FRAME") {
							return { type: "SCAN_RESULT", tabId: activeTab.id, summary: scanSummary };
						}
						if (msg.type === "FILL_FRAME") {
							sentFillMessages.push(msg);
							return {
								type: "FILL_COMPLETE",
								tabId: activeTab.id,
								frameId: 0,
								filledCount: 2,
								totalCount: 4,
								missingFields: [],
								outcomes: [],
								cancelled: false,
								hasCaptcha: false,
								hasLoginWall: false,
								blockedByGate: false,
							} as FillCompleteMessage;
						}
						return undefined;
					},
				},
			};

			await act(async () => {
				root = createRootFn(container);
				root.render(<SidePanelApp />);
			});
			await flushMicrotasks();

			const drawerSection = container.querySelector('section[aria-label="Autofill Categories"]');
			expect(drawerSection).not.toBeNull();
			const toggleHeader = drawerSection?.querySelector(
				"button[aria-expanded]",
			) as HTMLButtonElement;
			expect(toggleHeader.getAttribute("aria-expanded")).toBe("false");
			expect(toggleHeader.textContent).toContain("5 of 5 active");
			expect(drawerSection?.querySelectorAll('[role="switch"]')).toHaveLength(0);

			// Expand drawer
			await act(async () => {
				toggleHeader.click();
			});
			await flushMicrotasks();

			expect(toggleHeader.getAttribute("aria-expanded")).toBe("true");
			expect(drawerSection?.textContent).toContain(
				"Tab overrides apply to Fill Page, Alt+Shift+F, and overlay.",
			);
			expect(drawerSection?.textContent).toContain("Includes Workday repeaters");
			const expSwitch = drawerSection?.querySelector(
				'button[role="switch"][aria-label="Work Experience & Education"]',
			) as HTMLButtonElement;
			const docSwitch = drawerSection?.querySelector(
				'button[role="switch"][aria-label="Resume & Cover Letter"]',
			) as HTMLButtonElement;
			expect(expSwitch.getAttribute("aria-checked")).toBe("true");
			expect(docSwitch.getAttribute("aria-checked")).toBe("true");

			// Toggle two categories off
			await act(async () => {
				expSwitch.click();
				docSwitch.click();
			});
			await flushMicrotasks();

			expect(toggleHeader.textContent).toContain("3 of 5 active · Custom");
			expect(setSettingsCallCount).toBe(0);

			// Click Fill Page -> verifies FILL_FRAME carries per-run enabledCategories
			const fillPageBtn = findButtonByText(container, "Fill Page");
			await act(async () => {
				fillPageBtn.click();
			});
			await flushMicrotasks();

			expect(sentFillMessages).toHaveLength(1);
			expect(sentFillMessages[0]).toMatchObject({
				type: "FILL_FRAME",
				enabledCategories: {
					contactPersonal: true,
					experienceEducation: false,
					documents: false,
					workAuthEeo: true,
					customQa: true,
				},
			});
			expect(setSettingsCallCount).toBe(0);

			// Settings link opens dashboard#settings
			const settingsLink = findButtonByText(drawerSection as HTMLElement, "Settings");
			await act(async () => {
				settingsLink.click();
			});
			expect(openedUrls).toContain("chrome-extension://test-id/dashboard.html#settings");

			// Reset to defaults restores toggles without mutating settings
			const resetBtn = findButtonByText(drawerSection as HTMLElement, "Reset to defaults");
			await act(async () => {
				resetBtn.click();
			});
			await flushMicrotasks();
			expect(toggleHeader.textContent).toContain("5 of 5 active");
			expect(setSettingsCallCount).toBe(0);

			// Toggle off again, then navigate to a new job URL -> overrides reset automatically
			await act(async () => {
				docSwitch.click();
			});
			await flushMicrotasks();
			expect(toggleHeader.textContent).toContain("4 of 5 active · Custom");

			activeTab = { id: 42, url: "https://acme.wd1.myworkdayjobs.com/en-US/jobs/2" };
			await act(async () => {
				onTabUpdatedListener?.(42, { status: "complete", url: activeTab.url }, {
					active: true,
					id: 42,
					url: activeTab.url,
				} as chrome.tabs.Tab);
			});
			await flushMicrotasks();

			expect(toggleHeader.textContent).toContain("5 of 5 active");
		});

		it("hydrates per-tab overrides on load, toggles via clickable labels, disables Fill Page at 0 active with inline recovery, and guards buildFillCompleteToast", async () => {
			const activeTab = { id: 55, url: "https://boards.greenhouse.io/acme/jobs/777" };
			const setOverrideCalls: Array<{ tabId: number; overrides: Record<string, boolean> | null }> =
				[];
			let fillFrameCalls = 0;

			const profile = CandidateProfileSchema.parse({
				onboardingCompleted: true,
				personal: {
					firstName: "Alex",
					lastName: "Chen",
					email: "alex@example.com",
					phone: "555-0100",
					country: "United States",
				},
				workAuthorization: {
					authorizedInUS: true,
					requiresSponsorship: false,
				},
			});

			localStore.getProfile = async () => profile;
			localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
			localStore.getHistory = async () => HistoryStoreSchema.parse({});
			localStore.getSettings = async () => ExtensionSettingsSchema.parse({});

			const scanSummary = FrameScanSummarySchema.parse({
				frameId: 0,
				url: activeTab.url,
				atsPlatform: "greenhouse",
				company: "Acme Corp",
				role: "Senior Frontend Engineer",
				fieldCount: 5,
				requiredCount: 2,
				fields: [],
			});

			(globalThis as Record<string, unknown>).chrome = {
				tabs: {
					query: async () => [activeTab],
					onActivated: { addListener: () => {}, removeListener: () => {} },
					onUpdated: { addListener: () => {}, removeListener: () => {} },
				},
				windows: {
					getCurrent: async () => ({ id: 1 }),
				},
				storage: {
					onChanged: { addListener: () => {}, removeListener: () => {} },
				},
				permissions: {
					contains: async () => true,
				},
				runtime: {
					getURL: (path: string) => `chrome-extension://test-id/${path}`,
					onMessage: { addListener: () => {}, removeListener: () => {} },
					connect: () => ({
						postMessage: () => {},
						disconnect: () => {},
						onMessage: { addListener: () => {} },
					}),
					sendMessage: async (msg: PipoMessage) => {
						if (msg.type === "GET_TAB_CATEGORY_OVERRIDES") {
							return {
								ok: true,
								overrides: { workAuthEeo: false, documents: false },
							};
						}
						if (msg.type === "SET_TAB_CATEGORY_OVERRIDES") {
							setOverrideCalls.push({
								tabId: msg.tabId,
								overrides: msg.overrides as Record<string, boolean> | null,
							});
							return { ok: true, overrides: msg.overrides };
						}
						if (msg.type === "SCAN_FRAME") {
							return { type: "SCAN_RESULT", tabId: activeTab.id, summary: scanSummary };
						}
						if (msg.type === "FILL_FRAME") {
							fillFrameCalls += 1;
							return undefined;
						}
						return undefined;
					},
				},
			};

			await act(async () => {
				root = createRootFn(container);
				root.render(<SidePanelApp />);
			});
			await flushMicrotasks();

			const drawerSection = container.querySelector('section[aria-label="Autofill Categories"]');
			const toggleHeader = drawerSection?.querySelector(
				"button[aria-expanded]",
			) as HTMLButtonElement;
			// Hydrated while collapsed -> shows Custom badge immediately
			expect(toggleHeader.getAttribute("aria-expanded")).toBe("false");
			expect(toggleHeader.textContent).toContain("3 of 5 active · Custom");

			// Expand drawer and toggle remaining 3 categories off by clicking their <label> elements
			await act(async () => {
				toggleHeader.click();
			});
			await flushMicrotasks();

			const labels = Array.from(drawerSection?.querySelectorAll("label") ?? []);
			expect(labels).toHaveLength(5);
			for (const labelText of [
				"Contact & Personal",
				"Work Experience & Education",
				"Custom Q&A Dictionary",
			]) {
				const labelEl = labels.find((l) => l.textContent?.includes(labelText));
				expect(labelEl).toBeDefined();
				const switchId = labelEl?.getAttribute("for");
				expect(switchId).toBeTruthy();
				const switchBtn = document.getElementById(switchId as string) as HTMLButtonElement;
				expect(switchBtn.getAttribute("aria-checked")).toBe("true");
				await act(async () => {
					labelEl?.click();
				});
				await flushMicrotasks();
				expect(switchBtn.getAttribute("aria-checked")).toBe("false");
			}

			expect(toggleHeader.textContent).toContain("0 of 5 active");
			expect(setOverrideCalls.length).toBeGreaterThanOrEqual(3);

			// Fill Page button must be disabled and show inline recovery cue
			const fillPageBtn = findButtonByText(container, "Fill Page");
			expect(fillPageBtn.disabled).toBe(true);
			expect(container.textContent).toContain(
				"At least one category is required to fill this page.",
			);
			expect(fillFrameCalls).toBe(0);

			// Clicking inline Reset to defaults restores all 5 categories and re-enables Fill Page
			const statusBox = container.querySelector("output");
			const inlineResetBtn = findButtonByText(statusBox as HTMLElement, "Reset to defaults");
			await act(async () => {
				inlineResetBtn.click();
			});
			await flushMicrotasks();

			expect(toggleHeader.textContent).toContain("5 of 5 active");
			expect(fillPageBtn.disabled).toBe(false);
			expect(setOverrideCalls.at(-1)?.overrides).toBeNull();

			// buildFillCompleteToast must not blame Profile or Dictionary when 0 categories are active
			const zeroCategoryToast = buildFillCompleteToast(
				{
					type: "FILL_COMPLETE",
					frameId: 0,
					filledCount: 0,
					totalCount: 5,
					missingFields: [],
					cancelled: false,
					hasCaptcha: false,
					hasLoginWall: false,
					blockedByGate: false,
				},
				{ activeCategoryCount: 0 },
			);
			expect(zeroCategoryToast.message).toContain("all autofill categories are turned off");
			expect(zeroCategoryToast.message).not.toContain("Profile or Dictionary");
		});
	});

	describe("fillForm category gating", () => {
		const testProfile = CandidateProfileSchema.parse({
			onboardingCompleted: true,
			personal: {
				firstName: "Jane",
				lastName: "Doe",
				email: "jane@example.com",
				phone: "555-1234",
				country: "United States",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
			eeo: {
				gender: "Female",
				veteranStatus: "I am not a protected veteran",
			},
			experience: [
				{
					id: "exp-1",
					company: "Acme Corp",
					title: "Staff Engineer",
					location: "San Francisco, CA",
					startDate: "2022-01",
					endDate: "",
					current: true,
					summary: "Built systems",
					bullets: [],
				},
				{
					id: "exp-2",
					company: "Beta Labs",
					title: "Senior Engineer",
					location: "Seattle, WA",
					startDate: "2019-01",
					endDate: "2021-12",
					current: false,
					summary: "Led team",
					bullets: [],
				},
			],
			education: [
				{
					id: "edu-1",
					school: "State University",
					degree: "BS",
					fieldOfStudy: "Computer Science",
					startDate: "2015-09",
					endDate: "2019-05",
					gpa: "3.9",
				},
			],
			skills: ["TypeScript", "React"],
		});

		const testDictionary = [
			{
				id: "dict-1",
				label: "Why do you want to work here?",
				normalizedLabel: "why do you want to work here",
				answerValue: "I love building developer tools.",
				fieldType: "textarea" as const,
				keywords: ["why", "work", "here"],
				usageCount: 1,
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			},
		];

		it("skips workAuthEeo, customQa, and documents fields and omits them from missingFields", async () => {
			document.body.innerHTML = `
				<form>
					<label for="first_name">First Name</label>
					<input id="first_name" name="first_name" type="text" required />

					<label for="gender">Gender</label>
					<select id="gender" name="gender" required>
						<option value="">Select...</option>
						<option value="Female">Female</option>
						<option value="Male">Male</option>
					</select>

					<label for="why_here">Why do you want to work here?</label>
					<textarea id="why_here" name="why_here" required></textarea>

					<label for="resume">Resume</label>
					<input id="resume" name="resume" type="file" required />
				</form>
			`;

			const result = await fillForm(document, "https://boards.greenhouse.io/acme/jobs/123", {
				profile: testProfile,
				dictionary: testDictionary,
				resumeFile: {
					fileName: "resume.pdf",
					mimeType: "application/pdf",
					base64Chunks: [btoa("%PDF-1.4\n")],
				},
				enabledCategories: {
					contactPersonal: true,
					experienceEducation: true,
					documents: false,
					workAuthEeo: false,
					customQa: false,
				},
				delayRangeMs: [0, 0],
				applyHighlights: false,
				scrollToFirstMissing: false,
			});

			const firstNameInput = document.getElementById("first_name") as HTMLInputElement;
			const genderSelect = document.getElementById("gender") as HTMLSelectElement;
			const whyTextarea = document.getElementById("why_here") as HTMLTextAreaElement;
			const resumeInput = document.getElementById("resume") as HTMLInputElement;

			expect(firstNameInput.value).toBe("Jane");
			expect(genderSelect.value).toBe("");
			expect(whyTextarea.value).toBe("");
			expect(resumeInput.files?.length ?? 0).toBe(0);

			const skippedOutcomes = result.outcomes.filter(
				(o) => o.status === "skipped" && o.source === "none",
			);
			expect(skippedOutcomes.map((o) => o.label)).toEqual(
				expect.arrayContaining(["Gender", "Why do you want to work here?", "Resume"]),
			);
			expect(result.missingFields).toHaveLength(0);
		});

		it("skips expandWorkdayRepeaters and experience/education/skills fields when experienceEducation is false", async () => {
			let addButtonClicks = 0;
			document.body.innerHTML = `
				<form>
					<label for="wd-first">First Name</label>
					<input id="wd-first" data-automation-id="legalNameSection_firstName" type="text" required />

					<div data-automation-id="workExperienceSection">
						<div data-automation-id="workExperience-1">
							<label for="wd-title">Job Title</label>
							<input id="wd-title" data-automation-id="jobTitle" type="text" required />
							<label for="wd-company">Company</label>
							<input id="wd-company" data-automation-id="company" type="text" required />
						</div>
						<button type="button" id="add-exp" data-automation-id="Add Another">Add Another</button>
					</div>

					<div data-automation-id="educationSection">
						<div data-automation-id="education-1">
							<label for="wd-school">School</label>
							<input id="wd-school" data-automation-id="school" type="text" required />
						</div>
					</div>

					<label for="wd-skills">Skills</label>
					<input id="wd-skills" name="skills" type="text" required />
				</form>
			`;
			document.getElementById("add-exp")?.addEventListener("click", () => {
				addButtonClicks += 1;
			});

			const result = await fillForm(
				document,
				"https://acme.wd1.myworkdayjobs.com/en-US/Careers/job/Engineer/apply",
				{
					profile: testProfile,
					enabledCategories: {
						contactPersonal: true,
						experienceEducation: false,
						documents: true,
						workAuthEeo: true,
						customQa: true,
					},
					delayRangeMs: [0, 0],
					repeaterTimeoutMs: 50,
					applyHighlights: false,
					scrollToFirstMissing: false,
				},
			);

			expect(addButtonClicks).toBe(0);
			expect((document.getElementById("wd-first") as HTMLInputElement).value).toBe("Jane");
			expect((document.getElementById("wd-title") as HTMLInputElement).value).toBe("");
			expect((document.getElementById("wd-company") as HTMLInputElement).value).toBe("");
			expect((document.getElementById("wd-school") as HTMLInputElement).value).toBe("");
			expect((document.getElementById("wd-skills") as HTMLInputElement).value).toBe("");
			expect(result.missingFields).toHaveLength(0);
		});
	});

	describe("content.ts handleFillFrame documents gate", () => {
		it("performs zero GET_RESUME_FILE calls and emits no missing-resume warnings when documents is false", async () => {
			document.body.innerHTML = `
				<form>
					<label for="first_name">First Name</label>
					<input id="first_name" name="first_name" type="text" required />
					<label for="resume">Resume</label>
					<input id="resume" name="resume" type="file" required />
				</form>
			`;

			let contentOnMessage:
				| ((
						msg: PipoMessage,
						sender: chrome.runtime.MessageSender,
						sendResponse: (res?: unknown) => void,
				  ) => boolean | undefined)
				| null = null;
			const sentMessages: PipoMessage[] = [];

			(globalThis as Record<string, unknown>).chrome = {
				runtime: {
					id: "test-ext",
					onMessage: {
						addListener: (fn: typeof contentOnMessage) => {
							contentOnMessage = fn;
						},
						removeListener: () => {},
					},
					sendMessage: async (msg: PipoMessage) => {
						sentMessages.push(msg);
						return undefined;
					},
				},
				storage: {
					onChanged: { addListener: () => {}, removeListener: () => {} },
				},
			};

			localStore.getProfile = async () =>
				CandidateProfileSchema.parse({
					onboardingCompleted: true,
					personal: {
						firstName: "Jane",
						lastName: "Doe",
						email: "jane@example.com",
						phone: "555-1234",
						country: "United States",
					},
					workAuthorization: {
						authorizedInUS: true,
						requiresSponsorship: false,
					},
					variants: [
						{
							id: "v1",
							name: "Default",
							fileName: "jane.pdf",
							blobKey: "blob-1",
							coverLetterFileName: "cover.pdf",
							coverLetterBlobKey: "blob-cover-1",
							createdAt: "2026-01-01T00:00:00.000Z",
							updatedAt: "2026-01-01T00:00:00.000Z",
						},
					],
				});
			localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
			localStore.getSettings = async () =>
				ExtensionSettingsSchema.parse({
					showOverlay: false,
					autoLogOnFill: false,
				});

			(window as unknown as Record<string, unknown>).__PIPOAPPLY_CONTENT_INITIALIZED__ = undefined;
			const { initContentScript } = await import("../../src/entrypoints/content");
			initContentScript();
			expect(contentOnMessage).not.toBeNull();

			const fillResponse = await new Promise<FillCompleteMessage>((resolve) => {
				contentOnMessage?.(
					{
						type: "FILL_FRAME",
						tabId: 88,
						frameId: 0,
						variantId: "v1",
						overwriteExisting: false,
						replaceDocuments: false,
						enabledCategories: { documents: false },
					},
					{},
					(res) => resolve(res as FillCompleteMessage),
				);
			});

			expect(fillResponse.type).toBe("FILL_COMPLETE");
			expect(fillResponse.error).toBeUndefined();
			expect(fillResponse.filledCount).toBe(1);
			expect(sentMessages.some((m) => m.type === "GET_RESUME_FILE")).toBe(false);
			expect(fillResponse.warnings ?? []).toHaveLength(0);
			expect(fillResponse.missingFields).toHaveLength(0);
			expect((document.getElementById("first_name") as HTMLInputElement).value).toBe("Jane");
			expect((document.getElementById("resume") as HTMLInputElement).files?.length ?? 0).toBe(0);
		});

		it("syncs per-tab overrides via SYNC_TAB_CATEGORY_OVERRIDES and honors/blocks zero-category runs", async () => {
			document.body.innerHTML = `
				<form>
					<label for="first_name">First Name</label>
					<input id="first_name" name="first_name" type="text" required />
					<label for="gender">Gender</label>
					<select id="gender" name="gender" required>
						<option value="">Select...</option>
						<option value="Female">Female</option>
						<option value="Male">Male</option>
					</select>
				</form>
			`;

			let contentOnMessage:
				| ((
						msg: PipoMessage,
						sender: chrome.runtime.MessageSender,
						sendResponse: (res?: unknown) => void,
				  ) => boolean | undefined)
				| null = null;
			const sentMessages: PipoMessage[] = [];

			(globalThis as Record<string, unknown>).chrome = {
				runtime: {
					id: "test-ext",
					onMessage: {
						addListener: (fn: typeof contentOnMessage) => {
							contentOnMessage = fn;
						},
						removeListener: () => {},
					},
					sendMessage: async (msg: PipoMessage) => {
						sentMessages.push(msg);
						return undefined;
					},
				},
				storage: {
					onChanged: { addListener: () => {}, removeListener: () => {} },
				},
			};

			localStore.getProfile = async () =>
				CandidateProfileSchema.parse({
					onboardingCompleted: true,
					personal: {
						firstName: "Jane",
						lastName: "Doe",
						email: "jane@example.com",
						phone: "555-1234",
						country: "United States",
					},
					eeo: {
						gender: "Female",
					},
					workAuthorization: {
						authorizedInUS: true,
						requiresSponsorship: false,
					},
				});
			localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
			localStore.getSettings = async () =>
				ExtensionSettingsSchema.parse({
					showOverlay: false,
					autoLogOnFill: false,
				});

			(window as unknown as Record<string, unknown>).__PIPOAPPLY_CONTENT_INITIALIZED__ = undefined;
			const { initContentScript } = await import("../../src/entrypoints/content");
			initContentScript();
			expect(contentOnMessage).not.toBeNull();

			// Push synced override turning off workAuthEeo
			const syncRes = await new Promise<{ ok?: boolean }>((resolve) => {
				contentOnMessage?.(
					{
						type: "SYNC_TAB_CATEGORY_OVERRIDES",
						tabId: 88,
						overrides: { workAuthEeo: false },
					},
					{},
					(res) => resolve(res as { ok?: boolean }),
				);
			});
			expect(syncRes.ok).toBe(true);

			// FILL_FRAME without explicit enabledCategories must still honor syncedCategoryOverrides
			const fillResponse = await new Promise<FillCompleteMessage>((resolve) => {
				contentOnMessage?.(
					{
						type: "FILL_FRAME",
						tabId: 88,
						frameId: 0,
						variantId: null,
						overwriteExisting: false,
						replaceDocuments: false,
					},
					{},
					(res) => resolve(res as FillCompleteMessage),
				);
			});

			expect(fillResponse.filledCount).toBe(1);
			expect((document.getElementById("first_name") as HTMLInputElement).value).toBe("Jane");
			expect((document.getElementById("gender") as HTMLSelectElement).value).toBe("");

			// Push synced overrides turning off ALL five categories -> blocked before fillForm runs
			await new Promise<void>((resolve) => {
				contentOnMessage?.(
					{
						type: "SYNC_TAB_CATEGORY_OVERRIDES",
						tabId: 88,
						overrides: {
							contactPersonal: false,
							experienceEducation: false,
							documents: false,
							workAuthEeo: false,
							customQa: false,
						},
					},
					{},
					() => resolve(),
				);
			});

			const blockedResponse = await new Promise<FillCompleteMessage>((resolve) => {
				contentOnMessage?.(
					{
						type: "FILL_FRAME",
						tabId: 88,
						frameId: 0,
						variantId: null,
						overwriteExisting: false,
						replaceDocuments: false,
					},
					{},
					(res) => resolve(res as FillCompleteMessage),
				);
			});

			expect(blockedResponse.filledCount).toBe(0);
			expect(blockedResponse.error).toContain("enable at least one category");
		});

		it("replays step 2+ continuations with live SYNC_TAB_CATEGORY_OVERRIDES and falls back to settings when cleared", async () => {
			document.body.innerHTML = `
				<form id="wizard-form">
					<label for="first_name">First Name</label>
					<input id="first_name" name="first_name" type="text" required />
				</form>
			`;

			let contentOnMessage:
				| ((
						msg: PipoMessage,
						sender: chrome.runtime.MessageSender,
						sendResponse: (res?: unknown) => void,
				  ) => boolean | undefined)
				| null = null;
			const sentMessages: PipoMessage[] = [];
			let fillCompleteResolvers: Array<(msg: FillCompleteMessage) => void> = [];

			const waitForNextFillComplete = (): Promise<FillCompleteMessage> =>
				new Promise<FillCompleteMessage>((resolve, reject) => {
					const timer = setTimeout(() => {
						reject(new Error("Timed out waiting for continuation FILL_COMPLETE"));
					}, 3000);
					fillCompleteResolvers.push((msg) => {
						clearTimeout(timer);
						resolve(msg);
					});
				});

			(globalThis as Record<string, unknown>).chrome = {
				runtime: {
					id: "test-ext",
					onMessage: {
						addListener: (fn: typeof contentOnMessage) => {
							contentOnMessage = fn;
						},
						removeListener: () => {},
					},
					sendMessage: async (msg: PipoMessage) => {
						sentMessages.push(msg);
						if (msg.type === "FILL_COMPLETE" && fillCompleteResolvers.length > 0) {
							const next = fillCompleteResolvers.shift();
							next?.(msg);
						}
						return undefined;
					},
				},
				storage: {
					onChanged: { addListener: () => {}, removeListener: () => {} },
				},
			};

			localStore.getProfile = async () =>
				CandidateProfileSchema.parse({
					onboardingCompleted: true,
					personal: {
						firstName: "Jane",
						lastName: "Doe",
						email: "jane@example.com",
						phone: "555-1234",
						country: "United States",
					},
					eeo: {
						gender: "Female",
					},
					workAuthorization: {
						authorizedInUS: true,
						requiresSponsorship: false,
					},
				});
			localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
			localStore.getSettings = async () =>
				ExtensionSettingsSchema.parse({
					showOverlay: false,
					autoLogOnFill: false,
				});

			(window as unknown as Record<string, unknown>).__PIPOAPPLY_CONTENT_INITIALIZED__ = undefined;
			const { initContentScript } = await import("../../src/entrypoints/content");
			initContentScript();
			expect(contentOnMessage).not.toBeNull();

			try {
				// Step 1: Side Panel sends explicit all-true enabledCategories snapshot
				const step1Response = await new Promise<FillCompleteMessage>((resolve) => {
					contentOnMessage?.(
						{
							type: "FILL_FRAME",
							tabId: 88,
							frameId: 0,
							variantId: "v1",
							overwriteExisting: false,
							replaceDocuments: false,
							enabledCategories: {
								contactPersonal: true,
								experienceEducation: true,
								documents: true,
								workAuthEeo: true,
								customQa: true,
							},
						},
						{},
						(res) => resolve(res as FillCompleteMessage),
					);
				});
				expect(step1Response.filledCount).toBe(1);
				expect((document.getElementById("first_name") as HTMLInputElement).value).toBe("Jane");

				// Mid-application: user disables workAuthEeo before step 2 mounts
				await new Promise<void>((resolve) => {
					contentOnMessage?.(
						{
							type: "SYNC_TAB_CATEGORY_OVERRIDES",
							tabId: 88,
							overrides: { workAuthEeo: false },
						},
						{},
						() => resolve(),
					);
				});

				// Step 2 mounts via SPA DOM mutation -> continuation must honor live workAuthEeo: false
				const step2Promise = waitForNextFillComplete();
				document.body.innerHTML = `
					<form id="wizard-form-step-2">
						<label for="email">Email</label>
						<input id="email" name="email" type="email" required />
						<label for="gender">Gender</label>
						<select id="gender" name="gender" required>
							<option value="">Select...</option>
							<option value="Female">Female</option>
							<option value="Male">Male</option>
						</select>
					</form>
				`;
				const step2Complete = await step2Promise;
				expect(step2Complete.filledCount).toBe(1);
				expect((document.getElementById("email") as HTMLInputElement).value).toBe(
					"jane@example.com",
				);
				expect((document.getElementById("gender") as HTMLSelectElement).value).toBe("");

				// Clear overrides via null -> step 3 continuation must fall back to settings.autofillCategories (workAuthEeo: true)
				await new Promise<void>((resolve) => {
					contentOnMessage?.(
						{
							type: "SYNC_TAB_CATEGORY_OVERRIDES",
							tabId: 88,
							overrides: null,
						},
						{},
						() => resolve(),
					);
				});

				const step3Promise = waitForNextFillComplete();
				document.body.innerHTML = `
					<form id="wizard-form-step-3">
						<label for="phone">Phone</label>
						<input id="phone" name="phone" type="tel" required />
						<label for="gender_step3">Gender</label>
						<select id="gender_step3" name="gender_step3" required>
							<option value="">Select...</option>
							<option value="Female">Female</option>
							<option value="Male">Male</option>
						</select>
					</form>
				`;
				const step3Complete = await step3Promise;
				expect(step3Complete.filledCount).toBe(2);
				expect((document.getElementById("phone") as HTMLInputElement).value).toBe("555-1234");
				expect((document.getElementById("gender_step3") as HTMLSelectElement).value).toBe("Female");

				// Disabling all 5 categories via SYNC_TAB_CATEGORY_OVERRIDES blocks step 4 continuation
				await new Promise<void>((resolve) => {
					contentOnMessage?.(
						{
							type: "SYNC_TAB_CATEGORY_OVERRIDES",
							tabId: 88,
							overrides: {
								contactPersonal: false,
								experienceEducation: false,
								documents: false,
								workAuthEeo: false,
								customQa: false,
							},
						},
						{},
						() => resolve(),
					);
				});

				const step4Promise = waitForNextFillComplete();
				document.body.innerHTML = `
					<form id="wizard-form-step-4">
						<label for="last_name">Last Name</label>
						<input id="last_name" name="last_name" type="text" required />
					</form>
				`;
				const step4Complete = await step4Promise;
				expect(step4Complete.filledCount).toBe(0);
				expect(step4Complete.error).toContain("enable at least one category");
				expect((document.getElementById("last_name") as HTMLInputElement).value).toBe("");
			} finally {
				fillCompleteResolvers = [];
				window.dispatchEvent(new window.Event("pagehide"));
			}
		});
	});

	describe("background.ts per-tab category override sync, lifecycle, and Alt+Shift+F command", () => {
		it("persists overrides in session storage, preserves on hash navigation, clears on non-hash navigation/tab removal, and enforces Alt+Shift+F", async () => {
			const sessionData: Record<string, unknown> = {};
			const sentTabMessages: Array<{ tabId: number; message: unknown; frameId?: number }> = [];

			localStore.getProfile = async () =>
				CandidateProfileSchema.parse({
					onboardingCompleted: true,
					personal: {
						firstName: "Jane",
						lastName: "Doe",
						email: "jane@example.com",
						phone: "555-1234",
						country: "United States",
					},
					workAuthorization: {
						authorizedInUS: true,
						requiresSponsorship: false,
					},
				});
			localStore.getSettings = async () => ExtensionSettingsSchema.parse({});

			(globalThis as Record<string, unknown>).chrome = {
				runtime: {
					getURL: (path: string) => `chrome-extension://test-ext/${path}`,
					sendMessage: async () => undefined,
					onMessage: { addListener: () => {} },
					onInstalled: { addListener: () => {} },
					onStartup: { addListener: () => {} },
					onConnect: { addListener: () => {} },
				},
				tabs: {
					query: async () => [{ id: 101, url: "https://boards.greenhouse.io/acme/jobs/123" }],
					get: async () => ({ id: 101, url: "https://boards.greenhouse.io/acme/jobs/123" }),
					sendMessage: async (tabId: number, message: unknown, options?: { frameId?: number }) => {
						sentTabMessages.push({ tabId, message, frameId: options?.frameId });
						return { ok: true };
					},
					onUpdated: { addListener: () => {} },
					onRemoved: { addListener: () => {} },
				},
				storage: {
					session: {
						get: async (keys: string | string[]) => {
							if (Array.isArray(keys)) {
								return Object.fromEntries(keys.map((k) => [k, sessionData[k]]));
							}
							return { [keys]: sessionData[keys] };
						},
						set: async (items: Record<string, unknown>) => {
							Object.assign(sessionData, items);
						},
					},
					onChanged: { addListener: () => {} },
				},
				action: {
					setBadgeText: async () => {},
					setBadgeBackgroundColor: async () => {},
					setTitle: async () => {},
				},
				scripting: {
					executeScript: async () => [],
				},
			};

			const bg = await import("../../src/entrypoints/background");
			// Seed elected frame for tab 101
			sessionData[bg.ELECTED_FRAMES_KEY] = {
				"101": {
					frameId: 0,
					url: "https://boards.greenhouse.io/acme/jobs/123",
					company: "Acme",
					role: "Engineer",
					jobKey: "123",
					atsPlatform: "greenhouse",
					hasCaptcha: false,
					hasLoginWall: false,
					gateSeverity: "none",
					gateReasons: [],
					updatedAt: Date.now(),
				},
			};

			// 1. Set overrides from Side Panel -> stored in session & pushed to content frame
			const setRes = await new Promise<{ ok?: boolean; overrides?: Record<string, boolean> }>(
				(resolve) => {
					bg.handleBackgroundMessage(
						{
							type: "SET_TAB_CATEGORY_OVERRIDES",
							tabId: 101,
							url: "https://boards.greenhouse.io/acme/jobs/123",
							overrides: { workAuthEeo: false, documents: false },
						},
						{ url: "chrome-extension://test-ext/sidepanel.html" },
						(res) => resolve(res as { ok?: boolean; overrides?: Record<string, boolean> }),
					);
				},
			);
			expect(setRes.ok).toBe(true);
			expect(setRes.overrides).toEqual({ workAuthEeo: false, documents: false });
			expect(
				sentTabMessages.some(
					(m) =>
						m.tabId === 101 &&
						(m.message as { type?: string }).type === "SYNC_TAB_CATEGORY_OVERRIDES" &&
						(m.message as { overrides?: Record<string, boolean> }).overrides?.workAuthEeo === false,
				),
			).toBe(true);

			// 2. Hash-only URL update preserves overrides
			await bg.handleTabUpdatedEvent(101, {
				url: "https://boards.greenhouse.io/acme/jobs/123#step2",
			});
			const getAfterHash = await new Promise<{
				ok?: boolean;
				overrides?: Record<string, boolean> | null;
			}>((resolve) => {
				bg.handleBackgroundMessage(
					{
						type: "GET_TAB_CATEGORY_OVERRIDES",
						tabId: 101,
						url: "https://boards.greenhouse.io/acme/jobs/123#step2",
					},
					{ url: "chrome-extension://test-ext/sidepanel.html" },
					(res) => resolve(res as { ok?: boolean; overrides?: Record<string, boolean> | null }),
				);
			});
			expect(getAfterHash.overrides).toEqual({ workAuthEeo: false, documents: false });

			// 3. Alt+Shift+F command (handleFillPageCommand) includes synced enabledCategories in FILL_FRAME
			sentTabMessages.length = 0;
			const cmdRes = await bg.handleFillPageCommand({
				id: 101,
				url: "https://boards.greenhouse.io/acme/jobs/123#step2",
			} as chrome.tabs.Tab);
			expect(cmdRes.ok).toBe(true);
			const fillCall = sentTabMessages.find(
				(m) => (m.message as { type?: string }).type === "FILL_FRAME",
			);
			expect(fillCall).toBeDefined();
			expect(
				(fillCall?.message as { enabledCategories?: Record<string, boolean> }).enabledCategories,
			).toEqual({
				contactPersonal: true,
				experienceEducation: true,
				documents: false,
				workAuthEeo: false,
				customQa: true,
			});

			// 4. Disabling all 5 categories blocks Alt+Shift+F before FILL_FRAME is sent
			await new Promise<void>((resolve) => {
				bg.handleBackgroundMessage(
					{
						type: "SET_TAB_CATEGORY_OVERRIDES",
						tabId: 101,
						url: "https://boards.greenhouse.io/acme/jobs/123",
						overrides: {
							contactPersonal: false,
							experienceEducation: false,
							documents: false,
							workAuthEeo: false,
							customQa: false,
						},
					},
					{ url: "chrome-extension://test-ext/sidepanel.html" },
					() => resolve(),
				);
			});
			sentTabMessages.length = 0;
			const blockedCmd = await bg.handleFillPageCommand({
				id: 101,
				url: "https://boards.greenhouse.io/acme/jobs/123",
			} as chrome.tabs.Tab);
			expect(blockedCmd.ok).toBe(false);
			expect(blockedCmd.blocked).toBe(true);
			expect(blockedCmd.notice).toBe(bg.ZERO_CATEGORIES_ACTIVE_NOTICE);
			expect(
				sentTabMessages.some((m) => (m.message as { type?: string }).type === "FILL_FRAME"),
			).toBe(false);

			// 5. Non-hash navigation clears overrides
			await bg.handleTabUpdatedEvent(101, {
				url: "https://boards.greenhouse.io/acme/jobs/999",
			});
			const getAfterNav = await new Promise<{
				ok?: boolean;
				overrides?: Record<string, boolean> | null;
			}>((resolve) => {
				bg.handleBackgroundMessage(
					{
						type: "GET_TAB_CATEGORY_OVERRIDES",
						tabId: 101,
						url: "https://boards.greenhouse.io/acme/jobs/999",
					},
					{ url: "chrome-extension://test-ext/sidepanel.html" },
					(res) => resolve(res as { ok?: boolean; overrides?: Record<string, boolean> | null }),
				);
			});
			expect(getAfterNav.overrides).toBeNull();

			// 6. Tab removal clears overrides
			await new Promise<void>((resolve) => {
				bg.handleBackgroundMessage(
					{
						type: "SET_TAB_CATEGORY_OVERRIDES",
						tabId: 101,
						url: "https://boards.greenhouse.io/acme/jobs/999",
						overrides: { customQa: false },
					},
					{ url: "chrome-extension://test-ext/sidepanel.html" },
					() => resolve(),
				);
			});
			await bg.handleTabRemovedEvent(101);
			const storedMap = sessionData[bg.TAB_CATEGORY_OVERRIDES_KEY] as
				| Record<string, unknown>
				| undefined;
			expect(storedMap?.["101"]).toBeUndefined();
		});

		it("resolves top-level last-known tab URL before elected child iframe URL on Alt+Shift+F when tab.url is missing", async () => {
			const sessionData: Record<string, unknown> = {};
			const sentTabMessages: Array<{ tabId: number; message: unknown; frameId?: number }> = [];

			localStore.getProfile = async () =>
				CandidateProfileSchema.parse({
					onboardingCompleted: true,
					personal: {
						firstName: "Jane",
						lastName: "Doe",
						email: "jane@example.com",
						phone: "555-1234",
						country: "United States",
					},
					workAuthorization: {
						authorizedInUS: true,
						requiresSponsorship: false,
					},
				});
			localStore.getSettings = async () => ExtensionSettingsSchema.parse({});

			(globalThis as Record<string, unknown>).chrome = {
				runtime: {
					getURL: (path: string) => `chrome-extension://test-ext/${path}`,
					sendMessage: async () => undefined,
					onMessage: { addListener: () => {} },
					onInstalled: { addListener: () => {} },
					onStartup: { addListener: () => {} },
					onConnect: { addListener: () => {} },
				},
				tabs: {
					query: async () => [{ id: 202 }],
					get: async () => ({ id: 202 }),
					sendMessage: async (tabId: number, message: unknown, options?: { frameId?: number }) => {
						sentTabMessages.push({ tabId, message, frameId: options?.frameId });
						return { ok: true };
					},
					onUpdated: { addListener: () => {} },
					onRemoved: { addListener: () => {} },
				},
				storage: {
					session: {
						get: async (keys: string | string[]) => {
							if (Array.isArray(keys)) {
								return Object.fromEntries(keys.map((k) => [k, sessionData[k]]));
							}
							return { [keys]: sessionData[keys] };
						},
						set: async (items: Record<string, unknown>) => {
							Object.assign(sessionData, items);
						},
					},
					onChanged: { addListener: () => {} },
				},
				action: {
					setBadgeText: async () => {},
					setBadgeBackgroundColor: async () => {},
					setTitle: async () => {},
				},
				scripting: {
					executeScript: async () => [],
				},
			};

			const bg = await import("../../src/entrypoints/background");
			const topLevelUrl = "https://careers.acme.com/engineering/senior-role";
			const childIframeUrl = "https://boards.greenhouse.io/embed/job_app?for=acme&token=456";

			sessionData[bg.ELECTED_FRAMES_KEY] = {
				"202": {
					frameId: 2,
					url: childIframeUrl,
					company: "Acme",
					role: "Senior Engineer",
					jobKey: "greenhouse:456",
					atsPlatform: "greenhouse",
					hasCaptcha: false,
					hasLoginWall: false,
					gateSeverity: "none",
					gateReasons: [],
					updatedAt: Date.now(),
				},
			};
			sessionData[bg.LAST_KNOWN_TAB_URLS_KEY] = {
				"202": topLevelUrl,
			};

			// Persist per-tab override scoped to the top-level company career page URL
			await new Promise<void>((resolve) => {
				bg.handleBackgroundMessage(
					{
						type: "SET_TAB_CATEGORY_OVERRIDES",
						tabId: 202,
						url: topLevelUrl,
						overrides: { customQa: false },
					},
					{ url: "chrome-extension://test-ext/sidepanel.html" },
					() => resolve(),
				);
			});

			// Invoke Alt+Shift+F with tab.url undefined while electedMap holds the child iframe URL
			sentTabMessages.length = 0;
			const cmdRes = await bg.handleFillPageCommand({ id: 202 } as chrome.tabs.Tab);
			expect(cmdRes.ok).toBe(true);

			const fillCall = sentTabMessages.find(
				(m) => (m.message as { type?: string }).type === "FILL_FRAME",
			);
			expect(fillCall).toBeDefined();
			expect(fillCall?.frameId).toBe(2);
			expect(
				(fillCall?.message as { enabledCategories?: Record<string, boolean> }).enabledCategories,
			).toEqual({
				contactPersonal: true,
				experienceEducation: true,
				documents: true,
				workAuthEeo: true,
				customQa: false,
			});
		});

		it("preserves overrides across same-application SPA step URLs and clears on different-job or cross-origin navigation", async () => {
			const sessionData: Record<string, unknown> = {};
			const sentTabMessages: Array<{ tabId: number; message: unknown; frameId?: number }> = [];

			localStore.getSettings = async () => ExtensionSettingsSchema.parse({});

			(globalThis as Record<string, unknown>).chrome = {
				runtime: {
					getURL: (path: string) => `chrome-extension://test-ext/${path}`,
					sendMessage: async () => undefined,
					onMessage: { addListener: () => {} },
					onInstalled: { addListener: () => {} },
					onStartup: { addListener: () => {} },
					onConnect: { addListener: () => {} },
				},
				tabs: {
					query: async () => [{ id: 303, url: "https://careers.acme.com/apply?step=1" }],
					get: async () => ({ id: 303, url: "https://careers.acme.com/apply?step=1" }),
					sendMessage: async (tabId: number, message: unknown, options?: { frameId?: number }) => {
						sentTabMessages.push({ tabId, message, frameId: options?.frameId });
						return { ok: true };
					},
					onUpdated: { addListener: () => {} },
					onRemoved: { addListener: () => {} },
				},
				storage: {
					session: {
						get: async (keys: string | string[]) => {
							if (Array.isArray(keys)) {
								return Object.fromEntries(keys.map((k) => [k, sessionData[k]]));
							}
							return { [keys]: sessionData[keys] };
						},
						set: async (items: Record<string, unknown>) => {
							Object.assign(sessionData, items);
						},
					},
					onChanged: { addListener: () => {} },
				},
				action: {
					setBadgeText: async () => {},
					setBadgeBackgroundColor: async () => {},
					setTitle: async () => {},
				},
				scripting: {
					executeScript: async () => [],
				},
			};

			const bg = await import("../../src/entrypoints/background");
			const getOverridesForUrl = (url: string) =>
				new Promise<{ ok?: boolean; overrides?: Record<string, boolean> | null }>((resolve) => {
					bg.handleBackgroundMessage(
						{ type: "GET_TAB_CATEGORY_OVERRIDES", tabId: 303, url },
						{ url: "chrome-extension://test-ext/sidepanel.html" },
						(res) => resolve(res as { ok?: boolean; overrides?: Record<string, boolean> | null }),
					);
				});

			sessionData[bg.LAST_KNOWN_TAB_URLS_KEY] = {
				"303": "https://careers.acme.com/apply?step=1",
			};

			await new Promise<void>((resolve) => {
				bg.handleBackgroundMessage(
					{
						type: "SET_TAB_CATEGORY_OVERRIDES",
						tabId: 303,
						url: "https://careers.acme.com/apply?step=1",
						overrides: { workAuthEeo: false },
					},
					{ url: "chrome-extension://test-ext/sidepanel.html" },
					() => resolve(),
				);
			});

			// 1. Same-application query step change (/apply?step=1 -> /apply?step=2) preserves overrides
			sentTabMessages.length = 0;
			await bg.handleTabUpdatedEvent(303, {
				url: "https://careers.acme.com/apply?step=2",
			});
			expect(
				sentTabMessages.some(
					(m) =>
						(m.message as { type?: string }).type === "SYNC_TAB_CATEGORY_OVERRIDES" &&
						(m.message as { overrides?: unknown }).overrides === null,
				),
			).toBe(false);
			expect((await getOverridesForUrl("https://careers.acme.com/apply?step=2")).overrides).toEqual(
				{ workAuthEeo: false },
			);

			// 2. Same-application wizard subpath changes (/apply/step-2, /apply/questions) preserve overrides
			await bg.handleTabUpdatedEvent(303, {
				url: "https://careers.acme.com/apply/step-2",
			});
			expect((await getOverridesForUrl("https://careers.acme.com/apply/step-2")).overrides).toEqual(
				{ workAuthEeo: false },
			);

			await bg.handleTabUpdatedEvent(303, {
				url: "https://careers.acme.com/apply/questions",
			});
			expect(
				(await getOverridesForUrl("https://careers.acme.com/apply/questions")).overrides,
			).toEqual({ workAuthEeo: false });

			// 3. Cross-origin navigation clears overrides and syncs null to frames
			sentTabMessages.length = 0;
			await bg.handleTabUpdatedEvent(303, {
				url: "https://other.example.com/apply/questions",
			});
			expect(
				sentTabMessages.some(
					(m) =>
						m.tabId === 303 &&
						(m.message as { type?: string }).type === "SYNC_TAB_CATEGORY_OVERRIDES" &&
						(m.message as { overrides?: unknown }).overrides === null,
				),
			).toBe(true);
			expect(
				(await getOverridesForUrl("https://other.example.com/apply/questions")).overrides,
			).toBeNull();

			// 4. Query-parameter job ID change (/apply?jobId=123&step=1 -> /apply?jobId=999&step=1) clears overrides
			sessionData[bg.LAST_KNOWN_TAB_URLS_KEY] = {
				"303": "https://careers.acme.com/apply?jobId=123&step=1",
			};
			await new Promise<void>((resolve) => {
				bg.handleBackgroundMessage(
					{
						type: "SET_TAB_CATEGORY_OVERRIDES",
						tabId: 303,
						url: "https://careers.acme.com/apply?jobId=123&step=1",
						overrides: { customQa: false },
					},
					{ url: "chrome-extension://test-ext/sidepanel.html" },
					() => resolve(),
				);
			});

			// Same jobId, next step -> preserved
			await bg.handleTabUpdatedEvent(303, {
				url: "https://careers.acme.com/apply?jobId=123&step=2",
			});
			expect(
				(await getOverridesForUrl("https://careers.acme.com/apply?jobId=123&step=2")).overrides,
			).toEqual({ customQa: false });

			// Different jobId -> cleared and synced as null
			sentTabMessages.length = 0;
			await bg.handleTabUpdatedEvent(303, {
				url: "https://careers.acme.com/apply?jobId=999&step=1",
			});
			expect(
				sentTabMessages.some(
					(m) =>
						m.tabId === 303 &&
						(m.message as { type?: string }).type === "SYNC_TAB_CATEGORY_OVERRIDES" &&
						(m.message as { overrides?: unknown }).overrides === null,
				),
			).toBe(true);
			expect(
				(await getOverridesForUrl("https://careers.acme.com/apply?jobId=999&step=1")).overrides,
			).toBeNull();
		});
	});

	describe("Skipped category key tracking and selective reconciliation on override/settings updates", () => {
		it("records skippedCategory on category-skipped fillForm outcomes and validates optional schema field", async () => {
			document.body.innerHTML = `
				<form>
					<label for="first_name">First Name *</label>
					<input id="first_name" name="first_name" type="text" required />
					<label for="resume">Resume *</label>
					<input id="resume" name="resume" type="file" accept=".pdf" required />
					<label for="cover_letter_text">Cover Letter</label>
					<textarea id="cover_letter_text" name="cover_letter_text"></textarea>
					<label for="gender">Gender *</label>
					<select id="gender" name="gender" required>
						<option value="">Select...</option>
						<option value="Female">Female</option>
						<option value="Male">Male</option>
					</select>
					<label for="favorite_language">Favorite Programming Language *</label>
					<input id="favorite_language" name="favorite_language" type="text" required />
				</form>
			`;

			const profile = CandidateProfileSchema.parse({
				onboardingCompleted: true,
				personal: {
					firstName: "Jane",
					lastName: "Doe",
					email: "jane@example.com",
					phone: "555-1234",
					country: "United States",
				},
				eeo: {
					gender: "Female",
				},
				workAuthorization: {
					authorizedInUS: true,
					requiresSponsorship: false,
				},
			});
			const dictEntry = DictionaryEntrySchema.parse({
				id: "dict-fav-lang",
				questionLabel: "Favorite Programming Language",
				normalizedLabel: "favorite programming language",
				keywords: ["favorite", "programming", "language"],
				answerValue: "TypeScript",
				fieldType: "text",
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			});

			const result = await fillForm(document, "https://boards.greenhouse.io/acme/jobs/123", {
				profile,
				dictionary: [dictEntry],
				coverLetterText: "Dear Hiring Team...",
				enabledCategories: {
					contactPersonal: false,
					experienceEducation: true,
					documents: false,
					workAuthEeo: false,
					customQa: false,
				},
				delayRangeMs: [0, 0],
				applyHighlights: false,
				scrollToFirstMissing: false,
			});

			const outcomeBySelector = new Map(result.outcomes.map((o) => [o.selector, o]));
			expect(outcomeBySelector.get("#first_name")?.skippedCategory).toBe("contactPersonal");
			expect(outcomeBySelector.get("#resume")?.skippedCategory).toBe("documents");
			expect(outcomeBySelector.get("#cover_letter_text")?.skippedCategory).toBe("documents");
			expect(outcomeBySelector.get("#gender")?.skippedCategory).toBe("workAuthEeo");
			expect(outcomeBySelector.get("#favorite_language")?.skippedCategory).toBe("customQa");

			for (const outcome of result.outcomes) {
				expect(FieldFillOutcomeSchema.parse(outcome)).toEqual(outcome);
			}
			// Legacy outcomes without skippedCategory remain valid
			expect(
				FieldFillOutcomeSchema.parse({
					fieldId: "legacy-1",
					label: "Resume",
					status: "skipped",
					source: "none",
				}).skippedCategory,
			).toBeUndefined();
		});

		it("selectively restores newly re-enabled categories, resets overrides, and prevents duplicate SCAN_RESULT loops", async () => {
			document.body.innerHTML = `
				<form id="app-form">
					<label for="first_name">First Name *</label>
					<input id="first_name" name="first_name" type="text" required />
					<label for="resume">Resume *</label>
					<input id="resume" name="resume" type="file" accept=".pdf" required />
					<label for="gender">Gender *</label>
					<select id="gender" name="gender" required>
						<option value="">Select...</option>
						<option value="Female">Female</option>
						<option value="Male">Male</option>
					</select>
				</form>
			`;

			let contentOnMessage:
				| ((
						msg: PipoMessage,
						sender: chrome.runtime.MessageSender,
						sendResponse: (res?: unknown) => void,
				  ) => boolean | undefined)
				| null = null;
			const sentMessages: PipoMessage[] = [];

			(globalThis as Record<string, unknown>).chrome = {
				runtime: {
					id: "test-ext",
					onMessage: {
						addListener: (fn: typeof contentOnMessage) => {
							contentOnMessage = fn;
						},
						removeListener: () => {},
					},
					sendMessage: async (msg: PipoMessage) => {
						sentMessages.push(msg);
						return { ok: true, frameId: 0 };
					},
				},
				storage: {
					onChanged: { addListener: () => {}, removeListener: () => {} },
				},
			};

			localStore.getProfile = async () =>
				CandidateProfileSchema.parse({
					onboardingCompleted: true,
					personal: {
						firstName: "Jane",
						lastName: "Doe",
						email: "jane@example.com",
						phone: "555-1234",
						country: "United States",
					},
					eeo: {
						gender: "Female",
					},
					workAuthorization: {
						authorizedInUS: true,
						requiresSponsorship: false,
					},
				});
			localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
			localStore.getSettings = async () =>
				ExtensionSettingsSchema.parse({
					showOverlay: false,
					autoLogOnFill: false,
				});

			(window as unknown as Record<string, unknown>).__PIPOAPPLY_CONTENT_INITIALIZED__ = undefined;
			const { initContentScript } = await import("../../src/entrypoints/content");
			initContentScript();
			await flushMicrotasks();

			function sendToContent<T = unknown>(msg: PipoMessage): Promise<T> {
				return new Promise<T>((resolve) => {
					contentOnMessage?.(msg, {}, (res) => resolve(res as T));
				});
			}

			try {
				// 1. Disable both documents and workAuthEeo via per-tab overrides, then run Fill Page
				await sendToContent({
					type: "SYNC_TAB_CATEGORY_OVERRIDES",
					tabId: 77,
					overrides: { documents: false, workAuthEeo: false },
				});

				const fillRes = await sendToContent<FillCompleteMessage>({
					type: "FILL_FRAME",
					tabId: 77,
					frameId: 0,
					variantId: null,
					overwriteExisting: false,
					replaceDocuments: false,
				});
				expect(fillRes.filledCount).toBe(1);
				expect((document.getElementById("first_name") as HTMLInputElement).value).toBe("Jane");
				expect(getAttentionSummary(fillRes.summary?.fields ?? []).attentionCount).toBe(0);

				// 2. Re-enable only documents while keeping workAuthEeo disabled
				sentMessages.length = 0;
				await sendToContent({
					type: "SYNC_TAB_CATEGORY_OVERRIDES",
					tabId: 77,
					overrides: { workAuthEeo: false },
				});

				const scanAfterPartial = sentMessages.filter(
					(m): m is ScanResultMessage => m.type === "SCAN_RESULT",
				);
				expect(scanAfterPartial).toHaveLength(1);
				const partialFields = scanAfterPartial[0]?.summary.fields ?? [];
				const partialAttention = getAttentionSummary(partialFields);
				expect(partialAttention.attentionCount).toBe(1);
				expect(partialAttention.missingRequiredFields.map((f) => f.id)).toEqual(["resume"]);
				expect(partialFields.find((f) => f.id === "resume")?.skippedByCategory).toBeUndefined();
				expect(partialFields.find((f) => f.id === "gender")?.skippedByCategory).toBe(true);
				// Re-enabling must not trigger automatic autofill
				expect((document.getElementById("gender") as HTMLSelectElement).value).toBe("");

				// 3. Background echoes identical SYNC_TAB_CATEGORY_OVERRIDES after SCAN_RESULT -> no-op
				sentMessages.length = 0;
				await sendToContent({
					type: "SYNC_TAB_CATEGORY_OVERRIDES",
					tabId: 77,
					overrides: { workAuthEeo: false },
				});
				expect(sentMessages.filter((m) => m.type === "SCAN_RESULT")).toHaveLength(0);

				// Verify workAuthEeo is still hidden on explicit scan
				const scanAfterEcho = await sendToContent<ScanResultMessage>({
					type: "SCAN_FRAME",
					tabId: 77,
					frameId: 0,
				});
				expect(getAttentionSummary(scanAfterEcho.summary.fields).attentionCount).toBe(1);
				expect(scanAfterEcho.summary.fields.find((f) => f.id === "gender")?.skippedByCategory).toBe(
					true,
				);

				// 4. Reset overrides to defaults (null) -> restores remaining workAuthEeo field
				sentMessages.length = 0;
				await sendToContent({
					type: "SYNC_TAB_CATEGORY_OVERRIDES",
					tabId: 77,
					overrides: null,
				});
				const scanAfterReset = sentMessages.filter(
					(m): m is ScanResultMessage => m.type === "SCAN_RESULT",
				);
				expect(scanAfterReset).toHaveLength(1);
				const resetAttention = getAttentionSummary(scanAfterReset[0]?.summary.fields ?? []);
				expect(resetAttention.attentionCount).toBe(2);
				expect(resetAttention.missingRequiredFields.map((f) => f.id).sort()).toEqual([
					"gender",
					"resume",
				]);

				// Duplicate null reset is also idempotent
				sentMessages.length = 0;
				await sendToContent({
					type: "SYNC_TAB_CATEGORY_OVERRIDES",
					tabId: 77,
					overrides: null,
				});
				expect(sentMessages.filter((m) => m.type === "SCAN_RESULT")).toHaveLength(0);
			} finally {
				window.dispatchEvent(new window.Event("pagehide"));
			}
		});

		it("restores skipped required fields when global Settings re-enables a category via chrome.storage.onChanged", async () => {
			document.body.innerHTML = `
				<form id="settings-reconcile-form">
					<label for="first_name">First Name *</label>
					<input id="first_name" name="first_name" type="text" required />
					<label for="gender">Gender *</label>
					<select id="gender" name="gender" required>
						<option value="">Select...</option>
						<option value="Female">Female</option>
					</select>
				</form>
			`;

			let contentOnMessage:
				| ((
						msg: PipoMessage,
						sender: chrome.runtime.MessageSender,
						sendResponse: (res?: unknown) => void,
				  ) => boolean | undefined)
				| null = null;
			const storageOnChangedListeners: Array<
				(
					changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
					areaName: string,
				) => void
			> = [];
			const sentMessages: PipoMessage[] = [];

			(globalThis as Record<string, unknown>).chrome = {
				runtime: {
					id: "test-ext",
					onMessage: {
						addListener: (fn: typeof contentOnMessage) => {
							contentOnMessage = fn;
						},
						removeListener: () => {},
					},
					sendMessage: async (msg: PipoMessage) => {
						sentMessages.push(msg);
						return { ok: true, frameId: 0 };
					},
				},
				storage: {
					onChanged: {
						addListener: (fn: (typeof storageOnChangedListeners)[number]) => {
							storageOnChangedListeners.push(fn);
						},
						removeListener: () => {},
					},
				},
			};

			localStore.getProfile = async () =>
				CandidateProfileSchema.parse({
					onboardingCompleted: true,
					personal: {
						firstName: "Jane",
						lastName: "Doe",
						email: "jane@example.com",
						phone: "555-1234",
						country: "United States",
					},
					eeo: { gender: "Female" },
					workAuthorization: {
						authorizedInUS: true,
						requiresSponsorship: false,
					},
				});
			localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
			localStore.getSettings = async () =>
				ExtensionSettingsSchema.parse({
					showOverlay: false,
					autoLogOnFill: false,
					autofillCategories: {
						...DEFAULT_AUTOFILL_CATEGORIES,
						workAuthEeo: false,
					},
				});

			(window as unknown as Record<string, unknown>).__PIPOAPPLY_CONTENT_INITIALIZED__ = undefined;
			const { initContentScript } = await import("../../src/entrypoints/content");
			initContentScript();
			await flushMicrotasks();

			try {
				const fillRes = await new Promise<FillCompleteMessage>((resolve) => {
					contentOnMessage?.(
						{
							type: "FILL_FRAME",
							tabId: 78,
							frameId: 0,
							variantId: null,
							overwriteExisting: false,
							replaceDocuments: false,
						},
						{},
						(res) => resolve(res as FillCompleteMessage),
					);
				});
				expect(fillRes.filledCount).toBe(1);
				expect(getAttentionSummary(fillRes.summary?.fields ?? []).attentionCount).toBe(0);

				// Global Settings re-enables workAuthEeo in another tab
				sentMessages.length = 0;
				for (const listener of storageOnChangedListeners) {
					listener(
						{
							settings: {
								newValue: ExtensionSettingsSchema.parse({
									showOverlay: false,
									autoLogOnFill: false,
									autofillCategories: {
										...DEFAULT_AUTOFILL_CATEGORIES,
										workAuthEeo: true,
									},
								}),
							},
						},
						"local",
					);
				}

				const scanAfterSettings = sentMessages.filter(
					(m): m is ScanResultMessage => m.type === "SCAN_RESULT",
				);
				expect(scanAfterSettings).toHaveLength(1);
				const attention = getAttentionSummary(scanAfterSettings[0]?.summary.fields ?? []);
				expect(attention.attentionCount).toBe(1);
				expect(attention.missingRequiredFields.map((f) => f.id)).toEqual(["gender"]);
			} finally {
				window.dispatchEvent(new window.Event("pagehide"));
			}
		});

		it("skips rescanning on SYNC_TAB_CATEGORY_OVERRIDES while a fill run is actively in progress", async () => {
			document.body.innerHTML = `
				<form id="in-flight-form">
					<label for="first_name">First Name *</label>
					<input id="first_name" name="first_name" type="text" required />
				</form>
			`;

			let contentOnMessage:
				| ((
						msg: PipoMessage,
						sender: chrome.runtime.MessageSender,
						sendResponse: (res?: unknown) => void,
				  ) => boolean | undefined)
				| null = null;
			const sentMessages: PipoMessage[] = [];
			const releaseProfileLoaders: Array<() => void> = [];

			(globalThis as Record<string, unknown>).chrome = {
				runtime: {
					id: "test-ext",
					onMessage: {
						addListener: (fn: typeof contentOnMessage) => {
							contentOnMessage = fn;
						},
						removeListener: () => {},
					},
					sendMessage: async (msg: PipoMessage) => {
						sentMessages.push(msg);
						return { ok: true, frameId: 0 };
					},
				},
				storage: {
					onChanged: { addListener: () => {}, removeListener: () => {} },
				},
			};

			const profile = CandidateProfileSchema.parse({
				onboardingCompleted: true,
				personal: {
					firstName: "Jane",
					lastName: "Doe",
					email: "jane@example.com",
					phone: "555-1234",
					country: "United States",
				},
				workAuthorization: {
					authorizedInUS: true,
					requiresSponsorship: false,
				},
			});
			let profileCallCount = 0;
			localStore.getProfile = async () => {
				profileCallCount += 1;
				if (profileCallCount > 1) {
					await new Promise<void>((resolve) => {
						releaseProfileLoaders.push(resolve);
					});
				}
				return profile;
			};
			localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
			localStore.getSettings = async () =>
				ExtensionSettingsSchema.parse({
					showOverlay: false,
					autoLogOnFill: false,
				});

			(window as unknown as Record<string, unknown>).__PIPOAPPLY_CONTENT_INITIALIZED__ = undefined;
			const { initContentScript } = await import("../../src/entrypoints/content");
			initContentScript();
			await flushMicrotasks();

			try {
				sentMessages.length = 0;
				const fillPromise = new Promise<FillCompleteMessage>((resolve) => {
					contentOnMessage?.(
						{
							type: "FILL_FRAME",
							tabId: 79,
							frameId: 0,
							variantId: null,
							overwriteExisting: false,
							replaceDocuments: false,
						},
						{},
						(res) => resolve(res as FillCompleteMessage),
					);
				});
				await flushMicrotasks();

				// Override update arrives while fill is in flight -> must not emit SCAN_RESULT during fill
				await new Promise<void>((resolve) => {
					contentOnMessage?.(
						{
							type: "SYNC_TAB_CATEGORY_OVERRIDES",
							tabId: 79,
							overrides: { documents: false },
						},
						{},
						() => resolve(),
					);
				});
				expect(sentMessages.filter((m) => m.type === "SCAN_RESULT")).toHaveLength(0);

				// Release the active fill run and verify it completes cleanly
				for (const release of releaseProfileLoaders.splice(0)) {
					release();
				}
				const fillRes = await fillPromise;
				expect(fillRes.filledCount).toBe(1);
			} finally {
				for (const release of releaseProfileLoaders.splice(0)) {
					release();
				}
				window.dispatchEvent(new window.Event("pagehide"));
			}
		});
	});
});

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import {
	CandidateProfileSchema,
	DictionaryStoreSchema,
	ExtensionSettingsSchema,
	HistoryStoreSchema,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";

async function flushMicrotasks() {
	for (let i = 0; i < 6; i++) {
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
	}
}

describe("SidePanel hierarchy, collapsible ProfileStrengthCard, and Profile quick-copy prompt", () => {
	let happyWindow: Window;
	let container: HTMLDivElement;
	let root: Root | null = null;
	let createRootFn: typeof import("react-dom/client").createRoot;

	const origGlobals = new Map<string, unknown>();
	const origGetProfile = localStore.getProfile;
	const origGetDictionary = localStore.getDictionary;
	const origGetHistory = localStore.getHistory;
	const origGetSettings = localStore.getSettings;

	beforeEach(async () => {
		happyWindow = new Window({ url: "chrome-extension://test-id/sidepanel.html" });
		const keys = [
			"window",
			"document",
			"navigator",
			"HTMLElement",
			"Element",
			"Node",
			"Event",
			"KeyboardEvent",
			"MouseEvent",
			"IS_REACT_ACT_ENVIRONMENT",
			"chrome",
		];
		for (const key of keys) {
			origGlobals.set(key, (globalThis as Record<string, unknown>)[key]);
		}

		Object.assign(globalThis, {
			window: happyWindow,
			document: happyWindow.document,
			navigator: happyWindow.navigator,
			HTMLElement: happyWindow.HTMLElement,
			Element: happyWindow.Element,
			Node: happyWindow.Node,
			Event: happyWindow.Event,
			KeyboardEvent: happyWindow.KeyboardEvent,
			MouseEvent: happyWindow.MouseEvent,
			IS_REACT_ACT_ENVIRONMENT: true,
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
		localStore.getProfile = origGetProfile;
		localStore.getDictionary = origGetDictionary;
		localStore.getHistory = origGetHistory;
		localStore.getSettings = origGetSettings;

		await happyWindow.close();
		for (const [key, value] of origGlobals.entries()) {
			if (value === undefined) {
				delete (globalThis as Record<string, unknown>)[key];
			} else {
				(globalThis as Record<string, unknown>)[key] = value;
			}
		}
		origGlobals.clear();
	});

	it("ProfileStrengthCard collapses and dismisses by default when compact and canFillPage is true, but stays expanded when not compact or !canFillPage", async () => {
		const { ProfileStrengthCard } = await import(
			"../../src/features/onboarding/components/ProfileStrengthCard"
		);

		const readyProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Ada",
				lastName: "Lovelace",
				email: "ada@example.com",
				country: "United States",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
		});

		const incompleteCoreProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Ada",
				email: "ada@example.com",
			},
		});

		let dismissCount = 0;
		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<div>
					<div id="compact-ready">
						<ProfileStrengthCard
							profile={readyProfile}
							compact
							onDismiss={() => {
								dismissCount += 1;
							}}
							onNavigate={() => {}}
						/>
					</div>
					<div id="compact-incomplete">
						<ProfileStrengthCard profile={incompleteCoreProfile} compact onNavigate={() => {}} />
					</div>
					<div id="full-ready">
						<ProfileStrengthCard profile={readyProfile} onNavigate={() => {}} />
					</div>
				</div>,
			);
		});

		// Compact + canFillPage=true starts collapsed
		const compactReady = container.querySelector("#compact-ready");
		expect(compactReady?.textContent).toContain("Profile Strength");
		expect(compactReady?.textContent).toContain("50%");
		expect(compactReady?.textContent).toContain("3 optional items");
		expect(compactReady?.querySelector("ul")).toBeNull();

		// Expanding shows checklist and collapse button
		const expandBtn = compactReady?.querySelector<HTMLButtonElement>(
			'button[aria-label="Expand profile strength"]',
		);
		expect(expandBtn?.getAttribute("aria-expanded")).toBe("false");
		await act(async () => {
			expandBtn?.click();
		});
		expect(compactReady?.querySelector("ul")).not.toBeNull();
		const collapseBtn = compactReady?.querySelector<HTMLButtonElement>(
			'button[aria-label="Collapse profile strength"]',
		);
		expect(collapseBtn?.getAttribute("aria-expanded")).toBe("true");

		// Dismissing hides card and invokes onDismiss
		const dismissBtn = compactReady?.querySelector<HTMLButtonElement>(
			'button[aria-label="Dismiss profile strength"]',
		);
		await act(async () => {
			dismissBtn?.click();
		});
		expect(dismissCount).toBe(1);
		expect(compactReady?.textContent).toBe("");

		// Compact + canFillPage=false remains expanded with no dismiss/collapse
		const compactIncomplete = container.querySelector("#compact-incomplete");
		expect(compactIncomplete?.querySelector("ul")).not.toBeNull();
		expect(compactIncomplete?.textContent).toContain("Finish Setup Wizard");
		expect(
			compactIncomplete?.querySelector('button[aria-label="Dismiss profile strength"]'),
		).toBeNull();

		// Non-compact (Dashboard / OnboardingWizard) remains expanded even when canFillPage=true
		const fullReady = container.querySelector("#full-ready");
		expect(fullReady?.querySelector("ul")).not.toBeNull();
		expect(fullReady?.querySelector('button[aria-label="Expand profile strength"]')).toBeNull();
	});

	it("ProfileStrengthCard collapses on canFillPage false->true and resets collapsed/dismissed on true->false", async () => {
		const { ProfileStrengthCard } = await import(
			"../../src/features/onboarding/components/ProfileStrengthCard"
		);

		const readyProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Ada",
				lastName: "Lovelace",
				email: "ada@example.com",
				country: "United States",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
		});

		const incompleteCoreProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Ada",
				email: "ada@example.com",
			},
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<ProfileStrengthCard profile={incompleteCoreProfile} compact onNavigate={() => {}} />,
			);
		});

		// Starts expanded when canFillPage is false
		expect(container.querySelector("ul")).not.toBeNull();
		expect(container.textContent).toContain("Finish Setup Wizard");

		// Transitioning canFillPage false -> true collapses the mounted compact card
		await act(async () => {
			root?.render(<ProfileStrengthCard profile={readyProfile} compact onNavigate={() => {}} />);
		});
		expect(container.querySelector("ul")).toBeNull();
		expect(
			container
				.querySelector('button[aria-label="Expand profile strength"]')
				?.getAttribute("aria-expanded"),
		).toBe("false");

		// Dismiss while ready
		const dismissBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Dismiss profile strength"]',
		);
		await act(async () => {
			dismissBtn?.click();
		});
		expect(container.textContent).toBe("");

		// Transitioning canFillPage true -> false resets collapsed and dismissed so warning stays visible
		await act(async () => {
			root?.render(
				<ProfileStrengthCard profile={incompleteCoreProfile} compact onNavigate={() => {}} />,
			);
		});
		expect(container.querySelector("ul")).not.toBeNull();
		expect(container.textContent).toContain("Autofill paused until core details are confirmed");
	});

	it("SidePanelApp renders Fill Page before collapsed ProfileStrengthCard when canFillProfile is true, and uses compact AI: OpenAI badge", async () => {
		const { SidePanelApp } = await import("../../src/entrypoints/sidepanel/SidePanelApp");

		const readyProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Ada",
				lastName: "Lovelace",
				email: "ada@example.com",
				country: "United States",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
			variants: [
				{
					id: "v1",
					name: "Frontend Staff Resume",
					fileName: "frontend-staff-resume.pdf",
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:00:00Z",
				},
			],
			activeVariantId: "v1",
		});

		localStore.getProfile = async () => readyProfile;
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () =>
			ExtensionSettingsSchema.parse({ aiProvider: "openai-compat" });

		const activeUrl = "https://boards.greenhouse.io/acme/jobs/12345";
		(globalThis as Record<string, unknown>).chrome = {
			tabs: {
				query: async () => [{ id: 10, url: activeUrl }],
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
			},
			storage: {
				onChanged: { addListener: () => {}, removeListener: () => {} },
			},
			runtime: {
				onMessage: { addListener: () => {}, removeListener: () => {} },
				sendMessage: async () => ({
					type: "SCAN_RESULT",
					summary: {
						frameId: 0,
						url: activeUrl,
						atsPlatform: "greenhouse",
						company: "Acme Labs",
						role: "Senior Frontend Engineer",
						jobKey: "greenhouse:acme/12345",
						fieldCount: 18,
						requiredCount: 5,
						hasFileInput: true,
						hasCaptcha: false,
						fields: [],
					},
				}),
			},
		};

		root = createRootFn(container);
		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		// Compact PrivacyBadge in header
		const header = container.querySelector("header");
		expect(header?.className).toContain("flex-nowrap");
		expect(header?.querySelector('span[aria-hidden="true"]')?.textContent).toBe("AI: OpenAI");
		expect(header?.querySelector("span.sr-only")?.textContent).toBe("AI Active: OpenAI-Compat");
		expect(header?.querySelector('[aria-label="AI Active: OpenAI-Compat"]')).toBeNull();

		// Fill Page appears BEFORE Profile Strength in DOM order
		const fillBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Fill Page",
		);
		const expandStrengthBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Expand profile strength"]',
		);
		expect(fillBtn).toBeDefined();
		expect(expandStrengthBtn).not.toBeNull();
		expect(
			Boolean(
				fillBtn &&
					expandStrengthBtn &&
					(fillBtn.compareDocumentPosition(expandStrengthBtn) &
						Node.DOCUMENT_POSITION_FOLLOWING) !==
						0,
			),
		).toBe(true);

		// No manual-copy banner when fields are detected on a supported site
		expect(
			Array.from(container.querySelectorAll("button")).find(
				(b) => b.textContent?.trim() === "Open Profile",
			),
		).toBeUndefined();
	});

	it("SidePanelApp gates empty profile behind Set up autofill in one step without ProfileStrengthCard, Autofill Categories, or Fill Page", async () => {
		const { SidePanelApp } = await import("../../src/entrypoints/sidepanel/SidePanelApp");

		localStore.getProfile = async () => CandidateProfileSchema.parse({});
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});

		const activeUrl = "https://boards.greenhouse.io/acme/jobs/12345";
		(globalThis as Record<string, unknown>).chrome = {
			tabs: {
				query: async () => [{ id: 10, url: activeUrl }],
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
			},
			storage: {
				onChanged: { addListener: () => {}, removeListener: () => {} },
			},
			runtime: {
				onMessage: { addListener: () => {}, removeListener: () => {} },
				sendMessage: async () => ({
					type: "SCAN_RESULT",
					summary: {
						frameId: 0,
						url: activeUrl,
						atsPlatform: "greenhouse",
						company: "Acme Labs",
						role: "Senior Frontend Engineer",
						jobKey: "greenhouse:acme/12345",
						fieldCount: 14,
						requiredCount: 4,
						hasFileInput: true,
						hasCaptcha: false,
						fields: [],
					},
				}),
			},
		};

		root = createRootFn(container);
		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		// PageStatusCard, Dashboard button, and Profile tab stay accessible
		expect(container.textContent).toContain("Acme Labs");
		expect(
			Array.from(container.querySelectorAll("button")).find(
				(b) => b.textContent?.trim() === "Save Job",
			),
		).toBeDefined();
		expect(
			Array.from(container.querySelectorAll("button")).find(
				(b) => b.textContent?.trim() === "Dashboard",
			),
		).toBeDefined();
		expect(container.querySelector("#sidepanel-tab-profile")).not.toBeNull();

		// Single empty-profile setup card renders
		expect(container.textContent).toContain("Set up autofill in one step");
		expect(
			Array.from(container.querySelectorAll("button")).find(
				(b) => b.textContent?.trim() === "Upload Resume",
			),
		).toBeDefined();
		expect(
			Array.from(container.querySelectorAll("button")).find(
				(b) => b.textContent?.trim() === "Enter profile manually",
			),
		).toBeDefined();

		// ProfileStrengthCard, Autofill Categories, and disabled Fill Page are suppressed
		expect(container.textContent).not.toContain("Profile Strength");
		expect(container.querySelector('section[aria-label="Autofill Categories"]')).toBeNull();
		expect(
			Array.from(container.querySelectorAll("button")).find(
				(b) => b.textContent?.trim() === "Fill Page",
			),
		).toBeUndefined();
		expect(
			Array.from(container.querySelectorAll("button")).find(
				(b) => b.textContent?.trim() === "Finish Setup Wizard",
			),
		).toBeUndefined();
	});

	it("SidePanelApp gates partial profile behind ProfileStrengthCard without Complete Setup, Autofill Categories, or Fill Page, and keeps zero-field Profile prompt", async () => {
		const { SidePanelApp } = await import("../../src/entrypoints/sidepanel/SidePanelApp");

		const incompleteCoreProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Ada",
				email: "ada@example.com",
			},
		});

		localStore.getProfile = async () => incompleteCoreProfile;
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});

		const activeUrl = "https://boards.greenhouse.io/acme/jobs/12345";
		(globalThis as Record<string, unknown>).chrome = {
			tabs: {
				query: async () => [{ id: 10, url: activeUrl }],
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
			},
			storage: {
				onChanged: { addListener: () => {}, removeListener: () => {} },
			},
			runtime: {
				onMessage: { addListener: () => {}, removeListener: () => {} },
				sendMessage: async () => ({
					type: "SCAN_RESULT",
					summary: {
						frameId: 0,
						url: activeUrl,
						atsPlatform: "greenhouse",
						company: "Acme Labs",
						role: "Senior Frontend Engineer",
						jobKey: "greenhouse:acme/12345",
						fieldCount: 0,
						requiredCount: 0,
						hasFileInput: false,
						hasCaptcha: false,
						fields: [],
					},
				}),
			},
		};

		root = createRootFn(container);
		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		// ProfileStrengthCard (Finish Setup Wizard) renders as the single onboarding surface
		const setupBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Finish Setup Wizard",
		);
		expect(setupBtn).toBeDefined();
		expect(container.textContent).toContain("Profile Strength");
		expect(container.textContent).toContain("Autofill paused until core details are confirmed");

		// Duplicate resume setup card, Autofill Categories, and disabled Fill Page block are suppressed
		expect(container.textContent).not.toContain("No resume uploaded yet");
		expect(container.querySelector('section[aria-label="Autofill Categories"]')).toBeNull();
		expect(
			Array.from(container.querySelectorAll("button")).find(
				(b) => b.textContent?.trim() === "Fill Page",
			),
		).toBeUndefined();
		expect(
			Array.from(container.querySelectorAll("button")).find(
				(b) => b.textContent?.trim() === "Setup Wizard",
			),
		).toBeUndefined();

		// Zero-field scan shows compact banner with one-click switch to Profile tab
		const openProfileBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Open Profile",
		);
		expect(openProfileBtn).toBeDefined();
		await act(async () => {
			openProfileBtn?.click();
		});
		const profileTab = container.querySelector<HTMLButtonElement>("#sidepanel-tab-profile");
		expect(profileTab?.getAttribute("aria-selected")).toBe("true");
	});

	it("SidePanelApp renders a single Save Job and Rescan page button with tooltips on icon-only controls", async () => {
		const { SidePanelApp } = await import("../../src/entrypoints/sidepanel/SidePanelApp");

		localStore.getProfile = async () =>
			CandidateProfileSchema.parse({
				personal: {
					firstName: "Ada",
					lastName: "Lovelace",
					email: "ada@example.com",
					country: "United States",
				},
			});
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({ theme: "dark" });

		const activeUrl = "https://boards.greenhouse.io/acme/jobs/12345";
		(globalThis as Record<string, unknown>).chrome = {
			tabs: {
				query: async () => [{ id: 10, url: activeUrl }],
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
			},
			storage: {
				onChanged: { addListener: () => {}, removeListener: () => {} },
			},
			runtime: {
				onMessage: { addListener: () => {}, removeListener: () => {} },
				sendMessage: async () => ({
					type: "SCAN_RESULT",
					summary: {
						frameId: 0,
						url: activeUrl,
						atsPlatform: "greenhouse",
						company: "Acme Labs",
						role: "Senior Frontend Engineer",
						jobKey: "greenhouse:acme/12345",
						fieldCount: 12,
						requiredCount: 4,
						hasFileInput: false,
						hasCaptcha: false,
						fields: [],
					},
				}),
			},
		};

		root = createRootFn(container);
		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		// Only one Save Job button and one Rescan page button in the status card
		const saveJobButtons = Array.from(container.querySelectorAll("button")).filter(
			(b) => b.textContent?.trim() === "Save Job",
		);
		expect(saveJobButtons).toHaveLength(1);
		expect(saveJobButtons[0]?.disabled).toBe(false);

		const rescanButtons = Array.from(
			container.querySelectorAll<HTMLButtonElement>('button[aria-label="Rescan page"]'),
		);
		expect(rescanButtons).toHaveLength(1);
		expect(rescanButtons[0]?.getAttribute("title")).toBe("Rescan page");

		// Header icon-only controls have matching title tooltips
		const reportBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Report broken form"]',
		);
		expect(reportBtn?.getAttribute("title")).toBe("Report broken form");

		const themeBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Theme: dark"]');
		expect(themeBtn?.getAttribute("title")).toBe("Theme: dark");

		// Save Job and Rescan page are omitted on non-HTTP(S) URLs
		await act(async () => {
			root?.unmount();
		});
		(globalThis as Record<string, unknown>).chrome = {
			tabs: {
				query: async () => [{ id: 11, url: "chrome://extensions" }],
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
			},
			storage: {
				onChanged: { addListener: () => {}, removeListener: () => {} },
			},
			runtime: {
				onMessage: { addListener: () => {}, removeListener: () => {} },
				sendMessage: async () => null,
			},
		};

		root = createRootFn(container);
		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		const unsupportedSaveButtons = Array.from(container.querySelectorAll("button")).filter(
			(b) => b.textContent?.trim() === "Save Job",
		);
		expect(unsupportedSaveButtons).toHaveLength(0);
		expect(container.querySelector('button[aria-label="Rescan page"]')).toBeNull();
	});

	it("SidePanelApp keeps Swap on Page visible when hasAttachmentChip is true and swaps resume via ATTACH_GENERATED_FILE while Fill Page dispatches replaceDocuments: false", async () => {
		const { SidePanelApp } = await import("../../src/entrypoints/sidepanel/SidePanelApp");

		localStore.getProfile = async () =>
			CandidateProfileSchema.parse({
				personal: {
					firstName: "Ada",
					lastName: "Lovelace",
					email: "ada@example.com",
					phone: "555-0100",
					country: "United States",
				},
				workAuthorization: {
					authorizedInUS: true,
					requiresSponsorship: false,
				},
				activeVariantId: "v-staff",
				variants: [
					{
						id: "v-staff",
						name: "Staff Engineer",
						fileName: "Ada_Staff_Resume.pdf",
						blobKey: "blob-staff",
						coverLetterFileName: "Ada_Cover_Letter.pdf",
						coverLetterBlobKey: "blob-cl",
						createdAt: "2026-01-01T00:00:00Z",
						updatedAt: "2026-01-01T00:00:00Z",
					},
				],
			});
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({ theme: "dark" });

		const activeUrl = "https://boards.greenhouse.io/acme/jobs/555";
		const sentMessages: Array<Record<string, unknown>> = [];

		(globalThis as Record<string, unknown>).chrome = {
			tabs: {
				query: async () => [{ id: 22, url: activeUrl }],
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
			},
			storage: {
				onChanged: { addListener: () => {}, removeListener: () => {} },
			},
			runtime: {
				onMessage: { addListener: () => {}, removeListener: () => {} },
				sendMessage: async (msg: Record<string, unknown>) => {
					sentMessages.push(msg);
					if (msg.type === "SCAN_FRAME") {
						return {
							type: "SCAN_RESULT",
							summary: {
								frameId: 0,
								url: activeUrl,
								atsPlatform: "greenhouse",
								company: "Acme Labs",
								role: "Staff Engineer",
								jobKey: "greenhouse:acme/555",
								jobDescription: "",
								fieldCount: 4,
								requiredCount: 1,
								hasFileInput: false,
								hasAttachmentChip: true,
								hasCaptcha: false,
								hasLoginWall: false,
								gateSeverity: "none",
								gateReasons: [],
								fields: [],
							},
						};
					}
					if (msg.type === "GET_RESUME_FILE") {
						return {
							type: "RESUME_FILE_RESPONSE",
							found: true,
							fileName: "Ada_Staff_Resume.pdf",
							mimeType: "application/pdf",
							base64Chunks: ["JVBERi0xLjQK"],
						};
					}
					if (msg.type === "ATTACH_GENERATED_FILE") {
						return {
							ok: true,
							status: "attached",
							fileName: "Ada_Staff_Resume.pdf",
						};
					}
					if (msg.type === "FILL_FRAME") {
						return {
							type: "FILL_COMPLETE",
							tabId: 22,
							frameId: 0,
							filledCount: 1,
							totalCount: 1,
							missingFields: [],
							cancelled: false,
							hasCaptcha: false,
							hasLoginWall: false,
							blockedByGate: false,
						};
					}
					return null;
				},
			},
		};

		root = createRootFn(container);
		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		const swapBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Swap on Page",
		);
		expect(swapBtn).toBeDefined();

		await act(async () => {
			swapBtn?.click();
		});
		await flushMicrotasks();

		expect(sentMessages.filter((m) => m.type === "FILL_FRAME")).toHaveLength(0);
		expect(sentMessages.find((m) => m.type === "GET_RESUME_FILE")).toEqual({
			type: "GET_RESUME_FILE",
			variantId: "v-staff",
			kind: "resume",
		});
		expect(sentMessages.find((m) => m.type === "ATTACH_GENERATED_FILE")).toEqual({
			type: "ATTACH_GENERATED_FILE",
			tabId: 22,
			frameId: 0,
			targetKind: "resume",
			fileName: "Ada_Staff_Resume.pdf",
			mimeType: "application/pdf",
			base64Chunks: ["JVBERi0xLjQK"],
		});

		const fillPageBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Fill Page",
		);
		expect(fillPageBtn).toBeDefined();

		await act(async () => {
			fillPageBtn?.click();
		});
		await flushMicrotasks();

		const fillMsgs = sentMessages.filter((m) => m.type === "FILL_FRAME");
		expect(fillMsgs).toHaveLength(1);
		expect(fillMsgs[0]?.overwriteExisting).toBe(false);
		expect(fillMsgs[0]?.replaceDocuments).toBe(false);
	});

	it("SidePanelApp hides Swap on Page when only non-document file inputs exist (hasFileInput true, hasDocumentFileInput false)", async () => {
		const { SidePanelApp } = await import("../../src/entrypoints/sidepanel/SidePanelApp");
		const activeUrl = "https://boards.greenhouse.io/acme/jobs/556";
		localStore.getProfile = async () =>
			CandidateProfileSchema.parse({
				personal: {
					firstName: "Ada",
					lastName: "Lovelace",
					email: "ada@example.com",
					phone: "555-0100",
					country: "United States",
				},
				workAuthorization: {
					authorizedInUS: true,
					requiresSponsorship: false,
				},
				activeVariantId: "v-staff",
				variants: [
					{
						id: "v-staff",
						name: "Staff Engineer",
						fileName: "Ada_Staff_Resume.pdf",
						blobKey: "blob-staff",
						createdAt: "2026-01-01T00:00:00Z",
						updatedAt: "2026-01-01T00:00:00Z",
					},
				],
			});
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({ theme: "dark" });

		(globalThis as Record<string, unknown>).chrome = {
			tabs: {
				query: async () => [{ id: 23, url: activeUrl }],
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
			},
			storage: {
				onChanged: { addListener: () => {}, removeListener: () => {} },
			},
			runtime: {
				onMessage: { addListener: () => {}, removeListener: () => {} },
				sendMessage: async (msg: Record<string, unknown>) => {
					if (msg.type === "SCAN_FRAME") {
						return {
							type: "SCAN_RESULT",
							summary: {
								frameId: 0,
								url: activeUrl,
								atsPlatform: "greenhouse",
								company: "Acme Labs",
								role: "Staff Engineer",
								jobKey: "greenhouse:acme/556",
								jobDescription: "",
								fieldCount: 1,
								requiredCount: 0,
								hasFileInput: true,
								hasDocumentFileInput: false,
								hasAttachmentChip: false,
								hasCaptcha: false,
								hasLoginWall: false,
								gateSeverity: "none",
								gateReasons: [],
								fields: [],
							},
						};
					}
					return null;
				},
			},
		};

		root = createRootFn(container);
		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		const swapBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Swap on Page",
		);
		expect(swapBtn).toBeUndefined();
	});

	it("SidePanelApp ignores non-document video input labeled Cover Letter Video and matches valid cover-letter file inputs", async () => {
		const { SidePanelApp } = await import("../../src/entrypoints/sidepanel/SidePanelApp");
		const activeUrl = "https://acme.myworkdayjobs.com/en-US/careers/job/999";

		const setupPanel = async (fields: Record<string, unknown>[]) => {
			localStore.getProfile = async () =>
				CandidateProfileSchema.parse({
					personal: {
						firstName: "Ada",
						lastName: "Lovelace",
						email: "ada@example.com",
						phone: "555-0100",
						country: "United States",
					},
					workAuthorization: {
						authorizedInUS: true,
						requiresSponsorship: false,
					},
					activeVariantId: "v-staff",
					variants: [
						{
							id: "v-staff",
							name: "Staff Engineer",
							fileName: "Ada_Staff_Resume.pdf",
							blobKey: "blob-staff",
							createdAt: "2026-01-01T00:00:00Z",
							updatedAt: "2026-01-01T00:00:00Z",
						},
					],
				});
			localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
			localStore.getHistory = async () => HistoryStoreSchema.parse({});
			localStore.getSettings = async () =>
				ExtensionSettingsSchema.parse({
					theme: "dark",
					aiProvider: "gemini",
					apiKeys: { gemini: "test-key" },
				});

			(globalThis as Record<string, unknown>).chrome = {
				tabs: {
					query: async () => [{ id: 24, url: activeUrl }],
					onActivated: { addListener: () => {}, removeListener: () => {} },
					onUpdated: { addListener: () => {}, removeListener: () => {} },
				},
				storage: {
					onChanged: { addListener: () => {}, removeListener: () => {} },
				},
				runtime: {
					onMessage: { addListener: () => {}, removeListener: () => {} },
					sendMessage: async (msg: Record<string, unknown>) => {
						if (msg.type === "SCAN_FRAME") {
							return {
								type: "SCAN_RESULT",
								summary: {
									frameId: 0,
									url: activeUrl,
									atsPlatform: "workday",
									company: "Acme Labs",
									role: "Staff Engineer",
									jobKey: "workday:acme/999",
									jobDescription: "Build reliable systems.",
									fieldCount: fields.length,
									requiredCount: 0,
									hasFileInput: true,
									hasDocumentFileInput: fields.some((f) => f.fileCategory !== "non_document"),
									hasAttachmentChip: false,
									hasCaptcha: false,
									hasLoginWall: false,
									gateSeverity: "none",
									gateReasons: [],
									fields,
								},
							};
						}
						if (msg.type === "ASK_AI_COVER_LETTER") {
							return { ok: true, text: "Dear Hiring Manager,\n\nI am excited to apply." };
						}
						return null;
					},
				},
			};

			if (root) {
				await act(async () => {
					root?.unmount();
				});
			}
			root = createRootFn(container);
			await act(async () => {
				root?.render(<SidePanelApp />);
			});
			await flushMicrotasks();

			const generateBtn = Array.from(container.querySelectorAll("button")).find((b) =>
				b.textContent?.includes("Generate Cover Letter"),
			);
			expect(generateBtn).toBeDefined();
			await act(async () => {
				generateBtn?.click();
			});
			await flushMicrotasks();
		};

		// 1. Non-document video input labeled "Cover Letter Video" must NOT offer "Attach as PDF"
		await setupPanel([
			{
				fieldId: "f-0-1",
				frameId: 0,
				name: "cover_letter_video",
				id: "cover_letter_video",
				automationId: "",
				label: "Cover Letter Video",
				normalizedLabel: "cover letter video",
				placeholder: "",
				ariaLabel: "",
				accept: "video/*",
				kind: "file",
				required: false,
				maxLength: null,
				options: [],
				currentValue: "",
				selector: "#cover_letter_video",
				isEeo: false,
				isOpenEnded: false,
				filled: false,
				fillSource: "none",
			},
		]);
		expect(
			Array.from(container.querySelectorAll("button")).find((b) =>
				b.textContent?.includes("Attach as PDF"),
			),
		).toBeUndefined();

		// 2. Workday input with persisted fileCategory: "cover_letter" MUST offer "Attach as PDF"
		await setupPanel([
			{
				fieldId: "f-0-2",
				frameId: 0,
				name: "",
				id: "wd-cl",
				automationId: "file-upload-input-ref",
				label: "",
				normalizedLabel: "",
				placeholder: "",
				ariaLabel: "",
				accept: ".pdf,.doc,.docx",
				fileCategory: "cover_letter",
				kind: "file",
				required: false,
				maxLength: null,
				options: [],
				currentValue: "",
				selector: "#wd-cl",
				isEeo: false,
				isOpenEnded: false,
				filled: false,
				fillSource: "none",
			},
		]);
		expect(
			Array.from(container.querySelectorAll("button")).find((b) =>
				b.textContent?.includes("Attach as PDF"),
			),
		).toBeDefined();

		// 3. Input with ariaLabel: "Cover Letter" and no fileCategory falls back to isCoverLetterFileField and offers "Attach as PDF"
		await setupPanel([
			{
				fieldId: "f-0-3",
				frameId: 0,
				name: "attachment",
				id: "attachment",
				automationId: "",
				label: "",
				normalizedLabel: "",
				placeholder: "",
				ariaLabel: "Cover Letter",
				accept: ".pdf,.docx",
				kind: "file",
				required: false,
				maxLength: null,
				options: [],
				currentValue: "",
				selector: "#attachment",
				isEeo: false,
				isOpenEnded: false,
				filled: false,
				fillSource: "none",
			},
		]);
		expect(
			Array.from(container.querySelectorAll("button")).find((b) =>
				b.textContent?.includes("Attach as PDF"),
			),
		).toBeDefined();
	});
});

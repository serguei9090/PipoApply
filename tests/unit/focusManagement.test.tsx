import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act, useRef, useState } from "react";
import type { Root } from "react-dom/client";
import { ConfirmDialog } from "../../src/components/common";
import {
	focusElementSafely,
	getAdjacentIndexAfterRemoval,
	getFocusableElements,
	useRemovalFocus,
	useTransitionFocus,
} from "../../src/components/ui";
import {
	type CandidateProfile,
	CandidateProfileSchema,
	type DictionaryStore,
	DictionaryStoreSchema,
	type EducationEntry,
	type ExperienceEntry,
	ExtensionSettingsSchema,
	HistoryStoreSchema,
	type ResumeVariant,
	SCHEMA_VERSION,
} from "../../src/core/schema";
import { STORAGE_KEYS, blobVault, localStore } from "../../src/core/storage";
import { DashboardApp } from "../../src/entrypoints/dashboard/DashboardApp";
import { SidePanelApp } from "../../src/entrypoints/sidepanel/SidePanelApp";
import { DictionaryView } from "../../src/features/dictionary/components/DictionaryView";
import { OnboardingWizard } from "../../src/features/onboarding/components/OnboardingWizard";
import { ProfileStrengthCard } from "../../src/features/onboarding/components/ProfileStrengthCard";
import { EducationList } from "../../src/features/profile/components/EducationList";
import { ExperienceList } from "../../src/features/profile/components/ExperienceList";
import { ProfileForm } from "../../src/features/profile/components/ProfileForm";
import { ProfileDiffView } from "../../src/features/vault/components/ProfileDiffModal";
import { ResumeVaultView } from "../../src/features/vault/components/ResumeVaultView";
import { computeProfileDiff } from "../../src/features/vault/utils/profileDiff";

async function flushMicrotasks() {
	await act(async () => {
		await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

function expectFocused(target: Element | null | undefined, label: string) {
	const active = document.activeElement;
	if (!target || active !== target) {
		const activeDesc = active
			? `<${active.tagName.toLowerCase()} aria-label="${active.getAttribute("aria-label") ?? ""}" text="${(active.textContent ?? "").trim().slice(0, 40)}">`
			: String(active);
		throw new Error(`Expected focus on ${label}, but activeElement was ${activeDesc}`);
	}
}

function makePopulatedProfile(overrides?: Partial<CandidateProfile>): CandidateProfile {
	const base = CandidateProfileSchema.parse({
		onboardingCompleted: true,
		personal: {
			firstName: "Jane",
			lastName: "Doe",
			fullName: "Jane Doe",
			email: "jane@example.com",
			phone: "555-123-4567",
			city: "San Francisco",
			state: "CA",
			country: "United States",
			linkedinUrl: "https://linkedin.com/in/janedoe",
		},
		workAuthorization: {
			authorizedInUS: true,
			requiresSponsorship: false,
			authorizedCountries: ["United States", "Canada", "United Kingdom"],
		},
		skills: ["TypeScript", "React", "SQL"],
		experience: [
			{
				id: "exp-1",
				company: "Acme Corp",
				title: "Senior Engineer",
				location: "Remote",
				startDate: "2022",
				endDate: "Present",
				current: true,
				summary: "",
				bullets: ["Built autofill engine"],
			},
			{
				id: "exp-2",
				company: "Beta LLC",
				title: "Software Engineer",
				location: "NYC",
				startDate: "2019",
				endDate: "2022",
				current: false,
				summary: "",
				bullets: ["Shipped web apps"],
			},
		],
		education: [
			{
				id: "edu-1",
				school: "State University",
				degree: "BS",
				fieldOfStudy: "Computer Science",
				startDate: "2015",
				endDate: "2019",
				gpa: "3.9",
			},
			{
				id: "edu-2",
				school: "Tech Institute",
				degree: "MS",
				fieldOfStudy: "Data Science",
				startDate: "2019",
				endDate: "2021",
				gpa: "4.0",
			},
		],
	});
	return { ...base, ...overrides };
}

function makeVariant(id: string, name: string, withCoverLetter = false): ResumeVariant {
	return {
		id,
		name,
		fileName: `${id}.pdf`,
		mimeType: "application/pdf",
		fileSizeBytes: 2048,
		blobKey: `blob-${id}`,
		coverLetterBlobKey: withCoverLetter ? `cl-${id}` : null,
		coverLetterFileName: withCoverLetter ? `${id}-cover.pdf` : "",
		coverLetterMimeType: withCoverLetter ? "application/pdf" : "",
		coverLetterSizeBytes: withCoverLetter ? 1024 : 0,
		skills: ["TypeScript"],
		summary: "Experienced engineer",
		rawText: "Jane Doe Engineer",
		createdAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-01T00:00:00.000Z",
	};
}

function makeMockPort(name = "pipoapply-sidepanel") {
	const messageListeners: Array<(msg: unknown) => void> = [];
	const disconnectListeners: Array<() => void> = [];
	const port = {
		name,
		postMessage: () => {},
		disconnect: () => {
			for (const listener of [...disconnectListeners]) {
				listener();
			}
		},
		onMessage: {
			addListener: (fn: (msg: unknown) => void) => {
				messageListeners.push(fn);
			},
			removeListener: (fn: (msg: unknown) => void) => {
				const idx = messageListeners.indexOf(fn);
				if (idx >= 0) messageListeners.splice(idx, 1);
			},
		},
		onDisconnect: {
			addListener: (fn: () => void) => {
				disconnectListeners.push(fn);
			},
			removeListener: (fn: () => void) => {
				const idx = disconnectListeners.indexOf(fn);
				if (idx >= 0) disconnectListeners.splice(idx, 1);
			},
		},
	} as unknown as chrome.runtime.Port;

	return { port };
}

describe("Shared focus management hooks, ConfirmDialog fallback, and WCAG 2.4.3 workflows", () => {
	let happyWindow: Window;
	let container: HTMLDivElement;
	let root: Root | null = null;
	let createRootFn: typeof import("react-dom/client").createRoot;
	let originalBlobDelete: typeof blobVault.delete;

	const originalGlobals = {
		window: globalThis.window,
		document: globalThis.document,
		navigator: globalThis.navigator,
		Element: globalThis.Element,
		HTMLElement: globalThis.HTMLElement,
		HTMLButtonElement: globalThis.HTMLButtonElement,
		HTMLInputElement: globalThis.HTMLInputElement,
		HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
		HTMLSelectElement: globalThis.HTMLSelectElement,
		Node: globalThis.Node,
		Event: globalThis.Event,
		MouseEvent: globalThis.MouseEvent,
		KeyboardEvent: globalThis.KeyboardEvent,
		FocusEvent: globalThis.FocusEvent,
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
			Element: happyWindow.Element,
			HTMLElement: happyWindow.HTMLElement,
			HTMLButtonElement: happyWindow.HTMLButtonElement,
			HTMLInputElement: happyWindow.HTMLInputElement,
			HTMLTextAreaElement: happyWindow.HTMLTextAreaElement,
			HTMLSelectElement: happyWindow.HTMLSelectElement,
			Node: happyWindow.Node,
			Event: happyWindow.Event,
			MouseEvent: happyWindow.MouseEvent,
			KeyboardEvent: happyWindow.KeyboardEvent,
			FocusEvent: happyWindow.FocusEvent,
			MutationObserver: happyWindow.MutationObserver,
			CSSStyleSheet: happyWindow.CSSStyleSheet,
			CSS: happyWindow.CSS,
			matchMedia: () => ({
				matches: false,
				media: "",
				onchange: null,
				addEventListener: () => {},
				removeEventListener: () => {},
				addListener: () => {},
				removeListener: () => {},
				dispatchEvent: () => false,
			}),
			IS_REACT_ACT_ENVIRONMENT: true,
		});

		const storeData: Record<string, unknown> = {};
		const changeListeners: Array<
			(changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void
		> = [];
		const mockChrome = {
			storage: {
				local: {
					get: async (keys?: string | string[] | Record<string, unknown> | null) => {
						if (!keys) return { ...storeData };
						if (typeof keys === "string") {
							return keys in storeData ? { [keys]: storeData[keys] } : {};
						}
						if (Array.isArray(keys)) {
							const out: Record<string, unknown> = {};
							for (const k of keys) {
								if (k in storeData) out[k] = storeData[k];
							}
							return out;
						}
						const out: Record<string, unknown> = {};
						for (const [k, def] of Object.entries(keys)) {
							out[k] = k in storeData ? storeData[k] : def;
						}
						return out;
					},
					set: async (items: Record<string, unknown>) => {
						const changes: Record<string, chrome.storage.StorageChange> = {};
						for (const [k, v] of Object.entries(items)) {
							changes[k] = { oldValue: storeData[k], newValue: v };
							storeData[k] = v;
						}
						for (const fn of [...changeListeners]) {
							fn(changes, "local");
						}
					},
					remove: async (keys: string | string[]) => {
						const list = Array.isArray(keys) ? keys : [keys];
						for (const k of list) {
							Reflect.deleteProperty(storeData, k);
						}
					},
					clear: async () => {
						for (const k of Object.keys(storeData)) {
							Reflect.deleteProperty(storeData, k);
						}
					},
				},
				onChanged: {
					addListener: (
						fn: (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void,
					) => {
						changeListeners.push(fn);
					},
					removeListener: (
						fn: (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void,
					) => {
						const idx = changeListeners.indexOf(fn);
						if (idx >= 0) changeListeners.splice(idx, 1);
					},
				},
			},
			runtime: {
				connect: () => makeMockPort().port,
				sendMessage: async () => ({ ok: true }),
				onMessage: {
					addListener: () => {},
					removeListener: () => {},
				},
				getURL: (path: string) => `chrome-extension://test-id/${path}`,
			},
			tabs: {
				query: async () => [{ id: 1, url: "chrome://extensions", windowId: 1 }],
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
				create: async () => ({ id: 2 }),
			},
			permissions: {
				contains: async () => false,
				request: async () => false,
				onAdded: { addListener: () => {}, removeListener: () => {} },
				onRemoved: { addListener: () => {}, removeListener: () => {} },
			},
		};
		(globalThis as Record<string, unknown>).chrome = mockChrome;

		await localStore.clear();
		originalBlobDelete = blobVault.delete;
		blobVault.delete = async () => {};

		container = document.createElement("div");
		document.body.appendChild(container);
		const reactDomClient = await import("react-dom/client");
		createRootFn = reactDomClient.createRoot;
		root = createRootFn(container);
	});

	afterEach(async () => {
		blobVault.delete = originalBlobDelete;
		if (root) {
			await act(async () => {
				root?.unmount();
			});
			root = null;
		}
		await localStore.clear();
		await happyWindow.close();
		Object.assign(globalThis, originalGlobals);
	});

	it("pure focus helpers compute adjacent removal indices and skip disabled/hidden/disconnected targets", () => {
		expect(getAdjacentIndexAfterRemoval(0, 2)).toBe(0);
		expect(getAdjacentIndexAfterRemoval(1, 2)).toBe(1);
		expect(getAdjacentIndexAfterRemoval(2, 2)).toBe(1);
		expect(getAdjacentIndexAfterRemoval(0, 0)).toBeNull();
		expect(getAdjacentIndexAfterRemoval(-1, 3)).toBe(0);

		const disconnected = document.createElement("button");
		expect(focusElementSafely(disconnected)).toBe(false);

		const disabledBtn = document.createElement("button");
		disabledBtn.disabled = true;
		container.appendChild(disabledBtn);
		expect(focusElementSafely(disabledBtn)).toBe(false);

		const hiddenBtn = document.createElement("button");
		hiddenBtn.hidden = true;
		container.appendChild(hiddenBtn);
		expect(focusElementSafely(hiddenBtn)).toBe(false);

		const validBtn = document.createElement("button");
		container.appendChild(validBtn);
		expect(focusElementSafely(validBtn, { preventScroll: true })).toBe(true);
		expect(document.activeElement).toBe(validBtn);
	});

	it("useTransitionFocus never steals focus on mount and focuses target only when requested", async () => {
		function Harness() {
			const [view, setView] = useState<"a" | "b">("a");
			const headingRef = useRef<HTMLHeadingElement>(null);
			const { requestFocus } = useTransitionFocus({
				targetRef: headingRef,
				transitionKey: view,
				preventScroll: true,
			});
			return (
				<div>
					<button type="button" id="initial-btn">
						Initial
					</button>
					{view === "a" ? (
						<button
							type="button"
							id="switch-btn"
							onClick={() => {
								requestFocus();
								setView("b");
							}}
						>
							Go B
						</button>
					) : (
						<h2 ref={headingRef} tabIndex={-1} id="view-b-heading">
							View B
						</h2>
					)}
				</div>
			);
		}

		await act(async () => {
			root?.render(<Harness />);
		});
		const initialBtn = container.querySelector<HTMLButtonElement>("#initial-btn");
		expect(initialBtn).not.toBeNull();
		initialBtn?.focus();
		expect(document.activeElement).toBe(initialBtn);

		const switchBtn = container.querySelector<HTMLButtonElement>("#switch-btn");
		await act(async () => {
			switchBtn?.focus();
			switchBtn?.click();
		});
		const heading = container.querySelector<HTMLHeadingElement>("#view-b-heading");
		expect(document.activeElement).toBe(heading);
	});

	it("useRemovalFocus resolves the first connected valid candidate after unmount", async () => {
		function Harness() {
			const [items, setItems] = useState(["one", "two"]);
			const fallbackRef = useRef<HTMLInputElement>(null);
			const itemRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
			const { scheduleFocus } = useRemovalFocus();

			const remove = (id: string) => {
				const idx = items.indexOf(id);
				const next = items.filter((item) => item !== id);
				const adj = getAdjacentIndexAfterRemoval(idx, next.length);
				const nextId = adj !== null ? next[adj] : null;
				setItems(next);
				scheduleFocus(() => [nextId ? itemRefs.current.get(nextId) : null, fallbackRef]);
			};

			return (
				<div>
					<input ref={fallbackRef} aria-label="Fallback input" />
					{items.map((id) => (
						<button
							key={id}
							ref={(el) => {
								if (el) itemRefs.current.set(id, el);
								else itemRefs.current.delete(id);
							}}
							type="button"
							data-item={id}
							onClick={() => remove(id)}
						>
							Remove {id}
						</button>
					))}
				</div>
			);
		}

		await act(async () => {
			root?.render(<Harness />);
		});

		const firstBtn = container.querySelector<HTMLButtonElement>('[data-item="one"]');
		await act(async () => {
			firstBtn?.focus();
			firstBtn?.click();
		});
		const secondBtn = container.querySelector<HTMLButtonElement>('[data-item="two"]');
		expect(document.activeElement).toBe(secondBtn);

		await act(async () => {
			secondBtn?.click();
		});
		const fallbackInput = container.querySelector<HTMLInputElement>(
			'input[aria-label="Fallback input"]',
		);
		expect(document.activeElement).toBe(fallbackInput);
	});

	it("ConfirmDialog forwards fallbackFocusRef when trigger unmounts and respects shouldRestoreFocus", async () => {
		function Harness({ suppressRestore }: { suppressRestore: boolean }) {
			const [showTrigger, setShowTrigger] = useState(true);
			const [open, setOpen] = useState(false);
			const fallbackRef = useRef<HTMLButtonElement>(null);
			return (
				<div>
					<button ref={fallbackRef} type="button" id="fallback-target">
						Fallback
					</button>
					{showTrigger ? (
						<button type="button" id="open-confirm" onClick={() => setOpen(true)}>
							Delete item
						</button>
					) : null}
					<ConfirmDialog
						open={open}
						title="Delete Item"
						message="Are you sure?"
						confirmLabel="Delete"
						fallbackFocusRef={fallbackRef}
						shouldRestoreFocus={() => !suppressRestore}
						onConfirm={() => {
							setShowTrigger(false);
							setOpen(false);
						}}
						onCancel={() => setOpen(false)}
					/>
				</div>
			);
		}

		await act(async () => {
			root?.render(<Harness suppressRestore={false} />);
		});
		const trigger = container.querySelector<HTMLButtonElement>("#open-confirm");
		await act(async () => {
			trigger?.focus();
			trigger?.click();
		});
		const confirmBtn = Array.from(container.querySelectorAll("button")).find(
			(btn) => btn.textContent?.trim() === "Delete",
		);
		expect(confirmBtn).toBeDefined();
		await act(async () => {
			confirmBtn?.click();
		});
		expect(document.activeElement).toBe(container.querySelector("#fallback-target"));

		// Verify shouldRestoreFocus returning false suppresses focus restoration
		await act(async () => {
			root?.render(<Harness key="suppress-restore" suppressRestore={true} />);
		});
		const fallback = container.querySelector<HTMLButtonElement>("#fallback-target");
		const trigger2 = container.querySelector<HTMLButtonElement>("#open-confirm");
		expect(trigger2).not.toBeNull();
		await act(async () => {
			trigger2?.focus();
			trigger2?.click();
		});
		const cancelBtn = Array.from(container.querySelectorAll("button")).find(
			(btn) => btn.textContent?.trim() === "Cancel",
		);
		expect(cancelBtn).toBeDefined();
		await act(async () => {
			cancelBtn?.click();
		});
		expect(document.activeElement === fallback).toBe(false);
		expect(document.activeElement === trigger2).toBe(false);
	});

	it("DashboardApp moves focus to main on in-view switches while preserving sidebar click focus", async () => {
		const profile = makePopulatedProfile({ variants: [] });
		await localStore.setProfile(profile);
		await localStore.setDictionary(DictionaryStoreSchema.parse({ entries: [] }));
		await localStore.setHistory(HistoryStoreSchema.parse({ entries: [] }));
		await localStore.setSettings(ExtensionSettingsSchema.parse({}));

		const origListQuarantines = localStore.listQuarantines;
		localStore.listQuarantines = async () => [
			{
				key: STORAGE_KEYS.dictionary,
				quarantinedAt: "2026-01-01T00:00:00.000Z",
				schemaVersion: SCHEMA_VERSION,
				rawPayload: { entries: "not-an-array" },
				issues: [{ path: "entries", message: "Expected array" }],
			},
		];

		try {
			await act(async () => {
				root?.render(<DashboardApp />);
			});
			await flushMicrotasks();

			const main = container.querySelector<HTMLElement>("main");
			expect(main).not.toBeNull();
			expect(main?.getAttribute("tabindex")).toBe("-1");

			// 1. Sidebar click should NOT steal focus from the clicked sidebar button
			const dictionaryNavBtn = Array.from(container.querySelectorAll("nav button")).find((btn) =>
				btn.textContent?.includes("Dictionary"),
			) as HTMLButtonElement | undefined;
			expect(dictionaryNavBtn).toBeDefined();
			await act(async () => {
				dictionaryNavBtn?.focus();
				dictionaryNavBtn?.click();
			});
			expectFocused(dictionaryNavBtn, "Dictionary sidebar nav button");

			// 2. QuarantineBanner onOpenSettings moves focus to main
			const openSettingsBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
				btn.textContent?.includes("View in Settings"),
			) as HTMLButtonElement | undefined;
			expect(openSettingsBtn).toBeDefined();
			await act(async () => {
				openSettingsBtn?.focus();
				openSettingsBtn?.click();
			});
			expectFocused(main, "main landmark after QuarantineBanner Open Settings");

			// 3. Switch back to Profile via sidebar, then click "Import from Resume" (onImportResume)
			const profileNavBtn = Array.from(container.querySelectorAll("nav button")).find((btn) =>
				btn.textContent?.includes("Profile"),
			) as HTMLButtonElement | undefined;
			await act(async () => {
				profileNavBtn?.focus();
				profileNavBtn?.click();
			});
			const importBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
				btn.textContent?.includes("Import from Resume"),
			) as HTMLButtonElement | undefined;
			expect(importBtn).toBeDefined();
			await act(async () => {
				importBtn?.focus();
				importBtn?.click();
			});
			expectFocused(main, "main landmark after ProfileForm onImportResume");

			// 4. Dirty ProfileForm -> trigger unsaved modal -> Discard & Switch focuses main
			await act(async () => {
				profileNavBtn?.focus();
				profileNavBtn?.click();
			});
			const firstNameInput = Array.from(container.querySelectorAll("input")).find(
				(input) => input.value === "Jane",
			);
			expect(firstNameInput).toBeDefined();
			await act(async () => {
				if (firstNameInput) {
					const setter = Object.getOwnPropertyDescriptor(
						happyWindow.HTMLInputElement.prototype,
						"value",
					)?.set;
					setter?.call(firstNameInput, "Janet");
					firstNameInput.dispatchEvent(new Event("input", { bubbles: true }));
				}
			});
			await act(async () => {
				dictionaryNavBtn?.focus();
				dictionaryNavBtn?.click();
			});
			const discardBtn = Array.from(container.querySelectorAll("button")).find(
				(btn) => btn.textContent?.trim() === "Discard & Switch",
			);
			expect(discardBtn).toBeDefined();
			await act(async () => {
				discardBtn?.click();
			});
			expectFocused(main, "main landmark after Discard & Switch");

			// 5. Dirty ProfileForm -> trigger unsaved modal -> Save & Switch focuses main
			await act(async () => {
				profileNavBtn?.focus();
				profileNavBtn?.click();
			});
			const firstNameInput2 = Array.from(container.querySelectorAll("input")).find(
				(input) => input.value === "Jane",
			);
			await act(async () => {
				if (firstNameInput2) {
					const setter = Object.getOwnPropertyDescriptor(
						happyWindow.HTMLInputElement.prototype,
						"value",
					)?.set;
					setter?.call(firstNameInput2, "Janelle");
					firstNameInput2.dispatchEvent(new Event("input", { bubbles: true }));
				}
			});
			await act(async () => {
				dictionaryNavBtn?.focus();
				dictionaryNavBtn?.click();
			});
			const saveSwitchBtn = Array.from(container.querySelectorAll("button")).find(
				(btn) => btn.textContent?.trim() === "Save & Switch",
			);
			expect(saveSwitchBtn).toBeDefined();
			await act(async () => {
				saveSwitchBtn?.click();
			});
			await flushMicrotasks();
			expectFocused(main, "main landmark after Save & Switch");
		} finally {
			localStore.listQuarantines = origListQuarantines;
		}
	});

	it("DashboardApp focuses main when completing onboarding", async () => {
		const profile = makePopulatedProfile({ onboardingCompleted: false });
		await localStore.setProfile(profile);
		await localStore.setDictionary(DictionaryStoreSchema.parse({ entries: [] }));
		await localStore.setHistory(HistoryStoreSchema.parse({ entries: [] }));
		await localStore.setSettings(ExtensionSettingsSchema.parse({}));

		await act(async () => {
			root?.render(<DashboardApp />);
		});
		await flushMicrotasks();

		const manualBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
			btn.textContent?.includes("Enter details manually"),
		);
		expect(manualBtn).toBeDefined();
		await act(async () => {
			manualBtn?.click();
		});

		const finishBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
			btn.textContent?.includes("Save & Continue"),
		);
		expect(finishBtn).toBeDefined();
		await act(async () => {
			finishBtn?.click();
		});
		await flushMicrotasks();

		const startApplyingBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
			btn.textContent?.includes("Start Applying"),
		);
		expect(startApplyingBtn).toBeDefined();
		await act(async () => {
			startApplyingBtn?.focus();
			startApplyingBtn?.click();
		});
		await flushMicrotasks();

		const main = container.querySelector<HTMLElement>("main");
		expectFocused(main, "main landmark after completing onboarding");
	});

	it("SidePanelApp focuses the Profile TabPanel when Open Profile is clicked in PageStatusCard", async () => {
		const profile = makePopulatedProfile();
		await localStore.setProfile(profile);
		await localStore.setDictionary(DictionaryStoreSchema.parse({ entries: [] }));
		await localStore.setHistory(HistoryStoreSchema.parse({ entries: [] }));
		await localStore.setSettings(ExtensionSettingsSchema.parse({}));

		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		const openProfileBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
			btn.textContent?.includes("Open Profile"),
		);
		expect(openProfileBtn).toBeDefined();
		await act(async () => {
			openProfileBtn?.focus();
			openProfileBtn?.click();
		});

		const profilePanel = container.querySelector<HTMLElement>('[role="tabpanel"][id$="-profile"]');
		expect(profilePanel).not.toBeNull();
		expect(profilePanel?.hidden).toBe(false);
		expect(document.activeElement).toBe(profilePanel);
	});

	it("OnboardingWizard focuses active step headings on goToStep and focuses ProfileDiffView heading", async () => {
		const profile = makePopulatedProfile({ onboardingCompleted: false });
		await localStore.setProfile(profile);

		await act(async () => {
			root?.render(
				<OnboardingWizard
					profile={profile}
					settings={ExtensionSettingsSchema.parse({})}
					onProfileChange={() => {}}
					onComplete={() => {}}
				/>,
			);
		});

		const manualBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
			btn.textContent?.includes("Enter details manually"),
		);
		expect(manualBtn).toBeDefined();
		await act(async () => {
			manualBtn?.focus();
			manualBtn?.click();
		});

		const step2Heading = Array.from(container.querySelectorAll("h2")).find((h) =>
			h.textContent?.includes("Step 2:"),
		);
		expect(step2Heading).toBeDefined();
		expectFocused(step2Heading, "Step 2 heading");

		const backBtn = Array.from(container.querySelectorAll("button")).find(
			(btn) => btn.textContent?.trim() === "Back",
		);
		await act(async () => {
			backBtn?.focus();
			backBtn?.click();
		});
		const step1Heading = Array.from(container.querySelectorAll("h2")).find((h) =>
			h.textContent?.includes("Step 1:"),
		);
		expect(step1Heading).toBeDefined();
		expectFocused(step1Heading, "Step 1 heading");

		// Verify ProfileDiffView headingRef receives focus when entering diff review
		const computedDiff = computeProfileDiff(profile, {
			personal: {
				firstName: "Janet",
				email: "janet@example.com",
			},
		});
		function DiffReviewHarness() {
			const diffHeadingRef = useRef<HTMLHeadingElement>(null);
			const [showDiff, setShowDiff] = useState(false);
			const { requestFocus } = useTransitionFocus({
				targetRef: diffHeadingRef,
				transitionKey: showDiff,
			});
			return (
				<div>
					{showDiff ? (
						<ProfileDiffView
							variantName="Updated Resume"
							diff={computedDiff}
							onApply={() => {}}
							onKeepCurrent={() => setShowDiff(false)}
							headingRef={diffHeadingRef}
						/>
					) : (
						<button
							type="button"
							onClick={() => {
								setShowDiff(true);
								requestFocus();
							}}
						>
							Open Diff Review
						</button>
					)}
				</div>
			);
		}

		await act(async () => {
			root?.render(<DiffReviewHarness />);
		});
		const openDiffBtn = Array.from(container.querySelectorAll("button")).find(
			(btn) => btn.textContent?.trim() === "Open Diff Review",
		);
		await act(async () => {
			openDiffBtn?.focus();
			openDiffBtn?.click();
		});
		const diffHeading = container.querySelector("h1");
		expect(diffHeading?.textContent).toContain("Review Master Profile Updates");
		expectFocused(diffHeading, "ProfileDiffView h1 heading");
	});

	it("ProfileStrengthCard preserves the exact toggle button element and focus across expand/collapse and moves focus on dismiss", async () => {
		const profile = makePopulatedProfile({ variants: [] });

		function Harness() {
			const fallbackRef = useRef<HTMLButtonElement>(null);
			return (
				<div>
					<ProfileStrengthCard
						profile={profile}
						compact
						dismissFallbackFocusRef={fallbackRef}
						onNavigate={() => {}}
					/>
					<button ref={fallbackRef} type="button" id="after-card-btn">
						Next Control
					</button>
				</div>
			);
		}

		await act(async () => {
			root?.render(<Harness />);
		});

		const toggleBefore = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Expand profile strength"]',
		);
		expect(toggleBefore).not.toBeNull();
		await act(async () => {
			toggleBefore?.focus();
			toggleBefore?.click();
		});
		const toggleAfterExpand = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Collapse profile strength"]',
		);
		expect(toggleAfterExpand).toBe(toggleBefore);
		expect(document.activeElement).toBe(toggleBefore);

		await act(async () => {
			toggleAfterExpand?.click();
		});
		const toggleAfterCollapse = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Expand profile strength"]',
		);
		expect(toggleAfterCollapse).toBe(toggleBefore);
		expect(document.activeElement).toBe(toggleBefore);

		const dismissBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Dismiss profile strength"]',
		);
		expect(dismissBtn).not.toBeNull();
		await act(async () => {
			dismissBtn?.focus();
			dismissBtn?.click();
		});
		expect(document.activeElement).toBe(container.querySelector("#after-card-btn"));
	});

	it("ExperienceList and EducationList move focus to Undo on remove and to adjacent item or Add button on dismiss", async () => {
		const initialExp: ExperienceEntry[] = makePopulatedProfile().experience;
		function ExpHarness() {
			const [items, setItems] = useState(initialExp);
			return <ExperienceList items={items} onChange={setItems} />;
		}

		await act(async () => {
			root?.render(<ExpHarness />);
		});

		const removeFirstRole = container.querySelector<HTMLButtonElement>(
			'button[aria-label^="Remove role 1"]',
		);
		await act(async () => {
			removeFirstRole?.focus();
			removeFirstRole?.click();
		});
		const undoBtn = Array.from(container.querySelectorAll("button")).find(
			(btn) => btn.textContent?.trim() === "Undo",
		);
		expect(undoBtn).toBeDefined();
		expectFocused(undoBtn, "ExperienceList Undo button");
		const liveStatus = container.querySelector('[role="status"]');
		expect(liveStatus?.textContent).toContain("Removed Senior Engineer at Acme Corp");

		const dismissUndoBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Dismiss"]',
		);
		await act(async () => {
			dismissUndoBtn?.focus();
			dismissUndoBtn?.click();
		});
		const remainingTitleInput = Array.from(container.querySelectorAll("input")).find(
			(input) => input.value === "Software Engineer",
		);
		expectFocused(remainingTitleInput, "remaining role title input");

		// Remove the last remaining role and dismiss Undo -> focuses Add Role button
		const removeLastRole = container.querySelector<HTMLButtonElement>(
			'button[aria-label^="Remove role 1"]',
		);
		await act(async () => {
			removeLastRole?.focus();
			removeLastRole?.click();
		});
		const dismissUndoBtn2 = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Dismiss"]',
		);
		await act(async () => {
			dismissUndoBtn2?.focus();
			dismissUndoBtn2?.click();
		});
		const addRoleBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
			btn.textContent?.includes("Add Role"),
		);
		expectFocused(addRoleBtn, "Add Role button");

		// EducationList
		const initialEdu: EducationEntry[] = makePopulatedProfile().education;
		function EduHarness() {
			const [items, setItems] = useState(initialEdu);
			return <EducationList items={items} onChange={setItems} />;
		}
		await act(async () => {
			root?.render(<EduHarness />);
		});
		const removeEdu1 = container.querySelector<HTMLButtonElement>(
			'button[aria-label^="Remove education 1"]',
		);
		await act(async () => {
			removeEdu1?.focus();
			removeEdu1?.click();
		});
		const eduUndoBtn = Array.from(container.querySelectorAll("button")).find(
			(btn) => btn.textContent?.trim() === "Undo",
		);
		expectFocused(eduUndoBtn, "EducationList Undo button");
		const eduDismissBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Dismiss"]',
		);
		await act(async () => {
			eduDismissBtn?.focus();
			eduDismissBtn?.click();
		});
		const remainingSchoolInput = Array.from(container.querySelectorAll("input")).find(
			(input) => input.value === "Tech Institute",
		);
		expectFocused(remainingSchoolInput, "remaining school input");
	});

	it("ProfileForm moves focus to adjacent chip remove button or token input when removing country and skill chips", async () => {
		const baseProfile = makePopulatedProfile();
		const profile = makePopulatedProfile({
			workAuthorization: {
				...baseProfile.workAuthorization,
				authorizedInUS: true,
				requiresSponsorship: false,
				willingToRelocate: null,
				noticePeriod: "",
				authorizedCountries: ["Canada", "Germany"],
			},
			skills: ["TypeScript", "SQL"],
		});

		await act(async () => {
			root?.render(<ProfileForm profile={profile} onSaved={() => {}} />);
		});

		// Country chips: remove Canada -> focuses Germany remove button; remove Germany -> focuses Authorized Work Countries input
		const removeCanada = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Remove authorized country Canada"]',
		);
		await act(async () => {
			removeCanada?.focus();
			removeCanada?.click();
		});
		const removeGermany = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Remove authorized country Germany"]',
		);
		expect(document.activeElement).toBe(removeGermany);

		await act(async () => {
			removeGermany?.click();
		});
		const countryInput = container.querySelector<HTMLInputElement>(
			'input[placeholder*="United States, Canada"]',
		);
		expect(document.activeElement).toBe(countryInput);

		// Skill chips: remove TypeScript -> focuses SQL remove button; remove SQL -> focuses Profile Skills input
		const removeTs = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Remove skill TypeScript"]',
		);
		await act(async () => {
			removeTs?.focus();
			removeTs?.click();
		});
		const removeSql = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Remove skill SQL"]',
		);
		expect(document.activeElement).toBe(removeSql);

		await act(async () => {
			removeSql?.click();
		});
		const skillInput = container.querySelector<HTMLInputElement>(
			'input[placeholder*="TypeScript, Python, SQL"]',
		);
		expect(document.activeElement).toBe(skillInput);
	});

	it("DictionaryView orders Answer textarea before submit button in DOM and restores focus on confirmed delete", async () => {
		const initialStore: DictionaryStore = DictionaryStoreSchema.parse({
			entries: [
				{
					id: "d-1",
					normalizedLabel: "why do you want this role",
					keywords: ["role"],
					answerValue: "Mission alignment",
					fieldType: "text",
					usageCount: 1,
					createdAt: "2026-01-02T00:00:00.000Z",
					updatedAt: "2026-01-02T00:00:00.000Z",
				},
				{
					id: "d-2",
					normalizedLabel: "how did you hear about us",
					keywords: ["hear"],
					answerValue: "LinkedIn",
					fieldType: "text",
					usageCount: 2,
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});
		await localStore.setDictionary(initialStore);

		function Harness() {
			const [dict, setDict] = useState(initialStore);
			return <DictionaryView dictionary={dict} onDictionaryChange={setDict} />;
		}

		await act(async () => {
			root?.render(<Harness />);
		});

		// 1. Switch Type to "textarea" and verify sequential DOM/Tab order (G59, no positive tabIndex)
		const addForm = container.querySelector("form");
		expect(addForm).not.toBeNull();
		const typeSelect = addForm?.querySelector("select");
		expect(typeSelect).not.toBeNull();
		await act(async () => {
			if (typeSelect) {
				const setter = Object.getOwnPropertyDescriptor(
					happyWindow.HTMLSelectElement.prototype,
					"value",
				)?.set;
				setter?.call(typeSelect, "textarea");
				typeSelect.dispatchEvent(new Event("change", { bubbles: true }));
			}
		});

		const focusables = addForm ? getFocusableElements(addForm) : [];
		const labelsInOrder = focusables.map((el) => {
			if (el.tagName === "BUTTON") return el.getAttribute("aria-label") ?? el.textContent?.trim();
			const id = el.getAttribute("id");
			const label = id ? addForm?.querySelector(`label[for="${id}"]`)?.textContent?.trim() : null;
			return `${el.tagName.toLowerCase()}:${label ?? ""}`;
		});
		expect(labelsInOrder).toEqual([
			"input:Question",
			"select:Type",
			"textarea:Answer",
			"Add dictionary entry",
		]);
		for (const el of focusables) {
			const tabIndexAttr = el.getAttribute("tabindex");
			expect(tabIndexAttr === null || Number(tabIndexAttr) <= 0).toBe(true);
		}

		// 2. Delete first row -> focus moves to second row's Edit button
		const deleteFirst = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Delete why do you want this role"]',
		);
		await act(async () => {
			deleteFirst?.focus();
			deleteFirst?.click();
		});
		const confirmDeleteBtn = Array.from(
			container.querySelectorAll<HTMLButtonElement>("dialog button"),
		).find((btn) => btn.textContent?.trim() === "Delete");
		await act(async () => {
			confirmDeleteBtn?.click();
		});
		await flushMicrotasks();
		const secondRowEdit = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Edit how did you hear about us"]',
		);
		expectFocused(secondRowEdit, "adjacent DictionaryRow Edit button");

		// 3. Delete last remaining row -> focus moves to search input
		const deleteSecond = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Delete how did you hear about us"]',
		);
		await act(async () => {
			deleteSecond?.focus();
			deleteSecond?.click();
		});
		const confirmDeleteBtn2 = Array.from(
			container.querySelectorAll<HTMLButtonElement>("dialog button"),
		).find((btn) => btn.textContent?.trim() === "Delete");
		await act(async () => {
			confirmDeleteBtn2?.click();
		});
		await flushMicrotasks();
		const searchInput = container.querySelector<HTMLInputElement>(
			'input[aria-label="Search saved questions or answers"]',
		);
		expectFocused(searchInput, "DictionaryView search input");
	});

	it("ResumeVaultView restores focus via ConfirmDialog fallbackFocusRef on cover letter removal and variant deletion", async () => {
		const v1 = makeVariant("v1", "Frontend Resume", true);
		const v2 = makeVariant("v2", "Backend Resume", false);
		const initialProfile = makePopulatedProfile({
			variants: [v1, v2],
			activeVariantId: "v1",
		});
		await localStore.setProfile(initialProfile);

		function Harness() {
			const [prof, setProf] = useState(initialProfile);
			return <ResumeVaultView profile={prof} onProfileChange={setProf} />;
		}

		await act(async () => {
			root?.render(<Harness />);
		});

		// 1. Remove paired cover letter from v1 -> focus moves to v1's More options button
		const clMenuTrigger = container.querySelector<HTMLButtonElement>(
			'button[aria-label="More cover letter options for Frontend Resume"]',
		);
		expect(clMenuTrigger).not.toBeNull();
		await act(async () => {
			clMenuTrigger?.focus();
			clMenuTrigger?.click();
		});
		const removeClMenuItem = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Remove cover letter from Frontend Resume"]',
		);
		expect(removeClMenuItem).not.toBeNull();
		await act(async () => {
			removeClMenuItem?.click();
		});
		const confirmRemoveCl = Array.from(
			container.querySelectorAll<HTMLButtonElement>("dialog button"),
		).find((btn) => btn.textContent?.trim() === "Remove");
		await act(async () => {
			confirmRemoveCl?.click();
		});
		await flushMicrotasks();
		const v1MoreBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="More options for Frontend Resume"]',
		);
		expectFocused(v1MoreBtn, "v1 More options button after cover letter removal");

		// 2. Delete v1 -> focus moves to v2's More options button
		await act(async () => {
			v1MoreBtn?.click();
		});
		const deleteV1Item = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Delete Frontend Resume"]',
		);
		await act(async () => {
			deleteV1Item?.click();
		});
		const confirmDeleteV1 = Array.from(
			container.querySelectorAll<HTMLButtonElement>("dialog button"),
		).find((btn) => btn.textContent?.trim() === "Delete");
		await act(async () => {
			confirmDeleteV1?.click();
		});
		await flushMicrotasks();
		const v2MoreBtn = container.querySelector<HTMLButtonElement>(
			'button[aria-label="More options for Backend Resume"]',
		);
		expectFocused(v2MoreBtn, "v2 More options button after deleting v1");

		// 3. Delete last variant v2 -> focus moves to Choose File upload trigger
		await act(async () => {
			v2MoreBtn?.click();
		});
		const deleteV2Item = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Delete Backend Resume"]',
		);
		await act(async () => {
			deleteV2Item?.click();
		});
		const confirmDeleteV2 = Array.from(
			container.querySelectorAll<HTMLButtonElement>("dialog button"),
		).find((btn) => btn.textContent?.trim() === "Delete");
		await act(async () => {
			confirmDeleteV2?.click();
		});
		await flushMicrotasks();
		const chooseFileBtn = Array.from(container.querySelectorAll("button")).find(
			(btn) => btn.textContent?.trim() === "Choose File",
		);
		expectFocused(chooseFileBtn, "Choose File upload button after deleting last variant");
	});
});

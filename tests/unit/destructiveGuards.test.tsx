import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import {
	type CandidateProfile,
	CandidateProfileSchema,
	DictionaryStoreSchema,
	ExtensionSettingsSchema,
	HistoryStoreSchema,
	type QueueState,
	QueueStateSchema,
	SCHEMA_VERSION,
} from "../../src/core/schema";
import { blobVault, localStore } from "../../src/core/storage";
import { OnboardingWizard } from "../../src/features/onboarding/components/OnboardingWizard";
import { TabQueueView } from "../../src/features/queue/components/TabQueueView";
import { JsonBackupPanel } from "../../src/features/settings/components/JsonBackupPanel";

async function flushMicrotasks() {
	await act(async () => {
		await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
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

function selectFileOnInput(input: HTMLInputElement, file: File) {
	Object.defineProperty(input, "files", {
		value: [file],
		configurable: true,
	});
	input.dispatchEvent(new window.Event("change", { bubbles: true }));
}

function buildValidBackupJson(firstName: string, email: string): string {
	return JSON.stringify({
		schemaVersion: SCHEMA_VERSION,
		exportedAt: "2026-12-10T00:00:00.000Z",
		profile: CandidateProfileSchema.parse({
			personal: {
				firstName,
				lastName: "Restored",
				fullName: `${firstName} Restored`,
				email,
			},
		}),
		dictionary: DictionaryStoreSchema.parse({}),
		history: HistoryStoreSchema.parse({}),
		settings: ExtensionSettingsSchema.parse({
			theme: "dark",
			apiKeys: { gemini: "should-be-stripped" },
		}),
		blobs: {},
	});
}

describe("Destructive action confirmation dialogs & safe profile merge", () => {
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
		HTMLDialogElement: globalThis.HTMLDialogElement,
		Event: globalThis.Event,
		MouseEvent: globalThis.MouseEvent,
		File: globalThis.File,
		chrome: (globalThis as Record<string, unknown>).chrome,
		IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
	};

	const originalLocalStore = {
		getProfile: localStore.getProfile,
		setProfile: localStore.setProfile,
		getDictionary: localStore.getDictionary,
		setDictionary: localStore.setDictionary,
		getHistory: localStore.getHistory,
		setHistory: localStore.setHistory,
		getSettings: localStore.getSettings,
		setSettings: localStore.setSettings,
	};

	const originalBlobVault = {
		put: blobVault.put,
		get: blobVault.get,
		delete: blobVault.delete,
	};

	beforeEach(async () => {
		happyWindow = new Window({ url: "https://example.com/dashboard.html" });
		Object.assign(globalThis, {
			window: happyWindow,
			document: happyWindow.document,
			navigator: happyWindow.navigator,
			HTMLElement: happyWindow.HTMLElement,
			HTMLInputElement: happyWindow.HTMLInputElement,
			HTMLDialogElement: happyWindow.HTMLDialogElement,
			Event: happyWindow.Event,
			MouseEvent: happyWindow.MouseEvent,
			File: happyWindow.File,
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
		await happyWindow.close();

		localStore.getProfile = originalLocalStore.getProfile;
		localStore.setProfile = originalLocalStore.setProfile;
		localStore.getDictionary = originalLocalStore.getDictionary;
		localStore.setDictionary = originalLocalStore.setDictionary;
		localStore.getHistory = originalLocalStore.getHistory;
		localStore.setHistory = originalLocalStore.setHistory;
		localStore.getSettings = originalLocalStore.getSettings;
		localStore.setSettings = originalLocalStore.setSettings;

		blobVault.put = originalBlobVault.put;
		blobVault.get = originalBlobVault.get;
		blobVault.delete = originalBlobVault.delete;

		Object.assign(globalThis, originalGlobals);
	});

	describe("JsonBackupPanel confirmation flow", () => {
		it("opens ConfirmDialog for a valid backup file, leaves storage untouched on Cancel, and imports only on Replace Local Data", async () => {
			let storedProfile = CandidateProfileSchema.parse({
				personal: { firstName: "Original", lastName: "User", email: "orig@example.com" },
			});
			let storedSettings = ExtensionSettingsSchema.parse({
				theme: "light",
				apiKeys: { gemini: "local-secret-key" },
			});
			let profileWrites = 0;
			let dictionaryWrites = 0;
			let historyWrites = 0;
			let settingsWrites = 0;
			let blobWrites = 0;
			let importedCallbackCalls = 0;

			localStore.getProfile = async () => storedProfile;
			localStore.setProfile = async (next) => {
				profileWrites += 1;
				storedProfile = next;
			};
			localStore.setDictionary = async () => {
				dictionaryWrites += 1;
			};
			localStore.setHistory = async () => {
				historyWrites += 1;
			};
			localStore.getSettings = async () => storedSettings;
			localStore.setSettings = async (next) => {
				settingsWrites += 1;
				storedSettings = next;
			};
			blobVault.put = async (key, _data, meta) => {
				blobWrites += 1;
				return {
					key,
					fileName: meta.fileName,
					mimeType: meta.mimeType ?? "application/octet-stream",
					sizeBytes: 0,
					data: new ArrayBuffer(0),
					updatedAt: "2026-12-10T00:00:00.000Z",
				};
			};

			root = createRootFn(container);
			await act(async () => {
				root?.render(
					<JsonBackupPanel
						onImported={async () => {
							importedCallbackCalls += 1;
						}}
					/>,
				);
			});

			const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]');
			expect(fileInput).not.toBeNull();

			const validFile = new File(
				[buildValidBackupJson("Ada", "ada@example.com")],
				"pipoapply-backup-2026-12-10.json",
				{ type: "application/json" },
			);

			await act(async () => {
				if (fileInput) selectFileOnInput(fileInput, validFile);
			});
			await flushMicrotasks();

			// Dialog should open with file name, categories, and API key note; no writes yet
			const dialog = container.querySelector("dialog");
			expect(dialog).not.toBeNull();
			expect(dialog?.textContent).toContain("Replace Local Data?");
			expect(dialog?.textContent).toContain("pipoapply-backup-2026-12-10.json");
			expect(dialog?.textContent).toContain("Master Profile");
			expect(dialog?.textContent).toContain("Resume Vault files");
			expect(dialog?.textContent).toContain("Q&A Dictionary");
			expect(dialog?.textContent).toContain("Application History");
			expect(dialog?.textContent).toContain("non-secret Settings");
			expect(dialog?.textContent).toContain("API keys will not be changed");
			expect(profileWrites).toBe(0);
			expect(dictionaryWrites).toBe(0);
			expect(historyWrites).toBe(0);
			expect(settingsWrites).toBe(0);
			expect(blobWrites).toBe(0);
			expect(importedCallbackCalls).toBe(0);

			// Cancel closes dialog without mutating storage
			await act(async () => {
				findButtonByText(container, "Cancel").click();
			});
			await flushMicrotasks();

			expect(container.querySelector("dialog")).toBeNull();
			expect(storedProfile.personal.firstName).toBe("Original");
			expect(profileWrites).toBe(0);
			expect(importedCallbackCalls).toBe(0);

			// Re-select file and confirm import
			await act(async () => {
				if (fileInput) selectFileOnInput(fileInput, validFile);
			});
			await flushMicrotasks();
			expect(container.querySelector("dialog")).not.toBeNull();

			await act(async () => {
				findButtonByText(container, "Replace Local Data").click();
			});
			await flushMicrotasks();

			expect(container.querySelector("dialog")).toBeNull();
			expect(profileWrites).toBe(1);
			expect(dictionaryWrites).toBe(1);
			expect(historyWrites).toBe(1);
			expect(settingsWrites).toBe(1);
			expect(importedCallbackCalls).toBe(1);
			expect(storedProfile.personal.firstName).toBe("Ada");
			expect(storedSettings.theme).toBe("dark");
			expect(storedSettings.apiKeys.gemini).toBe("local-secret-key");
			expect(container.textContent).toContain("Backup imported and validated successfully.");
		});

		it("shows immediate danger Toast for invalid JSON without opening ConfirmDialog", async () => {
			let writes = 0;
			localStore.setProfile = async () => {
				writes += 1;
			};

			root = createRootFn(container);
			await act(async () => {
				root?.render(<JsonBackupPanel onImported={async () => {}} />);
			});

			const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]');
			const invalidFile = new File(["{ not valid json"], "broken.json", {
				type: "application/json",
			});

			await act(async () => {
				if (fileInput) selectFileOnInput(fileInput, invalidFile);
			});
			await flushMicrotasks();

			expect(container.querySelector("dialog")).toBeNull();
			expect(writes).toBe(0);
			expect(container.textContent).toContain("This file could not be read as a PipoApply backup.");
		});
	});

	describe("OnboardingWizard safe profile merge", () => {
		const sampleResumeMd = [
			"# Ada Lovelace",
			"ada.lovelace@example.com | (555) 999-8888 | London, UK",
			"",
			"## Experience",
			"### Analytical Engine Architect — Babbage Labs (2022 - Present)",
			"- Designed the first published algorithm",
			"",
			"## Education",
			"### University of London — B.S. in Mathematics (2018 - 2022)",
			"",
			"## Skills",
			"TypeScript, Algorithms, Mathematics",
		].join("\n");

		it("pre-fills empty profile fields immediately without blocking first-run flow", async () => {
			let savedProfile = CandidateProfileSchema.parse({});
			localStore.setProfile = async (next: CandidateProfile) => {
				savedProfile = structuredClone(next);
			};
			blobVault.put = async (key, _data, meta) => ({
				key,
				fileName: meta.fileName,
				mimeType: meta.mimeType ?? "text/markdown",
				sizeBytes: 0,
				data: new ArrayBuffer(0),
				updatedAt: "2026-12-10T00:00:00.000Z",
			});

			root = createRootFn(container);
			await act(async () => {
				root?.render(
					<OnboardingWizard
						profile={savedProfile}
						onProfileChange={(next) => {
							savedProfile = next;
						}}
						onComplete={() => {}}
					/>,
				);
			});

			const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]');
			expect(fileInput).not.toBeNull();

			const resumeFile = new File([sampleResumeMd], "ada-resume.md", { type: "text/markdown" });
			await act(async () => {
				if (fileInput) selectFileOnInput(fileInput, resumeFile);
			});
			await flushMicrotasks();

			// No modal opened; fields pre-filled immediately
			expect(container.querySelector("dialog")).toBeNull();
			expect(savedProfile.variants.length).toBe(1);
			expect(savedProfile.personal.email).toBe("ada.lovelace@example.com");
			expect(savedProfile.personal.firstName).toBe("Ada");
			expect(savedProfile.experience.length).toBeGreaterThan(0);
			expect(container.textContent).toContain("pre-filled your profile");
		});

		it("preserves manual edits on a populated profile and opens Update Master Profile? modal -> ProfileDiffView", async () => {
			let savedProfile = CandidateProfileSchema.parse({
				personal: {
					firstName: "Grace",
					lastName: "Hopper",
					fullName: "Grace Hopper",
					email: "grace.manual@navy.mil",
					phone: "(555) 111-2222",
				},
				experience: [
					{
						id: "exp-1",
						company: "US Navy",
						title: "Rear Admiral",
						location: "Washington, DC",
						startDate: "2020",
						endDate: "Present",
						current: true,
						description: "",
						bullets: [],
					},
				],
			});
			localStore.setProfile = async (next: CandidateProfile) => {
				savedProfile = structuredClone(next);
			};
			blobVault.put = async (key, _data, meta) => ({
				key,
				fileName: meta.fileName,
				mimeType: meta.mimeType ?? "text/markdown",
				sizeBytes: 0,
				data: new ArrayBuffer(0),
				updatedAt: "2026-12-10T00:00:00.000Z",
			});

			root = createRootFn(container);
			await act(async () => {
				root?.render(
					<OnboardingWizard
						profile={savedProfile}
						onProfileChange={(next) => {
							savedProfile = next;
						}}
						onComplete={() => {}}
					/>,
				);
			});

			const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]');
			const resumeFile = new File([sampleResumeMd], "ada-resume.md", { type: "text/markdown" });
			await act(async () => {
				if (fileInput) selectFileOnInput(fileInput, resumeFile);
			});
			await flushMicrotasks();

			// Variant saved, manual edits preserved, Update Master Profile? modal open
			expect(savedProfile.variants.length).toBe(1);
			expect(savedProfile.personal.firstName).toBe("Grace");
			expect(savedProfile.personal.email).toBe("grace.manual@navy.mil");
			expect(savedProfile.experience[0]?.company).toBe("US Navy");

			const dialog = container.querySelector("dialog");
			expect(dialog).not.toBeNull();
			expect(dialog?.textContent).toContain("Update Master Profile?");

			// Open ProfileDiffView
			await act(async () => {
				findButtonByText(container, "Yes, Review Differences").click();
			});
			await flushMicrotasks();

			expect(container.textContent).toContain("Review Master Profile Updates");
			expect(container.textContent).toContain("Back to Setup Wizard");

			// Select only the Email field checkbox, leaving First Name and Experience untouched
			const labels = Array.from(container.querySelectorAll("label"));
			const emailLabel = labels.find((l) => l.textContent?.includes("ada.lovelace@example.com"));
			expect(emailLabel).toBeDefined();
			const emailCheckbox = emailLabel?.querySelector<HTMLInputElement>('input[type="checkbox"]');
			expect(emailCheckbox).not.toBeNull();

			await act(async () => {
				emailCheckbox?.click();
			});

			// Click Apply Selected Updates
			const applyBtn = Array.from(container.querySelectorAll("button")).find((b) =>
				b.textContent?.includes("Apply Selected Updates"),
			);
			expect(applyBtn).toBeDefined();
			await act(async () => {
				applyBtn?.click();
			});
			await flushMicrotasks();

			// Email updated, manual First Name and Experience preserved
			expect(savedProfile.personal.email).toBe("ada.lovelace@example.com");
			expect(savedProfile.personal.firstName).toBe("Grace");
			expect(savedProfile.experience[0]?.company).toBe("US Navy");
			expect(container.textContent).toContain("applied selected profile updates");
		});
	});

	describe("TabQueueView Clear confirmation dialog", () => {
		function makeQueueState(count: number): QueueState {
			return QueueStateSchema.parse({
				status: "idle",
				items: Array.from({ length: count }, (_, idx) => ({
					id: `q-${idx + 1}`,
					url: `https://job-boards.greenhouse.io/acme/jobs/${1000 + idx}`,
					canonicalUrl: `https://job-boards.greenhouse.io/acme/jobs/${1000 + idx}`,
					company: `Acme ${idx + 1}`,
					role: `Engineer ${idx + 1}`,
					atsPlatform: "greenhouse",
					tabId: null,
					status: "pending",
					reason: "",
					updatedAt: "2026-12-10T00:00:00.000Z",
				})),
			});
		}

		it("opens ConfirmDialog with exact item count on Clear, keeps items intact on Cancel, and clears only on confirm", async () => {
			let clearCalls = 0;
			const state = makeQueueState(3);

			(globalThis as Record<string, unknown>).chrome = {
				runtime: {
					sendMessage: async (msg: Record<string, unknown>) => {
						if (msg.type === "QUEUE_GET_STATE") {
							return { ok: true, state };
						}
						if (msg.type === "QUEUE_CLEAR") {
							clearCalls += 1;
							return { ok: true, state: QueueStateSchema.parse({}) };
						}
						return { ok: false };
					},
				},
				storage: {
					onChanged: {
						addListener: () => {},
						removeListener: () => {},
					},
				},
			};

			root = createRootFn(container);
			await act(async () => {
				root?.render(<TabQueueView />);
			});
			await flushMicrotasks();

			await act(async () => {
				findButtonByText(container, "Clear").click();
			});

			const dialog = container.querySelector("dialog");
			expect(dialog).not.toBeNull();
			expect(dialog?.textContent).toContain("Clear Tab Queue?");
			expect(dialog?.textContent).toContain("3 queued items");
			expect(clearCalls).toBe(0);

			// Cancel does not clear
			await act(async () => {
				findButtonByText(container, "Cancel").click();
			});
			expect(container.querySelector("dialog")).toBeNull();
			expect(clearCalls).toBe(0);
			expect(container.textContent).toContain("Acme 1");

			// Re-open and confirm
			await act(async () => {
				findButtonByText(container, "Clear").click();
			});
			await act(async () => {
				findButtonByText(container, "Clear Queue").click();
			});
			await flushMicrotasks();

			expect(container.querySelector("dialog")).toBeNull();
			expect(clearCalls).toBe(1);
		});

		it("uses singular item wording for 1 queued item and only sends QUEUE_CLEAR after confirmation", async () => {
			const sentMessages: Array<Record<string, unknown>> = [];
			const initialState = makeQueueState(1);

			(globalThis as Record<string, unknown>).chrome = {
				runtime: {
					sendMessage: async (msg: Record<string, unknown>) => {
						sentMessages.push(msg);
						if (msg.type === "QUEUE_GET_STATE") {
							return { ok: true, state: initialState };
						}
						if (msg.type === "QUEUE_CLEAR") {
							return { ok: true, state: QueueStateSchema.parse({}) };
						}
						return { ok: false };
					},
				},
				storage: {
					onChanged: {
						addListener: () => {},
						removeListener: () => {},
					},
				},
			};

			root = createRootFn(container);
			await act(async () => {
				root?.render(<TabQueueView />);
			});
			await flushMicrotasks();

			await act(async () => {
				findButtonByText(container, "Clear").click();
			});

			const dialog = container.querySelector("dialog");
			expect(dialog).not.toBeNull();
			expect(dialog?.textContent).toContain("1 queued item");
			expect(sentMessages.some((m) => m.type === "QUEUE_CLEAR")).toBe(false);

			await act(async () => {
				findButtonByText(container, "Clear Queue").click();
			});
			await flushMicrotasks();

			expect(sentMessages.some((m) => m.type === "QUEUE_CLEAR")).toBe(true);
			expect(container.textContent).toContain("Queue cleared.");
		});

		it("removes a single item immediately without ConfirmDialog and restores it via the Undo toast", async () => {
			let currentState = makeQueueState(2);
			const sentMessages: Array<Record<string, unknown>> = [];

			(globalThis as Record<string, unknown>).chrome = {
				runtime: {
					sendMessage: async (msg: Record<string, unknown>) => {
						sentMessages.push(msg);
						if (msg.type === "QUEUE_GET_STATE") {
							return { ok: true, state: currentState };
						}
						if (msg.type === "QUEUE_REMOVE_ITEM") {
							currentState = {
								...currentState,
								items: currentState.items.filter((item) => item.id !== msg.itemId),
							};
							return { ok: true, state: currentState };
						}
						if (msg.type === "QUEUE_ADD_URLS") {
							const restored = makeQueueState(1).items[0];
							if (restored) {
								currentState = {
									...currentState,
									items: [...currentState.items, restored],
								};
							}
							return { ok: true, state: currentState };
						}
						return { ok: false };
					},
				},
				storage: {
					onChanged: {
						addListener: () => {},
						removeListener: () => {},
					},
				},
			};

			root = createRootFn(container);
			await act(async () => {
				root?.render(<TabQueueView />);
			});
			await flushMicrotasks();

			const removeBtn = container.querySelector<HTMLButtonElement>(
				'button[aria-label="Remove Acme 1 — Engineer 1 from queue"]',
			);
			expect(removeBtn).not.toBeNull();

			await act(async () => {
				removeBtn?.click();
			});
			await flushMicrotasks();

			expect(container.querySelector("dialog")).toBeNull();
			expect(container.textContent).toContain("Removed Acme 1 — Engineer 1 from queue.");

			await act(async () => {
				findButtonByText(container, "Undo").click();
			});
			await flushMicrotasks();

			expect(sentMessages.some((m) => m.type === "QUEUE_ADD_URLS")).toBe(true);
			expect(container.textContent).toContain("Restored Acme 1 — Engineer 1 to queue.");
			expect(container.textContent).toContain("Queue (2 items)");
		});
	});
});

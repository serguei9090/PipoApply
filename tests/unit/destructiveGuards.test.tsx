import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import {
	AggregatorConfigSchema,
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

function buildValidBackupJson(
	firstName: string,
	email: string,
	options?: {
		includeAggregatorConfig?: boolean;
		variantCount?: number;
		blobCount?: number;
		dictionaryCount?: number;
		historyCount?: number;
	},
): string {
	const variantCount = options?.variantCount ?? 2;
	const blobCount = options?.blobCount ?? 1;
	const dictionaryCount = options?.dictionaryCount ?? 3;
	const historyCount = options?.historyCount ?? 4;

	const variants = Array.from({ length: variantCount }, (_, idx) => ({
		id: `v-${idx + 1}`,
		name: `Resume ${idx + 1}`,
		fileName: `resume-${idx + 1}.pdf`,
		blobKey: idx < blobCount ? `blob-${idx + 1}` : null,
		coverLetterBlobKey: null,
		coverLetterFileName: "",
		extractedText: "",
		createdAt: "2026-12-10T00:00:00.000Z",
		updatedAt: "2026-12-10T00:00:00.000Z",
	}));

	const blobs: Record<
		string,
		{ fileName: string; mimeType: string; base64Chunks: string[]; updatedAt: string }
	> = {};
	for (let i = 0; i < blobCount; i += 1) {
		blobs[`blob-${i + 1}`] = {
			fileName: `resume-${i + 1}.pdf`,
			mimeType: "application/pdf",
			base64Chunks: ["JVBERi0xLjQK"],
			updatedAt: "2026-12-10T00:00:00.000Z",
		};
	}

	const dictionaryEntries = Array.from({ length: dictionaryCount }, (_, idx) => ({
		id: `dict-${idx + 1}`,
		normalizedLabel: `question ${idx + 1}`,
		keywords: [`question${idx + 1}`],
		answerValue: `Answer ${idx + 1}`,
		fieldType: "text" as const,
		usageCount: 1,
		createdAt: "2026-12-10T00:00:00.000Z",
		updatedAt: "2026-12-10T00:00:00.000Z",
	}));

	const historyEntries = Array.from({ length: historyCount }, (_, idx) => ({
		id: `hist-${idx + 1}`,
		canonicalUrl: `https://example.com/jobs/${idx + 1}`,
		rawUrl: `https://example.com/jobs/${idx + 1}`,
		company: `Company ${idx + 1}`,
		role: `Engineer ${idx + 1}`,
		atsPlatform: "greenhouse" as const,
		status: "submitted" as const,
		createdAt: "2026-12-10T00:00:00.000Z",
		updatedAt: "2026-12-10T00:00:00.000Z",
		notes: "",
	}));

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
			variants,
		}),
		dictionary: DictionaryStoreSchema.parse({ entries: dictionaryEntries }),
		history: HistoryStoreSchema.parse({ entries: historyEntries }),
		settings: ExtensionSettingsSchema.parse({
			theme: "dark",
			apiKeys: { gemini: "should-be-stripped" },
		}),
		...(options?.includeAggregatorConfig !== false
			? { aggregatorConfig: AggregatorConfigSchema.parse({}) }
			: {}),
		blobs,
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
		getAggregatorConfig: localStore.getAggregatorConfig,
		setAggregatorConfig: localStore.setAggregatorConfig,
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
		localStore.getAggregatorConfig = originalLocalStore.getAggregatorConfig;
		localStore.setAggregatorConfig = originalLocalStore.setAggregatorConfig;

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
			expect(container.textContent).toContain("Job Discovery settings");

			const validFile = new File(
				[buildValidBackupJson("Ada", "ada@example.com")],
				"pipoapply-backup-2026-12-10.json",
				{ type: "application/json" },
			);

			await act(async () => {
				if (fileInput) selectFileOnInput(fileInput, validFile);
			});
			await flushMicrotasks();

			// Dialog should open with file name, preview metadata, item counts, Job Discovery scope, and API key note; no writes yet
			const dialog = container.querySelector("dialog");
			expect(dialog).not.toBeNull();
			expect(dialog?.textContent).toContain("Replace Local Data?");
			expect(dialog?.textContent).toContain("pipoapply-backup-2026-12-10.json");
			expect(dialog?.textContent).toContain("Exported:");
			expect(dialog?.textContent).toContain("2026");
			expect(dialog?.textContent).toContain("Profile:");
			expect(dialog?.textContent).toContain("Ada Restored (ada@example.com)");
			expect(dialog?.textContent).toContain("Contents:");
			expect(dialog?.textContent).toContain("2 Resume variants");
			expect(dialog?.textContent).toContain("1 Attached file");
			expect(dialog?.textContent).toContain("3 Q&A Dictionary entries");
			expect(dialog?.textContent).toContain("4 Applications");
			expect(dialog?.textContent).toContain("Job Discovery settings included");
			expect(dialog?.textContent).toContain("Master Profile");
			expect(dialog?.textContent).toContain("Resume Vault files");
			expect(dialog?.textContent).toContain("Q&A Dictionary");
			expect(dialog?.textContent).toContain("Application History");
			expect(dialog?.textContent).toContain("Job Discovery settings");
			expect(dialog?.textContent).toContain("non-secret Settings");
			expect(dialog?.textContent).toContain(
				"Local AI and Job Discovery API keys will not be changed",
			);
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

		it("displays Exporting..., Validating..., and Importing... busy states with spinners while disabling both backup buttons", async () => {
			let resolveExportProfile: ((profile: CandidateProfile) => void) | null = null;
			let resolveFileText: ((text: string) => void) | null = null;
			let resolveImportProfile: (() => void) | null = null;

			const originalCreateObjectURL = URL.createObjectURL;
			const originalRevokeObjectURL = URL.revokeObjectURL;
			URL.createObjectURL = (() => "blob:backup-busy-test") as typeof URL.createObjectURL;
			URL.revokeObjectURL = () => {};

			try {
				root = createRootFn(container);
				await act(async () => {
					root?.render(<JsonBackupPanel onImported={async () => {}} />);
				});

				// 1. Export busy state
				localStore.getProfile = () =>
					new Promise<CandidateProfile>((resolve) => {
						resolveExportProfile = resolve;
					});

				await act(async () => {
					findButtonByText(container, "Export JSON").click();
				});

				const exportingBtn = findButtonByText(container, "Exporting...");
				const idleImportBtn = findButtonByText(container, "Import JSON");
				expect(exportingBtn.disabled).toBe(true);
				expect(exportingBtn.querySelector(".animate-spin")).not.toBeNull();
				expect(idleImportBtn.disabled).toBe(true);

				await act(async () => {
					resolveExportProfile?.(CandidateProfileSchema.parse({}));
				});
				await flushMicrotasks();

				expect(findButtonByText(container, "Export JSON").disabled).toBe(false);
				expect(findButtonByText(container, "Import JSON").disabled).toBe(false);

				// 2. Validating busy state
				const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]');
				const backupText = buildValidBackupJson("Grace", "grace@example.com", {
					includeAggregatorConfig: false,
					variantCount: 1,
					blobCount: 0,
					dictionaryCount: 1,
					historyCount: 1,
				});
				const slowFile = {
					name: "slow-backup.json",
					text: () =>
						new Promise<string>((resolve) => {
							resolveFileText = resolve;
						}),
				} as unknown as File;

				await act(async () => {
					if (fileInput) selectFileOnInput(fileInput, slowFile);
				});

				const validatingBtn = findButtonByText(container, "Validating...");
				const disabledExportBtn = findButtonByText(container, "Export JSON");
				expect(validatingBtn.disabled).toBe(true);
				expect(validatingBtn.querySelector(".animate-spin")).not.toBeNull();
				expect(disabledExportBtn.disabled).toBe(true);

				await act(async () => {
					resolveFileText?.(backupText);
				});
				await flushMicrotasks();

				const dialog = container.querySelector("dialog");
				expect(dialog).not.toBeNull();
				expect(dialog?.textContent).toContain("Job Discovery settings not included");
				expect(dialog?.textContent).toContain("1 Resume variant");
				expect(dialog?.textContent).toContain("0 Attached files");
				expect(dialog?.textContent).toContain("1 Q&A Dictionary entry");
				expect(dialog?.textContent).toContain("1 Application");

				// 3. Importing busy state
				localStore.setProfile = () =>
					new Promise<void>((resolve) => {
						resolveImportProfile = resolve;
					});

				await act(async () => {
					findButtonByText(dialog as HTMLElement, "Replace Local Data").click();
				});

				const importingBtn = findButtonByText(container, "Importing...");
				const exportBtnDuringImport = findButtonByText(container, "Export JSON");
				expect(importingBtn.disabled).toBe(true);
				expect(importingBtn.querySelector(".animate-spin")).not.toBeNull();
				expect(exportBtnDuringImport.disabled).toBe(true);

				await act(async () => {
					resolveImportProfile?.();
				});
				await flushMicrotasks();

				expect(findButtonByText(container, "Export JSON").disabled).toBe(false);
				expect(findButtonByText(container, "Import JSON").disabled).toBe(false);
			} finally {
				URL.createObjectURL = originalCreateObjectURL;
				URL.revokeObjectURL = originalRevokeObjectURL;
			}
		});

		it("keeps ConfirmDialog open with Importing... spinner, blocks Escape/Cancel while busy, preserves preview on inline error, and closes on retry success", async () => {
			let resolveFirstWrite: (() => void) | null = null;
			let rejectFirstWrite: ((err: Error) => void) | null = null;
			let resolveRetryWrite: (() => void) | null = null;
			let writeAttempt = 0;
			let importedCallbackCalls = 0;

			localStore.getSettings = async () => ExtensionSettingsSchema.parse({});
			localStore.setDictionary = async () => {};
			localStore.setHistory = async () => {};
			localStore.setSettings = async () => {};
			localStore.setAggregatorConfig = async () => {};
			blobVault.put = async (key, _data, meta) => ({
				key,
				fileName: meta.fileName,
				mimeType: meta.mimeType ?? "application/octet-stream",
				sizeBytes: 0,
				data: new ArrayBuffer(0),
				updatedAt: "2026-12-10T00:00:00.000Z",
			});
			localStore.setProfile = () => {
				writeAttempt += 1;
				if (writeAttempt === 1) {
					return new Promise<void>((resolve, reject) => {
						resolveFirstWrite = resolve;
						rejectFirstWrite = reject;
					});
				}
				return new Promise<void>((resolve) => {
					resolveRetryWrite = resolve;
				});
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
			const validFile = new File(
				[buildValidBackupJson("Ada", "ada@example.com")],
				"pipoapply-backup-2026-12-20.json",
				{ type: "application/json" },
			);
			await act(async () => {
				if (fileInput) selectFileOnInput(fileInput, validFile);
			});
			await flushMicrotasks();

			const dialog = container.querySelector<HTMLDialogElement>("dialog");
			expect(dialog).not.toBeNull();

			// Start import -> dialog stays open with Importing... spinner and locked dismissal
			await act(async () => {
				findButtonByText(dialog as HTMLElement, "Replace Local Data").click();
			});

			const activeDialog = container.querySelector<HTMLDialogElement>("dialog");
			expect(activeDialog).not.toBeNull();
			const dialogImportingBtn = findButtonByText(activeDialog as HTMLElement, "Importing...");
			const dialogCancelBtn = findButtonByText(activeDialog as HTMLElement, "Cancel");
			const dialogCloseBtn = activeDialog?.querySelector<HTMLButtonElement>(
				'button[aria-label="Close dialog"]',
			);
			expect(dialogImportingBtn.disabled).toBe(true);
			expect(dialogImportingBtn.getAttribute("aria-busy")).toBe("true");
			expect(dialogImportingBtn.querySelector(".animate-spin")).not.toBeNull();
			expect(dialogCancelBtn.disabled).toBe(true);
			expect(dialogCloseBtn?.disabled).toBe(true);

			// Attempt Escape and Cancel while busy -> dialog remains open
			await act(async () => {
				activeDialog?.dispatchEvent(
					new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
				);
				dialogCancelBtn.click();
			});
			expect(container.querySelector("dialog")).not.toBeNull();

			// Fail first import -> dialog stays open, staged preview preserved, inline role="alert" rendered
			await act(async () => {
				rejectFirstWrite?.(new Error("Local storage quota exceeded."));
			});
			await flushMicrotasks();

			const dialogAfterError = container.querySelector<HTMLDialogElement>("dialog");
			expect(dialogAfterError).not.toBeNull();
			expect(dialogAfterError?.textContent).toContain("pipoapply-backup-2026-12-20.json");
			expect(dialogAfterError?.textContent).toContain("Ada Restored (ada@example.com)");
			const alertEl = dialogAfterError?.querySelector('[role="alert"]');
			expect(alertEl).not.toBeNull();
			expect(alertEl?.textContent).toContain("Local storage quota exceeded.");
			expect(importedCallbackCalls).toBe(0);
			expect(findButtonByText(dialogAfterError as HTMLElement, "Cancel").disabled).toBe(false);

			// Retry import -> clears inline error, succeeds, closes dialog
			await act(async () => {
				findButtonByText(dialogAfterError as HTMLElement, "Replace Local Data").click();
			});
			expect(container.querySelector('dialog [role="alert"]')).toBeNull();
			expect(
				findButtonByText(container.querySelector("dialog") as HTMLElement, "Importing...").disabled,
			).toBe(true);

			await act(async () => {
				resolveRetryWrite?.();
			});
			await flushMicrotasks();

			expect(container.querySelector("dialog")).toBeNull();
			expect(importedCallbackCalls).toBe(1);
			expect(container.textContent).toContain("Backup imported and validated successfully.");
			void resolveFirstWrite;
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

		it("keeps Clear ConfirmDialog open with Clearing... spinner, blocks dismissal while busy, shows inline error on failure, and closes on retry success", async () => {
			const state = makeQueueState(2);
			let clearAttempt = 0;
			let resolveFirstClear: ((res: Record<string, unknown>) => void) | null = null;
			let resolveRetryClear: ((res: Record<string, unknown>) => void) | null = null;

			(globalThis as Record<string, unknown>).chrome = {
				runtime: {
					sendMessage: (msg: Record<string, unknown>) => {
						if (msg.type === "QUEUE_GET_STATE") {
							return Promise.resolve({ ok: true, state });
						}
						if (msg.type === "QUEUE_CLEAR") {
							clearAttempt += 1;
							if (clearAttempt === 1) {
								return new Promise<Record<string, unknown>>((resolve) => {
									resolveFirstClear = resolve;
								});
							}
							return new Promise<Record<string, unknown>>((resolve) => {
								resolveRetryClear = resolve;
							});
						}
						return Promise.resolve({ ok: false });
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

			const dialog = container.querySelector<HTMLDialogElement>("dialog");
			expect(dialog).not.toBeNull();

			await act(async () => {
				findButtonByText(dialog as HTMLElement, "Clear Queue").click();
			});

			const busyDialog = container.querySelector<HTMLDialogElement>("dialog");
			expect(busyDialog).not.toBeNull();
			const clearingBtn = findButtonByText(busyDialog as HTMLElement, "Clearing...");
			const cancelBtn = findButtonByText(busyDialog as HTMLElement, "Cancel");
			const closeBtn = busyDialog?.querySelector<HTMLButtonElement>(
				'button[aria-label="Close dialog"]',
			);
			expect(clearingBtn.disabled).toBe(true);
			expect(clearingBtn.getAttribute("aria-busy")).toBe("true");
			expect(clearingBtn.querySelector(".animate-spin")).not.toBeNull();
			expect(cancelBtn.disabled).toBe(true);
			expect(closeBtn?.disabled).toBe(true);

			// Escape and Cancel are blocked while clearing
			await act(async () => {
				busyDialog?.dispatchEvent(
					new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
				);
				cancelBtn.click();
			});
			expect(container.querySelector("dialog")).not.toBeNull();

			// Fail first clear -> dialog stays open with inline role="alert"
			await act(async () => {
				resolveFirstClear?.({ ok: false, error: "Queue worker unavailable." });
			});
			await flushMicrotasks();

			const dialogAfterError = container.querySelector<HTMLDialogElement>("dialog");
			expect(dialogAfterError).not.toBeNull();
			const alertEl = dialogAfterError?.querySelector('[role="alert"]');
			expect(alertEl).not.toBeNull();
			expect(alertEl?.textContent).toContain("Queue worker unavailable.");
			expect(findButtonByText(dialogAfterError as HTMLElement, "Cancel").disabled).toBe(false);

			// Retry clear -> succeeds and closes dialog
			await act(async () => {
				findButtonByText(dialogAfterError as HTMLElement, "Clear Queue").click();
			});
			expect(container.querySelector('dialog [role="alert"]')).toBeNull();

			await act(async () => {
				resolveRetryClear?.({ ok: true, state: QueueStateSchema.parse({}) });
			});
			await flushMicrotasks();

			expect(container.querySelector("dialog")).toBeNull();
			expect(container.textContent).toContain("Queue cleared.");
		});
	});
});

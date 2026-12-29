import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { ExtensionSettingsSchema, SCHEMA_VERSION } from "../../src/core/schema";
import {
	type QuarantineSnapshot,
	createLocalStore,
	createMemoryStorageBackend,
	localStore,
} from "../../src/core/storage";
import { DashboardApp } from "../../src/entrypoints/dashboard/DashboardApp";
import {
	QuarantineBanner,
	QuarantineRecoverySection,
} from "../../src/features/settings/components/QuarantineRecovery";
import { SettingsView } from "../../src/features/settings/components/SettingsView";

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

describe("quarantine recovery UI (DashboardApp & SettingsView)", () => {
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
		Event: globalThis.Event,
		CSS: globalThis.CSS,
		Blob: globalThis.Blob,
		URL: globalThis.URL,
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
		getQuarantine: localStore.getQuarantine,
		exportQuarantineJson: localStore.exportQuarantineJson,
		dismissQuarantine: localStore.dismissQuarantine,
	};

	beforeEach(async () => {
		happyWindow = new Window({ url: "https://example.com/dashboard.html" });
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
						addListener: () => {},
						removeListener: () => {},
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

		Object.assign(localStore, originalLocalStore);
		Object.assign(globalThis, originalGlobals);
	});

	function bindLocalStoreToMemory(initialData: Record<string, unknown>) {
		const backend = createMemoryStorageBackend(initialData);
		const memStore = createLocalStore(backend);

		localStore.getProfile = memStore.getProfile;
		localStore.setProfile = memStore.setProfile;
		localStore.getDictionary = memStore.getDictionary;
		localStore.getHistory = memStore.getHistory;
		localStore.getSettings = memStore.getSettings;
		localStore.setSettings = memStore.setSettings;
		localStore.listQuarantines = memStore.listQuarantines;
		localStore.getQuarantine = memStore.getQuarantine;
		localStore.exportQuarantineJson = memStore.exportQuarantineJson;
		localStore.dismissQuarantine = memStore.dismissQuarantine;

		return { backend, memStore };
	}

	it("renders non-blocking recovery banner in DashboardApp, gates removal behind ConfirmDialog, restores focus on cancel, and deletes only on confirm", async () => {
		const { memStore } = bindLocalStoreToMemory({
			profile: {
				schemaVersion: SCHEMA_VERSION,
				personal: {
					firstName: "Ada",
					email: 12345, // malformed field triggers salvage + quarantine
				},
			},
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<DashboardApp />);
		});
		await flushMicrotasks();

		const banner = container.querySelector('section[aria-label="Data recovery notice"]');
		expect(banner).not.toBeNull();
		expect(banner?.getAttribute("role")).toBeNull();
		expect(banner?.textContent).toContain("Data recovered from a saved data issue");
		expect(banner?.textContent).toContain("Profile");
		expect(banner?.textContent).toContain("preserved your valid data");
		expect(banner?.textContent).toContain("delete the saved copy permanently");
		expect(banner?.textContent).not.toContain("personal.email");
		const noticeAlert = banner?.querySelector('[role="alert"]');
		expect(noticeAlert?.textContent).toContain("Data recovered from a saved data issue.");

		const showDetailsBtn = findButtonByText(container, "Show technical details");
		await act(async () => {
			showDetailsBtn.click();
		});
		expect(banner?.textContent).toContain("personal.email");

		const exportBtn = findButtonByText(container, "Download Backup Copy");
		expect(exportBtn).not.toBeNull();

		const removeBtn = findButtonByText(container, "Remove Backup");
		removeBtn.focus();
		await act(async () => {
			removeBtn.click();
		});
		await flushMicrotasks();

		// Clicking Remove Backup opens ConfirmDialog without deleting yet
		const dialog = container.querySelector("dialog");
		expect(dialog).not.toBeNull();
		expect(dialog?.textContent).toContain("Remove Profile Backup?");
		expect(dialog?.textContent).toContain("permanently deletes");
		expect(dialog?.textContent).toContain("have not downloaded a copy");
		expect((await memStore.listQuarantines()).length).toBe(1);

		// Canceling keeps snapshot intact and restores focus to trigger button
		await act(async () => {
			findButtonByText(dialog as HTMLElement, "Cancel").click();
		});
		await flushMicrotasks();

		expect(container.querySelector("dialog")).toBeNull();
		expect((await memStore.listQuarantines()).length).toBe(1);
		expect(document.activeElement).toBe(removeBtn);

		// Re-open and confirm removal
		await act(async () => {
			removeBtn.click();
		});
		await flushMicrotasks();

		const confirmDialog = container.querySelector("dialog");
		expect(confirmDialog).not.toBeNull();
		await act(async () => {
			findButtonByText(confirmDialog as HTMLElement, "Remove Backup").click();
		});
		await flushMicrotasks();

		expect(container.querySelector('section[aria-label="Data recovery notice"]')).toBeNull();
		expect(container.querySelector('[role="alert"]')).toBeNull();
		expect(await memStore.listQuarantines()).toEqual([]);
	});

	it("renders recovery section in SettingsView, strips apiKeys on settings export, notes session download in confirmation, and removes on confirm", async () => {
		const settingsSnapshot: QuarantineSnapshot = {
			key: "settings",
			quarantinedAt: "2026-05-01T12:00:00.000Z",
			schemaVersion: SCHEMA_VERSION,
			rawPayload: {
				schemaVersion: SCHEMA_VERSION,
				theme: "neon-invalid",
				aiProvider: "gemini",
				apiKeys: {
					gemini: "super-secret-api-key",
					openrouter: "another-secret-key",
				},
			},
			issues: [{ path: "theme", message: "Invalid enum value" }],
		};

		const { memStore } = bindLocalStoreToMemory({
			"quarantine:settings": settingsSnapshot,
		});

		let downloadedBlob: Blob | null = null;
		const originalCreateObjectURL = URL.createObjectURL;
		const originalRevokeObjectURL = URL.revokeObjectURL;
		URL.createObjectURL = ((obj: Blob | MediaSource) => {
			downloadedBlob = obj as Blob;
			return "blob:quarantine-test";
		}) as typeof URL.createObjectURL;
		URL.revokeObjectURL = () => {};

		try {
			root = createRootFn(container);
			await act(async () => {
				root?.render(
					<SettingsView
						settings={ExtensionSettingsSchema.parse({})}
						onSettingsChange={() => {}}
						onDataReloaded={async () => {}}
					/>,
				);
			});
			await flushMicrotasks();

			expect(container.textContent).toContain("Recovered Data Backups");
			expect(container.textContent).toContain("Settings");
			expect(container.textContent).toContain("strip API keys");
			expect(container.textContent).not.toContain("Invalid enum value");

			const showDetailsBtn = findButtonByText(container, "Show technical details");
			await act(async () => {
				showDetailsBtn.click();
			});
			expect(container.textContent).toContain("theme");
			expect(container.textContent).toContain("Invalid enum value");

			const exportBtn = findButtonByText(container, "Download Backup Copy");
			await act(async () => {
				exportBtn.click();
			});
			await flushMicrotasks();

			expect(downloadedBlob).not.toBeNull();
			const exportedText = await (downloadedBlob as unknown as Blob).text();
			expect(exportedText).not.toContain("super-secret-api-key");
			expect(exportedText).not.toContain("another-secret-key");
			const parsedExport = JSON.parse(exportedText) as QuarantineSnapshot;
			expect(parsedExport.key).toBe("settings");
			expect((parsedExport.rawPayload as { theme?: string }).theme).toBe("neon-invalid");
			expect((parsedExport.rawPayload as { apiKeys?: Record<string, string> }).apiKeys).toEqual({});

			const removeBtn = findButtonByText(container, "Remove Backup");
			await act(async () => {
				removeBtn.click();
			});
			await flushMicrotasks();

			const dialog = container.querySelector("dialog");
			expect(dialog).not.toBeNull();
			expect(dialog?.textContent).toContain("Remove Settings Backup?");
			expect(dialog?.textContent).toContain("downloaded a copy of this backup in this session");
			expect(await memStore.getQuarantine("settings")).not.toBeNull();

			await act(async () => {
				findButtonByText(dialog as HTMLElement, "Remove Backup").click();
			});
			await flushMicrotasks();

			expect(container.textContent).not.toContain("Recovered Data Backups");
			expect(await memStore.getQuarantine("settings")).toBeNull();
		} finally {
			URL.createObjectURL = originalCreateObjectURL;
			URL.revokeObjectURL = originalRevokeObjectURL;
		}
	});

	it("returns null when quarantines list is empty for both QuarantineBanner and QuarantineRecoverySection", async () => {
		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<>
					<QuarantineBanner quarantines={[]} onQuarantinesChanged={async () => {}} />
					<QuarantineRecoverySection quarantines={[]} onQuarantinesChanged={async () => {}} />
				</>,
			);
		});

		expect(container.innerHTML).toBe("");
	});

	it("surfaces export and remove failure messages in QuarantineBanner and re-enables actions", async () => {
		const profileSnapshot: QuarantineSnapshot = {
			key: "profile",
			quarantinedAt: "2026-05-01T12:00:00.000Z",
			schemaVersion: SCHEMA_VERSION,
			rawPayload: { personal: { email: 12345 } },
			issues: [{ path: "personal.email", message: "Expected string" }],
		};

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<QuarantineBanner quarantines={[profileSnapshot]} onQuarantinesChanged={async () => {}} />,
			);
		});

		localStore.exportQuarantineJson = async () => {
			throw new Error("Export storage read failed");
		};
		const exportBtn = findButtonByText(container, "Download Backup Copy");
		await act(async () => {
			exportBtn.click();
		});
		await flushMicrotasks();

		expect(container.textContent).toContain("Export storage read failed");
		expect(exportBtn.disabled).toBe(false);

		localStore.exportQuarantineJson = async () => {
			throw "non-error export failure";
		};
		await act(async () => {
			exportBtn.click();
		});
		await flushMicrotasks();

		expect(container.textContent).toContain("Failed to download backup copy.");
		expect(exportBtn.disabled).toBe(false);

		localStore.dismissQuarantine = async () => {
			throw "non-error dismiss failure";
		};
		const removeBtn = findButtonByText(container, "Remove Backup");
		await act(async () => {
			removeBtn.click();
		});
		await flushMicrotasks();
		const dialog = container.querySelector("dialog");
		expect(dialog).not.toBeNull();
		await act(async () => {
			findButtonByText(dialog as HTMLElement, "Remove Backup").click();
		});
		await flushMicrotasks();

		expect(container.textContent).toContain("Failed to remove backup copy.");
		expect(removeBtn.disabled).toBe(false);
	});

	it("emits status messages for QuarantineRecoverySection actions, skips toast when export returns null, and surfaces failure fallbacks", async () => {
		const profileSnapshot: QuarantineSnapshot = {
			key: "profile",
			quarantinedAt: "2026-05-01T12:00:00.000Z",
			schemaVersion: SCHEMA_VERSION,
			rawPayload: { personal: { email: 12345 } },
			issues: [{ path: "personal.email", message: "Expected string" }],
		};
		const settingsSnapshot: QuarantineSnapshot = {
			key: "settings",
			quarantinedAt: "2026-05-02T12:00:00.000Z",
			schemaVersion: SCHEMA_VERSION,
			rawPayload: { theme: "invalid" },
			issues: [{ path: "theme", message: "Invalid enum value" }],
		};

		const statusMessages: string[] = [];
		const originalCreateObjectURL = URL.createObjectURL;
		const originalRevokeObjectURL = URL.revokeObjectURL;
		URL.createObjectURL = (() => "blob:quarantine-status-test") as typeof URL.createObjectURL;
		URL.revokeObjectURL = () => {};

		try {
			root = createRootFn(container);
			await act(async () => {
				root?.render(
					<QuarantineRecoverySection
						quarantines={[profileSnapshot, settingsSnapshot]}
						onQuarantinesChanged={async () => {}}
						onStatusMessage={(msg) => statusMessages.push(msg)}
					/>,
				);
			});

			const exportButtons = Array.from(container.querySelectorAll("button")).filter(
				(btn) => btn.textContent?.trim() === "Download Backup Copy",
			);
			const removeButtons = Array.from(container.querySelectorAll("button")).filter(
				(btn) => btn.textContent?.trim() === "Remove Backup",
			);
			expect(exportButtons.length).toBe(2);
			expect(removeButtons.length).toBe(2);

			// When exportQuarantineJson returns null, downloadQuarantineBackup returns false -> no status toast
			localStore.exportQuarantineJson = async () => null;
			await act(async () => {
				exportButtons[0]?.click();
			});
			await flushMicrotasks();
			expect(statusMessages).toEqual([]);

			// Successful profile export -> status message without API key note
			localStore.exportQuarantineJson = async () => JSON.stringify(profileSnapshot);
			await act(async () => {
				exportButtons[0]?.click();
			});
			await flushMicrotasks();
			expect(statusMessages).toEqual(["Downloaded Profile backup copy."]);

			// Successful settings export -> status message with API keys and custom endpoints stripped note
			localStore.exportQuarantineJson = async () => JSON.stringify(settingsSnapshot);
			await act(async () => {
				exportButtons[1]?.click();
			});
			await flushMicrotasks();
			expect(statusMessages).toEqual([
				"Downloaded Profile backup copy.",
				"Downloaded Settings backup copy (API keys and custom endpoints stripped).",
			]);

			// Successful removal -> status message emitted after confirming dialog
			localStore.dismissQuarantine = async () => {};
			await act(async () => {
				removeButtons[0]?.click();
			});
			await flushMicrotasks();
			await act(async () => {
				findButtonByText(container.querySelector("dialog") as HTMLElement, "Remove Backup").click();
			});
			await flushMicrotasks();
			expect(statusMessages).toEqual([
				"Downloaded Profile backup copy.",
				"Downloaded Settings backup copy (API keys and custom endpoints stripped).",
				"Removed Profile backup copy.",
			]);

			// Removal failure with non-Error -> section fallback string preserved & button re-enabled
			localStore.dismissQuarantine = async () => {
				throw "non-error dismiss failure";
			};
			await act(async () => {
				removeButtons[1]?.click();
			});
			await flushMicrotasks();
			await act(async () => {
				findButtonByText(container.querySelector("dialog") as HTMLElement, "Remove Backup").click();
			});
			await flushMicrotasks();
			expect(container.textContent).toContain("Failed to remove backup copy.");
			expect(removeButtons[1]?.disabled).toBe(false);

			// Export failure with Error -> error message surfaced & button re-enabled
			localStore.exportQuarantineJson = async () => {
				throw new Error("Disk quota exceeded");
			};
			await act(async () => {
				exportButtons[1]?.click();
			});
			await flushMicrotasks();
			expect(container.textContent).toContain("Disk quota exceeded");
			expect(exportButtons[1]?.disabled).toBe(false);
		} finally {
			URL.createObjectURL = originalCreateObjectURL;
			URL.revokeObjectURL = originalRevokeObjectURL;
		}
	});

	it("shows Downloading... and Removing... busy states on active QuarantineSnapshotRow buttons", async () => {
		const profileSnapshot: QuarantineSnapshot = {
			key: "profile",
			quarantinedAt: "2026-05-01T12:00:00.000Z",
			schemaVersion: SCHEMA_VERSION,
			rawPayload: { personal: { email: 12345 } },
			issues: [{ path: "personal.email", message: "Expected string" }],
		};

		let resolveExport: ((value: string | null) => void) | null = null;
		let resolveRemove: (() => void) | null = null;
		const originalCreateObjectURL = URL.createObjectURL;
		const originalRevokeObjectURL = URL.revokeObjectURL;
		URL.createObjectURL = (() => "blob:quarantine-busy-test") as typeof URL.createObjectURL;
		URL.revokeObjectURL = () => {};

		try {
			root = createRootFn(container);
			await act(async () => {
				root?.render(
					<QuarantineRecoverySection
						quarantines={[profileSnapshot]}
						onQuarantinesChanged={async () => {}}
					/>,
				);
			});

			// Pending download shows Downloading... with spinner and disables both buttons
			localStore.exportQuarantineJson = () =>
				new Promise<string | null>((resolve) => {
					resolveExport = resolve;
				});

			await act(async () => {
				findButtonByText(container, "Download Backup Copy").click();
			});

			const downloadingBtn = findButtonByText(container, "Downloading...");
			const idleRemoveBtn = findButtonByText(container, "Remove Backup");
			expect(downloadingBtn.disabled).toBe(true);
			expect(downloadingBtn.querySelector(".animate-spin")).not.toBeNull();
			expect(idleRemoveBtn.disabled).toBe(true);

			await act(async () => {
				resolveExport?.(JSON.stringify(profileSnapshot));
			});
			await flushMicrotasks();

			expect(findButtonByText(container, "Download Backup Copy").disabled).toBe(false);

			// Pending removal shows Removing... with spinner and disables both buttons
			localStore.dismissQuarantine = () =>
				new Promise<void>((resolve) => {
					resolveRemove = resolve;
				});

			await act(async () => {
				findButtonByText(container, "Remove Backup").click();
			});
			await flushMicrotasks();
			await act(async () => {
				findButtonByText(container.querySelector("dialog") as HTMLElement, "Remove Backup").click();
			});

			const removingBtn = findButtonByText(container, "Removing...");
			const disabledDownloadBtn = findButtonByText(container, "Download Backup Copy");
			expect(removingBtn.disabled).toBe(true);
			expect(removingBtn.querySelector(".animate-spin")).not.toBeNull();
			expect(disabledDownloadBtn.disabled).toBe(true);

			await act(async () => {
				resolveRemove?.();
			});
			await flushMicrotasks();

			expect(findButtonByText(container, "Remove Backup").disabled).toBe(false);
		} finally {
			URL.createObjectURL = originalCreateObjectURL;
			URL.revokeObjectURL = originalRevokeObjectURL;
		}
	});

	it("notes API key stripping for quarantined aggregatorConfig exports and strips aggregator secrets from downloaded blob", async () => {
		const aggregatorSnapshot: QuarantineSnapshot = {
			key: "aggregatorConfig",
			quarantinedAt: "2026-05-03T12:00:00.000Z",
			schemaVersion: SCHEMA_VERSION,
			rawPayload: {
				schemaVersion: SCHEMA_VERSION,
				autoRefreshHours: "invalid-value",
				apiKeys: {
					adzunaEnabled: true,
					adzunaAppId: "INERT-ADZUNA-APP-ID-MARKER",
					adzunaAppKey: "INERT-ADZUNA-APP-KEY-MARKER",
					adzunaCountry: "us",
					jsearchEnabled: true,
					jsearchApiKey: "INERT-JSEARCH-API-KEY-MARKER",
				},
			},
			issues: [{ path: "autoRefreshHours", message: "Expected number" }],
		};

		bindLocalStoreToMemory({
			"quarantine:aggregatorConfig": aggregatorSnapshot,
		});

		const statusMessages: string[] = [];
		let downloadedBlob: Blob | null = null;
		const originalCreateObjectURL = URL.createObjectURL;
		const originalRevokeObjectURL = URL.revokeObjectURL;
		URL.createObjectURL = ((obj: Blob | MediaSource) => {
			downloadedBlob = obj as Blob;
			return "blob:quarantine-aggregator-test";
		}) as typeof URL.createObjectURL;
		URL.revokeObjectURL = () => {};

		try {
			root = createRootFn(container);
			await act(async () => {
				root?.render(
					<QuarantineRecoverySection
						quarantines={[aggregatorSnapshot]}
						onQuarantinesChanged={async () => {}}
						onStatusMessage={(msg) => statusMessages.push(msg)}
					/>,
				);
			});

			expect(container.textContent).toContain(
				"Downloaded Settings and Job Discovery Config backups automatically strip API keys.",
			);

			const exportBtn = findButtonByText(container, "Download Backup Copy");
			await act(async () => {
				exportBtn.click();
			});
			await flushMicrotasks();

			expect(statusMessages).toEqual([
				"Downloaded Job Discovery Config backup copy (API keys stripped).",
			]);
			expect(downloadedBlob).not.toBeNull();
			const exportedText = await (downloadedBlob as unknown as Blob).text();
			expect(exportedText).not.toContain("INERT-ADZUNA-APP-ID-MARKER");
			expect(exportedText).not.toContain("INERT-ADZUNA-APP-KEY-MARKER");
			expect(exportedText).not.toContain("INERT-JSEARCH-API-KEY-MARKER");
		} finally {
			URL.createObjectURL = originalCreateObjectURL;
			URL.revokeObjectURL = originalRevokeObjectURL;
		}
	});

	it("keeps removal ConfirmDialog open with Removing... spinner, blocks Escape/Cancel while busy, shows inline error on failure, and closes on retry success", async () => {
		const profileSnapshot: QuarantineSnapshot = {
			key: "profile",
			quarantinedAt: "2026-05-01T12:00:00.000Z",
			schemaVersion: SCHEMA_VERSION,
			rawPayload: { personal: { email: 12345 } },
			issues: [{ path: "personal.email", message: "Expected string" }],
		};

		let dismissAttempt = 0;
		let rejectFirstDismiss: ((err: Error) => void) | null = null;
		let resolveRetryDismiss: (() => void) | null = null;
		let changedCalls = 0;

		localStore.dismissQuarantine = () => {
			dismissAttempt += 1;
			if (dismissAttempt === 1) {
				return new Promise<void>((_resolve, reject) => {
					rejectFirstDismiss = reject;
				});
			}
			return new Promise<void>((resolve) => {
				resolveRetryDismiss = resolve;
			});
		};

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<QuarantineRecoverySection
					quarantines={[profileSnapshot]}
					onQuarantinesChanged={async () => {
						changedCalls += 1;
					}}
				/>,
			);
		});

		await act(async () => {
			findButtonByText(container, "Remove Backup").click();
		});
		await flushMicrotasks();

		const dialog = container.querySelector<HTMLDialogElement>("dialog");
		expect(dialog).not.toBeNull();

		// Confirm removal -> dialog stays open with Removing... spinner and locked dismissal
		await act(async () => {
			findButtonByText(dialog as HTMLElement, "Remove Backup").click();
		});

		const busyDialog = container.querySelector<HTMLDialogElement>("dialog");
		expect(busyDialog).not.toBeNull();
		const removingBtn = findButtonByText(busyDialog as HTMLElement, "Removing...");
		const cancelBtn = findButtonByText(busyDialog as HTMLElement, "Cancel");
		const closeBtn = busyDialog?.querySelector<HTMLButtonElement>(
			'button[aria-label="Close dialog"]',
		);
		expect(removingBtn.disabled).toBe(true);
		expect(removingBtn.getAttribute("aria-busy")).toBe("true");
		expect(removingBtn.querySelector(".animate-spin")).not.toBeNull();
		expect(cancelBtn.disabled).toBe(true);
		expect(closeBtn?.disabled).toBe(true);

		// Escape and Cancel are blocked while removing
		await act(async () => {
			busyDialog?.dispatchEvent(
				new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
			);
			cancelBtn.click();
		});
		expect(container.querySelector("dialog")).not.toBeNull();

		// Failure keeps dialog open with inline role="alert"
		await act(async () => {
			rejectFirstDismiss?.(new Error("Storage write locked."));
		});
		await flushMicrotasks();

		const dialogAfterError = container.querySelector<HTMLDialogElement>("dialog");
		expect(dialogAfterError).not.toBeNull();
		const alertEl = dialogAfterError?.querySelector('[role="alert"]');
		expect(alertEl).not.toBeNull();
		expect(alertEl?.textContent).toContain("Storage write locked.");
		expect(changedCalls).toBe(0);
		expect(findButtonByText(dialogAfterError as HTMLElement, "Cancel").disabled).toBe(false);

		// Retry succeeds and closes dialog
		await act(async () => {
			findButtonByText(dialogAfterError as HTMLElement, "Remove Backup").click();
		});
		expect(container.querySelector('dialog [role="alert"]')).toBeNull();

		await act(async () => {
			resolveRetryDismiss?.();
		});
		await flushMicrotasks();

		expect(container.querySelector("dialog")).toBeNull();
		expect(changedCalls).toBe(1);
	});
});

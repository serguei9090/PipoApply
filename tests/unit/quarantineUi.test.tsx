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

	it("renders non-blocking recovery banner in DashboardApp and allows dismissing the quarantine notice", async () => {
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

		const banner = container.querySelector('[role="alert"]');
		expect(banner).not.toBeNull();
		expect(banner?.textContent).toContain("Data recovered from a saved data issue");
		expect(banner?.textContent).toContain("Profile");
		expect(banner?.textContent).toContain("preserved your valid data");
		expect(banner?.textContent).not.toContain("personal.email");

		const showDetailsBtn = findButtonByText(container, "Show technical details");
		await act(async () => {
			showDetailsBtn.click();
		});
		expect(banner?.textContent).toContain("personal.email");

		const exportBtn = findButtonByText(container, "Download Backup Copy");
		expect(exportBtn).not.toBeNull();

		const dismissBtn = findButtonByText(container, "Dismiss");
		await act(async () => {
			dismissBtn.click();
		});
		await flushMicrotasks();

		expect(container.querySelector('[role="alert"]')).toBeNull();
		expect(await memStore.listQuarantines()).toEqual([]);
	});

	it("renders recovery section in SettingsView, strips apiKeys on settings export, and removes notice on dismiss", async () => {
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

			const dismissBtn = findButtonByText(container, "Dismiss");
			await act(async () => {
				dismissBtn.click();
			});
			await flushMicrotasks();

			expect(container.textContent).not.toContain("Recovered Data Backups");
			expect(await memStore.getQuarantine("settings")).toBeNull();
		} finally {
			URL.createObjectURL = originalCreateObjectURL;
			URL.revokeObjectURL = originalRevokeObjectURL;
		}
	});
});

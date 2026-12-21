import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { ToastProvider } from "../../src/components/ui";
import {
	type AggregatorConfig,
	DEFAULT_AGGREGATOR_CONFIG,
	type ExtensionSettings,
	ExtensionSettingsSchema,
} from "../../src/core/schema";
import { blobVault, localStore } from "../../src/core/storage";
import { AiProvidersView } from "../../src/features/ai/components/AiProvidersView";
import { AggregatorKeysPanel } from "../../src/features/settings/components/AggregatorKeysPanel";
import { SettingsView } from "../../src/features/settings/components/SettingsView";

async function flushMicrotasks() {
	await act(async () => {
		await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

function setInputValue(happyWindow: Window, input: HTMLInputElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(
		happyWindow.HTMLInputElement.prototype,
		"value",
	)?.set;
	setter?.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

function setSelectValue(happyWindow: Window, select: HTMLSelectElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(
		happyWindow.HTMLSelectElement.prototype,
		"value",
	)?.set;
	setter?.call(select, value);
	select.dispatchEvent(new Event("change", { bubbles: true }));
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

describe("Validation, error handling, and confirmation hardening", () => {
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
		HTMLDialogElement: globalThis.HTMLDialogElement,
		Event: globalThis.Event,
		FocusEvent: globalThis.FocusEvent,
		MouseEvent: globalThis.MouseEvent,
		matchMedia: globalThis.matchMedia,
		chrome: (globalThis as Record<string, unknown>).chrome,
		IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
	};

	const originalLocalStore = {
		getAggregatorConfig: localStore.getAggregatorConfig,
		setAggregatorConfig: localStore.setAggregatorConfig,
		setSettings: localStore.setSettings,
		clear: localStore.clear,
		listQuarantines: localStore.listQuarantines,
	};

	const originalBlobVault = {
		clear: blobVault.clear,
	};

	beforeEach(async () => {
		happyWindow = new Window({ url: "https://example.com/dashboard.html#settings" });
		Object.assign(globalThis, {
			window: happyWindow,
			document: happyWindow.document,
			navigator: happyWindow.navigator,
			Element: happyWindow.Element,
			HTMLElement: happyWindow.HTMLElement,
			HTMLInputElement: happyWindow.HTMLInputElement,
			HTMLSelectElement: happyWindow.HTMLSelectElement,
			HTMLDialogElement: happyWindow.HTMLDialogElement,
			Event: happyWindow.Event,
			FocusEvent: happyWindow.FocusEvent,
			MouseEvent: happyWindow.MouseEvent,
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
		container.remove();
		localStore.getAggregatorConfig = originalLocalStore.getAggregatorConfig;
		localStore.setAggregatorConfig = originalLocalStore.setAggregatorConfig;
		localStore.setSettings = originalLocalStore.setSettings;
		localStore.clear = originalLocalStore.clear;
		localStore.listQuarantines = originalLocalStore.listQuarantines;
		blobVault.clear = originalBlobVault.clear;
		await happyWindow.close();
		Object.assign(globalThis, originalGlobals);
	});

	describe("AggregatorKeysPanel", () => {
		it("blocks saving blank required keys with inline errors and danger toast, supports country Select and password visibility toggles", async () => {
			let savedConfigs: AggregatorConfig[] = [];
			localStore.getAggregatorConfig = async () => structuredClone(DEFAULT_AGGREGATOR_CONFIG);
			localStore.setAggregatorConfig = async (next: AggregatorConfig) => {
				savedConfigs.push(structuredClone(next));
			};

			root = createRootFn(container);
			await act(async () => {
				root?.render(
					<ToastProvider>
						<AggregatorKeysPanel />
					</ToastProvider>,
				);
			});
			await flushMicrotasks();

			// Verify external setup doc links exist
			const links = Array.from(container.querySelectorAll<HTMLAnchorElement>("a"));
			expect(links.some((a) => a.textContent?.includes("Get Adzuna Keys"))).toBe(true);
			expect(links.some((a) => a.textContent?.includes("Get RapidAPI Key"))).toBe(true);

			// Enable Adzuna and JSearch toggles (non-blocking)
			const switches = Array.from(
				container.querySelectorAll<HTMLButtonElement>('button[role="switch"]'),
			);
			expect(switches.length).toBe(2);
			await act(async () => {
				switches[0]?.click();
			});
			await flushMicrotasks();
			await act(async () => {
				switches[1]?.click();
			});
			await flushMicrotasks();

			// Reset savedConfigs recorded by toggle persistence
			savedConfigs = [];

			// Country Code should be a <select> with valid 2-letter ISO codes
			const countrySelect = container.querySelector<HTMLSelectElement>("select");
			expect(countrySelect).not.toBeNull();
			expect(countrySelect?.value).toBe("us");
			const optionValues = Array.from(countrySelect?.options ?? []).map((o) => o.value);
			expect(optionValues).toContain("us");
			expect(optionValues).toContain("gb");
			expect(optionValues).toContain("ca");

			// Password visibility toggles should exist for both secret inputs
			const showAdzunaBtn = container.querySelector<HTMLButtonElement>(
				'button[aria-label="Show Adzuna App Key"]',
			);
			const showJSearchBtn = container.querySelector<HTMLButtonElement>(
				'button[aria-label="Show RapidAPI Key"]',
			);
			expect(showAdzunaBtn).not.toBeNull();
			expect(showJSearchBtn).not.toBeNull();

			const passwordInputsBefore = container.querySelectorAll('input[type="password"]');
			expect(passwordInputsBefore.length).toBe(2);

			await act(async () => {
				showAdzunaBtn?.click();
				showJSearchBtn?.click();
			});
			expect(container.querySelectorAll('input[type="password"]').length).toBe(0);
			expect(
				container.querySelector<HTMLButtonElement>('button[aria-label="Hide Adzuna App Key"]'),
			).not.toBeNull();
			expect(
				container.querySelector<HTMLButtonElement>('button[aria-label="Hide RapidAPI Key"]'),
			).not.toBeNull();

			// Clicking Save with blank keys must block persistence and show inline errors + danger toast
			await act(async () => {
				findButtonByText(container, "Save Discovery API Keys").click();
			});
			await flushMicrotasks();

			expect(savedConfigs.length).toBe(0);
			const alerts = Array.from(document.body.querySelectorAll('[role="alert"]')).map(
				(el) => el.textContent ?? "",
			);
			expect(alerts.some((t) => t.includes("Fix the highlighted Job Discovery fields"))).toBe(true);
			expect(alerts.some((t) => t.includes("Adzuna App ID is required"))).toBe(true);
			expect(alerts.some((t) => t.includes("Adzuna App Key is required"))).toBe(true);
			expect(alerts.some((t) => t.includes("RapidAPI Key is required"))).toBe(true);
			expect(document.body.textContent ?? "").not.toContain("Job Discovery API keys saved locally");

			// Fill valid credentials and choose gb country, then save
			const inputs = Array.from(container.querySelectorAll<HTMLInputElement>("input"));
			expect(inputs.length).toBe(3);
			await act(async () => {
				if (inputs[0]) setInputValue(happyWindow, inputs[0], "  app-123  ");
				if (inputs[1]) setInputValue(happyWindow, inputs[1], "  key-456  ");
				if (inputs[2]) setInputValue(happyWindow, inputs[2], "  rapid-789  ");
				if (countrySelect) setSelectValue(happyWindow, countrySelect, "gb");
			});
			await act(async () => {
				findButtonByText(container, "Save Discovery API Keys").click();
			});
			await flushMicrotasks();

			expect(savedConfigs.length).toBe(1);
			expect(savedConfigs[0]?.apiKeys.adzunaAppId).toBe("app-123");
			expect(savedConfigs[0]?.apiKeys.adzunaAppKey).toBe("key-456");
			expect(savedConfigs[0]?.apiKeys.adzunaCountry).toBe("gb");
			expect(savedConfigs[0]?.apiKeys.jsearchApiKey).toBe("rapid-789");
			expect(document.body.textContent ?? "").toContain("Job Discovery API keys saved locally");
		});

		it("surfaces a danger toast with role=alert when localStore.setAggregatorConfig rejects", async () => {
			localStore.getAggregatorConfig = async () => structuredClone(DEFAULT_AGGREGATOR_CONFIG);
			localStore.setAggregatorConfig = async () => {
				throw new Error("QuotaExceededError: storage full");
			};

			root = createRootFn(container);
			await act(async () => {
				root?.render(
					<ToastProvider>
						<AggregatorKeysPanel />
					</ToastProvider>,
				);
			});
			await flushMicrotasks();

			await act(async () => {
				findButtonByText(container, "Save Discovery API Keys").click();
			});
			await flushMicrotasks();

			const alert = document.body.querySelector('[role="alert"]');
			expect(alert).not.toBeNull();
			expect(alert?.textContent ?? "").toContain("QuotaExceededError: storage full");
		});
	});

	describe("AiProvidersView", () => {
		it("shows inline error and focuses API Key input on manual test with blank required key", async () => {
			let testCalls = 0;
			const initial = ExtensionSettingsSchema.parse({
				aiProvider: "gemini",
				apiKeys: { gemini: "" },
			});

			function Harness() {
				const [settings, setSettings] = useState<ExtensionSettings>(initial);
				return (
					<AiProvidersView
						settings={settings}
						onSettingsChange={setSettings}
						onTestConnection={async () => {
							testCalls += 1;
							return { ok: true, message: "Connected" };
						}}
					/>
				);
			}

			root = createRootFn(container);
			await act(async () => {
				root?.render(<Harness />);
			});
			await flushMicrotasks();

			const apiKeyInput = container.querySelector<HTMLInputElement>('input[type="password"]');
			expect(apiKeyInput).not.toBeNull();

			await act(async () => {
				findButtonByText(container, "Test & Refresh Models").click();
			});
			await flushMicrotasks();

			expect(testCalls).toBe(0);
			const alert = container.querySelector('[role="alert"]');
			expect(alert).not.toBeNull();
			expect(alert?.textContent ?? "").toContain("Enter your Google Gemini API key");
			expect(document.activeElement).toBe(apiKeyInput);
		});

		it("surfaces a danger toast with role=alert when localStore.setSettings rejects", async () => {
			localStore.setSettings = async () => {
				throw new Error("Storage write failed");
			};
			const initial = ExtensionSettingsSchema.parse({
				aiProvider: "none",
			});

			root = createRootFn(container);
			await act(async () => {
				root?.render(
					<ToastProvider>
						<AiProvidersView settings={initial} onSettingsChange={() => {}} />
					</ToastProvider>,
				);
			});
			await flushMicrotasks();

			const geminiBtn = Array.from(
				container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"),
			).find((b) => b.textContent?.includes("Google Gemini"));
			expect(geminiBtn).toBeDefined();

			await act(async () => {
				geminiBtn?.click();
			});
			await flushMicrotasks();

			const alert = document.body.querySelector('[role="alert"]');
			expect(alert).not.toBeNull();
			expect(alert?.textContent ?? "").toContain("Storage write failed");
		});
	});

	describe("SettingsView", () => {
		it("enumerates all wiped data areas and API key backup exclusion in Danger Zone and ConfirmDialog", async () => {
			localStore.listQuarantines = async () => [];
			const settings = ExtensionSettingsSchema.parse({});

			root = createRootFn(container);
			await act(async () => {
				root?.render(
					<SettingsView
						settings={settings}
						onSettingsChange={() => {}}
						onDataReloaded={async () => {}}
					/>,
				);
			});
			await flushMicrotasks();

			const pageText = container.textContent ?? "";
			expect(pageText).toContain("AI and Job Discovery API keys");
			expect(pageText).toContain("settings");
			expect(pageText).toContain("watchlists");
			expect(pageText).toContain("saved searches");
			expect(pageText).toContain("queue state");
			expect(pageText).toContain("JSON backups do not include API keys");

			await act(async () => {
				findButtonByText(container, "Clear All Data").click();
			});
			await flushMicrotasks();

			const dialog = container.querySelector("dialog");
			expect(dialog).not.toBeNull();
			const dialogText = dialog?.textContent ?? "";
			expect(dialogText).toContain("AI and Job Discovery API keys");
			expect(dialogText).toContain("settings");
			expect(dialogText).toContain("watchlists");
			expect(dialogText).toContain("saved searches");
			expect(dialogText).toContain("tab queue state");
			expect(dialogText).toContain("JSON backups do not include API keys");
		});

		it("surfaces danger toasts when localStore.setSettings, localStore.clear, or blobVault.clear reject", async () => {
			localStore.listQuarantines = async () => [];
			localStore.setSettings = async () => {
				throw new Error("Settings write error");
			};
			localStore.clear = async () => {
				throw new Error("LocalStore clear error");
			};
			blobVault.clear = async () => {
				throw new Error("BlobVault clear error");
			};

			const settings = ExtensionSettingsSchema.parse({});

			root = createRootFn(container);
			await act(async () => {
				root?.render(
					<ToastProvider>
						<SettingsView
							settings={settings}
							onSettingsChange={() => {}}
							onDataReloaded={async () => {}}
						/>
					</ToastProvider>,
				);
			});
			await flushMicrotasks();

			// Trigger updateSettings via Theme select
			const themeSelect = container.querySelector<HTMLSelectElement>("select");
			expect(themeSelect).not.toBeNull();
			await act(async () => {
				if (themeSelect) setSelectValue(happyWindow, themeSelect, "dark");
			});
			await flushMicrotasks();

			expect(document.body.querySelector('[role="alert"]')?.textContent ?? "").toContain(
				"Settings write error",
			);

			// Trigger handleClearAll when localStore.clear rejects
			await act(async () => {
				findButtonByText(container, "Clear All Data").click();
			});
			await act(async () => {
				findButtonByText(container, "Yes, Clear Everything").click();
			});
			await flushMicrotasks();

			expect(document.body.querySelector('[role="alert"]')?.textContent ?? "").toContain(
				"LocalStore clear error",
			);

			// Trigger handleClearAll when localStore.clear succeeds but blobVault.clear rejects
			localStore.clear = async () => {};
			await act(async () => {
				findButtonByText(container, "Clear All Data").click();
			});
			await act(async () => {
				findButtonByText(container, "Yes, Clear Everything").click();
			});
			await flushMicrotasks();

			expect(document.body.querySelector('[role="alert"]')?.textContent ?? "").toContain(
				"BlobVault clear error",
			);
		});
	});
});

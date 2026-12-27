import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { Switch } from "../../src/components/ui";
import {
	type AggregatorConfig,
	DEFAULT_AGGREGATOR_CONFIG,
	type ExtensionSettings,
	ExtensionSettingsSchema,
} from "../../src/core/schema";
import { STORAGE_KEYS, blobVault, localStore } from "../../src/core/storage";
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
		it("auto-saves trimmed credentials on blur and debounce with inline status badges, matching links, country Select, and password toggles", async () => {
			let savedConfigs: AggregatorConfig[] = [];
			localStore.getAggregatorConfig = async () => structuredClone(DEFAULT_AGGREGATOR_CONFIG);
			localStore.setAggregatorConfig = async (next: AggregatorConfig) => {
				savedConfigs.push(structuredClone(next));
			};

			root = createRootFn(container);
			await act(async () => {
				root?.render(<AggregatorKeysPanel />);
			});
			await flushMicrotasks();

			// Manual Save Discovery API Keys button must be removed
			const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>("button"));
			expect(buttons.some((b) => b.textContent?.includes("Save Discovery API Keys"))).toBe(false);

			// Verify external setup doc links exist and share the same primary accent style
			const links = Array.from(container.querySelectorAll<HTMLAnchorElement>("a"));
			const adzunaLink = links.find((a) => a.textContent?.includes("Get Adzuna Keys"));
			const rapidApiLink = links.find((a) => a.textContent?.includes("Get RapidAPI Key"));
			expect(adzunaLink).toBeDefined();
			expect(rapidApiLink).toBeDefined();
			expect(adzunaLink?.className).toContain("text-[var(--color-primary)]");
			expect(adzunaLink?.className).toContain("hover:underline");
			expect(rapidApiLink?.className).toBe(adzunaLink?.className);

			// Enable Adzuna and JSearch toggles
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

			// Inline missing-field hints should appear when enabled with blank credentials
			expect(container.textContent ?? "").toContain("App ID & Key required");
			expect(container.textContent ?? "").toContain("RapidAPI Key required");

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

			expect(container.querySelectorAll('input[type="password"]').length).toBe(2);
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

			// Type credentials with whitespace; blur flushes Adzuna immediately, debounce saves JSearch
			const inputs = Array.from(container.querySelectorAll<HTMLInputElement>("input"));
			expect(inputs.length).toBe(3);
			await act(async () => {
				if (inputs[0]) setInputValue(happyWindow, inputs[0], "  app-123  ");
				if (inputs[1]) setInputValue(happyWindow, inputs[1], "  key-456  ");
				if (countrySelect) setSelectValue(happyWindow, countrySelect, "gb");
			});
			await flushMicrotasks();

			expect(savedConfigs.length).toBeGreaterThanOrEqual(1);
			const latestAdzuna = savedConfigs[savedConfigs.length - 1];
			expect(latestAdzuna?.apiKeys.adzunaAppId).toBe("app-123");
			expect(latestAdzuna?.apiKeys.adzunaAppKey).toBe("key-456");
			expect(latestAdzuna?.apiKeys.adzunaCountry).toBe("gb");

			// Typing JSearch shows Saving… then persists after 300ms debounce
			await act(async () => {
				if (inputs[2]) setInputValue(happyWindow, inputs[2], "  rapid-789  ");
			});
			expect(container.textContent ?? "").toContain("Saving…");

			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 350));
			});
			await flushMicrotasks();

			const latestAll = savedConfigs[savedConfigs.length - 1];
			expect(latestAll?.apiKeys.jsearchApiKey).toBe("rapid-789");
			expect(container.textContent ?? "").toContain("Saved locally");
			expect(container.textContent ?? "").not.toContain("App ID & Key required");
			expect(container.textContent ?? "").not.toContain("RapidAPI Key required");
		});

		it("flushes pending credential edits on blur and on unmount without losing drafts", async () => {
			const savedConfigs: AggregatorConfig[] = [];
			localStore.getAggregatorConfig = async () => ({
				...structuredClone(DEFAULT_AGGREGATOR_CONFIG),
				apiKeys: {
					...DEFAULT_AGGREGATOR_CONFIG.apiKeys,
					adzunaEnabled: true,
					jsearchEnabled: true,
				},
			});
			localStore.setAggregatorConfig = async (next: AggregatorConfig) => {
				savedConfigs.push(structuredClone(next));
			};

			root = createRootFn(container);
			await act(async () => {
				root?.render(<AggregatorKeysPanel />);
			});
			await flushMicrotasks();

			const inputs = Array.from(container.querySelectorAll<HTMLInputElement>("input"));
			expect(inputs.length).toBe(3);

			// Blur flushes Adzuna immediately before 300ms debounce
			await act(async () => {
				if (inputs[0]) {
					setInputValue(happyWindow, inputs[0], "  blur-id  ");
					inputs[0].dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
				}
			});
			await flushMicrotasks();
			expect(savedConfigs.length).toBe(1);
			expect(savedConfigs[0]?.apiKeys.adzunaAppId).toBe("blur-id");

			// Unmount flushes pending JSearch edit before 300ms debounce
			await act(async () => {
				if (inputs[2]) setInputValue(happyWindow, inputs[2], "  unmount-key  ");
			});
			expect(savedConfigs.length).toBe(1);

			await act(async () => {
				root?.unmount();
			});
			root = null;
			await flushMicrotasks();

			expect(savedConfigs.length).toBe(2);
			expect(savedConfigs[1]?.apiKeys.jsearchApiKey).toBe("unmount-key");
		});

		it("isolates provider toggle writes so toggling JSearch does not persist pending Adzuna edits", async () => {
			const savedConfigs: AggregatorConfig[] = [];
			localStore.getAggregatorConfig = async () => ({
				...structuredClone(DEFAULT_AGGREGATOR_CONFIG),
				apiKeys: {
					...DEFAULT_AGGREGATOR_CONFIG.apiKeys,
					adzunaEnabled: true,
				},
			});
			localStore.setAggregatorConfig = async (next: AggregatorConfig) => {
				savedConfigs.push(structuredClone(next));
			};

			root = createRootFn(container);
			await act(async () => {
				root?.render(<AggregatorKeysPanel />);
			});
			await flushMicrotasks();

			const inputs = Array.from(container.querySelectorAll<HTMLInputElement>("input"));
			const switches = Array.from(
				container.querySelectorAll<HTMLButtonElement>('button[role="switch"]'),
			);

			// Type into Adzuna App ID (still debouncing, not persisted yet)
			await act(async () => {
				if (inputs[0]) setInputValue(happyWindow, inputs[0], "unpersisted-adzuna-draft");
			});
			expect(savedConfigs.length).toBe(0);

			// Immediately toggle JSearch ON — must NOT persist the pending Adzuna draft
			await act(async () => {
				switches[1]?.click();
			});
			await flushMicrotasks();

			expect(savedConfigs.length).toBe(1);
			expect(savedConfigs[0]?.apiKeys.jsearchEnabled).toBe(true);
			expect(savedConfigs[0]?.apiKeys.adzunaAppId).toBe("");
		});

		it("syncs external chrome.storage.onChanged updates and clears pending debounced writes", async () => {
			type StorageListener = (
				changes: Record<string, chrome.storage.StorageChange>,
				areaName: string,
			) => void;
			const listeners = new Set<StorageListener>();
			(globalThis as Record<string, unknown>).chrome = {
				storage: {
					onChanged: {
						addListener: (fn: StorageListener) => listeners.add(fn),
						removeListener: (fn: StorageListener) => listeners.delete(fn),
					},
				},
			};

			let currentStored: AggregatorConfig = {
				...structuredClone(DEFAULT_AGGREGATOR_CONFIG),
				apiKeys: {
					...DEFAULT_AGGREGATOR_CONFIG.apiKeys,
					adzunaEnabled: true,
					adzunaAppId: "saved-id",
					adzunaAppKey: "saved-key",
				},
			};
			const writes: AggregatorConfig[] = [];
			localStore.getAggregatorConfig = async () => structuredClone(currentStored);
			localStore.setAggregatorConfig = async (next: AggregatorConfig) => {
				currentStored = structuredClone(next);
				writes.push(structuredClone(next));
			};

			root = createRootFn(container);
			await act(async () => {
				root?.render(<AggregatorKeysPanel />);
			});
			await flushMicrotasks();

			const inputs = Array.from(container.querySelectorAll<HTMLInputElement>("input"));
			expect(inputs[0]?.value).toBe("saved-id");

			// Start typing a new draft (pending 300ms debounce)
			await act(async () => {
				if (inputs[0]) setInputValue(happyWindow, inputs[0], "pending-before-clear");
			});

			// Simulate external storage clear via chrome.storage.onChanged (newValue: undefined)
			currentStored = structuredClone(DEFAULT_AGGREGATOR_CONFIG);
			await act(async () => {
				for (const listener of listeners) {
					listener(
						{ [STORAGE_KEYS.aggregatorConfig]: { oldValue: {}, newValue: undefined } },
						"local",
					);
				}
			});
			await flushMicrotasks();

			// Wait past the 300ms debounce window to confirm pending write was cancelled
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 350));
			});
			await flushMicrotasks();

			expect(writes.length).toBe(0);
			const switches = Array.from(
				container.querySelectorAll<HTMLButtonElement>('button[role="switch"]'),
			);
			expect(switches[0]?.getAttribute("aria-checked")).toBe("false");
		});

		it("surfaces a danger toast with role=alert when localStore.setAggregatorConfig rejects", async () => {
			localStore.getAggregatorConfig = async () => structuredClone(DEFAULT_AGGREGATOR_CONFIG);
			localStore.setAggregatorConfig = async () => {
				throw new Error("QuotaExceededError: storage full");
			};

			root = createRootFn(container);
			await act(async () => {
				root?.render(<AggregatorKeysPanel />);
			});
			await flushMicrotasks();

			const switches = Array.from(
				container.querySelectorAll<HTMLButtonElement>('button[role="switch"]'),
			);
			await act(async () => {
				switches[0]?.click();
			});
			await flushMicrotasks();

			const alert = container.querySelector('[role="alert"]');
			expect(alert).not.toBeNull();
			expect(alert?.textContent ?? "").toContain("QuotaExceededError: storage full");
			// Toggle should revert back to unchecked on failure
			expect(switches[0]?.getAttribute("aria-checked")).toBe("false");
		});

		it("shows warning toasts and keeps toggles off when host permissions are declined", async () => {
			const requestedOrigins: string[][] = [];
			(globalThis as Record<string, unknown>).chrome = {
				permissions: {
					request: async (details: { origins?: string[] }) => {
						requestedOrigins.push(details.origins ?? []);
						return false;
					},
				},
			};
			const writes: AggregatorConfig[] = [];
			localStore.getAggregatorConfig = async () => structuredClone(DEFAULT_AGGREGATOR_CONFIG);
			localStore.setAggregatorConfig = async (next: AggregatorConfig) => {
				writes.push(structuredClone(next));
			};

			root = createRootFn(container);
			await act(async () => {
				root?.render(<AggregatorKeysPanel />);
			});
			await flushMicrotasks();

			const switches = Array.from(
				container.querySelectorAll<HTMLButtonElement>('button[role="switch"]'),
			);
			expect(switches.length).toBe(2);

			await act(async () => {
				switches[0]?.click();
			});
			await flushMicrotasks();
			expect(container.textContent ?? "").toContain(
				"Host permission for api.adzuna.com was declined.",
			);
			expect(switches[0]?.getAttribute("aria-checked")).toBe("false");

			await act(async () => {
				switches[1]?.click();
			});
			await flushMicrotasks();
			expect(container.textContent ?? "").toContain(
				"Host permission for jsearch.p.rapidapi.com was declined.",
			);
			expect(switches[1]?.getAttribute("aria-checked")).toBe("false");
			expect(requestedOrigins).toEqual([
				["https://api.adzuna.com/*"],
				["https://jsearch.p.rapidapi.com/*"],
			]);
			expect(writes.length).toBe(0);
		});

		it("preserves invalid country in local draft on blur while falling back to us on persistence and unmount flush", async () => {
			const savedConfigs: AggregatorConfig[] = [];
			localStore.getAggregatorConfig = async () => ({
				...structuredClone(DEFAULT_AGGREGATOR_CONFIG),
				apiKeys: {
					...DEFAULT_AGGREGATOR_CONFIG.apiKeys,
					adzunaEnabled: true,
					adzunaAppId: "  id-1  ",
					adzunaAppKey: "  key-1  ",
					adzunaCountry: "zz",
				},
			});
			localStore.setAggregatorConfig = async (next: AggregatorConfig) => {
				savedConfigs.push(structuredClone(next));
			};

			root = createRootFn(container);
			await act(async () => {
				root?.render(<AggregatorKeysPanel />);
			});
			await flushMicrotasks();

			const inputs = Array.from(container.querySelectorAll<HTMLInputElement>("input"));
			const countrySelect = container.querySelector<HTMLSelectElement>("select");
			expect(inputs.length).toBe(2);
			expect(countrySelect?.value).toBe("zz");
			expect(countrySelect?.options[0]?.textContent).toBe("zz (invalid)");
			expect(countrySelect?.options[0]?.disabled).toBe(true);
			expect(container.textContent ?? "").toContain("Valid country required");

			// Blur without pending edit normalizes trimmed credentials in draft but keeps invalid country visible
			await act(async () => {
				inputs[0]?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
			});
			await flushMicrotasks();
			expect(inputs[0]?.value).toBe("id-1");
			expect(inputs[1]?.value).toBe("key-1");
			expect(countrySelect?.value).toBe("zz");
			expect(savedConfigs.length).toBe(0);

			// Blur with pending edit keeps invalid country in local state while persisting fallback "us"
			await act(async () => {
				if (inputs[0]) {
					setInputValue(happyWindow, inputs[0], "  id-2  ");
					inputs[0].dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
				}
			});
			await flushMicrotasks();
			expect(inputs[0]?.value).toBe("id-2");
			expect(countrySelect?.value).toBe("zz");
			expect(savedConfigs.length).toBe(1);
			expect(savedConfigs[0]?.apiKeys.adzunaAppId).toBe("id-2");
			expect(savedConfigs[0]?.apiKeys.adzunaAppKey).toBe("key-1");
			expect(savedConfigs[0]?.apiKeys.adzunaCountry).toBe("us");

			// Unmount flush with pending edit also falls back invalid country to "us"
			await act(async () => {
				if (inputs[0]) setInputValue(happyWindow, inputs[0], "  id-3  ");
			});
			await act(async () => {
				root?.unmount();
			});
			root = null;
			await flushMicrotasks();
			expect(savedConfigs.length).toBe(2);
			expect(savedConfigs[1]?.apiKeys.adzunaAppId).toBe("id-3");
			expect(savedConfigs[1]?.apiKeys.adzunaCountry).toBe("us");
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
				root?.render(<AiProvidersView settings={initial} onSettingsChange={() => {}} />);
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

			const alert = container.querySelector('[role="alert"]');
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
					<SettingsView
						settings={settings}
						onSettingsChange={() => {}}
						onDataReloaded={async () => {}}
					/>,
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

			expect(container.querySelector('[role="alert"]')?.textContent ?? "").toContain(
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

			expect(container.querySelector('[role="alert"]')?.textContent ?? "").toContain(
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

			expect(container.querySelector('[role="alert"]')?.textContent ?? "").toContain(
				"BlobVault clear error",
			);
		});

		it("resets AggregatorKeysPanel on Clear All Data without resurrecting old keys on subsequent toggle", async () => {
			let storedConfig: AggregatorConfig = {
				...structuredClone(DEFAULT_AGGREGATOR_CONFIG),
				apiKeys: {
					...DEFAULT_AGGREGATOR_CONFIG.apiKeys,
					adzunaEnabled: true,
					adzunaAppId: "stale-id",
					adzunaAppKey: "stale-key",
				},
			};
			const writes: AggregatorConfig[] = [];
			localStore.listQuarantines = async () => [];
			localStore.getAggregatorConfig = async () => structuredClone(storedConfig);
			localStore.setAggregatorConfig = async (next: AggregatorConfig) => {
				storedConfig = structuredClone(next);
				writes.push(structuredClone(next));
			};
			localStore.clear = async () => {
				storedConfig = structuredClone(DEFAULT_AGGREGATOR_CONFIG);
			};
			blobVault.clear = async () => {};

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

			// Verify initial loaded Adzuna App ID is visible
			const initialInputs = Array.from(container.querySelectorAll<HTMLInputElement>("input"));
			expect(initialInputs.some((i) => i.value === "stale-id")).toBe(true);

			// Click Clear All Data and confirm (no chrome.storage.onChanged available)
			await act(async () => {
				findButtonByText(container, "Clear All Data").click();
			});
			await act(async () => {
				findButtonByText(container, "Yes, Clear Everything").click();
			});
			await flushMicrotasks();

			// Adzuna inputs should be cleared/hidden immediately
			const afterClearInputs = Array.from(container.querySelectorAll<HTMLInputElement>("input"));
			expect(afterClearInputs.some((i) => i.value === "stale-id")).toBe(false);

			// Re-enabling Adzuna afterward must NOT restore old cleared keys
			const adzunaLabel = Array.from(container.querySelectorAll("label")).find(
				(l) => l.textContent?.trim() === "Enable Adzuna API",
			);
			expect(adzunaLabel).toBeDefined();
			const adzunaSwitch = container.querySelector<HTMLButtonElement>(
				`button[id="${adzunaLabel?.getAttribute("for")}"]`,
			);
			expect(adzunaSwitch).not.toBeNull();

			await act(async () => {
				adzunaSwitch?.click();
			});
			await flushMicrotasks();

			expect(writes.length).toBe(1);
			expect(writes[0]?.apiKeys.adzunaEnabled).toBe(true);
			expect(writes[0]?.apiKeys.adzunaAppId).toBe("");
			expect(writes[0]?.apiKeys.adzunaAppKey).toBe("");
		});

		it("renders On and Off labels on all SettingsView card switches and supports custom Switch label overrides", async () => {
			localStore.listQuarantines = async () => [];
			localStore.getAggregatorConfig = async () => structuredClone(DEFAULT_AGGREGATOR_CONFIG);
			const settings = ExtensionSettingsSchema.parse({
				autoLogOnFill: true,
				showOverlay: false,
				autoSaveAnswers: true,
			});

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

			const cardSwitchStatusSpans = Array.from(
				container.querySelectorAll<HTMLSpanElement>('span[aria-hidden="true"]'),
			)
				.map((s) => s.textContent?.trim())
				.filter((t) => t === "On" || t === "Off" || t === "Yes" || t === "No");

			expect(cardSwitchStatusSpans).toContain("On");
			expect(cardSwitchStatusSpans).toContain("Off");
			expect(cardSwitchStatusSpans).not.toContain("Yes");
			expect(cardSwitchStatusSpans).not.toContain("No");

			// Verify optional onLabel / offLabel overrides on Switch
			await act(async () => {
				root?.render(
					<div>
						<Switch
							variant="card"
							label="Custom question"
							checked={true}
							onChange={() => {}}
							onLabel="Yes"
							offLabel="No"
						/>
						<Switch
							variant="card"
							label="Custom off question"
							checked={false}
							onChange={() => {}}
							onLabel="Yes"
							offLabel="No"
						/>
					</div>,
				);
			});
			expect(container.textContent ?? "").toContain("Yes");
			expect(container.textContent ?? "").toContain("No");
		});

		it("serializes rapid switch and autofill category toggles in order without losing earlier changes", async () => {
			localStore.listQuarantines = async () => [];
			localStore.getAggregatorConfig = async () => structuredClone(DEFAULT_AGGREGATOR_CONFIG);

			const persisted: ExtensionSettings[] = [];
			const resolvers: Array<() => void> = [];
			let inFlight = 0;
			let maxInFlight = 0;
			localStore.setSettings = (next: ExtensionSettings) => {
				inFlight += 1;
				maxInFlight = Math.max(maxInFlight, inFlight);
				persisted.push(structuredClone(next));
				return new Promise<void>((resolve) => {
					resolvers.push(() => {
						inFlight -= 1;
						resolve();
					});
				});
			};

			const initial = ExtensionSettingsSchema.parse({
				autoLogOnFill: true,
				showOverlay: true,
				autoSaveAnswers: true,
				autofillCategories: {
					contactPersonal: true,
					experienceEducation: true,
					documents: true,
					workAuthEeo: true,
					customQa: true,
				},
			});

			let latestRendered: ExtensionSettings = initial;
			function Harness() {
				const [settings, setSettings] = useState<ExtensionSettings>(initial);
				latestRendered = settings;
				return (
					<SettingsView
						settings={settings}
						onSettingsChange={setSettings}
						onDataReloaded={async () => {}}
					/>
				);
			}

			root = createRootFn(container);
			await act(async () => {
				root?.render(<Harness />);
			});
			await flushMicrotasks();

			const findSwitchByLabel = (labelText: string) => {
				const label = Array.from(container.querySelectorAll("label")).find(
					(l) => l.textContent?.trim() === labelText,
				);
				if (!label) throw new Error(`Switch label "${labelText}" not found`);
				const control = container.querySelector<HTMLButtonElement>(
					`button[id="${label.getAttribute("for")}"]`,
				);
				if (!control) throw new Error(`Switch button for "${labelText}" not found`);
				return control;
			};

			// Rapidly toggle behavior switches and nested autofillCategories switches before write 1 resolves
			await act(async () => {
				findSwitchByLabel("Auto-log applications on fill").click();
				findSwitchByLabel("Show floating assistant badge on application pages").click();
				findSwitchByLabel("Contact & Personal").click();
				findSwitchByLabel("Work Experience & Education").click();
			});

			// UI reflects all toggles immediately
			expect(latestRendered.autoLogOnFill).toBe(false);
			expect(latestRendered.showOverlay).toBe(false);
			expect(latestRendered.autofillCategories.contactPersonal).toBe(false);
			expect(latestRendered.autofillCategories.experienceEducation).toBe(false);
			expect(latestRendered.autofillCategories.documents).toBe(true);

			// Only one setSettings call is in flight at a time
			await act(async () => {
				await Promise.resolve();
			});
			expect(persisted.length).toBe(1);
			expect(maxInFlight).toBe(1);

			// Drain all 4 serialized writes one by one
			for (let i = 0; i < 4; i += 1) {
				expect(resolvers.length).toBe(i + 1);
				await act(async () => {
					resolvers[i]?.();
					await Promise.resolve();
					await Promise.resolve();
				});
			}
			await flushMicrotasks();

			expect(maxInFlight).toBe(1);
			expect(persisted.length).toBe(4);
			expect(persisted[0]).toMatchObject({
				autoLogOnFill: false,
				showOverlay: true,
			});
			expect(persisted[1]).toMatchObject({
				autoLogOnFill: false,
				showOverlay: false,
			});
			expect(persisted[2]?.autofillCategories).toMatchObject({
				contactPersonal: false,
				experienceEducation: true,
			});
			expect(persisted[3]).toMatchObject({
				autoLogOnFill: false,
				showOverlay: false,
				autofillCategories: {
					contactPersonal: false,
					experienceEducation: false,
					documents: true,
					workAuthEeo: true,
					customQa: true,
				},
			});
		});

		it("rolls back UI state to the last persisted snapshot on write failure without breaking subsequent writes", async () => {
			localStore.listQuarantines = async () => [];
			localStore.getAggregatorConfig = async () => structuredClone(DEFAULT_AGGREGATOR_CONFIG);

			let shouldFail = true;
			const persisted: ExtensionSettings[] = [];
			localStore.setSettings = async (next: ExtensionSettings) => {
				if (shouldFail) {
					throw new Error("Disk quota exceeded");
				}
				persisted.push(structuredClone(next));
			};

			const initial = ExtensionSettingsSchema.parse({
				autoLogOnFill: true,
				showOverlay: true,
			});

			function Harness() {
				const [settings, setSettings] = useState<ExtensionSettings>(initial);
				return (
					<SettingsView
						settings={settings}
						onSettingsChange={setSettings}
						onDataReloaded={async () => {}}
					/>
				);
			}

			root = createRootFn(container);
			await act(async () => {
				root?.render(<Harness />);
			});
			await flushMicrotasks();

			const findSwitchByLabel = (labelText: string) => {
				const label = Array.from(container.querySelectorAll("label")).find(
					(l) => l.textContent?.trim() === labelText,
				);
				return container.querySelector<HTMLButtonElement>(
					`button[id="${label?.getAttribute("for")}"]`,
				);
			};

			const autoLogSwitch = findSwitchByLabel("Auto-log applications on fill");
			expect(autoLogSwitch?.getAttribute("aria-checked")).toBe("true");

			// Failed write rolls back switch to true and surfaces danger toast
			await act(async () => {
				autoLogSwitch?.click();
			});
			await flushMicrotasks();

			expect(autoLogSwitch?.getAttribute("aria-checked")).toBe("true");
			expect(container.querySelector('[role="alert"]')?.textContent ?? "").toContain(
				"Disk quota exceeded",
			);
			expect(persisted.length).toBe(0);

			// Subsequent write succeeds and queue remains healthy
			shouldFail = false;
			const overlaySwitch = findSwitchByLabel("Show floating assistant badge on application pages");
			await act(async () => {
				overlaySwitch?.click();
			});
			await flushMicrotasks();

			expect(overlaySwitch?.getAttribute("aria-checked")).toBe("false");
			expect(persisted.length).toBe(1);
			expect(persisted[0]).toMatchObject({
				autoLogOnFill: true,
				showOverlay: false,
			});
		});

		it("locks Clear All Local Data dialog and blocks duplicate clicks and dismissal while wipe is in flight", async () => {
			localStore.listQuarantines = async () => [];
			localStore.getAggregatorConfig = async () => structuredClone(DEFAULT_AGGREGATOR_CONFIG);

			let localClearCalls = 0;
			let resolveLocalClear!: () => void;
			let resolveBlobClear!: () => void;
			let resolveReload!: () => void;

			localStore.clear = () => {
				localClearCalls += 1;
				return new Promise<void>((resolve) => {
					resolveLocalClear = resolve;
				});
			};
			blobVault.clear = () =>
				new Promise<void>((resolve) => {
					resolveBlobClear = resolve;
				});

			const settings = ExtensionSettingsSchema.parse({});
			root = createRootFn(container);
			await act(async () => {
				root?.render(
					<SettingsView
						settings={settings}
						onSettingsChange={() => {}}
						onDataReloaded={() =>
							new Promise<void>((resolve) => {
								resolveReload = resolve;
							})
						}
					/>,
				);
			});
			await flushMicrotasks();

			const clearTrigger = findButtonByText(container, "Clear All Data");
			await act(async () => {
				clearTrigger.click();
			});
			await flushMicrotasks();

			const confirmBtn = findButtonByText(container, "Yes, Clear Everything");
			await act(async () => {
				confirmBtn.click();
			});

			// Dialog remains open in busy state while localStore.clear() is pending
			const dialog = container.querySelector<HTMLDialogElement>("dialog");
			expect(dialog).not.toBeNull();
			expect(clearTrigger.disabled).toBe(true);

			const busyConfirmBtn = findButtonByText(container, "Clearing...");
			expect(busyConfirmBtn.disabled).toBe(true);
			expect(busyConfirmBtn.getAttribute("aria-busy")).toBe("true");
			expect(busyConfirmBtn.querySelector("svg")).not.toBeNull();

			const cancelBtn = findButtonByText(container, "Cancel");
			expect(cancelBtn.disabled).toBe(true);

			const closeBtn = dialog?.querySelector<HTMLButtonElement>(
				'button[aria-label="Close dialog"]',
			);
			expect(closeBtn?.disabled).toBe(true);

			// Attempt duplicate confirm, Cancel, Close, Escape, native cancel, and backdrop click
			await act(async () => {
				busyConfirmBtn.click();
				cancelBtn.click();
				closeBtn?.click();
				dialog?.dispatchEvent(
					new happyWindow.KeyboardEvent("keydown", {
						key: "Escape",
						bubbles: true,
					}) as unknown as Event,
				);
				dialog?.dispatchEvent(
					new happyWindow.Event("cancel", { cancelable: true }) as unknown as Event,
				);
				dialog?.dispatchEvent(
					new happyWindow.MouseEvent("mousedown", { bubbles: true }) as unknown as Event,
				);
			});
			await flushMicrotasks();

			expect(localClearCalls).toBe(1);
			expect(container.querySelector("dialog")).not.toBeNull();

			// Resolve localStore.clear -> still open while blobVault.clear() is pending
			await act(async () => {
				resolveLocalClear();
			});
			await flushMicrotasks();
			expect(container.querySelector("dialog")).not.toBeNull();

			// Resolve blobVault.clear -> still open while onDataReloaded() is pending
			await act(async () => {
				resolveBlobClear();
			});
			await flushMicrotasks();
			expect(container.querySelector("dialog")).not.toBeNull();

			// Resolve onDataReloaded -> closes cleanly and re-enables trigger
			await act(async () => {
				resolveReload();
			});
			await flushMicrotasks();

			expect(container.querySelector("dialog")).toBeNull();
			expect(clearTrigger.disabled).toBe(false);
			expect(container.textContent ?? "").toContain("All local PipoApply data cleared.");
		});

		it("persists floating assistant corner changes via the SettingsView corner selector", async () => {
			localStore.listQuarantines = async () => [];
			localStore.getAggregatorConfig = async () => structuredClone(DEFAULT_AGGREGATOR_CONFIG);

			const persisted: ExtensionSettings[] = [];
			localStore.setSettings = async (next) => {
				persisted.push(next);
			};

			function Harness() {
				const [settings, setSettings] = useState(() => ExtensionSettingsSchema.parse({}));
				return (
					<SettingsView
						settings={settings}
						onSettingsChange={setSettings}
						onDataReloaded={async () => {}}
					/>
				);
			}

			root = createRootFn(container);
			await act(async () => {
				root?.render(<Harness />);
			});
			await flushMicrotasks();

			const label = Array.from(container.querySelectorAll("label")).find(
				(l) => l.textContent?.trim() === "Floating assistant corner",
			);
			expect(label).toBeDefined();
			const select = container.querySelector<HTMLSelectElement>(
				`select[id="${label?.getAttribute("for")}"]`,
			);
			expect(select).not.toBeNull();
			expect(select?.value).toBe("bottom-right");

			await act(async () => {
				if (select) {
					const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
					setter?.call(select, "top-right");
					select.dispatchEvent(new Event("change", { bubbles: true }));
				}
			});
			await flushMicrotasks();

			expect(select?.value).toBe("top-right");
			expect(persisted.length).toBe(1);
			expect(persisted[0]?.overlayCorner).toBe("top-right");
		});
	});
});

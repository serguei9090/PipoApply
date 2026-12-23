import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { AI_PROVIDER_DEFAULTS } from "../../src/core/ai";
import {
	CandidateProfileSchema,
	DictionaryStoreSchema,
	type ExtensionSettings,
	ExtensionSettingsSchema,
	HistoryStoreSchema,
} from "../../src/core/schema";
import { STORAGE_KEYS, localStore } from "../../src/core/storage";
import { DashboardApp } from "../../src/entrypoints/dashboard/DashboardApp";
import {
	AiProvidersView,
	type AiTestConnectionResult,
} from "../../src/features/ai/components/AiProvidersView";

interface Deferred<T> {
	promise: Promise<T>;
	resolve: (value: T) => void;
	reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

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

describe("AiProvidersView async guards, timer cancellation, debounced writes, and DashboardApp reload ordering", () => {
	let happyWindow: Window;
	let container: HTMLDivElement;
	let root: Root | null = null;
	let createRootFn: typeof import("react-dom/client").createRoot;

	const originalSetSettings = localStore.setSettings.bind(localStore);
	const originalGetSettings = localStore.getSettings.bind(localStore);

	const originalGlobals = {
		window: globalThis.window,
		document: globalThis.document,
		navigator: globalThis.navigator,
		Element: globalThis.Element,
		HTMLElement: globalThis.HTMLElement,
		HTMLInputElement: globalThis.HTMLInputElement,
		HTMLSelectElement: globalThis.HTMLSelectElement,
		Event: globalThis.Event,
		FocusEvent: globalThis.FocusEvent,
		matchMedia: globalThis.matchMedia,
		chrome: (globalThis as Record<string, unknown>).chrome,
		IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
	};

	beforeEach(async () => {
		happyWindow = new Window({ url: "https://example.com/dashboard.html#ai" });
		Object.assign(globalThis, {
			window: happyWindow,
			document: happyWindow.document,
			navigator: happyWindow.navigator,
			Element: happyWindow.Element,
			HTMLElement: happyWindow.HTMLElement,
			HTMLInputElement: happyWindow.HTMLInputElement,
			HTMLSelectElement: happyWindow.HTMLSelectElement,
			Event: happyWindow.Event,
			FocusEvent: happyWindow.FocusEvent,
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
		localStore.setSettings = originalSetSettings;
		localStore.getSettings = originalGetSettings;
		await localStore.clear();
		await happyWindow.close();
		Object.assign(globalThis, originalGlobals);
	});

	it("drops stale connection test responses after switching providers so testResult and settings.aiProvider are not reverted", async () => {
		const geminiDeferred = createDeferred<AiTestConnectionResult>();
		const ollamaDeferred = createDeferred<AiTestConnectionResult>();
		const persistedSnapshots: ExtensionSettings[] = [];

		localStore.setSettings = async (next: ExtensionSettings) => {
			persistedSnapshots.push(next);
			return originalSetSettings(next);
		};

		const initial = ExtensionSettingsSchema.parse({
			aiProvider: "gemini",
			apiKeys: { gemini: "sk-gemini-test" },
			models: { gemini: "old-gemini-model" },
		});

		let latestState = initial;

		function Harness() {
			const [settings, setSettings] = useState<ExtensionSettings>(initial);
			return (
				<AiProvidersView
					settings={settings}
					onSettingsChange={(next) => {
						latestState = next;
						setSettings(next);
					}}
					onTestConnection={async (provider) => {
						if (provider === "gemini") return geminiDeferred.promise;
						if (provider === "ollama") return ollamaDeferred.promise;
						return { ok: true, message: "Unexpected provider" };
					}}
				/>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<Harness />);
		});

		// Start slow Gemini connection test
		const testBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
			b.textContent?.includes("Test & Refresh Models"),
		);
		expect(testBtn).toBeDefined();
		await act(async () => {
			testBtn?.click();
		});
		await flushMicrotasks();

		// Switch to Local Ollama while Gemini test is still in flight
		const ollamaBtn = Array.from(
			container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"),
		).find((b) => b.textContent?.includes("Local Ollama"));
		expect(ollamaBtn).toBeDefined();
		await act(async () => {
			ollamaBtn?.click();
		});
		await flushMicrotasks();
		expect(latestState.aiProvider).toBe("ollama");

		// Resolve stale Gemini test with models that would previously trigger persistSettings(staleSnapshot)
		await act(async () => {
			geminiDeferred.resolve({
				ok: true,
				message: "Connected to Gemini (stale)",
				models: ["gemini-2.0-flash"],
			});
		});
		await flushMicrotasks();

		// Stale Gemini result must NOT appear and aiProvider must remain "ollama"
		expect(container.textContent ?? "").not.toContain("Connected to Gemini (stale)");
		expect(latestState.aiProvider).toBe("ollama");
		expect(persistedSnapshots[persistedSnapshots.length - 1]?.aiProvider).toBe("ollama");

		// Button should still reflect Ollama's active in-flight test
		expect(container.textContent ?? "").toContain("Checking & Fetching Models...");

		// Now resolve Ollama's test and confirm it applies cleanly
		await act(async () => {
			ollamaDeferred.resolve({
				ok: true,
				message: "Connected to Ollama",
				models: ["llama3.2", "mistral"],
			});
		});
		await flushMicrotasks();

		expect(container.textContent ?? "").toContain("Connected to Ollama");
		expect(latestState.aiProvider).toBe("ollama");
		expect(container.textContent ?? "").toContain("Test & Refresh Models");
	});

	it("cancels pending auto-ping timers when switching providers", async () => {
		const scheduledTimers: Array<{ id: number; delay: number; fn: () => void; cleared: boolean }> =
			[];
		let nextTimerId = 1;
		const testCalls: string[] = [];

		happyWindow.setTimeout = ((fn: () => void, delay?: number) => {
			const entry = { id: nextTimerId++, delay: delay ?? 0, fn, cleared: false };
			scheduledTimers.push(entry);
			return entry.id;
		}) as unknown as typeof happyWindow.setTimeout;

		happyWindow.clearTimeout = ((id: number) => {
			const entry = scheduledTimers.find((t) => t.id === id);
			if (entry) entry.cleared = true;
		}) as unknown as typeof happyWindow.clearTimeout;

		const initial = ExtensionSettingsSchema.parse({
			aiProvider: "gemini",
		});

		function Harness() {
			const [settings, setSettings] = useState<ExtensionSettings>(initial);
			return (
				<AiProvidersView
					settings={settings}
					onSettingsChange={setSettings}
					onTestConnection={async (provider) => {
						testCalls.push(provider);
						return { ok: true, message: `Connected ${provider}` };
					}}
				/>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<Harness />);
		});

		// Type API key into Gemini (schedules 300ms save + 700ms auto-ping)
		const apiKeyInput = container.querySelector<HTMLInputElement>('input[type="password"]');
		expect(apiKeyInput).not.toBeNull();
		await act(async () => {
			if (apiKeyInput) setInputValue(happyWindow, apiKeyInput, "sk-gemini-123");
		});

		const autoPingTimer = scheduledTimers.find((t) => t.delay === 700);
		expect(autoPingTimer).toBeDefined();
		expect(autoPingTimer?.cleared).toBe(false);

		// Switch to Anthropic (requires API key, none set, so no new test should fire)
		const anthropicBtn = Array.from(
			container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"),
		).find((b) => b.textContent?.includes("Anthropic"));
		expect(anthropicBtn).toBeDefined();
		await act(async () => {
			anthropicBtn?.click();
		});
		await flushMicrotasks();

		// The 700ms Gemini auto-ping timer must have been cleared
		expect(autoPingTimer?.cleared).toBe(true);
		expect(testCalls).toEqual([]);
	});

	it("batches rapid typing into a single debounced write and flushes on blur, switch, or unmount", async () => {
		const scheduledTimers: Array<{ id: number; delay: number; fn: () => void; cleared: boolean }> =
			[];
		let nextTimerId = 1;
		const persistedSnapshots: ExtensionSettings[] = [];

		happyWindow.setTimeout = ((fn: () => void, delay?: number) => {
			const entry = { id: nextTimerId++, delay: delay ?? 0, fn, cleared: false };
			scheduledTimers.push(entry);
			return entry.id;
		}) as unknown as typeof happyWindow.setTimeout;

		happyWindow.clearTimeout = ((id: number) => {
			const entry = scheduledTimers.find((t) => t.id === id);
			if (entry) entry.cleared = true;
		}) as unknown as typeof happyWindow.clearTimeout;

		localStore.setSettings = async (next: ExtensionSettings) => {
			persistedSnapshots.push(next);
			return originalSetSettings(next);
		};

		const initial = ExtensionSettingsSchema.parse({
			aiProvider: "gemini",
		});

		function Harness() {
			const [settings, setSettings] = useState<ExtensionSettings>(initial);
			return (
				<AiProvidersView
					settings={settings}
					onSettingsChange={setSettings}
					onTestConnection={async () => ({ ok: true, message: "OK" })}
				/>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<Harness />);
		});

		const apiKeyInput = container.querySelector<HTMLInputElement>('input[type="password"]');
		expect(apiKeyInput).not.toBeNull();

		// Rapid typing should update input immediately without writing to storage yet
		await act(async () => {
			if (apiKeyInput) {
				setInputValue(happyWindow, apiKeyInput, "s");
				setInputValue(happyWindow, apiKeyInput, "sk");
				setInputValue(happyWindow, apiKeyInput, "sk-123");
			}
		});
		expect(apiKeyInput?.value).toBe("sk-123");
		expect(persistedSnapshots.length).toBe(0);

		const activeSaveTimers = scheduledTimers.filter((t) => t.delay === 300 && !t.cleared);
		expect(activeSaveTimers.length).toBe(1);

		// Firing the single 300ms debounce timer persists once with the final value
		await act(async () => {
			activeSaveTimers[0]?.fn();
		});
		await flushMicrotasks();
		expect(persistedSnapshots.length).toBe(1);
		expect(persistedSnapshots[0]?.apiKeys.gemini).toBe("sk-123");

		// Typing again and blurring flushes immediately without waiting for the 300ms timer
		await act(async () => {
			if (apiKeyInput) {
				setInputValue(happyWindow, apiKeyInput, "sk-12345");
			}
		});
		expect(persistedSnapshots.length).toBe(1);
		await act(async () => {
			apiKeyInput?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
		});
		await flushMicrotasks();
		expect(persistedSnapshots.length).toBe(2);
		expect(persistedSnapshots[1]?.apiKeys.gemini).toBe("sk-12345");

		// Typing again and switching provider flushes the typed key as part of the switch write
		await act(async () => {
			if (apiKeyInput) {
				setInputValue(happyWindow, apiKeyInput, "sk-12345-final");
			}
		});
		expect(persistedSnapshots.length).toBe(2);
		const anthropicBtn = Array.from(
			container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"),
		).find((b) => b.textContent?.includes("Anthropic"));
		await act(async () => {
			anthropicBtn?.click();
		});
		await flushMicrotasks();
		expect(persistedSnapshots.length).toBe(3);
		expect(persistedSnapshots[2]?.aiProvider).toBe("anthropic");
		expect(persistedSnapshots[2]?.apiKeys.gemini).toBe("sk-12345-final");

		// Typing into Anthropic API key and unmounting flushes pending write
		const anthropicKeyInput = container.querySelector<HTMLInputElement>('input[type="password"]');
		await act(async () => {
			if (anthropicKeyInput) {
				setInputValue(happyWindow, anthropicKeyInput, "sk-ant-unmount");
			}
		});
		expect(persistedSnapshots.length).toBe(3);
		await act(async () => {
			root?.unmount();
		});
		root = null;
		await flushMicrotasks();
		expect(persistedSnapshots.length).toBe(4);
		expect(persistedSnapshots[3]?.apiKeys.anthropic).toBe("sk-ant-unmount");
	});

	it("persists Combobox model changes immediately and syncs external settings updates when idle", async () => {
		const persistedSnapshots: ExtensionSettings[] = [];
		localStore.setSettings = async (next: ExtensionSettings) => {
			persistedSnapshots.push(next);
			return originalSetSettings(next);
		};

		const initial = ExtensionSettingsSchema.parse({
			aiProvider: "ollama",
			models: { ollama: "llama3.2" },
		});

		let setExternalSettings: ((next: ExtensionSettings) => void) | null = null;

		function Harness() {
			const [settings, setSettings] = useState<ExtensionSettings>(initial);
			setExternalSettings = setSettings;
			return (
				<AiProvidersView
					settings={settings}
					onSettingsChange={setSettings}
					onTestConnection={async () => ({
						ok: true,
						message: "Connected",
						models: ["llama3.2", "mistral"],
					})}
				/>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<Harness />);
		});

		// Trigger test to populate fetchedModels so <Combobox> renders
		const testBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
			b.textContent?.includes("Test & Refresh Models"),
		);
		await act(async () => {
			testBtn?.click();
		});
		await flushMicrotasks();

		const comboboxTrigger = container.querySelector<HTMLButtonElement>(
			'button[aria-haspopup="listbox"]',
		);
		expect(comboboxTrigger).not.toBeNull();

		// Selecting an option in <Combobox> saves immediately without debounce
		await act(async () => {
			comboboxTrigger?.click();
		});
		const mistralOption = Array.from(
			container.querySelectorAll<HTMLButtonElement>('[role="option"]'),
		).find((opt) => opt.textContent?.trim() === "mistral");
		expect(mistralOption).toBeDefined();
		await act(async () => {
			mistralOption?.click();
		});
		await flushMicrotasks();
		expect(persistedSnapshots.length).toBe(1);
		expect(persistedSnapshots[0]?.models.ollama).toBe("mistral");

		// External update (e.g., backup restore) re-syncs draft when no debounce timer is pending
		await act(async () => {
			setExternalSettings?.(
				ExtensionSettingsSchema.parse({
					aiProvider: "openai-compat",
					endpoints: { "openai-compat": "http://localhost:8080/v1" },
				}),
			);
		});
		const baseUrlInput = container.querySelector<HTMLInputElement>(
			`input[placeholder="${AI_PROVIDER_DEFAULTS["openai-compat"].defaultBaseUrl}"]`,
		);
		expect(baseUrlInput?.value).toBe("http://localhost:8080/v1");
	});

	it("ignores out-of-order settings reloads in DashboardApp chrome.storage.onChanged", async () => {
		const storageListeners: Array<
			(changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void
		> = [];

		(globalThis as Record<string, unknown>).chrome = {
			storage: {
				onChanged: {
					addListener: (fn: (typeof storageListeners)[number]) => storageListeners.push(fn),
					removeListener: (fn: (typeof storageListeners)[number]) => {
						const idx = storageListeners.indexOf(fn);
						if (idx >= 0) storageListeners.splice(idx, 1);
					},
				},
			},
		};

		await localStore.setProfile(CandidateProfileSchema.parse({}));
		await localStore.setDictionary(DictionaryStoreSchema.parse({}));
		await localStore.setHistory(HistoryStoreSchema.parse({}));
		await localStore.setSettings(
			ExtensionSettingsSchema.parse({
				aiProvider: "gemini",
				apiKeys: { gemini: "initial-key" },
			}),
		);

		root = createRootFn(container);
		await act(async () => {
			root?.render(<DashboardApp />);
		});
		await flushMicrotasks();

		const keyInput = container.querySelector<HTMLInputElement>('input[type="password"]');
		expect(keyInput?.value).toBe("initial-key");

		// Queue two out-of-order getSettings resolutions for two storage change events
		const slowOldRead = createDeferred<ExtensionSettings>();
		const fastNewRead = createDeferred<ExtensionSettings>();
		let readCount = 0;

		localStore.getSettings = () => {
			readCount += 1;
			return readCount === 1 ? slowOldRead.promise : fastNewRead.promise;
		};

		const changePayload = { [STORAGE_KEYS.settings]: { oldValue: {}, newValue: {} } };
		await act(async () => {
			for (const listener of storageListeners) {
				listener(changePayload, "local");
				listener(changePayload, "local");
			}
		});

		// Resolve newer read first
		await act(async () => {
			fastNewRead.resolve(
				ExtensionSettingsSchema.parse({
					aiProvider: "gemini",
					apiKeys: { gemini: "newer-key" },
				}),
			);
		});
		await flushMicrotasks();
		expect(container.querySelector<HTMLInputElement>('input[type="password"]')?.value).toBe(
			"newer-key",
		);

		// Resolve older read later; DashboardApp must ignore it
		await act(async () => {
			slowOldRead.resolve(
				ExtensionSettingsSchema.parse({
					aiProvider: "gemini",
					apiKeys: { gemini: "stale-older-key" },
				}),
			);
		});
		await flushMicrotasks();
		expect(container.querySelector<HTMLInputElement>('input[type="password"]')?.value).toBe(
			"newer-key",
		);
	});

	it("flushes pending debounced edits on manual test and merges auto-selected models into latest draft", async () => {
		const scheduledTimers: Array<{ id: number; delay: number; fn: () => void; cleared: boolean }> =
			[];
		let nextTimerId = 1;
		const persistedSnapshots: ExtensionSettings[] = [];
		const testedEndpoints: string[] = [];
		const testDeferred = createDeferred<AiTestConnectionResult>();

		happyWindow.setTimeout = ((fn: () => void, delay?: number) => {
			const entry = { id: nextTimerId++, delay: delay ?? 0, fn, cleared: false };
			scheduledTimers.push(entry);
			return entry.id;
		}) as unknown as typeof happyWindow.setTimeout;

		happyWindow.clearTimeout = ((id: number) => {
			const entry = scheduledTimers.find((t) => t.id === id);
			if (entry) entry.cleared = true;
		}) as unknown as typeof happyWindow.clearTimeout;

		localStore.setSettings = async (next: ExtensionSettings) => {
			persistedSnapshots.push(next);
			return originalSetSettings(next);
		};

		const initial = ExtensionSettingsSchema.parse({
			aiProvider: "ollama",
			endpoints: { ollama: "http://localhost:11434" },
			models: { ollama: "" },
		});

		function Harness() {
			const [settings, setSettings] = useState<ExtensionSettings>(initial);
			return (
				<AiProvidersView
					settings={settings}
					onSettingsChange={setSettings}
					onTestConnection={async (_provider, effective) => {
						testedEndpoints.push(effective.endpoints.ollama ?? "");
						return testDeferred.promise;
					}}
				/>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<Harness />);
		});

		const baseUrlInput = container.querySelector<HTMLInputElement>(
			'input[placeholder="http://localhost:11434"]',
		);
		expect(baseUrlInput).not.toBeNull();

		// Type a new Base URL (debounced, not persisted yet)
		await act(async () => {
			if (baseUrlInput) setInputValue(happyWindow, baseUrlInput, "http://127.0.0.1:11434");
		});
		expect(persistedSnapshots.length).toBe(0);

		// Click manual test button — should flush pending save and test with the typed Base URL
		const testBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
			b.textContent?.includes("Test & Refresh Models"),
		);
		await act(async () => {
			testBtn?.click();
		});
		await flushMicrotasks();

		expect(persistedSnapshots.length).toBe(1);
		expect(persistedSnapshots[0]?.endpoints.ollama).toBe("http://127.0.0.1:11434");
		// Mount-time auto-fetch runs for ollama (no API key required) with the initial URL,
		// followed by the manual test with the flushed edited Base URL.
		expect(testedEndpoints).toEqual(["http://localhost:11434", "http://127.0.0.1:11434"]);

		// While test is still in flight, edit Base URL again (without triggering auto-ping yet)
		await act(async () => {
			if (baseUrlInput) setInputValue(happyWindow, baseUrlInput, "http://127.0.0.1:22434");
		});

		// Resolve test with models list that triggers preferred model auto-selection
		await act(async () => {
			testDeferred.resolve({
				ok: true,
				message: "Connected",
				models: ["llama3.2", "qwen2.5"],
			});
		});
		await flushMicrotasks();

		// Auto-selected model must merge into latestSettingsRef, preserving the newer Base URL
		expect(persistedSnapshots[persistedSnapshots.length - 1]?.models.ollama).toBe("llama3.2");
		expect(persistedSnapshots[persistedSnapshots.length - 1]?.endpoints.ollama).toBe(
			"http://127.0.0.1:22434",
		);
	});

	it("persists canonical default models and base URLs from providerFactory when selecting providers", async () => {
		const persistedSnapshots: ExtensionSettings[] = [];
		localStore.setSettings = async (next: ExtensionSettings) => {
			persistedSnapshots.push(next);
			return originalSetSettings(next);
		};

		const initial = ExtensionSettingsSchema.parse({ aiProvider: "none" });

		function Harness() {
			const [settings, setSettings] = useState<ExtensionSettings>(initial);
			return (
				<AiProvidersView
					settings={settings}
					onSettingsChange={setSettings}
					onTestConnection={async () => ({ ok: true, message: "OK" })}
				/>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<Harness />);
		});

		const selectProviderCard = async (label: string) => {
			const btn = Array.from(
				container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"),
			).find((b) => b.textContent?.includes(label));
			expect(btn).toBeDefined();
			await act(async () => {
				btn?.click();
			});
			await flushMicrotasks();
		};

		// Gemini persists canonical gemini-2.5-flash and renders matching placeholder
		await selectProviderCard("Google Gemini");
		expect(persistedSnapshots[persistedSnapshots.length - 1]?.models.gemini).toBe(
			AI_PROVIDER_DEFAULTS.gemini.defaultModel,
		);
		expect(persistedSnapshots[persistedSnapshots.length - 1]?.models.gemini).toBe(
			"gemini-2.5-flash",
		);
		expect(
			container.querySelector<HTMLInputElement>(
				`input[placeholder="${AI_PROVIDER_DEFAULTS.gemini.defaultModel}"]`,
			),
		).not.toBeNull();

		// OpenRouter persists canonical google/gemini-2.5-flash and renders matching placeholder
		await selectProviderCard("OpenRouter");
		expect(persistedSnapshots[persistedSnapshots.length - 1]?.models.openrouter).toBe(
			AI_PROVIDER_DEFAULTS.openrouter.defaultModel,
		);
		expect(persistedSnapshots[persistedSnapshots.length - 1]?.models.openrouter).toBe(
			"google/gemini-2.5-flash",
		);
		expect(
			container.querySelector<HTMLInputElement>(
				`input[placeholder="${AI_PROVIDER_DEFAULTS.openrouter.defaultModel}"]`,
			),
		).not.toBeNull();

		// OpenAI-Compatible persists canonical model and aligned base URL
		await selectProviderCard("OpenAI-Compatible / LM Studio");
		expect(persistedSnapshots[persistedSnapshots.length - 1]?.models["openai-compat"]).toBe(
			AI_PROVIDER_DEFAULTS["openai-compat"].defaultModel,
		);
		expect(persistedSnapshots[persistedSnapshots.length - 1]?.endpoints["openai-compat"]).toBe(
			AI_PROVIDER_DEFAULTS["openai-compat"].defaultBaseUrl,
		);
		expect(
			container.querySelector<HTMLInputElement>(
				`input[placeholder="${AI_PROVIDER_DEFAULTS["openai-compat"].defaultBaseUrl}"]`,
			),
		).not.toBeNull();

		// Local Ollama persists canonical model and base URL
		await selectProviderCard("Local Ollama");
		expect(persistedSnapshots[persistedSnapshots.length - 1]?.models.ollama).toBe(
			AI_PROVIDER_DEFAULTS.ollama.defaultModel,
		);
		expect(persistedSnapshots[persistedSnapshots.length - 1]?.endpoints.ollama).toBe(
			AI_PROVIDER_DEFAULTS.ollama.defaultBaseUrl,
		);

		// Anthropic persists canonical model and does not write an editable endpoint
		await selectProviderCard("Anthropic");
		expect(persistedSnapshots[persistedSnapshots.length - 1]?.models.anthropic).toBe(
			AI_PROVIDER_DEFAULTS.anthropic.defaultModel,
		);
		expect(persistedSnapshots[persistedSnapshots.length - 1]?.endpoints.anthropic).toBeUndefined();
	});
});

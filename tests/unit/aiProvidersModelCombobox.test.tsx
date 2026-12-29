import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { Combobox } from "../../src/components/ui";
import { type ExtensionSettings, ExtensionSettingsSchema } from "../../src/core/schema";
import { localStore } from "../../src/core/storage";
import { CountrySelect } from "../../src/features/aggregator/components/CountrySelect";
import { AiProvidersView } from "../../src/features/ai/components/AiProvidersView";
import {
	MODEL_CATALOG_CACHE_STORAGE_KEY,
	MODEL_CATALOG_CACHE_TTL_MS,
	clearModelCatalogCache,
	setCachedModelCatalog,
} from "../../src/features/ai/modelCatalogCache";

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

function dispatchKey(
	target: Element,
	key: string,
	extra?: Partial<KeyboardEventInit>,
): KeyboardEvent {
	const event = new KeyboardEvent("keydown", {
		key,
		bubbles: true,
		cancelable: true,
		...extra,
	});
	target.dispatchEvent(event);
	return event;
}

function buildOpenRouterCatalog(): string[] {
	const pinned = [
		"google/gemini-2.5-flash",
		"anthropic/claude-sonnet-4",
		"anthropic/claude-3.7-sonnet",
		"anthropic/claude-3.5-sonnet",
	];
	const generated = Array.from(
		{ length: 150 - pinned.length },
		(_, idx) => `vendor-${idx + 1}/model-${idx + 1}`,
	);
	return [...pinned, ...generated];
}

describe("AiProvidersView model preservation, custom Combobox, and 100% Local mode", () => {
	let happyWindow: Window;
	let container: HTMLDivElement;
	let root: Root | null = null;
	let createRootFn: typeof import("react-dom/client").createRoot;

	const originalSetSettings = localStore.setSettings.bind(localStore);

	const originalGlobals = {
		window: globalThis.window,
		document: globalThis.document,
		navigator: globalThis.navigator,
		Element: globalThis.Element,
		HTMLElement: globalThis.HTMLElement,
		HTMLInputElement: globalThis.HTMLInputElement,
		Event: globalThis.Event,
		KeyboardEvent: globalThis.KeyboardEvent,
		FocusEvent: globalThis.FocusEvent,
		MouseEvent: globalThis.MouseEvent,
		matchMedia: globalThis.matchMedia,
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
			Event: happyWindow.Event,
			KeyboardEvent: happyWindow.KeyboardEvent,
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
		clearModelCatalogCache();
		localStore.setSettings = originalSetSettings;
		await localStore.clear();
		await happyWindow.close();
		Object.assign(globalThis, originalGlobals);
	});

	it("preserves an unlisted non-empty saved model ID on ping, shows amber warning banner, and switches on explicit confirmation", async () => {
		const catalog = buildOpenRouterCatalog();
		const persistedSnapshots: ExtensionSettings[] = [];
		localStore.setSettings = async (next: ExtensionSettings) => {
			persistedSnapshots.push(next);
			return originalSetSettings(next);
		};

		const initial = ExtensionSettingsSchema.parse({
			aiProvider: "openrouter",
			apiKeys: { openrouter: "sk-or-test" },
			models: { openrouter: "anthropic/claude-sonnet-4:beta" },
		});
		await originalSetSettings(initial);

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
					onTestConnection={async () => ({
						ok: true,
						message: "Connected — 150 OpenRouter models loaded",
						models: catalog,
					})}
				/>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<Harness />);
		});

		const testBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
			b.textContent?.includes("Test & Refresh Models"),
		);
		expect(testBtn).toBeDefined();
		await act(async () => {
			testBtn?.click();
		});
		await flushMicrotasks();

		// Unlisted saved model must NOT be overwritten in state or localStore
		expect(latestState.models.openrouter).toBe("anthropic/claude-sonnet-4:beta");
		expect(persistedSnapshots.length).toBe(0);
		const storedBeforeSwitch = await localStore.getSettings();
		expect(storedBeforeSwitch.models.openrouter).toBe("anthropic/claude-sonnet-4:beta");

		// Amber warning banner must be visible with Switch to recommended button
		const warningBanner = container.querySelector('[role="status"]');
		expect(warningBanner).not.toBeNull();
		expect(warningBanner?.textContent ?? "").toContain("anthropic/claude-sonnet-4:beta");
		expect(warningBanner?.textContent ?? "").toContain("was not found in the fetched catalog");

		const switchBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
			(b) => b.textContent?.includes("Switch to recommended"),
		);
		expect(switchBtn).toBeDefined();
		expect(switchBtn?.textContent ?? "").toContain("google/gemini-2.5-flash");

		// Clicking Switch to recommended updates state, persists immediately, and clears warning
		await act(async () => {
			switchBtn?.click();
		});
		await flushMicrotasks();

		expect(latestState.models.openrouter).toBe("google/gemini-2.5-flash");
		expect(persistedSnapshots.length).toBe(1);
		expect(persistedSnapshots[0]?.models.openrouter).toBe("google/gemini-2.5-flash");
		const storedAfterSwitch = await localStore.getSettings();
		expect(storedAfterSwitch.models.openrouter).toBe("google/gemini-2.5-flash");
		expect(container.textContent).not.toContain("was not found in the fetched catalog");
		const remainingStatuses = Array.from(container.querySelectorAll('[role="status"]'));
		expect(
			remainingStatuses.some((el) =>
				(el.textContent ?? "").includes("was not found in the fetched catalog"),
			),
		).toBe(false);
	});

	it("filters 150 OpenRouter models in the searchable Combobox and commits custom model IDs via click or Enter", async () => {
		const catalog = buildOpenRouterCatalog();
		const persistedSnapshots: ExtensionSettings[] = [];
		localStore.setSettings = async (next: ExtensionSettings) => {
			persistedSnapshots.push(next);
			return originalSetSettings(next);
		};

		const initial = ExtensionSettingsSchema.parse({
			aiProvider: "openrouter",
			apiKeys: { openrouter: "sk-or-test" },
			models: { openrouter: "google/gemini-2.5-flash" },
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
					onTestConnection={async () => ({
						ok: true,
						message: "Connected",
						models: catalog,
					})}
				/>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<Harness />);
		});

		// Fetch 150 models
		const testBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
			b.textContent?.includes("Test & Refresh Models"),
		);
		await act(async () => {
			testBtn?.click();
		});
		await flushMicrotasks();

		const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]');
		expect(trigger).not.toBeNull();
		expect(container.textContent ?? "").toContain("Model (150 available)");

		// Open combobox and type "claude-sonnet"
		await act(async () => {
			trigger?.click();
		});
		const searchInput = container.querySelector<HTMLInputElement>('input[role="combobox"]');
		expect(searchInput).not.toBeNull();
		expect(container.textContent ?? "").toContain("150 of 150 models");

		await act(async () => {
			if (searchInput) setInputValue(happyWindow, searchInput, "claude-sonnet");
		});

		// Shows 3 matching catalog models + 1 inline custom option = 4 role="option" elements
		expect(container.textContent ?? "").toContain("3 of 150 models");
		const optionsAfterFilter = Array.from(
			container.querySelectorAll<HTMLButtonElement>('[role="option"]'),
		);
		expect(optionsAfterFilter.length).toBe(4);
		expect(optionsAfterFilter[3]?.textContent ?? "").toContain('Use custom model "claude-sonnet"');

		// Typing an exact catalog model ID hides the custom option
		await act(async () => {
			if (searchInput) setInputValue(happyWindow, searchInput, "anthropic/claude-sonnet-4");
		});
		const exactOptions = Array.from(
			container.querySelectorAll<HTMLButtonElement>('[role="option"]'),
		);
		expect(exactOptions.length).toBe(1);
		expect(exactOptions[0]?.textContent?.trim()).toBe("anthropic/claude-sonnet-4");

		// Typing an unlisted custom model ID and pressing Enter commits it immediately
		await act(async () => {
			if (searchInput) setInputValue(happyWindow, searchInput, "anthropic/claude-sonnet-4:beta");
		});
		expect(container.textContent ?? "").toContain("0 of 150 models");
		const customOnlyOptions = Array.from(
			container.querySelectorAll<HTMLButtonElement>('[role="option"]'),
		);
		expect(customOnlyOptions.length).toBe(1);
		expect(customOnlyOptions[0]?.textContent ?? "").toContain(
			'Use custom model "anthropic/claude-sonnet-4:beta"',
		);

		await act(async () => {
			if (searchInput) dispatchKey(searchInput, "Enter");
		});
		await flushMicrotasks();

		expect(latestState.models.openrouter).toBe("anthropic/claude-sonnet-4:beta");
		expect(persistedSnapshots[persistedSnapshots.length - 1]?.models.openrouter).toBe(
			"anthropic/claude-sonnet-4:beta",
		);
		expect(document.activeElement).toBe(trigger);

		// Re-open and commit another custom model via click when matches also exist
		await act(async () => {
			trigger?.click();
		});
		const searchInput2 = container.querySelector<HTMLInputElement>('input[role="combobox"]');
		await act(async () => {
			if (searchInput2) setInputValue(happyWindow, searchInput2, "claude-sonnet");
		});
		const customRow = Array.from(
			container.querySelectorAll<HTMLButtonElement>('[role="option"]'),
		).find((opt) => opt.textContent?.includes('Use custom model "claude-sonnet"'));
		expect(customRow).toBeDefined();
		await act(async () => {
			customRow?.click();
		});
		await flushMicrotasks();

		expect(latestState.models.openrouter).toBe("claude-sonnet");
		expect(persistedSnapshots[persistedSnapshots.length - 1]?.models.openrouter).toBe(
			"claude-sonnet",
		);
	});

	it("preserves WAI-ARIA 1.2 keyboard navigation across catalog options and inline custom option in Combobox", async () => {
		let committed = "";

		function Harness() {
			const [val, setVal] = useState("alpha");
			return (
				<Combobox
					label="Model"
					value={val}
					onChange={(next) => {
						committed = next;
						setVal(next);
					}}
					options={[
						{ value: "alpha-1", label: "alpha-1" },
						{ value: "alpha-2", label: "alpha-2" },
					]}
					allowCustomValue
					customValueLabel={(q) => `Use custom model "${q}"`}
					matchCountLabel={(m, t) => `${m} of ${t} models`}
					monospace
					fullWidthPopover
					clearable={false}
				/>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<Harness />);
		});

		const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]');
		expect(trigger).not.toBeNull();

		await act(async () => {
			trigger?.click();
		});

		const input = container.querySelector<HTMLInputElement>('input[role="combobox"]');
		expect(input).not.toBeNull();
		expect(document.activeElement).toBe(input);

		await act(async () => {
			if (input) setInputValue(happyWindow, input, "alpha");
		});

		const options = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="option"]'));
		expect(options.length).toBe(3);

		// Active starts at 0 ("alpha-1")
		expect(input?.getAttribute("aria-activedescendant")).toBe(options[0]?.id ?? null);

		// End jumps to the custom option at index 2
		await act(async () => {
			if (input) dispatchKey(input, "End");
		});
		expect(input?.getAttribute("aria-activedescendant")).toBe(options[2]?.id ?? null);

		// Home jumps back to index 0
		await act(async () => {
			if (input) dispatchKey(input, "Home");
		});
		expect(input?.getAttribute("aria-activedescendant")).toBe(options[0]?.id ?? null);

		// ArrowDown twice moves to custom option, then Enter commits "alpha"
		await act(async () => {
			if (input) {
				dispatchKey(input, "ArrowDown");
				dispatchKey(input, "ArrowDown");
			}
		});
		expect(input?.getAttribute("aria-activedescendant")).toBe(options[2]?.id ?? null);

		await act(async () => {
			if (input) dispatchKey(input, "Enter");
		});
		expect(committed).toBe("alpha");
		expect(document.activeElement).toBe(trigger);

		// Escape closes popover and restores focus to trigger
		await act(async () => {
			trigger?.click();
		});
		const input2 = container.querySelector<HTMLInputElement>('input[role="combobox"]');
		await act(async () => {
			if (input2) dispatchKey(input2, "Escape");
		});
		expect(trigger?.getAttribute("aria-expanded")).toBe("false");
		expect(document.activeElement).toBe(trigger);
	});

	it("renders the 100% Local mode status card when activeProvider is none and after clicking Disable AI", async () => {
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

		// Initially renders 100% Local mode card
		const initialText = container.textContent ?? "";
		expect(initialText).toContain("100% Local mode");
		expect(initialText).toContain("Deterministic autofill");
		expect(initialText).toContain("Resume Vault");
		expect(initialText).toContain("Dictionary");
		expect(initialText).toContain("History");
		expect(initialText).toContain("Ask Pipo");

		// Selecting a provider hides the 100% Local mode card and shows configuration
		const openRouterBtn = Array.from(
			container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"),
		).find((b) => b.textContent?.includes("OpenRouter"));
		expect(openRouterBtn).toBeDefined();
		await act(async () => {
			openRouterBtn?.click();
		});
		await flushMicrotasks();

		expect(container.textContent ?? "").toContain("OpenRouter Configuration");
		expect(container.textContent ?? "").not.toContain("PipoApply works without an API key");

		// Clicking Disable AI brings back the 100% Local mode status card
		const disableBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
			(b) => b.textContent?.trim() === "Disable AI",
		);
		expect(disableBtn).toBeDefined();
		await act(async () => {
			disableBtn?.click();
		});
		await flushMicrotasks();

		expect(container.textContent ?? "").toContain("100% Local mode");
		expect(container.textContent ?? "").toContain("PipoApply works without an API key");
	});

	it("hydrates cached catalogs immediately across unmount/remount and quietly refreshes stale entries while preserving custom models", async () => {
		const catalog = buildOpenRouterCatalog();
		let fetchCount = 0;

		const initial = ExtensionSettingsSchema.parse({
			aiProvider: "openrouter",
			apiKeys: { openrouter: "sk-or-secret-never-cache" },
			models: { openrouter: "anthropic/claude-sonnet-4:beta" },
		});

		function Harness({ showAi }: { showAi: boolean }) {
			const [settings, setSettings] = useState<ExtensionSettings>(initial);
			if (!showAi) {
				return <div>Profile Section</div>;
			}
			return (
				<AiProvidersView
					settings={settings}
					onSettingsChange={setSettings}
					onTestConnection={async () => {
						fetchCount += 1;
						return {
							ok: true,
							message: "Connected",
							models: catalog,
						};
					}}
				/>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<Harness showAi />);
		});
		await flushMicrotasks();

		// Mount auto-fetch populated the Combobox and cached it without storing the API key
		expect(fetchCount).toBe(1);
		expect(container.querySelector('button[aria-haspopup="listbox"]')).not.toBeNull();
		expect(container.textContent ?? "").toContain("Model (150 available)");
		const rawCache = happyWindow.sessionStorage.getItem(MODEL_CATALOG_CACHE_STORAGE_KEY) ?? "";
		expect(rawCache).toContain("google/gemini-2.5-flash");
		expect(rawCache).not.toContain("sk-or-secret-never-cache");

		// Navigate away (unmount AiProvidersView) and back (remount)
		await act(async () => {
			root?.render(<Harness showAi={false} />);
		});
		expect(container.textContent ?? "").toContain("Profile Section");

		await act(async () => {
			root?.render(<Harness showAi />);
		});

		// Hydrated synchronously from fresh session cache with no extra network call
		expect(container.querySelector('button[aria-haspopup="listbox"]')).not.toBeNull();
		expect(container.textContent ?? "").toContain("Model (150 available)");
		expect(fetchCount).toBe(1);

		// Simulate a stale cache entry and verify immediate hydration + quiet background sync
		let resolveStaleSync: ((val: { ok: boolean; models: string[] }) => void) | null = null;
		setCachedModelCatalog(
			"openrouter",
			"",
			catalog,
			Date.now() - MODEL_CATALOG_CACHE_TTL_MS - 1000,
		);

		await act(async () => {
			root?.render(
				<AiProvidersView
					key="stale-remount"
					settings={initial}
					onSettingsChange={() => {}}
					onTestConnection={() =>
						new Promise((resolve) => {
							fetchCount += 1;
							resolveStaleSync = resolve;
						})
					}
				/>,
			);
		});

		// Combobox is immediately visible with Cached · Syncing... status and amber banner preserved
		expect(container.querySelector('button[aria-haspopup="listbox"]')).not.toBeNull();
		expect(container.textContent ?? "").toContain("Cached · Syncing...");
		expect(container.querySelector('[role="status"]')?.textContent ?? "").toContain(
			"anthropic/claude-sonnet-4:beta",
		);
		expect(fetchCount).toBe(2);

		await act(async () => {
			resolveStaleSync?.({ ok: true, models: catalog });
		});
		await flushMicrotasks();

		expect(container.textContent ?? "").not.toContain("Cached · Syncing...");
		expect(container.querySelector('[role="status"]')?.textContent ?? "").toContain(
			"anthropic/claude-sonnet-4:beta",
		);
	});

	it("auto-fetches on mount for local providers without an API key and shows empty-state helper text when unconfigured", async () => {
		const unconfigured = ExtensionSettingsSchema.parse({
			aiProvider: "openrouter",
			apiKeys: { openrouter: "" },
		});

		let openRouterFetches = 0;
		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<AiProvidersView
					settings={unconfigured}
					onSettingsChange={() => {}}
					onTestConnection={async () => {
						openRouterFetches += 1;
						return { ok: true, models: ["google/gemini-2.5-flash"] };
					}}
				/>,
			);
		});
		await flushMicrotasks();

		// No auto-fetch when API key is missing; fallback input shows helper text and Refresh models link
		expect(openRouterFetches).toBe(0);
		expect(container.querySelector('button[aria-haspopup="listbox"]')).toBeNull();
		expect(container.textContent ?? "").toContain(
			"Click Test & Refresh Models to load the searchable model catalog.",
		);
		expect(container.textContent ?? "").toContain("Refresh models");

		// Local Ollama requires no API key, so mounting with an empty cache auto-fetches and upgrades to Combobox
		let ollamaFetches = 0;
		const ollamaSettings = ExtensionSettingsSchema.parse({
			aiProvider: "ollama",
			endpoints: { ollama: "http://localhost:11434" },
			models: { ollama: "llama3.2" },
		});

		await act(async () => {
			root?.render(
				<AiProvidersView
					key="ollama-mount"
					settings={ollamaSettings}
					onSettingsChange={() => {}}
					onTestConnection={async () => {
						ollamaFetches += 1;
						return { ok: true, models: ["llama3.2", "qwen2.5:14b"] };
					}}
				/>,
			);
		});
		await flushMicrotasks();

		expect(ollamaFetches).toBe(1);
		expect(container.querySelector('button[aria-haspopup="listbox"]')).not.toBeNull();
		expect(container.textContent ?? "").toContain("Model (2 available)");
	});

	it("invalidates cached provider catalogs when API key or Base URL changes", async () => {
		const initial = ExtensionSettingsSchema.parse({
			aiProvider: "ollama",
			endpoints: { ollama: "http://localhost:11434" },
			models: { ollama: "llama3.2" },
		});
		setCachedModelCatalog("ollama", "http://localhost:11434", ["llama3.2", "mistral"]);

		function Harness() {
			const [settings, setSettings] = useState<ExtensionSettings>(initial);
			return (
				<AiProvidersView
					settings={settings}
					onSettingsChange={setSettings}
					onTestConnection={async () => ({
						ok: true,
						models: ["llama3.2", "mistral"],
					})}
				/>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<Harness />);
		});

		// Hydrated from cache
		expect(container.querySelector('button[aria-haspopup="listbox"]')).not.toBeNull();

		// Changing Base URL invalidates the cached catalog
		const baseUrlInput = container.querySelector<HTMLInputElement>(
			'input[placeholder="http://localhost:11434"]',
		);
		expect(baseUrlInput).not.toBeNull();
		await act(async () => {
			if (baseUrlInput) setInputValue(happyWindow, baseUrlInput, "http://127.0.0.1:11434");
		});

		expect(container.querySelector('button[aria-haspopup="listbox"]')).toBeNull();
		const rawCache = happyWindow.sessionStorage.getItem(MODEL_CATALOG_CACHE_STORAGE_KEY);
		expect(rawCache).toBeNull();
	});

	it("pre-fills and selects unlisted custom model IDs on open for in-place editing, while keeping listed models empty", async () => {
		const catalog = [
			{ value: "google/gemini-2.5-flash", label: "google/gemini-2.5-flash" },
			{ value: "anthropic/claude-sonnet-4", label: "anthropic/claude-sonnet-4" },
		];
		let committed = "";

		function Harness({ initialVal }: { initialVal: string }) {
			const [val, setVal] = useState(initialVal);
			return (
				<Combobox
					label="Model (2 available)"
					value={val}
					onChange={(next) => {
						committed = next;
						setVal(next);
					}}
					options={catalog}
					allowCustomValue
					customValueLabel={(q) => `Use custom model "${q}"`}
					footerHint="Enter to apply · Esc or Tab to close"
					clearable={false}
				/>
			);
		}

		// 1. Unlisted custom model ID pre-fills and selects text on open
		root = createRootFn(container);
		await act(async () => {
			root?.render(<Harness initialVal="anthropic/claude-sonnet-4:beta" />);
		});

		const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]');
		await act(async () => {
			trigger?.click();
		});

		const input = container.querySelector<HTMLInputElement>('input[role="combobox"]');
		expect(input).not.toBeNull();
		expect(input?.value).toBe("anthropic/claude-sonnet-4:beta");
		expect(input?.selectionStart).toBe(0);
		expect(input?.selectionEnd).toBe("anthropic/claude-sonnet-4:beta".length);
		expect(container.textContent ?? "").toContain("Enter to apply · Esc or Tab to close");

		// Edit suffix in place and press Enter
		await act(async () => {
			if (input) setInputValue(happyWindow, input, "anthropic/claude-sonnet-4:rc2");
		});
		await act(async () => {
			if (input) dispatchKey(input, "Enter");
		});
		expect(committed).toBe("anthropic/claude-sonnet-4:rc2");

		// 2. Listed catalog model opens with an empty search input
		await act(async () => {
			root?.render(<Harness key="listed" initialVal="google/gemini-2.5-flash" />);
		});
		const trigger2 = container.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]');
		await act(async () => {
			trigger2?.click();
		});
		const input2 = container.querySelector<HTMLInputElement>('input[role="combobox"]');
		expect(input2?.value).toBe("");
	});

	it("closes Combobox on Tab, Shift+Tab (without preventDefault), and container blur in both AiProvidersView and CountrySelect", async () => {
		const catalog = buildOpenRouterCatalog();
		const initial = ExtensionSettingsSchema.parse({
			aiProvider: "openrouter",
			apiKeys: { openrouter: "sk-or-test" },
			models: { openrouter: "google/gemini-2.5-flash" },
		});
		setCachedModelCatalog("openrouter", "", catalog);

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<div>
					<AiProvidersView
						settings={initial}
						onSettingsChange={() => {}}
						onTestConnection={async () => ({ ok: true, models: catalog })}
					/>
					<CountrySelect value="" onChange={() => {}} label="Country" />
					<button type="button" id="outside-focus-target">
						Outside Control
					</button>
				</div>,
			);
		});

		const triggers = Array.from(
			container.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="listbox"]'),
		);
		expect(triggers.length).toBe(2);
		const [aiTrigger, countryTrigger] = triggers;
		const outsideBtn = container.querySelector<HTMLButtonElement>("#outside-focus-target");
		expect(outsideBtn).not.toBeNull();

		// 1. AiProvidersView Combobox: Tab closes without preventDefault()
		await act(async () => {
			aiTrigger?.click();
		});
		expect(aiTrigger?.getAttribute("aria-expanded")).toBe("true");
		const aiSearch = container.querySelector<HTMLInputElement>('input[role="combobox"]');
		expect(aiSearch).not.toBeNull();

		let tabEvent: KeyboardEvent | null = null;
		await act(async () => {
			if (aiSearch) tabEvent = dispatchKey(aiSearch, "Tab");
		});
		expect((tabEvent as KeyboardEvent | null)?.defaultPrevented).toBe(false);
		expect(aiTrigger?.getAttribute("aria-expanded")).toBe("false");

		// 2. AiProvidersView Combobox: Shift+Tab closes without preventDefault()
		await act(async () => {
			aiTrigger?.click();
		});
		const aiSearch2 = container.querySelector<HTMLInputElement>('input[role="combobox"]');
		let shiftTabEvent: KeyboardEvent | null = null;
		await act(async () => {
			if (aiSearch2) shiftTabEvent = dispatchKey(aiSearch2, "Tab", { shiftKey: true });
		});
		expect((shiftTabEvent as KeyboardEvent | null)?.defaultPrevented).toBe(false);
		expect(aiTrigger?.getAttribute("aria-expanded")).toBe("false");

		// 3. CountrySelect Combobox: Tab closes without preventDefault()
		await act(async () => {
			countryTrigger?.click();
		});
		expect(countryTrigger?.getAttribute("aria-expanded")).toBe("true");
		const countrySearch = container.querySelector<HTMLInputElement>('input[role="combobox"]');
		expect(countrySearch).not.toBeNull();

		let countryTabEvent: KeyboardEvent | null = null;
		await act(async () => {
			if (countrySearch) countryTabEvent = dispatchKey(countrySearch, "Tab");
		});
		expect((countryTabEvent as KeyboardEvent | null)?.defaultPrevented).toBe(false);
		expect(countryTrigger?.getAttribute("aria-expanded")).toBe("false");

		// 4. CountrySelect Combobox: container blur (focus moving outside) closes popover
		await act(async () => {
			countryTrigger?.click();
		});
		expect(countryTrigger?.getAttribute("aria-expanded")).toBe("true");
		const countrySearch2 = container.querySelector<HTMLInputElement>('input[role="combobox"]');
		await act(async () => {
			countrySearch2?.dispatchEvent(
				new FocusEvent("focusout", { bubbles: true, relatedTarget: outsideBtn }),
			);
		});
		expect(countryTrigger?.getAttribute("aria-expanded")).toBe("false");
	});

	it("exposes composite accessible naming on unlabeled CountrySelect, conditional aria-controls, and compliant border classes", async () => {
		function Harness() {
			const [country, setCountry] = useState("");
			return <CountrySelect value={country} onChange={setCountry} />;
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<Harness />);
		});

		const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]');
		expect(trigger).not.toBeNull();

		// Trigger must not override visible selected text with aria-label
		expect(trigger?.getAttribute("aria-label")).toBeNull();

		// Composite aria-labelledby references sr-only "Filter by country" + visible value span
		const labelledBy = trigger?.getAttribute("aria-labelledby") ?? "";
		const [labelId, valueId] = labelledBy.split(" ");
		expect(labelId).toBeTruthy();
		expect(valueId).toBeTruthy();

		const hiddenLabel = labelId ? document.getElementById(labelId) : null;
		const valueSpan = valueId ? document.getElementById(valueId) : null;
		expect(hiddenLabel?.classList.contains("sr-only")).toBe(true);
		expect(hiddenLabel?.textContent?.trim()).toBe("Filter by country");
		expect(valueSpan?.textContent?.trim()).toBe("Any Country");

		// Closed trigger omits aria-controls and listbox is unmounted
		expect(trigger?.getAttribute("aria-expanded")).toBe("false");
		expect(trigger?.getAttribute("aria-controls")).toBeNull();
		expect(container.querySelector('[role="listbox"]')).toBeNull();

		// Trigger container uses border-border-strong for SC 1.4.11 contrast
		const triggerWrapper = trigger?.parentElement;
		expect(triggerWrapper?.classList.contains("border-border-strong")).toBe(true);
		expect(triggerWrapper?.classList.contains("border-border")).toBe(false);

		// Open trigger binds aria-controls to mounted listboxId
		await act(async () => {
			trigger?.click();
		});
		const listbox = container.querySelector<HTMLElement>('[role="listbox"]');
		expect(listbox).not.toBeNull();
		expect(trigger?.getAttribute("aria-expanded")).toBe("true");
		expect(trigger?.getAttribute("aria-controls")).toBe(listbox?.id ?? null);

		// Search input also uses border-border-strong
		const searchInput = container.querySelector<HTMLInputElement>('input[role="combobox"]');
		expect(searchInput?.classList.contains("border-border-strong")).toBe(true);
		expect(searchInput?.classList.contains("border-border")).toBe(false);

		// Selecting a country updates the visible value span and removes aria-controls on close
		await act(async () => {
			if (searchInput) setInputValue(happyWindow, searchInput, "USA");
		});
		const usOption = Array.from(
			container.querySelectorAll<HTMLButtonElement>('[role="option"]'),
		).find((opt) => opt.textContent?.includes("United States"));
		expect(usOption).toBeDefined();
		await act(async () => {
			usOption?.click();
		});
		expect(valueSpan?.textContent?.trim()).toBe("United States");
		expect(trigger?.getAttribute("aria-expanded")).toBe("false");
		expect(trigger?.getAttribute("aria-controls")).toBeNull();
	});

	it("keeps custom role=option buttons as direct listbox children, announces match counts via role=status, and uses compliant selected-option classes", async () => {
		const catalog = buildOpenRouterCatalog();
		const initial = ExtensionSettingsSchema.parse({
			aiProvider: "openrouter",
			apiKeys: { openrouter: "sk-or-test" },
			models: { openrouter: "google/gemini-2.5-flash" },
		});
		setCachedModelCatalog("openrouter", "", catalog);

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<AiProvidersView
					settings={initial}
					onSettingsChange={() => {}}
					onTestConnection={async () => ({ ok: true, models: catalog })}
				/>,
			);
		});

		const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]');
		expect(trigger).not.toBeNull();
		expect(trigger?.getAttribute("aria-controls")).toBeNull();

		await act(async () => {
			trigger?.click();
		});

		const listbox = container.querySelector<HTMLElement>('[role="listbox"]');
		expect(listbox).not.toBeNull();
		expect(trigger?.getAttribute("aria-controls")).toBe(listbox?.id ?? null);

		// Selected option contrast: active selected uses bg-brand/20 + text-brand-hover, resting selected uses bg-brand-soft + text-brand
		const initialOptions = Array.from(
			listbox?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [],
		);
		const selectedOption = initialOptions.find(
			(opt) => opt.getAttribute("aria-selected") === "true",
		);
		expect(selectedOption).toBeDefined();
		expect(selectedOption?.className ?? "").toContain("bg-brand/20");
		expect(selectedOption?.className ?? "").toContain("text-brand-hover");

		const searchInput = container.querySelector<HTMLInputElement>('input[role="combobox"]');
		expect(searchInput).not.toBeNull();
		await act(async () => {
			if (searchInput) dispatchKey(searchInput, "ArrowDown");
		});
		expect(selectedOption?.className ?? "").toContain("bg-brand-soft");
		expect(selectedOption?.className ?? "").toContain("text-brand");
		expect(selectedOption?.className ?? "").not.toContain("bg-brand/15");

		// Match count indicator is a polite atomic status live region
		const matchStatus = Array.from(container.querySelectorAll<HTMLElement>('[role="status"]')).find(
			(el) => el.textContent?.includes("of 150 models"),
		);
		expect(matchStatus).toBeDefined();
		expect(matchStatus?.getAttribute("aria-live")).toBe("polite");
		expect(matchStatus?.getAttribute("aria-atomic")).toBe("true");
		expect(matchStatus?.textContent?.trim()).toBe("150 of 150 models");

		// Enter a query with both catalog matches and custom option: every child of listbox is role="option" or role="none"
		await act(async () => {
			if (searchInput) setInputValue(happyWindow, searchInput, "claude-sonnet");
		});
		expect(matchStatus?.textContent?.trim()).toBe("3 of 150 models");
		const childrenWithMatches = Array.from(listbox?.children ?? []);
		expect(childrenWithMatches.length).toBe(5); // 3 options + 1 role="none" divider + 1 custom option
		for (const child of childrenWithMatches) {
			const role = child.getAttribute("role");
			expect(role === "option" || role === "none").toBe(true);
		}
		const customOptionWithMatches = childrenWithMatches[childrenWithMatches.length - 1];
		expect(customOptionWithMatches?.getAttribute("role")).toBe("option");
		expect(customOptionWithMatches?.parentElement).toBe(listbox);
		expect(customOptionWithMatches?.textContent ?? "").toContain(
			'Use custom model "claude-sonnet"',
		);

		// Enter a non-matching custom query: no divider needed, custom option is the sole direct child
		await act(async () => {
			if (searchInput) setInputValue(happyWindow, searchInput, "custom/unlisted-model-v9");
		});
		expect(matchStatus?.textContent?.trim()).toBe("0 of 150 models");
		const childrenWithoutMatches = Array.from(listbox?.children ?? []);
		expect(childrenWithoutMatches.length).toBe(1);
		expect(childrenWithoutMatches[0]?.getAttribute("role")).toBe("option");
		expect(childrenWithoutMatches[0]?.parentElement).toBe(listbox);
	});
});

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { Combobox } from "../../src/components/ui";
import { type ExtensionSettings, ExtensionSettingsSchema } from "../../src/core/schema";
import { localStore } from "../../src/core/storage";
import { AiProvidersView } from "../../src/features/ai/components/AiProvidersView";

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

function dispatchKey(target: Element, key: string): void {
	target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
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
		expect(container.querySelector('[role="status"]')).toBeNull();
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
});

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { PrivacyBadge } from "../../src/components/common";
import { Button, Switch } from "../../src/components/ui";
import { DetectedFieldSchema, ExtensionSettingsSchema } from "../../src/core/schema";
import { FieldAssistantCard } from "../../src/entrypoints/sidepanel/FieldAssistantCard";
import { SettingsView } from "../../src/features/settings/components/SettingsView";
import { ResumeUploadDropzone } from "../../src/features/vault/components/ResumeUploadDropzone";

function parseHexToRgb(hex: string): [number, number, number] {
	const clean = hex.trim().replace(/^#/, "");
	const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
	const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
	const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
	return [r, g, b];
}

function relativeLuminance(hex: string): number {
	const [r, g, b] = parseHexToRgb(hex).map((c) =>
		c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
	) as [number, number, number];
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(hexA: string, hexB: string): number {
	const lumA = relativeLuminance(hexA);
	const lumB = relativeLuminance(hexB);
	const lighter = Math.max(lumA, lumB);
	const darker = Math.min(lumA, lumB);
	return (lighter + 0.05) / (darker + 0.05);
}

function extractCssVars(cssBlock: string): Record<string, string> {
	const vars: Record<string, string> = {};
	for (const match of cssBlock.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
		const key = match[1];
		const value = match[2];
		if (key && value) {
			vars[key] = value.trim();
		}
	}
	return vars;
}

function requireToken(vars: Record<string, string>, name: string): string {
	const value = vars[name];
	if (!value) {
		throw new Error(`Missing CSS token: ${name}`);
	}
	return value;
}

describe("Design tokens WCAG AA contrast & overlay CSS parity", () => {
	const tokensCss = readFileSync(resolve(process.cwd(), "src/styles/tokens.css"), "utf8");
	const lightBlock = tokensCss.match(/:root,\s*:host\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
	const darkBlock =
		tokensCss.match(
			/\[data-theme="dark"\],\s*:host\(\[data-theme="dark"\]\)\s*\{([\s\S]*?)\n\}/,
		)?.[1] ?? "";
	const lightVars = extractCssVars(lightBlock);
	const darkVars = extractCssVars(darkBlock);

	it("meets WCAG AA (>= 4.5:1) for all dark-mode text and semantic button pairs", () => {
		expect(
			contrastRatio(
				requireToken(darkVars, "--color-ai-text"),
				requireToken(darkVars, "--color-ai"),
			),
		).toBeGreaterThanOrEqual(4.5);
		expect(
			contrastRatio(
				requireToken(darkVars, "--color-ai-text"),
				requireToken(darkVars, "--color-ai-hover"),
			),
		).toBeGreaterThanOrEqual(4.5);
		expect(
			contrastRatio(
				requireToken(darkVars, "--color-danger-text"),
				requireToken(darkVars, "--color-danger"),
			),
		).toBeGreaterThanOrEqual(4.5);
		expect(
			contrastRatio(
				requireToken(darkVars, "--color-primary-text"),
				requireToken(darkVars, "--color-primary"),
			),
		).toBeGreaterThanOrEqual(4.5);

		for (const bg of ["--bg-canvas", "--bg-surface", "--bg-subtle"]) {
			expect(
				contrastRatio(requireToken(darkVars, "--text-muted"), requireToken(darkVars, bg)),
			).toBeGreaterThanOrEqual(4.5);
			expect(
				contrastRatio(requireToken(darkVars, "--text-secondary"), requireToken(darkVars, bg)),
			).toBeGreaterThanOrEqual(4.5);
			expect(
				contrastRatio(requireToken(darkVars, "--text-primary"), requireToken(darkVars, bg)),
			).toBeGreaterThanOrEqual(4.5);
		}
	});

	it("preserves WCAG AA (>= 4.5:1) light-mode contrast ratios", () => {
		expect(
			contrastRatio(
				requireToken(lightVars, "--color-ai-text"),
				requireToken(lightVars, "--color-ai"),
			),
		).toBeGreaterThanOrEqual(4.5);
		expect(
			contrastRatio(
				requireToken(lightVars, "--color-danger-text"),
				requireToken(lightVars, "--color-danger"),
			),
		).toBeGreaterThanOrEqual(4.5);
		expect(
			contrastRatio(
				requireToken(lightVars, "--color-primary-text"),
				requireToken(lightVars, "--color-primary"),
			),
		).toBeGreaterThanOrEqual(4.5);
		expect(
			contrastRatio(
				requireToken(lightVars, "--text-secondary"),
				requireToken(lightVars, "--bg-surface"),
			),
		).toBeGreaterThanOrEqual(4.5);
	});

	it("has no hardcoded hex colors remaining in overlay.css", () => {
		const overlayCss = readFileSync(resolve(process.cwd(), "src/entrypoints/overlay.css"), "utf8");
		expect(overlayCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
		expect(overlayCss).toContain("color: var(--color-danger-text);");
	});
});

describe("UI component dark-mode & AI parity", () => {
	let win: Window;
	let container: HTMLDivElement;
	let root: Root | null = null;
	let createRootFn: typeof import("react-dom/client").createRoot;
	const savedGlobals: Partial<Record<string, unknown>> = {};
	const globalKeys = [
		"window",
		"document",
		"navigator",
		"HTMLElement",
		"HTMLButtonElement",
		"HTMLInputElement",
		"Event",
		"MouseEvent",
		"Node",
		"IS_REACT_ACT_ENVIRONMENT",
	] as const;

	beforeEach(async () => {
		const g = globalThis as Record<string, unknown>;
		for (const key of globalKeys) {
			savedGlobals[key] = g[key];
		}
		win = new Window({ url: "https://example.com" });
		Object.assign(globalThis, {
			window: win,
			document: win.document,
			navigator: win.navigator,
			HTMLElement: win.HTMLElement,
			HTMLButtonElement: win.HTMLButtonElement,
			HTMLInputElement: win.HTMLInputElement,
			Event: win.Event,
			MouseEvent: win.MouseEvent,
			Node: win.Node,
			IS_REACT_ACT_ENVIRONMENT: true,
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
		await win.close();
		const g = globalThis as Record<string, unknown>;
		for (const key of globalKeys) {
			if (savedGlobals[key] === undefined) {
				delete g[key];
			} else {
				g[key] = savedGlobals[key];
			}
		}
	});

	it("Button danger and ai variants read theme-aware foreground ink tokens", async () => {
		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<div>
					<Button variant="danger">Clear All Data</Button>
					<Button variant="ai">Ask Pipo</Button>
				</div>,
			);
		});

		const buttons = Array.from(container.querySelectorAll("button"));
		expect(buttons[0]?.className).toContain("text-[var(--color-danger-text)]");
		expect(buttons[0]?.className).not.toContain("text-white");
		expect(buttons[1]?.className).toContain("text-[var(--color-ai-text)]");
		expect(buttons[1]?.className).not.toContain("text-white");
	});

	it("Switch default inline variant uses block-level flex and SettingsView renders stacked card switches", async () => {
		const settings = ExtensionSettingsSchema.parse({
			theme: "dark",
			autoLogOnFill: true,
			showOverlay: true,
			autoSaveAnswers: true,
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<div>
					<div id="inline-host">
						<Switch checked={false} onChange={() => {}} label="Inline switch" />
					</div>
					<div id="settings-host">
						<SettingsView
							settings={settings}
							onSettingsChange={() => {}}
							onDataReloaded={async () => {}}
							quarantines={[]}
							onQuarantinesChanged={async () => {}}
						/>
					</div>
				</div>,
			);
		});

		const inlineWrapper = container.querySelector("#inline-host > div");
		expect(inlineWrapper?.className).toContain("flex");
		expect(inlineWrapper?.className).not.toContain("inline-flex");

		const appearanceHeading = Array.from(container.querySelectorAll("#settings-host h2")).find(
			(h) => h.textContent?.trim() === "Appearance & Behavior",
		);
		expect(appearanceHeading).toBeDefined();
		const appearanceCard = appearanceHeading?.parentElement?.parentElement;
		expect(appearanceCard).not.toBeNull();

		const settingsSwitches = appearanceCard?.querySelectorAll('button[role="switch"]') ?? [];
		expect(settingsSwitches.length).toBe(3);
		for (const sw of settingsSwitches) {
			const card = sw.closest("div.justify-between");
			expect(card).not.toBeNull();
			expect(card?.textContent).toContain("Yes");
		}
	});

	it("PrivacyBadge displays 100% Local or AI Active provider label and supports compact mode", async () => {
		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<div>
					<div id="local-badge">
						<PrivacyBadge aiProvider="none" />
					</div>
					<div id="ai-badge">
						<PrivacyBadge aiProvider="gemini" />
					</div>
					<div id="compact-local">
						<PrivacyBadge aiProvider="none" compact />
					</div>
					<div id="compact-openai">
						<PrivacyBadge aiProvider="openai-compat" compact />
					</div>
				</div>,
			);
		});

		expect(container.querySelector("#local-badge")?.textContent).toContain("100% Local");
		expect(container.querySelector("#ai-badge")?.textContent).toContain("AI Active: Gemini");

		const compactLocal = container.querySelector("#compact-local span");
		expect(compactLocal?.textContent).toBe("Local");
		expect(compactLocal?.getAttribute("title")).toBe("100% Local");
		expect(compactLocal?.getAttribute("aria-label")).toBe("100% Local");

		const compactOpenAi = container.querySelector("#compact-openai span");
		expect(compactOpenAi?.textContent).toBe("AI: OpenAI");
		expect(compactOpenAi?.getAttribute("title")).toBe("AI Active: OpenAI-Compat");
		expect(compactOpenAi?.getAttribute("aria-label")).toBe("AI Active: OpenAI-Compat");
	});

	it("FieldAssistantCard renders Ask Pipo and Redraft with Indigo AI button variant", async () => {
		const openField = DetectedFieldSchema.parse({
			fieldId: "f-open",
			kind: "textarea",
			label: "Why do you want to work here?",
			name: "why_here",
			id: "why_here",
			required: true,
			filled: false,
			currentValue: "",
			frameId: 0,
		});
		const filledField = DetectedFieldSchema.parse({
			fieldId: "f-filled",
			kind: "textarea",
			label: "Describe a technical challenge",
			name: "challenge",
			id: "challenge",
			required: false,
			filled: true,
			currentValue: "Built a distributed queue.",
			frameId: 0,
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<FieldAssistantCard
					fields={[openField, filledField]}
					dictionaryEntries={[]}
					company="Acme"
					onFocusField={() => {}}
					onAskPipo={async () => ({ ok: true, text: "Draft" })}
					onSaveField={async () => ({ ok: true })}
					onOpenAiSettings={() => {}}
				/>,
			);
		});

		const askBtn = Array.from(container.querySelectorAll("button")).find((b) =>
			b.textContent?.includes("Ask Pipo"),
		);
		expect(askBtn).toBeDefined();
		expect(askBtn?.className).toContain("bg-[var(--color-ai)]");
		expect(askBtn?.className).toContain("text-[var(--color-ai-text)]");

		await act(async () => {
			askBtn?.click();
		});

		const redraftBtn = Array.from(container.querySelectorAll("button")).find((b) =>
			b.textContent?.includes("Redraft"),
		);
		expect(redraftBtn).toBeDefined();
		expect(redraftBtn?.className).toContain("bg-[var(--color-ai)]");
		expect(redraftBtn?.className).toContain("text-[var(--color-ai-text)]");
	});

	it("ResumeUploadDropzone uses Teal tokens for local loading and Indigo only when enhanceWithAi is true", async () => {
		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<div>
					<div id="local-loading">
						<ResumeUploadDropzone loading={true} enhanceWithAi={false} onFileSelected={() => {}} />
					</div>
					<div id="ai-loading">
						<ResumeUploadDropzone loading={true} enhanceWithAi={true} onFileSelected={() => {}} />
					</div>
				</div>,
			);
		});

		const localIconBadge = container.querySelector(
			"#local-loading .rounded-\\[var\\(--radius-full\\)\\]",
		);
		const aiIconBadge = container.querySelector(
			"#ai-loading .rounded-\\[var\\(--radius-full\\)\\]",
		);
		expect(localIconBadge?.className).toContain("bg-brand-soft");
		expect(localIconBadge?.className).toContain("text-brand");
		expect(localIconBadge?.className).not.toContain("--color-ai");
		expect(aiIconBadge?.className).toContain("bg-[var(--color-ai-soft)]");
		expect(aiIconBadge?.className).toContain("text-[var(--color-ai)]");
	});
});

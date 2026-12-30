import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import {
	DataTable,
	PrivacyBadge,
	THEME_CACHE_KEY,
	applyDocumentTheme,
	subscribeToSystemTheme,
} from "../../src/components/common";
import {
	Button,
	ChipRemoveButton,
	Modal,
	NullableBooleanField,
	Switch,
	Toast,
	ToggleChip,
} from "../../src/components/ui";
import {
	CandidateProfileSchema,
	DetectedFieldSchema,
	DictionaryStoreSchema,
	ExtensionSettingsSchema,
	HistoryStoreSchema,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";
import { DashboardApp } from "../../src/entrypoints/dashboard/DashboardApp";
import { FieldAssistantCard } from "../../src/entrypoints/sidepanel/FieldAssistantCard";
import { GateAlertBanner } from "../../src/entrypoints/sidepanel/GateAlertBanner";
import { QuickCopyProfileTab } from "../../src/entrypoints/sidepanel/QuickCopyProfileTab";
import { SidePanelApp } from "../../src/entrypoints/sidepanel/SidePanelApp";
import { OnboardingWizard } from "../../src/features/onboarding/components/OnboardingWizard";
import { ProfileStrengthCard } from "../../src/features/onboarding/components/ProfileStrengthCard";
import { SettingsView } from "../../src/features/settings/components/SettingsView";
import { ResumeUploadDropzone } from "../../src/features/vault/components/ResumeUploadDropzone";

function parseHexToRgb(hex: string): [number, number, number] {
	const clean = hex.trim().replace(/^#/, "");
	const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
	const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
	const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
	return [r, g, b];
}

function parseRgba(rgba: string): [number, number, number, number] {
	const match = rgba
		.trim()
		.match(/^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/i);
	if (!match) {
		throw new Error(`Unsupported rgba() color: ${rgba}`);
	}
	const r = Number.parseFloat(match[1] ?? "0") / 255;
	const g = Number.parseFloat(match[2] ?? "0") / 255;
	const b = Number.parseFloat(match[3] ?? "0") / 255;
	const a = match[4] !== undefined ? Number.parseFloat(match[4]) : 1;
	return [r, g, b, a];
}

function relativeLuminanceRgb([r, g, b]: [number, number, number]): number {
	const [lr, lg, lb] = [r, g, b].map((c) =>
		c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
	) as [number, number, number];
	return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

function contrastRatioRgb(rgbA: [number, number, number], rgbB: [number, number, number]): number {
	const lumA = relativeLuminanceRgb(rgbA);
	const lumB = relativeLuminanceRgb(rgbB);
	const lighter = Math.max(lumA, lumB);
	const darker = Math.min(lumA, lumB);
	return (lighter + 0.05) / (darker + 0.05);
}

function contrastRatio(hexA: string, hexB: string): number {
	return contrastRatioRgb(parseHexToRgb(hexA), parseHexToRgb(hexB));
}

function compositeRgb(
	fg: [number, number, number],
	alpha: number,
	bg: [number, number, number],
): [number, number, number] {
	return [
		fg[0] * alpha + bg[0] * (1 - alpha),
		fg[1] * alpha + bg[1] * (1 - alpha),
		fg[2] * alpha + bg[2] * (1 - alpha),
	];
}

function compositeRgbaOverHex(fgRgba: string, bgHex: string): [number, number, number] {
	const [fr, fg, fb, alpha] = parseRgba(fgRgba);
	return compositeRgb([fr, fg, fb], alpha, parseHexToRgb(bgHex));
}

function resolveSurfaceRgb(surfaceToken: string, underHex: string): [number, number, number] {
	const trimmed = surfaceToken.trim();
	if (trimmed.startsWith("#")) {
		return parseHexToRgb(trimmed);
	}
	return compositeRgbaOverHex(trimmed, underHex);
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
	const mediaDarkBlock =
		tokensCss.match(
			/@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root:not\(\[data-theme\]\)\s*\{([\s\S]*?)\n\t\}\n\}/,
		)?.[1] ?? "";
	const lightVars = extractCssVars(lightBlock);
	const darkVars = extractCssVars(darkBlock);
	const mediaDarkVars = extractCssVars(mediaDarkBlock);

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
		expect(
			contrastRatio(
				requireToken(darkVars, "--color-success-text"),
				requireToken(darkVars, "--color-success"),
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
			expect(
				contrastRatioRgb(
					parseHexToRgb(requireToken(darkVars, "--color-danger")),
					compositeRgbaOverHex(
						requireToken(darkVars, "--color-danger-soft"),
						requireToken(darkVars, bg),
					),
				),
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
				requireToken(lightVars, "--color-success-text"),
				requireToken(lightVars, "--color-success"),
			),
		).toBeGreaterThanOrEqual(4.5);
		for (const bg of ["--bg-canvas", "--bg-surface", "--bg-subtle"]) {
			expect(
				contrastRatio(requireToken(lightVars, "--text-muted"), requireToken(lightVars, bg)),
			).toBeGreaterThanOrEqual(4.5);
			expect(
				contrastRatio(requireToken(lightVars, "--text-secondary"), requireToken(lightVars, bg)),
			).toBeGreaterThanOrEqual(4.5);
			expect(
				contrastRatio(requireToken(lightVars, "--text-primary"), requireToken(lightVars, bg)),
			).toBeGreaterThanOrEqual(4.5);
		}
	});

	it("meets WCAG 2.2 SC 1.4.3 (>= 4.5:1) for all semantic soft-surface text and completed label pairs across themes", () => {
		const softPairs: Array<[string, string]> = [
			["--color-primary", "--color-primary-soft"],
			["--color-success", "--color-success-soft"],
			["--color-warning", "--color-warning-soft"],
			["--color-danger", "--color-danger-soft"],
			["--color-ai", "--color-ai-soft"],
		];
		const baseSurfaces = ["--bg-canvas", "--bg-surface", "--bg-subtle"] as const;

		for (const vars of [lightVars, darkVars]) {
			// Filled AI hover button ink contrast
			expect(
				contrastRatio(requireToken(vars, "--color-ai-text"), requireToken(vars, "--color-ai")),
			).toBeGreaterThanOrEqual(4.5);
			expect(
				contrastRatio(
					requireToken(vars, "--color-ai-text"),
					requireToken(vars, "--color-ai-hover"),
				),
			).toBeGreaterThanOrEqual(4.5);

			for (const bg of baseSurfaces) {
				const bgHex = requireToken(vars, bg);
				expect(contrastRatio(requireToken(vars, "--color-warning"), bgHex)).toBeGreaterThanOrEqual(
					4.5,
				);

				for (const [fgToken, softBgToken] of softPairs) {
					const fgRgb = parseHexToRgb(requireToken(vars, fgToken));
					const surfaceRgb = resolveSurfaceRgb(requireToken(vars, softBgToken), bgHex);
					expect(contrastRatioRgb(fgRgb, surfaceRgb)).toBeGreaterThanOrEqual(4.5);
				}
			}

			// ProfileStrengthCard completed section label: --text-secondary over bg-subtle/20 on --bg-surface
			const completedRowBg = compositeRgb(
				parseHexToRgb(requireToken(vars, "--bg-subtle")),
				0.2,
				parseHexToRgb(requireToken(vars, "--bg-surface")),
			);
			expect(
				contrastRatioRgb(parseHexToRgb(requireToken(vars, "--text-secondary")), completedRowBg),
			).toBeGreaterThanOrEqual(4.5);
		}
	});

	it("meets WCAG 2.2 SC 1.4.11 & SC 2.4.7 (>= 3.0:1) for unsorted DataTable icons, Toast action borders, and offset focus rings across themes", () => {
		const toastVariants: Array<{ fg: string; bg: string }> = [
			{ fg: "--text-primary", bg: "--bg-surface" },
			{ fg: "--color-success", bg: "--color-success-soft" },
			{ fg: "--color-warning", bg: "--color-warning-soft" },
			{ fg: "--color-danger", bg: "--color-danger-soft" },
		];

		for (const vars of [lightVars, darkVars]) {
			const surfaceHex = requireToken(vars, "--bg-surface");
			const surfaceRgb = parseHexToRgb(surfaceHex);

			// DataTable unsorted ArrowUpDown icon (--text-muted over bg-subtle/60 on --bg-surface)
			const tableHeaderBg = compositeRgb(
				parseHexToRgb(requireToken(vars, "--bg-subtle")),
				0.6,
				surfaceRgb,
			);
			expect(
				contrastRatioRgb(parseHexToRgb(requireToken(vars, "--text-muted")), tableHeaderBg),
			).toBeGreaterThanOrEqual(3.0);

			// Toast action button border (border-current/80) across all four variants
			for (const variant of toastVariants) {
				const fgRgb = parseHexToRgb(requireToken(vars, variant.fg));
				const toastBgRgb = resolveSurfaceRgb(requireToken(vars, variant.bg), surfaceHex);
				const borderRgb = compositeRgb(fgRgb, 0.8, toastBgRgb);
				expect(contrastRatioRgb(borderRgb, toastBgRgb)).toBeGreaterThanOrEqual(3.0);
			}

			// Offset focus ring (--color-focus-ring) against surface, canvas, and subtle backgrounds
			for (const bg of ["--bg-canvas", "--bg-surface", "--bg-subtle"]) {
				expect(
					contrastRatio(requireToken(vars, "--color-focus-ring"), requireToken(vars, bg)),
				).toBeGreaterThanOrEqual(3.0);
			}
		}
	});

	it("meets WCAG 2.2 SC 1.4.11 (>= 3.0:1) for --border-strong and Switch thumb pairs across themes", () => {
		for (const vars of [lightVars, darkVars]) {
			const borderStrong = requireToken(vars, "--border-strong");
			const textMuted = requireToken(vars, "--text-muted");
			expect(borderStrong).not.toBe(textMuted);

			for (const bg of ["--bg-canvas", "--bg-surface", "--bg-subtle"]) {
				expect(contrastRatio(borderStrong, requireToken(vars, bg))).toBeGreaterThanOrEqual(3.0);
				expect(
					contrastRatio(requireToken(vars, "--color-focus-ring"), requireToken(vars, bg)),
				).toBeGreaterThanOrEqual(3.0);
			}

			// Unchecked Switch thumb (--text-muted) vs track (--bg-subtle)
			expect(contrastRatio(textMuted, requireToken(vars, "--bg-subtle"))).toBeGreaterThanOrEqual(
				3.0,
			);
			// Checked Switch thumb (--bg-surface) vs track (--color-primary)
			expect(
				contrastRatio(requireToken(vars, "--bg-surface"), requireToken(vars, "--color-primary")),
			).toBeGreaterThanOrEqual(3.0);
		}
	});

	it("has no hardcoded hex colors remaining in overlay.css and uses --border-strong for interactive controls", () => {
		const overlayCss = readFileSync(resolve(process.cwd(), "src/entrypoints/overlay.css"), "utf8");
		expect(overlayCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
		expect(overlayCss).toContain("color: var(--color-danger-text);");
		expect(overlayCss).toMatch(
			/\.pipo-select\s*\{[^}]*border:\s*1px solid var\(--border-strong\);/,
		);
		expect(overlayCss).toMatch(/\.pipo-btn\s*\{[^}]*border:\s*1px solid var\(--border-strong\);/);
	});

	it("declares color-scheme for light/dark themes and keeps @media (prefers-color-scheme: dark) in parity with [data-theme=dark]", () => {
		expect(lightBlock).toContain("color-scheme: light;");
		expect(darkBlock).toContain("color-scheme: dark;");
		expect(mediaDarkBlock).toContain("color-scheme: dark;");
		expect(Object.keys(mediaDarkVars).length).toBeGreaterThan(0);
		expect(mediaDarkVars).toEqual(darkVars);
	});

	it("defines dedicated --bg-overlay and --border-overlay tokens across light, dark, and prefers-color-scheme dark blocks", () => {
		const mediaDarkBlock =
			tokensCss.match(
				/@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root:not\(\[data-theme\]\)\s*\{([\s\S]*?)\n\t\}\n\}/,
			)?.[1] ?? "";
		const mediaDarkVars = extractCssVars(mediaDarkBlock);

		expect(requireToken(lightVars, "--bg-overlay")).toBe("#ffffff");
		expect(requireToken(lightVars, "--border-overlay")).toBe("#cbd5e1");

		for (const vars of [darkVars, mediaDarkVars]) {
			const bgOverlay = requireToken(vars, "--bg-overlay");
			const borderOverlay = requireToken(vars, "--border-overlay");
			expect(bgOverlay).not.toBe(requireToken(vars, "--bg-canvas"));
			expect(bgOverlay).not.toBe(requireToken(vars, "--bg-surface"));
			expect(contrastRatio(borderOverlay, bgOverlay)).toBeGreaterThanOrEqual(2.0);
			expect(contrastRatio(requireToken(vars, "--text-muted"), bgOverlay)).toBeGreaterThanOrEqual(
				4.5,
			);
			expect(
				contrastRatio(requireToken(vars, "--text-secondary"), bgOverlay),
			).toBeGreaterThanOrEqual(4.5);
			expect(contrastRatio(requireToken(vars, "--text-primary"), bgOverlay)).toBeGreaterThanOrEqual(
				4.5,
			);
		}
	});

	it("loads CSP-compliant external /theme-init.js in head of dashboard.html and sidepanel.html with no inline scripts", () => {
		for (const htmlFile of ["dashboard.html", "sidepanel.html"]) {
			const html = readFileSync(resolve(process.cwd(), htmlFile), "utf8");
			const head = html.match(/<head>([\s\S]*?)<\/head>/)?.[1] ?? "";
			expect(head).toContain('<script src="/theme-init.js"></script>');
			// Ensure no inline <script> tags without a src attribute exist.
			const scriptTags = html.match(/<script\b[^>]*>/gi) ?? [];
			expect(scriptTags.length).toBeGreaterThan(0);
			for (const tag of scriptTags) {
				expect(tag).toMatch(/\bsrc="/);
			}
		}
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
		"localStorage",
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
			localStorage: win.localStorage,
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
			expect(card?.textContent).toContain("On");
		}
	});

	it("Switch renders bg-ink-muted on unchecked thumb and bg-surface on checked thumb", async () => {
		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<div>
					<div id="unchecked-switch">
						<Switch checked={false} onChange={() => {}} label="Off switch" />
					</div>
					<div id="checked-switch">
						<Switch checked={true} onChange={() => {}} label="On switch" />
					</div>
				</div>,
			);
		});

		const uncheckedThumb = container.querySelector(
			'#unchecked-switch button[role="switch"] > span',
		);
		const checkedThumb = container.querySelector('#checked-switch button[role="switch"] > span');
		expect(uncheckedThumb?.className).toContain("bg-ink-muted");
		expect(uncheckedThumb?.className).not.toContain("bg-surface");
		expect(checkedThumb?.className).toContain("bg-surface");
		expect(checkedThumb?.className).not.toContain("bg-ink-muted");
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

		const localBadge = container.querySelector("#local-badge > span");
		const aiBadge = container.querySelector("#ai-badge > span");
		expect(localBadge?.textContent).toBe("100% Local");
		expect(localBadge?.getAttribute("title")).toBeNull();
		expect(localBadge?.getAttribute("aria-label")).toBeNull();
		expect(localBadge?.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");

		expect(aiBadge?.textContent).toBe("AI Active: Gemini");
		expect(aiBadge?.getAttribute("title")).toBeNull();
		expect(aiBadge?.getAttribute("aria-label")).toBeNull();
		expect(aiBadge?.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");

		const compactLocal = container.querySelector("#compact-local > span");
		expect(compactLocal?.getAttribute("title")).toBeNull();
		expect(compactLocal?.getAttribute("aria-label")).toBeNull();
		expect(compactLocal?.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
		expect(compactLocal?.querySelector('span[aria-hidden="true"]')?.textContent).toBe("Local");
		expect(compactLocal?.querySelector("span.sr-only")?.textContent).toBe("100% Local");

		const compactOpenAi = container.querySelector("#compact-openai > span");
		expect(compactOpenAi?.getAttribute("title")).toBeNull();
		expect(compactOpenAi?.getAttribute("aria-label")).toBeNull();
		expect(compactOpenAi?.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
		expect(compactOpenAi?.querySelector('span[aria-hidden="true"]')?.textContent).toBe(
			"AI: OpenAI",
		);
		expect(compactOpenAi?.querySelector("span.sr-only")?.textContent).toBe(
			"AI Active: OpenAI-Compat",
		);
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
					aiConfigured={false}
					onFocusField={() => {}}
					onAskPipo={async () => ({ ok: true, text: "Draft" })}
					onSaveField={async () => ({ ok: true })}
					onOpenAiSettings={() => {}}
				/>,
			);
		});

		const hiddenAskBtn = Array.from(container.querySelectorAll("button")).find((b) =>
			b.textContent?.includes("Ask Pipo"),
		);
		expect(hiddenAskBtn).toBeUndefined();

		await act(async () => {
			root?.render(
				<FieldAssistantCard
					fields={[openField, filledField]}
					dictionaryEntries={[]}
					company="Acme"
					aiConfigured={true}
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

	it("FieldAssistantCard renders Indigo Redraft during AI needsReview and brand Ready to Save header after confirm", async () => {
		let aiField = DetectedFieldSchema.parse({
			fieldId: "f-ai-review",
			kind: "textarea",
			label: "Why do you want to join Acme?",
			name: "why_acme",
			id: "why_acme",
			required: true,
			filled: true,
			currentValue: "I admire Acme's engineering culture.",
			fillSource: "ai",
			needsReview: true,
			reviewStatus: "pending",
			frameId: 0,
		});

		root = createRootFn(container);
		const renderCard = async (tick: number) => {
			await act(async () => {
				root?.render(
					<FieldAssistantCard
						fields={[aiField]}
						dictionaryEntries={[]}
						company="Acme"
						aiConfigured={true}
						lastEditedFieldId={tick > 0 ? aiField.fieldId : null}
						lastEditedTick={tick}
						onFocusField={() => {}}
						onConfirmField={() => {
							aiField = { ...aiField, needsReview: false, reviewStatus: "confirmed" };
						}}
						onAskPipo={async () => ({ ok: true, text: "Fresh AI draft" })}
						onSaveField={async () => ({ ok: true })}
						onOpenAiSettings={() => {}}
					/>,
				);
			});
		};

		await renderCard(1);

		const buttons = Array.from(container.querySelectorAll("button"));
		const confirmBtn = buttons.find((b) => b.textContent?.trim() === "Confirm");
		const redraftBtn = buttons.find((b) => b.textContent?.trim() === "Redraft");
		const editBtn = buttons.find((b) => b.textContent?.trim() === "Edit");

		expect(confirmBtn).toBeDefined();
		expect(redraftBtn).toBeDefined();
		expect(editBtn).toBeDefined();
		expect(redraftBtn?.className).toContain("bg-[var(--color-ai)]");
		expect(redraftBtn?.className).toContain("text-[var(--color-ai-text)]");

		await act(async () => {
			confirmBtn?.click();
		});
		await renderCard(1);

		const header = container.querySelector('[data-testid="field-assistant-header"]');
		expect(header?.getAttribute("data-state")).toBe("saveable");
		expect(header?.textContent).toContain("Ready to Save (1)");
		expect(header?.className).toContain("text-brand");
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

	it("NullableBooleanField uses --color-primary-text instead of text-white on selected Yes/No buttons", async () => {
		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<div>
					<div id="yes-field">
						<NullableBooleanField label="Authorized to work" value={true} onChange={() => {}} />
					</div>
					<div id="no-field">
						<NullableBooleanField label="Requires sponsorship" value={false} onChange={() => {}} />
					</div>
				</div>,
			);
		});

		const yesBtn = container.querySelector('#yes-field button[aria-pressed="true"]');
		const noBtn = container.querySelector('#no-field button[aria-pressed="true"]');
		expect(yesBtn?.className).toContain("bg-brand");
		expect(yesBtn?.className).toContain("text-[var(--color-primary-text)]");
		expect(yesBtn?.className).not.toContain("text-white");
		expect(noBtn?.className).toContain("bg-brand");
		expect(noBtn?.className).toContain("text-[var(--color-primary-text)]");
		expect(noBtn?.className).not.toContain("text-white");
	});

	it("OnboardingWizard step circles use theme-aware success and primary text tokens", async () => {
		const profile = CandidateProfileSchema.parse({});
		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<OnboardingWizard profile={profile} onProfileChange={() => {}} onComplete={() => {}} />,
			);
		});

		const stepButtons = Array.from(
			container.querySelectorAll<HTMLButtonElement>('nav[aria-label="Onboarding steps"] button'),
		);
		const step2Button = stepButtons[1];
		expect(step2Button).toBeDefined();

		await act(async () => {
			step2Button?.click();
		});

		const updatedStepButtons = Array.from(
			container.querySelectorAll('nav[aria-label="Onboarding steps"] button'),
		);
		const step1Circle = updatedStepButtons[0]?.querySelector("div");
		const step2Circle = updatedStepButtons[1]?.querySelector("div");

		expect(step1Circle?.className).toContain("bg-[var(--color-success)]");
		expect(step1Circle?.className).toContain("text-[var(--color-success-text)]");
		expect(step1Circle?.className).not.toContain("text-white");
		expect(step2Circle?.className).toContain("bg-brand");
		expect(step2Circle?.className).toContain("text-[var(--color-primary-text)]");
		expect(step2Circle?.className).not.toContain("text-white");
	});

	it("QuickCopyProfileTab renders copied checkmark with text-ok utility class", async () => {
		const profile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Jane",
				lastName: "Doe",
				email: "jane.doe@example.com",
			},
		});
		const originalClipboard = navigator.clipboard;
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: {
				writeText: async () => {},
			},
		});

		try {
			root = createRootFn(container);
			await act(async () => {
				root?.render(
					<QuickCopyProfileTab profile={profile} activeVariant={null} onOpenDashboard={() => {}} />,
				);
			});

			const copyEmailBtn = container.querySelector('button[aria-label="Copy Email"]');
			expect(copyEmailBtn).not.toBeNull();

			await act(async () => {
				copyEmailBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
			});

			const checkIcon = copyEmailBtn?.querySelector("svg");
			expect(checkIcon?.getAttribute("class")).toContain("text-ok");
			expect(checkIcon?.getAttribute("class")).not.toContain("text-success");
		} finally {
			Object.defineProperty(navigator, "clipboard", {
				configurable: true,
				value: originalClipboard,
			});
		}
	});

	it("DashboardApp renders responsive sidebar and role=status loading skeleton", async () => {
		const originalGetProfile = localStore.getProfile;
		const originalGetDictionary = localStore.getDictionary;
		const originalGetHistory = localStore.getHistory;
		const originalGetSettings = localStore.getSettings;
		const originalListQuarantines = localStore.listQuarantines;

		const never = new Promise<never>(() => {});
		localStore.getProfile = () => never;
		localStore.getDictionary = () => never;
		localStore.getHistory = () => never;
		localStore.getSettings = () => never;
		localStore.listQuarantines = () => never;

		try {
			root = createRootFn(container);
			await act(async () => {
				root?.render(<DashboardApp />);
			});

			const shell = container.firstElementChild;
			const aside = container.querySelector("aside");
			const mobileToggle = container.querySelector<HTMLButtonElement>(
				'[data-testid="dashboard-mobile-nav-toggle"]',
			);
			const nav = container.querySelector('nav[aria-label="Dashboard sections"]');
			const main = container.querySelector("main");
			const skeleton = container.querySelector('[role="status"]');
			const activeNav = nav?.querySelector('button[aria-current="page"]');

			expect(shell?.className).toContain("flex-col");
			expect(shell?.className).toContain("md:flex-row");
			expect(aside?.className).toContain("md:w-[220px]");
			expect(mobileToggle).not.toBeNull();
			expect(mobileToggle?.getAttribute("aria-expanded")).toBe("false");
			expect(mobileToggle?.getAttribute("aria-controls")).toBe(nav?.id);
			expect(nav?.className).not.toContain("overflow-x-auto");
			expect(nav?.className).toContain("hidden");
			expect(nav?.className).toContain("md:flex");
			expect(nav?.className).toContain("md:min-h-0");
			expect(nav?.className).toContain("md:overflow-y-auto");
			expect(nav?.previousElementSibling).toBeNull();
			expect(nav?.nextElementSibling).toBeNull();
			expect(main?.className).toContain("px-4");
			expect(main?.className).toContain("md:px-6");
			expect(activeNav).not.toBeNull();
			expect(skeleton).not.toBeNull();
		} finally {
			localStore.getProfile = originalGetProfile;
			localStore.getDictionary = originalGetDictionary;
			localStore.getHistory = originalGetHistory;
			localStore.getSettings = originalGetSettings;
			localStore.listQuarantines = originalListQuarantines;
		}
	});

	it("QuickCopyProfileTab renders a role=status loading skeleton when profile is null", async () => {
		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<QuickCopyProfileTab profile={null} activeVariant={null} onOpenDashboard={() => {}} />,
			);
		});

		const skeleton = container.querySelector('[role="status"]');
		expect(skeleton).not.toBeNull();
		expect(skeleton?.querySelectorAll(".animate-pulse").length).toBeGreaterThan(0);
	});

	it("ToggleChip solid pressed uses --color-primary-text, outline unpressed uses border-border-strong, and ChipRemoveButton uses visible hover tokens", async () => {
		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<div>
					<ToggleChip pressed={true} variant="solid">
						All Jobs
					</ToggleChip>
					<ToggleChip pressed={false} variant="outline">
						Remote Only
					</ToggleChip>
					<ChipRemoveButton aria-label="Clear filter" tone="neutral" />
					<ChipRemoveButton aria-label="Remove Stripe" tone="danger" />
				</div>,
			);
		});

		const solidChip = container.querySelector('button[aria-pressed="true"]');
		expect(solidChip?.className).toContain("bg-brand");
		expect(solidChip?.className).toContain("text-[var(--color-primary-text)]");
		expect(solidChip?.className).not.toContain("text-white");

		const outlineChip = container.querySelector('button[aria-pressed="false"]');
		const outlineClasses = outlineChip?.className.split(/\s+/) ?? [];
		expect(outlineClasses).toContain("border-border-strong");
		expect(outlineClasses).not.toContain("border-border");

		const neutralBtn = container.querySelector('button[aria-label="Clear filter"]');
		expect(neutralBtn?.className).toContain("hover:bg-border-strong/50");
		expect(neutralBtn?.className).not.toContain("hover:bg-subtle");

		const dangerBtn = container.querySelector('button[aria-label="Remove Stripe"]');
		expect(dangerBtn?.className).toContain("hover:bg-[var(--color-danger-soft)]");
		expect(dangerBtn?.className).toContain("hover:text-[var(--color-danger)]");
		expect(dangerBtn?.className).not.toContain("hover:text-danger");
		expect(dangerBtn?.className).not.toContain("hover:bg-subtle");
	});

	it("applyDocumentTheme mirrors mode to localStorage and subscribeToSystemTheme updates live on matchMedia change", () => {
		let prefersDark = false;
		const listeners = new Set<() => void>();
		const mockMatchMedia = () =>
			({
				get matches() {
					return prefersDark;
				},
				media: "(prefers-color-scheme: dark)",
				addEventListener: (_event: string, cb: () => void) => {
					listeners.add(cb);
				},
				removeEventListener: (_event: string, cb: () => void) => {
					listeners.delete(cb);
				},
			}) as unknown as MediaQueryList;
		(win as unknown as { matchMedia: typeof window.matchMedia }).matchMedia = mockMatchMedia;

		applyDocumentTheme("dark");
		expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
		expect(win.localStorage.getItem(THEME_CACHE_KEY)).toBe("dark");

		applyDocumentTheme("system");
		expect(document.documentElement.getAttribute("data-theme")).toBe("light");
		expect(win.localStorage.getItem(THEME_CACHE_KEY)).toBe("system");

		const unsubscribe = subscribeToSystemTheme("system");
		expect(listeners.size).toBe(1);

		prefersDark = true;
		for (const cb of listeners) cb();
		expect(document.documentElement.getAttribute("data-theme")).toBe("dark");

		prefersDark = false;
		for (const cb of listeners) cb();
		expect(document.documentElement.getAttribute("data-theme")).toBe("light");

		unsubscribe();
		expect(listeners.size).toBe(0);

		const noopUnsub = subscribeToSystemTheme("dark");
		expect(listeners.size).toBe(0);
		noopUnsub();
	});

	it("public/theme-init.js synchronously applies data-theme from localStorage cache or matchMedia fallback", () => {
		const themeInitCode = readFileSync(resolve(process.cwd(), "public/theme-init.js"), "utf8");
		let prefersDark = true;
		(win as unknown as { matchMedia: typeof window.matchMedia }).matchMedia = () =>
			({
				get matches() {
					return prefersDark;
				},
				media: "(prefers-color-scheme: dark)",
			}) as unknown as MediaQueryList;

		const runThemeInit = () => {
			document.documentElement.removeAttribute("data-theme");
			const fn = new Function("window", "document", themeInitCode);
			fn(win, document);
		};

		// No cached value -> falls back to matchMedia (dark)
		win.localStorage.clear();
		runThemeInit();
		expect(document.documentElement.getAttribute("data-theme")).toBe("dark");

		// Explicit light cache overrides dark OS preference
		win.localStorage.setItem(THEME_CACHE_KEY, "light");
		runThemeInit();
		expect(document.documentElement.getAttribute("data-theme")).toBe("light");

		// Explicit dark cache overrides light OS preference
		prefersDark = false;
		win.localStorage.setItem(THEME_CACHE_KEY, "dark");
		runThemeInit();
		expect(document.documentElement.getAttribute("data-theme")).toBe("dark");

		// System cache follows OS preference
		win.localStorage.setItem(THEME_CACHE_KEY, "system");
		runThemeInit();
		expect(document.documentElement.getAttribute("data-theme")).toBe("light");
	});

	it("DashboardApp and SidePanelApp update data-theme live when OS prefers-color-scheme changes under system theme", async () => {
		let prefersDark = false;
		const listeners = new Set<() => void>();
		(win as unknown as { matchMedia: typeof window.matchMedia }).matchMedia = () =>
			({
				get matches() {
					return prefersDark;
				},
				media: "(prefers-color-scheme: dark)",
				addEventListener: (_event: string, cb: () => void) => {
					listeners.add(cb);
				},
				removeEventListener: (_event: string, cb: () => void) => {
					listeners.delete(cb);
				},
			}) as unknown as MediaQueryList;

		const originalGetProfile = localStore.getProfile;
		const originalGetDictionary = localStore.getDictionary;
		const originalGetHistory = localStore.getHistory;
		const originalGetSettings = localStore.getSettings;
		const originalListQuarantines = localStore.listQuarantines;

		localStore.getProfile = async () => CandidateProfileSchema.parse({});
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({ theme: "system" });
		localStore.listQuarantines = async () => [];

		try {
			// Verify DashboardApp live theme sync and cleanup
			root = createRootFn(container);
			await act(async () => {
				root?.render(<DashboardApp />);
			});
			await act(async () => {
				await Promise.resolve();
			});

			expect(document.documentElement.getAttribute("data-theme")).toBe("light");
			expect(listeners.size).toBe(1);

			prefersDark = true;
			for (const cb of listeners) cb();
			expect(document.documentElement.getAttribute("data-theme")).toBe("dark");

			await act(async () => {
				root?.unmount();
			});
			root = null;
			expect(listeners.size).toBe(0);

			// Verify SidePanelApp live theme sync and cleanup
			prefersDark = false;
			root = createRootFn(container);
			await act(async () => {
				root?.render(<SidePanelApp />);
			});
			await act(async () => {
				await Promise.resolve();
			});

			expect(document.documentElement.getAttribute("data-theme")).toBe("light");
			expect(listeners.size).toBe(1);

			prefersDark = true;
			for (const cb of listeners) cb();
			expect(document.documentElement.getAttribute("data-theme")).toBe("dark");

			await act(async () => {
				root?.unmount();
			});
			root = null;
			expect(listeners.size).toBe(0);
		} finally {
			localStore.getProfile = originalGetProfile;
			localStore.getDictionary = originalGetDictionary;
			localStore.getHistory = originalGetHistory;
			localStore.getSettings = originalGetSettings;
			localStore.listQuarantines = originalListQuarantines;
		}
	});

	it("Modal applies elevated overlay tokens, deeper backdrop scrim, viewport height cap, pinned header/footer, and scrollable body", async () => {
		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<Modal
					open
					title="Add Job"
					onClose={() => {}}
					footer={
						<>
							<Button variant="secondary" size="sm">
								Cancel
							</Button>
							<Button variant="primary" size="sm">
								Save Job
							</Button>
						</>
					}
				>
					<div data-testid="modal-content">Tall form content</div>
				</Modal>,
			);
		});

		const dialog = container.querySelector("dialog");
		expect(dialog).not.toBeNull();
		expect(dialog?.className).toContain("bg-[var(--bg-overlay)]");
		expect(dialog?.className).toContain("border-[var(--border-overlay)]");
		expect(dialog?.className).toContain("backdrop:bg-black/65");
		expect(dialog?.className).toContain("max-h-[calc(100dvh-2rem)]");

		const innerFlex = dialog?.firstElementChild;
		expect(innerFlex?.className).toContain("min-h-0");
		expect(innerFlex?.className).toContain("flex-col");

		const header = innerFlex?.children[0];
		const body = innerFlex?.children[1];
		const footer = innerFlex?.children[2];

		expect(header?.className).toContain("shrink-0");
		expect(body?.className).toContain("min-h-0");
		expect(body?.className).toContain("flex-1");
		expect(body?.className).toContain("overflow-y-auto");
		expect(footer?.className).toContain("shrink-0");
	});

	it("enforces WCAG 2.2 contrast classes on ProfileStrengthCard, GateAlertBanner, ToggleChip, NullableBooleanField, DataTable, and Toast", async () => {
		const partialProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Jane",
				lastName: "Doe",
				email: "jane@example.com",
				country: "United States",
			},
			experience: [
				{
					id: "exp-1",
					company: "Acme",
					title: "Engineer",
					location: "Remote",
					startDate: "2022-01",
					endDate: "",
					current: true,
					description: "Built apps",
				},
			],
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<div>
					<div id="strength-host">
						<ProfileStrengthCard profile={partialProfile} onNavigate={() => {}} />
					</div>
					<div id="gate-advisory-host">
						<GateAlertBanner
							hasCaptcha={true}
							hasLoginWall={false}
							gateSeverity="advisory"
							onRescan={() => {}}
						/>
					</div>
					<div id="gate-blocking-host">
						<GateAlertBanner
							hasCaptcha={true}
							hasLoginWall={false}
							gateSeverity="blocking"
							onRescan={() => {}}
							onFillAnyway={() => {}}
						/>
					</div>
					<div id="chip-host">
						<ToggleChip pressed={true} variant="outline">
							Remote
						</ToggleChip>
					</div>
					<div id="bool-host">
						<NullableBooleanField label="Work Auth" value={true} onChange={() => {}} />
					</div>
					<div id="table-host">
						<DataTable
							rows={[{ id: "1", company: "Acme" }]}
							getRowKey={(row) => row.id}
							columns={[
								{
									key: "company",
									header: "Company",
									sortable: true,
									sortValue: (row) => row.company,
									render: (row) => row.company,
								},
							]}
						/>
					</div>
					<div id="toast-host">
						<Toast
							message="Saved changes"
							variant="warning"
							action={{ label: "Undo", onClick: () => {} }}
						/>
					</div>
				</div>,
			);
		});

		// ProfileStrengthCard: no opacity-90 on warning paragraphs, no opacity-75 on completed labels
		const strengthHost = container.querySelector("#strength-host");
		expect(strengthHost?.querySelectorAll(".opacity-90").length).toBe(0);
		expect(strengthHost?.querySelectorAll(".opacity-75").length).toBe(0);
		const completedLabel = strengthHost?.querySelector("span.line-through");
		expect(completedLabel).not.toBeNull();
		expect(completedLabel?.className).not.toContain("opacity-75");

		// GateAlertBanner: no opacity-90 on advisory or blocking descriptions
		expect(container.querySelectorAll("#gate-advisory-host .opacity-90").length).toBe(0);
		expect(container.querySelectorAll("#gate-blocking-host .opacity-90").length).toBe(0);

		// ToggleChip: pressed outline uses bg-brand-soft instead of bg-brand/10
		const pressedOutlineChip = container.querySelector('#chip-host button[aria-pressed="true"]');
		expect(pressedOutlineChip?.className).toContain("bg-brand-soft");
		expect(pressedOutlineChip?.className).not.toContain("bg-brand/10");

		// NullableBooleanField: all buttons include focus-visible:outline-offset-2
		const boolButtons = Array.from(container.querySelectorAll("#bool-host button"));
		expect(boolButtons.length).toBe(3);
		for (const btn of boolButtons) {
			expect(btn.className).toContain("focus-visible:outline-offset-2");
		}

		// DataTable: unsorted ArrowUpDown icon uses text-ink-muted instead of text-ink-muted/70
		const sortIcon = container.querySelector("#table-host th button svg");
		expect(sortIcon?.getAttribute("class")).toContain("text-ink-muted");
		expect(sortIcon?.getAttribute("class")).not.toContain("text-ink-muted/70");

		// Toast: action button uses border-current/80 instead of border-current/25
		const toastActionBtn = Array.from(container.querySelectorAll("#toast-host button")).find(
			(btn) => btn.textContent?.trim() === "Undo",
		);
		expect(toastActionBtn).toBeDefined();
		expect(toastActionBtn?.className).toContain("border-current/80");
		expect(toastActionBtn?.className).not.toContain("border-current/25");
	});
});

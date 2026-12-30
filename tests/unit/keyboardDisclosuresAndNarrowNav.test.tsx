import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Window } from "happy-dom";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { Badge, ExpandableText } from "../../src/components/ui";
import {
	BUILTIN_ATS_PORTALS,
	REQUIRED_AI_ORIGINS,
} from "../../src/core/permissions/originRegistry";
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
import { AllowedSitesView } from "../../src/features/permissions/components/AllowedSitesView";

async function flushMicrotasks() {
	await act(async () => {
		await Promise.resolve();
		await new Promise((r) => setTimeout(r, 0));
	});
}

function dispatchTrustedClick(target: EventTarget) {
	const evt = new MouseEvent("click", { bubbles: true, cancelable: true });
	Object.defineProperty(evt, "isTrusted", { value: true });
	target.dispatchEvent(evt);
}

describe("Shared keyboard disclosures and collapsible narrow navigation", () => {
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
		HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
		HTMLSelectElement: globalThis.HTMLSelectElement,
		HTMLDialogElement: globalThis.HTMLDialogElement,
		Node: globalThis.Node,
		Event: globalThis.Event,
		FocusEvent: globalThis.FocusEvent,
		KeyboardEvent: globalThis.KeyboardEvent,
		MouseEvent: globalThis.MouseEvent,
		MutationObserver: globalThis.MutationObserver,
		CSSStyleSheet: globalThis.CSSStyleSheet,
		CSS: globalThis.CSS,
		matchMedia: globalThis.matchMedia,
		chrome: (globalThis as Record<string, unknown>).chrome,
		IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
	};

	beforeEach(async () => {
		happyWindow = new Window({ url: "https://example.com/dashboard.html" });
		Object.assign(globalThis, {
			window: happyWindow,
			document: happyWindow.document,
			navigator: happyWindow.navigator,
			Element: happyWindow.Element,
			HTMLElement: happyWindow.HTMLElement,
			HTMLInputElement: happyWindow.HTMLInputElement,
			HTMLTextAreaElement: happyWindow.HTMLTextAreaElement,
			HTMLSelectElement: happyWindow.HTMLSelectElement,
			HTMLDialogElement: happyWindow.HTMLDialogElement,
			Node: happyWindow.Node,
			Event: happyWindow.Event,
			FocusEvent: happyWindow.FocusEvent,
			KeyboardEvent: happyWindow.KeyboardEvent,
			MouseEvent: happyWindow.MouseEvent,
			MutationObserver: happyWindow.MutationObserver,
			CSSStyleSheet: happyWindow.CSSStyleSheet,
			CSS: happyWindow.CSS ?? { escape: (v: string) => v },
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
		await localStore.clear();
		await happyWindow.close();

		const g = globalThis as Record<string, unknown>;
		for (const [key, value] of Object.entries(originalGlobals)) {
			if (value === undefined) {
				Reflect.deleteProperty(g, key);
			} else {
				g[key] = value;
			}
		}
	});

	it("ExpandableText toggles clamped preview and full wrapped text via native button with ARIA state and resets on text change", async () => {
		const longText =
			"Filled: Built distributed TypeScript and React systems across multiple regions with strong WCAG 2.2 accessibility guarantees and end-to-end automated testing.";
		const shortText = "Filled: Yes";

		function Harness() {
			const [value, setValue] = useState(longText);
			return (
				<div>
					<ExpandableText text={value} dataTestId="expandable-copy" />
					<button type="button" id="swap-short" onClick={() => setValue(shortText)}>
						Swap short
					</button>
				</div>
			);
		}

		root = createRootFn(container);
		await act(async () => {
			root?.render(<Harness />);
		});

		const paragraph = container.querySelector<HTMLParagraphElement>(
			'[data-testid="expandable-copy"]',
		);
		expect(paragraph).not.toBeNull();
		expect(paragraph?.getAttribute("title")).toBeNull();
		expect(paragraph?.className).toContain("line-clamp-2");
		expect(paragraph?.className).toContain("[overflow-wrap:anywhere]");

		const toggleBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
			(btn) => btn.textContent?.trim() === "Show more",
		);
		expect(toggleBtn).toBeDefined();
		expect(toggleBtn?.type).toBe("button");
		expect(toggleBtn?.getAttribute("aria-expanded")).toBe("false");
		expect(toggleBtn?.getAttribute("aria-controls")).toBe(paragraph?.id);
		expect(toggleBtn?.className).toContain("focus-visible:outline-[var(--color-focus-ring)]");

		// Expand
		await act(async () => {
			toggleBtn?.click();
		});
		expect(toggleBtn?.getAttribute("aria-expanded")).toBe("true");
		expect(toggleBtn?.textContent?.trim()).toBe("Show less");
		expect(paragraph?.className).not.toContain("line-clamp-2");

		// Collapse
		await act(async () => {
			toggleBtn?.click();
		});
		expect(toggleBtn?.getAttribute("aria-expanded")).toBe("false");
		expect(toggleBtn?.textContent?.trim()).toBe("Show more");
		expect(paragraph?.className).toContain("line-clamp-2");

		// Short text hides toggle button
		const swapBtn = container.querySelector<HTMLButtonElement>("#swap-short");
		await act(async () => {
			swapBtn?.click();
		});
		const remainingToggle = Array.from(
			container.querySelectorAll<HTMLButtonElement>("button"),
		).find(
			(btn) => btn.textContent?.trim() === "Show more" || btn.textContent?.trim() === "Show less",
		);
		expect(remainingToggle).toBeUndefined();
	});

	it("FieldAssistantCard renders long review previews through ExpandableText without hover-only title attributes", async () => {
		const longValue =
			"Authorized to work in the United States without requiring employer visa sponsorship now or in the future, including remote roles across all US time zones.";
		const field = DetectedFieldSchema.parse({
			fieldId: "review-long-1",
			selector: "#review-long-1",
			kind: "textarea",
			label: "Work Authorization Details",
			name: "work_auth_details",
			required: true,
			filled: true,
			currentValue: longValue,
			needsReview: true,
			attentionReason: "uncertain",
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<FieldAssistantCard
					fields={[field]}
					dictionaryEntries={[]}
					company="Acme"
					aiConfigured={false}
					isAutoFilling={false}
					onFocusField={() => {}}
					onAskPipo={async () => ({ ok: true })}
					onOpenAiSettings={() => {}}
					onSaveField={async () => ({ ok: true })}
					onConfirmField={() => {}}
				/>,
			);
		});

		const previewParagraph = Array.from(container.querySelectorAll("p")).find((p) =>
			p.textContent?.includes(longValue),
		);
		expect(previewParagraph).toBeDefined();
		expect(previewParagraph?.getAttribute("title")).toBeNull();
		expect(previewParagraph?.className).toContain("line-clamp-2");

		const showMoreBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
			(b) => b.textContent?.trim() === "Show more",
		);
		expect(showMoreBtn).toBeDefined();
		expect(showMoreBtn?.getAttribute("aria-expanded")).toBe("false");
		expect(showMoreBtn?.getAttribute("aria-controls")).toBe(previewParagraph?.id);

		await act(async () => {
			showMoreBtn?.click();
		});
		expect(showMoreBtn?.getAttribute("aria-expanded")).toBe("true");
		expect(showMoreBtn?.textContent?.trim()).toBe("Show less");
		expect(previewParagraph?.className).not.toContain("line-clamp-2");
	});

	it("ContentOverlay removes hover-only title attributes and provides a keyboard disclosure toggle for long preview and manual guidance text", async () => {
		const { ContentOverlayController } = await import("../../src/entrypoints/contentOverlay");
		const originalAttachShadow = happyWindow.HTMLElement.prototype.attachShadow;
		let capturedShadow: ShadowRoot | null = null;
		happyWindow.HTMLElement.prototype.attachShadow = function (init: ShadowRootInit) {
			const sr = originalAttachShadow.call(this, init);
			capturedShadow = sr as unknown as ShadowRoot;
			return sr;
		};

		const longPreviewField = DetectedFieldSchema.parse({
			fieldId: "overlay-preview-1",
			selector: "#overlay-preview-1",
			kind: "textarea",
			label: "Why do you want to join?",
			name: "why_join",
			required: true,
			filled: true,
			currentValue:
				"I am excited to build accessible developer tooling with high craft, strong keyboard ergonomics, and fast local-first workflows for engineering teams.",
			needsReview: true,
			attentionReason: "truncated",
		});

		const longManualField = DetectedFieldSchema.parse({
			fieldId: "overlay-manual-1",
			selector: "#overlay-manual-1",
			kind: "text",
			label: "Custom Portfolio Widget",
			name: "portfolio_widget",
			required: true,
			filled: false,
			needsManual: true,
			attentionReason: "needs_manual",
			manualReason:
				"This custom widget uses an embedded third-party iframe that blocks programmatic value updates; please enter your portfolio URL directly on the page.",
		});

		const overlay = new ContentOverlayController({
			onJumpToField: () => {},
			onConfirmField: async () => {},
		});

		try {
			await act(async () => {
				overlay.mount();
				overlay.updateFillStatus(5, 7, [], [longPreviewField], {
					truncatedCount: 1,
					manualFailureFields: [longManualField],
				});
			});

			const shadow = capturedShadow as ShadowRoot | null;
			expect(shadow).not.toBeNull();
			if (!shadow) return;

			const statusBtn = shadow.querySelector<HTMLButtonElement>(".pipo-pill-status");
			await act(async () => {
				if (statusBtn) dispatchTrustedClick(statusBtn);
			});

			const reasonEl = shadow.querySelector(".pipo-attention-reason");
			const previewEl = shadow.querySelector('[data-testid="pipo-attention-preview"]');
			const toggleBtn = shadow.querySelector<HTMLButtonElement>(
				'[data-testid="pipo-attention-toggle"]',
			);

			expect(reasonEl?.getAttribute("title")).toBeNull();
			expect(previewEl?.getAttribute("title")).toBeNull();
			expect(toggleBtn).not.toBeNull();
			expect(toggleBtn?.getAttribute("aria-expanded")).toBe("false");
			expect(toggleBtn?.getAttribute("aria-controls")).toBe(previewEl?.id);
			expect(toggleBtn?.textContent?.trim()).toBe("Show more");
			expect(previewEl?.className).not.toContain("pipo-attention-preview--expanded");

			// Expand preview
			await act(async () => {
				if (toggleBtn) dispatchTrustedClick(toggleBtn);
			});
			expect(toggleBtn?.getAttribute("aria-expanded")).toBe("true");
			expect(toggleBtn?.textContent?.trim()).toBe("Show less");
			expect(previewEl?.className).toContain("pipo-attention-preview--expanded");

			// Stepping to the next flagged field (manual guidance) collapses expansion;
			// simulate 400%-zoom clipped height (scrollHeight > clientHeight) to verify layout-based overflow detection
			const origClientHeight = Object.getOwnPropertyDescriptor(
				HTMLElement.prototype,
				"clientHeight",
			);
			const origScrollHeight = Object.getOwnPropertyDescriptor(
				HTMLElement.prototype,
				"scrollHeight",
			);
			Object.defineProperty(HTMLElement.prototype, "clientHeight", {
				configurable: true,
				get() {
					return this.getAttribute?.("data-testid") === "pipo-attention-guidance" ? 28 : 0;
				},
			});
			Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
				configurable: true,
				get() {
					return this.getAttribute?.("data-testid") === "pipo-attention-guidance" ? 64 : 0;
				},
			});
			try {
				const nextBtn = shadow.querySelector<HTMLButtonElement>(
					'[data-testid="pipo-attention-next"]',
				);
				await act(async () => {
					if (nextBtn) dispatchTrustedClick(nextBtn);
				});

				const guidanceEl = shadow.querySelector('[data-testid="pipo-attention-guidance"]');
				const guidanceToggle = shadow.querySelector<HTMLButtonElement>(
					'[data-testid="pipo-attention-toggle"]',
				);
				expect(guidanceEl).not.toBeNull();
				expect(guidanceEl?.getAttribute("title")).toBeNull();
				expect(guidanceToggle).not.toBeNull();
				expect(guidanceToggle?.getAttribute("aria-expanded")).toBe("false");
				expect(guidanceToggle?.getAttribute("aria-controls")).toBe(guidanceEl?.id);
				expect(guidanceEl?.className).not.toContain("pipo-attention-guidance--expanded");

				await act(async () => {
					if (guidanceToggle) dispatchTrustedClick(guidanceToggle);
				});
				expect(guidanceToggle?.getAttribute("aria-expanded")).toBe("true");
				expect(guidanceEl?.className).toContain("pipo-attention-guidance--expanded");
			} finally {
				if (origClientHeight) {
					Object.defineProperty(HTMLElement.prototype, "clientHeight", origClientHeight);
				} else {
					Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
				}
				if (origScrollHeight) {
					Object.defineProperty(HTMLElement.prototype, "scrollHeight", origScrollHeight);
				} else {
					Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
				}
			}

			// Verify overlay.css focus ring and expanded rules
			const css = readFileSync(resolve(process.cwd(), "src/entrypoints/overlay.css"), "utf8");
			expect(css).toMatch(/\.pipo-attention-toggle:focus-visible[^{]*\{[^}]*--color-focus-ring/s);
			expect(css).toMatch(/\.pipo-attention-preview--expanded\s*\{[^}]*overflow:\s*visible/s);
			expect(css).toMatch(/\.pipo-attention-guidance--expanded\s*\{[^}]*overflow:\s*visible/s);
		} finally {
			happyWindow.HTMLElement.prototype.attachShadow = originalAttachShadow;
			await act(async () => {
				overlay.unmount();
			});
		}
	});

	it("Badge supports wrap mode and AllowedSitesView reveals match patterns via keyboard-accessible Popover buttons without title tooltips", async () => {
		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<div>
					<Badge variant="primary" wrap data-testid="wrap-badge">
						Wrapping Badge Label
					</Badge>
					<Badge
						variant="neutral"
						wrap
						icon={<span aria-hidden="true">*</span>}
						data-testid="wrap-icon-badge"
					>
						Wrapping Icon Badge
					</Badge>
					<AllowedSitesView />
				</div>,
			);
		});
		await flushMicrotasks();

		const wrapBadge = container.querySelector('[data-testid="wrap-badge"]');
		expect(wrapBadge?.className).toContain("whitespace-normal");
		expect(wrapBadge?.className).toContain("[overflow-wrap:anywhere]");
		expect(wrapBadge?.className).not.toContain("truncate");

		const wrapIconBadge = container.querySelector('[data-testid="wrap-icon-badge"]');
		expect(wrapIconBadge?.className).toContain("whitespace-normal");
		expect(wrapIconBadge?.querySelector("span.truncate")).toBeNull();

		// Ensure no Badge or chip button relies on hover-only title attributes
		const firstPortal = BUILTIN_ATS_PORTALS[0];
		expect(firstPortal).toBeDefined();
		if (!firstPortal) return;
		const portalChipBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
			(btn) => btn.textContent?.includes(firstPortal.label),
		);
		expect(portalChipBtn).toBeDefined();
		if (!portalChipBtn) return;
		expect(portalChipBtn.getAttribute("title")).toBeNull();
		expect(portalChipBtn.querySelector("[title]")).toBeNull();
		expect(portalChipBtn.getAttribute("aria-expanded")).toBe("false");
		expect(portalChipBtn.className).toContain("focus-visible:outline-[var(--color-focus-ring)]");

		// Open Built-in Job Board Popover
		portalChipBtn.focus();
		await act(async () => {
			portalChipBtn.click();
		});
		expect(portalChipBtn.getAttribute("aria-expanded")).toBe("true");
		const portalPanelId = portalChipBtn.getAttribute("aria-controls") ?? "";
		const portalPanel = container.querySelector(`#${CSS.escape(portalPanelId)}`);
		expect(portalPanel).not.toBeNull();
		for (const pattern of firstPortal.patterns) {
			expect(portalPanel?.textContent).toContain(pattern);
		}

		// Escape dismisses and restores focus to trigger
		await act(async () => {
			document.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
			);
		});
		expect(portalChipBtn.getAttribute("aria-expanded")).toBe("false");
		expect(document.activeElement).toBe(portalChipBtn);

		// Open AI Service Connection Popover
		const firstAi = REQUIRED_AI_ORIGINS[0];
		expect(firstAi).toBeDefined();
		if (!firstAi) return;
		const aiChipBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
			(btn) => btn.textContent?.trim() === firstAi.label,
		);
		expect(aiChipBtn).toBeDefined();
		if (!aiChipBtn) return;
		expect(aiChipBtn.getAttribute("title")).toBeNull();
		expect(aiChipBtn.querySelector("[title]")).toBeNull();

		aiChipBtn.focus();
		await act(async () => {
			aiChipBtn.click();
		});
		expect(aiChipBtn.getAttribute("aria-expanded")).toBe("true");
		const aiPanelId = aiChipBtn.getAttribute("aria-controls") ?? "";
		const aiPanel = container.querySelector(`#${CSS.escape(aiPanelId)}`);
		expect(aiPanel?.textContent).toContain(firstAi.pattern);

		await act(async () => {
			document.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
			);
		});
		expect(aiChipBtn.getAttribute("aria-expanded")).toBe("false");
		expect(document.activeElement).toBe(aiChipBtn);
	});

	it("DashboardApp renders a collapsible vertical narrow-viewport menu with Escape focus restoration and closes on selection", async () => {
		const originalGetProfile = localStore.getProfile;
		const originalGetDictionary = localStore.getDictionary;
		const originalGetHistory = localStore.getHistory;
		const originalGetSettings = localStore.getSettings;
		const originalListQuarantines = localStore.listQuarantines;

		localStore.getProfile = async () => CandidateProfileSchema.parse({ onboardingCompleted: true });
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});
		localStore.listQuarantines = async () => [];

		try {
			root = createRootFn(container);
			await act(async () => {
				root?.render(<DashboardApp />);
			});
			await flushMicrotasks();

			const toggleBtn = container.querySelector<HTMLButtonElement>(
				'[data-testid="dashboard-mobile-nav-toggle"]',
			);
			const nav = container.querySelector<HTMLElement>('nav[aria-label="Dashboard sections"]');
			expect(toggleBtn).not.toBeNull();
			expect(nav).not.toBeNull();
			expect(toggleBtn?.getAttribute("aria-expanded")).toBe("false");
			expect(toggleBtn?.getAttribute("aria-controls")).toBe(nav?.id);
			expect(toggleBtn?.textContent).toContain("Profile");
			expect(toggleBtn?.className).toContain("focus-visible:outline-[var(--color-focus-ring)]");
			expect(nav?.className).toContain("hidden");
			expect(nav?.className).toContain("md:flex");
			expect(nav?.className).not.toContain("overflow-x-auto");

			// Open menu
			await act(async () => {
				toggleBtn?.click();
			});
			expect(toggleBtn?.getAttribute("aria-expanded")).toBe("true");
			expect(nav?.className).not.toContain("hidden");
			expect(nav?.className).toContain("flex-col");

			// All 10 sections are reachable inside the vertical menu
			const navButtons = Array.from(nav?.querySelectorAll<HTMLButtonElement>("button") ?? []);
			expect(navButtons.length).toBe(10);

			// Escape closes menu and restores focus to toggle button
			const thirdNavBtn = navButtons[2];
			expect(thirdNavBtn).toBeDefined();
			if (!thirdNavBtn) return;
			thirdNavBtn.focus();
			expect(document.activeElement).toBe(thirdNavBtn);
			await act(async () => {
				document.dispatchEvent(
					new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
				);
			});
			expect(toggleBtn?.getAttribute("aria-expanded")).toBe("false");
			expect(nav?.className).toContain("hidden");
			expect(document.activeElement).toBe(toggleBtn);

			// Re-open and select Allowed Sites -> loads section and closes menu
			await act(async () => {
				toggleBtn?.click();
			});
			expect(toggleBtn?.getAttribute("aria-expanded")).toBe("true");
			const allowedSitesBtn = navButtons.find((b) => b.textContent?.trim() === "Allowed Sites");
			expect(allowedSitesBtn).toBeDefined();
			await act(async () => {
				allowedSitesBtn?.click();
			});
			expect(toggleBtn?.getAttribute("aria-expanded")).toBe("false");
			expect(toggleBtn?.textContent).toContain("Allowed Sites");
			expect(window.location.hash).toBe("#permissions");
		} finally {
			localStore.getProfile = originalGetProfile;
			localStore.getDictionary = originalGetDictionary;
			localStore.getHistory = originalGetHistory;
			localStore.getSettings = originalGetSettings;
			localStore.listQuarantines = originalListQuarantines;
		}
	});
});

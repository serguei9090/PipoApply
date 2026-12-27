import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import {
	CandidateProfileSchema,
	DetectedFieldSchema,
	DictionaryStoreSchema,
	ExtensionSettingsSchema,
	FrameScanSummarySchema,
	HistoryStoreSchema,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";
import { SidePanelApp } from "../../src/entrypoints/sidepanel/SidePanelApp";
import { OnboardingWizard } from "../../src/features/onboarding/components/OnboardingWizard";
import { ProfileStrengthCard } from "../../src/features/onboarding/components/ProfileStrengthCard";
import { ProfileDiffView } from "../../src/features/vault/components/ProfileDiffModal";
import type { ProfileDiffResult } from "../../src/features/vault/utils/profileDiff";

const FOCUS_RING_CLASSES = [
	"focus-visible:outline-2",
	"focus-visible:outline-offset-2",
	"focus-visible:outline-[var(--color-focus-ring)]",
];

async function flushMicrotasks() {
	await act(async () => {
		await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

function makeMockPort(name = "pipoapply-sidepanel") {
	const posted: unknown[] = [];
	const messageListeners: Array<(msg: unknown) => void> = [];
	const disconnectListeners: Array<() => void> = [];
	const port = {
		name,
		postMessage: (msg: unknown) => {
			posted.push(msg);
		},
		disconnect: () => {
			for (const listener of [...disconnectListeners]) {
				listener();
			}
		},
		onMessage: {
			addListener: (fn: (msg: unknown) => void) => {
				messageListeners.push(fn);
			},
			removeListener: (fn: (msg: unknown) => void) => {
				const idx = messageListeners.indexOf(fn);
				if (idx >= 0) messageListeners.splice(idx, 1);
			},
		},
		onDisconnect: {
			addListener: (fn: () => void) => {
				disconnectListeners.push(fn);
			},
			removeListener: (fn: () => void) => {
				const idx = disconnectListeners.indexOf(fn);
				if (idx >= 0) disconnectListeners.splice(idx, 1);
			},
		},
	} as unknown as chrome.runtime.Port;

	return {
		port,
		posted,
		emitMessage(msg: unknown) {
			for (const fn of [...messageListeners]) {
				fn(msg);
			}
		},
		emitDisconnect() {
			for (const fn of [...disconnectListeners]) {
				fn();
			}
		},
	};
}

describe("ARIA wiring, focus rings, overlay noise, and global shortcuts", () => {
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
		HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
		HTMLSelectElement: globalThis.HTMLSelectElement,
		Node: globalThis.Node,
		Event: globalThis.Event,
		MouseEvent: globalThis.MouseEvent,
		KeyboardEvent: globalThis.KeyboardEvent,
		MutationObserver: globalThis.MutationObserver,
		CSSStyleSheet: globalThis.CSSStyleSheet,
		CSS: globalThis.CSS,
		matchMedia: globalThis.matchMedia,
		chrome: (globalThis as Record<string, unknown>).chrome,
		IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
	};

	beforeEach(async () => {
		happyWindow = new Window({ url: "https://example.com/sidepanel.html" });
		Object.assign(globalThis, {
			window: happyWindow,
			document: happyWindow.document,
			navigator: happyWindow.navigator,
			HTMLElement: happyWindow.HTMLElement,
			HTMLInputElement: happyWindow.HTMLInputElement,
			HTMLTextAreaElement: happyWindow.HTMLTextAreaElement,
			HTMLSelectElement: happyWindow.HTMLSelectElement,
			Node: happyWindow.Node,
			Event: happyWindow.Event,
			MouseEvent: happyWindow.MouseEvent,
			KeyboardEvent: happyWindow.KeyboardEvent,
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
		Object.assign(globalThis, originalGlobals);
	});

	it("SidePanelApp wires tablist/tabpanel ARIA, roving tabIndex, arrow/Home/End keyboard switching, shortcut hints, and port windowId registration", async () => {
		const mockPort = makeMockPort("pipoapply-sidepanel");
		await localStore.setProfile(
			CandidateProfileSchema.parse({
				personal: {
					firstName: "Ada",
					lastName: "Lovelace",
					email: "ada@example.com",
					phone: "555-0100",
					country: "United States",
				},
				workAuthorization: {
					authorizedInUS: true,
					requiresSponsorship: false,
				},
				variants: [
					{
						id: "v1",
						name: "SWE Resume",
						fileName: "ada.pdf",
						rawText: "TypeScript React Node.js Python GraphQL",
						createdAt: "2026-01-01T00:00:00.000Z",
						updatedAt: "2026-01-01T00:00:00.000Z",
					},
				],
				activeVariantId: "v1",
			}),
		);
		await localStore.setDictionary(DictionaryStoreSchema.parse({}));
		await localStore.setHistory(HistoryStoreSchema.parse({}));
		await localStore.setSettings(ExtensionSettingsSchema.parse({}));

		const scanSummary = FrameScanSummarySchema.parse({
			frameId: 0,
			url: "https://boards.greenhouse.io/acme/jobs/123",
			atsPlatform: "greenhouse",
			company: "Acme",
			role: "Software Engineer",
			jobKey: "greenhouse:acme:123",
			jobDescription: "Looking for TypeScript, React, Node.js, and GraphQL experience.",
			fieldCount: 2,
			requiredCount: 1,
			fields: [
				DetectedFieldSchema.parse({
					fieldId: "f1",
					label: "First Name",
					kind: "text",
					required: true,
					filled: false,
					selector: "#first_name",
				}),
			],
		});

		(globalThis as Record<string, unknown>).chrome = {
			windows: {
				getCurrent: async () => ({ id: 42 }),
			},
			tabs: {
				query: async () => [
					{ id: 7, windowId: 42, active: true, url: "https://boards.greenhouse.io/acme/jobs/123" },
				],
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
			},
			permissions: {
				contains: async () => true,
			},
			runtime: {
				connect: () => mockPort.port,
				sendMessage: async (msg: { type?: string }) => {
					if (msg?.type === "SCAN_FRAME") {
						return { type: "SCAN_RESULT", tabId: 7, summary: scanSummary };
					}
					return { ok: true };
				},
				onMessage: { addListener: () => {}, removeListener: () => {} },
			},
			storage: {
				onChanged: { addListener: () => {}, removeListener: () => {} },
			},
		};

		root = createRootFn(container);
		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		// Port registered its windowId
		expect(mockPort.posted).toContainEqual({ type: "REGISTER_SIDEPANEL", windowId: 42 });

		// Inline shortcut hints are visible
		expect(container.textContent).toContain("Alt+Shift+F");
		expect(container.textContent).toContain("Alt+Shift+P");

		// Tablist & tabpanel ARIA wiring
		const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
		expect(tabs.length).toBe(2);
		const [autofillTab, profileTab] = tabs;
		expect(autofillTab?.id).toBe("sidepanel-tab-autofill");
		expect(profileTab?.id).toBe("sidepanel-tab-profile");
		expect(autofillTab?.getAttribute("aria-selected")).toBe("true");
		expect(autofillTab?.getAttribute("tabindex")).toBe("0");
		expect(profileTab?.getAttribute("aria-selected")).toBe("false");
		expect(profileTab?.getAttribute("tabindex")).toBe("-1");

		const autofillPanelId = autofillTab?.getAttribute("aria-controls");
		expect(autofillPanelId).toBe("sidepanel-panel-autofill");
		const autofillPanel = container.querySelector(`#${autofillPanelId}`);
		expect(autofillPanel?.getAttribute("role")).toBe("tabpanel");
		expect(autofillPanel?.getAttribute("aria-labelledby")).toBe("sidepanel-tab-autofill");

		// Custom buttons in SidePanelApp expose standard focus-visible ring classes
		const keywordsButton = Array.from(container.querySelectorAll("button")).find((b) =>
			b.textContent?.includes("Keywords"),
		);
		expect(keywordsButton).toBeDefined();
		for (const cls of FOCUS_RING_CLASSES) {
			expect(keywordsButton?.className).toContain(cls);
		}

		const dictionaryButton = Array.from(container.querySelectorAll("button")).find((b) =>
			b.textContent?.includes("Dictionary"),
		);
		expect(dictionaryButton).toBeDefined();
		for (const cls of FOCUS_RING_CLASSES) {
			expect(dictionaryButton?.className).toContain(cls);
		}

		// ArrowRight switches to Profile tab and moves focus
		autofillTab?.focus();
		await act(async () => {
			autofillTab?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
			);
		});
		expect(profileTab?.getAttribute("aria-selected")).toBe("true");
		expect(profileTab?.getAttribute("tabindex")).toBe("0");
		expect(autofillTab?.getAttribute("tabindex")).toBe("-1");
		expect(document.activeElement).toBe(profileTab ?? null);

		const profilePanel = container.querySelector("#sidepanel-panel-profile");
		expect(profilePanel?.getAttribute("role")).toBe("tabpanel");
		expect(profilePanel?.getAttribute("aria-labelledby")).toBe("sidepanel-tab-profile");

		// Home switches back to Autofill and focuses it
		await act(async () => {
			profileTab?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }),
			);
		});
		expect(autofillTab?.getAttribute("aria-selected")).toBe("true");
		expect(document.activeElement).toBe(autofillTab ?? null);

		// End switches to Profile and focuses it
		await act(async () => {
			autofillTab?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }),
			);
		});
		expect(profileTab?.getAttribute("aria-selected")).toBe("true");
		expect(document.activeElement).toBe(profileTab ?? null);

		// ArrowLeft switches back to Autofill
		await act(async () => {
			profileTab?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }),
			);
		});
		expect(autofillTab?.getAttribute("aria-selected")).toBe("true");
		expect(document.activeElement).toBe(autofillTab ?? null);

		// COMMAND_ERROR posted over port shows user-visible toast
		await act(async () => {
			mockPort.emitMessage({
				type: "COMMAND_ERROR",
				message: "PipoApply cannot autofill this page.",
			});
		});
		expect(container.textContent).toContain("PipoApply cannot autofill this page.");
	});

	it("Custom buttons in ProfileStrengthCard and ProfileDiffView include standard focus-visible rings", async () => {
		const profile = CandidateProfileSchema.parse({
			personal: { firstName: "Ada", email: "ada@example.com" },
		});
		const readyProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Ada",
				lastName: "Lovelace",
				email: "ada@example.com",
				country: "United States",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
		});
		const diff: ProfileDiffResult = {
			isPopulatedProfile: true,
			hasChanges: true,
			personalDiffs: [
				{
					key: "firstName",
					label: "First Name",
					currentValue: "Ada",
					incomingValue: "Augusta",
					kind: "changed",
				},
			],
			experienceDiff: {
				hasChanges: false,
				currentCount: 0,
				incomingCount: 0,
				currentPreview: [],
				incomingPreview: [],
			},
			educationDiff: {
				hasChanges: false,
				currentCount: 0,
				incomingCount: 0,
				currentPreview: [],
				incomingPreview: [],
			},
		};

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<div>
					<div id="strength-card-compact">
						<ProfileStrengthCard profile={readyProfile} compact onNavigate={() => {}} />
					</div>
					<div id="strength-card">
						<ProfileStrengthCard profile={profile} onNavigate={() => {}} />
					</div>
					<div id="diff-view">
						<ProfileDiffView
							variantName="Resume v2"
							diff={diff}
							onApply={() => {}}
							onKeepCurrent={() => {}}
						/>
					</div>
				</div>,
			);
		});

		const strengthToggle = container.querySelector("#strength-card-compact button[aria-expanded]");
		expect(strengthToggle).not.toBeNull();
		for (const cls of FOCUS_RING_CLASSES) {
			expect(strengthToggle?.className).toContain(cls);
		}

		const strengthDismiss = container.querySelector(
			'#strength-card-compact button[aria-label="Dismiss profile strength"]',
		);
		expect(strengthDismiss).not.toBeNull();
		for (const cls of FOCUS_RING_CLASSES) {
			expect(strengthDismiss?.className).toContain(cls);
		}

		const strengthAction = container.querySelector("#strength-card li button");
		expect(strengthAction).not.toBeNull();
		for (const cls of FOCUS_RING_CLASSES) {
			expect(strengthAction?.className).toContain(cls);
		}

		const diffBackBtn = Array.from(container.querySelectorAll("#diff-view button")).find((b) =>
			b.textContent?.includes("Back to Resume Vault"),
		);
		expect(diffBackBtn).toBeDefined();
		for (const cls of FOCUS_RING_CLASSES) {
			expect(diffBackBtn?.className).toContain(cls);
		}
	});

	it("OnboardingWizard sets aria-current='step' on active step, disables unreachable future steps, and applies focus rings", async () => {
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
		expect(stepButtons.length).toBe(3);

		const [step1, step2, step3] = stepButtons;
		expect(step1?.getAttribute("aria-current")).toBe("step");
		expect(step1?.disabled).toBe(false);
		expect(step1?.className).toContain("cursor-pointer");

		// Step 2 is reachable from Step 1
		expect(step2?.getAttribute("aria-current")).toBeNull();
		expect(step2?.disabled).toBe(false);

		// Step 3 is unreachable from Step 1: must be disabled and non-pointer
		expect(step3?.getAttribute("aria-current")).toBeNull();
		expect(step3?.disabled).toBe(true);
		expect(step3?.className).toContain("cursor-not-allowed");
		expect(step3?.className).not.toContain("cursor-pointer");

		for (const btn of stepButtons) {
			for (const cls of FOCUS_RING_CLASSES) {
				expect(btn.className).toContain(cls);
			}
		}
	});

	it("ContentOverlayController keeps polite live region quiet during per-field ticks, wires aria-controls, and handles Escape only when expanded", async () => {
		const captured: { shadow: ShadowRoot | null } = { shadow: null };
		const origAttachShadow = happyWindow.HTMLElement.prototype.attachShadow;
		happyWindow.HTMLElement.prototype.attachShadow = function (init: ShadowRootInit) {
			const shadow = origAttachShadow.call(this, init);
			captured.shadow = shadow as unknown as ShadowRoot;
			return shadow;
		};

		const { ContentOverlayController, OVERLAY_HOST_ID } = await import(
			"../../src/entrypoints/contentOverlay"
		);
		const overlay = new ContentOverlayController({ onJumpToField: () => {} });
		try {
			await act(async () => {
				overlay.updateFillStatus(0, 4, []);
			});

			const shadow = captured.shadow;
			expect(shadow).not.toBeNull();
			const statusRegion = shadow?.querySelector('[role="status"][aria-live="polite"]');
			expect(statusRegion?.textContent).toBe("");

			// Fill start announces once
			await act(async () => {
				overlay.setFilling(true, 4);
			});
			const startAnnouncement = statusRegion?.textContent;
			expect(startAnnouncement).toContain("Autofill started");

			// Per-field progress ticks update visible pill label but do NOT mutate live region
			await act(async () => {
				overlay.setFillProgress(1, 4, "First Name");
			});
			expect(shadow?.querySelector(".pipo-pill-status")?.textContent).toContain("First Name");
			expect(statusRegion?.textContent).toBe(startAnnouncement);

			await act(async () => {
				overlay.setFillProgress(2, 4, "Last Name");
			});
			expect(shadow?.querySelector(".pipo-pill-status")?.textContent).toContain("Last Name");
			expect(statusRegion?.textContent).toBe(startAnnouncement);

			// Fill completion announces summary once
			await act(async () => {
				overlay.setFilling(false);
				overlay.updateFillStatus(4, 4, []);
			});
			expect(statusRegion?.textContent).toContain("PipoApply: 4/4 filled");

			// Status notice (e.g. error/cancel) is announced
			await act(async () => {
				overlay.setStatusNotice("Could not autofill this page.", 0);
			});
			expect(statusRegion?.textContent).toContain("Could not autofill this page.");

			// Escape while collapsed does NOT block native page Escape listeners
			const pageEscapeState: { prevented: boolean | null } = { prevented: null };
			const pageListener = (e: KeyboardEvent) => {
				pageEscapeState.prevented = e.defaultPrevented;
			};
			document.addEventListener("keydown", pageListener);
			document.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
			);
			document.removeEventListener("keydown", pageListener);
			expect(pageEscapeState.prevented).toBe(false);

			// Expanding tray exposes #pipo-pill-actions wired to toggle button via aria-controls
			const toggleBtn = shadow?.querySelector<HTMLButtonElement>(".pipo-pill-status");
			expect(toggleBtn?.getAttribute("aria-controls")).toBe("pipo-pill-actions");
			expect(toggleBtn?.getAttribute("aria-expanded")).toBe("false");

			await act(async () => {
				const clickEvent = new MouseEvent("click", { bubbles: true, cancelable: true });
				Object.defineProperty(clickEvent, "isTrusted", { value: true });
				toggleBtn?.dispatchEvent(clickEvent);
			});
			expect(toggleBtn?.getAttribute("aria-expanded")).toBe("true");
			expect(shadow?.querySelector("#pipo-pill-actions")).not.toBeNull();

			// Pressing Escape collapses tray and returns focus to toggle button
			await act(async () => {
				const escEvent = new KeyboardEvent("keydown", {
					key: "Escape",
					bubbles: true,
					cancelable: true,
				});
				shadow?.querySelector(".pipo-pill-container")?.dispatchEvent(escEvent);
				expect(escEvent.defaultPrevented).toBe(true);
			});
			expect(toggleBtn?.getAttribute("aria-expanded")).toBe("false");
			expect(shadow?.querySelector("#pipo-pill-actions")).toBeNull();
			expect(shadow?.activeElement).toBe(toggleBtn);
		} finally {
			happyWindow.HTMLElement.prototype.attachShadow = origAttachShadow;
			await act(async () => {
				overlay.unmount();
			});
			expect(document.getElementById(OVERLAY_HOST_ID)).toBeNull();
		}
	});

	it("ContentOverlayController lets Escape pass through to host ATS inputs during expanded Review and draftError states while keeping in-overlay Escape scoped", async () => {
		const captured: { shadow: ShadowRoot | null } = { shadow: null };
		const origAttachShadow = happyWindow.HTMLElement.prototype.attachShadow;
		happyWindow.HTMLElement.prototype.attachShadow = function (init: ShadowRootInit) {
			const shadow = origAttachShadow.call(this, init);
			captured.shadow = shadow as unknown as ShadowRoot;
			return shadow;
		};

		const hostInput = document.createElement("input");
		hostInput.id = "ats-dropdown";
		container.appendChild(hostInput);

		const flaggedField = DetectedFieldSchema.parse({
			fieldId: "f-dropdown",
			label: "Work Authorization",
			kind: "select",
			required: true,
			filled: false,
			selector: "#ats-dropdown",
			needsReview: true,
		});
		const textField = DetectedFieldSchema.parse({
			fieldId: "f-essay",
			label: "Why do you want to join?",
			kind: "textarea",
			required: false,
			filled: false,
			selector: "#ats-dropdown",
		});

		const { ContentOverlayController } = await import("../../src/entrypoints/contentOverlay");
		const overlay = new ContentOverlayController({
			onJumpToField: () => {
				hostInput.focus();
			},
			onAskAiDraft: async () => ({
				ok: false,
				error: "API key missing",
				code: "MISSING_API_KEY",
			}),
		});

		try {
			await act(async () => {
				overlay.setAiConfigured(true);
				overlay.updateFillStatus(1, 2, [flaggedField], [flaggedField]);
				overlay.setFocusedTextField(textField);
			});

			const shadow = captured.shadow;
			expect(shadow).not.toBeNull();

			// Click Review -> expands tray and jumps focus to host ATS input
			const reviewBtn = Array.from(
				shadow?.querySelectorAll<HTMLButtonElement>("button") ?? [],
			).find((b) => b.textContent?.trim() === "Review");
			expect(reviewBtn).toBeDefined();
			await act(async () => {
				const clickEvent = new MouseEvent("click", { bubbles: true, cancelable: true });
				Object.defineProperty(clickEvent, "isTrusted", { value: true });
				reviewBtn?.dispatchEvent(clickEvent);
			});

			const toggleBtn = shadow?.querySelector<HTMLButtonElement>(".pipo-pill-status");
			expect(toggleBtn?.getAttribute("aria-expanded")).toBe("true");
			expect(document.activeElement).toBe(hostInput);

			// Dispatch Escape on focused host input while expanded -> must NOT be prevented or collapse tray or steal focus
			const hostEscapeState: { prevented: boolean | null } = { prevented: null };
			const hostEscListener = (e: KeyboardEvent) => {
				hostEscapeState.prevented = e.defaultPrevented;
			};
			hostInput.addEventListener("keydown", hostEscListener);
			const hostExpandedEsc = new KeyboardEvent("keydown", {
				key: "Escape",
				bubbles: true,
				cancelable: true,
			});
			await act(async () => {
				hostInput.dispatchEvent(hostExpandedEsc);
			});
			hostInput.removeEventListener("keydown", hostEscListener);

			expect(hostExpandedEsc.defaultPrevented).toBe(false);
			expect(hostEscapeState.prevented).toBe(false);
			expect(toggleBtn?.getAttribute("aria-expanded")).toBe("true");
			expect(shadow?.querySelector("#pipo-pill-actions")).not.toBeNull();
			expect(document.activeElement).toBe(hostInput);

			// Trigger Ask Pipo draftError while keeping focus on host input
			const askBtn = Array.from(shadow?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
				(b) => b.textContent?.includes("Ask Pipo"),
			);
			expect(askBtn).toBeDefined();
			await act(async () => {
				const clickEvent = new MouseEvent("click", { bubbles: true, cancelable: true });
				Object.defineProperty(clickEvent, "isTrusted", { value: true });
				askBtn?.dispatchEvent(clickEvent);
			});
			await flushMicrotasks();
			expect(shadow?.querySelector('[data-testid="pipo-draft-error-popover"]')).not.toBeNull();

			hostInput.focus();
			expect(document.activeElement).toBe(hostInput);

			// Dispatch Escape on focused host input while draftError is visible -> must NOT be prevented or steal focus
			const hostDraftEsc = new KeyboardEvent("keydown", {
				key: "Escape",
				bubbles: true,
				cancelable: true,
			});
			await act(async () => {
				hostInput.dispatchEvent(hostDraftEsc);
			});
			expect(hostDraftEsc.defaultPrevented).toBe(false);
			expect(shadow?.querySelector('[data-testid="pipo-draft-error-popover"]')).not.toBeNull();
			expect(document.activeElement).toBe(hostInput);

			// Move focus inside .pipo-pill-container -> first Escape closes draftError, second Escape collapses tray and focuses .pipo-pill-status
			const pillContainer = shadow?.querySelector<HTMLElement>(".pipo-pill-container");
			const errorDismissBtn = shadow?.querySelector<HTMLButtonElement>(
				'[data-testid="pipo-draft-error-popover"] .pipo-pill-link',
			);
			expect(errorDismissBtn).not.toBeNull();
			await act(async () => {
				errorDismissBtn?.focus();
			});
			const inOverlayDraftEsc = new KeyboardEvent("keydown", {
				key: "Escape",
				bubbles: true,
				cancelable: true,
			});
			await act(async () => {
				errorDismissBtn?.dispatchEvent(inOverlayDraftEsc);
			});
			expect(inOverlayDraftEsc.defaultPrevented).toBe(true);
			expect(shadow?.querySelector('[data-testid="pipo-draft-error-popover"]')).toBeNull();
			expect(toggleBtn?.getAttribute("aria-expanded")).toBe("true");
			expect(shadow?.activeElement).toBe(askBtn);

			const inOverlayExpandEsc = new KeyboardEvent("keydown", {
				key: "Escape",
				bubbles: true,
				cancelable: true,
			});
			await act(async () => {
				pillContainer?.dispatchEvent(inOverlayExpandEsc);
			});
			expect(inOverlayExpandEsc.defaultPrevented).toBe(true);
			expect(toggleBtn?.getAttribute("aria-expanded")).toBe("false");
			expect(shadow?.activeElement).toBe(toggleBtn);
		} finally {
			happyWindow.HTMLElement.prototype.attachShadow = origAttachShadow;
			await act(async () => {
				overlay.unmount();
			});
		}
	});

	it("ContentOverlayController.dismiss restores host focus when dismissed from inside the pill, falls back safely, and preserves host focus on programmatic dismiss", async () => {
		const captured: { shadow: ShadowRoot | null } = { shadow: null };
		const origAttachShadow = happyWindow.HTMLElement.prototype.attachShadow;
		happyWindow.HTMLElement.prototype.attachShadow = function (init: ShadowRootInit) {
			const shadow = origAttachShadow.call(this, init);
			captured.shadow = shadow as unknown as ShadowRoot;
			return shadow;
		};

		const mainEl = document.createElement("main");
		const hostInput = document.createElement("input");
		hostInput.id = "host-email";
		const removableInput = document.createElement("input");
		removableInput.id = "host-temp";
		mainEl.appendChild(hostInput);
		mainEl.appendChild(removableInput);
		container.appendChild(mainEl);

		const { ContentOverlayController } = await import("../../src/entrypoints/contentOverlay");

		// 1. Dismissing from inside the pill restores focus to the prior connected host element
		const overlay1 = new ContentOverlayController({ onJumpToField: () => {} });
		try {
			await act(async () => {
				overlay1.updateFillStatus(0, 2, []);
			});
			const shadow1 = captured.shadow;
			const dismissBtn1 = Array.from(
				shadow1?.querySelectorAll<HTMLButtonElement>("button") ?? [],
			).find((b) => b.textContent?.trim() === "Dismiss");
			expect(dismissBtn1).toBeDefined();

			hostInput.focus();
			expect(document.activeElement).toBe(hostInput);

			await act(async () => {
				dismissBtn1?.focus();
			});
			expect(shadow1?.activeElement).toBe(dismissBtn1);

			await act(async () => {
				const clickEvent = new MouseEvent("click", { bubbles: true, cancelable: true });
				Object.defineProperty(clickEvent, "isTrusted", { value: true });
				dismissBtn1?.dispatchEvent(clickEvent);
			});

			expect(overlay1.isDismissed()).toBe(true);
			expect(document.activeElement).toBe(hostInput);
			expect(document.activeElement).not.toBe(document.body);
		} finally {
			await act(async () => {
				overlay1.unmount();
			});
		}

		// 2. Dismissing from inside the pill when prior host element was removed falls back to visible save toast, or to host landmark/control
		const overlay2 = new ContentOverlayController({ onJumpToField: () => {} });
		try {
			await act(async () => {
				overlay2.updateFillStatus(0, 2, []);
				overlay2.showSaveToast("Saved answer", { onUndo: () => {} });
			});
			const shadow2 = captured.shadow;
			const dismissBtn2 = Array.from(
				shadow2?.querySelectorAll<HTMLButtonElement>(".pipo-pill button") ?? [],
			).find((b) => b.textContent?.trim() === "Dismiss");
			expect(dismissBtn2).toBeDefined();

			removableInput.focus();
			await act(async () => {
				dismissBtn2?.focus();
			});
			removableInput.remove();

			await act(async () => {
				overlay2.dismiss();
			});

			const saveToastUndoBtn = shadow2?.querySelector<HTMLButtonElement>(
				'[data-testid="pipo-save-toast"] button',
			);
			expect(saveToastUndoBtn).not.toBeNull();
			expect(shadow2?.activeElement).toBe(saveToastUndoBtn);
		} finally {
			await act(async () => {
				overlay2.unmount();
			});
		}

		// 3. Dismissing from inside the pill with detached prior host element and no save toast falls back to host landmark
		const detachedInput = document.createElement("input");
		detachedInput.id = "host-detached";
		mainEl.appendChild(detachedInput);
		const overlay3 = new ContentOverlayController({ onJumpToField: () => {} });
		try {
			await act(async () => {
				overlay3.updateFillStatus(0, 2, []);
			});
			const shadow3 = captured.shadow;
			const dismissBtn3 = Array.from(
				shadow3?.querySelectorAll<HTMLButtonElement>("button") ?? [],
			).find((b) => b.textContent?.trim() === "Dismiss");
			expect(dismissBtn3).toBeDefined();

			detachedInput.focus();
			await act(async () => {
				dismissBtn3?.focus();
			});
			detachedInput.remove();

			await act(async () => {
				overlay3.dismiss();
			});

			expect(document.activeElement).toBe(mainEl);
			expect(document.activeElement).not.toBe(document.body);
		} finally {
			await act(async () => {
				overlay3.unmount();
			});
		}

		// 4. Programmatic dismiss while focus is already on a host input leaves focus on that host input
		const overlay4 = new ContentOverlayController({ onJumpToField: () => {} });
		try {
			await act(async () => {
				overlay4.updateFillStatus(0, 2, []);
			});
			const shadow4 = captured.shadow;
			const toggleBtn4 = shadow4?.querySelector<HTMLButtonElement>(".pipo-pill-status");
			hostInput.focus();
			await act(async () => {
				toggleBtn4?.focus();
			});
			// Return focus to host input before programmatic dismiss
			hostInput.focus();
			expect(document.activeElement).toBe(hostInput);

			await act(async () => {
				overlay4.dismiss();
			});

			expect(overlay4.isDismissed()).toBe(true);
			expect(document.activeElement).toBe(hostInput);
		} finally {
			happyWindow.HTMLElement.prototype.attachShadow = origAttachShadow;
			await act(async () => {
				overlay4.unmount();
			});
		}
	});

	it("background toggle-sidepanel scopes closing by windowId and opens Window B without closing Window A", async () => {
		const openedCalls: Array<{ windowId?: number; tabId?: number }> = [];
		(globalThis as Record<string, unknown>).chrome = {
			sidePanel: {
				setPanelBehavior: async () => {},
				open: async (opts: { windowId?: number; tabId?: number }) => {
					openedCalls.push(opts);
				},
			},
			tabs: {
				query: async () => [],
			},
		};
		const { handleSidePanelPortConnect, handleToggleSidePanelCommand } = await import(
			"../../src/entrypoints/background"
		);

		const portA = makeMockPort("pipoapply-sidepanel");
		handleSidePanelPortConnect(portA.port);
		portA.emitMessage({ type: "REGISTER_SIDEPANEL", windowId: 100 });

		try {
			// Pressing Alt+Shift+P in Window B (windowId 200) opens Window B without closing Window A
			handleToggleSidePanelCommand({ id: 2, windowId: 200 } as chrome.tabs.Tab);
			expect(portA.posted).toEqual([]);
			expect(openedCalls).toEqual([{ windowId: 200 }]);

			// Pressing Alt+Shift+P in Window A (windowId 100) closes Window A
			handleToggleSidePanelCommand({ id: 1, windowId: 100 } as chrome.tabs.Tab);
			expect(portA.posted).toEqual([{ type: "CLOSE_SIDEPANEL" }]);
		} finally {
			portA.emitDisconnect();
		}
	});

	it("background handleFillPageCommand surfaces errors to open side panel and active tab overlay instead of swallowing silently", async () => {
		const origGetProfile = localStore.getProfile;
		localStore.getProfile = async () =>
			CandidateProfileSchema.parse({
				personal: {
					firstName: "Ada",
					lastName: "Lovelace",
					email: "ada@example.com",
					phone: "555-0100",
					country: "United States",
				},
				workAuthorization: {
					authorizedInUS: true,
					requiresSponsorship: false,
				},
			});
		const tabNotices: Array<{ tabId: number; message: unknown }> = [];
		(globalThis as Record<string, unknown>).chrome = {
			sidePanel: {
				setPanelBehavior: async () => {},
			},
			tabs: {
				query: async () => [{ id: 55, windowId: 300, url: "chrome://extensions" }],
				get: async (id: number) => ({
					id,
					windowId: 300,
					title: "Test Page",
					url: id === 55 ? "chrome://extensions" : "https://example.com/no-form",
				}),
				sendMessage: async (tabId: number, message: unknown) => {
					if ((message as { type?: string })?.type === "SHOW_STATUS_NOTICE") {
						tabNotices.push({ tabId, message });
						return { ok: true };
					}
					throw new Error("Could not establish connection");
				},
			},
			storage: {
				session: {
					get: async () => ({}),
					set: async () => {},
				},
			},
			scripting: {
				executeScript: async () => {
					throw new Error("Cannot access a chrome:// URL");
				},
			},
		};
		const { handleFillPageCommand, handleSidePanelPortConnect } = await import(
			"../../src/entrypoints/background"
		);

		const sidePanelPort = makeMockPort("pipoapply-sidepanel");
		handleSidePanelPortConnect(sidePanelPort.port);
		sidePanelPort.emitMessage({ type: "REGISTER_SIDEPANEL", windowId: 300 });

		try {
			// Unsupported chrome:// URL surfaces actionable error
			await handleFillPageCommand({
				id: 55,
				windowId: 300,
				url: "chrome://extensions",
			} as chrome.tabs.Tab);

			expect(sidePanelPort.posted).toEqual([
				{
					type: "COMMAND_ERROR",
					message: "PipoApply cannot autofill this page. Open a supported web page and try again.",
				},
			]);

			// Unfillable https:// page where content script fails surfaces error to both side panel and tab
			sidePanelPort.posted.length = 0;
			tabNotices.length = 0;
			await handleFillPageCommand({
				id: 56,
				windowId: 300,
				url: "https://example.com/no-form",
			} as chrome.tabs.Tab);

			expect(sidePanelPort.posted.length).toBe(1);
			expect((sidePanelPort.posted[0] as { type?: string }).type).toBe("COMMAND_ERROR");
			expect((sidePanelPort.posted[0] as { message?: string }).message).toContain(
				"Could not autofill this page",
			);
			expect(tabNotices.length).toBe(1);
			expect(tabNotices[0]?.tabId).toBe(56);
			expect((tabNotices[0]?.message as { type?: string }).type).toBe("SHOW_STATUS_NOTICE");
		} finally {
			sidePanelPort.emitDisconnect();
			localStore.getProfile = origGetProfile;
		}
	});
});

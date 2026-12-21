import { afterEach, describe, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { ToastProvider } from "../../src/components/ui";
import { FIELD_HIGHLIGHT_ATTR } from "../../src/core/engine";
import {
	type FillCompleteMessage,
	type PipoMessage,
	PipoMessageSchema,
	type ScanResultMessage,
} from "../../src/core/messaging/protocol";
import {
	PROFILE_INCOMPLETE_NOTICE,
	evaluateFillReadiness,
	getGateReadiness,
} from "../../src/core/profile/fillReadiness";
import {
	type CandidateProfile,
	CandidateProfileSchema,
	DetectedFieldSchema,
	DictionaryStoreSchema,
	ExtensionSettingsSchema,
	type FrameScanSummary,
	FrameScanSummarySchema,
	HistoryStoreSchema,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";

type RuntimeMessageListener = (
	message: unknown,
	sender: chrome.runtime.MessageSender,
	sendResponse: (response?: unknown) => void,
) => boolean | undefined;

function makeReadyProfile(): CandidateProfile {
	return CandidateProfileSchema.parse({
		personal: {
			firstName: "Ada",
			lastName: "Lovelace",
			fullName: "Ada Lovelace",
			email: "ada@example.com",
			phone: "+1-555-0100",
			country: "United States",
		},
		workAuthorization: {
			authorizedInUS: true,
			requiresSponsorship: false,
		},
	});
}

function makeIncompleteProfile(): CandidateProfile {
	return CandidateProfileSchema.parse({
		personal: {
			firstName: "Ada",
			lastName: "Lovelace",
			email: "ada@example.com",
			country: "",
		},
		workAuthorization: {
			authorizedInUS: null,
			requiresSponsorship: null,
		},
	});
}

function dispatchTrustedClick(el: Element): void {
	const evt = new MouseEvent("click", { bubbles: true, cancelable: true });
	Object.defineProperty(evt, "isTrusted", { value: true });
	el.dispatchEvent(evt);
}

async function flushMicrotasks(ticks = 6): Promise<void> {
	for (let i = 0; i < ticks; i += 1) {
		await Promise.resolve();
	}
}

let activeCleanup: (() => Promise<void>) | null = null;

afterEach(async () => {
	await activeCleanup?.();
	activeCleanup = null;
	await localStore.clear();
});

function setupDomGlobals(
	html = "",
	url = "https://boards.greenhouse.io/acmecorp/jobs/4829102",
): {
	win: Window;
	getClosedShadowRoot: (host: Element | null) => ShadowRoot | null;
	cleanup: () => Promise<void>;
} {
	const win = new Window({ url });
	if (html) {
		win.document.write(`<html><body>${html}</body></html>`);
		win.document.close();
	}

	const capturedShadows = new WeakMap<Element, ShadowRoot>();
	const origAttachShadow = win.HTMLElement.prototype.attachShadow;
	win.HTMLElement.prototype.attachShadow = function (init: ShadowRootInit) {
		const shadow = origAttachShadow.call(this, init);
		capturedShadows.set(this as unknown as Element, shadow as unknown as ShadowRoot);
		return shadow;
	};

	const prev = {
		IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
		window: globalThis.window,
		document: globalThis.document,
		navigator: globalThis.navigator,
		Element: globalThis.Element,
		HTMLElement: globalThis.HTMLElement,
		HTMLInputElement: globalThis.HTMLInputElement,
		HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
		HTMLSelectElement: globalThis.HTMLSelectElement,
		Node: globalThis.Node,
		Event: globalThis.Event,
		MouseEvent: globalThis.MouseEvent,
		FocusEvent: globalThis.FocusEvent,
		MutationObserver: globalThis.MutationObserver,
		CSSStyleSheet: globalThis.CSSStyleSheet,
		CSS: globalThis.CSS,
		matchMedia: globalThis.matchMedia,
		chrome: (globalThis as { chrome?: unknown }).chrome,
	};

	Object.assign(globalThis, {
		IS_REACT_ACT_ENVIRONMENT: true,
		window: win,
		document: win.document,
		navigator: win.navigator,
		Element: win.Element,
		HTMLElement: win.HTMLElement,
		HTMLInputElement: win.HTMLInputElement,
		HTMLTextAreaElement: win.HTMLTextAreaElement,
		HTMLSelectElement: win.HTMLSelectElement,
		Node: win.Node,
		Event: win.Event,
		MouseEvent: win.MouseEvent,
		FocusEvent: win.FocusEvent,
		MutationObserver: win.MutationObserver,
		CSSStyleSheet: win.CSSStyleSheet,
		CSS: {
			escape: (v: string) => v.replace(/([^a-zA-Z0-9_-])/g, "\\$1"),
		},
		matchMedia: () => ({
			matches: false,
			media: "",
			addEventListener: () => {},
			removeEventListener: () => {},
		}),
	});

	return {
		win,
		getClosedShadowRoot: (host) => (host ? (capturedShadows.get(host) ?? null) : null),
		cleanup: async () => {
			await new Promise((resolve) => setTimeout(resolve, 25));
			await win.close();
			const g = globalThis as Record<string, unknown>;
			for (const [key, value] of Object.entries(prev)) {
				if (value === undefined) {
					delete g[key];
				} else {
					g[key] = value;
				}
			}
		},
	};
}

describe("fillReadiness shared helper", () => {
	test("computes identical canonical gate labels and shared copy for sign-in, CAPTCHA, combined, and advisory gates", () => {
		expect(getGateReadiness({ hasCaptcha: false, hasLoginWall: true })).toEqual({
			hasCaptcha: false,
			hasLoginWall: true,
			effectiveSeverity: "blocking",
			isBlockedByGate: true,
			gateLabel: "Sign-In Required",
			overlayNotice: "Sign-in required. Sign in and rescan, or override if false positive.",
			liveAnnouncement: "PipoApply: Sign-In Required",
			sidePanelPausedHelper: "Sign in to your account or use Fill Anyway above.",
		});

		expect(getGateReadiness({ hasCaptcha: true, hasLoginWall: false })).toEqual({
			hasCaptcha: true,
			hasLoginWall: false,
			effectiveSeverity: "blocking",
			isBlockedByGate: true,
			gateLabel: "CAPTCHA Verification Required",
			overlayNotice: "Security check detected. Rescan or override if false positive.",
			liveAnnouncement: "PipoApply: CAPTCHA Verification Required",
			sidePanelPausedHelper: "Resolve the security check or use Fill Anyway above.",
		});

		expect(getGateReadiness({ hasCaptcha: true, hasLoginWall: true })).toEqual({
			hasCaptcha: true,
			hasLoginWall: true,
			effectiveSeverity: "blocking",
			isBlockedByGate: true,
			gateLabel: "Verification & Sign-In Required",
			overlayNotice: "Sign-in and security check detected. Rescan or override if false positive.",
			liveAnnouncement: "PipoApply: Verification & Sign-In Required",
			sidePanelPausedHelper: "Sign in and resolve the security check, or use Fill Anyway above.",
		});

		expect(
			getGateReadiness({ hasCaptcha: false, hasLoginWall: false, gateSeverity: "advisory" }),
		).toEqual({
			hasCaptcha: false,
			hasLoginWall: false,
			effectiveSeverity: "advisory",
			isBlockedByGate: false,
			gateLabel: "Passive Security Check Detected",
			overlayNotice: "Passive security check detected. Autofill remains available.",
			liveAnnouncement: "PipoApply: Passive Security Check Detected",
			sidePanelPausedHelper: null,
		});
	});

	test("combines profile canFillPage with gate state", () => {
		const incomplete = evaluateFillReadiness({ profile: makeIncompleteProfile() });
		expect(incomplete.canFillProfile).toBe(false);
		expect(incomplete.canFill).toBe(false);
		expect(incomplete.profileBlockedReason).toBe(PROFILE_INCOMPLETE_NOTICE);

		const readyUngated = evaluateFillReadiness({ profile: makeReadyProfile() });
		expect(readyUngated.canFillProfile).toBe(true);
		expect(readyUngated.canFill).toBe(true);
		expect(readyUngated.profileBlockedReason).toBeNull();

		const readyGated = evaluateFillReadiness({
			profile: makeReadyProfile(),
			hasLoginWall: true,
		});
		expect(readyGated.canFillProfile).toBe(true);
		expect(readyGated.isBlockedByGate).toBe(true);
		expect(readyGated.canFill).toBe(false);
		expect(readyGated.gateLabel).toBe("Sign-In Required");
	});
});

describe("Floating Overlay unified gate labels, Rescan Page, and Finish Setup controls", () => {
	test("displays matching gate labels, disables Fill Page, and offers Rescan Page on sign-in, CAPTCHA, and combined gates", async () => {
		const { cleanup, getClosedShadowRoot } = setupDomGlobals();
		activeCleanup = cleanup;
		const { ContentOverlayController, OVERLAY_HOST_ID } = await import(
			"../../src/entrypoints/contentOverlay"
		);

		const onFillPage = mock(() => {});
		const onRescan = mock(() => {});
		const overlay = new ContentOverlayController({
			onJumpToField: () => {},
			onFillPage,
			onRescan,
		});

		// Sign-in wall (even with 0 detected fields)
		await act(async () => {
			overlay.updateFillStatus(0, 0, [], [], { hasCaptcha: false, hasLoginWall: true });
		});

		const host = document.getElementById(OVERLAY_HOST_ID);
		const shadow = getClosedShadowRoot(host);
		expect(shadow?.textContent).toContain("PipoApply: Sign-In Required");

		const pillToggle = shadow?.querySelector<HTMLButtonElement>(".pipo-pill-status");
		await act(async () => {
			if (pillToggle) dispatchTrustedClick(pillToggle);
		});

		const findButton = (label: string) =>
			Array.from(shadow?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
				(btn) => btn.textContent?.trim() === label,
			);

		const fillBtn = findButton("Fill Page");
		expect(fillBtn).toBeDefined();
		expect(fillBtn?.disabled).toBe(true);

		const rescanBtn = findButton("Rescan Page");
		expect(rescanBtn).toBeDefined();
		await act(async () => {
			if (rescanBtn) dispatchTrustedClick(rescanBtn);
		});
		expect(onRescan).toHaveBeenCalledTimes(1);
		expect(onFillPage).not.toHaveBeenCalled();

		// CAPTCHA only
		await act(async () => {
			overlay.updateFillStatus(0, 3, [], [], { hasCaptcha: true, hasLoginWall: false });
		});
		expect(shadow?.textContent).toContain("PipoApply: CAPTCHA Verification Required");
		expect(findButton("Fill Page")?.disabled).toBe(true);
		expect(findButton("Rescan Page")).toBeDefined();

		// Combined CAPTCHA + sign-in wall
		await act(async () => {
			overlay.updateFillStatus(0, 3, [], [], { hasCaptcha: true, hasLoginWall: true });
		});
		expect(shadow?.textContent).toContain("PipoApply: Verification & Sign-In Required");
		expect(findButton("Fill Page")?.disabled).toBe(true);
		expect(findButton("Rescan Page")).toBeDefined();

		await act(async () => {
			overlay.unmount();
		});
	});

	test("exposes rose dot, compact rose notice, and trusted Fill Anyway override on blocking gates with disabled guards", async () => {
		const { cleanup, getClosedShadowRoot } = setupDomGlobals();
		activeCleanup = cleanup;
		const { ContentOverlayController, OVERLAY_HOST_ID } = await import(
			"../../src/entrypoints/contentOverlay"
		);

		let resolveRescan!: () => void;
		const onRescan = mock(
			() =>
				new Promise<void>((resolve) => {
					resolveRescan = resolve;
				}),
		);
		const onFillAnyway = mock(() => {});
		const overlay = new ContentOverlayController({
			onJumpToField: () => {},
			onFillPage: () => {},
			onRescan,
			onFillAnyway,
		});

		await act(async () => {
			overlay.updateFillStatus(0, 3, [], [], {
				hasCaptcha: true,
				hasLoginWall: false,
				gateSeverity: "blocking",
			});
		});

		const host = document.getElementById(OVERLAY_HOST_ID);
		const shadow = getClosedShadowRoot(host);
		expect(shadow?.querySelector(".pipo-dot--danger")).not.toBeNull();
		const statusRegion = shadow?.querySelector('[role="status"][aria-live="polite"]');
		expect(statusRegion?.textContent).toBe("PipoApply: CAPTCHA Verification Required");

		const pillToggle = shadow?.querySelector<HTMLButtonElement>(".pipo-pill-status");
		await act(async () => {
			if (pillToggle) dispatchTrustedClick(pillToggle);
		});

		const noticeEl = shadow?.querySelector('[role="alert"][data-gate-severity="blocking"]');
		expect(noticeEl?.textContent).toContain(
			"Security check detected. Rescan or override if false positive.",
		);

		const findButton = (label: string) =>
			Array.from(shadow?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
				(btn) => btn.textContent?.trim() === label,
			);

		const fillAnywayBtn = findButton("Fill Anyway");
		expect(fillAnywayBtn).toBeDefined();
		expect(fillAnywayBtn?.disabled).toBe(false);
		expect(fillAnywayBtn?.className).toContain("pipo-btn--danger");

		// Untrusted click must be rejected
		await act(async () => {
			fillAnywayBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
		});
		expect(onFillAnyway).not.toHaveBeenCalled();

		// Trusted click invokes onFillAnyway
		await act(async () => {
			if (fillAnywayBtn) dispatchTrustedClick(fillAnywayBtn);
		});
		expect(onFillAnyway).toHaveBeenCalledTimes(1);

		// While rescanning is in flight, Fill Anyway is disabled
		const rescanBtn = findButton("Rescan Page");
		await act(async () => {
			if (rescanBtn) dispatchTrustedClick(rescanBtn);
		});
		expect(findButton("Fill Anyway")?.disabled).toBe(true);
		await act(async () => {
			resolveRescan();
			await Promise.resolve();
		});
		expect(findButton("Fill Anyway")?.disabled).toBe(false);

		// When profile is incomplete, Fill Anyway is disabled
		await act(async () => {
			overlay.setCanFillProfile(false);
		});
		expect(findButton("Fill Anyway")?.disabled).toBe(true);
		await act(async () => {
			const disabledBtn = findButton("Fill Anyway");
			if (disabledBtn) dispatchTrustedClick(disabledBtn);
		});
		expect(onFillAnyway).toHaveBeenCalledTimes(1);

		// Live announcements match getGateReadiness for sign-in and combined blocking gates
		await act(async () => {
			overlay.updateFillStatus(0, 3, [], [], {
				hasCaptcha: false,
				hasLoginWall: true,
				gateSeverity: "blocking",
			});
		});
		expect(statusRegion?.textContent).toBe("PipoApply: Sign-In Required");

		await act(async () => {
			overlay.updateFillStatus(0, 3, [], [], {
				hasCaptcha: true,
				hasLoginWall: true,
				gateSeverity: "blocking",
			});
		});
		expect(statusRegion?.textContent).toBe("PipoApply: Verification & Sign-In Required");

		await act(async () => {
			overlay.unmount();
		});
	});

	test("displays amber dot, enabled Fill Page, advisory strip, and live announcement on passive advisory gates", async () => {
		const { cleanup, getClosedShadowRoot } = setupDomGlobals();
		activeCleanup = cleanup;
		const { ContentOverlayController, OVERLAY_HOST_ID } = await import(
			"../../src/entrypoints/contentOverlay"
		);

		const onFillPage = mock(() => {});
		const overlay = new ContentOverlayController({
			onJumpToField: () => {},
			onFillPage,
			onRescan: () => {},
			onFillAnyway: () => {},
		});

		await act(async () => {
			overlay.updateFillStatus(0, 3, [], [], {
				hasCaptcha: false,
				hasLoginWall: false,
				gateSeverity: "advisory",
			});
		});

		const host = document.getElementById(OVERLAY_HOST_ID);
		const shadow = getClosedShadowRoot(host);
		expect(overlay.getState().visible).toBe(true);
		expect(overlay.getState().gateSeverity).toBe("advisory");
		expect(shadow?.querySelector(".pipo-dot--warning")).not.toBeNull();
		expect(shadow?.querySelector(".pipo-dot--danger")).toBeNull();

		const statusRegion = shadow?.querySelector('[role="status"][aria-live="polite"]');
		expect(statusRegion?.textContent).toBe("PipoApply: Passive Security Check Detected");

		const pillToggle = shadow?.querySelector<HTMLButtonElement>(".pipo-pill-status");
		await act(async () => {
			if (pillToggle) dispatchTrustedClick(pillToggle);
		});

		const advisoryNotice = shadow?.querySelector('output[data-gate-severity="advisory"]');
		expect(advisoryNotice).not.toBeNull();
		expect(advisoryNotice?.textContent).toContain(
			"Passive security check detected. Autofill remains available.",
		);

		const findButton = (label: string) =>
			Array.from(shadow?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
				(btn) => btn.textContent?.trim() === label,
			);

		const fillBtn = findButton("Fill Page");
		expect(fillBtn).toBeDefined();
		expect(fillBtn?.disabled).toBe(false);
		expect(findButton("Fill Anyway")).toBeUndefined();

		await act(async () => {
			if (fillBtn) dispatchTrustedClick(fillBtn);
		});
		expect(onFillPage).toHaveBeenCalledTimes(1);

		await act(async () => {
			overlay.unmount();
		});
	});

	test("initContentScript forwards advisory gateSeverity and wires overlay Fill Anyway with ignoreGate: true", async () => {
		const { win, cleanup, getClosedShadowRoot } = setupDomGlobals(`
			<form>
				<label for="first_name">First Name</label>
				<input id="first_name" name="first_name" type="text" value="" />
				<div class="g-recaptcha" data-sitekey="abc"></div>
			</form>
		`);
		activeCleanup = cleanup;

		await localStore.setSettings(ExtensionSettingsSchema.parse({ showOverlay: true }));
		await localStore.setProfile(makeReadyProfile());
		await localStore.setDictionary(DictionaryStoreSchema.parse({}));

		(globalThis as Record<string, unknown>).chrome = {
			runtime: {
				id: "test-extension-id",
				sendMessage: async () => ({ ok: true }),
				onMessage: { addListener: () => {}, removeListener: () => {} },
			},
			storage: {
				local: {
					get: async () => ({}),
					set: async () => {},
					remove: async () => {},
					clear: async () => {},
				},
				onChanged: { addListener: () => {}, removeListener: () => {} },
			},
		};

		const { initContentScript } = await import("../../src/entrypoints/content");
		const { OVERLAY_HOST_ID } = await import("../../src/entrypoints/contentOverlay");

		await act(async () => {
			initContentScript();
			for (let i = 0; i < 6; i += 1) {
				await Promise.resolve();
			}
		});

		const host = document.getElementById(OVERLAY_HOST_ID);
		const shadow = getClosedShadowRoot(host);
		expect(shadow?.querySelector(".pipo-dot--danger")).not.toBeNull();
		expect(shadow?.textContent).toContain("PipoApply: CAPTCHA Verification Required");

		const pillToggle = shadow?.querySelector<HTMLButtonElement>(".pipo-pill-status");
		await act(async () => {
			if (pillToggle) dispatchTrustedClick(pillToggle);
		});

		const fillAnywayBtn = Array.from(
			shadow?.querySelectorAll<HTMLButtonElement>("button") ?? [],
		).find((btn) => btn.textContent?.trim() === "Fill Anyway");
		expect(fillAnywayBtn).toBeDefined();
		expect(fillAnywayBtn?.disabled).toBe(false);

		await act(async () => {
			if (fillAnywayBtn) dispatchTrustedClick(fillAnywayBtn);
			await new Promise((r) => setTimeout(r, 40));
		});

		expect((win.document.getElementById("first_name") as unknown as HTMLInputElement).value).toBe(
			"Ada",
		);
	});

	test("initContentScript forwards advisory gateSeverity from syncOverlayFromSummary and keeps Fill Page enabled", async () => {
		const { cleanup, getClosedShadowRoot } = setupDomGlobals(`
			<form>
				<label for="first_name">First Name</label>
				<input id="first_name" name="first_name" type="text" value="" />
				<div class="g-recaptcha" data-sitekey="abc" data-size="invisible"></div>
			</form>
		`);
		activeCleanup = cleanup;

		await localStore.setSettings(ExtensionSettingsSchema.parse({ showOverlay: true }));
		await localStore.setProfile(makeReadyProfile());
		await localStore.setDictionary(DictionaryStoreSchema.parse({}));

		(globalThis as Record<string, unknown>).chrome = {
			runtime: {
				id: "test-extension-id",
				sendMessage: async () => ({ ok: true }),
				onMessage: { addListener: () => {}, removeListener: () => {} },
			},
			storage: {
				local: {
					get: async () => ({}),
					set: async () => {},
					remove: async () => {},
					clear: async () => {},
				},
				onChanged: { addListener: () => {}, removeListener: () => {} },
			},
		};

		const { initContentScript } = await import("../../src/entrypoints/content");
		const { OVERLAY_HOST_ID } = await import("../../src/entrypoints/contentOverlay");

		await act(async () => {
			initContentScript();
			for (let i = 0; i < 6; i += 1) {
				await Promise.resolve();
			}
		});

		const host = document.getElementById(OVERLAY_HOST_ID);
		const shadow = getClosedShadowRoot(host);
		expect(shadow?.querySelector(".pipo-dot--warning")).not.toBeNull();
		expect(shadow?.querySelector(".pipo-dot--danger")).toBeNull();

		const pillToggle = shadow?.querySelector<HTMLButtonElement>(".pipo-pill-status");
		await act(async () => {
			if (pillToggle) dispatchTrustedClick(pillToggle);
		});

		const advisoryNotice = shadow?.querySelector('output[data-gate-severity="advisory"]');
		expect(advisoryNotice?.textContent).toContain(
			"Passive security check detected. Autofill remains available.",
		);
		const fillBtn = Array.from(shadow?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
			(btn) => btn.textContent?.trim() === "Fill Page",
		);
		expect(fillBtn).toBeDefined();
		expect(fillBtn?.disabled).toBe(false);
	});

	test("disables Fill Page and offers Finish Setup when canFillProfile is false", async () => {
		const { cleanup, getClosedShadowRoot } = setupDomGlobals();
		activeCleanup = cleanup;
		const { ContentOverlayController, OVERLAY_HOST_ID } = await import(
			"../../src/entrypoints/contentOverlay"
		);

		const onFillPage = mock(() => {});
		const onFinishSetup = mock(() => {});
		const overlay = new ContentOverlayController({
			onJumpToField: () => {},
			onFillPage,
			onFinishSetup,
		});

		await act(async () => {
			overlay.setCanFillProfile(false);
			overlay.updateFillStatus(0, 2, []);
		});

		const host = document.getElementById(OVERLAY_HOST_ID);
		const shadow = getClosedShadowRoot(host);
		const pillToggle = shadow?.querySelector<HTMLButtonElement>(".pipo-pill-status");
		await act(async () => {
			if (pillToggle) dispatchTrustedClick(pillToggle);
		});

		const findButton = (label: string) =>
			Array.from(shadow?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
				(btn) => btn.textContent?.trim() === label,
			);

		const fillBtn = findButton("Fill Page");
		expect(fillBtn?.disabled).toBe(true);

		const setupBtn = findButton("Finish Setup");
		expect(setupBtn).toBeDefined();
		await act(async () => {
			if (setupBtn) dispatchTrustedClick(setupBtn);
		});
		expect(onFinishSetup).toHaveBeenCalledTimes(1);
		expect(onFillPage).not.toHaveBeenCalled();

		await act(async () => {
			overlay.unmount();
		});
	});
});

describe("Content script profile guard and protocol UNDO_LAST_FILL", () => {
	test("blocks FILL_FRAME without writing fields when profile is incomplete", async () => {
		const { win, getClosedShadowRoot, cleanup } = setupDomGlobals(`
			<form>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />
				<label for="email">Email *</label>
				<input id="email" name="email" type="email" required />
			</form>
		`);
		activeCleanup = cleanup;

		await localStore.setSettings(ExtensionSettingsSchema.parse({ showOverlay: true }));
		await localStore.setProfile(makeIncompleteProfile());
		await localStore.setDictionary(DictionaryStoreSchema.parse({}));

		const listeners: RuntimeMessageListener[] = [];
		const sentMessages: unknown[] = [];
		(globalThis as { chrome?: unknown }).chrome = {
			runtime: {
				id: "test-ext-id",
				sendMessage: async (msg: unknown) => {
					sentMessages.push(msg);
					return { ok: true, frameId: 0 };
				},
				onMessage: {
					addListener: (fn: RuntimeMessageListener) => listeners.push(fn),
					removeListener: () => {},
				},
			},
			storage: {
				local: {
					get: async () => ({}),
					set: async () => {},
					remove: async () => {},
					clear: async () => {},
				},
				onChanged: { addListener: () => {}, removeListener: () => {} },
			},
		};

		const { initContentScript } = await import("../../src/entrypoints/content");
		const { OVERLAY_HOST_ID } = await import("../../src/entrypoints/contentOverlay");

		await act(async () => {
			initContentScript();
			await flushMicrotasks();
		});

		const onMessage = listeners[listeners.length - 1];
		let fillRes: FillCompleteMessage | undefined;
		await act(async () => {
			fillRes = await new Promise<FillCompleteMessage>((resolve) => {
				onMessage?.(
					{
						type: "FILL_FRAME",
						tabId: 12,
						frameId: 0,
						variantId: null,
						overwriteExisting: false,
					},
					{} as chrome.runtime.MessageSender,
					(res) => resolve(res as FillCompleteMessage),
				);
			});
			await flushMicrotasks();
		});

		expect(fillRes?.type).toBe("FILL_COMPLETE");
		expect(fillRes?.filledCount).toBe(0);
		expect(fillRes?.canUndo).toBe(false);
		expect(fillRes?.error).toBe(PROFILE_INCOMPLETE_NOTICE);
		expect((win.document.getElementById("first_name") as unknown as HTMLInputElement).value).toBe(
			"",
		);
		expect((win.document.getElementById("email") as unknown as HTMLInputElement).value).toBe("");

		const host = document.getElementById(OVERLAY_HOST_ID);
		const shadow = getClosedShadowRoot(host);
		expect(shadow?.textContent).toContain(PROFILE_INCOMPLETE_NOTICE);
	});

	test("handles UNDO_LAST_FILL protocol message by restoring fields, clearing highlights, and setting canUndo: false", async () => {
		const { win, cleanup } = setupDomGlobals(`
			<form>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />
				<label for="email">Email *</label>
				<input id="email" name="email" type="email" required />
			</form>
		`);
		activeCleanup = cleanup;

		await localStore.setSettings(ExtensionSettingsSchema.parse({ showOverlay: true }));
		await localStore.setProfile(makeReadyProfile());
		await localStore.setDictionary(DictionaryStoreSchema.parse({}));

		const listeners: RuntimeMessageListener[] = [];
		const sentMessages: PipoMessage[] = [];
		(globalThis as { chrome?: unknown }).chrome = {
			runtime: {
				id: "test-ext-id",
				sendMessage: async (msg: PipoMessage) => {
					sentMessages.push(msg);
					return { ok: true, frameId: 0 };
				},
				onMessage: {
					addListener: (fn: RuntimeMessageListener) => listeners.push(fn),
					removeListener: () => {},
				},
			},
			storage: {
				local: {
					get: async () => ({}),
					set: async () => {},
					remove: async () => {},
					clear: async () => {},
				},
				onChanged: { addListener: () => {}, removeListener: () => {} },
			},
		};

		const { initContentScript } = await import("../../src/entrypoints/content");
		await act(async () => {
			initContentScript();
			await flushMicrotasks();
		});

		const onMessage = listeners[listeners.length - 1];
		const fillRes = await new Promise<FillCompleteMessage>((resolve) => {
			onMessage?.(
				{
					type: "FILL_FRAME",
					tabId: 12,
					frameId: 0,
					variantId: null,
					overwriteExisting: false,
				},
				{} as chrome.runtime.MessageSender,
				(res) => resolve(res as FillCompleteMessage),
			);
		});

		expect(fillRes.filledCount).toBe(2);
		expect(fillRes.canUndo).toBe(true);
		expect(fillRes.undoableFieldCount).toBe(2);
		expect((win.document.getElementById("first_name") as unknown as HTMLInputElement).value).toBe(
			"Ada",
		);
		expect(win.document.getElementById("first_name")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe(
			"filled",
		);

		// Verify SCAN_FRAME also reports canUndo: true
		const scanBeforeUndo = await new Promise<ScanResultMessage>((resolve) => {
			onMessage?.(
				{ type: "SCAN_FRAME", tabId: 12, frameId: 0 },
				{} as chrome.runtime.MessageSender,
				(res) => resolve(res as ScanResultMessage),
			);
		});
		expect(scanBeforeUndo.canUndo).toBe(true);
		expect(scanBeforeUndo.undoableFieldCount).toBe(2);

		// Send UNDO_LAST_FILL protocol message
		expect(PipoMessageSchema.safeParse({ type: "UNDO_LAST_FILL", tabId: 12 }).success).toBe(true);
		const undoRes = await new Promise<{
			ok: boolean;
			restoredCount: number;
			skippedCount: number;
			canUndo: boolean;
		}>((resolve) => {
			onMessage?.(
				{ type: "UNDO_LAST_FILL", tabId: 12, frameId: 0 },
				{} as chrome.runtime.MessageSender,
				(res) =>
					resolve(
						res as {
							ok: boolean;
							restoredCount: number;
							skippedCount: number;
							canUndo: boolean;
						},
					),
			);
		});

		expect(undoRes.ok).toBe(true);
		expect(undoRes.restoredCount).toBe(2);
		expect(undoRes.skippedCount).toBe(0);
		expect(undoRes.canUndo).toBe(false);
		expect((win.document.getElementById("first_name") as unknown as HTMLInputElement).value).toBe(
			"",
		);
		expect((win.document.getElementById("email") as unknown as HTMLInputElement).value).toBe("");
		expect(win.document.querySelectorAll(`[${FIELD_HIGHLIGHT_ATTR}]`).length).toBe(0);

		const latestScan = [...sentMessages]
			.reverse()
			.find((m): m is ScanResultMessage => m.type === "SCAN_RESULT");
		expect(latestScan?.canUndo).toBe(false);
		expect(latestScan?.undoableFieldCount).toBe(0);
	});
});

describe("Background handleFillPageCommand guard and UNDO_LAST_FILL forwarding", () => {
	test("handleFillPageCommand blocks autofill when canFillPage is false and forwards UNDO_LAST_FILL to elected frame", async () => {
		const origChrome = (globalThis as { chrome?: unknown }).chrome;
		const origGetProfile = localStore.getProfile;
		const forwardedMessages: Array<{ tabId: number; msg: unknown; frameId?: number }> = [];
		const broadcastMessages: unknown[] = [];

		const sessionStore: Record<string, unknown> = {
			pipoapply_elected_frames: {
				"55": {
					frameId: 7,
					url: "https://boards.greenhouse.io/acme/jobs/1",
					company: "Acme",
					role: "Engineer",
					jobKey: "greenhouse:acme/1",
					atsPlatform: "greenhouse",
					updatedAt: Date.now(),
				},
			},
		};

		(globalThis as { chrome?: unknown }).chrome = {
			storage: {
				session: {
					get: async (key: string) => ({ [key]: sessionStore[key] }),
					set: async (obj: Record<string, unknown>) => {
						Object.assign(sessionStore, obj);
					},
				},
			},
			action: {
				setBadgeText: async () => {},
				setBadgeBackgroundColor: async () => {},
				setTitle: async () => {},
			},
			tabs: {
				query: async () => [{ id: 55 }],
				sendMessage: async (tabId: number, msg: unknown, opts?: { frameId?: number }) => {
					forwardedMessages.push({ tabId, msg, frameId: opts?.frameId });
					return { ok: true, restoredCount: 2, skippedCount: 0, totalCount: 2, canUndo: false };
				},
			},
			runtime: {
				sendMessage: async (msg: unknown) => {
					broadcastMessages.push(msg);
					return { ok: true };
				},
			},
			sidePanel: { setPanelBehavior: async () => {} },
			alarms: {},
		};

		try {
			localStore.getProfile = async () => makeIncompleteProfile();
			const { handleFillPageCommand, handleBackgroundMessage } = await import(
				"../../src/entrypoints/background"
			);

			const blockedResult = await handleFillPageCommand({ id: 55 } as chrome.tabs.Tab);
			expect(blockedResult.ok).toBe(false);
			expect(blockedResult.blocked).toBe(true);
			expect(blockedResult.notice).toBe(PROFILE_INCOMPLETE_NOTICE);
			expect(forwardedMessages.length).toBe(0);
			expect(broadcastMessages.length).toBe(1);
			expect((broadcastMessages[0] as FillCompleteMessage).error).toBe(PROFILE_INCOMPLETE_NOTICE);

			// Forward UNDO_LAST_FILL from Side Panel (non-tab sender) to elected frame 7
			const undoResponse = await new Promise<unknown>((resolve) => {
				handleBackgroundMessage(
					{ type: "UNDO_LAST_FILL", tabId: 55 },
					{} as chrome.runtime.MessageSender,
					resolve,
				);
			});
			expect(forwardedMessages.length).toBe(1);
			expect(forwardedMessages[0]?.frameId).toBe(7);
			expect((forwardedMessages[0]?.msg as { type?: string }).type).toBe("UNDO_LAST_FILL");
			expect((undoResponse as { ok?: boolean }).ok).toBe(true);

			// Reject UNDO_LAST_FILL sent from a tab content script
			const rejected = await new Promise<unknown>((resolve) => {
				handleBackgroundMessage(
					{ type: "UNDO_LAST_FILL", tabId: 55 },
					{ tab: { id: 55 } } as chrome.runtime.MessageSender,
					resolve,
				);
			});
			expect((rejected as { ok?: boolean }).ok).toBe(false);
			expect(forwardedMessages.length).toBe(1);
		} finally {
			(globalThis as { chrome?: unknown }).chrome = origChrome;
			localStore.getProfile = origGetProfile;
		}
	});
});

describe("SidePanelApp protocol Undo Last Fill button", () => {
	test("shows secondary Undo Last Fill below Fill Page after fill and restores fields with toast on click", async () => {
		const { cleanup } = setupDomGlobals("", "https://extension.local/sidepanel.html");
		const origLocalStore = {
			getProfile: localStore.getProfile,
			setProfile: localStore.setProfile,
			getDictionary: localStore.getDictionary,
			getHistory: localStore.getHistory,
			getSettings: localStore.getSettings,
			setSettings: localStore.setSettings,
		};

		let root: Root | null = null;
		const container = document.createElement("div");
		document.body.appendChild(container);

		activeCleanup = async () => {
			if (root) {
				act(() => {
					root?.unmount();
				});
				root = null;
			}
			container.remove();
			localStore.getProfile = origLocalStore.getProfile;
			localStore.setProfile = origLocalStore.setProfile;
			localStore.getDictionary = origLocalStore.getDictionary;
			localStore.getHistory = origLocalStore.getHistory;
			localStore.getSettings = origLocalStore.getSettings;
			localStore.setSettings = origLocalStore.setSettings;
			await cleanup();
		};

		const baseSummary: FrameScanSummary = FrameScanSummarySchema.parse({
			frameId: 0,
			url: "https://boards.greenhouse.io/acmecorp/jobs/4829102",
			atsPlatform: "greenhouse",
			company: "Acme Corp",
			role: "Senior Frontend Engineer",
			jobKey: "greenhouse:acmecorp/4829102",
			fieldCount: 2,
			requiredCount: 2,
			hasFileInput: false,
			hasCaptcha: false,
			hasLoginWall: false,
			gateReasons: [],
			fields: [
				DetectedFieldSchema.parse({
					fieldId: "f-0-0",
					label: "First Name",
					kind: "text",
					required: true,
					filled: true,
					selector: "#first_name",
				}),
				DetectedFieldSchema.parse({
					fieldId: "f-0-1",
					label: "Email",
					kind: "email",
					required: true,
					filled: true,
					selector: "#email",
				}),
			],
		});

		const undoneSummary: FrameScanSummary = {
			...baseSummary,
			fields: baseSummary.fields.map((f) => ({ ...f, filled: false })),
		};

		localStore.getProfile = async () => makeReadyProfile();
		localStore.setProfile = async () => {};
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({ theme: "light" });
		localStore.setSettings = async () => {};

		const undoCalls: PipoMessage[] = [];
		(globalThis as { chrome?: unknown }).chrome = {
			tabs: {
				query: async () => [{ id: 101, url: baseSummary.url }],
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
				create: async () => ({}),
			},
			permissions: {
				contains: async () => true,
				request: async () => true,
			},
			storage: {
				onChanged: { addListener: () => {}, removeListener: () => {} },
			},
			runtime: {
				getURL: (path: string) => `chrome-extension://test/${path}`,
				onMessage: { addListener: () => {}, removeListener: () => {} },
				sendMessage: async (message: PipoMessage) => {
					if (message.type === "SCAN_FRAME") {
						return {
							type: "SCAN_RESULT",
							tabId: 101,
							summary: baseSummary,
							canUndo: true,
							undoableFieldCount: 2,
						};
					}
					if (message.type === "UNDO_LAST_FILL") {
						undoCalls.push(message);
						return {
							ok: true,
							restoredCount: 2,
							skippedCount: 0,
							totalCount: 2,
							notice: "Undid 2 fields",
							canUndo: false,
							summary: undoneSummary,
						};
					}
					return undefined;
				},
			},
		};

		const { createRoot } = await import("react-dom/client");
		const { SidePanelApp } = await import("../../src/entrypoints/sidepanel/SidePanelApp");

		await act(async () => {
			root = createRoot(container);
			root.render(
				<ToastProvider placement="bottom-center">
					<SidePanelApp />
				</ToastProvider>,
			);
		});
		await act(async () => {
			await flushMicrotasks();
			await new Promise((r) => setTimeout(r, 0));
		});

		const buttons = Array.from(container.querySelectorAll("button"));
		const undoBtn = buttons.find((b) => b.textContent?.trim() === "Undo Last Fill");
		expect(undoBtn).toBeDefined();
		expect(container.textContent).toContain("Restores 2 fields from the last fill run");

		await act(async () => {
			undoBtn?.click();
			await flushMicrotasks();
			await new Promise((r) => setTimeout(r, 0));
		});

		expect(undoCalls.length).toBe(1);
		expect(undoCalls[0]).toMatchObject({ type: "UNDO_LAST_FILL", tabId: 101, frameId: 0 });
		expect(
			Array.from(container.querySelectorAll("button")).find(
				(b) => b.textContent?.trim() === "Undo Last Fill",
			),
		).toBeUndefined();
		expect(document.body.textContent).toContain("Restored 2 fields from the last fill run.");
	});
});

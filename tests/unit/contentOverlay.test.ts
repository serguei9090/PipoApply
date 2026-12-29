import { afterEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { DetectedFieldSchema, ExtensionSettingsSchema } from "../../src/core/schema";
import { localStore } from "../../src/core/storage";

type StorageChangeListener = (
	changes: Record<string, chrome.storage.StorageChange>,
	areaName: string,
) => void;

type RuntimeMessageListener = (
	message: unknown,
	sender: chrome.runtime.MessageSender,
	sendResponse: (response?: unknown) => void,
) => boolean | undefined;

let activeCleanup: (() => void) | null = null;

afterEach(async () => {
	activeCleanup?.();
	activeCleanup = null;
	await localStore.clear();
});

function setupDomGlobals(html = ""): {
	win: Window;
	getClosedShadowRoot: (host: Element | null) => ShadowRoot | null;
	cleanup: () => void;
} {
	const win = new Window({ url: "https://boards.greenhouse.io/acmecorp/jobs/4829102" });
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
		window: globalThis.window,
		document: globalThis.document,
		HTMLElement: globalThis.HTMLElement,
		HTMLInputElement: globalThis.HTMLInputElement,
		HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
		HTMLSelectElement: globalThis.HTMLSelectElement,
		Node: globalThis.Node,
		Event: globalThis.Event,
		MouseEvent: globalThis.MouseEvent,
		MutationObserver: globalThis.MutationObserver,
		CSSStyleSheet: globalThis.CSSStyleSheet,
		matchMedia: globalThis.matchMedia,
		chrome: (globalThis as { chrome?: unknown }).chrome,
	};

	Object.assign(globalThis, {
		IS_REACT_ACT_ENVIRONMENT: true,
		window: win,
		document: win.document,
		HTMLElement: win.HTMLElement,
		HTMLInputElement: win.HTMLInputElement,
		HTMLTextAreaElement: win.HTMLTextAreaElement,
		HTMLSelectElement: win.HTMLSelectElement,
		Node: win.Node,
		Event: win.Event,
		MouseEvent: win.MouseEvent,
		MutationObserver: win.MutationObserver,
		CSSStyleSheet: win.CSSStyleSheet,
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
		cleanup: () => {
			Object.assign(globalThis, prev);
		},
	};
}

function dispatchTrustedClick(el: Element): void {
	const event = new MouseEvent("click", { bubbles: true, cancelable: true });
	Object.defineProperty(event, "isTrusted", { value: true });
	el.dispatchEvent(event);
}

function makeField(id: string, required = true) {
	return DetectedFieldSchema.parse({
		fieldId: id,
		label: `Field ${id}`,
		kind: "text",
		required,
		filled: false,
		selector: `#${id}`,
	});
}

function installChromeMock() {
	const sentMessages: unknown[] = [];
	const storageListeners: StorageChangeListener[] = [];
	const messageListeners: RuntimeMessageListener[] = [];

	(globalThis as { chrome?: unknown }).chrome = {
		runtime: {
			id: "test-extension-id",
			sendMessage: async (msg: unknown) => {
				sentMessages.push(msg);
				return { ok: true };
			},
			onMessage: {
				addListener: (listener: RuntimeMessageListener) => {
					messageListeners.push(listener);
				},
				removeListener: (listener: RuntimeMessageListener) => {
					const idx = messageListeners.indexOf(listener);
					if (idx >= 0) messageListeners.splice(idx, 1);
				},
			},
		},
		storage: {
			local: {
				get: async () => ({}),
				set: async () => {},
				remove: async () => {},
				clear: async () => {},
			},
			onChanged: {
				addListener: (listener: StorageChangeListener) => {
					storageListeners.push(listener);
				},
				removeListener: (listener: StorageChangeListener) => {
					const idx = storageListeners.indexOf(listener);
					if (idx >= 0) storageListeners.splice(idx, 1);
				},
			},
		},
	};

	return {
		sentMessages,
		storageListeners,
		messageListeners,
		emitStorageChange(changes: Record<string, chrome.storage.StorageChange>, areaName = "local") {
			for (const listener of [...storageListeners]) {
				listener(changes, areaName);
			}
		},
		dispatchMessage(message: unknown): Promise<unknown> {
			return new Promise((resolve) => {
				for (const listener of messageListeners) {
					const keepOpen = listener(message, {} as chrome.runtime.MessageSender, (res) => {
						resolve(res);
					});
					if (!keepOpen) {
						// Synchronous sendResponse already called
					}
				}
			});
		},
	};
}

async function flushMicrotasks(ticks = 5): Promise<void> {
	for (let i = 0; i < ticks; i += 1) {
		await Promise.resolve();
	}
}

describe("ContentOverlayController dismiss and enabled state", () => {
	test("dismiss keeps the overlay hidden across subsequent updateFillStatus calls while storing updated counts", async () => {
		const { cleanup, getClosedShadowRoot } = setupDomGlobals();
		activeCleanup = cleanup;
		const { ContentOverlayController, OVERLAY_HOST_ID } = await import(
			"../../src/entrypoints/contentOverlay"
		);

		const overlay = new ContentOverlayController({
			onJumpToField: () => {},
		});

		await act(async () => {
			overlay.updateFillStatus(1, 3, [makeField("f1"), makeField("f2")]);
		});

		expect(overlay.getState().visible).toBe(true);
		const host = document.getElementById(OVERLAY_HOST_ID);
		expect(host).not.toBeNull();
		expect(host?.shadowRoot).toBeNull();
		const shadow = getClosedShadowRoot(host);
		expect(shadow).not.toBeNull();

		await act(async () => {
			overlay.dismiss();
		});

		expect(overlay.isDismissed()).toBe(true);
		expect(overlay.getState().visible).toBe(false);
		expect(shadow?.querySelector(".pipo-pill-container")).toBeNull();

		// Subsequent updateFillStatus stores counts but keeps overlay hidden
		await act(async () => {
			overlay.updateFillStatus(2, 3, [makeField("f2")]);
		});

		expect(overlay.getState().visible).toBe(false);
		expect(overlay.getState().filledCount).toBe(2);
		expect(overlay.getState().totalCount).toBe(3);
		expect(overlay.getState().attentionCount).toBe(1);
		expect(shadow?.querySelector(".pipo-pill-container")).toBeNull();

		await act(async () => {
			await act(async () => {
				overlay.unmount();
			});
		});
	});

	test("setEnabled(false) blocks mounting on updateFillStatus and setFilling, and hides an active pill immediately", async () => {
		const { cleanup, getClosedShadowRoot } = setupDomGlobals();
		activeCleanup = cleanup;
		const { ContentOverlayController, OVERLAY_HOST_ID } = await import(
			"../../src/entrypoints/contentOverlay"
		);

		const overlay = new ContentOverlayController({
			onJumpToField: () => {},
		});

		// Disabled before any updateFillStatus: must store counts without mounting
		overlay.setEnabled(false);
		expect(overlay.isEnabled()).toBe(false);

		await act(async () => {
			overlay.updateFillStatus(1, 4, [makeField("f1")]);
		});

		expect(document.getElementById(OVERLAY_HOST_ID)).toBeNull();
		expect(overlay.getState().visible).toBe(false);
		expect(overlay.getState().filledCount).toBe(1);
		expect(overlay.getState().totalCount).toBe(4);

		// setFilling while disabled must also not mount or show
		await act(async () => {
			overlay.setFilling(true, 4);
		});
		expect(document.getElementById(OVERLAY_HOST_ID)).toBeNull();
		expect(overlay.getState().visible).toBe(false);

		await act(async () => {
			overlay.setFilling(false);
		});

		// Enabling shows the pill using stored counts
		await act(async () => {
			overlay.setEnabled(true);
		});
		expect(overlay.isEnabled()).toBe(true);
		expect(overlay.getState().visible).toBe(true);
		const host = document.getElementById(OVERLAY_HOST_ID);
		expect(host).not.toBeNull();
		expect(host?.shadowRoot).toBeNull();
		const shadow = getClosedShadowRoot(host);
		expect(shadow?.querySelector(".pipo-pill-container")).not.toBeNull();

		// Disabling hides the active pill immediately
		await act(async () => {
			overlay.setEnabled(false);
		});
		expect(overlay.getState().visible).toBe(false);
		expect(shadow?.querySelector(".pipo-pill-container")).toBeNull();

		// Dismissing then re-enabling keeps it hidden
		await act(async () => {
			overlay.dismiss();
			overlay.setEnabled(true);
		});
		expect(overlay.getState().visible).toBe(false);

		await act(async () => {
			await act(async () => {
				overlay.unmount();
			});
		});
	});
});

describe("initContentScript showOverlay setting and SCAN_RESULT sync", () => {
	test("showOverlay: false blocks mounting on load and scans while still sending SCAN_RESULT", async () => {
		const { cleanup } = setupDomGlobals(`
			<form>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />
			</form>
		`);
		activeCleanup = cleanup;

		await localStore.setSettings(ExtensionSettingsSchema.parse({ showOverlay: false }));
		const chromeMock = installChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		const { OVERLAY_HOST_ID } = await import("../../src/entrypoints/contentOverlay");

		await act(async () => {
			initContentScript();
			await flushMicrotasks();
		});

		expect(document.getElementById(OVERLAY_HOST_ID)).toBeNull();

		// Trigger pushScanToSidePanel via FILL_SINGLE_FIELD
		const fillRes = (await chromeMock.dispatchMessage({
			type: "FILL_SINGLE_FIELD",
			selector: "#first_name",
			value: "Ada",
		})) as { ok: boolean };

		expect(fillRes.ok).toBe(true);
		expect(document.getElementById(OVERLAY_HOST_ID)).toBeNull();

		const scanMessages = chromeMock.sentMessages.filter(
			(msg): msg is { type: string; summary: { fields: unknown[] } } =>
				typeof msg === "object" &&
				msg !== null &&
				(msg as { type?: string }).type === "SCAN_RESULT",
		);
		expect(scanMessages.length).toBeGreaterThanOrEqual(1);
		expect(scanMessages[scanMessages.length - 1]?.summary.fields.length).toBe(1);
	});

	test("reacts to chrome.storage.onChanged showOverlay updates and keeps dismissed pill hidden while SCAN_RESULT still runs", async () => {
		const { cleanup, getClosedShadowRoot } = setupDomGlobals(`
			<form>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />
			</form>
		`);
		activeCleanup = cleanup;

		await localStore.setSettings(ExtensionSettingsSchema.parse({ showOverlay: true }));
		const chromeMock = installChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		const { OVERLAY_HOST_ID } = await import("../../src/entrypoints/contentOverlay");

		await act(async () => {
			initContentScript();
			await flushMicrotasks();
		});

		const host = document.getElementById(OVERLAY_HOST_ID);
		expect(host).not.toBeNull();
		expect(host?.shadowRoot).toBeNull();
		const shadow = getClosedShadowRoot(host);
		expect(shadow?.querySelector(".pipo-pill-container")).not.toBeNull();

		// Toggling showOverlay to false via storage change hides active pill immediately
		await act(async () => {
			chromeMock.emitStorageChange({
				settings: {
					oldValue: { showOverlay: true },
					newValue: { showOverlay: false },
				},
			});
			await flushMicrotasks();
		});
		expect(shadow?.querySelector(".pipo-pill-container")).toBeNull();

		// Removing settings from storage falls back to schema default (showOverlay: true)
		await act(async () => {
			chromeMock.emitStorageChange({
				settings: {
					oldValue: { showOverlay: false },
					newValue: undefined,
				},
			});
			await flushMicrotasks();
		});
		expect(shadow?.querySelector(".pipo-pill-container")).not.toBeNull();

		// Clicking Hide with a trusted user click collapses the pill into the slim edge tab across subsequent scans while SCAN_RESULT still fires
		const hideButton = Array.from(shadow?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
			(btn) => btn.textContent?.trim() === "Hide",
		);
		expect(hideButton).toBeDefined();

		await act(async () => {
			if (hideButton) dispatchTrustedClick(hideButton);
			await flushMicrotasks();
		});
		expect(shadow?.querySelector(".pipo-pill")).toBeNull();
		expect(shadow?.querySelector('[data-testid="pipo-edge-tab"]')).not.toBeNull();

		const prevCount = chromeMock.sentMessages.length;
		await act(async () => {
			await chromeMock.dispatchMessage({
				type: "FILL_SINGLE_FIELD",
				selector: "#first_name",
				value: "Grace",
			});
			await flushMicrotasks();
		});

		expect(shadow?.querySelector(".pipo-pill")).toBeNull();
		expect(shadow?.querySelector('[data-testid="pipo-edge-tab"]')).not.toBeNull();
		const newScanMessages = chromeMock.sentMessages
			.slice(prevCount)
			.filter(
				(msg) =>
					typeof msg === "object" &&
					msg !== null &&
					(msg as { type?: string }).type === "SCAN_RESULT",
			);
		expect(newScanMessages.length).toBeGreaterThanOrEqual(1);

		// Clicking the edge tab restores the full pill in one click
		const edgeTab = shadow?.querySelector<HTMLButtonElement>('[data-testid="pipo-edge-tab"]');
		expect(edgeTab).not.toBeNull();
		await act(async () => {
			if (edgeTab) dispatchTrustedClick(edgeTab);
			await flushMicrotasks();
		});
		expect(shadow?.querySelector(".pipo-pill")).not.toBeNull();
		expect(shadow?.querySelector('[data-testid="pipo-edge-tab"]')).toBeNull();
	});

	test("defaults to hidden until initial settings resolve and falls back to showOverlay: true when settings are absent", async () => {
		const { cleanup, getClosedShadowRoot } = setupDomGlobals(`
			<form>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />
			</form>
		`);
		activeCleanup = cleanup;

		// Ensure settings key is absent in storage (should fall back to schema default: true)
		await localStore.clear();
		const chromeMock = installChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		const { OVERLAY_HOST_ID } = await import("../../src/entrypoints/contentOverlay");

		let resolveSettings!: (value: ReturnType<typeof ExtensionSettingsSchema.parse>) => void;
		const origGetSettings = localStore.getSettings;
		localStore.getSettings = () =>
			new Promise((resolve) => {
				resolveSettings = resolve;
			});

		try {
			await act(async () => {
				initContentScript();
			});

			// Before settings resolve, triggering a scan must NOT mount the overlay
			await act(async () => {
				await chromeMock.dispatchMessage({
					type: "FILL_SINGLE_FIELD",
					selector: "#first_name",
					value: "Linus",
				});
			});
			expect(document.getElementById(OVERLAY_HOST_ID)).toBeNull();

			// Now resolve using the real absent-settings fallback from localStore
			const fallbackSettings = await origGetSettings();
			expect(fallbackSettings.showOverlay).toBe(true);

			await act(async () => {
				resolveSettings(fallbackSettings);
				await flushMicrotasks();
			});

			const host = document.getElementById(OVERLAY_HOST_ID);
			expect(host).not.toBeNull();
			expect(host?.shadowRoot).toBeNull();
			expect(getClosedShadowRoot(host)?.querySelector(".pipo-pill-container")).not.toBeNull();
		} finally {
			localStore.getSettings = origGetSettings;
		}
	});

	test("displays sign-in prompt instead of CAPTCHA or Review on login/account-creation walls", async () => {
		const { cleanup, getClosedShadowRoot } = setupDomGlobals();
		activeCleanup = cleanup;
		const { ContentOverlayController, OVERLAY_HOST_ID } = await import(
			"../../src/entrypoints/contentOverlay"
		);

		const overlay = new ContentOverlayController({
			onJumpToField: () => {},
		});

		const authFields = [
			DetectedFieldSchema.parse({
				fieldId: "f-email",
				label: "Email Address",
				kind: "email",
				required: true,
				filled: false,
				selector: "#email",
			}),
		];

		await act(async () => {
			overlay.updateFillStatus(0, 4, authFields, [], {
				hasCaptcha: false,
				hasLoginWall: true,
			});
		});

		const host = document.getElementById(OVERLAY_HOST_ID);
		const shadow = getClosedShadowRoot(host);
		const text = shadow?.textContent ?? "";
		expect(text).toContain("PipoApply: Sign-In Required");
		expect(text).not.toContain("CAPTCHA");
		expect(text).not.toContain("0/4 filled");
		expect(text).not.toContain("Review");

		await act(async () => {
			overlay.unmount();
		});
	});
});

describe("Ask Pipo AI gating and inline error popover", () => {
	test("keeps .pipo-pill-actions collapsed and hides Ask Pipo in local-only mode, then reveals Ask Pipo on storage update without reload", async () => {
		const { win, cleanup, getClosedShadowRoot } = setupDomGlobals(`
			<form>
				<label for="why_acme">Why do you want to work at Acme? *</label>
				<textarea id="why_acme" name="why_acme" required></textarea>
				<label for="years_exp">Years of experience</label>
				<input id="years_exp" name="years_exp" type="number" />
			</form>
		`);
		activeCleanup = cleanup;

		await localStore.setSettings(
			ExtensionSettingsSchema.parse({ showOverlay: true, aiProvider: "none" }),
		);
		const chromeMock = installChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		const { OVERLAY_HOST_ID } = await import("../../src/entrypoints/contentOverlay");

		await act(async () => {
			initContentScript();
			await flushMicrotasks();
		});

		const host = document.getElementById(OVERLAY_HOST_ID);
		const shadow = getClosedShadowRoot(host);
		expect(shadow?.querySelector(".pipo-pill-container")).not.toBeNull();

		const textarea = document.getElementById("why_acme") as HTMLTextAreaElement;
		const numberInput = document.getElementById("years_exp") as HTMLInputElement;

		const dispatchTrustedFocusin = (el: HTMLElement) => {
			const evt = new win.FocusEvent("focusin", { bubbles: true }) as unknown as Event;
			Object.defineProperty(evt, "isTrusted", { value: true });
			el.dispatchEvent(evt);
		};

		// Focusing textarea or number input in local-only mode must NOT expand .pipo-pill-actions or show Ask Pipo
		await act(async () => {
			dispatchTrustedFocusin(textarea);
		});
		expect(shadow?.querySelector(".pipo-pill-actions")).toBeNull();
		expect(shadow?.textContent ?? "").not.toContain("Ask Pipo");

		await act(async () => {
			dispatchTrustedFocusin(numberInput);
		});
		expect(shadow?.querySelector(".pipo-pill-actions")).toBeNull();
		expect(shadow?.textContent ?? "").not.toContain("Ask Pipo");

		// Switching to a key-requiring provider without a key keeps Ask Pipo hidden
		await act(async () => {
			chromeMock.emitStorageChange({
				settings: {
					oldValue: { showOverlay: true, aiProvider: "none" },
					newValue: { showOverlay: true, aiProvider: "gemini", apiKeys: {} },
				},
			});
			await flushMicrotasks();
		});
		expect(shadow?.querySelector(".pipo-pill-actions")).toBeNull();

		// Providing an API key via storage change reveals Ask Pipo immediately without page reload
		await act(async () => {
			chromeMock.emitStorageChange({
				settings: {
					oldValue: { showOverlay: true, aiProvider: "gemini", apiKeys: {} },
					newValue: {
						showOverlay: true,
						aiProvider: "gemini",
						apiKeys: { gemini: "AIza-test-key" },
					},
				},
			});
			await flushMicrotasks();
		});
		expect(shadow?.querySelector(".pipo-pill-actions")).not.toBeNull();
		expect(shadow?.textContent ?? "").toContain("Ask Pipo");

		// Switching back to none hides Ask Pipo and collapses .pipo-pill-actions
		await act(async () => {
			chromeMock.emitStorageChange({
				settings: {
					oldValue: { showOverlay: true, aiProvider: "gemini" },
					newValue: { showOverlay: true, aiProvider: "none" },
				},
			});
			await flushMicrotasks();
		});
		expect(shadow?.querySelector(".pipo-pill-actions")).toBeNull();
		expect(shadow?.textContent ?? "").not.toContain("Ask Pipo");
	});

	test("renders full untruncated error popover with Configure AI and Dismiss, keeps Ask Pipo clean, persists without auto-clear, and closes on Dismiss or Escape", async () => {
		const { win, cleanup, getClosedShadowRoot } = setupDomGlobals();
		activeCleanup = cleanup;
		const { ContentOverlayController, OVERLAY_HOST_ID } = await import(
			"../../src/entrypoints/contentOverlay"
		);

		const fullError =
			"API key is required for provider 'openai'. Add your key in AI Providers settings to use Ask Pipo.";
		let nextResult: { ok: boolean; error?: string; code?: string } = {
			ok: false,
			error: fullError,
			code: "MISSING_API_KEY",
		};
		let openSettingsCalls = 0;

		const overlay = new ContentOverlayController({
			onJumpToField: () => {},
			onAskAiDraft: async () => nextResult,
			onOpenAiSettings: () => {
				openSettingsCalls += 1;
			},
		});

		const field = DetectedFieldSchema.parse({
			fieldId: "why-acme",
			label: "Why do you want to work at Acme Robotics?",
			kind: "textarea",
			required: true,
			filled: false,
			selector: "#why-acme",
		});

		const scheduledTimeouts: number[] = [];
		const origSetTimeout = win.setTimeout.bind(win);
		win.setTimeout = ((fn: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
			if (typeof delay === "number") scheduledTimeouts.push(delay);
			return origSetTimeout(fn, delay, ...args);
		}) as typeof win.setTimeout;

		try {
			await act(async () => {
				overlay.setAiConfigured(true);
				overlay.updateFillStatus(8, 10, [field]);
				overlay.setFocusedTextField(field);
			});

			const shadow = getClosedShadowRoot(document.getElementById(OVERLAY_HOST_ID));
			const findBtn = (label: string) =>
				Array.from(shadow?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
					(btn) => btn.textContent?.trim() === label || btn.textContent?.includes(label),
				);

			const askBtn = findBtn("Ask Pipo");
			expect(askBtn).toBeDefined();

			// Trigger runtime error
			scheduledTimeouts.length = 0;
			await act(async () => {
				if (askBtn) dispatchTrustedClick(askBtn);
				await flushMicrotasks();
			});

			// Error popover shows full untruncated message, Ask Pipo label stays clean, no 3000ms auto-clear timer
			const popover = shadow?.querySelector('[data-testid="pipo-draft-error-popover"]');
			expect(popover).not.toBeNull();
			expect(popover?.textContent).toContain(fullError);
			expect(askBtn?.textContent).toBe("✨ Ask Pipo");
			expect(shadow?.querySelector('[data-testid="pipo-draft-alert"]')?.textContent).toBe(
				fullError,
			);
			expect(scheduledTimeouts).not.toContain(3000);

			const configureBtn = Array.from(
				popover?.querySelectorAll<HTMLButtonElement>("button") ?? [],
			).find((b) => b.textContent?.trim() === "Configure AI");
			const dismissBtn = Array.from(
				popover?.querySelectorAll<HTMLButtonElement>("button") ?? [],
			).find((b) => b.textContent?.trim() === "Dismiss");
			expect(configureBtn).toBeDefined();
			expect(dismissBtn).toBeDefined();

			// Untrusted clicks on Configure AI and Dismiss are ignored
			await act(async () => {
				configureBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
				dismissBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
			});
			expect(openSettingsCalls).toBe(0);
			expect(shadow?.querySelector('[data-testid="pipo-draft-error-popover"]')).not.toBeNull();

			// Trusted click on Configure AI invokes onOpenAiSettings
			await act(async () => {
				if (configureBtn) dispatchTrustedClick(configureBtn);
			});
			expect(openSettingsCalls).toBe(1);

			// Trusted click on Dismiss closes popover and clears assertive alert
			await act(async () => {
				if (dismissBtn) dispatchTrustedClick(dismissBtn);
			});
			expect(shadow?.querySelector('[data-testid="pipo-draft-error-popover"]')).toBeNull();
			expect(shadow?.querySelector('[data-testid="pipo-draft-alert"]')?.textContent).toBe("");
			expect(shadow?.activeElement).toBe(askBtn);

			// Non-actionable local error omits Configure AI and closes on Escape
			nextResult = { ok: false, error: "Could not insert drafted text." };
			await act(async () => {
				if (askBtn) dispatchTrustedClick(askBtn);
				await flushMicrotasks();
			});
			const localPopover = shadow?.querySelector('[data-testid="pipo-draft-error-popover"]');
			expect(localPopover).not.toBeNull();
			expect(localPopover?.textContent).toContain("Could not insert drafted text.");
			expect(localPopover?.textContent).not.toContain("Configure AI");

			await act(async () => {
				shadow?.querySelector(".pipo-pill-container")?.dispatchEvent(
					new win.KeyboardEvent("keydown", {
						key: "Escape",
						bubbles: true,
						cancelable: true,
					}) as unknown as Event,
				);
			});
			expect(shadow?.querySelector('[data-testid="pipo-draft-error-popover"]')).toBeNull();
			expect(shadow?.activeElement).toBe(askBtn);
		} finally {
			win.setTimeout = origSetTimeout;
			await act(async () => {
				overlay.unmount();
			});
		}
	});

	test("clicking Configure AI in content script overlay sends OPEN_DASHBOARD with section ai", async () => {
		const { win, cleanup, getClosedShadowRoot } = setupDomGlobals(`
			<form>
				<label for="why_acme">Why Acme? *</label>
				<textarea id="why_acme" name="why_acme" required></textarea>
			</form>
		`);
		activeCleanup = cleanup;

		await localStore.setSettings(
			ExtensionSettingsSchema.parse({ showOverlay: true, aiProvider: "openai-compat" }),
		);
		const chromeMock = installChromeMock();
		const origSendMessage = chrome.runtime.sendMessage;
		chrome.runtime.sendMessage = (async (msg: unknown) => {
			chromeMock.sentMessages.push(msg);
			if (
				typeof msg === "object" &&
				msg !== null &&
				(msg as { type?: string }).type === "ASK_AI_DRAFT"
			) {
				return {
					ok: false,
					fieldId: "why_acme",
					error:
						"API key is required for provider 'openai'. Add your key in AI Providers settings.",
					code: "MISSING_API_KEY",
				};
			}
			return { ok: true };
		}) as typeof chrome.runtime.sendMessage;

		try {
			const { initContentScript } = await import("../../src/entrypoints/content");
			const { OVERLAY_HOST_ID } = await import("../../src/entrypoints/contentOverlay");

			await act(async () => {
				initContentScript();
				await flushMicrotasks();
			});

			const textarea = document.getElementById("why_acme") as HTMLTextAreaElement;
			await act(async () => {
				const evt = new win.FocusEvent("focusin", { bubbles: true }) as unknown as Event;
				Object.defineProperty(evt, "isTrusted", { value: true });
				textarea.dispatchEvent(evt);
			});

			const shadow = getClosedShadowRoot(document.getElementById(OVERLAY_HOST_ID));
			const askBtn = Array.from(shadow?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
				(b) => b.textContent?.includes("Ask Pipo"),
			);
			expect(askBtn).toBeDefined();

			await act(async () => {
				if (askBtn) dispatchTrustedClick(askBtn);
				await flushMicrotasks();
			});

			const configureBtn = Array.from(
				shadow?.querySelectorAll<HTMLButtonElement>(
					'[data-testid="pipo-draft-error-popover"] button',
				) ?? [],
			).find((b) => b.textContent?.trim() === "Configure AI");
			expect(configureBtn).toBeDefined();

			await act(async () => {
				if (configureBtn) dispatchTrustedClick(configureBtn);
				await flushMicrotasks();
			});

			expect(chromeMock.sentMessages).toContainEqual({
				type: "OPEN_DASHBOARD",
				section: "ai",
			});
		} finally {
			chrome.runtime.sendMessage = origSendMessage;
		}
	});
});

describe("Guided value-preview attention review in floating overlay", () => {
	test("expanding via .pipo-pill-status keeps focus in overlay without jumping, displays value preview and queue progress, and auto-scrolls on Confirm", async () => {
		const { cleanup, getClosedShadowRoot } = setupDomGlobals();
		activeCleanup = cleanup;
		const { ContentOverlayController, OVERLAY_HOST_ID } = await import(
			"../../src/entrypoints/contentOverlay"
		);

		const jumpedIds: string[] = [];
		const confirmedIds: string[] = [];

		const overlay = new ContentOverlayController({
			onJumpToField: (field) => {
				jumpedIds.push(field.fieldId);
			},
			onConfirmField: async (field) => {
				confirmedIds.push(field.fieldId);
			},
		});

		const truncatedField = DetectedFieldSchema.parse({
			fieldId: "f-work-auth",
			label: "Are you legally authorized to work in the United States?",
			kind: "select",
			required: true,
			filled: true,
			currentValue: "Yes — Authorized without sponsorship",
			fillSource: "dictionary",
			matchTier: "keyword",
			needsReview: true,
			reviewStatus: "pending",
			attentionReason: "truncated",
			selector: "#work-auth",
		});
		const keywordField = DetectedFieldSchema.parse({
			fieldId: "f-sponsorship",
			label: "Will you require sponsorship?",
			kind: "select",
			required: true,
			filled: true,
			currentValue: "No",
			fillSource: "dictionary",
			matchTier: "keyword",
			needsReview: true,
			reviewStatus: "pending",
			selector: "#sponsorship",
		});
		const manualField = DetectedFieldSchema.parse({
			fieldId: "f-portfolio",
			label: "Portfolio Link",
			kind: "url",
			required: false,
			filled: false,
			needsManual: true,
			attentionReason: "needs_manual",
			selector: "#portfolio",
		});

		await act(async () => {
			overlay.updateFillStatus(9, 12, [], [truncatedField, keywordField], {
				truncatedCount: 1,
				manualFailureFields: [manualField],
			});
		});

		const shadow = getClosedShadowRoot(document.getElementById(OVERLAY_HOST_ID));
		expect(shadow).not.toBeNull();
		if (!shadow) return;

		// Clicking .pipo-pill-status expands the overlay without stealing focus from the overlay
		const statusBtn = shadow.querySelector<HTMLButtonElement>(".pipo-pill-status");
		expect(statusBtn).not.toBeNull();
		await act(async () => {
			if (statusBtn) dispatchTrustedClick(statusBtn);
		});

		expect(jumpedIds).toEqual([]);

		const card = shadow.querySelector('[data-testid="pipo-attention-card"]');
		expect(card).not.toBeNull();
		expect(card?.querySelector(".pipo-attention-eyebrow")?.textContent).toBe(
			"Flagged field 1 of 3",
		);
		const reasonEl = card?.querySelector(".pipo-attention-reason");
		expect(reasonEl?.textContent).toBe("Truncated to max length");
		expect(reasonEl?.getAttribute("title")).toBe("Truncated to max length");

		const previewEl = card?.querySelector('[data-testid="pipo-attention-preview"]');
		expect(previewEl?.textContent).toBe("Filled: Yes — Authorized without sponsorship");
		expect(previewEl?.getAttribute("title")).toBe("Filled: Yes — Authorized without sponsorship");

		const findBtn = (label: string) =>
			Array.from(card?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
				(b) => b.textContent?.trim() === label,
			);
		expect(findBtn("Confirm")).toBeDefined();
		expect(findBtn("Jump to field")).toBeDefined();
		expect(findBtn("Review Next")).toBeUndefined();
		expect(card?.querySelector('[data-testid="pipo-attention-prev"]')).not.toBeNull();
		expect(card?.querySelector('[data-testid="pipo-attention-next"]')).not.toBeNull();

		// Confirming item 1 of 3 auto-scrolls to item 2 (f-sponsorship)
		await act(async () => {
			const confirmBtn = findBtn("Confirm");
			if (confirmBtn) dispatchTrustedClick(confirmBtn);
			await flushMicrotasks();
		});
		expect(confirmedIds).toEqual(["f-work-auth"]);
		expect(jumpedIds).toEqual(["f-sponsorship"]);

		// Update overlay state to reflect 2 remaining flagged fields
		await act(async () => {
			overlay.updateFillStatus(9, 12, [], [keywordField], {
				truncatedCount: 0,
				manualFailureFields: [manualField],
			});
		});

		expect(card?.querySelector(".pipo-attention-eyebrow")?.textContent).toBe(
			"Flagged field 1 of 2",
		);
		expect(card?.querySelector(".pipo-attention-reason")?.textContent).toBe("Keyword match");
		expect(card?.querySelector('[data-testid="pipo-attention-preview"]')?.textContent).toBe(
			"Filled: No",
		);

		// Confirming item 1 of 2 auto-scrolls to the remaining manual field (f-portfolio)
		await act(async () => {
			const confirmBtn = findBtn("Confirm");
			if (confirmBtn) dispatchTrustedClick(confirmBtn);
			await flushMicrotasks();
		});
		expect(confirmedIds).toEqual(["f-work-auth", "f-sponsorship"]);
		expect(jumpedIds).toEqual(["f-sponsorship", "f-portfolio"]);

		// Update overlay state to a single remaining manual-entry field
		await act(async () => {
			overlay.updateFillStatus(9, 12, [], [], {
				truncatedCount: 0,
				manualFailureFields: [manualField],
			});
		});

		expect(card?.querySelector(".pipo-attention-eyebrow")?.textContent).toBe("1 flagged field");
		expect(card?.querySelector(".pipo-attention-reason")?.textContent).toBe("Needs manual entry");
		expect(card?.querySelector('[data-testid="pipo-attention-preview"]')).toBeNull();
		const guidanceEl = card?.querySelector('[data-testid="pipo-attention-guidance"]');
		expect(guidanceEl?.textContent).toBe("Enter manually on page");
		expect(guidanceEl?.textContent).not.toContain("Needs manual entry");
		expect(findBtn("Confirm")).toBeUndefined();
		expect(findBtn("Review Next")).toBeUndefined();
		expect(card?.querySelector('[data-testid="pipo-attention-prev"]')).toBeNull();
		expect(card?.querySelector('[data-testid="pipo-attention-next"]')).toBeNull();
		const jumpBtn = findBtn("Jump to field");
		expect(jumpBtn).toBeDefined();

		await act(async () => {
			if (jumpBtn) dispatchTrustedClick(jumpBtn);
		});
		expect(jumpedIds).toEqual(["f-sponsorship", "f-portfolio", "f-portfolio"]);

		// Collapsing via .pipo-pill-status does not trigger an extra jump
		await act(async () => {
			if (statusBtn) dispatchTrustedClick(statusBtn);
		});
		expect(jumpedIds).toEqual(["f-sponsorship", "f-portfolio", "f-portfolio"]);

		await act(async () => {
			overlay.unmount();
		});
	});

	test("Jump to field focuses field 1 of 3 without advancing, Previous/Next cycle with wrap-around, pill Review focuses field 1 before advancing, and untrusted clicks are ignored", async () => {
		const { win, cleanup, getClosedShadowRoot } = setupDomGlobals(`
			<form>
				<input id="work-auth" type="text" />
				<input id="sponsorship" type="text" />
				<input id="portfolio" type="url" />
			</form>
		`);
		activeCleanup = cleanup;
		const { ContentOverlayController, OVERLAY_HOST_ID } = await import(
			"../../src/entrypoints/contentOverlay"
		);

		const jumpedIds: string[] = [];
		const overlay = new ContentOverlayController({
			onJumpToField: (field) => jumpedIds.push(field.fieldId),
			onConfirmField: async () => {},
		});

		const field1 = DetectedFieldSchema.parse({
			fieldId: "f-work-auth",
			label: "Work Authorization",
			kind: "text",
			required: true,
			filled: true,
			currentValue: "Yes — Authorized without sponsorship",
			attentionReason: "truncated",
			needsReview: true,
			reviewStatus: "pending",
			selector: "#work-auth",
		});
		const field2 = DetectedFieldSchema.parse({
			fieldId: "f-sponsorship",
			label: "Visa Sponsorship",
			kind: "text",
			required: true,
			filled: true,
			currentValue: "No",
			fillSource: "dictionary",
			matchTier: "keyword",
			needsReview: true,
			reviewStatus: "pending",
			selector: "#sponsorship",
		});
		const field3 = DetectedFieldSchema.parse({
			fieldId: "f-portfolio",
			label: "Portfolio URL",
			kind: "url",
			required: false,
			filled: false,
			needsManual: true,
			attentionReason: "needs_manual",
			selector: "#portfolio",
		});

		await act(async () => {
			overlay.updateFillStatus(9, 12, [], [field1, field2], {
				truncatedCount: 1,
				manualFailureFields: [field3],
			});
		});

		const shadow = getClosedShadowRoot(document.getElementById(OVERLAY_HOST_ID));
		expect(shadow).not.toBeNull();
		if (!shadow) return;

		// Expand via .pipo-pill-status without stealing focus
		const statusBtn = shadow.querySelector<HTMLButtonElement>(".pipo-pill-status");
		await act(async () => {
			if (statusBtn) dispatchTrustedClick(statusBtn);
		});
		expect(jumpedIds).toEqual([]);

		const card = shadow.querySelector('[data-testid="pipo-attention-card"]');
		expect(card).not.toBeNull();
		const getEyebrow = () =>
			shadow.querySelector('[data-testid="pipo-attention-card"] .pipo-attention-eyebrow')
				?.textContent;
		const getPrevBtn = () =>
			card?.querySelector<HTMLButtonElement>('[data-testid="pipo-attention-prev"]');
		const getNextBtn = () =>
			card?.querySelector<HTMLButtonElement>('[data-testid="pipo-attention-next"]');
		const getJumpBtn = () =>
			Array.from(card?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
				(b) => b.textContent?.trim() === "Jump to field",
			);
		const getPillReviewBtn = () =>
			Array.from(
				shadow.querySelectorAll<HTMLButtonElement>(".pipo-pill-inline-actions button"),
			).find((b) => b.textContent?.trim() === "Review");

		expect(getEyebrow()).toBe("Flagged field 1 of 3");
		expect(getPrevBtn()?.getAttribute("aria-label")).toBe("Previous flagged field");
		expect(getNextBtn()?.getAttribute("aria-label")).toBe("Next flagged field");

		// Untrusted clicks on Jump to field, Previous, and Next are ignored
		await act(async () => {
			getJumpBtn()?.dispatchEvent(
				new win.MouseEvent("click", { bubbles: true, cancelable: true }) as unknown as Event,
			);
			getPrevBtn()?.dispatchEvent(
				new win.MouseEvent("click", { bubbles: true, cancelable: true }) as unknown as Event,
			);
			getNextBtn()?.dispatchEvent(
				new win.MouseEvent("click", { bubbles: true, cancelable: true }) as unknown as Event,
			);
		});
		expect(jumpedIds).toEqual([]);
		expect(getEyebrow()).toBe("Flagged field 1 of 3");

		// Trusted click on pill Review while already expanded focuses field 1 first instead of skipping to field 2
		await act(async () => {
			const reviewBtn = getPillReviewBtn();
			if (reviewBtn) dispatchTrustedClick(reviewBtn);
		});
		expect(jumpedIds).toEqual(["f-work-auth"]);
		expect(getEyebrow()).toBe("Flagged field 1 of 3");

		// Second trusted click on pill Review advances to field 2
		await act(async () => {
			const reviewBtn = getPillReviewBtn();
			if (reviewBtn) dispatchTrustedClick(reviewBtn);
		});
		expect(jumpedIds).toEqual(["f-work-auth", "f-sponsorship"]);
		expect(getEyebrow()).toBe("Flagged field 2 of 3");

		// Previous returns to field 1, and Previous again wraps around to field 3
		await act(async () => {
			const prevBtn = getPrevBtn();
			if (prevBtn) dispatchTrustedClick(prevBtn);
		});
		expect(jumpedIds).toEqual(["f-work-auth", "f-sponsorship", "f-work-auth"]);
		expect(getEyebrow()).toBe("Flagged field 1 of 3");

		await act(async () => {
			const prevBtn = getPrevBtn();
			if (prevBtn) dispatchTrustedClick(prevBtn);
		});
		expect(jumpedIds).toEqual(["f-work-auth", "f-sponsorship", "f-work-auth", "f-portfolio"]);
		expect(getEyebrow()).toBe("Flagged field 3 of 3");

		// Next from field 3 wraps around to field 1
		await act(async () => {
			const nextBtn = getNextBtn();
			if (nextBtn) dispatchTrustedClick(nextBtn);
		});
		expect(jumpedIds).toEqual([
			"f-work-auth",
			"f-sponsorship",
			"f-work-auth",
			"f-portfolio",
			"f-work-auth",
		]);
		expect(getEyebrow()).toBe("Flagged field 1 of 3");

		// Trusted click on Jump to field focuses field 1 without changing index
		await act(async () => {
			const jumpBtn = getJumpBtn();
			if (jumpBtn) dispatchTrustedClick(jumpBtn);
		});
		expect(jumpedIds[jumpedIds.length - 1]).toBe("f-work-auth");
		expect(getEyebrow()).toBe("Flagged field 1 of 3");

		// When a new fill starts and completes while expanded, pill Review focuses field 1 again before advancing
		await act(async () => {
			overlay.setFilling(true, 12);
		});
		await act(async () => {
			overlay.setFilling(false);
			overlay.updateFillStatus(9, 12, [], [field1, field2], {
				truncatedCount: 1,
				manualFailureFields: [field3],
			});
		});

		const countBeforeReview = jumpedIds.length;
		await act(async () => {
			const reviewBtn = getPillReviewBtn();
			if (reviewBtn) dispatchTrustedClick(reviewBtn);
		});
		expect(jumpedIds.slice(countBeforeReview)).toEqual(["f-work-auth"]);
		expect(getEyebrow()).toBe("Flagged field 1 of 3");

		await act(async () => {
			const reviewBtn = getPillReviewBtn();
			if (reviewBtn) dispatchTrustedClick(reviewBtn);
		});
		expect(jumpedIds.slice(countBeforeReview)).toEqual(["f-work-auth", "f-sponsorship"]);
		expect(getEyebrow()).toBe("Flagged field 2 of 3");

		await act(async () => {
			overlay.unmount();
		});
	});
});

describe("ContentOverlayController save toast persistence, pauseable timer, Escape, and focus restoration", () => {
	test("keeps Undo save toast persistent without scheduling a timer and allows Undo after more than 8 seconds", async () => {
		const { win, cleanup, getClosedShadowRoot } = setupDomGlobals(`
			<form>
				<label for="custom_q">Why Acme?</label>
				<input id="custom_q" type="text" />
			</form>
		`);
		activeCleanup = cleanup;
		const { ContentOverlayController, OVERLAY_HOST_ID } = await import(
			"../../src/entrypoints/contentOverlay"
		);

		const scheduledDelays: number[] = [];
		const origSetTimeout = win.setTimeout.bind(win);
		win.setTimeout = ((fn: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
			scheduledDelays.push(delay ?? 0);
			return origSetTimeout(fn, delay, ...args);
		}) as typeof win.setTimeout;

		let now = 50_000;
		const origDateNow = Date.now;
		Date.now = () => now;

		const overlay = new ContentOverlayController({ onJumpToField: () => {} });
		let undoCalls = 0;

		try {
			await act(async () => {
				overlay.showSaveToast("Saved 1 custom answer to Dictionary", {
					onUndo: async () => {
						undoCalls += 1;
						overlay.showSaveToast("Reverted 1 saved answer", { durationMs: 3000 });
					},
				});
			});

			// Undo save toast must NOT schedule any auto-dismiss timeout
			expect(scheduledDelays).toEqual([]);
			const shadow = getClosedShadowRoot(document.getElementById(OVERLAY_HOST_ID));
			const saveToast = shadow?.querySelector('[data-testid="pipo-save-toast"]');
			expect(saveToast).not.toBeNull();

			// Simulate > 8 seconds elapsing
			now += 12_000;
			expect(overlay.getState().saveToast?.canUndo).toBe(true);

			const undoBtn = Array.from(
				saveToast?.querySelectorAll<HTMLButtonElement>("button") ?? [],
			).find((btn) => btn.textContent?.trim() === "Undo");
			expect(undoBtn).toBeDefined();

			await act(async () => {
				if (undoBtn) dispatchTrustedClick(undoBtn);
				await flushMicrotasks();
			});

			expect(undoCalls).toBe(1);
			// Confirmation toast without Undo schedules its 3000ms timer
			expect(scheduledDelays).toEqual([3000]);
			expect(overlay.getState().saveToast?.message).toBe("Reverted 1 saved answer");
			expect(overlay.getState().saveToast?.canUndo).toBe(false);
		} finally {
			win.setTimeout = origSetTimeout;
			Date.now = origDateNow;
			await act(async () => {
				overlay.unmount();
			});
		}
	});

	test("pauses timed save toast on hover, closed Shadow DOM focus, and hidden tab visibility, then resumes remaining time", async () => {
		const { win, cleanup, getClosedShadowRoot } = setupDomGlobals();
		activeCleanup = cleanup;
		const { ContentOverlayController, OVERLAY_HOST_ID } = await import(
			"../../src/entrypoints/contentOverlay"
		);

		let now = 20_000;
		const origDateNow = Date.now;
		Date.now = () => now;

		type ScheduledEntry = { id: number; fn: () => void; delay: number; cleared: boolean };
		let nextTimerId = 1;
		const scheduled: ScheduledEntry[] = [];
		const origSetTimeout = win.setTimeout.bind(win);
		const origClearTimeout = win.clearTimeout.bind(win);
		win.setTimeout = ((fn: () => void, delay?: number) => {
			const entry: ScheduledEntry = {
				id: nextTimerId++,
				fn,
				delay: delay ?? 0,
				cleared: false,
			};
			scheduled.push(entry);
			return entry.id as unknown as ReturnType<typeof win.setTimeout>;
		}) as unknown as typeof win.setTimeout;
		win.clearTimeout = ((id: unknown) => {
			const entry = scheduled.find((item) => item.id === id);
			if (entry) entry.cleared = true;
		}) as unknown as typeof win.clearTimeout;

		let visibilityState: DocumentVisibilityState = "visible";
		Object.defineProperty(document, "visibilityState", {
			configurable: true,
			get: () => visibilityState,
		});

		const overlay = new ContentOverlayController({ onJumpToField: () => {} });

		try {
			await act(async () => {
				overlay.showSaveToast("Reverted 1 saved answer", { durationMs: 3000 });
			});

			expect(scheduled.map((s) => s.delay)).toEqual([3000]);
			const shadow = getClosedShadowRoot(document.getElementById(OVERLAY_HOST_ID));
			const saveToast = shadow?.querySelector<HTMLElement>('[data-testid="pipo-save-toast"]');
			const dismissBtn = saveToast?.querySelector<HTMLButtonElement>(
				'button[aria-label="Dismiss save notification"]',
			);
			expect(saveToast).not.toBeNull();
			expect(dismissBtn).not.toBeNull();

			// Hover after 800ms -> pauses with 2200ms remaining
			now += 800;
			await act(async () => {
				saveToast?.dispatchEvent(
					new win.MouseEvent("mouseover", { bubbles: true }) as unknown as Event,
				);
			});
			expect(scheduled[0]?.cleared).toBe(true);

			// Focus dismiss button inside closed Shadow DOM while hovered, then leave hover
			await act(async () => {
				dismissBtn?.focus();
			});
			await act(async () => {
				saveToast?.dispatchEvent(
					new win.MouseEvent("mouseout", { bubbles: true }) as unknown as Event,
				);
			});
			// Still paused because focus is inside
			expect(scheduled.length).toBe(1);

			// Blur out -> resumes with 2200ms remaining
			await act(async () => {
				dismissBtn?.blur();
			});
			expect(scheduled.length).toBe(2);
			expect(scheduled[1]?.delay).toBe(2200);

			// Hide tab after 1000ms -> pauses with 1200ms remaining
			now += 1000;
			visibilityState = "hidden";
			await act(async () => {
				document.dispatchEvent(new win.Event("visibilitychange") as unknown as Event);
			});
			expect(scheduled[1]?.cleared).toBe(true);

			// Return to tab -> resumes with 1200ms remaining
			now += 4000;
			visibilityState = "visible";
			await act(async () => {
				document.dispatchEvent(new win.Event("visibilitychange") as unknown as Event);
			});
			expect(scheduled.length).toBe(3);
			expect(scheduled[2]?.delay).toBe(1200);

			// Fire remaining timer -> dismisses save toast
			await act(async () => {
				scheduled[2]?.fn();
			});
			expect(overlay.getState().saveToast).toBeNull();
			expect(shadow?.querySelector('[data-testid="pipo-save-toast"]')).toBeNull();
		} finally {
			win.setTimeout = origSetTimeout;
			win.clearTimeout = origClearTimeout;
			Date.now = origDateNow;
			await act(async () => {
				overlay.unmount();
			});
		}
	});

	test("dismisses save toast on Escape while focused inside closed Shadow DOM and restores focus to previous page element", async () => {
		const { win, cleanup, getClosedShadowRoot } = setupDomGlobals(`
			<form>
				<label for="custom_answer">Why do you want to join?</label>
				<input id="custom_answer" type="text" />
			</form>
		`);
		activeCleanup = cleanup;
		const { ContentOverlayController, OVERLAY_HOST_ID } = await import(
			"../../src/entrypoints/contentOverlay"
		);

		const overlay = new ContentOverlayController({ onJumpToField: () => {} });
		const input = document.getElementById("custom_answer") as HTMLInputElement;
		input.focus();
		expect(document.activeElement).toBe(input);

		try {
			await act(async () => {
				overlay.showSaveToast("Saved 1 custom answer to Dictionary", {
					onUndo: () => {},
				});
			});

			const shadow = getClosedShadowRoot(document.getElementById(OVERLAY_HOST_ID));
			const saveToast = shadow?.querySelector<HTMLElement>('[data-testid="pipo-save-toast"]');
			const undoBtn = Array.from(
				saveToast?.querySelectorAll<HTMLButtonElement>("button") ?? [],
			).find((btn) => btn.textContent?.trim() === "Undo");
			expect(undoBtn).toBeDefined();

			await act(async () => {
				undoBtn?.focus();
			});
			expect(shadow?.activeElement).toBe(undoBtn);

			// Press Escape while focused inside .pipo-save-toast
			await act(async () => {
				undoBtn?.dispatchEvent(
					new win.KeyboardEvent("keydown", {
						key: "Escape",
						bubbles: true,
						cancelable: true,
					}) as unknown as Event,
				);
			});

			expect(overlay.getState().saveToast).toBeNull();
			expect(shadow?.querySelector('[data-testid="pipo-save-toast"]')).toBeNull();
			expect(document.activeElement).toBe(input);
			expect(document.activeElement).not.toBe(document.body);
		} finally {
			await act(async () => {
				overlay.unmount();
			});
		}
	});
});

describe("Overlay pill expand chevron, hover state, and viewport clamping", () => {
	test("renders .pipo-pill-chevron after tooltipped .pipo-pill-label and toggles aria-expanded", async () => {
		const { cleanup, getClosedShadowRoot } = setupDomGlobals();
		activeCleanup = cleanup;
		const { ContentOverlayController, OVERLAY_HOST_ID } = await import(
			"../../src/entrypoints/contentOverlay"
		);

		const overlay = new ContentOverlayController({
			onJumpToField: () => {},
			onFillPage: () => {},
		});

		await act(async () => {
			overlay.updateFillStatus(0, 8, [], []);
		});

		const shadow = getClosedShadowRoot(document.getElementById(OVERLAY_HOST_ID));
		expect(shadow).not.toBeNull();
		if (!shadow) return;

		const statusBtn = shadow.querySelector<HTMLButtonElement>(".pipo-pill-status");
		expect(statusBtn).not.toBeNull();
		expect(statusBtn?.getAttribute("aria-expanded")).toBe("false");
		expect(statusBtn?.getAttribute("aria-controls")).toBeNull();

		const labelEl = statusBtn?.querySelector<HTMLSpanElement>(".pipo-pill-label");
		expect(labelEl).not.toBeNull();
		expect(labelEl?.textContent).toBe("PipoApply: 8 fields ready");
		expect(labelEl?.getAttribute("title")).toBe("PipoApply: 8 fields ready");

		const chevronEl = statusBtn?.querySelector<SVGSVGElement>("svg.pipo-pill-chevron");
		expect(chevronEl).not.toBeNull();
		expect(chevronEl?.getAttribute("aria-hidden")).toBe("true");
		expect(labelEl?.nextElementSibling).toBe(chevronEl);

		await act(async () => {
			if (statusBtn) dispatchTrustedClick(statusBtn);
		});
		expect(statusBtn?.getAttribute("aria-expanded")).toBe("true");
		expect(statusBtn?.getAttribute("aria-controls")).toBe("pipo-pill-actions");
		expect(shadow.querySelector("#pipo-pill-actions")).not.toBeNull();

		await act(async () => {
			if (statusBtn) dispatchTrustedClick(statusBtn);
		});
		expect(statusBtn?.getAttribute("aria-expanded")).toBe("false");
		expect(statusBtn?.getAttribute("aria-controls")).toBeNull();

		await act(async () => {
			overlay.unmount();
		});
	});

	test("preserves full title tooltip and keeps Review and Hide links intact with long status strings", async () => {
		const { cleanup, getClosedShadowRoot } = setupDomGlobals();
		activeCleanup = cleanup;
		const { ContentOverlayController, OVERLAY_HOST_ID } = await import(
			"../../src/entrypoints/contentOverlay"
		);

		const jumpedIds: string[] = [];
		const overlay = new ContentOverlayController({
			onJumpToField: (field) => {
				jumpedIds.push(field.fieldId);
			},
		});

		const [flagged1, flagged2, manualField] = [
			DetectedFieldSchema.parse({
				fieldId: "f-1",
				label: "Work Authorization",
				kind: "select",
				required: true,
				filled: true,
				currentValue: "Authorized",
				needsReview: true,
				reviewStatus: "pending",
				attentionReason: "truncated",
				selector: "#f-1",
			}),
			DetectedFieldSchema.parse({
				fieldId: "f-2",
				label: "Sponsorship",
				kind: "select",
				required: true,
				filled: true,
				currentValue: "No",
				needsReview: true,
				reviewStatus: "pending",
				selector: "#f-2",
			}),
			DetectedFieldSchema.parse({
				fieldId: "f-3",
				label: "Portfolio",
				kind: "url",
				required: false,
				filled: false,
				needsManual: true,
				attentionReason: "needs_manual",
				selector: "#f-3",
			}),
		] as const;

		await act(async () => {
			overlay.updateFillStatus(14, 22, [], [flagged1, flagged2], {
				truncatedCount: 1,
				manualFailureFields: [manualField],
			});
		});

		const shadow = getClosedShadowRoot(document.getElementById(OVERLAY_HOST_ID));
		expect(shadow).not.toBeNull();
		if (!shadow) return;

		const expectedLongLabel = "PipoApply: 14/22 filled (3 need attention · 1 truncated)";
		const labelEl = shadow.querySelector<HTMLSpanElement>(".pipo-pill-label");
		expect(labelEl?.textContent).toBe(expectedLongLabel);
		expect(labelEl?.getAttribute("title")).toBe(expectedLongLabel);
		expect(shadow.querySelector("svg.pipo-pill-chevron")).not.toBeNull();

		const inlineActions = shadow.querySelector<HTMLElement>(".pipo-pill-inline-actions");
		expect(inlineActions).not.toBeNull();
		const actionButtons = Array.from(
			inlineActions?.querySelectorAll<HTMLButtonElement>("button.pipo-pill-link") ?? [],
		);
		expect(actionButtons.map((btn) => btn.textContent?.trim())).toEqual(["Review", "Hide"]);

		// Clicking Review still jumps to the first flagged field
		const reviewBtn = actionButtons[0];
		expect(reviewBtn).toBeDefined();
		await act(async () => {
			if (reviewBtn) dispatchTrustedClick(reviewBtn);
		});
		expect(jumpedIds).toEqual(["f-1"]);

		// Long status notice (87 chars) updates title tooltip while keeping Hide intact
		const zeroCatNotice =
			"Autofill paused: enable at least one category in the Side Panel or Settings.";
		await act(async () => {
			overlay.setStatusNotice(zeroCatNotice, 0);
		});
		const expectedNoticeLabel = `PipoApply: ${zeroCatNotice}`;
		expect(labelEl?.textContent).toBe(expectedNoticeLabel);
		expect(labelEl?.getAttribute("title")).toBe(expectedNoticeLabel);

		const hideBtn = Array.from(
			shadow.querySelectorAll<HTMLButtonElement>(".pipo-pill-inline-actions button.pipo-pill-link"),
		).find((btn) => btn.textContent?.trim() === "Hide");
		expect(hideBtn).toBeDefined();

		await act(async () => {
			if (hideBtn) dispatchTrustedClick(hideBtn);
		});
		expect(overlay.isCollapsed()).toBe(true);
		expect(overlay.isDismissed()).toBe(false);
		expect(shadow.querySelector('[data-testid="pipo-edge-tab"]')).not.toBeNull();

		await act(async () => {
			overlay.unmount();
		});
	});

	test("overlay.css clamps .pipo-pill width, styles hover/truncation/chevron rotation, and respects reduced motion", async () => {
		const css = await Bun.file(
			new URL("../../src/entrypoints/overlay.css", import.meta.url),
		).text();

		expect(css).toMatch(/\.pipo-pill\s*\{[^}]*max-width:\s*calc\(100vw - 32px\)/s);
		expect(css).toMatch(/\.pipo-pill-status\s*\{[^}]*min-width:\s*0[^}]*flex:\s*1 1 auto/s);
		expect(css).toMatch(/\.pipo-pill-status:hover\s*\{[^}]*background:\s*var\(--bg-subtle\)/s);
		expect(css).toMatch(
			/\.pipo-pill-label\s*\{[^}]*min-width:\s*0[^}]*overflow:\s*hidden[^}]*text-overflow:\s*ellipsis[^}]*white-space:\s*nowrap/s,
		);
		expect(css).toMatch(/\.pipo-pill-chevron\s*\{[^}]*flex-shrink:\s*0/s);
		expect(css).toMatch(
			/\.pipo-pill-status\[aria-expanded="true"\]\s+\.pipo-pill-chevron\s*\{[^}]*transform:\s*rotate\(180deg\)/s,
		);
		expect(css).toMatch(/\.pipo-pill-inline-actions\s*\{[^}]*flex-shrink:\s*0/s);
		expect(css).toMatch(/\.pipo-attention-nav\s*\{[^}]*display:\s*inline-flex/s);
		expect(css).toMatch(
			/\.pipo-attention-nav-btn\s*\{[^}]*border:\s*1px solid var\(--border-default\)/s,
		);
		expect(css).toMatch(
			/\.pipo-attention-nav-btn:focus-visible[^{]*\{[^}]*outline:\s*2px solid var\(--color-focus-ring\)/s,
		);
		expect(css).toMatch(
			/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*\.pipo-attention-nav-btn[^}]*transition:\s*none/s,
		);
		expect(css).toMatch(
			/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*\.pipo-pill-chevron[^}]*transition:\s*none/s,
		);
	});

	test("overlay.css uses standard clip-path and overflow-wrap instead of deprecated declarations", async () => {
		const css = await Bun.file(
			new URL("../../src/entrypoints/overlay.css", import.meta.url),
		).text();

		expect(css).toMatch(/\.pipo-sr-only\s*\{[^}]*clip-path:\s*inset\(50%\)/s);
		expect(css).toMatch(/\.pipo-draft-error-msg\s*\{[^}]*overflow-wrap:\s*anywhere/s);
		expect(css).toMatch(/\.pipo-attention-label\s*\{[^}]*overflow-wrap:\s*anywhere/s);
		expect(css).not.toMatch(/(?<![\w-])clip\s*:/i);
		expect(css).not.toMatch(/word-break\s*:\s*break-word/i);
	});
});

describe("Four-corner docking, collapsible edge tab, and Settings restore", () => {
	test("cycles through all four corners on trusted clicks, rejects untrusted clicks, and invokes onChangeCorner", async () => {
		const { cleanup, getClosedShadowRoot } = setupDomGlobals();
		activeCleanup = cleanup;
		const { ContentOverlayController, OVERLAY_HOST_ID } = await import(
			"../../src/entrypoints/contentOverlay"
		);

		const savedCorners: string[] = [];
		const overlay = new ContentOverlayController({
			onJumpToField: () => {},
			onChangeCorner: (corner) => {
				savedCorners.push(corner);
			},
		});

		await act(async () => {
			overlay.updateFillStatus(2, 5, [makeField("f1")]);
		});

		const shadow = getClosedShadowRoot(document.getElementById(OVERLAY_HOST_ID));
		expect(shadow).not.toBeNull();
		if (!shadow) return;

		const container = shadow.querySelector<HTMLElement>(".pipo-pill-container");
		expect(container?.getAttribute("data-corner")).toBe("bottom-right");

		const cornerBtn = shadow.querySelector<HTMLButtonElement>('[data-testid="pipo-corner-btn"]');
		expect(cornerBtn).not.toBeNull();

		// Untrusted click must be ignored
		await act(async () => {
			cornerBtn?.click();
		});
		expect(overlay.getCorner()).toBe("bottom-right");
		expect(savedCorners).toEqual([]);

		// Trusted clicks cycle bottom-right -> bottom-left -> top-left -> top-right -> bottom-right
		for (const expectedCorner of [
			"bottom-left",
			"top-left",
			"top-right",
			"bottom-right",
		] as const) {
			await act(async () => {
				if (cornerBtn) dispatchTrustedClick(cornerBtn);
			});
			expect(overlay.getCorner()).toBe(expectedCorner);
			expect(
				shadow.querySelector<HTMLElement>(".pipo-pill-container")?.getAttribute("data-corner"),
			).toBe(expectedCorner);
		}
		expect(savedCorners).toEqual(["bottom-left", "top-left", "top-right", "bottom-right"]);

		await act(async () => {
			overlay.unmount();
		});
	});

	test("persists corner selection in localStore and syncs corner changes from chrome.storage.onChanged in initContentScript", async () => {
		const { cleanup, getClosedShadowRoot } = setupDomGlobals(`
			<form>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />
			</form>
		`);
		activeCleanup = cleanup;

		await localStore.setSettings(
			ExtensionSettingsSchema.parse({ showOverlay: true, overlayCorner: "top-right" }),
		);
		const chromeMock = installChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		const { OVERLAY_HOST_ID } = await import("../../src/entrypoints/contentOverlay");

		await act(async () => {
			initContentScript();
			await flushMicrotasks();
		});

		const shadow = getClosedShadowRoot(document.getElementById(OVERLAY_HOST_ID));
		expect(shadow).not.toBeNull();
		if (!shadow) return;

		expect(
			shadow.querySelector<HTMLElement>(".pipo-pill-container")?.getAttribute("data-corner"),
		).toBe("top-right");

		// Clicking corner-cycle button moves top-right -> bottom-right and persists in settings
		const cornerBtn = shadow.querySelector<HTMLButtonElement>('[data-testid="pipo-corner-btn"]');
		expect(cornerBtn).not.toBeNull();
		await act(async () => {
			if (cornerBtn) dispatchTrustedClick(cornerBtn);
			await flushMicrotasks();
		});

		expect(
			shadow.querySelector<HTMLElement>(".pipo-pill-container")?.getAttribute("data-corner"),
		).toBe("bottom-right");
		const persisted = await localStore.getSettings();
		expect(persisted.overlayCorner).toBe("bottom-right");

		// Updating overlayCorner via storage change moves the overlay immediately
		await act(async () => {
			chromeMock.emitStorageChange({
				settings: {
					oldValue: { showOverlay: true, overlayCorner: "bottom-right" },
					newValue: { showOverlay: true, overlayCorner: "top-left" },
				},
			});
			await flushMicrotasks();
		});
		expect(
			shadow.querySelector<HTMLElement>(".pipo-pill-container")?.getAttribute("data-corner"),
		).toBe("top-left");
	});

	test("Hide collapses to edge tab without clearing field highlights and edge tab restores full state on trusted click", async () => {
		const { cleanup, getClosedShadowRoot } = setupDomGlobals(`
			<form>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required data-pipo-highlight="filled" />
				<label for="why">Why us? *</label>
				<textarea id="why" name="why" required data-pipo-highlight="missing"></textarea>
			</form>
		`);
		activeCleanup = cleanup;
		const { ContentOverlayController, OVERLAY_HOST_ID } = await import(
			"../../src/entrypoints/contentOverlay"
		);

		const overlay = new ContentOverlayController({
			onJumpToField: () => {},
			onUndoLastFill: () => "Undid last fill",
		});

		const missingField = makeField("why");
		await act(async () => {
			overlay.setCanUndo(true);
			overlay.updateFillStatus(1, 2, [missingField]);
		});

		const shadow = getClosedShadowRoot(document.getElementById(OVERLAY_HOST_ID));
		expect(shadow).not.toBeNull();
		if (!shadow) return;

		const hideBtn = Array.from(
			shadow.querySelectorAll<HTMLButtonElement>(".pipo-pill-inline-actions button.pipo-pill-link"),
		).find((btn) => btn.textContent?.trim() === "Hide");
		expect(hideBtn).toBeDefined();

		// Untrusted click on Hide is ignored
		await act(async () => {
			hideBtn?.click();
		});
		expect(overlay.isCollapsed()).toBe(false);

		// Trusted click on Hide collapses to edge tab and preserves page highlights
		await act(async () => {
			if (hideBtn) dispatchTrustedClick(hideBtn);
		});
		expect(overlay.isCollapsed()).toBe(true);
		expect(overlay.isDismissed()).toBe(false);
		expect(document.getElementById("first_name")?.getAttribute("data-pipo-highlight")).toBe(
			"filled",
		);
		expect(document.getElementById("why")?.getAttribute("data-pipo-highlight")).toBe("missing");

		const edgeTab = shadow.querySelector<HTMLButtonElement>('[data-testid="pipo-edge-tab"]');
		expect(edgeTab).not.toBeNull();
		expect(edgeTab?.getAttribute("aria-label")).toContain("Restore PipoApply assistant");

		// Untrusted click on edge tab is ignored
		await act(async () => {
			edgeTab?.click();
		});
		expect(overlay.isCollapsed()).toBe(true);

		// Trusted click on edge tab restores full pill with counts, attention items, and undo intact
		await act(async () => {
			if (edgeTab) dispatchTrustedClick(edgeTab);
		});
		expect(overlay.isCollapsed()).toBe(false);
		expect(overlay.getState().filledCount).toBe(1);
		expect(overlay.getState().totalCount).toBe(2);
		expect(overlay.getState().attentionCount).toBe(1);
		expect(overlay.getState().canUndo).toBe(true);
		expect(shadow.querySelector(".pipo-pill-label")?.textContent).toBe(
			"PipoApply: 1/2 filled (1 needs attention)",
		);

		// Expanding restored pill still shows Undo Last Fill
		const statusBtn = shadow.querySelector<HTMLButtonElement>(".pipo-pill-status");
		await act(async () => {
			if (statusBtn) dispatchTrustedClick(statusBtn);
		});
		const undoBtn = Array.from(shadow.querySelectorAll<HTMLButtonElement>("button")).find(
			(btn) => btn.textContent?.trim() === "Undo Last Fill",
		);
		expect(undoBtn).toBeDefined();

		await act(async () => {
			overlay.unmount();
		});
	});

	test("toggling showOverlay off and on in Settings restores a collapsed/hidden overlay without reload", async () => {
		const { cleanup, getClosedShadowRoot } = setupDomGlobals(`
			<form>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />
			</form>
		`);
		activeCleanup = cleanup;

		await localStore.setSettings(ExtensionSettingsSchema.parse({ showOverlay: true }));
		const chromeMock = installChromeMock();
		const { initContentScript } = await import("../../src/entrypoints/content");
		const { OVERLAY_HOST_ID } = await import("../../src/entrypoints/contentOverlay");

		await act(async () => {
			initContentScript();
			await flushMicrotasks();
		});

		const shadow = getClosedShadowRoot(document.getElementById(OVERLAY_HOST_ID));
		expect(shadow).not.toBeNull();
		if (!shadow) return;

		// Collapse to edge tab
		const hideBtn = Array.from(shadow.querySelectorAll<HTMLButtonElement>("button")).find(
			(btn) => btn.textContent?.trim() === "Hide",
		);
		await act(async () => {
			if (hideBtn) dispatchTrustedClick(hideBtn);
			await flushMicrotasks();
		});
		expect(shadow.querySelector('[data-testid="pipo-edge-tab"]')).not.toBeNull();

		// Toggle showOverlay off then back on via storage change -> restores full pill immediately
		await act(async () => {
			chromeMock.emitStorageChange({
				settings: {
					oldValue: { showOverlay: true },
					newValue: { showOverlay: false },
				},
			});
			await flushMicrotasks();
		});
		expect(shadow.querySelector(".pipo-pill-container")).toBeNull();

		await act(async () => {
			chromeMock.emitStorageChange({
				settings: {
					oldValue: { showOverlay: false },
					newValue: { showOverlay: true },
				},
			});
			await flushMicrotasks();
		});
		expect(shadow.querySelector(".pipo-pill")).not.toBeNull();
		expect(shadow.querySelector('[data-testid="pipo-edge-tab"]')).toBeNull();
	});

	test("setFilling(true) expands a collapsed overlay to show live progress and Cancel while respecting mid-fill Hide", async () => {
		const { cleanup, getClosedShadowRoot } = setupDomGlobals(`
			<form>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />
			</form>
		`);
		activeCleanup = cleanup;
		const { ContentOverlayController, OVERLAY_HOST_ID } = await import(
			"../../src/entrypoints/contentOverlay"
		);

		let cancelClicks = 0;
		const overlay = new ContentOverlayController({
			onJumpToField: () => {},
			onCancelFill: () => {
				cancelClicks += 1;
			},
		});

		await act(async () => {
			overlay.updateFillStatus(0, 3, [makeField("first_name")]);
			overlay.collapse();
		});

		const shadow = getClosedShadowRoot(document.getElementById(OVERLAY_HOST_ID));
		expect(shadow).not.toBeNull();
		if (!shadow) return;

		expect(overlay.isCollapsed()).toBe(true);
		expect(shadow.querySelector('[data-testid="pipo-edge-tab"]')).not.toBeNull();
		expect(shadow.querySelector(".pipo-pill")).toBeNull();

		// Starting a fill expands the collapsed overlay and renders live progress
		await act(async () => {
			overlay.setFilling(true, 3);
		});
		expect(overlay.isCollapsed()).toBe(false);
		expect(overlay.getState().visible).toBe(true);
		expect(shadow.querySelector('[data-testid="pipo-edge-tab"]')).toBeNull();
		expect(shadow.querySelector(".pipo-pill-label")?.textContent).toBe("Filling 0/3...");

		await act(async () => {
			overlay.setFillProgress(1, 3, "First Name");
		});
		expect(shadow.querySelector(".pipo-pill-label")?.textContent).toBe("Filling 1/3 · First Name");

		// Expanding the pill tray exposes the Cancel button
		const statusBtn = shadow.querySelector<HTMLButtonElement>(".pipo-pill-status");
		expect(statusBtn).not.toBeNull();
		await act(async () => {
			if (statusBtn) dispatchTrustedClick(statusBtn);
		});
		const cancelBtn = Array.from(shadow.querySelectorAll<HTMLButtonElement>("button")).find(
			(btn) => btn.textContent?.trim() === "Cancel",
		);
		expect(cancelBtn).toBeDefined();
		await act(async () => {
			if (cancelBtn) dispatchTrustedClick(cancelBtn);
		});
		expect(cancelClicks).toBe(1);

		// Clicking Hide mid-fill keeps the overlay collapsed across subsequent progress updates and fill completion
		const hideBtn = Array.from(
			shadow.querySelectorAll<HTMLButtonElement>(".pipo-pill-inline-actions button.pipo-pill-link"),
		).find((btn) => btn.textContent?.trim() === "Hide");
		expect(hideBtn).toBeDefined();
		await act(async () => {
			if (hideBtn) dispatchTrustedClick(hideBtn);
		});
		expect(overlay.isCollapsed()).toBe(true);
		expect(shadow.querySelector('[data-testid="pipo-edge-tab"]')).not.toBeNull();

		await act(async () => {
			overlay.setFillProgress(2, 3, "Email");
		});
		expect(overlay.isCollapsed()).toBe(true);
		expect(shadow.querySelector('[data-testid="pipo-edge-tab"]')).not.toBeNull();

		await act(async () => {
			overlay.setFilling(false);
		});
		expect(overlay.isCollapsed()).toBe(true);
		expect(shadow.querySelector('[data-testid="pipo-edge-tab"]')).not.toBeNull();

		await act(async () => {
			overlay.unmount();
		});
	});

	test("setStatusNotice expands a collapsed overlay before auto-clear, while null/empty notices, passive scans, and Hide preserve collapsed", async () => {
		const { cleanup, getClosedShadowRoot } = setupDomGlobals(`
			<form>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />
			</form>
		`);
		activeCleanup = cleanup;
		const { ContentOverlayController, OVERLAY_HOST_ID } = await import(
			"../../src/entrypoints/contentOverlay"
		);

		const overlay = new ContentOverlayController({
			onJumpToField: () => {},
		});

		await act(async () => {
			overlay.updateFillStatus(0, 1, [makeField("first_name")]);
			overlay.collapse();
		});

		const shadow = getClosedShadowRoot(document.getElementById(OVERLAY_HOST_ID));
		expect(shadow).not.toBeNull();
		if (!shadow) return;

		expect(overlay.isCollapsed()).toBe(true);

		// Null notice, empty notice, and passive updateFillStatus preserve collapsed: true
		await act(async () => {
			overlay.setStatusNotice(null);
			overlay.setStatusNotice("");
			overlay.updateFillStatus(0, 1, [makeField("first_name")]);
		});
		expect(overlay.isCollapsed()).toBe(true);
		expect(shadow.querySelector('[data-testid="pipo-edge-tab"]')).not.toBeNull();

		// Non-empty status notice expands the pill and shows the notice before auto-clear
		await act(async () => {
			overlay.setStatusNotice("Complete your profile before autofilling.", 40);
		});
		expect(overlay.isCollapsed()).toBe(false);
		expect(overlay.getState().visible).toBe(true);
		expect(shadow.querySelector('[data-testid="pipo-edge-tab"]')).toBeNull();
		expect(shadow.querySelector(".pipo-pill-label")?.textContent).toBe(
			"PipoApply: Complete your profile before autofilling.",
		);

		// Wait for auto-clear timer to fire -> notice clears and pill stays expanded
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 60));
		});
		expect(overlay.getState().statusNotice).toBeNull();
		expect(overlay.isCollapsed()).toBe(false);

		// If user hides while a notice is displayed, expiry timer preserves collapsed: true
		await act(async () => {
			overlay.setStatusNotice("No autofill categories enabled.", 40);
		});
		expect(overlay.isCollapsed()).toBe(false);

		const hideBtn = Array.from(
			shadow.querySelectorAll<HTMLButtonElement>(".pipo-pill-inline-actions button.pipo-pill-link"),
		).find((btn) => btn.textContent?.trim() === "Hide");
		expect(hideBtn).toBeDefined();
		await act(async () => {
			if (hideBtn) dispatchTrustedClick(hideBtn);
		});
		expect(overlay.isCollapsed()).toBe(true);

		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 60));
		});
		expect(overlay.getState().statusNotice).toBeNull();
		expect(overlay.isCollapsed()).toBe(true);
		expect(shadow.querySelector('[data-testid="pipo-edge-tab"]')).not.toBeNull();

		await act(async () => {
			overlay.unmount();
		});
	});

	test("setEnabled(false) keeps the overlay hidden when setFilling or setStatusNotice is called while collapsed", async () => {
		const { cleanup } = setupDomGlobals(`
			<form>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />
			</form>
		`);
		activeCleanup = cleanup;
		const { ContentOverlayController, OVERLAY_HOST_ID } = await import(
			"../../src/entrypoints/contentOverlay"
		);

		const overlay = new ContentOverlayController({
			onJumpToField: () => {},
		});

		await act(async () => {
			overlay.setEnabled(false);
			overlay.collapse();
			overlay.setFilling(true, 2);
			overlay.setStatusNotice("Profile incomplete", 50);
		});

		expect(overlay.isEnabled()).toBe(false);
		expect(overlay.getState().visible).toBe(false);
		expect(overlay.isCollapsed()).toBe(true);
		expect(document.getElementById(OVERLAY_HOST_ID)).toBeNull();

		await act(async () => {
			overlay.unmount();
		});
	});

	test("overlay.css defines four-corner positioning, top-corner downward tray expansion, left/right alignment, and narrow edge tab", async () => {
		const css = await Bun.file(
			new URL("../../src/entrypoints/overlay.css", import.meta.url),
		).text();

		expect(css).toMatch(
			/\.pipo-pill-container\[data-corner="bottom-right"\]\s*\{[^}]*flex-direction:\s*column-reverse;[^}]*align-items:\s*flex-end;/s,
		);
		expect(css).toMatch(
			/\.pipo-pill-container\[data-corner="bottom-left"\]\s*\{[^}]*flex-direction:\s*column-reverse;[^}]*align-items:\s*flex-start;/s,
		);
		expect(css).toMatch(
			/\.pipo-pill-container\[data-corner="top-left"\]\s*\{[^}]*flex-direction:\s*column;[^}]*align-items:\s*flex-start;/s,
		);
		expect(css).toMatch(
			/\.pipo-pill-container\[data-corner="top-right"\]\s*\{[^}]*flex-direction:\s*column;[^}]*align-items:\s*flex-end;/s,
		);
		expect(css).toMatch(
			/\.pipo-pill-container\[data-corner="bottom-left"\]\s+\.pipo-pill-actions,\s*\.pipo-pill-container\[data-corner="top-left"\]\s+\.pipo-pill-actions\s*\{[^}]*justify-content:\s*flex-start;/s,
		);
		expect(css).toMatch(/\.pipo-edge-tab\s*\{[^}]*width:\s*28px;/s);
		expect(css).toMatch(/\.pipo-edge-tab:focus-visible/s);
	});
});

describe("Keyboard accessibility: Ask Pipo focus preservation, DOM order, Escape dismissal, and conditional aria-controls", () => {
	test("preserves focusedTextField across non-form links and overlay host focus, drafts into textarea and restores focus, and clears on non-text host controls or disconnect", async () => {
		const { win, cleanup, getClosedShadowRoot } = setupDomGlobals(`
			<form>
				<label for="why_acme">Why do you want to work at Acme? *</label>
				<textarea id="why_acme" name="why_acme" required></textarea>
				<a id="privacy_link" href="#privacy">Privacy Policy</a>
				<label for="agree_terms"><input id="agree_terms" name="agree_terms" type="checkbox" /> I agree</label>
				<button id="submit_app" type="submit">Submit Application</button>
			</form>
		`);
		activeCleanup = cleanup;

		await localStore.setSettings(
			ExtensionSettingsSchema.parse({
				showOverlay: true,
				aiProvider: "gemini",
				apiKeys: { gemini: "AIza-test-key" },
			}),
		);
		const chromeMock = installChromeMock();
		const origSendMessage = chrome.runtime.sendMessage;
		chrome.runtime.sendMessage = (async (msg: unknown) => {
			chromeMock.sentMessages.push(msg);
			if (
				typeof msg === "object" &&
				msg !== null &&
				(msg as { type?: string }).type === "ASK_AI_DRAFT"
			) {
				return {
					ok: true,
					fieldId: "why_acme",
					text: "I admire Acme's engineering culture and mission.",
				};
			}
			return { ok: true };
		}) as typeof chrome.runtime.sendMessage;

		const dispatchTrustedFocusin = (el: EventTarget) => {
			const evt = new win.FocusEvent("focusin", { bubbles: true }) as unknown as Event;
			Object.defineProperty(evt, "isTrusted", { value: true });
			el.dispatchEvent(evt);
		};

		try {
			const { initContentScript } = await import("../../src/entrypoints/content");
			const { OVERLAY_HOST_ID } = await import("../../src/entrypoints/contentOverlay");

			await act(async () => {
				initContentScript();
				await flushMicrotasks();
			});

			const host = document.getElementById(OVERLAY_HOST_ID);
			expect(host).not.toBeNull();
			const shadow = getClosedShadowRoot(host);
			expect(shadow).not.toBeNull();

			const textarea = document.getElementById("why_acme") as HTMLTextAreaElement;
			const privacyLink = document.getElementById("privacy_link") as HTMLAnchorElement;
			const checkbox = document.getElementById("agree_terms") as HTMLInputElement;
			const submitBtn = document.getElementById("submit_app") as HTMLButtonElement;

			// 1. Focus host textarea -> Ask Pipo mounts and toggle wires aria-controls
			await act(async () => {
				textarea.focus();
				dispatchTrustedFocusin(textarea);
			});
			const statusBtn = shadow?.querySelector<HTMLButtonElement>(".pipo-pill-status");
			expect(statusBtn?.getAttribute("aria-expanded")).toBe("false");
			expect(statusBtn?.getAttribute("aria-controls")).toBe("pipo-pill-actions");
			expect(shadow?.querySelector("#pipo-pill-actions")).not.toBeNull();

			// 2. Tab across intermediate non-form link -> Ask Pipo stays mounted
			await act(async () => {
				privacyLink.focus();
				dispatchTrustedFocusin(privacyLink);
			});
			expect(shadow?.querySelector("#pipo-pill-actions")).not.toBeNull();

			// 3. Tab into overlay host -> Ask Pipo stays mounted and focusable
			await act(async () => {
				if (host) dispatchTrustedFocusin(host);
			});
			const askBtn = Array.from(shadow?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
				(b) => b.textContent?.includes("Ask Pipo"),
			);
			expect(askBtn).toBeDefined();
			await act(async () => {
				askBtn?.focus();
			});
			expect(shadow?.activeElement).toBe(askBtn);

			// 4. Activate Ask Pipo via keyboard/click -> drafts into textarea and restores focus to textarea
			await act(async () => {
				if (askBtn) dispatchTrustedClick(askBtn);
				await flushMicrotasks();
			});
			expect(textarea.value).toBe("I admire Acme's engineering culture and mission.");
			expect(document.activeElement).toBe(textarea);

			// 5. Moving focus to a checkbox clears focusedTextField and unmounts Ask Pipo
			await act(async () => {
				checkbox.focus();
				dispatchTrustedFocusin(checkbox);
			});
			expect(shadow?.querySelector("#pipo-pill-actions")).toBeNull();
			expect(statusBtn?.getAttribute("aria-controls")).toBeNull();

			// 6. Focus textarea again, then move focus to submit button -> clears focusedTextField
			await act(async () => {
				textarea.focus();
				dispatchTrustedFocusin(textarea);
			});
			expect(shadow?.querySelector("#pipo-pill-actions")).not.toBeNull();

			await act(async () => {
				submitBtn.focus();
				dispatchTrustedFocusin(submitBtn);
			});
			expect(shadow?.querySelector("#pipo-pill-actions")).toBeNull();

			// 7. Focus textarea again, remove it from DOM, then focus overlay -> clears stale tracked field
			await act(async () => {
				textarea.focus();
				dispatchTrustedFocusin(textarea);
			});
			expect(shadow?.querySelector("#pipo-pill-actions")).not.toBeNull();

			textarea.remove();
			await act(async () => {
				if (host) dispatchTrustedFocusin(host);
			});
			expect(shadow?.querySelector("#pipo-pill-actions")).toBeNull();
		} finally {
			chrome.runtime.sendMessage = origSendMessage;
		}
	});

	test("renders .pipo-pill before #pipo-pill-actions, .pipo-draft-error, and .pipo-save-toast in DOM order, keeps focus on toggle when expanding with active attention field, and collapses on Escape", async () => {
		const { win, cleanup, getClosedShadowRoot } = setupDomGlobals(`
			<form>
				<label for="essay">Essay</label>
				<textarea id="essay"></textarea>
			</form>
		`);
		activeCleanup = cleanup;
		const { ContentOverlayController, OVERLAY_HOST_ID } = await import(
			"../../src/entrypoints/contentOverlay"
		);

		let jumpCount = 0;
		const overlay = new ContentOverlayController({
			onJumpToField: () => {
				jumpCount += 1;
				document.getElementById("essay")?.focus();
			},
			onAskAiDraft: async () => ({
				ok: false,
				error: "Missing API key",
				code: "MISSING_API_KEY",
			}),
			onOpenAiSettings: () => {},
			onFillPage: () => {},
		});

		const attentionField = DetectedFieldSchema.parse({
			fieldId: "f-essay",
			label: "Essay",
			kind: "textarea",
			required: true,
			filled: false,
			selector: "#essay",
		});

		try {
			await act(async () => {
				overlay.setAiConfigured(true);
				overlay.updateFillStatus(0, 1, [attentionField], [attentionField]);
				overlay.showSaveToast("Saved answer", { onUndo: () => {} });
			});

			const shadow = getClosedShadowRoot(document.getElementById(OVERLAY_HOST_ID));
			expect(shadow).not.toBeNull();
			if (!shadow) return;

			const statusBtn = shadow.querySelector<HTMLButtonElement>(".pipo-pill-status");
			expect(statusBtn).not.toBeNull();
			expect(statusBtn?.getAttribute("aria-expanded")).toBe("false");
			expect(statusBtn?.getAttribute("aria-controls")).toBeNull();

			// Focus toggle button and expand -> focus stays on toggle button and onJumpToField is NOT called
			await act(async () => {
				statusBtn?.focus();
				if (statusBtn) dispatchTrustedClick(statusBtn);
			});
			expect(jumpCount).toBe(0);
			expect(statusBtn?.getAttribute("aria-expanded")).toBe("true");
			expect(statusBtn?.getAttribute("aria-controls")).toBe("pipo-pill-actions");
			expect(shadow.activeElement).toBe(statusBtn);

			// Enable Ask Pipo and trigger draft error to verify full DOM order
			await act(async () => {
				overlay.setFocusedTextField(attentionField);
			});
			const askBtn = Array.from(shadow.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
				b.textContent?.includes("Ask Pipo"),
			);
			expect(askBtn).toBeDefined();
			await act(async () => {
				if (askBtn) dispatchTrustedClick(askBtn);
				await flushMicrotasks();
			});

			const pillEl = shadow.querySelector(".pipo-pill");
			const actionsEl = shadow.querySelector("#pipo-pill-actions");
			const errorEl = shadow.querySelector(".pipo-draft-error");
			const toastEl = shadow.querySelector(".pipo-save-toast");
			expect(pillEl).not.toBeNull();
			expect(actionsEl).not.toBeNull();
			expect(errorEl).not.toBeNull();
			expect(toastEl).not.toBeNull();

			// Verify sequential DOM order: .pipo-pill -> #pipo-pill-actions -> .pipo-draft-error -> .pipo-save-toast
			expect(
				Boolean(
					pillEl &&
						actionsEl &&
						(pillEl.compareDocumentPosition(actionsEl) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
				),
			).toBe(true);
			expect(
				Boolean(
					actionsEl &&
						errorEl &&
						(actionsEl.compareDocumentPosition(errorEl) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
				),
			).toBe(true);
			expect(
				Boolean(
					errorEl &&
						toastEl &&
						(errorEl.compareDocumentPosition(toastEl) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
				),
			).toBe(true);

			// First Escape dismisses draftError, second Escape collapses #pipo-pill-actions and focuses .pipo-pill-status
			await act(async () => {
				overlay.setFocusedTextField(null);
			});
			await act(async () => {
				statusBtn?.focus();
				statusBtn?.dispatchEvent(
					new win.KeyboardEvent("keydown", {
						key: "Escape",
						bubbles: true,
						cancelable: true,
					}) as unknown as Event,
				);
			});
			expect(shadow.querySelector(".pipo-draft-error")).toBeNull();
			expect(statusBtn?.getAttribute("aria-expanded")).toBe("true");

			await act(async () => {
				statusBtn?.dispatchEvent(
					new win.KeyboardEvent("keydown", {
						key: "Escape",
						bubbles: true,
						cancelable: true,
					}) as unknown as Event,
				);
			});
			expect(statusBtn?.getAttribute("aria-expanded")).toBe("false");
			expect(statusBtn?.getAttribute("aria-controls")).toBeNull();
			expect(shadow.querySelector("#pipo-pill-actions")).toBeNull();
			expect(shadow.activeElement).toBe(statusBtn);
		} finally {
			await act(async () => {
				overlay.unmount();
			});
		}
	});
});

describe("overlay Ask Pipo truncation feedback and metadata propagation", () => {
	test("ContentOverlayController displays Drafted (trimmed) and announces maxLength when onAskAiDraft returns truncated: true", async () => {
		const { cleanup, getClosedShadowRoot } = setupDomGlobals();
		activeCleanup = cleanup;
		const { ContentOverlayController, OVERLAY_HOST_ID } = await import(
			"../../src/entrypoints/contentOverlay"
		);

		const focusedField = DetectedFieldSchema.parse({
			fieldId: "summary_q",
			label: "Short Bio",
			kind: "textarea",
			required: false,
			filled: false,
			maxLength: 120,
			selector: "#summary_q",
		});

		const overlay = new ContentOverlayController({
			onJumpToField: () => {},
			onAskAiDraft: async () => ({
				ok: true,
				truncated: true,
				originalLength: 185,
				maxLength: 120,
			}),
		});

		await act(async () => {
			overlay.setAiConfigured(true);
			overlay.updateFillStatus(0, 1, []);
			overlay.setFocusedTextField(focusedField);
		});

		const shadow = getClosedShadowRoot(document.getElementById(OVERLAY_HOST_ID));
		expect(shadow).not.toBeNull();
		if (!shadow) return;

		const askBtn = Array.from(shadow.querySelectorAll<HTMLButtonElement>("button")).find((btn) =>
			btn.textContent?.includes("Ask Pipo"),
		);
		expect(askBtn).toBeDefined();

		await act(async () => {
			if (askBtn) dispatchTrustedClick(askBtn);
			await flushMicrotasks();
		});

		expect(askBtn?.textContent).toBe("Drafted (trimmed)");
		const draftStatus = shadow.querySelector('[data-testid="pipo-draft-status"]');
		expect(draftStatus?.textContent).toBe("Drafted and trimmed to 120 characters.");

		await act(async () => {
			overlay.unmount();
		});
	});

	test("initContentScript onAskAiDraft propagates ASK_AI_DRAFT truncated: true into attentionReason, truncatedCount, and overlay feedback", async () => {
		const { win, cleanup, getClosedShadowRoot } = setupDomGlobals(`
			<form>
				<label for="short_bio">Short Bio</label>
				<textarea id="short_bio" name="short_bio" maxlength="30"></textarea>
			</form>
		`);
		activeCleanup = cleanup;

		await localStore.setSettings(
			ExtensionSettingsSchema.parse({
				showOverlay: true,
				aiProvider: "gemini",
				apiKeys: { gemini: "sk-test-123" },
			}),
		);

		const sentMessages: unknown[] = [];
		const messageListeners: RuntimeMessageListener[] = [];
		const draftedTruncated = "A concise bio trimmed to 30 ch";
		(globalThis as { chrome?: unknown }).chrome = {
			runtime: {
				id: "test-extension-id",
				sendMessage: async (msg: unknown) => {
					sentMessages.push(msg);
					if (
						typeof msg === "object" &&
						msg !== null &&
						(msg as { type?: string }).type === "ASK_AI_DRAFT"
					) {
						return {
							ok: true,
							text: draftedTruncated,
							truncated: true,
							originalLength: 90,
							maxLength: 30,
						};
					}
					return { ok: true };
				},
				onMessage: {
					addListener: (listener: RuntimeMessageListener) => {
						messageListeners.push(listener);
					},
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
				onChanged: {
					addListener: () => {},
					removeListener: () => {},
				},
			},
		};

		const { initContentScript } = await import("../../src/entrypoints/content");
		const { OVERLAY_HOST_ID } = await import("../../src/entrypoints/contentOverlay");
		const { formatAttentionReason, getAttentionSummary } = await import("../../src/core/engine");

		await act(async () => {
			initContentScript();
			await flushMicrotasks(8);
		});

		const textarea = win.document.getElementById("short_bio") as unknown as HTMLTextAreaElement;
		await act(async () => {
			const focusEvent = new Event("focusin", { bubbles: true });
			Object.defineProperty(focusEvent, "isTrusted", { value: true });
			textarea.dispatchEvent(focusEvent);
			await flushMicrotasks();
		});

		const shadow = getClosedShadowRoot(document.getElementById(OVERLAY_HOST_ID));
		expect(shadow).not.toBeNull();
		if (!shadow) return;

		const askBtn = Array.from(shadow.querySelectorAll<HTMLButtonElement>("button")).find((btn) =>
			btn.textContent?.includes("Ask Pipo"),
		);
		expect(askBtn).toBeDefined();

		await act(async () => {
			if (askBtn) dispatchTrustedClick(askBtn);
			await flushMicrotasks(8);
		});

		expect(textarea.value).toBe(draftedTruncated);
		expect(askBtn?.textContent).toBe("Drafted (trimmed)");
		expect(shadow.querySelector('[data-testid="pipo-draft-status"]')?.textContent).toBe(
			"Drafted and trimmed to 30 characters.",
		);

		const scanMessages = sentMessages.filter(
			(
				m,
			): m is {
				type: "SCAN_RESULT";
				summary: { fields: Array<ReturnType<typeof DetectedFieldSchema.parse>> };
			} => typeof m === "object" && m !== null && (m as { type?: string }).type === "SCAN_RESULT",
		);
		const latestScan = scanMessages[scanMessages.length - 1];
		const bioField = latestScan?.summary.fields.find((f) => f.id === "short_bio");
		expect(bioField?.attentionReason).toBe("truncated");
		expect(bioField ? formatAttentionReason(bioField) : "").toBe("Truncated to max length");
		expect(getAttentionSummary(latestScan?.summary.fields ?? []).truncatedCount).toBe(1);
	});
});

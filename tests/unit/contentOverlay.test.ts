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

		// Clicking Dismiss with a trusted user click keeps the pill hidden across subsequent scans while SCAN_RESULT still fires
		const dismissButton = Array.from(
			shadow?.querySelectorAll<HTMLButtonElement>("button") ?? [],
		).find((btn) => btn.textContent?.trim() === "Dismiss");
		expect(dismissButton).toBeDefined();

		await act(async () => {
			if (dismissButton) dispatchTrustedClick(dismissButton);
			await flushMicrotasks();
		});
		expect(shadow?.querySelector(".pipo-pill-container")).toBeNull();

		const prevCount = chromeMock.sentMessages.length;
		await act(async () => {
			await chromeMock.dispatchMessage({
				type: "FILL_SINGLE_FIELD",
				selector: "#first_name",
				value: "Grace",
			});
			await flushMicrotasks();
		});

		expect(shadow?.querySelector(".pipo-pill-container")).toBeNull();
		const newScanMessages = chromeMock.sentMessages
			.slice(prevCount)
			.filter(
				(msg) =>
					typeof msg === "object" &&
					msg !== null &&
					(msg as { type?: string }).type === "SCAN_RESULT",
			);
		expect(newScanMessages.length).toBeGreaterThanOrEqual(1);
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

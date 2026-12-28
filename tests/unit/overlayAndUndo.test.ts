import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Window } from "happy-dom";
import { act } from "react";
import {
	FIELD_HIGHLIGHT_ATTR,
	FIELD_HIGHLIGHT_STYLE_ID,
	clearFieldHighlightForElement,
	clearFieldHighlights,
	fillCheckboxControl,
	fillForm,
	parseExplicitBoolean,
	sanitizeNumericValue,
	selectBestOption,
	selectRadioOption,
	undoFillRun,
} from "../../src/core/engine";
import {
	type CandidateProfile,
	CandidateProfileSchema,
	DetectedFieldSchema,
	ExtensionSettingsSchema,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";

function makeProfile(): CandidateProfile {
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
		applicationDefaults: {
			referralSource: "LinkedIn",
		},
	});
}

function createFormDoc(html: string, url = "https://boards.greenhouse.io/acme/jobs/42") {
	const win = new Window({ url });
	win.document.write(`<html><body>${html}</body></html>`);
	win.document.close();
	return { window: win, document: win.document as unknown as Document };
}

describe("field highlights and end-of-fill scroll", () => {
	test("applies green highlights to filled fields, amber to missing required fields, and scrolls once to first missing required field", async () => {
		const { document } = createFormDoc(`
			<form>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />

				<label for="email">Email *</label>
				<input id="email" name="email" type="email" required />

				<label for="portfolio_essay">Why do you want to join? *</label>
				<textarea id="portfolio_essay" name="portfolio_essay" required></textarea>

				<label for="extra_question">Favorite project? *</label>
				<textarea id="extra_question" name="extra_question" required></textarea>
			</form>
		`);

		const scrolledIds: string[] = [];
		const focusedIds: string[] = [];
		for (const el of Array.from(document.querySelectorAll<HTMLElement>("input, textarea"))) {
			el.scrollIntoView = () => {
				scrolledIds.push(el.id);
			};
			el.focus = () => {
				focusedIds.push(el.id);
			};
		}

		const result = await fillForm(document, "https://boards.greenhouse.io/acme/jobs/42", {
			profile: makeProfile(),
			delayRangeMs: [0, 0],
		});

		expect(result.filledCount).toBe(2);
		expect(result.missingFields.length).toBe(2);

		// Green highlight on filled fields, amber on missing required fields
		expect(document.getElementById("first_name")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe(
			"filled",
		);
		expect(document.getElementById("email")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("filled");
		expect(document.getElementById("portfolio_essay")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe(
			"missing",
		);
		expect(document.getElementById("extra_question")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe(
			"missing",
		);
		expect(document.getElementById(FIELD_HIGHLIGHT_STYLE_ID)).not.toBeNull();

		// Scrolled ONCE at end of fill to the first missing required field without stealing focus
		expect(scrolledIds).toEqual(["portfolio_essay"]);
		expect(focusedIds).toEqual([]);

		// Clearing single field highlight on user edit only clears that field
		clearFieldHighlightForElement(document.getElementById("first_name"));
		expect(document.getElementById("first_name")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();
		expect(document.getElementById("email")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("filled");

		// Clearing all highlights removes attributes and injected stylesheet
		clearFieldHighlights(document);
		expect(document.querySelectorAll(`[${FIELD_HIGHLIGHT_ATTR}]`).length).toBe(0);
		expect(document.getElementById(FIELD_HIGHLIGHT_STYLE_ID)).toBeNull();
	});

	test("does not scroll when cancelled mid-fill", async () => {
		const { document } = createFormDoc(`
			<form>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />
				<label for="why">Why us? *</label>
				<textarea id="why" name="why" required></textarea>
			</form>
		`);

		let scrolled = 0;
		for (const el of Array.from(document.querySelectorAll<HTMLElement>("input, textarea"))) {
			el.scrollIntoView = () => {
				scrolled += 1;
			};
		}

		const controller = new AbortController();
		controller.abort();
		const result = await fillForm(document, "https://boards.greenhouse.io/acme/jobs/42", {
			profile: makeProfile(),
			delayRangeMs: [0, 0],
			signal: controller.signal,
		});

		expect(result.cancelled).toBe(true);
		expect(scrolled).toBe(0);
	});
});

describe("transient fill undo snapshots", () => {
	test("restores text, textarea, select, checkbox, and radio controls and reports non-undoable file inputs honestly", async () => {
		const { document } = createFormDoc(`
			<form>
				<label for="first_name">First Name</label>
				<input id="first_name" name="first_name" type="text" value="OldName" />

				<label for="referral">How did you hear about us?</label>
				<select id="referral" name="referral">
					<option value="">Select...</option>
					<option value="linkedin">LinkedIn</option>
					<option value="friend" selected>Friend</option>
				</select>

				<label for="bio">Cover Note</label>
				<textarea id="bio" name="bio">Initial draft</textarea>

				<label for="auth_us">Authorized to work in the US</label>
				<input id="auth_us" name="auth_us" type="checkbox" />

				<fieldset>
					<legend>Will you require visa sponsorship?</legend>
					<label><input id="spon_yes" type="radio" name="sponsorship" value="Yes" /> Yes</label>
					<label><input id="spon_no" type="radio" name="sponsorship" value="No" /> No</label>
				</fieldset>

				<label for="resume">Resume</label>
				<input id="resume" name="resume" type="file" />
			</form>
		`);

		const referralSelect = document.getElementById("referral") as HTMLSelectElement;
		referralSelect.value = "friend";
		expect(referralSelect.value).toBe("friend");

		const result = await fillForm(document, "https://boards.greenhouse.io/acme/jobs/42", {
			profile: makeProfile(),
			dictionary: [
				{
					id: "d-note",
					normalizedLabel: "cover note",
					keywords: ["cover", "note"],
					answerValue: "Auto-filled cover note",
					fieldType: "textarea",
					createdAt: "2026-12-15T00:00:00Z",
					usageCount: 1,
				},
			],
			resumeFile: {
				fileName: "ada-resume.pdf",
				mimeType: "application/pdf",
				base64Chunks: [btoa("%PDF-1.4 test")],
			},
			overwriteExisting: true,
			delayRangeMs: [0, 0],
		});

		expect((document.getElementById("first_name") as HTMLInputElement).value).toBe("Ada");
		expect((document.getElementById("referral") as HTMLSelectElement).value).toBe("linkedin");
		expect((document.getElementById("bio") as HTMLTextAreaElement).value).toBe(
			"Auto-filled cover note",
		);
		expect((document.getElementById("auth_us") as HTMLInputElement).checked).toBe(true);
		expect((document.getElementById("spon_no") as HTMLInputElement).checked).toBe(true);
		expect(result.undoSnapshots.length).toBeGreaterThanOrEqual(5);

		const undo = undoFillRun(document, result.undoSnapshots);

		expect((document.getElementById("first_name") as HTMLInputElement).value).toBe("OldName");
		expect((document.getElementById("referral") as HTMLSelectElement).value).toBe("friend");
		expect((document.getElementById("bio") as HTMLTextAreaElement).value).toBe("Initial draft");
		expect((document.getElementById("auth_us") as HTMLInputElement).checked).toBe(false);
		expect((document.getElementById("spon_yes") as HTMLInputElement).checked).toBe(false);
		expect((document.getElementById("spon_no") as HTMLInputElement).checked).toBe(false);

		expect(undo.restoredCount).toBe(5);
		expect(undo.restoredSelectors).toContain("#first_name");
		expect(undo.restoredSelectors).not.toContain("#resume");
		// File input cannot safely revert to a prior native value and is reported as skipped
		if (result.undoSnapshots.some((s) => s.kind === "file")) {
			expect(undo.skippedCount).toBe(1);
			expect(undo.skippedLabels.length).toBe(1);
		}
	});

	test("partial undo in initContentScript retains needsReview metadata for skipped non-undoable controls", async () => {
		const { win, getClosedShadowRoot, cleanup } = setupOverlaySecurityDom(`
			<form class="ashby-application-form-container">
				<div class="ashby-application-form-field-entry">
					<label for="first_name">First Name</label>
					<input id="first_name" name="first_name" type="text" />
				</div>
				<div class="ashby-application-form-field-entry">
					<label for="custom_combo">Preferred Work Style</label>
					<input id="custom_combo" role="combobox" aria-controls="style-listbox" type="text" />
					<ul id="style-listbox" role="listbox">
						<li role="option">Async Remote</li>
						<li role="option">In Office</li>
					</ul>
				</div>
			</form>
		`);
		overlaySecurityCleanup = cleanup;

		const combo = win.document.getElementById("custom_combo") as unknown as HTMLInputElement;
		for (const opt of Array.from(win.document.querySelectorAll('[role="option"]'))) {
			opt.addEventListener("click", () => {
				combo.value = opt.textContent?.trim() ?? "";
				opt.setAttribute("aria-selected", "true");
			});
		}

		await localStore.setSettings(ExtensionSettingsSchema.parse({ showOverlay: true }));
		await localStore.setProfile(makeProfile());
		await localStore.setDictionary({
			schemaVersion: 2,
			entries: [
				{
					id: "d-style",
					normalizedLabel: "preferred work style question",
					keywords: ["preferred", "work", "style"],
					answerValue: "Async Remote",
					fieldType: "combobox",
					createdAt: "2026-12-15T00:00:00Z",
					usageCount: 1,
				},
			],
		});

		const sentMessages: Array<{
			type?: string;
			summary?: { fields: Array<{ id: string; needsReview?: boolean }> };
		}> = [];
		let onMessageListener:
			| ((msg: unknown, sender: unknown, sendResponse: (res: unknown) => void) => boolean)
			| null = null;

		(globalThis as { chrome?: unknown }).chrome = {
			runtime: {
				id: "test-extension-id",
				sendMessage: async (msg: {
					type?: string;
					summary?: { fields: Array<{ id: string; needsReview?: boolean }> };
				}) => {
					sentMessages.push(msg);
					return { ok: true };
				},
				onMessage: {
					addListener: (
						fn: (msg: unknown, sender: unknown, sendResponse: (res: unknown) => void) => boolean,
					) => {
						onMessageListener = fn;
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

		// Trigger FILL_FRAME via runtime message
		await act(async () => {
			await new Promise<void>((resolve) => {
				onMessageListener?.(
					{
						type: "FILL_FRAME",
						frameId: 0,
						variantId: null,
						overwriteExisting: false,
					},
					{},
					() => resolve(),
				);
			});
		});

		expect((win.document.getElementById("first_name") as unknown as HTMLInputElement).value).toBe(
			"Ada",
		);
		expect(combo.value).toBe("Async Remote");

		// Expand the overlay pill, then click Undo inside the closed Shadow DOM overlay
		const host = document.getElementById(OVERLAY_HOST_ID);
		const shadow = getClosedShadowRoot(host);
		const expandBtn = shadow?.querySelector<HTMLButtonElement>('button[aria-expanded="false"]');
		if (expandBtn) {
			await act(async () => {
				const expandClick = new MouseEvent("click", { bubbles: true });
				Object.defineProperty(expandClick, "isTrusted", { value: true });
				expandBtn.dispatchEvent(expandClick);
			});
		}
		const undoBtn = Array.from(shadow?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
			(btn) => btn.textContent?.includes("Undo"),
		);
		expect(undoBtn).toBeDefined();

		await act(async () => {
			const clickEvent = new MouseEvent("click", { bubbles: true });
			Object.defineProperty(clickEvent, "isTrusted", { value: true });
			undoBtn?.dispatchEvent(clickEvent);
			for (let i = 0; i < 4; i += 1) {
				await Promise.resolve();
			}
		});

		// Standard input reverted, combobox skipped, and latest SCAN_RESULT retains needsReview on skipped combobox
		expect((win.document.getElementById("first_name") as unknown as HTMLInputElement).value).toBe(
			"",
		);
		expect(combo.value).toBe("Async Remote");
		const scanMessages = sentMessages.filter((m) => m.type === "SCAN_RESULT" && m.summary);
		const latestScan = scanMessages[scanMessages.length - 1];
		const comboField = latestScan?.summary?.fields.find((f) => f.id === "custom_combo");
		expect(comboField?.needsReview).toBe(true);
	});
});

describe("MV3 manifest keyboard commands", () => {
	test("compile-extension.js registers fill-page and toggle-sidepanel commands", () => {
		const scriptSrc = readFileSync(
			resolve(import.meta.dir, "../../scripts/compile-extension.js"),
			"utf-8",
		);
		expect(scriptSrc).toContain('"fill-page"');
		expect(scriptSrc).toContain('"toggle-sidepanel"');
		expect(scriptSrc).toContain("commands:");
	});
});

let overlaySecurityCleanup: (() => void) | null = null;

afterEach(async () => {
	overlaySecurityCleanup?.();
	overlaySecurityCleanup = null;
	await localStore.clear();
});

function setupOverlaySecurityDom(html = ""): {
	win: Window;
	getClosedShadowRoot: (host: Element | null) => ShadowRoot | null;
	cleanup: () => void;
} {
	const win = new Window({ url: "https://boards.greenhouse.io/acme/jobs/42" });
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
		matchMedia: globalThis.matchMedia,
		chrome: (globalThis as { chrome?: unknown }).chrome,
	};

	Object.assign(globalThis, {
		IS_REACT_ACT_ENVIRONMENT: true,
		window: win,
		document: win.document,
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
			void win.happyDOM.abort();
			Object.assign(globalThis, prev);
		},
	};
}

function dispatchTrustedMouseEvent(el: Element, type = "click"): void {
	const evt = new MouseEvent(type, { bubbles: true, cancelable: true });
	Object.defineProperty(evt, "isTrusted", { value: true });
	el.dispatchEvent(evt);
}

describe("overlay Shadow DOM isolation and isTrusted event verification", () => {
	test("mounts closed Shadow DOM (host.shadowRoot === null) and rejects untrusted synthetic events on all overlay controls", async () => {
		const { cleanup, getClosedShadowRoot } = setupOverlaySecurityDom();
		overlaySecurityCleanup = cleanup;

		const { ContentOverlayController, OVERLAY_HOST_ID } = await import(
			"../../src/entrypoints/contentOverlay"
		);

		const onJumpToField = mock(() => {});
		const onAskAiDraft = mock(async () => ({ ok: true }));
		const onFillPage = mock(async () => {});
		const onCancelFill = mock(() => {});
		const onSelectVariant = mock(async () => {});
		const onUndoLastFill = mock(() => "Undid 1 field");
		const onDismiss = mock(() => {});
		const onSaveToastUndo = mock(() => {});

		const missingField = DetectedFieldSchema.parse({
			fieldId: "why_join",
			label: "Why do you want to join?",
			kind: "textarea",
			required: true,
			filled: false,
			selector: "#why_join",
		});

		const overlay = new ContentOverlayController({
			onJumpToField,
			onAskAiDraft,
			onFillPage,
			onCancelFill,
			onSelectVariant,
			onUndoLastFill,
			onDismiss,
		});

		await act(async () => {
			overlay.setAiConfigured(true);
			overlay.setVariants(
				[
					{ id: "v1", name: "SWE Resume" },
					{ id: "v2", name: "Staff Resume" },
				],
				"v1",
			);
			overlay.setCanUndo(true);
			overlay.setFocusedTextField(missingField);
			overlay.updateFillStatus(1, 3, [missingField]);
			overlay.showSaveToast("Saved 1 custom answer to Dictionary", {
				durationMs: 0,
				onUndo: onSaveToastUndo,
			});
		});

		const host = document.getElementById(OVERLAY_HOST_ID);
		expect(host).not.toBeNull();
		// Closed Shadow DOM must not be exposed via host.shadowRoot
		expect(host?.shadowRoot).toBeNull();

		const shadow = getClosedShadowRoot(host);
		expect(shadow).not.toBeNull();

		// Untrusted click on pill toggle must NOT expand the overlay
		const pillToggle = shadow?.querySelector<HTMLButtonElement>(".pipo-pill-status");
		expect(pillToggle).not.toBeNull();
		expect(pillToggle?.getAttribute("aria-expanded")).toBe("false");

		await act(async () => {
			const untrustedClick = new MouseEvent("click", { bubbles: true, cancelable: true });
			pillToggle?.dispatchEvent(untrustedClick);
		});
		expect(pillToggle?.getAttribute("aria-expanded")).toBe("false");

		// Untrusted clicks on Ask Pipo, Review, Dismiss, and save toast controls must be ignored
		const findButton = (label: string) =>
			Array.from(shadow?.querySelectorAll<HTMLButtonElement>("button") ?? []).find((btn) =>
				btn.textContent?.includes(label),
			);

		await act(async () => {
			findButton("Ask Pipo")?.dispatchEvent(
				new MouseEvent("click", { bubbles: true, cancelable: true }),
			);
			findButton("Review")?.dispatchEvent(
				new MouseEvent("click", { bubbles: true, cancelable: true }),
			);
			findButton("Dismiss")?.dispatchEvent(
				new MouseEvent("click", { bubbles: true, cancelable: true }),
			);
			findButton("Undo")?.dispatchEvent(
				new MouseEvent("click", { bubbles: true, cancelable: true }),
			);
			shadow
				?.querySelector<HTMLButtonElement>('button[aria-label="Dismiss save notification"]')
				?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
		});

		expect(onAskAiDraft).not.toHaveBeenCalled();
		expect(onJumpToField).not.toHaveBeenCalled();
		expect(onDismiss).not.toHaveBeenCalled();
		expect(onSaveToastUndo).not.toHaveBeenCalled();
		expect(overlay.getState().saveToast).not.toBeNull();

		// Trusted click on pill toggle expands the overlay and jumps to the active flagged field
		await act(async () => {
			if (pillToggle) dispatchTrustedMouseEvent(pillToggle);
		});
		expect(pillToggle?.getAttribute("aria-expanded")).toBe("true");
		expect(onJumpToField).toHaveBeenCalledTimes(1);

		// Untrusted clicks/changes on expanded controls must be rejected
		const variantSelect = shadow?.querySelector<HTMLSelectElement>("select.pipo-select");
		expect(variantSelect).not.toBeNull();

		await act(async () => {
			findButton("Fill Page")?.dispatchEvent(
				new MouseEvent("click", { bubbles: true, cancelable: true }),
			);
			findButton("Undo Last Fill")?.dispatchEvent(
				new MouseEvent("click", { bubbles: true, cancelable: true }),
			);
			findButton("Jump to field")?.dispatchEvent(
				new MouseEvent("click", { bubbles: true, cancelable: true }),
			);
			if (variantSelect) {
				variantSelect.value = "v2";
				variantSelect.dispatchEvent(new Event("change", { bubbles: true }));
			}
		});

		expect(onFillPage).not.toHaveBeenCalled();
		expect(onUndoLastFill).not.toHaveBeenCalled();
		expect(onJumpToField).toHaveBeenCalledTimes(1);
		expect(onSelectVariant).not.toHaveBeenCalled();

		// Untrusted click on Cancel while filling must also be rejected
		await act(async () => {
			overlay.setFilling(true, 3);
		});
		await act(async () => {
			findButton("Cancel")?.dispatchEvent(
				new MouseEvent("click", { bubbles: true, cancelable: true }),
			);
		});
		expect(onCancelFill).not.toHaveBeenCalled();

		// Trusted interactions continue to work normally
		await act(async () => {
			const cancelBtn = findButton("Cancel");
			if (cancelBtn) dispatchTrustedMouseEvent(cancelBtn);
		});
		expect(onCancelFill).toHaveBeenCalledTimes(1);

		await act(async () => {
			overlay.setFilling(false);
		});
		await act(async () => {
			const fillBtn = findButton("Fill Page");
			if (fillBtn) dispatchTrustedMouseEvent(fillBtn);
			const askBtn = findButton("Ask Pipo");
			if (askBtn) dispatchTrustedMouseEvent(askBtn);
		});
		expect(onFillPage).toHaveBeenCalledTimes(1);
		expect(onAskAiDraft).toHaveBeenCalledTimes(1);

		await act(async () => {
			overlay.unmount();
		});
	});

	test("focusin listener ignores untrusted synthetic focusin events and accepts trusted focusin events", async () => {
		const { cleanup, getClosedShadowRoot } = setupOverlaySecurityDom(`
			<form>
				<label for="why_join">Why do you want to join? *</label>
				<textarea id="why_join" name="why_join" required></textarea>
			</form>
		`);
		overlaySecurityCleanup = cleanup;

		await localStore.setSettings(
			ExtensionSettingsSchema.parse({ showOverlay: true, aiProvider: "ollama" }),
		);
		(globalThis as { chrome?: unknown }).chrome = {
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
			for (let i = 0; i < 5; i += 1) {
				await Promise.resolve();
			}
		});

		const host = document.getElementById(OVERLAY_HOST_ID);
		expect(host).not.toBeNull();
		expect(host?.shadowRoot).toBeNull();
		const shadow = getClosedShadowRoot(host);
		expect(shadow).not.toBeNull();

		const textarea = document.getElementById("why_join") as HTMLTextAreaElement;
		expect(textarea).not.toBeNull();

		// Untrusted synthetic focusin must NOT reveal the Ask Pipo button
		await act(async () => {
			const untrustedFocus = new FocusEvent("focusin", { bubbles: true });
			textarea.dispatchEvent(untrustedFocus);
		});
		const askPipoAfterUntrusted = Array.from(
			shadow?.querySelectorAll<HTMLButtonElement>("button") ?? [],
		).find((btn) => btn.textContent?.includes("Ask Pipo"));
		expect(askPipoAfterUntrusted).toBeUndefined();

		// Trusted user focusin DOES reveal the Ask Pipo button
		await act(async () => {
			const trustedFocus = new FocusEvent("focusin", { bubbles: true });
			Object.defineProperty(trustedFocus, "isTrusted", { value: true });
			textarea.dispatchEvent(trustedFocus);
		});
		const askPipoAfterTrusted = Array.from(
			shadow?.querySelectorAll<HTMLButtonElement>("button") ?? [],
		).find((btn) => btn.textContent?.includes("Ask Pipo"));
		expect(askPipoAfterTrusted).toBeDefined();
	});

	test("debounced confirmationWatcher and mutationWatcher callbacks safely no-op after window teardown", async () => {
		const { win, cleanup } = setupOverlaySecurityDom(
			`<form><input id="first_name" type="text" /></form>`,
		);
		overlaySecurityCleanup = cleanup;

		await localStore.setSettings(ExtensionSettingsSchema.parse({ showOverlay: false }));
		(globalThis as { chrome?: unknown }).chrome = {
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
		await act(async () => {
			initContentScript();
			for (let i = 0; i < 4; i += 1) {
				await Promise.resolve();
			}
		});

		// Trigger DOM mutation to arm both confirmationWatcher and mutationWatcher debounce timers
		const injected = win.document.createElement("div");
		injected.textContent = "Thank you for applying!";
		win.document.body.appendChild(injected);
		await Promise.resolve();

		// Tear down global window/document before the 250ms debounce timers fire
		cleanup();
		overlaySecurityCleanup = null;

		await new Promise((r) => setTimeout(r, 320));
		expect(globalThis.window).toBeUndefined();
	});

	test("initContentScript registers pagehide without deprecated unload and tears down timers and watchers on pagehide", async () => {
		const { win, cleanup } = setupOverlaySecurityDom(
			`<form><input id="first_name" type="text" /></form>`,
		);
		overlaySecurityCleanup = cleanup;

		await localStore.setSettings(ExtensionSettingsSchema.parse({ showOverlay: false }));
		const sentMessages: Array<{ type?: string }> = [];
		(globalThis as { chrome?: unknown }).chrome = {
			runtime: {
				id: "test-extension-id",
				sendMessage: async (msg: { type?: string }) => {
					sentMessages.push(msg);
					return { ok: true };
				},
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

		const addEventListenerSpy = spyOn(win, "addEventListener");
		const clearTimeoutSpy = spyOn(win, "clearTimeout");

		const { initContentScript } = await import("../../src/entrypoints/content");
		await act(async () => {
			initContentScript();
			for (let i = 0; i < 4; i += 1) {
				await Promise.resolve();
			}
		});

		const pagehideCalls = addEventListenerSpy.mock.calls.filter((call) => call[0] === "pagehide");
		const unloadCalls = addEventListenerSpy.mock.calls.filter((call) => call[0] === "unload");
		expect(pagehideCalls.length).toBe(1);
		expect(typeof pagehideCalls[0]?.[1]).toBe("function");
		expect(pagehideCalls[0]?.[2]).toEqual({ once: true });
		expect(unloadCalls.length).toBe(0);

		// Reset messages after initial load scan
		sentMessages.length = 0;
		clearTimeoutSpy.mockClear();

		// Arm pending scanPushTimer via input event and arm DOM watchers via mutation
		const input = document.getElementById("first_name");
		expect(input).not.toBeNull();
		input?.dispatchEvent(new Event("input", { bubbles: true }));

		const injected = document.createElement("div");
		injected.textContent = "Thank you for applying!";
		document.body.appendChild(injected);
		await Promise.resolve();

		// Dispatch pagehide to trigger teardown
		window.dispatchEvent(new Event("pagehide"));
		expect(clearTimeoutSpy).toHaveBeenCalled();

		// Further DOM mutations and input events after pagehide must not emit messages
		const postHideNotice = document.createElement("div");
		postHideNotice.textContent = "Application submitted!";
		document.body.appendChild(postHideNotice);
		input?.dispatchEvent(new Event("input", { bubbles: true }));

		await new Promise((r) => setTimeout(r, 520));
		expect(sentMessages).toEqual([]);
	});

	test("scrollToFirstMissing scrolls the visible wrapper for hidden file inputs", async () => {
		const { document } = createFormDoc(`
			<form>
				<div id="resume-wrapper" class="field">
					<label for="resume">Resume *</label>
					<input id="resume" name="resume" type="file" style="display:none" required />
				</div>
			</form>
		`);
		const wrapper = document.getElementById("resume-wrapper") as HTMLElement;
		const hiddenInput = document.getElementById("resume") as HTMLInputElement;
		const scrolledIds: string[] = [];
		wrapper.scrollIntoView = () => {
			scrolledIds.push(wrapper.id);
		};
		hiddenInput.scrollIntoView = () => {
			scrolledIds.push(hiddenInput.id);
		};

		const result = await fillForm(document, "https://boards.greenhouse.io/acme/jobs/42", {
			profile: makeProfile(),
			delayRangeMs: [0, 0],
		});

		expect(result.missingFields.map((f) => f.id)).toContain("resume");
		expect(scrolledIds).toEqual(["resume-wrapper"]);
	});

	test("tracks rapid multi-field edits, combobox option clicks, fillSingleField readback/highlights, hidden file focus, and hides overlay on 0-field pages", async () => {
		const { cleanup, getClosedShadowRoot } = setupOverlaySecurityDom(`
			<form id="app-form">
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />

				<label for="last_name">Last Name *</label>
				<input id="last_name" name="last_name" type="text" required />

				<label for="start_date">Start Date</label>
				<input id="start_date" name="start_date" type="date" />

				<label for="start_month">Start Month</label>
				<input id="start_month" name="start_month" type="month" />

				<div class="select__container" id="country-wrap">
					<div class="select__control" id="country-control">
						<div class="select__single-value" id="country-val"></div>
						<label for="country-combo">Country</label>
						<input id="country-combo" role="combobox" aria-controls="country-list" />
					</div>
					<div id="country-list" role="listbox">
						<div id="opt-ca" role="option" class="select__option">Canada</div>
					</div>
				</div>

				<div id="file-wrap" class="field">
					<label for="resume">Resume *</label>
					<input id="resume" name="resume" type="file" style="display:none" required />
				</div>
			</form>
		`);
		overlaySecurityCleanup = cleanup;

		await localStore.setSettings(ExtensionSettingsSchema.parse({ showOverlay: true }));
		await localStore.setProfile(makeProfile());

		let messageListener:
			| ((
					message: unknown,
					sender: unknown,
					sendResponse: (resp: unknown) => void,
			  ) => boolean | undefined)
			| null = null;
		const sentMessages: unknown[] = [];

		(globalThis as { chrome?: unknown }).chrome = {
			runtime: {
				id: "test-extension-id",
				sendMessage: async (msg: unknown) => {
					sentMessages.push(msg);
					return { ok: true, frameId: 0 };
				},
				onMessage: {
					addListener: (fn: typeof messageListener) => {
						messageListener = fn;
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

		const dispatchMessage = async (msg: unknown): Promise<unknown> =>
			new Promise((resolve) => {
				if (!messageListener) {
					resolve(undefined);
					return;
				}
				messageListener(msg, {}, (resp) => resolve(resp));
			});

		// 1. Mark two fields as needsReview via FILL_SINGLE_FIELD (AI), then rapidly edit both within 450ms
		const firstResp = (await dispatchMessage({
			type: "FILL_SINGLE_FIELD",
			selector: "#first_name",
			value: "AI First",
			fillSource: "ai",
			needsReview: true,
		})) as { ok?: boolean };
		expect(firstResp.ok).toBe(true);
		expect(document.getElementById("first_name")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe(
			"review",
		);

		const lastResp = (await dispatchMessage({
			type: "FILL_SINGLE_FIELD",
			selector: "#last_name",
			value: "AI Last",
			fillSource: "ai",
			needsReview: true,
		})) as { ok?: boolean };
		expect(lastResp.ok).toBe(true);
		expect(document.getElementById("last_name")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("review");

		// Rapid trusted manual edits to both fields within the 450ms debounce window
		const firstInput = document.getElementById("first_name") as HTMLInputElement;
		const lastInput = document.getElementById("last_name") as HTMLInputElement;
		firstInput.value = "Manual First";
		const ev1 = new Event("input", { bubbles: true });
		Object.defineProperty(ev1, "isTrusted", { value: true });
		firstInput.dispatchEvent(ev1);

		lastInput.value = "Manual Last";
		const ev2 = new Event("input", { bubbles: true });
		Object.defineProperty(ev2, "isTrusted", { value: true });
		lastInput.dispatchEvent(ev2);

		// Wait for 450ms debounce push
		await new Promise((r) => setTimeout(r, 520));

		const scanAfterRapidEdits = [...sentMessages]
			.reverse()
			.find((m) => (m as { type?: string }).type === "SCAN_RESULT") as
			| {
					editedFieldId?: string;
					summary: { fields: Array<{ id: string; reviewStatus?: string; needsReview?: boolean }> };
			  }
			| undefined;
		expect(scanAfterRapidEdits).toBeDefined();
		const firstScanned = scanAfterRapidEdits?.summary.fields.find((f) => f.id === "first_name");
		const lastScanned = scanAfterRapidEdits?.summary.fields.find((f) => f.id === "last_name");
		expect(firstScanned?.reviewStatus).toBe("confirmed");
		expect(firstScanned?.needsReview).toBe(false);
		expect(lastScanned?.reviewStatus).toBe("confirmed");
		expect(lastScanned?.needsReview).toBe(false);
		expect(scanAfterRapidEdits?.editedFieldId).toBeDefined();

		// 2. Trusted click on [role="option"] clears combobox highlight and confirms metadata
		const countryControl = document.getElementById("country-control") as HTMLElement;
		countryControl.setAttribute(FIELD_HIGHLIGHT_ATTR, "missing");
		const optCa = document.getElementById("opt-ca") as HTMLElement;
		optCa.addEventListener("click", () => {
			const valEl = document.getElementById("country-val");
			if (valEl) valEl.textContent = "Canada";
		});
		dispatchTrustedMouseEvent(optCa, "click");
		expect(countryControl.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();

		// 3. FILL_SINGLE_FIELD verifies readback (rejects invalid date, formats valid date/month) and clears stale highlight on non-review synthetic fill
		const badDateResp = (await dispatchMessage({
			type: "FILL_SINGLE_FIELD",
			selector: "#start_date",
			value: "2 weeks",
		})) as { ok?: boolean };
		expect(badDateResp.ok).toBe(false);

		const goodDateResp = (await dispatchMessage({
			type: "FILL_SINGLE_FIELD",
			selector: "#start_date",
			value: "05/01/2026",
		})) as { ok?: boolean };
		expect(goodDateResp.ok).toBe(true);
		expect((document.getElementById("start_date") as HTMLInputElement).value).toBe("2026-05-01");

		const goodMonthResp = (await dispatchMessage({
			type: "FILL_SINGLE_FIELD",
			selector: "#start_month",
			value: "May 2021",
		})) as { ok?: boolean };
		expect(goodMonthResp.ok).toBe(true);
		expect((document.getElementById("start_month") as HTMLInputElement).value).toBe("2021-05");

		firstInput.setAttribute(FIELD_HIGHLIGHT_ATTR, "missing");
		const goodManualResp = (await dispatchMessage({
			type: "FILL_SINGLE_FIELD",
			selector: "#first_name",
			value: "Updated Name",
		})) as { ok?: boolean };
		expect(goodManualResp.ok).toBe(true);
		expect(firstInput.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();

		// 4. FOCUS_FIELD on hidden file input scrolls and focuses its visible wrapper
		const fileWrap = document.getElementById("file-wrap") as HTMLElement;
		const resumeInput = document.getElementById("resume") as HTMLInputElement;
		const focusedTargets: string[] = [];
		const scrolledTargets: string[] = [];
		fileWrap.scrollIntoView = () => scrolledTargets.push(fileWrap.id);
		fileWrap.focus = () => focusedTargets.push(fileWrap.id);
		resumeInput.scrollIntoView = () => scrolledTargets.push(resumeInput.id);
		resumeInput.focus = () => focusedTargets.push(resumeInput.id);

		const focusResp = (await dispatchMessage({
			type: "FOCUS_FIELD",
			fieldId: "resume",
			selector: "#resume",
		})) as { ok?: boolean };
		expect(focusResp.ok).toBe(true);
		expect(scrolledTargets).toEqual(["file-wrap"]);
		expect(focusedTargets).toEqual(["file-wrap"]);

		// 5. Removing all form fields hides the overlay pill instead of leaving it stuck visible
		const host = document.getElementById(OVERLAY_HOST_ID);
		const shadow = getClosedShadowRoot(host);
		expect(shadow?.querySelector(".pipo-pill-status")).not.toBeNull();

		document.getElementById("app-form")?.remove();
		await act(async () => {
			await dispatchMessage({
				type: "FILL_SINGLE_FIELD",
				selector: "#nonexistent",
				value: "x",
			});
		});
		expect(shadow?.querySelector(".pipo-pill-status")).toBeNull();
	});

	test("fillSingleField reuses humanFiller helpers for select normalization, word-boundary fallback, named/unnamed radios, boolean/label checkboxes, and currency numbers", async () => {
		const { cleanup } = setupOverlaySecurityDom(`
			<form id="single-field-form">
				<label for="work_auth">Work Authorization</label>
				<select id="work_auth" name="work_auth">
					<option value="">Select...</option>
					<option value="yes_auth">Yes — authorized to work</option>
					<option value="us_loc">United States (US)</option>
				</select>

				<fieldset>
					<label for="remote_yes">Yes, fully remote!</label>
					<input id="remote_yes" type="radio" name="remote_pref" value="remote" />
					<label for="remote_hybrid">Hybrid (on-site)</label>
					<input id="remote_hybrid" type="radio" name="remote_pref" value="hybrid" />
				</fieldset>

				<label for="unnamed_radio">Accept Terms &amp; Conditions</label>
				<input id="unnamed_radio" type="radio" value="accept_terms" />

				<label for="agree_cb">I agree</label>
				<input id="agree_cb" type="checkbox" />

				<label for="opt_in_cb">Subscribe to Product Updates!</label>
				<input id="opt_in_cb" type="checkbox" value="newsletter_optin" />

				<label for="salary">Expected Salary</label>
				<input id="salary" name="salary" type="number" />
			</form>
		`);
		overlaySecurityCleanup = cleanup;

		await localStore.setSettings(ExtensionSettingsSchema.parse({ showOverlay: false }));
		await localStore.setProfile(makeProfile());

		let messageListener:
			| ((
					message: unknown,
					sender: unknown,
					sendResponse: (resp: unknown) => void,
			  ) => boolean | undefined)
			| null = null;

		(globalThis as { chrome?: unknown }).chrome = {
			runtime: {
				id: "test-extension-id",
				sendMessage: async () => ({ ok: true, frameId: 0 }),
				onMessage: {
					addListener: (fn: typeof messageListener) => {
						messageListener = fn;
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
				onChanged: { addListener: () => {}, removeListener: () => {} },
			},
		};

		const { initContentScript } = await import("../../src/entrypoints/content");
		await act(async () => {
			initContentScript();
			for (let i = 0; i < 6; i += 1) {
				await Promise.resolve();
			}
		});

		const dispatchMessage = async (msg: unknown): Promise<{ ok?: boolean }> =>
			new Promise((resolve) => {
				if (!messageListener) {
					resolve({});
					return;
				}
				messageListener(msg, {}, (resp) => resolve(resp as { ok?: boolean }));
			});

		// Select: label normalization (punctuation stripped) and word-boundary fallback
		const selectEl = document.getElementById("work_auth") as HTMLSelectElement;
		expect(
			(
				await dispatchMessage({
					type: "FILL_SINGLE_FIELD",
					selector: "#work_auth",
					value: "United States US",
				})
			).ok,
		).toBe(true);
		expect(selectEl.value).toBe("us_loc");

		expect(
			(
				await dispatchMessage({
					type: "FILL_SINGLE_FIELD",
					selector: "#work_auth",
					value: "Yes",
				})
			).ok,
		).toBe(true);
		expect(selectEl.value).toBe("yes_auth");

		// Named radio group: word-boundary fallback and normalized label match
		const remoteYes = document.getElementById("remote_yes") as HTMLInputElement;
		const remoteHybrid = document.getElementById("remote_hybrid") as HTMLInputElement;
		expect(
			(
				await dispatchMessage({
					type: "FILL_SINGLE_FIELD",
					selector: "#remote_yes",
					value: "Hybrid",
				})
			).ok,
		).toBe(true);
		expect(remoteHybrid.checked).toBe(true);
		expect(remoteYes.checked).toBe(false);

		expect(
			(
				await dispatchMessage({
					type: "FILL_SINGLE_FIELD",
					selector: "#remote_hybrid",
					value: "Yes fully remote",
				})
			).ok,
		).toBe(true);
		expect(remoteYes.checked).toBe(true);

		// Unnamed radio fallback
		const unnamedRadio = document.getElementById("unnamed_radio") as HTMLInputElement;
		expect(
			(
				await dispatchMessage({
					type: "FILL_SINGLE_FIELD",
					selector: "#unnamed_radio",
					value: "Accept Terms Conditions",
				})
			).ok,
		).toBe(true);
		expect(unnamedRadio.checked).toBe(true);

		// Boolean checkbox (truthy & explicit false)
		const agreeCb = document.getElementById("agree_cb") as HTMLInputElement;
		expect(
			(
				await dispatchMessage({
					type: "FILL_SINGLE_FIELD",
					selector: "#agree_cb",
					value: "yes",
				})
			).ok,
		).toBe(true);
		expect(agreeCb.checked).toBe(true);

		expect(
			(
				await dispatchMessage({
					type: "FILL_SINGLE_FIELD",
					selector: "#agree_cb",
					value: "false",
				})
			).ok,
		).toBe(true);
		expect(agreeCb.checked).toBe(false);

		// Non-boolean checkbox: label match, value match, and non-matching string rejection
		const optInCb = document.getElementById("opt_in_cb") as HTMLInputElement;
		expect(
			(
				await dispatchMessage({
					type: "FILL_SINGLE_FIELD",
					selector: "#opt_in_cb",
					value: "Unrelated Option",
				})
			).ok,
		).toBe(false);
		expect(optInCb.checked).toBe(false);

		expect(
			(
				await dispatchMessage({
					type: "FILL_SINGLE_FIELD",
					selector: "#opt_in_cb",
					value: "Subscribe to Product Updates",
				})
			).ok,
		).toBe(true);
		expect(optInCb.checked).toBe(true);

		expect(
			(
				await dispatchMessage({
					type: "FILL_SINGLE_FIELD",
					selector: "#opt_in_cb",
					value: "no",
				})
			).ok,
		).toBe(true);
		expect(optInCb.checked).toBe(false);

		expect(
			(
				await dispatchMessage({
					type: "FILL_SINGLE_FIELD",
					selector: "#opt_in_cb",
					value: "newsletter_optin",
				})
			).ok,
		).toBe(true);
		expect(optInCb.checked).toBe(true);

		// Currency-formatted numeric input
		const salaryInput = document.getElementById("salary") as HTMLInputElement;
		expect(
			(
				await dispatchMessage({
					type: "FILL_SINGLE_FIELD",
					selector: "#salary",
					value: "$150,000",
				})
			).ok,
		).toBe(true);
		expect(salaryInput.value).toBe("150000");

		expect(
			(
				await dispatchMessage({
					type: "FILL_SINGLE_FIELD",
					selector: "#salary",
					value: "USD 185,500",
				})
			).ok,
		).toBe(true);
		expect(salaryInput.value).toBe("185500");
	});
});

describe("shared humanFiller control helpers", () => {
	test("parseExplicitBoolean and sanitizeNumericValue handle expected edge cases", () => {
		expect(parseExplicitBoolean("true")).toBe(true);
		expect(parseExplicitBoolean(" YES ")).toBe(true);
		expect(parseExplicitBoolean("1")).toBe(true);
		expect(parseExplicitBoolean("checked")).toBe(true);
		expect(parseExplicitBoolean("agree")).toBe(true);
		expect(parseExplicitBoolean("false")).toBe(false);
		expect(parseExplicitBoolean(" No ")).toBe(false);
		expect(parseExplicitBoolean("0")).toBe(false);
		expect(parseExplicitBoolean("Remote")).toBeNull();
		expect(parseExplicitBoolean("custom label")).toBeNull();
		expect(parseExplicitBoolean("")).toBeNull();

		expect(sanitizeNumericValue("$150,000")).toBe("150000");
		expect(sanitizeNumericValue("EUR 95,500")).toBe("95500");
		expect(sanitizeNumericValue("120,000 CAD")).toBe("120000");
		expect(sanitizeNumericValue("not-a-number")).toBe("not-a-number");
	});

	test("selectBestOption, selectRadioOption, and fillCheckboxControl unify checkbox resolution", () => {
		const { document } = createFormDoc(`
			<form>
				<select id="sel">
					<option value="">Choose</option>
					<option value="opt_ca">Canada (CA)</option>
				</select>
				<label for="r_unnamed">Solo Option</label>
				<input id="r_unnamed" type="radio" value="solo" />
				<label for="cb_ctrl">Receive Alerts</label>
				<input id="cb_ctrl" type="checkbox" value="alerts" />
				<div id="aria_remote" role="checkbox" aria-checked="false" aria-label="Remote"></div>
				<div class="ashby-application-form-input-yesno">
					<label for="ashby_cb">Relocation</label>
					<input id="ashby_cb" type="checkbox" />
					<button type="button" data-option="yes" aria-pressed="false">Yes</button>
					<button type="button" data-option="no" aria-pressed="false">No</button>
				</div>
			</form>
		`);

		const sel = document.getElementById("sel") as HTMLSelectElement;
		expect(selectBestOption(sel, "Canada")).toBe("Canada (CA)");
		expect(sel.value).toBe("opt_ca");
		expect(selectBestOption(sel, "Mars")).toBeNull();

		const unnamedRadio = document.getElementById("r_unnamed") as HTMLInputElement;
		// Without fallbackRadio, unnamed radio returns null (fillForm default)
		expect(selectRadioOption(document, "", "Solo Option")).toBeNull();
		// With fallbackRadio and click prevented, falls back to setCheckboxValue
		unnamedRadio.addEventListener("click", (e) => e.preventDefault());
		expect(selectRadioOption(document, "", "Solo Option", unnamedRadio)).toBe("Solo Option");
		expect(unnamedRadio.checked).toBe(true);

		const cb = document.getElementById("cb_ctrl") as HTMLInputElement;
		cb.addEventListener("click", (e) => e.preventDefault());
		// Label-matched check by default (matchLabelOrValue defaults to true) uses setCheckboxValue fallback
		expect(fillCheckboxControl(cb, "Receive Alerts", { doc: document })).toEqual({
			verified: true,
			resolvedIntent: true,
			isYesNoGroup: false,
		});
		expect(cb.checked).toBe(true);
		// Unmatched non-boolean string returns unverified and preserves pre-checked state
		expect(fillCheckboxControl(cb, "Unrelated Option", { doc: document })).toEqual({
			verified: false,
			resolvedIntent: null,
			isYesNoGroup: false,
		});
		expect(cb.checked).toBe(true);
		// Partial substring does not match (cb.value is "alerts", label is "Receive Alerts")
		expect(fillCheckboxControl(cb, "Receive", { doc: document })).toEqual({
			verified: false,
			resolvedIntent: null,
			isYesNoGroup: false,
		});
		expect(cb.checked).toBe(true);
		// Opting out of label matching returns unverified without unchecking
		expect(
			fillCheckboxControl(cb, "Receive Alerts", { doc: document, matchLabelOrValue: false }),
		).toEqual({
			verified: false,
			resolvedIntent: null,
			isYesNoGroup: false,
		});
		expect(cb.checked).toBe(true);
		// Explicit false unchecks the box
		expect(fillCheckboxControl(cb, "no", { doc: document })).toEqual({
			verified: true,
			resolvedIntent: false,
			isYesNoGroup: false,
		});
		expect(cb.checked).toBe(false);
		// Default mode without explicit options still checks label-matched input
		expect(fillCheckboxControl(cb, "Receive Alerts")).toEqual({
			verified: true,
			resolvedIntent: true,
			isYesNoGroup: false,
		});
		expect(cb.checked).toBe(true);

		// ARIA role="checkbox" supports label match, rejects unmatched without clicking, and handles explicit booleans
		const ariaRemote = document.getElementById("aria_remote") as HTMLElement;
		let ariaClicks = 0;
		ariaRemote.addEventListener("click", () => {
			ariaClicks += 1;
			ariaRemote.setAttribute(
				"aria-checked",
				ariaRemote.getAttribute("aria-checked") === "true" ? "false" : "true",
			);
		});
		expect(fillCheckboxControl(ariaRemote, "Hybrid", { doc: document })).toEqual({
			verified: false,
			resolvedIntent: null,
			isYesNoGroup: false,
		});
		expect(ariaClicks).toBe(0);
		expect(ariaRemote.getAttribute("aria-checked")).toBe("false");

		expect(fillCheckboxControl(ariaRemote, "Remote", { doc: document })).toEqual({
			verified: true,
			resolvedIntent: true,
			isYesNoGroup: false,
		});
		expect(ariaRemote.getAttribute("aria-checked")).toBe("true");

		// Unmatched non-boolean preserves pre-checked ARIA checkbox
		const clicksBeforeUnmatched = ariaClicks;
		expect(fillCheckboxControl(ariaRemote, "On-site", { doc: document })).toEqual({
			verified: false,
			resolvedIntent: null,
			isYesNoGroup: false,
		});
		expect(ariaClicks).toBe(clicksBeforeUnmatched);
		expect(ariaRemote.getAttribute("aria-checked")).toBe("true");

		// Explicit false unchecks ARIA checkbox
		expect(fillCheckboxControl(ariaRemote, "false", { doc: document })).toEqual({
			verified: true,
			resolvedIntent: false,
			isYesNoGroup: false,
		});
		expect(ariaRemote.getAttribute("aria-checked")).toBe("false");

		// Ashby yes/no group accepts only explicit booleans and never clicks on non-boolean text
		const ashbyCb = document.getElementById("ashby_cb") as HTMLInputElement;
		const ashbyYesBtn = document.querySelector<HTMLElement>(
			'button[data-option="yes"]',
		) as HTMLElement;
		const ashbyNoBtn = document.querySelector<HTMLElement>(
			'button[data-option="no"]',
		) as HTMLElement;
		let ashbyClicks = 0;
		for (const btn of [ashbyYesBtn, ashbyNoBtn]) {
			btn.addEventListener("click", () => {
				ashbyClicks += 1;
				ashbyYesBtn.setAttribute("aria-pressed", btn === ashbyYesBtn ? "true" : "false");
				ashbyNoBtn.setAttribute("aria-pressed", btn === ashbyNoBtn ? "true" : "false");
			});
		}
		expect(fillCheckboxControl(ashbyCb, "Relocation", { doc: document })).toEqual({
			verified: false,
			resolvedIntent: null,
			isYesNoGroup: true,
		});
		expect(ashbyClicks).toBe(0);
		expect(ashbyYesBtn.getAttribute("aria-pressed")).toBe("false");
		expect(ashbyNoBtn.getAttribute("aria-pressed")).toBe("false");

		expect(fillCheckboxControl(ashbyCb, "No", { doc: document })).toEqual({
			verified: true,
			resolvedIntent: false,
			isYesNoGroup: true,
		});
		expect(ashbyNoBtn.getAttribute("aria-pressed")).toBe("true");
	});
});

describe("single-field maxLength enforcement on scalar vs non-scalar controls", () => {
	test("slices scalar text inputs to live maxLength while leaving select and combobox controls untouched", async () => {
		const { win, cleanup } = setupOverlaySecurityDom(`
			<form>
				<label for="short_headline">Headline</label>
				<input id="short_headline" name="short_headline" type="text" maxlength="12" />

				<label for="country_select">Country</label>
				<select id="country_select" name="country_select">
					<option value="">Select...</option>
					<option value="United States of America">United States of America</option>
				</select>

				<label for="work_combo">Work Mode</label>
				<input id="work_combo" role="combobox" aria-controls="mode_lb" type="text" maxlength="5" />
				<ul id="mode_lb" role="listbox">
					<li role="option">Remote Worldwide</li>
				</ul>
			</form>
		`);
		overlaySecurityCleanup = cleanup;

		const combo = win.document.getElementById("work_combo") as unknown as HTMLInputElement;
		const option = win.document.querySelector('[role="option"]');
		option?.addEventListener("click", () => {
			combo.value = "Remote Worldwide";
			option.setAttribute("aria-selected", "true");
		});

		await localStore.setSettings(ExtensionSettingsSchema.parse({ showOverlay: false }));
		await localStore.setProfile(makeProfile());

		let onMessageListener:
			| ((msg: unknown, sender: unknown, sendResponse: (res: unknown) => void) => boolean)
			| null = null;
		(globalThis as { chrome?: unknown }).chrome = {
			runtime: {
				id: "test-extension-id",
				sendMessage: async () => ({ ok: true }),
				onMessage: {
					addListener: (
						fn: (msg: unknown, sender: unknown, sendResponse: (res: unknown) => void) => boolean,
					) => {
						onMessageListener = fn;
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
				onChanged: { addListener: () => {}, removeListener: () => {} },
			},
		};

		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		const dispatch = <T = unknown>(msg: unknown) =>
			new Promise<T>((resolve) => {
				onMessageListener?.(msg, {}, (res) => resolve(res as T));
			});

		const textRes = await dispatch<{
			ok: boolean;
			truncated?: boolean;
			originalLength?: number;
			maxLength?: number;
		}>({
			type: "FILL_SINGLE_FIELD",
			selector: "#short_headline",
			value: "Principal Staff Software Engineer",
			fillSource: "ai",
			needsReview: true,
		});
		expect(textRes.ok).toBe(true);
		expect(textRes.truncated).toBe(true);
		expect(textRes.originalLength).toBe(33);
		expect(textRes.maxLength).toBe(12);
		expect(
			(win.document.getElementById("short_headline") as unknown as HTMLInputElement).value,
		).toBe("Principal St");

		const selectRes = await dispatch<{ ok: boolean; truncated?: boolean }>({
			type: "FILL_SINGLE_FIELD",
			selector: "#country_select",
			value: "United States of America",
		});
		expect(selectRes.ok).toBe(true);
		expect(selectRes.truncated).toBeUndefined();
		expect(
			(win.document.getElementById("country_select") as unknown as HTMLSelectElement).value,
		).toBe("United States of America");

		const comboRes = await dispatch<{ ok: boolean; truncated?: boolean }>({
			type: "FILL_SINGLE_FIELD",
			selector: "#work_combo",
			value: "Remote Worldwide",
		});
		expect(comboRes.ok).toBe(true);
		expect(comboRes.truncated).toBeUndefined();
		expect(combo.value).toBe("Remote Worldwide");
	});
});

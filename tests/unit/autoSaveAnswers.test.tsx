import { afterEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import {
	LAST_AUTO_SAVE_UNDO_KEY,
	createSessionAnswerTracker,
	deriveFallbackCompanyName,
	distillDom,
	fillForm,
	isAutoSaveEligibleField,
	isSubmitButtonElement,
	mentionsCompany,
	workdayAdapter,
} from "../../src/core/engine";
import {
	PipoMessageSchema,
	type SaveDictionaryBatchMessage,
	type UndoDictionaryBatchMessage,
} from "../../src/core/messaging/protocol";
import {
	CandidateProfileSchema,
	DetectedFieldSchema,
	type DictionaryEntry,
	ExtensionSettingsSchema,
	SCHEMA_VERSION,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";
import { DictionaryRow } from "../../src/features/dictionary/components/DictionaryRow";
import { SettingsView } from "../../src/features/settings/components/SettingsView";

function setupDomGlobals(url = "https://boards.greenhouse.io/acmecorp/jobs/4829102"): {
	win: Window;
	doc: Document;
	cleanup: () => void;
} {
	const win = new Window({ url });
	const prev = {
		IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
		window: globalThis.window,
		document: globalThis.document,
		navigator: globalThis.navigator,
		HTMLElement: globalThis.HTMLElement,
		HTMLInputElement: globalThis.HTMLInputElement,
		HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
		HTMLSelectElement: globalThis.HTMLSelectElement,
		HTMLButtonElement: globalThis.HTMLButtonElement,
		HTMLFormElement: globalThis.HTMLFormElement,
		Element: globalThis.Element,
		Node: globalThis.Node,
		Event: globalThis.Event,
		MouseEvent: globalThis.MouseEvent,
		CSSStyleSheet: globalThis.CSSStyleSheet,
		matchMedia: globalThis.matchMedia,
		chrome: (globalThis as Record<string, unknown>).chrome,
	};

	Object.assign(globalThis, {
		IS_REACT_ACT_ENVIRONMENT: true,
		window: win,
		document: win.document,
		navigator: win.navigator,
		HTMLElement: win.HTMLElement,
		HTMLInputElement: win.HTMLInputElement,
		HTMLTextAreaElement: win.HTMLTextAreaElement,
		HTMLSelectElement: win.HTMLSelectElement,
		HTMLButtonElement: win.HTMLButtonElement,
		HTMLFormElement: win.HTMLFormElement,
		Element: win.Element,
		Node: win.Node,
		Event: win.Event,
		MouseEvent: win.MouseEvent,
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
		doc: win.document as unknown as Document,
		cleanup: () => {
			Object.assign(globalThis, prev);
		},
	};
}

function createMemoryChromeStorage() {
	const data: Record<string, unknown> = {};
	let setCallCount = 0;

	const area = {
		get: async (keys?: string | string[] | Record<string, unknown> | null) => {
			if (keys === null || keys === undefined) return { ...data };
			if (typeof keys === "string") {
				return keys in data ? { [keys]: data[keys] } : {};
			}
			if (Array.isArray(keys)) {
				const out: Record<string, unknown> = {};
				for (const k of keys) {
					if (k in data) out[k] = data[k];
				}
				return out;
			}
			const out: Record<string, unknown> = {};
			for (const [k, def] of Object.entries(keys)) {
				out[k] = k in data ? data[k] : def;
			}
			return out;
		},
		set: async (items: Record<string, unknown>) => {
			setCallCount += 1;
			Object.assign(data, items);
		},
		remove: async (keys: string | string[]) => {
			const list = Array.isArray(keys) ? keys : [keys];
			for (const k of list) delete data[k];
		},
		clear: async () => {
			for (const k of Object.keys(data)) delete data[k];
		},
	};

	return {
		area,
		data,
		getSetCallCount: () => setCallCount,
		resetSetCallCount: () => {
			setCallCount = 0;
		},
	};
}

let activeCleanup: (() => void) | null = null;

afterEach(() => {
	activeCleanup?.();
	activeCleanup = null;
});

describe("auto-save guardrails and session tracking", () => {
	test("tracks three rapid custom field edits and drains all three eligible answers", () => {
		const env = setupDomGlobals();
		activeCleanup = env.cleanup;

		env.doc.body.innerHTML = `
			<form id="app-form">
				<label for="q1">Years of TypeScript experience</label>
				<input id="q1" type="text" value="6" />
				<label for="q2">Desired annual salary</label>
				<input id="q2" type="text" value="$180,000" />
				<label for="q3">How did you hear about us?</label>
				<select id="q3">
					<option value="">Select...</option>
					<option value="LinkedIn" selected>LinkedIn</option>
				</select>
			</form>
		`;

		const summary = distillDom(env.doc, "https://boards.greenhouse.io/acmecorp/jobs/1");
		const tracker = createSessionAnswerTracker();

		for (const field of summary.fields) {
			tracker.recordEdit(field, field.currentValue, { company: "Acme Corp" });
		}
		expect(tracker.getTrackedCount()).toBe(3);

		// Simulate user refining q1 before submit without another recordEdit call
		(env.doc.getElementById("q1") as HTMLInputElement).value = "7";

		const drained = tracker.drainEligibleItems(env.doc, "Acme Corp");
		expect(drained).toHaveLength(3);
		expect(drained.map((i) => [i.label, i.answerValue, i.fieldType])).toEqual([
			["Years of TypeScript experience", "7", "text"],
			["Desired annual salary", "$180,000", "text"],
			["How did you hear about us?", "LinkedIn", "select"],
		]);

		// Second drain (e.g. duplicate submit/confirmation trigger) is a no-op
		expect(tracker.drainEligibleItems(env.doc, "Acme Corp")).toHaveLength(0);
	});

	test("retains edited answers from unmounted multi-step SPA steps until final submit", () => {
		const env = setupDomGlobals();
		activeCleanup = env.cleanup;

		env.doc.body.innerHTML = `
			<form id="step-1">
				<label for="s1">Earliest start date</label>
				<input id="s1" type="text" value="2 weeks notice" />
			</form>
		`;
		const step1Summary = distillDom(env.doc, "https://acme.wd5.myworkdayjobs.com/apply");
		const tracker = createSessionAnswerTracker();
		const s1Field = step1Summary.fields[0];
		expect(s1Field).toBeDefined();
		if (s1Field) {
			tracker.recordEdit(s1Field, "2 weeks notice", { company: "Acme" });
		}

		// Transition to Step 2: Step 1 DOM unmounts
		env.doc.body.innerHTML = `
			<form id="step-2">
				<label for="s2">Are you willing to relocate?</label>
				<input id="s2" type="text" value="Yes" />
			</form>
		`;
		const step2Summary = distillDom(env.doc, "https://acme.wd5.myworkdayjobs.com/apply");
		const s2Field = step2Summary.fields[0];
		expect(s2Field).toBeDefined();
		if (s2Field) {
			tracker.recordEdit(s2Field, "Yes", { company: "Acme" });
		}

		const drained = tracker.drainEligibleItems(env.doc, "Acme");
		expect(drained).toHaveLength(2);
		expect(drained.map((i) => i.answerValue)).toEqual(["2 weeks notice", "Yes"]);
	});

	test("filters out standard profile fields, file inputs, password inputs, empty values, and company-specific answers", () => {
		const env = setupDomGlobals();
		activeCleanup = env.cleanup;

		const pwInput = env.doc.createElement("input");
		pwInput.type = "password";

		const firstName = DetectedFieldSchema.parse({
			fieldId: "f1",
			label: "First Name *",
			kind: "text",
		});
		const fileField = DetectedFieldSchema.parse({
			fieldId: "f2",
			label: "Portfolio PDF",
			kind: "file",
		});
		const pwField = DetectedFieldSchema.parse({
			fieldId: "f3",
			label: "Account Secret",
			kind: "text",
		});
		const companyLabelField = DetectedFieldSchema.parse({
			fieldId: "f4",
			label: "Why do you want to join Acme Corp?",
			kind: "textarea",
		});
		const companyAnswerField = DetectedFieldSchema.parse({
			fieldId: "f5",
			label: "Why are you excited about this role?",
			kind: "textarea",
		});
		const genericCustomField = DetectedFieldSchema.parse({
			fieldId: "f6",
			label: "Notice period",
			kind: "text",
		});

		expect(isAutoSaveEligibleField(firstName, "Alex", { company: "Acme Corp" })).toBe(false);
		expect(isAutoSaveEligibleField(fileField, "resume.pdf", { company: "Acme Corp" })).toBe(false);
		expect(
			isAutoSaveEligibleField(pwField, "super-secret", {
				company: "Acme Corp",
				element: pwInput,
			}),
		).toBe(false);
		expect(isAutoSaveEligibleField(genericCustomField, "   ", { company: "Acme Corp" })).toBe(
			false,
		);
		expect(
			isAutoSaveEligibleField(companyLabelField, "Great engineering culture", {
				company: "Acme Corp",
			}),
		).toBe(false);
		expect(
			isAutoSaveEligibleField(companyAnswerField, "I love Acme Corp products!", {
				company: "Acme Corp",
			}),
		).toBe(false);
		expect(isAutoSaveEligibleField(genericCustomField, "2 weeks", { company: "Acme Corp" })).toBe(
			true,
		);
		expect(mentionsCompany("I admire acme corp", "Acme Corp")).toBe(true);
		expect(mentionsCompany("Short", "AI")).toBe(false);
	});

	test("detects submit buttons while ignoring multi-step navigation buttons including input[type=submit]", () => {
		const env = setupDomGlobals();
		activeCleanup = env.cleanup;

		env.doc.body.innerHTML = `
			<button id="b-submit" type="submit">Submit Application</button>
			<input id="i-submit" type="submit" value="Apply Now" />
			<input id="i-next" type="submit" value="Next" />
			<input id="i-continue" type="submit" value="Save and Continue" />
			<button id="b-spa" type="button">Complete Application</button>
			<button id="b-next" type="submit">Save and Continue</button>
			<button id="b-back" type="button">Back</button>
		`;

		expect(isSubmitButtonElement(env.doc.getElementById("b-submit"))).toBe(true);
		expect(isSubmitButtonElement(env.doc.getElementById("i-submit"))).toBe(true);
		expect(isSubmitButtonElement(env.doc.getElementById("i-next"))).toBe(false);
		expect(isSubmitButtonElement(env.doc.getElementById("i-continue"))).toBe(false);
		expect(isSubmitButtonElement(env.doc.getElementById("b-spa"))).toBe(true);
		expect(isSubmitButtonElement(env.doc.getElementById("b-next"))).toBe(false);
		expect(isSubmitButtonElement(env.doc.getElementById("b-back"))).toBe(false);
	});

	test("blocks PII, ephemeral labels, date inputs, sensitive autocomplete tokens, and unchecked checkboxes", () => {
		const env = setupDomGlobals();
		activeCleanup = env.cleanup;

		const blockedLabels = [
			"Social Security Number",
			"SSN (Last 4)",
			"Date of Birth",
			"Passport Number",
			"One-Time Passcode",
			"Verification Code",
			"OTP",
			"Applicant Signature",
			"Today's Date",
			"Date Signed",
		];
		for (const label of blockedLabels) {
			const field = DetectedFieldSchema.parse({ fieldId: label, label, kind: "text" });
			expect(isAutoSaveEligibleField(field, "12345", { company: "Acme Corp" })).toBe(false);
		}

		// Date field kind is always rejected
		const dateField = DetectedFieldSchema.parse({
			fieldId: "d1",
			label: "Available start",
			kind: "date",
		});
		expect(isAutoSaveEligibleField(dateField, "2026-06-01", { company: "Acme Corp" })).toBe(false);

		// Sensitive autocomplete tokens are rejected
		for (const token of ["one-time-code", "bday", "cc-number", "shipping postal-code"]) {
			const input = env.doc.createElement("input");
			input.setAttribute("autocomplete", token);
			const field = DetectedFieldSchema.parse({
				fieldId: `ac-${token}`,
				label: "Custom Prompt",
				kind: "text",
			});
			expect(
				isAutoSaveEligibleField(field, "94107", { company: "Acme Corp", element: input }),
			).toBe(false);
		}

		// Unchecked checkboxes reading as "No" or "false" are rejected, while checked "Yes" is allowed
		const checkboxField = DetectedFieldSchema.parse({
			fieldId: "cb1",
			label: "Willing to travel up to 25%",
			kind: "checkbox",
		});
		const uncheckedBox = env.doc.createElement("input");
		uncheckedBox.type = "checkbox";
		uncheckedBox.checked = false;
		const checkedBox = env.doc.createElement("input");
		checkedBox.type = "checkbox";
		checkedBox.checked = true;

		expect(isAutoSaveEligibleField(checkboxField, "No", { company: "Acme Corp" })).toBe(false);
		expect(isAutoSaveEligibleField(checkboxField, "false", { company: "Acme Corp" })).toBe(false);
		expect(
			isAutoSaveEligibleField(checkboxField, "Yes", {
				company: "Acme Corp",
				element: uncheckedBox,
			}),
		).toBe(false);
		expect(
			isAutoSaveEligibleField(checkboxField, "Yes", {
				company: "Acme Corp",
				element: checkedBox,
			}),
		).toBe(true);
	});

	test("blocks prefixed profile labels and zip/postal codes while keeping valid custom 'What is your...' questions", () => {
		const blockedProfileLabels = [
			"Your Full Name",
			"Preferred First Name",
			"Legal Last Name",
			"Current Address",
			"Zip Code",
			"Postal Code",
			"Your Email Address",
			"Work Phone Number",
		];
		for (const label of blockedProfileLabels) {
			const field = DetectedFieldSchema.parse({ fieldId: label, label, kind: "text" });
			expect(isAutoSaveEligibleField(field, "Sample Value", { company: "Acme Corp" })).toBe(false);
		}

		const allowedCustomLabels = [
			"What is your notice period?",
			"What is your desired salary?",
			"Are you willing to relocate?",
			"How did you hear about us?",
		];
		for (const label of allowedCustomLabels) {
			const field = DetectedFieldSchema.parse({ fieldId: label, label, kind: "text" });
			expect(isAutoSaveEligibleField(field, "2 weeks", { company: "Acme Corp" })).toBe(true);
		}
	});

	test("skips company-specific essay prompts and long textareas when company is empty, and derives fallback company from URL or referrer", () => {
		const essayPrompts = [
			"Why do you want to work here?",
			"Why do you want to join our team?",
			"Why are you excited about this role?",
			"What excites you about our mission?",
		];
		for (const label of essayPrompts) {
			const field = DetectedFieldSchema.parse({ fieldId: label, label, kind: "textarea" });
			expect(isAutoSaveEligibleField(field, "Great mission and team.", { company: "" })).toBe(
				false,
			);
		}

		const longEssayField = DetectedFieldSchema.parse({
			fieldId: "essay-1",
			label: "Additional notes",
			kind: "textarea",
		});
		const longText = "A".repeat(140);
		expect(isAutoSaveEligibleField(longEssayField, longText, { company: "" })).toBe(false);
		expect(isAutoSaveEligibleField(longEssayField, "Open to hybrid", { company: "" })).toBe(true);
		expect(isAutoSaveEligibleField(longEssayField, longText, { company: "Acme Corp" })).toBe(true);

		expect(
			deriveFallbackCompanyName(
				"https://boards.greenhouse.io/embed/job_app?for=acmecorp&token=123",
			),
		).toBe("acmecorp");
		expect(deriveFallbackCompanyName("https://jobs.lever.co/stripe/abc-123")).toBe("stripe");
		expect(deriveFallbackCompanyName("https://acme-corp.wd5.myworkdayjobs.com/en-US/jobs")).toBe(
			"acme corp",
		);
		expect(
			deriveFallbackCompanyName(
				"https://embed.example-ats.com/apply",
				"https://careers.acmecorp.com/jobs/42",
			),
		).toBe("acmecorp");
		expect(
			deriveFallbackCompanyName("https://embed.example-ats.com/apply", "https://www.google.com/"),
		).toBe("");
	});

	test("content script guards submit flushes with checkValidity() and scopes fieldset/datepicker click attribution", async () => {
		const env = setupDomGlobals("https://boards.greenhouse.io/embed/job_app?for=acmecorp");
		activeCleanup = env.cleanup;
		const mem = createMemoryChromeStorage();
		const sentMessages: unknown[] = [];

		Object.assign(globalThis, {
			chrome: {
				storage: {
					local: mem.area,
					session: mem.area,
					onChanged: { addListener: () => {}, removeListener: () => {} },
				},
				runtime: {
					id: "test-ext-id",
					onMessage: { addListener: () => {} },
					sendMessage: async (msg: unknown) => {
						sentMessages.push(msg);
						return { ok: true };
					},
				},
			},
		});

		await localStore.setSettings(
			ExtensionSettingsSchema.parse({ showOverlay: false, autoSaveAnswers: true }),
		);

		env.doc.body.innerHTML = `
			<form id="app-form">
				<label for="required_q">Required field</label>
				<input id="required_q" name="required_q" type="text" required value="" />

				<label for="notice_q">Notice period</label>
				<input id="notice_q" name="notice_q" type="text" value="2 weeks" />

				<fieldset id="fs">
					<legend>Work Preferences</legend>
					<div id="fs-empty">Blank area</div>
					<label for="reloc_yes">Yes</label>
					<input id="reloc_yes" type="radio" name="relocate" value="Yes" checked />
				</fieldset>

				<input id="next_btn" type="submit" value="Next" />
				<button id="submit_btn" type="submit">Submit Application</button>
			</form>
		`;

		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();
		await new Promise((r) => setTimeout(r, 20));

		// Clicking blank area inside <fieldset> must NOT attribute an edit to the radio input
		const fsEmpty = env.doc.getElementById("fs-empty");
		const blankClick = new env.win.MouseEvent("click", { bubbles: true });
		Object.defineProperty(blankClick, "isTrusted", { value: true });
		fsEmpty?.dispatchEvent(blankClick as unknown as Event);

		// User edits notice_q
		const noticeInput = env.doc.getElementById("notice_q") as HTMLInputElement;
		noticeInput.value = "3 weeks";
		const inputEvt = new env.win.Event("input", { bubbles: true });
		Object.defineProperty(inputEvt, "isTrusted", { value: true });
		noticeInput.dispatchEvent(inputEvt as unknown as Event);

		// Clicking <input type="submit" value="Next"> must NOT flush
		const nextBtn = env.doc.getElementById("next_btn");
		const nextClick = new env.win.MouseEvent("click", { bubbles: true });
		Object.defineProperty(nextClick, "isTrusted", { value: true });
		nextBtn?.dispatchEvent(nextClick as unknown as Event);
		expect(
			sentMessages.filter((m) => (m as { type?: string })?.type === "SAVE_DICTIONARY_BATCH"),
		).toHaveLength(0);

		// Clicking submit while required_q is empty (form invalid) must NOT flush
		const submitBtn = env.doc.getElementById("submit_btn");
		const invalidSubmitClick = new env.win.MouseEvent("click", { bubbles: true });
		Object.defineProperty(invalidSubmitClick, "isTrusted", { value: true });
		submitBtn?.dispatchEvent(invalidSubmitClick as unknown as Event);
		expect(
			sentMessages.filter((m) => (m as { type?: string })?.type === "SAVE_DICTIONARY_BATCH"),
		).toHaveLength(0);

		// Fill required_q so form becomes valid, then click submit -> flushes only notice_q (not the radio)
		const reqInput = env.doc.getElementById("required_q") as HTMLInputElement;
		reqInput.value = "Filled";
		const validSubmitClick = new env.win.MouseEvent("click", { bubbles: true });
		Object.defineProperty(validSubmitClick, "isTrusted", { value: true });
		submitBtn?.dispatchEvent(validSubmitClick as unknown as Event);

		const batchMsgs = sentMessages.filter(
			(m): m is SaveDictionaryBatchMessage =>
				(m as { type?: string })?.type === "SAVE_DICTIONARY_BATCH",
		);
		expect(batchMsgs).toHaveLength(1);
		expect(batchMsgs[0]?.items.map((i) => i.label)).toEqual(["Notice period"]);
		expect(batchMsgs[0]?.items[0]?.answerValue).toBe("3 weeks");
	});

	test("content script records manual ARIA checkbox clicks, label clicks, and Space/Enter toggles for session auto-save", async () => {
		const env = setupDomGlobals("https://boards.greenhouse.io/embed/job_app?for=acmecorp");
		activeCleanup = env.cleanup;
		const mem = createMemoryChromeStorage();
		const sentMessages: unknown[] = [];

		Object.assign(globalThis, {
			chrome: {
				storage: {
					local: mem.area,
					session: mem.area,
					onChanged: { addListener: () => {}, removeListener: () => {} },
				},
				runtime: {
					id: "test-ext-id",
					onMessage: { addListener: () => {} },
					sendMessage: async (msg: unknown) => {
						sentMessages.push(msg);
						return { ok: true };
					},
				},
			},
		});

		await localStore.setSettings(
			ExtensionSettingsSchema.parse({ showOverlay: false, autoSaveAnswers: true }),
		);

		env.doc.body.innerHTML = `
			<form id="aria-autosave-form">
				<div
					id="cb_click"
					role="checkbox"
					aria-checked="false"
					aria-label="Willing to travel up to 25%"
					tabindex="0"
				></div>

				<label id="cb_label_for" for="cb_from_label">Open to hybrid schedule</label>
				<div
					id="cb_from_label"
					role="checkbox"
					aria-checked="false"
					tabindex="0"
				></div>

				<div
					id="cb_space"
					role="checkbox"
					aria-checked="false"
					aria-label="Have active security clearance"
					tabindex="0"
				></div>

				<div
					id="cb_enter"
					role="checkbox"
					aria-checked="false"
					aria-label="Comfortable with on-call rotation"
					tabindex="0"
				></div>

				<div
					id="cb_disabled"
					role="checkbox"
					aria-checked="false"
					aria-disabled="true"
					aria-label="Disabled preference option"
					tabindex="0"
				></div>

				<div
					id="cb_unchecked"
					role="checkbox"
					aria-checked="true"
					aria-label="Prefer weekend shifts"
					tabindex="0"
				></div>

				<div
					id="cb_native_wrapper"
					role="checkbox"
					aria-checked="true"
					aria-label="Open to international relocation"
				>
					<input id="native_wrapped_cb" type="checkbox" checked />
				</div>

				<button id="submit_aria_btn" type="submit">Submit Application</button>
			</form>
		`;

		const toggleChecked = (el: HTMLElement) => {
			const next = el.getAttribute("aria-checked") === "true" ? "false" : "true";
			el.setAttribute("aria-checked", next);
		};

		const cbClick = env.doc.getElementById("cb_click") as HTMLElement;
		const cbLabelFor = env.doc.getElementById("cb_label_for") as HTMLLabelElement;
		const cbFromLabel = env.doc.getElementById("cb_from_label") as HTMLElement;
		const cbSpace = env.doc.getElementById("cb_space") as HTMLElement;
		const cbEnter = env.doc.getElementById("cb_enter") as HTMLElement;
		const cbDisabled = env.doc.getElementById("cb_disabled") as HTMLElement;
		const cbUnchecked = env.doc.getElementById("cb_unchecked") as HTMLElement;
		const cbNativeWrapper = env.doc.getElementById("cb_native_wrapper") as HTMLElement;

		// Bubble-phase handlers run AFTER content.ts capture-phase listeners to verify deferRefresh
		cbClick.addEventListener("click", () => toggleChecked(cbClick));
		cbLabelFor.addEventListener("click", () => toggleChecked(cbFromLabel));
		cbSpace.addEventListener("keydown", (e) => {
			if ((e as KeyboardEvent).key === " ") toggleChecked(cbSpace);
		});
		cbEnter.addEventListener("keydown", (e) => {
			if ((e as KeyboardEvent).key === "Enter") toggleChecked(cbEnter);
		});
		cbUnchecked.addEventListener("click", () => toggleChecked(cbUnchecked));

		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();
		await new Promise((r) => setTimeout(r, 20));

		const dispatchClick = (el: HTMLElement) => {
			const ev = new env.win.MouseEvent("click", { bubbles: true });
			Object.defineProperty(ev, "isTrusted", { value: true });
			el.dispatchEvent(ev as unknown as Event);
		};
		const dispatchKey = (el: HTMLElement, key: string) => {
			const ev = new env.win.KeyboardEvent("keydown", { key, bubbles: true });
			Object.defineProperty(ev, "isTrusted", { value: true });
			el.dispatchEvent(ev as unknown as Event);
		};

		dispatchClick(cbClick);
		dispatchClick(cbLabelFor);
		dispatchKey(cbSpace, " ");
		dispatchKey(cbEnter, "Enter");
		dispatchClick(cbDisabled);
		dispatchClick(cbUnchecked);
		// Clicking a [role="checkbox"] wrapper that contains a native checkbox must be skipped
		// by the ARIA click/keydown path (preventing duplicate tracking alongside native change)
		dispatchClick(cbNativeWrapper);
		dispatchKey(cbNativeWrapper, " ");

		// Allow deferred refreshFieldValue(0ms) timers to read post-toggle aria-checked state
		await new Promise((r) => setTimeout(r, 25));

		const submitBtn = env.doc.getElementById("submit_aria_btn") as HTMLElement;
		dispatchClick(submitBtn);

		const batchMsgs = sentMessages.filter(
			(m): m is SaveDictionaryBatchMessage =>
				(m as { type?: string })?.type === "SAVE_DICTIONARY_BATCH",
		);
		expect(batchMsgs).toHaveLength(1);
		const savedItems = batchMsgs[0]?.items ?? [];
		expect(savedItems.map((i) => [i.label, i.answerValue, i.fieldType])).toEqual([
			["Willing to travel up to 25%", "Yes", "checkbox"],
			["Open to hybrid schedule", "Yes", "checkbox"],
			["Have active security clearance", "Yes", "checkbox"],
			["Comfortable with on-call rotation", "Yes", "checkbox"],
		]);
	});
});

describe("background batch save, undo, and usageCount increment", () => {
	test("batch save is non-destructive by default, supports explicit overwriteExisting, persists undo in session storage, preserves usageCount, and reverts on Undo", async () => {
		const env = setupDomGlobals();
		activeCleanup = env.cleanup;
		const mem = createMemoryChromeStorage();

		Object.assign(globalThis, {
			chrome: {
				storage: { local: mem.area, session: mem.area },
				runtime: { onInstalled: { addListener: () => {} }, onMessage: { addListener: () => {} } },
				tabs: { onUpdated: { addListener: () => {} }, onRemoved: { addListener: () => {} } },
				alarms: { onAlarm: { addListener: () => {} } },
				commands: { onCommand: { addListener: () => {} } },
				sidePanel: { setPanelBehavior: async () => {} },
				action: {
					setBadgeText: async () => {},
					setBadgeBackgroundColor: async () => {},
				},
			},
		});

		const {
			handleBackgroundMessage,
			handleIncrementDictionaryUsage,
			handleSaveDictionaryBatch,
			handleUndoDictionaryBatch,
		} = await import("../../src/entrypoints/background");

		// Pre-seed an existing curated entry with usageCount: 4
		const existingEntry: DictionaryEntry = {
			id: "existing-1",
			normalizedLabel: "notice period",
			keywords: ["notice", "period"],
			answerValue: "2 weeks",
			fieldType: "text",
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
			usageCount: 4,
		};
		await localStore.setDictionary({ schemaVersion: SCHEMA_VERSION, entries: [existingEntry] });

		let setDictCalls = 0;
		const origSetDict = localStore.setDictionary;
		localStore.setDictionary = async (val) => {
			setDictCalls += 1;
			return origSetDict(val);
		};

		try {
			// Default batch save skips overwriting existing curated entry and only creates new entries
			const batchMsg: SaveDictionaryBatchMessage = {
				type: "SAVE_DICTIONARY_BATCH",
				items: [
					{ label: "Notice Period *", answerValue: "3 weeks", fieldType: "text", keywords: [] },
					{ label: "Desired Salary", answerValue: "$185,000", fieldType: "text", keywords: [] },
					{ label: "Willing to relocate?", answerValue: "Yes", fieldType: "select", keywords: [] },
				],
			};
			expect(PipoMessageSchema.safeParse(batchMsg).success).toBe(true);

			const res = await handleSaveDictionaryBatch(batchMsg);
			expect(res.ok).toBe(true);
			expect(res.createdCount).toBe(2);
			expect(res.updatedCount).toBe(0);
			expect(res.savedCount).toBe(2);
			expect(setDictCalls).toBe(1);

			const afterSave = await localStore.getDictionary();
			expect(afterSave.entries).toHaveLength(3);
			const preserved = afterSave.entries.find((e) => e.id === "existing-1");
			expect(preserved?.answerValue).toBe("2 weeks");
			expect(preserved?.usageCount).toBe(4);

			// Latest undoItems are persisted in chrome.storage.session for post-navigation recovery
			const sessionUndo = (await mem.area.get(LAST_AUTO_SAVE_UNDO_KEY))[LAST_AUTO_SAVE_UNDO_KEY] as
				| { undoItems: unknown[]; savedCount: number; tabId?: number }
				| undefined;
			expect(sessionUndo?.savedCount).toBe(2);
			expect(sessionUndo?.undoItems).toHaveLength(2);

			// Undo reverts created entries in 1 write and clears session undo state
			setDictCalls = 0;
			const undoMsg: UndoDictionaryBatchMessage = {
				type: "UNDO_DICTIONARY_BATCH",
				undoItems: res.undoItems,
			};
			expect(PipoMessageSchema.safeParse(undoMsg).success).toBe(true);

			const undoRes = await handleUndoDictionaryBatch(undoMsg);
			expect(undoRes.ok).toBe(true);
			expect(undoRes.revertedCount).toBe(2);
			expect(setDictCalls).toBe(1);
			expect(
				(await mem.area.get(LAST_AUTO_SAVE_UNDO_KEY))[LAST_AUTO_SAVE_UNDO_KEY],
			).toBeUndefined();

			// Triggering Undo a second time fails closed without touching localStore
			setDictCalls = 0;
			const secondUndoRes = await handleUndoDictionaryBatch(undoMsg);
			expect(secondUndoRes).toEqual({ ok: false, revertedCount: 0 });
			expect(setDictCalls).toBe(0);

			const afterUndo = await localStore.getDictionary();
			expect(afterUndo.entries).toHaveLength(1);
			expect(afterUndo.entries[0]?.id).toBe("existing-1");
			expect(afterUndo.entries[0]?.answerValue).toBe("2 weeks");
			expect(afterUndo.entries[0]?.usageCount).toBe(4);

			// Explicit overwriteExisting: true updates existing entry, records sender tabId, preserves usageCount, and reverts on Undo
			const tabSender = {
				tab: { id: 77, url: "https://boards.greenhouse.io/acmecorp/jobs/1" } as chrome.tabs.Tab,
				url: "https://boards.greenhouse.io/acmecorp/jobs/1",
				frameId: 0,
			} as chrome.runtime.MessageSender;
			setDictCalls = 0;
			const overwriteRes = await handleSaveDictionaryBatch(
				{
					...batchMsg,
					overwriteExisting: true,
				},
				tabSender,
			);
			expect(overwriteRes.createdCount).toBe(2);
			expect(overwriteRes.updatedCount).toBe(1);
			expect(overwriteRes.savedCount).toBe(3);
			expect(setDictCalls).toBe(1);
			expect(
				(
					(await mem.area.get(LAST_AUTO_SAVE_UNDO_KEY))[LAST_AUTO_SAVE_UNDO_KEY] as
						| { tabId?: number }
						| undefined
				)?.tabId,
			).toBe(77);

			const afterOverwrite = await localStore.getDictionary();
			const updated = afterOverwrite.entries.find((e) => e.id === "existing-1");
			expect(updated?.answerValue).toBe("3 weeks");
			expect(updated?.usageCount).toBe(4);

			const revertOverwriteRes = await handleUndoDictionaryBatch(
				{
					type: "UNDO_DICTIONARY_BATCH",
					undoItems: overwriteRes.undoItems,
				},
				tabSender,
			);
			expect(revertOverwriteRes.ok).toBe(true);
			expect(revertOverwriteRes.revertedCount).toBe(3);
			const afterRevertOverwrite = await localStore.getDictionary();
			expect(afterRevertOverwrite.entries).toHaveLength(1);
			expect(afterRevertOverwrite.entries[0]?.answerValue).toBe("2 weeks");
			expect(afterRevertOverwrite.entries[0]?.usageCount).toBe(4);

			// Direct usage count increment
			const incRes = await handleIncrementDictionaryUsage(["existing-1", "existing-1"]);
			expect(incRes.ok).toBe(true);
			expect(incRes.incrementedCount).toBe(1);
			const afterInc = await localStore.getDictionary();
			expect(afterInc.entries[0]?.usageCount).toBe(5);

			// FILL_COMPLETE message via handleBackgroundMessage increments usageCount
			await new Promise<void>((resolve) => {
				handleBackgroundMessage(
					{
						type: "FILL_COMPLETE",
						tabId: 1,
						frameId: 0,
						filledCount: 1,
						totalCount: 1,
						missingFields: [],
						matchedDictionaryEntryIds: ["existing-1"],
						cancelled: false,
						hasCaptcha: false,
					},
					{ tab: { id: 1 } } as chrome.runtime.MessageSender,
					() => resolve(),
				);
			});
			const afterFillComplete = await localStore.getDictionary();
			expect(afterFillComplete.entries[0]?.usageCount).toBe(6);
		} finally {
			localStore.setDictionary = origSetDict;
			await localStore.setDictionary({ schemaVersion: SCHEMA_VERSION, entries: [] });
		}
	});
});

describe("fillForm dictionary usage tracking and DictionaryRow display", () => {
	test("records matchedDictionaryEntryIds on fillForm and displays incremented Used N× in DictionaryRow", async () => {
		const env = setupDomGlobals();
		activeCleanup = env.cleanup;

		env.doc.body.innerHTML = `
			<form>
				<label for="custom_q">What is your notice period?</label>
				<input id="custom_q" name="notice_period" type="text" />
			</form>
		`;

		const dictEntry: DictionaryEntry = {
			id: "dict-notice-1",
			normalizedLabel: "what is your notice period",
			keywords: ["notice", "period"],
			answerValue: "2 weeks",
			fieldType: "text",
			createdAt: "2026-01-01T00:00:00.000Z",
			usageCount: 0,
		};

		const result = await fillForm(env.doc, "https://boards.greenhouse.io/acmecorp/jobs/1", {
			profile: CandidateProfileSchema.parse({}),
			dictionary: [dictEntry],
			delayRangeMs: [0, 0],
			applyHighlights: false,
			scrollToFirstMissing: false,
		});

		expect(result.filledCount).toBe(1);
		expect(result.matchedDictionaryEntryIds).toEqual(["dict-notice-1"]);

		// Render DictionaryRow with incremented usageCount
		const { createRoot } = await import("react-dom/client");
		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container);
		const updatedEntry: DictionaryEntry = { ...dictEntry, usageCount: dictEntry.usageCount + 1 };

		await act(async () => {
			root.render(<DictionaryRow entry={updatedEntry} onSave={() => {}} onDelete={() => {}} />);
		});

		expect(container.textContent).toContain("Used 1×");

		await act(async () => {
			root.unmount();
		});
	});
});

describe("autoSaveAnswers setting and ContentOverlayController save toast", () => {
	test("autoSaveAnswers defaults to false (opt-in), toggles in SettingsView, and overlay save toast triggers Undo", async () => {
		const env = setupDomGlobals();
		activeCleanup = env.cleanup;
		const mem = createMemoryChromeStorage();

		Object.assign(globalThis, {
			chrome: {
				storage: {
					local: mem.area,
					onChanged: { addListener: () => {}, removeListener: () => {} },
				},
			},
		});

		const defaults = ExtensionSettingsSchema.parse({});
		expect(defaults.autoSaveAnswers).toBe(false);

		const { createRoot } = await import("react-dom/client");
		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container);
		let latestSettings = defaults;

		await act(async () => {
			root.render(
				<SettingsView
					settings={latestSettings}
					onSettingsChange={(next) => {
						latestSettings = next;
					}}
					onDataReloaded={async () => {}}
					quarantines={[]}
				/>,
			);
		});

		expect(container.textContent).toContain("Auto-save custom answers on submit");

		// Find the auto-save switch (3rd switch in Appearance & Behavior)
		const switches = Array.from(
			container.querySelectorAll<HTMLButtonElement>('button[role="switch"]'),
		);
		const autoSaveSwitch = switches[2];
		expect(autoSaveSwitch).toBeDefined();
		expect(autoSaveSwitch?.getAttribute("aria-checked")).toBe("false");

		await act(async () => {
			autoSaveSwitch?.click();
		});

		expect(latestSettings.autoSaveAnswers).toBe(true);

		await act(async () => {
			root.unmount();
		});

		// Verify ContentOverlayController.showSaveToast works even when pill is hidden
		const { ContentOverlayController, OVERLAY_HOST_ID } = await import(
			"../../src/entrypoints/contentOverlay"
		);
		const captured: { shadow: ShadowRoot | null } = { shadow: null };
		const origAttachShadow = env.win.HTMLElement.prototype.attachShadow;
		env.win.HTMLElement.prototype.attachShadow = function (init: ShadowRootInit) {
			const result = origAttachShadow.call(this, init);
			captured.shadow = result as unknown as ShadowRoot;
			return result;
		};
		const controller = new ContentOverlayController({
			onJumpToField: () => {},
		});
		let undoCalled = false;

		await act(async () => {
			controller.showSaveToast("Saved 2 custom answers to Dictionary", {
				durationMs: 0,
				onUndo: () => {
					undoCalled = true;
				},
			});
		});

		const host = env.doc.getElementById(OVERLAY_HOST_ID);
		expect(host).not.toBeNull();
		expect(host?.shadowRoot).toBeNull();
		const toast = captured.shadow?.querySelector('[data-testid="pipo-save-toast"]');
		expect(toast).not.toBeNull();
		expect(toast?.textContent).toContain("Saved 2 custom answers to Dictionary");

		const undoBtn = Array.from(toast?.querySelectorAll("button") ?? []).find(
			(b) => b.textContent?.trim() === "Undo",
		);
		expect(undoBtn).toBeDefined();

		await act(async () => {
			const clickEvent = new env.win.MouseEvent("click", { bubbles: true, cancelable: true });
			Object.defineProperty(clickEvent, "isTrusted", { value: true });
			undoBtn?.dispatchEvent(clickEvent as unknown as Event);
		});
		expect(undoCalled).toBe(true);

		await act(async () => {
			controller.unmount();
		});
	});

	test("excludes Workday work and education repeater inputs and repeater profile labels from auto-save while keeping standalone custom questions", () => {
		const env = setupDomGlobals("https://acme.wd5.myworkdayjobs.com/en-US/jobs/apply");
		activeCleanup = env.cleanup;

		env.doc.body.innerHTML = `
			<div data-automation-id="workdayApplication">
				<div data-automation-id="workExperience-1">
					<label for="workExperience-1--jobTitle">Job Title</label>
					<input id="workExperience-1--jobTitle" name="workExperience-1--jobTitle" data-automation-id="jobTitle" type="text" value="Staff Engineer" />
					<label for="workExperience-1--companyName">Company</label>
					<input id="workExperience-1--companyName" name="workExperience-1--companyName" data-automation-id="companyName" type="text" value="Beta Labs" />
					<label for="workExperience-1--location">Location</label>
					<input id="workExperience-1--location" name="workExperience-1--location" data-automation-id="location" type="text" value="New York, NY" />
					<label for="workExperience-1--roleDescription">Role Description</label>
					<textarea id="workExperience-1--roleDescription" name="workExperience-1--roleDescription" data-automation-id="roleDescription">Led platform architecture.</textarea>
					<label for="work-custom-supervisor">Reporting Manager</label>
					<input id="work-custom-supervisor" name="supervisor" type="text" value="Jane Doe" />
				</div>
				<div data-automation-id="education-1">
					<label for="education-1--school">School</label>
					<input id="education-1--school" name="education-1--school" data-automation-id="school" type="text" value="MIT" />
					<label for="education-1--degree">Degree</label>
					<input id="education-1--degree" name="education-1--degree" data-automation-id="degree" type="text" value="BS Computer Science" />
					<label for="education-1--fieldOfStudy">Field of Study</label>
					<input id="education-1--fieldOfStudy" name="education-1--fieldOfStudy" data-automation-id="fieldOfStudy" type="text" value="Computer Science" />
					<label for="education-1--gpa">GPA</label>
					<input id="education-1--gpa" name="education-1--gpa" data-automation-id="gpa" type="text" value="3.9" />
				</div>
				<div data-automation-id="screeningSection">
					<label for="q-sponsor">Will you now or in the future require visa sponsorship?</label>
					<input id="q-sponsor" name="sponsorship" type="text" value="No" />
					<label for="q-relocate">Are you willing to relocate?</label>
					<input id="q-relocate" name="relocate" type="text" value="Yes" />
					<label for="q-role">What interests you in a staff-level engineering role?</label>
					<input id="q-role" name="roleInterest" type="text" value="High-impact systems" />
				</div>
			</div>
		`;

		const summary = distillDom(env.doc, "https://acme.wd5.myworkdayjobs.com/en-US/jobs/apply");
		const tracker = createSessionAnswerTracker();

		const repeaterIds = new Set([
			"workExperience-1--jobTitle",
			"workExperience-1--companyName",
			"workExperience-1--location",
			"workExperience-1--roleDescription",
			"work-custom-supervisor",
			"education-1--school",
			"education-1--degree",
			"education-1--fieldOfStudy",
			"education-1--gpa",
		]);
		const standaloneIds = new Set(["q-sponsor", "q-relocate", "q-role"]);

		for (const field of summary.fields) {
			const el = env.doc.getElementById(field.id);
			if (repeaterIds.has(field.id)) {
				expect(
					isAutoSaveEligibleField(field, field.currentValue, {
						company: "Acme",
						element: el,
						adapter: workdayAdapter,
					}),
				).toBe(false);
				// Repeater profile labels (excluding custom-labeled supervisor) are also blocked without adapter
				if (field.id !== "work-custom-supervisor") {
					expect(
						isAutoSaveEligibleField(field, field.currentValue, {
							company: "Acme",
							element: el,
						}),
					).toBe(false);
				}
			} else if (standaloneIds.has(field.id)) {
				expect(
					isAutoSaveEligibleField(field, field.currentValue, {
						company: "Acme",
						element: el,
						adapter: workdayAdapter,
					}),
				).toBe(true);
			}

			tracker.recordEdit(field, field.currentValue, {
				company: "Acme",
				element: el,
				adapter: workdayAdapter,
			});
		}

		expect(tracker.getTrackedCount()).toBe(3);
		const drained = tracker.drainEligibleItems(env.doc, "Acme", workdayAdapter);
		expect(drained.map((item) => [item.label, item.answerValue])).toEqual([
			["Will you now or in the future require visa sponsorship?", "No"],
			["Are you willing to relocate?", "Yes"],
			["What interests you in a staff-level engineering role?", "High-impact systems"],
		]);
	});
});

import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import {
	FIELD_HIGHLIGHT_ATTR,
	applyFieldHighlights,
	ashbyAdapter,
	bamboohrAdapter,
	captureFieldSnapshot,
	clearFieldHighlightForElement,
	createCompositeComboboxDescriptor,
	createDeepDomScanContext,
	detectAdapter,
	detectCaptchaOrLoginWall,
	detectConfirmation,
	distillDom,
	extractCleanElementText,
	fillCombobox,
	fillForm,
	getVisibleText,
	greenhouseAdapter,
	icimsAdapter,
	isComboboxElement,
	leverAdapter,
	querySelectorInRoots,
	readComboboxValue,
	readFieldValue,
	readRadioGroupValue,
	replaceOrAttachFile,
	resolveHighlightTarget,
	ripplingAdapter,
	selectRadioOption,
	smartrecruitersAdapter,
	taleoAdapter,
	undoFillRun,
	watchForConfirmation,
	workableAdapter,
	workdayAdapter,
} from "../../src/core/engine";
import {
	findAttachmentContainer,
	getExplicitAttachmentChipNames,
	readComboboxRenderedValues,
} from "../../src/core/engine/domDistiller";
import { CandidateProfileSchema, ExtensionSettingsSchema } from "../../src/core/schema";
import { localStore } from "../../src/core/storage";

function makeProfile() {
	return CandidateProfileSchema.parse({
		personal: {
			firstName: "Ada",
			lastName: "Lovelace",
			fullName: "Ada Lovelace",
			email: "ada@example.com",
			phone: "+1-555-0100",
			location: "San Francisco, CA",
		},
		workAuthorization: {
			authorizedInUS: true,
			requiresSponsorship: false,
		},
	});
}

describe("Unified deep-DOM scan context & root-scoped radio indexing", () => {
	test("distillDom reports all shadow radio options, reads option 2+ after selectRadioOption, and fillForm does not downgrade to needs_manual", async () => {
		const url = "https://careers.acme.example/apply";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<div id="sponsorship-host"></div>
				</form>
			</body></html>
		`);
		win.document.close();

		const doc = win.document as unknown as Document;
		const host = doc.getElementById("sponsorship-host") as HTMLElement;
		const shadow = host.attachShadow({ mode: "open" });
		shadow.innerHTML = `
			<fieldset>
				<legend>Will you now or in the future require sponsorship? *</legend>
				<label for="spons-yes">Yes</label>
				<input id="spons-yes" type="radio" name="sponsorship" value="yes" required />
				<label for="spons-no">No</label>
				<input id="spons-no" type="radio" name="sponsorship" value="no" required />
				<label for="spons-maybe">Unsure</label>
				<input id="spons-maybe" type="radio" name="sponsorship" value="unsure" required />
			</fieldset>
		`;

		const initial = distillDom(doc, url);
		expect(initial.fieldCount).toBe(1);
		const radioField = initial.fields[0];
		expect(radioField?.kind).toBe("radio");
		expect(radioField?.options).toEqual(["Yes", "No", "Unsure"]);
		expect(radioField?.filled).toBe(false);

		const yesRadio = shadow.querySelector("#spons-yes") as HTMLInputElement;
		const noRadio = shadow.querySelector("#spons-no") as HTMLInputElement;

		const selected = selectRadioOption(doc, "sponsorship", "No", yesRadio);
		expect(selected).toBe("No");
		expect(noRadio.checked).toBe(true);

		const afterManualSelect = distillDom(doc, url);
		expect(afterManualSelect.fields[0]?.filled).toBe(true);
		expect(afterManualSelect.fields[0]?.currentValue).toBe("No");

		// Reset and verify full fillForm + post-fill distillDom audit
		noRadio.checked = false;
		const fillResult = await fillForm(doc, url, {
			profile: makeProfile(),
			delayRangeMs: [0, 0],
			applyHighlights: true,
			scrollToFirstMissing: false,
		});

		expect(noRadio.checked).toBe(true);
		expect(fillResult.filledCount).toBe(1);
		expect(fillResult.outcomes).toHaveLength(1);
		expect(fillResult.outcomes[0]?.status).toBe("filled");
		expect(fillResult.outcomes[0]?.attentionReason).toBeUndefined();
	});

	test("two separate open shadow roots sharing the same radio name emit two distinct fields and isolate fill/highlight/undo per tree root", () => {
		const url = "https://careers.acme.example/apply";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<div id="question-a"></div>
				<div id="question-b"></div>
			</body></html>
		`);
		win.document.close();

		const doc = win.document as unknown as Document;
		const hostA = doc.getElementById("question-a") as HTMLElement;
		const shadowA = hostA.attachShadow({ mode: "open" });
		shadowA.innerHTML = `
			<fieldset>
				<legend>Authorized to work in the US?</legend>
				<label for="opt-yes">Yes</label>
				<input id="opt-yes" type="radio" name="choice" value="yes" />
				<label for="opt-no">No</label>
				<input id="opt-no" type="radio" name="choice" value="no" />
			</fieldset>
		`;

		const hostB = doc.getElementById("question-b") as HTMLElement;
		const shadowB = hostB.attachShadow({ mode: "open" });
		shadowB.innerHTML = `
			<fieldset>
				<legend>Require visa sponsorship?</legend>
				<label for="opt-yes">Yes</label>
				<input id="opt-yes" type="radio" name="choice" value="yes" />
				<label for="opt-no">No</label>
				<input id="opt-no" type="radio" name="choice" value="no" />
			</fieldset>
		`;

		const summary = distillDom(doc, url);
		expect(summary.fieldCount).toBe(2);
		expect(summary.fields.map((f) => f.label)).toEqual([
			"Authorized to work in the US?",
			"Require visa sponsorship?",
		]);
		expect(summary.fields[0]?.options).toEqual(["Yes", "No"]);
		expect(summary.fields[1]?.options).toEqual(["Yes", "No"]);

		const radioAYes = shadowA.querySelector("#opt-yes") as HTMLInputElement;
		const radioANo = shadowA.querySelector("#opt-no") as HTMLInputElement;
		const radioBYes = shadowB.querySelector("#opt-yes") as HTMLInputElement;
		const radioBNo = shadowB.querySelector("#opt-no") as HTMLInputElement;

		// Pre-select Yes in group A, then capture snapshot for group B and select No in group B
		radioAYes.checked = true;
		const fieldA = summary.fields[0];
		const fieldB = summary.fields[1];
		expect(fieldA).toBeDefined();
		expect(fieldB).toBeDefined();
		if (!fieldA || !fieldB) throw new Error("Expected both radio fields");
		const snapB = captureFieldSnapshot(doc, fieldB, radioBYes);
		expect(snapB.previousCheckedRadioId).toBeNull();
		expect(snapB.previousCheckedRadioValue).toBeNull();

		expect(selectRadioOption(doc, "choice", "No", radioBYes)).toBe("No");
		expect(radioAYes.checked).toBe(true);
		expect(radioANo.checked).toBe(false);
		expect(radioBNo.checked).toBe(true);
		expect(readRadioGroupValue(radioAYes, doc)).toBe("Yes");
		expect(readRadioGroupValue(radioBYes, doc)).toBe("No");

		// Highlights cleared on group B must not clear group A
		applyFieldHighlights(doc, {
			filledSelectors: [fieldA.selector, fieldB.selector],
			missingSelectors: [],
		});
		expect(radioAYes.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("filled");
		expect(radioBYes.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("filled");
		clearFieldHighlightForElement(radioBNo);
		expect(radioBYes.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();
		expect(radioAYes.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("filled");

		// Undoing group B must not clear group A
		const undoRes = undoFillRun(doc, [snapB]);
		expect(undoRes.restoredCount).toBe(1);
		expect(radioBNo.checked).toBe(false);
		expect(radioAYes.checked).toBe(true);
	});

	test("detects shadow-hosted stylesheets and adoptedStyleSheets for ::after required markers", () => {
		const url = "https://careers.acme.example/apply";
		const win = new Window({ url });
		win.document.write(`<html><body><div id="host"></div></body></html>`);
		win.document.close();

		const doc = win.document as unknown as Document;
		const host = doc.getElementById("host") as HTMLElement;
		const shadow = host.attachShadow({ mode: "open" });
		shadow.innerHTML = `
			<style>.req-label::after { content: " *"; }</style>
			<label for="shadow-name" class="req-label">Full Name</label>
			<input id="shadow-name" type="text" name="fullName" />
		`;

		const originalGetComputedStyle = win.getComputedStyle.bind(win);
		(win as unknown as { getComputedStyle: typeof win.getComputedStyle }).getComputedStyle = ((
			el: Element,
			pseudo?: string | null,
		) => {
			if (pseudo === "::after" && el.classList.contains("req-label")) {
				return { content: '" *"' } as unknown as CSSStyleDeclaration;
			}
			return originalGetComputedStyle(
				el as unknown as Parameters<typeof originalGetComputedStyle>[0],
			);
		}) as unknown as typeof win.getComputedStyle;

		const summary = distillDom(doc, url);
		expect(summary.fields).toHaveLength(1);
		expect(summary.fields[0]?.required).toBe(true);

		// Also verify adoptedStyleSheets on a ShadowRoot without any <style>/<link> elements
		const win2 = new Window({ url });
		win2.document.write(`<html><body><div id="adopted-host"></div></body></html>`);
		win2.document.close();
		const doc2 = win2.document as unknown as Document;
		const adoptedShadow = (doc2.getElementById("adopted-host") as HTMLElement).attachShadow({
			mode: "open",
		});
		adoptedShadow.innerHTML = `
			<label for="adopted-email" class="req-label">Email</label>
			<input id="adopted-email" type="email" name="email" />
		`;
		const sheet = new win2.CSSStyleSheet();
		sheet.replaceSync('.req-label::after { content: "*"; }');
		Object.defineProperty(adoptedShadow, "adoptedStyleSheets", {
			configurable: true,
			value: [sheet],
		});
		const origComputed2 = win2.getComputedStyle.bind(win2);
		(win2 as unknown as { getComputedStyle: typeof win2.getComputedStyle }).getComputedStyle = ((
			el: Element,
			pseudo?: string | null,
		) => {
			if (pseudo === "::after" && el.classList.contains("req-label")) {
				return { content: '"*"' } as unknown as CSSStyleDeclaration;
			}
			return origComputed2(el as unknown as Parameters<typeof origComputed2>[0]);
		}) as unknown as typeof win2.getComputedStyle;
		const summary2 = distillDom(doc2, url);
		expect(summary2.fields).toHaveLength(1);
		expect(summary2.fields[0]?.required).toBe(true);
	});

	test("detectCaptchaOrLoginWall detects blocking shadow-hosted CAPTCHAs and login walls", () => {
		const cases: Array<{
			name: string;
			shadowHtml: string;
			expectedCaptcha: boolean;
			expectedLoginWall: boolean;
			expectedReason: string;
		}> = [
			{
				name: "reCAPTCHA",
				shadowHtml: `<iframe src="https://www.google.com/recaptcha/api2/anchor?k=abc"></iframe>`,
				expectedCaptcha: true,
				expectedLoginWall: false,
				expectedReason: "recaptcha",
			},
			{
				name: "hCaptcha",
				shadowHtml: `<div class="h-captcha" data-sitekey="123"></div>`,
				expectedCaptcha: true,
				expectedLoginWall: false,
				expectedReason: "hcaptcha",
			},
			{
				name: "Cloudflare Turnstile",
				shadowHtml: `<div class="cf-turnstile" data-sitekey="123"></div>`,
				expectedCaptcha: true,
				expectedLoginWall: false,
				expectedReason: "turnstile",
			},
			{
				name: "Password login wall",
				shadowHtml: `<h2>Sign in to continue</h2><input type="email" name="email" /><input type="password" name="password" />`,
				expectedCaptcha: false,
				expectedLoginWall: true,
				expectedReason: "login_wall",
			},
			{
				name: "OTP login wall",
				shadowHtml: `<h2>Enter verification code</h2><input type="text" autocomplete="one-time-code" name="otp" /><button type="submit">Verify</button>`,
				expectedCaptcha: false,
				expectedLoginWall: true,
				expectedReason: "passwordless_login_wall",
			},
			{
				name: "SSO login wall",
				shadowHtml: `<h2>Sign in to apply</h2><button type="button">Continue with Google</button>`,
				expectedCaptcha: false,
				expectedLoginWall: true,
				expectedReason: "passwordless_login_wall",
			},
		];

		for (const testCase of cases) {
			const win = new Window({ url: "https://careers.acme.example/apply" });
			win.document.write(`<html><body><div id="gate-host"></div></body></html>`);
			win.document.close();
			const doc = win.document as unknown as Document;
			const host = doc.getElementById("gate-host") as HTMLElement;
			const shadow = host.attachShadow({ mode: "open" });
			shadow.innerHTML = testCase.shadowHtml;

			const gate = detectCaptchaOrLoginWall(doc);
			expect(gate.gateSeverity).toBe("blocking");
			expect(gate.hasCaptcha).toBe(testCase.expectedCaptcha);
			expect(gate.hasLoginWall).toBe(testCase.expectedLoginWall);
			expect(gate.reasons).toContain(testCase.expectedReason);
		}
	});

	test("detectAdapter and ATS adapters detect shadow-hosted embeds and extract shadow JD/metadata on custom domains", () => {
		const url = "https://careers.acme.example/jobs/123";

		// 1. SmartRecruiters embed inside open shadow root
		{
			const win = new Window({ url });
			win.document.write(`<html><body><div id="embed"></div></body></html>`);
			win.document.close();
			const doc = win.document as unknown as Document;
			const shadow = (doc.getElementById("embed") as HTMLElement).attachShadow({ mode: "open" });
			shadow.innerHTML = `
				<h1 class="job-title">Senior Platform Engineer</h1>
				<span data-test="company-name">Acme Corp</span>
				<oc-application-form></oc-application-form>
			`;
			const adapter = detectAdapter(url, doc);
			expect(adapter.platform).toBe("smartrecruiters");
			const meta = adapter.extractMetadata(url, doc);
			expect(meta.role).toBe("Senior Platform Engineer");
			expect(meta.company).toBe("Acme Corp");
		}

		// 2. Workday embed inside open shadow root + shadow JD text + cross-shadow repeater context
		{
			const win = new Window({ url });
			win.document.write(`<html><body><div id="wd-embed"></div></body></html>`);
			win.document.close();
			const doc = win.document as unknown as Document;
			const outerShadow = (doc.getElementById("wd-embed") as HTMLElement).attachShadow({
				mode: "open",
			});
			outerShadow.innerHTML = `
				<div data-automation-id="workdayApplication">
					<h1 data-automation-id="jobPostingHeader">Principal Systems Engineer</h1>
					<div data-automation-id="jobPostingDescription"><div id="jd-inner"></div></div>
					<div data-automation-id="workExperienceSection">
						<div data-automation-id="workExperience-2" id="exp-host"></div>
					</div>
				</div>
			`;
			const jdShadow = (outerShadow.querySelector("#jd-inner") as HTMLElement).attachShadow({
				mode: "open",
			});
			jdShadow.innerHTML =
				"<p>Build distributed job-application tooling with TypeScript and Web Components across cloud services.</p>";

			const expHost = outerShadow.querySelector("#exp-host") as HTMLElement;
			const expShadow = expHost.attachShadow({ mode: "open" });
			expShadow.innerHTML = `
				<label for="loc-input">Location</label>
				<input id="loc-input" data-automation-id="location" type="text" />
			`;
			const locInput = expShadow.querySelector("#loc-input") as HTMLInputElement;

			const summary = distillDom(doc, url);
			expect(summary.atsPlatform).toBe("workday");
			expect(summary.role).toBe("Principal Systems Engineer");
			expect(summary.jobDescription).toContain("distributed job-application tooling");
			expect(
				extractCleanElementText(
					outerShadow.querySelector('[data-automation-id="jobPostingDescription"]'),
				),
			).toContain("distributed job-application tooling");

			const locField = summary.fields.find((f) => f.id === "loc-input");
			expect(locField).toBeDefined();
			if (!locField) throw new Error("Expected loc-input field");
			expect(workdayAdapter.resolveCanonicalKey(locField, locInput)).toBe("experienceLocation");
			expect(workdayAdapter.resolveRepeaterIndex?.(locField, locInput)).toBe(1);
		}

		// 3. All remaining non-generic adapters detect shadow-hosted DOM markers via shared scanContext
		const adapterMarkers: Array<{ adapter: typeof greenhouseAdapter; html: string }> = [
			{ adapter: greenhouseAdapter, html: `<form id="application_form"></form>` },
			{ adapter: leverAdapter, html: `<div class="posting-headline"><h2>Role</h2></div>` },
			{ adapter: ashbyAdapter, html: `<div class="ashby-application-form-container"></div>` },
			{ adapter: icimsAdapter, html: `<div class="iCIMS_MainWrapper"></div>` },
			{ adapter: smartrecruitersAdapter, html: "<spl-input></spl-input>" },
			{ adapter: bamboohrAdapter, html: `<div id="BambooHR-ATS"></div>` },
			{ adapter: taleoAdapter, html: `<div id="requisitionDescriptionInterface"></div>` },
			{ adapter: ripplingAdapter, html: `<div data-testid="rippling-ats-form"></div>` },
			{ adapter: workableAdapter, html: `<div data-ui="application-form"></div>` },
		];

		for (const { adapter, html } of adapterMarkers) {
			const win = new Window({ url });
			win.document.write(`<html><body><div id="host"></div></body></html>`);
			win.document.close();
			const doc = win.document as unknown as Document;
			const shadow = (doc.getElementById("host") as HTMLElement).attachShadow({ mode: "open" });
			shadow.innerHTML = html;

			const ctx = createDeepDomScanContext(doc);
			expect(adapter.matches(url, doc, ctx)).toBe(true);
			expect(querySelectorInRoots(ctx.roots, "*")).not.toBeNull();
		}
	});

	test("distillDom performs a single open shadow root discovery walk per scan", () => {
		const url = "https://careers.acme.example/apply";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<div id="hidden-host" style="display: none"></div>
				<form><label for="fn">First Name</label><input id="fn" name="firstName" type="text" /></form>
			</body></html>
		`);
		win.document.close();

		const doc = win.document as unknown as Document;
		const host = doc.getElementById("hidden-host") as HTMLElement;
		const shadow = host.attachShadow({ mode: "open" });
		shadow.innerHTML = `<span class="marker">inside</span>`;

		let shadowRootReads = 0;
		Object.defineProperty(host, "shadowRoot", {
			configurable: true,
			get() {
				shadowRootReads += 1;
				return shadow;
			},
		});

		const summary = distillDom(doc, url);
		expect(summary.atsPlatform).toBe("custom");
		expect(summary.fieldCount).toBe(1);
		expect(shadowRootReads).toBe(1);
	});

	test("content.ts resolveClickedRadioInput and findComboboxForOption resolve shadow-hosted controls on manual edits", async () => {
		const url = "https://careers.acme.example/apply";
		const win = new Window({ url });
		win.document.write(`<html><body><div id="shadow-form-host"></div></body></html>`);
		win.document.close();

		const doc = win.document as unknown as Document;
		const host = doc.getElementById("shadow-form-host") as HTMLElement;
		const shadow = host.attachShadow({ mode: "open" });
		shadow.innerHTML = `
			<fieldset>
				<legend>Preferred shift</legend>
				<label id="lbl-day" for="shift-day">Day</label>
				<input id="shift-day" type="radio" name="shift" value="day" />
				<label id="lbl-night" for="shift-night">Night</label>
				<input id="shift-night" type="radio" name="shift" value="night" />
			</fieldset>
			<div>
				<label id="combo-lbl" for="shadow-combo">Work Mode</label>
				<button id="shadow-combo" type="button" role="combobox" aria-haspopup="listbox" aria-expanded="true">Select...</button>
				<ul role="listbox" aria-labelledby="combo-lbl">
					<li id="opt-remote" role="option">Remote</li>
				</ul>
			</div>
		`;

		const radioDay = shadow.querySelector("#shift-day") as HTMLInputElement;
		const radioNight = shadow.querySelector("#shift-night") as HTMLInputElement;
		const nightLabel = shadow.querySelector("#lbl-night") as HTMLLabelElement;
		const shadowCombo = shadow.querySelector("#shadow-combo") as HTMLButtonElement;
		const remoteOption = shadow.querySelector("#opt-remote") as HTMLLIElement;

		const prevGlobals = {
			window: globalThis.window,
			document: globalThis.document,
			HTMLElement: globalThis.HTMLElement,
			HTMLInputElement: globalThis.HTMLInputElement,
			HTMLSelectElement: globalThis.HTMLSelectElement,
			HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
			Element: globalThis.Element,
			Event: globalThis.Event,
			MouseEvent: globalThis.MouseEvent,
			chrome: (globalThis as unknown as { chrome?: unknown }).chrome,
		};

		try {
			await localStore.setSettings(ExtensionSettingsSchema.parse({ showOverlay: false }));
			Object.assign(globalThis, {
				window: win,
				document: doc,
				HTMLElement: win.HTMLElement,
				HTMLInputElement: win.HTMLInputElement,
				HTMLSelectElement: win.HTMLSelectElement,
				HTMLTextAreaElement: win.HTMLTextAreaElement,
				Element: win.Element,
				Event: win.Event,
				MouseEvent: win.MouseEvent,
				chrome: {
					runtime: {
						id: "test-ext-id",
						sendMessage: async () => ({ ok: true }),
						onMessage: { addListener: () => undefined },
					},
					storage: {
						onChanged: { addListener: () => undefined },
					},
				},
			});

			const { initContentScript } = await import("../../src/entrypoints/content");
			initContentScript();

			// Apply highlights to both controls
			radioDay.setAttribute(FIELD_HIGHLIGHT_ATTR, "missing");
			shadowCombo.setAttribute(FIELD_HIGHLIGHT_ATTR, "missing");

			// 1. Clicking shadow radio <label for="shift-night"> should resolve #shift-night in shadow root
			// and clear the highlight on the radio group.
			radioNight.checked = true;
			const labelClick = new win.MouseEvent("click", { bubbles: true, composed: true });
			Object.defineProperty(labelClick, "isTrusted", { value: true });
			nightLabel.dispatchEvent(labelClick as unknown as Event);
			expect(radioDay.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();

			// 2. Clicking shadow [role="option"] should resolve #shadow-combo via aria-labelledby -> for
			// in the shadow root and clear its highlight.
			shadowCombo.textContent = "Remote";
			const optClick = new win.MouseEvent("click", { bubbles: true, composed: true });
			Object.defineProperty(optClick, "isTrusted", { value: true });
			remoteOption.dispatchEvent(optClick as unknown as Event);
			expect(shadowCombo.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();

			// 3. Fallback via queryDeepSelector when listbox has no aria-labelledby
			shadow.querySelector('[role="listbox"]')?.removeAttribute("aria-labelledby");
			shadowCombo.setAttribute(FIELD_HIGHLIGHT_ATTR, "missing");
			const optClick2 = new win.MouseEvent("click", { bubbles: true, composed: true });
			Object.defineProperty(optClick2, "isTrusted", { value: true });
			remoteOption.dispatchEvent(optClick2 as unknown as Event);
			expect(shadowCombo.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();

			win.dispatchEvent(new win.Event("pagehide"));
			await new Promise((r) => setTimeout(r, 25));
		} finally {
			await localStore.clear();
			Object.assign(globalThis, prevGlobals);
			await localStore.clear();
		}
	});
});

describe("Shadow-aware confirmationWatcher, domDistiller, comboboxFiller, and fieldHighlights", () => {
	test("confirmationWatcher suppresses body false positives on Shadow-DOM-only forms, detects shadow confirmation headings, and observes shadow mutations", async () => {
		const url = "https://careers.acme.example/apply";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<p>After submitting, we will show: Thank you for applying to Acme.</p>
				<div id="closed-host"></div>
				<div id="shadow-app"></div>
			</body></html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;

		// Closed shadow root must be skipped safely without throwing
		const closedHost = doc.getElementById("closed-host") as HTMLElement;
		const closedShadow = closedHost.attachShadow({ mode: "closed" });
		closedShadow.innerHTML = "<h1>Thank you for applying</h1>";

		const appHost = doc.getElementById("shadow-app") as HTMLElement;
		const appShadow = appHost.attachShadow({ mode: "open" });
		appShadow.innerHTML = `
			<div id="form-pane">
				<label for="s-email">Email</label>
				<input id="s-email" name="email" type="email" />
			</div>
			<div id="status-pane"></div>
		`;

		// Active shadow control suppresses light-DOM body confirmation match
		expect(detectConfirmation(url, doc)).toEqual({
			confirmed: false,
			reason: "none",
			matchedPattern: null,
		});
		expect(getVisibleText(doc.body)).toContain("Email");

		// watchForConfirmation observes existing open ShadowRoots and preserves isPaused/flushPending
		let paused = true;
		const signals: Array<{ confirmed: boolean; reason: string }> = [];
		const stop = watchForConfirmation(
			doc,
			() => url,
			(signal) => signals.push(signal),
			{ debounceMs: 15, isPaused: () => paused },
		);

		try {
			const statusPane = appShadow.querySelector("#status-pane") as HTMLElement;
			const bannerHost = doc.createElement("div");
			const bannerShadow = bannerHost.attachShadow({ mode: "open" });
			bannerShadow.innerHTML = "<h2>Thank you for applying!</h2>";
			statusPane.appendChild(bannerHost);

			// While paused, callback must not fire
			await new Promise((r) => setTimeout(r, 40));
			expect(signals).toHaveLength(0);

			// Unpause and flushPending -> detects confirmation heading inside nested open ShadowRoot
			paused = false;
			stop.flushPending();
			await new Promise((r) => setTimeout(r, 40));
			expect(signals).toHaveLength(1);
			expect(signals[0]?.confirmed).toBe(true);
			expect(signals[0]?.reason).toBe("heading");
		} finally {
			stop();
		}
	});

	test("domDistiller detects shadow host required/aria-required markers, light-DOM fieldset legends for shadow checkboxes, and nested Shadow DOM ARIA radios", () => {
		const url = "https://careers.acme.example/apply";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<spl-input id="req-attr-host" required label="First Name"></spl-input>
					<spl-input id="aria-req-host" aria-required="true" label="Last Name"></spl-input>
					<fieldset>
						<legend>Work Authorization</legend>
						<spl-checkbox id="shadow-cb-host"></spl-checkbox>
					</fieldset>
					<div id="nested-radiogroup" role="radiogroup" aria-label="Preferred Work Mode" aria-required="true">
						<div id="radio-opt-host-1"></div>
						<div id="radio-opt-host-2"></div>
					</div>
				</form>
			</body></html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;

		const reqHost = doc.getElementById("req-attr-host") as HTMLElement;
		reqHost.attachShadow({ mode: "open" }).innerHTML = `<input id="inner-first" type="text" />`;

		const ariaReqHost = doc.getElementById("aria-req-host") as HTMLElement;
		ariaReqHost.attachShadow({ mode: "open" }).innerHTML = `<input id="inner-last" type="text" />`;

		const cbHost = doc.getElementById("shadow-cb-host") as HTMLElement;
		cbHost.attachShadow({
			mode: "open",
		}).innerHTML = `<label><input id="inner-cb" type="checkbox" /> Authorized in US</label>`;

		const radioHost1 = doc.getElementById("radio-opt-host-1") as HTMLElement;
		radioHost1.attachShadow({
			mode: "open",
		}).innerHTML = `<div role="radio" aria-checked="false">On-site</div>`;
		const radioHost2 = doc.getElementById("radio-opt-host-2") as HTMLElement;
		radioHost2.attachShadow({
			mode: "open",
		}).innerHTML = `<div role="radio" aria-checked="true">Remote</div>`;

		const summary = distillDom(doc, url);

		const firstField = summary.fields.find((f) => f.id === "inner-first");
		const lastField = summary.fields.find((f) => f.id === "inner-last");
		const cbField = summary.fields.find((f) => f.id === "inner-cb");
		const radioField = summary.fields.find((f) => f.id === "nested-radiogroup");

		expect(firstField?.required).toBe(true);
		expect(lastField?.required).toBe(true);
		expect(cbField?.label).toBe("Work Authorization: Authorized in US");
		expect(radioField?.kind).toBe("radio");
		expect(radioField?.options).toEqual(["On-site", "Remote"]);
		expect(radioField?.currentValue).toBe("Remote");
		expect(radioField?.required).toBe(true);
		expect(readRadioGroupValue(doc.getElementById("nested-radiogroup") as Element, doc)).toBe(
			"Remote",
		);
	});

	test("fillCombobox discovers options inside nested and sibling ShadowRoots and resolves shadow-scoped label[for] IDs", async () => {
		const url = "https://careers.acme.example/apply";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<div id="combo-host"></div>
				<div id="portal-sibling-host"></div>
			</body></html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;

		const comboHost = doc.getElementById("combo-host") as HTMLElement;
		const comboShadow = comboHost.attachShadow({ mode: "open" });
		comboShadow.innerHTML = `
			<label id="shadow-country-lbl" for="shadow-country-btn">Country</label>
			<div id="inner-combo-host"></div>
		`;

		const innerComboHost = comboShadow.querySelector("#inner-combo-host") as HTMLElement;
		const innerComboShadow = innerComboHost.attachShadow({ mode: "open" });
		innerComboShadow.innerHTML = `
			<button
				id="shadow-country-btn"
				type="button"
				role="combobox"
				aria-haspopup="listbox"
				aria-expanded="false"
			>Select country...</button>
		`;

		const portalHost = doc.getElementById("portal-sibling-host") as HTMLElement;
		const portalShadow = portalHost.attachShadow({ mode: "open" });
		portalShadow.innerHTML = `<div id="portal-mount"></div>`;

		const comboBtn = innerComboShadow.querySelector("#shadow-country-btn") as HTMLButtonElement;
		let selectedCountry = "";
		comboBtn.addEventListener("click", () => {
			comboBtn.setAttribute("aria-expanded", "true");
			setTimeout(() => {
				const mount = portalShadow.querySelector("#portal-mount") as HTMLElement;
				mount.innerHTML = `<div id="sibling-lb" role="listbox" aria-labelledby="shadow-country-lbl"></div>`;
				const lb = mount.querySelector("#sibling-lb") as HTMLElement;
				const optHost1 = doc.createElement("div");
				const optShadow1 = optHost1.attachShadow({ mode: "open" });
				optShadow1.innerHTML = `<div role="option" data-value="CA">Canada</div>`;
				const optHost2 = doc.createElement("div");
				const optShadow2 = optHost2.attachShadow({ mode: "open" });
				optShadow2.innerHTML = `<div role="option" data-value="US">United States</div>`;

				for (const opt of [
					optShadow1.querySelector('[role="option"]') as HTMLElement,
					optShadow2.querySelector('[role="option"]') as HTMLElement,
				]) {
					opt.addEventListener("click", () => {
						selectedCountry = opt.textContent?.trim() ?? "";
						comboBtn.textContent = selectedCountry;
						comboBtn.setAttribute("aria-expanded", "false");
						mount.innerHTML = "";
					});
				}
				lb.appendChild(optHost1);
				lb.appendChild(optHost2);
			}, 15);
		});

		const result = await fillCombobox(comboBtn, "United States", { timeoutMs: 400 });
		expect(result.status).toBe("filled");
		expect(result.matchedText).toBe("United States");
		expect(selectedCountry).toBe("United States");
	});

	test("resolveHighlightTarget and clearFieldHighlightForElement cross shadow hosts for light-DOM wrappers", () => {
		const url = "https://careers.acme.example/apply";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<div id="combo-wrapper" class="select__control">
					<div id="combo-shadow-host"></div>
				</div>
				<div id="file-wrapper" class="upload-field">
					<div id="file-shadow-host"></div>
				</div>
			</body></html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;

		const comboHost = doc.getElementById("combo-shadow-host") as HTMLElement;
		const comboShadow = comboHost.attachShadow({ mode: "open" });
		comboShadow.innerHTML = `<input id="shadow-cb-input" role="combobox" type="text" />`;
		const comboInput = comboShadow.querySelector("#shadow-cb-input") as HTMLInputElement;

		const fileHost = doc.getElementById("file-shadow-host") as HTMLElement;
		const fileShadow = fileHost.attachShadow({ mode: "open" });
		fileShadow.innerHTML = `<input id="shadow-file-input" type="file" style="display: none" />`;
		const fileInput = fileShadow.querySelector("#shadow-file-input") as HTMLInputElement;

		const comboWrapper = doc.getElementById("combo-wrapper") as HTMLElement;
		const fileWrapper = doc.getElementById("file-wrapper") as HTMLElement;

		expect(resolveHighlightTarget(comboInput)).toBe(comboWrapper);
		expect(resolveHighlightTarget(fileInput)).toBe(fileWrapper);

		// Highlight light-DOM wrapper and clear it when editing the shadow input
		applyFieldHighlights(doc, {
			filledSelectors: ["#combo-shadow-host >>> #shadow-cb-input"],
			missingSelectors: ["#file-shadow-host >>> #shadow-file-input"],
		});
		expect(comboWrapper.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("filled");
		expect(fileWrapper.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("missing");

		clearFieldHighlightForElement(comboInput);
		expect(comboWrapper.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();
		expect(fileWrapper.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("missing");

		clearFieldHighlightForElement(fileInput);
		expect(fileWrapper.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();
	});
});

describe("Shadow-piercing attachment and composite combobox paths", () => {
	test("findAttachmentContainer, getExplicitAttachmentChipNames, and readFieldValue pierce open ShadowRoot boundaries", () => {
		const url = "https://careers.acme.example/apply";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<div id="resume-upload" class="upload-field">
					<label>Resume</label>
					<div id="file-input-host"></div>
					<div id="chip-host"></div>
				</div>
			</body></html>
		`);
		win.document.close();

		const doc = win.document as unknown as Document;
		const uploadField = doc.getElementById("resume-upload") as HTMLElement;

		const inputHost = doc.getElementById("file-input-host") as HTMLElement;
		const inputShadow = inputHost.attachShadow({ mode: "open" });
		inputShadow.innerHTML = `<input id="shadow-resume" type="file" accept=".pdf" />`;
		const fileInput = inputShadow.querySelector("#shadow-resume") as HTMLInputElement;

		const chipHost = doc.getElementById("chip-host") as HTMLElement;
		const chipShadow = chipHost.attachShadow({ mode: "open" });
		chipShadow.innerHTML = `
			<div class="file-chip" data-filename="ada_resume.pdf">ada_resume.pdf</div>
			<span class="help-text">Upload PDF or DOCX max 5MB</span>
		`;

		expect(findAttachmentContainer(fileInput)).toBe(uploadField);
		expect(getExplicitAttachmentChipNames(uploadField)).toContain("ada_resume.pdf");
		expect(readFieldValue(fileInput, { kind: "file", doc })).toBe("ada_resume.pdf");

		const summary = distillDom(doc, url);
		expect(summary.fieldCount).toBe(1);
		expect(summary.fields[0]?.kind).toBe("file");
		expect(summary.fields[0]?.filled).toBe(true);
		expect(summary.fields[0]?.currentValue).toBe("ada_resume.pdf");
	});

	test("replaceOrAttachFile finds shadow-hosted chips, remove buttons, and dropzone targets", async () => {
		const url = "https://careers.acme.example/apply";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<div id="resume-upload" class="upload-field">
					<div id="widget-host"></div>
				</div>
			</body></html>
		`);
		win.document.close();

		const doc = win.document as unknown as Document;
		const widgetHost = doc.getElementById("widget-host") as HTMLElement;
		const widgetShadow = widgetHost.attachShadow({ mode: "open" });
		widgetShadow.innerHTML = `
			<div id="shadow-dropzone" class="resume-dropzone">Drop resume here</div>
			<input id="shadow-file" type="file" accept=".pdf" />
			<div id="chip-wrap" class="file-chip" data-filename="old_resume.pdf">
				<span>old_resume.pdf</span>
				<button type="button" aria-label="Remove attachment">x</button>
			</div>
		`;

		const fileInput = widgetShadow.querySelector("#shadow-file") as HTMLInputElement;
		const dropzone = widgetShadow.querySelector("#shadow-dropzone") as HTMLElement;
		const removeBtn = widgetShadow.querySelector(
			'button[aria-label="Remove attachment"]',
		) as HTMLButtonElement;
		const chipWrap = widgetShadow.querySelector("#chip-wrap") as HTMLElement;

		let removed = false;
		removeBtn.addEventListener("click", () => {
			removed = true;
			chipWrap.remove();
		});

		const dropEvents: string[] = [];
		for (const eventName of ["dragenter", "dragover", "drop"]) {
			dropzone.addEventListener(eventName, () => {
				dropEvents.push(eventName);
			});
		}

		const pdfBase64 = btoa("%PDF-1.4\n%shadow-test\n");
		const alreadySameResult = await replaceOrAttachFile(fileInput, {
			fileName: "old_resume.pdf",
			mimeType: "application/pdf",
			base64Chunks: [pdfBase64],
		});
		expect(alreadySameResult).toBe("already_same");
		expect(removed).toBe(false);

		const replacedResult = await replaceOrAttachFile(fileInput, {
			fileName: "new_resume.pdf",
			mimeType: "application/pdf",
			base64Chunks: [pdfBase64],
		});
		expect(replacedResult).toBe("attached");
		expect(removed).toBe(true);
		expect(dropEvents).toEqual(["dragenter", "dragover", "drop"]);
		expect(fileInput.files?.[0]?.name).toBe("new_resume.pdf");
	});

	test("createCompositeComboboxDescriptor and distillDom resolve shadow-hosted inner inputs without duplicate fields", () => {
		const url = "https://careers.acme.example/apply";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<label id="country-label">Country</label>
					<div id="country-combobox" role="combobox" aria-labelledby="country-label" aria-expanded="false"></div>
				</form>
			</body></html>
		`);
		win.document.close();

		const doc = win.document as unknown as Document;
		const host = doc.getElementById("country-combobox") as HTMLElement;
		const shadow = host.attachShadow({ mode: "open" });
		shadow.innerHTML = `<input id="country-inner-input" type="text" placeholder="Select country..." value="Canada" />`;

		const innerInput = shadow.querySelector("#country-inner-input") as HTMLInputElement;
		const descriptor = createCompositeComboboxDescriptor(host);
		expect(descriptor.isComposite).toBe(true);
		expect(descriptor.innerInput).toBe(innerInput);
		expect(isComboboxElement(innerInput)).toBe(true);
		expect(readComboboxValue(host)).toBe("Canada");
		expect(readComboboxValue(innerInput)).toBe("Canada");

		const summary = distillDom(doc, url);
		expect(summary.fieldCount).toBe(1);
		expect(summary.fields[0]?.kind).toBe("combobox");
		expect(summary.fields[0]?.label).toBe("Country");
		expect(summary.fields[0]?.currentValue).toBe("Canada");
		expect(summary.fields.filter((f) => f.kind === "text")).toHaveLength(0);
	});

	test("readComboboxRenderedValues and readComboboxValue read shadow-hosted chips and deduplicate cross-shadow nested matches", () => {
		const url = "https://careers.acme.example/apply";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<div id="wd-multi" data-automation-id="multiselectInputContainer">
					<div id="wd-input-host"></div>
					<div id="wd-pills-host"></div>
				</div>
				<div id="rs-container" class="select__control">
					<div id="rs-host" role="combobox"></div>
					<div id="rs-val-host"></div>
				</div>
			</body></html>
		`);
		win.document.close();

		const doc = win.document as unknown as Document;

		// Workday multiselect container with shadow-hosted input and nested cross-shadow chip
		const wdInputHost = doc.getElementById("wd-input-host") as HTMLElement;
		const wdInputShadow = wdInputHost.attachShadow({ mode: "open" });
		wdInputShadow.innerHTML = `<input id="wd-cb" role="combobox" type="text" />`;
		const wdCombobox = wdInputShadow.querySelector("#wd-cb") as HTMLInputElement;

		const wdPillsHost = doc.getElementById("wd-pills-host") as HTMLElement;
		const wdPillsShadow = wdPillsHost.attachShadow({ mode: "open" });
		wdPillsShadow.innerHTML = `
			<div id="outer-pill" data-automation-id="selectedItem">TypeScript<span id="nested-pill-host"></span></div>
			<div data-automation-id="selectedItem">React</div>
		`;
		const nestedPillHost = wdPillsShadow.querySelector("#nested-pill-host") as HTMLElement;
		const nestedPillShadow = nestedPillHost.attachShadow({ mode: "open" });
		nestedPillShadow.innerHTML = `<span data-automation-id="selectedItem">TypeScript</span>`;

		expect(readComboboxRenderedValues(wdCombobox)).toEqual(["TypeScript", "React"]);
		expect(readComboboxValue(wdCombobox)).toBe("TypeScript, React");

		// React-Select style container with shadow-hosted single-value chip
		const rsHost = doc.getElementById("rs-host") as HTMLElement;
		const rsValHost = doc.getElementById("rs-val-host") as HTMLElement;
		const rsValShadow = rsValHost.attachShadow({ mode: "open" });
		rsValShadow.innerHTML = `<div class="select__single-value">United States</div>`;

		expect(readComboboxRenderedValues(rsHost)).toEqual(["United States"]);
		expect(readComboboxValue(rsHost)).toBe("United States");
	});

	test("fillCombobox resolves shadow-hosted search input inside controlled target and selects matching option", async () => {
		const url = "https://careers.acme.example/apply";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<button id="combo-trigger" type="button" role="combobox" aria-controls="portal-listbox" aria-expanded="false">Select location</button>
				<div id="portal-wrapper">
					<div id="portal-search-host"></div>
					<div id="portal-listbox" role="listbox" style="display: none;"></div>
				</div>
			</body></html>
		`);
		win.document.close();

		const doc = win.document as unknown as Document;
		const trigger = doc.getElementById("combo-trigger") as HTMLElement;
		const searchHost = doc.getElementById("portal-search-host") as HTMLElement;
		const searchShadow = searchHost.attachShadow({ mode: "open" });
		searchShadow.innerHTML = `<input id="shadow-portal-search" type="text" style="display: none;" />`;
		const searchInput = searchShadow.querySelector("#shadow-portal-search") as HTMLInputElement;
		const listbox = doc.getElementById("portal-listbox") as HTMLElement;

		const allOptions = ["Austin, TX", "San Francisco, CA", "Seattle, WA"];
		const renderOptions = (filter: string) => {
			listbox.innerHTML = "";
			const filtered = allOptions.filter((opt) =>
				opt.toLowerCase().includes(filter.trim().toLowerCase()),
			);
			for (const text of filtered) {
				const opt = doc.createElement("div");
				opt.setAttribute("role", "option");
				opt.textContent = text;
				opt.addEventListener("click", () => {
					trigger.textContent = text;
					trigger.setAttribute("aria-expanded", "false");
					listbox.style.display = "none";
					searchInput.style.display = "none";
				});
				listbox.appendChild(opt);
			}
		};

		trigger.addEventListener("click", () => {
			trigger.setAttribute("aria-expanded", "true");
			searchInput.style.display = "block";
			listbox.style.display = "block";
			renderOptions("");
		});

		const typedValues: string[] = [];
		searchInput.addEventListener("input", () => {
			typedValues.push(searchInput.value);
			renderOptions(searchInput.value);
		});

		const result = await fillCombobox(trigger, "San Francisco, CA", { timeoutMs: 400 });
		expect(result.status).toBe("filled");
		expect(result.matchedText).toBe("San Francisco, CA");
		expect(typedValues.length).toBeGreaterThan(0);
		expect(trigger.textContent).toBe("San Francisco, CA");
	});
});

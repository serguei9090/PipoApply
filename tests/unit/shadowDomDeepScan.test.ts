import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import {
	FIELD_HIGHLIGHT_ATTR,
	applyFieldHighlights,
	ashbyAdapter,
	bamboohrAdapter,
	captureFieldSnapshot,
	clearFieldHighlightForElement,
	createDeepDomScanContext,
	detectAdapter,
	detectCaptchaOrLoginWall,
	distillDom,
	extractCleanElementText,
	fillForm,
	greenhouseAdapter,
	icimsAdapter,
	leverAdapter,
	querySelectorInRoots,
	readRadioGroupValue,
	ripplingAdapter,
	selectRadioOption,
	smartrecruitersAdapter,
	taleoAdapter,
	undoFillRun,
	workableAdapter,
	workdayAdapter,
} from "../../src/core/engine";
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

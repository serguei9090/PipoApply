import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import {
	FIELD_HIGHLIGHT_ATTR,
	FORM_CONTROL_SELECTOR,
	clearScopedAttachmentChip,
	computeCompletionStatus,
	distillDom,
	fillCombobox,
	fillForm,
	hasScopedAttachmentChip,
	readRadioGroupValue,
	selectRadioOption,
	shouldAutoLogApplication,
	valuesMatchAfterFill,
} from "../../src/core/engine";
import {
	type FillCompleteMessage,
	FillCompleteMessageSchema,
} from "../../src/core/messaging/protocol";
import {
	type CandidateProfile,
	CandidateProfileSchema,
	type DetectedField,
	type DictionaryEntry,
	ExtensionSettingsSchema,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";
import { buildFillCompleteToast } from "../../src/entrypoints/sidepanel/SidePanelApp";

function makeProfile(overrides: Partial<CandidateProfile> = {}): CandidateProfile {
	return CandidateProfileSchema.parse({
		personal: {
			firstName: "Cinthya",
			lastName: "Rodriguez",
			fullName: "Cinthya Rodriguez",
			email: "cinthya@example.com",
			phone: "+1-555-019-9999",
			location: "Miami, FL",
			city: "Miami",
			state: "FL",
			country: "United States",
			linkedinUrl: "https://linkedin.com/in/cinthya",
		},
		workAuthorization: {
			authorizedInUS: true,
			requiresSponsorship: false,
			noticePeriod: "2 weeks",
		},
		...overrides,
	});
}

function makeDetectedField(overrides: Partial<DetectedField> = {}): DetectedField {
	return {
		fieldId: "f-0-1",
		frameId: 0,
		name: "start_date",
		id: "start_date",
		automationId: "",
		label: "Start Date",
		normalizedLabel: "start date",
		placeholder: "",
		ariaLabel: "",
		kind: "date",
		required: true,
		maxLength: null,
		options: [],
		currentValue: "",
		selector: "#start_date",
		isEeo: false,
		isOpenEnded: false,
		filled: false,
		fillSource: "none",
		...overrides,
	};
}

describe("per-control DOM readback & valuesMatchAfterFill", () => {
	test("rejects browser-rejected HTML5 date input ('2 weeks') as needs_manual and includes it in missingFields", async () => {
		const url = "https://boards.greenhouse.io/acmegames/jobs/9001";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form id="application_form">
					<label for="first_name">First Name *</label>
					<input id="first_name" name="first_name" type="text" required />

					<label for="start_date">Notice Period *</label>
					<input id="start_date" name="notice_period" type="date" required />
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		const result = await fillForm(doc, url, {
			profile: makeProfile(),
			delayRangeMs: [0, 0],
		});

		const dateInput = doc.getElementById("start_date") as HTMLInputElement;
		expect(dateInput.value).toBe("");

		const dateOutcome = result.outcomes.find((o) => o.label.includes("Notice Period"));
		expect(dateOutcome?.status).toBe("needs_manual");
		expect(result.filledCount).toBe(1);
		expect(result.missingFields.map((f) => f.id)).toContain("start_date");
		expect(result.completionStatus).toBe("partial");
	});

	test("tolerates harmless formatting (whitespace trimming and phone punctuation masks)", async () => {
		expect(valuesMatchAfterFill("  Cinthya  ", "Cinthya", "text")).toBe(true);
		expect(valuesMatchAfterFill("+1-555-019-9999", "(555) 019-9999", "tel")).toBe(true);
		expect(valuesMatchAfterFill("$120,000", "120000", "number")).toBe(true);
		expect(
			valuesMatchAfterFill(
				"https://linkedin.com/in/cinthya/",
				"https://linkedin.com/in/cinthya",
				"url",
			),
		).toBe(true);
		expect(valuesMatchAfterFill("2 weeks", "", "date")).toBe(false);
		expect(valuesMatchAfterFill("Cinthya", "Completely Different", "text")).toBe(false);

		const url = "https://boards.greenhouse.io/acmegames/jobs/9002";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<label for="phone">Phone *</label>
					<input id="phone" name="phone" type="tel" required />
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const phoneEl = doc.getElementById("phone") as HTMLInputElement;
		// Simulate an ATS input mask reformatting "+1-555-019-9999" -> "(555) 019-9999"
		phoneEl.addEventListener("input", () => {
			phoneEl.value = "(555) 019-9999";
		});

		const result = await fillForm(doc, url, {
			profile: makeProfile(),
			delayRangeMs: [0, 0],
		});

		expect(result.filledCount).toBe(1);
		expect(result.missingFields).toHaveLength(0);
		expect(result.completionStatus).toBe("complete");
	});

	test("verifies checkbox, role=checkbox, and Ashby yes/no toggle readback and downgrades failures", async () => {
		const url = "https://jobs.ashbyhq.com/novalabs/uuid-123/application";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<div class="ashby-application-form-input-yesno">
						<label for="auth_cb">Authorized to work in the US *</label>
						<input id="auth_cb" type="checkbox" required />
						<button type="button" data-option="yes" aria-pressed="false">Yes</button>
						<button type="button" data-option="no" aria-pressed="false">No</button>
					</div>

					<div id="custom_cb" role="checkbox" aria-checked="false" aria-label="Agree to terms" aria-required="true"></div>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		const dict: DictionaryEntry[] = [
			{
				id: "d-agree",
				normalizedLabel: "agree to terms",
				keywords: ["agree", "terms"],
				answerValue: "Yes",
				fieldType: "checkbox",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
		];

		// Without click handlers updating aria-pressed / aria-checked, both readbacks must fail -> needs_manual
		const failResult = await fillForm(doc, url, {
			profile: makeProfile(),
			dictionary: dict,
			delayRangeMs: [0, 0],
		});
		expect(failResult.filledCount).toBe(0);
		expect(failResult.outcomes.every((o) => o.status === "needs_manual")).toBe(true);
		expect(failResult.missingFields.length).toBe(2);
		expect(failResult.completionStatus).toBe("empty");

		// Now wire handlers that properly update aria-pressed and aria-checked
		const yesBtn = doc.querySelector<HTMLElement>('button[data-option="yes"]');
		yesBtn?.addEventListener("click", () => {
			yesBtn.setAttribute("aria-pressed", "true");
		});
		const customCb = doc.getElementById("custom_cb") as HTMLElement;
		customCb.addEventListener("click", () => {
			customCb.setAttribute("aria-checked", "true");
		});

		const passResult = await fillForm(doc, url, {
			profile: makeProfile(),
			dictionary: dict,
			delayRangeMs: [0, 0],
		});
		expect(passResult.filledCount).toBe(2);
		expect(passResult.missingFields).toHaveLength(0);
		expect(passResult.completionStatus).toBe("complete");
	});
});

describe("maxLength truncation tracking", () => {
	test("records truncated flag, originalLength, and truncatedFields when maxLength slices value", async () => {
		const url = "https://boards.greenhouse.io/acmegames/jobs/9003";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<label for="short_name">Full Name *</label>
					<input id="short_name" name="name" type="text" maxlength="10" required />
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		const result = await fillForm(doc, url, {
			profile: makeProfile(), // "Cinthya Rodriguez" = 17 chars
			delayRangeMs: [0, 0],
		});

		expect(result.filledCount).toBe(1);
		expect(result.outcomes[0]?.status).toBe("filled");
		expect(result.outcomes[0]?.truncated).toBe(true);
		expect(result.outcomes[0]?.originalLength).toBe(17);
		expect(result.outcomes[0]?.maxLength).toBe(10);
		expect(result.truncatedFields).toEqual([
			{
				fieldId: result.outcomes[0]?.fieldId ?? "",
				label: "Full Name *",
				originalLength: 17,
				maxLength: 10,
			},
		]);
		expect(result.completionStatus).toBe("partial");
		expect(result.outcomes[0]?.needsReview).toBe(true);
		expect(result.outcomes[0]?.attentionReason).toBe("truncated");
		expect(shouldAutoLogApplication(result, true)).toBe(false);
		await win.close();
	});

	test("does not truncate or flag Workday profile skills multiselect when search input has maxlength", async () => {
		const url = "https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Engineer/apply";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<div data-automation-id="multiselectInputContainer">
						<label for="skills-input">Skills *</label>
						<ul data-automation-id="selectedItemList"></ul>
						<input id="skills-input" role="combobox" aria-controls="skills-listbox" aria-required="true" maxlength="12" />
						<div id="skills-listbox" role="listbox">
							<div role="option" data-skill="TypeScript">TypeScript</div>
							<div role="option" data-skill="React">React</div>
							<div role="option" data-skill="Distributed Systems">Distributed Systems</div>
						</div>
					</div>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("skills-input") as HTMLInputElement;
		const list = doc.querySelector('[data-automation-id="selectedItemList"]') as HTMLElement;
		const selected: string[] = [];
		const typedQueries: string[] = [];

		input.addEventListener("input", () => {
			typedQueries.push(input.value);
		});

		for (const opt of Array.from(doc.querySelectorAll<HTMLElement>('[role="option"]'))) {
			opt.addEventListener("click", () => {
				const name = opt.getAttribute("data-skill") ?? "";
				if (name && !selected.includes(name)) {
					selected.push(name);
				}
				input.value = "";
				list.innerHTML = selected
					.map((skill) => `<li data-automation-id="selectedItem">${skill}</li>`)
					.join("");
			});
		}

		const scan = distillDom(doc, url);
		expect(scan.fields[0]?.kind).toBe("combobox");
		expect(scan.fields[0]?.maxLength).toBeNull();

		const result = await fillForm(doc, url, {
			profile: makeProfile({
				skills: ["TypeScript", "React", "Distributed Systems"],
			}),
			delayRangeMs: [0, 0],
		});

		expect(result.filledCount).toBe(1);
		expect(result.outcomes[0]?.status).toBe("filled");
		expect(result.outcomes[0]?.valueApplied).toBe("TypeScript, React, Distributed Systems");
		expect(result.outcomes[0]?.truncated).toBeUndefined();
		expect(result.outcomes[0]?.needsReview).toBe(false);
		expect(result.outcomes[0]?.attentionReason).toBeUndefined();
		expect(result.truncatedFields).toEqual([]);
		expect(result.completionStatus).toBe("complete");
		expect(shouldAutoLogApplication(result, true)).toBe(true);
		expect(typedQueries).toContain("Distributed ");
		expect(typedQueries.every((q) => q.length <= 12)).toBe(true);
		await win.close();
	});

	test("does not truncate or drop Workday dictionary skills multiselect entries when search input has maxlength", async () => {
		const url = "https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Engineer/apply";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<div data-automation-id="multiselectInputContainer">
						<label for="skills-input">Skills *</label>
						<ul data-automation-id="selectedItemList"></ul>
						<input id="skills-input" role="combobox" aria-controls="skills-listbox" aria-required="true" maxlength="12" />
						<div id="skills-listbox" role="listbox">
							<div role="option" data-skill="TypeScript">TypeScript</div>
							<div role="option" data-skill="React">React</div>
							<div role="option" data-skill="GraphQL">GraphQL</div>
						</div>
					</div>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("skills-input") as HTMLInputElement;
		const list = doc.querySelector('[data-automation-id="selectedItemList"]') as HTMLElement;
		const selected: string[] = [];

		for (const opt of Array.from(doc.querySelectorAll<HTMLElement>('[role="option"]'))) {
			opt.addEventListener("click", () => {
				const name = opt.getAttribute("data-skill") ?? "";
				if (name && !selected.includes(name)) {
					selected.push(name);
				}
				input.value = "";
				list.innerHTML = selected
					.map((skill) => `<li data-automation-id="selectedItem">${skill}</li>`)
					.join("");
			});
		}

		const now = new Date().toISOString();
		const dictionary: DictionaryEntry[] = [
			{
				id: "dict-skills-1",
				normalizedLabel: "skills",
				keywords: ["skills"],
				answerValue: "TypeScript, React, GraphQL",
				fieldType: "select",
				usageCount: 1,
				createdAt: now,
				updatedAt: now,
			},
		];

		const result = await fillForm(doc, url, {
			profile: makeProfile({ skills: [] }),
			dictionary,
			delayRangeMs: [0, 0],
		});

		expect(result.filledCount).toBe(1);
		expect(result.outcomes[0]?.status).toBe("filled");
		expect(result.outcomes[0]?.source).toBe("dictionary");
		expect(result.outcomes[0]?.valueApplied).toBe("TypeScript, React, GraphQL");
		expect(result.outcomes[0]?.truncated).toBeUndefined();
		expect(result.outcomes[0]?.needsReview).toBe(false);
		expect(result.outcomes[0]?.attentionReason).toBeUndefined();
		expect(result.truncatedFields).toEqual([]);
		expect(result.completionStatus).toBe("complete");
		expect(shouldAutoLogApplication(result, true)).toBe(true);
		await win.close();
	});

	test("clamps only typed search query on single-select combobox with maxlength while matching full targetValue", async () => {
		const url = "https://boards.greenhouse.io/acmegames/jobs/9003-combo";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<div class="select__container">
						<label for="degree-input">Degree *</label>
						<div class="select__control">
							<div class="select__single-value"></div>
							<input id="degree-input" class="select__input" role="combobox" aria-controls="degree-list" aria-required="true" maxlength="12" />
						</div>
						<div id="degree-list" role="listbox">
							<div role="option" id="opt-ba">Bachelor of Arts</div>
							<div role="option" id="opt-bs">Bachelor of Science</div>
						</div>
					</div>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("degree-input") as HTMLInputElement;
		const singleValue = doc.querySelector(".select__single-value") as HTMLElement;
		const typedQueries: string[] = [];

		input.addEventListener("input", () => {
			typedQueries.push(input.value);
		});

		for (const opt of Array.from(doc.querySelectorAll<HTMLElement>('[role="option"]'))) {
			opt.addEventListener("click", () => {
				singleValue.textContent = opt.textContent?.trim() ?? "";
				input.value = "";
			});
		}

		const scan = distillDom(doc, url);
		expect(scan.fields[0]?.kind).toBe("combobox");
		expect(scan.fields[0]?.maxLength).toBeNull();

		const now = new Date().toISOString();
		const dictionary: DictionaryEntry[] = [
			{
				id: "dict-degree-1",
				normalizedLabel: "degree",
				keywords: ["degree"],
				answerValue: "Bachelor of Science",
				fieldType: "select",
				usageCount: 1,
				createdAt: now,
				updatedAt: now,
			},
		];

		// Also verify humanFiller's field.kind guard when a hand-built initialSummary sets maxLength on a combobox
		const handBuiltSummary = {
			...scan,
			fields: scan.fields.map((f) => ({ ...f, maxLength: 12 })),
		};

		const result = await fillForm(doc, url, {
			profile: makeProfile(),
			dictionary,
			initialSummary: handBuiltSummary,
			delayRangeMs: [0, 0],
		});

		expect(typedQueries).toEqual(["Bachelor of "]);
		expect(result.filledCount).toBe(1);
		expect(result.outcomes[0]?.status).toBe("filled");
		expect(result.outcomes[0]?.valueApplied).toBe("Bachelor of Science");
		expect(result.outcomes[0]?.truncated).toBeUndefined();
		expect(result.outcomes[0]?.needsReview).toBe(false);
		expect(result.outcomes[0]?.attentionReason).toBeUndefined();
		expect(result.truncatedFields).toEqual([]);
		expect(result.completionStatus).toBe("complete");
		expect(shouldAutoLogApplication(result, true)).toBe(true);
		await win.close();
	});
});

describe("comboboxFiller readback & fallback Enter", () => {
	test("skips keydown(Enter) when clicking bestOpt persists selection", async () => {
		const win = new Window({ url: "https://boards.greenhouse.io/acmegames/jobs/9004" });
		win.document.write(`
			<html><body>
				<div class="select__container">
					<div class="select__control">
						<div class="select__single-value"></div>
						<input id="rs-input" class="select__input" role="combobox" aria-controls="rs-list" />
					</div>
					<div id="rs-list" role="listbox">
						<div role="option" id="opt-us">United States</div>
					</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("rs-input") as HTMLInputElement;
		const singleValue = doc.querySelector(".select__single-value") as HTMLElement;
		const opt = doc.getElementById("opt-us") as HTMLElement;

		let enterCount = 0;
		input.addEventListener("keydown", (ev) => {
			if ((ev as KeyboardEvent).key === "Enter") enterCount += 1;
		});
		opt.addEventListener("click", () => {
			input.value = "";
			singleValue.textContent = "United States";
		});

		const res = await fillCombobox(input, "United States", { timeoutMs: 200 });
		expect(res.status).toBe("filled");
		expect(res.matchedText).toBe("United States");
		expect(enterCount).toBe(0);
	});

	test("dispatches keydown(Enter) as fallback when click does not persist, and returns needs_manual if still empty", async () => {
		const win = new Window({ url: "https://boards.greenhouse.io/acmegames/jobs/9005" });
		win.document.write(`
			<html><body>
				<div class="select__container">
					<div class="select__control">
						<div class="select__single-value"></div>
						<input id="rs-input" class="select__input" role="combobox" aria-controls="rs-list" />
					</div>
					<div id="rs-list" role="listbox">
						<div role="option" id="opt-remote">Remote</div>
					</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("rs-input") as HTMLInputElement;
		const singleValue = doc.querySelector(".select__single-value") as HTMLElement;
		const opt = doc.getElementById("opt-remote") as HTMLElement;

		// Clicking clears input without setting singleValue (simulating click ignored)
		opt.addEventListener("click", () => {
			input.value = "";
		});

		let enterCount = 0;
		input.addEventListener("keydown", (ev) => {
			if ((ev as KeyboardEvent).key === "Enter") {
				enterCount += 1;
			}
		});

		// Case 1: Enter also fails to persist -> needs_manual
		const failRes = await fillCombobox(input, "Remote", { timeoutMs: 200 });
		expect(enterCount).toBe(1);
		expect(failRes.status).toBe("needs_manual");

		// Case 2: Enter persists selection -> filled
		input.addEventListener("keydown", (ev) => {
			if ((ev as KeyboardEvent).key === "Enter") {
				singleValue.textContent = "Remote";
			}
		});
		const passRes = await fillCombobox(input, "Remote", { timeoutMs: 200 });
		expect(enterCount).toBe(2);
		expect(passRes.status).toBe("filled");
		expect(passRes.matchedText).toBe("Remote");
	});

	test("returns needs_manual and dispatches bubbling focusout when option click is ignored and input retains typed query", async () => {
		const win = new Window({ url: "https://boards.greenhouse.io/acmegames/jobs/9007" });
		win.document.write(`
			<html><body>
				<div class="select__container" id="combo-wrap">
					<div class="select__control">
						<div class="select__placeholder">Select...</div>
						<input id="rs-ignored" class="select__input" role="combobox" aria-expanded="true" aria-controls="rs-ignored-list" />
					</div>
					<div id="rs-ignored-list" role="listbox">
						<div role="option" class="select__option">United States</div>
					</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const wrap = doc.getElementById("combo-wrap") as HTMLElement;
		const input = doc.getElementById("rs-ignored") as HTMLInputElement;

		let bubbledFocusOut = 0;
		wrap.addEventListener("focusout", () => {
			bubbledFocusOut += 1;
		});

		const res = await fillCombobox(input, "United States", { timeoutMs: 100 });
		expect(res.status).toBe("needs_manual");
		expect(res.matchedText).toBeNull();
		expect(bubbledFocusOut).toBeGreaterThanOrEqual(1);
	});

	test("accepts comboboxes that update inputEl.value directly to bestText without a single-value node", async () => {
		const win = new Window({ url: "https://jobs.ashbyhq.com/novalabs/uuid-456/application" });
		win.document.write(`
			<html><body>
				<div class="select__container">
					<input id="direct-combo" role="combobox" aria-controls="direct-list" />
					<div id="direct-list" role="listbox">
						<div role="option" id="opt-miami">Miami, Florida, United States</div>
					</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("direct-combo") as HTMLInputElement;
		const opt = doc.getElementById("opt-miami") as HTMLElement;

		opt.addEventListener("click", () => {
			input.value = "Miami, Florida, United States";
		});

		const res = await fillCombobox(input, "Miami, FL", {
			timeoutMs: 100,
			preferFirstMatch: true,
		});
		expect(res.status).toBe("filled");
		expect(res.matchedText).toBe("Miami, Florida, United States");
	});
});

describe("post-fill distillDom audit & CAPTCHA detection", () => {
	test("downgrades field reverted by later framework validation and recomputes missingFields & hasCaptcha", async () => {
		const url = "https://boards.greenhouse.io/acmegames/jobs/9006";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<label for="first_name">First Name *</label>
					<input id="first_name" name="first_name" type="text" required />

					<label for="email">Email *</label>
					<input id="email" name="email" type="email" required />

					<div class="g-recaptcha" data-sitekey="xyz"></div>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const firstName = doc.getElementById("first_name") as HTMLInputElement;
		const email = doc.getElementById("email") as HTMLInputElement;

		// Simulate framework validation clearing first_name when email is subsequently blurred
		email.addEventListener("blur", () => {
			firstName.value = "";
		});

		const result = await fillForm(doc, url, {
			profile: makeProfile(),
			delayRangeMs: [0, 0],
		});

		expect(result.outcomes.find((o) => o.label.includes("First Name"))?.status).toBe(
			"needs_manual",
		);
		expect(result.outcomes.find((o) => o.label.includes("Email"))?.status).toBe("filled");
		expect(result.filledCount).toBe(1);
		expect(result.missingFields.map((f) => f.id)).toContain("first_name");
		expect(result.hasCaptcha).toBe(true);
		expect(result.completionStatus).toBe("blocked_captcha");
	});

	test("downgrades required phone field reverted to non-empty '+1 ' prefix and includes it in missingFields", async () => {
		const url = "https://boards.greenhouse.io/acmegames/jobs/9008";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<label for="phone">Phone *</label>
					<input id="phone" name="phone" type="tel" required />

					<label for="email">Email *</label>
					<input id="email" name="email" type="email" required />
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const phone = doc.getElementById("phone") as HTMLInputElement;
		const email = doc.getElementById("email") as HTMLInputElement;

		// Simulate a later form validation hook reverting phone to just "+1 "
		email.addEventListener("blur", () => {
			phone.value = "+1 ";
		});

		const result = await fillForm(doc, url, {
			profile: makeProfile(),
			delayRangeMs: [0, 0],
		});

		const phoneOutcome = result.outcomes.find((o) => o.label.includes("Phone"));
		expect(phoneOutcome?.status).toBe("needs_manual");
		expect(phoneOutcome?.valueApplied).toBeUndefined();
		expect(result.filledCount).toBe(1);
		expect(result.missingFields.map((f) => f.id)).toContain("phone");
		expect(result.completionStatus).toBe("partial");
	});

	test("sanitizes formatted salary '$150,000' before writing to <input type='number'>", async () => {
		const url = "https://boards.greenhouse.io/acmegames/jobs/9009";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<label for="salary">Desired Salary *</label>
					<input id="salary" name="salary" type="number" required />
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const salaryInput = doc.getElementById("salary") as HTMLInputElement;

		const result = await fillForm(doc, url, {
			profile: CandidateProfileSchema.parse({
				workAuthorization: {
					authorizedInUS: true,
					requiresSponsorship: false,
					salaryExpectation: "$150,000",
				},
			}),
			delayRangeMs: [0, 0],
		});

		expect(salaryInput.value).toBe("150000");
		expect(result.filledCount).toBe(1);
		expect(result.outcomes[0]?.status).toBe("filled");
		expect(result.outcomes[0]?.valueApplied).toBe("150000");
		expect(result.missingFields).toHaveLength(0);
		expect(result.completionStatus).toBe("complete");
	});
});

describe("protocol schema, history logging gating, and SidePanelApp toast consolidation", () => {
	test("FillCompleteMessageSchema validates completionStatus and truncatedFields", () => {
		const parsed = FillCompleteMessageSchema.parse({
			type: "FILL_COMPLETE",
			filledCount: 3,
			totalCount: 4,
			missingFields: [],
			truncatedFields: [
				{ fieldId: "f-0-1", label: "Full Name", originalLength: 25, maxLength: 10 },
			],
			completionStatus: "partial",
			cancelled: false,
			hasCaptcha: false,
		});
		expect(parsed.completionStatus).toBe("partial");
		expect(parsed.truncatedFields).toHaveLength(1);
	});

	test("shouldAutoLogApplication suppresses history logging on cancelled, captcha, missing required fields, or zero fills", async () => {
		const prevWindow = globalThis.window;
		const prevDocument = globalThis.document;
		const needsDom = typeof globalThis.document === "undefined";
		const tempWin = needsDom
			? new Window({ url: "https://boards.greenhouse.io/acme/jobs/1" })
			: null;
		if (tempWin) {
			Object.assign(globalThis, { window: tempWin, document: tempWin.document });
		}
		const loadContentModule = async () => {
			try {
				return await import("../../src/entrypoints/content");
			} finally {
				if (tempWin) {
					Object.assign(globalThis, { window: prevWindow, document: prevDocument });
					await tempWin.close();
				}
			}
		};
		const { shouldAutoLogApplication } = await loadContentModule();

		expect(
			shouldAutoLogApplication(
				{ filledCount: 5, cancelled: false, hasCaptcha: false, missingFields: [] },
				true,
			),
		).toBe(true);

		expect(
			shouldAutoLogApplication(
				{ filledCount: 5, cancelled: false, hasCaptcha: false, missingFields: [] },
				false,
			),
		).toBe(false);

		expect(
			shouldAutoLogApplication(
				{ filledCount: 0, cancelled: false, hasCaptcha: false, missingFields: [] },
				true,
			),
		).toBe(false);

		expect(
			shouldAutoLogApplication(
				{ filledCount: 5, cancelled: true, hasCaptcha: false, missingFields: [] },
				true,
			),
		).toBe(false);

		expect(
			shouldAutoLogApplication(
				{ filledCount: 5, cancelled: false, hasCaptcha: true, missingFields: [] },
				true,
			),
		).toBe(false);

		expect(
			shouldAutoLogApplication(
				{
					filledCount: 4,
					cancelled: false,
					hasCaptcha: false,
					missingFields: [makeDetectedField()],
				},
				true,
			),
		).toBe(false);
	});

	test("buildFillCompleteToast reserves success strictly for verified complete fills and shows warning otherwise", () => {
		const base: FillCompleteMessage = {
			type: "FILL_COMPLETE",
			frameId: 0,
			filledCount: 5,
			totalCount: 5,
			missingFields: [],
			truncatedFields: [],
			completionStatus: "complete",
			cancelled: false,
			hasCaptcha: false,
			hasLoginWall: false,
			blockedByGate: false,
		};

		// Verified complete -> success
		expect(buildFillCompleteToast(base).variant).toBe("success");

		// Missing required fields -> warning
		const partialToast = buildFillCompleteToast({
			...base,
			filledCount: 4,
			missingFields: [makeDetectedField({ label: "Start Date" })],
			completionStatus: "partial",
		});
		expect(partialToast.variant).toBe("warning");
		expect(partialToast.message).toContain("Start Date");

		// Truncated fields -> warning
		const truncToast = buildFillCompleteToast({
			...base,
			truncatedFields: [
				{ fieldId: "f-0-1", label: "Cover Note", originalLength: 600, maxLength: 500 },
			],
			completionStatus: "partial",
		});
		expect(truncToast.variant).toBe("warning");
		expect(truncToast.message).toContain("Cover Note");

		// Zero fields filled -> warning
		const zeroToast = buildFillCompleteToast({
			...base,
			filledCount: 0,
			completionStatus: "empty",
		});
		expect(zeroToast.variant).toBe("warning");

		// CAPTCHA detected -> warning
		const captchaToast = buildFillCompleteToast({
			...base,
			hasCaptcha: true,
			completionStatus: "blocked_captcha",
		});
		expect(captchaToast.variant).toBe("warning");
		expect(captchaToast.message).toContain("CAPTCHA");

		// Cancelled -> info
		expect(buildFillCompleteToast({ ...base, cancelled: true }).variant).toBe("info");

		// Error -> danger
		expect(buildFillCompleteToast({ ...base, error: "Boom" }).variant).toBe("danger");

		// computeCompletionStatus sanity check
		expect(
			computeCompletionStatus({
				filledCount: 3,
				missingCount: 0,
				truncatedCount: 0,
				hasCaptcha: false,
			}),
		).toBe("complete");
	});
});

describe("autofill scan summary reuse & invalidation", () => {
	test("reuses initialSummary and returns postScan so a standard autofill cycle runs distillDom twice total", async () => {
		const url = "https://boards.greenhouse.io/acmegames/jobs/9501";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form id="application_form">
					<label for="first_name">First Name *</label>
					<input id="first_name" name="first_name" type="text" required />
					<label for="last_name">Last Name *</label>
					<input id="last_name" name="last_name" type="text" required />
					<label for="email">Email *</label>
					<input id="email" name="email" type="email" required />
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		let distillRuns = 0;
		const origQSA = doc.querySelectorAll.bind(doc);
		doc.querySelectorAll = ((sel: string) => {
			if (sel === FORM_CONTROL_SELECTOR) {
				distillRuns += 1;
			}
			return origQSA(sel);
		}) as typeof doc.querySelectorAll;

		const preScan = distillDom(doc, url, 0);
		const result = await fillForm(doc, url, {
			profile: makeProfile(),
			delayRangeMs: [0, 0],
			initialSummary: preScan,
		});

		doc.querySelectorAll = origQSA;

		// 1 preScan + 1 post-fill audit inside fillForm = 2 total distillDom calls
		expect(distillRuns).toBe(2);
		expect(result.filledCount).toBe(3);
		expect(result.completionStatus).toBe("complete");
		expect(result.postScan).toBeDefined();
		expect(result.postScan?.fields.every((f) => f.filled)).toBe(true);
		expect(result.postScan?.fields.find((f) => f.id === "first_name")?.currentValue).toBe(
			"Cinthya",
		);
	});

	test("discards initialSummary and rescans when an existing file attachment remove button is clicked", async () => {
		const url = "https://boards.greenhouse.io/acmegames/jobs/9502";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form id="application_form">
					<label for="first_name">First Name *</label>
					<input id="first_name" name="first_name" type="text" required />
					<div id="resume_section">
						<span>Resume/CV</span>
						<span id="attached_name">old_resume.pdf</span>
						<button id="remove_resume" type="button" aria-label="Remove file">×</button>
					</div>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		// Clicking remove mounts the <input type="file"> that Greenhouse had unmounted
		const removeBtn = doc.getElementById("remove_resume") as HTMLButtonElement;
		removeBtn.addEventListener("click", () => {
			const section = doc.getElementById("resume_section");
			if (!section) return;
			section.innerHTML =
				'<label for="resume_file">Resume/CV</label><input id="resume_file" name="resume" type="file" />';
		});

		let distillRuns = 0;
		const origQSA = doc.querySelectorAll.bind(doc);
		doc.querySelectorAll = ((sel: string) => {
			if (sel === FORM_CONTROL_SELECTOR) {
				distillRuns += 1;
			}
			return origQSA(sel);
		}) as typeof doc.querySelectorAll;

		const preScan = distillDom(doc, url, 0);
		expect(preScan.hasFileInput).toBe(false);

		const result = await fillForm(doc, url, {
			profile: makeProfile(),
			resumeFile: {
				fileName: "new_resume.pdf",
				mimeType: "application/pdf",
				base64Chunks: [btoa("%PDF-1.4 mock")],
			},
			overwriteExisting: true,
			delayRangeMs: [0, 0],
			initialSummary: preScan,
		});

		doc.querySelectorAll = origQSA;

		// 1 preScan + 1 fresh initial scan after attachment removal + file-triggered Pass 2+ rescan + 1 post-fill audit
		expect(distillRuns).toBeGreaterThanOrEqual(4);
		expect(doc.getElementById("resume_file")).not.toBeNull();
		expect(result.postScan?.hasFileInput).toBe(true);
	});

	test("omits postScan on AbortSignal cancellation so callers perform a fresh scan", async () => {
		const url = "https://boards.greenhouse.io/acmegames/jobs/9503";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form id="application_form">
					<label for="first_name">First Name</label>
					<input id="first_name" name="first_name" type="text" />
					<label for="last_name">Last Name</label>
					<input id="last_name" name="last_name" type="text" />
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		const controller = new AbortController();
		const preScan = distillDom(doc, url, 0);
		const result = await fillForm(doc, url, {
			profile: makeProfile(),
			delayRangeMs: [0, 0],
			initialSummary: preScan,
			signal: controller.signal,
			onProgress: () => {
				controller.abort();
			},
		});

		expect(result.cancelled).toBe(true);
		expect(result.postScan).toBeUndefined();
	});

	test("content.ts FILL_FRAME runs distillDom twice on normal completion and rescans on error", async () => {
		const url = "https://boards.greenhouse.io/acmegames/jobs/9504";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form id="application_form">
					<label for="first_name">First Name *</label>
					<input id="first_name" name="first_name" type="text" required />
					<label for="email">Email *</label>
					<input id="email" name="email" type="email" required />
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		const prevWindow = (globalThis as { window?: unknown }).window;
		const prevDocument = (globalThis as { document?: unknown }).document;
		const prevChrome = (globalThis as { chrome?: unknown }).chrome;
		const prevHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
		const prevHTMLInputElement = (globalThis as { HTMLInputElement?: unknown }).HTMLInputElement;
		const prevHTMLTextAreaElement = (globalThis as { HTMLTextAreaElement?: unknown })
			.HTMLTextAreaElement;
		const prevHTMLSelectElement = (globalThis as { HTMLSelectElement?: unknown }).HTMLSelectElement;
		const prevElement = (globalThis as { Element?: unknown }).Element;

		const listeners: Array<
			(msg: unknown, sender: unknown, sendResponse: (res: unknown) => void) => boolean | undefined
		> = [];
		const sentMessages: unknown[] = [];

		try {
			(globalThis as { window?: unknown }).window = win;
			(globalThis as { document?: unknown }).document = doc;
			(globalThis as { HTMLElement?: unknown }).HTMLElement = win.HTMLElement;
			(globalThis as { HTMLInputElement?: unknown }).HTMLInputElement = win.HTMLInputElement;
			(globalThis as { HTMLTextAreaElement?: unknown }).HTMLTextAreaElement =
				win.HTMLTextAreaElement;
			(globalThis as { HTMLSelectElement?: unknown }).HTMLSelectElement = win.HTMLSelectElement;
			(globalThis as { Element?: unknown }).Element = win.Element;

			const storageData: Record<string, unknown> = {};

			(globalThis as { chrome?: unknown }).chrome = {
				runtime: {
					id: "test-ext-id",
					sendMessage: async (msg: unknown) => {
						sentMessages.push(msg);
						return { ok: true, frameId: 0 };
					},
					onMessage: {
						addListener: (fn: (typeof listeners)[number]) => {
							listeners.push(fn);
						},
						removeListener: () => {},
					},
				},
				storage: {
					local: {
						get: async (keys: string | string[] | null) => {
							if (typeof keys === "string") return { [keys]: storageData[keys] };
							if (Array.isArray(keys)) {
								const out: Record<string, unknown> = {};
								for (const k of keys) out[k] = storageData[k];
								return out;
							}
							return { ...storageData };
						},
						set: async (obj: Record<string, unknown>) => {
							Object.assign(storageData, obj);
						},
						remove: async () => {},
						clear: async () => {},
					},
					onChanged: { addListener: () => {}, removeListener: () => {} },
				},
			};

			await localStore.setProfile(makeProfile());
			await localStore.setDictionary({ schemaVersion: 2, entries: [] });
			await localStore.setSettings(
				ExtensionSettingsSchema.parse({
					showOverlay: false,
					autoSaveAnswers: false,
					autoLogOnFill: false,
				}),
			);

			const { initContentScript } = await import("../../src/entrypoints/content");
			initContentScript();
			// Drain startup async IIFE
			for (let i = 0; i < 6; i += 1) {
				await Promise.resolve();
			}

			expect(listeners.length).toBeGreaterThan(0);
			const onMessage = listeners[listeners.length - 1];
			if (!onMessage) throw new Error("Expected onMessage listener");

			let distillRuns = 0;
			const origQSA = doc.querySelectorAll.bind(doc);
			doc.querySelectorAll = ((sel: string) => {
				if (sel === FORM_CONTROL_SELECTOR) {
					distillRuns += 1;
				}
				return origQSA(sel);
			}) as typeof doc.querySelectorAll;

			sentMessages.length = 0;
			const fillResponse = await new Promise<FillCompleteMessage>((resolve) => {
				onMessage(
					{
						type: "FILL_FRAME",
						frameId: 0,
						tabId: 10,
						variantId: null,
						overwriteExisting: false,
					},
					{},
					(res) => resolve(res as FillCompleteMessage),
				);
			});

			// Standard FILL_FRAME cycle: 1 preScan + 1 post-fill audit inside fillForm = 2 total distillDom calls
			expect(distillRuns).toBe(2);
			expect(fillResponse.filledCount).toBe(2);
			expect(fillResponse.summary?.fields.every((f) => f.filled)).toBe(true);
			expect(sentMessages.some((m) => (m as { type?: string }).type === "SCAN_RESULT")).toBe(true);

			// Error path: finally block performs a fresh scan when handleFillFrame throws before postScan
			distillRuns = 0;
			const origGetProfile = localStore.getProfile.bind(localStore);
			localStore.getProfile = async () => {
				throw new Error("Simulated storage failure");
			};
			try {
				const errorResponse = await new Promise<FillCompleteMessage>((resolve) => {
					onMessage(
						{
							type: "FILL_FRAME",
							frameId: 0,
							tabId: 10,
							variantId: null,
							overwriteExisting: false,
						},
						{},
						(res) => resolve(res as FillCompleteMessage),
					);
				});
				expect(errorResponse.error).toContain("Simulated storage failure");
				expect(distillRuns).toBe(1);
			} finally {
				localStore.getProfile = origGetProfile;
				doc.querySelectorAll = origQSA;
			}
		} finally {
			(globalThis as { window?: unknown }).window = prevWindow;
			(globalThis as { document?: unknown }).document = prevDocument;
			(globalThis as { chrome?: unknown }).chrome = prevChrome;
			(globalThis as { HTMLElement?: unknown }).HTMLElement = prevHTMLElement;
			(globalThis as { HTMLInputElement?: unknown }).HTMLInputElement = prevHTMLInputElement;
			(globalThis as { HTMLTextAreaElement?: unknown }).HTMLTextAreaElement =
				prevHTMLTextAreaElement;
			(globalThis as { HTMLSelectElement?: unknown }).HTMLSelectElement = prevHTMLSelectElement;
			(globalThis as { Element?: unknown }).Element = prevElement;
			await win.close();
		}
	});
});

describe("clearScopedAttachmentChip", () => {
	test("short-circuits without clicking when skipIfFileName matches the attached chip", async () => {
		const win = new Window({ url: "https://boards.greenhouse.io/acme/jobs/1" });
		try {
			win.document.write(`
				<html><body>
					<form>
						<div id="resume_section">
							<label>Resume/CV</label>
							<div class="chip">
								<span>Alex_Resume_2026.pdf</span>
								<button id="remove_resume" type="button" aria-label="Remove resume">×</button>
							</div>
						</div>
					</form>
				</body></html>
			`);
			const doc = win.document as unknown as Document;
			let clicks = 0;
			doc.getElementById("remove_resume")?.addEventListener("click", () => {
				clicks += 1;
			});

			const skipped = clearScopedAttachmentChip(doc, {
				targetSectionRe: /\bresume\b|\bcv\b/i,
				skipIfMatchesFileName: "  alex_resume_2026.pdf ",
			});
			expect(skipped).toBe(false);
			expect(clicks).toBe(0);

			const removed = clearScopedAttachmentChip(doc, {
				targetSectionRe: /\bresume\b|\bcv\b/i,
				skipIfMatchesFileName: "Different_Resume.pdf",
			});
			expect(removed).toBe(true);
			expect(clicks).toBe(1);
		} finally {
			await win.close();
		}
	});

	test("respects otherSectionRe to isolate cover letter and resume chips", async () => {
		const win = new Window({ url: "https://boards.greenhouse.io/acme/jobs/2" });
		try {
			win.document.write(`
				<html><body>
					<form>
						<div id="resume_section">
							<label>Resume/CV</label>
							<div class="chip">
								<span>Alex_Resume.pdf</span>
								<button id="remove_resume" type="button" aria-label="Remove resume">×</button>
							</div>
						</div>
						<div id="cover_section">
							<label>Cover Letter</label>
							<div class="chip">
								<span>Alex_Cover_Letter.pdf</span>
								<button id="attach_cover" type="button">Attach</button>
								<button id="remove_cover" type="button" aria-label="Remove cover letter">×</button>
							</div>
						</div>
					</form>
				</body></html>
			`);
			const doc = win.document as unknown as Document;
			let resumeClicks = 0;
			let attachClicks = 0;
			let coverClicks = 0;
			doc.getElementById("remove_resume")?.addEventListener("click", () => {
				resumeClicks += 1;
			});
			doc.getElementById("attach_cover")?.addEventListener("click", () => {
				attachClicks += 1;
			});
			doc.getElementById("remove_cover")?.addEventListener("click", () => {
				coverClicks += 1;
			});

			const removed = clearScopedAttachmentChip(doc, {
				targetSectionRe: /\bcover\s*letter\b/i,
				otherSectionRe: /\bresume\b|\bcv\b/i,
			});

			expect(removed).toBe(true);
			expect(coverClicks).toBe(1);
			expect(resumeClicks).toBe(0);
			expect(attachClicks).toBe(0);
		} finally {
			await win.close();
		}
	});

	test("continues walking higher ancestors when a closer matched ancestor has no explicit remove button", async () => {
		const win = new Window({ url: "https://boards.greenhouse.io/acme/jobs/3" });
		try {
			win.document.write(`
				<html><body>
					<form>
						<div id="resume_section">
							<div class="chip-wrapper">
								<label>Resume</label>
								<span>Alex_Old_Resume.pdf</span>
							</div>
							<button id="remove_resume_outer" type="button" aria-label="Remove resume">×</button>
						</div>
					</form>
				</body></html>
			`);
			const doc = win.document as unknown as Document;
			let clicks = 0;
			doc.getElementById("remove_resume_outer")?.addEventListener("click", () => {
				clicks += 1;
			});

			const removed = clearScopedAttachmentChip(doc, {
				targetSectionRe: /\bresume\b|\bcv\b/i,
				skipIfMatchesFileName: "Alex_New_Resume.pdf",
			});

			expect(removed).toBe(true);
			expect(clicks).toBe(1);
		} finally {
			await win.close();
		}
	});
});

describe("kind-aware canonical audit matching and unmount reconciliation", () => {
	test("valuesMatchAfterFill supports combobox abbreviations, unordered multiselect pills, and canonical acceptedValues without weakening other kinds", () => {
		// Combobox parenthetical abbreviations
		expect(valuesMatchAfterFill("California (CA)", "CA", "combobox")).toBe(true);
		expect(valuesMatchAfterFill("California (CA)", "California", "combobox")).toBe(true);
		expect(valuesMatchAfterFill("CA", "California (CA)", "combobox")).toBe(true);
		expect(valuesMatchAfterFill("United States (+1)", "+1", "combobox")).toBe(true);
		expect(valuesMatchAfterFill("California (CA)", "NY", "combobox")).toBe(false);
		expect(valuesMatchAfterFill("California (CA)", "", "combobox")).toBe(false);
		expect(
			valuesMatchAfterFill("Yes (with sponsorship)", "Yes (without sponsorship)", "combobox"),
		).toBe(false);

		// Combobox unordered multiselect pill sets
		expect(valuesMatchAfterFill("TypeScript, React", "React, TypeScript", "combobox")).toBe(true);
		expect(
			valuesMatchAfterFill("TypeScript, React", "React, TypeScript", "combobox", {
				multiselectValues: ["TypeScript", "React"],
			}),
		).toBe(true);
		expect(
			valuesMatchAfterFill("TypeScript, React", "React", "combobox", {
				multiselectValues: ["TypeScript", "React"],
			}),
		).toBe(false);
		expect(valuesMatchAfterFill("TypeScript, React", "Vue, Angular", "combobox")).toBe(false);
		expect(valuesMatchAfterFill("C++, TypeScript", "C#, TypeScript", "combobox")).toBe(false);

		// Canonical acceptedValues for select & radio, with strict no-prefix/substring matching
		expect(
			valuesMatchAfterFill("United States", "US", "select", {
				acceptedValues: ["United States", "US"],
			}),
		).toBe(true);
		expect(
			valuesMatchAfterFill("United States", "CA", "select", {
				acceptedValues: ["United States", "US"],
			}),
		).toBe(false);
		expect(
			valuesMatchAfterFill("Yes, with sponsorship", "Yes, without sponsorship", "radio", {
				acceptedValues: ["Yes, with sponsorship", "yes_with"],
			}),
		).toBe(false);
		expect(
			valuesMatchAfterFill("Yes, with sponsorship", "Yes, without sponsorship", "select", {
				acceptedValues: ["Yes, with sponsorship", "yes_with"],
			}),
		).toBe(false);

		// Guardrails: non-choice field kinds must not be weakened
		expect(valuesMatchAfterFill("California (CA)", "CA", "text")).toBe(false);
		expect(valuesMatchAfterFill("TypeScript, React", "React, TypeScript", "text")).toBe(false);
		expect(valuesMatchAfterFill("TypeScript, React", "React, TypeScript", "textarea")).toBe(false);
		expect(
			valuesMatchAfterFill("ada@example.com", "other@example.com", "email", {
				acceptedValues: ["other@example.com"],
			}),
		).toBe(false);
	});

	test("passes post-fill audit for combobox chip abbreviation (California (CA) -> CA) and downgrades reversion", async () => {
		const url = "https://boards.greenhouse.io/acmegames/jobs/9601";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<div class="select__container">
						<label for="state-combo">State *</label>
						<div class="select__control">
							<div class="select__single-value"></div>
							<input id="state-combo" class="select__input" role="combobox" aria-controls="state-list" aria-required="true" />
						</div>
						<div id="state-list" role="listbox">
							<div role="option" id="opt-ca">California (CA)</div>
							<div role="option" id="opt-ny">New York (NY)</div>
						</div>
					</div>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("state-combo") as HTMLInputElement;
		const singleValue = doc.querySelector(".select__single-value") as HTMLElement;
		const optCa = doc.getElementById("opt-ca") as HTMLElement;

		optCa.addEventListener("click", () => {
			input.value = "";
			singleValue.textContent = "CA";
		});

		const result = await fillForm(doc, url, {
			profile: makeProfile({
				personal: {
					...makeProfile().personal,
					state: "CA",
				},
			}),
			delayRangeMs: [0, 0],
		});

		expect(result.filledCount).toBe(1);
		expect(result.outcomes[0]?.status).toBe("filled");
		expect(result.outcomes[0]?.valueApplied).toBe("California (CA)");
		expect(result.missingFields).toHaveLength(0);
		expect(result.completionStatus).toBe("complete");
		expect(shouldAutoLogApplication(result, true)).toBe(true);

		// Negative case: framework reverts chip to a wrong value ("NY") after fill
		const winRevert = new Window({ url });
		winRevert.document.write(`
			<html><body>
				<form>
					<div class="select__container">
						<label for="state-combo">State *</label>
						<div class="select__control">
							<div class="select__single-value"></div>
							<input id="state-combo" class="select__input" role="combobox" aria-controls="state-list" aria-required="true" />
						</div>
						<div id="state-list" role="listbox">
							<div role="option" id="opt-ca">California (CA)</div>
						</div>
					</div>
					<label for="email">Email *</label>
					<input id="email" name="email" type="email" required />
				</form>
			</body></html>
		`);
		const revertDoc = winRevert.document as unknown as Document;
		const revertInput = revertDoc.getElementById("state-combo") as HTMLInputElement;
		const revertSingleValue = revertDoc.querySelector(".select__single-value") as HTMLElement;
		const revertOptCa = revertDoc.getElementById("opt-ca") as HTMLElement;
		const emailEl = revertDoc.getElementById("email") as HTMLInputElement;

		revertOptCa.addEventListener("click", () => {
			revertInput.value = "";
			revertSingleValue.textContent = "CA";
		});
		emailEl.addEventListener("blur", () => {
			revertSingleValue.textContent = "NY";
		});

		const revertResult = await fillForm(revertDoc, url, {
			profile: makeProfile({
				personal: {
					...makeProfile().personal,
					state: "CA",
				},
			}),
			delayRangeMs: [0, 0],
		});

		const stateOutcome = revertResult.outcomes.find((o) => o.label.includes("State"));
		expect(stateOutcome?.status).toBe("needs_manual");
		expect(stateOutcome?.attentionReason).toBe("value_mismatch");
		expect(revertResult.filledCount).toBe(1);
		expect(revertResult.missingFields.map((f) => f.id)).toContain("state-combo");
		await win.close();
		await winRevert.close();
	});

	test("passes post-fill audit for reordered Workday multiselect skill pills and downgrades dropped pills", async () => {
		const url = "https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Engineer/apply";
		const buildWorkdaySkillsDom = () => {
			const win = new Window({ url });
			win.document.write(`
				<html><body>
					<form>
						<div data-automation-id="multiselectInputContainer">
							<label for="skills-input">Skills *</label>
							<ul data-automation-id="selectedItemList"></ul>
							<input id="skills-input" role="combobox" aria-controls="skills-listbox" aria-required="true" />
							<div id="skills-listbox" role="listbox">
								<div role="option" data-skill="TypeScript">TypeScript</div>
								<div role="option" data-skill="React">React</div>
							</div>
						</div>
						<label for="email">Email *</label>
						<input id="email" name="email" type="email" required />
					</form>
				</body></html>
			`);
			const doc = win.document as unknown as Document;
			const input = doc.getElementById("skills-input") as HTMLInputElement;
			const list = doc.querySelector('[data-automation-id="selectedItemList"]') as HTMLElement;
			const selected: string[] = [];

			const renderSortedPills = () => {
				list.innerHTML = [...selected]
					.sort((a, b) => a.localeCompare(b))
					.map((skill) => `<li data-automation-id="selectedItem">${skill}</li>`)
					.join("");
			};

			for (const opt of Array.from(doc.querySelectorAll<HTMLElement>('[role="option"]'))) {
				opt.addEventListener("click", () => {
					const name = opt.getAttribute("data-skill") ?? "";
					if (name && !selected.includes(name)) {
						selected.push(name);
					}
					input.value = "";
					renderSortedPills();
				});
			}

			return { win, doc, list, selected };
		};

		const { win, doc } = buildWorkdaySkillsDom();
		const result = await fillForm(doc, url, {
			profile: makeProfile({
				skills: ["TypeScript", "React"],
			}),
			delayRangeMs: [0, 0],
		});

		const skillsOutcome = result.outcomes.find((o) => o.label.includes("Skills"));
		expect(skillsOutcome?.status).toBe("filled");
		expect(skillsOutcome?.valueApplied).toBe("TypeScript, React");
		expect(result.postScan?.fields.find((f) => f.id === "skills-input")?.currentValue).toBe(
			"React, TypeScript",
		);
		expect(result.filledCount).toBe(2);
		expect(result.missingFields).toHaveLength(0);
		expect(result.completionStatus).toBe("complete");

		// Negative case: framework drops one pill on later blur -> downgraded to needs_manual
		const { win: dropWin, doc: dropDoc, list: dropList } = buildWorkdaySkillsDom();
		const dropEmail = dropDoc.getElementById("email") as HTMLInputElement;
		dropEmail.addEventListener("blur", () => {
			dropList.innerHTML = '<li data-automation-id="selectedItem">React</li>';
		});

		const dropResult = await fillForm(dropDoc, url, {
			profile: makeProfile({
				skills: ["TypeScript", "React"],
			}),
			delayRangeMs: [0, 0],
		});

		const droppedSkillsOutcome = dropResult.outcomes.find((o) => o.label.includes("Skills"));
		expect(droppedSkillsOutcome?.status).toBe("needs_manual");
		expect(droppedSkillsOutcome?.attentionReason).toBe("value_mismatch");
		expect(dropResult.filledCount).toBe(1);
		expect(dropResult.missingFields.map((f) => f.id)).toContain("skills-input");
		await win.close();
		await dropWin.close();
	});

	test("aligns native radio aria-label and aria-labelledby resolution between selectRadioOption and readRadioGroupValue and downgrades radio reversions", async () => {
		const url = "https://boards.greenhouse.io/acmegames/jobs/9602";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<fieldset>
						<legend>Are you legally authorized to work in the US? *</legend>
						<input id="auth_yes" type="radio" name="work_auth" value="1" aria-label="Yes" required />
						<input id="auth_no" type="radio" name="work_auth" value="0" aria-label="No" />
					</fieldset>
					<fieldset>
						<legend>Will you require sponsorship? *</legend>
						<span id="spons_yes_lbl">Yes, with sponsorship</span>
						<span id="spons_no_lbl">No, without sponsorship</span>
						<input id="spons_yes" type="radio" name="sponsorship" value="opt_yes" aria-labelledby="spons_yes_lbl" required />
						<input id="spons_no" type="radio" name="sponsorship" value="opt_no" aria-labelledby="spons_no_lbl" />
					</fieldset>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		// Direct helper alignment check
		const authYes = doc.getElementById("auth_yes") as HTMLInputElement;
		const appliedAuth = selectRadioOption(doc, "work_auth", "Yes", authYes);
		expect(appliedAuth).toBe("Yes");
		expect(readRadioGroupValue(authYes, doc)).toBe("Yes");
		authYes.checked = false;

		const result = await fillForm(doc, url, {
			profile: makeProfile(),
			delayRangeMs: [0, 0],
		});

		expect(result.filledCount).toBe(2);
		expect(result.outcomes.every((o) => o.status === "filled")).toBe(true);
		expect(result.missingFields).toHaveLength(0);
		expect(result.completionStatus).toBe("complete");

		// Negative case: framework switches radio to a different option sharing a prefix
		const winRevert = new Window({ url });
		winRevert.document.write(`
			<html><body>
				<form>
					<fieldset>
						<legend>Work authorization details *</legend>
						<input id="opt_with" type="radio" name="spons_choice" value="yes_with" aria-label="Yes, with sponsorship" required />
						<input id="opt_without" type="radio" name="spons_choice" value="yes_without" aria-label="Yes, without sponsorship" />
					</fieldset>
					<label for="email">Email *</label>
					<input id="email" name="email" type="email" required />
				</form>
			</body></html>
		`);
		const revertDoc = winRevert.document as unknown as Document;
		const optWith = revertDoc.getElementById("opt_with") as HTMLInputElement;
		const optWithout = revertDoc.getElementById("opt_without") as HTMLInputElement;
		const revertEmail = revertDoc.getElementById("email") as HTMLInputElement;
		revertEmail.addEventListener("blur", () => {
			optWith.checked = false;
			optWithout.checked = true;
		});

		const dict: DictionaryEntry[] = [
			{
				id: "d-spons",
				normalizedLabel: "work authorization details",
				keywords: ["work", "authorization", "details"],
				answerValue: "Yes, with sponsorship",
				fieldType: "radio",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
		];

		const revertResult = await fillForm(revertDoc, url, {
			profile: makeProfile(),
			dictionary: dict,
			delayRangeMs: [0, 0],
		});

		const radioOutcome = revertResult.outcomes.find((o) =>
			o.label.includes("Work authorization details"),
		);
		expect(radioOutcome?.status).toBe("needs_manual");
		expect(radioOutcome?.attentionReason).toBe("value_mismatch");
		expect(revertResult.filledCount).toBe(1);
		expect(revertResult.missingFields.map((f) => f.name)).toContain("spons_choice");
		await win.close();
		await winRevert.close();
	});

	test("passes post-fill audit when native select option text normalizes asynchronously to option.value and downgrades reversion", async () => {
		const url = "https://boards.greenhouse.io/acmegames/jobs/9603";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<label for="country">Country *</label>
					<select id="country" name="country" required>
						<option value="">Select...</option>
						<option value="US">United States</option>
						<option value="CA">Canada</option>
					</select>
					<label for="email">Email *</label>
					<input id="email" name="email" type="email" required />
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const countrySelect = doc.getElementById("country") as HTMLSelectElement;
		const emailInput = doc.getElementById("email") as HTMLInputElement;

		// Simulate ATS asynchronously normalizing selected option display text from "United States" to "US"
		emailInput.addEventListener("blur", () => {
			const usOpt = countrySelect.options[1];
			if (usOpt) {
				usOpt.textContent = "US";
			}
		});

		const result = await fillForm(doc, url, {
			profile: makeProfile(),
			delayRangeMs: [0, 0],
		});

		const countryOutcome = result.outcomes.find((o) => o.label.includes("Country"));
		expect(countryOutcome?.status).toBe("filled");
		expect(result.postScan?.fields.find((f) => f.id === "country")?.currentValue).toBe("US");
		expect(result.filledCount).toBe(2);
		expect(result.missingFields).toHaveLength(0);
		expect(result.completionStatus).toBe("complete");

		// Negative case: framework reverts select back to placeholder "" or wrong option "CA"
		const winRevert = new Window({ url });
		winRevert.document.write(`
			<html><body>
				<form>
					<label for="country">Country *</label>
					<select id="country" name="country" required>
						<option value="">Select...</option>
						<option value="US">United States</option>
						<option value="CA">Canada</option>
					</select>
					<label for="email">Email *</label>
					<input id="email" name="email" type="email" required />
				</form>
			</body></html>
		`);
		const revertDoc = winRevert.document as unknown as Document;
		const revertSelect = revertDoc.getElementById("country") as HTMLSelectElement;
		const revertEmail = revertDoc.getElementById("email") as HTMLInputElement;

		revertEmail.addEventListener("blur", () => {
			revertSelect.value = "CA";
		});

		const revertResult = await fillForm(revertDoc, url, {
			profile: makeProfile(),
			delayRangeMs: [0, 0],
		});

		const revertedCountryOutcome = revertResult.outcomes.find((o) => o.label.includes("Country"));
		expect(revertedCountryOutcome?.status).toBe("needs_manual");
		expect(revertedCountryOutcome?.attentionReason).toBe("value_mismatch");
		expect(revertResult.filledCount).toBe(1);
		expect(revertResult.missingFields.map((f) => f.id)).toContain("country");
		await win.close();
		await winRevert.close();
	});

	test("reconciles unmounted conditional fields to skipped and excludes them from filledCount, filledSelectors, and reviewSelectors", async () => {
		const url = "https://boards.greenhouse.io/acmegames/jobs/9604";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<label for="first_name">First Name *</label>
					<input id="first_name" name="first_name" type="text" required />

					<div id="conditional_block">
						<label for="visa_note">Visa Details</label>
						<input id="visa_note" name="visa_note" type="text" />
					</div>

					<label for="sponsorship">Will you now or in the future require sponsorship? *</label>
					<select id="sponsorship" name="sponsorship" required>
						<option value="">Select...</option>
						<option value="Yes">Yes</option>
						<option value="No">No</option>
					</select>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const sponsorshipSelect = doc.getElementById("sponsorship") as HTMLSelectElement;
		const conditionalBlock = doc.getElementById("conditional_block") as HTMLElement;

		// Selecting "No" on sponsorship unmounts the previously filled conditional field before postScan
		sponsorshipSelect.addEventListener("change", () => {
			if (sponsorshipSelect.value === "No") {
				conditionalBlock.remove();
			}
		});

		// Use a low-confidence keyword match so visa_note would have landed in reviewSelectors if not reconciled
		const dict: DictionaryEntry[] = [
			{
				id: "d-visa-note",
				normalizedLabel: "your visa application details",
				keywords: ["visa", "details", "application"],
				answerValue: "None needed",
				fieldType: "text",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
		];

		const result = await fillForm(doc, url, {
			profile: makeProfile(),
			dictionary: dict,
			delayRangeMs: [0, 0],
			applyHighlights: true,
		});

		const visaOutcome = result.outcomes.find((o) => o.label.includes("Visa Details"));
		expect(visaOutcome?.status).toBe("skipped");
		expect(visaOutcome?.source).toBe("none");
		expect(visaOutcome?.valueApplied).toBeUndefined();
		expect(visaOutcome?.needsReview).toBeUndefined();
		expect(visaOutcome?.dictionaryEntryId).toBeUndefined();
		expect(visaOutcome?.attentionReason).toBeUndefined();

		const firstNameOutcome = result.outcomes.find((o) => o.label.includes("First Name"));
		const sponsorshipOutcome = result.outcomes.find((o) => o.label.includes("sponsorship"));
		expect(firstNameOutcome?.status).toBe("filled");
		expect(sponsorshipOutcome?.status).toBe("filled");

		expect(result.filledCount).toBe(2);
		expect(result.missingFields).toHaveLength(0);
		expect(result.completionStatus).toBe("complete");
		expect(result.matchedDictionaryEntryIds).not.toContain("d-visa-note");
		expect(shouldAutoLogApplication(result, true)).toBe(true);

		// Verify highlights only mark mounted filled fields (no review highlight remains)
		expect(doc.getElementById("first_name")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("filled");
		expect(doc.getElementById("sponsorship")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("filled");
		expect(doc.querySelectorAll(`[${FIELD_HIGHLIGHT_ATTR}="review"]`)).toHaveLength(0);
		await win.close();
	});

	test("clears truncation, match, and review metadata on both downgraded and unmounted outcomes", async () => {
		const url = "https://boards.greenhouse.io/acmegames/jobs/9605";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<label for="short_note">Short Summary Note</label>
					<input id="short_note" name="short_note" type="text" maxlength="10" />

					<div id="removable_block">
						<label for="visa_summary">Visa Summary Note</label>
						<input id="visa_summary" name="visa_summary" type="text" maxlength="8" />
					</div>

					<label for="trigger_field">First Name *</label>
					<input id="trigger_field" name="first_name" type="text" required />
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const shortNoteInput = doc.getElementById("short_note") as HTMLInputElement;
		const removableBlock = doc.getElementById("removable_block") as HTMLElement;
		const triggerInput = doc.getElementById("trigger_field") as HTMLInputElement;

		// Filling the later field both reverts short_note (triggering downgrade) and unmounts visa_summary
		triggerInput.addEventListener("blur", () => {
			shortNoteInput.value = "";
			removableBlock.remove();
		});

		const dict: DictionaryEntry[] = [
			{
				id: "d-short-note",
				normalizedLabel: "short summary note",
				keywords: ["short", "summary", "note"],
				answerValue: "A value that is definitely longer than ten chars",
				fieldType: "text",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "d-visa-summary",
				normalizedLabel: "visa summary note",
				keywords: ["visa", "summary", "note"],
				answerValue: "No sponsorship required now or later",
				fieldType: "text",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
		];

		const result = await fillForm(doc, url, {
			profile: makeProfile(),
			dictionary: dict,
			delayRangeMs: [0, 0],
		});

		const downgradedOutcome = result.outcomes.find((o) => o.label.includes("Short Summary Note"));
		expect(downgradedOutcome?.status).toBe("needs_manual");
		expect(downgradedOutcome?.source).toBe("none");
		expect(downgradedOutcome?.valueApplied).toBeUndefined();
		expect(downgradedOutcome?.matchTier).toBeUndefined();
		expect(downgradedOutcome?.matchConfidence).toBeUndefined();
		expect(downgradedOutcome?.needsReview).toBeUndefined();
		expect(downgradedOutcome?.dictionaryEntryId).toBeUndefined();
		expect(downgradedOutcome?.truncated).toBeUndefined();
		expect(downgradedOutcome?.originalLength).toBeUndefined();
		expect(downgradedOutcome?.maxLength).toBeUndefined();
		expect(downgradedOutcome?.attentionReason).toBe("value_mismatch");

		const unmountedOutcome = result.outcomes.find((o) => o.label.includes("Visa Summary Note"));
		expect(unmountedOutcome?.status).toBe("skipped");
		expect(unmountedOutcome?.source).toBe("none");
		expect(unmountedOutcome?.valueApplied).toBeUndefined();
		expect(unmountedOutcome?.matchTier).toBeUndefined();
		expect(unmountedOutcome?.matchConfidence).toBeUndefined();
		expect(unmountedOutcome?.needsReview).toBeUndefined();
		expect(unmountedOutcome?.dictionaryEntryId).toBeUndefined();
		expect(unmountedOutcome?.truncated).toBeUndefined();
		expect(unmountedOutcome?.originalLength).toBeUndefined();
		expect(unmountedOutcome?.maxLength).toBeUndefined();
		expect(unmountedOutcome?.attentionReason).toBeUndefined();

		expect(result.truncatedFields).toHaveLength(0);
		expect(result.matchedDictionaryEntryIds).toHaveLength(0);
		await win.close();
	});
});

describe("unified checkbox resolution and explicit-boolean post-fill audit", () => {
	test("valuesMatchAfterFill requires explicit booleans on both sides for checkbox fields", () => {
		expect(valuesMatchAfterFill("Remote", "No", "checkbox")).toBe(false);
		expect(valuesMatchAfterFill("Remote", "false", "checkbox")).toBe(false);
		expect(valuesMatchAfterFill("No", "Remote", "checkbox")).toBe(false);
		expect(valuesMatchAfterFill("Yes", "true", "checkbox")).toBe(true);
		expect(valuesMatchAfterFill("No", "false", "checkbox")).toBe(true);
		expect(valuesMatchAfterFill("0", "No", "checkbox")).toBe(true);
		expect(valuesMatchAfterFill("agree", "1", "checkbox")).toBe(true);
	});

	test("leaves unmatched non-boolean checkboxes unchanged, reports needs_manual, and adds required fields to missingFields", async () => {
		const url = "https://jobs.ashbyhq.com/novalabs/uuid-checkbox-unmatched/application";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<label for="native_cb">Background Check Consent *</label>
					<input id="native_cb" type="checkbox" value="consent" required />

					<div id="aria_cb" role="checkbox" aria-checked="false" aria-label="Privacy Policy" aria-required="true"></div>

					<div class="ashby-application-form-input-yesno">
						<label for="ashby_toggle">Willing to relocate *</label>
						<input id="ashby_toggle" type="checkbox" required />
						<button type="button" data-option="yes" aria-pressed="false">Yes</button>
						<button type="button" data-option="no" aria-pressed="false">No</button>
					</div>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		let ashbyNoClicks = 0;
		const ashbyNoBtn = doc.querySelector<HTMLElement>('button[data-option="no"]') as HTMLElement;
		const ashbyYesBtn = doc.querySelector<HTMLElement>('button[data-option="yes"]') as HTMLElement;
		ashbyNoBtn.addEventListener("click", () => {
			ashbyNoClicks += 1;
			ashbyNoBtn.setAttribute("aria-pressed", "true");
		});
		ashbyYesBtn.addEventListener("click", () => {
			ashbyYesBtn.setAttribute("aria-pressed", "true");
		});

		let ariaClicks = 0;
		const ariaCb = doc.getElementById("aria_cb") as HTMLElement;
		ariaCb.addEventListener("click", () => {
			ariaClicks += 1;
			ariaCb.setAttribute(
				"aria-checked",
				ariaCb.getAttribute("aria-checked") === "true" ? "false" : "true",
			);
		});

		const dict: DictionaryEntry[] = [
			{
				id: "d-native",
				normalizedLabel: "background check consent",
				keywords: ["background", "check", "consent"],
				answerValue: "Remote",
				fieldType: "checkbox",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "d-aria",
				normalizedLabel: "privacy policy",
				keywords: ["privacy", "policy"],
				answerValue: "Hybrid",
				fieldType: "checkbox",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "d-ashby",
				normalizedLabel: "willing to relocate",
				keywords: ["willing", "relocate"],
				answerValue: "Remote",
				fieldType: "checkbox",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
		];

		const result = await fillForm(doc, url, {
			profile: makeProfile(),
			dictionary: dict,
			delayRangeMs: [0, 0],
		});

		const nativeCb = doc.getElementById("native_cb") as HTMLInputElement;
		expect(nativeCb.checked).toBe(false);
		expect(ariaCb.getAttribute("aria-checked")).toBe("false");
		expect(ariaClicks).toBe(0);
		expect(ashbyNoBtn.getAttribute("aria-pressed")).toBe("false");
		expect(ashbyYesBtn.getAttribute("aria-pressed")).toBe("false");
		expect(ashbyNoClicks).toBe(0);

		expect(result.filledCount).toBe(0);
		expect(result.outcomes).toHaveLength(3);
		for (const outcome of result.outcomes) {
			expect(outcome.status).toBe("needs_manual");
			expect(outcome.attentionReason).toBe("needs_manual");
		}
		expect(result.missingFields.map((f) => f.id).sort()).toEqual([
			"aria_cb",
			"ashby_toggle",
			"native_cb",
		]);
		expect(result.completionStatus).toBe("empty");
		await win.close();
	});

	test("preserves pre-checked native and ARIA checkboxes under overwriteExisting: true when answer is unmatched non-boolean", async () => {
		const url = "https://boards.greenhouse.io/acmegames/jobs/9101";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<label for="prechecked_native">Email Notifications *</label>
					<input id="prechecked_native" type="checkbox" checked required />

					<div id="prechecked_aria" role="checkbox" aria-checked="true" aria-label="SMS Alerts" aria-required="true"></div>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		const ariaCb = doc.getElementById("prechecked_aria") as HTMLElement;
		ariaCb.addEventListener("click", () => {
			ariaCb.setAttribute(
				"aria-checked",
				ariaCb.getAttribute("aria-checked") === "true" ? "false" : "true",
			);
		});

		const dict: DictionaryEntry[] = [
			{
				id: "d-email-notif",
				normalizedLabel: "email notifications",
				keywords: ["email", "notifications"],
				answerValue: "Weekly Digest",
				fieldType: "checkbox",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "d-sms-alerts",
				normalizedLabel: "sms alerts",
				keywords: ["sms", "alerts"],
				answerValue: "Urgent Only",
				fieldType: "checkbox",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
		];

		const result = await fillForm(doc, url, {
			profile: makeProfile(),
			dictionary: dict,
			overwriteExisting: true,
			delayRangeMs: [0, 0],
		});

		const nativeCb = doc.getElementById("prechecked_native") as HTMLInputElement;
		expect(nativeCb.checked).toBe(true);
		expect(ariaCb.getAttribute("aria-checked")).toBe("true");
		expect(result.filledCount).toBe(0);
		expect(result.outcomes).toHaveLength(2);
		for (const outcome of result.outcomes) {
			expect(outcome.status).toBe("needs_manual");
			expect(outcome.attentionReason).toBe("needs_manual");
		}
		expect(result.missingFields.map((f) => f.id).sort()).toEqual([
			"prechecked_aria",
			"prechecked_native",
		]);
		await win.close();
	});

	test("checks label-matched native and ARIA checkboxes and passes post-fill audit without false downgrade", async () => {
		const url = "https://boards.greenhouse.io/acmegames/jobs/9102";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<label for="alerts_cb">Receive Alerts *</label>
					<input id="alerts_cb" type="checkbox" value="alerts" required />

					<div id="remote_aria" role="checkbox" aria-checked="false" aria-label="Remote" aria-required="true"></div>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		const ariaCb = doc.getElementById("remote_aria") as HTMLElement;
		ariaCb.addEventListener("click", () => {
			ariaCb.setAttribute(
				"aria-checked",
				ariaCb.getAttribute("aria-checked") === "true" ? "false" : "true",
			);
		});

		const dict: DictionaryEntry[] = [
			{
				id: "d-alerts",
				normalizedLabel: "receive alerts",
				keywords: ["receive", "alerts"],
				answerValue: "Receive Alerts",
				fieldType: "checkbox",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "d-remote",
				normalizedLabel: "remote",
				keywords: ["remote"],
				answerValue: "Remote",
				fieldType: "checkbox",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
		];

		const result = await fillForm(doc, url, {
			profile: makeProfile(),
			dictionary: dict,
			delayRangeMs: [0, 0],
		});

		const alertsCb = doc.getElementById("alerts_cb") as HTMLInputElement;
		expect(alertsCb.checked).toBe(true);
		expect(ariaCb.getAttribute("aria-checked")).toBe("true");
		expect(result.filledCount).toBe(2);
		expect(result.outcomes.every((o) => o.status === "filled")).toBe(true);
		expect(result.missingFields).toHaveLength(0);
		expect(result.completionStatus).toBe("complete");
		await win.close();
	});

	test("applies explicit false values across native, ARIA, and Ashby yes/no checkboxes and passes post-fill audit", async () => {
		const url = "https://jobs.ashbyhq.com/novalabs/uuid-checkbox-false/application";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<label for="native_opt">Marketing Emails</label>
					<input id="native_opt" type="checkbox" checked />

					<div id="aria_opt" role="checkbox" aria-checked="true" aria-label="Partner Offers"></div>

					<div class="ashby-application-form-input-yesno">
						<label for="ashby_sponsor">Require Visa Sponsorship *</label>
						<input id="ashby_sponsor" type="checkbox" required />
						<button type="button" data-option="yes" aria-pressed="false">Yes</button>
						<button type="button" data-option="no" aria-pressed="false">No</button>
					</div>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		const ariaOpt = doc.getElementById("aria_opt") as HTMLElement;
		ariaOpt.addEventListener("click", () => {
			ariaOpt.setAttribute(
				"aria-checked",
				ariaOpt.getAttribute("aria-checked") === "true" ? "false" : "true",
			);
		});

		const ashbyNoBtn = doc.querySelector<HTMLElement>('button[data-option="no"]') as HTMLElement;
		ashbyNoBtn.addEventListener("click", () => {
			ashbyNoBtn.setAttribute("aria-pressed", "true");
		});

		const dict: DictionaryEntry[] = [
			{
				id: "d-mkt",
				normalizedLabel: "marketing emails",
				keywords: ["marketing", "emails"],
				answerValue: "false",
				fieldType: "checkbox",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "d-partner",
				normalizedLabel: "partner offers",
				keywords: ["partner", "offers"],
				answerValue: "0",
				fieldType: "checkbox",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "d-sponsor",
				normalizedLabel: "require visa sponsorship",
				keywords: ["visa", "sponsorship"],
				answerValue: "no",
				fieldType: "checkbox",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
		];

		const result = await fillForm(doc, url, {
			profile: makeProfile(),
			dictionary: dict,
			overwriteExisting: true,
			delayRangeMs: [0, 0],
		});

		const nativeOpt = doc.getElementById("native_opt") as HTMLInputElement;
		expect(nativeOpt.checked).toBe(false);
		expect(ariaOpt.getAttribute("aria-checked")).toBe("false");
		expect(ashbyNoBtn.getAttribute("aria-pressed")).toBe("true");
		expect(result.filledCount).toBe(3);
		expect(result.outcomes.every((o) => o.status === "filled")).toBe(true);
		expect(result.missingFields).toHaveLength(0);
		expect(result.completionStatus).toBe("complete");
		await win.close();
	});
});

describe("unmounted file chips and cover letter overwrite cleanup", () => {
	const makePdfPayload = (fileName: string) => ({
		fileName,
		mimeType: "application/pdf",
		base64Chunks: [Buffer.from("%PDF-1.4\n%%EOF\n").toString("base64")],
	});

	test("hasScopedAttachmentChip scopes by section regex and traverses open Shadow DOM", async () => {
		const win = new Window({ url: "https://boards.greenhouse.io/acme/jobs/301" });
		try {
			win.document.write(`
				<html><body>
					<form>
						<div id="resume_section">
							<label>Resume/CV</label>
							<div class="chip"><span>Alex_Resume.pdf</span></div>
						</div>
						<div id="shadow_host"></div>
					</form>
				</body></html>
			`);
			const doc = win.document as unknown as Document;
			const host = doc.getElementById("shadow_host") as HTMLElement;
			const shadow = host.attachShadow({ mode: "open" });
			shadow.innerHTML = `
				<div class="cover-section">
					<label>Cover Letter</label>
					<div class="chip"><span>Alex_Cover_Letter.pdf</span></div>
				</div>
			`;

			expect(
				hasScopedAttachmentChip(doc, {
					targetSectionRe: /\bresume\b|\bcv\b/i,
					otherSectionRe: /\bcover\s*letter\b/i,
					fileName: "  alex_resume.pdf ",
				}),
			).toBe(true);
			expect(
				hasScopedAttachmentChip(doc, {
					targetSectionRe: /\bcover\s*letter\b/i,
					otherSectionRe: /\bresume\b|\bcv\b/i,
					fileName: "Alex_Resume.pdf",
				}),
			).toBe(false);
			expect(
				hasScopedAttachmentChip(doc, {
					targetSectionRe: /\bcover\s*letter\b/i,
					otherSectionRe: /\bresume\b|\bcv\b/i,
					fileName: "Alex_Cover_Letter.pdf",
				}),
			).toBe(true);
			expect(
				hasScopedAttachmentChip(doc, {
					targetSectionRe: /\bcover\s*letter\b/i,
					otherSectionRe: /\bresume\b|\bcv\b/i,
					fileName: "Missing_File.pdf",
				}),
			).toBe(false);
		} finally {
			await win.close();
		}
	});

	test("preserves filledCount and completionStatus when ATS unmounts resume input into a matching chip", async () => {
		const url = "https://boards.greenhouse.io/acme/jobs/302";
		const win = new Window({ url });
		try {
			win.document.write(`
				<html><body>
					<form id="application_form">
						<div id="resume_wrapper" class="field">
							<label for="resume_file">Resume/CV *</label>
							<input id="resume_file" name="resume" type="file" required />
						</div>
					</form>
				</body></html>
			`);
			const doc = win.document as unknown as Document;
			const wrapper = doc.getElementById("resume_wrapper") as HTMLElement;
			const resumeInput = doc.getElementById("resume_file") as HTMLInputElement;

			// Simulate Greenhouse unmounting <input type="file"> and rendering an attached filename chip
			resumeInput.addEventListener("change", () => {
				const attachedName = resumeInput.files?.[0]?.name ?? "";
				resumeInput.remove();
				const chip = doc.createElement("div");
				chip.className = "attached-file";
				chip.innerHTML = `<span class="filename">${attachedName}</span><button type="button" aria-label="Remove resume">×</button>`;
				wrapper.appendChild(chip);
			});

			const result = await fillForm(doc, url, {
				profile: makeProfile(),
				resumeFile: makePdfPayload("Alex_Resume_2026.pdf"),
				delayRangeMs: [0, 0],
			});

			expect(result.filledCount).toBe(1);
			expect(result.completionStatus).toBe("complete");
			expect(result.missingFields).toHaveLength(0);
			expect(result.outcomes).toHaveLength(1);
			expect(result.outcomes[0]?.status).toBe("filled");
			expect(result.outcomes[0]?.valueApplied).toBe("Alex_Resume_2026.pdf");
		} finally {
			await win.close();
		}
	});

	test("downgrades unmounted file input to skipped when no matching filename chip is rendered", async () => {
		const url = "https://boards.greenhouse.io/acme/jobs/303";
		const win = new Window({ url });
		try {
			win.document.write(`
				<html><body>
					<form id="application_form">
						<div id="resume_wrapper" class="field">
							<label for="resume_file">Resume/CV *</label>
							<input id="resume_file" name="resume" type="file" required />
						</div>
					</form>
				</body></html>
			`);
			const doc = win.document as unknown as Document;
			const wrapper = doc.getElementById("resume_wrapper") as HTMLElement;
			const resumeInput = doc.getElementById("resume_file") as HTMLInputElement;

			// Simulate an upload rejection that unmounts the input without rendering a matching chip
			resumeInput.addEventListener("change", () => {
				resumeInput.remove();
				const err = doc.createElement("div");
				err.textContent = "Upload failed. Please try again.";
				wrapper.appendChild(err);
			});

			const result = await fillForm(doc, url, {
				profile: makeProfile(),
				resumeFile: makePdfPayload("Alex_Resume_2026.pdf"),
				delayRangeMs: [0, 0],
			});

			expect(result.filledCount).toBe(0);
			expect(result.completionStatus).toBe("empty");
			expect(result.outcomes).toHaveLength(1);
			expect(result.outcomes[0]?.status).toBe("skipped");
			expect(result.outcomes[0]?.valueApplied).toBeUndefined();
		} finally {
			await win.close();
		}
	});

	test("overwriteExisting clears both stale resume and cover letter chips, remounts inputs, and preserves verified fills", async () => {
		const url = "https://boards.greenhouse.io/acme/jobs/304";
		const win = new Window({ url });
		try {
			win.document.write(`
				<html><body>
					<form id="application_form">
						<div id="resume_section">
							<label>Resume/CV *</label>
							<div id="resume_slot">
								<span>ResumeA.pdf</span>
								<button id="remove_resume" type="button" aria-label="Remove resume">×</button>
							</div>
						</div>
						<div id="cover_section">
							<label>Cover Letter</label>
							<div id="cover_slot">
								<span>CoverLetterA.pdf</span>
								<button id="remove_cover" type="button" aria-label="Remove cover letter">×</button>
							</div>
						</div>
					</form>
				</body></html>
			`);
			const doc = win.document as unknown as Document;
			let resumeRemoveClicks = 0;
			let coverRemoveClicks = 0;

			const wireRemountableInput = (
				slotId: string,
				inputId: string,
				inputName: string,
				ariaLabel: string,
				removeAriaLabel: string,
			) => {
				const slot = doc.getElementById(slotId) as HTMLElement;
				slot.innerHTML = `<input id="${inputId}" name="${inputName}" type="file" aria-label="${ariaLabel}" />`;
				const input = doc.getElementById(inputId) as HTMLInputElement;
				input.addEventListener("change", () => {
					const fileName = input.files?.[0]?.name ?? "";
					slot.innerHTML = `<span>${fileName}</span><button type="button" aria-label="${removeAriaLabel}">×</button>`;
				});
			};

			doc.getElementById("remove_resume")?.addEventListener("click", () => {
				resumeRemoveClicks += 1;
				wireRemountableInput("resume_slot", "resume_input", "resume", "Resume/CV", "Remove resume");
			});
			doc.getElementById("remove_cover")?.addEventListener("click", () => {
				coverRemoveClicks += 1;
				wireRemountableInput(
					"cover_slot",
					"cover_input",
					"cover_letter",
					"Cover Letter",
					"Remove cover letter",
				);
			});

			const result = await fillForm(doc, url, {
				profile: makeProfile(),
				resumeFile: makePdfPayload("ResumeB.pdf"),
				coverLetterFile: makePdfPayload("CoverLetterB.pdf"),
				overwriteExisting: true,
				delayRangeMs: [0, 0],
			});

			expect(resumeRemoveClicks).toBe(1);
			expect(coverRemoveClicks).toBe(1);
			expect(result.filledCount).toBe(2);
			expect(result.completionStatus).toBe("complete");
			expect(result.outcomes.map((o) => ({ status: o.status, value: o.valueApplied }))).toEqual([
				{ status: "filled", value: "ResumeB.pdf" },
				{ status: "filled", value: "CoverLetterB.pdf" },
			]);
			expect(doc.getElementById("resume_slot")?.textContent).toContain("ResumeB.pdf");
			expect(doc.getElementById("cover_slot")?.textContent).toContain("CoverLetterB.pdf");

			// Re-running with the same cover letter filename must not click its remove button again
			let secondCoverClicks = 0;
			doc
				.querySelector('#cover_slot button[aria-label="Remove cover letter"]')
				?.addEventListener("click", () => {
					secondCoverClicks += 1;
				});
			await fillForm(doc, url, {
				profile: makeProfile(),
				resumeFile: makePdfPayload("ResumeB.pdf"),
				coverLetterFile: makePdfPayload("CoverLetterB.pdf"),
				overwriteExisting: true,
				delayRangeMs: [0, 0],
			});
			expect(secondCoverClicks).toBe(0);
		} finally {
			await win.close();
		}
	});

	test("clearScopedAttachmentChip reads data-filename on truncated/icon chips and skips when data-filename matches skipIfMatchesFileName", async () => {
		const win = new Window({ url: "https://boards.greenhouse.io/acme/jobs/305" });
		try {
			win.document.write(`
				<html><body>
					<form>
						<div id="resume_section">
							<label>Resume/CV *</label>
							<div id="resume_chip">
								<span data-filename="Staff_Resume_2026.pdf">Staff...</span>
								<button id="remove_resume" type="button" aria-label="Remove resume">×</button>
							</div>
						</div>
					</form>
				</body></html>
			`);
			const doc = win.document as unknown as Document;
			let removeClicks = 0;
			doc.getElementById("remove_resume")?.addEventListener("click", () => {
				removeClicks += 1;
			});

			// hasScopedAttachmentChip matches via data-filename
			expect(
				hasScopedAttachmentChip(doc, {
					targetSectionRe: /\bresume\b|\bcv\b/i,
					otherSectionRe: /\bcover\s*letter\b/i,
					fileName: "Staff_Resume_2026.pdf",
				}),
			).toBe(true);

			// clearScopedAttachmentChip skips when data-filename matches skipIfMatchesFileName
			const skipped = clearScopedAttachmentChip(doc, {
				targetSectionRe: /\bresume\b|\bcv\b/i,
				otherSectionRe: /\bcover\s*letter\b/i,
				skipIfMatchesFileName: "Staff_Resume_2026.pdf",
			});
			expect(skipped).toBe(false);
			expect(removeClicks).toBe(0);

			// clearScopedAttachmentChip clicks remove when data-filename differs from target
			const cleared = clearScopedAttachmentChip(doc, {
				targetSectionRe: /\bresume\b|\bcv\b/i,
				otherSectionRe: /\bcover\s*letter\b/i,
				skipIfMatchesFileName: "Principal_Resume_2026.pdf",
			});
			expect(cleared).toBe(true);
			expect(removeClicks).toBe(1);
		} finally {
			await win.close();
		}
	});

	test("distillDom sets hasAttachmentChip only for scoped resume or cover-letter chips", async () => {
		const url = "https://boards.greenhouse.io/acme/jobs/306";
		const win = new Window({ url });
		try {
			// Unrelated filename outside resume/cover-letter sections must NOT set hasAttachmentChip
			win.document.write(`
				<html><body>
					<main>
						<div class="job-description">
							<p>Download our benefits handbook: <span>Benefits_Guide_2026.pdf</span></p>
						</div>
						<form>
							<label for="first_name">First Name</label>
							<input id="first_name" name="first_name" type="text" />
						</form>
					</main>
				</body></html>
			`);
			const doc = win.document as unknown as Document;
			const unrelatedScan = distillDom(doc, url, 0);
			expect(unrelatedScan.hasFileInput).toBe(false);
			expect(unrelatedScan.hasAttachmentChip).toBe(false);

			// Scoped cover-letter chip using data-filename without a mounted file input sets hasAttachmentChip: true
			const form = doc.querySelector("form") as HTMLFormElement;
			const coverSection = doc.createElement("div");
			coverSection.innerHTML = `
				<label>Cover Letter</label>
				<div class="chip">
					<span data-filename="Tailored_Cover_Letter.pdf">📎</span>
					<button type="button" aria-label="Remove cover letter">×</button>
				</div>
			`;
			form.appendChild(coverSection);

			const chipScan = distillDom(doc, url, 0);
			expect(chipScan.hasFileInput).toBe(false);
			expect(chipScan.hasAttachmentChip).toBe(true);
		} finally {
			await win.close();
		}
	});

	test("fillForm with replaceDocuments: true and overwriteExisting: false swaps unmounted chips while preserving manual text fields", async () => {
		const url = "https://boards.greenhouse.io/acme/jobs/307";
		const win = new Window({ url });
		try {
			win.document.write(`
				<html><body>
					<form id="application_form">
						<label for="first_name">First Name</label>
						<input id="first_name" name="first_name" type="text" value="ManualFirst" />
						<div id="resume_section">
							<label>Resume/CV *</label>
							<div id="resume_slot">
								<span data-filename="OldResume.pdf">Old...</span>
								<button id="remove_resume" type="button" aria-label="Remove resume">×</button>
							</div>
						</div>
						<div id="cover_section">
							<label>Cover Letter</label>
							<div id="cover_slot">
								<span data-filename="OldCover.pdf">OldCL...</span>
								<button id="remove_cover" type="button" aria-label="Remove cover letter">×</button>
							</div>
						</div>
					</form>
				</body></html>
			`);
			const doc = win.document as unknown as Document;

			doc.getElementById("remove_resume")?.addEventListener("click", () => {
				const slot = doc.getElementById("resume_slot") as HTMLElement;
				slot.innerHTML = `<input id="resume_input" name="resume" type="file" aria-label="Resume/CV" />`;
			});
			doc.getElementById("remove_cover")?.addEventListener("click", () => {
				const slot = doc.getElementById("cover_slot") as HTMLElement;
				slot.innerHTML = `<input id="cover_input" name="cover_letter" type="file" aria-label="Cover Letter" />`;
			});

			const result = await fillForm(doc, url, {
				profile: makeProfile(),
				resumeFile: makePdfPayload("NewResume.pdf"),
				coverLetterFile: makePdfPayload("NewCover.pdf"),
				overwriteExisting: false,
				replaceDocuments: true,
				delayRangeMs: [0, 0],
			});

			expect((doc.getElementById("first_name") as HTMLInputElement).value).toBe("ManualFirst");
			expect((doc.getElementById("resume_input") as HTMLInputElement).files?.[0]?.name).toBe(
				"NewResume.pdf",
			);
			expect((doc.getElementById("cover_input") as HTMLInputElement).files?.[0]?.name).toBe(
				"NewCover.pdf",
			);
			expect(result.filledCount).toBe(2);
		} finally {
			await win.close();
		}
	});

	test("fillForm attaches coverLetterFile to generic-label file inputs matched via name, id, or aria-label", async () => {
		const url = "https://careers.example.com/apply/308";
		const win = new Window({ url });
		try {
			win.document.write(`
				<html><body>
					<form>
						<div>
							<label for="cl_by_name">Attach</label>
							<input id="cl_by_name" name="cover_letter" type="file" />
						</div>
						<div>
							<label for="cover_letter">Attach</label>
							<input id="cover_letter" name="doc_upload_2" type="file" />
						</div>
						<div>
							<label for="cl_by_aria">Attach</label>
							<input id="cl_by_aria" name="doc_upload_3" type="file" aria-label="Upload cover-letter" />
						</div>
					</form>
				</body></html>
			`);
			const doc = win.document as unknown as Document;

			const result = await fillForm(doc, url, {
				profile: makeProfile(),
				resumeFile: makePdfPayload("Resume.pdf"),
				coverLetterFile: makePdfPayload("CoverLetter.pdf"),
				overwriteExisting: false,
				delayRangeMs: [0, 0],
			});

			expect((doc.getElementById("cl_by_name") as HTMLInputElement).files?.[0]?.name).toBe(
				"CoverLetter.pdf",
			);
			expect((doc.getElementById("cover_letter") as HTMLInputElement).files?.[0]?.name).toBe(
				"CoverLetter.pdf",
			);
			expect((doc.getElementById("cl_by_aria") as HTMLInputElement).files?.[0]?.name).toBe(
				"CoverLetter.pdf",
			);
			expect(result.filledCount).toBe(3);
			expect(result.outcomes.every((o) => o.status === "filled")).toBe(true);
		} finally {
			await win.close();
		}
	});

	test("valuesMatchAfterFill with kind='file' normalizes basenames, allows bounded chip chrome, and rejects mismatched or empty filenames", () => {
		expect(valuesMatchAfterFill("Jane_Doe_Resume.pdf", "Jane_Doe_Resume.pdf", "file")).toBe(true);
		expect(
			valuesMatchAfterFill("Jane_Doe_Resume.pdf", "C:\\fakepath\\Jane_Doe_Resume.pdf", "file"),
		).toBe(true);
		expect(
			valuesMatchAfterFill("Jane_Doe_Resume.pdf", "/Users/jane/Jane_Doe_Resume.pdf", "file"),
		).toBe(true);
		expect(valuesMatchAfterFill("Jane_Doe_Resume.pdf", "Jane_Doe_Resume.pdf×", "file")).toBe(true);
		expect(valuesMatchAfterFill("Jane_Doe_Resume.pdf", "Jane_Doe_Resume.pdf Remove", "file")).toBe(
			true,
		);
		expect(valuesMatchAfterFill("Jane_Doe_Resume.pdf", "✓ Jane_Doe_Resume.pdf ×", "file")).toBe(
			true,
		);

		expect(valuesMatchAfterFill("Jane_Doe_Resume.pdf", "", "file")).toBe(false);
		expect(valuesMatchAfterFill("Jane_Doe_Resume.pdf", "Other_Resume.pdf", "file")).toBe(false);
		expect(valuesMatchAfterFill("Jane_Doe_Resume.pdf", "Old_Jane_Doe_Resume.pdf", "file")).toBe(
			false,
		);
		expect(valuesMatchAfterFill("Jane_Doe_Resume.pdf", "Jane_Doe_Resume.pdf_v2.pdf", "file")).toBe(
			false,
		);
		expect(valuesMatchAfterFill("Jane_Doe_Resume.pdf", "Upload Jane_Doe_Resume.pdf", "file")).toBe(
			false,
		);

		// Non-file kinds remain strict
		expect(valuesMatchAfterFill("Jane_Doe_Resume.pdf", "Jane_Doe_Resume.pdf Remove", "text")).toBe(
			false,
		);
	});

	test("fillForm post-fill audit keeps mounted file input filled when input.files resets and chip renders with nested remove button chrome", async () => {
		const url = "https://boards.greenhouse.io/acme/jobs/309";
		const win = new Window({ url });
		try {
			win.document.write(`
				<html><body>
					<form id="application_form">
						<div class="field" id="resume_section">
							<label for="resume_file">Resume/CV *</label>
							<input id="resume_file" name="resume" type="file" required />
							<div id="resume_chip_host"></div>
						</div>
					</form>
				</body></html>
			`);
			const doc = win.document as unknown as Document;
			const input = doc.getElementById("resume_file") as HTMLInputElement;
			const chipHost = doc.getElementById("resume_chip_host") as HTMLElement;

			input.addEventListener("change", () => {
				const attachedName = input.files?.[0]?.name ?? "";
				input.files = new win.DataTransfer().files as unknown as FileList;
				setTimeout(() => {
					chipHost.innerHTML = `<div class="file-chip"><span>${attachedName}</span> <button type="button">Remove</button></div>`;
				}, 20);
			});

			const result = await fillForm(doc, url, {
				profile: makeProfile(),
				resumeFile: makePdfPayload("Jane_Doe_Resume.pdf"),
				delayRangeMs: [0, 0],
			});

			expect(input.isConnected).toBe(true);
			expect(input.files?.length ?? 0).toBe(0);
			expect(result.filledCount).toBe(1);
			expect(result.missingFields).toHaveLength(0);
			expect(result.completionStatus).toBe("complete");
			expect(result.outcomes[0]?.status).toBe("filled");
			expect(result.outcomes[0]?.valueApplied).toBe("Jane_Doe_Resume.pdf");
		} finally {
			await win.close();
		}
	});

	test("fillForm post-fill audit verifies mounted file input via scoped section chip when chip renders outside immediate input wrapper", async () => {
		const url = "https://boards.greenhouse.io/acme/jobs/310";
		const win = new Window({ url });
		try {
			win.document.write(`
				<html><body>
					<form id="application_form">
						<section id="resume_section">
							<h2>Resume/CV</h2>
							<div class="upload-trigger">
								<label for="resume_file">Resume *</label>
								<input id="resume_file" name="resume" type="file" required />
							</div>
							<div id="external_chip_list"></div>
						</section>
					</form>
				</body></html>
			`);
			const doc = win.document as unknown as Document;
			const input = doc.getElementById("resume_file") as HTMLInputElement;
			const chipList = doc.getElementById("external_chip_list") as HTMLElement;

			input.addEventListener("change", () => {
				const attachedName = input.files?.[0]?.name ?? "";
				input.files = new win.DataTransfer().files as unknown as FileList;
				chipList.innerHTML = `<div><span>${attachedName}</span><button type="button" aria-label="Remove">×</button></div>`;
			});

			const result = await fillForm(doc, url, {
				profile: makeProfile(),
				resumeFile: makePdfPayload("Jane_Doe_Resume.pdf"),
				delayRangeMs: [0, 0],
			});

			expect(input.isConnected).toBe(true);
			expect(result.filledCount).toBe(1);
			expect(result.missingFields).toHaveLength(0);
			expect(result.completionStatus).toBe("complete");
			expect(result.outcomes[0]?.status).toBe("filled");
		} finally {
			await win.close();
		}
	});

	test("fillForm post-fill audit marks genuinely rejected or mismatched file upload as needs_manual and keeps it in missingFields", async () => {
		const url = "https://boards.greenhouse.io/acme/jobs/311";
		const win = new Window({ url });
		try {
			win.document.write(`
				<html><body>
					<form id="application_form">
						<div class="field" id="resume_section">
							<label for="resume_file">Resume/CV *</label>
							<input id="resume_file" name="resume" type="file" required />
							<div id="resume_chip_host"></div>
						</div>
					</form>
				</body></html>
			`);
			const doc = win.document as unknown as Document;
			const input = doc.getElementById("resume_file") as HTMLInputElement;
			const chipHost = doc.getElementById("resume_chip_host") as HTMLElement;

			input.addEventListener("change", () => {
				// Reject upload: clear input.files and render a different filename chip
				input.files = new win.DataTransfer().files as unknown as FileList;
				chipHost.innerHTML = `<div class="file-chip"><span>Unrelated_Doc.pdf</span><button type="button">×</button></div>`;
			});

			const result = await fillForm(doc, url, {
				profile: makeProfile(),
				resumeFile: makePdfPayload("Jane_Doe_Resume.pdf"),
				delayRangeMs: [0, 0],
			});

			expect(result.filledCount).toBe(0);
			expect(result.outcomes[0]?.status).toBe("needs_manual");
			expect(result.missingFields.map((f) => f.id)).toContain("resume_file");
		} finally {
			await win.close();
		}
	});
});

describe("strict numeric verification & non-numeric placeholder rejection", () => {
	test("valuesMatchAfterFill rejects non-numeric placeholders while preserving valid currency and decimal matches", () => {
		expect(valuesMatchAfterFill("0", "N/A", "number")).toBe(false);
		expect(valuesMatchAfterFill("0", "MM", "number")).toBe(false);
		expect(valuesMatchAfterFill("0", "$", "number")).toBe(false);
		expect(valuesMatchAfterFill("N/A", "MM", "number")).toBe(false);
		expect(valuesMatchAfterFill("0", "-", "number")).toBe(false);
		expect(valuesMatchAfterFill("0", ".", "number")).toBe(false);
		expect(valuesMatchAfterFill("0", "USD", "number")).toBe(false);
		expect(valuesMatchAfterFill("5", "5 years", "number")).toBe(false);

		expect(valuesMatchAfterFill("0", "0", "number")).toBe(true);
		expect(valuesMatchAfterFill("0", "0.00", "number")).toBe(true);
		expect(valuesMatchAfterFill("$120,000", "120000", "number")).toBe(true);
		expect(valuesMatchAfterFill("120000", "USD 120,000", "number")).toBe(true);
		expect(valuesMatchAfterFill("-12.5", "-12.50", "number")).toBe(true);
		expect(valuesMatchAfterFill("-$12.50", "-12.5", "number")).toBe(true);
	});

	test("fillForm flags numeric and split-date fields displaying non-numeric placeholders as value_mismatch", async () => {
		const url = "https://careers.example.com/apply/numeric-placeholder";
		const win = new Window({ url });
		try {
			win.document.write(`
				<html><body>
					<form>
						<label for="years_exp">Years of Experience *</label>
						<input id="years_exp" name="years_experience" type="text" inputmode="numeric" required />

						<label for="exp_month">Start Month *</label>
						<input id="exp_month" name="experience_start_month" type="text" placeholder="MM" required />
					</form>
				</body></html>
			`);
			const doc = win.document as unknown as Document;
			const yearsEl = doc.getElementById("years_exp") as HTMLInputElement;
			const monthEl = doc.getElementById("exp_month") as HTMLInputElement;

			// Simulate page scripts replacing filled values with non-numeric placeholders
			yearsEl.addEventListener("input", () => {
				yearsEl.value = "N/A";
			});
			monthEl.addEventListener("blur", () => {
				monthEl.value = "MM";
			});

			const dict: DictionaryEntry[] = [
				{
					id: "d-years-zero",
					normalizedLabel: "years of experience",
					keywords: ["years", "experience"],
					answerValue: "0",
					fieldType: "number",
					createdAt: "2026-12-15T00:00:00Z",
					usageCount: 1,
				},
			];

			const profile = makeProfile({
				experience: [
					{
						id: "exp-1",
						company: "Acme Corp",
						title: "Engineer",
						location: "Remote",
						startDate: "2023-05",
						endDate: "Present",
						current: true,
						summary: "",
						bullets: [],
					},
				],
			});

			const scan = distillDom(doc, url);
			const numericSummary = {
				...scan,
				fields: scan.fields.map((f) =>
					f.id === "years_exp" ? { ...f, kind: "number" as const } : f,
				),
			};

			const result = await fillForm(doc, url, {
				profile,
				dictionary: dict,
				initialSummary: numericSummary,
				delayRangeMs: [0, 0],
				applyHighlights: false,
			});

			const yearsOutcome = result.outcomes.find((o) => o.label.includes("Years of Experience"));
			const monthOutcome = result.outcomes.find((o) => o.label.includes("Start Month"));

			expect(yearsOutcome?.status).toBe("needs_manual");
			expect(yearsOutcome?.attentionReason).toBe("value_mismatch");
			expect(monthOutcome?.status).toBe("needs_manual");
			expect(monthOutcome?.attentionReason).toBe("value_mismatch");
			expect(result.filledCount).toBe(0);
			expect(result.missingFields.map((f) => f.id)).toContain("years_exp");
			expect(result.missingFields.map((f) => f.id)).toContain("exp_month");
		} finally {
			await win.close();
		}
	});
});

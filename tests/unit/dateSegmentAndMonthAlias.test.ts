import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import {
	ashbyAdapter,
	bamboohrAdapter,
	distillDom,
	fillCombobox,
	fillForm,
	formatDateForField,
	genericAdapter,
	getMonthAliases,
	greenhouseAdapter,
	icimsAdapter,
	leverAdapter,
	resolveGenericDateSegment,
	resolveMonthNumber,
	ripplingAdapter,
	scoreOptionMatch,
	selectBestOption,
	smartrecruitersAdapter,
	taleoAdapter,
	valuesMatchAfterFill,
	workableAdapter,
	workdayAdapter,
} from "../../src/core/engine";
import type { AtsAdapter, FieldIdentity } from "../../src/core/engine/adapters/types";
import {
	CandidateProfileSchema,
	type DictionaryEntry,
	type FieldKind,
} from "../../src/core/schema";

const GREENHOUSE_URL = "https://boards.greenhouse.io/acmegames/jobs/9090";
const GENERIC_URL = "https://careers.example.com/apply/123";

function makeField(overrides: Partial<FieldIdentity>): FieldIdentity {
	return {
		name: "",
		id: "",
		label: "",
		normalizedLabel: "",
		ariaLabel: "",
		placeholder: "",
		kind: "text",
		...overrides,
	};
}

function makeEducationProfile() {
	return CandidateProfileSchema.parse({
		personal: {
			firstName: "Ada",
			lastName: "Lovelace",
			fullName: "Ada Lovelace",
			email: "ada@example.com",
		},
		experience: [
			{
				id: "exp-1",
				company: "Analytical Engines Inc",
				title: "Principal Engineer",
				location: "London",
				startDate: "2021-01",
				endDate: "2024-05",
				current: false,
				summary: "Designed algorithms.",
				bullets: [],
			},
		],
		education: [
			{
				id: "edu-1",
				school: "University of London",
				degree: "Bachelor of Science",
				fieldOfStudy: "Mathematics",
				startDate: "2016-01",
				endDate: "2020-05",
				gpa: "4.0",
			},
		],
	});
}

describe("resolveGenericDateSegment fallback and adapter parity", () => {
	const nonWorkdayAdapters: readonly AtsAdapter[] = [
		greenhouseAdapter,
		leverAdapter,
		ashbyAdapter,
		icimsAdapter,
		smartrecruitersAdapter,
		bamboohrAdapter,
		taleoAdapter,
		ripplingAdapter,
		workableAdapter,
		genericAdapter,
	];

	test("resolves year segment for Graduation Year, First Year Attended, and Last Year Attended across all 10 non-Workday adapters and all 4 control kinds", () => {
		const splitYearLabels = [
			{
				label: "Graduation Year",
				normalizedLabel: "graduation year",
				expectedKey: "educationEndDate",
			},
			{
				label: "First Year Attended",
				normalizedLabel: "first year attended",
				expectedKey: "educationStartDate",
			},
			{
				label: "Last Year Attended",
				normalizedLabel: "last year attended",
				expectedKey: "educationEndDate",
			},
		] as const;

		const controlKinds: readonly FieldKind[] = ["text", "select", "combobox", "number"];

		for (const adapter of nonWorkdayAdapters) {
			for (const spec of splitYearLabels) {
				for (const kind of controlKinds) {
					const field = makeField({
						label: spec.label,
						normalizedLabel: spec.normalizedLabel,
						kind,
					});
					expect(adapter.resolveCanonicalKey(field)).toBe(spec.expectedKey);
					const segment = adapter.resolveDateSegment?.(field) ?? resolveGenericDateSegment(field);
					expect(segment).toBe("year");
					expect(formatDateForField("2020-05", segment, kind)).toBe("2020");
				}
			}
		}
	});

	test("resolves month and day segments from labels, attributes, placeholders, and select option sets", () => {
		expect(
			resolveGenericDateSegment(
				makeField({ label: "Start Month", normalizedLabel: "start month", kind: "select" }),
			),
		).toBe("month");
		expect(
			resolveGenericDateSegment(
				makeField({
					label: "Graduation Month",
					normalizedLabel: "graduation month",
					kind: "combobox",
				}),
			),
		).toBe("month");
		expect(
			resolveGenericDateSegment(makeField({ name: "education[0][start_day]", kind: "text" })),
		).toBe("day");
		expect(
			resolveGenericDateSegment(
				makeField({ label: "Start Date", ariaLabel: "Month", placeholder: "MM", kind: "text" }),
			),
		).toBe("month");
		expect(
			resolveGenericDateSegment(
				makeField({ label: "Start Date", placeholder: "YYYY", kind: "text" }),
			),
		).toBe("year");
		expect(
			resolveGenericDateSegment(
				makeField({ label: "Start Date", placeholder: "DD", kind: "text" }),
			),
		).toBe("day");

		const win = new Window({ url: GENERIC_URL });
		win.document.write(`
			<select id="unnamed-months">
				<option value="">Select...</option>
				<option value="1">January</option>
				<option value="2">February</option>
				<option value="3">March</option>
				<option value="4">April</option>
				<option value="5">May</option>
				<option value="6">June</option>
				<option value="7">July</option>
				<option value="8">August</option>
				<option value="9">September</option>
				<option value="10">October</option>
				<option value="11">November</option>
				<option value="12">December</option>
			</select>
			<select id="unnamed-years">
				<option value="">Select...</option>
				<option value="2018">2018</option>
				<option value="2019">2019</option>
				<option value="2020">2020</option>
				<option value="2021">2021</option>
			</select>
			<select id="unnamed-days">
				<option value="">Select...</option>
				${Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join("")}
			</select>
		`);
		const doc = win.document as unknown as Document;

		expect(
			resolveGenericDateSegment(
				makeField({ label: "Start Date", normalizedLabel: "start date", kind: "select" }),
				doc.getElementById("unnamed-months"),
			),
		).toBe("month");
		expect(
			resolveGenericDateSegment(
				makeField({ label: "Start Date", normalizedLabel: "start date", kind: "select" }),
				doc.getElementById("unnamed-years"),
			),
		).toBe("year");
		expect(
			resolveGenericDateSegment(
				makeField({ label: "Start Date", normalizedLabel: "start date", kind: "select" }),
				doc.getElementById("unnamed-days"),
			),
		).toBe("day");
	});

	test("does not classify full single-input date controls as a single segment", () => {
		expect(
			resolveGenericDateSegment(
				makeField({
					label: "Start Date",
					normalizedLabel: "start date",
					kind: "date",
				}),
			),
		).toBeNull();
		expect(
			resolveGenericDateSegment(
				makeField({
					label: "Graduation Year",
					normalizedLabel: "graduation year",
					kind: "date",
				}),
			),
		).toBeNull();
		expect(
			resolveGenericDateSegment(
				makeField({
					label: "Start Date",
					normalizedLabel: "start date",
					placeholder: "MM/DD/YYYY",
					kind: "text",
				}),
			),
		).toBeNull();
		expect(
			resolveGenericDateSegment(
				makeField({
					label: "Graduation Date (MM/YYYY)",
					normalizedLabel: "graduation date mm yyyy",
					placeholder: "MM/YYYY",
					kind: "text",
				}),
			),
		).toBeNull();
		expect(
			resolveGenericDateSegment(
				makeField({
					label: "Start Month / Year",
					normalizedLabel: "start month year",
					kind: "text",
				}),
			),
		).toBeNull();
	});

	test("preserves workdayAdapter.resolveDateSegment priority for Workday dateSection tokens", () => {
		const monthField = makeField({
			id: "workExperience-1--startDate-dateSectionMonth-input",
			name: "dateSectionMonth-input",
			automationId: "dateSectionMonth-input",
			label: "Start Date",
			normalizedLabel: "start date",
			kind: "date",
		});
		const dayField = makeField({
			id: "workExperience-1--startDate-dateSectionDay-input",
			name: "dateSectionDay-input",
			automationId: "dateSectionDay-input",
			label: "Start Date",
			normalizedLabel: "start date",
			kind: "date",
		});
		const yearField = makeField({
			id: "workExperience-1--startDate-dateSectionYear-input",
			name: "dateSectionYear-input",
			automationId: "dateSectionYear-input",
			label: "Start Date",
			normalizedLabel: "start date",
			kind: "date",
		});

		expect(workdayAdapter.resolveDateSegment?.(monthField)).toBe("month");
		expect(workdayAdapter.resolveDateSegment?.(dayField)).toBe("day");
		expect(workdayAdapter.resolveDateSegment?.(yearField)).toBe("year");
	});
});

describe("month alias matching in optionMatcher, selectBestOption, and fillCombobox", () => {
	test("resolveMonthNumber and getMonthAliases cover all 12 months", () => {
		expect(resolveMonthNumber("01")).toBe(1);
		expect(resolveMonthNumber("1")).toBe(1);
		expect(resolveMonthNumber("Jan")).toBe(1);
		expect(resolveMonthNumber("January")).toBe(1);
		expect(resolveMonthNumber("05")).toBe(5);
		expect(resolveMonthNumber("May")).toBe(5);
		expect(resolveMonthNumber("Sept.")).toBe(9);
		expect(resolveMonthNumber("12")).toBe(12);
		expect(resolveMonthNumber("Dec")).toBe(12);
		expect(resolveMonthNumber("13")).toBeNull();
		expect(resolveMonthNumber("00")).toBeNull();

		expect(getMonthAliases("01")).toEqual(["01", "1", "jan", "january"]);
		expect(getMonthAliases("05")).toEqual(["05", "5", "may"]);
		expect(getMonthAliases("12")).toEqual(["12", "dec", "december"]);
		expect(getMonthAliases("not-a-month")).toEqual([]);
	});

	test("selectBestOption matches month names, abbreviations, unpadded numerals, and preserves exact match priority", () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<select id="may-may">
				<option value="">Select month</option>
				<option value="April">April</option>
				<option value="May">May</option>
				<option value="June">June</option>
			</select>
			<select id="may-5">
				<option value="">Select month</option>
				<option value="4">April</option>
				<option value="5">May</option>
				<option value="6">June</option>
			</select>
			<select id="five-five">
				<option value="">Select month</option>
				<option value="4">4</option>
				<option value="5">5</option>
				<option value="6">6</option>
			</select>
			<select id="may-05">
				<option value="">Select month</option>
				<option value="04">April</option>
				<option value="05">May</option>
				<option value="06">June</option>
			</select>
			<select id="jan-abbr">
				<option value="">Select month</option>
				<option value="Jan">Jan</option>
				<option value="Feb">Feb</option>
			</select>
			<select id="exact-priority">
				<option value="">Select month</option>
				<option value="May">May</option>
				<option value="05">05</option>
			</select>
		`);
		const doc = win.document as unknown as Document;

		const mayMay = doc.getElementById("may-may") as HTMLSelectElement;
		expect(selectBestOption(mayMay, "05", { isMonthContext: true })).toBe("May");
		expect(mayMay.value).toBe("May");

		const may5 = doc.getElementById("may-5") as HTMLSelectElement;
		expect(selectBestOption(may5, "05", { isMonthContext: true })).toBe("May");
		expect(may5.value).toBe("5");

		const fiveFive = doc.getElementById("five-five") as HTMLSelectElement;
		expect(selectBestOption(fiveFive, "05", { isMonthContext: true })).toBe("5");
		expect(fiveFive.value).toBe("5");

		const may05 = doc.getElementById("may-05") as HTMLSelectElement;
		expect(selectBestOption(may05, "05", { isMonthContext: true })).toBe("May");
		expect(may05.value).toBe("05");

		const janAbbr = doc.getElementById("jan-abbr") as HTMLSelectElement;
		expect(selectBestOption(janAbbr, "01", { isMonthContext: true })).toBe("Jan");
		expect(janAbbr.value).toBe("Jan");

		const exactPriority = doc.getElementById("exact-priority") as HTMLSelectElement;
		expect(selectBestOption(exactPriority, "05", { isMonthContext: true })).toBe("05");
		expect(exactPriority.value).toBe("05");
	});

	test("does not apply month aliases to non-month numeric dropdowns", () => {
		expect(scoreOptionMatch("05", "May")).toBe(0);
		expect(scoreOptionMatch("05", "5")).toBe(0);
		expect(scoreOptionMatch("05", "May", { isMonthContext: true })).toBe(0.95);
		expect(scoreOptionMatch("05", "5", { isMonthContext: true })).toBe(0.95);

		const win = new Window({ url: GENERIC_URL });
		win.document.write(`
			<select id="years-exp">
				<option value="">Select years</option>
				<option value="1">1</option>
				<option value="2">2</option>
				<option value="5">5</option>
				<option value="10">10</option>
			</select>
		`);
		const doc = win.document as unknown as Document;
		const yearsExp = doc.getElementById("years-exp") as HTMLSelectElement;

		// Without month context, "05" must not alias to "5" or month names
		expect(selectBestOption(yearsExp, "05")).toBeNull();
		expect(selectBestOption(yearsExp, "May")).toBeNull();
		// Exact numeral still matches
		expect(selectBestOption(yearsExp, "5")).toBe("5");
	});

	test("fillCombobox matches and commits 'May' and '5' when target is '05' in month context", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<div class="select__container">
				<button id="month-combo-named" type="button" role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-controls="month-lb-named">Select...</button>
				<ul id="month-lb-named" role="listbox" style="display:none">
					<li role="option">April</li>
					<li role="option">May</li>
					<li role="option">June</li>
				</ul>
			</div>
			<div class="select__container">
				<button id="month-combo-num" type="button" role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-controls="month-lb-num">Select...</button>
				<ul id="month-lb-num" role="listbox" style="display:none">
					<li role="option">4</li>
					<li role="option">5</li>
					<li role="option">6</li>
				</ul>
			</div>
		`);
		const doc = win.document as unknown as Document;

		const wireListbox = (triggerId: string, listboxId: string) => {
			const trigger = doc.getElementById(triggerId) as HTMLElement;
			const listbox = doc.getElementById(listboxId) as HTMLElement;
			trigger.addEventListener("click", () => {
				trigger.setAttribute("aria-expanded", "true");
				listbox.style.display = "block";
			});
			for (const opt of Array.from(listbox.querySelectorAll<HTMLElement>('[role="option"]'))) {
				opt.addEventListener("click", () => {
					trigger.textContent = opt.textContent?.trim() ?? "";
					opt.setAttribute("aria-selected", "true");
					trigger.setAttribute("aria-expanded", "false");
					listbox.style.display = "none";
				});
			}
			return trigger;
		};

		const namedTrigger = wireListbox("month-combo-named", "month-lb-named");
		const namedRes = await fillCombobox(namedTrigger, "05", {
			timeoutMs: 250,
			isMonthContext: true,
		});
		expect(namedRes.status).toBe("filled");
		expect(namedRes.matchedText).toBe("May");
		expect(namedTrigger.textContent).toBe("May");

		const numTrigger = wireListbox("month-combo-num", "month-lb-num");
		const numRes = await fillCombobox(numTrigger, "05", {
			timeoutMs: 250,
			isMonthContext: true,
		});
		expect(numRes.status).toBe("filled");
		expect(numRes.matchedText).toBe("5");
		expect(numTrigger.textContent).toBe("5");
	});
});

describe("end-to-end fillForm split year & month controls and post-fill audit", () => {
	test("fills Graduation Year text, Start Month select ('Jan'), End Month select ('May'), and Graduation Month combobox ('5') and keeps all in filled status", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<form id="application_form">
				<label for="edu-start-month">Education Start Month</label>
				<select id="edu-start-month" name="edu_start_month">
					<option value="">Select...</option>
					<option value="Jan">Jan</option>
					<option value="Feb">Feb</option>
					<option value="Mar">Mar</option>
				</select>

				<label for="edu-start-year">First Year Attended</label>
				<input id="edu-start-year" name="edu_start_year" type="text" />

				<label for="edu-end-month">Graduation Month</label>
				<select id="edu-end-month" name="edu_end_month">
					<option value="">Select...</option>
					<option value="4">April</option>
					<option value="5">May</option>
					<option value="6">June</option>
				</select>

				<label for="edu-end-year">Graduation Year</label>
				<input id="edu-end-year" name="edu_end_year" type="text" />

				<label for="exp-end-month-combo">Experience End Month</label>
				<div class="select__container">
					<button id="exp-end-month-combo" type="button" role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-controls="exp-end-month-lb">Select...</button>
					<ul id="exp-end-month-lb" role="listbox" style="display:none">
						<li role="option">4</li>
						<li role="option">5</li>
						<li role="option">6</li>
					</ul>
				</div>
			</form>
		`);
		const doc = win.document as unknown as Document;

		const comboTrigger = doc.getElementById("exp-end-month-combo") as HTMLElement;
		const comboLb = doc.getElementById("exp-end-month-lb") as HTMLElement;
		comboTrigger.addEventListener("click", () => {
			comboTrigger.setAttribute("aria-expanded", "true");
			comboLb.style.display = "block";
		});
		for (const opt of Array.from(comboLb.querySelectorAll<HTMLElement>('[role="option"]'))) {
			opt.addEventListener("click", () => {
				comboTrigger.textContent = opt.textContent?.trim() ?? "";
				opt.setAttribute("aria-selected", "true");
				comboTrigger.setAttribute("aria-expanded", "false");
				comboLb.style.display = "none";
			});
		}

		const result = await fillForm(doc, GREENHOUSE_URL, {
			profile: makeEducationProfile(),
			delayRangeMs: [0, 0],
			comboboxTimeoutMs: 250,
			applyHighlights: false,
		});

		expect((doc.getElementById("edu-start-month") as HTMLSelectElement).value).toBe("Jan");
		expect((doc.getElementById("edu-start-year") as HTMLInputElement).value).toBe("2016");
		expect((doc.getElementById("edu-end-month") as HTMLSelectElement).value).toBe("5");
		expect((doc.getElementById("edu-end-year") as HTMLInputElement).value).toBe("2020");
		expect(comboTrigger.textContent).toBe("5");

		const byLabel = new Map(result.outcomes.map((o) => [o.label, o]));
		expect(byLabel.get("Education Start Month")?.status).toBe("filled");
		expect(byLabel.get("First Year Attended")?.status).toBe("filled");
		expect(byLabel.get("Graduation Month")?.status).toBe("filled");
		expect(byLabel.get("Graduation Year")?.status).toBe("filled");
		expect(byLabel.get("Experience End Month")?.status).toBe("filled");
		expect(result.filledCount).toBe(5);
		expect(result.completionStatus).toBe("complete");
	});

	test("post-fill audit downgrades month select to needs_manual if framework reverts it to a different month", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<form id="application_form">
				<label for="edu-end-month">Graduation Month</label>
				<select id="edu-end-month" name="edu_end_month">
					<option value="">Select...</option>
					<option value="1">January</option>
					<option value="5">May</option>
				</select>
			</form>
		`);
		const doc = win.document as unknown as Document;
		const selectEl = doc.getElementById("edu-end-month") as HTMLSelectElement;
		selectEl.addEventListener("change", () => {
			// Simulate framework reverting value to wrong month
			selectEl.value = "1";
		});

		const result = await fillForm(doc, GREENHOUSE_URL, {
			profile: makeEducationProfile(),
			delayRangeMs: [0, 0],
			applyHighlights: false,
		});

		const outcome = result.outcomes.find((o) => o.label === "Graduation Month");
		expect(outcome?.status).toBe("needs_manual");
		expect(result.filledCount).toBe(0);
	});
});

describe("month inputs, dictionary & noticePeriod date formatting, and timezone-independent readback", () => {
	test("distillDom classifies <input type='month'> as kind 'date' and formatDateForField formats YYYY-MM vs YYYY-MM-DD", () => {
		const win = new Window({ url: GENERIC_URL });
		win.document.write(`
			<form>
				<label for="exp-start">Experience Start Date</label>
				<input id="exp-start" name="experience_start" type="month" />
				<label for="avail-date">Available Start Date</label>
				<input id="avail-date" name="available_date" type="date" />
			</form>
		`);
		const doc = win.document as unknown as Document;

		const scan = distillDom(doc, GENERIC_URL);
		const monthField = scan.fields.find((f) => f.id === "exp-start");
		const dateField = scan.fields.find((f) => f.id === "avail-date");
		expect(monthField?.kind).toBe("date");
		expect(dateField?.kind).toBe("date");

		expect(formatDateForField("May 2021", null, "date", "month")).toBe("2021-05");
		expect(formatDateForField("2024-08-15", null, "date", "month")).toBe("2024-08");
		expect(formatDateForField("05/01/2026", null, "date", "month")).toBe("2026-05");
		expect(formatDateForField("2024", null, "date", "month")).toBeNull();
		expect(formatDateForField("2 weeks", null, "date", "month")).toBe("2 weeks");

		expect(formatDateForField("05/01/2026", null, "date", "date")).toBe("2026-05-01");
		expect(formatDateForField("May 1, 2026", null, "date", "date")).toBe("2026-05-01");
		expect(formatDateForField("May 2021", null, "date")).toBe("2021-05-01");
	});

	test("fillForm populates <input type='month'> with YYYY-MM from profile dates ('May 2021' and '2024-08-15')", async () => {
		const win = new Window({ url: GENERIC_URL });
		win.document.write(`
			<form>
				<label for="exp-start">Start Date</label>
				<input id="exp-start" name="experience_start_date" type="month" />

				<label for="exp-end">End Date</label>
				<input id="exp-end" name="experience_end_date" type="month" />
			</form>
		`);
		const doc = win.document as unknown as Document;

		const profile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Ada",
				lastName: "Lovelace",
				fullName: "Ada Lovelace",
				email: "ada@example.com",
			},
			experience: [
				{
					id: "exp-1",
					company: "Analytical Engines Inc",
					title: "Principal Engineer",
					location: "London",
					startDate: "May 2021",
					endDate: "2024-08-15",
					current: false,
					summary: "Designed algorithms.",
					bullets: [],
				},
			],
		});

		const result = await fillForm(doc, GENERIC_URL, {
			profile,
			delayRangeMs: [0, 0],
			applyHighlights: false,
		});

		expect((doc.getElementById("exp-start") as HTMLInputElement).value).toBe("2021-05");
		expect((doc.getElementById("exp-end") as HTMLInputElement).value).toBe("2024-08");
		expect(result.outcomes.find((o) => o.label === "Start Date")?.status).toBe("filled");
		expect(result.outcomes.find((o) => o.label === "End Date")?.status).toBe("filled");
		expect(result.filledCount).toBe(2);
		expect(result.completionStatus).toBe("complete");
	});

	test("fillForm formats dictionary matches (exact and keyword fallback) and noticePeriod dates for <input type='date'>, while leaving unparseable noticePeriod intact on text inputs", async () => {
		const win = new Window({ url: GENERIC_URL });
		win.document.write(`
			<form>
				<label for="avail-exact">Earliest Availability Date</label>
				<input id="avail-exact" name="earliest_availability_date" type="date" />

				<label for="avail-keyword">Preferred Relocation Date</label>
				<input id="avail-keyword" name="preferred_relocation_date" type="date" />

				<label for="notice-date">Notice Period</label>
				<input id="notice-date" name="notice_period" type="date" />
			</form>
		`);
		const doc = win.document as unknown as Document;

		const now = "2026-01-01T00:00:00Z";
		const dictionary: DictionaryEntry[] = [
			{
				id: "dict-exact-date",
				normalizedLabel: "earliest availability date",
				keywords: ["earliest", "availability", "date"],
				answerValue: "05/01/2026",
				fieldType: "date",
				createdAt: now,
				usageCount: 1,
			},
			{
				id: "dict-keyword-date",
				normalizedLabel: "relocation start date",
				keywords: ["preferred", "relocation", "date"],
				answerValue: "06/15/2026",
				fieldType: "date",
				createdAt: now,
				usageCount: 1,
			},
		];

		const profile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Ada",
				lastName: "Lovelace",
				fullName: "Ada Lovelace",
				email: "ada@example.com",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
				noticePeriod: "May 1, 2026",
			},
		});

		const result = await fillForm(doc, GENERIC_URL, {
			profile,
			dictionary,
			delayRangeMs: [0, 0],
			applyHighlights: false,
		});

		expect((doc.getElementById("avail-exact") as HTMLInputElement).value).toBe("2026-05-01");
		expect((doc.getElementById("avail-keyword") as HTMLInputElement).value).toBe("2026-06-15");
		expect((doc.getElementById("notice-date") as HTMLInputElement).value).toBe("2026-05-01");
		expect(result.outcomes.every((o) => o.status === "filled")).toBe(true);
		expect(result.filledCount).toBe(3);

		// Unparseable noticePeriod ("2 weeks") remains untouched on plain text inputs
		const textWin = new Window({ url: GENERIC_URL });
		textWin.document.write(`
			<form>
				<label for="notice-text">Notice Period</label>
				<input id="notice-text" name="notice_period" type="text" />
			</form>
		`);
		const textDoc = textWin.document as unknown as Document;
		const textResult = await fillForm(textDoc, GENERIC_URL, {
			profile: CandidateProfileSchema.parse({
				workAuthorization: {
					authorizedInUS: true,
					requiresSponsorship: false,
					noticePeriod: "2 weeks",
				},
			}),
			delayRangeMs: [0, 0],
			applyHighlights: false,
		});
		expect((textDoc.getElementById("notice-text") as HTMLInputElement).value).toBe("2 weeks");
		expect(textResult.outcomes[0]?.status).toBe("filled");
		expect(textResult.filledCount).toBe(1);
	});

	test("valuesMatchAfterFill compares calendar parts without timezone drift", () => {
		expect(valuesMatchAfterFill("2026-05-01", "05/01/2026", "date")).toBe(true);
		expect(valuesMatchAfterFill("2026-05-01", "May 1, 2026", "date")).toBe(true);
		expect(valuesMatchAfterFill("2021-05", "2021-05", "date")).toBe(true);
		expect(valuesMatchAfterFill("2021-05", "May 2021", "date")).toBe(true);
		expect(valuesMatchAfterFill("2021-05", "05/2021", "date")).toBe(true);
		expect(valuesMatchAfterFill("2026-05-01", "2026-05-02", "date")).toBe(false);
		expect(valuesMatchAfterFill("2021-05", "2021-06", "date")).toBe(false);
		expect(valuesMatchAfterFill("2021-05", "2021-05-01", "date")).toBe(false);
		expect(valuesMatchAfterFill("2026-05-01", "not-a-date", "date")).toBe(false);
	});

	test("native <input type='date'> and <input type='month'> ignore Workday split-date segment attributes", async () => {
		expect(formatDateForField("2026-06-01", "month", "date", "date")).toBe("2026-06-01");
		expect(formatDateForField("2026-06-01", "month", "date", "month")).toBe("2026-06");

		const workdayUrl = "https://acme.myworkdayjobs.com/en-US/careers/job/Engineer_1234/apply";
		const win = new Window({ url: workdayUrl });
		win.document.write(`
			<form data-automation-id="applyForm">
				<label for="availableStartDate">Earliest Start Date</label>
				<input
					id="availableStartDate"
					name="dateSectionMonth-input"
					data-automation-id="dateSectionMonth-input"
					type="date"
				/>
			</form>
		`);
		const doc = win.document as unknown as Document;

		const profile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Ada",
				lastName: "Lovelace",
				fullName: "Ada Lovelace",
				email: "ada@example.com",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
				noticePeriod: "2026-06-01",
			},
		});

		const result = await fillForm(doc, workdayUrl, {
			profile,
			delayRangeMs: [0, 0],
			applyHighlights: false,
		});

		expect((doc.getElementById("availableStartDate") as HTMLInputElement).value).toBe("2026-06-01");
		expect(result.outcomes[0]?.status).toBe("filled");
		expect(result.filledCount).toBe(1);
	});

	test("fillForm passes immediate readback and post-fill audit when date-canonical <input type='text'> masks reformat 2023-05", async () => {
		const maskedFormats = ["05/2023", "May 2023", "05-2023"] as const;

		for (const formatted of maskedFormats) {
			const win = new Window({ url: GENERIC_URL });
			try {
				win.document.write(`
					<form>
						<label for="exp-start">Experience Start Date *</label>
						<input id="exp-start" name="experience_start_date" type="text" placeholder="MM/YYYY" required />

						<label for="exp-end">Experience End Date</label>
						<input id="exp-end" name="experience_end_date" type="text" />
					</form>
				`);
				const doc = win.document as unknown as Document;
				const startInput = doc.getElementById("exp-start") as HTMLInputElement;
				startInput.addEventListener("input", () => {
					startInput.value = formatted;
				});

				const profile = CandidateProfileSchema.parse({
					personal: {
						firstName: "Ada",
						lastName: "Lovelace",
						fullName: "Ada Lovelace",
						email: "ada@example.com",
					},
					experience: [
						{
							id: "exp-1",
							company: "Analytical Engines Inc",
							title: "Principal Engineer",
							location: "London",
							startDate: "2023-05",
							endDate: "Present",
							current: false,
							summary: "Designed algorithms.",
							bullets: [],
						},
					],
				});

				const result = await fillForm(doc, GENERIC_URL, {
					profile,
					delayRangeMs: [0, 0],
					applyHighlights: false,
				});

				expect(startInput.value).toBe(formatted);
				expect((doc.getElementById("exp-end") as HTMLInputElement).value).toBe("Present");
				expect(result.outcomes.find((o) => o.label.includes("Start Date"))?.status).toBe("filled");
				expect(result.outcomes.find((o) => o.label.includes("End Date"))?.status).toBe("filled");
				expect(result.filledCount).toBe(2);
				expect(result.missingFields).toHaveLength(0);
				expect(result.completionStatus).toBe("complete");
			} finally {
				await win.close();
			}
		}
	});

	test("fillForm flags value_mismatch when masked date text input mutates to a different month/year or when plain text input reformats a date-like string", async () => {
		const win = new Window({ url: GENERIC_URL });
		try {
			win.document.write(`
				<form>
					<label for="exp-start">Experience Start Date *</label>
					<input id="exp-start" name="experience_start_date" type="text" placeholder="MM/YYYY" required />

					<label for="custom-code">Reference Code *</label>
					<input id="custom-code" name="reference_code" type="text" required />
				</form>
			`);
			const doc = win.document as unknown as Document;
			const startInput = doc.getElementById("exp-start") as HTMLInputElement;
			const codeInput = doc.getElementById("custom-code") as HTMLInputElement;

			// Mutate masked date to a different month
			startInput.addEventListener("input", () => {
				startInput.value = "06/2023";
			});
			// Plain non-date text input must keep strict string matching
			codeInput.addEventListener("input", () => {
				codeInput.value = "05/2023";
			});

			const profile = CandidateProfileSchema.parse({
				personal: {
					firstName: "Ada",
					lastName: "Lovelace",
					fullName: "Ada Lovelace",
					email: "ada@example.com",
				},
				experience: [
					{
						id: "exp-1",
						company: "Analytical Engines Inc",
						title: "Principal Engineer",
						location: "London",
						startDate: "2023-05",
						endDate: "2024-05",
						current: false,
						summary: "",
						bullets: [],
					},
				],
			});

			const dictionary: DictionaryEntry[] = [
				{
					id: "dict-ref-code",
					normalizedLabel: "reference code",
					keywords: ["reference", "code"],
					answerValue: "2023-05",
					fieldType: "text",
					createdAt: "2026-01-01T00:00:00Z",
					usageCount: 1,
				},
			];

			const result = await fillForm(doc, GENERIC_URL, {
				profile,
				dictionary,
				delayRangeMs: [0, 0],
				applyHighlights: false,
			});

			const startOutcome = result.outcomes.find((o) => o.label.includes("Start Date"));
			const codeOutcome = result.outcomes.find((o) => o.label.includes("Reference Code"));

			expect(startOutcome?.status).toBe("needs_manual");
			expect(startOutcome?.attentionReason).toBe("value_mismatch");
			expect(codeOutcome?.status).toBe("needs_manual");
			expect(codeOutcome?.attentionReason).toBe("value_mismatch");
			expect(result.filledCount).toBe(0);
			expect(result.missingFields.map((f) => f.id)).toContain("exp-start");
			expect(result.missingFields.map((f) => f.id)).toContain("custom-code");
		} finally {
			await win.close();
		}
	});
});

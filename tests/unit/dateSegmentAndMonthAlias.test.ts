import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import {
	ashbyAdapter,
	bamboohrAdapter,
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
	workableAdapter,
	workdayAdapter,
} from "../../src/core/engine";
import type { AtsAdapter, FieldIdentity } from "../../src/core/engine/adapters/types";
import { CandidateProfileSchema, type FieldKind } from "../../src/core/schema";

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

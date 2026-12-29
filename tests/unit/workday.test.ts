import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Window } from "happy-dom";
import {
	createDictionaryIndex,
	createStepContinuationController,
	distillDom,
	fillForm,
	formatDateForField,
	matchDictionaryEntry,
	matchDictionaryEntryWithIndex,
	parseProfileDate,
	readComboboxValue,
	resolveProfileValue,
	valuesMatchAfterFill,
} from "../../src/core/engine";
import {
	resolveWorkdayAutomationId,
	resolveWorkdayDateSegment,
	resolveWorkdayRepeaterIndex,
	workdayAdapter,
} from "../../src/core/engine/adapters/workday";
import {
	type StepChangeEvent,
	computeFormStepSignature,
	createMutationWatcher,
} from "../../src/core/engine/mutationWatcher";
import {
	type CandidateProfile,
	CandidateProfileSchema,
	DictionaryEntrySchema,
} from "../../src/core/schema";

const FIXTURE_PATH = join(import.meta.dir, "..", "fixtures", "workday.html");
const WORKDAY_URL =
	"https://acmegames.wd5.myworkdayjobs.com/en-US/External/job/Remote/Senior-Data-Analyst_JR-20481/apply";

function loadFixture(): { window: Window; document: Document } {
	const html = readFileSync(FIXTURE_PATH, "utf8");
	const window = new Window({ url: WORKDAY_URL });
	window.document.write(html);
	return { window, document: window.document as unknown as Document };
}

function wait(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeMultiEntryProfile(): CandidateProfile {
	return CandidateProfileSchema.parse({
		personal: {
			firstName: "Cinthya",
			lastName: "Rodriguez",
			fullName: "Cinthya Rodriguez",
			email: "cinthya@example.com",
			phone: "+1-555-0199",
			city: "Miami",
			state: "Florida",
			country: "United States of America",
			postalCode: "33101",
			linkedinUrl: "https://linkedin.com/in/cinthya",
		},
		experience: [
			{
				id: "exp-1",
				company: "Stillfront Group",
				title: "Senior Data Analyst",
				location: "Miami, FL",
				startDate: "2022-03-15",
				endDate: "2026-01-01",
				current: true,
				summary: "Lead product analytics across mobile game studios.",
				bullets: ["Built executive KPI dashboards", "Automated retention cohorts"],
			},
			{
				id: "exp-2",
				company: "Acme Analytics",
				title: "Data Analyst",
				location: "Orlando, FL",
				startDate: "06/2019",
				endDate: "02/2022",
				current: false,
				summary: "Analyzed marketing funnel performance.",
				bullets: ["Reduced reporting latency by 40%"],
			},
		],
		education: [
			{
				id: "edu-1",
				school: "University of Florida",
				degree: "Master of Science",
				fieldOfStudy: "Data Science",
				startDate: "2017-08",
				endDate: "2019-05",
				gpa: "3.92",
			},
			{
				id: "edu-2",
				school: "Florida International University",
				degree: "Bachelor of Science",
				fieldOfStudy: "Statistics",
				startDate: "2013",
				endDate: "2017",
				gpa: "3.85",
			},
		],
	});
}

describe("workdayAdapter", () => {
	test("matches Workday URLs and Workday DOM signatures", () => {
		const { document } = loadFixture();

		expect(workdayAdapter.matches(WORKDAY_URL, document)).toBe(true);
		// DOM-only detection even on a custom careers domain
		expect(workdayAdapter.matches("https://careers.acmegames.com/apply", document)).toBe(true);

		const genericWindow = new Window({ url: "https://example.com/jobs/1" });
		genericWindow.document.write("<form><input name='email' /></form>");
		expect(
			workdayAdapter.matches(
				"https://example.com/jobs/1",
				genericWindow.document as unknown as Document,
			),
		).toBe(false);
	});

	test("extracts company, role, and workday:<tenant>/<id> jobKey", () => {
		const { document } = loadFixture();
		const meta = workdayAdapter.extractMetadata(WORKDAY_URL, document);

		expect(meta.company).toBe("Acme Games");
		expect(meta.role).toBe("Senior Data Analyst");
		expect(meta.jobKey).toBe("workday:acmegames/JR-20481");
	});

	test("maps Workday data-automation-id inputs, dropdowns, dates, and repeaters", () => {
		expect(resolveWorkdayAutomationId("legalNameSection_firstName")).toBe("firstName");
		expect(resolveWorkdayAutomationId("legalNameSection_lastName")).toBe("lastName");
		expect(resolveWorkdayAutomationId("phone-number")).toBe("phone");
		expect(resolveWorkdayAutomationId("addressSection_countryRegion")).toBe("state");
		expect(resolveWorkdayAutomationId("countryDropdown")).toBe("country");
		expect(resolveWorkdayAutomationId("workExperience-1--jobTitle")).toBe("currentTitle");
		expect(resolveWorkdayAutomationId("workExperience-2--companyName")).toBe("currentCompany");
		expect(resolveWorkdayAutomationId("workExperience-1--location")).toBe("experienceLocation");
		expect(resolveWorkdayAutomationId("location")).toBe("location");
		expect(resolveWorkdayAutomationId("workExperience-1--currentlyWorkHere")).toBe(
			"experienceCurrent",
		);
		expect(resolveWorkdayAutomationId("workExperience-1--roleDescription")).toBe(
			"experienceDescription",
		);
		expect(resolveWorkdayAutomationId("workExperience-1--startDate")).toBe("experienceStartDate");
		expect(resolveWorkdayAutomationId("workExperience-1--endDate")).toBe("experienceEndDate");
		expect(resolveWorkdayAutomationId("workExperience-1--startDate-dateSectionMonth-input")).toBe(
			"experienceStartDate",
		);
		expect(resolveWorkdayAutomationId("dateSectionYear-input", "workExperience-2--endDate")).toBe(
			"experienceEndDate",
		);
		expect(resolveWorkdayAutomationId("education-1--school")).toBe("school");
		expect(resolveWorkdayAutomationId("education-1--degree")).toBe("degree");
		expect(resolveWorkdayAutomationId("education-1--startDate")).toBe("educationStartDate");
		expect(resolveWorkdayAutomationId("education-1--endDate")).toBe("educationEndDate");
		expect(resolveWorkdayAutomationId("education-1--firstYearAttended")).toBe("educationStartDate");
		expect(resolveWorkdayAutomationId("education-1--lastYearAttended")).toBe("educationEndDate");
		expect(resolveWorkdayAutomationId("education-1--gpa")).toBe("gpa");
		expect(resolveWorkdayAutomationId("education-1--overallResult")).toBe("gpa");
		expect(resolveWorkdayAutomationId("file-upload-input-ref")).toBe("resumeFile");

		// Split dateSection* inputs must NOT map to free-text noticePeriod
		for (const part of [
			"dateSectionMonth-input",
			"dateSectionDay-input",
			"dateSectionYear-input",
		]) {
			expect(
				workdayAdapter.resolveCanonicalKey({
					id: "availableStartDate",
					name: part,
					automationId: part,
					label: "Available Start Date",
					normalizedLabel: "available start date",
					ariaLabel: "",
					placeholder: "",
					kind: "text",
				}),
			).toBeNull();
		}

		// Date segment detection
		expect(
			resolveWorkdayDateSegment({
				id: "workExperience-1--startDate-dateSectionMonth-input",
				name: "dateSectionMonth-input",
				automationId: "dateSectionMonth-input",
				label: "Start Date",
				normalizedLabel: "start date",
				ariaLabel: "Month",
				placeholder: "MM",
				kind: "text",
			}),
		).toBe("month");
		expect(
			resolveWorkdayDateSegment({
				id: "workExperience-1--startDate-dateSectionDay-input",
				name: "dateSectionDay-input",
				automationId: "dateSectionDay-input",
				label: "Start Date",
				normalizedLabel: "start date",
				ariaLabel: "Day",
				placeholder: "DD",
				kind: "text",
			}),
		).toBe("day");
		expect(
			resolveWorkdayDateSegment({
				id: "workExperience-1--startDate-dateSectionYear-input",
				name: "dateSectionYear-input",
				automationId: "dateSectionYear-input",
				label: "Start Date",
				normalizedLabel: "start date",
				ariaLabel: "Year",
				placeholder: "YYYY",
				kind: "text",
			}),
		).toBe("year");
		expect(
			resolveWorkdayDateSegment({
				id: "education-1--firstYearAttended",
				name: "education-1--firstYearAttended",
				automationId: "firstYearAttended",
				label: "From",
				normalizedLabel: "from",
				ariaLabel: "",
				placeholder: "",
				kind: "text",
			}),
		).toBe("year");

		// Canonical key resolution via FieldIdentity including non-split text availableStartDate -> noticePeriod
		expect(
			workdayAdapter.resolveCanonicalKey({
				id: "availableStartDate",
				name: "availableStartDate",
				label: "Available Start Date",
				normalizedLabel: "available start date",
				ariaLabel: "",
				placeholder: "",
				kind: "text",
			}),
		).toBe("noticePeriod");

		expect(
			workdayAdapter.resolveCanonicalKey({
				id: "workExperience-1--jobTitle",
				name: "workExperience-1--jobTitle",
				label: "Job Title",
				normalizedLabel: "job title",
				ariaLabel: "",
				placeholder: "",
				kind: "text",
			}),
		).toBe("currentTitle");

		// Dropdown detection
		const { document } = loadFixture();
		const countryBtn = document.getElementById("countryDropdown");
		expect(countryBtn).not.toBeNull();
		expect(workdayAdapter.isReactSelect?.(countryBtn as Element)).toBe(true);
	});
});

describe("createMutationWatcher", () => {
	test("detects multi-step transitions without URL reload and disconnects cleanly", async () => {
		const { document } = loadFixture();
		const root = document.querySelector('[data-automation-id="workdayApplication"]') as Element;
		const events: StepChangeEvent[] = [];

		const initial = computeFormStepSignature(root);
		expect(initial.stepHeader).toBe("My Information");
		expect(initial.fieldCount).toBeGreaterThan(0);

		const watcher = createMutationWatcher(
			root,
			(event) => {
				events.push(event);
			},
			25,
		);

		// Unrelated noise should not trigger a step change
		const note = document.createElement("span");
		note.textContent = "Autosaved";
		root.appendChild(note);
		await wait(50);
		expect(events.length).toBe(0);

		// Transition Step 1 -> Step 2 in place (no URL change)
		const step1 = document.getElementById("step-1") as HTMLElement;
		const step2 = document.getElementById("step-2") as HTMLElement;
		const activeStep = document.querySelector('[data-automation-id="progressBarActiveStep"]');
		step1.setAttribute("hidden", "");
		step2.removeAttribute("hidden");
		if (activeStep) {
			activeStep.textContent = "My Experience";
		}

		await wait(60);
		expect(events.length).toBe(1);
		expect(events[0]?.currentSignature.startsWith("my experience|")).toBe(true);
		expect(events[0]?.currentSignature).not.toBe(initial.signature);
		expect(events[0]?.fieldCount).toBeGreaterThan(0);

		// Disconnect and mutate again — no further callbacks should fire
		watcher.disconnect();
		step2.setAttribute("hidden", "");
		step1.removeAttribute("hidden");
		if (activeStep) {
			activeStep.textContent = "My Information";
		}
		await wait(60);
		expect(events.length).toBe(1);
	});

	test("skips hidden step headers and aligns control tokens with domDistiller (includes role=checkbox, excludes input[type=image])", () => {
		const win = new Window({ url: WORKDAY_URL });
		win.document.write(`
			<div id="root">
				<h2 hidden>Hidden Step</h2>
				<h2 aria-hidden="true">Aria Hidden Step</h2>
				<h2 style="display: none">Display None Step</h2>
				<h2>Visible Step</h2>
				<input type="image" id="submit-img" alt="Submit" />
				<div role="checkbox" id="agree-terms" aria-checked="false">Agree</div>
				<input type="text" id="first-name" />
			</div>
		`);
		const root = win.document.getElementById("root") as unknown as Element;
		const snapshot = computeFormStepSignature(root);

		expect(snapshot.stepHeader).toBe("Visible Step");
		expect(snapshot.fieldCount).toBe(2);
		expect(snapshot.signature).toContain("id:agree-terms");
		expect(snapshot.signature).toContain("id:first-name");
		expect(snapshot.signature).not.toContain("id:submit-img");
	});

	test("observes aria-hidden toggles and characterData heading updates", async () => {
		// 1. aria-hidden toggle on a step container
		const ariaWin = new Window({ url: WORKDAY_URL });
		ariaWin.document.write(`
			<div id="root">
				<div id="panel-a">
					<h2>Step One</h2>
					<input id="field-a" type="text" />
				</div>
				<div id="panel-b" aria-hidden="true">
					<h2>Step Two</h2>
					<input id="field-b" type="text" />
				</div>
			</div>
		`);
		const ariaRoot = ariaWin.document.getElementById("root") as unknown as Element;
		const ariaEvents: StepChangeEvent[] = [];
		const ariaWatcher = createMutationWatcher(ariaRoot, (ev) => ariaEvents.push(ev), 15);

		(ariaWin.document.getElementById("panel-a") as unknown as Element).setAttribute(
			"aria-hidden",
			"true",
		);
		(ariaWin.document.getElementById("panel-b") as unknown as Element).removeAttribute(
			"aria-hidden",
		);

		await wait(50);
		ariaWatcher.disconnect();
		expect(ariaEvents.length).toBe(1);
		expect(ariaEvents[0]?.currentSignature.startsWith("step two|")).toBe(true);

		// 2. characterData update on an existing heading text node
		const textWin = new Window({ url: WORKDAY_URL });
		textWin.document.write(`
			<div id="root">
				<h2 id="step-heading">My Information</h2>
				<input id="field-1" type="text" />
			</div>
		`);
		const textRoot = textWin.document.getElementById("root") as unknown as Element;
		const textEvents: StepChangeEvent[] = [];
		const textWatcher = createMutationWatcher(textRoot, (ev) => textEvents.push(ev), 15);

		const heading = textWin.document.getElementById("step-heading");
		const textNode = heading?.firstChild;
		if (textNode) {
			textNode.nodeValue = "My Experience";
		}

		await wait(50);
		textWatcher.disconnect();
		expect(textEvents.length).toBe(1);
		expect(textEvents[0]?.currentSignature.startsWith("my experience|")).toBe(true);
	});
});

describe("Workday listbox dropdown discovery & filling", () => {
	test("distillDom discovers button[aria-haspopup='listbox'] with or without role='combobox' and treats Select One as empty", () => {
		const win = new Window({ url: WORKDAY_URL });
		win.document.write(`
			<div data-automation-id="workdayApplication">
				<label for="addressSection_countryRegion">State</label>
				<button
					id="addressSection_countryRegion"
					type="button"
					aria-haspopup="listbox"
					aria-label="State"
					data-automation-id="addressSection_countryRegion"
				>
					Select One
				</button>

				<label for="countryDropdown">Country</label>
				<button
					id="countryDropdown"
					type="button"
					aria-haspopup="listbox"
					aria-label="Country"
					data-automation-id="countryDropdown"
				>
					United States of America
				</button>
			</div>
		`);
		const doc = win.document as unknown as Document;

		const summary = distillDom(doc, WORKDAY_URL);
		const stateField = summary.fields.find((f) => f.id === "addressSection_countryRegion");
		const countryField = summary.fields.find((f) => f.id === "countryDropdown");

		expect(stateField).toBeDefined();
		expect(stateField?.kind).toBe("combobox");
		expect(stateField?.currentValue).toBe("");
		expect(stateField?.filled).toBe(false);

		expect(countryField).toBeDefined();
		expect(countryField?.kind).toBe("combobox");
		expect(countryField?.currentValue).toBe("United States of America");
		expect(countryField?.filled).toBe(true);

		expect(readComboboxValue(doc.getElementById("addressSection_countryRegion") as Element)).toBe(
			"",
		);
		expect(readComboboxValue(doc.getElementById("countryDropdown") as Element)).toBe(
			"United States of America",
		);
	});

	test("fillForm fills Workday button[aria-haspopup='listbox'] dropdowns via listbox options", async () => {
		const win = new Window({ url: WORKDAY_URL });
		win.document.write(`
			<div data-automation-id="workdayApplication">
				<label for="addressSection_countryRegion">State</label>
				<button
					id="addressSection_countryRegion"
					type="button"
					aria-haspopup="listbox"
					aria-label="State"
					aria-controls="state-listbox"
					data-automation-id="addressSection_countryRegion"
				>
					Select One
				</button>
			</div>
		`);
		const doc = win.document as unknown as Document;
		const stateBtn = doc.getElementById("addressSection_countryRegion") as HTMLButtonElement;

		stateBtn.addEventListener("click", () => {
			if (doc.getElementById("state-listbox")) return;
			const ul = doc.createElement("ul");
			ul.id = "state-listbox";
			ul.setAttribute("role", "listbox");
			for (const stateName of ["California", "Florida", "Texas"]) {
				const li = doc.createElement("li");
				li.setAttribute("role", "option");
				li.textContent = stateName;
				li.addEventListener("click", () => {
					stateBtn.textContent = stateName;
					ul.remove();
				});
				ul.appendChild(li);
			}
			doc.body.appendChild(ul);
		});

		const result = await fillForm(doc, WORKDAY_URL, {
			profile: makeMultiEntryProfile(),
			delayRangeMs: [0, 0],
			comboboxTimeoutMs: 300,
		});

		expect(result.filledCount).toBe(1);
		expect(stateBtn.textContent?.trim()).toBe("Florida");
		expect(readComboboxValue(stateBtn)).toBe("Florida");
	});

	test("non-Workday pages classify button[aria-haspopup='listbox'] as combobox fields", () => {
		const win = new Window({ url: "https://example.com/jobs/1" });
		win.document.write(`
			<form>
				<button id="menu-btn" type="button" aria-haspopup="listbox">Actions</button>
				<input id="email" name="email" type="email" />
			</form>
		`);
		const summary = distillDom(win.document as unknown as Document, "https://example.com/jobs/1");
		expect(summary.fields.map((f) => ({ id: f.id, kind: f.kind }))).toEqual([
			{ id: "menu-btn", kind: "combobox" },
			{ id: "email", kind: "email" },
		]);
	});
});

describe("Workday indexed repeaters & Add expansion", () => {
	test("parses 1-based workExperience-N-- and education-N-- repeater indices into 0-based indices", () => {
		expect(resolveWorkdayRepeaterIndex("workExperience-1--jobTitle")).toBe(0);
		expect(resolveWorkdayRepeaterIndex("workExperience-2--companyName")).toBe(1);
		expect(resolveWorkdayRepeaterIndex("education-2--school")).toBe(1);
		expect(resolveWorkdayRepeaterIndex("input-4-education-3--degree")).toBe(2);
		expect(resolveWorkdayRepeaterIndex("legalNameSection_firstName")).toBeNull();

		expect(
			workdayAdapter.resolveRepeaterIndex?.({
				id: "workExperience-2--jobTitle",
				name: "workExperience-2--jobTitle",
				label: "Job Title",
				normalizedLabel: "job title",
				ariaLabel: "",
				placeholder: "",
				kind: "text",
			}),
		).toBe(1);

		const profile = makeMultiEntryProfile();
		expect(resolveProfileValue("currentCompany", profile, 0)).toBe("Stillfront Group");
		expect(resolveProfileValue("currentTitle", profile, 0)).toBe("Senior Data Analyst");
		expect(resolveProfileValue("experienceLocation", profile, 0)).toBe("Miami, FL");
		expect(resolveProfileValue("experienceStartDate", profile, 0)).toBe("2022-03-15");
		// Current role must return null for experienceEndDate and "Yes" for experienceCurrent
		expect(resolveProfileValue("experienceEndDate", profile, 0)).toBeNull();
		expect(resolveProfileValue("experienceCurrent", profile, 0)).toBe("Yes");
		expect(resolveProfileValue("experienceDescription", profile, 0)).toBe(
			"Lead product analytics across mobile game studios.\nBuilt executive KPI dashboards\nAutomated retention cohorts",
		);

		expect(resolveProfileValue("currentCompany", profile, 1)).toBe("Acme Analytics");
		expect(resolveProfileValue("currentTitle", profile, 1)).toBe("Data Analyst");
		expect(resolveProfileValue("experienceLocation", profile, 1)).toBe("Orlando, FL");
		expect(resolveProfileValue("experienceStartDate", profile, 1)).toBe("06/2019");
		expect(resolveProfileValue("experienceEndDate", profile, 1)).toBe("02/2022");
		expect(resolveProfileValue("experienceCurrent", profile, 1)).toBe("No");
		expect(resolveProfileValue("experienceDescription", profile, 1)).toBe(
			"Analyzed marketing funnel performance.\nReduced reporting latency by 40%",
		);

		expect(resolveProfileValue("school", profile, 0)).toBe("University of Florida");
		expect(resolveProfileValue("educationStartDate", profile, 0)).toBe("2017-08");
		expect(resolveProfileValue("educationEndDate", profile, 0)).toBe("2019-05");
		expect(resolveProfileValue("gpa", profile, 0)).toBe("3.92");

		expect(resolveProfileValue("school", profile, 1)).toBe("Florida International University");
		expect(resolveProfileValue("degree", profile, 1)).toBe("Bachelor of Science");
		expect(resolveProfileValue("fieldOfStudy", profile, 1)).toBe("Statistics");
		expect(resolveProfileValue("educationStartDate", profile, 1)).toBe("2013");
		expect(resolveProfileValue("educationEndDate", profile, 1)).toBe("2017");
		expect(resolveProfileValue("gpa", profile, 1)).toBe("3.85");

		// Out-of-range indices must return null instead of duplicating index 0
		expect(resolveProfileValue("currentCompany", profile, 2)).toBeNull();
		expect(resolveProfileValue("currentTitle", profile, 2)).toBeNull();
		expect(resolveProfileValue("experienceLocation", profile, 2)).toBeNull();
		expect(resolveProfileValue("experienceStartDate", profile, 2)).toBeNull();
		expect(resolveProfileValue("experienceEndDate", profile, 2)).toBeNull();
		expect(resolveProfileValue("experienceCurrent", profile, 2)).toBeNull();
		expect(resolveProfileValue("experienceDescription", profile, 2)).toBeNull();
		expect(resolveProfileValue("school", profile, 2)).toBeNull();
		expect(resolveProfileValue("degree", profile, 2)).toBeNull();
		expect(resolveProfileValue("fieldOfStudy", profile, 2)).toBeNull();
		expect(resolveProfileValue("educationStartDate", profile, 2)).toBeNull();
		expect(resolveProfileValue("educationEndDate", profile, 2)).toBeNull();
		expect(resolveProfileValue("gpa", profile, 2)).toBeNull();
	});

	test("expands Workday workExperience and education repeaters via Add buttons and fills all sub-fields by index", async () => {
		const renderWorkRow = (idx: number) => `
			<div data-automation-id="workExperience-${idx}">
				<label for="workExperience-${idx}--jobTitle">Job Title</label>
				<input id="workExperience-${idx}--jobTitle" name="workExperience-${idx}--jobTitle" data-automation-id="jobTitle" type="text" />
				<label for="workExperience-${idx}--companyName">Company</label>
				<input id="workExperience-${idx}--companyName" name="workExperience-${idx}--companyName" data-automation-id="companyName" type="text" />
				<label for="workExperience-${idx}--location">Location</label>
				<input id="workExperience-${idx}--location" name="workExperience-${idx}--location" data-automation-id="location" type="text" />
				<label for="workExperience-${idx}--currentlyWorkHere">I currently work here</label>
				<input id="workExperience-${idx}--currentlyWorkHere" name="workExperience-${idx}--currentlyWorkHere" data-automation-id="currentlyWorkHere" type="checkbox" />
				<div data-automation-id="formField-startDate">
					<label>From</label>
					<input id="workExperience-${idx}--startDate-dateSectionMonth-input" data-automation-id="dateSectionMonth-input" role="spinbutton" aria-label="Month" type="text" />
					<input id="workExperience-${idx}--startDate-dateSectionYear-input" data-automation-id="dateSectionYear-input" role="spinbutton" aria-label="Year" type="text" />
				</div>
				<div data-automation-id="formField-endDate">
					<label>To</label>
					<input id="workExperience-${idx}--endDate-dateSectionMonth-input" data-automation-id="dateSectionMonth-input" role="spinbutton" aria-label="Month" type="text" />
					<input id="workExperience-${idx}--endDate-dateSectionYear-input" data-automation-id="dateSectionYear-input" role="spinbutton" aria-label="Year" type="text" />
				</div>
				<label for="workExperience-${idx}--roleDescription">Role Description</label>
				<textarea id="workExperience-${idx}--roleDescription" name="workExperience-${idx}--roleDescription" data-automation-id="roleDescription"></textarea>
			</div>
		`;

		const renderEduRow = (idx: number) => `
			<div data-automation-id="education-${idx}">
				<label for="education-${idx}--school">School</label>
				<input id="education-${idx}--school" name="education-${idx}--school" data-automation-id="school" type="text" />
				<label for="education-${idx}--degree">Degree</label>
				<input id="education-${idx}--degree" name="education-${idx}--degree" data-automation-id="degree" type="text" />
				<label for="education-${idx}--fieldOfStudy">Field of Study</label>
				<input id="education-${idx}--fieldOfStudy" name="education-${idx}--fieldOfStudy" data-automation-id="fieldOfStudy" type="text" />
				<div data-automation-id="formField-startDate">
					<label>From</label>
					<input id="education-${idx}--startDate-dateSectionMonth-input" data-automation-id="dateSectionMonth-input" role="spinbutton" aria-label="Month" type="text" />
					<input id="education-${idx}--startDate-dateSectionYear-input" data-automation-id="dateSectionYear-input" role="spinbutton" aria-label="Year" type="text" />
				</div>
				<div data-automation-id="formField-endDate">
					<label>To</label>
					<input id="education-${idx}--endDate-dateSectionMonth-input" data-automation-id="dateSectionMonth-input" role="spinbutton" aria-label="Month" type="text" />
					<input id="education-${idx}--endDate-dateSectionYear-input" data-automation-id="dateSectionYear-input" role="spinbutton" aria-label="Year" type="text" />
				</div>
				<label for="education-${idx}--gpa">Overall Result (GPA)</label>
				<input id="education-${idx}--gpa" name="education-${idx}--gpa" data-automation-id="overallResult" type="text" />
			</div>
		`;

		const win = new Window({ url: WORKDAY_URL });
		win.document.write(`
			<div data-automation-id="workdayApplication">
				<div data-automation-id="workExperienceSection">
					<div class="work-rows">${renderWorkRow(1)}</div>
					<button id="add-work" type="button" data-automation-id="Add Another">Add Another</button>
				</div>

				<div data-automation-id="educationSection">
					<div class="edu-rows">${renderEduRow(1)}</div>
					<button id="add-edu" type="button" data-automation-id="Add">Add</button>
				</div>
			</div>
		`);
		const doc = win.document as unknown as Document;

		let workRows = 1;
		let workAddClicks = 0;
		(doc.getElementById("add-work") as HTMLButtonElement).addEventListener("click", () => {
			workAddClicks += 1;
			workRows += 1;
			const container = doc.querySelector(".work-rows") as HTMLElement;
			const wrapper = doc.createElement("div");
			wrapper.innerHTML = renderWorkRow(workRows);
			container.appendChild(wrapper);
		});

		let eduRows = 1;
		let eduAddClicks = 0;
		(doc.getElementById("add-edu") as HTMLButtonElement).addEventListener("click", () => {
			eduAddClicks += 1;
			eduRows += 1;
			const container = doc.querySelector(".edu-rows") as HTMLElement;
			const wrapper = doc.createElement("div");
			wrapper.innerHTML = renderEduRow(eduRows);
			container.appendChild(wrapper);
		});

		const result = await fillForm(doc, WORKDAY_URL, {
			profile: makeMultiEntryProfile(),
			delayRangeMs: [0, 0],
		});

		expect(workAddClicks).toBe(1);
		expect(eduAddClicks).toBe(1);

		// Experience row 1 (current role: checkbox checked, end date left blank)
		expect((doc.getElementById("workExperience-1--jobTitle") as HTMLInputElement).value).toBe(
			"Senior Data Analyst",
		);
		expect((doc.getElementById("workExperience-1--companyName") as HTMLInputElement).value).toBe(
			"Stillfront Group",
		);
		expect((doc.getElementById("workExperience-1--location") as HTMLInputElement).value).toBe(
			"Miami, FL",
		);
		expect(
			(doc.getElementById("workExperience-1--currentlyWorkHere") as HTMLInputElement).checked,
		).toBe(true);
		expect(
			(doc.getElementById("workExperience-1--startDate-dateSectionMonth-input") as HTMLInputElement)
				.value,
		).toBe("03");
		expect(
			(doc.getElementById("workExperience-1--startDate-dateSectionYear-input") as HTMLInputElement)
				.value,
		).toBe("2022");
		expect(
			(doc.getElementById("workExperience-1--endDate-dateSectionMonth-input") as HTMLInputElement)
				.value,
		).toBe("");
		expect(
			(doc.getElementById("workExperience-1--endDate-dateSectionYear-input") as HTMLInputElement)
				.value,
		).toBe("");
		expect(
			(doc.getElementById("workExperience-1--roleDescription") as HTMLTextAreaElement).value,
		).toBe(
			"Lead product analytics across mobile game studios.\nBuilt executive KPI dashboards\nAutomated retention cohorts",
		);

		// Experience row 2 (past role: MM/YYYY dates populated, checkbox unchecked)
		expect((doc.getElementById("workExperience-2--jobTitle") as HTMLInputElement).value).toBe(
			"Data Analyst",
		);
		expect((doc.getElementById("workExperience-2--companyName") as HTMLInputElement).value).toBe(
			"Acme Analytics",
		);
		expect((doc.getElementById("workExperience-2--location") as HTMLInputElement).value).toBe(
			"Orlando, FL",
		);
		expect(
			(doc.getElementById("workExperience-2--currentlyWorkHere") as HTMLInputElement).checked,
		).toBe(false);
		expect(
			(doc.getElementById("workExperience-2--startDate-dateSectionMonth-input") as HTMLInputElement)
				.value,
		).toBe("06");
		expect(
			(doc.getElementById("workExperience-2--startDate-dateSectionYear-input") as HTMLInputElement)
				.value,
		).toBe("2019");
		expect(
			(doc.getElementById("workExperience-2--endDate-dateSectionMonth-input") as HTMLInputElement)
				.value,
		).toBe("02");
		expect(
			(doc.getElementById("workExperience-2--endDate-dateSectionYear-input") as HTMLInputElement)
				.value,
		).toBe("2022");
		expect(
			(doc.getElementById("workExperience-2--roleDescription") as HTMLTextAreaElement).value,
		).toBe("Analyzed marketing funnel performance.\nReduced reporting latency by 40%");

		// Education row 1 (ISO YYYY-MM dates + GPA)
		expect((doc.getElementById("education-1--school") as HTMLInputElement).value).toBe(
			"University of Florida",
		);
		expect((doc.getElementById("education-1--degree") as HTMLInputElement).value).toBe(
			"Master of Science",
		);
		expect((doc.getElementById("education-1--fieldOfStudy") as HTMLInputElement).value).toBe(
			"Data Science",
		);
		expect(
			(doc.getElementById("education-1--startDate-dateSectionMonth-input") as HTMLInputElement)
				.value,
		).toBe("08");
		expect(
			(doc.getElementById("education-1--startDate-dateSectionYear-input") as HTMLInputElement)
				.value,
		).toBe("2017");
		expect(
			(doc.getElementById("education-1--endDate-dateSectionMonth-input") as HTMLInputElement).value,
		).toBe("05");
		expect(
			(doc.getElementById("education-1--endDate-dateSectionYear-input") as HTMLInputElement).value,
		).toBe("2019");
		expect((doc.getElementById("education-1--gpa") as HTMLInputElement).value).toBe("3.92");

		// Education row 2 (YYYY year-only dates: year populated, month left empty + GPA)
		expect((doc.getElementById("education-2--school") as HTMLInputElement).value).toBe(
			"Florida International University",
		);
		expect((doc.getElementById("education-2--degree") as HTMLInputElement).value).toBe(
			"Bachelor of Science",
		);
		expect((doc.getElementById("education-2--fieldOfStudy") as HTMLInputElement).value).toBe(
			"Statistics",
		);
		expect(
			(doc.getElementById("education-2--startDate-dateSectionMonth-input") as HTMLInputElement)
				.value,
		).toBe("");
		expect(
			(doc.getElementById("education-2--startDate-dateSectionYear-input") as HTMLInputElement)
				.value,
		).toBe("2013");
		expect(
			(doc.getElementById("education-2--endDate-dateSectionMonth-input") as HTMLInputElement).value,
		).toBe("");
		expect(
			(doc.getElementById("education-2--endDate-dateSectionYear-input") as HTMLInputElement).value,
		).toBe("2017");
		expect((doc.getElementById("education-2--gpa") as HTMLInputElement).value).toBe("3.85");

		// 7 filled on work-1 + 9 on work-2 + 8 on edu-1 + 6 on edu-2 = 30 filled fields
		expect(result.filledCount).toBe(30);
	});

	test("parses ISO, MM/YYYY, YYYY, and month-name dates and downgrades reverted date segments to needs_manual", async () => {
		expect(parseProfileDate("2023-05-15")).toEqual({ year: 2023, month: 5, day: 15 });
		expect(parseProfileDate("2023-05")).toEqual({ year: 2023, month: 5, day: null });
		expect(parseProfileDate("05/2023")).toEqual({ year: 2023, month: 5, day: null });
		expect(parseProfileDate("2023")).toEqual({ year: 2023, month: null, day: null });
		expect(parseProfileDate("Aug 2020")).toEqual({ year: 2020, month: 8, day: null });
		expect(parseProfileDate("Present")).toBeNull();

		expect(formatDateForField("2023-05-15", "month", "text")).toBe("05");
		expect(formatDateForField("2023-05-15", "day", "text")).toBe("15");
		expect(formatDateForField("2023-05-15", "year", "text")).toBe("2023");
		expect(formatDateForField("05/2023", "month", "text")).toBe("05");
		expect(formatDateForField("2023", "month", "text")).toBeNull();
		expect(formatDateForField("2023", "year", "text")).toBe("2023");
		expect(formatDateForField("05/2023", null, "date")).toBe("2023-05-01");

		expect(valuesMatchAfterFill("05", "5", "date")).toBe(true);
		expect(valuesMatchAfterFill("2023", "2023", "date")).toBe(true);

		// Parent-context date resolution without repeater prefix on the input itself + post-fill revert audit
		const win = new Window({ url: WORKDAY_URL });
		win.document.write(`
			<div data-automation-id="workdayApplication">
				<div data-automation-id="workExperienceSection">
					<div data-automation-id="workExperience-2">
						<div data-automation-id="formField-startDate">
							<input id="wd-month" data-automation-id="dateSectionMonth-input" role="spinbutton" aria-label="Month" type="text" />
							<input id="wd-year" data-automation-id="dateSectionYear-input" role="spinbutton" aria-label="Year" type="text" />
						</div>
					</div>
				</div>
			</div>
		`);
		const doc = win.document as unknown as Document;
		const monthInput = doc.getElementById("wd-month") as HTMLInputElement;
		const yearInput = doc.getElementById("wd-year") as HTMLInputElement;

		// Simulate Workday normalizing "06" -> "6" on month spinbutton (must pass readback)
		monthInput.addEventListener("input", () => {
			if (monthInput.value === "06") {
				monthInput.value = "6";
			}
		});
		// Simulate Workday validation reverting year on blur (must be downgraded to needs_manual)
		yearInput.addEventListener("blur", () => {
			yearInput.value = "";
		});

		const result = await fillForm(doc, WORKDAY_URL, {
			profile: makeMultiEntryProfile(),
			delayRangeMs: [0, 0],
		});

		expect(monthInput.value).toBe("6");
		expect(yearInput.value).toBe("");
		expect(result.filledCount).toBe(1);
		const yearOutcome = result.outcomes.find((o) => o.label === "Year");
		expect(yearOutcome?.status).toBe("needs_manual");
	});

	test("does not duplicate index 0 on extra rows and stops Add clicks when row creation is blocked", async () => {
		const win = new Window({ url: WORKDAY_URL });
		win.document.write(`
			<div data-automation-id="workdayApplication">
				<div data-automation-id="workExperienceSection">
					<input id="workExperience-1--companyName" name="workExperience-1--companyName" type="text" />
					<input id="workExperience-2--companyName" name="workExperience-2--companyName" type="text" />
					<input id="workExperience-3--companyName" name="workExperience-3--companyName" type="text" />
				</div>
				<div data-automation-id="educationSection">
					<input id="education-1--school" name="education-1--school" type="text" />
					<button id="blocked-add" type="button" data-automation-id="Add">Add</button>
				</div>
			</div>
		`);
		const doc = win.document as unknown as Document;

		let blockedClicks = 0;
		(doc.getElementById("blocked-add") as HTMLButtonElement).addEventListener("click", () => {
			blockedClicks += 1;
			// Intentionally do not append a new row (simulates Workday blocking row creation)
		});

		await fillForm(doc, WORKDAY_URL, {
			profile: makeMultiEntryProfile(),
			delayRangeMs: [0, 0],
		});

		expect((doc.getElementById("workExperience-1--companyName") as HTMLInputElement).value).toBe(
			"Stillfront Group",
		);
		expect((doc.getElementById("workExperience-2--companyName") as HTMLInputElement).value).toBe(
			"Acme Analytics",
		);
		expect((doc.getElementById("workExperience-3--companyName") as HTMLInputElement).value).toBe(
			"",
		);
		expect(blockedClicks).toBe(1);
	});
});

describe("Workday step-change continuation guards", () => {
	test("continues across unfilled Workday steps, deduplicates signatures, and pauses on CAPTCHA, cancel, or submission", () => {
		const controller = createStepContinuationController<{ tabId: number; frameId: number }>();
		const req = { tabId: 7, frameId: 0 };

		// Inactive before a user-initiated fill
		expect(
			controller.shouldContinue({
				currentSignature: "my experience|aid:jobTitle",
				fieldCount: 2,
				isFilling: false,
				hasCaptcha: false,
			}),
		).toBeNull();

		// Non-Workday multi-step ATS flows also arm auto-continuation while deduplicating static signatures
		controller.onFillComplete({
			userInitiated: true,
			request: req,
			cancelled: false,
			hasCaptcha: false,
			preSignature: "apply|id:first_name",
			postSignature: "apply|id:first_name",
		});
		expect(controller.isActive()).toBe(true);
		expect(
			controller.shouldContinue({
				currentSignature: "apply|id:first_name",
				fieldCount: 1,
				isFilling: false,
				hasCaptcha: false,
			}),
		).toBeNull();
		expect(
			controller.shouldContinue({
				currentSignature: "experience|id:job_title",
				fieldCount: 1,
				isFilling: false,
				hasCaptcha: false,
			}),
		).toEqual(req);
		controller.pause();
		expect(controller.isActive()).toBe(false);

		// User-initiated Workday fill arms continuation and records pre/post signatures
		controller.onFillComplete({
			userInitiated: true,
			request: req,
			cancelled: false,
			hasCaptcha: false,
			preSignature: "my information|aid:firstName",
			postSignature: "my information|aid:firstName,aid:lastName",
		});
		expect(controller.isActive()).toBe(true);

		// Already-filled signature (including post-expansion signature) does not re-trigger
		expect(
			controller.shouldContinue({
				currentSignature: "my information|aid:firstName,aid:lastName",
				fieldCount: 2,
				isFilling: false,
				hasCaptcha: false,
			}),
		).toBeNull();

		// Does not trigger while another fill is in progress
		expect(
			controller.shouldContinue({
				currentSignature: "my experience|aid:jobTitle",
				fieldCount: 2,
				isFilling: true,
				hasCaptcha: false,
			}),
		).toBeNull();

		// New unfilled step triggers continuation once and deduplicates subsequent mutations
		expect(
			controller.shouldContinue({
				currentSignature: "my experience|aid:jobTitle",
				fieldCount: 2,
				isFilling: false,
				hasCaptcha: false,
			}),
		).toEqual(req);
		expect(
			controller.shouldContinue({
				currentSignature: "my experience|aid:jobTitle",
				fieldCount: 2,
				isFilling: false,
				hasCaptcha: false,
			}),
		).toBeNull();

		// CAPTCHA pauses continuation
		expect(
			controller.shouldContinue({
				currentSignature: "application questions|aid:q1",
				fieldCount: 1,
				isFilling: false,
				hasCaptcha: true,
			}),
		).toBeNull();
		expect(controller.isActive()).toBe(false);

		// Re-arm via user-initiated fill, then pause on CANCEL_FILL / confirmation
		controller.onFillComplete({
			userInitiated: true,
			request: req,
			cancelled: false,
			hasCaptcha: false,
			preSignature: "application questions|aid:q1",
			postSignature: "application questions|aid:q1",
		});
		expect(controller.isActive()).toBe(true);
		controller.pause();
		expect(controller.isActive()).toBe(false);
		expect(
			controller.shouldContinue({
				currentSignature: "review|aid:submit",
				fieldCount: 1,
				isFilling: false,
				hasCaptcha: false,
			}),
		).toBeNull();

		// Cancelled fill result also disarms continuation
		controller.onFillComplete({
			userInitiated: true,
			request: req,
			cancelled: true,
			hasCaptcha: false,
			preSignature: "review|aid:submit",
			postSignature: "review|aid:submit",
		});
		expect(controller.isActive()).toBe(false);
	});

	test("continues across unfilled steps on all supported multipage ATS platforms and pauses on CAPTCHA or cancel", () => {
		for (const platform of [
			"workday",
			"icims",
			"taleo",
			"smartrecruiters",
			"workable",
			"bamboohr",
			"rippling",
		] as const) {
			const controller = createStepContinuationController<{ tabId: number; frameId: number }>();
			const req = { tabId: 11, frameId: 0 };

			// Non-user-initiated fill must not arm continuation
			controller.onFillComplete({
				userInitiated: false,
				request: req,
				cancelled: false,
				hasCaptcha: false,
				preSignature: `${platform}|step-1`,
				postSignature: `${platform}|step-1`,
			});
			expect(controller.isActive()).toBe(false);

			// User-initiated fill arms continuation
			controller.onFillComplete({
				userInitiated: true,
				request: req,
				cancelled: false,
				hasCaptcha: false,
				preSignature: `${platform}|step-1`,
				postSignature: `${platform}|step-1`,
			});
			expect(controller.isActive()).toBe(true);

			// Advances on new unfilled step signature and deduplicates
			expect(
				controller.shouldContinue({
					currentSignature: `${platform}|step-2`,
					fieldCount: 3,
					isFilling: false,
					hasCaptcha: false,
				}),
			).toEqual(req);
			expect(
				controller.shouldContinue({
					currentSignature: `${platform}|step-2`,
					fieldCount: 3,
					isFilling: false,
					hasCaptcha: false,
				}),
			).toBeNull();

			// Pauses immediately on CAPTCHA
			expect(
				controller.shouldContinue({
					currentSignature: `${platform}|step-3`,
					fieldCount: 2,
					isFilling: false,
					hasCaptcha: true,
				}),
			).toBeNull();
			expect(controller.isActive()).toBe(false);
		}
	});

	test("applies prepareContinuationRequest on Step 2+ to clear stale variantId without mutating the cached request", () => {
		type ContinuationRequest = {
			tabId: number;
			frameId: number;
			variantId: string | null;
			overwriteExisting: boolean;
		};
		const controller = createStepContinuationController<ContinuationRequest>({
			prepareContinuationRequest: (request) => ({
				...request,
				variantId: null,
			}),
		});
		const step1Request: ContinuationRequest = {
			tabId: 15,
			frameId: 0,
			variantId: "variant-step-1",
			overwriteExisting: false,
		};

		controller.onFillComplete({
			userInitiated: true,
			request: step1Request,
			cancelled: false,
			hasCaptcha: false,
			preSignature: "step-1|aid:firstName",
			postSignature: "step-1|aid:firstName",
		});

		const step2Request = controller.shouldContinue({
			currentSignature: "step-2|aid:resume",
			fieldCount: 2,
			isFilling: false,
			hasCaptcha: false,
		});
		expect(step2Request).toEqual({
			tabId: 15,
			frameId: 0,
			variantId: null,
			overwriteExisting: false,
		});
		// Original Step 1 request object was not mutated
		expect(step1Request.variantId).toBe("variant-step-1");

		// Step 2 signature is deduplicated
		expect(
			controller.shouldContinue({
				currentSignature: "step-2|aid:resume",
				fieldCount: 2,
				isFilling: false,
				hasCaptcha: false,
			}),
		).toBeNull();

		// Step 3 also gets normalized variantId: null
		expect(
			controller.shouldContinue({
				currentSignature: "step-3|aid:review",
				fieldCount: 1,
				isFilling: false,
				hasCaptcha: false,
			}),
		).toEqual({
			tabId: 15,
			frameId: 0,
			variantId: null,
			overwriteExisting: false,
		});

		// CAPTCHA still pauses continuation
		expect(
			controller.shouldContinue({
				currentSignature: "step-4|aid:captcha",
				fieldCount: 1,
				isFilling: false,
				hasCaptcha: true,
			}),
		).toBeNull();
		expect(controller.isActive()).toBe(false);
	});
});

describe("Workday DOM distillation & data-automation-id regressions", () => {
	test("propagates data-automation-id and resolves canonical keys even with randomized id and name", () => {
		const win = new Window({ url: WORKDAY_URL });
		win.document.write(`
			<div data-automation-id="workdayApplication">
				<label for="input-9941">Given</label>
				<input
					id="input-9941"
					name="wd_rand_1"
					data-automation-id="legalNameSection_firstName"
					type="text"
				/>
				<label for="input-9942">Region</label>
				<button
					id="input-9942"
					name="wd_rand_2"
					type="button"
					aria-haspopup="listbox"
					data-automation-id="addressSection_countryRegion"
				>
					Select One
				</button>
			</div>
		`);
		const doc = win.document as unknown as Document;
		const summary = distillDom(doc, WORKDAY_URL);

		const firstNameField = summary.fields.find((f) => f.id === "input-9941");
		if (!firstNameField) throw new Error("Expected firstNameField");
		expect(firstNameField.automationId).toBe("legalNameSection_firstName");
		expect(workdayAdapter.resolveCanonicalKey(firstNameField)).toBe("firstName");

		const stateField = summary.fields.find((f) => f.id === "input-9942");
		if (!stateField) throw new Error("Expected stateField");
		expect(stateField.automationId).toBe("addressSection_countryRegion");
		expect(stateField.kind).toBe("combobox");
		expect(stateField.filled).toBe(false);
		expect(workdayAdapter.resolveCanonicalKey(stateField)).toBe("state");
	});

	test("hides Step 2 file input during Step 1 distillation and reads prefilled vs Select One comboboxes on workday.html", () => {
		const { document } = loadFixture();
		const step1Summary = distillDom(document, WORKDAY_URL);

		expect(step1Summary.fields.some((f) => f.id === "file-upload-input-ref")).toBe(false);
		expect(step1Summary.hasFileInput).toBe(false);

		const stateField = step1Summary.fields.find((f) => f.id === "addressSection_countryRegion");
		expect(stateField?.automationId).toBe("addressSection_countryRegion");
		expect(stateField?.currentValue).toBe("");
		expect(stateField?.filled).toBe(false);

		const countryField = step1Summary.fields.find((f) => f.id === "countryDropdown");
		expect(countryField?.automationId).toBe("countryDropdown");
		expect(countryField?.currentValue).toBe("United States of America");
		expect(countryField?.filled).toBe(true);

		// Unhide Step 2 and hide Step 1 -> file input becomes visible
		document.getElementById("step-1")?.setAttribute("hidden", "");
		document.getElementById("step-2")?.removeAttribute("hidden");
		const step2Summary = distillDom(document, WORKDAY_URL);
		const resumeField = step2Summary.fields.find((f) => f.id === "file-upload-input-ref");
		expect(resumeField).toBeDefined();
		expect(resumeField?.automationId).toBe("file-upload-input-ref");
		expect(step2Summary.hasFileInput).toBe(true);
	});

	test("resolves workExperience-1--startDate to experienceStartDate while excluding bare 'Start Date' from noticePeriod", () => {
		expect(
			workdayAdapter.resolveCanonicalKey({
				id: "workExperience-1--startDate",
				name: "dateSectionMonth-input",
				automationId: "dateSectionMonth-input",
				label: "Start Date",
				normalizedLabel: "start date",
				ariaLabel: "",
				placeholder: "",
				kind: "date",
			}),
		).toBe("experienceStartDate");

		// Bare Start Date without repeater context must stay null and never map to noticePeriod
		expect(
			workdayAdapter.resolveCanonicalKey({
				id: "startDate",
				name: "dateSectionMonth-input",
				automationId: "dateSectionMonth-input",
				label: "Start Date",
				normalizedLabel: "start date",
				ariaLabel: "",
				placeholder: "",
				kind: "date",
			}),
		).toBeNull();
	});

	test("matches myworkdaysite.com URLs and extracts tenant and jobKey", () => {
		const siteUrl =
			"https://acmegames.wd5.myworkdaysite.com/recruiting/acmegames/External/job/Remote/Senior-Data-Analyst_JR-20481";
		const win = new Window({ url: siteUrl });
		win.document.write("<html><body><h1>Senior Data Analyst</h1></body></html>");
		const doc = win.document as unknown as Document;

		expect(workdayAdapter.matches(siteUrl, doc)).toBe(true);
		const meta = workdayAdapter.extractMetadata(siteUrl, doc);
		expect(meta.company).toBe("Acmegames");
		expect(meta.jobKey).toBe("workday:acmegames/JR-20481");
	});

	test("polls asynchronously mounted Workday repeater rows, resolves repeater location from experience, and honors AbortSignal", async () => {
		const win = new Window({ url: WORKDAY_URL });
		win.document.write(`
			<div data-automation-id="workdayApplication">
				<label for="personal-location">Location</label>
				<input id="personal-location" name="location" data-automation-id="location" type="text" />
				<div data-automation-id="workExperienceSection">
					<div class="work-rows">
						<label for="workExperience-1--jobTitle">Job Title</label>
						<input id="workExperience-1--jobTitle" name="workExperience-1--jobTitle" type="text" />
						<label for="workExperience-1--location">Location</label>
						<input id="workExperience-1--location" name="workExperience-1--location" data-automation-id="location" type="text" />
					</div>
					<button id="add-work" type="button" data-automation-id="Add Another">Add Another</button>
				</div>
			</div>
		`);
		const doc = win.document as unknown as Document;

		// Mount row 2 asynchronously after 120ms (beyond old 60ms hard sleep)
		let workRows = 1;
		(doc.getElementById("add-work") as HTMLButtonElement).addEventListener("click", () => {
			setTimeout(() => {
				workRows += 1;
				const container = doc.querySelector(".work-rows") as HTMLElement;
				const wrapper = doc.createElement("div");
				wrapper.innerHTML = `
					<label for="workExperience-${workRows}--jobTitle">Job Title</label>
					<input id="workExperience-${workRows}--jobTitle" name="workExperience-${workRows}--jobTitle" type="text" />
					<label for="workExperience-${workRows}--location">Location</label>
					<input id="workExperience-${workRows}--location" name="workExperience-${workRows}--location" data-automation-id="location" type="text" />
				`;
				container.appendChild(wrapper);
			}, 120);
		});

		const profile = makeMultiEntryProfile();
		expect(resolveProfileValue("location", profile)).toBe(
			"Miami, Florida, United States of America",
		);
		expect(resolveProfileValue("location", profile, 0)).toBe("Miami, FL");
		expect(resolveProfileValue("location", profile, 1)).toBe("Orlando, FL");
		expect(resolveProfileValue("location", profile, 2)).toBeNull();

		const result = await fillForm(doc, WORKDAY_URL, {
			profile,
			delayRangeMs: [60, 60],
			repeaterTimeoutMs: 500,
		});

		expect(result.cancelled).toBe(false);
		expect((doc.getElementById("personal-location") as HTMLInputElement).value).toBe(
			"Miami, Florida, United States of America",
		);
		expect((doc.getElementById("workExperience-1--location") as HTMLInputElement).value).toBe(
			"Miami, FL",
		);
		expect((doc.getElementById("workExperience-2--location") as HTMLInputElement).value).toBe(
			"Orlando, FL",
		);
		expect((doc.getElementById("workExperience-2--jobTitle") as HTMLInputElement).value).toBe(
			"Data Analyst",
		);

		// AbortSignal interrupts repeater polling immediately
		const abortWin = new Window({ url: WORKDAY_URL });
		abortWin.document.write(`
			<div data-automation-id="workdayApplication">
				<div data-automation-id="workExperienceSection">
					<input id="workExperience-1--jobTitle" name="workExperience-1--jobTitle" type="text" />
					<button id="add-work-stall" type="button" data-automation-id="Add">Add</button>
				</div>
			</div>
		`);
		const abortController = new AbortController();
		setTimeout(() => abortController.abort(), 40);
		const startedAt = Date.now();
		const abortedResult = await fillForm(abortWin.document as unknown as Document, WORKDAY_URL, {
			profile,
			delayRangeMs: [0, 0],
			repeaterTimeoutMs: 2000,
			signal: abortController.signal,
		});
		expect(abortedResult.cancelled).toBe(true);
		expect(Date.now() - startedAt).toBeLessThan(500);
	});

	test("mutationWatcher pauses signature advancement during active fill and emits Wave-2 fields on flushPending", async () => {
		const win = new Window({ url: WORKDAY_URL });
		win.document.write(`
			<div id="root">
				<h2>My Information</h2>
				<input id="wave1-first" type="text" />
			</div>
		`);
		const root = win.document.getElementById("root") as unknown as Element;
		let isFilling = true;
		const events: StepChangeEvent[] = [];

		const watcher = createMutationWatcher(
			root,
			(ev) => {
				events.push(ev);
			},
			15,
			{ isPaused: () => isFilling },
		);
		const initialSignature = computeFormStepSignature(root).signature;

		// Mount Wave-2 field while isFilling === true
		const wave2 = win.document.createElement("input");
		wave2.id = "wave2-email";
		wave2.setAttribute("type", "email");
		root.appendChild(wave2 as unknown as Node);

		await wait(45);
		// Must not advance lastSignature or emit while paused
		expect(events.length).toBe(0);
		expect(computeFormStepSignature(root).signature).not.toBe(initialSignature);

		// Once fill completes, flushPending emits the Wave-2 transition
		isFilling = false;
		watcher.flushPending();
		watcher.disconnect();

		expect(events.length).toBe(1);
		expect(events[0]?.currentSignature).not.toBe(initialSignature);
		expect(events[0]?.currentSignature).toBe(computeFormStepSignature(root).signature);
		expect(events[0]?.currentSignature).toContain("id:wave2-email");
	});

	test("normalizes non-repeater -- tokens, Step 1 fields, and skills controls", () => {
		expect(resolveWorkdayAutomationId("address--countryRegion")).toBe("state");
		expect(resolveWorkdayAutomationId("source--source")).toBe("referralSource");
		expect(resolveWorkdayAutomationId("name--preferredName")).toBe("preferredName");
		expect(resolveWorkdayAutomationId("candidateIsPreviousWorker")).toBe("previouslyEmployed");
		expect(resolveWorkdayAutomationId("skills--skills")).toBe("skills");
		expect(resolveWorkdayAutomationId("formField-skillsPrompt")).toBe("skills");

		const win = new Window({ url: WORKDAY_URL });
		win.document.write(`
			<div data-automation-id="skillsSection">
				<div data-automation-id="multiselectInputContainer">
					<input id="input-99" data-automation-id="searchBox" type="text" />
				</div>
			</div>
		`);
		const searchInput = win.document.getElementById("input-99") as unknown as Element;
		expect(
			workdayAdapter.resolveCanonicalKey(
				{
					id: "input-99",
					name: "",
					automationId: "searchBox",
					label: "",
					normalizedLabel: "",
					ariaLabel: "",
					placeholder: "Search",
					kind: "combobox",
				},
				searchInput,
			),
		).toBe("skills");
	});

	test("fills skills into text inputs and Workday multiselectInputContainer controls with active variant fallback", async () => {
		const win = new Window({ url: WORKDAY_URL });
		win.document.write(`
			<div data-automation-id="workdayApplication">
				<form>
					<label for="skills-text">Technical Skills</label>
					<input id="skills-text" name="skills" type="text" />

					<div data-automation-id="formField-skillsPrompt">
						<label for="skills--skills">Type to Add Skills</label>
						<div data-automation-id="multiselectInputContainer">
							<ul data-automation-id="selectedItemList"></ul>
							<input id="skills--skills" data-automation-id="searchBox" type="text" aria-controls="skills-listbox" />
						</div>
						<div id="skills-listbox" role="listbox"></div>
					</div>
				</form>
			</div>
		`);
		const doc = win.document as unknown as Document;
		const searchBox = doc.getElementById("skills--skills") as HTMLInputElement;
		const listbox = doc.getElementById("skills-listbox") as HTMLElement;
		const selectedList = doc.querySelector(
			'[data-automation-id="selectedItemList"]',
		) as HTMLElement;
		const catalog = ["TypeScript", "SQL", "Python"];

		searchBox.addEventListener("input", () => {
			const query = searchBox.value.trim().toLowerCase();
			listbox.innerHTML = "";
			for (const skill of catalog) {
				if (!query || skill.toLowerCase().includes(query)) {
					const opt = doc.createElement("div");
					opt.setAttribute("role", "option");
					opt.textContent = skill;
					opt.addEventListener("click", () => {
						const li = doc.createElement("li");
						const chip = doc.createElement("span");
						chip.setAttribute("data-automation-id", "selectedItem");
						chip.textContent = skill;
						li.appendChild(chip);
						selectedList.appendChild(li);
						searchBox.value = "";
						listbox.innerHTML = "";
					});
					listbox.appendChild(opt);
				}
			}
		});

		const profile = CandidateProfileSchema.parse({
			skills: [],
			activeVariantId: "var-1",
			variants: [
				{
					id: "var-1",
					name: "Data Variant",
					skills: ["TypeScript", "SQL"],
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:00:00Z",
				},
			],
		});

		const result = await fillForm(doc, WORKDAY_URL, {
			profile,
			delayRangeMs: [0, 0],
			comboboxTimeoutMs: 200,
		});

		const textInput = doc.getElementById("skills-text") as HTMLInputElement;
		expect(textInput.value).toBe("TypeScript, SQL");
		expect(readComboboxValue(searchBox)).toBe("TypeScript, SQL");
		expect(result.filledCount).toBe(2);
	});
});

describe("Workday repeater-aware dictionary lookup & fill precedence", () => {
	test("Tier 2 canonical alias matching uses live Workday DOM element context for repeater location fields", () => {
		const win = new Window({ url: WORKDAY_URL });
		win.document.write(`
			<div data-automation-id="workdayApplication">
				<div data-automation-id="addressSection">
					<label for="personal-location">Location</label>
					<input id="personal-location" name="location" data-automation-id="location" type="text" />
				</div>
				<div data-automation-id="workExperience-1">
					<label for="work-location">Location</label>
					<input id="work-location" name="location" data-automation-id="location" type="text" />
				</div>
				<div data-automation-id="education-1">
					<label for="edu-location">Location</label>
					<input id="edu-location" name="location" data-automation-id="location" type="text" />
				</div>
			</div>
		`);
		const doc = win.document as unknown as Document;
		const summary = distillDom(doc, WORKDAY_URL);

		const personalField = summary.fields.find((f) => f.id === "personal-location");
		const workField = summary.fields.find((f) => f.id === "work-location");
		const eduField = summary.fields.find((f) => f.id === "edu-location");
		expect(personalField).toBeDefined();
		expect(workField).toBeDefined();
		expect(eduField).toBeDefined();

		const personalEl = doc.getElementById("personal-location");
		const workEl = doc.getElementById("work-location");
		const eduEl = doc.getElementById("edu-location");

		const entries = [
			DictionaryEntrySchema.parse({
				id: "dict-current-loc",
				label: "Current Location",
				normalizedLabel: "current location",
				answerValue: "San Francisco, CA",
				fieldType: "text",
				createdAt: "2026-01-01T00:00:00Z",
				updatedAt: "2026-01-01T00:00:00Z",
			}),
			DictionaryEntrySchema.parse({
				id: "dict-work-loc",
				label: "Work Location",
				normalizedLabel: "work location",
				answerValue: "Austin, TX",
				fieldType: "text",
				createdAt: "2026-01-01T00:00:00Z",
				updatedAt: "2026-01-01T00:00:00Z",
			}),
		];
		const index = createDictionaryIndex(entries);

		if (personalField && workField && eduField) {
			// Standalone location resolves to top-level `location` -> "Current Location"
			expect(
				matchDictionaryEntry(personalField, entries, workdayAdapter, personalEl)?.entry.id,
			).toBe("dict-current-loc");
			expect(
				matchDictionaryEntryWithIndex(personalField, index, workdayAdapter, personalEl)?.entry.id,
			).toBe("dict-current-loc");

			// Work experience location resolves to `experienceLocation` -> "Work Location"
			expect(workdayAdapter.resolveCanonicalKey(workField, workEl)).toBe("experienceLocation");
			const workMatch = matchDictionaryEntry(workField, entries, workdayAdapter, workEl);
			expect(workMatch?.tier).toBe("alias");
			expect(workMatch?.entry.id).toBe("dict-work-loc");
			expect(
				matchDictionaryEntryWithIndex(workField, index, workdayAdapter, workEl)?.entry.id,
			).toBe("dict-work-loc");

			// Education location resolves to null and must NOT match top-level `location` alias
			expect(workdayAdapter.resolveCanonicalKey(eduField, eduEl)).toBeNull();
			expect(matchDictionaryEntry(eduField, entries, workdayAdapter, eduEl)).toBeNull();
			expect(matchDictionaryEntryWithIndex(eduField, index, workdayAdapter, eduEl)).toBeNull();
		}
	});

	test("fillForm isolates multi-row Workday repeaters from flat dictionary entries while keeping standalone dictionary overrides", async () => {
		const win = new Window({ url: WORKDAY_URL });
		win.document.write(`
			<div data-automation-id="workdayApplication">
				<div data-automation-id="workExperienceSection">
					<div data-automation-id="workExperience-1">
						<label for="workExperience-1--jobTitle">Job Title</label>
						<input id="workExperience-1--jobTitle" name="workExperience-1--jobTitle" data-automation-id="jobTitle" type="text" />
						<label for="workExperience-1--companyName">Company</label>
						<input id="workExperience-1--companyName" name="workExperience-1--companyName" data-automation-id="companyName" type="text" />
						<label for="workExperience-1--location">Location</label>
						<input id="workExperience-1--location" name="workExperience-1--location" data-automation-id="location" type="text" />
					</div>
					<div data-automation-id="workExperience-2">
						<label for="workExperience-2--jobTitle">Job Title</label>
						<input id="workExperience-2--jobTitle" name="workExperience-2--jobTitle" data-automation-id="jobTitle" type="text" />
						<label for="workExperience-2--companyName">Company</label>
						<input id="workExperience-2--companyName" name="workExperience-2--companyName" data-automation-id="companyName" type="text" />
						<label for="workExperience-2--location">Location</label>
						<input id="workExperience-2--location" name="workExperience-2--location" data-automation-id="location" type="text" />
					</div>
					<div data-automation-id="workExperience-3">
						<label for="workExperience-3--jobTitle">Job Title</label>
						<input id="workExperience-3--jobTitle" name="workExperience-3--jobTitle" data-automation-id="jobTitle" type="text" />
						<label for="workExperience-3--companyName">Company</label>
						<input id="workExperience-3--companyName" name="workExperience-3--companyName" data-automation-id="companyName" type="text" />
					</div>
				</div>
				<div data-automation-id="educationSection">
					<div data-automation-id="education-1">
						<label for="education-1--school">School</label>
						<input id="education-1--school" name="education-1--school" data-automation-id="school" type="text" />
						<label for="education-1--degree">Degree</label>
						<input id="education-1--degree" name="education-1--degree" data-automation-id="degree" type="text" />
						<label for="education-1--location">Location</label>
						<input id="education-1--location" name="education-1--location" data-automation-id="location" type="text" />
					</div>
					<div data-automation-id="education-2">
						<label for="education-2--school">School</label>
						<input id="education-2--school" name="education-2--school" data-automation-id="school" type="text" />
						<label for="education-2--degree">Degree</label>
						<input id="education-2--degree" name="education-2--degree" data-automation-id="degree" type="text" />
					</div>
					<div data-automation-id="education-3">
						<label for="education-3--school">School</label>
						<input id="education-3--school" name="education-3--school" data-automation-id="school" type="text" />
					</div>
				</div>
				<div data-automation-id="customQuestionsSection">
					<label for="notice-period">Notice Period</label>
					<input id="notice-period" name="noticePeriod" type="text" />
				</div>
			</div>
		`);
		const doc = win.document as unknown as Document;

		const dictionary = [
			DictionaryEntrySchema.parse({
				id: "dict-title",
				label: "Job Title",
				normalizedLabel: "job title",
				answerValue: "STALE DICT TITLE",
				fieldType: "text",
				createdAt: "2026-01-01T00:00:00Z",
				updatedAt: "2026-01-01T00:00:00Z",
			}),
			DictionaryEntrySchema.parse({
				id: "dict-company",
				label: "Company",
				normalizedLabel: "company",
				answerValue: "STALE DICT COMPANY",
				fieldType: "text",
				createdAt: "2026-01-01T00:00:00Z",
				updatedAt: "2026-01-01T00:00:00Z",
			}),
			DictionaryEntrySchema.parse({
				id: "dict-school",
				label: "School",
				normalizedLabel: "school",
				answerValue: "STALE DICT SCHOOL",
				fieldType: "text",
				createdAt: "2026-01-01T00:00:00Z",
				updatedAt: "2026-01-01T00:00:00Z",
			}),
			DictionaryEntrySchema.parse({
				id: "dict-degree",
				label: "Degree",
				normalizedLabel: "degree",
				answerValue: "STALE DICT DEGREE",
				fieldType: "text",
				createdAt: "2026-01-01T00:00:00Z",
				updatedAt: "2026-01-01T00:00:00Z",
			}),
			DictionaryEntrySchema.parse({
				id: "dict-location",
				label: "Current Location",
				normalizedLabel: "current location",
				answerValue: "STALE DICT LOCATION",
				fieldType: "text",
				createdAt: "2026-01-01T00:00:00Z",
				updatedAt: "2026-01-01T00:00:00Z",
			}),
			DictionaryEntrySchema.parse({
				id: "dict-notice",
				label: "Notice Period",
				normalizedLabel: "notice period",
				answerValue: "4 weeks (from dictionary)",
				fieldType: "text",
				createdAt: "2026-01-01T00:00:00Z",
				updatedAt: "2026-01-01T00:00:00Z",
			}),
		];

		const profile = makeMultiEntryProfile();
		const result = await fillForm(doc, WORKDAY_URL, {
			profile,
			dictionary,
			delayRangeMs: [0, 0],
		});

		// Work rows 1 & 2 get distinct profile entries
		expect((doc.getElementById("workExperience-1--jobTitle") as HTMLInputElement).value).toBe(
			"Senior Data Analyst",
		);
		expect((doc.getElementById("workExperience-1--companyName") as HTMLInputElement).value).toBe(
			"Stillfront Group",
		);
		expect((doc.getElementById("workExperience-1--location") as HTMLInputElement).value).toBe(
			"Miami, FL",
		);
		expect((doc.getElementById("workExperience-2--jobTitle") as HTMLInputElement).value).toBe(
			"Data Analyst",
		);
		expect((doc.getElementById("workExperience-2--companyName") as HTMLInputElement).value).toBe(
			"Acme Analytics",
		);
		expect((doc.getElementById("workExperience-2--location") as HTMLInputElement).value).toBe(
			"Orlando, FL",
		);

		// Out-of-range work row 3 remains empty and unmatched (never receives flat dictionary value)
		expect((doc.getElementById("workExperience-3--jobTitle") as HTMLInputElement).value).toBe("");
		expect((doc.getElementById("workExperience-3--companyName") as HTMLInputElement).value).toBe(
			"",
		);
		const row3TitleOutcome = result.outcomes.find(
			(o) => o.selector === "#workExperience-3--jobTitle",
		);
		expect(row3TitleOutcome?.status).toBe("unmatched");
		expect(row3TitleOutcome?.source).toBe("none");

		// Education rows 1 & 2 get distinct profile entries, while education location stays unmatched
		expect((doc.getElementById("education-1--school") as HTMLInputElement).value).toBe(
			"University of Florida",
		);
		expect((doc.getElementById("education-1--degree") as HTMLInputElement).value).toBe(
			"Master of Science",
		);
		expect((doc.getElementById("education-1--location") as HTMLInputElement).value).toBe("");
		expect((doc.getElementById("education-2--school") as HTMLInputElement).value).toBe(
			"Florida International University",
		);
		expect((doc.getElementById("education-2--degree") as HTMLInputElement).value).toBe(
			"Bachelor of Science",
		);

		// Out-of-range education row 3 remains empty and unmatched
		expect((doc.getElementById("education-3--school") as HTMLInputElement).value).toBe("");
		const row3SchoolOutcome = result.outcomes.find((o) => o.selector === "#education-3--school");
		expect(row3SchoolOutcome?.status).toBe("unmatched");
		expect(row3SchoolOutcome?.source).toBe("none");

		// Standalone non-repeater question still uses dictionary-first override
		expect((doc.getElementById("notice-period") as HTMLInputElement).value).toBe(
			"4 weeks (from dictionary)",
		);
		const noticeOutcome = result.outcomes.find((o) => o.selector === "#notice-period");
		expect(noticeOutcome?.status).toBe("filled");
		expect(noticeOutcome?.source).toBe("dictionary");
		expect(result.matchedDictionaryEntryIds).toEqual(["dict-notice"]);
	});
});

describe("Conditional rescans, Workday availableStartDate, and bounded step continuation", () => {
	test("Pass 2+ retries an already-mounted State select populated after Country without stale needs_manual outcomes", async () => {
		const win = new Window({ url: "https://boards.greenhouse.io/acme/jobs/99" });
		win.document.write(`
			<form id="application_form">
				<label for="state">State *</label>
				<select id="state" name="state" required>
					<option value="">Select state...</option>
				</select>
				<label for="country">Country *</label>
				<select id="country" name="country" required>
					<option value="">Select country...</option>
					<option value="US">United States of America</option>
					<option value="CA">Canada</option>
				</select>
			</form>
		`);
		const doc = win.document as unknown as Document;
		const countrySelect = doc.getElementById("country") as HTMLSelectElement;
		const stateSelect = doc.getElementById("state") as HTMLSelectElement;

		countrySelect.addEventListener("change", () => {
			if (countrySelect.value === "US") {
				setTimeout(() => {
					stateSelect.innerHTML = `
						<option value="">Select state...</option>
						<option value="FL">Florida</option>
						<option value="CA">California</option>
					`;
				}, 30);
			}
		});

		const profile = makeMultiEntryProfile();
		const result = await fillForm(doc, "https://boards.greenhouse.io/acme/jobs/99", {
			profile,
			delayRangeMs: [0, 0],
			rescanTimeoutMs: 300,
		});

		expect(countrySelect.value).toBe("US");
		expect(stateSelect.value).toBe("FL");
		expect(result.missingFields).toHaveLength(0);
		expect(result.outcomes.filter((o) => o.status === "needs_manual")).toHaveLength(0);
		expect(result.outcomes.find((o) => o.selector === "#state")?.status).toBe("filled");
	});

	test("Pass 2+ fills a follow-up field revealed by a file upload", async () => {
		const win = new Window({ url: "https://boards.greenhouse.io/acme/jobs/100" });
		const prevFile = globalThis.File;
		const prevDataTransfer = globalThis.DataTransfer;
		Object.assign(globalThis, {
			File: win.File,
			DataTransfer: win.DataTransfer,
		});
		try {
			win.document.write(`
				<form id="application_form">
					<label for="resume">Resume *</label>
					<input id="resume" name="resume" type="file" required />
					<div id="post-upload-container"></div>
				</form>
			`);
			const doc = win.document as unknown as Document;
			const resumeInput = doc.getElementById("resume") as HTMLInputElement;
			const container = doc.getElementById("post-upload-container") as HTMLElement;

			resumeInput.addEventListener("change", () => {
				if ((resumeInput.files?.length ?? 0) > 0) {
					container.innerHTML = `
						<label for="linkedin_url">LinkedIn Profile</label>
						<input id="linkedin_url" name="linkedin" type="url" />
					`;
				}
			});

			const profile = makeMultiEntryProfile();
			const result = await fillForm(doc, "https://boards.greenhouse.io/acme/jobs/100", {
				profile,
				resumeFile: {
					fileName: "resume.pdf",
					mimeType: "application/pdf",
					base64Chunks: [btoa("%PDF-1.4 resume")],
				},
				delayRangeMs: [0, 0],
				rescanTimeoutMs: 250,
			});

			expect(resumeInput.files?.[0]?.name).toBe("resume.pdf");
			expect((doc.getElementById("linkedin_url") as HTMLInputElement | null)?.value).toBe(
				"https://linkedin.com/in/cinthya",
			);
			expect(result.filledCount).toBe(2);
		} finally {
			Object.assign(globalThis, {
				File: prevFile,
				DataTransfer: prevDataTransfer,
			});
		}
	});

	test("Pass 2+ settles and fills staggered async fields arriving 30 ms apart", async () => {
		const win = new Window({ url: "https://boards.greenhouse.io/acme/jobs/101" });
		win.document.write(`
			<form id="application_form">
				<label for="country">Country</label>
				<select id="country" name="country">
					<option value="">Select...</option>
					<option value="US">United States of America</option>
				</select>
				<div id="async-container"></div>
			</form>
		`);
		const doc = win.document as unknown as Document;
		const countrySelect = doc.getElementById("country") as HTMLSelectElement;
		const container = doc.getElementById("async-container") as HTMLElement;

		countrySelect.addEventListener("change", () => {
			setTimeout(() => {
				const div1 = doc.createElement("div");
				div1.innerHTML = `<label for="city">City</label><input id="city" name="city" type="text" />`;
				container.appendChild(div1);
			}, 30);
			setTimeout(() => {
				const div2 = doc.createElement("div");
				div2.innerHTML = `<label for="postal_code">Postal Code</label><input id="postal_code" name="postal_code" type="text" />`;
				container.appendChild(div2);
			}, 60);
			setTimeout(() => {
				const div3 = doc.createElement("div");
				div3.innerHTML = `<label for="linkedin">LinkedIn</label><input id="linkedin" name="linkedin" type="url" />`;
				container.appendChild(div3);
			}, 90);
		});

		const profile = makeMultiEntryProfile();
		const result = await fillForm(doc, "https://boards.greenhouse.io/acme/jobs/101", {
			profile,
			delayRangeMs: [0, 0],
			rescanTimeoutMs: 400,
		});

		expect((doc.getElementById("city") as HTMLInputElement | null)?.value).toBe("Miami");
		expect((doc.getElementById("postal_code") as HTMLInputElement | null)?.value).toBe("33101");
		expect((doc.getElementById("linkedin") as HTMLInputElement | null)?.value).toBe(
			"https://linkedin.com/in/cinthya",
		);
		expect(result.filledCount).toBe(4);
	});

	test("Pass 2+ expands and fills a conditionally revealed Workday repeater", async () => {
		const win = new Window({ url: WORKDAY_URL });
		win.document.write(`
			<div data-automation-id="workdayApplication">
				<label for="has_exp">Previously Employed?</label>
				<select id="has_exp" name="previouslyEmployed" data-automation-id="candidateIsPreviousWorker">
					<option value="">Select...</option>
					<option value="yes">Yes</option>
					<option value="no">No</option>
				</select>
				<div id="exp-wrapper" data-automation-id="workExperienceSection" hidden>
					<div id="exp-rows">
						<div data-automation-id="workExperience-1">
							<label for="workExperience-1--jobTitle">Job Title</label>
							<input id="workExperience-1--jobTitle" name="workExperience-1--jobTitle" data-automation-id="jobTitle" type="text" />
						</div>
					</div>
					<button type="button" id="add-exp" data-automation-id="add-button">Add Another</button>
				</div>
			</div>
		`);
		const doc = win.document as unknown as Document;
		const selectEl = doc.getElementById("has_exp") as HTMLSelectElement;
		const expWrapper = doc.getElementById("exp-wrapper") as HTMLElement;
		const expRows = doc.getElementById("exp-rows") as HTMLElement;
		const addBtn = doc.getElementById("add-exp") as HTMLButtonElement;

		selectEl.addEventListener("change", () => {
			expWrapper.removeAttribute("hidden");
		});
		let rowCount = 1;
		addBtn.addEventListener("click", () => {
			rowCount += 1;
			const row = doc.createElement("div");
			row.setAttribute("data-automation-id", `workExperience-${rowCount}`);
			row.innerHTML = `
				<label for="workExperience-${rowCount}--jobTitle">Job Title</label>
				<input id="workExperience-${rowCount}--jobTitle" name="workExperience-${rowCount}--jobTitle" data-automation-id="jobTitle" type="text" />
			`;
			expRows.appendChild(row);
		});

		const profile = makeMultiEntryProfile();
		profile.applicationDefaults.previouslyEmployed = false;

		await fillForm(doc, WORKDAY_URL, {
			profile,
			delayRangeMs: [0, 0],
			rescanTimeoutMs: 250,
			repeaterTimeoutMs: 250,
		});

		expect((doc.getElementById("workExperience-1--jobTitle") as HTMLInputElement).value).toBe(
			"Senior Data Analyst",
		);
		expect(
			(doc.getElementById("workExperience-2--jobTitle") as HTMLInputElement | null)?.value,
		).toBe("Data Analyst");
	});

	test("workdayAdapter maps native date #availableStartDate inside workExperienceSection to noticePeriod while blocking numeric split-date sub-inputs", () => {
		const { document } = loadFixture();
		const availEl = document.getElementById("availableStartDate") as Element;
		expect(availEl).not.toBeNull();

		// Native type="date" #availableStartDate in workday.html maps to noticePeriod, NOT experienceStartDate
		expect(
			workdayAdapter.resolveCanonicalKey(
				{
					id: "availableStartDate",
					name: "dateSectionMonth-input",
					automationId: "dateSectionMonth-input",
					label: "Earliest Start Date",
					normalizedLabel: "earliest start date",
					ariaLabel: "",
					placeholder: "",
					kind: "date",
				},
				availEl,
			),
		).toBe("noticePeriod");

		// Numeric split-date text/number sub-inputs inside workExperienceSection must return null (neither noticePeriod nor experienceStartDate)
		for (const kind of ["text", "number"] as const) {
			expect(
				workdayAdapter.resolveCanonicalKey(
					{
						id: "availableStartDate",
						name: "dateSectionMonth-input",
						automationId: "dateSectionMonth-input",
						label: "Earliest Start Date",
						normalizedLabel: "earliest start date",
						ariaLabel: "",
						placeholder: "",
						kind,
					},
					availEl,
				),
			).toBeNull();
		}
	});

	test("createStepContinuationController allows Back-then-Forward re-fill and expires after idle TTL", () => {
		let nowMs = 1_000_000;
		const controller = createStepContinuationController<{ tabId: number; frameId: number }>({
			idleTtlMs: 5 * 60 * 1000,
			now: () => nowMs,
		});
		const req = { tabId: 42, frameId: 0 };

		// Step 1 fill arms continuation
		controller.onFillComplete({
			userInitiated: true,
			request: req,
			cancelled: false,
			hasCaptcha: false,
			preSignature: "step-1|aid:firstName",
			postSignature: "step-1|aid:firstName",
		});
		expect(controller.isActive()).toBe(true);

		// Step 1 -> Step 2
		expect(
			controller.shouldContinue({
				currentSignature: "step-2|aid:jobTitle",
				fieldCount: 2,
				isFilling: false,
				hasCaptcha: false,
			}),
		).toEqual(req);
		controller.onFillComplete({
			userInitiated: false,
			request: req,
			cancelled: false,
			hasCaptcha: false,
			preSignature: "step-2|aid:jobTitle",
			postSignature: "step-2|aid:jobTitle",
		});

		// Same Step 2 signature is still deduplicated
		expect(
			controller.shouldContinue({
				currentSignature: "step-2|aid:jobTitle",
				fieldCount: 2,
				isFilling: false,
				hasCaptcha: false,
			}),
		).toBeNull();

		// Step 2 -> Back to Step 1
		expect(
			controller.shouldContinue({
				currentSignature: "step-1|aid:firstName",
				fieldCount: 2,
				isFilling: false,
				hasCaptcha: false,
			}),
		).toEqual(req);
		controller.onFillComplete({
			userInitiated: false,
			request: req,
			cancelled: false,
			hasCaptcha: false,
			preSignature: "step-1|aid:firstName",
			postSignature: "step-1|aid:firstName",
		});

		// Step 1 -> Forward to Step 2 again (revisit permitted!)
		expect(
			controller.shouldContinue({
				currentSignature: "step-2|aid:jobTitle",
				fieldCount: 2,
				isFilling: false,
				hasCaptcha: false,
			}),
		).toEqual(req);
		controller.onFillComplete({
			userInitiated: false,
			request: req,
			cancelled: false,
			hasCaptcha: false,
			preSignature: "step-2|aid:jobTitle",
			postSignature: "step-2|aid:jobTitle",
		});

		// Advance clock past idle TTL (5 minutes) -> expires automatically
		nowMs += 5 * 60 * 1000 + 1;
		expect(controller.isActive()).toBe(false);
		expect(
			controller.shouldContinue({
				currentSignature: "step-3|aid:review",
				fieldCount: 1,
				isFilling: false,
				hasCaptcha: false,
			}),
		).toBeNull();
	});

	test("createStepContinuationController anchors to applicationUrl, continues same-application steps, and pauses on cross-job or unparseable URLs", () => {
		const controller = createStepContinuationController<{ tabId: number; frameId: number }>();
		const req = { tabId: 42, frameId: 0 };

		// Anchor to Ashby Job A step 1
		controller.onFillComplete({
			userInitiated: true,
			request: req,
			cancelled: false,
			hasCaptcha: false,
			preSignature: "step-1|email",
			postSignature: "step-1|email",
			applicationUrl: "https://jobs.ashbyhq.com/acme/role-101/application/step-1",
		});
		expect(controller.isActive()).toBe(true);
		expect(controller.getApplicationUrl()).toBe(
			"https://jobs.ashbyhq.com/acme/role-101/application/step-1",
		);

		// Same-application step 2 continues and preserves the original anchored URL
		expect(
			controller.shouldContinue({
				currentSignature: "step-2|experience",
				fieldCount: 2,
				isFilling: false,
				hasCaptcha: false,
				currentUrl: "https://jobs.ashbyhq.com/acme/role-101/application/step-2",
			}),
		).toEqual(req);
		controller.onFillComplete({
			userInitiated: false,
			request: req,
			cancelled: false,
			hasCaptcha: false,
			preSignature: "step-2|experience",
			postSignature: "step-2|experience",
			applicationUrl: "https://jobs.ashbyhq.com/acme/role-101/application/step-2",
		});
		expect(controller.getApplicationUrl()).toBe(
			"https://jobs.ashbyhq.com/acme/role-101/application/step-1",
		);

		// Fast pushState cross-job navigation to Job B immediately pauses and returns null
		expect(
			controller.shouldContinue({
				currentSignature: "step-1|job-b-email",
				fieldCount: 2,
				isFilling: false,
				hasCaptcha: false,
				currentUrl: "https://jobs.ashbyhq.com/acme/role-202/application/step-1",
			}),
		).toBeNull();
		expect(controller.isActive()).toBe(false);
		expect(controller.getApplicationUrl()).toBeNull();

		// Re-arm and verify unparseable / missing currentUrl fails safe by pausing
		controller.onFillComplete({
			userInitiated: true,
			request: req,
			cancelled: false,
			hasCaptcha: false,
			preSignature: "step-1|email",
			postSignature: "step-1|email",
			applicationUrl: "https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Remote/SWE_JR123/apply",
		});
		expect(
			controller.shouldContinue({
				currentSignature: "step-2|questions",
				fieldCount: 1,
				isFilling: false,
				hasCaptcha: false,
				currentUrl: "not-a-valid-url",
			}),
		).toBeNull();
		expect(controller.isActive()).toBe(false);

		// Unparseable applicationUrl also fails safe even if currentUrl matches the same invalid string
		controller.onFillComplete({
			userInitiated: true,
			request: req,
			cancelled: false,
			hasCaptcha: false,
			preSignature: "step-1|email",
			postSignature: "step-1|email",
			applicationUrl: "not-a-valid-url",
		});
		expect(
			controller.shouldContinue({
				currentSignature: "step-2|questions",
				fieldCount: 1,
				isFilling: false,
				hasCaptcha: false,
				currentUrl: "not-a-valid-url",
			}),
		).toBeNull();
		expect(controller.isActive()).toBe(false);
	});

	test("fillForm writes No on combined Workday/Rippling work-auth prompts, H-1B on status dropdowns, and Yes on pure sponsorship prompts", async () => {
		const sponsorshipProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Aarav",
				lastName: "Patel",
				fullName: "Aarav Patel",
				email: "aarav@example.com",
				phone: "+1-555-0142",
				country: "United States",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: true,
				visaStatus: "H-1B",
			},
		});

		const wdWin = new Window({ url: WORKDAY_URL });
		try {
			wdWin.document.write(`
				<div data-automation-id="workdayApplication">
					<label for="wd-combined">Are you legally authorized to work in the United States without requiring visa sponsorship?</label>
					<select id="wd-combined" data-automation-id="workAuthorization">
						<option value="">Select</option>
						<option value="Yes">Yes</option>
						<option value="No">No</option>
					</select>

					<label for="wd-status">Work Authorization Status</label>
					<select id="wd-status" data-automation-id="workAuthorization">
						<option value="">Select</option>
						<option value="US Citizen">US Citizen</option>
						<option value="Green Card">Green Card</option>
						<option value="H-1B">H-1B</option>
					</select>

					<label for="wd-sponsor">Will you now or in the future require sponsorship for employment visa status?</label>
					<select id="wd-sponsor" data-automation-id="workAuthorization">
						<option value="">Select</option>
						<option value="Yes">Yes</option>
						<option value="No">No</option>
					</select>
				</div>
			`);
			const wdDoc = wdWin.document as unknown as Document;
			const wdResult = await fillForm(wdDoc, WORKDAY_URL, {
				profile: sponsorshipProfile,
				delayRangeMs: [0, 0],
			});

			expect((wdDoc.getElementById("wd-combined") as HTMLSelectElement).value).toBe("No");
			expect((wdDoc.getElementById("wd-status") as HTMLSelectElement).value).toBe("H-1B");
			expect((wdDoc.getElementById("wd-sponsor") as HTMLSelectElement).value).toBe("Yes");
			expect(wdResult.filledCount).toBe(3);
			expect(wdResult.outcomes.every((o) => o.status === "filled")).toBe(true);
		} finally {
			await wdWin.close();
		}

		const ripplingUrl = "https://ats.rippling.com/acme/jobs/1234/apply";
		const ripWin = new Window({ url: ripplingUrl });
		try {
			ripWin.document.write(`
				<form data-testid="rippling-ats-form">
					<label for="rip-combined">Are you legally authorized to work in the United States without requiring visa sponsorship?</label>
					<select id="rip-combined" name="work_authorization">
						<option value="">Select</option>
						<option value="Yes">Yes</option>
						<option value="No">No</option>
					</select>

					<label for="rip-combined-sponsorship">Are you authorized to work in the U.S. without sponsorship?</label>
					<select id="rip-combined-sponsorship" name="requires_sponsorship">
						<option value="">Select</option>
						<option value="Yes">Yes</option>
						<option value="No">No</option>
					</select>

					<label for="rip-status">Work Authorization Status</label>
					<select id="rip-status" name="work_authorization">
						<option value="">Select</option>
						<option value="US Citizen">US Citizen</option>
						<option value="Green Card">Green Card</option>
						<option value="H-1B">H-1B</option>
					</select>
				</form>
			`);
			const ripDoc = ripWin.document as unknown as Document;
			const ripResult = await fillForm(ripDoc, ripplingUrl, {
				profile: sponsorshipProfile,
				delayRangeMs: [0, 0],
			});

			expect((ripDoc.getElementById("rip-combined") as HTMLSelectElement).value).toBe("No");
			expect((ripDoc.getElementById("rip-combined-sponsorship") as HTMLSelectElement).value).toBe(
				"No",
			);
			expect((ripDoc.getElementById("rip-status") as HTMLSelectElement).value).toBe("H-1B");
			expect(ripResult.filledCount).toBe(3);
			expect(ripResult.outcomes.every((o) => o.status === "filled")).toBe(true);
		} finally {
			await ripWin.close();
		}
	});
});

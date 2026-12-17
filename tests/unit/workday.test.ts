import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Window } from "happy-dom";
import {
	createStepContinuationController,
	distillDom,
	fillForm,
	readComboboxValue,
	resolveProfileValue,
} from "../../src/core/engine";
import {
	resolveWorkdayAutomationId,
	resolveWorkdayRepeaterIndex,
	workdayAdapter,
} from "../../src/core/engine/adapters/workday";
import {
	type StepChangeEvent,
	computeFormStepSignature,
	createMutationWatcher,
} from "../../src/core/engine/mutationWatcher";
import { type CandidateProfile, CandidateProfileSchema } from "../../src/core/schema";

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
				location: "Stockholm, Sweden",
			},
			{
				id: "exp-2",
				company: "Acme Analytics",
				title: "Data Analyst",
				location: "Austin, TX",
			},
		],
		education: [
			{
				id: "edu-1",
				school: "University of Florida",
				degree: "Master of Science",
				fieldOfStudy: "Data Science",
			},
			{
				id: "edu-2",
				school: "Florida International University",
				degree: "Bachelor of Science",
				fieldOfStudy: "Statistics",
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
		expect(resolveWorkdayAutomationId("education-1--school")).toBe("school");
		expect(resolveWorkdayAutomationId("education-1--degree")).toBe("degree");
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

		// Non-split text input with availableStartDate still maps to noticePeriod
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
		expect(events[0]?.stepHeader).toBe("My Experience");
		expect(events[0]?.previousSignature).not.toBe(events[0]?.currentSignature);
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
		expect(ariaEvents[0]?.stepHeader).toBe("Step Two");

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
		expect(textEvents[0]?.stepHeader).toBe("My Experience");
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

	test("non-Workday pages do not classify plain button[aria-haspopup='listbox'] without role='combobox' as form fields", () => {
		const win = new Window({ url: "https://example.com/jobs/1" });
		win.document.write(`
			<form>
				<button id="menu-btn" type="button" aria-haspopup="listbox">Actions</button>
				<input id="email" name="email" type="email" />
			</form>
		`);
		const summary = distillDom(win.document as unknown as Document, "https://example.com/jobs/1");
		expect(summary.fields.map((f) => f.id)).toEqual(["email"]);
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
		expect(resolveProfileValue("currentCompany", profile, 1)).toBe("Acme Analytics");
		expect(resolveProfileValue("currentTitle", profile, 1)).toBe("Data Analyst");
		expect(resolveProfileValue("school", profile, 1)).toBe("Florida International University");
		expect(resolveProfileValue("degree", profile, 1)).toBe("Bachelor of Science");
		expect(resolveProfileValue("fieldOfStudy", profile, 1)).toBe("Statistics");

		// Out-of-range indices must return null instead of duplicating index 0
		expect(resolveProfileValue("currentCompany", profile, 2)).toBeNull();
		expect(resolveProfileValue("currentTitle", profile, 2)).toBeNull();
		expect(resolveProfileValue("school", profile, 2)).toBeNull();
		expect(resolveProfileValue("degree", profile, 2)).toBeNull();
		expect(resolveProfileValue("fieldOfStudy", profile, 2)).toBeNull();
	});

	test("expands Workday workExperience and education repeaters via Add buttons and fills all rows by index", async () => {
		const win = new Window({ url: WORKDAY_URL });
		win.document.write(`
			<div data-automation-id="workdayApplication">
				<div data-automation-id="workExperienceSection">
					<div class="work-rows">
						<label for="workExperience-1--jobTitle">Job Title</label>
						<input id="workExperience-1--jobTitle" name="workExperience-1--jobTitle" type="text" />
						<label for="workExperience-1--companyName">Company</label>
						<input id="workExperience-1--companyName" name="workExperience-1--companyName" type="text" />
					</div>
					<button id="add-work" type="button" data-automation-id="Add Another">Add Another</button>
				</div>

				<div data-automation-id="educationSection">
					<div class="edu-rows">
						<label for="education-1--school">School</label>
						<input id="education-1--school" name="education-1--school" type="text" />
						<label for="education-1--fieldOfStudy">Field of Study</label>
						<input id="education-1--fieldOfStudy" name="education-1--fieldOfStudy" type="text" />
					</div>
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
			wrapper.innerHTML = `
				<label for="workExperience-${workRows}--jobTitle">Job Title</label>
				<input id="workExperience-${workRows}--jobTitle" name="workExperience-${workRows}--jobTitle" type="text" />
				<label for="workExperience-${workRows}--companyName">Company</label>
				<input id="workExperience-${workRows}--companyName" name="workExperience-${workRows}--companyName" type="text" />
			`;
			container.appendChild(wrapper);
		});

		let eduRows = 1;
		let eduAddClicks = 0;
		(doc.getElementById("add-edu") as HTMLButtonElement).addEventListener("click", () => {
			eduAddClicks += 1;
			eduRows += 1;
			const container = doc.querySelector(".edu-rows") as HTMLElement;
			const wrapper = doc.createElement("div");
			wrapper.innerHTML = `
				<label for="education-${eduRows}--school">School</label>
				<input id="education-${eduRows}--school" name="education-${eduRows}--school" type="text" />
				<label for="education-${eduRows}--fieldOfStudy">Field of Study</label>
				<input id="education-${eduRows}--fieldOfStudy" name="education-${eduRows}--fieldOfStudy" type="text" />
			`;
			container.appendChild(wrapper);
		});

		const result = await fillForm(doc, WORKDAY_URL, {
			profile: makeMultiEntryProfile(),
			delayRangeMs: [0, 0],
		});

		expect(workAddClicks).toBe(1);
		expect(eduAddClicks).toBe(1);
		expect(result.filledCount).toBe(8);
		expect((doc.getElementById("workExperience-1--jobTitle") as HTMLInputElement).value).toBe(
			"Senior Data Analyst",
		);
		expect((doc.getElementById("workExperience-1--companyName") as HTMLInputElement).value).toBe(
			"Stillfront Group",
		);
		expect((doc.getElementById("workExperience-2--jobTitle") as HTMLInputElement).value).toBe(
			"Data Analyst",
		);
		expect((doc.getElementById("workExperience-2--companyName") as HTMLInputElement).value).toBe(
			"Acme Analytics",
		);
		expect((doc.getElementById("education-1--school") as HTMLInputElement).value).toBe(
			"University of Florida",
		);
		expect((doc.getElementById("education-1--fieldOfStudy") as HTMLInputElement).value).toBe(
			"Data Science",
		);
		expect((doc.getElementById("education-2--school") as HTMLInputElement).value).toBe(
			"Florida International University",
		);
		expect((doc.getElementById("education-2--fieldOfStudy") as HTMLInputElement).value).toBe(
			"Statistics",
		);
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
			atsPlatform: "smartrecruiters",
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
			atsPlatform: "workday",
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
			atsPlatform: "workday",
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
			atsPlatform: "workday",
			userInitiated: true,
			request: req,
			cancelled: true,
			hasCaptcha: false,
			preSignature: "review|aid:submit",
			postSignature: "review|aid:submit",
		});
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

	test("excludes bare 'Start Date' on date inputs from noticePeriod", () => {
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
		expect(resolveProfileValue("location", profile, 0)).toBe("Stockholm, Sweden");
		expect(resolveProfileValue("location", profile, 1)).toBe("Austin, TX");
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
			"Stockholm, Sweden",
		);
		expect((doc.getElementById("workExperience-2--location") as HTMLInputElement).value).toBe(
			"Austin, TX",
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
		const initialSignature = watcher.getSignature();

		// Mount Wave-2 field while isFilling === true
		const wave2 = win.document.createElement("input");
		wave2.id = "wave2-email";
		wave2.setAttribute("type", "email");
		root.appendChild(wave2 as unknown as Node);

		await wait(45);
		// Must not advance lastSignature or emit while paused
		expect(events.length).toBe(0);
		expect(watcher.getSignature()).toBe(initialSignature);

		// Once fill completes, flushPending emits the Wave-2 transition
		isFilling = false;
		watcher.flushPending();
		watcher.disconnect();

		expect(events.length).toBe(1);
		expect(events[0]?.previousSignature).toBe(initialSignature);
		expect(events[0]?.currentSignature).toContain("id:wave2-email");
	});
});

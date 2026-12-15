import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Window } from "happy-dom";
import { resolveWorkdayAutomationId, workdayAdapter } from "../../src/core/engine/adapters/workday";
import {
	type StepChangeEvent,
	computeFormStepSignature,
	createMutationWatcher,
} from "../../src/core/engine/mutationWatcher";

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

		// Canonical key resolution via FieldIdentity including date fields
		expect(
			workdayAdapter.resolveCanonicalKey({
				id: "availableStartDate",
				name: "dateSectionMonth-input",
				label: "Earliest Start Date",
				normalizedLabel: "earliest start date",
				ariaLabel: "",
				placeholder: "",
				kind: "date",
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
});

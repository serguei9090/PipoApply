import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";
import {
	attachPdfFromBase64,
	detectConfirmation,
	distillDom,
	fillCombobox,
	fillForm,
	greenhouseAdapter,
	matchDictionaryEntry,
	resolveProfileValue,
	watchForConfirmation,
} from "../../src/core/engine";
import {
	type CandidateProfile,
	CandidateProfileSchema,
	type DictionaryEntry,
} from "../../src/core/schema";

const FIXTURES_DIR = fileURLToPath(new URL("../fixtures", import.meta.url));

function loadFixture(fileName: string, url: string): { window: Window; document: Document } {
	const html = readFileSync(join(FIXTURES_DIR, fileName), "utf-8");
	const win = new Window({ url });
	win.document.write(html);
	win.document.close();
	return { window: win, document: win.document as unknown as Document };
}

function makeSampleProfile(): CandidateProfile {
	return CandidateProfileSchema.parse({
		personal: {
			firstName: "Cinthya",
			lastName: "Rodriguez",
			fullName: "Cinthya Rodriguez",
			email: "cinthya@example.com",
			phone: "+1-555-0199",
			location: "Miami, FL",
			city: "Miami",
			state: "FL",
			country: "United States",
			linkedinUrl: "https://linkedin.com/in/cinthya",
			githubUrl: "https://github.com/crhdez",
		},
		workAuthorization: {
			authorizedInUS: true,
			requiresSponsorship: false,
			remotePreference: "remote",
			salaryExpectation: "$120,000",
		},
		experience: [
			{
				id: "exp-1",
				company: "Stillfront Group",
				title: "Senior Data Analyst",
			},
		],
		eeo: {
			gender: "Female",
		},
	});
}

describe("domDistiller & ATS adapters", () => {
	test("distills Greenhouse fixture with React-Select, hidden file input, and metadata", () => {
		const url = "https://boards.greenhouse.io/acmegames/jobs/1234567";
		const { document } = loadFixture("greenhouse.html", url);

		const summary = distillDom(document, url);
		expect(summary.atsPlatform).toBe("greenhouse");
		expect(summary.company).toBe("Acme Games");
		expect(summary.role).toBe("Senior Data Analyst");
		expect(summary.jobKey).toBe("greenhouse:1234567");
		expect(summary.hasFileInput).toBe(true);
		expect(summary.hasCaptcha).toBe(false);
		expect(summary.fieldCount).toBeGreaterThanOrEqual(8);

		const combobox = summary.fields.find((f) => f.kind === "combobox");
		expect(combobox).toBeDefined();
		expect(combobox?.normalizedLabel).toBe("country of residence");
		expect(combobox?.options).toContain("United States");

		const gender = summary.fields.find((f) => f.id === "job_application_gender");
		expect(gender?.isEeo).toBe(true);

		const openEnded = summary.fields.find((f) => f.id === "why_acme");
		expect(openEnded?.isOpenEnded).toBe(true);
		expect(openEnded?.maxLength).toBe(500);
	});

	test("distills Lever fixture metadata and fields", () => {
		const url = "https://jobs.lever.co/nimbustech/abc-123/apply";
		const { document } = loadFixture("lever.html", url);

		const summary = distillDom(document, url);
		expect(summary.atsPlatform).toBe("lever");
		expect(summary.company).toBe("Nimbus Tech");
		expect(summary.role).toBe("Product Data Analyst");
		expect(summary.jobKey).toBe("lever:abc-123");
		expect(summary.hasFileInput).toBe(true);
		expect(summary.fields.some((f) => f.name === "urls[LinkedIn]")).toBe(true);
	});

	test("distills Ashby fixture with deduplicated radio group and ARIA combobox", () => {
		const url = "https://jobs.ashbyhq.com/novalabs/uuid-999/application";
		const { document } = loadFixture("ashby.html", url);

		const summary = distillDom(document, url);
		expect(summary.atsPlatform).toBe("ashby");
		expect(summary.role).toBe("Analytics Engineer");
		expect(summary.jobKey).toBe("ashby:uuid-999");

		const radioFields = summary.fields.filter((f) => f.kind === "radio");
		expect(radioFields.length).toBe(1);
		expect(radioFields[0]?.options).toEqual(["Yes", "No"]);

		const combo = summary.fields.find((f) => f.kind === "combobox");
		expect(combo?.options).toEqual(["Remote", "Hybrid", "Onsite"]);
	});

	test("detects Turnstile CAPTCHA cleanly", () => {
		const win = new Window({ url: "https://example.com/apply" });
		win.document.write(`
			<html><body>
				<form>
					<input type="text" name="name" />
					<div class="cf-turnstile" data-sitekey="abc"></div>
				</form>
			</body></html>
		`);
		const summary = distillDom(win.document as unknown as Document, "https://example.com/apply");
		expect(summary.hasCaptcha).toBe(true);
	});
});

describe("dictionaryMatcher (3-tier precedence)", () => {
	const entries: DictionaryEntry[] = [
		{
			id: "d-1",
			normalizedLabel: "desired salary",
			keywords: ["salary", "compensation"],
			answerValue: "$125,000",
			fieldType: "text",
			createdAt: "2026-12-15T00:00:00Z",
			usageCount: 3,
		},
		{
			id: "d-2",
			normalizedLabel: "linkedin url",
			keywords: ["linkedin"],
			answerValue: "https://linkedin.com/in/custom-dict",
			fieldType: "text",
			createdAt: "2026-12-15T00:00:00Z",
			usageCount: 1,
		},
		{
			id: "d-3",
			normalizedLabel: "how did you hear about us",
			keywords: ["hear", "referral", "source"],
			answerValue: "LinkedIn",
			fieldType: "select",
			createdAt: "2026-12-15T00:00:00Z",
			usageCount: 2,
		},
	];

	test("matches Tier 1 exact normalizedLabel", () => {
		const url = "https://jobs.lever.co/nimbustech/abc-123/apply";
		const { document } = loadFixture("lever.html", url);
		const summary = distillDom(document, url);
		const salaryField = summary.fields.find((f) => f.id === "lever-salary");
		if (!salaryField) throw new Error("Expected salaryField");

		const match = matchDictionaryEntry(salaryField, entries);
		expect(match?.tier).toBe("exact");
		expect(match?.entry.answerValue).toBe("$125,000");
	});

	test("matches Tier 2 adapter canonical alias", () => {
		const url = "https://boards.greenhouse.io/acmegames/jobs/1234567";
		const { document } = loadFixture("greenhouse.html", url);
		const summary = distillDom(document, url);
		const linkedinField = summary.fields.find((f) => f.id === "linkedin_url");
		if (!linkedinField) throw new Error("Expected linkedinField");

		const match = matchDictionaryEntry(linkedinField, entries, greenhouseAdapter);
		expect(match?.tier).toBe("alias");
		expect(match?.entry.answerValue).toBe("https://linkedin.com/in/custom-dict");
	});

	test("matches Tier 3 keyword overlap and respects fieldType compatibility", () => {
		const compatibleField = {
			fieldId: "f-1",
			frameId: 0,
			name: "source",
			id: "source",
			label: "Where did you hear about this role?",
			normalizedLabel: "where did you hear about this role",
			placeholder: "",
			ariaLabel: "",
			kind: "select" as const,
			required: false,
			maxLength: null,
			options: ["LinkedIn", "Other"],
			currentValue: "",
			selector: "#source",
			isEeo: false,
			isOpenEnded: false,
			filled: false,
			fillSource: "none" as const,
		};

		const match = matchDictionaryEntry(compatibleField, entries);
		expect(match?.tier).toBe("keyword");
		expect(match?.entry.id).toBe("d-3");

		// Incompatible fieldType (checkbox should not match select entry)
		const incompatible = { ...compatibleField, kind: "checkbox" as const };
		expect(matchDictionaryEntry(incompatible, entries)).toBeNull();
	});
});

describe("comboboxFiller", () => {
	test("fills async MutationObserver-rendered React-Select options", async () => {
		const win = new Window({ url: "https://boards.greenhouse.io/acmegames/jobs/1" });
		win.document.write(`
			<html><body>
				<div class="select__container">
					<div class="select__control">
						<input id="rs-input" class="select__input" role="combobox" aria-controls="rs-list" />
					</div>
					<div id="rs-list" role="listbox"></div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("rs-input") as HTMLElement;
		const listbox = doc.getElementById("rs-list") as HTMLElement;

		let clickedOption = "";
		setTimeout(() => {
			const opt1 = doc.createElement("div");
			opt1.setAttribute("role", "option");
			opt1.textContent = "United States";
			opt1.addEventListener("click", () => {
				clickedOption = "United States";
			});
			listbox.appendChild(opt1);
		}, 20);

		const result = await fillCombobox(input, "United States", { timeoutMs: 500 });
		expect(result.status).toBe("filled");
		expect(result.matchedText).toBe("United States");
		expect(clickedOption).toBe("United States");
	});

	test("returns needs_manual on low-confidence match", async () => {
		const url = "https://boards.greenhouse.io/acmegames/jobs/1234567";
		const { document } = loadFixture("greenhouse.html", url);
		const combo = document.getElementById("react-select-country-input") as HTMLElement;

		const result = await fillCombobox(combo, "Antarctica", { timeoutMs: 100 });
		expect(result.status).toBe("needs_manual");
	});
});

describe("humanFiller", () => {
	test("fills Greenhouse fixture including PDF attachment and React-Select without submitting", async () => {
		const url = "https://boards.greenhouse.io/acmegames/jobs/1234567";
		const { document } = loadFixture("greenhouse.html", url);

		let submitted = false;
		document.getElementById("application_form")?.addEventListener("submit", () => {
			submitted = true;
		});

		const pdfBase64 = btoa("%PDF-1.4 fake resume content");
		const progressEvents: number[] = [];

		const result = await fillForm(document, url, {
			profile: makeSampleProfile(),
			resumeFile: {
				fileName: "Cinthya_Rodriguez_Resume.pdf",
				mimeType: "application/pdf",
				base64Chunks: [pdfBase64],
			},
			delayRangeMs: [0, 0],
			onProgress: (ev) => progressEvents.push(ev.completed),
		});

		expect(submitted).toBe(false);
		expect(result.cancelled).toBe(false);
		expect(result.filledCount).toBeGreaterThanOrEqual(7);
		expect(progressEvents.length).toBeGreaterThan(0);

		expect((document.getElementById("first_name") as HTMLInputElement).value).toBe("Cinthya");
		expect((document.getElementById("last_name") as HTMLInputElement).value).toBe("Rodriguez");
		expect((document.getElementById("email") as HTMLInputElement).value).toBe(
			"cinthya@example.com",
		);
		expect((document.getElementById("work_auth") as HTMLSelectElement).value).toBe("1");

		const fileInput = document.getElementById("resume") as HTMLInputElement;
		expect(fileInput.files?.length).toBe(1);
		expect(fileInput.files?.[0]?.name).toBe("Cinthya_Rodriguez_Resume.pdf");
	});

	test("supports AbortSignal cancellation and preserves existing values", async () => {
		const url = "https://jobs.lever.co/nimbustech/abc-123/apply";
		const { document } = loadFixture("lever.html", url);

		const nameInput = document.getElementById("lever-name") as HTMLInputElement;
		nameInput.value = "Manual Override Name";

		const controller = new AbortController();
		controller.abort();

		const cancelledResult = await fillForm(document, url, {
			profile: makeSampleProfile(),
			delayRangeMs: [0, 0],
			signal: controller.signal,
		});
		expect(cancelledResult.cancelled).toBe(true);
		expect(cancelledResult.filledCount).toBe(0);

		const normalResult = await fillForm(document, url, {
			profile: makeSampleProfile(),
			overwriteExisting: false,
			delayRangeMs: [0, 0],
		});
		expect(normalResult.cancelled).toBe(false);
		expect(nameInput.value).toBe("Manual Override Name");
		expect((document.getElementById("lever-email") as HTMLInputElement).value).toBe(
			"cinthya@example.com",
		);
	});

	test("attachPdfFromBase64 attaches multi-chunk base64 PDF", () => {
		const win = new Window({ url: "https://example.com" });
		win.document.write('<input id="f" type="file" />');
		const input = win.document.getElementById("f") as unknown as HTMLInputElement;
		const full = btoa("%PDF-1.4 test-multi-chunk");
		const mid = Math.floor(full.length / 2);

		const ok = attachPdfFromBase64(input, {
			fileName: "resume.pdf",
			mimeType: "application/pdf",
			base64Chunks: [full.slice(0, mid), full.slice(mid)],
		});

		expect(ok).toBe(true);
		expect(input.files?.[0]?.name).toBe("resume.pdf");
	});
});

describe("confirmationWatcher", () => {
	test("detects explicit confirmation URL and heading without false positives on active form", () => {
		const activeUrl = "https://boards.greenhouse.io/acmegames/jobs/1234567";
		const { document: activeDoc } = loadFixture("greenhouse.html", activeUrl);
		expect(detectConfirmation(activeUrl, activeDoc).confirmed).toBe(false);

		const confirmUrl = "https://boards.greenhouse.io/acmegames/jobs/1234567/confirmation";
		expect(detectConfirmation(confirmUrl, activeDoc).confirmed).toBe(true);

		const win = new Window({ url: "https://jobs.lever.co/nimbustech/abc-123" });
		win.document.write("<html><body><h1>Thank you for applying!</h1></body></html>");
		const signal = detectConfirmation(
			"https://jobs.lever.co/nimbustech/abc-123",
			win.document as unknown as Document,
		);
		expect(signal.confirmed).toBe(true);
		expect(signal.reason).toBe("heading");
	});

	test("watchForConfirmation fires when DOM mutates to confirmation text", async () => {
		const win = new Window({ url: "https://jobs.ashbyhq.com/novalabs/123" });
		win.document.write("<html><body><div id='root'>Submitting...</div></body></html>");
		const doc = win.document as unknown as Document;

		let detectedReason = "";
		const stop = watchForConfirmation(
			doc,
			() => "https://jobs.ashbyhq.com/novalabs/123",
			(sig) => {
				detectedReason = sig.reason;
			},
		);

		const h2 = doc.createElement("h2");
		h2.textContent = "Application received";
		doc.getElementById("root")?.appendChild(h2);

		await new Promise((r) => setTimeout(r, 20));
		stop();
		expect(detectedReason).toBe("heading");
	});
});

describe("profile applicationDefaults & Greenhouse canonical mappings", () => {
	test("provides backward-compatible schema defaults for preferredName and applicationDefaults", () => {
		const parsed = CandidateProfileSchema.parse({});
		expect(parsed.personal.preferredName).toBe("");
		expect(parsed.applicationDefaults).toEqual({
			referralSource: "LinkedIn",
			salaryExpectation: "",
			underNonCompete: false,
			previouslyEmployed: false,
			referredBy: "N/A",
		});
	});

	test("resolves preferredName fallback, city/state location fallback, and applicationDefaults", () => {
		const profile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Cinthya",
				lastName: "Rodriguez",
				city: "Miami",
				state: "FL",
			},
			workAuthorization: {
				salaryExpectation: "$115,000",
			},
		});

		expect(resolveProfileValue("preferredName", profile)).toBe("Cinthya");
		expect(resolveProfileValue("location", profile)).toBe("Miami, FL, United States");
		expect(resolveProfileValue("referralSource", profile)).toBe("LinkedIn");
		expect(resolveProfileValue("salaryExpectation", profile)).toBe("$115,000");
		expect(resolveProfileValue("underNonCompete", profile)).toBe("No");
		expect(resolveProfileValue("previouslyEmployed", profile)).toBe("No");
		expect(resolveProfileValue("referredBy", profile)).toBe("N/A");

		const customized = CandidateProfileSchema.parse({
			personal: {
				firstName: "Cinthya",
				preferredName: "Cindy",
			},
			applicationDefaults: {
				referralSource: "Company Website",
				salaryExpectation: "$135,000",
				underNonCompete: true,
				previouslyEmployed: true,
				referredBy: "Jane Doe",
			},
		});

		expect(resolveProfileValue("preferredName", customized)).toBe("Cindy");
		expect(resolveProfileValue("referralSource", customized)).toBe("Company Website");
		expect(resolveProfileValue("salaryExpectation", customized)).toBe("$135,000");
		expect(resolveProfileValue("underNonCompete", customized)).toBe("Yes");
		expect(resolveProfileValue("previouslyEmployed", customized)).toBe("Yes");
		expect(resolveProfileValue("referredBy", customized)).toBe("Jane Doe");
	});

	test("fills Greenhouse preferredName, location, and applicationDefaults fields", async () => {
		const url = "https://boards.greenhouse.io/acmegames/jobs/7654321";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form id="application_form">
					<label for="preferred_name">Preferred Name</label>
					<input id="preferred_name" name="job_application[preferred_name]" type="text" />

					<label for="candidate-location">Location</label>
					<input id="candidate-location" name="job_application[location]" type="text" />

					<label for="q_hear">How did you hear about this role?</label>
					<input id="q_hear" name="question_1" type="text" />

					<label for="q_comp">What are your compensation expectations?</label>
					<input id="q_comp" name="question_2" type="text" />

					<label for="q_nc">Are you currently under a non-compete agreement?</label>
					<select id="q_nc" name="question_3">
						<option value="">Select...</option>
						<option value="yes">Yes</option>
						<option value="no">No</option>
					</select>

					<label for="q_prev">Have you previously been employed by Acme Games?</label>
					<select id="q_prev" name="question_4">
						<option value="">Select...</option>
						<option value="yes">Yes</option>
						<option value="no">No</option>
					</select>

					<label for="q_ref">Were you referred by an Acme Games employee?</label>
					<input id="q_ref" name="question_5" type="text" />
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		const profile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Cinthya",
				lastName: "Rodriguez",
				city: "Miami",
				state: "FL",
			},
			applicationDefaults: {
				referralSource: "LinkedIn",
				salaryExpectation: "$130,000",
				underNonCompete: false,
				previouslyEmployed: false,
				referredBy: "N/A",
			},
		});

		const result = await fillForm(doc, url, {
			profile,
			delayRangeMs: [0, 0],
		});

		expect(result.filledCount).toBe(7);
		expect((doc.getElementById("preferred_name") as HTMLInputElement).value).toBe("Cinthya");
		expect((doc.getElementById("candidate-location") as HTMLInputElement).value).toBe(
			"Miami, FL, United States",
		);
		expect((doc.getElementById("q_hear") as HTMLInputElement).value).toBe("LinkedIn");
		expect((doc.getElementById("q_comp") as HTMLInputElement).value).toBe("$130,000");
		expect((doc.getElementById("q_nc") as HTMLSelectElement).value).toBe("no");
		expect((doc.getElementById("q_prev") as HTMLSelectElement).value).toBe("no");
		expect((doc.getElementById("q_ref") as HTMLInputElement).value).toBe("N/A");
	});
});

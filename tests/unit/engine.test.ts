import { describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";
import {
	FORM_CONTROL_SELECTOR,
	applyFieldMetadata,
	ashbyAdapter,
	attachPdfFromBase64,
	buildDeepSelector,
	createDictionaryIndex,
	detectConfirmation,
	distillDom,
	fillCheckboxControl,
	fillCombobox,
	fillForm,
	genericAdapter,
	getVisibleText,
	greenhouseAdapter,
	icimsAdapter,
	isComboboxElement,
	matchDictionaryEntryWithIndex,
	normalizeLabel,
	readComboboxValue,
	readFieldValue,
	readRadioGroupValue,
	resolveProfileValue,
	smartrecruitersAdapter,
	upsertDictionaryEntry,
	watchForConfirmation,
} from "../../src/core/engine";
import {
	isLegalOrConsentCheckboxField,
	validateCanonicalKeyForField,
} from "../../src/core/engine/adapters/adapterUtils";
import * as domDistiller from "../../src/core/engine/domDistiller";
import { replaceOrAttachFile } from "../../src/core/engine/humanFiller";
import { normalizeLabel as normalizeLabelFromLeaf } from "../../src/core/engine/normalizeLabel";
import type { FillCompleteMessage } from "../../src/core/messaging/protocol";
import {
	type CandidateProfile,
	CandidateProfileSchema,
	type DictionaryEntry,
} from "../../src/core/schema";
import { buildFillCompleteToast } from "../../src/entrypoints/sidepanel/SidePanelApp";

const FIXTURES_DIR = fileURLToPath(new URL("../fixtures", import.meta.url));

function loadFixture(fileName: string, url: string): { window: Window; document: Document } {
	const html = readFileSync(join(FIXTURES_DIR, fileName), "utf-8");
	const win = new Window({ url });
	win.document.write(html);
	win.document.close();
	return { window: win, document: win.document as unknown as Document };
}

function matchDictionaryEntries(
	field: Parameters<typeof matchDictionaryEntryWithIndex>[0],
	entries: readonly DictionaryEntry[],
	adapter?: Parameters<typeof matchDictionaryEntryWithIndex>[2],
	element?: Parameters<typeof matchDictionaryEntryWithIndex>[3],
) {
	return matchDictionaryEntryWithIndex(field, createDictionaryIndex(entries), adapter, element);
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
		expect(summary.jobKey).toBe("lever:nimbustech/abc-123");
		expect(summary.hasFileInput).toBe(true);
		expect(summary.fields.some((f) => f.name === "urls[LinkedIn]")).toBe(true);
	});

	test("distills Ashby fixture with aria-pressed Yes/No toggle group and ARIA combobox", () => {
		const url = "https://jobs.ashbyhq.com/novalabs/uuid-999/application";
		const { document } = loadFixture("ashby.html", url);

		const summary = distillDom(document, url);
		expect(summary.atsPlatform).toBe("ashby");
		expect(summary.role).toBe("Analytics Engineer");
		expect(summary.jobKey).toBe("ashby:novalabs/uuid-999");

		const sponsorshipField = summary.fields.find((f) => f.id === "sponsorship_q");
		expect(sponsorshipField?.kind).toBe("checkbox");
		expect(sponsorshipField?.required).toBe(true);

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

		const match = matchDictionaryEntries(salaryField, entries);
		expect(match?.tier).toBe("exact");
		expect(match?.entry.answerValue).toBe("$125,000");
	});

	test("matches Tier 2 adapter canonical alias", () => {
		const url = "https://boards.greenhouse.io/acmegames/jobs/1234567";
		const { document } = loadFixture("greenhouse.html", url);
		const summary = distillDom(document, url);
		const linkedinField = summary.fields.find((f) => f.id === "linkedin_url");
		if (!linkedinField) throw new Error("Expected linkedinField");

		const match = matchDictionaryEntries(linkedinField, entries, greenhouseAdapter);
		expect(match?.tier).toBe("alias");
		expect(match?.entry.answerValue).toBe("https://linkedin.com/in/custom-dict");
	});

	test("matches Tier 3 keyword overlap and respects fieldType compatibility", () => {
		const compatibleField = {
			fieldId: "f-1",
			frameId: 0,
			name: "source",
			id: "source",
			automationId: "",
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

		const match = matchDictionaryEntries(compatibleField, entries);
		expect(match?.tier).toBe("keyword");
		expect(match?.entry.id).toBe("d-3");

		// Incompatible fieldType (checkbox should not match select entry)
		const incompatible = { ...compatibleField, kind: "checkbox" as const };
		expect(matchDictionaryEntries(incompatible, entries)).toBeNull();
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
				(input as HTMLInputElement).value = "United States";
				listbox.remove();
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

	test("rescans and fills conditional fields revealed mid-fill by select/radio/checkbox and updates counts", async () => {
		const win = new Window({ url: "https://boards.greenhouse.io/acmegames/jobs/999" });
		win.document.write(`
			<html><body>
				<form id="app-form">
					<label for="first_name">First Name</label>
					<input id="first_name" name="first_name" type="text" required />

					<label for="work_auth">Are you authorized to work in the US?</label>
					<select id="work_auth" name="work_auth" required>
						<option value="">Select...</option>
						<option value="yes">Yes</option>
						<option value="no">No</option>
					</select>

					<div id="conditional-container"></div>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const select = doc.getElementById("work_auth") as HTMLSelectElement;
		const container = doc.getElementById("conditional-container") as HTMLElement;

		// Selecting "Yes" reveals a conditional email field (filled in pass 2) and an unmatched required field
		select.addEventListener("change", () => {
			if (select.value === "yes" && !doc.getElementById("cond_email")) {
				container.innerHTML = `
					<label for="cond_email">Email Address</label>
					<input id="cond_email" name="email" type="email" required />
					<label for="cond_secret">Unmatched Security Clearance Code *</label>
					<input id="cond_secret" name="clearance_code" type="text" required />
				`;
			}
		});

		const result = await fillForm(doc, "https://boards.greenhouse.io/acmegames/jobs/999", {
			profile: makeSampleProfile(),
			delayRangeMs: [0, 0],
		});

		expect(result.cancelled).toBe(false);
		expect((doc.getElementById("first_name") as HTMLInputElement).value).toBe("Cinthya");
		expect((doc.getElementById("work_auth") as HTMLSelectElement).value).toBe("yes");
		expect((doc.getElementById("cond_email") as HTMLInputElement).value).toBe(
			"cinthya@example.com",
		);
		expect(result.totalCount).toBe(4);
		expect(result.filledCount).toBe(3);
		expect(result.outcomes.length).toBe(4);
		expect(result.missingFields.map((f) => f.id)).toEqual(["cond_secret"]);
	});

	test("caps conditional rescan passes at three total passes on dynamic forms that keep adding controls", async () => {
		const win = new Window({ url: "https://example.com/apply" });
		win.document.write(`
			<html><body>
				<form id="dynamic-form">
					<label for="step_select_1">Are you authorized to work in the US?</label>
					<select id="step_select_1" name="work_auth_1">
						<option value="">Select...</option>
						<option value="yes">Yes</option>
					</select>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const form = doc.getElementById("dynamic-form") as HTMLFormElement;
		let createdCount = 1;

		const attachChainListener = (selectEl: HTMLSelectElement) => {
			selectEl.addEventListener("change", () => {
				createdCount += 1;
				const wrapper = doc.createElement("div");
				wrapper.innerHTML = `
					<label for="step_select_${createdCount}">Are you authorized to work in the US?</label>
					<select id="step_select_${createdCount}" name="work_auth_${createdCount}">
						<option value="">Select...</option>
						<option value="yes">Yes</option>
					</select>
				`;
				form.appendChild(wrapper);
				const nextSelect = doc.getElementById(`step_select_${createdCount}`) as HTMLSelectElement;
				attachChainListener(nextSelect);
			});
		};

		attachChainListener(doc.getElementById("step_select_1") as HTMLSelectElement);

		const result = await fillForm(doc, "https://example.com/apply", {
			profile: makeSampleProfile(),
			delayRangeMs: [0, 0],
		});

		// Pass 1 fills #step_select_1 -> reveals #2; Pass 2 fills #2 -> reveals #3; Pass 3 fills #3 -> reveals #4 (stopped at 3 passes)
		expect(result.filledCount).toBe(3);
		expect(result.outcomes.length).toBe(3);
		expect(result.totalCount).toBe(4);
		expect(result.postScan?.fields.length).toBe(4);
		expect((doc.getElementById("step_select_1") as HTMLSelectElement).value).toBe("yes");
		expect((doc.getElementById("step_select_2") as HTMLSelectElement).value).toBe("yes");
		expect((doc.getElementById("step_select_3") as HTMLSelectElement).value).toBe("yes");
		expect((doc.getElementById("step_select_4") as HTMLSelectElement).value).toBe("");
	});

	test("deduplicates retried unfilled controls during conditional rescans, reconciles totalCount to postScan.fields.length, and renders accurate SidePanelApp toast", async () => {
		const win = new Window({ url: "https://example.com/apply/conditional" });
		win.document.write(`
			<html><body>
				<form id="cond-form">
					<label for="state">State *</label>
					<select id="state" name="state" required>
						<option value="">Select state...</option>
					</select>

					<label for="country">Country *</label>
					<select id="country" name="country" required>
						<option value="">Select country...</option>
						<option value="US">United States</option>
						<option value="CA">Canada</option>
					</select>

					<label for="work_auth">Are you authorized to work in the United States? *</label>
					<select id="work_auth" name="work_auth" required>
						<option value="">Select...</option>
						<option value="yes">Yes</option>
						<option value="no">No</option>
					</select>

					<div id="followup-container"></div>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const country = doc.getElementById("country") as HTMLSelectElement;
		const state = doc.getElementById("state") as HTMLSelectElement;
		const workAuth = doc.getElementById("work_auth") as HTMLSelectElement;
		const followup = doc.getElementById("followup-container") as HTMLElement;

		// Pass 1 fails #state (no options yet), fills #country -> populates #state options,
		// and fills #work_auth -> reveals #city and #linkedin_url.
		// Pass 2 retries #state (must NOT inflate totalCount) and fills #city + #linkedin_url.
		country.addEventListener("change", () => {
			if (country.value === "US") {
				state.innerHTML = `
					<option value="">Select state...</option>
					<option value="FL">Florida</option>
					<option value="MA">Massachusetts</option>
				`;
			}
		});
		workAuth.addEventListener("change", () => {
			if (workAuth.value === "yes" && !doc.getElementById("city")) {
				followup.innerHTML = `
					<label for="city">City</label>
					<input id="city" name="city" type="text" />
					<label for="linkedin_url">LinkedIn Profile</label>
					<input id="linkedin_url" name="linkedin_url" type="url" />
				`;
			}
		});

		const progressTotals: number[] = [];
		const result = await fillForm(doc, "https://example.com/apply/conditional", {
			profile: makeSampleProfile(),
			delayRangeMs: [0, 0],
			onProgress: (ev) => {
				progressTotals.push(ev.total);
			},
		});

		expect(result.cancelled).toBe(false);
		expect(state.value).toBe("FL");
		expect(country.value).toBe("US");
		expect(workAuth.value).toBe("yes");
		expect((doc.getElementById("city") as HTMLInputElement).value).toBe("Miami");
		expect((doc.getElementById("linkedin_url") as HTMLInputElement).value).toBe(
			"https://linkedin.com/in/cinthya",
		);
		expect(result.filledCount).toBe(5);
		expect(result.postScan?.fields.length).toBe(5);
		expect(result.totalCount).toBe(5);
		expect(result.filledCount).toBeLessThanOrEqual(result.totalCount);
		expect(Math.max(...progressTotals)).toBe(5);

		const fillCompleteMsg: FillCompleteMessage = {
			type: "FILL_COMPLETE",
			tabId: 1,
			frameId: 0,
			filledCount: result.filledCount,
			totalCount: result.totalCount,
			missingFields: result.missingFields,
			outcomes: result.outcomes,
			matchedDictionaryEntryIds: result.matchedDictionaryEntryIds,
			summary: result.postScan,
			truncatedFields: result.truncatedFields,
			completionStatus: result.completionStatus,
			cancelled: result.cancelled,
			hasCaptcha: result.hasCaptcha,
			hasLoginWall: false,
			blockedByGate: false,
		};
		const toast = buildFillCompleteToast(fillCompleteMsg);
		expect(toast.variant).toBe("success");
		expect(toast.message).toBe("Filled 5 of 5 fields.");
	});

	test("bounds reconciled totalCount below by auditedFilledCount when an uploaded file input unmounts into a chip", async () => {
		const win = new Window({ url: "https://example.com/apply/file-chip" });
		win.document.write(`
			<html><body>
				<form id="chip-form">
					<label for="first_name">First Name</label>
					<input id="first_name" name="first_name" type="text" />
					<div id="resume-dropzone">
						<label for="resume_file">Resume *</label>
						<input id="resume_file" name="resume" type="file" required />
					</div>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const dropzone = doc.getElementById("resume-dropzone") as HTMLElement;
		const fileInput = doc.getElementById("resume_file") as HTMLInputElement;

		// Simulate ATS unmounting <input type="file"> into an attachment chip on change
		fileInput.addEventListener("change", () => {
			if ((fileInput.files?.length ?? 0) > 0) {
				dropzone.innerHTML = `
					<div class="attachment-chip" data-filename="resume.pdf">
						<span>resume.pdf</span>
						<button type="button" aria-label="Remove resume.pdf">Remove</button>
					</div>
				`;
			}
		});

		const result = await fillForm(doc, "https://example.com/apply/file-chip", {
			profile: makeSampleProfile(),
			resumeFile: {
				fileName: "resume.pdf",
				mimeType: "application/pdf",
				base64Chunks: [Buffer.from("%PDF-1.4\n%%EOF").toString("base64")],
			},
			delayRangeMs: [0, 0],
		});

		expect(result.cancelled).toBe(false);
		expect(result.postScan?.fields.length).toBe(1);
		expect(result.filledCount).toBe(2);
		expect(result.totalCount).toBe(2);
		expect(result.filledCount).toBeLessThanOrEqual(result.totalCount);

		const toast = buildFillCompleteToast({
			type: "FILL_COMPLETE",
			tabId: 1,
			frameId: 0,
			filledCount: result.filledCount,
			totalCount: result.totalCount,
			missingFields: result.missingFields,
			outcomes: result.outcomes,
			matchedDictionaryEntryIds: result.matchedDictionaryEntryIds,
			summary: result.postScan,
			truncatedFields: result.truncatedFields,
			completionStatus: result.completionStatus,
			cancelled: result.cancelled,
			hasCaptcha: result.hasCaptcha,
			hasLoginWall: false,
			blockedByGate: false,
		});
		expect(toast.variant).toBe("success");
		expect(toast.message).toBe("Filled 2 of 2 fields.");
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
			{ debounceMs: 10 },
		);

		const h2 = doc.createElement("h2");
		h2.textContent = "Application received";
		doc.getElementById("root")?.appendChild(h2);

		await new Promise((r) => setTimeout(r, 40));
		stop();
		expect(detectedReason).toBe("heading");
	});

	test("getVisibleText performs zero cloneNode calls and skips script, style, noscript, and template subtrees", () => {
		const win = new Window({ url: "https://jobs.example.com/status" });
		win.document.write(`
			<html><body>
				<div id="content">
					<p>  Thank   you\n\tfor applying! </p>
					<script>const msg = "Application submitted in script";</script>
					<style>.hidden { content: "We have received your application"; }</style>
					<noscript>Your application was submitted</noscript>
					<template><div>Thanks for applying template</div></template>
					<span>We will be in touch.</span>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		let cloneCalls = 0;
		const origClone = win.Node.prototype.cloneNode;
		win.Node.prototype.cloneNode = function (...args: unknown[]) {
			cloneCalls++;
			return origClone.apply(this, args as [boolean?]);
		};

		const text = getVisibleText(doc.body);
		expect(cloneCalls).toBe(0);
		expect(text).toBe("Thank you for applying! We will be in touch.");

		// Verify body confirmation detection does not trigger on script/style/noscript/template noise
		const noiseWin = new Window({ url: "https://jobs.example.com/status" });
		noiseWin.document.write(`
			<html><body>
				<p>In progress</p>
				<script>const x = "Thank you for applying";</script>
				<style>.x { content: "Application received"; }</style>
				<noscript>Your application was submitted</noscript>
				<template><p>We have received your application</p></template>
			</body></html>
		`);
		const noiseDoc = noiseWin.document as unknown as Document;
		expect(detectConfirmation("https://jobs.example.com/status", noiseDoc).confirmed).toBe(false);
	});

	test("detectConfirmation treats visible non-form email/file inputs on Workday as active form and ignores hidden or disabled inputs", () => {
		const workdayUrl =
			"https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Senior-Data-Analyst_JR-20481/apply";
		const { document: workdayDoc } = loadFixture("workday.html", workdayUrl);

		// Inject confirmation-like body text (non-heading) to prove body scan is skipped when active form exists
		const bodyNote = workdayDoc.createElement("p");
		bodyNote.textContent = "Thank you for applying to Acme Games.";
		workdayDoc.body.appendChild(bodyNote);

		expect(detectConfirmation(workdayUrl, workdayDoc).confirmed).toBe(false);

		// Hide step-1 (email) and unhide step-2 (file) -> still an active form via visible file input
		workdayDoc.getElementById("step-1")?.setAttribute("hidden", "");
		workdayDoc.getElementById("step-2")?.removeAttribute("hidden");
		expect(detectConfirmation(workdayUrl, workdayDoc).confirmed).toBe(false);

		// Hide step-2 as well -> no visible enabled email/file inputs remain, so body confirmation is detected
		workdayDoc.getElementById("step-2")?.setAttribute("hidden", "");
		const afterHide = detectConfirmation(workdayUrl, workdayDoc);
		expect(afterHide.confirmed).toBe(true);
		expect(afterHide.reason).toBe("body");

		// Disabled or hidden remnants on confirmation views must not suppress body confirmation
		const remnantWin = new Window({ url: "https://jobs.example.com/apply" });
		remnantWin.document.write(`
			<html><body>
				<input type="email" disabled />
				<input type="file" style="display: none" />
				<div aria-hidden="true"><input type="email" /></div>
				<fieldset disabled><input type="email" /></fieldset>
				<div style="visibility: hidden"><input type="file" /></div>
				<p>We have received your application.</p>
			</body></html>
		`);
		const remnantSignal = detectConfirmation(
			"https://jobs.example.com/apply",
			remnantWin.document as unknown as Document,
		);
		expect(remnantSignal.confirmed).toBe(true);
		expect(remnantSignal.reason).toBe("body");
	});

	test("watchForConfirmation coalesces 100 rapid mutation batches into at most 1 debounced scan without cloneNode and clears timers on stop", async () => {
		const win = new Window({ url: "https://jobs.example.com/apply" });
		win.document.write("<html><body><div id='root'>Applying...</div></body></html>");
		const doc = win.document as unknown as Document;

		let triggerMutation: (() => void) | null = null;
		const winRecord = win as unknown as {
			MutationObserver: new (
				cb: () => void,
			) => {
				observe: () => void;
				disconnect: () => void;
			};
		};
		winRecord.MutationObserver = class {
			constructor(cb: () => void) {
				triggerMutation = cb;
			}
			observe() {}
			disconnect() {}
		};

		let cloneCalls = 0;
		const origClone = win.Node.prototype.cloneNode;
		win.Node.prototype.cloneNode = function (...args: unknown[]) {
			cloneCalls++;
			return origClone.apply(this, args as [boolean?]);
		};

		let urlChecks = 0;
		let confirmedCount = 0;
		const stop = watchForConfirmation(
			doc,
			() => {
				urlChecks++;
				return "https://jobs.example.com/apply";
			},
			() => {
				confirmedCount++;
			},
			{ debounceMs: 25 },
		);

		// Reset after initial synchronous check
		expect(urlChecks).toBe(1);
		urlChecks = 0;

		const emitBatch = triggerMutation as (() => void) | null;
		if (!emitBatch) throw new Error("Expected MutationObserver callback");

		for (let i = 0; i < 100; i++) {
			emitBatch();
		}
		// Zero synchronous scans during the 100 rapid mutation batches
		expect(urlChecks).toBe(0);
		expect(cloneCalls).toBe(0);

		await new Promise((r) => setTimeout(r, 50));
		expect(urlChecks).toBe(1);
		expect(cloneCalls).toBe(0);

		// Trigger another mutation then stop() before debounce fires -> pending timer is cleared
		const p = doc.createElement("p");
		p.textContent = "Thank you for applying!";
		doc.getElementById("root")?.appendChild(p);
		emitBatch();
		stop();

		await new Promise((r) => setTimeout(r, 50));
		expect(urlChecks).toBe(1);
		expect(confirmedCount).toBe(0);
	});

	test("watchForConfirmation pauses while isPaused is true and runs one deferred check via flushPending", async () => {
		const win = new Window({ url: "https://jobs.example.com/apply" });
		win.document.write("<html><body><div id='root'>Applying...</div></body></html>");
		const doc = win.document as unknown as Document;

		let triggerMutation: (() => void) | null = null;
		const winRecord = win as unknown as {
			MutationObserver: new (
				cb: () => void,
			) => {
				observe: () => void;
				disconnect: () => void;
			};
		};
		winRecord.MutationObserver = class {
			constructor(cb: () => void) {
				triggerMutation = cb;
			}
			observe() {}
			disconnect() {}
		};

		let paused = true;
		let urlChecks = 0;
		const signals: string[] = [];

		const stop = watchForConfirmation(
			doc,
			() => {
				urlChecks++;
				return "https://jobs.example.com/apply";
			},
			(sig) => {
				signals.push(sig.reason);
			},
			{ debounceMs: 15, isPaused: () => paused },
		);

		// Reset after initial check
		urlChecks = 0;

		const emitBatch = triggerMutation as (() => void) | null;
		if (!emitBatch) throw new Error("Expected MutationObserver callback");

		// Calling flushPending before any mutation arrived while paused should be a no-op
		paused = false;
		stop.flushPending();
		await new Promise((r) => setTimeout(r, 35));
		expect(urlChecks).toBe(0);

		// Pause again (simulating autofill), deliver mutations including confirmation text
		paused = true;
		const p = doc.createElement("p");
		p.textContent = "Thank you for applying!";
		doc.getElementById("root")?.appendChild(p);
		for (let i = 0; i < 20; i++) {
			emitBatch();
		}

		await new Promise((r) => setTimeout(r, 35));
		expect(urlChecks).toBe(0);
		expect(signals).toEqual([]);

		// Resume and flushPending -> runs one deferred check and detects confirmation
		paused = false;
		stop.flushPending();
		await new Promise((r) => setTimeout(r, 35));
		expect(urlChecks).toBe(1);
		expect(signals).toEqual(["body"]);

		stop();
	});

	test("ignores hidden headings, alerts, and subtrees while checking all visible form controls and honoring URL signals", () => {
		// Hidden confirmation headings/alerts/body nodes must not trigger confirmation
		const hiddenWin = new Window({ url: "https://jobs.example.com/apply" });
		hiddenWin.document.write(`
			<html><body>
				<h1 hidden>Thank you for applying!</h1>
				<h2 aria-hidden="true">Application submitted</h2>
				<div role="alert" style="display: none">We have received your application</div>
				<div role="status" style="visibility: hidden">Your application was submitted</div>
				<div style="display: none"><p>Thanks for applying!</p></div>
				<div aria-hidden="true"><p>Application received</p></div>
				<p>Please review your answers before submitting.</p>
			</body></html>
		`);
		const hiddenDoc = hiddenWin.document as unknown as Document;
		expect(getVisibleText(hiddenDoc.body)).toBe("Please review your answers before submitting.");
		expect(detectConfirmation("https://jobs.example.com/apply", hiddenDoc).confirmed).toBe(false);

		// Active non-email/non-file form controls (text, select, textarea, combobox) block body-only confirmation
		const activeStepWin = new Window({ url: "https://jobs.example.com/apply/step-3" });
		activeStepWin.document.write(`
			<html><body>
				<p>Thank you for applying to Acme Corp — complete the final question below.</p>
				<label for="answer">Why Acme?</label>
				<textarea id="answer" name="answer"></textarea>
			</body></html>
		`);
		const activeStepDoc = activeStepWin.document as unknown as Document;
		expect(
			detectConfirmation("https://jobs.example.com/apply/step-3", activeStepDoc).confirmed,
		).toBe(false);

		// Explicit confirmation URL still confirms even when a confirmation page renders an unrelated feedback input
		const feedbackWin = new Window({ url: "https://jobs.example.com/apply/confirmation" });
		feedbackWin.document.write(`
			<html><body>
				<p>How was your application experience?</p>
				<input type="text" name="feedback" />
			</body></html>
		`);
		const feedbackSignal = detectConfirmation(
			"https://jobs.example.com/apply/confirmation",
			feedbackWin.document as unknown as Document,
		);
		expect(feedbackSignal.confirmed).toBe(true);
		expect(feedbackSignal.reason).toBe("url");
	});

	test("detectConfirmation inspects targeted confirmation containers and bounds getComputedStyle calls on large reactive non-form pages", async () => {
		// Confirmation inside targeted containers (banner / main / h4) is detected even after large navigation headers
		const bannerWin = new Window({ url: "https://jobs.example.com/status" });
		bannerWin.document.write(`
			<html>
				<head><style>body { color: #111; }</style></head>
				<body>
					<header>
						${Array.from({ length: 180 }, (_, i) => `<div class="nav-item"><span>Menu ${i}</span></div>`).join("")}
					</header>
					<div role="banner" class="confirmation-banner">
						<p>We have received your application.</p>
					</div>
				</body>
			</html>
		`);
		const bannerDoc = bannerWin.document as unknown as Document;
		const bannerSignal = detectConfirmation("https://jobs.example.com/status", bannerDoc);
		expect(bannerSignal.confirmed).toBe(true);
		expect(bannerSignal.reason).toBe("body");

		// Large non-form page with 400+ DOM nodes: repeated mutations stay strictly bounded in getComputedStyle calls
		const largeWin = new Window({ url: "https://jobs.example.com/careers/role-123" });
		largeWin.document.write(`
			<html>
				<head><style>body { color: #111; }</style></head>
				<body>
					<div id="jd-root">
						${Array.from({ length: 400 }, (_, i) => `<div class="jd-block"><p>Role detail item ${i}</p></div>`).join("")}
					</div>
				</body>
			</html>
		`);
		const largeDoc = largeWin.document as unknown as Document;
		let styleCalls = 0;
		const origLargeStyle = largeWin.getComputedStyle.bind(largeWin);
		largeWin.getComputedStyle = ((el: Element) => {
			styleCalls += 1;
			return origLargeStyle(el as unknown as Parameters<typeof origLargeStyle>[0]);
		}) as unknown as typeof largeWin.getComputedStyle;

		const singleSignal = detectConfirmation("https://jobs.example.com/careers/role-123", largeDoc);
		expect(singleSignal.confirmed).toBe(false);
		// Bounded well below the 800+ elements in the page
		expect(styleCalls).toBeLessThanOrEqual(150);

		const perScanCalls = styleCalls;
		styleCalls = 0;

		// Repeated debounced mutations via watchForConfirmation remain bounded per evaluation
		const stop = watchForConfirmation(
			largeDoc,
			() => "https://jobs.example.com/careers/role-123",
			() => {},
			{ debounceMs: 10 },
		);
		const initialCalls = styleCalls;
		expect(initialCalls).toBeLessThanOrEqual(perScanCalls + 5);

		styleCalls = 0;
		const badge = largeDoc.createElement("span");
		badge.textContent = "Updated 1s ago";
		largeDoc.getElementById("jd-root")?.appendChild(badge);
		await new Promise((r) => setTimeout(r, 35));
		stop();

		expect(styleCalls).toBeLessThanOrEqual(150);
	});
});

describe("profile applicationDefaults & Greenhouse canonical mappings", () => {
	test("provides safe empty/null schema defaults for preferredName and applicationDefaults", () => {
		const parsed = CandidateProfileSchema.parse({});
		expect(parsed.personal.preferredName).toBe("");
		expect(parsed.personal.country).toBe("");
		expect(parsed.workAuthorization.noticePeriod).toBe("");
		expect(parsed.workAuthorization.authorizedInUS).toBeNull();
		expect(parsed.workAuthorization.requiresSponsorship).toBeNull();
		expect(parsed.workAuthorization.willingToRelocate).toBeNull();
		expect(parsed.applicationDefaults).toEqual({
			referralSource: "",
			salaryExpectation: "",
			underNonCompete: null,
			previouslyEmployed: null,
			referredBy: "",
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
		expect(resolveProfileValue("location", profile)).toBe("Miami, FL");
		expect(resolveProfileValue("referralSource", profile)).toBeNull();
		expect(resolveProfileValue("salaryExpectation", profile)).toBe("$115,000");
		expect(resolveProfileValue("underNonCompete", profile)).toBeNull();
		expect(resolveProfileValue("previouslyEmployed", profile)).toBeNull();
		expect(resolveProfileValue("referredBy", profile)).toBeNull();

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
				country: "United States",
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

describe("shared field value helpers (domDistiller)", () => {
	test("isComboboxElement detects direct role=combobox and descendants", () => {
		const win = new Window({ url: "https://example.com/apply" });
		win.document.write(`
			<html><body>
				<div id="combo-wrapper" role="combobox">
					<span id="combo-child">Remote</span>
				</div>
				<input id="combo-input" role="combobox" type="text" />
				<input id="plain-input" type="text" />
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		expect(isComboboxElement(doc.getElementById("combo-wrapper") as Element)).toBe(true);
		expect(isComboboxElement(doc.getElementById("combo-child") as Element)).toBe(true);
		expect(isComboboxElement(doc.getElementById("combo-input") as Element)).toBe(true);
		expect(isComboboxElement(doc.getElementById("plain-input") as Element)).toBe(false);
	});

	test("readComboboxValue supports select-control, value-container, placeholder filtering, and textContent fallback", () => {
		const win = new Window({ url: "https://example.com/apply" });
		win.document.write(`
			<html><body>
				<div class="custom-select-control">
					<div class="custom-single-value">United States</div>
					<input id="cb-select-control" role="combobox" type="text" />
				</div>

				<div class="rs-value-container">
					<span class="rs-singleValue">Canada</span>
					<input id="cb-value-container" role="combobox" type="text" />
				</div>

				<div class="select__control">
					<div class="select__single-value">Select...</div>
					<input id="cb-placeholder" role="combobox" type="text" value="Choose..." />
				</div>

				<div>
					<div>
						<div id="cb-div" role="combobox">Hybrid</div>
					</div>
				</div>
				<div>
					<div>
						<div id="cb-div-placeholder" role="combobox">Select...</div>
					</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		expect(readComboboxValue(doc.getElementById("cb-select-control") as Element)).toBe(
			"United States",
		);
		expect(readComboboxValue(doc.getElementById("cb-value-container") as Element)).toBe("Canada");

		// Default filters placeholders on both single-value and input value
		const placeholderInput = doc.getElementById("cb-placeholder") as Element;
		expect(readComboboxValue(placeholderInput)).toBe("");
		expect(readComboboxValue(placeholderInput, { filterInputPlaceholder: false })).toBe(
			"Choose...",
		);

		// Non-input combobox: default false (distillDom) vs fallbackToTextContent: true (READ_FIELD_VALUE)
		const divCombo = doc.getElementById("cb-div") as Element;
		expect(readComboboxValue(divCombo)).toBe("");
		expect(readComboboxValue(divCombo, { fallbackToTextContent: true })).toBe("Hybrid");

		// Non-input combobox with placeholder text is still filtered by default
		const divPlaceholder = doc.getElementById("cb-div-placeholder") as Element;
		expect(readComboboxValue(divPlaceholder, { fallbackToTextContent: true })).toBe("");
		expect(
			readComboboxValue(divPlaceholder, {
				fallbackToTextContent: true,
				filterInputPlaceholder: false,
			}),
		).toBe("Select...");
	});

	test("readRadioGroupValue escapes special selectors and resolves label[for], wrapping label, aria-label, and value fallback", () => {
		const win = new Window({ url: "https://example.com/apply" });
		win.document.write(`
			<html><body>
				<fieldset>
					<legend>Work Authorization</legend>
					<label for="auth.1:yes">Yes, authorized</label>
					<input id="auth.1:yes" type="radio" name="urls[work_auth]" value="1" checked />
					<label for="auth.1:no">No</label>
					<input id="auth.1:no" type="radio" name="urls[work_auth]" value="0" />
				</fieldset>

				<fieldset>
					<legend>Relocation</legend>
					<label><input id="reloc-yes" type="radio" name="reloc" value="y" /> Open to relocate</label>
					<label><input id="reloc-no" type="radio" name="reloc" value="n" checked /> Remote only</label>
				</fieldset>

				<fieldset>
					<legend>Aria option</legend>
					<input id="aria-r1" type="radio" name="aria_group" value="opt1" aria-label="First Choice" checked />
				</fieldset>

				<fieldset>
					<legend>Unlabeled option</legend>
					<input id="raw-r1" type="radio" name="raw_group" value="CustomValue" checked />
				</fieldset>

				<fieldset>
					<legend>Unchecked group</legend>
					<input id="none-r1" type="radio" name="none_group" value="A" />
					<input id="none-r2" type="radio" name="none_group" value="B" />
				</fieldset>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		// Querying from either the unchecked or checked radio in the group finds the checked one
		expect(readRadioGroupValue(doc.getElementById("auth.1:no") as Element, doc)).toBe(
			"Yes, authorized",
		);
		expect(readRadioGroupValue(doc.getElementById("reloc-yes") as Element, doc)).toBe(
			"Remote only",
		);
		expect(readRadioGroupValue(doc.getElementById("aria-r1") as Element, doc)).toBe("First Choice");
		expect(readRadioGroupValue(doc.getElementById("raw-r1") as Element, doc)).toBe("CustomValue");
		expect(readRadioGroupValue(doc.getElementById("none-r1") as Element, doc)).toBe("");
	});

	test("readFieldValue handles checkboxes, role=checkbox, Ashby yes/no, selects, comboboxes, radios, and text in boolean and yesNo modes", () => {
		const win = new Window({ url: "https://example.com/apply" });
		win.document.write(`
			<html><body>
				<form>
					<input id="cb-checked" type="checkbox" checked />
					<input id="cb-unchecked" type="checkbox" />

					<div id="role-cb-checked" role="checkbox" aria-checked="true"></div>
					<div id="role-cb-unchecked" role="checkbox" aria-checked="false"></div>

					<div class="ashby-application-form-input-yesno">
						<input id="ashby-text" type="checkbox" />
						<button type="button" aria-pressed="true" data-option="yes">Yes</button>
						<button type="button" aria-pressed="false" data-option="no">No</button>
					</div>

					<div class="ashby-application-form-input-yesno">
						<input id="ashby-data-yes" type="checkbox" />
						<button type="button" aria-pressed="true" data-option="yes"></button>
					</div>

					<div class="ashby-application-form-input-yesno">
						<input id="ashby-data-no" type="checkbox" />
						<button type="button" aria-pressed="true" data-option="no"></button>
					</div>

					<div class="ashby-application-form-input-yesno">
						<input id="ashby-none" type="checkbox" />
						<button type="button" aria-pressed="false" data-option="yes">Yes</button>
						<button type="button" aria-pressed="false" data-option="no">No</button>
					</div>

					<select id="sel-empty">
						<option value="" selected>Select an option</option>
						<option value="us">United States</option>
					</select>

					<select id="sel-filled">
						<option value="">Select an option</option>
						<option value="us" selected>United States</option>
					</select>

					<div id="div-combo" role="combobox">Full-time</div>
					<input id="txt-input" type="text" value="  Jane Doe  " />
					<textarea id="txt-area">  Cover note  </textarea>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		// Standard checkboxes
		const cbChecked = doc.getElementById("cb-checked") as Element;
		const cbUnchecked = doc.getElementById("cb-unchecked") as Element;
		expect(readFieldValue(cbChecked)).toBe("true");
		expect(readFieldValue(cbUnchecked)).toBe("");
		expect(readFieldValue(cbChecked, { checkboxFormat: "yesNo" })).toBe("Yes");
		expect(readFieldValue(cbUnchecked, { checkboxFormat: "yesNo" })).toBe("No");

		// role="checkbox"
		const roleChecked = doc.getElementById("role-cb-checked") as Element;
		const roleUnchecked = doc.getElementById("role-cb-unchecked") as Element;
		expect(readFieldValue(roleChecked)).toBe("true");
		expect(readFieldValue(roleUnchecked)).toBe("");
		expect(readFieldValue(roleChecked, { checkboxFormat: "yesNo" })).toBe("Yes");
		expect(readFieldValue(roleUnchecked, { checkboxFormat: "yesNo" })).toBe("No");

		// Ashby yes/no button groups
		const ashbyText = doc.getElementById("ashby-text") as Element;
		const ashbyDataYes = doc.getElementById("ashby-data-yes") as Element;
		const ashbyDataNo = doc.getElementById("ashby-data-no") as Element;
		const ashbyNone = doc.getElementById("ashby-none") as Element;
		expect(readFieldValue(ashbyText)).toBe("Yes");
		expect(readFieldValue(ashbyText, { checkboxFormat: "yesNo" })).toBe("Yes");
		expect(readFieldValue(ashbyDataYes)).toBe("yes");
		expect(readFieldValue(ashbyDataYes, { checkboxFormat: "yesNo" })).toBe("Yes");
		expect(readFieldValue(ashbyDataNo)).toBe("no");
		expect(readFieldValue(ashbyDataNo, { checkboxFormat: "yesNo" })).toBe("No");
		expect(readFieldValue(ashbyNone)).toBe("");
		expect(readFieldValue(ashbyNone, { checkboxFormat: "yesNo" })).toBe("");

		// Select with empty-value guard vs raw option text
		const selEmpty = doc.getElementById("sel-empty") as HTMLSelectElement;
		selEmpty.selectedIndex = 0;
		const selFilled = doc.getElementById("sel-filled") as HTMLSelectElement;
		selFilled.selectedIndex = 1;
		expect(readFieldValue(selEmpty)).toBe("");
		expect(readFieldValue(selEmpty, { ignoreEmptySelectValue: false })).toBe("Select an option");
		expect(readFieldValue(selFilled)).toBe("United States");

		// Non-input combobox fallback
		const divCombo = doc.getElementById("div-combo") as Element;
		expect(readFieldValue(divCombo)).toBe("");
		expect(readFieldValue(divCombo, { comboboxTextFallback: true })).toBe("Full-time");

		// Text input & textarea
		expect(readFieldValue(doc.getElementById("txt-input") as Element)).toBe("Jane Doe");
		expect(readFieldValue(doc.getElementById("txt-area") as Element)).toBe("Cover note");

		// distillDom preserves filled: false for unchecked checkboxes and filled: true for checked checkboxes
		const summary = distillDom(doc, "https://example.com/apply");
		const scannedChecked = summary.fields.find((f) => f.id === "cb-checked");
		const scannedUnchecked = summary.fields.find((f) => f.id === "cb-unchecked");
		const scannedRoleChecked = summary.fields.find((f) => f.id === "role-cb-checked");
		const scannedRoleUnchecked = summary.fields.find((f) => f.id === "role-cb-unchecked");
		expect(scannedChecked?.currentValue).toBe("true");
		expect(scannedChecked?.filled).toBe(true);
		expect(scannedUnchecked?.currentValue).toBe("");
		expect(scannedUnchecked?.filled).toBe(false);
		expect(scannedRoleChecked?.currentValue).toBe("true");
		expect(scannedRoleChecked?.filled).toBe(true);
		expect(scannedRoleUnchecked?.currentValue).toBe("");
		expect(scannedRoleUnchecked?.filled).toBe(false);
	});
});

describe("normalizeLabel", () => {
	test("replaces inline asterisks with spaces to separate tokens", () => {
		expect(normalizeLabel("Years*of*Experience")).toBe("years of experience");
		expect(normalizeLabel("First*Name")).toBe("first name");
	});

	test("strips trailing and leading asterisks cleanly", () => {
		expect(normalizeLabel("Full Name *")).toBe("full name");
		expect(normalizeLabel("Email*")).toBe("email");
		expect(normalizeLabel("*Required Field*")).toBe("required field");
	});

	test("replaces punctuation with spaces and handles punctuation-only labels", () => {
		expect(normalizeLabel("What's your salary expectation ($/yr)?")).toBe(
			"what s your salary expectation yr",
		);
		expect(normalizeLabel("LinkedIn URL (https://...)")).toBe("linkedin url https");
		expect(normalizeLabel("*** --- ??? !!!")).toBe("");
	});

	test("collapses whitespace, lowercases, and handles empty strings", () => {
		expect(normalizeLabel("  First\t\n  Name   ")).toBe("first name");
		expect(normalizeLabel("   ")).toBe("");
		expect(normalizeLabel("")).toBe("");
	});

	test("re-exports the same leaf function from the engine barrel", () => {
		expect(normalizeLabel).toBe(normalizeLabelFromLeaf);
	});
});

describe("word-boundary matching & scoped combobox lookups", () => {
	test("selects exact Male radio even when Female appears earlier and rejects substring-only radio collisions", async () => {
		const url = "https://example.com/apply";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<fieldset>
						<legend>Gender</legend>
						<label><input type="radio" name="gender" value="Female" /> Female</label>
						<label><input type="radio" name="gender" value="Male" /> Male</label>
					</fieldset>
					<fieldset>
						<legend>Will you now or in the future require sponsorship?</legend>
						<label><input type="radio" name="sponsorship" value="Non-applicable" /> Non-applicable</label>
						<label><input type="radio" name="sponsorship" value="Unknown" /> Unknown</label>
						<label><input type="radio" name="sponsorship" value="No" /> No</label>
					</fieldset>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		const profile = CandidateProfileSchema.parse({
			workAuthorization: { requiresSponsorship: false },
			eeo: { gender: "Male" },
		});

		const result = await fillForm(doc, url, { profile, delayRangeMs: [0, 0] });
		expect(result.filledCount).toBe(2);

		const checkedGender = doc.querySelector<HTMLInputElement>('input[name="gender"]:checked');
		const checkedSponsorship = doc.querySelector<HTMLInputElement>(
			'input[name="sponsorship"]:checked',
		);
		expect(checkedGender?.value).toBe("Male");
		expect(checkedSponsorship?.value).toBe("No");

		// Whole-word fallback matches "No, I do not require sponsorship" while skipping Non-applicable/Unknown
		const win2 = new Window({ url });
		win2.document.write(`
			<html><body>
				<form>
					<fieldset>
						<legend>Gender</legend>
						<label><input type="radio" name="gender" value="Female" /> Female</label>
						<label><input type="radio" name="gender" value="Other" /> Other</label>
					</fieldset>
					<fieldset>
						<legend>Will you now or in the future require sponsorship?</legend>
						<label><input type="radio" name="sponsorship" value="na" /> Non-applicable</label>
						<label><input type="radio" name="sponsorship" value="unk" /> Unknown</label>
						<label><input type="radio" name="sponsorship" value="no_spon" /> No, I do not require sponsorship</label>
					</fieldset>
				</form>
			</body></html>
		`);
		const doc2 = win2.document as unknown as Document;

		const result2 = await fillForm(doc2, url, { profile, delayRangeMs: [0, 0] });
		expect(doc2.querySelector<HTMLInputElement>('input[name="gender"]:checked')).toBeNull();
		expect(doc2.querySelector<HTMLInputElement>('input[name="sponsorship"]:checked')?.value).toBe(
			"no_spon",
		);
		expect(result2.outcomes.find((o) => o.label === "Gender")?.status).toBe("needs_manual");
	});

	test("native select enforces word-boundary fallback and rejects substring collisions", async () => {
		const url = "https://example.com/apply";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<label for="gender_sel">Gender</label>
					<select id="gender_sel" name="gender">
						<option value="">Select...</option>
						<option value="female">Female</option>
						<option value="other">Other</option>
					</select>

					<label for="spon_sel">Will you now or in the future require sponsorship?</label>
					<select id="spon_sel" name="sponsorship">
						<option value="">Select...</option>
						<option value="na">Non-applicable</option>
						<option value="unk">Unknown</option>
						<option value="no_spon">No, I do not require sponsorship</option>
					</select>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		const profile = CandidateProfileSchema.parse({
			workAuthorization: { requiresSponsorship: false },
			eeo: { gender: "Male" },
		});

		const result = await fillForm(doc, url, { profile, delayRangeMs: [0, 0] });
		expect((doc.getElementById("gender_sel") as HTMLSelectElement).value).toBe("");
		expect((doc.getElementById("spon_sel") as HTMLSelectElement).value).toBe("no_spon");
		expect(result.outcomes.find((o) => o.label === "Gender")?.status).toBe("needs_manual");
	});

	test("combobox rejects unanchored substring collisions and matches whole-word labels", async () => {
		const win = new Window({ url: "https://example.com/apply" });
		win.document.write(`
			<html><body>
				<div class="select__container">
					<input id="gender-combo" role="combobox" aria-controls="gender-list" />
					<div id="gender-list" role="listbox">
						<div role="option">Female</div>
						<div role="option">Decline to self-identify</div>
					</div>
				</div>
				<div class="select__container">
					<input id="spon-combo" role="combobox" aria-controls="spon-list" />
					<div id="spon-list" role="listbox">
						<div role="option">Non-applicable</div>
						<div role="option">Unknown</div>
						<div role="option">No, I do not require sponsorship</div>
					</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		for (const opt of Array.from(doc.querySelectorAll<HTMLElement>('[role="option"]'))) {
			opt.addEventListener("click", () => {
				const combo = opt.closest(".select__container")?.querySelector<HTMLInputElement>("input");
				if (combo) combo.value = opt.textContent?.trim() ?? "";
				opt.closest('[role="listbox"]')?.remove();
			});
		}

		const genderRes = await fillCombobox(
			doc.getElementById("gender-combo") as HTMLElement,
			"Male",
			{
				timeoutMs: 100,
			},
		);
		expect(genderRes.status).toBe("needs_manual");

		const sponRes = await fillCombobox(doc.getElementById("spon-combo") as HTMLElement, "No", {
			timeoutMs: 100,
		});
		expect(sponRes.status).toBe("filled");
		expect(sponRes.matchedText).toBe("No, I do not require sponsorship");
		expect(sponRes.confidence).toBe(0.9);
	});

	test("location preferFirstMatch refuses zero-score options and preserves location token expansion", async () => {
		const win = new Window({ url: "https://example.com/apply" });
		win.document.write(`
			<html><body>
				<form>
					<div class="select__container">
						<label for="loc-unmatched">Location</label>
						<input id="loc-unmatched" role="combobox" aria-controls="loc-unmatched-list" />
						<div id="loc-unmatched-list" role="listbox">
							<div role="option">Austin, Texas</div>
							<div role="option">Seattle, Washington</div>
						</div>
					</div>
					<div class="select__container">
						<label for="loc-zero-first">Location Zero First</label>
						<input id="loc-zero-first" role="combobox" aria-controls="loc-zero-first-list" />
						<div id="loc-zero-first-list" role="listbox">
							<div role="option">Austin, Texas</div>
							<div role="option">Miami, Florida, United States</div>
						</div>
					</div>
					<div class="select__container">
						<label for="loc-expanded">Location Expanded</label>
						<input id="loc-expanded" role="combobox" aria-controls="loc-expanded-list" />
						<div id="loc-expanded-list" role="listbox">
							<div role="option">Miami, Florida, United States</div>
						</div>
					</div>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		for (const opt of Array.from(doc.querySelectorAll<HTMLElement>('[role="option"]'))) {
			opt.addEventListener("click", () => {
				const combo = opt.closest(".select__container")?.querySelector<HTMLInputElement>("input");
				if (combo) combo.value = opt.textContent?.trim() ?? "";
				opt.setAttribute("aria-selected", "true");
			});
		}

		const unmatchedRes = await fillCombobox(
			doc.getElementById("loc-unmatched") as HTMLElement,
			"Miami, FL, United States",
			{ timeoutMs: 100, preferFirstMatch: true },
		);
		expect(unmatchedRes.status).toBe("needs_manual");
		expect(unmatchedRes.confidence).toBe(0);

		// When option[0] has score 0 even though option[1] has a sub-threshold positive score, preferFirstMatch must not pick option[0]
		const zeroFirstRes = await fillCombobox(
			doc.getElementById("loc-zero-first") as HTMLElement,
			"Miami, FL",
			{ timeoutMs: 100, preferFirstMatch: true },
		);
		expect(zeroFirstRes.status).toBe("needs_manual");

		// Location token expansion ("FL" -> "Florida") still matches cleanly without preferFirstMatch
		const expandedRes = await fillCombobox(
			doc.getElementById("loc-expanded") as HTMLElement,
			"Miami, FL, United States",
			{ timeoutMs: 100, preferFirstMatch: false },
		);
		expect(expandedRes.status).toBe("filled");
		expect(expandedRes.matchedText).toBe("Miami, Florida, United States");

		// Positive-scoring first option is still accepted under preferFirstMatch
		const positiveFirstRes = await fillCombobox(
			doc.getElementById("loc-expanded") as HTMLElement,
			"Miami, FL",
			{ timeoutMs: 100, preferFirstMatch: true },
		);
		expect(positiveFirstRes.status).toBe("filled");
		expect(positiveFirstRes.matchedText).toBe("Miami, Florida, United States");
	});

	test("isolates comboboxes from pre-existing options while supporting multi-ID aria-controls, aria-labelledby, and body portals", async () => {
		const win = new Window({ url: "https://example.com/apply" });
		win.document.write(`
			<html><body>
				<div id="other-combo-wrap">
					<input id="other-combo" role="combobox" aria-controls="other-list" />
					<div id="other-list" role="listbox">
						<div role="option">United States</div>
					</div>
				</div>

				<div id="empty-combo-wrap">
					<input id="empty-combo" role="combobox" aria-controls="empty-list" />
					<div id="empty-list" role="listbox"></div>
				</div>

				<div id="multi-id-wrap">
					<input id="multi-id-combo" role="combobox" aria-controls="multi-status multi-list" />
					<div id="multi-status" role="status">1 result</div>
					<div id="multi-list" role="listbox">
						<div role="option">Canada</div>
					</div>
				</div>

				<div id="labelled-wrap">
					<label id="country-lbl" for="labelled-combo">Country</label>
					<input id="labelled-combo" role="combobox" />
				</div>
				<div role="listbox" aria-labelledby="country-lbl">
					<div role="option">United Kingdom</div>
				</div>

				<div id="portal-wrap">
					<input id="portal-combo" role="combobox" />
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const bindListboxCommit = (listboxId: string, comboId: string) => {
			const list = doc.getElementById(listboxId);
			const combo = doc.getElementById(comboId) as HTMLInputElement | null;
			for (const opt of Array.from(list?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])) {
				opt.addEventListener("click", () => {
					if (combo) combo.value = opt.textContent?.trim() ?? "";
					opt.setAttribute("aria-selected", "true");
				});
			}
		};
		bindListboxCommit("multi-list", "multi-id-combo");
		for (const opt of Array.from(
			doc.querySelectorAll<HTMLElement>('[aria-labelledby="country-lbl"] [role="option"]'),
		)) {
			opt.addEventListener("click", () => {
				const combo = doc.getElementById("labelled-combo") as HTMLInputElement | null;
				if (combo) combo.value = opt.textContent?.trim() ?? "";
				opt.setAttribute("aria-selected", "true");
			});
		}

		// 1. Empty combobox must NOT leak "United States" from other-list
		const isolatedRes = await fillCombobox(
			doc.getElementById("empty-combo") as HTMLElement,
			"United States",
			{ timeoutMs: 40 },
		);
		expect(isolatedRes.status).toBe("needs_manual");

		// 2. Multi-ID aria-controls resolves options from the second referenced ID
		const multiRes = await fillCombobox(
			doc.getElementById("multi-id-combo") as HTMLElement,
			"Canada",
			{ timeoutMs: 100 },
		);
		expect(multiRes.status).toBe("filled");
		expect(multiRes.matchedText).toBe("Canada");

		// 3. Matching aria-labelledby listbox resolves options
		const labelledRes = await fillCombobox(
			doc.getElementById("labelled-combo") as HTMLElement,
			"United Kingdom",
			{ timeoutMs: 100 },
		);
		expect(labelledRes.status).toBe("filled");
		expect(labelledRes.matchedText).toBe("United Kingdom");

		// 4. Newly mounted portal at document.body resolves on click while ignoring pre-existing options
		const portalInput = doc.getElementById("portal-combo") as HTMLElement;
		let portalClicked = "";
		portalInput.addEventListener("click", () => {
			const portal = doc.createElement("div");
			portal.setAttribute("role", "listbox");
			const opt = doc.createElement("div");
			opt.setAttribute("role", "option");
			opt.textContent = "Germany";
			opt.addEventListener("click", () => {
				portalClicked = "Germany";
				(portalInput as HTMLInputElement).value = "Germany";
				portal.remove();
			});
			portal.appendChild(opt);
			doc.body.appendChild(portal);
		});

		const portalRes = await fillCombobox(portalInput, "Germany", { timeoutMs: 100 });
		expect(portalRes.status).toBe("filled");
		expect(portalRes.matchedText).toBe("Germany");
		expect(portalClicked).toBe("Germany");
	});
});
describe("DOM distillation & heuristic regressions (ARIA radiogroups, file visibility, Ashby & date mapping)", () => {
	test("distills ARIA [role='radiogroup'] options and aria-checked state without duplicating native radio groups", () => {
		const win = new Window({ url: "https://example.com/apply" });
		win.document.write(`
			<html><body>
				<form>
					<div id="aria-relocate" role="radiogroup" aria-label="Willing to relocate?" aria-required="true">
						<div role="radio" aria-checked="true">Yes</div>
						<div role="radio" aria-checked="false">No</div>
					</div>
					<div id="native-wrapper" role="radiogroup" aria-label="Require sponsorship?">
						<label><input type="radio" name="sponsorship" value="Yes" /> Yes</label>
						<label><input type="radio" name="sponsorship" value="No" checked /> No</label>
					</div>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const summary = distillDom(doc, "https://example.com/apply");

		const radioFields = summary.fields.filter((f) => f.kind === "radio");
		expect(radioFields.length).toBe(2);

		const ariaField = radioFields.find((f) => f.id === "aria-relocate");
		expect(ariaField).toBeDefined();
		expect(ariaField?.label).toBe("Willing to relocate?");
		expect(ariaField?.options).toEqual(["Yes", "No"]);
		expect(ariaField?.currentValue).toBe("Yes");
		expect(ariaField?.filled).toBe(true);
		expect(ariaField?.required).toBe(true);
		expect(readFieldValue(doc.getElementById("aria-relocate") as Element)).toBe("Yes");

		const nativeField = radioFields.find((f) => f.name === "sponsorship");
		expect(nativeField).toBeDefined();
		expect(nativeField?.label).toBe("Require sponsorship?");
		expect(nativeField?.options).toEqual(["Yes", "No"]);
		expect(nativeField?.currentValue).toBe("No");
		expect(nativeField?.filled).toBe(true);
	});

	test("resolves true question labels for native radios across .field, ARIA radiogroup, label[for], fieldset, and ShadowRoot layouts", () => {
		const win = new Window({ url: "https://example.com/apply" });
		win.document.write(`
			<html><body>
				<form>
					<div class="field">
						<span class="question-title">Are you authorized to work in the US? *</span>
						<label><input type="radio" name="work_auth" value="Yes" /> Yes</label>
						<label><input type="radio" name="work_auth" value="No" /> No</label>
					</div>

					<div class="field">
						<div role="radiogroup" aria-label="Will you require visa sponsorship?">
							<label><input type="radio" name="aria_label_sponsorship" value="Yes" /> Yes</label>
							<label><input type="radio" name="aria_label_sponsorship" value="No" /> No</label>
						</div>
					</div>

					<div class="field">
						<p id="relocate-heading">Are you willing to relocate?</p>
						<div role="radiogroup" aria-labelledby="relocate-heading">
							<label><input type="radio" name="aria_labelledby_relocate" value="Yes" /> Yes</label>
							<label><input type="radio" name="aria_labelledby_relocate" value="No" /> No</label>
						</div>
					</div>

					<div class="field">
						<input id="for-opt-yes" type="radio" name="for_label_gender" value="Yes" />
						<label for="for-opt-yes"><span class="option-label">Yes</span></label>
						<input id="for-opt-no" type="radio" name="for_label_gender" value="No" />
						<label for="for-opt-no"><span class="option-label">No</span></label>
						<div class="question-title">Self-identify gender?</div>
					</div>

					<fieldset>
						<legend>Have you worked here before?</legend>
						<label><input type="radio" name="prev_emp" value="Yes" /> Yes</label>
						<label><input type="radio" name="prev_emp" value="No" /> No</label>
					</fieldset>

					<div class="field">
						<label><input type="radio" name="fallback_group_name" value="Yes" /> Yes</label>
						<label><input type="radio" name="fallback_group_name" value="No" /> No</label>
					</div>

					<div id="shadow-radio-host"></div>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		const shadowHost = doc.getElementById("shadow-radio-host") as HTMLElement;
		const shadow = shadowHost.attachShadow({ mode: "open" });
		shadow.innerHTML = `
			<div class="field">
				<input id="shadow-opt-yes" type="radio" name="shadow_work_auth" value="Yes" />
				<label for="shadow-opt-yes">Yes</label>
				<input id="shadow-opt-no" type="radio" name="shadow_work_auth" value="No" />
				<label for="shadow-opt-no">No</label>
				<span class="question-title">Authorized to work remotely?</span>
			</div>
		`;

		const summary = distillDom(doc, "https://example.com/apply");
		const byName = new Map(
			summary.fields.filter((f) => f.kind === "radio").map((f) => [f.name, f]),
		);

		const workAuth = byName.get("work_auth");
		expect(workAuth?.label).toBe("Are you authorized to work in the US? *");
		expect(workAuth?.normalizedLabel).toBe("are you authorized to work in the us");
		expect(workAuth?.required).toBe(true);
		expect(workAuth?.options).toEqual(["Yes", "No"]);

		const ariaLabelSponsorship = byName.get("aria_label_sponsorship");
		expect(ariaLabelSponsorship?.label).toBe("Will you require visa sponsorship?");
		expect(ariaLabelSponsorship?.options).toEqual(["Yes", "No"]);

		const ariaLabelledByRelocate = byName.get("aria_labelledby_relocate");
		expect(ariaLabelledByRelocate?.label).toBe("Are you willing to relocate?");
		expect(ariaLabelledByRelocate?.options).toEqual(["Yes", "No"]);

		const forLabelGender = byName.get("for_label_gender");
		expect(forLabelGender?.label).toBe("Self-identify gender?");
		expect(forLabelGender?.isEeo).toBe(true);
		expect(forLabelGender?.options).toEqual(["Yes", "No"]);

		const prevEmp = byName.get("prev_emp");
		expect(prevEmp?.label).toBe("Have you worked here before?");
		expect(prevEmp?.options).toEqual(["Yes", "No"]);

		const fallbackGroup = byName.get("fallback_group_name");
		expect(fallbackGroup?.label).toBe("fallback_group_name");
		expect(fallbackGroup?.options).toEqual(["Yes", "No"]);

		const shadowGroup = byName.get("shadow_work_auth");
		expect(shadowGroup?.label).toBe("Authorized to work remotely?");
		expect(shadowGroup?.options).toEqual(["Yes", "No"]);
	});

	test("resolves per-question labels in multi-question fieldsets, per-option .radio-field wrappers, and host-labeled open ShadowRoots", () => {
		const win = new Window({ url: "https://example.com/apply" });
		win.document.write(`
			<html><body>
				<form>
					<fieldset>
						<legend>Work Authorization</legend>
						<div role="radiogroup" aria-label="Are you authorized to work in the US?">
							<label><input type="radio" name="q_auth" value="Yes" /> Yes</label>
							<label><input type="radio" name="q_auth" value="No" /> No</label>
						</div>
						<div role="radiogroup" aria-label="Will you require visa sponsorship?">
							<label><input type="radio" name="q_sponsor" value="Yes" /> Yes</label>
							<label><input type="radio" name="q_sponsor" value="No" /> No</label>
						</div>
					</fieldset>

					<fieldset>
						<legend>Screening Questions</legend>
						<div class="field">
							<span class="question-title">Are you willing to commute?</span>
							<label><input type="radio" name="q_commute" value="Yes" /> Yes</label>
							<label><input type="radio" name="q_commute" value="No" /> No</label>
						</div>
						<div class="field">
							<label><input type="radio" name="q_unlabeled_in_section" value="Yes" /> Yes</label>
							<label><input type="radio" name="q_unlabeled_in_section" value="No" /> No</label>
						</div>
					</fieldset>

					<div class="application-question">
						<div class="question-title">Are you legally authorized to work in the United States?</div>
						<div class="radio-field">
							<input id="q42_yes" type="radio" name="question_42" value="Yes" />
							<label for="q42_yes">Yes</label>
						</div>
						<div class="radio-field">
							<input id="q42_no" type="radio" name="question_42" value="No" />
							<label for="q42_no">No</label>
						</div>
					</div>

					<div class="application-question">
						<div class="question-title">Do you have active security clearance?</div>
						<div class="radio-field-group">
							<div class="radio-field">
								<input id="q43_yes" type="radio" name="question_43" value="Yes" />
								<label for="q43_yes">Yes</label>
							</div>
							<div class="radio-field">
								<input id="q43_no" type="radio" name="question_43" value="No" />
								<label for="q43_no">No</label>
							</div>
						</div>
					</div>

					<fieldset>
						<legend>Have you worked here before?</legend>
						<div class="radio-field">
							<label><input type="radio" name="single_fieldset_wrapped" value="Yes" /> Yes</label>
						</div>
						<div class="radio-field">
							<label><input type="radio" name="single_fieldset_wrapped" value="No" /> No</label>
						</div>
					</fieldset>

					<spl-radio-group id="sr-host-attr" label="Will you require visa sponsorship?"></spl-radio-group>

					<div class="application-question">
						<span class="question-title">Are you open to travel up to 25%?</span>
						<spl-radio-group id="sr-host-outer"></spl-radio-group>
					</div>

					<div id="sr-host-unlabeled"></div>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		const srHostAttr = doc.getElementById("sr-host-attr") as HTMLElement;
		const srShadowAttr = srHostAttr.attachShadow({ mode: "open" });
		srShadowAttr.innerHTML = `
			<div class="radio-field">
				<input id="q99_yes" type="radio" name="question_99" value="Yes" />
				<label for="q99_yes">Yes</label>
			</div>
			<div class="radio-field">
				<input id="q99_no" type="radio" name="question_99" value="No" />
				<label for="q99_no">No</label>
			</div>
		`;

		const srHostOuter = doc.getElementById("sr-host-outer") as HTMLElement;
		const srShadowOuter = srHostOuter.attachShadow({ mode: "open" });
		srShadowOuter.innerHTML = `
			<label><input type="radio" name="question_100" value="Yes" /> Yes</label>
			<label><input type="radio" name="question_100" value="No" /> No</label>
		`;

		const srHostUnlabeled = doc.getElementById("sr-host-unlabeled") as HTMLElement;
		const srShadowUnlabeled = srHostUnlabeled.attachShadow({ mode: "open" });
		srShadowUnlabeled.innerHTML = `
			<div class="radio-field">
				<label><input type="radio" name="question_101" value="Yes" /> Yes</label>
			</div>
			<div class="radio-field">
				<label><input type="radio" name="question_101" value="No" /> No</label>
			</div>
		`;

		const summary = distillDom(doc, "https://example.com/apply");
		const byName = new Map(
			summary.fields.filter((f) => f.kind === "radio").map((f) => [f.name, f]),
		);

		const qAuth = byName.get("q_auth");
		expect(qAuth?.label).toBe("Are you authorized to work in the US?");
		expect(qAuth && genericAdapter.resolveCanonicalKey(qAuth)).toBe("authorizedInUS");

		const qSponsor = byName.get("q_sponsor");
		expect(qSponsor?.label).toBe("Will you require visa sponsorship?");
		expect(qSponsor && genericAdapter.resolveCanonicalKey(qSponsor)).toBe("requiresSponsorship");

		const qCommute = byName.get("q_commute");
		expect(qCommute?.label).toBe("Are you willing to commute?");

		const qUnlabeledInSection = byName.get("q_unlabeled_in_section");
		expect(qUnlabeledInSection?.label).toBe("q_unlabeled_in_section");

		const q42 = byName.get("question_42");
		expect(q42?.label).toBe("Are you legally authorized to work in the United States?");
		expect(q42?.options).toEqual(["Yes", "No"]);

		const q43 = byName.get("question_43");
		expect(q43?.label).toBe("Do you have active security clearance?");
		expect(q43?.options).toEqual(["Yes", "No"]);

		const singleFieldsetWrapped = byName.get("single_fieldset_wrapped");
		expect(singleFieldsetWrapped?.label).toBe("Have you worked here before?");

		const q99 = byName.get("question_99");
		expect(q99?.label).toBe("Will you require visa sponsorship?");
		expect(q99?.options).toEqual(["Yes", "No"]);
		expect(q99 && genericAdapter.resolveCanonicalKey(q99)).toBe("requiresSponsorship");

		const q100 = byName.get("question_100");
		expect(q100?.label).toBe("Are you open to travel up to 25%?");

		const q101 = byName.get("question_101");
		expect(q101?.label).toBe("question_101");
	});

	test("uses resolveInputLabelText for native radio options so field.options matches field.currentValue without leaking wrapper legends, labels, or names", () => {
		const win = new Window({ url: "https://example.com/apply" });
		win.document.write(`
			<html><body>
				<form>
					<fieldset>
						<legend>Preferred work arrangement</legend>
						<input type="radio" name="work_mode" value="Remote" checked />
						<input type="radio" name="work_mode" value="Hybrid" />
						<input type="radio" name="work_mode" value="Onsite" />
					</fieldset>

					<div class="field">
						<label class="field-label">Will you require sponsorship?</label>
						<input id="mix-yes" type="radio" name="mixed_sponsorship" value="y" />
						<label for="mix-yes">Yes, I require sponsorship</label>
						<input type="radio" name="mixed_sponsorship" value="No" checked />
						<input type="radio" name="mixed_sponsorship" value="unsure" aria-label="Not sure yet" />
					</div>

					<input id="raw-opt-1" type="radio" name="unwrapped_choice" value="OptionA" />
					<input id="raw-opt-2" type="radio" name="unwrapped_choice" value="OptionB" checked />

					<fieldset>
						<legend>Optional preference</legend>
						<input type="radio" name="empty_val_group" value="" />
						<input type="radio" name="empty_val_group" value="   " />
						<input type="radio" name="empty_val_group" value="ValidChoice" checked />
					</fieldset>

					<div id="shadow-unlabeled-host"></div>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		const shadowHost = doc.getElementById("shadow-unlabeled-host") as HTMLElement;
		const shadow = shadowHost.attachShadow({ mode: "open" });
		shadow.innerHTML = `
			<fieldset>
				<legend>Shadow availability</legend>
				<input id="sh-now" type="radio" name="shadow_avail" value="now" />
				<label for="sh-now">Immediately</label>
				<input type="radio" name="shadow_avail" value="TwoWeeks" checked />
			</fieldset>
		`;

		const summary = distillDom(doc, "https://example.com/apply");
		const byName = new Map(
			summary.fields.filter((f) => f.kind === "radio").map((f) => [f.name, f]),
		);

		const workMode = byName.get("work_mode");
		expect(workMode?.label).toBe("Preferred work arrangement");
		expect(workMode?.options).toEqual(["Remote", "Hybrid", "Onsite"]);
		expect(workMode?.currentValue).toBe("Remote");
		expect(workMode?.options).toContain(workMode?.currentValue ?? "");

		const mixedSponsorship = byName.get("mixed_sponsorship");
		expect(mixedSponsorship?.label).toBe("Will you require sponsorship?");
		expect(mixedSponsorship?.options).toEqual(["Yes, I require sponsorship", "No", "Not sure yet"]);
		expect(mixedSponsorship?.currentValue).toBe("No");
		expect(mixedSponsorship?.options).toContain(mixedSponsorship?.currentValue ?? "");

		const unwrapped = byName.get("unwrapped_choice");
		expect(unwrapped?.label).toBe("unwrapped_choice");
		expect(unwrapped?.options).toEqual(["OptionA", "OptionB"]);
		expect(unwrapped?.currentValue).toBe("OptionB");
		expect(unwrapped?.options).toContain(unwrapped?.currentValue ?? "");

		const emptyValGroup = byName.get("empty_val_group");
		expect(emptyValGroup?.label).toBe("Optional preference");
		expect(emptyValGroup?.options).toEqual(["ValidChoice"]);
		expect(emptyValGroup?.currentValue).toBe("ValidChoice");

		const shadowAvail = byName.get("shadow_avail");
		expect(shadowAvail?.label).toBe("Shadow availability");
		expect(shadowAvail?.options).toEqual(["Immediately", "TwoWeeks"]);
		expect(shadowAvail?.currentValue).toBe("TwoWeeks");
		expect(shadowAvail?.options).toContain(shadowAvail?.currentValue ?? "");
	});

	test("enforces ancestor visibility for file inputs while preserving Greenhouse self-hidden file inputs", () => {
		const ghUrl = "https://boards.greenhouse.io/acmegames/jobs/1234567";
		const { document: ghDoc } = loadFixture("greenhouse.html", ghUrl);
		const ghSummary = distillDom(ghDoc, ghUrl);
		expect(ghSummary.fields.some((f) => f.id === "resume" && f.kind === "file")).toBe(true);

		const win = new Window({ url: "https://example.com/apply" });
		win.document.write(`
			<html><body>
				<div hidden>
					<input id="hidden-attr-file" type="file" />
				</div>
				<div style="display:none">
					<input id="display-none-ancestor-file" type="file" />
				</div>
				<div aria-hidden="true">
					<input id="aria-hidden-ancestor-file" type="file" />
				</div>
				<div>
					<input id="disabled-file" type="file" disabled />
					<input id="self-hidden-file" type="file" style="display:none" />
				</div>
			</body></html>
		`);
		const summary = distillDom(win.document as unknown as Document, "https://example.com/apply");
		expect(summary.fields.map((f) => f.id)).toEqual(["self-hidden-file"]);
	});

	test("maps Ashby 'Work Preference' combobox to remotePreference", () => {
		const url = "https://jobs.ashbyhq.com/novalabs/uuid-999/application";
		const { document } = loadFixture("ashby.html", url);
		const summary = distillDom(document, url);

		const workPref = summary.fields.find((f) => f.id === "ashby-remote-combo");
		if (!workPref) throw new Error("Expected workPref");
		expect(workPref.normalizedLabel).toBe("work preference");
		expect(ashbyAdapter.resolveCanonicalKey(workPref)).toBe("remotePreference");
		expect(genericAdapter.resolveCanonicalKey(workPref)).toBe("remotePreference");
	});

	test("does not map bare 'Start Date' on <input type='date'> to noticePeriod", () => {
		expect(
			genericAdapter.resolveCanonicalKey({
				id: "start_date",
				name: "start_date",
				label: "Start Date",
				normalizedLabel: "start date",
				ariaLabel: "",
				placeholder: "",
				kind: "date",
			}),
		).toBeNull();

		expect(
			genericAdapter.resolveCanonicalKey({
				id: "earliest_start",
				name: "earliest_start",
				label: "Earliest Start Date",
				normalizedLabel: "earliest start date",
				ariaLabel: "",
				placeholder: "",
				kind: "text",
			}),
		).toBe("noticePeriod");
	});
});

describe("dictionaryMatcher entity mismatch guard & Ashby checkbox compatibility", () => {
	function makeDetectedField(
		overrides: Partial<Parameters<typeof matchDictionaryEntryWithIndex>[0]>,
	): Parameters<typeof matchDictionaryEntryWithIndex>[0] {
		return {
			fieldId: "f-test",
			frameId: 0,
			name: "q",
			id: "q",
			automationId: "",
			label: "",
			normalizedLabel: "",
			placeholder: "",
			ariaLabel: "",
			kind: "text",
			required: false,
			maxLength: null,
			options: [],
			currentValue: "",
			selector: "#q",
			isEeo: false,
			isOpenEnded: false,
			filled: false,
			fillSource: "none",
			...overrides,
		};
	}

	test("rejects Tier 3 cross-skill and cross-country dictionary matches", () => {
		const entries: DictionaryEntry[] = [
			{
				id: "d-python",
				normalizedLabel: "years of python experience",
				keywords: ["years", "python", "experience"],
				answerValue: "6",
				fieldType: "number",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 2,
			},
			{
				id: "d-us-auth",
				normalizedLabel: "are you authorized to work in the us",
				keywords: ["authorized", "work", "us"],
				answerValue: "Yes",
				fieldType: "select",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 4,
			},
			{
				id: "d-us-long-auth",
				normalizedLabel: "are you authorized to work in the united states",
				keywords: ["authorized", "work", "united", "states"],
				answerValue: "Yes",
				fieldType: "select",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 3,
			},
		];

		// Cross-skill: Python vs Java must not match
		const javaField = makeDetectedField({
			label: "Years of Java experience",
			normalizedLabel: "years of java experience",
			kind: "number",
		});
		expect(matchDictionaryEntries(javaField, entries)).toBeNull();

		// Cross-country: US vs UK must not match
		const ukShortField = makeDetectedField({
			label: "Are you authorized to work in the UK?",
			normalizedLabel: "are you authorized to work in the uk",
			kind: "select",
		});
		expect(matchDictionaryEntries(ukShortField, entries)).toBeNull();

		const ukLongField = makeDetectedField({
			label: "Are you authorized to work in the United Kingdom?",
			normalizedLabel: "are you authorized to work in the united kingdom",
			kind: "select",
		});
		expect(matchDictionaryEntries(ukLongField, entries)).toBeNull();

		// Same-entity exact match still works
		const pythonField = makeDetectedField({
			label: "Years of Python experience",
			normalizedLabel: "years of python experience",
			kind: "number",
		});
		const pythonMatch = matchDictionaryEntries(pythonField, entries);
		expect(pythonMatch?.tier).toBe("exact");
		expect(pythonMatch?.entry.answerValue).toBe("6");
	});

	test("symmetrically rejects Tier 3 specific-to-generic and generic-to-specific entity mismatches", () => {
		const specificEntries: DictionaryEntry[] = [
			{
				id: "spec-acme",
				normalizedLabel: "have you ever worked at acme corp",
				keywords: ["ever", "worked", "acme", "corp"],
				answerValue: "Yes",
				fieldType: "select",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "spec-python",
				normalizedLabel: "years of python experience",
				keywords: ["years", "python", "experience"],
				answerValue: "6",
				fieldType: "number",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 2,
			},
			{
				id: "spec-us-long",
				normalizedLabel: "are you authorized to work in the united states",
				keywords: ["authorized", "work", "united", "states"],
				answerValue: "Yes",
				fieldType: "select",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 3,
			},
			{
				id: "spec-us-short",
				normalizedLabel: "are you authorized to work in the us",
				keywords: ["authorized", "work", "us"],
				answerValue: "Yes",
				fieldType: "select",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 3,
			},
			{
				id: "spec-austin",
				normalizedLabel: "are you willing to relocate to austin",
				keywords: ["willing", "relocate", "austin"],
				answerValue: "No",
				fieldType: "select",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
		];

		// Specific entry -> generic field must be rejected
		expect(
			matchDictionaryEntries(
				makeDetectedField({
					label: "Have you ever worked here?",
					normalizedLabel: "have you ever worked here",
					kind: "select",
				}),
				specificEntries,
			),
		).toBeNull();
		expect(
			matchDictionaryEntries(
				makeDetectedField({
					label: "Years of experience",
					normalizedLabel: "years of experience",
					kind: "number",
				}),
				specificEntries,
			),
		).toBeNull();
		expect(
			matchDictionaryEntries(
				makeDetectedField({
					label: "Total years of experience",
					normalizedLabel: "total years of experience",
					kind: "number",
				}),
				specificEntries,
			),
		).toBeNull();
		expect(
			matchDictionaryEntries(
				makeDetectedField({
					label: "Are you authorized to work here?",
					normalizedLabel: "are you authorized to work here",
					kind: "select",
				}),
				specificEntries,
			),
		).toBeNull();
		expect(
			matchDictionaryEntries(
				makeDetectedField({
					label: "Are you willing to relocate?",
					normalizedLabel: "are you willing to relocate",
					kind: "select",
				}),
				specificEntries,
			),
		).toBeNull();

		const genericEntries: DictionaryEntry[] = [
			{
				id: "gen-worked-here",
				normalizedLabel: "have you ever worked here",
				keywords: ["ever", "worked", "here"],
				answerValue: "No",
				fieldType: "select",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "gen-exp",
				normalizedLabel: "years of experience",
				keywords: ["years", "experience"],
				answerValue: "10",
				fieldType: "number",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "gen-total-exp",
				normalizedLabel: "total years of experience",
				keywords: ["total", "years", "experience"],
				answerValue: "10",
				fieldType: "number",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "gen-auth-here",
				normalizedLabel: "are you authorized to work here",
				keywords: ["authorized", "work", "here"],
				answerValue: "Yes",
				fieldType: "select",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "gen-relocate",
				normalizedLabel: "are you willing to relocate",
				keywords: ["willing", "relocate"],
				answerValue: "Yes",
				fieldType: "select",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
		];

		// Generic entry -> specific field must also be rejected (including entries with "here")
		expect(
			matchDictionaryEntries(
				makeDetectedField({
					label: "Have you ever worked at Acme Corp?",
					normalizedLabel: "have you ever worked at acme corp",
					kind: "select",
				}),
				genericEntries,
			),
		).toBeNull();
		expect(
			matchDictionaryEntries(
				makeDetectedField({
					label: "Years of Python experience",
					normalizedLabel: "years of python experience",
					kind: "number",
				}),
				genericEntries,
			),
		).toBeNull();
		expect(
			matchDictionaryEntries(
				makeDetectedField({
					label: "Are you authorized to work in the United States?",
					normalizedLabel: "are you authorized to work in the united states",
					kind: "select",
				}),
				genericEntries,
			),
		).toBeNull();
		expect(
			matchDictionaryEntries(
				makeDetectedField({
					label: "Are you authorized to work in the US?",
					normalizedLabel: "are you authorized to work in the us",
					kind: "select",
				}),
				genericEntries,
			),
		).toBeNull();
		expect(
			matchDictionaryEntries(
				makeDetectedField({
					label: "Are you willing to relocate to Austin?",
					normalizedLabel: "are you willing to relocate to austin",
					kind: "select",
				}),
				genericEntries,
			),
		).toBeNull();

		// Contextual first-person pronoun "us" stays non-distinguishing while country "in the us" stays distinguishing
		const hearAboutUsMatch = matchDictionaryEntries(
			makeDetectedField({
				label: "Where did you hear about this role?",
				normalizedLabel: "where did you hear about this role",
				kind: "select",
			}),
			[
				{
					id: "pronoun-us",
					normalizedLabel: "how did you hear about us",
					keywords: ["hear", "referral", "source"],
					answerValue: "LinkedIn",
					fieldType: "select",
					createdAt: "2026-12-15T00:00:00Z",
					usageCount: 2,
				},
			],
		);
		expect(hearAboutUsMatch?.tier).toBe("keyword");
		expect(hearAboutUsMatch?.entry.id).toBe("pronoun-us");
	});

	test("matches saved boolean select/combobox/radio entries onto Ashby checkbox fields and vice versa", () => {
		const entries: DictionaryEntry[] = [
			{
				id: "d-sel-yes",
				normalizedLabel: "are you over 18 years old",
				keywords: ["over", "18", "years", "old"],
				answerValue: "Yes",
				fieldType: "select",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "d-radio-no",
				normalizedLabel: "do you require relocation assistance",
				keywords: ["require", "relocation", "assistance"],
				answerValue: "No",
				fieldType: "radio",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "d-combo-true",
				normalizedLabel: "can you pass a background check",
				keywords: ["pass", "background", "check"],
				answerValue: "true",
				fieldType: "combobox",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "d-cb-yes",
				normalizedLabel: "are you willing to travel",
				keywords: ["willing", "travel"],
				answerValue: "Yes",
				fieldType: "checkbox",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "d-sel-nonbool",
				normalizedLabel: "favorite programming language",
				keywords: ["favorite", "programming", "language"],
				answerValue: "TypeScript",
				fieldType: "select",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
		];

		// select/radio/combobox with boolean-like values match checkbox (Ashby Yes/No)
		const ashbyYesNoField = makeDetectedField({
			label: "Are you over 18 years old?",
			normalizedLabel: "are you over 18 years old",
			kind: "checkbox",
		});
		const exactMatch = matchDictionaryEntries(ashbyYesNoField, entries);
		expect(exactMatch?.tier).toBe("exact");
		expect(exactMatch?.entry.id).toBe("d-sel-yes");

		const radioToCheckbox = matchDictionaryEntries(
			makeDetectedField({
				label: "Do you require relocation assistance?",
				normalizedLabel: "do you require relocation assistance",
				kind: "checkbox",
			}),
			entries,
		);
		expect(radioToCheckbox?.tier).toBe("exact");
		expect(radioToCheckbox?.entry.id).toBe("d-radio-no");

		const comboToCheckbox = matchDictionaryEntries(
			makeDetectedField({
				label: "Can you pass a background check?",
				normalizedLabel: "can you pass a background check",
				kind: "checkbox",
			}),
			entries,
		);
		expect(comboToCheckbox?.tier).toBe("exact");
		expect(comboToCheckbox?.entry.id).toBe("d-combo-true");

		// checkbox entries match select, combobox, and radio choice fields
		for (const choiceKind of ["select", "combobox", "radio"] as const) {
			const cbToChoice = matchDictionaryEntries(
				makeDetectedField({
					label: "Are you willing to travel?",
					normalizedLabel: "are you willing to travel",
					kind: choiceKind,
				}),
				entries,
			);
			expect(cbToChoice?.tier).toBe("exact");
			expect(cbToChoice?.entry.id).toBe("d-cb-yes");
		}

		// Non-boolean select entry must NOT match checkbox
		expect(
			matchDictionaryEntries(
				makeDetectedField({
					label: "Favorite programming language",
					normalizedLabel: "favorite programming language",
					kind: "checkbox",
				}),
				entries,
			),
		).toBeNull();

		// File fields remain excluded
		expect(
			matchDictionaryEntries(
				makeDetectedField({
					label: "Are you over 18 years old?",
					normalizedLabel: "are you over 18 years old",
					kind: "file",
				}),
				entries,
			),
		).toBeNull();
	});

	test("fillForm fills combined US authorization with Yes, free-text work auth status with visaStatus, and Ashby Yes/No checkbox from select dictionary entry", async () => {
		const url = "https://jobs.ashbyhq.com/novalabs/uuid-888/application";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form class="ashby-application-form-container">
					<div class="ashby-application-form-field-entry">
						<label for="combined_auth">Are you legally authorized to work in the United States without sponsorship?</label>
						<select id="combined_auth" name="combined_auth">
							<option value="">Select...</option>
							<option value="yes">Yes</option>
							<option value="no">No</option>
						</select>
					</div>

					<div class="ashby-application-form-field-entry">
						<label for="uk_auth">Are you legally authorized to work in the United Kingdom?</label>
						<select id="uk_auth" name="uk_auth">
							<option value="">Select...</option>
							<option value="yes">Yes</option>
							<option value="no">No</option>
						</select>
					</div>

					<div class="ashby-application-form-field-entry">
						<label for="auth_status">Work authorization status</label>
						<input id="auth_status" name="auth_status" type="text" />
					</div>

					<div class="ashby-application-form-field-entry">
						<label for="ashby_over18">Are you over 18 years old?</label>
						<div class="ashby-application-form-input-yesno">
							<input id="ashby_over18" name="ashby_over18" type="checkbox" />
							<button type="button" data-option="yes" aria-pressed="false">Yes</button>
							<button type="button" data-option="no" aria-pressed="false">No</button>
						</div>
					</div>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		// Wire Ashby Yes/No toggle button click behavior
		const yesBtn = doc.querySelector('button[data-option="yes"]') as HTMLButtonElement;
		const noBtn = doc.querySelector('button[data-option="no"]') as HTMLButtonElement;
		yesBtn.addEventListener("click", () => {
			yesBtn.setAttribute("aria-pressed", "true");
			noBtn.setAttribute("aria-pressed", "false");
		});
		noBtn.addEventListener("click", () => {
			noBtn.setAttribute("aria-pressed", "true");
			yesBtn.setAttribute("aria-pressed", "false");
		});

		const profile = CandidateProfileSchema.parse({
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
				visaStatus: "US Citizen",
			},
		});

		const dictionary: DictionaryEntry[] = [
			{
				id: "d-over18",
				normalizedLabel: "are you over 18 years old",
				keywords: ["over", "18", "years", "old"],
				answerValue: "Yes",
				fieldType: "select",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 2,
			},
		];

		const result = await fillForm(doc, url, {
			profile,
			dictionary,
			delayRangeMs: [0, 0],
		});

		expect(result.cancelled).toBe(false);
		expect((doc.getElementById("combined_auth") as HTMLSelectElement).value).toBe("yes");
		expect((doc.getElementById("uk_auth") as HTMLSelectElement).value).toBe("");
		expect((doc.getElementById("auth_status") as HTMLInputElement).value).toBe("US Citizen");
		expect(yesBtn.getAttribute("aria-pressed")).toBe("true");
		expect(noBtn.getAttribute("aria-pressed")).toBe("false");
	});
});

describe("async conditional rescans, Ashby CSS required markers, and adapter file maps", () => {
	test("polls async conditional rescan fields and preserves -p2 selector metadata for needsReview badges", async () => {
		const url = "https://boards.greenhouse.io/acme/jobs/501";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form id="application_form">
					<label for="referred">Were you referred?</label>
					<select id="referred" name="referred">
						<option value="">Select...</option>
						<option value="yes">Yes</option>
						<option value="no">No</option>
					</select>
					<div id="conditional-slot"></div>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		const select = doc.getElementById("referred") as HTMLSelectElement;
		select.addEventListener("change", () => {
			if (select.value !== "yes" || doc.getElementById("referrer_details")) return;
			// Reveal conditional field asynchronously after 120ms (beyond old 60ms hard wait)
			// Prepend so its distilled fieldId collides with f-0-1 and gets the -p2 suffix.
			setTimeout(() => {
				const form = doc.getElementById("application_form") as HTMLElement;
				const wrapper = doc.createElement("div");
				wrapper.innerHTML = `
					<label for="referrer_details">Referral Team Name</label>
					<input id="referrer_details" name="referrer_details" type="text" />
				`;
				form.prepend(wrapper);
			}, 120);
		});

		const profile = CandidateProfileSchema.parse({});
		const dictionary: DictionaryEntry[] = [
			{
				id: "d-ref-yes",
				normalizedLabel: "were you referred",
				keywords: ["referred"],
				answerValue: "Yes",
				fieldType: "select",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "d-ref-team",
				normalizedLabel: "referral team name details",
				keywords: ["referral", "team", "name"],
				answerValue: "Platform Engineering",
				fieldType: "text",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
		];

		const result = await fillForm(doc, url, {
			profile,
			dictionary,
			delayRangeMs: [60, 60],
			rescanTimeoutMs: 500,
		});

		expect((doc.getElementById("referrer_details") as HTMLInputElement | null)?.value).toBe(
			"Platform Engineering",
		);
		const condOutcome = result.outcomes.find((o) => o.selector === "#referrer_details");
		expect(condOutcome?.fieldId).toEndWith("-p2");
		expect(condOutcome?.status).toBe("filled");
		expect(condOutcome?.needsReview).toBe(true);

		// Simulate content.ts storing metadata by outcome.selector and re-applying onto postScan
		const metadataByKey = new Map();
		for (const outcome of result.outcomes) {
			if (outcome.status === "filled") {
				const key = outcome.selector || outcome.fieldId;
				metadataByKey.set(key, {
					fillSource: outcome.source,
					matchTier: outcome.matchTier ?? null,
					matchConfidence: outcome.matchConfidence ?? null,
					needsReview: Boolean(outcome.needsReview),
					reviewStatus: outcome.needsReview ? "pending" : "none",
					valueApplied: outcome.valueApplied,
				});
			}
		}
		const enriched = applyFieldMetadata(distillDom(doc, url).fields, metadataByKey);
		const enrichedCond = enriched.find((f) => f.id === "referrer_details");
		expect(enrichedCond?.needsReview).toBe(true);
		expect(enrichedCond?.reviewStatus).toBe("pending");
	});

	test("detects Ashby CSS ::after and _required_ label classes on combobox, Yes/No, and radio controls", () => {
		const url = "https://jobs.ashbyhq.com/novalabs/abc-123/application";
		const win = new Window({ url });
		win.document.write(`
			<html>
			<head>
				<style>
					.css-star-label::after { content: " *"; }
				</style>
			</head>
			<body>
				<form class="ashby-application-form-container">
					<div class="ashby-application-form-field-entry">
						<label class="ashby-application-form-question-title _required_9x1ab" for="ashby-combo">Work Location</label>
						<input id="ashby-combo" role="combobox" type="text" />
					</div>

					<div class="ashby-application-form-field-entry">
						<label class="ashby-application-form-question-title _required_9x1ab" for="ashby-yn">Authorized to work</label>
						<div class="ashby-application-form-input-yesno">
							<input id="ashby-yn" name="ashby-yn" type="checkbox" />
							<button type="button" data-option="yes" aria-pressed="false">Yes</button>
							<button type="button" data-option="no" aria-pressed="false">No</button>
						</div>
					</div>

					<fieldset class="ashby-application-form-field-entry">
						<legend class="ashby-application-form-question-title _required_9x1ab">Preferred Shift</legend>
						<label><input type="radio" name="shift_q" value="Day" /> Day</label>
						<label><input type="radio" name="shift_q" value="Night" /> Night</label>
					</fieldset>

					<div class="ashby-application-form-field-entry">
						<label class="css-star-label" for="css-after-input">CSS After Required</label>
						<input id="css-after-input" name="css_after_input" type="text" />
					</div>

					<div class="ashby-application-form-field-entry">
						<label class="ashby-application-form-question-title" for="optional-input">Optional Note</label>
						<input id="optional-input" name="optional_input" type="text" />
					</div>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		// Stub getComputedStyle for ::after pseudo-element to simulate browser CSS ::after content
		const origGetComputedStyle = win.getComputedStyle.bind(win);
		win.getComputedStyle = ((el: Element, pseudo?: string | null) => {
			if (pseudo === "::after" && el.classList.contains("css-star-label")) {
				return { content: '" *"' } as unknown as CSSStyleDeclaration;
			}
			return origGetComputedStyle(el as never);
		}) as unknown as typeof win.getComputedStyle;

		const summary = distillDom(doc, url);
		expect(summary.fields.find((f) => f.id === "ashby-combo")?.required).toBe(true);
		expect(summary.fields.find((f) => f.id === "ashby-yn")?.required).toBe(true);
		expect(summary.fields.find((f) => f.name === "shift_q")?.required).toBe(true);
		expect(summary.fields.find((f) => f.id === "css-after-input")?.required).toBe(true);
		expect(summary.fields.find((f) => f.id === "optional-input")?.required).toBe(false);
	});

	test("resolves adapter file map entries like iCIMS resumeupload and SmartRecruiters resume-upload while excluding cover letter", () => {
		expect(
			icimsAdapter.resolveCanonicalKey({
				id: "rcf_resumeupload",
				name: "resumeupload",
				label: "Upload File",
				normalizedLabel: "upload file",
				ariaLabel: "",
				placeholder: "",
				kind: "file",
			}),
		).toBe("resumeFile");

		expect(
			icimsAdapter.resolveCanonicalKey({
				id: "cover_letter_file",
				name: "CoverLetter",
				label: "Cover Letter",
				normalizedLabel: "cover letter",
				ariaLabel: "",
				placeholder: "",
				kind: "file",
			}),
		).toBeNull();

		expect(
			smartrecruitersAdapter.resolveCanonicalKey({
				id: "input-resume-upload",
				name: "resume-upload",
				label: "Attach Document",
				normalizedLabel: "attach document",
				ariaLabel: "",
				placeholder: "",
				kind: "file",
			}),
		).toBe("resumeFile");
	});
});

describe("domDistiller single-pass DOM index parity and scaling", () => {
	test("indexed distillDom matches unindexed selector/value resolution on duplicate IDs, duplicate names, data-testid/data-qa, wrapping labels without cloneNode, and radio groups", () => {
		const url = "https://example.com/apply/index-parity";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<div class="field">
						<label for="dup_id">Duplicate ID One</label>
						<input id="dup_id" name="unique_name_1" type="text" value="alpha" />
					</div>
					<div class="field">
						<input id="dup_id" name="dup_name" data-testid="unique-testid" type="text" aria-label="Duplicate ID Two" />
					</div>
					<div class="field">
						<input name="dup_name" data-qa="unique-qa" type="text" aria-label="Duplicate Name QA" />
					</div>
					<div class="field">
						<input name="dup_name" data-testid="dup-testid" type="text" aria-label="Fallback One" />
						<input name="dup_name" data-testid="dup-testid" type="text" aria-label="Fallback Two" />
					</div>
					<div class="field">
						<label id="wrap_lbl">
							Portfolio URL
							<input id="wrap_input" type="url" value="https://example.dev" />
							<select><option>Ignored Option</option></select>
							<button type="button">Ignored Help</button>
						</label>
					</div>
					<fieldset>
						<legend>Work Authorization *</legend>
						<label for="auth_yes">Yes, authorized</label>
						<input id="auth_yes" type="radio" name="work_auth" value="yes" required />
						<label id="wrap_radio_lbl">
							<input id="auth_no" type="radio" name="work_auth" value="no" checked />
							No, need sponsorship
							<button type="button">Info</button>
						</label>
					</fieldset>
					<div id="aria_rg" role="radiogroup" aria-label="Preferred Shift" aria-required="true">
						<div role="radio" aria-checked="false">Day</div>
						<div role="radio" aria-checked="true">Night</div>
					</div>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		let cloneCalls = 0;
		const wrapLbl = doc.getElementById("wrap_lbl");
		const wrapRadioLbl = doc.getElementById("wrap_radio_lbl");
		if (wrapLbl) {
			const origClone = wrapLbl.cloneNode.bind(wrapLbl);
			wrapLbl.cloneNode = ((deep?: boolean) => {
				cloneCalls += 1;
				return origClone(deep);
			}) as typeof wrapLbl.cloneNode;
		}
		if (wrapRadioLbl) {
			const origClone = wrapRadioLbl.cloneNode.bind(wrapRadioLbl);
			wrapRadioLbl.cloneNode = ((deep?: boolean) => {
				cloneCalls += 1;
				return origClone(deep);
			}) as typeof wrapRadioLbl.cloneNode;
		}

		const summary = distillDom(doc, url, 0);
		expect(cloneCalls).toBe(0);

		// Verify selector parity against standalone buildDeepSelector for every distilled field
		for (const field of summary.fields) {
			const matched = doc.querySelector(field.selector);
			expect(matched).not.toBeNull();
			if (matched) {
				expect(field.selector).toBe(buildDeepSelector(matched, doc));
			}
		}

		const byName = new Map(summary.fields.map((f) => [f.name, f]));
		expect(byName.get("unique_name_1")?.selector).toBe('input[name="unique_name_1"]');
		expect(summary.fields.find((f) => f.ariaLabel === "Duplicate ID Two")?.selector).toBe(
			'[data-testid="unique-testid"]',
		);
		expect(summary.fields.find((f) => f.ariaLabel === "Duplicate Name QA")?.selector).toBe(
			'[data-qa="unique-qa"]',
		);
		expect(summary.fields.find((f) => f.ariaLabel === "Fallback One")?.selector).toContain(
			":nth-of-type(1)",
		);
		expect(summary.fields.find((f) => f.ariaLabel === "Fallback Two")?.selector).toContain(
			":nth-of-type(2)",
		);

		// Wrapping label skips nested input/select/button subtrees
		const wrapField = summary.fields.find((f) => f.id === "wrap_input");
		expect(wrapField?.label).toBe("Portfolio URL");
		expect(wrapField?.currentValue).toBe("https://example.dev");

		// Native radio group parity
		const byLabel = new Map(summary.fields.map((f) => [f.label, f]));
		const nativeRadio = byLabel.get("Work Authorization *");
		expect(nativeRadio?.kind).toBe("radio");
		expect(nativeRadio?.options).toEqual(["Yes, authorized", "No, need sponsorship"]);
		expect(nativeRadio?.currentValue).toBe("No, need sponsorship");
		expect(nativeRadio?.filled).toBe(true);
		const firstNativeRadio = doc.getElementById("auth_yes");
		expect(nativeRadio?.currentValue).toBe(
			firstNativeRadio ? readRadioGroupValue(firstNativeRadio, doc) : "",
		);

		// ARIA radiogroup parity
		const ariaRadio = byLabel.get("Preferred Shift");
		expect(ariaRadio?.kind).toBe("radio");
		expect(ariaRadio?.options).toEqual(["Day", "Night"]);
		expect(ariaRadio?.currentValue).toBe("Night");
		expect(ariaRadio?.required).toBe(true);
		expect(ariaRadio?.filled).toBe(true);
	});

	test("distillDom runs a constant number of full-document selector scans (< 20) from 20 to 160 fields", () => {
		const url = "https://boards.greenhouse.io/acme/jobs/777777";
		const longDesc =
			"We are seeking a Senior Software Engineer to build high-throughput distributed systems and developer tooling across our global platform engineering organization.";

		const buildLargeDom = (fieldCount: number, fillerPerField: number) => {
			const win = new Window({ url });
			const parts: string[] = [
				`<html><body><h1 class="app-title">Senior Software Engineer</h1><span class="company-name">Acme</span>`,
				`<div data-testid="job-description" class="job__description">${longDesc}</div><form id="application_form">`,
			];
			for (let i = 0; i < fieldCount; i += 1) {
				parts.push(`<div class="field-wrap">`);
				for (let j = 0; j < fillerPerField; j += 1) {
					parts.push(`<span class="dec"></span>`);
				}
				if (i % 8 === 0) {
					parts.push(
						`<fieldset><legend>Radio Q${i}</legend><label for="r_${i}_1">Yes</label><input id="r_${i}_1" type="radio" name="rg_${i}" value="yes" /><label><input type="radio" name="rg_${i}" value="no" /> No</label></fieldset>`,
					);
				} else if (i % 8 === 1) {
					parts.push(
						`<label>Wrapped Q${i} <input type="text" name="wrap_${i}" data-testid="tid-${i}" /></label>`,
					);
				} else {
					parts.push(
						`<label for="fld_${i}">Field ${i}</label><input id="fld_${i}" name="fld_${i}" type="text" data-qa="qa-${i}" />`,
					);
				}
				parts.push("</div>");
			}
			parts.push("</form></body></html>");
			win.document.write(parts.join(""));
			win.document.close();
			return win.document as unknown as Document;
		};

		const measureScans = (doc: Document) => {
			let scanCount = 0;
			const origQS = doc.querySelector.bind(doc);
			const origQSA = doc.querySelectorAll.bind(doc);
			doc.querySelector = ((sel: string) => {
				scanCount += 1;
				return origQS(sel);
			}) as typeof doc.querySelector;
			doc.querySelectorAll = ((sel: string) => {
				scanCount += 1;
				return origQSA(sel);
			}) as typeof doc.querySelectorAll;
			const summary = distillDom(doc, url, 0);
			doc.querySelector = origQS;
			doc.querySelectorAll = origQSA;
			return { scanCount, summary };
		};

		const smallDoc = buildLargeDom(20, 20);
		const largeDoc = buildLargeDom(160, 50);
		expect(largeDoc.querySelectorAll("*").length).toBeGreaterThanOrEqual(8500);

		const small = measureScans(smallDoc);
		const large = measureScans(largeDoc);

		expect(small.summary.fieldCount).toBe(20);
		expect(large.summary.fieldCount).toBe(160);
		expect(small.scanCount).toBeLessThan(20);
		expect(large.scanCount).toBeLessThan(20);
		expect(large.scanCount).toBe(small.scanCount);
		expect(FORM_CONTROL_SELECTOR.length).toBeGreaterThan(0);
	});
});

describe("select placeholder detection and file helper-text isolation", () => {
	test("readFieldValue treats placeholder <select> options as empty while preserving valid options", async () => {
		const url = "https://boards.greenhouse.io/acmegames/jobs/9010";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<label for="work_auth">Are you legally authorized to work in the US? *</label>
					<select id="work_auth" name="work_auth" required>
						<option value="select" selected>Select...</option>
						<option value="yes">Yes</option>
						<option value="no">No</option>
					</select>

					<label for="referral">How did you hear about us?</label>
					<select id="referral" name="referral">
						<option value="default" selected>Select one</option>
						<option value="linkedin">LinkedIn</option>
					</select>

					<label for="country">Country</label>
					<select id="country" name="country">
						<option value="us" selected>United States</option>
						<option value="ca">Canada</option>
					</select>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const workAuth = doc.getElementById("work_auth") as HTMLSelectElement;
		const referral = doc.getElementById("referral") as HTMLSelectElement;
		const country = doc.getElementById("country") as HTMLSelectElement;
		workAuth.selectedIndex = 0;
		referral.selectedIndex = 0;
		country.selectedIndex = 0;

		expect(readFieldValue(workAuth)).toBe("");
		expect(readFieldValue(referral)).toBe("");
		expect(readFieldValue(country)).toBe("United States");

		const result = await fillForm(doc, url, {
			profile: CandidateProfileSchema.parse({
				personal: { country: "Canada" },
				workAuthorization: { authorizedInUS: true },
				applicationDefaults: { referralSource: "LinkedIn" },
			}),
			overwriteExisting: false,
			delayRangeMs: [0, 0],
		});

		expect(workAuth.value).toBe("yes");
		expect(referral.value).toBe("linkedin");
		// Valid non-placeholder option stays preserved when overwriteExisting is false
		expect(country.value).toBe("us");
		expect(result.filledCount).toBe(2);
	});

	test("replaceOrAttachFile ignores helper text mentioning resume.pdf and only skips on input.files or explicit attachment chips", async () => {
		const win = new Window({ url: "https://boards.greenhouse.io/acmegames/jobs/9011" });
		win.document.write(`
			<html><body>
				<div class="field" id="helper-wrap">
					<label for="resume-helper">Resume/CV *</label>
					<p class="help-text">Upload your resume (e.g. resume.pdf, max 5MB)</p>
					<input id="resume-helper" type="file" />
				</div>
				<div class="field" id="chip-wrap">
					<label for="resume-chip">Resume/CV *</label>
					<span class="file-name">resume.pdf</span>
					<input id="resume-chip" type="file" />
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const payload = {
			fileName: "resume.pdf",
			mimeType: "application/pdf",
			base64Chunks: [btoa("%PDF-1.4 test")],
		};

		const helperInput = doc.getElementById("resume-helper") as HTMLInputElement;
		const helperRes = await replaceOrAttachFile(helperInput, payload);
		expect(helperRes).toBe("attached");
		expect(helperInput.files?.length).toBe(1);
		expect(helperInput.files?.[0]?.name).toBe("resume.pdf");

		// Second call sees input.files already has resume.pdf -> already_same
		const secondRes = await replaceOrAttachFile(helperInput, payload);
		expect(secondRes).toBe("already_same");

		// Explicit attachment chip showing resume.pdf -> already_same
		const chipInput = doc.getElementById("resume-chip") as HTMLInputElement;
		const chipRes = await replaceOrAttachFile(chipInput, payload);
		expect(chipRes).toBe("already_same");
	});

	test("replaceOrAttachFile overwrites matching filenames when forceReplace is true and keeps already_same by default", async () => {
		const win = new Window({ url: "https://boards.greenhouse.io/acmegames/jobs/9012" });
		win.document.write(`
			<html><body>
				<div class="field" id="direct-wrap">
					<label for="cover-direct">Cover Letter</label>
					<input id="cover-direct" type="file" />
				</div>
				<div class="field" id="chip-wrap">
					<label for="cover-chip">Cover Letter</label>
					<span class="file-name">Alex_Chen_Acme_Cover_Letter.pdf</span>
					<button type="button" aria-label="Remove attachment">×</button>
					<input id="cover-chip" type="file" />
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		const v1Payload = {
			fileName: "Alex_Chen_Acme_Cover_Letter.pdf",
			mimeType: "application/pdf",
			base64Chunks: [btoa("%PDF-1.4 draft-v1")],
		};
		const v2Payload = {
			fileName: "Alex_Chen_Acme_Cover_Letter.pdf",
			mimeType: "application/pdf",
			base64Chunks: [btoa("%PDF-1.4 draft-v2-updated")],
		};

		const directInput = doc.getElementById("cover-direct") as HTMLInputElement;
		expect(await replaceOrAttachFile(directInput, v1Payload)).toBe("attached");
		expect(await directInput.files?.[0]?.text()).toBe("%PDF-1.4 draft-v1");

		// Default behavior skips when filename matches
		expect(await replaceOrAttachFile(directInput, v2Payload)).toBe("already_same");
		expect(await directInput.files?.[0]?.text()).toBe("%PDF-1.4 draft-v1");

		// forceReplace: true overwrites the attached file with updated bytes
		expect(
			await replaceOrAttachFile(directInput, v2Payload, undefined, { forceReplace: true }),
		).toBe("attached");
		expect(directInput.files?.length).toBe(1);
		expect(directInput.files?.[0]?.name).toBe("Alex_Chen_Acme_Cover_Letter.pdf");
		expect(await directInput.files?.[0]?.text()).toBe("%PDF-1.4 draft-v2-updated");

		// Matching explicit chip: default returns already_same without clicking remove
		const chipInput = doc.getElementById("cover-chip") as HTMLInputElement;
		const removeBtn = doc.querySelector('#chip-wrap button[aria-label="Remove attachment"]');
		let removeClicks = 0;
		removeBtn?.addEventListener("click", () => {
			removeClicks += 1;
		});

		expect(await replaceOrAttachFile(chipInput, v2Payload)).toBe("already_same");
		expect(removeClicks).toBe(0);

		// forceReplace: true clicks remove button and attaches new PDF bytes
		expect(await replaceOrAttachFile(chipInput, v2Payload, undefined, { forceReplace: true })).toBe(
			"attached",
		);
		expect(removeClicks).toBe(1);
		expect(chipInput.files?.length).toBe(1);
		expect(await chipInput.files?.[0]?.text()).toBe("%PDF-1.4 draft-v2-updated");
	});
});

describe("dictionaryMatcher pre-indexed parity & lazy token caching", () => {
	function makeField(
		overrides: Partial<Parameters<typeof matchDictionaryEntryWithIndex>[0]>,
	): Parameters<typeof matchDictionaryEntryWithIndex>[0] {
		return {
			fieldId: "f-idx",
			frameId: 0,
			name: "q",
			id: "q",
			automationId: "",
			label: "",
			normalizedLabel: "",
			placeholder: "",
			ariaLabel: "",
			kind: "text",
			required: false,
			maxLength: null,
			options: [],
			currentValue: "",
			selector: "#q",
			isEeo: false,
			isOpenEnded: false,
			filled: false,
			fillSource: "none",
			...overrides,
		};
	}

	test("matches expected entries across Tier 1, Tier 2, Tier 3, tie-breaking, duplicate labels, and file/textarea fields", () => {
		const entries: DictionaryEntry[] = [
			// Duplicate normalizedLabel with different fieldType values
			{
				id: "dup-select",
				normalizedLabel: "Preferred Work Arrangement",
				keywords: ["work", "arrangement"],
				answerValue: "Remote",
				fieldType: "select",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 2,
			},
			{
				id: "dup-text",
				normalizedLabel: "Preferred Work Arrangement",
				keywords: ["work", "arrangement"],
				answerValue: "Remote or Hybrid",
				fieldType: "text",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
			// Multiple Tier 2 aliases for linkedinUrl in reverse alias-list order (must pick earliest in entries array)
			{
				id: "alias-second-in-canonical-first-in-array",
				normalizedLabel: "linkedin profile",
				keywords: ["linkedin"],
				answerValue: "https://linkedin.com/in/first-entry",
				fieldType: "text",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "alias-first-in-canonical-second-in-array",
				normalizedLabel: "linkedin",
				keywords: ["linkedin"],
				answerValue: "https://linkedin.com/in/second-entry",
				fieldType: "text",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 5,
			},
			// Tier 3 tie-breaking (two entries with identical score -> first wins)
			{
				id: "kw-first",
				normalizedLabel: "expected annual compensation range",
				keywords: ["compensation", "salary", "range"],
				answerValue: "$150,000",
				fieldType: "text",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "kw-second",
				normalizedLabel: "expected annual compensation range details",
				keywords: ["compensation", "salary", "range"],
				answerValue: "$160,000",
				fieldType: "text",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
			// Boolean-like select entry compatible with checkbox
			{
				id: "bool-select",
				normalizedLabel: "are you legally authorized to work",
				keywords: ["legally", "authorized", "work"],
				answerValue: "Yes",
				fieldType: "select",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 3,
			},
			// Textarea-compatible entry
			{
				id: "essay-entry",
				normalizedLabel: "tell us about your leadership experience",
				keywords: ["leadership", "experience"],
				answerValue: "Led a team of 8 engineers.",
				fieldType: "textarea",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
		];

		const index = createDictionaryIndex(entries);
		const emptyIndex = createDictionaryIndex([]);

		const testCases: Array<{
			name: string;
			field: Parameters<typeof matchDictionaryEntryWithIndex>[0];
			adapter?: typeof greenhouseAdapter;
			expectedId: string | null;
			expectedTier?: "exact" | "alias" | "keyword";
		}> = [
			{
				name: "Tier 1 exact match on select duplicate label",
				field: makeField({
					label: "Preferred Work Arrangement",
					normalizedLabel: "preferred work arrangement",
					kind: "select",
				}),
				expectedId: "dup-select",
				expectedTier: "exact",
			},
			{
				name: "Tier 1 exact match on text duplicate label",
				field: makeField({
					label: "Preferred Work Arrangement",
					normalizedLabel: "preferred work arrangement",
					kind: "text",
				}),
				expectedId: "dup-text",
				expectedTier: "exact",
			},
			{
				name: "Tier 1 boolean-like select matched by checkbox",
				field: makeField({
					label: "Are you legally authorized to work?",
					normalizedLabel: "are you legally authorized to work",
					kind: "checkbox",
				}),
				expectedId: "bool-select",
				expectedTier: "exact",
			},
			{
				name: "Tier 2 alias tie-breaking picks lowest original entry index",
				field: makeField({
					id: "linkedin_url",
					name: "linkedin_url",
					label: "LinkedIn Profile URL",
					normalizedLabel: "linkedin profile url",
					kind: "url",
				}),
				adapter: greenhouseAdapter,
				expectedId: "alias-second-in-canonical-first-in-array",
				expectedTier: "alias",
			},
			{
				name: "Tier 3 keyword overlap and tie-breaking",
				field: makeField({
					label: "Expected annual compensation",
					normalizedLabel: "expected annual compensation",
					kind: "text",
				}),
				expectedId: "kw-first",
				expectedTier: "keyword",
			},
			{
				name: "Textarea exact Tier 1 match succeeds",
				field: makeField({
					label: "Tell us about your leadership experience",
					normalizedLabel: "tell us about your leadership experience",
					kind: "textarea",
				}),
				expectedId: "essay-entry",
				expectedTier: "exact",
			},
			{
				name: "Textarea skips Tier 3 keyword matching",
				field: makeField({
					label: "Describe your leadership experience",
					normalizedLabel: "describe your leadership experience",
					kind: "textarea",
				}),
				expectedId: null,
			},
			{
				name: "File field always returns null",
				field: makeField({
					label: "Preferred Work Arrangement",
					normalizedLabel: "preferred work arrangement",
					kind: "file",
				}),
				expectedId: null,
			},
		];

		for (const tc of testCases) {
			const indexed = matchDictionaryEntryWithIndex(tc.field, index, tc.adapter);
			expect(matchDictionaryEntryWithIndex(tc.field, emptyIndex, tc.adapter)).toBeNull();
			expect(indexed?.entry.id ?? null).toBe(tc.expectedId);
			if (tc.expectedTier) {
				expect(indexed?.tier).toBe(tc.expectedTier);
			}
		}
	});

	test("reuses cached entry token sets across 80 unmatched fields against 1,000 entries and skips tokenization on Tier 1/2 hits", () => {
		let keywordReads = 0;
		const entries: DictionaryEntry[] = Array.from({ length: 1000 }, (_, i) => {
			const kw = [`topic${i}`, "preference", "custom", `token${i}`];
			const entry: DictionaryEntry = {
				id: `perf-${i}`,
				normalizedLabel: `custom question topic ${i} preference details`,
				keywords: kw,
				answerValue: `Answer ${i}`,
				fieldType: "text",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			};
			Object.defineProperty(entry, "keywords", {
				enumerable: true,
				get() {
					keywordReads += 1;
					return kw;
				},
			});
			return entry;
		});

		const index = createDictionaryIndex(entries);

		// Indexing alone must not eagerly tokenize entries
		expect(keywordReads).toBe(0);

		// Tier 1 exact hit must skip Tier 3 tokenization completely
		const exactField = makeField({
			label: "Custom Question Topic 500 Preference Details",
			normalizedLabel: "custom question topic 500 preference details",
			kind: "text",
		});
		const exactMatch = matchDictionaryEntryWithIndex(exactField, index);
		expect(exactMatch?.tier).toBe("exact");
		expect(exactMatch?.entry.id).toBe("perf-500");
		expect(keywordReads).toBe(0);

		// Matching 80 unmatched fields against 1,000 entries must tokenize each entry at most once
		for (let i = 0; i < 80; i += 1) {
			const unmatchedField = makeField({
				fieldId: `unmatched-${i}`,
				label: `Completely unrelated prompt alpha${i} beta${i}`,
				normalizedLabel: `completely unrelated prompt alpha${i} beta${i}`,
				kind: "text",
			});
			expect(matchDictionaryEntryWithIndex(unmatchedField, index)).toBeNull();
		}

		expect(keywordReads).toBe(1000);
	});
});

describe("authorizedWithoutSponsorship and skills profile resolution", () => {
	test("evaluates authorizedWithoutSponsorship with the three-state rule", () => {
		const resolveFor = (
			authorizedInUS: boolean | null,
			requiresSponsorship: boolean | null,
		): string | null =>
			resolveProfileValue(
				"authorizedWithoutSponsorship",
				CandidateProfileSchema.parse({
					workAuthorization: { authorizedInUS, requiresSponsorship },
				}),
			);

		expect(resolveFor(true, true)).toBe("No");
		expect(resolveFor(false, false)).toBe("No");
		expect(resolveFor(false, true)).toBe("No");
		expect(resolveFor(false, null)).toBe("No");
		expect(resolveFor(null, true)).toBe("No");
		expect(resolveFor(true, false)).toBe("Yes");
		expect(resolveFor(true, null)).toBeNull();
		expect(resolveFor(null, false)).toBeNull();
		expect(resolveFor(null, null)).toBeNull();
	});

	test("resolves skills from profile.skills with fallback to active resume variant skills", () => {
		const withDirect = CandidateProfileSchema.parse({
			skills: ["TypeScript", "React", "TypeScript"],
			activeVariantId: "v1",
			variants: [
				{
					id: "v1",
					name: "Default",
					skills: ["Python"],
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:00:00Z",
				},
			],
		});
		expect(resolveProfileValue("skills", withDirect)).toBe("TypeScript, React");

		const withVariantFallback = CandidateProfileSchema.parse({
			skills: [],
			activeVariantId: "v2",
			variants: [
				{
					id: "v1",
					name: "Inactive",
					skills: ["Go"],
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:00:00Z",
				},
				{
					id: "v2",
					name: "Active",
					skills: ["Python", "SQL"],
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:00:00Z",
				},
			],
		});
		expect(resolveProfileValue("skills", withVariantFallback)).toBe("Python, SQL");

		const empty = CandidateProfileSchema.parse({});
		expect(resolveProfileValue("skills", empty)).toBeNull();
	});
});

describe("attachment chip detection in readFieldValue and distillDom", () => {
	test("detects attached resume chips via data-filename or document extension while ignoring helper text", () => {
		const win = new Window({ url: "https://boards.greenhouse.io/acme/jobs/42" });
		win.document.write(`
			<form>
				<div class="field" id="chip-text-field">
					<label for="resume_text">Resume *</label>
					<input id="resume_text" name="resume" type="file" required />
					<span class="file-name">Cinthya_Resume.pdf</span>
				</div>
				<div class="field" id="chip-data-field">
					<label for="resume_data">Resume Data *</label>
					<input id="resume_data" name="resume_data" type="file" required />
					<div class="attachment-chip" data-filename="Staff_CV.docx">Uploaded</div>
				</div>
				<div class="field" id="helper-text-field">
					<label for="resume_helper">Cover Letter *</label>
					<input id="resume_helper" name="cover_letter" type="file" required />
					<div data-testid="file-upload-hint">Accepted formats: PDF, DOCX</div>
					<div data-testid="file-upload-max">Upload resume.pdf (max 5MB)</div>
					<div data-testid="file-status">No file chosen</div>
				</div>
			</form>
		`);
		const doc = win.document as unknown as Document;

		const textInput = doc.getElementById("resume_text") as HTMLInputElement;
		const dataInput = doc.getElementById("resume_data") as HTMLInputElement;
		const helperInput = doc.getElementById("resume_helper") as HTMLInputElement;

		expect(readFieldValue(textInput, { kind: "file", doc })).toBe("Cinthya_Resume.pdf");
		expect(readFieldValue(dataInput, { kind: "file", doc })).toBe("Staff_CV.docx");
		expect(readFieldValue(helperInput, { kind: "file", doc })).toBe("");

		const summary = distillDom(doc, "https://boards.greenhouse.io/acme/jobs/42");
		const textField = summary.fields.find((f) => f.id === "resume_text");
		const dataField = summary.fields.find((f) => f.id === "resume_data");
		const helperField = summary.fields.find((f) => f.id === "resume_helper");

		expect(textField?.filled).toBe(true);
		expect(textField?.currentValue).toBe("Cinthya_Resume.pdf");
		expect(dataField?.filled).toBe(true);
		expect(dataField?.currentValue).toBe("Staff_CV.docx");
		expect(helperField?.filled).toBe(false);
		expect(helperField?.currentValue).toBe("");
	});

	test("fillForm does not audit a required resume field as missing when already_same matches an attachment chip", async () => {
		const win = new Window({ url: "https://boards.greenhouse.io/acme/jobs/42" });
		win.document.write(`
			<form>
				<div class="field">
					<label for="first_name">First Name *</label>
					<input id="first_name" name="first_name" type="text" required />
				</div>
				<div class="field">
					<label for="resume">Resume *</label>
					<input id="resume" name="resume" type="file" required />
					<div class="file-chip" data-filename="Cinthya_Resume.pdf">Cinthya_Resume.pdf</div>
				</div>
			</form>
		`);
		const doc = win.document as unknown as Document;

		const result = await fillForm(doc, "https://boards.greenhouse.io/acme/jobs/42", {
			profile: makeSampleProfile(),
			resumeFile: {
				fileName: "Cinthya_Resume.pdf",
				mimeType: "application/pdf",
				base64Chunks: [btoa("%PDF-1.4 fake")],
			},
			delayRangeMs: [0, 0],
		});

		const resumeOutcome = result.outcomes.find((o) => o.label.toLowerCase().includes("resume"));
		expect(resumeOutcome?.status).toBe("skipped");
		expect(result.missingFields).toHaveLength(0);
		expect(result.completionStatus).toBe("complete");
	});
});

describe("canonical field classification contract in distillDom, dictionaryMatcher, and fillForm", () => {
	test("keeps textarea controls isOpenEnded=true even with EEO keywords and leaves essay/accommodation textareas unmatched in fillForm", async () => {
		const url = "https://careers.example.com/apply";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<label for="first_name">First Name</label>
					<input id="first_name" name="first_name" type="text" />

					<label for="why_org">Why do you want to join our organization?</label>
					<textarea id="why_org" name="why_org"></textarea>

					<label for="disability_accomm">If you have a disability and need accommodations, please describe them</label>
					<textarea id="disability_accomm" name="disability_accomm"></textarea>

					<label for="role_desc">Role Description</label>
					<textarea id="role_desc" name="role_desc"></textarea>

					<label for="skills_box">Skills</label>
					<textarea id="skills_box" name="skills_box"></textarea>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		const scan = distillDom(doc, url);
		const whyOrgField = scan.fields.find((f) => f.id === "why_org");
		const disabilityField = scan.fields.find((f) => f.id === "disability_accomm");
		expect(whyOrgField?.isOpenEnded).toBe(true);
		expect(disabilityField?.isEeo).toBe(true);
		expect(disabilityField?.isOpenEnded).toBe(true);

		const profile = CandidateProfileSchema.parse({
			...makeSampleProfile(),
			skills: ["SQL", "Python", "TypeScript"],
			experience: [
				{
					id: "exp-1",
					company: "Acme Corp",
					title: "Senior Data Analyst",
					summary: "Led analytics engineering initiatives.",
				},
			],
			eeo: {
				gender: "Female",
				disabilityStatus: "No, I do not have a disability",
			},
		});

		const result = await fillForm(doc, url, {
			profile,
			delayRangeMs: [0, 0],
		});

		const whyOutcome = result.outcomes.find((o) => o.selector === "#why_org");
		const disabilityOutcome = result.outcomes.find((o) => o.selector === "#disability_accomm");
		const roleDescOutcome = result.outcomes.find((o) => o.selector === "#role_desc");
		const skillsOutcome = result.outcomes.find((o) => o.selector === "#skills_box");

		expect(whyOutcome?.status).toBe("unmatched");
		expect((doc.getElementById("why_org") as HTMLTextAreaElement).value).toBe("");

		expect(disabilityOutcome?.status).toBe("unmatched");
		expect((doc.getElementById("disability_accomm") as HTMLTextAreaElement).value).toBe("");

		expect(roleDescOutcome?.status).toBe("filled");
		expect((doc.getElementById("role_desc") as HTMLTextAreaElement).value).toBe(
			"Led analytics engineering initiatives.",
		);

		expect(skillsOutcome?.status).toBe("filled");
		expect((doc.getElementById("skills_box") as HTMLTextAreaElement).value).toBe(
			"SQL, Python, TypeScript",
		);
	});

	test("blocks Tier 2 canonical alias matches on disallowed textareas while preserving Tier 1 exact matches", () => {
		const url = "https://careers.example.com/apply";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<label for="why_org">Why do you want to join our organization?</label>
					<textarea id="why_org" name="why_org"></textarea>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const scan = distillDom(doc, url);
		const whyOrgField = scan.fields.find((f) => f.id === "why_org");
		if (!whyOrgField) throw new Error("Expected why_org field");

		// Even if a custom adapter returns "currentCompany" without validating, dictionaryMatcher gates Tier 2
		const unvalidatedAdapter = {
			...genericAdapter,
			resolveCanonicalKey: () => "currentCompany" as const,
		};

		const aliasOnlyEntries: DictionaryEntry[] = [
			{
				id: "d-company",
				normalizedLabel: "organization",
				keywords: ["organization", "company"],
				answerValue: "Acme Corp",
				fieldType: "textarea",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
		];
		expect(matchDictionaryEntries(whyOrgField, aliasOnlyEntries, unvalidatedAdapter)).toBeNull();

		// Tier 1 exact normalized-label match on textarea remains supported
		const exactEntries: DictionaryEntry[] = [
			...aliasOnlyEntries,
			{
				id: "d-essay-exact",
				normalizedLabel: "why do you want to join our organization",
				keywords: ["why", "join", "organization"],
				answerValue: "I admire the team's data-driven product culture.",
				fieldType: "textarea",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 2,
			},
		];
		const exactMatch = matchDictionaryEntries(whyOrgField, exactEntries, unvalidatedAdapter);
		expect(exactMatch?.tier).toBe("exact");
		expect(exactMatch?.entry.id).toBe("d-essay-exact");
	});

	test("keeps structured controls out of isOpenEnded across distillDom, Tier 2 alias matching, and fillForm while protecting free-text inputs", async () => {
		const url = "https://boards.greenhouse.io/acme/jobs/12345";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form id="application_form">
					<label for="how_heard">Tell us: How did you hear about this role?</label>
					<select id="how_heard" name="job_application[answers_attributes][0][text_value]">
						<option value="">Select...</option>
						<option value="LinkedIn">LinkedIn</option>
						<option value="Referral">Referral</option>
					</select>

					<label for="pronouns_select">Please describe your preferred pronouns</label>
					<select id="pronouns_select" name="job_application[pronouns]">
						<option value="">Select...</option>
						<option value="She/Her">She/Her</option>
						<option value="He/Him">He/Him</option>
						<option value="They/Them">They/Them</option>
					</select>

					<label for="visa_combo">Tell us your current visa status</label>
					<div class="select__control">
						<input
							id="visa_combo"
							role="combobox"
							aria-label="Tell us your current visa status"
							aria-expanded="false"
							aria-controls="visa_listbox"
							type="text"
						/>
						<div id="visa_listbox" role="listbox">
							<div role="option" data-value="US Citizen">US Citizen</div>
							<div role="option" data-value="H-1B">H-1B</div>
						</div>
					</div>

					<fieldset>
						<legend>Additional Information</legend>
						<label>
							<input id="relocate_cb" name="willing_to_relocate" type="checkbox" />
							I am willing to relocate
						</label>
						<label>
							<input id="consent_cb" name="privacy_consent" type="checkbox" />
							I agree to the privacy policy and data processing terms
						</label>
					</fieldset>

					<label for="resume_cover_file">Upload Resume / Cover Letter</label>
					<input id="resume_cover_file" name="resume_upload" type="file" accept=".pdf,.doc,.docx" />

					<label for="pure_cover_file">Upload Cover Letter</label>
					<input id="pure_cover_file" name="cover_letter_upload" type="file" accept=".pdf,.doc,.docx" />

					<label for="desired_salary">Tell us your desired salary</label>
					<input id="desired_salary" name="desired_salary" type="number" />

					<label for="why_text">Tell us why you want to join our organization</label>
					<input id="why_text" name="organization_motivation" type="text" />
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		for (const opt of doc.querySelectorAll("#visa_listbox [role='option']")) {
			opt.addEventListener("click", () => {
				const input = doc.getElementById("visa_combo") as HTMLInputElement | null;
				if (input) input.value = opt.textContent?.trim() ?? "";
				opt.setAttribute("aria-selected", "true");
			});
		}

		const scan = distillDom(doc, url);
		const byId = (id: string) => {
			const found = scan.fields.find((f) => f.id === id);
			if (!found) throw new Error(`Expected field #${id}`);
			return found;
		};

		const howHeardField = byId("how_heard");
		const pronounsField = byId("pronouns_select");
		const visaField = byId("visa_combo");
		const relocateField = byId("relocate_cb");
		const consentField = byId("consent_cb");
		const resumeCoverField = byId("resume_cover_file");
		const pureCoverField = byId("pure_cover_file");
		const salaryField = byId("desired_salary");
		const whyTextField = byId("why_text");

		// All structured controls must NOT be flagged isOpenEnded
		expect(howHeardField.kind).toBe("select");
		expect(howHeardField.isOpenEnded).toBe(false);
		expect(pronounsField.kind).toBe("select");
		expect(pronounsField.isOpenEnded).toBe(false);
		expect(visaField.kind).toBe("combobox");
		expect(visaField.isOpenEnded).toBe(false);
		expect(relocateField.kind).toBe("checkbox");
		expect(relocateField.label).toContain("Additional Information");
		expect(relocateField.isOpenEnded).toBe(false);
		expect(consentField.kind).toBe("checkbox");
		expect(consentField.isOpenEnded).toBe(false);
		expect(resumeCoverField.kind).toBe("file");
		expect(resumeCoverField.isOpenEnded).toBe(false);
		expect(resumeCoverField.fileCategory).toBe("resume");
		expect(pureCoverField.kind).toBe("file");
		expect(pureCoverField.isOpenEnded).toBe(false);
		expect(pureCoverField.fileCategory).toBe("cover_letter");
		expect(salaryField.kind).toBe("number");
		expect(salaryField.isOpenEnded).toBe(false);

		// Single-line text input with open-ended prompt MUST stay isOpenEnded=true
		expect(whyTextField.kind).toBe("text");
		expect(whyTextField.isOpenEnded).toBe(true);

		// Tier 2 canonical alias matching works on structured controls with conversational labels
		const aliasEntries: DictionaryEntry[] = [
			{
				id: "d-referral",
				normalizedLabel: "how did you hear about us",
				keywords: ["how", "hear", "about"],
				answerValue: "Referral",
				fieldType: "select",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "d-company-text",
				normalizedLabel: "organization",
				keywords: ["organization", "company"],
				answerValue: "Acme Corp",
				fieldType: "text",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
		];
		const adapter = domDistiller.detectAdapter(url, doc);
		const referralAliasMatch = matchDictionaryEntries(howHeardField, aliasEntries, adapter);
		expect(referralAliasMatch?.tier).toBe("alias");
		expect(referralAliasMatch?.entry.id).toBe("d-referral");

		// Open-ended single-line text input stays blocked from Tier 2 alias match
		const unvalidatedCompanyAdapter = {
			...adapter,
			resolveCanonicalKey: () => "currentCompany" as const,
		};
		expect(
			matchDictionaryEntries(whyTextField, aliasEntries, unvalidatedCompanyAdapter),
		).toBeNull();

		const profile = CandidateProfileSchema.parse({
			...makeSampleProfile(),
			personal: {
				...makeSampleProfile().personal,
				pronouns: "She/Her",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
				visaStatus: "US Citizen",
				willingToRelocate: true,
			},
			applicationDefaults: {
				referralSource: "LinkedIn",
				salaryExpectation: "185000",
			},
		});

		const result = await fillForm(doc, url, {
			profile,
			resumeFile: {
				fileName: "jane-doe-resume.pdf",
				mimeType: "application/pdf",
				base64Chunks: [btoa("%PDF-1.4 fake")],
			},
			delayRangeMs: [0, 0],
		});

		expect((doc.getElementById("how_heard") as HTMLSelectElement).value).toBe("LinkedIn");
		expect((doc.getElementById("pronouns_select") as HTMLSelectElement).value).toBe("She/Her");
		const visaOutcome = result.outcomes.find((o) => o.selector === "#visa_combo");
		expect(visaOutcome?.status).toBe("filled");
		expect((doc.getElementById("relocate_cb") as HTMLInputElement).checked).toBe(true);
		expect((doc.getElementById("consent_cb") as HTMLInputElement).checked).toBe(false);
		expect((doc.getElementById("desired_salary") as HTMLInputElement).value).toBe("185000");

		const resumeInput = doc.getElementById("resume_cover_file") as HTMLInputElement;
		expect(resumeInput.files?.length).toBe(1);
		expect(resumeInput.files?.[0]?.name).toBe("jane-doe-resume.pdf");

		const pureCoverInput = doc.getElementById("pure_cover_file") as HTMLInputElement;
		expect(pureCoverInput.files?.length ?? 0).toBe(0);

		const consentOutcome = result.outcomes.find((o) => o.selector === "#consent_cb");
		expect(consentOutcome?.status).toBe("unmatched");

		const whyTextOutcome = result.outcomes.find((o) => o.selector === "#why_text");
		expect(whyTextOutcome?.status).toBe("unmatched");
		expect((doc.getElementById("why_text") as HTMLInputElement).value).toBe("");
	});

	test("skips country-unspecified work authorization autofill for non-US candidates across generic, workday, and rippling while preserving explicit US questions", async () => {
		const nonUsProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Lukas",
				lastName: "Weber",
				email: "lukas@example.de",
				country: "Germany",
			},
			workAuthorization: {
				authorizedInUS: false,
				requiresSponsorship: true,
			},
		});

		const usProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Jane",
				lastName: "Doe",
				email: "jane@example.com",
				country: "United States",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
		});

		// Direct resolveProfileValue checks
		expect(
			resolveProfileValue("authorizedInUS", nonUsProfile, null, {
				name: "work_authorization",
				id: "work_authorization",
				label: "Are you legally authorized to work?",
				normalizedLabel: "are you legally authorized to work",
				ariaLabel: "",
				placeholder: "",
				kind: "select",
			}),
		).toBeNull();
		expect(
			resolveProfileValue("authorizedWithoutSponsorship", nonUsProfile, null, {
				name: "work_auth_no_spons",
				id: "work_auth_no_spons",
				label: "Are you legally authorized to work without sponsorship?",
				normalizedLabel: "are you legally authorized to work without sponsorship",
				ariaLabel: "",
				placeholder: "",
				kind: "select",
			}),
		).toBeNull();
		expect(
			resolveProfileValue("authorizedInUS", nonUsProfile, null, {
				name: "work_authorization",
				id: "work_authorization",
				label: "Are you legally authorized to work in the United States?",
				normalizedLabel: "are you legally authorized to work in the united states",
				ariaLabel: "",
				placeholder: "",
				kind: "select",
			}),
		).toBe("No");
		expect(
			resolveProfileValue("authorizedWithoutSponsorship", nonUsProfile, null, {
				name: "work_auth_no_spons",
				id: "work_auth_no_spons",
				label: "Are you legally authorized to work in the United States without sponsorship?",
				normalizedLabel:
					"are you legally authorized to work in the united states without sponsorship",
				ariaLabel: "",
				placeholder: "",
				kind: "select",
			}),
		).toBe("No");

		// End-to-end fillForm across generic, workday, and rippling
		const cases = [
			{
				name: "generic",
				url: "https://careers.example.de/apply",
				html: `
					<form>
						<label for="generic_auth">Are you legally authorized to work?</label>
						<select id="generic_auth" name="work_auth">
							<option value="">Select...</option>
							<option value="Yes">Yes</option>
							<option value="No">No</option>
						</select>
						<label for="generic_auth_no_spons">Are you legally authorized to work without sponsorship?</label>
						<select id="generic_auth_no_spons" name="work_auth_no_spons">
							<option value="">Select...</option>
							<option value="Yes">Yes</option>
							<option value="No">No</option>
						</select>
						<label for="us_auth">Are you legally authorized to work in the United States?</label>
						<select id="us_auth" name="us_work_auth">
							<option value="">Select...</option>
							<option value="Yes">Yes</option>
							<option value="No">No</option>
						</select>
					</form>
				`,
				unspecifiedIds: ["generic_auth", "generic_auth_no_spons"],
				explicitUsId: "us_auth",
			},
			{
				name: "workday",
				url: "https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Berlin/Engineer_R1",
				html: `
					<div data-automation-id="workdayApplication">
						<label for="wd_auth">Work Authorization</label>
						<select id="wd_auth" data-automation-id="workAuthorization">
							<option value="">Select...</option>
							<option value="Yes">Yes</option>
							<option value="No">No</option>
						</select>
						<label for="wd_us_auth">Authorized to work in the United States</label>
						<select id="wd_us_auth" data-automation-id="authorizedToWork">
							<option value="">Select...</option>
							<option value="Yes">Yes</option>
							<option value="No">No</option>
						</select>
					</div>
				`,
				unspecifiedIds: ["wd_auth"],
				explicitUsId: "wd_us_auth",
			},
			{
				name: "rippling",
				url: "https://ats.rippling.com/acme/jobs/12345",
				html: `
					<form data-testid="rippling-ats-form">
						<label for="rip_auth">Work Authorization</label>
						<select id="rip_auth" name="work_authorization">
							<option value="">Select...</option>
							<option value="Yes">Yes</option>
							<option value="No">No</option>
						</select>
						<label for="rip_us_auth">Authorized to work in the U.S.?</label>
						<select id="rip_us_auth" name="work_authorization">
							<option value="">Select...</option>
							<option value="Yes">Yes</option>
							<option value="No">No</option>
						</select>
					</form>
				`,
				unspecifiedIds: ["rip_auth"],
				explicitUsId: "rip_us_auth",
			},
		];

		for (const testCase of cases) {
			const nonUsWin = new Window({ url: testCase.url });
			nonUsWin.document.write(`<html><body>${testCase.html}</body></html>`);
			const nonUsDoc = nonUsWin.document as unknown as Document;
			await fillForm(nonUsDoc, testCase.url, {
				profile: nonUsProfile,
				dictionary: [],
				delayRangeMs: [0, 0],
			});

			for (const id of testCase.unspecifiedIds) {
				const select = nonUsDoc.getElementById(id) as HTMLSelectElement | null;
				expect(select?.value).toBe("");
			}
			const explicitUsSelect = nonUsDoc.getElementById(
				testCase.explicitUsId,
			) as HTMLSelectElement | null;
			expect(explicitUsSelect?.value).toBe("No");
			await nonUsWin.close();

			// US candidate still autofills country-unspecified work authorization
			const usWin = new Window({ url: testCase.url });
			usWin.document.write(`<html><body>${testCase.html}</body></html>`);
			const usDoc = usWin.document as unknown as Document;
			await fillForm(usDoc, testCase.url, {
				profile: usProfile,
				dictionary: [],
				delayRangeMs: [0, 0],
			});

			for (const id of testCase.unspecifiedIds) {
				const select = usDoc.getElementById(id) as HTMLSelectElement | null;
				expect(select?.value).toBe("Yes");
			}
			await usWin.close();
		}
	});

	test("guards requiresSponsorship for non-US candidates and explicit non-US prompts across generic, workday, and rippling", async () => {
		const nonUsProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Lukas",
				lastName: "Weber",
				email: "lukas@example.de",
				country: "Germany",
			},
			workAuthorization: {
				authorizedInUS: false,
				requiresSponsorship: true,
			},
		});

		const usProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Jane",
				lastName: "Doe",
				email: "jane@example.com",
				country: "United States",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
		});

		const emptyCountryProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Alex",
				lastName: "Rivera",
				email: "alex@example.com",
				country: "",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
		});

		// Direct resolveProfileValue checks for requiresSponsorship
		expect(
			resolveProfileValue("requiresSponsorship", nonUsProfile, null, {
				name: "sponsorship",
				id: "sponsorship",
				label: "Will you now or in the future require sponsorship?",
				normalizedLabel: "will you now or in the future require sponsorship",
				ariaLabel: "",
				placeholder: "",
				kind: "select",
			}),
		).toBeNull();
		expect(
			resolveProfileValue("requiresSponsorship", nonUsProfile, null, {
				name: "h1b",
				id: "h1b",
				label: "Will you require H-1B sponsorship?",
				normalizedLabel: "will you require h1b sponsorship",
				ariaLabel: "",
				placeholder: "",
				kind: "select",
			}),
		).toBeNull();
		expect(
			resolveProfileValue("requiresSponsorship", nonUsProfile, null, {
				name: "us_sponsorship",
				id: "us_sponsorship",
				label: "Will you now or in the future require sponsorship to work in the United States?",
				normalizedLabel:
					"will you now or in the future require sponsorship to work in the united states",
				ariaLabel: "",
				placeholder: "",
				kind: "select",
			}),
		).toBe("Yes");
		expect(
			resolveProfileValue("requiresSponsorship", usProfile, null, {
				name: "sponsorship",
				id: "sponsorship",
				label: "Will you now or in the future require sponsorship?",
				normalizedLabel: "will you now or in the future require sponsorship",
				ariaLabel: "",
				placeholder: "",
				kind: "select",
			}),
		).toBe("No");
		expect(
			resolveProfileValue("requiresSponsorship", emptyCountryProfile, null, {
				name: "sponsorship",
				id: "sponsorship",
				label: "Will you now or in the future require sponsorship?",
				normalizedLabel: "will you now or in the future require sponsorship",
				ariaLabel: "",
				placeholder: "",
				kind: "select",
			}),
		).toBe("No");

		// End-to-end fillForm across generic, workday, and rippling
		const cases = [
			{
				name: "generic",
				url: "https://careers.example.co.uk/apply",
				html: `
					<form>
						<label for="spons_unspec">Will you now or in the future require visa sponsorship?</label>
						<select id="spons_unspec" name="sponsorship_unspec">
							<option value="">Select...</option>
							<option value="Yes">Yes</option>
							<option value="No">No</option>
						</select>
						<label for="spons_uk">Will you require visa sponsorship to work in the United Kingdom?</label>
						<select id="spons_uk" name="sponsorship_uk">
							<option value="">Select...</option>
							<option value="Yes">Yes</option>
							<option value="No">No</option>
						</select>
						<label for="spons_ca">Do you require sponsorship to work in Canada?</label>
						<select id="spons_ca" name="sponsorship_ca">
							<option value="">Select...</option>
							<option value="Yes">Yes</option>
							<option value="No">No</option>
						</select>
						<label for="spons_us">Will you require visa sponsorship to work in the United States?</label>
						<select id="spons_us" name="sponsorship_us">
							<option value="">Select...</option>
							<option value="Yes">Yes</option>
							<option value="No">No</option>
						</select>
					</form>
				`,
			},
			{
				name: "workday",
				url: "https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/London/Engineer_R2",
				html: `
					<div data-automation-id="workdayApplication">
						<label for="spons_unspec">Will you require visa sponsorship?</label>
						<select id="spons_unspec" data-automation-id="sponsorship">
							<option value="">Select...</option>
							<option value="Yes">Yes</option>
							<option value="No">No</option>
						</select>
						<label for="spons_uk">Will you require visa sponsorship to work in the UK?</label>
						<select id="spons_uk" data-automation-id="visaSponsorship">
							<option value="">Select...</option>
							<option value="Yes">Yes</option>
							<option value="No">No</option>
						</select>
						<label for="spons_ca">Will you require visa sponsorship to work in Canada?</label>
						<select id="spons_ca" data-automation-id="sponsorship">
							<option value="">Select...</option>
							<option value="Yes">Yes</option>
							<option value="No">No</option>
						</select>
						<label for="spons_us">Will you require US visa sponsorship?</label>
						<select id="spons_us" data-automation-id="visaSponsorship">
							<option value="">Select...</option>
							<option value="Yes">Yes</option>
							<option value="No">No</option>
						</select>
					</div>
				`,
			},
			{
				name: "rippling",
				url: "https://ats.rippling.com/acme/jobs/67890",
				html: `
					<form data-testid="rippling-ats-form">
						<label for="spons_unspec">Will you require sponsorship?</label>
						<select id="spons_unspec" name="requires_sponsorship">
							<option value="">Select...</option>
							<option value="Yes">Yes</option>
							<option value="No">No</option>
						</select>
						<label for="spons_uk">Do you require sponsorship in the United Kingdom?</label>
						<select id="spons_uk" name="requires_sponsorship">
							<option value="">Select...</option>
							<option value="Yes">Yes</option>
							<option value="No">No</option>
						</select>
						<label for="spons_ca">Do you require sponsorship to work in Canada?</label>
						<select id="spons_ca" name="sponsorship">
							<option value="">Select...</option>
							<option value="Yes">Yes</option>
							<option value="No">No</option>
						</select>
						<label for="spons_us">Will you require sponsorship to work in the U.S.?</label>
						<select id="spons_us" name="sponsorship">
							<option value="">Select...</option>
							<option value="Yes">Yes</option>
							<option value="No">No</option>
						</select>
					</form>
				`,
			},
		];

		for (const testCase of cases) {
			// Non-US candidate skips unspecified, UK, and Canada sponsorship prompts, but fills explicit US
			const nonUsWin = new Window({ url: testCase.url });
			nonUsWin.document.write(`<html><body>${testCase.html}</body></html>`);
			const nonUsDoc = nonUsWin.document as unknown as Document;
			await fillForm(nonUsDoc, testCase.url, {
				profile: nonUsProfile,
				dictionary: [],
				delayRangeMs: [0, 0],
			});

			expect((nonUsDoc.getElementById("spons_unspec") as HTMLSelectElement | null)?.value).toBe("");
			expect((nonUsDoc.getElementById("spons_uk") as HTMLSelectElement | null)?.value).toBe("");
			expect((nonUsDoc.getElementById("spons_ca") as HTMLSelectElement | null)?.value).toBe("");
			expect((nonUsDoc.getElementById("spons_us") as HTMLSelectElement | null)?.value).toBe("Yes");
			await nonUsWin.close();

			// US candidate skips explicit UK and Canada sponsorship prompts, while filling unspecified and US
			const usWin = new Window({ url: testCase.url });
			usWin.document.write(`<html><body>${testCase.html}</body></html>`);
			const usDoc = usWin.document as unknown as Document;
			await fillForm(usDoc, testCase.url, {
				profile: usProfile,
				dictionary: [],
				delayRangeMs: [0, 0],
			});

			expect((usDoc.getElementById("spons_unspec") as HTMLSelectElement | null)?.value).toBe("No");
			expect((usDoc.getElementById("spons_uk") as HTMLSelectElement | null)?.value).toBe("");
			expect((usDoc.getElementById("spons_ca") as HTMLSelectElement | null)?.value).toBe("");
			expect((usDoc.getElementById("spons_us") as HTMLSelectElement | null)?.value).toBe("No");
			await usWin.close();
		}
	});
});

describe("canonical profile precedence and hardened Tier-3 dictionary guards", () => {
	function makeField(
		overrides: Partial<Parameters<typeof matchDictionaryEntryWithIndex>[0]>,
	): Parameters<typeof matchDictionaryEntryWithIndex>[0] {
		return {
			fieldId: "f-guard",
			frameId: 0,
			name: "q",
			id: "q",
			automationId: "",
			label: "Question",
			normalizedLabel: "question",
			placeholder: "",
			ariaLabel: "",
			kind: "text",
			required: false,
			maxLength: null,
			options: [],
			currentValue: "",
			selector: "#q",
			isEeo: false,
			isOpenEnded: false,
			filled: false,
			fillSource: "none",
			...overrides,
		};
	}

	const genericEntries: DictionaryEntry[] = [
		{
			id: "gen-address",
			normalizedLabel: "address",
			keywords: ["address"],
			answerValue: "999 Generic St",
			fieldType: "text",
			createdAt: "2026-12-15T00:00:00Z",
			usageCount: 1,
		},
		{
			id: "gen-name",
			normalizedLabel: "name",
			keywords: ["name"],
			answerValue: "Generic Name",
			fieldType: "text",
			createdAt: "2026-12-15T00:00:00Z",
			usageCount: 1,
		},
		{
			id: "gen-country",
			normalizedLabel: "country",
			keywords: ["country"],
			answerValue: "Generic Country",
			fieldType: "text",
			createdAt: "2026-12-15T00:00:00Z",
			usageCount: 1,
		},
		{
			id: "gen-work-auth",
			normalizedLabel: "work authorization",
			keywords: ["work", "authorization"],
			answerValue: "Generic Auth",
			fieldType: "text",
			createdAt: "2026-12-15T00:00:00Z",
			usageCount: 1,
		},
		{
			id: "gen-start-date",
			normalizedLabel: "start date",
			keywords: ["start", "date"],
			answerValue: "2099-01-01",
			fieldType: "text",
			createdAt: "2026-12-15T00:00:00Z",
			usageCount: 1,
		},
	];

	test("blocks plain text dictionary entries from Tier-3 keyword matching structured field kinds while preserving Tier-1 and Tier-2", () => {
		const structuredEntries: DictionaryEntry[] = [
			{
				id: "txt-email",
				normalizedLabel: "contact email info",
				keywords: ["contact", "email", "info"],
				answerValue: "wrong@example.com",
				fieldType: "text",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "txt-tel",
				normalizedLabel: "contact phone info",
				keywords: ["contact", "phone", "info"],
				answerValue: "555-0000",
				fieldType: "text",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "txt-url",
				normalizedLabel: "personal website link",
				keywords: ["personal", "website", "link"],
				answerValue: "https://wrong.example.com",
				fieldType: "text",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "txt-number",
				normalizedLabel: "expected bonus amount",
				keywords: ["expected", "bonus", "amount"],
				answerValue: "10000",
				fieldType: "text",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "txt-date",
				normalizedLabel: "available join date",
				keywords: ["available", "join", "date"],
				answerValue: "2027-01-01",
				fieldType: "text",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "txt-linkedin",
				normalizedLabel: "linkedin",
				keywords: ["linkedin"],
				answerValue: "https://linkedin.com/in/override",
				fieldType: "text",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
		];

		// Tier-3 keyword matches from plain text entries must be blocked for email/tel/url/number/date
		expect(
			matchDictionaryEntries(
				makeField({
					label: "Contact email",
					normalizedLabel: "contact email",
					kind: "email",
				}),
				structuredEntries,
			),
		).toBeNull();
		expect(
			matchDictionaryEntries(
				makeField({
					label: "Contact phone",
					normalizedLabel: "contact phone",
					kind: "tel",
				}),
				structuredEntries,
			),
		).toBeNull();
		expect(
			matchDictionaryEntries(
				makeField({
					label: "Personal website",
					normalizedLabel: "personal website",
					kind: "url",
				}),
				structuredEntries,
			),
		).toBeNull();
		expect(
			matchDictionaryEntries(
				makeField({
					label: "Expected bonus",
					normalizedLabel: "expected bonus",
					kind: "number",
				}),
				structuredEntries,
			),
		).toBeNull();
		expect(
			matchDictionaryEntries(
				makeField({
					label: "Available join",
					normalizedLabel: "available join",
					kind: "date",
				}),
				structuredEntries,
			),
		).toBeNull();

		// Tier-1 exact match still works for text entry on structured kind
		const exactEmail = matchDictionaryEntries(
			makeField({
				label: "Contact Email Info",
				normalizedLabel: "contact email info",
				kind: "email",
			}),
			structuredEntries,
		);
		expect(exactEmail?.tier).toBe("exact");
		expect(exactEmail?.entry.id).toBe("txt-email");

		// Tier-2 alias match still works for text entry on url kind
		const aliasUrl = matchDictionaryEntries(
			makeField({
				id: "linkedin_url",
				name: "linkedin_url",
				label: "LinkedIn Profile URL",
				normalizedLabel: "linkedin profile url",
				kind: "url",
			}),
			structuredEntries,
			greenhouseAdapter,
		);
		expect(aliasUrl?.tier).toBe("alias");
		expect(aliasUrl?.entry.id).toBe("txt-linkedin");
	});

	test("rejects short strict-subset generic entries against longer labels while permitting valid paraphrased custom questions", () => {
		const longerLabels = [
			"Email Address",
			"First Name",
			"Last Name",
			"Company Name",
			"Country Code",
			"Work Authorization Status",
			"Experience Start Date",
		];

		for (const label of longerLabels) {
			const field = makeField({
				label,
				normalizedLabel: label.toLowerCase(),
				kind: "text",
			});
			expect(matchDictionaryEntries(field, genericEntries)).toBeNull();
		}

		// Paraphrased non-canonical custom question whose extra tokens are stop words / NON_DISTINGUISHING_TOKENS still matches
		const customEntries: DictionaryEntry[] = [
			...genericEntries,
			{
				id: "custom-hear",
				normalizedLabel: "how did you hear about us",
				keywords: ["hear", "referral", "source"],
				answerValue: "LinkedIn",
				fieldType: "select",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 2,
			},
		];
		const paraphrasedMatch = matchDictionaryEntries(
			makeField({
				label: "Where did you hear about this role?",
				normalizedLabel: "where did you hear about this role",
				kind: "select",
				options: ["LinkedIn", "Other"],
			}),
			customEntries,
		);
		expect(paraphrasedMatch?.tier).toBe("keyword");
		expect(paraphrasedMatch?.entry.id).toBe("custom-hear");
	});

	test("fills all 7 canonical fields from profile without review warnings when 5 generic Answer Bank entries exist, while preserving Tier-1/Tier-2 overrides and Tier-3 custom question fallback", async () => {
		const url = "https://careers.example.com/jobs/engineer/apply";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<label for="email_addr">Email Address</label>
					<input id="email_addr" name="email" type="email" />

					<label for="first_name">First Name</label>
					<input id="first_name" name="first_name" type="text" />

					<label for="last_name">Last Name</label>
					<input id="last_name" name="last_name" type="text" />

					<label for="company_name">Company Name</label>
					<input id="company_name" name="current_company" type="text" />

					<label for="country_code">Country Code</label>
					<input id="country_code" name="country" type="text" />

					<label for="work_auth_status">Work Authorization Status</label>
					<input id="work_auth_status" name="work_authorization_status" type="text" />

					<label for="exp_start_date">Experience Start Date</label>
					<input id="exp_start_date" name="experience_start_date" type="date" />

					<label for="linkedin_url">LinkedIn Profile URL</label>
					<input id="linkedin_url" name="linkedin_url" type="url" />

					<label for="hear_about">Where did you hear about this role?</label>
					<select id="hear_about" name="custom_discovery_channel">
						<option value="">Select...</option>
						<option value="LinkedIn">LinkedIn</option>
						<option value="Other">Other</option>
					</select>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		const profile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Jane",
				lastName: "Doe",
				fullName: "Jane Doe",
				email: "jane.doe@example.com",
				phone: "+1-555-0100",
				phoneCountryCode: "+1",
				country: "United States",
				linkedinUrl: "https://linkedin.com/in/janedoe",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
				visaStatus: "US Citizen",
			},
			experience: [
				{
					id: "exp-1",
					company: "Acme Corp",
					title: "Senior Engineer",
					startDate: "2022-03-01",
					endDate: "Present",
					current: true,
					description: "Built systems",
				},
			],
		});

		const dictionary: DictionaryEntry[] = [
			...genericEntries,
			{
				id: "tier2-linkedin",
				normalizedLabel: "linkedin url",
				keywords: ["linkedin"],
				answerValue: "https://linkedin.com/in/custom-override",
				fieldType: "text",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 3,
			},
			{
				id: "tier3-hear",
				normalizedLabel: "how did you hear about our opening",
				keywords: ["hear", "opening", "source"],
				answerValue: "LinkedIn",
				fieldType: "select",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 2,
			},
		];

		const result = await fillForm(doc, url, {
			profile,
			dictionary,
			delayRangeMs: [0, 0],
			applyHighlights: false,
			scrollToFirstMissing: false,
		});

		const canonicalExpectations: Array<[string, string]> = [
			["Email Address", "jane.doe@example.com"],
			["First Name", "Jane"],
			["Last Name", "Doe"],
			["Company Name", "Acme Corp"],
			["Country Code", "+1"],
			["Work Authorization Status", "US Citizen"],
			["Experience Start Date", "2022-03-01"],
		];

		for (const [label, expectedValue] of canonicalExpectations) {
			const outcome = result.outcomes.find((o) => o.label === label);
			expect(outcome?.status).toBe("filled");
			expect(outcome?.source).toBe("profile");
			expect(outcome?.matchConfidence).toBe(1.0);
			expect(outcome?.needsReview).toBe(false);
			expect(outcome?.valueApplied).toBe(expectedValue);
		}

		// Tier-2 alias override still beats canonical profile when customQa is enabled
		const linkedinOutcome = result.outcomes.find((o) => o.label === "LinkedIn Profile URL");
		expect(linkedinOutcome?.status).toBe("filled");
		expect(linkedinOutcome?.source).toBe("dictionary");
		expect(linkedinOutcome?.matchTier).toBe("alias");
		expect(linkedinOutcome?.needsReview).toBe(false);
		expect(linkedinOutcome?.valueApplied).toBe("https://linkedin.com/in/custom-override");

		// Paraphrased non-canonical custom question still matches via Tier-3 keyword with needsReview: true
		const hearOutcome = result.outcomes.find(
			(o) => o.label === "Where did you hear about this role?",
		);
		expect(hearOutcome?.status).toBe("filled");
		expect(hearOutcome?.source).toBe("dictionary");
		expect(hearOutcome?.matchTier).toBe("keyword");
		expect(hearOutcome?.needsReview).toBe(true);
		expect(hearOutcome?.valueApplied).toBe("LinkedIn");

		await win.close();
	});

	test("preserves customQa skip accounting for Tier-3-only custom fields when customQa is disabled and still fills canonical profile fields", async () => {
		const url = "https://careers.example.com/jobs/engineer/apply";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<label for="linkedin_url">LinkedIn Profile URL</label>
					<input id="linkedin_url" name="linkedin_url" type="url" />

					<label for="hear_about">Where did you hear about this role?</label>
					<select id="hear_about" name="custom_discovery_channel" required>
						<option value="">Select...</option>
						<option value="LinkedIn">LinkedIn</option>
						<option value="Other">Other</option>
					</select>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		const profile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Jane",
				lastName: "Doe",
				email: "jane.doe@example.com",
				linkedinUrl: "https://linkedin.com/in/janedoe",
			},
		});

		const dictionary: DictionaryEntry[] = [
			{
				id: "tier2-linkedin",
				normalizedLabel: "linkedin url",
				keywords: ["linkedin"],
				answerValue: "https://linkedin.com/in/custom-override",
				fieldType: "text",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 3,
			},
			{
				id: "tier3-hear",
				normalizedLabel: "how did you hear about our opening",
				keywords: ["hear", "opening", "source"],
				answerValue: "LinkedIn",
				fieldType: "select",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 2,
			},
		];

		const result = await fillForm(doc, url, {
			profile,
			dictionary,
			enabledCategories: {
				contactPersonal: true,
				experienceEducation: true,
				documents: true,
				workAuthEeo: true,
				customQa: false,
			},
			delayRangeMs: [0, 0],
			applyHighlights: false,
			scrollToFirstMissing: false,
		});

		// LinkedIn falls back to canonical profile when customQa is disabled
		const linkedinOutcome = result.outcomes.find((o) => o.label === "LinkedIn Profile URL");
		expect(linkedinOutcome?.status).toBe("filled");
		expect(linkedinOutcome?.source).toBe("profile");
		expect(linkedinOutcome?.valueApplied).toBe("https://linkedin.com/in/janedoe");

		// Custom question with no profile value is skipped by category and excluded from missingFields
		const hearOutcome = result.outcomes.find(
			(o) => o.label === "Where did you hear about this role?",
		);
		expect(hearOutcome?.status).toBe("skipped");
		expect(hearOutcome?.source).toBe("none");
		expect(result.missingFields).toHaveLength(0);

		await win.close();
	});
});

describe("Checkbox legend context, required isolation, disabled guards, consent guards, and EEO skip logic", () => {
	test("preserves fieldset legend context on checkboxes without colliding on generic labels or bleeding required markers", async () => {
		const url = "https://careers.example.com/apply";
		const win = new Window({ url });
		win.document.write(`
			<html>
			<head>
				<style>
					legend.css-required::after { content: " *"; }
				</style>
			</head>
			<body>
				<form>
					<fieldset class="field">
						<legend class="required css-required">Languages spoken *</legend>
						<label><input id="lang_spanish" type="checkbox" value="Spanish" /> Spanish</label>
						<label><input id="lang_other" type="checkbox" value="Other" /> Other</label>
					</fieldset>
					<fieldset class="field">
						<legend>Tools used</legend>
						<label><input id="tool_other" type="checkbox" value="Other" /> Other</label>
					</fieldset>
					<div class="field">
						<label class="required"><input id="consent_req" type="checkbox" required /> I agree to data processing. *</label>
						<label><input id="newsletter_opt" type="checkbox" /> Subscribe to updates</label>
					</div>
				</form>
			</body>
			</html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;

		const summary = distillDom(doc, url);
		const langSpanish = summary.fields.find((f) => f.id === "lang_spanish");
		const langOther = summary.fields.find((f) => f.id === "lang_other");
		const toolOther = summary.fields.find((f) => f.id === "tool_other");
		const consentReq = summary.fields.find((f) => f.id === "consent_req");
		const newsletterOpt = summary.fields.find((f) => f.id === "newsletter_opt");

		expect(langSpanish?.label).toBe("Languages spoken *: Spanish");
		expect(langSpanish?.normalizedLabel).toBe("languages spoken spanish");
		expect(langOther?.label).toBe("Languages spoken *: Other");
		expect(toolOther?.label).toBe("Tools used: Other");
		expect(langOther?.normalizedLabel).not.toBe(toolOther?.normalizedLabel);

		// Required markers on <legend> or sibling checkbox labels must not bleed onto optional siblings
		expect(langSpanish?.required).toBe(false);
		expect(langOther?.required).toBe(false);
		expect(toolOther?.required).toBe(false);
		expect(consentReq?.required).toBe(true);
		expect(newsletterOpt?.required).toBe(false);

		await win.close();
	});

	test("excludes disabled fieldsets and aria-disabled checkboxes from distillDom and blocks fillCheckboxControl", async () => {
		const url = "https://careers.example.com/apply";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<fieldset disabled>
						<legend>Disabled section</legend>
						<label><input id="fs_disabled_cb" type="checkbox" value="yes" /> Disabled fieldset option</label>
						<div id="fs_disabled_aria" role="checkbox" aria-checked="false" aria-label="Disabled fieldset ARIA"></div>
					</fieldset>
					<div id="aria_disabled_cb" role="checkbox" aria-checked="false" aria-disabled="true" aria-label="ARIA disabled option"></div>
					<div id="aria_enabled_cb" role="checkbox" aria-checked="false" aria-label="ARIA enabled option"></div>
				</form>
			</body></html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;

		const ariaEnabled = doc.getElementById("aria_enabled_cb") as HTMLElement;
		const ariaDisabled = doc.getElementById("aria_disabled_cb") as HTMLElement;
		const fsDisabledCb = doc.getElementById("fs_disabled_cb") as HTMLInputElement;
		const fsDisabledAria = doc.getElementById("fs_disabled_aria") as HTMLElement;

		let disabledClicks = 0;
		for (const el of [ariaDisabled, fsDisabledCb, fsDisabledAria]) {
			el.addEventListener("click", () => {
				disabledClicks += 1;
			});
		}
		ariaEnabled.addEventListener("click", () => {
			ariaEnabled.setAttribute(
				"aria-checked",
				ariaEnabled.getAttribute("aria-checked") === "true" ? "false" : "true",
			);
		});

		const summary = distillDom(doc, url);
		const ids = summary.fields.map((f) => f.id);
		expect(ids).toEqual(["aria_enabled_cb"]);

		expect(fillCheckboxControl(fsDisabledCb, "true", { doc })).toEqual({
			verified: false,
			resolvedIntent: null,
			isYesNoGroup: false,
		});
		expect(fillCheckboxControl(fsDisabledAria, "true", { doc })).toEqual({
			verified: false,
			resolvedIntent: null,
			isYesNoGroup: false,
		});
		expect(fillCheckboxControl(ariaDisabled, "true", { doc })).toEqual({
			verified: false,
			resolvedIntent: null,
			isYesNoGroup: false,
		});
		expect(disabledClicks).toBe(0);
		expect(fsDisabledCb.checked).toBe(false);
		expect(ariaDisabled.getAttribute("aria-checked")).toBe("false");

		expect(fillCheckboxControl(ariaEnabled, "true", { doc })).toEqual({
			verified: true,
			resolvedIntent: true,
			isYesNoGroup: false,
		});
		expect(ariaEnabled.getAttribute("aria-checked")).toBe("true");

		await win.close();
	});

	test("blocks legal and consent checkboxes mentioning work authorization or sponsorship in genericAdapter, validateCanonicalKeyForField, and Tier 3 dictionaryMatcher", () => {
		const consentWorkAuthField = {
			fieldId: "f-0-1",
			frameId: 0,
			name: "consent_sponsorship",
			id: "consent_sponsorship",
			automationId: "",
			label:
				"I certify and agree that my work authorization and sponsorship answers are true and accurate.",
			normalizedLabel:
				"i certify and agree that my work authorization and sponsorship answers are true and accurate",
			placeholder: "",
			ariaLabel: "",
			kind: "checkbox" as const,
			required: true,
			maxLength: null,
			options: [],
			currentValue: "",
			selector: "#consent_sponsorship",
			isEeo: false,
			isOpenEnded: false,
			filled: false,
			fillSource: "none" as const,
		};

		const privacyConsentField = {
			...consentWorkAuthField,
			fieldId: "f-0-2",
			name: "privacy_consent",
			id: "privacy_consent",
			label: "I agree to allow processing of my application data and Privacy Policy.",
			normalizedLabel: "i agree to allow processing of my application data and privacy policy",
			selector: "#privacy_consent",
		};

		const legitimateWorkAuthCheckbox = {
			...consentWorkAuthField,
			fieldId: "f-0-3",
			name: "authorized_in_us",
			id: "authorized_in_us",
			label: "Legally authorized to work in the US",
			normalizedLabel: "legally authorized to work in the us",
			selector: "#authorized_in_us",
		};

		expect(isLegalOrConsentCheckboxField(consentWorkAuthField)).toBe(true);
		expect(isLegalOrConsentCheckboxField(privacyConsentField)).toBe(true);
		expect(isLegalOrConsentCheckboxField(legitimateWorkAuthCheckbox)).toBe(false);

		expect(genericAdapter.resolveCanonicalKey(consentWorkAuthField)).toBeNull();
		expect(genericAdapter.resolveCanonicalKey(privacyConsentField)).toBeNull();
		expect(validateCanonicalKeyForField("authorizedInUS", consentWorkAuthField)).toBeNull();
		expect(validateCanonicalKeyForField("requiresSponsorship", consentWorkAuthField)).toBeNull();
		expect(genericAdapter.resolveCanonicalKey(legitimateWorkAuthCheckbox)).toBe("authorizedInUS");

		const entries: DictionaryEntry[] = [
			{
				id: "cb-work-auth",
				normalizedLabel: "work authorization sponsorship",
				keywords: ["work", "authorization", "sponsorship", "application", "data"],
				answerValue: "true",
				fieldType: "checkbox",
				createdAt: "2026-12-15T00:00:00Z",
				usageCount: 1,
			},
		];

		expect(matchDictionaryEntries(consentWorkAuthField, entries, genericAdapter)).toBeNull();
		expect(matchDictionaryEntries(privacyConsentField, entries, genericAdapter)).toBeNull();
	});

	test("records skipped instead of needs_manual for unselected canonical EEO checkbox options in fillForm", async () => {
		const url = "https://careers.example.com/apply";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<fieldset>
						<legend>Race / Ethnicity</legend>
						<label><input id="race_white" type="checkbox" value="White" /> White</label>
						<label><input id="race_asian" type="checkbox" value="Asian" /> Asian</label>
						<label><input id="race_other" type="checkbox" value="Other" /> Other</label>
					</fieldset>
				</form>
			</body></html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;

		const profile = CandidateProfileSchema.parse({
			eeo: {
				raceEthnicity: "White",
			},
		});

		const result = await fillForm(doc, url, {
			profile,
			delayRangeMs: [0, 0],
			applyHighlights: false,
			scrollToFirstMissing: false,
		});

		const whiteEl = doc.getElementById("race_white") as HTMLInputElement;
		const asianEl = doc.getElementById("race_asian") as HTMLInputElement;
		const otherEl = doc.getElementById("race_other") as HTMLInputElement;

		expect(whiteEl.checked).toBe(true);
		expect(asianEl.checked).toBe(false);
		expect(otherEl.checked).toBe(false);

		const whiteOutcome = result.outcomes.find((o) => o.selector === "#race_white");
		const asianOutcome = result.outcomes.find((o) => o.selector === "#race_asian");
		const otherOutcome = result.outcomes.find((o) => o.selector === "#race_other");

		expect(whiteOutcome?.status).toBe("filled");
		expect(asianOutcome?.status).toBe("skipped");
		expect(otherOutcome?.status).toBe("skipped");
		expect(result.outcomes.some((o) => o.status === "needs_manual")).toBe(false);
		expect(result.completionStatus).toBe("complete");

		await win.close();
	});
});

describe("dictionaryMatcher exact fieldType and recency preference across Tiers 1-3", () => {
	function makeField(
		overrides: Partial<Parameters<typeof matchDictionaryEntryWithIndex>[0]>,
	): Parameters<typeof matchDictionaryEntryWithIndex>[0] {
		return {
			fieldId: "f-pref",
			frameId: 0,
			name: "q",
			id: "q",
			automationId: "",
			label: "",
			normalizedLabel: "",
			placeholder: "",
			ariaLabel: "",
			kind: "text",
			required: false,
			maxLength: null,
			options: [],
			currentValue: "",
			selector: "#q",
			isEeo: false,
			isOpenEnded: false,
			filled: false,
			fillSource: "none",
			...overrides,
		};
	}

	test("Tier 1 prefers exact fieldType over earlier cross-type entries across combobox/select/radio, text/textarea, and boolean select/checkbox pairs", () => {
		const choiceEntries: DictionaryEntry[] = [
			{
				id: "choice-combobox",
				normalizedLabel: "work arrangement",
				keywords: ["work", "arrangement"],
				answerValue: "Hybrid",
				fieldType: "combobox",
				createdAt: "2026-12-10T00:00:00Z",
				updatedAt: "2026-12-20T00:00:00Z",
				usageCount: 3,
			},
			{
				id: "choice-select",
				normalizedLabel: "work arrangement",
				keywords: ["work", "arrangement"],
				answerValue: "Remote",
				fieldType: "select",
				createdAt: "2026-12-01T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "choice-radio",
				normalizedLabel: "work arrangement",
				keywords: ["work", "arrangement"],
				answerValue: "On-site",
				fieldType: "radio",
				createdAt: "2026-12-02T00:00:00Z",
				usageCount: 1,
			},
		];

		const choiceIndex = createDictionaryIndex(choiceEntries);
		const selectField = makeField({
			label: "Work Arrangement",
			normalizedLabel: "work arrangement",
			kind: "select",
		});
		const comboboxField = makeField({
			label: "Work Arrangement",
			normalizedLabel: "work arrangement",
			kind: "combobox",
		});
		const radioField = makeField({
			label: "Work Arrangement",
			normalizedLabel: "work arrangement",
			kind: "radio",
		});

		expect(matchDictionaryEntryWithIndex(selectField, choiceIndex)?.entry.id).toBe("choice-select");
		expect(matchDictionaryEntries(selectField, choiceEntries)?.entry.id).toBe("choice-select");
		expect(matchDictionaryEntryWithIndex(comboboxField, choiceIndex)?.entry.id).toBe(
			"choice-combobox",
		);
		expect(matchDictionaryEntryWithIndex(radioField, choiceIndex)?.entry.id).toBe("choice-radio");

		// When no exact radio entry exists, cross-type fallback breaks ties by recency
		const noRadioEntries = choiceEntries.slice(0, 2);
		expect(matchDictionaryEntries(radioField, noRadioEntries)?.entry.id).toBe("choice-combobox");

		// text <-> textarea pair: exact type wins regardless of array order or newer cross-type entry
		const textEntries: DictionaryEntry[] = [
			{
				id: "bio-text",
				normalizedLabel: "professional summary",
				keywords: ["professional", "summary"],
				answerValue: "Short summary",
				fieldType: "text",
				createdAt: "2026-12-20T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "bio-textarea",
				normalizedLabel: "professional summary",
				keywords: ["professional", "summary"],
				answerValue: "Long multi-paragraph summary",
				fieldType: "textarea",
				createdAt: "2026-12-01T00:00:00Z",
				usageCount: 1,
			},
		];
		const textIndex = createDictionaryIndex(textEntries);
		expect(
			matchDictionaryEntryWithIndex(
				makeField({
					label: "Professional Summary",
					normalizedLabel: "professional summary",
					kind: "textarea",
				}),
				textIndex,
			)?.entry.id,
		).toBe("bio-textarea");
		expect(
			matchDictionaryEntryWithIndex(
				makeField({
					label: "Professional Summary",
					normalizedLabel: "professional summary",
					kind: "text",
				}),
				textIndex,
			)?.entry.id,
		).toBe("bio-text");

		// boolean select <-> checkbox pair
		const boolEntries: DictionaryEntry[] = [
			{
				id: "auth-select",
				normalizedLabel: "willing to relocate",
				keywords: ["willing", "relocate"],
				answerValue: "Yes",
				fieldType: "select",
				createdAt: "2026-12-20T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "auth-checkbox",
				normalizedLabel: "willing to relocate",
				keywords: ["willing", "relocate"],
				answerValue: "false",
				fieldType: "checkbox",
				createdAt: "2026-12-01T00:00:00Z",
				usageCount: 1,
			},
		];
		const boolIndex = createDictionaryIndex(boolEntries);
		expect(
			matchDictionaryEntryWithIndex(
				makeField({
					label: "Willing to relocate",
					normalizedLabel: "willing to relocate",
					kind: "checkbox",
				}),
				boolIndex,
			)?.entry.id,
		).toBe("auth-checkbox");
		expect(
			matchDictionaryEntryWithIndex(
				makeField({
					label: "Willing to relocate",
					normalizedLabel: "willing to relocate",
					kind: "select",
				}),
				boolIndex,
			)?.entry.id,
		).toBe("auth-select");
	});

	test("upsertDictionaryEntry in-place updates are never shadowed by earlier cross-type entries in matcher or fillForm", async () => {
		let entries: DictionaryEntry[] = [];
		entries = upsertDictionaryEntry(
			entries,
			{ label: "Preferred Office", answerValue: "New York", fieldType: "select" },
			{ now: "2026-12-10T00:00:00Z" },
		).entries;
		entries = upsertDictionaryEntry(
			entries,
			{ label: "Preferred Office", answerValue: "San Francisco", fieldType: "combobox" },
			{ now: "2026-12-11T00:00:00Z" },
		).entries;
		entries = upsertDictionaryEntry(
			entries,
			{ label: "Preferred Office", answerValue: "Austin", fieldType: "select" },
			{ now: "2026-12-12T00:00:00Z" },
		).entries;

		// Confirm combobox entry remained at index 0 while select entry updated in place at index 1
		expect(entries[0]?.fieldType).toBe("combobox");
		expect(entries[1]?.fieldType).toBe("select");
		expect(entries[1]?.answerValue).toBe("Austin");

		const selectField = makeField({
			label: "Preferred Office",
			normalizedLabel: "preferred office",
			kind: "select",
		});
		const match = matchDictionaryEntries(selectField, entries);
		expect(match?.tier).toBe("exact");
		expect(match?.entry.fieldType).toBe("select");
		expect(match?.entry.answerValue).toBe("Austin");

		const url = "https://boards.greenhouse.io/acme/jobs/12345";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<label for="office">Preferred Office</label>
					<select id="office" name="office">
						<option value="">Select...</option>
						<option value="sf">San Francisco</option>
						<option value="aus">Austin</option>
						<option value="ny">New York</option>
					</select>
				</form>
			</body></html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;

		const result = await fillForm(doc, url, {
			profile: CandidateProfileSchema.parse({}),
			dictionary: entries,
			delayRangeMs: [0, 0],
			applyHighlights: false,
			scrollToFirstMissing: false,
		});

		const selectEl = doc.getElementById("office") as HTMLSelectElement;
		expect(selectEl.value).toBe("aus");
		const outcome = result.outcomes.find((o) => o.selector === "#office");
		expect(outcome?.status).toBe("filled");
		expect(outcome?.source).toBe("dictionary");
		expect(outcome?.needsReview).toBe(false);

		await win.close();
	});

	test("Tier 2 canonical alias matching prefers exact fieldType, then recency (including url/email/tel cross-type kinds), then array order", () => {
		// Exact fieldType beats earlier cross-type alias match on remotePreference
		const remoteEntries: DictionaryEntry[] = [
			{
				id: "remote-combobox",
				normalizedLabel: "work mode",
				keywords: ["work", "mode"],
				answerValue: "Hybrid",
				fieldType: "combobox",
				createdAt: "2026-12-20T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "remote-select",
				normalizedLabel: "remote preference",
				keywords: ["remote", "preference"],
				answerValue: "Remote",
				fieldType: "select",
				createdAt: "2026-12-01T00:00:00Z",
				usageCount: 1,
			},
		];
		const remoteField = makeField({
			id: "remote_pref",
			name: "remote_pref",
			label: "Work Preference",
			normalizedLabel: "work preference",
			kind: "select",
		});
		const remoteMatch = matchDictionaryEntries(remoteField, remoteEntries, ashbyAdapter);
		expect(remoteMatch?.tier).toBe("alias");
		expect(remoteMatch?.entry.id).toBe("remote-select");

		// Cross-type-only field kind (url) breaks ties by recency (updatedAt ?? createdAt), then array order
		const urlEntries: DictionaryEntry[] = [
			{
				id: "linkedin-older",
				normalizedLabel: "linkedin profile",
				keywords: ["linkedin"],
				answerValue: "https://linkedin.com/in/older",
				fieldType: "text",
				createdAt: "2026-12-01T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "linkedin-newer",
				normalizedLabel: "linkedin",
				keywords: ["linkedin"],
				answerValue: "https://linkedin.com/in/newer",
				fieldType: "text",
				createdAt: "2026-12-01T00:00:00Z",
				updatedAt: "2026-12-18T00:00:00Z",
				usageCount: 1,
			},
		];
		const linkedinField = makeField({
			id: "linkedin_url",
			name: "linkedin_url",
			label: "LinkedIn Profile URL",
			normalizedLabel: "linkedin profile url",
			kind: "url",
		});
		const urlMatch = matchDictionaryEntries(linkedinField, urlEntries, greenhouseAdapter);
		expect(urlMatch?.tier).toBe("alias");
		expect(urlMatch?.entry.id).toBe("linkedin-newer");
	});

	test("Tier 3 keyword matching breaks equal-score ties by exact fieldType, then recency, then array order, while preserving higher scores", () => {
		const field = makeField({
			label: "Preferred regional office",
			normalizedLabel: "preferred regional office",
			kind: "select",
		});

		// Equal score: combobox at index 0 (newer) vs select at index 1 (older) -> exact select wins
		const exactTieEntries: DictionaryEntry[] = [
			{
				id: "kw-combobox",
				normalizedLabel: "regional preferred office",
				keywords: ["preferred", "regional", "office"],
				answerValue: "Seattle",
				fieldType: "combobox",
				createdAt: "2026-12-20T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "kw-select",
				normalizedLabel: "office preferred regional",
				keywords: ["preferred", "regional", "office"],
				answerValue: "Austin",
				fieldType: "select",
				createdAt: "2026-12-01T00:00:00Z",
				usageCount: 1,
			},
		];
		const exactTieMatch = matchDictionaryEntries(field, exactTieEntries);
		expect(exactTieMatch?.tier).toBe("keyword");
		expect(exactTieMatch?.entry.id).toBe("kw-select");

		// Equal score + both exact type -> newer updatedAt wins over earlier index
		const recencyTieEntries: DictionaryEntry[] = [
			{
				id: "kw-select-older",
				normalizedLabel: "regional preferred office",
				keywords: ["preferred", "regional", "office"],
				answerValue: "Seattle",
				fieldType: "select",
				createdAt: "2026-12-01T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "kw-select-newer",
				normalizedLabel: "office preferred regional",
				keywords: ["preferred", "regional", "office"],
				answerValue: "Denver",
				fieldType: "select",
				createdAt: "2026-12-01T00:00:00Z",
				updatedAt: "2026-12-19T00:00:00Z",
				usageCount: 1,
			},
		];
		const recencyTieMatch = matchDictionaryEntries(field, recencyTieEntries);
		expect(recencyTieMatch?.tier).toBe("keyword");
		expect(recencyTieMatch?.entry.id).toBe("kw-select-newer");

		// Strictly higher score still wins over lower-scoring exact-type entry
		const scoreBeatsTypeEntries: DictionaryEntry[] = [
			{
				id: "kw-select-lower-score",
				normalizedLabel: "preferred regional office campus building",
				keywords: ["preferred", "regional", "office", "campus", "building"],
				answerValue: "Austin",
				fieldType: "select",
				createdAt: "2026-12-20T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "kw-combobox-higher-score",
				normalizedLabel: "preferred regional office",
				keywords: ["preferred", "regional", "office", "hub"],
				answerValue: "Seattle",
				fieldType: "combobox",
				createdAt: "2026-12-01T00:00:00Z",
				usageCount: 1,
			},
		];
		const nonExactLabelField = makeField({
			label: "Preferred regional office hub",
			normalizedLabel: "preferred regional office hub",
			kind: "select",
		});
		const higherScoreMatch = matchDictionaryEntries(nonExactLabelField, scoreBeatsTypeEntries);
		expect(higherScoreMatch?.tier).toBe("keyword");
		expect(higherScoreMatch?.entry.id).toBe("kw-combobox-higher-score");

		// Boolean select vs checkbox in Tier 3 equal-score tie
		const boolTier3Entries: DictionaryEntry[] = [
			{
				id: "kw-bool-select",
				normalizedLabel: "require visa sponsorship",
				keywords: ["require", "visa", "sponsorship"],
				answerValue: "No",
				fieldType: "select",
				createdAt: "2026-12-20T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "kw-bool-checkbox",
				normalizedLabel: "require visa sponsorship",
				keywords: ["require", "visa", "sponsorship"],
				answerValue: "false",
				fieldType: "checkbox",
				createdAt: "2026-12-01T00:00:00Z",
				usageCount: 1,
			},
		];
		const checkboxTier3Field = makeField({
			label: "Will you require visa sponsorship?",
			normalizedLabel: "will you require visa sponsorship",
			kind: "checkbox",
		});
		const boolTier3Match = matchDictionaryEntries(checkboxTier3Field, boolTier3Entries);
		expect(boolTier3Match?.tier).toBe("keyword");
		expect(boolTier3Match?.entry.id).toBe("kw-bool-checkbox");
	});

	test("treats missing or invalid timestamps as -Infinity so valid timestamps win and equal/invalid timestamps preserve array order", () => {
		const emailField = makeField({
			label: "Work Contact",
			normalizedLabel: "work contact",
			kind: "email",
		});

		// Invalid timestamps at index 0 lose to valid timestamp at index 1
		const invalidVsValid: DictionaryEntry[] = [
			{
				id: "invalid-ts",
				normalizedLabel: "work contact",
				keywords: ["work", "contact"],
				answerValue: "old@example.com",
				fieldType: "text",
				createdAt: "not-a-date",
				updatedAt: "also-invalid",
				usageCount: 1,
			},
			{
				id: "valid-ts",
				normalizedLabel: "work contact",
				keywords: ["work", "contact"],
				answerValue: "valid@example.com",
				fieldType: "text",
				createdAt: "2026-01-01T00:00:00Z",
				usageCount: 1,
			},
		];
		expect(matchDictionaryEntries(emailField, invalidVsValid)?.entry.id).toBe("valid-ts");

		// Invalid updatedAt falls back to valid createdAt
		const fallbackToCreatedAt: DictionaryEntry[] = [
			{
				id: "older-valid",
				normalizedLabel: "work contact",
				keywords: ["work", "contact"],
				answerValue: "older@example.com",
				fieldType: "text",
				createdAt: "2026-01-01T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "newer-created-invalid-updated",
				normalizedLabel: "work contact",
				keywords: ["work", "contact"],
				answerValue: "newer@example.com",
				fieldType: "text",
				createdAt: "2026-06-01T00:00:00Z",
				updatedAt: "invalid-date",
				usageCount: 1,
			},
		];
		expect(matchDictionaryEntries(emailField, fallbackToCreatedAt)?.entry.id).toBe(
			"newer-created-invalid-updated",
		);

		// Two invalid timestamps keep deterministic array order (index 0 wins)
		const bothInvalid: DictionaryEntry[] = [
			{
				id: "invalid-first",
				normalizedLabel: "work contact",
				keywords: ["work", "contact"],
				answerValue: "first@example.com",
				fieldType: "text",
				createdAt: "",
				usageCount: 1,
			},
			{
				id: "invalid-second",
				normalizedLabel: "work contact",
				keywords: ["work", "contact"],
				answerValue: "second@example.com",
				fieldType: "text",
				createdAt: "not-a-date",
				usageCount: 1,
			},
		];
		expect(matchDictionaryEntries(emailField, bothInvalid)?.entry.id).toBe("invalid-first");
	});
});

describe("Fieldset legend asterisk detection for native and ARIA radio groups", () => {
	test("detects literal * in single-group fieldset legend for native and ARIA radio groups while preserving aria-label precedence", async () => {
		const url = "https://apply.workable.com/example/j/12345/apply/";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<fieldset class="field" role="radiogroup" aria-label="I acknowledge the application statements">
						<legend>I acknowledge that the facts contained in this application are true and complete. *</legend>
						<label><input type="radio" name="acknowledge_statements" value="YES" /> YES</label>
						<label><input type="radio" name="acknowledge_statements" value="NO" /> NO</label>
					</fieldset>

					<fieldset class="field" role="radiogroup" aria-label="Preferred contact method">
						<legend>Preferred contact method</legend>
						<label><input type="radio" name="contact_pref" value="Email" /> Email</label>
						<label><input type="radio" name="contact_pref" value="Phone" /> Phone</label>
					</fieldset>

					<fieldset id="aria_req_fs" class="field" role="radiogroup" aria-label="Accept terms">
						<legend>Accept terms <span aria-hidden="true">*</span></legend>
						<div role="radio" aria-checked="false">Yes</div>
						<div role="radio" aria-checked="false">No</div>
					</fieldset>

					<fieldset class="field">
						<legend>Relocation willingness *</legend>
						<div id="aria_nested_req" role="radiogroup" aria-label="Relocation willingness">
							<div role="radio" aria-checked="false">Yes</div>
							<div role="radio" aria-checked="false">No</div>
						</div>
					</fieldset>

					<fieldset id="aria_opt_fs" class="field" role="radiogroup" aria-label="Newsletter frequency">
						<legend>Newsletter frequency</legend>
						<div role="radio" aria-checked="false">Weekly</div>
						<div role="radio" aria-checked="false">Monthly</div>
					</fieldset>
				</form>
			</body></html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;

		const summary = distillDom(doc, url);
		const nativeReq = summary.fields.find((f) => f.name === "acknowledge_statements");
		const nativeOpt = summary.fields.find((f) => f.name === "contact_pref");
		const ariaReq = summary.fields.find((f) => f.id === "aria_req_fs");
		const ariaNestedReq = summary.fields.find((f) => f.id === "aria_nested_req");
		const ariaOpt = summary.fields.find((f) => f.id === "aria_opt_fs");

		expect(nativeReq?.kind).toBe("radio");
		expect(nativeReq?.label).toBe("I acknowledge the application statements");
		expect(nativeReq?.required).toBe(true);

		expect(nativeOpt?.kind).toBe("radio");
		expect(nativeOpt?.label).toBe("Preferred contact method");
		expect(nativeOpt?.required).toBe(false);

		expect(ariaReq?.kind).toBe("radio");
		expect(ariaReq?.label).toBe("Accept terms");
		expect(ariaReq?.required).toBe(true);

		expect(ariaNestedReq?.kind).toBe("radio");
		expect(ariaNestedReq?.label).toBe("Relocation willingness");
		expect(ariaNestedReq?.required).toBe(true);

		expect(ariaOpt?.kind).toBe("radio");
		expect(ariaOpt?.label).toBe("Newsletter frequency");
		expect(ariaOpt?.required).toBe(false);

		await win.close();
	});

	test("does not bleed legend * from multi-control fieldsets, sibling wrapper labels, or onto isolated checkboxes", async () => {
		const url = "https://careers.example.com/apply";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<fieldset class="section">
						<legend>Additional Details *</legend>
						<div class="field">
							<label for="req_note">Required note *</label>
							<input id="req_note" name="req_note" type="text" required />
						</div>
						<div role="radiogroup" aria-label="Optional referral source">
							<label><input type="radio" name="referral_source" value="Friend" /> Friend</label>
							<label><input type="radio" name="referral_source" value="Board" /> Board</label>
						</div>
						<div id="aria_section_opt" role="radiogroup" aria-label="Optional shift preference">
							<div role="radio" aria-checked="false">Day</div>
							<div role="radio" aria-checked="false">Night</div>
						</div>
					</fieldset>

					<div class="field">
						<label for="sibling_req">Sibling required text *</label>
						<input id="sibling_req" type="text" required />
						<div role="radiogroup" aria-label="Optional newsletter">
							<label><input type="radio" name="opt_news" value="Yes" /> Yes</label>
							<label><input type="radio" name="opt_news" value="No" /> No</label>
						</div>
					</div>

					<fieldset class="field">
						<legend>Languages spoken *</legend>
						<label><input id="cb_spanish" type="checkbox" value="Spanish" /> Spanish</label>
						<label><input id="cb_french" type="checkbox" value="French" /> French</label>
					</fieldset>
				</form>
			</body></html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;

		const summary = distillDom(doc, url);
		const referralRadio = summary.fields.find((f) => f.name === "referral_source");
		const ariaSectionOpt = summary.fields.find((f) => f.id === "aria_section_opt");
		const siblingOptRadio = summary.fields.find((f) => f.name === "opt_news");
		const cbSpanish = summary.fields.find((f) => f.id === "cb_spanish");
		const cbFrench = summary.fields.find((f) => f.id === "cb_french");

		expect(referralRadio?.required).toBe(false);
		expect(ariaSectionOpt?.required).toBe(false);
		expect(siblingOptRadio?.required).toBe(false);
		expect(cbSpanish?.required).toBe(false);
		expect(cbFrench?.required).toBe(false);

		await win.close();
	});
});

describe("MutationObserver conditional rescan wait", () => {
	test("runs distillDom only once during an idle rescan pass when filling a select produces no DOM mutations", async () => {
		const url = "https://boards.greenhouse.io/acmegames/jobs/idle-rescan";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form id="idle-form">
					<label for="first_name">First Name</label>
					<input id="first_name" name="first_name" type="text" />

					<label for="work_auth">Are you authorized to work in the US?</label>
					<select id="work_auth" name="work_auth">
						<option value="">Select...</option>
						<option value="yes">Yes</option>
						<option value="no">No</option>
					</select>
				</form>
			</body></html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;

		const spy = spyOn(domDistiller, "distillDom");
		try {
			const result = await fillForm(doc, url, {
				profile: makeSampleProfile(),
				delayRangeMs: [0, 0],
				rescanTimeoutMs: 350,
			});

			expect(result.cancelled).toBe(false);
			expect((doc.getElementById("work_auth") as HTMLSelectElement).value).toBe("yes");
			// 1 initial scan + 1 post-pass rescan check + 1 post-fill audit (no 25ms polling)
			expect(spy).toHaveBeenCalledTimes(3);
		} finally {
			spy.mockRestore();
			await win.close();
		}
	});

	test("detects and fills async conditional fields revealed via attribute changes (hidden and disabled)", async () => {
		const url = "https://boards.greenhouse.io/acmegames/jobs/attr-unhide";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form id="attr-form">
					<label for="work_auth">Are you authorized to work in the US?</label>
					<select id="work_auth" name="work_auth">
						<option value="">Select...</option>
						<option value="yes">Yes</option>
						<option value="no">No</option>
					</select>

					<div id="hidden-block" hidden>
						<label for="cond_email">Email Address</label>
						<input id="cond_email" name="email" type="email" />
					</div>

					<label for="cond_phone">Phone Number</label>
					<input id="cond_phone" name="phone" type="tel" disabled />
				</form>
			</body></html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;
		const select = doc.getElementById("work_auth") as HTMLSelectElement;

		select.addEventListener("change", () => {
			if (select.value !== "yes") return;
			setTimeout(() => {
				doc.getElementById("hidden-block")?.removeAttribute("hidden");
			}, 50);
			setTimeout(() => {
				doc.getElementById("cond_phone")?.removeAttribute("disabled");
			}, 80);
		});

		const result = await fillForm(doc, url, {
			profile: makeSampleProfile(),
			delayRangeMs: [0, 0],
			rescanTimeoutMs: 500,
		});

		expect(result.cancelled).toBe(false);
		expect((doc.getElementById("cond_email") as HTMLInputElement).value).toBe(
			"cinthya@example.com",
		);
		expect((doc.getElementById("cond_phone") as HTMLInputElement).value).toBe("+1-555-0199");
		await win.close();
	});

	test("detects and fills async conditional fields revealed inside existing and newly added open Shadow DOM roots", async () => {
		const url = "https://boards.greenhouse.io/acmegames/jobs/shadow-rescan";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form id="shadow-form">
					<label for="work_auth">Are you authorized to work in the US?</label>
					<select id="work_auth" name="work_auth">
						<option value="">Select...</option>
						<option value="yes">Yes</option>
						<option value="no">No</option>
					</select>
					<div id="existing-shadow-host"></div>
					<div id="dynamic-host-slot"></div>
				</form>
			</body></html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;

		const existingHost = doc.getElementById("existing-shadow-host") as HTMLElement;
		const existingShadow = existingHost.attachShadow({ mode: "open" });
		const dynamicSlot = doc.getElementById("dynamic-host-slot") as HTMLElement;
		const select = doc.getElementById("work_auth") as HTMLSelectElement;
		let dynamicShadow: ShadowRoot | null = null;

		select.addEventListener("change", () => {
			if (select.value !== "yes") return;
			setTimeout(() => {
				const host = doc.createElement("div");
				host.id = "dynamic-shadow-host";
				dynamicShadow = host.attachShadow({ mode: "open" });
				dynamicSlot.appendChild(host);
			}, 30);
			setTimeout(() => {
				existingShadow.innerHTML = `
					<label for="shadow_email">Email Address</label>
					<input id="shadow_email" name="email" type="email" />
				`;
			}, 55);
			setTimeout(() => {
				if (dynamicShadow) {
					dynamicShadow.innerHTML = `
						<label for="shadow_phone">Phone Number</label>
						<input id="shadow_phone" name="phone" type="tel" />
					`;
				}
			}, 85);
		});

		const result = await fillForm(doc, url, {
			profile: makeSampleProfile(),
			delayRangeMs: [0, 0],
			rescanTimeoutMs: 500,
		});

		expect(result.cancelled).toBe(false);
		expect((existingShadow.getElementById("shadow_email") as HTMLInputElement | null)?.value).toBe(
			"cinthya@example.com",
		);
		expect(
			(
				(dynamicShadow as ShadowRoot | null)?.getElementById(
					"shadow_phone",
				) as HTMLInputElement | null
			)?.value,
		).toBe("+1-555-0199");
		await win.close();
	});

	test("aborts promptly during MutationObserver rescan wait when AbortSignal fires", async () => {
		const url = "https://boards.greenhouse.io/acmegames/jobs/abort-rescan";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form id="abort-form">
					<label for="work_auth">Are you authorized to work in the US?</label>
					<select id="work_auth" name="work_auth">
						<option value="">Select...</option>
						<option value="yes">Yes</option>
					</select>
				</form>
			</body></html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;

		const controller = new AbortController();
		const abortTimer = setTimeout(() => controller.abort(), 40);
		const start = Date.now();
		try {
			const result = await fillForm(doc, url, {
				profile: makeSampleProfile(),
				delayRangeMs: [0, 0],
				rescanTimeoutMs: 2000,
				signal: controller.signal,
			});

			const elapsed = Date.now() - start;
			expect(result.cancelled).toBe(true);
			expect(elapsed).toBeLessThan(500);
		} finally {
			clearTimeout(abortTimer);
			await win.close();
		}
	});

	test("falls back to polling when MutationObserver is unavailable on window", async () => {
		const url = "https://boards.greenhouse.io/acmegames/jobs/fallback-poll";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form id="fallback-form">
					<label for="work_auth">Are you authorized to work in the US?</label>
					<select id="work_auth" name="work_auth">
						<option value="">Select...</option>
						<option value="yes">Yes</option>
					</select>
					<div id="fallback-slot"></div>
				</form>
			</body></html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;

		(win as unknown as { MutationObserver?: unknown }).MutationObserver = undefined;

		const select = doc.getElementById("work_auth") as HTMLSelectElement;
		const slot = doc.getElementById("fallback-slot") as HTMLElement;
		select.addEventListener("change", () => {
			if (select.value !== "yes") return;
			setTimeout(() => {
				slot.innerHTML = `
					<label for="fallback_email">Email Address</label>
					<input id="fallback_email" name="email" type="email" />
				`;
			}, 60);
		});

		const result = await fillForm(doc, url, {
			profile: makeSampleProfile(),
			delayRangeMs: [0, 0],
			rescanTimeoutMs: 400,
		});

		expect(result.cancelled).toBe(false);
		expect((doc.getElementById("fallback_email") as HTMLInputElement | null)?.value).toBe(
			"cinthya@example.com",
		);
		await win.close();
	});
});

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Window } from "happy-dom";
import { detectAdapter, distillDom } from "../domDistiller";
import { createDeepDomScanContext } from "../domUtils";
import {
	BASE_ATS_FIELD_MAP,
	extractPlatformMetadata,
	fieldExplicitlyMentionsUS,
	formatTenantName,
	getDefaultCanonicalAliases,
	hasNonApplicantModifier,
	isCoverLetterTextField,
	matchesAtsPlatform,
	resolveMappedCanonicalKey,
	slugifyCompany,
	validateCanonicalKeyForField,
} from "./adapterUtils";
import { ashbyAdapter } from "./ashby";
import { bamboohrAdapter } from "./bamboohr";
import { genericAdapter } from "./generic";
import { greenhouseAdapter } from "./greenhouse";
import { icimsAdapter } from "./icims";
import { leverAdapter } from "./lever";
import { ripplingAdapter } from "./rippling";
import { smartrecruitersAdapter } from "./smartrecruiters";
import { taleoAdapter } from "./taleo";
import {
	type AtsAdapter,
	CANONICAL_ALIASES,
	CANONICAL_FIELD_CONTRACTS,
	type CanonicalFieldKey,
	type FieldIdentity,
	OPEN_ENDED_ELIGIBLE_FIELD_KINDS,
} from "./types";
import { workableAdapter } from "./workable";
import { resolveWorkdayAutomationId, workdayAdapter } from "./workday";

function createDoc(url: string, html: string): Document {
	const win = new Window({ url });
	win.document.write(html);
	return win.document as unknown as Document;
}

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

describe("new ATS adapters", () => {
	test("icimsAdapter matches URL & DOM, extracts metadata, maps fields, and excludes cover letter", () => {
		const url = "https://careers-acme.icims.com/jobs/12345/senior-engineer/job";
		const doc = createDoc(
			url,
			`
			<div class="iCIMS_MainWrapper">
				<h1 class="iCIMS_Header">Senior Software Engineer</h1>
				<form>
					<label for="rcf1_FirstName">First Name</label>
					<input id="rcf1_FirstName" name="PersonProfileFields.FirstName" type="text" />
					<label for="rcf2_Email">Email</label>
					<input id="rcf2_Email" name="PersonProfileFields.Email" type="email" />
					<label for="resume_file">Resume</label>
					<input id="resume_file" name="Resume" type="file" />
					<label for="cover_letter_file">Cover Letter</label>
					<input id="cover_letter_file" name="CoverLetter" type="file" />
				</form>
			</div>
			`,
		);

		expect(icimsAdapter.matches(url, doc)).toBe(true);
		expect(icimsAdapter.matches("https://careers.acme.com/apply", doc)).toBe(true);
		expect(detectAdapter(url, doc).platform).toBe("icims");

		const summary = distillDom(doc, url);
		expect(summary.atsPlatform).toBe("icims");
		expect(summary.company).toBe("Acme");
		expect(summary.role).toBe("Senior Software Engineer");
		expect(summary.jobKey).toBe("icims:careers-acme/12345");

		expect(
			icimsAdapter.resolveCanonicalKey(
				makeField({ name: "PersonProfileFields.FirstName", id: "rcf1_FirstName" }),
			),
		).toBe("firstName");
		expect(
			icimsAdapter.resolveCanonicalKey(makeField({ name: "PersonProfileFields.Phones[0].Number" })),
		).toBe("phone");
		expect(
			icimsAdapter.resolveCanonicalKey(
				makeField({ name: "Resume", label: "Upload Resume", kind: "file" }),
			),
		).toBe("resumeFile");
		expect(
			icimsAdapter.resolveCanonicalKey(
				makeField({ name: "CoverLetter", label: "Cover Letter", kind: "file" }),
			),
		).toBeNull();
	});

	test("smartrecruitersAdapter matches URL & DOM, extracts metadata, maps fields, and excludes cover letter", () => {
		const url = "https://jobs.smartrecruiters.com/AcmeCorp/743999981234567-staff-engineer";
		const doc = createDoc(
			url,
			`
			<oc-application-form>
				<h1 class="job-title">Staff Platform Engineer</h1>
				<span data-test="company-name">Acme Corp</span>
				<input id="first-name" name="firstName" type="text" />
				<input id="phone-number" name="phoneNumber" type="tel" />
			</oc-application-form>
			`,
		);

		expect(smartrecruitersAdapter.matches(url, doc)).toBe(true);
		expect(smartrecruitersAdapter.matches("https://custom.example.com/apply", doc)).toBe(true);
		expect(detectAdapter(url, doc).platform).toBe("smartrecruiters");

		const meta = smartrecruitersAdapter.extractMetadata(url, doc);
		expect(meta.company).toBe("Acme Corp");
		expect(meta.role).toBe("Staff Platform Engineer");
		expect(meta.jobKey).toBe("smartrecruiters:acmecorp/743999981234567");

		expect(smartrecruitersAdapter.resolveCanonicalKey(makeField({ name: "firstName" }))).toBe(
			"firstName",
		);
		expect(smartrecruitersAdapter.resolveCanonicalKey(makeField({ name: "phoneNumber" }))).toBe(
			"phone",
		);
		expect(
			smartrecruitersAdapter.resolveCanonicalKey(
				makeField({ name: "cover_letter", label: "Cover Letter", kind: "file" }),
			),
		).toBeNull();
	});

	test("bamboohrAdapter matches URL & DOM, extracts metadata, maps fields, and excludes cover letter", () => {
		const url = "https://acme-labs.bamboohr.com/careers/42";
		const doc = createDoc(
			url,
			`
			<div id="BambooHR-ATS">
				<h2 class="fab-Header__title">Product Designer</h2>
				<input id="firstName" name="firstName" type="text" />
				<input id="desiredPay" name="desiredPay" type="text" />
				<input id="dateAvailable" name="dateAvailable" type="text" />
			</div>
			`,
		);

		expect(bamboohrAdapter.matches(url, doc)).toBe(true);
		expect(bamboohrAdapter.matches("https://custom.example.com/careers", doc)).toBe(true);
		expect(detectAdapter(url, doc).platform).toBe("bamboohr");

		const meta = bamboohrAdapter.extractMetadata(url, doc);
		expect(meta.company).toBe("Acme Labs");
		expect(meta.role).toBe("Product Designer");
		expect(meta.jobKey).toBe("bamboohr:acme-labs/42");

		expect(bamboohrAdapter.resolveCanonicalKey(makeField({ name: "desiredPay" }))).toBe(
			"salaryExpectation",
		);
		expect(bamboohrAdapter.resolveCanonicalKey(makeField({ name: "dateAvailable" }))).toBe(
			"noticePeriod",
		);
		expect(
			bamboohrAdapter.resolveCanonicalKey(
				makeField({ name: "coverLetter", label: "Cover Letter", kind: "file" }),
			),
		).toBeNull();
	});

	test("taleoAdapter matches URL & DOM, extracts metadata, maps nested Taleo IDs, and excludes cover letter", () => {
		const url = "https://globex.taleo.net/careersection/ex/jobapply.ftl?job=24001234";
		const doc = createDoc(
			url,
			`
			<form id="et-ef-content-ftf">
				<h1 class="requisition-title">Principal Systems Engineer</h1>
				<input id="et-ef-content-ftf-gp-j_id_id16pc9-page_0-cpi-cfrmsub-frm-dv_cs_candidate_personal_info_FirstName" type="text" />
				<input id="Candidate.EmailAddress" type="email" />
				<input id="Candidate.MobilePhone" type="tel" />
			</form>
			`,
		);

		expect(taleoAdapter.matches(url, doc)).toBe(true);
		expect(taleoAdapter.matches("https://custom.example.com/apply", doc)).toBe(true);
		expect(detectAdapter(url, doc).platform).toBe("taleo");

		const meta = taleoAdapter.extractMetadata(url, doc);
		expect(meta.company).toBe("Globex");
		expect(meta.role).toBe("Principal Systems Engineer");
		expect(meta.jobKey).toBe("taleo:globex/24001234");

		expect(
			taleoAdapter.resolveCanonicalKey(
				makeField({
					id: "et-ef-content-ftf-gp-j_id_id16pc9-page_0-cpi-cfrmsub-frm-dv_cs_candidate_personal_info_FirstName",
				}),
			),
		).toBe("firstName");
		expect(taleoAdapter.resolveCanonicalKey(makeField({ id: "Candidate.EmailAddress" }))).toBe(
			"email",
		);
		expect(taleoAdapter.resolveCanonicalKey(makeField({ id: "Candidate.MobilePhone" }))).toBe(
			"phone",
		);
		expect(
			taleoAdapter.resolveCanonicalKey(
				makeField({ id: "Candidate.CoverLetter", label: "Cover Letter", kind: "file" }),
			),
		).toBeNull();
	});

	test("ripplingAdapter matches URL & DOM, extracts metadata, maps fields, and excludes cover letter", () => {
		const url =
			"https://ats.rippling.com/en-US/acme-cloud/jobs/9f8e7d6c-1234-4567-89ab-cdef01234567";
		const doc = createDoc(
			url,
			`
			<form data-testid="rippling-ats-form">
				<h1 data-testid="job-title">Backend Engineer</h1>
				<input id="first_name" name="first_name" type="text" />
				<input id="linkedin_url" name="linkedin_url" type="url" />
			</form>
			`,
		);

		expect(ripplingAdapter.matches(url, doc)).toBe(true);
		expect(ripplingAdapter.matches("https://custom.example.com/jobs/1", doc)).toBe(true);
		expect(detectAdapter(url, doc).platform).toBe("rippling");

		const meta = ripplingAdapter.extractMetadata(url, doc);
		expect(meta.company).toBe("Acme Cloud");
		expect(meta.role).toBe("Backend Engineer");
		expect(meta.jobKey).toBe("rippling:acme-cloud/9f8e7d6c-1234-4567-89ab-cdef01234567");

		expect(ripplingAdapter.resolveCanonicalKey(makeField({ name: "first_name" }))).toBe(
			"firstName",
		);
		expect(ripplingAdapter.resolveCanonicalKey(makeField({ name: "linkedin_url" }))).toBe(
			"linkedinUrl",
		);
		expect(
			ripplingAdapter.resolveCanonicalKey(
				makeField({ name: "cover_letter", label: "Cover Letter", kind: "file" }),
			),
		).toBeNull();
	});

	test("workableAdapter matches URL & DOM, extracts metadata, maps fields, and excludes cover letter", () => {
		const url = "https://apply.workable.com/nova-ai/j/A1B2C3D4E5/apply/";
		const doc = createDoc(
			url,
			`
			<form data-ui="application-form">
				<h1 data-ui="job-title">Frontend Engineer</h1>
				<input id="firstname" name="firstname" type="text" />
				<input id="lastname" name="lastname" type="text" />
				<input id="email" name="email" type="email" />
			</form>
			`,
		);

		expect(workableAdapter.matches(url, doc)).toBe(true);
		expect(workableAdapter.matches("https://custom.example.com/apply", doc)).toBe(true);
		expect(detectAdapter(url, doc).platform).toBe("workable");

		const meta = workableAdapter.extractMetadata(url, doc);
		expect(meta.company).toBe("Nova Ai");
		expect(meta.role).toBe("Frontend Engineer");
		expect(meta.jobKey).toBe("workable:nova-ai/A1B2C3D4E5");

		expect(workableAdapter.resolveCanonicalKey(makeField({ name: "firstname" }))).toBe("firstName");
		expect(workableAdapter.resolveCanonicalKey(makeField({ name: "lastname" }))).toBe("lastName");
		expect(
			workableAdapter.resolveCanonicalKey(
				makeField({ name: "cover_letter", label: "Cover Letter", kind: "file" }),
			),
		).toBeNull();
	});

	test("all 6 new adapters return false for unrelated pages and fall back to generic heuristics", () => {
		const genericUrl = "https://unrelated-careers.example.org/apply";
		const genericDoc = createDoc(genericUrl, "<form><input id='email' type='email' /></form>");

		const newAdapters: readonly AtsAdapter[] = [
			icimsAdapter,
			smartrecruitersAdapter,
			bamboohrAdapter,
			taleoAdapter,
			ripplingAdapter,
			workableAdapter,
		];

		for (const adapter of newAdapters) {
			expect(adapter.matches(genericUrl, genericDoc)).toBe(false);
			expect(
				adapter.resolveCanonicalKey(
					makeField({
						label: "GitHub Profile",
						normalizedLabel: "github profile",
					}),
				),
			).toBe("githubUrl");
		}
	});
});

describe("guarded heuristics & EEO exclusions", () => {
	test("orders visaStatus before authorizedInUS and restricts auth/sponsorship to boolean choice controls", () => {
		// 1. Free-text work authorization status maps to visaStatus instead of authorizedInUS
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Work authorization status",
					normalizedLabel: "work authorization status",
					kind: "text",
				}),
			),
		).toBe("visaStatus");

		// 2. Free-text work authorization without 'status' returns null (never fills 'Yes' into text)
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Are you legally authorized to work in the United States?",
					normalizedLabel: "are you legally authorized to work in the united states",
					kind: "text",
				}),
			),
		).toBeNull();

		// Pure sponsorship question mentioning 'visa status' still maps to requiresSponsorship
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Will you now or in the future require sponsorship for employment visa status?",
					normalizedLabel:
						"will you now or in the future require sponsorship for employment visa status",
					kind: "select",
				}),
			),
		).toBe("requiresSponsorship");

		// Free-text sponsorship prompt returns null
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Will you require visa sponsorship?",
					normalizedLabel: "will you require visa sponsorship",
					kind: "text",
				}),
			),
		).toBeNull();
	});

	test("scopes authorizedInUS to US or unspecified country and routes combined without-sponsorship prompts to authorizedWithoutSponsorship", () => {
		// 3. Combined US authorization-without-sponsorship maps to authorizedWithoutSponsorship (NOT authorizedInUS or requiresSponsorship)
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Are you legally authorized to work in the United States without sponsorship?",
					normalizedLabel:
						"are you legally authorized to work in the united states without sponsorship",
					kind: "select",
				}),
			),
		).toBe("authorizedWithoutSponsorship");

		// Pure US authorization still maps to authorizedInUS
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Are you legally authorized to work in the United States?",
					normalizedLabel: "are you legally authorized to work in the united states",
					kind: "select",
				}),
			),
		).toBe("authorizedInUS");

		// Unspecified country authorization on boolean choice maps to authorizedInUS
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Are you legally authorized to work?",
					normalizedLabel: "are you legally authorized to work",
					kind: "radio",
				}),
			),
		).toBe("authorizedInUS");

		// 4. Non-US country work authorization prompts return null
		for (const country of ["the United Kingdom", "the UK", "Canada", "Australia"]) {
			expect(
				genericAdapter.resolveCanonicalKey(
					makeField({
						label: `Are you legally authorized to work in ${country}?`,
						normalizedLabel: `are you legally authorized to work in ${country.toLowerCase()}`,
						name: "work_authorization",
						kind: "select",
					}),
				),
			).toBeNull();
		}

		// 5. Combined non-US authorization without sponsorship returns null (excluded from both rules)
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Are you legally authorized to work in the UK without sponsorship?",
					normalizedLabel: "are you legally authorized to work in the uk without sponsorship",
					kind: "select",
				}),
			),
		).toBeNull();
	});

	test("guards firstName, lastName, email, phone, and school against modifier labels and fallback leaks", () => {
		// 6. Phone country code resolves to phoneCountryCode (never leaks into phone)
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Phone Country Code",
					normalizedLabel: "phone country code",
					name: "phone_country_code",
					kind: "select",
				}),
			),
		).toBe("phoneCountryCode");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Country Code",
					normalizedLabel: "country code",
					kind: "tel",
				}),
			),
		).toBe("phoneCountryCode");

		// 7. Phone device type
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Phone Device Type",
					normalizedLabel: "phone device type",
					kind: "select",
				}),
			),
		).toBeNull();

		// 8. Phone extension (including tel fallback)
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Phone Extension",
					normalizedLabel: "phone extension",
					kind: "tel",
				}),
			),
		).toBeNull();

		// 9. Emergency contact / Reference / Referrer name, email, and phone (including email/tel fallbacks)
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Emergency Contact First Name",
					normalizedLabel: "emergency contact first name",
					kind: "text",
				}),
			),
		).toBeNull();
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Reference Last Name",
					normalizedLabel: "reference last name",
					kind: "text",
				}),
			),
		).toBeNull();
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Referrer Email",
					normalizedLabel: "referrer email",
					kind: "email",
				}),
			),
		).toBeNull();
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Emergency Contact Phone",
					normalizedLabel: "emergency contact phone",
					kind: "tel",
				}),
			),
		).toBeNull();

		// 10. High school excluded from university/college school mapping
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "High School",
					normalizedLabel: "high school",
					name: "high_school",
					kind: "text",
				}),
			),
		).toBeNull();

		// Legitimate contact & education fields still resolve cleanly
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({ label: "First Name", normalizedLabel: "first name", kind: "text" }),
			),
		).toBe("firstName");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({ label: "Email Address", normalizedLabel: "email address", kind: "email" }),
			),
		).toBe("email");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({ label: "Phone Number", normalizedLabel: "phone number", kind: "tel" }),
			),
		).toBe("phone");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "School / University",
					normalizedLabel: "school university",
					kind: "combobox",
				}),
			),
		).toBe("school");
	});

	test("maps Hispanic or Latino fields to hispanicLatino and race fields to raceEthnicity across generic, Greenhouse, and Workday", () => {
		// 11. Hispanic/Latino questions map to hispanicLatino across all adapters
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Are you Hispanic or Latino?",
					normalizedLabel: "are you hispanic or latino",
					kind: "select",
				}),
			),
		).toBe("hispanicLatino");

		expect(
			greenhouseAdapter.resolveCanonicalKey(
				makeField({
					id: "job_application_hispanic_ethnicity",
					name: "job_application[hispanic_ethnicity]",
					label: "Are you Hispanic/Latino?",
					normalizedLabel: "are you hispanic latino",
					kind: "select",
				}),
			),
		).toBe("hispanicLatino");

		expect(
			workdayAdapter.resolveCanonicalKey(
				makeField({
					automationId: "hispanicOrLatino",
					id: "hispanicOrLatino",
					label: "Are you Hispanic or Latino?",
					normalizedLabel: "are you hispanic or latino",
					kind: "combobox",
				}),
			),
		).toBe("hispanicLatino");

		// Standard Race / Ethnicity fields still map to raceEthnicity
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Race / Ethnicity",
					normalizedLabel: "race ethnicity",
					kind: "select",
				}),
			),
		).toBe("raceEthnicity");
		expect(
			greenhouseAdapter.resolveCanonicalKey(
				makeField({
					id: "job_application_race",
					label: "Race",
					normalizedLabel: "race",
					kind: "select",
				}),
			),
		).toBe("raceEthnicity");
		expect(
			workdayAdapter.resolveCanonicalKey(
				makeField({
					automationId: "ethnicityDropdown",
					label: "Ethnicity",
					normalizedLabel: "ethnicity",
					kind: "combobox",
				}),
			),
		).toBe("raceEthnicity");

		// EEOC Race / Ethnicity checkboxes with parenthetical or non-parenthetical (Not Hispanic or Latino) qualifiers
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Race / Ethnicity: Asian (Not Hispanic or Latino)",
					normalizedLabel: "race ethnicity asian not hispanic or latino",
					kind: "checkbox",
				}),
			),
		).toBe("raceEthnicity");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Race / Ethnicity: Black or African American (Non-Hispanic or Latino)",
					normalizedLabel: "race ethnicity black or african american non hispanic or latino",
					kind: "checkbox",
				}),
			),
		).toBe("raceEthnicity");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Race / Ethnicity: Asian - Not Hispanic or Latino",
					normalizedLabel: "race ethnicity asian not hispanic or latino",
					kind: "checkbox",
				}),
			),
		).toBe("raceEthnicity");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Asian (Not Hispanic or Latino)",
					normalizedLabel: "asian not hispanic or latino",
					name: "race",
					kind: "checkbox",
				}),
			),
		).toBe("raceEthnicity");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Asian (Not Hispanic or Latino)",
					normalizedLabel: "asian not hispanic or latino",
					kind: "checkbox",
				}),
			),
		).toBeNull();

		// Standalone Hispanic / Latino prompts and options still map to hispanicLatino
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Race / Ethnicity: Hispanic or Latino",
					normalizedLabel: "race ethnicity hispanic or latino",
					kind: "checkbox",
				}),
			),
		).toBe("hispanicLatino");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Hispanic / Latino Ethnicity",
					normalizedLabel: "hispanic latino ethnicity",
					kind: "select",
				}),
			),
		).toBe("hispanicLatino");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Are you Hispanic or Latino?: Not Hispanic or Latino",
					normalizedLabel: "are you hispanic or latino not hispanic or latino",
					kind: "checkbox",
				}),
			),
		).toBe("hispanicLatino");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "(Not Hispanic or Latino)",
					normalizedLabel: "not hispanic or latino",
					kind: "checkbox",
				}),
			),
		).toBe("hispanicLatino");
	});

	test("resolves experience and education sub-field heuristics in generic adapter without hijacking personal location or noticePeriod", () => {
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({ label: "Role Location", normalizedLabel: "role location", kind: "text" }),
			),
		).toBe("experienceLocation");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({ label: "Location", normalizedLabel: "location", kind: "text" }),
			),
		).toBe("location");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "I currently work here",
					normalizedLabel: "i currently work here",
					kind: "checkbox",
				}),
			),
		).toBe("experienceCurrent");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({ label: "Current Role", normalizedLabel: "current role", kind: "text" }),
			),
		).toBe("currentTitle");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Role Description",
					normalizedLabel: "role description",
					kind: "textarea",
				}),
			),
		).toBe("experienceDescription");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Employment Start Date",
					normalizedLabel: "employment start date",
					kind: "date",
				}),
			),
		).toBe("experienceStartDate");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Employment End Date",
					normalizedLabel: "employment end date",
					kind: "date",
				}),
			),
		).toBe("experienceEndDate");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Start Date",
					normalizedLabel: "start date",
					kind: "date",
				}),
			),
		).toBeNull();
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "School Start Date",
					normalizedLabel: "school start date",
					kind: "date",
				}),
			),
		).toBe("educationStartDate");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Graduation Date",
					normalizedLabel: "graduation date",
					kind: "date",
				}),
			),
		).toBe("educationEndDate");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Cumulative GPA",
					normalizedLabel: "cumulative gpa",
					kind: "text",
				}),
			),
		).toBe("gpa");
	});

	test("maps street address, pronouns, and phone country code across Workday and generic adapters", () => {
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Street Address",
					normalizedLabel: "street address",
					kind: "text",
				}),
			),
		).toBe("streetAddress");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Address Line 1",
					normalizedLabel: "address line 1",
					kind: "text",
				}),
			),
		).toBe("streetAddress");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Preferred Pronouns",
					normalizedLabel: "preferred pronouns",
					kind: "text",
				}),
			),
		).toBe("pronouns");
		expect(
			workdayAdapter.resolveCanonicalKey(
				makeField({
					automationId: "addressSection_addressLine1",
					label: "Address Line 1",
					normalizedLabel: "address line 1",
					kind: "text",
				}),
			),
		).toBe("streetAddress");
		expect(
			workdayAdapter.resolveCanonicalKey(
				makeField({
					automationId: "pronouns",
					label: "Pronouns",
					normalizedLabel: "pronouns",
					kind: "combobox",
				}),
			),
		).toBe("pronouns");
		expect(
			workdayAdapter.resolveCanonicalKey(
				makeField({
					automationId: "countryPhoneCode",
					label: "Country Phone Code",
					normalizedLabel: "country phone code",
					kind: "combobox",
				}),
			),
		).toBe("phoneCountryCode");
	});

	test("maps BambooHR, Workable, and Taleo street address keys to streetAddress and relaxes generic location and previouslyEmployed heuristics safely", () => {
		// BambooHR, Workable, and Taleo map address / streetaddress to streetAddress
		expect(bamboohrAdapter.resolveCanonicalKey(makeField({ name: "address" }))).toBe(
			"streetAddress",
		);
		expect(bamboohrAdapter.resolveCanonicalKey(makeField({ name: "streetAddress" }))).toBe(
			"streetAddress",
		);
		expect(workableAdapter.resolveCanonicalKey(makeField({ name: "address" }))).toBe(
			"streetAddress",
		);
		expect(workableAdapter.resolveCanonicalKey(makeField({ name: "headline", kind: "text" }))).toBe(
			"currentTitle",
		);
		expect(
			workableAdapter.resolveCanonicalKey(
				makeField({ name: "summary", kind: "textarea", isOpenEnded: true }),
			),
		).toBe("profileSummary");
		expect(taleoAdapter.resolveCanonicalKey(makeField({ id: "Candidate.Address" }))).toBe(
			"streetAddress",
		);

		// Generic compound location labels
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({ label: "City / Town", normalizedLabel: "city town", kind: "text" }),
			),
		).toBe("city");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({ label: "State / Territory", normalizedLabel: "state territory", kind: "text" }),
			),
		).toBe("state");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({ label: "Country / Region", normalizedLabel: "country region", kind: "select" }),
			),
		).toBe("country");

		// Must not hijack phoneCountryCode or experienceLocation
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Phone Country Code",
					normalizedLabel: "phone country code",
					kind: "select",
				}),
			),
		).toBe("phoneCountryCode");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Role Location",
					normalizedLabel: "role location",
					kind: "text",
				}),
			),
		).toBe("experienceLocation");

		// Widened previouslyEmployed matches "previously worked for <Company>"
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Have you previously worked for Acme?",
					normalizedLabel: "have you previously worked for acme",
					kind: "select",
				}),
			),
		).toBe("previouslyEmployed");
	});

	test("requires field.kind === 'file' before returning resumeFile in Greenhouse, Workday, and shared map adapters", () => {
		expect(
			greenhouseAdapter.resolveCanonicalKey(
				makeField({ id: "resume", name: "job_application[resume]", kind: "textarea" }),
			),
		).toBeNull();
		expect(
			greenhouseAdapter.resolveCanonicalKey(
				makeField({ id: "resume", name: "job_application[resume]", kind: "file" }),
			),
		).toBe("resumeFile");

		expect(
			workdayAdapter.resolveCanonicalKey(
				makeField({ id: "resume", automationId: "resume", kind: "textarea" }),
			),
		).toBeNull();
		expect(
			workdayAdapter.resolveCanonicalKey(
				makeField({ id: "resume", automationId: "file-upload-input-ref", kind: "file" }),
			),
		).toBe("resumeFile");

		expect(
			resolveMappedCanonicalKey(
				makeField({ id: "resume", name: "resume", kind: "textarea" }),
				BASE_ATS_FIELD_MAP,
			),
		).toBeNull();
		expect(
			resolveMappedCanonicalKey(
				makeField({ id: "resume", name: "resume", kind: "file" }),
				BASE_ATS_FIELD_MAP,
			),
		).toBe("resumeFile");
	});

	test("keeps authorizedInUS and authorizedWithoutSponsorship aliases disjoint", () => {
		const authAliases = new Set(CANONICAL_ALIASES.authorizedInUS);
		for (const alias of CANONICAL_ALIASES.authorizedWithoutSponsorship) {
			expect(authAliases.has(alias)).toBe(false);
		}
		expect(CANONICAL_ALIASES.skills.length).toBeGreaterThan(0);
	});
});

describe("adapterUtils", () => {
	test("formatTenantName handles empty values, separators, and optional prefix stripping", () => {
		expect(formatTenantName("")).toBe("");
		expect(formatTenantName("acme-labs_inc")).toBe("Acme Labs Inc");

		const icimsPrefix = /^(?:careers|jobs|apply|talent)[-_]?/i;
		expect(formatTenantName("careers-acme", { stripPrefix: icimsPrefix })).toBe("Acme");
		expect(formatTenantName("jobs_globex-corp", { stripPrefix: icimsPrefix })).toBe("Globex Corp");
		expect(formatTenantName("careers", { stripPrefix: icimsPrefix })).toBe("Careers");
	});

	test("slugifyCompany normalizes punctuation, whitespace, and empty values", () => {
		expect(slugifyCompany("  Acme Corp, Inc.! ")).toBe("acme-corp-inc");
		expect(slugifyCompany("!!!")).toBe("");
		expect(slugifyCompany("")).toBe("");
	});

	test("resolveMappedCanonicalKey delegates file inputs, supports normalizers, and falls back to generic", () => {
		// File-kind delegation preserves cover-letter exclusion even when name matches map key
		expect(
			resolveMappedCanonicalKey(
				makeField({ name: "resume", label: "Cover Letter", kind: "file" }),
				BASE_ATS_FIELD_MAP,
			),
		).toBeNull();
		expect(
			resolveMappedCanonicalKey(
				makeField({ name: "resume", label: "Upload Resume", kind: "file" }),
				BASE_ATS_FIELD_MAP,
			),
		).toBe("resumeFile");

		// Direct map lookup and multi-token fallback normalizer
		expect(
			resolveMappedCanonicalKey(makeField({ name: "  First_Name  " }), BASE_ATS_FIELD_MAP),
		).toBe("firstName");
		expect(
			resolveMappedCanonicalKey(makeField({ id: "Profile.Email" }), BASE_ATS_FIELD_MAP, {
				normalizeCandidate: (raw) => {
					const lower = raw.trim().toLowerCase();
					const tail = lower.split(".").pop() ?? "";
					return [lower, tail];
				},
			}),
		).toBe("email");

		// Generic fallback when neither name nor id is in fieldMap
		expect(
			resolveMappedCanonicalKey(
				makeField({
					name: "custom_q1",
					label: "GitHub Profile",
					normalizedLabel: "github profile",
				}),
				BASE_ATS_FIELD_MAP,
			),
		).toBe("githubUrl");
	});

	test("getDefaultCanonicalAliases is shared across all eleven adapters", () => {
		expect(getDefaultCanonicalAliases("email")).toEqual(CANONICAL_ALIASES.email);

		const allAdapters: readonly AtsAdapter[] = [
			ashbyAdapter,
			bamboohrAdapter,
			genericAdapter,
			greenhouseAdapter,
			icimsAdapter,
			leverAdapter,
			ripplingAdapter,
			smartrecruitersAdapter,
			taleoAdapter,
			workableAdapter,
			workdayAdapter,
		];

		for (const adapter of allAdapters) {
			expect(adapter.getCanonicalAliases).toBe(getDefaultCanonicalAliases);
		}
	});

	test("matchesAtsPlatform matches by URL, scanContext roots, doc deep-selector fallback, and rejects non-matching pages", () => {
		const markerSelector = '[data-marker="ats-root"]';

		// URL match short-circuits without querying doc or scanContext
		const throwingDoc = {
			querySelector() {
				throw new Error("should not query doc when URL matches");
			},
		} as unknown as Document;
		expect(
			matchesAtsPlatform(
				"greenhouse",
				markerSelector,
				"https://boards.greenhouse.io/acme/jobs/12345",
				throwingDoc,
			),
		).toBe(true);

		// scanContext root queries (including open shadow roots) are used when provided
		const shadowDoc = createDoc("https://careers.example.com/apply", '<div id="host"></div>');
		const host = shadowDoc.getElementById("host") as HTMLElement;
		const shadow = host.attachShadow({ mode: "open" });
		shadow.innerHTML = '<section data-marker="ats-root"></section>';
		const scanContext = createDeepDomScanContext(shadowDoc);

		expect(
			matchesAtsPlatform(
				"ashby",
				markerSelector,
				"https://careers.example.com/apply",
				throwingDoc,
				scanContext,
			),
		).toBe(true);

		// scanContext with no matching root returns false even if doc differs
		const emptyDoc = createDoc("https://careers.example.com/apply", "<main>No ATS markers</main>");
		const emptyScanContext = createDeepDomScanContext(emptyDoc);
		expect(
			matchesAtsPlatform(
				"ashby",
				markerSelector,
				"https://careers.example.com/apply",
				shadowDoc,
				emptyScanContext,
			),
		).toBe(false);

		// doc deep-selector fallback when scanContext is omitted (light DOM and shadow DOM)
		const lightDomDoc = createDoc(
			"https://careers.example.com/apply",
			'<div data-marker="ats-root"></div>',
		);
		expect(
			matchesAtsPlatform("lever", markerSelector, "https://careers.example.com/apply", lightDomDoc),
		).toBe(true);
		expect(
			matchesAtsPlatform("lever", markerSelector, "https://careers.example.com/apply", shadowDoc),
		).toBe(true);

		// Non-matching URL and DOM returns false
		expect(
			matchesAtsPlatform("workday", markerSelector, "https://careers.example.com/apply", emptyDoc),
		).toBe(false);
		expect(
			matchesAtsPlatform(
				"workday",
				markerSelector,
				"https://boards.greenhouse.io/acme/jobs/12345",
				emptyDoc,
			),
		).toBe(false);
	});

	test("extractPlatformMetadata handles iCIMS tenant prefix stripping and DOM company override", () => {
		const url = "https://jobs_globex-corp.icims.com/jobs/9876/staff-engineer/job";
		const doc = createDoc(
			url,
			`
			<div class="iCIMS_MainWrapper">
				<h1 class="iCIMS_Header">Staff Engineer</h1>
			</div>
			`,
		);

		const meta = icimsAdapter.extractMetadata(url, doc);
		expect(meta.company).toBe("Globex Corp");
		expect(meta.role).toBe("Staff Engineer");
		expect(meta.jobKey).toBe("icims:jobs_globex-corp/9876");

		const domCompanyDoc = createDoc(
			url,
			`
			<div class="iCIMS_MainWrapper">
				<span class="iCIMS_CompanyName">Globex International</span>
				<h1 class="iCIMS_Header">Staff Engineer</h1>
			</div>
			`,
		);
		const domMeta = icimsAdapter.extractMetadata(url, domCompanyDoc);
		expect(domMeta.company).toBe("Globex International");
		expect(domMeta.jobKey).toBe("icims:jobs_globex-corp/9876");
	});

	test("extractPlatformMetadata handles Taleo DOM requisition ID fallback when URL omits job ID", () => {
		const urlWithoutJobId = "https://globex.taleo.net/careersection/ex/jobapply.ftl";
		const doc = createDoc(
			urlWithoutJobId,
			`
			<form id="et-ef-content-ftf">
				<h1 class="requisition-title">Distributed Systems Engineer</h1>
				<span id="requisitionDescriptionInterface.reqContestNumberValue.row1">REQ-7890</span>
			</form>
			`,
		);

		const meta = taleoAdapter.extractMetadata(urlWithoutJobId, doc);
		expect(meta.company).toBe("Globex");
		expect(meta.role).toBe("Distributed Systems Engineer");
		expect(meta.jobKey).toBe("taleo:globex/REQ-7890");

		// URL job ID takes precedence over DOM requisition ID
		const urlWithJobId = "https://globex.taleo.net/careersection/ex/jobapply.ftl?job=24009999";
		const metaWithUrlId = taleoAdapter.extractMetadata(urlWithJobId, doc);
		expect(metaWithUrlId.jobKey).toBe("taleo:globex/24009999");
	});

	test("extractPlatformMetadata handles SmartRecruiters logo alt attribute, raw URL company fallback, and slugified jobKey", () => {
		const url = "https://jobs.smartrecruiters.com/AcmeCorp/743999981234567-staff-engineer";

		// Logo alt attribute takes precedence over text content and URL company
		const altDoc = createDoc(
			url,
			`
			<oc-application-form>
				<div class="header-logo"><img alt="Acme Global" /></div>
				<span class="company-name">Fallback Text Name</span>
				<h1 class="job-title">Staff Engineer</h1>
			</oc-application-form>
			`,
		);
		const altMeta = smartrecruitersAdapter.extractMetadata(url, altDoc);
		expect(altMeta.company).toBe("Acme Global");
		expect(altMeta.role).toBe("Staff Engineer");
		expect(altMeta.jobKey).toBe("smartrecruiters:acmecorp/743999981234567");

		// Raw URL tenant fallback is used verbatim (not title-cased via formatTenantName) when DOM company elements are absent
		const rawUrl = "https://jobs.smartrecruiters.com/acme-corp/743999981234567-staff-engineer";
		const rawUrlOnlyDoc = createDoc(
			rawUrl,
			`
			<oc-application-form>
				<h1 class="job-title">Staff Engineer</h1>
			</oc-application-form>
			`,
		);
		const rawMeta = smartrecruitersAdapter.extractMetadata(rawUrl, rawUrlOnlyDoc);
		expect(rawMeta.company).toBe("acme-corp");
		expect(rawMeta.jobKey).toBe("smartrecruiters:acme-corp/743999981234567");

		// Non-SmartRecruiters URL uses slugified DOM company in fallback jobKey when jobId is extracted
		const customUrl = "https://careers.example.com/apply";
		const customMeta = extractPlatformMetadata(
			"smartrecruiters",
			{
				roleSelector: "h1.job-title",
				companyAltSelector: ".header-logo img",
				companySelector: ".company-name",
				jobIdSelector: ".req-id",
				useRawTenantFallback: true,
				slugifyJobKeyTenant: true,
			},
			customUrl,
			createDoc(
				customUrl,
				`
				<div class="header-logo"><img alt="Acme Global, Inc." /></div>
				<h1 class="job-title">Platform Lead</h1>
				<span class="req-id">SR-42</span>
				`,
			),
		);
		expect(customMeta.company).toBe("Acme Global, Inc.");
		expect(customMeta.role).toBe("Platform Lead");
		expect(customMeta.jobKey).toBe("smartrecruiters:acme-global-inc/SR-42");
	});

	test("isCoverLetterTextField matches cover letter textareas and text inputs while excluding resumes and file inputs", () => {
		expect(
			isCoverLetterTextField(
				makeField({
					kind: "textarea",
					id: "cover_letter",
					name: "cover_letter",
					label: "Cover letter *",
					normalizedLabel: "cover letter",
				}),
			),
		).toBe(true);
		expect(
			isCoverLetterTextField(
				makeField({
					kind: "text",
					id: "cover-letter-note",
					name: "cover-letter-note",
					label: "Cover Letter",
					normalizedLabel: "cover letter",
				}),
			),
		).toBe(true);
		expect(
			isCoverLetterTextField(
				makeField({
					kind: "file",
					id: "cover_letter",
					name: "cover_letter",
					label: "Cover letter",
					normalizedLabel: "cover letter",
				}),
			),
		).toBe(false);
		expect(
			isCoverLetterTextField(
				makeField({
					kind: "textarea",
					id: "resume_cover_letter",
					name: "resume_cover_letter",
					label: "Paste Resume / Cover Letter",
					normalizedLabel: "paste resume cover letter",
				}),
			),
		).toBe(false);
		expect(
			isCoverLetterTextField(
				makeField({
					kind: "textarea",
					id: "cv_notes",
					name: "cv_notes",
					label: "Curriculum Vitae",
					normalizedLabel: "curriculum vitae",
				}),
			),
		).toBe(false);
	});
});

describe("canonical field classification contract regression suite", () => {
	test("declares an explicit classification contract for every CanonicalFieldKey", () => {
		const aliasKeys = Object.keys(CANONICAL_ALIASES).sort();
		const contractKeys = Object.keys(CANONICAL_FIELD_CONTRACTS).sort();
		expect(contractKeys).toEqual(aliasKeys);
		expect(contractKeys.length).toBe(52);

		for (const key of contractKeys as CanonicalFieldKey[]) {
			expect(CANONICAL_FIELD_CONTRACTS[key].allowedKinds.length).toBeGreaterThan(0);
		}
	});

	test("rejects all 16 reproduced edge-case misclassifications across generic, workday, ashby, lever, greenhouse, and shared map adapters", () => {
		const cases: ReadonlyArray<{
			name: string;
			adapter: AtsAdapter;
			field: Partial<FieldIdentity>;
		}> = [
			// Open-ended essays & EEO accommodation textareas
			{
				name: "generic essay textarea mentioning organization",
				adapter: genericAdapter,
				field: {
					label: "Why do you want to join our organization?",
					normalizedLabel: "why do you want to join our organization",
					kind: "textarea",
					isOpenEnded: true,
				},
			},
			{
				name: "generic disability accommodation textarea",
				adapter: genericAdapter,
				field: {
					label: "If you have a disability and need accommodations, please describe them",
					normalizedLabel: "if you have a disability and need accommodations please describe them",
					kind: "textarea",
					isOpenEnded: true,
				},
			},
			{
				name: "generic relocation essay textarea",
				adapter: genericAdapter,
				field: {
					label: "Please describe your relocation timeline and constraints",
					normalizedLabel: "please describe your relocation timeline and constraints",
					kind: "textarea",
					isOpenEnded: true,
				},
			},
			{
				name: "generic non-compete explanation textarea",
				adapter: genericAdapter,
				field: {
					label: "Explain any non-compete restrictions that apply to you",
					normalizedLabel: "explain any non compete restrictions that apply to you",
					kind: "textarea",
					isOpenEnded: true,
				},
			},
			{
				name: "generic location essay textarea",
				adapter: genericAdapter,
				field: {
					label: "Tell us about your preferred location and work setup",
					normalizedLabel: "tell us about your preferred location and work setup",
					kind: "textarea",
					isOpenEnded: true,
				},
			},
			// Boolean screening questions mentioning profile keywords
			{
				name: "generic boolean radio mentioning organization (currentCompany)",
				adapter: genericAdapter,
				field: {
					label: "Have you previously led a team at a public organization?",
					normalizedLabel: "have you previously led a team at a public organization",
					kind: "radio",
				},
			},
			{
				name: "generic boolean radio mentioning GitHub (githubUrl)",
				adapter: genericAdapter,
				field: {
					label: "Do you maintain a public GitHub account?",
					normalizedLabel: "do you maintain a public github account",
					kind: "radio",
				},
			},
			{
				name: "generic boolean radio mentioning degree (degree)",
				adapter: genericAdapter,
				field: {
					label: "Do you hold a Bachelor's degree or equivalent?",
					normalizedLabel: "do you hold a bachelor s degree or equivalent",
					kind: "radio",
				},
			},
			{
				name: "generic boolean radio mentioning salary (salaryExpectation)",
				adapter: genericAdapter,
				field: {
					label: "Are you comfortable with the listed salary range?",
					normalizedLabel: "are you comfortable with the listed salary range",
					kind: "radio",
				},
			},
			{
				name: "generic boolean checkbox mentioning LinkedIn (linkedinUrl)",
				adapter: genericAdapter,
				field: {
					label: "Do you have an active LinkedIn profile?",
					normalizedLabel: "do you have an active linkedin profile",
					kind: "checkbox",
				},
			},
			// Workday salutation & non-applicant secondary section prefixes
			{
				name: "workday personalInfo--title salutation",
				adapter: workdayAdapter,
				field: {
					automationId: "personalInfo--title",
					id: "personalInfo--title",
					label: "Title",
					normalizedLabel: "title",
					kind: "select",
				},
			},
			{
				name: "workday reference-1--company",
				adapter: workdayAdapter,
				field: {
					automationId: "reference-1--company",
					id: "reference-1--company",
					label: "Company",
					normalizedLabel: "company",
					kind: "text",
				},
			},
			{
				name: "workday emergencyContact_phone",
				adapter: workdayAdapter,
				field: {
					automationId: "emergencyContact_phone",
					id: "emergencyContact_phone",
					label: "Phone Number",
					normalizedLabel: "phone number",
					kind: "tel",
				},
			},
			{
				name: "workday reference-1--location",
				adapter: workdayAdapter,
				field: {
					automationId: "reference-1--location",
					id: "reference-1--location",
					label: "Location",
					normalizedLabel: "location",
					kind: "text",
				},
			},
			// Non-file resume fields on Ashby and Lever
			{
				name: "ashby non-file _systemfield_resume textarea",
				adapter: ashbyAdapter,
				field: {
					id: "_systemfield_resume",
					name: "_systemfield_resume",
					label: "Resume",
					normalizedLabel: "resume",
					kind: "textarea",
				},
			},
			{
				name: "lever non-file resume textarea",
				adapter: leverAdapter,
				field: {
					id: "resume-text",
					name: "resume",
					label: "Resume",
					normalizedLabel: "resume",
					kind: "textarea",
				},
			},
			// Additional cross-adapter coverage (Greenhouse & shared map adapters)
			{
				name: "greenhouse non-file resume text input",
				adapter: greenhouseAdapter,
				field: {
					id: "resume",
					name: "job_application[resume]",
					label: "Resume",
					normalizedLabel: "resume",
					kind: "text",
				},
			},
			{
				name: "icims non-file resume textarea",
				adapter: icimsAdapter,
				field: {
					name: "PersonProfileFields.Resume",
					label: "Resume",
					normalizedLabel: "resume",
					kind: "textarea",
				},
			},
			{
				name: "rippling non-file resume textarea",
				adapter: ripplingAdapter,
				field: {
					name: "resume",
					label: "Resume",
					normalizedLabel: "resume",
					kind: "textarea",
				},
			},
		];

		for (const testCase of cases) {
			expect(
				testCase.adapter.resolveCanonicalKey(makeField(testCase.field)),
				testCase.name,
			).toBeNull();
		}
	});

	test("preserves valid file resume inputs, Workday repeaters, referredBy, and allowed open-ended textareas", () => {
		// Ashby and Lever still resolve kind: "file" to resumeFile
		expect(
			ashbyAdapter.resolveCanonicalKey(
				makeField({ id: "_systemfield_resume", name: "_systemfield_resume", kind: "file" }),
			),
		).toBe("resumeFile");
		expect(leverAdapter.resolveCanonicalKey(makeField({ name: "resume", kind: "file" }))).toBe(
			"resumeFile",
		);

		// Workday automation IDs guard non-applicant/salutation prefixes while preserving valid repeaters
		expect(resolveWorkdayAutomationId("personalInfo--title")).toBeNull();
		expect(resolveWorkdayAutomationId("reference-1--company")).toBeNull();
		expect(resolveWorkdayAutomationId("emergencyContact_phone")).toBeNull();
		expect(resolveWorkdayAutomationId("reference-1--location")).toBeNull();

		expect(
			workdayAdapter.resolveCanonicalKey(
				makeField({ automationId: "workExperience-1--location", kind: "text" }),
			),
		).toBe("experienceLocation");
		expect(
			workdayAdapter.resolveCanonicalKey(
				makeField({ automationId: "workExperience-1--company", kind: "text" }),
			),
		).toBe("currentCompany");
		expect(
			workdayAdapter.resolveCanonicalKey(
				makeField({ automationId: "education-1--school", kind: "text" }),
			),
		).toBe("school");

		// Valid open-ended textareas for experienceDescription and skills remain supported
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Role Description",
					normalizedLabel: "role description",
					kind: "textarea",
					isOpenEnded: true,
				}),
			),
		).toBe("experienceDescription");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Skills",
					normalizedLabel: "skills",
					kind: "textarea",
					isOpenEnded: true,
				}),
			),
		).toBe("skills");

		// referredBy permits referrer wording while applicant-scoped keys reject it
		expect(hasNonApplicantModifier("emergencyContact_phone")).toBe(true);
		expect(hasNonApplicantModifier("personalInfo--title")).toBe(true);
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Referrer Name",
					normalizedLabel: "referrer name",
					kind: "text",
				}),
			),
		).toBe("referredBy");
		expect(
			validateCanonicalKeyForField(
				"currentCompany",
				makeField({ id: "reference-1--company", kind: "text" }),
			),
		).toBeNull();
	});

	test("guards Workday and Rippling work authorization keys against explicit non-US country labels and detects explicit US mentions", () => {
		expect(
			workdayAdapter.resolveCanonicalKey(
				makeField({
					automationId: "workAuthorization",
					label: "Are you legally authorized to work in Germany?",
					normalizedLabel: "are you legally authorized to work in germany",
					kind: "select",
				}),
			),
		).toBeNull();
		expect(
			ripplingAdapter.resolveCanonicalKey(
				makeField({
					name: "work_authorization",
					label: "Are you legally authorized to work in the United Kingdom?",
					normalizedLabel: "are you legally authorized to work in the united kingdom",
					kind: "select",
				}),
			),
		).toBeNull();

		expect(
			fieldExplicitlyMentionsUS(
				makeField({ label: "Are you legally authorized to work in the United States?" }),
			),
		).toBe(true);
		expect(
			fieldExplicitlyMentionsUS(
				makeField({ label: "Are you legally authorized to work in the U.S.?" }),
			),
		).toBe(true);
		expect(
			fieldExplicitlyMentionsUS(makeField({ label: "US Work Authorization", kind: "select" })),
		).toBe(true);
		expect(
			fieldExplicitlyMentionsUS(
				makeField({ label: "Are you legally authorized to work?", kind: "select" }),
			),
		).toBe(false);
		expect(
			fieldExplicitlyMentionsUS(
				makeField({ label: "Are you legally authorized to work for us?", kind: "select" }),
			),
		).toBe(false);

		// Generic, Workday, and Rippling reject explicit UK/Canada (and dual UK/US) sponsorship prompts
		const nonUsSponsorshipCases: Array<{
			name: string;
			adapter: typeof genericAdapter;
			field: Partial<FieldIdentity>;
		}> = [
			{
				name: "generic UK sponsorship",
				adapter: genericAdapter,
				field: {
					label: "Will you require visa sponsorship to work in the United Kingdom?",
					normalizedLabel: "will you require visa sponsorship to work in the united kingdom",
					kind: "select",
				},
			},
			{
				name: "generic Canada sponsorship",
				adapter: genericAdapter,
				field: {
					label: "Do you require sponsorship to work in Canada?",
					normalizedLabel: "do you require sponsorship to work in canada",
					kind: "select",
				},
			},
			{
				name: "generic dual UK or US sponsorship",
				adapter: genericAdapter,
				field: {
					label: "Will you require sponsorship in the UK or US?",
					normalizedLabel: "will you require sponsorship in the uk or us",
					kind: "select",
				},
			},
			{
				name: "workday sponsorship UK label",
				adapter: workdayAdapter,
				field: {
					automationId: "sponsorship",
					label: "Will you require visa sponsorship to work in the UK?",
					normalizedLabel: "will you require visa sponsorship to work in the uk",
					kind: "select",
				},
			},
			{
				name: "workday visasponsorship Canada label",
				adapter: workdayAdapter,
				field: {
					automationId: "visaSponsorship",
					label: "Will you require visa sponsorship to work in Canada?",
					normalizedLabel: "will you require visa sponsorship to work in canada",
					kind: "select",
				},
			},
			{
				name: "rippling requires_sponsorship UK label",
				adapter: ripplingAdapter,
				field: {
					name: "requires_sponsorship",
					label: "Do you require sponsorship in the United Kingdom?",
					normalizedLabel: "do you require sponsorship in the united kingdom",
					kind: "select",
				},
			},
			{
				name: "rippling sponsorship Canada label",
				adapter: ripplingAdapter,
				field: {
					name: "sponsorship",
					label: "Will you require sponsorship for employment in Canada?",
					normalizedLabel: "will you require sponsorship for employment in canada",
					kind: "select",
				},
			},
		];

		for (const testCase of nonUsSponsorshipCases) {
			expect(
				testCase.adapter.resolveCanonicalKey(makeField(testCase.field)),
				testCase.name,
			).toBeNull();
		}

		// Generic, Workday, and Rippling still resolve explicit US and unspecified sponsorship prompts
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Will you now or in the future require sponsorship for employment visa status?",
					normalizedLabel:
						"will you now or in the future require sponsorship for employment visa status",
					kind: "select",
				}),
			),
		).toBe("requiresSponsorship");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Will you require visa sponsorship to work in the United States?",
					normalizedLabel: "will you require visa sponsorship to work in the united states",
					kind: "select",
				}),
			),
		).toBe("requiresSponsorship");
		expect(
			workdayAdapter.resolveCanonicalKey(
				makeField({
					automationId: "sponsorship",
					label: "Will you require visa sponsorship?",
					normalizedLabel: "will you require visa sponsorship",
					kind: "select",
				}),
			),
		).toBe("requiresSponsorship");
		expect(
			workdayAdapter.resolveCanonicalKey(
				makeField({
					automationId: "visaSponsorship",
					label: "Will you require US visa sponsorship?",
					normalizedLabel: "will you require us visa sponsorship",
					kind: "select",
				}),
			),
		).toBe("requiresSponsorship");
		expect(
			ripplingAdapter.resolveCanonicalKey(
				makeField({
					name: "requires_sponsorship",
					label: "Will you require sponsorship?",
					normalizedLabel: "will you require sponsorship",
					kind: "select",
				}),
			),
		).toBe("requiresSponsorship");
		expect(
			ripplingAdapter.resolveCanonicalKey(
				makeField({
					name: "sponsorship",
					label: "Will you require sponsorship to work in the U.S.?",
					normalizedLabel: "will you require sponsorship to work in the us",
					kind: "select",
				}),
			),
		).toBe("requiresSponsorship");
	});

	test("maps phone-prefixed country combobox, snake_case location text, and negative-clause combined work-auth prompts accurately", () => {
		// MyGreenhouse Country * combobox whose ID contains phone-country maps to country
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					id: "react-select-phone-country-input",
					label: "Country *",
					normalizedLabel: "country",
					kind: "combobox",
				}),
			),
		).toBe("country");

		// Real dial-code fields still map to phoneCountryCode
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					id: "phone_country_code",
					label: "Country Code",
					normalizedLabel: "country code",
					kind: "combobox",
				}),
			),
		).toBe("phoneCountryCode");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					id: "dial_code",
					label: "Dial Code",
					normalizedLabel: "dial code",
					kind: "select",
				}),
			),
		).toBe("phoneCountryCode");

		// Snake_case location ID and "where are you currently located" phrase map to location
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					id: "current_location_text",
					label: "Where are you currently located in the United States? CITY, STATE? *",
					normalizedLabel: "where are you currently located in the united states city state",
					kind: "text",
				}),
			),
		).toBe("location");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					id: "current_location_text",
					label: "City and State",
					normalizedLabel: "city and state",
					kind: "text",
				}),
			),
		).toBe("location");

		// Combined US work-authorization with negative sponsorship clauses (without the word "without")
		for (const prompt of [
			"Are you authorized to work in the US and not require sponsorship?",
			"Are you legally authorized to work in the United States and do not need visa sponsorship?",
			"Are you authorized to work in the US with no sponsorship required?",
			"Are you legally authorized to work in the US and will not require immigration sponsorship?",
		]) {
			expect(
				genericAdapter.resolveCanonicalKey(
					makeField({
						label: prompt,
						normalizedLabel: prompt.toLowerCase().replace(/[^a-z0-9\s]/g, ""),
						kind: "select",
					}),
				),
			).toBe("authorizedWithoutSponsorship");
		}

		// Non-US combined work-authorization prompts still return null
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Are you authorized to work in Canada and not require sponsorship?",
					normalizedLabel: "are you authorized to work in canada and not require sponsorship",
					kind: "select",
				}),
			),
		).toBeNull();

		// Pure sponsorship prompt still maps to requiresSponsorship
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Will you now or in the future require immigration sponsorship?",
					normalizedLabel: "will you now or in the future require immigration sponsorship",
					kind: "combobox",
				}),
			),
		).toBe("requiresSponsorship");
	});
});

describe("MyGreenhouse detection, metadata, phone country, and location rules", () => {
	const myGreenhouseHtml = readFileSync(
		path.resolve(process.cwd(), "tests/fixtures/mygreenhouse.html"),
		"utf-8",
	);

	test("matches embedded MyGreenhouse forms via DOM selector and extracts role and company metadata", () => {
		const embeddedUrl = "https://careers.example.com/apply";
		const embeddedDoc = createDoc(embeddedUrl, myGreenhouseHtml);

		expect(greenhouseAdapter.matches(embeddedUrl, embeddedDoc)).toBe(true);
		expect(detectAdapter(embeddedUrl, embeddedDoc).platform).toBe("greenhouse");

		const embeddedMeta = greenhouseAdapter.extractMetadata(embeddedUrl, embeddedDoc);
		expect(embeddedMeta.role).toBe("Data and Analytics Analyst");
		expect(embeddedMeta.company).toBe("Example Analytics Corp");

		const hostedUrl = "https://my.greenhouse.io/view_job?job_id=1234567";
		const hostedDoc = createDoc(hostedUrl, myGreenhouseHtml);
		const hostedMeta = greenhouseAdapter.extractMetadata(hostedUrl, hostedDoc);
		expect(hostedMeta.role).toBe("Data and Analytics Analyst");
		expect(hostedMeta.company).toBe("Example Analytics Corp");

		// Standard Greenhouse metadata extraction remains unchanged
		const standardUrl = "https://boards.greenhouse.io/acmegames/jobs/1234567";
		const standardHtml = readFileSync(
			path.resolve(process.cwd(), "tests/fixtures/greenhouse.html"),
			"utf-8",
		);
		const standardDoc = createDoc(standardUrl, standardHtml);
		const standardMeta = greenhouseAdapter.extractMetadata(standardUrl, standardDoc);
		expect(standardMeta.role).toBe("Senior Data Analyst");
		expect(standardMeta.company).toBe("Acme Games");
		expect(standardMeta.jobKey).toBe("greenhouse:1234567");
	});

	test("resolves required MyGreenhouse country and location fields in distillDom and adapters", () => {
		const url = "https://careers.example.com/apply";
		const doc = createDoc(url, myGreenhouseHtml);
		const summary = distillDom(doc, url);

		expect(summary.atsPlatform).toBe("greenhouse");
		expect(summary.role).toBe("Data and Analytics Analyst");
		expect(summary.company).toBe("Example Analytics Corp");

		const countryField = summary.fields.find((f) => f.id === "react-select-phone-country-input");
		expect(countryField).toBeDefined();
		if (countryField) {
			expect(greenhouseAdapter.resolveCanonicalKey(countryField)).toBe("country");
			expect(genericAdapter.resolveCanonicalKey(countryField)).toBe("country");
		}

		const locationField = summary.fields.find((f) => f.id === "current_location_text");
		expect(locationField).toBeDefined();
		if (locationField) {
			expect(greenhouseAdapter.resolveCanonicalKey(locationField)).toBe("location");
			expect(genericAdapter.resolveCanonicalKey(locationField)).toBe("location");
		}

		// Generic adapter also resolves Country * combobox with phone-country ID
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					id: "react-select-phone-country-input",
					label: "Country *",
					normalizedLabel: "country",
					kind: "combobox",
				}),
			),
		).toBe("country");

		// Location rule matches opaque Greenhouse IDs with "currently located" wording and underscore-delimited IDs
		expect(
			greenhouseAdapter.resolveCanonicalKey(
				makeField({
					id: "question_123456",
					name: "question_123456",
					label: "Where are you currently located in the United States? CITY, STATE? *",
					normalizedLabel: "where are you currently located in the united states city state",
					kind: "text",
				}),
			),
		).toBe("location");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					id: "current_location_text",
					name: "current_location_text",
					kind: "text",
				}),
			),
		).toBe("location");
	});

	test("preserves phoneCountryCode, experienceLocation, and relocation/textarea exclusions", () => {
		// Dial-code fields still route to phoneCountryCode, never country
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Country Code",
					normalizedLabel: "country code",
					kind: "combobox",
				}),
			),
		).toBe("phoneCountryCode");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Phone Country Code",
					normalizedLabel: "phone country code",
					id: "phone_country_code",
					kind: "select",
				}),
			),
		).toBe("phoneCountryCode");
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Country",
					normalizedLabel: "country",
					name: "phone_number",
					kind: "select",
				}),
			),
		).toBeNull();

		// Experience location is not hijacked by personal location
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Work Location",
					normalizedLabel: "work location",
					id: "work_location_input",
					kind: "text",
				}),
			),
		).toBe("experienceLocation");

		// Relocation text inputs and open-ended location textareas remain null
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Relocation",
					normalizedLabel: "relocation",
					id: "relocation_details",
					kind: "text",
				}),
			),
		).toBeNull();
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Where are you currently located and what are your relocation plans?",
					normalizedLabel: "where are you currently located and what are your relocation plans",
					kind: "textarea",
					isOpenEnded: true,
				}),
			),
		).toBeNull();
	});

	test("enforces shared work-authorization guards in validateCanonicalKeyForField for Workday and Rippling", () => {
		const combinedWorkdayField = makeField({
			automationId: "workAuthorization",
			label:
				"Are you legally authorized to work in the United States without requiring visa sponsorship?",
			normalizedLabel:
				"are you legally authorized to work in the united states without requiring visa sponsorship",
			kind: "select",
		});
		const combinedRipplingAuthField = makeField({
			name: "work_authorization",
			label:
				"Are you legally authorized to work in the United States without requiring visa sponsorship?",
			normalizedLabel:
				"are you legally authorized to work in the united states without requiring visa sponsorship",
			kind: "select",
		});
		const combinedRipplingSponsorshipField = makeField({
			name: "requires_sponsorship",
			label:
				"Are you legally authorized to work in the United States without requiring visa sponsorship?",
			normalizedLabel:
				"are you legally authorized to work in the united states without requiring visa sponsorship",
			kind: "select",
		});
		const workdayStatusField = makeField({
			automationId: "workAuthorization",
			label: "Work Authorization Status",
			normalizedLabel: "work authorization status",
			kind: "select",
		});
		const ripplingStatusField = makeField({
			name: "work_authorization",
			label: "Work Authorization Status",
			normalizedLabel: "work authorization status",
			kind: "select",
		});
		const workdayPureSponsorshipField = makeField({
			automationId: "workAuthorization",
			label: "Will you now or in the future require sponsorship for employment visa status?",
			normalizedLabel:
				"will you now or in the future require sponsorship for employment visa status",
			kind: "select",
		});

		// Direct validation rejects mis-mapped authorizedInUS and requiresSponsorship keys
		expect(validateCanonicalKeyForField("authorizedInUS", combinedWorkdayField)).toBeNull();
		expect(validateCanonicalKeyForField("authorizedInUS", combinedRipplingAuthField)).toBeNull();
		expect(
			validateCanonicalKeyForField("requiresSponsorship", combinedRipplingSponsorshipField),
		).toBeNull();
		expect(validateCanonicalKeyForField("authorizedInUS", workdayStatusField)).toBeNull();
		expect(validateCanonicalKeyForField("authorizedInUS", ripplingStatusField)).toBeNull();
		expect(validateCanonicalKeyForField("authorizedInUS", workdayPureSponsorshipField)).toBeNull();

		// Workday and Rippling fall through to resolveGenericCanonicalKey identically to genericAdapter
		expect(workdayAdapter.resolveCanonicalKey(combinedWorkdayField)).toBe(
			genericAdapter.resolveCanonicalKey(combinedWorkdayField),
		);
		expect(workdayAdapter.resolveCanonicalKey(combinedWorkdayField)).toBe(
			"authorizedWithoutSponsorship",
		);
		expect(ripplingAdapter.resolveCanonicalKey(combinedRipplingAuthField)).toBe(
			genericAdapter.resolveCanonicalKey(combinedRipplingAuthField),
		);
		expect(ripplingAdapter.resolveCanonicalKey(combinedRipplingAuthField)).toBe(
			"authorizedWithoutSponsorship",
		);
		expect(ripplingAdapter.resolveCanonicalKey(combinedRipplingSponsorshipField)).toBe(
			genericAdapter.resolveCanonicalKey(combinedRipplingSponsorshipField),
		);
		expect(ripplingAdapter.resolveCanonicalKey(combinedRipplingSponsorshipField)).toBe(
			"authorizedWithoutSponsorship",
		);
		expect(workdayAdapter.resolveCanonicalKey(workdayStatusField)).toBe(
			genericAdapter.resolveCanonicalKey(workdayStatusField),
		);
		expect(workdayAdapter.resolveCanonicalKey(workdayStatusField)).toBe("visaStatus");
		expect(ripplingAdapter.resolveCanonicalKey(ripplingStatusField)).toBe(
			genericAdapter.resolveCanonicalKey(ripplingStatusField),
		);
		expect(ripplingAdapter.resolveCanonicalKey(ripplingStatusField)).toBe("visaStatus");
		expect(workdayAdapter.resolveCanonicalKey(workdayPureSponsorshipField)).toBe(
			genericAdapter.resolveCanonicalKey(workdayPureSponsorshipField),
		);
		expect(workdayAdapter.resolveCanonicalKey(workdayPureSponsorshipField)).toBe(
			"requiresSponsorship",
		);

		// Unambiguous direct-map work-authorization and sponsorship fields remain intact
		expect(
			workdayAdapter.resolveCanonicalKey(
				makeField({ automationId: "workAuthorization", label: "", kind: "select" }),
			),
		).toBe("authorizedInUS");
		expect(
			workdayAdapter.resolveCanonicalKey(
				makeField({
					automationId: "authorizedToWork",
					label: "Are you legally authorized to work in the United States?",
					normalizedLabel: "are you legally authorized to work in the united states",
					kind: "select",
				}),
			),
		).toBe("authorizedInUS");
		expect(
			workdayAdapter.resolveCanonicalKey(
				makeField({ automationId: "sponsorship", label: "", kind: "select" }),
			),
		).toBe("requiresSponsorship");
		expect(
			ripplingAdapter.resolveCanonicalKey(
				makeField({
					name: "work_authorization",
					label: "Work Authorization",
					normalizedLabel: "work authorization",
					kind: "select",
				}),
			),
		).toBe("authorizedInUS");
		expect(
			ripplingAdapter.resolveCanonicalKey(
				makeField({
					name: "requires_sponsorship",
					label: "Will you require visa sponsorship?",
					normalizedLabel: "will you require visa sponsorship",
					kind: "select",
				}),
			),
		).toBe("requiresSponsorship");
		expect(
			ripplingAdapter.resolveCanonicalKey(
				makeField({ name: "sponsorship", label: "", kind: "select" }),
			),
		).toBe("requiresSponsorship");
	});
});

describe("Workday split date ancestor guard and date segment hints", () => {
	test("blocks noticePeriod on month, day, and year split date sub-inputs inside formField-availableStartDate", () => {
		const doc = createDoc(
			"https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Engineer/apply",
			`
			<div data-automation-id="workdayApplication">
				<div data-automation-id="formField-availableStartDate">
					<input id="avail-month" data-automation-id="dateSectionMonth-input" role="spinbutton" aria-label="Month" placeholder="MM" type="text" />
					<input id="avail-day" data-automation-id="dateSectionDay-input" role="spinbutton" aria-label="Day" placeholder="DD" type="text" />
					<input id="avail-year" data-automation-id="dateSectionYear-input" role="spinbutton" aria-label="Year" placeholder="YYYY" type="text" />
					<input id="avail-native-date" type="date" />
				</div>
				<div data-automation-id="workExperienceSection">
					<div data-automation-id="workExperience-1">
						<div data-automation-id="formField-startDate">
							<input id="exp-month" data-automation-id="dateSectionMonth-input" role="spinbutton" aria-label="Month" placeholder="MM" type="text" />
						</div>
					</div>
				</div>
				<div data-automation-id="educationSection">
					<div data-automation-id="education-1">
						<div data-automation-id="formField-endDate">
							<input id="edu-year" data-automation-id="dateSectionYear-input" role="spinbutton" aria-label="Year" placeholder="YYYY" type="text" />
						</div>
					</div>
				</div>
			</div>
			`,
		);

		const splitInputs = [
			{
				id: "avail-month",
				automationId: "dateSectionMonth-input",
				ariaLabel: "Month",
				placeholder: "MM",
			},
			{
				id: "avail-day",
				automationId: "dateSectionDay-input",
				ariaLabel: "Day",
				placeholder: "DD",
			},
			{
				id: "avail-year",
				automationId: "dateSectionYear-input",
				ariaLabel: "Year",
				placeholder: "YYYY",
			},
		] as const;

		for (const sub of splitInputs) {
			const el = doc.getElementById(sub.id);
			expect(el).not.toBeNull();
			for (const kind of ["text", "number"] as const) {
				expect(
					workdayAdapter.resolveCanonicalKey(
						makeField({
							id: sub.id,
							name: sub.automationId,
							automationId: sub.automationId,
							ariaLabel: sub.ariaLabel,
							placeholder: sub.placeholder,
							kind,
						}),
						el,
					),
				).toBeNull();
			}
		}

		// Non-split availableStartDate text field and native date input still resolve to noticePeriod
		expect(
			workdayAdapter.resolveCanonicalKey(
				makeField({
					id: "availableStartDate",
					name: "availableStartDate",
					automationId: "availableStartDate",
					label: "Available Start Date",
					normalizedLabel: "available start date",
					kind: "text",
				}),
			),
		).toBe("noticePeriod");

		const nativeDateEl = doc.getElementById("avail-native-date");
		expect(nativeDateEl).not.toBeNull();
		expect(
			workdayAdapter.resolveCanonicalKey(
				makeField({
					id: "avail-native-date",
					label: "Available Start Date",
					normalizedLabel: "available start date",
					kind: "date",
				}),
				nativeDateEl,
			),
		).toBe("noticePeriod");

		// Repeater split date inputs for workExperience and education remain intact
		const expMonthEl = doc.getElementById("exp-month");
		expect(expMonthEl).not.toBeNull();
		expect(
			workdayAdapter.resolveCanonicalKey(
				makeField({
					id: "exp-month",
					name: "dateSectionMonth-input",
					automationId: "dateSectionMonth-input",
					ariaLabel: "Month",
					placeholder: "MM",
					kind: "text",
				}),
				expMonthEl,
			),
		).toBe("experienceStartDate");

		const eduYearEl = doc.getElementById("edu-year");
		expect(eduYearEl).not.toBeNull();
		expect(
			workdayAdapter.resolveCanonicalKey(
				makeField({
					id: "edu-year",
					name: "dateSectionYear-input",
					automationId: "dateSectionYear-input",
					ariaLabel: "Year",
					placeholder: "YYYY",
					kind: "text",
				}),
				eduYearEl,
			),
		).toBe("educationEndDate");
	});

	test("resolves date segments on spinbuttons with both aria-label and placeholder, single attribute, and rejects conflicting hints", () => {
		const doc = createDoc(
			"https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Engineer/apply",
			`
			<div>
				<input id="spin-month" role="spinbutton" type="text" />
				<input id="spin-day" role="spinbutton" type="text" />
				<input id="spin-year" role="spinbutton" type="text" />
			</div>
			`,
		);
		const spinMonth = doc.getElementById("spin-month");
		const spinDay = doc.getElementById("spin-day");
		const spinYear = doc.getElementById("spin-year");

		// Both aria-label and placeholder set and consistent
		expect(
			workdayAdapter.resolveDateSegment?.(
				makeField({ ariaLabel: "Month", placeholder: "MM", kind: "text" }),
				spinMonth,
			),
		).toBe("month");
		expect(
			workdayAdapter.resolveDateSegment?.(
				makeField({ ariaLabel: "Day", placeholder: "DD", kind: "text" }),
				spinDay,
			),
		).toBe("day");
		expect(
			workdayAdapter.resolveDateSegment?.(
				makeField({ ariaLabel: "Year", placeholder: "YYYY", kind: "text" }),
				spinYear,
			),
		).toBe("year");

		// Only one attribute set
		expect(
			workdayAdapter.resolveDateSegment?.(
				makeField({ ariaLabel: "Month", placeholder: "", kind: "text" }),
				spinMonth,
			),
		).toBe("month");
		expect(
			workdayAdapter.resolveDateSegment?.(
				makeField({ ariaLabel: "", placeholder: "DD", kind: "text" }),
				spinDay,
			),
		).toBe("day");
		expect(
			workdayAdapter.resolveDateSegment?.(
				makeField({ ariaLabel: "Year", placeholder: "", kind: "text" }),
				spinYear,
			),
		).toBe("year");

		// Conflicting aria-label and placeholder return null
		expect(
			workdayAdapter.resolveDateSegment?.(
				makeField({ ariaLabel: "Month", placeholder: "DD", kind: "text" }),
				spinMonth,
			),
		).toBeNull();
		expect(
			workdayAdapter.resolveDateSegment?.(
				makeField({ ariaLabel: "Day", placeholder: "YYYY", kind: "text" }),
				spinDay,
			),
		).toBeNull();
		expect(
			workdayAdapter.resolveDateSegment?.(
				makeField({ ariaLabel: "Year", placeholder: "MM", kind: "text" }),
				spinYear,
			),
		).toBeNull();
	});

	test("scopes OPEN_ENDED_ELIGIBLE_FIELD_KINDS and validateCanonicalKeyForField open-ended rejection to free-text controls", () => {
		expect(OPEN_ENDED_ELIGIBLE_FIELD_KINDS.has("textarea")).toBe(true);
		expect(OPEN_ENDED_ELIGIBLE_FIELD_KINDS.has("text")).toBe(true);
		for (const structuredKind of [
			"select",
			"combobox",
			"checkbox",
			"radio",
			"file",
			"number",
			"date",
			"email",
			"tel",
			"url",
		] as const) {
			expect(OPEN_ENDED_ELIGIBLE_FIELD_KINDS.has(structuredKind)).toBe(false);
		}

		// Defense-in-depth: synthetic FieldIdentity with isOpenEnded: true on structured controls
		expect(
			validateCanonicalKeyForField(
				"referralSource",
				makeField({
					label: "Tell us how you heard about this role",
					normalizedLabel: "tell us how you heard about this role",
					kind: "select",
					isOpenEnded: true,
				}),
			),
		).toBe("referralSource");

		expect(
			validateCanonicalKeyForField(
				"visaStatus",
				makeField({
					label: "Please describe your current visa status",
					normalizedLabel: "please describe your current visa status",
					kind: "combobox",
					isOpenEnded: true,
				}),
			),
		).toBe("visaStatus");

		expect(
			validateCanonicalKeyForField(
				"willingToRelocate",
				makeField({
					label: "Additional Information — I am willing to relocate",
					normalizedLabel: "additional information i am willing to relocate",
					kind: "checkbox",
					isOpenEnded: true,
				}),
			),
		).toBe("willingToRelocate");

		expect(
			validateCanonicalKeyForField(
				"salaryExpectation",
				makeField({
					label: "Tell us your desired salary",
					normalizedLabel: "tell us your desired salary",
					kind: "number",
					isOpenEnded: true,
				}),
			),
		).toBe("salaryExpectation");

		// Combined resume/cover-letter file input resolves resumeFile even with isOpenEnded: true
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Upload Resume / Cover Letter",
					normalizedLabel: "upload resume cover letter",
					kind: "file",
					isOpenEnded: true,
				}),
			),
		).toBe("resumeFile");

		// Pure cover-letter file input stays excluded from resumeFile
		expect(
			genericAdapter.resolveCanonicalKey(
				makeField({
					label: "Upload Cover Letter",
					normalizedLabel: "upload cover letter",
					kind: "file",
					isOpenEnded: true,
				}),
			),
		).toBeNull();

		// Legal/consent checkbox inside "Additional Information" remains blocked
		expect(
			validateCanonicalKeyForField(
				"willingToRelocate",
				makeField({
					label: "Additional Information — I agree to the privacy policy and data processing terms",
					normalizedLabel:
						"additional information i agree to the privacy policy and data processing terms",
					kind: "checkbox",
					isOpenEnded: true,
				}),
			),
		).toBeNull();

		// Free-text controls with isOpenEnded: true still reject non-open-ended canonical keys
		expect(
			validateCanonicalKeyForField(
				"referralSource",
				makeField({
					label: "Tell us how you heard about this role",
					normalizedLabel: "tell us how you heard about this role",
					kind: "text",
					isOpenEnded: true,
				}),
			),
		).toBeNull();
		expect(
			validateCanonicalKeyForField(
				"currentCompany",
				makeField({
					label: "Why do you want to join our organization?",
					normalizedLabel: "why do you want to join our organization",
					kind: "textarea",
					isOpenEnded: true,
				}),
			),
		).toBeNull();
		// Open-ended-allowed keys on free-text controls remain valid
		expect(
			validateCanonicalKeyForField(
				"experienceDescription",
				makeField({
					label: "Describe your experience",
					normalizedLabel: "describe your experience",
					kind: "textarea",
					isOpenEnded: true,
				}),
			),
		).toBe("experienceDescription");
	});
});

describe("non-personal location exclusions and canonical contract guards", () => {
	const ALL_ADAPTERS: readonly AtsAdapter[] = [
		genericAdapter,
		greenhouseAdapter,
		leverAdapter,
		ashbyAdapter,
		workdayAdapter,
		icimsAdapter,
		smartrecruitersAdapter,
		bamboohrAdapter,
		taleoAdapter,
		ripplingAdapter,
		workableAdapter,
	];

	const REPRODUCED_NON_PERSONAL_LOCATION_LABELS = [
		"Preferred work location",
		"Desired job location",
		"Relocation work location",
		"Preferred office location",
		"Office location",
		"Work location (Remote / Hybrid / Onsite)",
		"Which office location are you applying for?",
	] as const;

	const EXTRA_NON_PERSONAL_LOCATION_LABELS = [
		"Headquarters location",
		"Campus location",
		"Regional hub location",
		"Branch location",
		"On-site work location",
		"In-person work location",
		"Location preference",
	] as const;

	test("returns null across all 11 ATS adapters for all 7 reproduced non-personal location prompts and modifiers", () => {
		for (const label of [
			...REPRODUCED_NON_PERSONAL_LOCATION_LABELS,
			...EXTRA_NON_PERSONAL_LOCATION_LABELS,
		]) {
			const normalizedLabel = label
				.toLowerCase()
				.replace(/[^a-z0-9\s]/g, " ")
				.replace(/\s+/g, " ")
				.trim();
			const textField = makeField({ label, normalizedLabel, kind: "text" });
			for (const adapter of ALL_ADAPTERS) {
				expect(adapter.resolveCanonicalKey(textField)).toBeNull();
			}
			// Non-relocation preference/office/arrangement labels also return null on combobox and select controls
			if (!/relocat/i.test(label)) {
				for (const kind of ["combobox", "select"] as const) {
					const choiceField = makeField({ label, normalizedLabel, kind });
					for (const adapter of ALL_ADAPTERS) {
						expect(adapter.resolveCanonicalKey(choiceField)).toBeNull();
					}
				}
			}
		}
	});

	test("rejects bare name='location' and id='location' fields when labeled with office, preference, relocation, or work-arrangement terms", () => {
		const directMapAdapters: readonly AtsAdapter[] = [
			greenhouseAdapter,
			leverAdapter,
			workdayAdapter,
			ripplingAdapter,
			workableAdapter,
			smartrecruitersAdapter,
		];

		for (const label of [...REPRODUCED_NON_PERSONAL_LOCATION_LABELS, "Work arrangement location"]) {
			const normalizedLabel = label
				.toLowerCase()
				.replace(/[^a-z0-9\s]/g, " ")
				.replace(/\s+/g, " ")
				.trim();
			for (const attrOverride of [
				{ id: "location" },
				{ name: "location" },
				{ id: "location", name: "location", automationId: "location" },
			]) {
				const textField = makeField({
					...attrOverride,
					label,
					normalizedLabel,
					kind: "text",
				});
				const comboField = makeField({
					...attrOverride,
					label,
					normalizedLabel,
					kind: "combobox",
				});
				expect(validateCanonicalKeyForField("location", textField)).toBeNull();
				expect(validateCanonicalKeyForField("experienceLocation", textField)).toBeNull();
				expect(validateCanonicalKeyForField("location", comboField)).toBeNull();
				expect(validateCanonicalKeyForField("experienceLocation", comboField)).toBeNull();
				for (const adapter of directMapAdapters) {
					if (!/work arrangement/i.test(label)) {
						expect(adapter.resolveCanonicalKey(textField)).toBeNull();
					}
					if (!/relocat|work arrangement/i.test(label)) {
						expect(adapter.resolveCanonicalKey(comboField)).toBeNull();
					}
				}
			}
		}
	});

	test("preserves valid personal location and work-history experienceLocation mappings", () => {
		const personalCases: Array<{ field: FieldIdentity; expected: CanonicalFieldKey }> = [
			{
				field: makeField({ label: "Location", normalizedLabel: "location", kind: "text" }),
				expected: "location",
			},
			{
				field: makeField({
					label: "Current location",
					normalizedLabel: "current location",
					kind: "text",
				}),
				expected: "location",
			},
			{
				field: makeField({
					label: "Where are you currently located?",
					normalizedLabel: "where are you currently located",
					kind: "text",
				}),
				expected: "location",
			},
			{
				field: makeField({
					id: "current_location_text",
					name: "current_location_text",
					kind: "text",
				}),
				expected: "location",
			},
			{
				field: makeField({
					label: "Role location",
					normalizedLabel: "role location",
					kind: "text",
				}),
				expected: "experienceLocation",
			},
			{
				field: makeField({
					label: "Work location",
					normalizedLabel: "work location",
					kind: "text",
				}),
				expected: "experienceLocation",
			},
		];

		for (const { field, expected } of personalCases) {
			expect(genericAdapter.resolveCanonicalKey(field)).toBe(expected);
			expect(greenhouseAdapter.resolveCanonicalKey(field)).toBe(expected);
			expect(validateCanonicalKeyForField(expected, field)).toBe(expected);
		}

		// Workday workExperience-1--location continues to resolve to experienceLocation
		expect(
			workdayAdapter.resolveCanonicalKey(
				makeField({
					id: "workExperience-1--location",
					name: "location",
					automationId: "workExperience-1--location",
					label: "Location",
					normalizedLabel: "location",
					kind: "text",
				}),
			),
		).toBe("experienceLocation");
	});
});

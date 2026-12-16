import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { detectAdapter, distillDom } from "../domDistiller";
import { bamboohrAdapter } from "./bamboohr";
import { icimsAdapter } from "./icims";
import { ripplingAdapter } from "./rippling";
import { smartrecruitersAdapter } from "./smartrecruiters";
import { taleoAdapter } from "./taleo";
import type { AtsAdapter, FieldIdentity } from "./types";
import { workableAdapter } from "./workable";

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

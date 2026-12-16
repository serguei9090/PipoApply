import { describe, expect, it } from "bun:test";
import type { ApplicationHistoryEntry } from "../../src/core/schema";
import {
	buildRoleFingerprint,
	extractJobKey,
	findDuplicateApplication,
	normalizeCanonicalUrl,
} from "../../src/features/history/utils/historyDedup";
import { parseMarkdownResume } from "../../src/features/vault/utils/markdownParser";
import { parseResumeText } from "../../src/features/vault/utils/pdfParser";

describe("parseResumeText (PDF text heuristics)", () => {
	it("extracts personal contact info, summary, experience, education, and skills", () => {
		const sampleText = [
			"Jane Doe",
			"jane.doe@example.com | (555) 123-4567 | https://linkedin.com/in/janedoe | https://github.com/janedoe",
			"",
			"SUMMARY",
			"Senior Data Analyst focused on mobile gaming and ad monetization.",
			"",
			"WORK EXPERIENCE",
			"Senior Data Analyst | Acme Games | Jan 2022 - Present",
			"- Built Snowflake + dbt pipelines for ad revenue attribution.",
			"- Improved ARPDAU by 14% across iOS and Android.",
			"",
			"EDUCATION",
			"University of Florida | PhD | Statistics | 2016 - 2020",
			"",
			"TECHNICAL SKILLS",
			"Languages: SQL, Python, TypeScript",
			"BI & Cloud: Snowflake, Looker, Hex, dbt",
		].join("\n");

		const { profilePatch, variant } = parseResumeText(sampleText, {
			fileName: "Jane_Doe_Senior.pdf",
			blobKey: "blob-1",
		});

		expect(profilePatch.personal?.fullName).toBe("Jane Doe");
		expect(profilePatch.personal?.firstName).toBe("Jane");
		expect(profilePatch.personal?.lastName).toBe("Doe");
		expect(profilePatch.personal?.email).toBe("jane.doe@example.com");
		expect(profilePatch.personal?.phone).toBe("(555) 123-4567");
		expect(profilePatch.personal?.linkedinUrl).toBe("https://linkedin.com/in/janedoe");
		expect(profilePatch.personal?.githubUrl).toBe("https://github.com/janedoe");

		expect(profilePatch.experience?.length).toBe(1);
		expect(profilePatch.experience?.[0]?.title).toBe("Senior Data Analyst");
		expect(profilePatch.experience?.[0]?.company).toBe("Acme Games");
		expect(profilePatch.experience?.[0]?.current).toBe(true);
		expect(profilePatch.experience?.[0]?.bullets.length).toBe(2);

		expect(profilePatch.education?.length).toBe(1);
		expect(profilePatch.education?.[0]?.school).toBe("University of Florida");
		expect(profilePatch.education?.[0]?.degree).toBe("PhD");

		expect(variant.name).toBe("Jane_Doe_Senior");
		expect(variant.blobKey).toBe("blob-1");
		expect(variant.skills).toContain("SQL");
		expect(variant.skills).toContain("Snowflake");
		expect(variant.summary).toContain("Senior Data Analyst");
	});

	it("handles real-world PDF quirks: schemeless URLs, two-line headers, dropped bullets, degree-first education, and section boundaries", () => {
		const realWorldText = [
			"Cinthya Rodriguez, PhD",
			"Miami, FL | cinthya@example.com | (305) 555-0199 | linkedin.com/in/cinthya-rodriguez | github.com/crhdez",
			"",
			"CORE COMPETENCIES & TECHNICAL STACK",
			"Analytics: SQL (Snowflake), Python (Pandas), dbt, Looker, Hex",
			"",
			"PROFESSIONAL EXPERIENCE",
			"Senior Data Analyst | Stillfront Group",
			"Miami, FL | Oct 2021 – Oct 2024",
			"Ad Monetization: Owned waterfall optimization and mediation testing at scale across",
			"AppLovin MAX and LevelPlay, improving ARPDAU by 14%.",
			"Collaborated with product teams at multiple studios to launch live-ops A/B tests and",
			"automated executive dashboards in Looker.",
			"",
			"Associate Professor — Universidad de Cienfuegos",
			"Cienfuegos, Cuba | Sep 2011 – Sep 2021",
			"Led quantitative research methods courses and mentored graduate students at the faculty of education.",
			"",
			"EDUCATION",
			"Doctor of Science (PhD) — Universidad de Cienfuegos, Cuba (Jan 2017 – Jun 2019)",
			"Master's Degree, Education — Universidad de Cienfuegos, Cuba (Jan 2014 – Jun 2016)",
			"",
			"SELECTED CERTIFICATIONS",
			"Snowflake SnowPro Core Certification (2024)",
			"Google Data Analytics Professional Certificate",
			"",
			"AWARDS",
			"National Science Research Award (2019)",
			"",
			"PROJECTS",
			"Ad Monetization Analytics Dashboard — React & SQL",
		].join("\n");

		const { profilePatch, variant } = parseResumeText(realWorldText, {
			fileName: "Cinthya_Rodriguez_Senior.pdf",
		});

		// Fix 6: schemeless LinkedIn and GitHub URLs get https:// prepended
		expect(profilePatch.personal?.linkedinUrl).toBe("https://linkedin.com/in/cinthya-rodriguez");
		expect(profilePatch.personal?.githubUrl).toBe("https://github.com/crhdez");

		// Fix 5: CORE COMPETENCIES & TECHNICAL STACK maps to skills
		expect(variant.skills).toContain("SQL (Snowflake)");
		expect(variant.skills).toContain("dbt");
		expect(variant.skills).toContain("Looker");

		// Fixes 1, 2, 3: exactly 2 roles (no fake roles from " at " or line 2 metadata),
		// two-line headers merged, and dropped-bullet lines preserved with wrapped continuations
		expect(profilePatch.experience?.length).toBe(2);

		const role1 = profilePatch.experience?.[0];
		expect(role1?.title).toBe("Senior Data Analyst");
		expect(role1?.company).toBe("Stillfront Group");
		expect(role1?.location).toBe("Miami, FL");
		expect(role1?.startDate).toBe("Oct 2021");
		expect(role1?.endDate).toBe("Oct 2024");
		expect(role1?.current).toBe(false);
		expect(role1?.summary).toBe("");
		expect(role1?.bullets).toEqual([
			"Ad Monetization: Owned waterfall optimization and mediation testing at scale across AppLovin MAX and LevelPlay, improving ARPDAU by 14%.",
			"Collaborated with product teams at multiple studios to launch live-ops A/B tests and automated executive dashboards in Looker.",
		]);

		const role2 = profilePatch.experience?.[1];
		expect(role2?.title).toBe("Associate Professor");
		expect(role2?.company).toBe("Universidad de Cienfuegos");
		expect(role2?.location).toBe("Cienfuegos, Cuba");
		expect(role2?.startDate).toBe("Sep 2011");
		expect(role2?.endDate).toBe("Sep 2021");
		expect(role2?.bullets).toEqual([
			"Led quantitative research methods courses and mentored graduate students at the faculty of education.",
		]);

		// Fixes 4 & 5: degree-first education parsed cleanly without leftover "()",
		// and certifications/awards/projects do not bleed into education
		expect(profilePatch.education?.length).toBe(2);
		expect(profilePatch.education?.[0]).toMatchObject({
			school: "Universidad de Cienfuegos, Cuba",
			degree: "Doctor of Science (PhD)",
			fieldOfStudy: "",
			startDate: "Jan 2017",
			endDate: "Jun 2019",
		});
		expect(profilePatch.education?.[1]).toMatchObject({
			school: "Universidad de Cienfuegos, Cuba",
			degree: "Master's Degree",
			fieldOfStudy: "Education",
			startDate: "Jan 2014",
			endDate: "Jun 2016",
		});
	});

	it('parses education lines using "in" separator and wrapped multi-line entries', () => {
		const rawText = [
			"Jane Doe",
			"jane@example.com",
			"",
			"EDUCATION",
			"Master's Degree, Education",
			"— Universidad de Cienfuegos, Cuba",
			"(Jan 2014 – Jun 2016)",
			"Bachelor of Science (B.S.) in Computer Engineering",
			"— Universidad de Cienfuegos, Cuba",
			"(Sep 2006 – Jul 2011)",
		].join("\n");

		const { profilePatch } = parseResumeText(rawText, { fileName: "edu.pdf" });
		expect(profilePatch.education?.length).toBe(2);
		expect(profilePatch.education?.[0]).toMatchObject({
			school: "Universidad de Cienfuegos, Cuba",
			degree: "Master's Degree",
			fieldOfStudy: "Education",
			startDate: "Jan 2014",
			endDate: "Jun 2016",
		});
		expect(profilePatch.education?.[1]).toMatchObject({
			school: "Universidad de Cienfuegos, Cuba",
			degree: "Bachelor of Science (B.S.)",
			fieldOfStudy: "Computer Engineering",
			startDate: "Sep 2006",
			endDate: "Jul 2011",
		});
	});
});

describe("parseMarkdownResume", () => {
	it("parses headings, markdown links, experience bullets, education, and skills", () => {
		const md = [
			"# Jane Doe",
			"jane.doe@example.com | 555-987-6543 | [LinkedIn](https://www.linkedin.com/in/janedoe) | [Portfolio](https://janedoe.dev)",
			"",
			"## Summary",
			"Analytics leader specializing in experimentation and SQL.",
			"",
			"## Experience",
			"### Lead Data Analyst | Studio Nova",
			"*Mar 2021 - Present | Remote*",
			"- Designed **A/B testing** framework for live-ops events.",
			"- Automated weekly executive dashboards in Looker.",
			"",
			"## Education",
			"- MIT | MS | Data Science | 2019",
			"",
			"## Skills",
			"- **Core:** SQL, Python, dbt, Airflow",
		].join("\n");

		const { profilePatch, variant } = parseMarkdownResume(md, { fileName: "base_resume.md" });

		expect(profilePatch.personal?.fullName).toBe("Jane Doe");
		expect(profilePatch.personal?.email).toBe("jane.doe@example.com");
		expect(profilePatch.personal?.linkedinUrl).toBe("https://www.linkedin.com/in/janedoe");
		expect(profilePatch.personal?.portfolioUrl).toBe("https://janedoe.dev");

		expect(profilePatch.experience?.length).toBe(1);
		expect(profilePatch.experience?.[0]?.title).toBe("Lead Data Analyst");
		expect(profilePatch.experience?.[0]?.company).toBe("Studio Nova");
		expect(profilePatch.experience?.[0]?.startDate).toBe("Mar 2021");
		expect(profilePatch.experience?.[0]?.current).toBe(true);
		expect(profilePatch.experience?.[0]?.location).toBe("Remote");
		expect(profilePatch.experience?.[0]?.bullets[0]).toBe(
			"Designed A/B testing framework for live-ops events.",
		);

		expect(profilePatch.education?.length).toBe(1);
		expect(profilePatch.education?.[0]?.school).toBe("MIT");
		expect(variant.skills).toEqual(["SQL", "Python", "dbt", "Airflow"]);
		expect(variant.mimeType).toBe("text/markdown");
	});

	it("extracts scheme-less LinkedIn and GitHub links identically to PDF imports", () => {
		const md = [
			"# Alex Rivera",
			"alex@example.com | (415) 555-0142 | linkedin.com/in/alex-rivera | www.github.com/arivera",
			"",
			"## Skills",
			"- TypeScript, React, SQL",
		].join("\n");

		const pdfText = [
			"Alex Rivera",
			"alex@example.com | (415) 555-0142 | linkedin.com/in/alex-rivera | www.github.com/arivera",
			"",
			"SKILLS",
			"TypeScript, React, SQL",
		].join("\n");

		const mdResult = parseMarkdownResume(md, { fileName: "alex.md" });
		const pdfResult = parseResumeText(pdfText, { fileName: "alex.pdf" });

		expect(mdResult.profilePatch.personal?.linkedinUrl).toBe("https://linkedin.com/in/alex-rivera");
		expect(mdResult.profilePatch.personal?.githubUrl).toBe("https://www.github.com/arivera");
		expect(mdResult.profilePatch.personal?.linkedinUrl).toBe(
			pdfResult.profilePatch.personal?.linkedinUrl,
		);
		expect(mdResult.profilePatch.personal?.githubUrl).toBe(
			pdfResult.profilePatch.personal?.githubUrl,
		);
	});

	it("populates all PersonalInfoSchema defaults and uses TextEncoder byte length for fallback size", () => {
		const multiByteMd = "# José García\n## Summary\nAnalista de datos — España";
		const multiBytePdf = "José García\nSUMMARY\nAnalista de datos — España";

		const mdResult = parseMarkdownResume(multiByteMd);
		const pdfResult = parseResumeText(multiBytePdf);

		const expectedDefaults = {
			firstName: "José",
			lastName: "García",
			preferredName: "",
			fullName: "José García",
			email: "",
			phone: "",
			location: "",
			city: "",
			state: "",
			country: "",
			postalCode: "",
			linkedinUrl: "",
			githubUrl: "",
			portfolioUrl: "",
			websiteUrl: "",
		};

		expect(mdResult.profilePatch.personal).toEqual(expectedDefaults);
		expect(pdfResult.profilePatch.personal).toEqual(expectedDefaults);

		expect(mdResult.variant.fileSizeBytes).toBe(new TextEncoder().encode(multiByteMd).byteLength);
		expect(pdfResult.variant.fileSizeBytes).toBe(new TextEncoder().encode(multiBytePdf).byteLength);
		expect(pdfResult.variant.fileSizeBytes).toBeGreaterThan(multiBytePdf.length);
	});
});

describe("historyDedup", () => {
	it("normalizes canonical URLs by stripping tracking params, hash, and trailing slashes", () => {
		const normalized = normalizeCanonicalUrl(
			"https://Job-Boards.Greenhouse.io/acme/jobs/123456/?utm_source=linkedin&gh_src=abc#app",
		);
		expect(normalized).toBe("https://job-boards.greenhouse.io/acme/jobs/123456");
	});

	it("extracts ATS jobKeys for Greenhouse, Lever, and Ashby", () => {
		expect(extractJobKey("https://job-boards.greenhouse.io/acme/jobs/7654321?gh_src=x")).toEqual({
			atsPlatform: "greenhouse",
			jobKey: "greenhouse:7654321",
		});
		expect(extractJobKey("https://acme.com/careers?gh_jid=998877")).toEqual({
			atsPlatform: "greenhouse",
			jobKey: "greenhouse:998877",
		});
		expect(
			extractJobKey("https://jobs.lever.co/acme/123e4567-e89b-12d3-a456-426614174000/apply"),
		).toEqual({
			atsPlatform: "lever",
			jobKey: "lever:acme/123e4567-e89b-12d3-a456-426614174000",
		});
		expect(
			extractJobKey(
				"https://jobs.ashbyhq.com/acme/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/application",
			),
		).toEqual({
			atsPlatform: "ashby",
			jobKey: "ashby:acme/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
		});
	});

	it("builds normalized role fingerprints and detects exact vs soft duplicates", () => {
		expect(buildRoleFingerprint("Acme, Inc.", "Senior Data Analyst (Remote)")).toBe(
			"acme inc::senior data analyst remote",
		);

		const existing: ApplicationHistoryEntry[] = [
			{
				id: "hist-1",
				canonicalUrl: "https://job-boards.greenhouse.io/acme/jobs/55555",
				rawUrl: "https://job-boards.greenhouse.io/acme/jobs/55555",
				jobKey: "greenhouse:55555",
				roleFingerprint: "acme::senior data analyst",
				company: "Acme",
				role: "Senior Data Analyst",
				atsPlatform: "greenhouse",
				resumeVariantId: null,
				status: "submitted",
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
				notes: "",
				jobDescription: "",
				matchScore: null,
			},
		];

		// Exact match via jobKey even on a different domain (?gh_jid=55555)
		const exactByKey = findDuplicateApplication(
			{ url: "https://acme.com/careers?gh_jid=55555" },
			existing,
		);
		expect(exactByKey.matchType).toBe("exact");
		expect(exactByKey.matchedBy).toBe("jobKey");

		// Soft match via (company, role) on a different URL
		const softByRole = findDuplicateApplication(
			{
				url: "https://jobs.lever.co/acme/99999999-1111-2222-3333-444444444444",
				company: "Acme",
				role: "Senior Data Analyst",
			},
			existing,
		);
		expect(softByRole.matchType).toBe("soft");
		expect(softByRole.matchedBy).toBe("roleFingerprint");

		// No match
		const noMatch = findDuplicateApplication(
			{
				url: "https://jobs.ashbyhq.com/other/11111111-2222-3333-4444-555555555555",
				company: "Other Co",
				role: "Staff Engineer",
			},
			existing,
		);
		expect(noMatch.matchType).toBe("none");
	});
});

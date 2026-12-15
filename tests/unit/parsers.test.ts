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

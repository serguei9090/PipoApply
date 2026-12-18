import {
	BASE_ATS_FIELD_MAP,
	buildPlatformJobKey,
	formatTenantName,
	getDefaultCanonicalAliases,
	resolveMappedCanonicalKey,
	slugifyCompany,
} from "./adapterUtils";
import { extractGenericMetadata } from "./generic";
import type { AtsAdapter, CanonicalFieldKey, FieldIdentity, PageMetadata } from "./types";

const RIPPLING_FIELD_MAP: Record<string, CanonicalFieldKey> = {
	...BASE_ATS_FIELD_MAP,
	preferred_name: "preferredName",
	preferredname: "preferredName",
	full_name: "fullName",
	fullname: "fullName",
	phone_number: "phone",
	phonenumber: "phone",
	location: "location",
	postal_code: "postalCode",
	zip_code: "postalCode",
	linkedin_url: "linkedinUrl",
	github: "githubUrl",
	github_url: "githubUrl",
	portfolio: "portfolioUrl",
	portfolio_url: "portfolioUrl",
	website_url: "websiteUrl",
	work_authorization: "authorizedInUS",
	requires_sponsorship: "requiresSponsorship",
	sponsorship: "requiresSponsorship",
	salary_expectation: "salaryExpectation",
	current_company: "currentCompany",
	current_title: "currentTitle",
	race: "raceEthnicity",
	veteran_status: "veteranStatus",
	disability_status: "disabilityStatus",
};

const RIPPLING_DOM_SELECTOR = [
	'[data-testid="rippling-ats-form"]',
	'[data-testid="ats-application-form"]',
	'form[action*="rippling.com"]',
	'meta[content*="Rippling"]',
].join(", ");

const LOCALE_SEGMENT = /^[a-z]{2}(?:-[A-Z]{2})?$/;

function parseRipplingUrl(url: string): { companySlug: string; jobId: string } {
	try {
		const parsed = new URL(url);
		// Patterns:
		// https://ats.rippling.com/<company>/jobs/<uuid>
		// https://ats.rippling.com/en-US/<company>/jobs/<uuid>/apply
		const segments = parsed.pathname.split("/").filter(Boolean);
		const normalized =
			segments[0] && LOCALE_SEGMENT.test(segments[0]) ? segments.slice(1) : segments;
		const jobsIdx = normalized.findIndex((s) => s.toLowerCase() === "jobs");
		if (jobsIdx > 0) {
			return {
				companySlug: normalized[jobsIdx - 1] ?? "",
				jobId: normalized[jobsIdx + 1] ?? "",
			};
		}
		return {
			companySlug: normalized[0] ?? "",
			jobId: normalized[1] ?? "",
		};
	} catch {
		return { companySlug: "", jobId: "" };
	}
}

export const ripplingAdapter: AtsAdapter = {
	platform: "rippling",

	matches(url: string, doc: Document): boolean {
		if (/ats(?:\.[a-z0-9-]+)?\.rippling\.com/i.test(url)) return true;
		return Boolean(doc.querySelector(RIPPLING_DOM_SELECTOR));
	},

	extractMetadata(url: string, doc: Document): PageMetadata {
		const fallback = extractGenericMetadata(url, doc);
		const { companySlug, jobId } = parseRipplingUrl(url);

		const role =
			doc.querySelector('[data-testid="job-title"], h1')?.textContent?.trim() || fallback.role;

		const company =
			doc.querySelector('[data-testid="company-name"]')?.textContent?.trim() ||
			(companySlug ? formatTenantName(companySlug) : "") ||
			fallback.company;

		return {
			company,
			role,
			jobKey: buildPlatformJobKey(
				"rippling",
				companySlug.toLowerCase() || slugifyCompany(company),
				jobId,
			),
			jobDescription: fallback.jobDescription,
		};
	},

	resolveCanonicalKey(field: FieldIdentity): CanonicalFieldKey | null {
		return resolveMappedCanonicalKey(field, RIPPLING_FIELD_MAP, {
			normalizeCandidate: (candidate) =>
				candidate
					.trim()
					.toLowerCase()
					.replace(/^candidate\./, "")
					.replace(/^application\[(.*)\]$/, "$1"),
		});
	},

	getCanonicalAliases: getDefaultCanonicalAliases,

	isReactSelect(el: Element): boolean {
		return Boolean(
			el.getAttribute("role") === "combobox" ||
				el.id.startsWith("react-select-") ||
				el.closest('[data-testid*="select"], .select__control'),
		);
	},
};

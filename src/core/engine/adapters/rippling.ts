import { extractGenericMetadata, resolveGenericCanonicalKey } from "./generic";
import {
	type AtsAdapter,
	CANONICAL_ALIASES,
	type CanonicalFieldKey,
	type FieldIdentity,
	type PageMetadata,
} from "./types";

const RIPPLING_FIELD_MAP: Record<string, CanonicalFieldKey> = {
	first_name: "firstName",
	firstname: "firstName",
	last_name: "lastName",
	lastname: "lastName",
	preferred_name: "preferredName",
	preferredname: "preferredName",
	full_name: "fullName",
	fullname: "fullName",
	email: "email",
	phone: "phone",
	phone_number: "phone",
	phonenumber: "phone",
	location: "location",
	city: "city",
	state: "state",
	country: "country",
	postal_code: "postalCode",
	zip_code: "postalCode",
	linkedin: "linkedinUrl",
	linkedin_url: "linkedinUrl",
	github: "githubUrl",
	github_url: "githubUrl",
	portfolio: "portfolioUrl",
	portfolio_url: "portfolioUrl",
	website: "websiteUrl",
	website_url: "websiteUrl",
	resume: "resumeFile",
	work_authorization: "authorizedInUS",
	requires_sponsorship: "requiresSponsorship",
	sponsorship: "requiresSponsorship",
	salary_expectation: "salaryExpectation",
	current_company: "currentCompany",
	current_title: "currentTitle",
	gender: "gender",
	race: "raceEthnicity",
	ethnicity: "raceEthnicity",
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

function formatOrgName(slug: string): string {
	return slug
		.split(/[-_]+/)
		.filter(Boolean)
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join(" ");
}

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
			(companySlug ? formatOrgName(companySlug) : "") ||
			fallback.company;

		const effectiveSlug =
			companySlug.toLowerCase() ||
			company
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, "-")
				.replace(/^-|-$/g, "");

		return {
			company,
			role,
			jobKey: jobId ? `rippling:${effectiveSlug ? `${effectiveSlug}/` : ""}${jobId}` : "",
			jobDescription: fallback.jobDescription,
		};
	},

	resolveCanonicalKey(field: FieldIdentity): CanonicalFieldKey | null {
		if (field.kind === "file") {
			return resolveGenericCanonicalKey(field);
		}

		for (const candidate of [field.name, field.id]) {
			if (!candidate) continue;
			const cleaned = candidate
				.trim()
				.toLowerCase()
				.replace(/^candidate\./, "")
				.replace(/^application\[(.*)\]$/, "$1");
			const direct = RIPPLING_FIELD_MAP[cleaned];
			if (direct) return direct;
		}

		return resolveGenericCanonicalKey(field);
	},

	getCanonicalAliases(key: CanonicalFieldKey): string[] {
		return CANONICAL_ALIASES[key] ?? [];
	},

	isReactSelect(el: Element): boolean {
		return Boolean(
			el.getAttribute("role") === "combobox" ||
				el.id.startsWith("react-select-") ||
				el.closest('[data-testid*="select"], .select__control'),
		);
	},
};

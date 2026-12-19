import { detectAtsPlatformFromUrl, formatAtsJobKey, parseAtsUrl } from "../../ats";
import {
	type DeepDomScanContext,
	createDeepDomScanContext,
	queryDeepSelector,
	querySelectorInRoots,
} from "../domUtils";
import {
	BASE_ATS_FIELD_MAP,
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

export const ripplingAdapter: AtsAdapter = {
	platform: "rippling",

	matches(url: string, doc: Document, scanContext?: DeepDomScanContext): boolean {
		if (detectAtsPlatformFromUrl(url) === this.platform) return true;
		return Boolean(
			scanContext
				? querySelectorInRoots(scanContext.roots, RIPPLING_DOM_SELECTOR)
				: queryDeepSelector(doc, RIPPLING_DOM_SELECTOR),
		);
	},

	extractMetadata(url: string, doc: Document, scanContext?: DeepDomScanContext): PageMetadata {
		const ctx = scanContext ?? createDeepDomScanContext(doc);
		const fallback = extractGenericMetadata(url, doc, ctx);
		const parsed = parseAtsUrl(url);
		const companySlug = parsed.atsPlatform === this.platform ? parsed.tenantOrOrg : "";
		const jobId = parsed.atsPlatform === this.platform ? parsed.jobId : "";

		const role =
			querySelectorInRoots(ctx.roots, '[data-testid="job-title"], h1')?.textContent?.trim() ||
			fallback.role;

		const company =
			querySelectorInRoots(ctx.roots, '[data-testid="company-name"]')?.textContent?.trim() ||
			(companySlug ? formatTenantName(companySlug) : "") ||
			fallback.company;

		return {
			company,
			role,
			jobKey:
				(parsed.atsPlatform === this.platform ? parsed.jobKey : "") ||
				formatAtsJobKey("rippling", companySlug || slugifyCompany(company), jobId),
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

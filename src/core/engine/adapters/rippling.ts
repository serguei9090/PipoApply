import type { DeepDomScanContext } from "../domUtils";
import {
	BASE_ATS_FIELD_MAP,
	type ExtractPlatformMetadataOptions,
	extractPlatformMetadata,
	getDefaultCanonicalAliases,
	isReactSelectEligibleElement,
	matchesAtsPlatform,
	resolveMappedCanonicalKey,
} from "./adapterUtils";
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

const RIPPLING_METADATA_OPTIONS: ExtractPlatformMetadataOptions = {
	roleSelector: '[data-testid="job-title"], h1',
	companySelector: '[data-testid="company-name"]',
};

export const ripplingAdapter: AtsAdapter = {
	platform: "rippling",

	matches(url: string, doc: Document, scanContext?: DeepDomScanContext): boolean {
		return matchesAtsPlatform(this.platform, RIPPLING_DOM_SELECTOR, url, doc, scanContext);
	},

	extractMetadata(url: string, doc: Document, scanContext?: DeepDomScanContext): PageMetadata {
		return extractPlatformMetadata(this.platform, RIPPLING_METADATA_OPTIONS, url, doc, scanContext);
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
		if (!isReactSelectEligibleElement(el)) {
			return false;
		}
		return Boolean(
			el.getAttribute("role")?.toLowerCase() === "combobox" ||
				el.getAttribute("aria-haspopup")?.toLowerCase() === "listbox" ||
				el.classList.contains("select__input") ||
				el.id.startsWith("react-select-") ||
				el.closest(".select__control"),
		);
	},
};

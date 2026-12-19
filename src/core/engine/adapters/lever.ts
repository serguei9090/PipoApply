import { detectAtsPlatformFromUrl, parseAtsUrl } from "../../ats";
import {
	type DeepDomScanContext,
	createDeepDomScanContext,
	queryDeepSelector,
	querySelectorInRoots,
} from "../domUtils";
import { getDefaultCanonicalAliases, validateCanonicalKeyForField } from "./adapterUtils";
import { extractGenericMetadata, resolveGenericCanonicalKey } from "./generic";
import { extractJobDescriptionBySelectors } from "./jdExtractor";
import type { AtsAdapter, CanonicalFieldKey, FieldIdentity, PageMetadata } from "./types";

const LEVER_JD_MULTI_SELECTORS = [
	'.section[data-qa="job-description"], .section[data-qa="closing-description"], .posting-requirements',
	".section-wrapper .section",
] as const;

const LEVER_JD_SINGLE_SELECTORS = [
	".posting-description",
	'[data-qa="job-description"]',
	".posting-page .content",
] as const;

const LEVER_NAME_MAP: Record<string, CanonicalFieldKey> = {
	name: "fullName",
	email: "email",
	phone: "phone",
	org: "currentCompany",
	location: "location",
	resume: "resumeFile",
	"urls[linkedin]": "linkedinUrl",
	"urls[github]": "githubUrl",
	"urls[portfolio]": "portfolioUrl",
	"urls[other]": "websiteUrl",
	"eeo[gender]": "gender",
	"eeo[race]": "raceEthnicity",
	"eeo[veteran]": "veteranStatus",
};

export const leverAdapter: AtsAdapter = {
	platform: "lever",

	matches(url: string, doc: Document, scanContext?: DeepDomScanContext): boolean {
		if (detectAtsPlatformFromUrl(url) === this.platform) return true;
		const selector =
			'form.application-form[action*="lever"], .posting-headline, [data-qa="application-form"]';
		return Boolean(
			scanContext
				? querySelectorInRoots(scanContext.roots, selector)
				: queryDeepSelector(doc, selector),
		);
	},

	extractMetadata(url: string, doc: Document, scanContext?: DeepDomScanContext): PageMetadata {
		const ctx = scanContext ?? createDeepDomScanContext(doc);
		const fallback = extractGenericMetadata(url, doc, ctx);
		const parsed = parseAtsUrl(url);
		const urlCompany = parsed.atsPlatform === this.platform ? parsed.tenantOrOrg : "";

		const role =
			querySelectorInRoots(ctx.roots, ".posting-headline h2, h1")?.textContent?.trim() ||
			fallback.role;
		const company =
			querySelectorInRoots(ctx.roots, ".main-header-logo img")?.getAttribute("alt")?.trim() ||
			urlCompany ||
			fallback.company;

		const jobDescription =
			extractJobDescriptionBySelectors(doc, LEVER_JD_MULTI_SELECTORS, {
				minLength: 30,
				combineMultiple: true,
				scanContext: ctx,
			}) ||
			extractJobDescriptionBySelectors(doc, LEVER_JD_SINGLE_SELECTORS, {
				minLength: 30,
				scanContext: ctx,
			}) ||
			fallback.jobDescription;

		return {
			company,
			role,
			jobKey: parsed.atsPlatform === this.platform ? parsed.jobKey : "",
			jobDescription,
		};
	},

	resolveCanonicalKey(field: FieldIdentity): CanonicalFieldKey | null {
		const mapped = validateCanonicalKeyForField(
			LEVER_NAME_MAP[field.name.toLowerCase()] ?? null,
			field,
		);
		if (mapped) return mapped;

		return resolveGenericCanonicalKey(field);
	},

	getCanonicalAliases: getDefaultCanonicalAliases,
};

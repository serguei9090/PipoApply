import { extractJobDescriptionBySelectors } from "./jdExtractor";
import {
	type AtsAdapter,
	CANONICAL_ALIASES,
	type CanonicalFieldKey,
	type FieldIdentity,
	type PageMetadata,
} from "./types";

const GENERIC_JD_SELECTORS = [
	'[data-testid="job-description"]',
	'[data-qa="job-description"]',
	'[itemprop="description"]',
	"#job-description",
	"#jobDescription",
	".job-description",
	".jobDescription",
	'[class*="job-description"]',
	'[class*="jobDescription"]',
	'[id*="job-description"]',
	'[id*="jobDescription"]',
] as const;

const GENERIC_FALLBACK_SELECTORS = ["article", "main", '[role="main"]'] as const;

export function extractGenericJobDescription(doc: Document): string {
	const explicit = extractJobDescriptionBySelectors(doc, GENERIC_JD_SELECTORS, {
		minLength: 30,
	});
	if (explicit) return explicit;

	return extractJobDescriptionBySelectors(doc, GENERIC_FALLBACK_SELECTORS, {
		minLength: 120,
	});
}

interface HeuristicRule {
	key: CanonicalFieldKey;
	pattern: RegExp;
	kinds?: ReadonlyArray<FieldIdentity["kind"]>;
}

const HEURISTIC_RULES: readonly HeuristicRule[] = [
	{ key: "resumeFile", pattern: /\b(resume|cv|curriculum\s+vitae)\b/i, kinds: ["file"] },
	{ key: "preferredName", pattern: /\b(preferred[\s_-]*(first[\s_-]*)?name|nickname)\b/i },
	{ key: "firstName", pattern: /\b(first[\s_-]*name|given[\s_-]*name|fname)\b/i },
	{ key: "lastName", pattern: /\b(last[\s_-]*name|family[\s_-]*name|surname|lname)\b/i },
	{ key: "fullName", pattern: /^(full[\s_-]*name|your[\s_-]*name|legal[\s_-]*name|name)$/i },
	{ key: "email", pattern: /\b(e[\s_-]*mail|email[\s_-]*address)\b/i },
	{ key: "phone", pattern: /\b(phone|mobile|telephone|cell)\b/i },
	{ key: "linkedinUrl", pattern: /\blinked[\s_-]*in\b/i },
	{ key: "githubUrl", pattern: /\bgit[\s_-]*hub\b/i },
	{ key: "portfolioUrl", pattern: /\bportfolio\b/i },
	{ key: "websiteUrl", pattern: /\b(website|personal[\s_-]*site|homepage|other[\s_-]*url)\b/i },
	{
		key: "requiresSponsorship",
		pattern: /\b(sponsorship|require[\s_-]*visa|h[\s-]*1b)\b/i,
	},
	{
		key: "authorizedInUS",
		pattern:
			/\b(authorized[\s_-]*to[\s_-]*work|work[\s_-]*authorization|legally[\s_-]*authorized|eligible[\s_-]*to[\s_-]*work)\b/i,
	},
	{ key: "visaStatus", pattern: /\b(visa[\s_-]*status|immigration[\s_-]*status)\b/i },
	{ key: "willingToRelocate", pattern: /\b(relocat(e|ion))\b/i },
	{
		key: "remotePreference",
		pattern: /\b(remote[\s_-]*preference|work[\s_-]*preference|work[\s_-]*arrangement)\b/i,
	},
	{
		key: "noticePeriod",
		pattern:
			/\b(notice[\s_-]*period|(?:earliest|available)[\s_-]*start[\s_-]*date|when[\s_-]*can[\s_-]*you[\s_-]*start)\b/i,
	},
	{ key: "salaryExpectation", pattern: /\b(salary|compensation|pay[\s_-]*expectation)\b/i },
	{
		key: "referralSource",
		pattern:
			/\b(how[\s_-]*did[\s_-]*you[\s_-]*hear[\s_-]*about|where[\s_-]*did[\s_-]*you[\s_-]*hear[\s_-]*about|referral[\s_-]*source)\b/i,
	},
	{ key: "underNonCompete", pattern: /\b(non[\s_-]*compete)\b/i },
	{
		key: "previouslyEmployed",
		pattern:
			/\b(previously[\s_-]*(been[\s_-]*)?employed|former[\s_-]*employee|worked[\s_-]*(here|for[\s_-]*us)[\s_-]*before)\b/i,
	},
	{
		key: "referredBy",
		pattern:
			/\b(referred[\s_-]*by|who[\s_-]*referred[\s_-]*you|referrer[\s_-]*name|employee[\s_-]*referral)\b/i,
	},
	{ key: "currentCompany", pattern: /\b(current[\s_-]*(company|employer)|^org$|organization)\b/i },
	{ key: "currentTitle", pattern: /\b(current[\s_-]*(title|role)|job[\s_-]*title)\b/i },
	{ key: "school", pattern: /\b(school|university|college|institution)\b/i },
	{ key: "degree", pattern: /\b(degree|education[\s_-]*level)\b/i },
	{ key: "fieldOfStudy", pattern: /\b(discipline|major|field[\s_-]*of[\s_-]*study)\b/i },
	{ key: "gender", pattern: /\b(gender)\b/i },
	{ key: "raceEthnicity", pattern: /\b(race|ethnicity|hispanic|latino)\b/i },
	{ key: "veteranStatus", pattern: /\b(veteran)\b/i },
	{ key: "disabilityStatus", pattern: /\b(disabilit(y|ies))\b/i },
	{ key: "sexualOrientation", pattern: /\b(sexual[\s_-]*orientation|lgbtq)\b/i },
	{ key: "postalCode", pattern: /\b(postal[\s_-]*code|zip[\s_-]*code|^zip$)\b/i },
	{ key: "city", pattern: /\b(^city$|current[\s_-]*city)\b/i },
	{ key: "state", pattern: /\b(^state$|province|state[\s_-]*region)\b/i },
	{ key: "country", pattern: /\b(^country$|country[\s_-]*of[\s_-]*residence)\b/i },
	{ key: "location", pattern: /\b(location|where[\s_-]*are[\s_-]*you[\s_-]*located)\b/i },
];

export function resolveGenericCanonicalKey(field: FieldIdentity): CanonicalFieldKey | null {
	if (field.kind === "file") {
		const combined = `${field.label} ${field.name} ${field.id} ${field.ariaLabel}`.toLowerCase();
		if (/\b(cover[\s_-]*letter)\b/i.test(combined)) {
			return null;
		}
		if (/\b(resume|cv|curriculum)\b/i.test(combined)) {
			return "resumeFile";
		}
		return null;
	}

	const candidates = [
		field.normalizedLabel,
		field.label,
		field.ariaLabel,
		field.name,
		field.id,
		field.placeholder,
	].filter((s) => s.trim().length > 0);

	for (const rule of HEURISTIC_RULES) {
		if (rule.kinds && !rule.kinds.includes(field.kind)) {
			continue;
		}
		for (const candidate of candidates) {
			if (rule.pattern.test(candidate)) {
				return rule.key;
			}
		}
	}

	if (field.kind === "email") return "email";
	if (field.kind === "tel") return "phone";

	return null;
}

export function extractGenericMetadata(url: string, doc: Document): PageMetadata {
	const h1Text = doc.querySelector("h1")?.textContent?.trim() ?? "";
	const ogSite =
		doc.querySelector('meta[property="og:site_name"]')?.getAttribute("content")?.trim() ?? "";
	let hostCompany = "";
	try {
		const parsed = new URL(url);
		hostCompany = parsed.hostname.replace(/^www\./, "").split(".")[0] ?? "";
	} catch {
		hostCompany = "";
	}

	const title = doc.title?.trim() ?? "";
	const role = h1Text || title.split(/[-|–—]/)[0]?.trim() || "";
	const company = ogSite || hostCompany;

	const jobDescription = extractGenericJobDescription(doc);

	return {
		company,
		role,
		jobKey: "",
		jobDescription,
	};
}

export const genericAdapter: AtsAdapter = {
	platform: "custom",
	matches: () => true,
	extractMetadata: extractGenericMetadata,
	resolveCanonicalKey: resolveGenericCanonicalKey,
	getCanonicalAliases: (key) => CANONICAL_ALIASES[key] ?? [],
};

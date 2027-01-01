import {
	type DeepDomScanContext,
	createDeepDomScanContext,
	querySelectorInRoots,
} from "../domUtils";
import { normalizeLabel } from "../normalizeLabel";
import { stripParentheticalEeocQualifier } from "../optionMatcher";
import {
	classifyFileField,
	getDefaultCanonicalAliases,
	hasExplicitNonUsCountryMention,
	isLegalOrConsentCheckboxField,
	validateCanonicalKeyForField,
} from "./adapterUtils";
import { extractJobDescriptionBySelectors } from "./jdExtractor";
import type { AtsAdapter, CanonicalFieldKey, FieldIdentity, PageMetadata } from "./types";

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

export function extractGenericJobDescription(
	doc: Document,
	scanContext?: DeepDomScanContext,
): string {
	const ctx = scanContext ?? createDeepDomScanContext(doc);
	const explicit = extractJobDescriptionBySelectors(doc, GENERIC_JD_SELECTORS, {
		minLength: 30,
		scanContext: ctx,
	});
	if (explicit) return explicit;

	return extractJobDescriptionBySelectors(doc, GENERIC_FALLBACK_SELECTORS, {
		minLength: 120,
		scanContext: ctx,
	});
}

interface HeuristicRule {
	key: CanonicalFieldKey;
	pattern: RegExp;
	kinds?: ReadonlyArray<FieldIdentity["kind"]>;
	exclude?: RegExp;
	guard?: (combinedText: string, field: FieldIdentity) => boolean;
}

const BOOLEAN_CHOICE_KINDS: ReadonlyArray<FieldIdentity["kind"]> = [
	"select",
	"combobox",
	"radio",
	"checkbox",
];

const CONTACT_MODIFIER_EXCLUSION_RE =
	/\b(country[\s_-]*code|device[\s_-]*type|extension|phone[\s_-]*ext|referrer|emergency|reference)\b/i;

const SCHOOL_MODIFIER_EXCLUSION_RE = /\bhigh[\s_-]*school\b/i;

const HISPANIC_LATINO_RE = /\b(hispanic|latino)\b/i;

const RACE_ETHNICITY_RE = /\b(race|ethnicity)\b/i;

const NON_HISPANIC_QUALIFIER_RE =
	/\b(?:not|non)[\s-]+(?:hispanic|latino)(?:\s*(?:or|\/)\s*(?:hispanic|latino))?\b/gi;

function hasStandaloneHispanicLatinoSignal(combinedText: string): boolean {
	if (!HISPANIC_LATINO_RE.test(combinedText)) return false;
	if (!RACE_ETHNICITY_RE.test(combinedText)) return true;
	const withoutNonHispanicQualifier = combinedText.replace(NON_HISPANIC_QUALIFIER_RE, " ");
	return HISPANIC_LATINO_RE.test(withoutNonHispanicQualifier);
}

export const COMBINED_AUTH_WITHOUT_SPONSORSHIP_RE =
	/\b(?:without\b[^.?!]*|(?:(?:do|will)\s+not|don['’]?t|won['’]?t|not)\s+(?:(?:now\s+or\s+in\s+the\s+future|currently)\s+)?(?:require|need)\b[^.?!]*|no\b[^.?!,]*)\b(sponsorship|visa)\b/i;

export const PURE_REQUIRE_SPONSORSHIP_RE = /\brequire(?:s|d|ing)?\b[^.?!]*\b(sponsorship|visa)\b/i;

export const VISA_STATUS_LABEL_RE =
	/\b(visa[\s_-]*status|immigration[\s_-]*status|(?:work[\s_-]*)?authorization[\s_-]*status)\b/i;

export const VISA_STATUS_SPONSORSHIP_EXCLUDE_RE = /\bsponsorship\b/i;

export const NON_PERSONAL_LOCATION_EXCLUSION_RE =
	/\b(?:prefer|desir|relocat|office(?:s)?\b|headquarter(?:s|ed)?\b|campus(?:es)?\b|hub(?:s)?\b|branch(?:es)?\b|remote(?:ly)?\b|hybrid\b|on[\s_-]*site\b|in[\s_-]*person\b|work[\s_-]*arrangement(?:s)?\b|applying[\s_-]*for\b)/i;

const HEURISTIC_RULES: readonly HeuristicRule[] = [
	{ key: "resumeFile", pattern: /\b(resume|cv|curriculum\s+vitae)\b/i, kinds: ["file"] },
	{
		key: "preferredName",
		pattern: /\b(preferred[\s_-]*(first[\s_-]*)?name|nickname)\b/i,
		kinds: ["text"],
		exclude: CONTACT_MODIFIER_EXCLUSION_RE,
	},
	{
		key: "firstName",
		pattern: /\b(first[\s_-]*name|given[\s_-]*name|fname)\b/i,
		kinds: ["text"],
		exclude: CONTACT_MODIFIER_EXCLUSION_RE,
	},
	{
		key: "lastName",
		pattern: /\b(last[\s_-]*name|family[\s_-]*name|surname|lname)\b/i,
		kinds: ["text"],
		exclude: CONTACT_MODIFIER_EXCLUSION_RE,
	},
	{
		key: "fullName",
		pattern: /^(full[\s_-]*name|your[\s_-]*name|legal[\s_-]*name|name)$/i,
		kinds: ["text"],
		exclude: CONTACT_MODIFIER_EXCLUSION_RE,
	},
	{
		key: "email",
		pattern: /\b(e[\s_-]*mail|email[\s_-]*address)\b/i,
		kinds: ["email", "text"],
		exclude: CONTACT_MODIFIER_EXCLUSION_RE,
	},
	{
		key: "phoneCountryCode",
		pattern: /\b((?:phone[\s_-]*)?country[\s_-]*code|dial[\s_-]*code|phone[\s_-]*code)\b/i,
		exclude: /\b(referrer|emergency|reference)\b/i,
	},
	{
		key: "phone",
		pattern: /\b(phone|mobile|telephone|cell)\b/i,
		kinds: ["tel", "text", "number"],
		exclude: CONTACT_MODIFIER_EXCLUSION_RE,
	},
	{
		key: "pronouns",
		pattern: /\b(pronouns|preferred[\s_-]*pronouns|personal[\s_-]*pronouns)\b/i,
		exclude: /\b(referrer|emergency|reference)\b/i,
	},
	{ key: "linkedinUrl", pattern: /\blinked[\s_-]*in\b/i },
	{ key: "githubUrl", pattern: /\bgit[\s_-]*hub\b/i },
	{ key: "portfolioUrl", pattern: /\bportfolio\b/i },
	{ key: "websiteUrl", pattern: /\b(website|personal[\s_-]*site|homepage|other[\s_-]*url)\b/i },
	{
		key: "visaStatus",
		pattern: VISA_STATUS_LABEL_RE,
		exclude: VISA_STATUS_SPONSORSHIP_EXCLUDE_RE,
	},
	{
		key: "authorizedWithoutSponsorship",
		pattern:
			/\b(authorized[\s_-]*to[\s_-]*work|work[\s_-]*authorization|legally[\s_-]*authorized|eligible[\s_-]*to[\s_-]*work)\b/i,
		kinds: BOOLEAN_CHOICE_KINDS,
		guard: (combinedText) =>
			!hasExplicitNonUsCountryMention(combinedText) &&
			COMBINED_AUTH_WITHOUT_SPONSORSHIP_RE.test(combinedText),
	},
	{
		key: "authorizedInUS",
		pattern:
			/\b(authorized[\s_-]*to[\s_-]*work|work[\s_-]*authorization|legally[\s_-]*authorized|eligible[\s_-]*to[\s_-]*work)\b/i,
		kinds: BOOLEAN_CHOICE_KINDS,
		guard: (combinedText) =>
			!hasExplicitNonUsCountryMention(combinedText) &&
			!COMBINED_AUTH_WITHOUT_SPONSORSHIP_RE.test(combinedText) &&
			!PURE_REQUIRE_SPONSORSHIP_RE.test(combinedText),
	},
	{
		key: "requiresSponsorship",
		pattern: /\b(sponsorship|require[\s_-]*visa|h[\s-]*1b)\b/i,
		kinds: BOOLEAN_CHOICE_KINDS,
		exclude: COMBINED_AUTH_WITHOUT_SPONSORSHIP_RE,
		guard: (combinedText) => !hasExplicitNonUsCountryMention(combinedText),
	},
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
			/\b(previously[\s_-]*(been[\s_-]*)?(employed|worked)|former[\s_-]*employee|worked[\s_-]*(here|for[\s_-]*us)[\s_-]*before)\b/i,
	},
	{
		key: "referredBy",
		pattern:
			/\b(referred[\s_-]*by|who[\s_-]*referred[\s_-]*you|referrer[\s_-]*name|employee[\s_-]*referral)\b/i,
	},
	{
		key: "experienceCurrent",
		pattern:
			/\b(i[\s_-]*currently[\s_-]*work[\s_-]*here|currently[\s_-]*work[\s_-]*here|current[\s_-]*(?:role|position)|currently[\s_-]*employed[\s_-]*here)\b/i,
		kinds: BOOLEAN_CHOICE_KINDS,
	},
	{ key: "currentCompany", pattern: /\b(current[\s_-]*(company|employer)|^org$|organization)\b/i },
	{ key: "currentTitle", pattern: /\b(current[\s_-]*(title|role)|job[\s_-]*title)\b/i },
	{
		key: "experienceLocation",
		pattern: /\b((?:role|work|job|company|employment)[\s_-]*location)\b/i,
		exclude: NON_PERSONAL_LOCATION_EXCLUSION_RE,
	},
	{
		key: "experienceStartDate",
		pattern: /\b((?:experience|employment|work|role|job)[\s_-]*start[\s_-]*(?:date|month|year))\b/i,
		kinds: ["date", "text", "number", "select", "combobox"],
		exclude: /\b(earliest|available|availab|notice)\b/i,
	},
	{
		key: "experienceEndDate",
		pattern: /\b((?:experience|employment|work|role|job)[\s_-]*end[\s_-]*(?:date|month|year))\b/i,
		kinds: ["date", "text", "number", "select", "combobox"],
	},
	{
		key: "experienceDescription",
		pattern:
			/\b((?:role|job|work|position|experience)[\s_-]*description|responsibilities|key[\s_-]*achievements)\b/i,
		kinds: ["textarea", "text"],
		exclude: /\b(cover[\s_-]*letter|why[\s_-]*(?:do[\s_-]*you|are[\s_-]*you))\b/i,
	},
	{
		key: "educationStartDate",
		pattern:
			/\b((?:education|school|university|college|attendance)[\s_-]*start[\s_-]*(?:date|month|year)|first[\s_-]*year[\s_-]*attended)\b/i,
		kinds: ["date", "text", "number", "select", "combobox"],
	},
	{
		key: "educationEndDate",
		pattern:
			/\b((?:education|school|university|college|attendance)[\s_-]*end[\s_-]*(?:date|month|year)|(?:expected[\s_-]*)?graduation[\s_-]*(?:date|month|year)|last[\s_-]*year[\s_-]*attended)\b/i,
		kinds: ["date", "text", "number", "select", "combobox"],
	},
	{
		key: "gpa",
		pattern: /\b(gpa|grade[\s_-]*point[\s_-]*average|overall[\s_-]*result)\b/i,
		kinds: ["text", "number"],
	},
	{
		key: "school",
		pattern: /\b(school|university|college|institution)\b/i,
		kinds: ["text", "combobox", "select"],
		exclude: SCHOOL_MODIFIER_EXCLUSION_RE,
	},
	{ key: "degree", pattern: /\b(degree|education[\s_-]*level)\b/i },
	{ key: "fieldOfStudy", pattern: /\b(discipline|major|field[\s_-]*of[\s_-]*study)\b/i },
	{
		key: "skills",
		pattern:
			/^(?:(?:technical|key|core|relevant|additional)[\s_-]*)?skills\s*\*?$|\btype[\s_-]*to[\s_-]*add[\s_-]*skills\b/i,
		kinds: ["text", "textarea", "combobox"],
		exclude:
			/\b(years|describe|explain|tell[\s_-]*us|rate|rating|proficiency|level|how[\s_-]*many)\b/i,
	},
	{
		key: "skills",
		pattern: /^(?:(?:technical|key|core|relevant|additional)[\s_-]*)?skills\b/i,
		kinds: ["checkbox"],
		exclude:
			/\b(years|describe|explain|tell[\s_-]*us|rate|rating|proficiency|level|how[\s_-]*many)\b/i,
	},
	{ key: "gender", pattern: /\b(gender)\b/i },
	{
		key: "hispanicLatino",
		pattern: HISPANIC_LATINO_RE,
		guard: (combinedText) => hasStandaloneHispanicLatinoSignal(combinedText),
	},
	{
		key: "raceEthnicity",
		pattern: RACE_ETHNICITY_RE,
		guard: (combinedText) => !hasStandaloneHispanicLatinoSignal(combinedText),
	},
	{ key: "veteranStatus", pattern: /\b(veteran)\b/i },
	{ key: "disabilityStatus", pattern: /\b(disabilit(y|ies))\b/i },
	{ key: "sexualOrientation", pattern: /\b(sexual[\s_-]*orientation|lgbtq)\b/i },
	{
		key: "streetAddress",
		pattern:
			/\b(street[\s_-]*address|address[\s_-]*line[\s_-]*1|mailing[\s_-]*address|^street$)\b/i,
		exclude: /\b(email|referrer|emergency|reference)\b/i,
	},
	{ key: "postalCode", pattern: /\b(postal[\s_-]*code|zip[\s_-]*code|^zip$)\b/i },
	{
		key: "city",
		pattern:
			/^(?:current[\s_-]*)?city(?:[\s/_-]+(?:or[\s/_-]+)?(?:town|municipality))?\s*\*?$|\bcurrent[\s_-]*city\b/i,
		exclude: /\b(role|work|job|company|employment|school|university|college|birth|hometown)\b/i,
	},
	{
		key: "state",
		pattern:
			/^(?:current[\s_-]*)?state(?:[\s/_-]+(?:or[\s/_-]+)?(?:province|territory|region))?\s*\*?$|\b(province|state[\s/_-]+(?:province|territory|region))\b/i,
		exclude: /\b(united[\s_-]*states|role|work|job|company|employment|statement)\b/i,
	},
	{
		key: "country",
		pattern:
			/^(?:current[\s_-]*)?country(?:[\s/_-]+(?:or[\s/_-]+)?(?:region|territory))?\s*\*?$|\bcountry[\s_-]*of[\s_-]*residence\b/i,
		exclude:
			/\b(country[\s_-]*code|country[\s_-]*phone[\s_-]*code|phone[\s_-]*(?:number|code|ext(?:ension)?|prefix|dial)|dial|citizenship|authorized|work|visa|sponsorship|role|job|company|employment)\b/i,
	},
	{
		key: "location",
		pattern:
			/(?:^|[^a-z0-9])location(?:$|[^a-z0-9])|\bwhere[\s_-]*are[\s_-]*you[\s_-]*(?:currently[\s_-]*)?located\b/i,
		exclude: NON_PERSONAL_LOCATION_EXCLUSION_RE,
	},
];

export function resolveGenericCanonicalKey(field: FieldIdentity): CanonicalFieldKey | null {
	if (field.kind === "file") {
		const category = field.fileCategory ?? classifyFileField(field);
		if (category === "resume") {
			return validateCanonicalKeyForField("resumeFile", field);
		}
		return null;
	}

	if (isLegalOrConsentCheckboxField(field)) {
		return null;
	}

	const strippedLabel = stripParentheticalEeocQualifier(field.label);
	const strippedAriaLabel = stripParentheticalEeocQualifier(field.ariaLabel);
	const strippedPlaceholder = stripParentheticalEeocQualifier(field.placeholder);
	const normalizedLabelCandidate = strippedLabel
		? normalizeLabel(strippedLabel)
		: field.normalizedLabel;

	const candidates = [
		normalizedLabelCandidate,
		strippedLabel,
		strippedAriaLabel,
		field.name,
		field.id,
		strippedPlaceholder,
	]
		.filter((s) => s.trim().length > 0)
		.map((s) => s.replace(/_/g, " "));
	const combinedText = candidates.join(" ");

	for (const rule of HEURISTIC_RULES) {
		if (rule.kinds && !rule.kinds.includes(field.kind)) {
			continue;
		}
		if (rule.exclude?.test(combinedText)) {
			continue;
		}
		if (rule.guard && !rule.guard(combinedText, field)) {
			continue;
		}
		for (const candidate of candidates) {
			if (rule.pattern.test(candidate)) {
				const validated = validateCanonicalKeyForField(rule.key, field);
				if (validated) return validated;
				break;
			}
		}
	}

	if (field.kind === "email" && !CONTACT_MODIFIER_EXCLUSION_RE.test(combinedText)) {
		return validateCanonicalKeyForField("email", field);
	}
	if (field.kind === "tel" && !CONTACT_MODIFIER_EXCLUSION_RE.test(combinedText)) {
		return validateCanonicalKeyForField("phone", field);
	}

	return null;
}

export function extractGenericMetadata(
	url: string,
	doc: Document,
	scanContext?: DeepDomScanContext,
): PageMetadata {
	const ctx = scanContext ?? createDeepDomScanContext(doc);
	const h1Text = querySelectorInRoots(ctx.roots, "h1")?.textContent?.trim() ?? "";
	const ogSite =
		querySelectorInRoots(ctx.roots, 'meta[property="og:site_name"]')
			?.getAttribute("content")
			?.trim() ?? "";
	let hostCompany = "";
	try {
		const parsed = new URL(url);
		const normalizedHost = parsed.hostname.toLowerCase();
		const isLocalOrIpHost =
			normalizedHost === "localhost" ||
			normalizedHost === "127.0.0.1" ||
			normalizedHost === "::1" ||
			normalizedHost === "[::1]" ||
			/^\d{1,3}(?:\.\d{1,3}){3}$/.test(normalizedHost);
		if (!isLocalOrIpHost) {
			hostCompany = normalizedHost.replace(/^www\./, "").split(".")[0] ?? "";
		}
	} catch {
		hostCompany = "";
	}

	const title = doc.title?.trim() ?? "";
	const role = h1Text || title.split(/[-|–—]/)[0]?.trim() || "";
	const company = ogSite || hostCompany;

	const jobDescription = extractGenericJobDescription(doc, ctx);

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
	getCanonicalAliases: getDefaultCanonicalAliases,
};

import { detectAtsPlatformFromUrl, formatAtsJobKey, parseAtsUrl } from "../../ats";
import type { AtsPlatform } from "../../schema";
import {
	type DeepDomScanContext,
	createDeepDomScanContext,
	queryDeepSelector,
	querySelectorInRoots,
} from "../domUtils";
import { extractGenericMetadata, resolveGenericCanonicalKey } from "./generic";
import {
	CANONICAL_ALIASES,
	CANONICAL_FIELD_CONTRACTS,
	type CanonicalFieldKey,
	type FieldIdentity,
	type PageMetadata,
} from "./types";

const NON_APPLICANT_MODIFIER_RE = /\b(reference|references|emergency|emergencycontact|referrer)\b/i;
const PERSONAL_INFO_TITLE_RE = /\bpersonal[\s_-]*info(?:--|[\s_-]+)title\b/i;

export const NON_US_COUNTRY_RE =
	/\b(united\s+kingdom|u\.?\s*k\.?|great\s+britain|britain|england|scotland|wales|canada|canadian|australia|australian|new\s+zealand|european\s+union|eu|eea|germany|german|france|french|ireland|irish|netherlands|dutch|spain|spanish|italy|italian|portugal|sweden|swedish|norway|denmark|finland|switzerland|swiss|austria|belgium|poland|czechia|czech\s+republic|romania|ukraine|israel|india|singapore|japan|japanese|south\s+korea|korea|china|hong\s+kong|taiwan|philippines|mexico|brazil|argentina|colombia|chile|united\s+arab\s+emirates|uae|saudi\s+arabia|south\s+africa|nigeria)\b/i;

const EXPLICIT_US_TEXT_RE =
	/\b(?:united\s+states(?:\s+of\s+america)?|u\.?\s*s\.?\s*a\.?|u\.s\.(?:a\.)?|(?:in|within)\s+(?:the\s+)?u\.?\s*s\.?(?:\s*a\.?)?|u\.?\s*s\.?[\s-]+(?:work|authorization|authorized|employment|visa|citizen|citizenship|resident|based|role|roles|job|jobs|sponsorship))\b/i;

const EXPLICIT_US_UPPERCASE_RE = /\bUS\b/;

function normalizeIdentifierTokens(text: string): string {
	return text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_\-./[\]]+/g, " ");
}

export function hasExplicitNonUsCountryMention(text: string): boolean {
	if (!text.trim()) return false;
	return NON_US_COUNTRY_RE.test(normalizeIdentifierTokens(text));
}

export function fieldExplicitlyMentionsUS(field: FieldIdentity): boolean {
	const rawParts = [
		field.label,
		field.ariaLabel,
		field.placeholder,
		field.normalizedLabel,
		field.name,
		field.id,
		field.automationId ?? "",
	].filter((part) => part.trim().length > 0);
	if (rawParts.length === 0) return false;

	const rawText = rawParts.join(" ");
	if (EXPLICIT_US_TEXT_RE.test(rawText) || EXPLICIT_US_UPPERCASE_RE.test(rawText)) {
		return true;
	}

	const normalized = normalizeIdentifierTokens(rawText);
	return EXPLICIT_US_TEXT_RE.test(normalized) || EXPLICIT_US_UPPERCASE_RE.test(normalized);
}

export function hasNonApplicantModifier(text: string): boolean {
	if (!text.trim()) return false;
	if (PERSONAL_INFO_TITLE_RE.test(text)) return true;
	const normalized = normalizeIdentifierTokens(text);
	return (
		NON_APPLICANT_MODIFIER_RE.test(normalized) || /\bpersonal\s+info\s+title\b/i.test(normalized)
	);
}

export function validateCanonicalKeyForField(
	key: CanonicalFieldKey | null,
	field: FieldIdentity,
): CanonicalFieldKey | null {
	if (!key) return null;
	const contract = CANONICAL_FIELD_CONTRACTS[key];
	if (!contract.allowedKinds.includes(field.kind)) {
		return null;
	}
	if (field.isOpenEnded && !contract.allowOpenEnded) {
		return null;
	}
	const identityText = [
		field.automationId ?? "",
		field.id,
		field.name,
		field.label,
		field.normalizedLabel,
		field.ariaLabel,
		field.placeholder,
	]
		.filter((part) => part.trim().length > 0)
		.join(" ");

	if (contract.rejectNonApplicantModifier && hasNonApplicantModifier(identityText)) {
		return null;
	}
	if (
		(key === "authorizedInUS" || key === "authorizedWithoutSponsorship") &&
		hasExplicitNonUsCountryMention(identityText)
	) {
		return null;
	}
	return key;
}

export interface FormatTenantNameOptions {
	stripPrefix?: RegExp;
}

export function formatTenantName(tenant: string, options?: FormatTenantNameOptions): string {
	if (!tenant) return "";
	const cleaned = options?.stripPrefix ? tenant.replace(options.stripPrefix, "") : tenant;
	const target = cleaned || tenant;
	return target
		.split(/[-_]+/)
		.filter(Boolean)
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join(" ");
}

export function slugifyCompany(value: string): string {
	return value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "");
}

export const BASE_ATS_FIELD_MAP: Readonly<Record<string, CanonicalFieldKey>> = {
	firstname: "firstName",
	first_name: "firstName",
	lastname: "lastName",
	last_name: "lastName",
	email: "email",
	phone: "phone",
	city: "city",
	state: "state",
	country: "country",
	linkedin: "linkedinUrl",
	website: "websiteUrl",
	resume: "resumeFile",
	gender: "gender",
	ethnicity: "raceEthnicity",
};

export interface ResolveMappedCanonicalKeyOptions {
	normalizeCandidate?: (candidate: string) => string | readonly string[];
}

export function isCoverLetterFileField(
	field: Pick<FieldIdentity, "kind" | "normalizedLabel" | "label" | "name" | "id" | "ariaLabel">,
): boolean {
	if (field.kind !== "file") return false;
	const labelText = `${field.normalizedLabel} ${field.label} ${field.ariaLabel}`.replace(/_/g, " ");
	if (/\b(resume|cv|curriculum)\b/i.test(labelText)) {
		return false;
	}
	if (/\b(cover[\s-]*letter)\b/i.test(labelText)) {
		return true;
	}
	const attrText = `${field.name} ${field.id}`.replace(/_/g, " ");
	if (/\b(resume|cv|curriculum)\b/i.test(attrText)) {
		return false;
	}
	return /\b(cover[\s-]*letter)\b/i.test(attrText);
}

export function resolveMappedCanonicalKey(
	field: FieldIdentity,
	fieldMap: Readonly<Record<string, CanonicalFieldKey>>,
	options?: ResolveMappedCanonicalKeyOptions,
): CanonicalFieldKey | null {
	if (field.kind === "file") {
		const genericFileKey = resolveGenericCanonicalKey(field);
		if (genericFileKey) return genericFileKey;
		if (isCoverLetterFileField(field)) {
			return null;
		}
	}

	for (const candidate of [field.name, field.id]) {
		if (!candidate) continue;
		const normalized = options?.normalizeCandidate
			? options.normalizeCandidate(candidate)
			: candidate.trim().toLowerCase();
		const tokens = typeof normalized === "string" ? [normalized] : normalized;
		for (const token of tokens) {
			if (!token) continue;
			const direct = validateCanonicalKeyForField(fieldMap[token] ?? null, field);
			if (direct) {
				return direct;
			}
		}
	}

	return resolveGenericCanonicalKey(field);
}

export function getDefaultCanonicalAliases(key: CanonicalFieldKey): string[] {
	return CANONICAL_ALIASES[key] ?? [];
}

export function matchesAtsPlatform(
	platform: AtsPlatform,
	selector: string,
	url: string,
	doc: Document,
	scanContext?: DeepDomScanContext,
): boolean {
	if (detectAtsPlatformFromUrl(url) === platform) return true;
	return Boolean(
		scanContext
			? querySelectorInRoots(scanContext.roots, selector)
			: queryDeepSelector(doc, selector),
	);
}

export interface ExtractPlatformMetadataOptions {
	roleSelector: string;
	companySelector: string;
	companyAltSelector?: string;
	jobIdSelector?: string;
	tenantStripPrefix?: RegExp;
	useRawTenantFallback?: boolean;
	slugifyJobKeyTenant?: boolean;
}

export function extractPlatformMetadata(
	platform: AtsPlatform,
	options: ExtractPlatformMetadataOptions,
	url: string,
	doc: Document,
	scanContext?: DeepDomScanContext,
): PageMetadata {
	const ctx = scanContext ?? createDeepDomScanContext(doc);
	const fallback = extractGenericMetadata(url, doc, ctx);
	const parsed = parseAtsUrl(url);
	const isPlatformUrl = parsed.atsPlatform === platform;
	const tenant = isPlatformUrl ? parsed.tenantOrOrg : "";
	const urlJobId = isPlatformUrl ? parsed.jobId : "";
	const domJobId =
		!urlJobId && options.jobIdSelector
			? (querySelectorInRoots(ctx.roots, options.jobIdSelector)?.textContent?.trim() ?? "")
			: "";
	const jobId = urlJobId || domJobId;

	const role =
		querySelectorInRoots(ctx.roots, options.roleSelector)?.textContent?.trim() || fallback.role;

	const companyFromAlt = options.companyAltSelector
		? (querySelectorInRoots(ctx.roots, options.companyAltSelector)?.getAttribute("alt")?.trim() ??
			"")
		: "";
	const companyFromTenant = tenant
		? options.useRawTenantFallback
			? tenant
			: formatTenantName(
					tenant,
					options.tenantStripPrefix ? { stripPrefix: options.tenantStripPrefix } : undefined,
				)
		: "";
	const company =
		companyFromAlt ||
		querySelectorInRoots(ctx.roots, options.companySelector)?.textContent?.trim() ||
		companyFromTenant ||
		fallback.company;

	const jobKeyTenant = options.slugifyJobKeyTenant
		? slugifyCompany(tenant || company)
		: tenant || slugifyCompany(company);

	return {
		company,
		role,
		jobKey: (isPlatformUrl ? parsed.jobKey : "") || formatAtsJobKey(platform, jobKeyTenant, jobId),
		jobDescription: fallback.jobDescription,
	};
}

import { detectAtsPlatformFromUrl } from "../../ats";
import type { AtsPlatform } from "../../schema";
import { type DeepDomScanContext, queryDeepSelector, querySelectorInRoots } from "../domUtils";
import { resolveGenericCanonicalKey } from "./generic";
import {
	CANONICAL_ALIASES,
	CANONICAL_FIELD_CONTRACTS,
	type CanonicalFieldKey,
	type FieldIdentity,
} from "./types";

const NON_APPLICANT_MODIFIER_RE = /\b(reference|references|emergency|emergencycontact|referrer)\b/i;
const PERSONAL_INFO_TITLE_RE = /\bpersonal[\s_-]*info(?:--|[\s_-]+)title\b/i;

function normalizeIdentifierTokens(text: string): string {
	return text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_\-./[\]]+/g, " ");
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
	if (contract.rejectNonApplicantModifier) {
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
		if (hasNonApplicantModifier(identityText)) {
			return null;
		}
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

export interface BuildPlatformJobKeyOptions {
	requireTenant?: boolean;
}

export function buildPlatformJobKey(
	platform: string,
	tenantOrCompany: string,
	jobId: string,
	options?: BuildPlatformJobKeyOptions,
): string {
	if (!jobId) return "";
	const tenant = tenantOrCompany.trim();
	if (options?.requireTenant && !tenant) return "";
	return `${platform}:${tenant ? `${tenant}/` : ""}${jobId}`;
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

export function resolveMappedCanonicalKey(
	field: FieldIdentity,
	fieldMap: Readonly<Record<string, CanonicalFieldKey>>,
	options?: ResolveMappedCanonicalKeyOptions,
): CanonicalFieldKey | null {
	if (field.kind === "file") {
		const genericFileKey = resolveGenericCanonicalKey(field);
		if (genericFileKey) return genericFileKey;
		if (
			/\b(cover[\s_-]*letter)\b/i.test(
				`${field.label} ${field.name} ${field.id} ${field.ariaLabel}`,
			)
		) {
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

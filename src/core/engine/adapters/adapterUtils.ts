import { resolveGenericCanonicalKey } from "./generic";
import { CANONICAL_ALIASES, type CanonicalFieldKey, type FieldIdentity } from "./types";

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
			const direct = fieldMap[token];
			if (direct && (direct === "resumeFile") === (field.kind === "file")) {
				return direct;
			}
		}
	}

	return resolveGenericCanonicalKey(field);
}

export function getDefaultCanonicalAliases(key: CanonicalFieldKey): string[] {
	return CANONICAL_ALIASES[key] ?? [];
}

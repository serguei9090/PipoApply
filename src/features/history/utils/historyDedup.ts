import { normalizeCanonicalUrl, parseAtsUrl } from "../../../core/ats";
import { normalizeLabel } from "../../../core/engine/normalizeLabel";
import type { ApplicationHistoryEntry, AtsPlatform } from "../../../core/schema";

export { normalizeCanonicalUrl };
export { isSafeHttpUrl } from "../../../core/schema";

export interface ExtractedJobIdentity {
	atsPlatform: AtsPlatform;
	jobKey: string;
}

export function extractJobKey(rawUrl: string): ExtractedJobIdentity {
	const { atsPlatform, jobKey } = parseAtsUrl(rawUrl);
	return { atsPlatform, jobKey };
}

export function buildRoleFingerprint(company: string, role: string): string {
	const normCompany = normalizeLabel(company);
	const normRole = normalizeLabel(role);
	if (!normCompany || !normRole) return "";
	return `${normCompany}::${normRole}`;
}

export interface DuplicateLookupCandidate {
	url: string;
	company?: string;
	role?: string;
}

export interface DuplicateLookupResult {
	matchType: "exact" | "soft" | "none";
	matchedBy: "jobKey" | "canonicalUrl" | "roleFingerprint" | null;
	matchedEntry: ApplicationHistoryEntry | null;
}

export function findDuplicateApplication(
	candidate: DuplicateLookupCandidate,
	entries: ApplicationHistoryEntry[],
): DuplicateLookupResult {
	const canonicalUrl = normalizeCanonicalUrl(candidate.url);
	const { jobKey } = extractJobKey(candidate.url);
	const roleFingerprint = buildRoleFingerprint(candidate.company ?? "", candidate.role ?? "");

	// 1. Exact match by jobKey
	if (jobKey) {
		const byJobKey = entries.find((entry) => entry.jobKey && entry.jobKey === jobKey);
		if (byJobKey) {
			return { matchType: "exact", matchedBy: "jobKey", matchedEntry: byJobKey };
		}
	}

	// 2. Exact match by canonicalUrl
	if (canonicalUrl) {
		const byUrl = entries.find(
			(entry) => normalizeCanonicalUrl(entry.canonicalUrl || entry.rawUrl) === canonicalUrl,
		);
		if (byUrl) {
			return { matchType: "exact", matchedBy: "canonicalUrl", matchedEntry: byUrl };
		}
	}

	// 3. Soft match by roleFingerprint (company + role)
	if (roleFingerprint) {
		const byFingerprint = entries.find((entry) => {
			const entryFp = entry.roleFingerprint || buildRoleFingerprint(entry.company, entry.role);
			return entryFp === roleFingerprint;
		});
		if (byFingerprint) {
			return { matchType: "soft", matchedBy: "roleFingerprint", matchedEntry: byFingerprint };
		}
	}

	return { matchType: "none", matchedBy: null, matchedEntry: null };
}

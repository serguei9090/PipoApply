import { parseAtsUrl } from "../../../core/ats";
import { normalizeLabel } from "../../../core/engine/normalizeLabel";
import type { ApplicationHistoryEntry, AtsPlatform } from "../../../core/schema";

const TRACKING_PARAM_PREFIXES = ["utm_", "rx_", "mc_"];
const TRACKING_PARAMS = new Set([
	"gh_src",
	"lever-source",
	"lever-origin",
	"lever-via",
	"ref",
	"source",
	"src",
	"trk",
	"fbclid",
	"gclid",
	"dclid",
	"msclkid",
	"igshid",
	"s",
	"from",
	"ashby_jid",
]);

export function isSafeHttpUrl(rawUrl: string): boolean {
	const trimmed = rawUrl.trim();
	if (!trimmed) return false;

	try {
		const parsed = new URL(trimmed);
		return parsed.protocol === "http:" || parsed.protocol === "https:";
	} catch {
		return false;
	}
}

export function normalizeCanonicalUrl(rawUrl: string): string {
	const trimmed = rawUrl.trim();
	if (!trimmed) return "";

	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		return trimmed.toLowerCase();
	}

	parsed.hostname = parsed.hostname.toLowerCase();
	parsed.hash = "";

	const keptParams: Array<[string, string]> = [];
	for (const [key, value] of parsed.searchParams.entries()) {
		const lowerKey = key.toLowerCase();
		const isTracking =
			TRACKING_PARAMS.has(lowerKey) ||
			TRACKING_PARAM_PREFIXES.some((prefix) => lowerKey.startsWith(prefix));
		if (!isTracking) {
			keptParams.push([key, value]);
		}
	}

	keptParams.sort(([a], [b]) => a.localeCompare(b));
	parsed.search = "";
	for (const [key, value] of keptParams) {
		parsed.searchParams.append(key, value);
	}

	let pathname = parsed.pathname.replace(/\/+$/, "");
	if (!pathname) pathname = "/";
	parsed.pathname = pathname;

	const serialized = parsed.toString();
	return serialized.endsWith("/") && parsed.search === "" ? serialized.slice(0, -1) : serialized;
}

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

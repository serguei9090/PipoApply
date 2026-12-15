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
	let parsed: URL;
	try {
		parsed = new URL(rawUrl.trim());
	} catch {
		return { atsPlatform: "custom", jobKey: "" };
	}

	const host = parsed.hostname.toLowerCase();
	const segments = parsed.pathname.split("/").filter(Boolean);

	// Greenhouse: boards.greenhouse.io/<org>/jobs/<id>, job-boards.greenhouse.io/<org>/jobs/<id>, or ?gh_jid=<id>
	const ghJid = parsed.searchParams.get("gh_jid");
	if (ghJid && /^\d+$/.test(ghJid)) {
		return { atsPlatform: "greenhouse", jobKey: `greenhouse:${ghJid}` };
	}
	if (host.endsWith("greenhouse.io")) {
		const jobsIdx = segments.findIndex((s) => s.toLowerCase() === "jobs");
		const jobId = jobsIdx >= 0 ? segments[jobsIdx + 1] : undefined;
		if (jobId && /^\d+$/.test(jobId)) {
			return { atsPlatform: "greenhouse", jobKey: `greenhouse:${jobId}` };
		}
		return { atsPlatform: "greenhouse", jobKey: "" };
	}

	// Lever: jobs.lever.co/<org>/<uuid>(/apply)?
	if (host.endsWith("lever.co")) {
		const org = segments[0]?.toLowerCase();
		const uuid = segments[1]?.toLowerCase();
		if (org && uuid && /^[0-9a-f-]{8,}$/i.test(uuid)) {
			return { atsPlatform: "lever", jobKey: `lever:${org}/${uuid}` };
		}
		return { atsPlatform: "lever", jobKey: "" };
	}

	// Ashby: jobs.ashbyhq.com/<org>/<uuid>(/application)?
	if (host.endsWith("ashbyhq.com")) {
		const org = segments[0]?.toLowerCase();
		const uuid = segments[1]?.toLowerCase();
		if (org && uuid && /^[0-9a-f-]{8,}$/i.test(uuid)) {
			return { atsPlatform: "ashby", jobKey: `ashby:${org}/${uuid}` };
		}
		return { atsPlatform: "ashby", jobKey: "" };
	}

	// Workday: <tenant>.wd<N>.myworkdayjobs.com/.../job/<slug>/<id>
	if (host.endsWith("myworkdayjobs.com")) {
		const lastSeg = segments[segments.length - 1];
		if (lastSeg) {
			return { atsPlatform: "workday", jobKey: `workday:${host}/${lastSeg.toLowerCase()}` };
		}
		return { atsPlatform: "workday", jobKey: "" };
	}

	return { atsPlatform: "custom", jobKey: "" };
}

function normalizeToken(value: string): string {
	return value
		.toLowerCase()
		.replace(/[^a-z0-9\s]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

export function buildRoleFingerprint(company: string, role: string): string {
	const normCompany = normalizeToken(company);
	const normRole = normalizeToken(role);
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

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

	// Workday: <tenant>.wd<N>.myworkdayjobs.com or myworkdaysite.com/.../job/<slug>/<id>
	if (/(?:^|\.)myworkday(?:jobs|site)\.com$/i.test(host)) {
		const lastSeg = segments[segments.length - 1];
		if (lastSeg) {
			return { atsPlatform: "workday", jobKey: `workday:${host}/${lastSeg.toLowerCase()}` };
		}
		return { atsPlatform: "workday", jobKey: "" };
	}

	// iCIMS: <tenant>.icims.com/jobs/<id>/...
	if (host.endsWith("icims.com")) {
		const jobsIdx = segments.findIndex((s) => s.toLowerCase() === "jobs");
		const jobId = jobsIdx >= 0 ? segments[jobsIdx + 1] : undefined;
		const tenant = host.split(".")[0] ?? "";
		if (jobId) {
			return { atsPlatform: "icims", jobKey: `icims:${tenant}/${jobId}` };
		}
		return { atsPlatform: "icims", jobKey: "" };
	}

	// SmartRecruiters: jobs.smartrecruiters.com/<org>/<id>-<slug> or /oneclick-ui/company/<org>/publication/<uuid>
	if (host.endsWith("smartrecruiters.com")) {
		const companyIdx = segments.findIndex((s) => s.toLowerCase() === "company");
		if (companyIdx >= 0 && segments[companyIdx + 1]) {
			const org = segments[companyIdx + 1]?.toLowerCase() ?? "";
			const pubIdx = segments.findIndex((s) => s.toLowerCase() === "publication");
			const jobId = pubIdx >= 0 ? segments[pubIdx + 1] : "";
			return {
				atsPlatform: "smartrecruiters",
				jobKey: jobId ? `smartrecruiters:${org}/${jobId}` : "",
			};
		}
		const org = segments[0]?.toLowerCase() ?? "";
		const idMatch = (segments[1] ?? "").match(/^(\d+|[0-9a-f-]{8,})/i);
		return {
			atsPlatform: "smartrecruiters",
			jobKey: org && idMatch?.[1] ? `smartrecruiters:${org}/${idMatch[1]}` : "",
		};
	}

	// BambooHR: <tenant>.bamboohr.com/careers/<id> or /jobs/view.php?id=<id>
	if (host.endsWith("bamboohr.com")) {
		const tenant = host.split(".")[0] ?? "";
		const careersIdx = segments.findIndex((s) => s.toLowerCase() === "careers");
		const pathId = careersIdx >= 0 ? segments[careersIdx + 1] : undefined;
		const jobId = pathId && /^\d+$/.test(pathId) ? pathId : (parsed.searchParams.get("id") ?? "");
		return {
			atsPlatform: "bamboohr",
			jobKey: jobId ? `bamboohr:${tenant}/${jobId}` : "",
		};
	}

	// Taleo: <tenant>.taleo.net/...?job=<id>
	if (host.endsWith("taleo.net")) {
		const tenant = host.split(".")[0] ?? "";
		const jobId =
			parsed.searchParams.get("job") ??
			parsed.searchParams.get("requisition") ??
			parsed.searchParams.get("reqId") ??
			"";
		return {
			atsPlatform: "taleo",
			jobKey: jobId ? `taleo:${tenant}/${jobId}` : "",
		};
	}

	// Rippling: ats.rippling.com or ats.<region>.rippling.com/(<locale>/)?<org>/jobs/<uuid>
	if (/^ats(?:\.[a-z0-9-]+)?\.rippling\.com$/i.test(host)) {
		const jobsIdx = segments.findIndex((s) => s.toLowerCase() === "jobs");
		const org = jobsIdx > 0 ? segments[jobsIdx - 1]?.toLowerCase() : undefined;
		const jobId = jobsIdx >= 0 ? segments[jobsIdx + 1] : undefined;
		return {
			atsPlatform: "rippling",
			jobKey: org && jobId ? `rippling:${org}/${jobId}` : "",
		};
	}

	// Workable: apply.workable.com/<org>/j/<shortcode> or jobs.workable.com/view/<id>
	if (host.endsWith("workable.com")) {
		const jIdx = segments.findIndex((s) => s.toLowerCase() === "j");
		if (jIdx > 0 && segments[jIdx + 1]) {
			const org = segments[jIdx - 1]?.toLowerCase() ?? "";
			return { atsPlatform: "workable", jobKey: `workable:${org}/${segments[jIdx + 1]}` };
		}
		const viewIdx = segments.findIndex((s) => s.toLowerCase() === "view");
		if (viewIdx >= 0 && segments[viewIdx + 1]) {
			return { atsPlatform: "workable", jobKey: `workable:${segments[viewIdx + 1]}` };
		}
		return { atsPlatform: "workable", jobKey: "" };
	}

	return { atsPlatform: "custom", jobKey: "" };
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

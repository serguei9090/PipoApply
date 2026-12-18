import { BUILTIN_ATS_PORTALS } from "../permissions/originRegistry";
import type { AtsPlatform } from "../schema";

export interface ParsedAtsUrl {
	atsPlatform: AtsPlatform;
	tenantOrOrg: string;
	jobId: string;
	jobKey: string;
}

const RIPPLING_ATS_HOST_RE = /^ats(?:\.[a-z0-9-]+)?\.rippling\.com$/i;
const RIPPLING_LOCALE_SEGMENT_RE = /^[a-z]{2}(?:-[A-Z]{2})?$/;
const WORKDAY_APPLY_TAIL_RE =
	/^(?:apply(?:manually)?|autofillwithresume|usemylastapplication|applywithlinkedin)$/i;

const EMPTY_PARSED_ATS_URL: ParsedAtsUrl = {
	atsPlatform: "custom",
	tenantOrOrg: "",
	jobId: "",
	jobKey: "",
};

export function detectAtsPlatformFromHostname(hostname: string): AtsPlatform {
	const host = hostname.trim().toLowerCase();
	if (!host) return "custom";

	if (RIPPLING_ATS_HOST_RE.test(host)) {
		return "rippling";
	}

	for (const portal of BUILTIN_ATS_PORTALS) {
		if (portal.hosts.some((builtin) => host === builtin || host.endsWith(`.${builtin}`))) {
			return portal.platform;
		}
	}

	return "custom";
}

export function detectAtsPlatformFromUrl(rawUrl: string): AtsPlatform {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl.trim());
	} catch {
		return "custom";
	}

	const ghJid = parsed.searchParams.get("gh_jid");
	if (ghJid && /^\d+$/.test(ghJid)) {
		return "greenhouse";
	}

	return detectAtsPlatformFromHostname(parsed.hostname);
}

export function formatAtsJobKey(platform: AtsPlatform, scope: string, jobId: string): string {
	const cleanJobId = jobId.trim();
	if (!cleanJobId || platform === "custom") {
		return "";
	}

	if (platform === "greenhouse") {
		return `greenhouse:${cleanJobId}`;
	}

	const cleanScope = scope.trim().toLowerCase();
	if (platform === "workday") {
		return cleanScope ? `workday:${cleanScope}/${cleanJobId}` : "";
	}

	return cleanScope ? `${platform}:${cleanScope}/${cleanJobId}` : `${platform}:${cleanJobId}`;
}

function parseGreenhouse(parsed: URL, segments: string[], host: string): ParsedAtsUrl {
	const ghJid = parsed.searchParams.get("gh_jid");
	const isGreenhouseHost = detectAtsPlatformFromHostname(host) === "greenhouse";
	const jobsIdx = segments.findIndex((s) => s.toLowerCase() === "jobs");

	if (ghJid && /^\d+$/.test(ghJid)) {
		const tenantOrOrg = isGreenhouseHost
			? (jobsIdx > 0 ? (segments[jobsIdx - 1] ?? "") : (segments[0] ?? "")).toLowerCase()
			: "";
		return {
			atsPlatform: "greenhouse",
			tenantOrOrg,
			jobId: ghJid,
			jobKey: formatAtsJobKey("greenhouse", tenantOrOrg, ghJid),
		};
	}

	if (segments[0]?.toLowerCase() === "embed" && segments[1]?.toLowerCase() === "job_app") {
		const forOrg = (parsed.searchParams.get("for") ?? "").trim().toLowerCase();
		const token = (parsed.searchParams.get("token") ?? "").trim();
		const jobId = /^\d+$/.test(token) ? token : "";
		return {
			atsPlatform: "greenhouse",
			tenantOrOrg: forOrg,
			jobId,
			jobKey: formatAtsJobKey("greenhouse", forOrg, jobId),
		};
	}

	const tenantOrOrg = (
		jobsIdx > 0 ? (segments[jobsIdx - 1] ?? "") : (segments[0] ?? "")
	).toLowerCase();
	const candidateId = jobsIdx >= 0 ? (segments[jobsIdx + 1] ?? "") : "";
	const jobId = /^\d+$/.test(candidateId) ? candidateId : "";
	return {
		atsPlatform: "greenhouse",
		tenantOrOrg,
		jobId,
		jobKey: formatAtsJobKey("greenhouse", tenantOrOrg, jobId),
	};
}

function parseLever(segments: string[]): ParsedAtsUrl {
	const tenantOrOrg = (segments[0] ?? "").toLowerCase();
	const rawJobId = segments[1] ?? "";
	const jobId = rawJobId && rawJobId.toLowerCase() !== "apply" ? rawJobId.toLowerCase() : "";
	return {
		atsPlatform: "lever",
		tenantOrOrg,
		jobId,
		jobKey: tenantOrOrg && jobId ? formatAtsJobKey("lever", tenantOrOrg, jobId) : "",
	};
}

function parseAshby(segments: string[]): ParsedAtsUrl {
	const tenantOrOrg = (segments[0] ?? "").toLowerCase();
	const rawJobId = segments[1] ?? "";
	const jobId = rawJobId && rawJobId.toLowerCase() !== "application" ? rawJobId.toLowerCase() : "";
	return {
		atsPlatform: "ashby",
		tenantOrOrg,
		jobId,
		jobKey: tenantOrOrg && jobId ? formatAtsJobKey("ashby", tenantOrOrg, jobId) : "",
	};
}

function parseWorkday(parsed: URL, segments: string[], host: string): ParsedAtsUrl {
	const hostMatch = host.match(/^([^.]+)\.(?:wd\d+\.)?myworkday(?:jobs|site)\.com$/i);
	const tenantOrOrg = hostMatch?.[1]?.toLowerCase() ?? "";

	const jobIdx = segments.findIndex(
		(seg) => seg.toLowerCase() === "job" || seg.toLowerCase() === "details",
	);

	let jobId = "";
	if (jobIdx !== -1) {
		const afterJob = segments.slice(jobIdx + 1);
		const applyIdx = afterJob.findIndex((seg) => WORKDAY_APPLY_TAIL_RE.test(seg));
		const tail = applyIdx !== -1 ? afterJob.slice(0, applyIdx) : afterJob;
		const slug = tail[tail.length - 1] ?? "";
		jobId = slug.includes("_") ? (slug.split("_").pop() ?? "") : slug;
	}

	if (!jobId) {
		jobId = parsed.searchParams.get("jobId") ?? parsed.searchParams.get("reqId") ?? "";
	}

	return {
		atsPlatform: "workday",
		tenantOrOrg,
		jobId,
		jobKey: formatAtsJobKey("workday", tenantOrOrg, jobId),
	};
}

function parseIcims(parsed: URL, segments: string[], host: string): ParsedAtsUrl {
	const hostMatch = host.match(/^([^.]+)\.icims\.com$/i);
	const tenantOrOrg = hostMatch?.[1]?.toLowerCase() ?? "";

	const jobsIdx = segments.findIndex((seg) => seg.toLowerCase() === "jobs");
	const pathCandidate = jobsIdx >= 0 ? (segments[jobsIdx + 1] ?? "") : "";
	const pathId = pathCandidate && pathCandidate.toLowerCase() !== "search" ? pathCandidate : "";
	const jobId =
		pathId || parsed.searchParams.get("jobId") || parsed.searchParams.get("reqId") || "";

	return {
		atsPlatform: "icims",
		tenantOrOrg,
		jobId,
		jobKey: formatAtsJobKey("icims", tenantOrOrg, jobId),
	};
}

function parseSmartRecruiters(segments: string[]): ParsedAtsUrl {
	const companyIdx = segments.findIndex((s) => s.toLowerCase() === "company");
	if (companyIdx >= 0 && segments[companyIdx + 1]) {
		const tenantOrOrg = (segments[companyIdx + 1] ?? "").toLowerCase();
		const pubIdx = segments.findIndex((s) => s.toLowerCase() === "publication");
		const jobId = pubIdx >= 0 ? (segments[pubIdx + 1] ?? "") : "";
		return {
			atsPlatform: "smartrecruiters",
			tenantOrOrg,
			jobId,
			jobKey: tenantOrOrg && jobId ? formatAtsJobKey("smartrecruiters", tenantOrOrg, jobId) : "",
		};
	}

	const tenantOrOrg = (segments[0] ?? "").toLowerCase();
	const idMatch = (segments[1] ?? "").match(/^(\d+|[0-9a-f-]{8,})/i);
	const jobId = idMatch?.[1] ?? "";
	return {
		atsPlatform: "smartrecruiters",
		tenantOrOrg,
		jobId,
		jobKey: tenantOrOrg && jobId ? formatAtsJobKey("smartrecruiters", tenantOrOrg, jobId) : "",
	};
}

function parseBambooHr(parsed: URL, segments: string[], host: string): ParsedAtsUrl {
	const hostMatch = host.match(/^([^.]+)\.bamboohr\.com$/i);
	const tenantOrOrg = hostMatch?.[1]?.toLowerCase() ?? "";

	const careersIdx = segments.findIndex((s) => s.toLowerCase() === "careers");
	const pathId = careersIdx >= 0 ? (segments[careersIdx + 1] ?? "") : "";
	const jobId = /^\d+$/.test(pathId) ? pathId : (parsed.searchParams.get("id") ?? "");

	return {
		atsPlatform: "bamboohr",
		tenantOrOrg,
		jobId,
		jobKey: formatAtsJobKey("bamboohr", tenantOrOrg, jobId),
	};
}

function parseTaleo(parsed: URL, host: string): ParsedAtsUrl {
	const hostMatch = host.match(/^([^.]+)\.taleo\.net$/i);
	const tenantOrOrg = hostMatch?.[1]?.toLowerCase() ?? "";
	const jobId =
		parsed.searchParams.get("job") ??
		parsed.searchParams.get("requisition") ??
		parsed.searchParams.get("reqId") ??
		"";

	return {
		atsPlatform: "taleo",
		tenantOrOrg,
		jobId,
		jobKey: formatAtsJobKey("taleo", tenantOrOrg, jobId),
	};
}

function parseRippling(segments: string[]): ParsedAtsUrl {
	const normalized =
		segments[0] && RIPPLING_LOCALE_SEGMENT_RE.test(segments[0]) ? segments.slice(1) : segments;
	const jobsIdx = normalized.findIndex((s) => s.toLowerCase() === "jobs");

	const tenantOrOrg = (
		jobsIdx > 0 ? (normalized[jobsIdx - 1] ?? "") : (normalized[0] ?? "")
	).toLowerCase();
	const jobId = jobsIdx > 0 ? (normalized[jobsIdx + 1] ?? "") : (normalized[1] ?? "");

	return {
		atsPlatform: "rippling",
		tenantOrOrg,
		jobId,
		jobKey: tenantOrOrg && jobId ? formatAtsJobKey("rippling", tenantOrOrg, jobId) : "",
	};
}

function parseWorkable(segments: string[]): ParsedAtsUrl {
	const jIdx = segments.findIndex((s) => s.toLowerCase() === "j");
	if (jIdx > 0 && segments[jIdx + 1]) {
		const tenantOrOrg = (segments[jIdx - 1] ?? "").toLowerCase();
		const jobId = segments[jIdx + 1] ?? "";
		return {
			atsPlatform: "workable",
			tenantOrOrg,
			jobId,
			jobKey: formatAtsJobKey("workable", tenantOrOrg, jobId),
		};
	}

	const viewIdx = segments.findIndex((s) => s.toLowerCase() === "view");
	if (viewIdx >= 0 && segments[viewIdx + 1]) {
		const jobId = segments[viewIdx + 1] ?? "";
		return {
			atsPlatform: "workable",
			tenantOrOrg: "",
			jobId,
			jobKey: formatAtsJobKey("workable", "", jobId),
		};
	}

	const tenantOrOrg = (segments[0] ?? "").toLowerCase();
	return {
		atsPlatform: "workable",
		tenantOrOrg,
		jobId: "",
		jobKey: "",
	};
}

export function parseAtsUrl(rawUrl: string): ParsedAtsUrl {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl.trim());
	} catch {
		return { ...EMPTY_PARSED_ATS_URL };
	}

	const atsPlatform = detectAtsPlatformFromUrl(rawUrl);
	if (atsPlatform === "custom") {
		return { ...EMPTY_PARSED_ATS_URL };
	}

	const host = parsed.hostname.toLowerCase();
	const segments = parsed.pathname.split("/").filter(Boolean);

	switch (atsPlatform) {
		case "greenhouse":
			return parseGreenhouse(parsed, segments, host);
		case "lever":
			return parseLever(segments);
		case "ashby":
			return parseAshby(segments);
		case "workday":
			return parseWorkday(parsed, segments, host);
		case "icims":
			return parseIcims(parsed, segments, host);
		case "smartrecruiters":
			return parseSmartRecruiters(segments);
		case "bamboohr":
			return parseBambooHr(parsed, segments, host);
		case "taleo":
			return parseTaleo(parsed, host);
		case "rippling":
			return parseRippling(segments);
		case "workable":
			return parseWorkable(segments);
	}
}

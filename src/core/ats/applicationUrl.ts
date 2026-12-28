import { parseAtsUrl } from "./urlParser";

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

const STEP_QUERY_PARAMS = new Set([
	"step",
	"page",
	"stage",
	"section",
	"tab",
	"wizard",
	"wizardstep",
	"wizard_step",
	"currentstep",
	"current_step",
	"stepindex",
	"step_index",
	"formstep",
	"form_step",
	"applicationstep",
	"application_step",
	"screen",
	"view",
]);

const WIZARD_STEP_SEGMENT_RE =
	/^(?:step[-_]?\d+|page[-_]?\d+|stage[-_]?\d+|questions?|review|experience|education|documents?|resume|demographics?|eeo|voluntary|personal(?:-?info)?|contact(?:-?info)?|profile|summary|confirm|confirmation|submit|disclosure|work-?auth(?:orization)?|additional(?:-?info)?|my-?information|my-?experience|application-?questions|voluntary-?disclosures|self-?identify)$/i;

const APPLICATION_TAIL_SEGMENT_RE =
	/^(?:apply|application|applymanually|autofillwithresume|usemylastapplication|applywithlinkedin)$/i;

const STEP_INDEX_PREFIX_RE = /^(?:step|page|stage)$/i;

const GENERIC_JOB_LIST_SEGMENTS = new Set(["jobs", "careers", "positions", "openings"]);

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

function normalizeApplicationScopePath(pathname: string): string[] {
	const segments = pathname
		.split("/")
		.filter(Boolean)
		.map((segment) => segment.toLowerCase());

	while (segments.length > 1) {
		const last = segments[segments.length - 1] ?? "";
		const prev = segments[segments.length - 2] ?? "";

		if (segments.length > 2 && /^\d+$/.test(last) && STEP_INDEX_PREFIX_RE.test(prev)) {
			segments.pop();
			segments.pop();
			continue;
		}
		if (WIZARD_STEP_SEGMENT_RE.test(last)) {
			segments.pop();
			continue;
		}
		if (
			APPLICATION_TAIL_SEGMENT_RE.test(last) &&
			(segments.length > 2 || !GENERIC_JOB_LIST_SEGMENTS.has(prev))
		) {
			segments.pop();
			continue;
		}
		break;
	}

	return segments;
}

function extractStableApplicationQuery(parsed: URL): string {
	const kept: Array<[string, string]> = [];
	for (const [key, value] of parsed.searchParams.entries()) {
		if (!STEP_QUERY_PARAMS.has(key.toLowerCase())) {
			kept.push([key, value]);
		}
	}
	kept.sort(([aKey, aVal], [bKey, bVal]) => aKey.localeCompare(bKey) || aVal.localeCompare(bVal));
	return kept.map(([k, v]) => `${k}=${v}`).join("&");
}

export function isSameApplicationUrl(urlA: string, urlB: string): boolean {
	const canonicalA = normalizeCanonicalUrl(urlA);
	const canonicalB = normalizeCanonicalUrl(urlB);
	if (!canonicalA || !canonicalB) return false;

	let parsedA: URL;
	let parsedB: URL;
	try {
		parsedA = new URL(canonicalA);
		parsedB = new URL(canonicalB);
	} catch {
		return false;
	}

	if (canonicalA === canonicalB) return true;

	if (parsedA.origin !== parsedB.origin) {
		return false;
	}

	const { jobKey: jobKeyA } = parseAtsUrl(canonicalA);
	const { jobKey: jobKeyB } = parseAtsUrl(canonicalB);
	if (jobKeyA || jobKeyB) {
		return Boolean(jobKeyA && jobKeyB && jobKeyA === jobKeyB);
	}

	if (extractStableApplicationQuery(parsedA) !== extractStableApplicationQuery(parsedB)) {
		return false;
	}

	const scopeA = normalizeApplicationScopePath(parsedA.pathname);
	const scopeB = normalizeApplicationScopePath(parsedB.pathname);
	if (scopeA.length === 0 || scopeA.length !== scopeB.length) {
		return false;
	}

	return scopeA.every((segment, index) => segment === scopeB[index]);
}

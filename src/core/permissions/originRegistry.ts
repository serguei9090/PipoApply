import type { AtsPlatform } from "../schema";
import rawRegistry from "./originRegistry.json";

export interface BuiltinAtsPortalEntry {
	readonly platform: Exclude<AtsPlatform, "custom">;
	readonly label: string;
	readonly hosts: readonly string[];
	readonly patterns: readonly string[];
}

export interface RequiredAiOriginEntry {
	readonly id: string;
	readonly label: string;
	readonly pattern: string;
}

export const BUILTIN_ATS_PORTALS: readonly BuiltinAtsPortalEntry[] =
	rawRegistry.builtinAtsPortals as readonly BuiltinAtsPortalEntry[];

export const REQUIRED_AI_ORIGINS: readonly RequiredAiOriginEntry[] =
	rawRegistry.requiredAiOrigins as readonly RequiredAiOriginEntry[];

export const JOB_DISCOVERY_ORIGINS: readonly RequiredAiOriginEntry[] =
	(rawRegistry.jobDiscoveryOrigins ?? []) as readonly RequiredAiOriginEntry[];

export const BUILTIN_ATS_HOSTS: readonly string[] = BUILTIN_ATS_PORTALS.flatMap(
	(portal) => portal.hosts,
);

export const BUILTIN_ATS_MATCH_PATTERNS: readonly string[] = BUILTIN_ATS_PORTALS.flatMap(
	(portal) => portal.patterns,
);

export const REQUIRED_AI_ORIGIN_PATTERNS: readonly string[] = REQUIRED_AI_ORIGINS.map(
	(origin) => origin.pattern,
);

export const JOB_DISCOVERY_ORIGIN_PATTERNS: readonly string[] = JOB_DISCOVERY_ORIGINS.map(
	(origin) => origin.pattern,
);

export const MANIFEST_REQUIRED_HOST_PERMISSIONS: readonly string[] = [
	...BUILTIN_ATS_MATCH_PATTERNS,
	...REQUIRED_AI_ORIGIN_PATTERNS,
	...JOB_DISCOVERY_ORIGIN_PATTERNS,
];

export const DYNAMIC_SCRIPT_ID_PREFIX = "pipoapply-custom-origin-";

function normalizePatternKey(pattern: string): string {
	return pattern.trim().toLowerCase();
}

const MANIFEST_PATTERN_SET = new Set(MANIFEST_REQUIRED_HOST_PERMISSIONS.map(normalizePatternKey));

function extractPatternHost(pattern: string): string {
	const trimmed = pattern.trim().toLowerCase();
	const match = trimmed.match(/^(?:\*|https?):\/\/([^/]+)/i);
	if (!match?.[1]) return "";
	return match[1].replace(/^\*\./, "");
}

export function isBuiltinAtsHostname(hostname: string): boolean {
	const host = hostname.trim().toLowerCase();
	if (!host) return false;
	return BUILTIN_ATS_HOSTS.some((builtin) => host === builtin || host.endsWith(`.${builtin}`));
}

export function isBuiltinAtsUrl(rawUrl: string): boolean {
	try {
		const parsed = new URL(rawUrl);
		return isBuiltinAtsHostname(parsed.hostname);
	} catch {
		return false;
	}
}

export function normalizeOriginPattern(rawOriginOrUrl: string): string | null {
	const trimmed = rawOriginOrUrl.trim();
	if (!trimmed) return null;

	// Already a Chrome match pattern like "https://careers.acme.com/*"
	const patternMatch = trimmed.match(/^(https?):\/\/([^/*?#:]+(?::\d+)?)\/\*$/i);
	if (patternMatch?.[1] && patternMatch[2]) {
		return `${patternMatch[1].toLowerCase()}://${patternMatch[2].toLowerCase()}/*`;
	}

	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
			return null;
		}
		return `${parsed.protocol}//${parsed.host.toLowerCase()}/*`;
	} catch {
		return null;
	}
}

export function isManifestDeclaredOrigin(originPattern: string): boolean {
	const key = normalizePatternKey(originPattern);
	if (!key) return false;
	if (MANIFEST_PATTERN_SET.has(key)) {
		return true;
	}

	const hostWithPort = extractPatternHost(key);
	if (!hostWithPort) return false;

	// Strip optional port when matching built-in ATS hostnames
	const hostOnly = hostWithPort.replace(/:\d+$/, "");
	if (isBuiltinAtsHostname(hostOnly)) {
		return true;
	}

	// Match required AI origins even if scheme/wildcard formatting varies
	return REQUIRED_AI_ORIGIN_PATTERNS.some((aiPattern) => {
		const aiHost = extractPatternHost(aiPattern);
		return aiHost.length > 0 && aiHost === hostWithPort;
	});
}

export function filterCustomGrantedOrigins(origins: readonly string[]): string[] {
	const seen = new Set<string>();
	const result: string[] = [];
	for (const origin of origins) {
		const trimmed = origin.trim();
		if (!trimmed || isManifestDeclaredOrigin(trimmed)) continue;
		const dedupKey = trimmed.toLowerCase();
		if (seen.has(dedupKey)) continue;
		seen.add(dedupKey);
		result.push(trimmed);
	}
	return result;
}

export function buildDynamicScriptId(originPattern: string): string {
	const normalized = normalizeOriginPattern(originPattern) ?? originPattern.trim().toLowerCase();
	const slug = normalized
		.replace(/^https?:\/\//i, "")
		.replace(/\/\*$/, "")
		.replace(/[^a-z0-9]+/gi, "-")
		.replace(/^-|-$/g, "")
		.toLowerCase();
	return `${DYNAMIC_SCRIPT_ID_PREFIX}${slug || "site"}`;
}

const GITHUB_ISSUES_NEW_URL = "https://github.com/serguei9090/PipoApply/issues/new";

export interface DiagnosticReportInput {
	tabUrl: string;
	atsPlatform?: string | null;
	fieldCount?: number | null;
	company?: string | null;
	role?: string | null;
}

function stripFallbackUserinfo(trimmed: string): string {
	const withoutQueryOrHash = trimmed.split(/[?#]/, 1)[0] ?? "";
	if (!withoutQueryOrHash) return "N/A";

	const authorityMatch = withoutQueryOrHash.match(/^([^/\\]*:\/\/|\/\/)([^/\\]*)(.*)$/);
	if (authorityMatch) {
		const prefix = authorityMatch[1] ?? "";
		const authority = authorityMatch[2] ?? "";
		const rest = authorityMatch[3] ?? "";
		const atIndex = authority.lastIndexOf("@");
		if (atIndex === -1) return withoutQueryOrHash;
		const host = authority.slice(atIndex + 1);
		return host ? `${prefix}${host}${rest}` : "N/A";
	}

	const sepIndex = withoutQueryOrHash.search(/[/\\]/);
	const head = sepIndex === -1 ? withoutQueryOrHash : withoutQueryOrHash.slice(0, sepIndex);
	const tail = sepIndex === -1 ? "" : withoutQueryOrHash.slice(sepIndex);
	const atIndex = head.lastIndexOf("@");
	if (atIndex !== -1) {
		const host = head.slice(atIndex + 1);
		return host ? `${host}${tail}` : "N/A";
	}

	return withoutQueryOrHash;
}

/**
 * Strips embedded credentials (username/password), query parameters, and URL
 * fragments so personal tokens, HTTP Basic Auth credentials, tracking IDs, or
 * session parameters never leak into GitHub issue URLs or copied reports.
 */
export function sanitizeUrlForReport(rawUrl: string): string {
	const trimmed = rawUrl.trim();
	if (!trimmed) return "N/A";
	try {
		const parsed = new URL(trimmed);
		if (!trimmed.includes("://") && !parsed.host) {
			return stripFallbackUserinfo(trimmed);
		}
		parsed.username = "";
		parsed.password = "";
		parsed.search = "";
		parsed.hash = "";
		return parsed.toString();
	} catch {
		return stripFallbackUserinfo(trimmed);
	}
}

export function buildDiagnosticReportText(input: DiagnosticReportInput): string {
	const sanitizedUrl = sanitizeUrlForReport(input.tabUrl);
	const platform = input.atsPlatform?.trim() || "unknown";
	const fieldCount =
		typeof input.fieldCount === "number" && Number.isFinite(input.fieldCount)
			? String(input.fieldCount)
			: "0";

	const lines = [
		"### Page Diagnostics",
		`- **Page URL (query stripped):** ${sanitizedUrl}`,
		`- **ATS Platform:** ${platform}`,
		`- **Detected Fields:** ${fieldCount}`,
	];

	if (input.company?.trim()) {
		lines.push(`- **Company:** ${input.company.trim()}`);
	}
	if (input.role?.trim()) {
		lines.push(`- **Role:** ${input.role.trim()}`);
	}

	lines.push(
		"",
		"### What happened?",
		"<!-- Describe which fields failed to fill or behaved unexpectedly. -->",
		"",
		"### Expected behavior",
		"<!-- Describe what PipoApply should have filled. -->",
	);

	return lines.join("\n");
}

export function buildDiagnosticReportUrl(input: DiagnosticReportInput): string {
	const sanitizedUrl = sanitizeUrlForReport(input.tabUrl);
	const platform = (input.atsPlatform?.trim() || "custom").toUpperCase();
	let hostname = "";
	try {
		hostname = new URL(sanitizedUrl).hostname;
	} catch {
		hostname = "";
	}

	const title = hostname
		? `Broken form report: ${platform} (${hostname})`
		: `Broken form report: ${platform}`;

	const params = new URLSearchParams({
		title,
		body: buildDiagnosticReportText(input),
		labels: "bug",
	});

	return `${GITHUB_ISSUES_NEW_URL}?${params.toString()}`;
}

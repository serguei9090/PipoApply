const GITHUB_ISSUES_NEW_URL = "https://github.com/serguei9090/PipoApply/issues/new";

export interface DiagnosticReportInput {
	tabUrl: string;
	atsPlatform?: string | null;
	fieldCount?: number | null;
	company?: string | null;
	role?: string | null;
}

/**
 * Strips query parameters and URL fragments so personal tokens, tracking IDs,
 * or session parameters never leak into GitHub issue URLs or copied reports.
 */
export function sanitizeUrlForReport(rawUrl: string): string {
	const trimmed = rawUrl.trim();
	if (!trimmed) return "N/A";
	try {
		const parsed = new URL(trimmed);
		parsed.search = "";
		parsed.hash = "";
		return parsed.toString();
	} catch {
		return trimmed.split(/[?#]/, 1)[0] || "N/A";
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

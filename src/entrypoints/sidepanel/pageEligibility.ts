import type { FrameScanSummary } from "../../core/schema";

export type PageEligibilityState =
	| "scanning"
	| "unsupported_url"
	| "https_required"
	| "needs_permission"
	| "no_fields"
	| "ready";

export type PermissionRequestState = "idle" | "requesting" | "denied" | "error";

export type TabUrlKind = "https" | "http" | "unsupported";

export interface PageEligibilityInput {
	tabId: number | null;
	tabUrl: string;
	scanning: boolean;
	needsPermission: boolean;
	scan: FrameScanSummary | null;
}

export function classifyTabUrl(rawUrl: string): TabUrlKind {
	const trimmed = rawUrl.trim();
	if (!trimmed) return "unsupported";
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol === "https:") return "https";
		if (parsed.protocol === "http:") return "http";
		return "unsupported";
	} catch {
		return "unsupported";
	}
}

export function getHttpsOriginPattern(rawUrl: string): string | null {
	const trimmed = rawUrl.trim();
	if (!trimmed) return null;
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== "https:") return null;
		return `https://${parsed.hostname}/*`;
	} catch {
		return null;
	}
}

export function formatDisplayUrl(rawUrl: string): string {
	const trimmed = rawUrl.trim();
	if (!trimmed) return "";
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol === "http:" || parsed.protocol === "https:") {
			const cleanPath = parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, "");
			return `${parsed.host}${cleanPath}`;
		}
		return trimmed;
	} catch {
		return trimmed;
	}
}

export function resolvePageEligibility(input: PageEligibilityInput): PageEligibilityState {
	const { tabId, tabUrl, scanning, needsPermission, scan } = input;

	if (scanning && !scan) {
		return "scanning";
	}

	if (!tabId) {
		return "unsupported_url";
	}

	const urlKind = classifyTabUrl(tabUrl);
	if (urlKind === "unsupported") {
		return "unsupported_url";
	}
	if (urlKind === "http") {
		return "https_required";
	}
	if (needsPermission) {
		return "needs_permission";
	}
	if (!scan || scan.fieldCount <= 0) {
		return "no_fields";
	}
	return "ready";
}

export function getFillDisabledHelper(state: PageEligibilityState): string | null {
	switch (state) {
		case "scanning":
			return "Scanning this page for fillable fields...";
		case "unsupported_url":
			return "Autofill is unavailable on this browser page.";
		case "https_required":
			return "Switch to an HTTPS page to enable Fill Page.";
		case "needs_permission":
			return "Allow this site to enable Fill Page.";
		case "no_fields":
			return "No fillable fields detected on this page.";
		case "ready":
			return null;
	}
}

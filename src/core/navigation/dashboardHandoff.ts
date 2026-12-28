export const DASHBOARD_NAV_SECTIONS = [
	"onboarding",
	"profile",
	"vault",
	"dictionary",
	"history",
	"permissions",
	"ai",
	"discovery",
	"queue",
	"settings",
] as const;

export type DashboardNavSection = (typeof DASHBOARD_NAV_SECTIONS)[number];

export const PROFILE_FOCUS_SECTION_IDS = [
	"contact",
	"workAuthorization",
	"linksDefaults",
	"experienceEducation",
] as const;

export type ProfileFocusSectionId = (typeof PROFILE_FOCUS_SECTION_IDS)[number];

export interface ParsedDashboardHash {
	section: DashboardNavSection;
	focusSectionId: ProfileFocusSectionId | null;
	isEmpty: boolean;
}

export interface OpenOrFocusDashboardOptions {
	section?: string | null;
	sectionId?: string | null;
}

export interface OpenOrFocusDashboardResult {
	ok: boolean;
	reused?: boolean;
	tabId?: number;
	url?: string;
	error?: string;
}

export interface DashboardHandoffChromeApi {
	runtime?: {
		getURL?: (path: string) => string;
	};
	tabs?: {
		query?: (queryInfo: chrome.tabs.QueryInfo) => Promise<chrome.tabs.Tab[]>;
		update?: (
			tabId: number,
			updateProperties: chrome.tabs.UpdateProperties,
		) => Promise<chrome.tabs.Tab | undefined>;
		create?: (createProperties: chrome.tabs.CreateProperties) => Promise<chrome.tabs.Tab>;
	};
	windows?: {
		update?: (
			windowId: number,
			updateInfo: chrome.windows.UpdateInfo,
		) => Promise<chrome.windows.Window>;
	};
}

const DASHBOARD_NAV_SECTION_SET: ReadonlySet<string> = new Set(DASHBOARD_NAV_SECTIONS);
const PROFILE_FOCUS_SECTION_SET: ReadonlySet<string> = new Set(PROFILE_FOCUS_SECTION_IDS);

export function sanitizeDashboardSection(section?: string | null): DashboardNavSection | null {
	if (typeof section !== "string") return null;
	const trimmed = section.trim();
	return DASHBOARD_NAV_SECTION_SET.has(trimmed) ? (trimmed as DashboardNavSection) : null;
}

export function sanitizeProfileFocusSectionId(
	sectionId?: string | null,
): ProfileFocusSectionId | null {
	if (typeof sectionId !== "string") return null;
	const trimmed = sectionId.trim();
	return PROFILE_FOCUS_SECTION_SET.has(trimmed) ? (trimmed as ProfileFocusSectionId) : null;
}

export function buildDashboardHash(section?: string | null, sectionId?: string | null): string {
	const safeSection = sanitizeDashboardSection(section);
	if (!safeSection) return "";
	if (safeSection === "profile") {
		const safeFocus = sanitizeProfileFocusSectionId(sectionId);
		if (safeFocus) {
			return `#profile?focus=${encodeURIComponent(safeFocus)}`;
		}
	}
	return `#${safeSection}`;
}

export function buildDashboardUrl(
	baseUrl: string,
	section?: string | null,
	sectionId?: string | null,
): string {
	return `${baseUrl}${buildDashboardHash(section, sectionId)}`;
}

export function parseDashboardHash(rawHash: string): ParsedDashboardHash {
	const cleaned = rawHash.replace(/^#/, "").trim();
	if (cleaned === "") {
		return {
			section: "profile",
			focusSectionId: null,
			isEmpty: true,
		};
	}

	const queryIndex = cleaned.indexOf("?");
	const rawSection = queryIndex === -1 ? cleaned : cleaned.slice(0, queryIndex);
	const rawQuery = queryIndex === -1 ? "" : cleaned.slice(queryIndex + 1);

	const section = sanitizeDashboardSection(rawSection) ?? "profile";
	let focusSectionId: ProfileFocusSectionId | null = null;
	if (section === "profile" && rawQuery.length > 0) {
		const params = new URLSearchParams(rawQuery);
		focusSectionId = sanitizeProfileFocusSectionId(params.get("focus"));
	}

	return {
		section,
		focusSectionId,
		isEmpty: false,
	};
}

function isMatchingDashboardTab(tab: chrome.tabs.Tab, baseUrl: string): boolean {
	if (typeof tab.id !== "number") return false;
	const candidateUrl = tab.url ?? tab.pendingUrl;
	if (typeof candidateUrl !== "string") return false;
	if (candidateUrl === baseUrl) return true;
	if (!candidateUrl.startsWith(baseUrl)) return false;
	const nextChar = candidateUrl[baseUrl.length];
	return nextChar === "#" || nextChar === "?";
}

export async function openOrFocusDashboard(
	options: OpenOrFocusDashboardOptions = {},
	deps?: DashboardHandoffChromeApi,
): Promise<OpenOrFocusDashboardResult> {
	const api: DashboardHandoffChromeApi | undefined =
		deps ?? (typeof chrome !== "undefined" ? chrome : undefined);

	if (!api?.runtime?.getURL || !api.tabs?.create) {
		return { ok: false, error: "Tabs API unavailable." };
	}

	const baseUrl = api.runtime.getURL("dashboard.html");
	const targetUrl = buildDashboardUrl(baseUrl, options.section, options.sectionId);

	if (typeof api.tabs.query === "function" && typeof api.tabs.update === "function") {
		try {
			const tabs = await api.tabs.query({ url: `${baseUrl}*` });
			const matchingTabs = Array.isArray(tabs)
				? tabs.filter((tab) => isMatchingDashboardTab(tab, baseUrl))
				: [];
			const existingTab = matchingTabs.find((tab) => tab.active) ?? matchingTabs[0];

			if (existingTab && typeof existingTab.id === "number") {
				await api.tabs.update(existingTab.id, { url: targetUrl, active: true });
				if (typeof existingTab.windowId === "number" && typeof api.windows?.update === "function") {
					await api.windows.update(existingTab.windowId, { focused: true });
				}
				return {
					ok: true,
					reused: true,
					tabId: existingTab.id,
					url: targetUrl,
				};
			}
		} catch {
			// Fall back to creating a new Dashboard tab if querying, updating, or focusing the window fails.
		}
	}

	try {
		const created = await api.tabs.create({ url: targetUrl });
		return {
			ok: true,
			reused: false,
			tabId: created?.id,
			url: targetUrl,
		};
	} catch (error) {
		return {
			ok: false,
			error: error instanceof Error ? error.message : "Failed to open Dashboard tab.",
		};
	}
}

import { normalizeCanonicalUrl, parseAtsUrl } from "../../../core/ats";
import { normalizeLabel } from "../../../core/engine/normalizeLabel";
import type { ApplicationHistoryEntry, AtsPlatform } from "../../../core/schema";

export { normalizeCanonicalUrl };
export { isSafeHttpUrl } from "../../../core/schema";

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

function mergeNotes(existingNotesRaw: string, incomingNotesRaw: string): string {
	const incomingNotes = incomingNotesRaw.trim();
	if (!incomingNotes) return existingNotesRaw;
	const existingNotes = existingNotesRaw.trim();
	if (!existingNotes) return incomingNotes;
	if (
		existingNotes === incomingNotes ||
		existingNotes.split(/\r?\n/).some((line) => line.trim() === incomingNotes)
	) {
		return existingNotesRaw;
	}
	return `${existingNotes}\n${incomingNotes}`;
}

export function mergeManualHistoryEntry(
	existing: ApplicationHistoryEntry,
	incoming: ApplicationHistoryEntry,
	now = new Date().toISOString(),
): ApplicationHistoryEntry {
	const company = incoming.company.trim() || existing.company;
	const role = incoming.role.trim() || existing.role;
	const rawUrl = incoming.rawUrl.trim() || existing.rawUrl;
	const canonicalUrl = incoming.canonicalUrl.trim() || existing.canonicalUrl;
	const jobKey = incoming.jobKey || existing.jobKey;
	const roleFingerprint =
		buildRoleFingerprint(company, role) || incoming.roleFingerprint || existing.roleFingerprint;
	const atsPlatform =
		incoming.atsPlatform !== "custom" ? incoming.atsPlatform : existing.atsPlatform;
	const resumeVariantId = incoming.resumeVariantId || existing.resumeVariantId;

	return {
		...existing,
		id: existing.id,
		createdAt: existing.createdAt,
		jobDescription: incoming.jobDescription || existing.jobDescription,
		matchScore: incoming.matchScore !== null ? incoming.matchScore : existing.matchScore,
		company,
		role,
		rawUrl,
		canonicalUrl,
		jobKey,
		roleFingerprint,
		atsPlatform,
		resumeVariantId,
		status: incoming.status,
		notes: mergeNotes(existing.notes, incoming.notes),
		updatedAt: now,
	};
}

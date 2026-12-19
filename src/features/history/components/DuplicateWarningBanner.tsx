import { TriangleAlert } from "lucide-react";
import type { DuplicateLookupResult } from "../utils/historyDedup";

export interface DuplicateWarningBannerProps {
	duplicate: DuplicateLookupResult;
}

export function DuplicateWarningBanner({ duplicate }: DuplicateWarningBannerProps) {
	if (
		duplicate.matchType === "none" ||
		!duplicate.matchedEntry ||
		duplicate.matchedEntry.status === "saved"
	) {
		return null;
	}

	const entry = duplicate.matchedEntry;
	const dateLabel = entry.createdAt.slice(0, 10);
	const statusLabel = entry.status.charAt(0).toUpperCase() + entry.status.slice(1);
	const isSoft = duplicate.matchType === "soft";

	return (
		<div
			role="alert"
			className="flex items-start gap-2.5 rounded-[var(--radius-md)] border border-[var(--color-warning-border)] bg-[var(--color-warning-soft)] px-3 py-2.5 text-xs text-[var(--color-warning)]"
		>
			<TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
			<div className="min-w-0">
				<p className="font-semibold">
					{isSoft ? "Possible Duplicate Application" : "Duplicate Application Detected"}
				</p>
				<p className="mt-0.5 opacity-90">
					Already {statusLabel.toLowerCase()} on {dateLabel}
					{entry.company ? ` — ${entry.company}` : ""}
					{entry.role ? ` (${entry.role})` : ""}
					{isSoft ? " [matched by company & role]" : ""}.
				</p>
			</div>
		</div>
	);
}

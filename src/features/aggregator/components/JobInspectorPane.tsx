import { Bookmark, CheckCircle2, ExternalLink, RotateCcw, Send, X } from "lucide-react";
import { getMatchBadgeVariant } from "../../../components/common";
import { Badge, Button, Card } from "../../../components/ui";
import type { DiscoveredJob } from "../../../core/schema";

export interface JobInspectorPaneProps {
	job: DiscoveredJob;
	activeResumeName?: string | null;
	isQueued: boolean;
	isApplied: boolean;
	isSaved: boolean;
	isDismissed: boolean;
	onSendToQueue: (job: DiscoveredJob) => void;
	onSave: (job: DiscoveredJob) => void;
	onDismiss: (job: DiscoveredJob) => void;
	onRestore: (job: DiscoveredJob) => void;
	onCloseMobile?: () => void;
}

function splitPlainTextParagraphs(text: string): string[] {
	return text
		.split(/\n{2,}/)
		.map((part) => part.trim())
		.filter(Boolean);
}

export function JobInspectorPane({
	job,
	activeResumeName,
	isQueued,
	isApplied,
	isSaved,
	isDismissed,
	onSendToQueue,
	onSave,
	onDismiss,
	onRestore,
	onCloseMobile,
}: JobInspectorPaneProps) {
	const matchedCount = job.matchedKeywords.length;
	const missingCount = job.missingKeywords.length;
	const totalSkills = matchedCount + missingCount;
	const fullText = job.description?.trim() || job.snippet?.trim() || "";
	const isLegacySnippetOnly = !job.description && Boolean(job.snippet);
	const paragraphs = splitPlainTextParagraphs(fullText);

	return (
		<Card padding="md" className="space-y-5">
			<div className="flex flex-col gap-4 border-b border-border pb-4 sm:flex-row sm:items-start sm:justify-between">
				<div className="min-w-0 space-y-1.5">
					<div className="flex flex-wrap items-center gap-1.5">
						<Badge variant={getMatchBadgeVariant(job.matchScore)}>
							{job.matchScore !== null ? `${job.matchScore}% Match` : "Unscored"}
						</Badge>
						<Badge variant="neutral">{job.source.toUpperCase()}</Badge>
						{job.remote ? <Badge variant="primary">Remote</Badge> : null}
						{isApplied ? (
							<Badge
								variant="success"
								icon={
									<span
										className="block h-1.5 w-1.5 rounded-full bg-[var(--color-success)]"
										aria-hidden="true"
									/>
								}
							>
								Applied
							</Badge>
						) : null}
						{isDismissed ? <Badge variant="warning">Hidden</Badge> : null}
					</div>
					<h2 className="text-lg font-semibold leading-snug text-ink">{job.title}</h2>
					<p className="text-xs text-ink-secondary">
						{job.company}
						{job.location ? ` · ${job.location}` : ""}
					</p>
				</div>

				<div className="flex shrink-0 flex-wrap items-center gap-1.5">
					{isDismissed ? (
						<Button
							variant="primary"
							size="sm"
							leftIcon={<RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}
							onClick={() => onRestore(job)}
						>
							Restore
						</Button>
					) : (
						<>
							<Button
								variant="primary"
								size="sm"
								disabled={isApplied || isQueued}
								leftIcon={
									isApplied ? (
										<CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
									) : (
										<Send className="h-3.5 w-3.5" aria-hidden="true" />
									)
								}
								onClick={() => onSendToQueue(job)}
							>
								{isApplied ? "Applied" : isQueued ? "Queued" : "Send to Queue"}
							</Button>
							<Button
								variant="secondary"
								size="sm"
								disabled={isApplied || isSaved}
								leftIcon={<Bookmark className="h-3.5 w-3.5" aria-hidden="true" />}
								onClick={() => onSave(job)}
							>
								{isApplied || isSaved ? "Saved" : "Save"}
							</Button>
						</>
					)}
					<a
						href={job.url}
						target="_blank"
						rel="noreferrer"
						className="inline-flex h-8 items-center gap-1 rounded-[var(--radius-md)] border border-border bg-surface px-2.5 text-xs font-medium text-ink-secondary hover:bg-subtle hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
					>
						<span>Open</span>
						<ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
					</a>
					{!isDismissed ? (
						<Button
							variant="ghost"
							size="sm"
							aria-label={`Dismiss ${job.title}`}
							onClick={() => onDismiss(job)}
						>
							<X className="h-3.5 w-3.5" aria-hidden="true" />
						</Button>
					) : null}
					{onCloseMobile ? (
						<Button variant="ghost" size="sm" aria-label="Back to job list" onClick={onCloseMobile}>
							Back
						</Button>
					) : null}
				</div>
			</div>

			<section aria-label="Match Breakdown" className="space-y-2.5">
				<div className="flex flex-wrap items-baseline justify-between gap-2">
					<h3 className="text-sm font-semibold text-ink">Match Breakdown</h3>
					<span className="text-xs text-ink-muted">
						{totalSkills > 0
							? `${matchedCount} of ${totalSkills} required skills matched${activeResumeName ? ` against ${activeResumeName}` : ""}`
							: activeResumeName
								? `No extractable keywords scored against ${activeResumeName}`
								: "Add an active resume to score skills"}
					</span>
				</div>

				<div className="space-y-2.5 rounded-[var(--radius-md)] border border-border bg-subtle/60 p-3.5">
					<div className="flex flex-wrap items-center gap-1.5">
						<span className="mr-1 text-[10px] font-semibold uppercase tracking-wide text-ink-muted">
							Matched Skills
						</span>
						{matchedCount > 0 ? (
							job.matchedKeywords.map((kw) => (
								<span
									key={`${job.jobKey}-matched-${kw}`}
									className="rounded-full border border-[var(--color-success-border)] bg-[var(--color-success-soft)] px-2.5 py-0.5 text-xs font-medium text-[var(--color-success)]"
								>
									{kw}
								</span>
							))
						) : (
							<span className="text-xs text-ink-muted">None matched yet</span>
						)}
					</div>

					<div className="flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2">
						<span className="mr-1 text-[10px] font-semibold uppercase tracking-wide text-ink-muted">
							Missing Skills
						</span>
						{missingCount > 0 ? (
							job.missingKeywords.map((kw) => (
								<span
									key={`${job.jobKey}-missing-${kw}`}
									className="rounded-full border border-[var(--color-warning-border)] bg-[var(--color-warning-soft)] px-2.5 py-0.5 text-xs font-medium text-[var(--color-warning)]"
								>
									{kw}
								</span>
							))
						) : (
							<span className="text-xs text-ink-muted">
								{totalSkills > 0 ? "No missing skills detected" : "None"}
							</span>
						)}
					</div>
				</div>
			</section>

			<section aria-label="Job Description" className="space-y-2.5">
				<h3 className="text-sm font-semibold text-ink">Job Description</h3>
				{paragraphs.length > 0 ? (
					<div className="space-y-3 text-xs leading-relaxed text-ink-secondary whitespace-pre-line break-words">
						{paragraphs.map((paragraph, index) => (
							<p key={`${job.jobKey}-p-${index}`}>{paragraph}</p>
						))}
					</div>
				) : (
					<p className="text-xs text-ink-muted">No description provided by this job board.</p>
				)}
				{isLegacySnippetOnly ? (
					<p className="text-[11px] italic text-ink-muted">
						Showing cached preview snippet. Refresh jobs to load the full description.
					</p>
				) : null}
			</section>
		</Card>
	);
}

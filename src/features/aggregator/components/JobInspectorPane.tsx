import {
	ArrowLeft,
	Bookmark,
	CircleCheck,
	ExternalLink,
	EyeOff,
	FileText,
	RotateCcw,
	Send,
} from "lucide-react";
import { useEffect, useRef } from "react";
import { getMatchBadgeVariant } from "../../../components/common";
import { Badge, Button, Card } from "../../../components/ui";
import { type DiscoveredJob, isSafeHttpUrl } from "../../../core/schema";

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
	onOpenResumeVault?: () => void;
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
	onOpenResumeVault,
	onCloseMobile,
}: JobInspectorPaneProps) {
	const bodyRef = useRef<HTMLDivElement | null>(null);
	const matchedCount = job.matchedKeywords.length;
	const missingCount = job.missingKeywords.length;
	const totalSkills = matchedCount + missingCount;
	const fullText = job.description?.trim() || job.snippet?.trim() || "";
	const isLegacySnippetOnly = !job.description && Boolean(job.snippet);
	const paragraphs = splitPlainTextParagraphs(fullText);

	useEffect(() => {
		void job.jobKey;
		if (bodyRef.current) {
			bodyRef.current.scrollTop = 0;
		}
	}, [job.jobKey]);

	return (
		<Card
			padding="none"
			className="flex min-h-0 w-full flex-col overflow-hidden"
			bodyClassName="flex min-h-0 flex-auto flex-col overflow-hidden"
		>
			{onCloseMobile ? (
				<div className="flex shrink-0 items-center justify-between border-b border-border bg-subtle/40 px-3 py-1.5 sm:px-4">
					<Button
						variant="ghost"
						size="sm"
						aria-label="Back to job list"
						leftIcon={<ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />}
						onClick={onCloseMobile}
					>
						Back
					</Button>
				</div>
			) : null}

			<div className="shrink-0 border-b border-border bg-surface px-3.5 py-3 shadow-[var(--shadow-sm)] sm:px-4 sm:py-3.5">
				<div className="grid grid-cols-1 gap-2 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center lg:gap-x-3 lg:gap-y-1.5">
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

					<div className="min-w-0 space-y-0.5 lg:col-span-2 lg:row-start-2">
						<h2 className="text-base font-semibold leading-snug text-ink sm:text-lg">
							{job.title}
						</h2>
						<p className="text-xs text-ink-secondary">
							{job.company}
							{job.location ? ` · ${job.location}` : ""}
						</p>
					</div>

					<div className="flex shrink-0 flex-wrap items-center gap-1.5 lg:col-start-2 lg:row-start-1">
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
											<CircleCheck className="h-3.5 w-3.5" aria-hidden="true" />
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
						{isSafeHttpUrl(job.url) ? (
							<a
								href={job.url}
								target="_blank"
								rel="noreferrer"
								className="inline-flex h-8 items-center gap-1 rounded-[var(--radius-md)] border border-border bg-surface px-2.5 text-xs font-medium text-ink-secondary hover:bg-subtle hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
							>
								<span>Open</span>
								<ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
							</a>
						) : null}
						{!isDismissed ? (
							<Button
								variant="ghost"
								size="sm"
								aria-label={`Dismiss ${job.title}`}
								leftIcon={<EyeOff className="h-3.5 w-3.5" aria-hidden="true" />}
								onClick={() => onDismiss(job)}
							>
								Dismiss
							</Button>
						) : null}
					</div>
				</div>
			</div>

			<div
				ref={bodyRef}
				// biome-ignore lint/a11y/noNoninteractiveTabindex: WCAG 2.2 SC 2.1.1 (G202) requires scrollable container to be keyboard-focusable
				tabIndex={0}
				// biome-ignore lint/a11y/useSemanticElements: explicit role="region" names the scrollable job details container consistently across assistive technologies
				role="region"
				aria-label={`Job details for ${job.title}`}
				className="min-h-0 flex-auto space-y-5 overflow-y-auto p-3.5 sm:p-4 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--color-focus-ring)]"
			>
				<section aria-label="Match Breakdown" className="space-y-2.5">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<h3 className="text-sm font-semibold text-ink">Match Breakdown</h3>
						<div className="flex flex-wrap items-center gap-2">
							<span className="text-xs text-ink-muted">
								{totalSkills > 0
									? `${matchedCount} of ${totalSkills} required skills matched${activeResumeName ? ` against ${activeResumeName}` : ""}`
									: activeResumeName
										? `No extractable keywords scored against ${activeResumeName}`
										: "Add an active resume to score skills"}
							</span>
							{!activeResumeName && onOpenResumeVault ? (
								<Button
									type="button"
									variant="secondary"
									size="xs"
									leftIcon={<FileText className="h-3 w-3" aria-hidden="true" />}
									onClick={onOpenResumeVault}
								>
									Open Resume Vault
								</Button>
							) : null}
						</div>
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
						<div className="space-y-3 text-xs leading-relaxed text-ink-secondary whitespace-pre-line wrap-break-word">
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
			</div>
		</Card>
	);
}

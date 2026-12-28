import { Check, ChevronDown, ChevronRight, Copy, ExternalLink } from "lucide-react";
import {
	type Ref,
	type RefObject,
	useCallback,
	useEffect,
	useImperativeHandle,
	useRef,
	useState,
} from "react";
import { getMatchBadgeVariant } from "../../../components/common";
import {
	Badge,
	Button,
	Select,
	SideDrawer,
	Textarea,
	type ToastVariant,
} from "../../../components/ui";
import type { ApplicationHistoryEntry, ApplicationStatus } from "../../../core/schema";
import { isSafeHttpUrl } from "../utils/historyDedup";

export interface HistoryDetailDrawerHandle {
	hasUnsavedNotes: () => boolean;
	expandJd: () => void;
	saveNotes: () => Promise<boolean>;
}

export interface HistoryDetailDrawerProps {
	ref?: Ref<HistoryDetailDrawerHandle>;
	selectedEntry: ApplicationHistoryEntry | null;
	statusOptions: Array<{ value: ApplicationStatus; label: string }>;
	resumeOptions: Array<{ value: string; label: string }>;
	fallbackFocusRef?: RefObject<HTMLElement | null>;
	onClose: () => void;
	onStatusChange: (id: string, status: ApplicationStatus) => Promise<void>;
	onResumeVariantChange: (id: string, resumeVariantId: string) => Promise<void>;
	onSaveNotes: (id: string, notes: string) => Promise<boolean>;
	onDirtyChange?: (isDirty: boolean) => void;
	onToast: (toast: { message: string; variant: ToastVariant }) => void;
}

export function HistoryDetailDrawer({
	ref,
	selectedEntry,
	statusOptions,
	resumeOptions,
	fallbackFocusRef,
	onClose,
	onStatusChange,
	onResumeVariantChange,
	onSaveNotes,
	onDirtyChange,
	onToast,
}: HistoryDetailDrawerProps) {
	const [draftNotes, setDraftNotes] = useState("");
	const [notesSavedInline, setNotesSavedInline] = useState(false);
	const [savingNotes, setSavingNotes] = useState(false);
	const [jdExpanded, setJdExpanded] = useState(true);
	const [jdCopied, setJdCopied] = useState(false);
	const jdCopyTimerRef = useRef<number | null>(null);
	const justSavedNotesRef = useRef<{ id: string; notes: string } | null>(null);
	const savingNotesRef = useRef(false);

	const hasUnsavedNotes = selectedEntry !== null && draftNotes !== selectedEntry.notes;
	const hasUnsavedNotesRef = useRef(hasUnsavedNotes);
	hasUnsavedNotesRef.current = hasUnsavedNotes;

	useEffect(() => {
		onDirtyChange?.(hasUnsavedNotes);
	}, [hasUnsavedNotes, onDirtyChange]);

	useEffect(() => {
		return () => {
			onDirtyChange?.(false);
		};
	}, [onDirtyChange]);

	useEffect(() => {
		if (!hasUnsavedNotes) return;
		const handleBeforeUnload = (event: BeforeUnloadEvent) => {
			event.preventDefault();
		};
		window.addEventListener("beforeunload", handleBeforeUnload);
		return () => window.removeEventListener("beforeunload", handleBeforeUnload);
	}, [hasUnsavedNotes]);

	const handleSaveNotes = useCallback(async (): Promise<boolean> => {
		if (savingNotesRef.current) return false;
		if (!selectedEntry || draftNotes === selectedEntry.notes) return true;
		const entryId = selectedEntry.id;
		const notesToSave = draftNotes;
		savingNotesRef.current = true;
		setSavingNotes(true);
		justSavedNotesRef.current = { id: entryId, notes: notesToSave };
		try {
			const saved = await onSaveNotes(entryId, notesToSave);
			if (saved) {
				setNotesSavedInline(true);
				hasUnsavedNotesRef.current = false;
				return true;
			}
			justSavedNotesRef.current = null;
			return false;
		} catch {
			justSavedNotesRef.current = null;
			return false;
		} finally {
			savingNotesRef.current = false;
			setSavingNotes(false);
		}
	}, [selectedEntry, draftNotes, onSaveNotes]);

	const saveNotesRef = useRef(handleSaveNotes);
	saveNotesRef.current = handleSaveNotes;

	useImperativeHandle(
		ref,
		() => ({
			hasUnsavedNotes: () => hasUnsavedNotesRef.current,
			expandJd: () => setJdExpanded(true),
			saveNotes: () => saveNotesRef.current(),
		}),
		[],
	);

	const clearJdCopyTimer = useCallback(() => {
		if (jdCopyTimerRef.current !== null) {
			window.clearTimeout(jdCopyTimerRef.current);
			jdCopyTimerRef.current = null;
		}
	}, []);

	useEffect(() => () => clearJdCopyTimer(), [clearJdCopyTimer]);

	useEffect(() => {
		clearJdCopyTimer();
		if (!selectedEntry?.id) {
			justSavedNotesRef.current = null;
			setDraftNotes("");
			setNotesSavedInline(false);
			setJdCopied(false);
			hasUnsavedNotesRef.current = false;
			return;
		}
		const wasJustSaved =
			justSavedNotesRef.current !== null &&
			justSavedNotesRef.current.id === selectedEntry.id &&
			justSavedNotesRef.current.notes === selectedEntry.notes;
		justSavedNotesRef.current = null;
		setDraftNotes(selectedEntry.notes);
		setNotesSavedInline(wasJustSaved);
		setJdCopied(false);
		hasUnsavedNotesRef.current = false;
	}, [selectedEntry?.id, selectedEntry?.notes, clearJdCopyTimer]);

	const handleCopyJd = async () => {
		if (!selectedEntry?.jobDescription) return;
		try {
			await navigator.clipboard.writeText(selectedEntry.jobDescription);
			clearJdCopyTimer();
			setJdCopied(true);
			jdCopyTimerRef.current = window.setTimeout(() => {
				setJdCopied(false);
				jdCopyTimerRef.current = null;
			}, 2000);
			onToast({ message: "Job description copied to clipboard.", variant: "success" });
		} catch {
			clearJdCopyTimer();
			setJdCopied(false);
			onToast({ message: "Could not copy job description.", variant: "danger" });
		}
	};

	return (
		<SideDrawer
			open={selectedEntry !== null}
			title={selectedEntry?.role || "Untitled Role"}
			subtitle={selectedEntry?.company || "Unknown Company"}
			closeLabel="Close detail drawer"
			focusKey={selectedEntry?.id ?? null}
			fallbackFocusRef={fallbackFocusRef}
			onClose={onClose}
		>
			{selectedEntry ? (
				<div className="space-y-4">
					<div className="grid grid-cols-2 gap-3">
						<Select
							label="Status"
							aria-label="Detail status"
							value={selectedEntry.status}
							options={statusOptions}
							onChange={(e) =>
								void onStatusChange(selectedEntry.id, e.target.value as ApplicationStatus)
							}
						/>
						<div className="flex flex-col gap-1">
							<span className="text-xs font-medium text-ink-secondary">Resume Match</span>
							<div className="flex h-9 items-center">
								{selectedEntry.matchScore !== null && selectedEntry.matchScore !== undefined ? (
									<Badge variant={getMatchBadgeVariant(selectedEntry.matchScore)}>
										{selectedEntry.matchScore}% Match
									</Badge>
								) : (
									<Badge variant="neutral">No score</Badge>
								)}
							</div>
						</div>
					</div>

					<Select
						label="Linked Resume"
						aria-label="Linked resume"
						value={selectedEntry.resumeVariantId ?? ""}
						options={resumeOptions}
						onChange={(e) => void onResumeVariantChange(selectedEntry.id, e.target.value)}
					/>

					{selectedEntry.canonicalUrl ? (
						<div className="flex items-center justify-between gap-2 rounded-[var(--radius-md)] border border-border bg-subtle/40 px-3 py-2 text-xs">
							<span className="truncate text-ink-secondary">{selectedEntry.canonicalUrl}</span>
							{isSafeHttpUrl(selectedEntry.canonicalUrl) ? (
								<a
									href={selectedEntry.canonicalUrl}
									target="_blank"
									rel="noreferrer"
									className="inline-flex shrink-0 items-center gap-1 rounded-[var(--radius-sm)] font-medium text-brand hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
								>
									<span>Open</span>
									<ExternalLink className="h-3 w-3" />
								</a>
							) : null}
						</div>
					) : null}

					<div className="space-y-2">
						<Textarea
							label="Notes"
							rows={4}
							value={draftNotes}
							placeholder="Add recruiter notes, interview prep, or offer details..."
							onChange={(e) => {
								const nextValue = e.target.value;
								setDraftNotes(nextValue);
								setNotesSavedInline(false);
								hasUnsavedNotesRef.current = nextValue !== selectedEntry.notes;
							}}
						/>
						<div className="flex items-center justify-between">
							<span
								className={`inline-flex items-center gap-1.5 text-xs ${
									hasUnsavedNotes
										? "font-medium text-[var(--color-warning)]"
										: "text-[var(--color-success)]"
								}`}
							>
								{hasUnsavedNotes ? (
									<>
										<span
											aria-hidden="true"
											className="h-1.5 w-1.5 rounded-full bg-[var(--color-warning)]"
										/>
										<span>Unsaved changes</span>
									</>
								) : notesSavedInline ? (
									"Notes saved"
								) : null}
							</span>
							<Button
								variant="primary"
								size="sm"
								disabled={!hasUnsavedNotes || savingNotes}
								aria-busy={savingNotes || undefined}
								onClick={() => void handleSaveNotes()}
							>
								{savingNotes ? "Saving..." : "Save Notes"}
							</Button>
						</div>
					</div>

					<div className="overflow-hidden rounded-[var(--radius-md)] border border-border bg-subtle/30">
						<div className="flex items-center justify-between border-b border-border bg-subtle/60 px-3 py-2">
							<button
								type="button"
								aria-expanded={jdExpanded}
								onClick={() => setJdExpanded((prev) => !prev)}
								className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] text-xs font-medium text-ink hover:text-brand cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
							>
								{jdExpanded ? (
									<ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
								) : (
									<ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
								)}
								<span>Archived Job Description</span>
							</button>
							<Button
								variant="secondary"
								size="sm"
								disabled={!selectedEntry.jobDescription}
								leftIcon={
									jdCopied ? (
										<Check className="h-3 w-3 text-[var(--color-success)]" />
									) : (
										<Copy className="h-3 w-3" />
									)
								}
								onClick={() => void handleCopyJd()}
							>
								{jdCopied ? "Copied" : "Copy JD"}
							</Button>
						</div>
						{jdExpanded ? (
							<div
								// biome-ignore lint/a11y/noNoninteractiveTabindex: WCAG 2.2 SC 2.1.1 (G202) requires scrollable container to be keyboard-focusable
								tabIndex={0}
								// biome-ignore lint/a11y/useSemanticElements: explicit role="region" names the scrollable JD container consistently across assistive technologies
								role="region"
								aria-label="Archived job description"
								className="max-h-48 overflow-y-auto p-3 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--color-focus-ring)]"
							>
								{selectedEntry.jobDescription ? (
									<pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed text-ink-secondary">
										{selectedEntry.jobDescription}
									</pre>
								) : (
									<p className="text-xs text-ink-muted">
										No job description archived for this role.
									</p>
								)}
							</div>
						) : null}
					</div>
				</div>
			) : null}
		</SideDrawer>
	);
}

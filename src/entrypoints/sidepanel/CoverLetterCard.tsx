import {
	Check,
	ChevronDown,
	ChevronUp,
	CircleAlert,
	Copy,
	Download,
	FilePenLine,
	FileText,
	Info,
	LoaderCircle,
	Paperclip,
	RefreshCw,
	Sparkles,
	TriangleAlert,
	X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button, type ButtonVariant, Card, LiveStatus } from "../../components/ui";
import { type CoverLetterTone, isActionableAiError } from "../../core/ai";
import {
	type ResumeFilePayload,
	buildCoverLetterFileName,
	buildCoverLetterPdfPayloadWithReport,
	encodeCoverLetterPdfWithReport,
	findUnsupportedPdfCharacters,
} from "../../core/engine";
import type { DetectedField } from "../../core/schema";
import { triggerBlobDownload } from "../../core/ui";

export function countCoverLetterWords(text: string): number {
	const trimmed = text.trim();
	if (!trimmed) return 0;
	return trimmed.split(/\s+/).length;
}

export interface CoverLetterCardProps {
	company?: string;
	role?: string;
	candidateName?: string;
	staticCoverLetterFileName?: string | null;
	hasActiveResume?: boolean;
	hasJobDescription?: boolean;
	aiConfigured: boolean;
	hasActiveTab: boolean;
	coverLetterFileField?: DetectedField | null;
	coverLetterTextField?: DetectedField | null;
	defaultExpanded?: boolean;
	onGenerate: (
		tone: CoverLetterTone,
	) => Promise<{ ok: boolean; text?: string; error?: string; code?: string }>;
	onAttachPdf: (
		payload: ResumeFilePayload,
		targetField?: DetectedField | null,
		replacedCharCount?: number,
	) => Promise<{
		ok: boolean;
		status?: "attached" | "already_same";
		info?: string;
		error?: string;
	}>;
	onFillTextBox: (
		text: string,
		targetField?: DetectedField | null,
	) => Promise<{ ok: boolean; error?: string }>;
	onOpenAiSettings: () => void;
	onCopySuccess?: () => void;
	onCopyError?: () => void;
	onDownloadSuccess?: (fileName: string, replacedCharCount?: number) => void;
}

export function CoverLetterCard({
	company,
	role,
	candidateName,
	staticCoverLetterFileName,
	hasActiveResume = false,
	hasJobDescription = false,
	aiConfigured,
	hasActiveTab,
	coverLetterFileField = null,
	coverLetterTextField = null,
	defaultExpanded = false,
	onGenerate,
	onAttachPdf,
	onFillTextBox,
	onOpenAiSettings,
	onCopySuccess,
	onCopyError,
	onDownloadSuccess,
}: CoverLetterCardProps) {
	const hasFileField = Boolean(coverLetterFileField);
	const hasTextField = Boolean(coverLetterTextField);
	const hasDetectedCoverField = hasFileField || hasTextField;
	const [expanded, setExpanded] = useState(defaultExpanded || hasDetectedCoverField);
	const [tone, setTone] = useState<CoverLetterTone>("balanced");
	const [draft, setDraft] = useState("");
	const [draftTone, setDraftTone] = useState<CoverLetterTone | null>(null);
	const [previousDraft, setPreviousDraft] = useState<{
		text: string;
		tone: CoverLetterTone | null;
	} | null>(null);
	const [generating, setGenerating] = useState(false);
	const [attaching, setAttaching] = useState(false);
	const [fillingText, setFillingText] = useState(false);
	const [copied, setCopied] = useState(false);
	const [needsAiConfig, setNeedsAiConfig] = useState(false);
	const [errorMessage, setErrorMessage] = useState<string | null>(null);
	const [infoMessage, setInfoMessage] = useState<string | null>(null);
	const [politeStatusMessage, setPoliteStatusMessage] = useState("");
	const [dismissedPdfWarningKey, setDismissedPdfWarningKey] = useState<string | null>(null);
	const copyTimerRef = useRef<number | null>(null);
	const politeStatusRef = useRef("");
	const politeStatusTimerRef = useRef<number | null>(null);

	useEffect(() => {
		if (hasDetectedCoverField) {
			setExpanded(true);
		}
	}, [hasDetectedCoverField]);

	useEffect(() => {
		if (aiConfigured) {
			setNeedsAiConfig(false);
		}
	}, [aiConfigured]);

	useEffect(() => {
		return () => {
			if (copyTimerRef.current !== null) {
				window.clearTimeout(copyTimerRef.current);
			}
			if (politeStatusTimerRef.current !== null) {
				window.clearTimeout(politeStatusTimerRef.current);
			}
		};
	}, []);

	const clearPoliteStatus = () => {
		if (politeStatusTimerRef.current !== null) {
			window.clearTimeout(politeStatusTimerRef.current);
			politeStatusTimerRef.current = null;
		}
		politeStatusRef.current = "";
		setPoliteStatusMessage("");
	};

	const announcePoliteStatus = (message: string) => {
		if (politeStatusTimerRef.current !== null) {
			window.clearTimeout(politeStatusTimerRef.current);
			politeStatusTimerRef.current = null;
		}
		if (politeStatusRef.current === message) {
			politeStatusRef.current = "";
			setPoliteStatusMessage("");
			politeStatusTimerRef.current = window.setTimeout(() => {
				politeStatusRef.current = message;
				setPoliteStatusMessage(message);
				politeStatusTimerRef.current = null;
			}, 0);
			return;
		}
		politeStatusRef.current = message;
		setPoliteStatusMessage(message);
	};

	const wordCount = useMemo(() => countCoverLetterWords(draft), [draft]);
	const hasDraft = draft.trim().length > 0;
	const showConfigureAi = !aiConfigured || needsAiConfig;
	const unsupportedPdfChars = useMemo(
		() => (hasDraft ? findUnsupportedPdfCharacters(draft) : []),
		[draft, hasDraft],
	);
	const unsupportedPdfKey = unsupportedPdfChars.join("");
	const showPdfCharWarning =
		(hasFileField || !hasTextField) &&
		unsupportedPdfChars.length > 0 &&
		dismissedPdfWarningKey !== unsupportedPdfKey;

	useEffect(() => {
		if (unsupportedPdfChars.length === 0 && dismissedPdfWarningKey !== null) {
			setDismissedPdfWarningKey(null);
		}
	}, [unsupportedPdfChars.length, dismissedPdfWarningKey]);

	const handleGenerateClick = async () => {
		if (!aiConfigured) {
			setExpanded(true);
			setNeedsAiConfig(true);
			return;
		}
		setExpanded(true);
		setGenerating(true);
		setErrorMessage(null);
		setInfoMessage(null);
		setNeedsAiConfig(false);
		const priorDraft = draft;
		const priorTone = draftTone;
		try {
			const res = await onGenerate(tone);
			if (res.ok && res.text) {
				if (priorDraft.trim().length > 0) {
					setPreviousDraft({ text: priorDraft, tone: priorTone });
					announcePoliteStatus("Draft replaced. Use Undo to restore the previous draft.");
				} else {
					setPreviousDraft(null);
				}
				setDraft(res.text);
				setDraftTone(tone);
			} else {
				const err = res.error ?? "Could not generate cover letter.";
				if (isActionableAiError(err, res.code)) {
					setNeedsAiConfig(true);
				}
				setErrorMessage(err);
			}
		} catch (err) {
			const msg = err instanceof Error ? err.message : "Could not generate cover letter.";
			if (isActionableAiError(msg)) {
				setNeedsAiConfig(true);
			}
			setErrorMessage(msg);
		} finally {
			setGenerating(false);
		}
	};

	const handleAttachPdfClick = async () => {
		if (!hasDraft) return;
		setAttaching(true);
		setErrorMessage(null);
		setInfoMessage(null);
		try {
			const { payload, replacedCharCount } = buildCoverLetterPdfPayloadWithReport(draft, {
				candidateName,
				company,
			});
			const res = await onAttachPdf(payload, coverLetterFileField, replacedCharCount);
			if (!res.ok) {
				setErrorMessage(res.error ?? "Could not attach PDF.");
			} else if (res.info) {
				setInfoMessage(res.info);
			}
		} catch (err) {
			setErrorMessage(err instanceof Error ? err.message : "Could not attach PDF.");
		} finally {
			setAttaching(false);
		}
	};

	const handleFillTextBoxClick = async () => {
		if (!hasDraft) return;
		setFillingText(true);
		setErrorMessage(null);
		setInfoMessage(null);
		try {
			const res = await onFillTextBox(draft, coverLetterTextField);
			if (!res.ok) {
				setErrorMessage(res.error ?? "Could not fill text box.");
			}
		} catch (err) {
			setErrorMessage(err instanceof Error ? err.message : "Could not fill text box.");
		} finally {
			setFillingText(false);
		}
	};

	const handleCopyClick = async () => {
		if (!hasDraft) return;
		try {
			await navigator.clipboard.writeText(draft);
			setCopied(true);
			onCopySuccess?.();
			if (copyTimerRef.current !== null) {
				window.clearTimeout(copyTimerRef.current);
			}
			copyTimerRef.current = window.setTimeout(() => {
				setCopied(false);
				copyTimerRef.current = null;
			}, 1500);
		} catch {
			onCopyError?.();
		}
	};

	const handleDownloadPdfClick = () => {
		if (!hasDraft) return;
		setErrorMessage(null);
		setInfoMessage(null);
		try {
			const fileName = buildCoverLetterFileName(candidateName, company);
			const { bytes: pdfBytes, replacedCharCount } = encodeCoverLetterPdfWithReport(draft);
			const buffer = pdfBytes.buffer.slice(
				pdfBytes.byteOffset,
				pdfBytes.byteOffset + pdfBytes.byteLength,
			) as ArrayBuffer;
			const blob = new Blob([buffer], { type: "application/pdf" });
			triggerBlobDownload(blob, fileName);
			onDownloadSuccess?.(fileName, replacedCharCount);
		} catch (err) {
			setErrorMessage(err instanceof Error ? err.message : "Could not download PDF.");
		}
	};

	const targetContextLabel = [role, company].filter(Boolean).join(" at ");
	const contextSources =
		hasActiveResume && hasJobDescription
			? "your active resume and job description"
			: hasActiveResume
				? "your active resume"
				: hasJobDescription
					? "the job description"
					: "your profile";
	const preGenerationCopy = targetContextLabel
		? `Draft a tailored 3-paragraph cover letter for ${targetContextLabel} using ${contextSources}.`
		: `Draft a tailored 3-paragraph cover letter using ${contextSources}.`;
	const hasPendingToneChange = hasDraft && draftTone !== null && tone !== draftTone;

	const handleToneSelect = (option: CoverLetterTone) => {
		setTone(option);
		if (hasDraft && draftTone !== null && option !== draftTone) {
			const toneLabel = option === "balanced" ? "Balanced" : "Concise";
			announcePoliteStatus(`Tone switched to ${toneLabel} — click Regenerate to apply.`);
		} else if (hasPendingToneChange && option === draftTone) {
			clearPoliteStatus();
		}
	};

	const handleUndoReplace = () => {
		if (!previousDraft) return;
		setDraft(previousDraft.text);
		setDraftTone(previousDraft.tone);
		setPreviousDraft(null);
		setInfoMessage(null);
		announcePoliteStatus("Previous draft restored.");
	};

	const renderAttachPdfButton = (options: {
		variant?: ButtonVariant;
		fullWidth?: boolean;
		className?: string;
	}) => (
		<Button
			variant={options.variant ?? "primary"}
			size="sm"
			fullWidth={options.fullWidth}
			disabled={!hasDraft || !hasActiveTab || attaching}
			leftIcon={
				attaching ? (
					<LoaderCircle className="h-3.5 w-3.5 animate-spin" />
				) : (
					<Paperclip className="h-3.5 w-3.5" />
				)
			}
			onClick={() => void handleAttachPdfClick()}
			className={options.className}
		>
			{attaching ? "Attaching..." : "Attach as PDF"}
		</Button>
	);

	const renderFillTextBoxButton = (options: {
		variant: ButtonVariant;
		fullWidth?: boolean;
		className?: string;
	}) => (
		<Button
			variant={options.variant}
			size="sm"
			fullWidth={options.fullWidth}
			disabled={!hasDraft || !hasActiveTab || fillingText}
			leftIcon={
				fillingText ? (
					<LoaderCircle className="h-3.5 w-3.5 animate-spin" />
				) : (
					<FilePenLine className="h-3.5 w-3.5" />
				)
			}
			onClick={() => void handleFillTextBoxClick()}
			className={options.className}
		>
			{fillingText ? "Filling..." : "Fill Text Box"}
		</Button>
	);

	const renderCopyDownloadButtons = (mode: "primary" | "compact") => {
		const isPrimary = mode === "primary";
		const size = isPrimary ? "sm" : "xs";
		const iconClass = isPrimary ? "h-3.5 w-3.5" : "h-3 w-3";
		const gridClassName = isPrimary ? "min-w-0 leading-tight" : undefined;

		return (
			<>
				<Button
					variant={isPrimary ? "primary" : "secondary"}
					size={size}
					disabled={!hasDraft}
					leftIcon={
						copied ? (
							<Check
								className={isPrimary ? iconClass : `${iconClass} text-[var(--color-success)]`}
							/>
						) : (
							<Copy className={iconClass} />
						)
					}
					onClick={() => void handleCopyClick()}
					className={gridClassName}
				>
					{copied ? "Copied" : "Copy"}
				</Button>
				<Button
					variant="secondary"
					size={size}
					disabled={!hasDraft}
					leftIcon={<Download className={iconClass} />}
					onClick={handleDownloadPdfClick}
					className={gridClassName}
				>
					Download PDF
				</Button>
			</>
		);
	};

	return (
		<Card padding="sm">
			<div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-2">
				<button
					type="button"
					aria-expanded={expanded}
					onClick={() => setExpanded((prev) => !prev)}
					className="flex min-w-fit max-w-full flex-1 items-center gap-1.5 rounded text-left text-xs font-semibold text-ink hover:text-brand cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
				>
					<Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--color-ai)]" aria-hidden="true" />
					<span className="whitespace-nowrap">AI Cover Letter</span>
					{expanded ? (
						<ChevronUp className="ml-auto h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
					) : (
						<ChevronDown
							className="ml-auto h-3.5 w-3.5 shrink-0 text-ink-muted"
							aria-hidden="true"
						/>
					)}
				</button>

				{!expanded ? (
					showConfigureAi ? (
						<Button
							variant="secondary"
							size="xs"
							onClick={onOpenAiSettings}
							className="ml-auto shrink-0 border-[var(--color-ai-border)]! bg-[var(--color-ai-soft)]! text-[var(--color-ai)]! hover:bg-[var(--color-ai)]! hover:text-[var(--color-ai-text)]!"
						>
							Configure AI
						</Button>
					) : (
						<Button
							variant="ai"
							size="xs"
							disabled={generating}
							leftIcon={
								generating ? (
									<LoaderCircle className="h-3 w-3 animate-spin" />
								) : (
									<Sparkles className="h-3 w-3" />
								)
							}
							onClick={() => void handleGenerateClick()}
							className="ml-auto shrink-0"
						>
							{generating ? "Generating..." : "Generate Cover Letter"}
						</Button>
					)
				) : null}
			</div>

			{expanded ? (
				<div className="mt-2.5 space-y-2.5">
					{/* Tone selector + word count */}
					<div className="flex flex-wrap items-center justify-between gap-2">
						<fieldset
							aria-label="Tone selector"
							className="inline-flex rounded-[var(--radius-sm)] border border-border bg-subtle p-0.5 m-0"
						>
							{(["balanced", "concise"] as const).map((option) => {
								const active = tone === option;
								return (
									<button
										key={option}
										type="button"
										aria-pressed={active}
										onClick={() => handleToneSelect(option)}
										className={`rounded px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--color-focus-ring)] ${
											active
												? "bg-surface text-ink border border-border-strong/70 shadow-[var(--shadow-sm)]"
												: "border border-transparent text-ink-muted hover:text-ink"
										}`}
									>
										{option === "balanced" ? "Balanced" : "Concise"}
									</button>
								);
							})}
						</fieldset>
						<span
							className="text-[11px] font-medium text-ink-muted"
							data-testid="cover-letter-words"
						>
							{wordCount} {wordCount === 1 ? "word" : "words"}
						</span>
					</div>

					{/* Tone change hint when an active draft already exists */}
					{hasPendingToneChange ? (
						<p className="text-[11px] text-[var(--color-ai)]">
							Tone switched to {tone === "balanced" ? "Balanced" : "Concise"} — click Regenerate to
							apply.
						</p>
					) : null}

					{/* Static vault cover letter notice */}
					{staticCoverLetterFileName ? (
						<div className="flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-dashed border-border bg-subtle/40 px-2 py-1 text-[11px] text-ink-muted">
							<FileText className="h-3 w-3 shrink-0 text-brand" aria-hidden="true" />
							<span className="truncate">
								Saved cover letter:{" "}
								<span className="font-mono text-ink-secondary">{staticCoverLetterFileName}</span>
							</span>
						</div>
					) : null}

					{/* Inline Configure AI notice (only when unconfigured with no runtime error) */}
					{!aiConfigured && !errorMessage ? (
						<div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--color-ai-border)] bg-[var(--color-ai-soft)] px-2.5 py-2">
							<p className="min-w-0 flex-1 text-[11px] text-[var(--color-ai)]">
								Configure an AI provider key to generate tailored cover letters.
							</p>
							<Button
								variant="secondary"
								size="xs"
								onClick={onOpenAiSettings}
								className="ml-auto shrink-0 border-[var(--color-ai-border)]! text-[var(--color-ai)]!"
							>
								Configure AI
							</Button>
						</div>
					) : null}

					{/* Single dismissible inline error alert (always shows real runtime error + inline Configure AI when actionable) */}
					{errorMessage ? (
						<div
							role="alert"
							className="flex items-start justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--color-danger-border)] bg-[var(--color-danger-soft)] px-2.5 py-2 text-[11px] text-[var(--color-danger)]"
						>
							<div className="flex min-w-0 flex-1 items-start gap-1.5">
								<CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
								<div className="min-w-0 flex-1 space-y-1.5">
									<p className="leading-relaxed">{errorMessage}</p>
									{needsAiConfig || !aiConfigured ? (
										<div>
											<Button
												variant="secondary"
												size="xs"
												onClick={onOpenAiSettings}
												className="h-6! px-2! text-[11px]!"
											>
												Configure AI
											</Button>
										</div>
									) : null}
								</div>
							</div>
							<button
								type="button"
								aria-label="Dismiss error"
								onClick={() => {
									setErrorMessage(null);
									setNeedsAiConfig(false);
								}}
								className="shrink-0 rounded p-0.5 text-[var(--color-danger)] hover:bg-[var(--color-danger)]/10 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--color-focus-ring)]"
							>
								<X className="h-3.5 w-3.5" aria-hidden="true" />
							</button>
						</div>
					) : null}

					{/* Dismissible neutral informational notice (e.g., cover letter PDF already attached) */}
					{infoMessage ? (
						/* biome-ignore lint/a11y/useSemanticElements: explicit role="status" informational notice for assistive technologies */
						<div
							role="status"
							aria-live="polite"
							data-testid="cover-letter-info-notice"
							className="flex items-start justify-between gap-2 rounded-[var(--radius-sm)] border border-border bg-subtle/60 px-2.5 py-2 text-[11px] text-ink"
						>
							<div className="flex min-w-0 flex-1 items-start gap-1.5">
								<Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
								<p className="min-w-0 flex-1 leading-relaxed">{infoMessage}</p>
							</div>
							<button
								type="button"
								aria-label="Dismiss notice"
								onClick={() => setInfoMessage(null)}
								className="shrink-0 rounded p-0.5 text-ink-muted hover:bg-subtle hover:text-ink cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--color-focus-ring)]"
							>
								<X className="h-3.5 w-3.5" aria-hidden="true" />
							</button>
						</div>
					) : null}

					{/* Pre-generation CTA or Editable Draft */}
					{!hasDraft ? (
						<div className="space-y-2 rounded-[var(--radius-sm)] border border-border bg-subtle/30 p-2.5">
							<p className="text-xs leading-relaxed text-ink-secondary">{preGenerationCopy}</p>
							<Button
								variant="ai"
								size="sm"
								fullWidth
								disabled={generating || !aiConfigured}
								leftIcon={
									generating ? (
										<LoaderCircle className="h-3.5 w-3.5 animate-spin" />
									) : (
										<Sparkles className="h-3.5 w-3.5" />
									)
								}
								onClick={() => void handleGenerateClick()}
							>
								{generating ? "Generating..." : "Generate Cover Letter"}
							</Button>
						</div>
					) : (
						<>
							{/* Inline Undo banner after Regenerate replaces an existing draft */}
							{previousDraft ? (
								<div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--color-ai-border)] bg-[var(--color-ai-soft)] px-2.5 py-1.5">
									<div className="flex min-w-0 items-center gap-1.5">
										<Info
											className="h-3.5 w-3.5 shrink-0 text-[var(--color-ai)]"
											aria-hidden="true"
										/>
										<span className="truncate text-[11px] font-medium text-[var(--color-ai)]">
											Draft replaced.
										</span>
									</div>
									<div className="ml-auto flex shrink-0 items-center gap-1">
										<Button
											variant="secondary"
											size="xs"
											onClick={handleUndoReplace}
											className="border-[var(--color-ai-border)]! text-[var(--color-ai)]!"
										>
											Undo
										</Button>
										<button
											type="button"
											aria-label="Dismiss undo notice"
											onClick={() => {
												setPreviousDraft(null);
												clearPoliteStatus();
											}}
											className="rounded p-0.5 text-[var(--color-ai)] hover:bg-[var(--color-ai)]/10 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--color-focus-ring)]"
										>
											<X className="h-3.5 w-3.5" aria-hidden="true" />
										</button>
									</div>
								</div>
							) : null}

							<textarea
								aria-label="Cover letter editor"
								rows={9}
								value={draft}
								onChange={(e) => {
									setDraft(e.target.value);
									if (previousDraft !== null) {
										setPreviousDraft(null);
										clearPoliteStatus();
									}
									if (infoMessage !== null) {
										setInfoMessage(null);
									}
								}}
								className="w-full resize-y rounded-[var(--radius-sm)] border border-border-strong bg-surface p-2.5 text-xs leading-relaxed text-ink focus:border-brand focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[var(--color-focus-ring)]"
							/>

							{/* Dismissible pre-flight warning when draft contains non-WinAnsi characters */}
							{showPdfCharWarning ? (
								<output
									data-testid="cover-letter-pdf-warning"
									className="flex items-start justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--color-warning-border)] bg-[var(--color-warning-soft)] px-2.5 py-2 text-[11px] text-[var(--color-warning)]"
								>
									<div className="flex min-w-0 flex-1 items-start gap-1.5">
										<TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
										<span className="min-w-0 leading-relaxed">
											PDF export cannot render{" "}
											<span className="font-mono font-semibold">
												{unsupportedPdfChars.slice(0, 8).join(" ")}
												{unsupportedPdfChars.length > 8
													? ` (+${unsupportedPdfChars.length - 8} more)`
													: ""}
											</span>{" "}
											and will replace them with &quot;?&quot;. Edit the draft or use Fill Text Box
											or Copy instead.
										</span>
									</div>
									<button
										type="button"
										aria-label="Dismiss PDF character warning"
										onClick={() => setDismissedPdfWarningKey(unsupportedPdfKey)}
										className="shrink-0 rounded p-0.5 text-[var(--color-warning)] hover:bg-[var(--color-warning)]/10 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--color-focus-ring)]"
									>
										<X className="h-3.5 w-3.5" aria-hidden="true" />
									</button>
								</output>
							) : null}

							{/* Context-aware primary delivery actions */}
							{hasFileField && hasTextField ? (
								<div className="grid grid-cols-2 gap-2">
									{renderAttachPdfButton({
										variant: "primary",
										className: "min-w-0 leading-tight",
									})}
									{renderFillTextBoxButton({
										variant: "secondary",
										className: "min-w-0 leading-tight",
									})}
								</div>
							) : hasFileField ? (
								renderAttachPdfButton({ variant: "primary", fullWidth: true })
							) : hasTextField ? (
								renderFillTextBoxButton({ variant: "primary", fullWidth: true })
							) : (
								<div className="space-y-1.5">
									<p className="text-[11px] text-ink-muted">
										No cover letter field detected on this page.
									</p>
									<div className="grid grid-cols-2 gap-2">
										{renderCopyDownloadButtons("primary")}
									</div>
								</div>
							)}

							{/* Compact secondary actions */}
							<div
								className={`flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2 ${
									hasDetectedCoverField ? "justify-between" : "justify-end"
								}`}
							>
								{hasDetectedCoverField ? (
									<div className="flex flex-wrap items-center gap-1.5">
										{renderCopyDownloadButtons("compact")}
									</div>
								) : null}
								<Button
									variant="secondary"
									size="xs"
									disabled={generating || !aiConfigured}
									leftIcon={
										generating ? (
											<LoaderCircle className="h-3 w-3 animate-spin" />
										) : (
											<RefreshCw className="h-3 w-3" />
										)
									}
									onClick={() => void handleGenerateClick()}
									className="ml-auto border-[var(--color-ai-border)]! bg-[var(--color-ai-soft)]! text-[var(--color-ai)]! hover:bg-[var(--color-ai)]! hover:text-[var(--color-ai-text)]!"
								>
									{generating ? "Generating..." : "Regenerate"}
								</Button>
							</div>
						</>
					)}
				</div>
			) : null}
			<LiveStatus message={politeStatusMessage} politeness="polite" />
		</Card>
	);
}

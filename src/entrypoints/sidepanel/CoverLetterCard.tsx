import {
	Check,
	ChevronDown,
	ChevronUp,
	Copy,
	Download,
	FilePenLine,
	FileText,
	LoaderCircle,
	Paperclip,
	Sparkles,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Card } from "../../components/ui";
import type { CoverLetterTone } from "../../core/ai";
import {
	type ResumeFilePayload,
	buildCoverLetterFileName,
	buildCoverLetterPdfPayload,
	encodeCoverLetterPdfBytes,
} from "../../core/engine";
import type { DetectedField } from "../../core/schema";

const AI_CONFIG_ERROR_RE =
	/api[\s_-]?key|not configured|configure|provider|unauthorized|401|missing key/i;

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
	) => Promise<{ ok: boolean; error?: string }>;
	onFillTextBox: (
		text: string,
		targetField?: DetectedField | null,
	) => Promise<{ ok: boolean; error?: string }>;
	onOpenAiSettings: () => void;
	onCopySuccess?: () => void;
	onCopyError?: () => void;
	onDownloadSuccess?: (fileName: string) => void;
}

export function CoverLetterCard({
	company,
	role,
	candidateName,
	staticCoverLetterFileName,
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
	const hasDetectedCoverField = Boolean(coverLetterFileField || coverLetterTextField);
	const [expanded, setExpanded] = useState(defaultExpanded || hasDetectedCoverField);
	const [tone, setTone] = useState<CoverLetterTone>("balanced");
	const [draft, setDraft] = useState("");
	const [generating, setGenerating] = useState(false);
	const [attaching, setAttaching] = useState(false);
	const [fillingText, setFillingText] = useState(false);
	const [copied, setCopied] = useState(false);
	const [needsAiConfig, setNeedsAiConfig] = useState(false);
	const [errorMessage, setErrorMessage] = useState<string | null>(null);
	const copyTimerRef = useRef<number | null>(null);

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
		};
	}, []);

	const wordCount = useMemo(() => countCoverLetterWords(draft), [draft]);
	const hasDraft = draft.trim().length > 0;
	const showConfigureAi = !aiConfigured || needsAiConfig;

	const handleGenerateClick = async () => {
		if (!aiConfigured) {
			setExpanded(true);
			setNeedsAiConfig(true);
			return;
		}
		setExpanded(true);
		setGenerating(true);
		setErrorMessage(null);
		setNeedsAiConfig(false);
		try {
			const res = await onGenerate(tone);
			if (res.ok && res.text) {
				setDraft(res.text);
			} else {
				const err = res.error ?? "Could not generate cover letter.";
				if (
					res.code === "PROVIDER_NOT_CONFIGURED" ||
					res.code === "MISSING_API_KEY" ||
					AI_CONFIG_ERROR_RE.test(err)
				) {
					setNeedsAiConfig(true);
				}
				setErrorMessage(err);
			}
		} catch (err) {
			const msg = err instanceof Error ? err.message : "Could not generate cover letter.";
			if (AI_CONFIG_ERROR_RE.test(msg)) {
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
		try {
			const payload = buildCoverLetterPdfPayload(draft, {
				candidateName,
				company,
			});
			const res = await onAttachPdf(payload, coverLetterFileField);
			if (!res.ok && res.error) {
				setErrorMessage(res.error);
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
		try {
			const res = await onFillTextBox(draft, coverLetterTextField);
			if (!res.ok && res.error) {
				setErrorMessage(res.error);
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
		const fileName = buildCoverLetterFileName(candidateName, company);
		const pdfBytes = encodeCoverLetterPdfBytes(draft);
		const buffer = pdfBytes.buffer.slice(
			pdfBytes.byteOffset,
			pdfBytes.byteOffset + pdfBytes.byteLength,
		) as ArrayBuffer;
		const blob = new Blob([buffer], { type: "application/pdf" });
		const url = URL.createObjectURL(blob);
		const anchor = document.createElement("a");
		anchor.href = url;
		anchor.download = fileName;
		document.body.appendChild(anchor);
		anchor.click();
		anchor.remove();
		window.setTimeout(() => URL.revokeObjectURL(url), 1000);
		onDownloadSuccess?.(fileName);
	};

	const targetContextLabel = [role, company].filter(Boolean).join(" at ");

	return (
		<Card padding="sm">
			<div className="flex items-center justify-between gap-2">
				<button
					type="button"
					aria-expanded={expanded}
					onClick={() => setExpanded((prev) => !prev)}
					className="flex min-w-0 flex-1 items-center gap-1.5 rounded text-left text-xs font-semibold text-ink hover:text-brand cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
				>
					<Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--color-ai)]" aria-hidden="true" />
					<span className="truncate">AI Cover Letter</span>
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
							className="shrink-0 !text-[var(--color-danger)] !border-[var(--color-danger-border)]"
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
							className="shrink-0"
						>
							{generating ? "Generating..." : "Generate Cover Letter"}
						</Button>
					)
				) : null}
			</div>

			{expanded ? (
				<div className="mt-2.5 space-y-2.5">
					{/* Tone selector + word count */}
					<div className="flex items-center justify-between gap-2">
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
										onClick={() => setTone(option)}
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

					{/* Static vault cover letter preservation notice */}
					{staticCoverLetterFileName ? (
						<div className="flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-dashed border-border bg-subtle/40 px-2 py-1 text-[11px] text-ink-muted">
							<FileText className="h-3 w-3 shrink-0 text-brand" aria-hidden="true" />
							<span className="truncate">
								Vault file preserved:{" "}
								<span className="font-mono text-ink-secondary">{staticCoverLetterFileName}</span>
							</span>
						</div>
					) : null}

					{/* Inline Configure AI notice */}
					{showConfigureAi ? (
						<div className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--color-danger-border)] bg-[var(--color-danger-soft)] px-2.5 py-2">
							<p className="text-[11px] text-[var(--color-danger)]">
								Configure an AI provider key to generate tailored cover letters.
							</p>
							<Button
								variant="secondary"
								size="xs"
								onClick={onOpenAiSettings}
								className="shrink-0 !text-[var(--color-danger)] !border-[var(--color-danger-border)]"
							>
								Configure AI
							</Button>
						</div>
					) : null}

					{errorMessage && !showConfigureAi ? (
						<p role="alert" className="text-[11px] text-[var(--color-danger)]">
							{errorMessage}
						</p>
					) : null}

					{/* Pre-generation CTA or Editable Draft */}
					{!hasDraft ? (
						<div className="space-y-2 rounded-[var(--radius-sm)] border border-border bg-subtle/30 p-2.5">
							<p className="text-xs leading-relaxed text-ink-secondary">
								{targetContextLabel
									? `Draft a tailored 3-paragraph cover letter for ${targetContextLabel} from your active resume.`
									: "Draft a tailored 3-paragraph cover letter grounded in your active resume and job description."}
							</p>
							<Button
								variant="ai"
								size="sm"
								fullWidth
								disabled={generating || showConfigureAi}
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
							<textarea
								aria-label="Cover letter editor"
								rows={9}
								value={draft}
								onChange={(e) => setDraft(e.target.value)}
								className="w-full resize-y rounded-[var(--radius-sm)] border border-border-strong bg-surface p-2.5 text-xs leading-relaxed text-ink focus:border-brand focus:outline-none focus:ring-2 focus:ring-[var(--color-focus-ring)]/20"
							/>

							{/* Primary 2-column actions: Attach as PDF & Fill Text Box */}
							<div className="grid grid-cols-2 gap-2">
								<Button
									variant="primary"
									size="sm"
									disabled={!hasDraft || !hasActiveTab || attaching}
									leftIcon={
										attaching ? (
											<LoaderCircle className="h-3.5 w-3.5 animate-spin" />
										) : (
											<Paperclip className="h-3.5 w-3.5" />
										)
									}
									onClick={() => void handleAttachPdfClick()}
								>
									{attaching ? "Attaching..." : "Attach as PDF"}
								</Button>
								<Button
									variant="secondary"
									size="sm"
									disabled={!hasDraft || !hasActiveTab || fillingText}
									leftIcon={
										fillingText ? (
											<LoaderCircle className="h-3.5 w-3.5 animate-spin" />
										) : (
											<FilePenLine className="h-3.5 w-3.5" />
										)
									}
									onClick={() => void handleFillTextBoxClick()}
								>
									{fillingText ? "Filling..." : "Fill Text Box"}
								</Button>
							</div>

							{/* Compact secondary actions: Copy, Download PDF, Regenerate */}
							<div className="flex items-center justify-between gap-1.5 border-t border-border/60 pt-2">
								<div className="flex items-center gap-1.5">
									<Button
										variant="secondary"
										size="xs"
										disabled={!hasDraft}
										leftIcon={
											copied ? (
												<Check className="h-3 w-3 text-[var(--color-success)]" />
											) : (
												<Copy className="h-3 w-3" />
											)
										}
										onClick={() => void handleCopyClick()}
									>
										{copied ? "Copied" : "Copy"}
									</Button>
									<Button
										variant="secondary"
										size="xs"
										disabled={!hasDraft}
										leftIcon={<Download className="h-3 w-3" />}
										onClick={handleDownloadPdfClick}
									>
										Download PDF
									</Button>
								</div>
								<Button
									variant="secondary"
									size="xs"
									disabled={generating || showConfigureAi}
									leftIcon={
										generating ? (
											<LoaderCircle className="h-3 w-3 animate-spin" />
										) : (
											<Sparkles className="h-3 w-3" />
										)
									}
									onClick={() => void handleGenerateClick()}
									className="!border-[var(--color-ai-border)] !bg-[var(--color-ai-soft)] !text-[var(--color-ai)] hover:!bg-[var(--color-ai)] hover:!text-[var(--color-ai-text)]"
								>
									{generating ? "Generating..." : "Regenerate"}
								</Button>
							</div>
						</>
					)}
				</div>
			) : null}
		</Card>
	);
}

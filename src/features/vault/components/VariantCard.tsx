import {
	Check,
	CircleCheck,
	Download,
	Eye,
	FilePlus2,
	FileText,
	LoaderCircle,
	Paperclip,
	Pencil,
	RefreshCw,
	Trash2,
	Upload,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Badge, Button, Card } from "../../../components/ui";
import type { ResumeVariant } from "../../../core/schema";

export interface VariantCardProps {
	variant: ResumeVariant;
	isActive: boolean;
	isReplacing?: boolean;
	onSetActive: (id: string) => void;
	onDelete: (variant: ResumeVariant) => void;
	onPreview?: (variant: ResumeVariant) => void;
	onDownload?: (variant: ResumeVariant) => void;
	onRename?: (variantId: string, nextName: string) => void;
	onReplaceFile?: (variant: ResumeVariant, file: File) => void;
	onAttachCoverLetter?: (variantId: string, file: File) => void;
	onRemoveCoverLetter?: (variantId: string) => void;
	onPreviewCoverLetter?: (variant: ResumeVariant) => void;
	onDownloadCoverLetter?: (variant: ResumeVariant) => void;
}

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function getAttachmentBadgeLabel(variant: ResumeVariant): string {
	const mime = variant.mimeType.toLowerCase();
	const lowerName = variant.fileName.toLowerCase();
	if (mime === "application/pdf" || lowerName.endsWith(".pdf")) {
		return "PDF Attached";
	}
	if (
		mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
		lowerName.endsWith(".docx")
	) {
		return "DOCX Attached";
	}
	if (mime === "text/markdown" || lowerName.endsWith(".md") || lowerName.endsWith(".markdown")) {
		return "Markdown Attached";
	}
	return "File Attached";
}

export function VariantCard({
	variant,
	isActive,
	isReplacing = false,
	onSetActive,
	onDelete,
	onPreview,
	onDownload,
	onRename,
	onReplaceFile,
	onAttachCoverLetter,
	onRemoveCoverLetter,
	onPreviewCoverLetter,
	onDownloadCoverLetter,
}: VariantCardProps) {
	const renameErrorId = useId();
	const coverInputRef = useRef<HTMLInputElement>(null);
	const replaceInputRef = useRef<HTMLInputElement>(null);
	const renameInputRef = useRef<HTMLInputElement>(null);
	const renameButtonRef = useRef<HTMLButtonElement>(null);
	const wasEditingRef = useRef(false);
	const [isEditing, setIsEditing] = useState(false);
	const [draftName, setDraftName] = useState(variant.name);
	const [renameError, setRenameError] = useState<string | null>(null);

	useEffect(() => {
		if (isEditing) {
			wasEditingRef.current = true;
			renameInputRef.current?.focus();
			renameInputRef.current?.select();
		} else if (wasEditingRef.current) {
			wasEditingRef.current = false;
			renameButtonRef.current?.focus();
		}
	}, [isEditing]);

	const startRename = () => {
		setDraftName(variant.name);
		setRenameError(null);
		setIsEditing(true);
	};

	const cancelRename = () => {
		setDraftName(variant.name);
		setRenameError(null);
		setIsEditing(false);
	};

	const commitRename = () => {
		const trimmed = draftName.trim();
		if (!trimmed) {
			setRenameError("Resume name cannot be empty.");
			renameInputRef.current?.focus();
			return;
		}
		setRenameError(null);
		setIsEditing(false);
		if (trimmed !== variant.name) {
			onRename?.(variant.id, trimmed);
		}
	};

	const canPreview = Boolean(onPreview && (variant.blobKey || variant.rawText.trim().length > 0));

	return (
		<Card className={isActive ? "border-brand ring-1 ring-brand/30" : ""} padding="md">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="flex items-start gap-3 min-w-0 flex-1">
					<div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-brand-soft text-brand">
						<FileText className="h-4 w-4" />
					</div>
					<div className="min-w-0 flex-1">
						{isEditing ? (
							<div className="space-y-1">
								<div className="flex flex-wrap items-center gap-1.5">
									<input
										ref={renameInputRef}
										type="text"
										aria-label="Rename resume"
										aria-invalid={renameError ? true : undefined}
										aria-describedby={renameError ? renameErrorId : undefined}
										value={draftName}
										onChange={(e) => {
											setDraftName(e.target.value);
											if (renameError) setRenameError(null);
										}}
										onKeyDown={(e) => {
											if (e.key === "Enter") {
												e.preventDefault();
												commitRename();
											} else if (e.key === "Escape") {
												e.preventDefault();
												cancelRename();
											}
										}}
										className={`h-8 min-w-[180px] flex-1 max-w-xs rounded-[var(--radius-md)] border bg-surface px-2.5 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[var(--color-focus-ring)] ${
											renameError ? "border-[var(--color-danger)]" : "border-border-strong"
										}`}
									/>
									<Button
										variant="primary"
										size="sm"
										leftIcon={<Check className="h-3.5 w-3.5" />}
										onClick={commitRename}
									>
										Save
									</Button>
									<Button variant="ghost" size="sm" onClick={cancelRename}>
										Cancel
									</Button>
								</div>
								{renameError ? (
									<p id={renameErrorId} role="alert" className="text-xs text-[var(--color-danger)]">
										{renameError}
									</p>
								) : null}
							</div>
						) : (
							<div className="flex items-center gap-2 flex-wrap">
								{canPreview && onPreview ? (
									<h2 className="text-sm font-semibold text-ink truncate">
										<button
											type="button"
											disabled={isReplacing}
											onClick={() => onPreview(variant)}
											className="text-left hover:text-brand hover:underline cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] rounded"
										>
											{variant.name}
										</button>
									</h2>
								) : (
									<h2 className="text-sm font-semibold text-ink truncate">{variant.name}</h2>
								)}
								{isActive ? (
									<Badge variant="primary" icon={<CircleCheck className="h-3 w-3" />}>
										Active Default
									</Badge>
								) : null}
								{variant.blobKey ? (
									<Badge variant="success">{getAttachmentBadgeLabel(variant)}</Badge>
								) : null}
							</div>
						)}
						<p className="mt-0.5 font-mono text-xs text-ink-muted truncate">
							{variant.fileName || "No file"} · {formatBytes(variant.fileSizeBytes)}
						</p>
						{variant.skills.length > 0 ? (
							<div className="mt-2 flex flex-wrap gap-1">
								{variant.skills.slice(0, 8).map((skill) => (
									<Badge key={skill} variant="neutral">
										{skill}
									</Badge>
								))}
								{variant.skills.length > 8 ? (
									<Badge variant="neutral">+{variant.skills.length - 8} more</Badge>
								) : null}
							</div>
						) : null}
					</div>
				</div>

				<div className="flex flex-wrap items-center gap-1 shrink-0">
					{onReplaceFile ? (
						<input
							ref={replaceInputRef}
							type="file"
							accept=".pdf,.docx,.md,.markdown,application/pdf,text/markdown"
							aria-label={`Replace file input for ${variant.name}`}
							disabled={isReplacing}
							className="hidden"
							onChange={(e) => {
								const file = e.target.files?.[0];
								if (file) onReplaceFile(variant, file);
								e.target.value = "";
							}}
						/>
					) : null}
					{canPreview && onPreview ? (
						<Button
							variant="ghost"
							size="sm"
							disabled={isReplacing}
							aria-label={`Preview ${variant.name}`}
							leftIcon={<Eye className="h-3.5 w-3.5" />}
							onClick={() => onPreview(variant)}
						>
							Preview
						</Button>
					) : null}
					{onDownload && variant.blobKey ? (
						<Button
							variant="ghost"
							size="sm"
							disabled={isReplacing}
							aria-label={`Download ${variant.name}`}
							leftIcon={<Download className="h-3.5 w-3.5" />}
							onClick={() => onDownload(variant)}
						>
							Download
						</Button>
					) : null}
					{onRename && !isEditing ? (
						<Button
							ref={renameButtonRef}
							variant="ghost"
							size="sm"
							disabled={isReplacing}
							aria-label={`Rename ${variant.name}`}
							leftIcon={<Pencil className="h-3.5 w-3.5" />}
							onClick={startRename}
						>
							Rename
						</Button>
					) : null}
					{onReplaceFile ? (
						<Button
							variant="ghost"
							size="sm"
							disabled={isReplacing}
							aria-label={`Replace file for ${variant.name}`}
							leftIcon={
								isReplacing ? (
									<LoaderCircle className="h-3.5 w-3.5 animate-spin" />
								) : (
									<Upload className="h-3.5 w-3.5" />
								)
							}
							onClick={() => replaceInputRef.current?.click()}
						>
							{isReplacing ? "Replacing..." : "Replace File"}
						</Button>
					) : null}
					{!isActive ? (
						<Button
							variant="secondary"
							size="sm"
							disabled={isReplacing}
							aria-label={`Set Active for ${variant.name}`}
							onClick={() => onSetActive(variant.id)}
						>
							Set Active
						</Button>
					) : null}
					<Button
						variant="ghost"
						size="sm"
						disabled={isReplacing}
						aria-label={`Delete ${variant.name}`}
						leftIcon={<Trash2 className="h-3.5 w-3.5" />}
						onClick={() => onDelete(variant)}
					>
						Delete
					</Button>
				</div>
			</div>

			{onAttachCoverLetter ? (
				<div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5">
					<input
						ref={coverInputRef}
						type="file"
						accept=".pdf,.doc,.docx,.txt,.md,application/pdf,text/plain,text/markdown"
						aria-label={`Cover letter file input for ${variant.name}`}
						disabled={isReplacing}
						className="hidden"
						onChange={(e) => {
							const file = e.target.files?.[0];
							if (file) onAttachCoverLetter(variant.id, file);
							e.target.value = "";
						}}
					/>

					{variant.coverLetterBlobKey && variant.coverLetterFileName ? (
						<>
							<div className="flex items-center gap-1.5 min-w-0 text-xs text-ink-secondary">
								<Paperclip className="h-3.5 w-3.5 shrink-0 text-brand" />
								<span className="font-medium text-ink">Cover Letter:</span>
								<span className="font-mono truncate">{variant.coverLetterFileName}</span>
								<span className="text-ink-muted shrink-0">
									· {formatBytes(variant.coverLetterSizeBytes ?? 0)}
								</span>
							</div>
							<div className="flex flex-wrap items-center gap-1 shrink-0">
								{onPreviewCoverLetter ? (
									<Button
										variant="ghost"
										size="sm"
										disabled={isReplacing}
										aria-label={`Preview cover letter for ${variant.name}`}
										leftIcon={<Eye className="h-3.5 w-3.5" />}
										onClick={() => onPreviewCoverLetter(variant)}
									>
										Preview
									</Button>
								) : null}
								{onDownloadCoverLetter ? (
									<Button
										variant="ghost"
										size="sm"
										disabled={isReplacing}
										aria-label={`Download cover letter for ${variant.name}`}
										leftIcon={<Download className="h-3.5 w-3.5" />}
										onClick={() => onDownloadCoverLetter(variant)}
									>
										Download
									</Button>
								) : null}
								<Button
									variant="ghost"
									size="sm"
									disabled={isReplacing}
									aria-label={`Replace cover letter for ${variant.name}`}
									leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
									onClick={() => coverInputRef.current?.click()}
								>
									Replace Cover Letter
								</Button>
								{onRemoveCoverLetter ? (
									<Button
										variant="ghost"
										size="sm"
										disabled={isReplacing}
										aria-label={`Remove cover letter from ${variant.name}`}
										leftIcon={<Trash2 className="h-3.5 w-3.5" />}
										onClick={() => onRemoveCoverLetter(variant.id)}
									>
										Remove
									</Button>
								) : null}
							</div>
						</>
					) : (
						<Button
							variant="ghost"
							size="sm"
							disabled={isReplacing}
							aria-label={`Attach cover letter for ${variant.name}`}
							leftIcon={<FilePlus2 className="h-3.5 w-3.5 text-brand" />}
							onClick={() => coverInputRef.current?.click()}
						>
							+ Attach Cover Letter
						</Button>
					)}
				</div>
			) : null}
		</Card>
	);
}

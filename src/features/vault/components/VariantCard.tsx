import { CircleCheck, FilePlus2, FileText, Paperclip, RefreshCw, Trash2, X } from "lucide-react";
import { useRef } from "react";
import { Badge, Button, Card } from "../../../components/ui";
import type { ResumeVariant } from "../../../core/schema";

export interface VariantCardProps {
	variant: ResumeVariant;
	isActive: boolean;
	onSetActive: (id: string) => void;
	onDelete: (variant: ResumeVariant) => void;
	onAttachCoverLetter?: (variantId: string, file: File) => void;
	onRemoveCoverLetter?: (variantId: string) => void;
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
	onSetActive,
	onDelete,
	onAttachCoverLetter,
	onRemoveCoverLetter,
}: VariantCardProps) {
	const coverInputRef = useRef<HTMLInputElement>(null);

	return (
		<Card className={isActive ? "border-brand ring-1 ring-brand/30" : ""} padding="md">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="flex items-start gap-3 min-w-0">
					<div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-brand-soft text-brand">
						<FileText className="h-4 w-4" />
					</div>
					<div className="min-w-0">
						<div className="flex items-center gap-2 flex-wrap">
							<h3 className="text-sm font-semibold text-ink truncate">{variant.name}</h3>
							{isActive ? (
								<Badge variant="primary" icon={<CircleCheck className="h-3 w-3" />}>
									Active Default
								</Badge>
							) : null}
							{variant.blobKey ? (
								<Badge variant="success">{getAttachmentBadgeLabel(variant)}</Badge>
							) : null}
						</div>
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

				<div className="flex items-center gap-1.5 shrink-0">
					{!isActive ? (
						<Button variant="secondary" size="sm" onClick={() => onSetActive(variant.id)}>
							Set Active
						</Button>
					) : null}
					<Button
						variant="ghost"
						size="sm"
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
							<div className="flex items-center gap-1 shrink-0">
								<Button
									variant="ghost"
									size="sm"
									leftIcon={<RefreshCw className="h-3 w-3" />}
									onClick={() => coverInputRef.current?.click()}
								>
									Replace
								</Button>
								{onRemoveCoverLetter ? (
									<Button
										variant="ghost"
										size="sm"
										aria-label={`Remove cover letter from ${variant.name}`}
										onClick={() => onRemoveCoverLetter(variant.id)}
									>
										<X className="h-3.5 w-3.5" />
									</Button>
								) : null}
							</div>
						</>
					) : (
						<Button
							variant="ghost"
							size="sm"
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

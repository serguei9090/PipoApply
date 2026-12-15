import { CheckCircle2, FileText, Trash2 } from "lucide-react";
import { Badge, Button, Card } from "../../../components/ui";
import type { ResumeVariant } from "../../../core/schema";

export interface VariantCardProps {
	variant: ResumeVariant;
	isActive: boolean;
	onSetActive: (id: string) => void;
	onDelete: (variant: ResumeVariant) => void;
}

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function VariantCard({ variant, isActive, onSetActive, onDelete }: VariantCardProps) {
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
								<Badge variant="primary" icon={<CheckCircle2 className="h-3 w-3" />}>
									Active Default
								</Badge>
							) : null}
							{variant.blobKey ? <Badge variant="success">PDF Attached</Badge> : null}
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
		</Card>
	);
}

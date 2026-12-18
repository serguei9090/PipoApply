import { Download, TriangleAlert, X } from "lucide-react";
import { useState } from "react";
import { Badge, Button, Card } from "../../../components/ui";
import { type QuarantineSnapshot, type StorageKey, localStore } from "../../../core/storage";

export const STORAGE_KEY_LABELS: Record<StorageKey, string> = {
	profile: "Profile",
	dictionary: "Dictionary",
	history: "Application History",
	settings: "Settings",
	queueState: "Tab Queue",
	aggregatorConfig: "Job Discovery Config",
	aggregatorCache: "Job Discovery Cache",
};

export async function downloadQuarantineBackup(key: StorageKey): Promise<boolean> {
	const json = await localStore.exportQuarantineJson(key);
	if (!json) {
		return false;
	}
	const blob = new Blob([json], { type: "application/json" });
	const url = URL.createObjectURL(blob);
	try {
		const a = document.createElement("a");
		a.href = url;
		a.download = `pipoapply-quarantine-${key}-${new Date().toISOString().slice(0, 10)}.json`;
		a.click();
		return true;
	} finally {
		URL.revokeObjectURL(url);
	}
}

function formatIssueSummary(snapshot: QuarantineSnapshot): string {
	if (snapshot.issues.length === 0) {
		return "Schema validation issue detected.";
	}
	const preview = snapshot.issues
		.slice(0, 2)
		.map((issue) => `${issue.path}: ${issue.message}`)
		.join("; ");
	const remaining = snapshot.issues.length - 2;
	return remaining > 0 ? `${preview} (+${remaining} more)` : preview;
}

export interface QuarantineBannerProps {
	quarantines: QuarantineSnapshot[];
	onQuarantinesChanged: () => Promise<void>;
	onOpenSettings?: () => void;
}

export function QuarantineBanner({
	quarantines,
	onQuarantinesChanged,
	onOpenSettings,
}: QuarantineBannerProps) {
	const [busyKey, setBusyKey] = useState<StorageKey | null>(null);
	const [error, setError] = useState<string | null>(null);

	if (quarantines.length === 0) {
		return null;
	}

	const handleExport = async (key: StorageKey) => {
		setBusyKey(key);
		setError(null);
		try {
			await downloadQuarantineBackup(key);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to export quarantined backup.");
		} finally {
			setBusyKey(null);
		}
	};

	const handleDismiss = async (key: StorageKey) => {
		setBusyKey(key);
		setError(null);
		try {
			await localStore.dismissQuarantine(key);
			await onQuarantinesChanged();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to dismiss quarantine notice.");
		} finally {
			setBusyKey(null);
		}
	};

	return (
		<section
			role="alert"
			aria-label="Data recovery notice"
			className="mb-5 rounded-[var(--radius-lg)] border border-[var(--color-warning-border)] bg-[var(--color-warning-soft)] p-4 text-ink shadow-[var(--shadow-sm)]"
		>
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="flex min-w-0 flex-1 items-start gap-2.5">
					<TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-warning)]" />
					<div className="space-y-1 min-w-0">
						<h2 className="text-sm font-semibold text-ink">
							Data recovered from a storage schema issue
						</h2>
						<p className="text-xs text-ink-secondary">
							PipoApply preserved your valid data and saved a raw backup of the original record
							before recovering. You can continue working normally, export the raw backup for
							inspection, or dismiss this notice.
						</p>
					</div>
				</div>
				{onOpenSettings ? (
					<Button variant="ghost" size="sm" className="shrink-0" onClick={onOpenSettings}>
						View in Settings
					</Button>
				) : null}
			</div>

			{error ? (
				<p className="mt-2 text-xs font-medium text-[var(--color-danger)]">{error}</p>
			) : null}

			<div className="mt-3 space-y-2">
				{quarantines.map((snapshot) => {
					const label = STORAGE_KEY_LABELS[snapshot.key];
					const isBusy = busyKey === snapshot.key;
					return (
						<div
							key={snapshot.key}
							className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] border border-[var(--color-warning-border)] bg-surface/90 px-3 py-2"
						>
							<div className="min-w-0 flex-1 space-y-0.5">
								<div className="flex flex-wrap items-center gap-2">
									<Badge variant="warning">{label}</Badge>
									<span className="text-xs text-ink-muted">
										{snapshot.issues.length} validation{" "}
										{snapshot.issues.length === 1 ? "issue" : "issues"}
									</span>
								</div>
								<p className="truncate text-xs text-ink-secondary">
									{formatIssueSummary(snapshot)}
								</p>
							</div>
							<div className="flex shrink-0 items-center gap-2">
								<Button
									variant="secondary"
									size="sm"
									disabled={isBusy}
									leftIcon={<Download className="h-3.5 w-3.5" />}
									onClick={() => void handleExport(snapshot.key)}
								>
									Export Raw Backup
								</Button>
								<Button
									variant="ghost"
									size="sm"
									disabled={isBusy}
									leftIcon={<X className="h-3.5 w-3.5" />}
									onClick={() => void handleDismiss(snapshot.key)}
								>
									Dismiss
								</Button>
							</div>
						</div>
					);
				})}
			</div>
		</section>
	);
}

export interface QuarantineRecoverySectionProps {
	quarantines: QuarantineSnapshot[];
	onQuarantinesChanged: () => Promise<void>;
	onStatusMessage?: (message: string) => void;
}

export function QuarantineRecoverySection({
	quarantines,
	onQuarantinesChanged,
	onStatusMessage,
}: QuarantineRecoverySectionProps) {
	const [busyKey, setBusyKey] = useState<StorageKey | null>(null);
	const [error, setError] = useState<string | null>(null);

	if (quarantines.length === 0) {
		return null;
	}

	const handleExport = async (key: StorageKey) => {
		setBusyKey(key);
		setError(null);
		try {
			const exported = await downloadQuarantineBackup(key);
			if (exported) {
				const note = key === "settings" ? " (API keys stripped)" : "";
				onStatusMessage?.(`Exported quarantined ${STORAGE_KEY_LABELS[key]} backup${note}.`);
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to export quarantined backup.");
		} finally {
			setBusyKey(null);
		}
	};

	const handleDismiss = async (key: StorageKey) => {
		setBusyKey(key);
		setError(null);
		try {
			await localStore.dismissQuarantine(key);
			await onQuarantinesChanged();
			onStatusMessage?.(`Dismissed quarantined ${STORAGE_KEY_LABELS[key]} backup.`);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to dismiss quarantine snapshot.");
		} finally {
			setBusyKey(null);
		}
	};

	return (
		<Card
			header={
				<div className="flex items-center gap-2">
					<TriangleAlert className="h-4 w-4 shrink-0 text-[var(--color-warning)]" />
					<div>
						<h2 className="text-sm font-semibold text-ink">Quarantined Data Recovery</h2>
						<p className="text-xs text-ink-muted">
							Raw backups saved automatically when invalid fields were detected during load.
							Exported Settings backups automatically strip API keys.
						</p>
					</div>
				</div>
			}
		>
			<div className="space-y-3">
				{error ? <p className="text-xs font-medium text-[var(--color-danger)]">{error}</p> : null}
				{quarantines.map((snapshot) => {
					const label = STORAGE_KEY_LABELS[snapshot.key];
					const isBusy = busyKey === snapshot.key;
					return (
						<div
							key={snapshot.key}
							className="flex flex-wrap items-start justify-between gap-3 rounded-[var(--radius-md)] border border-border bg-subtle/40 p-3"
						>
							<div className="min-w-0 flex-1 space-y-1">
								<div className="flex flex-wrap items-center gap-2">
									<Badge variant="warning">{label}</Badge>
									<span className="text-xs text-ink-muted">
										Saved {snapshot.quarantinedAt.slice(0, 19).replace("T", " ")} UTC
									</span>
								</div>
								<p className="text-xs text-ink-secondary">
									Valid fields in your {label} store were preserved, and the original unedited
									record was saved here before recovery.
								</p>
								{snapshot.issues.length > 0 ? (
									<ul className="list-disc space-y-0.5 pl-4 text-xs text-ink-muted">
										{snapshot.issues.slice(0, 3).map((issue, idx) => (
											<li key={`${snapshot.key}-${issue.path}-${idx}`}>
												<code className="text-ink">{issue.path}</code>: {issue.message}
											</li>
										))}
										{snapshot.issues.length > 3 ? (
											<li>+{snapshot.issues.length - 3} more validation issues</li>
										) : null}
									</ul>
								) : null}
							</div>
							<div className="flex shrink-0 items-center gap-2">
								<Button
									variant="secondary"
									size="sm"
									disabled={isBusy}
									leftIcon={<Download className="h-3.5 w-3.5" />}
									onClick={() => void handleExport(snapshot.key)}
								>
									Export Raw Backup
								</Button>
								<Button
									variant="ghost"
									size="sm"
									disabled={isBusy}
									leftIcon={<X className="h-3.5 w-3.5" />}
									onClick={() => void handleDismiss(snapshot.key)}
								>
									Dismiss
								</Button>
							</div>
						</div>
					);
				})}
			</div>
		</Card>
	);
}

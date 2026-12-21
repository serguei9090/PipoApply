import { ChevronDown, ChevronRight, Download, TriangleAlert, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Badge, Button, Card } from "../../../components/ui";
import { type QuarantineSnapshot, type StorageKey, localStore } from "../../../core/storage";
import { triggerBlobDownload } from "../../../core/ui";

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
	triggerBlobDownload(
		blob,
		`pipoapply-quarantine-${key}-${new Date().toISOString().slice(0, 10)}.json`,
	);
	return true;
}

function formatPlainIssueSummary(snapshot: QuarantineSnapshot): string {
	const count = snapshot.issues.length;
	if (count === 0) {
		return "A saved data issue was repaired automatically.";
	}
	return `${count} saved data ${count === 1 ? "issue was" : "issues were"} repaired automatically.`;
}

function TechnicalDetailsDisclosure({
	snapshot,
	expanded,
	onToggle,
}: {
	snapshot: QuarantineSnapshot;
	expanded: boolean;
	onToggle: () => void;
}) {
	if (snapshot.issues.length === 0) {
		return null;
	}

	return (
		<div className="pt-1">
			<button
				type="button"
				aria-expanded={expanded}
				onClick={onToggle}
				className="inline-flex items-center gap-1 text-xs font-medium text-ink-muted hover:text-ink cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] rounded"
			>
				{expanded ? (
					<ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
				) : (
					<ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
				)}
				<span>{expanded ? "Hide technical details" : "Show technical details"}</span>
			</button>
			{expanded ? (
				<ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-xs text-ink-muted">
					{snapshot.issues.slice(0, 5).map((issue, idx) => (
						<li key={`${snapshot.key}-${issue.path}-${idx}`}>
							<code className="text-ink">{issue.path}</code>: {issue.message}
						</li>
					))}
					{snapshot.issues.length > 5 ? (
						<li>+{snapshot.issues.length - 5} more technical issues</li>
					) : null}
				</ul>
			) : null}
		</div>
	);
}

interface UseQuarantineRecoveryActionsOptions {
	onQuarantinesChanged: () => Promise<void>;
	onStatusMessage?: (message: string) => void;
	dismissErrorFallback: string;
}

function useQuarantineRecoveryActions({
	onQuarantinesChanged,
	onStatusMessage,
	dismissErrorFallback,
}: UseQuarantineRecoveryActionsOptions) {
	const [busyKey, setBusyKey] = useState<StorageKey | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});

	const toggleDetails = (key: StorageKey) => {
		setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
	};

	const handleExport = async (key: StorageKey) => {
		setBusyKey(key);
		setError(null);
		try {
			const exported = await downloadQuarantineBackup(key);
			if (exported) {
				const note = key === "settings" ? " (API keys stripped)" : "";
				onStatusMessage?.(`Downloaded ${STORAGE_KEY_LABELS[key]} backup copy${note}.`);
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to download backup copy.");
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
			onStatusMessage?.(`Dismissed ${STORAGE_KEY_LABELS[key]} backup copy.`);
		} catch (err) {
			setError(err instanceof Error ? err.message : dismissErrorFallback);
		} finally {
			setBusyKey(null);
		}
	};

	return {
		busyKey,
		error,
		expandedKeys,
		toggleDetails,
		handleExport,
		handleDismiss,
	};
}

interface QuarantineSnapshotRowProps {
	snapshot: QuarantineSnapshot;
	isBusy: boolean;
	isExpanded: boolean;
	containerClassName: string;
	contentClassName: string;
	headerMeta: ReactNode;
	bodyText?: string;
	onToggleDetails: () => void;
	onExport: () => void;
	onDismiss: () => void;
}

function QuarantineSnapshotRow({
	snapshot,
	isBusy,
	isExpanded,
	containerClassName,
	contentClassName,
	headerMeta,
	bodyText,
	onToggleDetails,
	onExport,
	onDismiss,
}: QuarantineSnapshotRowProps) {
	const label = STORAGE_KEY_LABELS[snapshot.key];

	return (
		<div
			className={`flex flex-wrap items-start justify-between gap-3 rounded-[var(--radius-md)] border ${containerClassName}`}
		>
			<div className={`min-w-0 flex-1 ${contentClassName}`}>
				<div className="flex flex-wrap items-center gap-2">
					<Badge variant="warning">{label}</Badge>
					{headerMeta}
				</div>
				{bodyText ? <p className="text-xs text-ink-secondary">{bodyText}</p> : null}
				<TechnicalDetailsDisclosure
					snapshot={snapshot}
					expanded={isExpanded}
					onToggle={onToggleDetails}
				/>
			</div>
			<div className="flex shrink-0 items-center gap-2">
				<Button
					variant="secondary"
					size="sm"
					disabled={isBusy}
					leftIcon={<Download className="h-3.5 w-3.5" />}
					onClick={onExport}
				>
					Download Backup Copy
				</Button>
				<Button
					variant="ghost"
					size="sm"
					disabled={isBusy}
					leftIcon={<X className="h-3.5 w-3.5" />}
					onClick={onDismiss}
				>
					Dismiss
				</Button>
			</div>
		</div>
	);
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
	const { busyKey, error, expandedKeys, toggleDetails, handleExport, handleDismiss } =
		useQuarantineRecoveryActions({
			onQuarantinesChanged,
			dismissErrorFallback: "Failed to dismiss recovery notice.",
		});

	if (quarantines.length === 0) {
		return null;
	}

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
							Data recovered from a saved data issue
						</h2>
						<p className="text-xs text-ink-secondary">
							PipoApply preserved your valid data and saved a backup copy before recovering. You can
							continue working normally, download the backup copy, or dismiss this notice.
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
				{quarantines.map((snapshot) => (
					<QuarantineSnapshotRow
						key={snapshot.key}
						snapshot={snapshot}
						isBusy={busyKey === snapshot.key}
						isExpanded={Boolean(expandedKeys[snapshot.key])}
						containerClassName="border-[var(--color-warning-border)] bg-surface/90 px-3 py-2"
						contentClassName="space-y-0.5"
						headerMeta={
							<span className="text-xs text-ink-secondary">
								{formatPlainIssueSummary(snapshot)}
							</span>
						}
						onToggleDetails={() => toggleDetails(snapshot.key)}
						onExport={() => void handleExport(snapshot.key)}
						onDismiss={() => void handleDismiss(snapshot.key)}
					/>
				))}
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
	const { busyKey, error, expandedKeys, toggleDetails, handleExport, handleDismiss } =
		useQuarantineRecoveryActions({
			onQuarantinesChanged,
			onStatusMessage,
			dismissErrorFallback: "Failed to dismiss backup copy.",
		});

	if (quarantines.length === 0) {
		return null;
	}

	return (
		<Card
			header={
				<div className="flex items-center gap-2">
					<TriangleAlert className="h-4 w-4 shrink-0 text-[var(--color-warning)]" />
					<div>
						<h2 className="text-sm font-semibold text-ink">Recovered Data Backups</h2>
						<p className="text-xs text-ink-muted">
							Backup copies saved automatically when a saved data issue was detected. Downloaded
							Settings backups automatically strip API keys.
						</p>
					</div>
				</div>
			}
		>
			<div className="space-y-3">
				{error ? <p className="text-xs font-medium text-[var(--color-danger)]">{error}</p> : null}
				{quarantines.map((snapshot) => {
					const label = STORAGE_KEY_LABELS[snapshot.key];
					return (
						<QuarantineSnapshotRow
							key={snapshot.key}
							snapshot={snapshot}
							isBusy={busyKey === snapshot.key}
							isExpanded={Boolean(expandedKeys[snapshot.key])}
							containerClassName="border-border bg-subtle/40 p-3"
							contentClassName="space-y-1"
							headerMeta={
								<span className="text-xs text-ink-muted">
									Saved {snapshot.quarantinedAt.slice(0, 19).replace("T", " ")} UTC
								</span>
							}
							bodyText={`Your valid ${label} data was preserved, and a backup copy of the original data was saved here before recovery.`}
							onToggleDetails={() => toggleDetails(snapshot.key)}
							onExport={() => void handleExport(snapshot.key)}
							onDismiss={() => void handleDismiss(snapshot.key)}
						/>
					);
				})}
			</div>
		</Card>
	);
}

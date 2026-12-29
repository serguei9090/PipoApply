import {
	ChevronDown,
	ChevronRight,
	CircleAlert,
	Download,
	LoaderCircle,
	Trash2,
	TriangleAlert,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "../../../components/common";
import { Badge, Button, Card, LiveStatus } from "../../../components/ui";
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

type RowBusyAction = "download" | "remove";

interface UseQuarantineRecoveryActionsOptions {
	quarantines: QuarantineSnapshot[];
	onQuarantinesChanged: () => Promise<void>;
	onStatusMessage?: (message: string) => void;
	removeErrorFallback: string;
}

function useQuarantineRecoveryActions({
	quarantines,
	onQuarantinesChanged,
	onStatusMessage,
	removeErrorFallback,
}: UseQuarantineRecoveryActionsOptions) {
	const isMountedRef = useRef(true);
	const [busyAction, setBusyAction] = useState<{
		key: StorageKey;
		action: RowBusyAction;
	} | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [removalError, setRemovalError] = useState<string | null>(null);
	const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
	const [downloadedKeys, setDownloadedKeys] = useState<Record<string, boolean>>({});
	const [pendingRemovalKey, setPendingRemovalKey] = useState<StorageKey | null>(null);

	useEffect(() => {
		isMountedRef.current = true;
		return () => {
			isMountedRef.current = false;
		};
	}, []);

	const isRemoving = busyAction?.action === "remove";

	const pendingRemovalSnapshot =
		pendingRemovalKey !== null
			? (quarantines.find((snapshot) => snapshot.key === pendingRemovalKey) ?? null)
			: null;

	const toggleDetails = (key: StorageKey) => {
		setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
	};

	const handleExport = async (key: StorageKey) => {
		if (busyAction !== null) return;
		setBusyAction({ key, action: "download" });
		setError(null);
		try {
			const exported = await downloadQuarantineBackup(key);
			if (exported) {
				setDownloadedKeys((prev) => ({ ...prev, [key]: true }));
				const note =
					key === "settings"
						? " (API keys and custom endpoints stripped)"
						: key === "aggregatorConfig"
							? " (API keys stripped)"
							: "";
				onStatusMessage?.(`Downloaded ${STORAGE_KEY_LABELS[key]} backup copy${note}.`);
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to download backup copy.");
		} finally {
			setBusyAction(null);
		}
	};

	const requestRemoval = (key: StorageKey) => {
		if (busyAction !== null) return;
		setError(null);
		setRemovalError(null);
		setPendingRemovalKey(key);
	};

	const cancelRemoval = () => {
		if (busyAction?.action === "remove") return;
		setRemovalError(null);
		setPendingRemovalKey(null);
	};

	const confirmRemoval = async () => {
		if (!pendingRemovalSnapshot || busyAction !== null) return;
		const key = pendingRemovalSnapshot.key;
		setBusyAction({ key, action: "remove" });
		setError(null);
		setRemovalError(null);
		try {
			await localStore.dismissQuarantine(key);
			await onQuarantinesChanged();
			if (isMountedRef.current) {
				setPendingRemovalKey(null);
				setRemovalError(null);
			}
			onStatusMessage?.(`Removed ${STORAGE_KEY_LABELS[key]} backup copy.`);
		} catch (err) {
			if (isMountedRef.current) {
				setRemovalError(err instanceof Error ? err.message : removeErrorFallback);
			}
		} finally {
			if (isMountedRef.current) {
				setBusyAction(null);
			}
		}
	};

	return {
		busyAction,
		isRemoving,
		error,
		removalError,
		expandedKeys,
		downloadedKeys,
		pendingRemovalSnapshot,
		toggleDetails,
		handleExport,
		requestRemoval,
		cancelRemoval,
		confirmRemoval,
	};
}

function QuarantineRemoveConfirmDialog({
	snapshot,
	downloadedInSession,
	busy,
	error,
	onConfirm,
	onCancel,
}: {
	snapshot: QuarantineSnapshot | null;
	downloadedInSession: boolean;
	busy: boolean;
	error: string | null;
	onConfirm: () => void;
	onCancel: () => void;
}) {
	const label = snapshot ? STORAGE_KEY_LABELS[snapshot.key] : "";

	return (
		<ConfirmDialog
			open={snapshot !== null}
			title={snapshot ? `Remove ${label} Backup?` : "Remove Backup?"}
			message={
				snapshot ? (
					<div className="space-y-2.5">
						<p className="text-sm text-ink-secondary">
							Removing this backup copy permanently deletes the saved{" "}
							<strong className="font-semibold text-ink">{label}</strong> recovery snapshot from
							local storage. This action cannot be undone.
						</p>
						{downloadedInSession ? (
							<p className="rounded-[var(--radius-sm)] border border-border bg-subtle/60 px-3 py-2 text-xs text-ink-secondary">
								You downloaded a copy of this backup in this session.
							</p>
						) : (
							<p className="rounded-[var(--radius-sm)] border border-[var(--color-warning-border)] bg-[var(--color-warning-soft)] px-3 py-2 text-xs text-ink">
								You have not downloaded a copy of this backup in this session. Download a backup
								copy first if you may need to inspect the original data.
							</p>
						)}
						{error ? (
							<div
								role="alert"
								className="flex items-start gap-2 rounded-[var(--radius-md)] border border-[var(--color-danger-border)] bg-[var(--color-danger-soft)] px-3 py-2 text-xs text-[var(--color-danger)]"
							>
								<CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
								<p className="min-w-0 flex-1 break-words leading-relaxed">{error}</p>
							</div>
						) : null}
					</div>
				) : null
			}
			confirmLabel="Remove Backup"
			busy={busy}
			busyLabel="Removing..."
			onConfirm={onConfirm}
			onCancel={onCancel}
		/>
	);
}

interface QuarantineSnapshotRowProps {
	snapshot: QuarantineSnapshot;
	rowBusyAction: RowBusyAction | null;
	isExpanded: boolean;
	containerClassName: string;
	contentClassName: string;
	headerMeta: ReactNode;
	bodyText?: string;
	onToggleDetails: () => void;
	onExport: () => void;
	onRequestRemove: () => void;
}

function QuarantineSnapshotRow({
	snapshot,
	rowBusyAction,
	isExpanded,
	containerClassName,
	contentClassName,
	headerMeta,
	bodyText,
	onToggleDetails,
	onExport,
	onRequestRemove,
}: QuarantineSnapshotRowProps) {
	const label = STORAGE_KEY_LABELS[snapshot.key];
	const isBusy = rowBusyAction !== null;
	const isDownloading = rowBusyAction === "download";
	const isRemoving = rowBusyAction === "remove";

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
					leftIcon={
						isDownloading ? (
							<LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
						) : (
							<Download className="h-3.5 w-3.5" aria-hidden="true" />
						)
					}
					onClick={onExport}
				>
					{isDownloading ? "Downloading..." : "Download Backup Copy"}
				</Button>
				<Button
					variant="ghost"
					size="sm"
					disabled={isBusy}
					leftIcon={
						isRemoving ? (
							<LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
						) : (
							<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
						)
					}
					onClick={onRequestRemove}
				>
					{isRemoving ? "Removing..." : "Remove Backup"}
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
	const {
		busyAction,
		isRemoving,
		error,
		removalError,
		expandedKeys,
		downloadedKeys,
		pendingRemovalSnapshot,
		toggleDetails,
		handleExport,
		requestRemoval,
		cancelRemoval,
		confirmRemoval,
	} = useQuarantineRecoveryActions({
		quarantines,
		onQuarantinesChanged,
		removeErrorFallback: "Failed to remove backup copy.",
	});

	if (quarantines.length === 0) {
		return null;
	}

	return (
		<section
			aria-label="Data recovery notice"
			className="mb-5 rounded-[var(--radius-lg)] border border-[var(--color-warning-border)] bg-[var(--color-warning-soft)] p-4 text-ink shadow-[var(--shadow-sm)]"
		>
			<LiveStatus politeness="assertive" message="Data recovered from a saved data issue." />
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="flex min-w-0 flex-1 items-start gap-2.5">
					<TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-warning)]" />
					<div className="space-y-1 min-w-0">
						<h2 className="text-sm font-semibold text-ink">
							Data recovered from a saved data issue
						</h2>
						<p className="text-xs text-ink-secondary">
							PipoApply preserved your valid data and saved a backup copy before recovering. You can
							continue working normally, download the backup copy, or remove it to delete the saved
							copy permanently.
						</p>
					</div>
				</div>
				{onOpenSettings ? (
					<Button variant="ghost" size="sm" className="shrink-0" onClick={onOpenSettings}>
						View in Settings
					</Button>
				) : null}
			</div>

			<LiveStatus
				politeness="assertive"
				visuallyHidden={!error}
				message={error ?? ""}
				className={error ? "mt-2 text-xs font-medium text-[var(--color-danger)]" : ""}
			/>

			<div className="mt-3 space-y-2">
				{quarantines.map((snapshot) => (
					<QuarantineSnapshotRow
						key={snapshot.key}
						snapshot={snapshot}
						rowBusyAction={busyAction?.key === snapshot.key ? busyAction.action : null}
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
						onRequestRemove={() => requestRemoval(snapshot.key)}
					/>
				))}
			</div>

			<QuarantineRemoveConfirmDialog
				snapshot={pendingRemovalSnapshot}
				downloadedInSession={
					pendingRemovalSnapshot ? Boolean(downloadedKeys[pendingRemovalSnapshot.key]) : false
				}
				busy={isRemoving}
				error={removalError}
				onConfirm={() => void confirmRemoval()}
				onCancel={cancelRemoval}
			/>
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
	const {
		busyAction,
		isRemoving,
		error,
		removalError,
		expandedKeys,
		downloadedKeys,
		pendingRemovalSnapshot,
		toggleDetails,
		handleExport,
		requestRemoval,
		cancelRemoval,
		confirmRemoval,
	} = useQuarantineRecoveryActions({
		quarantines,
		onQuarantinesChanged,
		onStatusMessage,
		removeErrorFallback: "Failed to remove backup copy.",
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
							Settings and Job Discovery Config backups automatically strip API keys.
						</p>
					</div>
				</div>
			}
		>
			<LiveStatus
				politeness="assertive"
				visuallyHidden={!error}
				message={error ?? ""}
				className={error ? "mb-3 text-xs font-medium text-[var(--color-danger)]" : ""}
			/>
			<div className="space-y-3">
				{quarantines.map((snapshot) => {
					const label = STORAGE_KEY_LABELS[snapshot.key];
					return (
						<QuarantineSnapshotRow
							key={snapshot.key}
							snapshot={snapshot}
							rowBusyAction={busyAction?.key === snapshot.key ? busyAction.action : null}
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
							onRequestRemove={() => requestRemoval(snapshot.key)}
						/>
					);
				})}
			</div>

			<QuarantineRemoveConfirmDialog
				snapshot={pendingRemovalSnapshot}
				downloadedInSession={
					pendingRemovalSnapshot ? Boolean(downloadedKeys[pendingRemovalSnapshot.key]) : false
				}
				busy={isRemoving}
				error={removalError}
				onConfirm={() => void confirmRemoval()}
				onCancel={cancelRemoval}
			/>
		</Card>
	);
}

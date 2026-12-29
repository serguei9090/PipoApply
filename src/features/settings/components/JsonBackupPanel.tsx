import { CircleAlert, Download, FileText, LoaderCircle, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "../../../components/common";
import { Button, Card, Toast, type ToastVariant } from "../../../components/ui";
import {
	type BackupPayload,
	exportBackupJson,
	importBackupJson,
	parseBackupJson,
} from "../../../core/storage";
import { triggerBlobDownload } from "../../../core/ui";

export interface JsonBackupPanelProps {
	onImported: () => Promise<void>;
}

type BackupOperation = "export" | "validating" | "import" | null;

function formatExportedAt(exportedAt: string): string {
	const parsed = new Date(exportedAt);
	if (Number.isNaN(parsed.getTime())) {
		return exportedAt.trim() || "Unknown";
	}
	return parsed.toLocaleString(undefined, {
		month: "short",
		day: "numeric",
		year: "numeric",
		hour: "2-digit",
		minute: "2-digit",
	});
}

function formatProfileOwner(payload: BackupPayload): string {
	const { fullName, firstName, lastName, email } = payload.profile.personal;
	const name =
		fullName.trim() ||
		[firstName, lastName]
			.map((part) => part.trim())
			.filter(Boolean)
			.join(" ");
	const trimmedEmail = email.trim();
	if (name && trimmedEmail) {
		return `${name} (${trimmedEmail})`;
	}
	return name || trimmedEmail || "Unnamed profile";
}

function formatBackupContentsSummary(payload: BackupPayload): string {
	const variantCount = payload.profile.variants.length;
	const attachedFileCount = Object.keys(payload.blobs ?? {}).length;
	const dictionaryCount = payload.dictionary.entries.length;
	const historyCount = payload.history.entries.length;
	const jobDiscoveryText = payload.aggregatorConfig
		? "Job Discovery settings included"
		: "Job Discovery settings not included";

	return [
		`${variantCount} ${variantCount === 1 ? "Resume variant" : "Resume variants"}`,
		`${attachedFileCount} ${attachedFileCount === 1 ? "Attached file" : "Attached files"}`,
		`${dictionaryCount} ${dictionaryCount === 1 ? "Q&A Dictionary entry" : "Q&A Dictionary entries"}`,
		`${historyCount} ${historyCount === 1 ? "Application" : "Applications"}`,
		jobDiscoveryText,
	].join(", ");
}

export function JsonBackupPanel({ onImported }: JsonBackupPanelProps) {
	const fileInputRef = useRef<HTMLInputElement>(null);
	const isMountedRef = useRef(true);
	const [operation, setOperation] = useState<BackupOperation>(null);
	const [pendingImport, setPendingImport] = useState<{
		fileName: string;
		rawJson: string;
		payload: BackupPayload;
	} | null>(null);
	const [importError, setImportError] = useState<string | null>(null);
	const [toast, setToast] = useState<{ message: string; variant: ToastVariant } | null>(null);

	useEffect(() => {
		isMountedRef.current = true;
		return () => {
			isMountedRef.current = false;
		};
	}, []);

	const busy = operation !== null;

	const handleExport = async () => {
		if (busy) return;
		setOperation("export");
		try {
			const json = await exportBackupJson();
			const blob = new Blob([json], { type: "application/json" });
			triggerBlobDownload(blob, `pipoapply-backup-${new Date().toISOString().slice(0, 10)}.json`);
			setToast({ message: "Backup JSON downloaded (API keys excluded).", variant: "success" });
		} catch (err) {
			setToast({
				message: err instanceof Error ? err.message : "Export failed.",
				variant: "danger",
			});
		} finally {
			setOperation(null);
		}
	};

	const handleSelectImportFile = async (file: File) => {
		if (busy) return;
		setOperation("validating");
		setToast(null);
		try {
			const text = await file.text();
			const parsed = parseBackupJson(text);
			if (!parsed.ok) {
				setToast({ message: parsed.error, variant: "danger" });
				return;
			}
			setImportError(null);
			setPendingImport({ fileName: file.name, rawJson: text, payload: parsed.data });
		} catch (err) {
			setToast({
				message: err instanceof Error ? err.message : "Import failed.",
				variant: "danger",
			});
		} finally {
			setOperation(null);
		}
	};

	const handleConfirmImport = async () => {
		if (!pendingImport || busy) return;
		const { rawJson } = pendingImport;
		setOperation("import");
		setImportError(null);
		try {
			const result = await importBackupJson(rawJson);
			if (!isMountedRef.current) return;
			if (!result.ok) {
				setImportError(result.error);
				return;
			}
			await onImported();
			if (!isMountedRef.current) return;
			setPendingImport(null);
			setImportError(null);
			if (result.warnings && result.warnings.length > 0) {
				setToast({
					message: `Backup imported with warnings: ${result.warnings.join(" ")}`,
					variant: "warning",
				});
			} else {
				setToast({ message: "Backup imported and validated successfully.", variant: "success" });
			}
		} catch (err) {
			if (isMountedRef.current) {
				setImportError(err instanceof Error ? err.message : "Import failed.");
			}
		} finally {
			if (isMountedRef.current) {
				setOperation(null);
			}
		}
	};

	const exportLabel = operation === "export" ? "Exporting..." : "Export JSON";
	const importLabel =
		operation === "validating"
			? "Validating..."
			: operation === "import"
				? "Importing..."
				: "Import JSON";

	return (
		<Card
			header={
				<div>
					<h2 className="text-sm font-semibold text-ink">Portable JSON Backup</h2>
					<p className="text-xs text-ink-muted">
						Export or restore your Profile, Resume files, Dictionary, History, Job Discovery
						settings, and non-secret Settings.
					</p>
				</div>
			}
		>
			<div className="space-y-3">
				{toast ? (
					<Toast message={toast.message} variant={toast.variant} onDismiss={() => setToast(null)} />
				) : null}
				<div className="flex flex-wrap items-center gap-2">
					<Button
						variant="secondary"
						size="sm"
						disabled={busy}
						leftIcon={
							operation === "export" ? (
								<LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
							) : (
								<Download className="h-3.5 w-3.5" aria-hidden="true" />
							)
						}
						onClick={handleExport}
					>
						{exportLabel}
					</Button>
					<input
						ref={fileInputRef}
						type="file"
						accept=".json,application/json"
						className="hidden"
						onChange={(e) => {
							const file = e.target.files?.[0];
							if (file) void handleSelectImportFile(file);
							e.target.value = "";
						}}
					/>
					<Button
						variant="secondary"
						size="sm"
						disabled={busy}
						leftIcon={
							operation === "validating" || operation === "import" ? (
								<LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
							) : (
								<Upload className="h-3.5 w-3.5" aria-hidden="true" />
							)
						}
						onClick={() => fileInputRef.current?.click()}
					>
						{importLabel}
					</Button>
				</div>
			</div>

			<ConfirmDialog
				open={pendingImport !== null}
				title="Replace Local Data?"
				message={
					pendingImport ? (
						<div className="space-y-3">
							<div>
								<span className="inline-flex max-w-full items-center gap-1.5 rounded-[var(--radius-sm)] border border-border bg-subtle px-2.5 py-1 font-mono text-xs text-ink">
									<FileText className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
									<span className="truncate">{pendingImport.fileName}</span>
								</span>
							</div>
							<dl className="space-y-2 rounded-[var(--radius-md)] border border-border bg-subtle/60 p-3 text-xs">
								<div className="flex items-baseline gap-2">
									<dt className="w-16 shrink-0 font-medium text-ink-muted">Exported:</dt>
									<dd className="min-w-0 text-ink">
										{formatExportedAt(pendingImport.payload.exportedAt)}
									</dd>
								</div>
								<div className="flex items-baseline gap-2">
									<dt className="w-16 shrink-0 font-medium text-ink-muted">Profile:</dt>
									<dd className="min-w-0 text-ink">{formatProfileOwner(pendingImport.payload)}</dd>
								</div>
								<div className="flex items-baseline gap-2">
									<dt className="w-16 shrink-0 font-medium text-ink-muted">Contents:</dt>
									<dd className="min-w-0 text-ink">
										{formatBackupContentsSummary(pendingImport.payload)}
									</dd>
								</div>
							</dl>
							{importError ? (
								<div
									role="alert"
									className="flex items-start gap-2 rounded-[var(--radius-md)] border border-[var(--color-danger-border)] bg-[var(--color-danger-soft)] px-3 py-2 text-xs text-[var(--color-danger)]"
								>
									<CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
									<p className="min-w-0 flex-1 break-words leading-relaxed">{importError}</p>
								</div>
							) : null}
							<p className="text-xs leading-relaxed text-ink-secondary">
								This replaces your current Master Profile, Resume Vault files, Q&amp;A Dictionary,
								Application History, Job Discovery settings, and non-secret Settings. Local AI and
								Job Discovery API keys will not be changed. This action cannot be undone.
							</p>
						</div>
					) : null
				}
				confirmLabel="Replace Local Data"
				busy={operation === "import"}
				busyLabel="Importing..."
				onConfirm={() => void handleConfirmImport()}
				onCancel={() => {
					if (operation !== "import") {
						setImportError(null);
						setPendingImport(null);
					}
				}}
			/>
		</Card>
	);
}

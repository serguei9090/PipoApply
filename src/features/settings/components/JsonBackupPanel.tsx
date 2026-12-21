import { Download, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { ConfirmDialog } from "../../../components/common";
import { Button, Card, useToast } from "../../../components/ui";
import { exportBackupJson, importBackupJson, parseBackupJson } from "../../../core/storage";
import { triggerBlobDownload } from "../../../core/ui";

export interface JsonBackupPanelProps {
	onImported: () => Promise<void>;
}

export function JsonBackupPanel({ onImported }: JsonBackupPanelProps) {
	const fileInputRef = useRef<HTMLInputElement>(null);
	const [busy, setBusy] = useState(false);
	const [pendingImport, setPendingImport] = useState<{
		fileName: string;
		rawJson: string;
	} | null>(null);
	const { showToast, dismissToast } = useToast();
	const lastToastIdRef = useRef<string>("");

	const handleExport = async () => {
		setBusy(true);
		try {
			const json = await exportBackupJson();
			const blob = new Blob([json], { type: "application/json" });
			triggerBlobDownload(blob, `pipoapply-backup-${new Date().toISOString().slice(0, 10)}.json`);
			lastToastIdRef.current = showToast({
				message: "Backup JSON downloaded (API keys excluded).",
				variant: "success",
			});
		} catch (err) {
			lastToastIdRef.current = showToast({
				message: err instanceof Error ? err.message : "Export failed.",
				variant: "danger",
			});
		} finally {
			setBusy(false);
		}
	};

	const handleSelectImportFile = async (file: File) => {
		setBusy(true);
		if (lastToastIdRef.current) {
			dismissToast(lastToastIdRef.current);
			lastToastIdRef.current = "";
		}
		try {
			const text = await file.text();
			const parsed = parseBackupJson(text);
			if (!parsed.ok) {
				lastToastIdRef.current = showToast({ message: parsed.error, variant: "danger" });
				return;
			}
			setPendingImport({ fileName: file.name, rawJson: text });
		} catch (err) {
			lastToastIdRef.current = showToast({
				message: err instanceof Error ? err.message : "Import failed.",
				variant: "danger",
			});
		} finally {
			setBusy(false);
		}
	};

	const handleConfirmImport = async () => {
		if (!pendingImport || busy) return;
		const { rawJson } = pendingImport;
		setPendingImport(null);
		setBusy(true);
		try {
			const result = await importBackupJson(rawJson);
			if (!result.ok) {
				lastToastIdRef.current = showToast({ message: result.error, variant: "danger" });
				return;
			}
			await onImported();
			if (result.warnings && result.warnings.length > 0) {
				lastToastIdRef.current = showToast({
					message: `Backup imported with warnings: ${result.warnings.join(" ")}`,
					variant: "warning",
				});
			} else {
				lastToastIdRef.current = showToast({
					message: "Backup imported and validated successfully.",
					variant: "success",
				});
			}
		} catch (err) {
			lastToastIdRef.current = showToast({
				message: err instanceof Error ? err.message : "Import failed.",
				variant: "danger",
			});
		} finally {
			setBusy(false);
		}
	};

	return (
		<Card
			header={
				<div>
					<h2 className="text-sm font-semibold text-ink">Portable JSON Backup</h2>
					<p className="text-xs text-ink-muted">
						Export or restore your Profile, Resume files, Dictionary, History, and non-secret
						Settings.
					</p>
				</div>
			}
		>
			<div className="space-y-3">
				<div className="flex flex-wrap items-center gap-2">
					<Button
						variant="secondary"
						size="sm"
						disabled={busy}
						leftIcon={<Download className="h-3.5 w-3.5" />}
						onClick={handleExport}
					>
						Export JSON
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
						leftIcon={<Upload className="h-3.5 w-3.5" />}
						onClick={() => fileInputRef.current?.click()}
					>
						Import JSON
					</Button>
				</div>
			</div>

			<ConfirmDialog
				open={pendingImport !== null}
				title="Replace Local Data?"
				message={
					<>
						Importing{" "}
						<code className="inline-block rounded bg-subtle border border-border px-1.5 py-0.5 font-mono text-xs text-ink">
							{pendingImport?.fileName ?? ""}
						</code>{" "}
						will replace your current Master Profile, Resume Vault files, Q&amp;A Dictionary,
						Application History, and non-secret Settings. Your local AI API keys will not be
						changed. This action cannot be undone.
					</>
				}
				confirmLabel="Replace Local Data"
				onConfirm={() => void handleConfirmImport()}
				onCancel={() => setPendingImport(null)}
			/>
		</Card>
	);
}

import { Download, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { Button, Card, Toast, type ToastVariant } from "../../../components/ui";
import { exportBackupJson, importBackupJson } from "../../../core/storage";

export interface JsonBackupPanelProps {
	onImported: () => Promise<void>;
}

export function JsonBackupPanel({ onImported }: JsonBackupPanelProps) {
	const fileInputRef = useRef<HTMLInputElement>(null);
	const [busy, setBusy] = useState(false);
	const [toast, setToast] = useState<{ message: string; variant: ToastVariant } | null>(null);

	const handleExport = async () => {
		setBusy(true);
		try {
			const json = await exportBackupJson();
			const blob = new Blob([json], { type: "application/json" });
			const url = URL.createObjectURL(blob);
			const a = document.createElement("a");
			a.href = url;
			a.download = `pipoapply-backup-${new Date().toISOString().slice(0, 10)}.json`;
			a.click();
			URL.revokeObjectURL(url);
			setToast({ message: "Backup JSON downloaded (API keys excluded).", variant: "success" });
		} catch (err) {
			setToast({
				message: err instanceof Error ? err.message : "Export failed.",
				variant: "danger",
			});
		} finally {
			setBusy(false);
		}
	};

	const handleImportFile = async (file: File) => {
		setBusy(true);
		try {
			const text = await file.text();
			const result = await importBackupJson(text);
			if (!result.ok) {
				setToast({ message: result.error, variant: "danger" });
				return;
			}
			await onImported();
			if (result.warnings && result.warnings.length > 0) {
				setToast({
					message: `Backup imported with warnings: ${result.warnings.join(" ")}`,
					variant: "warning",
				});
			} else {
				setToast({ message: "Backup imported and validated successfully.", variant: "success" });
			}
		} catch (err) {
			setToast({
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
				{toast ? (
					<Toast message={toast.message} variant={toast.variant} onDismiss={() => setToast(null)} />
				) : null}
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
							if (file) void handleImportFile(file);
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
		</Card>
	);
}

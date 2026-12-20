import { Globe, Lock, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { ConfirmDialog, EmptyState, PageHeader } from "../../../components/common";
import { Badge, Button, Card, Toast, type ToastVariant } from "../../../components/ui";
import { unregisterCustomOriginScript } from "../../../core/permissions/dynamicScripts";
import {
	BUILTIN_ATS_PORTALS,
	REQUIRED_AI_ORIGINS,
	filterCustomGrantedOrigins,
} from "../../../core/permissions/originRegistry";

export function AllowedSitesView() {
	const [origins, setOrigins] = useState<string[]>([]);
	const [toast, setToast] = useState<{ message: string; variant: ToastVariant } | null>(null);
	const [pendingRevokeOrigin, setPendingRevokeOrigin] = useState<string | null>(null);

	const loadOrigins = useCallback(async () => {
		if (typeof chrome === "undefined" || !chrome.permissions?.getAll) {
			setOrigins([]);
			return;
		}
		try {
			const perms = await chrome.permissions.getAll();
			const granted = filterCustomGrantedOrigins(perms.origins ?? []);
			setOrigins(granted);
		} catch (err) {
			setToast({
				message: err instanceof Error ? err.message : "Failed to load granted site permissions.",
				variant: "danger",
			});
		}
	}, []);

	useEffect(() => {
		void loadOrigins();
	}, [loadOrigins]);

	const handleRevoke = async (origin: string) => {
		setPendingRevokeOrigin(null);
		if (typeof chrome === "undefined" || !chrome.permissions?.remove) return;
		let removed = false;
		try {
			removed = await chrome.permissions.remove({ origins: [origin] });
		} catch (err) {
			setToast({
				message: err instanceof Error ? err.message : `Failed to revoke access for ${origin}.`,
				variant: "danger",
			});
			return;
		}

		if (!removed) {
			setToast({
				message: `Could not revoke access for ${origin}.`,
				variant: "danger",
			});
			return;
		}

		try {
			let unregisteredViaBackground = false;
			if (typeof chrome.runtime?.sendMessage === "function") {
				try {
					await chrome.runtime.sendMessage({
						type: "UNREGISTER_CUSTOM_ORIGIN_SCRIPT",
						origin,
					});
					unregisteredViaBackground = true;
				} catch {
					// Fall back to direct chrome.scripting unregistration below.
				}
			}
			if (!unregisteredViaBackground) {
				await unregisterCustomOriginScript(origin);
			}
			setToast({ message: `Revoked access for ${origin}`, variant: "success" });
		} catch (err) {
			setToast({
				message:
					err instanceof Error
						? err.message
						: `Revoked access for ${origin}, but failed to unregister its content script.`,
				variant: "danger",
			});
		}

		await loadOrigins();
	};

	return (
		<div className="space-y-5">
			<PageHeader
				title="Allowed Sites"
				subtitle="Manage the job boards PipoApply supports automatically and any custom career sites you have allowed."
			/>

			{toast ? (
				<Toast message={toast.message} variant={toast.variant} onDismiss={() => setToast(null)} />
			) : null}

			<Card
				header={
					<div className="flex items-center justify-between gap-2">
						<h2 className="text-sm font-semibold text-ink">Built-in Job Boards</h2>
						<Badge variant="neutral">Auto-enabled ({BUILTIN_ATS_PORTALS.length})</Badge>
					</div>
				}
			>
				<p className="mb-3 text-xs text-ink-muted">
					PipoApply automatically detects and autofills applications on these built-in job boards
					without requiring extra site permissions.
				</p>
				<div className="flex flex-wrap gap-2">
					{BUILTIN_ATS_PORTALS.map((portal) => (
						<Badge key={portal.platform} variant="primary" title={portal.patterns.join(", ")}>
							{portal.label} ({portal.hosts.join(", ")})
						</Badge>
					))}
				</div>
			</Card>

			<Card
				header={
					<div className="flex items-center justify-between gap-2">
						<div className="flex items-center gap-1.5">
							<Lock className="h-3.5 w-3.5 text-ink-muted" />
							<h2 className="text-sm font-semibold text-ink">AI Service Connections</h2>
						</div>
						<Badge variant="neutral">Built-in</Badge>
					</div>
				}
			>
				<p className="mb-3 text-xs text-ink-muted">
					Pre-configured connections used only when you turn on optional AI drafting or resume
					parsing. These built-in connections stay enabled automatically.
				</p>
				<div className="flex flex-wrap gap-2">
					{REQUIRED_AI_ORIGINS.map((origin) => (
						<Badge key={origin.id} variant="neutral" title={origin.pattern}>
							{origin.label}
						</Badge>
					))}
				</div>
			</Card>

			{origins.length === 0 ? (
				<EmptyState
					icon={<Globe className="h-5 w-5" />}
					title="No custom sites granted yet"
					description="When visiting a custom company career page, click 'Allow This Site & Scan' in the Side Panel to grant access."
				/>
			) : (
				<Card header={<h2 className="text-sm font-semibold text-ink">Granted Custom Domains</h2>}>
					<div className="divide-y divide-border">
						{origins.map((origin) => (
							<div
								key={origin}
								className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
							>
								<span className="font-mono text-xs text-ink truncate">{origin}</span>
								<Button
									variant="ghost"
									size="sm"
									aria-label={`Revoke access for ${origin}`}
									leftIcon={<Trash2 className="h-3.5 w-3.5" />}
									onClick={() => setPendingRevokeOrigin(origin)}
								>
									Revoke
								</Button>
							</div>
						))}
					</div>
				</Card>
			)}

			<ConfirmDialog
				open={pendingRevokeOrigin !== null}
				title="Revoke Site Access?"
				message={
					pendingRevokeOrigin
						? `Remove PipoApply permission for ${pendingRevokeOrigin}? You will need to grant access again from the Side Panel to autofill forms on this site.`
						: ""
				}
				confirmLabel="Revoke Access"
				onConfirm={() => {
					if (pendingRevokeOrigin) {
						void handleRevoke(pendingRevokeOrigin);
					}
				}}
				onCancel={() => setPendingRevokeOrigin(null)}
			/>
		</div>
	);
}

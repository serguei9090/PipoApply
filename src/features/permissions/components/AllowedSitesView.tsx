import { Globe, LoaderCircle, Lock, RotateCcw, Trash2, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ConfirmDialog, EmptyState, PageHeader } from "../../../components/common";
import { Badge, Button, Card, Popover, Toast, type ToastVariant } from "../../../components/ui";
import { unregisterCustomOriginScript } from "../../../core/permissions/dynamicScripts";
import {
	BUILTIN_ATS_PORTALS,
	REQUIRED_AI_ORIGINS,
	filterCustomGrantedOrigins,
} from "../../../core/permissions/originRegistry";

export function AllowedSitesView() {
	const [origins, setOrigins] = useState<string[]>([]);
	const [loading, setLoading] = useState(true);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [toast, setToast] = useState<{ message: string; variant: ToastVariant } | null>(null);
	const [pendingRevokeOrigin, setPendingRevokeOrigin] = useState<string | null>(null);
	const [revokingOrigin, setRevokingOrigin] = useState<string | null>(null);
	const [openChipId, setOpenChipId] = useState<string | null>(null);
	const loadSeqRef = useRef(0);
	const revokingRef = useRef(false);
	const isMountedRef = useRef(true);

	const loadOrigins = useCallback(async (options?: { silent?: boolean }) => {
		const seq = ++loadSeqRef.current;
		if (!options?.silent) {
			setLoading(true);
			setLoadError(null);
		}
		if (typeof chrome === "undefined" || !chrome.permissions?.getAll) {
			if (seq !== loadSeqRef.current) return;
			setOrigins([]);
			setLoadError(null);
			setLoading(false);
			return;
		}
		try {
			const perms = await chrome.permissions.getAll();
			if (seq !== loadSeqRef.current) return;
			const granted = filterCustomGrantedOrigins(perms.origins ?? []);
			setOrigins(granted);
			setLoadError(null);
		} catch (err) {
			if (seq !== loadSeqRef.current) return;
			const message =
				err instanceof Error && err.message.trim().length > 0
					? err.message
					: "Failed to load granted site permissions.";
			setLoadError(message);
		} finally {
			if (seq === loadSeqRef.current) {
				setLoading(false);
			}
		}
	}, []);

	useEffect(() => {
		isMountedRef.current = true;
		void loadOrigins();
		return () => {
			isMountedRef.current = false;
			loadSeqRef.current += 1;
		};
	}, [loadOrigins]);

	const handleRevoke = async (origin: string) => {
		if (revokingRef.current) return;
		if (typeof chrome === "undefined" || !chrome.permissions?.remove) {
			setPendingRevokeOrigin(null);
			return;
		}
		revokingRef.current = true;
		setRevokingOrigin(origin);
		try {
			let removed = false;
			try {
				removed = await chrome.permissions.remove({ origins: [origin] });
			} catch (err) {
				if (isMountedRef.current) {
					setToast({
						message: err instanceof Error ? err.message : `Failed to revoke access for ${origin}.`,
						variant: "danger",
					});
				}
				return;
			}

			if (!removed) {
				if (isMountedRef.current) {
					setToast({
						message: `Could not revoke access for ${origin}.`,
						variant: "danger",
					});
				}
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
				if (isMountedRef.current) {
					setToast({ message: `Revoked access for ${origin}`, variant: "success" });
				}
			} catch (err) {
				if (isMountedRef.current) {
					setToast({
						message:
							err instanceof Error
								? err.message
								: `Revoked access for ${origin}, but failed to unregister its content script.`,
						variant: "danger",
					});
				}
			}

			await loadOrigins({ silent: true });
		} finally {
			revokingRef.current = false;
			if (isMountedRef.current) {
				setRevokingOrigin(null);
				setPendingRevokeOrigin(null);
			}
		}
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
					{BUILTIN_ATS_PORTALS.map((portal) => {
						const chipId = `portal:${portal.platform}`;
						return (
							<Popover
								key={portal.platform}
								open={openChipId === chipId}
								onOpenChange={(open) => setOpenChipId(open ? chipId : null)}
								align="start"
								className="max-w-full"
								panelClassName="w-64 max-w-[calc(100vw-2rem)]"
								trigger={(triggerProps) => (
									<button
										{...triggerProps}
										type="button"
										className="inline-flex max-w-full min-h-6 items-center rounded-[var(--radius-full)] text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
									>
										<Badge variant="primary" wrap className="hover:brightness-95">
											{portal.label} ({portal.hosts.join(", ")})
										</Badge>
									</button>
								)}
							>
								<p className="text-xs font-semibold text-ink">{portal.label} match patterns</p>
								<ul className="mt-1.5 space-y-1">
									{portal.patterns.map((pattern) => (
										<li
											key={pattern}
											className="rounded-[var(--radius-sm)] bg-subtle px-2 py-1 font-mono text-[11px] text-ink-secondary [overflow-wrap:anywhere]"
										>
											{pattern}
										</li>
									))}
								</ul>
							</Popover>
						);
					})}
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
					{REQUIRED_AI_ORIGINS.map((origin) => {
						const chipId = `ai:${origin.id}`;
						return (
							<Popover
								key={origin.id}
								open={openChipId === chipId}
								onOpenChange={(open) => setOpenChipId(open ? chipId : null)}
								align="start"
								className="max-w-full"
								panelClassName="w-64 max-w-[calc(100vw-2rem)]"
								trigger={(triggerProps) => (
									<button
										{...triggerProps}
										type="button"
										className="inline-flex max-w-full min-h-6 items-center rounded-[var(--radius-full)] text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
									>
										<Badge variant="neutral" wrap className="hover:brightness-95">
											{origin.label}
										</Badge>
									</button>
								)}
							>
								<p className="text-xs font-semibold text-ink">{origin.label} match pattern</p>
								<p className="mt-1.5 rounded-[var(--radius-sm)] bg-subtle px-2 py-1 font-mono text-[11px] text-ink-secondary [overflow-wrap:anywhere]">
									{origin.pattern}
								</p>
							</Popover>
						);
					})}
				</div>
			</Card>

			{loading ? (
				<Card header={<h2 className="text-sm font-semibold text-ink">Granted Custom Domains</h2>}>
					{/* biome-ignore lint/a11y/useSemanticElements: explicit role="status" loading skeleton for assistive technologies */}
					<div
						role="status"
						aria-label="Loading granted custom sites"
						className="divide-y divide-border"
					>
						<span className="sr-only">Loading granted custom sites...</span>
						{["site-1", "site-2", "site-3"].map((id, idx) => (
							<div
								key={id}
								className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0 animate-pulse"
							>
								<div
									className={`h-4 rounded-[var(--radius-sm)] bg-subtle ${
										idx === 0 ? "w-56" : idx === 1 ? "w-44" : "w-64"
									} max-w-[70%]`}
								/>
								<div className="h-7 w-20 rounded-[var(--radius-md)] bg-subtle" />
							</div>
						))}
					</div>
				</Card>
			) : loadError ? (
				<div
					role="alert"
					className="rounded-[var(--radius-lg)] border border-[var(--color-danger-border)] bg-[var(--color-danger-soft)] p-5 shadow-[var(--shadow-sm)]"
				>
					<div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
						<div className="flex items-start gap-3">
							<TriangleAlert
								className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-danger)]"
								aria-hidden="true"
							/>
							<div className="space-y-1">
								<h2 className="text-sm font-semibold text-ink">
									Couldn&apos;t load granted custom sites
								</h2>
								<p className="text-xs text-ink-secondary">{loadError}</p>
							</div>
						</div>
						<Button
							variant="primary"
							size="sm"
							leftIcon={<RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}
							onClick={() => {
								void loadOrigins();
							}}
							className="shrink-0 self-start"
						>
							Retry
						</Button>
					</div>
				</div>
			) : origins.length === 0 ? (
				<EmptyState
					icon={<Globe className="h-5 w-5" />}
					title="No custom sites granted yet"
					description="When visiting a custom company career page, click 'Allow This Site & Scan' in the Side Panel to grant access."
				/>
			) : (
				<Card header={<h2 className="text-sm font-semibold text-ink">Granted Custom Domains</h2>}>
					<div className="divide-y divide-border">
						{origins.map((origin) => {
							const isRevokingThisOrigin = revokingOrigin === origin;
							return (
								<div
									key={origin}
									className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
								>
									<span className="font-mono text-xs text-ink truncate">{origin}</span>
									<Button
										variant="ghost"
										size="sm"
										disabled={revokingOrigin !== null}
										aria-label={`Revoke access for ${origin}`}
										leftIcon={
											isRevokingThisOrigin ? (
												<LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
											) : (
												<Trash2 className="h-3.5 w-3.5" />
											)
										}
										onClick={() => {
											if (!revokingRef.current) {
												setPendingRevokeOrigin(origin);
											}
										}}
									>
										{isRevokingThisOrigin ? "Revoking..." : "Revoke"}
									</Button>
								</div>
							);
						})}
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
				busy={revokingOrigin !== null}
				busyLabel="Revoking..."
				onConfirm={() => {
					if (pendingRevokeOrigin) {
						void handleRevoke(pendingRevokeOrigin);
					}
				}}
				onCancel={() => {
					if (!revokingRef.current) {
						setPendingRevokeOrigin(null);
					}
				}}
			/>
		</div>
	);
}

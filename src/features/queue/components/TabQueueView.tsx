import { ExternalLink, ListChecks, Pause, Play, Plus, RotateCw, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { ConfirmDialog, EmptyState, PageHeader, StatusPill } from "../../../components/common";
import { Badge, type BadgeVariant, Button, Card, Textarea, Toast } from "../../../components/ui";
import {
	type QueueItem,
	type QueueItemStatus,
	type QueueState,
	QueueStateSchema,
} from "../../../core/schema";
import { STORAGE_KEYS, localStore } from "../../../core/storage";

export interface TabQueueViewProps {
	queueState?: QueueState;
	onQueueChange?: (next: QueueState) => void;
	onStart?: () => Promise<void> | void;
	onPause?: () => Promise<void> | void;
	onResume?: () => Promise<void> | void;
	onClear?: () => Promise<void> | void;
	onOpenTab?: (item: QueueItem) => Promise<void> | void;
}

const QUEUE_BADGE_CONFIG: Partial<
	Record<QueueItemStatus, { label: string; variant: BadgeVariant }>
> = {
	pending: { label: "Pending", variant: "neutral" },
	opening: { label: "Opening", variant: "primary" },
	filling: { label: "Filling", variant: "primary" },
	skipped: { label: "Skipped", variant: "neutral" },
	failed: { label: "Error", variant: "danger" },
};

function QueueStatusBadge({ status }: { status: QueueItemStatus }) {
	if (status === "filled") return <StatusPill status="filled" />;
	if (status === "submitted") return <StatusPill status="submitted" />;
	if (status === "needs_user_check") return <StatusPill status="needs_check" />;

	const cfg = QUEUE_BADGE_CONFIG[status] ?? { label: status, variant: "neutral" as BadgeVariant };
	return <Badge variant={cfg.variant}>{cfg.label}</Badge>;
}

function parseUrls(raw: string): string[] {
	const seen = new Set<string>();
	const valid: string[] = [];
	for (const line of raw.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		try {
			const parsed = new URL(trimmed);
			if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
			const href = parsed.href;
			if (!seen.has(href)) {
				seen.add(href);
				valid.push(href);
			}
		} catch {
			// Skip invalid lines
		}
	}
	return valid;
}

function formatUrlLabel(item: QueueItem): string {
	if (item.company && item.role) return `${item.company} — ${item.role}`;
	if (item.role) return item.role;
	if (item.company) return item.company;
	try {
		const parsed = new URL(item.url);
		return `${parsed.hostname}${parsed.pathname === "/" ? "" : parsed.pathname}`;
	} catch {
		return item.url;
	}
}

async function sendQueueMessage(
	type: string,
	payload?: Record<string, unknown>,
): Promise<QueueState | null> {
	if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return null;
	try {
		const response = (await chrome.runtime.sendMessage({ type, ...payload })) as
			| { ok?: boolean; state?: unknown }
			| undefined;
		if (response?.ok && response.state) {
			const parsed = QueueStateSchema.safeParse(response.state);
			if (parsed.success) {
				return parsed.data;
			}
		}
	} catch {
		// Background listener may not be active in standalone preview
	}
	return null;
}

export function TabQueueView({
	queueState: controlledState,
	onQueueChange,
	onStart,
	onPause,
	onResume,
	onClear,
	onOpenTab,
}: TabQueueViewProps) {
	const [internalState, setInternalState] = useState<QueueState>(() => QueueStateSchema.parse({}));
	const [urlInput, setUrlInput] = useState("");
	const [confirmClearOpen, setConfirmClearOpen] = useState(false);
	const [toast, setToast] = useState<{ message: string; variant: "success" | "warning" } | null>(
		null,
	);

	const state = controlledState ?? internalState;

	useEffect(() => {
		if (controlledState) return;
		let active = true;
		const loadState = async () => {
			const fromBg = await sendQueueMessage("QUEUE_GET_STATE");
			if (fromBg) {
				if (active) setInternalState(fromBg);
				return;
			}
			const loaded = await localStore.getQueueState();
			if (active) setInternalState(loaded);
		};
		void loadState();
		if (typeof chrome === "undefined" || !chrome.storage?.onChanged) {
			return () => {
				active = false;
			};
		}
		const listener = (changes: Record<string, chrome.storage.StorageChange>, areaName?: string) => {
			if (areaName && areaName !== "local") return;
			const change = changes[STORAGE_KEYS.queueState];
			if (!change) return;
			if (change.newValue !== undefined) {
				const parsed = QueueStateSchema.safeParse(change.newValue);
				if (parsed.success && active) {
					setInternalState(parsed.data);
					return;
				}
			}
			void loadState();
		};
		chrome.storage.onChanged.addListener(listener);
		return () => {
			active = false;
			chrome.storage.onChanged.removeListener(listener);
		};
	}, [controlledState]);

	const applyState = (next: QueueState) => {
		if (!controlledState) setInternalState(next);
		onQueueChange?.(next);
	};

	const handleAddUrls = async () => {
		const urls = parseUrls(urlInput);
		if (urls.length === 0) {
			setToast({ message: "Paste at least one valid http(s) URL.", variant: "warning" });
			return;
		}

		const updated = await sendQueueMessage("QUEUE_ADD_URLS", { urls });
		if (updated) {
			const addedCount = Math.max(0, updated.items.length - state.items.length);
			applyState(updated);
			if (addedCount === 0) {
				setToast({ message: "All pasted URLs are already in the queue.", variant: "warning" });
				return;
			}
			setUrlInput("");
			setToast({
				message: `Added ${addedCount} ${addedCount === 1 ? "job" : "jobs"} to queue.`,
				variant: "success",
			});
			return;
		}

		if (controlledState && onQueueChange) {
			const existingUrls = new Set(state.items.map((item) => item.url));
			const now = new Date().toISOString();
			const newItems: QueueItem[] = urls
				.filter((url) => !existingUrls.has(url))
				.map((url) => ({
					id: crypto.randomUUID(),
					url,
					canonicalUrl: url,
					company: "",
					role: "",
					atsPlatform: "custom",
					tabId: null,
					status: "pending",
					reason: "",
					updatedAt: now,
				}));
			if (newItems.length === 0) {
				setToast({ message: "All pasted URLs are already in the queue.", variant: "warning" });
				return;
			}
			onQueueChange({
				...state,
				items: [...state.items, ...newItems],
				status: state.status === "completed" ? "idle" : state.status,
			});
			setUrlInput("");
			setToast({
				message: `Added ${newItems.length} ${newItems.length === 1 ? "job" : "jobs"} to queue.`,
				variant: "success",
			});
		}
	};

	const handleStart = async () => {
		if (onStart) {
			await onStart();
			return;
		}
		const updated = await sendQueueMessage("QUEUE_START");
		if (updated) applyState(updated);
	};

	const handlePause = async () => {
		if (onPause) {
			await onPause();
			return;
		}
		const updated = await sendQueueMessage("QUEUE_PAUSE");
		if (updated) applyState(updated);
	};

	const handleResume = async () => {
		if (onResume) {
			await onResume();
			return;
		}
		const updated = await sendQueueMessage("QUEUE_RESUME");
		if (updated) applyState(updated);
	};

	const handleClear = async () => {
		if (onClear) {
			await onClear();
			return;
		}
		const updated = await sendQueueMessage("QUEUE_CLEAR");
		if (updated) {
			applyState(updated);
			setToast({ message: "Queue cleared.", variant: "success" });
		}
	};

	const handleConfirmClear = async () => {
		setConfirmClearOpen(false);
		await handleClear();
	};

	const handleRemoveItem = async (id: string) => {
		const updated = await sendQueueMessage("QUEUE_REMOVE_ITEM", { itemId: id });
		if (updated) {
			applyState(updated);
			return;
		}
		if (controlledState && onQueueChange) {
			onQueueChange({
				...state,
				items: state.items.filter((item) => item.id !== id),
			});
		}
	};

	const handleOpenTab = async (item: QueueItem) => {
		if (onOpenTab) {
			await onOpenTab(item);
			return;
		}
		if (typeof chrome !== "undefined" && chrome.tabs) {
			if (item.tabId !== null) {
				try {
					await chrome.tabs.update(item.tabId, { active: true });
					return;
				} catch {
					// Tab may have been closed; fall through to create
				}
			}
			await chrome.tabs.create({ url: item.url, active: true });
			return;
		}
		window.open(item.url, "_blank", "noopener,noreferrer");
	};

	const pendingCount = state.items.filter((item) => item.status === "pending").length;
	const hasItems = state.items.length > 0;

	return (
		<div className="space-y-5">
			<PageHeader
				title="Tab Queue"
				subtitle="Paste job application URLs to open and fill sequentially, pausing for your review."
				actions={
					<Badge variant={state.status === "running" ? "primary" : "neutral"}>
						{state.status.toUpperCase()}
					</Badge>
				}
			/>

			{toast ? (
				<Toast message={toast.message} variant={toast.variant} onDismiss={() => setToast(null)} />
			) : null}

			<Card header={<h2 className="text-sm font-semibold text-ink">Add Job URLs</h2>}>
				<div className="space-y-3">
					<Textarea
						label="Job URLs (one per line)"
						className="font-mono"
						rows={4}
						placeholder={
							"https://job-boards.greenhouse.io/acme/jobs/12345\nhttps://jobs.lever.co/example/67890"
						}
						value={urlInput}
						onChange={(e) => setUrlInput(e.target.value)}
					/>
					<div className="flex flex-wrap items-center justify-between gap-2">
						<span className="text-xs text-ink-muted">
							Invalid lines and duplicate URLs are skipped automatically.
						</span>
						<Button
							type="button"
							variant="primary"
							size="sm"
							leftIcon={<Plus className="h-3.5 w-3.5" />}
							onClick={() => void handleAddUrls()}
						>
							Add to Queue
						</Button>
					</div>
				</div>
			</Card>

			<Card
				header={
					<div className="flex flex-wrap items-center justify-between gap-2">
						<h2 className="text-sm font-semibold text-ink">
							Queue ({state.items.length} {state.items.length === 1 ? "item" : "items"})
						</h2>
						<div className="flex flex-wrap items-center gap-2">
							{state.status === "running" ? (
								<Button
									type="button"
									variant="secondary"
									size="sm"
									leftIcon={<Pause className="h-3.5 w-3.5" />}
									onClick={() => void handlePause()}
								>
									Pause
								</Button>
							) : state.status === "paused" ? (
								<Button
									type="button"
									variant="primary"
									size="sm"
									leftIcon={<RotateCw className="h-3.5 w-3.5" />}
									onClick={() => void handleResume()}
								>
									Resume
								</Button>
							) : (
								<Button
									type="button"
									variant="primary"
									size="sm"
									disabled={pendingCount === 0}
									leftIcon={<Play className="h-3.5 w-3.5" />}
									onClick={() => void handleStart()}
								>
									Start
								</Button>
							)}
							<Button
								type="button"
								variant="ghost"
								size="sm"
								disabled={!hasItems}
								leftIcon={<Trash2 className="h-3.5 w-3.5" />}
								onClick={() => setConfirmClearOpen(true)}
							>
								Clear
							</Button>
						</div>
					</div>
				}
			>
				{!hasItems ? (
					<EmptyState
						icon={<ListChecks className="h-5 w-5" />}
						title="No jobs queued yet"
						description="Paste one or more ATS job URLs above to start a guided tab queue."
					/>
				) : (
					<ul className="divide-y divide-border" aria-live="polite">
						{state.items.map((item) => (
							<li
								key={item.id}
								className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
							>
								<div className="min-w-0 flex-1 space-y-0.5">
									<div className="flex flex-wrap items-center gap-2">
										<span className="truncate text-sm font-medium text-ink">
											{formatUrlLabel(item)}
										</span>
										<QueueStatusBadge status={item.status} />
									</div>
									<p className="truncate font-mono text-[11px] text-ink-muted">{item.url}</p>
									{item.reason ? (
										<p className="text-xs text-[var(--color-warning)]">{item.reason}</p>
									) : null}
								</div>
								<div className="flex shrink-0 items-center gap-1.5">
									<Button
										type="button"
										variant="secondary"
										size="sm"
										leftIcon={<ExternalLink className="h-3.5 w-3.5" />}
										onClick={() => void handleOpenTab(item)}
									>
										Open Tab
									</Button>
									<Button
										type="button"
										variant="ghost"
										size="sm"
										aria-label={`Remove ${formatUrlLabel(item)} from queue`}
										onClick={() => void handleRemoveItem(item.id)}
									>
										<X className="h-3.5 w-3.5" />
									</Button>
								</div>
							</li>
						))}
					</ul>
				)}
			</Card>

			<ConfirmDialog
				open={confirmClearOpen && hasItems}
				title="Clear Tab Queue?"
				message={`Remove all ${state.items.length} queued ${state.items.length === 1 ? "item" : "items"} from the Tab Queue? This action cannot be undone.`}
				confirmLabel="Clear Queue"
				onConfirm={() => void handleConfirmClear()}
				onCancel={() => setConfirmClearOpen(false)}
			/>
		</div>
	);
}

import {
	Check,
	CircleAlert,
	ExternalLink,
	ListChecks,
	Pause,
	Play,
	Plus,
	RotateCw,
	SkipForward,
	Trash2,
	X,
} from "lucide-react";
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

interface ParsedUrlBatch {
	urls: string[];
	invalidCount: number;
	duplicateCount: number;
}

interface QueueMessageResult {
	ok: boolean;
	state: QueueState | null;
	error?: string;
}

function parseUrls(raw: string): ParsedUrlBatch {
	const seen = new Set<string>();
	const urls: string[] = [];
	let invalidCount = 0;
	let duplicateCount = 0;
	for (const line of raw.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		try {
			const parsed = new URL(trimmed);
			if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
				invalidCount += 1;
				continue;
			}
			const href = parsed.href;
			if (seen.has(href)) {
				duplicateCount += 1;
				continue;
			}
			seen.add(href);
			urls.push(href);
		} catch {
			invalidCount += 1;
		}
	}
	return { urls, invalidCount, duplicateCount };
}

function formatAddUrlsSummary(
	addedCount: number,
	invalidCount: number,
	duplicateCount: number,
): string {
	const skippedParts: string[] = [];
	if (invalidCount > 0) {
		skippedParts.push(`${invalidCount} invalid ${invalidCount === 1 ? "line" : "lines"}`);
	}
	if (duplicateCount > 0) {
		skippedParts.push(`${duplicateCount} ${duplicateCount === 1 ? "duplicate" : "duplicates"}`);
	}
	if (addedCount === 0) {
		if (skippedParts.length > 0) {
			return `No new jobs added. Skipped ${skippedParts.join(" and ")}.`;
		}
		return "All pasted URLs are already in the queue.";
	}
	if (skippedParts.length > 0) {
		return `Added ${addedCount} ${addedCount === 1 ? "job" : "jobs"}. Skipped ${skippedParts.join(" and ")}.`;
	}
	return `Added ${addedCount} ${addedCount === 1 ? "job" : "jobs"} to queue.`;
}

function sanitizeQueueError(rawError: unknown, fallback: string): string {
	if (typeof rawError !== "string") return fallback;
	const firstLine = rawError.split(/\r?\n/)[0]?.trim() ?? "";
	if (!firstLine || firstLine.length > 160) return fallback;
	if (/needs_user_check|Error:|TypeError:|ReferenceError:|chrome-extension:\/\//i.test(firstLine)) {
		return fallback;
	}
	return firstLine;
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
	payload: Record<string, unknown> | undefined,
	fallbackError: string,
): Promise<QueueMessageResult> {
	if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
		return { ok: false, state: null, error: fallbackError };
	}
	try {
		const response = (await chrome.runtime.sendMessage({ type, ...payload })) as
			| { ok?: boolean; state?: unknown; error?: string }
			| undefined;
		if (response?.ok && response.state) {
			const parsed = QueueStateSchema.safeParse(response.state);
			if (parsed.success) {
				return { ok: true, state: parsed.data };
			}
			return { ok: false, state: null, error: fallbackError };
		}
		return {
			ok: false,
			state: null,
			error: sanitizeQueueError(response?.error, fallbackError),
		};
	} catch (err) {
		return {
			ok: false,
			state: null,
			error: sanitizeQueueError(err instanceof Error ? err.message : undefined, fallbackError),
		};
	}
}

export function TabQueueView() {
	const [initialLoading, setInitialLoading] = useState(true);
	const [state, setState] = useState<QueueState>(() => QueueStateSchema.parse({}));
	const [urlInput, setUrlInput] = useState("");
	const [confirmClearOpen, setConfirmClearOpen] = useState(false);
	const [toast, setToast] = useState<{ message: string; variant: "success" | "warning" } | null>(
		null,
	);
	const [errorBanner, setErrorBanner] = useState<{
		message: string;
		retry: () => Promise<void>;
	} | null>(null);

	useEffect(() => {
		let active = true;
		const loadState = async () => {
			try {
				const fromBg = await sendQueueMessage(
					"QUEUE_GET_STATE",
					undefined,
					"Could not load the tab queue from the background worker.",
				);
				if (fromBg.ok && fromBg.state) {
					if (active) setState(fromBg.state);
					return;
				}
				const loaded = await localStore.getQueueState();
				if (active) setState(loaded);
			} finally {
				if (active) setInitialLoading(false);
			}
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
					setState(parsed.data);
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
	}, []);

	const handleAddUrls = async () => {
		const { urls, invalidCount, duplicateCount } = parseUrls(urlInput);
		if (urls.length === 0) {
			setToast({
				message:
					invalidCount > 0
						? `No valid http(s) URLs found. Skipped ${invalidCount} invalid ${invalidCount === 1 ? "line" : "lines"}.`
						: "Paste at least one valid http(s) URL.",
				variant: "warning",
			});
			return;
		}

		const result = await sendQueueMessage(
			"QUEUE_ADD_URLS",
			{ urls },
			"Could not reach the background worker to add URLs to the queue.",
		);
		if (result.ok && result.state) {
			const addedCount = Math.max(0, result.state.items.length - state.items.length);
			const alreadyQueuedDuplicates = Math.max(0, urls.length - addedCount);
			const totalDuplicates = duplicateCount + alreadyQueuedDuplicates;
			setErrorBanner(null);
			setState(result.state);
			if (addedCount === 0) {
				setToast({
					message: formatAddUrlsSummary(0, invalidCount, totalDuplicates),
					variant: "warning",
				});
				return;
			}
			setUrlInput("");
			setToast({
				message: formatAddUrlsSummary(addedCount, invalidCount, totalDuplicates),
				variant: "success",
			});
			return;
		}

		setErrorBanner({
			message: result.error ?? "Could not reach the background worker to add URLs to the queue.",
			retry: handleAddUrls,
		});
	};

	const handleStart = async () => {
		const result = await sendQueueMessage(
			"QUEUE_START",
			undefined,
			"Could not reach the background worker to start the queue.",
		);
		if (result.ok && result.state) {
			setErrorBanner(null);
			setState(result.state);
			return;
		}
		setErrorBanner({
			message: result.error ?? "Could not reach the background worker to start the queue.",
			retry: handleStart,
		});
	};

	const handlePause = async () => {
		const result = await sendQueueMessage(
			"QUEUE_PAUSE",
			undefined,
			"Could not reach the background worker to pause the queue.",
		);
		if (result.ok && result.state) {
			setErrorBanner(null);
			setState(result.state);
			return;
		}
		setErrorBanner({
			message: result.error ?? "Could not reach the background worker to pause the queue.",
			retry: handlePause,
		});
	};

	const handleResume = async () => {
		const result = await sendQueueMessage(
			"QUEUE_RESUME",
			undefined,
			"Could not reach the background worker to resume the queue.",
		);
		if (result.ok && result.state) {
			setErrorBanner(null);
			setState(result.state);
			return;
		}
		setErrorBanner({
			message: result.error ?? "Could not reach the background worker to resume the queue.",
			retry: handleResume,
		});
	};

	const handleClear = async () => {
		const result = await sendQueueMessage(
			"QUEUE_CLEAR",
			undefined,
			"Could not reach the background worker to clear the queue.",
		);
		if (result.ok && result.state) {
			setErrorBanner(null);
			setState(result.state);
			setToast({ message: "Queue cleared.", variant: "success" });
			return;
		}
		setErrorBanner({
			message: result.error ?? "Could not reach the background worker to clear the queue.",
			retry: handleClear,
		});
	};

	const handleRetryItem = async (id: string) => {
		const result = await sendQueueMessage(
			"QUEUE_RETRY_ITEM",
			{ itemId: id },
			"Could not reach the background worker to retry this queue item.",
		);
		if (result.ok && result.state) {
			setErrorBanner(null);
			setState(result.state);
			return;
		}
		setErrorBanner({
			message: result.error ?? "Could not reach the background worker to retry this queue item.",
			retry: () => handleRetryItem(id),
		});
	};

	const handleSkipItem = async (id: string) => {
		const result = await sendQueueMessage(
			"QUEUE_SKIP_ITEM",
			{ itemId: id },
			"Could not reach the background worker to skip this queue item.",
		);
		if (result.ok && result.state) {
			setErrorBanner(null);
			setState(result.state);
			return;
		}
		setErrorBanner({
			message: result.error ?? "Could not reach the background worker to skip this queue item.",
			retry: () => handleSkipItem(id),
		});
	};

	const handleMarkSubmitted = async (id: string) => {
		const result = await sendQueueMessage(
			"QUEUE_MARK_SUBMITTED",
			{ itemId: id },
			"Could not reach the background worker to mark this queue item done.",
		);
		if (result.ok && result.state) {
			setErrorBanner(null);
			setState(result.state);
			return;
		}
		setErrorBanner({
			message:
				result.error ?? "Could not reach the background worker to mark this queue item done.",
			retry: () => handleMarkSubmitted(id),
		});
	};

	const handleConfirmClear = async () => {
		setConfirmClearOpen(false);
		await handleClear();
	};

	const handleRemoveItem = async (id: string) => {
		const result = await sendQueueMessage(
			"QUEUE_REMOVE_ITEM",
			{ itemId: id },
			"Could not reach the background worker to remove this queue item.",
		);
		if (result.ok && result.state) {
			setErrorBanner(null);
			setState(result.state);
			return;
		}
		setErrorBanner({
			message: result.error ?? "Could not reach the background worker to remove this queue item.",
			retry: () => handleRemoveItem(id),
		});
	};

	const handleOpenTab = async (item: QueueItem) => {
		if (typeof chrome !== "undefined" && typeof chrome.runtime?.sendMessage === "function") {
			const result = await sendQueueMessage(
				"QUEUE_OPEN_ITEM_TAB",
				{ itemId: item.id },
				"Could not reach the background worker to open this job tab.",
			);
			if (result.ok && result.state) {
				setErrorBanner(null);
				setState(result.state);
				return;
			}
			setErrorBanner({
				message: result.error ?? "Could not reach the background worker to open this job tab.",
				retry: () => handleOpenTab(item),
			});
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

			{errorBanner ? (
				<div
					role="alert"
					aria-live="assertive"
					className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] border border-[var(--color-danger-border)] bg-[var(--color-danger-soft)] px-4 py-3 text-xs text-[var(--color-danger)]"
				>
					<div className="flex min-w-0 flex-1 items-center gap-2.5">
						<CircleAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
						<p className="min-w-0 flex-1 break-words font-medium">{errorBanner.message}</p>
					</div>
					<div className="flex shrink-0 items-center gap-2">
						<Button
							type="button"
							variant="secondary"
							size="sm"
							onClick={() => void errorBanner.retry()}
						>
							Retry
						</Button>
						<button
							type="button"
							aria-label="Dismiss error"
							onClick={() => setErrorBanner(null)}
							className="inline-flex min-h-7 min-w-7 items-center justify-center rounded-[var(--radius-sm)] p-1 text-[var(--color-danger)] hover:opacity-75 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
						>
							<X className="h-3.5 w-3.5" aria-hidden="true" />
						</button>
					</div>
				</div>
			) : null}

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
							{initialLoading
								? "Queue"
								: `Queue (${state.items.length} ${state.items.length === 1 ? "item" : "items"})`}
						</h2>
						<div className="flex flex-wrap items-center gap-2">
							{state.status === "running" ? (
								<Button
									type="button"
									variant="secondary"
									size="sm"
									disabled={initialLoading}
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
									disabled={initialLoading}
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
									disabled={initialLoading || pendingCount === 0}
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
								disabled={initialLoading || !hasItems}
								leftIcon={<Trash2 className="h-3.5 w-3.5" />}
								onClick={() => setConfirmClearOpen(true)}
							>
								Clear
							</Button>
						</div>
					</div>
				}
			>
				{initialLoading ? (
					// biome-ignore lint/a11y/useSemanticElements: explicit role="status" loading skeleton for assistive technologies
					<div role="status" aria-label="Loading queued jobs" className="divide-y divide-border">
						<span className="sr-only">Loading queued jobs...</span>
						{["queue-row-1", "queue-row-2", "queue-row-3"].map((id, idx) => (
							<div
								key={id}
								className="flex min-h-[60px] flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0 animate-pulse"
							>
								<div className="min-w-0 flex-1 space-y-2">
									<div className="flex items-center gap-2">
										<div
											className={`h-4 rounded-[var(--radius-sm)] bg-subtle ${
												idx === 0 ? "w-44" : idx === 1 ? "w-52" : "w-36"
											}`}
										/>
										<div className="h-5 w-16 rounded-[var(--radius-full)] bg-subtle" />
									</div>
									<div className="h-3 w-3/4 max-w-md rounded-[var(--radius-sm)] bg-subtle" />
								</div>
								<div className="flex shrink-0 items-center gap-1.5">
									<div className="h-7 w-20 rounded-[var(--radius-md)] bg-subtle" />
									<div className="h-7 w-16 rounded-[var(--radius-md)] bg-subtle" />
								</div>
							</div>
						))}
					</div>
				) : !hasItems ? (
					<EmptyState
						icon={<ListChecks className="h-5 w-5" />}
						title="No jobs queued yet"
						description="Paste one or more ATS job URLs above to start a guided tab queue."
					/>
				) : (
					<ul className="divide-y divide-border" aria-live="polite">
						{state.items.map((item) => {
							const showRetry =
								item.status === "needs_user_check" ||
								item.status === "failed" ||
								item.status === "skipped";
							const showSkip = item.status === "needs_user_check" || item.status === "failed";
							const showMarkDone =
								item.status === "needs_user_check" ||
								item.status === "failed" ||
								item.status === "filled";
							return (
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
											<p
												className={
													item.status === "failed"
														? "text-xs text-[var(--color-danger)]"
														: "text-xs text-[var(--color-warning)]"
												}
											>
												{item.reason}
											</p>
										) : null}
									</div>
									<div className="flex shrink-0 flex-wrap items-center gap-1.5">
										{showRetry ? (
											<Button
												type="button"
												variant="secondary"
												size="sm"
												leftIcon={<RotateCw className="h-3.5 w-3.5" />}
												onClick={() => void handleRetryItem(item.id)}
											>
												Retry
											</Button>
										) : null}
										{showSkip ? (
											<Button
												type="button"
												variant="secondary"
												size="sm"
												leftIcon={<SkipForward className="h-3.5 w-3.5" />}
												onClick={() => void handleSkipItem(item.id)}
											>
												Skip
											</Button>
										) : null}
										{showMarkDone ? (
											<Button
												type="button"
												variant="secondary"
												size="sm"
												leftIcon={<Check className="h-3.5 w-3.5" />}
												onClick={() => void handleMarkSubmitted(item.id)}
											>
												Mark Done
											</Button>
										) : null}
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
							);
						})}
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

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
	TriangleAlert,
	X,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ConfirmDialog, EmptyState, PageHeader, StatusPill } from "../../../components/common";
import {
	Badge,
	type BadgeVariant,
	Button,
	Card,
	Textarea,
	Toast,
	type ToastAction,
	type ToastVariant,
} from "../../../components/ui";
import {
	type QueuePreflightBlockerKind,
	type QueueRetryOutcome,
	evaluateQueueStartPreflight,
} from "../../../core/queue";
import {
	type CandidateProfile,
	CandidateProfileSchema,
	type ExtensionSettings,
	ExtensionSettingsSchema,
	type QueueItem,
	type QueueItemStatus,
	type QueueState,
	QueueStateSchema,
} from "../../../core/schema";
import { STORAGE_KEYS, localStore, syncStorageChange } from "../../../core/storage";

const QUEUE_STATUS_CONFIG: Record<QueueState["status"], { label: string; variant: BadgeVariant }> =
	{
		idle: { label: "Ready", variant: "neutral" },
		running: { label: "Running", variant: "primary" },
		paused: { label: "Paused", variant: "neutral" },
		completed: { label: "Finished", variant: "success" },
	};

const QUEUE_BADGE_CONFIG: Partial<
	Record<QueueItemStatus, { label: string; variant: BadgeVariant }>
> = {
	pending: { label: "Pending", variant: "neutral" },
	opening: { label: "Opening", variant: "primary" },
	filling: { label: "Filling", variant: "primary" },
	skipped: { label: "Skipped", variant: "neutral" },
	failed: { label: "Error", variant: "danger" },
};

const DEFAULT_ROW_REASON_FALLBACK =
	"Could not start autofill on this tab. Open the tab to review or retry.";

const UNSAFE_ERROR_PATTERN =
	/needs_user_check|Error:|TypeError:|ReferenceError:|SyntaxError:|RangeError:|DOMException|chrome-extension:\/\/|chrome:\/\/|Could not establish connection|Receiving end does not exist|Extension context invalidated|The message port closed|No tab with id|Cannot access|background worker|service worker|\bQUEUE_[A-Z_]+\b|\bFILL_FRAME\b|\bat\s+\S+\s+\(/i;

type QueuePendingAction = "add" | "start" | "pause" | "resume" | "clear" | "restore" | null;
type RowPendingAction = "retry" | "skip" | "mark_done" | "open" | "remove";

interface RemovedQueueItemSnapshot {
	url: string;
	company?: string;
	role?: string;
	atsPlatform?: QueueItem["atsPlatform"];
	label: string;
}

interface QueueToastState {
	message: string;
	variant: ToastVariant;
	action?: ToastAction;
	durationMs?: number;
}

type QueueMutationOptions = {
	type: string;
	payload?: Record<string, unknown>;
	fallbackError: string;
	retry: () => Promise<void>;
} & (
	| { successToast: QueueToastState; onSuccess?: never }
	| { onSuccess: (nextState: QueueState, result: QueueMessageResult) => void; successToast?: never }
);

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
	outcome?: QueueRetryOutcome;
	blocked?: boolean;
	blocker?: QueuePreflightBlockerKind | null;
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
		return "All pasted job links are already in the queue.";
	}
	if (skippedParts.length > 0) {
		return `Added ${addedCount} ${addedCount === 1 ? "job" : "jobs"}. Skipped ${skippedParts.join(" and ")}.`;
	}
	return `Added ${addedCount} ${addedCount === 1 ? "job" : "jobs"} to queue.`;
}

function sanitizeQueueError(rawError: unknown, fallback: string): string {
	if (typeof rawError !== "string") return fallback;
	const firstLine = rawError.split(/\r?\n/)[0]?.trim() ?? "";
	if (!firstLine || firstLine.length > 240) return fallback;
	if (UNSAFE_ERROR_PATTERN.test(firstLine)) {
		return fallback;
	}
	return firstLine;
}

function formatUrlLabel(item: QueueItem): string {
	const company = item.company?.trim();
	const role = item.role?.trim();
	if (company && role) return `${company} — ${role}`;
	if (role) return role;
	if (company) return company;
	try {
		const parsed = new URL(item.url);
		return `${parsed.hostname}${parsed.pathname === "/" ? "" : parsed.pathname}`;
	} catch {
		return item.url;
	}
}

function hasMetadataTitle(item: QueueItem): boolean {
	return Boolean(item.company?.trim() || item.role?.trim());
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
			| {
					ok?: boolean;
					state?: unknown;
					outcome?: QueueRetryOutcome;
					blocked?: boolean;
					blocker?: QueuePreflightBlockerKind | null;
					error?: string;
			  }
			| undefined;
		if (response?.ok && response.state) {
			const parsed = QueueStateSchema.safeParse(response.state);
			if (parsed.success) {
				return {
					ok: true,
					state: parsed.data,
					...(response.outcome ? { outcome: response.outcome } : {}),
					...(response.blocked ? { blocked: response.blocked } : {}),
					...(response.blocker !== undefined ? { blocker: response.blocker } : {}),
					...(response.error ? { error: response.error } : {}),
				};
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

export interface TabQueueViewProps {
	profile?: CandidateProfile;
	settings?: ExtensionSettings;
	onNavigate?: (section: "profile" | "settings") => void;
}

export function TabQueueView({
	profile: profileProp,
	settings: settingsProp,
	onNavigate,
}: TabQueueViewProps = {}) {
	const urlHelpId = useId();
	const [initialLoading, setInitialLoading] = useState(true);
	const [state, setState] = useState<QueueState>(() => QueueStateSchema.parse({}));
	const [loadedProfile, setLoadedProfile] = useState<CandidateProfile | null>(null);
	const [loadedSettings, setLoadedSettings] = useState<ExtensionSettings | null>(null);
	const [urlInput, setUrlInput] = useState("");
	const [confirmClearOpen, setConfirmClearOpen] = useState(false);
	const [clearError, setClearError] = useState<string | null>(null);
	const [pendingQueueAction, setPendingQueueAction] = useState<QueuePendingAction>(null);
	const [busyItems, setBusyItems] = useState<Record<string, RowPendingAction>>({});
	const [toast, setToast] = useState<QueueToastState | null>(null);
	const [errorBanner, setErrorBanner] = useState<{
		message: string;
		retry: () => Promise<void>;
	} | null>(null);

	const isMountedRef = useRef(true);
	const queueBusyRef = useRef(false);
	const busyItemsRef = useRef<Set<string>>(new Set());
	const hasExternalProfile = profileProp !== undefined;
	const hasExternalSettings = settingsProp !== undefined;
	const profile = profileProp ?? loadedProfile;
	const settings = settingsProp ?? loadedSettings;

	useEffect(() => {
		isMountedRef.current = true;
		let active = true;
		const loadQueueState = async () => {
			const fromBg = await sendQueueMessage(
				"QUEUE_GET_STATE",
				undefined,
				"Could not load the tab queue from PipoApply.",
			);
			if (fromBg.ok && fromBg.state) {
				if (active) setState(fromBg.state);
				return;
			}
			const loaded = await localStore.getQueueState();
			if (active) setState(loaded);
		};
		const loadProfileAndSettings = async () => {
			const [nextProfile, nextSettings] = await Promise.all([
				hasExternalProfile ? Promise.resolve(null) : localStore.getProfile(),
				hasExternalSettings ? Promise.resolve(null) : localStore.getSettings(),
			]);
			if (active) {
				if (!hasExternalProfile) setLoadedProfile(nextProfile);
				if (!hasExternalSettings) setLoadedSettings(nextSettings);
			}
		};
		const loadAll = async () => {
			try {
				await Promise.all([loadQueueState(), loadProfileAndSettings()]);
			} finally {
				if (active) setInitialLoading(false);
			}
		};
		void loadAll();
		if (typeof chrome === "undefined" || !chrome.storage?.onChanged) {
			return () => {
				active = false;
				isMountedRef.current = false;
			};
		}
		const listener = (changes: Record<string, chrome.storage.StorageChange>, areaName?: string) => {
			if (areaName && areaName !== "local") return;
			const isActive = () => active;
			syncStorageChange({
				change: changes[STORAGE_KEYS.queueState],
				schema: QueueStateSchema,
				isActive,
				onValue: setState,
				onFallback: loadQueueState,
			});
			syncStorageChange({
				change: hasExternalProfile ? undefined : changes[STORAGE_KEYS.profile],
				schema: CandidateProfileSchema,
				isActive,
				onValue: setLoadedProfile,
				loadFallback: () => localStore.getProfile(),
			});
			syncStorageChange({
				change: hasExternalSettings ? undefined : changes[STORAGE_KEYS.settings],
				schema: ExtensionSettingsSchema,
				isActive,
				onValue: setLoadedSettings,
				loadFallback: () => localStore.getSettings(),
			});
		};
		chrome.storage.onChanged.addListener(listener);
		return () => {
			active = false;
			isMountedRef.current = false;
			chrome.storage.onChanged.removeListener(listener);
		};
	}, [hasExternalProfile, hasExternalSettings]);

	async function runQueueAction<T = void>(
		action: Exclude<QueuePendingAction, null>,
		work: () => Promise<T>,
	): Promise<T | undefined> {
		if (queueBusyRef.current) return undefined;
		queueBusyRef.current = true;
		setPendingQueueAction(action);
		try {
			return await work();
		} finally {
			queueBusyRef.current = false;
			if (isMountedRef.current) {
				setPendingQueueAction(null);
			}
		}
	}

	const runItemAction = async (
		itemId: string,
		action: RowPendingAction,
		work: () => Promise<unknown>,
	) => {
		if (busyItemsRef.current.has(itemId)) return;
		busyItemsRef.current.add(itemId);
		setBusyItems((prev) => ({ ...prev, [itemId]: action }));
		try {
			await work();
		} finally {
			busyItemsRef.current.delete(itemId);
			if (isMountedRef.current) {
				setBusyItems((prev) => {
					if (!(itemId in prev)) return prev;
					const next = { ...prev };
					Reflect.deleteProperty(next, itemId);
					return next;
				});
			}
		}
	};

	const dispatchQueueMutation = async (
		options: QueueMutationOptions,
	): Promise<{ ok: true; state: QueueState } | { ok: false; error: string }> => {
		const result = await sendQueueMessage(options.type, options.payload, options.fallbackError);
		const errorMessage = result.error ?? options.fallbackError;
		if (!isMountedRef.current) {
			return result.ok && result.state
				? { ok: true, state: result.state }
				: { ok: false, error: errorMessage };
		}
		if (result.ok && result.state) {
			setErrorBanner(null);
			setState(result.state);
			if (options.onSuccess) {
				options.onSuccess(result.state, result);
			} else {
				setToast(options.successToast);
			}
			return { ok: true, state: result.state };
		}
		setErrorBanner({
			message: errorMessage,
			retry: options.retry,
		});
		return { ok: false, error: errorMessage };
	};

	const handleAddUrls = async () => {
		const { urls, invalidCount, duplicateCount } = parseUrls(urlInput);
		if (urls.length === 0) {
			setToast({
				message:
					invalidCount > 0
						? `No valid job links found. Skipped ${invalidCount} invalid ${invalidCount === 1 ? "line" : "lines"}.`
						: "Paste at least one valid job link.",
				variant: "warning",
			});
			return;
		}

		await runQueueAction("add", () =>
			dispatchQueueMutation({
				type: "QUEUE_ADD_URLS",
				payload: { urls },
				fallbackError: "Could not reach PipoApply to add job links to the queue.",
				retry: handleAddUrls,
				onSuccess: (nextState) => {
					const addedCount = Math.max(0, nextState.items.length - state.items.length);
					const alreadyQueuedDuplicates = Math.max(0, urls.length - addedCount);
					const totalDuplicates = duplicateCount + alreadyQueuedDuplicates;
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
				},
			}),
		);
	};

	const preflight = useMemo(
		() => evaluateQueueStartPreflight({ profile, settings }),
		[profile, settings],
	);

	const handlePreflightNavigate = (section: "profile" | "settings") => {
		if (onNavigate) {
			onNavigate(section);
			return;
		}
		if (typeof window !== "undefined") {
			window.location.hash = `#${section}`;
		}
	};

	const handleStart = async () => {
		if (!preflight.canStart) {
			return;
		}
		await runQueueAction("start", () =>
			dispatchQueueMutation({
				type: "QUEUE_START",
				fallbackError: "Could not reach PipoApply to start the queue.",
				retry: handleStart,
				successToast: { message: "Queue started.", variant: "success" },
			}),
		);
	};

	const handlePause = async () => {
		await runQueueAction("pause", () =>
			dispatchQueueMutation({
				type: "QUEUE_PAUSE",
				fallbackError: "Could not reach PipoApply to pause the queue.",
				retry: handlePause,
				successToast: { message: "Queue paused.", variant: "success" },
			}),
		);
	};

	const handleResume = async () => {
		if (!preflight.canStart) {
			return;
		}
		await runQueueAction("resume", () =>
			dispatchQueueMutation({
				type: "QUEUE_RESUME",
				fallbackError: "Could not reach PipoApply to resume the queue.",
				retry: handleResume,
				successToast: { message: "Queue resumed.", variant: "success" },
			}),
		);
	};

	const handleClear = async () => {
		return runQueueAction("clear", () =>
			dispatchQueueMutation({
				type: "QUEUE_CLEAR",
				fallbackError: "Could not reach PipoApply to clear the queue.",
				retry: async () => {
					await handleClear();
				},
				successToast: { message: "Queue cleared.", variant: "success" },
			}),
		);
	};

	const handleUndoRemove = async (snapshot: RemovedQueueItemSnapshot) => {
		await runQueueAction("restore", () => {
			const restorePayload: Record<string, unknown> = { url: snapshot.url };
			if (snapshot.company) restorePayload.company = snapshot.company;
			if (snapshot.role) restorePayload.role = snapshot.role;
			if (snapshot.atsPlatform) restorePayload.atsPlatform = snapshot.atsPlatform;

			return dispatchQueueMutation({
				type: "QUEUE_ADD_URLS",
				payload: { urls: [restorePayload] },
				fallbackError: "Could not reach PipoApply to restore this job to the queue.",
				retry: () => handleUndoRemove(snapshot),
				successToast: {
					message: `Restored ${snapshot.label} to queue.`,
					variant: "success",
				},
			});
		});
	};

	const handleRetryItem = async (item: QueueItem) => {
		const label = formatUrlLabel(item);
		await runItemAction(item.id, "retry", () =>
			dispatchQueueMutation({
				type: "QUEUE_RETRY_ITEM",
				payload: { itemId: item.id },
				fallbackError: "Could not reach PipoApply to retry this job.",
				retry: () => handleRetryItem(item),
				onSuccess: (nextState, result) => {
					const outcome: QueueRetryOutcome =
						result.outcome ??
						(nextState.status === "paused"
							? preflight.canStart
								? "requeued_paused"
								: "requeued_blocked"
							: nextState.status === "running"
								? "queued_running"
								: preflight.canStart
									? "started"
									: "requeued_blocked");

					if (outcome === "started" || outcome === "queued_running") {
						setToast({ message: `Retrying ${label}.`, variant: "success" });
						return;
					}
					if (outcome === "requeued_paused") {
						setToast({
							message: `Re-queued ${label}. Queue is paused.`,
							variant: "info",
							...(preflight.canStart
								? {
										action: {
											label: "Resume",
											onClick: () => {
												void handleResume();
											},
										},
									}
								: {}),
						});
						return;
					}
					const blockerReason = sanitizeQueueError(
						result.error ?? preflight.message,
						"Complete your profile or enable an autofill category before starting the queue.",
					);
					setToast({
						message: `Re-queued ${label}. ${blockerReason}`,
						variant: "warning",
						...(preflight.actionLabel && preflight.targetSection
							? {
									action: {
										label: preflight.actionLabel,
										onClick: () => {
											if (preflight.targetSection) {
												handlePreflightNavigate(preflight.targetSection);
											}
										},
									},
								}
							: {}),
					});
				},
			}),
		);
	};

	const handleSkipItem = async (item: QueueItem) => {
		const label = formatUrlLabel(item);
		await runItemAction(item.id, "skip", () =>
			dispatchQueueMutation({
				type: "QUEUE_SKIP_ITEM",
				payload: { itemId: item.id },
				fallbackError: "Could not reach PipoApply to skip this job.",
				retry: () => handleSkipItem(item),
				successToast: { message: `Skipped ${label}.`, variant: "success" },
			}),
		);
	};

	const handleMarkSubmitted = async (item: QueueItem) => {
		const label = formatUrlLabel(item);
		await runItemAction(item.id, "mark_done", () =>
			dispatchQueueMutation({
				type: "QUEUE_MARK_SUBMITTED",
				payload: { itemId: item.id },
				fallbackError: "Could not reach PipoApply to mark this job done.",
				retry: () => handleMarkSubmitted(item),
				successToast: { message: `Marked ${label} as done.`, variant: "success" },
			}),
		);
	};

	const handleConfirmClear = async () => {
		if (queueBusyRef.current) return;
		setClearError(null);
		const result = await handleClear();
		if (!isMountedRef.current || !result) return;
		if (result.ok) {
			setConfirmClearOpen(false);
			setClearError(null);
		} else {
			setClearError(result.error);
		}
	};

	const handleRemoveItem = async (item: QueueItem) => {
		const label = formatUrlLabel(item);
		const snapshot: RemovedQueueItemSnapshot = {
			url: item.url,
			company: item.company?.trim() || undefined,
			role: item.role?.trim() || undefined,
			atsPlatform: item.atsPlatform,
			label,
		};
		await runItemAction(item.id, "remove", () =>
			dispatchQueueMutation({
				type: "QUEUE_REMOVE_ITEM",
				payload: { itemId: item.id },
				fallbackError: "Could not reach PipoApply to remove this job.",
				retry: () => handleRemoveItem(item),
				successToast: {
					message: `Removed ${label} from queue.`,
					variant: "success",
					action: {
						label: "Undo",
						onClick: () => {
							void handleUndoRemove(snapshot);
						},
					},
				},
			}),
		);
	};

	const handleOpenTab = async (item: QueueItem) => {
		const label = formatUrlLabel(item);
		if (typeof chrome !== "undefined" && typeof chrome.runtime?.sendMessage === "function") {
			await runItemAction(item.id, "open", () =>
				dispatchQueueMutation({
					type: "QUEUE_OPEN_ITEM_TAB",
					payload: { itemId: item.id },
					fallbackError: "Could not reach PipoApply to open this job tab.",
					retry: () => handleOpenTab(item),
					successToast: { message: `Opened ${label}.`, variant: "success" },
				}),
			);
			return;
		}
		window.open(item.url, "_blank", "noopener,noreferrer");
		setToast({ message: `Opened ${label}.`, variant: "success" });
	};

	const pendingCount = state.items.filter((item) => item.status === "pending").length;
	const hasItems = state.items.length > 0;
	const isQueueBusy = pendingQueueAction !== null;
	const statusBadgeConfig = QUEUE_STATUS_CONFIG[state.status];

	return (
		<div className="space-y-5">
			<PageHeader
				title="Tab Queue"
				subtitle="Paste job application links to open and fill one by one, pausing for your review."
				actions={
					<Badge
						variant={statusBadgeConfig.variant}
						icon={
							state.status === "running" ? (
								<span className="h-2 w-2 rounded-full bg-current" aria-hidden="true" />
							) : undefined
						}
					>
						{statusBadgeConfig.label}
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
						<p className="min-w-0 flex-1 wrap-break-word font-medium">{errorBanner.message}</p>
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
				<Toast
					message={toast.message}
					variant={toast.variant}
					action={toast.action}
					durationMs={toast.durationMs}
					onDismiss={() => setToast(null)}
				/>
			) : null}

			<Card header={<h2 className="text-sm font-semibold text-ink">Add Job Links</h2>}>
				<div className="space-y-3">
					<Textarea
						label="Job links (one per line)"
						className="font-mono"
						rows={4}
						aria-describedby={urlHelpId}
						placeholder={
							"https://job-boards.greenhouse.io/acme/jobs/12345\nhttps://jobs.lever.co/example/67890"
						}
						value={urlInput}
						onChange={(e) => setUrlInput(e.target.value)}
					/>
					<div className="flex flex-wrap items-center justify-between gap-2">
						<span id={urlHelpId} className="text-xs text-ink-muted">
							Invalid lines and duplicate links are skipped automatically.
						</span>
						<Button
							type="button"
							variant="primary"
							size="sm"
							disabled={initialLoading || isQueueBusy}
							leftIcon={<Plus className="h-3.5 w-3.5" />}
							onClick={() => void handleAddUrls()}
						>
							{pendingQueueAction === "add" ? "Adding..." : "Add to Queue"}
						</Button>
					</div>
				</div>
			</Card>

			{!initialLoading && !preflight.canStart && preflight.message && preflight.targetSection ? (
				<output
					data-testid="queue-preflight-banner"
					className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] border border-[var(--color-warning-border)] bg-[var(--color-warning-soft)] px-4 py-3 text-xs text-[var(--color-warning)]"
				>
					<div className="flex min-w-0 flex-1 items-center gap-2.5">
						<TriangleAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
						<p className="min-w-0 flex-1 wrap-break-word font-medium">{preflight.message}</p>
					</div>
					{preflight.actionLabel ? (
						<Button
							type="button"
							variant="secondary"
							size="sm"
							onClick={() => {
								if (preflight.targetSection) {
									handlePreflightNavigate(preflight.targetSection);
								}
							}}
							className="shrink-0"
						>
							{preflight.actionLabel}
						</Button>
					) : null}
				</output>
			) : null}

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
									disabled={initialLoading || isQueueBusy}
									leftIcon={<Pause className="h-3.5 w-3.5" />}
									onClick={() => void handlePause()}
								>
									{pendingQueueAction === "pause" ? "Pausing..." : "Pause"}
								</Button>
							) : state.status === "paused" ? (
								<Button
									type="button"
									variant="primary"
									size="sm"
									disabled={initialLoading || isQueueBusy || !preflight.canStart}
									leftIcon={<RotateCw className="h-3.5 w-3.5" />}
									onClick={() => void handleResume()}
								>
									{pendingQueueAction === "resume" ? "Resuming..." : "Resume"}
								</Button>
							) : (
								<Button
									type="button"
									variant="primary"
									size="sm"
									disabled={
										initialLoading || isQueueBusy || pendingCount === 0 || !preflight.canStart
									}
									leftIcon={<Play className="h-3.5 w-3.5" />}
									onClick={() => void handleStart()}
								>
									{pendingQueueAction === "start" ? "Starting..." : "Start"}
								</Button>
							)}
							<Button
								type="button"
								variant="ghost"
								size="sm"
								disabled={initialLoading || isQueueBusy || !hasItems}
								leftIcon={<Trash2 className="h-3.5 w-3.5" />}
								onClick={() => {
									setClearError(null);
									setConfirmClearOpen(true);
								}}
							>
								{pendingQueueAction === "clear" ? "Clearing..." : "Clear"}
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
						description="Paste one or more job application links above to start filling them one by one."
						headingLevel="h3"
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
							const label = formatUrlLabel(item);
							const showSecondaryUrl = hasMetadataTitle(item);
							const displayReason = item.reason
								? sanitizeQueueError(item.reason, DEFAULT_ROW_REASON_FALLBACK)
								: "";
							const itemAction = busyItems[item.id];
							const isItemBusy = Boolean(itemAction);
							return (
								<li
									key={item.id}
									className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
								>
									<div className="min-w-0 flex-1 space-y-0.5">
										<div className="flex flex-wrap items-center gap-2">
											<span className="truncate text-sm font-medium text-ink">{label}</span>
											<QueueStatusBadge status={item.status} />
										</div>
										{showSecondaryUrl ? (
											<p className="truncate font-mono text-[11px] text-ink-muted">{item.url}</p>
										) : null}
										{displayReason ? (
											<p
												className={
													item.status === "failed"
														? "text-xs text-[var(--color-danger)]"
														: "text-xs text-[var(--color-warning)]"
												}
											>
												{displayReason}
											</p>
										) : null}
									</div>
									<div
										aria-busy={isItemBusy || undefined}
										className="flex shrink-0 flex-wrap items-center gap-1.5"
									>
										{showRetry ? (
											<Button
												type="button"
												variant="secondary"
												size="sm"
												disabled={isItemBusy}
												leftIcon={<RotateCw className="h-3.5 w-3.5" />}
												onClick={() => void handleRetryItem(item)}
											>
												{itemAction === "retry" ? "Retrying..." : "Retry"}
											</Button>
										) : null}
										{showSkip ? (
											<Button
												type="button"
												variant="secondary"
												size="sm"
												disabled={isItemBusy}
												leftIcon={<SkipForward className="h-3.5 w-3.5" />}
												onClick={() => void handleSkipItem(item)}
											>
												{itemAction === "skip" ? "Skipping..." : "Skip"}
											</Button>
										) : null}
										{showMarkDone ? (
											<Button
												type="button"
												variant="secondary"
												size="sm"
												disabled={isItemBusy}
												leftIcon={<Check className="h-3.5 w-3.5" />}
												onClick={() => void handleMarkSubmitted(item)}
											>
												{itemAction === "mark_done" ? "Marking..." : "Mark Done"}
											</Button>
										) : null}
										<Button
											type="button"
											variant="secondary"
											size="sm"
											disabled={isItemBusy}
											leftIcon={<ExternalLink className="h-3.5 w-3.5" />}
											onClick={() => void handleOpenTab(item)}
										>
											{itemAction === "open" ? "Opening..." : "Open Tab"}
										</Button>
										<Button
											type="button"
											variant="ghost"
											size="sm"
											disabled={isItemBusy}
											aria-label={`Remove ${label} from queue`}
											onClick={() => void handleRemoveItem(item)}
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
				message={
					<div className="space-y-3">
						<p className="text-sm text-ink-secondary">
							{`Remove all ${state.items.length} queued ${state.items.length === 1 ? "item" : "items"} from the Tab Queue? This action cannot be undone.`}
						</p>
						{clearError ? (
							<div
								role="alert"
								className="flex items-start gap-2 rounded-[var(--radius-md)] border border-[var(--color-danger-border)] bg-[var(--color-danger-soft)] px-3 py-2 text-xs text-[var(--color-danger)]"
							>
								<CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
								<p className="min-w-0 flex-1 break-words leading-relaxed">{clearError}</p>
							</div>
						) : null}
					</div>
				}
				confirmLabel="Clear Queue"
				busy={pendingQueueAction === "clear"}
				busyLabel="Clearing..."
				onConfirm={() => void handleConfirmClear()}
				onCancel={() => {
					if (pendingQueueAction !== "clear" && !queueBusyRef.current) {
						setClearError(null);
						setConfirmClearOpen(false);
					}
				}}
			/>
		</div>
	);
}

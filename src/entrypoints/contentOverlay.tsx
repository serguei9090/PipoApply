/// <reference types="vite/client" />
import { useEffect, useRef, useState } from "react";
import { type Root, createRoot } from "react-dom/client";
import { getGateReadiness } from "../core/profile/fillReadiness";
import type { DetectedField, ThemeMode } from "../core/schema";
import tokensCss from "../styles/tokens.css";
import overlayCss from "./overlay.css";

export const OVERLAY_HOST_ID = "pipoapply-overlay-host";
const OVERLAY_ACTIONS_ID = "pipo-pill-actions";

export interface OverlayResumeVariant {
	id: string;
	name: string;
	fileName?: string;
}

export interface OverlayFillProgress {
	completed: number;
	total: number;
	currentLabel: string;
}

export interface OverlaySaveToast {
	message: string;
	canUndo: boolean;
}

export interface OverlayState {
	visible: boolean;
	filledCount: number;
	totalCount: number;
	missingFields: DetectedField[];
	uncertainFields: DetectedField[];
	attentionCount: number;
	focusedTextField: DetectedField | null;
	hasCaptcha: boolean;
	hasLoginWall: boolean;
	canFillProfile: boolean;
	truncatedCount: number;
	variants: OverlayResumeVariant[];
	activeVariantId: string | null;
	filling: boolean;
	progress: OverlayFillProgress | null;
	canUndo: boolean;
	statusNotice: string | null;
	saveToast: OverlaySaveToast | null;
}

export interface OverlayCallbacks {
	onJumpToField: (field: DetectedField) => void;
	onAskAiDraft?: (field: DetectedField) => Promise<{ ok: boolean; error?: string }>;
	onFillPage?: () => Promise<void> | void;
	onCancelFill?: () => void;
	onRescan?: () => Promise<void> | void;
	onFinishSetup?: () => Promise<void> | void;
	onSelectVariant?: (variantId: string) => Promise<void> | void;
	onUndoLastFill?: () => Promise<string | undefined> | string | undefined;
	onDismiss?: () => void;
}

function resolveTheme(mode: ThemeMode): "light" | "dark" {
	if (mode === "light" || mode === "dark") {
		return mode;
	}
	if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
		return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
	}
	return "light";
}

function applyThemeToHost(host: HTMLElement, mode: ThemeMode): void {
	host.setAttribute("data-theme", resolveTheme(mode));
}

function isTrustedInteraction(event: {
	isTrusted?: boolean;
	nativeEvent?: { isTrusted?: boolean };
}): boolean {
	return Boolean(event.nativeEvent ? event.nativeEvent.isTrusted : event.isTrusted);
}

function formatPillLabel(state: OverlayState, attentionCount: number): string {
	if (state.filling) {
		const completed = state.progress?.completed ?? 0;
		const total = state.progress?.total ?? state.totalCount;
		const rawLabel = state.progress?.currentLabel?.trim() ?? "";
		const shortLabel = rawLabel.length > 22 ? `${rawLabel.slice(0, 21)}…` : rawLabel;
		return shortLabel
			? `Filling ${completed}/${total} · ${shortLabel}`
			: `Filling ${completed}/${total}...`;
	}
	if (state.statusNotice) {
		return `PipoApply: ${state.statusNotice}`;
	}
	const gate = getGateReadiness({
		hasCaptcha: state.hasCaptcha,
		hasLoginWall: state.hasLoginWall,
	});
	if (gate.isBlockedByGate && gate.gateLabel) {
		return `PipoApply: ${gate.gateLabel}`;
	}
	if (attentionCount > 0 && state.filledCount > 0) {
		return `PipoApply: ${state.filledCount}/${state.totalCount} filled (${attentionCount} ${attentionCount === 1 ? "needs" : "need"} attention)`;
	}
	const statusParts: string[] = [];
	if (state.truncatedCount > 0) {
		statusParts.push(`${state.truncatedCount} truncated`);
	}
	const statusSuffix = statusParts.length > 0 ? ` (${statusParts.join(", ")})` : "";
	if (state.filledCount > 0) {
		return `PipoApply: ${state.filledCount}/${state.totalCount} filled${statusSuffix}`;
	}
	if (attentionCount > 0) {
		return `PipoApply: ${state.totalCount} fields ready (${attentionCount} ${attentionCount === 1 ? "needs" : "need"} attention)`;
	}
	return `PipoApply: ${state.totalCount} fields ready`;
}

function formatLiveAnnouncement(state: OverlayState, attentionCount: number): string {
	if (state.filling) {
		const total = state.totalCount;
		return total > 0
			? `PipoApply: Autofill started (${total} fields)`
			: "PipoApply: Autofill started";
	}
	if (state.statusNotice) {
		return `PipoApply: ${state.statusNotice}`;
	}
	if (state.hasLoginWall && state.hasCaptcha) {
		return "PipoApply: Sign in & verify to start";
	}
	if (state.hasLoginWall) {
		return "PipoApply: Sign in to start";
	}
	if (state.hasCaptcha) {
		return `PipoApply: CAPTCHA detected (${state.filledCount}/${state.totalCount} filled)`;
	}
	if (state.filledCount > 0) {
		if (attentionCount > 0) {
			return `PipoApply: ${state.filledCount}/${state.totalCount} filled (${attentionCount} ${attentionCount === 1 ? "needs" : "need"} attention)`;
		}
		const statusParts: string[] = [];
		if (state.truncatedCount > 0) {
			statusParts.push(`${state.truncatedCount} truncated`);
		}
		const statusSuffix = statusParts.length > 0 ? ` (${statusParts.join(", ")})` : "";
		return `PipoApply: ${state.filledCount}/${state.totalCount} filled${statusSuffix}`;
	}
	return "";
}

function OverlayView({
	state,
	callbacks,
	onDismiss,
	onUndoSaveToast,
	onDismissSaveToast,
}: {
	state: OverlayState;
	callbacks: OverlayCallbacks;
	onDismiss: () => void;
	onUndoSaveToast: () => Promise<void> | void;
	onDismissSaveToast: () => void;
}) {
	const [expanded, setExpanded] = useState(false);
	const [attentionIndex, setAttentionIndex] = useState(0);
	const [drafting, setDrafting] = useState(false);
	const [draftNote, setDraftNote] = useState<string | null>(null);
	const [draftAnnouncement, setDraftAnnouncement] = useState<{
		text: string;
		isError: boolean;
	} | null>(null);
	const draftTimerRef = useRef<number | null>(null);
	const [undoing, setUndoing] = useState(false);
	const [undoingSaveToast, setUndoingSaveToast] = useState(false);
	const toggleButtonRef = useRef<HTMLButtonElement | null>(null);

	useEffect(() => {
		if (!expanded || typeof document === "undefined") return;
		const handleDocumentKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			event.stopPropagation();
			setExpanded(false);
			toggleButtonRef.current?.focus();
		};
		document.addEventListener("keydown", handleDocumentKeyDown);
		return () => {
			document.removeEventListener("keydown", handleDocumentKeyDown);
		};
	}, [expanded]);

	useEffect(() => {
		return () => {
			if (draftTimerRef.current !== null) {
				window.clearTimeout(draftTimerRef.current);
			}
		};
	}, []);

	const requiredMissing = state.missingFields.filter((f) => f.required);
	const attentionList = [...state.uncertainFields, ...requiredMissing];
	const attentionCount = state.attentionCount;
	const hasAttention = attentionList.length > 0;

	const handleReviewNext = () => {
		const targets = hasAttention ? attentionList : state.missingFields;
		if (targets.length === 0) return;
		const target = targets[attentionIndex % targets.length];
		if (target) {
			callbacks.onJumpToField(target);
			setAttentionIndex((prev) => (prev + 1) % targets.length);
		}
	};

	const handleAskPipo = async () => {
		if (!state.focusedTextField || !callbacks.onAskAiDraft || drafting) return;
		if (draftTimerRef.current !== null) {
			window.clearTimeout(draftTimerRef.current);
			draftTimerRef.current = null;
		}
		setDrafting(true);
		setDraftNote(null);
		setDraftAnnouncement(null);
		try {
			const res = await callbacks.onAskAiDraft(state.focusedTextField);
			if (res.ok) {
				setDraftNote("Drafted!");
				setDraftAnnouncement({ text: "Drafted!", isError: false });
				draftTimerRef.current = window.setTimeout(() => {
					setDraftNote(null);
					setDraftAnnouncement(null);
					draftTimerRef.current = null;
				}, 1800);
			} else {
				const errText = res.error ? res.error.slice(0, 36) : "AI error";
				setDraftNote(errText);
				setDraftAnnouncement({ text: errText, isError: true });
				draftTimerRef.current = window.setTimeout(() => {
					setDraftNote(null);
					setDraftAnnouncement(null);
					draftTimerRef.current = null;
				}, 3000);
			}
		} finally {
			setDrafting(false);
		}
	};

	const handleUndo = async () => {
		if (!callbacks.onUndoLastFill || undoing || state.filling) return;
		setUndoing(true);
		try {
			await callbacks.onUndoLastFill();
		} finally {
			setUndoing(false);
		}
	};

	const handleUndoSaveToast = async () => {
		if (undoingSaveToast) return;
		setUndoingSaveToast(true);
		try {
			await onUndoSaveToast();
		} finally {
			setUndoingSaveToast(false);
		}
	};

	const gate = getGateReadiness({
		hasCaptcha: state.hasCaptcha,
		hasLoginWall: state.hasLoginWall,
	});
	const isGated = gate.isBlockedByGate;
	const isFillDisabled = isGated || !state.canFillProfile;
	const showAskPipo = Boolean(
		state.focusedTextField && callbacks.onAskAiDraft && !state.filling && !isGated,
	);
	const selectedVariantId = state.activeVariantId ?? state.variants[0]?.id ?? "";
	const showPill =
		state.visible && (state.totalCount > 0 || isGated || Boolean(state.statusNotice));
	const showSaveToast = Boolean(state.saveToast);
	const pillLabel = formatPillLabel(state, attentionCount);
	const liveAnnouncement = formatLiveAnnouncement(state, attentionCount);

	if (!showPill && !showSaveToast) {
		return null;
	}

	return (
		<section
			className="pipo-pill-container"
			aria-label="PipoApply status"
			onKeyDown={(e) => {
				if (expanded && e.key === "Escape") {
					e.preventDefault();
					e.stopPropagation();
					setExpanded(false);
					toggleButtonRef.current?.focus();
				}
			}}
		>
			{showPill ? (
				<>
					{/* biome-ignore lint/a11y/useSemanticElements: explicit role="status" ensures consistent live-region announcements across ATs */}
					<div role="status" aria-live="polite" aria-atomic="true" className="pipo-sr-only">
						{liveAnnouncement}
					</div>
					{/* biome-ignore lint/a11y/useSemanticElements: explicit role="status" ensures consistent live-region announcements across ATs */}
					<div
						role="status"
						aria-live="polite"
						aria-atomic="true"
						data-testid="pipo-draft-status"
						className="pipo-sr-only"
					>
						{draftAnnouncement && !draftAnnouncement.isError ? draftAnnouncement.text : ""}
					</div>
					<div
						role="alert"
						aria-live="assertive"
						aria-atomic="true"
						data-testid="pipo-draft-alert"
						className="pipo-sr-only"
					>
						{draftAnnouncement?.isError ? draftAnnouncement.text : ""}
					</div>
				</>
			) : null}
			{state.saveToast ? (
				<output className="pipo-save-toast" aria-live="polite" data-testid="pipo-save-toast">
					<span className="pipo-dot pipo-dot--success" />
					<span className="pipo-save-toast-msg">{state.saveToast.message}</span>
					{state.saveToast.canUndo ? (
						<button
							type="button"
							className="pipo-pill-link pipo-pill-link--primary"
							disabled={undoingSaveToast}
							onClick={(e) => {
								if (!isTrustedInteraction(e)) return;
								void handleUndoSaveToast();
							}}
						>
							{undoingSaveToast ? "Undoing..." : "Undo"}
						</button>
					) : null}
					<button
						type="button"
						className="pipo-pill-link"
						aria-label="Dismiss save notification"
						onClick={(e) => {
							if (!isTrustedInteraction(e)) return;
							onDismissSaveToast();
						}}
					>
						×
					</button>
				</output>
			) : null}

			{showPill ? (
				<>
					{expanded || showAskPipo ? (
						<div id={OVERLAY_ACTIONS_ID} className="pipo-pill-actions">
							{expanded && callbacks.onSelectVariant ? (
								<select
									className="pipo-select"
									aria-label="Resume variant"
									value={selectedVariantId}
									disabled={state.filling || state.variants.length === 0}
									onChange={(e) => {
										if (!isTrustedInteraction(e)) return;
										void callbacks.onSelectVariant?.(e.target.value);
									}}
								>
									{state.variants.length === 0 ? (
										<option value="">No resumes saved</option>
									) : (
										state.variants.map((variant) => (
											<option key={variant.id} value={variant.id}>
												{variant.name || variant.fileName || "Resume"}
											</option>
										))
									)}
								</select>
							) : null}

							{expanded && state.filling ? (
								callbacks.onCancelFill ? (
									<button
										type="button"
										className="pipo-btn pipo-btn--danger"
										onClick={(e) => {
											if (!isTrustedInteraction(e)) return;
											callbacks.onCancelFill?.();
										}}
									>
										Cancel
									</button>
								) : null
							) : expanded && callbacks.onFillPage ? (
								<button
									type="button"
									className="pipo-btn pipo-btn--primary"
									disabled={isFillDisabled}
									onClick={(e) => {
										if (!isTrustedInteraction(e) || isFillDisabled) return;
										void callbacks.onFillPage?.();
									}}
								>
									Fill Page
								</button>
							) : null}

							{expanded && isGated && !state.filling && callbacks.onRescan ? (
								<button
									type="button"
									className="pipo-btn"
									onClick={(e) => {
										if (!isTrustedInteraction(e)) return;
										void callbacks.onRescan?.();
									}}
								>
									Rescan Page
								</button>
							) : null}

							{expanded && !state.canFillProfile && !state.filling && callbacks.onFinishSetup ? (
								<button
									type="button"
									className="pipo-btn"
									onClick={(e) => {
										if (!isTrustedInteraction(e)) return;
										void callbacks.onFinishSetup?.();
									}}
								>
									Finish Setup
								</button>
							) : null}

							{expanded && state.canUndo && !state.filling && callbacks.onUndoLastFill ? (
								<button
									type="button"
									className="pipo-btn"
									disabled={undoing}
									onClick={(e) => {
										if (!isTrustedInteraction(e)) return;
										void handleUndo();
									}}
								>
									{undoing ? "Undoing..." : "Undo Last Fill"}
								</button>
							) : null}

							{showAskPipo ? (
								<button
									type="button"
									className="pipo-btn"
									disabled={drafting}
									onMouseDown={(e) => {
										if (!isTrustedInteraction(e)) return;
										e.preventDefault();
									}}
									onClick={(e) => {
										if (!isTrustedInteraction(e)) return;
										void handleAskPipo();
									}}
								>
									{drafting ? "Thinking..." : (draftNote ?? "✨ Ask Pipo")}
								</button>
							) : null}

							{expanded && hasAttention && !state.filling && !isGated ? (
								<button
									type="button"
									className="pipo-btn"
									onClick={(e) => {
										if (!isTrustedInteraction(e)) return;
										handleReviewNext();
									}}
								>
									Review Next
								</button>
							) : null}
						</div>
					) : null}

					<div className="pipo-pill">
						<button
							ref={toggleButtonRef}
							type="button"
							className="pipo-pill-status"
							onClick={(e) => {
								if (!isTrustedInteraction(e)) return;
								setExpanded((prev) => !prev);
							}}
							aria-expanded={expanded}
							aria-controls={OVERLAY_ACTIONS_ID}
						>
							<span
								className={`pipo-dot ${
									state.filling
										? "pipo-dot--filling"
										: attentionCount > 0 ||
												isGated ||
												!state.canFillProfile ||
												state.truncatedCount > 0
											? "pipo-dot--warning"
											: state.filledCount > 0
												? "pipo-dot--success"
												: ""
								}`}
							/>
							<span>{pillLabel}</span>
						</button>
						<span className="pipo-pill-divider" aria-hidden="true" />
						<span className="pipo-pill-inline-actions">
							{hasAttention && !state.filling && !isGated ? (
								<button
									type="button"
									className="pipo-pill-link pipo-pill-link--primary"
									onClick={(e) => {
										if (!isTrustedInteraction(e)) return;
										handleReviewNext();
									}}
								>
									Review
								</button>
							) : null}
							<button
								type="button"
								className="pipo-pill-link"
								onClick={(e) => {
									if (!isTrustedInteraction(e)) return;
									onDismiss();
								}}
							>
								Dismiss
							</button>
						</span>
					</div>
				</>
			) : null}
		</section>
	);
}

export class ContentOverlayController {
	private host: HTMLDivElement | null = null;
	private shadow: ShadowRoot | null = null;
	private root: Root | null = null;
	private callbacks: OverlayCallbacks;
	private dismissed = false;
	private enabled = true;
	private state: OverlayState = {
		visible: false,
		filledCount: 0,
		totalCount: 0,
		missingFields: [],
		uncertainFields: [],
		attentionCount: 0,
		focusedTextField: null,
		hasCaptcha: false,
		hasLoginWall: false,
		canFillProfile: true,
		truncatedCount: 0,
		variants: [],
		activeVariantId: null,
		filling: false,
		progress: null,
		canUndo: false,
		statusNotice: null,
		saveToast: null,
	};
	private themeMode: ThemeMode = "system";
	private mediaQuery: MediaQueryList | null = null;
	private storageListener:
		| ((changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void)
		| null = null;
	private mediaListener: ((event: MediaQueryListEvent) => void) | null = null;
	private noticeTimer: number | null = null;
	private saveToastTimer: number | null = null;
	private saveToastUndoHandler: (() => Promise<void> | void) | null = null;

	constructor(callbacks: OverlayCallbacks) {
		this.callbacks = callbacks;
	}

	mount(): void {
		if (this.host) return;
		const existing = document.getElementById(OVERLAY_HOST_ID);
		if (existing) {
			existing.remove();
		}

		const host = document.createElement("div");
		host.id = OVERLAY_HOST_ID;
		const shadow = host.attachShadow({ mode: "closed" });
		this.shadow = shadow;

		const sanitizedTokensCss = String(tokensCss).replace(/@import\s+[^;]+;\s*/g, "");
		const rawOverlayCss = String(overlayCss);

		if (
			typeof CSSStyleSheet !== "undefined" &&
			typeof CSSStyleSheet.prototype.replaceSync === "function" &&
			"adoptedStyleSheets" in shadow
		) {
			const tokensSheet = new CSSStyleSheet();
			tokensSheet.replaceSync(sanitizedTokensCss);
			const overlaySheet = new CSSStyleSheet();
			overlaySheet.replaceSync(rawOverlayCss);
			shadow.adoptedStyleSheets = [tokensSheet, overlaySheet];
		} else {
			const styleEl = document.createElement("style");
			styleEl.textContent = `${sanitizedTokensCss}\n${rawOverlayCss}`;
			shadow.appendChild(styleEl);
		}

		const container = document.createElement("div");
		shadow.appendChild(container);
		document.documentElement.appendChild(host);

		this.host = host;
		this.root = createRoot(container);
		this.initThemeSync();
		this.render();
	}

	private initThemeSync(): void {
		if (!this.host) return;
		applyThemeToHost(this.host, this.themeMode);

		if (typeof chrome !== "undefined" && chrome.storage?.local) {
			void chrome.storage.local.get("settings").then((result) => {
				const rawSettings = result.settings as { theme?: ThemeMode } | undefined;
				if (rawSettings?.theme) {
					this.themeMode = rawSettings.theme;
					if (this.host) {
						applyThemeToHost(this.host, this.themeMode);
					}
				}
			});

			this.storageListener = (changes, areaName) => {
				if (areaName !== "local" || !changes.settings) return;
				const next = changes.settings.newValue as { theme?: ThemeMode } | undefined;
				if (next?.theme) {
					this.themeMode = next.theme;
					if (this.host) {
						applyThemeToHost(this.host, this.themeMode);
					}
				}
			};
			chrome.storage.onChanged?.addListener(this.storageListener);
		}

		if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
			this.mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
			this.mediaListener = () => {
				if (this.themeMode === "system" && this.host) {
					applyThemeToHost(this.host, "system");
				}
			};
			this.mediaQuery.addEventListener("change", this.mediaListener);
		}
	}

	updateFillStatus(
		filledCount: number,
		totalCount: number,
		missingFields: DetectedField[],
		uncertainFields: DetectedField[] = [],
		options?: { hasCaptcha?: boolean; hasLoginWall?: boolean; truncatedCount?: number },
	): void {
		const requiredMissingCount = missingFields.filter((f) => f.required).length;
		const attentionCount = requiredMissingCount + uncertainFields.length;
		const nextHasCaptcha = options?.hasCaptcha ?? this.state.hasCaptcha;
		const nextHasLoginWall = options?.hasLoginWall ?? this.state.hasLoginWall;
		const hasActiveContent = totalCount > 0 || nextHasCaptcha || nextHasLoginWall;
		const shouldShow = this.enabled && !this.dismissed && hasActiveContent;
		this.state = {
			...this.state,
			visible: shouldShow,
			filledCount,
			totalCount,
			missingFields,
			uncertainFields,
			attentionCount,
			hasCaptcha: nextHasCaptcha,
			hasLoginWall: nextHasLoginWall,
			truncatedCount: options?.truncatedCount ?? this.state.truncatedCount,
		};
		if (shouldShow) {
			this.mount();
		}
		if (this.root) {
			this.render();
		}
	}

	setCanFillProfile(canFillProfile: boolean): void {
		this.state = {
			...this.state,
			canFillProfile,
		};
		if (this.host) {
			this.render();
		}
	}

	setVariants(variants: OverlayResumeVariant[], activeVariantId: string | null): void {
		this.state = {
			...this.state,
			variants,
			activeVariantId,
		};
		if (this.host) {
			this.render();
		}
	}

	setFilling(filling: boolean, totalCount?: number): void {
		this.state = {
			...this.state,
			filling,
			totalCount: typeof totalCount === "number" ? totalCount : this.state.totalCount,
			progress: filling
				? {
						completed: 0,
						total: typeof totalCount === "number" ? totalCount : this.state.totalCount,
						currentLabel: "",
					}
				: null,
		};
		if (filling && this.state.totalCount > 0) {
			this.dismissed = false;
			if (this.enabled) {
				this.state = { ...this.state, visible: true };
				this.mount();
			}
		}
		if (this.host) {
			this.render();
		}
	}

	setFillProgress(completed: number, total: number, currentLabel: string): void {
		this.state = {
			...this.state,
			filling: true,
			progress: { completed, total, currentLabel },
		};
		if (this.host) {
			this.render();
		}
	}

	setCanUndo(canUndo: boolean): void {
		this.state = {
			...this.state,
			canUndo,
		};
		if (this.host) {
			this.render();
		}
	}

	setStatusNotice(message: string | null, durationMs = 3000): void {
		if (this.noticeTimer !== null) {
			window.clearTimeout(this.noticeTimer);
			this.noticeTimer = null;
		}
		const shouldShowForNotice = Boolean(message) && this.enabled;
		const shouldStayVisible = this.enabled && !this.dismissed && this.state.totalCount > 0;
		this.state = {
			...this.state,
			statusNotice: message,
			visible: shouldShowForNotice || shouldStayVisible,
		};
		if (shouldShowForNotice) {
			this.mount();
		}
		if (this.host) {
			this.render();
		}
		if (message && durationMs > 0) {
			this.noticeTimer = window.setTimeout(() => {
				this.noticeTimer = null;
				const keepVisible = this.enabled && !this.dismissed && this.state.totalCount > 0;
				this.state = { ...this.state, statusNotice: null, visible: keepVisible };
				if (this.host) {
					this.render();
				}
			}, durationMs);
		}
	}

	showSaveToast(
		message: string,
		options?: { onUndo?: () => Promise<void> | void; durationMs?: number },
	): void {
		if (this.saveToastTimer !== null) {
			window.clearTimeout(this.saveToastTimer);
			this.saveToastTimer = null;
		}
		this.saveToastUndoHandler = options?.onUndo ?? null;
		this.state = {
			...this.state,
			saveToast: {
				message,
				canUndo: Boolean(options?.onUndo),
			},
		};
		this.mount();
		this.render();

		const durationMs = options?.durationMs ?? 8000;
		if (durationMs > 0) {
			this.saveToastTimer = window.setTimeout(() => {
				this.saveToastTimer = null;
				this.saveToastUndoHandler = null;
				this.state = { ...this.state, saveToast: null };
				if (this.host) {
					this.render();
				}
			}, durationMs);
		}
	}

	dismissSaveToast(): void {
		if (this.saveToastTimer !== null) {
			window.clearTimeout(this.saveToastTimer);
			this.saveToastTimer = null;
		}
		this.saveToastUndoHandler = null;
		this.state = { ...this.state, saveToast: null };
		if (this.root) {
			this.render();
		}
	}

	setFocusedTextField(field: DetectedField | null): void {
		if (this.state.focusedTextField?.fieldId === field?.fieldId) return;
		this.state = { ...this.state, focusedTextField: field };
		if (this.host) {
			this.render();
		}
	}

	setEnabled(enabled: boolean): void {
		this.enabled = enabled;
		if (!enabled) {
			this.state = { ...this.state, visible: false };
			if (this.root) {
				this.render();
			}
			return;
		}
		const hasActiveContent =
			this.state.totalCount > 0 || this.state.hasCaptcha || this.state.hasLoginWall;
		const shouldShow = !this.dismissed && hasActiveContent;
		this.state = { ...this.state, visible: shouldShow };
		if (shouldShow) {
			this.mount();
		}
		if (this.root) {
			this.render();
		}
	}

	isEnabled(): boolean {
		return this.enabled;
	}

	hide(): void {
		this.state = { ...this.state, visible: false };
		if (this.root) {
			this.render();
		}
	}

	dismiss(): void {
		this.dismissed = true;
		this.state = { ...this.state, visible: false };
		if (this.root) {
			this.render();
		}
		this.callbacks.onDismiss?.();
	}

	isDismissed(): boolean {
		return this.dismissed;
	}

	getState(): OverlayState {
		return this.state;
	}

	unmount(): void {
		if (this.noticeTimer !== null) {
			window.clearTimeout(this.noticeTimer);
			this.noticeTimer = null;
		}
		if (this.saveToastTimer !== null) {
			window.clearTimeout(this.saveToastTimer);
			this.saveToastTimer = null;
		}
		this.saveToastUndoHandler = null;
		if (this.storageListener && typeof chrome !== "undefined" && chrome.storage?.onChanged) {
			chrome.storage.onChanged.removeListener(this.storageListener);
		}
		if (this.mediaQuery && this.mediaListener) {
			this.mediaQuery.removeEventListener("change", this.mediaListener);
		}
		this.root?.unmount();
		this.host?.remove();
		this.root = null;
		this.shadow = null;
		this.host = null;
	}

	private render(): void {
		if (!this.root || !this.shadow) return;
		this.root.render(
			<OverlayView
				state={this.state}
				callbacks={this.callbacks}
				onDismiss={() => this.dismiss()}
				onUndoSaveToast={async () => {
					const handler = this.saveToastUndoHandler;
					if (!handler) return;
					this.saveToastUndoHandler = null;
					await handler();
				}}
				onDismissSaveToast={() => this.dismissSaveToast()}
			/>,
		);
	}
}

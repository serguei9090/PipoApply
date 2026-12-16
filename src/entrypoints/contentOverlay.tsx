/// <reference types="vite/client" />
import { useState } from "react";
import { type Root, createRoot } from "react-dom/client";
import type { DetectedField, ThemeMode } from "../core/schema";
import tokensCss from "../styles/tokens.css";
import overlayCss from "./overlay.css";

export const OVERLAY_HOST_ID = "pipoapply-overlay-host";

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

export interface OverlayState {
	visible: boolean;
	filledCount: number;
	totalCount: number;
	missingFields: DetectedField[];
	focusedTextField: DetectedField | null;
	hasCaptcha: boolean;
	truncatedCount: number;
	variants: OverlayResumeVariant[];
	activeVariantId: string | null;
	filling: boolean;
	progress: OverlayFillProgress | null;
	canUndo: boolean;
	statusNotice: string | null;
}

export interface OverlayCallbacks {
	onJumpToField: (field: DetectedField) => void;
	onAskAiDraft?: (field: DetectedField) => Promise<{ ok: boolean; error?: string }>;
	onFillPage?: () => Promise<void> | void;
	onCancelFill?: () => void;
	onSelectVariant?: (variantId: string) => Promise<void> | void;
	onUndoLastFill?: () => Promise<string | void> | string | void;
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

function formatPillLabel(state: OverlayState, requiredMissingCount: number): string {
	if (state.filling) {
		const completed = state.progress?.completed ?? 0;
		const total = state.progress?.total ?? state.totalCount;
		const rawLabel = state.progress?.currentLabel?.trim() ?? "";
		const shortLabel = rawLabel.length > 22 ? `${rawLabel.slice(0, 21)}…` : rawLabel;
		return shortLabel ? `Filling ${completed}/${total} · ${shortLabel}` : `Filling ${completed}/${total}...`;
	}
	if (state.statusNotice) {
		return `PipoApply: ${state.statusNotice}`;
	}
	if (state.hasCaptcha) {
		return `PipoApply: CAPTCHA detected (${state.filledCount}/${state.totalCount} filled)`;
	}
	const statusParts: string[] = [];
	if (requiredMissingCount > 0) {
		statusParts.push(`${requiredMissingCount} required left`);
	}
	if (state.truncatedCount > 0) {
		statusParts.push(`${state.truncatedCount} truncated`);
	}
	const statusSuffix = statusParts.length > 0 ? ` (${statusParts.join(", ")})` : "";
	if (state.filledCount > 0) {
		return `PipoApply: ${state.filledCount}/${state.totalCount} filled${statusSuffix}`;
	}
	return `PipoApply: ${state.totalCount} fields ready`;
}

function OverlayView({
	state,
	callbacks,
	onDismiss,
}: {
	state: OverlayState;
	callbacks: OverlayCallbacks;
	onDismiss: () => void;
}) {
	const [expanded, setExpanded] = useState(false);
	const [missingIndex, setMissingIndex] = useState(0);
	const [drafting, setDrafting] = useState(false);
	const [draftNote, setDraftNote] = useState<string | null>(null);
	const [undoing, setUndoing] = useState(false);

	const requiredMissing = state.missingFields.filter((f) => f.required);
	const missingList = requiredMissing.length > 0 ? requiredMissing : state.missingFields;
	const hasMissing = missingList.length > 0;

	const handleJumpNext = () => {
		if (missingList.length === 0) return;
		const target = missingList[missingIndex % missingList.length];
		if (target) {
			callbacks.onJumpToField(target);
			setMissingIndex((prev) => (prev + 1) % missingList.length);
		}
	};

	const handleAskPipo = async () => {
		if (!state.focusedTextField || !callbacks.onAskAiDraft || drafting) return;
		setDrafting(true);
		setDraftNote(null);
		try {
			const res = await callbacks.onAskAiDraft(state.focusedTextField);
			if (res.ok) {
				setDraftNote("Drafted!");
				window.setTimeout(() => setDraftNote(null), 1800);
			} else {
				setDraftNote(res.error ? res.error.slice(0, 36) : "AI error");
				window.setTimeout(() => setDraftNote(null), 3000);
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

	const showAskPipo = Boolean(state.focusedTextField && callbacks.onAskAiDraft && !state.filling);
	const selectedVariantId = state.activeVariantId ?? state.variants[0]?.id ?? "";
	const hasWarning =
		state.hasCaptcha ||
		(state.filledCount > 0 && (requiredMissing.length > 0 || state.truncatedCount > 0));

	return (
		<>
			{state.visible && state.totalCount > 0 ? (
				<section className="pipo-pill-container" aria-label="PipoApply status">
					{expanded ? (
						<div className="pipo-pill-actions">
							{callbacks.onSelectVariant ? (
								<select
									className="pipo-select"
									aria-label="Resume variant"
									value={selectedVariantId}
									disabled={state.filling || state.variants.length === 0}
									onChange={(e) => {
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

							{state.filling ? (
								callbacks.onCancelFill ? (
									<button
										type="button"
										className="pipo-btn pipo-btn--danger"
										onClick={() => callbacks.onCancelFill?.()}
									>
										Cancel
									</button>
								) : null
							) : callbacks.onFillPage ? (
								<button
									type="button"
									className="pipo-btn pipo-btn--primary"
									onClick={() => void callbacks.onFillPage?.()}
								>
									Fill Page
								</button>
							) : null}

							{state.canUndo && !state.filling && callbacks.onUndoLastFill ? (
								<button
									type="button"
									className="pipo-btn"
									disabled={undoing}
									onClick={() => void handleUndo()}
								>
									{undoing ? "Undoing..." : "Undo Last Fill"}
								</button>
							) : null}

							{showAskPipo ? (
								<button
									type="button"
									className="pipo-btn"
									disabled={drafting}
									onMouseDown={(e) => e.preventDefault()}
									onClick={() => void handleAskPipo()}
								>
									{drafting ? "Thinking..." : (draftNote ?? "✨ Ask Pipo")}
								</button>
							) : null}

							{hasMissing && !state.filling ? (
								<button type="button" className="pipo-btn" onClick={handleJumpNext}>
									Jump to Next Missing
								</button>
							) : null}

							<button type="button" className="pipo-btn" onClick={onDismiss}>
								Dismiss
							</button>
						</div>
					) : null}

					<button
						type="button"
						className="pipo-pill"
						onClick={() => setExpanded((prev) => !prev)}
						aria-expanded={expanded}
						aria-live="polite"
					>
						<span
							className={`pipo-dot ${
								state.filling
									? "pipo-dot--filling"
									: hasWarning
										? "pipo-dot--warning"
										: state.filledCount > 0
											? "pipo-dot--success"
											: ""
							}`}
						/>
						<span>{formatPillLabel(state, requiredMissing.length)}</span>
					</button>
				</section>
			) : null}
		</>
	);
}

export class ContentOverlayController {
	private host: HTMLDivElement | null = null;
	private root: Root | null = null;
	private callbacks: OverlayCallbacks;
	private state: OverlayState = {
		visible: false,
		filledCount: 0,
		totalCount: 0,
		missingFields: [],
		focusedTextField: null,
		hasCaptcha: false,
		truncatedCount: 0,
		variants: [],
		activeVariantId: null,
		filling: false,
		progress: null,
		canUndo: false,
		statusNotice: null,
	};
	private themeMode: ThemeMode = "system";
	private mediaQuery: MediaQueryList | null = null;
	private storageListener:
		| ((changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void)
		| null = null;
	private mediaListener: ((event: MediaQueryListEvent) => void) | null = null;
	private noticeTimer: number | null = null;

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
		const shadow = host.attachShadow({ mode: "open" });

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
		options?: { hasCaptcha?: boolean; truncatedCount?: number },
	): void {
		this.state = {
			...this.state,
			visible: totalCount > 0,
			filledCount,
			totalCount,
			missingFields,
			hasCaptcha: options?.hasCaptcha ?? this.state.hasCaptcha,
			truncatedCount: options?.truncatedCount ?? this.state.truncatedCount,
		};
		if (totalCount > 0) {
			this.mount();
		}
		this.render();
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
			this.state = { ...this.state, visible: true };
			this.mount();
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
		this.state = { ...this.state, statusNotice: message };
		if (this.host) {
			this.render();
		}
		if (message && durationMs > 0) {
			this.noticeTimer = window.setTimeout(() => {
				this.noticeTimer = null;
				this.state = { ...this.state, statusNotice: null };
				if (this.host) {
					this.render();
				}
			}, durationMs);
		}
	}

	setFocusedTextField(field: DetectedField | null): void {
		if (this.state.focusedTextField?.fieldId === field?.fieldId) return;
		this.state = { ...this.state, focusedTextField: field };
		if (this.host) {
			this.render();
		}
	}

	dismiss(): void {
		this.state = { ...this.state, visible: false };
		this.render();
		this.callbacks.onDismiss?.();
	}

	hide(): void {
		this.state = { ...this.state, visible: false };
		this.render();
	}

	unmount(): void {
		if (this.noticeTimer !== null) {
			window.clearTimeout(this.noticeTimer);
			this.noticeTimer = null;
		}
		if (this.storageListener && typeof chrome !== "undefined" && chrome.storage?.onChanged) {
			chrome.storage.onChanged.removeListener(this.storageListener);
		}
		if (this.mediaQuery && this.mediaListener) {
			this.mediaQuery.removeEventListener("change", this.mediaListener);
		}
		this.root?.unmount();
		this.host?.remove();
		this.root = null;
		this.host = null;
	}

	private render(): void {
		if (!this.root) return;
		this.root.render(
			<OverlayView
				state={this.state}
				callbacks={this.callbacks}
				onDismiss={() => this.dismiss()}
			/>,
		);
	}
}

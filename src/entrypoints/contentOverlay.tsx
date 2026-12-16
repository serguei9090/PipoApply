/// <reference types="vite/client" />
import { useState } from "react";
import { type Root, createRoot } from "react-dom/client";
import type { DetectedField, ThemeMode } from "../core/schema";
import tokensCss from "../styles/tokens.css";
import overlayCss from "./overlay.css";

export const OVERLAY_HOST_ID = "pipoapply-overlay-host";

export interface OverlayState {
	visible: boolean;
	filledCount: number;
	totalCount: number;
	missingFields: DetectedField[];
	uncertainFields: DetectedField[];
	attentionCount: number;
	focusedTextField: DetectedField | null;
}

export interface OverlayCallbacks {
	onJumpToField: (field: DetectedField) => void;
	onAskAiDraft?: (field: DetectedField) => Promise<{ ok: boolean; error?: string }>;
}

function resolveTheme(mode: ThemeMode): "light" | "dark" {
	if (mode === "light" || mode === "dark") {
		return mode;
	}
	return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function applyThemeToHost(host: HTMLElement, mode: ThemeMode): void {
	host.setAttribute("data-theme", resolveTheme(mode));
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
	const [attentionIndex, setAttentionIndex] = useState(0);
	const [drafting, setDrafting] = useState(false);
	const [draftNote, setDraftNote] = useState<string | null>(null);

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

	const showAskPipo = Boolean(state.focusedTextField && callbacks.onAskAiDraft);

	return (
		<>
			{state.visible && state.totalCount > 0 ? (
				<section className="pipo-pill-container" aria-label="PipoApply status">
					{showAskPipo ? (
						<div className="pipo-pill-actions">
							<button
								type="button"
								className="pipo-btn"
								disabled={drafting}
								onMouseDown={(e) => e.preventDefault()}
								onClick={() => void handleAskPipo()}
							>
								{drafting ? "Thinking..." : (draftNote ?? "✨ Ask Pipo")}
							</button>
						</div>
					) : null}

					<output className="pipo-pill" aria-live="polite">
						<span className="pipo-pill-status">
							<span
								className={`pipo-dot ${
									attentionCount > 0
										? "pipo-dot--warning"
										: state.filledCount > 0
											? "pipo-dot--success"
											: ""
								}`}
							/>
							<span>
								{attentionCount > 0
									? `PipoApply: ${state.filledCount}/${state.totalCount} filled (${attentionCount} ${attentionCount === 1 ? "needs" : "need"} attention)`
									: `PipoApply: ${state.filledCount}/${state.totalCount} filled`}
							</span>
						</span>
						<span className="pipo-pill-divider" aria-hidden="true" />
						<span className="pipo-pill-inline-actions">
							{hasAttention ? (
								<button
									type="button"
									className="pipo-pill-link pipo-pill-link--primary"
									onClick={handleReviewNext}
								>
									Review
								</button>
							) : null}
							<button type="button" className="pipo-pill-link" onClick={onDismiss}>
								Dismiss
							</button>
						</span>
					</output>
				</section>
			) : null}
		</>
	);
}

export class ContentOverlayController {
	private host: HTMLDivElement | null = null;
	private root: Root | null = null;
	private callbacks: OverlayCallbacks;
	private dismissed = false;
	private state: OverlayState = {
		visible: false,
		filledCount: 0,
		totalCount: 0,
		missingFields: [],
		uncertainFields: [],
		attentionCount: 0,
		focusedTextField: null,
	};
	private themeMode: ThemeMode = "system";
	private mediaQuery: MediaQueryList | null = null;
	private storageListener:
		| ((changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void)
		| null = null;
	private mediaListener: ((event: MediaQueryListEvent) => void) | null = null;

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

		const tokensSheet = new CSSStyleSheet();
		const sanitizedTokensCss = String(tokensCss).replace(/@import\s+[^;]+;\s*/g, "");
		tokensSheet.replaceSync(sanitizedTokensCss);
		const overlaySheet = new CSSStyleSheet();
		overlaySheet.replaceSync(String(overlayCss));
		shadow.adoptedStyleSheets = [tokensSheet, overlaySheet];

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
			chrome.storage.onChanged.addListener(this.storageListener);
		}

		this.mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
		this.mediaListener = () => {
			if (this.themeMode === "system" && this.host) {
				applyThemeToHost(this.host, "system");
			}
		};
		this.mediaQuery.addEventListener("change", this.mediaListener);
	}

	updateFillStatus(
		filledCount: number,
		totalCount: number,
		missingFields: DetectedField[],
		uncertainFields: DetectedField[] = [],
	): void {
		const requiredMissingCount = missingFields.filter((f) => f.required).length;
		const attentionCount = requiredMissingCount + uncertainFields.length;
		const shouldShow = !this.dismissed && totalCount > 0;
		this.state = {
			...this.state,
			visible: shouldShow,
			filledCount,
			totalCount,
			missingFields,
			uncertainFields,
			attentionCount,
		};
		if (shouldShow) {
			this.mount();
		}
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
	}

	isDismissed(): boolean {
		return this.dismissed;
	}

	getState(): OverlayState {
		return this.state;
	}

	unmount(): void {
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

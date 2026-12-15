/// <reference types="vite/client" />
import { useEffect, useState } from "react";
import { type Root, createRoot } from "react-dom/client";
import type { DetectedField, DictionaryFieldType, ThemeMode } from "../core/schema";
import tokensCss from "../styles/tokens.css";
import overlayCss from "./overlay.css";

export const OVERLAY_HOST_ID = "pipoapply-overlay-host";
const MAX_FACTUAL_SAVE_LENGTH = 160;
const AI_ERROR_DISPLAY_MS = 3000;

function formatAiErrorFeedback(rawError?: string): string {
	const trimmed = rawError?.trim() ?? "";
	if (
		!trimmed ||
		/api[\s_-]?key|not configured|configure|provider|unauthorized|401|missing key/i.test(trimmed)
	) {
		return "Configure AI in Dashboard";
	}
	return trimmed.length > 48 ? `${trimmed.slice(0, 45)}...` : trimmed;
}

export interface SaveChipTarget {
	fieldId: string;
	label: string;
	value: string;
	fieldType: DictionaryFieldType;
	rect: { top: number; right: number; bottom: number; left: number };
}

export interface AiChipTarget {
	fieldId: string;
	label: string;
	maxLength: number | null;
	rect: { top: number; right: number; bottom: number; left: number };
}

export interface OverlayState {
	visible: boolean;
	filledCount: number;
	totalCount: number;
	missingFields: DetectedField[];
	saveChip: SaveChipTarget | null;
	aiChip: AiChipTarget | null;
}

export interface OverlayCallbacks {
	onJumpToField: (field: DetectedField) => void;
	onSaveDictionary: (target: SaveChipTarget) => Promise<boolean>;
	onAskAiDraft?: (target: AiChipTarget) => Promise<{ ok: boolean; error?: string }>;
	onOpenAiSettings?: () => void;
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
	onClearSaveChip,
}: {
	state: OverlayState;
	callbacks: OverlayCallbacks;
	onDismiss: () => void;
	onClearSaveChip: () => void;
}) {
	const [expanded, setExpanded] = useState(false);
	const [missingIndex, setMissingIndex] = useState(0);
	const [savedFieldId, setSavedFieldId] = useState<string | null>(null);
	const [aiDraftingFieldId, setAiDraftingFieldId] = useState<string | null>(null);
	const [aiStatusText, setAiStatusText] = useState<string | null>(null);
	const [aiStatusIsError, setAiStatusIsError] = useState(false);

	useEffect(() => {
		if (!state.saveChip) {
			setSavedFieldId(null);
		}
	}, [state.saveChip]);

	useEffect(() => {
		if (!state.aiChip) {
			setAiDraftingFieldId(null);
			setAiStatusText(null);
			setAiStatusIsError(false);
		}
	}, [state.aiChip]);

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

	const handleSaveClick = async () => {
		if (!state.saveChip) return;
		const ok = await callbacks.onSaveDictionary(state.saveChip);
		if (ok) {
			setSavedFieldId(state.saveChip.fieldId);
			window.setTimeout(() => {
				onClearSaveChip();
			}, 1200);
		}
	};

	const handleAskAiClick = async () => {
		if (aiStatusText === "Configure AI in Dashboard" && callbacks.onOpenAiSettings) {
			callbacks.onOpenAiSettings();
			return;
		}
		if (!state.aiChip || !callbacks.onAskAiDraft) return;
		const target = state.aiChip;
		setAiDraftingFieldId(target.fieldId);
		setAiStatusText(null);
		setAiStatusIsError(false);
		const res = await callbacks.onAskAiDraft(target);
		setAiDraftingFieldId(null);
		if (res.ok) {
			setAiStatusText("Drafted");
			setAiStatusIsError(false);
			window.setTimeout(() => {
				setAiStatusText(null);
			}, 1500);
		} else {
			setAiStatusText(formatAiErrorFeedback(res.error));
			setAiStatusIsError(true);
			window.setTimeout(() => {
				setAiStatusText(null);
				setAiStatusIsError(false);
			}, AI_ERROR_DISPLAY_MS);
		}
	};

	const chip = state.saveChip;
	const showChip =
		chip !== null &&
		chip.value.trim().length > 0 &&
		chip.value.trim().length < MAX_FACTUAL_SAVE_LENGTH;

	const aiChip = state.aiChip;
	const showAiChip = aiChip !== null && Boolean(callbacks.onAskAiDraft);
	const isAiDrafting = aiChip !== null && aiDraftingFieldId === aiChip.fieldId;

	const anchorRect =
		(showChip && chip ? chip.rect : null) ?? (showAiChip && aiChip ? aiChip.rect : null);
	const groupTop = anchorRect ? Math.max(8, anchorRect.top - 32) : 0;
	const groupLeft = anchorRect
		? Math.min(window.innerWidth - 12, Math.max(120, anchorRect.right))
		: 0;

	return (
		<>
			{(showAiChip || showChip) && anchorRect ? (
				<div className="pipo-chip-group" style={{ top: `${groupTop}px`, left: `${groupLeft}px` }}>
					{showAiChip && aiChip ? (
						<button
							type="button"
							className={`pipo-ai-chip ${aiStatusIsError ? "pipo-ai-chip--error" : ""}`}
							onMouseDown={(e) => {
								e.preventDefault();
							}}
							onClick={() => void handleAskAiClick()}
							disabled={isAiDrafting}
							aria-label={`Ask Pipo to draft answer for ${aiChip.label || "field"}`}
						>
							{isAiDrafting ? "Drafting..." : (aiStatusText ?? "✨ Ask Pipo")}
						</button>
					) : null}

					{showChip && chip ? (
						<button
							type="button"
							className={`pipo-save-chip ${savedFieldId === chip.fieldId ? "pipo-save-chip--saved" : ""}`}
							onMouseDown={(e) => {
								// Prevent input blur before click fires
								e.preventDefault();
							}}
							onClick={() => void handleSaveClick()}
							disabled={savedFieldId === chip.fieldId}
							aria-label={`Save answer for ${chip.label || "field"} to PipoApply dictionary`}
						>
							{savedFieldId === chip.fieldId ? "Saved" : "+ Save"}
						</button>
					) : null}
				</div>
			) : null}

			{state.visible && state.totalCount > 0 ? (
				<section className="pipo-pill-container" aria-label="PipoApply status">
					{expanded ? (
						<div className="pipo-pill-actions">
							{hasMissing ? (
								<button
									type="button"
									className="pipo-btn pipo-btn--primary"
									onClick={handleJumpNext}
								>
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
								requiredMissing.length > 0
									? "pipo-dot--warning"
									: state.filledCount > 0
										? "pipo-dot--success"
										: ""
							}`}
						/>
						<span>
							{requiredMissing.length > 0
								? `PipoApply: ${state.filledCount}/${state.totalCount} filled (${requiredMissing.length} required left)`
								: `PipoApply: ${state.filledCount}/${state.totalCount} filled`}
						</span>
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
		saveChip: null,
		aiChip: null,
	};
	private themeMode: ThemeMode = "system";
	private mediaQuery: MediaQueryList | null = null;
	private storageListener:
		| ((changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void)
		| null = null;
	private mediaListener: (() => void) | null = null;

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
		const sanitizedTokensCss = (tokensCss as unknown as string).replace(/@import\s+[^;]+;\s*/g, "");
		tokensSheet.replaceSync(sanitizedTokensCss);
		const overlaySheet = new CSSStyleSheet();
		overlaySheet.replaceSync(overlayCss as unknown as string);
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

	updateFillStatus(filledCount: number, totalCount: number, missingFields: DetectedField[]): void {
		this.state = {
			...this.state,
			visible: totalCount > 0,
			filledCount,
			totalCount,
			missingFields,
		};
		this.mount();
		this.render();
	}

	setSaveChip(target: SaveChipTarget | null): void {
		if (
			target &&
			(target.value.trim().length === 0 || target.value.trim().length >= MAX_FACTUAL_SAVE_LENGTH)
		) {
			this.state = { ...this.state, saveChip: null };
		} else {
			this.state = { ...this.state, saveChip: target };
		}
		if (this.state.saveChip) {
			this.mount();
		}
		this.render();
	}

	setAiChip(target: AiChipTarget | null): void {
		this.state = { ...this.state, aiChip: target };
		if (target) {
			this.mount();
		}
		this.render();
	}

	dismiss(): void {
		this.state = { ...this.state, visible: false };
		this.render();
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
				onClearSaveChip={() => this.setSaveChip(null)}
			/>,
		);
	}
}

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
}

export interface OverlayCallbacks {
	onJumpToField: (field: DetectedField) => void;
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
	const [expanded, setExpanded] = useState(false);
	const [missingIndex, setMissingIndex] = useState(0);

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

	return (
		<>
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
			/>,
		);
	}
}

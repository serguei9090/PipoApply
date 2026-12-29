/// <reference types="vite/client" />
import { useEffect, useRef, useState } from "react";
import { type Root, createRoot } from "react-dom/client";
import { type PauseableTimer, createPauseableTimer } from "../components/ui/toastTimer";
import { isActionableAiError } from "../core/ai";
import {
	formatAttentionReason,
	formatManualGuidance,
	formatReviewValuePreview,
	isFieldNeedingReview,
} from "../core/engine";
import { getGateReadiness } from "../core/profile/fillReadiness";
import {
	type DetectedField,
	type GateSeverity,
	type OverlayCorner,
	OverlayCornerSchema,
	type ThemeMode,
} from "../core/schema";
import tokensCss from "../styles/tokens.css";
import overlayCss from "./overlay.css";

export const OVERLAY_HOST_ID = "pipoapply-overlay-host";
const OVERLAY_ACTIONS_ID = "pipo-pill-actions";
const OVERLAY_ATTENTION_DETAIL_ID = "pipo-attention-detail";
const OVERLAY_DETAIL_OVERFLOW_THRESHOLD_CHARS = 80;

export const OVERLAY_CORNER_CYCLE: readonly OverlayCorner[] = [
	"bottom-right",
	"bottom-left",
	"top-left",
	"top-right",
];

const OVERLAY_CORNER_LABELS: Record<OverlayCorner, string> = {
	"bottom-right": "bottom right",
	"bottom-left": "bottom left",
	"top-left": "top left",
	"top-right": "top right",
};

export function getNextOverlayCorner(current: OverlayCorner): OverlayCorner {
	const index = OVERLAY_CORNER_CYCLE.indexOf(current);
	if (index === -1) return "bottom-right";
	return OVERLAY_CORNER_CYCLE[(index + 1) % OVERLAY_CORNER_CYCLE.length] ?? "bottom-right";
}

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
	corner: OverlayCorner;
	collapsed: boolean;
	filledCount: number;
	totalCount: number;
	missingFields: DetectedField[];
	uncertainFields: DetectedField[];
	manualFailureFields: DetectedField[];
	attentionCount: number;
	focusedTextField: DetectedField | null;
	aiConfigured: boolean;
	hasCaptcha: boolean;
	hasLoginWall: boolean;
	gateSeverity: GateSeverity;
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
	onConfirmField?: (field: DetectedField) => Promise<void> | void;
	onAskAiDraft?: (field: DetectedField) => Promise<{
		ok: boolean;
		truncated?: boolean;
		originalLength?: number;
		maxLength?: number;
		error?: string;
		code?: string;
	}>;
	onOpenAiSettings?: () => void;
	onFillPage?: () => Promise<void> | void;
	onFillAnyway?: () => Promise<void> | void;
	onCancelFill?: () => void;
	onRescan?: () => Promise<void> | void;
	onFinishSetup?: () => Promise<void> | void;
	onSelectVariant?: (variantId: string) => Promise<void> | void;
	onUndoLastFill?: () => Promise<string | undefined> | string | undefined;
	onChangeCorner?: (corner: OverlayCorner) => Promise<void> | void;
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
		gateSeverity: state.gateSeverity,
	});
	if (gate.isBlockedByGate && gate.gateLabel) {
		return `PipoApply: ${gate.gateLabel}`;
	}
	if (gate.effectiveSeverity === "advisory" && state.totalCount === 0 && gate.gateLabel) {
		return `PipoApply: ${gate.gateLabel}`;
	}
	const statusParts: string[] = [];
	if (attentionCount > 0) {
		statusParts.push(`${attentionCount} ${attentionCount === 1 ? "needs" : "need"} attention`);
	}
	if (state.truncatedCount > 0) {
		statusParts.push(`${state.truncatedCount} truncated`);
	}
	const statusSuffix = statusParts.length > 0 ? ` (${statusParts.join(" · ")})` : "";
	if (state.filledCount > 0) {
		return `PipoApply: ${state.filledCount}/${state.totalCount} filled${statusSuffix}`;
	}
	if (statusParts.length > 0) {
		return `PipoApply: ${state.totalCount} fields ready${statusSuffix}`;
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
	const gate = getGateReadiness({
		hasCaptcha: state.hasCaptcha,
		hasLoginWall: state.hasLoginWall,
		gateSeverity: state.gateSeverity,
	});
	if (gate.isBlockedByGate && gate.liveAnnouncement) {
		return gate.liveAnnouncement;
	}
	if (state.filledCount > 0) {
		const statusParts: string[] = [];
		if (attentionCount > 0) {
			statusParts.push(`${attentionCount} ${attentionCount === 1 ? "needs" : "need"} attention`);
		}
		if (state.truncatedCount > 0) {
			statusParts.push(`${state.truncatedCount} truncated`);
		}
		const statusSuffix = statusParts.length > 0 ? ` (${statusParts.join(" · ")})` : "";
		return `PipoApply: ${state.filledCount}/${state.totalCount} filled${statusSuffix}`;
	}
	if (gate.effectiveSeverity === "advisory" && gate.liveAnnouncement) {
		return gate.liveAnnouncement;
	}
	return "";
}

function DraftErrorIcon() {
	return (
		<svg
			className="pipo-draft-error-icon"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<circle cx="12" cy="12" r="10" />
			<path d="M12 8v4" />
			<path d="M12 16h.01" />
		</svg>
	);
}

function GateNoticeIcon({ isLoginOnly }: { isLoginOnly: boolean }) {
	if (isLoginOnly) {
		return (
			<svg
				className="pipo-gate-notice-icon"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				strokeWidth="2"
				strokeLinecap="round"
				strokeLinejoin="round"
				aria-hidden="true"
			>
				<rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
				<path d="M7 11V7a5 5 0 0 1 10 0v4" />
			</svg>
		);
	}
	return (
		<svg
			className="pipo-gate-notice-icon"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
			<path d="M12 8v4" />
			<path d="M12 16h.01" />
		</svg>
	);
}

function PillChevronIcon() {
	return (
		<svg
			className="pipo-pill-chevron"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d="m18 15-6-6-6 6" />
		</svg>
	);
}

function CornerDockIcon() {
	return (
		<svg
			className="pipo-pill-corner-icon"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<rect x="3" y="4" width="18" height="16" rx="2" />
			<rect x="12" y="11" width="6" height="5" rx="1" fill="currentColor" stroke="none" />
		</svg>
	);
}

function EdgeTabChevronIcon({ side }: { side: "left" | "right" }) {
	return (
		<svg
			className="pipo-edge-tab-icon"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			{side === "right" ? <path d="m15 18-6-6 6-6" /> : <path d="m9 18 6-6-6-6" />}
		</svg>
	);
}

function AttentionNavChevronIcon({ direction }: { direction: "prev" | "next" }) {
	return (
		<svg
			className="pipo-attention-nav-icon"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			{direction === "prev" ? <path d="m15 18-6-6 6-6" /> : <path d="m9 18 6-6-6-6" />}
		</svg>
	);
}

function OverlayView({
	state,
	callbacks,
	onCycleCorner,
	onHide,
	onRestore,
	onUndoSaveToast,
	onDismissSaveToast,
	onPauseSaveToastTimer,
	onResumeSaveToastTimer,
	onSaveToastFocusOrigin,
	onOverlayFocusOrigin,
}: {
	state: OverlayState;
	callbacks: OverlayCallbacks;
	onCycleCorner: () => void;
	onHide: () => void;
	onRestore: () => void;
	onUndoSaveToast: () => Promise<void> | void;
	onDismissSaveToast: () => void;
	onPauseSaveToastTimer: (reason: string) => void;
	onResumeSaveToastTimer: (reason: string) => void;
	onSaveToastFocusOrigin: (element: HTMLElement) => void;
	onOverlayFocusOrigin: (element: HTMLElement) => void;
}) {
	const [expanded, setExpanded] = useState(false);
	const [attentionIndex, setAttentionIndex] = useState(0);
	const [drafting, setDrafting] = useState(false);
	const [draftNote, setDraftNote] = useState<string | null>(null);
	const [draftError, setDraftError] = useState<{
		message: string;
		actionable: boolean;
	} | null>(null);
	const [draftAnnouncement, setDraftAnnouncement] = useState<{
		text: string;
		isError: boolean;
	} | null>(null);
	const draftTimerRef = useRef<number | null>(null);
	const [undoing, setUndoing] = useState(false);
	const [rescanning, setRescanning] = useState(false);
	const [confirming, setConfirming] = useState(false);
	const [undoingSaveToast, setUndoingSaveToast] = useState(false);
	const toggleButtonRef = useRef<HTMLButtonElement | null>(null);
	const edgeTabRef = useRef<HTMLButtonElement | null>(null);
	const pendingFocusTargetRef = useRef<"pill" | "edge-tab" | null>(null);
	const askPipoButtonRef = useRef<HTMLButtonElement | null>(null);
	const jumpedFieldIdRef = useRef<string | null>(null);

	useEffect(() => {
		if (state.collapsed) {
			setExpanded(false);
			if (pendingFocusTargetRef.current === "edge-tab") {
				pendingFocusTargetRef.current = null;
				edgeTabRef.current?.focus();
			}
		} else if (pendingFocusTargetRef.current === "pill") {
			pendingFocusTargetRef.current = null;
			toggleButtonRef.current?.focus();
		}
	}, [state.collapsed]);

	const dismissDraftError = () => {
		setDraftError(null);
		setDraftAnnouncement((prev) => (prev?.isError ? null : prev));
		if (askPipoButtonRef.current) {
			askPipoButtonRef.current.focus();
		} else {
			toggleButtonRef.current?.focus();
		}
	};

	useEffect(() => {
		if (!state.aiConfigured || !state.visible) {
			setDraftError(null);
			setDraftAnnouncement((prev) => (prev?.isError ? null : prev));
		}
	}, [state.aiConfigured, state.visible]);

	useEffect(() => {
		return () => {
			if (draftTimerRef.current !== null) {
				window.clearTimeout(draftTimerRef.current);
			}
		};
	}, []);

	const manualFailureIds = new Set(state.manualFailureFields.map((f) => f.fieldId));
	const requiredMissing = state.missingFields.filter(
		(f) => f.required && !manualFailureIds.has(f.fieldId),
	);
	const uncertain = state.uncertainFields.filter((f) => !manualFailureIds.has(f.fieldId));
	const attentionList = [...uncertain, ...requiredMissing, ...state.manualFailureFields];
	const attentionCount = state.attentionCount;
	const hasAttention = attentionList.length > 0;
	const activeAttentionIndex = hasAttention ? attentionIndex % attentionList.length : 0;
	const activeAttentionField = hasAttention ? (attentionList[activeAttentionIndex] ?? null) : null;
	const isReviewableActiveField = Boolean(
		activeAttentionField && isFieldNeedingReview(activeAttentionField),
	);
	const canConfirmActiveField = Boolean(isReviewableActiveField && callbacks.onConfirmField);
	const activeAttentionReason = activeAttentionField
		? formatAttentionReason(activeAttentionField)
		: "";
	const activeAttentionPreview =
		activeAttentionField && isReviewableActiveField
			? formatReviewValuePreview(activeAttentionField)
			: null;
	const activeAttentionManualGuidance =
		activeAttentionField && !isReviewableActiveField && activeAttentionField.needsManual
			? formatManualGuidance(activeAttentionField)
			: null;
	const attentionPositionLabel =
		attentionList.length === 1
			? "1 flagged field"
			: `Flagged field ${activeAttentionIndex + 1} of ${attentionList.length}`;
	const activeAttentionFieldId = activeAttentionField?.fieldId ?? null;
	const activeAttentionDetailText = activeAttentionPreview ?? activeAttentionManualGuidance ?? "";
	const attentionDetailKey = `${activeAttentionFieldId ?? ""}:${activeAttentionDetailText}`;
	const attentionDetailRef = useRef<HTMLParagraphElement>(null);
	const prevAttentionDetailKeyRef = useRef(attentionDetailKey);
	const [attentionDetailExpanded, setAttentionDetailExpanded] = useState(false);
	const [attentionDetailOverflow, setAttentionDetailOverflow] = useState(false);

	if (prevAttentionDetailKeyRef.current !== attentionDetailKey) {
		prevAttentionDetailKeyRef.current = attentionDetailKey;
		if (attentionDetailExpanded) {
			setAttentionDetailExpanded(false);
		}
	}

	useEffect(() => {
		if (!expanded || !activeAttentionDetailText || attentionDetailExpanded) {
			if (!activeAttentionDetailText) {
				setAttentionDetailOverflow(false);
			}
			return;
		}
		const el = attentionDetailRef.current;
		if (!el) return;

		const measureOverflow = () => {
			if (!attentionDetailRef.current) return;
			const { clientHeight, scrollHeight } = attentionDetailRef.current;
			if (clientHeight > 0) {
				setAttentionDetailOverflow(scrollHeight > clientHeight + 1);
			} else {
				setAttentionDetailOverflow(
					activeAttentionDetailText.trim().length > OVERLAY_DETAIL_OVERFLOW_THRESHOLD_CHARS ||
						activeAttentionDetailText.includes("\n"),
				);
			}
		};

		measureOverflow();

		if (typeof ResizeObserver === "undefined") {
			return;
		}

		const observer = new ResizeObserver(() => {
			measureOverflow();
		});
		observer.observe(el);
		return () => {
			observer.disconnect();
		};
	}, [expanded, activeAttentionDetailText, attentionDetailExpanded]);

	useEffect(() => {
		if (state.filling) {
			jumpedFieldIdRef.current = null;
			return;
		}
		if (activeAttentionFieldId !== jumpedFieldIdRef.current) {
			jumpedFieldIdRef.current = null;
		}
	}, [state.filling, activeAttentionFieldId]);

	const handleJumpToActiveField = () => {
		if (!activeAttentionField) return;
		callbacks.onJumpToField(activeAttentionField);
		jumpedFieldIdRef.current = activeAttentionField.fieldId;
	};

	const handleReviewPrevious = () => {
		const targets = hasAttention ? attentionList : state.missingFields;
		if (targets.length === 0) return;
		const prevIndex =
			targets.length > 1 ? (activeAttentionIndex - 1 + targets.length) % targets.length : 0;
		const target = targets[prevIndex];
		if (target) {
			jumpedFieldIdRef.current = target.fieldId;
			callbacks.onJumpToField(target);
			setAttentionIndex(prevIndex);
		}
	};

	const handleReviewNext = () => {
		const targets = hasAttention ? attentionList : state.missingFields;
		if (targets.length === 0) return;
		const nextIndex = targets.length > 1 ? (activeAttentionIndex + 1) % targets.length : 0;
		const target = targets[nextIndex];
		if (target) {
			jumpedFieldIdRef.current = target.fieldId;
			callbacks.onJumpToField(target);
			setAttentionIndex(nextIndex);
		}
	};

	const handleToggleExpanded = () => {
		setExpanded((prev) => !prev);
	};

	const handlePillReview = () => {
		const targets = hasAttention ? attentionList : state.missingFields;
		if (targets.length === 0) return;
		const currentTarget = targets[activeAttentionIndex];
		if (!expanded) {
			if (currentTarget) {
				jumpedFieldIdRef.current = currentTarget.fieldId;
				callbacks.onJumpToField(currentTarget);
			}
			setExpanded(true);
			return;
		}
		if (currentTarget && jumpedFieldIdRef.current !== currentTarget.fieldId) {
			jumpedFieldIdRef.current = currentTarget.fieldId;
			callbacks.onJumpToField(currentTarget);
			return;
		}
		handleReviewNext();
	};

	const handleConfirmActiveField = async () => {
		if (!activeAttentionField || !canConfirmActiveField || confirming) return;
		const confirmedFieldId = activeAttentionField.fieldId;
		const remainingTargets = attentionList.filter((f) => f.fieldId !== confirmedFieldId);
		setConfirming(true);
		try {
			await callbacks.onConfirmField?.(activeAttentionField);
			if (remainingTargets.length > 0) {
				const nextIndex = activeAttentionIndex % remainingTargets.length;
				const nextField = remainingTargets[nextIndex];
				setAttentionIndex(nextIndex);
				if (nextField) {
					jumpedFieldIdRef.current = nextField.fieldId;
					callbacks.onJumpToField(nextField);
				}
			} else {
				jumpedFieldIdRef.current = null;
			}
		} finally {
			setConfirming(false);
		}
	};

	const handleAskPipo = async () => {
		const targetField = state.focusedTextField;
		if (!state.aiConfigured || !targetField || !callbacks.onAskAiDraft || drafting) return;
		if (draftTimerRef.current !== null) {
			window.clearTimeout(draftTimerRef.current);
			draftTimerRef.current = null;
		}
		setDrafting(true);
		setDraftNote(null);
		setDraftError(null);
		setDraftAnnouncement(null);
		try {
			const res = await callbacks.onAskAiDraft(targetField);
			if (res.ok) {
				const maxLen = res.maxLength ?? targetField.maxLength ?? null;
				const noteText = res.truncated ? "Drafted (trimmed)" : "Drafted!";
				const announcementText = res.truncated
					? maxLen
						? `Drafted and trimmed to ${maxLen} characters.`
						: "Drafted and trimmed to max length."
					: "Drafted!";
				setDraftNote(noteText);
				setDraftAnnouncement({ text: announcementText, isError: false });
				callbacks.onJumpToField(targetField);
				draftTimerRef.current = window.setTimeout(
					() => {
						setDraftNote(null);
						setDraftAnnouncement(null);
						draftTimerRef.current = null;
					},
					res.truncated ? 3000 : 1800,
				);
			} else {
				const errText = res.error?.trim() || "AI drafting failed.";
				setDraftError({
					message: errText,
					actionable: isActionableAiError(errText, res.code),
				});
				setDraftAnnouncement({ text: errText, isError: true });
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

	const handleRescan = async () => {
		if (!callbacks.onRescan || rescanning || state.filling) return;
		setRescanning(true);
		try {
			await callbacks.onRescan();
		} finally {
			setRescanning(false);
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
		gateSeverity: state.gateSeverity,
	});
	const isGated = gate.isBlockedByGate;
	const isAdvisory = gate.effectiveSeverity === "advisory";
	const isLoginOnlyGate = isGated && gate.hasLoginWall && !gate.hasCaptcha;
	const isFillDisabled = isGated || !state.canFillProfile;
	const isFillAnywayDisabled = state.filling || rescanning || !state.canFillProfile;
	const showAskPipo = Boolean(
		state.aiConfigured &&
			state.focusedTextField &&
			callbacks.onAskAiDraft &&
			!state.filling &&
			!isGated,
	);
	const actionsMounted = expanded || showAskPipo;
	const selectedVariantId = state.activeVariantId ?? state.variants[0]?.id ?? "";
	const showPill =
		state.visible &&
		(state.totalCount > 0 || gate.effectiveSeverity !== "none" || Boolean(state.statusNotice));
	const showSaveToast = Boolean(state.saveToast);
	const pillLabel = formatPillLabel(state, attentionCount);
	const liveAnnouncement = formatLiveAnnouncement(state, attentionCount);
	const dotClassName = `pipo-dot ${
		state.filling
			? "pipo-dot--filling"
			: isGated
				? "pipo-dot--danger"
				: isAdvisory || attentionCount > 0 || !state.canFillProfile || state.truncatedCount > 0
					? "pipo-dot--warning"
					: state.filledCount > 0
						? "pipo-dot--success"
						: ""
	}`;
	const nextCorner = getNextOverlayCorner(state.corner);
	const edgeSide: "left" | "right" =
		state.corner === "bottom-left" || state.corner === "top-left" ? "left" : "right";

	if (!showPill && !showSaveToast) {
		return null;
	}

	return (
		<section
			className="pipo-pill-container"
			data-corner={state.corner}
			data-collapsed={state.collapsed ? "true" : "false"}
			aria-label="PipoApply status"
			onFocus={(e) => {
				if (
					e.relatedTarget instanceof HTMLElement &&
					e.relatedTarget.isConnected &&
					!e.currentTarget.contains(e.relatedTarget) &&
					e.relatedTarget !== document.body
				) {
					onOverlayFocusOrigin(e.relatedTarget);
				}
			}}
			onKeyDown={(e) => {
				if (e.key !== "Escape") return;
				if (draftError) {
					e.preventDefault();
					e.stopPropagation();
					dismissDraftError();
					return;
				}
				if (expanded) {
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
			{showPill ? (
				state.collapsed ? (
					<button
						ref={edgeTabRef}
						type="button"
						className="pipo-edge-tab"
						data-testid="pipo-edge-tab"
						aria-label={`Restore PipoApply assistant (${pillLabel})`}
						title="Show PipoApply assistant"
						onClick={(e) => {
							if (!isTrustedInteraction(e)) return;
							pendingFocusTargetRef.current = "pill";
							onRestore();
						}}
					>
						<span className={dotClassName} aria-hidden="true" />
						<EdgeTabChevronIcon side={edgeSide} />
					</button>
				) : (
					<>
						<div className="pipo-pill">
							<button
								type="button"
								className="pipo-pill-corner-btn"
								data-testid="pipo-corner-btn"
								aria-label={`Move assistant to ${OVERLAY_CORNER_LABELS[nextCorner]} corner`}
								title="Move corner"
								onClick={(e) => {
									if (!isTrustedInteraction(e)) return;
									onCycleCorner();
								}}
							>
								<CornerDockIcon />
							</button>
							<button
								ref={toggleButtonRef}
								type="button"
								className="pipo-pill-status"
								onClick={(e) => {
									if (!isTrustedInteraction(e)) return;
									handleToggleExpanded();
								}}
								aria-expanded={expanded}
								aria-controls={actionsMounted ? OVERLAY_ACTIONS_ID : undefined}
							>
								<span className={dotClassName} />
								<span className="pipo-pill-label" title={pillLabel}>
									{pillLabel}
								</span>
								<PillChevronIcon />
							</button>
							<span className="pipo-pill-divider" aria-hidden="true" />
							<span className="pipo-pill-inline-actions">
								{hasAttention && !state.filling && !isGated ? (
									<button
										type="button"
										className="pipo-pill-link pipo-pill-link--primary"
										onClick={(e) => {
											if (!isTrustedInteraction(e)) return;
											handlePillReview();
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
										pendingFocusTargetRef.current = "edge-tab";
										onHide();
									}}
								>
									Hide
								</button>
							</span>
						</div>

						{actionsMounted ? (
							<div id={OVERLAY_ACTIONS_ID} className="pipo-pill-actions">
								{expanded && gate.overlayNotice ? (
									isGated ? (
										<div
											role="alert"
											data-gate-severity="blocking"
											className="pipo-gate-notice pipo-gate-notice--danger"
										>
											<GateNoticeIcon isLoginOnly={isLoginOnlyGate} />
											<span>{gate.overlayNotice}</span>
										</div>
									) : (
										<output
											data-gate-severity="advisory"
											className="pipo-gate-notice pipo-gate-notice--warning"
										>
											<GateNoticeIcon isLoginOnly={false} />
											<span>{gate.overlayNotice}</span>
										</output>
									)
								) : null}

								{expanded && activeAttentionField && !state.filling && !isGated ? (
									<div className="pipo-attention-card" data-testid="pipo-attention-card">
										<div className="pipo-attention-header">
											<div className="pipo-attention-meta">
												<span className="pipo-attention-eyebrow">{attentionPositionLabel}</span>
												<span className="pipo-attention-label">
													{activeAttentionField.label ||
														activeAttentionField.name ||
														activeAttentionField.fieldId}
												</span>
											</div>
											{attentionList.length > 1 ? (
												<div className="pipo-attention-nav">
													<button
														type="button"
														className="pipo-attention-nav-btn"
														data-testid="pipo-attention-prev"
														aria-label="Previous flagged field"
														title="Previous flagged field"
														onClick={(e) => {
															if (!isTrustedInteraction(e)) return;
															handleReviewPrevious();
														}}
													>
														<AttentionNavChevronIcon direction="prev" />
													</button>
													<button
														type="button"
														className="pipo-attention-nav-btn"
														data-testid="pipo-attention-next"
														aria-label="Next flagged field"
														title="Next flagged field"
														onClick={(e) => {
															if (!isTrustedInteraction(e)) return;
															handleReviewNext();
														}}
													>
														<AttentionNavChevronIcon direction="next" />
													</button>
												</div>
											) : null}
										</div>
										<div className="pipo-attention-reason-row">
											<span className="pipo-attention-reason">{activeAttentionReason}</span>
										</div>
										{activeAttentionPreview ? (
											<div className="pipo-attention-text-group">
												<p
													ref={attentionDetailRef}
													id={OVERLAY_ATTENTION_DETAIL_ID}
													className={`pipo-attention-preview${
														attentionDetailExpanded ? " pipo-attention-preview--expanded" : ""
													}`}
													data-testid="pipo-attention-preview"
												>
													{activeAttentionPreview}
												</p>
												{attentionDetailOverflow || attentionDetailExpanded ? (
													<button
														type="button"
														className="pipo-attention-toggle"
														data-testid="pipo-attention-toggle"
														aria-expanded={attentionDetailExpanded}
														aria-controls={OVERLAY_ATTENTION_DETAIL_ID}
														onClick={(e) => {
															if (!isTrustedInteraction(e)) return;
															setAttentionDetailExpanded((prev) => !prev);
														}}
													>
														{attentionDetailExpanded ? "Show less" : "Show more"}
													</button>
												) : null}
											</div>
										) : activeAttentionManualGuidance ? (
											<div className="pipo-attention-text-group">
												<p
													ref={attentionDetailRef}
													id={OVERLAY_ATTENTION_DETAIL_ID}
													className={`pipo-attention-guidance${
														attentionDetailExpanded ? " pipo-attention-guidance--expanded" : ""
													}`}
													data-testid="pipo-attention-guidance"
												>
													{activeAttentionManualGuidance}
												</p>
												{attentionDetailOverflow || attentionDetailExpanded ? (
													<button
														type="button"
														className="pipo-attention-toggle"
														data-testid="pipo-attention-toggle"
														aria-expanded={attentionDetailExpanded}
														aria-controls={OVERLAY_ATTENTION_DETAIL_ID}
														onClick={(e) => {
															if (!isTrustedInteraction(e)) return;
															setAttentionDetailExpanded((prev) => !prev);
														}}
													>
														{attentionDetailExpanded ? "Show less" : "Show more"}
													</button>
												) : null}
											</div>
										) : null}
										<div className="pipo-attention-actions">
											{canConfirmActiveField ? (
												<button
													type="button"
													className="pipo-btn pipo-btn--primary pipo-attention-btn"
													disabled={confirming}
													onClick={(e) => {
														if (!isTrustedInteraction(e) || confirming) return;
														void handleConfirmActiveField();
													}}
												>
													{confirming ? "Confirming..." : "Confirm"}
												</button>
											) : null}
											<button
												type="button"
												className="pipo-btn pipo-attention-btn"
												onClick={(e) => {
													if (!isTrustedInteraction(e)) return;
													handleJumpToActiveField();
												}}
											>
												Jump to field
											</button>
										</div>
									</div>
								) : null}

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
										disabled={rescanning || state.filling}
										onClick={(e) => {
											if (!isTrustedInteraction(e) || rescanning || state.filling) return;
											void handleRescan();
										}}
									>
										{rescanning ? "Scanning..." : "Rescan Page"}
									</button>
								) : null}

								{expanded && isGated && !state.filling && callbacks.onFillAnyway ? (
									<button
										type="button"
										className="pipo-btn pipo-btn--danger"
										disabled={isFillAnywayDisabled}
										onClick={(e) => {
											if (!isTrustedInteraction(e) || isFillAnywayDisabled) return;
											void callbacks.onFillAnyway?.();
										}}
									>
										Fill Anyway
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
										ref={askPipoButtonRef}
										type="button"
										className="pipo-btn"
										disabled={drafting}
										onClick={(e) => {
											if (!isTrustedInteraction(e)) return;
											void handleAskPipo();
										}}
									>
										{drafting ? "Thinking..." : (draftNote ?? "✨ Ask Pipo")}
									</button>
								) : null}
							</div>
						) : null}

						{draftError ? (
							<section
								aria-label="Ask Pipo error"
								className="pipo-draft-error"
								data-testid="pipo-draft-error-popover"
							>
								<DraftErrorIcon />
								<div className="pipo-draft-error-body">
									<p className="pipo-draft-error-msg">{draftError.message}</p>
									<div className="pipo-draft-error-actions">
										{draftError.actionable && callbacks.onOpenAiSettings ? (
											<button
												type="button"
												className="pipo-btn pipo-btn--primary"
												onClick={(e) => {
													if (!isTrustedInteraction(e)) return;
													callbacks.onOpenAiSettings?.();
												}}
											>
												Configure AI
											</button>
										) : null}
										<button
											type="button"
											className="pipo-pill-link"
											onClick={(e) => {
												if (!isTrustedInteraction(e)) return;
												dismissDraftError();
											}}
										>
											Dismiss
										</button>
									</div>
								</div>
							</section>
						) : null}
					</>
				)
			) : null}

			{state.saveToast ? (
				<output
					className="pipo-save-toast"
					aria-live="polite"
					data-testid="pipo-save-toast"
					onMouseEnter={() => onPauseSaveToastTimer("hover")}
					onMouseLeave={() => onResumeSaveToastTimer("hover")}
					onPointerEnter={() => onPauseSaveToastTimer("hover")}
					onPointerLeave={() => onResumeSaveToastTimer("hover")}
					onFocus={(e) => {
						if (
							e.relatedTarget instanceof HTMLElement &&
							!e.currentTarget.contains(e.relatedTarget) &&
							e.relatedTarget !== document.body
						) {
							onSaveToastFocusOrigin(e.relatedTarget);
						}
						onPauseSaveToastTimer("focus");
					}}
					onBlur={(e) => {
						if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
							onResumeSaveToastTimer("focus");
						}
					}}
					onKeyDown={(e) => {
						if (e.key === "Escape") {
							e.preventDefault();
							e.stopPropagation();
							onDismissSaveToast();
						}
					}}
				>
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
		corner: "bottom-right",
		collapsed: false,
		filledCount: 0,
		totalCount: 0,
		missingFields: [],
		uncertainFields: [],
		manualFailureFields: [],
		attentionCount: 0,
		focusedTextField: null,
		aiConfigured: false,
		hasCaptcha: false,
		hasLoginWall: false,
		gateSeverity: "none",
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
	private saveToastTimer: PauseableTimer | null = null;
	private saveToastPauseReasons = new Set<string>();
	private saveToastVisibilityListener: (() => void) | null = null;
	private saveToastPreviousFocus: HTMLElement | null = null;
	private overlayPreviousFocus: HTMLElement | null = null;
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
				const rawSettings = result.settings as
					| { theme?: ThemeMode; overlayCorner?: OverlayCorner }
					| undefined;
				if (rawSettings?.theme) {
					this.themeMode = rawSettings.theme;
					if (this.host) {
						applyThemeToHost(this.host, this.themeMode);
					}
				}
				const parsedCorner = OverlayCornerSchema.safeParse(rawSettings?.overlayCorner);
				if (parsedCorner.success) {
					this.setCorner(parsedCorner.data);
				}
			});

			this.storageListener = (changes, areaName) => {
				if (areaName !== "local" || !changes.settings) return;
				const next = changes.settings.newValue as
					| { theme?: ThemeMode; overlayCorner?: OverlayCorner }
					| undefined;
				if (next?.theme) {
					this.themeMode = next.theme;
					if (this.host) {
						applyThemeToHost(this.host, this.themeMode);
					}
				}
				const parsedCorner = OverlayCornerSchema.safeParse(next?.overlayCorner);
				if (parsedCorner.success) {
					this.setCorner(parsedCorner.data);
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
		options?: {
			hasCaptcha?: boolean;
			hasLoginWall?: boolean;
			gateSeverity?: GateSeverity;
			truncatedCount?: number;
			manualFailureFields?: DetectedField[];
		},
	): void {
		const nextManualFailureFields = options?.manualFailureFields ?? [];
		const manualFailureIds = new Set(nextManualFailureFields.map((f) => f.fieldId));
		const requiredMissingCount = missingFields.filter(
			(f) => f.required && !manualFailureIds.has(f.fieldId),
		).length;
		const uncertain = uncertainFields.filter((f) => !manualFailureIds.has(f.fieldId));
		const attentionCount = requiredMissingCount + uncertain.length + nextManualFailureFields.length;
		const derivedTruncatedCount = uncertain.filter((f) => f.attentionReason === "truncated").length;
		const nextTruncatedCount =
			options?.truncatedCount !== undefined ? options.truncatedCount : derivedTruncatedCount;
		const nextHasCaptcha = options?.hasCaptcha ?? this.state.hasCaptcha;
		const nextHasLoginWall = options?.hasLoginWall ?? this.state.hasLoginWall;
		const nextGateSeverity: GateSeverity =
			options?.gateSeverity !== undefined
				? options.gateSeverity
				: options?.hasCaptcha !== undefined || options?.hasLoginWall !== undefined
					? nextHasCaptcha || nextHasLoginWall
						? "blocking"
						: "none"
					: this.state.gateSeverity;
		const gate = getGateReadiness({
			hasCaptcha: nextHasCaptcha,
			hasLoginWall: nextHasLoginWall,
			gateSeverity: nextGateSeverity,
		});
		const hasActiveContent = totalCount > 0 || gate.effectiveSeverity !== "none";
		const shouldShow = this.enabled && !this.dismissed && hasActiveContent;
		this.state = {
			...this.state,
			visible: shouldShow,
			filledCount,
			totalCount,
			missingFields,
			uncertainFields: uncertain,
			manualFailureFields: nextManualFailureFields,
			attentionCount,
			hasCaptcha: nextHasCaptcha,
			hasLoginWall: nextHasLoginWall,
			gateSeverity: nextGateSeverity,
			truncatedCount: nextTruncatedCount,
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
				this.state = { ...this.state, visible: true, collapsed: false };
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
		const gate = getGateReadiness({
			hasCaptcha: this.state.hasCaptcha,
			hasLoginWall: this.state.hasLoginWall,
			gateSeverity: this.state.gateSeverity,
		});
		const hasActiveContent = this.state.totalCount > 0 || gate.effectiveSeverity !== "none";
		const shouldShowForNotice = Boolean(message) && this.enabled;
		const shouldStayVisible = this.enabled && !this.dismissed && hasActiveContent;
		this.state = {
			...this.state,
			statusNotice: message,
			visible: shouldShowForNotice || shouldStayVisible,
			collapsed: shouldShowForNotice ? false : this.state.collapsed,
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
				const currentGate = getGateReadiness({
					hasCaptcha: this.state.hasCaptcha,
					hasLoginWall: this.state.hasLoginWall,
					gateSeverity: this.state.gateSeverity,
				});
				const keepVisible =
					this.enabled &&
					!this.dismissed &&
					(this.state.totalCount > 0 || currentGate.effectiveSeverity !== "none");
				this.state = { ...this.state, statusNotice: null, visible: keepVisible };
				if (this.host) {
					this.render();
				}
			}, durationMs);
		}
	}

	private clearSaveToastTimer(): void {
		if (this.saveToastTimer !== null) {
			this.saveToastTimer.cancel();
			this.saveToastTimer = null;
		}
		if (this.saveToastVisibilityListener && typeof document !== "undefined") {
			document.removeEventListener("visibilitychange", this.saveToastVisibilityListener);
			this.saveToastVisibilityListener = null;
		}
	}

	private captureSaveToastFocusOrigin(): void {
		const saveToastEl = this.shadow?.querySelector<HTMLElement>('[data-testid="pipo-save-toast"]');
		const shadowActive = this.shadow?.activeElement;
		if (
			shadowActive instanceof HTMLElement &&
			shadowActive !== document.body &&
			!saveToastEl?.contains(shadowActive)
		) {
			this.saveToastPreviousFocus = shadowActive;
			return;
		}
		if (typeof document !== "undefined") {
			const docActive = document.activeElement;
			if (
				docActive instanceof HTMLElement &&
				docActive !== document.body &&
				docActive !== this.host
			) {
				this.saveToastPreviousFocus = docActive;
			}
		}
	}

	private focusHostFallback(): void {
		if (typeof document === "undefined") return;
		const fallback = document.querySelector<HTMLElement>(
			"main, [role='main'], form, button, input, textarea, select, a[href]",
		);
		if (fallback && fallback !== document.body && fallback !== this.host) {
			if (fallback.tabIndex < 0 && !fallback.hasAttribute("tabindex")) {
				fallback.setAttribute("tabindex", "-1");
			}
			fallback.focus();
		}
	}

	private restoreSaveToastFocus(): void {
		const prev = this.saveToastPreviousFocus;
		if (prev?.isConnected && prev !== document.body) {
			prev.focus();
			return;
		}
		const pillStatus = this.shadow?.querySelector<HTMLElement>(".pipo-pill-status");
		if (pillStatus?.isConnected) {
			pillStatus.focus();
			return;
		}
		this.focusHostFallback();
	}

	private restoreOverlayFocus(): void {
		const prev = this.overlayPreviousFocus;
		if (
			prev?.isConnected &&
			prev !== document.body &&
			prev !== this.host &&
			!this.shadow?.contains(prev)
		) {
			prev.focus();
			return;
		}
		if (this.state.saveToast) {
			const saveToastControl =
				this.shadow?.querySelector<HTMLElement>(
					'[data-testid="pipo-save-toast"] button:not(:disabled)',
				) ?? this.shadow?.querySelector<HTMLElement>('[data-testid="pipo-save-toast"] button');
			if (saveToastControl?.isConnected) {
				saveToastControl.focus();
				return;
			}
		}
		this.focusHostFallback();
	}

	private pauseSaveToastTimer(reason: string): void {
		this.saveToastPauseReasons.add(reason);
		this.saveToastTimer?.pause(reason);
	}

	private resumeSaveToastTimer(reason: string): void {
		this.saveToastPauseReasons.delete(reason);
		this.saveToastTimer?.resume(reason);
	}

	showSaveToast(
		message: string,
		options?: { onUndo?: () => Promise<void> | void; durationMs?: number },
	): void {
		this.clearSaveToastTimer();
		if (!this.state.saveToast) {
			this.captureSaveToastFocusOrigin();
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

		const defaultDurationMs = options?.onUndo ? 0 : 3500;
		const durationMs = options?.durationMs ?? defaultDurationMs;
		if (durationMs > 0) {
			const timer = createPauseableTimer({
				durationMs,
				onTimeout: () => {
					this.dismissSaveToast();
				},
			});
			this.saveToastTimer = timer;
			for (const reason of this.saveToastPauseReasons) {
				timer.pause(reason);
			}
			if (typeof document !== "undefined") {
				if (document.visibilityState === "hidden") {
					timer.pause("visibility");
				}
				this.saveToastVisibilityListener = () => {
					if (document.visibilityState === "hidden") {
						timer.pause("visibility");
					} else {
						timer.resume("visibility");
					}
				};
				document.addEventListener("visibilitychange", this.saveToastVisibilityListener);
			}
			timer.start();
		}
	}

	dismissSaveToast(): void {
		const saveToastEl =
			this.shadow?.querySelector<HTMLElement>('[data-testid="pipo-save-toast"]') ?? null;
		const shadowActive = this.shadow?.activeElement ?? null;
		const hadFocusInside = Boolean(
			saveToastEl && shadowActive && saveToastEl.contains(shadowActive),
		);

		this.clearSaveToastTimer();
		this.saveToastPauseReasons.clear();
		this.saveToastUndoHandler = null;
		this.state = { ...this.state, saveToast: null };
		if (this.root) {
			this.render();
		}
		if (hadFocusInside) {
			this.restoreSaveToastFocus();
		}
		this.saveToastPreviousFocus = null;
	}

	setFocusedTextField(field: DetectedField | null): void {
		if (this.state.focusedTextField?.fieldId === field?.fieldId) return;
		this.state = { ...this.state, focusedTextField: field };
		if (this.host) {
			this.render();
		}
	}

	setAiConfigured(enabled: boolean): void {
		if (this.state.aiConfigured === enabled) return;
		this.state = { ...this.state, aiConfigured: enabled };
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
		const gate = getGateReadiness({
			hasCaptcha: this.state.hasCaptcha,
			hasLoginWall: this.state.hasLoginWall,
			gateSeverity: this.state.gateSeverity,
		});
		const hasActiveContent = this.state.totalCount > 0 || gate.effectiveSeverity !== "none";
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

	setCorner(corner: OverlayCorner): void {
		if (this.state.corner === corner) return;
		this.state = { ...this.state, corner };
		if (this.host) {
			this.render();
		}
	}

	getCorner(): OverlayCorner {
		return this.state.corner;
	}

	collapse(): void {
		if (this.state.collapsed) return;
		this.state = { ...this.state, collapsed: true };
		if (this.root) {
			this.render();
		}
	}

	restore(): void {
		const gate = getGateReadiness({
			hasCaptcha: this.state.hasCaptcha,
			hasLoginWall: this.state.hasLoginWall,
			gateSeverity: this.state.gateSeverity,
		});
		const hasActiveContent = this.state.totalCount > 0 || gate.effectiveSeverity !== "none";
		const shouldShow = this.enabled && hasActiveContent;
		this.dismissed = false;
		this.state = {
			...this.state,
			collapsed: false,
			visible: shouldShow || Boolean(this.state.statusNotice),
		};
		if (this.state.visible) {
			this.mount();
		}
		if (this.root) {
			this.render();
		}
	}

	isCollapsed(): boolean {
		return this.state.collapsed;
	}

	resetDismissed(): void {
		this.dismissed = false;
	}

	hide(): void {
		this.state = { ...this.state, visible: false };
		if (this.root) {
			this.render();
		}
	}

	dismiss(): void {
		const saveToastEl =
			this.shadow?.querySelector<HTMLElement>('[data-testid="pipo-save-toast"]') ?? null;
		const pillContainerEl = this.shadow?.querySelector<HTMLElement>(".pipo-pill-container") ?? null;
		const shadowActive = this.shadow?.activeElement ?? null;
		const hadFocusInsidePill = Boolean(
			shadowActive &&
				pillContainerEl?.contains(shadowActive) &&
				!saveToastEl?.contains(shadowActive),
		);

		this.dismissed = true;
		this.state = { ...this.state, visible: false };
		if (this.root) {
			this.render();
		}
		if (hadFocusInsidePill) {
			this.restoreOverlayFocus();
		}
		this.overlayPreviousFocus = null;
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
		this.clearSaveToastTimer();
		this.saveToastPauseReasons.clear();
		this.saveToastPreviousFocus = null;
		this.overlayPreviousFocus = null;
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
				onCycleCorner={() => {
					const nextCorner = getNextOverlayCorner(this.state.corner);
					this.setCorner(nextCorner);
					void this.callbacks.onChangeCorner?.(nextCorner);
				}}
				onHide={() => this.collapse()}
				onRestore={() => this.restore()}
				onUndoSaveToast={async () => {
					const handler = this.saveToastUndoHandler;
					if (!handler) return;
					this.saveToastUndoHandler = null;
					await handler();
				}}
				onDismissSaveToast={() => this.dismissSaveToast()}
				onPauseSaveToastTimer={(reason) => this.pauseSaveToastTimer(reason)}
				onResumeSaveToastTimer={(reason) => this.resumeSaveToastTimer(reason)}
				onSaveToastFocusOrigin={(element) => {
					this.saveToastPreviousFocus = element;
				}}
				onOverlayFocusOrigin={(element) => {
					if (
						element.isConnected &&
						element !== document.body &&
						element !== this.host &&
						!this.shadow?.contains(element)
					) {
						this.overlayPreviousFocus = element;
					}
				}}
			/>,
		);
	}
}

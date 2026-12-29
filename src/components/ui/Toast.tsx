import { CircleAlert, CircleCheck, Info, X } from "lucide-react";
import {
	type FocusEvent,
	type KeyboardEvent,
	useCallback,
	useEffect,
	useMemo,
	useRef,
} from "react";
import { usePauseableTimer } from "./usePauseableTimer";

export type ToastVariant = "info" | "success" | "warning" | "danger";

export interface ToastAction {
	label: string;
	onClick: () => void;
}

export interface ToastProps {
	message: string;
	variant?: ToastVariant;
	action?: ToastAction;
	onDismiss?: () => void;
	durationMs?: number;
}

const VARIANT_STYLES: Record<ToastVariant, string> = {
	info: "bg-surface text-ink border-border-strong",
	success:
		"bg-[var(--color-success-soft)] text-[var(--color-success)] border-[var(--color-success-border)]",
	warning:
		"bg-[var(--color-warning-soft)] text-[var(--color-warning)] border-[var(--color-warning-border)]",
	danger:
		"bg-[var(--color-danger-soft)] text-[var(--color-danger)] border-[var(--color-danger-border)]",
};

function focusElementSafely(element: HTMLElement): boolean {
	if (!element.isConnected || element === document.body) {
		return false;
	}
	if (element.tabIndex < 0 && !element.hasAttribute("tabindex")) {
		element.setAttribute("tabindex", "-1");
	}
	element.focus();
	return document.activeElement === element;
}

function restoreToastFocus(previousEl: HTMLElement | null, toastEl: HTMLElement | null): void {
	if (typeof document === "undefined") return;
	if (previousEl?.isConnected && previousEl !== document.body && !toastEl?.contains(previousEl)) {
		previousEl.focus();
		if (document.activeElement === previousEl) {
			return;
		}
	}
	const fallbackLandmark =
		toastEl?.closest<HTMLElement>("main, [role='main'], dialog") ??
		document.querySelector<HTMLElement>("main, [role='main']");
	if (fallbackLandmark && !toastEl?.contains(fallbackLandmark)) {
		if (focusElementSafely(fallbackLandmark)) {
			return;
		}
	}
	const fallbackParent = toastEl?.parentElement;
	if (fallbackParent && fallbackParent !== document.body) {
		focusElementSafely(fallbackParent);
	}
}

export function Toast({ message, variant = "info", action, onDismiss, durationMs }: ToastProps) {
	const effectiveDurationMs = durationMs ?? (variant === "danger" || Boolean(action) ? 0 : 3500);
	const resetKey = useMemo(() => ({ message, action }), [message, action]);
	const toastRef = useRef<HTMLDivElement | null>(null);
	const previousFocusRef = useRef<HTMLElement | null>(null);
	const hadFocusInsideRef = useRef(false);

	useEffect(() => {
		if (typeof document !== "undefined") {
			const active = document.activeElement;
			if (
				!previousFocusRef.current &&
				active instanceof HTMLElement &&
				active !== document.body &&
				!toastRef.current?.contains(active)
			) {
				previousFocusRef.current = active;
			}
		}

		return () => {
			if (!hadFocusInsideRef.current || typeof document === "undefined") {
				return;
			}
			const active = document.activeElement;
			if (!active || active === document.body || toastRef.current?.contains(active)) {
				restoreToastFocus(previousFocusRef.current, toastRef.current);
			}
		};
	}, []);

	const handleDismiss = useCallback(() => {
		if (typeof document !== "undefined") {
			const active = document.activeElement;
			const isFocusInside =
				hadFocusInsideRef.current ||
				Boolean(toastRef.current && active && toastRef.current.contains(active));
			if (isFocusInside) {
				hadFocusInsideRef.current = false;
				restoreToastFocus(previousFocusRef.current, toastRef.current);
			}
		}
		onDismiss?.();
	}, [onDismiss]);

	const { pause, resume } = usePauseableTimer({
		durationMs: effectiveDurationMs,
		enabled: Boolean(onDismiss) && effectiveDurationMs > 0,
		onTimeout: handleDismiss,
		resetKey,
	});

	const handleFocus = (event: FocusEvent<HTMLDivElement>) => {
		hadFocusInsideRef.current = true;
		if (
			event.relatedTarget instanceof HTMLElement &&
			!event.currentTarget.contains(event.relatedTarget) &&
			event.relatedTarget !== document.body
		) {
			previousFocusRef.current = event.relatedTarget;
		}
		pause("focus");
	};

	const handleBlur = (event: FocusEvent<HTMLDivElement>) => {
		if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
			hadFocusInsideRef.current = false;
			resume("focus");
		}
	};

	const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (event.key === "Escape" && onDismiss) {
			event.preventDefault();
			event.stopPropagation();
			handleDismiss();
		}
	};

	const Icon = variant === "success" ? CircleCheck : variant === "info" ? Info : CircleAlert;

	return (
		<div
			ref={toastRef}
			role={variant === "danger" ? "alert" : "status"}
			aria-live={variant === "danger" ? "assertive" : "polite"}
			onMouseEnter={() => pause("hover")}
			onMouseLeave={() => resume("hover")}
			onPointerEnter={() => pause("hover")}
			onPointerLeave={() => resume("hover")}
			onFocus={handleFocus}
			onBlur={handleBlur}
			onKeyDown={handleKeyDown}
			className={`flex items-start justify-between gap-2.5 rounded-[var(--radius-md)] border px-3.5 py-2.5 text-xs font-medium shadow-[var(--shadow-md)] ${VARIANT_STYLES[variant]}`}
		>
			<div className="flex items-start gap-2.5 min-w-0 flex-1">
				<Icon className="mt-0.5 h-4 w-4 shrink-0" />
				<span className="min-w-0 flex-1 wrap-break-word leading-relaxed">{message}</span>
			</div>
			{action || onDismiss ? (
				<div className="flex shrink-0 items-center gap-1.5">
					{action ? (
						<button
							type="button"
							onClick={action.onClick}
							className="inline-flex min-h-6 shrink-0 items-center justify-center rounded border border-current/80 px-2 py-0.5 text-xs font-semibold hover:bg-current/10 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
						>
							{action.label}
						</button>
					) : null}
					{onDismiss ? (
						<button
							type="button"
							onClick={handleDismiss}
							aria-label="Dismiss notification"
							className="inline-flex min-h-6 min-w-6 shrink-0 items-center justify-center rounded p-1 hover:opacity-75 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
						>
							<X className="h-3.5 w-3.5" aria-hidden="true" />
						</button>
					) : null}
				</div>
			) : null}
		</div>
	);
}

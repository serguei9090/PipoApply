import { X } from "lucide-react";
import {
	type KeyboardEvent as ReactKeyboardEvent,
	type ReactNode,
	type RefObject,
	useEffect,
	useId,
	useRef,
} from "react";
import { useNativeDialog } from "./useNativeDialog";

export type ModalVariant = "dialog" | "drawer";

export interface ModalProps {
	open: boolean;
	title?: string;
	ariaLabel?: string;
	hideHeader?: boolean;
	variant?: ModalVariant;
	onClose: () => void;
	dismissDisabled?: boolean;
	size?: "md" | "lg";
	initialFocusRef?: RefObject<HTMLElement | null>;
	fallbackFocusRef?: RefObject<HTMLElement | null>;
	shouldRestoreFocus?: () => boolean;
	className?: string;
	contentClassName?: string;
	footer?: ReactNode;
	children: ReactNode;
}

const FOCUSABLE_SELECTOR =
	'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function isElementFocusable(el: HTMLElement, root: HTMLElement): boolean {
	const elComputed = typeof window !== "undefined" ? window.getComputedStyle?.(el) : undefined;
	const elExplicitlyVisible =
		elComputed?.visibility === "visible" && el.style.visibility === "visible";

	let current: HTMLElement | null = el;
	while (current) {
		if (
			current.hidden ||
			current.hasAttribute("hidden") ||
			current.hasAttribute("inert") ||
			current.getAttribute("aria-hidden") === "true"
		) {
			return false;
		}
		const style =
			current === el
				? elComputed
				: typeof window !== "undefined"
					? window.getComputedStyle?.(current)
					: undefined;
		if (style) {
			if (style.display === "none") {
				return false;
			}
			if (
				(style.visibility === "hidden" || style.visibility === "collapse") &&
				(current === el || !elExplicitlyVisible)
			) {
				return false;
			}
		}
		if (current === root) break;
		current = current.parentElement;
	}
	return true;
}

export function getFocusableElements(root: HTMLElement): HTMLElement[] {
	return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) =>
		isElementFocusable(el, root),
	);
}

export function trapFocusOnTab(
	event: Pick<KeyboardEvent, "key" | "shiftKey" | "preventDefault">,
	container: HTMLElement,
	fallbackFocusOptions?: FocusOptions,
): void {
	if (event.key !== "Tab") return;
	const focusable = getFocusableElements(container);
	if (focusable.length === 0) {
		event.preventDefault();
		if (fallbackFocusOptions) {
			container.focus(fallbackFocusOptions);
		} else {
			container.focus();
		}
		return;
	}
	const first = focusable[0];
	const last = focusable[focusable.length - 1];
	const active = document.activeElement;
	if (event.shiftKey) {
		if (active === first || active === container || !container.contains(active)) {
			event.preventDefault();
			last?.focus();
		}
	} else if (active === last || !container.contains(active)) {
		event.preventDefault();
		first?.focus();
	}
}

export function Modal({
	open,
	title,
	ariaLabel,
	hideHeader = false,
	variant = "dialog",
	onClose,
	dismissDisabled = false,
	size = "md",
	initialFocusRef,
	fallbackFocusRef,
	shouldRestoreFocus,
	className = "",
	contentClassName,
	footer,
	children,
}: ModalProps) {
	const titleId = useId();
	const dialogRef = useRef<HTMLDialogElement>(null);
	const bodyRef = useRef<HTMLDivElement>(null);
	const onCloseRef = useRef(onClose);
	onCloseRef.current = onClose;
	const initialFocusRefLatest = useRef(initialFocusRef);
	initialFocusRefLatest.current = initialFocusRef;

	useNativeDialog({
		dialogRef,
		open,
		onClose,
		initialFocusRef,
		dismissDisabled,
		fallbackFocusRef,
		shouldRestoreFocus,
	});

	useEffect(() => {
		if (!open) return;
		const dialog = dialogRef.current;
		if (!dialog) return;
		const initialTarget = initialFocusRefLatest.current?.current;
		if (initialTarget?.isConnected && dialog.contains(initialTarget)) {
			return;
		}
		const body = bodyRef.current;
		if (!body) return;
		const firstBodyFocusable = getFocusableElements(body)[0];
		if (firstBodyFocusable) {
			firstBodyFocusable.focus();
		}
	}, [open]);

	if (!open) return null;

	const handleKeyDown = (event: ReactKeyboardEvent<HTMLDialogElement>) => {
		if (event.key === "Escape") {
			event.preventDefault();
			if (!dismissDisabled) {
				onCloseRef.current();
			}
			return;
		}
		if (event.key !== "Tab") return;
		const dialog = dialogRef.current;
		if (!dialog) return;
		trapFocusOnTab(event, dialog);
	};

	const isDrawer = variant === "drawer";
	const dialogClasses = isDrawer
		? `fixed inset-y-0 right-0 left-auto z-40 m-0 h-full max-h-none w-full ${size === "lg" ? "max-w-2xl" : "max-w-lg"} border-0 bg-canvas p-0 text-ink shadow-[var(--shadow-overlay)] backdrop:bg-black/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]`
		: `m-auto flex max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] flex-col overflow-hidden ${size === "lg" ? "max-w-3xl" : "max-w-md"} rounded-[var(--radius-lg)] border border-[var(--border-overlay)] bg-[var(--bg-overlay)] p-0 text-ink shadow-[var(--shadow-overlay)] backdrop:bg-black/65 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]`;

	const bodyClasses =
		contentClassName ??
		(isDrawer
			? "min-h-0 flex-1 overflow-y-auto bg-canvas p-4 text-sm text-ink-secondary"
			: "min-h-0 flex-1 overflow-y-auto p-4 text-sm text-ink-secondary");

	return (
		<dialog
			ref={dialogRef}
			aria-modal="true"
			aria-labelledby={hideHeader ? undefined : titleId}
			aria-label={hideHeader ? (ariaLabel ?? title) : ariaLabel}
			tabIndex={-1}
			onKeyDown={handleKeyDown}
			onMouseDown={(event) => {
				if (event.target === event.currentTarget) {
					event.preventDefault();
					if (!dismissDisabled) {
						onCloseRef.current();
					}
				}
			}}
			className={`${dialogClasses} ${className}`.trim()}
		>
			<div className={isDrawer ? "flex h-full min-h-0 flex-col" : "flex min-h-0 flex-1 flex-col"}>
				{!hideHeader ? (
					<div className="flex shrink-0 items-center justify-between border-b border-[var(--border-overlay)] px-4 py-3">
						<h2 id={titleId} className="text-sm font-semibold text-ink">
							{title}
						</h2>
						<button
							type="button"
							disabled={dismissDisabled}
							onClick={() => {
								if (!dismissDisabled) {
									onClose();
								}
							}}
							aria-label="Close dialog"
							className="inline-flex min-h-6 min-w-6 items-center justify-center rounded p-1 text-ink-muted hover:bg-subtle hover:text-ink cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-ink-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
						>
							<X className="h-4 w-4" aria-hidden="true" />
						</button>
					</div>
				) : null}
				<div ref={bodyRef} className={bodyClasses}>
					{children}
				</div>
				{footer ? (
					<div
						className={`flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-overlay)] bg-subtle/40 px-4 py-3 ${isDrawer ? "" : "rounded-b-[var(--radius-lg)]"}`.trim()}
					>
						{footer}
					</div>
				) : null}
			</div>
		</dialog>
	);
}

import { X } from "lucide-react";
import {
	type KeyboardEvent as ReactKeyboardEvent,
	type ReactNode,
	type RefObject,
	useEffect,
	useId,
	useRef,
} from "react";

export type ModalVariant = "dialog" | "drawer";

export interface ModalProps {
	open: boolean;
	title?: string;
	ariaLabel?: string;
	hideHeader?: boolean;
	variant?: ModalVariant;
	onClose: () => void;
	size?: "md" | "lg";
	fallbackFocusRef?: RefObject<HTMLElement | null>;
	shouldRestoreFocus?: () => boolean;
	className?: string;
	contentClassName?: string;
	footer?: ReactNode;
	children: ReactNode;
}

const FOCUSABLE_SELECTOR =
	'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function getFocusableElements(root: HTMLElement): HTMLElement[] {
	return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
		(el) => !el.hasAttribute("inert") && el.getAttribute("aria-hidden") !== "true",
	);
}

export function Modal({
	open,
	title,
	ariaLabel,
	hideHeader = false,
	variant = "dialog",
	onClose,
	size = "md",
	fallbackFocusRef,
	shouldRestoreFocus,
	className = "",
	contentClassName,
	footer,
	children,
}: ModalProps) {
	const titleId = useId();
	const dialogRef = useRef<HTMLDialogElement>(null);
	const onCloseRef = useRef(onClose);
	onCloseRef.current = onClose;
	const fallbackFocusRefLatest = useRef(fallbackFocusRef);
	fallbackFocusRefLatest.current = fallbackFocusRef;
	const shouldRestoreFocusRef = useRef(shouldRestoreFocus);
	shouldRestoreFocusRef.current = shouldRestoreFocus;

	useEffect(() => {
		if (!open) return;
		const dialog = dialogRef.current;
		if (!dialog) return;

		const previousActive =
			document.activeElement instanceof HTMLElement ? document.activeElement : null;

		if (typeof dialog.showModal === "function") {
			if (!dialog.open) {
				dialog.showModal();
			}
		} else {
			dialog.setAttribute("open", "");
		}

		if (!dialog.contains(document.activeElement)) {
			dialog.focus();
		}

		const handleCancel = (event: Event) => {
			event.preventDefault();
			onCloseRef.current();
		};

		dialog.addEventListener("cancel", handleCancel);

		return () => {
			dialog.removeEventListener("cancel", handleCancel);
			if (dialog.open) {
				if (typeof dialog.close === "function") {
					dialog.close();
				} else {
					dialog.removeAttribute("open");
				}
			}
			if (shouldRestoreFocusRef.current?.() === false) {
				return;
			}
			if (previousActive?.isConnected) {
				previousActive.focus();
			} else if (fallbackFocusRefLatest.current?.current?.isConnected) {
				fallbackFocusRefLatest.current.current.focus();
			}
		};
	}, [open]);

	if (!open) return null;

	const handleKeyDown = (event: ReactKeyboardEvent<HTMLDialogElement>) => {
		if (event.key === "Escape") {
			event.preventDefault();
			onCloseRef.current();
			return;
		}
		if (event.key !== "Tab") return;
		const dialog = dialogRef.current;
		if (!dialog) return;
		const focusable = getFocusableElements(dialog);
		if (focusable.length === 0) {
			event.preventDefault();
			dialog.focus();
			return;
		}
		const first = focusable[0];
		const last = focusable[focusable.length - 1];
		const active = document.activeElement;
		if (event.shiftKey) {
			if (active === first || active === dialog || !dialog.contains(active)) {
				event.preventDefault();
				last?.focus();
			}
		} else if (active === last || !dialog.contains(active)) {
			event.preventDefault();
			first?.focus();
		}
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
					onCloseRef.current();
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
							onClick={onClose}
							aria-label="Close dialog"
							className="inline-flex min-h-6 min-w-6 items-center justify-center rounded p-1 text-ink-muted hover:bg-subtle hover:text-ink cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
						>
							<X className="h-4 w-4" aria-hidden="true" />
						</button>
					</div>
				) : null}
				<div className={bodyClasses}>{children}</div>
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

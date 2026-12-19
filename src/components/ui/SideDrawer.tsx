import { X } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useId, useRef } from "react";

export interface SideDrawerProps {
	open: boolean;
	title: string;
	subtitle?: string;
	onClose: () => void;
	closeLabel?: string;
	focusKey?: string | number | null;
	fallbackFocusRef?: RefObject<HTMLElement | null>;
	className?: string;
	children: ReactNode;
}

export function SideDrawer({
	open,
	title,
	subtitle,
	onClose,
	closeLabel = "Close drawer",
	focusKey = null,
	fallbackFocusRef,
	className = "",
	children,
}: SideDrawerProps) {
	const titleId = useId();
	const drawerRef = useRef<HTMLElement>(null);
	const onCloseRef = useRef(onClose);
	onCloseRef.current = onClose;
	const fallbackFocusRefLatest = useRef(fallbackFocusRef);
	fallbackFocusRefLatest.current = fallbackFocusRef;
	const previousActiveRef = useRef<HTMLElement | null>(null);
	const lastFocusKeyRef = useRef<string | number | null>(focusKey);

	useEffect(() => {
		if (!open) return;
		const drawer = drawerRef.current;
		if (!drawer) return;

		const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		previousActiveRef.current = active && !drawer.contains(active) ? active : null;

		if (!drawer.contains(document.activeElement)) {
			drawer.focus();
		}

		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) {
				return;
			}
			event.preventDefault();
			onCloseRef.current();
		};

		document.addEventListener("keydown", handleKeyDown);

		return () => {
			document.removeEventListener("keydown", handleKeyDown);
			const previousActive = previousActiveRef.current;
			previousActiveRef.current = null;
			if (previousActive?.isConnected) {
				previousActive.focus();
			} else if (fallbackFocusRefLatest.current?.current?.isConnected) {
				fallbackFocusRefLatest.current.current.focus();
			}
		};
	}, [open]);

	useEffect(() => {
		if (!open) {
			lastFocusKeyRef.current = focusKey;
			return;
		}
		if (lastFocusKeyRef.current === focusKey) {
			return;
		}
		lastFocusKeyRef.current = focusKey;

		const drawer = drawerRef.current;
		if (!drawer) return;

		const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		if (active && !drawer.contains(active)) {
			previousActiveRef.current = active;
		}
		if (!drawer.contains(document.activeElement)) {
			drawer.focus();
		}
	}, [open, focusKey]);

	if (!open) return null;

	return (
		<aside
			ref={drawerRef}
			aria-labelledby={titleId}
			tabIndex={-1}
			className={`w-full shrink-0 rounded-[var(--radius-lg)] border border-border bg-surface shadow-[var(--shadow-sm)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] lg:w-[380px] ${className}`}
		>
			<div className="flex items-start justify-between gap-2 border-b border-border p-4">
				<div className="min-w-0">
					<h2 id={titleId} className="text-sm font-semibold text-ink truncate">
						{title}
					</h2>
					{subtitle ? (
						<p className="mt-0.5 text-xs text-ink-secondary truncate">{subtitle}</p>
					) : null}
				</div>
				<button
					type="button"
					aria-label={closeLabel}
					onClick={onClose}
					className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-ink-muted hover:bg-subtle hover:text-ink cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
				>
					<X className="h-4 w-4" aria-hidden="true" />
				</button>
			</div>
			<div className="p-4">{children}</div>
		</aside>
	);
}

import { X } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useId, useRef, useState } from "react";
import { trapFocusOnTab } from "./Modal";
import { useNativeDialog } from "./useNativeDialog";

const DESKTOP_MEDIA_QUERY = "(min-width: 1024px)";

function matchesDesktopViewport(): boolean {
	if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
		return false;
	}
	return window.matchMedia(DESKTOP_MEDIA_QUERY).matches;
}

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
	const asideRef = useRef<HTMLElement>(null);
	const dialogRef = useRef<HTMLDialogElement>(null);
	const onCloseRef = useRef(onClose);
	onCloseRef.current = onClose;
	const fallbackFocusRefLatest = useRef(fallbackFocusRef);
	fallbackFocusRefLatest.current = fallbackFocusRef;
	const previousActiveRef = useRef<HTMLElement | null>(null);
	const lastFocusKeyRef = useRef<string | number | null>(focusKey);
	const [isDesktop, setIsDesktop] = useState<boolean>(matchesDesktopViewport);
	const isDesktopRef = useRef(isDesktop);
	isDesktopRef.current = isDesktop;
	const isMobileModal = open && !isDesktop;

	useEffect(() => {
		if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
			return;
		}
		const mql = window.matchMedia(DESKTOP_MEDIA_QUERY);
		setIsDesktop(mql.matches);
		const handleChange = (event: MediaQueryListEvent) => {
			setIsDesktop(event.matches);
		};
		if (typeof mql.addEventListener === "function") {
			mql.addEventListener("change", handleChange);
			return () => mql.removeEventListener("change", handleChange);
		}
		return undefined;
	}, []);

	// Capture the triggering element before useNativeDialog / desktop focus moves focus into the drawer
	useEffect(() => {
		if (!open) return;
		const drawer = isDesktopRef.current ? asideRef.current : dialogRef.current;
		const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		previousActiveRef.current = active && (!drawer || !drawer.contains(active)) ? active : null;
	}, [open]);

	useNativeDialog({
		dialogRef,
		open: isMobileModal,
		onClose,
		fallbackFocusRef,
		shouldRestoreFocus: () => false,
	});

	// Focus desktop <aside> when opening on desktop or resizing from mobile to desktop while open
	useEffect(() => {
		if (!open || !isDesktop) return;
		const aside = asideRef.current;
		if (!aside) return;
		if (!aside.contains(document.activeElement)) {
			aside.focus({ preventScroll: true });
		}
	}, [open, isDesktop]);

	// Handle keyboard dismissal/trapping and restore focus after useNativeDialog closes on unmount/close
	useEffect(() => {
		if (!open) return;

		const getCurrentDrawer = () => (isDesktopRef.current ? asideRef.current : dialogRef.current);

		const hasOtherModal = (drawer: HTMLElement | null) =>
			Array.from(
				document.querySelectorAll('dialog[open], [role="dialog"][aria-modal="true"]'),
			).some((el) => el !== drawer);

		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented) return;
			const drawer = getCurrentDrawer();
			if (!drawer) return;
			if (event.key === "Escape") {
				if (hasOtherModal(drawer)) return;
				event.preventDefault();
				onCloseRef.current();
				return;
			}
			if (event.key === "Tab" && !isDesktopRef.current) {
				if (hasOtherModal(drawer)) return;
				trapFocusOnTab(event, drawer, { preventScroll: true });
			}
		};

		document.addEventListener("keydown", handleKeyDown);

		return () => {
			document.removeEventListener("keydown", handleKeyDown);
			const previousActive = previousActiveRef.current;
			previousActiveRef.current = null;
			if (previousActive?.isConnected) {
				previousActive.focus({ preventScroll: true });
			} else if (fallbackFocusRefLatest.current?.current?.isConnected) {
				fallbackFocusRefLatest.current.current.focus({ preventScroll: true });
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

		const drawer = isDesktopRef.current ? asideRef.current : dialogRef.current;
		if (!drawer) return;

		const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		if (active && !drawer.contains(active)) {
			previousActiveRef.current = active;
		}
		if (!drawer.contains(document.activeElement)) {
			drawer.focus({ preventScroll: true });
		}
	}, [open, focusKey]);

	if (!open) return null;

	const drawerContent = (
		<>
			<div className="flex shrink-0 items-start justify-between gap-2 border-b border-border p-4">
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
			<div className="min-h-0 flex-1 overflow-y-auto p-4">{children}</div>
		</>
	);

	if (!isDesktop) {
		return (
			<dialog
				ref={dialogRef}
				aria-modal="true"
				aria-labelledby={titleId}
				tabIndex={-1}
				onMouseDown={(event) => {
					if (event.target === event.currentTarget) {
						event.preventDefault();
						onCloseRef.current();
					}
				}}
				className={`fixed inset-y-0 right-0 left-auto z-40 m-0 h-full max-h-none w-full max-w-md border-0 border-l border-border bg-surface p-0 text-ink shadow-[var(--shadow-overlay)] backdrop:bg-black/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] ${className}`.trim()}
			>
				<div className="flex h-full min-h-0 flex-col">{drawerContent}</div>
			</dialog>
		);
	}

	return (
		<aside
			ref={asideRef}
			aria-labelledby={titleId}
			tabIndex={-1}
			className={`sticky top-6 flex h-auto max-h-[calc(100dvh-3rem)] w-[380px] shrink-0 flex-col overflow-hidden rounded-[var(--radius-lg)] border border-border bg-surface shadow-[var(--shadow-sm)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] ${className}`.trim()}
		>
			{drawerContent}
		</aside>
	);
}

import { X } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useId, useRef, useState } from "react";
import { getFocusableElements } from "./Modal";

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
	const drawerRef = useRef<HTMLElement>(null);
	const onCloseRef = useRef(onClose);
	onCloseRef.current = onClose;
	const fallbackFocusRefLatest = useRef(fallbackFocusRef);
	fallbackFocusRefLatest.current = fallbackFocusRef;
	const previousActiveRef = useRef<HTMLElement | null>(null);
	const lastFocusKeyRef = useRef<string | number | null>(focusKey);
	const [isDesktop, setIsDesktop] = useState<boolean>(matchesDesktopViewport);
	const isDesktopRef = useRef(isDesktop);
	isDesktopRef.current = isDesktop;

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

	useEffect(() => {
		if (!open) return;
		const drawer = drawerRef.current;
		if (!drawer) return;

		const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		previousActiveRef.current = active && !drawer.contains(active) ? active : null;

		if (!drawer.contains(document.activeElement)) {
			drawer.focus({ preventScroll: true });
		}

		const hasOtherModal = () =>
			Array.from(
				document.querySelectorAll('dialog[open], [role="dialog"][aria-modal="true"]'),
			).some((el) => el !== drawer);

		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented) return;
			if (event.key === "Escape") {
				if (hasOtherModal()) return;
				event.preventDefault();
				onCloseRef.current();
				return;
			}
			if (event.key === "Tab" && !isDesktopRef.current) {
				if (hasOtherModal()) return;
				const focusable = getFocusableElements(drawer);
				if (focusable.length === 0) {
					event.preventDefault();
					drawer.focus({ preventScroll: true });
					return;
				}
				const first = focusable[0];
				const last = focusable[focusable.length - 1];
				const currentActive = document.activeElement;
				if (event.shiftKey) {
					if (
						currentActive === first ||
						currentActive === drawer ||
						!drawer.contains(currentActive)
					) {
						event.preventDefault();
						last?.focus();
					}
				} else if (currentActive === last || !drawer.contains(currentActive)) {
					event.preventDefault();
					first?.focus();
				}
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

		const drawer = drawerRef.current;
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

	return (
		<>
			{/* biome-ignore lint/a11y/useKeyWithClickEvents: decorative mobile backdrop; keyboard users dismiss via Escape or the drawer close button */}
			<div
				aria-hidden="true"
				data-testid="side-drawer-backdrop"
				onClick={onClose}
				className="fixed inset-0 z-30 bg-black/40 lg:hidden"
			/>
			<aside
				ref={drawerRef}
				role={isDesktop ? undefined : "dialog"}
				aria-modal={isDesktop ? undefined : true}
				aria-labelledby={titleId}
				tabIndex={-1}
				className={`fixed top-0 right-0 bottom-0 z-40 flex w-full max-w-md flex-col overflow-hidden border-l border-border bg-surface shadow-[var(--shadow-overlay)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] lg:sticky lg:top-6 lg:right-auto lg:bottom-auto lg:z-auto lg:h-auto lg:max-h-[calc(100dvh-3rem)] lg:w-[380px] lg:max-w-none lg:shrink-0 lg:rounded-[var(--radius-lg)] lg:border lg:shadow-[var(--shadow-sm)] ${className}`.trim()}
			>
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
			</aside>
		</>
	);
}

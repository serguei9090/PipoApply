import { type HTMLAttributes, type ReactNode, type RefObject, useEffect, useRef } from "react";

export const STICKY_ACTION_BAR_SHORT_VIEWPORT_QUERY = "(max-height: 480px)";

export type StickyActionBarElement = "div" | "output" | "section" | "aside" | "footer";

export interface StickyActionBarProps extends HTMLAttributes<HTMLElement> {
	/** Semantic wrapper element to render (defaults to "div"). */
	as?: StickyActionBarElement;
	/** Whether the bar is visible. When false, renders null and resets --scroll-offset-bottom. */
	visible?: boolean;
	/** Optional explicit scroll container to receive --scroll-offset-bottom. */
	scrollContainerRef?: RefObject<HTMLElement | null>;
	children: ReactNode;
}

function findScrollContainer(element: HTMLElement): HTMLElement {
	const doc = element.ownerDocument;
	let current = element.parentElement;

	while (current && current !== doc.body && current !== doc.documentElement) {
		if (current.classList.contains("scroll-safe-container")) {
			return current;
		}
		if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
			const overflowY = window.getComputedStyle(current).overflowY;
			if (overflowY === "auto" || overflowY === "scroll") {
				return current;
			}
		}
		current = current.parentElement;
	}

	return doc.documentElement;
}

function readBottomGapPx(element: HTMLElement): number {
	if (typeof window === "undefined" || typeof window.getComputedStyle !== "function") {
		return 0;
	}
	const computed = window.getComputedStyle(element);
	if (computed.position === "static") {
		return 0;
	}
	const parsed = Number.parseFloat(computed.bottom);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function isUnstuckForShortViewport(element: HTMLElement): boolean {
	if (typeof window === "undefined") {
		return false;
	}
	if (typeof window.matchMedia === "function") {
		try {
			if (window.matchMedia(STICKY_ACTION_BAR_SHORT_VIEWPORT_QUERY).matches) {
				return true;
			}
		} catch {
			// Ignore unsupported media query environments
		}
	}
	if (typeof window.getComputedStyle === "function") {
		return window.getComputedStyle(element).position === "static";
	}
	return false;
}

function readMeasuredHeight(element: HTMLElement, entry?: ResizeObserverEntry): number {
	if (entry) {
		const borderBox = Array.isArray(entry.borderBoxSize)
			? entry.borderBoxSize[0]
			: entry.borderBoxSize;
		if (borderBox && typeof borderBox.blockSize === "number" && borderBox.blockSize > 0) {
			return borderBox.blockSize;
		}
		const rectHeight = entry.contentRect?.height;
		if (typeof rectHeight === "number" && rectHeight > 0) {
			const boundingHeight = element.getBoundingClientRect().height;
			return boundingHeight > 0 ? boundingHeight : rectHeight;
		}
	}
	return element.getBoundingClientRect().height;
}

export function StickyActionBar({
	as = "div",
	visible = true,
	scrollContainerRef,
	className = "",
	children,
	...props
}: StickyActionBarProps) {
	const barRef = useRef<HTMLElement | null>(null);

	useEffect(() => {
		if (!visible) {
			return;
		}

		const bar = barRef.current;
		if (!bar) {
			return;
		}

		const scrollContainer = scrollContainerRef?.current ?? findScrollContainer(bar);

		const updateOffset = (entry?: ResizeObserverEntry) => {
			if (isUnstuckForShortViewport(bar)) {
				scrollContainer.style.setProperty("--scroll-offset-bottom", "0px");
				return;
			}

			const measuredHeight = readMeasuredHeight(bar, entry);
			const bottomGap = readBottomGapPx(bar);
			const totalPx = Math.ceil(measuredHeight + bottomGap);
			scrollContainer.style.setProperty(
				"--scroll-offset-bottom",
				`calc(${totalPx}px + var(--scroll-offset-buffer, 16px))`,
			);
		};

		updateOffset();

		let observer: ResizeObserver | null = null;
		if (typeof ResizeObserver !== "undefined") {
			observer = new ResizeObserver((entries) => {
				updateOffset(entries[0]);
			});
			observer.observe(bar);
		}

		let mediaQuery: MediaQueryList | null = null;
		const handleViewportChange = () => {
			updateOffset();
		};
		if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
			try {
				mediaQuery = window.matchMedia(STICKY_ACTION_BAR_SHORT_VIEWPORT_QUERY);
				mediaQuery.addEventListener("change", handleViewportChange);
			} catch {
				mediaQuery = null;
			}
		}

		return () => {
			observer?.disconnect();
			mediaQuery?.removeEventListener("change", handleViewportChange);
			scrollContainer.style.setProperty("--scroll-offset-bottom", "0px");
		};
	}, [visible, scrollContainerRef]);

	if (!visible) {
		return null;
	}

	const mergedClassName = `sticky-action-bar ${className}`.trim();

	switch (as) {
		case "output":
			return (
				<output
					ref={barRef as RefObject<HTMLOutputElement | null>}
					className={mergedClassName}
					{...props}
				>
					{children}
				</output>
			);
		case "section":
			return (
				<section
					ref={barRef as RefObject<HTMLElement | null>}
					className={mergedClassName}
					{...props}
				>
					{children}
				</section>
			);
		case "aside":
			return (
				<aside ref={barRef as RefObject<HTMLElement | null>} className={mergedClassName} {...props}>
					{children}
				</aside>
			);
		case "footer":
			return (
				<footer
					ref={barRef as RefObject<HTMLElement | null>}
					className={mergedClassName}
					{...props}
				>
					{children}
				</footer>
			);
		default:
			return (
				<div
					ref={barRef as RefObject<HTMLDivElement | null>}
					className={mergedClassName}
					{...props}
				>
					{children}
				</div>
			);
	}
}

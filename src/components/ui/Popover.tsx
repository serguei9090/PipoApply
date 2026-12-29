import {
	type MouseEvent as ReactMouseEvent,
	type ReactNode,
	type Ref,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
} from "react";

const INTERACTIVE_PANEL_TARGET_SELECTOR =
	'input, textarea, select, button, a[href], [contenteditable]:not([contenteditable="false"]), [tabindex]';

export type PopoverAlign = "start" | "end";

export interface PopoverTriggerProps {
	ref: Ref<HTMLButtonElement>;
	"aria-expanded": boolean;
	"aria-controls": string;
	onClick: () => void;
}

export interface PopoverProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	trigger: (props: PopoverTriggerProps) => ReactNode;
	children: ReactNode;
	align?: PopoverAlign;
	className?: string;
	panelClassName?: string;
}

export function Popover({
	open,
	onOpenChange,
	trigger,
	children,
	align = "end",
	className = "",
	panelClassName = "",
}: PopoverProps) {
	const panelId = useId();
	const containerRef = useRef<HTMLDivElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const panelRef = useRef<HTMLDivElement>(null);
	const pointerDownInsideRef = useRef(false);
	const onOpenChangeRef = useRef(onOpenChange);
	onOpenChangeRef.current = onOpenChange;

	const useIsoLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

	useIsoLayoutEffect(() => {
		const panel = panelRef.current;
		if (!open || !panel) return;

		const clampToViewport = () => {
			if (!panelRef.current) return;
			panelRef.current.style.transform = "";
			const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 0;
			if (viewportWidth <= 0) return;
			const rect = panelRef.current.getBoundingClientRect();
			if (rect.width <= 0) return;
			const margin = 12;
			let shiftX = 0;
			if (rect.right > viewportWidth - margin) {
				shiftX = Math.max(-(rect.left - margin), viewportWidth - margin - rect.right);
			} else if (rect.left < margin) {
				shiftX = margin - rect.left;
			}
			if (shiftX !== 0) {
				panelRef.current.style.transform = `translateX(${Math.round(shiftX)}px)`;
			}
		};

		clampToViewport();
		window.addEventListener("resize", clampToViewport);
		return () => {
			window.removeEventListener("resize", clampToViewport);
		};
	}, [open, align]);

	useEffect(() => {
		if (!open) return;

		const container = containerRef.current;

		const handleContainerMouseDown = () => {
			pointerDownInsideRef.current = true;
		};

		const clearPointerDownInside = () => {
			pointerDownInsideRef.current = false;
		};

		const handleMouseDown = (event: MouseEvent) => {
			if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
				pointerDownInsideRef.current = false;
				onOpenChangeRef.current(false);
			}
		};

		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			event.preventDefault();
			event.stopPropagation();
			onOpenChangeRef.current(false);
			triggerRef.current?.focus();
		};

		const handleFocusOut = (event: FocusEvent) => {
			const nextTarget = event.relatedTarget as Node | null;
			if (nextTarget && containerRef.current?.contains(nextTarget)) {
				return;
			}
			if (!nextTarget && pointerDownInsideRef.current) {
				return;
			}
			onOpenChangeRef.current(false);
		};

		document.addEventListener("mousedown", handleMouseDown);
		document.addEventListener("keydown", handleKeyDown, true);
		container?.addEventListener("mousedown", handleContainerMouseDown, true);
		container?.addEventListener("focusout", handleFocusOut);
		window.addEventListener("mouseup", clearPointerDownInside);
		window.addEventListener("blur", clearPointerDownInside);
		return () => {
			pointerDownInsideRef.current = false;
			document.removeEventListener("mousedown", handleMouseDown);
			document.removeEventListener("keydown", handleKeyDown, true);
			container?.removeEventListener("mousedown", handleContainerMouseDown, true);
			container?.removeEventListener("focusout", handleFocusOut);
			window.removeEventListener("mouseup", clearPointerDownInside);
			window.removeEventListener("blur", clearPointerDownInside);
		};
	}, [open]);

	const handlePanelMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
		const targetElement =
			event.target instanceof Element
				? event.target
				: event.target instanceof Node
					? event.target.parentElement
					: null;
		const interactiveTarget = targetElement?.closest(INTERACTIVE_PANEL_TARGET_SELECTOR);
		if (!interactiveTarget || !event.currentTarget.contains(interactiveTarget)) {
			event.preventDefault();
		}
	};

	return (
		<div ref={containerRef} className={`relative inline-flex ${className}`.trim()}>
			{trigger({
				ref: triggerRef,
				"aria-expanded": open,
				"aria-controls": panelId,
				onClick: () => onOpenChangeRef.current(!open),
			})}
			{open ? (
				<div
					ref={panelRef}
					id={panelId}
					onMouseDown={handlePanelMouseDown}
					className={`absolute ${align === "start" ? "left-0" : "right-0"} top-full z-20 mt-1.5 rounded-[var(--radius-lg)] border border-border-strong bg-surface p-3 shadow-[var(--shadow-md)] ${panelClassName}`.trim()}
				>
					{children}
				</div>
			) : null}
		</div>
	);
}

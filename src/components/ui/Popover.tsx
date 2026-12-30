import {
	type MouseEvent as ReactMouseEvent,
	type ReactNode,
	type Ref,
	useEffect,
	useId,
	useRef,
} from "react";

const INTERACTIVE_PANEL_TARGET_SELECTOR =
	'input, textarea, select, button, a[href], [contenteditable]:not([contenteditable="false"]), [tabindex]';

export type PopoverAlign = "start" | "end";

export interface PopoverTriggerProps {
	ref: Ref<HTMLButtonElement>;
	"aria-expanded": boolean;
	"aria-controls"?: string;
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
	const onOpenChangeRef = useRef(onOpenChange);
	onOpenChangeRef.current = onOpenChange;

	useEffect(() => {
		if (!open) return;

		const container = containerRef.current;

		const handleMouseDown = (event: MouseEvent) => {
			if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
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
			if (!nextTarget || containerRef.current?.contains(nextTarget)) {
				return;
			}
			onOpenChangeRef.current(false);
		};

		document.addEventListener("mousedown", handleMouseDown);
		document.addEventListener("keydown", handleKeyDown, true);
		container?.addEventListener("focusout", handleFocusOut);
		return () => {
			document.removeEventListener("mousedown", handleMouseDown);
			document.removeEventListener("keydown", handleKeyDown, true);
			container?.removeEventListener("focusout", handleFocusOut);
		};
	}, [open]);

	const handlePanelMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
		const targetElement =
			event.target instanceof HTMLElement
				? event.target
				: typeof Element !== "undefined" && event.target instanceof Element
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
				"aria-controls": open ? panelId : undefined,
				onClick: () => onOpenChangeRef.current(!open),
			})}
			{open ? (
				<div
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

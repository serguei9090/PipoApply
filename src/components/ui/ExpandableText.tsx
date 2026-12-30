import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

const CLAMP_CLASS_BY_LINES: Record<2 | 3 | 4, string> = {
	2: "line-clamp-2",
	3: "line-clamp-3",
	4: "line-clamp-4",
};

const DEFAULT_OVERFLOW_THRESHOLD_CHARS = 80;

export interface ExpandableTextProps {
	text: string;
	lines?: 2 | 3 | 4;
	expandLabel?: string;
	collapseLabel?: string;
	toggleAriaLabel?: string;
	thresholdChars?: number;
	id?: string;
	className?: string;
	textClassName?: string;
	buttonClassName?: string;
	dataTestId?: string;
}

export function ExpandableText({
	text,
	lines = 2,
	expandLabel = "Show more",
	collapseLabel = "Show less",
	toggleAriaLabel,
	thresholdChars = DEFAULT_OVERFLOW_THRESHOLD_CHARS,
	id,
	className = "",
	textClassName = "",
	buttonClassName = "",
	dataTestId,
}: ExpandableTextProps) {
	const generatedId = useId();
	const contentId = id ?? generatedId;
	const textRef = useRef<HTMLParagraphElement>(null);
	const [expanded, setExpanded] = useState(false);
	const [isOverflowing, setIsOverflowing] = useState(
		() => text.trim().length > thresholdChars || text.includes("\n"),
	);

	// Reset expansion when the displayed text changes.
	const prevTextRef = useRef(text);
	if (prevTextRef.current !== text) {
		prevTextRef.current = text;
		if (expanded) {
			setExpanded(false);
		}
	}

	const useIsoLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

	useIsoLayoutEffect(() => {
		const el = textRef.current;
		if (!el || expanded) return;

		const measureOverflow = () => {
			if (!textRef.current) return;
			const { clientHeight, scrollHeight } = textRef.current;
			if (clientHeight > 0) {
				setIsOverflowing(scrollHeight > clientHeight + 1);
			} else {
				setIsOverflowing(text.trim().length > thresholdChars || text.includes("\n"));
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
	}, [expanded, lines, text, thresholdChars]);

	const clampClass = expanded ? "" : CLAMP_CLASS_BY_LINES[lines];
	const showToggle = isOverflowing || expanded;

	return (
		<div className={`min-w-0 ${className}`.trim()}>
			<p
				ref={textRef}
				id={contentId}
				data-testid={dataTestId}
				className={`break-words [overflow-wrap:anywhere] ${clampClass} ${textClassName}`.trim()}
			>
				{text}
			</p>
			{showToggle ? (
				<button
					type="button"
					aria-expanded={expanded}
					aria-controls={contentId}
					aria-label={toggleAriaLabel}
					onClick={() => setExpanded((prev) => !prev)}
					className={`mt-1 inline-flex min-h-6 items-center rounded-[var(--radius-sm)] px-1 py-0.5 text-[11px] font-medium text-brand hover:underline cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] ${buttonClassName}`.trim()}
				>
					{expanded ? collapseLabel : expandLabel}
				</button>
			) : null}
		</div>
	);
}

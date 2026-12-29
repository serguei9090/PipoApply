import type { HTMLAttributes, ReactNode } from "react";

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
	header?: ReactNode;
	footer?: ReactNode;
	padding?: "none" | "sm" | "md";
	headerClassName?: string;
	bodyClassName?: string;
}

const PADDING_CLASSES = {
	none: "",
	sm: "p-3",
	md: "p-4",
};

export function Card({
	header,
	footer,
	padding = "md",
	className = "",
	headerClassName = "",
	bodyClassName = "",
	children,
	...props
}: CardProps) {
	return (
		<div
			className={`rounded-[var(--radius-lg)] border border-border bg-surface shadow-[var(--shadow-sm)] ${className}`}
			{...props}
		>
			{header ? (
				<div className={`border-b border-border px-4 py-3 ${headerClassName}`.trim()}>{header}</div>
			) : null}
			<div className={`${PADDING_CLASSES[padding]} ${bodyClassName}`.trim()}>{children}</div>
			{footer ? (
				<div className="border-t border-border bg-subtle/40 px-4 py-2.5 rounded-b-[var(--radius-lg)]">
					{footer}
				</div>
			) : null}
		</div>
	);
}

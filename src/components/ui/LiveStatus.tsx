import type { HTMLAttributes, ReactNode } from "react";

export type LiveStatusPoliteness = "polite" | "assertive";

export interface LiveStatusProps extends Omit<HTMLAttributes<HTMLDivElement>, "role"> {
	message?: string | null;
	politeness?: LiveStatusPoliteness;
	visuallyHidden?: boolean;
	children?: ReactNode;
}

export function LiveStatus({
	message,
	politeness = "polite",
	visuallyHidden = true,
	className = "",
	children,
	...props
}: LiveStatusProps) {
	const isAssertive = politeness === "assertive";
	const content = children ?? message ?? "";

	if (isAssertive) {
		return (
			<div
				role="alert"
				aria-live="assertive"
				aria-atomic="true"
				className={`${visuallyHidden ? "sr-only" : ""} ${className}`.trim()}
				{...props}
			>
				{content}
			</div>
		);
	}

	return (
		// biome-ignore lint/a11y/useSemanticElements: explicit role="status" ensures consistent live-region announcements across ATs
		<div
			role="status"
			aria-live="polite"
			aria-atomic="true"
			className={`${visuallyHidden ? "sr-only" : ""} ${className}`.trim()}
			{...props}
		>
			{content}
		</div>
	);
}

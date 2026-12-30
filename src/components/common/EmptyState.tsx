import type { ReactNode, Ref } from "react";

export interface EmptyStateProps {
	icon?: ReactNode;
	title: string;
	description?: string;
	action?: ReactNode;
	headingRef?: Ref<HTMLHeadingElement>;
	headingLevel?: "h2" | "h3";
}

export function EmptyState({
	icon,
	title,
	description,
	action,
	headingRef,
	headingLevel = "h2",
}: EmptyStateProps) {
	const Heading = headingLevel;
	return (
		<div className="flex flex-col items-center justify-center rounded-[var(--radius-lg)] border border-dashed border-border-strong bg-surface/60 px-6 py-10 text-center">
			{icon ? (
				<div className="mb-3 flex h-10 w-10 items-center justify-center rounded-[var(--radius-full)] bg-subtle text-ink-muted">
					{icon}
				</div>
			) : null}
			<Heading
				ref={headingRef}
				tabIndex={headingRef ? -1 : undefined}
				className="rounded text-sm font-semibold text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
			>
				{title}
			</Heading>
			{description ? (
				<p className="mt-1 max-w-sm text-xs text-ink-secondary">{description}</p>
			) : null}
			{action ? <div className="mt-4">{action}</div> : null}
		</div>
	);
}

const SKELETON_CARD_IDS = ["job-1", "job-2", "job-3", "job-4"] as const;

export interface JobDiscoverySkeletonProps {
	statusLabel?: string;
	caption?: string;
}

export function JobDiscoverySkeleton({ statusLabel, caption }: JobDiscoverySkeletonProps) {
	const content = (
		<>
			<div className="flex w-full flex-col gap-2.5 lg:w-[42%]">
				{caption ? (
					<p aria-hidden="true" className="px-0.5 text-xs text-ink-muted">
						{caption}
					</p>
				) : null}
				<div className="space-y-2">
					{SKELETON_CARD_IDS.map((id, idx) => (
						<div
							key={id}
							className="min-h-[104px] space-y-2.5 rounded-[var(--radius-lg)] border border-border bg-surface p-3.5 shadow-[var(--shadow-sm)] animate-pulse"
						>
							<div className="flex items-center justify-between gap-2">
								<div
									className={`h-4 rounded-[var(--radius-sm)] bg-subtle ${
										idx === 0 ? "w-3/5" : idx === 1 ? "w-2/3" : idx === 2 ? "w-1/2" : "w-3/4"
									}`}
								/>
								<div className="h-5 w-16 shrink-0 rounded-[var(--radius-full)] bg-subtle" />
							</div>
							<div
								className={`h-3.5 rounded-[var(--radius-sm)] bg-subtle ${
									idx % 2 === 0 ? "w-2/3" : "w-1/2"
								}`}
							/>
							<div className="flex items-center gap-1.5 pt-0.5">
								<div className="h-5 w-16 rounded-[var(--radius-full)] bg-subtle" />
								<div className="h-5 w-20 rounded-[var(--radius-full)] bg-subtle" />
							</div>
						</div>
					))}
				</div>
			</div>
			<div className="hidden w-full lg:block lg:w-[58%]">
				<div className="min-h-[420px] space-y-5 rounded-[var(--radius-lg)] border border-border bg-surface p-5 shadow-[var(--shadow-sm)] animate-pulse">
					<div className="space-y-2">
						<div className="h-6 w-2/3 rounded-[var(--radius-sm)] bg-subtle" />
						<div className="h-4 w-1/3 rounded-[var(--radius-sm)] bg-subtle" />
					</div>
					<div className="flex items-center gap-2">
						<div className="h-8 w-28 rounded-[var(--radius-md)] bg-subtle" />
						<div className="h-8 w-24 rounded-[var(--radius-md)] bg-subtle" />
						<div className="h-8 w-24 rounded-[var(--radius-md)] bg-subtle" />
					</div>
					<div className="space-y-2.5 border-t border-border pt-4">
						<div className="h-3.5 w-full rounded-[var(--radius-sm)] bg-subtle" />
						<div className="h-3.5 w-11/12 rounded-[var(--radius-sm)] bg-subtle" />
						<div className="h-3.5 w-4/5 rounded-[var(--radius-sm)] bg-subtle" />
						<div className="h-3.5 w-5/6 rounded-[var(--radius-sm)] bg-subtle" />
						<div className="h-3.5 w-2/3 rounded-[var(--radius-sm)] bg-subtle" />
					</div>
				</div>
			</div>
		</>
	);

	if (statusLabel) {
		return (
			// biome-ignore lint/a11y/useSemanticElements: explicit role="status" loading skeleton for assistive technologies
			<div
				role="status"
				aria-label={statusLabel}
				data-skeleton-layout="split-list"
				className="flex flex-col items-start gap-4 lg:flex-row"
			>
				<span className="sr-only">{caption ?? `${statusLabel}...`}</span>
				{content}
			</div>
		);
	}

	return (
		<div data-skeleton-layout="split-list" className="flex flex-col items-start gap-4 lg:flex-row">
			{content}
		</div>
	);
}

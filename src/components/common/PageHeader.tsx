import type { ReactNode } from "react";

export interface PageHeaderProps {
	title: string;
	subtitle?: string;
	actions?: ReactNode;
}

export function PageHeader({ title, subtitle, actions }: PageHeaderProps) {
	return (
		<div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-border">
			<div className="min-w-0">
				<h1 className="text-lg font-semibold text-ink tracking-tight">{title}</h1>
				{subtitle ? <p className="mt-0.5 text-sm text-ink-secondary">{subtitle}</p> : null}
			</div>
			{actions ? <div className="flex items-center gap-2 shrink-0">{actions}</div> : null}
		</div>
	);
}

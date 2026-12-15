import { Badge, type BadgeVariant } from "../ui/Badge";

export type PillStatus =
	| "filled"
	| "submitted"
	| "interview"
	| "rejected"
	| "archived"
	| "needs_check"
	| "not_logged";

export interface StatusPillProps {
	status: PillStatus;
}

const STATUS_CONFIG: Record<PillStatus, { label: string; variant: BadgeVariant }> = {
	filled: { label: "Filled", variant: "primary" },
	submitted: { label: "Submitted", variant: "success" },
	interview: { label: "Interview", variant: "ai" },
	rejected: { label: "Rejected", variant: "danger" },
	archived: { label: "Archived", variant: "neutral" },
	needs_check: { label: "Needs Check", variant: "warning" },
	not_logged: { label: "Not Logged", variant: "neutral" },
};

export function StatusPill({ status }: StatusPillProps) {
	const cfg = STATUS_CONFIG[status];
	return <Badge variant={cfg.variant}>{cfg.label}</Badge>;
}

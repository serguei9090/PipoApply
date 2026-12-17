import { Badge, type BadgeVariant } from "../ui/Badge";

export type PillStatus =
	| "saved"
	| "filled"
	| "submitted"
	| "interview"
	| "offer"
	| "rejected"
	| "archived"
	| "needs_check"
	| "not_logged";

export interface StatusPillProps {
	status: PillStatus;
}

const STATUS_CONFIG: Record<PillStatus, { label: string; variant: BadgeVariant }> = {
	saved: { label: "Saved", variant: "neutral" },
	filled: { label: "Filled", variant: "primary" },
	submitted: { label: "Submitted", variant: "success" },
	interview: { label: "Interview", variant: "ai" },
	offer: { label: "Offer", variant: "success" },
	rejected: { label: "Rejected", variant: "danger" },
	archived: { label: "Archived", variant: "neutral" },
	needs_check: { label: "Needs Check", variant: "warning" },
	not_logged: { label: "Not Logged", variant: "neutral" },
};

export function StatusPill({ status }: StatusPillProps) {
	const cfg = STATUS_CONFIG[status];
	return <Badge variant={cfg.variant}>{cfg.label}</Badge>;
}

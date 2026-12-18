import { ArrowRight, Circle, CircleAlert, CircleCheck, ShieldAlert, Sparkles } from "lucide-react";
import { Badge, Button, Card } from "../../../components/ui";
import {
	type ProfileStrengthResult,
	type ProfileStrengthTargetSection,
	calculateProfileStrength,
} from "../../../core/profile/profileStrength";
import type { CandidateProfile } from "../../../core/schema";

export interface ProfileStrengthCardProps {
	profile: CandidateProfile;
	compact?: boolean;
	onNavigate: (section: ProfileStrengthTargetSection) => void;
	strengthOverride?: ProfileStrengthResult;
}

export function ProfileStrengthCard({
	profile,
	compact = false,
	onNavigate,
	strengthOverride,
}: ProfileStrengthCardProps) {
	const strength = strengthOverride ?? calculateProfileStrength(profile);

	const scoreVariant =
		strength.score >= 80 ? "success" : strength.canFillPage ? "primary" : "warning";

	return (
		<Card padding={compact ? "sm" : "md"}>
			<div className="space-y-3">
				<div className="flex items-start justify-between gap-2">
					<div className="min-w-0">
						<div className="flex items-center gap-1.5">
							<Sparkles className="h-4 w-4 shrink-0 text-brand" />
							<h2 className={`${compact ? "text-xs" : "text-sm"} font-semibold text-ink`}>
								Profile Strength
							</h2>
						</div>
						<p className="mt-0.5 text-xs text-ink-muted">
							{strength.score === 100
								? "Your profile is complete and ready for fast, accurate autofills."
								: strength.canFillPage
									? `${strength.completedCount} of ${strength.totalCount} sections complete.`
									: "Confirm contact details and work authorization before autofilling."}
						</p>
					</div>
					<Badge variant={scoreVariant}>{strength.score}%</Badge>
				</div>

				<div className="h-2 w-full overflow-hidden rounded-[var(--radius-full)] bg-subtle">
					<div
						className={`h-full transition-all duration-300 ${
							strength.score >= 80
								? "bg-[var(--color-success)]"
								: strength.canFillPage
									? "bg-brand"
									: "bg-[var(--color-warning)]"
						}`}
						style={{ width: `${strength.score}%` }}
					/>
				</div>

				{!strength.canFillPage ? (
					<div className="flex items-start gap-2 rounded-[var(--radius-md)] border border-[var(--color-warning-border)] bg-[var(--color-warning-soft)] px-2.5 py-2 text-xs text-[var(--color-warning)]">
						<ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
						<div className="min-w-0 space-y-0.5">
							<p className="font-medium">Autofill paused until core details are confirmed</p>
							{strength.missingCoreReasons.map((reason) => (
								<p key={reason} className="text-[11px] opacity-90">
									{reason}
								</p>
							))}
						</div>
					</div>
				) : null}

				<ul className={compact ? "space-y-1.5" : "grid grid-cols-1 gap-2 sm:grid-cols-2"}>
					{strength.sections.map((section) => (
						<li
							key={section.id}
							className={`flex items-center justify-between gap-2 rounded-[var(--radius-md)] border px-2.5 py-2 text-xs ${
								section.complete
									? "border-border bg-subtle/20 text-ink-secondary"
									: section.requiredForFill
										? "border-[var(--color-warning-border)] bg-[var(--color-warning-soft)]/30 text-ink"
										: "border-border bg-surface text-ink"
							}`}
						>
							<div className="flex min-w-0 items-start gap-2">
								{section.complete ? (
									<CircleCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--color-success)]" />
								) : section.requiredForFill ? (
									<CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--color-warning)]" />
								) : (
									<Circle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-muted" />
								)}
								<div className="min-w-0">
									<div className="flex items-center gap-1.5">
										<span className={section.complete ? "line-through opacity-75" : "font-medium"}>
											{section.label}
										</span>
										{!section.complete && section.requiredForFill ? (
											<span className="text-[10px] font-semibold uppercase tracking-wide text-[var(--color-warning)]">
												Core
											</span>
										) : null}
									</div>
									{!section.complete && section.missingItems.length > 0 ? (
										<p className="truncate text-[11px] text-ink-muted">
											{section.missingItems.join(", ")}
										</p>
									) : null}
								</div>
							</div>

							{!section.complete ? (
								<button
									type="button"
									onClick={() => onNavigate(section.targetSection)}
									className="inline-flex shrink-0 items-center gap-1 rounded-[var(--radius-sm)] px-1.5 py-1 text-[11px] font-medium text-brand hover:bg-brand-soft transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
								>
									<span>{section.actionLabel}</span>
									<ArrowRight className="h-3 w-3" />
								</button>
							) : null}
						</li>
					))}
				</ul>

				{compact && !strength.canFillPage ? (
					<div className="flex flex-wrap gap-2 pt-0.5">
						<Button variant="primary" size="sm" fullWidth onClick={() => onNavigate("onboarding")}>
							Finish Setup Wizard
						</Button>
					</div>
				) : null}
			</div>
		</Card>
	);
}

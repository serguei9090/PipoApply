import {
	ArrowRight,
	ChevronDown,
	ChevronUp,
	Circle,
	CircleAlert,
	CircleCheck,
	CircleMinus,
	ShieldAlert,
	Sparkles,
	X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Badge, Button, Card, ProgressBar } from "../../../components/ui";
import {
	type ProfileStrengthResult,
	type ProfileStrengthSectionId,
	type ProfileStrengthTargetSection,
	calculateProfileStrength,
} from "../../../core/profile/profileStrength";
import type { CandidateProfile } from "../../../core/schema";

export interface ProfileStrengthCardProps {
	profile: CandidateProfile;
	compact?: boolean;
	onDismiss?: () => void;
	onNavigate: (section: ProfileStrengthTargetSection, sectionId?: ProfileStrengthSectionId) => void;
	strengthOverride?: ProfileStrengthResult;
}

export function ProfileStrengthCard({
	profile,
	compact = false,
	onDismiss,
	onNavigate,
	strengthOverride,
}: ProfileStrengthCardProps) {
	const strength = strengthOverride ?? calculateProfileStrength(profile);
	const canCollapse = compact && strength.canFillPage;

	const [collapsed, setCollapsed] = useState(canCollapse);
	const [dismissed, setDismissed] = useState(false);

	useEffect(() => {
		if (!canCollapse) {
			setCollapsed(false);
			setDismissed(false);
			return;
		}
		setCollapsed(true);
	}, [canCollapse]);

	if (canCollapse && dismissed) {
		return null;
	}

	const scoreVariant =
		strength.score >= 80 ? "success" : strength.canFillPage ? "primary" : "warning";
	const remainingCount = Math.max(0, strength.totalCount - strength.completedCount);
	const missingCoreSections = strength.sections.filter(
		(section) => section.requiredForFill && !section.complete,
	);
	const hasMissingContact = missingCoreSections.some((section) => section.id === "contact");
	const hasMissingWorkAuth = missingCoreSections.some(
		(section) => section.id === "workAuthorization",
	);
	const pausedSubtitle =
		hasMissingContact && hasMissingWorkAuth
			? "Confirm contact details and work authorization before autofilling."
			: hasMissingContact
				? "Confirm contact details before autofilling."
				: hasMissingWorkAuth
					? "Confirm US work authorization before autofilling."
					: "Confirm required core details before autofilling.";

	const hasNonApplicableSections = strength.sections.some((section) => !section.applicable);
	const trimmedCountry = profile.personal.country.trim();
	const orderedSections = [
		...strength.sections.filter((section) => section.applicable),
		...strength.sections.filter((section) => !section.applicable),
	];

	const handleDismiss = () => {
		setDismissed(true);
		onDismiss?.();
	};

	if (canCollapse && collapsed) {
		return (
			<Card padding="sm">
				<div className="flex items-center justify-between gap-2">
					<div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
						<Sparkles className="h-4 w-4 shrink-0 text-brand" />
						<span className="text-xs font-semibold text-ink whitespace-nowrap">
							Profile Strength
						</span>
						<Badge variant={scoreVariant}>{strength.score}%</Badge>
						{remainingCount > 0 ? (
							<span className="text-xs text-ink-muted whitespace-nowrap">
								{remainingCount} optional {remainingCount === 1 ? "item" : "items"}
							</span>
						) : null}
					</div>
					<div className="flex items-center gap-0.5 shrink-0">
						<button
							type="button"
							aria-expanded={false}
							aria-label="Expand profile strength"
							onClick={() => setCollapsed(false)}
							className="rounded-[var(--radius-sm)] p-1 text-ink-muted hover:bg-subtle hover:text-ink cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
						>
							<ChevronDown className="h-4 w-4" />
						</button>
						<button
							type="button"
							aria-label="Dismiss profile strength"
							onClick={handleDismiss}
							className="rounded-[var(--radius-sm)] p-1 text-ink-muted hover:bg-subtle hover:text-ink cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
						>
							<X className="h-3.5 w-3.5" />
						</button>
					</div>
				</div>
			</Card>
		);
	}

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
								? hasNonApplicableSections
									? `Your profile is complete and ready for fast, accurate autofills (${strength.completedCount} of ${strength.totalCount} applicable sections).`
									: "Your profile is complete and ready for fast, accurate autofills."
								: strength.canFillPage
									? `${strength.completedCount} of ${strength.totalCount} ${hasNonApplicableSections ? "applicable sections" : "sections"} complete.`
									: pausedSubtitle}
						</p>
					</div>
					<div className="flex items-center gap-1 shrink-0">
						<Badge variant={scoreVariant}>{strength.score}%</Badge>
						{canCollapse ? (
							<>
								<button
									type="button"
									aria-expanded={true}
									aria-label="Collapse profile strength"
									onClick={() => setCollapsed(true)}
									className="rounded-[var(--radius-sm)] p-1 text-ink-muted hover:bg-subtle hover:text-ink cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
								>
									<ChevronUp className="h-4 w-4" />
								</button>
								<button
									type="button"
									aria-label="Dismiss profile strength"
									onClick={handleDismiss}
									className="rounded-[var(--radius-sm)] p-1 text-ink-muted hover:bg-subtle hover:text-ink cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
								>
									<X className="h-3.5 w-3.5" />
								</button>
							</>
						) : null}
					</div>
				</div>

				<ProgressBar
					value={strength.score}
					label="Profile strength"
					variant={strength.score >= 80 ? "success" : strength.canFillPage ? "primary" : "warning"}
					size="md"
				/>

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
					{orderedSections.map((section) => {
						const isNotApplicable = !section.applicable;
						const displayLabel =
							isNotApplicable && section.id === "workAuthorization"
								? "US Work Authorization"
								: section.label;
						const notRequiredText = trimmedCountry
							? `Not required for ${trimmedCountry}`
							: "Not required";

						return (
							<li
								key={section.id}
								className={`flex items-center justify-between gap-2 rounded-[var(--radius-md)] border px-2.5 py-2 text-xs ${
									isNotApplicable && !compact ? "sm:col-span-2 " : ""
								}${
									isNotApplicable
										? "border-border/70 bg-subtle/20 text-ink-muted"
										: section.complete
											? "border-border bg-subtle/20 text-ink-secondary"
											: section.requiredForFill
												? "border-[var(--color-warning-border)] bg-[var(--color-warning-soft)]/30 text-ink"
												: "border-border bg-surface text-ink"
								}`}
							>
								<div className="flex min-w-0 items-start gap-2">
									{isNotApplicable ? (
										<CircleMinus
											className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-muted"
											aria-hidden="true"
										/>
									) : section.complete ? (
										<CircleCheck
											className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--color-success)]"
											aria-hidden="true"
										/>
									) : section.requiredForFill ? (
										<CircleAlert
											className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--color-warning)]"
											aria-hidden="true"
										/>
									) : (
										<Circle
											className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-muted"
											aria-hidden="true"
										/>
									)}
									<div className="min-w-0">
										<div className="flex items-center gap-1.5">
											<span
												className={
													isNotApplicable
														? "text-ink-muted"
														: section.complete
															? "line-through opacity-75"
															: "font-medium"
												}
											>
												{displayLabel}
												{!isNotApplicable && section.complete ? (
													<span className="sr-only">, Completed</span>
												) : null}
											</span>
											{isNotApplicable ? (
												<span className="text-[10px] font-medium uppercase tracking-wide text-ink-muted">
													Optional
												</span>
											) : !section.complete && section.requiredForFill ? (
												<span className="text-[10px] font-semibold uppercase tracking-wide text-[var(--color-warning)]">
													Core
												</span>
											) : null}
										</div>
										{isNotApplicable ? (
											<p className="truncate text-[11px] text-ink-muted">{notRequiredText}</p>
										) : !section.complete && section.missingItems.length > 0 ? (
											<p className="truncate text-[11px] text-ink-muted">
												{section.missingItems.join(", ")}
											</p>
										) : null}
									</div>
								</div>

								{section.applicable && !section.complete ? (
									<Button
										variant="ghost"
										size="xs"
										rightIcon={<ArrowRight className="h-3 w-3" />}
										onClick={() => onNavigate(section.targetSection, section.id)}
										className="shrink-0 text-brand hover:bg-brand-soft hover:text-brand"
									>
										{section.actionLabel}
									</Button>
								) : null}
							</li>
						);
					})}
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

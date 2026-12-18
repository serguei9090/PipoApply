import { Lock, RefreshCw, ShieldAlert } from "lucide-react";
import { resolveEffectiveGateSeverity } from "../../core/messaging/scanHelpers";
import type { GateSeverity } from "../../core/schema";

export interface GateAlertBannerProps {
	hasCaptcha: boolean;
	hasLoginWall: boolean;
	gateSeverity?: GateSeverity;
	scanning?: boolean;
	filling?: boolean;
	canFillAnyway?: boolean;
	onRescan: () => void;
	onFillAnyway?: () => void;
}

export function GateAlertBanner({
	hasCaptcha,
	hasLoginWall,
	gateSeverity,
	scanning = false,
	filling = false,
	canFillAnyway = true,
	onRescan,
	onFillAnyway,
}: GateAlertBannerProps) {
	const effectiveSeverity = resolveEffectiveGateSeverity({
		hasCaptcha,
		hasLoginWall,
		gateSeverity,
	});

	if (effectiveSeverity === "none") {
		return null;
	}

	if (effectiveSeverity === "advisory") {
		return (
			<output
				data-gate-severity="advisory"
				className="block rounded-[var(--radius-lg)] border border-[var(--color-warning-border)] bg-[var(--color-warning-soft)] p-3 text-xs text-[var(--color-warning)]"
			>
				<div className="flex items-start gap-2.5">
					<ShieldAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
					<div className="min-w-0 flex-1">
						<p className="text-xs font-bold leading-tight">Passive Security Check Detected</p>
						<p className="mt-1 text-xs leading-snug opacity-90">
							This page uses an invisible background CAPTCHA. Autofill remains available—complete
							any prompt if one appears when submitting.
						</p>
					</div>
				</div>
			</output>
		);
	}

	const isBoth = hasCaptcha && hasLoginWall;
	const Icon = hasCaptcha || !hasLoginWall ? ShieldAlert : Lock;
	const heading = isBoth
		? "Verification & Sign-In Required"
		: hasCaptcha || !hasLoginWall
			? "CAPTCHA Verification Required"
			: "Sign-In Required";
	const description = isBoth
		? "Sign in and complete the security check on this page, then click Rescan Page to continue. If this is a false positive, you can override and fill now."
		: hasCaptcha || !hasLoginWall
			? "Complete the security check on this page, then click Rescan Page to continue. If this is a false positive, you can override and fill now."
			: "Sign in to your account on this page, then click Rescan Page to continue. If this is a false positive, you can override and fill now.";

	return (
		<section
			role="alert"
			data-gate-severity="blocking"
			className="rounded-[var(--radius-lg)] border border-[var(--color-danger-border)] bg-[var(--color-danger-soft)] p-3 text-xs text-[var(--color-danger)]"
		>
			<div className="flex items-start gap-2.5">
				<Icon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
				<div className="min-w-0 flex-1">
					<p className="text-xs font-bold leading-tight">{heading}</p>
					<p className="mt-1 text-xs leading-snug opacity-90">{description}</p>
					<div className="mt-3 flex items-center gap-2">
						<button
							type="button"
							disabled={scanning}
							onClick={onRescan}
							className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-md)] border border-border-strong bg-surface px-3 py-1.5 text-xs font-semibold text-ink shadow-[var(--shadow-sm)] transition-colors hover:bg-subtle cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] disabled:opacity-50 disabled:cursor-not-allowed"
						>
							<RefreshCw aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
							<span>{scanning ? "Rescanning..." : "Rescan Page"}</span>
						</button>
						{onFillAnyway ? (
							<button
								type="button"
								disabled={scanning || filling || !canFillAnyway}
								onClick={onFillAnyway}
								className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-md)] border border-[var(--color-danger-border)] bg-[var(--color-danger-border)]/45 px-3 py-1.5 text-xs font-semibold text-[var(--color-danger)] shadow-[var(--shadow-sm)] transition-colors hover:bg-[var(--color-danger-border)]/70 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] disabled:opacity-50 disabled:cursor-not-allowed"
							>
								<span>Fill Anyway</span>
							</button>
						) : null}
					</div>
				</div>
			</div>
		</section>
	);
}

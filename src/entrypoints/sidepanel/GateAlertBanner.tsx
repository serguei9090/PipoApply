import { Lock, ShieldAlert } from "lucide-react";

export interface GateAlertBannerProps {
	hasCaptcha: boolean;
	hasLoginWall: boolean;
	scanning?: boolean;
	onRescan: () => void;
}

export function GateAlertBanner({
	hasCaptcha,
	hasLoginWall,
	scanning = false,
	onRescan,
}: GateAlertBannerProps) {
	if (!hasCaptcha && !hasLoginWall) {
		return null;
	}

	const isBoth = hasCaptcha && hasLoginWall;
	const Icon = hasCaptcha ? ShieldAlert : Lock;
	const heading = isBoth
		? "Verification & Sign-In Required"
		: hasCaptcha
			? "CAPTCHA Verification Required"
			: "Sign-In Required";
	const description = isBoth
		? "Sign in and complete the security check on this page, then click Rescan Page to continue."
		: hasCaptcha
			? "Complete the security check on this page, then click Rescan Page to continue."
			: "Sign in to your account on this page, then click Rescan Page to continue.";

	return (
		<section
			role="alert"
			className="rounded-[var(--radius-lg)] border border-[var(--color-danger-border)] bg-[var(--color-danger-soft)] p-3 text-xs text-[var(--color-danger)]"
		>
			<div className="flex items-start gap-2.5">
				<Icon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
				<div className="min-w-0 flex-1">
					<p className="text-xs font-bold leading-tight">{heading}</p>
					<p className="mt-1 text-xs leading-snug opacity-90">{description}</p>
					<button
						type="button"
						disabled={scanning}
						onClick={onRescan}
						className="mt-2.5 inline-flex items-center justify-center rounded-[var(--radius-md)] border border-[var(--color-danger-border)] bg-surface px-3 py-1.5 text-xs font-semibold text-[var(--color-danger)] shadow-[var(--shadow-sm)] transition-colors hover:bg-[var(--color-danger-soft)] cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] disabled:opacity-50 disabled:cursor-not-allowed"
					>
						{scanning ? "Rescanning..." : "Rescan Page"}
					</button>
				</div>
			</div>
		</section>
	);
}

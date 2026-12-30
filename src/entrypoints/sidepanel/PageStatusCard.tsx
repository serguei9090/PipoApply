import {
	Bookmark,
	BookmarkCheck,
	CircleAlert,
	CircleCheck,
	FileSearch,
	Globe,
	Info,
	RefreshCw,
	ShieldAlert,
	TriangleAlert,
	User,
} from "lucide-react";
import type { ReactNode } from "react";
import { Badge, type BadgeVariant, Button, Card } from "../../components/ui";
import type { FrameScanSummary } from "../../core/schema";
import { getAtsPlatformLabel } from "../../core/ui";
import {
	type PageEligibilityState,
	type PermissionRequestState,
	formatDisplayUrl,
} from "./pageEligibility";

type FallbackEligibility = Exclude<PageEligibilityState, "scanning" | "ready">;
type FallbackActionLayout = "single" | "stack" | "grid";

const FALLBACK_ACTION_LAYOUT_CLASSES: Record<FallbackActionLayout, string> = {
	single: "pt-0.5",
	stack: "space-y-1.5 pt-0.5",
	grid: "grid grid-cols-2 gap-1.5 pt-0.5",
};

interface EligibilityFallbackCardProps {
	eligibility: FallbackEligibility;
	badgeVariant: BadgeVariant;
	badgeIcon: ReactNode;
	badgeLabel: string;
	title: string;
	subtitle?: string;
	body: ReactNode;
	headerAction?: ReactNode;
	primaryAction?: ReactNode;
	actionLayout: FallbackActionLayout;
	onOpenProfile: () => void;
}

function EligibilityFallbackCard({
	eligibility,
	badgeVariant,
	badgeIcon,
	badgeLabel,
	title,
	subtitle,
	body,
	headerAction,
	primaryAction,
	actionLayout,
	onOpenProfile,
}: EligibilityFallbackCardProps) {
	return (
		<Card padding="sm" data-page-eligibility={eligibility}>
			<div className="space-y-2.5">
				<div
					className={
						headerAction
							? "flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5"
							: "flex items-center justify-between gap-2"
					}
				>
					<Badge variant={badgeVariant} icon={badgeIcon}>
						{badgeLabel}
					</Badge>
					{headerAction ? (
						<div className="ml-auto flex shrink-0 items-center gap-1">{headerAction}</div>
					) : null}
				</div>

				<div className="min-w-0 space-y-0.5">
					<h2 className="text-sm font-semibold leading-snug text-ink">{title}</h2>
					{subtitle ? <p className="text-xs text-ink-secondary truncate">{subtitle}</p> : null}
				</div>

				{typeof body === "string" ? (
					<p className="text-xs leading-relaxed text-ink-secondary">{body}</p>
				) : (
					body
				)}

				<div className={FALLBACK_ACTION_LAYOUT_CLASSES[actionLayout]}>
					{primaryAction}
					<Button
						variant={primaryAction ? "ghost" : "secondary"}
						size="sm"
						fullWidth
						leftIcon={<User className="h-3.5 w-3.5" />}
						onClick={onOpenProfile}
					>
						Open Profile
					</Button>
				</div>
			</div>
		</Card>
	);
}

export interface PageStatusCardProps {
	eligibility: PageEligibilityState;
	tabUrl: string;
	scan: FrameScanSummary | null;
	scanning: boolean;
	savingJob: boolean;
	canSaveJob: boolean;
	isJobBookmarked: boolean;
	isJobTracked: boolean;
	matchedStatusLabel: string | null;
	permissionState: PermissionRequestState;
	permissionError: string | null;
	canAllowSite: boolean;
	onSaveJob: () => void;
	onRescan: () => void;
	onAllowSite: () => void;
	onOpenProfile: () => void;
}

export function PageStatusCard({
	eligibility,
	tabUrl,
	scan,
	scanning,
	savingJob,
	canSaveJob,
	isJobBookmarked,
	isJobTracked,
	matchedStatusLabel,
	permissionState,
	permissionError,
	canAllowSite,
	onSaveJob,
	onRescan,
	onAllowSite,
	onOpenProfile,
}: PageStatusCardProps) {
	if (eligibility === "scanning") {
		return (
			<Card padding="sm">
				{/* biome-ignore lint/a11y/useSemanticElements: explicit role="status" loading skeleton for assistive technologies */}
				<div role="status" aria-label="Scanning page" className="min-h-[72px] space-y-2">
					<span className="sr-only">Scanning page...</span>
					<div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
						<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
							<div className="h-5 w-20 shrink-0 animate-pulse rounded-[var(--radius-full)] bg-subtle" />
							<span aria-hidden="true" className="text-xs text-ink-muted whitespace-nowrap">
								Scanning page...
							</span>
						</div>
						<div className="ml-auto flex shrink-0 items-center gap-1">
							<Button
								variant="ghost"
								size="xs"
								disabled
								leftIcon={<Bookmark className="h-3.5 w-3.5" />}
								className="whitespace-nowrap"
							>
								Save Job
							</Button>
							<Button
								variant="ghost"
								size="xs"
								aria-label="Rescan page"
								title="Rescan page"
								disabled
							>
								<RefreshCw className="h-3.5 w-3.5 animate-spin" />
							</Button>
						</div>
					</div>
					<div className="space-y-1.5 animate-pulse">
						<div className="h-4 w-4/5 rounded-[var(--radius-sm)] bg-subtle" />
						<div className="h-3.5 w-3/5 rounded-[var(--radius-sm)] bg-subtle" />
					</div>
				</div>
			</Card>
		);
	}

	const displayUrl = formatDisplayUrl(tabUrl);
	const isRequestingPermission = permissionState === "requesting";

	const saveJobButton = (
		<Button
			variant={isJobTracked ? "secondary" : "ghost"}
			size="xs"
			disabled={savingJob || !canSaveJob}
			leftIcon={
				isJobBookmarked ? (
					<BookmarkCheck className="h-3.5 w-3.5 text-[var(--color-success)]" />
				) : isJobTracked ? (
					<CircleCheck className="h-3.5 w-3.5" />
				) : (
					<Bookmark className="h-3.5 w-3.5" />
				)
			}
			onClick={onSaveJob}
			title={
				isJobBookmarked
					? "Update this saved job in Application History"
					: isJobTracked
						? "Update application details in Application History"
						: "Save this job to Application History"
			}
			className="whitespace-nowrap"
		>
			{isJobBookmarked ? "Saved" : (matchedStatusLabel ?? "Save Job")}
		</Button>
	);

	const rescanButton = (
		<Button
			variant="ghost"
			size="xs"
			aria-label="Rescan page"
			title="Rescan page"
			disabled={scanning}
			onClick={onRescan}
		>
			<RefreshCw className={`h-3.5 w-3.5 ${scanning ? "animate-spin" : ""}`} />
		</Button>
	);

	if (eligibility === "ready" && scan) {
		return (
			<Card padding="sm" data-page-eligibility="ready">
				<div className="space-y-2">
					<div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
						<div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
							<Badge variant="primary">{getAtsPlatformLabel(scan.atsPlatform)}</Badge>
							<span className="text-xs text-ink-muted whitespace-nowrap">
								{scan.fieldCount} {scan.fieldCount === 1 ? "field" : "fields"}
							</span>
						</div>
						<div className="ml-auto flex shrink-0 items-center gap-1">
							{saveJobButton}
							{rescanButton}
						</div>
					</div>

					<div className="min-w-0">
						<h2 className="text-sm font-semibold leading-snug text-ink wrap-break-word">
							{scan.role || "Job Application Page"}
						</h2>
						<p className="text-xs text-ink-secondary truncate">
							{scan.company || displayUrl || "Open a job application page"}
						</p>
					</div>
				</div>
			</Card>
		);
	}

	if (eligibility === "unsupported_url") {
		return (
			<EligibilityFallbackCard
				eligibility="unsupported_url"
				badgeVariant="neutral"
				badgeIcon={<CircleAlert className="h-3 w-3" />}
				badgeLabel="Unavailable"
				title="Unsupported Page"
				subtitle={displayUrl}
				body="PipoApply cannot autofill browser or extension pages. Copy your details from Profile instead."
				actionLayout="single"
				onOpenProfile={onOpenProfile}
			/>
		);
	}

	if (eligibility === "https_required") {
		return (
			<EligibilityFallbackCard
				eligibility="https_required"
				badgeVariant="warning"
				badgeIcon={<ShieldAlert className="h-3 w-3" />}
				badgeLabel="Insecure HTTP"
				title="HTTPS Required"
				subtitle={displayUrl}
				body="Autofill requires a secure HTTPS connection. Switch to the HTTPS version of this page or copy your details from Profile."
				actionLayout="single"
				onOpenProfile={onOpenProfile}
			/>
		);
	}

	if (eligibility === "needs_permission") {
		const permissionBody =
			permissionState === "denied" ? (
				<output className="flex items-start gap-2 rounded-[var(--radius-md)] border border-[var(--color-warning-border)] border-l-4 border-l-[var(--color-warning)] bg-[var(--color-warning-soft)] p-2.5 text-xs text-[var(--color-warning)]">
					<Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
					<span>Permission was not granted. Click below to retry or copy fields from Profile.</span>
				</output>
			) : permissionState === "error" ? (
				<div
					role="alert"
					className="flex items-start gap-2 rounded-[var(--radius-md)] border border-[var(--color-danger-border)] border-l-4 border-l-[var(--color-danger)] bg-[var(--color-danger-soft)] p-2.5 text-xs text-[var(--color-danger)]"
				>
					<CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
					<span>
						{permissionError ||
							"Could not request site access. Try again or copy fields from Profile."}
					</span>
				</div>
			) : isRequestingPermission ? (
				"Waiting for Chrome site access confirmation..."
			) : (
				"Grant access to this site so PipoApply can scan and autofill fields on this page."
			);

		return (
			<EligibilityFallbackCard
				eligibility="needs_permission"
				badgeVariant="warning"
				badgeIcon={<TriangleAlert className="h-3 w-3" />}
				badgeLabel="Permission Needed"
				title="Site Access Required"
				subtitle={displayUrl}
				body={permissionBody}
				headerAction={saveJobButton}
				primaryAction={
					<Button
						variant="secondary"
						size="sm"
						fullWidth
						disabled={isRequestingPermission || !canAllowSite}
						leftIcon={<Globe className="h-3.5 w-3.5" />}
						onClick={onAllowSite}
						className="border-brand! text-brand! hover:bg-brand-soft!"
					>
						{isRequestingPermission ? "Requesting Access..." : "Allow This Site & Scan"}
					</Button>
				}
				actionLayout="stack"
				onOpenProfile={onOpenProfile}
			/>
		);
	}

	// eligibility === "no_fields"
	return (
		<EligibilityFallbackCard
			eligibility="no_fields"
			badgeVariant="neutral"
			badgeIcon={<FileSearch className="h-3 w-3" />}
			badgeLabel="0 Fields"
			title="No Fields Found"
			subtitle={scan?.company || displayUrl}
			body="No fillable application fields were detected on this page yet. Rescan after the form loads or copy your details from Profile."
			headerAction={saveJobButton}
			primaryAction={
				<Button
					variant="secondary"
					size="sm"
					fullWidth
					disabled={scanning}
					leftIcon={<RefreshCw className={`h-3.5 w-3.5 ${scanning ? "animate-spin" : ""}`} />}
					onClick={onRescan}
				>
					Rescan
				</Button>
			}
			actionLayout="grid"
			onOpenProfile={onOpenProfile}
		/>
	);
}

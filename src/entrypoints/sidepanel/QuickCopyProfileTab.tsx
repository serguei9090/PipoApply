import {
	Briefcase,
	Check,
	Copy,
	ExternalLink,
	GraduationCap,
	ShieldCheck,
	Sparkles,
	User,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Badge, Button, Card, LiveStatus } from "../../components/ui";
import type { CandidateProfile, ResumeVariant } from "../../core/schema";

export interface QuickCopyProfileTabProps {
	profile: CandidateProfile | null;
	activeVariant: ResumeVariant | null;
	onOpenDashboard: (section?: string) => void;
	onCopied?: (label: string) => void;
	onCopyError?: () => void;
}

interface CopyRowItem {
	key: string;
	label: string;
	value: string;
	multiline?: boolean;
}

async function copyToClipboard(value: string): Promise<boolean> {
	try {
		if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
			await navigator.clipboard.writeText(value);
			return true;
		}
	} catch {
		// Fall through to execCommand fallback
	}

	if (typeof document === "undefined") return false;
	try {
		const textarea = document.createElement("textarea");
		textarea.value = value;
		textarea.setAttribute("readonly", "");
		textarea.style.position = "fixed";
		textarea.style.opacity = "0";
		document.body.appendChild(textarea);
		textarea.select();
		const copied = document.execCommand("copy");
		textarea.remove();
		return copied;
	} catch {
		return false;
	}
}

function formatBooleanAnswer(val: boolean | null | undefined): string {
	if (val === true) return "Yes";
	if (val === false) return "No";
	return "";
}

function formatDateRange(startDate: string, endDate: string, current?: boolean): string {
	const start = startDate.trim();
	const end = current ? "Present" : endDate.trim();
	if (start && end) return `${start} – ${end}`;
	return start || end;
}

export function QuickCopyProfileTab({
	profile,
	activeVariant,
	onOpenDashboard,
	onCopied,
	onCopyError,
}: QuickCopyProfileTabProps) {
	const [copiedKey, setCopiedKey] = useState<string | null>(null);
	const [copyStatus, setCopyStatus] = useState("");
	const resetTimerRef = useRef<number | null>(null);

	useEffect(() => {
		return () => {
			if (resetTimerRef.current !== null) {
				window.clearTimeout(resetTimerRef.current);
			}
		};
	}, []);

	const handleCopy = async (key: string, label: string, value: string) => {
		const trimmed = value.trim();
		if (!trimmed) return;
		const ok = await copyToClipboard(trimmed);
		if (!ok) {
			setCopyStatus(`Could not copy ${label}.`);
			onCopyError?.();
			return;
		}
		setCopiedKey(key);
		setCopyStatus(`Copied ${label}.`);
		if (resetTimerRef.current !== null) {
			window.clearTimeout(resetTimerRef.current);
		}
		resetTimerRef.current = window.setTimeout(() => {
			setCopiedKey((current) => (current === key ? null : current));
			setCopyStatus("");
			resetTimerRef.current = null;
		}, 1500);
		onCopied?.(label);
	};

	if (!profile) {
		return (
			<Card padding="sm">
				{/* biome-ignore lint/a11y/useSemanticElements: explicit role="status" loading skeleton for assistive technologies */}
				<div role="status" aria-label="Loading profile" className="space-y-2.5">
					<span className="sr-only">Loading profile...</span>
					<div className="h-4 w-28 animate-pulse rounded-[var(--radius-sm)] bg-subtle" />
					<div className="space-y-2">
						{["row-1", "row-2", "row-3", "row-4"].map((id) => (
							<div
								key={id}
								className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] bg-subtle/60 px-2 py-2 animate-pulse"
							>
								<div className="flex-1 space-y-1.5">
									<div className="h-2.5 w-16 rounded-[var(--radius-sm)] bg-border" />
									<div className="h-3.5 w-36 rounded-[var(--radius-sm)] bg-border" />
								</div>
								<div className="h-4 w-4 shrink-0 rounded-[var(--radius-sm)] bg-border" />
							</div>
						))}
					</div>
				</div>
			</Card>
		);
	}

	const { personal, workAuthorization, experience, education } = profile;
	const fullName =
		personal.fullName.trim() || [personal.firstName, personal.lastName].filter(Boolean).join(" ");
	const location =
		personal.location.trim() ||
		[personal.city, personal.state, personal.country].filter(Boolean).join(", ");

	const personalRows: CopyRowItem[] = [
		{ key: "personal.fullName", label: "Full Name", value: fullName },
		{ key: "personal.firstName", label: "First Name", value: personal.firstName },
		{ key: "personal.lastName", label: "Last Name", value: personal.lastName },
		{ key: "personal.preferredName", label: "Preferred Name", value: personal.preferredName },
		{ key: "personal.pronouns", label: "Pronouns", value: personal.pronouns },
		{ key: "personal.email", label: "Email", value: personal.email },
		{
			key: "personal.phoneCountryCode",
			label: "Phone Country Code",
			value: personal.phoneCountryCode,
		},
		{ key: "personal.phone", label: "Phone", value: personal.phone },
		{ key: "personal.streetAddress", label: "Street Address", value: personal.streetAddress },
		{ key: "personal.location", label: "Location", value: location },
		{ key: "personal.city", label: "City", value: personal.city },
		{ key: "personal.state", label: "State", value: personal.state },
		{ key: "personal.country", label: "Country", value: personal.country },
		{ key: "personal.postalCode", label: "Postal Code", value: personal.postalCode },
		{ key: "personal.linkedinUrl", label: "LinkedIn", value: personal.linkedinUrl },
		{ key: "personal.githubUrl", label: "GitHub", value: personal.githubUrl },
		{ key: "personal.portfolioUrl", label: "Portfolio", value: personal.portfolioUrl },
		{ key: "personal.websiteUrl", label: "Website", value: personal.websiteUrl },
	].filter((row) => row.value.trim().length > 0);

	const authorizedCountriesValue = (workAuthorization.authorizedCountries ?? [])
		.map((country) => country.trim())
		.filter(Boolean)
		.join(", ");

	const workAuthRows: CopyRowItem[] = [
		{
			key: "workAuth.authorizedInUS",
			label: "Authorized in US",
			value: formatBooleanAnswer(workAuthorization.authorizedInUS),
		},
		{
			key: "workAuth.authorizedCountries",
			label: "Authorized Countries",
			value: authorizedCountriesValue,
		},
		{
			key: "workAuth.requiresSponsorship",
			label: "Requires Sponsorship",
			value: formatBooleanAnswer(workAuthorization.requiresSponsorship),
		},
		{ key: "workAuth.visaStatus", label: "Visa Status", value: workAuthorization.visaStatus },
		{
			key: "workAuth.willingToRelocate",
			label: "Willing to Relocate",
			value: formatBooleanAnswer(workAuthorization.willingToRelocate),
		},
		{
			key: "workAuth.remotePreference",
			label: "Remote Preference",
			value: workAuthorization.remotePreference,
		},
		{ key: "workAuth.noticePeriod", label: "Notice Period", value: workAuthorization.noticePeriod },
		{
			key: "workAuth.salaryExpectation",
			label: "Salary Expectation",
			value: workAuthorization.salaryExpectation,
		},
	].filter((row) => row.value.trim().length > 0);

	const seenSkills = new Set<string>();
	const skills: string[] = [];
	for (const rawSkill of [...(profile.skills ?? []), ...(activeVariant?.skills ?? [])]) {
		const trimmed = rawSkill.trim();
		if (!trimmed) continue;
		const normalizedKey = trimmed.toLowerCase();
		if (seenSkills.has(normalizedKey)) continue;
		seenSkills.add(normalizedKey);
		skills.push(trimmed);
	}

	const hasAnyContent =
		personalRows.length > 0 ||
		workAuthRows.length > 0 ||
		experience.length > 0 ||
		education.length > 0 ||
		skills.length > 0;

	if (!hasAnyContent) {
		return (
			<Card padding="sm">
				<div className="space-y-2.5 text-center py-2">
					<p className="text-xs font-semibold text-ink">No profile details saved yet</p>
					<p className="text-[11px] text-ink-muted">
						Add your contact info, work history, and resume in the Dashboard so you can copy fields
						here on unsupported sites.
					</p>
					<Button
						variant="secondary"
						size="sm"
						leftIcon={<ExternalLink className="h-3.5 w-3.5" />}
						onClick={() => onOpenDashboard("profile")}
					>
						Open Master Profile
					</Button>
				</div>
			</Card>
		);
	}

	const renderCopyRow = (row: CopyRowItem) => {
		const isCopied = copiedKey === row.key;
		return (
			<button
				key={row.key}
				type="button"
				aria-label={`Copy ${row.label}`}
				onClick={() => void handleCopy(row.key, row.label, row.value)}
				className="group flex w-full items-start justify-between gap-2 rounded-[var(--radius-sm)] border border-transparent px-2 py-1.5 text-left transition-colors hover:border-border hover:bg-subtle cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--color-focus-ring)]"
			>
				<div className="min-w-0 flex-1">
					<p className="text-[10px] font-medium uppercase tracking-wide text-ink-muted">
						{row.label}
					</p>
					<p
						className={`text-xs text-ink ${
							row.multiline ? "whitespace-pre-line line-clamp-3" : "truncate"
						}`}
					>
						{row.value}
					</p>
				</div>
				<span className="mt-1 shrink-0 text-ink-muted group-hover:text-brand">
					{isCopied ? <Check className="h-3.5 w-3.5 text-ok" /> : <Copy className="h-3.5 w-3.5" />}
				</span>
			</button>
		);
	};

	return (
		<div className="space-y-3">
			<LiveStatus message={copyStatus} />
			<div className="flex items-center justify-between gap-2 px-0.5">
				<p className="text-[11px] text-ink-muted">Click any item to copy for manual entry.</p>
				<Button
					variant="ghost"
					size="sm"
					onClick={() => onOpenDashboard("profile")}
					className="!px-2 !py-0.5 !text-[11px]"
				>
					Edit Profile
				</Button>
			</div>

			{personalRows.length > 0 ? (
				<Card padding="sm">
					<div className="mb-1.5 flex items-center gap-1.5">
						<User className="h-3.5 w-3.5 text-brand" />
						<h2 className="text-xs font-semibold text-ink">Contact &amp; Links</h2>
					</div>
					<div className="divide-y divide-border/50">{personalRows.map(renderCopyRow)}</div>
				</Card>
			) : null}

			{workAuthRows.length > 0 ? (
				<Card padding="sm">
					<div className="mb-1.5 flex items-center gap-1.5">
						<ShieldCheck className="h-3.5 w-3.5 text-brand" />
						<h2 className="text-xs font-semibold text-ink">Work Authorization</h2>
					</div>
					<div className="divide-y divide-border/50">{workAuthRows.map(renderCopyRow)}</div>
				</Card>
			) : null}

			{experience.length > 0 ? (
				<Card padding="sm">
					<div className="mb-1.5 flex items-center gap-1.5">
						<Briefcase className="h-3.5 w-3.5 text-brand" />
						<h2 className="text-xs font-semibold text-ink">Experience</h2>
					</div>
					<div className="space-y-2.5">
						{experience.map((exp, idx) => {
							const dates = formatDateRange(exp.startDate, exp.endDate, exp.current);
							const bulletsText = exp.bullets
								.map((b) => b.trim())
								.filter(Boolean)
								.join("\n");
							const rows: CopyRowItem[] = [
								{ key: `exp.${exp.id}.company`, label: "Company", value: exp.company },
								{ key: `exp.${exp.id}.title`, label: "Title", value: exp.title },
								{ key: `exp.${exp.id}.dates`, label: "Dates", value: dates },
								{ key: `exp.${exp.id}.location`, label: "Location", value: exp.location },
								{
									key: `exp.${exp.id}.summary`,
									label: "Summary",
									value: exp.summary,
									multiline: true,
								},
								{
									key: `exp.${exp.id}.bullets`,
									label: "Highlights",
									value: bulletsText,
									multiline: true,
								},
							].filter((r) => r.value.trim().length > 0);

							return (
								<div
									key={exp.id || idx}
									className="rounded-[var(--radius-sm)] border border-border/70 p-1.5"
								>
									<p className="px-2 pb-1 text-[11px] font-semibold text-ink truncate">
										{exp.title || exp.company || `Role ${idx + 1}`}
										{exp.title && exp.company ? ` · ${exp.company}` : ""}
									</p>
									<div className="divide-y divide-border/40">{rows.map(renderCopyRow)}</div>
								</div>
							);
						})}
					</div>
				</Card>
			) : null}

			{education.length > 0 ? (
				<Card padding="sm">
					<div className="mb-1.5 flex items-center gap-1.5">
						<GraduationCap className="h-3.5 w-3.5 text-brand" />
						<h2 className="text-xs font-semibold text-ink">Education</h2>
					</div>
					<div className="space-y-2.5">
						{education.map((edu, idx) => {
							const dates = formatDateRange(edu.startDate, edu.endDate);
							const rows: CopyRowItem[] = [
								{ key: `edu.${edu.id}.school`, label: "School", value: edu.school },
								{ key: `edu.${edu.id}.degree`, label: "Degree", value: edu.degree },
								{ key: `edu.${edu.id}.field`, label: "Field of Study", value: edu.fieldOfStudy },
								{ key: `edu.${edu.id}.dates`, label: "Dates", value: dates },
								{ key: `edu.${edu.id}.gpa`, label: "GPA", value: edu.gpa },
							].filter((r) => r.value.trim().length > 0);

							return (
								<div
									key={edu.id || idx}
									className="rounded-[var(--radius-sm)] border border-border/70 p-1.5"
								>
									<p className="px-2 pb-1 text-[11px] font-semibold text-ink truncate">
										{edu.school || `Education ${idx + 1}`}
									</p>
									<div className="divide-y divide-border/40">{rows.map(renderCopyRow)}</div>
								</div>
							);
						})}
					</div>
				</Card>
			) : null}

			{skills.length > 0 ? (
				<Card padding="sm">
					<div className="mb-2 flex items-center justify-between gap-2">
						<div className="flex items-center gap-1.5">
							<Sparkles className="h-3.5 w-3.5 text-brand" />
							<h2 className="text-xs font-semibold text-ink">Skills</h2>
							<Badge variant="neutral">{skills.length}</Badge>
						</div>
						<Button
							variant="ghost"
							size="sm"
							aria-label="Copy all skills"
							onClick={() => void handleCopy("skills.all", "All Skills", skills.join(", "))}
							className="!px-2 !py-0.5 !text-[11px]"
						>
							{copiedKey === "skills.all" ? "Copied" : "Copy All"}
						</Button>
					</div>
					<div className="flex flex-wrap gap-1.5">
						{skills.map((skill) => {
							const key = `skill.${skill}`;
							const isCopied = copiedKey === key;
							return (
								<Button
									key={key}
									variant="secondary"
									size="xs"
									aria-label={`Copy skill ${skill}`}
									rightIcon={
										isCopied ? (
											<Check className="h-3 w-3 text-ok" />
										) : (
											<Copy className="h-2.5 w-2.5 text-ink-muted" />
										)
									}
									onClick={() => void handleCopy(key, skill, skill)}
									className="!rounded-[var(--radius-full)] !bg-subtle !border-border !shadow-none !font-normal hover:!border-brand hover:!text-brand"
								>
									{skill}
								</Button>
							);
						})}
					</div>
				</Card>
			) : null}
		</div>
	);
}

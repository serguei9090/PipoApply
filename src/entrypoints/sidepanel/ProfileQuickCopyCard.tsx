import { Check, ChevronDown, ChevronRight, Copy, User } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Badge, Button, Card, LiveStatus } from "../../components/ui";
import type { CandidateProfile } from "../../core/schema";

interface QuickCopyItem {
	id: string;
	label: string;
	value: string;
}

interface QuickCopyGroup {
	title: string;
	items: QuickCopyItem[];
}

export interface ProfileQuickCopyCardProps {
	profile: CandidateProfile | null;
	defaultExpanded?: boolean;
	onOpenProfile?: () => void;
	onCopyText?: (value: string) => Promise<void> | void;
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

export function buildQuickCopyGroups(profile: CandidateProfile | null): QuickCopyGroup[] {
	if (!profile) return [];

	const { personal, experience, education } = profile;
	const fullName =
		personal.fullName.trim() ||
		[personal.firstName, personal.lastName].filter(Boolean).join(" ").trim();
	const location =
		personal.location.trim() ||
		[personal.city, personal.state, personal.country].filter(Boolean).join(", ").trim();

	const contactItems: QuickCopyItem[] = [
		{ id: "fullName", label: "Full Name", value: fullName },
		{ id: "firstName", label: "First Name", value: personal.firstName.trim() },
		{ id: "lastName", label: "Last Name", value: personal.lastName.trim() },
		{ id: "email", label: "Email", value: personal.email.trim() },
		{ id: "phone", label: "Phone", value: personal.phone.trim() },
		{ id: "location", label: "Location", value: location },
	].filter((item) => item.value.length > 0);

	const linkItems: QuickCopyItem[] = [
		{ id: "linkedinUrl", label: "LinkedIn", value: personal.linkedinUrl.trim() },
		{ id: "githubUrl", label: "GitHub", value: personal.githubUrl.trim() },
		{ id: "portfolioUrl", label: "Portfolio", value: personal.portfolioUrl.trim() },
		{ id: "websiteUrl", label: "Website", value: personal.websiteUrl.trim() },
	].filter((item) => item.value.length > 0);

	const experienceItems: QuickCopyItem[] = [];
	for (const [idx, exp] of experience.slice(0, 3).entries()) {
		const prefix = experience.length > 1 ? ` #${idx + 1}` : "";
		if (exp.company.trim()) {
			experienceItems.push({
				id: `exp-${idx}-company`,
				label: `Company${prefix}`,
				value: exp.company.trim(),
			});
		}
		if (exp.title.trim()) {
			experienceItems.push({
				id: `exp-${idx}-title`,
				label: `Title${prefix}`,
				value: exp.title.trim(),
			});
		}
		const summaryText = exp.summary.trim() || exp.bullets.filter(Boolean).join("\n").trim();
		if (summaryText) {
			experienceItems.push({
				id: `exp-${idx}-summary`,
				label: `Summary${prefix}`,
				value: summaryText,
			});
		}
	}

	const educationItems: QuickCopyItem[] = [];
	for (const [idx, edu] of education.slice(0, 2).entries()) {
		const prefix = education.length > 1 ? ` #${idx + 1}` : "";
		if (edu.school.trim()) {
			educationItems.push({
				id: `edu-${idx}-school`,
				label: `School${prefix}`,
				value: edu.school.trim(),
			});
		}
		if (edu.degree.trim()) {
			educationItems.push({
				id: `edu-${idx}-degree`,
				label: `Degree${prefix}`,
				value: edu.degree.trim(),
			});
		}
		if (edu.fieldOfStudy.trim()) {
			educationItems.push({
				id: `edu-${idx}-field`,
				label: `Major${prefix}`,
				value: edu.fieldOfStudy.trim(),
			});
		}
	}

	return [
		{ title: "Contact", items: contactItems },
		{ title: "Links", items: linkItems },
		{ title: "Experience", items: experienceItems },
		{ title: "Education", items: educationItems },
	].filter((group) => group.items.length > 0);
}

export function ProfileQuickCopyCard({
	profile,
	defaultExpanded = false,
	onOpenProfile,
	onCopyText,
}: ProfileQuickCopyCardProps) {
	const [expanded, setExpanded] = useState(defaultExpanded);
	const [copiedId, setCopiedId] = useState<string | null>(null);
	const [copyStatus, setCopyStatus] = useState("");
	const resetTimerRef = useRef<number | null>(null);

	useEffect(() => {
		setExpanded(defaultExpanded);
	}, [defaultExpanded]);

	useEffect(() => {
		return () => {
			if (resetTimerRef.current !== null) {
				window.clearTimeout(resetTimerRef.current);
			}
		};
	}, []);

	const groups = useMemo(() => buildQuickCopyGroups(profile), [profile]);
	const totalItems = useMemo(
		() => groups.reduce((acc, group) => acc + group.items.length, 0),
		[groups],
	);

	const handleCopy = async (item: QuickCopyItem) => {
		if (onCopyText) {
			await onCopyText(item.value);
		} else {
			const ok = await copyToClipboard(item.value);
			if (!ok) {
				setCopyStatus(`Could not copy ${item.label}.`);
				return;
			}
		}
		setCopiedId(item.id);
		setCopyStatus(`Copied ${item.label}.`);
		if (resetTimerRef.current !== null) {
			window.clearTimeout(resetTimerRef.current);
		}
		resetTimerRef.current = window.setTimeout(() => {
			setCopiedId((current) => (current === item.id ? null : current));
			setCopyStatus("");
			resetTimerRef.current = null;
		}, 1500);
	};

	return (
		<Card padding="sm">
			<LiveStatus message={copyStatus} />
			<button
				type="button"
				aria-expanded={expanded}
				onClick={() => setExpanded((prev) => !prev)}
				className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-sm)] text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
			>
				<div className="flex items-center gap-1.5 min-w-0">
					<User className="h-3.5 w-3.5 shrink-0 text-brand" />
					<span className="text-xs font-semibold text-ink truncate">Profile Quick-Copy</span>
					{totalItems > 0 ? <Badge variant="neutral">{totalItems}</Badge> : null}
				</div>
				{expanded ? (
					<ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
				) : (
					<ChevronRight className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
				)}
			</button>

			{expanded ? (
				<div className="mt-2.5 space-y-3 border-t border-border pt-2.5">
					{groups.length === 0 ? (
						<div className="space-y-2">
							<p className="text-[11px] text-ink-muted">
								Add your contact info, links, education, and experience in Profile to copy them in
								one click on any page.
							</p>
							{onOpenProfile ? (
								<Button variant="secondary" size="sm" fullWidth onClick={onOpenProfile}>
									Open Profile
								</Button>
							) : null}
						</div>
					) : (
						groups.map((group) => (
							<div key={group.title} className="space-y-1">
								<p className="text-[10px] font-semibold uppercase tracking-wide text-ink-muted">
									{group.title}
								</p>
								<div className="space-y-1">
									{group.items.map((item) => {
										const isCopied = copiedId === item.id;
										return (
											<div
												key={item.id}
												className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] bg-subtle px-2 py-1.5"
											>
												<div className="min-w-0 flex-1">
													<p className="text-[10px] text-ink-muted leading-tight">{item.label}</p>
													<p className="text-xs text-ink truncate" title={item.value}>
														{item.value}
													</p>
												</div>
												<Button
													variant="ghost"
													size="sm"
													aria-label={`Copy ${item.label}`}
													onClick={() => void handleCopy(item)}
													className="!px-1.5 !py-1 shrink-0"
												>
													{isCopied ? (
														<Check className="h-3.5 w-3.5 text-[var(--color-success)]" />
													) : (
														<Copy className="h-3.5 w-3.5" />
													)}
												</Button>
											</div>
										);
									})}
								</div>
							</div>
						))
					)}
				</div>
			) : null}
		</Card>
	);
}

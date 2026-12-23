import {
	FileUp,
	Info,
	LoaderCircle,
	Plus,
	RefreshCw,
	RotateCcw,
	Save,
	TriangleAlert,
} from "lucide-react";
import {
	type Ref,
	useCallback,
	useEffect,
	useImperativeHandle,
	useMemo,
	useRef,
	useState,
} from "react";
import { ZodError } from "zod";
import { PageHeader } from "../../../components/common";
import {
	Button,
	Card,
	ChipRemoveButton,
	Input,
	Modal,
	NullableBooleanField,
	Select,
	Toast,
	type ToastVariant,
} from "../../../components/ui";
import {
	type ProfileStrengthSectionId,
	isNonUsCountry,
} from "../../../core/profile/profileStrength";
import type {
	ApplicationDefaults,
	CandidateProfile,
	PersonalInfo,
	WorkAuthorization,
} from "../../../core/schema";
import { localStore } from "../../../core/storage";
import { ProfileDiffView } from "../../vault/components/ProfileDiffModal";
import {
	type ProfileDiffResult,
	type ProfileDiffSelection,
	type ProfilePatch,
	applySelectedProfileDiff,
	computeProfileDiff,
} from "../../vault/utils/profileDiff";
import { parseLinkedInImportFile } from "../utils/linkedinImport";
import { EducationList } from "./EducationList";
import { EeoSection } from "./EeoSection";
import { ExperienceList, normalizeBullets } from "./ExperienceList";

export interface ProfileFormHandle {
	save: () => Promise<boolean>;
	focusSection: (sectionId: ProfileStrengthSectionId) => void;
}

export interface ProfileFormProps {
	profile: CandidateProfile;
	onSaved: (next: CandidateProfile) => void;
	onDirtyChange?: (isDirty: boolean) => void;
	onImportResume?: () => void;
	ref?: Ref<ProfileFormHandle>;
}

interface ToastState {
	message: string;
	variant: ToastVariant;
}

const PROFILE_SECTION_ANCHORS: Partial<Record<ProfileStrengthSectionId, string>> = {
	contact: "profile-section-contact",
	workAuthorization: "profile-section-work-authorization",
	linksDefaults: "profile-section-links-defaults",
	experienceEducation: "profile-section-experience-education",
};

const REMOTE_OPTIONS = [
	{ value: "remote", label: "Remote" },
	{ value: "hybrid", label: "Hybrid" },
	{ value: "onsite", label: "On-site" },
	{ value: "any", label: "Any" },
];

function mergeUniqueTokens(existing: readonly string[], rawInput: string): string[] {
	const result: string[] = [];
	const seen = new Set<string>();
	for (const item of existing) {
		const trimmed = item.trim();
		if (!trimmed) continue;
		const key = trimmed.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		result.push(trimmed);
	}
	for (const token of rawInput.split(",")) {
		const trimmed = token.trim();
		if (!trimmed) continue;
		const key = trimmed.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		result.push(trimmed);
	}
	return result;
}

function formatSaveError(error: unknown): string {
	if (error instanceof ZodError) {
		return "Some profile fields are invalid. Please review your entries and try saving again.";
	}
	if (error instanceof Error && /quota/i.test(error.message)) {
		return "Browser storage is full. Free up space and try saving your profile again.";
	}
	return "Couldn't save your profile. Your edits are still here — please try again.";
}

export function ProfileForm({
	profile,
	onSaved,
	onDirtyChange,
	onImportResume,
	ref,
}: ProfileFormProps) {
	const [draft, setDraft] = useState<CandidateProfile>(profile);
	const [saving, setSaving] = useState(false);
	const [importingLinkedIn, setImportingLinkedIn] = useState(false);
	const [linkedInModalOpen, setLinkedInModalOpen] = useState(false);
	const [pendingLinkedInDiff, setPendingLinkedInDiff] = useState<{
		sourceLabel: string;
		profilePatch: ProfilePatch;
		diff: ProfileDiffResult;
	} | null>(null);
	const [toast, setToast] = useState<ToastState | null>(null);
	const [hasExternalUpdate, setHasExternalUpdate] = useState(false);
	const [countryInput, setCountryInput] = useState("");
	const [skillInput, setSkillInput] = useState("");

	const containerRef = useRef<HTMLDivElement>(null);
	const linkedInInputRef = useRef<HTMLInputElement>(null);
	const isMountedRef = useRef(true);
	const draftRef = useRef<CandidateProfile>(draft);
	draftRef.current = draft;
	const countryInputRef = useRef(countryInput);
	countryInputRef.current = countryInput;
	const skillInputRef = useRef(skillInput);
	skillInputRef.current = skillInput;
	const lastSyncedProfileRef = useRef<CandidateProfile>(profile);

	useEffect(() => {
		isMountedRef.current = true;
		return () => {
			isMountedRef.current = false;
		};
	}, []);

	useEffect(() => {
		const nextSerialized = JSON.stringify(profile);
		const lastSyncedSerialized = JSON.stringify(lastSyncedProfileRef.current);
		const draftSerialized = JSON.stringify(draftRef.current);

		if (nextSerialized === lastSyncedSerialized) {
			return;
		}

		const wasDirty = draftSerialized !== lastSyncedSerialized;
		if (!wasDirty || nextSerialized === draftSerialized) {
			setDraft(profile);
			lastSyncedProfileRef.current = profile;
			setHasExternalUpdate(false);
			return;
		}

		setHasExternalUpdate(true);
	}, [profile]);

	const isDirty = useMemo(
		() =>
			JSON.stringify(draft) !== JSON.stringify(profile) ||
			countryInput.trim().length > 0 ||
			skillInput.trim().length > 0,
		[draft, profile, countryInput, skillInput],
	);

	useEffect(() => {
		onDirtyChange?.(isDirty);
	}, [isDirty, onDirtyChange]);

	useEffect(() => {
		return () => {
			onDirtyChange?.(false);
		};
	}, [onDirtyChange]);

	useEffect(() => {
		if (!isDirty) return;
		const handleBeforeUnload = (event: BeforeUnloadEvent) => {
			event.preventDefault();
		};
		window.addEventListener("beforeunload", handleBeforeUnload);
		return () => window.removeEventListener("beforeunload", handleBeforeUnload);
	}, [isDirty]);

	const updatePersonal = (patch: Partial<PersonalInfo>) => {
		setDraft((prev) => {
			const nextPersonal = { ...prev.personal, ...patch };
			if (patch.firstName !== undefined || patch.lastName !== undefined) {
				nextPersonal.fullName = `${nextPersonal.firstName} ${nextPersonal.lastName}`.trim();
			}
			return { ...prev, personal: nextPersonal };
		});
	};

	const updateWorkAuth = (patch: Partial<WorkAuthorization>) => {
		setDraft((prev) => ({
			...prev,
			workAuthorization: { ...prev.workAuthorization, ...patch },
		}));
	};

	const updateAppDefaults = (patch: Partial<ApplicationDefaults>) => {
		setDraft((prev) => ({
			...prev,
			applicationDefaults: { ...prev.applicationDefaults, ...patch },
		}));
	};

	const handleReloadExternalProfile = () => {
		setDraft(profile);
		setCountryInput("");
		setSkillInput("");
		lastSyncedProfileRef.current = profile;
		setHasExternalUpdate(false);
	};

	const commitCountryInput = () => {
		const raw = countryInputRef.current;
		if (!raw.trim()) return;
		setDraft((prev) => ({
			...prev,
			workAuthorization: {
				...prev.workAuthorization,
				authorizedCountries: mergeUniqueTokens(prev.workAuthorization.authorizedCountries, raw),
			},
		}));
		setCountryInput("");
	};

	const removeAuthorizedCountry = (countryToRemove: string) => {
		setDraft((prev) => ({
			...prev,
			workAuthorization: {
				...prev.workAuthorization,
				authorizedCountries: prev.workAuthorization.authorizedCountries.filter(
					(country) => country !== countryToRemove,
				),
			},
		}));
	};

	const commitSkillInput = () => {
		const raw = skillInputRef.current;
		if (!raw.trim()) return;
		setDraft((prev) => ({
			...prev,
			skills: mergeUniqueTokens(prev.skills, raw),
		}));
		setSkillInput("");
	};

	const removeSkill = (skillToRemove: string) => {
		setDraft((prev) => ({
			...prev,
			skills: prev.skills.filter((skill) => skill !== skillToRemove),
		}));
	};

	const handleKeepEditing = () => {
		lastSyncedProfileRef.current = profile;
		setHasExternalUpdate(false);
	};

	const handleImportResume = () => {
		if (onImportResume) {
			onImportResume();
			return;
		}
		if (typeof window !== "undefined") {
			window.location.hash = "#vault";
		}
	};

	const handleLinkedInFileSelected = async (file: File) => {
		setImportingLinkedIn(true);
		setToast(null);
		try {
			const imported = await parseLinkedInImportFile(file);
			if (!isMountedRef.current) return;
			const diff = computeProfileDiff(draftRef.current, imported.profilePatch);
			if (!diff.hasChanges) {
				setToast({
					message: "No new profile fields were found in this LinkedIn export.",
					variant: "info",
				});
				return;
			}
			setPendingLinkedInDiff({
				sourceLabel: imported.sourceLabel,
				profilePatch: imported.profilePatch,
				diff,
			});
		} catch (error) {
			if (!isMountedRef.current) return;
			setToast({
				message: error instanceof Error ? error.message : "Failed to import LinkedIn export file.",
				variant: "danger",
			});
		} finally {
			if (isMountedRef.current) {
				setImportingLinkedIn(false);
			}
		}
	};

	const handleApplyLinkedInDiff = async (selection: ProfileDiffSelection) => {
		if (!pendingLinkedInDiff) return;
		const merged = applySelectedProfileDiff(
			draftRef.current,
			pendingLinkedInDiff.profilePatch,
			selection,
		);
		const normalizedProfile: CandidateProfile = {
			...merged,
			experience: merged.experience.map((entry) => ({
				...entry,
				bullets: normalizeBullets(entry.bullets),
			})),
		};
		setSaving(true);
		try {
			await localStore.setProfile(normalizedProfile);
			setDraft(normalizedProfile);
			lastSyncedProfileRef.current = normalizedProfile;
			setHasExternalUpdate(false);
			onSaved(normalizedProfile);
			setPendingLinkedInDiff(null);
			setToast({
				message: "Imported selected LinkedIn updates into your profile.",
				variant: "success",
			});
		} catch (error) {
			setToast({ message: formatSaveError(error), variant: "danger" });
		} finally {
			setSaving(false);
		}
	};

	const handleSave = useCallback(async (): Promise<boolean> => {
		const currentDraft = draftRef.current;
		const nextAuthorizedCountries = mergeUniqueTokens(
			currentDraft.workAuthorization.authorizedCountries,
			countryInputRef.current,
		);
		const nextSkills = mergeUniqueTokens(currentDraft.skills, skillInputRef.current);
		const normalizedProfile: CandidateProfile = {
			...currentDraft,
			workAuthorization: {
				...currentDraft.workAuthorization,
				authorizedCountries: nextAuthorizedCountries,
			},
			skills: nextSkills,
			experience: currentDraft.experience.map((entry) => ({
				...entry,
				bullets: normalizeBullets(entry.bullets),
			})),
		};
		setSaving(true);
		try {
			await localStore.setProfile(normalizedProfile);
			setDraft(normalizedProfile);
			setCountryInput("");
			setSkillInput("");
			lastSyncedProfileRef.current = normalizedProfile;
			setHasExternalUpdate(false);
			onSaved(normalizedProfile);
			setToast({ message: "Profile saved locally.", variant: "success" });
			return true;
		} catch (error) {
			setToast({ message: formatSaveError(error), variant: "danger" });
			return false;
		} finally {
			setSaving(false);
		}
	}, [onSaved]);

	const focusSection = useCallback((sectionId: ProfileStrengthSectionId) => {
		const anchorId = PROFILE_SECTION_ANCHORS[sectionId];
		if (!anchorId || !containerRef.current) return;
		const target = containerRef.current.querySelector<HTMLElement>(`#${anchorId}`);
		if (!target) return;

		const prefersReducedMotion =
			typeof window !== "undefined" &&
			typeof window.matchMedia === "function" &&
			window.matchMedia("(prefers-reduced-motion: reduce)").matches;

		if (typeof target.scrollIntoView === "function") {
			target.scrollIntoView({
				behavior: prefersReducedMotion ? "auto" : "smooth",
				block: "start",
			});
		}

		const focusable = target.querySelector<HTMLElement>(
			'input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])',
		);
		focusable?.focus();
	}, []);

	useImperativeHandle(
		ref,
		() => ({
			save: handleSave,
			focusSection,
		}),
		[handleSave, focusSection],
	);

	if (pendingLinkedInDiff) {
		return (
			<ProfileDiffView
				variantName={pendingLinkedInDiff.sourceLabel}
				diff={pendingLinkedInDiff.diff}
				backLabel="Back to Candidate Profile"
				incomingLabel="LinkedIn Import"
				keepCurrentLabel="Cancel Import"
				subtitle={`Review fields extracted from ${pendingLinkedInDiff.sourceLabel} and choose which updates to apply to your Master Profile.`}
				onApply={(selection) => {
					void handleApplyLinkedInDiff(selection);
				}}
				onKeepCurrent={() => setPendingLinkedInDiff(null)}
			/>
		);
	}

	return (
		<div ref={containerRef} className="space-y-5">
			<input
				ref={linkedInInputRef}
				type="file"
				accept=".pdf,.zip,application/pdf,application/zip,application/x-zip-compressed"
				className="hidden"
				onChange={(e) => {
					const file = e.target.files?.[0];
					if (file) {
						setLinkedInModalOpen(false);
						void handleLinkedInFileSelected(file);
					}
					e.target.value = "";
				}}
			/>
			<Modal
				open={linkedInModalOpen}
				title="Import from LinkedIn"
				onClose={() => setLinkedInModalOpen(false)}
				footer={
					<>
						<Button variant="secondary" size="sm" onClick={() => setLinkedInModalOpen(false)}>
							Cancel
						</Button>
						<Button
							variant="primary"
							size="sm"
							leftIcon={<FileUp className="h-3.5 w-3.5" />}
							onClick={() => linkedInInputRef.current?.click()}
						>
							Choose LinkedIn File
						</Button>
					</>
				}
			>
				<div className="space-y-4">
					<p className="text-xs text-ink-secondary">
						Export your profile from LinkedIn using either option below, then choose the downloaded
						file to preview and merge updates into your profile.
					</p>
					<div className="space-y-1.5">
						<h3 className="text-xs font-semibold text-ink">Option 1: Profile PDF (Fastest)</h3>
						<ol className="list-decimal space-y-1 pl-4 text-xs text-ink-secondary">
							<li>Open your LinkedIn profile page.</li>
							<li>
								Click <strong className="text-ink">Resources</strong> (or{" "}
								<strong className="text-ink">More</strong>) under your headline.
							</li>
							<li>
								Select <strong className="text-ink">Save to PDF</strong> to download your profile.
							</li>
						</ol>
					</div>
					<div className="space-y-1.5">
						<h3 className="text-xs font-semibold text-ink">
							Option 2: LinkedIn Data Archive (.zip)
						</h3>
						<ol className="list-decimal space-y-1 pl-4 text-xs text-ink-secondary">
							<li>
								Open LinkedIn <strong className="text-ink">Settings &amp; Privacy</strong>.
							</li>
							<li>
								Go to <strong className="text-ink">Data privacy</strong> &rarr;{" "}
								<strong className="text-ink">Get a copy of your data</strong>.
							</li>
							<li>Request and download your archive, then select the downloaded .zip file.</li>
						</ol>
					</div>
				</div>
			</Modal>
			<PageHeader
				title="Candidate Profile"
				subtitle="Master autofill data stored locally in your browser."
				actions={
					<div className="flex flex-wrap items-center gap-2">
						<Button
							variant="secondary"
							size="sm"
							disabled={importingLinkedIn || saving}
							leftIcon={
								importingLinkedIn ? (
									<LoaderCircle className="h-3.5 w-3.5 animate-spin" />
								) : (
									<FileUp className="h-3.5 w-3.5" />
								)
							}
							onClick={() => setLinkedInModalOpen(true)}
						>
							{importingLinkedIn ? "Importing..." : "Import from LinkedIn"}
						</Button>
						<Button
							variant="primary"
							size="sm"
							disabled={saving}
							leftIcon={<Save className="h-3.5 w-3.5" />}
							onClick={() => {
								void handleSave();
							}}
						>
							{saving ? "Saving..." : "Save Profile"}
						</Button>
					</div>
				}
			/>

			{toast ? (
				<Toast
					message={toast.message}
					variant={toast.variant}
					durationMs={toast.variant === "danger" ? 0 : 3500}
					onDismiss={() => setToast(null)}
				/>
			) : null}

			{hasExternalUpdate ? (
				<output
					aria-live="polite"
					className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] border border-[var(--color-warning-border)] bg-[var(--color-warning-soft)] px-3.5 py-2.5 text-xs text-[var(--color-warning)]"
				>
					<div className="flex items-center gap-2 min-w-0">
						<TriangleAlert className="h-4 w-4 shrink-0" />
						<span className="font-medium">
							Profile data was updated in the background. Your unsaved edits are still intact.
						</span>
					</div>
					<div className="flex items-center gap-2 shrink-0">
						<Button
							variant="secondary"
							size="sm"
							leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
							onClick={handleReloadExternalProfile}
						>
							Reload latest
						</Button>
						<Button variant="ghost" size="sm" onClick={handleKeepEditing}>
							Keep editing
						</Button>
					</div>
				</output>
			) : null}

			{profile.variants.length === 0 ? (
				<section
					aria-label="Import from Resume"
					className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] border border-brand/30 bg-brand-soft/40 px-4 py-3"
				>
					<div className="flex items-start gap-2.5 min-w-0">
						<FileUp className="mt-0.5 h-4 w-4 shrink-0 text-brand" />
						<div className="min-w-0">
							<p className="text-sm font-semibold text-ink">
								Skip manual typing — import your resume
							</p>
							<p className="mt-0.5 text-xs text-ink-secondary">
								Drop a PDF, DOCX, or Markdown resume in the Resume Vault to auto-fill these fields
								in one step.
							</p>
						</div>
					</div>
					<Button
						variant="primary"
						size="sm"
						leftIcon={<FileUp className="h-3.5 w-3.5" />}
						onClick={handleImportResume}
					>
						Import from Resume
					</Button>
				</section>
			) : null}

			<Card
				id="profile-section-contact"
				className="scroll-mt-4"
				header={<h2 className="text-sm font-semibold text-ink">Personal Information</h2>}
			>
				<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
					<Input
						label="First Name"
						value={draft.personal.firstName}
						onChange={(e) => updatePersonal({ firstName: e.target.value })}
					/>
					<Input
						label="Last Name"
						value={draft.personal.lastName}
						onChange={(e) => updatePersonal({ lastName: e.target.value })}
					/>
					<Input
						label="Preferred Name"
						value={draft.personal.preferredName ?? ""}
						onChange={(e) => updatePersonal({ preferredName: e.target.value })}
						placeholder="Optional (defaults to First Name)"
					/>
					<Input
						label="Pronouns"
						value={draft.personal.pronouns}
						onChange={(e) => updatePersonal({ pronouns: e.target.value })}
						placeholder="e.g. she/her, he/him, they/them"
					/>
					<Input
						label="Email"
						type="email"
						value={draft.personal.email}
						onChange={(e) => updatePersonal({ email: e.target.value })}
					/>
					<Input
						label="Phone Country Code"
						value={draft.personal.phoneCountryCode}
						onChange={(e) => updatePersonal({ phoneCountryCode: e.target.value })}
						placeholder="+1"
					/>
					<Input
						label="Phone"
						type="tel"
						value={draft.personal.phone}
						onChange={(e) => updatePersonal({ phone: e.target.value })}
					/>
					<Input
						label="Street Address"
						value={draft.personal.streetAddress}
						onChange={(e) => updatePersonal({ streetAddress: e.target.value })}
						placeholder="123 Main St, Apt 4B"
					/>
					<Input
						label="City"
						value={draft.personal.city}
						onChange={(e) => updatePersonal({ city: e.target.value })}
					/>
					<Input
						label="State / Region"
						value={draft.personal.state}
						onChange={(e) => updatePersonal({ state: e.target.value })}
					/>
					<Input
						label="Country"
						value={draft.personal.country}
						onChange={(e) => updatePersonal({ country: e.target.value })}
						placeholder="United States"
					/>
					<Input
						label="Postal Code"
						value={draft.personal.postalCode}
						onChange={(e) => updatePersonal({ postalCode: e.target.value })}
					/>
					<Input
						label="LinkedIn URL"
						value={draft.personal.linkedinUrl}
						onChange={(e) => updatePersonal({ linkedinUrl: e.target.value })}
						placeholder="https://linkedin.com/in/..."
					/>
					<Input
						label="GitHub URL"
						value={draft.personal.githubUrl}
						onChange={(e) => updatePersonal({ githubUrl: e.target.value })}
						placeholder="https://github.com/..."
					/>
					<Input
						label="Portfolio URL"
						value={draft.personal.portfolioUrl}
						onChange={(e) => updatePersonal({ portfolioUrl: e.target.value })}
					/>
					<Input
						label="Website URL"
						value={draft.personal.websiteUrl}
						onChange={(e) => updatePersonal({ websiteUrl: e.target.value })}
					/>
				</div>
			</Card>

			<Card
				id="profile-section-work-authorization"
				className="scroll-mt-4"
				header={
					<div className="flex flex-wrap items-center justify-between gap-2">
						<h2 className="text-sm font-semibold text-ink">Work Authorization & Preferences</h2>
						{isNonUsCountry(draft.personal.country) ? (
							<span className="text-xs font-medium text-ink-muted">
								US fields optional for {draft.personal.country.trim()}
							</span>
						) : null}
					</div>
				}
			>
				<div className="space-y-4">
					{isNonUsCountry(draft.personal.country) ? (
						<div className="flex items-start gap-2.5 rounded-[var(--radius-md)] border border-brand/30 bg-brand-soft/40 px-3.5 py-2.5 text-xs text-ink">
							<Info className="mt-0.5 h-4 w-4 shrink-0 text-brand" />
							<p>
								Not applying in the US? Leave these as Not set to skip US work-authorization
								questions during autofill.
							</p>
						</div>
					) : null}
					<div className="grid grid-cols-1 gap-3">
						<NullableBooleanField
							label="Authorized to work in the US"
							description={
								isNonUsCountry(draft.personal.country)
									? "Leave as Not set to skip US work-authorization questions during autofill."
									: "Required for US profiles before autofilling job applications."
							}
							required={!isNonUsCountry(draft.personal.country)}
							value={draft.workAuthorization.authorizedInUS}
							onChange={(next) => updateWorkAuth({ authorizedInUS: next })}
						/>
						<NullableBooleanField
							label={
								isNonUsCountry(draft.personal.country)
									? "Requires US visa sponsorship"
									: "Requires visa sponsorship"
							}
							description={
								isNonUsCountry(draft.personal.country)
									? "Leave as Not set to skip US sponsorship questions during autofill."
									: "Required for US profiles before autofilling job applications."
							}
							required={!isNonUsCountry(draft.personal.country)}
							value={draft.workAuthorization.requiresSponsorship}
							onChange={(next) => updateWorkAuth({ requiresSponsorship: next })}
						/>
						<NullableBooleanField
							label="Willing to relocate"
							value={draft.workAuthorization.willingToRelocate}
							onChange={(next) => updateWorkAuth({ willingToRelocate: next })}
						/>
					</div>
					<div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
						<Input
							label="Visa Status"
							value={draft.workAuthorization.visaStatus}
							onChange={(e) => updateWorkAuth({ visaStatus: e.target.value })}
							placeholder="e.g. US Citizen, H-1B, F-1 OPT"
						/>
						<Select
							label="Work Mode Preference"
							value={draft.workAuthorization.remotePreference}
							options={REMOTE_OPTIONS}
							onChange={(e) =>
								updateWorkAuth({
									remotePreference: e.target.value as WorkAuthorization["remotePreference"],
								})
							}
						/>
						<Input
							label="Notice Period"
							value={draft.workAuthorization.noticePeriod}
							onChange={(e) => updateWorkAuth({ noticePeriod: e.target.value })}
							placeholder="2 weeks"
						/>
					</div>
					<div className="space-y-2">
						<div className="flex items-end gap-2">
							<div className="min-w-0 flex-1">
								<Input
									label="Authorized Work Countries"
									value={countryInput}
									onChange={(e) => setCountryInput(e.target.value)}
									onBlur={commitCountryInput}
									onKeyDown={(e) => {
										if (e.key === "Enter") {
											e.preventDefault();
											commitCountryInput();
										}
									}}
									placeholder="e.g. United States, Canada, United Kingdom"
								/>
							</div>
							<Button
								type="button"
								variant="secondary"
								size="sm"
								leftIcon={<Plus className="h-3.5 w-3.5" />}
								onClick={commitCountryInput}
							>
								Add Country
							</Button>
						</div>
						{draft.workAuthorization.authorizedCountries.length > 0 ? (
							<div className="flex flex-wrap gap-1.5">
								{draft.workAuthorization.authorizedCountries.map((country) => (
									<span
										key={country}
										className="inline-flex items-center gap-1 rounded-[var(--radius-full)] border border-border bg-subtle pl-2.5 pr-1 py-0.5 text-xs text-ink"
									>
										<span>{country}</span>
										<ChipRemoveButton
											aria-label={`Remove authorized country ${country}`}
											onClick={() => removeAuthorizedCountry(country)}
										/>
									</span>
								))}
							</div>
						) : null}
					</div>
				</div>
			</Card>

			<Card
				id="profile-section-links-defaults"
				className="scroll-mt-4"
				header={<h2 className="text-sm font-semibold text-ink">Application Defaults</h2>}
			>
				<div className="space-y-4">
					<div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
						<Input
							label="Referral Source"
							value={draft.applicationDefaults.referralSource}
							onChange={(e) => updateAppDefaults({ referralSource: e.target.value })}
							placeholder="LinkedIn"
						/>
						<Input
							label="Compensation Expectations"
							value={
								draft.applicationDefaults.salaryExpectation ||
								draft.workAuthorization.salaryExpectation
							}
							onChange={(e) => {
								const nextVal = e.target.value;
								updateAppDefaults({ salaryExpectation: nextVal });
								updateWorkAuth({ salaryExpectation: nextVal });
							}}
							placeholder="$120,000"
						/>
						<Input
							label="Referred By Default"
							value={draft.applicationDefaults.referredBy}
							onChange={(e) => updateAppDefaults({ referredBy: e.target.value })}
							placeholder="N/A"
						/>
					</div>
					<div className="grid grid-cols-1 gap-3">
						<NullableBooleanField
							label="Under a non-compete agreement"
							value={draft.applicationDefaults.underNonCompete}
							onChange={(next) => updateAppDefaults({ underNonCompete: next })}
						/>
						<NullableBooleanField
							label="Previously employed by company"
							value={draft.applicationDefaults.previouslyEmployed}
							onChange={(next) => updateAppDefaults({ previouslyEmployed: next })}
						/>
					</div>
				</div>
			</Card>

			<div id="profile-section-experience-education" className="scroll-mt-4 space-y-5">
				<ExperienceList
					items={draft.experience}
					onChange={(experience) => setDraft((prev) => ({ ...prev, experience }))}
				/>

				<EducationList
					items={draft.education}
					onChange={(education) => setDraft((prev) => ({ ...prev, education }))}
				/>
			</div>

			<Card header={<h2 className="text-sm font-semibold text-ink">Skills</h2>}>
				<div className="space-y-2.5">
					<div className="flex items-end gap-2">
						<div className="min-w-0 flex-1">
							<Input
								label="Profile Skills"
								value={skillInput}
								onChange={(e) => setSkillInput(e.target.value)}
								onBlur={commitSkillInput}
								onKeyDown={(e) => {
									if (e.key === "Enter") {
										e.preventDefault();
										commitSkillInput();
									}
								}}
								placeholder="Add comma-separated skills (e.g. TypeScript, Python, SQL)"
							/>
						</div>
						<Button
							type="button"
							variant="secondary"
							size="sm"
							leftIcon={<Plus className="h-3.5 w-3.5" />}
							onClick={commitSkillInput}
						>
							Add Skill
						</Button>
					</div>
					{draft.skills.length > 0 ? (
						<div className="flex flex-wrap gap-1.5">
							{draft.skills.map((skill) => (
								<span
									key={skill}
									className="inline-flex items-center gap-1 rounded-[var(--radius-full)] border border-border bg-subtle pl-2.5 pr-1 py-0.5 text-xs text-ink"
								>
									<span>{skill}</span>
									<ChipRemoveButton
										aria-label={`Remove skill ${skill}`}
										onClick={() => removeSkill(skill)}
									/>
								</span>
							))}
						</div>
					) : (
						<p className="text-xs text-ink-muted">
							Reusable profile skills appear in quick-copy even without an active resume variant.
						</p>
					)}
				</div>
			</Card>

			<EeoSection eeo={draft.eeo} onChange={(eeo) => setDraft((prev) => ({ ...prev, eeo }))} />

			{isDirty ? (
				<output
					aria-live="polite"
					className="sticky bottom-4 z-20 flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-lg)] border border-brand/40 bg-surface px-4 py-3 shadow-[var(--shadow-overlay)]"
				>
					<span className="text-sm font-medium text-ink">You have unsaved profile changes.</span>
					<div className="flex items-center gap-2">
						<Button
							variant="secondary"
							size="sm"
							leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
							onClick={handleReloadExternalProfile}
						>
							Reset
						</Button>
						<Button
							variant="primary"
							size="sm"
							disabled={saving}
							leftIcon={<Save className="h-3.5 w-3.5" />}
							onClick={() => {
								void handleSave();
							}}
						>
							{saving ? "Saving..." : "Save Profile"}
						</Button>
					</div>
				</output>
			) : null}
		</div>
	);
}

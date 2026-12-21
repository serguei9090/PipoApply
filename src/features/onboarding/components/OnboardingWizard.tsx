import {
	ArrowLeft,
	ArrowRight,
	CircleCheck,
	FileText,
	Info,
	ShieldCheck,
	Sparkles,
	UserCheck,
} from "lucide-react";
import { useRef, useState } from "react";
import { PageHeader } from "../../../components/common";
import {
	Badge,
	Button,
	Card,
	Input,
	Modal,
	NullableBooleanField,
	useToast,
} from "../../../components/ui";
import {
	type ProfileStrengthTargetSection,
	calculateProfileStrength,
	isNonUsCountry,
} from "../../../core/profile/profileStrength";
import type { CandidateProfile, ExtensionSettings } from "../../../core/schema";
import { localStore } from "../../../core/storage";
import { SUPPORTED_RESUME_FORMATS_TEXT } from "../../../core/ui";
import { ProfileDiffView } from "../../vault/components/ProfileDiffModal";
import { ResumeUploadDropzone } from "../../vault/components/ResumeUploadDropzone";
import {
	type ProfileDiffResult,
	type ProfileDiffSelection,
	type ProfilePatch,
	applySelectedProfileDiff,
	computeProfileDiff,
} from "../../vault/utils/profileDiff";
import { importResumeFile, mergeResumeIntoProfile } from "../../vault/utils/resumeImport";
import { ProfileStrengthCard } from "./ProfileStrengthCard";

export interface OnboardingWizardProps {
	profile: CandidateProfile;
	settings?: ExtensionSettings;
	onProfileChange: (next: CandidateProfile) => void;
	onComplete: (next: CandidateProfile, targetSection?: ProfileStrengthTargetSection) => void;
}

type WizardStep = 1 | 2 | 3;

const STEPS: Array<{ step: WizardStep; title: string; subtitle: string }> = [
	{ step: 1, title: "1. Import Resume", subtitle: `Offline ${SUPPORTED_RESUME_FORMATS_TEXT}` },
	{ step: 2, title: "2. Confirm Details", subtitle: "Contact & work authorization" },
	{ step: 3, title: "3. Ready to Apply", subtitle: "Profile Strength summary" },
];

export function OnboardingWizard({
	profile,
	settings,
	onProfileChange,
	onComplete,
}: OnboardingWizardProps) {
	const [step, setStep] = useState<WizardStep>(1);
	const [draft, setDraft] = useState<CandidateProfile>(profile);
	const [uploading, setUploading] = useState(false);
	const [saving, setSaving] = useState(false);
	const [enhanceWithAi, setEnhanceWithAi] = useState(false);
	const [importedSummary, setImportedSummary] = useState<{
		fileName: string;
		experienceCount: number;
		educationCount: number;
		skillsCount: number;
	} | null>(null);
	const [pendingDiff, setPendingDiff] = useState<{
		variantName: string;
		fileName: string;
		skillsCount: number;
		profilePatch: ProfilePatch;
		diff: ProfileDiffResult;
		step: "prompt" | "review";
	} | null>(null);
	const [validationError, setValidationError] = useState<string | null>(null);
	const [fieldErrors, setFieldErrors] = useState<
		Partial<Record<"firstName" | "lastName" | "email" | "country", string>>
	>({});
	const { showToast, dismissToast } = useToast();
	const lastToastIdRef = useRef<string>("");

	const aiConfigured = Boolean(settings && settings.aiProvider !== "none");
	const strength = calculateProfileStrength(draft);
	const trimmedCountry = draft.personal.country.trim();
	const isNonUs = isNonUsCountry(trimmedCountry);
	const requiresUsWorkAuth = !isNonUs;

	const updatePersonal = (patch: Partial<CandidateProfile["personal"]>) => {
		setValidationError(null);
		setFieldErrors((prev) => {
			if (Object.keys(prev).length === 0) return prev;
			return {
				...prev,
				...(patch.firstName !== undefined ? { firstName: undefined } : {}),
				...(patch.lastName !== undefined ? { lastName: undefined } : {}),
				...(patch.email !== undefined ? { email: undefined } : {}),
				...(patch.country !== undefined ? { country: undefined } : {}),
			};
		});
		setDraft((prev) => {
			const nextPersonal = { ...prev.personal, ...patch };
			if (patch.firstName !== undefined || patch.lastName !== undefined) {
				nextPersonal.fullName = `${nextPersonal.firstName} ${nextPersonal.lastName}`.trim();
			}
			return { ...prev, personal: nextPersonal };
		});
	};

	const updateWorkAuth = (patch: Partial<CandidateProfile["workAuthorization"]>) => {
		setValidationError(null);
		setDraft((prev) => ({
			...prev,
			workAuthorization: { ...prev.workAuthorization, ...patch },
		}));
	};

	const updateAppDefaults = (patch: Partial<CandidateProfile["applicationDefaults"]>) => {
		setDraft((prev) => ({
			...prev,
			applicationDefaults: { ...prev.applicationDefaults, ...patch },
		}));
	};

	const handleResumeUpload = async (file: File) => {
		setUploading(true);
		if (lastToastIdRef.current) {
			dismissToast(lastToastIdRef.current);
			lastToastIdRef.current = "";
		}
		try {
			const imported = await importResumeFile(file, {
				settings,
				enhanceWithAi,
			});
			const diff = computeProfileDiff(draft, imported.profilePatch);

			if (diff.isPopulatedProfile && diff.hasChanges) {
				const variantOnlyProfile: CandidateProfile = {
					...draft,
					variants: [imported.variant, ...draft.variants],
					activeVariantId: draft.activeVariantId ?? imported.variant.id,
				};
				await localStore.setProfile(variantOnlyProfile);
				setDraft(variantOnlyProfile);
				onProfileChange(variantOnlyProfile);
				setImportedSummary({
					fileName: imported.variant.fileName || file.name,
					experienceCount: variantOnlyProfile.experience.length,
					educationCount: variantOnlyProfile.education.length,
					skillsCount: imported.variant.skills.length,
				});
				if (imported.aiWarning) {
					lastToastIdRef.current = showToast({
						message: imported.aiWarning,
						variant: "warning",
					});
				}
				setPendingDiff({
					variantName: imported.variant.name,
					fileName: imported.variant.fileName || file.name,
					skillsCount: imported.variant.skills.length,
					profilePatch: imported.profilePatch,
					diff,
					step: "prompt",
				});
				return;
			}

			const merged = mergeResumeIntoProfile(draft, imported, { overwriteEmptyOnly: true });
			await localStore.setProfile(merged);
			setDraft(merged);
			onProfileChange(merged);
			setImportedSummary({
				fileName: imported.variant.fileName || file.name,
				experienceCount: merged.experience.length,
				educationCount: merged.education.length,
				skillsCount: imported.variant.skills.length,
			});
			if (imported.aiWarning) {
				lastToastIdRef.current = showToast({
					message: imported.aiWarning,
					variant: "warning",
				});
			} else if (diff.isPopulatedProfile) {
				lastToastIdRef.current = showToast({
					message: `Added "${imported.variant.name}" to Resume Vault (Master Profile already up to date).`,
					variant: "success",
				});
			} else {
				lastToastIdRef.current = showToast({
					message: `Imported "${imported.variant.name}" and pre-filled your profile.`,
					variant: "success",
				});
			}
		} catch (err) {
			lastToastIdRef.current = showToast({
				message: err instanceof Error ? err.message : "Failed to parse resume file.",
				variant: "danger",
			});
		} finally {
			setUploading(false);
		}
	};

	const handleApplyProfileDiff = async (selection: ProfileDiffSelection) => {
		if (!pendingDiff) return;
		try {
			const updated = applySelectedProfileDiff(draft, pendingDiff.profilePatch, selection);
			await localStore.setProfile(updated);
			setDraft(updated);
			onProfileChange(updated);
			setImportedSummary({
				fileName: pendingDiff.fileName,
				experienceCount: updated.experience.length,
				educationCount: updated.education.length,
				skillsCount: pendingDiff.skillsCount,
			});
			const name = pendingDiff.variantName;
			setPendingDiff(null);
			lastToastIdRef.current = showToast({
				message: `Added "${name}" and applied selected profile updates.`,
				variant: "success",
			});
		} catch (err) {
			lastToastIdRef.current = showToast({
				message: err instanceof Error ? err.message : "Could not apply profile updates.",
				variant: "danger",
			});
		}
	};

	const handleKeepCurrentProfile = () => {
		if (!pendingDiff) return;
		const name = pendingDiff.variantName;
		setPendingDiff(null);
		lastToastIdRef.current = showToast({
			message: `Added "${name}" to Resume Vault (Master Profile unchanged).`,
			variant: "success",
		});
	};

	const handleContinueFromStep2 = async () => {
		if (!strength.canFillPage) {
			const nextFieldErrors: Partial<
				Record<"firstName" | "lastName" | "email" | "country", string>
			> = {};
			if (!draft.personal.firstName.trim()) {
				nextFieldErrors.firstName = "First name is required.";
			}
			if (!draft.personal.lastName.trim()) {
				nextFieldErrors.lastName = "Last name is required.";
			}
			if (!draft.personal.email.trim()) {
				nextFieldErrors.email = "Email is required.";
			}
			if (!draft.personal.country.trim()) {
				nextFieldErrors.country = "Country is required.";
			}
			setFieldErrors(nextFieldErrors);
			setValidationError(strength.missingCoreReasons.join(" • "));
			return;
		}
		setSaving(true);
		setValidationError(null);
		setFieldErrors({});
		try {
			await localStore.setProfile(draft);
			onProfileChange(draft);
			setStep(3);
		} catch (err) {
			lastToastIdRef.current = showToast({
				message: err instanceof Error ? err.message : "Could not save profile details.",
				variant: "danger",
			});
		} finally {
			setSaving(false);
		}
	};

	const handleFinish = async (targetSection: ProfileStrengthTargetSection = "profile") => {
		setSaving(true);
		try {
			const completedProfile: CandidateProfile = {
				...draft,
				onboardingCompleted: true,
			};
			await localStore.setProfile(completedProfile);
			setDraft(completedProfile);
			onProfileChange(completedProfile);
			onComplete(completedProfile, targetSection);
		} catch (err) {
			lastToastIdRef.current = showToast({
				message: err instanceof Error ? err.message : "Could not complete onboarding.",
				variant: "danger",
			});
		} finally {
			setSaving(false);
		}
	};

	if (pendingDiff?.step === "review") {
		return (
			<ProfileDiffView
				variantName={pendingDiff.variantName}
				diff={pendingDiff.diff}
				backLabel="Back to Setup Wizard"
				onApply={(selection) => void handleApplyProfileDiff(selection)}
				onKeepCurrent={handleKeepCurrentProfile}
			/>
		);
	}

	return (
		<div className="space-y-6">
			<PageHeader
				title="Welcome to PipoApply"
				subtitle="Set up your local-first candidate profile in 3 quick steps before your first autofill."
				actions={
					<Badge variant={strength.canFillPage ? "success" : "primary"}>
						Profile Strength: {strength.score}%
					</Badge>
				}
			/>

			<nav aria-label="Onboarding steps" className="grid grid-cols-1 gap-2 sm:grid-cols-3">
				{STEPS.map((item) => {
					const isCurrent = step === item.step;
					const isDone = step > item.step;
					const isReachable = item.step <= step || (item.step === 2 && step === 1);
					return (
						<button
							key={item.step}
							type="button"
							aria-current={isCurrent ? "step" : undefined}
							disabled={!isReachable}
							onClick={() => {
								if (isReachable) {
									setStep(item.step);
								}
							}}
							className={`flex items-center gap-3 rounded-[var(--radius-md)] border px-3.5 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] disabled:cursor-not-allowed disabled:opacity-60 ${
								isReachable ? "cursor-pointer" : ""
							} ${
								isCurrent
									? "border-brand bg-brand-soft/40 text-ink"
									: isDone
										? "border-border bg-surface text-ink"
										: "border-border bg-subtle/30 text-ink-muted"
							}`}
						>
							<div
								className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-full)] text-xs font-semibold ${
									isDone
										? "bg-[var(--color-success)] text-[var(--color-success-text)]"
										: isCurrent
											? "bg-brand text-[var(--color-primary-text)]"
											: "bg-subtle text-ink-secondary"
								}`}
							>
								{isDone ? <CircleCheck className="h-4 w-4" /> : item.step}
							</div>
							<div className="min-w-0">
								<div className="truncate text-xs font-semibold">{item.title}</div>
								<div className="truncate text-[11px] text-ink-muted">{item.subtitle}</div>
							</div>
						</button>
					);
				})}
			</nav>

			{step === 1 ? (
				<Card
					header={
						<div className="flex items-center gap-2">
							<FileText className="h-4 w-4 text-brand" />
							<h2 className="text-sm font-semibold text-ink">
								Step 1: Import your resume (100% offline)
							</h2>
						</div>
					}
				>
					<div className="space-y-4">
						<p className="text-sm text-ink-secondary">
							Drop a {SUPPORTED_RESUME_FORMATS_TEXT} resume to automatically pre-fill your contact
							info, work experience, and education. Your resume stays stored locally in your
							browser.
						</p>

						<ResumeUploadDropzone
							loading={uploading}
							aiConfigured={aiConfigured}
							enhanceWithAi={enhanceWithAi}
							onEnhanceWithAiChange={setEnhanceWithAi}
							onFileSelected={(file) => void handleResumeUpload(file)}
						/>

						{importedSummary || draft.variants.length > 0 ? (
							<div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] border border-[var(--color-success)]/30 bg-[var(--color-success-soft,var(--color-brand-soft))] px-3.5 py-2.5 text-xs">
								<div className="flex items-center gap-2 text-ink">
									<CircleCheck className="h-4 w-4 shrink-0 text-[var(--color-success)]" />
									<span>
										<strong>
											{importedSummary?.fileName ??
												draft.variants[0]?.fileName ??
												draft.variants[0]?.name}
										</strong>{" "}
										saved to Resume Vault
										{importedSummary
											? ` (${importedSummary.experienceCount} experience, ${importedSummary.educationCount} education, ${importedSummary.skillsCount} skills)`
											: ""}
									</span>
								</div>
								<Badge variant="success">Active Resume</Badge>
							</div>
						) : null}

						<div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
							<Button variant="ghost" size="sm" onClick={() => setStep(2)}>
								Skip for now — enter manually
							</Button>
							<Button
								variant="primary"
								size="sm"
								rightIcon={<ArrowRight className="h-3.5 w-3.5" />}
								onClick={() => setStep(2)}
							>
								Continue to Review
							</Button>
						</div>
					</div>
				</Card>
			) : null}

			{step === 2 ? (
				<div className="space-y-4">
					<Card
						header={
							<div className="flex items-center gap-2">
								<UserCheck className="h-4 w-4 text-brand" />
								<h2 className="text-sm font-semibold text-ink">
									Step 2: Confirm contact info & work authorization
								</h2>
							</div>
						}
					>
						<div className="space-y-5">
							<p className="text-sm text-ink-secondary">
								PipoApply never guesses your country or legal work authorization. Confirm these core
								fields once so Fill Page works safely on every application.
							</p>

							{validationError ? (
								<div
									role="alert"
									className="rounded-[var(--radius-md)] border border-[var(--color-danger)]/40 bg-[var(--color-danger-soft)] px-3.5 py-2.5 text-xs font-medium text-[var(--color-danger)]"
								>
									{validationError}
								</div>
							) : null}

							<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
								<Input
									label="First Name *"
									required
									error={fieldErrors.firstName}
									value={draft.personal.firstName}
									onChange={(e) => updatePersonal({ firstName: e.target.value })}
									placeholder="Jane"
								/>
								<Input
									label="Last Name *"
									required
									error={fieldErrors.lastName}
									value={draft.personal.lastName}
									onChange={(e) => updatePersonal({ lastName: e.target.value })}
									placeholder="Doe"
								/>
								<Input
									label="Email *"
									type="email"
									required
									error={fieldErrors.email}
									value={draft.personal.email}
									onChange={(e) => updatePersonal({ email: e.target.value })}
									placeholder="jane.doe@example.com"
								/>
								<Input
									label="Phone"
									type="tel"
									value={draft.personal.phone}
									onChange={(e) => updatePersonal({ phone: e.target.value })}
									placeholder="(555) 123-4567"
								/>
								<Input
									label="City"
									value={draft.personal.city}
									onChange={(e) => updatePersonal({ city: e.target.value })}
									placeholder="San Francisco"
								/>
								<Input
									label="State / Region"
									value={draft.personal.state}
									onChange={(e) => updatePersonal({ state: e.target.value })}
									placeholder="CA"
								/>
								<Input
									label="Country *"
									required
									error={fieldErrors.country}
									value={draft.personal.country}
									onChange={(e) => updatePersonal({ country: e.target.value })}
									placeholder="United States"
								/>
								<Input
									label="LinkedIn URL (optional)"
									value={draft.personal.linkedinUrl}
									onChange={(e) => updatePersonal({ linkedinUrl: e.target.value })}
									placeholder="https://linkedin.com/in/..."
								/>
							</div>

							<div className="space-y-3 border-t border-border pt-4">
								<div className="flex flex-wrap items-center justify-between gap-2">
									<div className="flex items-center gap-2">
										<ShieldCheck className="h-4 w-4 text-brand" />
										<h3 className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
											{isNonUs
												? "US Work Authorization (Optional)"
												: "Work Authorization (Required)"}
										</h3>
									</div>
									{isNonUs ? (
										<span className="text-xs font-medium text-ink-muted">
											Optional for {trimmedCountry}
										</span>
									) : null}
								</div>
								{isNonUs ? (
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
										label="Authorized to work in the United States"
										description={
											isNonUs
												? "Only used on US job applications. Left blank when Not set."
												: "Used for legal work-authorization questions on job forms."
										}
										required={requiresUsWorkAuth}
										value={draft.workAuthorization.authorizedInUS}
										onChange={(next) => updateWorkAuth({ authorizedInUS: next })}
									/>
									<NullableBooleanField
										label={
											isNonUs
												? "Will you now or in the future require US visa sponsorship?"
												: "Will you now or in the future require visa sponsorship?"
										}
										description="Left blank on forms if not explicitly confirmed."
										required={requiresUsWorkAuth}
										value={draft.workAuthorization.requiresSponsorship}
										onChange={(next) => updateWorkAuth({ requiresSponsorship: next })}
									/>
									<NullableBooleanField
										label="Willing to relocate (optional)"
										value={draft.workAuthorization.willingToRelocate}
										onChange={(next) => updateWorkAuth({ willingToRelocate: next })}
									/>
								</div>
							</div>

							<div className="space-y-3 border-t border-border pt-4">
								<h3 className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
									Application Defaults (Optional — skippable)
								</h3>
								<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
									<Input
										label="Referral Source"
										value={draft.applicationDefaults.referralSource}
										onChange={(e) => updateAppDefaults({ referralSource: e.target.value })}
										placeholder="e.g. LinkedIn, Company Website"
									/>
									<Input
										label="Notice Period"
										value={draft.workAuthorization.noticePeriod}
										onChange={(e) => updateWorkAuth({ noticePeriod: e.target.value })}
										placeholder="e.g. 2 weeks, Immediate"
									/>
								</div>
							</div>

							<div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
								<Button
									variant="secondary"
									size="sm"
									leftIcon={<ArrowLeft className="h-3.5 w-3.5" />}
									onClick={() => setStep(1)}
								>
									Back
								</Button>
								<Button
									variant="primary"
									size="sm"
									disabled={saving}
									rightIcon={<ArrowRight className="h-3.5 w-3.5" />}
									onClick={() => void handleContinueFromStep2()}
								>
									{saving ? "Saving..." : "Save & Continue"}
								</Button>
							</div>
						</div>
					</Card>
				</div>
			) : null}

			{step === 3 ? (
				<div className="space-y-4">
					<ProfileStrengthCard
						profile={draft}
						strengthOverride={strength}
						onNavigate={(section) => {
							if (section === "onboarding") {
								setStep(2);
							} else {
								void handleFinish(section);
							}
						}}
					/>

					<Card>
						<div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
							<div className="space-y-1">
								<div className="flex items-center gap-2">
									<Sparkles className="h-4 w-4 text-brand" />
									<h2 className="text-sm font-semibold text-ink">
										You&apos;re ready to start applying
									</h2>
								</div>
								<p className="text-xs text-ink-secondary">
									Optional sections like EEO disclosures, extra links, or AI drafting providers can
									be configured anytime from the Dashboard.
								</p>
							</div>
							<div className="flex shrink-0 items-center gap-2">
								<Button
									variant="secondary"
									size="sm"
									leftIcon={<ArrowLeft className="h-3.5 w-3.5" />}
									onClick={() => setStep(2)}
								>
									Back
								</Button>
								<Button
									variant="primary"
									size="md"
									disabled={saving}
									onClick={() => void handleFinish("profile")}
								>
									{saving ? "Finishing..." : "Start Applying"}
								</Button>
							</div>
						</div>
					</Card>
				</div>
			) : null}

			<Modal
				open={pendingDiff?.step === "prompt"}
				title="Update Master Profile?"
				onClose={handleKeepCurrentProfile}
				footer={
					<div className="flex flex-wrap items-center justify-end gap-2">
						<Button variant="secondary" size="sm" onClick={handleKeepCurrentProfile}>
							No, Keep Current Profile
						</Button>
						<Button
							variant="primary"
							size="sm"
							onClick={() => setPendingDiff((prev) => (prev ? { ...prev, step: "review" } : null))}
						>
							Yes, Review Differences
						</Button>
					</div>
				}
			>
				<p className="text-sm text-ink-secondary">
					<span className="font-semibold text-ink">{pendingDiff?.variantName}</span> was added to
					your Resume Vault. Differences from your current Master Profile were detected — would you
					like to open the full-page diff view to review and select updates?
				</p>
			</Modal>
		</div>
	);
}

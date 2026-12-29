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
import { useCallback, useEffect, useRef, useState } from "react";
import { ZodError } from "zod";
import { PageHeader } from "../../../components/common";
import {
	Badge,
	Button,
	Card,
	Input,
	NullableBooleanField,
	Toast,
	type ToastVariant,
	useTransitionFocus,
} from "../../../components/ui";
import {
	type ProfileStrengthResult,
	type ProfileStrengthSectionId,
	type ProfileStrengthTargetSection,
	calculateProfileStrength,
	isNonUsCountry,
} from "../../../core/profile/profileStrength";
import {
	type CandidateProfile,
	type ExtensionSettings,
	validateProfileUrl,
} from "../../../core/schema";
import { localStore } from "../../../core/storage";
import { SUPPORTED_RESUME_FORMATS_TEXT } from "../../../core/ui";
import { ProfileDiffView } from "../../vault/components/ProfileDiffModal";
import { ProfileDiffPromptModal } from "../../vault/components/ProfileDiffPromptModal";
import { ResumeUploadDropzone } from "../../vault/components/ResumeUploadDropzone";
import { useResumeProfileDiffFlow } from "../../vault/hooks/useResumeProfileDiffFlow";
import { computeProfileDiff } from "../../vault/utils/profileDiff";
import { importResumeFile, mergeResumeIntoProfile } from "../../vault/utils/resumeImport";
import { ProfileStrengthCard } from "./ProfileStrengthCard";

export interface OnboardingWizardProps {
	profile: CandidateProfile;
	settings?: ExtensionSettings;
	onProfileChange: (next: CandidateProfile) => void;
	onComplete: (
		next: CandidateProfile,
		targetSection?: ProfileStrengthTargetSection,
		sectionId?: ProfileStrengthSectionId,
	) => void;
}

type WizardStep = 1 | 2 | 3;

type Step2FieldKey =
	| "firstName"
	| "lastName"
	| "email"
	| "country"
	| "linkedinUrl"
	| "authorizedInUS"
	| "requiresSponsorship";

type Step2FieldErrors = Partial<Record<Step2FieldKey, string>>;

const STEP2_FIELD_ORDER: Step2FieldKey[] = [
	"firstName",
	"lastName",
	"email",
	"country",
	"linkedinUrl",
	"authorizedInUS",
	"requiresSponsorship",
];

const EMAIL_FORMAT_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function getPreferredScrollBehavior(): ScrollBehavior {
	const prefersReducedMotion =
		typeof window !== "undefined" &&
		typeof window.matchMedia === "function" &&
		window.matchMedia("(prefers-reduced-motion: reduce)").matches;
	return prefersReducedMotion ? "auto" : "smooth";
}

function validateStep2(
	draft: CandidateProfile,
	strength: ProfileStrengthResult,
): {
	isValid: boolean;
	fieldErrors: Step2FieldErrors;
	validationError: string | null;
} {
	const nextFieldErrors: Step2FieldErrors = {};
	const trimmedCountry = draft.personal.country.trim();
	const trimmedEmail = draft.personal.email.trim();
	const requiresUsWorkAuth = !isNonUsCountry(trimmedCountry);

	if (!draft.personal.firstName.trim()) {
		nextFieldErrors.firstName = "First name is required.";
	}
	if (!draft.personal.lastName.trim()) {
		nextFieldErrors.lastName = "Last name is required.";
	}
	if (!trimmedEmail) {
		nextFieldErrors.email = "Email is required.";
	} else if (!EMAIL_FORMAT_REGEX.test(trimmedEmail)) {
		nextFieldErrors.email = "Enter a valid email address.";
	}
	if (!trimmedCountry) {
		nextFieldErrors.country = "Country is required.";
	}
	const linkedinUrlError = validateProfileUrl(draft.personal.linkedinUrl);
	if (linkedinUrlError) {
		nextFieldErrors.linkedinUrl = linkedinUrlError;
	}
	if (requiresUsWorkAuth) {
		if (draft.workAuthorization.authorizedInUS === null) {
			nextFieldErrors.authorizedInUS = "Please select Yes or No to confirm US work authorization.";
		}
		if (draft.workAuthorization.requiresSponsorship === null) {
			nextFieldErrors.requiresSponsorship = "Please select Yes or No to confirm visa sponsorship.";
		}
	}

	const hasFieldErrors = Object.keys(nextFieldErrors).length > 0;
	if (!hasFieldErrors && strength.canFillPage) {
		return { isValid: true, fieldErrors: {}, validationError: null };
	}

	const reasons = [...strength.missingCoreReasons];
	if (nextFieldErrors.email === "Enter a valid email address.") {
		reasons.push("Enter a valid email address.");
	}
	if (nextFieldErrors.linkedinUrl) {
		reasons.push(nextFieldErrors.linkedinUrl);
	}
	const validationError =
		reasons.length > 0
			? reasons.join(" • ")
			: "Please fix the highlighted fields below to continue.";

	return {
		isValid: false,
		fieldErrors: nextFieldErrors,
		validationError,
	};
}

function mapZodErrorToStep2FieldErrors(error: ZodError): Step2FieldErrors {
	const errors: Step2FieldErrors = {};
	for (const issue of error.issues) {
		const path = issue.path.map(String).join(".");
		if (path === "personal.linkedinUrl" && !errors.linkedinUrl) {
			errors.linkedinUrl =
				issue.code === "custom" && issue.message.trim().length > 0
					? issue.message
					: "Enter a valid URL starting with http:// or https://.";
		} else if (path === "personal.email" && !errors.email) {
			errors.email =
				issue.code === "custom" && issue.message.trim().length > 0
					? issue.message
					: "Enter a valid email address.";
		}
	}
	return errors;
}

function formatSaveError(error: unknown): string {
	if (error instanceof ZodError) {
		return "Some profile fields are invalid. Please review the highlighted entries and try saving again.";
	}
	if (error instanceof Error && /quota/i.test(error.message)) {
		return "Browser storage is full. Free up space and try saving your profile again.";
	}
	return "Couldn't save your profile. Your edits are still here — please try again.";
}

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
	const [validationError, setValidationError] = useState<string | null>(null);
	const [fieldErrors, setFieldErrors] = useState<Step2FieldErrors>({});
	const [toast, setToast] = useState<{
		message: string;
		variant: ToastVariant;
	} | null>(null);

	const validationBannerRef = useRef<HTMLDivElement>(null);
	const firstNameInputRef = useRef<HTMLInputElement>(null);
	const lastNameInputRef = useRef<HTMLInputElement>(null);
	const emailInputRef = useRef<HTMLInputElement>(null);
	const countryInputRef = useRef<HTMLInputElement>(null);
	const linkedinUrlInputRef = useRef<HTMLInputElement>(null);
	const authorizedInUSGroupRef = useRef<HTMLDivElement>(null);
	const requiresSponsorshipGroupRef = useRef<HTMLDivElement>(null);
	const [pendingStep2Focus, setPendingStep2Focus] = useState<Step2FieldErrors | "banner" | null>(
		null,
	);

	const {
		pendingDiff,
		saving: savingProfileDiff,
		applyError: profileDiffError,
		clearApplyError: clearProfileDiffError,
		openPrompt: openProfileDiffPrompt,
		startReview: startProfileDiffReview,
		handleApplyProfileDiff,
		handleKeepCurrentProfile,
	} = useResumeProfileDiffFlow<{ fileName: string; skillsCount: number }>({
		profile: draft,
		onProfileChange,
		onProfileApplied: (updated, pending) => {
			setDraft(updated);
			if (pending.meta) {
				setImportedSummary({
					fileName: pending.meta.fileName,
					experienceCount: updated.experience.length,
					educationCount: updated.education.length,
					skillsCount: pending.meta.skillsCount,
				});
			}
		},
		onToast: setToast,
		formatKeepCurrentToast: (pending) =>
			`Added "${pending.variantName}" to Resume Vault (Master Profile unchanged).`,
		applyErrorFallback: "Could not apply profile updates.",
	});

	const aiConfigured = Boolean(settings && settings.aiProvider !== "none");
	const strength = calculateProfileStrength(draft);
	const trimmedCountry = draft.personal.country.trim();
	const isNonUs = isNonUsCountry(trimmedCountry);
	const requiresUsWorkAuth = !isNonUs;
	const hasImportedResume = Boolean(importedSummary || draft.variants.length > 0);

	const step1HeadingRef = useRef<HTMLHeadingElement>(null);
	const step2HeadingRef = useRef<HTMLHeadingElement>(null);
	const step3HeadingRef = useRef<HTMLHeadingElement>(null);
	const diffHeadingRef = useRef<HTMLHeadingElement>(null);
	const stepRef = useRef<WizardStep>(step);
	stepRef.current = step;

	const { requestFocus: requestStepFocus } = useTransitionFocus({
		resolveTarget: () => {
			if (stepRef.current === 1) return step1HeadingRef.current;
			if (stepRef.current === 2) return step2HeadingRef.current;
			return step3HeadingRef.current;
		},
		transitionKey: `${step}:${pendingDiff?.step ?? "wizard"}`,
		preventScroll: true,
	});

	const { requestFocus: requestDiffFocus } = useTransitionFocus({
		targetRef: diffHeadingRef,
		transitionKey: pendingDiff?.step ?? "wizard",
		preventScroll: true,
	});

	const clearValidationErrors = () => {
		setValidationError(null);
		setFieldErrors({});
		setPendingStep2Focus(null);
	};

	const goToStep = (nextStep: WizardStep) => {
		clearValidationErrors();
		setStep(nextStep);
		requestStepFocus();
	};

	const focusFirstInvalidStep2Control = useCallback((errors: Step2FieldErrors): boolean => {
		const behavior = getPreferredScrollBehavior();
		const inputRefs: Partial<Record<Step2FieldKey, HTMLInputElement | null>> = {
			firstName: firstNameInputRef.current,
			lastName: lastNameInputRef.current,
			email: emailInputRef.current,
			country: countryInputRef.current,
			linkedinUrl: linkedinUrlInputRef.current,
		};
		const groupRefs: Partial<Record<Step2FieldKey, HTMLDivElement | null>> = {
			authorizedInUS: authorizedInUSGroupRef.current,
			requiresSponsorship: requiresSponsorshipGroupRef.current,
		};

		for (const key of STEP2_FIELD_ORDER) {
			if (!errors[key]) continue;
			const inputEl = inputRefs[key];
			if (inputEl) {
				if (typeof inputEl.scrollIntoView === "function") {
					inputEl.scrollIntoView({ behavior, block: "center" });
				}
				inputEl.focus();
				return true;
			}
			const groupEl = groupRefs[key];
			if (groupEl) {
				if (typeof groupEl.scrollIntoView === "function") {
					groupEl.scrollIntoView({ behavior, block: "center" });
				}
				const firstButton = groupEl.querySelector<HTMLButtonElement>("button:not([disabled])");
				if (firstButton) {
					firstButton.focus();
				} else {
					groupEl.focus();
				}
				return true;
			}
		}

		const bannerEl = validationBannerRef.current;
		if (bannerEl) {
			if (typeof bannerEl.scrollIntoView === "function") {
				bannerEl.scrollIntoView({ behavior, block: "center" });
			}
			bannerEl.focus();
			return true;
		}
		return false;
	}, []);

	useEffect(() => {
		if (step !== 2 || !pendingStep2Focus) return;
		setPendingStep2Focus(null);
		if (pendingStep2Focus === "banner") {
			const bannerEl = validationBannerRef.current;
			if (bannerEl) {
				if (typeof bannerEl.scrollIntoView === "function") {
					bannerEl.scrollIntoView({ behavior: getPreferredScrollBehavior(), block: "center" });
				}
				bannerEl.focus();
			}
			return;
		}
		focusFirstInvalidStep2Control(pendingStep2Focus);
	}, [step, pendingStep2Focus, focusFirstInvalidStep2Control]);

	const updatePersonal = (patch: Partial<CandidateProfile["personal"]>) => {
		setValidationError(null);
		setFieldErrors((prev) => {
			if (Object.keys(prev).length === 0) return prev;
			const nextCountryNonUs =
				patch.country !== undefined ? isNonUsCountry(patch.country.trim()) : false;
			return {
				...prev,
				...(patch.firstName !== undefined ? { firstName: undefined } : {}),
				...(patch.lastName !== undefined ? { lastName: undefined } : {}),
				...(patch.email !== undefined ? { email: undefined } : {}),
				...(patch.country !== undefined ? { country: undefined } : {}),
				...(patch.linkedinUrl !== undefined ? { linkedinUrl: undefined } : {}),
				...(nextCountryNonUs ? { authorizedInUS: undefined, requiresSponsorship: undefined } : {}),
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
		setFieldErrors((prev) => {
			if (Object.keys(prev).length === 0) return prev;
			return {
				...prev,
				...(patch.authorizedInUS !== undefined ? { authorizedInUS: undefined } : {}),
				...(patch.requiresSponsorship !== undefined ? { requiresSponsorship: undefined } : {}),
			};
		});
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
		setToast(null);
		clearValidationErrors();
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
					setToast({
						message: imported.aiWarning,
						variant: "warning",
					});
				}
				openProfileDiffPrompt({
					variantName: imported.variant.name,
					profilePatch: imported.profilePatch,
					diff,
					meta: {
						fileName: imported.variant.fileName || file.name,
						skillsCount: imported.variant.skills.length,
					},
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
				setToast({
					message: imported.aiWarning,
					variant: "warning",
				});
			} else if (diff.isPopulatedProfile) {
				setToast({
					message: `Added "${imported.variant.name}" to Resume Vault (Master Profile already up to date).`,
					variant: "success",
				});
			} else {
				setToast({
					message: `Imported "${imported.variant.name}" and pre-filled your profile.`,
					variant: "success",
				});
			}
		} catch (err) {
			setToast({
				message: err instanceof Error ? err.message : "Failed to parse resume file.",
				variant: "danger",
			});
		} finally {
			setUploading(false);
		}
	};

	const handleContinueFromStep2 = async () => {
		const validation = validateStep2(draft, strength);
		if (!validation.isValid) {
			setFieldErrors(validation.fieldErrors);
			setValidationError(validation.validationError);
			const focused = focusFirstInvalidStep2Control(validation.fieldErrors);
			if (!focused) {
				setPendingStep2Focus("banner");
			}
			return;
		}
		setSaving(true);
		clearValidationErrors();
		try {
			await localStore.setProfile(draft);
			onProfileChange(draft);
			goToStep(3);
		} catch (err) {
			if (err instanceof ZodError) {
				const mappedErrors = mapZodErrorToStep2FieldErrors(err);
				if (Object.keys(mappedErrors).length > 0) {
					setFieldErrors((prev) => ({ ...prev, ...mappedErrors }));
					focusFirstInvalidStep2Control(mappedErrors);
				}
			}
			setToast({
				message: formatSaveError(err),
				variant: "danger",
			});
		} finally {
			setSaving(false);
		}
	};

	const handleJumpToStep = async (targetStep: WizardStep) => {
		if (targetStep === step || saving) return;
		if (targetStep === 3) {
			if (step === 2) {
				await handleContinueFromStep2();
				return;
			}
			const validation = validateStep2(draft, strength);
			if (!validation.isValid) {
				setFieldErrors(validation.fieldErrors);
				setValidationError(validation.validationError);
				setPendingStep2Focus(validation.fieldErrors);
				setStep(2);
				return;
			}
			setSaving(true);
			clearValidationErrors();
			try {
				await localStore.setProfile(draft);
				onProfileChange(draft);
				goToStep(3);
			} catch (err) {
				if (err instanceof ZodError) {
					const mappedErrors = mapZodErrorToStep2FieldErrors(err);
					if (Object.keys(mappedErrors).length > 0) {
						setFieldErrors((prev) => ({ ...prev, ...mappedErrors }));
					}
				}
				setToast({
					message: formatSaveError(err),
					variant: "danger",
				});
			} finally {
				setSaving(false);
			}
			return;
		}
		goToStep(targetStep);
	};

	const handleFinish = async (
		targetSection: ProfileStrengthTargetSection = "profile",
		sectionId?: ProfileStrengthSectionId,
	) => {
		setSaving(true);
		try {
			const completedProfile: CandidateProfile = {
				...draft,
				onboardingCompleted: true,
			};
			await localStore.setProfile(completedProfile);
			setDraft(completedProfile);
			onProfileChange(completedProfile);
			onComplete(completedProfile, targetSection, sectionId);
		} catch (err) {
			if (err instanceof ZodError) {
				const mappedErrors = mapZodErrorToStep2FieldErrors(err);
				if (Object.keys(mappedErrors).length > 0) {
					setFieldErrors((prev) => ({ ...prev, ...mappedErrors }));
				}
			}
			setToast({
				message: formatSaveError(err),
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
				saving={savingProfileDiff}
				error={profileDiffError}
				headingRef={diffHeadingRef}
				onDismissError={clearProfileDiffError}
				onApply={(selection) => {
					clearValidationErrors();
					void handleApplyProfileDiff(selection).then(() => {
						requestStepFocus();
					});
				}}
				onKeepCurrent={() => {
					requestStepFocus();
					handleKeepCurrentProfile();
				}}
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

			{toast ? (
				<Toast message={toast.message} variant={toast.variant} onDismiss={() => setToast(null)} />
			) : null}

			<nav aria-label="Onboarding steps" className="grid grid-cols-1 gap-2 sm:grid-cols-3">
				{STEPS.map((item) => {
					const isCurrent = step === item.step;
					const isDone = step > item.step;
					const isReachable =
						item.step <= step || item.step === 2 || (item.step === 3 && strength.canFillPage);
					return (
						<button
							key={item.step}
							type="button"
							aria-current={isCurrent ? "step" : undefined}
							disabled={!isReachable || saving}
							onClick={() => {
								if (isReachable) {
									void handleJumpToStep(item.step);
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
							<h2
								ref={step1HeadingRef}
								tabIndex={-1}
								className="text-sm font-semibold text-ink focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
							>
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

						<div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
							{hasImportedResume ? (
								<Button
									variant="primary"
									size="sm"
									rightIcon={<ArrowRight className="h-3.5 w-3.5" />}
									onClick={() => goToStep(2)}
								>
									Continue to Review
								</Button>
							) : (
								<Button
									variant="secondary"
									size="sm"
									rightIcon={<ArrowRight className="h-3.5 w-3.5" />}
									onClick={() => goToStep(2)}
								>
									Enter details manually
								</Button>
							)}
						</div>
					</div>
				</Card>
			) : null}

			{step === 2 ? (
				<form
					noValidate
					onSubmit={(e) => {
						e.preventDefault();
						void handleContinueFromStep2();
					}}
					className="space-y-4"
				>
					<Card
						header={
							<div className="flex items-center gap-2">
								<UserCheck className="h-4 w-4 text-brand" />
								<h2
									ref={step2HeadingRef}
									tabIndex={-1}
									className="text-sm font-semibold text-ink focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
								>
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
									ref={validationBannerRef}
									tabIndex={-1}
									role="alert"
									className="rounded-[var(--radius-md)] border border-[var(--color-danger)]/40 bg-[var(--color-danger-soft)] px-3.5 py-2.5 text-xs font-medium text-[var(--color-danger)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
								>
									{validationError}
								</div>
							) : null}

							<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
								<Input
									ref={firstNameInputRef}
									label="First Name"
									autoComplete="given-name"
									required
									error={fieldErrors.firstName}
									value={draft.personal.firstName}
									onChange={(e) => updatePersonal({ firstName: e.target.value })}
									placeholder="Jane"
								/>
								<Input
									ref={lastNameInputRef}
									label="Last Name"
									autoComplete="family-name"
									required
									error={fieldErrors.lastName}
									value={draft.personal.lastName}
									onChange={(e) => updatePersonal({ lastName: e.target.value })}
									placeholder="Doe"
								/>
								<Input
									ref={emailInputRef}
									label="Email"
									type="email"
									autoComplete="email"
									required
									error={fieldErrors.email}
									value={draft.personal.email}
									onChange={(e) => updatePersonal({ email: e.target.value })}
									placeholder="jane.doe@example.com"
								/>
								<Input
									label="Phone"
									type="tel"
									autoComplete="tel"
									value={draft.personal.phone}
									onChange={(e) => updatePersonal({ phone: e.target.value })}
									placeholder="(555) 123-4567"
								/>
								<Input
									label="City"
									autoComplete="address-level2"
									value={draft.personal.city}
									onChange={(e) => updatePersonal({ city: e.target.value })}
									placeholder="San Francisco"
								/>
								<Input
									label="State / Region"
									autoComplete="address-level1"
									value={draft.personal.state}
									onChange={(e) => updatePersonal({ state: e.target.value })}
									placeholder="CA"
								/>
								<Input
									ref={countryInputRef}
									label="Country"
									autoComplete="country-name"
									required
									error={fieldErrors.country}
									value={draft.personal.country}
									onChange={(e) => updatePersonal({ country: e.target.value })}
									placeholder="United States"
								/>
								<Input
									ref={linkedinUrlInputRef}
									label="LinkedIn URL (optional)"
									type="url"
									autoComplete="url"
									error={fieldErrors.linkedinUrl}
									value={draft.personal.linkedinUrl}
									onChange={(e) => updatePersonal({ linkedinUrl: e.target.value })}
									onBlur={(e) => {
										const linkedinUrlError = validateProfileUrl(e.target.value);
										setFieldErrors((prev) => {
											if (!linkedinUrlError) {
												if (!prev.linkedinUrl) return prev;
												return { ...prev, linkedinUrl: undefined };
											}
											if (prev.linkedinUrl === linkedinUrlError) return prev;
											return { ...prev, linkedinUrl: linkedinUrlError };
										});
									}}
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
									<div ref={authorizedInUSGroupRef} tabIndex={-1}>
										<NullableBooleanField
											label="Authorized to work in the United States"
											description={
												isNonUs
													? "Only used on US job applications. Left blank when Not set."
													: "Used for legal work-authorization questions on job forms."
											}
											required={requiresUsWorkAuth}
											error={fieldErrors.authorizedInUS}
											value={draft.workAuthorization.authorizedInUS}
											onChange={(next) => updateWorkAuth({ authorizedInUS: next })}
										/>
									</div>
									<div ref={requiresSponsorshipGroupRef} tabIndex={-1}>
										<NullableBooleanField
											label={
												isNonUs
													? "Will you now or in the future require US visa sponsorship?"
													: "Will you now or in the future require visa sponsorship?"
											}
											description="Left blank on forms if not explicitly confirmed."
											required={requiresUsWorkAuth}
											error={fieldErrors.requiresSponsorship}
											value={draft.workAuthorization.requiresSponsorship}
											onChange={(next) => updateWorkAuth({ requiresSponsorship: next })}
										/>
									</div>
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
									onClick={() => goToStep(1)}
								>
									Back
								</Button>
								<Button
									type="submit"
									variant="primary"
									size="sm"
									disabled={saving}
									rightIcon={<ArrowRight className="h-3.5 w-3.5" />}
								>
									{saving ? "Saving..." : "Save & Continue"}
								</Button>
							</div>
						</div>
					</Card>
				</form>
			) : null}

			{step === 3 ? (
				<div className="space-y-4">
					<ProfileStrengthCard
						profile={draft}
						strengthOverride={strength}
						onNavigate={(section, sectionId) => {
							if (section === "onboarding") {
								goToStep(2);
							} else {
								void handleFinish(section, sectionId);
							}
						}}
					/>

					<Card>
						<div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
							<div className="space-y-1">
								<div className="flex items-center gap-2">
									<Sparkles className="h-4 w-4 text-brand" />
									<h2
										ref={step3HeadingRef}
										tabIndex={-1}
										className="text-sm font-semibold text-ink focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
									>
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
									onClick={() => goToStep(2)}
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

			<ProfileDiffPromptModal
				open={pendingDiff?.step === "prompt"}
				variantName={pendingDiff?.variantName}
				action={pendingDiff?.action}
				onKeepCurrent={handleKeepCurrentProfile}
				onReviewDifferences={() => {
					requestDiffFocus();
					startProfileDiffReview();
				}}
			/>
		</div>
	);
}

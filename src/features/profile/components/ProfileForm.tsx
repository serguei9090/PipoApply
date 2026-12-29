import {
	FileUp,
	Info,
	LoaderCircle,
	Plus,
	RefreshCw,
	RotateCcw,
	Save,
	TriangleAlert,
	X,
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
import { ConfirmDialog, PageHeader } from "../../../components/common";
import {
	Button,
	Card,
	ChipRemoveButton,
	Input,
	LiveStatus,
	Modal,
	NullableBooleanField,
	Select,
	Toast,
	type ToastVariant,
	getAdjacentIndexAfterRemoval,
	useRemovalFocus,
} from "../../../components/ui";
import {
	type ProfileFocusSectionId,
	sanitizeProfileFocusSectionId,
} from "../../../core/navigation";
import {
	type ProfileStrengthSectionId,
	calculateProfileStrength,
	isNonUsCountry,
} from "../../../core/profile/profileStrength";
import {
	type ApplicationDefaults,
	type CandidateProfile,
	type PersonalInfo,
	type WorkAuthorization,
	validateProfileEmail,
	validateProfileUrl,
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

export const PROFILE_SECTION_HIGHLIGHT_DURATION_MS = 6000;

const PROFILE_LINK_KEYS: ReadonlySet<string> = new Set([
	"linkedinUrl",
	"githubUrl",
	"portfolioUrl",
	"websiteUrl",
]);

const PROFILE_SECTION_ANCHORS: Record<ProfileFocusSectionId, string> = {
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

type ValidatedProfileField =
	| "personal.email"
	| "personal.linkedinUrl"
	| "personal.githubUrl"
	| "personal.portfolioUrl"
	| "personal.websiteUrl";

function validateProfileField(field: ValidatedProfileField, value: string): string | undefined {
	if (field === "personal.email") {
		return validateProfileEmail(value);
	}
	return validateProfileUrl(value);
}

function validateProfileFields(profile: CandidateProfile): Record<string, string> {
	const errors: Record<string, string> = {};
	const checks: Array<[ValidatedProfileField, string]> = [
		["personal.email", profile.personal.email],
		["personal.linkedinUrl", profile.personal.linkedinUrl],
		["personal.githubUrl", profile.personal.githubUrl],
		["personal.portfolioUrl", profile.personal.portfolioUrl],
		["personal.websiteUrl", profile.personal.websiteUrl],
	];
	for (const [field, value] of checks) {
		const message = validateProfileField(field, value);
		if (message) {
			errors[field] = message;
		}
	}
	return errors;
}

function toFriendlyZodIssueMessage(path: string, issue: ZodError["issues"][number]): string {
	if (issue.code === "custom" && issue.message.trim().length > 0) {
		return issue.message;
	}
	if (path === "personal.email") {
		return "Enter a valid email address.";
	}
	if (
		path === "personal.linkedinUrl" ||
		path === "personal.githubUrl" ||
		path === "personal.portfolioUrl" ||
		path === "personal.websiteUrl"
	) {
		return "Enter a valid URL starting with http:// or https://.";
	}
	return "Enter a valid value for this field.";
}

function mapZodErrorToFieldErrors(error: ZodError): Record<string, string> {
	const errors: Record<string, string> = {};
	for (const issue of error.issues) {
		const path = issue.path.map(String).join(".");
		if (!path || errors[path]) continue;
		errors[path] = toFriendlyZodIssueMessage(path, issue);
	}
	return errors;
}

function formatList(items: readonly string[]): string {
	if (items.length <= 1) return items[0] ?? "";
	if (items.length === 2) return `${items[0]} and ${items[1]}`;
	return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

function formatAutofillPausedWarning(profile: CandidateProfile): string | null {
	const strength = calculateProfileStrength(profile);
	if (strength.canFillPage) return null;
	const missingFields = strength.sections
		.filter((section) => section.requiredForFill && !section.complete)
		.flatMap((section) => section.missingItems);
	if (missingFields.length === 0) {
		return "Profile saved locally, but autofill is paused until required profile fields are filled.";
	}
	const verb = missingFields.length === 1 ? "is" : "are";
	return `Profile saved locally, but autofill is paused until ${formatList(missingFields)} ${verb} filled.`;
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

function formatLinkedInDiffSaveError(error: unknown): string {
	if (error instanceof ZodError) {
		const mapped = mapZodErrorToFieldErrors(error);
		const firstMessage = Object.values(mapped)[0];
		if (firstMessage) {
			return `Could not save profile updates: ${firstMessage}`;
		}
	}
	return formatSaveError(error);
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
	const [linkedInDiffError, setLinkedInDiffError] = useState<string | null>(null);
	const [toast, setToast] = useState<ToastState | null>(null);
	const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
	const [hasExternalUpdate, setHasExternalUpdate] = useState(false);
	const [countryInput, setCountryInput] = useState("");
	const [skillInput, setSkillInput] = useState("");
	const [chipLiveMessage, setChipLiveMessage] = useState("");
	const chipLiveMessageRef = useRef("");
	const chipLiveTimerRef = useRef<number | null>(null);
	const [undoResetToken, setUndoResetToken] = useState(0);
	const [confirmResetOpen, setConfirmResetOpen] = useState(false);

	const containerRef = useRef<HTMLFormElement>(null);
	const [highlightedSection, setHighlightedSection] = useState<ProfileFocusSectionId | null>(null);
	const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const linkedInInputRef = useRef<HTMLInputElement>(null);
	const applyingLinkedInDiffRef = useRef(false);
	const isMountedRef = useRef(true);
	const draftRef = useRef<CandidateProfile>(draft);
	draftRef.current = draft;
	const countryInputRef = useRef(countryInput);
	countryInputRef.current = countryInput;
	const skillInputRef = useRef(skillInput);
	skillInputRef.current = skillInput;
	const lastSyncedProfileRef = useRef<CandidateProfile>(profile);

	const clearSectionHighlight = useCallback(() => {
		if (highlightTimerRef.current !== null) {
			clearTimeout(highlightTimerRef.current);
			highlightTimerRef.current = null;
		}
		setHighlightedSection(null);
	}, []);

	const clearSectionHighlightIf = useCallback((sectionId: ProfileFocusSectionId) => {
		setHighlightedSection((prev) => {
			if (prev !== sectionId) return prev;
			if (highlightTimerRef.current !== null) {
				clearTimeout(highlightTimerRef.current);
				highlightTimerRef.current = null;
			}
			return null;
		});
	}, []);

	useEffect(() => {
		isMountedRef.current = true;
		return () => {
			isMountedRef.current = false;
			if (highlightTimerRef.current !== null) {
				clearTimeout(highlightTimerRef.current);
				highlightTimerRef.current = null;
			}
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
		if (!isDirty) {
			setConfirmResetOpen(false);
		}
	}, [isDirty]);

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

	const clearFieldErrors = useCallback((paths: readonly string[]) => {
		setFieldErrors((prev) => {
			let changed = false;
			const next = { ...prev };
			for (const path of paths) {
				if (path in next) {
					Reflect.deleteProperty(next, path);
					changed = true;
				}
			}
			return changed ? next : prev;
		});
	}, []);

	const handleValidatedFieldBlur = useCallback((field: ValidatedProfileField, value: string) => {
		const errorMessage = validateProfileField(field, value);
		setFieldErrors((prev) => {
			if (!errorMessage) {
				if (!(field in prev)) return prev;
				const next = { ...prev };
				Reflect.deleteProperty(next, field);
				return next;
			}
			if (prev[field] === errorMessage) return prev;
			return { ...prev, [field]: errorMessage };
		});
	}, []);

	const focusFirstInvalidField = useCallback((errors: Record<string, string>) => {
		if (!containerRef.current) return;
		const errorPaths = new Set(Object.keys(errors));
		if (errorPaths.size === 0) return;
		const fields = containerRef.current.querySelectorAll<HTMLElement>("[data-field-path]");
		for (const field of fields) {
			const path = field.getAttribute("data-field-path");
			if (path && errorPaths.has(path)) {
				if (typeof field.scrollIntoView === "function") {
					field.scrollIntoView({ behavior: "auto", block: "nearest" });
				}
				field.focus();
				return;
			}
		}
	}, []);

	const updatePersonal = (patch: Partial<PersonalInfo>) => {
		const keys = Object.keys(patch);
		clearFieldErrors(keys.map((key) => `personal.${key}`));
		if (keys.some((key) => PROFILE_LINK_KEYS.has(key))) {
			clearSectionHighlightIf("linksDefaults");
		}
		if (keys.some((key) => !PROFILE_LINK_KEYS.has(key))) {
			clearSectionHighlightIf("contact");
		}
		setDraft((prev) => {
			const nextPersonal = { ...prev.personal, ...patch };
			if (patch.firstName !== undefined || patch.lastName !== undefined) {
				nextPersonal.fullName = `${nextPersonal.firstName} ${nextPersonal.lastName}`.trim();
			}
			return { ...prev, personal: nextPersonal };
		});
	};

	const updateWorkAuth = (patch: Partial<WorkAuthorization>) => {
		clearFieldErrors(Object.keys(patch).map((key) => `workAuthorization.${key}`));
		clearSectionHighlightIf("workAuthorization");
		setDraft((prev) => ({
			...prev,
			workAuthorization: { ...prev.workAuthorization, ...patch },
		}));
	};

	const updateAppDefaults = (patch: Partial<ApplicationDefaults>) => {
		clearFieldErrors(Object.keys(patch).map((key) => `applicationDefaults.${key}`));
		clearSectionHighlightIf("linksDefaults");
		setDraft((prev) => ({
			...prev,
			applicationDefaults: { ...prev.applicationDefaults, ...patch },
		}));
	};

	const handleReloadExternalProfile = () => {
		setDraft(profile);
		setFieldErrors({});
		setCountryInput("");
		setSkillInput("");
		setUndoResetToken((prev) => prev + 1);
		lastSyncedProfileRef.current = profile;
		setHasExternalUpdate(false);
	};

	useEffect(() => {
		return () => {
			if (chipLiveTimerRef.current !== null) {
				window.clearTimeout(chipLiveTimerRef.current);
			}
		};
	}, []);

	const announceChipStatus = (message: string) => {
		if (chipLiveTimerRef.current !== null) {
			window.clearTimeout(chipLiveTimerRef.current);
			chipLiveTimerRef.current = null;
		}
		if (chipLiveMessageRef.current === message) {
			chipLiveMessageRef.current = "";
			setChipLiveMessage("");
			chipLiveTimerRef.current = window.setTimeout(() => {
				chipLiveMessageRef.current = message;
				setChipLiveMessage(message);
				chipLiveTimerRef.current = null;
			}, 0);
			return;
		}
		chipLiveMessageRef.current = message;
		setChipLiveMessage(message);
	};

	const commitCountryInput = () => {
		const raw = countryInputRef.current;
		if (!raw.trim()) return;
		clearSectionHighlightIf("workAuthorization");
		const existing = draftRef.current.workAuthorization.authorizedCountries;
		const existingKeys = new Set(existing.map((item) => item.trim().toLowerCase()));
		const nextCountries = mergeUniqueTokens(existing, raw);
		const added = nextCountries.filter((item) => !existingKeys.has(item.toLowerCase()));
		setDraft((prev) => ({
			...prev,
			workAuthorization: {
				...prev.workAuthorization,
				authorizedCountries: mergeUniqueTokens(prev.workAuthorization.authorizedCountries, raw),
			},
		}));
		setCountryInput("");
		if (added.length > 0) {
			announceChipStatus(
				`Added authorized ${added.length === 1 ? "country" : "countries"}: ${added.join(", ")}.`,
			);
		}
	};

	const countryInputElRef = useRef<HTMLInputElement>(null);
	const skillInputElRef = useRef<HTMLInputElement>(null);
	const countryChipRemoveRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
	const skillChipRemoveRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
	const { scheduleFocus: scheduleChipFocus } = useRemovalFocus();

	const removeAuthorizedCountry = (countryToRemove: string) => {
		clearSectionHighlightIf("workAuthorization");
		const currentCountries = draft.workAuthorization.authorizedCountries;
		const removedIndex = currentCountries.indexOf(countryToRemove);
		const remaining = currentCountries.filter((country) => country !== countryToRemove);
		const adjacentIndex = getAdjacentIndexAfterRemoval(removedIndex, remaining.length);
		const nextCountry = adjacentIndex !== null ? remaining[adjacentIndex] : null;
		setDraft((prev) => ({
			...prev,
			workAuthorization: {
				...prev.workAuthorization,
				authorizedCountries: prev.workAuthorization.authorizedCountries.filter(
					(country) => country !== countryToRemove,
				),
			},
		}));
		scheduleChipFocus(() => [
			nextCountry ? countryChipRemoveRefs.current.get(nextCountry) : null,
			countryInputElRef,
		]);
		announceChipStatus(`Removed authorized country: ${countryToRemove}.`);
	};

	const commitSkillInput = () => {
		const raw = skillInputRef.current;
		if (!raw.trim()) return;
		const existing = draftRef.current.skills;
		const existingKeys = new Set(existing.map((item) => item.trim().toLowerCase()));
		const nextSkills = mergeUniqueTokens(existing, raw);
		const added = nextSkills.filter((item) => !existingKeys.has(item.toLowerCase()));
		setDraft((prev) => ({
			...prev,
			skills: mergeUniqueTokens(prev.skills, raw),
		}));
		setSkillInput("");
		if (added.length > 0) {
			announceChipStatus(`Added ${added.length === 1 ? "skill" : "skills"}: ${added.join(", ")}.`);
		}
	};

	const removeSkill = (skillToRemove: string) => {
		const removedIndex = draft.skills.indexOf(skillToRemove);
		const remaining = draft.skills.filter((skill) => skill !== skillToRemove);
		const adjacentIndex = getAdjacentIndexAfterRemoval(removedIndex, remaining.length);
		const nextSkill = adjacentIndex !== null ? remaining[adjacentIndex] : null;
		setDraft((prev) => ({
			...prev,
			skills: prev.skills.filter((skill) => skill !== skillToRemove),
		}));
		scheduleChipFocus(() => [
			nextSkill ? skillChipRemoveRefs.current.get(nextSkill) : null,
			skillInputElRef,
		]);
		announceChipStatus(`Removed skill: ${skillToRemove}.`);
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
			setLinkedInDiffError(null);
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
		if (!pendingLinkedInDiff || applyingLinkedInDiffRef.current) return;
		const currentPending = pendingLinkedInDiff;
		applyingLinkedInDiffRef.current = true;
		setSaving(true);
		setLinkedInDiffError(null);
		try {
			const merged = applySelectedProfileDiff(
				draftRef.current,
				currentPending.profilePatch,
				selection,
			);
			const normalizedProfile: CandidateProfile = {
				...merged,
				experience: merged.experience.map((entry) => ({
					...entry,
					bullets: normalizeBullets(entry.bullets),
				})),
			};
			await localStore.setProfile(normalizedProfile);
			setDraft(normalizedProfile);
			setFieldErrors({});
			setUndoResetToken((prev) => prev + 1);
			lastSyncedProfileRef.current = normalizedProfile;
			setHasExternalUpdate(false);
			onSaved(normalizedProfile);
			setPendingLinkedInDiff(null);
			setLinkedInDiffError(null);
			setToast({
				message: "Imported selected LinkedIn updates into your profile.",
				variant: "success",
			});
		} catch (error) {
			setLinkedInDiffError(formatLinkedInDiffSaveError(error));
		} finally {
			applyingLinkedInDiffRef.current = false;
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

		const validationErrors = validateProfileFields(normalizedProfile);
		if (Object.keys(validationErrors).length > 0) {
			setFieldErrors(validationErrors);
			setToast(null);
			focusFirstInvalidField(validationErrors);
			return false;
		}

		setSaving(true);
		try {
			await localStore.setProfile(normalizedProfile);
			setDraft(normalizedProfile);
			setFieldErrors({});
			setCountryInput("");
			setSkillInput("");
			setUndoResetToken((prev) => prev + 1);
			lastSyncedProfileRef.current = normalizedProfile;
			setHasExternalUpdate(false);
			onSaved(normalizedProfile);
			const autofillPausedMessage = formatAutofillPausedWarning(normalizedProfile);
			if (autofillPausedMessage) {
				setToast({ message: autofillPausedMessage, variant: "warning" });
			} else {
				setToast({ message: "Profile saved locally.", variant: "success" });
			}
			return true;
		} catch (error) {
			if (error instanceof ZodError) {
				const mapped = mapZodErrorToFieldErrors(error);
				if (Object.keys(mapped).length > 0) {
					setFieldErrors(mapped);
					focusFirstInvalidField(mapped);
				}
			}
			setToast({ message: formatSaveError(error), variant: "danger" });
			return false;
		} finally {
			setSaving(false);
		}
	}, [focusFirstInvalidField, onSaved]);

	const focusSection = useCallback((sectionId: ProfileStrengthSectionId) => {
		const safeSectionId = sanitizeProfileFocusSectionId(sectionId);
		if (!safeSectionId || !containerRef.current) return;
		const anchorId = PROFILE_SECTION_ANCHORS[safeSectionId];
		const target = containerRef.current.querySelector<HTMLElement>(`#${anchorId}`);
		if (!target) return;

		if (highlightTimerRef.current !== null) {
			clearTimeout(highlightTimerRef.current);
			highlightTimerRef.current = null;
		}
		setHighlightedSection(safeSectionId);
		highlightTimerRef.current = setTimeout(() => {
			highlightTimerRef.current = null;
			setHighlightedSection((prev) => (prev === safeSectionId ? null : prev));
		}, PROFILE_SECTION_HIGHLIGHT_DURATION_MS);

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
			'input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]):not([data-arrival-dismiss]), [tabindex]:not([tabindex="-1"])',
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

	const getHighlightCardProps = (sectionId: ProfileFocusSectionId) => {
		const isHighlighted = highlightedSection === sectionId;
		return {
			"data-highlighted": isHighlighted ? "true" : undefined,
			className: isHighlighted
				? "scroll-mt-4 overflow-hidden border-2! border-brand! transition-colors duration-200 motion-reduce:transition-none"
				: "scroll-mt-4 transition-colors duration-200 motion-reduce:transition-none",
			headerClassName: isHighlighted
				? "bg-brand-soft border-brand/25 transition-colors duration-200 motion-reduce:transition-none"
				: "",
		};
	};

	const renderArrivalCue = (sectionId: ProfileFocusSectionId) => {
		if (highlightedSection !== sectionId) return null;
		return (
			<div
				data-testid="profile-section-arrival-cue"
				data-section={sectionId}
				className="inline-flex items-center gap-1.5 rounded-[var(--radius-full)] border border-brand/30 bg-brand-soft px-2.5 py-1 text-xs font-medium text-brand"
			>
				<span>Jumped from checklist</span>
				<button
					type="button"
					data-arrival-dismiss="true"
					aria-label="Dismiss arrival cue"
					onClick={clearSectionHighlight}
					className="inline-flex h-4 w-4 items-center justify-center rounded-[var(--radius-full)] text-brand hover:bg-brand/15 transition-colors motion-reduce:transition-none cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
				>
					<X className="h-3 w-3" aria-hidden="true" />
				</button>
			</div>
		);
	};

	if (pendingLinkedInDiff) {
		return (
			<ProfileDiffView
				variantName={pendingLinkedInDiff.sourceLabel}
				diff={pendingLinkedInDiff.diff}
				backLabel="Back to Candidate Profile"
				incomingLabel="LinkedIn Import"
				keepCurrentLabel="Cancel Import"
				subtitle={`Review fields extracted from ${pendingLinkedInDiff.sourceLabel} and choose which updates to apply to your Master Profile.`}
				saving={saving}
				error={linkedInDiffError}
				onDismissError={() => setLinkedInDiffError(null)}
				onApply={(selection) => {
					void handleApplyLinkedInDiff(selection);
				}}
				onKeepCurrent={() => {
					if (applyingLinkedInDiffRef.current) return;
					setLinkedInDiffError(null);
					setPendingLinkedInDiff(null);
				}}
			/>
		);
	}

	return (
		<form
			ref={containerRef}
			noValidate
			onSubmit={(e) => {
				e.preventDefault();
				void handleSave();
			}}
			className="space-y-5"
		>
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
					durationMs={toast.variant === "danger" ? 0 : toast.variant === "warning" ? 6000 : 3500}
					onDismiss={() => setToast(null)}
				/>
			) : null}

			<LiveStatus
				message={
					hasExternalUpdate
						? "Profile data was updated in the background. Your unsaved edits are still intact."
						: ""
				}
				politeness="polite"
			/>
			<LiveStatus message={chipLiveMessage} politeness="polite" />
			<LiveStatus
				message={isDirty ? "You have unsaved profile changes." : ""}
				politeness="polite"
			/>

			{hasExternalUpdate ? (
				<section
					aria-label="Profile updated in background"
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
				</section>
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
				{...getHighlightCardProps("contact")}
				header={
					<div className="flex flex-wrap items-center justify-between gap-2">
						<h2 className="text-sm font-semibold text-ink">Personal Information</h2>
						{renderArrivalCue("contact")}
					</div>
				}
			>
				<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
					<Input
						label="First Name"
						autoComplete="given-name"
						required
						data-field-path="personal.firstName"
						value={draft.personal.firstName}
						error={fieldErrors["personal.firstName"]}
						onChange={(e) => updatePersonal({ firstName: e.target.value })}
					/>
					<Input
						label="Last Name"
						autoComplete="family-name"
						required
						data-field-path="personal.lastName"
						value={draft.personal.lastName}
						error={fieldErrors["personal.lastName"]}
						onChange={(e) => updatePersonal({ lastName: e.target.value })}
					/>
					<Input
						label="Preferred Name"
						autoComplete="nickname"
						data-field-path="personal.preferredName"
						value={draft.personal.preferredName ?? ""}
						error={fieldErrors["personal.preferredName"]}
						onChange={(e) => updatePersonal({ preferredName: e.target.value })}
						placeholder="Optional (defaults to First Name)"
					/>
					<Input
						label="Pronouns"
						data-field-path="personal.pronouns"
						value={draft.personal.pronouns}
						error={fieldErrors["personal.pronouns"]}
						onChange={(e) => updatePersonal({ pronouns: e.target.value })}
						placeholder="e.g. she/her, he/him, they/them"
					/>
					<Input
						label="Email"
						type="email"
						autoComplete="email"
						required
						data-field-path="personal.email"
						value={draft.personal.email}
						error={fieldErrors["personal.email"]}
						onChange={(e) => updatePersonal({ email: e.target.value })}
						onBlur={(e) => handleValidatedFieldBlur("personal.email", e.target.value)}
					/>
					<Input
						label="Phone Country Code"
						autoComplete="tel-country-code"
						data-field-path="personal.phoneCountryCode"
						value={draft.personal.phoneCountryCode}
						error={fieldErrors["personal.phoneCountryCode"]}
						onChange={(e) => updatePersonal({ phoneCountryCode: e.target.value })}
						placeholder="+1"
					/>
					<Input
						label="Phone"
						type="tel"
						autoComplete="tel-national"
						data-field-path="personal.phone"
						value={draft.personal.phone}
						error={fieldErrors["personal.phone"]}
						onChange={(e) => updatePersonal({ phone: e.target.value })}
					/>
					<Input
						label="Street Address"
						autoComplete="street-address"
						data-field-path="personal.streetAddress"
						value={draft.personal.streetAddress}
						error={fieldErrors["personal.streetAddress"]}
						onChange={(e) => updatePersonal({ streetAddress: e.target.value })}
						placeholder="123 Main St, Apt 4B"
					/>
					<Input
						label="City"
						autoComplete="address-level2"
						data-field-path="personal.city"
						value={draft.personal.city}
						error={fieldErrors["personal.city"]}
						onChange={(e) => updatePersonal({ city: e.target.value })}
					/>
					<Input
						label="State / Region"
						autoComplete="address-level1"
						data-field-path="personal.state"
						value={draft.personal.state}
						error={fieldErrors["personal.state"]}
						onChange={(e) => updatePersonal({ state: e.target.value })}
					/>
					<Input
						label="Country"
						autoComplete="country-name"
						required
						data-field-path="personal.country"
						value={draft.personal.country}
						error={fieldErrors["personal.country"]}
						onChange={(e) => updatePersonal({ country: e.target.value })}
						placeholder="United States"
					/>
					<Input
						label="Postal Code"
						autoComplete="postal-code"
						data-field-path="personal.postalCode"
						value={draft.personal.postalCode}
						error={fieldErrors["personal.postalCode"]}
						onChange={(e) => updatePersonal({ postalCode: e.target.value })}
					/>
				</div>
			</Card>

			<Card
				id="profile-section-work-authorization"
				{...getHighlightCardProps("workAuthorization")}
				header={
					<div className="flex flex-wrap items-center justify-between gap-2">
						<h2 className="text-sm font-semibold text-ink">Work Authorization & Preferences</h2>
						<div className="flex flex-wrap items-center gap-2">
							{isNonUsCountry(draft.personal.country) ? (
								<span className="text-xs font-medium text-ink-muted">
									US fields optional for {draft.personal.country.trim()}
								</span>
							) : null}
							{renderArrivalCue("workAuthorization")}
						</div>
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
							data-field-path="workAuthorization.visaStatus"
							value={draft.workAuthorization.visaStatus}
							error={fieldErrors["workAuthorization.visaStatus"]}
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
							data-field-path="workAuthorization.noticePeriod"
							value={draft.workAuthorization.noticePeriod}
							error={fieldErrors["workAuthorization.noticePeriod"]}
							onChange={(e) => updateWorkAuth({ noticePeriod: e.target.value })}
							placeholder="2 weeks"
						/>
					</div>
					<div className="space-y-2">
						<div className="flex items-end gap-2">
							<div className="min-w-0 flex-1">
								<Input
									ref={countryInputElRef}
									label="Authorized Work Countries"
									value={countryInput}
									onChange={(e) => {
										clearSectionHighlightIf("workAuthorization");
										setCountryInput(e.target.value);
									}}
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
											ref={(el) => {
												if (el) {
													countryChipRemoveRefs.current.set(country, el);
												} else {
													countryChipRemoveRefs.current.delete(country);
												}
											}}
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
				{...getHighlightCardProps("linksDefaults")}
				header={
					<div className="flex flex-wrap items-center justify-between gap-2">
						<h2 className="text-sm font-semibold text-ink">Links & Application Defaults</h2>
						{renderArrivalCue("linksDefaults")}
					</div>
				}
			>
				<div className="space-y-4">
					<div className="space-y-3 rounded-[var(--radius-md)] border border-brand/30 bg-brand-soft/20 p-3.5">
						<h3 className="text-xs font-semibold text-ink">Profile Links</h3>
						<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
							<Input
								label="LinkedIn URL"
								type="url"
								autoComplete="url"
								data-field-path="personal.linkedinUrl"
								value={draft.personal.linkedinUrl}
								error={fieldErrors["personal.linkedinUrl"]}
								onChange={(e) => updatePersonal({ linkedinUrl: e.target.value })}
								onBlur={(e) => handleValidatedFieldBlur("personal.linkedinUrl", e.target.value)}
								placeholder="https://linkedin.com/in/..."
							/>
							<Input
								label="GitHub URL"
								type="url"
								autoComplete="url"
								data-field-path="personal.githubUrl"
								value={draft.personal.githubUrl}
								error={fieldErrors["personal.githubUrl"]}
								onChange={(e) => updatePersonal({ githubUrl: e.target.value })}
								onBlur={(e) => handleValidatedFieldBlur("personal.githubUrl", e.target.value)}
								placeholder="https://github.com/..."
							/>
							<Input
								label="Portfolio URL"
								type="url"
								autoComplete="url"
								data-field-path="personal.portfolioUrl"
								value={draft.personal.portfolioUrl}
								error={fieldErrors["personal.portfolioUrl"]}
								onChange={(e) => updatePersonal({ portfolioUrl: e.target.value })}
								onBlur={(e) => handleValidatedFieldBlur("personal.portfolioUrl", e.target.value)}
								placeholder="https://portfolio.example.com"
							/>
							<Input
								label="Website URL"
								type="url"
								autoComplete="url"
								data-field-path="personal.websiteUrl"
								value={draft.personal.websiteUrl}
								error={fieldErrors["personal.websiteUrl"]}
								onChange={(e) => updatePersonal({ websiteUrl: e.target.value })}
								onBlur={(e) => handleValidatedFieldBlur("personal.websiteUrl", e.target.value)}
								placeholder="https://example.com"
							/>
						</div>
					</div>
					<hr className="border-border" />
					<div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
						<Input
							label="Referral Source"
							data-field-path="applicationDefaults.referralSource"
							value={draft.applicationDefaults.referralSource}
							error={fieldErrors["applicationDefaults.referralSource"]}
							onChange={(e) => updateAppDefaults({ referralSource: e.target.value })}
							placeholder="LinkedIn"
						/>
						<Input
							label="Compensation Expectations"
							data-field-path="applicationDefaults.salaryExpectation"
							value={
								draft.applicationDefaults.salaryExpectation ||
								draft.workAuthorization.salaryExpectation
							}
							error={
								fieldErrors["applicationDefaults.salaryExpectation"] ??
								fieldErrors["workAuthorization.salaryExpectation"]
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
							data-field-path="applicationDefaults.referredBy"
							value={draft.applicationDefaults.referredBy}
							error={fieldErrors["applicationDefaults.referredBy"]}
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

			<div
				id="profile-section-experience-education"
				data-highlighted={highlightedSection === "experienceEducation" ? "true" : undefined}
				className={
					highlightedSection === "experienceEducation"
						? "scroll-mt-4 space-y-4 overflow-hidden rounded-[var(--radius-lg)] border-2 border-brand bg-brand-soft/20 p-3 transition-colors duration-200 motion-reduce:transition-none"
						: "scroll-mt-4 space-y-5 transition-colors duration-200 motion-reduce:transition-none"
				}
			>
				{highlightedSection === "experienceEducation" ? (
					<div className="-mx-3 -mt-3 mb-1 flex flex-wrap items-center justify-between gap-2 border-b border-brand/25 bg-brand-soft px-4 py-2.5">
						<span className="text-xs font-semibold text-ink">Experience &amp; Education</span>
						{renderArrivalCue("experienceEducation")}
					</div>
				) : null}
				<ExperienceList
					items={draft.experience}
					onChange={(experience) => {
						clearSectionHighlightIf("experienceEducation");
						setDraft((prev) => ({ ...prev, experience }));
					}}
					resetUndoToken={undoResetToken}
				/>

				<EducationList
					items={draft.education}
					onChange={(education) => {
						clearSectionHighlightIf("experienceEducation");
						setDraft((prev) => ({ ...prev, education }));
					}}
					resetUndoToken={undoResetToken}
				/>
			</div>

			<Card header={<h2 className="text-sm font-semibold text-ink">Skills</h2>}>
				<div className="space-y-2.5">
					<div className="flex items-end gap-2">
						<div className="min-w-0 flex-1">
							<Input
								ref={skillInputElRef}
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
										ref={(el) => {
											if (el) {
												skillChipRemoveRefs.current.set(skill, el);
											} else {
												skillChipRemoveRefs.current.delete(skill);
											}
										}}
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
				<div className="sticky bottom-4 z-20 flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-lg)] border border-brand/40 bg-surface px-4 py-3 shadow-[var(--shadow-overlay)]">
					<span className="text-sm font-medium text-ink">You have unsaved profile changes.</span>
					<div className="flex items-center gap-2">
						<Button
							variant="secondary"
							size="sm"
							disabled={saving}
							leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
							onClick={() => setConfirmResetOpen(true)}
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
				</div>
			) : null}

			<ConfirmDialog
				open={confirmResetOpen}
				title="Discard unsaved profile changes?"
				message="Resetting discards all unsaved edits across every profile section, pending skill or country inputs, and any active section undo banners. This cannot be undone."
				cancelLabel="Keep editing"
				confirmLabel="Discard changes"
				danger={true}
				busy={saving}
				onCancel={() => setConfirmResetOpen(false)}
				onConfirm={() => {
					setConfirmResetOpen(false);
					handleReloadExternalProfile();
				}}
			/>
		</form>
	);
}

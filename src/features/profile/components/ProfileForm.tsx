import { RotateCcw, Save } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { PageHeader } from "../../../components/common";
import { Button, Card, Input, Select, Switch, Toast } from "../../../components/ui";
import type {
	ApplicationDefaults,
	CandidateProfile,
	PersonalInfo,
	WorkAuthorization,
} from "../../../core/schema";
import { localStore } from "../../../core/storage";
import { EducationList } from "./EducationList";
import { EeoSection } from "./EeoSection";
import { ExperienceList } from "./ExperienceList";

export interface ProfileFormProps {
	profile: CandidateProfile;
	onSaved: (next: CandidateProfile) => void;
}

const REMOTE_OPTIONS = [
	{ value: "remote", label: "Remote" },
	{ value: "hybrid", label: "Hybrid" },
	{ value: "onsite", label: "On-site" },
	{ value: "any", label: "Any" },
];

export function ProfileForm({ profile, onSaved }: ProfileFormProps) {
	const [draft, setDraft] = useState<CandidateProfile>(profile);
	const [saving, setSaving] = useState(false);
	const [toast, setToast] = useState<string | null>(null);

	useEffect(() => {
		setDraft(profile);
	}, [profile]);

	const isDirty = useMemo(
		() => JSON.stringify(draft) !== JSON.stringify(profile),
		[draft, profile],
	);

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

	const handleSave = async () => {
		setSaving(true);
		try {
			await localStore.setProfile(draft);
			onSaved(draft);
			setToast("Profile saved locally.");
		} finally {
			setSaving(false);
		}
	};

	return (
		<div className="space-y-5">
			<PageHeader
				title="Candidate Profile"
				subtitle="Master autofill data stored locally in your browser."
				actions={
					<Button
						variant="primary"
						size="sm"
						disabled={saving}
						leftIcon={<Save className="h-3.5 w-3.5" />}
						onClick={handleSave}
					>
						{saving ? "Saving..." : "Save Profile"}
					</Button>
				}
			/>

			{toast ? <Toast message={toast} variant="success" onDismiss={() => setToast(null)} /> : null}

			<Card header={<h2 className="text-sm font-semibold text-ink">Personal Information</h2>}>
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
						label="Email"
						type="email"
						value={draft.personal.email}
						onChange={(e) => updatePersonal({ email: e.target.value })}
					/>
					<Input
						label="Phone"
						type="tel"
						value={draft.personal.phone}
						onChange={(e) => updatePersonal({ phone: e.target.value })}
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
				header={
					<h2 className="text-sm font-semibold text-ink">Work Authorization & Preferences</h2>
				}
			>
				<div className="space-y-4">
					<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
						<Switch
							variant="card"
							label="Authorized to work in the US"
							checked={draft.workAuthorization.authorizedInUS}
							onChange={(checked) => updateWorkAuth({ authorizedInUS: checked })}
						/>
						<Switch
							variant="card"
							label="Requires visa sponsorship"
							checked={draft.workAuthorization.requiresSponsorship}
							onChange={(checked) => updateWorkAuth({ requiresSponsorship: checked })}
						/>
						<Switch
							variant="card"
							label="Willing to relocate"
							checked={draft.workAuthorization.willingToRelocate}
							onChange={(checked) => updateWorkAuth({ willingToRelocate: checked })}
						/>
					</div>
					<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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
				</div>
			</Card>

			<Card header={<h2 className="text-sm font-semibold text-ink">Application Defaults</h2>}>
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
					<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
						<Switch
							variant="card"
							label="Under a non-compete agreement"
							checked={draft.applicationDefaults.underNonCompete}
							onChange={(checked) => updateAppDefaults({ underNonCompete: checked })}
						/>
						<Switch
							variant="card"
							label="Previously employed by company"
							checked={draft.applicationDefaults.previouslyEmployed}
							onChange={(checked) => updateAppDefaults({ previouslyEmployed: checked })}
						/>
					</div>
				</div>
			</Card>

			<ExperienceList
				items={draft.experience}
				onChange={(experience) => setDraft((prev) => ({ ...prev, experience }))}
			/>

			<EducationList
				items={draft.education}
				onChange={(education) => setDraft((prev) => ({ ...prev, education }))}
			/>

			<EeoSection eeo={draft.eeo} onChange={(eeo) => setDraft((prev) => ({ ...prev, eeo }))} />

			{isDirty ? (
				<div
					role="status"
					aria-live="polite"
					className="sticky bottom-4 z-20 flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-lg)] border border-brand/40 bg-surface px-4 py-3 shadow-[var(--shadow-overlay)]"
				>
					<span className="text-sm font-medium text-ink">You have unsaved profile changes.</span>
					<div className="flex items-center gap-2">
						<Button
							variant="secondary"
							size="sm"
							leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
							onClick={() => setDraft(profile)}
						>
							Reset
						</Button>
						<Button
							variant="primary"
							size="sm"
							disabled={saving}
							leftIcon={<Save className="h-3.5 w-3.5" />}
							onClick={handleSave}
						>
							{saving ? "Saving..." : "Save Profile"}
						</Button>
					</div>
				</div>
			) : null}
		</div>
	);
}

import { Shield } from "lucide-react";
import { Card, Select } from "../../../components/ui";
import type { EeoInfo } from "../../../core/schema";

export interface EeoSectionProps {
	eeo: EeoInfo;
	onChange: (eeo: EeoInfo) => void;
}

const GENDER_OPTIONS = [
	{ value: "", label: "Not set" },
	{ value: "Female", label: "Female" },
	{ value: "Male", label: "Male" },
	{ value: "Non-binary", label: "Non-binary" },
	{ value: "Decline to self-identify", label: "Decline to self-identify" },
];

const HISPANIC_LATINO_OPTIONS = [
	{ value: "", label: "Not set" },
	{ value: "Yes", label: "Yes" },
	{ value: "No", label: "No" },
	{ value: "Decline to self-identify", label: "Decline to self-identify" },
];

const RACE_OPTIONS = [
	{ value: "", label: "Not set" },
	{ value: "American Indian or Alaska Native", label: "American Indian or Alaska Native" },
	{ value: "Asian", label: "Asian" },
	{ value: "Black or African American", label: "Black or African American" },
	{
		value: "Native Hawaiian or Other Pacific Islander",
		label: "Native Hawaiian or Other Pacific Islander",
	},
	{ value: "White", label: "White" },
	{ value: "Two or more races", label: "Two or more races" },
	{ value: "Decline to self-identify", label: "Decline to self-identify" },
];

const SEXUAL_ORIENTATION_OPTIONS = [
	{ value: "", label: "Not set" },
	{ value: "Heterosexual / Straight", label: "Heterosexual / Straight" },
	{ value: "Gay or Lesbian", label: "Gay or Lesbian" },
	{ value: "Bisexual", label: "Bisexual" },
	{ value: "Queer", label: "Queer" },
	{ value: "Asexual", label: "Asexual" },
	{ value: "Pansexual", label: "Pansexual" },
	{ value: "Self-describe", label: "Self-describe" },
	{ value: "Decline to self-identify", label: "Decline to self-identify" },
];

const VETERAN_OPTIONS = [
	{ value: "", label: "Not set" },
	{ value: "I am not a protected veteran", label: "I am not a protected veteran" },
	{
		value: "I identify as one or more of the classifications of a protected veteran",
		label: "Protected veteran",
	},
	{ value: "I don't wish to answer", label: "I don't wish to answer" },
];

const DISABILITY_OPTIONS = [
	{ value: "", label: "Not set" },
	{ value: "No, I do not have a disability", label: "No, I do not have a disability" },
	{ value: "Yes, I have a disability", label: "Yes, I have a disability" },
	{ value: "I do not want to answer", label: "I do not want to answer" },
];

export function EeoSection({ eeo, onChange }: EeoSectionProps) {
	return (
		<Card
			header={
				<div className="flex items-center gap-2">
					<Shield className="h-4 w-4 text-brand" />
					<div>
						<h2 className="text-sm font-semibold text-ink">
							Equal Employment Opportunity (EEO — Local Only)
						</h2>
						<p className="text-xs text-ink-muted">
							Stored strictly on your device. Never transmitted to external AI providers.
						</p>
					</div>
				</div>
			}
		>
			<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
				<Select
					label="Gender"
					value={eeo.gender}
					options={GENDER_OPTIONS}
					onChange={(e) => onChange({ ...eeo, gender: e.target.value })}
				/>
				<Select
					label="Hispanic or Latino"
					value={eeo.hispanicLatino}
					options={HISPANIC_LATINO_OPTIONS}
					onChange={(e) => onChange({ ...eeo, hispanicLatino: e.target.value })}
				/>
				<Select
					label="Race"
					value={eeo.raceEthnicity}
					options={RACE_OPTIONS}
					onChange={(e) => onChange({ ...eeo, raceEthnicity: e.target.value })}
				/>
				<Select
					label="Sexual Orientation"
					value={eeo.sexualOrientation}
					options={SEXUAL_ORIENTATION_OPTIONS}
					onChange={(e) => onChange({ ...eeo, sexualOrientation: e.target.value })}
				/>
				<Select
					label="Veteran Status"
					value={eeo.veteranStatus}
					options={VETERAN_OPTIONS}
					onChange={(e) => onChange({ ...eeo, veteranStatus: e.target.value })}
				/>
				<Select
					label="Disability Status"
					value={eeo.disabilityStatus}
					options={DISABILITY_OPTIONS}
					onChange={(e) => onChange({ ...eeo, disabilityStatus: e.target.value })}
				/>
			</div>
		</Card>
	);
}

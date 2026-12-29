import { Input } from "../../../components/ui";
import type { EducationEntry } from "../../../core/schema";
import { ReorderableProfileList } from "./ReorderableProfileList";

export interface EducationListProps {
	items: EducationEntry[];
	onChange: (items: EducationEntry[]) => void;
	resetUndoToken?: number;
}

let educationIdSeq = 0;

function createEducationEntry(): EducationEntry {
	educationIdSeq += 1;
	return {
		id: `edu-${Date.now()}-${educationIdSeq}`,
		school: "",
		degree: "",
		fieldOfStudy: "",
		startDate: "",
		endDate: "",
		gpa: "",
	};
}

function renderRemovedEducationLabel(entry: EducationEntry, index: number) {
	const school = entry.school.trim();
	const degree = entry.degree.trim();
	if (degree && school) {
		return (
			<>
				Removed <span className="font-semibold text-ink">{degree}</span> at{" "}
				<span className="font-semibold text-ink">{school}</span>.
			</>
		);
	}
	if (school) {
		return (
			<>
				Removed <span className="font-semibold text-ink">{school}</span>.
			</>
		);
	}
	if (degree) {
		return (
			<>
				Removed <span className="font-semibold text-ink">{degree}</span>.
			</>
		);
	}
	return (
		<>
			Removed <span className="font-semibold text-ink">Education #{index + 1}</span>.
		</>
	);
}

export function EducationList({ items, onChange, resetUndoToken }: EducationListProps) {
	return (
		<ReorderableProfileList
			items={items}
			onChange={onChange}
			resetUndoToken={resetUndoToken}
			title="Education"
			description="Degrees and academic credentials."
			addLabel="Add Education"
			emptyMessage="No education entries yet."
			undoBannerKey="education"
			itemLabelPrefix="Education"
			itemNoun="education"
			createItem={createEducationEntry}
			getItemSummary={(item) => item.school.trim()}
			renderRemovedLabel={renderRemovedEducationLabel}
			renderFields={({ item, onUpdate, registerPrimaryInputRef }) => (
				<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
					<Input
						ref={registerPrimaryInputRef}
						label="School / University"
						value={item.school}
						onChange={(e) => onUpdate({ school: e.target.value })}
						placeholder="State University"
					/>
					<Input
						label="Degree"
						value={item.degree}
						onChange={(e) => onUpdate({ degree: e.target.value })}
						placeholder="PhD / MS / BS"
					/>
					<Input
						label="Field of Study"
						value={item.fieldOfStudy}
						onChange={(e) => onUpdate({ fieldOfStudy: e.target.value })}
						placeholder="Data Science"
					/>
					<div className="grid grid-cols-3 gap-2">
						<Input
							label="Start"
							value={item.startDate}
							onChange={(e) => onUpdate({ startDate: e.target.value })}
							placeholder="2018"
						/>
						<Input
							label="End"
							value={item.endDate}
							onChange={(e) => onUpdate({ endDate: e.target.value })}
							placeholder="2022"
						/>
						<Input
							label="GPA"
							value={item.gpa}
							onChange={(e) => onUpdate({ gpa: e.target.value })}
							placeholder="3.9"
						/>
					</div>
				</div>
			)}
		/>
	);
}

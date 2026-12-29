import { Input, Switch, Textarea } from "../../../components/ui";
import type { ExperienceEntry } from "../../../core/schema";
import { ReorderableProfileList } from "./ReorderableProfileList";

export interface ExperienceListProps {
	items: ExperienceEntry[];
	onChange: (items: ExperienceEntry[]) => void;
	resetUndoToken?: number;
}

let experienceIdSeq = 0;

export function parseRawBullets(value: string): string[] {
	if (value === "") return [];
	return value.split("\n");
}

export function normalizeBullets(bullets: string[]): string[] {
	return bullets.map((line) => line.trim()).filter(Boolean);
}

function areBulletsEqual(a: string[], b: string[]): boolean {
	if (a.length !== b.length) return false;
	return a.every((line, index) => line === b[index]);
}

function formatExperienceSummary(item: ExperienceEntry): string {
	const title = item.title.trim();
	const company = item.company.trim();
	if (title && company) return `${title} at ${company}`;
	return title || company;
}

function createExperienceEntry(): ExperienceEntry {
	experienceIdSeq += 1;
	return {
		id: `exp-${Date.now()}-${experienceIdSeq}`,
		company: "",
		title: "",
		location: "",
		startDate: "",
		endDate: "",
		current: false,
		summary: "",
		bullets: [],
	};
}

function cloneExperienceEntry(item: ExperienceEntry): ExperienceEntry {
	return {
		...item,
		bullets: [...item.bullets],
	};
}

function renderRemovedExperienceLabel(entry: ExperienceEntry, index: number) {
	const title = entry.title.trim();
	const company = entry.company.trim();
	if (title && company) {
		return (
			<>
				Removed <span className="font-semibold text-ink">{title}</span> at{" "}
				<span className="font-semibold text-ink">{company}</span>.
			</>
		);
	}
	if (title) {
		return (
			<>
				Removed <span className="font-semibold text-ink">{title}</span>.
			</>
		);
	}
	if (company) {
		return (
			<>
				Removed role at <span className="font-semibold text-ink">{company}</span>.
			</>
		);
	}
	return (
		<>
			Removed <span className="font-semibold text-ink">Role #{index + 1}</span>.
		</>
	);
}

export function ExperienceList({ items, onChange, resetUndoToken }: ExperienceListProps) {
	return (
		<ReorderableProfileList
			items={items}
			onChange={onChange}
			resetUndoToken={resetUndoToken}
			title="Work Experience"
			description="Used to populate work history sections on ATS forms."
			addLabel="Add Role"
			emptyMessage="No experience entries yet. Add a role or upload a resume in Resume Vault."
			undoBannerKey="experience"
			itemLabelPrefix="Role"
			itemNoun="role"
			createItem={createExperienceEntry}
			cloneItem={cloneExperienceEntry}
			getItemSummary={formatExperienceSummary}
			renderRemovedLabel={renderRemovedExperienceLabel}
			renderFields={({ item, onUpdate, registerPrimaryInputRef }) => (
				<>
					<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
						<Input
							ref={registerPrimaryInputRef}
							label="Job Title"
							value={item.title}
							onChange={(e) => onUpdate({ title: e.target.value })}
							placeholder="Senior Data Analyst"
						/>
						<Input
							label="Company"
							value={item.company}
							onChange={(e) => onUpdate({ company: e.target.value })}
							placeholder="Acme Corp"
						/>
						<Input
							label="Location"
							value={item.location}
							onChange={(e) => onUpdate({ location: e.target.value })}
							placeholder="Remote, US"
						/>
						<div className="grid grid-cols-2 gap-2">
							<Input
								label="Start Date"
								value={item.startDate}
								onChange={(e) => onUpdate({ startDate: e.target.value })}
								placeholder="Jan 2022"
							/>
							<Input
								label="End Date"
								value={item.endDate}
								disabled={item.current}
								onChange={(e) => onUpdate({ endDate: e.target.value })}
								placeholder="Present"
							/>
						</div>
					</div>
					<Switch
						variant="inline"
						label="Currently working here"
						checked={item.current}
						onChange={(checked) =>
							onUpdate({
								current: checked,
								endDate: checked ? "Present" : item.endDate === "Present" ? "" : item.endDate,
							})
						}
					/>
					<Textarea
						label="Summary / Key Highlights (one bullet per line)"
						rows={3}
						value={item.bullets.join("\n")}
						onChange={(e) =>
							onUpdate({
								bullets: parseRawBullets(e.target.value),
							})
						}
						onBlur={() => {
							const normalized = normalizeBullets(item.bullets);
							if (!areBulletsEqual(item.bullets, normalized)) {
								onUpdate({ bullets: normalized });
							}
						}}
						placeholder="Led analytics pipelines..."
					/>
				</>
			)}
		/>
	);
}

import { Plus, Trash2 } from "lucide-react";
import { Button, Card, Input, Switch, Textarea } from "../../../components/ui";
import type { ExperienceEntry } from "../../../core/schema";

export interface ExperienceListProps {
	items: ExperienceEntry[];
	onChange: (items: ExperienceEntry[]) => void;
}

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

export function ExperienceList({ items, onChange }: ExperienceListProps) {
	const handleAdd = () => {
		const next: ExperienceEntry = {
			id: `exp-${Date.now()}`,
			company: "",
			title: "",
			location: "",
			startDate: "",
			endDate: "",
			current: false,
			summary: "",
			bullets: [],
		};
		onChange([...items, next]);
	};

	const handleUpdate = (id: string, patch: Partial<ExperienceEntry>) => {
		onChange(items.map((item) => (item.id === id ? { ...item, ...patch } : item)));
	};

	const handleRemove = (id: string) => {
		onChange(items.filter((item) => item.id !== id));
	};

	return (
		<Card
			header={
				<div className="flex items-center justify-between">
					<div>
						<h2 className="text-sm font-semibold text-ink">Work Experience</h2>
						<p className="text-xs text-ink-muted">
							Used to populate work history sections on ATS forms.
						</p>
					</div>
					<Button
						variant="secondary"
						size="sm"
						leftIcon={<Plus className="h-3.5 w-3.5" />}
						onClick={handleAdd}
					>
						Add Role
					</Button>
				</div>
			}
		>
			{items.length === 0 ? (
				<p className="text-xs text-ink-muted">
					No experience entries yet. Add a role or upload a resume in Resume Vault.
				</p>
			) : (
				<div className="space-y-4">
					{items.map((item, idx) => (
						<div
							key={item.id}
							className="rounded-[var(--radius-md)] border border-border bg-subtle/30 p-3 space-y-3"
						>
							<div className="flex items-center justify-between">
								<span className="text-xs font-semibold text-ink-secondary">Role #{idx + 1}</span>
								<Button
									variant="ghost"
									size="sm"
									aria-label={`Remove role ${idx + 1}`}
									leftIcon={<Trash2 className="h-3.5 w-3.5" />}
									onClick={() => handleRemove(item.id)}
								>
									Remove
								</Button>
							</div>
							<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
								<Input
									label="Job Title"
									value={item.title}
									onChange={(e) => handleUpdate(item.id, { title: e.target.value })}
									placeholder="Senior Data Analyst"
								/>
								<Input
									label="Company"
									value={item.company}
									onChange={(e) => handleUpdate(item.id, { company: e.target.value })}
									placeholder="Acme Corp"
								/>
								<Input
									label="Location"
									value={item.location}
									onChange={(e) => handleUpdate(item.id, { location: e.target.value })}
									placeholder="Remote, US"
								/>
								<div className="grid grid-cols-2 gap-2">
									<Input
										label="Start Date"
										value={item.startDate}
										onChange={(e) => handleUpdate(item.id, { startDate: e.target.value })}
										placeholder="Jan 2022"
									/>
									<Input
										label="End Date"
										value={item.endDate}
										disabled={item.current}
										onChange={(e) => handleUpdate(item.id, { endDate: e.target.value })}
										placeholder="Present"
									/>
								</div>
							</div>
							<Switch
								variant="inline"
								label="Currently working here"
								checked={item.current}
								onChange={(checked) =>
									handleUpdate(item.id, {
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
									handleUpdate(item.id, {
										bullets: parseRawBullets(e.target.value),
									})
								}
								onBlur={() => {
									const normalized = normalizeBullets(item.bullets);
									if (!areBulletsEqual(item.bullets, normalized)) {
										handleUpdate(item.id, { bullets: normalized });
									}
								}}
								placeholder="Led analytics pipelines..."
							/>
						</div>
					))}
				</div>
			)}
		</Card>
	);
}

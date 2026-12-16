import { Plus, Trash2 } from "lucide-react";
import { Button, Card, Input } from "../../../components/ui";
import type { EducationEntry } from "../../../core/schema";

export interface EducationListProps {
	items: EducationEntry[];
	onChange: (items: EducationEntry[]) => void;
}

export function EducationList({ items, onChange }: EducationListProps) {
	const handleAdd = () => {
		const next: EducationEntry = {
			id: `edu-${Date.now()}`,
			school: "",
			degree: "",
			fieldOfStudy: "",
			startDate: "",
			endDate: "",
			gpa: "",
		};
		onChange([...items, next]);
	};

	const handleUpdate = (id: string, patch: Partial<EducationEntry>) => {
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
						<h2 className="text-sm font-semibold text-ink">Education</h2>
						<p className="text-xs text-ink-muted">Degrees and academic credentials.</p>
					</div>
					<Button
						variant="secondary"
						size="sm"
						leftIcon={<Plus className="h-3.5 w-3.5" />}
						onClick={handleAdd}
					>
						Add Education
					</Button>
				</div>
			}
		>
			{items.length === 0 ? (
				<p className="text-xs text-ink-muted">No education entries yet.</p>
			) : (
				<div className="space-y-4">
					{items.map((item, idx) => (
						<div
							key={item.id}
							className="rounded-[var(--radius-md)] border border-border bg-subtle/30 p-3 space-y-3"
						>
							<div className="flex items-center justify-between">
								<span className="text-xs font-semibold text-ink-secondary">
									Education #{idx + 1}
								</span>
								<Button
									variant="ghost"
									size="sm"
									aria-label={
										item.school.trim()
											? `Remove education ${idx + 1}: ${item.school.trim()}`
											: `Remove education ${idx + 1}`
									}
									leftIcon={<Trash2 className="h-3.5 w-3.5" />}
									onClick={() => handleRemove(item.id)}
								>
									Remove
								</Button>
							</div>
							<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
								<Input
									label="School / University"
									value={item.school}
									onChange={(e) => handleUpdate(item.id, { school: e.target.value })}
									placeholder="State University"
								/>
								<Input
									label="Degree"
									value={item.degree}
									onChange={(e) => handleUpdate(item.id, { degree: e.target.value })}
									placeholder="PhD / MS / BS"
								/>
								<Input
									label="Field of Study"
									value={item.fieldOfStudy}
									onChange={(e) => handleUpdate(item.id, { fieldOfStudy: e.target.value })}
									placeholder="Data Science"
								/>
								<div className="grid grid-cols-3 gap-2">
									<Input
										label="Start"
										value={item.startDate}
										onChange={(e) => handleUpdate(item.id, { startDate: e.target.value })}
										placeholder="2018"
									/>
									<Input
										label="End"
										value={item.endDate}
										onChange={(e) => handleUpdate(item.id, { endDate: e.target.value })}
										placeholder="2022"
									/>
									<Input
										label="GPA"
										value={item.gpa}
										onChange={(e) => handleUpdate(item.id, { gpa: e.target.value })}
										placeholder="3.9"
									/>
								</div>
							</div>
						</div>
					))}
				</div>
			)}
		</Card>
	);
}

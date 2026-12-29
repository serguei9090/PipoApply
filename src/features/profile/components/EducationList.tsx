import { ArrowDown, ArrowUp, Info, Plus, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
	Badge,
	Button,
	Card,
	Input,
	LiveStatus,
	getAdjacentIndexAfterRemoval,
	useRemovalFocus,
} from "../../../components/ui";
import type { EducationEntry } from "../../../core/schema";

export interface EducationListProps {
	items: EducationEntry[];
	onChange: (items: EducationEntry[]) => void;
	resetUndoToken?: number;
}

interface RemovedEducationState {
	entry: EducationEntry;
	index: number;
}

type PendingFocusTarget =
	| { kind: "school"; id: string }
	| { kind: "move"; id: string; direction: "up" | "down" };

let educationIdSeq = 0;

function getEducationActionLabel(
	action: "Move up" | "Move down" | "Remove",
	item: EducationEntry,
	index: number,
): string {
	const school = item.school.trim();
	const position = index + 1;
	if (action === "Remove") {
		return school ? `Remove education ${position}: ${school}` : `Remove education ${position}`;
	}
	const direction = action === "Move up" ? "up" : "down";
	return school
		? `Move education ${position} ${direction}: ${school}`
		: `Move education ${position} ${direction}`;
}

export function EducationList({ items, onChange, resetUndoToken }: EducationListProps) {
	const [removedEntry, setRemovedEntry] = useState<RemovedEducationState | null>(null);
	const [liveMessage, setLiveMessage] = useState("");
	const [pendingFocus, setPendingFocus] = useState<PendingFocusTarget | null>(null);
	const lastResetTokenRef = useRef(resetUndoToken);
	const schoolInputRefs = useRef<Map<string, HTMLInputElement>>(new Map());
	const moveButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
	const addButtonRef = useRef<HTMLButtonElement>(null);
	const undoButtonRef = useRef<HTMLButtonElement>(null);
	const { scheduleFocus: scheduleRemovalFocus } = useRemovalFocus();

	useEffect(() => {
		if (resetUndoToken !== lastResetTokenRef.current) {
			lastResetTokenRef.current = resetUndoToken;
			setRemovedEntry(null);
			setLiveMessage("");
		}
	}, [resetUndoToken]);

	useEffect(() => {
		if (!pendingFocus) return;
		if (!items.some((item) => item.id === pendingFocus.id)) return;
		setPendingFocus(null);
		if (pendingFocus.kind === "school") {
			schoolInputRefs.current.get(pendingFocus.id)?.focus();
			return;
		}
		const preferredKey = `${pendingFocus.id}:${pendingFocus.direction}`;
		const fallbackKey = `${pendingFocus.id}:${pendingFocus.direction === "up" ? "down" : "up"}`;
		const preferredBtn = moveButtonRefs.current.get(preferredKey);
		if (preferredBtn && !preferredBtn.disabled) {
			preferredBtn.focus();
			return;
		}
		const fallbackBtn = moveButtonRefs.current.get(fallbackKey);
		if (fallbackBtn && !fallbackBtn.disabled) {
			fallbackBtn.focus();
		}
	}, [items, pendingFocus]);

	const handleAdd = () => {
		educationIdSeq += 1;
		const next: EducationEntry = {
			id: `edu-${Date.now()}-${educationIdSeq}`,
			school: "",
			degree: "",
			fieldOfStudy: "",
			startDate: "",
			endDate: "",
			gpa: "",
		};
		setPendingFocus({ kind: "school", id: next.id });
		onChange([next, ...items]);
		setLiveMessage("Added new education at position 1 (Primary for ATS).");
	};

	const handleUpdate = (id: string, patch: Partial<EducationEntry>) => {
		onChange(items.map((item) => (item.id === id ? { ...item, ...patch } : item)));
	};

	const handleMove = (index: number, direction: "up" | "down") => {
		const targetIndex = direction === "up" ? index - 1 : index + 1;
		if (targetIndex < 0 || targetIndex >= items.length) return;
		const movingItem = items[index];
		const swapItem = items[targetIndex];
		if (!movingItem || !swapItem) return;

		const next = [...items];
		next[index] = swapItem;
		next[targetIndex] = movingItem;

		setPendingFocus({ kind: "move", id: movingItem.id, direction });
		onChange(next);

		const name = movingItem.school.trim() || `Education #${index + 1}`;
		const primarySuffix = targetIndex === 0 ? " (Primary for ATS)" : "";
		setLiveMessage(`Moved ${name} to position ${targetIndex + 1}${primarySuffix}.`);
	};

	const handleRemove = (id: string) => {
		const index = items.findIndex((item) => item.id === id);
		if (index === -1) return;
		const target = items[index];
		if (!target) return;

		const remaining = items.filter((item) => item.id !== id);
		const adjacentIndex = getAdjacentIndexAfterRemoval(index, remaining.length);
		const adjacentId = adjacentIndex !== null ? remaining[adjacentIndex]?.id : undefined;

		setRemovedEntry({ entry: { ...target }, index });
		onChange(remaining);
		scheduleRemovalFocus(() => [
			undoButtonRef,
			adjacentId ? schoolInputRefs.current.get(adjacentId) : null,
			addButtonRef,
		]);

		const name = target.school.trim() || `Education #${index + 1}`;
		setLiveMessage(`Removed ${name}. Use Undo to restore.`);
	};

	const handleUndo = () => {
		if (!removedEntry) return;
		const clampedIndex = Math.max(0, Math.min(removedEntry.index, items.length));
		const next = [...items];
		next.splice(clampedIndex, 0, removedEntry.entry);
		const name = removedEntry.entry.school.trim() || `Education #${clampedIndex + 1}`;
		const restoredId = removedEntry.entry.id;
		setRemovedEntry(null);
		setPendingFocus({ kind: "school", id: restoredId });
		onChange(next);
		setLiveMessage(`Restored ${name} to position ${clampedIndex + 1}.`);
	};

	const handleDismissUndo = () => {
		const removedIndex = removedEntry?.index ?? 0;
		const adjacentIndex = getAdjacentIndexAfterRemoval(removedIndex, items.length);
		const adjacentId = adjacentIndex !== null ? items[adjacentIndex]?.id : undefined;
		setRemovedEntry(null);
		scheduleRemovalFocus(() => [
			adjacentId ? schoolInputRefs.current.get(adjacentId) : null,
			addButtonRef,
		]);
	};

	const renderRemovedBannerLabel = (removed: RemovedEducationState) => {
		const school = removed.entry.school.trim();
		const degree = removed.entry.degree.trim();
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
				Removed <span className="font-semibold text-ink">Education #{removed.index + 1}</span>.
			</>
		);
	};

	return (
		<Card
			header={
				<div className="flex items-center justify-between gap-2">
					<div className="min-w-0">
						<h2 className="text-sm font-semibold text-ink">Education</h2>
						<p className="text-xs text-ink-muted">Degrees and academic credentials.</p>
					</div>
					<Button
						ref={addButtonRef}
						variant="secondary"
						size="sm"
						className="shrink-0"
						leftIcon={<Plus className="h-3.5 w-3.5" />}
						onClick={handleAdd}
					>
						Add Education
					</Button>
				</div>
			}
		>
			<LiveStatus message={liveMessage} politeness="polite" />

			{removedEntry ? (
				<div
					data-undo-banner="education"
					className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-border bg-subtle/60 px-3 py-2 text-xs text-ink-secondary"
				>
					<div className="flex min-w-0 items-center gap-2">
						<Info className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
						<p className="min-w-0">{renderRemovedBannerLabel(removedEntry)}</p>
					</div>
					<div className="flex shrink-0 items-center gap-1">
						<Button
							ref={undoButtonRef}
							variant="ghost"
							size="sm"
							className="text-brand hover:text-brand-hover"
							onClick={handleUndo}
						>
							Undo
						</Button>
						<Button
							variant="ghost"
							size="sm"
							aria-label="Dismiss"
							title="Dismiss"
							className="min-w-8 px-1.5 text-ink-muted hover:text-ink"
							onClick={handleDismissUndo}
						>
							<X className="h-3.5 w-3.5" aria-hidden="true" />
						</Button>
					</div>
				</div>
			) : null}

			{items.length === 0 ? (
				<p className="text-xs text-ink-muted">No education entries yet.</p>
			) : (
				<div className="space-y-4">
					{items.map((item, idx) => (
						<fieldset
							key={item.id}
							className="m-0 min-w-0 rounded-[var(--radius-md)] border border-border bg-subtle/30 p-3"
						>
							<legend className="sr-only">Education #{idx + 1}</legend>
							<div className="space-y-3">
								<div className="flex items-center justify-between gap-2 border-b border-border/70 pb-2">
									<div className="flex min-w-0 flex-wrap items-center gap-2">
										<span aria-hidden="true" className="text-xs font-semibold text-ink-secondary">
											Education #{idx + 1}
										</span>
										{idx === 0 ? <Badge variant="primary">Primary for ATS</Badge> : null}
									</div>
									<div className="flex shrink-0 items-center gap-1">
										<Button
											ref={(el) => {
												const key = `${item.id}:up`;
												if (el) {
													moveButtonRefs.current.set(key, el);
												} else {
													moveButtonRefs.current.delete(key);
												}
											}}
											variant="ghost"
											size="sm"
											disabled={idx === 0}
											aria-label={getEducationActionLabel("Move up", item, idx)}
											title="Move Up"
											className="min-w-8 px-1.5"
											onClick={() => handleMove(idx, "up")}
										>
											<ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
										</Button>
										<Button
											ref={(el) => {
												const key = `${item.id}:down`;
												if (el) {
													moveButtonRefs.current.set(key, el);
												} else {
													moveButtonRefs.current.delete(key);
												}
											}}
											variant="ghost"
											size="sm"
											disabled={idx === items.length - 1}
											aria-label={getEducationActionLabel("Move down", item, idx)}
											title="Move Down"
											className="min-w-8 px-1.5"
											onClick={() => handleMove(idx, "down")}
										>
											<ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
										</Button>
										<Button
											variant="ghost"
											size="sm"
											aria-label={getEducationActionLabel("Remove", item, idx)}
											leftIcon={<Trash2 className="h-3.5 w-3.5" />}
											className="whitespace-nowrap"
											onClick={() => handleRemove(item.id)}
										>
											Remove
										</Button>
									</div>
								</div>
								<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
									<Input
										ref={(el) => {
											if (el) {
												schoolInputRefs.current.set(item.id, el);
											} else {
												schoolInputRefs.current.delete(item.id);
											}
										}}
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
						</fieldset>
					))}
				</div>
			)}
		</Card>
	);
}

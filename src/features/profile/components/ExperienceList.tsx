import { ArrowDown, ArrowUp, Info, Plus, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
	Badge,
	Button,
	Card,
	Input,
	LiveStatus,
	Switch,
	Textarea,
	getAdjacentIndexAfterRemoval,
	useRemovalFocus,
} from "../../../components/ui";
import type { ExperienceEntry } from "../../../core/schema";

export interface ExperienceListProps {
	items: ExperienceEntry[];
	onChange: (items: ExperienceEntry[]) => void;
	resetUndoToken?: number;
}

interface RemovedExperienceState {
	entry: ExperienceEntry;
	index: number;
}

type PendingFocusTarget =
	| { kind: "title"; id: string }
	| { kind: "move"; id: string; direction: "up" | "down" };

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

function getExperienceActionLabel(
	action: "Move up" | "Move down" | "Remove",
	item: ExperienceEntry,
	index: number,
): string {
	const summary = formatExperienceSummary(item);
	const position = index + 1;
	if (action === "Remove") {
		return summary ? `Remove role ${position}: ${summary}` : `Remove role ${position}`;
	}
	const direction = action === "Move up" ? "up" : "down";
	return summary
		? `Move role ${position} ${direction}: ${summary}`
		: `Move role ${position} ${direction}`;
}

export function ExperienceList({ items, onChange, resetUndoToken }: ExperienceListProps) {
	const [removedEntry, setRemovedEntry] = useState<RemovedExperienceState | null>(null);
	const [liveMessage, setLiveMessage] = useState("");
	const [pendingFocus, setPendingFocus] = useState<PendingFocusTarget | null>(null);
	const lastResetTokenRef = useRef(resetUndoToken);
	const titleInputRefs = useRef<Map<string, HTMLInputElement>>(new Map());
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
		if (pendingFocus.kind === "title") {
			titleInputRefs.current.get(pendingFocus.id)?.focus();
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
		experienceIdSeq += 1;
		const next: ExperienceEntry = {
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
		setPendingFocus({ kind: "title", id: next.id });
		onChange([next, ...items]);
		setLiveMessage("Added new role at position 1 (Primary for ATS).");
	};

	const handleUpdate = (id: string, patch: Partial<ExperienceEntry>) => {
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

		const name = formatExperienceSummary(movingItem) || `Role #${index + 1}`;
		const primarySuffix = targetIndex === 0 ? " (Primary for ATS)" : "";
		setLiveMessage(`Moved ${name} to position ${targetIndex + 1}${primarySuffix}.`);
	};

	const handleRemove = (id: string) => {
		const index = items.findIndex((item) => item.id === id);
		if (index === -1) return;
		const target = items[index];
		if (!target) return;

		const snapshot: ExperienceEntry = {
			...target,
			bullets: [...target.bullets],
		};
		const remaining = items.filter((item) => item.id !== id);
		const adjacentIndex = getAdjacentIndexAfterRemoval(index, remaining.length);
		const adjacentId = adjacentIndex !== null ? remaining[adjacentIndex]?.id : undefined;

		setRemovedEntry({ entry: snapshot, index });
		onChange(remaining);
		scheduleRemovalFocus(() => [
			undoButtonRef,
			adjacentId ? titleInputRefs.current.get(adjacentId) : null,
			addButtonRef,
		]);

		const name = formatExperienceSummary(target) || `Role #${index + 1}`;
		setLiveMessage(`Removed ${name}. Use Undo to restore.`);
	};

	const handleUndo = () => {
		if (!removedEntry) return;
		const clampedIndex = Math.max(0, Math.min(removedEntry.index, items.length));
		const next = [...items];
		next.splice(clampedIndex, 0, removedEntry.entry);
		const name = formatExperienceSummary(removedEntry.entry) || `Role #${clampedIndex + 1}`;
		const restoredId = removedEntry.entry.id;
		setRemovedEntry(null);
		setPendingFocus({ kind: "title", id: restoredId });
		onChange(next);
		setLiveMessage(`Restored ${name} to position ${clampedIndex + 1}.`);
	};

	const handleDismissUndo = () => {
		const removedIndex = removedEntry?.index ?? 0;
		const adjacentIndex = getAdjacentIndexAfterRemoval(removedIndex, items.length);
		const adjacentId = adjacentIndex !== null ? items[adjacentIndex]?.id : undefined;
		setRemovedEntry(null);
		scheduleRemovalFocus(() => [
			adjacentId ? titleInputRefs.current.get(adjacentId) : null,
			addButtonRef,
		]);
	};

	const renderRemovedBannerLabel = (removed: RemovedExperienceState) => {
		const title = removed.entry.title.trim();
		const company = removed.entry.company.trim();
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
				Removed <span className="font-semibold text-ink">Role #{removed.index + 1}</span>.
			</>
		);
	};

	return (
		<Card
			header={
				<div className="flex items-center justify-between gap-2">
					<div className="min-w-0">
						<h2 className="text-sm font-semibold text-ink">Work Experience</h2>
						<p className="text-xs text-ink-muted">
							Used to populate work history sections on ATS forms.
						</p>
					</div>
					<Button
						ref={addButtonRef}
						variant="secondary"
						size="sm"
						className="shrink-0"
						leftIcon={<Plus className="h-3.5 w-3.5" />}
						onClick={handleAdd}
					>
						Add Role
					</Button>
				</div>
			}
		>
			<LiveStatus message={liveMessage} politeness="polite" />

			{removedEntry ? (
				<div
					data-undo-banner="experience"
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
				<p className="text-xs text-ink-muted">
					No experience entries yet. Add a role or upload a resume in Resume Vault.
				</p>
			) : (
				<div className="space-y-4">
					{items.map((item, idx) => (
						<fieldset
							key={item.id}
							className="m-0 min-w-0 rounded-[var(--radius-md)] border border-border bg-subtle/30 p-3"
						>
							<legend className="sr-only">Role #{idx + 1}</legend>
							<div className="space-y-3">
								<div className="flex items-center justify-between gap-2 border-b border-border/70 pb-2">
									<div className="flex min-w-0 flex-wrap items-center gap-2">
										<span aria-hidden="true" className="text-xs font-semibold text-ink-secondary">
											Role #{idx + 1}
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
											aria-label={getExperienceActionLabel("Move up", item, idx)}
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
											aria-label={getExperienceActionLabel("Move down", item, idx)}
											title="Move Down"
											className="min-w-8 px-1.5"
											onClick={() => handleMove(idx, "down")}
										>
											<ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
										</Button>
										<Button
											variant="ghost"
											size="sm"
											aria-label={getExperienceActionLabel("Remove", item, idx)}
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
												titleInputRefs.current.set(item.id, el);
											} else {
												titleInputRefs.current.delete(item.id);
											}
										}}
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
						</fieldset>
					))}
				</div>
			)}
		</Card>
	);
}

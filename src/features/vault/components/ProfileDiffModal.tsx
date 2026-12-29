import { ArrowLeft, LoaderCircle } from "lucide-react";
import { type Ref, useEffect, useState } from "react";
import { Badge, Button, Card, Toast } from "../../../components/ui";
import type {
	PersonalFieldKey,
	ProfileDiffResult,
	ProfileDiffSelection,
	SectionDiffSummary,
} from "../utils/profileDiff";

export interface ProfileDiffViewProps {
	variantName: string;
	diff: ProfileDiffResult;
	onApply: (selection: ProfileDiffSelection) => void;
	onKeepCurrent: () => void;
	backLabel?: string;
	subtitle?: string;
	incomingLabel?: string;
	keepCurrentLabel?: string;
	mode?: "add" | "replace";
	saving?: boolean;
	error?: string | null;
	onDismissError?: () => void;
	headingRef?: Ref<HTMLHeadingElement>;
}

const DEFAULT_PREVIEW_LIMIT = 3;

type PreviewColumnKey = "exp-current" | "exp-incoming" | "edu-current" | "edu-incoming";

function SectionPreviewColumn({
	heading,
	items,
	emptyMessage,
	expanded,
	onToggleExpand,
	keyPrefix,
	listTextClassName,
}: {
	heading: string;
	items: string[];
	emptyMessage?: string;
	expanded: boolean;
	onToggleExpand: () => void;
	keyPrefix: string;
	listTextClassName: string;
}) {
	const visibleItems = expanded ? items : items.slice(0, DEFAULT_PREVIEW_LIMIT);
	const hiddenCount = items.length - DEFAULT_PREVIEW_LIMIT;

	return (
		<div className="rounded-[var(--radius-md)] border border-border bg-subtle/30 p-3">
			<span className="block text-[11px] font-medium uppercase tracking-wide text-ink-muted">
				{heading}
			</span>
			{items.length > 0 ? (
				<>
					<ul className={`mt-2 space-y-2 text-sm ${listTextClassName}`}>
						{visibleItems.map((line, i) => (
							<li
								key={`${keyPrefix}-${i}-${line}`}
								className="rounded border border-border/60 bg-surface px-2.5 py-1.5 wrap-break-word"
							>
								{line}
							</li>
						))}
					</ul>
					{hiddenCount > 0 ? (
						<button
							type="button"
							aria-expanded={expanded}
							onClick={onToggleExpand}
							className="mt-2.5 text-sm font-medium text-brand hover:underline cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
						>
							{expanded ? "Show less" : `Show ${hiddenCount} more`}
						</button>
					) : null}
				</>
			) : emptyMessage ? (
				<p className="mt-2 text-sm text-ink-muted">{emptyMessage}</p>
			) : null}
		</div>
	);
}

interface SectionDiffCardProps {
	title: string;
	itemUnit: string;
	replaceLabel: string;
	emptyMessage: string;
	sectionDiff: SectionDiffSummary;
	checked: boolean;
	onCheckedChange: (checked: boolean) => void;
	saving: boolean;
	incomingLabel: string;
	currentExpanded: boolean;
	incomingExpanded: boolean;
	onToggleCurrentExpand: () => void;
	onToggleIncomingExpand: () => void;
	currentKeyPrefix: string;
	incomingKeyPrefix: string;
}

function SectionDiffCard({
	title,
	itemUnit,
	replaceLabel,
	emptyMessage,
	sectionDiff,
	checked,
	onCheckedChange,
	saving,
	incomingLabel,
	currentExpanded,
	incomingExpanded,
	onToggleCurrentExpand,
	onToggleIncomingExpand,
	currentKeyPrefix,
	incomingKeyPrefix,
}: SectionDiffCardProps) {
	return (
		<Card
			header={
				<div className="flex items-center justify-between gap-2">
					<h2 className="text-sm font-semibold text-ink">{title}</h2>
					<Badge variant={sectionDiff.currentCount === 0 ? "success" : "warning"}>
						{sectionDiff.currentCount} → {sectionDiff.incomingCount} {itemUnit}
					</Badge>
				</div>
			}
		>
			<div className="space-y-3">
				<label
					className={`inline-flex items-start gap-3 ${
						saving ? "cursor-not-allowed opacity-75" : "cursor-pointer"
					}`}
				>
					<input
						type="checkbox"
						checked={checked}
						disabled={saving}
						onChange={(e) => {
							if (!saving) onCheckedChange(e.target.checked);
						}}
						className="mt-1 h-4 w-4 shrink-0 accent-[var(--color-brand)] disabled:cursor-not-allowed disabled:opacity-60"
					/>
					<span className="text-sm font-semibold text-ink">{replaceLabel}</span>
				</label>
				<div className="grid grid-cols-1 gap-4 md:grid-cols-2">
					<SectionPreviewColumn
						heading={`Current Profile (${sectionDiff.currentCount})`}
						items={sectionDiff.currentPreview}
						emptyMessage={emptyMessage}
						expanded={currentExpanded}
						onToggleExpand={onToggleCurrentExpand}
						keyPrefix={currentKeyPrefix}
						listTextClassName="text-ink-secondary"
					/>
					<SectionPreviewColumn
						heading={`${incomingLabel} (${sectionDiff.incomingCount})`}
						items={sectionDiff.incomingPreview}
						expanded={incomingExpanded}
						onToggleExpand={onToggleIncomingExpand}
						keyPrefix={incomingKeyPrefix}
						listTextClassName="font-medium text-ink"
					/>
				</div>
			</div>
		</Card>
	);
}

export function ProfileDiffView({
	variantName,
	diff,
	onApply,
	onKeepCurrent,
	backLabel = "Back to Resume Vault",
	subtitle,
	incomingLabel = "New Resume",
	keepCurrentLabel,
	mode = "add",
	saving = false,
	error = null,
	onDismissError,
	headingRef,
}: ProfileDiffViewProps) {
	const resolvedKeepCurrentLabel =
		keepCurrentLabel ??
		(mode === "replace"
			? "Keep Current Profile (Keep Updated File Only)"
			: "Keep Current Profile (Add Variant Only)");
	const [selectedPersonal, setSelectedPersonal] = useState<Set<PersonalFieldKey>>(new Set());
	const [replaceExperience, setReplaceExperience] = useState(false);
	const [replaceEducation, setReplaceEducation] = useState(false);
	const [expandedColumns, setExpandedColumns] = useState<
		Partial<Record<PreviewColumnKey, boolean>>
	>({});

	useEffect(() => {
		const initialKeys = new Set<PersonalFieldKey>(
			diff.personalDiffs.filter((d) => d.kind === "added").map((d) => d.key),
		);
		setSelectedPersonal(initialKeys);
		setReplaceExperience(diff.experienceDiff.hasChanges && diff.experienceDiff.currentCount === 0);
		setReplaceEducation(diff.educationDiff.hasChanges && diff.educationDiff.currentCount === 0);
		setExpandedColumns({});
	}, [diff]);

	const toggleColumnExpanded = (column: PreviewColumnKey) => {
		setExpandedColumns((prev) => ({ ...prev, [column]: !prev[column] }));
	};

	const togglePersonalKey = (key: PersonalFieldKey) => {
		if (saving) return;
		setSelectedPersonal((prev) => {
			const next = new Set(prev);
			if (next.has(key)) {
				next.delete(key);
			} else {
				next.add(key);
			}
			return next;
		});
	};

	const totalSelectable =
		diff.personalDiffs.length +
		(diff.experienceDiff.hasChanges ? 1 : 0) +
		(diff.educationDiff.hasChanges ? 1 : 0);

	const selectedCount =
		selectedPersonal.size + (replaceExperience ? 1 : 0) + (replaceEducation ? 1 : 0);

	const handleToggleAll = () => {
		if (saving) return;
		if (selectedCount === totalSelectable) {
			setSelectedPersonal(new Set());
			setReplaceExperience(false);
			setReplaceEducation(false);
		} else {
			setSelectedPersonal(new Set(diff.personalDiffs.map((d) => d.key)));
			setReplaceExperience(diff.experienceDiff.hasChanges);
			setReplaceEducation(diff.educationDiff.hasChanges);
		}
	};

	const handleKeepCurrent = () => {
		if (saving) return;
		onKeepCurrent();
	};

	const handleApply = () => {
		if (saving || selectedCount === 0) return;
		onApply({
			personalKeys: Array.from(selectedPersonal),
			replaceExperience,
			replaceEducation,
		});
	};

	const applyLabel = saving
		? "Saving..."
		: `Apply Selected Updates${selectedCount > 0 ? ` (${selectedCount})` : ""}`;
	const applySpinner = saving ? (
		<LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
	) : undefined;

	return (
		<div className="space-y-5">
			<div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
				<div className="space-y-1">
					<Button
						variant="ghost"
						size="xs"
						leftIcon={<ArrowLeft className="h-3.5 w-3.5" />}
						disabled={saving}
						onClick={handleKeepCurrent}
						className="-ml-2 text-xs"
					>
						{backLabel}
					</Button>
					<h1
						ref={headingRef}
						tabIndex={headingRef ? -1 : undefined}
						className="text-xl font-semibold text-ink focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
					>
						Review Master Profile Updates
					</h1>
					<p className="text-sm text-ink-secondary">
						{subtitle ?? (
							<>
								<span className="font-medium text-ink">{variantName}</span> was{" "}
								{mode === "replace" ? "updated in" : "added to"} your Resume Vault. Select any
								differences below to apply to your Master Profile.
							</>
						)}
					</p>
				</div>
				<div className="flex flex-wrap items-center gap-2">
					<Button variant="ghost" size="sm" disabled={saving} onClick={handleToggleAll}>
						{selectedCount === totalSelectable ? "Deselect All" : "Select All"}
					</Button>
					<Button variant="secondary" size="sm" disabled={saving} onClick={handleKeepCurrent}>
						Keep Current Profile
					</Button>
					<Button
						variant="primary"
						size="sm"
						leftIcon={applySpinner}
						aria-busy={saving || undefined}
						disabled={saving || selectedCount === 0}
						onClick={handleApply}
					>
						{applyLabel}
					</Button>
				</div>
			</div>

			{error ? <Toast message={error} variant="danger" onDismiss={onDismissError} /> : null}

			{diff.personalDiffs.length > 0 ? (
				<Card
					header={
						<div className="flex items-center justify-between gap-2">
							<h2 className="text-sm font-semibold text-ink">Personal Information</h2>
							<Badge variant="primary">{diff.personalDiffs.length} differences</Badge>
						</div>
					}
				>
					<fieldset className="m-0 min-w-0 border-0 p-0">
						<legend className="sr-only">Personal Information differences</legend>
						<div className="space-y-3">
							{diff.personalDiffs.map((item) => {
								const checked = selectedPersonal.has(item.key);
								return (
									<label
										key={item.key}
										className={`flex items-start gap-3 rounded-[var(--radius-md)] border border-border bg-subtle/30 p-3 ${
											saving ? "cursor-not-allowed opacity-75" : "cursor-pointer hover:bg-subtle/60"
										}`}
									>
										<input
											type="checkbox"
											checked={checked}
											disabled={saving}
											onChange={() => togglePersonalKey(item.key)}
											className="mt-1 h-4 w-4 shrink-0 accent-[var(--color-brand)] disabled:cursor-not-allowed disabled:opacity-60"
										/>
										<div className="min-w-0 flex-1 space-y-2">
											<div className="flex items-center justify-between gap-2">
												<span className="text-sm font-semibold text-ink">{item.label}</span>
												<Badge variant={item.kind === "added" ? "success" : "warning"}>
													{item.kind === "added" ? "New" : "Changed"}
												</Badge>
											</div>
											<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
												<div className="rounded-[var(--radius-sm)] border border-border bg-surface p-2.5">
													<span className="block text-[11px] font-medium uppercase tracking-wide text-ink-muted">
														Current Profile
													</span>
													<p className="mt-1 wrap-break-word text-sm text-ink-secondary">
														{item.currentValue || "—"}
													</p>
												</div>
												<div className="rounded-[var(--radius-sm)] border border-border bg-surface p-2.5">
													<span className="block text-[11px] font-medium uppercase tracking-wide text-ink-muted">
														{incomingLabel}
													</span>
													<p className="mt-1 wrap-break-word text-sm font-medium text-ink">
														{item.incomingValue}
													</p>
												</div>
											</div>
										</div>
									</label>
								);
							})}
						</div>
					</fieldset>
				</Card>
			) : null}

			{diff.experienceDiff.hasChanges ? (
				<SectionDiffCard
					title="Experience Section"
					itemUnit="roles"
					replaceLabel={`Replace Master Profile Experience with parsed roles from ${variantName}`}
					emptyMessage="No roles saved yet."
					sectionDiff={diff.experienceDiff}
					checked={replaceExperience}
					onCheckedChange={setReplaceExperience}
					saving={saving}
					incomingLabel={incomingLabel}
					currentExpanded={Boolean(expandedColumns["exp-current"])}
					incomingExpanded={Boolean(expandedColumns["exp-incoming"])}
					onToggleCurrentExpand={() => toggleColumnExpanded("exp-current")}
					onToggleIncomingExpand={() => toggleColumnExpanded("exp-incoming")}
					currentKeyPrefix="cur-exp"
					incomingKeyPrefix="inc-exp"
				/>
			) : null}

			{diff.educationDiff.hasChanges ? (
				<SectionDiffCard
					title="Education Section"
					itemUnit="entries"
					replaceLabel={`Replace Master Profile Education with parsed entries from ${variantName}`}
					emptyMessage="No education saved yet."
					sectionDiff={diff.educationDiff}
					checked={replaceEducation}
					onCheckedChange={setReplaceEducation}
					saving={saving}
					incomingLabel={incomingLabel}
					currentExpanded={Boolean(expandedColumns["edu-current"])}
					incomingExpanded={Boolean(expandedColumns["edu-incoming"])}
					onToggleCurrentExpand={() => toggleColumnExpanded("edu-current")}
					onToggleIncomingExpand={() => toggleColumnExpanded("edu-incoming")}
					currentKeyPrefix="cur-edu"
					incomingKeyPrefix="inc-edu"
				/>
			) : null}

			<div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
				<Button variant="secondary" size="md" disabled={saving} onClick={handleKeepCurrent}>
					{resolvedKeepCurrentLabel}
				</Button>
				<Button
					variant="primary"
					size="md"
					leftIcon={applySpinner}
					aria-busy={saving || undefined}
					disabled={saving || selectedCount === 0}
					onClick={handleApply}
				>
					{applyLabel}
				</Button>
			</div>
		</div>
	);
}

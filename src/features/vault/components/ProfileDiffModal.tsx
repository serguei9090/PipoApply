import { useEffect, useState } from "react";
import { Badge, Button, Modal } from "../../../components/ui";
import type {
	PersonalFieldKey,
	ProfileDiffResult,
	ProfileDiffSelection,
} from "../utils/profileDiff";

export interface ProfileDiffModalProps {
	open: boolean;
	variantName: string;
	diff: ProfileDiffResult;
	onApply: (selection: ProfileDiffSelection) => void;
	onKeepCurrent: () => void;
}

export function ProfileDiffModal({
	open,
	variantName,
	diff,
	onApply,
	onKeepCurrent,
}: ProfileDiffModalProps) {
	const [selectedPersonal, setSelectedPersonal] = useState<Set<PersonalFieldKey>>(new Set());
	const [replaceExperience, setReplaceExperience] = useState(false);
	const [replaceEducation, setReplaceEducation] = useState(false);

	useEffect(() => {
		if (!open) return;
		// Pre-select newly discovered (previously empty) personal fields; leave overwrites opt-in.
		const initialKeys = new Set<PersonalFieldKey>(
			diff.personalDiffs.filter((d) => d.kind === "added").map((d) => d.key),
		);
		setSelectedPersonal(initialKeys);
		setReplaceExperience(diff.experienceDiff.hasChanges && diff.experienceDiff.currentCount === 0);
		setReplaceEducation(diff.educationDiff.hasChanges && diff.educationDiff.currentCount === 0);
	}, [open, diff]);

	const togglePersonalKey = (key: PersonalFieldKey) => {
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

	const selectedCount =
		selectedPersonal.size + (replaceExperience ? 1 : 0) + (replaceEducation ? 1 : 0);

	const handleApply = () => {
		onApply({
			personalKeys: Array.from(selectedPersonal),
			replaceExperience,
			replaceEducation,
		});
	};

	return (
		<Modal
			open={open}
			title="Review Master Profile Updates"
			onClose={onKeepCurrent}
			footer={
				<div className="flex flex-wrap items-center justify-end gap-2">
					<Button variant="secondary" size="sm" onClick={onKeepCurrent}>
						Keep Current Profile (Add Variant Only)
					</Button>
					<Button variant="primary" size="sm" disabled={selectedCount === 0} onClick={handleApply}>
						Apply Selected Updates{selectedCount > 0 ? ` (${selectedCount})` : ""}
					</Button>
				</div>
			}
		>
			<div className="space-y-4">
				<p className="text-xs text-ink-secondary">
					<span className="font-medium text-ink">{variantName}</span> was added to your Resume
					Vault. Select any differences below to update your Master Profile.
				</p>

				<div className="max-h-[55vh] space-y-4 overflow-y-auto pr-1">
					{diff.personalDiffs.length > 0 ? (
						<div className="space-y-2">
							<div className="flex items-center justify-between">
								<h3 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
									Personal Info
								</h3>
								<Badge variant="primary">{diff.personalDiffs.length} changes</Badge>
							</div>
							<div className="space-y-2">
								{diff.personalDiffs.map((item) => {
									const checked = selectedPersonal.has(item.key);
									return (
										<label
											key={item.key}
											className="flex cursor-pointer items-start gap-2.5 rounded-[var(--radius-md)] border border-border bg-subtle/30 p-2.5 hover:bg-subtle/60"
										>
											<input
												type="checkbox"
												checked={checked}
												onChange={() => togglePersonalKey(item.key)}
												className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-brand)]"
											/>
											<div className="min-w-0 flex-1 space-y-1">
												<div className="flex items-center justify-between gap-2">
													<span className="text-xs font-semibold text-ink">{item.label}</span>
													<Badge variant={item.kind === "added" ? "success" : "warning"}>
														{item.kind === "added" ? "New" : "Changed"}
													</Badge>
												</div>
												<div className="grid grid-cols-2 gap-2 text-xs">
													<div className="min-w-0 rounded bg-surface p-1.5 border border-border/60">
														<span className="block text-[10px] uppercase text-ink-muted">
															Current
														</span>
														<span className="block truncate text-ink-secondary">
															{item.currentValue || "—"}
														</span>
													</div>
													<div className="min-w-0 rounded bg-surface p-1.5 border border-border/60">
														<span className="block text-[10px] uppercase text-ink-muted">
															New Resume
														</span>
														<span className="block truncate font-medium text-ink">
															{item.incomingValue}
														</span>
													</div>
												</div>
											</div>
										</label>
									);
								})}
							</div>
						</div>
					) : null}

					{diff.experienceDiff.hasChanges ? (
						<div className="space-y-2">
							<h3 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
								Experience Section
							</h3>
							<label className="flex cursor-pointer items-start gap-2.5 rounded-[var(--radius-md)] border border-border bg-subtle/30 p-2.5 hover:bg-subtle/60">
								<input
									type="checkbox"
									checked={replaceExperience}
									onChange={(e) => setReplaceExperience(e.target.checked)}
									className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-brand)]"
								/>
								<div className="min-w-0 flex-1 space-y-1.5">
									<div className="flex items-center justify-between gap-2">
										<span className="text-xs font-semibold text-ink">Replace Experience</span>
										<Badge variant={diff.experienceDiff.currentCount === 0 ? "success" : "warning"}>
											{diff.experienceDiff.currentCount} → {diff.experienceDiff.incomingCount} roles
										</Badge>
									</div>
									<div className="grid grid-cols-2 gap-2 text-xs">
										<div className="min-w-0 rounded bg-surface p-1.5 border border-border/60">
											<span className="block text-[10px] uppercase text-ink-muted">Current</span>
											{diff.experienceDiff.currentPreview.length > 0 ? (
												<ul className="mt-0.5 space-y-0.5 text-ink-secondary">
													{diff.experienceDiff.currentPreview.map((line) => (
														<li key={line} className="truncate">
															{line}
														</li>
													))}
												</ul>
											) : (
												<span className="text-ink-muted">None</span>
											)}
										</div>
										<div className="min-w-0 rounded bg-surface p-1.5 border border-border/60">
											<span className="block text-[10px] uppercase text-ink-muted">New Resume</span>
											<ul className="mt-0.5 space-y-0.5 font-medium text-ink">
												{diff.experienceDiff.incomingPreview.map((line) => (
													<li key={line} className="truncate">
														{line}
													</li>
												))}
											</ul>
										</div>
									</div>
								</div>
							</label>
						</div>
					) : null}

					{diff.educationDiff.hasChanges ? (
						<div className="space-y-2">
							<h3 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
								Education Section
							</h3>
							<label className="flex cursor-pointer items-start gap-2.5 rounded-[var(--radius-md)] border border-border bg-subtle/30 p-2.5 hover:bg-subtle/60">
								<input
									type="checkbox"
									checked={replaceEducation}
									onChange={(e) => setReplaceEducation(e.target.checked)}
									className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-brand)]"
								/>
								<div className="min-w-0 flex-1 space-y-1.5">
									<div className="flex items-center justify-between gap-2">
										<span className="text-xs font-semibold text-ink">Replace Education</span>
										<Badge variant={diff.educationDiff.currentCount === 0 ? "success" : "warning"}>
											{diff.educationDiff.currentCount} → {diff.educationDiff.incomingCount} entries
										</Badge>
									</div>
									<div className="grid grid-cols-2 gap-2 text-xs">
										<div className="min-w-0 rounded bg-surface p-1.5 border border-border/60">
											<span className="block text-[10px] uppercase text-ink-muted">Current</span>
											{diff.educationDiff.currentPreview.length > 0 ? (
												<ul className="mt-0.5 space-y-0.5 text-ink-secondary">
													{diff.educationDiff.currentPreview.map((line) => (
														<li key={line} className="truncate">
															{line}
														</li>
													))}
												</ul>
											) : (
												<span className="text-ink-muted">None</span>
											)}
										</div>
										<div className="min-w-0 rounded bg-surface p-1.5 border border-border/60">
											<span className="block text-[10px] uppercase text-ink-muted">New Resume</span>
											<ul className="mt-0.5 space-y-0.5 font-medium text-ink">
												{diff.educationDiff.incomingPreview.map((line) => (
													<li key={line} className="truncate">
														{line}
													</li>
												))}
											</ul>
										</div>
									</div>
								</div>
							</label>
						</div>
					) : null}
				</div>
			</div>
		</Modal>
	);
}

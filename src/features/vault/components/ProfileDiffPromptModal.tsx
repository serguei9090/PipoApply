import { Button, Modal } from "../../../components/ui";
import type { ProfileDiffAction } from "../hooks/useResumeProfileDiffFlow";

export interface ProfileDiffPromptModalProps {
	open: boolean;
	variantName?: string;
	action?: ProfileDiffAction;
	onKeepCurrent: () => void;
	onReviewDifferences: () => void;
}

export function ProfileDiffPromptModal({
	open,
	variantName,
	action = "added",
	onKeepCurrent,
	onReviewDifferences,
}: ProfileDiffPromptModalProps) {
	return (
		<Modal
			open={open}
			title="Update Master Profile?"
			onClose={onKeepCurrent}
			footer={
				<div className="flex flex-wrap items-center justify-end gap-2">
					<Button variant="secondary" size="sm" onClick={onKeepCurrent}>
						No, Keep Current Profile
					</Button>
					<Button variant="primary" size="sm" onClick={onReviewDifferences}>
						Yes, Review Differences
					</Button>
				</div>
			}
		>
			<p className="text-sm text-ink-secondary">
				<span className="font-semibold text-ink">{variantName}</span> was{" "}
				{action === "updated" ? "updated in" : "added to"} your Resume Vault. Differences from your
				current Master Profile were detected — would you like to open the full-page diff view to
				review and select updates?
			</p>
		</Modal>
	);
}

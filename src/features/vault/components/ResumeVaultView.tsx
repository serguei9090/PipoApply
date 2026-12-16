import { FileText } from "lucide-react";
import { useState } from "react";
import { ConfirmDialog, EmptyState, PageHeader } from "../../../components/common";
import { Button, Modal, Switch, Toast, type ToastVariant } from "../../../components/ui";
import type { CandidateProfile, ExtensionSettings, ResumeVariant } from "../../../core/schema";
import { blobVault, localStore } from "../../../core/storage";
import {
	type ProfileDiffResult,
	type ProfileDiffSelection,
	type ProfilePatch,
	applySelectedProfileDiff,
	computeProfileDiff,
} from "../utils/profileDiff";
import { importResumeFile } from "../utils/resumeImport";
import { ProfileDiffView } from "./ProfileDiffModal";
import { ResumeUploadDropzone } from "./ResumeUploadDropzone";
import { VariantCard } from "./VariantCard";

export interface ResumeVaultViewProps {
	profile: CandidateProfile;
	settings?: ExtensionSettings;
	onProfileChange: (next: CandidateProfile) => void;
}

export function ResumeVaultView({ profile, settings, onProfileChange }: ResumeVaultViewProps) {
	const [loading, setLoading] = useState(false);
	const [mergeIntoProfile, setMergeIntoProfile] = useState(true);
	const [enhanceWithAi, setEnhanceWithAi] = useState(false);
	const aiConfigured = Boolean(settings && settings.aiProvider !== "none");
	const [pendingDelete, setPendingDelete] = useState<ResumeVariant | null>(null);
	const [pendingDiff, setPendingDiff] = useState<{
		variantName: string;
		profilePatch: ProfilePatch;
		diff: ProfileDiffResult;
		step: "prompt" | "review";
	} | null>(null);
	const [toast, setToast] = useState<{ message: string; variant: ToastVariant } | null>(null);

	const handleFileSelected = async (file: File) => {
		setLoading(true);
		setToast(null);
		try {
			const parsed = await importResumeFile(file, {
				settings,
				enhanceWithAi,
			});

			const nextProfile: CandidateProfile = {
				...profile,
				variants: [parsed.variant, ...profile.variants],
				activeVariantId: profile.activeVariantId ?? parsed.variant.id,
			};

			if (mergeIntoProfile) {
				const diff = computeProfileDiff(profile, parsed.profilePatch);
				if (diff.isPopulatedProfile && diff.hasChanges) {
					await localStore.setProfile(nextProfile);
					onProfileChange(nextProfile);
					if (parsed.aiWarning) {
						setToast({ message: parsed.aiWarning, variant: "warning" });
					}
					setPendingDiff({
						variantName: parsed.variant.name,
						profilePatch: parsed.profilePatch,
						diff,
						step: "prompt",
					});
					return;
				}

				if (parsed.profilePatch.personal) {
					nextProfile.personal = {
						...nextProfile.personal,
						...Object.fromEntries(
							Object.entries(parsed.profilePatch.personal).filter(([, v]) => Boolean(v)),
						),
					};
				}
				if (
					parsed.profilePatch.experience &&
					parsed.profilePatch.experience.length > 0 &&
					nextProfile.experience.length === 0
				) {
					nextProfile.experience = parsed.profilePatch.experience;
				}
				if (
					parsed.profilePatch.education &&
					parsed.profilePatch.education.length > 0 &&
					nextProfile.education.length === 0
				) {
					nextProfile.education = parsed.profilePatch.education;
				}
			}

			await localStore.setProfile(nextProfile);
			onProfileChange(nextProfile);
			if (parsed.aiWarning) {
				setToast({ message: parsed.aiWarning, variant: "warning" });
			} else {
				setToast({
					message: `Added "${parsed.variant.name}" to Resume Vault.`,
					variant: "success",
				});
			}
		} catch (err) {
			setToast({
				message: err instanceof Error ? err.message : "Failed to parse resume file.",
				variant: "danger",
			});
		} finally {
			setLoading(false);
		}
	};

	const handleSetActive = async (id: string) => {
		const nextProfile: CandidateProfile = { ...profile, activeVariantId: id };
		await localStore.setProfile(nextProfile);
		onProfileChange(nextProfile);
		setToast({ message: "Updated active default resume.", variant: "success" });
	};

	const handleApplyProfileDiff = async (selection: ProfileDiffSelection) => {
		if (!pendingDiff) return;
		const updated = applySelectedProfileDiff(profile, pendingDiff.profilePatch, selection);
		await localStore.setProfile(updated);
		onProfileChange(updated);
		const name = pendingDiff.variantName;
		setPendingDiff(null);
		setToast({
			message: `Added "${name}" and applied selected profile updates.`,
			variant: "success",
		});
	};

	const handleKeepCurrentProfile = () => {
		if (!pendingDiff) return;
		const name = pendingDiff.variantName;
		setPendingDiff(null);
		setToast({
			message: `Added "${name}" to Resume Vault (Master Profile unchanged).`,
			variant: "success",
		});
	};

	const handleAttachCoverLetter = async (variantId: string, file: File) => {
		try {
			const coverKey = `cover-${variantId}`;
			const buffer = await file.arrayBuffer();
			await blobVault.put(coverKey, buffer, {
				fileName: file.name,
				mimeType: file.type || "application/pdf",
			});
			const nextProfile: CandidateProfile = {
				...profile,
				variants: profile.variants.map((v) =>
					v.id === variantId
						? {
								...v,
								coverLetterBlobKey: coverKey,
								coverLetterFileName: file.name,
								coverLetterMimeType: file.type || "application/pdf",
								coverLetterSizeBytes: file.size,
								updatedAt: new Date().toISOString(),
							}
						: v,
				),
			};
			await localStore.setProfile(nextProfile);
			onProfileChange(nextProfile);
			setToast({ message: `Attached cover letter "${file.name}".`, variant: "success" });
		} catch (err) {
			setToast({
				message: err instanceof Error ? err.message : "Failed to attach cover letter.",
				variant: "danger",
			});
		}
	};

	const handleRemoveCoverLetter = async (variantId: string) => {
		const target = profile.variants.find((v) => v.id === variantId);
		if (target?.coverLetterBlobKey) {
			await blobVault.delete(target.coverLetterBlobKey);
		}
		const nextProfile: CandidateProfile = {
			...profile,
			variants: profile.variants.map((v) =>
				v.id === variantId
					? {
							...v,
							coverLetterBlobKey: null,
							coverLetterFileName: "",
							coverLetterSizeBytes: 0,
							updatedAt: new Date().toISOString(),
						}
					: v,
			),
		};
		await localStore.setProfile(nextProfile);
		onProfileChange(nextProfile);
		setToast({ message: "Removed paired cover letter.", variant: "success" });
	};

	const handleConfirmDelete = async () => {
		if (!pendingDelete) return;
		if (pendingDelete.blobKey) {
			await blobVault.delete(pendingDelete.blobKey);
		}
		if (pendingDelete.coverLetterBlobKey) {
			await blobVault.delete(pendingDelete.coverLetterBlobKey);
		}
		const remaining = profile.variants.filter((v) => v.id !== pendingDelete.id);
		const nextActive =
			profile.activeVariantId === pendingDelete.id
				? (remaining[0]?.id ?? null)
				: profile.activeVariantId;
		const nextProfile: CandidateProfile = {
			...profile,
			variants: remaining,
			activeVariantId: nextActive,
		};
		await localStore.setProfile(nextProfile);
		onProfileChange(nextProfile);
		setPendingDelete(null);
		setToast({ message: "Resume variant deleted.", variant: "success" });
	};

	if (pendingDiff?.step === "review") {
		return (
			<ProfileDiffView
				variantName={pendingDiff.variantName}
				diff={pendingDiff.diff}
				onApply={(selection) => void handleApplyProfileDiff(selection)}
				onKeepCurrent={handleKeepCurrentProfile}
			/>
		);
	}

	return (
		<div className="space-y-5">
			<PageHeader
				title="Resume Vault"
				subtitle="Manage role-tailored resumes and attached PDFs saved privately on this device."
			/>

			{toast ? (
				<Toast message={toast.message} variant={toast.variant} onDismiss={() => setToast(null)} />
			) : null}

			<div className="space-y-3">
				<ResumeUploadDropzone
					loading={loading}
					aiConfigured={aiConfigured}
					enhanceWithAi={enhanceWithAi}
					onEnhanceWithAiChange={setEnhanceWithAi}
					onFileSelected={handleFileSelected}
				/>
				<Switch
					variant="card"
					label="Auto-fill empty profile fields from uploaded resume"
					description="Populates missing contact info, experience, and education when importing."
					checked={mergeIntoProfile}
					onChange={setMergeIntoProfile}
				/>
			</div>

			{profile.variants.length === 0 ? (
				<EmptyState
					icon={<FileText className="h-5 w-5" />}
					title="No resume variants yet"
					description="Upload a PDF, DOCX, or Markdown resume above to enable 1-click file attachment on ATS forms."
				/>
			) : (
				<div className="space-y-3">
					{profile.variants.map((variant) => (
						<VariantCard
							key={variant.id}
							variant={variant}
							isActive={profile.activeVariantId === variant.id}
							onSetActive={handleSetActive}
							onDelete={setPendingDelete}
							onAttachCoverLetter={(id, file) => void handleAttachCoverLetter(id, file)}
							onRemoveCoverLetter={(id) => void handleRemoveCoverLetter(id)}
						/>
					))}
				</div>
			)}

			<ConfirmDialog
				open={pendingDelete !== null}
				title="Delete Resume Variant"
				message={`Delete "${pendingDelete?.name ?? ""}" and its ${
					pendingDelete?.mimeType === "application/pdf" ||
					pendingDelete?.fileName.toLowerCase().endsWith(".pdf")
						? "attached PDF file"
						: "attached file"
				}? This cannot be undone.`}
				confirmLabel="Delete"
				onConfirm={handleConfirmDelete}
				onCancel={() => setPendingDelete(null)}
			/>

			<Modal
				open={pendingDiff?.step === "prompt"}
				title="Update Master Profile?"
				onClose={handleKeepCurrentProfile}
				footer={
					<div className="flex flex-wrap items-center justify-end gap-2">
						<Button variant="secondary" size="sm" onClick={handleKeepCurrentProfile}>
							No, Keep Current Profile
						</Button>
						<Button
							variant="primary"
							size="sm"
							onClick={() => setPendingDiff((prev) => (prev ? { ...prev, step: "review" } : null))}
						>
							Yes, Review Differences
						</Button>
					</div>
				}
			>
				<p className="text-sm text-ink-secondary">
					<span className="font-semibold text-ink">{pendingDiff?.variantName}</span> was added to
					your Resume Vault. Differences from your current Master Profile were detected — would you
					like to open the full-page diff view to review and select updates?
				</p>
			</Modal>
		</div>
	);
}

import { FileText } from "lucide-react";
import { useState } from "react";
import { ConfirmDialog, EmptyState, PageHeader } from "../../../components/common";
import { Switch, Toast } from "../../../components/ui";
import type { CandidateProfile, ResumeVariant } from "../../../core/schema";
import { blobVault, localStore } from "../../../core/storage";
import { parseMarkdownResume } from "../utils/markdownParser";
import { parsePdfResume } from "../utils/pdfParser";
import { ResumeUploadDropzone } from "./ResumeUploadDropzone";
import { VariantCard } from "./VariantCard";

export interface ResumeVaultViewProps {
	profile: CandidateProfile;
	onProfileChange: (next: CandidateProfile) => void;
}

export function ResumeVaultView({ profile, onProfileChange }: ResumeVaultViewProps) {
	const [loading, setLoading] = useState(false);
	const [mergeIntoProfile, setMergeIntoProfile] = useState(true);
	const [pendingDelete, setPendingDelete] = useState<ResumeVariant | null>(null);
	const [toast, setToast] = useState<{ message: string; variant: "success" | "danger" } | null>(
		null,
	);

	const handleFileSelected = async (file: File) => {
		setLoading(true);
		setToast(null);
		try {
			const lowerName = file.name.toLowerCase();
			const isPdf = lowerName.endsWith(".pdf") || file.type === "application/pdf";
			const isMd =
				lowerName.endsWith(".md") ||
				lowerName.endsWith(".markdown") ||
				file.type === "text/markdown";

			if (!isPdf && !isMd) {
				setToast({
					message: "Unsupported file type. Upload a .pdf or .md resume.",
					variant: "danger",
				});
				return;
			}

			const variantId = `var-${Date.now()}`;
			let blobKey: string | null = null;
			let parsed: Awaited<ReturnType<typeof parsePdfResume>>;

			if (isPdf) {
				const buffer = await file.arrayBuffer();
				blobKey = `resume:${variantId}`;
				await blobVault.put(blobKey, buffer, { fileName: file.name, mimeType: "application/pdf" });
				parsed = await parsePdfResume(buffer, {
					id: variantId,
					fileName: file.name,
					mimeType: "application/pdf",
					fileSizeBytes: buffer.byteLength,
					blobKey,
				});
			} else {
				const text = await file.text();
				parsed = parseMarkdownResume(text, {
					id: variantId,
					fileName: file.name,
					mimeType: "text/markdown",
					fileSizeBytes: file.size,
					blobKey: null,
				});
			}

			const nextProfile: CandidateProfile = {
				...profile,
				variants: [parsed.variant, ...profile.variants],
				activeVariantId: profile.activeVariantId ?? parsed.variant.id,
			};

			if (mergeIntoProfile) {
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
			setToast({ message: `Added "${parsed.variant.name}" to Resume Vault.`, variant: "success" });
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

	const handleConfirmDelete = async () => {
		if (!pendingDelete) return;
		if (pendingDelete.blobKey) {
			await blobVault.delete(pendingDelete.blobKey);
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

	return (
		<div className="space-y-5">
			<PageHeader
				title="Resume Vault"
				subtitle="Manage role-tailored resumes and attached PDFs stored locally in IndexedDB."
			/>

			{toast ? (
				<Toast message={toast.message} variant={toast.variant} onDismiss={() => setToast(null)} />
			) : null}

			<div className="space-y-3">
				<ResumeUploadDropzone loading={loading} onFileSelected={handleFileSelected} />
				<Switch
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
					description="Upload a PDF or Markdown resume above to enable 1-click PDF attachment on ATS forms."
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
						/>
					))}
				</div>
			)}

			<ConfirmDialog
				open={pendingDelete !== null}
				title="Delete Resume Variant"
				message={`Delete "${pendingDelete?.name ?? ""}" and its stored PDF blob? This cannot be undone.`}
				confirmLabel="Delete"
				onConfirm={handleConfirmDelete}
				onCancel={() => setPendingDelete(null)}
			/>
		</div>
	);
}

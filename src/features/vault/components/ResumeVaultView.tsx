import { Download, FileText } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ConfirmDialog, EmptyState, PageHeader } from "../../../components/common";
import { Button, Modal, Switch, useToast } from "../../../components/ui";
import type { CandidateProfile, ExtensionSettings, ResumeVariant } from "../../../core/schema";
import {
	blobVault,
	hasPdfMagicHeader,
	localStore,
	normalizeSafeDocumentMimeType,
} from "../../../core/storage";
import { triggerBlobDownload } from "../../../core/ui";
import {
	type ProfileDiffResult,
	type ProfileDiffSelection,
	type ProfilePatch,
	applySelectedProfileDiff,
	computeProfileDiff,
} from "../utils/profileDiff";
import {
	type ResumeImportOptions,
	type ResumeImportResult,
	applyProfilePatch,
	importResumeFile,
} from "../utils/resumeImport";
import { ProfileDiffView } from "./ProfileDiffModal";
import { ResumeUploadDropzone } from "./ResumeUploadDropzone";
import { VariantCard } from "./VariantCard";

export interface ResumeVaultViewProps {
	profile: CandidateProfile;
	settings?: ExtensionSettings;
	onProfileChange: (next: CandidateProfile) => void;
}

interface PreviewState {
	variant: ResumeVariant;
	pdfUrl: string | null;
	textContent: string | null;
}

function isPdfVariant(variant: ResumeVariant): boolean {
	return (
		variant.mimeType.toLowerCase() === "application/pdf" ||
		variant.fileName.toLowerCase().endsWith(".pdf")
	);
}

export function ResumeVaultView({ profile, settings, onProfileChange }: ResumeVaultViewProps) {
	const [loading, setLoading] = useState(false);
	const [mergeIntoProfile, setMergeIntoProfile] = useState(true);
	const [enhanceWithAi, setEnhanceWithAi] = useState(false);
	const aiConfigured = Boolean(settings && settings.aiProvider !== "none");
	const [pendingDelete, setPendingDelete] = useState<ResumeVariant | null>(null);
	const [pendingRemoveCoverLetter, setPendingRemoveCoverLetter] = useState<ResumeVariant | null>(
		null,
	);
	const [pendingReplace, setPendingReplace] = useState<{
		variant: ResumeVariant;
		file: File;
	} | null>(null);
	const [replacingId, setReplacingId] = useState<string | null>(null);
	const [preview, setPreview] = useState<PreviewState | null>(null);
	const previewUrlRef = useRef<string | null>(null);
	const previewSeqRef = useRef(0);
	const mountedRef = useRef(true);
	const [pendingDiff, setPendingDiff] = useState<{
		variantName: string;
		action: "added" | "updated";
		profilePatch: ProfilePatch;
		diff: ProfileDiffResult;
		step: "prompt" | "review";
	} | null>(null);
	const { showToast, dismissToast } = useToast();
	const lastToastIdRef = useRef<string>("");

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			previewSeqRef.current += 1;
			if (previewUrlRef.current) {
				URL.revokeObjectURL(previewUrlRef.current);
				previewUrlRef.current = null;
			}
		};
	}, []);

	const closePreview = () => {
		previewSeqRef.current += 1;
		if (previewUrlRef.current) {
			URL.revokeObjectURL(previewUrlRef.current);
			previewUrlRef.current = null;
		}
		setPreview(null);
	};

	const runResumeImport = async ({
		file,
		importOptions,
		buildProfileWithVariant,
		action,
		successMessage,
		fallbackErrorMessage,
	}: {
		file: File;
		importOptions?: Omit<ResumeImportOptions, "settings" | "enhanceWithAi">;
		buildProfileWithVariant: (parsed: ResumeImportResult) => {
			nextProfile: CandidateProfile;
			variantName: string;
		};
		action: "added" | "updated";
		successMessage: (variantName: string) => string;
		fallbackErrorMessage: string;
	}) => {
		setLoading(true);
		if (lastToastIdRef.current) {
			dismissToast(lastToastIdRef.current);
			lastToastIdRef.current = "";
		}
		try {
			const parsed = await importResumeFile(file, {
				settings,
				enhanceWithAi,
				...importOptions,
			});

			const built = buildProfileWithVariant(parsed);
			let nextProfile = built.nextProfile;

			if (mergeIntoProfile) {
				const diff = computeProfileDiff(profile, parsed.profilePatch);
				if (diff.isPopulatedProfile && diff.hasChanges) {
					await localStore.setProfile(nextProfile);
					onProfileChange(nextProfile);
					if (parsed.aiWarning) {
						lastToastIdRef.current = showToast({ message: parsed.aiWarning, variant: "warning" });
					}
					setPendingDiff({
						variantName: built.variantName,
						action,
						profilePatch: parsed.profilePatch,
						diff,
						step: "prompt",
					});
					return;
				}

				nextProfile = applyProfilePatch(nextProfile, parsed.profilePatch, {
					overwriteEmptyOnly: true,
				});
			}

			await localStore.setProfile(nextProfile);
			onProfileChange(nextProfile);
			if (parsed.aiWarning) {
				lastToastIdRef.current = showToast({ message: parsed.aiWarning, variant: "warning" });
			} else {
				lastToastIdRef.current = showToast({
					message: successMessage(built.variantName),
					variant: "success",
				});
			}
		} catch (err) {
			lastToastIdRef.current = showToast({
				message: err instanceof Error ? err.message : fallbackErrorMessage,
				variant: "danger",
			});
		} finally {
			setLoading(false);
		}
	};

	const handleFileSelected = async (file: File) => {
		await runResumeImport({
			file,
			buildProfileWithVariant: (parsed) => ({
				nextProfile: {
					...profile,
					variants: [parsed.variant, ...profile.variants],
					activeVariantId: profile.activeVariantId ?? parsed.variant.id,
				},
				variantName: parsed.variant.name,
			}),
			action: "added",
			successMessage: (variantName) => `Added "${variantName}" to Resume Vault.`,
			fallbackErrorMessage: "Failed to parse resume file.",
		});
	};

	const handleRenameVariant = async (variantId: string, nextName: string) => {
		const trimmed = nextName.trim();
		if (!trimmed) {
			lastToastIdRef.current = showToast({
				message: "Resume name cannot be empty.",
				variant: "danger",
			});
			return;
		}
		const target = profile.variants.find((v) => v.id === variantId);
		if (!target || target.name === trimmed) return;

		const nextProfile: CandidateProfile = {
			...profile,
			variants: profile.variants.map((v) =>
				v.id === variantId ? { ...v, name: trimmed, updatedAt: new Date().toISOString() } : v,
			),
		};
		try {
			await localStore.setProfile(nextProfile);
			onProfileChange(nextProfile);
			lastToastIdRef.current = showToast({
				message: `Renamed resume to "${trimmed}".`,
				variant: "success",
			});
		} catch (err) {
			lastToastIdRef.current = showToast({
				message: err instanceof Error ? err.message : "Failed to rename resume.",
				variant: "danger",
			});
		}
	};

	const handleDownloadVariant = async (variant: ResumeVariant) => {
		if (!variant.blobKey) {
			lastToastIdRef.current = showToast({
				message: "No saved file is available to download.",
				variant: "danger",
			});
			return;
		}
		try {
			const record = await blobVault.get(variant.blobKey);
			if (!record) {
				lastToastIdRef.current = showToast({
					message: "Saved file could not be found on this device.",
					variant: "danger",
				});
				return;
			}
			const safeMimeType =
				normalizeSafeDocumentMimeType(record.mimeType) ?? "application/octet-stream";
			const blob = new Blob([record.data], {
				type: safeMimeType,
			});
			triggerBlobDownload(blob, record.fileName || variant.fileName || `${variant.name}.pdf`);
		} catch (err) {
			lastToastIdRef.current = showToast({
				message: err instanceof Error ? err.message : "Failed to download resume file.",
				variant: "danger",
			});
		}
	};

	const handlePreviewVariant = async (variant: ResumeVariant) => {
		const seq = ++previewSeqRef.current;
		if (previewUrlRef.current) {
			URL.revokeObjectURL(previewUrlRef.current);
			previewUrlRef.current = null;
		}

		if (isPdfVariant(variant) && variant.blobKey) {
			try {
				const record = await blobVault.get(variant.blobKey);
				if (!mountedRef.current || seq !== previewSeqRef.current) return;
				if (record) {
					const isAllowedPdfMime =
						record.mimeType.trim() === "" ||
						normalizeSafeDocumentMimeType(record.mimeType) === "application/pdf";
					if (!isAllowedPdfMime || !hasPdfMagicHeader(record.data)) {
						lastToastIdRef.current = showToast({
							message: "Saved file is not a valid PDF document. Showing extracted text instead.",
							variant: "warning",
						});
						setPreview({ variant, pdfUrl: null, textContent: variant.rawText });
						return;
					}
					const blob = new Blob([record.data], {
						type: "application/pdf",
					});
					const url = URL.createObjectURL(blob);
					previewUrlRef.current = url;
					setPreview({ variant, pdfUrl: url, textContent: null });
					return;
				}
				lastToastIdRef.current = showToast({
					message: "Saved file could not be found on this device. Showing extracted text instead.",
					variant: "danger",
				});
				setPreview({ variant, pdfUrl: null, textContent: variant.rawText });
				return;
			} catch (err) {
				if (!mountedRef.current || seq !== previewSeqRef.current) return;
				lastToastIdRef.current = showToast({
					message: err instanceof Error ? err.message : "Failed to load saved resume file.",
					variant: "danger",
				});
				setPreview({ variant, pdfUrl: null, textContent: variant.rawText });
				return;
			}
		}

		setPreview({ variant, pdfUrl: null, textContent: variant.rawText });
	};

	const handleConfirmReplace = async () => {
		if (!pendingReplace) return;
		const { variant: target, file } = pendingReplace;
		setPendingReplace(null);
		setReplacingId(target.id);
		try {
			await runResumeImport({
				file,
				importOptions: {
					existingVariantId: target.id,
					existingBlobKey: target.blobKey ?? undefined,
					existingCreatedAt: target.createdAt,
				},
				buildProfileWithVariant: (parsed) => {
					const replacedVariant: ResumeVariant = {
						...parsed.variant,
						id: target.id,
						name: target.name,
						createdAt: target.createdAt,
						coverLetterBlobKey: target.coverLetterBlobKey,
						coverLetterFileName: target.coverLetterFileName,
						coverLetterMimeType: target.coverLetterMimeType,
						coverLetterSizeBytes: target.coverLetterSizeBytes,
					};
					return {
						nextProfile: {
							...profile,
							variants: profile.variants.map((v) => (v.id === target.id ? replacedVariant : v)),
						},
						variantName: replacedVariant.name,
					};
				},
				action: "updated",
				successMessage: (variantName) => `Replaced file for "${variantName}".`,
				fallbackErrorMessage: "Failed to replace resume file.",
			});
		} finally {
			setReplacingId(null);
		}
	};

	const handleSetActive = async (id: string) => {
		const nextProfile: CandidateProfile = { ...profile, activeVariantId: id };
		try {
			await localStore.setProfile(nextProfile);
			onProfileChange(nextProfile);
			lastToastIdRef.current = showToast({
				message: "Updated active default resume.",
				variant: "success",
			});
		} catch (err) {
			lastToastIdRef.current = showToast({
				message: err instanceof Error ? err.message : "Failed to update active default resume.",
				variant: "danger",
			});
		}
	};

	const handleApplyProfileDiff = async (selection: ProfileDiffSelection) => {
		if (!pendingDiff) return;
		const updated = applySelectedProfileDiff(profile, pendingDiff.profilePatch, selection);
		try {
			await localStore.setProfile(updated);
			onProfileChange(updated);
			const name = pendingDiff.variantName;
			const verb = pendingDiff.action === "updated" ? "Updated" : "Added";
			setPendingDiff(null);
			lastToastIdRef.current = showToast({
				message: `${verb} "${name}" and applied selected profile updates.`,
				variant: "success",
			});
		} catch (err) {
			lastToastIdRef.current = showToast({
				message: err instanceof Error ? err.message : "Failed to apply profile updates.",
				variant: "danger",
			});
		}
	};

	const handleKeepCurrentProfile = () => {
		if (!pendingDiff) return;
		const name = pendingDiff.variantName;
		const verb = pendingDiff.action === "updated" ? "Updated" : "Added";
		setPendingDiff(null);
		lastToastIdRef.current = showToast({
			message: `${verb} "${name}" in Resume Vault (Master Profile unchanged).`,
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
			lastToastIdRef.current = showToast({
				message: `Attached cover letter "${file.name}".`,
				variant: "success",
			});
		} catch (err) {
			lastToastIdRef.current = showToast({
				message: err instanceof Error ? err.message : "Failed to attach cover letter.",
				variant: "danger",
			});
		}
	};

	const handleConfirmRemoveCoverLetter = async () => {
		if (!pendingRemoveCoverLetter) return;
		const target = pendingRemoveCoverLetter;
		try {
			if (target.coverLetterBlobKey) {
				await blobVault.delete(target.coverLetterBlobKey);
			}
			const nextProfile: CandidateProfile = {
				...profile,
				variants: profile.variants.map((v) =>
					v.id === target.id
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
			lastToastIdRef.current = showToast({
				message: "Removed paired cover letter.",
				variant: "success",
			});
		} catch (err) {
			lastToastIdRef.current = showToast({
				message: err instanceof Error ? err.message : "Failed to remove paired cover letter.",
				variant: "danger",
			});
		} finally {
			setPendingRemoveCoverLetter(null);
		}
	};

	const handleConfirmDelete = async () => {
		if (!pendingDelete) return;
		const target = pendingDelete;
		try {
			if (target.blobKey) {
				await blobVault.delete(target.blobKey);
			}
			if (target.coverLetterBlobKey) {
				await blobVault.delete(target.coverLetterBlobKey);
			}
			const remaining = profile.variants.filter((v) => v.id !== target.id);
			const nextActive =
				profile.activeVariantId === target.id
					? (remaining[0]?.id ?? null)
					: profile.activeVariantId;
			const nextProfile: CandidateProfile = {
				...profile,
				variants: remaining,
				activeVariantId: nextActive,
			};
			await localStore.setProfile(nextProfile);
			if (preview?.variant.id === target.id) {
				closePreview();
			} else {
				previewSeqRef.current += 1;
			}
			onProfileChange(nextProfile);
			lastToastIdRef.current = showToast({
				message: "Resume variant deleted.",
				variant: "success",
			});
		} catch (err) {
			lastToastIdRef.current = showToast({
				message: err instanceof Error ? err.message : "Failed to delete resume variant.",
				variant: "danger",
			});
		} finally {
			setPendingDelete(null);
		}
	};

	if (pendingDiff?.step === "review") {
		return (
			<div className="space-y-4">
				<ProfileDiffView
					variantName={pendingDiff.variantName}
					diff={pendingDiff.diff}
					mode={pendingDiff.action === "updated" ? "replace" : "add"}
					onApply={(selection) => void handleApplyProfileDiff(selection)}
					onKeepCurrent={handleKeepCurrentProfile}
				/>
			</div>
		);
	}

	return (
		<div className="space-y-5">
			<PageHeader
				title="Resume Vault"
				subtitle="Manage role-tailored resumes and attached PDFs saved privately on this device."
			/>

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
							isReplacing={replacingId === variant.id}
							onSetActive={(id) => void handleSetActive(id)}
							onDelete={setPendingDelete}
							onPreview={(v) => void handlePreviewVariant(v)}
							onDownload={(v) => void handleDownloadVariant(v)}
							onRename={(id, nextName) => void handleRenameVariant(id, nextName)}
							onReplaceFile={(v, file) => setPendingReplace({ variant: v, file })}
							onAttachCoverLetter={(id, file) => void handleAttachCoverLetter(id, file)}
							onRemoveCoverLetter={() => setPendingRemoveCoverLetter(variant)}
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
				onConfirm={() => void handleConfirmDelete()}
				onCancel={() => setPendingDelete(null)}
			/>

			<ConfirmDialog
				open={pendingRemoveCoverLetter !== null}
				title="Remove Cover Letter"
				message={`Remove "${pendingRemoveCoverLetter?.coverLetterFileName ?? ""}" from "${pendingRemoveCoverLetter?.name ?? ""}"? This cannot be undone.`}
				confirmLabel="Remove"
				onConfirm={() => void handleConfirmRemoveCoverLetter()}
				onCancel={() => setPendingRemoveCoverLetter(null)}
			/>

			<ConfirmDialog
				open={pendingReplace !== null}
				title="Replace Resume File"
				message={`Replace the file for "${pendingReplace?.variant.name ?? ""}" with "${pendingReplace?.file.name ?? ""}"? Your resume name, paired cover letter, and Application History links will be preserved.`}
				confirmLabel="Replace File"
				danger={false}
				onConfirm={() => void handleConfirmReplace()}
				onCancel={() => setPendingReplace(null)}
			/>

			<Modal
				open={preview !== null}
				title={preview ? `Preview: ${preview.variant.name}` : "Resume Preview"}
				size="lg"
				onClose={closePreview}
				footer={
					<div className="flex flex-wrap items-center justify-end gap-2">
						{preview?.variant.blobKey ? (
							<Button
								variant="secondary"
								size="sm"
								leftIcon={<Download className="h-3.5 w-3.5" />}
								onClick={() => void handleDownloadVariant(preview.variant)}
							>
								Download
							</Button>
						) : null}
						<Button variant="primary" size="sm" onClick={closePreview}>
							Close
						</Button>
					</div>
				}
			>
				{preview?.pdfUrl ? (
					<iframe
						title={`Preview of ${preview.variant.name}`}
						src={preview.pdfUrl}
						className="h-[65vh] w-full rounded-[var(--radius-md)] border border-border bg-subtle/20"
					/>
				) : preview?.textContent && preview.textContent.trim().length > 0 ? (
					<pre className="max-h-[65vh] overflow-auto whitespace-pre-wrap rounded-[var(--radius-md)] border border-border bg-subtle/40 p-3 font-mono text-xs text-ink">
						{preview.textContent}
					</pre>
				) : (
					<p className="text-sm text-ink-secondary">
						No preview text is available for this resume file.
					</p>
				)}
			</Modal>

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
					<span className="font-semibold text-ink">{pendingDiff?.variantName}</span> was{" "}
					{pendingDiff?.action === "updated" ? "updated in" : "added to"} your Resume Vault.
					Differences from your current Master Profile were detected — would you like to open the
					full-page diff view to review and select updates?
				</p>
			</Modal>
		</div>
	);
}

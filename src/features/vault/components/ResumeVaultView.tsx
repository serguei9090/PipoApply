import { Download, FileText } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ConfirmDialog, EmptyState, PageHeader } from "../../../components/common";
import {
	Button,
	Modal,
	Switch,
	Toast,
	type ToastVariant,
	getAdjacentIndexAfterRemoval,
} from "../../../components/ui";
import type { CandidateProfile, ExtensionSettings, ResumeVariant } from "../../../core/schema";
import {
	type ResumeBlobRecord,
	assertWithinSizeLimit,
	blobVault,
	hasPdfMagicHeader,
	localStore,
	normalizeSafeDocumentMimeType,
} from "../../../core/storage";
import { triggerBlobDownload } from "../../../core/ui";
import { useResumeProfileDiffFlow } from "../hooks/useResumeProfileDiffFlow";
import { computeProfileDiff } from "../utils/profileDiff";
import {
	type ResumeImportOptions,
	type ResumeImportResult,
	applyProfilePatch,
	importResumeFile,
} from "../utils/resumeImport";
import { ProfileDiffView } from "./ProfileDiffModal";
import { ProfileDiffPromptModal } from "./ProfileDiffPromptModal";
import { ResumeUploadDropzone } from "./ResumeUploadDropzone";
import { VariantCard } from "./VariantCard";

export interface ResumeVaultViewProps {
	profile: CandidateProfile;
	settings?: ExtensionSettings;
	onProfileChange: (next: CandidateProfile) => void;
}

interface PreviewState {
	kind: "resume" | "cover-letter";
	variant: ResumeVariant;
	title: string;
	pdfUrl: string | null;
	textContent: string | null;
	fallbackMessage?: string;
}

const COVER_LETTER_EXTENSION_MIME: Readonly<Record<string, string>> = {
	".pdf": "application/pdf",
	".doc": "application/msword",
	".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	".txt": "text/plain",
	".md": "text/markdown",
};

function getCoverLetterExtension(fileName: string): string | null {
	const lower = fileName.trim().toLowerCase();
	for (const ext of Object.keys(COVER_LETTER_EXTENSION_MIME)) {
		if (lower.endsWith(ext)) return ext;
	}
	return null;
}

function resolveCoverLetterMimeType(file: File, ext: string): string {
	const rawMime = file.type.split(";")[0]?.trim().toLowerCase() ?? "";
	if (rawMime === "application/msword") {
		return "application/msword";
	}
	const normalized = normalizeSafeDocumentMimeType(file.type);
	if (normalized) {
		return normalized;
	}
	return COVER_LETTER_EXTENSION_MIME[ext] ?? "application/octet-stream";
}

function isPdfVariant(variant: ResumeVariant): boolean {
	return (
		variant.mimeType.toLowerCase() === "application/pdf" ||
		variant.fileName.toLowerCase().endsWith(".pdf")
	);
}

function resetPreviewLifecycle(
	previewSeqRef: { current: number },
	previewUrlRef: { current: string | null },
): number {
	previewSeqRef.current += 1;
	if (previewUrlRef.current) {
		URL.revokeObjectURL(previewUrlRef.current);
		previewUrlRef.current = null;
	}
	return previewSeqRef.current;
}

type VaultMutationKind =
	| "delete-variant"
	| "remove-cover-letter"
	| "replace-resume"
	| "replace-cover-letter"
	| "attach-cover-letter";

interface ActiveVaultMutation {
	kind: VaultMutationKind;
	variantId: string;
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
	const [pendingReplaceCoverLetter, setPendingReplaceCoverLetter] = useState<{
		variant: ResumeVariant;
		file: File;
	} | null>(null);
	const [activeMutation, setActiveMutation] = useState<ActiveVaultMutation | null>(null);
	const mutationInFlightRef = useRef(false);
	const [preview, setPreview] = useState<PreviewState | null>(null);
	const previewUrlRef = useRef<string | null>(null);
	const previewSeqRef = useRef(0);
	const mountedRef = useRef(true);
	const uploadButtonRef = useRef<HTMLButtonElement>(null);
	const variantMoreButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
	const deleteVariantFallbackRef = useRef<HTMLElement | null>(null);
	const removeCoverLetterFallbackRef = useRef<HTMLElement | null>(null);
	const [toast, setToast] = useState<{ message: string; variant: ToastVariant } | null>(null);
	const {
		pendingDiff,
		saving: savingProfileDiff,
		applyError: profileDiffError,
		clearApplyError: clearProfileDiffError,
		openPrompt: openProfileDiffPrompt,
		startReview: startProfileDiffReview,
		handleApplyProfileDiff,
		handleKeepCurrentProfile,
	} = useResumeProfileDiffFlow({
		profile,
		onProfileChange,
		onToast: setToast,
		applyErrorFallback: "Failed to apply profile updates.",
	});

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			resetPreviewLifecycle(previewSeqRef, previewUrlRef);
		};
	}, []);

	const closePreview = () => {
		resetPreviewLifecycle(previewSeqRef, previewUrlRef);
		setPreview(null);
	};

	const downloadStoredBlob = async ({
		blobKey,
		fallbackFileName,
		missingKeyMessage,
		missingRecordMessage,
		errorFallbackMessage,
	}: {
		blobKey: string | null | undefined;
		fallbackFileName: string;
		missingKeyMessage: string;
		missingRecordMessage: string;
		errorFallbackMessage: string;
	}) => {
		if (!blobKey) {
			setToast({ message: missingKeyMessage, variant: "danger" });
			return;
		}
		try {
			const record = await blobVault.get(blobKey);
			if (!record) {
				setToast({
					message: missingRecordMessage,
					variant: "danger",
				});
				return;
			}
			const safeMimeType =
				normalizeSafeDocumentMimeType(record.mimeType) ?? "application/octet-stream";
			const blob = new Blob([record.data], {
				type: safeMimeType,
			});
			triggerBlobDownload(blob, record.fileName || fallbackFileName);
		} catch (err) {
			setToast({
				message: err instanceof Error ? err.message : errorFallbackMessage,
				variant: "danger",
			});
		}
	};

	const openPdfPreview = ({
		record,
		kind,
		variant,
		title,
		invalidPdfToastMessage,
		invalidFallbackPreview,
	}: {
		record: ResumeBlobRecord;
		kind: PreviewState["kind"];
		variant: ResumeVariant;
		title: string;
		invalidPdfToastMessage: string;
		invalidFallbackPreview: PreviewState;
	}) => {
		const isAllowedPdfMime =
			record.mimeType.trim() === "" ||
			normalizeSafeDocumentMimeType(record.mimeType) === "application/pdf";
		if (!isAllowedPdfMime || !hasPdfMagicHeader(record.data)) {
			setToast({
				message: invalidPdfToastMessage,
				variant: "warning",
			});
			setPreview(invalidFallbackPreview);
			return;
		}
		const blob = new Blob([record.data], {
			type: "application/pdf",
		});
		const url = URL.createObjectURL(blob);
		previewUrlRef.current = url;
		setPreview({
			kind,
			variant,
			title,
			pdfUrl: url,
			textContent: null,
		});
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
		setToast(null);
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
						setToast({ message: parsed.aiWarning, variant: "warning" });
					}
					openProfileDiffPrompt({
						variantName: built.variantName,
						action,
						profilePatch: parsed.profilePatch,
						diff,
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
				setToast({ message: parsed.aiWarning, variant: "warning" });
			} else {
				setToast({
					message: successMessage(built.variantName),
					variant: "success",
				});
			}
		} catch (err) {
			setToast({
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
			setToast({ message: "Resume name cannot be empty.", variant: "danger" });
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
			setToast({ message: `Renamed resume to "${trimmed}".`, variant: "success" });
		} catch (err) {
			setToast({
				message: err instanceof Error ? err.message : "Failed to rename resume.",
				variant: "danger",
			});
		}
	};

	const handleDownloadVariant = async (variant: ResumeVariant) => {
		await downloadStoredBlob({
			blobKey: variant.blobKey,
			fallbackFileName: variant.fileName || `${variant.name}.pdf`,
			missingKeyMessage: "No saved file is available to download.",
			missingRecordMessage: "Saved file could not be found on this device.",
			errorFallbackMessage: "Failed to download resume file.",
		});
	};

	const handlePreviewVariant = async (variant: ResumeVariant) => {
		const seq = resetPreviewLifecycle(previewSeqRef, previewUrlRef);

		if (isPdfVariant(variant) && variant.blobKey) {
			try {
				const record = await blobVault.get(variant.blobKey);
				if (!mountedRef.current || seq !== previewSeqRef.current) return;
				if (record) {
					openPdfPreview({
						record,
						kind: "resume",
						variant,
						title: variant.name,
						invalidPdfToastMessage:
							"Saved file is not a valid PDF document. Showing extracted text instead.",
						invalidFallbackPreview: {
							kind: "resume",
							variant,
							title: variant.name,
							pdfUrl: null,
							textContent: variant.rawText,
						},
					});
					return;
				}
				setToast({
					message: "Saved file could not be found on this device. Showing extracted text instead.",
					variant: "danger",
				});
				setPreview({
					kind: "resume",
					variant,
					title: variant.name,
					pdfUrl: null,
					textContent: variant.rawText,
				});
				return;
			} catch (err) {
				if (!mountedRef.current || seq !== previewSeqRef.current) return;
				setToast({
					message: err instanceof Error ? err.message : "Failed to load saved resume file.",
					variant: "danger",
				});
				setPreview({
					kind: "resume",
					variant,
					title: variant.name,
					pdfUrl: null,
					textContent: variant.rawText,
				});
				return;
			}
		}

		setPreview({
			kind: "resume",
			variant,
			title: variant.name,
			pdfUrl: null,
			textContent: variant.rawText,
		});
	};

	const handleDownloadCoverLetter = async (variant: ResumeVariant) => {
		await downloadStoredBlob({
			blobKey: variant.coverLetterBlobKey,
			fallbackFileName: variant.coverLetterFileName || `${variant.name}-cover-letter`,
			missingKeyMessage: "No saved cover letter is available to download.",
			missingRecordMessage: "Saved cover letter could not be found on this device.",
			errorFallbackMessage: "Failed to download cover letter.",
		});
	};

	const handlePreviewCoverLetter = async (variant: ResumeVariant) => {
		const seq = resetPreviewLifecycle(previewSeqRef, previewUrlRef);

		if (!variant.coverLetterBlobKey) {
			setToast({ message: "No saved cover letter is available to preview.", variant: "danger" });
			return;
		}

		try {
			const record = await blobVault.get(variant.coverLetterBlobKey);
			if (!mountedRef.current || seq !== previewSeqRef.current) return;
			if (!record) {
				setToast({
					message: "Saved cover letter could not be found on this device.",
					variant: "danger",
				});
				return;
			}

			const displayName =
				variant.coverLetterFileName || record.fileName || `${variant.name} Cover Letter`;
			const lowerName = displayName.toLowerCase();
			const baseMime = (record.mimeType || variant.coverLetterMimeType || "")
				.split(";")[0]
				?.trim()
				.toLowerCase();
			const isPdf = baseMime === "application/pdf" || lowerName.endsWith(".pdf");
			const isText =
				baseMime === "text/plain" ||
				baseMime === "text/markdown" ||
				lowerName.endsWith(".txt") ||
				lowerName.endsWith(".md");

			if (isPdf) {
				openPdfPreview({
					record,
					kind: "cover-letter",
					variant,
					title: displayName,
					invalidPdfToastMessage: "Saved cover letter is not a valid PDF document.",
					invalidFallbackPreview: {
						kind: "cover-letter",
						variant,
						title: displayName,
						pdfUrl: null,
						textContent: null,
						fallbackMessage:
							"This cover letter cannot be previewed inline as a PDF. Use Download to open the saved file.",
					},
				});
				return;
			}

			if (isText) {
				const decoded = new TextDecoder().decode(record.data);
				setPreview({
					kind: "cover-letter",
					variant,
					title: displayName,
					pdfUrl: null,
					textContent: decoded,
					fallbackMessage: "This cover letter file is empty.",
				});
				return;
			}

			const isWordDoc =
				baseMime === "application/msword" ||
				baseMime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
				lowerName.endsWith(".doc") ||
				lowerName.endsWith(".docx");

			setPreview({
				kind: "cover-letter",
				variant,
				title: displayName,
				pdfUrl: null,
				textContent: null,
				fallbackMessage: isWordDoc
					? "Inline preview is not available for Word documents (.doc/.docx). Use Download below to open this cover letter."
					: "Inline preview is not available for this file format. Use Download below to open this cover letter.",
			});
		} catch (err) {
			if (!mountedRef.current || seq !== previewSeqRef.current) return;
			setToast({
				message: err instanceof Error ? err.message : "Failed to load saved cover letter.",
				variant: "danger",
			});
		}
	};

	const handleConfirmReplace = async () => {
		if (!pendingReplace || mutationInFlightRef.current) return;
		const { variant: target, file } = pendingReplace;
		mutationInFlightRef.current = true;
		setActiveMutation({ kind: "replace-resume", variantId: target.id });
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
			mutationInFlightRef.current = false;
			setActiveMutation(null);
			setPendingReplace(null);
		}
	};

	const handleSetActive = async (id: string) => {
		const nextProfile: CandidateProfile = { ...profile, activeVariantId: id };
		try {
			await localStore.setProfile(nextProfile);
			onProfileChange(nextProfile);
			setToast({ message: "Updated active default resume.", variant: "success" });
		} catch (err) {
			setToast({
				message: err instanceof Error ? err.message : "Failed to update active default resume.",
				variant: "danger",
			});
		}
	};

	const handleAttachCoverLetter = async (variantId: string, file: File) => {
		try {
			const ext = getCoverLetterExtension(file.name);
			if (!ext) {
				setToast({
					message:
						"Unsupported cover letter format. Upload a .pdf, .doc, .docx, .txt, or .md file.",
					variant: "danger",
				});
				return;
			}
			assertWithinSizeLimit(file.size);
			const mimeType = resolveCoverLetterMimeType(file, ext);
			const coverKey = `cover-${variantId}`;
			const buffer = await file.arrayBuffer();
			assertWithinSizeLimit(buffer.byteLength);
			await blobVault.put(coverKey, buffer, {
				fileName: file.name,
				mimeType,
			});
			const nextProfile: CandidateProfile = {
				...profile,
				variants: profile.variants.map((v) =>
					v.id === variantId
						? {
								...v,
								coverLetterBlobKey: coverKey,
								coverLetterFileName: file.name,
								coverLetterMimeType: mimeType,
								coverLetterSizeBytes: buffer.byteLength,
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

	const handleSelectCoverLetter = (variant: ResumeVariant, file: File) => {
		if (mutationInFlightRef.current) return;
		if (variant.coverLetterBlobKey) {
			setPendingReplaceCoverLetter({ variant, file });
			return;
		}
		mutationInFlightRef.current = true;
		setActiveMutation({ kind: "attach-cover-letter", variantId: variant.id });
		void handleAttachCoverLetter(variant.id, file).finally(() => {
			mutationInFlightRef.current = false;
			setActiveMutation(null);
		});
	};

	const handleConfirmReplaceCoverLetter = async () => {
		if (!pendingReplaceCoverLetter || mutationInFlightRef.current) return;
		const { variant, file } = pendingReplaceCoverLetter;
		mutationInFlightRef.current = true;
		setActiveMutation({ kind: "replace-cover-letter", variantId: variant.id });
		try {
			await handleAttachCoverLetter(variant.id, file);
		} finally {
			mutationInFlightRef.current = false;
			setActiveMutation(null);
			setPendingReplaceCoverLetter(null);
		}
	};

	const handleConfirmRemoveCoverLetter = async () => {
		if (!pendingRemoveCoverLetter || mutationInFlightRef.current) return;
		const target = pendingRemoveCoverLetter;
		removeCoverLetterFallbackRef.current =
			variantMoreButtonRefs.current.get(target.id) ?? uploadButtonRef.current;
		mutationInFlightRef.current = true;
		setActiveMutation({ kind: "remove-cover-letter", variantId: target.id });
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
								coverLetterMimeType: "",
								coverLetterSizeBytes: 0,
								updatedAt: new Date().toISOString(),
							}
						: v,
				),
			};
			await localStore.setProfile(nextProfile);
			if (preview?.kind === "cover-letter" && preview.variant.id === target.id) {
				closePreview();
			}
			onProfileChange(nextProfile);
			setToast({ message: "Removed paired cover letter.", variant: "success" });
		} catch (err) {
			setToast({
				message: err instanceof Error ? err.message : "Failed to remove paired cover letter.",
				variant: "danger",
			});
		} finally {
			mutationInFlightRef.current = false;
			setActiveMutation(null);
			setPendingRemoveCoverLetter(null);
		}
	};

	const handleConfirmDelete = async () => {
		if (!pendingDelete || mutationInFlightRef.current) return;
		const target = pendingDelete;
		const deletedIndex = profile.variants.findIndex((v) => v.id === target.id);
		const remainingForFocus = profile.variants.filter((v) => v.id !== target.id);
		const adjacentIndex = getAdjacentIndexAfterRemoval(deletedIndex, remainingForFocus.length);
		const adjacentVariant = adjacentIndex !== null ? remainingForFocus[adjacentIndex] : null;
		deleteVariantFallbackRef.current =
			(adjacentVariant ? variantMoreButtonRefs.current.get(adjacentVariant.id) : null) ??
			uploadButtonRef.current;
		mutationInFlightRef.current = true;
		setActiveMutation({ kind: "delete-variant", variantId: target.id });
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
			setToast({ message: "Resume variant deleted.", variant: "success" });
		} catch (err) {
			setToast({
				message: err instanceof Error ? err.message : "Failed to delete resume variant.",
				variant: "danger",
			});
		} finally {
			mutationInFlightRef.current = false;
			setActiveMutation(null);
			setPendingDelete(null);
		}
	};

	if (pendingDiff?.step === "review") {
		const showOuterToast = toast && !(profileDiffError && toast.variant === "danger");
		return (
			<div className="space-y-4">
				{showOuterToast ? (
					<Toast message={toast.message} variant={toast.variant} onDismiss={() => setToast(null)} />
				) : null}
				<ProfileDiffView
					variantName={pendingDiff.variantName}
					diff={pendingDiff.diff}
					mode={pendingDiff.action === "updated" ? "replace" : "add"}
					saving={savingProfileDiff}
					error={profileDiffError}
					onDismissError={() => {
						clearProfileDiffError();
						setToast((prev) => (prev?.variant === "danger" ? null : prev));
					}}
					onApply={(selection) => {
						setToast((prev) => (prev?.variant === "danger" ? null : prev));
						void handleApplyProfileDiff(selection);
					}}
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
					uploadButtonRef={uploadButtonRef}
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
							isBusy={activeMutation?.variantId === variant.id}
							isReplacing={
								activeMutation?.kind === "replace-resume" && activeMutation.variantId === variant.id
							}
							onSetActive={(id) => void handleSetActive(id)}
							onDelete={setPendingDelete}
							onPreview={(v) => void handlePreviewVariant(v)}
							onDownload={(v) => void handleDownloadVariant(v)}
							onRename={(id, nextName) => void handleRenameVariant(id, nextName)}
							onReplaceFile={(v, file) => setPendingReplace({ variant: v, file })}
							onAttachCoverLetter={(_id, file) => handleSelectCoverLetter(variant, file)}
							onRemoveCoverLetter={() => setPendingRemoveCoverLetter(variant)}
							onPreviewCoverLetter={(v) => void handlePreviewCoverLetter(v)}
							onDownloadCoverLetter={(v) => void handleDownloadCoverLetter(v)}
							moreButtonRefCallback={(el) => {
								if (el) {
									variantMoreButtonRefs.current.set(variant.id, el);
								} else {
									variantMoreButtonRefs.current.delete(variant.id);
								}
							}}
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
				busy={activeMutation?.kind === "delete-variant"}
				busyLabel="Deleting..."
				confirmDisabled={activeMutation !== null}
				fallbackFocusRef={deleteVariantFallbackRef}
				onConfirm={() => void handleConfirmDelete()}
				onCancel={() => {
					if (!mutationInFlightRef.current) {
						setPendingDelete(null);
					}
				}}
			/>

			<ConfirmDialog
				open={pendingRemoveCoverLetter !== null}
				title="Remove Cover Letter"
				message={`Remove "${pendingRemoveCoverLetter?.coverLetterFileName ?? ""}" from "${pendingRemoveCoverLetter?.name ?? ""}"? This cannot be undone.`}
				confirmLabel="Remove"
				busy={activeMutation?.kind === "remove-cover-letter"}
				busyLabel="Removing..."
				confirmDisabled={activeMutation !== null}
				fallbackFocusRef={removeCoverLetterFallbackRef}
				onConfirm={() => void handleConfirmRemoveCoverLetter()}
				onCancel={() => {
					if (!mutationInFlightRef.current) {
						setPendingRemoveCoverLetter(null);
					}
				}}
			/>

			<ConfirmDialog
				open={pendingReplace !== null}
				title="Replace Resume File"
				message={`Replace the file for "${pendingReplace?.variant.name ?? ""}" with "${pendingReplace?.file.name ?? ""}"? Your resume name, paired cover letter, and Application History links will be preserved.`}
				confirmLabel="Replace File"
				danger={false}
				busy={activeMutation?.kind === "replace-resume"}
				busyLabel="Replacing..."
				confirmDisabled={activeMutation !== null}
				onConfirm={() => void handleConfirmReplace()}
				onCancel={() => {
					if (!mutationInFlightRef.current) {
						setPendingReplace(null);
					}
				}}
			/>

			<ConfirmDialog
				open={pendingReplaceCoverLetter !== null}
				title="Replace Cover Letter"
				message={`Replace "${pendingReplaceCoverLetter?.variant.coverLetterFileName ?? ""}" on "${pendingReplaceCoverLetter?.variant.name ?? ""}" with "${pendingReplaceCoverLetter?.file.name ?? ""}"?`}
				confirmLabel="Replace Cover Letter"
				danger={false}
				busy={activeMutation?.kind === "replace-cover-letter"}
				busyLabel="Replacing..."
				confirmDisabled={activeMutation !== null}
				onConfirm={() => void handleConfirmReplaceCoverLetter()}
				onCancel={() => {
					if (!mutationInFlightRef.current) {
						setPendingReplaceCoverLetter(null);
					}
				}}
			/>

			<Modal
				open={preview !== null}
				title={preview ? `Preview: ${preview.title}` : "Resume Preview"}
				size="lg"
				onClose={closePreview}
				footer={
					<div className="flex flex-wrap items-center justify-end gap-2">
						{preview?.kind === "cover-letter" && preview.variant.coverLetterBlobKey ? (
							<Button
								variant="secondary"
								size="sm"
								leftIcon={<Download className="h-3.5 w-3.5" />}
								onClick={() => void handleDownloadCoverLetter(preview.variant)}
							>
								Download
							</Button>
						) : preview?.kind === "resume" && preview.variant.blobKey ? (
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
						title={`Preview of ${preview.title}`}
						src={preview.pdfUrl}
						className="h-[65vh] w-full rounded-[var(--radius-md)] border border-border bg-subtle/20"
					/>
				) : preview?.textContent && preview.textContent.trim().length > 0 ? (
					<pre
						// biome-ignore lint/a11y/noNoninteractiveTabindex: WCAG 2.2 SC 2.1.1 (G202) requires scrollable container to be keyboard-focusable
						tabIndex={0}
						// biome-ignore lint/a11y/useSemanticElements: explicit role="region" names the scrollable text preview container consistently across assistive technologies
						role="region"
						aria-label={`Extracted text preview for ${preview.variant.name}`}
						className="max-h-[65vh] overflow-auto whitespace-pre-wrap rounded-[var(--radius-md)] border border-border bg-subtle/40 p-3 font-mono text-xs text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
					>
						{preview.textContent}
					</pre>
				) : (
					<p className="text-sm text-ink-secondary">
						{preview?.fallbackMessage ?? "No preview text is available for this resume file."}
					</p>
				)}
			</Modal>

			<ProfileDiffPromptModal
				open={pendingDiff?.step === "prompt"}
				variantName={pendingDiff?.variantName}
				action={pendingDiff?.action}
				onKeepCurrent={handleKeepCurrentProfile}
				onReviewDifferences={startProfileDiffReview}
			/>
		</div>
	);
}

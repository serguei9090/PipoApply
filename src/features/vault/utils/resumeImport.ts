import type { ParsedResumeOutput } from "../../../core/ai";
import type { ParseResumeAiMessage } from "../../../core/messaging/protocol";
import type { CandidateProfile, ExtensionSettings, ResumeVariant } from "../../../core/schema";
import { type BlobVault, assertWithinSizeLimit, blobVault } from "../../../core/storage";
import { DOCX_MIME_TYPE, parseDocxResume } from "./docxParser";
import { parseMarkdownResume } from "./markdownParser";
import { parsePdfResume } from "./pdfParser";
import type { ProfilePatch } from "./profileDiff";

export interface ResumeImportOptions {
	settings?: ExtensionSettings;
	enhanceWithAi?: boolean;
	vault?: BlobVault;
	existingVariantId?: string;
	existingBlobKey?: string | null;
	existingCreatedAt?: string;
}

export interface ResumeImportResult {
	variant: ResumeVariant;
	profilePatch: ProfilePatch;
	aiWarning?: string;
}

export async function importResumeFile(
	file: File,
	options: ResumeImportOptions = {},
): Promise<ResumeImportResult> {
	const {
		settings,
		enhanceWithAi = false,
		vault = blobVault,
		existingVariantId,
		existingBlobKey,
		existingCreatedAt,
	} = options;
	const aiConfigured = Boolean(settings && settings.aiProvider !== "none");

	const lowerName = file.name.toLowerCase();
	const isPdf = lowerName.endsWith(".pdf") || file.type === "application/pdf";
	const isDocx = lowerName.endsWith(".docx") || file.type === DOCX_MIME_TYPE;
	const isMd =
		lowerName.endsWith(".md") || lowerName.endsWith(".markdown") || file.type === "text/markdown";

	if (!isPdf && !isDocx && !isMd) {
		throw new Error("Unsupported file type. Upload a .pdf, .docx, or .md resume.");
	}

	assertWithinSizeLimit(file.size);

	const variantId = existingVariantId ?? `var-${Date.now()}`;
	const blobKey = existingBlobKey ?? `resume:${variantId}`;
	let parsed: Awaited<ReturnType<typeof parsePdfResume>>;

	if (isPdf) {
		const buffer = await file.arrayBuffer();
		assertWithinSizeLimit(buffer.byteLength);
		parsed = await parsePdfResume(buffer.slice(0), {
			id: variantId,
			fileName: file.name,
			mimeType: "application/pdf",
			fileSizeBytes: buffer.byteLength,
			blobKey,
		});
		await vault.put(blobKey, buffer, { fileName: file.name, mimeType: "application/pdf" });
	} else if (isDocx) {
		const buffer = await file.arrayBuffer();
		assertWithinSizeLimit(buffer.byteLength);
		parsed = await parseDocxResume(buffer, {
			id: variantId,
			fileName: file.name,
			mimeType: DOCX_MIME_TYPE,
			fileSizeBytes: buffer.byteLength,
			blobKey,
		});
		await vault.put(blobKey, buffer, { fileName: file.name, mimeType: DOCX_MIME_TYPE });
	} else {
		const text = await file.text();
		const bytes = new TextEncoder().encode(text);
		assertWithinSizeLimit(bytes.byteLength);
		parsed = parseMarkdownResume(text, {
			id: variantId,
			fileName: file.name,
			mimeType: "text/markdown",
			fileSizeBytes: bytes.byteLength,
			blobKey,
		});
		await vault.put(blobKey, bytes, { fileName: file.name, mimeType: "text/markdown" });
	}

	if (existingCreatedAt) {
		parsed = {
			...parsed,
			variant: {
				...parsed.variant,
				createdAt: existingCreatedAt,
			},
		};
	}

	let aiWarning: string | undefined;

	if (
		enhanceWithAi &&
		aiConfigured &&
		parsed.variant.rawText.trim().length > 0 &&
		typeof chrome !== "undefined" &&
		chrome.runtime?.sendMessage
	) {
		try {
			const aiMsg: ParseResumeAiMessage = {
				type: "PARSE_RESUME_AI",
				rawText: parsed.variant.rawText,
			};
			const aiRes = (await chrome.runtime.sendMessage(aiMsg)) as
				| { ok?: boolean; data?: ParsedResumeOutput; error?: string }
				| undefined;
			if (aiRes?.ok && aiRes.data) {
				const aiData = aiRes.data;
				parsed = {
					variant: {
						...parsed.variant,
						summary: aiData.summary || parsed.variant.summary,
						skills: aiData.skills.length > 0 ? aiData.skills : parsed.variant.skills,
					},
					profilePatch: {
						personal: parsed.profilePatch.personal
							? {
									...parsed.profilePatch.personal,
									...(Object.fromEntries(
										Object.entries(aiData.personal ?? {}).filter(
											([, v]) => typeof v === "string" && v.length > 0,
										),
									) as Partial<CandidateProfile["personal"]>),
								}
							: undefined,
						experience:
							aiData.experience.length > 0
								? aiData.experience.map((e, idx) => ({
										...e,
										id: e.id || `exp-ai-${Date.now()}-${idx}`,
									}))
								: parsed.profilePatch.experience,
						education:
							aiData.education.length > 0
								? aiData.education.map((e, idx) => ({
										...e,
										id: e.id || `edu-ai-${Date.now()}-${idx}`,
									}))
								: parsed.profilePatch.education,
					},
				};
			} else {
				const reason = aiRes?.error?.trim();
				aiWarning = reason
					? `AI resume parsing failed (${reason}). Used local parser instead.`
					: "AI resume parsing failed. Used local parser instead.";
			}
		} catch (err) {
			const reason = err instanceof Error ? err.message : "Unexpected AI error";
			aiWarning = `AI resume parsing failed (${reason}). Used local parser instead.`;
		}
	}

	return {
		variant: parsed.variant,
		profilePatch: parsed.profilePatch,
		aiWarning,
	};
}

export function applyProfilePatch(
	profile: CandidateProfile,
	profilePatch: ProfilePatch,
	options: { overwriteEmptyOnly?: boolean } = {},
): CandidateProfile {
	const { overwriteEmptyOnly = true } = options;
	const nextProfile: CandidateProfile = { ...profile };

	if (profilePatch.personal) {
		const nextPersonal = { ...nextProfile.personal };
		for (const [key, value] of Object.entries(profilePatch.personal)) {
			if (typeof value !== "string" || !value.trim()) continue;
			const typedKey = key as keyof CandidateProfile["personal"];
			if (!overwriteEmptyOnly || !nextPersonal[typedKey].trim()) {
				nextPersonal[typedKey] = value;
			}
		}
		nextProfile.personal = nextPersonal;
	}

	if (
		profilePatch.experience &&
		profilePatch.experience.length > 0 &&
		(!overwriteEmptyOnly || nextProfile.experience.length === 0)
	) {
		nextProfile.experience = profilePatch.experience;
	}

	if (
		profilePatch.education &&
		profilePatch.education.length > 0 &&
		(!overwriteEmptyOnly || nextProfile.education.length === 0)
	) {
		nextProfile.education = profilePatch.education;
	}

	return nextProfile;
}

export function mergeResumeIntoProfile(
	profile: CandidateProfile,
	imported: ResumeImportResult,
	options: { overwriteEmptyOnly?: boolean } = {},
): CandidateProfile {
	const nextProfile: CandidateProfile = {
		...profile,
		variants: [imported.variant, ...profile.variants],
		activeVariantId: profile.activeVariantId ?? imported.variant.id,
	};

	return applyProfilePatch(nextProfile, imported.profilePatch, options);
}

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Window } from "happy-dom";
import {
	attachPdfFromBase64,
	classifyFileField,
	distillDom,
	fillForm,
	greenhouseAdapter,
	isCoverLetterFileField,
	isFileAcceptCompatible,
	resolveGenericCanonicalKey,
	selectFileUploadTargetField,
	workdayAdapter,
} from "../../src/core/engine";
import {
	BASE_ATS_FIELD_MAP,
	resolveMappedCanonicalKey,
} from "../../src/core/engine/adapters/adapterUtils";
import type { FieldIdentity } from "../../src/core/engine/adapters/types";
import {
	getExplicitAttachmentChipNames,
	readAttachmentChipFileName as readDistillerAttachmentChipFileName,
} from "../../src/core/engine/domDistiller";
import {
	extractAttachmentChipText,
	isElementVisible,
	readAttachmentChipFileName as readDomUtilsAttachmentChipFileName,
} from "../../src/core/engine/domUtils";
import { replaceOrAttachFile } from "../../src/core/engine/humanFiller";
import { CandidateProfileSchema } from "../../src/core/schema";

const SAMPLE_PDF_BASE64 = btoa("%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n");

function makeFileField(overrides: Partial<FieldIdentity> = {}): FieldIdentity {
	return {
		kind: "file",
		label: "",
		normalizedLabel: "",
		name: "",
		id: "",
		ariaLabel: "",
		placeholder: "",
		...overrides,
	};
}

describe("hidden dropzone wrapper visibility (isElementVisible & distillDom)", () => {
	test("keeps file inputs eligible inside hidden dropzone wrappers when a visible upload container or trigger exists", () => {
		const win = new Window({ url: "https://example.com/apply" });
		win.document.write(`
			<html><body>
				<form>
					<div class="resume-dropzone">
						<button type="button">Upload Resume</button>
						<div style="display: none" aria-hidden="true" hidden>
							<input id="dropzone_resume" name="dropzone_resume" type="file" required />
						</div>
					</div>
					<div class="upload-box">
						<label for="label_triggered_resume">Resume Upload</label>
						<div style="display: none">
							<input id="label_triggered_resume" type="file" />
						</div>
					</div>
				</form>
			</body></html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;

		const dropzoneInput = doc.getElementById("dropzone_resume") as Element;
		expect(
			isElementVisible(dropzoneInput, {
				checkSelf: false,
				checkAncestorVisibility: false,
				checkDisabledFieldset: true,
				allowHiddenFileWrapper: true,
			}),
		).toBe(true);

		const summary = distillDom(doc, "https://example.com/apply");
		expect(summary.fields.some((f) => f.id === "dropzone_resume")).toBe(true);
		expect(summary.fields.some((f) => f.id === "label_triggered_resume")).toBe(true);
		expect(summary.hasFileInput).toBe(true);
	});

	test("excludes file inputs inside disabled fieldsets, inactive wizard steps, or unlabelled hidden wrappers", () => {
		const win = new Window({ url: "https://example.com/apply" });
		win.document.write(`
			<html><body>
				<form>
					<fieldset disabled>
						<div class="upload-box">
							<button type="button">Upload</button>
							<div hidden>
								<input id="disabled_fs_file" type="file" />
							</div>
						</div>
					</fieldset>
					<section id="step-2" data-automation-id="myExperiencePage" hidden>
						<div class="upload-box">
							<button type="button">Upload Step 2</button>
							<input id="inactive_step_file" type="file" />
						</div>
					</section>
					<div class="wizard-step" style="display: none">
						<div class="dropzone">
							<button type="button">Upload Hidden Step</button>
							<input id="hidden_wizard_file" type="file" />
						</div>
					</div>
					<div hidden>
						<input id="orphan_hidden_file" type="file" />
					</div>
				</form>
			</body></html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;

		const summary = distillDom(doc, "https://example.com/apply");
		expect(summary.fields.some((f) => f.id === "disabled_fs_file")).toBe(false);
		expect(summary.fields.some((f) => f.id === "inactive_step_file")).toBe(false);
		expect(summary.fields.some((f) => f.id === "hidden_wizard_file")).toBe(false);
		expect(summary.fields.some((f) => f.id === "orphan_hidden_file")).toBe(false);
		expect(summary.hasFileInput).toBe(false);
	});
});

describe("Workday, generic, and adapterUtils file field routing", () => {
	test("Workday file-upload-input-ref routes cover letter inputs to null and resume inputs to resumeFile", () => {
		const coverLetterField = makeFileField({
			label: "Cover Letter",
			normalizedLabel: "cover letter",
			id: "wd-cover-letter",
			name: "file-upload-input-ref",
			automationId: "file-upload-input-ref",
		});
		expect(workdayAdapter.resolveCanonicalKey(coverLetterField)).toBeNull();
		expect(isCoverLetterFileField(coverLetterField)).toBe(true);

		const resumeField = makeFileField({
			label: "Resume/CV",
			normalizedLabel: "resume cv",
			id: "wd-resume",
			name: "file-upload-input-ref",
			automationId: "file-upload-input-ref",
		});
		expect(workdayAdapter.resolveCanonicalKey(resumeField)).toBe("resumeFile");
		expect(isCoverLetterFileField(resumeField)).toBe(false);
	});

	test("Workday resolves ancestor coverLetterSection on file-upload-input-ref without mapping to resumeFile", () => {
		const win = new Window({ url: "https://acme.myworkdayjobs.com/en-US/careers/job/123" });
		win.document.write(`
			<html><body>
				<div data-automation-id="coverLetterSection">
					<input id="file-upload-input-ref" data-automation-id="file-upload-input-ref" type="file" />
				</div>
			</body></html>
		`);
		win.document.close();
		const input = win.document.getElementById("file-upload-input-ref") as unknown as Element;
		const field = makeFileField({
			id: "file-upload-input-ref",
			automationId: "file-upload-input-ref",
		});
		expect(workdayAdapter.resolveCanonicalKey(field, input)).toBeNull();
	});

	test("normalizes underscores in snake_case IDs and routes combined Resume / Cover Letter labels to resumeFile", () => {
		const snakeResume = makeFileField({
			id: "applicant_resume_upload",
			name: "applicant_resume_upload",
		});
		expect(resolveGenericCanonicalKey(snakeResume)).toBe("resumeFile");
		expect(isCoverLetterFileField(snakeResume)).toBe(false);

		const snakeCoverLetter = makeFileField({
			id: "applicant_cover_letter_file",
			name: "applicant_cover_letter_file",
		});
		expect(resolveGenericCanonicalKey(snakeCoverLetter)).toBeNull();
		expect(isCoverLetterFileField(snakeCoverLetter)).toBe(true);

		const combinedLabel = makeFileField({
			label: "Resume / Cover Letter",
			normalizedLabel: "resume cover letter",
			id: "documents_upload",
		});
		expect(resolveGenericCanonicalKey(combinedLabel)).toBe("resumeFile");
		expect(isCoverLetterFileField(combinedLabel)).toBe(false);
	});
});

describe("replaceOrAttachFile, attachPdfFromBase64, and fillForm forceReplace forwarding", () => {
	test("re-queries a remounted file input after clicking remove", async () => {
		const win = new Window({ url: "https://example.com/apply" });
		win.document.write(`
			<html><body>
				<div class="upload-field" id="upload-container">
					<span class="file-name" data-filename="old_resume.pdf">old_resume.pdf</span>
					<button type="button" id="remove-btn" aria-label="Remove attachment">Remove</button>
					<input id="resume_input" name="resume_input" type="file" />
				</div>
			</body></html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;
		const container = doc.getElementById("upload-container") as Element;
		const originalInput = doc.getElementById("resume_input") as HTMLInputElement;
		const removeBtn = doc.getElementById("remove-btn") as HTMLButtonElement;

		let remountedInput: HTMLInputElement | null = null;
		removeBtn.addEventListener("click", () => {
			container.querySelector(".file-name")?.remove();
			originalInput.remove();
			const fresh = doc.createElement("input");
			fresh.id = "resume_input";
			fresh.name = "resume_input";
			fresh.type = "file";
			fresh.setAttribute("data-remounted", "true");
			container.appendChild(fresh);
			remountedInput = fresh;
		});

		const result = await replaceOrAttachFile(originalInput, {
			fileName: "new_resume.pdf",
			mimeType: "application/pdf",
			base64Chunks: [SAMPLE_PDF_BASE64],
		});

		expect(result).toBe("attached");
		expect(originalInput.isConnected).toBe(false);
		expect(remountedInput).not.toBeNull();
		expect((remountedInput as unknown as HTMLInputElement).files?.[0]?.name).toBe("new_resume.pdf");
	});

	test("attachPdfFromBase64 dispatches dragenter, dragover, drop (with DataTransfer), input, and change events", () => {
		const win = new Window({ url: "https://example.com/apply" });
		win.document.write(`
			<html><body>
				<div class="upload-dropzone" id="dropzone">
					<input id="resume_input" type="file" />
				</div>
			</body></html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;
		const dropzone = doc.getElementById("dropzone") as Element;
		const input = doc.getElementById("resume_input") as HTMLInputElement;

		const seenEvents: Array<{ type: string; fileName: string | null }> = [];
		for (const type of ["dragenter", "dragover", "drop"]) {
			dropzone.addEventListener(type, (event) => {
				const dt = (event as DragEvent).dataTransfer;
				seenEvents.push({ type, fileName: dt?.files?.[0]?.name ?? null });
			});
		}
		for (const type of ["input", "change"]) {
			input.addEventListener(type, () => {
				seenEvents.push({ type, fileName: input.files?.[0]?.name ?? null });
			});
		}

		const ok = attachPdfFromBase64(input, {
			fileName: "pipo_resume.pdf",
			mimeType: "application/pdf",
			base64Chunks: [SAMPLE_PDF_BASE64],
		});

		expect(ok).toBe(true);
		expect(input.files?.[0]?.name).toBe("pipo_resume.pdf");
		expect(seenEvents.map((e) => e.type)).toEqual([
			"dragenter",
			"dragover",
			"drop",
			"input",
			"change",
		]);
		expect(seenEvents.every((e) => e.fileName === "pipo_resume.pdf")).toBe(true);
	});

	test("fillForm forwards replaceDocuments as forceReplace to replaceOrAttachFile", async () => {
		const win = new Window({ url: "https://example.com/apply" });
		win.document.write(`
			<html><body>
				<form>
					<div class="upload-field">
						<label for="applicant_resume_upload">Resume</label>
						<input id="applicant_resume_upload" name="applicant_resume_upload" type="file" />
					</div>
				</form>
			</body></html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("applicant_resume_upload") as HTMLInputElement;

		// Pre-attach the same filename
		attachPdfFromBase64(input, {
			fileName: "same_resume.pdf",
			mimeType: "application/pdf",
			base64Chunks: [SAMPLE_PDF_BASE64],
		});

		const profile = CandidateProfileSchema.parse({});
		const payload = {
			fileName: "same_resume.pdf",
			mimeType: "application/pdf",
			base64Chunks: [SAMPLE_PDF_BASE64],
		};

		const skippedRes = await fillForm(doc, "https://example.com/apply", {
			profile,
			resumeFile: payload,
			replaceDocuments: false,
			overwriteExisting: false,
			delayRangeMs: [0, 0],
		});
		expect(skippedRes.outcomes.find((o) => o.label === "Resume")?.status).toBe("skipped");

		const replacedRes = await fillForm(doc, "https://example.com/apply", {
			profile,
			resumeFile: payload,
			replaceDocuments: true,
			overwriteExisting: false,
			delayRangeMs: [0, 0],
		});
		expect(replacedRes.outcomes.find((o) => o.label === "Resume")?.status).toBe("filled");
		expect(input.files?.[0]?.name).toBe("same_resume.pdf");
	});

	test("replaceOrAttachFile returns failed and leaves input.files empty when accept rejects PDF", async () => {
		const win = new Window({ url: "https://apply.workable.com/acme/j/123456/" });
		win.document.write(`
			<html><body>
				<form>
					<label for="photo">Photo (Optional)</label>
					<input id="photo" name="photo" type="file" accept="image/*" />
				</form>
			</body></html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;
		const photoInput = doc.getElementById("photo") as HTMLInputElement;

		const res = await replaceOrAttachFile(photoInput, {
			fileName: "resume.pdf",
			mimeType: "application/pdf",
			base64Chunks: [SAMPLE_PDF_BASE64],
		});

		expect(res).toBe("failed");
		expect(photoInput.files?.length ?? 0).toBe(0);
	});

	test("readAttachmentChipFileName in domDistiller.ts and domUtils.ts strips nested remove button chrome", () => {
		const win = new Window({ url: "https://example.com/apply" });
		win.document.write(`
			<html><body>
				<form>
					<div class="upload-field" id="chip-x-container">
						<input id="resume_x" type="file" />
						<div class="file-chip" id="chip-x">
							<svg aria-hidden="true"><title>PDF</title></svg>
							<span>Jane_Doe_Resume.pdf</span>
							<button type="button">×</button>
						</div>
					</div>
					<div class="upload-field" id="chip-remove-container">
						<input id="resume_remove" type="file" />
						<div class="file-chip" id="chip-remove">
							Jane_Doe_Resume.pdf
							<span role="button">Remove</span>
							<span aria-hidden="true">×</span>
						</div>
					</div>
					<div class="upload-field" id="chip-data-container">
						<input id="resume_data" type="file" />
						<div class="file-chip" id="chip-data" data-filename="Jane_Doe_Resume.pdf">
							Jane_Doe... <button type="button">Remove</button>
						</div>
					</div>
					<div class="upload-field" id="helper-container">
						<input id="resume_helper" type="file" />
						<p class="file-name help-text" id="helper-text">Upload your resume (e.g. Jane_Doe_Resume.pdf)</p>
					</div>
				</form>
			</body></html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;

		const chipX = doc.getElementById("chip-x") as Element;
		const chipRemove = doc.getElementById("chip-remove") as Element;
		const chipData = doc.getElementById("chip-data") as Element;
		const helperText = doc.getElementById("helper-text") as Element;

		expect(extractAttachmentChipText(chipX)).toBe("Jane_Doe_Resume.pdf");
		expect(extractAttachmentChipText(chipRemove)).toBe("Jane_Doe_Resume.pdf");
		expect(extractAttachmentChipText(chipData)).toBe("Jane_Doe_Resume.pdf");

		expect(readDomUtilsAttachmentChipFileName(chipX)).toBe("Jane_Doe_Resume.pdf");
		expect(readDomUtilsAttachmentChipFileName(chipRemove)).toBe("Jane_Doe_Resume.pdf");
		expect(readDomUtilsAttachmentChipFileName(chipData)).toBe("Jane_Doe_Resume.pdf");
		expect(readDomUtilsAttachmentChipFileName(helperText)).toBeNull();

		expect(readDistillerAttachmentChipFileName(doc.getElementById("resume_x") as Element)).toBe(
			"Jane_Doe_Resume.pdf",
		);
		expect(
			readDistillerAttachmentChipFileName(doc.getElementById("resume_remove") as Element),
		).toBe("Jane_Doe_Resume.pdf");
		expect(readDistillerAttachmentChipFileName(doc.getElementById("resume_data") as Element)).toBe(
			"Jane_Doe_Resume.pdf",
		);
		expect(
			readDistillerAttachmentChipFileName(doc.getElementById("resume_helper") as Element),
		).toBe("");

		expect(
			getExplicitAttachmentChipNames(doc.getElementById("chip-remove-container") as Element),
		).toEqual(["jane_doe_resume.pdf"]);
		expect(
			getExplicitAttachmentChipNames(doc.getElementById("helper-container") as Element),
		).toEqual([]);
	});

	test("attachPdfFromBase64 returns true when change handler renders a matching chip and clears input.files synchronously", () => {
		const win = new Window({ url: "https://example.com/apply" });
		win.document.write(`
			<html><body>
				<div class="upload-field" id="upload-box">
					<input id="resume_sync_reset" type="file" />
					<div id="chip-slot"></div>
				</div>
			</body></html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("resume_sync_reset") as HTMLInputElement;
		const chipSlot = doc.getElementById("chip-slot") as HTMLElement;

		let seenFileName = "";
		input.addEventListener("change", () => {
			seenFileName = input.files?.[0]?.name ?? "";
			chipSlot.innerHTML = `<div class="file-chip"><span>${seenFileName}</span><button type="button">Remove</button></div>`;
			input.files = new win.DataTransfer().files as unknown as FileList;
		});

		const ok = attachPdfFromBase64(input, {
			fileName: "Jane_Doe_Resume.pdf",
			mimeType: "application/pdf",
			base64Chunks: [SAMPLE_PDF_BASE64],
		});

		expect(seenFileName).toBe("Jane_Doe_Resume.pdf");
		expect(input.files?.length ?? 0).toBe(0);
		expect(ok).toBe(true);
	});

	test("attachPdfFromBase64 returns false when change handler clears input.files and renders no matching chip or only helper text", () => {
		const win = new Window({ url: "https://example.com/apply" });
		win.document.write(`
			<html><body>
				<div class="upload-field" id="upload-box">
					<input id="resume_rejected" type="file" />
					<p class="help-text">Accepted format: Jane_Doe_Resume.pdf</p>
				</div>
			</body></html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("resume_rejected") as HTMLInputElement;

		input.addEventListener("change", () => {
			input.files = new win.DataTransfer().files as unknown as FileList;
		});

		const ok = attachPdfFromBase64(input, {
			fileName: "Jane_Doe_Resume.pdf",
			mimeType: "application/pdf",
			base64Chunks: [SAMPLE_PDF_BASE64],
		});

		expect(ok).toBe(false);
	});

	test("replaceOrAttachFile returns attached when change clears input.files synchronously and renders chip asynchronously within settle window", async () => {
		const win = new Window({ url: "https://example.com/apply" });
		try {
			win.document.write(`
				<html><body>
					<div class="upload-field" id="resume-section">
						<label for="resume_async_reset">Resume/CV</label>
						<input id="resume_async_reset" name="resume" type="file" />
						<div id="chip-slot"></div>
					</div>
				</body></html>
			`);
			win.document.close();
			const doc = win.document as unknown as Document;
			const input = doc.getElementById("resume_async_reset") as HTMLInputElement;
			const chipSlot = doc.getElementById("chip-slot") as HTMLElement;

			input.addEventListener("change", () => {
				const name = input.files?.[0]?.name ?? "";
				input.files = new win.DataTransfer().files as unknown as FileList;
				setTimeout(() => {
					chipSlot.innerHTML = `<div class="file-chip"><span>${name}</span><button type="button">×</button></div>`;
				}, 25);
			});

			const res = await replaceOrAttachFile(input, {
				fileName: "Jane_Doe_Resume.pdf",
				mimeType: "application/pdf",
				base64Chunks: [SAMPLE_PDF_BASE64],
			});

			expect(res).toBe("attached");
			expect(input.files?.length ?? 0).toBe(0);
		} finally {
			await win.close();
		}
	});

	test("replaceOrAttachFile returns failed when input.files is cleared and no matching chip appears or AbortSignal aborts", async () => {
		const win = new Window({ url: "https://example.com/apply" });
		try {
			win.document.write(`
				<html><body>
					<div class="upload-field">
						<label for="resume_fail">Resume</label>
						<input id="resume_fail" name="resume" type="file" />
						<div class="file-chip"><span>Different_File.pdf</span><button type="button">Remove</button></div>
					</div>
				</body></html>
			`);
			win.document.close();
			const doc = win.document as unknown as Document;
			const input = doc.getElementById("resume_fail") as HTMLInputElement;

			input.addEventListener("change", () => {
				input.files = new win.DataTransfer().files as unknown as FileList;
			});

			const failedRes = await replaceOrAttachFile(input, {
				fileName: "Jane_Doe_Resume.pdf",
				mimeType: "application/pdf",
				base64Chunks: [SAMPLE_PDF_BASE64],
			});
			expect(failedRes).toBe("failed");

			const controller = new AbortController();
			setTimeout(() => controller.abort(), 15);
			const startedAt = Date.now();
			const abortedRes = await replaceOrAttachFile(
				input,
				{
					fileName: "Jane_Doe_Resume.pdf",
					mimeType: "application/pdf",
					base64Chunks: [SAMPLE_PDF_BASE64],
				},
				controller.signal,
			);
			expect(abortedRes).toBe("failed");
			expect(Date.now() - startedAt).toBeLessThan(250);
		} finally {
			await win.close();
		}
	});
});

describe("shared file-input classifier, accept validation, Workable & Workday routing", () => {
	test("isFileAcceptCompatible parses MIME wildcards, explicit extensions, exact MIME, and empty/wildcard accept", () => {
		const pdf = { fileName: "resume.pdf", mimeType: "application/pdf" };
		expect(isFileAcceptCompatible("", pdf)).toBe(true);
		expect(isFileAcceptCompatible(undefined, pdf)).toBe(true);
		expect(isFileAcceptCompatible("*/*", pdf)).toBe(true);
		expect(isFileAcceptCompatible("*", pdf)).toBe(true);
		expect(isFileAcceptCompatible(".pdf,.doc,.docx,.odt,.rtf", pdf)).toBe(true);
		expect(isFileAcceptCompatible(".PDF, .DOCX", pdf)).toBe(true);
		expect(isFileAcceptCompatible("application/pdf", pdf)).toBe(true);
		expect(isFileAcceptCompatible("application/*", pdf)).toBe(true);
		expect(isFileAcceptCompatible("image/*, .pdf", pdf)).toBe(true);
		// Cross-inference between extension and MIME
		expect(isFileAcceptCompatible("application/pdf", { fileName: "resume.pdf" })).toBe(true);
		expect(isFileAcceptCompatible(".pdf", { mimeType: "application/pdf" })).toBe(true);

		// Incompatible non-document accept lists
		expect(isFileAcceptCompatible("image/*", pdf)).toBe(false);
		expect(isFileAcceptCompatible("image/png, image/jpeg", pdf)).toBe(false);
		expect(isFileAcceptCompatible(".png,.jpg,.jpeg", pdf)).toBe(false);
		expect(isFileAcceptCompatible("video/*", pdf)).toBe(false);
		expect(isFileAcceptCompatible(".doc,.docx", pdf)).toBe(false);
	});

	test("classifyFileField categorizes resume, cover_letter, non_document, and generic_document", () => {
		expect(
			classifyFileField(
				makeFileField({ label: "Resume *", id: "resume", accept: ".pdf,.doc,.docx" }),
			),
		).toBe("resume");
		expect(classifyFileField(makeFileField({ label: "Cover Letter", id: "cover_letter" }))).toBe(
			"cover_letter",
		);
		expect(
			classifyFileField(
				makeFileField({ label: "Photo (Optional)", id: "photo", accept: "image/*" }),
			),
		).toBe("non_document");
		expect(classifyFileField(makeFileField({ label: "Academic Transcript", id: "upload-1" }))).toBe(
			"non_document",
		);
		expect(classifyFileField(makeFileField({ label: "Design Portfolio", id: "upload-2" }))).toBe(
			"non_document",
		);
		expect(
			classifyFileField(makeFileField({ label: "Upload File", id: "file-1", accept: "" })),
		).toBe("generic_document");
		expect(
			classifyFileField(
				makeFileField({
					id: "file-upload-input-ref",
					automationId: "file-upload-input-ref",
				}),
				{ ancestorTokens: ["profilePhotoSection"] },
			),
		).toBe("non_document");
	});

	test("Workday file-upload-input-ref maps only Resume to resumeFile across Profile Photo, Academic Transcript, Design Portfolio, and Resume", async () => {
		const win = new Window({ url: "https://acme.myworkdayjobs.com/en-US/careers/job/123" });
		win.document.write(`
			<html><body>
				<form>
					<div data-automation-id="profilePhotoSection">
						<label for="wd-photo">Profile Photo</label>
						<input id="wd-photo" data-automation-id="file-upload-input-ref" type="file" accept="image/*" />
					</div>
					<div data-automation-id="transcriptSection">
						<label for="wd-transcript">Academic Transcript</label>
						<input id="wd-transcript" data-automation-id="file-upload-input-ref" type="file" accept=".pdf" />
					</div>
					<div data-automation-id="portfolioSection">
						<label for="wd-portfolio">Design Portfolio</label>
						<input id="wd-portfolio" data-automation-id="file-upload-input-ref" type="file" accept=".pdf" />
					</div>
					<div data-automation-id="resumeSection">
						<label for="wd-resume">Resume</label>
						<input id="wd-resume" data-automation-id="file-upload-input-ref" type="file" accept=".pdf,.doc,.docx" />
					</div>
				</form>
			</body></html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;
		const url = "https://acme.myworkdayjobs.com/en-US/careers/job/123";
		const summary = distillDom(doc, url);

		const byId = new Map(summary.fields.map((f) => [f.id, f]));
		const getField = (id: string) => {
			const field = byId.get(id);
			if (!field) throw new Error(`Expected field ${id}`);
			return field;
		};
		expect(
			workdayAdapter.resolveCanonicalKey(getField("wd-photo"), doc.getElementById("wd-photo")),
		).toBeNull();
		expect(
			workdayAdapter.resolveCanonicalKey(
				getField("wd-transcript"),
				doc.getElementById("wd-transcript"),
			),
		).toBeNull();
		expect(
			workdayAdapter.resolveCanonicalKey(
				getField("wd-portfolio"),
				doc.getElementById("wd-portfolio"),
			),
		).toBeNull();
		expect(
			workdayAdapter.resolveCanonicalKey(getField("wd-resume"), doc.getElementById("wd-resume")),
		).toBe("resumeFile");

		// Also verify unlabeled inputs distinguished purely by ancestor tokens
		const unlabeledTranscript = makeFileField({
			id: "file-upload-input-ref",
			automationId: "file-upload-input-ref",
		});
		expect(
			workdayAdapter.resolveCanonicalKey(unlabeledTranscript, doc.getElementById("wd-transcript")),
		).toBeNull();
		expect(
			workdayAdapter.resolveCanonicalKey(unlabeledTranscript, doc.getElementById("wd-portfolio")),
		).toBeNull();
		expect(
			workdayAdapter.resolveCanonicalKey(unlabeledTranscript, doc.getElementById("wd-photo")),
		).toBeNull();
		expect(
			workdayAdapter.resolveCanonicalKey(unlabeledTranscript, doc.getElementById("wd-resume")),
		).toBe("resumeFile");

		// Full-page fillForm attaches resume.pdf only to Resume and leaves the other three untouched
		await fillForm(doc, url, {
			profile: CandidateProfileSchema.parse({}),
			resumeFile: {
				fileName: "resume.pdf",
				mimeType: "application/pdf",
				base64Chunks: [SAMPLE_PDF_BASE64],
			},
			delayRangeMs: [0, 0],
		});

		expect((doc.getElementById("wd-photo") as HTMLInputElement).files?.length ?? 0).toBe(0);
		expect((doc.getElementById("wd-transcript") as HTMLInputElement).files?.length ?? 0).toBe(0);
		expect((doc.getElementById("wd-portfolio") as HTMLInputElement).files?.length ?? 0).toBe(0);
		expect((doc.getElementById("wd-resume") as HTMLInputElement).files?.[0]?.name).toBe(
			"resume.pdf",
		);
	});

	test("distillDom and selectFileUploadTargetField on workable.html capture accept and select #resume over #photo", () => {
		const fixtureHtml = readFileSync(resolve(import.meta.dir, "../fixtures/workable.html"), "utf8");
		const win = new Window({ url: "https://apply.workable.com/acme/j/123456/" });
		win.document.write(fixtureHtml);
		win.document.close();
		const doc = win.document as unknown as Document;

		const summary = distillDom(doc, "https://apply.workable.com/acme/j/123456/");
		const photo = summary.fields.find((f) => f.id === "photo");
		const resume = summary.fields.find((f) => f.id === "resume");

		expect(photo?.accept).toBe("image/*");
		expect(resume?.accept).toBe(".pdf,.doc,.docx,.odt,.rtf");
		expect(summary.hasFileInput).toBe(true);
		expect(summary.hasDocumentFileInput).toBe(true);

		const target = selectFileUploadTargetField(summary.fields, "resume", {
			fileName: "resume.pdf",
			mimeType: "application/pdf",
		});
		expect(target?.id).toBe("resume");
	});

	test("distillDom reports hasDocumentFileInput: false on a photo-only form", () => {
		const win = new Window({ url: "https://example.com/profile" });
		win.document.write(`
			<html><body>
				<form>
					<label for="avatar">Profile Photo</label>
					<input id="avatar" name="avatar" type="file" accept="image/*" />
				</form>
			</body></html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;

		const summary = distillDom(doc, "https://example.com/profile");
		expect(summary.hasFileInput).toBe(true);
		expect(summary.hasDocumentFileInput).toBe(false);
		expect(summary.fields.find((f) => f.id === "avatar")?.accept).toBe("image/*");
		expect(summary.fields.find((f) => f.id === "avatar")?.fileCategory).toBe("non_document");
	});

	test("isFileAcceptCompatible and classifyFileField support .md, .markdown, and text/markdown with extension/MIME cross-matching", () => {
		const mdPayload = { fileName: "resume.md", mimeType: "text/markdown" };
		const markdownPayload = { fileName: "resume.markdown", mimeType: "text/markdown" };

		expect(isFileAcceptCompatible(".md", mdPayload)).toBe(true);
		expect(isFileAcceptCompatible(".markdown", markdownPayload)).toBe(true);
		expect(isFileAcceptCompatible("text/markdown", mdPayload)).toBe(true);
		expect(isFileAcceptCompatible(".md,text/markdown", mdPayload)).toBe(true);
		// Cross-matching extension <-> MIME
		expect(isFileAcceptCompatible("text/markdown", { fileName: "resume.md" })).toBe(true);
		expect(isFileAcceptCompatible("text/markdown", { fileName: "resume.markdown" })).toBe(true);
		expect(isFileAcceptCompatible(".md", { mimeType: "text/markdown" })).toBe(true);
		expect(isFileAcceptCompatible(".markdown", { mimeType: "text/markdown" })).toBe(true);
		expect(isFileAcceptCompatible("text/*", { fileName: "resume.md" })).toBe(true);

		expect(
			classifyFileField(
				makeFileField({ label: "Resume", id: "resume_md", accept: ".md,text/markdown" }),
			),
		).toBe("resume");
		expect(
			classifyFileField(makeFileField({ label: "Cover Letter", id: "cl_md", accept: ".markdown" })),
		).toBe("cover_letter");
		expect(
			classifyFileField(makeFileField({ label: "Upload Document", id: "doc_md", accept: ".md" })),
		).toBe("generic_document");
	});

	test("distillDom and ATS adapters accept non-PDF document resume inputs (.docx,.doc, .txt,.rtf, .md) while preserving runtime payload validation", async () => {
		const win = new Window({ url: "https://boards.greenhouse.io/acme/jobs/777" });
		win.document.write(`
			<html><body>
				<form id="application_form">
					<label for="resume">Resume (DOCX/DOC)</label>
					<input id="resume" name="resume" type="file" accept=".docx,.doc" />
					<label for="resume_md">Resume (Markdown)</label>
					<input id="resume_md" name="resume_md" type="file" accept=".md,text/markdown" />
					<label for="resume_txt">Resume (Plain Text / RTF)</label>
					<input id="resume_txt" name="resume_txt" type="file" accept=".txt,.rtf" />
				</form>
			</body></html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;

		const summary = distillDom(doc, "https://boards.greenhouse.io/acme/jobs/777");
		expect(summary.hasFileInput).toBe(true);
		expect(summary.hasDocumentFileInput).toBe(true);

		const docxField = summary.fields.find((f) => f.id === "resume");
		const mdField = summary.fields.find((f) => f.id === "resume_md");
		const txtField = summary.fields.find((f) => f.id === "resume_txt");
		expect(docxField?.fileCategory).toBe("resume");
		expect(mdField?.fileCategory).toBe("resume");
		expect(txtField?.fileCategory).toBe("resume");

		if (!docxField || !mdField || !txtField) {
			throw new Error("Expected non-PDF resume fields");
		}
		expect(resolveGenericCanonicalKey(docxField)).toBe("resumeFile");
		expect(resolveGenericCanonicalKey(mdField)).toBe("resumeFile");
		expect(resolveGenericCanonicalKey(txtField)).toBe("resumeFile");
		expect(greenhouseAdapter.resolveCanonicalKey(docxField)).toBe("resumeFile");
		expect(resolveMappedCanonicalKey(docxField, BASE_ATS_FIELD_MAP)).toBe("resumeFile");
		expect(
			workdayAdapter.resolveCanonicalKey(
				makeFileField({
					id: "wd-docx-resume",
					automationId: "file-upload-input-ref",
					label: "Resume",
					accept: ".docx,.doc",
				}),
			),
		).toBe("resumeFile");

		// Runtime validation in replaceOrAttachFile still blocks mismatched payloads (e.g. PDF into .docx-only input)
		const docxInput = doc.getElementById("resume") as HTMLInputElement;
		const pdfAttachResult = await replaceOrAttachFile(docxInput, {
			fileName: "resume.pdf",
			mimeType: "application/pdf",
			base64Chunks: [SAMPLE_PDF_BASE64],
		});
		expect(pdfAttachResult).toBe("failed");

		const docxAttachResult = await replaceOrAttachFile(docxInput, {
			fileName: "resume.docx",
			mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
			base64Chunks: [btoa("PK\x03\x04docx-payload")],
		});
		expect(docxAttachResult).toBe("attached");
	});

	test("distillDom persists fileCategory for Workday coverLetterSection so selectFileUploadTargetField selects it without ancestor tokens", async () => {
		const win = new Window({ url: "https://acme.myworkdayjobs.com/en-US/careers/job/456" });
		win.document.write(`
			<html><body>
				<form>
					<div data-automation-id="resumeSection">
						<input id="wd-resume-input" data-automation-id="file-upload-input-ref" type="file" accept=".pdf,.doc,.docx" />
					</div>
					<div data-automation-id="coverLetterSection">
						<input id="wd-cover-input" data-automation-id="file-upload-input-ref" type="file" accept=".pdf,.doc,.docx" />
					</div>
				</form>
			</body></html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;
		const url = "https://acme.myworkdayjobs.com/en-US/careers/job/456";

		const summary = distillDom(doc, url);
		const resumeField = summary.fields.find((f) => f.id === "wd-resume-input");
		const coverField = summary.fields.find((f) => f.id === "wd-cover-input");

		expect(summary.hasDocumentFileInput).toBe(true);
		expect(resumeField?.fileCategory).toBe("resume");
		expect(coverField?.fileCategory).toBe("cover_letter");

		// selectFileUploadTargetField now resolves the Workday cover letter field using persisted fileCategory
		const selectedCover = selectFileUploadTargetField(summary.fields, "cover_letter", {
			fileName: "cover-letter.pdf",
			mimeType: "application/pdf",
		});
		expect(selectedCover?.id).toBe("wd-cover-input");
		if (!resumeField || !coverField) {
			throw new Error("Expected Workday resume and cover letter fields");
		}
		expect(isCoverLetterFileField(coverField)).toBe(true);
		expect(
			workdayAdapter.resolveCanonicalKey(coverField, doc.getElementById("wd-cover-input")),
		).toBeNull();
		expect(
			workdayAdapter.resolveCanonicalKey(resumeField, doc.getElementById("wd-resume-input")),
		).toBe("resumeFile");
	});
});

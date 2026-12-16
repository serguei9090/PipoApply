import type { CandidateProfile, DetectedField, DictionaryEntry, FillSource } from "../schema";
import type { CanonicalFieldKey } from "./adapters/types";
import { fillCombobox } from "./comboboxFiller";
import { matchDictionaryEntry } from "./dictionaryMatcher";
import { detectAdapter, distillDom, normalizeLabel } from "./domDistiller";

export interface ResumeFilePayload {
	fileName: string;
	mimeType: string;
	base64Chunks: string[];
}

export interface FillProgressEvent {
	completed: number;
	total: number;
	currentLabel: string;
}

export interface FieldFillOutcome {
	fieldId: string;
	label: string;
	status: "filled" | "skipped" | "needs_manual" | "unmatched";
	source: FillSource;
	valueApplied?: string;
}

export interface FillFormOptions {
	profile: CandidateProfile;
	dictionary?: readonly DictionaryEntry[];
	resumeFile?: ResumeFilePayload | null;
	coverLetterFile?: ResumeFilePayload | null;
	overwriteExisting?: boolean;
	delayRangeMs?: [number, number];
	comboboxTimeoutMs?: number;
	signal?: AbortSignal;
	frameId?: number;
	onProgress?: (event: FillProgressEvent) => void;
}

export interface FillFormResult {
	filledCount: number;
	totalCount: number;
	missingFields: DetectedField[];
	cancelled: boolean;
	hasCaptcha: boolean;
	outcomes: FieldFillOutcome[];
}

function getWindow(el: Element): Window & typeof globalThis {
	return (el.ownerDocument?.defaultView ?? globalThis) as unknown as Window & typeof globalThis;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	if (ms <= 0) return Promise.resolve();
	return new Promise((resolve) => {
		if (signal?.aborted) {
			resolve();
			return;
		}
		const onAbort = () => {
			clearTimeout(timer);
			resolve();
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

function randomDelayMs(range: [number, number]): number {
	const [min, max] = range;
	if (max <= 0) return 0;
	if (max <= min) return min;
	return Math.floor(min + Math.random() * (max - min + 1));
}

/**
 * React/Vue/Angular-safe native value setter.
 * Non-focus-stealing: dispatches synthetic focus/input/change/blur without calling window.focus().
 */
export function setNativeValue(
	element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
	value: string,
): void {
	const win = getWindow(element);
	const tag = element.tagName.toLowerCase();

	let proto: object = win.HTMLInputElement.prototype;
	if (tag === "textarea") proto = win.HTMLTextAreaElement.prototype;
	else if (tag === "select") proto = win.HTMLSelectElement.prototype;

	element.dispatchEvent(new win.Event("focus", { bubbles: false }));

	const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
	if (descriptor?.set) {
		descriptor.set.call(element, value);
	} else {
		element.value = value;
	}

	element.dispatchEvent(new win.Event("input", { bubbles: true }));
	element.dispatchEvent(new win.Event("change", { bubbles: true }));
	element.dispatchEvent(new win.Event("blur", { bubbles: false }));
}

function setCheckboxValue(input: HTMLInputElement, checked: boolean): void {
	const win = getWindow(input);
	input.dispatchEvent(new win.Event("focus", { bubbles: false }));
	const descriptor = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "checked");
	if (descriptor?.set) {
		descriptor.set.call(input, checked);
	} else {
		input.checked = checked;
	}
	input.dispatchEvent(new win.Event("input", { bubbles: true }));
	input.dispatchEvent(new win.Event("change", { bubbles: true }));
	input.dispatchEvent(new win.Event("blur", { bubbles: false }));
}

function selectBestOption(select: HTMLSelectElement, targetValue: string): string | null {
	const normTarget = normalizeLabel(targetValue);
	if (!normTarget) return null;

	const options = Array.from(select.options);
	// Exact value or text match
	let match = options.find(
		(opt) =>
			normalizeLabel(opt.textContent ?? "") === normTarget ||
			normalizeLabel(opt.value) === normTarget,
	);
	// StartsWith / Includes fallback
	if (!match) {
		match = options.find((opt) => {
			const text = normalizeLabel(opt.textContent ?? "");
			return text.length > 0 && (text.includes(normTarget) || normTarget.includes(text));
		});
	}

	if (!match) return null;
	setNativeValue(select, match.value);
	return match.textContent?.trim() || match.value;
}

function selectRadioOption(doc: Document, groupName: string, targetValue: string): string | null {
	const normTarget = normalizeLabel(targetValue);
	if (!normTarget) return null;

	const radios = Array.from(
		doc.querySelectorAll<HTMLInputElement>(
			`input[type="radio"][name="${groupName.replace(/"/g, '\\"')}"]`,
		),
	);

	for (const radio of radios) {
		const id = radio.getAttribute("id");
		const labelText =
			(id ? doc.querySelector(`label[for="${id.replace(/"/g, '\\"')}"]`)?.textContent : null) ??
			radio.closest("label")?.textContent ??
			radio.value;
		const normOpt = normalizeLabel(labelText ?? "");
		const normVal = normalizeLabel(radio.value);
		if (
			normOpt === normTarget ||
			normVal === normTarget ||
			(normOpt && (normOpt.includes(normTarget) || normTarget.includes(normOpt)))
		) {
			radio.click();
			if (!radio.checked) {
				setCheckboxValue(radio, true);
			}
			return labelText?.trim() || radio.value;
		}
	}

	return null;
}

function decodeBase64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
	const binary = atob(base64);
	const buffer = new ArrayBuffer(binary.length);
	const bytes = new Uint8Array(buffer);
	for (let i = 0; i < binary.length; i += 1) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}

export async function replaceOrAttachFile(
	input: HTMLInputElement,
	fileData: ResumeFilePayload,
	signal?: AbortSignal,
): Promise<"attached" | "already_same" | "failed"> {
	const targetName = (fileData.fileName || "resume.pdf").trim().toLowerCase();
	const currentInputFile = input.files?.[0]?.name?.trim().toLowerCase();
	if (currentInputFile && currentInputFile === targetName) {
		return "already_same";
	}

	const container =
		input.closest(
			'.field, [class*="file"], [class*="upload"], [class*="attachment"], fieldset, .application-field',
		) ?? input.parentElement;

	if (container) {
		const containerText = (container.textContent ?? "").toLowerCase();
		if (containerText.includes(targetName)) {
			return "already_same";
		}

		const hasOtherFile = Boolean(currentInputFile) || /\.[a-z0-9]{2,4}\b/i.test(containerText);
		if (hasOtherFile) {
			const removeBtn = container.querySelector<HTMLElement>(
				'button[aria-label*="remove" i], button[aria-label*="delete" i], button[aria-label*="clear" i], .remove-attachment, [class*="remove"]',
			);
			if (removeBtn) {
				removeBtn.click();
				await sleep(150, signal);
			}
		}
	}

	return attachPdfFromBase64(input, fileData) ? "attached" : "failed";
}

export function attachPdfFromBase64(input: HTMLInputElement, fileData: ResumeFilePayload): boolean {
	const combined = fileData.base64Chunks.join("");
	if (!combined) return false;

	const win = getWindow(input);
	const bytes = decodeBase64ToBytes(combined);
	const FileCtor = win.File ?? File;
	const DataTransferCtor = win.DataTransfer ?? DataTransfer;

	const file = new FileCtor([bytes], fileData.fileName || "resume.pdf", {
		type: fileData.mimeType || "application/pdf",
	});
	const dt = new DataTransferCtor();
	dt.items.add(file);
	input.files = dt.files;

	input.dispatchEvent(new win.Event("input", { bubbles: true }));
	input.dispatchEvent(new win.Event("change", { bubbles: true }));
	return (input.files?.length ?? 0) > 0;
}

export function resolveProfileValue(
	canonicalKey: CanonicalFieldKey,
	profile: CandidateProfile,
	entryIndex = 0,
): string | null {
	const p = profile.personal;
	const w = profile.workAuthorization;
	const d = profile.applicationDefaults;
	const exp =
		Number.isInteger(entryIndex) && entryIndex >= 0 ? profile.experience[entryIndex] : undefined;
	const edu =
		Number.isInteger(entryIndex) && entryIndex >= 0 ? profile.education[entryIndex] : undefined;
	const eeo = profile.eeo;

	switch (canonicalKey) {
		case "firstName":
			return p.firstName || p.fullName.split(/\s+/)[0] || null;
		case "lastName":
			return p.lastName || p.fullName.split(/\s+/).slice(1).join(" ") || null;
		case "preferredName":
			return p.preferredName || p.firstName || p.fullName.split(/\s+/)[0] || null;
		case "fullName":
			return p.fullName || [p.firstName, p.lastName].filter(Boolean).join(" ") || null;
		case "email":
			return p.email || null;
		case "phone":
			return p.phone || null;
		case "location": {
			const structured = [p.city, p.state, p.country].filter(Boolean).join(", ");
			if (p.city || p.state) return structured;
			return p.location || structured || null;
		}
		case "city":
			return p.city || null;
		case "state":
			return p.state || null;
		case "country":
			return p.country || null;
		case "postalCode":
			return p.postalCode || null;
		case "linkedinUrl":
			return p.linkedinUrl || null;
		case "githubUrl":
			return p.githubUrl || null;
		case "portfolioUrl":
			return p.portfolioUrl || p.websiteUrl || null;
		case "websiteUrl":
			return p.websiteUrl || p.portfolioUrl || null;
		case "authorizedInUS":
			return w.authorizedInUS ? "Yes" : "No";
		case "requiresSponsorship":
			return w.requiresSponsorship ? "Yes" : "No";
		case "visaStatus":
			return w.visaStatus || null;
		case "willingToRelocate":
			return w.willingToRelocate ? "Yes" : "No";
		case "remotePreference":
			return w.remotePreference || null;
		case "noticePeriod":
			return w.noticePeriod || null;
		case "salaryExpectation":
			return d.salaryExpectation || w.salaryExpectation || null;
		case "referralSource":
			return d.referralSource || null;
		case "underNonCompete":
			return d.underNonCompete ? "Yes" : "No";
		case "previouslyEmployed":
			return d.previouslyEmployed ? "Yes" : "No";
		case "referredBy":
			return d.referredBy || null;
		case "currentCompany":
			return exp?.company || null;
		case "currentTitle":
			return exp?.title || null;
		case "school":
			return edu?.school || null;
		case "degree":
			return edu?.degree || null;
		case "fieldOfStudy":
			return edu?.fieldOfStudy || null;
		case "gender":
			return eeo.gender || null;
		case "raceEthnicity":
			return eeo.raceEthnicity || null;
		case "veteranStatus":
			return eeo.veteranStatus || null;
		case "disabilityStatus":
			return eeo.disabilityStatus || null;
		case "sexualOrientation":
			return eeo.sexualOrientation || null;
		case "resumeFile":
			return null;
	}
}

function parseBooleanString(value: string): boolean {
	return /^(true|yes|1|checked|agree)$/i.test(value.trim());
}

const MAX_REPEATER_ADD_CLICKS = 10;

function isNodeVisible(el: Element): boolean {
	if (el.hasAttribute("disabled")) return false;
	let current: Element | null = el;
	while (current) {
		if (
			current.hasAttribute("hidden") ||
			current.getAttribute("aria-hidden") === "true" ||
			(current as HTMLElement).style?.display === "none" ||
			(current as HTMLElement).style?.visibility === "hidden"
		) {
			return false;
		}
		current = current.parentElement;
	}
	return true;
}

function countRenderedWorkdayRows(
	section: Element,
	prefix: "workExperience" | "education",
): number {
	const rowIndices = new Set<number>();
	const fieldPattern = new RegExp(`^(?:input-\\d+-)?${prefix}-(\\d+)--`, "i");
	const containerPattern = new RegExp(`^${prefix}-(\\d+)$`, "i");

	for (const el of Array.from(
		section.querySelectorAll(
			'input, textarea, select, [role="combobox"], button[aria-haspopup="listbox"]',
		),
	)) {
		if (!isNodeVisible(el)) continue;
		for (const candidate of [el.getAttribute("id"), el.getAttribute("name")]) {
			if (!candidate) continue;
			const match = candidate.match(fieldPattern);
			if (match?.[1]) {
				rowIndices.add(Number.parseInt(match[1], 10));
				break;
			}
		}
	}

	if (rowIndices.size === 0) {
		for (const el of Array.from(section.querySelectorAll("[data-automation-id]"))) {
			if (!isNodeVisible(el)) continue;
			const aid = el.getAttribute("data-automation-id") ?? "";
			const match = aid.match(containerPattern);
			if (match?.[1]) {
				rowIndices.add(Number.parseInt(match[1], 10));
			}
		}
	}

	return rowIndices.size;
}

function findVisibleWorkdayAddButton(section: Element): HTMLElement | null {
	const buttons = Array.from(section.querySelectorAll<HTMLElement>('button, [role="button"]'));
	for (const btn of buttons) {
		if (!isNodeVisible(btn)) continue;
		if (btn.getAttribute("aria-haspopup") === "listbox") continue;
		const automationId = (btn.getAttribute("data-automation-id") ?? "").trim();
		if (/^(?:add|add-button|addanother|add\s+another)$/i.test(automationId)) {
			return btn;
		}
		const label = (btn.getAttribute("aria-label") ?? btn.textContent ?? "").trim();
		if (/^add(?:\s+another)?(?:\s+(?:work\s+experience|education))?$/i.test(label)) {
			return btn;
		}
	}
	return null;
}

async function expandWorkdayRepeaters(
	doc: Document,
	profile: CandidateProfile,
	delayRangeMs: [number, number],
	signal?: AbortSignal,
): Promise<boolean> {
	const specs: Array<{
		selector: string;
		prefix: "workExperience" | "education";
		targetCount: number;
	}> = [
		{
			selector: '[data-automation-id="workExperienceSection"]',
			prefix: "workExperience",
			targetCount: profile.experience.length,
		},
		{
			selector: '[data-automation-id="educationSection"]',
			prefix: "education",
			targetCount: profile.education.length,
		},
	];

	let expanded = false;

	for (const spec of specs) {
		if (signal?.aborted) break;
		if (spec.targetCount <= 0) continue;

		const section = doc.querySelector(spec.selector);
		if (!section || !isNodeVisible(section)) continue;

		let renderedCount = countRenderedWorkdayRows(section, spec.prefix);
		let clicks = 0;

		while (
			renderedCount < spec.targetCount &&
			clicks < MAX_REPEATER_ADD_CLICKS &&
			!signal?.aborted
		) {
			const addBtn = findVisibleWorkdayAddButton(section);
			if (!addBtn) break;

			addBtn.click();
			clicks += 1;

			const waitMs = delayRangeMs[0] > 0 ? Math.min(delayRangeMs[0], 100) : 0;
			if (waitMs > 0) {
				await sleep(waitMs, signal);
			} else {
				await Promise.resolve();
			}

			const nextRenderedCount = countRenderedWorkdayRows(section, spec.prefix);
			if (nextRenderedCount <= renderedCount) {
				break;
			}
			renderedCount = nextRenderedCount;
			expanded = true;
		}
	}

	return expanded;
}

/**
 * Deterministically fills an ATS form using profile, dictionary, and resume file.
 * Never auto-submits any form.
 */
export async function fillForm(
	doc: Document,
	url: string,
	options: FillFormOptions,
): Promise<FillFormResult> {
	const {
		profile,
		dictionary = [],
		resumeFile = null,
		coverLetterFile = null,
		overwriteExisting = false,
		delayRangeMs = [60, 140],
		comboboxTimeoutMs = 1500,
		signal,
		frameId = 0,
		onProgress,
	} = options;

	// If Greenhouse/ATS unmounted the resume <input type="file"> while showing an attached filename + "×",
	// locate the attached filename text directly (class-name-agnostic) and click its nearby remove button.
	if (resumeFile?.fileName) {
		const targetName = resumeFile.fileName.trim().toLowerCase();
		const candidates = Array.from(doc.querySelectorAll<HTMLElement>("span, p, div, a, li"));
		for (const node of candidates) {
			if (node.children.length > 2) continue;
			const ownText = (node.textContent ?? "").trim();
			if (!ownText || ownText.length > 140) continue;
			if (!/\.(pdf|docx?|txt|rtf)$/i.test(ownText)) continue;
			if (ownText.toLowerCase().includes(targetName)) break;

			// Walk up to 4 ancestors to confirm this is the Resume/CV section and find the "×" remove button
			let ancestor: HTMLElement | null = node.parentElement;
			let clicked = false;
			for (let depth = 0; depth < 4 && ancestor; depth += 1) {
				const ctxText = (ancestor.textContent ?? "").toLowerCase();
				if (/\bresume\b|\bcv\b/.test(ctxText)) {
					const buttons = Array.from(
						ancestor.querySelectorAll<HTMLElement>('button, [role="button"]'),
					);
					const removeBtn = buttons.find((btn) => {
						const label = `${btn.getAttribute("aria-label") ?? ""} ${btn.textContent ?? ""}`
							.trim()
							.toLowerCase();
						if (/attach|upload|google drive|dropbox|enter manually|choose/.test(label)) {
							return false;
						}
						return (
							label === "" ||
							label === "×" ||
							label === "x" ||
							/remove|delete|clear|close/.test(label)
						);
					});
					if (removeBtn) {
						removeBtn.click();
						await sleep(250, signal);
						clicked = true;
						break;
					}
				}
				ancestor = ancestor.parentElement;
			}
			if (clicked) break;
		}
	}

	let summary = distillDom(doc, url, frameId);
	const adapter = detectAdapter(url, doc);

	if (adapter.platform === "workday") {
		const didExpand = await expandWorkdayRepeaters(doc, profile, delayRangeMs, signal);
		if (signal?.aborted) {
			return {
				filledCount: 0,
				totalCount: summary.fields.length,
				missingFields: [],
				cancelled: true,
				hasCaptcha: summary.hasCaptcha,
				outcomes: [],
			};
		}
		if (didExpand) {
			summary = distillDom(doc, url, frameId);
		}
	}

	const outcomes: FieldFillOutcome[] = [];
	const missingFields: DetectedField[] = [];
	let filledCount = 0;
	let completed = 0;
	const total = summary.fields.length;

	for (const field of summary.fields) {
		if (signal?.aborted) {
			return {
				filledCount,
				totalCount: total,
				missingFields,
				cancelled: true,
				hasCaptcha: summary.hasCaptcha,
				outcomes,
			};
		}

		onProgress?.({ completed, total, currentLabel: field.label || field.name });

		// Respect existing values unless overwriteExisting is enabled (file inputs check filename match below)
		if (field.filled && !overwriteExisting && field.kind !== "file") {
			outcomes.push({
				fieldId: field.fieldId,
				label: field.label,
				status: "skipped",
				source: "manual",
			});
			completed += 1;
			continue;
		}

		const el = field.selector ? doc.querySelector(field.selector) : null;
		if (!el) {
			if (field.required) missingFields.push(field);
			outcomes.push({
				fieldId: field.fieldId,
				label: field.label,
				status: "unmatched",
				source: "none",
			});
			completed += 1;
			continue;
		}

		// 1. File input handling (Resume PDF & paired Cover Letter — smart swap on variant change)
		if (field.kind === "file") {
			const canonicalKey = adapter.resolveCanonicalKey(field);
			const isCoverLetter = field.normalizedLabel.includes("cover letter");
			const targetPayload =
				canonicalKey === "resumeFile" ? resumeFile : isCoverLetter ? coverLetterFile : null;

			if (targetPayload) {
				const fileRes = await replaceOrAttachFile(el as HTMLInputElement, targetPayload, signal);
				if (fileRes === "attached") {
					filledCount += 1;
					outcomes.push({
						fieldId: field.fieldId,
						label: field.label,
						status: "filled",
						source: "resume",
						valueApplied: targetPayload.fileName,
					});
				} else if (fileRes === "already_same") {
					outcomes.push({
						fieldId: field.fieldId,
						label: field.label,
						status: "skipped",
						source: "resume",
					});
				} else {
					if (field.required) missingFields.push(field);
					outcomes.push({
						fieldId: field.fieldId,
						label: field.label,
						status: "needs_manual",
						source: "none",
					});
				}
			} else if (!field.filled) {
				if (field.required) missingFields.push(field);
				outcomes.push({
					fieldId: field.fieldId,
					label: field.label,
					status: "unmatched",
					source: "none",
				});
			}
			completed += 1;
			await sleep(randomDelayMs(delayRangeMs), signal);
			continue;
		}

		// 2. Resolve value: Dictionary (3-tier) -> Adapter Canonical Profile
		let valueToApply: string | null = null;
		let source: FillSource = "none";

		const dictMatch = matchDictionaryEntry(field, dictionary, adapter);
		if (dictMatch) {
			valueToApply = dictMatch.entry.answerValue;
			source = "dictionary";
		} else {
			const canonicalKey = adapter.resolveCanonicalKey(field);
			if (canonicalKey) {
				const repeaterIndex = adapter.resolveRepeaterIndex?.(field) ?? 0;
				const profileVal = resolveProfileValue(canonicalKey, profile, repeaterIndex);
				if (profileVal !== null) {
					valueToApply = profileVal;
					source = "profile";
				}
			}
		}

		if (valueToApply === null || valueToApply === "") {
			if (field.required) missingFields.push(field);
			outcomes.push({
				fieldId: field.fieldId,
				label: field.label,
				status: "unmatched",
				source: "none",
			});
			completed += 1;
			continue;
		}

		// Apply maxLength truncation if applicable
		if (field.maxLength && valueToApply.length > field.maxLength) {
			valueToApply = valueToApply.slice(0, field.maxLength);
		}

		// 3. Dispatch field-kind-specific fill
		if (field.kind === "combobox") {
			const res = await fillCombobox(el as HTMLElement, valueToApply, {
				timeoutMs: comboboxTimeoutMs,
				preferFirstMatch: field.normalizedLabel.includes("location"),
				signal,
			});
			if (res.status === "cancelled") {
				return {
					filledCount,
					totalCount: total,
					missingFields,
					cancelled: true,
					hasCaptcha: summary.hasCaptcha,
					outcomes,
				};
			}
			if (res.status === "filled") {
				filledCount += 1;
				outcomes.push({
					fieldId: field.fieldId,
					label: field.label,
					status: "filled",
					source,
					valueApplied: res.matchedText ?? valueToApply,
				});
			} else {
				if (field.required) missingFields.push(field);
				outcomes.push({
					fieldId: field.fieldId,
					label: field.label,
					status: "needs_manual",
					source: "none",
				});
			}
		} else if (field.kind === "select") {
			const applied = selectBestOption(el as HTMLSelectElement, valueToApply);
			if (applied) {
				filledCount += 1;
				outcomes.push({
					fieldId: field.fieldId,
					label: field.label,
					status: "filled",
					source,
					valueApplied: applied,
				});
			} else {
				if (field.required) missingFields.push(field);
				outcomes.push({
					fieldId: field.fieldId,
					label: field.label,
					status: "needs_manual",
					source: "none",
				});
			}
		} else if (field.kind === "radio") {
			const applied = selectRadioOption(doc, field.name, valueToApply);
			if (applied) {
				filledCount += 1;
				outcomes.push({
					fieldId: field.fieldId,
					label: field.label,
					status: "filled",
					source,
					valueApplied: applied,
				});
			} else {
				if (field.required) missingFields.push(field);
				outcomes.push({
					fieldId: field.fieldId,
					label: field.label,
					status: "needs_manual",
					source: "none",
				});
			}
		} else if (field.kind === "checkbox") {
			const boolVal = parseBooleanString(valueToApply);
			const yesnoGroup = el.closest('.ashby-application-form-input-yesno, [class*="yesno"]');
			const yesnoBtn = yesnoGroup?.querySelector<HTMLElement>(
				`button[data-option="${boolVal ? "yes" : "no"}"]`,
			);
			if (yesnoBtn) {
				yesnoBtn.click();
			} else if (el.getAttribute("role") === "checkbox") {
				const isChecked = el.getAttribute("aria-checked") === "true";
				if (isChecked !== boolVal) {
					(el as HTMLElement).click();
				}
			} else {
				const cb = el as HTMLInputElement;
				if (cb.checked !== boolVal) {
					cb.click();
				}
				if (cb.checked !== boolVal) {
					setCheckboxValue(cb, boolVal);
				}
			}
			filledCount += 1;
			outcomes.push({
				fieldId: field.fieldId,
				label: field.label,
				status: "filled",
				source,
				valueApplied: valueToApply,
			});
		} else {
			setNativeValue(el as HTMLInputElement | HTMLTextAreaElement, valueToApply);
			filledCount += 1;
			outcomes.push({
				fieldId: field.fieldId,
				label: field.label,
				status: "filled",
				source,
				valueApplied: valueToApply,
			});
		}

		completed += 1;
		onProgress?.({ completed, total, currentLabel: field.label || field.name });

		if (completed < total) {
			await sleep(randomDelayMs(delayRangeMs), signal);
		}
	}

	return {
		filledCount,
		totalCount: total,
		missingFields,
		cancelled: Boolean(signal?.aborted),
		hasCaptcha: summary.hasCaptcha,
		outcomes,
	};
}

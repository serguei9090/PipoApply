import {
	type DetectedField,
	type FieldKind,
	type FrameScanSummary,
	FrameScanSummarySchema,
} from "../schema";
import { ashbyAdapter } from "./adapters/ashby";
import { bamboohrAdapter } from "./adapters/bamboohr";
import { genericAdapter } from "./adapters/generic";
import { greenhouseAdapter } from "./adapters/greenhouse";
import { icimsAdapter } from "./adapters/icims";
import { leverAdapter } from "./adapters/lever";
import { ripplingAdapter } from "./adapters/rippling";
import { smartrecruitersAdapter } from "./adapters/smartrecruiters";
import { taleoAdapter } from "./adapters/taleo";
import type { AtsAdapter } from "./adapters/types";
import { workableAdapter } from "./adapters/workable";
import { workdayAdapter } from "./adapters/workday";
import { getWindow, isElementVisible } from "./domUtils";
import { normalizeLabel } from "./normalizeLabel";

const ADAPTERS: readonly AtsAdapter[] = [
	greenhouseAdapter,
	leverAdapter,
	ashbyAdapter,
	workdayAdapter,
	icimsAdapter,
	smartrecruitersAdapter,
	bamboohrAdapter,
	taleoAdapter,
	ripplingAdapter,
	workableAdapter,
	genericAdapter,
];

const EEO_PATTERN =
	/\b(gender|race|ethnicity|hispanic|latino|veteran|disabilit(y|ies)|sexual[\s_-]*orientation|demographic|equal\s+employment|eeo)\b/i;

const OPEN_ENDED_PATTERN =
	/\b(why\s+(do\s+you|are\s+you|this)|tell\s+us|describe|cover\s+letter|additional\s+information|anything\s+else|motivation|project\s+you)\b/i;

export function detectAdapter(url: string, doc: Document): AtsAdapter {
	for (const adapter of ADAPTERS) {
		if (adapter.matches(url, doc)) {
			return adapter;
		}
	}
	return genericAdapter;
}

export { normalizeLabel };

export interface GateDetectionResult {
	hasCaptcha: boolean;
	hasLoginWall: boolean;
	reasons: string[];
}

export function detectCaptchaOrLoginWall(doc: Document): GateDetectionResult {
	const reasons: string[] = [];

	// CAPTCHA & Turnstile detection
	if (
		doc.querySelector('iframe[src*="recaptcha"], .g-recaptcha, [data-sitekey][class*="recaptcha"]')
	) {
		reasons.push("recaptcha");
	}
	if (doc.querySelector('iframe[src*="hcaptcha"], .h-captcha')) {
		reasons.push("hcaptcha");
	}
	if (
		doc.querySelector(
			'iframe[src*="challenges.cloudflare.com"], .cf-turnstile, input[name="cf-turnstile-response"]',
		)
	) {
		reasons.push("turnstile");
	}

	const hasCaptcha = reasons.length > 0;

	// Login wall detection: password input without application fields (e.g., no file/resume/name)
	let hasLoginWall = false;
	const hasPasswordInput = Boolean(doc.querySelector('input[type="password"]'));
	const hasFileInput = Boolean(doc.querySelector('input[type="file"]'));
	if (hasPasswordInput && !hasFileInput) {
		const bodyText = (doc.body?.textContent ?? "").toLowerCase();
		if (/\b(sign\s*in|log\s*in|create\s+an\s+account|password)\b/.test(bodyText)) {
			hasLoginWall = true;
			reasons.push("login_wall");
		}
	}

	return { hasCaptcha, hasLoginWall, reasons };
}

function escapeCssIdent(value: string): string {
	if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
		return CSS.escape(value);
	}
	return value.replace(/([^a-zA-Z0-9_-])/g, "\\$1");
}

export function buildUniqueSelector(el: Element, doc: Document): string {
	const id = el.getAttribute("id");
	if (id) {
		const candidate = `#${escapeCssIdent(id)}`;
		if (doc.querySelectorAll(candidate).length === 1) {
			return candidate;
		}
	}

	const name = el.getAttribute("name");
	const tag = el.tagName.toLowerCase();
	if (name) {
		const candidate = `${tag}[name="${name.replace(/"/g, '\\"')}"]`;
		if (doc.querySelectorAll(candidate).length === 1) {
			return candidate;
		}
	}

	const testId = el.getAttribute("data-testid") ?? el.getAttribute("data-qa");
	if (testId) {
		const attr = el.hasAttribute("data-testid") ? "data-testid" : "data-qa";
		const candidate = `[${attr}="${testId.replace(/"/g, '\\"')}"]`;
		if (doc.querySelectorAll(candidate).length === 1) {
			return candidate;
		}
	}

	// Build hierarchical nth-of-type selector
	const parts: string[] = [];
	let current: Element | null = el;
	while (current && current.nodeType === 1 && current !== doc.documentElement) {
		const currTag = current.tagName.toLowerCase();
		const parent: Element | null = current.parentElement;
		if (!parent) {
			parts.unshift(currTag);
			break;
		}
		const siblings = Array.from(parent.children).filter(
			(child) => child.tagName === current?.tagName,
		);
		if (siblings.length === 1) {
			parts.unshift(currTag);
		} else {
			const idx = siblings.indexOf(current) + 1;
			parts.unshift(`${currTag}:nth-of-type(${idx})`);
		}
		current = parent;
	}

	return parts.join(" > ");
}

function isControlVisible(el: Element, isFileInput: boolean): boolean {
	// File inputs are frequently visually hidden behind custom upload buttons on ATS forms,
	// so skip self-level hidden/display:none checks, but still enforce disabled and ancestor visibility.
	if (isFileInput) {
		if (el.hasAttribute("disabled")) return false;
		return isElementVisible(el, { checkSelf: false, checkAncestorVisibility: false });
	}
	return isElementVisible(el, { checkAncestorVisibility: false });
}

const REQUIRED_LABEL_CLASS_RE = /(?:^|_)required(?:_|$)/i;

function elementHasRequiredMarker(labelEl: Element): boolean {
	for (const cls of Array.from(labelEl.classList)) {
		if (REQUIRED_LABEL_CLASS_RE.test(cls)) {
			return true;
		}
	}

	const win = getWindow(labelEl);
	if (typeof win.getComputedStyle === "function") {
		try {
			const afterContent = win.getComputedStyle(labelEl, "::after")?.content ?? "";
			if (
				afterContent &&
				afterContent !== "none" &&
				afterContent !== "normal" &&
				afterContent.includes("*")
			) {
				return true;
			}
		} catch {
			// Ignore getComputedStyle errors on pseudo-elements
		}
	}

	return false;
}

function hasRequiredLabelIndicator(el: Element, doc: Document): boolean {
	const candidates: Element[] = [];

	const id = el.getAttribute("id");
	if (id) {
		const labelFor = doc.querySelector(`label[for="${escapeCssIdent(id)}"]`);
		if (labelFor) candidates.push(labelFor);
	}

	const wrappingLabel = el.closest("label");
	if (wrappingLabel) candidates.push(wrappingLabel);

	const labelledBy = el.getAttribute("aria-labelledby");
	if (labelledBy) {
		for (const refId of labelledBy.split(/\s+/)) {
			const refEl = refId ? doc.getElementById(refId) : null;
			if (refEl) candidates.push(refEl);
		}
	}

	const fieldsetLegend = el.closest("fieldset")?.querySelector("legend");
	if (fieldsetLegend) candidates.push(fieldsetLegend);

	const wrapper = el.closest(
		".field, .application-field, .application-question, .ashby-application-form-field-entry, fieldset, [class*='field']",
	);
	if (wrapper) {
		for (const labelEl of Array.from(
			wrapper.querySelectorAll(
				"label, legend, .application-label, [class*='label'], [class*='question-title']",
			),
		)) {
			if (!labelEl.contains(el)) {
				candidates.push(labelEl);
			}
		}
	}

	return candidates.some((candidate) => elementHasRequiredMarker(candidate));
}

function resolveFieldLabel(el: Element, doc: Document): string {
	const id = el.getAttribute("id");
	if (id) {
		const labelFor = doc.querySelector(`label[for="${id.replace(/"/g, '\\"')}"]`);
		if (labelFor?.textContent?.trim()) {
			return labelFor.textContent.trim();
		}
	}

	const wrappingLabel = el.closest("label");
	if (wrappingLabel) {
		const clone = wrappingLabel.cloneNode(true) as Element;
		for (const ctrl of clone.querySelectorAll("input, select, textarea, button")) {
			ctrl.remove();
		}
		const text = clone.textContent?.trim();
		if (text) return text;
	}

	const labelledBy = el.getAttribute("aria-labelledby");
	if (labelledBy) {
		const texts = labelledBy
			.split(/\s+/)
			.map((refId) => doc.getElementById(refId)?.textContent?.trim() ?? "")
			.filter(Boolean);
		if (texts.length > 0) return texts.join(" ");
	}

	const ariaLabel = el.getAttribute("aria-label")?.trim();
	if (ariaLabel) return ariaLabel;

	// Check common ATS field wrapper containers
	const wrapper = el.closest(
		".field, .application-field, .application-question, .ashby-application-form-field-entry, fieldset, [class*='field']",
	);
	if (wrapper) {
		const wrapperLabel = wrapper.querySelector(
			"label, legend, .application-label, [class*='label']",
		);
		if (wrapperLabel && !wrapperLabel.contains(el) && wrapperLabel.textContent?.trim()) {
			return wrapperLabel.textContent.trim();
		}
	}

	const placeholder = el.getAttribute("placeholder")?.trim();
	if (placeholder) return placeholder;

	return el.getAttribute("name")?.trim() ?? id ?? "";
}

function inferFieldKind(el: Element, adapter: AtsAdapter): FieldKind | null {
	const tag = el.tagName.toLowerCase();
	const role = el.getAttribute("role")?.toLowerCase();

	if (role === "combobox" || adapter.isReactSelect?.(el)) {
		return "combobox";
	}

	if (role === "radiogroup") {
		return "radio";
	}

	if (tag === "textarea") return "textarea";
	if (tag === "select") return "select";

	if (tag === "input") {
		const type = (el.getAttribute("type") ?? "text").toLowerCase();
		if (
			type === "hidden" ||
			type === "submit" ||
			type === "button" ||
			type === "reset" ||
			type === "image"
		) {
			return null;
		}
		switch (type) {
			case "email":
				return "email";
			case "tel":
				return "tel";
			case "url":
				return "url";
			case "number":
				return "number";
			case "radio":
				return "radio";
			case "checkbox":
				return "checkbox";
			case "file":
				return "file";
			case "date":
				return "date";
			default:
				return "text";
		}
	}

	if (el.getAttribute("role") === "checkbox") {
		return "checkbox";
	}

	return null;
}

function extractOptions(el: Element, kind: FieldKind, doc: Document): string[] {
	if (kind === "select") {
		return Array.from((el as HTMLSelectElement).options)
			.map((opt) => opt.textContent?.trim() ?? opt.value)
			.filter((text) => text.length > 0 && !/^(select|choose|--)/i.test(text));
	}

	if (kind === "combobox") {
		const controlsId = el.getAttribute("aria-controls") ?? el.getAttribute("aria-owns");
		if (controlsId) {
			const listbox = doc.getElementById(controlsId);
			if (listbox) {
				return Array.from(listbox.querySelectorAll('[role="option"]'))
					.map((opt) => opt.textContent?.trim() ?? "")
					.filter(Boolean);
			}
		}
	}

	return [];
}

const PLACEHOLDER_VALUE_REGEX =
	/^(?:select(?:\s+one)?\.{0,3}|choose\.{0,3}|search(?:\s+for\s+\w+)?|--)$/i;

export interface ReadComboboxValueOptions {
	fallbackToTextContent?: boolean;
	filterInputPlaceholder?: boolean;
}

export interface ReadFieldValueOptions {
	kind?: FieldKind;
	doc?: Document;
	checkboxFormat?: "boolean" | "yesNo";
	comboboxTextFallback?: boolean;
	ignoreEmptySelectValue?: boolean;
}

export function isComboboxElement(el: Element): boolean {
	return (
		el.getAttribute("role")?.toLowerCase() === "combobox" ||
		el.getAttribute("aria-haspopup")?.toLowerCase() === "listbox" ||
		el.closest('[role="combobox"], button[aria-haspopup="listbox"]') !== null
	);
}

export function readComboboxValue(el: Element, options?: ReadComboboxValueOptions): string {
	const fallbackToTextContent = options?.fallbackToTextContent ?? false;
	const filterInputPlaceholder = options?.filterInputPlaceholder ?? true;

	const combobox =
		el.getAttribute("role")?.toLowerCase() === "combobox" ||
		el.getAttribute("aria-haspopup")?.toLowerCase() === "listbox"
			? el
			: (el.closest('[role="combobox"], button[aria-haspopup="listbox"]') ?? el);
	const container =
		combobox.closest(
			'.select__control, [class*="select__control"], [class*="select-control"], [class*="Control"], .select-shell, .select__container, [class*="select-container"], [class*="value-container"]',
		) ??
		combobox.parentElement?.parentElement ??
		combobox.parentElement;

	if (container) {
		const singleValueEl = container.querySelector(
			'.select__single-value, [class*="single-value"], [class*="singleValue"], [class*="multi-value__label"]',
		);
		const text = singleValueEl?.textContent?.trim() ?? "";
		if (text && !PLACEHOLDER_VALUE_REGEX.test(text)) {
			return text;
		}
	}

	if (combobox.tagName.toLowerCase() === "button") {
		const text = combobox.textContent?.trim() ?? "";
		if (text && !PLACEHOLDER_VALUE_REGEX.test(text)) {
			return text;
		}
		return "";
	}

	if ("value" in combobox && typeof (combobox as HTMLInputElement).value === "string") {
		const val = (combobox as HTMLInputElement).value.trim();
		if (val && (!filterInputPlaceholder || !PLACEHOLDER_VALUE_REGEX.test(val))) {
			return val;
		}
		return "";
	}

	if (fallbackToTextContent) {
		const text = combobox.textContent?.trim() ?? "";
		if (text && (!filterInputPlaceholder || !PLACEHOLDER_VALUE_REGEX.test(text))) {
			return text;
		}
	}

	return "";
}

function extractAriaRadioLabel(el: Element): string {
	return (
		el.textContent?.trim() ||
		el.getAttribute("aria-label")?.trim() ||
		el.getAttribute("data-value")?.trim() ||
		""
	);
}

export function readRadioGroupValue(el: Element, doc: Document | null = el.ownerDocument): string {
	if (
		el.getAttribute("role")?.toLowerCase() === "radiogroup" &&
		!el.querySelector('input[type="radio"]')
	) {
		const ariaRadios = Array.from(el.querySelectorAll('[role="radio"]'));
		const checked = ariaRadios.find((r) => r.getAttribute("aria-checked") === "true");
		return checked ? extractAriaRadioLabel(checked) : "";
	}

	const radioEl = el as HTMLInputElement;
	const groupName = el.getAttribute("name") ?? "";
	const radios =
		groupName && doc
			? Array.from(
					doc.querySelectorAll<HTMLInputElement>(
						`input[type="radio"][name="${escapeCssIdent(groupName)}"]`,
					),
				)
			: [radioEl];
	const checked = radios.find((r) => r.checked);
	if (!checked) return "";

	const checkedId = checked.getAttribute("id");
	if (checkedId && doc) {
		const labelFor = doc.querySelector<HTMLLabelElement>(
			`label[for="${escapeCssIdent(checkedId)}"]`,
		);
		const labelText = labelFor?.textContent?.trim();
		if (labelText) return labelText;
	}

	const wrappingLabel = checked.closest("label");
	if (wrappingLabel) {
		const clone = wrappingLabel.cloneNode(true) as Element;
		for (const ctrl of clone.querySelectorAll("input, select, textarea, button")) {
			ctrl.remove();
		}
		const text = clone.textContent?.trim();
		if (text) return text;
	}

	if (doc) {
		const ariaLabelledBy = checked.getAttribute("aria-labelledby");
		const ariaLabel = checked.getAttribute("aria-label")?.trim();
		if (ariaLabelledBy || ariaLabel) {
			const resolved = resolveFieldLabel(checked, doc);
			if (resolved) return resolved;
		}
	}

	return checked.value.trim();
}

export function readFieldValue(el: Element, options?: ReadFieldValueOptions): string {
	const kind = options?.kind;
	const doc = options?.doc ?? el.ownerDocument;
	const checkboxFormat = options?.checkboxFormat ?? "boolean";
	const comboboxTextFallback = options?.comboboxTextFallback ?? false;
	const ignoreEmptySelectValue = options?.ignoreEmptySelectValue ?? true;

	const tag = el.tagName.toLowerCase();
	const role = el.getAttribute("role")?.toLowerCase();
	const inputType = tag === "input" ? (el.getAttribute("type") ?? "text").toLowerCase() : "";

	if (kind === "combobox" || (!kind && isComboboxElement(el))) {
		return readComboboxValue(el, { fallbackToTextContent: comboboxTextFallback });
	}

	if (kind === "checkbox" || (!kind && (role === "checkbox" || inputType === "checkbox"))) {
		if (role === "checkbox") {
			const isChecked = el.getAttribute("aria-checked") === "true";
			if (checkboxFormat === "yesNo") {
				return isChecked ? "Yes" : "No";
			}
			return isChecked ? "true" : "";
		}
		const yesnoGroup = el.closest('.ashby-application-form-input-yesno, [class*="yesno"]');
		if (yesnoGroup) {
			const pressed = yesnoGroup.querySelector<HTMLElement>('button[aria-pressed="true"]');
			if (pressed) {
				const pressedText = pressed.textContent?.trim();
				if (pressedText) return pressedText;
				const dataOption = pressed.getAttribute("data-option");
				if (checkboxFormat === "yesNo") {
					return dataOption === "yes" ? "Yes" : "No";
				}
				return dataOption || "true";
			}
			return "";
		}
		const isChecked = (el as HTMLInputElement).checked;
		if (checkboxFormat === "yesNo") {
			return isChecked ? "Yes" : "No";
		}
		return isChecked ? "true" : "";
	}

	if (kind === "radio" || (!kind && (inputType === "radio" || role === "radiogroup"))) {
		return readRadioGroupValue(el, doc);
	}

	if (kind === "file" || (!kind && inputType === "file")) {
		const files = (el as HTMLInputElement).files;
		return files && files.length > 0 ? (files[0]?.name ?? "") : "";
	}

	if (kind === "select" || (!kind && tag === "select")) {
		const select = el as HTMLSelectElement;
		const selected = select.options[select.selectedIndex];
		if (!selected) {
			return ignoreEmptySelectValue ? "" : select.value.trim();
		}
		if (ignoreEmptySelectValue && !selected.value) return "";
		return selected.textContent?.trim() || selected.value.trim();
	}

	if ("value" in el && typeof (el as HTMLInputElement).value === "string") {
		return (el as HTMLInputElement).value.trim();
	}

	return "";
}

export const FORM_CONTROL_SELECTOR =
	'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="image"]), textarea, select, [role="combobox"], [role="checkbox"], [role="radiogroup"], button[aria-haspopup="listbox"]';

export function distillDom(doc: Document, url: string, frameId = 0): FrameScanSummary {
	const adapter = detectAdapter(url, doc);
	const metadata = adapter.extractMetadata(url, doc);
	const gate = detectCaptchaOrLoginWall(doc);

	const rawControls = Array.from(doc.querySelectorAll(FORM_CONTROL_SELECTOR));

	const fields: DetectedField[] = [];
	const seenRadioNames = new Set<string>();
	const seenElements = new Set<Element>();
	let counter = 0;

	for (const el of rawControls) {
		if (seenElements.has(el)) continue;
		seenElements.add(el);

		const kind = inferFieldKind(el, adapter);
		if (!kind) continue;
		if (!isControlVisible(el, kind === "file")) continue;
		if ((el as HTMLInputElement).disabled) continue;

		// Deduplicate radio groups by name and support ARIA radiogroups
		if (kind === "radio") {
			const isAriaRadioGroup = el.getAttribute("role")?.toLowerCase() === "radiogroup";
			if (isAriaRadioGroup) {
				// If the radiogroup wraps native radio inputs, let those inputs emit a single deduplicated field
				if (el.querySelector('input[type="radio"]')) {
					continue;
				}

				const ariaRadios = Array.from(el.querySelectorAll('[role="radio"]'));
				const options = ariaRadios.map((r) => extractAriaRadioLabel(r)).filter(Boolean);
				const currentValue = readRadioGroupValue(el, doc);
				const groupName = el.getAttribute("name") ?? "";
				const groupLabel = resolveFieldLabel(el, doc) || groupName;
				const normalizedLabel = normalizeLabel(groupLabel);
				const required =
					el.getAttribute("aria-required") === "true" ||
					ariaRadios.some((r) => r.getAttribute("aria-required") === "true") ||
					groupLabel.includes("*");

				counter += 1;
				fields.push({
					fieldId: `f-${frameId}-${counter}`,
					frameId,
					name: groupName,
					id: el.getAttribute("id") ?? "",
					automationId: el.getAttribute("data-automation-id") ?? "",
					label: groupLabel,
					normalizedLabel,
					placeholder: "",
					ariaLabel: el.getAttribute("aria-label") ?? "",
					kind: "radio",
					required,
					maxLength: null,
					options,
					currentValue,
					selector: buildUniqueSelector(el, doc),
					isEeo: EEO_PATTERN.test(groupLabel) || EEO_PATTERN.test(groupName),
					isOpenEnded: false,
					filled: currentValue.length > 0,
					fillSource: "none",
				});
				continue;
			}

			const groupName = el.getAttribute("name") ?? "";
			if (groupName && seenRadioNames.has(groupName)) {
				continue;
			}
			if (groupName) seenRadioNames.add(groupName);

			const radios = groupName
				? Array.from(
						doc.querySelectorAll<HTMLInputElement>(
							`input[type="radio"][name="${escapeCssIdent(groupName)}"]`,
						),
					)
				: [el as HTMLInputElement];

			const options = radios.map((r) => resolveFieldLabel(r, doc) || r.value).filter(Boolean);
			const currentValue = readRadioGroupValue(el, doc);

			const wrappingRadioGroup = el.closest('[role="radiogroup"]');
			const fieldsetLegend =
				el.closest("fieldset")?.querySelector("legend")?.textContent?.trim() ||
				el
					.closest(".field, .application-question, [class*='field']")
					?.querySelector("label, [class*='label']")
					?.textContent?.trim() ||
				(wrappingRadioGroup ? resolveFieldLabel(wrappingRadioGroup, doc) : "") ||
				groupName;

			const normalizedLabel = normalizeLabel(fieldsetLegend);
			const required =
				radios.some((r) => r.required || r.getAttribute("aria-required") === "true") ||
				fieldsetLegend.includes("*") ||
				hasRequiredLabelIndicator(el, doc);

			counter += 1;
			fields.push({
				fieldId: `f-${frameId}-${counter}`,
				frameId,
				name: groupName,
				id: el.getAttribute("id") ?? "",
				automationId: el.getAttribute("data-automation-id") ?? "",
				label: fieldsetLegend,
				normalizedLabel,
				placeholder: "",
				ariaLabel: el.getAttribute("aria-label") ?? "",
				kind: "radio",
				required,
				maxLength: null,
				options,
				currentValue,
				selector: buildUniqueSelector(el, doc),
				isEeo: EEO_PATTERN.test(fieldsetLegend) || EEO_PATTERN.test(groupName),
				isOpenEnded: false,
				filled: currentValue.length > 0,
				fillSource: "none",
			});
			continue;
		}

		const label = resolveFieldLabel(el, doc);
		const normalizedLabel = normalizeLabel(label);
		const name = el.getAttribute("name") ?? "";
		const id = el.getAttribute("id") ?? "";
		const automationId = el.getAttribute("data-automation-id") ?? "";
		const placeholder = el.getAttribute("placeholder") ?? "";
		const ariaLabel = el.getAttribute("aria-label") ?? "";
		const required =
			(el as HTMLInputElement).required ||
			el.getAttribute("aria-required") === "true" ||
			label.includes("*") ||
			hasRequiredLabelIndicator(el, doc);

		const maxLenAttr = el.getAttribute("maxlength");
		const parsedMaxLen = maxLenAttr ? Number.parseInt(maxLenAttr, 10) : Number.NaN;
		const maxLength = Number.isFinite(parsedMaxLen) && parsedMaxLen > 0 ? parsedMaxLen : null;

		const options = extractOptions(el, kind, doc);
		const currentValue = readFieldValue(el, { kind, doc });
		const combinedText = `${label} ${name} ${id}`;
		const isEeo = EEO_PATTERN.test(combinedText);
		const isOpenEnded = !isEeo && (kind === "textarea" || OPEN_ENDED_PATTERN.test(label));

		counter += 1;
		fields.push({
			fieldId: `f-${frameId}-${counter}`,
			frameId,
			name,
			id,
			automationId,
			label,
			normalizedLabel,
			placeholder,
			ariaLabel,
			kind,
			required,
			maxLength,
			options,
			currentValue,
			selector: buildUniqueSelector(el, doc),
			isEeo,
			isOpenEnded,
			filled: currentValue.length > 0,
			fillSource: "none",
		});
	}

	return FrameScanSummarySchema.parse({
		frameId,
		url,
		atsPlatform: adapter.platform,
		company: metadata.company,
		role: metadata.role,
		jobKey: metadata.jobKey,
		jobDescription: metadata.jobDescription,
		fieldCount: fields.length,
		requiredCount: fields.filter((f) => f.required).length,
		hasFileInput: fields.some((f) => f.kind === "file"),
		hasCaptcha: gate.hasCaptcha,
		hasLoginWall: gate.hasLoginWall,
		gateReasons: gate.reasons,
		fields,
	});
}

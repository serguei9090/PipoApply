import type { DetectedField, FieldKind } from "../schema";
import {
	YESNO_GROUP_SELECTOR,
	getWindow,
	queryDeepSelector,
	queryNamedRadiosForElement,
	setCheckboxValue,
	setNativeValue,
} from "./domUtils";

export interface FieldUndoSnapshot {
	fieldId: string;
	selector: string;
	label: string;
	kind: FieldKind;
	name: string;
	undoable: boolean;
	previousValue?: string;
	previousSelectedIndex?: number;
	previousChecked?: boolean;
	previousYesNoOption?: "yes" | "no" | null;
	previousAriaChecked?: string | null;
	previousCheckedRadioId?: string | null;
	previousCheckedRadioValue?: string | null;
	previousAriaRadioIndex?: number | null;
	previousAriaRadioId?: string | null;
	previousAriaRadioLabel?: string | null;
}

export interface UndoFillResult {
	restoredCount: number;
	skippedCount: number;
	totalCount: number;
	skippedLabels: string[];
	restoredSelectors: string[];
	restoredFieldIds: string[];
}

/**
 * Captures the pre-fill state of a form control in transient memory so the last fill run can be undone.
 */
export function captureFieldSnapshot(
	doc: Document,
	field: DetectedField,
	el: Element,
): FieldUndoSnapshot {
	const base = {
		fieldId: field.fieldId,
		selector: field.selector,
		label: field.label || field.name || field.fieldId,
		kind: field.kind,
		name: field.name,
	};

	if (field.kind === "file" || field.kind === "combobox") {
		return { ...base, undoable: false };
	}

	if (field.kind === "radio") {
		if (
			el.getAttribute("role")?.toLowerCase() === "radiogroup" &&
			!el.querySelector('input[type="radio"]')
		) {
			const ariaRadios = Array.from(el.querySelectorAll('[role="radio"]'));
			const checkedIndex = ariaRadios.findIndex((r) => r.getAttribute("aria-checked") === "true");
			const checked = checkedIndex >= 0 ? ariaRadios[checkedIndex] : null;
			const checkedLabel = checked
				? checked.textContent?.trim() ||
					checked.getAttribute("aria-label")?.trim() ||
					checked.getAttribute("data-value")?.trim() ||
					null
				: null;
			return {
				...base,
				undoable: true,
				previousAriaRadioIndex: checkedIndex >= 0 ? checkedIndex : null,
				previousAriaRadioId: checked?.getAttribute("id") || null,
				previousAriaRadioLabel: checkedLabel,
			};
		}

		const radios = field.name
			? queryNamedRadiosForElement(el, field.name, doc)
			: [el as HTMLInputElement];
		const checked = radios.find((r) => r.checked) ?? null;
		return {
			...base,
			undoable: true,
			previousCheckedRadioId: checked?.id || null,
			previousCheckedRadioValue: checked ? checked.value : null,
		};
	}

	if (field.kind === "checkbox") {
		const yesnoGroup = el.closest(YESNO_GROUP_SELECTOR);
		if (yesnoGroup) {
			const pressed = yesnoGroup.querySelector<HTMLElement>('button[aria-pressed="true"]');
			const opt = pressed?.getAttribute("data-option");
			return {
				...base,
				undoable: opt === "yes" || opt === "no",
				previousYesNoOption: opt === "yes" || opt === "no" ? opt : null,
			};
		}
		if (el.getAttribute("role") === "checkbox") {
			return {
				...base,
				undoable: true,
				previousAriaChecked: el.getAttribute("aria-checked"),
				previousChecked: el.getAttribute("aria-checked") === "true",
			};
		}
		return {
			...base,
			undoable: true,
			previousChecked: Boolean((el as HTMLInputElement).checked),
		};
	}

	// text, email, tel, url, number, date, textarea, select
	const inputEl = el as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
	return {
		...base,
		undoable: true,
		previousValue: inputEl.value ?? "",
		...(field.kind === "select"
			? { previousSelectedIndex: (el as HTMLSelectElement).selectedIndex }
			: {}),
	};
}

/**
 * Restores pre-fill values for standard controls modified during the last fill run.
 * Complex controls (comboboxes, file inputs) that cannot safely revert are left untouched and reported.
 */
export function undoFillRun(
	doc: Document,
	snapshots: readonly FieldUndoSnapshot[],
): UndoFillResult {
	let restoredCount = 0;
	let skippedCount = 0;
	const skippedLabels: string[] = [];
	const restoredSelectors: string[] = [];
	const restoredFieldIds: string[] = [];

	const markRestored = (snap: FieldUndoSnapshot) => {
		restoredCount += 1;
		if (snap.selector) {
			restoredSelectors.push(snap.selector);
		}
		if (snap.fieldId) {
			restoredFieldIds.push(snap.fieldId);
		}
	};

	for (const snap of snapshots) {
		if (!snap.undoable) {
			skippedCount += 1;
			skippedLabels.push(snap.label);
			continue;
		}

		let el: Element | null = null;
		try {
			el = snap.selector ? queryDeepSelector(doc, snap.selector) : null;
		} catch {
			el = null;
		}

		if (!el) {
			skippedCount += 1;
			skippedLabels.push(snap.label);
			continue;
		}

		if (snap.kind === "radio") {
			if (
				el.getAttribute("role")?.toLowerCase() === "radiogroup" &&
				!el.querySelector('input[type="radio"]')
			) {
				const ariaRadios = Array.from(el.querySelectorAll<HTMLElement>('[role="radio"]'));
				const hadPrevious =
					Boolean(snap.previousAriaRadioId) ||
					Boolean(snap.previousAriaRadioLabel) ||
					typeof snap.previousAriaRadioIndex === "number";

				if (hadPrevious) {
					const prev =
						(snap.previousAriaRadioId
							? ariaRadios.find((r) => r.getAttribute("id") === snap.previousAriaRadioId)
							: undefined) ??
						(snap.previousAriaRadioLabel
							? ariaRadios.find((r) => {
									const lbl =
										r.textContent?.trim() ||
										r.getAttribute("aria-label")?.trim() ||
										r.getAttribute("data-value")?.trim() ||
										"";
									return lbl === snap.previousAriaRadioLabel;
								})
							: undefined) ??
						(typeof snap.previousAriaRadioIndex === "number"
							? ariaRadios[snap.previousAriaRadioIndex]
							: undefined);

					if (prev) {
						if (prev.getAttribute("aria-checked") !== "true") {
							prev.click();
						}
						if (prev.getAttribute("aria-checked") !== "true") {
							for (const radio of ariaRadios) {
								radio.setAttribute("aria-checked", radio === prev ? "true" : "false");
							}
						}
						markRestored(snap);
						continue;
					}
				}

				// No ARIA radio was checked prior to fill: clear aria-checked across the group
				for (const radio of ariaRadios) {
					if (radio.getAttribute("aria-checked") === "true") {
						radio.setAttribute("aria-checked", "false");
					}
				}
				markRestored(snap);
				continue;
			}

			const radios = snap.name
				? queryNamedRadiosForElement(el, snap.name, doc)
				: [el as HTMLInputElement];

			if (snap.previousCheckedRadioId || snap.previousCheckedRadioValue !== null) {
				const prev = radios.find(
					(r) =>
						(snap.previousCheckedRadioId && r.id === snap.previousCheckedRadioId) ||
						(snap.previousCheckedRadioValue !== null && r.value === snap.previousCheckedRadioValue),
				);
				if (prev) {
					if (!prev.checked) {
						prev.click();
					}
					if (!prev.checked) {
						setCheckboxValue(prev, true);
					}
					markRestored(snap);
					continue;
				}
			}

			// No radio was checked prior to fill: clear all checked radios in the group
			for (const radio of radios) {
				if (radio.checked) {
					setCheckboxValue(radio, false);
				}
			}
			markRestored(snap);
			continue;
		}

		if (snap.kind === "checkbox") {
			if (snap.previousYesNoOption) {
				const yesnoGroup = el.closest(YESNO_GROUP_SELECTOR);
				const btn = yesnoGroup?.querySelector<HTMLElement>(
					`button[data-option="${snap.previousYesNoOption}"]`,
				);
				if (btn) {
					btn.click();
					markRestored(snap);
					continue;
				}
				skippedCount += 1;
				skippedLabels.push(snap.label);
				continue;
			}

			if (el.getAttribute("role") === "checkbox") {
				const targetChecked = Boolean(snap.previousChecked);
				const currentlyChecked = el.getAttribute("aria-checked") === "true";
				if (currentlyChecked !== targetChecked) {
					(el as HTMLElement).click();
				}
				markRestored(snap);
				continue;
			}

			const cb = el as HTMLInputElement;
			const targetChecked = Boolean(snap.previousChecked);
			if (cb.checked !== targetChecked) {
				cb.click();
			}
			if (cb.checked !== targetChecked) {
				setCheckboxValue(cb, targetChecked);
			}
			markRestored(snap);
			continue;
		}

		// Standard text / email / tel / url / number / date / textarea / select
		if (snap.kind === "select") {
			const selectEl = el as HTMLSelectElement;
			setNativeValue(selectEl, snap.previousValue ?? "");
			if (
				typeof snap.previousSelectedIndex === "number" &&
				selectEl.selectedIndex !== snap.previousSelectedIndex
			) {
				selectEl.selectedIndex = snap.previousSelectedIndex;
				const win = getWindow(selectEl);
				selectEl.dispatchEvent(new win.Event("change", { bubbles: true }));
			}
		} else {
			setNativeValue(el as HTMLInputElement | HTMLTextAreaElement, snap.previousValue ?? "");
		}
		markRestored(snap);
	}

	return {
		restoredCount,
		skippedCount,
		totalCount: snapshots.length,
		skippedLabels,
		restoredSelectors,
		restoredFieldIds,
	};
}

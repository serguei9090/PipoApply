import type { SelectOption } from "../../../components/ui";
import type { DictionaryEntry, DictionaryFieldType } from "../../../core/schema";
import { getFieldKindLabel } from "../../../core/ui";
import { DICTIONARY_FIELD_TYPE_OPTIONS } from "./DictionaryRow";

export type DictionaryFieldTypeFilter = "all" | DictionaryFieldType;

export type DictionarySortOption = "recent" | "most_used" | "alphabetical" | "newest";

export interface DictionaryTypeCount {
	fieldType: DictionaryFieldType;
	label: string;
	count: number;
}

export interface DictionaryFilterSortOptions {
	query: string;
	fieldType: DictionaryFieldTypeFilter;
	sortBy: DictionarySortOption;
}

export const DICTIONARY_SORT_OPTIONS: SelectOption[] = [
	{ value: "recent", label: "Recently updated" },
	{ value: "most_used", label: "Most used" },
	{ value: "alphabetical", label: "Question A to Z" },
	{ value: "newest", label: "Newest added" },
];

function parseIsoTimestamp(value: string | undefined): number {
	if (!value) return Number.NaN;
	return Date.parse(value);
}

function getEffectiveUpdatedTimestamp(entry: DictionaryEntry): number {
	const updatedMs = parseIsoTimestamp(entry.updatedAt);
	if (Number.isFinite(updatedMs)) return updatedMs;
	const createdMs = parseIsoTimestamp(entry.createdAt);
	return Number.isFinite(createdMs) ? createdMs : 0;
}

function getCreatedTimestamp(entry: DictionaryEntry): number {
	const createdMs = parseIsoTimestamp(entry.createdAt);
	return Number.isFinite(createdMs) ? createdMs : 0;
}

function compareStrings(a: string, b: string): number {
	const caseInsensitive = a.localeCompare(b, undefined, { sensitivity: "base" });
	if (caseInsensitive !== 0) return caseInsensitive;
	if (a < b) return -1;
	if (a > b) return 1;
	return 0;
}

function compareEntriesDeterministically(a: DictionaryEntry, b: DictionaryEntry): number {
	const labelCmp = compareStrings(a.normalizedLabel, b.normalizedLabel);
	if (labelCmp !== 0) return labelCmp;
	if (a.id < b.id) return -1;
	if (a.id > b.id) return 1;
	return 0;
}

export function getDictionaryTypeCounts(
	entries: readonly DictionaryEntry[],
): DictionaryTypeCount[] {
	const counts = new Map<DictionaryFieldType, number>();
	for (const entry of entries) {
		counts.set(entry.fieldType, (counts.get(entry.fieldType) ?? 0) + 1);
	}

	const result: DictionaryTypeCount[] = [];
	for (const option of DICTIONARY_FIELD_TYPE_OPTIONS) {
		const count = counts.get(option.value) ?? 0;
		if (count > 0) {
			result.push({
				fieldType: option.value,
				label: getFieldKindLabel(option.value),
				count,
			});
		}
	}
	return result;
}

export function filterAndSortDictionaryEntries(
	entries: readonly DictionaryEntry[],
	{ query, fieldType, sortBy }: DictionaryFilterSortOptions,
): DictionaryEntry[] {
	const q = query.trim().toLowerCase();

	const matched = entries.filter((entry) => {
		if (fieldType !== "all" && entry.fieldType !== fieldType) {
			return false;
		}
		if (!q) return true;
		return (
			entry.normalizedLabel.toLowerCase().includes(q) ||
			entry.answerValue.toLowerCase().includes(q) ||
			entry.keywords.some((k) => k.toLowerCase().includes(q))
		);
	});

	return [...matched].sort((a, b) => {
		let primary = 0;
		switch (sortBy) {
			case "recent":
				primary = getEffectiveUpdatedTimestamp(b) - getEffectiveUpdatedTimestamp(a);
				break;
			case "most_used":
				primary = b.usageCount - a.usageCount;
				break;
			case "alphabetical":
				primary = compareStrings(a.normalizedLabel, b.normalizedLabel);
				break;
			case "newest":
				primary = getCreatedTimestamp(b) - getCreatedTimestamp(a);
				break;
		}
		if (primary !== 0) return primary;
		return compareEntriesDeterministically(a, b);
	});
}

export function formatDictionaryCountSummary(
	visibleCount: number,
	totalCount: number,
	isFiltered: boolean,
): string {
	const noun = totalCount === 1 ? "saved answer" : "saved answers";
	if (isFiltered) {
		return `Showing ${visibleCount} of ${totalCount} ${noun}`;
	}
	return `${totalCount} ${noun}`;
}

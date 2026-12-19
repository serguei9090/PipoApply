import type { DictionaryBatchUndoItem } from "../messaging/protocol";
import type { DictionaryEntry, DictionaryFieldType } from "../schema";
import { tokenize } from "./dictionaryMatcher";
import { normalizeLabel } from "./normalizeLabel";

export interface DictionaryUpsertInput {
	label: string;
	answerValue: string;
	fieldType: DictionaryFieldType;
	keywords?: readonly string[];
}

export interface UpsertDictionaryEntryOptions {
	now?: string;
	overwriteExisting?: boolean;
	skipUnchanged?: boolean;
}

export type DictionaryUpsertAction = "created" | "updated" | "skipped";

export interface UpsertDictionaryEntryResult {
	entries: DictionaryEntry[];
	action: DictionaryUpsertAction;
	entry?: DictionaryEntry;
	previousEntry?: DictionaryEntry;
}

export interface UpsertDictionaryBatchResult {
	entries: DictionaryEntry[];
	createdCount: number;
	updatedCount: number;
	savedCount: number;
	undoItems: DictionaryBatchUndoItem[];
}

export function upsertDictionaryEntry(
	entries: readonly DictionaryEntry[],
	input: DictionaryUpsertInput,
	options: UpsertDictionaryEntryOptions = {},
): UpsertDictionaryEntryResult {
	const normalized = normalizeLabel(input.label);
	const trimmedValue = input.answerValue.trim();
	if (!normalized || !trimmedValue) return { entries: [...entries], action: "skipped" };

	const now = options.now ?? new Date().toISOString();
	const incomingKeywords = (input.keywords ?? []).map((kw) => kw.trim()).filter(Boolean);
	const resolvedKeywords =
		incomingKeywords.length > 0 ? Array.from(new Set(incomingKeywords)) : tokenize(normalized);

	const existingIndex = entries.findIndex(
		(e) => normalizeLabel(e.normalizedLabel) === normalized && e.fieldType === input.fieldType,
	);

	if (existingIndex >= 0) {
		const existing = entries[existingIndex];
		if (
			!existing ||
			options.overwriteExisting === false ||
			(options.skipUnchanged && existing.answerValue.trim() === trimmedValue)
		) {
			return { entries: [...entries], action: "skipped" };
		}

		const updatedEntry: DictionaryEntry = {
			...existing,
			normalizedLabel: normalized,
			answerValue: trimmedValue,
			keywords:
				resolvedKeywords.length > 0
					? Array.from(new Set([...existing.keywords, ...resolvedKeywords]))
					: existing.keywords,
			updatedAt: now,
		};
		return {
			entries: entries.map((e, i) => (i === existingIndex ? updatedEntry : e)),
			action: "updated",
			entry: updatedEntry,
			previousEntry: existing,
		};
	}

	const createdEntry: DictionaryEntry = {
		id: crypto.randomUUID(),
		normalizedLabel: normalized,
		keywords: resolvedKeywords,
		answerValue: trimmedValue,
		fieldType: input.fieldType,
		createdAt: now,
		updatedAt: now,
		usageCount: 0,
	};
	return { entries: [createdEntry, ...entries], action: "created", entry: createdEntry };
}

export function upsertDictionaryBatch(
	entries: readonly DictionaryEntry[],
	items: readonly DictionaryUpsertInput[],
	options: UpsertDictionaryEntryOptions = {},
): UpsertDictionaryBatchResult {
	const deduped = new Map<string, DictionaryUpsertInput>();
	for (const item of items) {
		const normalized = normalizeLabel(item.label);
		const trimmedValue = item.answerValue.trim();
		if (!normalized || !trimmedValue) continue;
		deduped.set(`${normalized}::${item.fieldType}`, {
			label: normalized,
			answerValue: trimmedValue,
			fieldType: item.fieldType,
			keywords: item.keywords,
		});
	}

	const upsertOptions: UpsertDictionaryEntryOptions = {
		now: options.now ?? new Date().toISOString(),
		overwriteExisting: options.overwriteExisting ?? false,
		skipUnchanged: options.skipUnchanged ?? true,
	};

	let currentEntries: DictionaryEntry[] = [...entries];
	let createdCount = 0;
	let updatedCount = 0;
	const undoItems: DictionaryBatchUndoItem[] = [];

	for (const item of deduped.values()) {
		const result = upsertDictionaryEntry(currentEntries, item, upsertOptions);
		currentEntries = result.entries;
		if (result.action === "created" && result.entry) {
			createdCount += 1;
			undoItems.push({ entryId: result.entry.id, action: "created" });
		} else if (result.action === "updated" && result.entry && result.previousEntry) {
			updatedCount += 1;
			undoItems.push({
				entryId: result.previousEntry.id,
				action: "updated",
				previousEntry: result.previousEntry,
			});
		}
	}

	return {
		entries: currentEntries,
		createdCount,
		updatedCount,
		savedCount: createdCount + updatedCount,
		undoItems,
	};
}

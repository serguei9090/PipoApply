import { describe, expect, it } from "bun:test";
import { tokenize, upsertDictionaryBatch, upsertDictionaryEntry } from "../../src/core/engine";
import type { DictionaryEntry } from "../../src/core/schema";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function makeEntry(overrides: Partial<DictionaryEntry> = {}): DictionaryEntry {
	return {
		id: "entry-1",
		normalizedLabel: "notice period",
		keywords: ["notice", "period"],
		answerValue: "2 weeks",
		fieldType: "text",
		createdAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-01T00:00:00.000Z",
		usageCount: 3,
		...overrides,
	};
}

describe("upsertDictionaryEntry", () => {
	it("creates a new entry with UUID, timestamps, and tokenized fallback keywords without mutating input", () => {
		const initial = [makeEntry()];
		const now = "2026-05-01T12:00:00.000Z";

		const result = upsertDictionaryEntry(
			initial,
			{
				label: "  How did you hear about us?*  ",
				answerValue: "  LinkedIn  ",
				fieldType: "select",
			},
			{ now },
		);

		expect(result.action).toBe("created");
		expect(result.entry).toBeDefined();
		expect(result.entry?.id).toMatch(UUID_RE);
		expect(result.entry?.normalizedLabel).toBe("how did you hear about us");
		expect(result.entry?.keywords).toEqual(tokenize("how did you hear about us"));
		expect(result.entry?.answerValue).toBe("LinkedIn");
		expect(result.entry?.fieldType).toBe("select");
		expect(result.entry?.createdAt).toBe(now);
		expect(result.entry?.updatedAt).toBe(now);
		expect(result.entry?.usageCount).toBe(0);

		// Prepended to entries; original array is untouched
		expect(result.entries).toHaveLength(2);
		expect(result.entries[0]).toEqual(result.entry);
		expect(initial).toHaveLength(1);
	});

	it("skips empty, whitespace-only, or punctuation-only labels and empty answers", () => {
		const initial = [makeEntry()];

		expect(
			upsertDictionaryEntry(initial, {
				label: "***???   ",
				answerValue: "Yes",
				fieldType: "text",
			}).action,
		).toBe("skipped");

		expect(
			upsertDictionaryEntry(initial, {
				label: "Willing to relocate?",
				answerValue: "   ",
				fieldType: "text",
			}).action,
		).toBe("skipped");
	});

	it("updates matching legacy unnormalized entries in place, preserving id/usageCount and merging keywords", () => {
		const legacy = makeEntry({
			id: "legacy-id",
			normalizedLabel: "How did you hear about us?*",
			keywords: ["hear", "custom_tag"],
			answerValue: "Old",
			fieldType: "text",
			createdAt: "2025-12-01T00:00:00.000Z",
			usageCount: 7,
		});
		const now = "2026-06-01T00:00:00.000Z";

		const result = upsertDictionaryEntry(
			[legacy],
			{
				label: "how did you hear about us",
				answerValue: "Referral",
				fieldType: "text",
				keywords: ["referral", "custom_tag"],
			},
			{ now },
		);

		expect(result.action).toBe("updated");
		expect(result.previousEntry).toEqual(legacy);
		expect(result.entries).toHaveLength(1);
		expect(result.entry).toEqual({
			id: "legacy-id",
			normalizedLabel: "how did you hear about us",
			keywords: ["hear", "custom_tag", "referral"],
			answerValue: "Referral",
			fieldType: "text",
			createdAt: "2025-12-01T00:00:00.000Z",
			updatedAt: now,
			usageCount: 7,
		});
	});

	it("honors overwriteExisting: false and skipUnchanged: true", () => {
		const existing = makeEntry({ answerValue: "2 weeks" });

		const blockedOverwrite = upsertDictionaryEntry(
			[existing],
			{ label: "Notice Period *", answerValue: "3 weeks", fieldType: "text" },
			{ overwriteExisting: false },
		);
		expect(blockedOverwrite.action).toBe("skipped");
		expect(blockedOverwrite.entries[0]?.answerValue).toBe("2 weeks");

		const skippedUnchanged = upsertDictionaryEntry(
			[existing],
			{ label: "Notice Period", answerValue: "  2 weeks  ", fieldType: "text" },
			{ overwriteExisting: true, skipUnchanged: true },
		);
		expect(skippedUnchanged.action).toBe("skipped");

		const allowedSameValue = upsertDictionaryEntry(
			[existing],
			{ label: "Notice Period", answerValue: "2 weeks", fieldType: "text" },
			{ overwriteExisting: true, skipUnchanged: false, now: "2026-07-01T00:00:00.000Z" },
		);
		expect(allowedSameValue.action).toBe("updated");
		expect(allowedSameValue.entry?.updatedAt).toBe("2026-07-01T00:00:00.000Z");
	});

	it("treats same normalized label with different fieldType as distinct entries", () => {
		const existing = makeEntry({ normalizedLabel: "relocate", fieldType: "text" });
		const result = upsertDictionaryEntry([existing], {
			label: "Relocate?",
			answerValue: "Yes",
			fieldType: "select",
		});

		expect(result.action).toBe("created");
		expect(result.entries).toHaveLength(2);
		expect(result.entries[0]?.fieldType).toBe("select");
		expect(result.entries[1]?.fieldType).toBe("text");
	});
});

describe("upsertDictionaryBatch", () => {
	it("deduplicates incoming items by (normalizedLabel, fieldType) keeping the latest value", () => {
		const now = "2026-05-02T00:00:00.000Z";
		const result = upsertDictionaryBatch(
			[],
			[
				{ label: "Desired Salary*", answerValue: "$150,000", fieldType: "text" },
				{ label: "desired salary", answerValue: "$185,000", fieldType: "text" },
				{ label: "Desired Salary", answerValue: "185000", fieldType: "number" },
				{ label: "***", answerValue: "ignored", fieldType: "text" },
			],
			{ now },
		);

		expect(result.createdCount).toBe(2);
		expect(result.updatedCount).toBe(0);
		expect(result.savedCount).toBe(2);
		expect(result.entries).toHaveLength(2);
		const textEntry = result.entries.find((e) => e.fieldType === "text");
		const numEntry = result.entries.find((e) => e.fieldType === "number");
		expect(textEntry?.answerValue).toBe("$185,000");
		expect(textEntry?.keywords).toEqual(tokenize("desired salary"));
		expect(textEntry?.createdAt).toBe(now);
		expect(textEntry?.updatedAt).toBe(now);
		expect(numEntry?.answerValue).toBe("185000");
		expect(result.undoItems).toEqual([
			{ entryId: textEntry?.id ?? "", action: "created" },
			{ entryId: numEntry?.id ?? "", action: "created" },
		]);
	});

	it("skips existing entries by default, updates changed legacy entries when overwriteExisting is true, and generates undoItems", () => {
		const legacyExisting = makeEntry({
			id: "legacy-notice",
			normalizedLabel: "Notice Period?*",
			keywords: ["notice"],
			answerValue: "2 weeks",
			fieldType: "text",
			usageCount: 4,
		});
		const unchangedExisting = makeEntry({
			id: "existing-relocate",
			normalizedLabel: "willing to relocate",
			keywords: ["willing", "relocate"],
			answerValue: "Yes",
			fieldType: "select",
			usageCount: 2,
		});

		const items = [
			{ label: "Notice Period", answerValue: "3 weeks", fieldType: "text" as const },
			{ label: "Willing to relocate?", answerValue: "Yes", fieldType: "select" as const },
			{ label: "Preferred Start Date", answerValue: "Immediately", fieldType: "text" as const },
		];

		// Default: overwriteExisting = false
		const noOverwrite = upsertDictionaryBatch([legacyExisting, unchangedExisting], items);
		expect(noOverwrite.createdCount).toBe(1);
		expect(noOverwrite.updatedCount).toBe(0);
		expect(noOverwrite.savedCount).toBe(1);
		expect(noOverwrite.undoItems).toHaveLength(1);
		expect(noOverwrite.undoItems[0]?.action).toBe("created");
		expect(noOverwrite.entries.find((e) => e.id === "legacy-notice")?.answerValue).toBe("2 weeks");

		// Explicit overwriteExisting = true: updates changed legacy entry, skips unchanged, creates new
		const now = "2026-08-01T00:00:00.000Z";
		const withOverwrite = upsertDictionaryBatch([legacyExisting, unchangedExisting], items, {
			overwriteExisting: true,
			now,
		});
		expect(withOverwrite.createdCount).toBe(1);
		expect(withOverwrite.updatedCount).toBe(1);
		expect(withOverwrite.savedCount).toBe(2);
		expect(withOverwrite.undoItems).toHaveLength(2);

		const updated = withOverwrite.entries.find((e) => e.id === "legacy-notice");
		expect(updated?.normalizedLabel).toBe("notice period");
		expect(updated?.answerValue).toBe("3 weeks");
		expect(updated?.usageCount).toBe(4);
		expect(updated?.keywords).toEqual(["notice", "period"]);
		expect(updated?.updatedAt).toBe(now);

		const updateUndo = withOverwrite.undoItems.find((u) => u.action === "updated");
		expect(updateUndo).toEqual({
			entryId: "legacy-notice",
			action: "updated",
			previousEntry: legacyExisting,
		});
	});

	it("returns zero counts and untouched entries for empty or invalid batches", () => {
		const existing = [makeEntry()];
		const emptyResult = upsertDictionaryBatch(existing, []);
		expect(emptyResult.savedCount).toBe(0);
		expect(emptyResult.undoItems).toEqual([]);
		expect(emptyResult.entries).toEqual(existing);

		const invalidResult = upsertDictionaryBatch(existing, [
			{ label: "   ", answerValue: "val", fieldType: "text" },
			{ label: "Valid", answerValue: "   ", fieldType: "text" },
		]);
		expect(invalidResult.savedCount).toBe(0);
		expect(invalidResult.undoItems).toEqual([]);
		expect(invalidResult.entries).toEqual(existing);
	});
});

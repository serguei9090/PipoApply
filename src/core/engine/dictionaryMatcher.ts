import type { DetectedField, DictionaryEntry, DictionaryFieldType, FieldKind } from "../schema";
import { type AtsAdapter, CANONICAL_ALIASES } from "./adapters/types";
import { normalizeLabel } from "./domDistiller";

export type MatchTier = "exact" | "alias" | "keyword";

export interface DictionaryMatchResult {
	entry: DictionaryEntry;
	tier: MatchTier;
	confidence: number;
}

const STOP_WORDS = new Set([
	"a",
	"an",
	"and",
	"are",
	"as",
	"at",
	"be",
	"by",
	"do",
	"for",
	"from",
	"have",
	"in",
	"is",
	"it",
	"of",
	"on",
	"or",
	"please",
	"the",
	"this",
	"to",
	"what",
	"will",
	"with",
	"you",
	"your",
]);

export function tokenize(text: string): string[] {
	const normalized = normalizeLabel(text);
	if (!normalized) return [];
	return Array.from(
		new Set(normalized.split(/\s+/).filter((tok) => tok.length >= 2 && !STOP_WORDS.has(tok))),
	);
}

const TYPE_COMPATIBILITY: Record<DictionaryFieldType, ReadonlyArray<FieldKind>> = {
	text: ["text", "email", "tel", "url", "textarea", "number", "date"],
	textarea: ["textarea", "text"],
	select: ["select", "combobox", "radio"],
	combobox: ["combobox", "select", "radio"],
	radio: ["radio", "select", "combobox"],
	checkbox: ["checkbox"],
	date: ["date", "text"],
	number: ["number", "text"],
};

export function isFieldTypeCompatible(
	entryType: DictionaryFieldType,
	fieldKind: FieldKind,
): boolean {
	if (fieldKind === "file") return false;
	return TYPE_COMPATIBILITY[entryType]?.includes(fieldKind) ?? false;
}

/**
 * 3-tier deterministic match precedence:
 * 1. Exact normalizedLabel match (with fieldType compatibility)
 * 2. Adapter canonical alias match (with fieldType compatibility)
 * 3. Tokenized keyword overlap (with fieldType compatibility)
 */
export function matchDictionaryEntry(
	field: DetectedField,
	entries: readonly DictionaryEntry[],
	adapter?: AtsAdapter,
): DictionaryMatchResult | null {
	if (entries.length === 0 || field.kind === "file") return null;

	const fieldNorm = field.normalizedLabel || normalizeLabel(field.label);
	const compatibleEntries = entries.filter((entry) =>
		isFieldTypeCompatible(entry.fieldType, field.kind),
	);
	if (compatibleEntries.length === 0) return null;

	// Tier 1: Exact normalizedLabel match
	if (fieldNorm) {
		const exact = compatibleEntries.find(
			(entry) => normalizeLabel(entry.normalizedLabel) === fieldNorm,
		);
		if (exact) {
			return { entry: exact, tier: "exact", confidence: 1.0 };
		}
	}

	// Tier 2: Adapter canonical alias match
	if (adapter) {
		const canonicalKey = adapter.resolveCanonicalKey(field);
		if (canonicalKey) {
			const aliases = new Set(
				(adapter.getCanonicalAliases?.(canonicalKey) ?? CANONICAL_ALIASES[canonicalKey] ?? []).map(
					normalizeLabel,
				),
			);
			const aliasMatch = compatibleEntries.find((entry) =>
				aliases.has(normalizeLabel(entry.normalizedLabel)),
			);
			if (aliasMatch) {
				return { entry: aliasMatch, tier: "alias", confidence: 0.9 };
			}
		}
	}

	// Tier 3: Tokenized keyword overlap (disabled for open-ended textarea fields to prevent cross-question false positives)
	if (field.kind === "textarea") return null;
	const fieldTokens = new Set(tokenize(fieldNorm));
	if (fieldTokens.size === 0) return null;

	let bestMatch: DictionaryMatchResult | null = null;

	for (const entry of compatibleEntries) {
		const entryTokens = new Set([
			...tokenize(entry.normalizedLabel),
			...entry.keywords.flatMap((kw) => tokenize(kw)),
		]);
		if (entryTokens.size === 0) continue;

		let overlap = 0;
		for (const tok of entryTokens) {
			if (fieldTokens.has(tok)) overlap += 1;
		}
		if (overlap === 0) continue;

		const minSize = Math.min(fieldTokens.size, entryTokens.size);
		const overlapCoeff = overlap / minSize;
		const union = new Set([...fieldTokens, ...entryTokens]).size;
		const jaccard = overlap / union;
		const score = Math.max(jaccard, overlapCoeff * 0.85);

		const meetsThreshold =
			(overlap >= 2 && score >= 0.45) ||
			(overlap === 1 && entryTokens.size === 1 && jaccard >= 0.5);

		if (meetsThreshold && (!bestMatch || score > bestMatch.confidence)) {
			bestMatch = {
				entry,
				tier: "keyword",
				confidence: Number(score.toFixed(3)),
			};
		}
	}

	return bestMatch;
}

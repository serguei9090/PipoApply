import type {
	DetectedField,
	DictionaryEntry,
	DictionaryFieldType,
	FieldKind,
	MatchTier,
} from "../schema";
import { type AtsAdapter, CANONICAL_ALIASES } from "./adapters/types";
import { normalizeLabel } from "./domDistiller";

export type { MatchTier };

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

const NON_DISTINGUISHING_TOKENS = new Set([
	"about",
	"all",
	"any",
	"application",
	"apply",
	"applying",
	"can",
	"company",
	"could",
	"currently",
	"did",
	"does",
	"had",
	"has",
	"here",
	"how",
	"if",
	"into",
	"job",
	"may",
	"might",
	"more",
	"most",
	"now",
	"opening",
	"opportunity",
	"our",
	"out",
	"over",
	"position",
	"role",
	"should",
	"so",
	"some",
	"than",
	"that",
	"their",
	"them",
	"then",
	"there",
	"these",
	"they",
	"those",
	"very",
	"was",
	"we",
	"were",
	"when",
	"where",
	"which",
	"who",
	"why",
	"would",
]);

const BOOLEAN_LIKE_VALUE_RE = /^(yes|no|true|false)$/i;

const TYPE_COMPATIBILITY: Record<DictionaryFieldType, ReadonlyArray<FieldKind>> = {
	text: ["text", "email", "tel", "url", "textarea", "number", "date"],
	textarea: ["textarea", "text"],
	select: ["select", "combobox", "radio"],
	combobox: ["combobox", "select", "radio"],
	radio: ["radio", "select", "combobox"],
	checkbox: ["checkbox", "select", "combobox", "radio"],
	date: ["date", "text"],
	number: ["number", "text"],
};

export function isFieldTypeCompatible(
	entryType: DictionaryFieldType,
	fieldKind: FieldKind,
	answerValue?: string,
): boolean {
	if (fieldKind === "file") return false;
	if (TYPE_COMPATIBILITY[entryType]?.includes(fieldKind)) {
		return true;
	}
	if (
		fieldKind === "checkbox" &&
		(entryType === "select" || entryType === "combobox" || entryType === "radio") &&
		typeof answerValue === "string" &&
		BOOLEAN_LIKE_VALUE_RE.test(answerValue.trim())
	) {
		return true;
	}
	return false;
}

/**
 * 3-tier deterministic match precedence:
 * 1. Exact normalizedLabel match (with fieldType compatibility)
 * 2. Adapter canonical alias match (with fieldType compatibility)
 * 3. Tokenized keyword overlap (with fieldType compatibility and entity mismatch guard)
 */
export function matchDictionaryEntry(
	field: DetectedField,
	entries: readonly DictionaryEntry[],
	adapter?: AtsAdapter,
): DictionaryMatchResult | null {
	if (entries.length === 0 || field.kind === "file") return null;

	const fieldNorm = field.normalizedLabel || normalizeLabel(field.label);
	const compatibleEntries = entries.filter((entry) =>
		isFieldTypeCompatible(entry.fieldType, field.kind, entry.answerValue),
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
		const entryLabelTokens = new Set(tokenize(entry.normalizedLabel));
		const entryTokens = new Set([
			...entryLabelTokens,
			...entry.keywords.flatMap((kw) => tokenize(kw)),
		]);
		if (entryTokens.size === 0) continue;

		let overlap = 0;
		for (const tok of entryTokens) {
			if (fieldTokens.has(tok)) overlap += 1;
		}
		if (overlap === 0) continue;

		// Entity mismatch guard: reject when both field label and entry contain unmatched distinguishing tokens
		const comparisonEntryTokens = entryLabelTokens.size > 0 ? entryLabelTokens : entryTokens;
		const hasUnmatchedFieldEntity = Array.from(fieldTokens).some(
			(tok) => !entryTokens.has(tok) && !NON_DISTINGUISHING_TOKENS.has(tok),
		);
		const hasUnmatchedEntryEntity = Array.from(comparisonEntryTokens).some(
			(tok) => !fieldTokens.has(tok) && !NON_DISTINGUISHING_TOKENS.has(tok),
		);
		if (hasUnmatchedFieldEntity && hasUnmatchedEntryEntity) {
			continue;
		}

		const minSize = Math.min(fieldTokens.size, entryTokens.size);
		const overlapCoeff = overlap / minSize;
		const union = new Set([...fieldTokens, ...entryTokens]).size;
		const jaccard = overlap / union;
		const score = Math.max(jaccard, overlapCoeff * 0.85);

		const meetsThreshold =
			(overlap >= 2 && score >= 0.5) || (overlap === 1 && entryTokens.size === 1 && jaccard >= 0.5);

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

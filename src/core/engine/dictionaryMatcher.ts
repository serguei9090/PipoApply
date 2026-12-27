import type {
	DetectedField,
	DictionaryEntry,
	DictionaryFieldType,
	FieldKind,
	MatchTier,
} from "../schema";
import {
	isLegalOrConsentCheckboxField,
	validateCanonicalKeyForField,
} from "./adapters/adapterUtils";
import { type AtsAdapter, CANONICAL_ALIASES } from "./adapters/types";
import { normalizeLabel } from "./domDistiller";

export type { MatchTier };

export interface DictionaryMatchResult {
	entry: DictionaryEntry;
	tier: MatchTier;
	confidence: number;
}

interface IndexedDictionaryEntry {
	readonly entry: DictionaryEntry;
	readonly index: number;
	readonly normalizedLabel: string;
	readonly recencyMs: number;
	labelTokens: ReadonlySet<string> | null;
	tokens: ReadonlySet<string> | null;
}

interface DictionaryKindBucket {
	readonly entries: IndexedDictionaryEntry[];
	readonly exactByLabel: Map<string, IndexedDictionaryEntry>;
}

export interface DictionaryIndex {
	readonly size: number;
	/** @internal */
	readonly byKind: ReadonlyMap<FieldKind, DictionaryKindBucket>;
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
	"details",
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
	"question",
	"range",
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

const FIRST_PERSON_US_PHRASE_RE = /\b(?:about|tell|join|contact|with|for|let)\s+us\b/gi;
const STANDALONE_US_RE = /\bus\b/i;

function isNonDistinguishingToken(token: string, normalizedText: string): boolean {
	if (NON_DISTINGUISHING_TOKENS.has(token)) return true;
	if (token === "us") {
		const stripped = normalizedText.replace(FIRST_PERSON_US_PHRASE_RE, "");
		return stripped !== normalizedText && !STANDALONE_US_RE.test(stripped);
	}
	return false;
}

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

const TIER3_DISALLOWED_TEXT_TARGET_KINDS: ReadonlySet<FieldKind> = new Set([
	"email",
	"tel",
	"url",
	"number",
	"date",
]);

function isBooleanCompatibleCheckboxEntry(
	entryType: DictionaryFieldType,
	answerValue?: string,
): boolean {
	return (
		(entryType === "select" || entryType === "combobox" || entryType === "radio") &&
		typeof answerValue === "string" &&
		BOOLEAN_LIKE_VALUE_RE.test(answerValue.trim())
	);
}

function parseTimestampMs(raw: string | undefined): number {
	if (!raw) return Number.NEGATIVE_INFINITY;
	const parsed = Date.parse(raw);
	return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}

function getEntryRecencyMs(entry: DictionaryEntry): number {
	const updated = parseTimestampMs(entry.updatedAt);
	if (updated !== Number.NEGATIVE_INFINITY) return updated;
	return parseTimestampMs(entry.createdAt);
}

function isPreferredCandidate(
	candidate: IndexedDictionaryEntry,
	incumbent: IndexedDictionaryEntry,
	kind: FieldKind,
): boolean {
	const candidateExact = candidate.entry.fieldType === kind;
	const incumbentExact = incumbent.entry.fieldType === kind;
	if (candidateExact !== incumbentExact) {
		return candidateExact;
	}
	if (candidate.recencyMs !== incumbent.recencyMs) {
		return candidate.recencyMs > incumbent.recencyMs;
	}
	return candidate.index < incumbent.index;
}

function addIndexedEntryToKind(
	byKind: Map<FieldKind, DictionaryKindBucket>,
	kind: FieldKind,
	indexed: IndexedDictionaryEntry,
): void {
	let bucket = byKind.get(kind);
	if (!bucket) {
		bucket = { entries: [], exactByLabel: new Map() };
		byKind.set(kind, bucket);
	}
	bucket.entries.push(indexed);
	if (indexed.normalizedLabel) {
		const existing = bucket.exactByLabel.get(indexed.normalizedLabel);
		if (!existing || isPreferredCandidate(indexed, existing, kind)) {
			bucket.exactByLabel.set(indexed.normalizedLabel, indexed);
		}
	}
}

function getIndexedEntryTokens(indexed: IndexedDictionaryEntry): {
	readonly labelTokens: ReadonlySet<string>;
	readonly tokens: ReadonlySet<string>;
} {
	if (indexed.tokens !== null && indexed.labelTokens !== null) {
		return { labelTokens: indexed.labelTokens, tokens: indexed.tokens };
	}

	const labelTokens = new Set(tokenize(indexed.normalizedLabel));
	const tokens = new Set(labelTokens);
	for (const kw of indexed.entry.keywords) {
		for (const tok of tokenize(kw)) {
			tokens.add(tok);
		}
	}
	indexed.labelTokens = labelTokens;
	indexed.tokens = tokens;
	return { labelTokens, tokens };
}

/**
 * Pre-indexes dictionary entries once per autofill run, partitioning entries by compatible
 * FieldKind in original array order with O(1) exact-label maps and lazy Tier 3 token caching.
 */
export function createDictionaryIndex(entries: readonly DictionaryEntry[]): DictionaryIndex {
	const byKind = new Map<FieldKind, DictionaryKindBucket>();

	for (let index = 0; index < entries.length; index += 1) {
		const entry = entries[index];
		if (!entry) continue;
		const indexed: IndexedDictionaryEntry = {
			entry,
			index,
			normalizedLabel: normalizeLabel(entry.normalizedLabel),
			recencyMs: getEntryRecencyMs(entry),
			labelTokens: null,
			tokens: null,
		};

		const compatibleKinds = TYPE_COMPATIBILITY[entry.fieldType];
		if (compatibleKinds) {
			for (const kind of compatibleKinds) {
				addIndexedEntryToKind(byKind, kind, indexed);
			}
		}
		if (isBooleanCompatibleCheckboxEntry(entry.fieldType, entry.answerValue)) {
			addIndexedEntryToKind(byKind, "checkbox", indexed);
		}
	}

	return { size: entries.length, byKind };
}

/**
 * 3-tier deterministic match precedence using a pre-built DictionaryIndex:
 * 1. Exact normalizedLabel match (with fieldType compatibility)
 * 2. Adapter canonical alias match (with fieldType compatibility)
 * 3. Tokenized keyword overlap (with fieldType compatibility and entity mismatch guard)
 */
export function matchDictionaryEntryWithIndex(
	field: DetectedField,
	index: DictionaryIndex,
	adapter?: AtsAdapter,
	element?: Element | null,
): DictionaryMatchResult | null {
	if (index.size === 0 || field.kind === "file") return null;

	const bucket = index.byKind.get(field.kind);
	if (!bucket || bucket.entries.length === 0) return null;

	const fieldNorm = field.normalizedLabel || normalizeLabel(field.label);

	// Tier 1: Exact normalizedLabel match
	if (fieldNorm) {
		const exact = bucket.exactByLabel.get(fieldNorm);
		if (exact) {
			return { entry: exact.entry, tier: "exact", confidence: 1.0 };
		}
	}

	// Tier 2: Adapter canonical alias match
	if (adapter) {
		const canonicalKey = validateCanonicalKeyForField(
			adapter.resolveCanonicalKey(field, element),
			field,
		);
		if (canonicalKey) {
			const rawAliases =
				adapter.getCanonicalAliases?.(canonicalKey) ?? CANONICAL_ALIASES[canonicalKey] ?? [];
			let bestAliasMatch: IndexedDictionaryEntry | null = null;
			for (const rawAlias of rawAliases) {
				const normalizedAlias = normalizeLabel(rawAlias);
				if (!normalizedAlias) continue;
				const candidate = bucket.exactByLabel.get(normalizedAlias);
				if (
					candidate &&
					(!bestAliasMatch || isPreferredCandidate(candidate, bestAliasMatch, field.kind))
				) {
					bestAliasMatch = candidate;
				}
			}
			if (bestAliasMatch) {
				return { entry: bestAliasMatch.entry, tier: "alias", confidence: 0.9 };
			}
		}
	}

	// Tier 3: Tokenized keyword overlap (disabled for open-ended textarea fields and legal/consent checkboxes to prevent cross-question false positives and unintended attestations)
	if (field.kind === "textarea" || isLegalOrConsentCheckboxField(field)) return null;
	const fieldTokens = new Set(tokenize(fieldNorm));
	if (fieldTokens.size === 0) return null;

	let bestMatch: IndexedDictionaryEntry | null = null;
	let bestScore = -1;

	for (const indexed of bucket.entries) {
		if (indexed.entry.fieldType === "text" && TIER3_DISALLOWED_TEXT_TARGET_KINDS.has(field.kind)) {
			continue;
		}
		const { labelTokens: entryLabelTokens, tokens: entryTokens } = getIndexedEntryTokens(indexed);
		if (entryTokens.size === 0) continue;

		let overlap = 0;
		if (fieldTokens.size <= entryTokens.size) {
			for (const tok of fieldTokens) {
				if (entryTokens.has(tok)) overlap += 1;
			}
		} else {
			for (const tok of entryTokens) {
				if (fieldTokens.has(tok)) overlap += 1;
			}
		}
		if (overlap === 0) continue;

		// Entity mismatch guard: reject cross-entity and asymmetric specific/generic mismatches
		// in both directions, as well as 1-token strict-subset entries against longer labels.
		const comparisonEntryTokens = entryLabelTokens.size > 0 ? entryLabelTokens : entryTokens;
		let hasUnmatchedFieldEntity = false;
		let isFieldEntitySubsetOfEntryLabel = true;
		for (const tok of fieldTokens) {
			if (isNonDistinguishingToken(tok, fieldNorm)) continue;
			if (!entryTokens.has(tok)) {
				hasUnmatchedFieldEntity = true;
				break;
			}
			if (!comparisonEntryTokens.has(tok)) {
				isFieldEntitySubsetOfEntryLabel = false;
			}
		}
		if (hasUnmatchedFieldEntity) {
			continue;
		}
		let hasUnmatchedEntryToken = false;
		let hasUnmatchedEntryEntity = false;
		for (const tok of comparisonEntryTokens) {
			if (!fieldTokens.has(tok)) {
				hasUnmatchedEntryToken = true;
				if (!isNonDistinguishingToken(tok, indexed.normalizedLabel)) {
					hasUnmatchedEntryEntity = true;
					break;
				}
			}
		}
		const isEntryStrictSubsetOfField =
			!hasUnmatchedEntryToken && comparisonEntryTokens.size < fieldTokens.size;
		if (
			(hasUnmatchedEntryEntity && isFieldEntitySubsetOfEntryLabel) ||
			(isEntryStrictSubsetOfField && comparisonEntryTokens.size === 1)
		) {
			continue;
		}

		const minSize = Math.min(fieldTokens.size, entryTokens.size);
		const overlapCoeff = overlap / minSize;
		const union = fieldTokens.size + entryTokens.size - overlap;
		const jaccard = overlap / union;
		const score = Math.max(jaccard, overlapCoeff * 0.85);

		const meetsThreshold =
			(overlap >= 2 && score >= 0.5) || (overlap === 1 && entryTokens.size === 1 && jaccard >= 0.5);

		if (
			meetsThreshold &&
			(!bestMatch ||
				score > bestScore ||
				(score === bestScore && isPreferredCandidate(indexed, bestMatch, field.kind)))
		) {
			bestMatch = indexed;
			bestScore = score;
		}
	}

	if (!bestMatch) return null;
	return {
		entry: bestMatch.entry,
		tier: "keyword",
		confidence: Number(bestScore.toFixed(3)),
	};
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
	element?: Element | null,
): DictionaryMatchResult | null {
	if (entries.length === 0 || field.kind === "file") return null;
	return matchDictionaryEntryWithIndex(field, createDictionaryIndex(entries), adapter, element);
}

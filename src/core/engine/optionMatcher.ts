import { normalizeLabel } from "./normalizeLabel";

export const DEFAULT_OPTION_MATCH_THRESHOLD = 0.6;

export type OptionPolarity = "affirmative" | "negative" | "decline" | "neutral";

export interface OptionMatchScore {
	score: number;
	jaccard: number;
	tokenLengthDiff: number;
	targetPolarity: OptionPolarity;
	candidatePolarity: OptionPolarity;
	polarityConflict: boolean;
}

export interface OptionCandidate<T> {
	item: T;
	label: string;
	value?: string;
}

export interface ScoreOptionMatchOptions {
	isLocationContext?: boolean;
	isMonthContext?: boolean;
}

export interface SelectBestOptionMatchOptions {
	minConfidence?: number;
	preferFirstMatch?: boolean;
	isLocationContext?: boolean;
	isMonthContext?: boolean;
}

export interface OptionMatchResult<T> {
	item: T;
	matchedText: string;
	score: number;
	jaccard: number;
	tokenLengthDiff: number;
}

const US_STATE_NAMES: Record<string, string> = {
	al: "alabama",
	ak: "alaska",
	az: "arizona",
	ar: "arkansas",
	ca: "california",
	co: "colorado",
	ct: "connecticut",
	de: "delaware",
	fl: "florida",
	ga: "georgia",
	hi: "hawaii",
	id: "idaho",
	il: "illinois",
	in: "indiana",
	ia: "iowa",
	ks: "kansas",
	ky: "kentucky",
	la: "louisiana",
	me: "maine",
	md: "maryland",
	ma: "massachusetts",
	mi: "michigan",
	mn: "minnesota",
	ms: "mississippi",
	mo: "missouri",
	mt: "montana",
	ne: "nebraska",
	nv: "nevada",
	nh: "new hampshire",
	nj: "new jersey",
	nm: "new mexico",
	ny: "new york",
	nc: "north carolina",
	nd: "north dakota",
	oh: "ohio",
	ok: "oklahoma",
	or: "oregon",
	pa: "pennsylvania",
	ri: "rhode island",
	sc: "south carolina",
	sd: "south dakota",
	tn: "tennessee",
	tx: "texas",
	ut: "utah",
	vt: "vermont",
	va: "virginia",
	wa: "washington",
	wv: "west virginia",
	wi: "wisconsin",
	wy: "wyoming",
	dc: "district of columbia",
	us: "united states",
	usa: "united states",
	uk: "united kingdom",
};

const AMBIGUOUS_NON_LOCATION_CODES = new Set(["ok"]);
const STANDALONE_UPPERCASE_CODE_RE = /^[\s(]*([A-Z]{2,3})[\s.)]*$/;
const COMMA_SEGMENT_UPPERCASE_CODE_RE = /^([A-Z]{2,3})(?:\s+\d{5}(?:-\d{4})?|\s*\([^)]*\))?$/;

const COUNTRY_ONLY_TOKENS = new Set([
	"united",
	"states",
	"us",
	"usa",
	"america",
	"kingdom",
	"uk",
	"britain",
	"canada",
	"australia",
	"germany",
	"france",
	"india",
	"mexico",
	"spain",
	"italy",
	"japan",
	"china",
	"brazil",
	"ireland",
	"netherlands",
	"sweden",
	"switzerland",
	"singapore",
	"israel",
	"poland",
	"portugal",
	"belgium",
	"austria",
	"norway",
	"denmark",
	"finland",
]);

const PARENTHETICAL_EEOC_QUALIFIER_RE =
	/\(\s*(?:not|non)[\s-]+(?:hispanic|latino)(?:\s*(?:or|\/)\s*(?:hispanic|latino))?\s*\)/gi;

const EEO_SYNONYM_PAIRS: readonly (readonly [readonly string[], readonly string[]])[] = [
	// Gender
	[["male"], ["man"]],
	[["female"], ["woman"]],
	// Veteran status
	[["no"], ["not a protected veteran"]],
	[["yes"], ["protected veteran"]],
	// Disability status
	[["no"], ["do not have a disability"]],
	[["yes"], ["have a disability"]],
	// Common race terms
	[["black"], ["african american"]],
	[["two or more races"], ["multiracial", "multi racial"]],
];

function matchesEeoSynonymPhrase(normText: string, phrase: string): boolean {
	if (phrase === "yes" || phrase === "no") {
		return normText === phrase;
	}
	return containsWholeWord(normText, phrase);
}

export function hasEeoSynonymMatch(normTarget: string, normCand: string): boolean {
	for (const [groupA, groupB] of EEO_SYNONYM_PAIRS) {
		const aToB =
			groupA.some((phrase) => matchesEeoSynonymPhrase(normTarget, phrase)) &&
			groupB.some((phrase) => matchesEeoSynonymPhrase(normCand, phrase));
		if (aToB) return true;
		const bToA =
			groupB.some((phrase) => matchesEeoSynonymPhrase(normTarget, phrase)) &&
			groupA.some((phrase) => matchesEeoSynonymPhrase(normCand, phrase));
		if (bToA) return true;
	}
	return false;
}

const MONTH_ALIASES_BY_NUMBER: Readonly<Record<number, readonly string[]>> = {
	1: ["01", "1", "jan", "january"],
	2: ["02", "2", "feb", "february"],
	3: ["03", "3", "mar", "march"],
	4: ["04", "4", "apr", "april"],
	5: ["05", "5", "may"],
	6: ["06", "6", "jun", "june"],
	7: ["07", "7", "jul", "july"],
	8: ["08", "8", "aug", "august"],
	9: ["09", "9", "sep", "sept", "september"],
	10: ["10", "oct", "october"],
	11: ["11", "nov", "november"],
	12: ["12", "dec", "december"],
};

const MONTH_NAME_TO_NUMBER: Readonly<Record<string, number>> = {
	jan: 1,
	january: 1,
	feb: 2,
	february: 2,
	mar: 3,
	march: 3,
	apr: 4,
	april: 4,
	may: 5,
	jun: 6,
	june: 6,
	jul: 7,
	july: 7,
	aug: 8,
	august: 8,
	sep: 9,
	sept: 9,
	september: 9,
	oct: 10,
	october: 10,
	nov: 11,
	november: 11,
	dec: 12,
	december: 12,
};

export function resolveMonthNumber(value: string): number | null {
	const cleaned = value.trim().toLowerCase().replace(/\.$/, "");
	if (!cleaned) return null;
	if (/^(?:0?[1-9]|1[0-2])$/.test(cleaned)) {
		return Number.parseInt(cleaned, 10);
	}
	return MONTH_NAME_TO_NUMBER[cleaned] ?? null;
}

export function getMonthAliases(value: string): readonly string[] {
	const monthNum = resolveMonthNumber(value);
	if (monthNum === null) return [];
	return MONTH_ALIASES_BY_NUMBER[monthNum] ?? [];
}

function resolveNamedMonthNumber(value: string): number | null {
	const cleaned = value.trim().toLowerCase().replace(/\.$/, "");
	if (!cleaned) return null;
	const direct = MONTH_NAME_TO_NUMBER[cleaned];
	if (direct !== undefined) return direct;
	const tokens = normalizeLabel(cleaned).split(/\s+/).filter(Boolean);
	let matched: number | null = null;
	for (const token of tokens) {
		const tokenMonth = MONTH_NAME_TO_NUMBER[token];
		if (tokenMonth !== undefined) {
			if (matched !== null && matched !== tokenMonth) return null;
			matched = tokenMonth;
		}
	}
	return matched;
}

export function hasNamedMonthOptionSet<T>(candidates: readonly OptionCandidate<T>[]): boolean {
	const distinctMonths = new Set<number>();
	let nonEmptyCount = 0;
	let namedMonthCount = 0;
	for (const candidate of candidates) {
		const rawLabel = candidate.label.trim();
		if (!rawLabel) continue;
		nonEmptyCount += 1;
		const month = resolveNamedMonthNumber(rawLabel);
		if (month !== null) {
			namedMonthCount += 1;
			distinctMonths.add(month);
		}
	}
	if (distinctMonths.size >= 6) return true;
	return distinctMonths.size >= 2 && nonEmptyCount > 0 && namedMonthCount * 2 >= nonEmptyCount;
}

const DECLINE_PHRASE_PATTERNS: readonly RegExp[] = [
	/\bdecline\b/,
	/\bprefer\s+not\b/,
	/\bwish\s+not\b/,
	/\bdo\s+not\s+wish\b/,
	/\bdo\s+not\s+want\b/,
	/\brather\s+not\b/,
	/\bchoose\s+not\b/,
];

const LEADING_AFFIRMATIVE_CLAUSE_PATTERN = /^(?:yes|true|affirmative)\b/;
const YES_OR_NO_PROMPT_PATTERN = /^\s*yes\s*(?:\/|\bor\b)\s*no\b/i;

// Neutral identity/domain terms that use a "non-" prefix without expressing negative stance.
const NON_PREFIX_NEGATION_PATTERN = /\bnon\s+(?!(?:binary|conforming|profit)\b)(?=[a-z])/g;

const NEGATION_TOKEN_PATTERNS: readonly RegExp[] = [
	/\bno\b/,
	/\bnot\b/,
	/\bnever\b/,
	/\bnone\b/,
	/\bwithout\b/,
	/\bneither\b/,
	/\bnor\b/,
	/\bdo\s+not\b/,
	/\bdoes\s+not\b/,
	/\bdid\s+not\b/,
	/\bfalse\b/,
];

const AFFIRMATIVE_TOKEN_PATTERNS: readonly RegExp[] = [
	/\byes\b/,
	/\btrue\b/,
	/\bagree\b/,
	/\bagreed\b/,
	/\baccept\b/,
	/\baccepted\b/,
	/\bconfirm\b/,
	/\bconfirmed\b/,
	/\baffirmative\b/,
];

/**
 * Normalizes option text for polarity and matching, expanding common negative
 * contractions (including apostrophe-stripped forms like `don t` produced by
 * `normalizeLabel`) and non-allowlisted `non-` / `non ` negation prefixes
 * before delegating to `normalizeLabel`.
 */
function normalizeOptionText(raw: string): string {
	const expandedContractions = raw
		.toLowerCase()
		.replace(/\bdon\s*['’`]?\s*t\b/g, "do not")
		.replace(/\bdoesn\s*['’`]?\s*t\b/g, "does not")
		.replace(/\bdidn\s*['’`]?\s*t\b/g, "did not")
		.replace(/\bcan\s*['’`]?\s*t\b/g, "can not")
		.replace(/\bcannot\b/g, "can not");
	return normalizeLabel(expandedContractions).replace(NON_PREFIX_NEGATION_PATTERN, "not ");
}

function extractGatedLocationCodes(raw: string): Set<string> {
	const codes = new Set<string>();
	const trimmed = raw.trim();
	if (!trimmed) return codes;

	const standaloneMatch = trimmed.match(STANDALONE_UPPERCASE_CODE_RE);
	if (standaloneMatch?.[1]) {
		const code = standaloneMatch[1].toLowerCase();
		if (US_STATE_NAMES[code] && !AMBIGUOUS_NON_LOCATION_CODES.has(code)) {
			codes.add(code);
		}
		return codes;
	}

	if (trimmed.includes(",")) {
		const segments = trimmed.split(",");
		for (const segment of segments) {
			const segMatch = segment.trim().match(COMMA_SEGMENT_UPPERCASE_CODE_RE);
			if (segMatch?.[1]) {
				const code = segMatch[1].toLowerCase();
				if (US_STATE_NAMES[code] && !AMBIGUOUS_NON_LOCATION_CODES.has(code)) {
					codes.add(code);
				}
			}
		}
	}

	return codes;
}

function expandLocationTokens(raw: string, norm: string, isLocationContext = false): Set<string> {
	const tokens = new Set(norm.split(/\s+/).filter(Boolean));
	const expandableCodes = isLocationContext ? tokens : extractGatedLocationCodes(raw);
	for (const code of Array.from(expandableCodes)) {
		const expanded = US_STATE_NAMES[code];
		if (expanded) {
			for (const part of expanded.split(" ")) {
				tokens.add(part);
			}
		}
	}
	return tokens;
}

export function hasLocationLocalityOverlap(target: string, candidate: string): boolean {
	const normTarget = normalizeOptionText(target);
	const normCand = normalizeOptionText(candidate);
	if (!normTarget || !normCand) return false;

	const targetTokens = expandLocationTokens(target, normTarget, true);
	const candTokens = expandLocationTokens(candidate, normCand, true);
	for (const token of targetTokens) {
		if (!COUNTRY_ONLY_TOKENS.has(token) && candTokens.has(token)) {
			return true;
		}
	}
	return false;
}

export function classifyOptionPolarity(text: string): OptionPolarity {
	const norm = normalizeOptionText(text);
	if (!norm) return "neutral";

	if (DECLINE_PHRASE_PATTERNS.some((pattern) => pattern.test(norm))) {
		return "decline";
	}
	if (LEADING_AFFIRMATIVE_CLAUSE_PATTERN.test(norm) && !YES_OR_NO_PROMPT_PATTERN.test(text)) {
		return "affirmative";
	}
	const strippedForNegation = text.replace(PARENTHETICAL_EEOC_QUALIFIER_RE, " ").trim();
	const negationNorm = strippedForNegation ? normalizeOptionText(strippedForNegation) : norm;
	if (NEGATION_TOKEN_PATTERNS.some((pattern) => pattern.test(negationNorm))) {
		return "negative";
	}
	if (AFFIRMATIVE_TOKEN_PATTERNS.some((pattern) => pattern.test(norm))) {
		return "affirmative";
	}
	return "neutral";
}

export function hasPolarityConflict(
	targetPolarity: OptionPolarity,
	candidatePolarity: OptionPolarity,
): boolean {
	if (targetPolarity === candidatePolarity) return false;
	if (targetPolarity === "decline" || candidatePolarity === "decline") return true;
	if (targetPolarity === "negative" || candidatePolarity === "negative") return true;
	return false;
}

export function hasTextPolarityConflict(target: string, candidate: string): boolean {
	if (!target.trim() || !candidate.trim()) return false;
	return hasPolarityConflict(classifyOptionPolarity(target), classifyOptionPolarity(candidate));
}

export function startsWithWholeWord(text: string, prefix: string): boolean {
	return text.length > 0 && prefix.length > 0 && (text === prefix || text.startsWith(`${prefix} `));
}

export function containsWholeWord(text: string, phrase: string): boolean {
	return text.length > 0 && phrase.length > 0 && ` ${text} `.includes(` ${phrase} `);
}

export function matchesWholeWord(a: string, b: string): boolean {
	if (!a || !b) return false;
	if (hasTextPolarityConflict(a, b)) return false;
	return containsWholeWord(a, b) || containsWholeWord(b, a);
}

export function scoreOptionMatchDetailed(
	target: string,
	candidate: string,
	options?: ScoreOptionMatchOptions,
): OptionMatchScore {
	const targetPolarity = classifyOptionPolarity(target);
	const candidatePolarity = classifyOptionPolarity(candidate);
	const polarityConflict = hasPolarityConflict(targetPolarity, candidatePolarity);

	const normTarget = normalizeOptionText(target);
	const normCand = normalizeOptionText(candidate);
	if (!normTarget || !normCand || polarityConflict) {
		return {
			score: 0,
			jaccard: 0,
			tokenLengthDiff: Number.POSITIVE_INFINITY,
			targetPolarity,
			candidatePolarity,
			polarityConflict,
		};
	}

	const isLocationContext = options?.isLocationContext === true;
	const isMonthContext = options?.isMonthContext === true;
	const targetTokens = expandLocationTokens(target, normTarget, isLocationContext);
	const candTokens = expandLocationTokens(candidate, normCand, isLocationContext);
	let overlap = 0;
	for (const token of targetTokens) {
		if (candTokens.has(token)) overlap += 1;
	}
	const union = new Set([...targetTokens, ...candTokens]).size;
	const jaccard = union > 0 ? overlap / union : 0;
	const tokenLengthDiff = Math.abs(candTokens.size - targetTokens.size);

	if (normTarget === normCand) {
		return {
			score: 1.0,
			jaccard: 1,
			tokenLengthDiff: 0,
			targetPolarity,
			candidatePolarity,
			polarityConflict: false,
		};
	}

	if (isMonthContext) {
		const targetMonth = resolveMonthNumber(normTarget);
		if (targetMonth !== null) {
			const candMonth = resolveMonthNumber(normCand);
			if (candMonth !== null) {
				if (candMonth === targetMonth) {
					return {
						score: 0.95,
						jaccard: 0.95,
						tokenLengthDiff: 0,
						targetPolarity,
						candidatePolarity,
						polarityConflict: false,
					};
				}
				return {
					score: 0,
					jaccard: 0,
					tokenLengthDiff,
					targetPolarity,
					candidatePolarity,
					polarityConflict: false,
				};
			}

			let hasMatchingMonthToken = false;
			let hasConflictingMonthToken = false;
			for (const token of candTokens) {
				const tokenMonth = resolveMonthNumber(token);
				if (tokenMonth === null) continue;
				if (tokenMonth === targetMonth) {
					hasMatchingMonthToken = true;
				} else {
					hasConflictingMonthToken = true;
				}
			}
			if (hasMatchingMonthToken && !hasConflictingMonthToken) {
				return {
					score: 0.9,
					jaccard: Math.max(jaccard, 1 / Math.max(1, candTokens.size)),
					tokenLengthDiff,
					targetPolarity,
					candidatePolarity,
					polarityConflict: false,
				};
			}
		}
	}

	if (startsWithWholeWord(normCand, normTarget) || startsWithWholeWord(normTarget, normCand)) {
		return {
			score: 0.9,
			jaccard,
			tokenLengthDiff,
			targetPolarity,
			candidatePolarity,
			polarityConflict: false,
		};
	}

	if (containsWholeWord(normCand, normTarget) || containsWholeWord(normTarget, normCand)) {
		return {
			score: 0.8,
			jaccard,
			tokenLengthDiff,
			targetPolarity,
			candidatePolarity,
			polarityConflict: false,
		};
	}

	if (
		(targetPolarity === "decline" && candidatePolarity === "decline") ||
		hasEeoSynonymMatch(normTarget, normCand)
	) {
		return {
			score: Math.max(jaccard, 0.75),
			jaccard,
			tokenLengthDiff,
			targetPolarity,
			candidatePolarity,
			polarityConflict: false,
		};
	}

	if (overlap === 0) {
		return {
			score: 0,
			jaccard: 0,
			tokenLengthDiff,
			targetPolarity,
			candidatePolarity,
			polarityConflict: false,
		};
	}

	// If all target tokens (or expanded state tokens) appear inside a longer location string
	// like "miami florida united states", boost confidence cleanly.
	const targetCoverage = overlap / targetTokens.size;
	const score = Math.max(jaccard, targetCoverage * 0.85);
	return {
		score,
		jaccard,
		tokenLengthDiff,
		targetPolarity,
		candidatePolarity,
		polarityConflict: false,
	};
}

export function scoreOptionMatch(
	target: string,
	candidate: string,
	options?: ScoreOptionMatchOptions,
): number {
	return scoreOptionMatchDetailed(target, candidate, options).score;
}

const SCORE_EPSILON = 1e-9;

function compareMatchRank(
	a: { score: number; jaccard: number; tokenLengthDiff: number },
	b: { score: number; jaccard: number; tokenLengthDiff: number },
): number {
	if (Math.abs(a.score - b.score) > SCORE_EPSILON) {
		return a.score - b.score;
	}
	if (Math.abs(a.jaccard - b.jaccard) > SCORE_EPSILON) {
		return a.jaccard - b.jaccard;
	}
	return b.tokenLengthDiff - a.tokenLengthDiff;
}

export function selectBestOptionMatch<T>(
	targetValue: string,
	candidates: readonly OptionCandidate<T>[],
	options?: SelectBestOptionMatchOptions,
): OptionMatchResult<T> | null {
	const normTarget = normalizeOptionText(targetValue);
	if (!normTarget || candidates.length === 0) return null;

	const minConfidence = options?.minConfidence ?? DEFAULT_OPTION_MATCH_THRESHOLD;
	const preferFirstMatch = options?.preferFirstMatch === true;
	const isLocationContext = options?.isLocationContext === true;
	const isMonthContext =
		options?.isMonthContext !== undefined
			? options.isMonthContext
			: hasNamedMonthOptionSet(candidates);
	const targetMonth = isMonthContext ? resolveMonthNumber(normTarget) : null;
	const targetPolarity = classifyOptionPolarity(targetValue);

	interface EvaluatedCandidate {
		item: T;
		matchedText: string;
		identityKey: string;
		score: number;
		jaccard: number;
		tokenLengthDiff: number;
	}

	const evaluated: EvaluatedCandidate[] = [];

	for (const candidate of candidates) {
		const rawLabel = candidate.label.trim();
		const rawValue = candidate.value?.trim() ?? "";
		if (!rawLabel && !rawValue) continue;

		// Never allow an opaque `value` attribute to bypass a polarity-conflicting visible label.
		if (rawLabel && hasPolarityConflict(targetPolarity, classifyOptionPolarity(rawLabel))) {
			continue;
		}

		let bestScore = 0;
		let bestJaccard = 0;
		let bestTokenLengthDiff = Number.POSITIVE_INFINITY;

		if (rawLabel) {
			const labelDetail = scoreOptionMatchDetailed(targetValue, rawLabel, {
				isLocationContext,
				isMonthContext,
			});
			bestScore = labelDetail.score;
			bestJaccard = labelDetail.jaccard;
			bestTokenLengthDiff = labelDetail.tokenLengthDiff;
		}

		if (rawValue && !hasPolarityConflict(targetPolarity, classifyOptionPolarity(rawValue))) {
			const normVal = normalizeOptionText(rawValue);
			if (normVal && normVal === normTarget) {
				bestScore = 1.0;
				bestJaccard = 1;
				bestTokenLengthDiff = 0;
			} else if (
				isMonthContext &&
				targetMonth !== null &&
				normVal &&
				resolveMonthNumber(normVal) === targetMonth &&
				bestScore < 0.95
			) {
				bestScore = 0.95;
				bestJaccard = 0.95;
				bestTokenLengthDiff = 0;
			}
		}

		if (bestScore >= minConfidence) {
			const matchedText = rawLabel || rawValue;
			evaluated.push({
				item: candidate.item,
				matchedText,
				identityKey: normalizeOptionText(matchedText) || normalizeOptionText(rawValue),
				score: bestScore,
				jaccard: bestJaccard,
				tokenLengthDiff: bestTokenLengthDiff,
			});
		}
	}

	if (evaluated.length === 0) return null;

	let best = evaluated[0];
	if (!best) return null;
	let hasAmbiguousTie = false;

	for (let i = 1; i < evaluated.length; i += 1) {
		const current = evaluated[i];
		if (!current) continue;
		const cmp = compareMatchRank(current, best);
		if (cmp > 0) {
			best = current;
			hasAmbiguousTie = false;
		} else if (cmp === 0 && current.identityKey !== best.identityKey) {
			hasAmbiguousTie = true;
		}
	}

	if (hasAmbiguousTie && !preferFirstMatch) {
		return null;
	}

	return {
		item: best.item,
		matchedText: best.matchedText,
		score: best.score,
		jaccard: best.jaccard,
		tokenLengthDiff: best.tokenLengthDiff,
	};
}

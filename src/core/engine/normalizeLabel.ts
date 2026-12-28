export function normalizeLabel(raw: string): string {
	return raw
		.toLowerCase()
		.replace(/\*/g, " ")
		.replace(/[^a-z0-9\s]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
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

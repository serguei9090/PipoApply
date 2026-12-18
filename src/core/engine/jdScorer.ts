import type { ResumeVariant } from "../schema";

export type MatchScoreBand = "high" | "medium" | "low" | "unavailable";

export interface ResumeMatchResult {
	/** 0 to 100 integer percentage, or null when scoring cannot be performed. */
	score: number | null;
	band: MatchScoreBand;
	matchedKeywords: string[];
	missingKeywords: string[];
	totalKeywords: number;
	reason?: "no_jd" | "no_resume_text" | "no_keywords";
}

export type ScoreableResumeVariant = Pick<ResumeVariant, "rawText" | "skills" | "summary">;

export interface PreparedResumeIndex {
	normalizedSkills: ReadonlySet<string>;
	resumeCorpus: string;
	resumeTokens: ReadonlySet<string>;
	matchedCuratedKeys: ReadonlySet<string>;
}

interface SkillPatternEntry {
	display: string;
	normalizedKey: string;
	pattern: RegExp;
	singleTokens: readonly string[];
	complexVariantAnchors: readonly (readonly string[])[];
	phraseWords: readonly string[];
}

const DEFAULT_MAX_KEYWORDS = 25;

/**
 * Curated technical, analytics, product, and engineering skill phrases that
 * include multi-word expressions and special punctuation tokens (e.g. C++, C#, Node.js, CI/CD).
 */
const CURATED_SKILL_PHRASES: ReadonlyArray<{ display: string; aliases?: readonly string[] }> = [
	// Languages & runtimes
	{ display: "TypeScript" },
	{ display: "JavaScript" },
	{ display: "Python" },
	{ display: "SQL" },
	{ display: "NoSQL" },
	{ display: "Java" },
	{ display: "C++" },
	{ display: "C#" },
	{ display: ".NET", aliases: ["dotnet"] },
	{ display: "Go", aliases: ["Golang"] },
	{ display: "Rust" },
	{ display: "Ruby" },
	{ display: "Kotlin" },
	{ display: "Swift" },
	{ display: "Scala" },
	{ display: "PHP" },
	{ display: "Bash", aliases: ["Shell scripting"] },
	{ display: "HTML" },
	{ display: "CSS" },
	{ display: "R" },

	// Frontend & Web
	{ display: "React", aliases: ["React.js", "ReactJS"] },
	{ display: "Next.js", aliases: ["NextJS"] },
	{ display: "Vue.js", aliases: ["Vue", "VueJS"] },
	{ display: "Angular", aliases: ["AngularJS"] },
	{ display: "Svelte" },
	{ display: "Tailwind CSS", aliases: ["Tailwind"] },
	{ display: "Node.js", aliases: ["NodeJS"] },
	{ display: "Express", aliases: ["Express.js"] },
	{ display: "NestJS" },
	{ display: "GraphQL" },
	{ display: "REST API", aliases: ["RESTful API", "REST APIs", "RESTful"] },
	{ display: "WebSockets" },
	{ display: "Vite" },
	{ display: "Webpack" },

	// Backend, Cloud & Infrastructure
	{ display: "AWS", aliases: ["Amazon Web Services"] },
	{ display: "GCP", aliases: ["Google Cloud", "Google Cloud Platform"] },
	{ display: "Azure", aliases: ["Microsoft Azure"] },
	{ display: "Docker" },
	{ display: "Kubernetes", aliases: ["K8s"] },
	{ display: "Terraform" },
	{ display: "CI/CD" },
	{ display: "Linux" },
	{ display: "Git" },
	{ display: "GitHub" },
	{ display: "FastAPI" },
	{ display: "Django" },
	{ display: "Flask" },
	{ display: "Spring Boot" },
	{ display: "PostgreSQL", aliases: ["Postgres"] },
	{ display: "MySQL" },
	{ display: "MongoDB" },
	{ display: "Redis" },
	{ display: "Elasticsearch" },
	{ display: "Microservices" },
	{ display: "Distributed Systems" },
	{ display: "System Design" },
	{ display: "Cloud Infrastructure" },
	{ display: "DevOps" },
	{ display: "SRE", aliases: ["Site Reliability"] },
	{ display: "Datadog" },
	{ display: "Prometheus" },
	{ display: "Grafana" },
	{ display: "Sentry" },

	// Data, Analytics & ML
	{ display: "dbt" },
	{ display: "Snowflake" },
	{ display: "BigQuery" },
	{ display: "Redshift" },
	{ display: "Databricks" },
	{ display: "Airflow", aliases: ["Apache Airflow"] },
	{ display: "Spark", aliases: ["Apache Spark", "PySpark"] },
	{ display: "Kafka", aliases: ["Apache Kafka"] },
	{ display: "ETL" },
	{ display: "ELT" },
	{ display: "Looker" },
	{ display: "Tableau" },
	{ display: "Power BI" },
	{ display: "Excel" },
	{ display: "Google Analytics" },
	{ display: "Amplitude" },
	{ display: "Mixpanel" },
	{ display: "Segment" },
	{ display: "Fivetran" },
	{ display: "Pandas" },
	{ display: "NumPy" },
	{ display: "Scikit-learn", aliases: ["sklearn"] },
	{ display: "PyTorch" },
	{ display: "TensorFlow" },
	{ display: "Machine Learning" },
	{ display: "Deep Learning" },
	{ display: "NLP", aliases: ["Natural Language Processing"] },
	{ display: "LLM", aliases: ["LLMs", "Large Language Models"] },
	{ display: "Data Analysis" },
	{ display: "Data Modeling" },
	{ display: "Data Visualization" },
	{ display: "Data Engineering" },
	{ display: "Data Warehouse", aliases: ["Data Warehousing"] },
	{ display: "Product Analytics" },
	{ display: "Statistical Analysis" },
	{ display: "A/B Testing", aliases: ["AB Testing", "Experimentation"] },

	// Testing, Product & Collaboration
	{ display: "Playwright" },
	{ display: "Cypress" },
	{ display: "Jest" },
	{ display: "Vitest" },
	{ display: "Unit Testing" },
	{ display: "Integration Testing" },
	{ display: "End-to-End Testing", aliases: ["E2E Testing"] },
	{ display: "Agile" },
	{ display: "Scrum" },
	{ display: "Jira" },
	{ display: "Figma" },
	{ display: "Salesforce" },
	{ display: "HubSpot" },
	{ display: "Product Management" },
	{ display: "Project Management" },
	{ display: "Stakeholder Management" },
	{ display: "Cross-Functional" },
];

const BOUNDARY_TOKEN_RE = /[a-z0-9_+#]+/g;
const PURE_BOUNDARY_TOKEN_RE = /^[a-z0-9_+#]+$/;
const MAX_REGEX_CACHE_SIZE = 1000;
const TOKEN_BOUNDARY_REGEX_CACHE = new Map<string, RegExp>();

function escapeRegex(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildTokenBoundaryRegex(term: string): RegExp {
	const escaped = escapeRegex(term);
	return new RegExp(`(?<![a-z0-9_+#])${escaped}(?![a-z0-9_+#])`, "i");
}

function getCachedTokenBoundaryRegex(termLower: string): RegExp {
	let cached = TOKEN_BOUNDARY_REGEX_CACHE.get(termLower);
	if (!cached) {
		cached = buildTokenBoundaryRegex(termLower);
		if (TOKEN_BOUNDARY_REGEX_CACHE.size < MAX_REGEX_CACHE_SIZE) {
			TOKEN_BOUNDARY_REGEX_CACHE.set(termLower, cached);
		}
	}
	return cached;
}

function extractBoundaryTokens(lowerText: string): Set<string> {
	const tokens = new Set<string>();
	const matches = lowerText.match(BOUNDARY_TOKEN_RE);
	if (matches) {
		for (const token of matches) {
			tokens.add(token);
		}
	}
	return tokens;
}

const COMPILED_SKILL_PATTERNS: readonly SkillPatternEntry[] = CURATED_SKILL_PHRASES.map((entry) => {
	const variants = [entry.display, ...(entry.aliases ?? [])].sort((a, b) => b.length - a.length);
	const body = variants.map(escapeRegex).join("|");
	const normalizedKey = entry.display.toLowerCase();
	const singleTokens: string[] = [];
	const complexVariantAnchors: string[][] = [];

	for (const variant of variants) {
		const variantLower = variant.toLowerCase();
		if (PURE_BOUNDARY_TOKEN_RE.test(variantLower)) {
			if (!singleTokens.includes(variantLower)) {
				singleTokens.push(variantLower);
			}
		} else {
			const anchors = Array.from(new Set(variantLower.match(BOUNDARY_TOKEN_RE) ?? []));
			complexVariantAnchors.push(anchors);
		}
	}

	return {
		display: entry.display,
		normalizedKey,
		pattern: new RegExp(`(?<![a-z0-9_+#])(?:${body})(?![a-z0-9_+#])`, "i"),
		singleTokens,
		complexVariantAnchors,
		phraseWords: normalizedKey.includes(" ") ? normalizedKey.split(/\s+/) : [],
	};
});

const SKILL_PATTERN_BY_KEY = new Map<string, SkillPatternEntry>(
	COMPILED_SKILL_PATTERNS.map((entry) => [entry.normalizedKey, entry]),
);

function matchesSkillEntry(
	entry: SkillPatternEntry,
	text: string,
	tokens: ReadonlySet<string>,
): boolean {
	for (const token of entry.singleTokens) {
		if (tokens.has(token)) {
			return true;
		}
	}

	if (entry.complexVariantAnchors.length === 0) {
		return false;
	}

	let hasCandidate = false;
	for (const anchors of entry.complexVariantAnchors) {
		let allPresent = true;
		for (const anchor of anchors) {
			if (!tokens.has(anchor)) {
				allPresent = false;
				break;
			}
		}
		if (allPresent) {
			hasCandidate = true;
			break;
		}
	}

	if (!hasCandidate) {
		return false;
	}

	return entry.pattern.test(text);
}

/**
 * Common English and job-posting boilerplate stop words excluded from general
 * single-term extraction so scores focus on meaningful role requirements.
 */
const STOP_WORDS = new Set([
	"about",
	"above",
	"across",
	"after",
	"again",
	"against",
	"all",
	"also",
	"always",
	"among",
	"and",
	"any",
	"applicant",
	"applicants",
	"application",
	"apply",
	"are",
	"around",
	"background",
	"based",
	"because",
	"become",
	"been",
	"before",
	"being",
	"below",
	"benefits",
	"best",
	"better",
	"between",
	"both",
	"bring",
	"build",
	"building",
	"business",
	"but",
	"can",
	"candidate",
	"candidates",
	"career",
	"collaborate",
	"collaborating",
	"collaboration",
	"color",
	"come",
	"communication",
	"company",
	"compensation",
	"competitive",
	"complex",
	"comprehensive",
	"consideration",
	"contribute",
	"core",
	"could",
	"create",
	"creating",
	"culture",
	"current",
	"customer",
	"customers",
	"daily",
	"day",
	"days",
	"deliver",
	"delivering",
	"demonstrated",
	"department",
	"description",
	"detail",
	"details",
	"develop",
	"developing",
	"development",
	"different",
	"disability",
	"diverse",
	"diversity",
	"does",
	"doing",
	"drive",
	"driving",
	"duties",
	"each",
	"education",
	"effective",
	"either",
	"eligible",
	"employee",
	"employees",
	"employer",
	"employment",
	"enable",
	"end",
	"ensure",
	"ensuring",
	"environment",
	"equal",
	"equity",
	"essential",
	"etc",
	"even",
	"every",
	"everyone",
	"excellent",
	"excited",
	"existing",
	"experience",
	"experienced",
	"fast",
	"field",
	"find",
	"first",
	"flexible",
	"focus",
	"focused",
	"following",
	"for",
	"from",
	"full",
	"function",
	"functional",
	"future",
	"gender",
	"general",
	"get",
	"give",
	"global",
	"goals",
	"good",
	"great",
	"group",
	"grow",
	"growing",
	"growth",
	"had",
	"hands",
	"has",
	"have",
	"having",
	"health",
	"help",
	"helping",
	"her",
	"here",
	"high",
	"highly",
	"him",
	"hire",
	"hiring",
	"his",
	"home",
	"how",
	"hybrid",
	"ideal",
	"identity",
	"impact",
	"implement",
	"important",
	"improve",
	"improving",
	"include",
	"including",
	"inclusive",
	"individual",
	"individuals",
	"industry",
	"information",
	"initiatives",
	"innovation",
	"innovative",
	"internal",
	"into",
	"job",
	"join",
	"joining",
	"just",
	"keep",
	"key",
	"know",
	"knowledge",
	"large",
	"lead",
	"leader",
	"leaders",
	"leadership",
	"leading",
	"learn",
	"learning",
	"least",
	"level",
	"life",
	"like",
	"location",
	"long",
	"looking",
	"love",
	"make",
	"making",
	"manage",
	"managing",
	"many",
	"marital",
	"may",
	"medical",
	"meet",
	"member",
	"members",
	"minimum",
	"mission",
	"modern",
	"more",
	"most",
	"move",
	"much",
	"multiple",
	"must",
	"national",
	"need",
	"needs",
	"new",
	"next",
	"non",
	"not",
	"now",
	"offer",
	"office",
	"often",
	"one",
	"ongoing",
	"only",
	"onsite",
	"open",
	"opportunities",
	"opportunity",
	"order",
	"organization",
	"origin",
	"other",
	"others",
	"our",
	"out",
	"over",
	"own",
	"ownership",
	"paced",
	"paid",
	"part",
	"partner",
	"partners",
	"passionate",
	"pay",
	"people",
	"per",
	"performance",
	"person",
	"personal",
	"plan",
	"platform",
	"play",
	"please",
	"plus",
	"policy",
	"position",
	"possible",
	"posting",
	"practice",
	"practices",
	"preferred",
	"problem",
	"problems",
	"process",
	"processes",
	"product",
	"products",
	"professional",
	"program",
	"programs",
	"project",
	"projects",
	"protected",
	"proven",
	"provide",
	"providing",
	"qualifications",
	"qualified",
	"quality",
	"race",
	"range",
	"real",
	"receive",
	"regard",
	"related",
	"religion",
	"remote",
	"require",
	"required",
	"requirements",
	"requires",
	"responsibilities",
	"responsibility",
	"results",
	"right",
	"role",
	"roles",
	"salary",
	"same",
	"scale",
	"scaling",
	"see",
	"seeking",
	"self",
	"senior",
	"service",
	"services",
	"set",
	"sexual",
	"shape",
	"share",
	"should",
	"similar",
	"since",
	"skills",
	"small",
	"solutions",
	"solve",
	"solving",
	"some",
	"someone",
	"specific",
	"staff",
	"stakeholders",
	"start",
	"state",
	"status",
	"still",
	"strong",
	"success",
	"successful",
	"such",
	"support",
	"supporting",
	"take",
	"taking",
	"talent",
	"team",
	"teams",
	"technical",
	"technologies",
	"technology",
	"than",
	"that",
	"the",
	"their",
	"them",
	"then",
	"there",
	"these",
	"they",
	"things",
	"think",
	"this",
	"those",
	"through",
	"time",
	"title",
	"today",
	"together",
	"tools",
	"top",
	"track",
	"under",
	"understand",
	"understanding",
	"united",
	"use",
	"used",
	"user",
	"users",
	"using",
	"value",
	"values",
	"various",
	"very",
	"veteran",
	"via",
	"vision",
	"want",
	"was",
	"way",
	"well",
	"were",
	"what",
	"when",
	"where",
	"whether",
	"which",
	"while",
	"who",
	"why",
	"will",
	"with",
	"within",
	"without",
	"work",
	"working",
	"world",
	"would",
	"written",
	"year",
	"years",
	"you",
	"your",
	"yourself",
]);

/**
 * Maps a 0-100 score to the three color bands (or unavailable when null):
 * - Green ("high"): >= 80
 * - Yellow ("medium"): 71..79
 * - Red ("low"): <= 70
 */
export function getMatchScoreBand(score: number | null): MatchScoreBand {
	if (score === null || !Number.isFinite(score)) return "unavailable";
	if (score >= 80) return "high";
	if (score >= 71) return "medium";
	return "low";
}

/**
 * Deterministically extracts normalized skill phrases and significant domain
 * terms from a job description string.
 */
export function extractJobKeywords(
	jobDescription: string,
	maxKeywords = DEFAULT_MAX_KEYWORDS,
): string[] {
	const trimmed = jobDescription.trim();
	if (!trimmed) return [];

	const lower = trimmed.toLowerCase();
	const jdTokens = extractBoundaryTokens(lower);
	const seen = new Set<string>();
	const phraseTokens = new Set<string>();
	const keywords: string[] = [];

	// 1. Curated skill phrases and special-punctuation tokens first
	for (const entry of COMPILED_SKILL_PATTERNS) {
		if (keywords.length >= maxKeywords) break;
		if (matchesSkillEntry(entry, trimmed, jdTokens)) {
			if (!seen.has(entry.normalizedKey)) {
				seen.add(entry.normalizedKey);
				for (const word of entry.phraseWords) {
					phraseTokens.add(word);
				}
				keywords.push(entry.display);
			}
		}
	}

	// 2. Supplement with frequency-ranked domain terms if room remains
	if (keywords.length < maxKeywords) {
		const counts = new Map<string, number>();
		const rawTokens = lower.match(/[a-z][a-z0-9-]{2,}/g) ?? [];
		for (const rawTok of rawTokens) {
			const tok = rawTok.replace(/^-+|-+$/g, "");
			if (tok.length < 3 || STOP_WORDS.has(tok) || /^\d+$/.test(tok)) continue;
			if (seen.has(tok) || phraseTokens.has(tok)) continue;
			counts.set(tok, (counts.get(tok) ?? 0) + 1);
		}

		// Prioritize terms appearing >= 2 times, then remaining distinct terms if we still have few keywords
		const ranked = Array.from(counts.entries()).sort((a, b) => {
			if (b[1] !== a[1]) return b[1] - a[1];
			return a[0].localeCompare(b[0]);
		});

		const minFreq = keywords.length >= 6 ? 2 : 1;
		for (const [term, freq] of ranked) {
			if (keywords.length >= maxKeywords) break;
			if (freq < minFreq) break;
			seen.add(term);
			keywords.push(term);
		}
	}

	return keywords;
}

/**
 * Pre-indexes a ResumeVariant's skills, corpus tokens, and curated skill matches
 * once so repeated scoring across many job descriptions runs in O(1) per keyword.
 */
export function prepareResumeIndex(
	variant: ScoreableResumeVariant | null | undefined,
): PreparedResumeIndex | null {
	if (!variant || !variant.rawText.trim()) {
		return null;
	}

	const normalizedSkills = new Set(
		variant.skills.map((s) => s.trim().toLowerCase()).filter(Boolean),
	);
	const resumeCorpus = [variant.summary, variant.skills.join(" "), variant.rawText]
		.filter(Boolean)
		.join("\n");
	const resumeTokens = extractBoundaryTokens(resumeCorpus.toLowerCase());
	const matchedCuratedKeys = new Set<string>();

	for (const entry of COMPILED_SKILL_PATTERNS) {
		if (matchesSkillEntry(entry, resumeCorpus, resumeTokens)) {
			matchedCuratedKeys.add(entry.normalizedKey);
		}
	}

	return {
		normalizedSkills,
		resumeCorpus,
		resumeTokens,
		matchedCuratedKeys,
	};
}

function matchesKeywordInPreparedResume(keyword: string, prepared: PreparedResumeIndex): boolean {
	const keyLower = keyword.toLowerCase();
	if (prepared.normalizedSkills.has(keyLower)) {
		return true;
	}

	// Check curated pattern index (handles aliases like Postgres -> PostgreSQL, K8s -> Kubernetes)
	if (SKILL_PATTERN_BY_KEY.has(keyLower)) {
		return prepared.matchedCuratedKeys.has(keyLower);
	}

	if (PURE_BOUNDARY_TOKEN_RE.test(keyLower)) {
		return prepared.resumeTokens.has(keyLower);
	}

	// Hyphenated or punctuated non-curated term: gate regex test on sub-token presence
	const subTokens = keyLower.match(BOUNDARY_TOKEN_RE);
	if (subTokens) {
		for (const sub of subTokens) {
			if (!prepared.resumeTokens.has(sub)) {
				return false;
			}
		}
	}

	return getCachedTokenBoundaryRegex(keyLower).test(prepared.resumeCorpus);
}

/**
 * Scores a pre-indexed resume against a job description locally with zero
 * network calls. Returns a neutral "unavailable" result when the JD is empty
 * or the prepared index is null/undefined.
 */
export function scorePreparedResumeAgainstJd(
	jobDescription: string,
	prepared: PreparedResumeIndex | null | undefined,
): ResumeMatchResult {
	const trimmedJd = jobDescription.trim();
	if (!trimmedJd) {
		return {
			score: null,
			band: "unavailable",
			matchedKeywords: [],
			missingKeywords: [],
			totalKeywords: 0,
			reason: "no_jd",
		};
	}

	if (!prepared) {
		return {
			score: null,
			band: "unavailable",
			matchedKeywords: [],
			missingKeywords: [],
			totalKeywords: 0,
			reason: "no_resume_text",
		};
	}

	const keywords = extractJobKeywords(trimmedJd);
	if (keywords.length === 0) {
		return {
			score: null,
			band: "unavailable",
			matchedKeywords: [],
			missingKeywords: [],
			totalKeywords: 0,
			reason: "no_keywords",
		};
	}

	const matchedKeywords: string[] = [];
	const missingKeywords: string[] = [];

	for (const keyword of keywords) {
		if (matchesKeywordInPreparedResume(keyword, prepared)) {
			matchedKeywords.push(keyword);
		} else {
			missingKeywords.push(keyword);
		}
	}

	const score = Math.round((matchedKeywords.length / keywords.length) * 100);
	return {
		score,
		band: getMatchScoreBand(score),
		matchedKeywords,
		missingKeywords,
		totalKeywords: keywords.length,
	};
}

/**
 * Scores a single ResumeVariant against a job description locally with zero
 * network calls. Returns a neutral "unavailable" result when the JD is empty
 * or the variant has empty rawText.
 */
export function scoreResumeAgainstJd(
	jobDescription: string,
	variant: ScoreableResumeVariant | null | undefined,
): ResumeMatchResult {
	const trimmedJd = jobDescription.trim();
	if (!trimmedJd) {
		return {
			score: null,
			band: "unavailable",
			matchedKeywords: [],
			missingKeywords: [],
			totalKeywords: 0,
			reason: "no_jd",
		};
	}

	const prepared = prepareResumeIndex(variant);
	if (!prepared) {
		return {
			score: null,
			band: "unavailable",
			matchedKeywords: [],
			missingKeywords: [],
			totalKeywords: 0,
			reason: "no_resume_text",
		};
	}

	return scorePreparedResumeAgainstJd(trimmedJd, prepared);
}

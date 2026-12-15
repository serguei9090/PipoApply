import type { z } from "zod";

export type SchemaParseResult<T> =
	| { ok: true; data: T }
	| { ok: false; error: string; issues?: z.ZodIssue[] };

/**
 * Extracts and parses JSON from an LLM response that may contain
 * markdown code fences, prose prefixes/suffixes, or nested objects.
 *
 * Strategy order:
 * 1. Direct JSON.parse
 * 2. Markdown ```json ... ``` code fence
 * 3. First `{` to last `}` (preserves nested objects)
 * 4. Last `{` to last `}` (fallback for chain-of-thought with earlier braces)
 * 5. First `[` to last `]` (array fallback)
 */
export function cleanAndParseJson(text: string): unknown {
	const cleaned = text.trim();

	// 1. Direct parse
	try {
		return JSON.parse(cleaned);
	} catch {
		// Fall through to extraction strategies
	}

	// 2. Markdown code fence
	const codeBlockRegex = /```(?:json)?\s*([\s\S]*?)\s*```/iu;
	const match = cleaned.match(codeBlockRegex);
	if (match?.[1]) {
		try {
			return JSON.parse(match[1].trim());
		} catch {
			// Fall through
		}
	}

	// 3. First '{' to last '}' BEFORE last '{' to last '}' so nested objects are not sliced
	const firstBrace = cleaned.indexOf("{");
	const lastBrace = cleaned.lastIndexOf("}");
	if (firstBrace !== -1 && lastBrace !== -1 && firstBrace < lastBrace) {
		try {
			return JSON.parse(cleaned.substring(firstBrace, lastBrace + 1));
		} catch {
			// Fall through
		}
	}

	// 4. Last '{' to last '}' fallback
	const lastStartBrace = cleaned.lastIndexOf("{");
	if (
		lastStartBrace !== -1 &&
		lastBrace !== -1 &&
		lastStartBrace > firstBrace &&
		lastStartBrace < lastBrace
	) {
		try {
			return JSON.parse(cleaned.substring(lastStartBrace, lastBrace + 1));
		} catch {
			// Fall through
		}
	}

	// 5. Array fallback: first '[' to last ']'
	const firstBracket = cleaned.indexOf("[");
	const lastBracket = cleaned.lastIndexOf("]");
	if (firstBracket !== -1 && lastBracket !== -1 && firstBracket < lastBracket) {
		try {
			return JSON.parse(cleaned.substring(firstBracket, lastBracket + 1));
		} catch {
			// Fall through
		}
	}

	// Throw the native JSON.parse error for diagnostics
	return JSON.parse(cleaned);
}

/**
 * Cleans, parses, and validates an LLM JSON response against a Zod schema.
 */
export function parseJsonWithSchema<T extends z.ZodTypeAny>(
	text: string,
	zodSchema: T,
): SchemaParseResult<z.infer<T>> {
	let parsed: unknown;
	try {
		parsed = cleanAndParseJson(text);
	} catch (err) {
		return {
			ok: false,
			error: err instanceof Error ? `Invalid JSON: ${err.message}` : "Invalid JSON response",
		};
	}

	const result = zodSchema.safeParse(parsed);
	if (!result.success) {
		const summary = result.error.issues
			.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
			.join("; ");
		return {
			ok: false,
			error: `Schema validation failed: ${summary}`,
			issues: result.error.issues,
		};
	}

	return { ok: true, data: result.data };
}

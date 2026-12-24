export const ACTIONABLE_AI_ERROR_CODES = new Set([
	"PROVIDER_NOT_CONFIGURED",
	"MISSING_API_KEY",
	"INVALID_ENDPOINT",
	"OLLAMA_CORS_ERROR",
	"HTTP_ERROR",
	"NETWORK_ERROR",
	"TIMEOUT_ERROR",
	"EMPTY_RESPONSE",
	"INVALID_JSON",
]);

export const ACTIONABLE_AI_ERROR_RE =
	/api[\s_-]?key|not configured|configure|provider|unauthorized|forbidden|401|403|429|quota|rate[\s_-]?limit|billing|credits|missing key|endpoint|model|ollama|cors/i;

export function isActionableAiError(message: string, code?: string): boolean {
	if (code && ACTIONABLE_AI_ERROR_CODES.has(code)) {
		return true;
	}
	return ACTIONABLE_AI_ERROR_RE.test(message);
}

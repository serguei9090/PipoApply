export function normalizeLabel(raw: string): string {
	return raw
		.toLowerCase()
		.replace(/\*/g, " ")
		.replace(/[^a-z0-9\s]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

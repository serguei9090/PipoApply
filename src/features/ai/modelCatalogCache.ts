import type { AiProviderId } from "../../core/schema";

export const MODEL_CATALOG_CACHE_STORAGE_KEY = "pipoapply:ai-model-catalog:v1";
export const MODEL_CATALOG_CACHE_TTL_MS = 10 * 60 * 1000;

export interface ModelCatalogCacheEntry {
	models: string[];
	fetchedAt: number;
}

export interface CachedModelCatalogResult {
	models: string[];
	fetchedAt: number;
	isStale: boolean;
}

type ModelCatalogCacheMap = Record<string, ModelCatalogCacheEntry>;

let memoryFallbackCache: ModelCatalogCacheMap = {};

export function normalizeCatalogEndpoint(endpoint?: string): string {
	const trimmed = (endpoint ?? "").trim();
	if (!trimmed) return "";
	try {
		const parsed = new URL(trimmed);
		const normalizedPath = parsed.pathname.replace(/\/+$/, "");
		return `${parsed.origin.toLowerCase()}${normalizedPath}`;
	} catch {
		return trimmed.replace(/\/+$/, "");
	}
}

export function buildModelCatalogCacheKey(provider: AiProviderId, endpoint?: string): string {
	return `${provider}::${normalizeCatalogEndpoint(endpoint)}`;
}

function getSessionStorage(): Storage | null {
	try {
		if (typeof window !== "undefined" && window.sessionStorage) {
			return window.sessionStorage;
		}
	} catch {
		return null;
	}
	return null;
}

function sanitizeCacheMap(raw: unknown): ModelCatalogCacheMap {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const next: ModelCatalogCacheMap = {};
	for (const [key, entry] of Object.entries(raw as Record<string, unknown>)) {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
		const candidate = entry as Record<string, unknown>;
		if (
			Array.isArray(candidate.models) &&
			typeof candidate.fetchedAt === "number" &&
			Number.isFinite(candidate.fetchedAt)
		) {
			const models = candidate.models.filter(
				(m): m is string => typeof m === "string" && m.length > 0,
			);
			if (models.length > 0) {
				next[key] = { models, fetchedAt: candidate.fetchedAt };
			}
		}
	}
	return next;
}

function readCacheMap(): ModelCatalogCacheMap {
	const storage = getSessionStorage();
	if (!storage) return { ...memoryFallbackCache };
	try {
		const raw = storage.getItem(MODEL_CATALOG_CACHE_STORAGE_KEY);
		if (!raw) return {};
		return sanitizeCacheMap(JSON.parse(raw));
	} catch {
		return { ...memoryFallbackCache };
	}
}

function writeCacheMap(map: ModelCatalogCacheMap): void {
	const storage = getSessionStorage();
	if (!storage) {
		memoryFallbackCache = { ...map };
		return;
	}
	try {
		if (Object.keys(map).length === 0) {
			storage.removeItem(MODEL_CATALOG_CACHE_STORAGE_KEY);
		} else {
			storage.setItem(MODEL_CATALOG_CACHE_STORAGE_KEY, JSON.stringify(map));
		}
	} catch {
		memoryFallbackCache = { ...map };
	}
}

export function getCachedModelCatalog(
	provider: AiProviderId,
	endpoint?: string,
	now = Date.now(),
): CachedModelCatalogResult | null {
	if (provider === "none") return null;
	const map = readCacheMap();
	const key = buildModelCatalogCacheKey(provider, endpoint);
	const entry = map[key];
	if (!entry || entry.models.length === 0) return null;
	return {
		models: [...entry.models],
		fetchedAt: entry.fetchedAt,
		isStale: now - entry.fetchedAt >= MODEL_CATALOG_CACHE_TTL_MS,
	};
}

export function setCachedModelCatalog(
	provider: AiProviderId,
	endpoint: string | undefined,
	models: readonly string[],
	now = Date.now(),
): void {
	if (provider === "none") return;
	const cleanModels = models.filter((m): m is string => typeof m === "string" && m.length > 0);
	if (cleanModels.length === 0) return;
	const map = readCacheMap();
	const key = buildModelCatalogCacheKey(provider, endpoint);
	map[key] = {
		models: cleanModels,
		fetchedAt: now,
	};
	writeCacheMap(map);
}

export function invalidateProviderModelCatalog(provider: AiProviderId): void {
	if (provider === "none") return;
	const map = readCacheMap();
	const prefix = `${provider}::`;
	let changed = false;
	for (const key of Object.keys(map)) {
		if (key.startsWith(prefix)) {
			Reflect.deleteProperty(map, key);
			changed = true;
		}
	}
	if (changed) {
		writeCacheMap(map);
	}
}

export function clearModelCatalogCache(): void {
	memoryFallbackCache = {};
	const storage = getSessionStorage();
	if (!storage) return;
	try {
		storage.removeItem(MODEL_CATALOG_CACHE_STORAGE_KEY);
	} catch {
		// Ignore storage cleanup errors in restricted environments
	}
}

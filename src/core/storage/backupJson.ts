import { z } from "zod";
import {
	type AggregatorConfig,
	AggregatorConfigSchema,
	CandidateProfileSchema,
	DictionaryStoreSchema,
	type ExtensionSettings,
	ExtensionSettingsSchema,
	HistoryStoreSchema,
	SCHEMA_VERSION,
} from "../schema";
import {
	type BlobVault,
	blobVault,
	decodeBase64ChunksToBytes,
	encodeBytesToBase64Chunks,
} from "./blobVault";
import { type LocalStore, localStore, migrateStorageValue } from "./localStore";

export const SAFE_DOCUMENT_MIME_TYPES = new Set<string>([
	"application/pdf",
	"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	"text/markdown",
	"text/plain",
]);

const PDF_MAGIC_HEADER = [0x25, 0x50, 0x44, 0x46, 0x2d] as const; // "%PDF-"

export function normalizeSafeDocumentMimeType(mimeType: string): string | null {
	const baseMime = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
	if (!baseMime || !SAFE_DOCUMENT_MIME_TYPES.has(baseMime)) {
		return null;
	}
	return baseMime;
}

export function hasPdfMagicHeader(data: ArrayBuffer | Uint8Array): boolean {
	const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
	if (bytes.byteLength < PDF_MAGIC_HEADER.length) {
		return false;
	}
	for (let i = 0; i < PDF_MAGIC_HEADER.length; i++) {
		if (bytes[i] !== PDF_MAGIC_HEADER[i]) {
			return false;
		}
	}
	return true;
}

export const BackupBlobEntrySchema = z.object({
	fileName: z.string(),
	mimeType: z.string(),
	base64Chunks: z.array(z.string()),
	updatedAt: z.string().optional(),
});

export type BackupBlobEntry = z.infer<typeof BackupBlobEntrySchema>;

export const BackupPayloadSchema = z.object({
	schemaVersion: z.literal(SCHEMA_VERSION),
	exportedAt: z.string(),
	profile: CandidateProfileSchema,
	dictionary: DictionaryStoreSchema,
	history: HistoryStoreSchema,
	settings: ExtensionSettingsSchema,
	aggregatorConfig: AggregatorConfigSchema.optional(),
	blobs: z.record(z.string(), BackupBlobEntrySchema).optional(),
});

export type BackupPayload = z.infer<typeof BackupPayloadSchema>;

export interface BackupParseSuccess {
	ok: true;
	data: BackupPayload;
	warnings?: string[];
}

export interface BackupParseFailure {
	ok: false;
	error: string;
	details?: string;
}

export type BackupParseResult = BackupParseSuccess | BackupParseFailure;

const CUSTOM_ENDPOINT_PROVIDERS = new Set<ExtensionSettings["aiProvider"]>([
	"openai-compat",
	"ollama",
]);

function stripSecretsFromSettings(settings: ExtensionSettings): ExtensionSettings {
	return {
		...settings,
		apiKeys: {},
		endpoints: {},
	};
}

function getConfiguredEndpointProviders(endpoints: Record<string, string>): string[] {
	return Object.entries(endpoints)
		.filter(([, value]) => value.trim().length > 0)
		.map(([provider]) => provider);
}

function stripSecretsFromAggregatorConfig(config: AggregatorConfig): AggregatorConfig {
	return {
		...config,
		apiKeys: {
			...config.apiKeys,
			adzunaAppId: "",
			adzunaAppKey: "",
			jsearchApiKey: "",
		},
	};
}

function collectReferencedBlobKeys(profile: BackupPayload["profile"]): string[] {
	const keys = new Set<string>();
	for (const variant of profile.variants) {
		if (variant.blobKey) {
			keys.add(variant.blobKey);
		}
		if (variant.coverLetterBlobKey) {
			keys.add(variant.coverLetterBlobKey);
		}
	}
	return Array.from(keys);
}

export async function exportBackupPayload(
	store: LocalStore = localStore,
	vault: BlobVault = blobVault,
): Promise<BackupPayload> {
	const [profile, dictionary, history, settings, aggregatorConfig] = await Promise.all([
		store.getProfile(),
		store.getDictionary(),
		store.getHistory(),
		store.getSettings(),
		store.getAggregatorConfig(),
	]);

	const referencedKeys = collectReferencedBlobKeys(profile);
	const blobs: Record<string, BackupBlobEntry> = {};

	for (const key of referencedKeys) {
		try {
			const record = await vault.get(key);
			if (!record) continue;
			blobs[key] = {
				fileName: record.fileName,
				mimeType: record.mimeType,
				base64Chunks: encodeBytesToBase64Chunks(record.data),
				updatedAt: record.updatedAt,
			};
		} catch {
			// Skip unreadable or oversized blob records so structured backup still succeeds
		}
	}

	return BackupPayloadSchema.parse({
		schemaVersion: SCHEMA_VERSION,
		exportedAt: new Date().toISOString(),
		profile,
		dictionary,
		history,
		settings: stripSecretsFromSettings(settings),
		aggregatorConfig: stripSecretsFromAggregatorConfig(aggregatorConfig),
		blobs,
	});
}

export async function exportBackupJson(
	store: LocalStore = localStore,
	vault: BlobVault = blobVault,
): Promise<string> {
	const payload = await exportBackupPayload(store, vault);
	return JSON.stringify(payload, null, 2);
}

export function parseBackupJson(rawJson: string): BackupParseResult {
	let parsedJson: unknown;
	try {
		parsedJson = JSON.parse(rawJson);
	} catch (err) {
		return {
			ok: false,
			error:
				"This file could not be read as a PipoApply backup. Please choose a valid .json backup file.",
			details: err instanceof Error ? err.message : String(err),
		};
	}

	let candidate: unknown = parsedJson;
	if (
		parsedJson !== null &&
		typeof parsedJson === "object" &&
		!Array.isArray(parsedJson) &&
		(parsedJson as Record<string, unknown>).schemaVersion === 1
	) {
		const raw = parsedJson as Record<string, unknown>;
		candidate = {
			...raw,
			schemaVersion: SCHEMA_VERSION,
			profile: migrateStorageValue("profile", raw.profile),
			dictionary: migrateStorageValue("dictionary", raw.dictionary),
			history: migrateStorageValue("history", raw.history),
			settings: migrateStorageValue("settings", raw.settings),
		};
	}

	const result = BackupPayloadSchema.safeParse(candidate);
	if (!result.success) {
		const summary = result.error.issues
			.slice(0, 5)
			.map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
			.join("; ");
		return {
			ok: false,
			error: "This file is not a valid PipoApply backup.",
			details: summary,
		};
	}

	const ignoredEndpointProviders = getConfiguredEndpointProviders(result.data.settings.endpoints);
	const parseWarnings: string[] = [];
	if (ignoredEndpointProviders.length > 0) {
		parseWarnings.push(
			`Ignored custom AI endpoint ${ignoredEndpointProviders.length === 1 ? "override" : "overrides"} in backup (${ignoredEndpointProviders.join(", ")}) to protect your local configuration.`,
		);
	}

	return {
		ok: true,
		data: {
			...result.data,
			settings: stripSecretsFromSettings(result.data.settings),
		},
		...(parseWarnings.length > 0 ? { warnings: parseWarnings } : {}),
	};
}

export async function importBackupJson(
	rawJson: string,
	store: LocalStore = localStore,
	vault: BlobVault = blobVault,
): Promise<BackupParseResult> {
	const parsed = parseBackupJson(rawJson);
	if (!parsed.ok) {
		return parsed;
	}

	const [existingSettings, existingAggregatorConfig] = await Promise.all([
		store.getSettings(),
		store.getAggregatorConfig(),
	]);

	const warnings: string[] = [...(parsed.warnings ?? [])];
	let resolvedAiProvider = parsed.data.settings.aiProvider;
	if (
		CUSTOM_ENDPOINT_PROVIDERS.has(resolvedAiProvider) &&
		existingSettings.aiProvider !== resolvedAiProvider
	) {
		warnings.push(
			`Kept your current AI provider ("${existingSettings.aiProvider}") instead of switching to "${resolvedAiProvider}". Configure custom endpoints manually in AI Providers settings.`,
		);
		resolvedAiProvider = existingSettings.aiProvider;
	}

	const mergedSettings: ExtensionSettings = {
		...parsed.data.settings,
		aiProvider: resolvedAiProvider,
		// Never overwrite local API keys or endpoints from a portable backup file
		apiKeys: existingSettings.apiKeys,
		endpoints: existingSettings.endpoints,
	};

	const writes: Promise<void>[] = [
		store.setProfile(parsed.data.profile),
		store.setDictionary(parsed.data.dictionary),
		store.setHistory(parsed.data.history),
		store.setSettings(mergedSettings),
	];
	if (parsed.data.aggregatorConfig) {
		writes.push(
			store.setAggregatorConfig({
				...parsed.data.aggregatorConfig,
				apiKeys: existingAggregatorConfig.apiKeys,
			}),
		);
	}
	await Promise.all(writes);

	const restoredKeys = new Set<string>();
	const failedKeys = new Set<string>();
	const embeddedBlobs = parsed.data.blobs ?? {};

	for (const [key, entry] of Object.entries(embeddedBlobs)) {
		try {
			const bytes = decodeBase64ChunksToBytes(entry.base64Chunks);
			const rawMime = entry.mimeType.trim();
			let resolvedMime: string | null;
			if (rawMime === "") {
				resolvedMime = hasPdfMagicHeader(bytes) ? "application/pdf" : "application/octet-stream";
			} else {
				resolvedMime = normalizeSafeDocumentMimeType(rawMime);
			}
			if (!resolvedMime) {
				failedKeys.add(key);
				warnings.push(
					`Skipped file "${entry.fileName || key}" (unsupported MIME type "${rawMime}").`,
				);
				continue;
			}
			await vault.put(key, bytes, {
				fileName: entry.fileName,
				mimeType: resolvedMime,
			});
			restoredKeys.add(key);
		} catch (err) {
			failedKeys.add(key);
			const reason = err instanceof Error ? err.message : "invalid file data";
			warnings.push(`Skipped file "${entry.fileName || key}" (${reason}).`);
		}
	}

	const referencedKeys = collectReferencedBlobKeys(parsed.data.profile);
	const absentKeys = referencedKeys.filter((key) => !restoredKeys.has(key) && !failedKeys.has(key));
	if (absentKeys.length > 0) {
		warnings.push(
			`${absentKeys.length} attached resume or cover letter ${absentKeys.length === 1 ? "file was" : "files were"} not included in this backup. Re-upload ${absentKeys.length === 1 ? "it" : "them"} in the Resume Vault if needed.`,
		);
	}

	return {
		...parsed,
		...(warnings.length > 0 ? { warnings } : {}),
	};
}

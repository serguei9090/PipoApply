import { z } from "zod";
import {
	type AggregatorCache,
	AggregatorCacheSchema,
	type AggregatorConfig,
	AggregatorConfigSchema,
	ApplicationDefaultsSchema,
	ApplicationHistoryEntrySchema,
	AutofillCategoriesSchema,
	type CandidateProfile,
	CandidateProfileSchema,
	DictionaryEntrySchema,
	type DictionaryStore,
	DictionaryStoreSchema,
	DiscoveredJobSchema,
	EducationEntrySchema,
	EeoInfoSchema,
	EndpointUrlSchema,
	ExperienceEntrySchema,
	type ExtensionSettings,
	ExtensionSettingsSchema,
	type HistoryStore,
	HistoryStoreSchema,
	PersonalInfoSchema,
	QueueItemSchema,
	type QueueState,
	QueueStateSchema,
	ResumeVariantSchema,
	SCHEMA_VERSION,
	SourceFetchMetaSchema,
	WorkAuthorizationSchema,
} from "../schema";

export const STORAGE_KEYS = {
	profile: "profile",
	dictionary: "dictionary",
	history: "history",
	settings: "settings",
	queueState: "queueState",
	aggregatorConfig: "aggregatorConfig",
	aggregatorCache: "aggregatorCache",
} as const;

export type StorageKey = keyof typeof STORAGE_KEYS;

export const ALL_STORAGE_KEYS: readonly StorageKey[] = [
	"profile",
	"dictionary",
	"history",
	"settings",
	"queueState",
	"aggregatorConfig",
	"aggregatorCache",
];

export const QUARANTINE_KEY_PREFIX = "quarantine:";

export function getQuarantineStorageKey(key: StorageKey): string {
	return `${QUARANTINE_KEY_PREFIX}${key}`;
}

export interface MigrationIssue {
	path: string;
	message: string;
}

export interface StorageMigrationResult<T> {
	data: T;
	salvaged: boolean;
	upgraded: boolean;
	rawPayload: unknown;
	issues: MigrationIssue[];
}

export interface QuarantineSnapshot {
	key: StorageKey;
	quarantinedAt: string;
	schemaVersion: number;
	rawPayload: unknown;
	issues: MigrationIssue[];
}

export interface QuarantineExportOptions {
	includeSecrets?: boolean;
}

export interface StorageSchemaMap {
	profile: CandidateProfile;
	dictionary: DictionaryStore;
	history: HistoryStore;
	settings: ExtensionSettings;
	queueState: QueueState;
	aggregatorConfig: AggregatorConfig;
	aggregatorCache: AggregatorCache;
}

export interface StorageBackend {
	get(keys: string | string[]): Promise<Record<string, unknown>>;
	set(items: Record<string, unknown>): Promise<void>;
	remove(keys: string | string[]): Promise<void>;
	clear(): Promise<void>;
}

type MigratorFn = (raw: Record<string, unknown>) => Record<string, unknown>;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeProfileRecord(record: Record<string, unknown>): {
	record: Record<string, unknown>;
	changed: boolean;
} {
	if (!isPlainRecord(record.eeo)) {
		return { record, changed: false };
	}
	const rawRace = record.eeo.raceEthnicity;
	if (typeof rawRace === "string" && /^hispanic\s+or\s+latino$/i.test(rawRace.trim())) {
		const existingHispanic = record.eeo.hispanicLatino;
		const nextHispanic =
			typeof existingHispanic === "string" && existingHispanic.trim().length > 0
				? existingHispanic
				: "Yes";
		return {
			record: {
				...record,
				eeo: {
					...record.eeo,
					hispanicLatino: nextHispanic,
					raceEthnicity: "",
				},
			},
			changed: true,
		};
	}
	return { record, changed: false };
}

function migrateProfileV1ToV2(raw: Record<string, unknown>): Record<string, unknown> {
	const personal = isPlainRecord(raw.personal) ? raw.personal : {};
	const workAuthorization = isPlainRecord(raw.workAuthorization) ? raw.workAuthorization : {};
	const applicationDefaults = isPlainRecord(raw.applicationDefaults) ? raw.applicationDefaults : {};

	return {
		...raw,
		// Existing v1 profiles bypass the first-install onboarding wizard automatically.
		onboardingCompleted:
			typeof raw.onboardingCompleted === "boolean" ? raw.onboardingCompleted : true,
		personal: {
			country: "United States",
			...personal,
		},
		workAuthorization: {
			authorizedInUS: true,
			requiresSponsorship: false,
			willingToRelocate: false,
			noticePeriod: "2 weeks",
			...workAuthorization,
		},
		applicationDefaults: {
			referralSource: "LinkedIn",
			underNonCompete: false,
			previouslyEmployed: false,
			referredBy: "N/A",
			...applicationDefaults,
		},
	};
}

const MIGRATORS: Partial<Record<StorageKey, Record<number, MigratorFn>>> = {
	profile: {
		1: migrateProfileV1ToV2,
	},
};

const MAX_RECORDED_ISSUES = 20;

function getSchemaForKey<K extends StorageKey>(key: K) {
	switch (key) {
		case "profile":
			return CandidateProfileSchema;
		case "dictionary":
			return DictionaryStoreSchema;
		case "history":
			return HistoryStoreSchema;
		case "settings":
			return ExtensionSettingsSchema;
		case "queueState":
			return QueueStateSchema;
		case "aggregatorConfig":
			return AggregatorConfigSchema;
		case "aggregatorCache":
			return AggregatorCacheSchema;
	}
}

function pushIssue(issues: MigrationIssue[], path: string, message: string): void {
	if (issues.length >= MAX_RECORDED_ISSUES) return;
	issues.push({ path: path || "root", message });
}

function appendZodIssues(issues: MigrationIssue[], basePath: string, zodError: z.ZodError): void {
	for (const issue of zodError.issues) {
		if (issues.length >= MAX_RECORDED_ISSUES) return;
		const suffix = issue.path.map(String).join(".");
		const fullPath = basePath && suffix ? `${basePath}.${suffix}` : basePath || suffix || "root";
		pushIssue(issues, fullPath, issue.message);
	}
}

function salvageLeafField<T extends z.ZodTypeAny>(
	fieldSchema: T,
	rawValue: unknown,
	path: string,
	issues: MigrationIssue[],
): z.infer<T> {
	const parsed = fieldSchema.safeParse(rawValue);
	if (parsed.success) {
		return parsed.data;
	}
	appendZodIssues(issues, path, parsed.error);
	return fieldSchema.parse(undefined);
}

function salvageStringRecord(
	rawValue: unknown,
	path: string,
	issues: MigrationIssue[],
): Record<string, string> {
	if (rawValue === undefined) {
		return {};
	}
	if (!isPlainRecord(rawValue)) {
		pushIssue(issues, path, "Expected object map of string values");
		return {};
	}
	const result: Record<string, string> = {};
	for (const [entryKey, entryVal] of Object.entries(rawValue)) {
		if (typeof entryVal === "string") {
			result[entryKey] = entryVal;
		} else {
			pushIssue(issues, `${path}.${entryKey}`, "Expected string, received invalid value");
		}
	}
	return result;
}

function salvageValidatedStringRecord(
	rawValue: unknown,
	path: string,
	valueSchema: z.ZodType<string>,
	issues: MigrationIssue[],
): Record<string, string> {
	if (rawValue === undefined) {
		return {};
	}
	if (!isPlainRecord(rawValue)) {
		pushIssue(issues, path, "Expected object map of string values");
		return {};
	}
	const result: Record<string, string> = {};
	for (const [entryKey, entryVal] of Object.entries(rawValue)) {
		const parsed = valueSchema.safeParse(entryVal);
		if (parsed.success) {
			result[entryKey] = parsed.data;
		} else {
			appendZodIssues(issues, `${path}.${entryKey}`, parsed.error);
		}
	}
	return result;
}

function salvageObjectSection<T extends z.ZodRawShape>(
	objectSchema: z.ZodObject<T>,
	rawValue: unknown,
	basePath: string,
	issues: MigrationIssue[],
): z.infer<z.ZodObject<T>> {
	if (rawValue === undefined) {
		return objectSchema.parse({});
	}
	if (!isPlainRecord(rawValue)) {
		pushIssue(issues, basePath, "Expected object section");
		return objectSchema.parse({});
	}
	const salvaged: Record<string, unknown> = {};
	for (const [fieldKey, fieldSchema] of Object.entries(objectSchema.shape)) {
		const fieldPath = basePath ? `${basePath}.${fieldKey}` : fieldKey;
		salvaged[fieldKey] = salvageLeafField(
			fieldSchema as z.ZodTypeAny,
			rawValue[fieldKey],
			fieldPath,
			issues,
		);
	}
	return objectSchema.parse(salvaged);
}

function salvageArrayItems<T extends z.ZodTypeAny>(
	itemSchema: T,
	rawValue: unknown,
	basePath: string,
	issues: MigrationIssue[],
): Array<z.infer<T>> {
	if (rawValue === undefined) {
		return [];
	}
	if (!Array.isArray(rawValue)) {
		pushIssue(issues, basePath, "Expected array");
		return [];
	}
	const validItems: Array<z.infer<T>> = [];
	for (let i = 0; i < rawValue.length; i += 1) {
		const parsed = itemSchema.safeParse(rawValue[i]);
		if (parsed.success) {
			validItems.push(parsed.data);
		} else {
			appendZodIssues(issues, `${basePath}[${i}]`, parsed.error);
		}
	}
	return validItems;
}

function salvageProfile(
	record: Record<string, unknown>,
	issues: MigrationIssue[],
): CandidateProfile {
	const personal = salvageObjectSection(PersonalInfoSchema, record.personal, "personal", issues);
	const workAuthorization = salvageObjectSection(
		WorkAuthorizationSchema,
		record.workAuthorization,
		"workAuthorization",
		issues,
	);
	const experience = salvageArrayItems(
		ExperienceEntrySchema,
		record.experience,
		"experience",
		issues,
	);
	const education = salvageArrayItems(EducationEntrySchema, record.education, "education", issues);
	const eeo = salvageObjectSection(EeoInfoSchema, record.eeo, "eeo", issues);
	const applicationDefaults = salvageObjectSection(
		ApplicationDefaultsSchema,
		record.applicationDefaults,
		"applicationDefaults",
		issues,
	);
	const skills = salvageArrayItems(z.string(), record.skills, "skills", issues);
	const variants = salvageArrayItems(ResumeVariantSchema, record.variants, "variants", issues);
	let activeVariantId = salvageLeafField(
		CandidateProfileSchema.shape.activeVariantId,
		record.activeVariantId,
		"activeVariantId",
		issues,
	);

	// Reconcile cross-field reference if the active variant was dropped or does not exist
	if (activeVariantId !== null && !variants.some((variant) => variant.id === activeVariantId)) {
		activeVariantId = variants[0]?.id ?? null;
	}

	return CandidateProfileSchema.parse({
		schemaVersion: SCHEMA_VERSION,
		personal,
		workAuthorization,
		experience,
		education,
		eeo,
		applicationDefaults,
		skills,
		variants,
		activeVariantId,
	});
}

function salvageDictionary(
	record: Record<string, unknown>,
	issues: MigrationIssue[],
): DictionaryStore {
	const entries = salvageArrayItems(DictionaryEntrySchema, record.entries, "entries", issues);
	return DictionaryStoreSchema.parse({
		schemaVersion: SCHEMA_VERSION,
		entries,
	});
}

function salvageHistory(record: Record<string, unknown>, issues: MigrationIssue[]): HistoryStore {
	const entries = salvageArrayItems(
		ApplicationHistoryEntrySchema,
		record.entries,
		"entries",
		issues,
	);
	return HistoryStoreSchema.parse({
		schemaVersion: SCHEMA_VERSION,
		entries,
	});
}

function salvageSettings(
	record: Record<string, unknown>,
	issues: MigrationIssue[],
): ExtensionSettings {
	const theme = salvageLeafField(
		ExtensionSettingsSchema.shape.theme,
		record.theme,
		"theme",
		issues,
	);
	const aiProvider = salvageLeafField(
		ExtensionSettingsSchema.shape.aiProvider,
		record.aiProvider,
		"aiProvider",
		issues,
	);
	const models = salvageStringRecord(record.models, "models", issues);
	const endpoints = salvageValidatedStringRecord(
		record.endpoints,
		"endpoints",
		EndpointUrlSchema,
		issues,
	);
	const apiKeys = salvageStringRecord(record.apiKeys, "apiKeys", issues);
	const autoLogOnFill = salvageLeafField(
		ExtensionSettingsSchema.shape.autoLogOnFill,
		record.autoLogOnFill,
		"autoLogOnFill",
		issues,
	);
	const showOverlay = salvageLeafField(
		ExtensionSettingsSchema.shape.showOverlay,
		record.showOverlay,
		"showOverlay",
		issues,
	);
	const overlayCorner = salvageLeafField(
		ExtensionSettingsSchema.shape.overlayCorner,
		record.overlayCorner,
		"overlayCorner",
		issues,
	);
	const autoSaveAnswers = salvageLeafField(
		ExtensionSettingsSchema.shape.autoSaveAnswers,
		record.autoSaveAnswers,
		"autoSaveAnswers",
		issues,
	);
	const autofillCategories = salvageObjectSection(
		AutofillCategoriesSchema,
		record.autofillCategories,
		"autofillCategories",
		issues,
	);

	return ExtensionSettingsSchema.parse({
		schemaVersion: SCHEMA_VERSION,
		theme,
		aiProvider,
		models,
		endpoints,
		apiKeys,
		autoLogOnFill,
		showOverlay,
		overlayCorner,
		autoSaveAnswers,
		autofillCategories,
	});
}

function salvageQueueState(record: Record<string, unknown>, issues: MigrationIssue[]): QueueState {
	const groupId = salvageLeafField(
		QueueStateSchema.shape.groupId,
		record.groupId,
		"groupId",
		issues,
	);
	const items = salvageArrayItems(QueueItemSchema, record.items, "items", issues);
	let activeIndex = salvageLeafField(
		QueueStateSchema.shape.activeIndex,
		record.activeIndex,
		"activeIndex",
		issues,
	);
	const status = salvageLeafField(QueueStateSchema.shape.status, record.status, "status", issues);
	const nextRunAt = salvageLeafField(
		QueueStateSchema.shape.nextRunAt,
		record.nextRunAt,
		"nextRunAt",
		issues,
	);

	// Reconcile activeIndex against surviving queue items
	if (items.length === 0) {
		activeIndex = 0;
	} else if (activeIndex > items.length) {
		activeIndex = items.length;
	}

	return QueueStateSchema.parse({
		schemaVersion: SCHEMA_VERSION,
		groupId,
		items,
		activeIndex,
		status,
		nextRunAt,
	});
}

function salvageAggregatorCache(
	record: Record<string, unknown>,
	issues: MigrationIssue[],
): AggregatorCache {
	const jobs = salvageArrayItems(DiscoveredJobSchema, record.jobs, "jobs", issues);
	const sourceMeta: AggregatorCache["sourceMeta"] = {};
	if (record.sourceMeta !== undefined) {
		if (!isPlainRecord(record.sourceMeta)) {
			pushIssue(issues, "sourceMeta", "Expected object map of source fetch metadata");
		} else {
			for (const [sourceKey, metaValue] of Object.entries(record.sourceMeta)) {
				const parsed = SourceFetchMetaSchema.safeParse(metaValue);
				if (parsed.success) {
					sourceMeta[sourceKey] = parsed.data;
				} else {
					appendZodIssues(issues, `sourceMeta.${sourceKey}`, parsed.error);
				}
			}
		}
	}
	const updatedAt = salvageLeafField(
		AggregatorCacheSchema.shape.updatedAt,
		record.updatedAt,
		"updatedAt",
		issues,
	);
	const scoredResumeHash = salvageLeafField(
		AggregatorCacheSchema.shape.scoredResumeHash,
		record.scoredResumeHash,
		"scoredResumeHash",
		issues,
	);

	return AggregatorCacheSchema.parse({
		jobs,
		sourceMeta,
		updatedAt,
		scoredResumeHash,
	});
}

function salvageByKey<K extends StorageKey>(
	key: K,
	record: Record<string, unknown>,
	issues: MigrationIssue[],
): StorageSchemaMap[K] {
	switch (key) {
		case "profile":
			return salvageProfile(record, issues) as StorageSchemaMap[K];
		case "dictionary":
			return salvageDictionary(record, issues) as StorageSchemaMap[K];
		case "history":
			return salvageHistory(record, issues) as StorageSchemaMap[K];
		case "settings":
			return salvageSettings(record, issues) as StorageSchemaMap[K];
		case "queueState":
			return salvageQueueState(record, issues) as StorageSchemaMap[K];
		case "aggregatorConfig":
			return AggregatorConfigSchema.parse({}) as StorageSchemaMap[K];
		case "aggregatorCache":
			return salvageAggregatorCache(record, issues) as StorageSchemaMap[K];
	}
}

export function migrateStorageValueWithMetadata<K extends StorageKey>(
	key: K,
	raw: unknown,
): StorageMigrationResult<StorageSchemaMap[K]> {
	const schema = getSchemaForKey(key);
	if (raw === undefined) {
		return {
			data: schema.parse({}) as StorageSchemaMap[K],
			salvaged: false,
			upgraded: false,
			rawPayload: raw,
			issues: [],
		};
	}

	if (!isPlainRecord(raw)) {
		return {
			data: schema.parse({}) as StorageSchemaMap[K],
			salvaged: true,
			upgraded: false,
			rawPayload: raw,
			issues: [{ path: "root", message: "Expected object record in storage" }],
		};
	}

	let record: Record<string, unknown> = { ...raw };
	const originalVersion = record.schemaVersion;
	let version = typeof originalVersion === "number" ? originalVersion : 0;
	let upgraded = false;

	if (version < SCHEMA_VERSION) {
		const keyMigrators = MIGRATORS[key];
		while (version < SCHEMA_VERSION) {
			const step = keyMigrators?.[version];
			if (step) {
				record = step(record);
			}
			version += 1;
		}
		record.schemaVersion = SCHEMA_VERSION;
		upgraded = true;
	} else if (originalVersion !== SCHEMA_VERSION) {
		upgraded = true;
	}

	if (key === "profile") {
		const normalized = normalizeProfileRecord(record);
		record = normalized.record;
		if (normalized.changed) {
			upgraded = true;
		}
	}

	const parsed = schema.safeParse(record);
	if (parsed.success) {
		return {
			data: parsed.data as StorageSchemaMap[K],
			salvaged: false,
			upgraded,
			rawPayload: raw,
			issues: [],
		};
	}

	const issues: MigrationIssue[] = [];
	const salvagedData = salvageByKey(key, record, issues);
	if (issues.length === 0) {
		appendZodIssues(issues, "", parsed.error);
	}

	return {
		data: salvagedData,
		salvaged: true,
		upgraded,
		rawPayload: raw,
		issues,
	};
}

export function migrateStorageValue<K extends StorageKey>(
	key: K,
	raw: unknown,
): StorageSchemaMap[K] {
	return migrateStorageValueWithMetadata(key, raw).data;
}

const QuarantineSnapshotSchema = z.object({
	key: z.enum([
		"profile",
		"dictionary",
		"history",
		"settings",
		"queueState",
		"aggregatorConfig",
		"aggregatorCache",
	]),
	quarantinedAt: z.string(),
	schemaVersion: z.number(),
	rawPayload: z.unknown(),
	issues: z
		.array(
			z.object({
				path: z.string(),
				message: z.string(),
			}),
		)
		.default([]),
});

const AGGREGATOR_NON_SECRET_API_KEY_FIELDS = [
	"adzunaEnabled",
	"adzunaCountry",
	"jsearchEnabled",
] as const;

function sanitizeQuarantinedPayload(
	key: StorageKey,
	rawPayload: unknown,
	includeSecrets: boolean,
): unknown {
	if (includeSecrets || !isPlainRecord(rawPayload)) {
		return rawPayload;
	}
	if (key === "settings") {
		return {
			...rawPayload,
			apiKeys: {},
			endpoints: {},
		};
	}
	if (key === "aggregatorConfig") {
		if (!isPlainRecord(rawPayload.apiKeys)) {
			return {
				...rawPayload,
				apiKeys: {},
			};
		}
		const sanitizedApiKeys: Record<string, unknown> = {
			adzunaAppId: "",
			adzunaAppKey: "",
			jsearchApiKey: "",
		};
		for (const field of AGGREGATOR_NON_SECRET_API_KEY_FIELDS) {
			if (Object.hasOwn(rawPayload.apiKeys, field)) {
				sanitizedApiKeys[field] = rawPayload.apiKeys[field];
			}
		}
		return {
			...rawPayload,
			apiKeys: sanitizedApiKeys,
		};
	}
	return rawPayload;
}

export function createMemoryStorageBackend(
	initialData: Record<string, unknown> = {},
): StorageBackend {
	const store = new Map<string, unknown>(Object.entries(initialData));

	return {
		async get(keys: string | string[]): Promise<Record<string, unknown>> {
			const keyList = Array.isArray(keys) ? keys : [keys];
			const result: Record<string, unknown> = {};
			for (const k of keyList) {
				if (store.has(k)) {
					result[k] = structuredClone(store.get(k));
				}
			}
			return result;
		},
		async set(items: Record<string, unknown>): Promise<void> {
			for (const [k, v] of Object.entries(items)) {
				store.set(k, structuredClone(v));
			}
		},
		async remove(keys: string | string[]): Promise<void> {
			const keyList = Array.isArray(keys) ? keys : [keys];
			for (const k of keyList) {
				store.delete(k);
			}
		},
		async clear(): Promise<void> {
			store.clear();
		},
	};
}

function hasChromeLocalStorage(): boolean {
	return (
		typeof chrome !== "undefined" &&
		typeof chrome.storage?.local?.get === "function" &&
		typeof chrome.storage?.local?.set === "function" &&
		typeof chrome.storage?.local?.remove === "function" &&
		typeof chrome.storage?.local?.clear === "function"
	);
}

function getDefaultBackend(): StorageBackend {
	const fallback = createMemoryStorageBackend();
	if (hasChromeLocalStorage()) {
		return {
			get: (keys) =>
				hasChromeLocalStorage() ? chrome.storage.local.get(keys) : fallback.get(keys),
			set: (items) =>
				hasChromeLocalStorage() ? chrome.storage.local.set(items) : fallback.set(items),
			remove: (keys) =>
				hasChromeLocalStorage() ? chrome.storage.local.remove(keys) : fallback.remove(keys),
			clear: () => (hasChromeLocalStorage() ? chrome.storage.local.clear() : fallback.clear()),
		};
	}
	return fallback;
}

export interface LocalStore {
	get<K extends StorageKey>(key: K): Promise<StorageSchemaMap[K]>;
	set<K extends StorageKey>(key: K, value: StorageSchemaMap[K]): Promise<void>;
	clear(): Promise<void>;
	getProfile(): Promise<CandidateProfile>;
	setProfile(profile: CandidateProfile): Promise<void>;
	getDictionary(): Promise<DictionaryStore>;
	setDictionary(dictionary: DictionaryStore): Promise<void>;
	getHistory(): Promise<HistoryStore>;
	setHistory(history: HistoryStore): Promise<void>;
	getSettings(): Promise<ExtensionSettings>;
	setSettings(settings: ExtensionSettings): Promise<void>;
	getQueueState(): Promise<QueueState>;
	setQueueState(queueState: QueueState): Promise<void>;
	getAggregatorConfig(): Promise<AggregatorConfig>;
	setAggregatorConfig(config: AggregatorConfig): Promise<void>;
	getAggregatorCache(): Promise<AggregatorCache>;
	setAggregatorCache(cache: AggregatorCache): Promise<void>;
	getQuarantine(key: StorageKey): Promise<QuarantineSnapshot | null>;
	listQuarantines(): Promise<QuarantineSnapshot[]>;
	exportQuarantineJson(key: StorageKey, options?: QuarantineExportOptions): Promise<string | null>;
	dismissQuarantine(key: StorageKey): Promise<void>;
}

export function createLocalStore(backend: StorageBackend = getDefaultBackend()): LocalStore {
	async function get<K extends StorageKey>(key: K): Promise<StorageSchemaMap[K]> {
		const rawMap = await backend.get(key);
		const rawValue = rawMap[key];
		const result = migrateStorageValueWithMetadata(key, rawValue);

		// Save an immutable raw quarantine snapshot BEFORE persisting any salvaged or upgraded value.
		if (result.salvaged) {
			const quarantineKey = getQuarantineStorageKey(key);
			const existingMap = await backend.get(quarantineKey);
			if (existingMap[quarantineKey] === undefined || existingMap[quarantineKey] === null) {
				const snapshot: QuarantineSnapshot = {
					key,
					quarantinedAt: new Date().toISOString(),
					schemaVersion: SCHEMA_VERSION,
					rawPayload: result.rawPayload,
					issues: result.issues,
				};
				await backend.set({ [quarantineKey]: snapshot });
			}
		}

		if (rawValue !== undefined && (result.salvaged || result.upgraded)) {
			await backend.set({ [key]: result.data });
		}

		return result.data;
	}

	async function set<K extends StorageKey>(key: K, value: StorageSchemaMap[K]): Promise<void> {
		const schema = getSchemaForKey(key);
		const validated = schema.parse({
			...value,
			schemaVersion: SCHEMA_VERSION,
		});
		await backend.set({ [key]: validated });
	}

	function parseQuarantineSnapshot(rawSnapshot: unknown): QuarantineSnapshot | null {
		if (rawSnapshot === undefined || rawSnapshot === null) {
			return null;
		}
		const parsed = QuarantineSnapshotSchema.safeParse(rawSnapshot);
		if (!parsed.success) {
			return null;
		}
		return {
			key: parsed.data.key,
			quarantinedAt: parsed.data.quarantinedAt,
			schemaVersion: parsed.data.schemaVersion,
			rawPayload: parsed.data.rawPayload,
			issues: parsed.data.issues,
		};
	}

	async function getQuarantine(key: StorageKey): Promise<QuarantineSnapshot | null> {
		const quarantineKey = getQuarantineStorageKey(key);
		const rawMap = await backend.get(quarantineKey);
		return parseQuarantineSnapshot(rawMap[quarantineKey]);
	}

	async function listQuarantines(): Promise<QuarantineSnapshot[]> {
		const keys = ALL_STORAGE_KEYS.map((key) => getQuarantineStorageKey(key));
		const rawMap = await backend.get(keys);
		const snapshots: QuarantineSnapshot[] = [];
		for (const key of ALL_STORAGE_KEYS) {
			const snapshot = parseQuarantineSnapshot(rawMap[getQuarantineStorageKey(key)]);
			if (snapshot) {
				snapshots.push(snapshot);
			}
		}
		return snapshots;
	}

	async function exportQuarantineJson(
		key: StorageKey,
		options?: QuarantineExportOptions,
	): Promise<string | null> {
		const snapshot = await getQuarantine(key);
		if (!snapshot) {
			return null;
		}
		const includeSecrets = options?.includeSecrets === true;
		const exportPayload: QuarantineSnapshot = {
			...snapshot,
			rawPayload: sanitizeQuarantinedPayload(key, snapshot.rawPayload, includeSecrets),
		};
		return JSON.stringify(exportPayload, null, 2);
	}

	async function dismissQuarantine(key: StorageKey): Promise<void> {
		await backend.remove(getQuarantineStorageKey(key));
	}

	return {
		get,
		set,
		clear: () => backend.clear(),
		getProfile: () => get("profile"),
		setProfile: (profile) => set("profile", profile),
		getDictionary: () => get("dictionary"),
		setDictionary: (dictionary) => set("dictionary", dictionary),
		getHistory: () => get("history"),
		setHistory: (history) => set("history", history),
		getSettings: () => get("settings"),
		setSettings: (settings) => set("settings", settings),
		getQueueState: () => get("queueState"),
		setQueueState: (queueState) => set("queueState", queueState),
		getAggregatorConfig: () => get("aggregatorConfig"),
		setAggregatorConfig: (config) => set("aggregatorConfig", config),
		getAggregatorCache: () => get("aggregatorCache"),
		setAggregatorCache: (cache) => set("aggregatorCache", cache),
		getQuarantine,
		listQuarantines,
		exportQuarantineJson,
		dismissQuarantine,
	};
}

export const localStore: LocalStore = createLocalStore();

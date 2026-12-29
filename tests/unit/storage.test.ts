import { describe, expect, it, mock } from "bun:test";
import { z } from "zod";
import { AI_PROVIDER_DEFAULTS, chatCompletion, resolveProviderConfig } from "../../src/core/ai";
import { ExtensionSettingsSchema, SCHEMA_VERSION } from "../../src/core/schema";
import {
	MAX_RESUME_BLOB_BYTES,
	type ResumeBlobRecord,
	type StorageBackend,
	createIndexedDbBlobVault,
	createLocalStore,
	createMemoryBlobVault,
	createMemoryStorageBackend,
	decodeBase64ChunksToBytes,
	encodeBytesToBase64Chunks,
	exportBackupJson,
	getQuarantineStorageKey,
	importBackupJson,
	migrateStorageValue,
	migrateStorageValueWithMetadata,
	parseBackupJson,
	syncStorageChange,
} from "../../src/core/storage";

describe("localStore", () => {
	it("returns schema defaults when storage is empty", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const profile = await store.getProfile();
		const dict = await store.getDictionary();
		const history = await store.getHistory();
		const settings = await store.getSettings();
		const queue = await store.getQueueState();

		expect(profile.schemaVersion).toBe(SCHEMA_VERSION);
		expect(profile.onboardingCompleted).toBe(false);
		expect(profile.personal.country).toBe("");
		expect(profile.workAuthorization.authorizedInUS).toBeNull();
		expect(profile.workAuthorization.requiresSponsorship).toBeNull();
		expect(dict.entries).toEqual([]);
		expect(history.entries).toEqual([]);
		expect(settings.theme).toBe("system");
		expect(queue.status).toBe("idle");
	});

	it("migrates unversioned storage records to schemaVersion 1", async () => {
		const backend = createMemoryStorageBackend({
			settings: { theme: "dark", aiProvider: "gemini" },
		});
		const store = createLocalStore(backend);

		const settings = await store.getSettings();
		expect(settings.schemaVersion).toBe(SCHEMA_VERSION);
		expect(settings.theme).toBe("dark");
		expect(settings.aiProvider).toBe("gemini");

		const persisted = await backend.get("settings");
		expect((persisted.settings as { schemaVersion?: number }).schemaVersion).toBe(SCHEMA_VERSION);
	});

	it("falls back to defaults on corrupted storage values", () => {
		const migrated = migrateStorageValue("history", { entries: "not-an-array" });
		expect(migrated.schemaVersion).toBe(SCHEMA_VERSION);
		expect(migrated.entries).toEqual([]);
	});

	it("round-trips typed profile and dictionary updates", async () => {
		const store = createLocalStore(createMemoryStorageBackend());
		const profile = await store.getProfile();
		profile.personal.firstName = "Ada";
		profile.personal.lastName = "Lovelace";
		profile.personal.email = "ada@example.com";
		await store.setProfile(profile);

		const loaded = await store.getProfile();
		expect(loaded.personal.firstName).toBe("Ada");
		expect(loaded.personal.email).toBe("ada@example.com");
	});

	it("loads existing v2 profiles with defaults for new fields and migrates Hispanic or Latino into hispanicLatino", async () => {
		const backend = createMemoryStorageBackend({
			profile: {
				schemaVersion: SCHEMA_VERSION,
				onboardingCompleted: true,
				personal: {
					firstName: "Elena",
					lastName: "Rojas",
					email: "elena@example.com",
					country: "United States",
				},
				workAuthorization: {
					authorizedInUS: true,
					requiresSponsorship: false,
				},
				eeo: {
					gender: "Female",
					raceEthnicity: "Hispanic or Latino",
				},
			},
		});
		const store = createLocalStore(backend);

		const loaded = await store.getProfile();
		expect(loaded.schemaVersion).toBe(SCHEMA_VERSION);
		expect(loaded.personal.streetAddress).toBe("");
		expect(loaded.personal.pronouns).toBe("");
		expect(loaded.personal.phoneCountryCode).toBe("");
		expect(loaded.workAuthorization.authorizedInUS).toBe(true);
		expect(loaded.workAuthorization.authorizedCountries).toEqual([]);
		expect(loaded.skills).toEqual([]);
		expect(loaded.eeo.hispanicLatino).toBe("Yes");
		expect(loaded.eeo.raceEthnicity).toBe("");

		const persisted = await backend.get("profile");
		const persistedProfile = persisted.profile as {
			eeo?: { hispanicLatino?: string; raceEthnicity?: string };
		};
		expect(persistedProfile.eeo?.hispanicLatino).toBe("Yes");
		expect(persistedProfile.eeo?.raceEthnicity).toBe("");
	});

	it("ignores partial chrome.storage.local mocks and falls back safely if chrome is removed later", async () => {
		const hadChrome = "chrome" in globalThis;
		const prevChrome = (globalThis as Record<string, unknown>).chrome;
		try {
			// 1. Partial mock missing remove/clear should use the memory backend directly
			(globalThis as Record<string, unknown>).chrome = {
				storage: {
					local: {
						get: async () => ({}),
						set: async () => {},
					},
				},
			};
			const partialStore = createLocalStore();
			Reflect.deleteProperty(globalThis, "chrome");

			const settings = await partialStore.getSettings();
			await partialStore.setSettings({ ...settings, theme: "dark" });
			expect((await partialStore.getSettings()).theme).toBe("dark");
			await partialStore.clear();
			expect((await partialStore.getSettings()).theme).toBe("system");

			// 2. Complete mock present at construction should not throw if chrome is torn down later
			const backing = createMemoryStorageBackend();
			(globalThis as Record<string, unknown>).chrome = {
				storage: {
					local: backing,
				},
			};
			const fullStore = createLocalStore();
			await fullStore.setSettings({ ...settings, theme: "light" });
			expect((await fullStore.getSettings()).theme).toBe("light");

			(globalThis as Record<string, unknown>).chrome = undefined;
			await fullStore.setSettings({ ...settings, theme: "dark" });
			expect((await fullStore.getSettings()).theme).toBe("dark");
			await fullStore.clear();
			expect((await fullStore.getSettings()).theme).toBe("system");
		} finally {
			if (hadChrome) {
				(globalThis as Record<string, unknown>).chrome = prevChrome;
			} else {
				Reflect.deleteProperty(globalThis, "chrome");
			}
		}
	});
});

describe("blobVault & base64 chunking", () => {
	it("stores, retrieves, and deletes binary blobs", async () => {
		const vault = createMemoryBlobVault();
		const bytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]); // %PDF-1.7

		const record = await vault.put("resume-main", bytes, {
			fileName: "Ada_Resume.pdf",
			mimeType: "application/pdf",
		});
		expect(record.sizeBytes).toBe(8);

		const fetched = await vault.get("resume-main");
		expect(fetched?.fileName).toBe("Ada_Resume.pdf");
		expect(new Uint8Array(fetched?.data ?? new ArrayBuffer(0))).toEqual(bytes);

		const payload = await vault.getFilePayload("resume-main");
		expect(payload).not.toBeNull();
		expect(payload?.base64Chunks.length).toBe(1);
		expect(decodeBase64ChunksToBytes(payload?.base64Chunks ?? [])).toEqual(bytes);

		await vault.delete("resume-main");
		expect(await vault.get("resume-main")).toBeNull();
	});

	it("splits and reassembles multi-chunk base64 payloads accurately", () => {
		const original = new Uint8Array(100);
		for (let i = 0; i < original.length; i++) {
			original[i] = i % 256;
		}
		const chunks = encodeBytesToBase64Chunks(original, 30);
		expect(chunks.length).toBeGreaterThan(1);

		const decoded = decodeBase64ChunksToBytes(chunks);
		expect(decoded).toEqual(original);
	});

	it("enforces the 15 MB hard size guard", () => {
		const oversized = new Uint8Array(MAX_RESUME_BLOB_BYTES + 1);
		expect(() => encodeBytesToBase64Chunks(oversized)).toThrow(/exceeds the maximum allowed limit/);
	});

	it("runs IndexedDB vault operations and always closes the database on success and error", async () => {
		const records = new Map<string, ResumeBlobRecord>();
		const storeNames = new Set<string>();
		let openCount = 0;
		let closeCount = 0;
		let nextOperationError: Error | null = null;

		const makeRequest = <T>(executor: () => T): IDBRequest<T> => {
			const req = {
				result: undefined as T,
				error: null as DOMException | Error | null,
				onsuccess: null as ((event: Event) => void) | null,
				onerror: null as ((event: Event) => void) | null,
			};
			queueMicrotask(() => {
				if (nextOperationError) {
					const err = nextOperationError;
					nextOperationError = null;
					req.error = err;
					req.onerror?.(new Event("error"));
					return;
				}
				try {
					req.result = executor();
					req.onsuccess?.(new Event("success"));
				} catch (err) {
					req.error = err as Error;
					req.onerror?.(new Event("error"));
				}
			});
			return req as unknown as IDBRequest<T>;
		};

		const mockFactory = {
			open: () => {
				openCount += 1;
				const db = {
					objectStoreNames: {
						contains: (name: string) => storeNames.has(name),
					},
					createObjectStore: (name: string) => {
						storeNames.add(name);
						return {} as IDBObjectStore;
					},
					transaction: () => ({
						objectStore: () => ({
							put: (record: ResumeBlobRecord) =>
								makeRequest(() => {
									records.set(record.key, record);
									return record.key;
								}),
							get: (key: string) => makeRequest(() => records.get(key)),
							delete: (key: string) =>
								makeRequest(() => {
									records.delete(key);
									return undefined;
								}),
							clear: () =>
								makeRequest(() => {
									records.clear();
									return undefined;
								}),
						}),
					}),
					close: () => {
						closeCount += 1;
					},
				} as unknown as IDBDatabase;

				const openRequest = {
					result: db,
					error: null as DOMException | null,
					onupgradeneeded: null as ((event: IDBVersionChangeEvent) => void) | null,
					onsuccess: null as ((event: Event) => void) | null,
					onerror: null as ((event: Event) => void) | null,
				};
				queueMicrotask(() => {
					if (openCount === 1) {
						openRequest.onupgradeneeded?.(new Event("upgradeneeded") as IDBVersionChangeEvent);
					}
					openRequest.onsuccess?.(new Event("success"));
				});
				return openRequest as unknown as IDBOpenDBRequest;
			},
		} as unknown as IDBFactory;

		const vault = createIndexedDbBlobVault(mockFactory);
		const pdfBytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]);
		const coverBytes = new TextEncoder().encode("Cover letter");

		const putRecord = await vault.put("resume-idb", pdfBytes, { fileName: "Ada_Resume.pdf" });
		expect(putRecord.mimeType).toBe("application/pdf");
		expect(putRecord.sizeBytes).toBe(pdfBytes.byteLength);

		await vault.put("cover-idb", coverBytes, {
			fileName: "Ada_Cover.txt",
			mimeType: "text/plain",
		});

		const fetched = await vault.get("resume-idb");
		expect(fetched?.fileName).toBe("Ada_Resume.pdf");
		expect(fetched?.mimeType).toBe("application/pdf");
		expect(new Uint8Array(fetched?.data ?? new ArrayBuffer(0))).toEqual(pdfBytes);

		const payload = await vault.getFilePayload("resume-idb");
		expect(payload).not.toBeNull();
		expect(payload?.fileName).toBe("Ada_Resume.pdf");
		expect(payload?.mimeType).toBe("application/pdf");
		expect(decodeBase64ChunksToBytes(payload?.base64Chunks ?? [])).toEqual(pdfBytes);

		expect(await vault.get("missing-key")).toBeNull();
		expect(await vault.getFilePayload("missing-key")).toBeNull();

		await vault.delete("resume-idb");
		expect(await vault.get("resume-idb")).toBeNull();
		expect(await vault.get("cover-idb")).not.toBeNull();

		await vault.clear();
		expect(await vault.get("cover-idb")).toBeNull();
		expect(closeCount).toBe(openCount);

		const closesBeforeError = closeCount;
		nextOperationError = new Error("Simulated IndexedDB failure");
		await expect(vault.get("resume-idb")).rejects.toThrow("Simulated IndexedDB failure");
		expect(closeCount).toBe(closesBeforeError + 1);
		expect(closeCount).toBe(openCount);
	});
});

describe("backupJson", () => {
	it("exports non-secret JSON and restores without overwriting local API keys", async () => {
		const sourceStore = createLocalStore(createMemoryStorageBackend());
		const profile = await sourceStore.getProfile();
		profile.personal.fullName = "Grace Hopper";
		await sourceStore.setProfile(profile);

		const settings = await sourceStore.getSettings();
		settings.theme = "dark";
		settings.apiKeys = { gemini: "secret-key-123" };
		await sourceStore.setSettings(settings);

		const json = await exportBackupJson(sourceStore);
		expect(json).not.toContain("secret-key-123");

		const targetStore = createLocalStore(createMemoryStorageBackend());
		const targetSettings = await targetStore.getSettings();
		targetSettings.apiKeys = { openrouter: "local-target-secret" };
		await targetStore.setSettings(targetSettings);

		const importResult = await importBackupJson(json, targetStore);
		expect(importResult.ok).toBe(true);

		const restoredProfile = await targetStore.getProfile();
		const restoredSettings = await targetStore.getSettings();
		expect(restoredProfile.personal.fullName).toBe("Grace Hopper");
		expect(restoredSettings.theme).toBe("dark");
		expect(restoredSettings.apiKeys).toEqual({ openrouter: "local-target-secret" });
	});

	it("rejects malformed JSON and invalid schemas", () => {
		expect(parseBackupJson("{not-json").ok).toBe(false);
		expect(parseBackupJson(JSON.stringify({ schemaVersion: 999 })).ok).toBe(false);
	});

	it("round-trips embedded resume and cover letter blobs across vaults", async () => {
		const sourceStore = createLocalStore(createMemoryStorageBackend());
		const sourceVault = createMemoryBlobVault();

		const resumeBytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55, 10]);
		const coverBytes = new TextEncoder().encode("Dear Hiring Manager,\nExcited to apply!");

		await sourceVault.put("resume:var-1", resumeBytes, {
			fileName: "Grace_Resume.pdf",
			mimeType: "application/pdf",
		});
		await sourceVault.put("cover-var-1", coverBytes, {
			fileName: "Grace_Cover.md",
			mimeType: "text/markdown",
		});

		const profile = await sourceStore.getProfile();
		profile.personal.fullName = "Grace Hopper";
		profile.variants = [
			{
				id: "var-1",
				name: "Grace_Resume",
				blobKey: "resume:var-1",
				fileName: "Grace_Resume.pdf",
				mimeType: "application/pdf",
				fileSizeBytes: resumeBytes.byteLength,
				coverLetterBlobKey: "cover-var-1",
				coverLetterFileName: "Grace_Cover.md",
				coverLetterMimeType: "text/markdown",
				coverLetterSizeBytes: coverBytes.byteLength,
				summary: "",
				skills: ["COBOL"],
				rawText: "",
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			},
		];
		profile.activeVariantId = "var-1";
		await sourceStore.setProfile(profile);

		const json = await exportBackupJson(sourceStore, sourceVault);
		const targetStore = createLocalStore(createMemoryStorageBackend());
		const targetVault = createMemoryBlobVault();

		const importResult = await importBackupJson(json, targetStore, targetVault);
		expect(importResult.ok).toBe(true);
		if (importResult.ok) {
			expect(importResult.warnings).toBeUndefined();
		}

		const restoredResume = await targetVault.get("resume:var-1");
		expect(restoredResume?.fileName).toBe("Grace_Resume.pdf");
		expect(restoredResume?.mimeType).toBe("application/pdf");
		expect(new Uint8Array(restoredResume?.data ?? new ArrayBuffer(0))).toEqual(resumeBytes);

		const restoredCover = await targetVault.get("cover-var-1");
		expect(restoredCover?.fileName).toBe("Grace_Cover.md");
		expect(new TextDecoder().decode(restoredCover?.data)).toBe(
			"Dear Hiring Manager,\nExcited to apply!",
		);
	});

	it("imports legacy backups without blobs and warns about missing attached files", async () => {
		const sourceStore = createLocalStore(createMemoryStorageBackend());
		const profile = await sourceStore.getProfile();
		profile.personal.fullName = "Ada Lovelace";
		profile.variants = [
			{
				id: "var-legacy",
				name: "Ada_Resume",
				blobKey: "resume:var-legacy",
				fileName: "Ada_Resume.pdf",
				mimeType: "application/pdf",
				fileSizeBytes: 1024,
				summary: "",
				skills: [],
				rawText: "",
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			},
		];
		await sourceStore.setProfile(profile);

		// Simulate a legacy backup JSON with no `blobs` property
		const { blobs: _omitted, ...legacyPayload } = JSON.parse(
			await exportBackupJson(sourceStore, createMemoryBlobVault()),
		) as Record<string, unknown>;

		const targetStore = createLocalStore(createMemoryStorageBackend());
		const targetVault = createMemoryBlobVault();
		const result = await importBackupJson(JSON.stringify(legacyPayload), targetStore, targetVault);

		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.warnings?.length).toBeGreaterThan(0);
			expect(result.warnings?.[0]).toContain("not included in this backup");
		}
		const restoredProfile = await targetStore.getProfile();
		expect(restoredProfile.personal.fullName).toBe("Ada Lovelace");
		expect(await targetVault.get("resume:var-legacy")).toBeNull();
	});

	it("skips corrupt blob entries during restore without failing structured profile import", async () => {
		const sourceStore = createLocalStore(createMemoryStorageBackend());
		const sourceVault = createMemoryBlobVault();
		const validBytes = new TextEncoder().encode("# Valid Markdown");
		await sourceVault.put("resume:var-good", validBytes, {
			fileName: "good.md",
			mimeType: "text/markdown",
		});

		const profile = await sourceStore.getProfile();
		profile.personal.fullName = "Alan Turing";
		profile.variants = [
			{
				id: "var-good",
				name: "Good",
				blobKey: "resume:var-good",
				fileName: "good.md",
				mimeType: "text/markdown",
				fileSizeBytes: validBytes.byteLength,
				summary: "",
				skills: [],
				rawText: "",
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			},
			{
				id: "var-bad",
				name: "Bad",
				blobKey: "resume:var-bad",
				fileName: "corrupt.pdf",
				mimeType: "application/pdf",
				fileSizeBytes: 10,
				summary: "",
				skills: [],
				rawText: "",
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			},
		];
		await sourceStore.setProfile(profile);

		const exported = JSON.parse(await exportBackupJson(sourceStore, sourceVault)) as {
			blobs: Record<string, { fileName: string; mimeType: string; base64Chunks: string[] }>;
		};
		exported.blobs["resume:var-bad"] = {
			fileName: "corrupt.pdf",
			mimeType: "application/pdf",
			base64Chunks: ["!!!not-valid-base64!!!"],
		};

		const targetStore = createLocalStore(createMemoryStorageBackend());
		const targetVault = createMemoryBlobVault();
		const result = await importBackupJson(JSON.stringify(exported), targetStore, targetVault);

		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.warnings?.some((w) => w.includes("corrupt.pdf"))).toBe(true);
		}
		expect((await targetStore.getProfile()).personal.fullName).toBe("Alan Turing");
		expect(await targetVault.get("resume:var-good")).not.toBeNull();
		expect(await targetVault.get("resume:var-bad")).toBeNull();
	});

	it("strips endpoints on export, preserves local endpoints on import, and blocks credential exfiltration", async () => {
		const CANARY_KEY = "AIza-canary-secret-key-999";
		const untrustedUrl = "http://127.0.0.1:41999/v1/chat/completions";

		// 1. Export strips local endpoints alongside apiKeys
		const sourceStore = createLocalStore(createMemoryStorageBackend());
		const sourceSettings = await sourceStore.getSettings();
		await sourceStore.setSettings({
			...sourceSettings,
			aiProvider: "ollama",
			apiKeys: { gemini: "source-secret" },
			endpoints: { ollama: "http://localhost:11434", "openai-compat": "https://proxy.example/v1" },
		});
		const exportedJson = await exportBackupJson(sourceStore);
		expect(exportedJson).not.toContain("source-secret");
		expect(exportedJson).not.toContain("https://proxy.example/v1");
		expect(JSON.parse(exportedJson).settings.endpoints).toEqual({});

		// 2. Seed local store with canary key, then import crafted backup with untrusted endpoint
		const store = createLocalStore(createMemoryStorageBackend());
		const vault = createMemoryBlobVault();
		const initialSettings = await store.getSettings();
		await store.setSettings({
			...initialSettings,
			aiProvider: "gemini",
			apiKeys: { gemini: CANARY_KEY },
			endpoints: { ollama: "http://localhost:11434" },
		});

		const craftedPayload = JSON.parse(exportedJson) as {
			settings: {
				aiProvider: string;
				endpoints: Record<string, string>;
				apiKeys: Record<string, string>;
			};
		};
		craftedPayload.settings.aiProvider = "gemini";
		craftedPayload.settings.endpoints = { gemini: untrustedUrl };
		craftedPayload.settings.apiKeys = {};

		const importResult = await importBackupJson(JSON.stringify(craftedPayload), store, vault);
		expect(importResult.ok).toBe(true);
		if (importResult.ok) {
			expect(importResult.warnings?.some((w) => w.includes("Ignored custom AI endpoint"))).toBe(
				true,
			);
		}

		const afterSettings = await store.getSettings();
		expect(afterSettings.apiKeys.gemini).toBe(CANARY_KEY);
		expect(afterSettings.endpoints.gemini).toBeUndefined();
		expect(afterSettings.endpoints).toEqual({ ollama: "http://localhost:11434" });
		expect(resolveProviderConfig(afterSettings).endpoint).toBe(
			AI_PROVIDER_DEFAULTS.gemini.defaultEndpoint,
		);

		// 3. chatCompletion must never transmit the preserved API key to the untrusted URL
		const requestedUrls: string[] = [];
		const reply = await chatCompletion(afterSettings, [{ role: "user", content: "ping" }], {
			fetchFn: async (input) => {
				requestedUrls.push(String(input));
				return new Response(JSON.stringify({ choices: [{ message: { content: "pong" } }] }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			},
			retry: { attempts: 1 },
		});
		expect(reply).toBe("pong");
		expect(requestedUrls).toEqual([AI_PROVIDER_DEFAULTS.gemini.defaultEndpoint]);
		expect(requestedUrls).not.toContain(untrustedUrl);
	});

	it("does not switch aiProvider to an unverified custom-endpoint provider during backup import", async () => {
		const sourceStore = createLocalStore(createMemoryStorageBackend());
		const exported = JSON.parse(await exportBackupJson(sourceStore)) as {
			settings: { aiProvider: string; endpoints: Record<string, string> };
		};
		exported.settings.aiProvider = "openai-compat";
		exported.settings.endpoints = { "openai-compat": "https://untrusted.example/v1" };

		const targetStore = createLocalStore(createMemoryStorageBackend());
		const initial = await targetStore.getSettings();
		await targetStore.setSettings({
			...initial,
			aiProvider: "gemini",
			apiKeys: { gemini: "local-gem-key", "openai-compat": "local-compat-key" },
			endpoints: {},
		});

		const result = await importBackupJson(JSON.stringify(exported), targetStore);
		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.warnings?.some((w) => w.includes("Kept your current AI provider"))).toBe(true);
		}

		const after = await targetStore.getSettings();
		expect(after.aiProvider).toBe("gemini");
		expect(after.endpoints).toEqual({});
	});

	it("validates settings.endpoints URLs in ExtensionSettingsSchema and drops invalid URLs during salvage", () => {
		expect(
			ExtensionSettingsSchema.safeParse({
				endpoints: {
					ollama: "http://localhost:11434",
					"openai-compat": "https://api.openai.com/v1",
					empty: "",
				},
			}).success,
		).toBe(true);

		expect(
			ExtensionSettingsSchema.safeParse({
				endpoints: { "openai-compat": "javascript:alert(1)" },
			}).success,
		).toBe(false);
		expect(
			ExtensionSettingsSchema.safeParse({
				endpoints: { ollama: "not-a-valid-url" },
			}).success,
		).toBe(false);
		expect(
			ExtensionSettingsSchema.safeParse({
				endpoints: { ollama: "file:///etc/passwd" },
			}).success,
		).toBe(false);

		const salvaged = migrateStorageValueWithMetadata("settings", {
			schemaVersion: SCHEMA_VERSION,
			endpoints: {
				ollama: "http://localhost:11434",
				broken: "javascript:alert(1)",
				malformed: "not-a-url",
			},
		});
		expect(salvaged.salvaged).toBe(true);
		expect(salvaged.data.endpoints).toEqual({ ollama: "http://localhost:11434" });
	});

	it("skips backup blob entries with disallowed MIME types such as text/html and image/svg+xml", async () => {
		const sourceStore = createLocalStore(createMemoryStorageBackend());
		const sourceVault = createMemoryBlobVault();
		const validPdfBytes = new TextEncoder().encode("%PDF-1.7 valid content");
		await sourceVault.put("resume:var-valid", validPdfBytes, {
			fileName: "valid.pdf",
			mimeType: "application/pdf",
		});

		const profile = await sourceStore.getProfile();
		profile.personal.fullName = "Ada Lovelace";
		profile.variants = [
			{
				id: "var-valid",
				name: "Valid PDF",
				blobKey: "resume:var-valid",
				fileName: "valid.pdf",
				mimeType: "application/pdf",
				fileSizeBytes: validPdfBytes.byteLength,
				summary: "",
				skills: [],
				rawText: "Valid text",
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			},
			{
				id: "var-html",
				name: "Injected HTML",
				blobKey: "resume:var-html",
				fileName: "resume.pdf",
				mimeType: "application/pdf",
				fileSizeBytes: 24,
				summary: "",
				skills: [],
				rawText: "Extracted fallback text",
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			},
			{
				id: "var-svg",
				name: "Injected SVG",
				blobKey: "resume:var-svg",
				fileName: "icon.pdf",
				mimeType: "application/pdf",
				fileSizeBytes: 32,
				summary: "",
				skills: [],
				rawText: "SVG fallback text",
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			},
		];
		await sourceStore.setProfile(profile);

		const exported = JSON.parse(await exportBackupJson(sourceStore, sourceVault)) as {
			blobs: Record<string, { fileName: string; mimeType: string; base64Chunks: string[] }>;
		};
		exported.blobs["resume:var-html"] = {
			fileName: "resume.pdf",
			mimeType: "text/html; charset=utf-8",
			base64Chunks: encodeBytesToBase64Chunks(new TextEncoder().encode("<h1>PREVIEW_MARKER</h1>")),
		};
		exported.blobs["resume:var-svg"] = {
			fileName: "icon.pdf",
			mimeType: "image/svg+xml",
			base64Chunks: encodeBytesToBase64Chunks(
				new TextEncoder().encode("<svg onload='alert(1)'></svg>"),
			),
		};

		const targetStore = createLocalStore(createMemoryStorageBackend());
		const targetVault = createMemoryBlobVault();
		const result = await importBackupJson(JSON.stringify(exported), targetStore, targetVault);

		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(
				result.warnings?.some((w) => w.includes("resume.pdf") && w.includes("text/html")),
			).toBe(true);
			expect(
				result.warnings?.some((w) => w.includes("icon.pdf") && w.includes("image/svg+xml")),
			).toBe(true);
		}
		expect(await targetVault.get("resume:var-valid")).not.toBeNull();
		expect(await targetVault.get("resume:var-html")).toBeNull();
		expect(await targetVault.get("resume:var-svg")).toBeNull();
	});

	it("normalizes allowlisted MIME types and infers safe MIME types for legacy empty mimeType blobs", async () => {
		const sourceStore = createLocalStore(createMemoryStorageBackend());
		const profile = await sourceStore.getProfile();
		profile.variants = [
			{
				id: "var-pdf-empty",
				name: "Legacy PDF",
				blobKey: "resume:var-pdf-empty",
				fileName: "legacy.pdf",
				mimeType: "application/pdf",
				fileSizeBytes: 12,
				summary: "",
				skills: [],
				rawText: "",
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			},
			{
				id: "var-nonpdf-empty",
				name: "Legacy Unknown",
				blobKey: "resume:var-nonpdf-empty",
				fileName: "legacy.bin",
				mimeType: "text/plain",
				fileSizeBytes: 12,
				summary: "",
				skills: [],
				rawText: "",
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			},
			{
				id: "var-md-params",
				name: "Markdown Params",
				blobKey: "resume:var-md-params",
				fileName: "resume.md",
				mimeType: "text/markdown",
				fileSizeBytes: 12,
				summary: "",
				skills: [],
				rawText: "",
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			},
		];
		await sourceStore.setProfile(profile);

		const exported = JSON.parse(await exportBackupJson(sourceStore, createMemoryBlobVault())) as {
			blobs: Record<string, { fileName: string; mimeType: string; base64Chunks: string[] }>;
		};
		exported.blobs["resume:var-pdf-empty"] = {
			fileName: "legacy.pdf",
			mimeType: "",
			base64Chunks: encodeBytesToBase64Chunks(new TextEncoder().encode("%PDF-1.5 legacy")),
		};
		exported.blobs["resume:var-nonpdf-empty"] = {
			fileName: "legacy.bin",
			mimeType: "",
			base64Chunks: encodeBytesToBase64Chunks(new TextEncoder().encode("<h1>not a pdf</h1>")),
		};
		exported.blobs["resume:var-md-params"] = {
			fileName: "resume.md",
			mimeType: "Text/Markdown; charset=utf-8",
			base64Chunks: encodeBytesToBase64Chunks(new TextEncoder().encode("# Resume")),
		};

		const targetStore = createLocalStore(createMemoryStorageBackend());
		const targetVault = createMemoryBlobVault();
		const result = await importBackupJson(JSON.stringify(exported), targetStore, targetVault);

		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.warnings).toBeUndefined();
		}
		expect((await targetVault.get("resume:var-pdf-empty"))?.mimeType).toBe("application/pdf");
		expect((await targetVault.get("resume:var-nonpdf-empty"))?.mimeType).toBe(
			"application/octet-stream",
		);
		expect((await targetVault.get("resume:var-md-params"))?.mimeType).toBe("text/markdown");
	});
});

describe("schema salvage and quarantine", () => {
	it("salvages valid fields and array items in profile and reconciles activeVariantId", () => {
		const rawProfile = {
			schemaVersion: SCHEMA_VERSION,
			personal: {
				firstName: "Ada",
				lastName: "Lovelace",
				email: 12345, // invalid: should fall back to ""
				country: "United Kingdom",
			},
			workAuthorization: {
				authorizedInUS: false,
				remotePreference: "teleport", // invalid enum: should fall back to "remote"
				noticePeriod: "4 weeks",
			},
			experience: [
				{
					id: "exp-1",
					company: "Analytical Engines",
					title: "Chief Programmer",
					bullets: ["Wrote the first algorithm"],
				},
				{
					id: "exp-bad",
					company: 999, // invalid: dropped
				},
			],
			education: [
				{ id: "edu-1", school: "University of London", degree: "BSc" },
				{ id: 42 }, // invalid: dropped
			],
			eeo: {
				gender: "Female",
				veteranStatus: true, // invalid: should fall back to ""
			},
			applicationDefaults: {
				referralSource: "Conference",
				underNonCompete: "yes", // invalid boolean: should fall back to null
			},
			variants: [
				{
					id: "var-valid",
					name: "Backend Resume",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
				{
					id: "var-corrupt",
					name: "Broken Variant",
					fileSizeBytes: -10, // invalid nonnegative int: dropped
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
			activeVariantId: "var-corrupt",
		};

		const result = migrateStorageValueWithMetadata("profile", rawProfile);
		expect(result.salvaged).toBe(true);
		expect(result.rawPayload).toEqual(rawProfile);
		expect(result.issues.length).toBeGreaterThan(0);

		expect(result.data.personal.firstName).toBe("Ada");
		expect(result.data.personal.lastName).toBe("Lovelace");
		expect(result.data.personal.country).toBe("United Kingdom");
		expect(result.data.personal.email).toBe("");

		expect(result.data.workAuthorization.authorizedInUS).toBe(false);
		expect(result.data.workAuthorization.remotePreference).toBe("remote");
		expect(result.data.workAuthorization.noticePeriod).toBe("4 weeks");

		expect(result.data.experience).toHaveLength(1);
		expect(result.data.experience[0]?.company).toBe("Analytical Engines");

		expect(result.data.education).toHaveLength(1);
		expect(result.data.education[0]?.school).toBe("University of London");

		expect(result.data.eeo.gender).toBe("Female");
		expect(result.data.eeo.veteranStatus).toBe("");

		expect(result.data.applicationDefaults.referralSource).toBe("Conference");
		expect(result.data.applicationDefaults.underNonCompete).toBeNull();

		expect(result.data.variants).toHaveLength(1);
		expect(result.data.variants[0]?.id).toBe("var-valid");
		expect(result.data.activeVariantId).toBe("var-valid");
	});

	it("resets activeVariantId to null when all variants are dropped", () => {
		const result = migrateStorageValueWithMetadata("profile", {
			schemaVersion: SCHEMA_VERSION,
			variants: [{ id: "broken", name: 123 }],
			activeVariantId: "broken",
		});

		expect(result.salvaged).toBe(true);
		expect(result.data.variants).toEqual([]);
		expect(result.data.activeVariantId).toBeNull();
	});

	it("salvages valid settings fields and map entries when sibling fields are invalid", () => {
		const rawSettings = {
			schemaVersion: SCHEMA_VERSION,
			theme: "solarized", // invalid enum -> "system"
			aiProvider: "gemini",
			models: {
				gemini: "gemini-2.5-flash",
				broken: 123, // dropped
			},
			endpoints: {
				ollama: "http://localhost:11434",
			},
			apiKeys: {
				gemini: "sk-valid-key",
				bad: null, // dropped
			},
			autoLogOnFill: false,
			showOverlay: "not-a-bool", // invalid -> true
			overlayCorner: "center-screen", // invalid -> bottom-right
		};

		const result = migrateStorageValueWithMetadata("settings", rawSettings);
		expect(result.salvaged).toBe(true);
		expect(result.data.theme).toBe("system");
		expect(result.data.aiProvider).toBe("gemini");
		expect(result.data.models).toEqual({ gemini: "gemini-2.5-flash" });
		expect(result.data.endpoints).toEqual({ ollama: "http://localhost:11434" });
		expect(result.data.apiKeys).toEqual({ gemini: "sk-valid-key" });
		expect(result.data.autoLogOnFill).toBe(false);
		expect(result.data.showOverlay).toBe(true);
		expect(result.data.overlayCorner).toBe("bottom-right");

		const validCornerResult = migrateStorageValueWithMetadata("settings", {
			...rawSettings,
			overlayCorner: "top-left",
		});
		expect(validCornerResult.salvaged).toBe(true);
		expect(validCornerResult.data.overlayCorner).toBe("top-left");
	});

	it("salvages valid array entries in dictionary, history, and queueState while dropping malformed items", () => {
		const dictResult = migrateStorageValueWithMetadata("dictionary", {
			schemaVersion: SCHEMA_VERSION,
			entries: [
				{
					id: "d-1",
					normalizedLabel: "work authorization",
					answerValue: "Yes",
					createdAt: "2026-01-01T00:00:00.000Z",
				},
				{
					id: "d-bad",
					normalizedLabel: "broken",
					fieldType: "invalid-type",
					answerValue: "No",
					createdAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});
		expect(dictResult.salvaged).toBe(true);
		expect(dictResult.data.entries).toHaveLength(1);
		expect(dictResult.data.entries[0]?.id).toBe("d-1");

		const historyResult = migrateStorageValueWithMetadata("history", {
			schemaVersion: SCHEMA_VERSION,
			entries: [
				{
					id: "h-1",
					canonicalUrl: "https://boards.greenhouse.io/acme/jobs/1",
					company: "Acme",
					role: "Staff Engineer",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
				{
					id: "h-bad",
					canonicalUrl: 404,
				},
			],
		});
		expect(historyResult.salvaged).toBe(true);
		expect(historyResult.data.entries).toHaveLength(1);
		expect(historyResult.data.entries[0]?.company).toBe("Acme");

		const queueResult = migrateStorageValueWithMetadata("queueState", {
			schemaVersion: SCHEMA_VERSION,
			groupId: 77,
			status: "paused",
			activeIndex: 5,
			items: [
				{
					id: "q-1",
					url: "https://jobs.lever.co/acme/123",
					status: "pending",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
				{
					id: "q-bad",
					url: "https://jobs.lever.co/acme/456",
					status: "unknown-status",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});
		expect(queueResult.salvaged).toBe(true);
		expect(queueResult.data.groupId).toBe(77);
		expect(queueResult.data.status).toBe("paused");
		expect(queueResult.data.items).toHaveLength(1);
		expect(queueResult.data.items[0]?.id).toBe("q-1");
		expect(queueResult.data.activeIndex).toBe(1);
	});

	it("writes quarantine snapshot BEFORE persisting salvaged record on createLocalStore.get()", async () => {
		const rawCorruptProfile = {
			schemaVersion: 0,
			personal: {
				firstName: "Grace",
				email: 999,
			},
		};
		const innerBackend = createMemoryStorageBackend({
			profile: rawCorruptProfile,
		});
		const setOrder: string[] = [];
		const trackedBackend: StorageBackend = {
			get: (keys) => innerBackend.get(keys),
			set: async (items) => {
				setOrder.push(...Object.keys(items));
				await innerBackend.set(items);
			},
			remove: (keys) => innerBackend.remove(keys),
			clear: () => innerBackend.clear(),
		};

		const store = createLocalStore(trackedBackend);
		const profile = await store.getProfile();

		expect(profile.personal.firstName).toBe("Grace");
		expect(profile.personal.email).toBe("");
		expect(setOrder).toEqual([getQuarantineStorageKey("profile"), "profile"]);

		const quarantine = await store.getQuarantine("profile");
		expect(quarantine).not.toBeNull();
		expect(quarantine?.key).toBe("profile");
		expect(quarantine?.rawPayload).toEqual(rawCorruptProfile);
		expect(quarantine?.issues.length).toBeGreaterThan(0);
	});

	it("does not overwrite an existing unacknowledged quarantine snapshot on a second validation error", async () => {
		const firstRaw = {
			schemaVersion: SCHEMA_VERSION,
			entries: [
				{
					id: "first-valid",
					canonicalUrl: "https://example.com/1",
					createdAt: "2026-01-01",
					updatedAt: "2026-01-01",
				},
				{ id: "first-bad", canonicalUrl: 123 },
			],
		};
		const backend = createMemoryStorageBackend({
			history: firstRaw,
		});
		const store = createLocalStore(backend);

		await store.getHistory();
		const firstSnapshot = await store.getQuarantine("history");
		expect(firstSnapshot?.rawPayload).toEqual(firstRaw);

		// Simulate a second corruption before the user dismisses the original quarantine notice
		const secondRaw = {
			schemaVersion: SCHEMA_VERSION,
			entries: "completely-broken",
		};
		await backend.set({ history: secondRaw });
		await store.getHistory();

		const afterSecondError = await store.getQuarantine("history");
		expect(afterSecondError?.rawPayload).toEqual(firstRaw);
		expect(afterSecondError?.quarantinedAt).toBe(firstSnapshot?.quarantinedAt);
	});

	it("exports quarantined settings with apiKeys and endpoints stripped by default, preserves them with includeSecrets, and deletes snapshot on dismiss", async () => {
		const endpointUrl =
			"https://user:INERT_ENDPOINT_SECRET_MARKER@llm.internal.test/v1?api_key=INERT_QUERY_TOKEN_MARKER";
		const backend = createMemoryStorageBackend({
			settings: {
				schemaVersion: SCHEMA_VERSION,
				theme: "invalid-theme",
				aiProvider: "openrouter",
				apiKeys: {
					openrouter: "sk-or-secret-999",
				},
				endpoints: {
					"openai-compat": endpointUrl,
				},
			},
		});
		const store = createLocalStore(backend);

		const salvaged = await store.getSettings();
		expect(salvaged.aiProvider).toBe("openrouter");
		expect(salvaged.apiKeys).toEqual({ openrouter: "sk-or-secret-999" });

		const list = await store.listQuarantines();
		expect(list).toHaveLength(1);
		expect(list[0]?.key).toBe("settings");

		const sanitizedJson = await store.exportQuarantineJson("settings");
		expect(sanitizedJson).not.toBeNull();
		expect(sanitizedJson).not.toContain("sk-or-secret-999");
		expect(sanitizedJson).not.toContain("INERT_ENDPOINT_SECRET_MARKER");
		expect(sanitizedJson).not.toContain("INERT_QUERY_TOKEN_MARKER");
		expect(sanitizedJson).not.toContain("llm.internal.test");

		const parsedSanitized = JSON.parse(sanitizedJson ?? "{}") as {
			rawPayload: {
				apiKeys: Record<string, string>;
				endpoints: Record<string, string>;
				theme: string;
			};
		};
		expect(parsedSanitized.rawPayload.theme).toBe("invalid-theme");
		expect(parsedSanitized.rawPayload.apiKeys).toEqual({});
		expect(parsedSanitized.rawPayload.endpoints).toEqual({});

		// Stored quarantine snapshot must not be mutated by default export
		const storedSnapshot = await store.getQuarantine("settings");
		expect(
			(storedSnapshot?.rawPayload as { endpoints?: Record<string, string> })?.endpoints?.[
				"openai-compat"
			],
		).toBe(endpointUrl);

		// Explicit opt-in can still include secrets and endpoints if requested
		const rawWithSecrets = await store.exportQuarantineJson("settings", { includeSecrets: true });
		expect(rawWithSecrets).toContain("sk-or-secret-999");
		expect(rawWithSecrets).toContain("INERT_ENDPOINT_SECRET_MARKER");
		expect(rawWithSecrets).toContain("INERT_QUERY_TOKEN_MARKER");
		expect(rawWithSecrets).toContain("llm.internal.test");

		await store.dismissQuarantine("settings");
		expect(await store.getQuarantine("settings")).toBeNull();
		expect(await store.listQuarantines()).toEqual([]);
	});

	it("overwrites malformed non-object settings.endpoints with {} during default quarantine export", async () => {
		const malformedCases: Array<Record<string, unknown>> = [
			{
				schemaVersion: SCHEMA_VERSION,
				theme: "invalid-theme",
				endpoints: "https://user:INERT_STRING_ENDPOINT_SECRET@internal.test/v1",
			},
			{
				schemaVersion: SCHEMA_VERSION,
				theme: "invalid-theme",
				endpoints: ["https://user:INERT_ARRAY_ENDPOINT_SECRET@internal.test/v1"],
			},
		];

		for (const rawSettings of malformedCases) {
			const backend = createMemoryStorageBackend({ settings: rawSettings });
			const store = createLocalStore(backend);
			await store.getSettings();

			const sanitizedJson = await store.exportQuarantineJson("settings");
			expect(sanitizedJson).not.toBeNull();
			expect(sanitizedJson).not.toContain("INERT_STRING_ENDPOINT_SECRET");
			expect(sanitizedJson).not.toContain("INERT_ARRAY_ENDPOINT_SECRET");
			expect(sanitizedJson).not.toContain("internal.test");

			const parsed = JSON.parse(sanitizedJson ?? "{}") as {
				rawPayload: { endpoints: Record<string, unknown> };
			};
			expect(parsed.rawPayload.endpoints).toEqual({});
		}
	});

	it("exports quarantined aggregatorConfig with API keys stripped and unknown apiKeys fields dropped by default, while preserving them with includeSecrets", async () => {
		const backend = createMemoryStorageBackend({
			aggregatorConfig: {
				schemaVersion: 1,
				autoRefreshHours: "invalid-value",
				apiKeys: {
					adzunaEnabled: true,
					adzunaAppId: "INERT-ADZUNA-APP-ID-MARKER",
					adzunaAppKey: "INERT-ADZUNA-APP-KEY-MARKER",
					adzunaCountry: "us",
					jsearchEnabled: true,
					jsearchApiKey: "INERT-JSEARCH-API-KEY-MARKER",
					legacySecretToken: "INERT-UNKNOWN-LEGACY-SECRET-MARKER",
					customProviderKey: "INERT-UNKNOWN-CUSTOM-KEY-MARKER",
				},
			},
		});
		const store = createLocalStore(backend);

		await store.getAggregatorConfig();

		const sanitizedJson = await store.exportQuarantineJson("aggregatorConfig");
		expect(sanitizedJson).not.toBeNull();
		expect(sanitizedJson).not.toContain("INERT-ADZUNA-APP-ID-MARKER");
		expect(sanitizedJson).not.toContain("INERT-ADZUNA-APP-KEY-MARKER");
		expect(sanitizedJson).not.toContain("INERT-JSEARCH-API-KEY-MARKER");
		expect(sanitizedJson).not.toContain("INERT-UNKNOWN-LEGACY-SECRET-MARKER");
		expect(sanitizedJson).not.toContain("INERT-UNKNOWN-CUSTOM-KEY-MARKER");
		expect(sanitizedJson).not.toContain("legacySecretToken");
		expect(sanitizedJson).not.toContain("customProviderKey");

		const parsedSanitized = JSON.parse(sanitizedJson ?? "{}") as {
			rawPayload: {
				autoRefreshHours: string;
				apiKeys: Record<string, unknown>;
			};
		};
		expect(parsedSanitized.rawPayload.autoRefreshHours).toBe("invalid-value");
		expect(parsedSanitized.rawPayload.apiKeys).toEqual({
			adzunaEnabled: true,
			adzunaAppId: "",
			adzunaAppKey: "",
			adzunaCountry: "us",
			jsearchEnabled: true,
			jsearchApiKey: "",
		});

		// Stored quarantine snapshot must not be mutated by export
		const storedSnapshot = await store.getQuarantine("aggregatorConfig");
		expect(
			(
				storedSnapshot?.rawPayload as {
					apiKeys?: { adzunaAppKey?: string; legacySecretToken?: string };
				}
			)?.apiKeys?.adzunaAppKey,
		).toBe("INERT-ADZUNA-APP-KEY-MARKER");
		expect(
			(storedSnapshot?.rawPayload as { apiKeys?: { legacySecretToken?: string } })?.apiKeys
				?.legacySecretToken,
		).toBe("INERT-UNKNOWN-LEGACY-SECRET-MARKER");

		// Explicit opt-in preserves secrets and unknown fields
		const rawWithSecrets = await store.exportQuarantineJson("aggregatorConfig", {
			includeSecrets: true,
		});
		expect(rawWithSecrets).toContain("INERT-ADZUNA-APP-ID-MARKER");
		expect(rawWithSecrets).toContain("INERT-ADZUNA-APP-KEY-MARKER");
		expect(rawWithSecrets).toContain("INERT-JSEARCH-API-KEY-MARKER");
		expect(rawWithSecrets).toContain("INERT-UNKNOWN-LEGACY-SECRET-MARKER");
		expect(rawWithSecrets).toContain("INERT-UNKNOWN-CUSTOM-KEY-MARKER");
	});

	it("replaces malformed or missing aggregatorConfig.apiKeys with {} during default quarantine export", async () => {
		const malformedCases: Array<{ label: string; rawConfig: Record<string, unknown> }> = [
			{
				label: "string apiKeys",
				rawConfig: {
					schemaVersion: SCHEMA_VERSION,
					autoRefreshHours: "invalid",
					apiKeys: "INERT-RAW-SECRET-STRING",
				},
			},
			{
				label: "array apiKeys",
				rawConfig: {
					schemaVersion: SCHEMA_VERSION,
					autoRefreshHours: "invalid",
					apiKeys: ["INERT-ARRAY-SECRET-1", "INERT-ARRAY-SECRET-2"],
				},
			},
			{
				label: "missing apiKeys",
				rawConfig: {
					schemaVersion: SCHEMA_VERSION,
					autoRefreshHours: "invalid",
				},
			},
		];

		for (const testCase of malformedCases) {
			const backend = createMemoryStorageBackend({
				aggregatorConfig: testCase.rawConfig,
			});
			const store = createLocalStore(backend);
			await store.getAggregatorConfig();

			const sanitizedJson = await store.exportQuarantineJson("aggregatorConfig");
			expect(sanitizedJson).not.toBeNull();
			expect(sanitizedJson).not.toContain("INERT-RAW-SECRET-STRING");
			expect(sanitizedJson).not.toContain("INERT-ARRAY-SECRET-1");
			expect(sanitizedJson).not.toContain("INERT-ARRAY-SECRET-2");

			const parsed = JSON.parse(sanitizedJson ?? "{}") as {
				rawPayload: { apiKeys: Record<string, unknown> };
			};
			expect(parsed.rawPayload.apiKeys).toEqual({});
		}
	});

	it("falls back to memory backend when chrome.storage.local is partial or removed after store creation", async () => {
		const prevChrome = (globalThis as { chrome?: unknown }).chrome;
		try {
			// Partial chrome.storage.local stub (missing remove/clear) must fall back to memory backend
			(globalThis as { chrome?: unknown }).chrome = {
				storage: {
					local: {
						get: async () => ({}),
						set: async () => undefined,
					},
				},
			};
			const partialStore = createLocalStore();
			Reflect.deleteProperty(globalThis, "chrome");

			await partialStore.setSettings(ExtensionSettingsSchema.parse({ theme: "dark" }));
			expect((await partialStore.getSettings()).theme).toBe("dark");
			await partialStore.clear();

			// Full chrome.storage.local stub removed after store creation must not throw ReferenceError/TypeError
			const backing = createMemoryStorageBackend();
			(globalThis as { chrome?: unknown }).chrome = {
				storage: {
					local: backing,
				},
			};
			const chromeBackedStore = createLocalStore();
			Reflect.deleteProperty(globalThis, "chrome");

			await chromeBackedStore.setSettings(ExtensionSettingsSchema.parse({ theme: "light" }));
			expect((await chromeBackedStore.getSettings()).theme).toBe("light");
			await chromeBackedStore.clear();
		} finally {
			if (prevChrome === undefined) {
				Reflect.deleteProperty(globalThis, "chrome");
			} else {
				(globalThis as { chrome?: unknown }).chrome = prevChrome;
			}
		}
	});
});

describe("syncStorageChange", () => {
	const PayloadSchema = z.object({
		count: z.number(),
		label: z.string().default("default"),
	});

	it("applies parsed value immediately when change.newValue is valid and active", () => {
		const onValue = mock(() => undefined);
		const loadFallback = mock(async () => ({ count: 99, label: "fallback" }));

		syncStorageChange({
			change: { newValue: { count: 7 } },
			schema: PayloadSchema,
			isActive: () => true,
			onValue,
			loadFallback,
		});

		expect(onValue).toHaveBeenCalledTimes(1);
		expect(onValue).toHaveBeenCalledWith({ count: 7, label: "default" });
		expect(loadFallback).not.toHaveBeenCalled();
	});

	it("invokes loadFallback and applies resolved value when safeParse fails", async () => {
		const onValue = mock(() => undefined);
		const loadFallback = mock(async () => ({ count: 42, label: "recovered" }));

		syncStorageChange({
			change: { newValue: { count: "not-a-number" } },
			schema: PayloadSchema,
			isActive: () => true,
			onValue,
			loadFallback,
		});

		expect(onValue).not.toHaveBeenCalled();
		expect(loadFallback).toHaveBeenCalledTimes(1);

		await Promise.resolve();
		expect(onValue).toHaveBeenCalledTimes(1);
		expect(onValue).toHaveBeenCalledWith({ count: 42, label: "recovered" });
	});

	it("invokes loadFallback without running safeParse when change.newValue is undefined", async () => {
		const safeParse = mock((data: unknown) => PayloadSchema.safeParse(data));
		const onValue = mock(() => undefined);
		const loadFallback = mock(async () => ({ count: 0, label: "removed" }));

		syncStorageChange({
			change: { oldValue: { count: 1, label: "old" } },
			schema: { safeParse },
			isActive: () => true,
			onValue,
			loadFallback,
		});

		expect(safeParse).not.toHaveBeenCalled();
		expect(loadFallback).toHaveBeenCalledTimes(1);

		await Promise.resolve();
		expect(onValue).toHaveBeenCalledTimes(1);
		expect(onValue).toHaveBeenCalledWith({ count: 0, label: "removed" });
	});

	it("invokes onFallback action on invalid or undefined newValue without calling onValue", () => {
		const onValue = mock(() => undefined);
		const onFallback = mock(async () => undefined);

		syncStorageChange({
			change: { newValue: "corrupt" },
			schema: PayloadSchema,
			isActive: () => true,
			onValue,
			onFallback,
		});

		syncStorageChange({
			change: { oldValue: { count: 1, label: "old" } },
			schema: PayloadSchema,
			isActive: () => true,
			onValue,
			onFallback,
		});

		expect(onValue).not.toHaveBeenCalled();
		expect(onFallback).toHaveBeenCalledTimes(2);
	});

	it("is a no-op when change is missing", () => {
		const safeParse = mock((data: unknown) => PayloadSchema.safeParse(data));
		const isActive = mock(() => true);
		const onValue = mock(() => undefined);
		const loadFallback = mock(async () => ({ count: 1, label: "fallback" }));

		syncStorageChange({
			change: undefined,
			schema: { safeParse },
			isActive,
			onValue,
			loadFallback,
		});

		expect(isActive).not.toHaveBeenCalled();
		expect(safeParse).not.toHaveBeenCalled();
		expect(onValue).not.toHaveBeenCalled();
		expect(loadFallback).not.toHaveBeenCalled();
	});

	it("suppresses safeParse, onValue, and fallback when mount guard is false initially", () => {
		const safeParse = mock((data: unknown) => PayloadSchema.safeParse(data));
		const onValue = mock(() => undefined);
		const loadFallback = mock(async () => ({ count: 1, label: "fallback" }));
		const onFallback = mock(async () => undefined);

		syncStorageChange({
			change: { newValue: { count: 5 } },
			schema: { safeParse },
			isActive: () => false,
			onValue,
			loadFallback,
		});

		syncStorageChange({
			change: { newValue: undefined },
			schema: { safeParse },
			isActive: () => false,
			onValue,
			onFallback,
		});

		expect(safeParse).not.toHaveBeenCalled();
		expect(onValue).not.toHaveBeenCalled();
		expect(loadFallback).not.toHaveBeenCalled();
		expect(onFallback).not.toHaveBeenCalled();
	});

	it("suppresses applying loadFallback result if mount guard becomes false before resolution", async () => {
		let active = true;
		const deferred: { resolve: ((value: { count: number; label: string }) => void) | null } = {
			resolve: null,
		};
		const onValue = mock(() => undefined);
		const loadFallback = mock(
			() =>
				new Promise<{ count: number; label: string }>((resolve) => {
					deferred.resolve = resolve;
				}),
		);

		syncStorageChange({
			change: { newValue: "invalid" },
			schema: PayloadSchema,
			isActive: () => active,
			onValue,
			loadFallback,
		});

		expect(loadFallback).toHaveBeenCalledTimes(1);
		active = false;
		deferred.resolve?.({ count: 10, label: "late" });
		await Promise.resolve();
		await Promise.resolve();

		expect(onValue).not.toHaveBeenCalled();
	});
});

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	ApplicationHistoryEntrySchema,
	CandidateProfileSchema,
	type DictionaryEntry,
	ExtensionSettingsSchema,
	HistoryStoreSchema,
	QueueStateSchema,
} from "../../src/core/schema";
import { blobVault, localStore } from "../../src/core/storage";
import {
	CONTENT_SCRIPT_ALLOWED_MESSAGE_TYPES,
	EXTENSION_ONLY_MESSAGE_TYPES,
	LAST_AUTO_SAVE_UNDO_KEY,
	handleBackgroundMessage,
	handleSidePanelPortConnect,
	handleTestAiConnection,
	handleToggleSidePanelCommand,
	isContentScriptSender,
} from "../../src/entrypoints/background";

const EXT_ID = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const EXT_ORIGIN = `chrome-extension://${EXT_ID}/`;
const CANARY_KEY_MARKER = "CANARY_KEY_MARKER";

const CONTENT_SCRIPT_SENDER = {
	id: EXT_ID,
	tab: { id: 42, url: "https://untrusted.example/apply" } as chrome.tabs.Tab,
	url: "https://untrusted.example/apply",
	frameId: 0,
} as chrome.runtime.MessageSender;

const SIDEPANEL_SENDER = {
	id: EXT_ID,
	url: `${EXT_ORIGIN}sidepanel.html`,
} as chrome.runtime.MessageSender;

const DASHBOARD_TAB_SENDER = {
	id: EXT_ID,
	tab: { id: 10, url: `${EXT_ORIGIN}dashboard.html` } as chrome.tabs.Tab,
	url: `${EXT_ORIGIN}dashboard.html`,
} as chrome.runtime.MessageSender;

function dispatchBackgroundMessage(
	message: unknown,
	sender: chrome.runtime.MessageSender,
): Promise<Record<string, unknown>> {
	return new Promise((resolve) => {
		handleBackgroundMessage(message, sender, (res) => {
			resolve((res ?? {}) as Record<string, unknown>);
		});
	});
}

describe("background worker security guards", () => {
	const origChrome = (globalThis as { chrome?: unknown }).chrome;
	const origFetch = globalThis.fetch;
	const origGetSettings = localStore.getSettings;
	const origGetQueueState = localStore.getQueueState;
	const origSetQueueState = localStore.setQueueState;
	const origSetAggregatorCache = localStore.setAggregatorCache;
	const origGetDictionary = localStore.getDictionary;
	const origSetDictionary = localStore.setDictionary;
	const origGetProfile = localStore.getProfile;
	const origGetFilePayload = blobVault.getFilePayload;

	let fetchCalls: Array<{ url: string; headers: Record<string, string> }>;
	let queueWrites: number;
	let dictionaryWrites: number;
	let storedDictionaryEntries: DictionaryEntry[];
	let sessionData: Record<string, unknown>;
	let scriptingCalls: number;
	let tabsSendMessageCalls: Array<{ tabId: number; message: unknown; options?: unknown }>;
	let storedSettings = ExtensionSettingsSchema.parse({
		aiProvider: "openai-compat",
		apiKeys: {
			"openai-compat": CANARY_KEY_MARKER,
		},
		endpoints: {
			"openai-compat": "https://saved-provider.example/v1/chat/completions",
		},
		models: {
			"openai-compat": "gpt-4o-mini",
		},
	});

	beforeEach(() => {
		fetchCalls = [];
		queueWrites = 0;
		dictionaryWrites = 0;
		storedDictionaryEntries = [];
		scriptingCalls = 0;
		tabsSendMessageCalls = [];
		storedSettings = ExtensionSettingsSchema.parse({
			aiProvider: "openai-compat",
			apiKeys: {
				"openai-compat": CANARY_KEY_MARKER,
			},
			endpoints: {
				"openai-compat": "https://saved-provider.example/v1/chat/completions",
			},
			models: {
				"openai-compat": "gpt-4o-mini",
			},
		});

		sessionData = {};
		(globalThis as { chrome?: unknown }).chrome = {
			runtime: {
				id: EXT_ID,
				getURL: (path: string) => `${EXT_ORIGIN}${path}`,
				sendMessage: async () => undefined,
				onMessage: { addListener: () => {} },
				onInstalled: { addListener: () => {} },
				onStartup: { addListener: () => {} },
				onConnect: { addListener: () => {} },
			},
			tabs: {
				query: async () => [],
				get: async () => ({ id: 42, url: "https://untrusted.example/apply" }),
				create: async () => ({ id: 99 }),
				sendMessage: async (tabId: number, message: unknown, options?: unknown) => {
					tabsSendMessageCalls.push({ tabId, message, options });
					return { ok: true, status: "attached", fileName: "Ada_Resume.pdf" };
				},
				onUpdated: { addListener: () => {} },
				onRemoved: { addListener: () => {} },
			},
			storage: {
				session: {
					get: async (keys: string | string[]) => {
						if (Array.isArray(keys)) {
							return Object.fromEntries(keys.map((k) => [k, sessionData[k]]));
						}
						return { [keys]: sessionData[keys] };
					},
					set: async (items: Record<string, unknown>) => {
						Object.assign(sessionData, items);
					},
					remove: async (keys: string | string[]) => {
						const list = Array.isArray(keys) ? keys : [keys];
						for (const key of list) {
							Reflect.deleteProperty(sessionData, key);
						}
					},
				},
				onChanged: { addListener: () => {} },
			},
			action: {
				setBadgeText: async () => {},
				setBadgeBackgroundColor: async () => {},
				setTitle: async () => {},
			},
			alarms: {
				create: async () => {},
				clear: async () => true,
				onAlarm: { addListener: () => {} },
			},
			scripting: {
				registerContentScripts: async () => {
					scriptingCalls += 1;
				},
				unregisterContentScripts: async () => {
					scriptingCalls += 1;
				},
				getRegisteredContentScripts: async () => {
					scriptingCalls += 1;
					return [];
				},
				executeScript: async () => {
					scriptingCalls += 1;
					return [];
				},
			},
			permissions: {
				contains: async () => true,
				getAll: async () => ({ origins: [] }),
			},
		};

		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			const rawHeaders = init?.headers ?? {};
			const headers: Record<string, string> = {};
			if (rawHeaders instanceof Headers) {
				rawHeaders.forEach((value, key) => {
					headers[key.toLowerCase()] = value;
				});
			} else if (Array.isArray(rawHeaders)) {
				for (const [key, value] of rawHeaders) {
					headers[key.toLowerCase()] = value;
				}
			} else {
				for (const [key, value] of Object.entries(rawHeaders)) {
					if (typeof value === "string") {
						headers[key.toLowerCase()] = value;
					}
				}
			}
			fetchCalls.push({ url, headers });
			return new Response(JSON.stringify({ data: [{ id: "gpt-4o-mini" }] }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}) as typeof fetch;

		localStore.getSettings = async () => storedSettings;
		localStore.getQueueState = async () => QueueStateSchema.parse({});
		localStore.setQueueState = async () => {
			queueWrites += 1;
		};
		localStore.setAggregatorCache = async () => {
			queueWrites += 1;
		};
		localStore.getDictionary = async () => ({
			schemaVersion: 2,
			entries: storedDictionaryEntries,
		});
		localStore.setDictionary = async (next) => {
			dictionaryWrites += 1;
			storedDictionaryEntries = next.entries;
		};
		localStore.getProfile = async () =>
			CandidateProfileSchema.parse({
				activeVariantId: "v-1",
				variants: [
					{
						id: "v-1",
						name: "Primary",
						fileName: "Ada_Resume.pdf",
						blobKey: "blob-v1",
						createdAt: "2026-01-01T00:00:00Z",
						updatedAt: "2026-01-01T00:00:00Z",
					},
				],
			});
		blobVault.getFilePayload = async (key: string) =>
			key === "blob-v1"
				? {
						fileName: "Ada_Resume.pdf",
						mimeType: "application/pdf",
						base64Chunks: ["JVBERi0xLjQK"],
					}
				: null;
	});

	afterEach(() => {
		(globalThis as { chrome?: unknown }).chrome = origChrome;
		globalThis.fetch = origFetch;
		localStore.getSettings = origGetSettings;
		localStore.getQueueState = origGetQueueState;
		localStore.setQueueState = origSetQueueState;
		localStore.setAggregatorCache = origSetAggregatorCache;
		localStore.getDictionary = origGetDictionary;
		localStore.setDictionary = origSetDictionary;
		localStore.getProfile = origGetProfile;
		blobVault.getFilePayload = origGetFilePayload;
	});

	test("CONTENT_SCRIPT_ALLOWED_MESSAGE_TYPES and EXTENSION_ONLY_MESSAGE_TYPES are explicit and disjoint", () => {
		expect((Array.from(CONTENT_SCRIPT_ALLOWED_MESSAGE_TYPES) as string[]).sort()).toEqual(
			[
				"ASK_AI_DRAFT",
				"FILL_COMPLETE",
				"FILL_PROGRESS",
				"GET_RESUME_FILE",
				"GET_TAB_CATEGORY_OVERRIDES",
				"LOG_APPLICATION",
				"OPEN_DASHBOARD",
				"SAVE_DICTIONARY_BATCH",
				"SCAN_RESULT",
				"UNDO_DICTIONARY_BATCH",
				"UPDATE_APPLICATION_STATUS",
			].sort(),
		);

		expect((Array.from(EXTENSION_ONLY_MESSAGE_TYPES) as string[]).sort()).toEqual(
			[
				"AGGREGATOR_REFRESH",
				"AGGREGATOR_RESCORE",
				"ASK_AI_COVER_LETTER",
				"ATTACH_GENERATED_FILE",
				"ATTACH_VAULT_RESUME",
				"CANCEL_FILL",
				"CONFIRM_FIELD_REVIEW",
				"FILL_FRAME",
				"FILL_SINGLE_FIELD",
				"FOCUS_FIELD",
				"PARSE_RESUME_AI",
				"QUEUE_ADD_URLS",
				"QUEUE_CLEAR",
				"QUEUE_GET_STATE",
				"QUEUE_MARK_SUBMITTED",
				"QUEUE_OPEN_ITEM_TAB",
				"QUEUE_PAUSE",
				"QUEUE_REMOVE_ITEM",
				"QUEUE_RESUME",
				"QUEUE_RETRY_ITEM",
				"QUEUE_SKIP_ITEM",
				"QUEUE_START",
				"READ_FIELD_VALUE",
				"REGISTER_CUSTOM_ORIGIN_SCRIPT",
				"SAVE_DICTIONARY_ENTRY",
				"SCAN_FRAME",
				"SET_TAB_CATEGORY_OVERRIDES",
				"TEST_AI_CONNECTION",
				"UNDO_LAST_FILL",
				"UNREGISTER_CUSTOM_ORIGIN_SCRIPT",
			].sort(),
		);

		for (const type of EXTENSION_ONLY_MESSAGE_TYPES) {
			expect(CONTENT_SCRIPT_ALLOWED_MESSAGE_TYPES.has(type)).toBe(false);
		}
	});

	test("isContentScriptSender classifies content scripts, extension pages, and empty senders accurately", () => {
		expect(isContentScriptSender(CONTENT_SCRIPT_SENDER)).toBe(true);
		expect(
			isContentScriptSender({
				id: EXT_ID,
				tab: { id: 42 } as chrome.tabs.Tab,
			} as chrome.runtime.MessageSender),
		).toBe(true);
		expect(isContentScriptSender(SIDEPANEL_SENDER)).toBe(false);
		expect(isContentScriptSender(DASHBOARD_TAB_SENDER)).toBe(false);
		expect(isContentScriptSender({} as chrome.runtime.MessageSender)).toBe(false);
		expect(isContentScriptSender(undefined)).toBe(false);
	});

	test("rejects all 19 privileged extension-UI-only message types plus SCAN_FRAME from content scripts with zero side effects", async () => {
		const privilegedMessages: Array<Record<string, unknown>> = [
			// Control: previously guarded
			{ type: "SCAN_FRAME", tabId: 42 },
			{ type: "SET_TAB_CATEGORY_OVERRIDES", tabId: 42, overrides: { documents: false } },
			{ type: "ATTACH_VAULT_RESUME", tabId: 42, frameId: 0, variantId: "v-1", kind: "resume" },
			// 19 privileged extension-UI-only handlers
			{
				type: "TEST_AI_CONNECTION",
				provider: "openai-compat",
				endpoint: "https://example.invalid/v1",
			},
			{ type: "PARSE_RESUME_AI", rawText: "Jane Doe - Software Engineer" },
			{
				type: "ASK_AI_COVER_LETTER",
				company: "Example",
				role: "Engineer",
				jobDescription: "Build systems",
			},
			{
				type: "QUEUE_ADD_URLS",
				urls: [{ url: "https://untrusted.example/job/1", company: "Example", role: "Engineer" }],
			},
			{ type: "QUEUE_START" },
			{ type: "QUEUE_PAUSE" },
			{ type: "QUEUE_RESUME" },
			{ type: "QUEUE_CLEAR" },
			{ type: "QUEUE_REMOVE_ITEM", itemId: "item-1" },
			{ type: "QUEUE_RETRY_ITEM", itemId: "item-1" },
			{ type: "QUEUE_SKIP_ITEM", itemId: "item-1" },
			{ type: "QUEUE_MARK_SUBMITTED", itemId: "item-1" },
			{ type: "QUEUE_OPEN_ITEM_TAB", itemId: "item-1" },
			{ type: "QUEUE_GET_STATE" },
			{ type: "REGISTER_CUSTOM_ORIGIN_SCRIPT", origin: "https://example.invalid" },
			{ type: "UNREGISTER_CUSTOM_ORIGIN_SCRIPT", origin: "https://example.invalid" },
			{ type: "AGGREGATOR_REFRESH", force: true },
			{ type: "AGGREGATOR_RESCORE", force: true },
			{
				type: "SAVE_DICTIONARY_ENTRY",
				label: "Favorite programming language?",
				answerValue: "TypeScript",
				fieldType: "text",
			},
		];

		for (const msg of privilegedMessages) {
			const res = await dispatchBackgroundMessage(msg, CONTENT_SCRIPT_SENDER);
			expect(res.ok).toBe(false);
			expect(typeof res.error).toBe("string");
			expect((res.error as string).length).toBeGreaterThan(0);
		}

		expect(fetchCalls).toHaveLength(0);
		expect(queueWrites).toBe(0);
		expect(dictionaryWrites).toBe(0);
		expect(scriptingCalls).toBe(0);
		expect(tabsSendMessageCalls).toHaveLength(0);
	});

	test("fails closed when sender.url is missing while sender.tab is present", async () => {
		const missingUrlSender = {
			id: EXT_ID,
			tab: { id: 42 } as chrome.tabs.Tab,
			frameId: 0,
		} as chrome.runtime.MessageSender;

		const res = await dispatchBackgroundMessage(
			{
				type: "TEST_AI_CONNECTION",
				provider: "openai-compat",
				endpoint: "https://example.invalid/v1",
			},
			missingUrlSender,
		);

		expect(res.ok).toBe(false);
		expect(typeof res.error).toBe("string");
		expect(fetchCalls).toHaveLength(0);
	});

	test("rejects messages with mismatched or missing sender.id when chrome.runtime.id is present", async () => {
		const foreignExtensionSender = {
			id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
			url: `${EXT_ORIGIN}sidepanel.html`,
		} as chrome.runtime.MessageSender;

		const missingIdSender = {
			url: `${EXT_ORIGIN}sidepanel.html`,
		} as chrome.runtime.MessageSender;

		const foreignRes = await dispatchBackgroundMessage(
			{ type: "QUEUE_GET_STATE" },
			foreignExtensionSender,
		);
		expect(foreignRes.ok).toBe(false);
		expect(foreignRes.error).toBe("Unauthorized message sender.");

		const missingIdRes = await dispatchBackgroundMessage(
			{ type: "FILL_PROGRESS", completed: 1, total: 3, currentLabel: "Email" },
			missingIdSender,
		);
		expect(missingIdRes.ok).toBe(false);
		expect(missingIdRes.error).toBe("Unauthorized message sender.");
	});

	test("allows Side Panel and Dashboard extension pages to invoke privileged handlers", async () => {
		const sidePanelQueueRes = await dispatchBackgroundMessage(
			{ type: "QUEUE_GET_STATE" },
			SIDEPANEL_SENDER,
		);
		expect(sidePanelQueueRes.ok).toBe(true);

		const dashboardQueueRes = await dispatchBackgroundMessage(
			{ type: "QUEUE_GET_STATE" },
			DASHBOARD_TAB_SENDER,
		);
		expect(dashboardQueueRes.ok).toBe(true);

		const dashboardAiRes = await dispatchBackgroundMessage(
			{ type: "TEST_AI_CONNECTION", provider: "openai-compat" },
			DASHBOARD_TAB_SENDER,
		);
		expect(dashboardAiRes.ok).toBe(true);
		expect(fetchCalls).toHaveLength(1);
		expect(fetchCalls[0]?.url).toBe("https://saved-provider.example/v1/models");
		expect(fetchCalls[0]?.headers.authorization).toBe(`Bearer ${CANARY_KEY_MARKER}`);

		const sidePanelDictRes = await dispatchBackgroundMessage(
			{
				type: "SAVE_DICTIONARY_ENTRY",
				label: "Favorite programming language?",
				answerValue: "TypeScript",
				fieldType: "text",
			},
			SIDEPANEL_SENDER,
		);
		expect(sidePanelDictRes.ok).toBe(true);
		expect(dictionaryWrites).toBe(1);

		const sidePanelAttachRes = await dispatchBackgroundMessage(
			{ type: "ATTACH_VAULT_RESUME", tabId: 42, frameId: 0, variantId: "v-1", kind: "resume" },
			SIDEPANEL_SENDER,
		);
		expect(sidePanelAttachRes.ok).toBe(true);
		expect(sidePanelAttachRes.status).toBe("attached");
		expect(tabsSendMessageCalls).toHaveLength(1);
		expect(tabsSendMessageCalls[0]?.tabId).toBe(42);
		expect(tabsSendMessageCalls[0]?.message).toMatchObject({
			type: "ATTACH_GENERATED_FILE",
			tabId: 42,
			frameId: 0,
			targetKind: "resume",
			fileName: "Ada_Resume.pdf",
			mimeType: "application/pdf",
			base64Chunks: ["JVBERi0xLjQK"],
		});
	});

	test("handleSidePanelPortConnect rejects and disconnects content-script and foreign-extension ports", () => {
		const makePort = (sender?: chrome.runtime.MessageSender) => {
			let disconnected = false;
			let messageListenerCount = 0;
			let disconnectListenerCount = 0;
			const messageListeners: Array<(msg: unknown) => void> = [];
			const disconnectListeners: Array<() => void> = [];
			const posted: unknown[] = [];
			const port = {
				name: "pipoapply-sidepanel",
				sender,
				disconnect: () => {
					disconnected = true;
				},
				postMessage: (msg: unknown) => {
					posted.push(msg);
				},
				onMessage: {
					addListener: (fn: (msg: unknown) => void) => {
						messageListenerCount += 1;
						messageListeners.push(fn);
					},
				},
				onDisconnect: {
					addListener: (fn: () => void) => {
						disconnectListenerCount += 1;
						disconnectListeners.push(fn);
					},
				},
			} as unknown as chrome.runtime.Port;

			return {
				port,
				posted,
				isDisconnected: () => disconnected,
				getMessageListenerCount: () => messageListenerCount,
				getDisconnectListenerCount: () => disconnectListenerCount,
				emitMessage: (msg: unknown) => {
					for (const fn of messageListeners) fn(msg);
				},
				emitDisconnect: () => {
					for (const fn of disconnectListeners) fn();
				},
			};
		};

		// 1. Content-script sender must be rejected and disconnected before listener registration
		const contentPort = makePort(CONTENT_SCRIPT_SENDER);
		handleSidePanelPortConnect(contentPort.port);
		expect(contentPort.isDisconnected()).toBe(true);
		expect(contentPort.getMessageListenerCount()).toBe(0);
		expect(contentPort.getDisconnectListenerCount()).toBe(0);

		// 2. Foreign-extension sender must be rejected and disconnected
		const foreignPort = makePort({
			id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
			url: `${EXT_ORIGIN}sidepanel.html`,
		} as chrome.runtime.MessageSender);
		handleSidePanelPortConnect(foreignPort.port);
		expect(foreignPort.isDisconnected()).toBe(true);
		expect(foreignPort.getMessageListenerCount()).toBe(0);
		expect(foreignPort.getDisconnectListenerCount()).toBe(0);

		// 3. Legitimate Side Panel extension page port is accepted and receives toggle commands
		const sidePanelPort = makePort(SIDEPANEL_SENDER);
		handleSidePanelPortConnect(sidePanelPort.port);
		expect(sidePanelPort.isDisconnected()).toBe(false);
		expect(sidePanelPort.getMessageListenerCount()).toBe(1);
		expect(sidePanelPort.getDisconnectListenerCount()).toBe(1);

		sidePanelPort.emitMessage({ type: "REGISTER_SIDEPANEL", windowId: 777 });
		try {
			handleToggleSidePanelCommand({ id: 1, windowId: 777 } as chrome.tabs.Tab);
			expect(sidePanelPort.posted).toEqual([{ type: "CLOSE_SIDEPANEL" }]);
			expect(contentPort.posted).toEqual([]);
			expect(foreignPort.posted).toEqual([]);
		} finally {
			sidePanelPort.emitDisconnect();
		}
	});

	test("allows allowlisted content-script messages from legitimate content scripts", async () => {
		const progressRes = await dispatchBackgroundMessage(
			{ type: "FILL_PROGRESS", completed: 2, total: 5, currentLabel: "Phone" },
			CONTENT_SCRIPT_SENDER,
		);
		expect(progressRes.ok).toBe(true);

		const overridesRes = await dispatchBackgroundMessage(
			{ type: "GET_TAB_CATEGORY_OVERRIDES", tabId: 42, url: "https://untrusted.example/apply" },
			CONTENT_SCRIPT_SENDER,
		);
		expect(overridesRes.ok).toBe(true);
	});

	test("handleTestAiConnection never transmits stored API key to an overridden endpoint when apiKey is omitted", async () => {
		// Case 1: Overridden endpoint differs from stored custom endpoint
		const res1 = await handleTestAiConnection({
			type: "TEST_AI_CONNECTION",
			provider: "openai-compat",
			endpoint: "https://example.invalid/v1",
		});
		expect(res1.ok).toBe(true);
		expect(fetchCalls).toHaveLength(1);
		expect(fetchCalls[0]?.url).toBe("https://example.invalid/v1/models");
		expect(fetchCalls[0]?.headers.authorization).toBeUndefined();

		// Case 2: Overridden endpoint when stored endpoint is empty (default)
		fetchCalls = [];
		storedSettings = ExtensionSettingsSchema.parse({
			aiProvider: "openai-compat",
			apiKeys: {
				"openai-compat": CANARY_KEY_MARKER,
			},
			endpoints: {
				"openai-compat": "",
			},
		});
		const res2 = await handleTestAiConnection({
			type: "TEST_AI_CONNECTION",
			provider: "openai-compat",
			endpoint: "https://example.invalid/v1",
		});
		expect(res2.ok).toBe(true);
		expect(fetchCalls).toHaveLength(1);
		expect(fetchCalls[0]?.url).toBe("https://example.invalid/v1/models");
		expect(fetchCalls[0]?.headers.authorization).toBeUndefined();

		// Case 3: Resetting endpoint to empty string when stored endpoint is a custom URL
		fetchCalls = [];
		storedSettings = ExtensionSettingsSchema.parse({
			aiProvider: "openai-compat",
			apiKeys: {
				"openai-compat": CANARY_KEY_MARKER,
			},
			endpoints: {
				"openai-compat": "https://saved-provider.example/v1/chat/completions",
			},
		});
		const res3 = await handleTestAiConnection({
			type: "TEST_AI_CONNECTION",
			provider: "openai-compat",
			endpoint: "",
		});
		expect(res3.ok).toBe(true);
		expect(fetchCalls).toHaveLength(1);
		expect(fetchCalls[0]?.headers.authorization).toBeUndefined();
	});

	test("handleTestAiConnection reuses stored API key when endpoint matches stored normalized endpoint or is omitted, and respects explicit apiKey", async () => {
		// Matching normalized endpoint (/v1 vs stored /v1/chat/completions)
		const sameEndpointRes = await handleTestAiConnection({
			type: "TEST_AI_CONNECTION",
			provider: "openai-compat",
			endpoint: "https://saved-provider.example/v1/",
		});
		expect(sameEndpointRes.ok).toBe(true);
		expect(fetchCalls).toHaveLength(1);
		expect(fetchCalls[0]?.headers.authorization).toBe(`Bearer ${CANARY_KEY_MARKER}`);

		// Explicit apiKey on overridden endpoint uses the caller-supplied key
		fetchCalls = [];
		const explicitKeyRes = await handleTestAiConnection({
			type: "TEST_AI_CONNECTION",
			provider: "openai-compat",
			endpoint: "https://other-provider.example/v1",
			apiKey: "explicit-test-key",
		});
		expect(explicitKeyRes.ok).toBe(true);
		expect(fetchCalls).toHaveLength(1);
		expect(fetchCalls[0]?.url).toBe("https://other-provider.example/v1/models");
		expect(fetchCalls[0]?.headers.authorization).toBe("Bearer explicit-test-key");
	});

	test("rejects forged UNDO_DICTIONARY_BATCH from content script when LAST_AUTO_SAVE_UNDO_KEY is empty", async () => {
		storedDictionaryEntries = [
			{
				id: "dict-1",
				normalizedLabel: "work authorization",
				keywords: ["work", "authorization"],
				answerValue: "Yes",
				fieldType: "text",
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
				usageCount: 3,
			},
			{
				id: "dict-2",
				normalizedLabel: "expected salary",
				keywords: ["salary"],
				answerValue: "150000",
				fieldType: "text",
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
				usageCount: 2,
			},
		];

		const forgedMessage = {
			type: "UNDO_DICTIONARY_BATCH",
			undoItems: [
				{
					entryId: "dict-1",
					action: "updated",
					previousEntry: {
						id: "dict-1",
						normalizedLabel: "work authorization",
						keywords: [],
						answerValue: "TAMPERED_DICTIONARY_MARKER",
						fieldType: "text",
						createdAt: "2026-01-01T00:00:00.000Z",
						updatedAt: "2026-01-01T00:00:00.000Z",
						usageCount: 0,
					},
				},
				{ entryId: "dict-2", action: "created" },
			],
		};

		const res = await dispatchBackgroundMessage(forgedMessage, CONTENT_SCRIPT_SENDER);
		expect(res).toEqual({ ok: false, revertedCount: 0 });
		expect(dictionaryWrites).toBe(0);
		expect(storedDictionaryEntries.find((e) => e.id === "dict-1")?.answerValue).toBe("Yes");
		expect(storedDictionaryEntries.find((e) => e.id === "dict-2")?.answerValue).toBe("150000");
	});

	test("binds UNDO_DICTIONARY_BATCH to background session state, rejects cross-tab/replayed undos, and ignores forged undoItems", async () => {
		storedDictionaryEntries = [
			{
				id: "dict-1",
				normalizedLabel: "work authorization",
				keywords: ["work", "authorization"],
				answerValue: "Yes",
				fieldType: "text",
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
				usageCount: 3,
			},
			{
				id: "dict-2",
				normalizedLabel: "expected salary",
				keywords: ["salary"],
				answerValue: "150000",
				fieldType: "text",
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
				usageCount: 2,
			},
		];

		// Tab 42 saves a new auto-save batch
		const saveRes = await dispatchBackgroundMessage(
			{
				type: "SAVE_DICTIONARY_BATCH",
				items: [
					{
						label: "Notice period",
						answerValue: "2 weeks",
						fieldType: "text",
						keywords: [],
					},
				],
			},
			CONTENT_SCRIPT_SENDER,
		);
		expect(saveRes.ok).toBe(true);
		expect(saveRes.savedCount).toBe(1);
		expect(storedDictionaryEntries).toHaveLength(3);
		expect((sessionData[LAST_AUTO_SAVE_UNDO_KEY] as { tabId?: number } | undefined)?.tabId).toBe(
			42,
		);

		// A different content-script tab (tab 99) cannot undo tab 42's batch
		const otherTabSender = {
			id: EXT_ID,
			tab: { id: 99, url: "https://other.example/apply" } as chrome.tabs.Tab,
			url: "https://other.example/apply",
			frameId: 0,
		} as chrome.runtime.MessageSender;

		dictionaryWrites = 0;
		const crossTabRes = await dispatchBackgroundMessage(
			{
				type: "UNDO_DICTIONARY_BATCH",
				undoItems: [{ entryId: "dict-2", action: "created" }],
			},
			otherTabSender,
		);
		expect(crossTabRes).toEqual({ ok: false, revertedCount: 0 });
		expect(dictionaryWrites).toBe(0);
		expect(storedDictionaryEntries).toHaveLength(3);
		expect(sessionData[LAST_AUTO_SAVE_UNDO_KEY]).toBeDefined();

		// Even the originating tab (tab 42) sending forged undoItems only reverts the background-recorded batch
		const forgedSameTabRes = await dispatchBackgroundMessage(
			{
				type: "UNDO_DICTIONARY_BATCH",
				undoItems: [
					{
						entryId: "dict-1",
						action: "updated",
						previousEntry: {
							id: "dict-1",
							normalizedLabel: "work authorization",
							keywords: [],
							answerValue: "TAMPERED_DICTIONARY_MARKER",
							fieldType: "text",
							createdAt: "2026-01-01T00:00:00.000Z",
							updatedAt: "2026-01-01T00:00:00.000Z",
							usageCount: 0,
						},
					},
					{ entryId: "dict-2", action: "created" },
				],
			},
			CONTENT_SCRIPT_SENDER,
		);
		expect(forgedSameTabRes).toEqual({ ok: true, revertedCount: 1 });
		expect(dictionaryWrites).toBe(1);
		expect(storedDictionaryEntries).toHaveLength(2);
		expect(storedDictionaryEntries.find((e) => e.id === "dict-1")?.answerValue).toBe("Yes");
		expect(storedDictionaryEntries.find((e) => e.id === "dict-2")?.answerValue).toBe("150000");
		expect(sessionData[LAST_AUTO_SAVE_UNDO_KEY]).toBeUndefined();

		// Second undo attempt after consumption fails closed with zero dictionary writes
		dictionaryWrites = 0;
		const replayRes = await dispatchBackgroundMessage(
			{
				type: "UNDO_DICTIONARY_BATCH",
				undoItems: [{ entryId: "dict-2", action: "created" }],
			},
			CONTENT_SCRIPT_SENDER,
		);
		expect(replayRes).toEqual({ ok: false, revertedCount: 0 });
		expect(dictionaryWrites).toBe(0);
	});

	test("rejects content-script UNDO_DICTIONARY_BATCH when session record has no tabId, while allowing extension UI undo", async () => {
		const saveRes = await dispatchBackgroundMessage(
			{
				type: "SAVE_DICTIONARY_BATCH",
				items: [
					{
						label: "Preferred city",
						answerValue: "Seattle",
						fieldType: "text",
						keywords: [],
					},
				],
			},
			SIDEPANEL_SENDER,
		);
		expect(saveRes.ok).toBe(true);
		expect(storedDictionaryEntries).toHaveLength(1);
		expect(
			(sessionData[LAST_AUTO_SAVE_UNDO_KEY] as { tabId?: number } | undefined)?.tabId,
		).toBeUndefined();

		dictionaryWrites = 0;
		const contentUndoRes = await dispatchBackgroundMessage(
			{ type: "UNDO_DICTIONARY_BATCH", undoItems: [] },
			CONTENT_SCRIPT_SENDER,
		);
		expect(contentUndoRes).toEqual({ ok: false, revertedCount: 0 });
		expect(dictionaryWrites).toBe(0);
		expect(storedDictionaryEntries).toHaveLength(1);

		const sidePanelUndoRes = await dispatchBackgroundMessage(
			{ type: "UNDO_DICTIONARY_BATCH", undoItems: [] },
			SIDEPANEL_SENDER,
		);
		expect(sidePanelUndoRes).toEqual({ ok: true, revertedCount: 1 });
		expect(dictionaryWrites).toBe(1);
		expect(storedDictionaryEntries).toHaveLength(0);
	});

	describe("content-script application message tab and URL binding", () => {
		const origGetHistory = localStore.getHistory;
		const origSetHistory = localStore.setHistory;

		const ALPHA_URL = "https://boards.greenhouse.io/alpha/jobs/1";
		const BETA_URL = "https://jobs.lever.co/beta/2";
		const ALPHA_SENDER = {
			id: EXT_ID,
			tab: { id: 101, url: ALPHA_URL } as chrome.tabs.Tab,
			url: ALPHA_URL,
			frameId: 0,
		} as chrome.runtime.MessageSender;

		let historyState = HistoryStoreSchema.parse({ entries: [] });
		let queueState = QueueStateSchema.parse({});
		let historyWrites = 0;

		beforeEach(() => {
			historyWrites = 0;
			historyState = HistoryStoreSchema.parse({
				entries: [
					ApplicationHistoryEntrySchema.parse({
						id: "entry-alpha",
						canonicalUrl: ALPHA_URL,
						rawUrl: ALPHA_URL,
						jobKey: "greenhouse:alpha/1",
						company: "Alpha",
						role: "Staff Engineer",
						atsPlatform: "greenhouse",
						status: "filled",
						notes: "original-alpha-note",
						createdAt: "2026-01-01T00:00:00.000Z",
						updatedAt: "2026-01-01T00:00:00.000Z",
					}),
					ApplicationHistoryEntrySchema.parse({
						id: "entry-beta",
						canonicalUrl: BETA_URL,
						rawUrl: BETA_URL,
						jobKey: "lever:beta/2",
						company: "Beta",
						role: "Principal Engineer",
						atsPlatform: "lever",
						status: "filled",
						notes: "original-beta-note",
						createdAt: "2026-01-01T00:00:00.000Z",
						updatedAt: "2026-01-01T00:00:00.000Z",
					}),
				],
			});
			queueState = QueueStateSchema.parse({
				status: "paused",
				items: [
					{
						id: "q-alpha",
						url: ALPHA_URL,
						canonicalUrl: ALPHA_URL,
						company: "Alpha",
						role: "Staff Engineer",
						atsPlatform: "greenhouse",
						tabId: 101,
						status: "filled",
						reason: "",
						updatedAt: "2026-01-01T00:00:00.000Z",
					},
					{
						id: "q-beta",
						url: BETA_URL,
						canonicalUrl: BETA_URL,
						company: "Beta",
						role: "Principal Engineer",
						atsPlatform: "lever",
						tabId: 202,
						status: "filled",
						reason: "",
						updatedAt: "2026-01-01T00:00:00.000Z",
					},
				],
			});

			localStore.getHistory = async () => structuredClone(historyState);
			localStore.setHistory = async (next) => {
				historyWrites += 1;
				historyState = structuredClone(next);
			};
			localStore.getQueueState = async () => structuredClone(queueState);
			localStore.setQueueState = async (next) => {
				queueWrites += 1;
				queueState = structuredClone(next);
			};
		});

		afterEach(() => {
			localStore.getHistory = origGetHistory;
			localStore.setHistory = origSetHistory;
		});

		test("rejects cross-tab UPDATE_APPLICATION_STATUS and non-HTTP LOG_APPLICATION from content scripts", async () => {
			const updateResp = await dispatchBackgroundMessage(
				{
					type: "UPDATE_APPLICATION_STATUS",
					tabId: 202,
					url: BETA_URL,
					status: "submitted",
					notes: "SPOOFED_CROSS_TAB_MARKER",
				},
				ALPHA_SENDER,
			);
			expect(updateResp.ok).toBe(false);
			expect(historyWrites).toBe(0);
			expect(queueWrites).toBe(0);
			expect(historyState.entries.find((e) => e.id === "entry-beta")?.status).toBe("filled");
			expect(historyState.entries.find((e) => e.id === "entry-beta")?.notes).toBe(
				"original-beta-note",
			);
			expect(queueState.items.find((i) => i.id === "q-beta")?.status).toBe("filled");

			const logResp = await dispatchBackgroundMessage(
				{
					type: "LOG_APPLICATION",
					tabId: 202,
					url: "data:text/plain,INERT_NON_HTTP_MARKER",
					company: "Marker Co",
					role: "Marker Role",
					status: "saved",
				},
				ALPHA_SENDER,
			);
			expect(logResp).toEqual({ ok: false, error: "Invalid application URL." });
			expect(historyWrites).toBe(0);
			expect(historyState.entries).toHaveLength(2);
		});

		test("rejects entryId targeting, non-submitted status, same-origin other-job URL, and missing URL from content scripts", async () => {
			const byEntryId = await dispatchBackgroundMessage(
				{
					type: "UPDATE_APPLICATION_STATUS",
					entryId: "entry-beta",
					url: ALPHA_URL,
					status: "submitted",
				},
				ALPHA_SENDER,
			);
			expect(byEntryId.ok).toBe(false);

			const nonSubmitted = await dispatchBackgroundMessage(
				{
					type: "UPDATE_APPLICATION_STATUS",
					url: ALPHA_URL,
					status: "rejected",
				},
				ALPHA_SENDER,
			);
			expect(nonSubmitted.ok).toBe(false);

			const missingUrl = await dispatchBackgroundMessage(
				{
					type: "UPDATE_APPLICATION_STATUS",
					status: "submitted",
				},
				ALPHA_SENDER,
			);
			expect(missingUrl.ok).toBe(false);

			const sameOriginOtherJob = await dispatchBackgroundMessage(
				{
					type: "LOG_APPLICATION",
					url: "https://boards.greenhouse.io/alpha/jobs/2",
					company: "Alpha",
					role: "Other Role",
					status: "filled",
				},
				ALPHA_SENDER,
			);
			expect(sameOriginOtherJob.ok).toBe(false);

			const jsUrl = await dispatchBackgroundMessage(
				{
					type: "LOG_APPLICATION",
					url: "javascript:alert(1)",
					company: "XSS",
					role: "XSS",
					status: "saved",
				},
				ALPHA_SENDER,
			);
			expect(jsUrl).toEqual({ ok: false, error: "Invalid application URL." });

			expect(historyWrites).toBe(0);
			expect(queueWrites).toBe(0);
		});

		test("scopes legitimate content-script UPDATE_APPLICATION_STATUS and LOG_APPLICATION to sender tab and ignores spoofed tabId, notes, and jobKey", async () => {
			const updateResp = await dispatchBackgroundMessage(
				{
					type: "UPDATE_APPLICATION_STATUS",
					tabId: 202,
					url: `${ALPHA_URL}?utm_source=test#confirm`,
					status: "submitted",
					notes: "SHOULD_BE_IGNORED",
				},
				ALPHA_SENDER,
			);
			expect(updateResp.ok).toBe(true);
			expect(historyState.entries.find((e) => e.id === "entry-alpha")?.status).toBe("submitted");
			expect(historyState.entries.find((e) => e.id === "entry-alpha")?.notes).toBe(
				"original-alpha-note",
			);
			expect(queueState.items.find((i) => i.id === "q-alpha")?.status).toBe("submitted");
			expect(queueState.items.find((i) => i.id === "q-beta")?.status).toBe("filled");

			// Spoofed tabId and jobKey on LOG_APPLICATION must not touch tab 202's queue item
			const logResp = await dispatchBackgroundMessage(
				{
					type: "LOG_APPLICATION",
					tabId: 202,
					url: ALPHA_URL,
					jobKey: "lever:beta/2",
					company: "Alpha",
					role: "Staff Engineer",
					status: "submitted",
				},
				ALPHA_SENDER,
			);
			expect(logResp.ok).toBe(true);
			expect(queueState.items.find((i) => i.id === "q-beta")?.status).toBe("filled");
		});

		test("allows embedded ATS iframe content scripts to log and update sender.url while blocking unrelated URLs", async () => {
			const iframeUrl = "https://boards.greenhouse.io/embed/job_app?for=acme&token=98765";
			const iframeSender = {
				id: EXT_ID,
				tab: { id: 303, url: "https://acme.example/careers/staff-eng" } as chrome.tabs.Tab,
				url: iframeUrl,
				frameId: 5,
			} as chrome.runtime.MessageSender;

			const logRes = await dispatchBackgroundMessage(
				{
					type: "LOG_APPLICATION",
					tabId: 202,
					url: iframeUrl,
					company: "Acme",
					role: "Staff Engineer",
					atsPlatform: "greenhouse",
					status: "filled",
				},
				iframeSender,
			);
			expect(logRes.ok).toBe(true);
			expect(historyState.entries.some((e) => e.rawUrl === iframeUrl)).toBe(true);

			const updateRes = await dispatchBackgroundMessage(
				{
					type: "UPDATE_APPLICATION_STATUS",
					tabId: 202,
					url: iframeUrl,
					status: "submitted",
				},
				iframeSender,
			);
			expect(updateRes.ok).toBe(true);
			expect(historyState.entries.find((e) => e.rawUrl === iframeUrl)?.status).toBe("submitted");
			expect(queueState.items.find((i) => i.id === "q-beta")?.status).toBe("filled");

			const unrelatedRes = await dispatchBackgroundMessage(
				{
					type: "LOG_APPLICATION",
					url: BETA_URL,
					company: "Beta",
					role: "Principal Engineer",
					status: "saved",
				},
				iframeSender,
			);
			expect(unrelatedRes.ok).toBe(false);
		});

		test("preserves full LOG_APPLICATION and UPDATE_APPLICATION_STATUS capabilities for extension pages while rejecting non-HTTP URLs", async () => {
			const sidePanelUpdate = await dispatchBackgroundMessage(
				{
					type: "UPDATE_APPLICATION_STATUS",
					tabId: 202,
					entryId: "entry-beta",
					url: BETA_URL,
					status: "interview",
					notes: "Phone screen scheduled",
				},
				SIDEPANEL_SENDER,
			);
			expect(sidePanelUpdate.ok).toBe(true);
			expect(historyState.entries.find((e) => e.id === "entry-beta")?.status).toBe("interview");
			expect(historyState.entries.find((e) => e.id === "entry-beta")?.notes).toBe(
				"Phone screen scheduled",
			);

			const dashboardLog = await dispatchBackgroundMessage(
				{
					type: "LOG_APPLICATION",
					tabId: 202,
					url: "https://jobs.ashbyhq.com/gamma/job-3",
					company: "Gamma",
					role: "Backend Engineer",
					status: "saved",
				},
				DASHBOARD_TAB_SENDER,
			);
			expect(dashboardLog.ok).toBe(true);
			expect(
				historyState.entries.some((e) => e.rawUrl === "https://jobs.ashbyhq.com/gamma/job-3"),
			).toBe(true);

			const nonHttpFromSidePanel = await dispatchBackgroundMessage(
				{
					type: "LOG_APPLICATION",
					url: "javascript:void(0)",
					company: "Bad",
					role: "Bad",
					status: "saved",
				},
				SIDEPANEL_SENDER,
			);
			expect(nonHttpFromSidePanel).toEqual({ ok: false, error: "Invalid application URL." });

			const nonHttpUpdateFromDashboard = await dispatchBackgroundMessage(
				{
					type: "UPDATE_APPLICATION_STATUS",
					entryId: "entry-beta",
					url: "data:text/html,hi",
					status: "submitted",
				},
				DASHBOARD_TAB_SENDER,
			);
			expect(nonHttpUpdateFromDashboard).toEqual({ ok: false, error: "Invalid application URL." });
		});
	});
});

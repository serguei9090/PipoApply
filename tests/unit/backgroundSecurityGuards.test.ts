import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	CandidateProfileSchema,
	ExtensionSettingsSchema,
	QueueStateSchema,
} from "../../src/core/schema";
import { blobVault, localStore } from "../../src/core/storage";
import {
	CONTENT_SCRIPT_ALLOWED_MESSAGE_TYPES,
	EXTENSION_ONLY_MESSAGE_TYPES,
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

		const sessionData: Record<string, unknown> = {};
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
		localStore.getDictionary = async () => ({ schemaVersion: 2, entries: [] });
		localStore.setDictionary = async () => {
			dictionaryWrites += 1;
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
});

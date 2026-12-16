import {
	DYNAMIC_SCRIPT_ID_PREFIX,
	buildDynamicScriptId,
	filterCustomGrantedOrigins,
	isManifestDeclaredOrigin,
	normalizeOriginPattern,
} from "./originRegistry";

export interface ScriptingApi {
	getRegisteredContentScripts?: (
		filter?: chrome.scripting.ContentScriptFilter,
	) => Promise<chrome.scripting.RegisteredContentScript[]>;
	registerContentScripts?: (scripts: chrome.scripting.RegisteredContentScript[]) => Promise<void>;
	updateContentScripts?: (scripts: chrome.scripting.RegisteredContentScript[]) => Promise<void>;
	unregisterContentScripts?: (filter?: chrome.scripting.ContentScriptFilter) => Promise<void>;
}

export interface PermissionsApi {
	getAll?: () => Promise<chrome.permissions.Permissions>;
}

function getDefaultScriptingApi(): ScriptingApi | null {
	if (typeof chrome === "undefined" || !chrome.scripting) return null;
	return chrome.scripting;
}

function getDefaultPermissionsApi(): PermissionsApi | null {
	if (typeof chrome === "undefined" || !chrome.permissions) return null;
	return chrome.permissions;
}

function buildRegistration(
	id: string,
	originPattern: string,
): chrome.scripting.RegisteredContentScript {
	return {
		id,
		matches: [originPattern],
		js: ["content.js"],
		allFrames: true,
		runAt: "document_idle",
		persistAcrossSessions: true,
	};
}

export async function registerCustomOriginScript(
	rawOrigin: string,
	scriptingApi: ScriptingApi | null = getDefaultScriptingApi(),
): Promise<{ ok: boolean; scriptId?: string; skipped?: boolean }> {
	const originPattern = normalizeOriginPattern(rawOrigin);
	if (!originPattern || isManifestDeclaredOrigin(originPattern)) {
		return { ok: true, skipped: true };
	}

	if (!scriptingApi?.registerContentScripts) {
		return { ok: false };
	}

	const scriptId = buildDynamicScriptId(originPattern);
	const registration = buildRegistration(scriptId, originPattern);

	try {
		if (scriptingApi.getRegisteredContentScripts) {
			const existing = await scriptingApi.getRegisteredContentScripts({ ids: [scriptId] });
			if (existing.length > 0) {
				if (scriptingApi.updateContentScripts) {
					await scriptingApi.updateContentScripts([registration]);
				}
				return { ok: true, scriptId };
			}
		}

		await scriptingApi.registerContentScripts([registration]);
		return { ok: true, scriptId };
	} catch {
		// Handle concurrent registration races idempotently via updateContentScripts
		if (scriptingApi.updateContentScripts) {
			try {
				await scriptingApi.updateContentScripts([registration]);
				return { ok: true, scriptId };
			} catch {
				return { ok: false, scriptId };
			}
		}
		return { ok: false, scriptId };
	}
}

export async function unregisterCustomOriginScript(
	rawOrigin: string,
	scriptingApi: ScriptingApi | null = getDefaultScriptingApi(),
): Promise<{ ok: boolean; scriptId?: string }> {
	const originPattern = normalizeOriginPattern(rawOrigin) ?? rawOrigin.trim();
	if (!originPattern) {
		return { ok: true };
	}
	if (!scriptingApi?.unregisterContentScripts) {
		return { ok: false };
	}

	const scriptId = buildDynamicScriptId(originPattern);
	try {
		await scriptingApi.unregisterContentScripts({ ids: [scriptId] });
		return { ok: true, scriptId };
	} catch {
		// Script may already be unregistered; treat as idempotent success.
		return { ok: true, scriptId };
	}
}

export async function syncCustomOriginContentScripts(
	permissionsApi: PermissionsApi | null = getDefaultPermissionsApi(),
	scriptingApi: ScriptingApi | null = getDefaultScriptingApi(),
): Promise<{ registered: string[]; unregistered: string[] }> {
	if (!permissionsApi?.getAll || !scriptingApi?.registerContentScripts) {
		return { registered: [], unregistered: [] };
	}

	const perms = await permissionsApi.getAll();
	const customOrigins = filterCustomGrantedOrigins(perms.origins ?? []);

	const desiredById = new Map<string, string>();
	for (const origin of customOrigins) {
		const normalized = normalizeOriginPattern(origin);
		if (!normalized) continue;
		desiredById.set(buildDynamicScriptId(normalized), normalized);
	}

	const existingScripts = scriptingApi.getRegisteredContentScripts
		? await scriptingApi.getRegisteredContentScripts()
		: [];
	const existingCustomIds = new Set(
		existingScripts
			.map((script) => script.id)
			.filter((id) => id.startsWith(DYNAMIC_SCRIPT_ID_PREFIX)),
	);

	const registered: string[] = [];
	const unregistered: string[] = [];

	for (const [scriptId, originPattern] of desiredById.entries()) {
		const res = await registerCustomOriginScript(originPattern, scriptingApi);
		if (res.ok && !res.skipped) {
			registered.push(scriptId);
		}
	}

	if (scriptingApi.unregisterContentScripts) {
		const staleIds = Array.from(existingCustomIds).filter((id) => !desiredById.has(id));
		if (staleIds.length > 0) {
			try {
				await scriptingApi.unregisterContentScripts({ ids: staleIds });
				unregistered.push(...staleIds);
			} catch {
				// Ignore errors if stale scripts were concurrently removed.
			}
		}
	}

	return { registered, unregistered };
}

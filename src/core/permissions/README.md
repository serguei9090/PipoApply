# `src/core/permissions`

## Overview

Single source of truth for built-in ATS portal origins, required AI provider host permissions, origin pattern normalization, and idempotent `chrome.scripting` registration of dynamic content scripts for user-granted custom career sites.

See also [../README.md](../README.md), [../../features/permissions/README.md](../../features/permissions/README.md), and [../../entrypoints/README.md](../../entrypoints/README.md).

## Interface

- `originRegistry.json` — static JSON registry declaring the 10 built-in ATS portals (`builtinAtsPortals`) and 6 required AI provider origins (`requiredAiOrigins`).
- `originRegistry.ts`
  - `BuiltinAtsPortalEntry`, `RequiredAiOriginEntry` — readonly TypeScript interfaces describing registry entries.
  - `BUILTIN_ATS_PORTALS`, `REQUIRED_AI_ORIGINS` — typed views over `originRegistry.json`.
  - `BUILTIN_ATS_HOSTS`, `BUILTIN_ATS_MATCH_PATTERNS`, `REQUIRED_AI_ORIGIN_PATTERNS` — derived hostnames and Chrome match patterns.
  - `MANIFEST_REQUIRED_HOST_PERMISSIONS` — combined list of all built-in ATS and required AI match patterns declared in the extension manifest.
  - `DYNAMIC_SCRIPT_ID_PREFIX` — `"pipoapply-custom-origin-"` prefix for managed dynamic content script IDs.
  - `isBuiltinAtsHostname`, `isBuiltinAtsUrl` — checks whether a hostname or URL matches one of the 10 built-in ATS portals (exact host or subdomain).
  - `normalizeOriginPattern` — normalizes an HTTP/HTTPS URL or match pattern to `<protocol>//<host>/*`, returning `null` for invalid or non-HTTP(S) inputs.
  - `isManifestDeclaredOrigin` — returns `true` if a pattern matches a manifest-declared ATS portal or required AI origin.
  - `filterCustomGrantedOrigins` — filters a granted origins list to deduplicated, non-manifest custom origins.
  - `buildDynamicScriptId` — derives a deterministic, prefixed script ID from an origin pattern.
- `dynamicScripts.ts`
  - `ScriptingApi`, `PermissionsApi` — minimal injectable Chrome API interfaces for unit testing.
  - `registerCustomOriginScript` — idempotently registers or updates a persistent `content.js` script for a custom origin.
  - `unregisterCustomOriginScript` — idempotently removes a registered custom-origin content script by derived ID.
  - `syncCustomOriginContentScripts` — reconciles all `DYNAMIC_SCRIPT_ID_PREFIX` content scripts against currently granted custom host permissions, registering missing scripts and unregistering stale ones.

## Invariants

- `originRegistry.json` defines 10 built-in ATS portals (Greenhouse, Lever, Ashby, Workday, iCIMS, SmartRecruiters, BambooHR, Taleo, Rippling, Workable) and 6 required AI origins (Google Gemini, OpenRouter, OpenAI, Anthropic, Ollama, LM Studio).
- `filterCustomGrantedOrigins` excludes all built-in ATS and required AI origins and deduplicates remaining custom origins case-insensitively.
- `registerCustomOriginScript` skips invalid and manifest-declared origins (`{ ok: true, skipped: true }`), registers `content.js` with `allFrames: true`, `runAt: "document_idle"`, and `persistAcrossSessions: true`, and falls back to `updateContentScripts` on registration races.
- `unregisterCustomOriginScript` treats already-unregistered scripts as idempotent success.
- `syncCustomOriginContentScripts` only touches scripts whose IDs start with `DYNAMIC_SCRIPT_ID_PREFIX` and returns empty arrays when `chrome.permissions` or `chrome.scripting` is unavailable.

## Side Effects

- Reads granted host permissions via `chrome.permissions.getAll` (or injected `PermissionsApi`).
- Queries, registers, updates, and unregisters persistent content scripts via `chrome.scripting` (`getRegisteredContentScripts`, `registerContentScripts`, `updateContentScripts`, `unregisterContentScripts`, or injected `ScriptingApi`).

## Verification

```bash
bun test
```

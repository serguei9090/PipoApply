# `src/core/permissions`

## Overview

Canonical origin registry and dynamic Chrome content-script registration for PipoApply. Centralizes built-in ATS host match patterns, required AI provider origins, and six Job Discovery API origins (`jobDiscoveryOrigins`) in `originRegistry.json`, and manages persistent `chrome.scripting` registrations for user-granted custom ATS sites.

## Interface

- `originRegistry.json` — Declarative JSON source of truth listing `builtinAtsPortals` (Greenhouse, Lever, Ashby, Workday, iCIMS, SmartRecruiters, BambooHR, Taleo, Rippling, Workable), `requiredAiOrigins` (Gemini, OpenRouter, OpenAI, Anthropic, Ollama, LM Studio), and `jobDiscoveryOrigins` (Greenhouse Boards API, Lever Postings API, Ashby Job Board API, Remotive Public API, Arbeitnow Public API, The Muse Public API). Also read by `scripts/compile-extension.js` when generating `dist/manifest.json`.
- `originRegistry.ts:BuiltinAtsPortalEntry`, `originRegistry.ts:RequiredAiOriginEntry` — Typed shapes for entries in `originRegistry.json`.
- `originRegistry.ts:BUILTIN_ATS_PORTALS`, `originRegistry.ts:REQUIRED_AI_ORIGINS`, `originRegistry.ts:JOB_DISCOVERY_ORIGINS`, `originRegistry.ts:BUILTIN_ATS_HOSTS`, `originRegistry.ts:BUILTIN_ATS_MATCH_PATTERNS`, `originRegistry.ts:REQUIRED_AI_ORIGIN_PATTERNS`, `originRegistry.ts:JOB_DISCOVERY_ORIGIN_PATTERNS`, `originRegistry.ts:MANIFEST_REQUIRED_HOST_PERMISSIONS`, `originRegistry.ts:DYNAMIC_SCRIPT_ID_PREFIX` — Derived constants and prefix (`"pipoapply-custom-origin-"`) for dynamic script IDs.
- `originRegistry.ts:isBuiltinAtsHostname`, `originRegistry.ts:isBuiltinAtsUrl`, `originRegistry.ts:normalizeOriginPattern`, `originRegistry.ts:isManifestDeclaredOrigin`, `originRegistry.ts:filterCustomGrantedOrigins`, `originRegistry.ts:buildDynamicScriptId` — Pure helpers for hostname matching, Chrome match-pattern normalization, filtering custom granted origins, and generating deterministic script IDs.
- `dynamicScripts.ts:ScriptingApi`, `dynamicScripts.ts:PermissionsApi` — Minimal injectable Chrome API interfaces for unit testing.
- `dynamicScripts.ts:registerCustomOriginScript(rawOrigin, scriptingApi?)`, `dynamicScripts.ts:unregisterCustomOriginScript(rawOrigin, scriptingApi?)`, `dynamicScripts.ts:syncCustomOriginContentScripts(permissionsApi?, scriptingApi?)` — Idempotent helpers to register, unregister, and reconcile persistent `dist/content.js` content-script registrations for custom granted origins.

## Invariants

- Built-in ATS portals (`builtinAtsPortals`), required AI provider origins (`requiredAiOrigins`), and Job Discovery API origins (`jobDiscoveryOrigins`) declared in `originRegistry.json` are merged into `MANIFEST_REQUIRED_HOST_PERMISSIONS` and are never duplicated as dynamic custom-origin scripts (`isManifestDeclaredOrigin` returns `true` and `registerCustomOriginScript` skips them).
- Only `http:` and `https:` origins are normalized by `normalizeOriginPattern`; invalid URLs or unsupported schemes return `null`.
- All Chrome API calls (`chrome.scripting`, `chrome.permissions`) degrade safely when APIs are unavailable and handle concurrent registration races idempotently.

## Side Effects

- `dynamicScripts.ts`: Queries `chrome.permissions.getAll` and registers, updates, or unregisters persistent content scripts via `chrome.scripting` (`persistAcrossSessions: true`, `allFrames: true`, `runAt: "document_idle"`).
- `originRegistry.ts` and `originRegistry.json`: Pure read-only data and functions with no side effects.

## Verification

```bash
bun test
```

import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { validateEgmDocs } from "../../scripts/check-egm-docs.js";

const validatorPath = path.resolve(import.meta.dirname, "../../scripts/check-egm-docs.js");

const tempDirs: string[] = [];

function createTempRepo(files: Record<string, string>): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pipoapply-egm-check-"));
	tempDirs.push(dir);
	for (const [relPath, content] of Object.entries(files)) {
		const fullPath = path.join(dir, relPath);
		fs.mkdirSync(path.dirname(fullPath), { recursive: true });
		fs.writeFileSync(fullPath, content, "utf8");
	}
	return dir;
}

function validEgmReadme(interfaceBody: string): string {
	return [
		"# Module",
		"",
		"## Overview",
		"Sample module.",
		"",
		"## Interface",
		interfaceBody,
		"",
		"## Invariants",
		"None.",
		"",
		"## Side Effects",
		"None.",
		"",
		"## Verification",
		"```bash",
		"bun test",
		"```",
		"",
	].join("\n");
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir && fs.existsSync(dir)) {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	}
});

describe("scripts/check-egm-docs.js", () => {
	test("passes on the real repository and CLI exits with code 0", () => {
		const repoRoot = path.resolve(import.meta.dirname, "../..");
		const result = validateEgmDocs(repoRoot);
		expect(result.checkedReadmes).toBeGreaterThan(0);
		expect(result.errors).toEqual([]);

		const cli = spawnSync(process.execPath, [validatorPath], {
			cwd: repoRoot,
			encoding: "utf8",
		});
		expect(cli.status).toBe(0);
		expect(cli.stdout).toContain("EGM documentation check passed");
	});

	test("passes on a valid fixture and ignores index.ts, main.tsx, test files, and code-block links", () => {
		const root = createTempRepo({
			"README.md": validEgmReadme(
				[
					"See [src](./src/README.md#overview) and [external](https://example.com).",
					"Inline code `[broken](./does-not-exist.md)` is ignored.",
					"```md",
					"[also-ignored](./missing.md)",
					"```",
				].join("\n"),
			),
			"src/README.md": validEgmReadme(
				"- `helper.ts`: exports `helperFn`, `HELPER_CONST`, `HelperClass`, `HelperType`, `HelperInterface`, `HelperEnum`, `helperLet`, `helperVar`.\n- `Widget.tsx`: exports `Widget`.",
			),
			"src/index.ts": "export * from './helper';\n",
			"src/main.tsx": "export const ignoredMain = true;\n",
			"src/helper.test.ts": "export const ignoredTestExport = true;\n",
			"src/helper.ts": [
				"// export const commentedOut = 1;",
				"/* export function blockCommented() {} */",
				"export async function helperFn() {}",
				"export const HELPER_CONST = 1;",
				"export let helperLet = 2;",
				"export var helperVar = 3;",
				"export class HelperClass {}",
				"export type HelperType = string;",
				"export interface HelperInterface { ok: boolean }",
				"export enum HelperEnum { A = 'a' }",
			].join("\n"),
			"src/Widget.tsx": "export function Widget() { return null; }\n",
			"scripts/README.md": validEgmReadme("- `tool.cjs` and `build.js`."),
			"scripts/tool.cjs": "module.exports = {};\n",
			"scripts/build.js": "console.log('ok');\n",
		});

		const result = validateEgmDocs(root);
		expect(result.checkedReadmes).toBe(3);
		expect(result.errors).toEqual([]);
	});

	test("reports missing required EGM headings", () => {
		const root = createTempRepo({
			"src/README.md": "# Src\n\n## Overview\nOnly overview.\n",
		});

		const result = validateEgmDocs(root);
		expect(result.errors).toEqual([
			'src/README.md: missing required EGM section heading "Interface"',
			'src/README.md: missing required EGM section heading "Invariants"',
			'src/README.md: missing required EGM section heading "Side Effects"',
			'src/README.md: missing required EGM section heading "Verification"',
		]);
	});

	test("reports broken relative Markdown links in root and EGM READMEs", () => {
		const root = createTempRepo({
			"README.md": validEgmReadme(
				"See [missing root link](./docs/missing.md) and [anchor](#section).",
			),
			"src/README.md": validEgmReadme("See [missing sibling](./nope.ts)."),
		});

		const result = validateEgmDocs(root);
		expect(result.errors).toEqual([
			'README.md: broken relative link "./docs/missing.md"',
			'src/README.md: broken relative link "./nope.ts"',
		]);
	});

	test("reports undocumented non-barrel files and exported symbols", () => {
		const root = createTempRepo({
			"src/README.md": validEgmReadme("- `documented.ts`: exports `knownFn`."),
			"src/documented.ts":
				"export function knownFn() {}\nexport const missingConst = 42;\nexport type MissingType = number;\n",
			"src/undocumented.ts": "export interface UndocumentedIface { id: string }\n",
			"scripts/README.md": validEgmReadme("- `present.cjs`."),
			"scripts/present.cjs": "module.exports = {};\n",
			"scripts/missing.cjs": "module.exports = {};\n",
		});

		const result = validateEgmDocs(root);
		expect(result.errors).toEqual([
			'src/README.md: missing exported symbol "missingConst" from "documented.ts"',
			'src/README.md: missing exported symbol "MissingType" from "documented.ts"',
			'src/README.md: missing non-barrel source file "undocumented.ts"',
			'src/README.md: missing exported symbol "UndocumentedIface" from "undocumented.ts"',
			'scripts/README.md: missing non-barrel source file "missing.cjs"',
		]);

		const cli = spawnSync(process.execPath, [validatorPath, root], {
			cwd: root,
			encoding: "utf8",
		});
		expect(cli.status).toBe(1);
		expect(cli.stderr).toContain("EGM documentation check failed with 5 issue(s):");
		expect(cli.stderr).toContain('src/README.md: missing non-barrel source file "undocumented.ts"');
	});

	test("reports undocumented directories under src/ and scripts/ and exits with code 1", () => {
		const root = createTempRepo({
			"src/README.md": validEgmReadme("- `sub/` — child subsystem."),
			"src/sub/nested/helper.ts": "export const x = 1;\n",
			"scripts/README.md": validEgmReadme("- `tools/` — helper scripts."),
			"scripts/tools/run.cjs": "module.exports = {};\n",
		});

		const result = validateEgmDocs(root);
		expect(result.errors).toEqual([
			"src/sub: missing required EGM README.md",
			"src/sub/nested: missing required EGM README.md",
			"scripts/tools: missing required EGM README.md",
		]);

		const cli = spawnSync(process.execPath, [validatorPath, root], {
			cwd: root,
			encoding: "utf8",
		});
		expect(cli.status).toBe(1);
		expect(cli.stderr).toContain("src/sub: missing required EGM README.md");
		expect(cli.stderr).toContain("src/sub/nested: missing required EGM README.md");
		expect(cli.stderr).toContain("scripts/tools: missing required EGM README.md");
	});

	test("reports missing direct child directory entries in parent READMEs", () => {
		const root = createTempRepo({
			"src/README.md": validEgmReadme(
				"- [known/README.md](./known/README.md) — documented child.\nProse mentions profile.eeo without indexing the child directory.",
			),
			"src/known/README.md": validEgmReadme("None."),
			"src/onboarding/README.md": validEgmReadme("None."),
			"src/profile/README.md": validEgmReadme("None."),
		});

		const result = validateEgmDocs(root);
		expect(result.errors).toEqual([
			'src/README.md: missing child directory "onboarding"',
			'src/README.md: missing child directory "profile"',
		]);
	});

	test("validates top-level EGM contract files without requiring recursive READMEs in tests/ or docs/", () => {
		const validRoot = createTempRepo({
			"README.md": validEgmReadme(
				"See [tests](./tests/README.md), [workflows](./.github/workflows/README.md), and [docs](./docs/README.md).",
			),
			"tests/README.md": validEgmReadme("- `sample.test.ts` and `sample.html`."),
			"tests/unit/sample.test.ts": "export const ok = true;\n",
			"tests/fixtures/sample.html": "<html></html>\n",
			".github/workflows/README.md": validEgmReadme("- `ci.yml`."),
			".github/workflows/ci.yml": "name: CI\n",
			"docs/README.md": validEgmReadme("- `DESIGN.md`."),
			"docs/designs/DESIGN.md": "# Design\n",
		});

		const validResult = validateEgmDocs(validRoot);
		expect(validResult.checkedReadmes).toBe(4);
		expect(validResult.errors).toEqual([]);

		const invalidRoot = createTempRepo({
			"README.md": "# Root\n\n## Overview\nMissing other headings.\n",
			"tests/README.md": validEgmReadme("Broken [link](./missing.ts)."),
			".github/workflows/README.md": validEgmReadme("Broken [workflow](./missing.yml)."),
			"docs/README.md": "# Docs\n\n## Overview\nOnly overview.\n",
		});

		const invalidResult = validateEgmDocs(invalidRoot);
		expect(invalidResult.errors).toEqual([
			'README.md: missing required EGM section heading "Interface"',
			'README.md: missing required EGM section heading "Invariants"',
			'README.md: missing required EGM section heading "Side Effects"',
			'README.md: missing required EGM section heading "Verification"',
			'tests/README.md: broken relative link "./missing.ts"',
			'.github/workflows/README.md: broken relative link "./missing.yml"',
			'docs/README.md: missing required EGM section heading "Interface"',
			'docs/README.md: missing required EGM section heading "Invariants"',
			'docs/README.md: missing required EGM section heading "Side Effects"',
			'docs/README.md: missing required EGM section heading "Verification"',
		]);

		const missingTopReadmeRoot = createTempRepo({
			"tests/unit/sample.test.ts": "export const ok = true;\n",
		});
		expect(validateEgmDocs(missingTopReadmeRoot).errors).toEqual([
			"tests: missing required EGM README.md",
		]);
	});

	test("requires sibling README coverage for .css and .json modules", () => {
		const root = createTempRepo({
			"src/README.md": validEgmReadme("- `styles/` and `permissions/`."),
			"src/styles/README.md": validEgmReadme("- `tokens.css`."),
			"src/styles/tokens.css": ":root { --color-brand: teal; }\n",
			"src/styles/overlay.css": ":host { display: block; }\n",
			"src/permissions/README.md": validEgmReadme("None."),
			"src/permissions/originRegistry.json": '{"builtinAtsPortals":[]}\n',
		});

		const result = validateEgmDocs(root);
		expect(result.errors).toEqual([
			'src/permissions/README.md: missing non-barrel source file "originRegistry.json"',
			'src/styles/README.md: missing non-barrel source file "overlay.css"',
		]);
	});

	test("detects stale sibling file references while ignoring fenced blocks, cross-directory paths, barrels, and tests", () => {
		const root = createTempRepo({
			"src/README.md": validEgmReadme(
				[
					"- `present.ts`: exports `presentFn`.",
					"- `styles.css` and `config.json`.",
					"- Stale refs: `deleted.ts`, `removed.css`, `old.json`, and duplicate `deleted.ts`.",
					"- Ignored cross-dir and URLs: `../other/missing.ts`, `sub/missing.ts`, `https://example.com/app.js`.",
					"- Ignored barrels and tests: `index.ts`, `main.tsx`, `deleted.test.ts`, `deleted.spec.tsx`.",
					"```ts",
					"// `inCodeBlock.ts` should be ignored",
					"```",
				].join("\n"),
			),
			"src/present.ts": "export function presentFn() {}\n",
			"src/styles.css": ":root {}\n",
			"src/config.json": "{}\n",
		});

		const result = validateEgmDocs(root);
		expect(result.errors).toEqual([
			'src/README.md: stale sibling file reference "deleted.ts"',
			'src/README.md: stale sibling file reference "removed.css"',
			'src/README.md: stale sibling file reference "old.json"',
		]);
	});

	test("enforces tests/ file coverage across unit, e2e (including helpers), and fixtures without recursive READMEs", () => {
		const validRoot = createTempRepo({
			"tests/README.md": validEgmReadme(
				[
					"- `alpha.test.ts`",
					"- `helpers/extensionFixture.ts`",
					"- `tier1.spec.ts`",
					"- `greenhouse.html`",
				].join("\n"),
			),
			"tests/unit/alpha.test.ts": "export const ok = true;\n",
			"tests/e2e/helpers/extensionFixture.ts": "export const helper = true;\n",
			"tests/e2e/tier1.spec.ts": "export const spec = true;\n",
			"tests/fixtures/greenhouse.html": "<html></html>\n",
		});

		const validResult = validateEgmDocs(validRoot);
		expect(validResult.checkedReadmes).toBe(1);
		expect(validResult.errors).toEqual([]);

		const missingRoot = createTempRepo({
			"tests/README.md": validEgmReadme("- `alpha.test.ts` and `other-beta.test.ts`."),
			"tests/unit/alpha.test.ts": "export const ok = true;\n",
			"tests/unit/other-beta.test.ts": "export const ok2 = true;\n",
			"tests/unit/beta.test.ts": "export const undocumented = true;\n",
			"tests/e2e/helpers/extensionFixture.ts": "export const helper = true;\n",
			"tests/e2e/tier1.spec.ts": "export const spec = true;\n",
			"tests/fixtures/ashby.html": "<html></html>\n",
		});

		const missingResult = validateEgmDocs(missingRoot);
		expect(missingResult.errors).toEqual([
			'tests/README.md: missing test or fixture file "unit/beta.test.ts"',
			'tests/README.md: missing test or fixture file "e2e/helpers/extensionFixture.ts"',
			'tests/README.md: missing test or fixture file "e2e/tier1.spec.ts"',
			'tests/README.md: missing test or fixture file "fixtures/ashby.html"',
		]);
	});

	test("detects stale backticked test and fixture filenames in tests/README.md while ignoring fenced blocks, config files, and routes", () => {
		const root = createTempRepo({
			"tests/README.md": validEgmReadme(
				[
					"- `present.test.ts`, `helpers/presentHelper.ts`, `tier1.spec.ts`, and `ashby.html`.",
					"- Stale refs: `deleted.test.ts`, `removed.spec.tsx`, `missing.html`, `helpers/oldHelper.ts`, `tests/unit/ghost.test.ts`.",
					"- Ignored non-test tokens: `playwright.config.ts`, `bunfig.toml`, `tests/e2e/**`, `/workday-login.html`, `dist/manifest.json`, `test-results/e2e-summary.json`.",
					"```bash",
					"bun test `inCodeBlock.test.ts`",
					"```",
				].join("\n"),
			),
			"tests/unit/present.test.ts": "export const ok = true;\n",
			"tests/e2e/helpers/presentHelper.ts": "export const helper = true;\n",
			"tests/e2e/tier1.spec.ts": "export const spec = true;\n",
			"tests/fixtures/ashby.html": "<html></html>\n",
		});

		const result = validateEgmDocs(root);
		expect(result.errors).toEqual([
			'tests/README.md: stale test or fixture file reference "deleted.test.ts"',
			'tests/README.md: stale test or fixture file reference "removed.spec.tsx"',
			'tests/README.md: stale test or fixture file reference "missing.html"',
			'tests/README.md: stale test or fixture file reference "helpers/oldHelper.ts"',
			'tests/README.md: stale test or fixture file reference "tests/unit/ghost.test.ts"',
		]);
	});

	test("CLI rejects unknown flags starting with '-' and extra positional arguments with exit code 1", () => {
		const repoRoot = path.resolve(import.meta.dirname, "../..");

		const longFlag = spawnSync(process.execPath, [validatorPath, "--invalid-flag"], {
			cwd: repoRoot,
			encoding: "utf8",
		});
		expect(longFlag.status).toBe(1);
		expect(longFlag.stderr).toContain("Unknown flag: --invalid-flag");

		const shortFlag = spawnSync(process.execPath, [validatorPath, "-x"], {
			cwd: repoRoot,
			encoding: "utf8",
		});
		expect(shortFlag.status).toBe(1);
		expect(shortFlag.stderr).toContain("Unknown flag: -x");

		const extraArg = spawnSync(process.execPath, [validatorPath, repoRoot, repoRoot], {
			cwd: repoRoot,
			encoding: "utf8",
		});
		expect(extraArg.status).toBe(1);
		expect(extraArg.stderr).toContain("Unexpected extra argument:");
	});
});

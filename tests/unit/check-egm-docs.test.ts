import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const validatorPath = path.resolve(import.meta.dirname, "../../scripts/check-egm-docs.cjs");
const { validateEgmDocs } = require(validatorPath) as {
	validateEgmDocs: (rootDir: string) => { checkedReadmes: number; errors: string[] };
};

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

describe("scripts/check-egm-docs.cjs", () => {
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
			"README.md": [
				"# Root",
				"See [src](./src/README.md#overview) and [external](https://example.com).",
				"Inline code `[broken](./does-not-exist.md)` is ignored.",
				"```md",
				"[also-ignored](./missing.md)",
				"```",
			].join("\n"),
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
		expect(result.checkedReadmes).toBe(2);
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
			"README.md": "See [missing root link](./docs/missing.md) and [anchor](#section).\n",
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
});

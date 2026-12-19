import fs from "node:fs";
import path from "node:path";

const REQUIRED_HEADINGS = ["Overview", "Interface", "Invariants", "Side Effects", "Verification"];
const EGM_ROOT_DIRS = ["src", "scripts"];
const TEST_COVERAGE_SUBDIRS = ["unit", "e2e", "fixtures"];
const TOP_LEVEL_EGM_READMES = [
	"README.md",
	"tests/README.md",
	".github/workflows/README.md",
	"docs/README.md",
];
const SOURCE_FILE_RE = /\.(ts|tsx|cjs|js|css|json)$/;
const SIBLING_FILE_TOKEN_RE = /^[A-Za-z0-9._-]+\.(?:ts|tsx|cjs|js|css|json)$/;
const TS_SOURCE_FILE_RE = /\.(ts|tsx)$/;
const TEST_FILE_RE = /\.(test|spec)\.(ts|tsx|js|cjs)$/;
const TEST_INDEXED_FILE_RE = /\.(?:ts|tsx|js|cjs|html)$/;
const TESTS_STALE_BARE_FILE_RE = /^[A-Za-z0-9._-]+(?:\.(?:test|spec)\.(?:ts|tsx|js|cjs)|\.html)$/;
const TESTS_PREFIXED_PATH_RE =
	/^(?:tests\/)?(?:unit|e2e|fixtures|helpers)\/[A-Za-z0-9._/-]+\.(?:ts|tsx|js|cjs|html)$/;
const EXCLUDED_BARREL_FILES = new Set(["index.ts", "main.tsx"]);
const EXPORT_DECLARATION_RE =
	/^export\s+(?:declare\s+)?(?:async\s+)?(?:function|const|let|var|class|type|interface|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/gm;

function toPosixPath(filePath) {
	return filePath.split(path.sep).join("/");
}

function escapeRegExp(value) {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripFencedCodeBlocks(markdown) {
	return markdown.replace(/^```[\s\S]*?^```/gm, "");
}

function stripInlineCode(markdown) {
	return markdown.replace(/`[^`\n]+`/g, "");
}

function stripTsComments(source) {
	return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

function findEgmDirectories(rootDir) {
	const results = [];

	function walk(currentDir) {
		if (!fs.existsSync(currentDir)) {
			return;
		}
		results.push(currentDir);
		const entries = fs.readdirSync(currentDir, { withFileTypes: true });
		entries.sort((a, b) => a.name.localeCompare(b.name));
		for (const entry of entries) {
			if (entry.isDirectory()) {
				walk(path.join(currentDir, entry.name));
			}
		}
	}

	for (const relDir of EGM_ROOT_DIRS) {
		walk(path.join(rootDir, relDir));
	}

	return results;
}

function findEgmReadmes(rootDir) {
	const results = [];
	for (const dirPath of findEgmDirectories(rootDir)) {
		const readmePath = path.join(dirPath, "README.md");
		if (fs.existsSync(readmePath) && fs.statSync(readmePath).isFile()) {
			results.push(readmePath);
		}
	}
	return results;
}

function extractHeadings(markdown) {
	const cleaned = stripFencedCodeBlocks(markdown);
	const headings = [];
	const headingRe = /^#{1,6}\s+(.+)$/gm;
	for (const match of cleaned.matchAll(headingRe)) {
		headings.push(match[1].trim());
	}
	return headings;
}

function extractRelativeLinks(markdown) {
	const cleaned = stripInlineCode(stripFencedCodeBlocks(markdown));
	const links = [];
	const linkRe = /\[[^\]]*\]\(([^)]+)\)/g;
	for (const match of cleaned.matchAll(linkRe)) {
		let rawTarget = match[1].trim();
		if (!rawTarget) {
			continue;
		}
		if (rawTarget.startsWith("<") && rawTarget.endsWith(">")) {
			rawTarget = rawTarget.slice(1, -1).trim();
		} else {
			rawTarget = rawTarget.split(/\s+/)[0];
		}
		if (!rawTarget || /^(?:[a-z][a-z0-9+.-]*:|#)/i.test(rawTarget)) {
			continue;
		}
		const targetPath = rawTarget.split("#")[0].split("?")[0];
		if (!targetPath) {
			continue;
		}
		links.push({ rawTarget, targetPath });
	}
	return links;
}

function extractExportedSymbols(source) {
	const cleaned = stripTsComments(source);
	const symbols = new Set();
	for (const match of cleaned.matchAll(EXPORT_DECLARATION_RE)) {
		symbols.add(match[1]);
	}
	return [...symbols];
}

function hasChildDirectoryReference(markdown, childName) {
	const cleaned = stripFencedCodeBlocks(markdown);
	const escaped = escapeRegExp(childName);
	const refRe = new RegExp(
		`(?:\`${escaped}/?(?:README\\.md)?\`|(?:^|[^A-Za-z0-9_.-])(?:\\./)?${escaped}/)`,
		"m",
	);
	return refRe.test(cleaned);
}

function extractBacktickedSiblingFiles(markdown) {
	const cleaned = stripFencedCodeBlocks(markdown);
	const files = new Set();
	const inlineCodeRe = /`([^`\n]+)`/g;
	for (const match of cleaned.matchAll(inlineCodeRe)) {
		const token = match[1].trim();
		if (!token || token.includes("/") || token.includes("\\") || /\s/.test(token)) {
			continue;
		}
		if (!SIBLING_FILE_TOKEN_RE.test(token)) {
			continue;
		}
		if (EXCLUDED_BARREL_FILES.has(token) || TEST_FILE_RE.test(token)) {
			continue;
		}
		files.add(token);
	}
	return [...files];
}

function extractBacktickedTestFiles(markdown) {
	const cleaned = stripFencedCodeBlocks(markdown);
	const files = new Set();
	const inlineCodeRe = /`([^`\n]+)`/g;
	for (const match of cleaned.matchAll(inlineCodeRe)) {
		const token = match[1].trim();
		if (!token || token.includes("\\") || /\s/.test(token) || token.includes("://")) {
			continue;
		}
		if (TESTS_STALE_BARE_FILE_RE.test(token) || TESTS_PREFIXED_PATH_RE.test(token)) {
			files.add(token);
		}
	}
	return [...files];
}

function hasFileTokenReference(cleanedMarkdown, filePathToken) {
	const escaped = escapeRegExp(filePathToken);
	const refRe = new RegExp(`(?<![A-Za-z0-9_.-])${escaped}(?![A-Za-z0-9_.-])`);
	return refRe.test(cleanedMarkdown);
}

function checkTestsCoverage(readmePath, content, rootDir, errors) {
	const relReadme = toPosixPath(path.relative(rootDir, readmePath));
	const testsDir = path.dirname(readmePath);
	const cleaned = stripFencedCodeBlocks(content);

	const indexedFiles = [];
	const existingRelFromTests = new Set();
	const existingRelFromSub = new Set();
	const existingBaseNames = new Set();

	for (const subDirName of TEST_COVERAGE_SUBDIRS) {
		const subDirPath = path.join(testsDir, subDirName);
		if (!fs.existsSync(subDirPath) || !fs.statSync(subDirPath).isDirectory()) {
			continue;
		}

		function walk(currentDir) {
			const entries = fs.readdirSync(currentDir, { withFileTypes: true });
			entries.sort((a, b) => a.name.localeCompare(b.name));
			for (const entry of entries) {
				const fullPath = path.join(currentDir, entry.name);
				if (entry.isDirectory()) {
					walk(fullPath);
					continue;
				}
				if (!entry.isFile() || !TEST_INDEXED_FILE_RE.test(entry.name)) {
					continue;
				}
				const relFromTests = toPosixPath(path.relative(testsDir, fullPath));
				const relFromSub = toPosixPath(path.relative(subDirPath, fullPath));
				indexedFiles.push({ relFromTests, relFromSub, baseName: entry.name });
				existingRelFromTests.add(relFromTests);
				existingRelFromSub.add(relFromSub);
				existingBaseNames.add(entry.name);
			}
		}

		walk(subDirPath);
	}

	for (const { relFromTests, relFromSub } of indexedFiles) {
		if (
			!hasFileTokenReference(cleaned, relFromTests) &&
			!hasFileTokenReference(cleaned, relFromSub)
		) {
			errors.push(`${relReadme}: missing test or fixture file "${relFromTests}"`);
		}
	}

	for (const referencedFile of extractBacktickedTestFiles(content)) {
		const normalized = referencedFile.startsWith("tests/")
			? referencedFile.slice("tests/".length)
			: referencedFile;
		const exists = normalized.includes("/")
			? existingRelFromTests.has(normalized) || existingRelFromSub.has(normalized)
			: existingBaseNames.has(normalized);
		if (!exists) {
			errors.push(`${relReadme}: stale test or fixture file reference "${referencedFile}"`);
		}
	}
}

function checkRequiredHeadings(readmePath, content, rootDir, errors) {
	const relReadme = toPosixPath(path.relative(rootDir, readmePath));
	const headings = extractHeadings(content);
	for (const requiredHeading of REQUIRED_HEADINGS) {
		const hasHeading = headings.some(
			(heading) => heading === requiredHeading || heading.startsWith(`${requiredHeading} `),
		);
		if (!hasHeading) {
			errors.push(`${relReadme}: missing required EGM section heading "${requiredHeading}"`);
		}
	}
}

function checkRelativeLinks(readmePath, content, rootDir, errors) {
	const relReadme = toPosixPath(path.relative(rootDir, readmePath));
	const readmeDir = path.dirname(readmePath);
	const links = extractRelativeLinks(content);

	for (const { rawTarget, targetPath } of links) {
		let decodedTarget = targetPath;
		try {
			decodedTarget = decodeURIComponent(targetPath);
		} catch {
			decodedTarget = targetPath;
		}
		const resolved = path.resolve(readmeDir, decodedTarget);
		if (!fs.existsSync(resolved)) {
			errors.push(`${relReadme}: broken relative link "${rawTarget}"`);
		}
	}
}

/**
 * @param {string} rootDir
 * @returns {{ checkedReadmes: number; errors: string[] }}
 */
function validateEgmDocs(rootDir) {
	const errors = [];
	let checkedReadmes = 0;

	// 1. Top-level EGM contract files (headings + relative Markdown links, plus tests/ coverage)
	for (const relTopReadme of TOP_LEVEL_EGM_READMES) {
		const readmePath = path.join(rootDir, relTopReadme);
		if (fs.existsSync(readmePath) && fs.statSync(readmePath).isFile()) {
			const content = fs.readFileSync(readmePath, "utf8");
			checkedReadmes += 1;
			checkRequiredHeadings(readmePath, content, rootDir, errors);
			checkRelativeLinks(readmePath, content, rootDir, errors);
			if (relTopReadme === "tests/README.md") {
				checkTestsCoverage(readmePath, content, rootDir, errors);
			}
		} else if (relTopReadme !== "README.md") {
			const parentDir = path.dirname(readmePath);
			if (fs.existsSync(parentDir) && fs.statSync(parentDir).isDirectory()) {
				const relDir = toPosixPath(path.relative(rootDir, parentDir));
				errors.push(`${relDir}: missing required EGM README.md`);
			}
		}
	}

	// 2. Recursive directory coverage under src/ and scripts/
	const egmDirs = findEgmDirectories(rootDir);
	for (const dirPath of egmDirs) {
		const relDir = toPosixPath(path.relative(rootDir, dirPath));
		const readmePath = path.join(dirPath, "README.md");

		if (!fs.existsSync(readmePath) || !fs.statSync(readmePath).isFile()) {
			errors.push(`${relDir}: missing required EGM README.md`);
			continue;
		}

		const relReadme = toPosixPath(path.relative(rootDir, readmePath));
		const content = fs.readFileSync(readmePath, "utf8");
		checkedReadmes += 1;

		// 2a. Required EGM v0.2.0 headings
		checkRequiredHeadings(readmePath, content, rootDir, errors);

		// 2b. Relative Markdown links
		checkRelativeLinks(readmePath, content, rootDir, errors);

		const dirEntries = fs.readdirSync(dirPath, { withFileTypes: true });
		dirEntries.sort((a, b) => a.name.localeCompare(b.name));

		// 2c. Direct child directory indexing
		for (const entry of dirEntries) {
			if (!entry.isDirectory()) {
				continue;
			}
			if (!hasChildDirectoryReference(content, entry.name)) {
				errors.push(`${relReadme}: missing child directory "${entry.name}"`);
			}
		}

		// 2d. Sibling non-barrel source/asset files & exported symbols
		const siblingFiles = new Set();
		for (const entry of dirEntries) {
			if (!entry.isFile()) {
				continue;
			}
			const fileName = entry.name;
			siblingFiles.add(fileName);

			if (
				!SOURCE_FILE_RE.test(fileName) ||
				EXCLUDED_BARREL_FILES.has(fileName) ||
				TEST_FILE_RE.test(fileName)
			) {
				continue;
			}

			if (!content.includes(fileName)) {
				errors.push(`${relReadme}: missing non-barrel source file "${fileName}"`);
			}

			if (TS_SOURCE_FILE_RE.test(fileName)) {
				const sourceContent = fs.readFileSync(path.join(dirPath, fileName), "utf8");
				const symbols = extractExportedSymbols(sourceContent);
				for (const symbol of symbols) {
					const symbolRe = new RegExp(`\\b${escapeRegExp(symbol)}\\b`);
					if (!symbolRe.test(content)) {
						errors.push(`${relReadme}: missing exported symbol "${symbol}" from "${fileName}"`);
					}
				}
			}
		}

		// 2e. Stale sibling file references
		for (const referencedFile of extractBacktickedSiblingFiles(content)) {
			if (!siblingFiles.has(referencedFile)) {
				errors.push(`${relReadme}: stale sibling file reference "${referencedFile}"`);
			}
		}
	}

	return {
		checkedReadmes,
		errors,
	};
}

function main() {
	const args = process.argv.slice(2);
	const positionalArgs = [];
	for (const arg of args) {
		if (arg.startsWith("-")) {
			console.error(`Unknown flag: ${arg}`);
			console.error("Usage: node scripts/check-egm-docs.js [rootDir]");
			process.exit(1);
		}
		positionalArgs.push(arg);
	}
	if (positionalArgs.length > 1) {
		console.error(`Unexpected extra argument: ${positionalArgs[1]}`);
		console.error("Usage: node scripts/check-egm-docs.js [rootDir]");
		process.exit(1);
	}

	const rootDir = positionalArgs[0]
		? path.resolve(positionalArgs[0])
		: path.resolve(import.meta.dirname, "..");
	const { checkedReadmes, errors } = validateEgmDocs(rootDir);

	if (errors.length > 0) {
		console.error(`EGM documentation check failed with ${errors.length} issue(s):`);
		for (const error of errors) {
			console.error(`  - ${error}`);
		}
		process.exit(1);
	}

	console.log(`EGM documentation check passed (${checkedReadmes} EGM README files verified).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
	main();
}

export {
	REQUIRED_HEADINGS,
	TEST_COVERAGE_SUBDIRS,
	TOP_LEVEL_EGM_READMES,
	extractBacktickedSiblingFiles,
	extractBacktickedTestFiles,
	extractExportedSymbols,
	extractHeadings,
	extractRelativeLinks,
	findEgmDirectories,
	findEgmReadmes,
	hasChildDirectoryReference,
	validateEgmDocs,
};

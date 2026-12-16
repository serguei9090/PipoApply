"use strict";

const fs = require("node:fs");
const path = require("node:path");

const REQUIRED_HEADINGS = ["Overview", "Interface", "Invariants", "Side Effects", "Verification"];
const EGM_ROOT_DIRS = ["src", "scripts"];
const SOURCE_FILE_RE = /\.(ts|tsx|cjs|js)$/;
const TS_SOURCE_FILE_RE = /\.(ts|tsx)$/;
const TEST_FILE_RE = /\.(test|spec)\.(ts|tsx|js|cjs)$/;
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

function findEgmReadmes(rootDir) {
	const results = [];

	function walk(currentDir) {
		if (!fs.existsSync(currentDir)) {
			return;
		}
		const entries = fs.readdirSync(currentDir, { withFileTypes: true });
		entries.sort((a, b) => a.name.localeCompare(b.name));
		for (const entry of entries) {
			const fullPath = path.join(currentDir, entry.name);
			if (entry.isDirectory()) {
				walk(fullPath);
			} else if (entry.isFile() && entry.name === "README.md") {
				results.push(fullPath);
			}
		}
	}

	for (const relDir of EGM_ROOT_DIRS) {
		walk(path.join(rootDir, relDir));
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

function validateEgmDocs(rootDir) {
	const errors = [];
	const rootReadmePath = path.join(rootDir, "README.md");

	if (fs.existsSync(rootReadmePath)) {
		const rootContent = fs.readFileSync(rootReadmePath, "utf8");
		checkRelativeLinks(rootReadmePath, rootContent, rootDir, errors);
	}

	const egmReadmes = findEgmReadmes(rootDir);
	for (const readmePath of egmReadmes) {
		const relReadme = toPosixPath(path.relative(rootDir, readmePath));
		const dirPath = path.dirname(readmePath);
		const content = fs.readFileSync(readmePath, "utf8");

		// 1. Required EGM v0.2.0 headings
		const headings = extractHeadings(content);
		for (const requiredHeading of REQUIRED_HEADINGS) {
			const hasHeading = headings.some(
				(heading) => heading === requiredHeading || heading.startsWith(`${requiredHeading} `),
			);
			if (!hasHeading) {
				errors.push(`${relReadme}: missing required EGM section heading "${requiredHeading}"`);
			}
		}

		// 2. Relative Markdown links
		checkRelativeLinks(readmePath, content, rootDir, errors);

		// 3. Sibling non-barrel source files & exported symbols
		const dirEntries = fs.readdirSync(dirPath, { withFileTypes: true });
		dirEntries.sort((a, b) => a.name.localeCompare(b.name));

		for (const entry of dirEntries) {
			if (!entry.isFile()) {
				continue;
			}
			const fileName = entry.name;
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
	}

	return {
		checkedReadmes: egmReadmes.length,
		errors,
	};
}

function main() {
	const rootDir = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(__dirname, "..");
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

if (require.main === module) {
	main();
}

module.exports = {
	REQUIRED_HEADINGS,
	extractExportedSymbols,
	extractHeadings,
	extractRelativeLinks,
	findEgmReadmes,
	validateEgmDocs,
};

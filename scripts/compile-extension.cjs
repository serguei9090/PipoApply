const { execSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const rootDir = path.resolve(__dirname, "..");
const distDir = path.resolve(rootDir, "dist");

console.log("Starting PipoApply MV3 extension build...");

try {
	execSync("bun run build", { cwd: rootDir, stdio: "inherit" });

	const requiredArtifacts = [
		"background.js",
		"content.js",
		"pdf.worker.min.mjs",
		"sidepanel.html",
		"dashboard.html",
	];
	for (const artifact of requiredArtifacts) {
		const fullPath = path.join(distDir, artifact);
		if (!fs.existsSync(fullPath)) {
			throw new Error(`Missing required build artifact: dist/${artifact}`);
		}
	}

	const pkg = require("../package.json");
	const manifest = {
		manifest_version: 3,
		name: "PipoApply",
		version: pkg.version || "0.1.0",
		description:
			"Local-first job application autofill, multi-resume vault, and application history tracker.",
		action: {},
		side_panel: {
			default_path: "sidepanel.html",
		},
		commands: {
			"fill-page": {
				suggested_key: {
					default: "Alt+Shift+F",
					mac: "Alt+Shift+F",
				},
				description: "Autofill the current job application form",
			},
			"toggle-sidepanel": {
				suggested_key: {
					default: "Alt+Shift+P",
					mac: "Alt+Shift+P",
				},
				description: "Open or toggle the PipoApply Side Panel",
			},
		},
		background: {
			service_worker: "background.js",
		},
		permissions: [
			"storage",
			"unlimitedStorage",
			"sidePanel",
			"tabs",
			"tabGroups",
			"alarms",
			"scripting",
		],
		host_permissions: [
			"*://*.greenhouse.io/*",
			"*://*.lever.co/*",
			"*://*.ashbyhq.com/*",
			"*://*.myworkdayjobs.com/*",
			"https://generativelanguage.googleapis.com/*",
			"https://openrouter.ai/*",
			"https://api.openai.com/*",
			"https://api.anthropic.com/*",
			"http://localhost:11434/*",
			"http://localhost:1234/*",
		],
		optional_host_permissions: ["https://*/*"],
		content_scripts: [
			{
				matches: [
					"*://*.greenhouse.io/*",
					"*://*.lever.co/*",
					"*://*.ashbyhq.com/*",
					"*://*.myworkdayjobs.com/*",
				],
				js: ["content.js"],
				all_frames: true,
				run_at: "document_idle",
			},
		],
		web_accessible_resources: [
			{
				resources: ["pdf.worker.min.mjs"],
				matches: ["<all_urls>"],
			},
		],
	};

	fs.writeFileSync(
		path.join(distDir, "manifest.json"),
		`${JSON.stringify(manifest, null, 2)}\n`,
		"utf-8",
	);
	console.log("PipoApply MV3 extension compiled cleanly to dist/.");
} catch (error) {
	console.error("Extension compilation failed:", error.message);
	process.exit(1);
}

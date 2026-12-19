import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const rootDir = path.resolve(import.meta.dirname, "..");
const distDir = path.resolve(rootDir, "dist");

console.log("Starting PipoApply MV3 extension build...");

try {
	execSync("bun run build", { cwd: rootDir, stdio: "inherit" });

	const requiredArtifacts = [
		"background.js",
		"content.js",
		"pdf.worker.min.mjs",
		"theme-init.js",
		"sidepanel.html",
		"dashboard.html",
	];
	for (const artifact of requiredArtifacts) {
		const fullPath = path.join(distDir, artifact);
		if (!fs.existsSync(fullPath)) {
			throw new Error(`Missing required build artifact: dist/${artifact}`);
		}
	}

	const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf-8"));
	const originRegistry = JSON.parse(
		fs.readFileSync(path.join(rootDir, "src/core/permissions/originRegistry.json"), "utf-8"),
	);
	const builtinAtsPatterns = originRegistry.builtinAtsPortals.flatMap((portal) => portal.patterns);
	const requiredAiPatterns = originRegistry.requiredAiOrigins.map((origin) => origin.pattern);
	const jobDiscoveryPatterns = (originRegistry.jobDiscoveryOrigins ?? []).map(
		(origin) => origin.pattern,
	);
	const enableE2eLocalhost = process.env.PIPO_E2E_LOCALHOST === "1";
	const e2eLocalhostPatterns = enableE2eLocalhost ? ["http://127.0.0.1/*"] : [];
	if (enableE2eLocalhost) {
		console.log("PIPO_E2E_LOCALHOST=1 enabled: adding http://127.0.0.1/* for Tier 1 E2E.");
	}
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
			...builtinAtsPatterns,
			...requiredAiPatterns,
			...jobDiscoveryPatterns,
			...e2eLocalhostPatterns,
		],
		optional_host_permissions: ["https://*/*"],
		content_scripts: [
			{
				matches: [...builtinAtsPatterns, ...e2eLocalhostPatterns],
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

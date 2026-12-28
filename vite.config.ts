import fs from "node:fs";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import * as esbuild from "esbuild";
import { type Plugin, defineConfig } from "vite";

const outDirName =
	process.env.PIPO_OUT_DIR || (process.env.PIPO_E2E_LOCALHOST === "1" ? "dist-e2e" : "dist");

export interface Mv3EsbuildConfigOptions {
	outDir?: string;
	debug?: boolean;
}

export interface Mv3EsbuildConfigs {
	background: esbuild.BuildOptions;
	content: esbuild.BuildOptions;
}

export function getMv3EsbuildConfigs(options: Mv3EsbuildConfigOptions = {}): Mv3EsbuildConfigs {
	const resolvedOutDir = options.outDir ?? outDirName;
	const distDir = path.isAbsolute(resolvedOutDir)
		? resolvedOutDir
		: path.resolve(import.meta.dirname, resolvedOutDir);
	const isDebug = options.debug ?? process.env.PIPO_MV3_DEBUG === "1";
	const sharedOptions: esbuild.BuildOptions = {
		bundle: true,
		format: "iife",
		target: "chrome120",
		minify: !isDebug,
		define: {
			"process.env.NODE_ENV": isDebug ? '"development"' : '"production"',
		},
	};

	return {
		background: {
			...sharedOptions,
			entryPoints: [path.resolve(import.meta.dirname, "src/entrypoints/background.ts")],
			outfile: path.join(distDir, "background.js"),
		},
		content: {
			...sharedOptions,
			entryPoints: [path.resolve(import.meta.dirname, "src/entrypoints/content.ts")],
			outfile: path.join(distDir, "content.js"),
			loader: { ".css": "text" },
		},
	};
}

function mv3ExtensionPlugin(): Plugin {
	let viteMode = "production";

	return {
		name: "pipoapply-mv3-bundle",
		apply: "build",
		configResolved(config) {
			viteMode = config.mode;
		},
		async closeBundle() {
			const distDir = path.resolve(import.meta.dirname, outDirName);
			const isDebug = process.env.PIPO_MV3_DEBUG === "1" || viteMode === "development";
			const configs = getMv3EsbuildConfigs({ outDir: distDir, debug: isDebug });

			await esbuild.build(configs.background);
			this.info(`bundled ${outDirName}/background.js`);

			await esbuild.build(configs.content);
			this.info(`bundled ${outDirName}/content.js`);

			const pdfWorkerSrc = path.resolve(
				import.meta.dirname,
				"node_modules/pdfjs-dist/build/pdf.worker.min.mjs",
			);
			const pdfWorkerDest = path.join(distDir, "pdf.worker.min.mjs");
			if (!fs.existsSync(pdfWorkerSrc)) {
				throw new Error(`pdf.worker.min.mjs not found at ${pdfWorkerSrc}`);
			}
			fs.copyFileSync(pdfWorkerSrc, pdfWorkerDest);
			this.info(`copied ${outDirName}/pdf.worker.min.mjs`);
		},
	};
}

export default defineConfig({
	plugins: [react(), tailwindcss(), mv3ExtensionPlugin()],
	resolve: {
		alias: {
			"@": path.resolve(import.meta.dirname, "src"),
		},
	},
	build: {
		outDir: outDirName,
		emptyOutDir: true,
		rollupOptions: {
			input: {
				sidepanel: path.resolve(import.meta.dirname, "sidepanel.html"),
				dashboard: path.resolve(import.meta.dirname, "dashboard.html"),
			},
		},
	},
});

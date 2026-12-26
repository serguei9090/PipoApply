import fs from "node:fs";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import * as esbuild from "esbuild";
import { type Plugin, defineConfig } from "vite";

const outDirName =
	process.env.PIPO_OUT_DIR || (process.env.PIPO_E2E_LOCALHOST === "1" ? "dist-e2e" : "dist");

function mv3ExtensionPlugin(): Plugin {
	return {
		name: "pipoapply-mv3-bundle",
		apply: "build",
		async closeBundle() {
			const distDir = path.resolve(import.meta.dirname, outDirName);

			await esbuild.build({
				entryPoints: [path.resolve(import.meta.dirname, "src/entrypoints/background.ts")],
				outfile: path.join(distDir, "background.js"),
				bundle: true,
				format: "iife",
				target: "chrome120",
				minify: false,
			});
			this.info(`bundled ${outDirName}/background.js`);

			await esbuild.build({
				entryPoints: [path.resolve(import.meta.dirname, "src/entrypoints/content.ts")],
				outfile: path.join(distDir, "content.js"),
				bundle: true,
				format: "iife",
				target: "chrome120",
				loader: { ".css": "text" },
				minify: false,
			});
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

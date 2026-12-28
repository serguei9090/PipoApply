import { describe, expect, test } from "bun:test";
import * as esbuild from "esbuild";
import { getMv3EsbuildConfigs } from "../../vite.config";

const MAX_CONTENT_BUNDLE_BYTES = 640 * 1024;
const MAX_BACKGROUND_BUNDLE_BYTES = 220 * 1024;

const FORBIDDEN_BACKGROUND_ENGINE_MODULES = [
	"src/core/engine/index.ts",
	"src/core/engine/humanFiller.ts",
	"src/core/engine/domDistiller.ts",
	"src/core/engine/comboboxFiller.ts",
	"src/core/engine/domUtils.ts",
	"src/core/engine/autoSaveAnswers.ts",
	"src/core/engine/dictionaryMatcher.ts",
	"src/core/engine/adapters/adapterUtils.ts",
	"src/core/engine/adapters/generic.ts",
];

const FORBIDDEN_CONTENT_DEV_MODULES = [
	"react-dom-client.development.js",
	"react.development.js",
	"react-jsx-runtime.development.js",
];

describe("MV3 bundle production configuration and purity", () => {
	test("defaults MV3 esbuild configs to minified production iife chrome120 bundles", () => {
		const configs = getMv3EsbuildConfigs({ debug: false });

		for (const bundleConfig of [configs.background, configs.content]) {
			expect(bundleConfig.bundle).toBe(true);
			expect(bundleConfig.format).toBe("iife");
			expect(bundleConfig.target).toBe("chrome120");
			expect(bundleConfig.minify).toBe(true);
			expect(bundleConfig.define?.["process.env.NODE_ENV"]).toBe('"production"');
		}
		expect(configs.content.loader).toEqual({ ".css": "text" });
	});

	test("supports opting into unminified development bundles for local debugging", () => {
		const configs = getMv3EsbuildConfigs({ debug: true });

		for (const bundleConfig of [configs.background, configs.content]) {
			expect(bundleConfig.minify).toBe(false);
			expect(bundleConfig.define?.["process.env.NODE_ENV"]).toBe('"development"');
		}
	});

	test("content.js excludes React development modules and stays within 640 KB", async () => {
		const { content } = getMv3EsbuildConfigs({ debug: false });
		const result = await esbuild.build({
			...content,
			write: false,
			metafile: true,
		});

		const outputFile = result.outputFiles?.[0];
		expect(outputFile).toBeDefined();
		expect(outputFile?.contents.byteLength ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(
			MAX_CONTENT_BUNDLE_BYTES,
		);

		const inputPaths = Object.keys(result.metafile?.inputs ?? {}).map((p) => p.replace(/\\/g, "/"));
		for (const forbidden of FORBIDDEN_CONTENT_DEV_MODULES) {
			const matches = inputPaths.filter((p) => p.includes(forbidden));
			expect(matches).toEqual([]);
		}
	});

	test("background.js excludes browser DOM engine modules and stays within 220 KB", async () => {
		const { background } = getMv3EsbuildConfigs({ debug: false });
		const result = await esbuild.build({
			...background,
			write: false,
			metafile: true,
		});

		const outputFile = result.outputFiles?.[0];
		expect(outputFile).toBeDefined();
		expect(outputFile?.contents.byteLength ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(
			MAX_BACKGROUND_BUNDLE_BYTES,
		);

		const inputPaths = Object.keys(result.metafile?.inputs ?? {}).map((p) => p.replace(/\\/g, "/"));
		for (const forbidden of FORBIDDEN_BACKGROUND_ENGINE_MODULES) {
			const matches = inputPaths.filter((p) => p.endsWith(forbidden));
			expect(matches).toEqual([]);
		}
	});
});

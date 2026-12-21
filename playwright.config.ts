import { defineConfig } from "@playwright/test";

export default defineConfig({
	testDir: "./tests/e2e",
	timeout: 60_000,
	expect: {
		timeout: 15_000,
	},
	fullyParallel: false,
	workers: 1,
	retries: process.env.CI ? 1 : 0,
	reporter: [["list"], ["html", { outputFolder: "playwright-report", open: "never" }]],
	outputDir: "test-results/artifacts",
	use: {
		headless: false,
		viewport: { width: 1280, height: 840 },
		screenshot: "only-on-failure",
		trace: "on-first-retry",
	},
});

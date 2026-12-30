import path from "node:path";
import { expect, test } from "@playwright/test";
import { launchExtensionContext, loadE2eEnv, seedMockProfile } from "./helpers/extensionFixture";

const TIER1_EXTENSION_DIR = process.env.PIPO_E2E_DIST_DIR ?? "dist-e2e";
const MIN_TARGET_SIZE_PX = 24;
const SCREENSHOT_DIR = process.env.PIPO_A11Y_SCREENSHOT_DIR;

test.describe("WCAG 2.2 Target Size (SC 2.5.8) & Text Resize (SC 1.4.4)", () => {
	test("Job Discovery checkboxes, DataTable sort headers, AI Refresh models button, and 200% zoom form controls", async () => {
		const env = loadE2eEnv();
		const { context, extensionId, cleanup } = await launchExtensionContext({
			extensionDir: TIER1_EXTENSION_DIR,
		});
		try {
			await seedMockProfile(context, extensionId, env.email);

			const page = await context.newPage();
			await page.goto(`chrome-extension://${extensionId}/dashboard.html`, {
				waitUntil: "domcontentloaded",
			});

			// Seed Job Discovery cache and Application History entries in chrome.storage.local
			await page.evaluate(async () => {
				const now = new Date().toISOString();
				await chrome.storage.local.set({
					aggregatorCache: {
						jobs: [
							{
								jobKey: "https://boards.greenhouse.io/acme/jobs/101",
								source: "greenhouse",
								title: "Senior Data Analyst",
								company: "Acme Corp",
								location: "Boston, MA",
								remote: true,
								url: "https://boards.greenhouse.io/acme/jobs/101",
								snippet: "SQL, Python, dbt, and Snowflake analytics.",
								postedAt: now,
								fetchedAt: now,
								matchScore: 88,
								matchedKeywords: ["SQL", "Python", "dbt", "Snowflake"],
								missingKeywords: [],
								atsPlatform: "greenhouse",
							},
							{
								jobKey: "https://jobs.lever.co/euro/202",
								source: "lever",
								title: "BI Engineer",
								company: "EuroTech",
								location: "Berlin, Germany",
								remote: false,
								url: "https://jobs.lever.co/euro/202",
								snippet: "Looker and SQL.",
								postedAt: now,
								fetchedAt: now,
								matchScore: 65,
								matchedKeywords: ["SQL", "Looker"],
								missingKeywords: [],
								atsPlatform: "lever",
							},
						],
						sourceMeta: {},
						updatedAt: now,
					},
					history: {
						schemaVersion: 2,
						entries: [
							{
								id: "hist-1",
								canonicalUrl: "https://boards.greenhouse.io/histco/jobs/901",
								rawUrl: "https://boards.greenhouse.io/histco/jobs/901",
								jobKey: "https://boards.greenhouse.io/histco/jobs/901",
								company: "History Corp",
								role: "Staff Frontend Engineer",
								atsPlatform: "greenhouse",
								status: "saved",
								createdAt: now,
								updatedAt: now,
								notes: "",
							},
							{
								id: "hist-2",
								canonicalUrl: "https://jobs.lever.co/histco/902",
								rawUrl: "https://jobs.lever.co/histco/902",
								jobKey: "https://jobs.lever.co/histco/902",
								company: "Beta Systems",
								role: "Analytics Engineer",
								atsPlatform: "lever",
								status: "submitted",
								createdAt: now,
								updatedAt: now,
								notes: "",
							},
						],
					},
				});
			});

			// Reload so DashboardApp reads seeded history and aggregator cache cleanly
			await page.reload({ waitUntil: "domcontentloaded" });

			// 1. Job Discovery: checkbox hit area >= 24x24px & outer-edge click toggles without activating card button
			await page.getByRole("button", { name: "Job Discovery" }).click();
			const secondCardButton = page.getByRole("button", { name: "BI Engineer", exact: true });
			await expect(secondCardButton).toBeVisible();
			await expect(secondCardButton).not.toHaveAttribute("aria-current", "true");

			const jobCheckbox = page.getByRole("checkbox", { name: "Select BI Engineer" });
			await expect(jobCheckbox).toBeVisible();
			const checkboxLabel = jobCheckbox.locator("xpath=ancestor::label[1]");
			const checkboxBox = await checkboxLabel.boundingBox();
			expect(checkboxBox).not.toBeNull();
			expect(checkboxBox?.width ?? 0).toBeGreaterThanOrEqual(MIN_TARGET_SIZE_PX);
			expect(checkboxBox?.height ?? 0).toBeGreaterThanOrEqual(MIN_TARGET_SIZE_PX);

			// Click the outer edge (2px inside top-left corner of the 24x24px wrapper)
			if (checkboxBox) {
				await page.mouse.click(checkboxBox.x + 2, checkboxBox.y + 2);
			}
			await expect(jobCheckbox).toBeChecked();
			await expect(secondCardButton).not.toHaveAttribute("aria-current", "true");
			if (SCREENSHOT_DIR) {
				await page.screenshot({ path: path.join(SCREENSHOT_DIR, "a11y-job-discovery.png") });
			}

			// 2. History DataTable: sortable header buttons >= 24x24px
			await page.getByRole("button", { name: "History" }).click();
			const sortButtons = page.locator("table thead th button");
			await expect(sortButtons.first()).toBeVisible();
			const sortCount = await sortButtons.count();
			expect(sortCount).toBeGreaterThan(0);
			for (let i = 0; i < sortCount; i += 1) {
				const box = await sortButtons.nth(i).boundingBox();
				expect(box).not.toBeNull();
				expect(box?.width ?? 0).toBeGreaterThanOrEqual(MIN_TARGET_SIZE_PX);
				expect(box?.height ?? 0).toBeGreaterThanOrEqual(MIN_TARGET_SIZE_PX);
			}
			if (SCREENSHOT_DIR) {
				await page.screenshot({ path: path.join(SCREENSHOT_DIR, "a11y-history-table.png") });
			}

			// 3. AI Providers: Refresh models button >= 24x24px
			await page.getByRole("button", { name: "AI Providers" }).click();
			// Select a provider tab that shows the Model Input with Refresh models accessory
			const geminiTab = page.getByRole("tab", { name: /Gemini/i });
			if ((await geminiTab.count()) > 0) {
				await geminiTab.first().click();
			}
			const refreshModelsBtn = page.getByRole("button", { name: "Refresh models", exact: true });
			await expect(refreshModelsBtn).toBeVisible();
			const refreshBox = await refreshModelsBtn.boundingBox();
			expect(refreshBox).not.toBeNull();
			expect(refreshBox?.width ?? 0).toBeGreaterThanOrEqual(MIN_TARGET_SIZE_PX);
			expect(refreshBox?.height ?? 0).toBeGreaterThanOrEqual(MIN_TARGET_SIZE_PX);
			if (SCREENSHOT_DIR) {
				await page.screenshot({ path: path.join(SCREENSHOT_DIR, "a11y-ai-providers.png") });
			}

			// 4. Profile: shared Input and Select grow vertically at 200% font size without clipping
			await page.getByRole("button", { name: "Profile" }).click();
			const textInput = page.locator('main input[type="text"], main input:not([type])').first();
			const selectControl = page.locator("main select").first();
			await expect(textInput).toBeVisible();
			await expect(selectControl).toBeVisible();

			const baseInputBox = await textInput.boundingBox();
			const baseSelectBox = await selectControl.boundingBox();
			expect(baseInputBox).not.toBeNull();
			expect(baseSelectBox).not.toBeNull();

			// Simulate 200% browser text zoom by scaling root font-size to 200%
			await page.evaluate(() => {
				document.documentElement.style.fontSize = "200%";
			});

			const zoomedInputBox = await textInput.boundingBox();
			const zoomedSelectBox = await selectControl.boundingBox();
			expect(zoomedInputBox).not.toBeNull();
			expect(zoomedSelectBox).not.toBeNull();

			expect(zoomedInputBox?.height ?? 0).toBeGreaterThan(baseInputBox?.height ?? 0);
			expect(zoomedSelectBox?.height ?? 0).toBeGreaterThan(baseSelectBox?.height ?? 0);

			// Verify input content is not vertically clipped at 200% text size
			const inputClipping = await textInput.evaluate((el) => {
				const input = el as HTMLInputElement;
				return {
					clientHeight: input.clientHeight,
					scrollHeight: input.scrollHeight,
				};
			});
			expect(inputClipping.scrollHeight).toBeLessThanOrEqual(inputClipping.clientHeight + 2);
			if (SCREENSHOT_DIR) {
				await page.screenshot({ path: path.join(SCREENSHOT_DIR, "a11y-profile-200pct-zoom.png") });
			}
		} finally {
			await cleanup();
		}
	});
});

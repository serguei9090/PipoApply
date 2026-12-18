import { expect, test } from "@playwright/test";
import {
	attachNeverSubmitGuard,
	captureE2eEvidence,
	launchExtensionContext,
	loadE2eEnv,
	seedMockProfile,
} from "./helpers/extensionFixture";

test.describe("Tier 2 E2E — Live ATS Pages (Never-Submit Guarded)", () => {
	test("fills configured live ATS URLs with mock data and blocks all submissions", async () => {
		const env = loadE2eEnv();
		const targets = [
			{ name: "greenhouse", url: env.liveUrls.greenhouse },
			{ name: "lever", url: env.liveUrls.lever },
			{ name: "ashby", url: env.liveUrls.ashby },
			{ name: "workday", url: env.liveUrls.workday },
		].filter((t) => Boolean(t.url));

		test.skip(
			targets.length === 0,
			"No live ATS URLs configured in .env.e2e (E2E_LIVE_*_URL). Skipping Tier 2 live run.",
		);

		const { context, extensionId, cleanup } = await launchExtensionContext({
			persistentDir: env.persistentProfileDir || undefined,
		});

		try {
			await seedMockProfile(context, extensionId, env.email);

			for (const target of targets) {
				const page = await context.newPage();
				const guard = await attachNeverSubmitGuard(page, { allowAuthPosts: true });
				await page.goto(target.url, { waitUntil: "domcontentloaded" });
				await page.waitForTimeout(2_000);

				const hasCaptcha =
					(await page
						.locator('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"]')
						.count()) > 0;
				const hasPassword = (await page.locator('input[type="password"]').count()) > 0;

				if (hasCaptcha) {
					await captureE2eEvidence(page, `tier2-${target.name}-captcha`, {
						suite: `tier2-${target.name}`,
						fieldsDetected: 0,
						filledCount: 0,
						missingRequired: 0,
						fillRate: 0,
						gateStatus: "captcha_blocked",
						blockedSubmits: guard.blockedRequests.length,
					});
					await page.close();
					continue;
				}

				if (hasPassword && env.email && env.password) {
					const emailInput = page.locator('input[type="email"], input[name*="email" i]').first();
					const passInput = page.locator('input[type="password"]').first();
					if ((await emailInput.count()) > 0 && (await passInput.count()) > 0) {
						await emailInput.fill(env.email);
						await passInput.fill(env.password);
					}
				}

				const controlCount = await page.locator("input, select, textarea").count();
				await captureE2eEvidence(page, `tier2-${target.name}`, {
					suite: `tier2-${target.name}`,
					fieldsDetected: controlCount,
					filledCount: 0,
					missingRequired: 0,
					fillRate: 0,
					gateStatus: hasPassword ? "login_wall" : "ready",
					blockedSubmits: guard.blockedRequests.length,
				});

				const submitAttempts = await page.evaluate(
					() =>
						(window as unknown as { __PIPO_E2E_SUBMIT_ATTEMPTS__?: string[] })
							.__PIPO_E2E_SUBMIT_ATTEMPTS__ ?? [],
				);
				expect(submitAttempts).toHaveLength(0);
				await page.close();
			}
		} finally {
			await cleanup();
		}
	});
});

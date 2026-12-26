import { expect, test } from "@playwright/test";
import {
	attachNeverSubmitGuard,
	captureE2eEvidence,
	getSubmitAttempts,
	launchExtensionContext,
	loadE2eEnv,
	scanAndFillTab,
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

			const extPage = await context.newPage();
			await extPage.goto(`chrome-extension://${extensionId}/dashboard.html`, {
				waitUntil: "domcontentloaded",
			});

			for (const target of targets) {
				const page = await context.newPage();
				const guard = await attachNeverSubmitGuard(page, { allowAuthPosts: true });
				await page.goto(target.url, { waitUntil: "domcontentloaded" });
				await page.waitForTimeout(2_000);

				const hasDomCaptcha =
					(await page
						.locator('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"]')
						.count()) > 0;
				const hasPassword = (await page.locator('input[type="password"]').count()) > 0;

				if (hasPassword && !hasDomCaptcha && env.email && env.password) {
					const emailInput = page.locator('input[type="email"], input[name*="email" i]').first();
					const passInput = page.locator('input[type="password"]').first();
					if ((await emailInput.count()) > 0 && (await passInput.count()) > 0) {
						await emailInput.fill(env.email);
						await passInput.fill(env.password);
					}
				}

				const result = await scanAndFillTab(context, extensionId, page, { extPage });
				const effectiveGateStatus =
					hasDomCaptcha || result.fill.hasCaptcha || result.scan.summary.hasCaptcha
						? "captcha_blocked"
						: result.gateStatus;

				const evidenceName =
					effectiveGateStatus === "captcha_blocked"
						? `tier2-${target.name}-captcha`
						: `tier2-${target.name}`;

				await captureE2eEvidence(page, evidenceName, {
					suite: `tier2-${target.name}`,
					fieldsDetected: result.fieldsDetected,
					filledCount: result.filledCount,
					missingRequired: result.missingRequired,
					fillRate: result.fillRate,
					gateStatus: effectiveGateStatus,
					blockedSubmits: guard.blockedRequests.length,
				});

				const submitAttempts = await getSubmitAttempts(page);
				expect(guard.submitAttempts).toHaveLength(0);
				expect(submitAttempts).toHaveLength(0);
				await page.close();
			}
			await extPage.close();
		} finally {
			await cleanup();
		}
	});
});

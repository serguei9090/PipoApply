import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
	attachNeverSubmitGuard,
	buildMockProfile,
	captureE2eEvidence,
	getSubmitAttempts,
	launchExtensionContext,
	loadE2eEnv,
	scanAndFillTab,
	seedMockProfile,
} from "./helpers/extensionFixture";

function startLocalFixtureServer(): Promise<{ baseUrl: string; close: () => Promise<void> }> {
	const fixturesDir = path.resolve(process.cwd(), "tests/fixtures");
	const server = http.createServer((req, res) => {
		const reqPath = (req.url || "/").split("?")[0] ?? "/";
		if (reqPath === "/workday-login.html") {
			res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
			res.end(`<!doctype html>
<html>
  <head><title>Sign In - Workday</title></head>
  <body>
    <main data-automation-id="workdayApplication">
      <h1>Create Account</h1>
      <form id="login-form">
        <label for="email">Email Address *</label>
        <input id="email" type="email" required />
        <label for="password">Password *</label>
        <input id="password" type="password" required />
        <label for="verify-password">Verify New Password *</label>
        <input id="verify-password" type="password" required />
        <button type="submit">Create Account</button>
      </form>
    </main>
  </body>
</html>`);
			return;
		}

		const safeName = path.basename(reqPath === "/" ? "greenhouse.html" : reqPath);
		const filePath = path.join(fixturesDir, safeName);
		if (!fs.existsSync(filePath)) {
			res.writeHead(404);
			res.end("Not found");
			return;
		}
		res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
		res.end(fs.readFileSync(filePath, "utf-8"));
	});

	return new Promise((resolve) => {
		server.listen(0, "127.0.0.1", () => {
			const addr = server.address();
			const port = typeof addr === "object" && addr ? addr.port : 0;
			resolve({
				baseUrl: `http://127.0.0.1:${port}`,
				close: () => new Promise((done) => server.close(() => done())),
			});
		});
	});
}

async function wireStaticComboboxes(page: import("@playwright/test").Page): Promise<void> {
	await page.evaluate(() => {
		const comboboxes = document.querySelectorAll<HTMLInputElement>('input[role="combobox"]');
		for (const input of comboboxes) {
			const listboxId = input.getAttribute("aria-controls");
			const listbox = listboxId ? document.getElementById(listboxId) : null;
			if (!listbox) continue;
			const options = listbox.querySelectorAll<HTMLElement>('[role="option"]');
			for (const opt of options) {
				opt.addEventListener("click", () => {
					for (const sibling of options) {
						sibling.setAttribute("aria-selected", sibling === opt ? "true" : "false");
					}
					input.value = opt.textContent?.trim() ?? "";
					input.setAttribute("aria-expanded", "false");
				});
			}
		}
	});
}

async function wireWorkdayButtonComboboxes(page: import("@playwright/test").Page): Promise<void> {
	await page.evaluate(() => {
		const configs: ReadonlyArray<{
			id: string;
			resetToPlaceholder?: boolean;
			keyboardOnly?: boolean;
			options: ReadonlyArray<{ value: string; label: string }>;
		}> = [
			{
				id: "addressSection_countryRegion",
				keyboardOnly: true,
				options: [
					{ value: "CA", label: "California" },
					{ value: "MA", label: "Massachusetts" },
					{ value: "NY", label: "New York" },
				],
			},
			{
				id: "countryDropdown",
				resetToPlaceholder: true,
				options: [
					{ value: "CA", label: "Canada" },
					{ value: "US", label: "United States of America" },
					{ value: "GB", label: "United Kingdom" },
				],
			},
		];

		for (const cfg of configs) {
			const btn = document.getElementById(cfg.id);
			if (!btn) continue;
			if (cfg.resetToPlaceholder) {
				btn.textContent = "Select One";
			}
			btn.setAttribute("aria-expanded", "false");
			const lbId = `${cfg.id}-listbox`;

			const openMenu = () => {
				if (document.getElementById(lbId)) return;
				btn.setAttribute("aria-expanded", "true");
				btn.setAttribute("aria-controls", lbId);
				const lb = document.createElement("div");
				lb.id = lbId;
				lb.setAttribute("role", "listbox");
				for (const item of cfg.options) {
					const opt = document.createElement("div");
					opt.setAttribute("role", "option");
					opt.setAttribute("data-value", item.value);
					opt.textContent = item.label;
					opt.addEventListener("click", () => {
						btn.textContent = item.label;
						btn.setAttribute("aria-expanded", "false");
						lb.remove();
					});
					lb.appendChild(opt);
				}
				document.body.appendChild(lb);
			};

			if (!cfg.keyboardOnly) {
				btn.addEventListener("click", openMenu);
			}
			btn.addEventListener("keydown", (evt) => {
				if (evt.composed && (evt.key === "ArrowDown" || evt.key === "Enter" || evt.key === " ")) {
					openMenu();
				}
			});
		}
	});
}

test.describe("Tier 1 E2E — Compiled MV3 Extension, Dashboard & Local ATS Fixtures", () => {
	test("Dashboard Job Discovery: searchable CountrySelect, saved search, Send to Queue & Save", async () => {
		const env = loadE2eEnv();
		const { context, extensionId, cleanup } = await launchExtensionContext();
		try {
			await seedMockProfile(context, extensionId, env.email);

			const page = await context.newPage();
			await page.goto(`chrome-extension://${extensionId}/dashboard.html`, {
				waitUntil: "domcontentloaded",
			});

			// Seed cached discovered jobs in chrome.storage.local
			await page.evaluate(async () => {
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
								postedAt: new Date().toISOString(),
								fetchedAt: new Date().toISOString(),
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
								postedAt: new Date().toISOString(),
								fetchedAt: new Date().toISOString(),
								matchScore: 65,
								matchedKeywords: ["SQL", "Looker"],
								missingKeywords: [],
								atsPlatform: "lever",
							},
						],
						sourceMeta: {},
						updatedAt: new Date().toISOString(),
					},
				});
			});

			await page.getByRole("button", { name: "Job Discovery" }).click();
			await expect(
				page.getByRole("heading", { name: "Senior Data Analyst", level: 3 }),
			).toBeVisible();
			await expect(page.getByRole("heading", { name: "BI Engineer", level: 3 })).toBeVisible();

			// Use searchable CountrySelect to filter to United States
			await page.getByRole("button", { name: /Any Country|Filter by country/i }).click();
			await page.getByPlaceholder(/Search country/i).fill("united");
			await page
				.locator('[role="option"], button')
				.filter({ hasText: /^United States$/ })
				.first()
				.click();

			await expect(
				page.getByRole("heading", { name: "Senior Data Analyst", level: 3 }),
			).toBeVisible();
			await expect(page.getByRole("heading", { name: "BI Engineer", level: 3 })).toBeHidden();

			// Send to Queue & Save
			await page.getByRole("button", { name: "Send to Queue" }).first().click();
			await expect(page.getByRole("button", { name: "Queued" }).first()).toBeVisible();

			await page.getByRole("button", { name: "Save" }).first().click();
			await expect(page.getByText('Saved "Senior Data Analyst" to History.')).toBeVisible();

			await captureE2eEvidence(page, "tier1-job-discovery", {
				suite: "tier1-job-discovery",
				fieldsDetected: 2,
				filledCount: 2,
				missingRequired: 0,
				fillRate: 100,
				gateStatus: "none",
				blockedSubmits: 0,
			});
		} finally {
			await cleanup();
		}
	});

	test("Local ATS fixtures: SCAN_FRAME + FILL_FRAME + DOM audit across Greenhouse, Lever, Ashby, Workday & login wall", async () => {
		const env = loadE2eEnv();
		const seeded = buildMockProfile(env.email);
		const fullName = `${seeded.personal.firstName} ${seeded.personal.lastName}`;
		const server = await startLocalFixtureServer();
		const { context, extensionId, cleanup } = await launchExtensionContext();
		try {
			await seedMockProfile(context, extensionId, env.email);

			const extPage = await context.newPage();
			await extPage.goto(`chrome-extension://${extensionId}/dashboard.html`, {
				waitUntil: "domcontentloaded",
			});

			// 1. Greenhouse fixture
			{
				const page = await context.newPage();
				const guard = await attachNeverSubmitGuard(page);
				await page.goto(`${server.baseUrl}/greenhouse.html`, { waitUntil: "domcontentloaded" });
				await wireStaticComboboxes(page);

				const result = await scanAndFillTab(context, extensionId, page, { extPage });
				expect(result.fieldsDetected).toBeGreaterThan(0);
				expect(result.filledCount).toBeGreaterThan(0);
				expect(result.fillRate).toBeGreaterThan(0);
				expect(result.gateStatus).toBe("ready");

				await expect(page.locator("#first_name")).toHaveValue(seeded.personal.firstName);
				await expect(page.locator("#last_name")).toHaveValue(seeded.personal.lastName);
				await expect(page.locator("#email")).toHaveValue(seeded.personal.email);
				await expect(page.locator("#phone")).toHaveValue(seeded.personal.phone);
				await expect(page.locator("#linkedin_url")).toHaveValue(seeded.personal.linkedinUrl);
				await expect(page.locator("#work_auth")).toHaveValue("1");
				await expect(page.locator("#job_application_gender")).toHaveValue("decline");
				await expect(page.locator("#react-select-country-input")).toHaveValue(
					seeded.personal.country,
				);

				await captureE2eEvidence(page, "tier1-greenhouse-fixture", {
					suite: "tier1-greenhouse-fixture",
					fieldsDetected: result.fieldsDetected,
					filledCount: result.filledCount,
					missingRequired: result.missingRequired,
					fillRate: result.fillRate,
					gateStatus: result.gateStatus,
					blockedSubmits: guard.blockedRequests.length,
				});

				expect(await getSubmitAttempts(page)).toHaveLength(0);
				expect(guard.blockedRequests).toHaveLength(0);
				await page.close();
			}

			// 2. Lever fixture
			{
				const page = await context.newPage();
				const guard = await attachNeverSubmitGuard(page);
				await page.goto(`${server.baseUrl}/lever.html`, { waitUntil: "domcontentloaded" });

				const result = await scanAndFillTab(context, extensionId, page, { extPage });
				expect(result.fieldsDetected).toBeGreaterThan(0);
				expect(result.filledCount).toBeGreaterThan(0);
				expect(result.fillRate).toBeGreaterThan(0);
				expect(result.gateStatus).toBe("ready");

				await expect(page.locator("#lever-name")).toHaveValue(fullName);
				await expect(page.locator("#lever-email")).toHaveValue(seeded.personal.email);
				await expect(page.locator("#lever-phone")).toHaveValue(seeded.personal.phone);
				await expect(page.locator("#lever-org")).toHaveValue(seeded.experience[0]?.company ?? "");
				await expect(page.locator("#lever-linkedin")).toHaveValue(seeded.personal.linkedinUrl);
				await expect(page.locator("#lever-github")).toHaveValue(seeded.personal.githubUrl);
				await expect(page.locator("#lever-salary")).toHaveValue(
					seeded.applicationDefaults.salaryExpectation,
				);

				await captureE2eEvidence(page, "tier1-lever-fixture", {
					suite: "tier1-lever-fixture",
					fieldsDetected: result.fieldsDetected,
					filledCount: result.filledCount,
					missingRequired: result.missingRequired,
					fillRate: result.fillRate,
					gateStatus: result.gateStatus,
					blockedSubmits: guard.blockedRequests.length,
				});

				expect(await getSubmitAttempts(page)).toHaveLength(0);
				expect(guard.blockedRequests).toHaveLength(0);
				await page.close();
			}

			// 3. Ashby fixture
			{
				const page = await context.newPage();
				const guard = await attachNeverSubmitGuard(page);
				await page.goto(`${server.baseUrl}/ashby.html`, { waitUntil: "domcontentloaded" });
				await wireStaticComboboxes(page);

				const result = await scanAndFillTab(context, extensionId, page, { extPage });
				expect(result.fieldsDetected).toBeGreaterThan(0);
				expect(result.filledCount).toBeGreaterThan(0);
				expect(result.fillRate).toBeGreaterThan(0);
				expect(result.gateStatus).toBe("ready");

				await expect(page.locator("#_systemfield_name")).toHaveValue(fullName);
				await expect(page.locator("#_systemfield_email")).toHaveValue(seeded.personal.email);
				await expect(page.locator("#_systemfield_phone")).toHaveValue(seeded.personal.phone);
				await expect(page.locator("#_systemfield_location")).toHaveValue(
					`${seeded.personal.city}, ${seeded.personal.state}, ${seeded.personal.country}`,
				);
				await expect(page.locator('input[name="sponsorship_q"][value="No"]')).toBeChecked();
				await expect(page.locator("#ashby-remote-combo")).toHaveValue(
					seeded.applicationDefaults.remotePreference,
				);
				await expect(
					page.locator('#ashby-remote-listbox [role="option"][aria-selected="true"]'),
				).toHaveText(seeded.applicationDefaults.remotePreference);

				await captureE2eEvidence(page, "tier1-ashby-fixture", {
					suite: "tier1-ashby-fixture",
					fieldsDetected: result.fieldsDetected,
					filledCount: result.filledCount,
					missingRequired: result.missingRequired,
					fillRate: result.fillRate,
					gateStatus: result.gateStatus,
					blockedSubmits: guard.blockedRequests.length,
				});

				expect(await getSubmitAttempts(page)).toHaveLength(0);
				expect(guard.blockedRequests).toHaveLength(0);
				await page.close();
			}

			// 4. Workday fixture
			{
				const page = await context.newPage();
				const guard = await attachNeverSubmitGuard(page);
				await page.goto(`${server.baseUrl}/workday.html`, { waitUntil: "domcontentloaded" });
				await wireWorkdayButtonComboboxes(page);

				const result = await scanAndFillTab(context, extensionId, page, { extPage });
				expect(result.fieldsDetected).toBeGreaterThan(0);
				expect(result.filledCount).toBeGreaterThan(0);
				expect(result.fillRate).toBeGreaterThan(0);
				expect(result.gateStatus).toBe("ready");

				await expect(page.locator("#legalNameSection_firstName")).toHaveValue(
					seeded.personal.firstName,
				);
				await expect(page.locator("#legalNameSection_lastName")).toHaveValue(
					seeded.personal.lastName,
				);
				await expect(page.locator("#email")).toHaveValue(seeded.personal.email);
				await expect(page.locator("#phone-number")).toHaveValue(seeded.personal.phone);
				await expect(page.locator("#addressSection_city")).toHaveValue(seeded.personal.city);
				await expect(page.locator("#addressSection_countryRegion")).toHaveText("Massachusetts");
				await expect(page.locator("#addressSection_postalCode")).toHaveValue(
					seeded.personal.postalCode,
				);
				await expect(page.locator("#countryDropdown")).toHaveText("United States of America");

				await captureE2eEvidence(page, "tier1-workday-fixture", {
					suite: "tier1-workday-fixture",
					fieldsDetected: result.fieldsDetected,
					filledCount: result.filledCount,
					missingRequired: result.missingRequired,
					fillRate: result.fillRate,
					gateStatus: result.gateStatus,
					blockedSubmits: guard.blockedRequests.length,
				});

				expect(await getSubmitAttempts(page)).toHaveLength(0);
				expect(guard.blockedRequests).toHaveLength(0);
				await page.close();
			}

			// 5. MyGreenhouse multi-pattern fixture
			{
				const page = await context.newPage();
				const guard = await attachNeverSubmitGuard(page);
				await page.goto(`${server.baseUrl}/mygreenhouse.html`, { waitUntil: "domcontentloaded" });
				await wireStaticComboboxes(page);

				const result = await scanAndFillTab(context, extensionId, page, { extPage });
				expect(result.fieldsDetected).toBeGreaterThan(0);
				expect(result.filledCount).toBeGreaterThan(0);
				expect(result.fillRate).toBeGreaterThan(0);
				expect(result.gateStatus).toBe("ready");

				await expect(page.locator("#first_name")).toHaveValue(seeded.personal.firstName);
				await expect(page.locator("#last_name")).toHaveValue(seeded.personal.lastName);
				await expect(page.locator("#phone")).toHaveValue(seeded.personal.phone);
				await expect(page.locator("#email")).toBeDisabled();
				await expect(page.locator("#linkedin_url")).toHaveValue(seeded.personal.linkedinUrl);

				await captureE2eEvidence(page, "tier1-mygreenhouse-fixture", {
					suite: "tier1-mygreenhouse-fixture",
					fieldsDetected: result.fieldsDetected,
					filledCount: result.filledCount,
					missingRequired: result.missingRequired,
					fillRate: result.fillRate,
					gateStatus: result.gateStatus,
					blockedSubmits: guard.blockedRequests.length,
				});

				expect(await getSubmitAttempts(page)).toHaveLength(0);
				expect(guard.blockedRequests).toHaveLength(0);
				await page.close();
			}

			// 6. Workable fixture
			{
				const page = await context.newPage();
				const guard = await attachNeverSubmitGuard(page);
				await page.goto(`${server.baseUrl}/workable.html`, { waitUntil: "domcontentloaded" });

				const result = await scanAndFillTab(context, extensionId, page, { extPage });
				expect(result.fieldsDetected).toBeGreaterThan(0);
				expect(result.filledCount).toBeGreaterThan(0);
				expect(result.fillRate).toBeGreaterThan(0);
				expect(result.gateStatus).toBe("ready");

				await expect(page.locator("#firstname")).toHaveValue(seeded.personal.firstName);
				await expect(page.locator("#lastname")).toHaveValue(seeded.personal.lastName);
				await expect(page.locator("#email")).toHaveValue(seeded.personal.email);
				await expect(page.locator("#phone")).toHaveValue(seeded.personal.phone);

				await captureE2eEvidence(page, "tier1-workable-fixture", {
					suite: "tier1-workable-fixture",
					fieldsDetected: result.fieldsDetected,
					filledCount: result.filledCount,
					missingRequired: result.missingRequired,
					fillRate: result.fillRate,
					gateStatus: result.gateStatus,
					blockedSubmits: guard.blockedRequests.length,
				});

				expect(await getSubmitAttempts(page)).toHaveLength(0);
				expect(guard.blockedRequests).toHaveLength(0);
				await page.close();
			}

			// 7. Workday login wall fixture
			{
				const page = await context.newPage();
				const guard = await attachNeverSubmitGuard(page);
				await page.goto(`${server.baseUrl}/workday-login.html`, { waitUntil: "domcontentloaded" });
				await expect(page.locator('input[type="password"]')).toHaveCount(2);

				const result = await scanAndFillTab(context, extensionId, page, { extPage });
				expect(result.scan.summary.hasLoginWall).toBe(true);
				expect(result.fill.hasLoginWall).toBe(true);
				expect(result.fill.blockedByGate).toBe(true);
				expect(result.filledCount).toBe(0);
				expect(result.gateStatus).toBe("login_wall");

				await captureE2eEvidence(page, "tier1-workday-login-wall", {
					suite: "tier1-workday-login-wall",
					fieldsDetected: result.fieldsDetected,
					filledCount: result.filledCount,
					missingRequired: result.missingRequired,
					fillRate: result.fillRate,
					gateStatus: result.gateStatus,
					blockedSubmits: guard.blockedRequests.length,
				});

				expect(await getSubmitAttempts(page)).toHaveLength(0);
				expect(guard.blockedRequests).toHaveLength(0);
				await page.close();
			}

			// 8. Framework sync (React/Vue controlled inputs, Shadow DOM, composite & portal async comboboxes)
			{
				const page = await context.newPage();
				const guard = await attachNeverSubmitGuard(page);
				await page.goto(`${server.baseUrl}/framework-sync.html`, { waitUntil: "domcontentloaded" });

				const result = await scanAndFillTab(context, extensionId, page, { extPage });
				expect(result.fieldsDetected).toBeGreaterThan(0);
				expect(result.filledCount).toBeGreaterThan(0);
				expect(result.gateStatus).toBe("ready");

				// Verify ARIA 1.1 composite combobox was deduplicated (inner input not emitted separately)
				const compositeFields = result.scan.summary.fields.filter(
					(f) => f.id === "composite-country" || f.id === "composite-country-input",
				);
				expect(compositeFields).toHaveLength(1);
				expect(compositeFields[0]?.kind).toBe("combobox");

				// React controlled inputs persist after blur validation and clear errors
				await expect(page.locator("#react-first-name")).toHaveValue(seeded.personal.firstName);
				await expect(page.locator("#react-last-name")).toHaveValue(seeded.personal.lastName);
				await expect(page.locator("#react-work-auth")).toHaveValue("Yes");
				await expect(page.locator("#react-authorized-cb")).toBeChecked();
				await expect(page.locator('input[name="react_sponsorship"][value="No"]')).toBeChecked();
				await expect(page.locator("#react-first-name-err")).toBeHidden();
				await expect(page.locator("#react-last-name-err")).toBeHidden();
				await expect(page.locator("#react-work-auth-err")).toBeHidden();

				// Vue controlled inputs persist after blur validation
				await expect(page.locator("#vue-email")).toHaveValue(seeded.personal.email);
				await expect(page.locator("#vue-linkedin")).toHaveValue(seeded.personal.linkedinUrl);
				await expect(page.locator("#vue-email-err")).toBeHidden();

				// Open Shadow DOM inputs filled and composed events crossed shadow boundary
				await expect(page.locator("#shadow-contact-host >> #shadow-phone")).toHaveValue(
					seeded.personal.phone,
				);
				await expect(page.locator("#shadow-contact-host >> #shadow-city")).toHaveValue(
					seeded.personal.city,
				);

				// Composite ARIA 1.1 combobox and portal async combobox committed matched options
				await expect(page.locator("#composite-country-input")).toHaveValue(
					"United States of America",
				);
				await expect(page.locator("#portal-state-btn")).toHaveText("Massachusetts");

				const frameworkState = await page.evaluate(
					() =>
						(
							window as unknown as {
								__frameworkSync: {
									reactState: Record<string, unknown>;
									vueState: Record<string, unknown>;
									shadowComposedEvents: string[];
									compositeState: Record<string, unknown>;
									portalState: Record<string, unknown>;
								};
							}
						).__frameworkSync,
				);
				expect(frameworkState.reactState).toEqual({
					firstName: seeded.personal.firstName,
					lastName: seeded.personal.lastName,
					workAuth: "Yes",
					authorizedCheckbox: true,
					requiresSponsorship: "No",
				});
				expect(frameworkState.vueState).toEqual({
					email: seeded.personal.email,
					linkedin: seeded.personal.linkedinUrl,
				});
				expect(frameworkState.shadowComposedEvents).toContain("input");
				expect(frameworkState.shadowComposedEvents).toContain("change");
				expect(frameworkState.shadowComposedEvents).toContain("focusin");
				expect(frameworkState.shadowComposedEvents).toContain("focusout");
				expect(frameworkState.compositeState).toEqual({ country: "United States of America" });
				expect(frameworkState.portalState).toEqual({ state: "Massachusetts" });

				await captureE2eEvidence(page, "tier1-framework-sync-fixture", {
					suite: "tier1-framework-sync-fixture",
					fieldsDetected: result.fieldsDetected,
					filledCount: result.filledCount,
					missingRequired: result.missingRequired,
					fillRate: result.fillRate,
					gateStatus: result.gateStatus,
					blockedSubmits: guard.blockedRequests.length,
				});

				expect(await getSubmitAttempts(page)).toHaveLength(0);
				expect(guard.blockedRequests).toHaveLength(0);
				await page.close();
			}

			await extPage.close();
		} finally {
			await cleanup();
			await server.close();
		}
	});
});

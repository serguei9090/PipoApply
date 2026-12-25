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
		if (reqPath === "/eeo-workauth.html") {
			res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
			res.end(`<!doctype html>
<html lang="en">
  <head><meta charset="UTF-8" /><title>EEO and Combined Work Auth Fixture</title></head>
  <body>
    <main>
      <h1>Platform Engineer</h1>
      <form id="eeo_workauth_form" method="post" action="/submit">
        <div class="field">
          <label for="combined_work_auth">Are you authorized to work in the US and not require sponsorship? *</label>
          <select id="combined_work_auth" name="combined_work_auth" required>
            <option value="">Select...</option>
            <option value="yes">Yes</option>
            <option value="no">No</option>
          </select>
        </div>
        <div class="field">
          <label for="race_ethnicity">Race / Ethnicity</label>
          <select id="race_ethnicity" name="race_ethnicity">
            <option value="">Select...</option>
            <option value="white">White (Not Hispanic or Latino)</option>
            <option value="black">Black or African American (Not Hispanic or Latino)</option>
            <option value="decline">Decline to self-identify</option>
          </select>
        </div>
        <div class="field">
          <label for="gender_select">Gender</label>
          <select id="gender_select" name="gender_select">
            <option value="">Select...</option>
            <option value="man">Man</option>
            <option value="woman">Woman</option>
            <option value="decline">Prefer not to say</option>
          </select>
        </div>
        <div class="field">
          <label for="veteran_select">Veteran Status</label>
          <select id="veteran_select" name="veteran_select">
            <option value="">Select...</option>
            <option value="no">I am not a protected veteran</option>
            <option value="yes">Protected Veteran</option>
            <option value="decline">I don't wish to answer</option>
          </select>
        </div>
        <div class="field">
          <label for="disability_select">Disability Status</label>
          <select id="disability_select" name="disability_select">
            <option value="">Select...</option>
            <option value="yes">Yes, I have a disability</option>
            <option value="no">No, I do not have a disability</option>
            <option value="decline">I don't wish to answer</option>
          </select>
        </div>
        <button type="submit">Submit</button>
      </form>
    </main>
  </body>
</html>`);
			return;
		}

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

			// 0. Verify GET_RESUME_FILE returns seeded resume & cover letter PDFs from pipoapply-vault
			{
				const resumeResponse = await extPage.evaluate(async () => {
					return chrome.runtime.sendMessage({
						type: "GET_RESUME_FILE",
						kind: "resume",
					}) as Promise<{
						found: boolean;
						fileName: string;
						base64Chunks: string[];
					}>;
				});
				expect(resumeResponse.found).toBe(true);
				expect(resumeResponse.fileName).toBe("pipo_e2e_resume.pdf");
				expect(resumeResponse.base64Chunks.length).toBeGreaterThan(0);
				expect(resumeResponse.base64Chunks[0]?.length ?? 0).toBeGreaterThan(0);

				const coverLetterResponse = await extPage.evaluate(async () => {
					return chrome.runtime.sendMessage({
						type: "GET_RESUME_FILE",
						kind: "cover_letter",
					}) as Promise<{
						found: boolean;
						fileName: string;
						base64Chunks: string[];
					}>;
				});
				expect(coverLetterResponse.found).toBe(true);
				expect(coverLetterResponse.fileName).toBe("pipo_e2e_cover_letter.pdf");
				expect(coverLetterResponse.base64Chunks.length).toBeGreaterThan(0);
				expect(coverLetterResponse.base64Chunks[0]?.length ?? 0).toBeGreaterThan(0);
			}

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
				expect(
					await page
						.locator("#resume")
						.evaluate((el) => (el as HTMLInputElement).files?.[0]?.name ?? null),
				).toBe("pipo_e2e_resume.pdf");
				expect(result.missingRequired).toBe(0);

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
				expect(
					await page
						.locator("#resume-upload")
						.evaluate((el) => (el as HTMLInputElement).files?.[0]?.name ?? null),
				).toBe("pipo_e2e_resume.pdf");
				expect(result.missingRequired).toBe(0);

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
				expect(
					await page
						.locator("#_systemfield_resume")
						.evaluate((el) => (el as HTMLInputElement).files?.[0]?.name ?? null),
				).toBe("pipo_e2e_resume.pdf");
				expect(result.missingRequired).toBe(0);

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
				await expect(page.locator("#addressSection_postalCode")).toHaveValue(
					seeded.personal.postalCode,
				);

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
				await expect(page.locator("#react-select-phone-country-input")).toHaveValue(
					seeded.personal.country,
				);
				await expect(page.locator("#current_location_text")).toHaveValue(
					`${seeded.personal.city}, ${seeded.personal.state}, ${seeded.personal.country}`,
				);
				await expect(page.locator("#react-select-auth-input")).toHaveValue("Yes");
				await expect(page.locator("#react-select-sponsorship-input")).toHaveValue("No");
				await expect(page.locator("#react-select-gender-input")).toHaveValue(
					"Decline To Self Identify",
				);
				await expect(page.locator("#react-select-veteran-input")).toHaveValue(
					"I am not a protected veteran",
				);
				// Boston, MA profile must not silently select Miami/Austin/New York
				await expect(page.locator("#react-select-location-input")).toHaveValue("");
				const locationOutcome = result.fill.outcomes?.find(
					(o) => o.selector === "#react-select-location-input",
				);
				expect(locationOutcome?.status).toBe("needs_manual");
				expect(
					await page
						.locator("#resume")
						.evaluate((el) => (el as HTMLInputElement).files?.[0]?.name ?? null),
				).toBe("pipo_e2e_resume.pdf");
				expect(
					await page
						.locator("#cover_letter")
						.evaluate((el) => (el as HTMLInputElement).files?.[0]?.name ?? null),
				).toBe("pipo_e2e_cover_letter.pdf");
				expect(result.fill.missingFields.filter((f) => f.kind === "file")).toHaveLength(0);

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
				expect(
					await page
						.locator("#resume")
						.evaluate((el) => (el as HTMLInputElement).files?.[0]?.name ?? null),
				).toBe("pipo_e2e_resume.pdf");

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

			// 8. EEOC race, EEO synonyms, decline variants, and combined work-authorization fixture
			{
				const customProfile = buildMockProfile(env.email);
				customProfile.eeo = {
					...customProfile.eeo,
					raceEthnicity: "White",
					gender: "Male",
					veteranStatus: "No",
					disabilityStatus: "Decline to self-identify",
				};
				await extPage.evaluate(async (profileToSet) => {
					await chrome.storage.local.set({ profile: profileToSet });
				}, customProfile);

				const page = await context.newPage();
				const guard = await attachNeverSubmitGuard(page);
				await page.goto(`${server.baseUrl}/eeo-workauth.html`, { waitUntil: "domcontentloaded" });

				const result = await scanAndFillTab(context, extensionId, page, { extPage });
				expect(result.gateStatus).toBe("ready");
				expect(result.filledCount).toBe(5);
				expect(result.missingRequired).toBe(0);

				await expect(page.locator("#combined_work_auth")).toHaveValue("yes");
				await expect(page.locator("#race_ethnicity")).toHaveValue("white");
				await expect(page.locator("#gender_select")).toHaveValue("man");
				await expect(page.locator("#veteran_select")).toHaveValue("no");
				await expect(page.locator("#disability_select")).toHaveValue("decline");
				expect(await getSubmitAttempts(page)).toHaveLength(0);
				expect(guard.blockedRequests).toHaveLength(0);
				await page.close();
			}

			// 9. Dropzone & upload edge-cases fixture
			{
				const page = await context.newPage();
				const guard = await attachNeverSubmitGuard(page);
				await page.goto(`${server.baseUrl}/dropzone-uploads.html`, {
					waitUntil: "domcontentloaded",
				});

				const result = await scanAndFillTab(context, extensionId, page, { extPage });
				expect(result.fieldsDetected).toBeGreaterThan(0);
				expect(result.filledCount).toBeGreaterThan(0);
				expect(result.gateStatus).toBe("ready");
				expect(result.missingRequired).toBe(0);

				await expect(page.locator("#first_name")).toHaveValue(seeded.personal.firstName);

				// Hidden dropzone wrapper + snake_case ID
				expect(
					await page
						.locator("#applicant_resume_upload")
						.evaluate((el) => (el as HTMLInputElement).files?.[0]?.name ?? null),
				).toBe("pipo_e2e_resume.pdf");

				// Dropzone dragenter, dragover, drop events with DataTransfer payload
				const dropzoneEvents = await page.evaluate(
					() =>
						(
							window as unknown as {
								__dropzoneEvents?: Array<{ type: string; files: string[] }>;
							}
						).__dropzoneEvents ?? [],
				);
				expect(dropzoneEvents.map((e) => e.type)).toEqual(["dragenter", "dragover", "drop"]);
				expect(dropzoneEvents.every((e) => e.files.includes("pipo_e2e_resume.pdf"))).toBe(true);

				// snake_case cover letter in hidden wrapper
				expect(
					await page
						.locator("#applicant_cover_letter_file")
						.evaluate((el) => (el as HTMLInputElement).files?.[0]?.name ?? null),
				).toBe("pipo_e2e_cover_letter.pdf");

				// Workday file-upload-input-ref cover letter routing
				expect(
					await page
						.locator("#wd_cover_letter")
						.evaluate((el) => (el as HTMLInputElement).files?.[0]?.name ?? null),
				).toBe("pipo_e2e_cover_letter.pdf");

				// Remount-on-remove replacement
				expect(
					await page
						.locator('#remount_resume_input[data-remounted="true"]')
						.evaluate((el) => (el as HTMLInputElement).files?.[0]?.name ?? null),
				).toBe("pipo_e2e_resume.pdf");

				// Disabled fieldset and inactive step stayed excluded
				expect(
					await page
						.locator("#disabled_fieldset_resume")
						.evaluate((el) => (el as HTMLInputElement).files?.length ?? 0),
				).toBe(0);
				expect(
					await page
						.locator("#inactive_step_resume")
						.evaluate((el) => (el as HTMLInputElement).files?.length ?? 0),
				).toBe(0);

				await captureE2eEvidence(page, "tier1-dropzone-uploads", {
					suite: "tier1-dropzone-uploads",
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

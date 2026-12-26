import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
	ATS_FIXTURE_MANIFEST,
	type FixtureDomAssertion,
	type FixtureExpectedString,
	type FixtureProfileContext,
} from "./fixtures/atsFixtureManifest";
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

function resolveExpectedString(
	expected: FixtureExpectedString,
	ctx: FixtureProfileContext,
): string {
	return typeof expected === "function" ? expected(ctx) : expected;
}

function isAllowedOfflineRequestUrl(url: string, localBaseUrl: string): boolean {
	return (
		url.startsWith(`${localBaseUrl}/`) ||
		url === localBaseUrl ||
		url.startsWith("data:") ||
		url.startsWith("blob:") ||
		url.startsWith("about:") ||
		url.startsWith("chrome-extension://")
	);
}

async function runDomAssertions(
	page: import("@playwright/test").Page,
	assertions: readonly FixtureDomAssertion[],
	ctx: FixtureProfileContext,
): Promise<void> {
	for (const assertion of assertions) {
		switch (assertion.kind) {
			case "value":
				await expect(page.locator(assertion.selector)).toHaveValue(
					resolveExpectedString(assertion.expected, ctx),
				);
				break;
			case "checked":
				await expect(page.locator(assertion.selector)).toBeChecked();
				break;
			case "disabled":
				await expect(page.locator(assertion.selector)).toBeDisabled();
				break;
			case "file":
				expect(
					await page
						.locator(assertion.selector)
						.evaluate((el) => (el as HTMLInputElement).files?.[0]?.name ?? null),
				).toBe(resolveExpectedString(assertion.expectedFileName, ctx));
				break;
			case "fileEmpty":
				expect(
					await page
						.locator(assertion.selector)
						.evaluate((el) => (el as HTMLInputElement).files?.length ?? 0),
				).toBe(0);
				break;
			case "text":
				await expect(page.locator(assertion.selector)).toHaveText(
					resolveExpectedString(assertion.expected, ctx),
				);
				break;
			case "count":
				await expect(page.locator(assertion.selector)).toHaveCount(assertion.expected);
				break;
			case "hidden":
				await expect(page.locator(assertion.selector)).toBeHidden();
				break;
		}
	}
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

	test("Local ATS fixture matrix: SCAN_FRAME + FILL_FRAME + platform parity & DOM audit across all 10 ATS adapters", async () => {
		const env = loadE2eEnv();
		const seeded = buildMockProfile(env.email);
		const profileCtx: FixtureProfileContext = {
			firstName: seeded.personal.firstName,
			lastName: seeded.personal.lastName,
			fullName: `${seeded.personal.firstName} ${seeded.personal.lastName}`,
			email: seeded.personal.email,
			phone: seeded.personal.phone,
			city: seeded.personal.city,
			state: seeded.personal.state,
			country: seeded.personal.country,
			postalCode: seeded.personal.postalCode,
			location: seeded.personal.location,
			linkedinUrl: seeded.personal.linkedinUrl,
			githubUrl: seeded.personal.githubUrl,
			currentCompany: seeded.experience[0]?.company ?? "",
			currentTitle: seeded.experience[0]?.title ?? "",
			salaryExpectation: seeded.applicationDefaults.salaryExpectation,
			remotePreference: seeded.applicationDefaults.remotePreference,
			resumeFileName: "pipo_e2e_resume.pdf",
			coverLetterFileName: "pipo_e2e_cover_letter.pdf",
		};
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
				expect(resumeResponse.fileName).toBe(profileCtx.resumeFileName);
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
				expect(coverLetterResponse.fileName).toBe(profileCtx.coverLetterFileName);
				expect(coverLetterResponse.base64Chunks.length).toBeGreaterThan(0);
				expect(coverLetterResponse.base64Chunks[0]?.length ?? 0).toBeGreaterThan(0);
			}

			for (const fixture of ATS_FIXTURE_MANIFEST) {
				if (fixture.eeoOverrides) {
					const customProfile = buildMockProfile(env.email);
					customProfile.eeo = {
						...customProfile.eeo,
						...fixture.eeoOverrides,
					};
					await extPage.evaluate(async (profileToSet) => {
						await chrome.storage.local.set({ profile: profileToSet });
					}, customProfile);
				}

				const page = await context.newPage();
				try {
					const externalRequests: string[] = [];
					page.on("request", (req) => {
						const reqUrl = req.url();
						if (!isAllowedOfflineRequestUrl(reqUrl, server.baseUrl)) {
							externalRequests.push(`${req.method()} ${reqUrl}`);
						}
					});

					const guard = await attachNeverSubmitGuard(page);
					await page.goto(`${server.baseUrl}/${fixture.fileName}`, {
						waitUntil: "domcontentloaded",
					});

					if (fixture.wireComboboxes) {
						await wireStaticComboboxes(page);
					}

					if (fixture.wireWorkdayButtonComboboxes) {
						await wireWorkdayButtonComboboxes(page);
					}

					if (fixture.preFillAssertions && fixture.preFillAssertions.length > 0) {
						await runDomAssertions(page, fixture.preFillAssertions, profileCtx);
					}

					const result = await scanAndFillTab(context, extensionId, page, { extPage });

					expect(result.scan.summary.atsPlatform, `${fixture.suite} atsPlatform`).toBe(
						fixture.expectedPlatform,
					);
					expect(result.gateStatus, `${fixture.suite} gateStatus`).toBe(fixture.expectedGateStatus);
					expect(result.fieldsDetected, `${fixture.suite} fieldsDetected`).toBeGreaterThanOrEqual(
						fixture.minFieldsDetected,
					);
					expect(result.filledCount, `${fixture.suite} filledCount`).toBeGreaterThanOrEqual(
						fixture.minFilledCount,
					);
					expect(result.fillRate, `${fixture.suite} fillRate`).toBeGreaterThanOrEqual(
						fixture.minFillRate,
					);

					if (fixture.expectedHasLoginWall !== undefined) {
						expect(result.scan.summary.hasLoginWall).toBe(fixture.expectedHasLoginWall);
						expect(result.fill.hasLoginWall).toBe(fixture.expectedHasLoginWall);
					}
					if (fixture.expectedBlockedByGate !== undefined) {
						expect(result.fill.blockedByGate).toBe(fixture.expectedBlockedByGate);
						if (fixture.expectedBlockedByGate) {
							expect(result.filledCount).toBe(0);
						}
					}
					if (fixture.expectedMetadata?.role !== undefined) {
						expect(result.scan.summary.role, `${fixture.suite} role`).toBe(
							fixture.expectedMetadata.role,
						);
					}
					if (fixture.expectedMetadata?.company !== undefined) {
						expect(result.scan.summary.company, `${fixture.suite} company`).toBe(
							fixture.expectedMetadata.company,
						);
					}
					if (fixture.expectedMissingRequired !== undefined) {
						expect(result.missingRequired, `${fixture.suite} missingRequired`).toBe(
							fixture.expectedMissingRequired,
						);
					}
					if (fixture.expectedMissingFileFields !== undefined) {
						expect(
							result.fill.missingFields.filter((f) => f.kind === "file"),
							`${fixture.suite} missing file fields`,
						).toHaveLength(fixture.expectedMissingFileFields);
					}

					await runDomAssertions(page, fixture.assertions, profileCtx);

					if (fixture.expectedOutcomeStatuses) {
						for (const expectedOutcome of fixture.expectedOutcomeStatuses) {
							const outcome = result.fill.outcomes?.find(
								(o) => o.selector === expectedOutcome.selector,
							);
							expect(outcome?.status, `${fixture.suite} ${expectedOutcome.selector} outcome`).toBe(
								expectedOutcome.status,
							);
						}
					}

					if (fixture.expectDropzoneEvents) {
						const dropzoneEvents = await page.evaluate(
							() =>
								(
									window as unknown as {
										__dropzoneEvents?: Array<{ type: string; files: string[] }>;
									}
								).__dropzoneEvents ?? [],
						);
						expect(dropzoneEvents.map((e) => e.type)).toEqual(["dragenter", "dragover", "drop"]);
						expect(dropzoneEvents.every((e) => e.files.includes(profileCtx.resumeFileName))).toBe(
							true,
						);
					}

					if (fixture.expectFrameworkSync) {
						// Verify ARIA 1.1 composite combobox was deduplicated (inner input not emitted separately)
						const compositeFields = result.scan.summary.fields.filter(
							(f) => f.id === "composite-country" || f.id === "composite-country-input",
						);
						expect(compositeFields).toHaveLength(1);
						expect(compositeFields[0]?.kind).toBe("combobox");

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
							firstName: profileCtx.firstName,
							lastName: profileCtx.lastName,
							workAuth: "Yes",
							authorizedCheckbox: true,
							requiresSponsorship: "No",
						});
						expect(frameworkState.vueState).toEqual({
							email: profileCtx.email,
							linkedin: profileCtx.linkedinUrl,
						});
						expect(frameworkState.shadowComposedEvents).toContain("input");
						expect(frameworkState.shadowComposedEvents).toContain("change");
						expect(frameworkState.shadowComposedEvents).toContain("focusin");
						expect(frameworkState.shadowComposedEvents).toContain("focusout");
						expect(frameworkState.compositeState).toEqual({
							country: "United States of America",
						});
						expect(frameworkState.portalState).toEqual({ state: "Massachusetts" });
					}

					await captureE2eEvidence(page, fixture.suite, {
						suite: fixture.suite,
						fieldsDetected: result.fieldsDetected,
						filledCount: result.filledCount,
						missingRequired: result.missingRequired,
						fillRate: result.fillRate,
						gateStatus: result.gateStatus,
						blockedSubmits: guard.blockedRequests.length,
					});

					expect(await getSubmitAttempts(page), `${fixture.suite} submitAttempts`).toHaveLength(0);
					expect(guard.blockedRequests, `${fixture.suite} blockedRequests`).toHaveLength(0);
					expect(externalRequests, `${fixture.suite} externalRequests`).toHaveLength(0);
				} finally {
					await page.close();
					if (fixture.eeoOverrides) {
						await extPage.evaluate(async (defaultProfile) => {
							await chrome.storage.local.set({ profile: defaultProfile });
						}, seeded);
					}
				}
			}

			await extPage.close();
		} finally {
			await cleanup();
			await server.close();
		}
	});
});

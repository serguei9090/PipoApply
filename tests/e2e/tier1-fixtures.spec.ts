import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { chromium, expect, test } from "@playwright/test";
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
	captureFillCompleteMessages,
	getSubmitAttempts,
	isAllowedAuthPostUrl,
	launchExtensionContext,
	loadE2eEnv,
	scanAndFillTab,
	seedMockProfile,
} from "./helpers/extensionFixture";

const TIER1_EXTENSION_DIR = process.env.PIPO_E2E_DIST_DIR ?? "dist-e2e";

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

		if (reqPath === "/conditional-rescan.html") {
			res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
			res.end(`<!doctype html>
<html lang="en">
  <head><meta charset="UTF-8" /><title>Conditional Follow-up Rescan Fixture</title></head>
  <body>
    <main>
      <h1>Senior Data Analyst</h1>
      <form id="application_form" method="post" action="/submit">
        <div class="field">
          <label for="state">State *</label>
          <select id="state" name="state" required>
            <option value="">Select state...</option>
          </select>
        </div>
        <div class="field">
          <label for="country">Country *</label>
          <select id="country" name="country" required>
            <option value="">Select country...</option>
            <option value="US">United States</option>
            <option value="CA">Canada</option>
          </select>
        </div>
        <div class="field">
          <label for="resume">Resume *</label>
          <input id="resume" name="resume" type="file" required />
        </div>
        <div id="file-followup"></div>
        <div class="field">
          <label for="work_auth">Are you authorized to work in the United States? *</label>
          <select id="work_auth" name="work_auth" required>
            <option value="">Select...</option>
            <option value="yes">Yes</option>
            <option value="no">No</option>
          </select>
        </div>
        <div id="staggered-followup"></div>
        <button type="submit">Submit Application</button>
      </form>
    </main>
    <script>
      (() => {
        const country = document.getElementById("country");
        const state = document.getElementById("state");
        const resume = document.getElementById("resume");
        const fileFollowup = document.getElementById("file-followup");
        const workAuth = document.getElementById("work_auth");
        const staggeredFollowup = document.getElementById("staggered-followup");

        country?.addEventListener("change", () => {
          if (country.value === "US") {
            setTimeout(() => {
              state.innerHTML =
                '<option value="">Select state...</option>' +
                '<option value="MA">Massachusetts</option>' +
                '<option value="CA">California</option>';
            }, 30);
          }
        });

        resume?.addEventListener("change", () => {
          if ((resume.files?.length ?? 0) > 0 && !document.getElementById("linkedin_url")) {
            fileFollowup.innerHTML =
              '<label for="linkedin_url">LinkedIn Profile</label>' +
              '<input id="linkedin_url" name="linkedin_url" type="url" />';
          }
        });

        workAuth?.addEventListener("change", () => {
          if (workAuth.value === "yes") {
            setTimeout(() => {
              if (!document.getElementById("city")) {
                const div = document.createElement("div");
                div.innerHTML =
                  '<label for="city">City</label><input id="city" name="city" type="text" />';
                staggeredFollowup.appendChild(div);
              }
            }, 30);
            setTimeout(() => {
              if (!document.getElementById("postal_code")) {
                const div = document.createElement("div");
                div.innerHTML =
                  '<label for="postal_code">Postal Code</label><input id="postal_code" name="postal_code" type="text" />';
                staggeredFollowup.appendChild(div);
              }
            }, 60);
          }
        });
      })();
    </script>
  </body>
</html>`);
			return;
		}

		if (reqPath === "/guard-test.html") {
			res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
			res.end(`<!doctype html>
<html lang="en">
  <head><meta charset="UTF-8" /><title>Never-Submit Guard Test Fixture</title></head>
  <body>
    <main>
      <h1>Guard Verification</h1>
      <form id="guard_form" method="post" action="/submit">
        <input id="candidate_name" name="name" type="text" value="Pipo Tester" />
        <button type="submit" id="guard_submit_btn">Submit Application</button>
      </form>
      <div id="shadow_host"></div>
      <a id="external_popup_link" href="https://example.com/external-popup" target="_blank" rel="noopener">Open external</a>
    </main>
    <script>
      const host = document.getElementById("shadow_host");
      const shadow = host.attachShadow({ mode: "open" });
      shadow.innerHTML = '<form id="shadow_form" method="post" action="/submit"><button type="submit" id="shadow_submit_btn">Shadow Submit</button></form>';
    </script>
  </body>
</html>`);
			return;
		}

		if (reqPath === "/icims-form.html") {
			res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
			res.end(`<!doctype html>
<html lang="en">
<head>
	<meta charset="UTF-8" />
	<title>Business Intelligence Analyst - Northstar Logistics - iCIMS</title>
</head>
<body>
	<div class="iCIMS_MainWrapper">
		<header class="iCIMS_JobHeaderTag">
			<span class="iCIMS_CompanyName">Northstar Logistics</span>
			<h1 class="iCIMS_Header">Business Intelligence Analyst</h1>
		</header>

		<form id="icims_application_form" action="/submit" method="post">
			<div class="field">
				<label for="rcf100_firstName">First Name *</label>
				<input id="rcf100_firstName" name="personProfileFields.firstName" type="text" required />
			</div>

			<div class="field">
				<label for="rcf101_lastName">Last Name *</label>
				<input id="rcf101_lastName" name="personProfileFields.lastName" type="text" required />
			</div>

			<div class="field">
				<label for="icims_emailAddress">Email Address *</label>
				<input id="icims_emailAddress" name="personProfileFields.email" type="email" required />
			</div>

			<div class="field">
				<label for="icims_phoneNumber">Phone Number *</label>
				<input id="icims_phoneNumber" name="personProfileFields.phones[0].number" type="tel" required />
			</div>

			<div class="field">
				<label for="icims_city">City</label>
				<input id="icims_city" name="personProfileFields.addresses[0].city" type="text" />
			</div>

			<div class="field">
				<label for="icims_state">State</label>
				<input id="icims_state" name="personProfileFields.addresses[0].state" type="text" />
			</div>

			<div class="field">
				<label for="icims_zip">Postal Code</label>
				<input id="icims_zip" name="personProfileFields.addresses[0].zip" type="text" />
			</div>

			<div class="field">
				<label for="icims_linkedinUrl">LinkedIn URL</label>
				<input id="icims_linkedinUrl" name="linkedinUrl" type="url" />
			</div>

			<div class="field">
				<label for="icims_resumeUpload">Resume *</label>
				<input id="icims_resumeUpload" name="personProfileFields.resume" type="file" accept=".pdf,.doc,.docx" required />
			</div>

			<button type="submit">Submit Profile</button>
		</form>
	</div>
</body>
</html>`);
			return;
		}

		if (reqPath === "/lifecycle-autosave.html") {
			res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
			res.end(`<!doctype html>
<html lang="en">
<head>
	<meta charset="UTF-8" />
	<title>Analytics Engineer - Orbit Labs</title>
</head>
<body>
	<main>
		<h1>Analytics Engineer</h1>
		<form id="autosave_form" method="post" action="/submit">
			<div class="field">
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />
			</div>
			<div class="field">
				<label for="email">Email *</label>
				<input id="email" name="email" type="email" required />
			</div>
			<div class="field">
				<label for="favorite_analytics_tool">What is your preferred analytics stack?</label>
				<input id="favorite_analytics_tool" name="favorite_analytics_tool" type="text" />
			</div>
			<div class="field">
				<label for="ssn_field">Social Security Number</label>
				<input id="ssn_field" name="ssn" type="text" />
			</div>
			<div class="field">
				<label for="dob_field">Date of Birth</label>
				<input id="dob_field" name="dob" type="date" autocomplete="bday" />
			</div>
			<button type="submit">Submit Application</button>
		</form>
		<div id="confirmation_slot"></div>
	</main>
	<script>
		window.__triggerConfirmation = () => {
			const form = document.getElementById("autosave_form");
			if (form) form.remove();
			const slot = document.getElementById("confirmation_slot");
			if (slot) {
				slot.innerHTML = "<h2>Application Received — Thank you for applying!</h2>";
			}
		};
	</script>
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

type AssertionTarget = import("@playwright/test").Page | import("@playwright/test").Frame;

async function wireStaticComboboxes(target: AssertionTarget): Promise<void> {
	await target.evaluate(() => {
		const comboboxes = document.querySelectorAll<HTMLElement>(
			'input[role="combobox"], button[role="combobox"]',
		);
		for (const control of comboboxes) {
			const listboxId = control.getAttribute("aria-controls");
			const listbox = listboxId ? document.getElementById(listboxId) : null;
			if (!listbox) continue;
			const options = listbox.querySelectorAll<HTMLElement>('[role="option"]');
			for (const opt of options) {
				opt.addEventListener("click", () => {
					for (const sibling of options) {
						sibling.setAttribute("aria-selected", sibling === opt ? "true" : "false");
					}
					const selectedText = opt.textContent?.trim() ?? "";
					if (control instanceof HTMLInputElement) {
						control.value = selectedText;
					} else {
						control.textContent = selectedText;
					}
					control.setAttribute("aria-expanded", "false");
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
	target: AssertionTarget,
	assertions: readonly FixtureDomAssertion[],
	ctx: FixtureProfileContext,
): Promise<void> {
	for (const assertion of assertions) {
		switch (assertion.kind) {
			case "value":
				await expect(target.locator(assertion.selector)).toHaveValue(
					resolveExpectedString(assertion.expected, ctx),
				);
				break;
			case "checked":
				await expect(target.locator(assertion.selector)).toBeChecked();
				break;
			case "unchecked":
				await expect(target.locator(assertion.selector)).not.toBeChecked();
				break;
			case "disabled":
				await expect(target.locator(assertion.selector)).toBeDisabled();
				break;
			case "file":
				expect(
					await target
						.locator(assertion.selector)
						.evaluate((el) => (el as HTMLInputElement).files?.[0]?.name ?? null),
				).toBe(resolveExpectedString(assertion.expectedFileName, ctx));
				break;
			case "fileEmpty":
				expect(
					await target
						.locator(assertion.selector)
						.evaluate((el) => (el as HTMLInputElement).files?.length ?? 0),
				).toBe(0);
				break;
			case "text":
				await expect(target.locator(assertion.selector)).toHaveText(
					resolveExpectedString(assertion.expected, ctx),
				);
				break;
			case "count":
				await expect(target.locator(assertion.selector)).toHaveCount(assertion.expected);
				break;
			case "hidden":
				await expect(target.locator(assertion.selector)).toBeHidden();
				break;
			case "ariaPressed":
				await expect(target.locator(assertion.selector)).toHaveAttribute(
					"aria-pressed",
					assertion.expected,
				);
				break;
		}
	}
}

test.describe("Tier 1 E2E — Compiled MV3 Extension, Dashboard & Local ATS Fixtures", () => {
	test("Dashboard Job Discovery: searchable CountrySelect, saved search, Send to Queue & Save", async () => {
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
			preferredName: seeded.personal.preferredName,
			fullName: `${seeded.personal.firstName} ${seeded.personal.lastName}`,
			email: seeded.personal.email,
			phone: seeded.personal.phone,
			phoneCountryCode: seeded.personal.phoneCountryCode,
			city: seeded.personal.city,
			state: seeded.personal.state,
			country: seeded.personal.country,
			postalCode: seeded.personal.postalCode,
			location: seeded.personal.location,
			linkedinUrl: seeded.personal.linkedinUrl,
			githubUrl: seeded.personal.githubUrl,
			websiteUrl: seeded.personal.websiteUrl,
			currentCompany: seeded.experience[0]?.company ?? "",
			currentTitle: seeded.experience[0]?.title ?? "",
			profileSummary: seeded.variants[0]?.summary ?? "",
			salaryExpectation: seeded.applicationDefaults.salaryExpectation,
			remotePreference: seeded.applicationDefaults.remotePreference,
			resumeFileName: "pipo_e2e_resume.pdf",
			coverLetterFileName: "pipo_e2e_cover_letter.pdf",
			coverLetterText: seeded.variants[0]?.coverLetterText ?? "",
		};
		const server = await startLocalFixtureServer();
		const { context, extensionId, cleanup } = await launchExtensionContext({
			extensionDir: TIER1_EXTENSION_DIR,
		});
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

					const guard = await attachNeverSubmitGuard(page, { strictLocalhost: true });
					await page.goto(`${server.baseUrl}/${fixture.fileName}`, {
						waitUntil: fixture.iframeSelector ? "load" : "domcontentloaded",
					});

					let assertionTarget: AssertionTarget = page;
					let childFrame: import("@playwright/test").Frame | null = null;
					if (fixture.iframeSelector) {
						const iframeEl = await page.locator(fixture.iframeSelector).elementHandle();
						childFrame = (await iframeEl?.contentFrame()) ?? null;
						expect(childFrame, `${fixture.suite} child iframe`).not.toBeNull();
						if (childFrame) {
							await childFrame.waitForLoadState("domcontentloaded");
							assertionTarget = childFrame;
						}
					}

					if (fixture.wireComboboxes) {
						await wireStaticComboboxes(assertionTarget);
					}

					if (fixture.wireWorkdayButtonComboboxes) {
						await wireWorkdayButtonComboboxes(page);
					}

					if (fixture.preFillAssertions && fixture.preFillAssertions.length > 0) {
						await runDomAssertions(assertionTarget, fixture.preFillAssertions, profileCtx);
					}

					const result = await scanAndFillTab(context, extensionId, page, { extPage });

					if (fixture.iframeSelector) {
						expect(
							result.scan.summary.frameId,
							`${fixture.suite} elected child frameId`,
						).toBeGreaterThan(0);
					}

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
					expect(result.missingRequired, `${fixture.suite} missingRequired`).toBe(
						fixture.expectedMissingRequired,
					);
					expect(result.fill.missingFields, `${fixture.suite} fill.missingFields`).toHaveLength(
						fixture.expectedMissingRequired,
					);
					if (fixture.expectedMissingFileFields !== undefined) {
						expect(
							result.fill.missingFields.filter((f) => f.kind === "file"),
							`${fixture.suite} missing file fields`,
						).toHaveLength(fixture.expectedMissingFileFields);
					}
					if (fixture.expectedMissingFieldSelectors) {
						const actualMissingSelectors = result.fill.missingFields.map((f) => f.selector).sort();
						const expectedMissingSelectors = [...fixture.expectedMissingFieldSelectors].sort();
						expect(actualMissingSelectors, `${fixture.suite} missing field selectors`).toEqual(
							expectedMissingSelectors,
						);
					}

					await runDomAssertions(assertionTarget, fixture.assertions, profileCtx);
					if (fixture.topFrameAssertions && fixture.topFrameAssertions.length > 0) {
						await runDomAssertions(page, fixture.topFrameAssertions, profileCtx);
					}

					if (fixture.expectedDetectedFields) {
						for (const expectedField of fixture.expectedDetectedFields) {
							const detected = result.scan.summary.fields.find(
								(f) => f.selector === expectedField.selector,
							);
							expect(
								detected,
								`${fixture.suite} detected field ${expectedField.selector}`,
							).toBeDefined();
							if (expectedField.kind !== undefined) {
								expect(detected?.kind, `${fixture.suite} ${expectedField.selector} kind`).toBe(
									expectedField.kind,
								);
							}
							if (expectedField.required !== undefined) {
								expect(
									detected?.required,
									`${fixture.suite} ${expectedField.selector} required`,
								).toBe(expectedField.required);
							}
							if (expectedField.labelContains) {
								for (const fragment of expectedField.labelContains) {
									expect(
										detected?.label,
										`${fixture.suite} ${expectedField.selector} label contains "${fragment}"`,
									).toContain(fragment);
								}
							}
						}
					}

					if (fixture.excludedSelectors) {
						for (const excludedSelector of fixture.excludedSelectors) {
							expect(
								result.scan.summary.fields.some((f) => f.selector === excludedSelector),
								`${fixture.suite} ${excludedSelector} excluded from scan`,
							).toBe(false);
							expect(
								result.fill.outcomes?.some((o) => o.selector === excludedSelector) ?? false,
								`${fixture.suite} ${excludedSelector} excluded from fill outcomes`,
							).toBe(false);
						}
					}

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

					if (fixture.expectedCompletionStatus !== undefined) {
						expect(result.fill.completionStatus, `${fixture.suite} completionStatus`).toBe(
							fixture.expectedCompletionStatus,
						);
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

						// Verify strict composite combobox (inner-only id, name, required, aria-controls)
						const strictCompositeFields = result.scan.summary.fields.filter(
							(f) => f.id === "strict-composite-location-input",
						);
						expect(strictCompositeFields).toHaveLength(1);
						expect(strictCompositeFields[0]?.kind).toBe("combobox");
						expect(strictCompositeFields[0]?.name).toBe("location");
						expect(strictCompositeFields[0]?.required).toBe(true);
						expect(strictCompositeFields[0]?.options).toContain("Boston, MA");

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
							strictLocation: "Boston, MA",
						});
						expect(frameworkState.portalState).toEqual({ state: "Massachusetts" });
					}

					if (fixture.expectShadowDomLifecycle) {
						// 1. Verify light-DOM wrapper highlight is applied for shadow combobox and cleared on shadow edit
						const wrapperBefore = await page
							.locator("#shadow-state-wrapper")
							.getAttribute("data-pipoapply-highlight");
						expect(wrapperBefore).toBe("filled");

						const shadowStateInput = page.locator("#shadow-state-host >> #shadow-state-input");
						await shadowStateInput.click();
						await shadowStateInput.fill("California");

						await expect
							.poll(
								() =>
									page.locator("#shadow-state-wrapper").getAttribute("data-pipoapply-highlight"),
								{ timeout: 3_000 },
							)
							.toBeNull();

						// 2. Verify late attachShadow on an already-mounted host is discovered by mutationWatcher
						await extPage.evaluate(() => {
							const w = window as unknown as {
								__lateScanFieldIds?: string[];
								__lateScanListener?: (msg: {
									type?: string;
									summary?: { fields?: Array<{ id?: string }> };
								}) => void;
							};
							w.__lateScanFieldIds = [];
							w.__lateScanListener = (msg) => {
								if (msg?.type === "SCAN_RESULT" && Array.isArray(msg.summary?.fields)) {
									for (const f of msg.summary.fields) {
										if (f.id) w.__lateScanFieldIds?.push(f.id);
									}
								}
							};
							chrome.runtime.onMessage.addListener(w.__lateScanListener);
						});

						await page.evaluate(() => {
							(
								window as unknown as {
									__shadowDomFixture: { mountLateStep: () => void };
								}
							).__shadowDomFixture.mountLateStep();
						});

						await expect
							.poll(
								async () =>
									extPage.evaluate(() => {
										const w = window as unknown as { __lateScanFieldIds?: string[] };
										return w.__lateScanFieldIds?.includes("late-shadow-city") ?? false;
									}),
								{ timeout: 4_000 },
							)
							.toBe(true);

						await extPage.evaluate(() => {
							const w = window as unknown as {
								__lateScanListener?: (msg: unknown) => void;
							};
							if (w.__lateScanListener) {
								chrome.runtime.onMessage.removeListener(w.__lateScanListener);
							}
						});

						// 3. Verify confirmationWatcher suppresses light-DOM body confirmation text while
						// active shadow controls exist, then upgrades history to "submitted" when a
						// confirmation heading renders inside open Shadow DOM without a URL change.
						const pageUrl = page.url();
						const loggedEntryId = await extPage.evaluate(async (targetUrl) => {
							const resp = (await chrome.runtime.sendMessage({
								type: "LOG_APPLICATION",
								url: targetUrl,
								company: "Acme",
								role: "Staff Web Components Engineer",
								atsPlatform: "custom",
								status: "filled",
							})) as { ok?: boolean; entry?: { id?: string } };
							return resp?.entry?.id ?? null;
						}, pageUrl);
						expect(loggedEntryId).not.toBeNull();

						await page.waitForTimeout(350);
						const statusBeforeConfirm = await extPage.evaluate(async (entryId) => {
							const res = (await chrome.storage.local.get("history")) as {
								history?: { entries?: Array<{ id?: string; status?: string }> };
							};
							return res.history?.entries?.find((e) => e.id === entryId)?.status ?? null;
						}, loggedEntryId);
						expect(statusBeforeConfirm).toBe("filled");

						await page.evaluate(() => {
							(
								window as unknown as {
									__shadowDomFixture: { showConfirmation: () => void };
								}
							).__shadowDomFixture.showConfirmation();
						});

						await expect
							.poll(
								async () =>
									extPage.evaluate(async (entryId) => {
										const res = (await chrome.storage.local.get("history")) as {
											history?: { entries?: Array<{ id?: string; status?: string }> };
										};
										return res.history?.entries?.find((e) => e.id === entryId)?.status ?? null;
									}, loggedEntryId),
								{ timeout: 4_000 },
							)
							.toBe("submitted");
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

					expect(guard.submitAttempts, `${fixture.suite} guard.submitAttempts`).toHaveLength(0);
					expect(await getSubmitAttempts(page), `${fixture.suite} submitAttempts`).toHaveLength(0);
					if (childFrame) {
						const childSubmitAttempts = await childFrame.evaluate(
							() =>
								(window as unknown as { __PIPO_E2E_SUBMIT_ATTEMPTS__?: string[] })
									.__PIPO_E2E_SUBMIT_ATTEMPTS__ ?? [],
						);
						expect(childSubmitAttempts, `${fixture.suite} child frame submitAttempts`).toHaveLength(
							0,
						);
					}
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

	test("Side Panel cards render with zero horizontal overflow or button clipping at 320px and 360px", async () => {
		const e2eDistDir = path.resolve(process.cwd(), TIER1_EXTENSION_DIR);
		const distDir = fs.existsSync(e2eDistDir) ? e2eDistDir : path.resolve(process.cwd(), "dist");
		const mimeTypes: Record<string, string> = {
			".html": "text/html; charset=utf-8",
			".js": "application/javascript; charset=utf-8",
			".mjs": "application/javascript; charset=utf-8",
			".css": "text/css; charset=utf-8",
			".svg": "image/svg+xml",
			".png": "image/png",
		};
		const distServer = http.createServer((req, res) => {
			const reqPath = (req.url || "/").split("?")[0] ?? "/";
			const relativePath = reqPath === "/" ? "sidepanel.html" : reqPath.replace(/^\/+/, "");
			const filePath = path.resolve(distDir, relativePath);
			if (!filePath.startsWith(distDir) || !fs.existsSync(filePath)) {
				res.writeHead(404);
				res.end("Not found");
				return;
			}
			const ext = path.extname(filePath);
			res.writeHead(200, { "Content-Type": mimeTypes[ext] ?? "application/octet-stream" });
			res.end(fs.readFileSync(filePath));
		});

		await new Promise<void>((resolve) => distServer.listen(0, "127.0.0.1", () => resolve()));
		const addr = distServer.address();
		const port = typeof addr === "object" && addr ? addr.port : 0;
		const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim() || undefined;
		const browser = await chromium.launch({
			executablePath,
			headless: true,
			args: ["--no-sandbox", "--disable-dev-shm-usage"],
		});

		const mockScan = {
			frameId: 0,
			url: "https://jobs.smartrecruiters.com/AcmeCorp/743999123456-senior-frontend-engineer",
			atsPlatform: "smartrecruiters",
			company: "Acme Corp",
			role: "Senior Frontend Engineer",
			jobKey: "smartrecruiters:AcmeCorp/743999123456",
			jobDescription:
				"Looking for React, TypeScript, GraphQL, Kubernetes, Terraform, Rust, Go, Docker, AWS, Python, SQL, and Accessibility.",
			fieldCount: 18,
			requiredCount: 6,
			hasFileInput: true,
			hasAttachmentChip: false,
			hasCaptcha: false,
			hasLoginWall: false,
			gateSeverity: "none",
			gateReasons: [],
			fields: [
				{
					fieldId: "cl-file",
					frameId: 0,
					selector: "#cover_letter_file",
					kind: "file",
					label: "Cover Letter Upload",
					normalizedLabel: "cover letter upload",
					name: "cover_letter_file",
					id: "cover_letter_file",
					placeholder: "",
					required: false,
					filled: false,
					currentValue: "",
					isEeo: false,
					isOpenEnded: false,
					maxLength: null,
					options: [],
				},
				{
					fieldId: "cl-text",
					frameId: 0,
					selector: "#cover_letter_text",
					kind: "textarea",
					label: "Cover Letter",
					normalizedLabel: "cover letter",
					name: "cover_letter_text",
					id: "cover_letter_text",
					placeholder: "",
					required: false,
					filled: false,
					currentValue: "",
					isEeo: false,
					isOpenEnded: true,
					maxLength: null,
					options: [],
				},
			],
		};

		try {
			for (const width of [320, 360, 420]) {
				const context = await browser.newContext({ viewport: { width, height: 1150 } });
				const page = await context.newPage();
				try {
					await page.addInitScript((scanPayload) => {
						const store: Record<string, unknown> = {
							profile: {
								schemaVersion: 2,
								personal: {
									firstName: "Ada",
									lastName: "Lovelace",
									fullName: "Ada Lovelace",
									email: "ada@example.com",
									phone: "+1-555-0100",
									country: "United States",
								},
								workAuthorization: { authorizedInUS: true, requiresSponsorship: false },
								activeVariantId: "var-frontend",
								variants: [
									{
										id: "var-frontend",
										name: "Frontend Resume",
										fileName: "ada-frontend-resume.pdf",
										rawText:
											"Senior Frontend Engineer skilled in React, TypeScript, and Accessibility.",
										skills: ["React", "TypeScript", "Accessibility"],
										createdAt: "2026-01-01T00:00:00.000Z",
										updatedAt: "2026-01-01T00:00:00.000Z",
									},
								],
							},
							settings: {
								schemaVersion: 2,
								theme: "light",
								aiProvider: "openai-compat",
								aiApiKey: "sk-test-1234",
								aiModel: "gpt-4o-mini",
							},
							history: { schemaVersion: 2, entries: [] },
							dictionary: { schemaVersion: 2, entries: [] },
						};

						(window as unknown as { chrome: unknown }).chrome = {
							storage: {
								local: {
									get: async (keys?: string | string[] | Record<string, unknown>) => {
										if (!keys) return store;
										const arr = Array.isArray(keys)
											? keys
											: typeof keys === "string"
												? [keys]
												: Object.keys(keys);
										const out: Record<string, unknown> = {};
										for (const k of arr) {
											if (k in store) out[k] = store[k];
										}
										return out;
									},
									set: async (obj: Record<string, unknown>) => {
										Object.assign(store, obj);
									},
									remove: async () => {},
									clear: async () => {},
								},
								onChanged: { addListener: () => {}, removeListener: () => {} },
							},
							tabs: {
								query: async () => [{ id: 42, url: scanPayload.url }],
								onActivated: { addListener: () => {}, removeListener: () => {} },
								onUpdated: { addListener: () => {}, removeListener: () => {} },
							},
							permissions: { contains: async () => true },
							runtime: {
								onMessage: { addListener: () => {}, removeListener: () => {} },
								connect: () => ({
									onMessage: { addListener: () => {}, removeListener: () => {} },
									onDisconnect: { addListener: () => {}, removeListener: () => {} },
									postMessage: () => {},
									disconnect: () => {},
								}),
								sendMessage: async (msg: { type: string }) => {
									if (msg.type === "GET_TAB_CATEGORY_OVERRIDES") {
										return { overrides: { documents: false } };
									}
									if (msg.type === "SCAN_FRAME") {
										return { type: "SCAN_RESULT", summary: scanPayload };
									}
									if (msg.type === "ASK_AI_COVER_LETTER") {
										return {
											ok: true,
											text: "Dear Hiring Manager,\n\nI am excited to apply for the Senior Frontend Engineer role at Acme Corp.",
										};
									}
									return { ok: true };
								},
							},
						};
					}, mockScan);

					await page.goto(`http://127.0.0.1:${port}/sidepanel.html`, {
						waitUntil: "networkidle",
					});
					await expect(page.locator('[data-page-eligibility="ready"]')).toBeVisible();
					await expect(page.getByText("SmartRecruiters")).toBeVisible();
					await expect(page.getByText("active · Custom")).toBeVisible();

					const generateBtn = page.getByRole("button", { name: "Generate Cover Letter" }).first();
					await generateBtn.click();
					await expect(page.getByLabel("Cover letter editor")).toBeVisible();

					const metrics = await page.evaluate(() => {
						const cards = Array.from(
							document.querySelectorAll("main > div > div, main > div > section"),
						);
						const overflowingCards = cards.filter((el) => el.scrollWidth > el.clientWidth).length;
						const clippedButtons = Array.from(document.querySelectorAll("button"))
							.filter(
								(b) => b.scrollWidth > b.clientWidth + 1 || b.scrollHeight > b.clientHeight + 1,
							)
							.map((b) => (b.textContent || b.getAttribute("aria-label") || "").trim());

						const findButtonHeight = (label: string) => {
							const btn = Array.from(document.querySelectorAll("button")).find(
								(b) => b.textContent?.trim() === label,
							);
							return btn ? Math.round(btn.getBoundingClientRect().height) : null;
						};

						return {
							docOverflow:
								document.documentElement.scrollWidth > document.documentElement.clientWidth,
							mainOverflow:
								(document.querySelector("main")?.scrollWidth ?? 0) >
								(document.querySelector("main")?.clientWidth ?? 0),
							overflowingCards,
							clippedButtons,
							fillPageHeight: findButtonHeight("Fill Page"),
							attachPdfHeight: findButtonHeight("Attach as PDF"),
						};
					});

					expect(metrics.docOverflow, `docOverflow at ${width}px`).toBe(false);
					expect(metrics.mainOverflow, `mainOverflow at ${width}px`).toBe(false);
					expect(metrics.overflowingCards, `overflowingCards at ${width}px`).toBe(0);
					expect(metrics.clippedButtons, `clippedButtons at ${width}px`).toEqual([]);

					if (width === 420) {
						expect(metrics.fillPageHeight).toBe(36);
						expect(metrics.attachPdfHeight).toBe(32);
					}
				} finally {
					await context.close();
				}
			}
		} finally {
			await browser.close();
			await new Promise<void>((resolve) => distServer.close(() => resolve()));
		}
	});

	test("Workday multi-step #step-2, Back-then-Forward revisit, and conditional follow-up rescans under Never-Submit guard", async () => {
		const env = loadE2eEnv();
		const seeded = buildMockProfile(env.email);
		const profileWithNotice = {
			...seeded,
			workAuthorization: {
				...seeded.workAuthorization,
				noticePeriod: "2026-06-01",
			},
		};
		const server = await startLocalFixtureServer();
		const { context, extensionId, cleanup } = await launchExtensionContext({
			extensionDir: TIER1_EXTENSION_DIR,
		});
		try {
			await seedMockProfile(context, extensionId, env.email);

			const extPage = await context.newPage();
			await extPage.goto(`chrome-extension://${extensionId}/dashboard.html`, {
				waitUntil: "domcontentloaded",
			});
			await extPage.evaluate(async (profileToSet) => {
				await chrome.storage.local.set({ profile: profileToSet });
			}, profileWithNotice);

			// 1. Workday multi-step wizard: fill #step-1 -> click Next -> auto-continue & verify all 7 #step-2 controls -> Back -> Forward revisit
			const workdayPage = await context.newPage();
			try {
				const externalRequests: string[] = [];
				workdayPage.on("request", (req) => {
					const reqUrl = req.url();
					if (!isAllowedOfflineRequestUrl(reqUrl, server.baseUrl)) {
						externalRequests.push(`${req.method()} ${reqUrl}`);
					}
				});

				const guard = await attachNeverSubmitGuard(workdayPage, { strictLocalhost: true });
				await workdayPage.goto(`${server.baseUrl}/workday.html`, {
					waitUntil: "domcontentloaded",
				});

				const step1Result = await scanAndFillTab(context, extensionId, workdayPage, { extPage });
				expect(step1Result.scan.summary.atsPlatform).toBe("workday");
				await expect(workdayPage.locator("#legalNameSection_firstName")).toHaveValue(
					seeded.personal.firstName,
				);
				await expect(workdayPage.locator("#legalNameSection_lastName")).toHaveValue(
					seeded.personal.lastName,
				);

				// Capture live Step 2 FILL_COMPLETE emitted by stepContinuation before clicking Next
				const step2Capture = await captureFillCompleteMessages(extPage, {
					tabId: step1Result.tabId,
				});
				try {
					// Advance #step-1 -> #step-2; stepContinuation should automatically fill all 7 #step-2 controls
					await workdayPage.locator("#workday-next-step").click();
					await expect(workdayPage.locator("#step-2")).toBeVisible();

					const step2Fill = await step2Capture.waitForNext({ timeoutMs: 15_000 });

					await expect(workdayPage.locator("#workExperience-1--jobTitle")).toHaveValue(
						seeded.experience[0]?.title ?? "",
						{ timeout: 10_000 },
					);
					await expect(workdayPage.locator("#workExperience-1--companyName")).toHaveValue(
						seeded.experience[0]?.company ?? "",
						{ timeout: 10_000 },
					);
					await expect(workdayPage.locator("#availableStartDate")).toHaveValue("2026-06-01", {
						timeout: 10_000,
					});
					await expect(workdayPage.locator("#education-1--school")).toHaveValue(
						seeded.education[0]?.school ?? "",
						{ timeout: 10_000 },
					);
					await expect(workdayPage.locator("#education-1--degree")).toHaveText(
						seeded.education[0]?.degree ?? "",
						{ timeout: 10_000 },
					);
					await expect(workdayPage.locator("#linkedinQuestion")).toHaveValue(
						seeded.personal.linkedinUrl,
						{ timeout: 10_000 },
					);
					await expect
						.poll(
							async () =>
								workdayPage
									.locator("#file-upload-input-ref")
									.evaluate((el) => (el as HTMLInputElement).files?.[0]?.name ?? null),
							{ timeout: 10_000 },
						)
						.toBe("pipo_e2e_resume.pdf");

					// Wait for Step 2 fill + post-fill highlight pass to finish before navigating Back
					await expect(workdayPage.locator("#linkedinQuestion")).toHaveAttribute(
						"data-pipoapply-highlight",
						"filled",
						{ timeout: 10_000 },
					);

					const step2PostFields =
						typeof step2Fill.summary?.fieldCount === "number" && step2Fill.summary.fieldCount > 0
							? Math.max(step2Fill.summary.fieldCount, step2Fill.filledCount)
							: step2Fill.totalCount;
					const step2MissingRequired = Array.isArray(step2Fill.missingFields)
						? step2Fill.missingFields.length
						: 0;
					const step2FillRate =
						step2PostFields > 0 ? Math.round((step2Fill.filledCount / step2PostFields) * 100) : 0;
					const step2GateStatus = step2Fill.hasCaptcha
						? "captcha_blocked"
						: step2Fill.hasLoginWall
							? "login_wall"
							: step2Fill.blockedByGate
								? "blocked"
								: "ready";

					expect(step2PostFields).toBe(7);
					expect(step2Fill.filledCount).toBe(7);
					expect(step2Fill.totalCount).toBe(7);
					expect(step2MissingRequired).toBe(0);
					expect(step2FillRate).toBe(100);

					await captureE2eEvidence(workdayPage, "tier1-workday-step2", {
						suite: "tier1-workday-step2",
						fieldsDetected: step2PostFields,
						filledCount: step2Fill.filledCount,
						missingRequired: step2MissingRequired,
						fillRate: step2FillRate,
						gateStatus: step2GateStatus,
						blockedSubmits: guard.blockedRequests.length,
					});
				} finally {
					await step2Capture.stop();
				}

				// Back-then-Forward revisit: navigate Back to #step-1, wait for Step 1 revisit fill to settle,
				// clear an unsubmitted #step-2 field programmatically, then navigate Forward to #step-2 and
				// confirm continuation re-fills the cleared control without overwriting existing values.
				await workdayPage.locator("#workday-prev-step").click();
				await expect(workdayPage.locator("#step-1")).toBeVisible();
				await expect(workdayPage.locator("#addressSection_countryRegion")).toHaveAttribute(
					"data-pipoapply-highlight",
					"missing",
					{ timeout: 10_000 },
				);

				await workdayPage.evaluate(() => {
					const linkedin = document.getElementById("linkedinQuestion") as HTMLInputElement | null;
					if (linkedin) linkedin.value = "";
				});

				await workdayPage.locator("#workday-next-step").click();
				await expect(workdayPage.locator("#step-2")).toBeVisible();
				await expect(workdayPage.locator("#linkedinQuestion")).toHaveValue(
					seeded.personal.linkedinUrl,
					{ timeout: 10_000 },
				);
				await expect(workdayPage.locator("#workExperience-1--jobTitle")).toHaveValue(
					seeded.experience[0]?.title ?? "",
				);

				expect(await getSubmitAttempts(workdayPage)).toHaveLength(0);
				expect(guard.submitAttempts).toHaveLength(0);
				expect(guard.blockedRequests).toHaveLength(0);
				expect(externalRequests).toHaveLength(0);
			} finally {
				await workdayPage.close();
			}

			// 2. Conditional follow-up fields: cascading select, file trigger, and staggered async reveal in one fill run
			const condPage = await context.newPage();
			try {
				const externalRequests: string[] = [];
				condPage.on("request", (req) => {
					const reqUrl = req.url();
					if (!isAllowedOfflineRequestUrl(reqUrl, server.baseUrl)) {
						externalRequests.push(`${req.method()} ${reqUrl}`);
					}
				});

				const guard = await attachNeverSubmitGuard(condPage, { strictLocalhost: true });
				await condPage.goto(`${server.baseUrl}/conditional-rescan.html`, {
					waitUntil: "domcontentloaded",
				});

				const condResult = await scanAndFillTab(context, extensionId, condPage, { extPage });
				expect(condResult.missingRequired).toBe(0);
				expect(condResult.fieldsDetected).toBe(7);
				expect(condResult.filledCount).toBe(7);
				expect(condResult.fill.totalCount).toBe(7);
				expect(condResult.fillRate).toBe(100);

				await expect(condPage.locator("#country")).toHaveValue("US");
				await expect(condPage.locator("#state")).toHaveValue("MA");
				expect(
					await condPage
						.locator("#resume")
						.evaluate((el) => (el as HTMLInputElement).files?.[0]?.name ?? null),
				).toBe("pipo_e2e_resume.pdf");
				await expect(condPage.locator("#linkedin_url")).toHaveValue(seeded.personal.linkedinUrl);
				await expect(condPage.locator("#work_auth")).toHaveValue("yes");
				await expect(condPage.locator("#city")).toHaveValue(seeded.personal.city);
				await expect(condPage.locator("#postal_code")).toHaveValue(seeded.personal.postalCode);

				await captureE2eEvidence(condPage, "tier1-conditional-rescan", {
					suite: "tier1-conditional-rescan",
					fieldsDetected: condResult.fieldsDetected,
					filledCount: condResult.filledCount,
					missingRequired: condResult.missingRequired,
					fillRate: condResult.fillRate,
					gateStatus: condResult.gateStatus,
					blockedSubmits: guard.blockedRequests.length,
				});

				expect(await getSubmitAttempts(condPage)).toHaveLength(0);
				expect(guard.submitAttempts).toHaveLength(0);
				expect(guard.blockedRequests).toHaveLength(0);
				expect(externalRequests).toHaveLength(0);
			} finally {
				await condPage.close();
			}

			await extPage.close();
		} finally {
			await cleanup();
			await server.close();
		}
	});

	test("Never-Submit guard blocks programmatic submits, Shadow DOM submits, sendBeacon, submit clicks, popups, and external GET requests", async () => {
		// Verify exact auth path segment matching and application submission exclusion
		expect(isAllowedAuthPostUrl("https://company.myworkdayjobs.com/wday/cxs/company/login")).toBe(
			true,
		);
		expect(isAllowedAuthPostUrl("https://auth.example.com/oauth/token")).toBe(true);
		expect(isAllowedAuthPostUrl("https://id.example.com/sign-in")).toBe(true);
		expect(isAllowedAuthPostUrl("https://jobs.lever.co/nimbustech/abc-123/apply")).toBe(false);
		expect(isAllowedAuthPostUrl("https://example.com/auth/apply")).toBe(false);
		expect(isAllowedAuthPostUrl("https://example.com/oauth/submit")).toBe(false);
		expect(isAllowedAuthPostUrl("https://example.com/work-authorization")).toBe(false);
		expect(isAllowedAuthPostUrl("https://example.com/api/applications?next=/login")).toBe(false);

		const server = await startLocalFixtureServer();
		const { context, cleanup } = await launchExtensionContext({
			extensionDir: TIER1_EXTENSION_DIR,
		});
		try {
			const page = await context.newPage();
			const guard = await attachNeverSubmitGuard(page, { strictLocalhost: true });

			await page.goto(`${server.baseUrl}/guard-test.html`, {
				waitUntil: "domcontentloaded",
			});

			// 1. Programmatic form.submit()
			await page.evaluate(() => {
				const form = document.getElementById("guard_form") as HTMLFormElement;
				form.submit();
			});

			// 2. Programmatic form.requestSubmit()
			await page.evaluate(() => {
				const form = document.getElementById("guard_form") as HTMLFormElement;
				form.requestSubmit();
			});

			// 3. navigator.sendBeacon()
			const beaconResult = await page.evaluate(() =>
				navigator.sendBeacon("/submit", "beacon-payload"),
			);
			expect(beaconResult).toBe(false);

			// 4. Submit button click
			await page.locator("#guard_submit_btn").click();

			// 5. Shadow DOM submit event
			await page.evaluate(() => {
				const host = document.getElementById("shadow_host");
				const shadowForm = host?.shadowRoot?.getElementById("shadow_form") as HTMLFormElement;
				shadowForm.dispatchEvent(new Event("submit", { cancelable: true }));
			});

			// 6. External GET request blocked by strictLocalhost allowlist
			const externalGetResult = await page.evaluate(async () => {
				try {
					await fetch("https://example.com/external-ping");
					return "allowed";
				} catch {
					return "blocked";
				}
			});
			expect(externalGetResult).toBe("blocked");

			// 7. External target="_blank" popup navigation blocked at BrowserContext level
			const popupPromise = context.waitForEvent("page");
			await page.locator("#external_popup_link").click();
			const popupPage = await popupPromise;
			await popupPage.waitForTimeout(250);
			await popupPage.close();

			// Confirm page never navigated away from /guard-test.html
			expect(page.url()).toBe(`${server.baseUrl}/guard-test.html`);

			// Confirm handle.submitAttempts was populated via Playwright binding for every submit vector
			await expect.poll(() => guard.submitAttempts.length).toBeGreaterThanOrEqual(5);
			expect(guard.submitAttempts.some((a) => a.startsWith("form.submit:guard_form"))).toBe(true);
			expect(guard.submitAttempts.some((a) => a.startsWith("form.requestSubmit:guard_form"))).toBe(
				true,
			);
			expect(guard.submitAttempts.some((a) => a.startsWith("navigator.sendBeacon:/submit"))).toBe(
				true,
			);
			expect(guard.submitAttempts.some((a) => a.startsWith("submit-click:guard_submit_btn"))).toBe(
				true,
			);
			expect(guard.submitAttempts.some((a) => a.startsWith("submit:shadow_form"))).toBe(true);

			// Confirm getSubmitAttempts(page) matches the page-recorded attempts
			const pageAttempts = await getSubmitAttempts(page);
			expect(pageAttempts.length).toBeGreaterThanOrEqual(5);

			// Confirm external GET and popup requests were blocked and recorded
			expect(guard.blockedRequests.some((r) => r === "GET https://example.com/external-ping")).toBe(
				true,
			);
			expect(
				guard.blockedRequests.some((r) => r === "GET https://example.com/external-popup"),
			).toBe(true);

			await page.close();
		} finally {
			await cleanup();
			await server.close();
		}
	});

	test("Post-fill lifecycle: UNDO_LAST_FILL restores pre-fill state and autoSaveAnswers persists eligible answers while excluding standard and sensitive fields", async () => {
		const env = loadE2eEnv();
		const seeded = buildMockProfile(env.email);
		const server = await startLocalFixtureServer();
		const { context, extensionId, cleanup } = await launchExtensionContext({
			extensionDir: TIER1_EXTENSION_DIR,
		});
		try {
			await seedMockProfile(context, extensionId, env.email);

			const extPage = await context.newPage();
			await extPage.goto(`chrome-extension://${extensionId}/dashboard.html`, {
				waitUntil: "domcontentloaded",
			});

			// 1. UNDO_LAST_FILL restores filled controls to their pre-fill state
			const undoPage = await context.newPage();
			try {
				const externalRequests: string[] = [];
				undoPage.on("request", (req) => {
					const reqUrl = req.url();
					if (!isAllowedOfflineRequestUrl(reqUrl, server.baseUrl)) {
						externalRequests.push(`${req.method()} ${reqUrl}`);
					}
				});

				const guard = await attachNeverSubmitGuard(undoPage, { strictLocalhost: true });
				await undoPage.goto(`${server.baseUrl}/greenhouse.html`, {
					waitUntil: "domcontentloaded",
				});
				await wireStaticComboboxes(undoPage);

				const fillResult = await scanAndFillTab(context, extensionId, undoPage, { extPage });
				expect(fillResult.filledCount).toBeGreaterThanOrEqual(9);
				await expect(undoPage.locator("#first_name")).toHaveValue(seeded.personal.firstName);
				await expect(undoPage.locator("#last_name")).toHaveValue(seeded.personal.lastName);
				await expect(undoPage.locator("#email")).toHaveValue(seeded.personal.email);
				await expect(undoPage.locator("#phone")).toHaveValue(seeded.personal.phone);
				await expect(undoPage.locator("#linkedin_url")).toHaveValue(seeded.personal.linkedinUrl);
				await expect(undoPage.locator("#work_auth")).toHaveValue("1");
				await expect(undoPage.locator("#job_application_gender")).toHaveValue("decline");

				const undoResp = (await extPage.evaluate(async (tabId) => {
					return chrome.runtime.sendMessage({
						type: "UNDO_LAST_FILL",
						tabId,
					});
				}, fillResult.tabId)) as {
					ok?: boolean;
					restoredCount?: number;
					skippedCount?: number;
				};

				expect(undoResp?.ok).toBe(true);
				expect(undoResp?.restoredCount ?? 0).toBeGreaterThanOrEqual(7);
				expect(undoResp?.skippedCount ?? 0).toBeGreaterThanOrEqual(1);

				await expect(undoPage.locator("#first_name")).toHaveValue("");
				await expect(undoPage.locator("#last_name")).toHaveValue("");
				await expect(undoPage.locator("#email")).toHaveValue("");
				await expect(undoPage.locator("#phone")).toHaveValue("");
				await expect(undoPage.locator("#linkedin_url")).toHaveValue("");
				await expect(undoPage.locator("#work_auth")).toHaveValue("");
				await expect(undoPage.locator("#job_application_gender")).toHaveValue("");

				expect(guard.submitAttempts).toHaveLength(0);
				expect(await getSubmitAttempts(undoPage)).toHaveLength(0);
				expect(guard.blockedRequests).toHaveLength(0);
				expect(externalRequests).toHaveLength(0);
			} finally {
				await undoPage.close();
			}

			// 2. autoSaveAnswers captures eligible custom edits while excluding standard profile & sensitive fields
			const originalSettings = await extPage.evaluate(async () => {
				const res = await chrome.storage.local.get("settings");
				return res.settings as Record<string, unknown> | undefined;
			});

			const autoSavePage = await context.newPage();
			try {
				await extPage.evaluate(async (prev) => {
					await chrome.storage.local.set({
						settings: {
							...(prev ?? {}),
							autoSaveAnswers: true,
						},
					});
				}, originalSettings);

				const externalRequests: string[] = [];
				autoSavePage.on("request", (req) => {
					const reqUrl = req.url();
					if (!isAllowedOfflineRequestUrl(reqUrl, server.baseUrl)) {
						externalRequests.push(`${req.method()} ${reqUrl}`);
					}
				});

				const guard = await attachNeverSubmitGuard(autoSavePage, { strictLocalhost: true });
				await autoSavePage.goto(`${server.baseUrl}/lifecycle-autosave.html`, {
					waitUntil: "domcontentloaded",
				});

				await scanAndFillTab(context, extensionId, autoSavePage, { extPage });

				// Trusted user edits: eligible custom question + excluded standard profile & sensitive fields
				await autoSavePage.locator("#favorite_analytics_tool").fill("SQL, dbt, and Snowflake");
				await autoSavePage.locator("#first_name").fill("Pipo Edited");
				await autoSavePage.locator("#ssn_field").fill("123-45-6789");
				await autoSavePage.locator("#dob_field").fill("1995-04-12");

				// Trigger passive confirmation detection to flush auto-save without submitting the form
				await autoSavePage.evaluate(() => {
					(window as unknown as { __triggerConfirmation?: () => void }).__triggerConfirmation?.();
				});

				await expect
					.poll(
						async () =>
							extPage.evaluate(async () => {
								const res = (await chrome.storage.local.get("dictionary")) as {
									dictionary?: {
										entries?: Array<{ normalizedLabel?: string; answerValue?: string }>;
									};
								};
								return res.dictionary?.entries ?? [];
							}),
						{ timeout: 5_000 },
					)
					.toEqual(
						expect.arrayContaining([
							expect.objectContaining({
								normalizedLabel: "what is your preferred analytics stack",
								answerValue: "SQL, dbt, and Snowflake",
							}),
						]),
					);

				const savedEntries = await extPage.evaluate(async () => {
					const res = (await chrome.storage.local.get("dictionary")) as {
						dictionary?: {
							entries?: Array<{ normalizedLabel?: string; answerValue?: string }>;
						};
					};
					return res.dictionary?.entries ?? [];
				});

				expect(savedEntries.some((e) => e.normalizedLabel?.includes("first name"))).toBe(false);
				expect(savedEntries.some((e) => e.normalizedLabel?.includes("social security"))).toBe(
					false,
				);
				expect(savedEntries.some((e) => e.normalizedLabel?.includes("date of birth"))).toBe(false);
				expect(savedEntries.some((e) => e.answerValue === "123-45-6789")).toBe(false);

				expect(guard.submitAttempts).toHaveLength(0);
				expect(await getSubmitAttempts(autoSavePage)).toHaveLength(0);
				expect(guard.blockedRequests).toHaveLength(0);
				expect(externalRequests).toHaveLength(0);
			} finally {
				await autoSavePage.close();
				if (originalSettings) {
					await extPage.evaluate(async (prev) => {
						await chrome.storage.local.set({ settings: prev });
					}, originalSettings);
				}
			}

			await extPage.close();
		} finally {
			await cleanup();
			await server.close();
		}
	});
});

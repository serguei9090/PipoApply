import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type BrowserContext, type Page, chromium } from "@playwright/test";

export interface E2eEnvConfig {
	email: string;
	password: string;
	persistentProfileDir: string;
	liveUrls: {
		greenhouse: string;
		lever: string;
		ashby: string;
		workday: string;
	};
}

export function loadE2eEnv(rootDir = process.cwd()): E2eEnvConfig {
	const envPath = path.join(rootDir, ".env.e2e");
	const fileVars: Record<string, string> = {};
	if (fs.existsSync(envPath)) {
		const raw = fs.readFileSync(envPath, "utf-8");
		for (const line of raw.split(/\r?\n/)) {
			const trimmed = line.trim();
			if (!trimmed || trimmed.startsWith("#")) continue;
			const eqIdx = trimmed.indexOf("=");
			if (eqIdx <= 0) continue;
			const key = trimmed.slice(0, eqIdx).trim();
			const val = trimmed.slice(eqIdx + 1).trim();
			fileVars[key] = val;
		}
	}
	const getVar = (key: string, fallback = ""): string =>
		process.env[key] ?? fileVars[key] ?? fallback;

	return {
		email: getVar("E2E_TEST_EMAIL", "pipo.e2e.tester@example.com"),
		password: getVar("E2E_TEST_PASSWORD", ""),
		persistentProfileDir: getVar("E2E_PERSISTENT_PROFILE", ""),
		liveUrls: {
			greenhouse: getVar("E2E_LIVE_GREENHOUSE_URL"),
			lever: getVar("E2E_LIVE_LEVER_URL"),
			ashby: getVar("E2E_LIVE_ASHBY_URL"),
			workday: getVar("E2E_LIVE_WORKDAY_URL"),
		},
	};
}

export async function launchExtensionContext(options?: {
	persistentDir?: string;
}): Promise<{ context: BrowserContext; extensionId: string; cleanup: () => Promise<void> }> {
	const distPath = path.resolve(process.cwd(), "dist");
	if (!fs.existsSync(path.join(distPath, "manifest.json"))) {
		throw new Error("dist/manifest.json not found. Run `bun run build:extension` first.");
	}

	const isTemp = !options?.persistentDir;
	const userDataDir = options?.persistentDir
		? path.resolve(process.cwd(), options.persistentDir)
		: fs.mkdtempSync(path.join(os.tmpdir(), "pipo-e2e-"));

	const args = [
		`--disable-extensions-except=${distPath}`,
		`--load-extension=${distPath}`,
		"--no-sandbox",
	];
	if (process.env.CI === "true" || process.env.E2E_HEADLESS === "1") {
		args.push("--headless=new");
	}

	const context = await chromium.launchPersistentContext(userDataDir, {
		headless: false,
		args,
		viewport: { width: 1280, height: 840 },
	});

	let [sw] = context.serviceWorkers();
	if (!sw) {
		sw = await context.waitForEvent("serviceworker", { timeout: 15_000 });
	}
	const extensionId = new URL(sw.url()).hostname;

	return {
		context,
		extensionId,
		cleanup: async () => {
			await context.close();
			if (isTemp) {
				fs.rmSync(userDataDir, { recursive: true, force: true });
			}
		},
	};
}

export async function seedMockProfile(
	context: BrowserContext,
	extensionId: string,
	email: string,
): Promise<void> {
	const page = await context.newPage();
	await page.goto(`chrome-extension://${extensionId}/dashboard.html`, {
		waitUntil: "domcontentloaded",
	});
	await page.evaluate(async (testEmail) => {
		const mockProfile = {
			schemaVersion: 1,
			personal: {
				firstName: "Pipo",
				lastName: "Tester",
				preferredName: "Pipo",
				email: testEmail,
				phone: "+1 555-019-2026",
				phoneCountryCode: "+1",
				location: "Boston, MA",
				city: "Boston",
				state: "MA",
				country: "United States",
				postalCode: "02110",
				linkedinUrl: "https://www.linkedin.com/in/pipo-e2e-tester",
				githubUrl: "https://github.com/pipo-e2e-tester",
				portfolioUrl: "https://pipoapply.example.com",
				websiteUrl: "https://pipoapply.example.com",
				pronouns: "They/Them",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
				visaStatus: "US Citizen",
			},
			applicationDefaults: {
				startDate: "Immediately",
				noticePeriod: "2 weeks",
				salaryExpectation: "$140,000",
				referralSource: "Company Website",
				willingToRelocate: true,
				remotePreference: "Remote",
				previouslyEmployed: false,
				underNonCompete: false,
			},
			experience: [
				{
					id: "exp-e2e-1",
					company: "Acme Analytics",
					title: "Senior Data Analyst",
					location: "Boston, MA",
					startDate: "2022-03",
					endDate: "Present",
					current: true,
					bullets: ["Built SQL and dbt pipelines for executive reporting."],
				},
			],
			education: [
				{
					id: "edu-e2e-1",
					school: "State University",
					degree: "Bachelor of Science",
					fieldOfStudy: "Data Science",
					startDate: "2016-09",
					endDate: "2020-05",
					gpa: "3.8",
				},
			],
			eeo: {
				gender: "Decline to self-identify",
				raceEthnicity: "Decline to self-identify",
				hispanicLatino: "Decline to self-identify",
				veteranStatus: "I am not a protected veteran",
				disabilityStatus: "I do not wish to answer",
			},
			activeVariantId: "var-e2e-1",
			variants: [
				{
					id: "var-e2e-1",
					name: "Data Analyst Resume",
					fileName: "pipo_e2e_resume.pdf",
					blobKey: "",
					rawText: "Senior Data Analyst with 5 years of SQL, Python, dbt, Snowflake, and Looker.",
					skills: ["SQL", "Python", "dbt", "Snowflake", "Looker"],
					summary: "Senior Data Analyst",
					updatedAt: new Date().toISOString(),
				},
			],
		};

		await chrome.storage.local.set({
			profile: mockProfile,
			settings: {
				schemaVersion: 1,
				theme: "system",
				autoLogOnFill: false,
				autoSaveAnswers: false,
				showOverlay: true,
				aiProvider: "gemini",
				aiModel: "",
				apiKeys: {},
				onboardingCompleted: true,
			},
		});
	}, email);
	await page.close();
}

export interface NeverSubmitGuardHandle {
	blockedRequests: string[];
	submitAttempts: string[];
}

export async function attachNeverSubmitGuard(
	page: Page,
	options?: { allowAuthPosts?: boolean },
): Promise<NeverSubmitGuardHandle> {
	const handle: NeverSubmitGuardHandle = {
		blockedRequests: [],
		submitAttempts: [],
	};

	await page.route("**/*", async (route) => {
		const req = route.request();
		const method = req.method().toUpperCase();
		if (method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE") {
			const url = req.url();
			const isAuthUrl = /\/(login|signin|sign-in|auth|oauth|session|token)/i.test(url);
			if (options?.allowAuthPosts && isAuthUrl) {
				await route.continue();
				return;
			}
			handle.blockedRequests.push(`${method} ${url}`);
			await route.abort("blockedbyclient");
			return;
		}
		await route.continue();
	});

	await page.addInitScript(() => {
		(window as unknown as { __PIPO_E2E_SUBMIT_ATTEMPTS__: string[] }).__PIPO_E2E_SUBMIT_ATTEMPTS__ =
			[];
		document.addEventListener(
			"submit",
			(e) => {
				e.preventDefault();
				e.stopImmediatePropagation();
				const target = e.target as HTMLFormElement | null;
				(
					window as unknown as { __PIPO_E2E_SUBMIT_ATTEMPTS__: string[] }
				).__PIPO_E2E_SUBMIT_ATTEMPTS__.push(target?.id || target?.action || "form-submit");
			},
			true,
		);
	});

	return handle;
}

export interface E2eRunSummary {
	suite: string;
	timestamp: string;
	fieldsDetected: number;
	filledCount: number;
	missingRequired: number;
	fillRate: number;
	gateStatus: string;
	blockedSubmits: number;
	screenshotPath: string;
}

export async function captureE2eEvidence(
	page: Page,
	name: string,
	summary: Omit<E2eRunSummary, "timestamp" | "screenshotPath">,
): Promise<void> {
	const resultsDir = path.resolve(process.cwd(), "test-results");
	const screenshotsDir = path.join(resultsDir, "screenshots");
	fs.mkdirSync(screenshotsDir, { recursive: true });

	const screenshotPath = path.join(screenshotsDir, `${name}.png`);
	await page.screenshot({ path: screenshotPath, fullPage: true });

	const summaryPath = path.join(resultsDir, "e2e-summary.json");
	let existing: E2eRunSummary[] = [];
	if (fs.existsSync(summaryPath)) {
		try {
			existing = JSON.parse(fs.readFileSync(summaryPath, "utf-8")) as E2eRunSummary[];
		} catch {
			existing = [];
		}
	}
	existing.push({
		...summary,
		timestamp: new Date().toISOString(),
		screenshotPath: path.relative(process.cwd(), screenshotPath),
	});
	fs.writeFileSync(summaryPath, JSON.stringify(existing, null, 2));
}

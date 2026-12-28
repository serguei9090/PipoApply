import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type BrowserContext, type Page, type Worker, chromium } from "@playwright/test";
import type { FillCompleteMessage, ScanResultMessage } from "../../../src/core/messaging/protocol";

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

async function waitForInstallReadiness(
	sw: Worker,
	extensionId: string,
	isTemp: boolean,
	timeoutMs = 5_000,
): Promise<void> {
	const onboardingUrl = `chrome-extension://${extensionId}/dashboard.html#onboarding`;
	const deadline = Date.now() + timeoutMs;

	while (Date.now() < deadline) {
		try {
			const ready = await sw.evaluate(
				async ({ targetUrl, requireOnboardingTab }) => {
					const stored = await chrome.storage.local.get("profile");
					const hasProfile = Boolean(stored.profile && typeof stored.profile === "object");
					if (!hasProfile) return false;
					if (!requireOnboardingTab) return true;
					if (!chrome.tabs?.query) return true;
					const tabs = await chrome.tabs.query({});
					return tabs.some((tab) => tab.url === targetUrl || tab.pendingUrl === targetUrl);
				},
				{ targetUrl: onboardingUrl, requireOnboardingTab: isTemp },
			);
			if (ready) {
				return;
			}
		} catch {
			// Service worker may still be initializing; retry until deadline.
		}
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

export async function launchExtensionContext(options?: {
	persistentDir?: string;
	extensionDir?: string;
}): Promise<{ context: BrowserContext; extensionId: string; cleanup: () => Promise<void> }> {
	const resolvedDir = options?.extensionDir ?? process.env.PIPO_E2E_DIST_DIR ?? "dist";
	const distPath = path.resolve(process.cwd(), resolvedDir);
	if (!fs.existsSync(path.join(distPath, "manifest.json"))) {
		throw new Error(
			`${resolvedDir}/manifest.json not found. Run \`bun run build:extension\` first.`,
		);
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

	const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined;
	const context = await chromium.launchPersistentContext(userDataDir, {
		headless: false,
		...(executablePath ? { executablePath } : {}),
		args,
		viewport: { width: 1280, height: 840 },
	});

	let [sw] = context.serviceWorkers();
	if (!sw) {
		sw = await context.waitForEvent("serviceworker", { timeout: 15_000 });
	}
	const extensionId = new URL(sw.url()).hostname;
	await waitForInstallReadiness(sw, extensionId, isTemp);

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

export function buildMockProfile(email: string) {
	return {
		schemaVersion: 1,
		personal: {
			firstName: "Pipo",
			lastName: "Tester",
			preferredName: "Pipo",
			email,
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
				fileName: E2E_RESUME_FILE_NAME,
				mimeType: "application/pdf",
				fileSizeBytes: buildSyntheticPdfBytes("Synthetic E2E Resume Fixture").length,
				blobKey: E2E_RESUME_BLOB_KEY,
				coverLetterBlobKey: E2E_COVER_LETTER_BLOB_KEY,
				coverLetterFileName: E2E_COVER_LETTER_FILE_NAME,
				coverLetterMimeType: "application/pdf",
				coverLetterSizeBytes: buildSyntheticPdfBytes("Synthetic E2E Cover Letter Fixture").length,
				coverLetterText:
					"Dear Hiring Team, I am excited to apply for the Data Analyst role with 5 years of SQL, Python, and dbt experience.",
				rawText: "Senior Data Analyst with 5 years of SQL, Python, dbt, Snowflake, and Looker.",
				skills: ["SQL", "Python", "dbt", "Snowflake", "Looker"],
				summary: "Senior Data Analyst",
				createdAt: new Date().toISOString(),
				updatedAt: new Date().toISOString(),
			},
		],
	};
}

const E2E_BLOB_VAULT_DB_NAME = "pipoapply-vault";
const E2E_BLOB_VAULT_STORE_NAME = "resumes";
const E2E_BLOB_VAULT_DB_VERSION = 1;
const E2E_RESUME_BLOB_KEY = "blob-e2e-resume-1";
const E2E_COVER_LETTER_BLOB_KEY = "blob-e2e-cover-letter-1";
const E2E_RESUME_FILE_NAME = "pipo_e2e_resume.pdf";
const E2E_COVER_LETTER_FILE_NAME = "pipo_e2e_cover_letter.pdf";

function buildSyntheticPdfBytes(title: string): number[] {
	const safeTitle = title.replace(/[()\\]/g, "");
	const pdfText = [
		"%PDF-1.4",
		"1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
		"2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
		"3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >> endobj",
		`4 0 obj << /Length ${safeTitle.length + 28} >> stream`,
		`BT /F1 12 Tf 72 720 Td (${safeTitle}) Tj ET`,
		"endstream endobj",
		"%%EOF",
		"",
	].join("\n");
	return Array.from(new TextEncoder().encode(pdfText));
}

export async function seedMockProfile(
	context: BrowserContext,
	extensionId: string,
	email: string,
): Promise<void> {
	const mockProfile = buildMockProfile(email);
	const resumePdfBytes = buildSyntheticPdfBytes("Synthetic E2E Resume Fixture");
	const coverLetterPdfBytes = buildSyntheticPdfBytes("Synthetic E2E Cover Letter Fixture");
	const onboardingUrl = `chrome-extension://${extensionId}/dashboard.html#onboarding`;
	const page = await context.newPage();
	try {
		await page.goto(`chrome-extension://${extensionId}/dashboard.html`, {
			waitUntil: "domcontentloaded",
		});
		await page.evaluate(
			async ({
				profileToSeed,
				targetOnboardingUrl,
				dbName,
				storeName,
				dbVersion,
				resumeRecord,
				coverLetterRecord,
			}) => {
				await chrome.storage.local.set({
					profile: profileToSeed,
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

				const db = await new Promise<IDBDatabase>((resolve, reject) => {
					const request = indexedDB.open(dbName, dbVersion);
					request.onupgradeneeded = () => {
						const upgradeDb = request.result;
						if (!upgradeDb.objectStoreNames.contains(storeName)) {
							upgradeDb.createObjectStore(storeName, { keyPath: "key" });
						}
					};
					request.onsuccess = () => resolve(request.result);
					request.onerror = () =>
						reject(request.error ?? new Error("Failed to open IndexedDB vault"));
				});

				try {
					const nowIso = new Date().toISOString();
					const records = [resumeRecord, coverLetterRecord].map((rec) => {
						const buffer = Uint8Array.from(rec.bytes).buffer;
						return {
							key: rec.key,
							fileName: rec.fileName,
							mimeType: "application/pdf",
							sizeBytes: buffer.byteLength,
							data: buffer,
							updatedAt: nowIso,
						};
					});

					await new Promise<void>((resolve, reject) => {
						const tx = db.transaction(storeName, "readwrite");
						const store = tx.objectStore(storeName);
						for (const record of records) {
							store.put(record);
						}
						tx.oncomplete = () => resolve();
						tx.onerror = () =>
							reject(tx.error ?? new Error("Failed to seed PDF blobs in IndexedDB vault"));
					});
				} finally {
					db.close();
				}

				if (chrome.tabs?.query && chrome.tabs?.remove) {
					const currentTab = chrome.tabs.getCurrent ? await chrome.tabs.getCurrent() : undefined;
					const tabs = await chrome.tabs.query({});
					const onboardingTabIds = tabs
						.filter(
							(tab) =>
								typeof tab.id === "number" &&
								tab.id !== currentTab?.id &&
								(tab.url === targetOnboardingUrl || tab.pendingUrl === targetOnboardingUrl),
						)
						.map((tab) => tab.id as number);
					if (onboardingTabIds.length > 0) {
						await chrome.tabs.remove(onboardingTabIds);
					}
				}
			},
			{
				profileToSeed: mockProfile,
				targetOnboardingUrl: onboardingUrl,
				dbName: E2E_BLOB_VAULT_DB_NAME,
				storeName: E2E_BLOB_VAULT_STORE_NAME,
				dbVersion: E2E_BLOB_VAULT_DB_VERSION,
				resumeRecord: {
					key: E2E_RESUME_BLOB_KEY,
					fileName: E2E_RESUME_FILE_NAME,
					bytes: resumePdfBytes,
				},
				coverLetterRecord: {
					key: E2E_COVER_LETTER_BLOB_KEY,
					fileName: E2E_COVER_LETTER_FILE_NAME,
					bytes: coverLetterPdfBytes,
				},
			},
		);

		const persisted = await page.evaluate(
			async ({ expectedEmail, expectedFirstName, dbName, storeName, dbVersion, expectedKeys }) => {
				const stored = await chrome.storage.local.get("profile");
				const profile = stored.profile as
					| { personal?: { email?: string; firstName?: string } }
					| undefined;
				if (
					profile?.personal?.email !== expectedEmail ||
					profile?.personal?.firstName !== expectedFirstName
				) {
					return false;
				}

				const db = await new Promise<IDBDatabase>((resolve, reject) => {
					const request = indexedDB.open(dbName, dbVersion);
					request.onsuccess = () => resolve(request.result);
					request.onerror = () =>
						reject(request.error ?? new Error("Failed to open IndexedDB vault for verification"));
				});
				try {
					for (const key of expectedKeys) {
						const record = await new Promise<{ sizeBytes?: number } | undefined>(
							(resolve, reject) => {
								const tx = db.transaction(storeName, "readonly");
								const req = tx.objectStore(storeName).get(key);
								req.onsuccess = () => resolve(req.result as { sizeBytes?: number } | undefined);
								req.onerror = () =>
									reject(req.error ?? new Error(`Failed to read vault blob ${key}`));
							},
						);
						if (!record || !record.sizeBytes || record.sizeBytes <= 0) {
							return false;
						}
					}
				} finally {
					db.close();
				}
				return true;
			},
			{
				expectedEmail: mockProfile.personal.email,
				expectedFirstName: mockProfile.personal.firstName,
				dbName: E2E_BLOB_VAULT_DB_NAME,
				storeName: E2E_BLOB_VAULT_STORE_NAME,
				dbVersion: E2E_BLOB_VAULT_DB_VERSION,
				expectedKeys: [E2E_RESUME_BLOB_KEY, E2E_COVER_LETTER_BLOB_KEY],
			},
		);

		if (!persisted) {
			throw new Error(
				`Seeded mock profile or PDF blobs did not persist for ${mockProfile.personal.email}`,
			);
		}
	} finally {
		await page.close();
	}
}

export interface ScanAndFillTabResult {
	tabId: number;
	scan: ScanResultMessage;
	fill: FillCompleteMessage;
	fieldsDetected: number;
	filledCount: number;
	missingRequired: number;
	fillRate: number;
	gateStatus: "ready" | "login_wall" | "captcha_blocked" | "blocked";
}

export async function resolveTabIdForUrl(extPage: Page, targetUrl: string): Promise<number> {
	const deadline = Date.now() + 10_000;
	while (Date.now() < deadline) {
		const tabId = await extPage.evaluate(async (urlToFind) => {
			const tabs = await chrome.tabs.query({});
			const exact = tabs.find((t) => t.url === urlToFind && typeof t.id === "number");
			if (exact?.id !== undefined) return exact.id;
			const prefix = tabs.find(
				(t) => typeof t.url === "string" && t.url.startsWith(urlToFind) && typeof t.id === "number",
			);
			if (prefix?.id !== undefined) return prefix.id;
			try {
				const parsed = new URL(urlToFind);
				const base = `${parsed.origin}${parsed.pathname}`;
				const byPath = tabs.find(
					(t) => typeof t.url === "string" && t.url.startsWith(base) && typeof t.id === "number",
				);
				if (byPath?.id !== undefined) return byPath.id;
			} catch {
				// Ignore invalid URL parse.
			}
			return null;
		}, targetUrl);
		if (tabId !== null) {
			return tabId;
		}
		await extPage.waitForTimeout(100);
	}
	throw new Error(`Could not resolve Chrome tab ID for URL: ${targetUrl}`);
}

export async function scanAndFillTab(
	context: BrowserContext,
	extensionId: string,
	targetPage: Page,
	options?: {
		variantId?: string | null;
		overwriteExisting?: boolean;
		ignoreGate?: boolean;
		extPage?: Page;
	},
): Promise<ScanAndFillTabResult> {
	const ownedExtPage = !options?.extPage;
	const extPage = options?.extPage ?? (await context.newPage());
	if (ownedExtPage) {
		await extPage.goto(`chrome-extension://${extensionId}/dashboard.html`, {
			waitUntil: "domcontentloaded",
		});
	}

	try {
		const tabId = await resolveTabIdForUrl(extPage, targetPage.url());

		const scan = (await extPage.evaluate(async (targetTabId) => {
			return chrome.runtime.sendMessage({
				type: "SCAN_FRAME",
				tabId: targetTabId,
			});
		}, tabId)) as ScanResultMessage | undefined;

		if (!scan || scan.type !== "SCAN_RESULT" || !scan.summary) {
			throw new Error(
				`SCAN_FRAME did not return a valid ScanResultMessage for tab ${tabId}: ${JSON.stringify(scan)}`,
			);
		}

		const fill = (await extPage.evaluate(
			async (payload) => {
				return chrome.runtime.sendMessage({
					type: "FILL_FRAME",
					tabId: payload.tabId,
					variantId: payload.variantId,
					overwriteExisting: payload.overwriteExisting,
					...(typeof payload.ignoreGate === "boolean" ? { ignoreGate: payload.ignoreGate } : {}),
				});
			},
			{
				tabId,
				variantId: options?.variantId ?? null,
				overwriteExisting: options?.overwriteExisting ?? false,
				ignoreGate: options?.ignoreGate,
			},
		)) as FillCompleteMessage | undefined;

		if (!fill || fill.type !== "FILL_COMPLETE") {
			throw new Error(
				`FILL_FRAME did not return a valid FillCompleteMessage for tab ${tabId}: ${JSON.stringify(fill)}`,
			);
		}

		await targetPage.bringToFront();

		const postFillFieldCount =
			typeof fill.summary?.fieldCount === "number" && fill.summary.fieldCount > 0
				? fill.summary.fieldCount
				: 0;
		const fieldsDetected =
			postFillFieldCount > 0
				? Math.max(postFillFieldCount, fill.filledCount)
				: fill.totalCount > 0
					? fill.totalCount
					: scan.summary.fieldCount;
		const filledCount = fill.filledCount;
		const missingRequired = Array.isArray(fill.missingFields) ? fill.missingFields.length : 0;
		const fillRate = fieldsDetected > 0 ? Math.round((filledCount / fieldsDetected) * 100) : 0;

		let gateStatus: ScanAndFillTabResult["gateStatus"] = "ready";
		if (fill.hasCaptcha || scan.summary.hasCaptcha) {
			gateStatus = "captcha_blocked";
		} else if (fill.hasLoginWall || scan.summary.hasLoginWall) {
			gateStatus = "login_wall";
		} else if (fill.blockedByGate) {
			gateStatus = "blocked";
		}

		return {
			tabId,
			scan,
			fill,
			fieldsDetected,
			filledCount,
			missingRequired,
			fillRate,
			gateStatus,
		};
	} finally {
		if (ownedExtPage) {
			await extPage.close();
		}
	}
}

export interface FillCompleteCaptureHandle {
	waitForNext: (options?: { timeoutMs?: number }) => Promise<FillCompleteMessage>;
	getCaptured: () => Promise<FillCompleteMessage[]>;
	stop: () => Promise<void>;
}

export async function captureFillCompleteMessages(
	extPage: Page,
	options?: { tabId?: number },
): Promise<FillCompleteCaptureHandle> {
	const captureId = `pipo_fill_capture_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
	const targetTabId = typeof options?.tabId === "number" ? options.tabId : null;

	await extPage.evaluate(
		({ id, tabId }) => {
			type CaptureEntry = {
				queue: FillCompleteMessage[];
				captured: FillCompleteMessage[];
				waiters: Array<(msg: FillCompleteMessage) => void>;
				listener: (message: unknown, sender: chrome.runtime.MessageSender) => undefined;
			};
			const win = window as unknown as {
				__PIPO_E2E_FILL_CAPTURES__?: Record<string, CaptureEntry>;
			};
			win.__PIPO_E2E_FILL_CAPTURES__ ??= {};

			const entry: CaptureEntry = {
				queue: [],
				captured: [],
				waiters: [],
				listener: (message, sender) => {
					if (!message || typeof message !== "object") return undefined;
					const candidate = message as FillCompleteMessage;
					if (candidate.type !== "FILL_COMPLETE") return undefined;
					const msgTabId = typeof sender.tab?.id === "number" ? sender.tab.id : candidate.tabId;
					if (tabId !== null && msgTabId !== tabId) return undefined;

					entry.captured.push(candidate);
					const nextWaiter = entry.waiters.shift();
					if (nextWaiter) {
						nextWaiter(candidate);
					} else {
						entry.queue.push(candidate);
					}
					return undefined;
				},
			};

			win.__PIPO_E2E_FILL_CAPTURES__[id] = entry;
			chrome.runtime.onMessage.addListener(entry.listener);
		},
		{ id: captureId, tabId: targetTabId },
	);

	return {
		waitForNext: async (waitOptions) => {
			const timeoutMs = waitOptions?.timeoutMs ?? 15_000;
			return extPage.evaluate(
				({ id, timeout }) =>
					new Promise<FillCompleteMessage>((resolve, reject) => {
						const win = window as unknown as {
							__PIPO_E2E_FILL_CAPTURES__?: Record<
								string,
								{
									queue: FillCompleteMessage[];
									waiters: Array<(msg: FillCompleteMessage) => void>;
								}
							>;
						};
						const entry = win.__PIPO_E2E_FILL_CAPTURES__?.[id];
						if (!entry) {
							reject(new Error(`FILL_COMPLETE capture "${id}" is not active.`));
							return;
						}
						const queued = entry.queue.shift();
						if (queued) {
							resolve(queued);
							return;
						}
						let settled = false;
						const timer = window.setTimeout(() => {
							if (settled) return;
							settled = true;
							const idx = entry.waiters.indexOf(onMessage);
							if (idx >= 0) entry.waiters.splice(idx, 1);
							reject(new Error(`Timed out after ${timeout}ms waiting for FILL_COMPLETE message.`));
						}, timeout);
						const onMessage = (msg: FillCompleteMessage) => {
							if (settled) return;
							settled = true;
							window.clearTimeout(timer);
							resolve(msg);
						};
						entry.waiters.push(onMessage);
					}),
				{ id: captureId, timeout: timeoutMs },
			);
		},
		getCaptured: async () =>
			extPage.evaluate((id) => {
				const win = window as unknown as {
					__PIPO_E2E_FILL_CAPTURES__?: Record<string, { captured: FillCompleteMessage[] }>;
				};
				return win.__PIPO_E2E_FILL_CAPTURES__?.[id]?.captured ?? [];
			}, captureId),
		stop: async () => {
			await extPage.evaluate((id) => {
				const win = window as unknown as {
					__PIPO_E2E_FILL_CAPTURES__?: Record<
						string,
						{
							listener: (message: unknown, sender: chrome.runtime.MessageSender) => undefined;
						}
					>;
				};
				const entry = win.__PIPO_E2E_FILL_CAPTURES__?.[id];
				if (entry) {
					chrome.runtime.onMessage.removeListener(entry.listener);
					delete win.__PIPO_E2E_FILL_CAPTURES__?.[id];
				}
			}, captureId);
		},
	};
}

export async function getSubmitAttempts(page: Page): Promise<string[]> {
	return page.evaluate(
		() =>
			(window as unknown as { __PIPO_E2E_SUBMIT_ATTEMPTS__?: string[] })
				.__PIPO_E2E_SUBMIT_ATTEMPTS__ ?? [],
	);
}

export interface NeverSubmitGuardHandle {
	blockedRequests: string[];
	submitAttempts: string[];
}

export interface NeverSubmitGuardOptions {
	allowAuthPosts?: boolean;
	strictLocalhost?: boolean;
	allowedOrigins?: readonly string[];
}

const AUTH_PATH_SEGMENTS = new Set([
	"login",
	"signin",
	"sign-in",
	"auth",
	"oauth",
	"oauth2",
	"session",
	"token",
	"sso",
	"authorize",
]);

const EXCLUDED_SUBMIT_SEGMENTS = new Set([
	"apply",
	"application",
	"applications",
	"submit",
	"submission",
	"submissions",
]);

const MUTATING_HTTP_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function isAllowedAuthPostUrl(rawUrl: string): boolean {
	try {
		const parsed = new URL(rawUrl);
		const segments = parsed.pathname.toLowerCase().split("/").filter(Boolean);
		if (segments.some((segment) => EXCLUDED_SUBMIT_SEGMENTS.has(segment))) {
			return false;
		}
		return segments.some((segment) => AUTH_PATH_SEGMENTS.has(segment));
	} catch {
		return false;
	}
}

interface ContextGuardState {
	activeHandle: NeverSubmitGuardHandle;
	options: NeverSubmitGuardOptions;
}

const contextGuardStates = new WeakMap<BrowserContext, ContextGuardState>();

function isAllowedStrictOriginUrl(rawUrl: string, options: NeverSubmitGuardOptions): boolean {
	try {
		const parsed = new URL(rawUrl);
		if (
			parsed.protocol === "chrome-extension:" ||
			parsed.protocol === "data:" ||
			parsed.protocol === "blob:" ||
			parsed.protocol === "about:"
		) {
			return true;
		}
		if (options.strictLocalhost && parsed.hostname === "127.0.0.1") {
			return true;
		}
		if (options.allowedOrigins && options.allowedOrigins.length > 0) {
			return options.allowedOrigins.includes(parsed.origin);
		}
		return false;
	} catch {
		return false;
	}
}

export async function attachNeverSubmitGuard(
	page: Page,
	options?: NeverSubmitGuardOptions,
): Promise<NeverSubmitGuardHandle> {
	const handle: NeverSubmitGuardHandle = {
		blockedRequests: [],
		submitAttempts: [],
	};
	const normalizedOptions: NeverSubmitGuardOptions = { ...(options ?? {}) };
	const context = page.context();
	const existingState = contextGuardStates.get(context);

	if (existingState) {
		existingState.activeHandle = handle;
		existingState.options = normalizedOptions;
		return handle;
	}

	const state: ContextGuardState = {
		activeHandle: handle,
		options: normalizedOptions,
	};
	contextGuardStates.set(context, state);

	await context.route("**/*", async (route) => {
		const req = route.request();
		const method = req.method().toUpperCase();
		const url = req.url();
		const currentOptions = state.options;

		if (
			url.startsWith("chrome-extension://") ||
			url.startsWith("data:") ||
			url.startsWith("blob:") ||
			url.startsWith("about:")
		) {
			await route.continue();
			return;
		}

		const enforceOriginAllowlist =
			Boolean(currentOptions.strictLocalhost) ||
			Boolean(currentOptions.allowedOrigins && currentOptions.allowedOrigins.length > 0);

		if (enforceOriginAllowlist && !isAllowedStrictOriginUrl(url, currentOptions)) {
			state.activeHandle.blockedRequests.push(`${method} ${url}`);
			await route.abort("blockedbyclient");
			return;
		}

		if (MUTATING_HTTP_METHODS.has(method)) {
			if (currentOptions.allowAuthPosts && isAllowedAuthPostUrl(url)) {
				await route.continue();
				return;
			}
			state.activeHandle.blockedRequests.push(`${method} ${url}`);
			await route.abort("blockedbyclient");
			return;
		}

		await route.continue();
	});

	await context.exposeBinding("__pipoE2eRecordSubmitAttempt", (_source, detail: unknown) => {
		const entry = typeof detail === "string" && detail.length > 0 ? detail : "form-submit";
		state.activeHandle.submitAttempts.push(entry);
	});

	await context.addInitScript(() => {
		if (window.location.protocol === "chrome-extension:") {
			return;
		}

		const win = window as unknown as {
			__PIPO_E2E_SUBMIT_ATTEMPTS__?: string[];
			__PIPO_E2E_GUARD_INSTALLED__?: boolean;
			__pipoE2eRecordSubmitAttempt?: (detail: string) => Promise<void> | void;
		};

		win.__PIPO_E2E_SUBMIT_ATTEMPTS__ = [];
		if (win.__PIPO_E2E_GUARD_INSTALLED__) {
			return;
		}
		win.__PIPO_E2E_GUARD_INSTALLED__ = true;

		const recordAttempt = (detail: string) => {
			if (!Array.isArray(win.__PIPO_E2E_SUBMIT_ATTEMPTS__)) {
				win.__PIPO_E2E_SUBMIT_ATTEMPTS__ = [];
			}
			win.__PIPO_E2E_SUBMIT_ATTEMPTS__.push(detail);
			try {
				void win.__pipoE2eRecordSubmitAttempt?.(detail);
			} catch {
				// Ignore binding errors during teardown.
			}
		};

		const describeForm = (form: HTMLFormElement | null | undefined): string =>
			form?.id || form?.getAttribute("action") || "form";

		const onSubmitEvent = (event: Event) => {
			event.preventDefault();
			event.stopImmediatePropagation();
			const target = event.target as HTMLFormElement | null;
			recordAttempt(`submit:${describeForm(target)}`);
		};

		const isSubmitControl = (el: Element): boolean => {
			if (el instanceof HTMLInputElement) {
				const inputType = (el.getAttribute("type") ?? "").toLowerCase();
				return inputType === "submit" || inputType === "image";
			}
			if (el instanceof HTMLButtonElement) {
				const attrType = el.getAttribute("type")?.toLowerCase();
				if (attrType === "submit") return true;
				if (!attrType && el.form) return true;
				return false;
			}
			return false;
		};

		const findSubmitControl = (event: Event): Element | null => {
			const path = typeof event.composedPath === "function" ? event.composedPath() : [];
			for (const node of path) {
				if (node instanceof Element && isSubmitControl(node)) {
					return node;
				}
			}
			if (event.target instanceof Element) {
				const match = event.target.closest('button, input[type="submit"], input[type="image"]');
				if (match && isSubmitControl(match)) {
					return match;
				}
			}
			return null;
		};

		const onClickEvent = (event: Event) => {
			const control = findSubmitControl(event);
			if (!control) return;
			event.preventDefault();
			event.stopImmediatePropagation();
			const label =
				control.id ||
				control.getAttribute("name") ||
				control.textContent?.trim() ||
				"submit-button";
			recordAttempt(`submit-click:${label}`);
		};

		const guardRoot = (root: Document | ShadowRoot) => {
			root.addEventListener("submit", onSubmitEvent, true);
			root.addEventListener("click", onClickEvent, true);
		};

		guardRoot(document);

		const originalAttachShadow = Element.prototype.attachShadow;
		Element.prototype.attachShadow = function patchedAttachShadow(
			init: ShadowRootInit,
		): ShadowRoot {
			const shadowRoot = originalAttachShadow.call(this, init);
			guardRoot(shadowRoot);
			return shadowRoot;
		};

		HTMLFormElement.prototype.submit = function patchedSubmit(): void {
			recordAttempt(`form.submit:${describeForm(this)}`);
		};

		HTMLFormElement.prototype.requestSubmit = function patchedRequestSubmit(
			submitter?: HTMLElement | null,
		): void {
			const suffix = submitter?.id ? `#${submitter.id}` : "";
			recordAttempt(`form.requestSubmit:${describeForm(this)}${suffix}`);
		};

		if (typeof navigator.sendBeacon === "function") {
			navigator.sendBeacon = function patchedSendBeacon(
				url: string | URL,
				_data?: BodyInit | null,
			): boolean {
				recordAttempt(`navigator.sendBeacon:${String(url)}`);
				return false;
			};
		}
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

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { getMatchBadgeVariant } from "../../src/components/common";
import {
	MAX_JOB_DESCRIPTION_CHARS,
	distillDom,
	extractJobKeywords,
	getMatchScoreBand,
	prepareResumeIndex,
	scorePreparedResumeAgainstJd,
	scoreResumeAgainstJd,
} from "../../src/core/engine";
import {
	type ApplicationHistoryEntry,
	ApplicationHistoryEntrySchema,
	CandidateProfileSchema,
	DictionaryStoreSchema,
	ExtensionSettingsSchema,
	type FrameScanSummary,
	FrameScanSummarySchema,
	type HistoryStore,
	HistoryStoreSchema,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";
import { SidePanelApp } from "../../src/entrypoints/sidepanel/SidePanelApp";
import { HistoryView } from "../../src/features/history/components/HistoryView";

function parseHtmlDocument(html: string): Document {
	const win = new Window();
	win.document.write(html);
	win.document.close();
	return win.document as unknown as Document;
}

async function flushMicrotasks(): Promise<void> {
	for (let i = 0; i < 6; i += 1) {
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
	}
}

function findButtonByText(container: HTMLElement, text: string): HTMLButtonElement {
	const buttons = Array.from(container.querySelectorAll("button"));
	const button = buttons.find((el) => el.textContent?.trim().includes(text));
	if (!button) {
		throw new Error(
			`Button containing "${text}" not found. Available: ${buttons.map((b) => b.textContent?.trim()).join(", ")}`,
		);
	}
	return button;
}

describe("DOM job description extraction across ATS adapters", () => {
	it("extracts clean Greenhouse job description and excludes form/script noise", () => {
		const doc = parseHtmlDocument(`
			<!doctype html>
			<html>
			<body>
				<div id="grnhse_app">
					<div class="job-post-header">
						<h1 class="app-title">Senior Analytics Engineer</h1>
						<span class="company-name">at Acme Data</span>
					</div>
					<div id="content">
						<div class="job__description">
							<script>window.__tracking = true;</script>
							<h2>About the Role</h2>
							<p>We are looking for an Analytics Engineer with strong SQL, dbt, Python, and Snowflake skills.</p>
							<ul>
								<li>Build reliable data modeling pipelines in dbt and Airflow.</li>
								<li>Partner with stakeholders on Looker dashboards.</li>
							</ul>
						</div>
						<form id="application_form">
							<label for="first_name">First Name</label>
							<input id="first_name" type="text" />
						</form>
					</div>
				</div>
			</body>
			</html>
		`);

		const summary = distillDom(doc, "https://boards.greenhouse.io/acmedata/jobs/987654", 0);
		expect(summary.atsPlatform).toBe("greenhouse");
		expect(summary.jobDescription).toContain("SQL, dbt, Python, and Snowflake");
		expect(summary.jobDescription).toContain("Looker dashboards");
		expect(summary.jobDescription).not.toContain("__tracking");
		expect(summary.jobDescription).not.toContain("First Name");
	});

	it("extracts Lever job description from posting sections", () => {
		const doc = parseHtmlDocument(`
			<!doctype html>
			<html>
			<body>
				<div class="posting-headline"><h2>Staff Backend Engineer</h2></div>
				<div class="section-wrapper">
					<div class="section" data-qa="job-description">
						<p>Design distributed systems in Go, PostgreSQL, Kafka, and Kubernetes on AWS.</p>
					</div>
					<div class="section posting-requirements">
						<ul>
							<li>Experience with Docker, Terraform, and CI/CD pipelines.</li>
						</ul>
					</div>
				</div>
				<form class="application-form" data-qa="application-form">
					<input name="email" type="email" />
				</form>
			</body>
			</html>
		`);

		const summary = distillDom(doc, "https://jobs.lever.co/nimbus/abc-123/apply", 0);
		expect(summary.atsPlatform).toBe("lever");
		expect(summary.jobDescription).toContain("Go, PostgreSQL, Kafka, and Kubernetes");
		expect(summary.jobDescription).toContain("Docker, Terraform, and CI/CD");
	});

	it("extracts Ashby job description", () => {
		const doc = parseHtmlDocument(`
			<!doctype html>
			<html>
			<body>
				<h1 class="ashby-job-posting-heading">Frontend Engineer</h1>
				<div class="ashby-job-posting-brief-description">
					<p>Build modern web apps using TypeScript, React, Next.js, Tailwind CSS, and Playwright.</p>
				</div>
				<form class="ashby-application-form-container">
					<input id="_systemfield_email" type="email" />
				</form>
			</body>
			</html>
		`);

		const summary = distillDom(doc, "https://jobs.ashbyhq.com/novalabs/job-42/application", 0);
		expect(summary.atsPlatform).toBe("ashby");
		expect(summary.jobDescription).toContain("TypeScript, React, Next.js, Tailwind CSS");
	});

	it("extracts Workday job description", () => {
		const doc = parseHtmlDocument(`
			<!doctype html>
			<html>
			<body>
				<div data-automation-id="workdayApplication">
					<h1 data-automation-id="jobPostingHeader">Data Scientist</h1>
					<div data-automation-id="jobPostingDescription">
						<p>Apply Python, PyTorch, SQL, and statistical analysis to large-scale experimentation and A/B testing.</p>
					</div>
					<input id="email" data-automation-id="email" type="email" />
				</div>
			</body>
			</html>
		`);

		const summary = distillDom(
			doc,
			"https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Remote/Data-Scientist_JR-100",
			0,
		);
		expect(summary.atsPlatform).toBe("workday");
		expect(summary.jobDescription).toContain("Python, PyTorch, SQL");
		expect(summary.jobDescription).toContain("A/B testing");
	});

	it("truncates extracted job description to MAX_JOB_DESCRIPTION_CHARS (8,000)", () => {
		const longText = "Python TypeScript Kubernetes ".repeat(500);
		expect(longText.length).toBeGreaterThan(MAX_JOB_DESCRIPTION_CHARS);

		const doc = parseHtmlDocument(`
			<!doctype html>
			<html>
			<body>
				<h1>Platform Engineer</h1>
				<div class="job-description">${longText}</div>
			</body>
			</html>
		`);

		const summary = distillDom(doc, "https://example.com/careers/platform", 0);
		expect(summary.jobDescription.length).toBeLessThanOrEqual(MAX_JOB_DESCRIPTION_CHARS);
		expect(summary.jobDescription.length).toBeGreaterThan(7_500);
	});

	it("returns empty jobDescription when a page has only form fields and no JD prose", () => {
		const doc = parseHtmlDocument(`
			<!doctype html>
			<html>
			<body>
				<form>
					<label for="email">Email</label>
					<input id="email" type="email" />
				</form>
			</body>
			</html>
		`);

		const summary = distillDom(doc, "https://example.com/apply", 0);
		expect(summary.jobDescription).toBe("");
	});
});

describe("Deterministic local keyword scorer", () => {
	it("maps scores to Green (>=80), Yellow (71-79), Red (<=70), and unavailable (null)", () => {
		expect(getMatchScoreBand(100)).toBe("high");
		expect(getMatchScoreBand(80)).toBe("high");
		expect(getMatchScoreBand(79)).toBe("medium");
		expect(getMatchScoreBand(71)).toBe("medium");
		expect(getMatchScoreBand(70)).toBe("low");
		expect(getMatchScoreBand(0)).toBe("low");
		expect(getMatchScoreBand(null)).toBe("unavailable");
	});

	it("maps match score boundaries and non-finite/nullish values to canonical BadgeVariant values", () => {
		expect(getMatchBadgeVariant(100)).toBe("success");
		expect(getMatchBadgeVariant(80)).toBe("success");
		expect(getMatchBadgeVariant(79)).toBe("warning");
		expect(getMatchBadgeVariant(71)).toBe("warning");
		expect(getMatchBadgeVariant(70)).toBe("danger");
		expect(getMatchBadgeVariant(0)).toBe("danger");
		expect(getMatchBadgeVariant(null)).toBe("neutral");
		expect(getMatchBadgeVariant(undefined)).toBe("neutral");
		expect(getMatchBadgeVariant(Number.NaN)).toBe("neutral");
	});

	it("extracts special-token skills and multi-word phrases deterministically", () => {
		const jd = `
			We are hiring a Full Stack Engineer proficient in TypeScript, Node.js, React,
			PostgreSQL, C++, CI/CD, and Distributed Systems.
		`;
		const keywords = extractJobKeywords(jd);
		expect(keywords).toContain("TypeScript");
		expect(keywords).toContain("Node.js");
		expect(keywords).toContain("React");
		expect(keywords).toContain("PostgreSQL");
		expect(keywords).toContain("C++");
		expect(keywords).toContain("CI/CD");
		expect(keywords).toContain("Distributed Systems");
	});

	it("scores high-fit vs low-fit variants accurately and runs well under 100ms", () => {
		const jd = `
			Senior Analytics Engineer. Required skills: SQL, Python, dbt, Snowflake, Airflow,
			Looker, Data Modeling, AWS, Docker, Git.
		`;

		const strongVariant = {
			summary: "Analytics Engineer specializing in modern data stacks",
			skills: ["SQL", "Python", "dbt", "Snowflake", "Airflow", "Looker", "AWS", "Docker", "Git"],
			rawText:
				"Built Data Modeling pipelines with dbt, SQL, Python, Snowflake, Airflow, Looker, AWS, Docker, and Git.",
		};
		const weakVariant = {
			summary: "Mobile iOS developer",
			skills: ["Swift", "Figma"],
			rawText: "Developed iOS apps using Swift and Figma with Git.",
		};

		const start = performance.now();
		const strongResult = scoreResumeAgainstJd(jd, strongVariant);
		const weakResult = scoreResumeAgainstJd(jd, weakVariant);
		const elapsedMs = performance.now() - start;

		expect(elapsedMs).toBeLessThan(100);
		expect(strongResult.score).toBeGreaterThanOrEqual(80);
		expect(strongResult.band).toBe("high");
		expect(strongResult.matchedKeywords).toContain("SQL");
		expect(strongResult.matchedKeywords).toContain("dbt");

		expect(weakResult.score).not.toBeNull();
		expect(weakResult.score ?? 100).toBeLessThanOrEqual(70);
		expect(weakResult.band).toBe("low");
		expect(weakResult.missingKeywords).toContain("Snowflake");
		expect(weakResult.missingKeywords).toContain("Python");
	});

	it("returns neutral unavailable state when JD is empty or variant rawText is empty", () => {
		const noJd = scoreResumeAgainstJd("", {
			summary: "Engineer",
			skills: ["TypeScript"],
			rawText: "TypeScript React Node.js",
		});
		expect(noJd.score).toBeNull();
		expect(noJd.band).toBe("unavailable");
		expect(noJd.reason).toBe("no_jd");

		const noResumeText = scoreResumeAgainstJd("We need Python, SQL, and dbt.", {
			summary: "",
			skills: [],
			rawText: "   ",
		});
		expect(noResumeText.score).toBeNull();
		expect(noResumeText.band).toBe("unavailable");
		expect(noResumeText.reason).toBe("no_resume_text");

		const preparedNull = prepareResumeIndex({ summary: "", skills: [], rawText: "   " });
		expect(preparedNull).toBeNull();
		expect(scorePreparedResumeAgainstJd("", preparedNull)).toEqual(noJd);
		expect(scorePreparedResumeAgainstJd("We need Python, SQL, and dbt.", preparedNull)).toEqual(
			noResumeText,
		);
	});

	it("keeps exact parity between scoreResumeAgainstJd and scorePreparedResumeAgainstJd across overlapping phrases, punctuation, aliases, and hyphenated terms", () => {
		const jd = `
			Staff Platform Engineer.
			Required stack: Tailwind CSS, CSS, C++, C#, .NET, CI/CD, Node.js, PostgreSQL, Kubernetes, Go, Scikit-learn, A/B Testing.
			Domain focus: real-time real-time telemetry, event-driven event-driven ingestion, zero-downtime zero-downtime rollouts.
		`;
		const variant = {
			summary: "Platform engineer building real-time systems in NodeJS and dotnet.",
			skills: ["C++", "Tailwind CSS"],
			rawText:
				"Built real-time services with CSS, C#, .NET, CI/CD, Node.js, Postgres, K8s, Golang, and sklearn. " +
				"Also worked on event and driven architecture in separate modules, plus zero-downtime deployments.",
		};

		const direct = scoreResumeAgainstJd(jd, variant);
		const prepared = prepareResumeIndex(variant);
		expect(prepared).not.toBeNull();
		const indexed = scorePreparedResumeAgainstJd(jd, prepared);

		expect(indexed).toEqual(direct);

		// Overlapping phrases: both CSS and Tailwind CSS are extracted in curated order
		const keywords = extractJobKeywords(jd);
		const cssIdx = keywords.indexOf("CSS");
		const tailwindIdx = keywords.indexOf("Tailwind CSS");
		expect(cssIdx).toBeGreaterThanOrEqual(0);
		expect(tailwindIdx).toBeGreaterThan(cssIdx);

		// Special-punctuation skills & aliases matched via prepared index
		for (const expectedMatch of [
			"CSS",
			"Tailwind CSS",
			"C++",
			"C#",
			".NET",
			"CI/CD",
			"Node.js",
			"PostgreSQL",
			"Kubernetes",
			"Go",
			"Scikit-learn",
			"real-time",
			"zero-downtime",
		]) {
			expect(indexed.matchedKeywords).toContain(expectedMatch);
		}

		// Hyphenated term guard: "event" and "driven" appear separately in resume, NOT "event-driven"
		expect(indexed.missingKeywords).toContain("event-driven");
		expect(indexed.missingKeywords).toContain("A/B Testing");
	});
});

describe("Schema backward compatibility", () => {
	it("parses legacy ApplicationHistoryEntry and HistoryStore records without jobDescription or matchScore", () => {
		const legacyEntry = {
			id: "legacy-1",
			canonicalUrl: "https://boards.greenhouse.io/acme/jobs/123",
			company: "Acme",
			role: "Data Analyst",
			atsPlatform: "greenhouse",
			resumeVariantId: null,
			status: "submitted",
			createdAt: "2025-01-01T00:00:00.000Z",
			updatedAt: "2025-01-01T00:00:00.000Z",
		};

		const parsedEntry = ApplicationHistoryEntrySchema.parse(legacyEntry);
		expect(parsedEntry.jobDescription).toBe("");
		expect(parsedEntry.matchScore).toBeNull();

		const parsedStore = HistoryStoreSchema.parse({ entries: [legacyEntry] });
		expect(parsedStore.entries).toHaveLength(1);
		expect(parsedStore.entries[0]?.jobDescription).toBe("");
		expect(parsedStore.entries[0]?.matchScore).toBeNull();
	});

	it("defaults jobDescription to empty string on legacy FrameScanSummary payloads", () => {
		const parsed = FrameScanSummarySchema.parse({
			url: "https://boards.greenhouse.io/acme/jobs/123",
		});
		expect(parsed.jobDescription).toBe("");
	});
});

describe("SidePanelApp match scoring, Save JD, and Ask Pipo jobDescriptionSnippet", () => {
	let happyWindow: Window;
	let container: HTMLDivElement;
	let root: Root | null = null;
	let createRootFn: typeof import("react-dom/client").createRoot;

	const originalGlobals: Record<string, unknown> = {};
	const originalLocalStore = {
		getProfile: localStore.getProfile,
		setProfile: localStore.setProfile,
		getDictionary: localStore.getDictionary,
		getHistory: localStore.getHistory,
		setHistory: localStore.setHistory,
		getSettings: localStore.getSettings,
	};

	const activeTabUrl = "https://boards.greenhouse.io/acme/jobs/777";
	let activeScanSummary: FrameScanSummary;
	let historyState: HistoryStore;
	let sentMessages: Array<Record<string, unknown>>;

	const sampleJd =
		"We are hiring a Senior Data Engineer with Python, SQL, dbt, Snowflake, Airflow, AWS, Docker, and Kubernetes.";

	beforeEach(async () => {
		sentMessages = [];
		historyState = HistoryStoreSchema.parse({ entries: [] });
		activeScanSummary = FrameScanSummarySchema.parse({
			frameId: 0,
			url: activeTabUrl,
			atsPlatform: "greenhouse",
			company: "Acme Corp",
			role: "Senior Data Engineer",
			jobKey: "greenhouse:777",
			jobDescription: sampleJd,
			fieldCount: 1,
			requiredCount: 1,
			fields: [
				{
					fieldId: "f-0-1",
					frameId: 0,
					name: "why_acme",
					id: "why_acme",
					label: "Why do you want to work at Acme?",
					normalizedLabel: "why do you want to work at acme",
					kind: "textarea",
					required: true,
					maxLength: 500,
					selector: "#why_acme",
					isOpenEnded: true,
					filled: false,
				},
			],
		});

		happyWindow = new Window({ url: "https://pipoapply.test/sidepanel.html" });
		for (const key of [
			"IS_REACT_ACT_ENVIRONMENT",
			"window",
			"document",
			"navigator",
			"HTMLElement",
			"HTMLInputElement",
			"HTMLTextAreaElement",
			"HTMLSelectElement",
			"HTMLButtonElement",
			"Event",
			"KeyboardEvent",
			"MouseEvent",
			"Node",
			"chrome",
		]) {
			originalGlobals[key] = (globalThis as Record<string, unknown>)[key];
		}

		Object.assign(globalThis, {
			IS_REACT_ACT_ENVIRONMENT: true,
			window: happyWindow,
			document: happyWindow.document,
			navigator: happyWindow.navigator,
			HTMLElement: happyWindow.HTMLElement,
			HTMLInputElement: happyWindow.HTMLInputElement,
			HTMLTextAreaElement: happyWindow.HTMLTextAreaElement,
			HTMLSelectElement: happyWindow.HTMLSelectElement,
			HTMLButtonElement: happyWindow.HTMLButtonElement,
			Event: happyWindow.Event,
			KeyboardEvent: happyWindow.KeyboardEvent,
			MouseEvent: happyWindow.MouseEvent,
			Node: happyWindow.Node,
			chrome: {
				tabs: {
					query: async () => [{ id: 1, url: activeTabUrl, active: true }],
					onActivated: { addListener: () => {}, removeListener: () => {} },
					onUpdated: { addListener: () => {}, removeListener: () => {} },
				},
				permissions: {
					contains: async () => true,
				},
				storage: {
					onChanged: { addListener: () => {}, removeListener: () => {} },
				},
				runtime: {
					getURL: (path: string) => `chrome-extension://test/${path}`,
					onMessage: { addListener: () => {}, removeListener: () => {} },
					sendMessage: async (message: Record<string, unknown>) => {
						sentMessages.push(message);
						if (message.type === "SCAN_FRAME") {
							return { type: "SCAN_RESULT", summary: activeScanSummary };
						}
						if (message.type === "LOG_APPLICATION") {
							const now = new Date().toISOString();
							const entry = ApplicationHistoryEntrySchema.parse({
								id: "hist-saved-1",
								canonicalUrl: String(message.url ?? activeTabUrl),
								rawUrl: String(message.url ?? activeTabUrl),
								jobKey: String(message.jobKey ?? ""),
								company: String(message.company ?? ""),
								role: String(message.role ?? ""),
								atsPlatform: message.atsPlatform ?? "greenhouse",
								resumeVariantId: (message.resumeVariantId as string | null) ?? null,
								status: message.status ?? "archived",
								jobDescription: String(message.jobDescription ?? ""),
								matchScore: (message.matchScore as number | null) ?? null,
								createdAt: now,
								updatedAt: now,
							});
							historyState = { ...historyState, entries: [entry] };
							return { ok: true, entry };
						}
						if (message.type === "ASK_AI_DRAFT") {
							return { ok: true, fieldId: message.fieldId, text: "Drafted answer." };
						}
						if (message.type === "FILL_SINGLE_FIELD") {
							return { ok: true };
						}
						return { ok: true };
					},
				},
			},
		});

		const profile = CandidateProfileSchema.parse({
			onboardingCompleted: true,
			personal: {
				firstName: "Ada",
				lastName: "Lovelace",
				fullName: "Ada Lovelace",
				email: "ada@example.com",
				country: "United States",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
			activeVariantId: "var-low",
			variants: [
				{
					id: "var-low",
					name: "Frontend Resume",
					fileName: "ada-fe.pdf",
					skills: ["React", "CSS"],
					rawText: "Frontend engineer building React and CSS web interfaces.",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
				{
					id: "var-high",
					name: "Data Engineering Resume",
					fileName: "ada-de.pdf",
					skills: ["Python", "SQL", "dbt", "Snowflake", "Airflow", "AWS", "Docker", "Kubernetes"],
					rawText:
						"Senior Data Engineer experienced in Python, SQL, dbt, Snowflake, Airflow, AWS, Docker, and Kubernetes.",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
				{
					id: "var-empty",
					name: "Unparsed Resume",
					fileName: "empty.pdf",
					skills: [],
					rawText: "",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		let currentProfile = profile;
		localStore.getProfile = async () => structuredClone(currentProfile);
		localStore.setProfile = async (next) => {
			currentProfile = structuredClone(next);
		};
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({});
		localStore.getHistory = async () => structuredClone(historyState);
		localStore.setHistory = async (next) => {
			historyState = structuredClone(next);
		};

		const reactDomClient = await import("react-dom/client");
		createRootFn = reactDomClient.createRoot;
		container = document.createElement("div");
		document.body.appendChild(container);
	});

	afterEach(async () => {
		if (root) {
			await act(async () => {
				root?.unmount();
			});
			root = null;
		}
		container.remove();
		await happyWindow.close();

		localStore.getProfile = originalLocalStore.getProfile;
		localStore.setProfile = originalLocalStore.setProfile;
		localStore.getDictionary = originalLocalStore.getDictionary;
		localStore.getHistory = originalLocalStore.getHistory;
		localStore.setHistory = originalLocalStore.setHistory;
		localStore.getSettings = originalLocalStore.getSettings;
		Object.assign(globalThis, originalGlobals);
	});

	async function mountSidePanel() {
		root = createRootFn(container);
		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks();
	}

	it("shows per-variant scores in selector, red low-match badge at <=70%, and expandable keyword chips", async () => {
		await mountSidePanel();

		const select = container.querySelector("select") as HTMLSelectElement;
		expect(select).toBeTruthy();
		const optionLabels = Array.from(select.options).map((o) => o.textContent ?? "");
		expect(optionLabels[0]).toMatch(/Frontend Resume \(\d+%\)/);
		expect(optionLabels[1]).toMatch(/Data Engineering Resume \(100%\)/);
		expect(optionLabels[2]).toBe("Unparsed Resume");

		// Active variant is var-low -> red low-match indicator
		const badge = container.querySelector("[data-match-band]");
		expect(badge?.getAttribute("data-match-band")).toBe("low");
		expect(badge?.textContent).toContain("Low Match");

		// Expand matched & missing keyword chips
		const toggle = findButtonByText(container, "Keywords");
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
		await act(async () => {
			toggle.click();
		});
		expect(toggle.getAttribute("aria-expanded")).toBe("true");
		expect(container.textContent).toContain("Missing");
		expect(container.textContent).toContain("Python");
		expect(container.textContent).toContain("Snowflake");
	});

	it("shows clear neutral state when page has no detectable JD while keeping Save Job enabled", async () => {
		activeScanSummary = FrameScanSummarySchema.parse({
			...activeScanSummary,
			jobDescription: "",
		});
		await mountSidePanel();

		const badge = container.querySelector("[data-match-band]");
		expect(badge?.getAttribute("data-match-band")).toBe("unavailable");
		expect(container.textContent).toContain("No job description detected on this page.");
		expect(findButtonByText(container, "Save Job").disabled).toBe(false);
	});

	it("archives job description when clicking Save Job and persists it in history", async () => {
		await mountSidePanel();

		const saveBtn = findButtonByText(container, "Save Job");
		expect(saveBtn.disabled).toBe(false);

		await act(async () => {
			saveBtn.click();
		});
		await flushMicrotasks();

		const logMsg = sentMessages.find((m) => m.type === "LOG_APPLICATION");
		expect(logMsg).toBeTruthy();
		expect(logMsg?.status).toBe("saved");
		expect(logMsg?.jobDescription).toBe(sampleJd);
		expect(typeof logMsg?.matchScore).toBe("number");
		expect(historyState.entries[0]?.jobDescription).toBe(sampleJd);
		expect(container.textContent).toContain("Saved");
	});

	it("sends jobDescriptionSnippet in ASK_AI_DRAFT from SidePanelApp", async () => {
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({ aiProvider: "ollama" });
		await mountSidePanel();

		const askPipoBtn = findButtonByText(container, "Ask Pipo");
		await act(async () => {
			askPipoBtn.click();
		});
		await flushMicrotasks();

		const draftMsg = sentMessages.find((m) => m.type === "ASK_AI_DRAFT");
		expect(draftMsg).toBeTruthy();
		expect(draftMsg?.jobDescriptionSnippet).toBe(sampleJd);
		expect(draftMsg?.company).toBe("Acme Corp");
		expect(draftMsg?.jobTitle).toBe("Senior Data Engineer");
	});

	it("allows viewing archived job description in HistoryView modal", async () => {
		const entry: ApplicationHistoryEntry = ApplicationHistoryEntrySchema.parse({
			id: "hist-view-1",
			canonicalUrl: activeTabUrl,
			company: "Acme Corp",
			role: "Senior Data Engineer",
			atsPlatform: "greenhouse",
			status: "archived",
			jobDescription: sampleJd,
			matchScore: 88,
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-02T00:00:00.000Z",
		});

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<HistoryView
					history={HistoryStoreSchema.parse({ entries: [entry] })}
					onHistoryChange={() => {}}
				/>,
			);
		});
		await flushMicrotasks();

		expect(container.textContent).toContain("88%");
		const viewBtn = container.querySelector(
			'button[aria-label="View archived JD for Acme Corp"]',
		) as HTMLButtonElement;
		expect(viewBtn).toBeTruthy();

		await act(async () => {
			viewBtn.click();
		});
		await flushMicrotasks();

		expect(container.textContent).toContain("Python, SQL, dbt, Snowflake");
	});
});

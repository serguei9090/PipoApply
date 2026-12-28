import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { Badge, Button } from "../../src/components/ui";
import {
	CandidateProfileSchema,
	DetectedFieldSchema,
	DictionaryStoreSchema,
	ExtensionSettingsSchema,
	type FrameScanSummary,
	HistoryStoreSchema,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";
import { CoverLetterCard } from "../../src/entrypoints/sidepanel/CoverLetterCard";
import { PageStatusCard } from "../../src/entrypoints/sidepanel/PageStatusCard";
import { SidePanelApp } from "../../src/entrypoints/sidepanel/SidePanelApp";

async function flushMicrotasks(rounds = 6) {
	for (let i = 0; i < rounds; i++) {
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
	}
}

function makeScan(overrides: Partial<FrameScanSummary> = {}): FrameScanSummary {
	return {
		frameId: 0,
		url: "https://jobs.smartrecruiters.com/AcmeCorp/743999123456-senior-frontend-engineer",
		atsPlatform: "smartrecruiters",
		company: "Acme Corp",
		role: "Senior Frontend Engineer",
		jobKey: "smartrecruiters:AcmeCorp/743999123456",
		jobDescription:
			"We need React, TypeScript, GraphQL, Kubernetes, Terraform, Rust, Go, Docker, AWS, Python, SQL, and Accessibility skills.",
		fieldCount: 18,
		requiredCount: 6,
		hasFileInput: true,
		hasAttachmentChip: false,
		hasCaptcha: false,
		hasLoginWall: false,
		gateSeverity: "none",
		gateReasons: [],
		fields: [],
		...overrides,
	};
}

describe("Side Panel narrow-viewport wrapping rows and fluid button heights", () => {
	let happyWindow: Window;
	let container: HTMLDivElement;
	let root: Root | null = null;
	let createRootFn: typeof import("react-dom/client").createRoot;

	const origGlobals = new Map<string, unknown>();
	const origGetProfile = localStore.getProfile;
	const origGetDictionary = localStore.getDictionary;
	const origGetHistory = localStore.getHistory;
	const origGetSettings = localStore.getSettings;

	beforeEach(async () => {
		happyWindow = new Window({ url: "chrome-extension://test-id/sidepanel.html" });
		const keys = [
			"window",
			"document",
			"navigator",
			"HTMLElement",
			"HTMLInputElement",
			"HTMLTextAreaElement",
			"HTMLSelectElement",
			"Element",
			"Node",
			"Event",
			"KeyboardEvent",
			"MouseEvent",
			"matchMedia",
			"IS_REACT_ACT_ENVIRONMENT",
			"chrome",
		];
		for (const key of keys) {
			origGlobals.set(key, (globalThis as Record<string, unknown>)[key]);
		}

		Object.assign(globalThis, {
			window: happyWindow,
			document: happyWindow.document,
			navigator: happyWindow.navigator,
			HTMLElement: happyWindow.HTMLElement,
			HTMLInputElement: happyWindow.HTMLInputElement,
			HTMLTextAreaElement: happyWindow.HTMLTextAreaElement,
			HTMLSelectElement: happyWindow.HTMLSelectElement,
			Element: happyWindow.Element,
			Node: happyWindow.Node,
			Event: happyWindow.Event,
			KeyboardEvent: happyWindow.KeyboardEvent,
			MouseEvent: happyWindow.MouseEvent,
			matchMedia: happyWindow.matchMedia.bind(happyWindow),
			IS_REACT_ACT_ENVIRONMENT: true,
		});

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
		localStore.getProfile = origGetProfile;
		localStore.getDictionary = origGetDictionary;
		localStore.getHistory = origGetHistory;
		localStore.getSettings = origGetSettings;

		await happyWindow.close();
		for (const [key, value] of origGlobals.entries()) {
			if (value === undefined) {
				Reflect.deleteProperty(globalThis, key);
			} else {
				(globalThis as Record<string, unknown>)[key] = value;
			}
		}
		origGlobals.clear();
	});

	it("Button uses fluid min-h-8 / min-h-9 with vertical padding instead of fixed h-8 / h-9", async () => {
		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<div>
					<Button size="xs">Compact</Button>
					<Button size="sm">Attach as PDF</Button>
					<Button size="md">Fill Page</Button>
				</div>,
			);
		});

		const buttons = Array.from(container.querySelectorAll("button"));
		expect(buttons).toHaveLength(3);

		const [xsBtn, smBtn, mdBtn] = buttons;
		expect(xsBtn?.className).toContain("min-h-6");
		expect(smBtn?.className).toContain("min-h-8");
		expect(smBtn?.className).toContain("py-1.5");
		expect(smBtn?.className).not.toMatch(/(^|\s)h-8(\s|$)/);
		expect(smBtn?.className).toContain("text-center");

		expect(mdBtn?.className).toContain("min-h-9");
		expect(mdBtn?.className).toContain("py-1.5");
		expect(mdBtn?.className).not.toMatch(/(^|\s)h-9(\s|$)/);
		expect(mdBtn?.className).toContain("focus-visible:outline-2");
	});

	it("Badge enforces max-w-full shrink-0 containment with truncation for both text-only and icon badges", async () => {
		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<div>
					<Badge variant="primary">SmartRecruiters</Badge>
					<Badge variant="primary">SuccessFactors</Badge>
					<Badge variant="primary">Custom site</Badge>
					<Badge variant="warning" icon={<span aria-hidden="true">!</span>}>
						No form fields
					</Badge>
				</div>,
			);
		});

		const badges = Array.from(container.querySelectorAll("div > span"));
		expect(badges).toHaveLength(4);
		for (const badge of badges.slice(0, 3)) {
			expect(badge.className).toContain("max-w-full");
			expect(badge.className).toContain("shrink-0");
			expect(badge.className).toContain("truncate");
			expect(badge.querySelector("span")).toBeNull();
		}

		const iconBadge = badges[3];
		expect(iconBadge?.className).toContain("max-w-full");
		expect(iconBadge?.className).toContain("shrink-0");
		const innerText = iconBadge?.querySelector("span.truncate");
		expect(innerText).not.toBeNull();
		expect(innerText?.className).toContain("min-w-0");
	});

	it("PageStatusCard wraps scanning and ready header rows cleanly across long ATS platform labels", async () => {
		const platforms = [
			{ platform: "smartrecruiters" as const, expectedLabel: "SmartRecruiters" },
			{ platform: "greenhouse" as const, expectedLabel: "Greenhouse" },
			{ platform: "custom" as const, expectedLabel: "Custom site" },
		];

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<div>
					<div id="scanning-card">
						<PageStatusCard
							eligibility="scanning"
							tabUrl="https://jobs.smartrecruiters.com/AcmeCorp/123"
							scan={null}
							scanning
							savingJob={false}
							canSaveJob
							isJobBookmarked={false}
							isJobTracked={false}
							matchedStatusLabel={null}
							permissionState="idle"
							permissionError={null}
							canAllowSite={false}
							onSaveJob={() => {}}
							onRescan={() => {}}
							onAllowSite={() => {}}
							onOpenProfile={() => {}}
						/>
					</div>
					{platforms.map(({ platform }) => (
						<div key={platform} id={`ready-${platform}`}>
							<PageStatusCard
								eligibility="ready"
								tabUrl="https://jobs.smartrecruiters.com/AcmeCorp/123"
								scan={makeScan({ atsPlatform: platform, fieldCount: 18 })}
								scanning={false}
								savingJob={false}
								canSaveJob
								isJobBookmarked={false}
								isJobTracked={false}
								matchedStatusLabel={null}
								permissionState="idle"
								permissionError={null}
								canAllowSite={false}
								onSaveJob={() => {}}
								onRescan={() => {}}
								onAllowSite={() => {}}
								onOpenProfile={() => {}}
							/>
						</div>
					))}
				</div>,
			);
		});

		const scanningHeader = container.querySelector("#scanning-card [role='status'] > div");
		expect(scanningHeader?.className).toContain("flex-wrap");
		const scanningActions = scanningHeader?.children[1];
		expect(scanningActions?.className).toContain("ml-auto");

		for (const { platform, expectedLabel } of platforms) {
			const card = container.querySelector(`#ready-${platform}`);
			expect(card?.textContent).toContain(expectedLabel);
			expect(card?.textContent).toContain("18 fields");
			expect(card?.textContent).toContain("Save Job");
			expect(card?.querySelector('button[aria-label="Rescan page"]')).not.toBeNull();

			const readyHeader = card?.querySelector("[data-page-eligibility='ready'] .space-y-2 > div");
			expect(readyHeader?.className).toContain("flex-wrap");
			expect(readyHeader?.children[0]?.className).toContain("flex-wrap");
			expect(readyHeader?.children[1]?.className).toContain("ml-auto");
		}
	});

	it("PageStatusCard preserves fallback header classes, footer layouts, Open Profile variants, and null-scan fallthrough", async () => {
		const baseProps = {
			scan: null,
			scanning: false,
			savingJob: false,
			canSaveJob: true,
			isJobBookmarked: false,
			isJobTracked: false,
			matchedStatusLabel: null,
			permissionState: "idle" as const,
			permissionError: null,
			canAllowSite: true,
			onSaveJob: () => {},
			onRescan: () => {},
			onAllowSite: () => {},
			onOpenProfile: () => {},
		};

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<div>
					<div id="fallback-unsupported">
						<PageStatusCard {...baseProps} eligibility="unsupported_url" tabUrl="" />
					</div>
					<div id="fallback-https">
						<PageStatusCard
							{...baseProps}
							eligibility="https_required"
							tabUrl="http://careers.acme.example/jobs/42"
						/>
					</div>
					<div id="fallback-permission">
						<PageStatusCard
							{...baseProps}
							eligibility="needs_permission"
							tabUrl="https://careers.acme.example/jobs/42"
						/>
					</div>
					<div id="fallback-no-fields">
						<PageStatusCard
							{...baseProps}
							eligibility="no_fields"
							tabUrl="https://boards.greenhouse.io/acme/jobs/123"
						/>
					</div>
					<div id="fallback-ready-null-scan">
						<PageStatusCard {...baseProps} eligibility="ready" tabUrl="" scan={null} />
					</div>
				</div>,
			);
		});

		const findOpenProfile = (scope: Element | null) =>
			Array.from(scope?.querySelectorAll("button") ?? []).find((btn) =>
				btn.textContent?.includes("Open Profile"),
			);

		const getFallbackContainer = (id: string, eligibility: string) => {
			const card = container.querySelector(`#${id} [data-page-eligibility='${eligibility}']`);
			expect(card).not.toBeNull();
			const inner = card?.firstElementChild?.firstElementChild ?? null;
			expect(inner?.className).toBe("space-y-2.5");
			return inner;
		};

		// unsupported_url: non-wrapping header without headerAction, omitted empty subtitle, single footer, secondary Open Profile
		const unsupportedCard = getFallbackContainer("fallback-unsupported", "unsupported_url");
		expect(unsupportedCard?.children[0]?.className).toBe("flex items-center justify-between gap-2");
		expect(unsupportedCard?.children[1]?.querySelectorAll("p").length).toBe(0);
		expect(unsupportedCard?.children[3]?.className).toBe("pt-0.5");
		expect(findOpenProfile(unsupportedCard)?.className).toContain("bg-surface");

		// https_required: non-wrapping header without headerAction, subtitle present, single footer, secondary Open Profile
		const httpsCard = getFallbackContainer("fallback-https", "https_required");
		expect(httpsCard?.children[0]?.className).toBe("flex items-center justify-between gap-2");
		expect(httpsCard?.children[1]?.querySelector("p")?.textContent).toBe(
			"careers.acme.example/jobs/42",
		);
		expect(httpsCard?.children[3]?.className).toBe("pt-0.5");
		expect(findOpenProfile(httpsCard)?.className).toContain("bg-surface");

		// needs_permission: wrapping header with ml-auto Save Job, stacked footer, ghost Open Profile
		const permissionCard = getFallbackContainer("fallback-permission", "needs_permission");
		expect(permissionCard?.children[0]?.className).toBe(
			"flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5",
		);
		expect(permissionCard?.children[0]?.children[1]?.className).toContain("ml-auto");
		expect(permissionCard?.children[3]?.className).toBe("space-y-1.5 pt-0.5");
		expect(findOpenProfile(permissionCard)?.className).toContain("bg-transparent");

		// no_fields: wrapping header with ml-auto Save Job, 2-column grid footer, ghost Open Profile
		const noFieldsCard = getFallbackContainer("fallback-no-fields", "no_fields");
		expect(noFieldsCard?.children[0]?.className).toBe(
			"flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5",
		);
		expect(noFieldsCard?.children[0]?.children[1]?.className).toContain("ml-auto");
		expect(noFieldsCard?.children[3]?.className).toBe("grid grid-cols-2 gap-1.5 pt-0.5");
		expect(findOpenProfile(noFieldsCard)?.className).toContain("bg-transparent");

		// ready with null scan falls through to no_fields and omits empty subtitle
		const nullScanCard = getFallbackContainer("fallback-ready-null-scan", "no_fields");
		expect(nullScanCard?.querySelector("h2")?.textContent?.trim()).toBe("No Fields Found");
		expect(nullScanCard?.children[1]?.querySelectorAll("p").length).toBe(0);
	});

	it("CoverLetterCard wraps collapsed header, adapts 2-column primary grids, and wraps secondary actions", async () => {
		const fileField = DetectedFieldSchema.parse({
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
		});
		const textField = DetectedFieldSchema.parse({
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
		});

		const sharedCoverLetterProps = {
			company: "Acme Corp",
			role: "Senior Frontend Engineer",
			aiConfigured: true,
			hasActiveTab: true,
			onGenerate: async () => ({ ok: true, text: "Dear Hiring Manager,\n\nDraft text." }),
			onAttachPdf: async () => ({ ok: true }),
			onFillTextBox: async () => ({ ok: true }),
			onOpenAiSettings: () => {},
		};

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<div>
					<div id="collapsed-card">
						<CoverLetterCard {...sharedCoverLetterProps} />
					</div>
					<div id="expanded-card">
						<CoverLetterCard
							{...sharedCoverLetterProps}
							defaultExpanded
							coverLetterFileField={fileField}
							coverLetterTextField={textField}
						/>
					</div>
				</div>,
			);
		});

		// Collapsed header wraps action button without truncating the title
		const collapsedHeader = container.querySelector("#collapsed-card .p-3 > div");
		expect(collapsedHeader?.className).toContain("flex-wrap");
		const toggleBtn = collapsedHeader?.querySelector("button[aria-expanded='false']");
		expect(toggleBtn?.className).toContain("min-w-fit");
		expect(toggleBtn?.querySelector("span")?.className).toContain("whitespace-nowrap");
		const generateBtn = Array.from(
			container.querySelectorAll<HTMLButtonElement>("#collapsed-card button"),
		).find((b) => b.textContent?.includes("Generate Cover Letter"));
		expect(generateBtn).toBeDefined();
		expect(generateBtn?.className).toContain("ml-auto");

		// Generate draft in expanded card to inspect primary 2-col grid and secondary action bar
		const expandedGenerateBtn = Array.from(
			container.querySelectorAll<HTMLButtonElement>("#expanded-card button"),
		).find((b) => b.textContent?.includes("Generate Cover Letter"));
		expect(expandedGenerateBtn).toBeDefined();
		await act(async () => {
			expandedGenerateBtn?.click();
		});
		await flushMicrotasks();

		const attachBtn = Array.from(
			container.querySelectorAll<HTMLButtonElement>("#expanded-card button"),
		).find((b) => b.textContent?.includes("Attach as PDF"));
		const fillTextBtn = Array.from(
			container.querySelectorAll<HTMLButtonElement>("#expanded-card button"),
		).find((b) => b.textContent?.includes("Fill Text Box"));
		expect(attachBtn?.className).toContain("min-h-8");
		expect(attachBtn?.className).toContain("min-w-0");
		expect(fillTextBtn?.className).toContain("min-h-8");
		expect(fillTextBtn?.className).toContain("min-w-0");

		const copyBtn = Array.from(
			container.querySelectorAll<HTMLButtonElement>("#expanded-card button"),
		).find((b) => b.textContent?.trim() === "Copy");
		const downloadBtn = Array.from(
			container.querySelectorAll<HTMLButtonElement>("#expanded-card button"),
		).find((b) => b.textContent?.includes("Download PDF"));
		const regenerateBtn = Array.from(
			container.querySelectorAll<HTMLButtonElement>("#expanded-card button"),
		).find((b) => b.textContent?.includes("Regenerate"));

		expect(copyBtn).toBeDefined();
		expect(downloadBtn).toBeDefined();
		expect(regenerateBtn).toBeDefined();
		expect(copyBtn?.parentElement?.className).toContain("flex-wrap");
		expect(regenerateBtn?.parentElement?.className).toContain("flex-wrap");
		expect(regenerateBtn?.className).toContain("ml-auto");
	});

	it("SidePanelApp wraps Resume Match summary and Autofill Categories header without truncating keywords or Custom pill", async () => {
		const readyProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Ada",
				lastName: "Lovelace",
				fullName: "Ada Lovelace",
				email: "ada@example.com",
				phone: "+1-555-0100",
				country: "United States",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
			activeVariantId: "var-frontend",
			variants: [
				{
					id: "var-frontend",
					name: "Frontend Resume",
					fileName: "ada-frontend-resume.pdf",
					rawText: "Senior Frontend Engineer skilled in React, TypeScript, and Accessibility.",
					skills: ["React", "TypeScript", "Accessibility"],
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		localStore.getProfile = async () => readyProfile;
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () =>
			ExtensionSettingsSchema.parse({ aiProvider: "openai-compat" });

		const scan = makeScan();
		(globalThis as Record<string, unknown>).chrome = {
			tabs: {
				query: async () => [{ id: 42, url: scan.url }],
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
			},
			storage: {
				onChanged: { addListener: () => {}, removeListener: () => {} },
			},
			permissions: {
				contains: async () => true,
			},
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
						return { type: "SCAN_RESULT", summary: scan };
					}
					return { ok: true };
				},
			},
		};

		root = createRootFn(container);
		await act(async () => {
			root?.render(<SidePanelApp />);
		});
		await flushMicrotasks(8);

		// Verify Resume Match summary row wraps and keyword count is not truncated
		const matchBadge = container.querySelector('[data-match-band="low"]');
		expect(matchBadge).not.toBeNull();
		expect(matchBadge?.textContent).toContain("Low Match");
		const matchLeftGroup = matchBadge?.parentElement;
		expect(matchLeftGroup?.className).toContain("flex-wrap");
		const keywordSpan = matchLeftGroup?.children[1];
		expect(keywordSpan?.textContent).toMatch(/\d+\/\d+ keywords/);
		expect(keywordSpan?.className).not.toContain("truncate");
		expect(keywordSpan?.className).toContain("whitespace-nowrap");

		const matchSummaryRow = matchLeftGroup?.parentElement;
		expect(matchSummaryRow?.className).toContain("flex-wrap");
		const keywordsBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
			(b) => b.textContent?.trim() === "Keywords",
		);
		expect(keywordsBtn?.className).toContain("ml-auto");

		// Verify Autofill Categories header wraps and displays full Custom override pill without truncation
		const categoriesSection = container.querySelector('section[aria-label="Autofill Categories"]');
		expect(categoriesSection).not.toBeNull();
		const categoriesBtn = categoriesSection?.querySelector("button[aria-expanded]");
		const categoriesLeftGroup = categoriesBtn?.querySelector("div");
		expect(categoriesLeftGroup?.className).toContain("flex-wrap");
		const customPill = Array.from(categoriesLeftGroup?.querySelectorAll("span") ?? []).find((s) =>
			s.textContent?.includes("Custom"),
		);
		expect(customPill).toBeDefined();
		expect(customPill?.textContent).toContain("active · Custom");
		expect(customPill?.className).not.toContain("truncate");
		expect(customPill?.className).toContain("whitespace-nowrap");
	});
});

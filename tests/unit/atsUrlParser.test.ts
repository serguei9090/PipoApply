import { describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import {
	detectAtsPlatformFromHostname,
	detectAtsPlatformFromUrl,
	formatAtsJobKey,
	parseAtsUrl,
} from "../../src/core/ats";
import { ashbyAdapter } from "../../src/core/engine/adapters/ashby";
import { bamboohrAdapter } from "../../src/core/engine/adapters/bamboohr";
import { greenhouseAdapter } from "../../src/core/engine/adapters/greenhouse";
import { icimsAdapter } from "../../src/core/engine/adapters/icims";
import { leverAdapter } from "../../src/core/engine/adapters/lever";
import { ripplingAdapter } from "../../src/core/engine/adapters/rippling";
import { smartrecruitersAdapter } from "../../src/core/engine/adapters/smartrecruiters";
import { taleoAdapter } from "../../src/core/engine/adapters/taleo";
import type { AtsAdapter } from "../../src/core/engine/adapters/types";
import { workableAdapter } from "../../src/core/engine/adapters/workable";
import { workdayAdapter } from "../../src/core/engine/adapters/workday";
import { createTabQueueEngine } from "../../src/core/queue";
import type { AtsPlatform } from "../../src/core/schema";
import { createLocalStore, createMemoryStorageBackend } from "../../src/core/storage";
import { extractJobKey } from "../../src/features/history/utils/historyDedup";

const ADAPTER_BY_PLATFORM: Record<Exclude<AtsPlatform, "custom">, AtsAdapter> = {
	greenhouse: greenhouseAdapter,
	lever: leverAdapter,
	ashby: ashbyAdapter,
	workday: workdayAdapter,
	icims: icimsAdapter,
	smartrecruiters: smartrecruitersAdapter,
	bamboohr: bamboohrAdapter,
	taleo: taleoAdapter,
	rippling: ripplingAdapter,
	workable: workableAdapter,
};

function makeEmptyDoc(url: string): Document {
	const win = new Window({ url });
	win.document.write("<html><body><main><h1>Role</h1></main></body></html>");
	return win.document as unknown as Document;
}

describe("shared DOM-free ATS URL parser (src/core/ats)", () => {
	it("detects all ten built-in ATS platforms from hostnames and rejects non-ATS hosts", () => {
		expect(detectAtsPlatformFromHostname("boards.greenhouse.io")).toBe("greenhouse");
		expect(detectAtsPlatformFromHostname("jobs.lever.co")).toBe("lever");
		expect(detectAtsPlatformFromHostname("jobs.ashbyhq.com")).toBe("ashby");
		expect(detectAtsPlatformFromHostname("acme.wd5.myworkdayjobs.com")).toBe("workday");
		expect(detectAtsPlatformFromHostname("acme.wd1.myworkdaysite.com")).toBe("workday");
		expect(detectAtsPlatformFromHostname("careers-acme.icims.com")).toBe("icims");
		expect(detectAtsPlatformFromHostname("jobs.smartrecruiters.com")).toBe("smartrecruiters");
		expect(detectAtsPlatformFromHostname("acme.bamboohr.com")).toBe("bamboohr");
		expect(detectAtsPlatformFromHostname("globex.taleo.net")).toBe("taleo");
		expect(detectAtsPlatformFromHostname("ats.rippling.com")).toBe("rippling");
		expect(detectAtsPlatformFromHostname("ats.eu.rippling.com")).toBe("rippling");
		expect(detectAtsPlatformFromHostname("ats.ap-southeast.rippling.com")).toBe("rippling");
		expect(detectAtsPlatformFromHostname("apply.workable.com")).toBe("workable");

		// Non-ATS and spoofed hosts
		expect(detectAtsPlatformFromHostname("app.rippling.com")).toBe("custom");
		expect(detectAtsPlatformFromHostname("evilgreenhouse.io")).toBe("custom");
		expect(detectAtsPlatformFromHostname("careers.example.com")).toBe("custom");
		expect(detectAtsPlatformFromHostname("")).toBe("custom");
	});

	it("handles invalid URLs without throwing and detects ?gh_jid= on custom domains", () => {
		expect(detectAtsPlatformFromUrl("not-a-valid-url")).toBe("custom");
		expect(parseAtsUrl("not-a-valid-url")).toEqual({
			atsPlatform: "custom",
			tenantOrOrg: "",
			jobId: "",
			jobKey: "",
		});
		expect(parseAtsUrl("")).toEqual({
			atsPlatform: "custom",
			tenantOrOrg: "",
			jobId: "",
			jobKey: "",
		});

		expect(detectAtsPlatformFromUrl("https://careers.acme.com/openings?gh_jid=998877")).toBe(
			"greenhouse",
		);
		expect(parseAtsUrl("https://careers.acme.com/openings?gh_jid=998877")).toEqual({
			atsPlatform: "greenhouse",
			tenantOrOrg: "",
			jobId: "998877",
			jobKey: "greenhouse:998877",
		});

		expect(
			parseAtsUrl("https://boards.greenhouse.io/embed/job_app?for=AcmeCorp&token=7654321"),
		).toEqual({
			atsPlatform: "greenhouse",
			tenantOrOrg: "acmecorp",
			jobId: "7654321",
			jobKey: "greenhouse:7654321",
		});

		expect(
			parseAtsUrl(
				"https://acmegames.wd5.myworkdayjobs.com/en-US/External/job/Remote/Senior-Data-Analyst_JR-20481/apply/autofillWithResume",
			),
		).toEqual({
			atsPlatform: "workday",
			tenantOrOrg: "acmegames",
			jobId: "JR-20481",
			jobKey: "workday:acmegames/JR-20481",
		});

		expect(
			parseAtsUrl(
				"https://acmegames.wd5.myworkdayjobs.com/en-US/External/job/Remote/Senior-Data-Analyst_JR-20481/apply/useMyLastApplication",
			),
		).toEqual({
			atsPlatform: "workday",
			tenantOrOrg: "acmegames",
			jobId: "JR-20481",
			jobKey: "workday:acmegames/JR-20481",
		});
	});

	it("formats canonical job keys via formatAtsJobKey", () => {
		expect(formatAtsJobKey("greenhouse", "acme", "12345")).toBe("greenhouse:12345");
		expect(formatAtsJobKey("lever", "Acme", "abc-123")).toBe("lever:acme/abc-123");
		expect(formatAtsJobKey("ashby", "Nova", "uuid-1")).toBe("ashby:nova/uuid-1");
		expect(formatAtsJobKey("workday", "AcmeGames", "JR-20481")).toBe("workday:acmegames/JR-20481");
		expect(formatAtsJobKey("workday", "", "JR-20481")).toBe("");
		expect(formatAtsJobKey("workable", "", "VIEW123")).toBe("workable:VIEW123");
		expect(formatAtsJobKey("workable", "nova-ai", "A1B2C3")).toBe("workable:nova-ai/A1B2C3");
		expect(formatAtsJobKey("custom", "acme", "123")).toBe("");
		expect(formatAtsJobKey("icims", "careers-acme", "")).toBe("");
	});

	it("maintains full parity between parseAtsUrl, extractJobKey, tabQueueEngine, and adapters across all 10 platforms", async () => {
		const cases: Array<{
			name: string;
			url: string;
			platform: Exclude<AtsPlatform, "custom">;
			expectedJobKey: string;
		}> = [
			{
				name: "Greenhouse job board",
				url: "https://job-boards.greenhouse.io/acme/jobs/7654321?gh_src=x",
				platform: "greenhouse",
				expectedJobKey: "greenhouse:7654321",
			},
			{
				name: "Greenhouse custom domain ?gh_jid=",
				url: "https://acme.com/careers?gh_jid=998877",
				platform: "greenhouse",
				expectedJobKey: "greenhouse:998877",
			},
			{
				name: "Lever <org>/<uuid>/apply",
				url: "https://jobs.lever.co/acme/123e4567-e89b-12d3-a456-426614174000/apply",
				platform: "lever",
				expectedJobKey: "lever:acme/123e4567-e89b-12d3-a456-426614174000",
			},
			{
				name: "Ashby <org>/<uuid>/application",
				url: "https://jobs.ashbyhq.com/acme/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/application",
				platform: "ashby",
				expectedJobKey: "ashby:acme/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
			},
			{
				name: "Workday /job/<slug>_<id>/apply",
				url: "https://acmegames.wd5.myworkdayjobs.com/en-US/External/job/Remote/Senior-Data-Analyst_JR-20481/apply",
				platform: "workday",
				expectedJobKey: "workday:acmegames/JR-20481",
			},
			{
				name: "Workday myworkdaysite.com /applyManually",
				url: "https://acme.wd5.myworkdaysite.com/recruiting/acme/External/details/Role_JR-42/applyManually",
				platform: "workday",
				expectedJobKey: "workday:acme/JR-42",
			},
			{
				name: "Workday query ?reqId=",
				url: "https://acme.wd3.myworkdayjobs.com/en-US/Careers?reqId=REQ-900",
				platform: "workday",
				expectedJobKey: "workday:acme/REQ-900",
			},
			{
				name: "iCIMS /jobs/<id>",
				url: "https://careers-acme.icims.com/jobs/12345/senior-engineer/job",
				platform: "icims",
				expectedJobKey: "icims:careers-acme/12345",
			},
			{
				name: "iCIMS ?jobId= fallback",
				url: "https://careers-acme.icims.com/connect?jobId=55443",
				platform: "icims",
				expectedJobKey: "icims:careers-acme/55443",
			},
			{
				name: "iCIMS ?reqId= fallback",
				url: "https://careers-acme.icims.com/jobs/search?reqId=77889",
				platform: "icims",
				expectedJobKey: "icims:careers-acme/77889",
			},
			{
				name: "SmartRecruiters standard URL",
				url: "https://jobs.smartrecruiters.com/AcmeCorp/743999981234567-staff-engineer",
				platform: "smartrecruiters",
				expectedJobKey: "smartrecruiters:acmecorp/743999981234567",
			},
			{
				name: "SmartRecruiters oneclick-ui URL",
				url: "https://jobs.smartrecruiters.com/oneclick-ui/company/AcmeCorp/publication/12345678-1234-1234-1234-1234567890ab",
				platform: "smartrecruiters",
				expectedJobKey: "smartrecruiters:acmecorp/12345678-1234-1234-1234-1234567890ab",
			},
			{
				name: "BambooHR /careers/<id>",
				url: "https://acme-labs.bamboohr.com/careers/42/apply",
				platform: "bamboohr",
				expectedJobKey: "bamboohr:acme-labs/42",
			},
			{
				name: "BambooHR /jobs/view.php?id=<id>",
				url: "https://acme-labs.bamboohr.com/jobs/view.php?id=99",
				platform: "bamboohr",
				expectedJobKey: "bamboohr:acme-labs/99",
			},
			{
				name: "Taleo ?job=<id>",
				url: "https://globex.taleo.net/careersection/ex/jobapply.ftl?job=24001234",
				platform: "taleo",
				expectedJobKey: "taleo:globex/24001234",
			},
			{
				name: "Rippling regional subdomain with locale segment",
				url: "https://ats.eu.rippling.com/en-US/acme-cloud/jobs/9f8e7d6c-1234-4567-89ab-cdef01234567/apply",
				platform: "rippling",
				expectedJobKey: "rippling:acme-cloud/9f8e7d6c-1234-4567-89ab-cdef01234567",
			},
			{
				name: "Workable /<org>/j/<shortcode>",
				url: "https://apply.workable.com/nova-ai/j/A1B2C3D4E5/apply/",
				platform: "workable",
				expectedJobKey: "workable:nova-ai/A1B2C3D4E5",
			},
			{
				name: "Workable /view/<id>",
				url: "https://jobs.workable.com/view/XYZ987654/senior-engineer",
				platform: "workable",
				expectedJobKey: "workable:XYZ987654",
			},
		];

		const store = createLocalStore(createMemoryStorageBackend());
		const queueEngine = createTabQueueEngine({ store });
		const queueState = await queueEngine.addUrls(cases.map((c) => c.url));
		expect(queueState.items).toHaveLength(cases.length);

		for (let i = 0; i < cases.length; i += 1) {
			const c = cases[i];
			if (!c) continue;
			const parsed = parseAtsUrl(c.url);
			const extracted = extractJobKey(c.url);
			const detected = detectAtsPlatformFromUrl(c.url);
			const adapter = ADAPTER_BY_PLATFORM[c.platform];
			const doc = makeEmptyDoc(c.url);
			const adapterMeta = adapter.extractMetadata(c.url, doc);

			expect(detected).toBe(c.platform);
			expect(parsed.atsPlatform).toBe(c.platform);
			expect(parsed.jobKey).toBe(c.expectedJobKey);
			expect(extracted).toEqual({
				atsPlatform: c.platform,
				jobKey: c.expectedJobKey,
			});
			expect(adapter.matches(c.url, doc)).toBe(true);
			expect(adapterMeta.jobKey).toBe(c.expectedJobKey);
			expect(queueState.items[i]?.atsPlatform).toBe(c.platform);
		}
	});
});

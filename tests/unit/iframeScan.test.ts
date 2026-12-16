import { describe, expect, test } from "bun:test";
import { ScanFrameMessageSchema } from "../../src/core/messaging/protocol";
import type { FrameScanSummary } from "../../src/core/schema";
import { mergePushedScanResult } from "../../src/entrypoints/sidepanel/SidePanelApp";

function makeSummary(overrides: Partial<FrameScanSummary> = {}): FrameScanSummary {
	const frameId = overrides.frameId ?? 0;
	return {
		frameId,
		url: "https://boards.greenhouse.io/embed/job_app?for=acmegames",
		atsPlatform: "greenhouse",
		company: "Acme Games",
		role: "Senior Data Analyst",
		jobKey: "greenhouse:1234567",
		fieldCount: 1,
		jobDescription: "",
		requiredCount: 1,
		hasFileInput: false,
		hasCaptcha: false,
		hasLoginWall: false,
		gateReasons: [],
		fields: [
			{
				fieldId: `f-${frameId}-1`,
				frameId,
				name: "email",
				id: "email",
				automationId: "",
				label: "Email",
				normalizedLabel: "email",
				placeholder: "",
				ariaLabel: "",
				kind: "email",
				required: true,
				maxLength: null,
				options: [],
				currentValue: "",
				selector: "#email",
				isEeo: false,
				isOpenEnded: false,
				filled: false,
				fillSource: "none",
			},
		],
		...overrides,
	};
}

describe("iframe scan frameId preservation", () => {
	test("ScanFrameMessageSchema accepts optional frameId", () => {
		expect(ScanFrameMessageSchema.parse({ type: "SCAN_FRAME", tabId: 7, frameId: 42 })).toEqual({
			type: "SCAN_FRAME",
			tabId: 7,
			frameId: 42,
		});
		expect(ScanFrameMessageSchema.parse({ type: "SCAN_FRAME", tabId: 7 })).toEqual({
			type: "SCAN_FRAME",
			tabId: 7,
		});
	});

	test("stamps sender.frameId onto summary and all fields and preserves elected metadata on generic iframe rescans", () => {
		const elected = makeSummary({
			frameId: 42,
			company: "Acme Games",
			role: "Senior Data Analyst",
			jobKey: "greenhouse:1234567",
		});

		const firstField = elected.fields[0];
		if (!firstField) throw new Error("Expected elected field");

		// Iframe pushes a debounced rescan with frameId 0 in payload and generic titles
		const pushedFromElectedIframe = makeSummary({
			frameId: 0,
			company: "Greenhouse",
			role: "Job Application",
			jobKey: "",
			fields: [
				{
					...firstField,
					frameId: 0,
					currentValue: "cinthya@example.com",
					filled: true,
				},
			],
		});

		const merged = mergePushedScanResult({
			currentScan: elected,
			activeTabId: 10,
			incoming: pushedFromElectedIframe,
			senderTabId: 10,
			senderFrameId: 42,
		});

		expect(merged).not.toBeNull();
		expect(merged?.frameId).toBe(42);
		expect(merged?.fields[0]?.frameId).toBe(42);
		expect(merged?.fields[0]?.filled).toBe(true);
		expect(merged?.company).toBe("Acme Games");
		expect(merged?.role).toBe("Senior Data Analyst");
		expect(merged?.jobKey).toBe("greenhouse:1234567");
	});

	test("ignores pushed SCAN_RESULT from non-elected frames and other tabs", () => {
		const elected = makeSummary({ frameId: 42 });

		// Non-elected top frame (frameId 0) pushes a scan on the same tab -> ignored
		const fromTopFrame = mergePushedScanResult({
			currentScan: elected,
			activeTabId: 10,
			incoming: makeSummary({ frameId: 0, fieldCount: 0, fields: [] }),
			senderTabId: 10,
			senderFrameId: 0,
		});
		expect(fromTopFrame).toBeNull();

		// Same frameId 42 but from a different tab -> ignored
		const fromOtherTab = mergePushedScanResult({
			currentScan: elected,
			activeTabId: 10,
			incoming: makeSummary({ frameId: 42 }),
			senderTabId: 99,
			senderFrameId: 42,
		});
		expect(fromOtherTab).toBeNull();
	});
});

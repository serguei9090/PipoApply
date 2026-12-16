import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Window } from "happy-dom";
import {
	FIELD_HIGHLIGHT_ATTR,
	FIELD_HIGHLIGHT_STYLE_ID,
	clearFieldHighlightForElement,
	clearFieldHighlights,
	fillForm,
	undoFillRun,
} from "../../src/core/engine";
import { type CandidateProfile, CandidateProfileSchema } from "../../src/core/schema";

function makeProfile(): CandidateProfile {
	return CandidateProfileSchema.parse({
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
		applicationDefaults: {
			referralSource: "LinkedIn",
		},
	});
}

function createFormDoc(html: string, url = "https://boards.greenhouse.io/acme/jobs/42") {
	const win = new Window({ url });
	win.document.write(`<html><body>${html}</body></html>`);
	win.document.close();
	return { window: win, document: win.document as unknown as Document };
}

describe("field highlights and end-of-fill scroll", () => {
	test("applies green highlights to filled fields, amber to missing required fields, and scrolls once to first missing required field", async () => {
		const { document } = createFormDoc(`
			<form>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />

				<label for="email">Email *</label>
				<input id="email" name="email" type="email" required />

				<label for="portfolio_essay">Why do you want to join? *</label>
				<textarea id="portfolio_essay" name="portfolio_essay" required></textarea>

				<label for="extra_question">Favorite project? *</label>
				<textarea id="extra_question" name="extra_question" required></textarea>
			</form>
		`);

		const scrolledIds: string[] = [];
		const focusedIds: string[] = [];
		for (const el of Array.from(document.querySelectorAll<HTMLElement>("input, textarea"))) {
			el.scrollIntoView = () => {
				scrolledIds.push(el.id);
			};
			el.focus = () => {
				focusedIds.push(el.id);
			};
		}

		const result = await fillForm(document, "https://boards.greenhouse.io/acme/jobs/42", {
			profile: makeProfile(),
			delayRangeMs: [0, 0],
		});

		expect(result.filledCount).toBe(2);
		expect(result.missingFields.length).toBe(2);

		// Green highlight on filled fields, amber on missing required fields
		expect(document.getElementById("first_name")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe(
			"filled",
		);
		expect(document.getElementById("email")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("filled");
		expect(document.getElementById("portfolio_essay")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe(
			"missing",
		);
		expect(document.getElementById("extra_question")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe(
			"missing",
		);
		expect(document.getElementById(FIELD_HIGHLIGHT_STYLE_ID)).not.toBeNull();

		// Scrolled ONCE at end of fill to the first missing required field without stealing focus
		expect(scrolledIds).toEqual(["portfolio_essay"]);
		expect(focusedIds).toEqual([]);

		// Clearing single field highlight on user edit only clears that field
		clearFieldHighlightForElement(document.getElementById("first_name"));
		expect(document.getElementById("first_name")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();
		expect(document.getElementById("email")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("filled");

		// Clearing all highlights removes attributes and injected stylesheet
		clearFieldHighlights(document);
		expect(document.querySelectorAll(`[${FIELD_HIGHLIGHT_ATTR}]`).length).toBe(0);
		expect(document.getElementById(FIELD_HIGHLIGHT_STYLE_ID)).toBeNull();
	});

	test("does not scroll when cancelled mid-fill", async () => {
		const { document } = createFormDoc(`
			<form>
				<label for="first_name">First Name *</label>
				<input id="first_name" name="first_name" type="text" required />
				<label for="why">Why us? *</label>
				<textarea id="why" name="why" required></textarea>
			</form>
		`);

		let scrolled = 0;
		for (const el of Array.from(document.querySelectorAll<HTMLElement>("input, textarea"))) {
			el.scrollIntoView = () => {
				scrolled += 1;
			};
		}

		const controller = new AbortController();
		controller.abort();
		const result = await fillForm(document, "https://boards.greenhouse.io/acme/jobs/42", {
			profile: makeProfile(),
			delayRangeMs: [0, 0],
			signal: controller.signal,
		});

		expect(result.cancelled).toBe(true);
		expect(scrolled).toBe(0);
	});
});

describe("transient fill undo snapshots", () => {
	test("restores text, textarea, select, checkbox, and radio controls and reports non-undoable file inputs honestly", async () => {
		const { document } = createFormDoc(`
			<form>
				<label for="first_name">First Name</label>
				<input id="first_name" name="first_name" type="text" value="OldName" />

				<label for="referral">How did you hear about us?</label>
				<select id="referral" name="referral">
					<option value="">Select...</option>
					<option value="linkedin">LinkedIn</option>
					<option value="friend" selected>Friend</option>
				</select>

				<label for="bio">Cover Note</label>
				<textarea id="bio" name="bio">Initial draft</textarea>

				<label for="auth_us">Authorized to work in the US</label>
				<input id="auth_us" name="auth_us" type="checkbox" />

				<fieldset>
					<legend>Will you require visa sponsorship?</legend>
					<label><input id="spon_yes" type="radio" name="sponsorship" value="Yes" /> Yes</label>
					<label><input id="spon_no" type="radio" name="sponsorship" value="No" /> No</label>
				</fieldset>

				<label for="resume">Resume</label>
				<input id="resume" name="resume" type="file" />
			</form>
		`);

		const referralSelect = document.getElementById("referral") as HTMLSelectElement;
		referralSelect.value = "friend";
		expect(referralSelect.value).toBe("friend");

		const result = await fillForm(document, "https://boards.greenhouse.io/acme/jobs/42", {
			profile: makeProfile(),
			dictionary: [
				{
					id: "d-note",
					normalizedLabel: "cover note",
					keywords: ["cover", "note"],
					answerValue: "Auto-filled cover note",
					fieldType: "textarea",
					createdAt: "2026-12-15T00:00:00Z",
					usageCount: 1,
				},
			],
			resumeFile: {
				fileName: "ada-resume.pdf",
				mimeType: "application/pdf",
				base64Chunks: [btoa("%PDF-1.4 test")],
			},
			overwriteExisting: true,
			delayRangeMs: [0, 0],
		});

		expect((document.getElementById("first_name") as HTMLInputElement).value).toBe("Ada");
		expect((document.getElementById("referral") as HTMLSelectElement).value).toBe("linkedin");
		expect((document.getElementById("bio") as HTMLTextAreaElement).value).toBe(
			"Auto-filled cover note",
		);
		expect((document.getElementById("auth_us") as HTMLInputElement).checked).toBe(true);
		expect((document.getElementById("spon_no") as HTMLInputElement).checked).toBe(true);
		expect(result.undoSnapshots.length).toBeGreaterThanOrEqual(5);

		const undo = undoFillRun(document, result.undoSnapshots);

		expect((document.getElementById("first_name") as HTMLInputElement).value).toBe("OldName");
		expect((document.getElementById("referral") as HTMLSelectElement).value).toBe("friend");
		expect((document.getElementById("bio") as HTMLTextAreaElement).value).toBe("Initial draft");
		expect((document.getElementById("auth_us") as HTMLInputElement).checked).toBe(false);
		expect((document.getElementById("spon_yes") as HTMLInputElement).checked).toBe(false);
		expect((document.getElementById("spon_no") as HTMLInputElement).checked).toBe(false);

		expect(undo.restoredCount).toBe(5);
		// File input cannot safely revert to a prior native value and is reported as skipped
		if (result.undoSnapshots.some((s) => s.kind === "file")) {
			expect(undo.skippedCount).toBe(1);
			expect(undo.skippedLabels.length).toBe(1);
		}
	});
});

describe("MV3 manifest keyboard commands", () => {
	test("compile-extension.cjs registers fill-page and toggle-sidepanel commands", () => {
		const scriptSrc = readFileSync(
			resolve(import.meta.dir, "../../scripts/compile-extension.cjs"),
			"utf-8",
		);
		expect(scriptSrc).toContain('"fill-page"');
		expect(scriptSrc).toContain('"toggle-sidepanel"');
		expect(scriptSrc).toContain("commands:");
	});
});

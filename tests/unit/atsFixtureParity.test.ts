import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";
import {
	REGISTERED_ATS_PLATFORMS,
	detectAdapter,
	distillDom,
	extractGenericMetadata,
	greenhouseAdapter,
	ripplingAdapter,
	workdayAdapter,
} from "../../src/core/engine";
import { ATS_FIXTURE_MANIFEST } from "../e2e/fixtures/atsFixtureManifest";

const FIXTURES_DIR = fileURLToPath(new URL("../fixtures", import.meta.url));

function withDom<T>(html: string, url: string, fn: (doc: Document) => T): T {
	const win = new Window({ url });
	try {
		win.document.write(html);
		win.document.close();
		return fn(win.document as unknown as Document);
	} finally {
		void win.close();
	}
}

describe("Tier 1 ATS fixture matrix parity & offline hygiene", () => {
	test("every dedicated ATS adapter in REGISTERED_ATS_PLATFORMS has a ready Tier 1 fixture manifest entry", () => {
		expect(REGISTERED_ATS_PLATFORMS.length).toBe(10);

		const manifestReadyPlatforms = new Set(
			ATS_FIXTURE_MANIFEST.filter((entry) => entry.expectedGateStatus === "ready").map(
				(entry) => entry.expectedPlatform,
			),
		);

		const missingPlatforms = REGISTERED_ATS_PLATFORMS.filter(
			(platform) => !manifestReadyPlatforms.has(platform),
		);
		expect(missingPlatforms).toEqual([]);
	});

	test("every non-synthetic manifest HTML fixture exists, stays offline, and matches its expected ATS adapter", () => {
		const externalUrlAttrRe = /\b(?:action|src|href)\s*=\s*["']https?:\/\//i;

		for (const entry of ATS_FIXTURE_MANIFEST) {
			if (entry.syntheticInlineRoute) {
				continue;
			}
			const fixturePath = join(FIXTURES_DIR, entry.fileName);
			expect(existsSync(fixturePath)).toBe(true);

			const html = readFileSync(fixturePath, "utf-8");
			expect(externalUrlAttrRe.test(html)).toBe(false);

			const localUrl = `http://127.0.0.1:41234/${entry.fileName}`;
			withDom(html, localUrl, (doc) => {
				const detected = detectAdapter(localUrl, doc);
				expect(detected.platform).toBe(entry.expectedPlatform);

				if (
					entry.expectedMetadata?.role !== undefined ||
					entry.expectedMetadata?.company !== undefined
				) {
					const meta = detected.extractMetadata(localUrl, doc);
					if (entry.expectedMetadata.role !== undefined) {
						expect(meta.role).toBe(entry.expectedMetadata.role);
					}
					if (entry.expectedMetadata.company !== undefined) {
						expect(meta.company).toBe(entry.expectedMetadata.company);
					}
				}
			});
		}
	});

	test("every HTML fixture in tests/fixtures/ is registered as a non-synthetic entry in ATS_FIXTURE_MANIFEST", () => {
		const registeredFiles = new Set(
			ATS_FIXTURE_MANIFEST.filter((entry) => !entry.syntheticInlineRoute).map(
				(entry) => entry.fileName,
			),
		);
		const diskHtmlFiles = readdirSync(FIXTURES_DIR)
			.filter((file) => file.endsWith(".html"))
			.sort();
		const orphanedFixtures = diskHtmlFiles.filter((file) => !registeredFiles.has(file));
		expect(orphanedFixtures).toEqual([]);
	});
});

describe("Core engine fixes for MyGreenhouse detection, native <select> classification, and localhost metadata", () => {
	test("greenhouseAdapter detects #mygreenhouse_application_form and extracts .job-post-header role and company", () => {
		const html = readFileSync(join(FIXTURES_DIR, "mygreenhouse.html"), "utf-8");
		const localUrl = "http://127.0.0.1:41234/mygreenhouse.html";

		withDom(html, localUrl, (doc) => {
			expect(greenhouseAdapter.matches(localUrl, doc)).toBe(true);
			expect(detectAdapter(localUrl, doc).platform).toBe("greenhouse");

			const meta = greenhouseAdapter.extractMetadata(localUrl, doc);
			expect(meta.role).toBe("Data and Analytics Analyst");
			expect(meta.company).toBe("Example Analytics Corp");

			const summary = distillDom(doc, localUrl);
			expect(summary.atsPlatform).toBe("greenhouse");
			expect(summary.role).toBe("Data and Analytics Analyst");
			expect(summary.company).toBe("Example Analytics Corp");
		});
	});

	test("native <select> elements inside Rippling and Workday wrappers classify as select, not combobox", () => {
		const ripplingHtml = readFileSync(join(FIXTURES_DIR, "rippling.html"), "utf-8");
		const ripplingUrl = "http://127.0.0.1:41234/rippling.html";

		withDom(ripplingHtml, ripplingUrl, (doc) => {
			const nativeSelect = doc.querySelector("#work_authorization");
			const comboInput = doc.querySelector("#react-select-country-input");
			expect(nativeSelect).not.toBeNull();
			expect(comboInput).not.toBeNull();

			if (nativeSelect && comboInput) {
				expect(ripplingAdapter.isReactSelect?.(nativeSelect)).toBe(false);
				expect(ripplingAdapter.isReactSelect?.(comboInput)).toBe(true);
			}

			const summary = distillDom(doc, ripplingUrl);
			expect(summary.atsPlatform).toBe("rippling");

			const selectField = summary.fields.find((f) => f.id === "work_authorization");
			const comboField = summary.fields.find((f) => f.id === "react-select-country-input");
			expect(selectField?.kind).toBe("select");
			expect(comboField?.kind).toBe("combobox");
		});

		const workdayHtml = `<!doctype html>
<html>
  <body>
    <main data-automation-id="workdayApplication">
      <div data-automation-id="multiselectInputContainer">
        <label for="wd-native-select">Work Authorization</label>
        <select id="wd-native-select" data-automation-id="workAuthDropdown">
          <option value="">Select</option>
          <option value="yes">Yes</option>
        </select>
        <button id="wd-custom-dropdown" type="button" data-automation-id="countryDropdown" aria-haspopup="listbox">
          Select Country
        </button>
      </div>
    </main>
  </body>
</html>`;
		const workdayUrl = "http://127.0.0.1:41234/workday-select.html";

		withDom(workdayHtml, workdayUrl, (doc) => {
			const nativeSelect = doc.querySelector("#wd-native-select");
			const customDropdown = doc.querySelector("#wd-custom-dropdown");
			expect(nativeSelect).not.toBeNull();
			expect(customDropdown).not.toBeNull();

			if (nativeSelect && customDropdown) {
				expect(workdayAdapter.isReactSelect?.(nativeSelect)).toBe(false);
				expect(workdayAdapter.isReactSelect?.(customDropdown)).toBe(true);
			}

			const summary = distillDom(doc, workdayUrl);
			expect(summary.atsPlatform).toBe("workday");

			const selectField = summary.fields.find((f) => f.id === "wd-native-select");
			const dropdownField = summary.fields.find((f) => f.id === "wd-custom-dropdown");
			expect(selectField?.kind).toBe("select");
			expect(dropdownField?.kind).toBe("combobox");
		});
	});

	test("Rippling checkboxes, radios, and native inputs inside [data-testid*='select'] wrappers keep native kinds", () => {
		const html = `<!doctype html>
<html>
  <body>
    <form data-testid="rippling-ats-form">
      <fieldset data-testid="select-work-locations">
        <legend>Preferred Work Locations</legend>
        <label><input id="loc-sf" type="checkbox" name="locations" value="sf" /> San Francisco</label>
        <label><input id="loc-ny" type="checkbox" name="locations" value="ny" /> New York</label>
      </fieldset>
      <fieldset data-testid="select-authorization">
        <legend>Authorized to work in the US?</legend>
        <label><input id="auth-yes" type="radio" name="work_auth" value="yes" /> Yes</label>
        <label><input id="auth-no" type="radio" name="work_auth" value="no" /> No</label>
      </fieldset>
      <div data-testid="select-extra-details">
        <label for="extra-note">Additional Notes</label>
        <input id="extra-note" type="text" name="notes" />
        <label for="extra-email">Contact Email</label>
        <input id="extra-email" type="email" name="email" />
        <label for="extra-bio">Summary</label>
        <textarea id="extra-bio" name="bio"></textarea>
        <div id="aria-consent" role="checkbox" aria-checked="false" aria-label="Consent">Consent</div>
      </div>
      <div class="select__control">
        <label for="react-select-country-input">Country</label>
        <input id="react-select-country-input" class="select__input" type="text" role="combobox" />
      </div>
    </form>
  </body>
</html>`;
		const url = "https://ats.rippling.com/en-US/acme/jobs/1234";

		withDom(html, url, (doc) => {
			for (const id of [
				"loc-sf",
				"loc-ny",
				"auth-yes",
				"auth-no",
				"extra-note",
				"extra-email",
				"extra-bio",
				"aria-consent",
			]) {
				const el = doc.getElementById(id);
				expect(el).not.toBeNull();
				if (el) {
					expect(ripplingAdapter.isReactSelect?.(el)).toBe(false);
				}
			}

			const comboEl = doc.getElementById("react-select-country-input");
			expect(comboEl).not.toBeNull();
			if (comboEl) {
				expect(ripplingAdapter.isReactSelect?.(comboEl)).toBe(true);
			}

			const summary = distillDom(doc, url);
			expect(summary.atsPlatform).toBe("rippling");

			const byId = new Map(summary.fields.map((f) => [f.id, f.kind]));
			expect(byId.get("loc-sf")).toBe("checkbox");
			expect(byId.get("loc-ny")).toBe("checkbox");
			expect(byId.get("auth-yes")).toBe("radio");
			expect(byId.get("extra-note")).toBe("text");
			expect(byId.get("extra-email")).toBe("email");
			expect(byId.get("extra-bio")).toBe("textarea");
			expect(byId.get("aria-consent")).toBe("checkbox");
			expect(byId.get("react-select-country-input")).toBe("combobox");
			expect(summary.fields.filter((f) => f.kind === "combobox")).toHaveLength(1);
		});
	});

	test("Greenhouse, Workday, and Rippling isReactSelect exclude native non-combobox controls", () => {
		const html = `<!doctype html>
<html>
  <body>
    <div class="select__control" data-automation-id="multiselectInputContainer" data-testid="select-wrapper">
      <select id="el-select"><option value="a">A</option></select>
      <textarea id="el-textarea"></textarea>
      <div id="el-radiogroup" role="radiogroup"></div>
      <div id="el-aria-checkbox" role="checkbox"></div>
      <input id="el-hidden" type="hidden" />
      <input id="el-submit" type="submit" />
      <input id="el-button" type="button" />
      <input id="el-reset" type="reset" />
      <input id="el-image" type="image" />
      <input id="el-checkbox" type="checkbox" />
      <input id="el-radio" type="radio" />
      <input id="el-file" type="file" />
      <input id="el-date" type="date" />
      <input id="el-month" type="month" />
      <input id="el-number" type="number" />
      <input id="el-email" type="email" />
      <input id="el-tel" type="tel" />
      <input id="el-url" type="url" />
      <input id="el-text" type="text" />
      <input id="el-search" type="search" />
      <input id="el-default" />
      <button id="el-btn-trigger" type="button" aria-haspopup="listbox">Choose</button>
    </div>
  </body>
</html>`;

		withDom(html, "https://boards.greenhouse.io/acme/jobs/1", (doc) => {
			const excludedIds = [
				"el-select",
				"el-textarea",
				"el-radiogroup",
				"el-aria-checkbox",
				"el-hidden",
				"el-submit",
				"el-button",
				"el-reset",
				"el-image",
				"el-checkbox",
				"el-radio",
				"el-file",
				"el-date",
				"el-month",
				"el-number",
				"el-email",
				"el-tel",
				"el-url",
			];
			for (const id of excludedIds) {
				const el = doc.getElementById(id);
				expect(el).not.toBeNull();
				if (el) {
					expect(greenhouseAdapter.isReactSelect?.(el)).toBe(false);
					expect(workdayAdapter.isReactSelect?.(el)).toBe(false);
					expect(ripplingAdapter.isReactSelect?.(el)).toBe(false);
				}
			}

			for (const id of ["el-text", "el-search", "el-default", "el-btn-trigger"]) {
				const el = doc.getElementById(id);
				expect(el).not.toBeNull();
				if (el) {
					expect(greenhouseAdapter.isReactSelect?.(el)).toBe(true);
					expect(workdayAdapter.isReactSelect?.(el)).toBe(true);
					expect(ripplingAdapter.isReactSelect?.(el)).toBe(true);
				}
			}
		});
	});

	test("extractGenericMetadata ignores localhost, loopback, and numeric IPv4 hosts when og:site_name is absent", () => {
		const htmlWithoutOg = `<!doctype html>
<html>
  <head><title>Analytics Engineer</title></head>
  <body><h1>Analytics Engineer</h1></body>
</html>`;

		for (const url of [
			"http://127.0.0.1:41234/apply.html",
			"http://localhost:3000/apply.html",
			"http://[::1]:8080/apply.html",
			"http://192.168.1.25:9000/apply.html",
		]) {
			withDom(htmlWithoutOg, url, (doc) => {
				const meta = extractGenericMetadata(url, doc);
				expect(meta.company).toBe("");
				expect(meta.role).toBe("Analytics Engineer");
			});
		}

		const htmlWithOg = `<!doctype html>
<html>
  <head>
    <meta property="og:site_name" content="Local Test Corp" />
    <title>Analytics Engineer</title>
  </head>
  <body><h1>Analytics Engineer</h1></body>
</html>`;

		withDom(htmlWithOg, "http://127.0.0.1:41234/apply.html", (doc) => {
			const meta = extractGenericMetadata("http://127.0.0.1:41234/apply.html", doc);
			expect(meta.company).toBe("Local Test Corp");
		});

		withDom(htmlWithoutOg, "https://www.acme.com/careers/123", (doc) => {
			const meta = extractGenericMetadata("https://www.acme.com/careers/123", doc);
			expect(meta.company).toBe("acme");
		});
	});
});

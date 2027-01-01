import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { FIELD_HIGHLIGHT_ATTR, fillCheckboxControl, fillForm } from "../../src/core/engine";
import { CandidateProfileSchema } from "../../src/core/schema";

function mustGetById(doc: Document, id: string): HTMLElement {
	const el = doc.getElementById(id);
	if (!el) throw new Error(`Missing element #${id}`);
	return el;
}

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

async function withDomAsync<T>(
	html: string,
	url: string,
	fn: (doc: Document) => Promise<T>,
): Promise<T> {
	const win = new Window({ url });
	try {
		win.document.write(html);
		win.document.close();
		return await fn(win.document as unknown as Document);
	} finally {
		void win.close();
	}
}

function makeProfile(overrides?: {
	skills?: string[];
	gender?: string;
	hispanicLatino?: string;
	raceEthnicity?: string;
	veteranStatus?: string;
	disabilityStatus?: string;
}) {
	return CandidateProfileSchema.parse({
		personal: {
			firstName: "Pipo",
			lastName: "Tester",
			email: "pipo@example.com",
		},
		eeo: {
			gender: overrides?.gender ?? "Male",
			...(overrides?.hispanicLatino !== undefined
				? { hispanicLatino: overrides.hispanicLatino }
				: {}),
			raceEthnicity: overrides?.raceEthnicity ?? "Black",
			veteranStatus: overrides?.veteranStatus ?? "I am not a protected veteran",
			disabilityStatus: overrides?.disabilityStatus ?? "No, I do not have a disability",
		},
		activeVariantId: "var-1",
		variants: [
			{
				id: "var-1",
				name: "Default Resume",
				fileName: "resume.pdf",
				skills: overrides?.skills ?? ["SQL", "Python", "dbt", "Snowflake"],
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			},
		],
	});
}

describe("tokenized multi-value & EEO synonym checkbox matching", () => {
	test("splits comma, semicolon, and pipe delimited targets on native and ARIA checkboxes", () => {
		withDom(
			`<!doctype html><html><body>
				<label><input id="cb_sql" type="checkbox" value="SQL" /> SQL</label>
				<label><input id="cb_python" type="checkbox" value="Python" /> Python</label>
				<label><input id="cb_rust" type="checkbox" value="Rust" /> Rust</label>
				<label><input id="cb_go" type="checkbox" value="Go" /> Go</label>
				<div id="aria_dbt" role="checkbox" aria-checked="false">dbt</div>
				<div id="aria_java" role="checkbox" aria-checked="false">Java</div>
			</body></html>`,
			"https://example.com/apply",
			(doc) => {
				const ariaDbt = doc.getElementById("aria_dbt") as HTMLElement;
				const ariaJava = doc.getElementById("aria_java") as HTMLElement;
				for (const el of [ariaDbt, ariaJava]) {
					el.addEventListener("click", () => {
						el.setAttribute(
							"aria-checked",
							el.getAttribute("aria-checked") === "true" ? "false" : "true",
						);
					});
				}

				const target = "SQL, Python; dbt | Go";
				expect(fillCheckboxControl(mustGetById(doc, "cb_sql"), target, { doc })).toEqual({
					verified: true,
					resolvedIntent: true,
					isYesNoGroup: false,
				});
				expect(fillCheckboxControl(mustGetById(doc, "cb_python"), target, { doc })).toEqual({
					verified: true,
					resolvedIntent: true,
					isYesNoGroup: false,
				});
				expect(fillCheckboxControl(mustGetById(doc, "cb_go"), target, { doc })).toEqual({
					verified: true,
					resolvedIntent: true,
					isYesNoGroup: false,
				});
				expect(fillCheckboxControl(mustGetById(doc, "cb_rust"), target, { doc })).toEqual({
					verified: false,
					resolvedIntent: null,
					isYesNoGroup: false,
				});
				expect(fillCheckboxControl(ariaDbt, target, { doc })).toEqual({
					verified: true,
					resolvedIntent: true,
					isYesNoGroup: false,
				});
				expect(fillCheckboxControl(ariaJava, target, { doc })).toEqual({
					verified: false,
					resolvedIntent: null,
					isYesNoGroup: false,
				});
			},
		);
	});

	test("matches EEO synonym labels on native and ARIA checkboxes while rejecting non-matches", () => {
		withDom(
			`<!doctype html><html><body>
				<label><input id="gender_man" type="checkbox" value="man" /> Man</label>
				<label><input id="gender_woman" type="checkbox" value="woman" /> Woman</label>
				<label><input id="race_aa" type="checkbox" value="aa" /> African American</label>
				<label><input id="race_multi" type="checkbox" value="multi" /> Multiracial</label>
				<div id="aria_decline" role="checkbox" aria-checked="false">Prefer not to say</div>
			</body></html>`,
			"https://example.com/apply",
			(doc) => {
				const ariaDecline = doc.getElementById("aria_decline") as HTMLElement;
				ariaDecline.addEventListener("click", () => {
					ariaDecline.setAttribute("aria-checked", "true");
				});

				expect(
					fillCheckboxControl(mustGetById(doc, "gender_man"), "Male", {
						doc,
						isEeoContext: true,
					}).verified,
				).toBe(true);
				expect(
					fillCheckboxControl(mustGetById(doc, "gender_woman"), "Male", {
						doc,
						isEeoContext: true,
					}).verified,
				).toBe(false);
				expect(
					fillCheckboxControl(mustGetById(doc, "race_aa"), "Black", {
						doc,
						isEeoContext: true,
					}).verified,
				).toBe(true);
				expect(
					fillCheckboxControl(mustGetById(doc, "race_multi"), "Two or More Races", {
						doc,
						isEeoContext: true,
					}).verified,
				).toBe(true);
				expect(
					fillCheckboxControl(ariaDecline, "Decline to self-identify", {
						doc,
						isEeoContext: true,
					}).verified,
				).toBe(true);
			},
		);
	});

	test("enforces polarity guards and ignores default 'on' value attribute", () => {
		withDom(
			`<!doctype html><html><body>
				<label><input id="vet_yes" type="checkbox" value="veteran" /> I identify as a protected veteran</label>
				<label><input id="vet_no" type="checkbox" value="veteran" /> I am not a protected veteran</label>
				<label><input id="dis_yes" type="checkbox" value="yes" /> Yes, I have a disability</label>
				<label><input id="dis_no" type="checkbox" value="no" /> No, I do not have a disability</label>
				<label><input id="dis_decline" type="checkbox" value="decline" /> I do not wish to answer</label>
				<label><input id="default_on_cb" type="checkbox" /> Consent to terms</label>
			</body></html>`,
			"https://example.com/apply",
			(doc) => {
				// Negative answer must never check affirmative option
				expect(
					fillCheckboxControl(mustGetById(doc, "vet_yes"), "I am not a protected veteran", {
						doc,
						isEeoContext: true,
					}),
				).toEqual({ verified: false, resolvedIntent: null, isYesNoGroup: false });

				// Affirmative answer must never check negative or decline options
				expect(
					fillCheckboxControl(mustGetById(doc, "dis_no"), "Yes, I have a disability", {
						doc,
						isEeoContext: true,
					}),
				).toEqual({ verified: false, resolvedIntent: null, isYesNoGroup: false });
				expect(
					fillCheckboxControl(mustGetById(doc, "dis_decline"), "Yes, I have a disability", {
						doc,
						isEeoContext: true,
					}),
				).toEqual({ verified: false, resolvedIntent: null, isYesNoGroup: false });

				// Opaque value="veteran" must not bypass polarity-conflicting visible label
				expect(
					fillCheckboxControl(mustGetById(doc, "vet_no"), "Protected Veteran", {
						doc,
						isEeoContext: true,
					}),
				).toEqual({ verified: false, resolvedIntent: null, isYesNoGroup: false });

				// Leading boolean clause must not split bare "Yes" into a standalone token
				expect(
					fillCheckboxControl(mustGetById(doc, "dis_yes"), "Yes, I have a disability", {
						doc,
						isEeoContext: true,
					}).verified,
				).toBe(true);
				expect(
					fillCheckboxControl(mustGetById(doc, "dis_no"), "No, I do not have a disability", {
						doc,
						isEeoContext: true,
					}).verified,
				).toBe(true);

				// Checkbox without explicit value attribute defaults to "on" in DOM — must not match "on"
				expect(fillCheckboxControl(mustGetById(doc, "default_on_cb"), "on, off", { doc })).toEqual({
					verified: false,
					resolvedIntent: null,
					isYesNoGroup: false,
				});
			},
		);
	});
});

describe("fillForm multi-checkbox group sibling reconciliation", () => {
	test("checks matching skills fieldset options, skips non-matching siblings with zero failure highlights, and completes cleanly", async () => {
		await withDomAsync(
			`<!doctype html><html><body>
				<form>
					<label for="first_name">First Name</label>
					<input id="first_name" type="text" />
					<fieldset>
						<legend>Skills *</legend>
						<label><input id="skill_sql" type="checkbox" value="SQL" required /> SQL</label>
						<label><input id="skill_python" type="checkbox" value="Python" required /> Python</label>
						<label><input id="skill_java" type="checkbox" value="Java" required /> Java</label>
						<label><input id="skill_rust" type="checkbox" value="Rust" required /> Rust</label>
					</fieldset>
				</form>
			</body></html>`,
			"https://example.com/apply",
			async (doc) => {
				const result = await fillForm(doc, "https://example.com/apply", {
					profile: makeProfile({ skills: ["SQL", "Python"] }),
					dictionary: [],
					delayRangeMs: [0, 0],
					applyHighlights: true,
					scrollToFirstMissing: false,
				});

				expect((doc.getElementById("skill_sql") as HTMLInputElement).checked).toBe(true);
				expect((doc.getElementById("skill_python") as HTMLInputElement).checked).toBe(true);
				expect((doc.getElementById("skill_java") as HTMLInputElement).checked).toBe(false);
				expect((doc.getElementById("skill_rust") as HTMLInputElement).checked).toBe(false);

				const statusBySelector = new Map(result.outcomes.map((o) => [o.selector, o.status]));
				expect(statusBySelector.get("#skill_sql")).toBe("filled");
				expect(statusBySelector.get("#skill_python")).toBe("filled");
				expect(statusBySelector.get("#skill_java")).toBe("skipped");
				expect(statusBySelector.get("#skill_rust")).toBe("skipped");

				expect(result.missingFields).toHaveLength(0);
				expect(result.completionStatus).toBe("complete");

				// Zero red failure highlights on unchecked siblings
				expect(doc.getElementById("skill_java")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();
				expect(doc.getElementById("skill_rust")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();
			},
		);
	});

	test("reconciles ARIA role='checkbox' controls inside role='group' and shared-name native checkboxes", async () => {
		await withDomAsync(
			`<!doctype html><html><body>
				<form>
					<div role="group" aria-label="Technical Skills">
						<button type="button" id="aria_sql" role="checkbox" aria-checked="false" aria-label="Skills: SQL">SQL</button>
						<button type="button" id="aria_go" role="checkbox" aria-checked="false" aria-label="Skills: Go">Go</button>
					</div>
					<div>
						<label><input id="named_python" name="skills" type="checkbox" value="Python" /> Python</label>
						<label><input id="named_elixir" name="skills" type="checkbox" value="Elixir" /> Elixir</label>
					</div>
				</form>
			</body></html>`,
			"https://example.com/apply",
			async (doc) => {
				for (const id of ["aria_sql", "aria_go"]) {
					const el = doc.getElementById(id) as HTMLElement;
					el.addEventListener("click", () => {
						el.setAttribute(
							"aria-checked",
							el.getAttribute("aria-checked") === "true" ? "false" : "true",
						);
					});
				}

				const result = await fillForm(doc, "https://example.com/apply", {
					profile: makeProfile({ skills: ["SQL", "Python"] }),
					dictionary: [],
					delayRangeMs: [0, 0],
					applyHighlights: true,
					scrollToFirstMissing: false,
				});

				expect(doc.getElementById("aria_sql")?.getAttribute("aria-checked")).toBe("true");
				expect(doc.getElementById("aria_go")?.getAttribute("aria-checked")).toBe("false");
				expect((doc.getElementById("named_python") as HTMLInputElement).checked).toBe(true);
				expect((doc.getElementById("named_elixir") as HTMLInputElement).checked).toBe(false);

				const statusBySelector = new Map(result.outcomes.map((o) => [o.selector, o.status]));
				expect(statusBySelector.get("#aria_sql")).toBe("filled");
				expect(statusBySelector.get("#aria_go")).toBe("skipped");
				expect(statusBySelector.get("#named_python")).toBe("filled");
				expect(statusBySelector.get("#named_elixir")).toBe("skipped");
				expect(result.completionStatus).toBe("complete");
				expect(doc.getElementById("aria_go")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();
				expect(doc.getElementById("named_elixir")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();
			},
		);
	});

	test("matches EEO synonym checkbox groups and skips non-matching siblings cleanly", async () => {
		await withDomAsync(
			`<!doctype html><html><body>
				<form>
					<fieldset>
						<legend>Gender</legend>
						<label><input id="g_man" type="checkbox" value="man" /> Man</label>
						<label><input id="g_woman" type="checkbox" value="woman" /> Woman</label>
						<label><input id="g_decline" type="checkbox" value="decline" /> Prefer not to say</label>
					</fieldset>
					<fieldset>
						<legend>Race / Ethnicity</legend>
						<label><input id="r_aa" type="checkbox" value="aa" /> African American</label>
						<label><input id="r_white" type="checkbox" value="white" /> White</label>
					</fieldset>
				</form>
			</body></html>`,
			"https://example.com/apply",
			async (doc) => {
				const result = await fillForm(doc, "https://example.com/apply", {
					profile: makeProfile({ gender: "Male", raceEthnicity: "Black" }),
					dictionary: [],
					delayRangeMs: [0, 0],
					applyHighlights: true,
					scrollToFirstMissing: false,
				});

				expect((doc.getElementById("g_man") as HTMLInputElement).checked).toBe(true);
				expect((doc.getElementById("g_woman") as HTMLInputElement).checked).toBe(false);
				expect((doc.getElementById("g_decline") as HTMLInputElement).checked).toBe(false);
				expect((doc.getElementById("r_aa") as HTMLInputElement).checked).toBe(true);
				expect((doc.getElementById("r_white") as HTMLInputElement).checked).toBe(false);

				const statusBySelector = new Map(result.outcomes.map((o) => [o.selector, o.status]));
				expect(statusBySelector.get("#g_man")).toBe("filled");
				expect(statusBySelector.get("#g_woman")).toBe("skipped");
				expect(statusBySelector.get("#g_decline")).toBe("skipped");
				expect(statusBySelector.get("#r_aa")).toBe("filled");
				expect(statusBySelector.get("#r_white")).toBe("skipped");
				expect(result.completionStatus).toBe("complete");
			},
		);
	});

	test("reconciles matched required and aria-required EEO checkbox groups with zero missing fields or highlights", async () => {
		await withDomAsync(
			`<!doctype html><html><body>
				<form>
					<fieldset>
						<legend>Gender *</legend>
						<label><input id="g_man" type="checkbox" value="man" required /> Man</label>
						<label><input id="g_woman" type="checkbox" value="woman" required /> Woman</label>
						<label><input id="g_decline" type="checkbox" value="decline" required /> Prefer not to say</label>
					</fieldset>
					<fieldset>
						<legend>Race / Ethnicity *</legend>
						<label><input id="r_aa" type="checkbox" value="aa" aria-required="true" /> African American</label>
						<label><input id="r_white" type="checkbox" value="white" aria-required="true" /> White</label>
					</fieldset>
				</form>
			</body></html>`,
			"https://example.com/apply",
			async (doc) => {
				const result = await fillForm(doc, "https://example.com/apply", {
					profile: makeProfile({ gender: "Male", raceEthnicity: "Black" }),
					dictionary: [],
					delayRangeMs: [0, 0],
					applyHighlights: true,
					scrollToFirstMissing: false,
				});

				expect((doc.getElementById("g_man") as HTMLInputElement).checked).toBe(true);
				expect((doc.getElementById("g_woman") as HTMLInputElement).checked).toBe(false);
				expect((doc.getElementById("g_decline") as HTMLInputElement).checked).toBe(false);
				expect((doc.getElementById("r_aa") as HTMLInputElement).checked).toBe(true);
				expect((doc.getElementById("r_white") as HTMLInputElement).checked).toBe(false);

				const statusBySelector = new Map(result.outcomes.map((o) => [o.selector, o.status]));
				expect(statusBySelector.get("#g_man")).toBe("filled");
				expect(statusBySelector.get("#g_woman")).toBe("skipped");
				expect(statusBySelector.get("#g_decline")).toBe("skipped");
				expect(statusBySelector.get("#r_aa")).toBe("filled");
				expect(statusBySelector.get("#r_white")).toBe("skipped");

				expect(result.missingFields).toHaveLength(0);
				expect(result.completionStatus).toBe("complete");

				expect(doc.getElementById("g_woman")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();
				expect(doc.getElementById("g_decline")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();
				expect(doc.getElementById("r_white")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();
			},
		);
	});

	test("collapses unmatched required EEO checkbox group to one representative missing field", async () => {
		await withDomAsync(
			`<!doctype html><html><body>
				<form>
					<label for="first_name">First Name</label>
					<input id="first_name" type="text" />
					<fieldset>
						<legend>Gender *</legend>
						<label><input id="g_man" type="checkbox" value="man" required /> Man</label>
						<label><input id="g_woman" type="checkbox" value="woman" required /> Woman</label>
						<label><input id="g_decline" type="checkbox" value="decline" required /> Prefer not to say</label>
					</fieldset>
				</form>
			</body></html>`,
			"https://example.com/apply",
			async (doc) => {
				const result = await fillForm(doc, "https://example.com/apply", {
					profile: makeProfile({ gender: "Non-binary" }),
					dictionary: [],
					delayRangeMs: [0, 0],
					applyHighlights: true,
					scrollToFirstMissing: false,
				});

				expect((doc.getElementById("g_man") as HTMLInputElement).checked).toBe(false);
				expect((doc.getElementById("g_woman") as HTMLInputElement).checked).toBe(false);
				expect((doc.getElementById("g_decline") as HTMLInputElement).checked).toBe(false);

				const statusBySelector = new Map(result.outcomes.map((o) => [o.selector, o.status]));
				expect(statusBySelector.get("#g_man")).toBe("skipped");
				expect(statusBySelector.get("#g_woman")).toBe("skipped");
				expect(statusBySelector.get("#g_decline")).toBe("skipped");

				expect(result.missingFields).toHaveLength(1);
				expect(result.missingFields[0]?.selector).toBe("#g_man");
				expect(result.completionStatus).toBe("partial");

				expect(doc.getElementById("g_man")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("missing");
				expect(doc.getElementById("g_woman")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();
				expect(doc.getElementById("g_decline")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();
			},
		);
	});

	test("keeps unmatched optional EEO checkbox groups complete with zero missing fields", async () => {
		await withDomAsync(
			`<!doctype html><html><body>
				<form>
					<label for="first_name">First Name</label>
					<input id="first_name" type="text" />
					<fieldset>
						<legend>Gender</legend>
						<label><input id="g_man" type="checkbox" value="man" /> Man</label>
						<label><input id="g_woman" type="checkbox" value="woman" /> Woman</label>
						<label><input id="g_decline" type="checkbox" value="decline" /> Prefer not to say</label>
					</fieldset>
				</form>
			</body></html>`,
			"https://example.com/apply",
			async (doc) => {
				const result = await fillForm(doc, "https://example.com/apply", {
					profile: makeProfile({ gender: "Non-binary" }),
					dictionary: [],
					delayRangeMs: [0, 0],
					applyHighlights: true,
					scrollToFirstMissing: false,
				});

				const statusBySelector = new Map(result.outcomes.map((o) => [o.selector, o.status]));
				expect(statusBySelector.get("#g_man")).toBe("skipped");
				expect(statusBySelector.get("#g_woman")).toBe("skipped");
				expect(statusBySelector.get("#g_decline")).toBe("skipped");

				expect(result.missingFields).toHaveLength(0);
				expect(result.completionStatus).toBe("complete");
				expect(doc.getElementById("g_man")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();
				expect(doc.getElementById("g_woman")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();
				expect(doc.getElementById("g_decline")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();
			},
		);
	});

	test("flags unmatched multi-checkbox group once and keeps standalone required consent flagged", async () => {
		await withDomAsync(
			`<!doctype html><html><body>
				<form>
					<fieldset>
						<legend>Skills</legend>
						<label><input id="skill_elixir" type="checkbox" value="Elixir" /> Elixir</label>
						<label><input id="skill_haskell" type="checkbox" value="Haskell" /> Haskell</label>
						<label><input id="skill_erlang" type="checkbox" value="Erlang" /> Erlang</label>
					</fieldset>
					<div class="field">
						<label><input id="consent_required" type="checkbox" required /> I agree to allow processing of my application data. *</label>
						<label><input id="consent_disabled" type="checkbox" disabled /> Disabled future consent</label>
					</div>
				</form>
			</body></html>`,
			"https://example.com/apply",
			async (doc) => {
				const result = await fillForm(doc, "https://example.com/apply", {
					profile: makeProfile({ skills: ["SQL", "Python"] }),
					dictionary: [],
					delayRangeMs: [0, 0],
					applyHighlights: true,
					scrollToFirstMissing: false,
				});

				// Unmatched group flags only the first sibling as needs_manual and skips the rest
				const statusBySelector = new Map(result.outcomes.map((o) => [o.selector, o.status]));
				expect(statusBySelector.get("#skill_elixir")).toBe("needs_manual");
				expect(statusBySelector.get("#skill_haskell")).toBe("skipped");
				expect(statusBySelector.get("#skill_erlang")).toBe("skipped");
				expect(doc.getElementById("skill_haskell")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();
				expect(doc.getElementById("skill_erlang")?.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();

				// Standalone consent remains unchecked and in missingFields; disabled consent stays untouched
				expect((doc.getElementById("consent_required") as HTMLInputElement).checked).toBe(false);
				expect((doc.getElementById("consent_disabled") as HTMLInputElement).checked).toBe(false);
				expect(result.missingFields.map((f) => f.selector)).toContain("#consent_required");
			},
		);
	});

	test("fills four-option EEOC Race / Ethnicity fieldset accurately for non-Hispanic Asian and Hispanic profiles", async () => {
		const fieldsetHtml = `<!doctype html><html><body>
			<form>
				<fieldset>
					<legend>Race / Ethnicity</legend>
					<label><input id="race_white" type="checkbox" value="white" /> White (Not Hispanic or Latino)</label>
					<label><input id="race_asian" type="checkbox" value="asian" /> Asian (Not Hispanic or Latino)</label>
					<label><input id="race_black" type="checkbox" value="black" /> Black or African American (Not Hispanic or Latino)</label>
					<label><input id="race_hispanic" type="checkbox" value="hispanic" /> Hispanic or Latino</label>
				</fieldset>
			</form>
		</body></html>`;

		// Non-Hispanic Asian profile: only Asian is checked; White, Black, and Hispanic remain unchecked
		await withDomAsync(fieldsetHtml, "https://example.com/apply", async (doc) => {
			const result = await fillForm(doc, "https://example.com/apply", {
				profile: makeProfile({
					hispanicLatino: "No",
					raceEthnicity: "Asian",
				}),
				dictionary: [],
				delayRangeMs: [0, 0],
				applyHighlights: true,
				scrollToFirstMissing: false,
			});

			expect((doc.getElementById("race_white") as HTMLInputElement).checked).toBe(false);
			expect((doc.getElementById("race_asian") as HTMLInputElement).checked).toBe(true);
			expect((doc.getElementById("race_black") as HTMLInputElement).checked).toBe(false);
			expect((doc.getElementById("race_hispanic") as HTMLInputElement).checked).toBe(false);
			expect(result.missingFields).toHaveLength(0);
			expect(result.completionStatus).toBe("complete");
		});

		// Hispanic profile: only Hispanic or Latino is checked; White, Asian, and Black remain unchecked
		await withDomAsync(fieldsetHtml, "https://example.com/apply", async (doc) => {
			const result = await fillForm(doc, "https://example.com/apply", {
				profile: makeProfile({
					hispanicLatino: "Yes",
					raceEthnicity: "Hispanic or Latino",
				}),
				dictionary: [],
				delayRangeMs: [0, 0],
				applyHighlights: true,
				scrollToFirstMissing: false,
			});

			expect((doc.getElementById("race_white") as HTMLInputElement).checked).toBe(false);
			expect((doc.getElementById("race_asian") as HTMLInputElement).checked).toBe(false);
			expect((doc.getElementById("race_black") as HTMLInputElement).checked).toBe(false);
			expect((doc.getElementById("race_hispanic") as HTMLInputElement).checked).toBe(true);
			expect(result.missingFields).toHaveLength(0);
			expect(result.completionStatus).toBe("complete");
		});
	});
});

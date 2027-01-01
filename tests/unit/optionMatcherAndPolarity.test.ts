import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import {
	classifyOptionPolarity,
	fillCombobox,
	fillForm,
	hasPolarityConflict,
	hasTextPolarityConflict,
	matchesWholeWord,
	normalizeLabel,
	scoreOptionMatch,
	selectBestOption,
	selectBestOptionMatch,
	selectRadioOption,
	valuesMatchAfterFill,
} from "../../src/core/engine";
import { stripParentheticalEeocQualifier } from "../../src/core/engine/optionMatcher";
import { CandidateProfileSchema } from "../../src/core/schema";

const GREENHOUSE_URL = "https://boards.greenhouse.io/acmegames/jobs/7777";

describe("optionMatcher polarity classification and conflict detection", () => {
	test("classifies affirmative, negative, decline, and neutral stances accurately", () => {
		// Decline / opt-out phrases
		expect(classifyOptionPolarity("Decline to self-identify")).toBe("decline");
		expect(classifyOptionPolarity("I prefer not to answer")).toBe("decline");
		expect(classifyOptionPolarity("I wish not to disclose")).toBe("decline");
		expect(classifyOptionPolarity("I do not wish to answer")).toBe("decline");
		expect(classifyOptionPolarity("I don't wish to answer")).toBe("decline");
		expect(classifyOptionPolarity(normalizeLabel("I don't wish to answer"))).toBe("decline");
		expect(classifyOptionPolarity("I do not want to answer")).toBe("decline");
		expect(classifyOptionPolarity("I would rather not say")).toBe("decline");

		// Negation tokens
		expect(classifyOptionPolarity("No")).toBe("negative");
		expect(classifyOptionPolarity("I am not a protected veteran")).toBe("negative");
		expect(classifyOptionPolarity("Not a protected veteran")).toBe("negative");
		expect(classifyOptionPolarity("No, I do not have a disability")).toBe("negative");
		expect(classifyOptionPolarity("I never served")).toBe("negative");
		expect(classifyOptionPolarity("None of the above")).toBe("negative");
		expect(classifyOptionPolarity("Without sponsorship")).toBe("negative");
		expect(classifyOptionPolarity("Neither option applies")).toBe("negative");
		expect(classifyOptionPolarity("Nor this one")).toBe("negative");
		expect(classifyOptionPolarity("I don't have a disability")).toBe("negative");
		expect(classifyOptionPolarity("I dont have a disability")).toBe("negative");
		expect(classifyOptionPolarity("Does not require sponsorship")).toBe("negative");
		expect(classifyOptionPolarity("Did not attend")).toBe("negative");

		// Affirmative tokens
		expect(classifyOptionPolarity("Yes")).toBe("affirmative");
		expect(classifyOptionPolarity("Yes, I have a disability")).toBe("affirmative");
		expect(classifyOptionPolarity("Yes, I am authorized to work in the US")).toBe("affirmative");

		// Neutral options (including Non-binary and location strings)
		expect(classifyOptionPolarity("Protected Veteran")).toBe("neutral");
		expect(classifyOptionPolarity("I am a protected veteran")).toBe("neutral");
		expect(classifyOptionPolarity("Have a disability")).toBe("neutral");
		expect(classifyOptionPolarity("Non-binary")).toBe("neutral");
		expect(classifyOptionPolarity("Miami, FL")).toBe("neutral");
		expect(classifyOptionPolarity("North Carolina")).toBe("neutral");
	});

	test("enforces decline isolation and negative polarity conflict rules", () => {
		expect(hasPolarityConflict("negative", "negative")).toBe(false);
		expect(hasPolarityConflict("negative", "affirmative")).toBe(true);
		expect(hasPolarityConflict("negative", "neutral")).toBe(true);
		expect(hasPolarityConflict("negative", "decline")).toBe(true);

		expect(hasPolarityConflict("decline", "decline")).toBe(false);
		expect(hasPolarityConflict("decline", "negative")).toBe(true);
		expect(hasPolarityConflict("decline", "affirmative")).toBe(true);
		expect(hasPolarityConflict("decline", "neutral")).toBe(true);

		expect(hasPolarityConflict("affirmative", "affirmative")).toBe(false);
		expect(hasPolarityConflict("affirmative", "neutral")).toBe(false);
		expect(hasPolarityConflict("affirmative", "negative")).toBe(true);
		expect(hasPolarityConflict("affirmative", "decline")).toBe(true);

		expect(hasPolarityConflict("neutral", "neutral")).toBe(false);
		expect(hasPolarityConflict("neutral", "affirmative")).toBe(false);
		expect(hasPolarityConflict("neutral", "negative")).toBe(true);
		expect(hasPolarityConflict("neutral", "decline")).toBe(true);

		expect(hasTextPolarityConflict("I am not a protected veteran", "Protected Veteran")).toBe(true);
		expect(
			hasTextPolarityConflict("I don't wish to answer", "No, I do not have a disability"),
		).toBe(true);
		expect(hasTextPolarityConflict("Yes, I have a disability", "Have a disability")).toBe(false);
	});

	test("scoreOptionMatch returns 0 and matchesWholeWord returns false on polarity conflicts", () => {
		expect(scoreOptionMatch("I am not a protected veteran", "Protected Veteran")).toBe(0);
		expect(scoreOptionMatch("I am not a protected veteran", "I am a protected veteran")).toBe(0);
		expect(scoreOptionMatch("I am not a protected veteran", "I don't wish to answer")).toBe(0);
		expect(scoreOptionMatch("I am not a protected veteran", "Not a protected veteran")).toBe(0.8);

		expect(scoreOptionMatch("No, I do not have a disability", "Have a disability")).toBe(0);
		expect(scoreOptionMatch("No, I do not have a disability", "Yes, I have a disability")).toBe(0);
		expect(scoreOptionMatch("No, I do not have a disability", "I do not want to answer")).toBe(0);
		expect(
			scoreOptionMatch("No, I do not have a disability", "Do not have a disability"),
		).toBeGreaterThanOrEqual(0.8);

		expect(scoreOptionMatch("Yes, I have a disability", "No, I do not have a disability")).toBe(0);
		expect(scoreOptionMatch("Yes, I have a disability", "Do not have a disability")).toBe(0);
		expect(scoreOptionMatch("Yes, I have a disability", "Have a disability")).toBe(0.8);

		expect(
			matchesWholeWord(
				normalizeLabel("I am not a protected veteran"),
				normalizeLabel("Protected Veteran"),
			),
		).toBe(false);
		expect(
			matchesWholeWord(
				normalizeLabel("No, I do not have a disability"),
				normalizeLabel("Have a disability"),
			),
		).toBe(false);
		expect(
			matchesWholeWord(
				normalizeLabel("I am not a protected veteran"),
				normalizeLabel("Not a protected veteran"),
			),
		).toBe(true);

		// Preserves location token expansion
		expect(scoreOptionMatch("Miami, FL", "Miami, Florida, United States")).toBeGreaterThan(0.5);
		expect(scoreOptionMatch("Miami, FL", "Miami, Florida")).toBeGreaterThanOrEqual(0.6);
		expect(scoreOptionMatch("US", "United States")).toBeGreaterThanOrEqual(0.6);
	});

	test("selectBestOptionMatch breaks ties by Jaccard similarity and token length, and rejects ambiguous ties", () => {
		// Longer option appears first in DOM order, shorter closer match appears second
		const tieBroken = selectBestOptionMatch("Not a protected veteran", [
			{
				item: "long",
				label: "I am not a protected veteran under any federal classification",
			},
			{
				item: "close",
				label: "I am not a protected veteran",
			},
		]);
		expect(tieBroken?.item).toBe("close");

		// Genuine ambiguous tie (identical score, Jaccard, and token length on distinct options) is rejected
		const ambiguous = selectBestOptionMatch("Protected Veteran", [
			{ item: "a", label: "Disabled Protected Veteran" },
			{ item: "b", label: "Active Protected Veteran" },
		]);
		expect(ambiguous).toBeNull();

		// Duplicate identical options do not cause an ambiguous tie rejection
		const duplicate = selectBestOptionMatch("United States", [
			{ item: "popular", label: "United States" },
			{ item: "alpha", label: "United States" },
		]);
		expect(duplicate?.item).toBe("popular");
	});
});

describe("selectBestOption polarity safety and placeholder/disabled filtering", () => {
	test("never selects positive veteran or disability options for negated targets", () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<select id="vet-positive-only">
					<option value="">Select...</option>
					<option value="1">Protected Veteran</option>
					<option value="2">I am a protected veteran</option>
					<option value="3">I don't wish to answer</option>
				</select>
				<select id="vet-with-neg">
					<option value="">Select...</option>
					<option value="1">Protected Veteran</option>
					<option value="2">Status: I am not a protected veteran under any federal classification</option>
					<option value="3">Status: not a protected veteran</option>
				</select>
				<select id="disability-select">
					<option value="">Select...</option>
					<option value="yes">Yes, I have a disability</option>
					<option value="pos">Have a disability</option>
					<option value="decline">I do not want to answer</option>
				</select>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		const vetPosOnly = doc.getElementById("vet-positive-only") as HTMLSelectElement;
		expect(selectBestOption(vetPosOnly, "I am not a protected veteran")).toBeNull();
		expect(vetPosOnly.value).toBe("");

		const vetWithNeg = doc.getElementById("vet-with-neg") as HTMLSelectElement;
		expect(selectBestOption(vetWithNeg, "Not a protected veteran")).toBe(
			"Status: not a protected veteran",
		);
		expect(vetWithNeg.value).toBe("3");

		const disabilitySel = doc.getElementById("disability-select") as HTMLSelectElement;
		expect(selectBestOption(disabilitySel, "No, I do not have a disability")).toBeNull();
		expect(disabilitySel.value).toBe("");
	});

	test("never selects negated disability option for affirmative target", () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<select id="disability-neg-only">
					<option value="">Select...</option>
					<option value="no">No, I do not have a disability</option>
					<option value="decline">I do not want to answer</option>
				</select>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const select = doc.getElementById("disability-neg-only") as HTMLSelectElement;

		expect(selectBestOption(select, "Yes, I have a disability")).toBeNull();
		expect(select.value).toBe("");
	});

	test("skips disabled options and empty-value placeholder options even when labels contain Yes or No", () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<select id="screening">
					<option value="">Select Yes or No</option>
					<option value="yes_disabled" disabled>Yes</option>
					<option value="yes_real">Yes</option>
					<option value="no_real">No</option>
				</select>
				<select id="placeholder-only">
					<option value="">Select Yes or No</option>
					<option value="   ">No</option>
					<option value="no_disabled" disabled>No</option>
				</select>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		const screening = doc.getElementById("screening") as HTMLSelectElement;
		expect(selectBestOption(screening, "Yes")).toBe("Yes");
		expect(screening.value).toBe("yes_real");

		expect(selectBestOption(screening, "No")).toBe("No");
		expect(screening.value).toBe("no_real");

		const placeholderOnly = doc.getElementById("placeholder-only") as HTMLSelectElement;
		expect(selectBestOption(placeholderOnly, "No")).toBeNull();
		expect(placeholderOnly.value).toBe("");
	});
});

describe("selectRadioOption polarity safety and disabled filtering (native and ARIA)", () => {
	test("native radios reject opposite polarity and skip disabled inputs", () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<form>
					<input type="radio" id="v1" name="vet" value="pos" />
					<label for="v1">Protected Veteran</label>
					<input type="radio" id="v2" name="vet" value="neg_disabled" disabled />
					<label for="v2">Not a protected veteran</label>
					<input type="radio" id="v3" name="vet" value="decline" />
					<label for="v3">I don't wish to answer</label>

					<input type="radio" id="d1" name="dis" value="yes" />
					<label for="d1">Have a disability</label>
					<input type="radio" id="d2" name="dis" value="no" />
					<label for="d2">No, I do not have a disability</label>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		// Disabled negative option is skipped; positive and decline options conflict -> null
		expect(selectRadioOption(doc, "vet", "I am not a protected veteran")).toBeNull();
		expect((doc.getElementById("v1") as HTMLInputElement).checked).toBe(false);
		expect((doc.getElementById("v2") as HTMLInputElement).checked).toBe(false);
		expect((doc.getElementById("v3") as HTMLInputElement).checked).toBe(false);

		// Disability negative matches negative, never positive
		expect(selectRadioOption(doc, "dis", "No, I do not have a disability")).toBe(
			"No, I do not have a disability",
		);
		expect((doc.getElementById("d2") as HTMLInputElement).checked).toBe(true);
		expect((doc.getElementById("d1") as HTMLInputElement).checked).toBe(false);
	});

	test("ARIA radiogroup rejects opposite polarity and skips aria-disabled options", () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div id="aria-vet" role="radiogroup" aria-label="Veteran Status">
					<div id="av1" role="radio" aria-checked="false">I am a protected veteran</div>
					<div id="av2" role="radio" aria-checked="false" aria-disabled="true">Not a protected veteran</div>
					<div id="av3" role="radio" aria-checked="false">I don't wish to answer</div>
				</div>
				<div id="aria-dis" role="radiogroup" aria-label="Disability Status">
					<div id="ad1" role="radio" aria-checked="false">Yes, I have a disability</div>
					<div id="ad2" role="radio" aria-checked="false">Do not have a disability</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const ariaVet = doc.getElementById("aria-vet") as HTMLElement;
		const ariaDis = doc.getElementById("aria-dis") as HTMLElement;

		for (const radio of Array.from(doc.querySelectorAll<HTMLElement>('[role="radio"]'))) {
			radio.addEventListener("click", () => {
				const group = radio.closest('[role="radiogroup"]');
				if (!group) return;
				for (const sibling of Array.from(group.querySelectorAll<HTMLElement>('[role="radio"]'))) {
					sibling.setAttribute("aria-checked", sibling === radio ? "true" : "false");
				}
			});
		}

		expect(selectRadioOption(doc, "", "I am not a protected veteran", ariaVet)).toBeNull();
		expect(doc.getElementById("av1")?.getAttribute("aria-checked")).toBe("false");
		expect(doc.getElementById("av2")?.getAttribute("aria-checked")).toBe("false");

		expect(selectRadioOption(doc, "", "No, I do not have a disability", ariaDis)).toBe(
			"Do not have a disability",
		);
		expect(doc.getElementById("ad2")?.getAttribute("aria-checked")).toBe("true");

		expect(selectRadioOption(doc, "", "Yes, I have a disability", ariaDis)).toBe(
			"Yes, I have a disability",
		);
		expect(doc.getElementById("ad1")?.getAttribute("aria-checked")).toBe("true");
	});
});

describe("fillCombobox polarity safety, location preservation, and commit verification", () => {
	test("rejects opposite-polarity veteran and disability options and returns needs_manual", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div class="select__container">
					<input id="vet-combo" role="combobox" aria-controls="vet-lb" />
					<div id="vet-lb" role="listbox">
						<div role="option" id="vet-pos">Protected Veteran</div>
						<div role="option" id="vet-pos-2">I am a protected veteran</div>
						<div role="option" id="vet-decline">I don't wish to answer</div>
					</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("vet-combo") as HTMLInputElement;

		const res = await fillCombobox(input, "I am not a protected veteran", {
			timeoutMs: 80,
			preferFirstMatch: true,
		});
		expect(res.status).toBe("needs_manual");
		expect(res.matchedText).toBeNull();
		expect(input.value).toBe("");
		await win.close();
	});

	test("preserves location token expansion and preferFirstMatch for non-negated location comboboxes", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div class="select__container">
					<input id="loc-combo" role="combobox" aria-controls="loc-lb" />
					<div id="loc-lb" role="listbox">
						<div role="option" id="loc-opt">Miami, Florida, United States</div>
					</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("loc-combo") as HTMLInputElement;
		const opt = doc.getElementById("loc-opt") as HTMLElement;
		opt.addEventListener("click", () => {
			input.value = "Miami, Florida, United States";
		});

		const res = await fillCombobox(input, "Miami, FL", {
			timeoutMs: 120,
			preferFirstMatch: true,
		});
		expect(res.status).toBe("filled");
		expect(res.matchedText).toBe("Miami, Florida, United States");
		await win.close();
	});

	test("commit verification rejects widget committing a polarity-conflicting value", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div class="select__container" id="wrap" aria-expanded="true">
					<input id="vet-flip" role="combobox" aria-controls="vet-flip-lb" />
					<div id="vet-flip-lb" role="listbox">
						<div role="option" id="vet-neg-opt">Not a protected veteran</div>
					</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const wrap = doc.getElementById("wrap") as HTMLElement;
		const input = doc.getElementById("vet-flip") as HTMLInputElement;
		const opt = doc.getElementById("vet-neg-opt") as HTMLElement;

		// Simulate buggy ATS widget that commits the opposite value on click
		opt.addEventListener("click", () => {
			input.value = "Protected Veteran";
			wrap.setAttribute("aria-expanded", "false");
		});

		const res = await fillCombobox(input, "I am not a protected veteran", { timeoutMs: 80 });
		expect(res.status).toBe("needs_manual");
		expect(res.matchedText).toBeNull();
		await win.close();
	});
});

describe("end-to-end fillForm polarity guardrails and post-fill audit", () => {
	test("valuesMatchAfterFill rejects polarity conflicts against intendedValue", () => {
		expect(
			valuesMatchAfterFill("Protected Veteran", "Protected Veteran", "select", {
				acceptedValues: ["Protected Veteran"],
				intendedValue: "I am not a protected veteran",
			}),
		).toBe(false);

		expect(
			valuesMatchAfterFill("Not a protected veteran", "Not a protected veteran", "select", {
				acceptedValues: ["Not a protected veteran"],
				intendedValue: "I am not a protected veteran",
			}),
		).toBe(true);
	});

	test("fillForm never reports complete when EEO controls cannot match target polarity", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<form>
					<label for="vet_status">Veteran Status *</label>
					<select id="vet_status" name="veteran_status" required>
						<option value="">Select...</option>
						<option value="1">Protected Veteran</option>
						<option value="2">I am a protected veteran</option>
					</select>

					<label for="disability_status">Disability Status *</label>
					<select id="disability_status" name="disability_status" required>
						<option value="">Select...</option>
						<option value="1">Have a disability</option>
						<option value="2">Yes, I have a disability</option>
					</select>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const profile = CandidateProfileSchema.parse({
			eeo: {
				veteranStatus: "I am not a protected veteran",
				disabilityStatus: "No, I do not have a disability",
			},
		});

		const result = await fillForm(doc, GREENHOUSE_URL, {
			profile,
			delayRangeMs: [0, 0],
		});

		expect(result.filledCount).toBe(0);
		expect(result.completionStatus).not.toBe("complete");
		expect(result.outcomes.every((o) => o.status === "needs_manual")).toBe(true);
		expect(result.missingFields).toHaveLength(2);
		expect((doc.getElementById("vet_status") as HTMLSelectElement).value).toBe("");
		expect((doc.getElementById("disability_status") as HTMLSelectElement).value).toBe("");
		await win.close();
	});

	test("post-fill audit downgrades select flipped to opposite polarity by framework validation", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<form>
					<label for="vet_status">Veteran Status *</label>
					<select id="vet_status" name="veteran_status" required>
						<option value="">Select...</option>
						<option value="pos">Protected Veteran</option>
						<option value="neg">Not a protected veteran</option>
					</select>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const select = doc.getElementById("vet_status") as HTMLSelectElement;

		// Simulate an async framework handler flipping the select to the opposite option after fill
		select.addEventListener("change", () => {
			if (select.value === "neg") {
				queueMicrotask(() => {
					select.value = "pos";
				});
			}
		});

		const profile = CandidateProfileSchema.parse({
			eeo: {
				veteranStatus: "I am not a protected veteran",
			},
		});

		const result = await fillForm(doc, GREENHOUSE_URL, {
			profile,
			delayRangeMs: [0, 0],
		});

		expect(result.filledCount).toBe(0);
		expect(result.completionStatus).not.toBe("complete");
		expect(result.outcomes[0]?.status).toBe("needs_manual");
		expect(result.outcomes[0]?.attentionReason).toBe("value_mismatch");
		expect(result.missingFields.map((f) => f.id)).toContain("vet_status");
		await win.close();
	});
});

describe("clause-aware polarity, non-prefix negation, and gated state expansion regressions", () => {
	test("classifies leading-Yes options with negation qualifiers as affirmative while preserving decline and negative cases", () => {
		expect(
			classifyOptionPolarity(
				"Yes, I am authorized to work in the United States without sponsorship",
			),
		).toBe("affirmative");
		expect(classifyOptionPolarity("Yes, I do not require sponsorship")).toBe("affirmative");
		expect(classifyOptionPolarity("Yes (no sponsorship needed)")).toBe("affirmative");
		expect(classifyOptionPolarity("Yes, I prefer not to answer")).toBe("decline");
		expect(classifyOptionPolarity("No, I do not have a disability")).toBe("negative");
		expect(classifyOptionPolarity("Without sponsorship")).toBe("negative");
	});

	test("classifies non- prefix negations as negative while keeping neutral identity terms neutral", () => {
		expect(classifyOptionPolarity("Non-Hispanic")).toBe("negative");
		expect(classifyOptionPolarity("Non-Hispanic or Latino")).toBe("negative");
		expect(classifyOptionPolarity("Non Hispanic or Latino")).toBe("negative");
		expect(classifyOptionPolarity("Non-binary")).toBe("neutral");
		expect(classifyOptionPolarity("Nonbinary")).toBe("neutral");
		expect(classifyOptionPolarity("Gender non-conforming")).toBe("neutral");
	});

	test("matches Yes to work-authorization options with negation qualifiers across select, radio, combobox, and readback", async () => {
		const options = [
			"Yes, I am authorized to work in the United States without sponsorship",
			"Yes, I do not require sponsorship",
			"Yes (no sponsorship needed)",
		] as const;

		for (const optionLabel of options) {
			const win = new Window({ url: GREENHOUSE_URL });
			win.document.write(`
				<html><body>
					<form>
						<select id="work-auth-select">
							<option value="">Select...</option>
							<option value="yes">${optionLabel}</option>
							<option value="no">No, I require sponsorship</option>
						</select>
						<input type="radio" id="wa-yes" name="work_auth" value="yes" />
						<label for="wa-yes">${optionLabel}</label>
						<input type="radio" id="wa-no" name="work_auth" value="no" />
						<label for="wa-no">No, I require sponsorship</label>
						<div class="select__container">
							<input id="wa-combo" role="combobox" aria-controls="wa-lb" />
							<div id="wa-lb" role="listbox">
								<div role="option" id="wa-opt-yes">${optionLabel}</div>
								<div role="option" id="wa-opt-no">No, I require sponsorship</div>
							</div>
						</div>
					</form>
				</body></html>
			`);
			const doc = win.document as unknown as Document;

			const selectEl = doc.getElementById("work-auth-select") as HTMLSelectElement;
			expect(selectBestOption(selectEl, "Yes")).toBe(optionLabel);
			expect(selectEl.value).toBe("yes");

			expect(selectRadioOption(doc, "work_auth", "Yes")).toBe(optionLabel);
			expect((doc.getElementById("wa-yes") as HTMLInputElement).checked).toBe(true);

			const comboInput = doc.getElementById("wa-combo") as HTMLInputElement;
			const yesOpt = doc.getElementById("wa-opt-yes") as HTMLElement;
			yesOpt.addEventListener("click", () => {
				comboInput.value = optionLabel;
			});
			const comboRes = await fillCombobox(comboInput, "Yes", { timeoutMs: 80 });
			expect(comboRes.status).toBe("filled");
			expect(comboRes.matchedText).toBe(optionLabel);

			expect(
				valuesMatchAfterFill(optionLabel, optionLabel, "select", {
					acceptedValues: [optionLabel, "yes"],
					intendedValue: "Yes",
				}),
			).toBe(true);
			expect(
				valuesMatchAfterFill(optionLabel, optionLabel, "radio", {
					acceptedValues: [optionLabel, "yes"],
					intendedValue: "Yes",
				}),
			).toBe(true);
			expect(
				valuesMatchAfterFill(optionLabel, optionLabel, "combobox", {
					acceptedValues: [optionLabel],
					intendedValue: "Yes",
				}),
			).toBe(true);

			await win.close();
		}
	});

	test("matches Non-Hispanic and Non-Hispanic or Latino to Not Hispanic or Latino and never selects Hispanic or Latino", async () => {
		for (const target of ["Non-Hispanic", "Non-Hispanic or Latino"]) {
			expect(
				selectBestOptionMatch(target, [
					{ item: "pos", label: "Hispanic or Latino" },
					{ item: "neg", label: "Not Hispanic or Latino" },
					{ item: "decline", label: "Decline to self-identify" },
				])?.item,
			).toBe("neg");

			expect(
				selectBestOptionMatch(target, [
					{ item: "pos", label: "Hispanic or Latino" },
					{ item: "decline", label: "Decline to self-identify" },
				]),
			).toBeNull();

			const win = new Window({ url: GREENHOUSE_URL });
			win.document.write(`
				<html><body>
					<form>
						<select id="eth-full">
							<option value="">Select...</option>
							<option value="pos">Hispanic or Latino</option>
							<option value="neg">Not Hispanic or Latino</option>
							<option value="decline">Decline to self-identify</option>
						</select>
						<select id="eth-pos-only">
							<option value="">Select...</option>
							<option value="pos">Hispanic or Latino</option>
							<option value="decline">Decline to self-identify</option>
						</select>
						<input type="radio" id="er-pos" name="eth_radio" value="pos" />
						<label for="er-pos">Hispanic or Latino</label>
						<input type="radio" id="er-neg" name="eth_radio" value="neg" />
						<label for="er-neg">Not Hispanic or Latino</label>
						<div class="select__container">
							<input id="eth-combo" role="combobox" aria-controls="eth-lb" />
							<div id="eth-lb" role="listbox">
								<div role="option" id="ec-pos">Hispanic or Latino</div>
								<div role="option" id="ec-neg">Not Hispanic or Latino</div>
								<div role="option" id="ec-decline">Decline to self-identify</div>
							</div>
						</div>
					</form>
				</body></html>
			`);
			const doc = win.document as unknown as Document;

			const ethFull = doc.getElementById("eth-full") as HTMLSelectElement;
			expect(selectBestOption(ethFull, target)).toBe("Not Hispanic or Latino");
			expect(ethFull.value).toBe("neg");

			const ethPosOnly = doc.getElementById("eth-pos-only") as HTMLSelectElement;
			expect(selectBestOption(ethPosOnly, target)).toBeNull();
			expect(ethPosOnly.value).toBe("");

			expect(selectRadioOption(doc, "eth_radio", target)).toBe("Not Hispanic or Latino");
			expect((doc.getElementById("er-neg") as HTMLInputElement).checked).toBe(true);

			const comboInput = doc.getElementById("eth-combo") as HTMLInputElement;
			const negOpt = doc.getElementById("ec-neg") as HTMLElement;
			negOpt.addEventListener("click", () => {
				comboInput.value = "Not Hispanic or Latino";
			});
			const comboRes = await fillCombobox(comboInput, target, { timeoutMs: 80 });
			expect(comboRes.status).toBe("filled");
			expect(comboRes.matchedText).toBe("Not Hispanic or Latino");

			expect(
				valuesMatchAfterFill("Not Hispanic or Latino", "Not Hispanic or Latino", "select", {
					acceptedValues: ["Not Hispanic or Latino", "neg"],
					intendedValue: target,
				}),
			).toBe(true);
			expect(
				valuesMatchAfterFill("Hispanic or Latino", "Hispanic or Latino", "select", {
					acceptedValues: ["Hispanic or Latino", "pos"],
					intendedValue: target,
				}),
			).toBe(false);

			await win.close();
		}
	});

	test("blocks false US state abbreviation matches outside location context while preserving location matching", async () => {
		expect(
			selectBestOptionMatch("Oregon", [{ item: "1", label: "Hispanic or Latino" }]),
		).toBeNull();
		expect(
			selectBestOptionMatch("Indiana", [{ item: "1", label: "Authorized to work in Canada" }]),
		).toBeNull();
		expect(
			selectBestOptionMatch("Maine", [{ item: "1", label: "Contact me by email" }]),
		).toBeNull();
		expect(selectBestOptionMatch("Oklahoma", [{ item: "1", label: "OK to contact" }])).toBeNull();
		expect(selectBestOptionMatch("Oklahoma", [{ item: "1", label: "OK" }])).toBeNull();

		// Explicit location context enables state-code expansion (including OK -> Oklahoma)
		expect(
			selectBestOptionMatch("Oklahoma", [{ item: "ok", label: "OK" }], {
				isLocationContext: true,
			})?.item,
		).toBe("ok");
		expect(
			selectBestOptionMatch("Oregon", [{ item: "or", label: "OR" }], {
				isLocationContext: true,
			})?.item,
		).toBe("or");

		// Location pairs and standalone country abbreviations still work without explicit flag
		expect(scoreOptionMatch("Miami, FL", "Miami, Florida, United States")).toBeGreaterThan(0.5);
		expect(scoreOptionMatch("Miami, FL", "Miami, Florida")).toBeGreaterThanOrEqual(0.6);
		expect(scoreOptionMatch("US", "United States")).toBeGreaterThanOrEqual(0.6);

		// End-to-end fillForm passes location context for State select and resolves work-auth + EEO
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<form>
					<label for="state_select">State *</label>
					<select id="state_select" name="state" required>
						<option value="">Select...</option>
						<option value="TX">TX</option>
						<option value="OK">OK</option>
					</select>

					<label for="work_auth">Are you legally authorized to work in the United States without sponsorship? *</label>
					<select id="work_auth" name="work_auth" required>
						<option value="">Select...</option>
						<option value="yes">Yes, I am authorized to work in the United States without sponsorship</option>
						<option value="no">No, I require sponsorship</option>
					</select>

					<label for="hispanic_latino">Are you Hispanic or Latino? *</label>
					<select id="hispanic_latino" name="hispanic_latino" required>
						<option value="">Select...</option>
						<option value="yes">Hispanic or Latino</option>
						<option value="no">Not Hispanic or Latino</option>
						<option value="decline">Decline to self-identify</option>
					</select>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const profile = CandidateProfileSchema.parse({
			personal: {
				state: "Oklahoma",
				country: "United States",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
			eeo: {
				hispanicLatino: "Non-Hispanic or Latino",
			},
		});

		const result = await fillForm(doc, GREENHOUSE_URL, {
			profile,
			delayRangeMs: [0, 0],
		});

		expect(result.filledCount).toBe(3);
		expect(result.completionStatus).toBe("complete");
		expect((doc.getElementById("state_select") as HTMLSelectElement).value).toBe("OK");
		expect((doc.getElementById("work_auth") as HTMLSelectElement).value).toBe("yes");
		expect((doc.getElementById("hispanic_latino") as HTMLSelectElement).value).toBe("no");
		await win.close();
	});
});

describe("EEOC parenthetical qualifiers, decline/EEO synonyms, and location fallback guard", () => {
	test("strips parenthetical EEOC demographic qualifiers before negation checks while preserving non-parenthetical negations", () => {
		expect(classifyOptionPolarity("White (Not Hispanic or Latino)")).toBe("neutral");
		expect(classifyOptionPolarity("Asian (Not Hispanic or Latino)")).toBe("neutral");
		expect(classifyOptionPolarity("Black or African American (Not Hispanic or Latino)")).toBe(
			"neutral",
		);
		expect(classifyOptionPolarity("Two or More Races (Non-Hispanic or Latino)")).toBe("neutral");
		expect(classifyOptionPolarity("White (Non-Hispanic)")).toBe("neutral");

		// Non-parenthetical negations remain negative
		expect(classifyOptionPolarity("Not Hispanic or Latino")).toBe("negative");
		expect(classifyOptionPolarity("I am not a protected veteran")).toBe("negative");
		expect(classifyOptionPolarity("No, I do not have a disability")).toBe("negative");

		// Standard EEOC race options now score above threshold
		expect(scoreOptionMatch("White", "White (Not Hispanic or Latino)")).toBeGreaterThanOrEqual(0.6);
		expect(scoreOptionMatch("Asian", "Asian (Not Hispanic or Latino)")).toBe(1.0);
		expect(
			scoreOptionMatch("Black", "Black or African American (Not Hispanic or Latino)"),
		).toBeGreaterThanOrEqual(0.6);

		// Hispanic or Latino target must score 0 against parenthetical (Not Hispanic or Latino) race options
		// (and well below threshold when sharing only the conjunction "or")
		expect(scoreOptionMatch("Hispanic or Latino", "Asian (Not Hispanic or Latino)")).toBe(0);
		expect(scoreOptionMatch("Hispanic or Latino", "White (Not Hispanic or Latino)")).toBe(0);
		expect(
			scoreOptionMatch("Hispanic or Latino", "Black or African American (Non-Hispanic or Latino)"),
		).toBeLessThan(0.6);

		// Fallback preserves standalone parenthetical qualifier text instead of erasing it
		expect(stripParentheticalEeocQualifier("(Not Hispanic or Latino)")).toBe(
			"(Not Hispanic or Latino)",
		);
		expect(
			scoreOptionMatch("Not Hispanic or Latino", "(Not Hispanic or Latino)"),
		).toBeGreaterThanOrEqual(0.6);
	});

	test("scores decline-to-decline variants and targeted EEO synonyms above threshold while preserving polarity conflicts", () => {
		// Decline-to-decline semantic match
		expect(
			scoreOptionMatch("Decline to self-identify", "I don't wish to answer"),
		).toBeGreaterThanOrEqual(0.6);
		expect(
			scoreOptionMatch("Decline to self-identify", "Prefer not to say"),
		).toBeGreaterThanOrEqual(0.6);
		expect(
			scoreOptionMatch("I do not wish to answer", "Decline To Self Identify"),
		).toBeGreaterThanOrEqual(0.6);
		// Decline isolation preserved
		expect(scoreOptionMatch("Decline to self-identify", "I am not a protected veteran")).toBe(0);
		expect(scoreOptionMatch("Decline to self-identify", "White (Not Hispanic or Latino)")).toBe(0);

		// Gender synonyms
		expect(scoreOptionMatch("Male", "Man")).toBeGreaterThanOrEqual(0.6);
		expect(scoreOptionMatch("Man", "Male")).toBeGreaterThanOrEqual(0.6);
		expect(scoreOptionMatch("Female", "Woman")).toBeGreaterThanOrEqual(0.6);
		expect(scoreOptionMatch("Woman", "Female")).toBeGreaterThanOrEqual(0.6);
		expect(scoreOptionMatch("Male", "Female")).toBe(0);
		expect(scoreOptionMatch("Male", "Woman")).toBe(0);
		expect(scoreOptionMatch("Female", "Man")).toBe(0);

		// Veteran synonyms
		expect(scoreOptionMatch("No", "I am not a protected veteran")).toBeGreaterThanOrEqual(0.6);
		expect(scoreOptionMatch("I am not a protected veteran", "No")).toBeGreaterThanOrEqual(0.6);
		expect(scoreOptionMatch("Yes", "Protected Veteran")).toBeGreaterThanOrEqual(0.6);
		expect(
			scoreOptionMatch(
				"Yes",
				"I identify as one or more of the classifications of protected veteran",
			),
		).toBeGreaterThanOrEqual(0.6);
		// Polarity conflicts still return 0
		expect(scoreOptionMatch("No", "Protected Veteran")).toBe(0);
		expect(scoreOptionMatch("Yes", "I am not a protected veteran")).toBe(0);

		// Disability synonyms
		expect(scoreOptionMatch("No", "I do not have a disability")).toBeGreaterThanOrEqual(0.6);
		expect(scoreOptionMatch("No", "I don't have a disability")).toBeGreaterThanOrEqual(0.6);
		expect(scoreOptionMatch("Do not have a disability", "No")).toBeGreaterThanOrEqual(0.6);
		expect(scoreOptionMatch("Yes", "Have a disability")).toBeGreaterThanOrEqual(0.6);
		expect(scoreOptionMatch("Yes", "I have a disability")).toBeGreaterThanOrEqual(0.6);
		expect(scoreOptionMatch("No", "Yes, I have a disability")).toBe(0);
		expect(scoreOptionMatch("Yes", "Do not have a disability")).toBe(0);

		// Race synonyms
		expect(scoreOptionMatch("Black", "African American")).toBeGreaterThanOrEqual(0.6);
		expect(
			scoreOptionMatch("African American", "Black (Not Hispanic or Latino)"),
		).toBeGreaterThanOrEqual(0.6);
		expect(
			scoreOptionMatch("Multiracial", "Two or More Races (Not Hispanic or Latino)"),
		).toBeGreaterThanOrEqual(0.6);
		expect(scoreOptionMatch("Two or More Races", "Multi-racial")).toBeGreaterThanOrEqual(0.6);
	});

	test("fillCombobox returns needs_manual for Boston, MA when location listbox only contains unrelated US cities", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div class="select__container">
					<input id="loc-combo" role="combobox" aria-controls="loc-lb" />
					<div id="loc-lb" role="listbox">
						<div role="option" id="loc-mia">Miami, FL, United States</div>
						<div role="option" id="loc-aus">Austin, TX, United States</div>
						<div role="option" id="loc-nyc">New York, NY, United States</div>
					</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("loc-combo") as HTMLInputElement;
		for (const opt of Array.from(doc.querySelectorAll<HTMLElement>('[role="option"]'))) {
			opt.addEventListener("click", () => {
				input.value = opt.textContent?.trim() ?? "";
			});
		}

		const resShort = await fillCombobox(input, "Boston, MA", {
			timeoutMs: 80,
			preferFirstMatch: true,
			isLocationContext: true,
		});
		expect(resShort.status).toBe("needs_manual");
		expect(resShort.matchedText).toBeNull();
		expect(input.value).toBe("");

		const resWithCountry = await fillCombobox(input, "Boston, MA, United States", {
			timeoutMs: 80,
			preferFirstMatch: true,
			isLocationContext: true,
		});
		expect(resWithCountry.status).toBe("needs_manual");
		expect(resWithCountry.matchedText).toBeNull();
		expect(input.value).toBe("");

		// Matching city/state still succeeds with isLocationContext: true
		const resMatching = await fillCombobox(input, "Miami, FL", {
			timeoutMs: 80,
			preferFirstMatch: true,
			isLocationContext: true,
		});
		expect(resMatching.status).toBe("filled");
		expect(resMatching.matchedText).toBe("Miami, FL, United States");
		await win.close();
	});
});

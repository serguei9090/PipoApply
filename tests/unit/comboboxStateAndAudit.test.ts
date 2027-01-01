import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { Window } from "happy-dom";
import {
	createCompositeComboboxDescriptor,
	distillDom,
	fillCombobox,
	fillForm,
	getAttentionSummary,
	greenhouseAdapter,
	readComboboxValue,
} from "../../src/core/engine";
import { readComboboxRenderedValues } from "../../src/core/engine/domDistiller";
import { CandidateProfileSchema, type DictionaryEntry } from "../../src/core/schema";

const GREENHOUSE_URL = "https://boards.greenhouse.io/acmegames/jobs/4242";
const WORKDAY_URL = "https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Remote/Engineer_JR-100";

describe("combobox portaled visibility and disabled option filtering", () => {
	test("opens a pre-mounted display:none portaled listbox and selects the matching visible option", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div class="field-wrap">
					<input id="country-combo" role="combobox" type="text" />
				</div>
				<div id="portal-menu" role="listbox" style="display: none;">
					<div role="option" id="portal-ca">Canada</div>
					<div role="option" id="portal-us">United States</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("country-combo") as HTMLInputElement;
		const portal = doc.getElementById("portal-menu") as HTMLElement;
		const usOpt = doc.getElementById("portal-us") as HTMLElement;

		input.addEventListener("click", () => {
			portal.style.display = "block";
		});
		usOpt.addEventListener("click", () => {
			input.value = "United States";
			portal.style.display = "none";
		});

		const res = await fillCombobox(input, "United States", { timeoutMs: 200 });
		expect(res.status).toBe("filled");
		expect(res.matchedText).toBe("United States");
		expect(input.value).toBe("United States");
		await win.close();
	});

	test("waits for an asynchronously revealed pre-mounted portal instead of failing on initial hidden state", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div class="field-wrap">
					<input id="async-portal-combo" role="combobox" type="text" />
				</div>
				<div id="async-portal" role="listbox" style="display: none;">
					<div role="option" id="async-us">United States</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("async-portal-combo") as HTMLInputElement;
		const portal = doc.getElementById("async-portal") as HTMLElement;
		const usOpt = doc.getElementById("async-us") as HTMLElement;

		input.addEventListener("click", () => {
			setTimeout(() => {
				portal.style.display = "block";
			}, 15);
		});
		usOpt.addEventListener("click", () => {
			input.value = "United States";
			portal.style.display = "none";
		});

		const res = await fillCombobox(input, "United States", { timeoutMs: 300 });
		expect(res.status).toBe("filled");
		expect(res.matchedText).toBe("United States");
		await win.close();
	});

	test("ignores hidden and aria-disabled options in favor of visible enabled options", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div class="select__container">
					<div class="select__control">
						<div class="select__single-value"></div>
						<input id="country-input" role="combobox" aria-controls="country-list" />
					</div>
					<div id="country-list" role="listbox">
						<div role="option" id="opt-hidden" style="display: none;">United States</div>
						<div role="option" id="opt-disabled" aria-disabled="true">United States</div>
						<div role="option" id="opt-enabled">United States of America</div>
					</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("country-input") as HTMLInputElement;
		const singleValue = doc.querySelector(".select__single-value") as HTMLElement;
		const hiddenOpt = doc.getElementById("opt-hidden") as HTMLElement;
		const disabledOpt = doc.getElementById("opt-disabled") as HTMLElement;
		const enabledOpt = doc.getElementById("opt-enabled") as HTMLElement;

		let clickedId = "";
		hiddenOpt.addEventListener("click", () => {
			clickedId = "opt-hidden";
			singleValue.textContent = "United States";
		});
		disabledOpt.addEventListener("click", () => {
			clickedId = "opt-disabled";
			singleValue.textContent = "United States";
		});
		enabledOpt.addEventListener("click", () => {
			clickedId = "opt-enabled";
			singleValue.textContent = "United States of America";
		});

		const res = await fillCombobox(input, "United States", { timeoutMs: 200 });
		expect(res.status).toBe("filled");
		expect(res.matchedText).toBe("United States of America");
		expect(clickedId).toBe("opt-enabled");
		await win.close();
	});

	test("returns needs_manual when only hidden or aria-disabled options match", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div class="select__container">
					<input id="disabled-only" role="combobox" aria-controls="disabled-list" />
					<div id="disabled-list" role="listbox">
						<div role="option" style="display: none;">United States</div>
						<div role="option" aria-disabled="true">United States</div>
					</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("disabled-only") as HTMLInputElement;

		const res = await fillCombobox(input, "United States", { timeoutMs: 80 });
		expect(res.status).toBe("needs_manual");
		expect(res.matchedText).toBeNull();
		expect(input.value).toBe("");
		await win.close();
	});
});

describe("combobox exact-match commit verification without rollback", () => {
	test("commits exact match when an ancestor wrapper holds aria-expanded and listbox stays connected", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div class="select__container" id="wrapper" aria-expanded="true">
					<input id="country" role="combobox" aria-controls="country-lb" />
					<div id="country-lb" role="listbox">
						<div role="option" id="opt-us">United States</div>
					</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const wrapper = doc.getElementById("wrapper") as HTMLElement;
		const input = doc.getElementById("country") as HTMLInputElement;
		const opt = doc.getElementById("opt-us") as HTMLElement;

		opt.addEventListener("click", () => {
			wrapper.setAttribute("aria-expanded", "false");
		});

		const res = await fillCombobox(input, "United States", { timeoutMs: 150 });
		expect(res.status).toBe("filled");
		expect(res.matchedText).toBe("United States");
		expect(input.value).toBe("United States");
		await win.close();
	});

	test("commits exact match when option click writes input.value directly and listbox stays connected", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div class="select__container">
					<input id="country-direct" role="combobox" aria-controls="country-direct-lb" />
					<div id="country-direct-lb" role="listbox">
						<div role="option" id="opt-us-direct">United States</div>
					</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("country-direct") as HTMLInputElement;
		const opt = doc.getElementById("opt-us-direct") as HTMLElement;

		opt.addEventListener("click", () => {
			input.value = "United States";
		});

		const res = await fillCombobox(input, "United States", { timeoutMs: 150 });
		expect(res.status).toBe("filled");
		expect(res.matchedText).toBe("United States");
		expect(input.value).toBe("United States");
		expect(Object.getOwnPropertyDescriptor(input, "value")).toBeUndefined();
		await win.close();
	});

	test("still rejects raw typed query text when click is ignored and no widget state transitions", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div class="select__container" aria-expanded="true">
					<input id="country-ignored" role="combobox" aria-controls="country-ignored-lb" />
					<div id="country-ignored-lb" role="listbox">
						<div role="option">United States</div>
					</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("country-ignored") as HTMLInputElement;

		const res = await fillCombobox(input, "United States", { timeoutMs: 80 });
		expect(res.status).toBe("needs_manual");
		expect(res.matchedText).toBeNull();
		expect(input.value).toBe("");
		await win.close();
	});
});

describe("unified multi-select chip readback", () => {
	test("reads all React-Select, Ant Design, and Workday multi-select chips in order", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div class="select__control">
					<div class="select__value-container">
						<div class="select__multi-value"><div class="select__multi-value__label">TypeScript</div></div>
						<div class="select__multi-value"><div class="select__multi-value__label">React</div></div>
						<div class="select__multi-value"><div class="select__multi-value__label">SQL</div></div>
						<input id="rs-multi" role="combobox" />
					</div>
				</div>

				<div class="ant-select">
					<div class="ant-select-selector">
						<span class="ant-select-selection-item">
							<span class="ant-select-selection-item-content">Python</span>
							<span class="ant-select-selection-item-remove">x</span>
						</span>
						<span class="ant-select-selection-item">
							<span class="ant-select-selection-item-content">Go</span>
							<span class="ant-select-selection-item-remove">x</span>
						</span>
						<span class="ant-select-selection-item">
							<span class="ant-select-selection-item-content">Rust</span>
							<span class="ant-select-selection-item-remove">x</span>
						</span>
						<input id="ant-multi" role="combobox" />
					</div>
				</div>

				<div data-automation-id="multiselectInputContainer">
					<ul data-automation-id="selectedItemList">
						<li data-automation-id="selectedItem">
							<span data-automation-id="promptOption">Excel</span>
							<button type="button">Remove</button>
						</li>
						<li data-automation-id="selectedItem">
							<span data-automation-id="promptOption">SQL</span>
							<button type="button">Remove</button>
						</li>
					</ul>
					<input id="wd-multi" data-automation-id="searchBox" role="combobox" />
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const rsInput = doc.getElementById("rs-multi") as HTMLElement;
		const antInput = doc.getElementById("ant-multi") as HTMLElement;
		const wdInput = doc.getElementById("wd-multi") as HTMLElement;

		expect(readComboboxRenderedValues(rsInput)).toEqual(["TypeScript", "React", "SQL"]);
		expect(readComboboxValue(rsInput)).toBe("TypeScript, React, SQL");

		expect(readComboboxRenderedValues(antInput)).toEqual(["Python", "Go", "Rust"]);
		expect(readComboboxValue(antInput)).toBe("Python, Go, Rust");

		expect(readComboboxRenderedValues(wdInput)).toEqual(["Excel", "SQL"]);
		expect(readComboboxValue(wdInput)).toBe("Excel, SQL");
		await win.close();
	});
});

describe("Workday skills partial fill, pre-existing pill auditing, and combobox attention metadata", () => {
	test("marks partial Workday skills fill (1 of 5) with needsReview: true and attentionReason: 'uncertain'", async () => {
		const win = new Window({ url: WORKDAY_URL });
		win.document.write(`
			<div data-automation-id="workdayApplication">
				<form>
					<div data-automation-id="formField-skillsPrompt">
						<label for="skills--skills">Type to Add Skills</label>
						<div data-automation-id="multiselectInputContainer">
							<ul data-automation-id="selectedItemList"></ul>
							<input id="skills--skills" data-automation-id="searchBox" type="text" aria-controls="skills-lb" />
						</div>
						<div id="skills-lb" role="listbox"></div>
					</div>
				</form>
			</div>
		`);
		const doc = win.document as unknown as Document;
		const searchBox = doc.getElementById("skills--skills") as HTMLInputElement;
		const listbox = doc.getElementById("skills-lb") as HTMLElement;
		const selectedList = doc.querySelector(
			'[data-automation-id="selectedItemList"]',
		) as HTMLElement;

		// Only "TypeScript" exists in the ATS catalog out of 5 requested skills
		searchBox.addEventListener("input", () => {
			const query = searchBox.value.trim().toLowerCase();
			listbox.innerHTML = "";
			if (query === "typescript") {
				const opt = doc.createElement("div");
				opt.setAttribute("role", "option");
				opt.textContent = "TypeScript";
				opt.addEventListener("click", () => {
					const li = doc.createElement("li");
					const chip = doc.createElement("span");
					chip.setAttribute("data-automation-id", "selectedItem");
					chip.textContent = "TypeScript";
					li.appendChild(chip);
					selectedList.appendChild(li);
					searchBox.value = "";
					listbox.innerHTML = "";
				});
				listbox.appendChild(opt);
			}
		});

		const profile = CandidateProfileSchema.parse({
			skills: ["TypeScript", "Rust", "Kotlin", "Swift", "Elixir"],
		});

		const result = await fillForm(doc, WORKDAY_URL, {
			profile,
			delayRangeMs: [0, 0],
			comboboxTimeoutMs: 40,
		});

		const skillsOutcome = result.outcomes.find((o) => o.label.includes("Skills"));
		expect(skillsOutcome?.status).toBe("filled");
		expect(skillsOutcome?.valueApplied).toBe("TypeScript");
		expect(skillsOutcome?.needsReview).toBe(true);
		expect(skillsOutcome?.attentionReason).toBe("uncertain");
		expect(result.completionStatus).toBe("partial");
		await win.close();
	});

	test("appending SQL next to pre-existing pill Excel stays filled after post-fill audit", async () => {
		const win = new Window({ url: WORKDAY_URL });
		win.document.write(`
			<div data-automation-id="workdayApplication">
				<form>
					<div data-automation-id="formField-skillsPrompt">
						<label for="skills--skills">Type to Add Skills</label>
						<div data-automation-id="multiselectInputContainer">
							<ul data-automation-id="selectedItemList">
								<li><span data-automation-id="selectedItem">Excel</span></li>
							</ul>
							<input id="skills--skills" data-automation-id="searchBox" type="text" aria-controls="skills-lb" />
						</div>
						<div id="skills-lb" role="listbox"></div>
					</div>
				</form>
			</div>
		`);
		const doc = win.document as unknown as Document;
		const searchBox = doc.getElementById("skills--skills") as HTMLInputElement;
		const listbox = doc.getElementById("skills-lb") as HTMLElement;
		const selectedList = doc.querySelector(
			'[data-automation-id="selectedItemList"]',
		) as HTMLElement;

		searchBox.addEventListener("input", () => {
			const query = searchBox.value.trim().toLowerCase();
			listbox.innerHTML = "";
			if (query === "sql") {
				const opt = doc.createElement("div");
				opt.setAttribute("role", "option");
				opt.textContent = "SQL";
				opt.addEventListener("click", () => {
					const li = doc.createElement("li");
					const chip = doc.createElement("span");
					chip.setAttribute("data-automation-id", "selectedItem");
					chip.textContent = "SQL";
					li.appendChild(chip);
					selectedList.appendChild(li);
					searchBox.value = "";
					listbox.innerHTML = "";
				});
				listbox.appendChild(opt);
			}
		});

		const profile = CandidateProfileSchema.parse({
			skills: ["SQL"],
		});

		const result = await fillForm(doc, WORKDAY_URL, {
			profile,
			overwriteExisting: true,
			delayRangeMs: [0, 0],
			comboboxTimeoutMs: 80,
		});

		const skillsOutcome = result.outcomes.find((o) => o.label.includes("Skills"));
		expect(readComboboxValue(searchBox)).toBe("Excel, SQL");
		expect(skillsOutcome?.status).toBe("filled");
		expect(skillsOutcome?.valueApplied).toBe("SQL");
		expect(skillsOutcome?.needsReview).toBe(false);
		expect(skillsOutcome?.attentionReason).toBeUndefined();
		expect(result.filledCount).toBe(1);
		expect(result.completionStatus).toBe("complete");
		await win.close();
	});

	test("sets attentionReason: 'uncertain' on fuzzy-matched combobox fills and 'needs_manual' immediately on failed combobox fills", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<form>
					<div class="select__container">
						<label for="hear-combo">How did you learn about this role?</label>
						<div class="select__control">
							<div class="select__single-value" id="hear-val"></div>
							<input id="hear-combo" role="combobox" aria-controls="hear-lb" />
						</div>
						<div id="hear-lb" role="listbox">
							<div role="option" id="opt-linkedin">LinkedIn</div>
						</div>
					</div>

					<div class="select__container">
						<label for="fail-combo">Country</label>
						<div class="select__control">
							<input id="fail-combo" role="combobox" aria-controls="fail-lb" />
						</div>
						<div id="fail-lb" role="listbox"></div>
					</div>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const hearVal = doc.getElementById("hear-val") as HTMLElement;
		const hearOpt = doc.getElementById("opt-linkedin") as HTMLElement;
		const failCombo = doc.getElementById("fail-combo") as HTMLInputElement;

		hearOpt.addEventListener("click", () => {
			hearVal.textContent = "LinkedIn";
		});

		// Remove fail-combo on blur so post-fill audit cannot backfill attentionReason;
		// it must already be set to "needs_manual" at push time.
		failCombo.addEventListener("blur", () => {
			failCombo.closest(".select__container")?.remove();
		});

		const dictionary: DictionaryEntry[] = [
			{
				id: "dict-referral",
				normalizedLabel: "where did you learn about this opportunity",
				keywords: ["learn", "role", "opportunity"],
				answerValue: "LinkedIn",
				fieldType: "combobox",
				createdAt: "2026-01-01T00:00:00Z",
				usageCount: 1,
			},
		];

		const profile = CandidateProfileSchema.parse({
			personal: {
				country: "United States",
			},
		});

		const result = await fillForm(doc, GREENHOUSE_URL, {
			profile,
			dictionary,
			delayRangeMs: [0, 0],
			comboboxTimeoutMs: 40,
		});

		const hearOutcome = result.outcomes.find((o) => o.label.includes("learn about this role"));
		expect(hearOutcome?.status).toBe("filled");
		expect(hearOutcome?.needsReview).toBe(true);
		expect(hearOutcome?.attentionReason).toBe("uncertain");

		const failOutcome = result.outcomes.find((o) => o.label.includes("Country"));
		expect(failOutcome?.status).toBe("needs_manual");
		expect(failOutcome?.attentionReason).toBe("needs_manual");
		await win.close();
	});
});

describe("combobox async commit settlement", () => {
	test("settles queueMicrotask option commit without spurious Enter or Escape", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div class="select__container" id="wrapper" aria-expanded="true">
					<div class="select__control">
						<div class="select__single-value" id="single-val"></div>
						<input id="microtask-combo" role="combobox" aria-controls="microtask-lb" />
					</div>
					<div id="microtask-lb" role="listbox">
						<div role="option" id="opt-us">United States</div>
					</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const wrapper = doc.getElementById("wrapper") as HTMLElement;
		const singleVal = doc.getElementById("single-val") as HTMLElement;
		const input = doc.getElementById("microtask-combo") as HTMLInputElement;
		const opt = doc.getElementById("opt-us") as HTMLElement;

		let enterCount = 0;
		let escapeCount = 0;
		input.addEventListener("keydown", (event) => {
			if (event.key === "Enter") enterCount += 1;
			if (event.key === "Escape") escapeCount += 1;
		});

		opt.addEventListener("click", () => {
			queueMicrotask(() => {
				singleVal.textContent = "United States";
				wrapper.setAttribute("aria-expanded", "false");
			});
		});

		const res = await fillCombobox(input, "United States", { timeoutMs: 200 });
		expect(res.status).toBe("filled");
		expect(res.matchedText).toBe("United States");
		expect(enterCount).toBe(0);
		expect(escapeCount).toBe(0);
		expect(readComboboxValue(input)).toBe("United States");
		await win.close();
	});

	test("settles setTimeout(0) option commit even with Escape cancellation guard", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div class="field-wrap">
					<input id="timeout-combo" role="combobox" aria-controls="timeout-lb" />
					<div id="timeout-lb" role="listbox">
						<div role="option" id="opt-ca">Canada</div>
						<div role="option" id="opt-us">United States</div>
					</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("timeout-combo") as HTMLInputElement;
		const listbox = doc.getElementById("timeout-lb") as HTMLElement;
		const usOpt = doc.getElementById("opt-us") as HTMLElement;

		let enterCount = 0;
		let escapeCount = 0;
		let pendingCommit: ReturnType<typeof setTimeout> | null = null;

		input.addEventListener("keydown", (event) => {
			if (event.key === "Enter") enterCount += 1;
			if (event.key === "Escape") {
				escapeCount += 1;
				if (pendingCommit !== null) {
					clearTimeout(pendingCommit);
					pendingCommit = null;
				}
			}
		});

		usOpt.addEventListener("click", () => {
			pendingCommit = setTimeout(() => {
				pendingCommit = null;
				input.value = "United States";
				listbox.style.display = "none";
			}, 0);
		});

		const res = await fillCombobox(input, "United States", { timeoutMs: 200 });
		expect(res.status).toBe("filled");
		expect(res.matchedText).toBe("United States");
		expect(enterCount).toBe(0);
		expect(escapeCount).toBe(0);
		expect(input.value).toBe("United States");
		await win.close();
	});

	test("settles Workday async chip mount without spurious Enter or Escape", async () => {
		const win = new Window({ url: WORKDAY_URL });
		win.document.write(`
			<div data-automation-id="workdayApplication">
				<div data-automation-id="multiselectInputContainer">
					<ul data-automation-id="selectedItemList"></ul>
					<input id="wd-async-skills" data-automation-id="searchBox" role="combobox" aria-controls="wd-async-lb" />
				</div>
				<div id="wd-async-lb" role="listbox">
					<div role="option" id="opt-ts">TypeScript</div>
				</div>
			</div>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("wd-async-skills") as HTMLInputElement;
		const listbox = doc.getElementById("wd-async-lb") as HTMLElement;
		const selectedList = doc.querySelector(
			'[data-automation-id="selectedItemList"]',
		) as HTMLElement;
		const tsOpt = doc.getElementById("opt-ts") as HTMLElement;

		let enterCount = 0;
		let escapeCount = 0;
		input.addEventListener("keydown", (event) => {
			if (event.key === "Enter") enterCount += 1;
			if (event.key === "Escape") escapeCount += 1;
		});

		tsOpt.addEventListener("click", () => {
			setTimeout(() => {
				const li = doc.createElement("li");
				const chip = doc.createElement("span");
				chip.setAttribute("data-automation-id", "selectedItem");
				chip.textContent = "TypeScript";
				li.appendChild(chip);
				selectedList.appendChild(li);
				input.value = "";
				listbox.innerHTML = "";
			}, 10);
		});

		const res = await fillCombobox(input, "TypeScript", { timeoutMs: 200 });
		expect(res.status).toBe("filled");
		expect(res.matchedText).toBe("TypeScript");
		expect(enterCount).toBe(0);
		expect(escapeCount).toBe(0);
		expect(readComboboxValue(input)).toBe("TypeScript");
		await win.close();
	});

	test("commits exact-match async input.value write when listbox stays connected", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div class="select__container">
					<input id="async-direct" role="combobox" aria-controls="async-direct-lb" />
					<div id="async-direct-lb" role="listbox">
						<div role="option" id="opt-us-async-direct">United States</div>
					</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("async-direct") as HTMLInputElement;
		const opt = doc.getElementById("opt-us-async-direct") as HTMLElement;

		let enterCount = 0;
		let escapeCount = 0;
		input.addEventListener("keydown", (event) => {
			if (event.key === "Enter") enterCount += 1;
			if (event.key === "Escape") escapeCount += 1;
		});

		opt.addEventListener("click", () => {
			queueMicrotask(() => {
				input.value = "United States";
				input.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
			});
		});

		const res = await fillCombobox(input, "United States", { timeoutMs: 200 });
		expect(res.status).toBe("filled");
		expect(res.matchedText).toBe("United States");
		expect(enterCount).toBe(0);
		expect(escapeCount).toBe(0);
		expect(input.value).toBe("United States");
		expect(Object.getOwnPropertyDescriptor(input, "value")).toBeUndefined();
		await win.close();
	});

	test("settles asynchronous Enter fallback commit when option click is ignored", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div class="field-wrap">
					<input id="enter-async-combo" role="combobox" aria-controls="enter-async-lb" />
					<div id="enter-async-lb" role="listbox">
						<div role="option" id="opt-enter-us">United States</div>
					</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("enter-async-combo") as HTMLInputElement;
		const listbox = doc.getElementById("enter-async-lb") as HTMLElement;

		let enterCount = 0;
		let escapeCount = 0;
		input.addEventListener("keydown", (event) => {
			if (event.key === "Enter") {
				enterCount += 1;
				setTimeout(() => {
					input.value = "United States";
					listbox.style.display = "none";
				}, 10);
			}
			if (event.key === "Escape") escapeCount += 1;
		});

		const res = await fillCombobox(input, "United States", { timeoutMs: 60 });
		expect(res.status).toBe("filled");
		expect(res.matchedText).toBe("United States");
		expect(enterCount).toBe(1);
		expect(escapeCount).toBe(0);
		expect(input.value).toBe("United States");
		await win.close();
	});

	test("cancels cleanly during async commit settlement when AbortSignal aborts", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div class="field-wrap">
					<input id="abort-combo" role="combobox" aria-controls="abort-lb" value="Initial" />
					<div id="abort-lb" role="listbox">
						<div role="option" id="opt-abort-us">United States</div>
					</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("abort-combo") as HTMLInputElement;
		const controller = new AbortController();

		let enterCount = 0;
		input.addEventListener("keydown", (event) => {
			if (event.key === "Enter") enterCount += 1;
		});

		setTimeout(() => {
			controller.abort();
		}, 15);

		const res = await fillCombobox(input, "United States", {
			timeoutMs: 150,
			signal: controller.signal,
		});
		expect(res.status).toBe("cancelled");
		expect(res.matchedText).toBeNull();
		expect(enterCount).toBe(0);
		expect(input.value).toBe("Initial");
		expect(Object.getOwnPropertyDescriptor(input, "value")).toBeUndefined();
		await win.close();
	});

	test("restores pre-existing own value descriptor after fillCombobox completes", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div class="select__container">
					<input id="own-desc-combo" role="combobox" aria-controls="own-desc-lb" />
					<div id="own-desc-lb" role="listbox">
						<div role="option" id="opt-own-us">United States</div>
					</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("own-desc-combo") as HTMLInputElement;
		const opt = doc.getElementById("opt-own-us") as HTMLElement;

		let backingValue = "";
		const customGet = () => backingValue;
		const customSet = (next: string) => {
			backingValue = next;
		};
		Object.defineProperty(input, "value", {
			configurable: true,
			enumerable: true,
			get: customGet,
			set: customSet,
		});

		opt.addEventListener("click", () => {
			input.value = "United States";
		});

		const res = await fillCombobox(input, "United States", { timeoutMs: 150 });
		expect(res.status).toBe("filled");
		expect(res.matchedText).toBe("United States");
		expect(input.value).toBe("United States");

		const restoredDesc = Object.getOwnPropertyDescriptor(input, "value");
		expect(restoredDesc?.get).toBe(customGet);
		expect(restoredDesc?.set).toBe(customSet);
		await win.close();
	});

	test("handles non-configurable value descriptor without throwing", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div class="select__container">
					<input id="non-config-combo" role="combobox" aria-controls="non-config-lb" />
					<div id="non-config-lb" role="listbox">
						<div role="option" id="opt-non-config-us">United States</div>
					</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("non-config-combo") as HTMLInputElement;
		const opt = doc.getElementById("opt-non-config-us") as HTMLElement;

		let backingValue = "";
		const customGet = () => backingValue;
		Object.defineProperty(input, "value", {
			configurable: false,
			enumerable: true,
			get: customGet,
		});

		opt.addEventListener("click", () => {
			backingValue = "United States";
			input.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
		});

		const res = await fillCombobox(input, "United States", { timeoutMs: 150 });
		expect(res.status).toBe("filled");
		expect(res.matchedText).toBe("United States");
		expect(input.value).toBe("United States");

		const descAfter = Object.getOwnPropertyDescriptor(input, "value");
		expect(descAfter?.configurable).toBe(false);
		expect(descAfter?.get).toBe(customGet);
		await win.close();
	});
});

describe("combobox framework sync, async loading, portal search, button keyboard triggers, data-value, and unfiltered retry", () => {
	test("resets React _valueTracker and dispatches composed InputEvent when typing combobox query", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div class="select__container">
					<input id="react-combo" role="combobox" aria-controls="react-combo-lb" />
					<div id="react-combo-lb" role="listbox">
						<div role="option" id="opt-react-us">United States</div>
					</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("react-combo") as HTMLInputElement;
		const opt = doc.getElementById("opt-react-us") as HTMLElement;

		let tracked = "";
		const trackerSetCalls: string[] = [];
		(
			input as unknown as {
				_valueTracker: { getValue: () => string; setValue: (v: string) => void };
			}
		)._valueTracker = {
			getValue: () => tracked,
			setValue: (v: string) => {
				trackerSetCalls.push(v);
				tracked = v;
			},
		};

		let sawComposedInputEvent = false;
		input.addEventListener("input", (evt) => {
			if (evt.composed && evt.bubbles && tracked !== input.value) {
				sawComposedInputEvent = true;
			}
		});
		opt.addEventListener("click", () => {
			input.value = "United States";
			opt.setAttribute("aria-selected", "true");
		});

		const res = await fillCombobox(input, "United States", { timeoutMs: 200 });
		expect(res.status).toBe("filled");
		expect(trackerSetCalls.length).toBeGreaterThan(0);
		expect(sawComposedInputEvent).toBe(true);
		await win.close();
	});

	test("skips Loading... and disabled status rows and waits for async mutation settlement after query", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div class="select__container">
					<input id="async-loading-combo" role="combobox" aria-controls="async-loading-lb" />
					<div id="async-loading-lb" role="listbox" style="display: none;"></div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("async-loading-combo") as HTMLInputElement;
		const lb = doc.getElementById("async-loading-lb") as HTMLElement;

		input.addEventListener("click", () => {
			lb.style.display = "block";
			lb.innerHTML = `<div role="option" aria-disabled="true">Loading...</div>`;
		});
		input.addEventListener("input", () => {
			lb.innerHTML = `<div role="option">Loading...</div>`;
			setTimeout(() => {
				lb.innerHTML = `
					<div role="option" id="opt-ma">Massachusetts</div>
					<div role="option" id="opt-ca">California</div>
				`;
				const ma = doc.getElementById("opt-ma") as HTMLElement;
				ma.addEventListener("click", () => {
					input.value = "Massachusetts";
					lb.style.display = "none";
				});
			}, 25);
		});

		const res = await fillCombobox(input, "Massachusetts", { timeoutMs: 300 });
		expect(res.status).toBe("filled");
		expect(res.matchedText).toBe("Massachusetts");
		expect(input.value).toBe("Massachusetts");
		await win.close();
	});

	test("locates portal-mounted search input after opening and filters options through it", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<button id="portal-trigger" type="button" role="combobox" aria-haspopup="listbox" aria-expanded="false">
					Select Country
				</button>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const trigger = doc.getElementById("portal-trigger") as HTMLButtonElement;

		trigger.addEventListener("click", () => {
			trigger.setAttribute("aria-expanded", "true");
			const portal = doc.createElement("div");
			portal.id = "country-portal";
			portal.innerHTML = `
				<input id="portal-search" type="search" placeholder="Search..." />
				<div id="portal-listbox" role="listbox"></div>
			`;
			doc.body.appendChild(portal);
			trigger.setAttribute("aria-controls", "portal-listbox");

			const searchInput = doc.getElementById("portal-search") as HTMLInputElement;
			const listbox = doc.getElementById("portal-listbox") as HTMLElement;
			searchInput.addEventListener("input", () => {
				const q = searchInput.value.toLowerCase();
				if (q.includes("united")) {
					listbox.innerHTML = `<div role="option" id="portal-opt-us">United States</div>`;
					doc.getElementById("portal-opt-us")?.addEventListener("click", () => {
						trigger.textContent = "United States";
						trigger.setAttribute("aria-expanded", "false");
						portal.remove();
					});
				}
			});
		});

		const res = await fillCombobox(trigger, "United States", { timeoutMs: 300 });
		expect(res.status).toBe("filled");
		expect(res.matchedText).toBe("United States");
		expect(trigger.textContent?.trim()).toBe("United States");
		await win.close();
	});

	test("opens keyboard-only button[role='combobox'] controls via composed ArrowDown/Enter/Space", async () => {
		const win = new Window({ url: WORKDAY_URL });
		win.document.write(`
			<html><body>
				<button id="kb-btn" type="button" role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-controls="kb-lb">
					Select One
				</button>
				<div id="kb-lb" role="listbox" style="display: none;">
					<div role="option" id="kb-opt-ma" data-value="MA">Massachusetts</div>
					<div role="option" id="kb-opt-ca" data-value="CA">California</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const btn = doc.getElementById("kb-btn") as HTMLButtonElement;
		const lb = doc.getElementById("kb-lb") as HTMLElement;
		const maOpt = doc.getElementById("kb-opt-ma") as HTMLElement;

		let openedWithComposedKey = false;
		btn.addEventListener("keydown", (evt) => {
			const kb = evt as KeyboardEvent;
			if (kb.key === "ArrowDown" && kb.composed) {
				openedWithComposedKey = true;
				btn.setAttribute("aria-expanded", "true");
				lb.style.display = "block";
			}
		});
		maOpt.addEventListener("click", () => {
			btn.textContent = "Massachusetts";
			btn.setAttribute("aria-expanded", "false");
			lb.style.display = "none";
		});

		const res = await fillCombobox(btn, "MA", { timeoutMs: 250, isLocationContext: true });
		expect(openedWithComposedKey).toBe(true);
		expect(res.status).toBe("filled");
		expect(res.matchedText).toBe("Massachusetts");
		expect(btn.textContent?.trim()).toBe("Massachusetts");
		await win.close();
	});

	test("matches options by data-value attribute even when visible label differs", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<button id="dv-btn" type="button" role="combobox" aria-haspopup="listbox" aria-controls="dv-lb">
					Select
				</button>
				<div id="dv-lb" role="listbox" style="display: none;">
					<div role="option" id="dv-us" data-value="US">America (+1)</div>
					<div role="option" id="dv-gb" data-value="GB">Britain (+44)</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const btn = doc.getElementById("dv-btn") as HTMLButtonElement;
		const lb = doc.getElementById("dv-lb") as HTMLElement;
		const usOpt = doc.getElementById("dv-us") as HTMLElement;

		btn.addEventListener("click", () => {
			lb.style.display = "block";
		});
		usOpt.addEventListener("click", () => {
			btn.textContent = "America (+1)";
			lb.style.display = "none";
		});

		const res = await fillCombobox(btn, "US", { timeoutMs: 200 });
		expect(res.status).toBe("filled");
		expect(res.matchedText).toBe("America (+1)");
		expect(btn.textContent?.trim()).toBe("America (+1)");
		await win.close();
	});

	test("clears typed query and retries against unfiltered options when typed filtering yields no match", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div class="select__container">
					<input id="retry-combo" role="combobox" aria-controls="retry-lb" />
					<div id="retry-lb" role="listbox" style="display: none;"></div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("retry-combo") as HTMLInputElement;
		const lb = doc.getElementById("retry-lb") as HTMLElement;

		const renderOptions = (items: Array<{ label: string; value: string }>) => {
			lb.innerHTML = items
				.map((item) => `<div role="option" data-value="${item.value}">${item.label}</div>`)
				.join("");
			for (const opt of Array.from(lb.querySelectorAll<HTMLElement>('[role="option"]'))) {
				opt.addEventListener("click", () => {
					input.value = opt.textContent?.trim() ?? "";
					lb.style.display = "none";
				});
			}
		};

		const allOptions = [
			{ label: "California", value: "CA" },
			{ label: "Massachusetts", value: "MA" },
			{ label: "New York", value: "NY" },
		];

		input.addEventListener("click", () => {
			lb.style.display = "block";
			renderOptions(allOptions);
		});
		input.addEventListener("input", () => {
			const q = input.value.trim().toLowerCase();
			if (!q) {
				renderOptions(allOptions);
				return;
			}
			// Strict label-only prefix filter fails when typing "MA" for "Massachusetts" -> shows No results
			const filtered = allOptions.filter(
				(o) => o.label.toLowerCase().startsWith(q) && q.length > 2,
			);
			if (filtered.length === 0) {
				lb.innerHTML = `<div role="option">No results</div>`;
			} else {
				renderOptions(filtered);
			}
		});

		const res = await fillCombobox(input, "MA", { timeoutMs: 300, isLocationContext: true });
		expect(res.status).toBe("filled");
		expect(res.matchedText).toBe("Massachusetts");
		expect(input.value).toBe("Massachusetts");
		await win.close();
	});

	test("unfiltered retry respects AbortSignal and exits promptly with cancelled", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div class="select__container">
					<input id="abort-combo" role="combobox" aria-controls="abort-lb" />
					<div id="abort-lb" role="listbox">
						<div role="option">Loading...</div>
					</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("abort-combo") as HTMLInputElement;
		const controller = new AbortController();
		setTimeout(() => controller.abort(), 20);

		const start = Date.now();
		const res = await fillCombobox(input, "Massachusetts", {
			timeoutMs: 1000,
			signal: controller.signal,
		});
		const elapsed = Date.now() - start;

		expect(res.status).toBe("cancelled");
		expect(elapsed).toBeLessThan(300);
		await win.close();
	});

	test("handles null document.body and document.documentElement without throwing while observing open ShadowRoot", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		const doc = win.document as unknown as Document;

		// Test 1: button combobox entering waitForPortalInputOrOptions with null document root
		const portalHost = doc.createElement("div");
		const portalShadow = portalHost.attachShadow({ mode: "open" });
		portalShadow.innerHTML = `
			<button id="null-root-btn" type="button" role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-controls="null-root-lb">
				Select Country
			</button>
			<div id="null-root-lb" role="listbox"></div>
		`;
		const trigger = portalShadow.getElementById("null-root-btn") as HTMLButtonElement;
		const portalLb = portalShadow.getElementById("null-root-lb") as HTMLElement;

		// Test 2: input combobox entering waitForOptions with null document root
		const inputHost = doc.createElement("div");
		const inputShadow = inputHost.attachShadow({ mode: "open" });
		inputShadow.innerHTML = `
			<input id="null-root-input" role="combobox" aria-controls="null-root-input-lb" />
			<div id="null-root-input-lb" role="listbox"></div>
		`;
		const input = inputShadow.getElementById("null-root-input") as HTMLInputElement;
		const inputLb = inputShadow.getElementById("null-root-input-lb") as HTMLElement;

		// Remove documentElement so both doc.body and doc.documentElement are null
		doc.documentElement?.remove();
		expect(doc.body).toBeNull();
		expect(doc.documentElement).toBeNull();

		trigger.addEventListener("click", () => {
			trigger.setAttribute("aria-expanded", "true");
			setTimeout(() => {
				portalLb.innerHTML = `<div role="option" id="null-root-opt">United States</div>`;
				portalShadow.getElementById("null-root-opt")?.addEventListener("click", () => {
					trigger.textContent = "United States";
					trigger.setAttribute("aria-expanded", "false");
					portalLb.style.display = "none";
				});
			}, 15);
		});

		const portalRes = await fillCombobox(trigger, "United States", { timeoutMs: 250 });
		expect(portalRes.status).toBe("filled");
		expect(portalRes.matchedText).toBe("United States");

		input.addEventListener("input", () => {
			setTimeout(() => {
				inputLb.innerHTML = `<div role="option" id="null-root-input-opt">Canada</div>`;
				inputShadow.getElementById("null-root-input-opt")?.addEventListener("click", () => {
					input.value = "Canada";
					inputLb.style.display = "none";
				});
			}, 15);
		});

		const inputRes = await fillCombobox(input, "Canada", { timeoutMs: 250 });
		expect(inputRes.status).toBe("filled");
		expect(inputRes.matchedText).toBe("Canada");
		await win.close();
	});

	test("waits for initial unfiltered options to be replaced asynchronously after 100ms", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div class="select__container">
					<input id="async-unfiltered-combo" role="combobox" aria-controls="async-unfiltered-lb" />
					<div id="async-unfiltered-lb" role="listbox" style="display: none;"></div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("async-unfiltered-combo") as HTMLInputElement;
		const lb = doc.getElementById("async-unfiltered-lb") as HTMLElement;

		const renderOptions = (labels: string[]) => {
			lb.innerHTML = labels.map((label) => `<div role="option">${label}</div>`).join("");
			for (const opt of Array.from(lb.querySelectorAll<HTMLElement>('[role="option"]'))) {
				opt.addEventListener("click", () => {
					input.value = opt.textContent?.trim() ?? "";
					lb.style.display = "none";
				});
			}
		};

		input.addEventListener("click", () => {
			lb.style.display = "block";
			renderOptions(["California", "New York"]);
		});
		input.addEventListener("input", () => {
			const q = input.value.trim().toLowerCase();
			if (!q) return;
			setTimeout(() => {
				if (q.includes("mass")) {
					renderOptions(["Massachusetts"]);
				}
			}, 100);
		});

		const res = await fillCombobox(input, "Massachusetts", { timeoutMs: 300 });
		expect(res.status).toBe("filled");
		expect(res.matchedText).toBe("Massachusetts");
		expect(input.value).toBe("Massachusetts");
		await win.close();
	});

	test("waits for 150ms debounced search without clearing input or resolving on unrelated DOM mutations", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div class="select__container">
					<input id="debounced-combo" role="combobox" aria-controls="debounced-lb" />
					<div id="debounced-lb" role="listbox" style="display: none;"></div>
				</div>
				<div id="unrelated-status">idle</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("debounced-combo") as HTMLInputElement;
		const lb = doc.getElementById("debounced-lb") as HTMLElement;
		const unrelated = doc.getElementById("unrelated-status") as HTMLElement;

		const renderOptions = (labels: string[]) => {
			lb.innerHTML = labels.map((label) => `<div role="option">${label}</div>`).join("");
			for (const opt of Array.from(lb.querySelectorAll<HTMLElement>('[role="option"]'))) {
				opt.addEventListener("click", () => {
					input.value = opt.textContent?.trim() ?? "";
					lb.style.display = "none";
				});
			}
		};

		let debounceTimer: ReturnType<typeof setTimeout> | null = null;
		let clearedDuringSearch = false;

		input.addEventListener("click", () => {
			lb.style.display = "block";
			renderOptions(["California", "New York"]);
		});
		input.addEventListener("input", () => {
			if (debounceTimer !== null) {
				clearTimeout(debounceTimer);
				debounceTimer = null;
			}
			const q = input.value.trim().toLowerCase();
			if (!q) {
				clearedDuringSearch = true;
				renderOptions(["California", "New York"]);
				return;
			}
			// Trigger an unrelated DOM mutation before the debounced search finishes
			setTimeout(() => {
				unrelated.textContent = "typing...";
			}, 30);
			debounceTimer = setTimeout(() => {
				debounceTimer = null;
				if (q.includes("mass")) {
					renderOptions(["Massachusetts"]);
				}
			}, 150);
		});

		const res = await fillCombobox(input, "Massachusetts", { timeoutMs: 400 });
		expect(clearedDuringSearch).toBe(false);
		expect(res.status).toBe("filled");
		expect(res.matchedText).toBe("Massachusetts");
		expect(input.value).toBe("Massachusetts");
		await win.close();
	});

	test("resolves immediately when static unfiltered options already contain an acceptable match", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div class="select__container">
					<input id="static-unfiltered-combo" role="combobox" aria-controls="static-unfiltered-lb" />
					<div id="static-unfiltered-lb" role="listbox" style="display: none;">
						<div role="option" id="static-opt-ca">California</div>
						<div role="option" id="static-opt-ma">Massachusetts</div>
						<div role="option" id="static-opt-ny">New York</div>
					</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("static-unfiltered-combo") as HTMLInputElement;
		const lb = doc.getElementById("static-unfiltered-lb") as HTMLElement;
		const maOpt = doc.getElementById("static-opt-ma") as HTMLElement;

		input.addEventListener("click", () => {
			lb.style.display = "block";
		});
		maOpt.addEventListener("click", () => {
			input.value = "Massachusetts";
			lb.style.display = "none";
		});

		const start = Date.now();
		const res = await fillCombobox(input, "Massachusetts", { timeoutMs: 500 });
		const elapsed = Date.now() - start;

		expect(res.status).toBe("filled");
		expect(res.matchedText).toBe("Massachusetts");
		expect(input.value).toBe("Massachusetts");
		expect(elapsed).toBeLessThan(150);
		await win.close();
	});

	test("skips redundant unfiltered clear retry when options never change and never match", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div class="select__container">
					<input id="stale-nomatch-combo" role="combobox" aria-controls="stale-nomatch-lb" />
					<div id="stale-nomatch-lb" role="listbox" style="display: none;">
						<div role="option">California</div>
						<div role="option">New York</div>
					</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const input = doc.getElementById("stale-nomatch-combo") as HTMLInputElement;
		const lb = doc.getElementById("stale-nomatch-lb") as HTMLElement;

		const inputValues: string[] = [];
		input.addEventListener("click", () => {
			lb.style.display = "block";
		});
		input.addEventListener("input", () => {
			inputValues.push(input.value);
		});

		const res = await fillCombobox(input, "Texas", { timeoutMs: 200 });
		expect(res.status).toBe("needs_manual");
		// Only typed query and cleanup restore; no redundant unfiltered clear retry
		expect(inputValues).toEqual(["Texas", ""]);
		await win.close();
	});
});

describe("shared ARIA 1.1 composite combobox descriptor and accessor", () => {
	test("distillDom emits complete inner-only metadata, Greenhouse canonical key, and required attention summary on a single field", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<form id="application_form">
					<div class="field">
						<label id="loc-lbl" for="job_application_location">Location</label>
						<div role="combobox" aria-expanded="false" aria-haspopup="listbox">
							<input
								id="job_application_location"
								name="job_application[location]"
								data-automation-id="locationCombo"
								aria-label="Current Location"
								placeholder="Search city..."
								type="text"
								required
								aria-controls="loc-listbox"
							/>
						</div>
						<div id="loc-listbox" role="listbox" style="display: none;">
							<div role="option">Boston, MA</div>
							<div role="option">Austin, TX</div>
						</div>
					</div>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		const summary = distillDom(doc, GREENHOUSE_URL);
		expect(summary.fields).toHaveLength(1);
		const field = summary.fields[0];
		expect(field).toBeDefined();
		if (!field) throw new Error("Expected composite combobox field to be emitted");
		expect(field.kind).toBe("combobox");
		expect(field.id).toBe("job_application_location");
		expect(field.name).toBe("job_application[location]");
		expect(field.automationId).toBe("locationCombo");
		expect(field.ariaLabel).toBe("Current Location");
		expect(field.placeholder).toBe("Search city...");
		expect(field.required).toBe(true);
		expect(field.options).toEqual(["Boston, MA", "Austin, TX"]);
		// Selector must remain anchored on the outer [role="combobox"] container
		const resolvedEl = doc.querySelector(field.selector);
		expect(resolvedEl?.getAttribute("role")).toBe("combobox");
		expect(resolvedEl?.tagName.toLowerCase()).toBe("div");

		// Greenhouse adapter resolves canonical key from inner input ID
		expect(greenhouseAdapter.resolveCanonicalKey(field)).toBe("location");

		// Post-fill attention summary counts unfilled required composite combobox
		const attention = getAttentionSummary(summary.fields);
		expect(attention.missingRequiredFields).toHaveLength(1);
		expect(attention.missingRequiredFields[0]?.id).toBe("job_application_location");
		expect(attention.attentionCount).toBe(1);
		await win.close();
	});

	test("preserves outer container precedence when both outer and inner define identity attributes", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div class="field">
					<label id="outer-country-lbl" for="outer-country">Country</label>
					<div
						id="outer-country"
						name="outer_country_name"
						data-automation-id="outerAuto"
						aria-label="Outer Country"
						placeholder="Outer placeholder"
						role="combobox"
					>
						<input
							id="inner-country-input"
							name="inner_country_name"
							data-automation-id="innerAuto"
							aria-label="Inner Country"
							placeholder="Inner placeholder"
							type="text"
						/>
					</div>
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const summary = distillDom(doc, GREENHOUSE_URL);
		expect(summary.fields).toHaveLength(1);
		const field = summary.fields[0];
		expect(field?.id).toBe("outer-country");
		expect(field?.name).toBe("outer_country_name");
		expect(field?.automationId).toBe("outerAuto");
		expect(field?.ariaLabel).toBe("Outer Country");
		expect(field?.placeholder).toBe("Outer placeholder");
		expect(field?.selector).toBe("#outer-country");
		await win.close();
	});

	test("distillDom skips composite comboboxes when either outer or inner element is disabled or aria-disabled", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<form>
					<div role="combobox" aria-disabled="true">
						<input id="outer-aria-disabled-in" type="text" />
					</div>
					<div role="combobox" disabled>
						<input id="outer-attr-disabled-in" type="text" />
					</div>
					<div role="combobox">
						<input id="inner-disabled-in" type="text" disabled />
					</div>
					<div role="combobox">
						<input id="inner-aria-disabled-in" type="text" aria-disabled="true" />
					</div>
					<div role="combobox">
						<label for="enabled-in">Active Field</label>
						<input id="enabled-in" type="text" />
					</div>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const summary = distillDom(doc, GREENHOUSE_URL);
		expect(summary.fields).toHaveLength(1);
		expect(summary.fields[0]?.id).toBe("enabled-in");
		await win.close();
	});

	test("does not match non-text nested inputs (checkbox, radio, button) as composite inner input", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div id="non-text-combo" role="combobox">
					<input id="nested-cb" type="checkbox" name="cb_name" required />
					<input id="nested-radio" type="radio" name="radio_name" />
					<input id="nested-btn" type="button" value="Open" />
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const combo = doc.getElementById("non-text-combo") as HTMLElement;
		const desc = createCompositeComboboxDescriptor(combo);
		expect(desc.innerInput).toBeNull();
		expect(desc.isComposite).toBe(false);
		expect(desc.getName()).toBe("");
		expect(desc.isRequired()).toBe(false);
		await win.close();
	});

	test("detects required state from inner input aria-required and inner-linked required label indicator", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<label for="req-lbl-input">Department <span class="required">*</span></label>
				<div role="combobox">
					<input id="req-lbl-input" type="text" />
				</div>
				<div role="combobox">
					<input id="aria-req-input" aria-label="Role" aria-required="true" type="text" />
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const summary = distillDom(doc, GREENHOUSE_URL);
		expect(summary.fields).toHaveLength(2);
		expect(summary.fields[0]?.id).toBe("req-lbl-input");
		expect(summary.fields[0]?.required).toBe(true);
		expect(summary.fields[1]?.id).toBe("aria-req-input");
		expect(summary.fields[1]?.required).toBe(true);
		await win.close();
	});

	test("fillCombobox discovers and selects options linked only by inner input aria-controls, aria-owns, or aria-labelledby", async () => {
		for (const linkage of ["aria-controls", "aria-owns", "aria-labelledby"] as const) {
			const win = new Window({ url: GREENHOUSE_URL });
			const innerAttr =
				linkage === "aria-labelledby" ? 'aria-labelledby="inner-lbl"' : `${linkage}="linked-lb"`;
			const lbAttr = linkage === "aria-labelledby" ? 'aria-labelledby="inner-lbl"' : "";
			win.document.write(`
				<html><body>
					<label id="inner-lbl" for="inner-combo-input">Location</label>
					<div id="outer-combo" role="combobox" aria-expanded="false">
						<input id="inner-combo-input" type="text" ${innerAttr} />
					</div>
					<div id="linked-lb" role="listbox" ${lbAttr}>
						<div role="option" id="opt-bos">Boston, MA</div>
						<div role="option" id="opt-nyc">New York, NY</div>
					</div>
				</body></html>
			`);
			const doc = win.document as unknown as Document;
			const outer = doc.getElementById("outer-combo") as HTMLElement;
			const inner = doc.getElementById("inner-combo-input") as HTMLInputElement;
			const lb = doc.getElementById("linked-lb") as HTMLElement;
			const optBos = doc.getElementById("opt-bos") as HTMLElement;

			optBos.addEventListener("click", () => {
				inner.value = "Boston, MA";
				outer.setAttribute("aria-expanded", "false");
				lb.style.display = "none";
			});

			const res = await fillCombobox(outer, "Boston, MA", { timeoutMs: 200 });
			expect(res.status).toBe("filled");
			expect(res.matchedText).toBe("Boston, MA");
			expect(inner.value).toBe("Boston, MA");
			await win.close();
		}
	});

	test("fillCombobox respects aria-busy on inner input and inner-controlled listbox in Shadow DOM", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write('<html><body><div id="shadow-host"></div></body></html>');
		const doc = win.document as unknown as Document;
		const host = doc.getElementById("shadow-host") as HTMLElement;
		const shadow = host.attachShadow({ mode: "open" });
		shadow.innerHTML = `
			<div id="shadow-combo" role="combobox" aria-expanded="false">
				<input id="shadow-combo-input" type="text" aria-controls="shadow-lb" aria-busy="true" />
			</div>
			<div id="shadow-lb" role="listbox" aria-busy="true">
				<div role="option" id="shadow-opt-bos">Boston, MA</div>
			</div>
		`;
		const outer = shadow.getElementById("shadow-combo") as HTMLElement;
		const inner = shadow.getElementById("shadow-combo-input") as HTMLInputElement;
		const lb = shadow.getElementById("shadow-lb") as HTMLElement;
		const opt = shadow.getElementById("shadow-opt-bos") as HTMLElement;

		expect(createCompositeComboboxDescriptor(outer).isBusy(doc)).toBe(true);

		let clickedWhileBusy = false;
		opt.addEventListener("click", () => {
			if (inner.getAttribute("aria-busy") === "true" || lb.getAttribute("aria-busy") === "true") {
				clickedWhileBusy = true;
			}
			inner.value = "Boston, MA";
			lb.style.display = "none";
		});

		setTimeout(() => {
			inner.setAttribute("aria-busy", "false");
			lb.setAttribute("aria-busy", "false");
		}, 20);

		const res = await fillCombobox(outer, "Boston, MA", { timeoutMs: 250 });
		expect(res.status).toBe("filled");
		expect(clickedWhileBusy).toBe(false);
		expect(inner.value).toBe("Boston, MA");
		await win.close();
	});

	test("readComboboxValue falls through to fallbackToTextContent when innerInput.value is empty", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<div id="sibling-combo" role="combobox">
					<span class="chosen-label">United States of America</span>
					<input id="sibling-inner-input" type="text" value="" />
				</div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const combo = doc.getElementById("sibling-combo") as HTMLElement;

		expect(readComboboxValue(combo)).toBe("");
		expect(readComboboxValue(combo, { fallbackToTextContent: true })).toBe(
			"United States of America",
		);
		await win.close();
	});

	test("framework-sync.html strict composite combobox distills inner metadata on a single field", async () => {
		const fixtureHtml = fs.readFileSync(
			path.resolve(process.cwd(), "tests/fixtures/framework-sync.html"),
			"utf-8",
		);
		const win = new Window({ url: "http://127.0.0.1/framework-sync.html" });
		win.document.write(fixtureHtml);
		const doc = win.document as unknown as Document;

		const summary = distillDom(doc, "http://127.0.0.1/framework-sync.html");
		const strictMatches = summary.fields.filter((f) => f.id === "strict-composite-location-input");
		expect(strictMatches).toHaveLength(1);
		expect(strictMatches[0]?.kind).toBe("combobox");
		expect(strictMatches[0]?.name).toBe("location");
		expect(strictMatches[0]?.required).toBe(true);
		expect(strictMatches[0]?.placeholder).toBe("Select location...");
		expect(strictMatches[0]?.options).toEqual(["Boston, MA", "New York, NY", "San Francisco, CA"]);
		await win.close();
	});

	test("createCompositeComboboxDescriptor.getLabelIds escapes crafted ids without matching unrelated labels or throwing", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<label id="inert-label" data-inert="yes">Inert Label</label>
				<div id="crafted-combo" role="combobox"></div>
				<label id="trailing-label">Trailing Backslash Label</label>
				<div id="trailing-combo" role="combobox"></div>
				<label id="newline-label">Newline Label</label>
				<div id="newline-combo" role="combobox"></div>
			</body></html>
		`);
		const doc = win.document as unknown as Document;

		const craftedId = 'x\\"], label[data-inert=yes] /*';
		const craftedCombo = doc.getElementById("crafted-combo") as HTMLElement;
		craftedCombo.setAttribute("id", craftedId);
		const craftedLabelIds = createCompositeComboboxDescriptor(craftedCombo).getLabelIds(doc);
		expect(craftedLabelIds.has(craftedId)).toBe(true);
		expect(craftedLabelIds.has("inert-label")).toBe(false);

		const trailingId = "combo\\";
		const trailingLabel = doc.getElementById("trailing-label") as HTMLLabelElement;
		const trailingCombo = doc.getElementById("trailing-combo") as HTMLElement;
		trailingLabel.setAttribute("for", trailingId);
		trailingCombo.setAttribute("id", trailingId);
		const trailingLabelIds = createCompositeComboboxDescriptor(trailingCombo).getLabelIds(doc);
		expect(trailingLabelIds.has(trailingId)).toBe(true);
		expect(trailingLabelIds.has("trailing-label")).toBe(true);

		const newlineId = "combo\nline2";
		const newlineLabel = doc.getElementById("newline-label") as HTMLLabelElement;
		const newlineCombo = doc.getElementById("newline-combo") as HTMLElement;
		newlineLabel.setAttribute("for", newlineId);
		newlineCombo.setAttribute("id", newlineId);
		const newlineLabelIds = createCompositeComboboxDescriptor(newlineCombo).getLabelIds(doc);
		expect(newlineLabelIds.has(newlineId)).toBe(true);
		expect(newlineLabelIds.has("newline-label")).toBe(true);

		await win.close();
	});
});

describe("verified option code return and post-fill audit for coded comboboxes", () => {
	test("fillCombobox returns matchedValue and committedValue when widget commits data-value code", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		try {
			win.document.write(`
				<html><body>
					<div class="select__container">
						<input id="country-coded" role="combobox" aria-controls="country-coded-lb" />
						<div id="country-coded-lb" role="listbox" style="display: none;">
							<div role="option" id="opt-ca" data-value="CA">Canada</div>
							<div role="option" id="opt-us" data-value="US">United States</div>
						</div>
					</div>
				</body></html>
			`);
			const doc = win.document as unknown as Document;
			const input = doc.getElementById("country-coded") as HTMLInputElement;
			const listbox = doc.getElementById("country-coded-lb") as HTMLElement;
			const usOpt = doc.getElementById("opt-us") as HTMLElement;

			input.addEventListener("click", () => {
				listbox.style.display = "block";
			});
			usOpt.addEventListener("click", () => {
				input.value = "US";
				listbox.style.display = "none";
			});

			const res = await fillCombobox(input, "United States", { timeoutMs: 200 });
			expect(res.status).toBe("filled");
			expect(res.matchedText).toBe("United States");
			expect(res.matchedValue).toBe("US");
			expect(res.committedValue).toBe("US");
			expect(input.value).toBe("US");
		} finally {
			await win.close();
		}
	});

	test("fillForm passes post-fill audit for coded Country (US) and State (CA) comboboxes", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		try {
			win.document.write(`
				<html><body>
					<form>
						<label for="country-input">Country</label>
						<div class="select__container">
							<input id="country-input" name="country" role="combobox" aria-controls="country-lb" required />
							<div id="country-lb" role="listbox" style="display: none;">
								<div role="option" id="country-us" data-value="US">United States</div>
								<div role="option" id="country-ca" data-value="CA">Canada</div>
							</div>
						</div>

						<label for="state-input">State</label>
						<div class="select__container">
							<input id="state-input" name="state" role="combobox" aria-controls="state-lb" required />
							<div id="state-lb" role="listbox" style="display: none;">
								<div role="option" id="state-ca" data-value="CA">California</div>
								<div role="option" id="state-ny" data-value="NY">New York</div>
							</div>
						</div>
					</form>
				</body></html>
			`);
			const doc = win.document as unknown as Document;
			const countryInput = doc.getElementById("country-input") as HTMLInputElement;
			const countryLb = doc.getElementById("country-lb") as HTMLElement;
			const countryUs = doc.getElementById("country-us") as HTMLElement;
			const stateInput = doc.getElementById("state-input") as HTMLInputElement;
			const stateLb = doc.getElementById("state-lb") as HTMLElement;
			const stateCa = doc.getElementById("state-ca") as HTMLElement;

			countryInput.addEventListener("click", () => {
				countryLb.style.display = "block";
			});
			countryUs.addEventListener("click", () => {
				countryInput.value = "US";
				countryLb.style.display = "none";
			});
			stateInput.addEventListener("click", () => {
				stateLb.style.display = "block";
			});
			stateCa.addEventListener("click", () => {
				stateInput.value = "CA";
				stateLb.style.display = "none";
			});

			const profile = CandidateProfileSchema.parse({
				personal: {
					country: "United States",
					state: "California",
				},
			});

			const result = await fillForm(doc, GREENHOUSE_URL, {
				profile,
				dictionary: [],
				delayRangeMs: [0, 0],
				comboboxTimeoutMs: 200,
			});

			expect(countryInput.value).toBe("US");
			expect(stateInput.value).toBe("CA");
			expect(result.filledCount).toBe(2);
			expect(result.missingFields).toHaveLength(0);
			expect(result.outcomes.map((o) => o.status)).toEqual(["filled", "filled"]);
		} finally {
			await win.close();
		}
	});

	test("fillForm passes post-fill audit for opaque composite data-value code when listbox unmounts immediately", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		try {
			win.document.write(`
				<html><body>
					<form>
						<label for="office-location">Office Location</label>
						<div class="select__container" id="office-wrap">
							<input id="office-location" name="office_location" role="combobox" aria-controls="office-lb" required />
						</div>
					</form>
				</body></html>
			`);
			const doc = win.document as unknown as Document;
			const wrap = doc.getElementById("office-wrap") as HTMLElement;
			const input = doc.getElementById("office-location") as HTMLInputElement;

			input.addEventListener("click", () => {
				if (doc.getElementById("office-lb")) return;
				const lb = doc.createElement("div");
				lb.id = "office-lb";
				lb.setAttribute("role", "listbox");
				const opt = doc.createElement("div");
				opt.setAttribute("role", "option");
				opt.setAttribute("data-value", "US-FL-MIA");
				opt.textContent = "Miami, FL";
				opt.addEventListener("click", () => {
					input.value = "US-FL-MIA";
					lb.remove();
				});
				lb.appendChild(opt);
				wrap.appendChild(lb);
			});

			const dictionary: DictionaryEntry[] = [
				{
					id: "dict-office",
					normalizedLabel: "office location",
					fieldType: "combobox",
					answerValue: "Miami, FL",
					keywords: ["office", "location"],
					createdAt: "2026-01-01T00:00:00.000Z",
					usageCount: 0,
				},
			];

			const result = await fillForm(doc, GREENHOUSE_URL, {
				profile: CandidateProfileSchema.parse({}),
				dictionary,
				delayRangeMs: [0, 0],
				comboboxTimeoutMs: 200,
			});

			expect(input.value).toBe("US-FL-MIA");
			expect(doc.getElementById("office-lb")).toBeNull();
			expect(result.filledCount).toBe(1);
			expect(result.missingFields).toHaveLength(0);
			expect(result.outcomes[0]?.status).toBe("filled");
		} finally {
			await win.close();
		}
	});

	test("fillForm downgrades coded combobox to needs_manual value_mismatch when committed code reverts to wrong code or empty", async () => {
		for (const revertedValue of ["NY", ""]) {
			const win = new Window({ url: GREENHOUSE_URL });
			try {
				win.document.write(`
					<html><body>
						<form>
							<label for="state-revert">State</label>
							<div class="select__container">
								<input id="state-revert" name="state" role="combobox" aria-controls="state-revert-lb" required />
								<div id="state-revert-lb" role="listbox" style="display: none;">
									<div role="option" id="state-revert-ca" data-value="CA">California</div>
									<div role="option" id="state-revert-ny" data-value="NY">New York</div>
								</div>
							</div>
							<label for="next-field">First Name</label>
							<input id="next-field" name="first_name" type="text" />
						</form>
					</body></html>
				`);
				const doc = win.document as unknown as Document;
				const stateInput = doc.getElementById("state-revert") as HTMLInputElement;
				const stateLb = doc.getElementById("state-revert-lb") as HTMLElement;
				const stateCa = doc.getElementById("state-revert-ca") as HTMLElement;
				const nextField = doc.getElementById("next-field") as HTMLInputElement;

				stateInput.addEventListener("click", () => {
					stateLb.style.display = "block";
				});
				stateCa.addEventListener("click", () => {
					stateInput.value = "CA";
					stateLb.style.display = "none";
				});
				// Simulate framework reverting state code when a subsequent field updates
				nextField.addEventListener("input", () => {
					stateInput.value = revertedValue;
				});

				const profile = CandidateProfileSchema.parse({
					personal: {
						state: "California",
						firstName: "Alex",
					},
				});

				const result = await fillForm(doc, GREENHOUSE_URL, {
					profile,
					dictionary: [],
					delayRangeMs: [0, 0],
					comboboxTimeoutMs: 200,
				});

				const stateOutcome = result.outcomes.find((o) => o.label.toLowerCase().includes("state"));
				expect(stateOutcome?.status).toBe("needs_manual");
				expect(stateOutcome?.attentionReason).toBe("value_mismatch");
				expect(result.filledCount).toBe(1);
				expect(result.missingFields.some((f) => f.id === "state-revert")).toBe(true);
			} finally {
				await win.close();
			}
		}
	});

	test("fillForm passes post-fill audit for Workday skills multiselect committing data-value coded chips and downgrades dropped chips", async () => {
		const runSkillsMultiselect = async (dropSecondChip: boolean) => {
			const win = new Window({ url: WORKDAY_URL });
			try {
				win.document.write(`
					<html><body>
						<form>
							<div data-automation-id="multiselectInputContainer">
								<label for="skills-input">Skills</label>
								<ul data-automation-id="selectedItemList" id="skills-chips"></ul>
								<input id="skills-input" data-automation-id="searchBox" role="combobox" aria-controls="skills-lb" required />
								<div id="skills-lb" role="listbox" style="display: none;">
									<div role="option" id="skill-ts" data-value="TS">TypeScript</div>
									<div role="option" id="skill-py" data-value="PY">Python</div>
								</div>
							</div>
							<label for="first-name">First Name</label>
							<input id="first-name" name="first_name" type="text" />
						</form>
					</body></html>
				`);
				const doc = win.document as unknown as Document;
				const input = doc.getElementById("skills-input") as HTMLInputElement;
				const lb = doc.getElementById("skills-lb") as HTMLElement;
				const chips = doc.getElementById("skills-chips") as HTMLElement;
				const tsOpt = doc.getElementById("skill-ts") as HTMLElement;
				const pyOpt = doc.getElementById("skill-py") as HTMLElement;
				const firstName = doc.getElementById("first-name") as HTMLInputElement;

				const addChip = (code: string) => {
					const li = doc.createElement("li");
					li.setAttribute("data-automation-id", "selectedItem");
					li.textContent = code;
					chips.appendChild(li);
					input.value = "";
					lb.style.display = "none";
				};

				input.addEventListener("click", () => {
					lb.style.display = "block";
				});
				tsOpt.addEventListener("click", () => addChip("TS"));
				pyOpt.addEventListener("click", () => addChip("PY"));

				if (dropSecondChip) {
					firstName.addEventListener("input", () => {
						const items = chips.querySelectorAll("li");
						items[1]?.remove();
					});
				}

				const profile = CandidateProfileSchema.parse({
					personal: {
						firstName: "Alex",
					},
					skills: ["TypeScript", "Python"],
				});

				return await fillForm(doc, WORKDAY_URL, {
					profile,
					dictionary: [],
					delayRangeMs: [0, 0],
					comboboxTimeoutMs: 200,
				});
			} finally {
				await win.close();
			}
		};

		const passResult = await runSkillsMultiselect(false);
		const passSkillsOutcome = passResult.outcomes.find((o) =>
			o.label.toLowerCase().includes("skills"),
		);
		expect(passSkillsOutcome?.status).toBe("filled");
		expect(passResult.filledCount).toBe(2);
		expect(passResult.missingFields).toHaveLength(0);

		const failResult = await runSkillsMultiselect(true);
		const failSkillsOutcome = failResult.outcomes.find((o) =>
			o.label.toLowerCase().includes("skills"),
		);
		expect(failSkillsOutcome?.status).toBe("needs_manual");
		expect(failSkillsOutcome?.attentionReason).toBe("value_mismatch");
		expect(failResult.missingFields.some((f) => f.id === "skills-input")).toBe(true);
	});

	test("fillForm passes post-fill audit for pre-filled multiselect combobox appending a coded chip", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		try {
			win.document.write(`
				<html><body>
					<form>
						<label for="regions-input">Preferred Regions</label>
						<div class="select__container">
							<div class="select__value-container" id="region-chips">
								<div class="select__multi-value"><div class="select__multi-value__label">US-NY</div></div>
							</div>
							<input id="regions-input" role="combobox" aria-controls="regions-lb" required />
							<div id="regions-lb" role="listbox" style="display: none;">
								<div role="option" id="region-ca" data-value="US-CA">California</div>
							</div>
						</div>
					</form>
				</body></html>
			`);
			const doc = win.document as unknown as Document;
			const input = doc.getElementById("regions-input") as HTMLInputElement;
			const lb = doc.getElementById("regions-lb") as HTMLElement;
			const chips = doc.getElementById("region-chips") as HTMLElement;
			const caOpt = doc.getElementById("region-ca") as HTMLElement;

			input.addEventListener("click", () => {
				lb.style.display = "block";
			});
			caOpt.addEventListener("click", () => {
				const chip = doc.createElement("div");
				chip.className = "select__multi-value";
				const label = doc.createElement("div");
				label.className = "select__multi-value__label";
				label.textContent = "US-CA";
				chip.appendChild(label);
				chips.appendChild(chip);
				input.value = "";
				lb.style.display = "none";
			});

			const dictionary: DictionaryEntry[] = [
				{
					id: "dict-region",
					normalizedLabel: "preferred regions",
					fieldType: "combobox",
					answerValue: "California",
					keywords: ["preferred", "regions"],
					createdAt: "2026-01-01T00:00:00.000Z",
					usageCount: 0,
				},
			];

			const result = await fillForm(doc, GREENHOUSE_URL, {
				profile: CandidateProfileSchema.parse({}),
				dictionary,
				overwriteExisting: true,
				delayRangeMs: [0, 0],
				comboboxTimeoutMs: 200,
			});

			expect(result.filledCount).toBe(1);
			expect(result.missingFields).toHaveLength(0);
			expect(result.outcomes[0]?.status).toBe("filled");
		} finally {
			await win.close();
		}
	});
});

describe("combobox preferFirstMatch canonical location gating", () => {
	test("does not enable preferFirstMatch on non-canonical office or work-arrangement location comboboxes", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<form id="application_form">
					<div class="field">
						<label for="office-loc">Preferred office location</label>
						<div class="select__container">
							<input id="office-loc" name="location" role="combobox" aria-controls="office-lb" type="text" />
							<div id="office-lb" role="listbox">
								<div role="option" id="office-opt-1">New York - Downtown Office</div>
								<div role="option" id="office-opt-2">New York - Midtown Office</div>
							</div>
						</div>
					</div>
					<div class="field">
						<label for="arrangement-loc">Work location (Remote / Hybrid / Onsite)</label>
						<div class="select__container">
							<input id="arrangement-loc" role="combobox" aria-controls="arrangement-lb" type="text" />
							<div id="arrangement-lb" role="listbox">
								<div role="option" id="arr-opt-1">Hybrid - East</div>
								<div role="option" id="arr-opt-2">Hybrid - West</div>
							</div>
						</div>
					</div>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const officeInput = doc.getElementById("office-loc") as HTMLInputElement;
		const arrangementInput = doc.getElementById("arrangement-loc") as HTMLInputElement;

		for (const optId of ["office-opt-1", "office-opt-2"]) {
			doc.getElementById(optId)?.addEventListener("click", (e) => {
				officeInput.value = (e.currentTarget as HTMLElement).textContent?.trim() ?? "";
			});
		}
		for (const optId of ["arr-opt-1", "arr-opt-2"]) {
			doc.getElementById(optId)?.addEventListener("click", (e) => {
				arrangementInput.value = (e.currentTarget as HTMLElement).textContent?.trim() ?? "";
			});
		}

		const profile = CandidateProfileSchema.parse({
			personal: {
				city: "Austin",
				state: "TX",
				country: "United States",
			},
			experience: [
				{
					id: "exp-1",
					company: "Past Co",
					title: "Engineer",
					location: "Seattle, WA",
					startDate: "2022-01",
					endDate: "2024-01",
					current: false,
					summary: "",
				},
			],
		});

		const dictionary: DictionaryEntry[] = [
			{
				id: "dict-office",
				normalizedLabel: "preferred office location",
				keywords: ["preferred", "office", "location"],
				answerValue: "New York",
				fieldType: "combobox",
				createdAt: "2026-01-01T00:00:00Z",
				usageCount: 1,
			},
			{
				id: "dict-arrangement",
				normalizedLabel: "work location remote hybrid onsite",
				keywords: ["work", "location", "remote", "hybrid", "onsite"],
				answerValue: "Hybrid",
				fieldType: "combobox",
				createdAt: "2026-01-01T00:00:00Z",
				usageCount: 1,
			},
		];

		const result = await fillForm(doc, GREENHOUSE_URL, {
			profile,
			dictionary,
			delayRangeMs: [0, 0],
			comboboxTimeoutMs: 60,
		});

		const officeOutcome = result.outcomes.find((o) =>
			o.label.includes("Preferred office location"),
		);
		const arrangementOutcome = result.outcomes.find((o) =>
			o.label.includes("Work location (Remote / Hybrid / Onsite)"),
		);

		expect(officeOutcome?.status).toBe("needs_manual");
		expect(officeInput.value).toBe("");
		expect(arrangementOutcome?.status).toBe("needs_manual");
		expect(arrangementInput.value).toBe("");
		await win.close();
	});

	test("keeps preferFirstMatch enabled for verified canonical location comboboxes", async () => {
		const win = new Window({ url: GREENHOUSE_URL });
		win.document.write(`
			<html><body>
				<form id="application_form">
					<div class="field">
						<label for="personal-loc">Location</label>
						<div class="select__container">
							<input id="personal-loc" name="location" role="combobox" aria-controls="personal-lb" type="text" />
							<div id="personal-lb" role="listbox">
								<div role="option" id="loc-opt-1">Springfield, Illinois</div>
								<div role="option" id="loc-opt-2">Springfield, Missouri</div>
							</div>
						</div>
					</div>
				</form>
			</body></html>
		`);
		const doc = win.document as unknown as Document;
		const locInput = doc.getElementById("personal-loc") as HTMLInputElement;
		const locLb = doc.getElementById("personal-lb") as HTMLElement;

		for (const optId of ["loc-opt-1", "loc-opt-2"]) {
			doc.getElementById(optId)?.addEventListener("click", (e) => {
				locInput.value = (e.currentTarget as HTMLElement).textContent?.trim() ?? "";
				locLb.style.display = "none";
			});
		}

		const profile = CandidateProfileSchema.parse({
			personal: {
				city: "Springfield",
			},
		});

		const result = await fillForm(doc, GREENHOUSE_URL, {
			profile,
			delayRangeMs: [0, 0],
			comboboxTimeoutMs: 60,
		});

		const locOutcome = result.outcomes.find((o) => o.label === "Location");
		expect(locOutcome?.status).toBe("filled");
		expect(locInput.value).toBe("Springfield, Illinois");
		await win.close();
	});
});

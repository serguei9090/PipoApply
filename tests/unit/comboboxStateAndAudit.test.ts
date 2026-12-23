import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { fillCombobox, fillForm, readComboboxValue } from "../../src/core/engine";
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
				normalizedLabel: "where did you learn about this engineering opportunity",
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

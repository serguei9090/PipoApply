import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import {
	FIELD_HIGHLIGHT_ATTR,
	FIELD_HIGHLIGHT_STYLE_ID,
	applyFieldHighlights,
	buildUniqueSelector,
	captureFieldSnapshot,
	clearFieldHighlights,
	computeFormStepSignature,
	createMutationWatcher,
	createSessionAnswerTracker,
	distillDom,
	fillCombobox,
	fillForm,
	queryDeepSelector,
	readComboboxValue,
	selectRadioOption,
	undoFillRun,
} from "../../src/core/engine";
import {
	type CandidateProfile,
	CandidateProfileSchema,
	type DictionaryEntry,
	ExtensionSettingsSchema,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";

function makeProfile(): CandidateProfile {
	return CandidateProfileSchema.parse({
		personal: {
			firstName: "Ada",
			lastName: "Lovelace",
			fullName: "Ada Lovelace",
			email: "ada@example.com",
			phone: "+1-555-0100",
			location: "San Francisco, CA",
			city: "San Francisco",
			state: "CA",
			country: "United States",
		},
		workAuthorization: {
			authorizedInUS: true,
			requiresSponsorship: false,
			remotePreference: "remote",
		},
	});
}

describe("SmartRecruiters OneClick open Shadow DOM end-to-end", () => {
	function buildSmartRecruitersShadowDoc() {
		const url = "https://jobs.smartrecruiters.com/oneclick-ui/company/Acme/publication/abc-123";
		const win = new Window({ url });
		win.document.write(`
			<html>
				<head>
					<style>.d-none { display: none; }</style>
				</head>
				<body>
					<h1 class="job-title">Staff Frontend Engineer</h1>
					<oc-application-form id="sr-app"></oc-application-form>
					<div class="d-none"><oc-application-form id="sr-hidden-step"></oc-application-form></div>
				</body>
			</html>
		`);
		win.document.close();

		const doc = win.document as unknown as Document;
		const appHost = doc.getElementById("sr-app") as HTMLElement;
		const appShadow = appHost.attachShadow({ mode: "open" });
		appShadow.innerHTML = `
			<div class="sr-step">
				<h2>Personal Information</h2>
				<spl-input data-testid="first-name-host" label="First Name"></spl-input>
				<spl-input data-testid="email-host"></spl-input>
				<spl-input data-testid="custom-q-host"></spl-input>
			</div>
		`;

		const firstHost = appShadow.querySelector('[data-testid="first-name-host"]') as HTMLElement;
		const firstShadow = firstHost.attachShadow({ mode: "open" });
		firstShadow.innerHTML = `<input id="sr-first" name="firstName" type="text" required />`;

		const emailHost = appShadow.querySelector('[data-testid="email-host"]') as HTMLElement;
		const emailShadow = emailHost.attachShadow({ mode: "open" });
		emailShadow.innerHTML = `
			<label for="sr-email">Email Address *</label>
			<input id="sr-email" name="email" type="email" required />
		`;

		const customHost = appShadow.querySelector('[data-testid="custom-q-host"]') as HTMLElement;
		const customShadow = customHost.attachShadow({ mode: "open" });
		customShadow.innerHTML = `
			<label for="sr-why">Preferred Start Month</label>
			<input id="sr-why" name="preferred_start_month" type="text" />
		`;

		// Hidden step inside .d-none ancestor should be excluded
		const hiddenHost = doc.getElementById("sr-hidden-step") as HTMLElement;
		const hiddenShadow = hiddenHost.attachShadow({ mode: "open" });
		hiddenShadow.innerHTML = `<label for="sr-hidden">Hidden Field</label><input id="sr-hidden" name="hiddenField" type="text" />`;

		return {
			win,
			doc,
			url,
			appShadow,
			firstShadow,
			emailShadow,
			customShadow,
			firstInput: firstShadow.querySelector("#sr-first") as HTMLInputElement,
			emailInput: emailShadow.querySelector("#sr-email") as HTMLInputElement,
			customInput: customShadow.querySelector("#sr-why") as HTMLInputElement,
		};
	}

	test("distills, selects, fills, highlights, tracks auto-save, watches mutations, and undoes inside nested open Shadow DOM", async () => {
		const { doc, url, firstShadow, emailShadow, firstInput, emailInput, customInput, appShadow } =
			buildSmartRecruitersShadowDoc();

		const summary = distillDom(doc, url);
		expect(summary.atsPlatform).toBe("smartrecruiters");
		expect(summary.fieldCount).toBe(3);

		const firstField = summary.fields.find((f) => f.id === "sr-first");
		const emailField = summary.fields.find((f) => f.id === "sr-email");
		const customField = summary.fields.find((f) => f.id === "sr-why");
		expect(firstField?.label).toBe("First Name");
		expect(emailField?.label).toBe("Email Address *");
		expect(customField?.label).toBe("Preferred Start Month");

		// Selectors are plain >>>-delimited strings resolving back to the exact shadow elements
		expect(firstField?.selector).toContain(" >>> ");
		expect(buildUniqueSelector(firstInput, doc)).toBe(firstField?.selector ?? "");
		expect(queryDeepSelector(doc, firstField?.selector ?? "")).toBe(firstInput);
		expect(queryDeepSelector(doc, emailField?.selector ?? "")).toBe(emailInput);

		// Hidden .d-none shadow input was excluded
		expect(summary.fields.some((f) => f.id === "sr-hidden")).toBe(false);

		// Fill form across open Shadow DOM
		const fillResult = await fillForm(doc, url, {
			profile: makeProfile(),
			delayRangeMs: [0, 0],
			applyHighlights: true,
			scrollToFirstMissing: false,
		});
		expect(fillResult.filledCount).toBe(2);
		expect(firstInput.value).toBe("Ada");
		expect(emailInput.value).toBe("ada@example.com");

		// Highlights inject styles into both document and touched open ShadowRoots
		expect(doc.getElementById(FIELD_HIGHLIGHT_STYLE_ID)).not.toBeNull();
		expect(firstShadow.querySelector(`#${FIELD_HIGHLIGHT_STYLE_ID}`)).not.toBeNull();
		expect(emailShadow.querySelector(`#${FIELD_HIGHLIGHT_STYLE_ID}`)).not.toBeNull();
		expect(firstInput.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("filled");
		expect(emailInput.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBe("filled");

		// Clear highlights removes styles and attributes from both document and ShadowRoots
		clearFieldHighlights(doc);
		expect(doc.getElementById(FIELD_HIGHLIGHT_STYLE_ID)).toBeNull();
		expect(firstShadow.querySelector(`#${FIELD_HIGHLIGHT_STYLE_ID}`)).toBeNull();
		expect(firstInput.getAttribute(FIELD_HIGHLIGHT_ATTR)).toBeNull();

		// Re-apply highlights directly via applyFieldHighlights
		applyFieldHighlights(doc, {
			filledSelectors: [firstField?.selector ?? ""],
			missingSelectors: [],
		});
		expect(firstShadow.querySelector(`#${FIELD_HIGHLIGHT_STYLE_ID}`)).not.toBeNull();

		// Auto-save tracker reads live values across Shadow DOM
		const tracker = createSessionAnswerTracker();
		customInput.value = "June 2026";
		if (customField) {
			tracker.recordEdit(customField, "May 2026", { element: customInput });
		}
		const drained = tracker.drainEligibleItems(doc, "Acme");
		expect(drained).toHaveLength(1);
		expect(drained[0]?.answerValue).toBe("June 2026");

		// Undo restores shadow inputs
		const undoResult = undoFillRun(doc, fillResult.undoSnapshots);
		expect(undoResult.restoredCount).toBe(2);
		expect(firstInput.value).toBe("");
		expect(emailInput.value).toBe("");

		// MutationWatcher & computeFormStepSignature detect Shadow DOM controls and changes
		const initialStep = computeFormStepSignature(doc.body);
		expect(initialStep.fieldCount).toBe(3);
		expect(initialStep.stepHeader).toBe("Personal Information");

		let observedChange = false;
		const watcher = createMutationWatcher(
			doc.body,
			(evt) => {
				if (evt.fieldCount === 4) observedChange = true;
			},
			10,
		);
		const extraInput = doc.createElement("input");
		extraInput.id = "sr-extra";
		extraInput.name = "extraField";
		appShadow.querySelector(".sr-step")?.appendChild(extraInput);
		await new Promise((r) => setTimeout(r, 40));
		watcher.disconnect();
		expect(observedChange).toBe(true);
	});
});

describe("Non-Workday button[aria-haspopup='listbox'] combobox support", () => {
	test("classifies button[aria-haspopup='listbox'] as combobox on Greenhouse, Ashby, Workday, and generic pages", () => {
		const pages = [
			{ url: "https://boards.greenhouse.io/acme/jobs/101", expectedPlatform: "greenhouse" },
			{ url: "https://jobs.ashbyhq.com/acme/job-101/application", expectedPlatform: "ashby" },
			{
				url: "https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Engineer/apply",
				expectedPlatform: "workday",
			},
			{ url: "https://careers.example.com/apply", expectedPlatform: "custom" },
		] as const;

		for (const { url, expectedPlatform } of pages) {
			const win = new Window({ url });
			win.document.write(`
				<html><body>
					<form>
						<label id="country-lbl">Country</label>
						<button id="country-btn" type="button" aria-haspopup="listbox" aria-labelledby="country-lbl">Select...</button>
					</form>
				</body></html>
			`);
			win.document.close();
			const summary = distillDom(win.document as unknown as Document, url);
			expect(summary.atsPlatform).toBe(expectedPlatform);
			const field = summary.fields.find((f) => f.id === "country-btn");
			expect(field).toBeDefined();
			expect(field?.kind).toBe("combobox");
			expect(field?.normalizedLabel).toBe("country");
		}
	});

	test("fills and reads back a generic button[aria-haspopup='listbox'] combobox", async () => {
		const url = "https://careers.example.com/apply";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<label id="country-lbl">Country</label>
					<button id="country-btn" type="button" aria-haspopup="listbox" aria-expanded="false" aria-labelledby="country-lbl" aria-controls="country-list">Select...</button>
				</form>
			</body></html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;
		const btn = doc.getElementById("country-btn") as HTMLButtonElement;

		btn.addEventListener("click", () => {
			if (doc.getElementById("country-list")) return;
			btn.setAttribute("aria-expanded", "true");
			const list = doc.createElement("div");
			list.id = "country-list";
			list.setAttribute("role", "listbox");
			for (const name of ["Canada", "United States", "United Kingdom"]) {
				const opt = doc.createElement("div");
				opt.setAttribute("role", "option");
				opt.textContent = name;
				opt.addEventListener("click", () => {
					btn.textContent = name;
					btn.setAttribute("aria-expanded", "false");
					list.remove();
				});
				list.appendChild(opt);
			}
			doc.body.appendChild(list);
		});

		const result = await fillForm(doc, url, {
			profile: makeProfile(),
			delayRangeMs: [0, 0],
			comboboxTimeoutMs: 500,
			applyHighlights: false,
			scrollToFirstMissing: false,
		});

		expect(result.filledCount).toBe(1);
		expect(readComboboxValue(btn)).toBe("United States");
	});
});

describe("ARIA role='radiogroup' fill, single-field fill, and undo", () => {
	function buildAriaRadioGroupDoc(initialChecked?: "Yes" | "No") {
		const url = "https://careers.example.com/apply";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<div class="field">
						<span id="auth-lbl">Are you legally authorized to work in the United States?</span>
						<div id="auth-group" role="radiogroup" aria-labelledby="auth-lbl" aria-required="true">
							<div id="opt-yes" role="radio" aria-checked="${initialChecked === "Yes" ? "true" : "false"}">Yes</div>
							<div id="opt-no" role="radio" aria-checked="${initialChecked === "No" ? "true" : "false"}">No</div>
						</div>
					</div>
				</form>
			</body></html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;
		const group = doc.getElementById("auth-group") as HTMLElement;
		const radios = Array.from(group.querySelectorAll<HTMLElement>('[role="radio"]'));
		for (const r of radios) {
			r.addEventListener("click", () => {
				for (const other of radios) {
					other.setAttribute("aria-checked", other === r ? "true" : "false");
				}
			});
		}
		return {
			doc,
			url,
			group,
			optYes: doc.getElementById("opt-yes") as HTMLElement,
			optNo: doc.getElementById("opt-no") as HTMLElement,
		};
	}

	test("fillForm fills ARIA radiogroup without name attribute and undoFillRun clears unchecked initial state", async () => {
		const { doc, url, optYes, optNo } = buildAriaRadioGroupDoc();

		const summary = distillDom(doc, url);
		expect(summary.fieldCount).toBe(1);
		expect(summary.fields[0]?.kind).toBe("radio");
		expect(summary.fields[0]?.name).toBe("");
		expect(summary.fields[0]?.options).toEqual(["Yes", "No"]);

		const result = await fillForm(doc, url, {
			profile: makeProfile(),
			delayRangeMs: [0, 0],
			applyHighlights: false,
			scrollToFirstMissing: false,
		});
		expect(result.filledCount).toBe(1);
		expect(optYes.getAttribute("aria-checked")).toBe("true");
		expect(optNo.getAttribute("aria-checked")).toBe("false");

		const undo = undoFillRun(doc, result.undoSnapshots);
		expect(undo.restoredCount).toBe(1);
		expect(optYes.getAttribute("aria-checked")).toBe("false");
		expect(optNo.getAttribute("aria-checked")).toBe("false");
	});

	test("captureFieldSnapshot + undoFillRun restores previously checked ARIA radio option", () => {
		const { doc, url, group, optYes, optNo } = buildAriaRadioGroupDoc("No");
		const summary = distillDom(doc, url);
		const field = summary.fields[0];
		expect(field).toBeDefined();
		if (!field) return;

		const snapshot = captureFieldSnapshot(doc, field, group);
		expect(snapshot.undoable).toBe(true);
		expect(snapshot.previousAriaRadioId).toBe("opt-no");

		const applied = selectRadioOption(doc, "", "Yes", group);
		expect(applied).toBe("Yes");
		expect(optYes.getAttribute("aria-checked")).toBe("true");
		expect(optNo.getAttribute("aria-checked")).toBe("false");

		const undo = undoFillRun(doc, [snapshot]);
		expect(undo.restoredCount).toBe(1);
		expect(optYes.getAttribute("aria-checked")).toBe("false");
		expect(optNo.getAttribute("aria-checked")).toBe("true");
	});
});

describe("Ashby Yes/No hidden backing checkbox & CSS-hidden ancestors", () => {
	test("detects and fills Ashby Yes/No group with display:none backing checkbox while excluding .d-none ancestors", async () => {
		const url = "https://jobs.ashbyhq.com/acme/job-99/application";
		const win = new Window({ url });
		win.document.write(`
			<html>
				<head>
					<style>.d-none { display: none; }</style>
				</head>
				<body>
					<form>
						<div class="ashby-application-form-field-entry">
							<label>Are you legally authorized to work in the US?</label>
							<div class="ashby-application-form-input-yesno">
								<input id="ashby-auth" type="checkbox" style="display: none" />
								<button type="button" data-option="yes" aria-pressed="false">Yes</button>
								<button type="button" data-option="no" aria-pressed="false">No</button>
							</div>
						</div>
						<div class="d-none">
							<div class="ashby-application-form-field-entry">
								<label>Hidden Step Question</label>
								<div class="ashby-application-form-input-yesno">
									<input id="ashby-hidden" type="checkbox" style="display: none" />
									<button type="button" data-option="yes" aria-pressed="false">Yes</button>
									<button type="button" data-option="no" aria-pressed="false">No</button>
								</div>
							</div>
						</div>
					</form>
				</body>
			</html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;

		const yesBtn = doc.querySelector(
			'#ashby-auth ~ button[data-option="yes"]',
		) as HTMLButtonElement;
		const noBtn = doc.querySelector('#ashby-auth ~ button[data-option="no"]') as HTMLButtonElement;
		yesBtn.addEventListener("click", () => {
			yesBtn.setAttribute("aria-pressed", "true");
			noBtn.setAttribute("aria-pressed", "false");
		});
		noBtn.addEventListener("click", () => {
			noBtn.setAttribute("aria-pressed", "true");
			yesBtn.setAttribute("aria-pressed", "false");
		});

		const summary = distillDom(doc, url);
		expect(summary.fields.map((f) => f.id)).toEqual(["ashby-auth"]);

		const result = await fillForm(doc, url, {
			profile: makeProfile(),
			delayRangeMs: [0, 0],
			applyHighlights: false,
			scrollToFirstMissing: false,
		});
		expect(result.filledCount).toBe(1);
		expect(yesBtn.getAttribute("aria-pressed")).toBe("true");
	});
});

describe("Ant Design .ant-form-item labels and .ant-select-* comboboxes", () => {
	test("resolves .ant-form-item-label text, excludes .d-none steps, and fills/reads .ant-select-* comboboxes", async () => {
		const url = "https://careers.example.com/apply";
		const win = new Window({ url });
		win.document.write(`
			<html>
				<head>
					<style>.d-none { display: none; }</style>
				</head>
				<body>
					<form>
						<div class="ant-form-item">
							<div class="ant-form-item-label"><label>Preferred Work Mode</label></div>
							<div class="ant-form-item-control">
								<div class="ant-select">
									<div class="ant-select-selector">
										<span class="ant-select-selection-search">
											<input id="work_mode_raw" name="wm_01" role="combobox" aria-expanded="false" />
										</span>
										<span class="ant-select-selection-placeholder">Select...</span>
									</div>
								</div>
							</div>
						</div>
						<div class="ant-form-item">
							<div class="ant-form-item-label"><label>Email Address</label></div>
							<div class="ant-form-item-control">
								<input id="raw_email_id" name="raw_email_name" type="email" />
							</div>
						</div>
						<div class="d-none">
							<div class="ant-form-item">
								<div class="ant-form-item-label"><label>Hidden Step Input</label></div>
								<div class="ant-form-item-control">
									<input id="hidden_ant_input" name="hidden_ant" type="text" />
								</div>
							</div>
						</div>
					</form>
				</body>
			</html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;

		const selectorEl = doc.querySelector(".ant-select-selector") as HTMLElement;
		const comboInput = doc.getElementById("work_mode_raw") as HTMLInputElement;

		selectorEl.addEventListener("click", () => {
			if (doc.querySelector(".ant-select-dropdown")) return;
			comboInput.setAttribute("aria-expanded", "true");
			const dropdown = doc.createElement("div");
			dropdown.className = "ant-select-dropdown";
			for (const optText of ["Onsite", "Hybrid", "Remote"]) {
				const opt = doc.createElement("div");
				opt.className = "ant-select-item ant-select-item-option";
				opt.textContent = optText;
				opt.addEventListener("click", () => {
					selectorEl.querySelector(".ant-select-selection-placeholder")?.remove();
					let item = selectorEl.querySelector(".ant-select-selection-item");
					if (!item) {
						item = doc.createElement("span");
						item.className = "ant-select-selection-item";
						selectorEl.appendChild(item);
					}
					item.textContent = optText;
					comboInput.setAttribute("aria-expanded", "false");
					dropdown.remove();
				});
				dropdown.appendChild(opt);
			}
			doc.body.appendChild(dropdown);
		});

		const summary = distillDom(doc, url);
		expect(summary.fields.map((f) => ({ id: f.id, label: f.label, kind: f.kind }))).toEqual([
			{ id: "work_mode_raw", label: "Preferred Work Mode", kind: "combobox" },
			{ id: "raw_email_id", label: "Email Address", kind: "email" },
		]);

		const comboRes = await fillCombobox(comboInput, "Remote", { timeoutMs: 500 });
		expect(comboRes.status).toBe("filled");
		expect(comboRes.matchedText).toBe("Remote");
		expect(readComboboxValue(comboInput)).toBe("Remote");

		const dictionary: DictionaryEntry[] = [
			{
				id: "dict-1",
				normalizedLabel: "preferred work mode",
				keywords: ["work", "mode"],
				answerValue: "Remote",
				fieldType: "combobox",
				usageCount: 0,
				createdAt: new Date().toISOString(),
				updatedAt: new Date().toISOString(),
			},
		];
		const fillRes = await fillForm(doc, url, {
			profile: makeProfile(),
			dictionary,
			delayRangeMs: [0, 0],
			applyHighlights: false,
			scrollToFirstMissing: false,
		});
		expect(fillRes.filledCount).toBe(1); // email filled; work mode already filled and skipped
		expect((doc.getElementById("raw_email_id") as HTMLInputElement).value).toBe("ada@example.com");
	});
});

describe("content.ts FILL_SINGLE_FIELD and READ_FIELD_VALUE on ARIA radiogroup and Shadow DOM", () => {
	test("fills and reads ARIA radiogroup and open Shadow DOM input via runtime messages", async () => {
		const url = "https://jobs.smartrecruiters.com/oneclick-ui/company/Acme/publication/xyz-789";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<oc-application-form id="sr-host"></oc-application-form>
				<div id="auth-rg" role="radiogroup" aria-label="Work Authorization">
					<div id="rg-yes" role="radio" aria-checked="false">Yes</div>
					<div id="rg-no" role="radio" aria-checked="false">No</div>
				</div>
			</body></html>
		`);
		win.document.close();
		const doc = win.document as unknown as Document;

		const srHost = doc.getElementById("sr-host") as HTMLElement;
		const srShadow = srHost.attachShadow({ mode: "open" });
		srShadow.innerHTML = `<label for="shadow-name">First Name</label><input id="shadow-name" name="firstName" type="text" />`;
		const shadowInput = srShadow.querySelector("#shadow-name") as HTMLInputElement;

		const rgRadios = Array.from(doc.querySelectorAll<HTMLElement>('#auth-rg [role="radio"]'));
		for (const r of rgRadios) {
			r.addEventListener("click", () => {
				for (const other of rgRadios) {
					other.setAttribute("aria-checked", other === r ? "true" : "false");
				}
			});
		}

		const prevGlobals = {
			window: globalThis.window,
			document: globalThis.document,
			HTMLElement: globalThis.HTMLElement,
			HTMLInputElement: globalThis.HTMLInputElement,
			HTMLSelectElement: globalThis.HTMLSelectElement,
			HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
			Element: globalThis.Element,
			Event: globalThis.Event,
			chrome: (globalThis as unknown as { chrome?: unknown }).chrome,
		};

		type MsgListener = (
			msg: unknown,
			sender: unknown,
			sendResponse: (res: unknown) => void,
		) => boolean | undefined;
		let messageListener: MsgListener | null = null;

		try {
			await localStore.setSettings(ExtensionSettingsSchema.parse({ showOverlay: false }));
			Object.assign(globalThis, {
				window: win,
				document: doc,
				HTMLElement: win.HTMLElement,
				HTMLInputElement: win.HTMLInputElement,
				HTMLSelectElement: win.HTMLSelectElement,
				HTMLTextAreaElement: win.HTMLTextAreaElement,
				Element: win.Element,
				Event: win.Event,
				chrome: {
					runtime: {
						id: "test-ext-id",
						sendMessage: async () => ({ ok: true }),
						onMessage: {
							addListener: (fn: MsgListener) => {
								messageListener = fn;
							},
						},
					},
					storage: {
						onChanged: {
							addListener: () => undefined,
						},
					},
				},
			});

			await localStore.setSettings(ExtensionSettingsSchema.parse({ showOverlay: false }));
			const { initContentScript } = await import("../../src/entrypoints/content");
			initContentScript();
			expect(messageListener).not.toBeNull();

			const dispatchMsg = (msg: unknown) =>
				new Promise<unknown>((resolve) => {
					messageListener?.(msg, {}, resolve);
				});

			// 1. Fill ARIA radiogroup via FILL_SINGLE_FIELD
			const radioFillRes = (await dispatchMsg({
				type: "FILL_SINGLE_FIELD",
				selector: "#auth-rg",
				value: "Yes",
			})) as { ok: boolean };
			expect(radioFillRes.ok).toBe(true);
			expect(doc.getElementById("rg-yes")?.getAttribute("aria-checked")).toBe("true");

			// 2. Read ARIA radiogroup via READ_FIELD_VALUE
			const radioReadRes = (await dispatchMsg({
				type: "READ_FIELD_VALUE",
				selector: "#auth-rg",
			})) as { ok: boolean; value: string };
			expect(radioReadRes).toEqual({ ok: true, value: "Yes" });

			// 3. Fill open Shadow DOM input via >>> selector
			const shadowSelector = buildUniqueSelector(shadowInput, doc);
			expect(shadowSelector).toContain(" >>> ");
			const shadowFillRes = (await dispatchMsg({
				type: "FILL_SINGLE_FIELD",
				selector: shadowSelector,
				value: "Grace",
			})) as { ok: boolean };
			expect(shadowFillRes.ok).toBe(true);
			expect(shadowInput.value).toBe("Grace");

			// 4. Read open Shadow DOM input via READ_FIELD_VALUE
			const shadowReadRes = (await dispatchMsg({
				type: "READ_FIELD_VALUE",
				selector: shadowSelector,
			})) as { ok: boolean; value: string };
			expect(shadowReadRes).toEqual({ ok: true, value: "Grace" });

			win.dispatchEvent(new win.Event("pagehide"));
			await new Promise((r) => setTimeout(r, 25));
		} finally {
			for (const [key, value] of Object.entries(prevGlobals)) {
				if (value === undefined) {
					delete (globalThis as Record<string, unknown>)[key];
				} else {
					(globalThis as Record<string, unknown>)[key] = value;
				}
			}
			await localStore.clear();
		}
	});
});

describe("ARIA 1.1 composite combobox deduplication", () => {
	test("distillDom skips nested text input inside [role='combobox'] and fillForm commits option without overwriting", async () => {
		const url = "https://careers.example.com/apply";
		const win = new Window({ url });
		win.document.write(`
			<html><body>
				<form>
					<div class="field">
						<label id="country-label" for="composite-country-input">Country</label>
						<div id="composite-country" role="combobox" aria-expanded="false" aria-haspopup="listbox" aria-labelledby="country-label" aria-owns="composite-country-lb">
							<input id="composite-country-input" type="text" aria-autocomplete="list" aria-controls="composite-country-lb" />
						</div>
						<div id="composite-country-lb" role="listbox" style="display: none;">
							<div role="option" id="comp-opt-ca" data-value="CA">Canada</div>
							<div role="option" id="comp-opt-us" data-value="US">United States of America</div>
						</div>
					</div>
				</form>
			</body></html>
		`);
		win.document.close();

		const doc = win.document as unknown as Document;
		const summary = distillDom(doc, url);

		// Only the composite [role="combobox"] container is emitted — not the nested text input
		expect(summary.fieldCount).toBe(1);
		expect(summary.fields[0]?.id).toBe("composite-country");
		expect(summary.fields[0]?.kind).toBe("combobox");
		expect(summary.fields[0]?.normalizedLabel).toBe("country");

		const wrapper = doc.getElementById("composite-country") as HTMLElement;
		const innerInput = doc.getElementById("composite-country-input") as HTMLInputElement;
		const listbox = doc.getElementById("composite-country-lb") as HTMLElement;
		const usOpt = doc.getElementById("comp-opt-us") as HTMLElement;

		wrapper.addEventListener("click", () => {
			wrapper.setAttribute("aria-expanded", "true");
			listbox.style.display = "block";
		});
		usOpt.addEventListener("click", () => {
			innerInput.value = "United States of America";
			usOpt.setAttribute("aria-selected", "true");
			wrapper.setAttribute("aria-expanded", "false");
			listbox.style.display = "none";
		});

		const fillResult = await fillForm(doc, url, {
			profile: makeProfile(),
			delayRangeMs: [0, 0],
			applyHighlights: false,
			scrollToFirstMissing: false,
		});

		expect(fillResult.filledCount).toBe(1);
		expect(innerInput.value).toBe("United States of America");
		expect(readComboboxValue(wrapper)).toBe("United States of America");
		await win.close();
	});
});

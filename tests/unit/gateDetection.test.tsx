import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { distillDom } from "../../src/core/engine/domDistiller";
import {
	type FillCompleteMessage,
	FillCompleteMessageSchema,
	type PipoMessage,
} from "../../src/core/messaging/protocol";
import {
	CandidateProfileSchema,
	type DetectedField,
	DetectedFieldSchema,
	DictionaryStoreSchema,
	ExtensionSettingsSchema,
	type FrameScanSummary,
	FrameScanSummarySchema,
	HistoryStoreSchema,
} from "../../src/core/schema";
import { localStore } from "../../src/core/storage";
import { SidePanelApp, buildFillCompleteToast } from "../../src/entrypoints/sidepanel/SidePanelApp";

type RuntimeMessageListener = (
	message: PipoMessage,
	sender?: chrome.runtime.MessageSender,
	sendResponse?: (response?: unknown) => void,
) => unknown;

function makeField(overrides: Partial<DetectedField> = {}): DetectedField {
	return DetectedFieldSchema.parse({
		fieldId: "f-0-1",
		frameId: 0,
		label: "Resume",
		name: "resume",
		id: "resume",
		kind: "file",
		required: true,
		filled: false,
		selector: "#resume",
		...overrides,
	});
}

function makeSummary(overrides: Partial<FrameScanSummary> = {}): FrameScanSummary {
	return FrameScanSummarySchema.parse({
		frameId: 0,
		url: "https://boards.greenhouse.io/stripe/jobs/123",
		atsPlatform: "greenhouse",
		company: "Stripe",
		role: "Senior Product Engineer",
		jobKey: "greenhouse:stripe/123",
		fieldCount: 1,
		requiredCount: 1,
		hasFileInput: true,
		hasCaptcha: false,
		hasLoginWall: false,
		gateReasons: [],
		fields: [makeField()],
		...overrides,
	});
}

function findButtonByText(container: HTMLElement, text: string): HTMLButtonElement {
	const buttons = Array.from(container.querySelectorAll("button"));
	const button = buttons.find((el) => el.textContent?.trim() === text);
	if (!button) {
		const available = buttons.map((b) => b.textContent?.trim()).join(", ");
		throw new Error(`Button "${text}" not found. Available: ${available}`);
	}
	return button;
}

async function flushMicrotasks() {
	await act(async () => {
		await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

describe("distillDom split gate detection (hasCaptcha, hasLoginWall, gateReasons)", () => {
	it("sets hasCaptcha: true and hasLoginWall: false for reCAPTCHA", () => {
		const win = new Window({ url: "https://boards.greenhouse.io/stripe/jobs/123" });
		win.document.write(`
			<html><body>
				<form>
					<input type="text" name="first_name" />
					<div class="g-recaptcha" data-sitekey="site-key"></div>
				</form>
			</body></html>
		`);
		const summary = distillDom(
			win.document as unknown as Document,
			"https://boards.greenhouse.io/stripe/jobs/123",
		);
		expect(summary.hasCaptcha).toBe(true);
		expect(summary.hasLoginWall).toBe(false);
		expect(summary.gateReasons).toEqual(["recaptcha"]);
	});

	it("sets hasCaptcha: true and hasLoginWall: false for hCaptcha", () => {
		const win = new Window({ url: "https://jobs.lever.co/acme/123/apply" });
		win.document.write(`
			<html><body>
				<form>
					<input type="text" name="name" />
					<div class="h-captcha" data-sitekey="site-key"></div>
				</form>
			</body></html>
		`);
		const summary = distillDom(
			win.document as unknown as Document,
			"https://jobs.lever.co/acme/123/apply",
		);
		expect(summary.hasCaptcha).toBe(true);
		expect(summary.hasLoginWall).toBe(false);
		expect(summary.gateReasons).toEqual(["hcaptcha"]);
	});

	it("sets hasCaptcha: true and hasLoginWall: false for Cloudflare Turnstile", () => {
		const win = new Window({ url: "https://example.com/apply" });
		win.document.write(`
			<html><body>
				<form>
					<input type="text" name="name" />
					<div class="cf-turnstile" data-sitekey="abc"></div>
				</form>
			</body></html>
		`);
		const summary = distillDom(win.document as unknown as Document, "https://example.com/apply");
		expect(summary.hasCaptcha).toBe(true);
		expect(summary.hasLoginWall).toBe(false);
		expect(summary.gateReasons).toEqual(["turnstile"]);
	});

	it("sets hasLoginWall: true and hasCaptcha: false on a password login page without a file input", () => {
		const win = new Window({ url: "https://acme.wd5.myworkdayjobs.com/login" });
		win.document.write(`
			<html><body>
				<h1>Sign In</h1>
				<form>
					<label for="email">Email Address</label>
					<input id="email" type="email" name="email" />
					<label for="password">Password</label>
					<input id="password" type="password" name="password" />
					<button type="submit">Sign In</button>
				</form>
			</body></html>
		`);
		const summary = distillDom(
			win.document as unknown as Document,
			"https://acme.wd5.myworkdayjobs.com/login",
		);
		expect(summary.hasLoginWall).toBe(true);
		expect(summary.hasCaptcha).toBe(false);
		expect(summary.gateReasons).toEqual(["login_wall"]);
	});

	it("preserves both hasCaptcha and hasLoginWall when both gates appear together", () => {
		const win = new Window({ url: "https://acme.wd5.myworkdayjobs.com/login" });
		win.document.write(`
			<html><body>
				<h1>Log In</h1>
				<form>
					<input type="email" name="email" />
					<input type="password" name="password" />
					<div class="g-recaptcha" data-sitekey="abc"></div>
				</form>
			</body></html>
		`);
		const summary = distillDom(
			win.document as unknown as Document,
			"https://acme.wd5.myworkdayjobs.com/login",
		);
		expect(summary.hasCaptcha).toBe(true);
		expect(summary.hasLoginWall).toBe(true);
		expect(summary.gateReasons).toEqual(["recaptcha", "login_wall"]);
	});

	it("sets both gate flags false and empty gateReasons on an ungated form", () => {
		const win = new Window({ url: "https://boards.greenhouse.io/stripe/jobs/123" });
		win.document.write(`
			<html><body>
				<form>
					<input type="text" name="first_name" />
					<input type="file" name="resume" />
				</form>
			</body></html>
		`);
		const summary = distillDom(
			win.document as unknown as Document,
			"https://boards.greenhouse.io/stripe/jobs/123",
		);
		expect(summary.hasCaptcha).toBe(false);
		expect(summary.hasLoginWall).toBe(false);
		expect(summary.gateSeverity).toBe("none");
		expect(summary.gateReasons).toEqual([]);
	});

	it("classifies invisible reCAPTCHA and .grecaptcha-badge as advisory without blocking", () => {
		const win = new Window({ url: "https://boards.greenhouse.io/stripe/jobs/123" });
		win.document.write(`
			<html><body>
				<form>
					<input type="text" name="first_name" />
					<input type="email" name="email" />
					<div class="g-recaptcha" data-sitekey="site-key" data-size="invisible"></div>
					<div class="grecaptcha-badge"><iframe src="https://www.google.com/recaptcha/api2/anchor?size=invisible"></iframe></div>
				</form>
			</body></html>
		`);
		const summary = distillDom(
			win.document as unknown as Document,
			"https://boards.greenhouse.io/stripe/jobs/123",
		);
		expect(summary.hasCaptcha).toBe(false);
		expect(summary.hasLoginWall).toBe(false);
		expect(summary.gateSeverity).toBe("advisory");
		expect(summary.gateReasons).toEqual(["recaptcha_invisible"]);
	});

	it("classifies hidden cf-turnstile-response token input as advisory without blocking", () => {
		const win = new Window({ url: "https://jobs.lever.co/stripe/123/apply" });
		win.document.write(`
			<html><body>
				<form>
					<input type="text" name="name" />
					<input type="email" name="email" />
					<input type="hidden" name="cf-turnstile-response" value="" />
				</form>
			</body></html>
		`);
		const summary = distillDom(
			win.document as unknown as Document,
			"https://jobs.lever.co/stripe/123/apply",
		);
		expect(summary.hasCaptcha).toBe(false);
		expect(summary.hasLoginWall).toBe(false);
		expect(summary.gateSeverity).toBe("advisory");
		expect(summary.gateReasons).toEqual(["turnstile_invisible"]);
	});

	it("ignores hidden login modals containing password inputs on valid job forms", () => {
		const win = new Window({ url: "https://jobs.ashbyhq.com/stripe/123/application" });
		win.document.write(`
			<html><body>
				<form id="application-form">
					<label for="first_name">First Name</label>
					<input id="first_name" type="text" name="first_name" />
					<label for="email">Email</label>
					<input id="email" type="email" name="email" />
				</form>
				<div id="login-modal" style="display: none">
					<h2>Sign In</h2>
					<input type="email" name="login_email" />
					<input type="password" name="login_password" />
				</div>
			</body></html>
		`);
		const summary = distillDom(
			win.document as unknown as Document,
			"https://jobs.ashbyhq.com/stripe/123/application",
		);
		expect(summary.hasCaptcha).toBe(false);
		expect(summary.hasLoginWall).toBe(false);
		expect(summary.gateSeverity).toBe("none");
		expect(summary.gateReasons).toEqual([]);
	});

	it("detects visible passwordless email-OTP and SSO-only login walls when no application fields exist", () => {
		const otpWin = new Window({ url: "https://company.wd5.myworkdayjobs.com/verify" });
		otpWin.document.write(`
			<html><body>
				<h1>Sign in to continue</h1>
				<p>Enter your email to receive a one-time verification code.</p>
				<form>
					<label for="email">Email</label>
					<input id="email" type="email" name="email" />
					<button type="submit">Send verification code</button>
				</form>
			</body></html>
		`);
		const otpSummary = distillDom(
			otpWin.document as unknown as Document,
			"https://company.wd5.myworkdayjobs.com/verify",
		);
		expect(otpSummary.hasLoginWall).toBe(true);
		expect(otpSummary.hasCaptcha).toBe(false);
		expect(otpSummary.gateSeverity).toBe("blocking");
		expect(otpSummary.gateReasons).toEqual(["passwordless_login_wall"]);

		const ssoWin = new Window({ url: "https://company.wd5.myworkdayjobs.com/sso" });
		ssoWin.document.write(`
			<html><body>
				<h1>Sign In</h1>
				<button type="button">Sign in with Google</button>
				<button type="button">Continue with LinkedIn</button>
			</body></html>
		`);
		const ssoSummary = distillDom(
			ssoWin.document as unknown as Document,
			"https://company.wd5.myworkdayjobs.com/sso",
		);
		expect(ssoSummary.hasLoginWall).toBe(true);
		expect(ssoSummary.hasCaptcha).toBe(false);
		expect(ssoSummary.gateSeverity).toBe("blocking");
		expect(ssoSummary.gateReasons).toEqual(["passwordless_login_wall"]);
	});

	it("skips full-body gate text walks on standard ATS forms with visible fields or file inputs and short-circuits OTP inputs", () => {
		const formWin = new Window({ url: "https://boards.greenhouse.io/acme/jobs/123" });
		formWin.document.write(`
			<html>
				<head><style>body { color: #111; }</style></head>
				<body>
					<section id="non-form-copy">
						${Array.from({ length: 40 }, (_, i) => `<p class="jd-line">Job description paragraph ${i}</p>`).join("")}
					</section>
					<form id="application-form">
						<label for="first_name">First Name</label>
						<input id="first_name" name="first_name" type="text" />
						<label for="resume">Resume</label>
						<input id="resume" name="resume" type="file" />
					</form>
				</body>
			</html>
		`);

		const queriedElements = new Set<Element>();
		const origFormStyle = formWin.getComputedStyle.bind(formWin);
		formWin.getComputedStyle = ((el: Element, pseudo?: string | null) => {
			if (!pseudo) queriedElements.add(el);
			return origFormStyle(el as unknown as Parameters<typeof origFormStyle>[0]);
		}) as unknown as typeof formWin.getComputedStyle;

		const formSummary = distillDom(
			formWin.document as unknown as Document,
			"https://boards.greenhouse.io/acme/jobs/123",
		);
		expect(formSummary.hasLoginWall).toBe(false);
		expect(formSummary.fieldCount).toBe(2);
		// None of the 40 unrelated JD paragraphs should be style-queried by extractVisibleGateText
		for (const p of Array.from(formWin.document.querySelectorAll("p.jd-line"))) {
			expect(queriedElements.has(p as unknown as Element)).toBe(false);
		}

		// Passwordless OTP input short-circuits before walking body copy for gate text
		const otpWin = new Window({ url: "https://company.wd5.myworkdayjobs.com/verify" });
		otpWin.document.write(`
			<html>
				<head><style>body { color: #111; }</style></head>
				<body>
					<section id="filler">
						${Array.from({ length: 30 }, (_, i) => `<p class="otp-filler">Info block ${i}</p>`).join("")}
					</section>
					<form>
						<input id="otp" name="otp_code" autocomplete="one-time-code" type="text" />
					</form>
				</body>
			</html>
		`);
		const otpQueried = new Set<Element>();
		const origOtpStyle = otpWin.getComputedStyle.bind(otpWin);
		otpWin.getComputedStyle = ((el: Element, pseudo?: string | null) => {
			if (!pseudo) otpQueried.add(el);
			return origOtpStyle(el as unknown as Parameters<typeof origOtpStyle>[0]);
		}) as unknown as typeof otpWin.getComputedStyle;

		const otpSummary = distillDom(
			otpWin.document as unknown as Document,
			"https://company.wd5.myworkdayjobs.com/verify",
		);
		expect(otpSummary.hasLoginWall).toBe(true);
		expect(otpSummary.gateReasons).toEqual(["passwordless_login_wall"]);
		for (const p of Array.from(otpWin.document.querySelectorAll("p.otp-filler"))) {
			expect(otpQueried.has(p as unknown as Element)).toBe(false);
		}
	});

	it("keeps total getComputedStyle calls across the 14 ATS fixtures below budget and ratios below 1.0", () => {
		const fixturesDir = path.resolve(import.meta.dir, "../fixtures");
		const fixtureFiles = [
			"ashby.html",
			"bamboohr.html",
			"dropzone-uploads.html",
			"framework-sync.html",
			"greenhouse.html",
			"icims.html",
			"lever.html",
			"mygreenhouse.html",
			"rippling.html",
			"shadow-dom.html",
			"smartrecruiters.html",
			"taleo.html",
			"workable.html",
			"workday.html",
		];

		let totalNormalCalls = 0;
		let totalAllCalls = 0;
		const ratios = new Map<string, number>();

		for (const file of fixtureFiles) {
			const html = fs.readFileSync(path.join(fixturesDir, file), "utf8");
			const win = new Window({ url: `https://example.com/${file}` });
			win.document.write(html);
			const elCount = Math.max(1, win.document.querySelectorAll("*").length);
			if (win.document.styleSheets.length === 0) {
				const style = win.document.createElement("style");
				style.textContent = "body {}";
				win.document.head.appendChild(style);
			}

			let fixtureCalls = 0;
			let fixtureNormalCalls = 0;
			const orig = win.getComputedStyle.bind(win);
			win.getComputedStyle = ((el: Element, pseudo?: string | null) => {
				fixtureCalls += 1;
				if (!pseudo) {
					fixtureNormalCalls += 1;
				}
				return orig(el as unknown as Parameters<typeof orig>[0]);
			}) as unknown as typeof win.getComputedStyle;

			const summary = distillDom(
				win.document as unknown as Document,
				`https://example.com/${file}`,
			);
			expect(summary.gateSeverity).toBe("none");
			totalNormalCalls += fixtureNormalCalls;
			totalAllCalls += fixtureCalls;
			ratios.set(file, fixtureCalls / elCount);
			win.close();
		}

		// >= 75% reduction from 1,644 baseline (<= 411 total, < 350 normal visibility style calls)
		expect(totalNormalCalls).toBeLessThan(350);
		expect(totalAllCalls).toBeLessThanOrEqual(411);
		expect(ratios.get("workable.html") ?? 99).toBeLessThan(1.0);
		expect(ratios.get("mygreenhouse.html") ?? 99).toBeLessThan(1.0);
	});
});

describe("FillCompleteMessageSchema gate fields & toast formatting", () => {
	it("parses hasLoginWall and blockedByGate with false defaults", () => {
		const defaulted = FillCompleteMessageSchema.parse({
			type: "FILL_COMPLETE",
			filledCount: 3,
			totalCount: 3,
		});
		expect(defaulted.hasCaptcha).toBe(false);
		expect(defaulted.hasLoginWall).toBe(false);
		expect(defaulted.blockedByGate).toBe(false);

		const blocked = FillCompleteMessageSchema.parse({
			type: "FILL_COMPLETE",
			filledCount: 0,
			totalCount: 4,
			hasCaptcha: false,
			hasLoginWall: true,
			blockedByGate: true,
			completionStatus: "blocked_captcha",
		});
		expect(blocked.hasLoginWall).toBe(true);
		expect(blocked.blockedByGate).toBe(true);

		const toast = buildFillCompleteToast(blocked);
		expect(toast.variant).toBe("warning");
		expect(toast.message).toContain("Sign-in required");
		expect(toast.shouldReloadStores).toBe(false);
	});
});

describe("content script FILL_FRAME gate blocking", () => {
	const originalGlobals = {
		window: globalThis.window,
		document: globalThis.document,
		HTMLElement: globalThis.HTMLElement,
		HTMLInputElement: globalThis.HTMLInputElement,
		HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
		HTMLSelectElement: globalThis.HTMLSelectElement,
		MutationObserver: globalThis.MutationObserver,
		CSS: globalThis.CSS,
		chrome: (globalThis as Record<string, unknown>).chrome,
	};

	const originalLocalStore = {
		getProfile: localStore.getProfile,
		getDictionary: localStore.getDictionary,
		getSettings: localStore.getSettings,
	};

	afterEach(() => {
		globalThis.window = originalGlobals.window;
		globalThis.document = originalGlobals.document;
		globalThis.HTMLElement = originalGlobals.HTMLElement;
		globalThis.HTMLInputElement = originalGlobals.HTMLInputElement;
		globalThis.HTMLTextAreaElement = originalGlobals.HTMLTextAreaElement;
		globalThis.HTMLSelectElement = originalGlobals.HTMLSelectElement;
		globalThis.MutationObserver = originalGlobals.MutationObserver;
		globalThis.CSS = originalGlobals.CSS;
		(globalThis as Record<string, unknown>).chrome = originalGlobals.chrome;
		localStore.getProfile = originalLocalStore.getProfile;
		localStore.getDictionary = originalLocalStore.getDictionary;
		localStore.getSettings = originalLocalStore.getSettings;
	});

	async function runFillFrameOnHtml(
		html: string,
		url: string,
		options: { ignoreGate?: boolean } = {},
	) {
		const win = new Window({ url });
		win.document.write(html);

		globalThis.window = win as unknown as typeof globalThis.window;
		globalThis.document = win.document as unknown as Document;
		globalThis.HTMLElement = win.HTMLElement as unknown as typeof HTMLElement;
		globalThis.HTMLInputElement = win.HTMLInputElement as unknown as typeof HTMLInputElement;
		globalThis.HTMLTextAreaElement =
			win.HTMLTextAreaElement as unknown as typeof HTMLTextAreaElement;
		globalThis.HTMLSelectElement = win.HTMLSelectElement as unknown as typeof HTMLSelectElement;
		globalThis.MutationObserver = win.MutationObserver as unknown as typeof MutationObserver;
		globalThis.CSS = {
			escape: (v: string) => v.replace(/([^a-zA-Z0-9_-])/g, "\\$1"),
		} as typeof CSS;

		const listeners: RuntimeMessageListener[] = [];
		const sentMessages: PipoMessage[] = [];
		(globalThis as Record<string, unknown>).chrome = {
			runtime: {
				onMessage: {
					addListener: (fn: RuntimeMessageListener) => listeners.push(fn),
					removeListener: () => {},
				},
				sendMessage: async (msg: PipoMessage) => {
					sentMessages.push(msg);
					return undefined;
				},
			},
			storage: {
				onChanged: {
					addListener: () => {},
					removeListener: () => {},
				},
			},
		};

		const readyProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Jane",
				lastName: "Doe",
				email: "jane@example.com",
				phone: "555-0100",
				country: "United States",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
		});
		localStore.getProfile = async () => readyProfile;
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({ showOverlay: false });

		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		const listener = listeners[listeners.length - 1];
		expect(listener).toBeDefined();

		const response = await new Promise<FillCompleteMessage>((resolve) => {
			listener?.(
				{
					type: "FILL_FRAME",
					tabId: 10,
					frameId: 0,
					variantId: null,
					overwriteExisting: false,
					replaceDocuments: false,
					...(options.ignoreGate ? { ignoreGate: true } : {}),
				},
				undefined,
				(res) => resolve(res as FillCompleteMessage),
			);
		});

		return { response, document: win.document, sentMessages };
	}

	it("skips fillForm and returns blockedByGate: true with filledCount: 0 on a CAPTCHA page", async () => {
		const { response, document } = await runFillFrameOnHtml(
			`
				<html><body>
					<form>
						<label for="first_name">First Name</label>
						<input id="first_name" type="text" name="first_name" value="" />
						<div class="g-recaptcha" data-sitekey="abc"></div>
					</form>
				</body></html>
			`,
			"https://boards.greenhouse.io/stripe/jobs/123",
		);

		expect(response.type).toBe("FILL_COMPLETE");
		expect(response.blockedByGate).toBe(true);
		expect(response.hasCaptcha).toBe(true);
		expect(response.hasLoginWall).toBe(false);
		expect(response.filledCount).toBe(0);
		expect(response.completionStatus).toBe("blocked_captcha");
		const input = document.querySelector("#first_name") as HTMLInputElement | null;
		expect(input?.value).toBe("");
	});

	it("skips fillForm and returns blockedByGate: true with hasLoginWall: true on a login wall", async () => {
		const { response, document } = await runFillFrameOnHtml(
			`
				<html><body>
					<h1>Sign in to continue</h1>
					<form>
						<label for="email">Email</label>
						<input id="email" type="email" name="email" value="" />
						<label for="password">Password</label>
						<input id="password" type="password" name="password" value="" />
					</form>
				</body></html>
			`,
			"https://acme.wd5.myworkdayjobs.com/login",
		);

		expect(response.type).toBe("FILL_COMPLETE");
		expect(response.blockedByGate).toBe(true);
		expect(response.hasCaptcha).toBe(false);
		expect(response.hasLoginWall).toBe(true);
		expect(response.filledCount).toBe(0);
		const emailInput = document.querySelector("#email") as HTMLInputElement | null;
		expect(emailInput?.value).toBe("");
	});

	it("fills visible application fields without blocking when ignoreGate is true", async () => {
		const { response, document } = await runFillFrameOnHtml(
			`
				<html><body>
					<form>
						<label for="first_name">First Name</label>
						<input id="first_name" type="text" name="first_name" value="" />
						<div class="g-recaptcha" data-sitekey="abc"></div>
					</form>
				</body></html>
			`,
			"https://boards.greenhouse.io/stripe/jobs/123",
			{ ignoreGate: true },
		);

		expect(response.type).toBe("FILL_COMPLETE");
		expect(response.blockedByGate).toBe(false);
		expect(response.gateOverridden).toBe(true);
		expect(response.completionStatus).toBe("complete");
		expect(response.filledCount).toBeGreaterThan(0);
		const input = document.querySelector("#first_name") as HTMLInputElement | null;
		expect(input?.value).toBe("Jane");
	});

	it("blocks unoverridden iframe fills when SYNC_TAB_GATE_STATE sets a top-frame gate and re-enables when cleared", async () => {
		const win = new Window({ url: "https://boards.greenhouse.io/embed/job_app?for=stripe" });
		win.document.write(`
			<html><body>
				<form>
					<label for="first_name">First Name</label>
					<input id="first_name" type="text" name="first_name" value="" />
				</form>
			</body></html>
		`);
		globalThis.window = win as unknown as typeof globalThis.window;
		globalThis.document = win.document as unknown as Document;
		globalThis.HTMLElement = win.HTMLElement as unknown as typeof HTMLElement;
		globalThis.HTMLInputElement = win.HTMLInputElement as unknown as typeof HTMLInputElement;
		globalThis.HTMLTextAreaElement =
			win.HTMLTextAreaElement as unknown as typeof HTMLTextAreaElement;
		globalThis.HTMLSelectElement = win.HTMLSelectElement as unknown as typeof HTMLSelectElement;
		globalThis.Element = win.Element as unknown as typeof Element;
		globalThis.Event = win.Event as unknown as typeof Event;
		globalThis.CSS = {
			escape: (v: string) => v.replace(/([^a-zA-Z0-9_-])/g, "\\$1"),
		} as typeof CSS;

		const listeners: RuntimeMessageListener[] = [];
		(globalThis as Record<string, unknown>).chrome = {
			runtime: {
				id: "test-extension",
				onMessage: {
					addListener: (fn: RuntimeMessageListener) => listeners.push(fn),
				},
				sendMessage: async () => ({ ok: true }),
			},
			storage: {
				onChanged: { addListener: () => {} },
			},
		};

		const readyProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Jane",
				lastName: "Doe",
				email: "jane@example.com",
				phone: "555-0100",
				country: "United States",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
		});
		localStore.getProfile = async () => readyProfile;
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({ showOverlay: false });

		const { initContentScript } = await import("../../src/entrypoints/content");
		initContentScript();

		const listener = listeners[listeners.length - 1];
		expect(listener).toBeDefined();

		// 1. Sync active top-frame CAPTCHA gate to this clean child iframe
		await new Promise<void>((resolve) => {
			listener?.(
				{
					type: "SYNC_TAB_GATE_STATE",
					tabId: 10,
					hasCaptcha: true,
					hasLoginWall: false,
					gateSeverity: "blocking",
					gateReasons: ["recaptcha"],
				},
				undefined,
				() => resolve(),
			);
		});

		// 2. Unoverridden FILL_FRAME is blocked
		const blockedRes = await new Promise<FillCompleteMessage>((resolve) => {
			listener?.(
				{
					type: "FILL_FRAME",
					tabId: 10,
					frameId: 42,
					variantId: null,
					overwriteExisting: false,
					replaceDocuments: false,
				},
				undefined,
				(res) => resolve(res as FillCompleteMessage),
			);
		});
		expect(blockedRes.blockedByGate).toBe(true);
		expect(blockedRes.hasCaptcha).toBe(true);
		expect(blockedRes.filledCount).toBe(0);
		expect((win.document.querySelector("#first_name") as HTMLInputElement | null)?.value).toBe("");

		// 3. Clear top-frame gate via SYNC_TAB_GATE_STATE -> autofill re-enables
		await new Promise<void>((resolve) => {
			listener?.(
				{
					type: "SYNC_TAB_GATE_STATE",
					tabId: 10,
					hasCaptcha: false,
					hasLoginWall: false,
					gateSeverity: "none",
					gateReasons: [],
				},
				undefined,
				() => resolve(),
			);
		});

		const filledRes = await new Promise<FillCompleteMessage>((resolve) => {
			listener?.(
				{
					type: "FILL_FRAME",
					tabId: 10,
					frameId: 42,
					variantId: null,
					overwriteExisting: false,
					replaceDocuments: false,
				},
				undefined,
				(res) => resolve(res as FillCompleteMessage),
			);
		});
		expect(filledRes.blockedByGate).toBe(false);
		expect(filledRes.filledCount).toBeGreaterThan(0);
		expect((win.document.querySelector("#first_name") as HTMLInputElement | null)?.value).toBe(
			"Jane",
		);
	});
});

describe("SidePanelApp GateAlertBanner & gate-paused controls", () => {
	let happyWindow: Window;
	let container: HTMLDivElement;
	let root: Root | null = null;
	let createRootFn: typeof import("react-dom/client").createRoot;

	let currentScan: FrameScanSummary;
	let scanCalls: number;
	let fillCalls: number;
	let fillMessages: PipoMessage[];

	const originalGlobals = {
		window: globalThis.window,
		document: globalThis.document,
		navigator: globalThis.navigator,
		HTMLElement: globalThis.HTMLElement,
		HTMLInputElement: globalThis.HTMLInputElement,
		HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
		HTMLSelectElement: globalThis.HTMLSelectElement,
		Event: globalThis.Event,
		CSS: globalThis.CSS,
		chrome: (globalThis as Record<string, unknown>).chrome,
		IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
	};

	const originalLocalStore = {
		getProfile: localStore.getProfile,
		setProfile: localStore.setProfile,
		getDictionary: localStore.getDictionary,
		getHistory: localStore.getHistory,
		getSettings: localStore.getSettings,
		setSettings: localStore.setSettings,
	};

	beforeEach(async () => {
		happyWindow = new Window({ url: "https://extension.local/sidepanel.html" });
		globalThis.window = happyWindow as unknown as typeof globalThis.window;
		globalThis.document = happyWindow.document as unknown as Document;
		globalThis.navigator = happyWindow.navigator as unknown as Navigator;
		globalThis.HTMLElement = happyWindow.HTMLElement as unknown as typeof HTMLElement;
		globalThis.HTMLInputElement =
			happyWindow.HTMLInputElement as unknown as typeof HTMLInputElement;
		globalThis.HTMLTextAreaElement =
			happyWindow.HTMLTextAreaElement as unknown as typeof HTMLTextAreaElement;
		globalThis.HTMLSelectElement =
			happyWindow.HTMLSelectElement as unknown as typeof HTMLSelectElement;
		globalThis.Event = happyWindow.Event as unknown as typeof Event;
		globalThis.CSS = {
			escape: (v: string) => v.replace(/([^a-zA-Z0-9_-])/g, "\\$1"),
		} as typeof CSS;
		(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

		container = document.createElement("div");
		document.body.appendChild(container);

		const clientMod = await import("react-dom/client");
		createRootFn = clientMod.createRoot;

		scanCalls = 0;
		fillCalls = 0;
		fillMessages = [];
		currentScan = makeSummary();

		const readyProfile = CandidateProfileSchema.parse({
			personal: {
				firstName: "Jane",
				lastName: "Doe",
				email: "jane@example.com",
				phone: "555-0100",
				location: "San Francisco, CA",
				country: "United States",
			},
			workAuthorization: {
				authorizedInUS: true,
				requiresSponsorship: false,
			},
			activeVariantId: "v-1",
			variants: [
				{
					id: "v-1",
					name: "Software Engineer — 2026",
					fileName: "Resume_SWE_2026.pdf",
					blobKey: "blob-1",
					mimeType: "application/pdf",
					sizeBytes: 1024,
					createdAt: "2026-12-15T00:00:00Z",
					updatedAt: "2026-12-15T00:00:00Z",
				},
			],
		});

		localStore.getProfile = async () => readyProfile;
		localStore.setProfile = async () => {};
		localStore.getDictionary = async () => DictionaryStoreSchema.parse({});
		localStore.getHistory = async () => HistoryStoreSchema.parse({});
		localStore.getSettings = async () => ExtensionSettingsSchema.parse({ theme: "light" });
		localStore.setSettings = async () => {};

		(globalThis as Record<string, unknown>).chrome = {
			tabs: {
				query: async () => [{ id: 101, url: currentScan.url }],
				onActivated: { addListener: () => {}, removeListener: () => {} },
				onUpdated: { addListener: () => {}, removeListener: () => {} },
				create: async () => ({}),
			},
			permissions: {
				contains: async () => true,
				request: async () => true,
			},
			storage: {
				onChanged: { addListener: () => {}, removeListener: () => {} },
			},
			runtime: {
				getURL: (path: string) => `chrome-extension://test/${path}`,
				onMessage: { addListener: () => {}, removeListener: () => {} },
				sendMessage: async (message: PipoMessage) => {
					if (message.type === "SCAN_FRAME") {
						scanCalls += 1;
						return { type: "SCAN_RESULT", tabId: 101, summary: currentScan };
					}
					if (message.type === "FILL_FRAME") {
						fillCalls += 1;
						fillMessages.push(message);
					}
					return undefined;
				},
			},
		};
	});

	afterEach(async () => {
		if (root) {
			await act(async () => {
				root?.unmount();
			});
			root = null;
		}
		container.remove();
		globalThis.window = originalGlobals.window;
		globalThis.document = originalGlobals.document;
		globalThis.navigator = originalGlobals.navigator;
		globalThis.HTMLElement = originalGlobals.HTMLElement;
		globalThis.HTMLInputElement = originalGlobals.HTMLInputElement;
		globalThis.HTMLTextAreaElement = originalGlobals.HTMLTextAreaElement;
		globalThis.HTMLSelectElement = originalGlobals.HTMLSelectElement;
		globalThis.Event = originalGlobals.Event;
		globalThis.CSS = originalGlobals.CSS;
		(globalThis as Record<string, unknown>).chrome = originalGlobals.chrome;
		(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT =
			originalGlobals.IS_REACT_ACT_ENVIRONMENT;
		localStore.getProfile = originalLocalStore.getProfile;
		localStore.setProfile = originalLocalStore.setProfile;
		localStore.getDictionary = originalLocalStore.getDictionary;
		localStore.getHistory = originalLocalStore.getHistory;
		localStore.getSettings = originalLocalStore.getSettings;
		localStore.setSettings = originalLocalStore.setSettings;
	});

	it("renders Rose role=alert CAPTCHA banner, disables Fill Page & Swap on Page, and recovers after Rescan Page", async () => {
		currentScan = makeSummary({
			hasCaptcha: true,
			hasLoginWall: false,
			gateReasons: ["recaptcha"],
			hasFileInput: true,
		});

		await act(async () => {
			root = createRootFn(container);
			root.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		const alertEl = container.querySelector('[role="alert"]');
		expect(alertEl).not.toBeNull();
		expect(alertEl?.textContent).toContain("CAPTCHA Verification Required");
		expect(alertEl?.textContent).toContain(
			"Complete the security check on this page, then click Rescan Page to continue.",
		);
		expect(alertEl?.className).toContain("--color-danger-soft");
		expect(alertEl?.className).toContain("--color-danger-border");

		const pausedBtn = findButtonByText(container, "Autofill Paused");
		expect(pausedBtn.disabled).toBe(true);

		const swapBtn = findButtonByText(container, "Swap on Page");
		expect(swapBtn.disabled).toBe(true);

		// Clear the CAPTCHA and click Rescan Page inside the alert banner
		currentScan = makeSummary({
			hasCaptcha: false,
			hasLoginWall: false,
			gateReasons: [],
			hasFileInput: true,
		});

		const rescanBtn = findButtonByText(alertEl as HTMLElement, "Rescan Page");
		const callsBefore = scanCalls;
		await act(async () => {
			rescanBtn.click();
		});
		await flushMicrotasks();

		expect(scanCalls).toBe(callsBefore + 1);
		expect(container.querySelector('[role="alert"]')).toBeNull();

		const fillBtn = findButtonByText(container, "Fill Page");
		expect(fillBtn.disabled).toBe(false);

		const swapBtnAfter = findButtonByText(container, "Swap on Page");
		expect(swapBtnAfter.disabled).toBe(false);
		expect(fillCalls).toBe(0);
	});

	it("renders distinct Sign-In Required copy when hasLoginWall is true and pauses autofill", async () => {
		currentScan = makeSummary({
			url: "https://acme.wd5.myworkdayjobs.com/login",
			atsPlatform: "workday",
			hasCaptcha: false,
			hasLoginWall: true,
			gateReasons: ["login_wall"],
			hasFileInput: false,
		});

		await act(async () => {
			root = createRootFn(container);
			root.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		const alertEl = container.querySelector('[role="alert"]');
		expect(alertEl).not.toBeNull();
		expect(alertEl?.textContent).toContain("Sign-In Required");
		expect(alertEl?.textContent).toContain(
			"Sign in to your account on this page, then click Rescan Page to continue.",
		);
		expect(alertEl?.textContent).not.toContain("CAPTCHA");

		const pausedBtn = findButtonByText(container, "Autofill Paused");
		expect(pausedBtn.disabled).toBe(true);
		expect(container.textContent).toContain("Sign in to your account or use Fill Anyway above.");
		expect(container.textContent).not.toContain(
			"Resolve the security check or use Fill Anyway above.",
		);
	});

	it("renders combined sign-in and security check paused helper copy when both gates are active", async () => {
		currentScan = makeSummary({
			url: "https://acme.wd5.myworkdayjobs.com/login",
			atsPlatform: "workday",
			hasCaptcha: true,
			hasLoginWall: true,
			gateSeverity: "blocking",
			gateReasons: ["recaptcha", "login_wall"],
			hasFileInput: false,
		});

		await act(async () => {
			root = createRootFn(container);
			root.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		expect(container.textContent).toContain("Verification & Sign-In Required");
		expect(container.textContent).toContain(
			"Sign in and resolve the security check, or use Fill Anyway above.",
		);
	});

	it("renders non-blocking amber notice for advisory passive CAPTCHAs and keeps Fill Page enabled", async () => {
		currentScan = makeSummary({
			hasCaptcha: false,
			hasLoginWall: false,
			gateSeverity: "advisory",
			gateReasons: ["recaptcha_invisible"],
			hasFileInput: true,
		});

		await act(async () => {
			root = createRootFn(container);
			root.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		expect(container.querySelector('[role="alert"]')).toBeNull();
		const statusEl = container.querySelector('[data-gate-severity="advisory"]');
		expect(statusEl).not.toBeNull();
		expect(statusEl?.className).toContain("--color-warning-soft");
		expect(statusEl?.className).toContain("--color-warning-border");
		expect(statusEl?.textContent).toContain("Passive Security Check Detected");

		const fillBtn = findButtonByText(container, "Fill Page");
		expect(fillBtn.disabled).toBe(false);
	});

	it("sends FILL_FRAME with ignoreGate: true when Fill Anyway is clicked in blocking banner", async () => {
		currentScan = makeSummary({
			hasCaptcha: true,
			hasLoginWall: false,
			gateSeverity: "blocking",
			gateReasons: ["recaptcha"],
			hasFileInput: true,
		});

		await act(async () => {
			root = createRootFn(container);
			root.render(<SidePanelApp />);
		});
		await flushMicrotasks();

		const alertEl = container.querySelector('[role="alert"]');
		expect(alertEl).not.toBeNull();
		const fillAnywayBtn = findButtonByText(alertEl as HTMLElement, "Fill Anyway");
		expect(fillAnywayBtn.disabled).toBe(false);
		expect(container.textContent).toContain("Resolve the security check or use Fill Anyway above.");

		await act(async () => {
			fillAnywayBtn.click();
		});
		await flushMicrotasks();

		expect(fillCalls).toBe(1);
		expect(fillMessages[0]).toMatchObject({
			type: "FILL_FRAME",
			tabId: 101,
			frameId: 0,
			ignoreGate: true,
		});
	});
});

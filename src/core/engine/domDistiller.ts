import {
	type DetectedField,
	type FieldKind,
	type FrameScanSummary,
	FrameScanSummarySchema,
	type GateSeverity,
} from "../schema";
import { classifyFileField, collectFileAncestorTokens } from "./adapters/adapterUtils";
import { ashbyAdapter } from "./adapters/ashby";
import { bamboohrAdapter } from "./adapters/bamboohr";
import { genericAdapter } from "./adapters/generic";
import { greenhouseAdapter } from "./adapters/greenhouse";
import { icimsAdapter } from "./adapters/icims";
import { leverAdapter } from "./adapters/lever";
import { ripplingAdapter } from "./adapters/rippling";
import { smartrecruitersAdapter } from "./adapters/smartrecruiters";
import { taleoAdapter } from "./adapters/taleo";
import { type AtsAdapter, OPEN_ENDED_ELIGIBLE_FIELD_KINDS } from "./adapters/types";
import { workableAdapter } from "./adapters/workable";
import { workdayAdapter } from "./adapters/workday";
import {
	COMPOSITE_COMBOBOX_INPUT_SELECTOR,
	createCompositeComboboxDescriptor,
} from "./compositeCombobox";
import {
	type DeepDomScanContext,
	type ElementVisibilityCache,
	MAX_SHADOW_DOM_DEPTH,
	YESNO_GROUP_SELECTOR,
	buildDeepSelector,
	closestAcrossShadows,
	createDeepDomScanContext,
	findElementByIdInRoot,
	findLabelForInRoot,
	getOpenShadowRoot,
	getParentOrHost,
	getTreeRoot,
	getWindow,
	hasDocumentAttachmentChip,
	isElementVisible,
	queryDeepSelector,
	queryDeepSelectorAll,
	queryNamedRadiosForElement,
	querySelectorAllInRoots,
	querySelectorInRoots,
} from "./domUtils";
import { normalizeLabel } from "./normalizeLabel";

const ADAPTERS: readonly AtsAdapter[] = [
	greenhouseAdapter,
	leverAdapter,
	ashbyAdapter,
	workdayAdapter,
	icimsAdapter,
	smartrecruitersAdapter,
	bamboohrAdapter,
	taleoAdapter,
	ripplingAdapter,
	workableAdapter,
	genericAdapter,
];

export const REGISTERED_ATS_PLATFORMS: readonly AtsAdapter["platform"][] = ADAPTERS.filter(
	(adapter) => adapter !== genericAdapter,
).map((adapter) => adapter.platform);

const EEO_PATTERN =
	/\b(gender|race|ethnicity|hispanic|latino|veteran|disabilit(y|ies)|sexual[\s_-]*orientation|demographic|equal\s+employment|eeo)\b/i;

const OPEN_ENDED_PATTERN =
	/\b(why\s+(do\s+you|are\s+you|this)|tell\s+us|describe|cover\s+letter|additional\s+information|anything\s+else|motivation|project\s+you)\b/i;

export function detectAdapter(
	url: string,
	doc: Document,
	scanContext?: DeepDomScanContext,
): AtsAdapter {
	const ctx = scanContext ?? createDeepDomScanContext(doc);
	for (const adapter of ADAPTERS) {
		if (adapter.matches(url, doc, ctx)) {
			return adapter;
		}
	}
	return genericAdapter;
}

export { normalizeLabel };

export const SCALAR_MAX_LENGTH_FIELD_KINDS: ReadonlySet<FieldKind> = new Set<FieldKind>([
	"text",
	"textarea",
	"email",
	"tel",
	"url",
	"number",
	"date",
]);

export interface GateDetectionResult {
	hasCaptcha: boolean;
	hasLoginWall: boolean;
	gateSeverity: GateSeverity;
	reasons: string[];
}

const APPLICATION_FIELD_HINT_RE =
	/\b(first[\s_-]*name|last[\s_-]*name|full[\s_-]*name|phone|mobile|resume|cv|linkedin|portfolio|cover[\s_-]*letter|address|city|salary|compensation)\b/i;

const OTP_FIELD_HINT_RE =
	/\b(otp|one[\s_-]*time|verification[\s_-]*code|passcode|security[\s_-]*code|magic[\s_-]*link|auth[\s_-]*code)\b/i;

const PASSWORDLESS_TEXT_RE =
	/\b(verification\s+code|one[- ]time\s+(?:code|passcode|password)|enter\s+(?:the\s+)?(?:\d+[- ]digit\s+)?code|send\s+(?:me\s+)?(?:a\s+)?(?:sign[- ]in|log[- ]in|login|verification|magic)\s+(?:code|link)|email\s+(?:me\s+)?a\s+(?:sign[- ]in|log[- ]in|login)\s+link|check\s+your\s+email\s+for\s+(?:a\s+)?(?:code|link))\b/i;

const SSO_BUTTON_RE =
	/\b(?:(?:sign\s*in|log\s*in|continue)\s+with\s+(?:google|linkedin|microsoft|apple|okta|sso|github)|single\s+sign[- ]on)\b/i;

const LOGIN_COPY_RE = /\b(sign\s*in|log\s*in|create\s+an\s+account|password|authenticate|sso)\b/i;

function isGateElementVisible(el: Element, visibilityCache?: ElementVisibilityCache): boolean {
	if (el.tagName.toLowerCase() === "input" && el.getAttribute("type")?.toLowerCase() === "hidden") {
		return false;
	}
	return isElementVisible(el, visibilityCache ? { visibilityCache } : undefined);
}

function isInvisibleRecaptcha(el: Element): boolean {
	if (el.classList.contains("grecaptcha-badge") || el.closest(".grecaptcha-badge")) {
		return true;
	}
	if (el.getAttribute("data-size")?.toLowerCase() === "invisible") {
		return true;
	}
	if (el.tagName.toLowerCase() === "iframe") {
		const src = el.getAttribute("src") ?? "";
		if (/size=invisible/i.test(src)) {
			return true;
		}
	}
	return false;
}

function extractVisibleGateText(
	root: Element | null,
	maxDepth = MAX_SHADOW_DOM_DEPTH,
	visibilityCache?: ElementVisibilityCache,
): string {
	if (!root) return "";
	const chunks: string[] = [];
	const walk = (node: Node, shadowDepth: number) => {
		if (node.nodeType === 3) {
			const text = node.textContent?.trim();
			if (text) chunks.push(text);
			return;
		}
		if (node.nodeType !== 1) return;
		const el = node as Element;
		const tag = el.tagName.toUpperCase();
		if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT" || tag === "TEMPLATE") {
			return;
		}
		if (!isElementVisible(el, { checkAncestors: false, visibilityCache })) {
			return;
		}
		if (shadowDepth < maxDepth) {
			const shadow = getOpenShadowRoot(el);
			if (shadow) {
				for (const child of Array.from(shadow.childNodes)) {
					walk(child, shadowDepth + 1);
				}
			}
		}
		for (const child of Array.from(el.childNodes)) {
			walk(child, shadowDepth);
		}
	};
	walk(root, 0);
	return chunks.join(" ");
}

function isOtpLikeInput(el: Element): boolean {
	if (el.getAttribute("autocomplete")?.toLowerCase() === "one-time-code") {
		return true;
	}
	const maxLength = el.getAttribute("maxlength");
	if (maxLength === "1") {
		return true;
	}
	const hint = `${el.getAttribute("name") ?? ""} ${el.getAttribute("id") ?? ""} ${el.getAttribute("placeholder") ?? ""} ${el.getAttribute("aria-label") ?? ""}`;
	return OTP_FIELD_HINT_RE.test(hint);
}

function hasVisibleApplicationFields(doc: Document, scanContext?: DeepDomScanContext): boolean {
	const ctx = scanContext ?? createDeepDomScanContext(doc);
	const { roots, visibilityCache } = ctx;
	const controls = querySelectorAllInRoots(roots, "input, textarea, select");
	let nonOtpVisibleInputs = 0;

	for (const el of controls) {
		if (el.hasAttribute("disabled")) continue;
		const tag = el.tagName.toLowerCase();
		const type = (el.getAttribute("type") ?? "text").toLowerCase();
		if (
			tag === "input" &&
			(type === "hidden" ||
				type === "submit" ||
				type === "button" ||
				type === "reset" ||
				type === "checkbox" ||
				type === "radio" ||
				type === "password" ||
				type === "file")
		) {
			continue;
		}
		if (!isGateElementVisible(el, visibilityCache)) continue;

		if (tag === "textarea" || tag === "select" || type === "tel") {
			return true;
		}
		const hint = `${el.getAttribute("name") ?? ""} ${el.getAttribute("id") ?? ""} ${el.getAttribute("placeholder") ?? ""} ${el.getAttribute("aria-label") ?? ""}`;
		if (APPLICATION_FIELD_HINT_RE.test(hint)) {
			return true;
		}
		if (!isOtpLikeInput(el)) {
			nonOtpVisibleInputs += 1;
		}
	}

	return nonOtpVisibleInputs > 2;
}

export function detectCaptchaOrLoginWall(
	doc: Document,
	scanContext?: DeepDomScanContext,
): GateDetectionResult {
	const ctx = scanContext ?? createDeepDomScanContext(doc);
	const { roots, visibilityCache } = ctx;
	const blockingReasons: string[] = [];
	const advisoryReasons: string[] = [];

	// reCAPTCHA detection (visible interactive = blocking; invisible / badge = advisory)
	const recaptchaEls = querySelectorAllInRoots(
		roots,
		'iframe[src*="recaptcha"], .g-recaptcha, [data-sitekey][class*="recaptcha"], .grecaptcha-badge',
	);
	let hasBlockingRecaptcha = false;
	let hasAdvisoryRecaptcha = false;
	for (const el of recaptchaEls) {
		if (isInvisibleRecaptcha(el)) {
			hasAdvisoryRecaptcha = true;
		} else if (isGateElementVisible(el, visibilityCache)) {
			hasBlockingRecaptcha = true;
		}
	}
	if (hasBlockingRecaptcha) {
		blockingReasons.push("recaptcha");
	} else if (hasAdvisoryRecaptcha) {
		advisoryReasons.push("recaptcha_invisible");
	}

	// hCaptcha detection
	const hcaptchaEls = querySelectorAllInRoots(roots, 'iframe[src*="hcaptcha"], .h-captcha');
	let hasBlockingHcaptcha = false;
	let hasAdvisoryHcaptcha = false;
	for (const el of hcaptchaEls) {
		if (el.getAttribute("data-size")?.toLowerCase() === "invisible") {
			hasAdvisoryHcaptcha = true;
		} else if (isGateElementVisible(el, visibilityCache)) {
			hasBlockingHcaptcha = true;
		}
	}
	if (hasBlockingHcaptcha) {
		blockingReasons.push("hcaptcha");
	} else if (hasAdvisoryHcaptcha) {
		advisoryReasons.push("hcaptcha_invisible");
	}

	// Cloudflare Turnstile detection
	const turnstileWidgetEls = querySelectorAllInRoots(
		roots,
		'iframe[src*="challenges.cloudflare.com"], .cf-turnstile',
	);
	let hasBlockingTurnstile = false;
	let hasAdvisoryTurnstile = false;
	for (const el of turnstileWidgetEls) {
		if (el.getAttribute("data-size")?.toLowerCase() === "invisible") {
			hasAdvisoryTurnstile = true;
		} else if (isGateElementVisible(el, visibilityCache)) {
			hasBlockingTurnstile = true;
		}
	}
	if (!hasBlockingTurnstile && querySelectorInRoots(roots, 'input[name="cf-turnstile-response"]')) {
		hasAdvisoryTurnstile = true;
	}
	if (hasBlockingTurnstile) {
		blockingReasons.push("turnstile");
	} else if (hasAdvisoryTurnstile) {
		advisoryReasons.push("turnstile_invisible");
	}

	const hasCaptcha = blockingReasons.length > 0;

	// Login wall detection
	let hasLoginWall = false;
	const hasFileInput = querySelectorAllInRoots(roots, 'input[type="file"]').some((el) =>
		isControlVisible(el, true, visibilityCache),
	);
	const hasVisiblePasswordInput = querySelectorAllInRoots(roots, 'input[type="password"]').some(
		(el) => !el.hasAttribute("disabled") && isGateElementVisible(el, visibilityCache),
	);

	let cachedVisibleGateText: string | null = null;
	const getVisibleGateText = (): string => {
		if (cachedVisibleGateText === null) {
			cachedVisibleGateText = extractVisibleGateText(
				doc.body,
				MAX_SHADOW_DOM_DEPTH,
				visibilityCache,
			);
		}
		return cachedVisibleGateText;
	};

	if (hasVisiblePasswordInput && !hasFileInput) {
		if (/\b(sign\s*in|log\s*in|create\s+an\s+account|password)\b/i.test(getVisibleGateText())) {
			hasLoginWall = true;
			blockingReasons.push("login_wall");
		}
	} else if (!hasFileInput && !hasVisibleApplicationFields(doc, ctx)) {
		const visibleInputs = querySelectorAllInRoots(
			roots,
			'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="checkbox"]):not([type="radio"])',
		).filter((el) => !el.hasAttribute("disabled") && isGateElementVisible(el, visibilityCache));
		const hasVisibleOtpInput = visibleInputs.some((el) => isOtpLikeInput(el));
		if (hasVisibleOtpInput) {
			hasLoginWall = true;
			blockingReasons.push("passwordless_login_wall");
		} else {
			const visibleActionEls = querySelectorAllInRoots(
				roots,
				'button, a, [role="button"], input[type="submit"]',
			).filter((el) => !el.hasAttribute("disabled") && isGateElementVisible(el, visibilityCache));
			const hasPasswordlessOtpWall =
				(visibleInputs.length > 0 || visibleActionEls.length > 0) &&
				PASSWORDLESS_TEXT_RE.test(getVisibleGateText());
			const hasSsoWall =
				!hasPasswordlessOtpWall &&
				visibleActionEls.some((el) =>
					SSO_BUTTON_RE.test(`${el.textContent ?? ""} ${el.getAttribute("aria-label") ?? ""}`),
				) &&
				LOGIN_COPY_RE.test(getVisibleGateText());

			if (hasPasswordlessOtpWall || hasSsoWall) {
				hasLoginWall = true;
				blockingReasons.push("passwordless_login_wall");
			}
		}
	}

	if (hasCaptcha || hasLoginWall) {
		return {
			hasCaptcha,
			hasLoginWall,
			gateSeverity: "blocking",
			reasons: blockingReasons,
		};
	}

	if (advisoryReasons.length > 0) {
		return {
			hasCaptcha: false,
			hasLoginWall: false,
			gateSeverity: "advisory",
			reasons: advisoryReasons,
		};
	}

	return {
		hasCaptcha: false,
		hasLoginWall: false,
		gateSeverity: "none",
		reasons: [],
	};
}

interface DomScanIndex {
	idCounts: Map<string, number>;
	tagNameCounts: Map<string, number>;
	testIdCounts: Map<string, number>;
	qaCounts: Map<string, number>;
	labelForText: Map<string, string>;
	labelForElement: Map<string, Element>;
	radiosByName: Map<ParentNode, Map<string, HTMLInputElement[]>>;
	hasStylesheets: boolean;
	visibilityCache?: ElementVisibilityCache;
}

const SKIPPED_LABEL_CONTROL_TAGS = new Set(["INPUT", "SELECT", "TEXTAREA", "BUTTON"]);

const DOM_INDEX_SELECTOR =
	'[id], [name], [data-testid], [data-qa], label[for], input[type="radio"][name], style, link[rel="stylesheet"]';

const SHADOW_DOM_INDEX_SELECTOR = 'input[type="radio"][name], style, link[rel="stylesheet"]';

function indexRadioForRoot(
	radiosByName: Map<ParentNode, Map<string, HTMLInputElement[]>>,
	root: ParentNode,
	name: string,
	radio: HTMLInputElement,
): void {
	let rootRadios = radiosByName.get(root);
	if (!rootRadios) {
		rootRadios = new Map<string, HTMLInputElement[]>();
		radiosByName.set(root, rootRadios);
	}
	const group = rootRadios.get(name);
	if (group) {
		group.push(radio);
	} else {
		rootRadios.set(name, [radio]);
	}
}

function rootHasStyleSheets(root: ParentNode): boolean {
	const rootWithSheets = root as ParentNode & {
		styleSheets?: StyleSheetList;
		adoptedStyleSheets?: readonly unknown[];
	};
	if (rootWithSheets.styleSheets && rootWithSheets.styleSheets.length > 0) {
		return true;
	}
	if (rootWithSheets.adoptedStyleSheets && rootWithSheets.adoptedStyleSheets.length > 0) {
		return true;
	}
	return false;
}

function buildDomScanIndex(doc: Document, scanContext?: DeepDomScanContext): DomScanIndex {
	const idCounts = new Map<string, number>();
	const tagNameCounts = new Map<string, number>();
	const testIdCounts = new Map<string, number>();
	const qaCounts = new Map<string, number>();
	const labelForText = new Map<string, string>();
	const labelForElement = new Map<string, Element>();
	const radiosByName = new Map<ParentNode, Map<string, HTMLInputElement[]>>();
	let hasStylesheets = false;

	const ctx = scanContext ?? createDeepDomScanContext(doc);
	const roots = ctx.roots;
	const visitedRoots = new Set<ParentNode>();

	for (const currentRoot of roots) {
		if (visitedRoots.has(currentRoot)) continue;
		visitedRoots.add(currentRoot);

		if (!hasStylesheets && rootHasStyleSheets(currentRoot)) {
			hasStylesheets = true;
		}

		const isDocRoot = currentRoot === doc;
		let indexedElements: ArrayLike<Element>;
		try {
			indexedElements = currentRoot.querySelectorAll(
				isDocRoot ? DOM_INDEX_SELECTOR : SHADOW_DOM_INDEX_SELECTOR,
			);
		} catch {
			continue;
		}

		for (let i = 0; i < indexedElements.length; i += 1) {
			const el = indexedElements[i];
			if (!el) continue;

			const tag = el.tagName.toLowerCase();
			if (
				tag === "style" ||
				(tag === "link" && el.getAttribute("rel")?.toLowerCase() === "stylesheet")
			) {
				hasStylesheets = true;
			}

			if (isDocRoot) {
				const id = el.getAttribute("id");
				if (id) {
					idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
				}

				const name = el.getAttribute("name");
				if (name) {
					const key = `${tag}\0${name}`;
					tagNameCounts.set(key, (tagNameCounts.get(key) ?? 0) + 1);
				}

				const testId = el.getAttribute("data-testid");
				if (testId) {
					testIdCounts.set(testId, (testIdCounts.get(testId) ?? 0) + 1);
				}

				const qa = el.getAttribute("data-qa");
				if (qa) {
					qaCounts.set(qa, (qaCounts.get(qa) ?? 0) + 1);
				}

				if (tag === "label") {
					const forAttr = el.getAttribute("for");
					if (forAttr) {
						if (!labelForElement.has(forAttr)) {
							labelForElement.set(forAttr, el);
						}
						if (!labelForText.has(forAttr)) {
							const text = el.textContent?.trim();
							if (text) {
								labelForText.set(forAttr, text);
							}
						}
					}
				} else if (tag === "input" && name && el.getAttribute("type")?.toLowerCase() === "radio") {
					indexRadioForRoot(radiosByName, currentRoot, name, el as HTMLInputElement);
				}
			} else if (tag === "input" && el.getAttribute("type")?.toLowerCase() === "radio") {
				const name = el.getAttribute("name");
				if (name) {
					indexRadioForRoot(radiosByName, currentRoot, name, el as HTMLInputElement);
				}
			}
		}
	}

	return {
		idCounts,
		tagNameCounts,
		testIdCounts,
		qaCounts,
		labelForText,
		labelForElement,
		radiosByName,
		hasStylesheets,
		visibilityCache: ctx.visibilityCache,
	};
}

function extractTextSkippingControls(node: Node): string {
	if (node.nodeType === 3 || node.nodeType === 4) {
		return node.nodeValue ?? "";
	}
	if (node.nodeType !== 1) {
		return "";
	}
	const el = node as Element;
	if (SKIPPED_LABEL_CONTROL_TAGS.has(el.tagName.toUpperCase())) {
		return "";
	}
	let text = "";
	for (let child = el.firstChild; child; child = child.nextSibling) {
		text += extractTextSkippingControls(child);
	}
	return text;
}

function isInsideShadowRoot(el: Element): boolean {
	if (typeof el.getRootNode !== "function") return false;
	const root = el.getRootNode();
	return Boolean(root && root.nodeType === 11 && "host" in root);
}

function isControlVisible(
	el: Element,
	isFileInput: boolean,
	visibilityCache?: ElementVisibilityCache,
): boolean {
	// File inputs are frequently visually hidden behind custom upload buttons or dropzone wrappers
	// on ATS forms, so allow hidden dropzone wrappers when a visible upload container or trigger
	// exists while still excluding disabled inputs, disabled fieldsets, and inactive form steps.
	if (isFileInput) {
		if (el.hasAttribute("disabled")) return false;
		return isElementVisible(el, {
			checkSelf: false,
			checkAncestorVisibility: false,
			checkDisabledFieldset: true,
			allowHiddenFileWrapper: true,
			visibilityCache,
		});
	}
	// Ashby Yes/No button groups frequently hide their backing checkbox (e.g. display: none)
	// behind visible Yes/No buttons. Keep the control eligible if the group and at least one
	// enabled button are visible.
	if (
		el.tagName.toLowerCase() === "input" &&
		el.getAttribute("type")?.toLowerCase() === "checkbox"
	) {
		const yesnoGroup = el.closest(YESNO_GROUP_SELECTOR);
		if (yesnoGroup) {
			if (el.hasAttribute("disabled")) return false;
			if (
				!isElementVisible(yesnoGroup, {
					checkAncestorVisibility: false,
					checkDisabledFieldset: true,
					visibilityCache,
				})
			) {
				return false;
			}
			const buttons = Array.from(yesnoGroup.querySelectorAll("button"));
			if (buttons.length > 0) {
				return buttons.some(
					(btn) =>
						!btn.hasAttribute("disabled") &&
						btn.getAttribute("aria-disabled")?.toLowerCase() !== "true" &&
						isElementVisible(btn, {
							checkAncestorVisibility: false,
							checkDisabledFieldset: true,
							visibilityCache,
						}),
				);
			}
		}
	}
	return isElementVisible(el, {
		checkAncestorVisibility: false,
		checkDisabledFieldset: true,
		visibilityCache,
	});
}

const REQUIRED_LABEL_CLASS_RE = /(?:^|_)required(?:_|$)/i;

function elementHasRequiredMarker(labelEl: Element, checkComputedAfter: boolean): boolean {
	for (const cls of Array.from(labelEl.classList)) {
		if (REQUIRED_LABEL_CLASS_RE.test(cls)) {
			return true;
		}
	}

	if (!checkComputedAfter) {
		return false;
	}

	const win = getWindow(labelEl);
	if (typeof win.getComputedStyle === "function") {
		try {
			const afterContent = win.getComputedStyle(labelEl, "::after")?.content ?? "";
			if (
				afterContent &&
				afterContent !== "none" &&
				afterContent !== "normal" &&
				afterContent.includes("*")
			) {
				return true;
			}
		} catch {
			// Ignore getComputedStyle errors on pseudo-elements
		}
	}

	return false;
}

function hasRequiredShadowHost(el: Element): boolean {
	let current: Node | null = el;
	let depth = 0;

	while (current && depth < MAX_SHADOW_DOM_DEPTH) {
		const rootNode: Node | null =
			typeof current.getRootNode === "function" ? current.getRootNode() : null;
		if (!rootNode || rootNode.nodeType !== 11 || !("host" in rootNode)) {
			break;
		}
		const host: Element | undefined = (rootNode as ShadowRoot).host;
		if (!host) break;
		const hostRequiredAttr = host.getAttribute("required");
		if (
			(hostRequiredAttr !== null && hostRequiredAttr.toLowerCase() !== "false") ||
			host.getAttribute("aria-required")?.toLowerCase() === "true"
		) {
			return true;
		}
		current = host;
		depth += 1;
	}

	return false;
}

function hasRequiredLabelIndicator(
	el: Element,
	doc: Document,
	index?: DomScanIndex,
	kind?: FieldKind,
	groupElements?: readonly Element[],
): boolean {
	if (hasRequiredShadowHost(el)) {
		return true;
	}

	const candidates = new Set<Element>();
	const descriptor = createCompositeComboboxDescriptor(el, index?.visibilityCache);

	for (const node of descriptor.getElements()) {
		const inShadow = isInsideShadowRoot(node);

		const id = node.getAttribute("id");
		if (id) {
			const labelFor =
				!inShadow && index ? index.labelForElement.get(id) : findLabelForInRoot(node, id, doc);
			if (labelFor) candidates.add(labelFor);
		}

		const wrappingLabel = closestAcrossShadows(node, "label");
		if (wrappingLabel) candidates.add(wrappingLabel);

		const labelledBy = node.getAttribute("aria-labelledby");
		if (labelledBy) {
			for (const refId of labelledBy.split(/\s+/)) {
				const refEl = refId ? findElementByIdInRoot(node, refId, doc) : null;
				if (refEl) candidates.add(refEl);
			}
		}
	}

	const isIsolatedCheckbox = kind === "checkbox" && !closestAcrossShadows(el, YESNO_GROUP_SELECTOR);
	if (!isIsolatedCheckbox) {
		const fieldset = closestAcrossShadows(el, "fieldset");
		const directLegend = fieldset
			? Array.from(fieldset.children).find((child) => child.tagName.toLowerCase() === "legend")
			: undefined;
		const fieldsetLegend = directLegend ?? fieldset?.querySelector("legend") ?? null;
		if (fieldsetLegend) {
			const allowedElements = groupElements && groupElements.length > 0 ? groupElements : [el];
			if (
				kind === "radio" &&
				fieldset &&
				!hasUnrelatedFormControls(fieldset, allowedElements) &&
				(fieldsetLegend.textContent?.includes("*") ?? false)
			) {
				return true;
			}
			candidates.add(fieldsetLegend);
		}

		const wrapper = closestAcrossShadows(
			el,
			".field, .application-field, .application-question, .ashby-application-form-field-entry, .ant-form-item, fieldset, [class*='field']",
		);
		if (wrapper) {
			for (const labelEl of Array.from(
				wrapper.querySelectorAll(
					"label, legend, .application-label, .ant-form-item-label, [class*='label'], [class*='question-title']",
				),
			)) {
				if (!labelEl.contains(el)) {
					candidates.add(labelEl);
				}
			}
		}
	}

	const checkComputedAfter = index ? index.hasStylesheets : true;
	for (const candidate of candidates) {
		if (elementHasRequiredMarker(candidate, checkComputedAfter)) {
			return true;
		}
	}
	return false;
}

function resolveCheckboxLabelWithLegend(el: Element, ownLabel: string): string {
	const fieldset = closestAcrossShadows(el, "fieldset");
	if (!fieldset) return ownLabel;

	const legendEl =
		Array.from(fieldset.children).find((child) => child.tagName.toUpperCase() === "LEGEND") ??
		fieldset.querySelector("legend");
	const legendText = legendEl?.textContent?.trim() ?? "";
	if (!legendText) return ownLabel;
	if (!ownLabel) return legendText;

	const normLegend = normalizeLabel(legendText);
	const normOwn = normalizeLabel(ownLabel);
	if (normLegend && normOwn && (normOwn === normLegend || normOwn.includes(normLegend))) {
		return ownLabel;
	}

	return legendText.endsWith(":") ? `${legendText} ${ownLabel}` : `${legendText}: ${ownLabel}`;
}

function resolveExplicitFieldLabel(el: Element, doc: Document, index?: DomScanIndex): string {
	const inShadow = isInsideShadowRoot(el);
	const id = el.getAttribute("id");
	if (id) {
		if (!inShadow && index) {
			const indexedText = index.labelForText.get(id);
			if (indexedText) {
				return indexedText;
			}
		} else {
			const labelFor = findLabelForInRoot(el, id, doc);
			if (labelFor?.textContent?.trim()) {
				return labelFor.textContent.trim();
			}
		}
	}

	const wrappingLabel = el.closest("label");
	if (wrappingLabel) {
		const text = extractTextSkippingControls(wrappingLabel).trim();
		if (text) return text;
	}

	const labelledBy = el.getAttribute("aria-labelledby");
	if (labelledBy) {
		const texts = labelledBy
			.split(/\s+/)
			.map((refId) => findElementByIdInRoot(el, refId, doc)?.textContent?.trim() ?? "")
			.filter(Boolean);
		if (texts.length > 0) return texts.join(" ");
	}

	const ariaLabel = el.getAttribute("aria-label")?.trim();
	if (ariaLabel) return ariaLabel;

	// Check common ATS and UI framework field wrapper containers
	const wrapper = el.closest(
		".field, .application-field, .application-question, .ashby-application-form-field-entry, .ant-form-item, fieldset, [class*='field']",
	);
	if (wrapper) {
		const wrapperLabel = wrapper.querySelector(
			"label, legend, .application-label, .ant-form-item-label, [class*='label']",
		);
		if (wrapperLabel && !wrapperLabel.contains(el) && wrapperLabel.textContent?.trim()) {
			return wrapperLabel.textContent.trim();
		}
	}

	// If inside an open ShadowRoot (e.g. SmartRecruiters <spl-input label="First Name">),
	// check the shadow host for label attributes or outer label wrappers before placeholder/name.
	if (inShadow) {
		const rootNode = el.getRootNode() as ShadowRoot;
		const host = rootNode.host;
		if (host && host.nodeType === 1) {
			const hostLabel =
				host.getAttribute("label")?.trim() ||
				host.getAttribute("aria-label")?.trim() ||
				host.getAttribute("data-label")?.trim() ||
				"";
			if (hostLabel) return hostLabel;
			const resolvedHost = resolveFieldLabel(host, doc, index);
			if (resolvedHost) return resolvedHost;
		}
	}

	return "";
}

function resolveFieldLabel(el: Element, doc: Document, index?: DomScanIndex): string {
	const explicitLabel = resolveExplicitFieldLabel(el, doc, index);
	if (explicitLabel) return explicitLabel;

	// ARIA 1.1 composite combobox containers (e.g. <div role="combobox"><input ... /></div>)
	// may delegate labelling to their inner text input.
	const descriptor = createCompositeComboboxDescriptor(el, index?.visibilityCache);
	if (descriptor.innerInput) {
		const innerExplicitLabel = resolveExplicitFieldLabel(descriptor.innerInput, doc, index);
		if (innerExplicitLabel) return innerExplicitLabel;
	}

	const placeholder = descriptor.getPlaceholder().trim();
	if (placeholder) return placeholder;

	return descriptor.getName().trim() || descriptor.getId().trim();
}

const NATIVE_RADIO_WRAPPER_SELECTOR =
	".field, .application-field, .application-question, .ashby-application-form-field-entry, .ant-form-item, fieldset, [class*='field']";

const NATIVE_RADIO_LABEL_CANDIDATE_SELECTOR =
	"legend, label, .application-label, .ant-form-item-label, [class*='question-title'], [class*='label']";

function isRadioOptionLabelElement(
	candidate: Element,
	radioIds: ReadonlySet<string>,
	doc: Document,
): boolean {
	if (candidate.querySelector('input[type="radio"]')) {
		return true;
	}

	const forAttr = candidate.getAttribute("for");
	if (forAttr) {
		if (radioIds.has(forAttr)) {
			return true;
		}
		const target = findElementByIdInRoot(candidate, forAttr, doc);
		if (
			target &&
			target.tagName.toLowerCase() === "input" &&
			target.getAttribute("type")?.toLowerCase() === "radio"
		) {
			return true;
		}
	}

	return false;
}

function findLowestCommonAncestor(elements: readonly Element[]): Element | null {
	if (elements.length === 0) {
		return null;
	}
	let current: Element | null = elements[0] ?? null;
	while (current) {
		if (elements.every((node) => current?.contains(node))) {
			return current;
		}
		current = current.parentElement;
	}
	return null;
}

function isRadioLabelTraversalStop(el: Element, doc: Document): boolean {
	if (el === doc.body || el === doc.documentElement) {
		return true;
	}
	const tag = el.tagName.toLowerCase();
	return tag === "form" || tag === "body" || tag === "html";
}

function hasUnrelatedFormControls(
	container: Element,
	allowedElements: readonly Element[],
): boolean {
	const allowedSet = new Set<Element>(allowedElements);
	const controls = container.querySelectorAll(FORM_CONTROL_SELECTOR);
	for (const ctrl of Array.from(controls)) {
		if (allowedSet.has(ctrl)) {
			continue;
		}
		if (allowedElements.length > 0 && allowedElements.every((el) => ctrl.contains(el))) {
			continue;
		}
		if (allowedElements.some((el) => el.contains(ctrl))) {
			continue;
		}
		return true;
	}
	return false;
}

function resolveAriaRadioGroupLabel(el: Element, doc: Document): string {
	const labelledBy = el.getAttribute("aria-labelledby");
	if (labelledBy) {
		const texts = labelledBy
			.split(/\s+/)
			.map((refId) => findElementByIdInRoot(el, refId, doc)?.textContent?.trim() ?? "")
			.filter(Boolean);
		if (texts.length > 0) {
			return texts.join(" ");
		}
	}

	return el.getAttribute("aria-label")?.trim() ?? "";
}

function extractWrapperRadioQuestionLabel(
	wrapper: Element,
	radioIds: ReadonlySet<string>,
	doc: Document,
	excludeContaining?: Element,
): string {
	if (wrapper.tagName.toLowerCase() === "fieldset") {
		for (const child of Array.from(wrapper.children)) {
			if (
				child.tagName.toLowerCase() === "legend" &&
				(!excludeContaining || !child.contains(excludeContaining)) &&
				!isRadioOptionLabelElement(child, radioIds, doc)
			) {
				const legendText = child.textContent?.trim();
				if (legendText) {
					return legendText;
				}
			}
		}
	}

	const candidates = wrapper.querySelectorAll(NATIVE_RADIO_LABEL_CANDIDATE_SELECTOR);
	for (const candidate of Array.from(candidates)) {
		if (excludeContaining && candidate.contains(excludeContaining)) {
			continue;
		}
		const enclosingLabel = candidate.closest("label");
		if (
			isRadioOptionLabelElement(candidate, radioIds, doc) ||
			(enclosingLabel &&
				enclosingLabel !== candidate &&
				isRadioOptionLabelElement(enclosingLabel, radioIds, doc))
		) {
			continue;
		}

		const text = candidate.textContent?.trim();
		if (text) {
			return text;
		}
	}

	return "";
}

function resolveScopedRadioGroupAncestors(
	startEl: Element,
	allowedElements: readonly Element[],
	radioIds: ReadonlySet<string>,
	doc: Document,
	excludeContaining?: Element,
): string {
	// Pass 1: [role="radiogroup"] (aria-labelledby then aria-label) takes precedence over
	// wrappers and enclosing <fieldset> legends.
	let current: Element | null = startEl;
	while (current && !isRadioLabelTraversalStop(current, doc)) {
		if (hasUnrelatedFormControls(current, allowedElements)) {
			break;
		}
		if (current.getAttribute("role")?.toLowerCase() === "radiogroup") {
			const ariaGroupLabel = resolveAriaRadioGroupLabel(current, doc);
			if (ariaGroupLabel) {
				return ariaGroupLabel;
			}
		}
		current = current.parentElement;
	}

	// Pass 2: Walk upward through matching question wrappers and single-group <fieldset>s,
	// continuing upward if a wrapper only contains option labels.
	current = startEl;
	while (current && !isRadioLabelTraversalStop(current, doc)) {
		if (hasUnrelatedFormControls(current, allowedElements)) {
			break;
		}
		if (current.matches(NATIVE_RADIO_WRAPPER_SELECTOR)) {
			const wrapperLabel = extractWrapperRadioQuestionLabel(
				current,
				radioIds,
				doc,
				excludeContaining,
			);
			if (wrapperLabel) {
				return wrapperLabel;
			}
		}
		current = current.parentElement;
	}

	return "";
}

function resolveRadioShadowHostLabel(
	el: Element,
	doc: Document,
	index: DomScanIndex | undefined,
	depth = 0,
): string {
	if (depth >= MAX_SHADOW_DOM_DEPTH || !isInsideShadowRoot(el)) {
		return "";
	}

	const rootNode = el.getRootNode() as ShadowRoot;
	const host = rootNode.host;
	if (!host || host.nodeType !== 1) {
		return "";
	}

	const hostAttrLabel =
		host.getAttribute("label")?.trim() ||
		host.getAttribute("aria-label")?.trim() ||
		host.getAttribute("data-label")?.trim() ||
		"";
	if (hostAttrLabel) {
		return hostAttrLabel;
	}

	const hostInShadow = isInsideShadowRoot(host);
	const hostId = host.getAttribute("id");
	if (hostId) {
		if (!hostInShadow && index) {
			const indexedText = index.labelForText.get(hostId);
			if (indexedText) {
				return indexedText;
			}
		} else {
			const labelFor = findLabelForInRoot(host, hostId, doc);
			if (labelFor?.textContent?.trim()) {
				return labelFor.textContent.trim();
			}
		}
	}

	const wrappingLabel = host.closest("label");
	if (wrappingLabel) {
		const text = extractTextSkippingControls(wrappingLabel).trim();
		if (text) {
			return text;
		}
	}

	const hostAriaLabel = resolveAriaRadioGroupLabel(host, doc);
	if (hostAriaLabel) {
		return hostAriaLabel;
	}

	if (host.parentElement) {
		const outerWrapperLabel = resolveScopedRadioGroupAncestors(
			host.parentElement,
			[host],
			new Set<string>(),
			doc,
			host,
		);
		if (outerWrapperLabel) {
			return outerWrapperLabel;
		}
	}

	if (hostInShadow) {
		return resolveRadioShadowHostLabel(host, doc, index, depth + 1);
	}

	return "";
}

function resolveNativeRadioGroupLabel(
	el: Element,
	radios: readonly HTMLInputElement[],
	doc: Document,
	index: DomScanIndex | undefined,
	groupName: string,
): string {
	const groupElements: readonly Element[] = radios.length > 0 ? radios : [el];
	const radioIds = new Set<string>();
	for (const radio of radios) {
		const radioId = radio.getAttribute("id");
		if (radioId) {
			radioIds.add(radioId);
		}
	}

	const lca = findLowestCommonAncestor(groupElements);
	if (lca) {
		const resolved = resolveScopedRadioGroupAncestors(lca, groupElements, radioIds, doc);
		if (resolved) {
			return resolved;
		}
	}

	if (isInsideShadowRoot(el)) {
		const shadowHostLabel = resolveRadioShadowHostLabel(el, doc, index);
		if (shadowHostLabel) {
			return shadowHostLabel;
		}
	}

	return groupName;
}

function inferFieldKind(el: Element, adapter: AtsAdapter): FieldKind | null {
	const tag = el.tagName.toLowerCase();
	const role = el.getAttribute("role")?.toLowerCase();

	if (tag === "select") return "select";
	if (tag === "textarea") return "textarea";
	if (role === "radiogroup") return "radio";
	if (role === "checkbox") return "checkbox";

	if (tag === "input") {
		const rawType = el.getAttribute("type")?.trim().toLowerCase();
		const type = rawType || "text";
		if (
			type === "hidden" ||
			type === "submit" ||
			type === "button" ||
			type === "reset" ||
			type === "image"
		) {
			return null;
		}
		switch (type) {
			case "email":
				return "email";
			case "tel":
				return "tel";
			case "url":
				return "url";
			case "number":
				return "number";
			case "radio":
				return "radio";
			case "checkbox":
				return "checkbox";
			case "file":
				return "file";
			case "date":
			case "month":
				return "date";
			case "text":
			case "search":
				if (role === "combobox" || adapter.isReactSelect?.(el)) {
					return "combobox";
				}
				return "text";
			default:
				if (role === "combobox") {
					return "combobox";
				}
				return "text";
		}
	}

	if (
		role === "combobox" ||
		(tag === "button" && el.getAttribute("aria-haspopup")?.toLowerCase() === "listbox") ||
		adapter.isReactSelect?.(el)
	) {
		return "combobox";
	}

	return null;
}

function extractOptions(
	el: Element,
	kind: FieldKind,
	doc: Document,
	visibilityCache?: ElementVisibilityCache,
): string[] {
	if (kind === "select") {
		return Array.from((el as HTMLSelectElement).options)
			.map((opt) => opt.textContent?.trim() ?? opt.value)
			.filter((text) => text.length > 0 && !/^(select|choose|--)/i.test(text));
	}

	if (kind === "combobox") {
		const descriptor = createCompositeComboboxDescriptor(el, visibilityCache);
		const controlledTargets = descriptor.getControlledElements(doc);
		if (controlledTargets.length > 0) {
			const options: string[] = [];
			const seen = new Set<Element>();
			for (const target of controlledTargets) {
				if (target.matches('[role="option"], .ant-select-item-option') && !seen.has(target)) {
					seen.add(target);
					const text = target.textContent?.trim() ?? "";
					if (text) options.push(text);
				}
				for (const opt of Array.from(
					target.querySelectorAll('[role="option"], .ant-select-item-option'),
				)) {
					if (!seen.has(opt)) {
						seen.add(opt);
						const text = opt.textContent?.trim() ?? "";
						if (text) options.push(text);
					}
				}
			}
			return options;
		}
	}

	return [];
}

const PLACEHOLDER_VALUE_REGEX =
	/^(?:select(?:\s+one)?\.{0,3}|choose\.{0,3}|search(?:\s+for\s+\w+)?|--)$/i;

const COMBOBOX_CONTAINER_SELECTOR =
	'[data-automation-id="multiselectInputContainer"], .select__control, [class*="select__control"], [class*="select-control"], [class*="Control"], .select-shell, .select__container, [class*="select-container"], [class*="value-container"], .ant-select-selector, .ant-select';

const WORKDAY_MULTISELECT_CHIP_SELECTOR =
	'[data-automation-id="selectedItem"], [data-automation-id="promptOption"], [class*="multi-value__label"]';

const COMBOBOX_VALUE_CHIP_SELECTOR =
	'.select__single-value, [class*="single-value"], [class*="singleValue"], [class*="multi-value__label"], .ant-select-selection-item, [data-automation-id="selectedItem"], [data-automation-id="promptOption"]';

export interface ReadComboboxValueOptions {
	fallbackToTextContent?: boolean;
	filterInputPlaceholder?: boolean;
	visibilityCache?: ElementVisibilityCache;
}

export interface ReadFieldValueOptions {
	kind?: FieldKind;
	doc?: Document;
	checkboxFormat?: "boolean" | "yesNo";
	comboboxTextFallback?: boolean;
	ignoreEmptySelectValue?: boolean;
	visibilityCache?: ElementVisibilityCache;
}

export function isComboboxElement(el: Element): boolean {
	return (
		el.getAttribute("role")?.toLowerCase() === "combobox" ||
		el.getAttribute("aria-haspopup")?.toLowerCase() === "listbox" ||
		closestAcrossShadows(el, '[role="combobox"], button[aria-haspopup="listbox"]') !== null
	);
}

function resolveComboboxElement(el: Element): Element {
	return el.getAttribute("role")?.toLowerCase() === "combobox" ||
		el.getAttribute("aria-haspopup")?.toLowerCase() === "listbox"
		? el
		: (closestAcrossShadows(el, '[role="combobox"], button[aria-haspopup="listbox"]') ?? el);
}

function extractChipText(node: Element): string {
	const target = node.classList.contains("ant-select-selection-item")
		? (queryDeepSelector(node, ".ant-select-selection-item-content") ?? node)
		: node;
	return extractTextSkippingControls(target).trim();
}

function containsAcrossShadows(ancestor: Element, descendant: Element): boolean {
	if (ancestor.contains(descendant)) {
		return true;
	}
	let current: Element | null = descendant;
	let shadowCrossings = 0;
	const visited = new Set<Element>();
	while (current && !visited.has(current)) {
		visited.add(current);
		if (current.parentElement) {
			current = current.parentElement;
		} else {
			if (shadowCrossings >= MAX_SHADOW_DOM_DEPTH) {
				break;
			}
			const host = getParentOrHost(current);
			if (!host) {
				break;
			}
			shadowCrossings += 1;
			current = host;
		}
		if (current === ancestor) {
			return true;
		}
	}
	return false;
}

function filterOutNestedMatches(nodes: Element[]): Element[] {
	if (nodes.length <= 1) return nodes;
	return nodes.filter(
		(node) => !nodes.some((other) => other !== node && containsAcrossShadows(other, node)),
	);
}

/**
 * Shared combobox chip / single-value reader across Workday, React-Select, and Ant Design controls.
 * Returns all rendered non-placeholder values in DOM order.
 */
export function readComboboxRenderedValues(el: Element): string[] {
	const combobox = resolveComboboxElement(el);
	const multiselectContainer =
		combobox.getAttribute("data-automation-id")?.toLowerCase() === "multiselectinputcontainer"
			? combobox
			: closestAcrossShadows(combobox, '[data-automation-id="multiselectInputContainer"]');
	if (multiselectContainer) {
		const pillEls = filterOutNestedMatches(
			queryDeepSelectorAll(multiselectContainer, WORKDAY_MULTISELECT_CHIP_SELECTOR),
		);
		const sourceEls =
			pillEls.length > 0
				? pillEls
				: queryDeepSelectorAll(multiselectContainer, '[data-automation-id="selectedItemList"] li');
		const selectedTexts = sourceEls
			.map((node) => extractChipText(node))
			.filter((text) => text.length > 0 && !PLACEHOLDER_VALUE_REGEX.test(text));
		if (selectedTexts.length > 0) {
			return selectedTexts;
		}
	}

	const parent = getParentOrHost(combobox);
	const container =
		closestAcrossShadows(combobox, COMBOBOX_CONTAINER_SELECTOR) ??
		(parent ? getParentOrHost(parent) : null) ??
		parent;
	if (!container) return [];

	const valueEls = filterOutNestedMatches(
		queryDeepSelectorAll(container, COMBOBOX_VALUE_CHIP_SELECTOR),
	);
	return valueEls
		.map((node) => extractChipText(node))
		.filter((text) => text.length > 0 && !PLACEHOLDER_VALUE_REGEX.test(text));
}

export function readComboboxValue(el: Element, options?: ReadComboboxValueOptions): string {
	const fallbackToTextContent = options?.fallbackToTextContent ?? false;
	const filterInputPlaceholder = options?.filterInputPlaceholder ?? true;

	const renderedValues = readComboboxRenderedValues(el);
	if (renderedValues.length > 0) {
		return renderedValues.join(", ");
	}

	const combobox = resolveComboboxElement(el);

	if (combobox.tagName.toLowerCase() === "button") {
		const text = combobox.textContent?.trim() ?? "";
		if (text && !PLACEHOLDER_VALUE_REGEX.test(text)) {
			return text;
		}
		return "";
	}

	if ("value" in combobox && typeof (combobox as HTMLInputElement).value === "string") {
		const val = (combobox as HTMLInputElement).value.trim();
		if (val && (!filterInputPlaceholder || !PLACEHOLDER_VALUE_REGEX.test(val))) {
			return val;
		}
		return "";
	}

	const innerInput =
		createCompositeComboboxDescriptor(combobox, options?.visibilityCache).innerInput ??
		queryDeepSelector<HTMLInputElement>(combobox, COMPOSITE_COMBOBOX_INPUT_SELECTOR);
	if (innerInput && typeof innerInput.value === "string") {
		const val = innerInput.value.trim();
		if (val && (!filterInputPlaceholder || !PLACEHOLDER_VALUE_REGEX.test(val))) {
			return val;
		}
		if (!fallbackToTextContent) {
			return "";
		}
	}

	if (fallbackToTextContent) {
		const text = combobox.textContent?.trim() ?? "";
		if (text && (!filterInputPlaceholder || !PLACEHOLDER_VALUE_REGEX.test(text))) {
			return text;
		}
	}

	return "";
}

function extractAriaRadioLabel(el: Element): string {
	return (
		el.textContent?.trim() ||
		el.getAttribute("aria-label")?.trim() ||
		el.getAttribute("data-value")?.trim() ||
		""
	);
}

export function resolveInputLabelText(
	input: HTMLInputElement,
	doc: Document | null = input.ownerDocument,
	index?: DomScanIndex,
): string {
	const inputId = input.getAttribute("id");
	if (inputId) {
		if (!isInsideShadowRoot(input) && index) {
			const labelText = index.labelForText.get(inputId);
			if (labelText) return labelText;
		} else if (doc) {
			const labelFor = findLabelForInRoot(input, inputId, doc);
			const labelText = labelFor?.textContent?.trim();
			if (labelText) return labelText;
		}
	}

	const wrappingLabel = input.closest("label");
	if (wrappingLabel) {
		const text = extractTextSkippingControls(wrappingLabel).trim();
		if (text) return text;
	}

	const ariaLabelledBy = input.getAttribute("aria-labelledby");
	if (ariaLabelledBy && doc) {
		const texts = ariaLabelledBy
			.split(/\s+/)
			.map((refId) =>
				refId ? (findElementByIdInRoot(input, refId, doc)?.textContent?.trim() ?? "") : "",
			)
			.filter(Boolean);
		if (texts.length > 0) return texts.join(" ");
	}

	const ariaLabel = input.getAttribute("aria-label")?.trim();
	if (ariaLabel) return ariaLabel;

	return input.value.trim();
}

function readRadioGroupValueInternal(
	el: Element,
	doc: Document | null = el.ownerDocument,
	index?: DomScanIndex,
): string {
	if (
		el.getAttribute("role")?.toLowerCase() === "radiogroup" &&
		queryDeepSelectorAll(el, 'input[type="radio"]').length === 0
	) {
		const ariaRadios = queryDeepSelectorAll(el, '[role="radio"]');
		const checked = ariaRadios.find((r) => r.getAttribute("aria-checked") === "true");
		return checked ? extractAriaRadioLabel(checked) : "";
	}

	const radioEl = el as HTMLInputElement;
	const groupName = el.getAttribute("name") ?? "";
	const treeRoot = getTreeRoot(el, doc);
	const radios = groupName
		? index
			? (index.radiosByName.get(treeRoot)?.get(groupName) ?? [radioEl])
			: queryNamedRadiosForElement(el, groupName, doc)
		: [radioEl];
	const checked = radios.find((r) => r.checked);
	if (!checked) return "";

	return resolveInputLabelText(checked, doc, index);
}

const ATTACHMENT_CONTAINER_SELECTOR =
	'.field, [class*="file"], [class*="upload"], [class*="attachment"], fieldset, .application-field';

const ATTACHMENT_CHIP_SELECTOR = [
	'[data-testid*="file" i]',
	'[data-testid*="attachment" i]',
	'[data-automation-id*="file" i]',
	'[data-automation-id*="attachment" i]',
	'[class*="file-name" i]',
	'[class*="filename" i]',
	'[class*="fileName"]',
	'[class*="attachment-name" i]',
	'[class*="attached-file" i]',
	'[class*="uploaded-file" i]',
	'[class*="file-chip" i]',
	'[class*="attachment-chip" i]',
	".attachment",
	".file-item",
].join(", ");

const ATTACHMENT_CHIP_IGNORE_SELECTOR =
	'input, label, [class*="help" i], [class*="hint" i], [class*="description" i], [class*="instruction" i]';

const HELPER_TEXT_HINT_RE = /\b(?:upload|attach|example|e\.g\.|max|accept|format|allowed)\b/i;
const ATTACHMENT_FILENAME_EXT_RE = /\.(?:pdf|docx?|txt|rtf)\b/i;

export function findAttachmentContainer(el: Element): Element | null {
	return closestAcrossShadows(el, ATTACHMENT_CONTAINER_SELECTOR) ?? getParentOrHost(el);
}

export function getExplicitAttachmentChipNames(container: Element): string[] {
	const names: string[] = [];
	for (const chip of queryDeepSelectorAll<HTMLElement>(container, ATTACHMENT_CHIP_SELECTOR)) {
		if (chip.matches(ATTACHMENT_CHIP_IGNORE_SELECTOR)) {
			continue;
		}
		const dataName = chip.getAttribute("data-filename")?.trim().toLowerCase();
		if (dataName) {
			names.push(dataName);
		}
		const text = (chip.textContent ?? "").trim().toLowerCase();
		if (text && text.length <= 160 && !HELPER_TEXT_HINT_RE.test(text)) {
			names.push(text);
		}
	}
	return names;
}

function readAttachmentChipFileName(el: Element): string {
	const container = findAttachmentContainer(el);
	if (!container) return "";
	for (const chip of queryDeepSelectorAll<HTMLElement>(container, ATTACHMENT_CHIP_SELECTOR)) {
		if (chip.matches(ATTACHMENT_CHIP_IGNORE_SELECTOR)) {
			continue;
		}
		const dataName = chip.getAttribute("data-filename")?.trim();
		if (dataName) {
			return dataName;
		}
		const text = (chip.textContent ?? "").trim();
		if (
			text &&
			text.length <= 160 &&
			!HELPER_TEXT_HINT_RE.test(text) &&
			ATTACHMENT_FILENAME_EXT_RE.test(text)
		) {
			return text;
		}
	}
	return "";
}

export function readRadioGroupValue(el: Element, doc: Document | null = el.ownerDocument): string {
	return readRadioGroupValueInternal(el, doc);
}

export function readFieldValue(el: Element, options?: ReadFieldValueOptions): string {
	const kind = options?.kind;
	const doc = options?.doc ?? el.ownerDocument;
	const checkboxFormat = options?.checkboxFormat ?? "boolean";
	const comboboxTextFallback = options?.comboboxTextFallback ?? false;
	const ignoreEmptySelectValue = options?.ignoreEmptySelectValue ?? true;

	const tag = el.tagName.toLowerCase();
	const role = el.getAttribute("role")?.toLowerCase();
	const inputType = tag === "input" ? (el.getAttribute("type") ?? "text").toLowerCase() : "";

	if (kind === "combobox" || (!kind && isComboboxElement(el))) {
		return readComboboxValue(el, {
			fallbackToTextContent: comboboxTextFallback,
			visibilityCache: options?.visibilityCache,
		});
	}

	if (kind === "checkbox" || (!kind && (role === "checkbox" || inputType === "checkbox"))) {
		if (role === "checkbox") {
			const isChecked = el.getAttribute("aria-checked") === "true";
			if (checkboxFormat === "yesNo") {
				return isChecked ? "Yes" : "No";
			}
			return isChecked ? "true" : "";
		}
		const yesnoGroup = el.closest(YESNO_GROUP_SELECTOR);
		if (yesnoGroup) {
			const pressed = yesnoGroup.querySelector<HTMLElement>('button[aria-pressed="true"]');
			if (pressed) {
				const pressedText = pressed.textContent?.trim();
				if (pressedText) return pressedText;
				const dataOption = pressed.getAttribute("data-option");
				if (checkboxFormat === "yesNo") {
					return dataOption === "yes" ? "Yes" : "No";
				}
				return dataOption || "true";
			}
			return "";
		}
		const isChecked = (el as HTMLInputElement).checked;
		if (checkboxFormat === "yesNo") {
			return isChecked ? "Yes" : "No";
		}
		return isChecked ? "true" : "";
	}

	if (kind === "radio" || (!kind && (inputType === "radio" || role === "radiogroup"))) {
		return readRadioGroupValue(el, doc);
	}

	if (kind === "file" || (!kind && inputType === "file")) {
		const files = (el as HTMLInputElement).files;
		const inputFileName = files && files.length > 0 ? (files[0]?.name ?? "") : "";
		if (inputFileName) {
			return inputFileName;
		}
		return readAttachmentChipFileName(el);
	}

	if (kind === "select" || (!kind && tag === "select")) {
		const select = el as HTMLSelectElement;
		const selected = select.options[select.selectedIndex];
		if (!selected) {
			const raw = select.value.trim();
			if (ignoreEmptySelectValue && (!raw || PLACEHOLDER_VALUE_REGEX.test(raw))) return "";
			return raw;
		}
		const optValue = selected.value.trim();
		const optText = selected.textContent?.trim() ?? "";
		if (
			ignoreEmptySelectValue &&
			(!optValue ||
				PLACEHOLDER_VALUE_REGEX.test(optValue) ||
				(optText.length > 0 && PLACEHOLDER_VALUE_REGEX.test(optText)))
		) {
			return "";
		}
		return optText || optValue;
	}

	if ("value" in el && typeof (el as HTMLInputElement).value === "string") {
		return (el as HTMLInputElement).value.trim();
	}

	return "";
}

export const FORM_CONTROL_SELECTOR =
	'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="image"]), textarea, select, [role="combobox"], [role="checkbox"], [role="radiogroup"], button[aria-haspopup="listbox"]';

export function distillDom(doc: Document, url: string, frameId = 0): FrameScanSummary {
	const scanContext = createDeepDomScanContext(doc);
	const adapter = detectAdapter(url, doc, scanContext);
	const metadata = adapter.extractMetadata(url, doc, scanContext);
	const gate = detectCaptchaOrLoginWall(doc, scanContext);

	const rawControls = querySelectorAllInRoots(scanContext.roots, FORM_CONTROL_SELECTOR);
	const index = buildDomScanIndex(doc, scanContext);

	const fields: DetectedField[] = [];
	const seenRadioNames = new Map<ParentNode, Set<string>>();
	const seenElements = new Set<Element>();
	let counter = 0;
	let hasDocumentFileInput = false;

	const pushField = (params: {
		el: Element;
		kind: FieldKind;
		name: string;
		id?: string;
		automationId?: string;
		ariaLabel?: string;
		label: string;
		required: boolean;
		options: string[];
		currentValue: string;
		isEeo: boolean;
		placeholder?: string;
		accept?: string;
		maxLength?: number | null;
		isOpenEnded?: boolean;
	}): void => {
		counter += 1;
		const field: DetectedField = {
			fieldId: `f-${frameId}-${counter}`,
			frameId,
			name: params.name,
			id: params.id ?? params.el.getAttribute("id") ?? "",
			automationId: params.automationId ?? params.el.getAttribute("data-automation-id") ?? "",
			label: params.label,
			normalizedLabel: normalizeLabel(params.label),
			placeholder: params.placeholder ?? "",
			ariaLabel: params.ariaLabel ?? params.el.getAttribute("aria-label") ?? "",
			...(params.kind === "file" ? { accept: params.accept ?? "" } : {}),
			kind: params.kind,
			required: params.required,
			maxLength: params.maxLength ?? null,
			options: params.options,
			currentValue: params.currentValue,
			selector: buildDeepSelector(params.el, doc, MAX_SHADOW_DOM_DEPTH, index),
			isEeo: params.isEeo,
			isOpenEnded: params.isOpenEnded ?? false,
			filled: params.currentValue.length > 0,
			fillSource: "none",
		};
		if (params.kind === "file") {
			const ancestorTokens = collectFileAncestorTokens(params.el);
			const fileCategory = classifyFileField(field, { ancestorTokens });
			field.fileCategory = fileCategory;
			if (fileCategory !== "non_document") {
				hasDocumentFileInput = true;
			}
		}
		fields.push(field);
	};

	for (const el of rawControls) {
		if (seenElements.has(el)) continue;
		seenElements.add(el);

		const kind = inferFieldKind(el, adapter);
		if (!kind) continue;
		if (!isControlVisible(el, kind === "file", scanContext.visibilityCache)) continue;
		const compositeDescriptor =
			kind === "combobox"
				? createCompositeComboboxDescriptor(el, scanContext.visibilityCache)
				: null;
		if (compositeDescriptor?.innerInput) {
			seenElements.add(compositeDescriptor.innerInput);
		}
		if (
			compositeDescriptor
				? compositeDescriptor.isDisabled()
				: (el as HTMLInputElement).disabled ||
					el.getAttribute("aria-disabled")?.toLowerCase() === "true"
		) {
			continue;
		}

		// Deduplicate ARIA 1.1 composite comboboxes: when a text or combobox input is nested inside
		// a [role="combobox"] container, skip the inner input so only the combobox emits a field.
		if (
			el.tagName.toLowerCase() === "input" &&
			(kind === "text" || kind === "combobox") &&
			closestAcrossShadows(getParentOrHost(el), '[role="combobox"]')
		) {
			continue;
		}

		// Deduplicate radio groups by name and support ARIA radiogroups
		if (kind === "radio") {
			const isAriaRadioGroup = el.getAttribute("role")?.toLowerCase() === "radiogroup";
			if (isAriaRadioGroup) {
				// If the radiogroup wraps native radio inputs, let those inputs emit a single deduplicated field
				if (queryDeepSelectorAll(el, 'input[type="radio"]').length > 0) {
					continue;
				}

				const ariaRadios = queryDeepSelectorAll(el, '[role="radio"]');
				const options = ariaRadios.map((r) => extractAriaRadioLabel(r)).filter(Boolean);
				const currentValue = readRadioGroupValueInternal(el, doc, index);
				const groupName = el.getAttribute("name") ?? "";
				const groupLabel = resolveFieldLabel(el, doc, index) || groupName;
				const required =
					el.getAttribute("aria-required") === "true" ||
					ariaRadios.some((r) => r.getAttribute("aria-required") === "true") ||
					hasRequiredShadowHost(el) ||
					groupLabel.includes("*") ||
					hasRequiredLabelIndicator(
						el,
						doc,
						index,
						"radio",
						ariaRadios.length > 0 ? ariaRadios : [el],
					);

				pushField({
					el,
					kind: "radio",
					name: groupName,
					label: groupLabel,
					required,
					options,
					currentValue,
					isEeo: EEO_PATTERN.test(groupLabel) || EEO_PATTERN.test(groupName),
				});
				continue;
			}

			const groupName = el.getAttribute("name") ?? "";
			const treeRoot = getTreeRoot(el, doc);
			if (groupName) {
				let seenInRoot = seenRadioNames.get(treeRoot);
				if (seenInRoot?.has(groupName)) {
					continue;
				}
				if (!seenInRoot) {
					seenInRoot = new Set<string>();
					seenRadioNames.set(treeRoot, seenInRoot);
				}
				seenInRoot.add(groupName);
			}

			const radios = groupName
				? (index.radiosByName.get(treeRoot)?.get(groupName) ?? [el as HTMLInputElement])
				: [el as HTMLInputElement];

			const options = radios.map((r) => resolveInputLabelText(r, doc, index)).filter(Boolean);
			const currentValue = readRadioGroupValueInternal(el, doc, index);

			const groupLabel = resolveNativeRadioGroupLabel(el, radios, doc, index, groupName);
			const required =
				radios.some((r) => r.required || r.getAttribute("aria-required") === "true") ||
				groupLabel.includes("*") ||
				hasRequiredLabelIndicator(el, doc, index, "radio", radios);

			pushField({
				el,
				kind: "radio",
				name: groupName,
				label: groupLabel,
				required,
				options,
				currentValue,
				isEeo: EEO_PATTERN.test(groupLabel) || EEO_PATTERN.test(groupName),
			});
			continue;
		}

		const ownLabel = resolveFieldLabel(el, doc, index);
		const label = kind === "checkbox" ? resolveCheckboxLabelWithLegend(el, ownLabel) : ownLabel;
		const name = compositeDescriptor
			? compositeDescriptor.getName()
			: (el.getAttribute("name") ?? "");
		const id = compositeDescriptor ? compositeDescriptor.getId() : (el.getAttribute("id") ?? "");
		const automationId = compositeDescriptor
			? compositeDescriptor.getAutomationId()
			: (el.getAttribute("data-automation-id") ?? "");
		const ariaLabel = compositeDescriptor
			? compositeDescriptor.getAriaLabel()
			: (el.getAttribute("aria-label") ?? "");
		const placeholder = compositeDescriptor
			? compositeDescriptor.getPlaceholder()
			: (el.getAttribute("placeholder") ?? "");
		const accept = kind === "file" ? (el.getAttribute("accept") ?? "").trim() : undefined;
		const required = compositeDescriptor
			? compositeDescriptor.isRequired({
					label,
					hasRequiredLabel: (target) => hasRequiredLabelIndicator(target, doc, index, kind),
				})
			: (el as HTMLInputElement).required ||
				el.getAttribute("aria-required") === "true" ||
				(kind === "checkbox" ? ownLabel.includes("*") : label.includes("*")) ||
				hasRequiredLabelIndicator(el, doc, index, kind);

		const maxLenAttr = SCALAR_MAX_LENGTH_FIELD_KINDS.has(kind)
			? el.getAttribute("maxlength")
			: null;
		const parsedMaxLen = maxLenAttr ? Number.parseInt(maxLenAttr, 10) : Number.NaN;
		const maxLength = Number.isFinite(parsedMaxLen) && parsedMaxLen > 0 ? parsedMaxLen : null;

		const options = extractOptions(el, kind, doc, scanContext.visibilityCache);
		const currentValue = readFieldValue(el, {
			kind,
			doc,
			visibilityCache: scanContext.visibilityCache,
		});
		const combinedText = `${label} ${name} ${id}`;
		const isEeo = EEO_PATTERN.test(combinedText);
		const isOpenEnded =
			kind === "textarea" ||
			(OPEN_ENDED_ELIGIBLE_FIELD_KINDS.has(kind) && !isEeo && OPEN_ENDED_PATTERN.test(label));

		pushField({
			el,
			kind,
			name,
			id,
			automationId,
			ariaLabel,
			label,
			required,
			options,
			currentValue,
			isEeo,
			placeholder,
			accept,
			maxLength,
			isOpenEnded,
		});
	}

	return FrameScanSummarySchema.parse({
		frameId,
		url,
		atsPlatform: adapter.platform,
		company: metadata.company,
		role: metadata.role,
		jobKey: metadata.jobKey,
		jobDescription: metadata.jobDescription,
		fieldCount: fields.length,
		requiredCount: fields.filter((f) => f.required).length,
		hasFileInput: fields.some((f) => f.kind === "file"),
		hasDocumentFileInput,
		hasAttachmentChip: hasDocumentAttachmentChip(doc, scanContext),
		hasCaptcha: gate.hasCaptcha,
		hasLoginWall: gate.hasLoginWall,
		gateSeverity: gate.gateSeverity,
		gateReasons: gate.reasons,
		fields,
	});
}

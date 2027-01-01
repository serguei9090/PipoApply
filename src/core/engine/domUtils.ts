export interface ElementVisibilityCache {
	readonly computedVisibility: WeakMap<Element, number>;
	readonly hiddenNodes: Map<number, WeakMap<Element, boolean>>;
	readonly ancestorChains: Map<number, WeakMap<Element, boolean>>;
	readonly elementResults: Map<number, WeakMap<Element, boolean>>;
}

export function createElementVisibilityCache(): ElementVisibilityCache {
	return {
		computedVisibility: new WeakMap<Element, number>(),
		hiddenNodes: new Map<number, WeakMap<Element, boolean>>(),
		ancestorChains: new Map<number, WeakMap<Element, boolean>>(),
		elementResults: new Map<number, WeakMap<Element, boolean>>(),
	};
}

export interface ElementVisibilityOptions {
	checkSelf?: boolean;
	checkAncestors?: boolean;
	checkAriaHidden?: boolean;
	checkAncestorVisibility?: boolean;
	checkDisabledFieldset?: boolean;
	allowHiddenFileWrapper?: boolean;
	visibilityCache?: ElementVisibilityCache;
}

export const YESNO_GROUP_SELECTOR = '.ashby-application-form-input-yesno, [class*="yesno"]';
export const SHADOW_SELECTOR_DELIMITER = " >>> ";
export const MAX_SHADOW_DOM_DEPTH = 8;

export interface DeepDomScanContext {
	readonly roots: readonly ParentNode[];
	readonly visibilityCache?: ElementVisibilityCache;
}

export function createDeepDomScanContext(
	root: ParentNode,
	maxDepth = MAX_SHADOW_DOM_DEPTH,
): DeepDomScanContext {
	return {
		roots: [root, ...collectOpenShadowRoots(root, maxDepth)],
		visibilityCache: createElementVisibilityCache(),
	};
}

export function getWindow(node: Node): Window & typeof globalThis {
	return ((node as Document).defaultView ??
		node.ownerDocument?.defaultView ??
		globalThis) as unknown as Window & typeof globalThis;
}

export function escapeCssIdent(value: string): string {
	if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
		return CSS.escape(value);
	}
	return value.replace(/([^a-zA-Z0-9_-])/g, "\\$1");
}

/**
 * Escapes a string for safe interpolation inside a double-quoted CSS attribute
 * selector literal (e.g. `[name="..."]` or `label[for="..."]`).
 */
export function escapeCssAttrValue(value: string): string {
	return value.replace(/[\\"\0\n\r\f]/g, (ch) => {
		switch (ch) {
			case "\\":
				return "\\\\";
			case '"':
				return '\\"';
			case "\0":
				return "\ufffd";
			case "\n":
				return "\\a ";
			case "\r":
				return "\\d ";
			case "\f":
				return "\\c ";
			default:
				return ch;
		}
	});
}

function isShadowRootNode(node: Node | null | undefined): node is ShadowRoot {
	return Boolean(node && node.nodeType === 11 && "host" in node);
}

/**
 * Safely returns an element's open ShadowRoot, or null for light-DOM elements
 * and closed shadow roots.
 */
export function getOpenShadowRoot(el: Element): ShadowRoot | null {
	try {
		const root = (el as HTMLElement).shadowRoot ?? null;
		return isShadowRootNode(root) ? root : null;
	} catch {
		return null;
	}
}

/**
 * Returns the parent Element in the same tree, or the enclosing ShadowRoot.host
 * when crossing a Shadow DOM boundary.
 */
export function getParentOrHost(node: Node): Element | null {
	if ("parentElement" in node && (node as Element).parentElement) {
		return (node as Element).parentElement;
	}
	const parentNode = node.parentNode;
	if (isShadowRootNode(parentNode) && parentNode.host && parentNode.host.nodeType === 1) {
		return parentNode.host;
	}
	if (typeof node.getRootNode === "function") {
		const root = node.getRootNode();
		if (root !== node && isShadowRootNode(root) && root.host && root.host.nodeType === 1) {
			return root.host;
		}
	}
	return null;
}

/**
 * Finds the nearest ancestor (including `el` itself) matching `selector`,
 * crossing open `ShadowRoot` boundaries via `getParentOrHost` up to `maxDepth`.
 */
export function closestAcrossShadows<T extends Element = Element>(
	el: Element | null,
	selector: string,
	maxDepth = MAX_SHADOW_DOM_DEPTH,
): T | null {
	if (!el) return null;
	const trimmed = selector.trim();
	if (!trimmed) return null;

	let current: Element | null = el;
	let shadowCrossings = 0;
	const visited = new Set<Element>();

	while (current && !visited.has(current)) {
		visited.add(current);
		if (typeof current.matches === "function") {
			try {
				if (current.matches(trimmed)) {
					return current as T;
				}
			} catch {
				return null;
			}
		}

		if (current.parentElement) {
			current = current.parentElement;
			continue;
		}

		if (shadowCrossings >= maxDepth) {
			break;
		}
		const host = getParentOrHost(current);
		if (!host) {
			break;
		}
		shadowCrossings += 1;
		current = host;
	}

	return null;
}

/**
 * Collects enclosing ancestor ShadowRoots for `el` (innermost to outermost) up to `maxDepth`.
 */
export function collectAncestorShadowRoots(
	el: Element,
	maxDepth = MAX_SHADOW_DOM_DEPTH,
): ShadowRoot[] {
	const roots: ShadowRoot[] = [];
	const visited = new Set<ShadowRoot>();
	let current: Node | null = el;
	let depth = 0;

	while (current && depth < maxDepth) {
		const rootNode: Node | null =
			typeof current.getRootNode === "function" ? current.getRootNode() : null;
		if (!isShadowRootNode(rootNode) || visited.has(rootNode)) {
			break;
		}
		visited.add(rootNode);
		roots.push(rootNode);
		depth += 1;
		current = rootNode.host ?? null;
	}

	return roots;
}

function collectDirectShadowRoots(root: ParentNode): ShadowRoot[] {
	const found: ShadowRoot[] = [];
	if ("nodeType" in root && root.nodeType === 1) {
		const ownShadow = getOpenShadowRoot(root as Element);
		if (ownShadow) {
			found.push(ownShadow);
		}
	}
	const stack: Element[] = [];
	if ("children" in root && root.children) {
		for (let i = root.children.length - 1; i >= 0; i -= 1) {
			const child = root.children[i];
			if (child) stack.push(child);
		}
	}
	while (stack.length > 0) {
		const el = stack.pop();
		if (!el) continue;
		const shadow = getOpenShadowRoot(el);
		if (shadow) {
			found.push(shadow);
		}
		const children = el.children;
		for (let i = children.length - 1; i >= 0; i -= 1) {
			const child = children[i];
			if (child) stack.push(child);
		}
	}
	return found;
}

/**
 * Collects all reachable open ShadowRoots under `root` up to `maxDepth`.
 */
export function collectOpenShadowRoots(
	root: ParentNode,
	maxDepth = MAX_SHADOW_DOM_DEPTH,
): ShadowRoot[] {
	const roots: ShadowRoot[] = [];
	const visited = new Set<ShadowRoot>();

	const visit = (currentRoot: ParentNode, depth: number) => {
		if (depth >= maxDepth) return;
		for (const shadow of collectDirectShadowRoots(currentRoot)) {
			if (!visited.has(shadow)) {
				visited.add(shadow);
				roots.push(shadow);
				visit(shadow, depth + 1);
			}
		}
	};

	visit(root, 0);
	return roots;
}

/**
 * Registers `observer` on `shadow` if not already tracked in `observedRoots`.
 * Adds `shadow` to `observedRoots` before calling `observer.observe` and returns
 * `true` when `shadow` was newly registered (even if `observer.observe` throws).
 */
export function observeShadowRoot(
	observer: MutationObserver,
	shadow: ShadowRoot,
	observedRoots: WeakSet<Node>,
	options: MutationObserverInit,
): boolean {
	if (observedRoots.has(shadow)) return false;
	observedRoots.add(shadow);
	try {
		observer.observe(shadow, options);
	} catch {
		// Ignore unobservable shadow roots
	}
	return true;
}

/**
 * Registers `observer` on each untracked ShadowRoot in `shadows`.
 * Returns `true` if at least one new shadow root was registered.
 */
export function observeShadowRoots(
	observer: MutationObserver,
	shadows: readonly ShadowRoot[],
	observedRoots: WeakSet<Node>,
	options: MutationObserverInit,
): boolean {
	let addedAny = false;
	for (const shadow of shadows) {
		if (observeShadowRoot(observer, shadow, observedRoots, options)) {
			addedAny = true;
		}
	}
	return addedAny;
}

function resolvePiercingSelectorAll<T extends Element = Element>(
	root: ParentNode,
	segments: readonly string[],
	maxDepth: number,
): T[] {
	const results: T[] = [];
	const seen = new Set<Element>();

	const walk = (currentRoot: ParentNode, segIndex: number) => {
		const seg = segments[segIndex];
		if (!seg) return;
		let matches: Element[];
		try {
			matches = Array.from(currentRoot.querySelectorAll(seg));
		} catch {
			return;
		}
		const isLast = segIndex === segments.length - 1;
		if (isLast) {
			for (const match of matches) {
				if (!seen.has(match)) {
					seen.add(match);
					results.push(match as T);
				}
			}
			return;
		}
		if (segIndex >= maxDepth) return;
		for (const host of matches) {
			const shadow = getOpenShadowRoot(host);
			if (shadow) {
				walk(shadow, segIndex + 1);
			}
		}
	};

	walk(root, 0);
	return results;
}

function resolvePiercingSelectorFirst<T extends Element = Element>(
	root: ParentNode,
	segments: readonly string[],
	maxDepth: number,
): T | null {
	const walk = (currentRoot: ParentNode, segIndex: number): T | null => {
		const seg = segments[segIndex];
		if (!seg) return null;
		const isLast = segIndex === segments.length - 1;
		if (isLast) {
			try {
				return currentRoot.querySelector<T>(seg);
			} catch {
				return null;
			}
		}
		if (segIndex >= maxDepth) return null;
		let hosts: Element[];
		try {
			hosts = Array.from(currentRoot.querySelectorAll(seg));
		} catch {
			return null;
		}
		for (const host of hosts) {
			const shadow = getOpenShadowRoot(host);
			if (!shadow) continue;
			const found = walk(shadow, segIndex + 1);
			if (found) return found;
		}
		return null;
	};

	return walk(root, 0);
}

/**
 * Queries the first element matching `selector` across a pre-collected list of roots
 * (for example `[root, ...collectOpenShadowRoots(root)]`) without re-walking
 * the DOM for open ShadowRoots.
 */
export function querySelectorInRoots<T extends Element = Element>(
	roots: readonly ParentNode[],
	selector: string,
): T | null {
	const trimmed = selector.trim();
	if (!trimmed) return null;

	const visitedRoots = new Set<ParentNode>();
	for (const currentRoot of roots) {
		if (visitedRoots.has(currentRoot)) continue;
		visitedRoots.add(currentRoot);

		try {
			const match = currentRoot.querySelector<T>(trimmed);
			if (match) return match;
		} catch {
			// Skip roots where selector matching fails
		}
	}

	return null;
}

/**
 * Queries all elements matching `selector` across a pre-collected list of roots
 * (for example `[root, ...collectOpenShadowRoots(root)]`) without re-walking
 * the DOM for open ShadowRoots.
 */
export function querySelectorAllInRoots<T extends Element = Element>(
	roots: readonly ParentNode[],
	selector: string,
): T[] {
	const trimmed = selector.trim();
	if (!trimmed) return [];

	const results: T[] = [];
	const seen = new Set<Element>();
	const visitedRoots = new Set<ParentNode>();

	for (const currentRoot of roots) {
		if (visitedRoots.has(currentRoot)) continue;
		visitedRoots.add(currentRoot);

		try {
			for (const match of Array.from(currentRoot.querySelectorAll<T>(trimmed))) {
				if (!seen.has(match)) {
					seen.add(match);
					results.push(match);
				}
			}
		} catch {
			// Skip roots where selector matching fails
		}
	}

	return results;
}

/**
 * Queries all elements matching `selector` across light DOM and open Shadow DOM trees
 * (bounded by `maxDepth`), or resolves a `>>>`-delimited shadow-piercing selector.
 */
export function queryDeepSelectorAll<T extends Element = Element>(
	root: ParentNode,
	selector: string,
	maxDepth = MAX_SHADOW_DOM_DEPTH,
): T[] {
	const trimmed = selector.trim();
	if (!trimmed) return [];

	if (trimmed.includes(">>>")) {
		const segments = trimmed
			.split(/\s*>>>\s*/)
			.map((s) => s.trim())
			.filter(Boolean);
		if (segments.length === 0) return [];
		return resolvePiercingSelectorAll<T>(root, segments, maxDepth);
	}

	const results: T[] = [];
	const seen = new Set<Element>();
	const visitedRoots = new Set<ParentNode>();

	const visit = (currentRoot: ParentNode, depth: number) => {
		if (visitedRoots.has(currentRoot)) return;
		visitedRoots.add(currentRoot);

		try {
			for (const match of Array.from(currentRoot.querySelectorAll<T>(trimmed))) {
				if (!seen.has(match)) {
					seen.add(match);
					results.push(match);
				}
			}
		} catch {
			return;
		}

		if (depth >= maxDepth) return;
		for (const shadow of collectDirectShadowRoots(currentRoot)) {
			visit(shadow, depth + 1);
		}
	};

	visit(root, 0);
	return results;
}

/**
 * Resolves the first element matching `selector`, supporting `>>>`-delimited
 * shadow-piercing selectors as well as bounded open Shadow DOM traversal.
 */
export function queryDeepSelector<T extends Element = Element>(
	root: ParentNode,
	selector: string,
	maxDepth = MAX_SHADOW_DOM_DEPTH,
): T | null {
	const trimmed = selector.trim();
	if (!trimmed) return null;

	if (trimmed.includes(">>>")) {
		const segments = trimmed
			.split(/\s*>>>\s*/)
			.map((s) => s.trim())
			.filter(Boolean);
		if (segments.length === 0) return null;
		return resolvePiercingSelectorFirst<T>(root, segments, maxDepth);
	}

	try {
		const direct = root.querySelector<T>(trimmed);
		if (direct) return direct;
	} catch {
		return null;
	}

	const shadowRoots = collectOpenShadowRoots(root, maxDepth);
	for (const shadow of shadowRoots) {
		try {
			const match = shadow.querySelector<T>(trimmed);
			if (match) return match;
		} catch {
			return null;
		}
	}

	return null;
}

export interface SelectorUniquenessIndex {
	readonly idCounts: ReadonlyMap<string, number>;
	readonly tagNameCounts: ReadonlyMap<string, number>;
	readonly testIdCounts: ReadonlyMap<string, number>;
	readonly qaCounts: ReadonlyMap<string, number>;
}

function buildLocalUniqueSelector(
	el: Element,
	root: Document | ShadowRoot,
	docIndex?: SelectorUniquenessIndex,
): string {
	const activeIndex = docIndex && !isShadowRootNode(root) ? docIndex : undefined;

	const id = el.getAttribute("id");
	if (id) {
		const candidate = `#${escapeCssIdent(id)}`;
		if (activeIndex) {
			if (activeIndex.idCounts.get(id) === 1) {
				return candidate;
			}
		} else {
			try {
				if (root.querySelectorAll(candidate).length === 1) {
					return candidate;
				}
			} catch {
				// Fall through
			}
		}
	}

	const shadowDelimiterToken = SHADOW_SELECTOR_DELIMITER.trim();

	const name = el.getAttribute("name");
	const tag = el.tagName.toLowerCase();
	if (name && !name.includes(shadowDelimiterToken)) {
		const candidate = `${tag}[name="${escapeCssAttrValue(name)}"]`;
		if (activeIndex) {
			if (activeIndex.tagNameCounts.get(`${tag}\0${name}`) === 1) {
				return candidate;
			}
		} else {
			try {
				if (root.querySelectorAll(candidate).length === 1) {
					return candidate;
				}
			} catch {
				// Fall through
			}
		}
	}

	const testId = el.getAttribute("data-testid") ?? el.getAttribute("data-qa");
	if (testId && !testId.includes(shadowDelimiterToken)) {
		const attr = el.hasAttribute("data-testid") ? "data-testid" : "data-qa";
		const candidate = `[${attr}="${escapeCssAttrValue(testId)}"]`;
		if (activeIndex) {
			const count =
				attr === "data-testid"
					? activeIndex.testIdCounts.get(testId)
					: activeIndex.qaCounts.get(testId);
			if (count === 1) {
				return candidate;
			}
		} else {
			try {
				if (root.querySelectorAll(candidate).length === 1) {
					return candidate;
				}
			} catch {
				// Fall through
			}
		}
	}

	const parts: string[] = [];
	const nthChildParts: string[] = [];
	const docElement = "documentElement" in root ? root.documentElement : null;
	let current: Element | null = el;
	while (current && current.nodeType === 1 && current !== docElement) {
		const currTag = current.tagName.toLowerCase();
		const parent: Element | null = current.parentElement;
		if (!parent) {
			if (current.parentNode === root) {
				const topChildren = Array.from(root.children);
				const topSiblings = topChildren.filter((child) => child.tagName === current?.tagName);
				if (topSiblings.length > 1) {
					const idx = topSiblings.indexOf(current) + 1;
					parts.unshift(`${currTag}:nth-of-type(${idx})`);
				} else {
					parts.unshift(currTag);
				}
				const childIdx = topChildren.indexOf(current) + 1;
				nthChildParts.unshift(childIdx > 0 ? `${currTag}:nth-child(${childIdx})` : currTag);
			} else {
				parts.unshift(currTag);
				nthChildParts.unshift(currTag);
			}
			break;
		}
		const parentChildren = Array.from(parent.children);
		const siblings = parentChildren.filter((child) => child.tagName === current?.tagName);
		if (siblings.length === 1) {
			parts.unshift(currTag);
		} else {
			const idx = siblings.indexOf(current) + 1;
			parts.unshift(`${currTag}:nth-of-type(${idx})`);
		}
		const childIdx = parentChildren.indexOf(current) + 1;
		nthChildParts.unshift(childIdx > 0 ? `${currTag}:nth-child(${childIdx})` : currTag);
		current = parent;
	}

	const path = parts.join(" > ");
	if (isShadowRootNode(root) && path) {
		const matchesUniquely = (candidate: string): boolean => {
			try {
				const matches = root.querySelectorAll(candidate);
				return matches.length === 1 && matches[0] === el;
			} catch {
				return false;
			}
		};

		if (matchesUniquely(path)) {
			return path;
		}

		const anchored = `:host > ${path}`;
		if (matchesUniquely(anchored)) {
			return anchored;
		}

		const anchoredNthChild = `:host > ${nthChildParts.join(" > ")}`;
		if (matchesUniquely(anchoredNthChild)) {
			return anchoredNthChild;
		}

		return anchored;
	}

	return path;
}

/**
 * Builds a deterministic CSS selector for `el`, joining nested open ShadowRoot hops
 * with ` >>> ` so `queryDeepSelector(doc, selector)` resolves back to `el`.
 */
export function buildDeepSelector(
	el: Element,
	doc: Document,
	maxDepth = MAX_SHADOW_DOM_DEPTH,
	docIndex?: SelectorUniquenessIndex,
): string {
	const segments: string[] = [];
	let current: Element | null = el;
	let depth = 0;

	while (current && depth <= maxDepth) {
		const rootNode: Node = typeof current.getRootNode === "function" ? current.getRootNode() : doc;
		if (isShadowRootNode(rootNode)) {
			segments.unshift(buildLocalUniqueSelector(current, rootNode));
			current = rootNode.host ?? null;
			depth += 1;
		} else {
			segments.unshift(buildLocalUniqueSelector(current, doc, docIndex));
			break;
		}
	}

	return segments.join(SHADOW_SELECTOR_DELIMITER);
}

/**
 * Looks up an element by ID within `el`'s owning ShadowRoot and every ancestor
 * ShadowRoot (up to `MAX_SHADOW_DOM_DEPTH`), falling back to `doc.getElementById`.
 */
export function findElementByIdInRoot(el: Element, id: string, doc: Document): Element | null {
	if (!id) return null;
	for (const shadowRoot of collectAncestorShadowRoots(el)) {
		try {
			const inShadow =
				typeof shadowRoot.getElementById === "function"
					? shadowRoot.getElementById(id)
					: shadowRoot.querySelector(`#${escapeCssIdent(id)}`);
			if (inShadow) return inShadow;
		} catch {
			// Continue walking ancestor roots
		}
	}
	return doc.getElementById(id);
}

/**
 * Looks up `label[for="..."]` within `el`'s owning ShadowRoot and every ancestor
 * ShadowRoot (up to `MAX_SHADOW_DOM_DEPTH`), falling back to `doc`.
 */
export function findLabelForInRoot(el: Element, id: string, doc: Document): Element | null {
	if (!id) return null;
	const escapedAttr = escapeCssAttrValue(id);
	const selector = `label[for="${escapedAttr}"]`;
	for (const shadowRoot of collectAncestorShadowRoots(el)) {
		try {
			const inShadow = shadowRoot.querySelector(selector);
			if (inShadow) return inShadow;
		} catch {
			// Continue walking ancestor roots
		}
	}
	try {
		return doc.querySelector(selector);
	} catch {
		return null;
	}
}

/**
 * Returns the owning tree root (`ShadowRoot` or `Document`) for `el`,
 * falling back to `fallbackDoc` or `el.ownerDocument`.
 */
export function getTreeRoot(el: Element, fallbackDoc?: Document | null): ParentNode {
	if (typeof el.getRootNode === "function") {
		const root = el.getRootNode();
		if (root && (root.nodeType === 9 || isShadowRootNode(root))) {
			return root as Document | ShadowRoot;
		}
	}
	return fallbackDoc ?? el.ownerDocument ?? el;
}

/**
 * Queries named radio inputs strictly within a single tree root (`Document` or `ShadowRoot`),
 * without crossing into nested shadow roots.
 */
export function queryNamedRadiosInRoot(root: ParentNode, name: string): HTMLInputElement[] {
	if (!name) return [];
	const escaped = escapeCssIdent(name);
	try {
		const direct = Array.from(
			root.querySelectorAll<HTMLInputElement>(`input[type="radio"][name="${escaped}"]`),
		);
		if (direct.length > 0) {
			return direct;
		}
	} catch {
		// Fall back to unfiltered query below
	}
	try {
		return Array.from(root.querySelectorAll<HTMLInputElement>('input[type="radio"]')).filter(
			(radio) => radio.name === name,
		);
	} catch {
		return [];
	}
}

/**
 * Queries named radio inputs within `el`'s owning tree root (`ShadowRoot` or `Document`).
 */
export function queryNamedRadiosForElement(
	el: Element,
	name: string,
	fallbackDoc?: Document | null,
): HTMLInputElement[] {
	if (!name) return [];
	return queryNamedRadiosInRoot(getTreeRoot(el, fallbackDoc), name);
}

export function queryNamedRadios(doc: Document, name: string): HTMLInputElement[] {
	if (!name) return [];
	const escaped = escapeCssIdent(name);
	const direct = queryDeepSelectorAll<HTMLInputElement>(
		doc,
		`input[type="radio"][name="${escaped}"]`,
	);
	if (direct.length > 0) {
		return direct;
	}
	return queryDeepSelectorAll<HTMLInputElement>(doc, 'input[type="radio"]').filter(
		(radio) => radio.name === name,
	);
}

interface ReactValueTracker {
	getValue?: () => string;
	setValue?: (value: string) => void;
}

function invalidateReactValueTracker(
	element: HTMLElement,
	previousValue: string,
	nextValue: string,
): void {
	const tracker = (element as unknown as { _valueTracker?: ReactValueTracker })._valueTracker;
	if (!tracker || typeof tracker.setValue !== "function") {
		return;
	}
	const marker = previousValue !== nextValue ? previousValue : nextValue === "" ? "\u200B" : "";
	tracker.setValue(marker);
}

function dispatchComposedFocusEvent(
	target: HTMLElement,
	win: Window & typeof globalThis,
	type: "focus" | "focusin" | "blur" | "focusout",
	bubbles: boolean,
): void {
	const FocusEventCtor = win.FocusEvent;
	if (typeof FocusEventCtor === "function") {
		try {
			target.dispatchEvent(new FocusEventCtor(type, { bubbles, composed: true }));
			return;
		} catch {
			// Fall back to generic composed Event
		}
	}
	target.dispatchEvent(new win.Event(type, { bubbles, composed: true }));
}

function dispatchComposedInputEvent(
	target: HTMLElement,
	win: Window & typeof globalThis,
	data?: string | null,
): void {
	const InputEventCtor = win.InputEvent;
	if (typeof InputEventCtor === "function") {
		try {
			target.dispatchEvent(
				new InputEventCtor("input", {
					bubbles: true,
					composed: true,
					data: data ?? null,
					inputType: data === "" ? "deleteContentBackward" : "insertText",
				}),
			);
			return;
		} catch {
			// Fall back to generic composed Event
		}
	}
	target.dispatchEvent(new win.Event("input", { bubbles: true, composed: true }));
}

/**
 * React/Vue/Angular-safe native value setter.
 * Non-focus-stealing: dispatches synthetic composed focus/focusin/input/change/blur/focusout
 * events and invalidates React's internal `_valueTracker` without calling window.focus().
 */
export function setNativeValue(
	element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
	value: string,
): void {
	const win = getWindow(element);
	const tag = element.tagName.toLowerCase();

	let proto: object = win.HTMLInputElement.prototype;
	if (tag === "textarea") proto = win.HTMLTextAreaElement.prototype;
	else if (tag === "select") proto = win.HTMLSelectElement.prototype;

	const previousValue = element.value;
	dispatchComposedFocusEvent(element, win, "focus", false);
	dispatchComposedFocusEvent(element, win, "focusin", true);

	const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
	if (descriptor?.set) {
		descriptor.set.call(element, value);
	} else {
		element.value = value;
	}

	invalidateReactValueTracker(element, previousValue, value);

	dispatchComposedInputEvent(element, win, value);
	element.dispatchEvent(new win.Event("change", { bubbles: true, composed: true }));
	dispatchComposedFocusEvent(element, win, "blur", false);
	dispatchComposedFocusEvent(element, win, "focusout", true);
}

export function setCheckboxValue(input: HTMLInputElement, checked: boolean): void {
	const win = getWindow(input);
	dispatchComposedFocusEvent(input, win, "focus", false);
	dispatchComposedFocusEvent(input, win, "focusin", true);

	const descriptor = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "checked");
	if (descriptor?.set) {
		descriptor.set.call(input, checked);
	} else {
		input.checked = checked;
	}

	invalidateReactValueTracker(input, String(!checked), String(checked));

	// Dispatch a composed `click` Event (rather than MouseEvent) so React's delegated click ->
	// onChange handler runs with `input.checked === checked` without triggering native checkbox
	// activation behavior that would flip `checked` back or emit duplicate non-composed events.
	input.dispatchEvent(new win.Event("click", { bubbles: true, cancelable: true, composed: true }));
	dispatchComposedInputEvent(input, win, null);
	input.dispatchEvent(new win.Event("change", { bubbles: true, composed: true }));
	dispatchComposedFocusEvent(input, win, "blur", false);
	dispatchComposedFocusEvent(input, win, "focusout", true);
}

function hasActiveStylesheets(node: Element): boolean {
	if (typeof node.getRootNode === "function") {
		const root = node.getRootNode();
		if (isShadowRootNode(root)) {
			return true;
		}
	}
	const doc = node.ownerDocument as (Document & { adoptedStyleSheets?: readonly unknown[] }) | null;
	if (!doc) return true;
	if (doc.styleSheets && doc.styleSheets.length > 0) return true;
	if (doc.adoptedStyleSheets && doc.adoptedStyleSheets.length > 0) return true;
	return false;
}

function getSafeComputedStyle(node: Element): CSSStyleDeclaration | null {
	if (!hasActiveStylesheets(node)) {
		return null;
	}
	const win = getWindow(node);
	if (typeof win?.getComputedStyle !== "function") {
		return null;
	}
	try {
		return win.getComputedStyle(node) ?? null;
	} catch {
		return null;
	}
}

const COMPUTED_DISPLAY_NONE = 1;
const COMPUTED_VISIBILITY_HIDDEN = 2;

function getPartitionedCache(
	partitions: Map<number, WeakMap<Element, boolean>>,
	key: number,
): WeakMap<Element, boolean> {
	let map = partitions.get(key);
	if (!map) {
		map = new WeakMap<Element, boolean>();
		partitions.set(key, map);
	}
	return map;
}

function getComputedVisibilityFlags(node: Element, cache?: ElementVisibilityCache): number {
	if (cache) {
		const cached = cache.computedVisibility.get(node);
		if (cached !== undefined) {
			return cached;
		}
	}

	const computed = getSafeComputedStyle(node);
	let flags = 0;
	if (computed) {
		if (computed.display === "none") {
			flags |= COMPUTED_DISPLAY_NONE;
		}
		if (computed.visibility === "hidden") {
			flags |= COMPUTED_VISIBILITY_HIDDEN;
		}
	}

	cache?.computedVisibility.set(node, flags);
	return flags;
}

function isHiddenNode(
	node: Element,
	checkAriaHidden: boolean,
	checkVisibility: boolean,
	checkDisabledFieldset: boolean,
	ignoreInheritedVisibility = false,
	cache?: ElementVisibilityCache,
): boolean {
	let hiddenCache: WeakMap<Element, boolean> | undefined;
	if (cache) {
		const key =
			(checkAriaHidden ? 1 : 0) |
			(checkVisibility ? 2 : 0) |
			(checkDisabledFieldset ? 4 : 0) |
			(ignoreInheritedVisibility ? 8 : 0);
		hiddenCache = getPartitionedCache(cache.hiddenNodes, key);
		const cached = hiddenCache.get(node);
		if (cached !== undefined) {
			return cached;
		}
	}

	let hidden = false;
	if (node.hasAttribute("hidden")) {
		hidden = true;
	} else if (checkAriaHidden && node.getAttribute("aria-hidden") === "true") {
		hidden = true;
	} else {
		const style = (node as HTMLElement).style;
		if (style?.display === "none") {
			hidden = true;
		} else if (checkVisibility && style?.visibility === "hidden") {
			hidden = true;
		} else if (
			checkDisabledFieldset &&
			node.tagName.toUpperCase() === "FIELDSET" &&
			node.hasAttribute("disabled")
		) {
			hidden = true;
		} else {
			const computedFlags = getComputedVisibilityFlags(node, cache);
			if ((computedFlags & COMPUTED_DISPLAY_NONE) !== 0) {
				hidden = true;
			} else if (checkVisibility && (computedFlags & COMPUTED_VISIBILITY_HIDDEN) !== 0) {
				if (!ignoreInheritedVisibility) {
					hidden = true;
				} else {
					const parent = getParentOrHost(node);
					const parentFlags = parent ? getComputedVisibilityFlags(parent, cache) : 0;
					if ((parentFlags & COMPUTED_VISIBILITY_HIDDEN) === 0) {
						hidden = true;
					}
				}
			}
		}
	}

	hiddenCache?.set(node, hidden);
	return hidden;
}

const STRUCTURAL_HIDDEN_ANCESTOR_TAGS = new Set([
	"SECTION",
	"FORM",
	"MAIN",
	"BODY",
	"HTML",
	"FIELDSET",
	"DIALOG",
]);

const STRUCTURAL_HIDDEN_ROLES = new Set(["tabpanel", "dialog", "alertdialog"]);
const INACTIVE_STEP_HINT_RE =
	/(?:^|[\s_-])(?:step|wizard|tab[\s_-]?panel|tab[\s_-]?pane|modal|dialog|page)(?:$|[\s_-]|\d)/i;
const UPLOAD_CONTAINER_SELECTOR =
	'.field, [class*="file" i], [class*="upload" i], [class*="dropzone" i], [class*="drop-zone" i], [class*="attachment" i], .application-field, [data-testid*="upload" i], [data-testid*="dropzone" i], [data-automation-id*="file" i], [data-automation-id*="upload" i], [data-automation-id*="dropzone" i], label';
const UPLOAD_TRIGGER_SELECTOR =
	'button:not([disabled]), [role="button"]:not([aria-disabled="true"]), label, [class*="dropzone" i], [class*="drop-zone" i], [class*="upload" i]';

function isInactiveStepOrStructuralAncestor(node: Element): boolean {
	const tag = node.tagName?.toUpperCase() ?? "";
	if (STRUCTURAL_HIDDEN_ANCESTOR_TAGS.has(tag)) {
		return true;
	}
	const role = (node.getAttribute("role") ?? "").trim().toLowerCase();
	if (STRUCTURAL_HIDDEN_ROLES.has(role)) {
		return true;
	}
	if (node.hasAttribute("data-step")) {
		return true;
	}
	const automationId = node.getAttribute("data-automation-id") ?? "";
	if (/(?:page|step)/i.test(automationId)) {
		return true;
	}
	const idAndClass = `${node.getAttribute("id") ?? ""} ${node.getAttribute("class") ?? ""}`;
	return INACTIVE_STEP_HINT_RE.test(idAndClass);
}

function hasDisabledFieldsetAncestor(el: Element): boolean {
	let parent = getParentOrHost(el);
	while (parent) {
		if (parent.tagName?.toUpperCase() === "FIELDSET" && parent.hasAttribute("disabled")) {
			return true;
		}
		parent = getParentOrHost(parent);
	}
	return false;
}

function hasVisibleUploadContainerOrTrigger(
	el: Element,
	checkAncestorVisibility: boolean,
	checkDisabledFieldset: boolean,
	cache?: ElementVisibilityCache,
): boolean {
	if (checkDisabledFieldset && hasDisabledFieldsetAncestor(el)) {
		return false;
	}

	let hiddenAncestors = 0;
	let visibleContainer: Element | null = null;
	let parent = getParentOrHost(el);

	while (parent) {
		const tag = parent.tagName?.toUpperCase() ?? "";
		if (tag === "BODY" || tag === "HTML") {
			break;
		}
		const hidden = isHiddenNode(
			parent,
			true,
			checkAncestorVisibility,
			checkDisabledFieldset,
			false,
			cache,
		);
		if (hidden) {
			if (isInactiveStepOrStructuralAncestor(parent)) {
				return false;
			}
			hiddenAncestors += 1;
			if (hiddenAncestors > 4) {
				return false;
			}
		} else if (!visibleContainer && tag !== "FORM" && tag !== "MAIN") {
			visibleContainer = parent;
		}
		parent = getParentOrHost(parent);
	}

	const visibilityOpts: ElementVisibilityOptions = {
		checkAncestorVisibility,
		checkDisabledFieldset,
		visibilityCache: cache,
	};

	if (visibleContainer && isElementVisible(visibleContainer, visibilityOpts)) {
		if (visibleContainer.matches(UPLOAD_CONTAINER_SELECTOR)) {
			return true;
		}
		const triggers = Array.from(visibleContainer.querySelectorAll(UPLOAD_TRIGGER_SELECTOR));
		if (
			triggers.some(
				(trigger) =>
					trigger !== el &&
					!trigger.hasAttribute("disabled") &&
					isElementVisible(trigger, visibilityOpts),
			)
		) {
			return true;
		}
	}

	const inputId = el.getAttribute("id");
	if (inputId && el.ownerDocument) {
		const label = findLabelForInRoot(el, inputId, el.ownerDocument);
		if (label && isElementVisible(label, visibilityOpts)) {
			return true;
		}
	}

	return false;
}

function areAncestorsVisible(
	startAncestor: Element | null,
	checkAriaHidden: boolean,
	checkAncestorVisibility: boolean,
	checkDisabledFieldset: boolean,
	cache?: ElementVisibilityCache,
): boolean {
	if (!startAncestor) {
		return true;
	}

	if (!cache) {
		let current: Element | null = startAncestor;
		while (current) {
			if (isHiddenNode(current, checkAriaHidden, checkAncestorVisibility, checkDisabledFieldset)) {
				return false;
			}
			current = getParentOrHost(current);
		}
		return true;
	}

	const chainKey =
		(checkAriaHidden ? 1 : 0) | (checkAncestorVisibility ? 2 : 0) | (checkDisabledFieldset ? 4 : 0);
	const chainCache = getPartitionedCache(cache.ancestorChains, chainKey);

	const trail: Element[] = [];
	let current: Element | null = startAncestor;
	while (current) {
		const cached = chainCache.get(current);
		if (cached !== undefined) {
			for (const visited of trail) {
				chainCache.set(visited, cached);
			}
			return cached;
		}

		if (
			isHiddenNode(
				current,
				checkAriaHidden,
				checkAncestorVisibility,
				checkDisabledFieldset,
				false,
				cache,
			)
		) {
			chainCache.set(current, false);
			for (const visited of trail) {
				chainCache.set(visited, false);
			}
			return false;
		}

		trail.push(current);
		current = getParentOrHost(current);
	}

	for (const visited of trail) {
		chainCache.set(visited, true);
	}
	return true;
}

export function isElementVisible(el: Element, options: ElementVisibilityOptions = {}): boolean {
	const {
		checkSelf = true,
		checkAncestors = true,
		checkAriaHidden = true,
		checkAncestorVisibility = true,
		checkDisabledFieldset = false,
		allowHiddenFileWrapper = false,
		visibilityCache,
	} = options;

	let resultCache: WeakMap<Element, boolean> | undefined;
	if (visibilityCache) {
		const resultKey =
			(checkSelf ? 1 : 0) |
			(checkAncestors ? 2 : 0) |
			(checkAriaHidden ? 4 : 0) |
			(checkAncestorVisibility ? 8 : 0) |
			(checkDisabledFieldset ? 16 : 0) |
			(allowHiddenFileWrapper ? 32 : 0);
		resultCache = getPartitionedCache(visibilityCache.elementResults, resultKey);
		const cached = resultCache.get(el);
		if (cached !== undefined) {
			return cached;
		}
	}

	let visible = true;
	if (
		checkSelf &&
		isHiddenNode(
			el,
			checkAriaHidden,
			true,
			checkDisabledFieldset,
			!checkAncestors || !checkAncestorVisibility,
			visibilityCache,
		)
	) {
		visible = false;
	} else if (checkAncestors) {
		const parent = getParentOrHost(el);
		if (
			!areAncestorsVisible(
				parent,
				checkAriaHidden,
				checkAncestorVisibility,
				checkDisabledFieldset,
				visibilityCache,
			)
		) {
			visible = allowHiddenFileWrapper
				? hasVisibleUploadContainerOrTrigger(
						el,
						checkAncestorVisibility,
						checkDisabledFieldset,
						visibilityCache,
					)
				: false;
		}
	}

	resultCache?.set(el, visible);
	return visible;
}

export interface ClearScopedAttachmentChipOptions {
	targetSectionRe: RegExp;
	otherSectionRe?: RegExp;
	skipIfMatchesFileName?: string;
}

export interface HasScopedAttachmentChipOptions {
	targetSectionRe: RegExp;
	otherSectionRe?: RegExp;
	fileName: string;
}

const ATTACHMENT_FILENAME_RE = /\.(pdf|docx?|txt|rtf)$/i;
const ATTACHMENT_HELPER_TEXT_HINT_RE =
	/\b(?:upload|attach|example|e\.g\.|max|accept|format|allowed)\b/i;
const ATTACHMENT_CHIP_CHROME_SELECTOR = 'button, [role="button"], svg, [aria-hidden="true"]';
const DOCUMENT_ATTACHMENT_SECTION_RE = /\bresume\b|\bcv\b|\bcover[\s_-]*letter\b/i;
const EXCLUDED_ATTACHMENT_BUTTON_RE = /attach|upload|google drive|dropbox|enter manually|choose/i;
const REMOVE_ATTACHMENT_INDICATOR_RE = /remove|delete|clear|close/i;
const ATTACHMENT_CHIP_CANDIDATE_SELECTOR = "span, p, div, a, li";
const ATTACHMENT_CHIP_MAX_ANCESTOR_DEPTH = 4;
const ATTACHMENT_CHIP_STOP_TAGS = new Set(["form", "body", "html", "main"]);

interface WalkScopedAttachmentChipsOptions {
	targetSectionRe: RegExp;
	otherSectionRe?: RegExp;
	scanContext?: DeepDomScanContext;
	chipFilter?: (chipText: string) => boolean;
	onMatch: (match: { chipText: string; ancestor: Element }) => boolean | undefined;
}

/**
 * Extracts attachment chip text, preferring `data-filename` when present and otherwise
 * collecting non-chrome text while skipping nested button, SVG, and aria-hidden descendants.
 */
export function extractAttachmentChipText(node: Element): string {
	const dataFileName = node.getAttribute("data-filename")?.trim() ?? "";
	if (dataFileName) {
		return dataFileName;
	}
	const parts: string[] = [];
	const collect = (current: Node): void => {
		if (current.nodeType === 3) {
			const text = current.nodeValue ?? "";
			if (text) {
				parts.push(text);
			}
			return;
		}
		if (current.nodeType !== 1) {
			return;
		}
		const el = current as Element;
		if (el !== node && el.matches(ATTACHMENT_CHIP_CHROME_SELECTOR)) {
			return;
		}
		for (let i = 0; i < el.childNodes.length; i += 1) {
			const child = el.childNodes[i];
			if (child) {
				collect(child);
			}
		}
	};
	collect(node);
	return parts.join("").replace(/\s+/g, " ").trim();
}

export function readAttachmentChipFileName(node: Element): string | null {
	const dataFileName = node.getAttribute("data-filename")?.trim() ?? "";
	const hasValidDataFileName = Boolean(dataFileName && ATTACHMENT_FILENAME_RE.test(dataFileName));
	const chipText = hasValidDataFileName ? dataFileName : extractAttachmentChipText(node);
	if (!chipText || chipText.length > 140) return null;
	if (!hasValidDataFileName && ATTACHMENT_HELPER_TEXT_HINT_RE.test(chipText)) return null;
	if (!ATTACHMENT_FILENAME_RE.test(chipText)) return null;
	return chipText;
}

function isExplicitAttachmentRemoveButton(btn: Element): boolean {
	const ariaLabel = (btn.getAttribute("aria-label") ?? "").trim().toLowerCase();
	const title = (btn.getAttribute("title") ?? "").trim().toLowerCase();
	const text = (btn.textContent ?? "").trim().toLowerCase();
	const visibleAndAccessible = `${ariaLabel} ${title} ${text}`.trim();

	if (EXCLUDED_ATTACHMENT_BUTTON_RE.test(visibleAndAccessible)) {
		return false;
	}

	if (text === "×" || text === "x" || text === "✕" || text === "✖") {
		return true;
	}

	const testId = (btn.getAttribute("data-testid") ?? "").trim().toLowerCase();
	const className = (btn.getAttribute("class") ?? "").trim().toLowerCase();

	return (
		REMOVE_ATTACHMENT_INDICATOR_RE.test(ariaLabel) ||
		REMOVE_ATTACHMENT_INDICATOR_RE.test(title) ||
		REMOVE_ATTACHMENT_INDICATOR_RE.test(text) ||
		REMOVE_ATTACHMENT_INDICATOR_RE.test(testId) ||
		REMOVE_ATTACHMENT_INDICATOR_RE.test(className)
	);
}

function walkScopedAttachmentChips(
	root: ParentNode,
	options: WalkScopedAttachmentChipsOptions,
): boolean {
	const { targetSectionRe, otherSectionRe, scanContext, chipFilter, onMatch } = options;
	const candidates = scanContext
		? querySelectorAllInRoots<HTMLElement>(scanContext.roots, ATTACHMENT_CHIP_CANDIDATE_SELECTOR)
		: queryDeepSelectorAll<HTMLElement>(root, ATTACHMENT_CHIP_CANDIDATE_SELECTOR);

	for (const node of candidates) {
		if (node.children.length > 2) continue;
		const chipText = readAttachmentChipFileName(node);
		if (!chipText) continue;
		if (chipFilter && !chipFilter(chipText)) continue;

		let ancestor: Element | null = getParentOrHost(node);
		for (let depth = 0; depth < ATTACHMENT_CHIP_MAX_ANCESTOR_DEPTH && ancestor; depth += 1) {
			const tag = ancestor.tagName?.toLowerCase();
			if (tag && ATTACHMENT_CHIP_STOP_TAGS.has(tag)) {
				break;
			}
			const ctxText = (ancestor.textContent ?? "").toLowerCase();
			if (otherSectionRe?.test(ctxText)) {
				break;
			}
			if (targetSectionRe.test(ctxText)) {
				const result = onMatch({ chipText, ancestor });
				if (result !== undefined) {
					return result;
				}
			}
			ancestor = getParentOrHost(ancestor);
		}
	}

	return false;
}

/**
 * Checks whether any attached filename chip exists inside a resume/CV or cover-letter
 * section (traversing open Shadow DOM roots), ignoring unrelated filenames elsewhere on the page.
 */
export function hasDocumentAttachmentChip(
	root: ParentNode,
	scanContext?: DeepDomScanContext,
): boolean {
	return walkScopedAttachmentChips(root, {
		targetSectionRe: DOCUMENT_ATTACHMENT_SECTION_RE,
		scanContext,
		onMatch: () => true,
	});
}

/**
 * Checks whether an attached filename chip matching `fileName` exists inside the
 * target section (and outside `otherSectionRe`), traversing open Shadow DOM roots.
 */
export function hasScopedAttachmentChip(
	root: ParentNode,
	options: HasScopedAttachmentChipOptions,
): boolean {
	const { targetSectionRe, otherSectionRe, fileName } = options;
	const targetName = fileName.trim().toLowerCase();
	if (!targetName) {
		return false;
	}

	return walkScopedAttachmentChips(root, {
		targetSectionRe,
		otherSectionRe,
		chipFilter: (chipText) => chipText.toLowerCase().includes(targetName),
		onMatch: () => true,
	});
}

/**
 * Locates an attached filename chip in the target section (traversing open Shadow DOM
 * roots) and clicks its explicit remove/delete/clear/close button.
 *
 * Returns `true` if a remove button was clicked, or `false` otherwise (including when
 * `skipIfMatchesFileName` matches the already-attached filename in the target section).
 */
export function clearScopedAttachmentChip(
	root: ParentNode,
	options: ClearScopedAttachmentChipOptions,
): boolean {
	const { targetSectionRe, otherSectionRe, skipIfMatchesFileName } = options;
	const targetName = skipIfMatchesFileName?.trim().toLowerCase() ?? "";

	return walkScopedAttachmentChips(root, {
		targetSectionRe,
		otherSectionRe,
		onMatch: ({ chipText, ancestor }) => {
			if (targetName && chipText.toLowerCase().includes(targetName)) {
				return false;
			}
			const ancestorShadow = getOpenShadowRoot(ancestor);
			const buttons = [
				...queryDeepSelectorAll<HTMLElement>(ancestor, 'button, [role="button"]'),
				...(ancestorShadow
					? queryDeepSelectorAll<HTMLElement>(ancestorShadow, 'button, [role="button"]')
					: []),
			];
			const removeBtn = buttons.find(isExplicitAttachmentRemoveButton);
			if (removeBtn) {
				removeBtn.click();
				return true;
			}
			return undefined;
		},
	});
}

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { Toast } from "../../src/components/ui/Toast";
import { CandidateProfileSchema, ExtensionSettingsSchema } from "../../src/core/schema";
import { AiProvidersView } from "../../src/features/ai/components/AiProvidersView";
import { AllowedSitesView } from "../../src/features/permissions/components/AllowedSitesView";
import { SettingsView } from "../../src/features/settings/components/SettingsView";
import { ResumeVaultView } from "../../src/features/vault/components/ResumeVaultView";

const BANNED_JARGON = [
	"pdfjs-dist",
	"IndexedDB",
	"PDF blob",
	"BYOK",
	"chrome.storage.local",
	"Shadow DOM",
	"host permissions",
	"*://*",
];

async function flushMicrotasks() {
	await act(async () => {
		await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

describe("plain-language dashboard copy, AllowedSites Workday parity, and Toast behavior", () => {
	let happyWindow: Window;
	let container: HTMLDivElement;
	let root: Root | null = null;
	let createRootFn: typeof import("react-dom/client").createRoot;

	const originalGlobals = {
		window: globalThis.window,
		document: globalThis.document,
		navigator: globalThis.navigator,
		HTMLElement: globalThis.HTMLElement,
		HTMLInputElement: globalThis.HTMLInputElement,
		Event: globalThis.Event,
		chrome: (globalThis as Record<string, unknown>).chrome,
		IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
	};

	beforeEach(async () => {
		happyWindow = new Window({ url: "https://example.com/dashboard.html" });
		Object.assign(globalThis, {
			window: happyWindow,
			document: happyWindow.document,
			navigator: happyWindow.navigator,
			HTMLElement: happyWindow.HTMLElement,
			HTMLInputElement: happyWindow.HTMLInputElement,
			Event: happyWindow.Event,
			IS_REACT_ACT_ENVIRONMENT: true,
		});
		container = document.createElement("div");
		document.body.appendChild(container);
		const reactDomClient = await import("react-dom/client");
		createRootFn = reactDomClient.createRoot;
	});

	afterEach(async () => {
		if (root) {
			await act(async () => {
				root?.unmount();
			});
			root = null;
		}
		container.remove();
		await happyWindow.close();
		Object.assign(globalThis, originalGlobals);
	});

	function assertNoJargon(text: string) {
		for (const term of BANNED_JARGON) {
			expect(text).not.toContain(term);
		}
	}

	it("renders ResumeVaultView and ResumeUploadDropzone without engineering jargon", async () => {
		const profile = CandidateProfileSchema.parse({
			variants: [
				{
					id: "v-1",
					name: "Backend Resume",
					fileName: "backend.pdf",
					mimeType: "application/pdf",
					sizeBytes: 2048,
					blobKey: "blob-1",
					summary: "",
					skills: [],
					rawText: "",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		});
		const settings = ExtensionSettingsSchema.parse({});

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<ResumeVaultView profile={profile} settings={settings} onProfileChange={() => {}} />,
			);
		});

		const text = container.textContent ?? "";
		expect(text).toContain("saved privately on this device");
		expect(text).toContain("PDFs are read on this device and saved privately in your browser");
		assertNoJargon(text);

		// Open overflow menu, then open delete confirmation dialog and ensure it avoids "PDF blob"
		const moreBtn = container.querySelector(
			'button[aria-label="More options for Backend Resume"]',
		) as HTMLButtonElement | null;
		expect(moreBtn).not.toBeNull();
		await act(async () => {
			moreBtn?.click();
		});

		const deleteBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
			btn.textContent?.includes("Delete"),
		);
		expect(deleteBtn).toBeDefined();
		await act(async () => {
			deleteBtn?.click();
		});
		const dialogText = container.textContent ?? "";
		expect(dialogText).toContain("attached PDF file");
		assertNoJargon(dialogText);
	});

	it("renders AiProvidersView and SettingsView in plain language", async () => {
		const settings = ExtensionSettingsSchema.parse({});

		root = createRootFn(container);
		await act(async () => {
			root?.render(<AiProvidersView settings={settings} onSettingsChange={() => {}} />);
		});
		const aiText = container.textContent ?? "";
		expect(aiText).toContain("Saved privately on this device");
		assertNoJargon(aiText);

		await act(async () => {
			root?.render(
				<SettingsView
					settings={settings}
					onSettingsChange={() => {}}
					onDataReloaded={async () => {}}
					quarantines={[]}
				/>,
			);
		});
		const settingsText = container.textContent ?? "";
		expect(settingsText).toContain("Show floating assistant badge on application pages");
		expect(settingsText).toContain("Greenhouse");
		expect(settingsText).toContain("Lever");
		expect(settingsText).toContain("Ashby");
		expect(settingsText).toContain("Workday");
		assertNoJargon(settingsText);
	});

	it("lists Greenhouse, Lever, Ashby, and Workday in AllowedSitesView and preserves custom origin revocation", async () => {
		let origins = [
			"*://*.greenhouse.io/*",
			"*://*.lever.co/*",
			"*://*.ashbyhq.com/*",
			"*://*.myworkdayjobs.com/*",
			"https://careers.acme.com/*",
		];
		const revoked: string[] = [];

		(globalThis as Record<string, unknown>).chrome = {
			permissions: {
				getAll: async () => ({ origins }),
				remove: async (req: { origins?: string[] }) => {
					const target = req.origins?.[0];
					if (target) {
						revoked.push(target);
						origins = origins.filter((o) => o !== target);
					}
					return true;
				},
			},
		};

		root = createRootFn(container);
		await act(async () => {
			root?.render(<AllowedSitesView />);
		});
		await flushMicrotasks();

		const text = container.textContent ?? "";
		expect(text).toContain("Greenhouse");
		expect(text).toContain("Lever");
		expect(text).toContain("Ashby");
		expect(text).toContain("Workday");
		expect(text).toContain("https://careers.acme.com/*");
		assertNoJargon(text);

		const revokeBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
			btn.textContent?.includes("Revoke"),
		);
		expect(revokeBtn).toBeDefined();
		await act(async () => {
			revokeBtn?.click();
		});
		await flushMicrotasks();

		const confirmRevokeBtn = Array.from(container.querySelectorAll("button")).find(
			(btn) => btn.textContent?.trim() === "Revoke Access",
		);
		expect(confirmRevokeBtn).toBeDefined();
		await act(async () => {
			confirmRevokeBtn?.click();
		});
		await flushMicrotasks();

		expect(revoked).toEqual(["https://careers.acme.com/*"]);
		expect(container.textContent ?? "").toContain("Revoked access for https://careers.acme.com/*");
		expect(container.textContent ?? "").toContain("No custom sites granted yet");
	});

	it("wraps Toast messages without truncate, keeps danger toasts sticky, and auto-dismisses info/success at 3500ms", async () => {
		const scheduledDelays: number[] = [];
		const originalSetTimeout = happyWindow.setTimeout.bind(happyWindow);
		happyWindow.setTimeout = ((fn: () => void, delay?: number) => {
			scheduledDelays.push(delay ?? 0);
			return originalSetTimeout(fn, delay);
		}) as unknown as typeof happyWindow.setTimeout;

		let dismissed = 0;
		const longError =
			"Anthropic rejected your API key (401). Check your key in AI Providers settings. Details: Invalid x-api-key header.";

		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<Toast
					message={longError}
					variant="danger"
					onDismiss={() => {
						dismissed++;
					}}
				/>,
			);
		});

		const alertEl = container.querySelector('[role="alert"]');
		expect(alertEl).not.toBeNull();
		expect(alertEl?.innerHTML).not.toContain("truncate");
		expect(alertEl?.textContent).toContain(longError);
		// Danger toast must NOT schedule an auto-dismiss timer by default
		expect(scheduledDelays).toEqual([]);

		const dismissBtn = container.querySelector('button[aria-label="Dismiss notification"]');
		expect(dismissBtn).not.toBeNull();
		await act(async () => {
			(dismissBtn as HTMLButtonElement).click();
		});
		expect(dismissed).toBe(1);

		// Info and success toasts keep 3500ms auto-dismiss
		await act(async () => {
			root?.render(<Toast message="Saved." variant="success" onDismiss={() => {}} />);
		});
		await act(async () => {
			root?.render(<Toast message="Scanning..." variant="info" onDismiss={() => {}} />);
		});
		expect(scheduledDelays).toEqual([3500, 3500]);

		// Optional action button renders and invokes callback
		let undone = 0;
		await act(async () => {
			root?.render(
				<Toast
					message='Dismissed "Senior Frontend Engineer".'
					variant="info"
					durationMs={5000}
					action={{
						label: "Undo",
						onClick: () => {
							undone += 1;
						},
					}}
					onDismiss={() => {}}
				/>,
			);
		});
		const undoBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
			(btn) => btn.textContent?.trim() === "Undo",
		);
		expect(undoBtn).toBeDefined();
		await act(async () => {
			undoBtn?.click();
		});
		expect(undone).toBe(1);
		expect(scheduledDelays).toEqual([3500, 3500, 5000]);
	});

	it("renders an optional Toast action button with focus-visible ring, invokes onClick, and resets the timer when message or action changes", async () => {
		const scheduledDelays: number[] = [];
		const clearedTimers: unknown[] = [];
		const originalSetTimeout = happyWindow.setTimeout.bind(happyWindow);
		const originalClearTimeout = happyWindow.clearTimeout.bind(happyWindow);
		happyWindow.setTimeout = ((fn: () => void, delay?: number) => {
			scheduledDelays.push(delay ?? 0);
			return originalSetTimeout(fn, delay);
		}) as unknown as typeof happyWindow.setTimeout;
		happyWindow.clearTimeout = ((id: Parameters<typeof happyWindow.clearTimeout>[0]) => {
			clearedTimers.push(id);
			return originalClearTimeout(id);
		}) as unknown as typeof happyWindow.clearTimeout;

		const stableOnDismiss = () => {};
		let undoClicks = 0;

		root = createRootFn(container);
		await act(async () => {
			root?.render(<Toast message="Saved." variant="info" onDismiss={stableOnDismiss} />);
		});

		// Without action prop, only the close button is rendered
		const initialButtons = Array.from(container.querySelectorAll<HTMLButtonElement>("button"));
		expect(initialButtons.length).toBe(1);
		expect(initialButtons[0]?.getAttribute("aria-label")).toBe("Dismiss notification");
		expect(scheduledDelays).toEqual([3500]);

		// With action prop and 6000ms duration, renders native action button next to close button
		const firstAction = {
			label: "Undo",
			onClick: () => {
				undoClicks += 1;
			},
		};
		await act(async () => {
			root?.render(
				<Toast
					message='Dismissed "Role A".'
					variant="info"
					durationMs={6000}
					action={firstAction}
					onDismiss={stableOnDismiss}
				/>,
			);
		});

		const buttonsWithAction = Array.from(container.querySelectorAll<HTMLButtonElement>("button"));
		expect(buttonsWithAction.length).toBe(2);
		const actionBtn = buttonsWithAction[0];
		expect(actionBtn?.type).toBe("button");
		expect(actionBtn?.textContent).toBe("Undo");
		expect(actionBtn?.className).toContain("focus-visible:outline-[var(--color-focus-ring)]");
		expect(buttonsWithAction[1]?.getAttribute("aria-label")).toBe("Dismiss notification");
		expect(scheduledDelays).toEqual([3500, 6000]);

		await act(async () => {
			actionBtn?.click();
		});
		expect(undoClicks).toBe(1);

		// Back-to-back dismissal with new message and action resets the countdown even with stable onDismiss
		const clearedBeforeSecond = clearedTimers.length;
		await act(async () => {
			root?.render(
				<Toast
					message='Dismissed "Role B".'
					variant="info"
					durationMs={6000}
					action={{ label: "Undo", onClick: () => {} }}
					onDismiss={stableOnDismiss}
				/>,
			);
		});
		expect(scheduledDelays).toEqual([3500, 6000, 6000]);
		expect(clearedTimers.length).toBeGreaterThan(clearedBeforeSecond);
	});

	it("keeps actionable Toast persistent by default without scheduling any auto-dismiss timer", async () => {
		const scheduledDelays: number[] = [];
		const originalSetTimeout = happyWindow.setTimeout.bind(happyWindow);
		happyWindow.setTimeout = ((fn: () => void, delay?: number) => {
			scheduledDelays.push(delay ?? 0);
			return originalSetTimeout(fn, delay);
		}) as unknown as typeof happyWindow.setTimeout;

		let undone = 0;
		let dismissed = 0;
		root = createRootFn(container);
		await act(async () => {
			root?.render(
				<Toast
					message='Removed "Acme Corp" from queue.'
					variant="success"
					action={{
						label: "Undo",
						onClick: () => {
							undone += 1;
						},
					}}
					onDismiss={() => {
						dismissed += 1;
					}}
				/>,
			);
		});

		expect(scheduledDelays).toEqual([]);
		expect(dismissed).toBe(0);

		const undoBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
			(btn) => btn.textContent?.trim() === "Undo",
		);
		expect(undoBtn).toBeDefined();
		await act(async () => {
			undoBtn?.click();
		});
		expect(undone).toBe(1);
	});

	it("pauses non-actionable Toast timers on hover, focus, and hidden tab visibility, then resumes remaining time", async () => {
		let now = 10_000;
		const originalDateNow = Date.now;
		Date.now = () => now;

		type ScheduledEntry = { id: number; fn: () => void; delay: number; cleared: boolean };
		let nextTimerId = 1;
		const scheduled: ScheduledEntry[] = [];
		happyWindow.setTimeout = ((fn: () => void, delay?: number) => {
			const entry: ScheduledEntry = {
				id: nextTimerId++,
				fn,
				delay: delay ?? 0,
				cleared: false,
			};
			scheduled.push(entry);
			return entry.id as unknown as ReturnType<typeof happyWindow.setTimeout>;
		}) as unknown as typeof happyWindow.setTimeout;
		happyWindow.clearTimeout = ((id: unknown) => {
			const entry = scheduled.find((item) => item.id === id);
			if (entry) entry.cleared = true;
		}) as unknown as typeof happyWindow.clearTimeout;

		let visibilityState: DocumentVisibilityState = "visible";
		Object.defineProperty(document, "visibilityState", {
			configurable: true,
			get: () => visibilityState,
		});

		let dismissed = 0;
		try {
			root = createRootFn(container);
			await act(async () => {
				root?.render(
					<Toast
						message="Saved."
						variant="success"
						onDismiss={() => {
							dismissed += 1;
						}}
					/>,
				);
			});

			expect(scheduled.map((s) => s.delay)).toEqual([3500]);
			expect(scheduled[0]?.cleared).toBe(false);

			// Hover after 1000ms -> pauses with 2500ms remaining
			now += 1000;
			const toastEl = container.querySelector<HTMLElement>('[role="status"]');
			const dismissBtn = container.querySelector<HTMLButtonElement>(
				'button[aria-label="Dismiss notification"]',
			);
			expect(toastEl).not.toBeNull();
			expect(dismissBtn).not.toBeNull();

			await act(async () => {
				toastEl?.dispatchEvent(
					new happyWindow.MouseEvent("mouseover", { bubbles: true }) as unknown as Event,
				);
			});
			expect(scheduled[0]?.cleared).toBe(true);

			// Focus inside while hovered -> leaving hover must keep timer paused until focus also leaves
			now += 500;
			await act(async () => {
				dismissBtn?.focus();
			});
			await act(async () => {
				toastEl?.dispatchEvent(
					new happyWindow.MouseEvent("mouseout", { bubbles: true }) as unknown as Event,
				);
			});
			expect(scheduled.length).toBe(1);

			// Blur out -> resumes with remaining 2500ms
			now += 500;
			await act(async () => {
				dismissBtn?.blur();
			});
			expect(scheduled.length).toBe(2);
			expect(scheduled[1]?.delay).toBe(2500);

			// Hide tab after 1200ms -> pauses with 1300ms remaining
			now += 1200;
			visibilityState = "hidden";
			await act(async () => {
				document.dispatchEvent(new happyWindow.Event("visibilitychange") as unknown as Event);
			});
			expect(scheduled[1]?.cleared).toBe(true);

			// Return to tab -> resumes with 1300ms remaining
			now += 5000;
			visibilityState = "visible";
			await act(async () => {
				document.dispatchEvent(new happyWindow.Event("visibilitychange") as unknown as Event);
			});
			expect(scheduled.length).toBe(3);
			expect(scheduled[2]?.delay).toBe(1300);

			// Trigger final timeout callback
			await act(async () => {
				scheduled[2]?.fn();
			});
			expect(dismissed).toBe(1);
		} finally {
			Date.now = originalDateNow;
		}
	});

	it("dismisses Toast on Escape when focused inside and restores focus without dropping to document.body", async () => {
		const main = document.createElement("main");
		const triggerBtn = document.createElement("button");
		triggerBtn.type = "button";
		triggerBtn.textContent = "Remove item";
		main.appendChild(triggerBtn);
		const toastHost = document.createElement("div");
		main.appendChild(toastHost);
		container.appendChild(main);

		triggerBtn.focus();
		expect(document.activeElement).toBe(triggerBtn);

		let dismissed = 0;
		root = createRootFn(toastHost);
		await act(async () => {
			root?.render(
				<Toast
					message='Removed "Role A" from queue.'
					variant="success"
					action={{ label: "Undo", onClick: () => {} }}
					onDismiss={() => {
						dismissed += 1;
						root?.render(null);
					}}
				/>,
			);
		});

		const undoBtn = Array.from(toastHost.querySelectorAll<HTMLButtonElement>("button")).find(
			(btn) => btn.textContent?.trim() === "Undo",
		);
		expect(undoBtn).toBeDefined();
		if (!undoBtn) return;

		await act(async () => {
			undoBtn.focus();
		});
		expect(document.activeElement).toBe(undoBtn);

		// Press Escape while focused inside Toast -> dismisses and restores focus to triggerBtn
		await act(async () => {
			undoBtn?.dispatchEvent(
				new happyWindow.KeyboardEvent("keydown", {
					key: "Escape",
					bubbles: true,
					cancelable: true,
				}) as unknown as Event,
			);
		});
		expect(dismissed).toBe(1);
		expect(document.activeElement).toBe(triggerBtn);

		// When previous trigger is removed from DOM before dismissal, restores focus to safe <main> fallback (not document.body)
		await act(async () => {
			root?.render(
				<Toast
					message='Removed "Role B" from queue.'
					variant="success"
					action={{ label: "Undo", onClick: () => {} }}
					onDismiss={() => {
						dismissed += 1;
						root?.render(null);
					}}
				/>,
			);
		});
		const dismissBtn = toastHost.querySelector<HTMLButtonElement>(
			'button[aria-label="Dismiss notification"]',
		);
		expect(dismissBtn).not.toBeNull();
		await act(async () => {
			dismissBtn?.focus();
		});
		triggerBtn.remove();

		await act(async () => {
			dismissBtn?.dispatchEvent(
				new happyWindow.KeyboardEvent("keydown", {
					key: "Escape",
					bubbles: true,
					cancelable: true,
				}) as unknown as Event,
			);
		});
		expect(dismissed).toBe(2);
		expect(document.activeElement).toBe(main);
		expect(document.activeElement).not.toBe(document.body);
	});
});

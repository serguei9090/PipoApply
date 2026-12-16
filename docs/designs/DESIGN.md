# PipoApply — UI & Visual Design System (`DESIGN.md`)

> **Historical Snapshot:** This document captures the initial UI and visual design specification and is preserved for historical context. For the current UI and runtime architecture, see [`src/entrypoints/README.md`](../../src/entrypoints/README.md) and [`src/entrypoints/sidepanel/README.md`](../../src/entrypoints/sidepanel/README.md).
>
> **Key drifts from the shipped implementation:**
> - **Design tokens & Shadow DOM CSS (Sections 2–3):** `src/styles/tokens.css` starts with `@import "tailwindcss";` for the Vite-built Side Panel and Dashboard; `src/entrypoints/contentOverlay.tsx` strips `@import` rules via regex before passing the stylesheet to `CSSStyleSheet.prototype.replaceSync()`.
> - **Overlay vs. Side Panel actions (Section 5.3):** Inline focused-field `+ Save` / `✨ Ask AI` chips next to page inputs were not shipped. `src/entrypoints/contentOverlay.tsx` renders the collapsible bottom-right status pill, while custom-field save, update, and AI drafting actions are handled in the Side Panel by `src/entrypoints/sidepanel/FieldAssistantCard.tsx`.

* **Author:** serguei9090
* **Date:** 2026-12-15
* **Scope:** Side Panel, Full-Page Extension Dashboard, and In-Page Shadow DOM Overlay.

---

## 1. Design Principles & Theme Strategy

1. **Light-First with Dark Mode Toggle:** Most ATS portals (Greenhouse, Lever, Ashby, Workday) render on white backgrounds. PipoApply defaults to Light Mode so the Side Panel sits cleanly next to live forms, while supporting Dark Mode via `prefers-color-scheme` and a manual toggle persisted in `chrome.storage.local` (`settings.theme: "system" | "light" | "dark"`).
2. **Single Source of Truth for Colors:** Every color, radius, spacing, and typography token lives in **`src/styles/tokens.css`**. Editing a hex value in `tokens.css` updates the Side Panel, the Full-Page Dashboard, and the Shadow DOM Overlay simultaneously.
3. **Calm, High-Contrast Information Density:** The Side Panel is ~380px wide. Avoid decorative gradients, oversized hero banners, or crowded badges. Maintain WCAG AA contrast (`>= 4.5:1` for body text, `>= 3:1` for UI controls).
4. **Clear Separation Between Local & AI Actions:** Deterministic local actions use **Deep Teal** (`--color-primary`); AI-assisted actions (`✨ Ask AI`) strictly use **Indigo** (`--color-ai`) so the user can always tell local fills apart from LLM drafts.

---

## 2. Single-File Design Token System (`src/styles/tokens.css`)

`src/styles/tokens.css` defines CSS custom properties on both `:root` (Side Panel & Dashboard) and `:host` (Shadow DOM Overlay), plus Tailwind v4 `@theme` bindings.

```css
/* src/styles/tokens.css — Single Source of Truth for PipoApply */

:root,
:host {
  /* Neutrals — Cool Slate (Light) */
  --bg-canvas: #f8fafc;
  --bg-surface: #ffffff;
  --bg-subtle: #f1f5f9;
  --border-default: #e2e8f0;
  --border-strong: #cbd5e1;
  --text-primary: #0f172a;
  --text-secondary: #475569;
  --text-muted: #64748b;

  /* Brand Primary — Deep Teal */
  --color-primary: #0f766e;
  --color-primary-hover: #115e59;
  --color-primary-soft: #f0fdfa;
  --color-primary-text: #ffffff;

  /* Semantic: Success / Filled / Submitted — Emerald */
  --color-success: #15803d;
  --color-success-soft: #f0fdf4;
  --color-success-border: #bbf7d0;

  /* Semantic: Warning / Missing Required / Duplicate / Needs Check — Amber */
  --color-warning: #b45309;
  --color-warning-soft: #fffbeb;
  --color-warning-border: #fde68a;

  /* Semantic: Danger / Error / CAPTCHA Blocked — Rose */
  --color-danger: #be123c;
  --color-danger-soft: #fff1f2;
  --color-danger-border: #fecdd3;

  /* Semantic: AI Action Only (Phase 2) — Indigo */
  --color-ai: #4338ca;
  --color-ai-hover: #3730a3;
  --color-ai-soft: #eef2ff;
  --color-ai-border: #c7d2fe;

  /* Focus & Elevation */
  --color-focus-ring: #0f766e;
  --shadow-sm: 0 1px 2px rgba(15, 23, 42, 0.06);
  --shadow-md: 0 4px 12px rgba(15, 23, 42, 0.1);
  --shadow-overlay: 0 8px 24px rgba(15, 23, 42, 0.16);

  /* Typography */
  --font-sans: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  --font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;

  /* Radius & Layering */
  --radius-sm: 6px;
  --radius-md: 8px;
  --radius-lg: 12px;
  --radius-full: 9999px;
  --z-overlay: 2147483640;
}

[data-theme="dark"],
:host([data-theme="dark"]) {
  /* Neutrals — Cool Slate (Dark) */
  --bg-canvas: #0b1120;
  --bg-surface: #111827;
  --bg-subtle: #1e293b;
  --border-default: #1e293b;
  --border-strong: #334155;
  --text-primary: #f1f5f9;
  --text-secondary: #94a3b8;
  --text-muted: #64748b;

  /* Brand Primary — Teal */
  --color-primary: #14b8a6;
  --color-primary-hover: #2dd4bf;
  --color-primary-soft: rgba(20, 184, 166, 0.14);
  --color-primary-text: #042f2e;

  /* Semantic States (Dark) */
  --color-success: #22c55e;
  --color-success-soft: rgba(34, 197, 94, 0.14);
  --color-success-border: rgba(34, 197, 94, 0.35);

  --color-warning: #f59e0b;
  --color-warning-soft: rgba(245, 158, 11, 0.14);
  --color-warning-border: rgba(245, 158, 11, 0.35);

  --color-danger: #f43f5e;
  --color-danger-soft: rgba(244, 63, 94, 0.14);
  --color-danger-border: rgba(244, 63, 94, 0.35);

  --color-ai: #818cf8;
  --color-ai-hover: #a5b4fc;
  --color-ai-soft: rgba(129, 140, 248, 0.16);
  --color-ai-border: rgba(129, 140, 248, 0.35);

  --color-focus-ring: #2dd4bf;
  --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.3);
  --shadow-md: 0 4px 12px rgba(0, 0, 0, 0.45);
  --shadow-overlay: 0 8px 24px rgba(0, 0, 0, 0.6);
}

/* Tailwind v4 @theme bridge (for Side Panel & Dashboard) */
@theme {
  --color-canvas: var(--bg-canvas);
  --color-surface: var(--bg-surface);
  --color-subtle: var(--bg-subtle);
  --color-border: var(--border-default);
  --color-border-strong: var(--border-strong);
  --color-ink: var(--text-primary);
  --color-ink-secondary: var(--text-secondary);
  --color-ink-muted: var(--text-muted);

  --color-brand: var(--color-primary);
  --color-brand-hover: var(--color-primary-hover);
  --color-brand-soft: var(--color-primary-soft);

  --color-ok: var(--color-success);
  --color-warn: var(--color-warning);
  --color-err: var(--color-danger);
  --color-ai-accent: var(--color-ai);

  --font-sans: var(--font-sans);
  --font-mono: var(--font-mono);
}
```

---

## 3. Shadow DOM Isolation & Theme Propagation

Content scripts inject PipoApply's UI into a dedicated closed/open Shadow Root (`#pipoapply-overlay-host`) so host ATS CSS never bleeds in and PipoApply styles never mutate the host page.

1. **CSS Injection:** `esbuild` bundles `src/styles/tokens.css` and `src/entrypoints/overlay.css` as raw CSS strings (`loader: { ".css": "text" }`). At mount time, the content script constructs `CSSStyleSheet` instances via `replaceSync()` and assigns them to `shadowRoot.adoptedStyleSheets`.
2. **Theme Sync:** The host element `<div id="pipoapply-overlay-host">` sets `data-theme="light"` or `data-theme="dark"` based on `settings.theme` (resolved against `window.matchMedia("(prefers-color-scheme: dark)")` when set to `"system"`). A `chrome.storage.onChanged` listener updates `data-theme` live across all open tabs whenever the user toggles theme.

---

## 4. 3-Layer Component Hierarchy

PipoApply follows the **3-Layer Component Hierarchy** (no 5-layer Atomic Design folders). Target 300–400 lines per UI file; keep parsers, matchers, and formatters in pure `utils/` modules.

### Layer 1: Primitives (`src/components/ui/`)
100% domain-agnostic, zero Chrome storage calls, zero business logic:
* `Button.tsx` (variants: `primary`, `secondary`, `ghost`, `danger`, `ai`; sizes: `sm`, `md`)
* `Input.tsx` & `Textarea.tsx` (label, error state, monospace option)
* `Select.tsx` (native accessible `<select>` wrapper)
* `Badge.tsx` (variants: `neutral`, `primary`, `success`, `warning`, `danger`, `ai`)
* `Card.tsx` (surface container with border and optional header/footer slots)
* `Switch.tsx` (accessible toggle)
* `Toast.tsx` (ephemeral confirmation banner)
* `Modal.tsx` (focus-trapped dialog)

### Layer 2: Shared Composites (`src/components/common/`)
Reusable cross-feature patterns:
* `PageHeader.tsx` (title, subtitle, right-aligned action slot)
* `EmptyState.tsx` (icon, concise explanation, primary CTA)
* `ConfirmDialog.tsx` (destructive action confirmation)
* `DataTable.tsx` (sortable/filterable table for History and Dictionary)
* `StatusPill.tsx` (maps `filled | submitted | interview | rejected | archived | needs_check` to semantic tokens)
* `PrivacyBadge.tsx` (shows `100% Local` in Emerald or `AI Active: <Provider>` in Indigo)

### Layer 3: Domain / Feature Components (`src/features/<feature>/components/`)
Colocated by feature:
* `src/features/profile/components/` — `ProfileForm.tsx`, `ExperienceList.tsx`, `EducationList.tsx`, `EeoSection.tsx`
* `src/features/vault/components/` — `ResumeVaultView.tsx`, `VariantCard.tsx`, `ResumeUploadDropzone.tsx`
* `src/features/dictionary/components/` — `DictionaryView.tsx`, `DictionaryRow.tsx`
* `src/features/history/components/` — `HistoryView.tsx`, `DuplicateWarningBanner.tsx`
* `src/features/permissions/components/` — `AllowedSitesView.tsx`
* `src/features/settings/components/` — `SettingsView.tsx`, `JsonBackupPanel.tsx`
* `src/features/ai/components/` *(Phase 2)* — `AiProvidersView.tsx`, `OllamaCorsHelper.tsx`
* `src/features/queue/components/` *(Phase 3)* — `TabQueueView.tsx`
* `src/features/aggregator/components/` *(Phase 4)* — `JobAggregatorView.tsx`

---

## 5. Surface Layouts & Interaction Specs

### 5.1 Chrome Side Panel (`sidepanel.html`, ~380px width)
Vertical single-column layout, scrollable body, sticky header:
1. **Top Bar:** PipoApply wordmark, `PrivacyBadge` (`100% Local`), Theme toggle button, and **"Open Dashboard"** icon button (`chrome.tabs.create({ url: chrome.runtime.getURL("dashboard.html") })`).
2. **Page Detection Card:** Shows detected ATS badge (`Greenhouse`, `Lever`, `Ashby`, `Workday`, or `Custom Site`) + page company/role title. If on an unpermitted custom domain, shows a 1-click **"Allow This Site & Scan"** button.
3. **Duplicate Warning Banner (Conditional, Amber):** Shown immediately if canonical `url` / `jobKey` or `(company, role)` matches `history` (e.g., *"Already filled on 2026-12-12 (Submitted)"*).
4. **Active Resume Variant Selector:** Dropdown of saved `ResumeVariant`s with attached PDF filename preview (`Resume_Senior_Analytics.pdf`).
5. **Primary Action Area:**
   * Full-width Deep Teal **"Fill Page"** button (`Button variant="primary"`).
   * While running: live progress bar (`Filling 12 / 18 fields...`) + **"Cancel"** button.
6. **Missing / Manual Fields List:** Compact clickable list of required or low-confidence unfilled fields (e.g., custom React-Select dropdowns, open-ended questions). Clicking an item scrolls the page directly to that input and focuses it.
7. **Application Status Footer:** Shows current status (`Not Logged` / `Filled` / `Submitted`) + 1-click **"Mark Submitted"** button.

### 5.2 Full-Page Extension Dashboard (`dashboard.html`)
Two-column layout (`220px` fixed left sidebar + fluid main workspace, max-width `1040px`):
* **Sidebar Sections:**
  1. `Profile` (Master candidate info: personal, work auth, experience, education, EEO)
  2. `Resume Vault` (Upload PDF / `.md`, manage named variants, set active default)
  3. `Dictionary` (Search, edit, or delete saved Q&A mappings)
  4. `History` (Filterable table of filled/submitted applications, status editor, delete)
  5. `Allowed Sites` (View and revoke granted `optional_host_permissions` custom domains)
  6. `AI Providers` *(Phase 2 — visible as "Coming in Phase 2" or unlocked in Phase 2)*
  7. `Tab Queue` *(Phase 3)*
  8. `Job Aggregator` *(Phase 4)*
  9. `Backup & Settings` (Theme toggle, JSON Export / Import database, reset)

### 5.3 In-Page Shadow DOM Overlay
Minimal footprint so it never blocks ATS submit buttons or form inputs:
* **Floating Status Pill (bottom-right, collapsible):** Shows `PipoApply: 14/16 filled` or `2 required left`. Clicking expands a tiny action strip (`Jump to Next Missing`, `Dismiss`).
* **Focused-Field Inline Chips:** Rendered **only** next to the currently focused or recently edited unfilled input (never spammed across all 30 fields):
  * **`+ Save` (Neutral/Teal):** Shown on short factual inputs/selects/radios (< 160 chars) after the user enters or selects a value.
  * **`✨ Ask AI` (Indigo, Phase 2):** Shown on focused `<textarea>` or open-ended text inputs when an AI provider is configured.

---

## 6. Accessibility Checklist
* All interactive elements use native `<button>`, `<input>`, `<select>`, `<a href>` with visible `:focus-visible` outlines (`2px solid var(--color-focus-ring)`).
* Fill progress updates use `aria-live="polite"`; error/CAPTCHA alerts use `role="alert"`.
* Respect `@media (prefers-reduced-motion: reduce)` by disabling progress/toast transitions.
* Never rely on color alone for status — pair Emerald/Amber/Rose badges with explicit text labels (`Filled`, `Submitted`, `Duplicate`, `Needs Check`).

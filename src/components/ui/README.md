# UI Primitives (`src/components/ui`)

## Overview
Domain-agnostic, accessible UI building blocks styled with Tailwind utility classes and CSS custom properties (`--radius-*`, `--shadow-*`, `--color-*`). All primitives are re-exported from `index.ts` and contain zero application state, network calls, or domain logic.

## Interface
Barrel re-exports in `index.ts`:
- `Badge.tsx:Badge`, `Badge.tsx:BadgeProps`, `Badge.tsx:BadgeVariant` — Inline status/tag pill (`"neutral" | "primary" | "success" | "warning" | "danger" | "ai"`) with optional leading `icon`.
- `Button.tsx:Button`, `Button.tsx:ButtonProps`, `Button.tsx:ButtonSize`, `Button.tsx:ButtonVariant` — Native `<button>` defaulting to `type="button"`, supporting `variant` (`"primary" | "secondary" | "ghost" | "danger" | "ai"`), `size` (`"xs" | "sm" | "md"`), `fullWidth`, `leftIcon`, and `rightIcon`.
- `Card.tsx:Card`, `Card.tsx:CardProps` — Surface container with optional `header` and `footer` slots and `padding` (`"none" | "sm" | "md"`).
- `ChipRemoveButton.tsx:ChipRemoveButton`, `ChipRemoveButton.tsx:ChipRemoveButtonProps`, `ChipRemoveButton.tsx:ChipRemoveButtonTone` — 24x24px minimum `<button type="button">` icon remove/clear control with required `aria-label`, `tone` (`"neutral" | "danger"`), optional `icon`, `aria-hidden="true"` icon wrapper, and `--color-focus-ring` focus indicator.
- `Combobox.tsx:Combobox`, `Combobox.tsx:ComboboxProps`, `Combobox.tsx:ComboboxOption` — Accessible searchable listbox picker linking visible `label` via `useId()` + `aria-labelledby` (or `aria-label` fallback), `aria-haspopup="listbox"`, `role="combobox"` search input with `aria-activedescendant`, `role="listbox"` / `role="option"` (`aria-selected`), keyboard navigation (`ArrowDown`/`ArrowUp`/`Home`/`End`/`Enter`/`Escape`), optional `ChipRemoveButton` clear control, focus restoration to trigger, and `role="status"` zero-match feedback.
- `Input.tsx:Input`, `Input.tsx:InputProps` — Labeled `<input>` with optional `hint`, `error`, and `monospace` toggle; auto-generates stable IDs via `useId` when `id` is omitted.
- `LiveStatus.tsx:LiveStatus`, `LiveStatus.tsx:LiveStatusProps`, `LiveStatus.tsx:LiveStatusPoliteness` — Persistent live region rendering `role="status"` + `aria-live="polite"` for `"polite"` updates or `role="alert"` + `aria-live="assertive"` for `"assertive"` errors, visually hidden (`sr-only`) by default or inline when `visuallyHidden={false}`.
- `Modal.tsx:Modal`, `Modal.tsx:ModalProps` — Controlled `<dialog open aria-modal="true">` overlay with `title`, backdrop click-to-close, `Escape` key handler, and optional `footer`.
- `NullableBooleanField.tsx:NullableBooleanField`, `NullableBooleanField.tsx:NullableBooleanFieldProps` — Accessible tri-state segmented control (`Not set` / `Yes` / `No`, binding `boolean | null`) with optional `description`, `required` indicator, `disabled`, and `allowUnset`.
- `ProgressBar.tsx:ProgressBar`, `ProgressBar.tsx:ProgressBarProps`, `ProgressBar.tsx:ProgressBarSize`, `ProgressBar.tsx:ProgressBarVariant` — Semantic `role="progressbar"` indicator with `aria-label`, `aria-valuemin`, `aria-valuemax`, clamped `aria-valuenow`, `variant` (`"primary" | "success" | "warning" | "danger"`), and `size` (`"sm" | "md"`).
- `Select.tsx:Select`, `Select.tsx:SelectProps`, `Select.tsx:SelectOption` — Labeled `<select>` accepting either an `options` array or raw `<option>` `children`, plus `hint` and `error` messaging.
- `Switch.tsx:Switch`, `Switch.tsx:SwitchProps` — Controlled `role="switch"` toggle button with `checked`, `onChange`, optional `label`/`description`, and `"inline" | "card"` layout variants.
- `Tabs.tsx:Tabs`, `Tabs.tsx:TabsProps`, `Tabs.tsx:TabList`, `Tabs.tsx:TabListProps`, `Tabs.tsx:Tab`, `Tabs.tsx:TabProps`, `Tabs.tsx:TabPanel`, `Tabs.tsx:TabPanelProps` — Accessible tabs compound primitive wiring `role="tablist"`, `role="tab"`, `role="tabpanel"`, `aria-selected`, `aria-controls`, `aria-labelledby`, roving `tabIndex`, and `ArrowLeft`/`ArrowRight`/`Home`/`End` keyboard navigation.
- `Textarea.tsx:Textarea`, `Textarea.tsx:TextareaProps` — Labeled `<textarea>` (default `rows={3}`) with `hint`, `error`, and `monospace` support.
- `Toast.tsx:Toast`, `Toast.tsx:ToastProps`, `Toast.tsx:ToastVariant` — Notification banner (`"info" | "success" | "warning" | "danger"`) with optional `onDismiss` and auto-dismiss timer (`durationMs`, default `3500`).
- `ToggleChip.tsx:ToggleChip`, `ToggleChip.tsx:ToggleChipProps`, `ToggleChip.tsx:ToggleChipVariant` — Native `<button type="button">` toggle chip exposing `aria-pressed={pressed}`, `min-h-6` target height, `"outline" | "solid"` variants, and `--color-focus-ring` focus indicator.

## Invariants
- Form controls (`Input.tsx:Input`, `Select.tsx:Select`, `Textarea.tsx:Textarea`) set `aria-invalid={true}` and `aria-describedby` pointing to the `role="alert"` error element whenever `error` is truthy; `error` takes visual precedence over `hint`.
- `Button.tsx:Button` defaults `type` to `"button"` to prevent unintended form submissions, and its `"xs"` size enforces `min-h-6 min-w-6` (24x24px) alongside `focus-visible:outline-2` focus rings.
- `ChipRemoveButton.tsx:ChipRemoveButton` enforces `min-h-6 min-w-6` (24x24px minimum target size) and requires an explicit `aria-label`.
- `Combobox.tsx:Combobox` restores focus to its trigger button on `Escape`, option selection, and clear actions, and renders empty filter matches inside a `role="status"` region.
- `LiveStatus.tsx:LiveStatus` always mounts its container in the DOM before text updates occur so assistive technologies announce changes reliably.
- `ToggleChip.tsx:ToggleChip` enforces `type="button"`, `min-h-6`, and maps required `pressed` directly to `aria-pressed`.
- `Modal.tsx:Modal` renders `null` when `open` is `false`; when open, it links `aria-labelledby` to its heading and focuses the `<dialog>` element (`tabIndex={-1}`).
- `ProgressBar.tsx:ProgressBar` clamps `aria-valuenow` within `[min, max]` and always exposes `role="progressbar"` with an accessible `aria-label`.
- `Tabs.tsx:Tabs` links every `Tab` (`aria-controls`) and `TabPanel` (`aria-labelledby`) with deterministic IDs via `useId`, maintains roving `tabIndex`, and supports `ArrowLeft`, `ArrowRight`, `Home`, and `End` keyboard navigation.
- `Toast.tsx:Toast` uses `role="alert"` + `aria-live="assertive"` for `"danger"` and `role="status"` + `aria-live="polite"` for all other variants.
- `Switch.tsx:Switch` exposes `role="switch"` and `aria-checked={checked}` on its `<button type="button">` control.

## Side Effects
- `Combobox.tsx:Combobox`: While `open` is `true`, focuses the search input, scrolls the active option into view, and attaches `document` `mousedown` and `keydown` listeners; cleans up listeners on close/unmount.
- `Modal.tsx:Modal`: Registers a `window` `keydown` listener (`Escape` -> `onClose`) and calls `dialogRef.current?.focus()` while `open` is `true`; cleans up the listener on close/unmount.
- `Toast.tsx:Toast`: Schedules `window.setTimeout(onDismiss, durationMs)` when `onDismiss` is provided and `durationMs > 0`; clears the timer on cleanup.
- `Tabs.tsx:TabList`: Calls `focus()` on the newly activated tab button during keyboard navigation (`ArrowLeft`, `ArrowRight`, `Home`, `End`).
- All other components (`Badge`, `Button`, `Card`, `ChipRemoveButton`, `Input`, `LiveStatus`, `ProgressBar`, `Select`, `Switch`, `Textarea`, `ToggleChip`) are pure render functions with no external side effects.

## Verification
```bash
bun test
```

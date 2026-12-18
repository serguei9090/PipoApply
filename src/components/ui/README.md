# UI Primitives (`src/components/ui`)

## Overview
Domain-agnostic, accessible UI building blocks styled with Tailwind utility classes and CSS custom properties (`--radius-*`, `--shadow-*`, `--color-*`). All primitives are re-exported from `index.ts` and contain zero application state, network calls, or domain logic.

## Interface
Barrel re-exports in `index.ts`:
- `Badge.tsx:Badge`, `Badge.tsx:BadgeProps`, `Badge.tsx:BadgeVariant` — Inline status/tag pill (`"neutral" | "primary" | "success" | "warning" | "danger" | "ai"`) with optional leading `icon`.
- `Button.tsx:Button`, `Button.tsx:ButtonProps`, `Button.tsx:ButtonSize`, `Button.tsx:ButtonVariant` — Native `<button>` defaulting to `type="button"`, supporting `variant` (`"primary" | "secondary" | "ghost" | "danger" | "ai"`), `size` (`"sm" | "md"`), `fullWidth`, `leftIcon`, and `rightIcon`.
- `Card.tsx:Card`, `Card.tsx:CardProps` — Surface container with optional `header` and `footer` slots and `padding` (`"none" | "sm" | "md"`).
- `Input.tsx:Input`, `Input.tsx:InputProps` — Labeled `<input>` with optional `hint`, `error`, and `monospace` toggle; auto-generates stable IDs via `useId` when `id` is omitted.
- `Modal.tsx:Modal`, `Modal.tsx:ModalProps` — Controlled `<dialog aria-modal="true">` overlay opened via native `dialog.showModal()` (with an `open` attribute fallback), supporting `title`, backdrop click-to-close, `<dialog>` `cancel` event handling, `previousActive` focus restoration, and optional `footer`.
- `NullableBooleanField.tsx:NullableBooleanField`, `NullableBooleanField.tsx:NullableBooleanFieldProps` — Accessible tri-state segmented control (`Not set` / `Yes` / `No`, binding `boolean | null`) with optional `description`, `required` indicator, `disabled`, and `allowUnset`.
- `Select.tsx:Select`, `Select.tsx:SelectProps`, `Select.tsx:SelectOption` — Labeled `<select>` accepting either an `options` array or raw `<option>` `children`, plus `hint` and `error` messaging.
- `Switch.tsx:Switch`, `Switch.tsx:SwitchProps` — Controlled `role="switch"` toggle button with `checked`, `onChange`, optional `label`/`description`, and `"inline" | "card"` layout variants.
- `Textarea.tsx:Textarea`, `Textarea.tsx:TextareaProps` — Labeled `<textarea>` (default `rows={3}`) with `hint`, `error`, and `monospace` support.
- `Toast.tsx:Toast`, `Toast.tsx:ToastProps`, `Toast.tsx:ToastVariant` — Notification banner (`"info" | "success" | "warning" | "danger"`) with optional `onDismiss` and auto-dismiss timer (`durationMs`, defaulting to `0` ms for `"danger"` so danger banners stay visible until dismissed, and `3500` ms for all other variants).

## Invariants
- Form controls (`Input.tsx:Input`, `Select.tsx:Select`, `Textarea.tsx:Textarea`) set `aria-invalid={true}` whenever `error` is truthy (`error` takes visual precedence over `hint`), and merge any caller-supplied `aria-describedby` value with the generated error (`${id}-error`, `role="alert"`) or hint (`${id}-hint`) ID.
- `Button.tsx:Button` defaults `type` to `"button"` to prevent unintended form submissions.
- `Modal.tsx:Modal` renders `null` when `open` is `false`; when open, it opens natively via `dialog.showModal()` (falling back to setting the `open` attribute), links `aria-labelledby` to its heading, focuses the `<dialog>` element (`tabIndex={-1}`) if focus is outside it, intercepts `<dialog>` `cancel` events to call `onClose`, and restores focus to `previousActive` on close if still connected.
- `Toast.tsx:Toast` uses `role="alert"` + `aria-live="assertive"` for `"danger"` and `role="status"` + `aria-live="polite"` for all other variants.
- `Switch.tsx:Switch` exposes `role="switch"` and `aria-checked={checked}` on its `<button type="button">` control, and merges any caller-supplied `aria-describedby` value with the generated description ID (`${id}-description`) when `description` is provided.

## Side Effects
- `Modal.tsx:Modal`: Calls `dialog.showModal()` (with `open` attribute fallback), focuses the dialog when focus is outside it, and registers a `<dialog>` `cancel` listener (`event.preventDefault()` -> `onClose`) while `open` is `true`; on close/unmount, removes the listener, closes the dialog (`dialog.close()` or removes `open`), and restores focus to `previousActive` if still connected.
- `Toast.tsx:Toast`: Schedules `window.setTimeout(onDismiss, effectiveDurationMs)` when `onDismiss` is provided and `effectiveDurationMs > 0` (`durationMs ?? (variant === "danger" ? 0 : 3500)`); clears the timer on cleanup.
- All other components (`Badge`, `Button`, `Card`, `Input`, `NullableBooleanField`, `Select`, `Switch`, `Textarea`) are pure render functions with no external side effects.

## Verification
```bash
bun test
```

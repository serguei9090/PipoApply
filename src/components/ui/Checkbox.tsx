import { type InputHTMLAttributes, type ReactNode, type Ref, useId } from "react";

export type CheckboxAccent = "primary" | "brand" | "ai";
export type CheckboxAlign = "center" | "start";

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type"> {
	ref?: Ref<HTMLInputElement>;
	label?: ReactNode;
	align?: CheckboxAlign;
	accent?: CheckboxAccent;
	fullWidth?: boolean;
	inputClassName?: string;
}

const ACCENT_CLASSES: Record<CheckboxAccent, string> = {
	primary: "accent-[var(--color-primary)]",
	brand: "accent-[var(--color-brand)]",
	ai: "accent-[var(--color-ai)]",
};

export function Checkbox({
	label,
	align = "center",
	accent = "primary",
	fullWidth = false,
	id,
	disabled,
	className = "",
	inputClassName = "",
	...props
}: CheckboxProps) {
	const autoId = useId();
	const checkboxId = id ?? autoId;
	const hasVisibleLabel = label !== undefined && label !== null && label !== false;

	const wrapperLayout = hasVisibleLabel
		? `${fullWidth ? "flex w-full" : "inline-flex"} min-h-6 min-w-6 ${
				align === "start" ? "items-start" : "items-center"
			} gap-2.5`
		: "inline-flex min-h-6 min-w-6 shrink-0 items-center justify-center p-1";

	return (
		<label
			htmlFor={checkboxId}
			className={`${wrapperLayout} ${
				disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer"
			} ${className}`}
		>
			<input
				id={checkboxId}
				type="checkbox"
				disabled={disabled}
				className={`h-4 w-4 shrink-0 rounded border-border-strong ${ACCENT_CLASSES[accent]} ${
					disabled ? "cursor-not-allowed" : "cursor-pointer"
				} focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] ${inputClassName}`}
				{...props}
			/>
			{hasVisibleLabel ? label : null}
		</label>
	);
}

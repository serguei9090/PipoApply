import {
	type ComponentPropsWithRef,
	type HTMLAttributes,
	type KeyboardEvent,
	type ReactNode,
	createContext,
	useContext,
	useId,
} from "react";

interface TabsContextValue {
	value: string;
	onChange: (nextValue: string) => void;
	baseId: string;
}

const TabsContext = createContext<TabsContextValue | null>(null);

function useTabsContext(componentName: string): TabsContextValue {
	const ctx = useContext(TabsContext);
	if (!ctx) {
		throw new Error(`${componentName} must be rendered inside <Tabs>.`);
	}
	return ctx;
}

function sanitizeTabIdSegment(value: string): string {
	return value.replace(/[^a-zA-Z0-9_-]/g, "-");
}

export interface TabsProps<T extends string = string> {
	value: T;
	onChange: (nextValue: T) => void;
	idPrefix?: string;
	children: ReactNode;
}

export function Tabs<T extends string = string>({
	value,
	onChange,
	idPrefix,
	children,
}: TabsProps<T>) {
	const autoId = useId();
	const baseId = idPrefix ?? `tabs-${autoId.replace(/[^a-zA-Z0-9_-]/g, "")}`;

	return (
		<TabsContext.Provider
			value={{
				value,
				onChange: (next) => onChange(next as T),
				baseId,
			}}
		>
			{children}
		</TabsContext.Provider>
	);
}

export interface TabListProps extends Omit<HTMLAttributes<HTMLDivElement>, "role"> {
	children: ReactNode;
}

export function TabList({ className = "", onKeyDown, children, ...props }: TabListProps) {
	const { onChange } = useTabsContext("TabList");

	const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		onKeyDown?.(event);
		if (event.defaultPrevented) return;

		if (
			event.key !== "ArrowLeft" &&
			event.key !== "ArrowRight" &&
			event.key !== "Home" &&
			event.key !== "End"
		) {
			return;
		}

		const tabs = Array.from(
			event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:not(:disabled)'),
		);
		if (tabs.length === 0) return;

		let currentIndex = tabs.indexOf(event.target as HTMLButtonElement);
		if (currentIndex === -1) {
			currentIndex = tabs.findIndex((tab) => tab.getAttribute("aria-selected") === "true");
		}
		if (currentIndex === -1) {
			currentIndex = 0;
		}

		let nextIndex = currentIndex;
		if (event.key === "ArrowRight") {
			nextIndex = (currentIndex + 1) % tabs.length;
		} else if (event.key === "ArrowLeft") {
			nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
		} else if (event.key === "Home") {
			nextIndex = 0;
		} else if (event.key === "End") {
			nextIndex = tabs.length - 1;
		}

		const nextTab = tabs[nextIndex];
		if (!nextTab) return;

		event.preventDefault();
		nextTab.focus();
		const nextValue = nextTab.dataset.tabValue;
		if (nextValue !== undefined) {
			onChange(nextValue);
		}
	};

	return (
		<div
			role="tablist"
			onKeyDown={handleKeyDown}
			className={`grid auto-cols-fr grid-flow-col gap-1 rounded-[var(--radius-md)] bg-subtle p-1 ${className}`}
			{...props}
		>
			{children}
		</div>
	);
}

export interface TabProps extends Omit<ComponentPropsWithRef<"button">, "role"> {
	value: string;
	disabled?: boolean;
	children: ReactNode;
}

export function Tab({
	value,
	disabled = false,
	className = "",
	onClick,
	children,
	...props
}: TabProps) {
	const { value: activeValue, onChange, baseId } = useTabsContext("Tab");
	const selected = activeValue === value;
	const segment = sanitizeTabIdSegment(value);
	const tabId = `${baseId}-tab-${segment}`;
	const panelId = `${baseId}-panel-${segment}`;

	return (
		<button
			type="button"
			role="tab"
			id={tabId}
			data-tab-value={value}
			aria-selected={selected}
			aria-controls={panelId}
			tabIndex={selected ? 0 : -1}
			disabled={disabled}
			onClick={(event) => {
				onClick?.(event);
				if (!event.defaultPrevented && !disabled) {
					onChange(value);
				}
			}}
			className={`min-h-6 rounded-[var(--radius-sm)] px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] disabled:cursor-not-allowed disabled:opacity-50 ${
				selected ? "bg-surface text-ink shadow-[var(--shadow-sm)]" : "text-ink-muted hover:text-ink"
			} ${className}`}
			{...props}
		>
			{children}
		</button>
	);
}

export interface TabPanelProps extends Omit<ComponentPropsWithRef<"div">, "role"> {
	value: string;
	keepMounted?: boolean;
	children: ReactNode;
}

export function TabPanel({
	value,
	keepMounted = false,
	className = "",
	children,
	...props
}: TabPanelProps) {
	const { value: activeValue, baseId } = useTabsContext("TabPanel");
	const selected = activeValue === value;
	const segment = sanitizeTabIdSegment(value);
	const tabId = `${baseId}-tab-${segment}`;
	const panelId = `${baseId}-panel-${segment}`;

	if (!selected && !keepMounted) {
		return null;
	}

	return (
		<div
			role="tabpanel"
			id={panelId}
			aria-labelledby={tabId}
			hidden={!selected}
			tabIndex={selected ? 0 : -1}
			className={`focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] ${className}`}
			{...props}
		>
			{children}
		</div>
	);
}

import { Globe } from "lucide-react";
import { Combobox, type ComboboxOption } from "../../../components/ui";

export interface CountryOption {
	value: string;
	label: string;
	aliases?: readonly string[];
}

export const COUNTRY_OPTIONS: readonly CountryOption[] = [
	{ value: "", label: "Any Country" },
	{ value: "United States", label: "United States", aliases: ["USA", "US", "U.S."] },
	{ value: "Canada", label: "Canada", aliases: ["CA"] },
	{ value: "United Kingdom", label: "United Kingdom", aliases: ["UK", "Great Britain", "England"] },
	{ value: "Germany", label: "Germany", aliases: ["DE", "Deutschland"] },
	{ value: "France", label: "France", aliases: ["FR"] },
	{ value: "Netherlands", label: "Netherlands", aliases: ["NL", "Holland"] },
	{ value: "Ireland", label: "Ireland", aliases: ["IE"] },
	{ value: "Spain", label: "Spain", aliases: ["ES"] },
	{ value: "Italy", label: "Italy", aliases: ["IT"] },
	{ value: "Portugal", label: "Portugal", aliases: ["PT"] },
	{ value: "Switzerland", label: "Switzerland", aliases: ["CH"] },
	{ value: "Sweden", label: "Sweden", aliases: ["SE"] },
	{ value: "Norway", label: "Norway", aliases: ["NO"] },
	{ value: "Denmark", label: "Denmark", aliases: ["DK"] },
	{ value: "Finland", label: "Finland", aliases: ["FI"] },
	{ value: "Poland", label: "Poland", aliases: ["PL"] },
	{ value: "Austria", label: "Austria", aliases: ["AT"] },
	{ value: "Belgium", label: "Belgium", aliases: ["BE"] },
	{ value: "Czechia", label: "Czechia", aliases: ["Czech Republic", "CZ"] },
	{ value: "Romania", label: "Romania", aliases: ["RO"] },
	{ value: "Australia", label: "Australia", aliases: ["AU"] },
	{ value: "New Zealand", label: "New Zealand", aliases: ["NZ"] },
	{ value: "India", label: "India", aliases: ["IN"] },
	{ value: "Singapore", label: "Singapore", aliases: ["SG"] },
	{ value: "Japan", label: "Japan", aliases: ["JP"] },
	{ value: "South Korea", label: "South Korea", aliases: ["KR", "Korea"] },
	{ value: "Israel", label: "Israel", aliases: ["IL"] },
	{ value: "United Arab Emirates", label: "United Arab Emirates", aliases: ["UAE", "Dubai"] },
	{ value: "Brazil", label: "Brazil", aliases: ["BR"] },
	{ value: "Mexico", label: "Mexico", aliases: ["MX"] },
	{ value: "Argentina", label: "Argentina", aliases: ["AR"] },
	{ value: "Colombia", label: "Colombia", aliases: ["CO"] },
	{ value: "Chile", label: "Chile", aliases: ["CL"] },
	{ value: "South Africa", label: "South Africa", aliases: ["ZA"] },
	{ value: "Philippines", label: "Philippines", aliases: ["PH"] },
	{ value: "Europe", label: "Europe (EU / EMEA)", aliases: ["EU", "EMEA"] },
	{ value: "Worldwide", label: "Worldwide / Anywhere", aliases: ["Global", "Anywhere"] },
];

const COUNTRY_COMBOBOX_OPTIONS: readonly ComboboxOption[] = COUNTRY_OPTIONS.map((opt) => ({
	value: opt.value,
	label: opt.label,
	keywords: opt.aliases,
}));

export interface CountrySelectProps {
	value: string;
	onChange: (value: string) => void;
	label?: string;
	placeholder?: string;
	className?: string;
}

export function CountrySelect({
	value,
	onChange,
	label,
	placeholder = "Any Country",
	className = "",
}: CountrySelectProps) {
	return (
		<Combobox
			value={value}
			onChange={onChange}
			options={COUNTRY_COMBOBOX_OPTIONS}
			label={label}
			ariaLabel={label ? undefined : "Filter by country"}
			placeholder={placeholder}
			searchPlaceholder="Search country (e.g. United States)..."
			searchLabel="Search countries"
			emptyMessage="No matching countries"
			clearLabel="Clear country filter"
			leadingIcon={<Globe className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />}
			className={className}
		/>
	);
}

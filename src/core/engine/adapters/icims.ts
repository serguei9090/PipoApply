import type { DeepDomScanContext } from "../domUtils";
import {
	BASE_ATS_FIELD_MAP,
	type ExtractPlatformMetadataOptions,
	extractPlatformMetadata,
	getDefaultCanonicalAliases,
	matchesAtsPlatform,
	resolveMappedCanonicalKey,
} from "./adapterUtils";
import type { AtsAdapter, CanonicalFieldKey, FieldIdentity, PageMetadata } from "./types";

const ICIMS_FIELD_MAP: Record<string, CanonicalFieldKey> = {
	...BASE_ATS_FIELD_MAP,
	"personprofilefields.firstname": "firstName",
	"personprofilefields.lastname": "lastName",
	preferredname: "preferredName",
	"personprofilefields.preferredname": "preferredName",
	emailaddress: "email",
	"personprofilefields.email": "email",
	phonenumber: "phone",
	"personprofilefields.phones[0].number": "phone",
	"personprofilefields.addresses[0].city": "city",
	"personprofilefields.addresses[0].state": "state",
	zip: "postalCode",
	zipcode: "postalCode",
	postalcode: "postalCode",
	"personprofilefields.addresses[0].zip": "postalCode",
	"personprofilefields.addresses[0].country": "country",
	linkedinurl: "linkedinUrl",
	github: "githubUrl",
	portfolio: "portfolioUrl",
	resumeupload: "resumeFile",
	"personprofilefields.resume": "resumeFile",
	race: "raceEthnicity",
	veteran: "veteranStatus",
	disability: "disabilityStatus",
};

const ICIMS_DOM_SELECTOR = [
	"#icims_content_iframe",
	".iCIMS_MainWrapper",
	".iCIMS_JobsTable",
	'form[action*="icims.com"]',
	'[class*="iCIMS_InfoMsg"]',
].join(", ");

const ICIMS_TENANT_PREFIX = /^(?:careers|jobs|apply|talent)[-_]?/i;

const ICIMS_METADATA_OPTIONS: ExtractPlatformMetadataOptions = {
	roleSelector: "h1.iCIMS_Header, .iCIMS_JobHeaderTag h1, h1",
	companySelector: ".iCIMS_CompanyName, .iCIMS_Anchor_Company",
	tenantStripPrefix: ICIMS_TENANT_PREFIX,
};

function normalizeIcimsCandidates(raw: string): string[] {
	const token = raw
		.trim()
		.toLowerCase()
		.replace(/^rcf\d+_/, "")
		.replace(/^icims_/, "");
	const tail = token.split(".").pop() ?? "";
	return tail && tail !== token ? [token, tail] : [token];
}

export const icimsAdapter: AtsAdapter = {
	platform: "icims",

	matches(url: string, doc: Document, scanContext?: DeepDomScanContext): boolean {
		return matchesAtsPlatform(this.platform, ICIMS_DOM_SELECTOR, url, doc, scanContext);
	},

	extractMetadata(url: string, doc: Document, scanContext?: DeepDomScanContext): PageMetadata {
		return extractPlatformMetadata(this.platform, ICIMS_METADATA_OPTIONS, url, doc, scanContext);
	},

	resolveCanonicalKey(field: FieldIdentity): CanonicalFieldKey | null {
		return resolveMappedCanonicalKey(field, ICIMS_FIELD_MAP, {
			normalizeCandidate: normalizeIcimsCandidates,
		});
	},

	getCanonicalAliases: getDefaultCanonicalAliases,
};

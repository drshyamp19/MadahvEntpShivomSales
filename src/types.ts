export type CompanyKey = "MADHAV" | "SHIVOM";

export const COLLECTION_NAMES = [
	"products",
	"parties",
	"salespersons",
	"orders",
	"collections",
	"cashHandovers",
	"bankDeposits",
	"purchaseBills",
	"salesReturns",
	"partyNotes",
	"returnRequests",
	"partyEditRequests",
	"partyCallLogs",
	"replacements",
	"expenses",
	"pettyCashTopups",
	"pettyCashKmLogs",
	"suppliers",
	"supplierPayments",
	"debitNotes",
	"contraEntries",
	"auditLogs",
	"chatMessages",
	"salaryProfiles",
	"salarySlips",
	"trash",
] as const;

export type CollectionName = (typeof COLLECTION_NAMES)[number];

export type StaffRole = "Owner" | "Co-Owner" | "Manager" | "Salesperson" | "Accountant";

export type ErpLeafValue = string | number | boolean | null | undefined;
export type ErpSubObject = { [key: string]: ErpLeafValue };
export type ErpFieldValue = ErpLeafValue | ErpLeafValue[] | ErpSubObject | ErpSubObject[];

export interface ErpRecord {
	id: string;
	[key: string]: ErpFieldValue;
}

export interface StaffMember extends ErpRecord {
	id: string;
	name: string;
	mobile: string;
	role: StaffRole | (string & {});
	area?: string;
	allowCash?: boolean;
	sha?: string;
	simple?: number;
	pin?: string;
	active?: boolean;
	monthlyTarget?: number;
	updatedAt?: string;
}

export interface PublicStaffMember {
	id: string;
	name: string;
	mobile: string;
	role: StaffRole | (string & {});
	area?: string;
	allowCash?: boolean;
	active?: boolean;
	monthlyTarget?: number;
	updatedAt?: string;
	hasPin?: boolean;
}

export interface SessionUser {
	id: string;
	name: string;
	role: string;
	mobile: string;
	area: string;
	allowCash: boolean;
	isAdmin: boolean;
}

export interface SessionTokenPayload extends SessionUser {
	iat: number;
	exp: number;
	nonce: string;
	sid?: string;
}

export interface AuthSessionInfo {
	sid: string;
	userId: string;
	userName: string;
	deviceLabel: string;
	userAgent: string;
	ip: string;
	createdAt: number;
	lastSeenAt: number;
}

export interface CompanySettings {
	upiId?: string;
	bankOpeningBalances?: Record<string, number>;
	cashOpeningBalance?: number;
	pettyCashPetrolRate?: number;
	lockedBeforeDate?: string;
	lockedFinancialYears?: string[];
	numberHighWater?: Record<string, ErpLeafValue>;
	[key: string]: ErpFieldValue;
}

export interface SystemMeta {
	resetAt?: number;
	scope?: string;
	clearedCollections?: string[];
	resetPartyOpening?: boolean;
	clearedBy?: string;
}

export interface ErpSeedData {
	parties: ErpRecord[];
	products: ErpRecord[];
	orders: ErpRecord[];
	collections: ErpRecord[];
	salespersons: StaffMember[];
}

export interface ChatMessageRecord extends ErpRecord {
	id: string;
	channel: "MADHAV" | "SHIVOM" | "ALL";
	senderId: string;
	senderName: string;
	senderRole: string;
	text: string;
	orderRef?: string;
	orderId?: string;
	partyName?: string;
	createdAt: string;
	timestamp: number;
}

export interface ErpStateSnapshot {
	company: CompanyKey;
	rev: number;
	products: ErpRecord[];
	parties: ErpRecord[];
	salespersons: PublicStaffMember[];
	orders: ErpRecord[];
	collections: ErpRecord[];
	cashHandovers: ErpRecord[];
	bankDeposits: ErpRecord[];
	purchaseBills: ErpRecord[];
	salesReturns: ErpRecord[];
	partyNotes?: ErpRecord[];
	returnRequests: ErpRecord[];
	partyEditRequests?: ErpRecord[];
	partyCallLogs?: ErpRecord[];
	replacements: ErpRecord[];
	expenses: ErpRecord[];
	pettyCashTopups: ErpRecord[];
	pettyCashKmLogs: ErpRecord[];
	suppliers: ErpRecord[];
	supplierPayments: ErpRecord[];
	debitNotes: ErpRecord[];
	contraEntries: ErpRecord[];
	auditLogs: ErpRecord[];
	chatMessages: ErpRecord[];
	salaryProfiles?: ErpRecord[];
	salarySlips?: ErpRecord[];
	trash: ErpRecord[];
	settings: CompanySettings;
	system: SystemMeta;
}

export interface SyncEventMessage {
	type: "upsert" | "delete" | "reload" | "settings" | "clear" | "connected";
	company: CompanyKey;
	collection?: CollectionName;
	id?: string;
	item?: ErpRecord;
	settings?: CompanySettings;
	scope?: string;
	resetPartyOpening?: boolean;
	resetAt?: number;
	rev: number;
	actor?: string;
	ts: number;
}

/**
 * Safely convert an untyped ERP field value to string without ever producing "[object Object]".
 */
export function asText(value: unknown, fallback = ""): string {
	if (typeof value === "string") return value;
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	return fallback;
}

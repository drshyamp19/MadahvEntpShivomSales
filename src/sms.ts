import type { CompanyKey } from "./types.ts";

export type SmsEventType =
	| "order_confirm"
	| "payment_cash"
	| "payment_bank"
	| "payment_cheque"
	| "order_dispatch"
	| "cheque_cleared"
	| "cheque_bounced"
	| "return_pickup"
	| "sales_return"
	| "due_reminder"
	| "visit_reminder"
	| "otp_reset"
	| "test";

export type SmsStatus =
	| "pending"
	| "sending"
	| "sent"
	| "queued_limit"
	| "queued_quiet"
	| "failed"
	| "cancelled";

export interface SmsEventToggles {
	order_confirm: boolean;
	payment_cash: boolean;
	payment_bank: boolean;
	payment_cheque: boolean;
	order_dispatch: boolean;
	cheque_cleared: boolean;
	cheque_bounced: boolean;
	return_pickup: boolean;
	sales_return: boolean;
	due_reminder: boolean;
	visit_reminder: boolean;
}

export interface SmsGatewayConfig {
	enabled: boolean;
	designatedPhone: string;
	dailyLimit: number; // 0 = Unlimited, default 100
	warningThreshold: number; // default 85
	resetLimitTomorrow: boolean; // default true
	limitOverrideDate: string; // IST YYYY-MM-DD when temporary limit was set
	quietHoursEnabled: boolean; // default true (8 AM - 10 PM IST)
	crossPhoneFailover: boolean; // default false
	events: SmsEventToggles;
}

export interface SmsDailyState {
	dateKey: string;
	sentCount: number;
	warning85Sent: boolean;
	limit100Sent: boolean;
}

export interface SmsMessageRecord {
	id: string;
	company: CompanyKey;
	eventType: SmsEventType;
	partyName: string;
	mobile: string;
	message: string;
	status: SmsStatus;
	segments: number;
	attempts: number;
	error?: string | null;
	gatewayPhone?: string | null;
	failoverUsed?: boolean;
	createdAt: number;
	updatedAt: number;
	sentAt?: number | null;
}

export const DEFAULT_DESIGNATED_PHONES: Record<CompanyKey, string> = {
	MADHAV: "9309543825", // Shyam Pimpalkar
	SHIVOM: "9372376310", // Roshan Thakre
};

export const FIRM_SMS_NAMES: Record<CompanyKey, string> = {
	MADHAV: "Madhav Enterprises",
	SHIVOM: "Shivom Sales",
};

export function createDefaultSmsConfig(company: CompanyKey): SmsGatewayConfig {
	return {
		enabled: true,
		designatedPhone: DEFAULT_DESIGNATED_PHONES[company],
		dailyLimit: 100,
		warningThreshold: 85,
		resetLimitTomorrow: true,
		limitOverrideDate: "",
		quietHoursEnabled: true,
		crossPhoneFailover: false,
		events: {
			order_confirm: true,
			payment_cash: true,
			payment_bank: true,
			payment_cheque: true,
			order_dispatch: true,
			cheque_cleared: true,
			cheque_bounced: true,
			return_pickup: true,
			sales_return: true,
			due_reminder: true,
			visit_reminder: true,
		},
	};
}

export function normalizeIndianMobile(raw: string | number | null | undefined): string | null {
	if (raw == null) return null;
	const digits = String(raw).replace(/\D/g, "");
	if (digits.length === 10 && /^[6-9]/.test(digits)) return digits;
	if (digits.length === 11 && digits.startsWith("0") && /^[6-9]/.test(digits.slice(1))) {
		return digits.slice(1);
	}
	if (digits.length === 12 && digits.startsWith("91") && /^[6-9]/.test(digits.slice(2))) {
		return digits.slice(2);
	}
	return null;
}

export function getIstNowParts(nowMs = Date.now()): { dateKey: string; hour: number; minute: number } {
	const istMs = nowMs + 5.5 * 60 * 60 * 1000;
	const d = new Date(istMs);
	const year = d.getUTCFullYear();
	const month = String(d.getUTCMonth() + 1).padStart(2, "0");
	const day = String(d.getUTCDate()).padStart(2, "0");
	return {
		dateKey: `${year}-${month}-${day}`,
		hour: d.getUTCHours(),
		minute: d.getUTCMinutes(),
	};
}

export function isWithinQuietHoursIst(nowMs = Date.now()): boolean {
	const { hour } = getIstNowParts(nowMs);
	return hour < 8 || hour >= 22;
}

function sanitizeAscii(text: string): string {
	return String(text || "")
		.replace(/[^\x20-\x7E]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

function formatAmountForSms(amount: number | string | undefined): string {
	const num = Number(amount || 0);
	if (!Number.isFinite(num)) return "0";
	const abs = Math.abs(num);
	return Number.isInteger(abs) ? String(abs) : abs.toFixed(0);
}

function formatBalanceClause(balance: number | string | undefined): string {
	const num = Number(balance || 0);
	if (!Number.isFinite(num) || num >= 0) {
		return `Outstanding: Rs.${formatAmountForSms(num)}`;
	}
	return `Advance: Rs.${formatAmountForSms(num)}`;
}

export interface BuildSmsInput {
	company: CompanyKey;
	eventType: SmsEventType;
	partyName: string;
	memoNo?: string;
	receiptNo?: string;
	chequeNo?: string;
	amount?: number | string;
	qty?: number | string;
	balance?: number | string;
	date?: string;
	staffName?: string;
	customMessage?: string;
	otp?: string;
}

export function buildSmsMessage(input: BuildSmsInput): { message: string; segments: number } {
	const firm = FIRM_SMS_NAMES[input.company] || "Madhav Enterprises";
	const rawParty = sanitizeAscii(input.partyName || "Customer") || "Customer";

	const makeBody = (party: string): string => {
		const amt = formatAmountForSms(input.amount);
		const balClause = formatBalanceClause(input.balance);
		const qty = String(Number(input.qty || 0));
		const memo = sanitizeAscii(input.memoNo || "OB");
		const rcpt = sanitizeAscii(input.receiptNo || "RC");
		const chq = sanitizeAscii(input.chequeNo || "");
		const dt = sanitizeAscii(input.date || getIstNowParts().dateKey);
		const staff = sanitizeAscii(input.staffName || "Staff").slice(0, 15);

		switch (input.eventType) {
			case "order_confirm":
				return `${firm}: Dear ${party}, Order #${memo} for Rs.${amt} (${qty} items) confirmed. Thank you!`;
			case "payment_cash":
				return `${firm}: Dear ${party}, Cash payment of Rs.${amt} received (Rcpt #${rcpt}). ${balClause}. Thank you!`;
			case "payment_bank":
				return `${firm}: Dear ${party}, Bank/UPI payment of Rs.${amt} received (Rcpt #${rcpt}). ${balClause}. Thank you!`;
			case "payment_cheque":
				return `${firm}: Dear ${party}, Cheque #${chq} for Rs.${amt} received (Subject to realization). Thank you!`;
			case "order_dispatch":
				return `${firm}: Dear ${party}, Order #${memo} (${qty} items) dispatched on ${dt}. Thank you!`;
			case "cheque_cleared":
				return `${firm}: Dear ${party}, Cheque #${chq} for Rs.${amt} is cleared. ${balClause}. Thank you!`;
			case "cheque_bounced":
				return `${firm}: Dear ${party}, Alert! Cheque #${chq} for Rs.${amt} bounced. Please contact us & arrange payment.`;
			case "return_pickup":
				return `${firm}: Dear ${party}, Return goods worth Rs.${amt} collected by ${staff}. Subject to approval. Thank you!`;
			case "sales_return":
				return `${firm}: Dear ${party}, Sales Return of Rs.${amt} credited to your account. ${balClause}. Thank you!`;
			case "due_reminder":
				return `${firm}: Dear ${party}, Payment reminder - Your pending balance is Rs.${amt}. Please arrange payment. Thank you!`;
			case "visit_reminder":
				return `${firm}: Dear ${party}, Salesperson visits tomorrow. Due: Rs.${amt}. Keep payment ready.`;
			case "otp_reset": {
				const otpCode = sanitizeAscii(input.otp || "000000");
				return `Madhav Enterprises ERP: Your Password/PIN reset OTP is ${otpCode}. Valid for 10 mins. Do not share with anyone.`;
			}
			case "test":
				return sanitizeAscii(
					input.customMessage || `${firm}: Test SMS from ERP SMS Gateway. Everything is working fine!`,
				);
		}
	};

	let partySlice = rawParty;
	let message = makeBody(partySlice);

	// Guarantee <= 160 GSM-7 characters by trimming party name if needed
	if (message.length > 160 && input.eventType !== "test") {
		const overflow = message.length - 160;
		const targetLen = Math.max(8, partySlice.length - overflow - 2);
		partySlice = `${partySlice.slice(0, targetLen).trim()}..`;
		message = makeBody(partySlice);
	}

	if (message.length > 160) {
		message = message.slice(0, 160);
	}

	const segments = Math.max(1, Math.ceil(message.length / 160));
	return { message, segments };
}

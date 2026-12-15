import { BRANDS } from "./brands.ts";
import { asText, type ChatMessageRecord, type CompanyKey, type ErpRecord, type ErpStateSnapshot } from "./types.ts";

export type DailyBotReportType = "morning" | "closing";
export type ScheduledTaskKind =
	| "morning_report"
	| "closing_report"
	| "morning_cheque_alert"
	| "evening_cheque_alert";

const IST_OFFSET_MS = 330 * 60 * 1000; // UTC +05:30
const DAY_MS = 24 * 60 * 60 * 1000;
const MONTHS_SHORT = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
];

interface BankAccountDef {
	id: string;
	shortName: string;
}

const COMPANY_LEDGER_BANKS: Record<CompanyKey, BankAccountDef[]> = {
	MADHAV: [{ id: "IOB", shortName: "Madhav IOB Account" }],
	SHIVOM: [
		{ id: "SAVITA", shortName: "Savita Choudhari A/c" },
		{ id: "ROSHAN", shortName: "Roshan Thakre A/c" },
		{ id: "PRASHIK", shortName: "Prashik Hajare A/c" },
	],
};

export function toIstDateStr(epochMs: number = Date.now()): string {
	return new Date(epochMs + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export function getIstHourMinute(epochMs: number = Date.now()): { hour: number; minute: number } {
	const ist = new Date(epochMs + IST_OFFSET_MS);
	return { hour: ist.getUTCHours(), minute: ist.getUTCMinutes() };
}

export function prevDateStr(yyyyMmDd: string): string {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(yyyyMmDd || "").trim());
	if (!m) return toIstDateStr(Date.now() - DAY_MS);
	const utc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
	return new Date(utc - DAY_MS).toISOString().slice(0, 10);
}

export function nextDateStr(yyyyMmDd: string): string {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(yyyyMmDd || "").trim());
	if (!m) return toIstDateStr(Date.now() + DAY_MS);
	const utc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
	return new Date(utc + DAY_MS).toISOString().slice(0, 10);
}

export function fmtDateDisplay(yyyyMmDd: string): string {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(yyyyMmDd || "").trim());
	if (!m) return String(yyyyMmDd || "-");
	const monthIdx = Math.max(0, Math.min(11, Number(m[2]) - 1));
	return `${m[3]} ${MONTHS_SHORT[monthIdx]} ${m[1]}`;
}

export function fmtINR(value: unknown): string {
	const num = Number(value || 0);
	const safe = Number.isFinite(num) ? num : 0;
	return (
		"₹" +
		safe.toLocaleString("en-IN", {
			minimumFractionDigits: 2,
			maximumFractionDigits: 2,
		})
	);
}

export function buildAutoDailyReportId(
	reportType: DailyBotReportType,
	company: CompanyKey,
	istDateStr: string,
): string {
	return `bot_auto_${reportType}_${company}_${istDateStr}`;
}

export function resolveScheduledReportType(
	cron: string | undefined,
	scheduledTimeMs?: number,
): DailyBotReportType {
	const normalizedCron = String(cron || "").trim();
	if (normalizedCron === "0 3 * * *") return "morning";
	if (normalizedCron === "0 16 * * *") return "closing";
	const { hour } = getIstHourMinute(scheduledTimeMs || Date.now());
	return hour < 14 ? "morning" : "closing";
}

export function resolveScheduledTaskKind(
	cron: string | undefined,
	scheduledTimeMs?: number,
): ScheduledTaskKind {
	const normalizedCron = String(cron || "").trim();
	if (normalizedCron === "0 3 * * *") return "morning_report";
	if (normalizedCron === "10 3 * * *") return "morning_cheque_alert";
	if (normalizedCron === "30 11 * * *") return "evening_cheque_alert";
	if (normalizedCron === "0 16 * * *") return "closing_report";
	const { hour, minute } = getIstHourMinute(scheduledTimeMs || Date.now());
	if (hour === 8 && minute >= 35) return "morning_cheque_alert";
	if (hour >= 16 && hour < 19) return "evening_cheque_alert";
	return hour < 14 ? "morning_report" : "closing_report";
}

function recordDateOnly(val: unknown): string {
	return asText(val).trim().slice(0, 10);
}

function asArray<T = ErpRecord>(val: unknown): T[] {
	return Array.isArray(val) ? (val as T[]) : [];
}

function normalizeBankAccountId(accId: unknown, company: CompanyKey): string {
	const raw = asText(accId).trim();
	if (company === "MADHAV" && raw === "MADHAV_QR") return "IOB";
	return raw;
}

function getBankAccountShortLabel(accId: unknown, company: CompanyKey): string {
	const norm = normalizeBankAccountId(accId, company);
	const list = COMPANY_LEDGER_BANKS[company] || [];
	const found = list.find((a) => a.id === norm);
	if (found) return found.shortName;
	if (norm === "IOB") return "IOB";
	if (norm === "ROSHAN") return "Roshan A/c";
	if (norm === "SAVITA") return "Savita A/c";
	if (norm === "PRASHIK") return "Prashik A/c";
	return norm || (company === "SHIVOM" ? "Roshan A/c" : "IOB");
}

function getCompactBankLabel(accId: unknown, company: CompanyKey): string {
	const norm = normalizeBankAccountId(accId, company);
	if (norm === "IOB") return "IOB";
	if (norm === "ROSHAN") return "Roshan A/c";
	if (norm === "SAVITA") return "Savita A/c";
	if (norm === "PRASHIK") return "Prashik A/c";
	return getBankAccountShortLabel(norm, company);
}

interface OrderSubItem {
	productId?: string;
	code?: string;
	productName?: string;
	qty?: number;
	dispatchedQty?: number;
	rate?: number;
	gst?: number;
	totalAmt?: number;
}

export function getOrderTotalAmount(order: ErpRecord): number {
	if (!order) return 0;
	if (order.totalAmt != null && !Number.isNaN(Number(order.totalAmt))) {
		return Number(order.totalAmt);
	}
	if (Array.isArray(order.items) && order.items.length > 0) {
		return (order.items as OrderSubItem[]).reduce((s, it) => {
			const val =
				it.totalAmt != null ? Number(it.totalAmt) : Number(it.qty || 0) * Number(it.rate || 0);
			return s + (Number.isFinite(val) ? val : 0);
		}, 0);
	}
	return Number(order.orderQty || 0) * Number(order.rate || 0);
}

export function getOrderDispatchedAmount(order: ErpRecord, company: CompanyKey): number {
	if (!order) return 0;
	let rawAmt = 0;
	const isExcl = order.gstPricingMode === "exclusive";

	if (Array.isArray(order.items) && order.items.length > 0) {
		const items = order.items as OrderSubItem[];
		const hasItemDispatch = items.some((it) => Number(it.dispatchedQty || 0) > 0);
		if (hasItemDispatch) {
			rawAmt = items.reduce((sum, it) => {
				const q = Number(it.qty || 0);
				const dq = Number(it.dispatchedQty || 0);
				if (q <= 0 || dq <= 0) return sum;
				let lineTotal: number;
				if (it.totalAmt != null) {
					lineTotal = Number(it.totalAmt);
				} else {
					const base = q * Number(it.rate || 0);
					const gstPct = Number(it.gst != null ? it.gst : order.gst != null ? order.gst : 18);
					lineTotal = isExcl && Number(it.rate || 0) > 0 ? base * (1 + gstPct / 100) : base;
				}
				return sum + (dq / q) * lineTotal;
			}, 0);
		} else {
			const ordQty = Number(order.orderQty || 0);
			const ordDisp = Number(order.dispatchedQty || 0);
			if (ordDisp <= 0 || ordQty <= 0) return 0;
			let ordTot: number;
			if (order.totalAmt != null) {
				ordTot = Number(order.totalAmt);
			} else {
				const base = ordQty * Number(order.rate || 0);
				const gstPct = Number(order.gst != null ? order.gst : 18);
				ordTot = isExcl && Number(order.rate || 0) > 0 ? base * (1 + gstPct / 100) : base;
			}
			rawAmt = (ordDisp / ordQty) * ordTot;
		}
	} else {
		const base = Number(order.dispatchedQty || 0) * Number(order.rate || 0);
		const gstPct = Number(order.gst != null ? order.gst : 18);
		rawAmt = isExcl && Number(order.rate || 0) > 0 ? base * (1 + gstPct / 100) : base;
	}

	const hasCompanyGstin = Boolean(BRANDS[company]?.gstin);
	if (rawAmt > 0 && (hasCompanyGstin || asText(order.gstInvoiceNo).startsWith("ME/"))) {
		return Math.round(rawAmt);
	}
	return Number(rawAmt.toFixed(2));
}

function isOrderPendingDispatch(
	order: ErpRecord,
	company: CompanyKey,
): { pending: boolean; pendingAmt: number } {
	if (!order || order.isReplacementDiff || order.status === "CANCELLED") {
		return { pending: false, pendingAmt: 0 };
	}
	if (order.status === "DISPATCHED") {
		return { pending: false, pendingAmt: 0 };
	}
	const tot = getOrderTotalAmount(order);
	const disp = getOrderDispatchedAmount(order, company);
	const pendingAmt = Math.max(0, tot - disp);

	let hasPendingQty = false;
	if (Array.isArray(order.items) && order.items.length > 0) {
		hasPendingQty = (order.items as OrderSubItem[]).some(
			(it) => Number(it.qty || 0) > Number(it.dispatchedQty || 0),
		);
	} else {
		hasPendingQty = Number(order.orderQty || 0) > Number(order.dispatchedQty || 0);
	}

	return {
		pending: pendingAmt > 0.01 || hasPendingQty,
		pendingAmt,
	};
}

export const READY_TO_DISPATCH_CUTOFF_DATE = "2026-12-08";

function isOrderReadyToDispatch(
	order: ErpRecord,
	company: CompanyKey,
): { ready: boolean; billedAmt: number } {
	if (!order || order.isReplacementDiff || order.status === "CANCELLED") {
		return { ready: false, billedAmt: 0 };
	}
	const pendingChk = isOrderPendingDispatch(order, company);
	if (pendingChk.pending) return { ready: false, billedAmt: 0 };
	const billedAmt = getOrderDispatchedAmount(order, company);
	const dispQty = Number(order.dispatchedQty || 0);
	if (billedAmt <= 0 && dispQty <= 0) return { ready: false, billedAmt: 0 };
	if (order.physicalDispatched === true) return { ready: false, billedAmt: 0 };
	if (order.physicalDispatched === false) return { ready: true, billedAmt };
	const effBillDate =
		recordDateOnly(order.billDate) ||
		recordDateOnly(order.dispatchDate) ||
		recordDateOnly(order.date) ||
		"";
	if (effBillDate >= READY_TO_DISPATCH_CUTOFF_DATE) {
		return { ready: true, billedAmt };
	}
	return { ready: false, billedAmt: 0 };
}

function isOrderPhysicallyDispatchedOnDate(
	order: ErpRecord,
	company: CompanyKey,
	istDateStr: string,
): boolean {
	if (!order || order.status === "CANCELLED" || order.isReplacementDiff) return false;
	if (getOrderDispatchedAmount(order, company) <= 0) return false;
	if (order.physicalDispatched === false) return false;
	if (order.physicalDispatched === true) {
		const actDate =
			recordDateOnly(order.actualDispatchDate) ||
			recordDateOnly(order.dispatchDate) ||
			recordDateOnly(order.date);
		return actDate === istDateStr;
	}
	const effBillDate =
		recordDateOnly(order.billDate) ||
		recordDateOnly(order.dispatchDate) ||
		recordDateOnly(order.date) ||
		"";
	if (effBillDate >= READY_TO_DISPATCH_CUTOFF_DATE) return false;
	const dDate = recordDateOnly(order.dispatchDate);
	if (dDate) return dDate === istDateStr;
	return recordDateOnly(order.date) === istDateStr;
}

function _computeBankAccountBalances(
	snapshot: ErpStateSnapshot,
): { accounts: Array<{ id: string; shortName: string; balance: number }>; grandTotal: number } {
	const co = snapshot.company;
	const ledgerAccs = COMPANY_LEDGER_BANKS[co] || [];
	const defaultAccId = co === "SHIVOM" ? "ROSHAN" : "IOB";
	const bankOpenings = (snapshot.settings && snapshot.settings.bankOpeningBalances) || {};

	const totals: Record<string, number> = {};
	for (const a of ledgerAccs) {
		let op = Number(bankOpenings[a.id] || 0);
		if (co === "MADHAV" && a.id === "IOB") {
			op += Number(bankOpenings.MADHAV_QR || 0);
		}
		totals[a.id] = op;
	}

	for (const c of asArray(snapshot.collections)) {
		const amt = Number(c.amount || 0);
		if (c.mode === "Bank" || c.mode === "Online" || c.mode === "UPI") {
			const aid = normalizeBankAccountId(c.depositAccount || defaultAccId, co);
			if (aid in totals) totals[aid] += amt;
		} else if (c.mode === "Cheque" && c.chequeStatus === "Cleared") {
			const aid = normalizeBankAccountId(c.depositAccount || defaultAccId, co);
			if (aid in totals) totals[aid] += amt;
		}
	}

	for (const b of asArray(snapshot.bankDeposits)) {
		const aid = normalizeBankAccountId(b.depositAccount || defaultAccId, co);
		if (aid in totals) totals[aid] += Number(b.amount || 0);
	}

	for (const e of asArray(snapshot.expenses)) {
		if (
			e.mode === "Bank" &&
			(e.status === "Paid" || e.status === "Salary Advance" || !e.status)
		) {
			const aid = normalizeBankAccountId(e.bankAccount || defaultAccId, co);
			if (aid in totals) totals[aid] -= Number(e.amount || 0);
		}
	}

	for (const p of asArray(snapshot.supplierPayments)) {
		if (p.mode !== "Cash") {
			const aid = normalizeBankAccountId(p.bankAccount || defaultAccId, co);
			if (aid in totals) totals[aid] -= Number(p.amount || 0);
		}
	}

	for (const ct of asArray(snapshot.contraEntries)) {
		const amt = Number(ct.amount || 0);
		const toAcc =
			ct.toAccount === "CASH" ? "CASH" : normalizeBankAccountId(ct.toAccount, co);
		const fromAcc =
			ct.fromAccount === "CASH" ? "CASH" : normalizeBankAccountId(ct.fromAccount, co);
		if (toAcc === fromAcc) continue;
		if (toAcc !== "CASH" && toAcc in totals) totals[toAcc] += amt;
		if (fromAcc !== "CASH" && fromAcc in totals) totals[fromAcc] -= amt;
	}

	const accounts = ledgerAccs.map((a) => ({
		id: a.id,
		shortName: a.shortName,
		balance: Number((totals[a.id] || 0).toFixed(2)),
	}));
	const grandTotal = Number(
		accounts.reduce((s, a) => s + a.balance, 0).toFixed(2),
	);
	return { accounts, grandTotal };
}

function computePettyCashBalance(snapshot: ErpStateSnapshot): number {
	const totalTopups = asArray(snapshot.pettyCashTopups).reduce(
		(s, t) => s + Number(t.amount || 0),
		0,
	);
	const totalExpPaid = asArray(snapshot.expenses)
		.filter((x) => x.mode === "PettyCash" && x.status !== "Pending")
		.reduce((s, x) => s + Number(x.amount || 0), 0);
	const totalPetrolPaid = asArray(snapshot.pettyCashKmLogs)
		.filter((k) => k.mode === "PettyCash" && (k.status === "Paid" || k.entryType === "advance"))
		.reduce((s, k) => s + Number(k.amount || 0), 0);
	return Number((totalTopups - totalExpPaid - totalPetrolPaid).toFixed(2));
}

interface PendingChequeRow {
	partyName: string;
	amount: number;
	chequeNo: string;
	chequeDate: string;
	locationLabel: string;
}

interface CashAndChequesResult {
	prashikInHand: number;
	gopalInHand: number;
	gopalPendingApprovalAmt: number;
	otherCashHolders: Array<{ name: string; amount: number }>;
	totalCashInHand: number;
	pendingCheques: PendingChequeRow[];
	pendingChequesTotal: number;
}

function formatStaffShortName(rawName: unknown): string {
	const clean = asText(rawName).trim();
	if (!clean) return "Staff";
	const first = clean.split(/\s+/)[0] || clean;
	return first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
}

function computeCashAndCheques(snapshot: ErpStateSnapshot): CashAndChequesResult {
	const spCash: Record<string, number> = {
		"PRASHIK HAJARE": 0,
		"GOPAL AMBAGADE": 0,
	};
	let otherOfficeCash = 0;
	const otherStaffCash: Record<string, number> = {};

	const isOfficeCollector = (n: string): boolean =>
		!n ||
		n.includes("OWNER") ||
		n.includes("ADMIN") ||
		n.includes("SHYAM") ||
		n.includes("ROSHAN") ||
		n.includes("DIPALI") ||
		n.includes("DHANSHYAM") ||
		n.includes("ACCOUNTANT");

	const collections = asArray(snapshot.collections);
	for (const c of collections) {
		if (c.mode !== "Cash") continue;
		const amt = Number(c.amount || 0);
		const spName = asText(c.salespersonName).trim().toUpperCase();
		if (spName.includes("VIKARAM") || spName.includes("VIKRAM")) {
			// Vikram does not have Cash permission
			continue;
		}
		if (spName.includes("GOPAL")) spCash["GOPAL AMBAGADE"] += amt;
		else if (spName.includes("PRASHIK")) spCash["PRASHIK HAJARE"] += amt;
		else if (isOfficeCollector(spName)) otherOfficeCash += amt;
		else otherStaffCash[spName] = (otherStaffCash[spName] || 0) + amt;
	}

	const handoversAccepted: Record<string, number> = { "GOPAL AMBAGADE": 0 };
	const handoversPending: Record<string, number> = { "GOPAL AMBAGADE": 0 };
	const otherHandoversAccepted: Record<string, number> = {};
	let totalHandedToPrashikAccepted = 0;

	for (const h of asArray(snapshot.cashHandovers)) {
		const amt = Number(h.amount || 0);
		const from = asText(h.fromStaffName).trim().toUpperCase();
		const isAccepted = h.status === "Accepted" || h.status === "Received";
		const isPending = h.status === "Pending";

		if (from.includes("VIKARAM") || from.includes("VIKRAM")) continue;
		if (from.includes("GOPAL")) {
			if (isAccepted) handoversAccepted["GOPAL AMBAGADE"] += amt;
			else if (isPending) handoversPending["GOPAL AMBAGADE"] += amt;
		} else if (from) {
			if (isAccepted) otherHandoversAccepted[from] = (otherHandoversAccepted[from] || 0) + amt;
		}

		if (isAccepted) totalHandedToPrashikAccepted += amt;
	}

	// All cash Gopal collected that Prashik has NOT accepted yet remains with Gopal
	const gopalPocket = Math.max(
		0,
		spCash["GOPAL AMBAGADE"] -
			handoversAccepted["GOPAL AMBAGADE"] -
			handoversPending["GOPAL AMBAGADE"],
	);
	const gopalPendingApprovalAmt = Math.max(0, handoversPending["GOPAL AMBAGADE"]);
	const gopalInHand = Number((gopalPocket + gopalPendingApprovalAmt).toFixed(2));

	const otherCashHolders: Array<{ name: string; amount: number }> = [];
	for (const name of Object.keys(otherStaffCash)) {
		const rem = Math.max(0, otherStaffCash[name] - (otherHandoversAccepted[name] || 0));
		if (rem > 0.01) {
			otherCashHolders.push({ name, amount: Number(rem.toFixed(2)) });
		}
	}

	const totalBankDeposits = asArray(snapshot.bankDeposits).reduce(
		(s, b) => s + Number(b.amount || 0),
		0,
	);
	const totalCashExpenses = asArray(snapshot.expenses)
		.filter(
			(e) =>
				e.mode === "Cash" &&
				(e.status === "Paid" || e.status === "Salary Advance" || !e.status),
		)
		.reduce((s, e) => s + Number(e.amount || 0), 0);
	const cashOpening = Number((snapshot.settings && snapshot.settings.cashOpeningBalance) || 0);
	const cashSupPayments = asArray(snapshot.supplierPayments)
		.filter((p) => p.mode === "Cash")
		.reduce((s, p) => s + Number(p.amount || 0), 0);

	let contraCashIn = 0;
	let contraCashOut = 0;
	for (const ct of asArray(snapshot.contraEntries)) {
		const amt = Number(ct.amount || 0);
		if (ct.toAccount === "CASH") contraCashIn += amt;
		if (ct.fromAccount === "CASH") contraCashOut += amt;
	}

	const prashikTotalReceived =
		cashOpening +
		spCash["PRASHIK HAJARE"] +
		otherOfficeCash +
		totalHandedToPrashikAccepted +
		contraCashIn;
	const prashikInHand = Number(
		Math.max(
			0,
			prashikTotalReceived - totalBankDeposits - totalCashExpenses - cashSupPayments - contraCashOut,
		).toFixed(2),
	);

	const totalCashInHand = Number(
		(
			prashikInHand +
			gopalInHand +
			otherCashHolders.reduce((s, x) => s + x.amount, 0)
		).toFixed(2),
	);

	const pendingCheques: PendingChequeRow[] = collections
		.filter((c) => c.mode === "Cheque" && (c.chequeStatus || "Pending") === "Pending")
		.map((c) => {
			let locationLabel = "With Staff";
			if (c.chequeLocation === "DEPOSITED_BANK") {
				locationLabel = "In Bank";
			} else if (c.chequeLocation === "AT_OFFICE" || Boolean(c.chequeHandedToPrashik)) {
				locationLabel = "At Office";
			} else if (c.salespersonName) {
				locationLabel = `With ${formatStaffShortName(c.salespersonName)}`;
			}
			const chqDate = recordDateOnly(c.chequeDate || c.date);
			return {
				partyName: asText(c.partyName, "Party") || "Party",
				amount: Number(c.amount || 0),
				chequeNo: asText(c.chequeNo, "Cheque") || "Cheque",
				chequeDate: chqDate,
				locationLabel,
			};
		})
		.sort((a, b) => a.chequeDate.localeCompare(b.chequeDate));

	const pendingChequesTotal = Number(
		pendingCheques.reduce((s, c) => s + c.amount, 0).toFixed(2),
	);

	return {
		prashikInHand,
		gopalInHand,
		gopalPendingApprovalAmt,
		otherCashHolders,
		totalCashInHand,
		pendingCheques,
		pendingChequesTotal,
	};
}

function computeMarketDueSummary(
	snapshot: ErpStateSnapshot,
	company: CompanyKey,
	istDateStr: string,
): {
	totalMarketDue: number;
	duePartiesCount: number;
	totalPartiesCount: number;
	overdue60Amt: number;
	overdue60Count: number;
} {
	const orders = asArray(snapshot.orders);
	const collections = asArray(snapshot.collections);
	const returns = asArray(snapshot.salesReturns);
	const parties = asArray(snapshot.parties);

	const refDateMs = Date.parse(`${istDateStr}T00:00:00Z`);
	let totalMarketDue = 0;
	let duePartiesCount = 0;
	let overdue60Amt = 0;
	let overdue60Count = 0;

	for (const party of parties) {
		const pNameClean = asText(party.name).trim().toUpperCase();
		const partyOrders = orders.filter(
			(o) =>
				o.partyId === party.id ||
				(o.partyName && asText(o.partyName).trim().toUpperCase() === pNameClean),
		);
		const dispatchedSales = partyOrders.reduce(
			(s, o) => s + getOrderDispatchedAmount(o, company),
			0,
		);

		const partyCols = collections.filter(
			(c) =>
				c.partyId === party.id ||
				(c.partyName && asText(c.partyName).trim().toUpperCase() === pNameClean),
		);
		const totalPaid = partyCols
			.filter(
				(c) =>
					c.mode === "Cash" ||
					c.mode === "Bank" ||
					c.mode === "Online" ||
					c.mode === "UPI" ||
					(c.mode === "Cheque" &&
						c.chequeStatus === "Cleared" &&
						!c.alreadyAdjustedInOutstanding),
			)
			.reduce((s, c) => s + Number(c.amount || 0), 0);

		const totalReturns = returns
			.filter(
				(r) =>
					r.partyId === party.id ||
					(r.partyName && asText(r.partyName).trim().toUpperCase() === pNameClean),
			)
			.reduce((s, r) => s + Number(r.totalCreditAmt || 0), 0);

		const openingBal = Number(party.openingBalance || 0);
		const rawNet = Number((openingBal + dispatchedSales - totalPaid - totalReturns).toFixed(2));
		const netBalance = Math.abs(rawNet) < 0.01 ? 0 : rawNet;
		if (netBalance <= 0) continue;

		totalMarketDue += netBalance;
		duePartiesCount++;

		// FIFO unpaid-invoice aging (matches getComputedParties)
		let lastDateStr = asText(party.lastPaymentDate);
		for (const c of partyCols) {
			const d = recordDateOnly(c.date);
			if (d && d > lastDateStr) lastDateStr = d;
		}
		if (!lastDateStr) {
			for (const o of partyOrders) {
				const d = recordDateOnly(o.date);
				if (d && d > lastDateStr) lastDateStr = d;
			}
		}

		let oldestUnpaidDateStr = "";
		let remainingCredits = totalPaid + totalReturns;
		if (openingBal > 0) {
			if (remainingCredits >= openingBal) {
				remainingCredits -= openingBal;
			} else {
				remainingCredits = 0;
				oldestUnpaidDateStr = asText(party.lastPaymentDate);
			}
		}
		if (!oldestUnpaidDateStr) {
			const dispatchedChrono = partyOrders
				.map((o) => ({
					date: recordDateOnly(o.date),
					dispAmt: getOrderDispatchedAmount(o, company),
				}))
				.filter((x) => x.dispAmt > 0)
				.sort((a, b) => a.date.localeCompare(b.date));
			for (const ordEntry of dispatchedChrono) {
				if (remainingCredits >= ordEntry.dispAmt - 0.01) {
					remainingCredits -= ordEntry.dispAmt;
				} else {
					oldestUnpaidDateStr = ordEntry.date;
					break;
				}
			}
		}

		const agingDateStr = recordDateOnly(oldestUnpaidDateStr || lastDateStr);
		if (agingDateStr && !Number.isNaN(refDateMs)) {
			const dMs = Date.parse(`${agingDateStr}T00:00:00Z`);
			if (!Number.isNaN(dMs)) {
				const pendingDays = Math.max(0, Math.floor((refDateMs - dMs) / DAY_MS));
				if (pendingDays > 60) {
					overdue60Amt += netBalance;
					overdue60Count++;
				}
			}
		}
	}

	return {
		totalMarketDue: Number(totalMarketDue.toFixed(2)),
		duePartiesCount,
		totalPartiesCount: parties.length,
		overdue60Amt: Number(overdue60Amt.toFixed(2)),
		overdue60Count,
	};
}

function _computeLowStockItems(
	snapshot: ErpStateSnapshot,
): Array<{ name: string; available: number; limit: number }> {
	const products = asArray(snapshot.products);
	const dispatchedByProd: Record<string, number> = {};
	const bookedByProd: Record<string, number> = {};
	const goodReturnByProd: Record<string, number> = {};
	const purchaseReturnByProd: Record<string, number> = {};

	const resolveProdId = (pid: unknown, pname: unknown, pcode?: unknown): string | undefined => {
		if (typeof pid === "string" && pid && products.some((p) => p.id === pid)) {
			return pid;
		}
		const cleanCode = asText(pcode).trim().toLowerCase();
		if (cleanCode) {
			const byCode = products.find((p) => asText(p.code).trim().toLowerCase() === cleanCode);
			if (byCode) return byCode.id;
		}
		const clean = asText(pname).trim().toLowerCase();
		if (!clean) return undefined;
		const found = products.find((p) => asText(p.name).trim().toLowerCase() === clean);
		return found ? found.id : undefined;
	};

	for (const o of asArray(snapshot.orders)) {
		if (o.isReplacementDiff || o.status === "CANCELLED") continue;
		if (Array.isArray(o.items) && o.items.length > 0) {
			const items = o.items as OrderSubItem[];
			const anyItemDisp = items.some((it) => Number(it.dispatchedQty || 0) > 0);
			const legacyFullDisp =
				!anyItemDisp &&
				Number(o.dispatchedQty || 0) >= Number(o.orderQty || 0) &&
				Number(o.orderQty || 0) > 0;
			const legacyRatio =
				!anyItemDisp && !legacyFullDisp && Number(o.orderQty || 0) > 0
					? Math.min(1, Number(o.dispatchedQty || 0) / Number(o.orderQty || 1))
					: 0;

			for (const it of items) {
				const pid = resolveProdId(it.productId, it.productName, it.code);
				if (!pid) continue;
				const q = Number(it.qty || 0);
				const dq = anyItemDisp
					? Number(it.dispatchedQty || 0)
					: legacyFullDisp
						? q
						: Math.round(q * legacyRatio);
				dispatchedByProd[pid] = (dispatchedByProd[pid] || 0) + dq;
				bookedByProd[pid] = (bookedByProd[pid] || 0) + Math.max(0, q - dq);
			}
		} else {
			const pid = resolveProdId(o.productId, o.productName, o.code);
			if (!pid) continue;
			const q = Number(o.orderQty || 0);
			const dq = Number(o.dispatchedQty || 0);
			dispatchedByProd[pid] = (dispatchedByProd[pid] || 0) + dq;
			bookedByProd[pid] = (bookedByProd[pid] || 0) + Math.max(0, q - dq);
		}
	}

	for (const r of asArray(snapshot.salesReturns)) {
		if (r.returnCondition !== "Good") continue;
		const pid = resolveProdId(r.productId, r.productName);
		if (pid) goodReturnByProd[pid] = (goodReturnByProd[pid] || 0) + Number(r.qty || 0);
	}

	for (const rep of asArray(snapshot.replacements)) {
		const st = asText(rep.status, "Pending") || "Pending";
		if (st !== "Approved" && st !== "Sent to Company" && st !== "Settled") continue;
		const q = Number(rep.qty || 0);
		if (q <= 0) continue;
		const defPid = resolveProdId(rep.defectiveProductId, rep.defectiveProductName);
		const newPid = resolveProdId(rep.newProductId, rep.newProductName) || defPid;
		if (newPid) {
			dispatchedByProd[newPid] = (dispatchedByProd[newPid] || 0) + q;
			if (st === "Settled" && rep.companyReturnedStock === true) {
				goodReturnByProd[newPid] = (goodReturnByProd[newPid] || 0) + q;
			}
		}
	}

	for (const dn of asArray(snapshot.debitNotes)) {
		if (dn.reduceStock === false) continue;
		const pid = resolveProdId(dn.productId, dn.productName);
		if (pid) purchaseReturnByProd[pid] = (purchaseReturnByProd[pid] || 0) + Number(dn.qty || 0);
	}

	const lowItems: Array<{ name: string; available: number; limit: number }> = [];
	for (const p of products) {
		if (p.hideFromSales === true) continue;
		const rawDispatched = dispatchedByProd[p.id] || 0;
		const rawGoodReturn = goodReturnByProd[p.id] || 0;
		const rawPurchaseReturn = purchaseReturnByProd[p.id] || 0;
		const dispatched = Math.max(0, rawDispatched - Number(p.stockDispatchedOffset || 0));
		const returnedGood = Math.max(0, rawGoodReturn - Number(p.stockGoodReturnOffset || 0));
		const returnedToSupplier = Math.max(0, rawPurchaseReturn - Number(p.stockPurchaseReturnOffset || 0));
		const totalIn =
			Number(p.openingStock || 0) +
			Number(p.inwardStock || 0) +
			returnedGood -
			returnedToSupplier;
		const totalStock = totalIn - dispatched;
		const available = totalStock - (bookedByProd[p.id] || 0);
		const limit = Number(p.lowStockLimit != null ? p.lowStockLimit : 3);
		if (available <= limit) {
			lowItems.push({
				name: asText(p.name || p.sku, "Product") || "Product",
				available,
				limit,
			});
		}
	}

	lowItems.sort((a, b) => a.available - b.available);
	return lowItems;
}

function fmtMonthYearDisplay(yyyyMmDd: string): string {
	const m = /^(\d{4})-(\d{2})/.exec(String(yyyyMmDd || "").trim());
	if (!m) return String(yyyyMmDd || "-");
	const monthIdx = Math.max(0, Math.min(11, Number(m[2]) - 1));
	return `${MONTHS_SHORT[monthIdx]} ${m[1]}`;
}

function fmtAmtOrNil(value: number): string {
	return value > 0 ? fmtINR(value) : "Nil";
}

function getMonthRealizedCollections(snapshot: ErpStateSnapshot, istDateStr: string): ErpRecord[] {
	const monthPrefix = String(istDateStr || "").trim().slice(0, 7);
	return asArray(snapshot.collections).filter((c) => {
		const d = recordDateOnly(c.date);
		if (!d.startsWith(monthPrefix) || d > istDateStr) return false;
		return (
			c.mode === "Cash" ||
			c.mode === "Bank" ||
			c.mode === "Online" ||
			c.mode === "UPI" ||
			(c.mode === "Cheque" && c.chequeStatus === "Cleared")
		);
	});
}

function buildMonthlyCollectionLines(snapshot: ErpStateSnapshot, istDateStr: string): string[] {
	const co = snapshot.company;
	const monthCols = getMonthRealizedCollections(snapshot, istDateStr);

	const cashAmt = monthCols
		.filter((c) => c.mode === "Cash")
		.reduce((s, c) => s + Number(c.amount || 0), 0);
	const upiBankAmt = monthCols
		.filter((c) => c.mode === "Bank" || c.mode === "Online" || c.mode === "UPI")
		.reduce((s, c) => s + Number(c.amount || 0), 0);
	const clrChqAmt = monthCols
		.filter((c) => c.mode === "Cheque" && c.chequeStatus === "Cleared")
		.reduce((s, c) => s + Number(c.amount || 0), 0);
	const totalAmt = cashAmt + upiBankAmt + clrChqAmt;

	const lines = [
		`📅 Monthly Collection (${fmtMonthYearDisplay(istDateStr)}): ${fmtINR(totalAmt)}`,
		` (Cash: ${fmtAmtOrNil(cashAmt)} | UPI/Bank: ${fmtAmtOrNil(upiBankAmt)} | Clr Chq: ${fmtAmtOrNil(clrChqAmt)})`,
	];

	if (co === "SHIVOM") {
		const accTotals: Record<string, number> = { SAVITA: 0, ROSHAN: 0, PRASHIK: 0 };
		for (const c of monthCols) {
			if (c.mode === "Cash") continue;
			const rawAcc = normalizeBankAccountId(c.depositAccount, "SHIVOM") || "ROSHAN";
			const accKey = rawAcc in accTotals ? rawAcc : "ROSHAN";
			accTotals[accKey] += Number(c.amount || 0);
		}
		lines.push(
			` (Savita A/c: ${fmtAmtOrNil(accTotals.SAVITA)} | Roshan A/c: ${fmtAmtOrNil(accTotals.ROSHAN)} | Prashik A/c: ${fmtAmtOrNil(accTotals.PRASHIK)})`,
		);
	}

	return lines;
}

function buildCashLines(cash: CashAndChequesResult, mode: "opening" | "closing"): string[] {
	const header = mode === "opening" ? "💵 Cash in Hand:" : "💵 Closing Cash in Hand:";
	const gopalLabel =
		cash.gopalPendingApprovalAmt > 0
			? `Gopal Ambagade (In Hand • ${fmtINR(cash.gopalPendingApprovalAmt)} Accept Pending)`
			: "Gopal Ambagade (In Hand)";
	return [
		header,
		`• Prashik Hajare (Office Cash Box): ${fmtINR(cash.prashikInHand)}`,
		`• ${gopalLabel}: ${fmtINR(cash.gopalInHand)}`,
		...cash.otherCashHolders.map((h) => `• ${h.name} (In Hand): ${fmtINR(h.amount)}`),
		`💼 Total Cash in Hand: ${fmtINR(cash.totalCashInHand)}`,
	];
}

function _buildPendingChequesLines(
	cash: CashAndChequesResult,
	istDateStr: string,
	mode: "morning" | "closing",
): string[] {
	if (cash.pendingCheques.length === 0) {
		return [mode === "morning" ? "📝 Pending Cheques: Nil" : "📝 All Pending Cheques: Nil"];
	}
	const heading =
		mode === "morning"
			? `📝 Pending Cheques (${cash.pendingCheques.length} ${cash.pendingCheques.length === 1 ? "Cheque" : "Cheques"} • ${fmtINR(cash.pendingChequesTotal)}):`
			: `📝 All Pending Cheques (${cash.pendingCheques.length} ${cash.pendingCheques.length === 1 ? "Cheque" : "Cheques"} • ${fmtINR(cash.pendingChequesTotal)}):`;

	const rows = cash.pendingCheques.map((c, idx) => {
		let dueTag = "";
		if (mode === "morning" && c.chequeDate) {
			if (c.chequeDate === istDateStr) dueTag = " ⚠️ DUE TODAY";
			else if (c.chequeDate < istDateStr) dueTag = " 🔴 OVERDUE";
		}
		const dtLabel = c.chequeDate ? fmtDateDisplay(c.chequeDate) : "-";
		return `${idx + 1}. 📅 ${dtLabel}${dueTag} • ${c.partyName} — ${fmtINR(c.amount)} (#${c.chequeNo} • ${c.locationLabel})`;
	});
	return [heading, ...rows];
}

export function buildMorningOpeningReport(snapshot: ErpStateSnapshot, istDateStr: string): string {
	const co = snapshot.company;
	const coName = co === "SHIVOM" ? "Shivom Sales & Services" : "Madhav Enterprises";

	const pettyCashBal = computePettyCashBalance(snapshot);
	const cash = computeCashAndCheques(snapshot);
	const market = computeMarketDueSummary(snapshot, co, istDateStr);
	const monthlyCollectionLines = buildMonthlyCollectionLines(snapshot, istDateStr);

	let pendingOrdersCount = 0;
	let pendingDispatchAmt = 0;
	let readyOrdersCount = 0;
	let readyOrdersAmt = 0;
	for (const o of asArray(snapshot.orders)) {
		const chk = isOrderPendingDispatch(o, co);
		if (chk.pending) {
			pendingOrdersCount++;
			pendingDispatchAmt += chk.pendingAmt;
		} else {
			const rChk = isOrderReadyToDispatch(o, co);
			if (rChk.ready) {
				readyOrdersCount++;
				readyOrdersAmt += rChk.billedAmt;
			}
		}
	}

	const pendingExpenses = asArray(snapshot.expenses).filter((e) => e.status === "Pending");
	const pendingExpAmt = pendingExpenses.reduce((s, e) => s + Number(e.amount || 0), 0);
	const pendingReturns = asArray(snapshot.returnRequests).filter(
		(r) => (r.status || "Pending") === "Pending",
	);
	const pendingReplacements = asArray(snapshot.replacements).filter(
		(r) => (r.status || "Pending") === "Pending",
	);
	const pendingKmLogs = asArray(snapshot.pettyCashKmLogs).filter(
		(k) => (k.status || "Pending") === "Pending",
	);

	const approvalParts: string[] = [];
	if (pendingExpenses.length > 0) {
		approvalParts.push(`Expenses ${pendingExpenses.length} (${fmtINR(pendingExpAmt)})`);
	}
	if (pendingReturns.length > 0) approvalParts.push(`Returns ${pendingReturns.length}`);
	if (pendingReplacements.length > 0) {
		approvalParts.push(`Replacements ${pendingReplacements.length}`);
	}
	if (pendingKmLogs.length > 0) approvalParts.push(`KM ${pendingKmLogs.length}`);
	const approvalsLine =
		approvalParts.length > 0
			? `• Pending Approvals: ${approvalParts.join(" | ")}`
			: "• Pending Approvals: Nil";

	const dispatchLine =
		pendingOrdersCount > 0
			? `• Dispatch Pending: ${pendingOrdersCount} ${pendingOrdersCount === 1 ? "Order" : "Orders"} (${fmtINR(pendingDispatchAmt)})`
			: "• Dispatch Pending: Nil";

	const readyLine =
		readyOrdersCount > 0
			? `• Ready to Dispatch (Billed): ${readyOrdersCount} ${readyOrdersCount === 1 ? "Bill" : "Bills"} (${fmtINR(readyOrdersAmt)})`
			: "• Ready to Dispatch (Billed): Nil";

	const todayCheques = cash.pendingCheques.filter((c) => c.chequeDate === istDateStr);
	const todayChequesTotal = todayCheques.reduce((s, c) => s + c.amount, 0);
	const todayChequesLines =
		todayCheques.length > 0
			? [
					`• Today's Cheques (${todayCheques.length} • ${fmtINR(todayChequesTotal)}):`,
					...todayCheques.map(
						(c, idx) =>
							`  ${idx + 1}. ${c.partyName} — ${fmtINR(c.amount)} (#${c.chequeNo} • ${c.locationLabel})`,
					),
				]
			: [`• Today's Cheques: Nil`];

	const tomorrowStr = nextDateStr(istDateStr);
	const tomorrowCheques = cash.pendingCheques.filter((c) => c.chequeDate === tomorrowStr);
	const tomorrowChequesTotal = tomorrowCheques.reduce((s, c) => s + c.amount, 0);
	const tomorrowChequesLines =
		tomorrowCheques.length > 0
			? [
					`• Tomorrow's Cheques (${tomorrowCheques.length} • ${fmtINR(tomorrowChequesTotal)}):`,
					...tomorrowCheques.map(
						(c, idx) =>
							`  ${idx + 1}. ${c.partyName} — ${fmtINR(c.amount)} (#${c.chequeNo} • ${c.locationLabel})`,
					),
				]
			: [`• Tomorrow's Cheques: Nil`];

	const overdueLine =
		market.overdue60Count > 0
			? `⚠️ 60+ Overdue: ${fmtINR(market.overdue60Amt)} (${market.overdue60Count} ${market.overdue60Count === 1 ? "Party" : "Parties"})`
			: "⚠️ 60+ Overdue: Nil";

	return [
		`🤖 ERP BOT • Morning Brief (8:30 AM)`,
		`🏢 ${coName} • 📅 ${fmtDateDisplay(istDateStr)}`,
		``,
		`💼 Expense Account (Petty Cash): ${fmtINR(pettyCashBal)}`,
		...buildCashLines(cash, "opening"),
		``,
		`📦 Operations & Alerts:`,
		...todayChequesLines,
		...tomorrowChequesLines,
		dispatchLine,
		readyLine,
		approvalsLine,
		``,
		`🔴 Total Market Dues: ${fmtINR(market.totalMarketDue)} (${market.duePartiesCount} ${market.duePartiesCount === 1 ? "Party" : "Parties"})`,
		overdueLine,
		``,
		...monthlyCollectionLines,
	].join("\n");
}

type StaffBucketKey = "PRASHIK" | "GOPAL" | "VIKRAM" | "OFFICE";

function classifyStaffBucket(rawName: unknown): StaffBucketKey {
	const up = asText(rawName).trim().toUpperCase();
	if (up.includes("PRASHIK")) return "PRASHIK";
	if (up.includes("GOPAL")) return "GOPAL";
	if (up.includes("VIKARAM") || up.includes("VIKRAM")) return "VIKRAM";
	return "OFFICE";
}

function formatClosingCollectionDetail(c: ErpRecord, company: CompanyKey): string {
	if (c.mode === "Cash") return "Cash";
	if (c.mode === "Cheque") {
		const chqNo = asText(c.chequeNo, "Cheque") || "Cheque";
		const chqDt = recordDateOnly(c.chequeDate || c.date);
		return chqDt ? `Cheque #${chqNo} • Dt: ${fmtDateDisplay(chqDt)}` : `Cheque #${chqNo}`;
	}
	const rawAcc = asText(c.depositAccount);
	if (company === "MADHAV" && rawAcc === "MADHAV_QR") {
		return "Official QR → IOB";
	}
	const accLabel = getCompactBankLabel(rawAcc || (company === "SHIVOM" ? "ROSHAN" : "IOB"), company);
	return `UPI/Bank • ${accLabel}`;
}

export function buildNightClosingReport(snapshot: ErpStateSnapshot, istDateStr: string): string {
	const co = snapshot.company;
	const coName = co === "SHIVOM" ? "Shivom Sales & Services" : "Madhav Enterprises";

	const dayOrders = asArray(snapshot.orders).filter(
		(o) =>
			recordDateOnly(o.date) === istDateStr &&
			o.status !== "CANCELLED" &&
			!o.isReplacementDiff,
	);
	const bookedOrdersAmt = dayOrders.reduce((s, o) => s + getOrderTotalAmount(o), 0);

	const billedTodayOrders = asArray(snapshot.orders).filter((o) => {
		if (o.status === "CANCELLED" || o.isReplacementDiff) return false;
		const bDate = recordDateOnly(o.billDate) || recordDateOnly(o.dispatchDate);
		if (bDate) return bDate === istDateStr && getOrderDispatchedAmount(o, co) > 0;
		return recordDateOnly(o.date) === istDateStr && getOrderDispatchedAmount(o, co) > 0;
	});
	const _billedTodayAmt = billedTodayOrders.reduce(
		(s, o) => s + getOrderDispatchedAmount(o, co),
		0,
	);

	const dispatchedTodayOrders = asArray(snapshot.orders).filter((o) =>
		isOrderPhysicallyDispatchedOnDate(o, co, istDateStr),
	);
	const dispatchedTodayAmt = dispatchedTodayOrders.reduce(
		(s, o) => s + getOrderDispatchedAmount(o, co),
		0,
	);

	let readyPendingCount = 0;
	let readyPendingAmt = 0;
	for (const o of asArray(snapshot.orders)) {
		const rChk = isOrderReadyToDispatch(o, co);
		if (rChk.ready) {
			readyPendingCount++;
			readyPendingAmt += rChk.billedAmt;
		}
	}

	const dayCols = asArray(snapshot.collections).filter(
		(c) => recordDateOnly(c.date) === istDateStr,
	);
	const cashColsAmt = dayCols
		.filter((c) => c.mode === "Cash")
		.reduce((s, c) => s + Number(c.amount || 0), 0);
	const bankColsAmt = dayCols
		.filter(
			(c) =>
				c.mode === "Bank" ||
				c.mode === "Online" ||
				c.mode === "UPI" ||
				(c.mode === "Cheque" && c.chequeStatus === "Cleared"),
		)
		.reduce((s, c) => s + Number(c.amount || 0), 0);
	const pendingChqCols = dayCols.filter(
		(c) => c.mode === "Cheque" && (c.chequeStatus || "Pending") === "Pending",
	);
	const pendingChqAmt = pendingChqCols.reduce((s, c) => s + Number(c.amount || 0), 0);
	const realizedColAmt = cashColsAmt + bankColsAmt;

	// Group Orders & Collections by Staff (Prashik, Gopal, Vikram, plus Office/Owner if active today)
	const monthRealizedCols = getMonthRealizedCollections(snapshot, istDateStr);
	const staffDefs: Array<{ key: StaffBucketKey; label: string; allowCash: boolean }> = [
		{ key: "PRASHIK", label: "👔 Prashik Hajare", allowCash: true },
		{ key: "GOPAL", label: "🚶 Gopal Ambagade", allowCash: true },
		{ key: "VIKRAM", label: "🚶 Vikram Singh Chouhan", allowCash: false },
		{ key: "OFFICE", label: "🏢 Office / Owner / Accountant", allowCash: true },
	];

	const staffSectionLines: string[] = [];
	let staffIdx = 0;
	for (const st of staffDefs) {
		const stOrders = dayOrders.filter((o) => classifyStaffBucket(o.salespersonName) === st.key);
		const stCols = dayCols.filter((c) => classifyStaffBucket(c.salespersonName) === st.key);
		if (st.key === "OFFICE" && stOrders.length === 0 && stCols.length === 0) {
			continue;
		}
		const staffMonthCol = monthRealizedCols
			.filter((c) => classifyStaffBucket(c.salespersonName) === st.key)
			.reduce((s, c) => s + Number(c.amount || 0), 0);

		staffIdx++;
		if (staffIdx > 1) staffSectionLines.push("");
		staffSectionLines.push(`${staffIdx}. ${st.label} (Month Col: ${fmtINR(staffMonthCol)}):`);

		if (stOrders.length === 0) {
			staffSectionLines.push(`   • Orders: Nil`);
		} else {
			const ordTotal = stOrders.reduce((s, o) => s + getOrderTotalAmount(o), 0);
			staffSectionLines.push(
				`   • Orders (${stOrders.length} ${stOrders.length === 1 ? "Bill" : "Bills"}):`,
			);
			for (const o of stOrders) {
				const memo = asText(o.memoNo) || (o.orderNo ? `OB-${asText(o.orderNo)}` : "ORD");
				const pName = asText(o.partyName, "Party") || "Party";
				staffSectionLines.push(
					`     - #${memo} • ${pName} — ${fmtINR(getOrderTotalAmount(o))}`,
				);
			}
			staffSectionLines.push(`     ➜ Total Orders: ${fmtINR(ordTotal)}`);
		}

		if (stCols.length === 0) {
			staffSectionLines.push(`   • Collections: Nil`);
		} else {
			let stCash = 0;
			let stUpi = 0;
			let stChq = 0;
			staffSectionLines.push(
				`   • Collections (${stCols.length} ${stCols.length === 1 ? "Receipt" : "Receipts"}):`,
			);
			for (const c of stCols) {
				const amt = Number(c.amount || 0);
				if (c.mode === "Cash") stCash += amt;
				else if (c.mode === "Cheque") stChq += amt;
				else stUpi += amt;
				staffSectionLines.push(
					`     - ${asText(c.partyName, "Party") || "Party"} — ${fmtINR(amt)} (${formatClosingCollectionDetail(c, co)})`,
				);
			}
			const stColTotal = stCash + stUpi + stChq;
			staffSectionLines.push(`     ➜ Today's Collection: ${fmtINR(stColTotal)}`);
			const breakupLine = st.allowCash
				? `     (Cash: ${fmtAmtOrNil(stCash)} | UPI/Bank: ${fmtAmtOrNil(stUpi)} | Cheque: ${fmtAmtOrNil(stChq)})`
				: `     (UPI/Bank: ${fmtAmtOrNil(stUpi)} | Cheque: ${fmtAmtOrNil(stChq)})`;
			staffSectionLines.push(breakupLine);
		}
	}

	const defaultAccId = co === "SHIVOM" ? "ROSHAN" : "IOB";

	// Expenses & Petrol KM today
	const dayExps = asArray(snapshot.expenses).filter((e) => recordDateOnly(e.date) === istDateStr);
	const pettyExpsToday = dayExps.filter((e) => e.mode === "PettyCash" || e.mode === "Cash");
	const pettyExpsTodayAmt = pettyExpsToday.reduce((s, e) => s + Number(e.amount || 0), 0);
	const bankExpsToday = dayExps.filter((e) => e.mode === "Bank");
	const bankExpsTodayAmt = bankExpsToday.reduce((s, e) => s + Number(e.amount || 0), 0);
	const bankExpAccLabels = Array.from(
		new Set(bankExpsToday.map((e) => getCompactBankLabel(e.bankAccount || defaultAccId, co))),
	);

	const dayKmLogs = asArray(snapshot.pettyCashKmLogs).filter(
		(k) => recordDateOnly(k.date) === istDateStr && k.entryType !== "advance",
	);
	const totalKmToday = dayKmLogs.reduce((s, k) => s + Number(k.totalKm || 0), 0);
	const totalKmAmtToday = dayKmLogs.reduce((s, k) => s + Number(k.amount || 0), 0);

	const pettyExpStr =
		pettyExpsToday.length > 0 ? `${fmtINR(pettyExpsTodayAmt)}` : "Nil";
	const bankExpStr =
		bankExpsToday.length > 0
			? `${fmtINR(bankExpsTodayAmt)} (${bankExpAccLabels.join(", ")})`
			: "Nil";
	const kmStr =
		totalKmToday > 0 ? `${totalKmToday} km (${fmtINR(totalKmAmtToday)})` : "Nil";

	const pettyCashBal = computePettyCashBalance(snapshot);
	const cash = computeCashAndCheques(snapshot);
	const market = computeMarketDueSummary(snapshot, co, istDateStr);
	const monthlyCollectionLines = buildMonthlyCollectionLines(snapshot, istDateStr);

	const unsubmittedCheques = asArray(snapshot.collections)
		.filter((c) => {
			if (c.mode !== "Cheque" || (c.chequeStatus || "Pending") !== "Pending") return false;
			if (c.chequeLocation === "AT_OFFICE" || Boolean(c.chequeHandedToPrashik)) return false;
			if (c.chequeLocation === "DEPOSITED_BANK") return false;
			return true;
		})
		.map((c) => {
			const chqDate = recordDateOnly(c.chequeDate || c.date);
			const holder = c.salespersonName ? `With ${formatStaffShortName(c.salespersonName)}` : "With Staff";
			return {
				partyName: asText(c.partyName, "Party") || "Party",
				amount: Number(c.amount || 0),
				chequeNo: asText(c.chequeNo, "Cheque") || "Cheque",
				chequeDate: chqDate,
				holder,
			};
		})
		.sort((a, b) => a.chequeDate.localeCompare(b.chequeDate));

	const unsubmittedChequesTotal = unsubmittedCheques.reduce((s, c) => s + c.amount, 0);
	const unsubmittedChequesLines =
		unsubmittedCheques.length > 0
			? [
					`📝 Cheques Pending Office Submission (${unsubmittedCheques.length} • ${fmtINR(unsubmittedChequesTotal)}):`,
					...unsubmittedCheques.map((c, idx) => {
						const dtLabel = c.chequeDate ? fmtDateDisplay(c.chequeDate) : "-";
						return `${idx + 1}. ${c.partyName} — ${fmtINR(c.amount)} (#${c.chequeNo} • Dt: ${dtLabel} • ${c.holder})`;
					}),
				]
			: [`📝 Cheques Pending Office Submission: Nil`];

	return [
		`🤖 ERP BOT • Daily Closing Report (9:30 PM)`,
		`🏢 ${coName} • 📅 ${fmtDateDisplay(istDateStr)}`,
		`=========================================`,
		`👥 Staff-wise Today's Work:`,
		...staffSectionLines,
		``,
		`📊 Today's Summary:`,
		`• Orders: ${dayOrders.length} ${dayOrders.length === 1 ? "Bill" : "Bills"} (${fmtINR(bookedOrdersAmt)})`,
		`• Dispatched: ${dispatchedTodayOrders.length} ${dispatchedTodayOrders.length === 1 ? "Bill" : "Bills"} (${fmtINR(dispatchedTodayAmt)})`,
		`• Collection: ${fmtINR(realizedColAmt)} (Cash: ${fmtINR(cashColsAmt)} | UPI/Bank: ${fmtINR(bankColsAmt)})${pendingChqCols.length > 0 ? ` | Chq: ${fmtINR(pendingChqAmt)}` : ""}`,
		`• Expenses: Petty Cash ${pettyExpStr} | Bank ${bankExpStr} | Petrol: ${kmStr}`,
		``,
		`💼 Expense Account (Petty Cash): ${fmtINR(pettyCashBal)}`,
		...buildCashLines(cash, "closing"),
		``,
		...unsubmittedChequesLines,
		``,
		`🔴 Total Market Dues: ${fmtINR(market.totalMarketDue)} (${market.duePartiesCount} ${market.duePartiesCount === 1 ? "Party" : "Parties"})`,
		``,
		...monthlyCollectionLines,
		`=========================================`,
	].join("\n");
}

export function buildDailyBotChatRecord(
	snapshot: ErpStateSnapshot,
	reportType: DailyBotReportType,
	istDateStr: string,
	timestampMs: number,
): ChatMessageRecord {
	const co = snapshot.company;
	const text =
		reportType === "morning"
			? buildMorningOpeningReport(snapshot, istDateStr)
			: buildNightClosingReport(snapshot, istDateStr);

	return {
		id: buildAutoDailyReportId(reportType, co, istDateStr),
		channel: co,
		senderId: "ERP_BOT",
		senderName: "🤖 ERP BOT",
		senderRole: "System Bot",
		isBot: true,
		text,
		metadata: {
			type: reportType === "morning" ? "AUTO_MORNING_REPORT" : "AUTO_CLOSING_REPORT",
			reportType,
			date: istDateStr,
			scheduled: true,
			company: co,
		},
		createdAt: new Date(timestampMs).toISOString(),
		timestamp: timestampMs,
	};
}

export type ChequeLocationCode = "WITH_SALESPERSON" | "AT_OFFICE" | "DEPOSITED_BANK";

export interface ChequeAlertItem {
	id: string;
	partyName: string;
	amount: number;
	chequeNo: string;
	chequeBank: string;
	chequeDate: string;
	salespersonName: string;
	location: ChequeLocationCode;
	locationLabel: string;
}

export interface FcmTokenEntry {
	token: string;
	staff: string;
	updated?: number;
}

export interface ChequePushPlan {
	token: string;
	staff: string;
	title: string;
	body: string;
}

export function buildAutoChequeAlertId(company: CompanyKey, istDateStr: string): string {
	return `bot_auto_cheque_alert_${company}_${istDateStr}`;
}

export function getPendingChequeAlertItems(snapshot: ErpStateSnapshot): ChequeAlertItem[] {
	const collections = asArray(snapshot.collections);
	return collections
		.filter((c) => c.mode === "Cheque" && (c.chequeStatus || "Pending") === "Pending")
		.map((c) => {
			let location: ChequeLocationCode = "WITH_SALESPERSON";
			let locationLabel = "With Staff";
			if (c.chequeLocation === "DEPOSITED_BANK") {
				location = "DEPOSITED_BANK";
				locationLabel = "In Bank";
			} else if (c.chequeLocation === "AT_OFFICE" || Boolean(c.chequeHandedToPrashik)) {
				location = "AT_OFFICE";
				locationLabel = "At Office";
			} else if (c.salespersonName) {
				locationLabel = `With ${formatStaffShortName(c.salespersonName)}`;
			}
			return {
				id: asText(c.id),
				partyName: asText(c.partyName, "Party") || "Party",
				amount: Number(c.amount || 0),
				chequeNo: asText(c.chequeNo, "-") || "-",
				chequeBank: asText(c.chequeBank),
				chequeDate: recordDateOnly(c.chequeDate || c.date),
				salespersonName: asText(c.salespersonName),
				location,
				locationLabel,
			};
		})
		.sort((a, b) => a.chequeDate.localeCompare(b.chequeDate));
}

export function getDueTodayAndOverdueCheques(
	snapshot: ErpStateSnapshot,
	istDateStr: string,
): ChequeAlertItem[] {
	return getPendingChequeAlertItems(snapshot).filter(
		(c) => Boolean(c.chequeDate) && c.chequeDate <= istDateStr,
	);
}

export function getTomorrowUndepositedCheques(
	snapshot: ErpStateSnapshot,
	istDateStr: string,
): ChequeAlertItem[] {
	const tomorrowStr = nextDateStr(istDateStr);
	return getPendingChequeAlertItems(snapshot).filter(
		(c) => c.chequeDate === tomorrowStr && c.location !== "DEPOSITED_BANK",
	);
}

export function buildMorningChequeAlertReport(
	snapshot: ErpStateSnapshot,
	istDateStr: string,
): { text: string; items: ChequeAlertItem[] } | null {
	const items = getDueTodayAndOverdueCheques(snapshot, istDateStr);
	if (items.length === 0) return null;

	const co = snapshot.company;
	const coName = co === "SHIVOM" ? "Shivom Sales & Services" : "Madhav Enterprises";
	const dueToday = items.filter((c) => c.chequeDate === istDateStr);
	const overdue = items.filter((c) => c.chequeDate < istDateStr);
	const totalAmt = items.reduce((s, c) => s + c.amount, 0);

	const formatRow = (c: ChequeAlertItem, idx: number, tag: string) => {
		const collector = c.salespersonName ? `By ${formatStaffShortName(c.salespersonName)}` : "By Office";
		const bankPart = c.chequeBank ? ` (${c.chequeBank})` : "";
		return `${idx + 1}. ${tag} • 📅 ${fmtDateDisplay(c.chequeDate)} • ${c.partyName} — ${fmtINR(c.amount)} (#${c.chequeNo}${bankPart} • ${c.locationLabel} • ${collector})`;
	};

	const lines: string[] = [
		`=========================================`,
		`🏦 ERP BOT • Cheque Due & Overdue Alert (8:40 AM)`,
		`🏢 ${coName}`,
		`📅 Date: ${fmtDateDisplay(istDateStr)}`,
		`=========================================`,
	];

	if (dueToday.length > 0) {
		lines.push(`⚠️ DUE TODAY (${dueToday.length}):`);
		dueToday.forEach((c, idx) => lines.push(formatRow(c, idx, "⚠️ DUE TODAY")));
	}

	if (overdue.length > 0) {
		if (dueToday.length > 0) lines.push(`────────────────────`);
		lines.push(`🔴 OVERDUE (${overdue.length}):`);
		overdue.forEach((c, idx) => lines.push(formatRow(c, idx, "🔴 OVERDUE")));
	}

	lines.push(
		`────────────────────`,
		`💰 Total Alert Value: ${fmtINR(totalAmt)} (${items.length} ${items.length === 1 ? "Cheque" : "Cheques"})`,
		`📌 Action: Collect / Deposit & update Cheque Clearance Hub`,
		`🕒 Auto-Alert at 08:40 AM IST`,
		`=========================================`,
	);

	return { text: lines.join("\n"), items };
}

export function buildChequeAlertChatRecord(
	snapshot: ErpStateSnapshot,
	istDateStr: string,
	timestampMs: number,
): ChatMessageRecord | null {
	const report = buildMorningChequeAlertReport(snapshot, istDateStr);
	if (!report) return null;
	const co = snapshot.company;
	return {
		id: buildAutoChequeAlertId(co, istDateStr),
		channel: co,
		senderId: "ERP_BOT",
		senderName: "🤖 ERP BOT",
		senderRole: "System Bot",
		isBot: true,
		text: report.text,
		metadata: {
			type: "AUTO_CHEQUE_ALERT",
			date: istDateStr,
			scheduled: true,
			company: co,
			chequeCount: report.items.length,
		},
		createdAt: new Date(timestampMs).toISOString(),
		timestamp: timestampMs,
	};
}

function normalizeStaffMatchKey(name: unknown): string {
	return asText(name)
		.trim()
		.toUpperCase()
		.replace(/\s+/g, " ");
}

export function isOwnerOrPrashikStaffName(staffName: string): boolean {
	const norm = normalizeStaffMatchKey(staffName);
	if (!norm) return false;
	return (
		norm.includes("PRASHIK") ||
		norm.includes("SHYAM") ||
		norm.includes("ROSHAN") ||
		norm.includes("OWNER") ||
		norm.includes("ADMIN")
	);
}

export function doesTokenMatchCollector(tokenStaff: string, collectorName: string): boolean {
	const tok = normalizeStaffMatchKey(tokenStaff);
	const col = normalizeStaffMatchKey(collectorName);
	if (!tok || !col) return false;
	if (tok === col) return true;
	if ((tok.includes("VIKRAM") || tok.includes("VIKARAM")) && (col.includes("VIKRAM") || col.includes("VIKARAM"))) {
		return true;
	}
	const colFirst = col.split(" ")[0] || "";
	const tokFirst = tok.split(" ")[0] || "";
	if (colFirst.length >= 3 && (tok.includes(colFirst) || colFirst === tokFirst)) return true;
	if (tokFirst.length >= 3 && col.includes(tokFirst)) return true;
	return false;
}

export function buildTargetedChequePushPlans(options: {
	company: CompanyKey;
	mode: "morning" | "evening";
	items: ChequeAlertItem[];
	istDateStr: string;
	tokenEntries: FcmTokenEntry[];
}): ChequePushPlan[] {
	if (!options.items || options.items.length === 0 || !options.tokenEntries || options.tokenEntries.length === 0) {
		return [];
	}

	const coLabel = options.company === "SHIVOM" ? "Shivom Sales" : "Madhav Enterprises";
	const plans: ChequePushPlan[] = [];

	for (const entry of options.tokenEntries) {
		const token = String(entry.token || "").trim();
		if (!token) continue;
		const isLeader = isOwnerOrPrashikStaffName(entry.staff);
		const relevant = options.items.filter(
			(item) => isLeader || doesTokenMatchCollector(entry.staff, item.salespersonName),
		);
		if (relevant.length === 0) continue;

		const total = relevant.reduce((s, c) => s + c.amount, 0);
		if (options.mode === "evening") {
			const lines = relevant.slice(0, 4).map((c, idx) => {
				const by = c.salespersonName ? ` • By ${formatStaffShortName(c.salespersonName)}` : "";
				return `${idx + 1}. ${c.partyName} — ${fmtINR(c.amount)} (#${c.chequeNo} • ${c.locationLabel}${by})`;
			});
			if (relevant.length > 4) {
				lines.push(`+${relevant.length - 4} more cheque(s)`);
			}
			plans.push({
				token,
				staff: entry.staff,
				title: `⏰ Cheque Due Tomorrow • ${coLabel}`,
				body: `${relevant.length} ${relevant.length === 1 ? "Cheque" : "Cheques"} (${fmtINR(total)}) due on ${fmtDateDisplay(nextDateStr(options.istDateStr))}:\n${lines.join("\n")}`,
			});
		} else {
			const lines = relevant.slice(0, 4).map((c, idx) => {
				const tag = c.chequeDate < options.istDateStr ? "🔴 OVERDUE" : "⚠️ DUE TODAY";
				return `${idx + 1}. ${tag} • ${c.partyName} — ${fmtINR(c.amount)} (#${c.chequeNo} • ${c.locationLabel})`;
			});
			if (relevant.length > 4) {
				lines.push(`+${relevant.length - 4} more cheque(s)`);
			}
			plans.push({
				token,
				staff: entry.staff,
				title: `🏦 Cheque Due Alert • ${coLabel}`,
				body: `${relevant.length} ${relevant.length === 1 ? "Cheque" : "Cheques"} (${fmtINR(total)}) need action today:\n${lines.join("\n")}`,
			});
		}
	}

	return plans;
}

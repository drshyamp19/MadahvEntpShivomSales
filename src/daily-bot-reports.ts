import { BRANDS } from "./brands.ts";
import { asText, type ChatMessageRecord, type CompanyKey, type ErpRecord, type ErpStateSnapshot } from "./types.ts";

export type DailyBotReportType = "morning" | "closing" | "evening_cash";
export type ScheduledTaskKind =
	| "morning_report"
	| "closing_report"
	| "evening_cash_balance"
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
	const sign = safe < 0 ? "-" : "";
	const abs = Math.abs(safe);
	return (
		sign +
		"₹" +
		abs.toLocaleString("en-IN", {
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
	if (normalizedCron === "30 1 * * *" || normalizedCron === "0 3 * * *") return "morning";
	if (normalizedCron === "0 16 * * *") return "closing";
	const { hour } = getIstHourMinute(scheduledTimeMs || Date.now());
	return hour < 14 ? "morning" : "closing";
}

export function resolveScheduledTaskKind(
	cron: string | undefined,
	scheduledTimeMs?: number,
): ScheduledTaskKind {
	const normalizedCron = String(cron || "").trim();
	if (normalizedCron === "30 1 * * *" || normalizedCron === "0 3 * * *") return "morning_report";
	if (normalizedCron === "10 3 * * *" || normalizedCron === "30 2 * * *") return "morning_cheque_alert";
	if (normalizedCron === "30 11 * * *") return "evening_cheque_alert";
	if (normalizedCron === "0 14 * * *") return "evening_cash_balance";
	if (normalizedCron === "0 16 * * *") return "closing_report";
	const { hour, minute } = getIstHourMinute(scheduledTimeMs || Date.now());
	if (hour === 8 && minute >= 35) return "morning_cheque_alert";
	if (hour >= 16 && hour < 19) return "evening_cheque_alert";
	if (hour === 19 && minute >= 15 && minute <= 45) return "evening_cash_balance";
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

function isOrderCancelled(order: ErpRecord | null | undefined): boolean {
	return String(order?.status || "").trim().toUpperCase() === "CANCELLED";
}

function isOrderOnHold(order: ErpRecord | null | undefined): boolean {
	return String(order?.status || "").trim().toUpperCase() === "HOLD";
}

function isOrderPendingDispatch(
	order: ErpRecord,
	company: CompanyKey,
): { pending: boolean; pendingAmt: number } {
	if (!order || order.isReplacementDiff || isOrderCancelled(order) || isOrderOnHold(order)) {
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
	if (!order || order.isReplacementDiff || isOrderCancelled(order)) {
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
	if (!order || isOrderCancelled(order) || order.isReplacementDiff) return false;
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
		const isSal = String(e.id || "").startsWith("exp-sal-") || e.category === "Staff Salary";
		const expMode =
			e.mode ||
			(String(e.paymentMode || "").toUpperCase().includes("CASH") ? "Cash" : e.paymentMode ? "Bank" : "");
		if (
			expMode === "Bank" &&
			(e.status === "Paid" || e.status === "Salary Advance" || !e.status || (isSal && e.status === "Approved"))
		) {
			const aid = normalizeBankAccountId(e.bankAccount || defaultAccId, co);
			if (aid in totals) totals[aid] -= Number(e.amount || 0);
		}
	}

	for (const k of asArray(snapshot.pettyCashKmLogs)) {
		if (k.mode === "Bank" && (k.entryType === "advance" || k.status === "Paid")) {
			const amt = k.entryType === "advance" ? Number(k.amount || 0) : Number(k.netPaid ?? k.amount ?? 0);
			if (amt > 0) {
				const aid = normalizeBankAccountId(k.bankAccount || defaultAccId, co);
				if (aid in totals) totals[aid] -= amt;
			}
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
	roshanInHand: number;
	shyamInHand: number;
	gopalInHand: number;
	gopalPendingApprovalAmt: number;
	otherCashHolders: Array<{ name: string; amount: number }>;
	totalCashInHand: number;
	pendingCheques: PendingChequeRow[];
	pendingChequesTotal: number;
}

const OWNER_CASH_SPLIT_DATE = "2026-12-14";

function formatStaffShortName(rawName: unknown): string {
	const clean = asText(rawName).trim();
	if (!clean) return "Staff";
	const first = clean.split(/\s+/)[0] || clean;
	return first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
}

export function computeCashAndCheques(snapshot: ErpStateSnapshot): CashAndChequesResult {
	const spCash: Record<string, number> = {
		"PRASHIK HAJARE": 0,
		"GOPAL AMBAGADE": 0,
	};
	let otherOfficeCash = 0;
	let legacyOwnerCash = 0;
	let shyamSeparateCash = 0;
	let roshanSeparateCash = 0;
	const otherStaffCash: Record<string, number> = {};

	const isOfficeCollector = (n: string): boolean =>
		!n ||
		n.includes("OWNER") ||
		n.includes("ADMIN") ||
		n.includes("DIPALI") ||
		n.includes("DHANSHYAM") ||
		n.includes("ACCOUNTANT");

	const collections = asArray(snapshot.collections);
	for (const c of collections) {
		if (c.mode !== "Cash") continue;
		const amt = Number(c.amount || 0);
		const spName = asText(c.salespersonName).trim().toUpperCase();
		const cDate = recordDateOnly(c.date);
		if (spName.includes("VIKARAM") || spName.includes("VIKRAM")) {
			continue;
		}
		if (spName.includes("GOPAL")) spCash["GOPAL AMBAGADE"] += amt;
		else if (spName.includes("PRASHIK")) spCash["PRASHIK HAJARE"] += amt;
		else if (spName.includes("SHYAM")) {
			if (cDate >= OWNER_CASH_SPLIT_DATE) shyamSeparateCash += amt;
			else legacyOwnerCash += amt;
		} else if (spName.includes("ROSHAN")) {
			if (cDate >= OWNER_CASH_SPLIT_DATE) roshanSeparateCash += amt;
			else legacyOwnerCash += amt;
		} else if (isOfficeCollector(spName)) otherOfficeCash += amt;
		else otherStaffCash[spName] = (otherStaffCash[spName] || 0) + amt;
	}

	const handoversAccepted: Record<string, number> = { "GOPAL AMBAGADE": 0 };
	const handoversPending: Record<string, number> = { "GOPAL AMBAGADE": 0 };
	const otherHandoversAccepted: Record<string, number> = {};
	let toPrashikAccepted = 0;
	let toShyamAccepted = 0;
	let toRoshanAccepted = 0;

	let prashikOut = 0;
	let roshanOut = 0;
	let shyamOut = 0;

	for (const h of asArray(snapshot.cashHandovers)) {
		const amt = Number(h.amount || 0);
		const from = asText(h.fromStaffName).trim().toUpperCase();
		const to = asText(h.toStaffName || "PRASHIK HAJARE").trim().toUpperCase();
		const isAccepted = h.status === "Accepted" || h.status === "Received";
		const isPending = h.status === "Pending";

		if (from.includes("VIKARAM") || from.includes("VIKRAM")) continue;
		if (from.includes("GOPAL")) {
			if (isAccepted) handoversAccepted["GOPAL AMBAGADE"] += amt;
			else if (isPending) handoversPending["GOPAL AMBAGADE"] += amt;
		} else if (from) {
			if (isAccepted) otherHandoversAccepted[from] = (otherHandoversAccepted[from] || 0) + amt;
		}

		if (isAccepted) {
			const isBankDep =
				h.handoverType === "BANK_DEPOSIT" ||
				to.startsWith("BANK:") ||
				to.includes("DIRECT BANK DEPOSIT");
			if (isBankDep) {
				// Direct bank deposit goes directly into bankDeposits ledger; do not add to Prashik/Shyam/Roshan cash box
			} else if (to.includes("SHYAM")) {
				toShyamAccepted += amt;
				if (from.includes("ROSHAN")) roshanOut += amt;
				else if (!from.includes("GOPAL") && !from.includes("SHYAM")) prashikOut += amt;
			} else if (to.includes("ROSHAN")) {
				toRoshanAccepted += amt;
				if (from.includes("SHYAM")) shyamOut += amt;
				else if (!from.includes("GOPAL") && !from.includes("ROSHAN")) prashikOut += amt;
			} else {
				toPrashikAccepted += amt;
				if (from.includes("ROSHAN")) roshanOut += amt;
				else if (from.includes("SHYAM")) shyamOut += amt;
			}
		}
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

	const addOutBySource = (src: unknown, amt: number) => {
		const s = asText(src, "PRASHIK").trim().toUpperCase();
		if (s.includes("GOPAL")) return;
		if (s.includes("ROSHAN")) roshanOut += amt;
		else if (s.includes("SHYAM")) shyamOut += amt;
		else prashikOut += amt;
	};

	for (const b of asArray(snapshot.bankDeposits)) {
		addOutBySource(b.cashSource, Number(b.amount || 0));
	}
	for (const e of asArray(snapshot.expenses)) {
		const isSal = String(e.id || "").startsWith("exp-sal-") || e.category === "Staff Salary";
		const expMode =
			e.mode ||
			(String(e.paymentMode || "").toUpperCase().includes("CASH") ? "Cash" : e.paymentMode ? "Bank" : "");
		if (
			expMode === "Cash" &&
			(e.status === "Paid" || e.status === "Salary Advance" || !e.status || (isSal && e.status === "Approved"))
		) {
			addOutBySource(e.cashSource, Number(e.amount || 0));
		}
	}
	for (const k of asArray(snapshot.pettyCashKmLogs)) {
		if (k.mode === "Cash" && k.cashSource && (k.entryType === "advance" || k.status === "Paid")) {
			const amt = k.entryType === "advance" ? Number(k.amount || 0) : Number(k.netPaid ?? k.amount ?? 0);
			if (amt > 0) addOutBySource(k.cashSource, amt);
		}
	}
	const cashOpening = Number((snapshot.settings && snapshot.settings.cashOpeningBalance) || 0);
	for (const p of asArray(snapshot.supplierPayments)) {
		if (p.mode === "Cash") {
			addOutBySource(p.cashSource, Number(p.amount || 0));
		}
	}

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
		legacyOwnerCash +
		toPrashikAccepted +
		contraCashIn;
	const prashikInHand = Number(
		Math.max(0, prashikTotalReceived - prashikOut - contraCashOut).toFixed(2),
	);
	const roshanInHand = Number(Math.max(0, roshanSeparateCash + toRoshanAccepted - roshanOut).toFixed(2));
	const shyamInHand = Number(Math.max(0, shyamSeparateCash + toShyamAccepted - shyamOut).toFixed(2));

	const totalCashInHand = Number(
		(
			prashikInHand +
			roshanInHand +
			shyamInHand +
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
		roshanInHand,
		shyamInHand,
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
				!isOrderCancelled(o) &&
				(o.partyId === party.id ||
					(o.partyName && asText(o.partyName).trim().toUpperCase() === pNameClean)),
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
		if (o.isReplacementDiff || isOrderCancelled(o)) continue;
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
		const defPid = resolveProdId(rep.defectiveProductId, rep.defectiveProductName, rep.defectiveProductCode);
		const newPid = resolveProdId(rep.newProductId, rep.newProductName, rep.newProductCode) || defPid;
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
		const netDispatched = rawDispatched - Number(p.stockDispatchedOffset || 0);
		const returnedGood = Math.max(0, rawGoodReturn - Number(p.stockGoodReturnOffset || 0));
		const returnedToSupplier = Math.max(0, rawPurchaseReturn - Number(p.stockPurchaseReturnOffset || 0));
		const totalIn =
			Number(p.openingStock || 0) +
			Number(p.inwardStock || 0) +
			returnedGood -
			returnedToSupplier;
		const totalStock = totalIn - netDispatched;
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
			? `Gopal Ambagade (${fmtINR(cash.gopalPendingApprovalAmt)} Accept Pending)`
			: "Gopal Ambagade";
	return [
		header,
		`• Prashik Hajare : ${fmtINR(cash.prashikInHand)}`,
		...(cash.roshanInHand > 0 ? [`• Roshan Thakre : ${fmtINR(cash.roshanInHand)}`] : []),
		...(cash.shyamInHand > 0 ? [`• Shyam Pimplkar : ${fmtINR(cash.shyamInHand)}`] : []),
		`• ${gopalLabel} : ${fmtINR(cash.gopalInHand)}`,
		...cash.otherCashHolders.map((h) => `• ${h.name} : ${fmtINR(h.amount)}`),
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
	const pettyCashBal = computePettyCashBalance(snapshot);
	const cash = computeCashAndCheques(snapshot);

	return [
		`Morning Opening Balance`,
		`📅 ${fmtDateDisplay(istDateStr)}`,
		`💼 Expense Account : ${fmtINR(pettyCashBal)}`,
		...buildCashLines(cash, "opening"),
	].join("\n");
}

export function buildEveningCashBalanceReport(
	snapshot: ErpStateSnapshot,
	istDateStr: string,
): string {
	const pettyCashBal = computePettyCashBalance(snapshot);
	const cash = computeCashAndCheques(snapshot);

	return [
		`Evening Closing Balance`,
		`📅 ${fmtDateDisplay(istDateStr)}`,
		`💼 Expense Account : ${fmtINR(pettyCashBal)}`,
		...buildCashLines(cash, "closing"),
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
			!isOrderCancelled(o) &&
			!isOrderOnHold(o) &&
			!o.isReplacementDiff,
	);
	const bookedOrdersAmt = dayOrders.reduce((s, o) => s + getOrderTotalAmount(o), 0);

	const billedTodayOrders = asArray(snapshot.orders).filter((o) => {
		if (isOrderCancelled(o) || o.isReplacementDiff) return false;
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

	// Expenses & Petrol KM today (exclude Pending/Rejected/Cancelled and confidential Salary Advance)
	const dayExps = asArray(snapshot.expenses).filter(
		(e) =>
			recordDateOnly(e.date) === istDateStr &&
			e.status !== "Pending" &&
			e.status !== "Rejected" &&
			e.status !== "Cancelled" &&
			e.status !== "Salary Advance" &&
			e.category !== "Staff Salary / Advance",
	);
	const getExpMode = (e: ErpRecord) =>
		e.mode ||
		(String(e.paymentMode || "").toUpperCase().includes("CASH") ? "Cash" : e.paymentMode ? "Bank" : "");
	const pettyExpsToday = dayExps.filter((e) => {
		const m = getExpMode(e);
		return m === "PettyCash" || m === "Cash";
	});
	const pettyExpsTodayAmt = pettyExpsToday.reduce((s, e) => s + Number(e.amount || 0), 0);
	const bankExpsToday = dayExps.filter((e) => getExpMode(e) === "Bank");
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
		`Daily Closing Report (9:30 PM)`,
		`📅 ${fmtDateDisplay(istDateStr)}`,
		``,
		`👥 Staff-wise Today's Work:`,
		...staffSectionLines,
		``,
		`📊 Today's Summary:`,
		`• Orders: ${dayOrders.length} ${dayOrders.length === 1 ? "Bill" : "Bills"} (${fmtINR(bookedOrdersAmt)})`,
		`• Dispatched: ${dispatchedTodayOrders.length} ${dispatchedTodayOrders.length === 1 ? "Bill" : "Bills"} (${fmtINR(dispatchedTodayAmt)})`,
		`• Collection: ${fmtINR(realizedColAmt)} (Cash: ${fmtINR(cashColsAmt)} | UPI/Bank: ${fmtINR(bankColsAmt)})${pendingChqCols.length > 0 ? ` | Chq: ${fmtINR(pendingChqAmt)}` : ""}`,
		`• Expenses: Petty Cash ${pettyExpStr} | Bank ${bankExpStr} | Petrol: ${kmStr}`,
		``,
		`💼 Expense Account : ${fmtINR(pettyCashBal)}`,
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

function getDefaultBankDepositAccount(company: CompanyKey): string {
	return company === "SHIVOM" ? "ROSHAN" : "IOB";
}

interface StaffEodDef {
	key: "PRASHIK" | "GOPAL" | "VIKRAM";
	fullName: string;
	allowCash: boolean;
}

const INDIVIDUAL_EOD_STAFF: StaffEodDef[] = [
	{ key: "PRASHIK", fullName: "Prashik Hajare", allowCash: true },
	{ key: "GOPAL", fullName: "Gopal Ambagade", allowCash: true },
	{ key: "VIKRAM", fullName: "Vikram Singh Chouhan", allowCash: false },
];

function isNonDirectorOfficeCashCollector(rawName: unknown): boolean {
	const n = asText(rawName).trim().toUpperCase();
	if (!n) return true;
	if (n.includes("ROSHAN") || n.includes("SHYAM")) return false;
	return (
		n.includes("OWNER") ||
		n.includes("ADMIN") ||
		n.includes("DIPALI") ||
		n.includes("DHANSHYAM") ||
		n.includes("ACCOUNTANT")
	);
}

interface PrashikCashFlowResult {
	openingBalance: number;
	selfCashToday: number;
	gopalAcceptedToday: number;
	gopalPendingApprovalAmt: number;
	gopalPocket: number;
	gopalInHand: number;
	bankDepositsToday: number;
	bankDepositsByAcc: Record<string, number>;
	cashExpensesToday: number;
	cashSupPaymentsToday: number;
	contraCashInToday: number;
	contraCashOutToday: number;
	cashOutToday: number;
	closingCash: number;
	roshanInHand: number;
	shyamInHand: number;
	totalOfficeCash: number;
}

export function computePrashikCashFlowForDate(
	snapshot: ErpStateSnapshot,
	istDateStr: string,
): PrashikCashFlowResult {
	const co = snapshot.company;
	const defaultDepositAcc = getDefaultBankDepositAccount(co);
	const cashOpening = Number((snapshot.settings && snapshot.settings.cashOpeningBalance) || 0);

	let prashikBeforeIn = cashOpening;
	let prashikBeforeOut = 0;
	let selfCashToday = 0;
	let contraCashInToday = 0;
	let contraCashOutToday = 0;
	let directorHandoverOutToday = 0;

	let gopalCashTotal = 0;
	let gopalAcceptedAll = 0;
	let gopalPendingAll = 0;
	let gopalAcceptedToday = 0;

	let roshanInHand = 0;
	let shyamInHand = 0;

	for (const c of asArray(snapshot.collections)) {
		if (c.mode !== "Cash") continue;
		const d = recordDateOnly(c.date);
		if (d && d > istDateStr) continue;
		const amt = Number(c.amount || 0);
		const sp = asText(c.salespersonName).trim().toUpperCase();
		if (sp.includes("VIKARAM") || sp.includes("VIKRAM")) continue;

		if (sp.includes("GOPAL")) {
			gopalCashTotal += amt;
			continue;
		}
		if (sp.includes("ROSHAN")) {
			if (d >= OWNER_CASH_SPLIT_DATE) {
				roshanInHand += amt;
			} else {
				if (d && d < istDateStr) prashikBeforeIn += amt;
				else if (d === istDateStr) selfCashToday += amt;
			}
			continue;
		}
		if (sp.includes("SHYAM")) {
			if (d >= OWNER_CASH_SPLIT_DATE) {
				shyamInHand += amt;
			} else {
				if (d && d < istDateStr) prashikBeforeIn += amt;
				else if (d === istDateStr) selfCashToday += amt;
			}
			continue;
		}

		if (sp.includes("PRASHIK") || isNonDirectorOfficeCashCollector(sp)) {
			if (d && d < istDateStr) prashikBeforeIn += amt;
			else if (d === istDateStr) selfCashToday += amt;
		}
	}

	for (const h of asArray(snapshot.cashHandovers)) {
		const d = recordDateOnly(h.date);
		if (d && d > istDateStr) continue;
		const amt = Number(h.amount || 0);
		const from = asText(h.fromStaffName).trim().toUpperCase();
		const to = asText(h.toStaffName).trim().toUpperCase();
		const isAccepted = h.status === "Accepted" || h.status === "Received";
		const isPending = h.status === "Pending";

		if (from.includes("VIKARAM") || from.includes("VIKRAM")) continue;

		if (isAccepted && (to.includes("ROSHAN") || to.includes("SHYAM"))) {
			if (to.includes("ROSHAN")) roshanInHand += amt;
			if (to.includes("SHYAM")) shyamInHand += amt;
			if (from.includes("GOPAL")) {
				gopalAcceptedAll += amt;
			} else {
				if (!d || d < istDateStr) prashikBeforeOut += amt;
				else if (d === istDateStr) directorHandoverOutToday += amt;
			}
			continue;
		}

		if (from.includes("ROSHAN") && isAccepted) {
			roshanInHand -= amt;
			if (d && d < istDateStr) prashikBeforeIn += amt;
			else if (d === istDateStr) selfCashToday += amt;
			continue;
		}
		if (from.includes("SHYAM") && isAccepted) {
			shyamInHand -= amt;
			if (d && d < istDateStr) prashikBeforeIn += amt;
			else if (d === istDateStr) selfCashToday += amt;
			continue;
		}

		if (from.includes("GOPAL")) {
			const isBankDep =
				h.handoverType === "BANK_DEPOSIT" ||
				to.startsWith("BANK:") ||
				to.includes("DIRECT BANK DEPOSIT");
			if (isAccepted) {
				gopalAcceptedAll += amt;
				if (!isBankDep) {
					if (d && d < istDateStr) prashikBeforeIn += amt;
					else if (d === istDateStr) gopalAcceptedToday += amt;
				}
			} else if (isPending) {
				gopalPendingAll += amt;
			}
		} else if (from && isAccepted) {
			if (d && d < istDateStr) prashikBeforeIn += amt;
			else if (d === istDateStr) selfCashToday += amt;
		}
	}

	const bankDepositsByAcc: Record<string, number> = {};
	let bankDepositsToday = 0;
	for (const b of asArray(snapshot.bankDeposits)) {
		const d = recordDateOnly(b.date);
		if (d && d > istDateStr) continue;
		const amt = Number(b.amount || 0);
		const src = asText(b.cashSource, "PRASHIK").trim().toUpperCase();
		if (src.includes("ROSHAN")) {
			roshanInHand -= amt;
			continue;
		}
		if (src.includes("SHYAM")) {
			shyamInHand -= amt;
			continue;
		}
		if (src.includes("GOPAL")) {
			// Gopal's direct bank deposit never entered Prashik's cash box
			continue;
		}
		if (d && d < istDateStr) {
			prashikBeforeOut += amt;
		} else if (d === istDateStr) {
			bankDepositsToday += amt;
			const acc = normalizeBankAccountId(b.depositAccount || defaultDepositAcc, co) || defaultDepositAcc;
			bankDepositsByAcc[acc] = (bankDepositsByAcc[acc] || 0) + amt;
		}
	}

	let cashExpensesToday = 0;
	for (const e of asArray(snapshot.expenses)) {
		if (
			e.mode === "Cash" &&
			(e.status === "Paid" || e.status === "Salary Advance" || !e.status)
		) {
			const d = recordDateOnly(e.date);
			if (d && d > istDateStr) continue;
			const amt = Number(e.amount || 0);
			const src = asText(e.cashSource, "PRASHIK").trim().toUpperCase();
			if (src.includes("ROSHAN")) {
				roshanInHand -= amt;
				continue;
			}
			if (src.includes("SHYAM")) {
				shyamInHand -= amt;
				continue;
			}
			if (d && d < istDateStr) prashikBeforeOut += amt;
			else if (d === istDateStr) cashExpensesToday += amt;
		}
	}

	let cashSupPaymentsToday = 0;
	for (const p of asArray(snapshot.supplierPayments)) {
		if (p.mode !== "Cash") continue;
		const d = recordDateOnly(p.date);
		if (d && d > istDateStr) continue;
		const amt = Number(p.amount || 0);
		const src = asText(p.cashSource, "PRASHIK").trim().toUpperCase();
		if (src.includes("ROSHAN")) {
			roshanInHand -= amt;
			continue;
		}
		if (src.includes("SHYAM")) {
			shyamInHand -= amt;
			continue;
		}
		if (d && d < istDateStr) prashikBeforeOut += amt;
		else if (d === istDateStr) cashSupPaymentsToday += amt;
	}

	for (const ct of asArray(snapshot.contraEntries)) {
		const d = recordDateOnly(ct.date);
		if (d && d > istDateStr) continue;
		const amt = Number(ct.amount || 0);
		if (ct.toAccount === "CASH") {
			if (d && d < istDateStr) prashikBeforeIn += amt;
			else if (d === istDateStr) contraCashInToday += amt;
		}
		if (ct.fromAccount === "CASH") {
			if (d && d < istDateStr) prashikBeforeOut += amt;
			else if (d === istDateStr) contraCashOutToday += amt;
		}
	}

	const openingBalance = Number(Math.max(0, prashikBeforeIn - prashikBeforeOut).toFixed(2));
	const cashOutToday = Number(
		(
			bankDepositsToday +
			cashExpensesToday +
			cashSupPaymentsToday +
			contraCashOutToday +
			directorHandoverOutToday
		).toFixed(2),
	);
	const closingCash = Number(
		Math.max(
			0,
			openingBalance + selfCashToday + gopalAcceptedToday + contraCashInToday - cashOutToday,
		).toFixed(2),
	);

	const gopalPocket = Number(Math.max(0, gopalCashTotal - gopalAcceptedAll - gopalPendingAll).toFixed(2));
	const gopalPendingApprovalAmt = Number(Math.max(0, gopalPendingAll).toFixed(2));
	const gopalInHand = Number((gopalPocket + gopalPendingApprovalAmt).toFixed(2));

	const safeRoshan = Number(Math.max(0, roshanInHand).toFixed(2));
	const safeShyam = Number(Math.max(0, shyamInHand).toFixed(2));
	const totalOfficeCash = Number((closingCash + safeRoshan + safeShyam).toFixed(2));

	return {
		openingBalance,
		selfCashToday: Number(selfCashToday.toFixed(2)),
		gopalAcceptedToday: Number(gopalAcceptedToday.toFixed(2)),
		gopalPendingApprovalAmt,
		gopalPocket,
		gopalInHand,
		bankDepositsToday: Number(bankDepositsToday.toFixed(2)),
		bankDepositsByAcc,
		cashExpensesToday: Number(cashExpensesToday.toFixed(2)),
		cashSupPaymentsToday: Number(cashSupPaymentsToday.toFixed(2)),
		contraCashInToday: Number(contraCashInToday.toFixed(2)),
		contraCashOutToday: Number(contraCashOutToday.toFixed(2)),
		cashOutToday,
		closingCash,
		roshanInHand: safeRoshan,
		shyamInHand: safeShyam,
		totalOfficeCash,
	};
}

export function buildStaffIndividualEodReport(
	snapshot: ErpStateSnapshot,
	istDateStr: string,
	staffDef: StaffEodDef,
): string {
	const co = snapshot.company;
	const coName = co === "SHIVOM" ? "Shivom Sales & Services" : "Madhav Enterprises";
	const monthPrefix = String(istDateStr || "").trim().slice(0, 7);

	const dayOrders = asArray(snapshot.orders).filter(
		(o) =>
			recordDateOnly(o.date) === istDateStr &&
			!isOrderCancelled(o) &&
			!isOrderOnHold(o) &&
			!o.isReplacementDiff &&
			classifyStaffBucket(o.salespersonName) === staffDef.key,
	);
	const dayCols = asArray(snapshot.collections).filter(
		(c) =>
			recordDateOnly(c.date) === istDateStr &&
			classifyStaffBucket(c.salespersonName) === staffDef.key,
	);

	const orderLines: string[] = [];
	if (dayOrders.length === 0) {
		orderLines.push(`🛒 Orders Booked Today: Nil`);
	} else {
		const ordTotal = dayOrders.reduce((s, o) => s + getOrderTotalAmount(o), 0);
		orderLines.push(
			`🛒 Orders Booked Today (${dayOrders.length} ${dayOrders.length === 1 ? "Bill" : "Bills"}):`,
		);
		dayOrders.forEach((o, idx) => {
			const memo = asText(o.memoNo) || (o.orderNo ? `OB-${asText(o.orderNo)}` : "ORD");
			const pName = asText(o.partyName, "Party") || "Party";
			orderLines.push(`   ${idx + 1}. #${memo} • ${pName} — ${fmtINR(getOrderTotalAmount(o))}`);
		});
		orderLines.push(`   ➜ Total Orders: ${fmtINR(ordTotal)}`);
	}

	const colLines: string[] = [];
	if (dayCols.length === 0) {
		colLines.push(`💰 Collections Today: Nil`);
	} else {
		let stCash = 0;
		let stUpi = 0;
		let stChq = 0;
		colLines.push(
			`💰 Collections Today (${dayCols.length} ${dayCols.length === 1 ? "Receipt" : "Receipts"}):`,
		);
		dayCols.forEach((c, idx) => {
			const amt = Number(c.amount || 0);
			if (c.mode === "Cash") stCash += amt;
			else if (c.mode === "Cheque") stChq += amt;
			else stUpi += amt;
			colLines.push(
				`   ${idx + 1}. ${asText(c.partyName, "Party") || "Party"} — ${fmtINR(amt)} (${formatClosingCollectionDetail(c, co)})`,
			);
		});
		const stColTotal = stCash + stUpi + stChq;
		colLines.push(`   ➜ Today's Collection: ${fmtINR(stColTotal)}`);
		colLines.push(
			staffDef.allowCash
				? `   (Cash: ${fmtAmtOrNil(stCash)} | UPI/Bank: ${fmtAmtOrNil(stUpi)} | Cheque: ${fmtAmtOrNil(stChq)})`
				: `   (UPI/Bank: ${fmtAmtOrNil(stUpi)} | Cheque: ${fmtAmtOrNil(stChq)})`,
		);
	}

	const pendingChequesWithStaff = asArray(snapshot.collections)
		.filter((c) => {
			if (c.mode !== "Cheque" || (c.chequeStatus || "Pending") !== "Pending") return false;
			if (c.chequeLocation === "AT_OFFICE" || Boolean(c.chequeHandedToPrashik)) return false;
			if (c.chequeLocation === "DEPOSITED_BANK") return false;
			return classifyStaffBucket(c.salespersonName) === staffDef.key;
		})
		.map((c) => ({
			partyName: asText(c.partyName, "Party") || "Party",
			amount: Number(c.amount || 0),
			chequeNo: asText(c.chequeNo, "Cheque") || "Cheque",
			chequeDate: recordDateOnly(c.chequeDate || c.date),
		}))
		.sort((a, b) => a.chequeDate.localeCompare(b.chequeDate));

	const pendingLines: string[] = [`📌 Pending With You:`];
	if (staffDef.key === "GOPAL") {
		const cash = computePrashikCashFlowForDate(snapshot, istDateStr);
		if (cash.gopalInHand <= 0) {
			pendingLines.push(`   • Cash in Hand / Handover Pending: Nil`);
		} else if (cash.gopalPendingApprovalAmt > 0 && cash.gopalPocket <= 0) {
			pendingLines.push(
				`   • Cash in Hand / Handover Pending: ${fmtINR(cash.gopalInHand)} (Submitted • Accept Pending)`,
			);
		} else if (cash.gopalPendingApprovalAmt > 0) {
			pendingLines.push(
				`   • Cash in Hand / Handover Pending: ${fmtINR(cash.gopalInHand)} (Accept Pending: ${fmtINR(cash.gopalPendingApprovalAmt)} | Unsubmitted: ${fmtINR(cash.gopalPocket)})`,
			);
		} else {
			pendingLines.push(`   • Cash in Hand / Handover Pending: ${fmtINR(cash.gopalInHand)}`);
		}
	}

	if (pendingChequesWithStaff.length === 0) {
		pendingLines.push(`   • Cheques With You: Nil`);
	} else {
		const chqTot = pendingChequesWithStaff.reduce((s, c) => s + c.amount, 0);
		pendingLines.push(
			`   • Cheques With You (${pendingChequesWithStaff.length} • ${fmtINR(chqTot)}):`,
		);
		pendingChequesWithStaff.forEach((c, idx) => {
			const dtLabel = c.chequeDate ? fmtDateDisplay(c.chequeDate) : "-";
			pendingLines.push(
				`     ${idx + 1}. ${c.partyName} — ${fmtINR(c.amount)} (#${c.chequeNo} • Dt: ${dtLabel})`,
			);
		});
	}

	const monthOrdersAmt = asArray(snapshot.orders)
		.filter((o) => {
			const d = recordDateOnly(o.date);
			return (
				d.startsWith(monthPrefix) &&
				d <= istDateStr &&
				!isOrderCancelled(o) &&
				!isOrderOnHold(o) &&
				!o.isReplacementDiff &&
				classifyStaffBucket(o.salespersonName) === staffDef.key
			);
		})
		.reduce((s, o) => s + getOrderTotalAmount(o), 0);

	const monthCols = asArray(snapshot.collections).filter((c) => {
		const d = recordDateOnly(c.date);
		return (
			d.startsWith(monthPrefix) &&
			d <= istDateStr &&
			classifyStaffBucket(c.salespersonName) === staffDef.key
		);
	});

	let mCash = 0;
	let mUpi = 0;
	let mClrChq = 0;
	let mPendChq = 0;
	for (const c of monthCols) {
		const amt = Number(c.amount || 0);
		if (c.mode === "Cash") {
			if (staffDef.allowCash) mCash += amt;
		} else if (c.mode === "Bank" || c.mode === "Online" || c.mode === "UPI") {
			mUpi += amt;
		} else if (c.mode === "Cheque") {
			if (c.chequeStatus === "Cleared") mClrChq += amt;
			else if ((c.chequeStatus || "Pending") === "Pending") mPendChq += amt;
		}
	}
	const finalMonthTotal = mCash + mUpi + mClrChq + mPendChq;

	const monthLines: string[] = [
		`📅 Your Month Summary (${fmtMonthYearDisplay(istDateStr)}):`,
		`   • Month Orders: ${fmtAmtOrNil(monthOrdersAmt)}`,
		`   • Month Collections:`,
		...(staffDef.allowCash ? [`     - Cash: ${fmtAmtOrNil(mCash)}`] : []),
		`     - UPI / Bank: ${fmtAmtOrNil(mUpi)}`,
		`     - Cleared Cheques: ${fmtAmtOrNil(mClrChq)}`,
		`     - Clearance Pending Cheques: ${fmtAmtOrNil(mPendChq)}`,
		`     ➜ Final Month Total: ${fmtINR(finalMonthTotal)}`,
	];

	return [
		`Staff Daily EOD (9:30 PM)`,
		`📅 ${fmtDateDisplay(istDateStr)}`,
		``,
		...orderLines,
		``,
		...colLines,
		``,
		...pendingLines,
		``,
		...monthLines,
	].join("\n");
}

export function buildDipaliOfficeEodReport(snapshot: ErpStateSnapshot, istDateStr: string): string {
	const co = snapshot.company;
	const coName = co === "SHIVOM" ? "Shivom Sales & Services" : "Madhav Enterprises";
	const cashFlow = computePrashikCashFlowForDate(snapshot, istDateStr);

	const bankDepAccParts = Object.entries(cashFlow.bankDepositsByAcc)
		.filter(([, amt]) => amt > 0)
		.map(([accId, amt]) => `${getCompactBankLabel(accId, co)}: ${fmtINR(amt)}`);

	const cashOutParts: string[] = [];
	if (cashFlow.bankDepositsToday > 0) {
		if (co === "MADHAV") {
			cashOutParts.push(`Bank Deposit (IOB): ${fmtINR(cashFlow.bankDepositsToday)}`);
		} else if (bankDepAccParts.length === 1) {
			const onlyAccId = Object.keys(cashFlow.bankDepositsByAcc)[0];
			cashOutParts.push(
				`Bank Deposit (${getCompactBankLabel(onlyAccId, co)}): ${fmtINR(cashFlow.bankDepositsToday)}`,
			);
		} else {
			cashOutParts.push(
				`Bank Deposit: ${fmtINR(cashFlow.bankDepositsToday)} [${bankDepAccParts.join(" | ")}]`,
			);
		}
	}
	if (cashFlow.cashExpensesToday > 0) cashOutParts.push(`Cash Exp: ${fmtINR(cashFlow.cashExpensesToday)}`);
	if (cashFlow.cashSupPaymentsToday > 0) {
		cashOutParts.push(`Supplier Cash: ${fmtINR(cashFlow.cashSupPaymentsToday)}`);
	}
	if (cashFlow.contraCashOutToday > 0) {
		cashOutParts.push(`Contra Out: ${fmtINR(cashFlow.contraCashOutToday)}`);
	}

	const cashBoxLines: string[] = [
		`💵 Prashik Hajare (Office Cash Box):`,
		`   • Opening Balance (Morning): ${fmtINR(cashFlow.openingBalance)}`,
		`   • (+) Prashik Self Cash Collection: ${fmtAmtOrNil(cashFlow.selfCashToday)}`,
		`   • (+) Gopal Cash Handover (Accepted): ${fmtAmtOrNil(cashFlow.gopalAcceptedToday)}`,
		`     ↳ (Gopal Accept Pending: ${fmtAmtOrNil(cashFlow.gopalPendingApprovalAmt)} | With Gopal: ${fmtAmtOrNil(cashFlow.gopalPocket)})`,
		...(cashFlow.contraCashInToday > 0
			? [`   • (+) Contra Cash In: ${fmtINR(cashFlow.contraCashInToday)}`]
			: []),
		cashFlow.cashOutToday > 0
			? `   • (-) Cash Out Today: ${fmtINR(cashFlow.cashOutToday)}`
			: `   • (-) Cash Out Today: Nil`,
		...(cashOutParts.length > 0 ? [`     (${cashOutParts.join(" | ")})`] : []),
		`   ➜ Closing Cash With Prashik: ${fmtINR(cashFlow.closingCash)}`,
	];

	const directorLines: string[] = [
		`💼 Other Cash Holders (Directors):`,
		`   • Roshan: ${fmtAmtOrNil(cashFlow.roshanInHand)}`,
		`   • Shyam: ${fmtAmtOrNil(cashFlow.shyamInHand)}`,
		`   ➜ Total Office Cash (Prashik + Directors): ${fmtINR(cashFlow.totalOfficeCash)}`,
	];

	const defaultAccId = co === "SHIVOM" ? "ROSHAN" : "IOB";
	const dayUpiBankCols = asArray(snapshot.collections).filter(
		(c) =>
			recordDateOnly(c.date) === istDateStr &&
			(c.mode === "Bank" || c.mode === "Online" || c.mode === "UPI"),
	);
	const upiBankTotal = dayUpiBankCols.reduce((s, c) => s + Number(c.amount || 0), 0);
	const shivomAccCols: Record<string, number> = { SAVITA: 0, ROSHAN: 0, PRASHIK: 0 };
	if (co === "SHIVOM") {
		for (const c of dayUpiBankCols) {
			const acc = normalizeBankAccountId(c.depositAccount || defaultAccId, co);
			const key = acc in shivomAccCols ? acc : "ROSHAN";
			shivomAccCols[key] += Number(c.amount || 0);
		}
	}

	const clearedTodayCols = asArray(snapshot.collections).filter((c) => {
		if (c.mode !== "Cheque" || c.chequeStatus !== "Cleared") return false;
		const clrDate =
			recordDateOnly(c.chequeClearedDate) ||
			recordDateOnly(c.clearedDate) ||
			recordDateOnly(c.date);
		return clrDate === istDateStr;
	});
	const clearedTodayTotal = clearedTodayCols.reduce((s, c) => s + Number(c.amount || 0), 0);

	const chequesAtOffice = asArray(snapshot.collections).filter(
		(c) =>
			c.mode === "Cheque" &&
			(c.chequeStatus || "Pending") === "Pending" &&
			(c.chequeLocation === "AT_OFFICE" || Boolean(c.chequeHandedToPrashik)) &&
			c.chequeLocation !== "DEPOSITED_BANK",
	);
	const chequesAtOfficeTotal = chequesAtOffice.reduce((s, c) => s + Number(c.amount || 0), 0);

	const bankChqLines: string[] = [
		`🏦 Bank & Cheque Operations Today:`,
		`   • Bank / UPI Received Today: ${fmtAmtOrNil(upiBankTotal)}`,
		...(co === "SHIVOM" && upiBankTotal > 0
			? [
					`     (Savita A/c: ${fmtAmtOrNil(shivomAccCols.SAVITA)} | Roshan A/c: ${fmtAmtOrNil(shivomAccCols.ROSHAN)} | Prashik A/c: ${fmtAmtOrNil(shivomAccCols.PRASHIK)})`,
				]
			: []),
	];

	if (clearedTodayCols.length === 0) {
		bankChqLines.push(`   • Cheques Cleared Today: Nil`);
	} else {
		bankChqLines.push(
			`   • Cheques Cleared Today (${clearedTodayCols.length} • ${fmtINR(clearedTodayTotal)}):`,
		);
		clearedTodayCols.forEach((c, idx) => {
			const party = asText(c.partyName, "Party") || "Party";
			const chqNo = asText(c.chequeNo, "Cheque") || "Cheque";
			const accLbl = getCompactBankLabel(c.depositAccount || defaultAccId, co);
			bankChqLines.push(
				`     ${idx + 1}. ${party} — ${fmtINR(c.amount)} (#${chqNo} • ${accLbl})`,
			);
		});
	}

	bankChqLines.push(
		chequesAtOffice.length > 0
			? `   • Cheques At Office (To Deposit): ${chequesAtOffice.length} ${chequesAtOffice.length === 1 ? "Cheque" : "Cheques"} (${fmtINR(chequesAtOfficeTotal)})`
			: `   • Cheques At Office (To Deposit): Nil`,
	);

	const tomorrowStr = nextDateStr(istDateStr);
	const tomorrowCheques = getTomorrowUndepositedCheques(snapshot, istDateStr);
	const tomorrowChqTotal = tomorrowCheques.reduce((s, c) => s + c.amount, 0);
	const tomorrowChqLines: string[] =
		tomorrowCheques.length === 0
			? [`📅 Cheques Due Tomorrow (${fmtDateDisplay(tomorrowStr)}): Nil`]
			: [
					`📅 Cheques Due Tomorrow (${fmtDateDisplay(tomorrowStr)} — ${tomorrowCheques.length} ${tomorrowCheques.length === 1 ? "Cheque" : "Cheques"} • ${fmtINR(tomorrowChqTotal)}):`,
					...tomorrowCheques.map(
						(c, idx) =>
							`   ${idx + 1}. ${c.partyName} — ${fmtINR(c.amount)} (#${c.chequeNo} • ${c.locationLabel})`,
					),
				];

	const billedTodayOrders = asArray(snapshot.orders).filter((o) => {
		if (isOrderCancelled(o) || o.isReplacementDiff) return false;
		const bDate = recordDateOnly(o.billDate) || recordDateOnly(o.dispatchDate);
		if (bDate) return bDate === istDateStr && getOrderDispatchedAmount(o, co) > 0;
		return recordDateOnly(o.date) === istDateStr && getOrderDispatchedAmount(o, co) > 0;
	});
	const billedTodayAmt = billedTodayOrders.reduce((s, o) => s + getOrderDispatchedAmount(o, co), 0);

	const dispatchedTodayOrders = asArray(snapshot.orders).filter((o) =>
		isOrderPhysicallyDispatchedOnDate(o, co, istDateStr),
	);
	const dispatchedTodayAmt = dispatchedTodayOrders.reduce(
		(s, o) => s + getOrderDispatchedAmount(o, co),
		0,
	);

	let readyCount = 0;
	let readyAmt = 0;
	let pendingDispatchCount = 0;
	let pendingDispatchAmt = 0;
	for (const o of asArray(snapshot.orders)) {
		const pChk = isOrderPendingDispatch(o, co);
		if (pChk.pending) {
			pendingDispatchCount++;
			pendingDispatchAmt += pChk.pendingAmt;
		} else {
			const rChk = isOrderReadyToDispatch(o, co);
			if (rChk.ready) {
				readyCount++;
				readyAmt += rChk.billedAmt;
			}
		}
	}

	const billingLines: string[] = [
		`🧾 Billing & Dispatch Status:`,
		billedTodayOrders.length > 0
			? `   • Billed / Invoiced Today: ${billedTodayOrders.length} ${billedTodayOrders.length === 1 ? "Bill" : "Bills"} (${fmtINR(billedTodayAmt)})`
			: `   • Billed / Invoiced Today: Nil`,
		dispatchedTodayOrders.length > 0
			? `   • Dispatched Today: ${dispatchedTodayOrders.length} ${dispatchedTodayOrders.length === 1 ? "Bill" : "Bills"} (${fmtINR(dispatchedTodayAmt)})`
			: `   • Dispatched Today: Nil`,
		readyCount > 0
			? `   • Ready to Dispatch (Billed): ${readyCount} ${readyCount === 1 ? "Bill" : "Bills"} (${fmtINR(readyAmt)})`
			: `   • Ready to Dispatch (Billed): Nil`,
		pendingDispatchCount > 0
			? `   • Dispatch Pending (Unbilled): ${pendingDispatchCount} ${pendingDispatchCount === 1 ? "Order" : "Orders"} (${fmtINR(pendingDispatchAmt)})`
			: `   • Dispatch Pending (Unbilled): Nil`,
	];

	const dayExps = asArray(snapshot.expenses).filter(
		(e) =>
			recordDateOnly(e.date) === istDateStr &&
			e.status !== "Pending" &&
			e.status !== "Rejected" &&
			e.status !== "Cancelled" &&
			e.status !== "Salary Advance" &&
			e.category !== "Staff Salary / Advance",
	);
	const getDipaliExpMode = (e: ErpRecord) =>
		e.mode ||
		(String(e.paymentMode || "").toUpperCase().includes("CASH") ? "Cash" : e.paymentMode ? "Bank" : "");
	const pettyExpAmt = dayExps
		.filter((e) => {
			const m = getDipaliExpMode(e);
			return m === "PettyCash" || m === "Cash";
		})
		.reduce((s, e) => s + Number(e.amount || 0), 0);
	const bankExpAmt = dayExps
		.filter((e) => getDipaliExpMode(e) === "Bank")
		.reduce((s, e) => s + Number(e.amount || 0), 0);
	const dayKmLogs = asArray(snapshot.pettyCashKmLogs).filter(
		(k) => recordDateOnly(k.date) === istDateStr && k.entryType !== "advance",
	);
	const totalKmToday = dayKmLogs.reduce((s, k) => s + Number(k.totalKm || 0), 0);
	const pettyCashBal = computePettyCashBalance(snapshot);

	const pendExp = asArray(snapshot.expenses).filter((e) => e.status === "Pending").length;
	const pendRet = asArray(snapshot.returnRequests).filter((r) => (r.status || "Pending") === "Pending").length;
	const pendRep = asArray(snapshot.replacements).filter((r) => (r.status || "Pending") === "Pending").length;
	const pendKm = asArray(snapshot.pettyCashKmLogs).filter((k) => (k.status || "Pending") === "Pending").length;
	const pendPartyEdits = asArray(snapshot.partyEditRequests).filter(
		(p) => (p.status || "Pending") === "Pending",
	).length;

	const approvalParts: string[] = [];
	if (pendExp > 0) approvalParts.push(`Expenses ${pendExp}`);
	if (pendRet > 0) approvalParts.push(`Returns ${pendRet}`);
	if (pendRep > 0) approvalParts.push(`Replacements ${pendRep}`);
	if (pendKm > 0) approvalParts.push(`KM ${pendKm}`);
	if (pendPartyEdits > 0) approvalParts.push(`Party Edits ${pendPartyEdits}`);

	const expenseLines: string[] = [
		`💸 Expenses & Approvals:`,
		`   • Today's Expenses: Petty ${fmtAmtOrNil(pettyExpAmt)} | Bank ${fmtAmtOrNil(bankExpAmt)} | Petrol ${totalKmToday > 0 ? `${totalKmToday} km` : "Nil"}`,
		`   • Petty Cash Balance: ${fmtINR(pettyCashBal)}`,
		`   • Pending Approvals: ${approvalParts.length > 0 ? approvalParts.join(" | ") : "Nil"}`,
	];

	return [
		`Daily Accounts & Office EOD (9:30 PM)`,
		`📅 ${fmtDateDisplay(istDateStr)}`,
		``,
		...cashBoxLines,
		``,
		...directorLines,
		``,
		...bankChqLines,
		``,
		...tomorrowChqLines,
		``,
		...billingLines,
		``,
		...expenseLines,
	].join("\n");
}

export function buildBankPassbookEodReport(
	snapshot: ErpStateSnapshot,
	istDateStr: string,
	bankAccountId: string,
): string {
	const co = snapshot.company;
	const coName = co === "SHIVOM" ? "Shivom Sales & Services" : "Madhav Enterprises";
	const defaultAccId = co === "SHIVOM" ? "ROSHAN" : "IOB";
	const defaultDepositAcc = getDefaultBankDepositAccount(co);
	const targetAcc = normalizeBankAccountId(bankAccountId, co);
	const accLabel = getBankAccountShortLabel(targetAcc, co);

	const monthPrefix = String(istDateStr || "").trim().slice(0, 7);
	const monthStartStr = `${monthPrefix}-01`;

	const bankOpenings = (snapshot.settings && snapshot.settings.bankOpeningBalances) || {};
	let monthOpening = Number(bankOpenings[targetAcc] || 0);
	if (co === "MADHAV" && targetAcc === "IOB") {
		monthOpening += Number(bankOpenings.MADHAV_QR || 0);
	}

	const dateCredits: Record<string, number> = {};
	const dateDebits: Record<string, number> = {};

	const addTx = (isCredit: boolean, txDate: string, amt: number) => {
		if (!txDate || txDate > istDateStr || amt <= 0) return;
		if (txDate < monthStartStr) {
			monthOpening += isCredit ? amt : -amt;
			return;
		}
		if (isCredit) {
			dateCredits[txDate] = (dateCredits[txDate] || 0) + amt;
		} else {
			dateDebits[txDate] = (dateDebits[txDate] || 0) + amt;
		}
	};

	for (const c of asArray(snapshot.collections)) {
		const amt = Number(c.amount || 0);
		if (c.mode === "Bank" || c.mode === "Online" || c.mode === "UPI") {
			const aid = normalizeBankAccountId(c.depositAccount || defaultAccId, co);
			if (aid === targetAcc) {
				addTx(true, recordDateOnly(c.date), amt);
			}
		} else if (c.mode === "Cheque" && c.chequeStatus === "Cleared") {
			const aid = normalizeBankAccountId(c.depositAccount || defaultAccId, co);
			if (aid === targetAcc) {
				const clrDate =
					recordDateOnly(c.chequeClearedDate) ||
					recordDateOnly(c.clearedDate) ||
					recordDateOnly(c.date);
				addTx(true, clrDate, amt);
			}
		}
	}

	for (const b of asArray(snapshot.bankDeposits)) {
		const aid = normalizeBankAccountId(b.depositAccount || defaultDepositAcc, co);
		if (aid === targetAcc) {
			addTx(true, recordDateOnly(b.date), Number(b.amount || 0));
		}
	}

	for (const e of asArray(snapshot.expenses)) {
		const isSal = String(e.id || "").startsWith("exp-sal-") || e.category === "Staff Salary";
		const expMode =
			e.mode ||
			(String(e.paymentMode || "").toUpperCase().includes("CASH") ? "Cash" : e.paymentMode ? "Bank" : "");
		if (
			expMode === "Bank" &&
			(e.status === "Paid" || e.status === "Salary Advance" || !e.status || (isSal && e.status === "Approved"))
		) {
			const aid = normalizeBankAccountId(e.bankAccount || defaultAccId, co);
			if (aid === targetAcc) {
				addTx(false, recordDateOnly(e.date), Number(e.amount || 0));
			}
		}
	}

	for (const k of asArray(snapshot.pettyCashKmLogs)) {
		if (k.mode === "Bank" && (k.entryType === "advance" || k.status === "Paid")) {
			const amt = k.entryType === "advance" ? Number(k.amount || 0) : Number(k.netPaid ?? k.amount ?? 0);
			if (amt > 0) {
				const aid = normalizeBankAccountId(k.bankAccount || defaultAccId, co);
				if (aid === targetAcc) {
					addTx(false, recordDateOnly(k.date), amt);
				}
			}
		}
	}

	for (const p of asArray(snapshot.supplierPayments)) {
		if (p.mode !== "Cash") {
			const aid = normalizeBankAccountId(p.bankAccount || defaultAccId, co);
			if (aid === targetAcc) {
				addTx(false, recordDateOnly(p.date), Number(p.amount || 0));
			}
		}
	}

	for (const ct of asArray(snapshot.contraEntries)) {
		const amt = Number(ct.amount || 0);
		const toAcc = ct.toAccount === "CASH" ? "CASH" : normalizeBankAccountId(ct.toAccount, co);
		const fromAcc =
			ct.fromAccount === "CASH" ? "CASH" : normalizeBankAccountId(ct.fromAccount, co);
		if (toAcc === fromAcc) continue;
		const d = recordDateOnly(ct.date);
		if (toAcc === targetAcc) {
			addTx(true, d, amt);
		}
		if (fromAcc === targetAcc) {
			addTx(false, d, amt);
		}
	}

	const sortedCreditDates = Object.keys(dateCredits).sort();
	const sortedDebitDates = Object.keys(dateDebits).sort();
	const totalMonthCredits = sortedCreditDates.reduce((s, d) => s + dateCredits[d], 0);
	const totalMonthDebits = sortedDebitDates.reduce((s, d) => s + dateDebits[d], 0);

	const monthPlusOpening = monthOpening + totalMonthCredits;
	const closingBalance = monthPlusOpening - totalMonthDebits;

	const shortDateLabel = (yyyyMmDd: string): string => {
		const disp = fmtDateDisplay(yyyyMmDd);
		return disp.slice(0, 6);
	};

	const creditDateLines =
		sortedCreditDates.length === 0
			? [`• Nil`]
			: sortedCreditDates.map((d) => `• ${shortDateLabel(d)}: ${fmtINR(dateCredits[d])}`);

	const debitDateLines =
		sortedDebitDates.length === 0
			? [`• Nil`]
			: sortedDebitDates.map((d) => `• ${shortDateLabel(d)}: ${fmtINR(dateDebits[d])}`);

	return [
		`${accLabel} Passbook EOD (9:30 PM)`,
		`📅 Period: ${fmtDateDisplay(monthStartStr)} to ${fmtDateDisplay(istDateStr)}`,
		``,
		`💰 Month Opening Balance (${fmtDateDisplay(monthStartStr)}): ${fmtINR(monthOpening)}`,
		``,
		`📆 Date-wise Credits (${shortDateLabel(monthStartStr)} – ${fmtDateDisplay(istDateStr)}):`,
		...creditDateLines,
		`────────────────────`,
		`➜ Total Credits in this month (In): ${fmtAmtOrNil(totalMonthCredits)}`,
		``,
		`📆 Date-wise Debits (${shortDateLabel(monthStartStr)} – ${fmtDateDisplay(istDateStr)}):`,
		...debitDateLines,
		`────────────────────`,
		`➜ Total Debits in this month (Out): ${fmtAmtOrNil(totalMonthDebits)}`,
		``,
		`=========================================`,
		`🏦 Final Month Closing Summary:`,
		`• Month Opening Balance (${fmtDateDisplay(monthStartStr)}): ${fmtINR(monthOpening)}`,
		`• (+) Total Credits in this month (In): ${fmtINR(totalMonthCredits)}`,
		`• (=) Total: ${fmtINR(monthPlusOpening)}`,
		`• (-) Total Debits in this month (Out): ${fmtINR(totalMonthDebits)}`,
		`➜ Closing Balance (${fmtDateDisplay(istDateStr)}): ${fmtINR(closingBalance)}`,
		`=========================================`,
	].join("\n");
}

export function buildNightClosingBotChatRecords(
	snapshot: ErpStateSnapshot,
	istDateStr: string,
	baseTimestampMs: number,
): ChatMessageRecord[] {
	const co = snapshot.company;
	const records: ChatMessageRecord[] = [];
	let offset = 0;

	for (const st of INDIVIDUAL_EOD_STAFF) {
		const ts = baseTimestampMs + offset++;
		records.push({
			id: `bot_auto_eod_staff_${co}_${st.key}_${istDateStr}`,
			channel: co,
			senderId: "ERP_BOT",
			senderName: st.fullName,
			senderRole: "System Bot",
			isBot: true,
			text: buildStaffIndividualEodReport(snapshot, istDateStr, st),
			metadata: {
				type: "AUTO_STAFF_EOD",
				reportType: "closing",
				tabCategory: "DAILY_REPORTS",
				targetStaff: st.fullName,
				staffKey: st.key,
				ownerOnly: false,
				ownerAndAccountantOnly: false,
				date: istDateStr,
				scheduled: true,
				company: co,
			},
			createdAt: new Date(ts).toISOString(),
			timestamp: ts,
		});
	}

	{
		const ts = baseTimestampMs + offset++;
		records.push({
			id: `bot_auto_eod_dipali_${co}_${istDateStr}`,
			channel: co,
			senderId: "ERP_BOT",
			senderName: "DIPALI",
			senderRole: "System Bot",
			isBot: true,
			text: buildDipaliOfficeEodReport(snapshot, istDateStr),
			metadata: {
				type: "AUTO_DIPALI_OFFICE_EOD",
				reportType: "closing",
				tabCategory: "DAILY_REPORTS",
				targetStaff: "DIPALI",
				ownerOnly: false,
				ownerAndAccountantOnly: false,
				date: istDateStr,
				scheduled: true,
				company: co,
			},
			createdAt: new Date(ts).toISOString(),
			timestamp: ts,
		});
	}

	const bankAccounts = COMPANY_LEDGER_BANKS[co] || [];
	for (const acc of bankAccounts) {
		const ts = baseTimestampMs + offset++;
		records.push({
			id: `bot_auto_bank_passbook_${co}_${acc.id}_${istDateStr}`,
			channel: co,
			senderId: "ERP_BOT",
			senderName: acc.shortName,
			senderRole: "System Bot",
			isBot: true,
			text: buildBankPassbookEodReport(snapshot, istDateStr, acc.id),
			metadata: {
				type: "AUTO_BANK_PASSBOOK_EOD",
				reportType: "closing",
				tabCategory: "BANK_PASSBOOK",
				bankAccountId: acc.id,
				bankAccountName: acc.shortName,
				ownerOnly: true,
				ownerAndAccountantOnly: true,
				date: istDateStr,
				scheduled: true,
				company: co,
			},
			createdAt: new Date(ts).toISOString(),
			timestamp: ts,
		});
	}

	return records;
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
			: reportType === "evening_cash"
				? buildEveningCashBalanceReport(snapshot, istDateStr)
				: buildNightClosingReport(snapshot, istDateStr);

	const msgType =
		reportType === "morning"
			? "AUTO_MORNING_REPORT"
			: reportType === "evening_cash"
				? "AUTO_EVENING_CASH_BALANCE"
				: "AUTO_CLOSING_REPORT";
	const tabCategory =
		reportType === "morning" || reportType === "evening_cash" ? "CASH_BALANCE" : "DAILY_REPORTS";

	const coLabel = co === "SHIVOM" ? "Shivom Sales" : "Madhav Enterprises";
	return {
		id: buildAutoDailyReportId(reportType, co, istDateStr),
		channel: co,
		senderId: "ERP_BOT",
		senderName: coLabel,
		senderRole: "System Bot",
		isBot: true,
		text,
		metadata: {
			type: msgType,
			reportType,
			tabCategory,
			ownerOnly: false,
			ownerAndAccountantOnly: false,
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
		`🏦 Cheque Due & Overdue Alert (8:40 AM)`,
		`📅 ${fmtDateDisplay(istDateStr)}`,
		``,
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
	const coLabel = co === "SHIVOM" ? "Shivom Sales" : "Madhav Enterprises";
	return {
		id: buildAutoChequeAlertId(co, istDateStr),
		channel: co,
		senderId: "ERP_BOT",
		senderName: coLabel,
		senderRole: "System Bot",
		isBot: true,
		text: report.text,
		metadata: {
			type: "AUTO_CHEQUE_ALERT",
			tabCategory: "DAILY_REPORTS",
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

export function isOwnerOrAccountantStaffName(staffName: string): boolean {
	const norm = normalizeStaffMatchKey(staffName);
	if (!norm) return false;
	return (
		norm.includes("SHYAM") ||
		norm.includes("ROSHAN") ||
		norm.includes("OWNER") ||
		norm.includes("ADMIN") ||
		norm.includes("DIPALI") ||
		norm.includes("ACCOUNTANT")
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

export function buildAutoFollowupAlertId(
	mode: "morning" | "evening",
	company: CompanyKey,
	istDateStr: string,
): string {
	return `bot_auto_followup_${mode}_${company}_${istDateStr}`;
}

export function getPendingFollowupsForDate(
	snapshot: ErpStateSnapshot,
	targetDateStr: string,
): ErpRecord[] {
	const logs = asArray(snapshot.partyCallLogs);
	const dueByParty = new Map<string, ErpRecord>();
	for (const l of logs) {
		if (!l || !l.partyId) continue;
		if (recordDateOnly(l.nextFollowupDate) !== targetDateStr) continue;
		const pid = String(l.partyId);
		const prev = dueByParty.get(pid);
		if (!prev || Number(l.createdAt || 0) > Number(prev.createdAt || 0)) {
			dueByParty.set(pid, l);
		}
	}
	const pending: ErpRecord[] = [];
	for (const [pid, dueLog] of dueByParty.entries()) {
		const handledOnTargetDate = logs.some(
			(other) =>
				other &&
				String(other.partyId) === pid &&
				recordDateOnly(other.date) === targetDateStr &&
				Number(other.createdAt || 0) > Number(dueLog.createdAt || 0),
		);
		if (!handledOnTargetDate) {
			pending.push(dueLog);
		}
	}
	return pending.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
}

export function buildFollowupAlertChatRecord(
	snapshot: ErpStateSnapshot,
	mode: "morning" | "evening",
	istDateStr: string,
	timestampMs: number,
): ChatMessageRecord | null {
	const co = snapshot.company;
	const targetDateStr = mode === "evening" ? nextDateStr(istDateStr) : istDateStr;
	const items = getPendingFollowupsForDate(snapshot, targetDateStr);
	if (items.length === 0) return null;

	const coLabel = co === "SHIVOM" ? "Shivom Sales" : "Madhav Enterprises";
	const header =
		mode === "evening"
			? `📅 Tomorrow's Scheduled Follow-ups (${items.length}) — ${fmtDateDisplay(targetDateStr)}`
			: `⏰ Today's Pending Follow-ups (${items.length}) — ${fmtDateDisplay(targetDateStr)}`;

	const lines: string[] = [header, ""];
	items.forEach((l, idx) => {
		const pName = asText(l.partyName).trim() || "Party";
		const pArea = asText(l.partyArea).trim();
		const outcome = asText(l.outcome).trim() || "-";
		const staff = asText(l.staffName).trim();
		const typeIcon = l.type === "Visit" ? "🏪" : "📞";
		lines.push(
			`${idx + 1}. ${pName}${pArea ? ` (${pArea})` : ""} — ${typeIcon} ${outcome}${staff ? ` • 👤 ${staff}` : ""}`,
		);
		const notes = asText(l.notes).trim().replace(/\s+/g, " ");
		if (notes) {
			const preview = notes.length > 100 ? `${notes.slice(0, 97)}...` : notes;
			lines.push(`   📝 ${preview}`);
		}
	});

	return {
		id: buildAutoFollowupAlertId(mode, co, istDateStr),
		channel: co,
		senderId: "ERP_BOT",
		senderName: coLabel,
		senderRole: "System Bot",
		isBot: true,
		text: lines.join("\n"),
		metadata: {
			type: mode === "evening" ? "AUTO_FOLLOWUP_TOMORROW" : "AUTO_FOLLOWUP_TODAY",
			reportType: mode === "evening" ? "followup_evening" : "followup_morning",
			tabCategory: "DAILY_REPORTS",
			ownerOnly: false,
			ownerAndAccountantOnly: false,
			date: istDateStr,
			targetDate: targetDateStr,
			scheduled: true,
			company: co,
		},
		createdAt: new Date(timestampMs).toISOString(),
		timestamp: timestampMs,
	};
}

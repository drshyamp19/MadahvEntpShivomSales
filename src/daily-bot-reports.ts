import { BRANDS } from "./brands.ts";
import type { ChatMessageRecord, CompanyKey, ErpRecord, ErpStateSnapshot } from "./types.ts";

export type DailyBotReportType = "morning" | "closing";

const IST_OFFSET_MS = 330 * 60 * 1000; // UTC +05:30
const DAY_MS = 24 * 60 * 60 * 1000;
const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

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

export function fmtDateDisplay(yyyyMmDd: string): string {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(yyyyMmDd || "").trim());
	if (!m) return String(yyyyMmDd || "");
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

function recordDateOnly(val: unknown): string {
	return String(val || "").trim().slice(0, 10);
}

function asArray<T = ErpRecord>(val: unknown): T[] {
	return Array.isArray(val) ? (val as T[]) : [];
}

interface OrderSubItem {
	productId?: string;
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
	if (rawAmt > 0 && (hasCompanyGstin || String(order.gstInvoiceNo || "").startsWith("ME/"))) {
		return Math.round(rawAmt);
	}
	return Number(rawAmt.toFixed(2));
}

function isOrderPendingDispatch(order: ErpRecord, company: CompanyKey): { pending: boolean; pendingAmt: number } {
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

interface CashSummaryResult {
	prashikInHand: number;
	gopalPocket: number;
	vikramPocket: number;
	otherStaffPocket: number;
	fieldPocket: number;
	pendingHandoverCount: number;
	pendingHandoverAmt: number;
	chequesInOfficeCount: number;
	chequesInOfficeAmt: number;
	chequesWithStaffCount: number;
	chequesWithStaffAmt: number;
	chequesInBankCount: number;
	chequesInBankAmt: number;
}

function computeCashAndChequeSummary(snapshot: ErpStateSnapshot): CashSummaryResult {
	const spCash: Record<string, number> = {
		"PRASHIK HAJARE": 0,
		"GOPAL AMBAGADE": 0,
		"VIKRAM SINGH CHOUHAN": 0,
	};
	let otherCash = 0;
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
		const spName = String(c.salespersonName || "").trim().toUpperCase();
		let target = "";
		if (spName.includes("GOPAL")) target = "GOPAL AMBAGADE";
		else if (spName.includes("VIKARAM") || spName.includes("VIKRAM")) target = "VIKRAM SINGH CHOUHAN";
		else if (spName.includes("PRASHIK")) target = "PRASHIK HAJARE";

		if (target) spCash[target] += amt;
		else if (isOfficeCollector(spName)) otherCash += amt;
		else otherStaffCash[spName] = (otherStaffCash[spName] || 0) + amt;
	}

	const handoversAccepted: Record<string, number> = {
		"GOPAL AMBAGADE": 0,
		"VIKRAM SINGH CHOUHAN": 0,
	};
	const handoversPending: Record<string, number> = {
		"GOPAL AMBAGADE": 0,
		"VIKRAM SINGH CHOUHAN": 0,
	};
	const otherHandoversAccepted: Record<string, number> = {};
	const otherHandoversPending: Record<string, number> = {};
	let totalHandedToPrashikAccepted = 0;
	let pendingHandoverCount = 0;
	let pendingHandoverAmt = 0;

	for (const h of asArray(snapshot.cashHandovers)) {
		const amt = Number(h.amount || 0);
		const from = String(h.fromStaffName || "").trim().toUpperCase();
		const isAccepted = h.status === "Accepted" || h.status === "Received";
		const isPending = h.status === "Pending";

		if (from.includes("GOPAL")) {
			if (isAccepted) handoversAccepted["GOPAL AMBAGADE"] += amt;
			else if (isPending) handoversPending["GOPAL AMBAGADE"] += amt;
		} else if (from.includes("VIKARAM") || from.includes("VIKRAM")) {
			if (isAccepted) handoversAccepted["VIKRAM SINGH CHOUHAN"] += amt;
			else if (isPending) handoversPending["VIKRAM SINGH CHOUHAN"] += amt;
		} else if (from) {
			if (isAccepted) otherHandoversAccepted[from] = (otherHandoversAccepted[from] || 0) + amt;
			else if (isPending) otherHandoversPending[from] = (otherHandoversPending[from] || 0) + amt;
		}

		if (isAccepted) totalHandedToPrashikAccepted += amt;
		else if (isPending) {
			pendingHandoverCount++;
			pendingHandoverAmt += amt;
		}
	}

	const gopalPocket = Math.max(
		0,
		spCash["GOPAL AMBAGADE"] - handoversAccepted["GOPAL AMBAGADE"] - handoversPending["GOPAL AMBAGADE"],
	);
	const vikramPocket = Math.max(
		0,
		spCash["VIKRAM SINGH CHOUHAN"] -
			handoversAccepted["VIKRAM SINGH CHOUHAN"] -
			handoversPending["VIKRAM SINGH CHOUHAN"],
	);
	const otherStaffPocket = Object.keys(otherStaffCash).reduce((sum, name) => {
		const rem =
			otherStaffCash[name] - (otherHandoversAccepted[name] || 0) - (otherHandoversPending[name] || 0);
		return sum + Math.max(0, rem);
	}, 0);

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
		cashOpening + spCash["PRASHIK HAJARE"] + otherCash + totalHandedToPrashikAccepted + contraCashIn;
	const prashikInHand = Math.max(
		0,
		prashikTotalReceived - totalBankDeposits - totalCashExpenses - cashSupPayments - contraCashOut,
	);

	const allCheques = collections.filter((c) => c.mode === "Cheque");
	const chequesInOffice = allCheques.filter(
		(c) =>
			(c.chequeStatus || "Pending") === "Pending" &&
			(c.chequeLocation === "AT_OFFICE" ||
				(Boolean(c.chequeHandedToPrashik) &&
					c.chequeLocation !== "DEPOSITED_BANK" &&
					c.chequeLocation !== "CLEARED")),
	);
	const chequesInBank = allCheques.filter(
		(c) => (c.chequeStatus || "Pending") === "Pending" && c.chequeLocation === "DEPOSITED_BANK",
	);
	const chequesWithStaff = allCheques.filter(
		(c) =>
			(c.chequeStatus || "Pending") === "Pending" &&
			!c.chequeHandedToPrashik &&
			c.chequeLocation !== "AT_OFFICE" &&
			c.chequeLocation !== "DEPOSITED_BANK" &&
			c.chequeLocation !== "CLEARED",
	);

	const sumAmt = (arr: ErpRecord[]) => arr.reduce((s, x) => s + Number(x.amount || 0), 0);

	return {
		prashikInHand,
		gopalPocket,
		vikramPocket,
		otherStaffPocket,
		fieldPocket: gopalPocket + vikramPocket + otherStaffPocket,
		pendingHandoverCount,
		pendingHandoverAmt,
		chequesInOfficeCount: chequesInOffice.length,
		chequesInOfficeAmt: sumAmt(chequesInOffice),
		chequesWithStaffCount: chequesWithStaff.length,
		chequesWithStaffAmt: sumAmt(chequesWithStaff),
		chequesInBankCount: chequesInBank.length,
		chequesInBankAmt: sumAmt(chequesInBank),
	};
}

function computeMarketDueSummary(snapshot: ErpStateSnapshot, company: CompanyKey): {
	totalMarketDue: number;
	duePartiesCount: number;
	totalPartiesCount: number;
} {
	const orders = asArray(snapshot.orders);
	const collections = asArray(snapshot.collections);
	const returns = asArray(snapshot.salesReturns);
	const parties = asArray(snapshot.parties);

	let totalMarketDue = 0;
	let duePartiesCount = 0;

	for (const party of parties) {
		const pNameClean = String(party.name || "").trim().toUpperCase();
		const partyOrders = orders.filter(
			(o) =>
				o.partyId === party.id ||
				(o.partyName && String(o.partyName).trim().toUpperCase() === pNameClean),
		);
		const dispatchedSales = partyOrders.reduce(
			(s, o) => s + getOrderDispatchedAmount(o, company),
			0,
		);

		const partyCols = collections.filter(
			(c) =>
				c.partyId === party.id ||
				(c.partyName && String(c.partyName).trim().toUpperCase() === pNameClean),
		);
		const totalPaid = partyCols
			.filter(
				(c) =>
					c.mode === "Cash" ||
					c.mode === "Bank" ||
					c.mode === "Online" ||
					c.mode === "UPI" ||
					(c.mode === "Cheque" && c.chequeStatus === "Cleared"),
			)
			.reduce((s, c) => s + Number(c.amount || 0), 0);

		const totalReturns = returns
			.filter(
				(r) =>
					r.partyId === party.id ||
					(r.partyName && String(r.partyName).trim().toUpperCase() === pNameClean),
			)
			.reduce((s, r) => s + Number(r.totalCreditAmt || 0), 0);

		const openingBal = Number(party.openingBalance || 0);
		const rawNet = Number((openingBal + dispatchedSales - totalPaid - totalReturns).toFixed(2));
		const netBalance = Math.abs(rawNet) < 0.01 ? 0 : rawNet;
		if (netBalance > 0) {
			totalMarketDue += netBalance;
			duePartiesCount++;
		}
	}

	return { totalMarketDue, duePartiesCount, totalPartiesCount: parties.length };
}

function computeLowStockItems(
	snapshot: ErpStateSnapshot,
): Array<{ name: string; available: number; limit: number }> {
	const products = asArray(snapshot.products);
	const dispatchedByProd: Record<string, number> = {};
	const bookedByProd: Record<string, number> = {};
	const goodReturnByProd: Record<string, number> = {};
	const purchaseReturnByProd: Record<string, number> = {};

	const resolveProdId = (pid: unknown, pname: unknown): string | undefined => {
		if (typeof pid === "string" && pid) return pid;
		const clean = String(pname || "").trim().toLowerCase();
		if (!clean) return undefined;
		const found = products.find((p) => String(p.name || "").trim().toLowerCase() === clean);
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
				const pid = resolveProdId(it.productId, it.productName);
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
			const pid = resolveProdId(o.productId, o.productName);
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
		const st = String(rep.status || "Pending");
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
		const totalIn = Math.max(
			0,
			Number(p.openingStock || 0) +
				Number(p.inwardStock || 0) +
				(goodReturnByProd[p.id] || 0) -
				(purchaseReturnByProd[p.id] || 0),
		);
		const totalStock = Math.max(0, totalIn - (dispatchedByProd[p.id] || 0));
		const available = Math.max(0, totalStock - (bookedByProd[p.id] || 0));
		const limit = Number(p.lowStockLimit != null ? p.lowStockLimit : 3);
		if (available <= limit) {
			lowItems.push({
				name: String(p.name || p.sku || "Product"),
				available,
				limit,
			});
		}
	}

	lowItems.sort((a, b) => a.available - b.available);
	return lowItems;
}

function formatCollectionModeLabel(c: ErpRecord): string {
	if (!c || c.mode === "Cash") return "Cash";
	if (c.mode === "Cheque") return `Cheque - ${c.chequeStatus || "Pending"}`;
	return "Bank/UPI";
}

export function buildMorningOpeningReport(snapshot: ErpStateSnapshot, istDateStr: string): string {
	const co = snapshot.company;
	const coName = co === "SHIVOM" ? "Shivom Sales & Services" : "Madhav Enterprises";
	const yestDate = prevDateStr(istDateStr);

	const cash = computeCashAndChequeSummary(snapshot);
	const market = computeMarketDueSummary(snapshot, co);
	const lowStock = computeLowStockItems(snapshot);

	const pendingOrdersList: Array<{ label: string; amt: number }> = [];
	let pendingDispatchAmt = 0;
	for (const o of asArray(snapshot.orders)) {
		const chk = isOrderPendingDispatch(o, co);
		if (chk.pending) {
			pendingDispatchAmt += chk.pendingAmt;
			const memoNo = o.memoNo || (o.orderNo ? `OB-${o.orderNo}` : "ORD");
			pendingOrdersList.push({
				label: `#${memoNo} • ${o.partyName || "Party"} — ${fmtINR(chk.pendingAmt)}`,
				amt: chk.pendingAmt,
			});
		}
	}

	const pendingExpenses = asArray(snapshot.expenses).filter((e) => e.status === "Pending");
	const pendingExpAmt = pendingExpenses.reduce((s, e) => s + Number(e.amount || 0), 0);
	const pendingReturns = asArray(snapshot.returnRequests).filter((r) => (r.status || "Pending") === "Pending");
	const pendingReplacements = asArray(snapshot.replacements).filter((r) => (r.status || "Pending") === "Pending");
	const pendingKmLogs = asArray(snapshot.pettyCashKmLogs).filter((k) => (k.status || "Pending") === "Pending");

	const yestOrders = asArray(snapshot.orders).filter(
		(o) => recordDateOnly(o.date) === yestDate && o.status !== "CANCELLED",
	);
	const yestOrdersAmt = yestOrders.reduce((s, o) => s + getOrderTotalAmount(o), 0);
	const yestCols = asArray(snapshot.collections).filter((c) => recordDateOnly(c.date) === yestDate);
	const yestColsAmt = yestCols.reduce((s, c) => s + Number(c.amount || 0), 0);

	const pendingOrdersLines =
		pendingOrdersList.length === 0
			? ["• All booked orders dispatched ✅"]
			: [
					...pendingOrdersList.slice(0, 5).map((x, idx) => `${idx + 1}. ${x.label}`),
					...(pendingOrdersList.length > 5
						? [`...and ${pendingOrdersList.length - 5} more pending orders`]
						: []),
				];

	const approvalsLines: string[] = [];
	if (pendingExpenses.length > 0) {
		approvalsLines.push(`• Pending Expenses: ${pendingExpenses.length} (${fmtINR(pendingExpAmt)})`);
	}
	if (pendingReturns.length > 0) {
		approvalsLines.push(`• Return Requests: ${pendingReturns.length} Pending`);
	}
	if (pendingReplacements.length > 0) {
		approvalsLines.push(`• Replacements: ${pendingReplacements.length} Pending`);
	}
	if (pendingKmLogs.length > 0) {
		approvalsLines.push(`• Petrol KM Logs: ${pendingKmLogs.length} Pending`);
	}
	if (approvalsLines.length === 0) {
		approvalsLines.push("• No pending approvals ✅");
	}

	const lowStockLines =
		lowStock.length === 0
			? ["• All product stock levels healthy ✅"]
			: [
					...lowStock
						.slice(0, 5)
						.map((it, idx) => `${idx + 1}. ${it.name} — Avail: ${it.available} (Min: ${it.limit})`),
					...(lowStock.length > 5 ? [`...and ${lowStock.length - 5} more low stock items`] : []),
				];

	const fieldBreakdownParts: string[] = [];
	if (cash.gopalPocket > 0) fieldBreakdownParts.push(`Gopal: ${fmtINR(cash.gopalPocket)}`);
	if (cash.vikramPocket > 0) fieldBreakdownParts.push(`Vikram: ${fmtINR(cash.vikramPocket)}`);
	if (cash.otherStaffPocket > 0) fieldBreakdownParts.push(`Other: ${fmtINR(cash.otherStaffPocket)}`);
	const fieldBreakdown = fieldBreakdownParts.length > 0 ? ` (${fieldBreakdownParts.join(" | ")})` : "";

	return [
		`🤖 ERP BOT • Morning Opening Brief (8:30 AM)`,
		`🏢 Company: ${coName} • 📅 Date: ${fmtDateDisplay(istDateStr)}`,
		`=========================================`,
		`💼 Opening Cash & Cheque Position:`,
		`• Office Cash Box (Prashik): ${fmtINR(cash.prashikInHand)}`,
		`• Field Cash in Hand: ${fmtINR(cash.fieldPocket)}${fieldBreakdown}`,
		...(cash.pendingHandoverCount > 0
			? [`• Pending Handovers: ${cash.pendingHandoverCount} (${fmtINR(cash.pendingHandoverAmt)})`]
			: []),
		`• Cheques In Office: ${cash.chequesInOfficeCount} (${fmtINR(cash.chequesInOfficeAmt)}) | With Staff: ${cash.chequesWithStaffCount} (${fmtINR(cash.chequesWithStaffAmt)}) | In Bank: ${cash.chequesInBankCount} (${fmtINR(cash.chequesInBankAmt)})`,
		`────────────────────`,
		`🚚 Pending Dispatch Backlog (${pendingOrdersList.length} Orders • ${fmtINR(pendingDispatchAmt)}):`,
		...pendingOrdersLines,
		`────────────────────`,
		`⏳ Pending Approvals & Requests:`,
		...approvalsLines,
		`────────────────────`,
		`📦 Low Stock Alert (${lowStock.length} Items):`,
		...lowStockLines,
		`────────────────────`,
		`🔴 Total Market Dues: ${fmtINR(market.totalMarketDue)} (${market.duePartiesCount}/${market.totalPartiesCount} Parties)`,
		`📅 Yesterday (${fmtDateDisplay(yestDate)}): Orders ${yestOrders.length} (${fmtINR(yestOrdersAmt)}) | Collection ${yestCols.length} (${fmtINR(yestColsAmt)})`,
		`────────────────────`,
		`🌅 Auto-Posted at 08:30 AM IST • Have a productive day!`,
		`=========================================`,
	].join("\n");
}

export function buildNightClosingReport(snapshot: ErpStateSnapshot, istDateStr: string): string {
	const co = snapshot.company;
	const coName = co === "SHIVOM" ? "Shivom Sales & Services" : "Madhav Enterprises";

	const dayOrders = asArray(snapshot.orders).filter(
		(o) => recordDateOnly(o.date) === istDateStr && o.status !== "CANCELLED" && !o.isReplacementDiff,
	);
	const bookedOrdersAmt = dayOrders.reduce((s, o) => s + getOrderTotalAmount(o), 0);

	const dispatchedTodayOrders = asArray(snapshot.orders).filter((o) => {
		if (o.status === "CANCELLED" || o.isReplacementDiff) return false;
		const dDate = recordDateOnly(o.dispatchDate);
		if (dDate) return dDate === istDateStr;
		return recordDateOnly(o.date) === istDateStr && getOrderDispatchedAmount(o, co) > 0;
	});
	const dispatchedTodayAmt = dispatchedTodayOrders.reduce(
		(s, o) => s + getOrderDispatchedAmount(o, co),
		0,
	);

	let pendingDispatchCount = 0;
	let pendingDispatchAmt = 0;
	for (const o of asArray(snapshot.orders)) {
		const chk = isOrderPendingDispatch(o, co);
		if (chk.pending) {
			pendingDispatchCount++;
			pendingDispatchAmt += chk.pendingAmt;
		}
	}

	const dayCols = asArray(snapshot.collections).filter((c) => recordDateOnly(c.date) === istDateStr);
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

	const dayExps = asArray(snapshot.expenses).filter((e) => recordDateOnly(e.date) === istDateStr);
	const dayExpAmt = dayExps.reduce((s, e) => s + Number(e.amount || 0), 0);
	const dayCashExpAmt = dayExps
		.filter((e) => e.mode === "Cash" && (e.status === "Paid" || e.status === "Salary Advance" || !e.status))
		.reduce((s, e) => s + Number(e.amount || 0), 0);
	const dayPendingExpCount = dayExps.filter((e) => e.status === "Pending").length;

	const dayDeposits = asArray(snapshot.bankDeposits).filter(
		(b) => recordDateOnly(b.date) === istDateStr,
	);
	const dayDepositsAmt = dayDeposits.reduce((s, b) => s + Number(b.amount || 0), 0);

	const dayHandovers = asArray(snapshot.cashHandovers).filter(
		(h) => recordDateOnly(h.date) === istDateStr,
	);
	const dayHandoversAmt = dayHandovers.reduce((s, h) => s + Number(h.amount || 0), 0);

	const dayPurchases = asArray(snapshot.purchaseBills).filter(
		(p) => recordDateOnly(p.date) === istDateStr,
	);
	const dayPurchaseAmt = dayPurchases.reduce(
		(s, p) => s + Number(p.totalAmt ?? p.amount ?? 0),
		0,
	);

	const dayReturns = asArray(snapshot.salesReturns).filter(
		(r) => recordDateOnly(r.date) === istDateStr,
	);
	const dayReturnsAmt = dayReturns.reduce((s, r) => s + Number(r.totalCreditAmt || 0), 0);

	const cash = computeCashAndChequeSummary(snapshot);
	const market = computeMarketDueSummary(snapshot, co);

	const orderLines =
		dayOrders.length === 0
			? ["• No orders booked today"]
			: [
					...dayOrders.slice(0, 8).map((o, idx) => {
						const memo = o.memoNo || (o.orderNo ? `OB-${o.orderNo}` : "ORD");
						return `${idx + 1}. #${memo} • ${o.partyName || "Party"} — ${fmtINR(getOrderTotalAmount(o))}`;
					}),
					...(dayOrders.length > 8 ? [`...and ${dayOrders.length - 8} more bills`] : []),
				];

	const colLines =
		dayCols.length === 0
			? ["• No collections received today"]
			: [
					...dayCols
						.slice(0, 10)
						.map(
							(c, idx) =>
								`${idx + 1}. ${c.partyName || "Party"} — ${fmtINR(c.amount)} (${formatCollectionModeLabel(c)})`,
						),
					...(dayCols.length > 10 ? [`...and ${dayCols.length - 10} more receipts`] : []),
				];

	const extraTodayLines: string[] = [];
	if (dayPurchases.length > 0) {
		extraTodayLines.push(`• Purchases Today: ${dayPurchases.length} Bills (${fmtINR(dayPurchaseAmt)})`);
	}
	if (dayReturns.length > 0) {
		extraTodayLines.push(`• Sales Returns Today: ${dayReturns.length} CN (${fmtINR(dayReturnsAmt)})`);
	}

	return [
		`🤖 ERP BOT • Daily Business Closing Report (9:30 PM)`,
		`🏢 Company: ${coName} • 📅 Date: ${fmtDateDisplay(istDateStr)}`,
		`=========================================`,
		`🛒 Orders Booked Today (${dayOrders.length} Bills • ${fmtINR(bookedOrdersAmt)}):`,
		...orderLines,
		`🚚 Dispatched Today: ${dispatchedTodayOrders.length} Bills (${fmtINR(dispatchedTodayAmt)}) | Pending Backlog: ${pendingDispatchCount} (${fmtINR(pendingDispatchAmt)})`,
		`────────────────────`,
		`💰 Collections Today (${dayCols.length} Receipts):`,
		...colLines,
		`💵 Realized Collection: ${fmtINR(realizedColAmt)}`,
		`(Cash: ${fmtINR(cashColsAmt)} | Bank/UPI/Clr Chq: ${fmtINR(bankColsAmt)}${pendingChqCols.length > 0 ? ` | Pending Chq: ${pendingChqCols.length} (${fmtINR(pendingChqAmt)})` : ""})`,
		`────────────────────`,
		`💸 Expenses & Banking Today:`,
		`• Expenses: ${dayExps.length} Entries (${fmtINR(dayExpAmt)} | Cash Paid: ${fmtINR(dayCashExpAmt)}${dayPendingExpCount > 0 ? ` | Pending: ${dayPendingExpCount}` : ""})`,
		`• Bank Deposits: ${dayDeposits.length} (${fmtINR(dayDepositsAmt)}) | Handovers: ${dayHandovers.length} (${fmtINR(dayHandoversAmt)})`,
		...extraTodayLines,
		`────────────────────`,
		`🏦 Closing Cash & Market Summary:`,
		`• Closing Office Cash (Prashik): ${fmtINR(cash.prashikInHand)} | Field Cash: ${fmtINR(cash.fieldPocket)}`,
		`• Cheques In Office: ${cash.chequesInOfficeCount} (${fmtINR(cash.chequesInOfficeAmt)}) | In Bank Pending: ${cash.chequesInBankCount} (${fmtINR(cash.chequesInBankAmt)})`,
		`• Total Market Dues: ${fmtINR(market.totalMarketDue)} (${market.duePartiesCount} Parties)`,
		`────────────────────`,
		`📌 Status: Automated End-of-Day Closing Summary ✅`,
		`🕒 Auto-Posted at 09:30 PM IST`,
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

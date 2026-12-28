import { describe, expect, it } from "vitest";
import {
	buildAutoChequeAlertId,
	buildAutoDailyReportId,
	buildBankPassbookEodReport,
	buildChequeAlertChatRecord,
	buildDailyBotChatRecord,
	buildDipaliOfficeEodReport,
	buildEveningCashBalanceReport,
	buildMorningOpeningReport,
	buildNightClosingBotChatRecords,
	buildNightClosingReport,
	buildTargetedChequePushPlans,
	computeCashAndCheques,
	computePrashikCashFlowForDate,
	getDueTodayAndOverdueCheques,
	getTomorrowUndepositedCheques,
	isOwnerOrAccountantStaffName,
	nextDateStr,
	resolveScheduledReportType,
	resolveScheduledTaskKind,
	toIstDateStr,
} from "../src/daily-bot-reports.ts";
import type { ErpStateSnapshot } from "../src/types.ts";

function createSampleSnapshot(company: "MADHAV" | "SHIVOM" = "MADHAV"): ErpStateSnapshot {
	return {
		company,
		rev: 10,
		products: [
			{
				id: "PROD1",
				name: "Greenchef Cooker 3L",
				openingStock: 10,
				inwardStock: 2,
				lowStockLimit: 5,
			},
		],
		parties: [
			{
				id: "PTY1",
				name: "GANESH TRADERS",
				openingBalance: 1000,
			},
			{
				id: "PTY2",
				name: "MAHALAXMI HARDWARE",
				openingBalance: 1500,
				lastPaymentDate: "2026-09-15",
			},
		],
		salespersons: [],
		orders: [
			{
				id: "ORD1",
				date: "2026-12-09",
				memoNo: "M-501",
				partyId: "PTY1",
				partyName: "GANESH TRADERS",
				salespersonName: "GOPAL AMBAGADE",
				productId: "PROD1",
				productName: "Greenchef Cooker 3L",
				orderQty: 10,
				dispatchedQty: 8,
				rate: 500,
				totalAmt: 5000,
				status: "PARTIAL",
			},
			{
				id: "ORD2",
				date: "2026-12-09",
				memoNo: "M-502",
				partyId: "PTY1",
				partyName: "GANESH TRADERS",
				salespersonName: "VIKRAM SINGH CHOUHAN",
				productId: "PROD1",
				productName: "Greenchef Cooker 3L",
				orderQty: 2,
				dispatchedQty: 0,
				rate: 1000,
				totalAmt: 2000,
				status: "BOOKED",
			},
			{
				id: "ORD_YEST",
				date: "2026-10-01",
				dispatchDate: "2026-10-01",
				memoNo: "M-400",
				partyId: "PTY1",
				partyName: "GANESH TRADERS",
				salespersonName: "PRASHIK HAJARE",
				productId: "PROD1",
				productName: "Greenchef Cooker 3L",
				orderQty: 2,
				dispatchedQty: 2,
				rate: 500,
				totalAmt: 1000,
				status: "DISPATCHED",
			},
		],
		collections: [
			{
				id: "COL1",
				date: "2026-12-09",
				partyId: "PTY1",
				partyName: "GANESH TRADERS",
				amount: 2000,
				mode: "Cash",
				salespersonName: "GOPAL AMBAGADE",
			},
			{
				id: "COL2",
				date: "2026-12-09",
				partyId: "PTY1",
				partyName: "GANESH TRADERS",
				amount: 1500,
				mode: "Bank",
				depositAccount: company === "MADHAV" ? "MADHAV_QR" : "SAVITA",
				salespersonName: "PRASHIK HAJARE",
			},
			{
				id: "COL3",
				date: "2026-12-09",
				partyId: "PTY1",
				partyName: "GANESH TRADERS",
				amount: 500,
				mode: "Cheque",
				chequeNo: "451201",
				chequeDate: "2026-12-09",
				chequeStatus: "Pending",
				chequeLocation: "AT_OFFICE",
				salespersonName: "VIKRAM SINGH CHOUHAN",
			},
		],
		cashHandovers: [
			{
				id: "CH1",
				date: "2026-12-09",
				fromStaffName: "GOPAL AMBAGADE",
				amount: 1200,
				status: "Accepted",
			},
			{
				id: "CH2",
				date: "2026-12-09",
				fromStaffName: "GOPAL AMBAGADE",
				amount: 300,
				status: "Pending",
			},
		],
		bankDeposits: [
			{
				id: "BD1",
				date: "2026-12-09",
				amount: 500,
				depositAccount: company === "MADHAV" ? "IOB" : "ROSHAN",
			},
		],
		purchaseBills: [],
		salesReturns: [],
		returnRequests: [{ id: "RR1", status: "Pending" }],
		replacements: [{ id: "REP1", status: "Pending" }],
		expenses: [
			{
				id: "EXP1",
				date: "2026-12-09",
				mode: "Cash",
				amount: 200,
				status: "Paid",
			},
			{
				id: "EXP2",
				date: "2026-12-09",
				mode: "PettyCash",
				amount: 150,
				status: "Paid",
			},
			{
				id: "EXP3",
				date: "2026-12-09",
				mode: "Bank",
				bankAccount: company === "MADHAV" ? "IOB" : "ROSHAN",
				amount: 400,
				status: "Paid",
			},
			{
				id: "EXP4",
				date: "2026-12-09",
				mode: "PettyCash",
				amount: 100,
				status: "Pending",
			},
		],
		pettyCashTopups: [{ id: "PCT1", date: "2026-12-09", amount: 2000 }],
		pettyCashKmLogs: [
			{
				id: "PKM1",
				date: "2026-12-09",
				totalKm: 30,
				amount: 105,
				mode: "PettyCash",
				status: "Paid",
			},
			{
				id: "PKM2",
				date: "2026-12-09",
				totalKm: 10,
				amount: 35,
				mode: "PettyCash",
				status: "Pending",
			},
		],
		suppliers: [],
		supplierPayments: [],
		debitNotes: [],
		contraEntries: [],
		auditLogs: [],
		chatMessages: [],
		trash: [],
		settings: {
			cashOpeningBalance: 1000,
			bankOpeningBalances:
				company === "MADHAV"
					? { IOB: 10000, MADHAV_QR: 500 }
					: { SAVITA: 3000, ROSHAN: 4000, PRASHIK: 1000 },
		},
		system: {},
	};
}

describe("Automated Daily Bot Reports (8:30 AM & 9:30 PM IST)", () => {
	it("maps UTC cron schedules and IST timestamps accurately", () => {
		expect(resolveScheduledReportType("30 1 * * *", Date.UTC(2026, 11, 10, 1, 30, 0))).toBe("morning");
		expect(resolveScheduledReportType("0 3 * * *", Date.UTC(2026, 11, 10, 3, 0, 0))).toBe("morning");
		expect(toIstDateStr(Date.UTC(2026, 11, 10, 3, 0, 0))).toBe("2026-12-10");
		expect(resolveScheduledReportType("0 16 * * *", Date.UTC(2026, 11, 10, 16, 0, 0))).toBe("closing");
		expect(toIstDateStr(Date.UTC(2026, 11, 10, 16, 0, 0))).toBe("2026-12-10");
		expect(toIstDateStr(Date.UTC(2026, 11, 10, 20, 0, 0))).toBe("2026-12-11");
	});

	it("builds clean Madhav Morning Opening Balance (7:00 AM) and Evening Closing Balance (7:30 PM) with Petty Cash and Cash in Hand only", () => {
		const snap = createSampleSnapshot("MADHAV");
		const text = buildMorningOpeningReport(snap, "2026-12-09");

		expect(text).toContain("Morning Opening Balance");
		expect(text).toContain("📅 09 Dec 2026");
		expect(text).not.toContain("Operations & Alerts");
		expect(text).not.toContain("Total Market Dues");
		expect(text).not.toContain("Monthly Collection");
		expect(text).not.toContain("Dispatch Pending");
		expect(text).toContain("💼 Expense Account : ₹1,745.00");
		expect(text).toContain("• Prashik Hajare : ₹1,500.00");
		expect(text).toContain("• Gopal Ambagade (₹300.00 Accept Pending) : ₹800.00");
		expect(text).toContain("💼 Total Cash in Hand: ₹2,300.00");
		expect(text).not.toContain("Vikram Singh Chouhan");

		const eveText = buildEveningCashBalanceReport(snap, "2026-12-09");
		expect(eveText).toContain("Evening Closing Balance");
		expect(eveText).toContain("💵 Closing Cash in Hand:");
		expect(eveText).toContain("💼 Total Cash in Hand: ₹2,300.00");

		const eveRec = buildDailyBotChatRecord(snap, "evening_cash", "2026-12-09", Date.UTC(2026, 11, 9, 14, 0, 0));
		const eveMeta = eveRec.metadata as Record<string, unknown> | undefined;
		expect(eveMeta?.tabCategory).toBe("CASH_BALANCE");
		expect(eveMeta?.type).toBe("AUTO_EVENING_CASH_BALANCE");
	});

	it("builds Shivom Daily Closing Report with Monthly Collection (with account breakup) at bottom, staff month col, and unsubmitted cheques", () => {
		const snap = createSampleSnapshot("SHIVOM");
		const record = buildDailyBotChatRecord(
			snap,
			"closing",
			"2026-12-09",
			Date.UTC(2026, 11, 9, 16, 0, 0),
		);

		expect(record.id).toBe(buildAutoDailyReportId("closing", "SHIVOM", "2026-12-09"));
		expect(record.channel).toBe("SHIVOM");
		expect(record.senderId).toBe("ERP_BOT");
		expect(record.isBot).toBe(true);

		const text = buildNightClosingReport(snap, "2026-12-09");
		expect(text).toContain("Daily Closing Report (9:30 PM)");
		expect(text).toContain("📅 09 Dec 2026");
		// Staff-wise with Month Col and next-line breakup
		expect(text).toContain("1. 👔 Prashik Hajare (Month Col: ₹1,500.00):");
		expect(text).toContain("- GANESH TRADERS — ₹1,500.00 (UPI/Bank • Savita A/c)");
		expect(text).toContain("➜ Today's Collection: ₹1,500.00\n     (Cash: Nil | UPI/Bank: ₹1,500.00 | Cheque: Nil)");
		// Gopal orders & collection totals right below lists
		expect(text).toContain("2. 🚶 Gopal Ambagade (Month Col: ₹2,000.00):");
		expect(text).toContain("- #M-501 • GANESH TRADERS — ₹5,000.00");
		expect(text).toContain("➜ Total Orders: ₹5,000.00");
		expect(text).toContain("- GANESH TRADERS — ₹2,000.00 (Cash)");
		expect(text).toContain("➜ Today's Collection: ₹2,000.00\n     (Cash: ₹2,000.00 | UPI/Bank: Nil | Cheque: Nil)");
		// Vikram has no Cash in collection breakup
		expect(text).toContain("3. 🚶 Vikram Singh Chouhan (Month Col: ₹0.00):");
		expect(text).toContain("➜ Today's Collection: ₹500.00\n     (UPI/Bank: Nil | Cheque: ₹500.00)");
		// Today's Summary
		expect(text).toContain("• Orders: 2 Bills (₹7,000.00)");
		expect(text).toContain("• Collection: ₹3,500.00 (Cash: ₹2,000.00 | UPI/Bank: ₹1,500.00) | Chq: ₹500.00");
		expect(text).toContain("• Expenses: Petty Cash ₹350.00 | Bank ₹400.00 (Roshan A/c) | Petrol: 40 km (₹140.00)");
		// Cash in hand uses clean label; COL3 is AT_OFFICE so pending office submission is Nil
		expect(text).toContain("• Prashik Hajare : ₹1,500.00");
		expect(text).toContain("📝 Cheques Pending Office Submission: Nil");
		expect(text).toContain("🔴 Total Market Dues: ₹4,000.00 (2 Parties)");
		// Monthly Collection at bottom with Shivom account breakup (no actual bank balances)
		expect(text).toContain("📅 Monthly Collection (Dec 2026): ₹3,500.00");
		expect(text).toContain(" (Cash: ₹2,000.00 | UPI/Bank: ₹1,500.00 | Clr Chq: Nil)");
		expect(text).toContain(" (Savita A/c: ₹1,500.00 | Roshan A/c: Nil | Prashik A/c: Nil)");
		expect(text).not.toContain("Savita Choudhari A/c:");
		expect(text).not.toContain("Roshan Thakre A/c:");
		expect(text).not.toContain("Prashik Hajare A/c:");
		expect(text).not.toContain("Total Bank Balance:");
		expect(text.indexOf("📅 Monthly Collection")).toBeGreaterThan(text.indexOf("🔴 Total Market Dues"));
	});

	it("renders Nil cleanly when approvals, pending orders, cheques are empty", () => {
		const emptySnap: ErpStateSnapshot = {
			...createSampleSnapshot("MADHAV"),
			parties: [{ id: "PTY1", name: "GANESH TRADERS", openingBalance: 0 }],
			orders: [],
			collections: [],
			returnRequests: [],
			replacements: [],
			expenses: [],
			pettyCashKmLogs: [],
			products: [{ id: "P1", name: "Cooker", openingStock: 20, lowStockLimit: 2 }],
		};
		const morning = buildMorningOpeningReport(emptySnap, "2026-12-09");
		expect(morning).toContain("Morning Opening Balance");
		expect(morning).toContain("💼 Total Cash in Hand: ₹2,000.00");
		expect(morning).not.toContain("Operations & Alerts");
		expect(morning).not.toContain("Low Stock Alert");

		const dipaliEmpty = buildDipaliOfficeEodReport(emptySnap, "2026-12-09");
		expect(dipaliEmpty).toContain("Cheques Due Tomorrow (10 Dec 2026): Nil");
		expect(dipaliEmpty).toContain("Ready to Dispatch (Billed): Nil");
		expect(dipaliEmpty).toContain("Pending Approvals: Nil");
	});

	it("tracks unsubmitted cheques in Night Closing until submitted to office, and counts Cleared Cheques in Monthly Collection", () => {
		const snap = createSampleSnapshot("MADHAV");
		snap.collections.push(
			{
				id: "COL_WITH_STAFF",
				date: "2026-12-09",
				partyId: "PTY1",
				partyName: "GANESH TRADERS",
				amount: 1200,
				mode: "Cheque",
				chequeNo: "998877",
				chequeDate: "2026-12-10",
				chequeStatus: "Pending",
				chequeLocation: "WITH_STAFF",
				salespersonName: "VIKRAM SINGH CHOUHAN",
			},
			{
				id: "COL_CLEARED",
				date: "2026-12-05",
				partyId: "PTY1",
				partyName: "GANESH TRADERS",
				amount: 5000,
				mode: "Cheque",
				chequeNo: "112233",
				chequeDate: "2026-12-05",
				chequeStatus: "Cleared",
				salespersonName: "PRASHIK HAJARE",
			},
		);

		const dipali = buildDipaliOfficeEodReport(snap, "2026-12-09");
		expect(dipali).toContain("Cheques Due Tomorrow (10 Dec 2026 — 1 Cheque • ₹1,200.00):");
		expect(dipali).toContain("1. GANESH TRADERS — ₹1,200.00 (#998877 • With Vikram)");

		const closing = buildNightClosingReport(snap, "2026-12-09");
		expect(closing).toContain("📝 Cheques Pending Office Submission (1 • ₹1,200.00):");
		expect(closing).toContain("1. GANESH TRADERS — ₹1,200.00 (#998877 • Dt: 10 Dec 2026 • With Vikram)");
		const pendingSec = closing.split("📝 Cheques Pending Office Submission")[1] || "";
		expect(pendingSec).not.toContain("#451201");
	});

	it("separates Ready to Dispatch bills (from 2026-12-08) from physically dispatched orders in morning & night reports", () => {
		const snap = createSampleSnapshot("MADHAV");
		snap.orders.push(
			{
				id: "ORD_READY",
				date: "2026-12-09",
				dispatchDate: "2026-12-09",
				billDate: "2026-12-09",
				memoNo: "M-503",
				partyId: "PTY1",
				partyName: "GANESH TRADERS",
				salespersonName: "GOPAL AMBAGADE",
				productId: "PROD1",
				productName: "Greenchef Cooker 3L",
				orderQty: 3,
				dispatchedQty: 3,
				rate: 500,
				totalAmt: 1500,
			},
			{
				id: "ORD_SENT",
				date: "2026-12-08",
				dispatchDate: "2026-12-08",
				billDate: "2026-12-08",
				actualDispatchDate: "2026-12-09",
				physicalDispatched: true,
				memoNo: "M-504",
				partyId: "PTY1",
				partyName: "GANESH TRADERS",
				salespersonName: "GOPAL AMBAGADE",
				productId: "PROD1",
				productName: "Greenchef Cooker 3L",
				orderQty: 2,
				dispatchedQty: 2,
				rate: 500,
				totalAmt: 1000,
			},
		);

		const dipali = buildDipaliOfficeEodReport(snap, "2026-12-10");
		expect(dipali).toContain("• Ready to Dispatch (Billed): 1 Bill (₹1,500.00)");

		const closing = buildNightClosingReport(snap, "2026-12-09");
		expect(closing).toContain("• Dispatched: 1 Bill (₹1,000.00)");
	});

	it("resolves scheduled task kinds for daily reports and 8:40 AM / 5:00 PM cheque alerts", () => {
		expect(resolveScheduledTaskKind("30 1 * * *")).toBe("morning_report");
		expect(resolveScheduledTaskKind("0 3 * * *")).toBe("morning_report");
		expect(resolveScheduledTaskKind("10 3 * * *")).toBe("morning_cheque_alert");
		expect(resolveScheduledTaskKind("30 11 * * *")).toBe("evening_cheque_alert");
		expect(resolveScheduledTaskKind("0 14 * * *")).toBe("evening_cash_balance");
		expect(resolveScheduledTaskKind("0 16 * * *")).toBe("closing_report");
		expect(nextDateStr("2026-12-31")).toBe("2027-01-01");
	});

	it("builds 5:00 PM evening-before alerts for undeposited tomorrow cheques and 8:40 AM due/overdue alerts targeted to collector + Prashik + Owner", () => {
		const snap = createSampleSnapshot("MADHAV");
		snap.collections.push(
			{
				id: "CHQ_TOM_GOPAL",
				date: "2026-12-09",
				partyId: "PTY1",
				partyName: "GANESH TRADERS",
				amount: 3500,
				mode: "Cheque",
				chequeNo: "778801",
				chequeBank: "SBI",
				chequeDate: "2026-12-11",
				chequeStatus: "Pending",
				chequeLocation: "WITH_SALESPERSON",
				salespersonName: "GOPAL AMBAGADE",
			},
			{
				id: "CHQ_TOM_BANK",
				date: "2026-12-09",
				partyId: "PTY2",
				partyName: "MAHALAXMI HARDWARE",
				amount: 4200,
				mode: "Cheque",
				chequeNo: "778802",
				chequeBank: "HDFC",
				chequeDate: "2026-12-11",
				chequeStatus: "Pending",
				chequeLocation: "DEPOSITED_BANK",
				salespersonName: "VIKRAM SINGH CHOUHAN",
			},
			{
				id: "CHQ_TODAY_VIKRAM",
				date: "2026-12-08",
				partyId: "PTY2",
				partyName: "MAHALAXMI HARDWARE",
				amount: 2100,
				mode: "Cheque",
				chequeNo: "778803",
				chequeBank: "ICICI",
				chequeDate: "2026-12-10",
				chequeStatus: "Pending",
				chequeLocation: "AT_OFFICE",
				salespersonName: "VIKRAM SINGH CHOUHAN",
			},
		);

		const tokenEntries = [
			{ token: "tok_gopal", staff: "GOPAL AMBAGADE" },
			{ token: "tok_vikram", staff: "VIKRAM SINGH CHOUHAN" },
			{ token: "tok_prashik", staff: "PRASHIK HAJARE" },
			{ token: "tok_shyam", staff: "SHYAM PIMPLKAR" },
			{ token: "tok_roshan", staff: "ROSHAN THAKRE" },
			{ token: "tok_dipali", staff: "DIPALI" },
		];

		// 5:00 PM on 2026-12-10: only undeposited cheques due tomorrow (2026-12-11)
		const tomorrowUndeposited = getTomorrowUndepositedCheques(snap, "2026-12-10");
		expect(tomorrowUndeposited).toHaveLength(1);
		expect(tomorrowUndeposited[0].chequeNo).toBe("778801");

		const eveningPlans = buildTargetedChequePushPlans({
			company: "MADHAV",
			mode: "evening",
			items: tomorrowUndeposited,
			istDateStr: "2026-12-10",
			tokenEntries,
		});
		const eveningTokens = eveningPlans.map((p) => p.token).sort();
		expect(eveningTokens).toEqual(["tok_gopal", "tok_prashik", "tok_roshan", "tok_shyam"]);
		expect(eveningPlans[0].title).toContain("Cheque Due Tomorrow");
		expect(eveningPlans[0].body).toContain("#778801");

		// 8:40 AM on 2026-12-10: overdue (COL3 on 2026-12-09) + due today (CHQ_TODAY_VIKRAM on 2026-12-10)
		const morningItems = getDueTodayAndOverdueCheques(snap, "2026-12-10");
		expect(morningItems.map((c) => c.chequeNo)).toEqual(["451201", "778803"]);

		const chatMsg = buildChequeAlertChatRecord(snap, "2026-12-10", Date.UTC(2026, 11, 10, 3, 10, 0));
		expect(chatMsg).not.toBeNull();
		expect(chatMsg!.id).toBe(buildAutoChequeAlertId("MADHAV", "2026-12-10"));
		expect(chatMsg!.text).toContain("Cheque Due & Overdue Alert (8:40 AM)");
		expect(chatMsg!.text).toContain("⚠️ DUE TODAY (1):");
		expect(chatMsg!.text).toContain("🔴 OVERDUE (1):");
		expect(chatMsg!.text).toContain("#451201");
		expect(chatMsg!.text).toContain("#778803");

		const morningPlans = buildTargetedChequePushPlans({
			company: "MADHAV",
			mode: "morning",
			items: morningItems,
			istDateStr: "2026-12-10",
			tokenEntries,
		});
		// Only Vikram collected these two cheques; Gopal & Dipali should NOT get them
		expect(morningPlans.map((p) => p.token).sort()).toEqual([
			"tok_prashik",
			"tok_roshan",
			"tok_shyam",
			"tok_vikram",
		]);
	});

	it("builds separate Staff EOD, Dipali Office EOD, and Owner/Dipali-only Bank Passbook EOD records", () => {
		const madhavSnap = createSampleSnapshot("MADHAV");
		const madhavRecs = buildNightClosingBotChatRecords(
			madhavSnap,
			"2026-12-09",
			Date.UTC(2026, 11, 9, 16, 0, 0),
		);
		expect(madhavRecs).toHaveLength(5);

		const gopalRec = madhavRecs.find((r) => r.id.includes("_GOPAL_"));
		const gopalMeta = gopalRec?.metadata as Record<string, unknown> | undefined;
		expect(gopalMeta?.tabCategory).toBe("DAILY_REPORTS");
		expect(gopalMeta?.ownerAndAccountantOnly).toBe(false);
		expect(gopalRec?.text).toContain("Staff Daily EOD (9:30 PM)");
		expect(gopalRec?.senderName).toBe("Gopal Ambagade");
		expect(gopalRec?.text).toContain("Cash in Hand / Handover Pending: ₹800.00");
		expect(gopalRec?.text).toContain("Final Month Total: ₹2,000.00");

		const vikramRec = madhavRecs.find((r) => r.id.includes("_VIKRAM_"));
		expect(vikramRec?.text).not.toContain("- Cash:");
		expect(vikramRec?.text).toContain("Clearance Pending Cheques: ₹500.00");
		expect(vikramRec?.text).toContain("Final Month Total: ₹500.00");

		const dipaliRec = madhavRecs.find((r) => r.id.includes("_dipali_"));
		const dipaliMeta = dipaliRec?.metadata as Record<string, unknown> | undefined;
		expect(dipaliMeta?.tabCategory).toBe("DAILY_REPORTS");
		expect(dipaliMeta?.ownerAndAccountantOnly).toBe(false);
		expect(dipaliRec?.text).toContain("Daily Accounts & Office EOD (9:30 PM)");
		expect(dipaliRec?.text).toContain("Prashik Hajare (Office Cash Box):");
		expect(dipaliRec?.text).toContain("Bank Deposit (IOB): ₹500.00");
		expect(dipaliRec?.text).toContain("Other Cash Holders (Directors):");
		expect(dipaliRec?.text).toContain("Roshan: Nil");
		expect(dipaliRec?.text).toContain("Shyam: Nil");

		const iobPassbook = madhavRecs.find((r) => r.id.includes("_bank_passbook_MADHAV_IOB_"));
		const iobMeta = iobPassbook?.metadata as Record<string, unknown> | undefined;
		expect(iobMeta?.tabCategory).toBe("BANK_PASSBOOK");
		expect(iobMeta?.ownerAndAccountantOnly).toBe(true);
		expect(iobPassbook?.text).toContain("Madhav IOB Account Passbook EOD (9:30 PM)");
		expect(iobPassbook?.text).toContain("Final Month Closing Summary:");

		const shivomSnap = createSampleSnapshot("SHIVOM");
		const shivomRecs = buildNightClosingBotChatRecords(
			shivomSnap,
			"2026-12-09",
			Date.UTC(2026, 11, 9, 16, 0, 0),
		);
		expect(shivomRecs).toHaveLength(7);
		const dipaliShivomText = buildDipaliOfficeEodReport(shivomSnap, "2026-12-09");
		expect(dipaliShivomText).toContain("Bank Deposit (Roshan A/c): ₹500.00");

		shivomSnap.bankDeposits.push({ id: "BD_DEF", date: "2026-12-09", amount: 250 });
		const savitaPassbook = buildBankPassbookEodReport(shivomSnap, "2026-12-09", "SAVITA");
		expect(savitaPassbook).toContain("• 09 Dec: ₹1,500.00");
		expect(savitaPassbook).toContain("Total Credits in this month (In): ₹1,500.00");
		expect(savitaPassbook).toContain("Closing Balance (09 Dec 2026):");
		expect(savitaPassbook).not.toContain("Owner & Dipali Only");
		expect(savitaPassbook).not.toContain("Today's Details");

		const roshanPassbook = buildBankPassbookEodReport(shivomSnap, "2026-12-09", "ROSHAN");
		expect(roshanPassbook).toContain("• 09 Dec: ₹750.00");

		const prashikPassbook = buildBankPassbookEodReport(shivomSnap, "2026-12-09", "PRASHIK");
		expect(prashikPassbook).toContain("Total Credits in this month (In): Nil");
		expect(prashikPassbook).toContain("Total Debits in this month (Out): Nil");

		// Negative opening balance formatting and Approved Staff Salary bank expense inclusion
		shivomSnap.settings.bankOpeningBalances = { PRASHIK: -2409956 };
		shivomSnap.expenses.push({
			id: "exp-sal-1",
			date: "2026-12-03",
			category: "Staff Salary",
			amount: 47951,
			paymentMode: "Bank",
			bankAccount: "PRASHIK",
			status: "Approved",
		});
		const prashikNegPassbook = buildBankPassbookEodReport(shivomSnap, "2026-12-09", "PRASHIK");
		expect(prashikNegPassbook).toContain("Month Opening Balance (01 Dec 2026): -₹24,09,956.00");
		expect(prashikNegPassbook).toContain("• 03 Dec: ₹47,951.00");
		expect(prashikNegPassbook).toContain("Total Debits in this month (Out): ₹47,951.00");
		expect(prashikNegPassbook).toContain("Closing Balance (09 Dec 2026): -₹24,57,907.00");

		expect(isOwnerOrAccountantStaffName("SHYAM PIMPLKAR")).toBe(true);
		expect(isOwnerOrAccountantStaffName("ROSHAN THAKRE")).toBe(true);
		expect(isOwnerOrAccountantStaffName("DIPALI")).toBe(true);
		expect(isOwnerOrAccountantStaffName("PRASHIK HAJARE")).toBe(false);
		expect(isOwnerOrAccountantStaffName("GOPAL AMBAGADE")).toBe(false);
	});

	it("maintains exact cash parity across Morning Brief, Dipali EOD, and Cash Handover rules (OWNER_CASH_SPLIT_DATE & cashSource)", () => {
		const snap = createSampleSnapshot("SHIVOM");
		// Legacy Roshan cash before 2026-12-14 goes to Prashik Office Box
		snap.collections.push({
			id: "COL_ROSHAN_LEGACY",
			date: "2026-12-13",
			partyId: "PTY1",
			partyName: "GANESH TRADERS",
			amount: 1000,
			mode: "Cash",
			salespersonName: "ROSHAN THAKRE",
		});
		// Roshan cash from 2026-12-14 onwards stays in Roshan's own hand
		snap.collections.push({
			id: "COL_ROSHAN_NEW",
			date: "2026-12-15",
			partyId: "PTY1",
			partyName: "GANESH TRADERS",
			amount: 5000,
			mode: "Cash",
			salespersonName: "ROSHAN THAKRE",
		});
		// Deposit from Roshan's cash source deducts from Roshan, not Prashik
		snap.bankDeposits.push({
			id: "BD_ROSHAN",
			date: "2026-12-15",
			amount: 1200,
			depositAccount: "ROSHAN",
			cashSource: "ROSHAN",
		});

		const cashSummary = computeCashAndCheques(snap);
		const dipaliCash = computePrashikCashFlowForDate(snap, "2026-12-15");

		expect(cashSummary.prashikInHand).toBe(dipaliCash.closingCash);
		expect(cashSummary.roshanInHand).toBe(dipaliCash.roshanInHand);
		expect(cashSummary.shyamInHand).toBe(dipaliCash.shyamInHand);
		expect(cashSummary.gopalInHand).toBe(dipaliCash.gopalInHand);
		expect(cashSummary.roshanInHand).toBe(3800);
		expect(cashSummary.prashikInHand).toBe(2500);

		const morning = buildMorningOpeningReport(snap, "2026-12-15");
		const dipali = buildDipaliOfficeEodReport(snap, "2026-12-15");
		expect(morning).toContain("Prashik Hajare : ₹2,500.00");
		expect(morning).toContain("Roshan Thakre : ₹3,800.00");
		expect(dipali).toContain("Closing Cash With Prashik: ₹2,500.00");
		expect(dipali).toContain("Roshan: ₹3,800.00");
		expect(dipali).toContain("Total Office Cash (Prashik + Directors): ₹6,300.00");
	});
});

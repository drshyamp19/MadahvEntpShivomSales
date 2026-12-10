import { describe, expect, it } from "vitest";
import {
	buildAutoChequeAlertId,
	buildAutoDailyReportId,
	buildChequeAlertChatRecord,
	buildDailyBotChatRecord,
	buildMorningOpeningReport,
	buildNightClosingReport,
	buildTargetedChequePushPlans,
	getDueTodayAndOverdueCheques,
	getTomorrowUndepositedCheques,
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
		expect(resolveScheduledReportType("0 3 * * *", Date.UTC(2026, 11, 10, 3, 0, 0))).toBe("morning");
		expect(toIstDateStr(Date.UTC(2026, 11, 10, 3, 0, 0))).toBe("2026-12-10");
		expect(resolveScheduledReportType("0 16 * * *", Date.UTC(2026, 11, 10, 16, 0, 0))).toBe("closing");
		expect(toIstDateStr(Date.UTC(2026, 11, 10, 16, 0, 0))).toBe("2026-12-10");
		expect(toIstDateStr(Date.UTC(2026, 11, 10, 20, 0, 0))).toBe("2026-12-11");
	});

	it("builds Madhav Morning Brief with Monthly Collection at bottom (no bank balance), Petty Cash, Cash in Hand, and Today/Tomorrow cheques", () => {
		const snap = createSampleSnapshot("MADHAV");
		const text = buildMorningOpeningReport(snap, "2026-12-09");

		expect(text).toContain("Morning Brief (8:30 AM)");
		expect(text).toContain("🏢 Madhav Enterprises • 📅 09 Dec 2026");
		expect(text).not.toContain("Madhav IOB Account:");
		expect(text).not.toContain("Bank Balance (Opening):");
		expect(text).not.toContain("Total Bank Balance:");
		expect(text).not.toContain("Low Stock Alert");
		// Petty Cash = 2000 topup - 150 paid exp - 105 paid petrol = 1745.00
		expect(text).toContain("💼 Expense Account (Petty Cash): ₹1,745.00");
		// Cash in Hand: Prashik = 1000 + 1200 - 500 - 200 = 1500.00; Gopal = 2000 - 1200 = 800.00 (500 pocket + 300 pending)
		expect(text).toContain("• Prashik Hajare (Office Cash Box): ₹1,500.00");
		expect(text).toContain("• Gopal Ambagade (In Hand • ₹300.00 Accept Pending): ₹800.00");
		expect(text).toContain("💼 Total Cash in Hand: ₹2,300.00");
		expect(text).not.toContain("Vikram Singh Chouhan (In Hand)");
		// Today's & Tomorrow's cheques
		expect(text).toContain("• Today's Cheques (1 • ₹500.00):");
		expect(text).toContain("1. GANESH TRADERS — ₹500.00 (#451201 • At Office)");
		expect(text).toContain("• Tomorrow's Cheques: Nil");
		// Pending orders & approvals
		expect(text).toContain("• Dispatch Pending: 2 Orders (₹3,000.00)");
		expect(text).toContain("• Pending Approvals: Expenses 1 (₹100.00) | Returns 1 | Replacements 1 | KM 1");
		// Market Due (PTY1 2500 + PTY2 1500 = 4000) & 60+ Overdue (PTY2 2026-09-15 -> 85 days)
		expect(text).toContain("🔴 Total Market Dues: ₹4,000.00 (2 Parties)");
		expect(text).toContain("⚠️ 60+ Overdue: ₹1,500.00 (1 Party)");
		// Monthly Collection at bottom
		expect(text).toContain("📅 Monthly Collection (Dec 2026): ₹3,500.00");
		expect(text).toContain(" (Cash: ₹2,000.00 | UPI/Bank: ₹1,500.00 | Clr Chq: Nil)");
		expect(text.indexOf("📅 Monthly Collection")).toBeGreaterThan(text.indexOf("🔴 Total Market Dues"));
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
		expect(text).toContain("🏢 Shivom Sales & Services • 📅 09 Dec 2026");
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
		expect(text).toContain("• Expenses: Petty Cash ₹450.00 | Bank ₹400.00 (Roshan A/c) | Petrol: 40 km (₹140.00)");
		// Cash in hand uses Office Cash Box label; COL3 is AT_OFFICE so pending office submission is Nil
		expect(text).toContain("• Prashik Hajare (Office Cash Box): ₹1,500.00");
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
		expect(morning).toContain("• Today's Cheques: Nil");
		expect(morning).toContain("• Tomorrow's Cheques: Nil");
		expect(morning).toContain("• Dispatch Pending: Nil");
		expect(morning).toContain("• Ready to Dispatch (Billed): Nil");
		expect(morning).toContain("• Pending Approvals: Nil");
		expect(morning).toContain("⚠️ 60+ Overdue: Nil");
		expect(morning).not.toContain("Low Stock Alert");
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

		const morning = buildMorningOpeningReport(snap, "2026-12-09");
		expect(morning).toContain("• Tomorrow's Cheques (1 • ₹1,200.00):");
		expect(morning).toContain("1. GANESH TRADERS — ₹1,200.00 (#998877 • With Vikram)");
		expect(morning).toContain("📅 Monthly Collection (Dec 2026): ₹8,500.00");
		expect(morning).toContain(" (Cash: ₹2,000.00 | UPI/Bank: ₹1,500.00 | Clr Chq: ₹5,000.00)");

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

		const morning = buildMorningOpeningReport(snap, "2026-12-10");
		expect(morning).toContain("• Ready to Dispatch (Billed): 1 Bill (₹1,500.00)");

		const closing = buildNightClosingReport(snap, "2026-12-09");
		expect(closing).toContain("• Dispatched: 1 Bill (₹1,000.00)");
	});

	it("resolves scheduled task kinds for daily reports and 8:40 AM / 5:00 PM cheque alerts", () => {
		expect(resolveScheduledTaskKind("0 3 * * *")).toBe("morning_report");
		expect(resolveScheduledTaskKind("10 3 * * *")).toBe("morning_cheque_alert");
		expect(resolveScheduledTaskKind("30 11 * * *")).toBe("evening_cheque_alert");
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
});

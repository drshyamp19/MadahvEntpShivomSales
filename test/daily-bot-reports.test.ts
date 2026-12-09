import { describe, expect, it } from "vitest";
import {
	buildAutoDailyReportId,
	buildDailyBotChatRecord,
	buildMorningOpeningReport,
	buildNightClosingReport,
	resolveScheduledReportType,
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
		],
		salespersons: [],
		orders: [
			{
				id: "ORD1",
				date: "2026-12-09",
				memoNo: "M-501",
				partyId: "PTY1",
				partyName: "GANESH TRADERS",
				productId: "PROD1",
				productName: "Greenchef Cooker 3L",
				orderQty: 10,
				dispatchedQty: 8,
				rate: 500,
				totalAmt: 5000,
				status: "PARTIAL",
			},
			{
				id: "ORD_YEST",
				date: "2026-12-08",
				dispatchDate: "2026-12-08",
				memoNo: "M-500",
				partyId: "PTY1",
				partyName: "GANESH TRADERS",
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
				salespersonName: "PRASHIK HAJARE",
			},
			{
				id: "COL3",
				date: "2026-12-09",
				partyId: "PTY1",
				partyName: "GANESH TRADERS",
				amount: 500,
				mode: "Cheque",
				chequeStatus: "Pending",
				chequeLocation: "AT_OFFICE",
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
		],
		bankDeposits: [
			{
				id: "BD1",
				date: "2026-12-09",
				amount: 500,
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
				status: "Pending",
			},
		],
		pettyCashTopups: [],
		pettyCashKmLogs: [{ id: "PKM1", status: "Pending" }],
		suppliers: [],
		supplierPayments: [],
		debitNotes: [],
		contraEntries: [],
		auditLogs: [],
		chatMessages: [],
		trash: [],
		settings: { cashOpeningBalance: 1000 },
		system: {},
	};
}

describe("Automated Daily Bot Reports (8:30 AM & 9:30 PM IST)", () => {
	it("maps UTC cron schedules and IST timestamps accurately", () => {
		// 03:00 UTC = 08:30 AM IST -> morning
		expect(resolveScheduledReportType("0 3 * * *", Date.UTC(2026, 11, 10, 3, 0, 0))).toBe("morning");
		expect(toIstDateStr(Date.UTC(2026, 11, 10, 3, 0, 0))).toBe("2026-12-10");

		// 16:00 UTC = 09:30 PM IST -> closing
		expect(resolveScheduledReportType("0 16 * * *", Date.UTC(2026, 11, 10, 16, 0, 0))).toBe("closing");
		expect(toIstDateStr(Date.UTC(2026, 11, 10, 16, 0, 0))).toBe("2026-12-10");

		// 20:00 UTC = 01:30 AM IST next calendar day
		expect(toIstDateStr(Date.UTC(2026, 11, 10, 20, 0, 0))).toBe("2026-12-11");
	});

	it("builds comprehensive Morning Opening Brief (8:30 AM) with accurate cash, stock, backlog, and approvals", () => {
		const snap = createSampleSnapshot("MADHAV");
		const text = buildMorningOpeningReport(snap, "2026-12-09");

		expect(text).toContain("Morning Opening Brief (8:30 AM)");
		expect(text).toContain("Madhav Enterprises");
		expect(text).toContain("09 Dec 2026");
		// Office Cash = 1000 (opening) + 1200 (handover) - 500 (deposit) - 200 (cash exp) = 1500.00
		expect(text).toContain("Office Cash Box (Prashik): ₹1,500.00");
		// Field Cash = 2000 (Gopal) - 1200 (handover) = 800.00
		expect(text).toContain("Field Cash in Hand: ₹800.00 (Gopal: ₹800.00)");
		// Pending dispatch = ORD1 (10 - 8 = 2 qty * 500 = 1000.00)
		expect(text).toContain("Pending Dispatch Backlog (1 Orders • ₹1,000.00)");
		expect(text).toContain("#M-501 • GANESH TRADERS");
		// Pending approvals
		expect(text).toContain("Pending Expenses: 1 (₹150.00)");
		expect(text).toContain("Return Requests: 1 Pending");
		expect(text).toContain("Replacements: 1 Pending");
		expect(text).toContain("Petrol KM Logs: 1 Pending");
		// Low stock: 10+2 - 10 dispatched (8+2) = 2 physical - 2 booked = 0 available <= limit 5
		expect(text).toContain("Greenchef Cooker 3L — Avail: 0 (Min: 5)");
		// Yesterday recap
		expect(text).toContain("Yesterday (08 Dec 2026): Orders 1 (₹1,000.00)");
	});

	it("builds comprehensive Night Closing Report (9:30 PM) with orders, collections, expenses, and dues", () => {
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
		expect(text).toContain("Daily Business Closing Report (9:30 PM)");
		expect(text).toContain("Shivom Sales & Services");
		expect(text).toContain("Orders Booked Today (1 Bills • ₹5,000.00)");
		expect(text).toContain("Realized Collection: ₹3,500.00");
		expect(text).toContain("Cash: ₹2,000.00 | Bank/UPI/Clr Chq: ₹1,500.00 | Pending Chq: 1 (₹500.00)");
		expect(text).toContain("Expenses: 2 Entries (₹350.00 | Cash Paid: ₹200.00 | Pending: 1)");
		expect(text).toContain("Bank Deposits: 1 (₹500.00) | Handovers: 1 (₹1,200.00)");
		// Market Due: 1000 opening + 4000 (ORD1 disp) + 1000 (ORD_YEST disp) - 3500 realized = 2500.00
		expect(text).toContain("Total Market Dues: ₹2,500.00 (1 Parties)");
	});
});

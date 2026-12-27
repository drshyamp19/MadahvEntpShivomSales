import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import {
	buildBackupWorkbook,
	computePartiesForState,
	computeStockForState,
} from "../scripts/backup-excel.mjs";

describe("backup-excel ERP business rules", () => {
	it("excludes cancelled/deleted orders from stock, party dues, and sales totals", () => {
		const samplePayload = {
			companies: {
				MADHAV: {
					collections: {
						products: [
							{
								id: "P1",
								code: "5060",
								name: "SS Cooker 3L",
								rate: 1000,
								gst: 5,
								openingStock: 10,
								inwardStock: 5,
							},
						],
						parties: [
							{
								id: "PTY1",
								name: "VIJAY ELECTRICALS",
								openingBalance: 1000,
							},
						],
						orders: [
							{
								id: "O1",
								date: "2026-12-01",
								memoNo: "M-101",
								partyId: "PTY1",
								partyName: "VIJAY ELECTRICALS",
								productId: "P1",
								productName: "SS Cooker 3L",
								orderQty: 4,
								dispatchedQty: 3,
								rate: 1000,
								totalAmt: 4000,
								status: "Partial",
							},
							{
								id: "O2",
								date: "2026-12-02",
								memoNo: "M-102",
								partyId: "PTY1",
								partyName: "VIJAY ELECTRICALS",
								productId: "P1",
								productName: "SS Cooker 3L",
								orderQty: 5,
								dispatchedQty: 5,
								rate: 1000,
								totalAmt: 5000,
								status: "Cancelled",
							},
						],
						collections: [
							{
								id: "C1",
								date: "2026-12-02",
								receiptNo: "RCP-1",
								partyId: "PTY1",
								partyName: "VIJAY ELECTRICALS",
								amount: 1500,
								mode: "Cash",
							},
							{
								id: "C2",
								date: "2026-12-02",
								receiptNo: "RCP-2",
								partyId: "PTY1",
								partyName: "VIJAY ELECTRICALS",
								amount: 2000,
								mode: "Cheque",
								chequeStatus: "Bounced",
							},
						],
						salesReturns: [
							{
								id: "SR1",
								date: "2026-12-02",
								partyId: "PTY1",
								partyName: "VIJAY ELECTRICALS",
								productId: "P1",
								productName: "SS Cooker 3L",
								qty: 1,
								returnCondition: "Good",
								totalCreditAmt: 500,
							},
						],
						expenses: [
							{ id: "E1", date: "2026-12-02", amount: 300, status: "Paid", category: "Fuel" },
							{ id: "E2", date: "2026-12-02", amount: 900, status: "Pending", category: "Fuel" },
						],
						trash: [
							{
								id: "TRASH_orders_O3",
								collection: "orders",
								originalId: "O3",
								deletedAt: "2026-12-02T10:00:00.000Z",
								deletedBy: "Owner",
								item: { id: "O3", memoNo: "M-103", partyName: "ABC", totalAmt: 9999 },
							},
						],
					},
				},
			},
		};

		const st = samplePayload.companies.MADHAV.collections;
		const stock = computeStockForState(st);
		// totalIn = 10 + 5 + 1 (good return) = 16; dispatched = 3 (O2 cancelled ignored); booked = 1 (4-3); available = 16 - 3 - 1 = 12
		expect(stock[0].totalStock).toBe(13);
		expect(stock[0].bookedStock).toBe(1);
		expect(stock[0].available).toBe(12);

		const parties = computePartiesForState(st, "MADHAV");
		// opening 1000 + dispatchedSales 3000 - cash 1500 - return 500 = 2000 (bounced cheque 2000 & cancelled O2 ignored)
		expect(parties[0].netBalance).toBe(2000);

		const buf = buildBackupWorkbook(samplePayload);
		const wb = XLSX.read(buf, { type: "buffer" });
		expect(wb.SheetNames).toContain("Executive_Summary");
		expect(wb.SheetNames).toContain("Stock_Inventory");
		expect(wb.SheetNames).toContain("Trash_Deleted");

		const summary = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets.Executive_Summary);
		const getMetric = (label: string) =>
			summary.find((r) => r["Metric / Report Parameter"] === label)?.Value;

		expect(getMetric("Total Active Sales Booked (₹)")).toBe(4000);
		expect(getMetric("Total Valid Payments Collected (₹)")).toBe(1500);
		expect(getMetric("Total Business Expenses (₹)")).toBe(300);
		expect(getMetric("Deleted / Trashed Records (Excluded from Totals)")).toBe(2);
	});

	it("applies stock baseline offsets, debit notes, and replacements in Excel backup", () => {
		const stock = computeStockForState({
			products: [
				{
					id: "P1",
					code: "5060",
					name: "SS Cooker 3L",
					rate: 1000,
					openingStock: 10,
					inwardStock: 2,
					stockDispatchedOffset: 5,
					stockGoodReturnOffset: 1,
					stockPurchaseReturnOffset: 1,
				},
			],
			orders: [
				{
					id: "O1",
					productId: "P1",
					orderQty: 7,
					dispatchedQty: 7,
					status: "Dispatched",
				},
			],
			salesReturns: [
				{
					id: "SR1",
					productId: "P1",
					qty: 2,
					returnCondition: "Good",
				},
			],
			debitNotes: [
				{
					id: "DN1",
					productId: "P1",
					qty: 2,
					reduceStock: true,
				},
			],
			replacements: [
				{
					id: "REP1",
					defectiveProductId: "P1",
					newProductId: "P1",
					qty: 1,
					status: "Approved",
				},
			],
		});

		// rawDispatched = 7 (O1) + 1 (REP1) = 8 -> netDispatched = 8 - 5 = 3
		// returnedGood = 2 - 1 = 1; returnedToSupplier = 2 - 1 = 1
		// totalIn = 10 + 2 + 1 - 1 = 12; totalStock = 12 - 3 = 9; available = 9
		expect(stock[0].dispatched).toBe(3);
		expect(stock[0].totalStock).toBe(9);
		expect(stock[0].available).toBe(9);
	});
});

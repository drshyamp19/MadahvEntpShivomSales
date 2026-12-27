import * as XLSX from "xlsx";

function normalizeCompanyCollections(rawCompanyState) {
	if (!rawCompanyState || typeof rawCompanyState !== "object") {
		return {};
	}
	if (rawCompanyState.collections && !Array.isArray(rawCompanyState.collections)) {
		return rawCompanyState.collections;
	}
	return rawCompanyState;
}

function isOrderInactive(o) {
	if (!o) return true;
	if (o.deleted === true || o.isDeleted === true) return true;
	const st = String(o.status || "").trim().toLowerCase();
	return st === "cancelled" || st === "canceled" || st === "deleted" || st === "void";
}

function getIstDateString(date = new Date()) {
	return new Date(date.getTime() + 330 * 60 * 1000).toISOString().slice(0, 10);
}

function isCollectionValidForTotals(c) {
	if (!c || c.deleted === true || c.isDeleted === true) return false;
	const st = String(c.status || "").trim().toLowerCase();
	if (st === "cancelled" || st === "canceled" || st === "deleted" || st === "rejected") {
		return false;
	}
	if (c.mode === "Cheque") {
		return c.chequeStatus === "Cleared";
	}
	return true;
}

export function getOrderTotalAmount(o) {
	if (!o) return 0;
	if (o.totalAmt != null && !Number.isNaN(Number(o.totalAmt))) return Number(o.totalAmt);
	if (Array.isArray(o.items) && o.items.length > 0) {
		return o.items.reduce(
			(s, it) =>
				s + Number(it.totalAmt != null ? it.totalAmt : Number(it.qty || 0) * Number(it.rate || 0)),
			0,
		);
	}
	return Number(o.orderQty || 0) * Number(o.rate || 0);
}

export function getOrderDispatchedAmount(o, coCode = "MADHAV") {
	if (!o || isOrderInactive(o)) return 0;
	const isExcl = o.gstPricingMode === "exclusive";
	let rawAmt = 0;

	if (Array.isArray(o.items) && o.items.length > 0) {
		const anyItemDisp = o.items.some((it) => Number(it.dispatchedQty || 0) > 0);
		if (anyItemDisp) {
			rawAmt = o.items.reduce((sum, it) => {
				const q = Number(it.qty || 0);
				const dq = Number(it.dispatchedQty || 0);
				if (q <= 0 || dq <= 0) return sum;
				let lineTotal;
				if (it.totalAmt != null) {
					lineTotal = Number(it.totalAmt);
				} else {
					const base = q * Number(it.rate || 0);
					const gstPct = Number(it.gst != null ? it.gst : o.gst != null ? o.gst : 18);
					lineTotal = isExcl && Number(it.rate || 0) > 0 ? base * (1 + gstPct / 100) : base;
				}
				return sum + (dq / q) * lineTotal;
			}, 0);
		} else {
			const ordQty = Number(o.orderQty || 0);
			const ordDisp = Number(o.dispatchedQty || 0);
			if (ordDisp <= 0 || ordQty <= 0) return 0;
			let ordTot;
			if (o.totalAmt != null) {
				ordTot = Number(o.totalAmt);
			} else {
				const base = ordQty * Number(o.rate || 0);
				const gstPct = Number(o.gst != null ? o.gst : 18);
				ordTot = isExcl && Number(o.rate || 0) > 0 ? base * (1 + gstPct / 100) : base;
			}
			rawAmt = (ordDisp / ordQty) * ordTot;
		}
	} else {
		const base = Number(o.dispatchedQty || 0) * Number(o.rate || 0);
		const gstPct = Number(o.gst != null ? o.gst : 18);
		rawAmt = isExcl && Number(o.rate || 0) > 0 ? base * (1 + gstPct / 100) : base;
	}

	const hasCompanyGstin = coCode === "MADHAV";
	if (rawAmt > 0 && (hasCompanyGstin || String(o.gstInvoiceNo || "").startsWith("ME/"))) {
		return Math.round(rawAmt);
	}
	return Number(rawAmt.toFixed(2));
}

export function computeStockForState(st) {
	const products = ((st && st.products) || []).filter((p) => p && p.deleted !== true);
	const orders = ((st && st.orders) || []).filter((o) => !isOrderInactive(o));
	const returns = ((st && st.salesReturns) || []).filter((r) => r && r.deleted !== true);
	const replacements = ((st && st.replacements) || []).filter((r) => r && r.deleted !== true);
	const debitNotes = ((st && st.debitNotes) || []).filter((d) => d && d.deleted !== true);

	const dispatchedByProd = {};
	const bookedByProd = {};
	const goodReturnByProd = {};
	const damagedReturnByProd = {};
	const purchaseReturnByProd = {};

	const findProdId = (id, code, name) => {
		if (id && products.some((p) => p.id === id)) return id;
		const cleanCode = String(code || "").trim().toLowerCase();
		if (cleanCode) {
			const byCode = products.find((p) => p.code && String(p.code).trim().toLowerCase() === cleanCode);
			if (byCode) return byCode.id;
		}
		const target = String(name || "").trim().toLowerCase();
		if (target) {
			const byName = products.find((p) => p.name && String(p.name).trim().toLowerCase() === target);
			if (byName) return byName.id;
		}
		return undefined;
	};

	for (const o of orders) {
		if (o.isReplacementDiff) continue;
		if (Array.isArray(o.items) && o.items.length > 0) {
			const anyItemDisp = o.items.some((it) => Number(it.dispatchedQty || 0) > 0);
			const legacyFullDisp =
				!anyItemDisp &&
				Number(o.dispatchedQty || 0) >= Number(o.orderQty || 0) &&
				Number(o.orderQty || 0) > 0;
			const legacyRatio =
				!anyItemDisp && !legacyFullDisp && Number(o.orderQty || 0) > 0
					? Math.min(1, Number(o.dispatchedQty || 0) / Number(o.orderQty || 1))
					: 0;

			for (const it of o.items) {
				const pid = findProdId(it.productId, it.code, it.productName);
				if (!pid) continue;
				const q = Number(it.qty || 0);
				const dq = anyItemDisp
					? Number(it.dispatchedQty || 0)
					: legacyFullDisp
						? q
						: Math.round(q * legacyRatio);
				const pend = Math.max(0, q - dq);
				dispatchedByProd[pid] = (dispatchedByProd[pid] || 0) + dq;
				bookedByProd[pid] = (bookedByProd[pid] || 0) + pend;
			}
		} else {
			const pid = findProdId(o.productId, o.code, o.productName);
			if (pid) {
				const q = Number(o.orderQty || 0);
				const dq = Number(o.dispatchedQty || 0);
				dispatchedByProd[pid] = (dispatchedByProd[pid] || 0) + dq;
				bookedByProd[pid] = (bookedByProd[pid] || 0) + Math.max(0, q - dq);
			}
		}
	}

	for (const r of returns) {
		const pid = findProdId(r.productId, r.code, r.productName);
		if (!pid) continue;
		const q = Number(r.qty || 0);
		if (r.returnCondition === "Good") {
			goodReturnByProd[pid] = (goodReturnByProd[pid] || 0) + q;
		} else {
			damagedReturnByProd[pid] = (damagedReturnByProd[pid] || 0) + q;
		}
	}

	for (const rep of replacements) {
		const stStatus = rep.status || "Pending";
		if (stStatus !== "Approved" && stStatus !== "Sent to Company" && stStatus !== "Settled") continue;
		const q = Number(rep.qty || 0);
		if (q <= 0) continue;
		const defPid = findProdId(rep.defectiveProductId, rep.defectiveProductCode, rep.defectiveProductName);
		if (defPid) {
			damagedReturnByProd[defPid] = (damagedReturnByProd[defPid] || 0) + q;
		}
		const newPid = findProdId(rep.newProductId, rep.newProductCode, rep.newProductName) || defPid;
		if (newPid) {
			dispatchedByProd[newPid] = (dispatchedByProd[newPid] || 0) + q;
			if (stStatus === "Settled" && rep.companyReturnedStock === true) {
				goodReturnByProd[newPid] = (goodReturnByProd[newPid] || 0) + q;
			}
		}
	}

	for (const dn of debitNotes) {
		if (dn.reduceStock === false) continue;
		const pid = findProdId(dn.productId, dn.code, dn.productName);
		if (!pid) continue;
		purchaseReturnByProd[pid] = (purchaseReturnByProd[pid] || 0) + Number(dn.qty || 0);
	}

	return products.map((p) => {
		const rawGoodReturn = goodReturnByProd[p.id] || 0;
		const rawDamagedReturn = damagedReturnByProd[p.id] || 0;
		const rawPurchaseReturn = purchaseReturnByProd[p.id] || 0;
		const rawDispatched = dispatchedByProd[p.id] || 0;

		const returnedGood = Math.max(0, rawGoodReturn - Number(p.stockGoodReturnOffset || 0));
		const damagedReturned = Math.max(0, rawDamagedReturn - Number(p.stockDamagedReturnOffset || 0));
		const returnedToSupplier = Math.max(0, rawPurchaseReturn - Number(p.stockPurchaseReturnOffset || 0));
		const totalIn =
			Number(p.openingStock || 0) +
			Number(p.inwardStock || 0) +
			returnedGood -
			returnedToSupplier;
		const netDispatched = rawDispatched - Number(p.stockDispatchedOffset || 0);
		const dispatched = Math.max(0, netDispatched);
		const totalStock = totalIn - netDispatched;
		const bookedStock = bookedByProd[p.id] || 0;
		const available = totalStock - bookedStock;
		const rate = Number(p.rate || 0);
		return {
			...p,
			totalIn,
			totalStock,
			bookedStock,
			dispatched,
			returnedGood,
			damagedReturned,
			available,
			stockValue: Number((available * rate).toFixed(2)),
		};
	});
}

export function computePartiesForState(st, coCode = "MADHAV") {
	const istTodayStr = getIstDateString();
	const refDate = new Date(`${istTodayStr}T00:00:00`);
	const parties = ((st && st.parties) || []).filter((p) => p && p.deleted !== true);
	const orders = ((st && st.orders) || []).filter((o) => !isOrderInactive(o));
	const collections = ((st && st.collections) || []).filter((c) => isCollectionValidForTotals(c));
	const salesReturns = ((st && st.salesReturns) || []).filter((r) => r && r.deleted !== true);

	return parties.map((party) => {
		const pNameClean = String(party.name || "").trim().toUpperCase();
		const matchesParty = (rec) =>
			rec.partyId === party.id ||
			(rec.partyName && String(rec.partyName).trim().toUpperCase() === pNameClean);

		const partyOrders = orders.filter(matchesParty);
		const dispatchedSales = partyOrders.reduce(
			(s, o) => s + getOrderDispatchedAmount(o, coCode),
			0,
		);

		const partyCols = collections.filter(matchesParty);
		const totalPaid = partyCols
			.filter((c) => !(c.mode === "Cheque" && c.chequeStatus === "Cleared" && c.alreadyAdjustedInOutstanding))
			.reduce((s, c) => s + Number(c.amount || 0), 0);

		const partyReturns = salesReturns.filter(matchesParty);
		const totalReturns = partyReturns.reduce((s, r) => s + Number(r.totalCreditAmt || 0), 0);

		const openingBal = Number(party.openingBalance || 0);
		const rawNetBalance = Number((openingBal + dispatchedSales - totalPaid - totalReturns).toFixed(2));
		const netBalance = Math.abs(rawNetBalance) < 0.01 ? 0 : rawNetBalance;
		const creditLimit = Number(party.creditLimit || 0);

		let lastDateStr = party.lastPaymentDate || "";
		for (const c of partyCols) {
			if (c.date && c.date > lastDateStr) lastDateStr = c.date;
		}
		if (!lastDateStr) {
			for (const o of partyOrders) {
				if (o.date && o.date > lastDateStr) lastDateStr = o.date;
			}
		}

		let oldestUnpaidDateStr = "";
		if (netBalance > 0) {
			let remainingCredits = totalPaid + totalReturns;
			if (openingBal > 0) {
				if (remainingCredits >= openingBal) {
					remainingCredits -= openingBal;
				} else {
					remainingCredits = 0;
					oldestUnpaidDateStr = party.lastPaymentDate || "";
				}
			}
			if (!oldestUnpaidDateStr) {
				const dispatchedOrdersChrono = partyOrders
					.map((o) => ({ date: o.date || "", dispAmt: getOrderDispatchedAmount(o, coCode) }))
					.filter((x) => x.dispAmt > 0)
					.sort((a, b) => (a.date > b.date ? 1 : a.date < b.date ? -1 : 0));
				for (const ordEntry of dispatchedOrdersChrono) {
					if (remainingCredits >= ordEntry.dispAmt - 0.01) {
						remainingCredits -= ordEntry.dispAmt;
					} else {
						oldestUnpaidDateStr = ordEntry.date;
						break;
					}
				}
			}
		}

		const agingDateStr = String(oldestUnpaidDateStr || lastDateStr || "").slice(0, 10);
		let pendingDays = 0;
		if (netBalance > 0 && agingDateStr) {
			const d1 = new Date(`${agingDateStr}T00:00:00`);
			if (!Number.isNaN(d1.getTime())) {
				pendingDays = Math.max(0, Math.floor((refDate.getTime() - d1.getTime()) / 86400000));
			}
		}

		let category = "Settled";
		if (netBalance <= 0) category = "Settled";
		else if (creditLimit > 0 && netBalance > creditLimit) category = "Over Credit Limit";
		else if (pendingDays >= 60 || netBalance >= 20000) category = "Red Alert";
		else if (pendingDays >= 30 || netBalance >= 10000) category = "Yellow Alert";
		else category = "Green / Active";

		return {
			...party,
			dispatchedSales,
			totalPaid,
			totalReturns,
			netBalance,
			pendingDays,
			category,
		};
	});
}

function makeSheet(rows, emptyMessage = "No records available for this section.") {
	if (!rows || rows.length === 0) {
		return XLSX.utils.aoa_to_sheet([[emptyMessage]]);
	}
	const ws = XLSX.utils.json_to_sheet(rows);
	const headers = Object.keys(rows[0]);
	ws["!cols"] = headers.map((h) => {
		let maxLen = h.length;
		for (let i = 0; i < Math.min(rows.length, 200); i++) {
			const val = rows[i][h];
			const len = val == null ? 0 : String(val).length;
			if (len > maxLen) maxLen = len;
		}
		return { wch: Math.min(48, Math.max(12, maxLen + 3)) };
	});
	const ref = ws["!ref"];
	if (ref) ws["!autofilter"] = { ref };
	return ws;
}

export function buildBackupWorkbook(backupPayload) {
	const todayStr = getIstDateString();
	const companiesObj = (backupPayload && backupPayload.companies) || {};
	const coCodes = ["MADHAV", "SHIVOM"].filter((c) => Boolean(companiesObj[c]));

	const summaryRows = [];
	const partyRows = [];
	const stockRows = [];
	const orderRows = [];
	const collectionRows = [];
	const salesReturnRows = [];
	const purchaseRows = [];
	const expenseRows = [];
	const supplierRows = [];
	const supPayRows = [];
	const debitNoteRows = [];
	const contraRows = [];
	const trashRows = [];
	const flatAllInOneRows = [];

	let partiesWithDuesCount = 0;
	let totalNetDues = 0;
	let totalStockUnits = 0;
	let totalStockValue = 0;
	let totalGrossSales = 0;
	let totalDispatchedSales = 0;
	let totalCollections = 0;
	let totalSalesReturns = 0;
	let totalPurchases = 0;
	let totalExpenses = 0;

	for (const coCode of coCodes) {
		const coState = normalizeCompanyCollections(companiesObj[coCode]);
		const computedParties = computePartiesForState(coState, coCode);
		const computedStock = computeStockForState(coState);

		for (const p of computedParties) {
			const bal = Number(p.netBalance || 0);
			if (bal > 0.01) {
				partiesWithDuesCount++;
				totalNetDues += bal;
			}
			partyRows.push({
				Company: coCode,
				"Party Name": p.name || "",
				Mobile: p.mobile || "",
				Area: p.area || "",
				GSTIN: p.gstin || "",
				"Opening Balance (₹)": Number(Number(p.openingBalance || 0).toFixed(2)),
				"Dispatched Sales (₹)": Number(Number(p.dispatchedSales || 0).toFixed(2)),
				"Total Paid (₹)": Number(Number(p.totalPaid || 0).toFixed(2)),
				"Sales Returns (₹)": Number(Number(p.totalReturns || 0).toFixed(2)),
				"Net Outstanding (₹)": Number(bal.toFixed(2)),
				"Pending Days": Number(p.pendingDays || 0),
				Category: p.category || "Settled",
			});
			flatAllInOneRows.push({
				Company: coCode,
				Record_Type: "PARTY",
				Date: p.lastPaymentDate || todayStr,
				Ref_Bill_Receipt_Code: p.id || "",
				Party_Name: p.name || "",
				Mobile: p.mobile || "",
				Area: p.area || "",
				Product_Name: "",
				Qty_or_Avail_Stock: "",
				Rate: "",
				Order_Bill_Amt: Number(Number(p.dispatchedSales || 0).toFixed(2)),
				Collection_Paid_Amt: Number(Number(p.totalPaid || 0).toFixed(2)),
				Outstanding_Due: Number(bal.toFixed(2)),
				Mode_or_Account: "",
				Salesperson_Staff: "",
				Status: p.category || "Settled",
				Remark_Details: `Opening: ₹${Number(p.openingBalance || 0)} | Pending Days: ${p.pendingDays || 0}`,
			});
		}

		for (const p of computedStock) {
			totalStockUnits += Number(p.available || 0);
			totalStockValue += Number(p.stockValue || 0);
			const st =
				p.available <= 0
					? "Out of Stock"
					: p.available <= (p.lowStockLimit || 3)
						? "Low Stock"
						: "In Stock";
			stockRows.push({
				Company: coCode,
				"Product Code": p.code || "",
				"Product Name": p.name || "",
				Category: p.category || "",
				HSN: p.hsn || "85166000",
				"GST %": Number(p.gst != null ? p.gst : 18),
				"Rate (₹)": Number(Number(p.rate || 0).toFixed(2)),
				"Opening Stock": Number(p.openingStock || 0),
				"Inward Stock": Number(p.inwardStock || 0),
				"Returned Good": Number(p.returnedGood || 0),
				Dispatched: Number(p.dispatched || 0),
				"Damaged Returns": Number(p.damagedReturned || 0),
				"Warehouse Physical": Number(p.totalStock || 0),
				"Pending Booked": Number(p.bookedStock || 0),
				"Net Available": Number(p.available || 0),
				"Available Stock Value (₹)": Number(Number(p.stockValue || 0).toFixed(2)),
				"Stock Status": st,
			});
			flatAllInOneRows.push({
				Company: coCode,
				Record_Type: "STOCK",
				Date: todayStr,
				Ref_Bill_Receipt_Code: p.code || p.id || "",
				Party_Name: "",
				Mobile: "",
				Area: "",
				Product_Name: p.name || "",
				Qty_or_Avail_Stock: Number(p.available || 0),
				Rate: Number(Number(p.rate || 0).toFixed(2)),
				Order_Bill_Amt: 0,
				Collection_Paid_Amt: 0,
				Outstanding_Due: "",
				Mode_or_Account: "",
				Salesperson_Staff: "",
				Status: st,
				Remark_Details: `Physical: ${p.totalStock} | Booked: ${p.bookedStock} | Available: ${p.available}`,
			});
		}

		for (const o of coState.orders || []) {
			if (isOrderInactive(o)) {
				trashRows.push({
					Company: coCode,
					"Source Collection": "orders",
					"Original ID": o.id || "",
					"Date / Deleted At": o.deletedAt || o.date || "",
					"Ref / Bill No": o.memoNo || `#${o.orderNo || ""}`,
					"Party / Name": o.partyName || "",
					"Amount (₹)": Number(getOrderTotalAmount(o).toFixed(2)),
					Status: o.status || "Cancelled/Deleted",
					"Deleted By": o.deletedBy || "-",
					Details: o.productName || "",
				});
				continue;
			}
			const hasItems = Array.isArray(o.items) && o.items.length > 0;
			const qty = hasItems
				? o.items.reduce((s, it) => s + Number(it.qty || 0), 0)
				: Number(o.orderQty || 0);
			const anyItemDisp = hasItems && o.items.some((it) => Number(it.dispatchedQty || 0) > 0);
			const disp = hasItems
				? anyItemDisp
					? o.items.reduce((s, it) => s + Number(it.dispatchedQty || 0), 0)
					: Number(o.dispatchedQty || 0)
				: Number(o.dispatchedQty || 0);
			const pending = Math.max(0, qty - disp);
			const amt = getOrderTotalAmount(o);
			const dispAmt = getOrderDispatchedAmount(o, coCode);
			if (!o.isReplacementDiff) {
				totalGrossSales += amt;
				totalDispatchedSales += dispAmt;
			}

			const st = disp === 0 ? "Pending Dispatch" : pending > 0 ? "Partial Dispatch" : "Dispatched";
			orderRows.push({
				Company: coCode,
				Date: o.date || "",
				"Memo / Order No": o.memoNo || `#${o.orderNo || ""}`,
				"GST Invoice No": o.gstInvoiceNo || "-",
				"Delivery Challan": o.dcNo || "-",
				"Party Name": o.partyName || "",
				"Product Description": o.productName || "",
				"Total Qty": qty,
				"Dispatched Qty": disp,
				"Pending Qty": pending,
				"Pricing Mode": o.gstPricingMode || "inclusive",
				"Total Amount (₹)": Number(amt.toFixed(2)),
				"Dispatched Value (₹)": Number(dispAmt.toFixed(2)),
				Salesperson: o.salespersonName || "",
				"Dispatch Status": st,
			});
			flatAllInOneRows.push({
				Company: coCode,
				Record_Type: "ORDER",
				Date: o.date || "",
				Ref_Bill_Receipt_Code: o.memoNo || `#${o.orderNo || ""}`,
				Party_Name: o.partyName || "",
				Mobile: "",
				Area: "",
				Product_Name: o.productName || "",
				Qty_or_Avail_Stock: qty,
				Rate: Number(Number(o.rate || 0).toFixed(2)),
				Order_Bill_Amt: Number(amt.toFixed(2)),
				Collection_Paid_Amt: 0,
				Outstanding_Due: "",
				Mode_or_Account: "Order / Credit Billing",
				Salesperson_Staff: o.salespersonName || "",
				Status: st,
				Remark_Details: pending > 0 ? `Pending Qty: ${pending}` : "Fully Dispatched",
			});
		}

		for (const c of coState.collections || []) {
			const colAmt = Number(c.amount || 0);
			const isValid = isCollectionValidForTotals(c);
			if (isValid) {
				totalCollections += colAmt;
			}
			const defaultAcc = coCode === "SHIVOM" ? "ROSHAN" : "IOB";
			const st = c.mode === "Cheque" ? c.chequeStatus || "Pending" : c.status || "Received";
			collectionRows.push({
				Company: coCode,
				Date: c.date || "",
				"Receipt No": c.receiptNo || "",
				"Party Name": c.partyName || "",
				"Amount (₹)": Number(colAmt.toFixed(2)),
				"Payment Mode": c.mode || "Cash",
				"Account / Bank": c.depositAccount || (c.mode === "Cash" ? "Cash" : defaultAcc),
				"Cheque No": c.chequeNo || "-",
				"Cheque Bank": c.chequeBank || "-",
				"Cheque Date": c.chequeDate || "-",
				"Cheque / Receipt Status": st,
				"Counted In Ledger": isValid ? "Yes" : "No (Pending/Bounced/Cancelled)",
				"Collected By": c.salespersonName || "",
				"Bank Ref / Note": c.bankRef || "",
			});
		}

		for (const r of coState.salesReturns || []) {
			if (r.deleted === true) continue;
			const crAmt = Number(r.totalCreditAmt || 0);
			totalSalesReturns += crAmt;
			salesReturnRows.push({
				Company: coCode,
				Date: r.date || "",
				"Credit Note No": r.cnNo || r.id || "",
				"Party Name": r.partyName || "",
				"Product Name": r.productName || "",
				Qty: Number(r.qty || 0),
				Condition: r.returnCondition || "Good",
				"Credit Amount (₹)": Number(crAmt.toFixed(2)),
				Reason: r.reason || "",
			});
		}

		for (const b of coState.purchaseBills || []) {
			if (b.deleted === true) continue;
			const bAmt = Number(b.totalAmt || 0);
			totalPurchases += bAmt;
			purchaseRows.push({
				Company: coCode,
				"Bill Date": b.date || "",
				"Bill / Inv No": b.billNo || "",
				"Supplier Name": b.supplierName || "",
				"Supplier GSTIN": b.supplierGstin || "",
				"Product / Note": b.productName || b.note || "",
				Quantity: Number(b.qty || 0),
				"Taxable Value (₹)": Number(Number(b.taxableAmt || 0).toFixed(2)),
				"GST %": Number(b.gstPct || 18),
				"Total Bill Amt (₹)": Number(bAmt.toFixed(2)),
			});
		}

		for (const x of coState.expenses || []) {
			if (x.deleted === true) continue;
			const xAmt = Number(x.amount || 0);
			const xStatus = x.status || "Paid";
			if (
				xStatus !== "Pending" &&
				xStatus !== "Rejected" &&
				xStatus !== "Cancelled" &&
				xStatus !== "Salary Advance" &&
				x.category !== "Staff Salary / Advance"
			) {
				totalExpenses += xAmt;
			}
			expenseRows.push({
				Company: coCode,
				Date: x.date || "",
				"Expense ID": x.id || "",
				Category: x.category || "Other",
				"Payment Mode": x.mode || "Cash",
				Status: xStatus,
				"Amount (₹)": Number(xAmt.toFixed(2)),
				"Logged By": x.staff || "Owner",
				"Note / Remarks": x.note || "",
			});
		}

		for (const k of coState.pettyCashKmLogs || []) {
			if (!k || k.deleted === true || k.entryType === "advance") continue;
			if (k.status === "Paid" || !k.status) {
				const kmAmt = Number(k.netPaid ?? k.amount ?? 0);
				if (kmAmt > 0) totalExpenses += kmAmt;
			}
		}

		for (const s of coState.suppliers || []) {
			supplierRows.push({
				Company: coCode,
				"Supplier Name": s.name || "",
				Mobile: s.mobile || "",
				GSTIN: s.gstin || "",
				"Opening Payable (₹)": Number(Number(s.openingBalance || 0).toFixed(2)),
				Address: s.address || "",
			});
		}

		for (const p of coState.supplierPayments || []) {
			supPayRows.push({
				Company: coCode,
				Date: p.date || "",
				"Supplier Name": p.supplierName || "",
				Mode: p.mode || "",
				"Bank Account": p.bankAccount || "",
				"Ref No": p.refNo || "",
				"Amount (₹)": Number(Number(p.amount || 0).toFixed(2)),
				"Recorded By": p.recordedBy || "",
			});
		}

		for (const d of coState.debitNotes || []) {
			debitNoteRows.push({
				Company: coCode,
				Date: d.date || "",
				"DN No": d.dnNo || "",
				"Supplier Name": d.supplierName || "",
				"Orig Bill No": d.billNo || "",
				Product: d.productName || "",
				Qty: Number(d.qty || 0),
				"Total (₹)": Number(Number(d.totalAmt || 0).toFixed(2)),
				Reason: d.reason || "",
			});
		}

		for (const ct of coState.contraEntries || []) {
			contraRows.push({
				Company: coCode,
				Date: ct.date || "",
				"From Account": ct.fromAccount || "",
				"To Account": ct.toAccount || "",
				"Amount (₹)": Number(Number(ct.amount || 0).toFixed(2)),
				"Ref No": ct.refNo || "",
				Notes: ct.notes || "",
			});
		}

		for (const t of coState.trash || []) {
			const orig = t.data || t.item || t.record || t;
			trashRows.push({
				Company: coCode,
				"Source Collection": t.originalCollection || t.collection || t.sourceCollection || "-",
				"Original ID": t.originalId || orig.id || t.id || "",
				"Date / Deleted At": t.deletedAt || orig.date || "",
				"Ref / Bill No": orig.memoNo || orig.billNo || orig.receiptNo || orig.dnNo || "-",
				"Party / Name": orig.partyName || orig.supplierName || orig.name || "-",
				"Amount (₹)": Number(
					Number(orig.totalAmt || orig.amount || getOrderTotalAmount(orig) || 0).toFixed(2),
				),
				Status: "Trashed (Excluded from Totals)",
				"Deleted By": t.deletedBy || "-",
				Details: orig.productName || orig.note || "",
			});
		}
	}

	summaryRows.push(
		{ "Metric / Report Parameter": "Export Scope", Value: coCodes.join(" + ") || "NONE" },
		{ "Metric / Report Parameter": "Generated Date", Value: todayStr },
		{ "Metric / Report Parameter": "Total Registered Parties (Active)", Value: partyRows.length },
		{ "Metric / Report Parameter": "Parties With Pending Dues", Value: partiesWithDuesCount },
		{
			"Metric / Report Parameter": "Total Outstanding Dues Receivable (₹)",
			Value: Number(totalNetDues.toFixed(2)),
		},
		{ "Metric / Report Parameter": "Total Net Available Stock (Units)", Value: totalStockUnits },
		{
			"Metric / Report Parameter": "Total Available Stock Value (₹)",
			Value: Number(totalStockValue.toFixed(2)),
		},
		{
			"Metric / Report Parameter": "Total Active Sales Booked (₹)",
			Value: Number(totalGrossSales.toFixed(2)),
		},
		{
			"Metric / Report Parameter": "Total Active Sales Dispatched (₹)",
			Value: Number(totalDispatchedSales.toFixed(2)),
		},
		{
			"Metric / Report Parameter": "Total Valid Payments Collected (₹)",
			Value: Number(totalCollections.toFixed(2)),
		},
		{
			"Metric / Report Parameter": "Total Sales Returns / Credit Notes (₹)",
			Value: Number(totalSalesReturns.toFixed(2)),
		},
		{
			"Metric / Report Parameter": "Total Purchases / ITC Recorded (₹)",
			Value: Number(totalPurchases.toFixed(2)),
		},
		{
			"Metric / Report Parameter": "Total Business Expenses (₹)",
			Value: Number(totalExpenses.toFixed(2)),
		},
		{
			"Metric / Report Parameter": "Net Operational Cashflow (Collections - Expenses) (₹)",
			Value: Number((totalCollections - totalExpenses).toFixed(2)),
		},
		{
			"Metric / Report Parameter": "Deleted / Trashed Records (Excluded from Totals)",
			Value: trashRows.length,
		},
	);

	const wb = XLSX.utils.book_new();
	XLSX.utils.book_append_sheet(wb, makeSheet(summaryRows), "Executive_Summary");
	XLSX.utils.book_append_sheet(wb, makeSheet(partyRows), "Parties_Due");
	XLSX.utils.book_append_sheet(wb, makeSheet(stockRows), "Stock_Inventory");
	XLSX.utils.book_append_sheet(wb, makeSheet(orderRows), "Sales_Invoices");
	XLSX.utils.book_append_sheet(wb, makeSheet(collectionRows), "Collections");
	XLSX.utils.book_append_sheet(wb, makeSheet(salesReturnRows), "Sales_Returns");
	XLSX.utils.book_append_sheet(wb, makeSheet(purchaseRows), "Purchases_ITC");
	XLSX.utils.book_append_sheet(wb, makeSheet(expenseRows), "Daily_Expenses");
	XLSX.utils.book_append_sheet(wb, makeSheet(supplierRows), "Suppliers");
	XLSX.utils.book_append_sheet(wb, makeSheet(supPayRows), "Supplier_Payments");
	XLSX.utils.book_append_sheet(wb, makeSheet(debitNoteRows), "Debit_Notes");
	XLSX.utils.book_append_sheet(wb, makeSheet(contraRows), "Contra_Entries");
	XLSX.utils.book_append_sheet(wb, makeSheet(trashRows), "Trash_Deleted");
	XLSX.utils.book_append_sheet(wb, makeSheet(flatAllInOneRows), "All_In_One_Master");

	return XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
}

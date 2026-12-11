import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vite-plus/test";
import { buildSmsMessage, isWithinQuietHoursIst, normalizeIndianMobile } from "../src/sms.ts";

const MADHAV_ORIGIN = "https://madhav.drshyam.online";

async function loginAs(identifier: string, password: string, mode: "unified" | "owner" | "staff" = "unified") {
	const res = await SELF.fetch(`${MADHAV_ORIGIN}/api/auth/login`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ identifier, password, mode }),
	});
	return (await res.json()) as { ok: boolean; token?: string };
}

describe("Free SMS Gateway (Own Queue + APK Bridge)", () => {
	it("normalizes Indian mobile numbers and detects IST quiet hours", () => {
		expect(normalizeIndianMobile("9309543825")).toBe("9309543825");
		expect(normalizeIndianMobile("+91 93723-76310")).toBe("9372376310");
		expect(normalizeIndianMobile("09822112233")).toBe("9822112233");
		expect(normalizeIndianMobile("12345")).toBeNull();

		// 08:00 AM IST = 02:30 UTC -> NOT quiet
		expect(isWithinQuietHoursIst(Date.UTC(2026, 11, 11, 2, 30, 0))).toBe(false);
		// 10:00 PM IST = 16:30 UTC -> quiet
		expect(isWithinQuietHoursIst(Date.UTC(2026, 11, 11, 16, 30, 0))).toBe(true);
		// 07:30 AM IST = 02:00 UTC -> quiet
		expect(isWithinQuietHoursIst(Date.UTC(2026, 11, 11, 2, 0, 0))).toBe(true);
	});

	it("formats all 10 SMS types under 160 chars with Firm, Party, and Outstanding", () => {
		const events = [
			{ eventType: "order_confirm", memoNo: "OB-205", amount: 12500, qty: 10 },
			{ eventType: "payment_cash", receiptNo: "RCP-105", amount: 25000, balance: 15000 },
			{ eventType: "payment_bank", receiptNo: "RCP-106", amount: 25000, balance: 15000 },
			{ eventType: "payment_cheque", chequeNo: "045129", amount: 50000 },
			{ eventType: "order_dispatch", memoNo: "OB-205", qty: 10, date: "11-12-2026" },
			{ eventType: "cheque_cleared", chequeNo: "045129", amount: 50000, balance: 10000 },
			{ eventType: "cheque_bounced", chequeNo: "045129", amount: 50000 },
			{ eventType: "return_pickup", amount: 3500, staffName: "Rahul" },
			{ eventType: "sales_return", amount: 3500, balance: 41500 },
			{ eventType: "due_reminder", amount: 45000 },
		] as const;

		for (const evt of events) {
			const res = buildSmsMessage({
				company: "MADHAV",
				partyName: "Very Long Wholesale Party Name Enterprises Nagpur Private Limited",
				...evt,
			});
			expect(res.message.length).toBeLessThanOrEqual(160);
			expect(res.segments).toBe(1);
			expect(res.message.startsWith("Madhav Enterprises: Dear ")).toBe(true);
			expect(res.message).not.toContain("Current Bal:");
		}

		const shivomAdvance = buildSmsMessage({
			company: "SHIVOM",
			eventType: "payment_cash",
			partyName: "Shree Ganesh Traders",
			receiptNo: "RCP-109",
			amount: 5000,
			balance: -2000,
		});
		expect(shivomAdvance.message.startsWith("Shivom Sales: Dear Shree Ganesh Traders,")).toBe(true);
		expect(shivomAdvance.message).toContain("Advance: Rs.2000");
	});

	it("enforces Owner-only config and processes enqueue -> claim -> report lifecycle", async () => {
		const owner = await loginAs("9309543825", "9850", "unified");
		expect(owner.ok).toBe(true);

		// Disable quiet hours for deterministic test regardless of clock
		const cfgRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/sms/config?co=MADHAV`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${owner.token}`,
			},
			body: JSON.stringify({ enabled: true, quietHoursEnabled: false, dailyLimit: 100 }),
		});
		expect(cfgRes.status).toBe(200);

		// Enqueue an SMS
		const enqRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/sms/enqueue?co=MADHAV`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${owner.token}`,
			},
			body: JSON.stringify({
				eventType: "order_confirm",
				partyName: "Shree Ganesh Traders",
				mobile: "9822112233",
				memoNo: "OB-301",
				amount: 15000,
				qty: 12,
			}),
		});
		const enqData = (await enqRes.json()) as { ok: boolean; id?: string; status?: string };
		expect(enqData.ok).toBe(true);
		expect(enqData.status).toBe("pending");

		// Gateway claims pending SMS
		const claimRes = await SELF.fetch(
			`${MADHAV_ORIGIN}/api/sms/gateway/pending?co=MADHAV&phone=9309543825`,
			{ headers: { Authorization: `Bearer ${owner.token}` } },
		);
		const claimData = (await claimRes.json()) as { ok: boolean; items: Array<{ id: string }> };
		expect(claimData.ok).toBe(true);
		expect(claimData.items.some((x) => x.id === enqData.id)).toBe(true);

		// Report network error first -> should NOT count against daily limit
		const netErrRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/sms/gateway/report?co=MADHAV`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${owner.token}`,
			},
			body: JSON.stringify({
				id: enqData.id,
				company: "MADHAV",
				ok: false,
				gatewayPhone: "9309543825",
				isNetworkError: true,
				error: "No mobile network",
			}),
		});
		const netErrData = (await netErrRes.json()) as { ok: boolean; daily: { sentCount: number } };
		expect(netErrData.ok).toBe(true);
		expect(netErrData.daily.sentCount).toBe(0);

		// Report success -> increments daily sentCount
		const okRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/sms/gateway/report?co=MADHAV`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${owner.token}`,
			},
			body: JSON.stringify({
				id: enqData.id,
				company: "MADHAV",
				ok: true,
				gatewayPhone: "9309543825",
			}),
		});
		const okData = (await okRes.json()) as { ok: boolean; daily: { sentCount: number } };
		expect(okData.ok).toBe(true);
		expect(okData.daily.sentCount).toBe(1);
	});
});

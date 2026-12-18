import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vite-plus/test";

const MADHAV_ORIGIN = "https://madhav-enterprises.mserp.workers.dev";
const SHIVOM_ORIGIN = "https://shivom-sales.mserp.workers.dev";

async function loginAs(
	identifier: string,
	password: string,
	mode: "unified" | "owner" | "staff" = "unified",
) {
	const res = await SELF.fetch(
		`${MADHAV_ORIGIN}/api/auth/login`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ identifier, password, mode }),
		},
	);
	const data = (await res.json()) as {
		ok: boolean;
		token?: string;
		user?: { id: string; name: string; role: string; isAdmin: boolean; allowCash: boolean };
		error?: string;
	};
	return { res, data };
}

describe("Madhav & Shivom Cloudflare-Only ERP", () => {
	it("serves brand-specific HTML meta and manifests for MADHAV and SHIVOM", async () => {
		const madhavHealth = (await (
			await SELF.fetch(`${MADHAV_ORIGIN}/api/health`)
		).json()) as { ok: boolean; brand: string };
		expect(madhavHealth.brand).toBe("MADHAV");

		const madhavHtmlRes = await SELF.fetch(`${MADHAV_ORIGIN}/`);
		expect(madhavHtmlRes.status).toBe(200);
		const madhavHtml = await madhavHtmlRes.text();
		expect(madhavHtml).toContain("<title>MADHAV ENTERPRISES - Cloud ERP Portal</title>");
		expect(madhavHtml).toContain("/madhav-logo.png");
		expect(madhavHtml).toContain('id="installAppModal"');
		expect(madhavHtml).toContain("/MadhavShivomERP.apk");
		expect(madhavHtml).not.toContain("firebase-app-compat");

		const swApkBypass = await SELF.fetch(`${MADHAV_ORIGIN}/sw.js`);
		expect(await swApkBypass.text()).toContain(".apk");

		const shivomViewRes = await SELF.fetch(
			`${MADHAV_ORIGIN}/?view=invoice&id=ORD_106_P004&co=SHIVOM`,
		);
		expect(shivomViewRes.status).toBe(200);
		const shivomHtml = await shivomViewRes.text();
		expect(shivomHtml).toContain("<title>SHIVOM SALES &amp; SERVICES - Cloud ERP Portal</title>");
		expect(shivomHtml).toContain("/shivom-logo-cropped.png");

		const shivomManifestRes = await SELF.fetch(`${SHIVOM_ORIGIN}/manifest.json`);
		expect(shivomManifestRes.status).toBe(200);
		const shivomManifest = (await shivomManifestRes.json()) as {
			short_name: string;
			theme_color: string;
		};
		expect(shivomManifest.short_name).toBe("Shivom ERP");
		expect(shivomManifest.theme_color).toBe("#0f766e");

		const swRes = await SELF.fetch(`${MADHAV_ORIGIN}/sw.js`);
		expect(swRes.status).toBe(200);
		const swText = await swRes.text();
		expect(swText).toContain("/api/");
		expect(swText).not.toContain("firestore");

		const apkRes = await SELF.fetch(`${MADHAV_ORIGIN}/MadhavShivomERP.apk`, { method: "HEAD" });
		expect(apkRes.status).toBe(200);
		expect(apkRes.headers.get("Content-Type")).toBe("application/vnd.android.package-archive");
		expect(apkRes.headers.get("Content-Disposition")).toContain("MadhavShivomERP.apk");

		const customMadhavHtmlRes = await SELF.fetch("https://madhav.drshyam.online/");
		expect(customMadhavHtmlRes.status).toBe(200);
		const customMadhavHtml = await customMadhavHtmlRes.text();
		expect(customMadhavHtml).toContain("<title>MADHAV ENTERPRISES - Cloud ERP Portal</title>");
		expect(customMadhavHtml).toContain("https://madhav.drshyam.online");
		expect(customMadhavHtml).toContain("https://shivom.drshyam.online");

		const customShivomManifestRes = await SELF.fetch("https://shivom.drshyam.online/manifest.json");
		expect(customShivomManifestRes.status).toBe(200);
		const customShivomManifest = (await customShivomManifestRes.json()) as { short_name: string };
		expect(customShivomManifest.short_name).toBe("Shivom ERP");
	});

	it("enforces authentication and role permissions on API routes", async () => {
		const unauthRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/state?co=MADHAV`);
		expect(unauthRes.status).toBe(401);

		const badLogin = await loginAs("9309543825", "wrong-pin", "unified");
		expect(badLogin.res.status).toBe(401);
		expect(badLogin.data.ok).toBe(false);

		// Legacy non-designated admin identifiers must be rejected
		for (const disallowedId of ["admin", "owner", "shyam", "7499477581", "dr.shyamp19@gmail.com"]) {
			const rejectedUnified = await loginAs(disallowedId, "9850", "unified");
			expect(rejectedUnified.res.status).toBe(401);
			expect(rejectedUnified.data.ok).toBe(false);

			const rejectedOwner = await loginAs(disallowedId, "9850", "owner");
			expect(rejectedOwner.res.status).toBe(401);
			expect(rejectedOwner.data.ok).toBe(false);
		}

		const ownerEmailLogin = await loginAs("madhaventerprises.care@gmail.com", "9850", "unified");
		expect(ownerEmailLogin.res.status).toBe(200);
		expect(ownerEmailLogin.data.ok).toBe(true);
		expect(ownerEmailLogin.data.user?.isAdmin).toBe(true);

		const ownerLogin = await loginAs("9309543825", "9850", "unified");
		expect(ownerLogin.res.status).toBe(200);
		expect(ownerLogin.data.ok).toBe(true);
		expect(ownerLogin.data.user?.name).toBe("SHYAM PIMPLKAR");
		expect(ownerLogin.data.user?.isAdmin).toBe(true);
		expect(ownerLogin.data.token).toBeTruthy();

		// Roshan Thakre (separate Owner account) authenticates with 9372376310 / Swami@1993
		const roshanBadPin = await loginAs("9372376310", "9850", "unified");
		expect(roshanBadPin.res.status).toBe(401);
		const shyamWrongPass = await loginAs("9309543825", "Swami@1993", "unified");
		expect(shyamWrongPass.res.status).toBe(401);

		const roshanLogin = await loginAs("9372376310", "Swami@1993", "unified");
		expect(roshanLogin.res.status).toBe(200);
		expect(roshanLogin.data.ok).toBe(true);
		expect(roshanLogin.data.user?.name).toBe("ROSHAN THAKRE");
		expect(roshanLogin.data.user?.role).toBe("Owner");
		expect(roshanLogin.data.user?.isAdmin).toBe(true);
		expect(roshanLogin.data.user?.allowCash).toBe(true);

		const roshanOwnerMode = await loginAs("roshan", "Swami@1993", "owner");
		expect(roshanOwnerMode.res.status).toBe(200);
		expect(roshanOwnerMode.data.user?.name).toBe("ROSHAN THAKRE");
		expect(roshanOwnerMode.data.user?.isAdmin).toBe(true);

		// Prashik Hajare (Manager) must only resolve via 7499477581 or "prashik", never 9588406934 or "hajare"
		for (const badPrashikId of ["9588406934", "hajare", "prashik hajare"]) {
			const res = await loginAs(badPrashikId, "0000", "unified");
			expect(res.res.status).toBe(401);
			expect(res.data.error).toBe("Invalid Username or Password.");
		}
		const prashikMobileProbe = await loginAs("7499477581", "0000", "unified");
		expect(prashikMobileProbe.res.status).toBe(401);
		expect(prashikMobileProbe.data.error).toContain("PRASHIK HAJARE");
		const prashikAliasProbe = await loginAs("prashik", "0000", "unified");
		expect(prashikAliasProbe.res.status).toBe(401);
		expect(prashikAliasProbe.data.error).toContain("PRASHIK HAJARE");

		// Owner creates a restricted salesperson and verifies server-side cash restriction + admin-only routes
		const addStaffRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/records/salespersons?co=SHIVOM`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${ownerLogin.data.token}`,
				},
				body: JSON.stringify({
					id: "SP_TEST_RESTRICTED",
					name: "TEST FIELD STAFF",
					mobile: "9999988888",
					role: "Salesperson",
					area: "Nagpur",
					allowCash: false,
					pin: "4321",
					active: true,
				}),
			},
		);
		expect(addStaffRes.status).toBe(200);

		const staffLogin = await loginAs("9999988888", "4321", "staff");
		expect(staffLogin.res.status).toBe(200);
		expect(staffLogin.data.user?.isAdmin).toBe(false);
		expect(staffLogin.data.user?.allowCash).toBe(false);

		// Restricted staff cannot record Cash collections
		const cashRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/records/collections?co=SHIVOM`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${staffLogin.data.token}`,
			},
			body: JSON.stringify({
				id: "COL_TEST_DENIED",
				mode: "Cash",
				amount: 500,
				partyName: "TEST",
			}),
		});
		expect(cashRes.status).toBe(403);

		// Server-side positive amount validation rejects 0 or negative amounts
		const invalidAmountRes = await SELF.fetch(
			`${MADHAV_ORIGIN}/api/records/collections?co=SHIVOM`,
			{
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${ownerLogin.data.token}`,
				},
				body: JSON.stringify({
					id: "COL_TEST_ZERO",
					mode: "UPI",
					amount: 0,
					partyName: "TEST",
				}),
			},
		);
		expect(invalidAmountRes.status).toBe(400);

		// Non-admin staff cannot clear data
		const clearRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/clear?co=SHIVOM`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${staffLogin.data.token}`,
				},
				body: JSON.stringify({ scope: "transactions" }),
			},
		);
		expect(clearRes.status).toBe(403);

		// Non-admin staff cannot self-approve expenses
		const expRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/records/expenses?co=SHIVOM`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${staffLogin.data.token}`,
			},
			body: JSON.stringify({
				id: "EXP_SELF_APPROVE_TEST",
				amount: 250,
				category: "Fuel",
				status: "Approved",
			}),
		});
		expect(expRes.status).toBe(200);
		const expJson = (await expRes.json()) as { ok: boolean; item: { status: string } };
		expect(expJson.item.status).toBe("Pending");

		// Salesperson can submit returnRequests, but server forces status to Pending
		const rrStaffRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/records/returnRequests?co=SHIVOM`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${staffLogin.data.token}`,
			},
			body: JSON.stringify({
				id: "RR_SELF_APPROVE_TEST",
				partyName: "Test Dealer",
				productName: "Test Mixer",
				qty: 2,
				rate: 1500,
				returnCondition: "Good",
				reason: "Customer exchange",
				status: "Approved",
			}),
		});
		expect(rrStaffRes.status).toBe(200);
		const rrStaffJson = (await rrStaffRes.json()) as { ok: boolean; item: { status: string } };
		expect(rrStaffJson.item.status).toBe("Pending");

		// Salesperson cannot post bankDeposits or salesReturns
		const bankDepRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/records/bankDeposits?co=SHIVOM`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${staffLogin.data.token}`,
			},
			body: JSON.stringify({ id: "DEP_TEST_DENIED", amount: 1000 }),
		});
		expect(bankDepRes.status).toBe(403);

		// Non-admin staff cannot delete another user's chat message
		const ownerChatRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/records/chatMessages?co=SHIVOM`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${ownerLogin.data.token}`,
			},
			body: JSON.stringify({
				id: "MSG_OWNER_PROTECTED",
				channel: "SHIVOM",
				text: "Owner announcement",
			}),
		});
		expect(ownerChatRes.status).toBe(200);

		const delOtherChatRes = await SELF.fetch(
			`${MADHAV_ORIGIN}/api/records/chatMessages/MSG_OWNER_PROTECTED?co=SHIVOM`,
			{
				method: "DELETE",
				headers: { Authorization: `Bearer ${staffLogin.data.token}` },
			},
		);
		expect(delOtherChatRes.status).toBe(403);
	});

	it("auto-seeds MADHAV and SHIVOM into separate SQLite Durable Objects without leaking secrets", async () => {
		const { data: auth } = await loginAs("9309543825", "9850", "unified");
		const token = auth.token!;

		const madhavRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/state?co=MADHAV`, {
			headers: { Authorization: `Bearer ${token}` },
		});
		expect(madhavRes.status).toBe(200);
		const madhav = (await madhavRes.json()) as {
			company: string;
			parties: Array<{ openingBalance?: number }>;
			products: unknown[];
			salespersons: Array<{ sha?: string; simple?: number; pin?: string }>;
		};
		expect(madhav.company).toBe("MADHAV");
		expect(madhav.parties.length).toBe(560);
		expect(madhav.products.length).toBe(29);
		const openingSum = madhav.parties.reduce((acc, p) => acc + (Number(p.openingBalance) || 0), 0);
		expect(openingSum).toBe(1066177);
		for (const sp of madhav.salespersons) {
			expect(sp.sha).toBeUndefined();
			expect(sp.simple).toBeUndefined();
			expect(sp.pin).toBeUndefined();
		}

		const shivomRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/state?co=SHIVOM`, {
			headers: { Authorization: `Bearer ${token}` },
		});
		expect(shivomRes.status).toBe(200);
		const shivom = (await shivomRes.json()) as {
			company: string;
			parties: unknown[];
			products: unknown[];
			orders: unknown[];
			collections: unknown[];
		};
		expect(shivom.company).toBe("SHIVOM");
		expect(shivom.parties.length).toBe(63);
		expect(shivom.products.length).toBe(11);
		expect(shivom.orders.length).toBe(44);
		expect(shivom.collections.length).toBe(57);
	});

	it("stores proof photos in DO SQLite, serves public ?view= docs, and broadcasts real-time WebSocket updates", async () => {
		const { data: auth } = await loginAs("9309543825", "9850", "unified");
		const token = auth.token!;

		// 1. Public ?view= endpoints (unauthenticated)
		const pubInv = await SELF.fetch(
			`${SHIVOM_ORIGIN}/api/public/view?view=invoice&id=ORD_106_P004&co=SHIVOM`,
		);
		expect(pubInv.status).toBe(200);
		const pubInvData = (await pubInv.json()) as { ok: boolean; order?: { orderNo: string } };
		expect(pubInvData.ok).toBe(true);
		expect(pubInvData.order?.orderNo).toBe("106");

		const pubStmt = await SELF.fetch(
			`${SHIVOM_ORIGIN}/api/public/view?view=statement&partyId=P001&co=SHIVOM`,
		);
		expect(pubStmt.status).toBe(200);
		const pubStmtData = (await pubStmt.json()) as { ok: boolean; party?: { id: string } };
		expect(pubStmtData.ok).toBe(true);
		expect(pubStmtData.party?.id).toBe("P001");

		const unauthSummary = await SELF.fetch(
			`${SHIVOM_ORIGIN}/api/public/view?view=summary&date=2099-01-01&co=SHIVOM`,
		);
		expect(unauthSummary.status).toBe(401);

		const pubSummary = await SELF.fetch(
			`${SHIVOM_ORIGIN}/api/public/view?view=summary&date=2099-01-01&co=SHIVOM`,
			{
				headers: { Authorization: `Bearer ${token}` },
			},
		);
		expect(pubSummary.status).toBe(200);
		const pubSummaryData = (await pubSummary.json()) as { ok: boolean; summaryParties?: unknown[] };
		expect(pubSummaryData.ok).toBe(true);
		expect(pubSummaryData.summaryParties?.length).toBe(0);

		// 2. Upload & retrieve compressed proof photo in DO media table
		const tinyPngDataUrl =
			"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
		const mediaRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/media?co=SHIVOM`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({
				id: "test_proof_1",
				dataUrl: tinyPngDataUrl,
				mimeType: "image/png",
			}),
		});
		expect(mediaRes.status).toBe(200);
		const mediaJson = (await mediaRes.json()) as { ok: boolean; url: string };
		expect(mediaJson.ok).toBe(true);

		const unauthMedia = await SELF.fetch(`${MADHAV_ORIGIN}${mediaJson.url}`);
		expect(unauthMedia.status).toBe(401);

		const fetchedMedia = await SELF.fetch(`${MADHAV_ORIGIN}${mediaJson.url}`, {
			headers: { Authorization: `Bearer ${token}` },
		});
		expect(fetchedMedia.status).toBe(200);
		expect(fetchedMedia.headers.get("Content-Type")).toBe("image/png");
		expect(fetchedMedia.headers.get("Cache-Control")).toContain("private");
		await fetchedMedia.arrayBuffer();

		// Unsupported media types (e.g. SVG/HTML) and invalid base64 must be rejected with 400
		const badMimeRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/media?co=SHIVOM`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({
				id: "bad_svg",
				dataUrl: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
				mimeType: "image/svg+xml",
			}),
		});
		expect(badMimeRes.status).toBe(400);

		const badB64Res = await SELF.fetch(`${MADHAV_ORIGIN}/api/media?co=SHIVOM`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({
				id: "bad_b64",
				dataUrl: "data:image/png;base64,!!!not-valid-base64!!!",
				mimeType: "image/png",
			}),
		});
		expect(badB64Res.status).toBe(400);

		// 3. WebSocket Hibernation real-time sync broadcast
		const wsRes = await SELF.fetch(
			`${MADHAV_ORIGIN}/api/ws?co=MADHAV&token=${encodeURIComponent(token)}`,
			{
				headers: { Upgrade: "websocket" },
			},
		);
		expect(wsRes.status).toBe(101);
		const ws = wsRes.webSocket;
		expect(ws).toBeTruthy();
		ws!.accept();

		const received: string[] = [];
		const gotUpsert = new Promise<void>((resolve) => {
			ws!.addEventListener("message", (ev: MessageEvent) => {
				const text = typeof ev.data === "string" ? ev.data : "";
				received.push(text);
				if (text.includes("ORD_WS_TEST_1")) {
					resolve();
				}
			});
		});

		const saveRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/records/orders?co=MADHAV`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${token}`,
				},
				body: JSON.stringify({
					id: "ORD_WS_TEST_1",
					orderNo: "999",
					memoNo: "OB-999",
					date: "2026-11-25",
					partyId: "MP0001",
					partyName: "A to z appliances",
					orderQty: 2,
					dispatchedQty: 0,
					totalAmt: 2170,
				}),
			},
		);
		expect(saveRes.status).toBe(200);
		await gotUpsert;
		expect(received.some((m) => m.includes('"type":"upsert"') && m.includes("ORD_WS_TEST_1"))).toBe(
			true,
		);
		ws!.close();

		// 4. In-App Team Chat message creation and snapshot verification
		const chatMsgId = `msg_test_${Date.now()}`;
		const postChatRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/records/chatMessages?co=MADHAV`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({
				id: chatMsgId,
				channel: "MADHAV",
				text: "Urgent order update for testing",
				orderRef: "ORD-999",
			}),
		});
		expect(postChatRes.status).toBe(200);
		const chatPostJson = (await postChatRes.json()) as {
			ok: boolean;
			item: { text: string; senderName: string };
		};
		expect(chatPostJson.ok).toBe(true);
		expect(chatPostJson.item.text).toBe("Urgent order update for testing");
		expect(chatPostJson.item.senderName).toBeTruthy();

		// Check snapshot contains chatMessages
		const stateRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/state?co=MADHAV`, {
			headers: { Authorization: `Bearer ${token}` },
		});
		expect(stateRes.status).toBe(200);
		const stateJson = (await stateRes.json()) as { ok: boolean; chatMessages?: Array<{ id: string }> };
		expect(stateJson.ok).toBe(true);
		expect(Array.isArray(stateJson.chatMessages)).toBe(true);
		expect(stateJson.chatMessages!.some((m) => m.id === chatMsgId)).toBe(true);
	});

	it("enforces Owner-only Expense Account top-ups, Petrol KM approvals, and rate settings", async () => {
		const ownerLogin = await loginAs("9309543825", "9850", "unified");
		expect(ownerLogin.res.status).toBe(200);
		const ownerToken = ownerLogin.data.token!;

		// Create a Manager staff member for testing non-owner permissions
		const addMgrRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/records/salespersons?co=MADHAV`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerToken}` },
			body: JSON.stringify({
				id: "SP_TEST_MGR_PC",
				name: "TEST MANAGER",
				mobile: "9988776655",
				role: "Manager",
				area: "Nagpur",
				allowCash: true,
				pin: "1234",
				active: true,
			}),
		});
		expect(addMgrRes.status).toBe(200);
		const mgrLogin = await loginAs("9988776655", "1234", "staff");
		expect(mgrLogin.res.status).toBe(200);
		const mgrToken = mgrLogin.data.token!;

		// 1. Non-owner cannot create pettyCashTopups
		const badTopupRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/records/pettyCashTopups?co=MADHAV`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${mgrToken}` },
			body: JSON.stringify({
				id: "PCT_BAD_1",
				date: "2026-12-09",
				amount: 5000,
				fromAccount: "IOB",
				note: "Unauthorized",
			}),
		});
		expect(badTopupRes.status).toBe(403);

		// 2. Owner can create pettyCashTopups + update petrol rate
		const goodTopupRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/records/pettyCashTopups?co=MADHAV`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerToken}` },
			body: JSON.stringify({
				id: "PCT_TEST_1",
				date: "2026-12-09",
				amount: 5000,
				fromAccount: "IOB",
				note: "Monthly Expense Fund",
				proofPhoto: "data:image/jpeg;base64,TEST",
			}),
		});
		expect(goodTopupRes.status).toBe(200);

		const rateRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/settings?co=MADHAV`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerToken}` },
			body: JSON.stringify({ pettyCashPetrolRate: 3.5 }),
		});
		expect(rateRes.status).toBe(200);

		// 3. Manager submitting expense or petrol KM with status Paid is forced to Pending by server
		const mgrExpRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/records/expenses?co=MADHAV`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${mgrToken}` },
			body: JSON.stringify({
				id: "EXP_TEST_1",
				date: "2026-12-09",
				category: "Hamali / Loading",
				mode: "PettyCash",
				amount: 250,
				staff: "TEST MANAGER",
				status: "Paid",
				proofPhoto: "data:image/jpeg;base64,PROOF",
			}),
		});
		expect(mgrExpRes.status).toBe(200);
		const mgrExpJson = (await mgrExpRes.json()) as { item: { status: string } };
		expect(mgrExpJson.item.status).toBe("Pending");

		const mgrKmRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/records/pettyCashKmLogs?co=MADHAV`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${mgrToken}` },
			body: JSON.stringify({
				id: "PKM_TEST_1",
				date: "2026-12-09",
				staff: "TEST MANAGER",
				startKm: 24100,
				endKm: 24140,
				totalKm: 40,
				ratePerKm: 3.5,
				amount: 140,
				status: "Paid",
			}),
		});
		expect(mgrKmRes.status).toBe(200);
		const mgrKmJson = (await mgrKmRes.json()) as { item: { status: string } };
		expect(mgrKmJson.item.status).toBe("Pending");

		// 4. Owner marks both as Paid and verifies state snapshot includes pettyCashTopups & pettyCashKmLogs
		const payExpRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/records/expenses?co=MADHAV`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerToken}` },
			body: JSON.stringify({
				id: "EXP_TEST_1",
				date: "2026-12-09",
				category: "Hamali / Loading",
				mode: "PettyCash",
				amount: 250,
				staff: "TEST MANAGER",
				status: "Paid",
				proofPhoto: "data:image/jpeg;base64,PROOF",
			}),
		});
		expect(payExpRes.status).toBe(200);

		const snapRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/state?co=MADHAV`, {
			headers: { Authorization: `Bearer ${ownerToken}` },
		});
		expect(snapRes.status).toBe(200);
		const snap = (await snapRes.json()) as {
			pettyCashTopups?: Array<{ id: string; amount: number }>;
			pettyCashKmLogs?: Array<{ id: string; totalKm: number }>;
			settings?: { pettyCashPetrolRate?: number };
		};
		expect(snap.pettyCashTopups?.some((t) => t.id === "PCT_TEST_1" && t.amount === 5000)).toBe(true);
		expect(snap.pettyCashKmLogs?.some((k) => k.id === "PKM_TEST_1" && k.totalKm === 40)).toBe(true);
		expect(snap.settings?.pettyCashPetrolRate).toBe(3.5);
	});

	it("posts automated Morning (8:30 AM) and Closing (9:30 PM) daily bot reports to Team Chat", async () => {
		const unauthRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/reports/daily-bot`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ type: "morning", date: "2026-12-09", sendPush: false }),
		});
		expect(unauthRes.status).toBe(401);

		const ownerLogin = await loginAs("9309543825", "9850", "unified");
		expect(ownerLogin.res.status).toBe(200);
		const ownerToken = ownerLogin.data.token!;

		const morningRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/reports/daily-bot`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${ownerToken}`,
			},
			body: JSON.stringify({
				type: "morning",
				co: "ALL",
				date: "2026-12-09",
				force: false,
				sendPush: false,
			}),
		});
		expect(morningRes.status).toBe(200);
		const morningJson = (await morningRes.json()) as {
			ok: boolean;
			reportType: string;
			istDateStr: string;
			posted: string[];
			skipped: string[];
			reports: Array<{ company: string; id: string; text: string }>;
		};
		expect(morningJson.ok).toBe(true);
		expect(morningJson.reportType).toBe("morning");
		expect(morningJson.istDateStr).toBe("2026-12-09");
		expect(morningJson.posted).toEqual(["MADHAV", "SHIVOM"]);
		expect(morningJson.reports[0].text).toContain("Morning Opening Balance (7:00 AM)");
		expect(morningJson.reports[0].text).toContain("Cash in Hand:");
		expect(morningJson.reports[0].text).not.toContain("Madhav IOB Account");
		expect(morningJson.reports[1].text).toContain("Cash in Hand:");
		expect(morningJson.reports[1].text).not.toContain("Savita Choudhari A/c");

		// Second call with force: false must skip duplicates (idempotency)
		const morningRepeat = await SELF.fetch(`${MADHAV_ORIGIN}/api/reports/daily-bot`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${ownerToken}`,
			},
			body: JSON.stringify({
				type: "morning",
				co: "ALL",
				date: "2026-12-09",
				force: false,
				sendPush: false,
			}),
		});
		expect(morningRepeat.status).toBe(200);
		const repeatJson = (await morningRepeat.json()) as {
			posted: string[];
			skipped: string[];
		};
		expect(repeatJson.posted).toEqual([]);
		expect(repeatJson.skipped).toEqual(["MADHAV", "SHIVOM"]);

		// Trigger night closing report
		const closingRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/reports/daily-bot`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${ownerToken}`,
			},
			body: JSON.stringify({
				type: "closing",
				co: "ALL",
				date: "2026-12-09",
				force: true,
				sendPush: false,
			}),
		});
		expect(closingRes.status).toBe(200);
		const closingJson = (await closingRes.json()) as {
			ok: boolean;
			reportType: string;
			posted: string[];
			reports: Array<{ company: string; id: string; text: string }>;
		};
		expect(closingJson.ok).toBe(true);
		expect(closingJson.reportType).toBe("closing");
		expect(closingJson.posted).toEqual(["MADHAV", "SHIVOM"]);
		expect(closingJson.reports[0].text).toContain("Staff Daily EOD (9:30 PM)");
		expect(closingJson.reports.some((r) => r.text.includes("Daily Accounts & Office EOD (9:30 PM)"))).toBe(true);
		expect(closingJson.reports.some((r) => r.text.includes("Passbook EOD (9:30 PM)"))).toBe(true);

		// Verify messages appear in /api/state chatMessages
		const stateRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/state?co=MADHAV`, {
			headers: { Authorization: `Bearer ${ownerToken}` },
		});
		expect(stateRes.status).toBe(200);
		const stateJson = (await stateRes.json()) as {
			chatMessages?: Array<{ id: string; channel: string; senderId: string; isBot?: boolean }>;
		};
		expect(
			stateJson.chatMessages?.some(
				(m) =>
					m.id === "bot_auto_morning_MADHAV_2026-12-09" &&
					m.channel === "MADHAV" &&
					m.senderId === "ERP_BOT" &&
					m.isBot === true,
			),
		).toBe(true);
		expect(
			stateJson.chatMessages?.some(
				(m) =>
					m.id === "bot_auto_eod_staff_SHIVOM_GOPAL_2026-12-09" &&
					m.channel === "SHIVOM" &&
					m.senderId === "ERP_BOT" &&
					m.isBot === true,
			),
		).toBe(true);
		expect(
			stateJson.chatMessages?.some(
				(m) =>
					m.id === "bot_auto_eod_dipali_SHIVOM_2026-12-09" &&
					m.channel === "SHIVOM" &&
					m.senderId === "ERP_BOT" &&
					m.isBot === true,
			),
		).toBe(true);
		expect(
			stateJson.chatMessages?.some(
				(m) =>
					m.id === "bot_auto_bank_passbook_SHIVOM_SAVITA_2026-12-09" &&
					m.channel === "SHIVOM" &&
					m.senderId === "ERP_BOT" &&
					m.isBot === true,
			),
		).toBe(true);
	});

	it("atomically approves return requests and prevents duplicate credit notes", async () => {
		const { data: ownerLogin } = await loginAs("9309543825", "9850", "unified");
		const ownerToken = ownerLogin.token!;

		const reqId = "RR_ATOMIC_TEST_1";
		const createRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/records/returnRequests?co=MADHAV`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${ownerToken}`,
			},
			body: JSON.stringify({
				id: reqId,
				date: "2026-12-14",
				partyId: "P_TEST_ATOMIC",
				partyName: "Atomic Test Dealer",
				productId: "PROD_TEST_ATOMIC",
				productName: "Test Stove",
				qty: 2,
				rate: 4460,
				totalAmt: 8920,
				returnCondition: "Good",
				reason: "Transit dent",
				status: "Pending",
			}),
		});
		expect(createRes.status).toBe(200);

		const cnRec = {
			id: "SR_ATOMIC_TEST_1",
			cnNo: "CN/26-27/999",
			date: "2026-12-14",
			partyId: "P_TEST_ATOMIC",
			partyName: "Atomic Test Dealer",
			productId: "PROD_TEST_ATOMIC",
			productName: "Test Stove",
			qty: 2,
			rate: 4460,
			totalCreditAmt: 8920,
			returnCondition: "Good",
			reason: "Transit dent",
			returnRequestId: reqId,
		};

		// First atomic approve creates CN and marks Return Request Approved
		const app1Res = await SELF.fetch(`${MADHAV_ORIGIN}/api/return-requests/approve?co=MADHAV`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${ownerToken}`,
			},
			body: JSON.stringify({ reqId, rate: 4460, cnRec }),
		});
		expect(app1Res.status).toBe(200);
		const app1Json = (await app1Res.json()) as {
			ok: boolean;
			alreadyHadCn: boolean;
			returnRequest: { status: string; cnNo: string; creditNoteId: string };
			salesReturn: { id: string; cnNo: string };
		};
		expect(app1Json.ok).toBe(true);
		expect(app1Json.alreadyHadCn).toBe(false);
		expect(app1Json.returnRequest.status).toBe("Approved");
		expect(app1Json.returnRequest.cnNo).toBe("CN/26-27/999");

		// Second atomic approve with a new CN payload must reuse existing CN and NOT duplicate
		const app2Res = await SELF.fetch(`${MADHAV_ORIGIN}/api/return-requests/approve?co=MADHAV`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${ownerToken}`,
			},
			body: JSON.stringify({
				reqId,
				rate: 4460,
				cnRec: { ...cnRec, id: "SR_ATOMIC_TEST_DUP", cnNo: "CN/26-27/998" },
			}),
		});
		expect(app2Res.status).toBe(200);
		const app2Json = (await app2Res.json()) as {
			ok: boolean;
			alreadyHadCn: boolean;
			salesReturn: { id: string; cnNo: string };
		};
		expect(app2Json.ok).toBe(true);
		expect(app2Json.alreadyHadCn).toBe(true);
		expect(app2Json.salesReturn.id).toBe("SR_ATOMIC_TEST_1");

		const stateRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/state?co=MADHAV`, {
			headers: { Authorization: `Bearer ${ownerToken}` },
		});
		const stateJson = (await stateRes.json()) as {
			salesReturns: Array<{ id: string; returnRequestId?: string }>;
			returnRequests: Array<{ id: string; status: string }>;
		};
		const matchingCns = stateJson.salesReturns.filter((sr) => sr.returnRequestId === reqId);
		expect(matchingCns).toHaveLength(1);
		const matchingReq = stateJson.returnRequests.find((rr) => rr.id === reqId);
		expect(matchingReq?.status).toBe("Approved");
	});

	it("enforces Owner-only Cancel Bill with dispatched warning & GST invoice preservation", async () => {
		const ownerLogin = await loginAs("9309543825", "9850", "unified");
		expect(ownerLogin.res.status).toBe(200);
		const ownerToken = ownerLogin.data.token!;

		const acctStaffId = "SP_ACCT_CANCEL_TEST";
		const addAcctRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/records/salespersons?co=MADHAV`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerToken}` },
			body: JSON.stringify({
				id: acctStaffId,
				name: "TEST ACCOUNTANT",
				mobile: "9988776644",
				role: "Accountant",
				area: "Nagpur",
				allowCash: false,
				pin: "4455",
				active: true,
			}),
		});
		expect(addAcctRes.status).toBe(200);
		const acctLogin = await loginAs("9988776644", "4455", "staff");
		expect(acctLogin.res.status).toBe(200);
		const acctToken = acctLogin.data.token!;

		// 1. Create a billed ReadyToDispatch order (not physically dispatched yet)
		const readyOrderId = "ORD_CANCEL_READY_1";
		await SELF.fetch(`${MADHAV_ORIGIN}/api/records/orders?co=MADHAV`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerToken}` },
			body: JSON.stringify({
				id: readyOrderId,
				orderNo: 991,
				date: "2026-12-17",
				billDate: "2026-12-17",
				partyName: "TEST PARTY",
				orderQty: 2,
				dispatchedQty: 2,
				gstInvoiceNo: "ME/26-27/991",
				status: "ReadyToDispatch",
				items: [{ productName: "Mixer", qty: 2, dispatchedQty: 2, rate: 1500 }],
				totalAmt: 3000,
			}),
		});

		// Non-owner (Accountant) must be blocked with 403
		const nonOwnerRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/orders/cancel-bill?co=MADHAV`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${acctToken}` },
			body: JSON.stringify({ orderId: readyOrderId, reason: "Test" }),
		});
		expect(nonOwnerRes.status).toBe(403);

		// Owner cancels ReadyToDispatch bill directly
		const cancelReadyRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/orders/cancel-bill?co=MADHAV`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerToken}` },
			body: JSON.stringify({ orderId: readyOrderId, reason: "Order cancelled by party" }),
		});
		expect(cancelReadyRes.status).toBe(200);
		const cancelReadyJson = (await cancelReadyRes.json()) as {
			ok: boolean;
			order: { status: string; dispatchedQty: number; gstInvoiceNo: string; cancelReason: string };
		};
		expect(cancelReadyJson.ok).toBe(true);
		expect(cancelReadyJson.order.status).toBe("CANCELLED");
		expect(cancelReadyJson.order.dispatchedQty).toBe(0);
		expect(cancelReadyJson.order.gstInvoiceNo).toBe("ME/26-27/991");
		expect(cancelReadyJson.order.cancelReason).toBe("Order cancelled by party");

		// 2. Physically Dispatched order requires warning confirmation first
		const dispOrderId = "ORD_CANCEL_DISP_1";
		await SELF.fetch(`${MADHAV_ORIGIN}/api/records/orders?co=MADHAV`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerToken}` },
			body: JSON.stringify({
				id: dispOrderId,
				orderNo: 992,
				date: "2026-12-17",
				billDate: "2026-12-17",
				actualDispatchDate: "2026-12-17",
				partyName: "TEST PARTY",
				orderQty: 1,
				dispatchedQty: 1,
				gstInvoiceNo: "ME/26-27/992",
				status: "Dispatched",
				totalAmt: 2000,
			}),
		});

		const warnRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/orders/cancel-bill?co=MADHAV`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerToken}` },
			body: JSON.stringify({ orderId: dispOrderId, reason: "Marked dispatched by mistake" }),
		});
		expect(warnRes.status).toBe(400);
		const warnJson = (await warnRes.json()) as {
			ok: boolean;
			requiresWarningConfirm: boolean;
			warnings: string[];
		};
		expect(warnJson.ok).toBe(false);
		expect(warnJson.requiresWarningConfirm).toBe(true);
		expect(warnJson.warnings.length).toBeGreaterThan(0);

		// With forceConfirm=true, Owner can cancel
		const forceRes = await SELF.fetch(`${MADHAV_ORIGIN}/api/orders/cancel-bill?co=MADHAV`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerToken}` },
			body: JSON.stringify({
				orderId: dispOrderId,
				reason: "Marked dispatched by mistake",
				forceConfirm: true,
			}),
		});
		expect(forceRes.status).toBe(200);
		const forceJson = (await forceRes.json()) as {
			ok: boolean;
			order: { status: string; dispatchedQty: number; gstInvoiceNo: string };
		};
		expect(forceJson.ok).toBe(true);
		expect(forceJson.order.status).toBe("CANCELLED");
		expect(forceJson.order.dispatchedQty).toBe(0);
		expect(forceJson.order.gstInvoiceNo).toBe("ME/26-27/992");
	});
});

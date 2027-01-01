import { env } from "cloudflare:workers";
import {
	extractBearerOrCookieToken,
	getAuthSecret,
	signSessionToken,
	verifySessionToken,
} from "./auth.ts";
import {
	BRANDS,
	buildManifestJson,
	normalizeCompanyKey,
	resolveBrandForRequest,
} from "./brands.ts";
import {
	buildAutoChequeAlertId,
	buildAutoDailyReportId,
	buildAutoFollowupAlertId,
	buildChequeAlertChatRecord,
	buildDailyBotChatRecord,
	buildFollowupAlertChatRecord,
	buildNightClosingBotChatRecords,
	buildTargetedChequePushPlans,
	type DailyBotReportType,
	doesTokenMatchCollector,
	type FcmTokenEntry,
	getDueTodayAndOverdueCheques,
	getPendingFollowupsForDate,
	getTomorrowUndepositedCheques,
	isOwnerOrAccountantStaffName,
	resolveScheduledReportType,
	resolveScheduledTaskKind,
	toIstDateStr,
} from "./daily-bot-reports.ts";
import { ErpLedgerDO } from "./erp-do.ts";
import { sendFcmDataSignal, sendFcmPushNotification } from "./fcm.ts";
import {
	type BuildSmsInput,
	DEFAULT_DESIGNATED_PHONES,
	FIRM_SMS_NAMES,
	type SmsGatewayConfig,
} from "./sms.ts";
import {
	asText,
	COLLECTION_NAMES,
	type CollectionName,
	type CompanyKey,
	type CompanySettings,
	type ErpRecord,
	type SessionTokenPayload,
} from "./types.ts";

export { ErpLedgerDO };

const ADMIN_DELETE_COLLECTIONS = new Set<CollectionName>([
	"salespersons",
	"orders",
	"collections",
	"purchaseBills",
	"salesReturns",
	"partyNotes",
	"returnRequests",
	"replacements",
	"expenses",
	"cashHandovers",
	"bankDeposits",
	"suppliers",
	"supplierPayments",
	"debitNotes",
	"contraEntries",
	"auditLogs",
	"products",
	"parties",
	"partyEditRequests",
	"partyCallLogs",
	"salaryProfiles",
	"salarySlips",
	"trash",
]);

function isValidCollection(col: string): col is CollectionName {
	return (COLLECTION_NAMES as readonly string[]).includes(col);
}

function getLedgerStub(company: CompanyKey): DurableObjectStub<ErpLedgerDO> {
	return env.ERP_DO.getByName(company);
}

async function postAutomatedDailyBotReports(options: {
	reportType: DailyBotReportType;
	companies?: CompanyKey[];
	istDateStr?: string;
	timestampMs?: number;
	force?: boolean;
	actor?: string;
	sendPush?: boolean;
}): Promise<{
	istDateStr: string;
	reportType: DailyBotReportType;
	posted: CompanyKey[];
	skipped: CompanyKey[];
	reports: Array<{ company: CompanyKey; id: string; text: string }>;
}> {
	const baseTs = options.timestampMs || Date.now();
	const istDateStr = options.istDateStr || toIstDateStr(baseTs);
	const targets: CompanyKey[] =
		options.companies && options.companies.length > 0 ? options.companies : ["MADHAV", "SHIVOM"];
	const actor = options.actor || "🤖 ERP BOT";
	const posted: CompanyKey[] = [];
	const skipped: CompanyKey[] = [];
	const reports: Array<{
		company: CompanyKey;
		id: string;
		text: string;
		senderName?: string;
		senderRole?: string;
		metadata?: Record<string, unknown>;
	}> = [];
	const postedBotMessages: Array<{
		company: CompanyKey;
		id: string;
		text: string;
		senderName?: string;
		metadata?: Record<string, unknown>;
	}> = [];

	for (let i = 0; i < targets.length; i++) {
		const co = targets[i];
		const stub = getLedgerStub(co);
		const snapshot = await stub.getSnapshot(co);
		const otherCo: CompanyKey = co === "MADHAV" ? "SHIVOM" : "MADHAV";

		const candidateRecords =
			options.reportType === "morning" || options.reportType === "evening_cash"
				? [buildDailyBotChatRecord(snapshot, options.reportType, istDateStr, baseTs + i)]
				: buildNightClosingBotChatRecords(snapshot, istDateStr, baseTs + i * 20);

		let companyPostedAny = false;
		for (const botMsg of candidateRecords) {
			const alreadyExists = (snapshot.chatMessages || []).some(
				(m: ErpRecord) => m && m.id === botMsg.id,
			);
			if (alreadyExists && !options.force) {
				continue;
			}

			await stub.upsertRecord(co, "chatMessages", botMsg, actor, true, "System Bot");
			await getLedgerStub(otherCo)
				.upsertRecord(otherCo, "chatMessages", botMsg, actor, true, "System Bot")
				.catch((err: unknown) => {
					console.error(
						JSON.stringify({
							message: "daily_bot_chat_cross_sync_failed",
							company: co,
							otherCo,
							id: botMsg.id,
							error: err instanceof Error ? err.message : String(err),
						}),
					);
				});

			companyPostedAny = true;
			const msgMeta =
				botMsg.metadata && typeof botMsg.metadata === "object"
					? (botMsg.metadata as Record<string, unknown>)
					: undefined;
			const msgSenderName = typeof botMsg.senderName === "string" ? botMsg.senderName : undefined;
			const msgSenderRole = typeof botMsg.senderRole === "string" ? botMsg.senderRole : undefined;
			reports.push({
				company: co,
				id: botMsg.id,
				text: botMsg.text,
				senderName: msgSenderName,
				senderRole: msgSenderRole,
				metadata: msgMeta,
			});
			postedBotMessages.push({
				company: co,
				id: botMsg.id,
				text: botMsg.text,
				senderName: msgSenderName,
				metadata: msgMeta,
			});
		}

		if (companyPostedAny) posted.push(co);
		else skipped.push(co);
	}

	if (options.sendPush !== false && postedBotMessages.length > 0) {
		try {
			if (options.reportType === "morning" || options.reportType === "evening_cash") {
				const [mTokens, sTokens] = await Promise.all([
					getLedgerStub("MADHAV").getFcmTokens(),
					getLedgerStub("SHIVOM").getFcmTokens(),
				]);
				const uniqueTokens = Array.from(new Set([...mTokens, ...sTokens]));
				if (uniqueTokens.length > 0) {
					await Promise.allSettled(
						postedBotMessages.map((msg) => {
							const coLabel = msg.company === "SHIVOM" ? "Shivom Sales" : "Madhav Enterprises";
							const previewLines = msg.text.split("\n").slice(0, 3).join(" • ");
							const preview =
								previewLines.length > 140 ? `${previewLines.slice(0, 137)}...` : previewLines;
							return sendFcmPushNotification(uniqueTokens, {
								title: msg.senderName || coLabel,
								body: preview,
								data: {
									type: "chat",
									company: msg.company,
									id: msg.id,
									tabCategory: "CASH_BALANCE",
								},
							});
						}),
					);
				}
			} else {
				const tokenEntries = await getMergedFcmTokenEntries();
				if (tokenEntries.length > 0) {
					await Promise.allSettled(
						postedBotMessages.map((msg) => {
							const meta = msg.metadata || {};
							const msgType = String(meta.type || "");
							let targetTokens: string[] = [];
							if (meta.ownerAndAccountantOnly === true || msgType === "AUTO_BANK_PASSBOOK_EOD") {
								targetTokens = tokenEntries
									.filter((e) => isOwnerOrAccountantStaffName(e.staff))
									.map((e) => e.token);
							} else if (msgType === "AUTO_STAFF_EOD" && meta.targetStaff) {
								const tStaff = String(meta.targetStaff);
								targetTokens = tokenEntries
									.filter((e) => doesTokenMatchCollector(e.staff, tStaff))
									.map((e) => e.token);
							} else if (msgType === "AUTO_DIPALI_OFFICE_EOD") {
								targetTokens = tokenEntries
									.filter((e) => isOwnerOrAccountantStaffName(e.staff))
									.map((e) => e.token);
							} else {
								targetTokens = tokenEntries.map((e) => e.token);
							}
							const uniqueTargets = Array.from(new Set(targetTokens));
							if (uniqueTargets.length === 0) return Promise.resolve();
							const coLabel = msg.company === "SHIVOM" ? "Shivom Sales" : "Madhav Enterprises";
							const previewLines = msg.text.split("\n").slice(0, 3).join(" • ");
							const preview =
								previewLines.length > 140 ? `${previewLines.slice(0, 137)}...` : previewLines;
							return sendFcmPushNotification(uniqueTargets, {
								title: msg.senderName || coLabel,
								body: preview,
								data: {
									type: "chat",
									company: msg.company,
									id: msg.id,
									tabCategory: String(meta.tabCategory || "DAILY_REPORTS"),
								},
							});
						}),
					);
				}
			}
		} catch (pushErr) {
			console.error("Scheduled daily bot FCM push failed:", pushErr);
		}
	}

	return {
		istDateStr,
		reportType: options.reportType,
		posted,
		skipped,
		reports,
	};
}

async function getMergedFcmTokenEntries(): Promise<FcmTokenEntry[]> {
	const [mEntries, sEntries] = await Promise.all([
		getLedgerStub("MADHAV").getFcmTokenEntries(),
		getLedgerStub("SHIVOM").getFcmTokenEntries(),
	]);
	const byToken = new Map<string, FcmTokenEntry>();
	for (const entry of [...mEntries, ...sEntries]) {
		const token = String(entry.token || "").trim();
		if (!token) continue;
		const existing = byToken.get(token);
		if (!existing || Number(entry.updated || 0) >= Number(existing.updated || 0)) {
			byToken.set(token, {
				token,
				staff: String(entry.staff || "Unknown"),
				updated: Number(entry.updated || 0),
			});
		}
	}
	return Array.from(byToken.values());
}

async function runScheduledFollowupAlerts(
	mode: "morning" | "evening",
	timestampMs: number,
): Promise<{
	mode: "morning" | "evening";
	istDateStr: string;
	alertedCompanies: CompanyKey[];
	pushSentCount: number;
	skipped: CompanyKey[];
}> {
	const istDateStr = toIstDateStr(timestampMs);
	const targets: CompanyKey[] = ["MADHAV", "SHIVOM"];
	const actor = "🤖 ERP BOT";
	const alertedCompanies: CompanyKey[] = [];
	const skipped: CompanyKey[] = [];
	let pushSentCount = 0;

	let tokenEntries: FcmTokenEntry[] = [];
	try {
		tokenEntries = await getMergedFcmTokenEntries();
	} catch (err) {
		console.error("Failed to load FCM token entries for followup alert:", err);
	}

	for (let i = 0; i < targets.length; i++) {
		const co = targets[i];
		const stub = getLedgerStub(co);
		const snapshot = await stub.getSnapshot(co);

		const expectedId = buildAutoFollowupAlertId(mode, co, istDateStr);
		const alreadyExists = (snapshot.chatMessages || []).some(
			(m: ErpRecord) => m && m.id === expectedId,
		);
		if (alreadyExists) {
			skipped.push(co);
			continue;
		}

		const chatMsg = buildFollowupAlertChatRecord(snapshot, mode, istDateStr, timestampMs + i);
		if (!chatMsg) {
			skipped.push(co);
			continue;
		}

		await stub.upsertRecord(co, "chatMessages", chatMsg, actor, true, "System Bot");
		const otherCo: CompanyKey = co === "MADHAV" ? "SHIVOM" : "MADHAV";
		await getLedgerStub(otherCo)
			.upsertRecord(otherCo, "chatMessages", chatMsg, actor, true, "System Bot")
			.catch((err: unknown) => {
				console.error(
					JSON.stringify({
						message: "followup_alert_chat_cross_sync_failed",
						company: co,
						otherCo,
						id: chatMsg.id,
						error: err instanceof Error ? err.message : String(err),
					}),
				);
			});

		alertedCompanies.push(co);

		const coLabel = co === "SHIVOM" ? "Shivom Sales" : "Madhav Enterprises";
		const title =
			mode === "evening"
				? `📅 Tomorrow's Follow-ups • ${coLabel}`
				: `⏰ Today's Follow-ups • ${coLabel}`;
		const body = chatMsg.text.split("\n").slice(0, 5).join("\n");
		const uniqueTokens = [...new Set(tokenEntries.map((t) => String(t.token || "").trim()).filter(Boolean))];
		if (uniqueTokens.length > 0) {
			await sendFcmPushNotification(uniqueTokens, {
				title,
				body,
				data: {
					type: "chat",
					company: co,
					id: chatMsg.id,
				},
			});
			pushSentCount += uniqueTokens.length;
		}
	}

	return {
		mode,
		istDateStr,
		alertedCompanies,
		pushSentCount,
		skipped,
	};
}

async function runScheduledChequeAlerts(
	mode: "morning" | "evening",
	timestampMs: number,
): Promise<{
	mode: "morning" | "evening";
	istDateStr: string;
	alertedCompanies: CompanyKey[];
	pushSentCount: number;
	skipped: CompanyKey[];
}> {
	const istDateStr = toIstDateStr(timestampMs);
	const targets: CompanyKey[] = ["MADHAV", "SHIVOM"];
	const actor = "🤖 ERP BOT";
	const alertedCompanies: CompanyKey[] = [];
	const skipped: CompanyKey[] = [];
	const allPlans: Array<{
		company: CompanyKey;
		token: string;
		title: string;
		body: string;
		chatId: string;
	}> = [];

	let tokenEntries: FcmTokenEntry[] = [];
	try {
		tokenEntries = await getMergedFcmTokenEntries();
	} catch (err) {
		console.error("Failed to load FCM token entries for cheque alert:", err);
	}

	for (let i = 0; i < targets.length; i++) {
		const co = targets[i];
		const stub = getLedgerStub(co);
		const snapshot = await stub.getSnapshot(co);

		if (mode === "morning") {
			const expectedId = buildAutoChequeAlertId(co, istDateStr);
			const alreadyExists = (snapshot.chatMessages || []).some(
				(m: ErpRecord) => m && m.id === expectedId,
			);
			if (alreadyExists) {
				skipped.push(co);
				continue;
			}

			const chatMsg = buildChequeAlertChatRecord(snapshot, istDateStr, timestampMs + i);
			if (!chatMsg) {
				skipped.push(co);
				continue;
			}

			await stub.upsertRecord(co, "chatMessages", chatMsg, actor, true, "System Bot");
			const otherCo: CompanyKey = co === "MADHAV" ? "SHIVOM" : "MADHAV";
			await getLedgerStub(otherCo)
				.upsertRecord(otherCo, "chatMessages", chatMsg, actor, true, "System Bot")
				.catch((err: unknown) => {
					console.error(
						JSON.stringify({
							message: "cheque_alert_chat_cross_sync_failed",
							company: co,
							otherCo,
							id: chatMsg.id,
							error: err instanceof Error ? err.message : String(err),
						}),
					);
				});

			const items = getDueTodayAndOverdueCheques(snapshot, istDateStr);
			const plans = buildTargetedChequePushPlans({
				company: co,
				mode: "morning",
				items,
				istDateStr,
				tokenEntries,
			});
			plans.forEach((p) => {
				allPlans.push({
					company: co,
					token: p.token,
					title: p.title,
					body: p.body,
					chatId: chatMsg.id,
				});
			});
			alertedCompanies.push(co);
		} else {
			const items = getTomorrowUndepositedCheques(snapshot, istDateStr);
			if (items.length === 0) {
				skipped.push(co);
				continue;
			}
			const plans = buildTargetedChequePushPlans({
				company: co,
				mode: "evening",
				items,
				istDateStr,
				tokenEntries,
			});
			plans.forEach((p) => {
				allPlans.push({
					company: co,
					token: p.token,
					title: p.title,
					body: p.body,
					chatId: `cheque_eve_${co}_${istDateStr}`,
				});
			});
			alertedCompanies.push(co);
		}
	}

	let pushSentCount = 0;
	if (allPlans.length > 0) {
		const results = await Promise.allSettled(
			allPlans.map((plan) =>
				sendFcmPushNotification([plan.token], {
					title: plan.title,
					body: plan.body,
					data: {
						type: mode === "morning" ? "chat" : "cheque_alert",
						company: plan.company,
						id: plan.chatId,
					},
				}),
			),
		);
		pushSentCount = results.filter((r) => r.status === "fulfilled").length;
	}

	return {
		mode,
		istDateStr,
		alertedCompanies,
		pushSentCount,
		skipped,
	};
}

function jsonNoStore(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
	return Response.json(data, {
		status,
		headers: {
			"Cache-Control": "no-store, no-cache, must-revalidate",
			...extraHeaders,
		},
	});
}

function escapeHtmlAttr(s: string): string {
	return s
		.replace(/&/g, "&amp;")
		.replace(/"/g, "&quot;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;");
}

export const APP_BUILD_ID = "2026.12.27-v1";

function buildServiceWorkerJs(brandKey: CompanyKey): string {
	const cacheName = `madhav-shivom-cf-erp-${brandKey.toLowerCase()}-v7-fast`;
	return `const CACHE_NAME = '${cacheName}';
const APP_SHELL = [
  '/',
  '/manifest.json',
  '/madhav-logo.png',
  '/madhav-qr-code.jpeg',
  '/shivom-logo.jpg',
  '/shivom-logo-cropped.png',
  '/shivom-qr-code.jpeg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
  '/vendor/xlsx.full.min.js',
  '/vendor/qrcode.min.js',
  '/vendor/html2pdf.bundle.min.js'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).catch(() => {})
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Never cache dynamic API, WebSocket, live media, or large APK setup downloads
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/downloads/') ||
    url.pathname === '/verify' ||
    url.pathname === '/v' ||
    url.pathname.endsWith('.apk')
  ) {
    return;
  }

  const isSameOrigin = url.origin === self.location.origin;
  const isAllowedCdn =
    url.hostname === 'cdn.sheetjs.com' ||
    url.hostname === 'cdn.jsdelivr.net' ||
    url.hostname === 'cdnjs.cloudflare.com' ||
    url.hostname === 'fonts.googleapis.com' ||
    url.hostname === 'fonts.gstatic.com';

  if (!isSameOrigin && !isAllowedCdn) return;

  if (isAllowedCdn) {
    event.respondWith(
      caches.match(req).then((cached) => {
        const fetchPromise = fetch(req)
          .then((res) => {
            if (res && res.status === 200) {
              const clone = res.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
            }
            return res;
          })
          .catch(() => cached || new Response("Offline", { status: 503 }));
        return cached || fetchPromise;
      })
    );
    return;
  }

  const isStaticAsset =
    url.pathname.startsWith('/vendor/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname.startsWith('/audio/') ||
    /\.(?:png|jpe?g|webp|svg|ico|mp3|woff2?)$/i.test(url.pathname);

  // Cache-first for heavy vendor scripts, logos, icons, and audio so repeat loads are instant
  if (isStaticAsset) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res && res.status === 200) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
          }
          return res;
        }).catch(() => new Response("Offline", { status: 503 }));
      })
    );
    return;
  }

  // Network-first with 2.5s timeout fallback to cache for HTML shell so slow networks never hang
  event.respondWith(
    caches.match(req).then((cached) => {
      const networkPromise = fetch(req).then((res) => {
        if (res && res.status === 200) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
        }
        return res;
      });
      if (!cached) {
        return networkPromise.catch(() => caches.match('/').then((r) => r || new Response("Offline", { status: 503 })));
      }
      const timeoutPromise = new Promise((resolve) => setTimeout(() => resolve(cached), 2500));
      return Promise.race([
        networkPromise.catch(() => cached),
        timeoutPromise,
      ]);
    })
  );
});
`;
}

function getClientDeviceMeta(request: Request): {
	userAgent: string;
	deviceLabel: string;
	ip: string;
} {
	const ua = request.headers.get("User-Agent") || "";
	const ip =
		request.headers.get("CF-Connecting-IP") ||
		request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
		"-";
	let deviceLabel = "Web Browser";
	if (/MadhavShivomERP/i.test(ua) || /;\s*wv\)/i.test(ua)) {
		deviceLabel = "Android App";
	} else if (/Android/i.test(ua)) {
		deviceLabel = "Mobile Browser (Android)";
	} else if (/iPhone|iPad/i.test(ua)) {
		deviceLabel = "iPhone / iPad";
	} else if (/Edg\//i.test(ua)) {
		deviceLabel = "Edge Browser";
	} else if (/Chrome\//i.test(ua)) {
		deviceLabel = /Windows/i.test(ua) ? "Chrome (Windows)" : /Mac/i.test(ua) ? "Chrome (Mac)" : "Chrome Browser";
	} else if (/Firefox\//i.test(ua)) {
		deviceLabel = "Firefox Browser";
	} else if (/Safari\//i.test(ua)) {
		deviceLabel = "Safari Browser";
	}
	return { userAgent: ua, deviceLabel, ip };
}

async function requireSession(request: Request): Promise<SessionTokenPayload | null> {
	const token = extractBearerOrCookieToken(request);
	return verifySessionToken(token, getAuthSecret(env.AUTH_SECRET));
}

async function isSessionActive(
	session: SessionTokenPayload,
	co: CompanyKey,
	request?: Request,
): Promise<boolean> {
	let staffActive = true;
	if (session.id !== "SP00") {
		const primary = await getLedgerStub(co)
			.getStaffMemberStatus(session.id, session.mobile)
			.catch(() => null);
		if (primary) {
			staffActive = primary.active;
		} else {
			const otherCo: CompanyKey = co === "MADHAV" ? "SHIVOM" : "MADHAV";
			const fallback = await getLedgerStub(otherCo)
				.getStaffMemberStatus(session.id, session.mobile)
				.catch(() => null);
			if (fallback) staffActive = fallback.active;
		}
	}
	if (!staffActive) return false;

	try {
		const authStub = getLedgerStub("MADHAV");
		if (session.sid) {
			const meta = request
				? getClientDeviceMeta(request)
				: { userAgent: "", deviceLabel: "Web Browser", ip: "-" };
			const chk = await authStub.touchAndCheckAuthSession(
				session.sid,
				session.id,
				session.name,
				meta.deviceLabel,
				meta.userAgent,
				meta.ip,
				Number(session.iat || 0) * 1000,
			);
			return !chk.revoked;
		}
		const revokedLegacy = await authStub.isTokenRevokedByTimestamp(
			session.id,
			Number(session.iat || 0) * 1000,
		);
		return !revokedLegacy;
	} catch {
		return true;
	}
}

function deactivatedAccountResponse(): Response {
	return jsonNoStore(
		{ ok: false, error: "Account deactivated by Owner" },
		401,
		{ "Set-Cookie": "erp_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0" },
	);
}

export default {
	async fetch(request: Request, _env?: Env, ctx?: ExecutionContext): Promise<Response> {
		const url = new URL(request.url);
		const pathname = url.pathname;
		const defaultBrandKey = normalizeCompanyKey(env.DEFAULT_BRAND, "MADHAV");
		const brand = resolveBrandForRequest(request, defaultBrandKey);

		try {
			// 1. Dynamic Brand PWA Manifest
			if (pathname === "/manifest.json") {
				return new Response(JSON.stringify(buildManifestJson(brand), null, 2), {
					headers: {
						"Content-Type": "application/manifest+json; charset=utf-8",
						"Cache-Control": "no-cache, must-revalidate",
					},
				});
			}

			// 2. Dynamic Brand Service Worker
			if (pathname === "/sw.js") {
				return new Response(buildServiceWorkerJs(brand.key), {
					headers: {
						"Content-Type": "application/javascript; charset=utf-8",
						"Cache-Control": "no-cache, no-store, must-revalidate",
					},
				});
			}

			// 2.5 Android APK Setup File Download (shareable via WhatsApp & Install App button)
			if (
				(pathname === "/MadhavShivomERP.apk" || pathname === "/downloads/MadhavShivomERP.apk") &&
				(request.method === "GET" || request.method === "HEAD")
			) {
				const apkReq = new Request(
					new URL("/downloads/MadhavShivomERP.apk", url.origin).toString(),
					{
						method: request.method,
						headers: request.headers,
					},
				);
				const apkRes = await env.ASSETS.fetch(apkReq);
				if (apkRes.ok) {
					const headers = new Headers(apkRes.headers);
					headers.set("Content-Type", "application/vnd.android.package-archive");
					headers.set("Content-Disposition", 'attachment; filename="MadhavShivomERP.apk"');
					headers.set("Cache-Control", "public, max-age=300");
					return new Response(request.method === "HEAD" ? null : apkRes.body, {
						status: 200,
						headers,
					});
				}
				return Response.redirect(
					"https://github.com/drshyamp19/MadahvEntpShivomSales/releases/download/latest-apk/MadhavShivomERP.apk",
					302,
				);
			}

			// 3. Health check & App Version
			if (pathname === "/api/health") {
				return jsonNoStore({ ok: true, brand: brand.key, runtime: "cloudflare-workers", buildId: APP_BUILD_ID });
			}

			if (pathname === "/api/app-version" && request.method === "GET") {
				return jsonNoStore({
					ok: true,
					versionCode: 38,
					versionName: "3.8",
					apkUrl: "/MadhavShivomERP.apk",
					releaseNotes:
						"Fixed Phone Dialer caching (v3.8): tapping Call now always opens the dialer with the newly selected party's number.",
				});
			}

			// 4. Authentication APIs
			if (pathname === "/api/auth/login" && request.method === "POST") {
				const body = (await request.json().catch(() => ({}))) as {
					identifier?: string;
					password?: string;
					mode?: "unified" | "owner" | "staff";
					rememberMe?: boolean;
				};
				const mode = body.mode || "unified";
				const authCo = normalizeCompanyKey(url.searchParams.get("co"), defaultBrandKey);
				const stub = getLedgerStub(authCo);
				let res = await stub.authenticateUser(
					authCo,
					body.identifier || "",
					body.password || "",
					mode,
				);

				// If not found in active brand's DO staff list, also check the other brand's DO (shared enterprise login)
				if (!res.ok) {
					const altCo: CompanyKey = authCo === "MADHAV" ? "SHIVOM" : "MADHAV";
					const altRes = await getLedgerStub(altCo).authenticateUser(
						altCo,
						body.identifier || "",
						body.password || "",
						mode,
					);
					if (altRes.ok) res = altRes;
				}

				if (!res.ok) {
					return jsonNoStore({ ok: false, error: res.error }, 401);
				}

				const rememberMe = body.rememberMe !== false;
				const sid = crypto.randomUUID();
				const meta = getClientDeviceMeta(request);
				await getLedgerStub("MADHAV")
					.registerAuthSession(
						sid,
						res.user.id,
						res.user.name,
						meta.deviceLabel,
						meta.userAgent,
						meta.ip,
					)
					.catch(() => {});
				const token = await signSessionToken(res.user, getAuthSecret(env.AUTH_SECRET), rememberMe, sid);
				const maxAge = rememberMe ? 3650 * 24 * 60 * 60 : 365 * 24 * 60 * 60;
				const isHttps = url.protocol === "https:";
				const cookie = `erp_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isHttps ? "; Secure" : ""}`;

				return jsonNoStore(
					{
						ok: true,
						token,
						user: res.user,
						defaultCompany: defaultBrandKey,
					},
					200,
					{ "Set-Cookie": cookie },
				);
			}

			if (pathname === "/api/fcm/register" && request.method === "POST") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				const body = (await request.json().catch(() => ({}))) as { token?: string };
				const fcmToken = body.token?.trim();
				if (!fcmToken) return jsonNoStore({ ok: false, error: "Missing FCM token" }, 400);

				const staffName = session.name;
				await Promise.allSettled([
					getLedgerStub("MADHAV").saveFcmToken(fcmToken, staffName),
					getLedgerStub("SHIVOM").saveFcmToken(fcmToken, staffName),
				]);
				return jsonNoStore({ ok: true, registered: true });
			}

			if (pathname === "/api/auth/logout" && request.method === "POST") {
				const session = await requireSession(request);
				if (session?.sid) {
					await getLedgerStub("MADHAV")
						.revokeAuthSession(session.id, session.sid)
						.catch(() => {});
				}
				return jsonNoStore({ ok: true }, 200, {
					"Set-Cookie": "erp_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0",
				});
			}

			if (pathname === "/api/auth/change-password" && request.method === "POST") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				const body = (await request.json().catch(() => ({}))) as {
					currentPassword?: string;
					newPassword?: string;
				};
				const authCo = normalizeCompanyKey(url.searchParams.get("co"), defaultBrandKey);
				const primaryRes = await getLedgerStub(authCo).changeOwnPassword(
					session.id,
					session.mobile,
					body.currentPassword || "",
					body.newPassword || "",
				);
				if (!primaryRes.ok) {
					return jsonNoStore({ ok: false, error: primaryRes.error || "Update failed" }, 400);
				}
				const altCo: CompanyKey = authCo === "MADHAV" ? "SHIVOM" : "MADHAV";
				await getLedgerStub(altCo)
					.changeOwnPassword(
						session.id,
						session.mobile,
						body.currentPassword || "",
						body.newPassword || "",
					)
					.catch(() => {});
				return jsonNoStore({ ok: true });
			}

			if (pathname === "/api/auth/forgot-password" && request.method === "POST") {
				const body = (await request.json().catch(() => ({}))) as { identifier?: string };
				const identifier = String(body.identifier || "").trim();
				if (!identifier) {
					return jsonNoStore({ ok: false, error: "Please enter your registered Mobile Number or Username." }, 400);
				}

				let resolved = await getLedgerStub("MADHAV").resolveStaffForReset("MADHAV", identifier);
				if (!resolved.ok) {
					resolved = await getLedgerStub("SHIVOM").resolveStaffForReset("SHIVOM", identifier);
				}
				if (!resolved.ok) {
					return jsonNoStore({ ok: false, error: resolved.error }, 404);
				}

				const otpRes = await getLedgerStub("MADHAV").issuePasswordResetOtp(
					resolved.user.mobile,
					resolved.user.name,
				);
				if (!otpRes.ok) {
					return jsonNoStore(
						{
							ok: false,
							error: otpRes.error || "Failed to send OTP.",
							retryAfterSec: otpRes.retryAfterSec,
						},
						otpRes.retryAfterSec ? 429 : 400,
					);
				}

				const wakePromise = getMergedFcmTokenEntries()
					.then((entries) => {
						const tokens = Array.from(new Set(entries.map((e) => e.token)));
						return sendFcmDataSignal(tokens, { type: "sms_wake", company: "MADHAV" });
					})
					.catch(() => {});
				if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(wakePromise);

				return jsonNoStore({
					ok: true,
					maskedMobile: otpRes.maskedMobile,
					message: `OTP sent to ${otpRes.maskedMobile} via Madhav SMS Gateway.`,
				});
			}

			if (pathname === "/api/auth/reset-password" && request.method === "POST") {
				const body = (await request.json().catch(() => ({}))) as {
					identifier?: string;
					otp?: string;
					newPassword?: string;
				};
				const identifier = String(body.identifier || "").trim();
				const otp = String(body.otp || "").replace(/\D/g, "");
				const newPassword = String(body.newPassword || "").trim();

				if (!identifier) {
					return jsonNoStore({ ok: false, error: "Mobile Number or Username is required." }, 400);
				}
				if (otp.length !== 6) {
					return jsonNoStore({ ok: false, error: "Please enter the 6-digit OTP." }, 400);
				}
				if (newPassword.length < 4) {
					return jsonNoStore({ ok: false, error: "New password/PIN must be at least 4 characters." }, 400);
				}

				const madhavRes = await getLedgerStub("MADHAV").resolveStaffForReset("MADHAV", identifier);
				const shivomRes = await getLedgerStub("SHIVOM").resolveStaffForReset("SHIVOM", identifier);
				const primaryUser = madhavRes.ok ? madhavRes.user : shivomRes.ok ? shivomRes.user : null;
				if (!primaryUser) {
					return jsonNoStore({ ok: false, error: "Account not found." }, 404);
				}

				const verifyRes = await getLedgerStub("MADHAV").verifyPasswordResetOtp(
					primaryUser.mobile,
					otp,
				);
				if (!verifyRes.ok) {
					return jsonNoStore({ ok: false, error: verifyRes.error || "Invalid OTP." }, 400);
				}

				const updates: Promise<{ ok: boolean; error?: string }>[] = [];
				if (madhavRes.ok) {
					updates.push(
						getLedgerStub("MADHAV").applyPasswordReset(
							madhavRes.user.id,
							madhavRes.user.mobile,
							newPassword,
						),
					);
				}
				if (shivomRes.ok) {
					updates.push(
						getLedgerStub("SHIVOM").applyPasswordReset(
							shivomRes.user.id,
							shivomRes.user.mobile,
							newPassword,
						),
					);
				}
				const results = await Promise.all(updates);
				if (!results.some((r) => r.ok)) {
					return jsonNoStore({ ok: false, error: "Failed to update password." }, 500);
				}

				return jsonNoStore({ ok: true, message: "Password/PIN reset successfully. You can now sign in." });
			}

			if (pathname === "/api/auth/me" && request.method === "GET") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				const authCo = normalizeCompanyKey(url.searchParams.get("co"), defaultBrandKey);
				const otherAuthCo: CompanyKey = authCo === "MADHAV" ? "SHIVOM" : "MADHAV";
				let liveStatus = await getLedgerStub(authCo).getStaffMemberStatus(
					session.id,
					session.mobile,
				);
				if (!liveStatus) {
					liveStatus = await getLedgerStub(otherAuthCo)
						.getStaffMemberStatus(session.id, session.mobile)
						.catch(() => null);
				}
				if (liveStatus && !liveStatus.active) {
					return deactivatedAccountResponse();
				}
				const meta = getClientDeviceMeta(request);
				const authStub = getLedgerStub("MADHAV");
				let activeSid = session.sid || "";
				if (activeSid) {
					const chk = await authStub
						.touchAndCheckAuthSession(
							activeSid,
							session.id,
							session.name,
							meta.deviceLabel,
							meta.userAgent,
							meta.ip,
							Number(session.iat || 0) * 1000,
						)
						.catch(() => ({ ok: true, revoked: false }));
					if (chk.revoked) {
						return jsonNoStore(
							{ ok: false, error: "Session logged out from another device" },
							401,
							{ "Set-Cookie": "erp_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0" },
						);
					}
				} else {
					const revokedLegacy = await authStub
						.isTokenRevokedByTimestamp(session.id, Number(session.iat || 0) * 1000)
						.catch(() => false);
					if (revokedLegacy) {
						return jsonNoStore(
							{ ok: false, error: "Session logged out from another device" },
							401,
							{ "Set-Cookie": "erp_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0" },
						);
					}
					activeSid = crypto.randomUUID();
					await authStub
						.registerAuthSession(
							activeSid,
							session.id,
							session.name,
							meta.deviceLabel,
							meta.userAgent,
							meta.ip,
						)
						.catch(() => {});
				}
				const liveUser = liveStatus?.user;
				const liveRole = liveUser?.role || session.role;
				const liveIsAdmin =
					liveUser?.id === "SP00" || liveRole === "Owner" || liveRole === "Admin"
						? true
						: liveUser
							? false
							: session.isAdmin;
				const nextUser = {
					id: liveUser?.id || session.id,
					name: liveUser?.name || session.name,
					mobile: liveUser?.mobile || session.mobile,
					role: liveRole,
					area: liveUser?.area || session.area,
					allowCash:
						liveUser && typeof liveUser.allowCash !== "undefined"
							? Boolean(liveUser.allowCash)
							: session.allowCash,
					isAdmin: liveIsAdmin,
				};
				// Sliding refresh: re-sign token for 10 years on every app resume, preserving sid
				const refreshedToken = await signSessionToken(
					nextUser,
					getAuthSecret(env.AUTH_SECRET),
					true,
					activeSid,
				);
				const maxAge = 3650 * 24 * 60 * 60;
				const isHttps = url.protocol === "https:";
				const cookie = `erp_session=${encodeURIComponent(refreshedToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isHttps ? "; Secure" : ""}`;
				return jsonNoStore(
					{ ok: true, user: nextUser, token: refreshedToken, sid: activeSid },
					200,
					{ "Set-Cookie": cookie },
				);
			}

			if (pathname === "/api/auth/sessions" && request.method === "GET") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				if (!(await isSessionActive(session, defaultBrandKey, request))) {
					return jsonNoStore({ ok: false, error: "Session expired or logged out" }, 401);
				}
				const sessions = await getLedgerStub("MADHAV").listAuthSessions(session.id);
				return jsonNoStore({
					ok: true,
					currentSid: session.sid || "",
					sessions,
				});
			}

			if (pathname === "/api/auth/sessions/revoke" && request.method === "POST") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				if (!(await isSessionActive(session, defaultBrandKey, request))) {
					return jsonNoStore({ ok: false, error: "Session expired or logged out" }, 401);
				}
				const body = (await request.json().catch(() => ({}))) as { sid?: string };
				const targetSid = String(body.sid || "").trim();
				if (!targetSid) return jsonNoStore({ ok: false, error: "Session id is required" }, 400);
				if (session.sid && targetSid === session.sid) {
					return jsonNoStore({ ok: false, error: "Use Logout button to sign out current device" }, 400);
				}
				await getLedgerStub("MADHAV").revokeAuthSession(session.id, targetSid);
				return jsonNoStore({ ok: true });
			}

			if (pathname === "/api/auth/sessions/revoke-others" && request.method === "POST") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				if (!(await isSessionActive(session, defaultBrandKey, request))) {
					return jsonNoStore({ ok: false, error: "Session expired or logged out" }, 401);
				}
				const meta = getClientDeviceMeta(request);
				const keepSid = session.sid || crypto.randomUUID();
				const authStub = getLedgerStub("MADHAV");
				if (!session.sid) {
					await authStub.registerAuthSession(
						keepSid,
						session.id,
						session.name,
						meta.deviceLabel,
						meta.userAgent,
						meta.ip,
					);
				}
				const res = await authStub.revokeOtherAuthSessions(session.id, keepSid);
				return jsonNoStore({ ok: true, revokedCount: res.revokedCount });
			}

			// 5. Public Document Viewer API (?view=...) — dealer docs public, summary requires auth
			if (pathname === "/api/public/view" && request.method === "GET") {
				const co = normalizeCompanyKey(url.searchParams.get("co"), brand.key);
				const viewType = url.searchParams.get("view") || "";
				if (!viewType) return jsonNoStore({ ok: false, error: "Missing view parameter" }, 400);
				if (viewType === "summary") {
					const session = await requireSession(request);
					if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				}
				const id = url.searchParams.get("id");
				const partyId = url.searchParams.get("partyId");
				const date = url.searchParams.get("date");

				const result = await getLedgerStub(co).getPublicDocument(co, viewType, id, partyId, date);
				return jsonNoStore({ ok: result.found, ...result }, result.found ? 200 : 404);
			}

			// 5.5 Live Bill Verification Page (/verify or /v)
			if ((pathname === "/verify" || pathname === "/v") && request.method === "GET") {
				const rawCo = url.searchParams.get("c") || url.searchParams.get("co");
				const coParam = rawCo === "S" ? "SHIVOM" : rawCo === "M" ? "MADHAV" : rawCo;
				const co = normalizeCompanyKey(coParam, brand.key);
				const viewType = url.searchParams.get("t") || url.searchParams.get("type") || "invoice";
				const id =
					url.searchParams.get("i") ||
					url.searchParams.get("id") ||
					url.searchParams.get("bill") ||
					"";
				const coBrand = BRANDS[co];
				const companyName = co === "SHIVOM" ? "SHIVOM SALES & SERVICES" : "MADHAV ENTERPRISES";
				const companySub = coBrand.addressLine;
				const themeColor = co === "SHIVOM" ? "#0f766e" : "#0284c7";

				let result: Awaited<ReturnType<DurableObjectStub<ErpLedgerDO>["getPublicDocument"]>> | null =
					null;
				if (id) {
					result = await getLedgerStub(co).getPublicDocument(co, viewType, id, null, null);
				}

				if (result && result.found && (result.order || result.collection || result.creditNote || result.replacement)) {
					const ord = result.order;
					const col = result.collection;
					const cn = result.creditNote;
					const rep = result.replacement;
					const docNo = ord
						? asText(ord.memoNo || ord.orderNo || ord.id || id, id)
						: cn
							? asText(cn.cnNo || cn.id || id, id)
							: rep
								? asText(rep.repNo || rep.id || id, id)
								: asText(col?.receiptNo || col?.id || id, id);
					const docDate = asText(ord?.date || cn?.date || rep?.date || col?.date || "-", "-");
					const partyName = asText(
						result.party?.name || ord?.partyName || cn?.partyName || rep?.partyName || col?.partyName || "Customer",
						"Customer",
					);
					let amountVal = Number(
						ord?.roundedGrandTotal || ord?.grandTotal || ord?.totalAmt || cn?.totalCreditAmt || rep?.rateDiffTotal || col?.amount || 0,
					);
					if (ord && Array.isArray(ord.items) && ord.items.length > 0 && !ord.roundedGrandTotal && !ord.grandTotal) {
						const hasDispatch =
							ord.items.some((it) => Number((it as Record<string, unknown>).dispatchedQty || 0) > 0) ||
							Number(ord.dispatchedQty || 0) > 0;
						let sum = 0;
						for (const it of ord.items as Array<Record<string, unknown>>) {
							if (it.isFoc) continue;
							const q = hasDispatch ? Number(it.dispatchedQty || 0) : Number(it.qty || 0);
							const r = Number(it.rate || 0);
							sum += q * r;
						}
						if (sum > 0) amountVal = sum;
					}
					const formattedAmt = rep && amountVal === 0
						? `1-to-1 Exchange (${Number(rep.qty || 0)} pcs) • ₹0.00`
						: `₹${amountVal.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
					const docStatus = cn
						? asText(cn.returnCondition ? `Verified (${cn.returnCondition})` : "Verified", "Verified")
						: rep
							? asText(rep.status || "Approved", "Approved")
							: asText(ord?.status || col?.status || "Verified", "Verified");
					const docTitle = cn
						? "Verified Official Credit Note"
						: rep
							? "Verified Replacement Slip"
							: "Verified Official Bill";
					const badgeText = cn
						? "VERIFIED OFFICIAL CREDIT NOTE"
						: rep
							? "VERIFIED REPLACEMENT SLIP"
							: "VERIFIED OFFICIAL BILL";
					const dateLabel = cn ? "Credit Note Date" : rep ? "Slip Date" : "Bill Date";
					const amountLabel = cn ? "Credit Amount" : rep ? "Exchange / Diff" : "Bill Amount";

					const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${docTitle} — ${escapeHtmlAttr(companyName)}</title>
<style>
  body { margin:0; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background:#f1f5f9; color:#0f172a; display:flex; align-items:center; justify-content:center; min-height:100vh; padding:16px; box-sizing:border-box; }
  .card { background:#fff; max-width:440px; width:100%; border-radius:14px; box-shadow:0 10px 28px rgba(15,23,42,0.10); overflow:hidden; border:1px solid #e2e8f0; }
  .top { background:${themeColor}; color:#fff; padding:20px; text-align:center; }
  .top h1 { margin:0; font-size:18px; letter-spacing:0.4px; }
  .top p { margin:4px 0 0; font-size:12px; opacity:0.9; }
  .badge { margin:20px auto 12px; width:fit-content; display:flex; align-items:center; gap:8px; background:#ecfdf5; color:#15803d; border:1.5px solid #86efac; padding:8px 16px; border-radius:999px; font-weight:800; font-size:14px; }
  .tick { width:22px; height:22px; border-radius:50%; background:#16a34a; color:#fff; display:inline-flex; align-items:center; justify-content:center; font-size:13px; font-weight:900; }
  .rows { padding:8px 22px 22px; }
  .row { display:flex; justify-content:space-between; gap:12px; padding:10px 0; border-bottom:1px dashed #e2e8f0; font-size:13.5px; }
  .row:last-child { border-bottom:none; }
  .lbl { color:#64748b; font-weight:600; }
  .val { color:#0f172a; font-weight:700; text-align:right; }
  .amt { color:${themeColor}; font-size:16px; font-weight:800; }
  .foot { background:#f8fafc; padding:12px 18px; text-align:center; font-size:11.5px; color:#64748b; border-top:1px solid #e2e8f0; }
</style>
</head>
<body>
  <div class="card">
    <div class="top">
      <h1>${escapeHtmlAttr(companyName)}</h1>
      <p>${escapeHtmlAttr(companySub)}</p>
    </div>
    <div class="badge"><span class="tick">✓</span> ${badgeText}</div>
    <div class="rows">
      <div class="row"><span class="lbl">Document No.</span><span class="val">${escapeHtmlAttr(docNo)}</span></div>
      <div class="row"><span class="lbl">${dateLabel}</span><span class="val">${escapeHtmlAttr(docDate)}</span></div>
      <div class="row"><span class="lbl">Party / Dealer</span><span class="val">${escapeHtmlAttr(partyName)}</span></div>
      <div class="row"><span class="lbl">${amountLabel}</span><span class="val amt">${escapeHtmlAttr(formattedAmt)}</span></div>
      <div class="row"><span class="lbl">Record Status</span><span class="val" style="color:#16a34a;">${escapeHtmlAttr(docStatus)}</span></div>
    </div>
    <div class="foot">Authenticated live from ${escapeHtmlAttr(coBrand.shortName)} ERP Ledger.</div>
  </div>
</body>
</html>`;
					return new Response(html, {
						status: 200,
						headers: {
							"Content-Type": "text/html; charset=utf-8",
							"Cache-Control": "no-store, no-cache, must-revalidate",
						},
					});
				}

				const notFoundHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Bill Verification — ${escapeHtmlAttr(companyName)}</title>
<style>
  body { margin:0; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background:#f1f5f9; color:#0f172a; display:flex; align-items:center; justify-content:center; min-height:100vh; padding:16px; box-sizing:border-box; }
  .card { background:#fff; max-width:420px; width:100%; border-radius:14px; box-shadow:0 10px 28px rgba(15,23,42,0.10); padding:26px 22px; text-align:center; border:1px solid #fecaca; }
  .badge { display:inline-flex; align-items:center; gap:8px; background:#fef2f2; color:#b91c1c; border:1.5px solid #fca5a5; padding:8px 16px; border-radius:999px; font-weight:800; font-size:14px; margin-bottom:12px; }
  p { color:#475569; font-size:13.5px; line-height:1.5; margin:8px 0 0; }
</style>
</head>
<body>
  <div class="card">
    <div class="badge">✕ BILL NOT FOUND</div>
    <h2 style="margin:6px 0;font-size:17px;">Unable to Verify Document</h2>
    <p>No matching record was found in <strong>${escapeHtmlAttr(companyName)}</strong> ERP for ID: <code>${escapeHtmlAttr(id || "N/A")}</code>.</p>
  </div>
</body>
</html>`;
				return new Response(notFoundHtml, {
					status: 404,
					headers: {
						"Content-Type": "text/html; charset=utf-8",
						"Cache-Control": "no-store, no-cache, must-revalidate",
					},
				});
			}

			// 6. Media (Cheque / Payment Proof photos stored inside Durable Object SQLite)
			if (pathname.startsWith("/api/media/") && request.method === "GET") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				let mediaId = "";
				try {
					mediaId = decodeURIComponent(pathname.slice("/api/media/".length));
				} catch {
					return new Response("Invalid media ID", { status: 400 });
				}
				const co = normalizeCompanyKey(url.searchParams.get("co"), defaultBrandKey);
				const media = await getLedgerStub(co).getMedia(co, mediaId);
				if (!media) {
					return new Response("Not Found", { status: 404 });
				}
				return new Response(media.data, {
					status: 200,
					headers: {
						"Content-Type": media.mimeType,
						"Cache-Control": "private, max-age=31536000, immutable",
					},
				});
			}

			if (pathname === "/api/media" && request.method === "POST") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);

				const co = normalizeCompanyKey(url.searchParams.get("co"), defaultBrandKey);
				const body = (await request.json().catch(() => null)) as {
					id?: string;
					dataUrl?: string;
					mimeType?: string;
				} | null;

				if (!body || !body.dataUrl) {
					return jsonNoStore({ ok: false, error: "Missing image dataUrl" }, 400);
				}

				const match = body.dataUrl.match(/^data:([^;]+);base64,(.+)$/);
				if (!match) {
					return jsonNoStore({ ok: false, error: "Invalid data URL format" }, 400);
				}
				const rawMime = (body.mimeType || match[1] || "image/jpeg").toLowerCase().trim();
				const allowedMimes = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp", "application/pdf"]);
				if (!allowedMimes.has(rawMime)) {
					return jsonNoStore({ ok: false, error: "Unsupported media type. Only JPEG, PNG, WebP images and PDF files are allowed." }, 400);
				}
				const mimeType = rawMime === "image/jpg" ? "image/jpeg" : rawMime;
				let bytes: Uint8Array;
				try {
					const binStr = atob(match[2]);
					bytes = new Uint8Array(binStr.length);
					for (let i = 0; i < binStr.length; i++) {
						bytes[i] = binStr.charCodeAt(i);
					}
				} catch {
					return jsonNoStore({ ok: false, error: "Invalid base64 image payload" }, 400);
				}

				const mediaId = (
					body.id || `proof_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`
				).replace(/[^a-zA-Z0-9_.-]/g, "_");
				const saved = await getLedgerStub(co).saveMedia(co, mediaId, mimeType, bytes);
				return jsonNoStore({
					ok: true,
					id: saved.id,
					size: saved.size,
					url: `/api/media/${encodeURIComponent(saved.id)}?co=${co}`,
				});
			}

			// 6b. Temporary PDF Download Relay (allows Android WebView -> Chrome Download Manager to save PDFs)
			if (pathname.startsWith("/api/pdf-temp/") && request.method === "GET") {
				let pdfId = "";
				try {
					pdfId = decodeURIComponent(pathname.slice("/api/pdf-temp/".length));
				} catch {
					return new Response("Invalid PDF ID", { status: 400 });
				}
				if (!pdfId.startsWith("pdf_")) {
					return new Response("Not Found", { status: 404 });
				}
				const co = normalizeCompanyKey(url.searchParams.get("co"), defaultBrandKey);
				const rawFn = (url.searchParams.get("fn") || "Document.pdf").replace(/[^a-zA-Z0-9._-]/g, "_");
				const fileName = rawFn.toLowerCase().endsWith(".pdf") ? rawFn : `${rawFn}.pdf`;
				const media = await getLedgerStub(co).getMedia(co, pdfId);
				if (!media || media.mimeType !== "application/pdf") {
					return new Response("Not Found", { status: 404 });
				}
				return new Response(media.data, {
					status: 200,
					headers: {
						"Content-Type": "application/pdf",
						"Content-Disposition": `attachment; filename="${fileName}"`,
						"Cache-Control": "no-store",
					},
				});
			}

			if (pathname === "/api/pdf-temp" && request.method === "POST") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);

				const co = normalizeCompanyKey(url.searchParams.get("co"), defaultBrandKey);
				const body = (await request.json().catch(() => null)) as {
					fileName?: string;
					base64?: string;
				} | null;

				if (!body || !body.base64) {
					return jsonNoStore({ ok: false, error: "Missing PDF base64 payload" }, 400);
				}

				const cleanB64 = body.base64.includes(",") ? body.base64.split(",")[1] : body.base64;
				let bytes: Uint8Array;
				try {
					const binStr = atob(cleanB64);
					bytes = new Uint8Array(binStr.length);
					for (let i = 0; i < binStr.length; i++) {
						bytes[i] = binStr.charCodeAt(i);
					}
				} catch {
					return jsonNoStore({ ok: false, error: "Invalid base64 PDF payload" }, 400);
				}

				const pdfId = `pdf_${Date.now()}_${crypto.randomUUID()}`;
				const rawFn = (body.fileName || "Document.pdf").replace(/[^a-zA-Z0-9._-]/g, "_");
				const safeFn = rawFn.toLowerCase().endsWith(".pdf") ? rawFn : `${rawFn}.pdf`;
				await getLedgerStub(co).saveMedia(co, pdfId, "application/pdf", bytes);

				return jsonNoStore({
					ok: true,
					id: pdfId,
					downloadUrl: `/api/pdf-temp/${encodeURIComponent(pdfId)}?co=${co}&fn=${encodeURIComponent(safeFn)}`,
				});
			}

			// 7. WebSocket Real-Time Live Sync (Hibernation API inside Durable Object)
			if (pathname === "/api/ws") {
				const session = await requireSession(request);
				if (!session) return new Response("Unauthorized", { status: 401 });
				if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
					return new Response("Expected Upgrade: websocket", { status: 426 });
				}
				const co = normalizeCompanyKey(url.searchParams.get("co"), defaultBrandKey);
				if (!(await isSessionActive(session, co))) {
					return new Response("Account deactivated by Owner", { status: 401 });
				}
				const doUrl = new URL(request.url);
				doUrl.searchParams.set("co", co);
				doUrl.searchParams.set("uid", session.id);
				doUrl.searchParams.set("role", session.role);
				doUrl.searchParams.set("name", session.name);
				return getLedgerStub(co).fetch(new Request(doUrl.toString(), request));
			}

			// 8. Authenticated State & CRUD APIs
			if (pathname === "/api/rev" && request.method === "GET") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				const co = normalizeCompanyKey(url.searchParams.get("co"), defaultBrandKey);
				if (!(await isSessionActive(session, co))) {
					return deactivatedAccountResponse();
				}
				const rev = await getLedgerStub(co).getCurrentRev(co);
				return jsonNoStore({ ok: true, company: co, rev });
			}

			if (pathname === "/api/state" && request.method === "GET") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				const co = normalizeCompanyKey(url.searchParams.get("co"), defaultBrandKey);
				const otherCo: CompanyKey = co === "MADHAV" ? "SHIVOM" : "MADHAV";
				const [snapshot, otherChatMessages] = await Promise.all([
					getLedgerStub(co).getSnapshot(co),
					getLedgerStub(otherCo)
						.getChatMessages(otherCo)
						.catch(() => [] as ErpRecord[]),
				]);
				if (session.id !== "SP00") {
					const cleanMob = String(session.mobile || "").trim();
					const matchInPrimary = (snapshot.salespersons || []).find(
						(u) => u.id === session.id || (cleanMob && String(u.mobile || "").trim() === cleanMob),
					);
					if (matchInPrimary) {
						if (matchInPrimary.active === false) {
							return deactivatedAccountResponse();
						}
					} else {
						const otherStatus = await getLedgerStub(otherCo)
							.getStaffMemberStatus(session.id, session.mobile)
							.catch(() => null);
						if (otherStatus && !otherStatus.active) {
							return deactivatedAccountResponse();
						}
					}
				}
				const mergedChatMap = new Map<string, ErpRecord>();
				for (const m of [...(snapshot.chatMessages || []), ...otherChatMessages]) {
					if (m && m.id) mergedChatMap.set(String(m.id), m);
				}
				const canViewBankPassbook =
					session.isAdmin ||
					isOwnerOrAccountantStaffName(session.name) ||
					String(session.role || "").toLowerCase() === "accountant";
				const mergedChatMessages = Array.from(mergedChatMap.values())
					.filter((m) => {
						const meta =
							m && typeof m.metadata === "object"
								? (m.metadata as Record<string, unknown>)
								: null;
						if (
							meta &&
							(meta.ownerAndAccountantOnly === true || meta.type === "AUTO_BANK_PASSBOOK_EOD")
						) {
							return canViewBankPassbook;
						}
						return true;
					})
					.sort((a, b) => Number(a.timestamp || 0) - Number(b.timestamp || 0));
				return jsonNoStore({
					ok: true,
					...snapshot,
					salaryProfiles: session.isAdmin ? snapshot.salaryProfiles || [] : [],
					salarySlips: session.isAdmin ? snapshot.salarySlips || [] : [],
					trash: session.isAdmin ? snapshot.trash || [] : [],
					chatMessages: mergedChatMessages,
				});
			}

			if (pathname.startsWith("/api/records/") && request.method === "POST") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);

				const col = pathname.slice("/api/records/".length);
				if (!isValidCollection(col))
					return jsonNoStore({ ok: false, error: "Invalid collection" }, 400);

				if (col === "auditLogs") {
					return jsonNoStore({ ok: false, error: "Audit logs are immutable" }, 403);
				}
				if (
					(col === "salespersons" ||
						col === "trash" ||
						col === "salaryProfiles" ||
						col === "salarySlips") &&
					!session.isAdmin
				) {
					return jsonNoStore({ ok: false, error: "Admin permission required" }, 403);
				}
				if (
					(col === "purchaseBills" ||
						col === "suppliers" ||
						col === "supplierPayments" ||
						col === "debitNotes" ||
						col === "partyNotes" ||
						col === "contraEntries") &&
					!session.isAdmin &&
					session.role !== "Accountant"
				) {
					return jsonNoStore({ ok: false, error: "Admin or Accountant permission required" }, 403);
				}
				if (
					col === "products" &&
					!session.isAdmin &&
					session.role !== "Accountant" &&
					session.role !== "Manager" &&
					session.role !== "Co-Owner"
				) {
					return jsonNoStore(
						{ ok: false, error: "Admin, Manager, or Accountant permission required to modify products" },
						403,
					);
				}
				if (
					(col === "bankDeposits" || col === "salesReturns") &&
					!session.isAdmin &&
					session.role !== "Accountant" &&
					session.role !== "Manager" &&
					session.role !== "Co-Owner"
				) {
					return jsonNoStore(
						{ ok: false, error: "Admin, Manager, or Accountant permission required" },
						403,
					);
				}

				if (col === "expenses" && !session.isAdmin) {
					const isAllowedStaff =
						session.role === "Salesperson" ||
						session.role === "Manager" ||
						session.role === "Accountant" ||
						session.role === "Co-Owner";
					if (!isAllowedStaff) {
						return jsonNoStore({ ok: false, error: "Staff permission required to record expenses" }, 403);
					}
				}

				if (col === "returnRequests") {
					const isAllowedStaff =
						session.isAdmin ||
						session.role === "Salesperson" ||
						session.role === "Manager" ||
						session.role === "Accountant" ||
						session.role === "Co-Owner";
					if (!isAllowedStaff) {
						return jsonNoStore({ ok: false, error: "Staff permission required to submit return requests" }, 403);
					}
				}

				if (col === "replacements") {
					const isAllowedStaff =
						session.isAdmin ||
						session.role === "Salesperson" ||
						session.role === "Manager" ||
						session.role === "Accountant" ||
						session.role === "Co-Owner";
					if (!isAllowedStaff) {
						return jsonNoStore({ ok: false, error: "Staff permission required to submit replacement requests" }, 403);
					}
				}

				const co = normalizeCompanyKey(url.searchParams.get("co"), defaultBrandKey);
				if (!(await isSessionActive(session, co))) {
					return deactivatedAccountResponse();
				}
				const item = (await request.json().catch(() => null)) as ErpRecord | null;
				if (!item || !item.id)
					return jsonNoStore({ ok: false, error: "Record id is required" }, 400);

				if (
					col === "collections" ||
					col === "bankDeposits" ||
					col === "cashHandovers" ||
					col === "expenses" ||
					col === "supplierPayments" ||
					col === "contraEntries"
				) {
					const amt = Number(item.amount);
					if (!Number.isFinite(amt) || amt <= 0) {
						return jsonNoStore(
							{ ok: false, error: "Amount must be a positive number greater than 0" },
							400,
						);
					}
				}
				if (
					col === "orders" ||
					col === "purchaseBills" ||
					col === "salesReturns" ||
					col === "partyNotes" ||
					col === "debitNotes"
				) {
					const rawTotal =
						item.totalAmt !== undefined
							? item.totalAmt
							: item.totalCreditAmt !== undefined
								? item.totalCreditAmt
								: item.total !== undefined
									? item.total
									: item.amount !== undefined
										? item.amount
										: 0;
					const totalVal = Number(rawTotal);
					if (!Number.isFinite(totalVal) || totalVal < 0) {
						return jsonNoStore(
							{ ok: false, error: "Total amount must be a valid non-negative number" },
							400,
						);
					}
				}

				if (
					col === "collections" &&
					item.mode === "Cash" &&
					!session.allowCash &&
					!session.isAdmin
				) {
					return jsonNoStore(
						{ ok: false, error: "Cash collection restricted for this staff account" },
						403,
					);
				}

				if (
					col === "expenses" &&
					!session.allowCash &&
					!session.isAdmin &&
					(item.mode === "Cash" || item.status === "Adjusted")
				) {
					return jsonNoStore(
						{ ok: false, error: "Cash expense or cash-collection deduction is restricted for this account" },
						403,
					);
				}

				if (
					col === "supplierPayments" &&
					item.mode === "Cash" &&
					!session.allowCash &&
					!session.isAdmin
				) {
					return jsonNoStore(
						{ ok: false, error: "Cash supplier payment is restricted for this account" },
						403,
					);
				}

				if (col === "cashHandovers") {
					const reqStatus = String(item.status || "").trim();
					const toStaff = String(item.toStaffName || "").trim().toUpperCase();
					const myName = String(session.name || "").trim().toUpperCase();
					const canAccept =
						session.isAdmin ||
						session.role === "Owner" ||
						session.role === "Co-Owner" ||
						session.role === "Manager" ||
						session.role === "Accountant" ||
						(myName && toStaff.includes(myName));
					if ((reqStatus === "Accepted" || reqStatus === "Received") && !canAccept) {
						return jsonNoStore(
							{ ok: false, error: "Only recipient or Owner/Manager can accept cash handovers" },
							403,
						);
					}
				}

				if (col === "chatMessages") {
					if ((item.isBot || item.senderId === "ERP_BOT") && session.isAdmin) {
						item.senderId = "ERP_BOT";
						item.senderName = (item.senderName as string) || session.name;
						item.senderRole = (item.senderRole as string) || "System Bot";
					} else {
						item.isBot = false;
						item.senderId = session.id;
						item.senderName = session.name;
						item.senderRole = session.role;
					}
					if (!item.channel) item.channel = co;
					if (!item.timestamp) item.timestamp = Date.now();
					if (!item.createdAt) item.createdAt = new Date().toISOString();
				}

				if (col === "expenses") {
					if (!session.isAdmin) {
						if (!item.staff) item.staff = session.name;
						item.status = "Pending";
						item.submittedBy = session.name;
						item.submittedRole = session.role;
					}
					if (!item.createdAt) item.createdAt = new Date().toISOString();
				}

				if (col === "returnRequests") {
					const qty = Number(item.qty);
					const rate = Number(item.rate);
					if (!Number.isFinite(qty) || qty <= 0) {
						return jsonNoStore({ ok: false, error: "Return quantity must be greater than 0" }, 400);
					}
					if (!Number.isFinite(rate) || rate < 0) {
						return jsonNoStore({ ok: false, error: "Return rate must be a valid non-negative number" }, 400);
					}
					if (!session.isAdmin) {
						item.status = "Pending";
						item.submittedBy = session.name;
						item.submittedById = session.id;
						item.submittedRole = session.role;
						delete item.approvedBy;
						delete item.approvedAt;
						delete item.rejectedBy;
						delete item.rejectedAt;
						delete item.creditNoteId;
						delete item.cnNo;
					}
					if (!item.createdAt) item.createdAt = new Date().toISOString();
				}

				if (col === "replacements") {
					const qty = Number(item.qty);
					if (!Number.isFinite(qty) || qty <= 0) {
						return jsonNoStore({ ok: false, error: "Replacement quantity must be greater than 0" }, 400);
					}
					if (!session.isAdmin) {
						item.status = "Pending";
						item.submittedBy = session.name;
						item.submittedById = session.id;
						item.submittedRole = session.role;
						delete item.approvedBy;
						delete item.approvedAt;
						delete item.rejectedBy;
						delete item.rejectedAt;
						delete item.sentToCompanyAt;
						delete item.settledAt;
					}
					if (!item.createdAt) item.createdAt = new Date().toISOString();
				}

				const result = await getLedgerStub(co).upsertRecord(
					co,
					col,
					item,
					session.name,
					session.isAdmin,
					session.role,
				);
				if (result.locked) {
					return jsonNoStore(
						{ ok: false, error: result.error || "Period is locked by Owner" },
						423,
					);
				}
				if (result.forbidden) {
					return jsonNoStore(
						{ ok: false, error: result.error || "Action forbidden for your role" },
						403,
					);
				}
				if (col === "chatMessages") {
					const otherCo: CompanyKey = co === "MADHAV" ? "SHIVOM" : "MADHAV";
					await getLedgerStub(otherCo)
						.upsertRecord(otherCo, col, item, session.name, session.isAdmin, session.role)
						.catch((err: unknown) => {
							console.error(
								JSON.stringify({
									message: "chat_cross_sync_failed",
									action: "upsert",
									otherCo,
									id: item.id,
									error: err instanceof Error ? err.message : String(err),
								}),
							);
						});
				}
				if (col === "chatMessages") {
					const isBot = Boolean(item.isBot || item.senderId === "ERP_BOT");
					const senderLabel = isBot
						? asText(item.senderName, "Staff") || "Staff"
						: `💬 ${asText(item.senderName || session.name, "Team Member") || "Team Member"}`;
					const msgText = asText(item.text || item.message, "New message received") || "New message received";
					const preview = msgText.length > 120 ? `${msgText.slice(0, 117)}...` : msgText;

					const pushPromise = (async () => {
						try {
							const [mTokens, sTokens] = await Promise.all([
								getLedgerStub("MADHAV").getFcmTokens(),
								getLedgerStub("SHIVOM").getFcmTokens(),
							]);
							const uniqueTokens = Array.from(new Set([...mTokens, ...sTokens]));
							if (uniqueTokens.length > 0) {
								const meta =
									item.metadata && typeof item.metadata === "object"
										? (item.metadata as Record<string, unknown>)
										: {};
								await sendFcmPushNotification(uniqueTokens, {
									title: senderLabel,
									body: preview,
									data: {
										type: "chat",
										company: co,
										id: String(item.id || ""),
										tabCategory: String(meta.tabCategory || "FIELD_WORK"),
									},
								});
							}
						} catch (pushErr) {
							console.error("Async FCM push failed:", pushErr);
						}
					})();

					if (ctx && typeof ctx.waitUntil === "function") {
						ctx.waitUntil(pushPromise);
					} else {
						await pushPromise;
					}
				}
				return jsonNoStore({ ok: true, ...result });
			}

			if (pathname === "/api/return-requests/approve" && request.method === "POST") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				if (!session.isAdmin) {
					return jsonNoStore(
						{ ok: false, error: "Only Owner Admin can approve Return Requests" },
						403,
					);
				}
				const body = (await request.json().catch(() => null)) as {
					reqId?: string;
					rate?: number;
					cnRec?: ErpRecord | null;
				} | null;
				const reqId = String(body?.reqId || "").trim();
				if (!reqId) {
					return jsonNoStore({ ok: false, error: "Return request id is required" }, 400);
				}
				const co = normalizeCompanyKey(url.searchParams.get("co"), defaultBrandKey);
				const result = await getLedgerStub(co).approveReturnRequest(
					co,
					reqId,
					body?.cnRec || null,
					Number(body?.rate || 0),
					session.name,
					session.role,
				);
				if (result.locked) {
					return jsonNoStore(
						{ ok: false, error: result.error || "Period is locked by Owner" },
						423,
					);
				}
				if (!result.ok) {
					return jsonNoStore(
						{ ok: false, error: result.error || "Failed to approve return request" },
						result.error === "Return request not found" ? 404 : 400,
					);
				}
				return jsonNoStore(result);
			}

			if (pathname === "/api/orders/cancel-bill" && request.method === "POST") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				if (!session.isAdmin) {
					return jsonNoStore(
						{ ok: false, error: "Only Owner Admin can cancel a bill" },
						403,
					);
				}
				const body = (await request.json().catch(() => null)) as {
					orderId?: string;
					reason?: string;
					forceConfirm?: boolean;
				} | null;
				const orderId = String(body?.orderId || "").trim();
				const reason = String(body?.reason || "").trim();
				if (!orderId) {
					return jsonNoStore({ ok: false, error: "Order id is required" }, 400);
				}
				if (!reason) {
					return jsonNoStore({ ok: false, error: "Cancellation reason is required" }, 400);
				}
				const co = normalizeCompanyKey(url.searchParams.get("co"), defaultBrandKey);
				const result = await getLedgerStub(co).cancelOrderBill(
					co,
					orderId,
					reason,
					Boolean(body?.forceConfirm),
					session.name,
					session.id || "",
					session.role || "Owner",
				);
				if (result.locked) {
					return jsonNoStore(
						{ ok: false, error: result.error || "Period is locked by Owner" },
						423,
					);
				}
				if (!result.ok) {
					return jsonNoStore(
						result,
						result.error === "Order not found" ? 404 : 400,
					);
				}
				return jsonNoStore(result);
			}

			if (pathname === "/api/orders/hold" && request.method === "POST") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				const body = (await request.json().catch(() => null)) as {
					orderId?: string;
					hold?: boolean;
					reason?: string;
				} | null;
				const orderId = String(body?.orderId || "").trim();
				if (!orderId) {
					return jsonNoStore({ ok: false, error: "Order id is required" }, 400);
				}
				const hold = Boolean(body?.hold);
				const reason = String(body?.reason || "").trim();
				const co = normalizeCompanyKey(url.searchParams.get("co"), defaultBrandKey);
				if (!(await isSessionActive(session, co))) {
					return deactivatedAccountResponse();
				}
				const result = await getLedgerStub(co).setOrderHoldStatus(
					co,
					orderId,
					hold,
					reason,
					session.name,
					session.id || "",
					session.role || (session.isAdmin ? "Owner" : "Salesperson"),
					Boolean(session.isAdmin),
				);
				if (result.forbidden) {
					return jsonNoStore(
						{ ok: false, error: result.error || "Forbidden" },
						403,
					);
				}
				if (!result.ok) {
					return jsonNoStore(
						result,
						result.error === "Order not found" ? 404 : 400,
					);
				}
				return jsonNoStore(result);
			}

			if (pathname === "/api/party-edit-requests/decide" && request.method === "POST") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				if (!session.isAdmin) {
					return jsonNoStore(
						{ ok: false, error: "Only Owner Admin can approve or reject party edit requests" },
						403,
					);
				}
				const body = (await request.json().catch(() => null)) as {
					reqId?: string;
					decision?: string;
					reason?: string;
				} | null;
				const reqId = String(body?.reqId || "").trim();
				const decision = body?.decision === "Approved" || body?.decision === "Rejected" ? body.decision : null;
				if (!reqId || !decision) {
					return jsonNoStore(
						{ ok: false, error: "Request id and valid decision (Approved/Rejected) are required" },
						400,
					);
				}
				const co = normalizeCompanyKey(url.searchParams.get("co"), defaultBrandKey);
				const result = await getLedgerStub(co).decidePartyEditRequest(
					co,
					reqId,
					decision,
					session.name,
					session.isAdmin,
					session.role,
					String(body?.reason || ""),
				);
				if (result.forbidden) {
					return jsonNoStore(
						{ ok: false, error: result.error || "Forbidden" },
						403,
					);
				}
				if (!result.ok) {
					return jsonNoStore(
						{ ok: false, error: result.error || "Failed to process party edit request" },
						result.error === "Party edit request not found" ? 404 : 400,
					);
				}
				return jsonNoStore(result);
			}

			if (pathname === "/api/trash/restore" && request.method === "POST") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				if (!session.isAdmin) {
					return jsonNoStore(
						{ ok: false, error: "Only Owner can restore items from Trash" },
						403,
					);
				}
				const body = (await request.json().catch(() => null)) as { id?: string } | null;
				const id = String(body?.id || "").trim();
				if (!id) return jsonNoStore({ ok: false, error: "Missing trash record id" }, 400);
				const co = normalizeCompanyKey(url.searchParams.get("co"), defaultBrandKey);
				const result = await getLedgerStub(co).restoreFromTrash(co, id, session.name);
				if (result.locked) {
					return jsonNoStore(
						{ ok: false, error: result.error || "Period is locked by Owner" },
						423,
					);
				}
				if (!result.restored) {
					return jsonNoStore({ ok: false, error: "Trash item not found" }, 404);
				}
				return jsonNoStore({ ok: true, ...result });
			}

			if (pathname.startsWith("/api/records/") && request.method === "DELETE") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);

				const rest = pathname.slice("/api/records/".length);
				const slashIdx = rest.indexOf("/");
				if (slashIdx <= 0) return jsonNoStore({ ok: false, error: "Missing record id" }, 400);

				const col = rest.slice(0, slashIdx);
				let id = "";
				try {
					id = decodeURIComponent(rest.slice(slashIdx + 1));
				} catch {
					return jsonNoStore({ ok: false, error: "Invalid record id" }, 400);
				}
				if (!isValidCollection(col) || !id)
					return jsonNoStore({ ok: false, error: "Invalid collection or id" }, 400);

				const canAccountantDelete =
					session.role === "Accountant" &&
					(col === "expenses" ||
						col === "bankDeposits" ||
						col === "purchaseBills" ||
						col === "supplierPayments" ||
						col === "debitNotes" ||
						col === "partyNotes" ||
						col === "contraEntries");
				if (ADMIN_DELETE_COLLECTIONS.has(col) && !session.isAdmin && !canAccountantDelete) {
					return jsonNoStore(
						{ ok: false, error: "Admin permission required to delete records" },
						403,
					);
				}

				const co = normalizeCompanyKey(url.searchParams.get("co"), defaultBrandKey);
				if (!(await isSessionActive(session, co))) {
					return deactivatedAccountResponse();
				}
				const result = await getLedgerStub(co).deleteRecord(
					co,
					col,
					id,
					session.name,
					session.id,
					session.isAdmin,
				);
				if (result.locked) {
					return jsonNoStore(
						{ ok: false, error: result.error || "Period is locked by Owner" },
						423,
					);
				}
				if (result.forbidden) {
					return jsonNoStore(
						{ ok: false, error: result.error || "Action forbidden for your role" },
						403,
					);
				}
				if (col === "chatMessages") {
					const otherCo: CompanyKey = co === "MADHAV" ? "SHIVOM" : "MADHAV";
					await getLedgerStub(otherCo)
						.deleteRecord(otherCo, col, id, session.name, session.id, session.isAdmin)
						.catch((err: unknown) => {
							console.error(
								JSON.stringify({
									message: "chat_cross_sync_failed",
									action: "delete",
									otherCo,
									id,
									error: err instanceof Error ? err.message : String(err),
								}),
							);
						});
				}
				return jsonNoStore({ ok: true, ...result });
			}

			if (pathname === "/api/sms/status" && request.method === "GET") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				const co = normalizeCompanyKey(url.searchParams.get("co"), defaultBrandKey);
				const includeAll = url.searchParams.get("all") === "1";
				if (includeAll) {
					const [madhav, shivom] = await Promise.all([
						getLedgerStub("MADHAV").getSmsStatus("MADHAV"),
						getLedgerStub("SHIVOM").getSmsStatus("SHIVOM"),
					]);
					return jsonNoStore({
						ok: true,
						activeCompany: co,
						isAdmin: session.isAdmin,
						madhav,
						shivom,
					});
				}
				const status = await getLedgerStub(co).getSmsStatus(co);
				return jsonNoStore({ ok: true, company: co, isAdmin: session.isAdmin, ...status });
			}

			if (pathname === "/api/sms/config" && request.method === "POST") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				if (!session.isAdmin && session.role !== "Owner") {
					return jsonNoStore({ ok: false, error: "Only Owner / Admin can change SMS Gateway settings" }, 403);
				}
				const co = normalizeCompanyKey(url.searchParams.get("co"), defaultBrandKey);
				const patch = (await request.json().catch(() => null)) as Partial<SmsGatewayConfig> | null;
				if (!patch) return jsonNoStore({ ok: false, error: "Invalid config payload" }, 400);
				const result = await getLedgerStub(co).updateSmsConfig(co, patch, session.name);
				const wakePromise = getMergedFcmTokenEntries()
					.then((entries) => {
						const tokens = Array.from(new Set(entries.map((e) => e.token)));
						return sendFcmDataSignal(tokens, { type: "sms_wake", company: co });
					})
					.catch(() => {});
				if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(wakePromise);
				return jsonNoStore({ ok: true, company: co, ...result });
			}

			if (pathname === "/api/sms/enqueue" && request.method === "POST") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				const co = normalizeCompanyKey(url.searchParams.get("co"), defaultBrandKey);
				const body = (await request.json().catch(() => null)) as (BuildSmsInput & { mobile?: string }) | null;
				if (!body || !body.eventType || !body.mobile) {
					return jsonNoStore({ ok: false, error: "eventType and mobile are required" }, 400);
				}
				const result = await getLedgerStub(co).enqueueSms(co, {
					...body,
					company: co,
					mobile: body.mobile,
				});
				if (result.ok && result.status === "pending") {
					const wakePromise = getMergedFcmTokenEntries()
						.then((entries) => {
							const tokens = Array.from(new Set(entries.map((e) => e.token)));
							return sendFcmDataSignal(tokens, { type: "sms_wake", company: co });
						})
						.catch(() => {});
					if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(wakePromise);
				}
				return jsonNoStore({ ...result, company: co });
			}

			if (pathname === "/api/sms/test" && request.method === "POST") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				if (!session.isAdmin && session.role !== "Owner") {
					return jsonNoStore({ ok: false, error: "Admin permission required" }, 403);
				}
				const co = normalizeCompanyKey(url.searchParams.get("co"), defaultBrandKey);
				const body = (await request.json().catch(() => null)) as { mobile?: string; customMessage?: string } | null;
				const mobile = body?.mobile || DEFAULT_DESIGNATED_PHONES[co];
				const result = await getLedgerStub(co).enqueueSms(co, {
					company: co,
					eventType: "test",
					partyName: session.name,
					mobile,
					customMessage: body?.customMessage,
				});
				if (result.ok) {
					const wakePromise = getMergedFcmTokenEntries()
						.then((entries) => {
							const tokens = Array.from(new Set(entries.map((e) => e.token)));
							return sendFcmDataSignal(tokens, { type: "sms_wake", company: co });
						})
						.catch(() => {});
					if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(wakePromise);
				}
				return jsonNoStore({ ...result, company: co });
			}

			if (pathname === "/api/sms/retry" && request.method === "POST") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				if (!session.isAdmin && session.role !== "Owner") {
					return jsonNoStore({ ok: false, error: "Admin permission required" }, 403);
				}
				const co = normalizeCompanyKey(url.searchParams.get("co"), defaultBrandKey);
				const body = (await request.json().catch(() => null)) as { id?: string } | null;
				if (!body?.id) return jsonNoStore({ ok: false, error: "Missing SMS id" }, 400);
				const result = await getLedgerStub(co).retrySms(co, body.id);
				const wakePromise = getMergedFcmTokenEntries()
					.then((entries) => {
						const tokens = Array.from(new Set(entries.map((e) => e.token)));
						return sendFcmDataSignal(tokens, { type: "sms_wake", company: co });
					})
					.catch(() => {});
				if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(wakePromise);
				return jsonNoStore(result);
			}

			if (pathname === "/api/sms/cancel" && request.method === "POST") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				if (!session.isAdmin && session.role !== "Owner") {
					return jsonNoStore({ ok: false, error: "Admin permission required" }, 403);
				}
				const co = normalizeCompanyKey(url.searchParams.get("co"), defaultBrandKey);
				const body = (await request.json().catch(() => null)) as { id?: string } | null;
				if (!body?.id) return jsonNoStore({ ok: false, error: "Missing SMS id" }, 400);
				const result = await getLedgerStub(co).cancelSms(co, body.id);
				return jsonNoStore(result);
			}

			if (pathname === "/api/sms/gateway/pending" && request.method === "GET") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				if (!session.isAdmin && session.role !== "Owner") {
					return jsonNoStore({ ok: false, error: "Admin permission required for SMS Gateway" }, 403);
				}
				const co = normalizeCompanyKey(url.searchParams.get("co"), defaultBrandKey);
				const phone = (url.searchParams.get("phone") || "").replace(/\D/g, "").slice(-10);
				const primary = await getLedgerStub(co).claimPendingSmsForGateway(co, phone, false);
				const otherCo: CompanyKey = co === "MADHAV" ? "SHIVOM" : "MADHAV";
				const failover = await getLedgerStub(otherCo)
					.claimPendingSmsForGateway(otherCo, phone, true)
					.catch(() => ({ items: [] }));
				return jsonNoStore({
					ok: true,
					company: co,
					items: [...primary.items, ...(failover.items || [])],
					blockedReason: primary.blockedReason,
					quietHours: primary.quietHours,
				});
			}

			if (pathname === "/api/sms/gateway/report" && request.method === "POST") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				if (!session.isAdmin && session.role !== "Owner") {
					return jsonNoStore({ ok: false, error: "Admin permission required for SMS Gateway" }, 403);
				}
				const body = (await request.json().catch(() => null)) as {
					id?: string;
					company?: CompanyKey;
					ok?: boolean;
					gatewayPhone?: string;
					error?: string;
					isNetworkError?: boolean;
				} | null;
				if (!body?.id) return jsonNoStore({ ok: false, error: "Missing SMS id" }, 400);
				const co = normalizeCompanyKey(body.company || url.searchParams.get("co"), defaultBrandKey);
				const result = await getLedgerStub(co).reportSmsDelivery(
					co,
					body.id,
					Boolean(body.ok),
					String(body.gatewayPhone || ""),
					body.error,
					Boolean(body.isNetworkError),
				);

				const firm = FIRM_SMS_NAMES[co];
				const phone = result.config.designatedPhone || DEFAULT_DESIGNATED_PHONES[co];
				const sendAdminAlert = async (title: string, msg: string) => {
					const entries = await getMergedFcmTokenEntries();
					const adminTokens = Array.from(
						new Set(
							entries
								.filter((e) => {
									const s = String(e.staff || "").toLowerCase();
									return s.includes("shyam") || s.includes("roshan") || s.includes("owner") || s.includes("admin");
								})
								.map((e) => e.token),
						),
					);
					const targets = adminTokens.length > 0 ? adminTokens : Array.from(new Set(entries.map((e) => e.token)));
					if (targets.length > 0) {
						await sendFcmPushNotification(targets, {
							title,
							body: msg,
							data: { type: "sms_alert", company: co },
						});
					}
				};

				if (result.triggerWarning85) {
					const p = sendAdminAlert(
						`⚠️ SMS Limit Warning — ${firm}`,
						`${firm} (${phone}) reached ${result.daily.sentCount}/${result.config.dailyLimit} daily SMS. Please check plan/limit.`,
					).catch(() => {});
					if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(p);
				} else if (result.triggerLimit100) {
					const p = sendAdminAlert(
						`🛑 Daily SMS Limit Reached — ${firm}`,
						`${firm} (${phone}) reached ${result.daily.sentCount}/${result.config.dailyLimit}. Extra SMS queued for 8:00 AM tomorrow.`,
					).catch(() => {});
					if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(p);
				} else if (result.triggerRechargeAlert) {
					const p = sendAdminAlert(
						`❌ SMS Failed — ${firm}`,
						`SMS failed on ${firm} (${phone}). Please check SIM recharge / SMS pack.`,
					).catch(() => {});
					if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(p);
				}

				return jsonNoStore({ ok: true, company: co, daily: result.daily });
			}

			if (pathname === "/api/settings" && request.method === "POST") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				if (!session.isAdmin)
					return jsonNoStore({ ok: false, error: "Admin permission required" }, 403);

				const co = normalizeCompanyKey(url.searchParams.get("co"), defaultBrandKey);
				const patch = (await request.json().catch(() => ({}))) as CompanySettings;
				const result = await getLedgerStub(co).updateSettings(co, patch, session.name);
				return jsonNoStore({ ok: true, ...result });
			}

			if (pathname === "/api/festival-greeting" && request.method === "GET") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				if (!session.isAdmin)
					return jsonNoStore({ ok: false, error: "Admin permission required" }, 403);

				const data = await getLedgerStub("MADHAV").getFestivalGreetingState();
				return jsonNoStore({ ok: true, ...data });
			}

			if (pathname === "/api/festival-greeting" && request.method === "POST") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				if (!session.isAdmin)
					return jsonNoStore({ ok: false, error: "Admin permission required" }, 403);

				const patch = (await request.json().catch(() => ({}))) as {
					message?: string;
					locked?: boolean;
					hideSent?: boolean;
					markPhone?: string;
					markPhones?: string[];
					resetSent?: boolean;
				};
				const data = await getLedgerStub("MADHAV").updateFestivalGreetingState(patch);
				return jsonNoStore({ ok: true, ...data });
			}

			if (pathname === "/api/import" && request.method === "POST") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				if (!session.isAdmin)
					return jsonNoStore({ ok: false, error: "Admin permission required" }, 403);

				const co = normalizeCompanyKey(url.searchParams.get("co"), defaultBrandKey);
				const body = (await request.json().catch(() => null)) as {
					mode?: "merge" | "replace";
					collections?: Partial<Record<CollectionName, ErpRecord[]>>;
				} | null;
				if (!body || !body.collections)
					return jsonNoStore({ ok: false, error: "Missing collections" }, 400);

				const result = await getLedgerStub(co).bulkImport(
					co,
					body.collections,
					body.mode === "replace" ? "replace" : "merge",
					session.name,
				);
				return jsonNoStore({ ok: true, ...result });
			}

			if (pathname === "/api/backup/export" && request.method === "GET") {
				const backupSecretHeader = request.headers.get("X-Backup-Secret")?.trim() || "";
				const rawBackupSecret = (env as unknown as { BACKUP_SECRET?: string }).BACKUP_SECRET;
				const configuredSecret =
					typeof rawBackupSecret === "string" ? rawBackupSecret.trim() : "";
				const hasValidBackupSecret =
					configuredSecret.length >= 8 && backupSecretHeader === configuredSecret;

				if (!hasValidBackupSecret) {
					const session = await requireSession(request);
					if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
					if (!session.isAdmin)
						return jsonNoStore({ ok: false, error: "Admin permission required" }, 403);
				}

				const rawCo = (url.searchParams.get("co") || "ALL").toUpperCase();
				const targets: CompanyKey[] =
					rawCo === "MADHAV"
						? ["MADHAV"]
						: rawCo === "SHIVOM"
							? ["SHIVOM"]
							: ["MADHAV", "SHIVOM"];

				const companies: Partial<Record<CompanyKey, unknown>> = {};
				await Promise.all(
					targets.map(async (co) => {
						companies[co] = await getLedgerStub(co).exportFullBackup(co);
					}),
				);

				return jsonNoStore({
					ok: true,
					version: "31",
					appName: "MADHAV & SHIVOM ENTERPRISES DUAL ERP",
					exportDate: new Date().toISOString(),
					includesMedia: true,
					companies,
				});
			}

			if (pathname === "/api/backup/restore" && request.method === "POST") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				if (!session.isAdmin)
					return jsonNoStore({ ok: false, error: "Admin permission required" }, 403);

				const body = (await request.json().catch(() => null)) as {
					companies?: Partial<Record<CompanyKey, Record<string, unknown>>>;
				} | null;
				if (!body || !body.companies || (!body.companies.MADHAV && !body.companies.SHIVOM)) {
					return jsonNoStore({ ok: false, error: "Invalid backup payload: missing companies" }, 400);
				}

				const results: Partial<Record<CompanyKey, unknown>> = {};
				for (const co of ["MADHAV", "SHIVOM"] as const) {
					const companyData = body.companies[co];
					if (!companyData || typeof companyData !== "object") continue;
					results[co] = await getLedgerStub(co).restoreFullBackup(
						co,
						companyData as Parameters<ErpLedgerDO["restoreFullBackup"]>[1],
						session.name,
					);
				}

				return jsonNoStore({ ok: true, results });
			}

			if (pathname === "/api/restore" && request.method === "POST") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				if (!session.isAdmin)
					return jsonNoStore({ ok: false, error: "Admin permission required" }, 403);

				const co = normalizeCompanyKey(url.searchParams.get("co"), defaultBrandKey);
				const body = (await request.json().catch(() => null)) as {
					collections?: Partial<Record<CollectionName, ErpRecord[]>>;
				} | null;
				if (!body || !body.collections)
					return jsonNoStore({ ok: false, error: "Missing backup collections" }, 400);

				const result = await getLedgerStub(co).bulkImport(
					co,
					body.collections,
					"replace",
					session.name,
				);
				return jsonNoStore({ ok: true, ...result });
			}

			if (pathname === "/api/clear" && request.method === "POST") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				if (!session.isAdmin)
					return jsonNoStore({ ok: false, error: "Admin permission required" }, 403);

				const co = normalizeCompanyKey(url.searchParams.get("co"), defaultBrandKey);
				const body = (await request.json().catch(() => ({}))) as {
					scope?: "transactions" | "all";
					resetPartyOpening?: boolean;
				};
				const scope = body.scope === "all" ? "all" : "transactions";
				const result = await getLedgerStub(co).clearData(
					co,
					scope,
					Boolean(body.resetPartyOpening),
					session.name,
				);
				return jsonNoStore({ ok: true, ...result });
			}

			if (pathname === "/api/reports/daily-bot" && request.method === "POST") {
				const session = await requireSession(request);
				if (!session) return jsonNoStore({ ok: false, error: "Unauthorized" }, 401);
				if (!session.isAdmin)
					return jsonNoStore({ ok: false, error: "Admin permission required" }, 403);

				const body = (await request.json().catch(() => ({}))) as {
					type?: string;
					co?: string;
					date?: string;
					force?: boolean;
					sendPush?: boolean;
				};
				const rawType = String(body.type || url.searchParams.get("type") || "").toLowerCase();
				const reportType: DailyBotReportType =
					rawType === "morning" || rawType === "closing" || rawType === "evening_cash"
						? rawType
						: resolveScheduledReportType(undefined, Date.now());

				const rawCo = String(body.co || url.searchParams.get("co") || "ALL").toUpperCase();
				const companies: CompanyKey[] =
					rawCo === "MADHAV"
						? ["MADHAV"]
						: rawCo === "SHIVOM"
							? ["SHIVOM"]
							: ["MADHAV", "SHIVOM"];

				const rawDate = String(body.date || "").trim();
				const istDateStr = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : undefined;

				const result = await postAutomatedDailyBotReports({
					reportType,
					companies,
					istDateStr,
					force: body.force !== false,
					actor: session.name || "🤖 ERP BOT",
					sendPush: body.sendPush !== false,
				});
				return jsonNoStore({ ok: true, ...result });
			}

			// 9. Serve Dynamic Brand-Aware HTML App Shell on "/" or "/index.html"
			if (pathname === "/" || pathname === "/index.html") {
				const shellEtag = `"erp-${APP_BUILD_ID}-${brand.key}"`;
				if (request.headers.get("If-None-Match") === shellEtag) {
					return new Response(null, {
						status: 304,
						headers: {
							"Cache-Control": "no-cache, must-revalidate",
							"ETag": shellEtag,
						},
					});
				}

				const assetReq = new Request(new URL("/app.html", url.origin).toString(), {
					method: "GET",
					headers: request.headers,
				});
				const assetRes = await env.ASSETS.fetch(assetReq);
				if (!assetRes.ok) {
					return new Response("ERP app.html asset missing", { status: 500 });
				}

				const html = await assetRes.text();
				const origin = url.origin;
				const ogImage = `${origin}${brand.ogImagePath}`;
				const brandConfig = {
					defaultBrand: defaultBrandKey,
					activeBrand: brand.key,
					brands: {
						MADHAV: {
							origin: BRANDS.MADHAV.origin,
							title: BRANDS.MADHAV.title,
							shortName: BRANDS.MADHAV.shortName,
							logoPath: BRANDS.MADHAV.logoPath,
							qrPath: BRANDS.MADHAV.qrPath,
						},
						SHIVOM: {
							origin: BRANDS.SHIVOM.origin,
							title: BRANDS.SHIVOM.title,
							shortName: BRANDS.SHIVOM.shortName,
							logoPath: BRANDS.SHIVOM.logoPath,
							qrPath: BRANDS.SHIVOM.qrPath,
						},
					},
				};

				const headMeta = `
  <title>${escapeHtmlAttr(brand.title)}</title>
  <meta name="theme-color" content="${escapeHtmlAttr(brand.themeColor)}" />
  <meta name="apple-mobile-web-app-title" content="${escapeHtmlAttr(brand.shortName)}" />
  <meta name="description" content="${escapeHtmlAttr(brand.description)}" />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="${escapeHtmlAttr(brand.shortName)}" />
  <meta property="og:title" content="${escapeHtmlAttr(brand.title)}" />
  <meta property="og:description" content="${escapeHtmlAttr(brand.description)}" />
  <meta property="og:image" content="${escapeHtmlAttr(ogImage)}" />
  <meta property="og:url" content="${escapeHtmlAttr(url.toString())}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeHtmlAttr(brand.title)}" />
  <meta name="twitter:description" content="${escapeHtmlAttr(brand.description)}" />
  <meta name="twitter:image" content="${escapeHtmlAttr(ogImage)}" />
  <link rel="icon" type="image/png" sizes="192x192" href="${escapeHtmlAttr(brand.icon192Path)}" />
  <link rel="apple-touch-icon" sizes="180x180" href="${escapeHtmlAttr(brand.key === "SHIVOM" ? brand.icon192Path : "/icons/apple-touch-icon.png")}" />
  <script>
    window.__ERP_BRAND_CONFIG__ = ${JSON.stringify(brandConfig)};
    window.__ERP_BUILD_ID__ = "${APP_BUILD_ID}";
  </script>`;

				const injected = html.replace("<!-- __DYNAMIC_BRAND_META__ -->", headMeta);
				return new Response(injected, {
					status: 200,
					headers: {
						"Content-Type": "text/html; charset=utf-8",
						"Cache-Control": "no-cache, must-revalidate",
						"ETag": shellEtag,
					},
				});
			}

			// 10. Fall back to Static Assets for icons, logos, QR codes, vendor libs, etc. with long-lived edge/browser caching
			const staticAssetRes = await env.ASSETS.fetch(request);
			if (
				staticAssetRes.ok &&
				(pathname.startsWith("/vendor/") ||
					pathname.startsWith("/icons/") ||
					pathname.startsWith("/audio/") ||
					/\.(?:png|jpe?g|webp|svg|ico|mp3|woff2?)$/i.test(pathname))
			) {
				const headers = new Headers(staticAssetRes.headers);
				headers.set("Cache-Control", "public, max-age=604800, stale-while-revalidate=86400");
				return new Response(staticAssetRes.body, {
					status: staticAssetRes.status,
					statusText: staticAssetRes.statusText,
					headers,
				});
			}
			return staticAssetRes;
		} catch (err) {
			const message = err instanceof Error ? err.message : "Unknown error";
			console.error(JSON.stringify({ message: "worker_error", path: pathname, error: message }));
			return jsonNoStore({ ok: false, error: message }, 500);
		}
	},

	async scheduled(
		controller: ScheduledController,
		_env: Env,
		_ctx: ExecutionContext,
	): Promise<void> {
		if (controller.cron === "30 2 * * *") {
			// 08:00 AM IST wake signal to flush overnight / next-day queued SMS (before running morning cheque alert)
			try {
				const entries = await getMergedFcmTokenEntries();
				const tokens = Array.from(new Set(entries.map((e) => e.token)));
				if (tokens.length > 0) {
					await sendFcmDataSignal(tokens, { type: "sms_wake", company: "ALL" });
				}
			} catch (e) {
				console.error("08:00 AM IST SMS wake failed:", e);
			}
		}

		const scheduledTimeMs = Number(controller.scheduledTime || Date.now());
		const taskKind = resolveScheduledTaskKind(controller.cron, scheduledTimeMs);

		if (taskKind === "morning_cheque_alert" || taskKind === "evening_cheque_alert") {
			const alertMode = taskKind === "morning_cheque_alert" ? "morning" : "evening";
			const alertResult = await runScheduledChequeAlerts(alertMode, scheduledTimeMs);
			const followupResult = await runScheduledFollowupAlerts(alertMode, scheduledTimeMs);
			console.log(
				JSON.stringify({
					message: "scheduled_cheque_and_followup_alert",
					cron: controller.cron,
					taskKind,
					mode: alertResult.mode,
					istDateStr: alertResult.istDateStr,
					alertedCompanies: alertResult.alertedCompanies,
					pushSentCount: alertResult.pushSentCount,
					skipped: alertResult.skipped,
					followupAlerted: followupResult.alertedCompanies,
					followupPushSentCount: followupResult.pushSentCount,
					followupSkipped: followupResult.skipped,
				}),
			);
			return;
		}

		const reportType: DailyBotReportType =
			taskKind === "closing_report"
				? "closing"
				: taskKind === "evening_cash_balance"
					? "evening_cash"
					: "morning";
		const result = await postAutomatedDailyBotReports({
			reportType,
			timestampMs: scheduledTimeMs,
			force: false,
			actor: "🤖 ERP BOT",
			sendPush: true,
		});
		console.log(
			JSON.stringify({
				message: "scheduled_daily_bot_report",
				cron: controller.cron,
				taskKind,
				reportType: result.reportType,
				istDateStr: result.istDateStr,
				posted: result.posted,
				skipped: result.skipped,
			}),
		);
	},
} satisfies ExportedHandler<Env>;

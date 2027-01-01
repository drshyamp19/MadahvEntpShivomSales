import { DurableObject } from "cloudflare:workers";
import {
	mergeStaffDirectory,
	sanitizeStaffMember,
	sha256Hex,
	simpleHash,
	verifyMasterPin,
	verifyStaffPin,
} from "./auth.ts";
import { SEED_DATA } from "./seed-data.ts";
import {
	type BuildSmsInput,
	type SmsDailyState,
	type SmsEventType,
	type SmsGatewayConfig,
	type SmsMessageRecord,
	type SmsStatus,
	buildSmsMessage,
	createDefaultSmsConfig,
	getIstNowParts,
	isWithinQuietHoursIst,
	normalizeIndianMobile,
} from "./sms.ts";
import {
	asText,
	type AuthSessionInfo,
	COLLECTION_NAMES,
	type CollectionName,
	type CompanyKey,
	type CompanySettings,
	type ErpLeafValue,
	type ErpRecord,
	type ErpStateSnapshot,
	type ErpSubObject,
	type PublicStaffMember,
	type SessionUser,
	type StaffMember,
	type SyncEventMessage,
	type SystemMeta,
} from "./types.ts";

const TRASHABLE_COLLECTIONS = new Set<CollectionName>([
	"orders",
	"purchaseBills",
	"debitNotes",
	"supplierPayments",
	"contraEntries",
	"collections",
	"cashHandovers",
	"bankDeposits",
	"salesReturns",
	"partyNotes",
	"returnRequests",
	"partyEditRequests",
	"partyCallLogs",
	"replacements",
	"expenses",
	"pettyCashTopups",
	"pettyCashKmLogs",
	"products",
	"parties",
	"suppliers",
	"salespersons",
	"chatMessages",
	"salaryProfiles",
	"salarySlips",
]);

interface RecordRow extends Record<string, SqlStorageValue> {
	collection: string;
	id: string;
	data: string;
	updated_at: number;
}

interface MetaRow extends Record<string, SqlStorageValue> {
	key: string;
	value: string;
	updated_at: number;
}

interface MediaRow extends Record<string, SqlStorageValue> {
	id: string;
	mime_type: string;
	data: ArrayBuffer;
	size: number;
	created_at: number;
}

interface SmsRow extends Record<string, SqlStorageValue> {
	id: string;
	company: string;
	event_type: string;
	party_name: string;
	mobile: string;
	message: string;
	status: string;
	segments: number;
	attempts: number;
	error: string | null;
	gateway_phone: string | null;
	failover_used: number;
	created_at: number;
	updated_at: number;
	sent_at: number | null;
}

interface AuthSessionRow extends Record<string, SqlStorageValue> {
	sid: string;
	user_id: string;
	user_name: string;
	device_label: string;
	user_agent: string;
	ip: string;
	created_at: number;
	last_seen_at: number;
}

interface AuthSessionCheckRow extends Record<string, SqlStorageValue> {
	last_seen_at: number;
	revoked_at: number | null;
}

interface CountRow extends Record<string, SqlStorageValue> {
	cnt: number;
}

function isTrialVikramCashRecord(c: ErpRecord): boolean {
	if (!c) return false;
	if (c.id === "COL_RCP_157" || c.receiptNo === "RCP-157") return true;
	const sp = asText(c.salespersonName).toUpperCase();
	const bankRef = asText(c.bankRef);
	const isVikram = sp.includes("VIKARAM") || sp.includes("VIKRAM") || bankRef.includes("Vikram");
	return c.mode === "Cash" && isVikram;
}

export class ErpLedgerDO extends DurableObject<Env> {
	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		void ctx.blockConcurrencyWhile(async () => {
			this.ctx.storage.sql.exec(`
				CREATE TABLE IF NOT EXISTS records (
					collection TEXT NOT NULL,
					id TEXT NOT NULL,
					data TEXT NOT NULL,
					updated_at INTEGER NOT NULL,
					PRIMARY KEY (collection, id)
				);
				CREATE INDEX IF NOT EXISTS idx_records_col ON records(collection);

				CREATE TABLE IF NOT EXISTS meta (
					key TEXT PRIMARY KEY,
					value TEXT NOT NULL,
					updated_at INTEGER NOT NULL
				);

				CREATE TABLE IF NOT EXISTS media (
					id TEXT PRIMARY KEY,
					mime_type TEXT NOT NULL,
					data BLOB NOT NULL,
					size INTEGER NOT NULL,
					created_at INTEGER NOT NULL
				);

				CREATE TABLE IF NOT EXISTS sms_messages (
					id TEXT PRIMARY KEY,
					company TEXT NOT NULL,
					event_type TEXT NOT NULL,
					party_name TEXT NOT NULL,
					mobile TEXT NOT NULL,
					message TEXT NOT NULL,
					status TEXT NOT NULL,
					segments INTEGER NOT NULL DEFAULT 1,
					attempts INTEGER NOT NULL DEFAULT 0,
					error TEXT,
					gateway_phone TEXT,
					failover_used INTEGER NOT NULL DEFAULT 0,
					created_at INTEGER NOT NULL,
					updated_at INTEGER NOT NULL,
					sent_at INTEGER
				);
				CREATE INDEX IF NOT EXISTS idx_sms_status ON sms_messages(status, created_at);

				CREATE TABLE IF NOT EXISTS password_reset_otps (
					mobile TEXT PRIMARY KEY,
					otp_hash TEXT NOT NULL,
					expires_at INTEGER NOT NULL,
					attempts INTEGER NOT NULL DEFAULT 0,
					last_sent_at INTEGER NOT NULL,
					hourly_count INTEGER NOT NULL DEFAULT 1,
					window_start INTEGER NOT NULL
				);

				CREATE TABLE IF NOT EXISTS auth_sessions (
					sid TEXT PRIMARY KEY,
					user_id TEXT NOT NULL,
					user_name TEXT NOT NULL,
					device_label TEXT NOT NULL,
					user_agent TEXT NOT NULL,
					ip TEXT NOT NULL,
					created_at INTEGER NOT NULL,
					last_seen_at INTEGER NOT NULL,
					revoked_at INTEGER
				);
				CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);
			`);
		});
		this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
	}

	private getMeta<T>(key: string, fallback: T): T {
		const rows = this.ctx.storage.sql
			.exec<MetaRow>("SELECT key, value, updated_at FROM meta WHERE key = ?", key)
			.toArray();
		if (rows.length === 0) return fallback;
		try {
			return JSON.parse(rows[0].value) as T;
		} catch {
			return fallback;
		}
	}

	private setMeta(key: string, value: unknown): void {
		this.ctx.storage.sql.exec(
			"INSERT OR REPLACE INTO meta (key, value, updated_at) VALUES (?, ?, ?)",
			key,
			JSON.stringify(value),
			Date.now(),
		);
	}

	private getRev(): number {
		const raw = this.getMeta<number>("rev", 1);
		return Number(raw) || 1;
	}

	private bumpRev(): number {
		const next = this.getRev() + 1;
		this.setMeta("rev", next);
		return next;
	}

	private migrateShivomPreAdjustedCheques(company: CompanyKey): void {
		if (company !== "SHIVOM") return;
		const migKey = "migrated_shivom_pre_adjusted_cheques_v2";
		if (this.getMeta<boolean>(migKey, false)) return;

		const targets = [
			{ receiptNo: "RCP-032", partyName: "N R TRADING CO", amount: 6300 },
			{ receiptNo: "RCP-062", partyName: "HARIOM STEEL", amount: 2880 },
			{ receiptNo: "RCP-054", partyName: "KARTIK ENTERPRISES", amount: 4800 },
		];

		const now = Date.now();
		this.ctx.storage.transactionSync(() => {
			const rows = this.ctx.storage.sql
				.exec<RecordRow>("SELECT collection, id, data, updated_at FROM records WHERE collection = 'collections'")
				.toArray();
			let changed = false;
			for (const row of rows) {
				let rec: ErpRecord;
				try {
					rec = JSON.parse(row.data) as ErpRecord;
				} catch {
					continue;
				}
				if (!rec || rec.mode !== "Cheque") continue;
				const rNo = asText(rec.receiptNo).trim().toUpperCase();
				const pName = asText(rec.partyName).trim().toUpperCase();
				const amt = Number(rec.amount || 0);
				const matched = targets.some(
					(t) => rNo === t.receiptNo && pName === t.partyName && Math.abs(amt - t.amount) < 0.01,
				);
				if (!matched) continue;

				rec.chequeStatus = "Cleared";
				rec.chequeLocation = "CLEARED";
				delete rec.alreadyAdjustedInOutstanding;
				rec.depositAccount = rec.depositAccount || "ROSHAN";
				rec.clearedDate = rec.clearedDate || "2026-12-13";
				rec.bankRef = `Chq #${asText(rec.chequeNo, "-") || "-"} (${asText(rec.chequeBank, "Bank") || "Bank"}) - Cleared`;
				this.ctx.storage.sql.exec(
					"UPDATE records SET data = ?, updated_at = ? WHERE collection = 'collections' AND id = ?",
					JSON.stringify(rec),
					now,
					row.id,
				);
				changed = true;
			}
			if (changed) {
				this.bumpRev();
			}
			this.setMeta(migKey, true);
		});
	}

	private ensureSeeded(company: CompanyKey): void {
		const seededKey = `seeded_v1_${company}`;
		const already = this.getMeta<boolean>(seededKey, false);
		if (already) {
			this.migrateShivomPreAdjustedCheques(company);
			return;
		}

		const now = Date.now();
		const seed = SEED_DATA[company.toLowerCase() as "madhav" | "shivom"];

		this.ctx.storage.transactionSync(() => {
			const insertCol = (col: CollectionName, items: ErpRecord[]) => {
				const seen = new Set<string>();
				for (const item of items) {
					if (!item || !item.id) continue;
					if (col === "collections" && isTrialVikramCashRecord(item)) continue;
					let uniqueId = String(item.id);
					let payload = item;
					if (seen.has(uniqueId)) {
						let suffix = 2;
						while (seen.has(`${uniqueId}_${suffix}`)) suffix++;
						uniqueId = `${uniqueId}_${suffix}`;
						payload = { ...item, id: uniqueId };
					}
					seen.add(uniqueId);
					this.ctx.storage.sql.exec(
						"INSERT OR IGNORE INTO records (collection, id, data, updated_at) VALUES (?, ?, ?, ?)",
						col,
						uniqueId,
						JSON.stringify(payload),
						now,
					);
				}
			};

			insertCol("parties", seed.parties || []);
			insertCol("products", seed.products || []);
			insertCol("orders", seed.orders || []);
			insertCol("collections", seed.collections || []);

			const mergedStaff = mergeStaffDirectory(seed.salespersons || []);
			insertCol("salespersons", mergedStaff);

			this.setMeta("company", company);
			this.setMeta("settings", {});
			this.setMeta("system", {});
			this.setMeta("rev", 1);
			this.setMeta(seededKey, true);
		});
		this.migrateShivomPreAdjustedCheques(company);
	}

	private readCollection<T extends ErpRecord = ErpRecord>(collection: CollectionName): T[] {
		const rows = this.ctx.storage.sql
			.exec<RecordRow>(
				"SELECT collection, id, data, updated_at FROM records WHERE collection = ?",
				collection,
			)
			.toArray();
		const out: T[] = [];
		for (const row of rows) {
			try {
				out.push(JSON.parse(row.data) as T);
			} catch {
				// skip malformed row
			}
		}
		if (collection === "orders") {
			out.sort((a, b) => Number(b.orderNo || 0) - Number(a.orderNo || 0));
		}
		if (collection === "chatMessages") {
			out.sort((a, b) => Number(a.timestamp || 0) - Number(b.timestamp || 0));
		}
		if (collection === "trash") {
			out.sort((a, b) =>
				asText(b.deletedAt).localeCompare(asText(a.deletedAt)),
			);
		}
		return out;
	}

	private broadcast(event: SyncEventMessage): void {
		const payload = JSON.stringify(event);
		for (const ws of this.ctx.getWebSockets()) {
			try {
				ws.send(payload);
			} catch {
				try {
					ws.close(1011, "Send failed");
				} catch {
					// ignore closed socket
				}
			}
		}
	}

	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
			const company = (url.searchParams.get("co") === "SHIVOM" ? "SHIVOM" : "MADHAV") as CompanyKey;
			this.ensureSeeded(company);

			const pair = new WebSocketPair();
			const client = pair[0];
			const server = pair[1];
			const userId = url.searchParams.get("uid") || "unknown";
			const role = url.searchParams.get("role") || "Staff";
			const name = url.searchParams.get("name") || "User";

			this.ctx.acceptWebSocket(server, [role, userId]);
			server.serializeAttachment({ userId, role, name, company, connectedAt: Date.now() });

			const welcome: SyncEventMessage = {
				type: "connected",
				company,
				rev: this.getRev(),
				ts: Date.now(),
			};
			server.send(JSON.stringify(welcome));

			return new Response(null, { status: 101, webSocket: client });
		}

		return new Response("ErpLedgerDO WebSocket endpoint", { status: 400 });
	}

	override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
		if (typeof message !== "string") return;
		if (message === "ping") {
			ws.send("pong");
			return;
		}
		try {
			const data = JSON.parse(message) as { type?: string };
			if (data.type === "ping") {
				ws.send(JSON.stringify({ type: "pong", rev: this.getRev(), ts: Date.now() }));
			}
		} catch {
			// ignore non-JSON messages
		}
	}

	override async webSocketClose(
		ws: WebSocket,
		code: number,
		reason: string,
		_wasClean: boolean,
	): Promise<void> {
		try {
			ws.close(code, reason);
		} catch {
			// already closed
		}
	}

	override async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
		try {
			ws.close(1011, "WebSocket error");
		} catch {
			// ignore
		}
	}

	async getCurrentRev(company: CompanyKey): Promise<number> {
		this.ensureSeeded(company);
		return this.getRev();
	}

	async getSnapshot(company: CompanyKey): Promise<ErpStateSnapshot> {
		this.ensureSeeded(company);
		const staffRaw = this.readCollection<StaffMember>("salespersons");
		const salespersons: PublicStaffMember[] =
			mergeStaffDirectory(staffRaw).map(sanitizeStaffMember);

		const collections = this.readCollection("collections").filter(
			(c) => !isTrialVikramCashRecord(c),
		);
		const cashHandovers = this.readCollection("cashHandovers").filter((h) => {
			const f = asText(h.fromStaffName).toUpperCase();
			return !(f.includes("VIKARAM") || f.includes("VIKRAM"));
		});

		return {
			company,
			rev: this.getRev(),
			products: this.readCollection("products"),
			parties: this.readCollection("parties"),
			salespersons,
			orders: this.readCollection("orders"),
			collections,
			cashHandovers,
			bankDeposits: this.readCollection("bankDeposits"),
			purchaseBills: this.readCollection("purchaseBills"),
			salesReturns: this.readCollection("salesReturns"),
			partyNotes: this.readCollection("partyNotes"),
			returnRequests: this.readCollection("returnRequests"),
			partyEditRequests: this.readCollection("partyEditRequests"),
			partyCallLogs: this.readCollection("partyCallLogs"),
			replacements: this.readCollection("replacements"),
			expenses: this.readCollection("expenses"),
			pettyCashTopups: this.readCollection("pettyCashTopups"),
			pettyCashKmLogs: this.readCollection("pettyCashKmLogs"),
			suppliers: this.readCollection("suppliers"),
			supplierPayments: this.readCollection("supplierPayments"),
			debitNotes: this.readCollection("debitNotes"),
			contraEntries: this.readCollection("contraEntries"),
			auditLogs: this.readCollection("auditLogs").sort(
				(a, b) => Number(b.ts || 0) - Number(a.ts || 0),
			),
			chatMessages: this.readCollection("chatMessages"),
			salaryProfiles: this.readCollection("salaryProfiles"),
			salarySlips: this.readCollection("salarySlips"),
			trash: this.readCollection("trash"),
			settings: this.getMeta<CompanySettings>("settings", {}),
			system: this.getMeta<SystemMeta>("system", {}),
		};
	}

	async getChatMessages(company: CompanyKey): Promise<ErpRecord[]> {
		this.ensureSeeded(company);
		return this.readCollection("chatMessages");
	}

	async authenticateUser(
		company: CompanyKey,
		identifier: string,
		password: string,
		mode: "unified" | "owner" | "staff" = "unified",
	): Promise<{ ok: true; user: SessionUser } | { ok: false; error: string }> {
		this.ensureSeeded(company);
		const rawId = String(identifier || "").trim();
		const cleanPass = String(password || "").trim();
		const idLower = rawId.toLowerCase();
		const normalizedDigits = rawId.replace(/\D/g, "");
		const isAllowedShyamIdentifier =
			rawId === "9309543825" ||
			normalizedDigits === "9309543825" ||
			normalizedDigits === "919309543825" ||
			idLower === "madhaventerprises.care@gmail.com";

		const staffRaw = this.readCollection<StaffMember>("salespersons");
		const allStaff = mergeStaffDirectory(staffRaw);
		const dynamicOwner = allStaff.find((m) => m.id === "SP00") || null;
		const roshanOwner =
			allStaff.find(
				(m) =>
					m.id === "SP04" ||
					m.mobile === "9372376310" ||
					String(m.name || "")
						.toUpperCase()
						.includes("ROSHAN"),
			) || null;
		const isRoshanIdentifier =
			rawId === "9372376310" ||
			normalizedDigits === "9372376310" ||
			normalizedDigits === "919372376310" ||
			((mode === "unified" || mode === "owner") &&
				(idLower === "roshan" || idLower === "roshan thakre"));

		const buildOwnerResult = (): { ok: true; user: SessionUser } => ({
			ok: true,
			user: {
				id: dynamicOwner?.id || "SP00",
				name: dynamicOwner?.name || "SHYAM PIMPLKAR",
				role: "Admin",
				mobile: dynamicOwner?.mobile || "9309543825",
				area: dynamicOwner?.area || "Nagpur & Vidarbha H.O.",
				allowCash: true,
				isAdmin: true,
			},
		});

		const buildRoshanResult = (member: StaffMember): { ok: true; user: SessionUser } => ({
			ok: true,
			user: {
				id: member.id || "SP04",
				name: member.name || "ROSHAN THAKRE",
				role: member.role || "Owner",
				mobile: member.mobile || "9372376310",
				area: member.area || "Nagpur & Vidarbha H.O.",
				allowCash: true,
				isAdmin: true,
			},
		});

		if (mode === "owner") {
			if (!rawId || !cleanPass) {
				return {
					ok: false,
					error: "Please enter Owner Mobile or Email and Password / PIN.",
				};
			}
			if (isAllowedShyamIdentifier) {
				const ok = await verifyMasterPin(cleanPass, dynamicOwner);
				if (!ok) return { ok: false, error: "Invalid PIN. Access denied." };
				return buildOwnerResult();
			}
			if (isRoshanIdentifier && roshanOwner) {
				const ok = await verifyStaffPin(roshanOwner, cleanPass);
				if (!ok) return { ok: false, error: "Invalid Password. Access denied." };
				return buildRoshanResult(roshanOwner);
			}
			return {
				ok: false,
				error: "Owner login is restricted to registered Owner mobile or email credentials.",
			};
		}

		if (!rawId || !cleanPass) {
			return { ok: false, error: "Please enter both Username/Mobile and Password." };
		}

		if (isAllowedShyamIdentifier) {
			const ok = await verifyMasterPin(cleanPass, dynamicOwner);
			if (!ok) {
				return {
					ok: false,
					error: "Incorrect password or PIN for Owner Admin.",
				};
			}
			return buildOwnerResult();
		}

		if (isRoshanIdentifier && roshanOwner) {
			const ok = await verifyStaffPin(roshanOwner, cleanPass);
			if (!ok) {
				return {
					ok: false,
					error: `Incorrect password or PIN for ${roshanOwner.name}. Please try again.`,
				};
			}
			return buildRoshanResult(roshanOwner);
		}

		const nonAdminStaff = allStaff.filter((u) => {
			const upName = String(u.name || "").toUpperCase();
			return (
				u.id !== "SP00" &&
				u.id !== "SP04" &&
				(!upName.includes("SHYAM") || upName.includes("DHANSHYAM")) &&
				!upName.includes("ROSHAN")
			);
		});
		const member = nonAdminStaff.find((u) => {
			const upName = String(u.name || "").toUpperCase();
			if (upName.includes("PRASHIK")) {
				return (
					u.mobile === rawId ||
					normalizedDigits === "7499477581" ||
					(mode === "unified" && idLower === "prashik")
				);
			}
			if (u.mobile === rawId) return true;
			if (mode !== "unified") return false;
			return (
				u.name.toLowerCase() === idLower ||
				(idLower === "gopal" && upName.includes("GOPAL")) ||
				((idLower === "vikram" || idLower === "vikaram") &&
					(upName.includes("VIKRAM") || upName.includes("VIKARAM"))) ||
				((idLower === "dipali" || idLower === "dhanshyam") &&
					(upName.includes("DIPALI") || upName.includes("DHANSHYAM")))
			);
		});

		if (!member) {
			return {
				ok: false,
				error:
					mode === "staff"
						? "Mobile number not registered in Team."
						: "Invalid Username or Password.",
			};
		}

		const match = await verifyStaffPin(member, cleanPass);
		if (!match) {
			return {
				ok: false,
				error: `Incorrect password or PIN for ${member.name}. Please try again.`,
			};
		}

		const resolvedRole = member.role || "Salesperson";
		return {
			ok: true,
			user: {
				id: member.id,
				name: member.name,
				role: resolvedRole,
				mobile: member.mobile,
				area: member.area || "Field Route",
				allowCash: typeof member.allowCash !== "undefined" ? Boolean(member.allowCash) : true,
				isAdmin: resolvedRole === "Admin" || resolvedRole === "Owner",
			},
		};
	}

	async getStaffMemberStatus(
		userId: string,
		mobile: string,
	): Promise<{ active: boolean; user?: StaffMember } | null> {
		const staffRaw = this.readCollection<StaffMember>("salespersons");
		const allStaff = mergeStaffDirectory(staffRaw);
		const cleanMob = String(mobile || "").trim();
		const target = allStaff.find(
			(u) => u.id === userId || (cleanMob && String(u.mobile || "").trim() === cleanMob),
		);
		if (!target) return null;
		return {
			active: target.active !== false,
			user: target,
		};
	}

	async changeOwnPassword(
		userId: string,
		mobile: string,
		currentPassword: string,
		newPassword: string,
	): Promise<{ ok: boolean; error?: string }> {
		const curClean = String(currentPassword || "").trim();
		const newClean = String(newPassword || "").trim();
		if (!curClean || !newClean) {
			return { ok: false, error: "Current and new password/PIN are required." };
		}
		if (newClean.length < 4) {
			return { ok: false, error: "New password/PIN must be at least 4 characters." };
		}

		const staffRaw = this.readCollection<StaffMember>("salespersons");
		const allStaff = mergeStaffDirectory(staffRaw);
		const target = allStaff.find(
			(u) => u.id === userId || (mobile && u.mobile === mobile),
		);
		if (!target) {
			return { ok: false, error: "User record not found." };
		}

		const isOwnerMatch =
			target.id === "SP00"
				? await verifyMasterPin(curClean, target)
				: await verifyStaffPin(target, curClean);
		if (!isOwnerMatch) {
			return { ok: false, error: "Current password or PIN is incorrect." };
		}

		const updated: StaffMember = {
			...target,
			sha: (await sha256Hex(newClean)).toLowerCase(),
			simple: simpleHash(newClean),
		};
		delete updated.pin;

		const now = Date.now();
		this.ctx.storage.sql.exec(
			`INSERT INTO records (collection, id, data, updated_at)
			 VALUES ('salespersons', ?, ?, ?)
			 ON CONFLICT(collection, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
			updated.id,
			JSON.stringify(updated),
			now,
		);
		this.bumpRev();
		return { ok: true };
	}

	async resolveStaffForReset(
		company: CompanyKey,
		identifier: string,
	): Promise<{ ok: true; user: { id: string; name: string; mobile: string } } | { ok: false; error: string }> {
		this.ensureSeeded(company);
		const rawId = String(identifier || "").trim();
		if (!rawId) {
			return { ok: false, error: "Please enter your registered Mobile Number or Username." };
		}
		const idLower = rawId.toLowerCase();
		const normalizedDigits = rawId.replace(/\D/g, "");
		const staffRaw = this.readCollection<StaffMember>("salespersons");
		const allStaff = mergeStaffDirectory(staffRaw);
		const dynamicOwner = allStaff.find((m) => m.id === "SP00") || null;

		if (
			rawId === "9309543825" ||
			normalizedDigits === "9309543825" ||
			normalizedDigits === "919309543825" ||
			idLower === "madhaventerprises.care@gmail.com"
		) {
			const mob = normalizeIndianMobile(dynamicOwner?.mobile || "9309543825") || "9309543825";
			return {
				ok: true,
				user: {
					id: dynamicOwner?.id || "SP00",
					name: dynamicOwner?.name || "SHYAM PIMPLKAR",
					mobile: mob,
				},
			};
		}

		const roshanOwner =
			allStaff.find(
				(m) =>
					m.id === "SP04" ||
					m.mobile === "9372376310" ||
					String(m.name || "")
						.toUpperCase()
						.includes("ROSHAN"),
			) || null;
		if (
			roshanOwner &&
			(rawId === "9372376310" ||
				normalizedDigits === "9372376310" ||
				normalizedDigits === "919372376310" ||
				idLower === "roshan" ||
				idLower === "roshan thakre")
		) {
			const mob = normalizeIndianMobile(roshanOwner.mobile || "9372376310") || "9372376310";
			return {
				ok: true,
				user: {
					id: roshanOwner.id || "SP04",
					name: roshanOwner.name || "ROSHAN THAKRE",
					mobile: mob,
				},
			};
		}

		const member = allStaff.find((u) => {
			if (u.id === "SP00" || u.id === "SP04") return false;
			const upName = String(u.name || "").toUpperCase();
			const uNorm = normalizeIndianMobile(u.mobile);
			const idNorm = normalizeIndianMobile(rawId);
			if (u.mobile === rawId || (uNorm && idNorm && uNorm === idNorm)) return true;
			if (upName.includes("PRASHIK") && idLower === "prashik") return true;
			return (
				String(u.name || "").toLowerCase() === idLower ||
				(idLower === "gopal" && upName.includes("GOPAL")) ||
				((idLower === "vikram" || idLower === "vikaram") &&
					(upName.includes("VIKRAM") || upName.includes("VIKARAM"))) ||
				((idLower === "dipali" || idLower === "dhanshyam") &&
					(upName.includes("DIPALI") || upName.includes("DHANSHYAM")))
			);
		});

		if (!member) {
			return { ok: false, error: "Account not found for this Mobile Number or Username." };
		}
		const mob = normalizeIndianMobile(member.mobile);
		if (!mob) {
			return { ok: false, error: "No valid 10-digit mobile number registered on this account." };
		}
		return {
			ok: true,
			user: {
				id: member.id,
				name: member.name,
				mobile: mob,
			},
		};
	}

	async issuePasswordResetOtp(
		mobile: string,
		userName: string,
	): Promise<{ ok: boolean; error?: string; maskedMobile?: string; retryAfterSec?: number; smsId?: string }> {
		const normMob = normalizeIndianMobile(mobile);
		if (!normMob) {
			return { ok: false, error: "Invalid mobile number." };
		}

		const now = Date.now();
		const existing = this.ctx.storage.sql
			.exec<{
				mobile: string;
				otp_hash: string;
				expires_at: number;
				attempts: number;
				last_sent_at: number;
				hourly_count: number;
				window_start: number;
			}>("SELECT * FROM password_reset_otps WHERE mobile = ?", normMob)
			.toArray()[0];

		let hourlyCount = 1;
		let windowStart = now;
		if (existing) {
			const sinceLast = now - Number(existing.last_sent_at || 0);
			if (sinceLast < 60_000) {
				const retryAfterSec = Math.max(1, Math.ceil((60_000 - sinceLast) / 1000));
				return {
					ok: false,
					error: `Please wait ${retryAfterSec}s before requesting another OTP.`,
					retryAfterSec,
				};
			}
			const inWindow = now - Number(existing.window_start || 0) < 3_600_000;
			if (inWindow) {
				if (Number(existing.hourly_count || 0) >= 3) {
					return {
						ok: false,
						error: "Maximum 3 OTP requests per hour reached. Please try again later.",
					};
				}
				hourlyCount = Number(existing.hourly_count || 0) + 1;
				windowStart = Number(existing.window_start || now);
			}
		}

		const buf = new Uint32Array(1);
		crypto.getRandomValues(buf);
		const otp = String(100000 + (buf[0] % 900000));
		const otpHash = (await sha256Hex(`${normMob}:${otp}`)).toLowerCase();
		const expiresAt = now + 10 * 60_000;

		const smsRes = await this.enqueueSms("MADHAV", {
			company: "MADHAV",
			eventType: "otp_reset",
			partyName: userName || "Staff",
			mobile: normMob,
			otp,
		});
		if (!smsRes.ok) {
			return {
				ok: false,
				error: smsRes.skippedReason || "Could not queue OTP SMS. Please contact Owner Admin.",
			};
		}

		this.ctx.storage.sql.exec(
			`INSERT INTO password_reset_otps (mobile, otp_hash, expires_at, attempts, last_sent_at, hourly_count, window_start)
			 VALUES (?, ?, ?, 0, ?, ?, ?)
			 ON CONFLICT(mobile) DO UPDATE SET
				otp_hash = excluded.otp_hash,
				expires_at = excluded.expires_at,
				attempts = 0,
				last_sent_at = excluded.last_sent_at,
				hourly_count = excluded.hourly_count,
				window_start = excluded.window_start`,
			normMob,
			otpHash,
			expiresAt,
			now,
			hourlyCount,
			windowStart,
		);

		const maskedMobile = `${normMob.slice(0, 2)}******${normMob.slice(-2)}`;
		return { ok: true, maskedMobile, smsId: smsRes.id };
	}

	async verifyPasswordResetOtp(
		mobile: string,
		otp: string,
	): Promise<{ ok: boolean; error?: string }> {
		const normMob = normalizeIndianMobile(mobile);
		const cleanOtp = String(otp || "").replace(/\D/g, "");
		if (!normMob || cleanOtp.length !== 6) {
			return { ok: false, error: "Please enter the 6-digit OTP." };
		}

		const row = this.ctx.storage.sql
			.exec<{
				mobile: string;
				otp_hash: string;
				expires_at: number;
				attempts: number;
			}>("SELECT mobile, otp_hash, expires_at, attempts FROM password_reset_otps WHERE mobile = ?", normMob)
			.toArray()[0];

		if (!row) {
			return { ok: false, error: "No active OTP found. Please request a new OTP." };
		}

		const now = Date.now();
		if (now > Number(row.expires_at || 0)) {
			this.ctx.storage.sql.exec("DELETE FROM password_reset_otps WHERE mobile = ?", normMob);
			return { ok: false, error: "OTP has expired. Please request a new OTP." };
		}

		if (Number(row.attempts || 0) >= 5) {
			this.ctx.storage.sql.exec("DELETE FROM password_reset_otps WHERE mobile = ?", normMob);
			return { ok: false, error: "Too many incorrect OTP attempts. Please request a new OTP." };
		}

		const expectedHash = (await sha256Hex(`${normMob}:${cleanOtp}`)).toLowerCase();
		if (expectedHash !== row.otp_hash) {
			const nextAttempts = Number(row.attempts || 0) + 1;
			if (nextAttempts >= 5) {
				this.ctx.storage.sql.exec("DELETE FROM password_reset_otps WHERE mobile = ?", normMob);
				return { ok: false, error: "Too many incorrect OTP attempts. Please request a new OTP." };
			}
			this.ctx.storage.sql.exec(
				"UPDATE password_reset_otps SET attempts = ? WHERE mobile = ?",
				nextAttempts,
				normMob,
			);
			return { ok: false, error: `Invalid OTP. ${5 - nextAttempts} attempt(s) remaining.` };
		}

		this.ctx.storage.sql.exec("DELETE FROM password_reset_otps WHERE mobile = ?", normMob);
		return { ok: true };
	}

	async applyPasswordReset(
		userId: string,
		mobile: string,
		newPassword: string,
	): Promise<{ ok: boolean; error?: string }> {
		const newClean = String(newPassword || "").trim();
		if (newClean.length < 4) {
			return { ok: false, error: "New password/PIN must be at least 4 characters." };
		}
		const normMob = normalizeIndianMobile(mobile);
		const staffRaw = this.readCollection<StaffMember>("salespersons");
		const allStaff = mergeStaffDirectory(staffRaw);
		const target = allStaff.find((u) => {
			if (u.id === userId) return true;
			const uNorm = normalizeIndianMobile(u.mobile);
			return Boolean(normMob && uNorm && uNorm === normMob);
		});
		if (!target) {
			return { ok: false, error: "User record not found." };
		}

		const updated: StaffMember = {
			...target,
			sha: (await sha256Hex(newClean)).toLowerCase(),
			simple: simpleHash(newClean),
		};
		delete updated.pin;

		const now = Date.now();
		this.ctx.storage.sql.exec(
			`INSERT INTO records (collection, id, data, updated_at)
			 VALUES ('salespersons', ?, ?, ?)
			 ON CONFLICT(collection, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
			updated.id,
			JSON.stringify(updated),
			now,
		);
		this.bumpRev();
		return { ok: true };
	}

	private isFinancialCollection(collection: CollectionName): boolean {
		return (
			collection === "orders" ||
			collection === "collections" ||
			collection === "cashHandovers" ||
			collection === "bankDeposits" ||
			collection === "purchaseBills" ||
			collection === "salesReturns" ||
			collection === "partyNotes" ||
			collection === "expenses" ||
			collection === "pettyCashTopups" ||
			collection === "pettyCashKmLogs" ||
			collection === "supplierPayments" ||
			collection === "debitNotes" ||
			collection === "contraEntries"
		);
	}

	private getIndianFinancialYear(dateStr: string): string | null {
		const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dateStr || "").trim());
		if (!m) return null;
		const year = Number(m[1]);
		const month = Number(m[2]);
		const startYear = month >= 4 ? year : year - 1;
		return `${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`;
	}

	private checkPeriodLock(dateStr: unknown): { locked: boolean; reason?: string } {
		const clean = asText(dateStr).trim().slice(0, 10);
		if (!clean || !/^\d{4}-\d{2}-\d{2}$/.test(clean)) return { locked: false };
		const settings = this.getMeta<CompanySettings>("settings", {});
		const lockedBefore = String(settings.lockedBeforeDate || "").trim();
		if (lockedBefore && /^\d{4}-\d{2}-\d{2}$/.test(lockedBefore) && clean <= lockedBefore) {
			return {
				locked: true,
				reason: `Period Locked: Entries on or before ${lockedBefore} are locked by Owner.`,
			};
		}
		const lockedFYs = Array.isArray(settings.lockedFinancialYears)
			? settings.lockedFinancialYears.map((x) => String(x || "").trim())
			: [];
		const fy = this.getIndianFinancialYear(clean);
		if (fy && lockedFYs.includes(fy)) {
			return {
				locked: true,
				reason: `Financial Year Locked: FY ${fy} is closed & locked.`,
			};
		}
		return { locked: false };
	}

	private summarizeAuditRecord(collection: CollectionName, rec: ErpRecord | null): string {
		if (!rec) return "";
		const party = rec.partyName || rec.supplierName || rec.staff || rec.staffName || "";
		const no = rec.orderNo || rec.billNo || rec.dnNo || rec.refNo || rec.receiptNo || "";
		const amt =
			rec.totalAmt ?? rec.amount ?? rec.totalCreditAmt ?? rec.total ?? rec.openingBalance ?? "";
		const dt = rec.date || rec.dispatchDate || "";
		const parts = [
			no ? `#${asText(no)}` : "",
			party ? asText(party) : "",
			amt !== "" ? `₹${asText(amt)}` : "",
			dt ? asText(dt) : "",
		].filter(Boolean);
		return parts.join(" | ") || `${collection}:${rec.id}`;
	}

	private appendAuditLog(
		company: CompanyKey,
		action: "CREATE" | "UPDATE" | "DELETE" | "RESTORE" | "SETTINGS",
		collection: string,
		recordId: string,
		actor: string,
		actorRole: string,
		summary: string,
		before: ErpRecord | null,
		after: ErpRecord | null,
	): void {
		if (collection === "chatMessages" || collection === "auditLogs" || collection === "trash") {
			return;
		}
		const now = Date.now();
		const id = `AUD_${now}_${Math.random().toString(36).slice(2, 7)}`;
		const logItem: ErpRecord = {
			id,
			ts: now,
			date: new Date(now).toISOString().slice(0, 10),
			action,
			collection,
			recordId,
			actor: actor || "System",
			actorRole: actorRole || "",
			summary,
			beforeSummary: before ? this.summarizeAuditRecord(collection as CollectionName, before) : "",
			afterSummary: after ? this.summarizeAuditRecord(collection as CollectionName, after) : "",
		};
		this.ctx.storage.sql.exec(
			`INSERT INTO records (collection, id, data, updated_at) VALUES (?, ?, ?, ?)`,
			"auditLogs",
			id,
			JSON.stringify(logItem),
			now,
		);
		// Prune auditLogs beyond 1000 newest entries to keep snapshot fast
		this.ctx.storage.sql.exec(
			`DELETE FROM records WHERE collection = 'auditLogs' AND id NOT IN (
				SELECT id FROM records WHERE collection = 'auditLogs' ORDER BY updated_at DESC LIMIT 1000
			)`,
		);
		const rev = this.getRev();
		this.broadcast({
			type: "upsert",
			company,
			collection: "auditLogs",
			id,
			item: logItem,
			rev,
			actor,
			ts: now,
		});
	}

	async upsertRecord(
		company: CompanyKey,
		collection: CollectionName,
		rawItem: ErpRecord,
		actor: string,
		actorIsAdmin = false,
		actorRole = "",
	): Promise<{ rev: number; item: ErpRecord; locked?: boolean; forbidden?: boolean; error?: string }> {
		this.ensureSeeded(company);
		if (collection === "auditLogs") {
			throw new Error("Audit logs are immutable");
		}
		if (!rawItem || !rawItem.id) {
			throw new Error("Record id is required");
		}

		const item: ErpRecord = { ...rawItem };
		const id = String(item.id);

		const existingGlobalRows = this.ctx.storage.sql
			.exec<RecordRow>("SELECT data FROM records WHERE collection = ? AND id = ?", collection, id)
			.toArray();
		const existingGlobal =
			existingGlobalRows.length > 0 ? (JSON.parse(existingGlobalRows[0].data) as ErpRecord) : null;

		if (this.isFinancialCollection(collection)) {
			const incomingLock = this.checkPeriodLock(item.date || item.dispatchDate);
			if (incomingLock.locked) {
				return { rev: this.getRev(), item, locked: true, error: incomingLock.reason };
			}
			if (existingGlobal) {
				const existingLock = this.checkPeriodLock(existingGlobal.date || existingGlobal.dispatchDate);
				if (existingLock.locked) {
					return { rev: this.getRev(), item, locked: true, error: existingLock.reason };
				}
			}
		}

		// For salespersons, hash any plaintext PIN before storing and preserve existing hashes if PIN wasn't changed
		if (collection === "salespersons") {
			const staff = item as StaffMember;
			const existingRows = this.ctx.storage.sql
				.exec<RecordRow>(
					"SELECT collection, id, data, updated_at FROM records WHERE collection = 'salespersons' AND id = ?",
					id,
				)
				.toArray();
			const existing =
				existingRows.length > 0 ? (JSON.parse(existingRows[0].data) as StaffMember) : null;

			if (staff.pin && String(staff.pin).trim().length > 0) {
				const cleanPin = String(staff.pin).trim();
				staff.sha = (await sha256Hex(cleanPin)).toLowerCase();
				staff.simple = simpleHash(cleanPin);
				delete staff.pin;
			} else if (existing) {
				staff.sha = staff.sha || existing.sha;
				staff.simple = staff.simple || existing.simple;
				delete staff.pin;
			}
		}

		// For parties, strictly protect creditLimit and existing openingBalance so only Owner / Admin can set or change them
		if (collection === "parties") {
			const existingRows = this.ctx.storage.sql
				.exec<RecordRow>(
					"SELECT data FROM records WHERE collection = 'parties' AND id = ?",
					id,
				)
				.toArray();
			const existing =
				existingRows.length > 0 ? (JSON.parse(existingRows[0].data) as ErpRecord) : null;
			const upRole = String(actorRole || "").toUpperCase();
			const upActor = String(actor || "").toUpperCase();
			const isOwnerActor =
				actorIsAdmin ||
				upRole === "OWNER" ||
				upRole === "CO-OWNER" ||
				(!actorRole &&
					(upActor.includes("SHYAM") ||
						upActor.includes("ROSHAN") ||
						upActor.includes("OWNER") ||
						upActor.includes("ADMIN")));
			if (!isOwnerActor) {
				if (existing) {
					return {
						rev: this.getRev(),
						item,
						forbidden: true,
						error: "Only Owner (Admin) can directly edit existing party details. Please submit an Edit Request.",
					};
				}
				delete item.creditLimit;
				delete item.openingBalance;
			}
		}

		// For partyEditRequests, non-admin staff can only submit Pending requests with safe fields
		if (collection === "partyEditRequests" && !actorIsAdmin) {
			const SAFE_PARTY_FIELDS = new Set([
				"contactPerson",
				"mobile",
				"altMobile",
				"area",
				"address",
				"gstin",
				"notes",
			]);
			if (existingGlobal && String(existingGlobal.status || "Pending") !== "Pending") {
				return {
					rev: this.getRev(),
					item,
					forbidden: true,
					error: "Only Owner (Admin) can modify a decided party edit request.",
				};
			}
			item.status = "Pending";
			item.requestedBy = asText(item.requestedBy || actor);
			item.requestedByRole = asText(item.requestedByRole || actorRole || "Salesperson");
			delete item.decidedBy;
			delete item.decidedAt;
			delete item.decisionReason;
			const rawProposed =
				item.proposed && typeof item.proposed === "object" && !Array.isArray(item.proposed)
					? (item.proposed as Record<string, ErpLeafValue>)
					: {};
			const safeProposed: Record<string, ErpLeafValue> = {};
			for (const key of Object.keys(rawProposed)) {
				if (SAFE_PARTY_FIELDS.has(key)) {
					safeProposed[key] = rawProposed[key];
				}
			}
			item.proposed = safeProposed;
		}

		// For expenses, prevent non-admin staff from self-approving or changing an existing status
		if (collection === "expenses" && !actorIsAdmin) {
			const existingRows = this.ctx.storage.sql
				.exec<RecordRow>(
					"SELECT data FROM records WHERE collection = 'expenses' AND id = ?",
					id,
				)
				.toArray();
			const existing =
				existingRows.length > 0 ? (JSON.parse(existingRows[0].data) as ErpRecord) : null;
			if (
				existing &&
				(existing.status === "Approved" ||
					existing.status === "Paid" ||
					existing.status === "Rejected" ||
					existing.status === "Salary Advance")
			) {
				return {
					rev: this.getRev(),
					item,
					forbidden: true,
					error: "Approved, Paid, or Rejected expenses cannot be modified by staff.",
				};
			}
			item.status = existing && existing.status ? existing.status : "Pending";
		}

		// Protect already-processed returnRequests and replacements from non-admin overwrite
		if ((collection === "returnRequests" || collection === "replacements") && !actorIsAdmin) {
			const existingRows = this.ctx.storage.sql
				.exec<RecordRow>(
					"SELECT data FROM records WHERE collection = ? AND id = ?",
					collection,
					id,
				)
				.toArray();
			const existing =
				existingRows.length > 0 ? (JSON.parse(existingRows[0].data) as ErpRecord) : null;
			if (
				existing &&
				(existing.status === "Approved" ||
					existing.status === "Rejected" ||
					existing.status === "Sent to Company" ||
					existing.status === "Settled")
			) {
				return {
					rev: this.getRev(),
					item,
					forbidden: true,
					error: "Processed return or replacement requests cannot be modified by staff.",
				};
			}
		}

		// For salaryProfiles and salarySlips, only Admin can view, add, or modify
		if ((collection === "salaryProfiles" || collection === "salarySlips") && !actorIsAdmin) {
			return {
				rev: this.getRev(),
				item,
				forbidden: true,
				error: "Only Admin can manage salary profiles and salary slips.",
			};
		}

		// For pettyCashTopups, only Owner / Admin can add or modify top-up entries
		if (collection === "pettyCashTopups" && !actorIsAdmin) {
			return {
				rev: this.getRev(),
				item,
				forbidden: true,
				error: "Only Owner (Admin) can add or modify Expense Account top-ups.",
			};
		}

		// For pettyCashKmLogs, non-admin staff cannot self-approve, mark as Paid, or create/modify Advances
		if (collection === "pettyCashKmLogs" && !actorIsAdmin) {
			const existingRows = this.ctx.storage.sql
				.exec<RecordRow>(
					"SELECT data FROM records WHERE collection = 'pettyCashKmLogs' AND id = ?",
					id,
				)
				.toArray();
			const existing =
				existingRows.length > 0 ? (JSON.parse(existingRows[0].data) as ErpRecord) : null;
			if (item.entryType === "advance" || existing?.entryType === "advance") {
				return {
					rev: this.getRev(),
					item,
					forbidden: true,
					error: "Only Owner (Admin) can add or modify Petrol Advances.",
				};
			}
			if (existing && existing.status === "Paid") {
				return {
					rev: this.getRev(),
					item,
					forbidden: true,
					error: "Paid petrol KM logs cannot be modified by staff.",
				};
			}
			const hasEndKm = item.endKm !== null && item.endKm !== undefined && item.endKm !== "";
			item.status = hasEndKm ? "Pending" : "Open";
			if (existing && typeof existing.ratePerKm === "number") {
				item.ratePerKm = existing.ratePerKm;
			}
		}

		// For collections, protect cheque clearance & bank deposit so only Owner or Accountant can verify
		if (collection === "collections" && item.mode === "Cheque") {
			const existingRows = this.ctx.storage.sql
				.exec<RecordRow>(
					"SELECT data FROM records WHERE collection = 'collections' AND id = ?",
					id,
				)
				.toArray();
			const existing =
				existingRows.length > 0 ? (JSON.parse(existingRows[0].data) as ErpRecord) : null;
			const upRole = String(actorRole || "").toUpperCase();
			const upActor = String(actor || "").toUpperCase();
			const isOwnerOrAccountant =
				actorIsAdmin ||
				upRole === "OWNER" ||
				upRole === "CO-OWNER" ||
				upRole === "ACCOUNTANT" ||
				(!actorRole &&
					(upActor.includes("SHYAM") ||
						upActor.includes("ROSHAN") ||
						upActor.includes("DIPALI") ||
						upActor.includes("DHANSHYAM") ||
						upActor.includes("ACCOUNTANT") ||
						upActor.includes("OWNER") ||
						upActor.includes("ADMIN")));
			if (!isOwnerOrAccountant) {
				if (!existing) {
					item.chequeStatus = "Pending";
					delete item.clearedDate;
					if (item.chequeLocation === "DEPOSITED_BANK") {
						item.chequeLocation = "WITH_COLLECTOR";
					}
					delete item.chequeDepositedDate;
					delete item.chequeDepositedBy;
				} else {
					if (item.chequeStatus === "Cleared" && existing.chequeStatus !== "Cleared") {
						item.chequeStatus = existing.chequeStatus;
						item.chequeLocation = existing.chequeLocation;
						delete item.clearedDate;
					}
					if (item.chequeStatus === "Bounced" && existing.chequeStatus !== "Bounced") {
						item.chequeStatus = existing.chequeStatus;
					}
					if (item.chequeLocation === "DEPOSITED_BANK" && existing.chequeLocation !== "DEPOSITED_BANK") {
						item.chequeLocation = existing.chequeLocation;
						delete item.chequeDepositedDate;
						delete item.chequeDepositedBy;
					}
				}
			}
		}

		this.ensureUniqueSequenceNumbers(collection, item, existingGlobal);

		const now = Date.now();
		this.ctx.storage.sql.exec(
			"INSERT OR REPLACE INTO records (collection, id, data, updated_at) VALUES (?, ?, ?, ?)",
			collection,
			id,
			JSON.stringify(item),
			now,
		);
		const rev = this.bumpRev();
		this.bumpNumberHighWater(company, collection, item, rev, actor, now);

		const publicItem =
			collection === "salespersons"
				? (sanitizeStaffMember(item as StaffMember) as unknown as ErpRecord)
				: item;
		this.broadcast({
			type: "upsert",
			company,
			collection,
			id,
			item: publicItem,
			rev,
			actor,
			ts: now,
		});

		this.appendAuditLog(
			company,
			existingGlobal ? "UPDATE" : "CREATE",
			collection,
			id,
			actor,
			actorRole || (actorIsAdmin ? "Owner" : ""),
			this.summarizeAuditRecord(collection, publicItem),
			existingGlobal,
			publicItem,
		);

		return { rev, item: publicItem };
	}

	async approveReturnRequest(
		company: CompanyKey,
		reqId: string,
		cnRecInput: ErpRecord | null,
		rate: number,
		actor: string,
		actorRole = "",
	): Promise<{
		ok: boolean;
		rev: number;
		returnRequest?: ErpRecord;
		salesReturn?: ErpRecord;
		alreadyHadCn?: boolean;
		locked?: boolean;
		error?: string;
	}> {
		this.ensureSeeded(company);
		const cleanReqId = String(reqId || "").trim();
		if (!cleanReqId) {
			return { ok: false, rev: this.getRev(), error: "Return request id is required" };
		}

		const reqRows = this.ctx.storage.sql
			.exec<RecordRow>(
				"SELECT data FROM records WHERE collection = 'returnRequests' AND id = ?",
				cleanReqId,
			)
			.toArray();
		if (reqRows.length === 0) {
			return { ok: false, rev: this.getRev(), error: "Return request not found" };
		}
		const existingReq = JSON.parse(reqRows[0].data) as ErpRecord;

		const salesReturnRows = this.ctx.storage.sql
			.exec<RecordRow>("SELECT data FROM records WHERE collection = 'salesReturns'")
			.toArray();
		let existingCn: ErpRecord | null = null;
		for (const row of salesReturnRows) {
			try {
				const parsed = JSON.parse(row.data) as ErpRecord;
				if (parsed && parsed.returnRequestId === cleanReqId) {
					existingCn = parsed;
					break;
				}
			} catch {
				// ignore malformed row
			}
		}

		const now = Date.now();
		const nowIso = new Date(now).toISOString();

		if (existingCn) {
			const linkedReq: ErpRecord = {
				...existingReq,
				rate: Number(existingCn.rate || existingReq.rate || 0),
				totalAmt: Number(existingCn.totalCreditAmt || existingReq.totalAmt || 0),
				status: "Approved",
				approvedBy: asText(existingReq.approvedBy || actor, "Owner") || "Owner",
				approvedAt: asText(existingReq.approvedAt, nowIso) || nowIso,
				creditNoteId: existingCn.id,
				cnNo: existingCn.cnNo,
			};
			this.ctx.storage.sql.exec(
				"INSERT OR REPLACE INTO records (collection, id, data, updated_at) VALUES (?, ?, ?, ?)",
				"returnRequests",
				cleanReqId,
				JSON.stringify(linkedReq),
				now,
			);
			const rev = this.bumpRev();
			this.broadcast({
				type: "upsert",
				company,
				collection: "returnRequests",
				id: cleanReqId,
				item: linkedReq,
				rev,
				actor,
				ts: now,
			});
			this.appendAuditLog(
				company,
				"UPDATE",
				"returnRequests",
				cleanReqId,
				actor,
				actorRole || "Owner",
				this.summarizeAuditRecord("returnRequests", linkedReq),
				existingReq,
				linkedReq,
			);
			return {
				ok: true,
				rev,
				returnRequest: linkedReq,
				salesReturn: existingCn,
				alreadyHadCn: true,
			};
		}

		if (!cnRecInput || !cnRecInput.id) {
			return { ok: false, rev: this.getRev(), error: "Credit Note payload is required" };
		}
		const finalRate = Number(rate || cnRecInput.rate || 0);
		if (!Number.isFinite(finalRate) || finalRate <= 0) {
			return { ok: false, rev: this.getRev(), error: "Valid positive rate is required" };
		}

		const lockCheck = this.checkPeriodLock(cnRecInput.date || existingReq.date);
		if (lockCheck.locked) {
			return { ok: false, rev: this.getRev(), locked: true, error: lockCheck.reason };
		}

		const cnRec: ErpRecord = {
			...cnRecInput,
			returnRequestId: cleanReqId,
		};
		const cnId = String(cnRec.id);
		const updatedReq: ErpRecord = {
			...existingReq,
			rate: finalRate,
			totalAmt: Number(cnRec.totalCreditAmt || existingReq.totalAmt || 0),
			status: "Approved",
			approvedBy: actor || "Owner",
			approvedAt: nowIso,
			creditNoteId: cnId,
			cnNo: cnRec.cnNo,
		};

		let rev = this.getRev();
		this.ctx.storage.transactionSync(() => {
			this.ctx.storage.sql.exec(
				"INSERT OR REPLACE INTO records (collection, id, data, updated_at) VALUES (?, ?, ?, ?)",
				"salesReturns",
				cnId,
				JSON.stringify(cnRec),
				now,
			);
			this.ctx.storage.sql.exec(
				"INSERT OR REPLACE INTO records (collection, id, data, updated_at) VALUES (?, ?, ?, ?)",
				"returnRequests",
				cleanReqId,
				JSON.stringify(updatedReq),
				now,
			);
			rev = this.bumpRev();
		});

		this.broadcast({
			type: "upsert",
			company,
			collection: "salesReturns",
			id: cnId,
			item: cnRec,
			rev,
			actor,
			ts: now,
		});
		this.broadcast({
			type: "upsert",
			company,
			collection: "returnRequests",
			id: cleanReqId,
			item: updatedReq,
			rev,
			actor,
			ts: now,
		});
		this.appendAuditLog(
			company,
			"CREATE",
			"salesReturns",
			cnId,
			actor,
			actorRole || "Owner",
			this.summarizeAuditRecord("salesReturns", cnRec),
			null,
			cnRec,
		);
		this.appendAuditLog(
			company,
			"UPDATE",
			"returnRequests",
			cleanReqId,
			actor,
			actorRole || "Owner",
			this.summarizeAuditRecord("returnRequests", updatedReq),
			existingReq,
			updatedReq,
		);

		return {
			ok: true,
			rev,
			returnRequest: updatedReq,
			salesReturn: cnRec,
			alreadyHadCn: false,
		};
	}

	async cancelOrderBill(
		company: CompanyKey,
		orderId: string,
		reason: string,
		forceConfirm: boolean,
		actor: string,
		actorId = "",
		actorRole = "Owner",
	): Promise<{
		ok: boolean;
		rev: number;
		order?: ErpRecord;
		locked?: boolean;
		requiresWarningConfirm?: boolean;
		warnings?: string[];
		error?: string;
	}> {
		this.ensureSeeded(company);
		const cleanOrderId = String(orderId || "").trim();
		const cleanReason = String(reason || "").trim();
		if (!cleanOrderId) {
			return { ok: false, rev: this.getRev(), error: "Order id is required" };
		}
		if (!cleanReason) {
			return { ok: false, rev: this.getRev(), error: "Cancellation reason is required" };
		}

		const rows = this.ctx.storage.sql
			.exec<RecordRow>(
				"SELECT data FROM records WHERE collection = 'orders' AND id = ?",
				cleanOrderId,
			)
			.toArray();
		if (rows.length === 0) {
			return { ok: false, rev: this.getRev(), error: "Order not found" };
		}
		const existing = JSON.parse(rows[0].data) as ErpRecord;

		if (String(existing.status || "").toUpperCase() === "CANCELLED") {
			return { ok: false, rev: this.getRev(), error: "Bill is already cancelled" };
		}

		const hasBill = Boolean(existing.gstInvoiceNo) || Number(existing.dispatchedQty || 0) > 0;
		if (!hasBill) {
			return {
				ok: false,
				rev: this.getRev(),
				error: "Only billed or dispatched orders can be cancelled as a bill",
			};
		}

		const lockCheck = this.checkPeriodLock(
			existing.billDate || existing.dispatchDate || existing.date,
		);
		if (lockCheck.locked) {
			return { ok: false, rev: this.getRev(), locked: true, error: lockCheck.reason };
		}

		const warnings: string[] = [];
		const isPhysicallyDispatched =
			Number(existing.dispatchedQty || 0) > 0 &&
			(Boolean(existing.actualDispatchDate) ||
				Boolean(existing.isPhysicallyDispatched) ||
				String(existing.status || "") === "Dispatched" ||
				String(existing.status || "") === "Completed");
		if (isPhysicallyDispatched) {
			warnings.push(
				"This order is marked as Dispatched. If goods were physically sent, consider issuing a Credit Note (CN) instead.",
			);
		}

		const invNo = asText(existing.gstInvoiceNo).trim();
		const colRows = this.ctx.storage.sql
			.exec<RecordRow>("SELECT data FROM records WHERE collection = 'collections'")
			.toArray();
		const hasLinkedPayment = colRows.some((row: RecordRow) => {
			try {
				const c = JSON.parse(row.data) as ErpRecord;
				if (!c) return false;
				if (asText(c.orderId) === cleanOrderId) return true;
				if (invNo && (asText(c.billNo) === invNo || asText(c.invoiceNo) === invNo)) return true;
				return false;
			} catch {
				return false;
			}
		});
		if (hasLinkedPayment) {
			warnings.push(
				"A Payment/Receipt is linked to this bill. Cancelling will reverse the bill outstanding.",
			);
		}

		const srRows = this.ctx.storage.sql
			.exec<RecordRow>("SELECT data FROM records WHERE collection = 'salesReturns'")
			.toArray();
		const hasLinkedCn = srRows.some((row: RecordRow) => {
			try {
				const r = JSON.parse(row.data) as ErpRecord;
				if (!r) return false;
				if (asText(r.orderId) === cleanOrderId) return true;
				if (invNo && (asText(r.invoiceNo) === invNo || asText(r.billNo) === invNo)) return true;
				return false;
			} catch {
				return false;
			}
		});
		if (hasLinkedCn) {
			warnings.push(
				"A Credit Note (Sales Return) is linked to this bill. Verify party ledger after cancelling.",
			);
		}

		if (warnings.length > 0 && !forceConfirm) {
			return {
				ok: false,
				rev: this.getRev(),
				requiresWarningConfirm: true,
				warnings,
				error: warnings[0],
			};
		}

		const now = Date.now();
		const nowIso = new Date(now).toISOString();
		const updatedItems = Array.isArray(existing.items)
			? (existing.items as ErpSubObject[]).map(
					(itemObj): ErpSubObject => ({
						...itemObj,
						previousDispatchedQty: Number(itemObj.dispatchedQty || 0),
						dispatchedQty: 0,
					}),
				)
			: existing.items;

		const updatedOrder: ErpRecord = {
			...existing,
			previousStatus: asText(existing.status),
			previousDispatchedQty: Number(existing.dispatchedQty || 0),
			status: "CANCELLED",
			dispatchedQty: 0,
			items: updatedItems,
			cancelledAt: nowIso,
			cancelledBy: actor || "Owner",
			cancelledById: actorId || "",
			cancelReason: cleanReason,
		};

		this.ctx.storage.sql.exec(
			`INSERT INTO records (collection, id, data, updated_at)
			 VALUES ('orders', ?, ?, ?)
			 ON CONFLICT(collection, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
			cleanOrderId,
			JSON.stringify(updatedOrder),
			now,
		);

		const rev = this.bumpRev();
		this.broadcast({
			type: "upsert",
			company,
			collection: "orders",
			id: cleanOrderId,
			item: updatedOrder,
			rev,
			actor,
			ts: now,
		});
		this.appendAuditLog(
			company,
			"UPDATE",
			"orders",
			cleanOrderId,
			actor,
			actorRole || "Owner",
			`Cancelled Bill ${invNo || asText(existing.memoNo || existing.orderNo)} (${cleanReason})`,
			existing,
			updatedOrder,
		);

		return {
			ok: true,
			rev,
			order: updatedOrder,
		};
	}

	async setOrderHoldStatus(
		company: CompanyKey,
		orderId: string,
		hold: boolean,
		reason: string,
		actor: string,
		actorId: string,
		actorRole: string,
		actorIsAdmin: boolean,
	): Promise<{
		ok: boolean;
		rev?: number;
		order?: ErpRecord;
		error?: string;
		forbidden?: boolean;
	}> {
		const cleanOrderId = String(orderId || "").trim();
		const cleanReason = String(reason || "").trim().slice(0, 240);
		if (!cleanOrderId) {
			return { ok: false, error: "Order id is required" };
		}

		const rows = this.ctx.storage.sql
			.exec<RecordRow>(
				"SELECT data FROM records WHERE collection = 'orders' AND id = ?",
				cleanOrderId,
			)
			.toArray();
		if (rows.length === 0) {
			return { ok: false, error: "Order not found" };
		}

		const existing = JSON.parse(rows[0].data) as ErpRecord;
		const roleLower = String(actorRole || "").trim().toLowerCase();
		const isPrivileged =
			actorIsAdmin ||
			roleLower === "manager" ||
			roleLower === "co-owner" ||
			roleLower === "owner";

		if (!isPrivileged) {
			if (roleLower !== "salesperson") {
				return {
					ok: false,
					forbidden: true,
					error: "Only Admin, Manager, or Salesperson (own orders) can hold or resume orders.",
				};
			}
			const existingSpId = asText(existing.salespersonId).trim();
			const matchesId = Boolean(actorId && existingSpId && existingSpId === actorId);
			const myName = String(actor || "").trim().toUpperCase();
			const spName = asText(existing.salespersonName).trim().toUpperCase();
			const firstName = myName.split(" ")[0] || "";
			const matchesName =
				Boolean(myName && spName) &&
				(spName === myName ||
					(myName.includes("GOPAL") && spName.includes("GOPAL")) ||
					((myName.includes("VIKARAM") || myName.includes("VIKRAM")) &&
						(spName.includes("VIKARAM") || spName.includes("VIKRAM"))) ||
					(firstName.length >= 3 && spName.includes(firstName)));
			if (!matchesId && !matchesName) {
				return {
					ok: false,
					forbidden: true,
					error: "Salespersons can only hold or resume their own orders.",
				};
			}
		}

		const existingStatusUpper = asText(existing.status).trim().toUpperCase();
		if (existingStatusUpper === "CANCELLED") {
			return { ok: false, error: "Cancelled orders cannot be put on hold or resumed." };
		}

		const ordQ = Number(existing.orderQty || 0);
		const dispQ = Number(existing.dispatchedQty || 0);
		if (hold) {
			if (ordQ > 0 && ordQ - dispQ <= 0) {
				return { ok: false, error: "Dispatched / completed orders cannot be put on hold." };
			}
			if (existingStatusUpper === "HOLD") {
				return { ok: true, rev: this.getRev(), order: existing };
			}
		} else {
			if (existingStatusUpper !== "HOLD") {
				return { ok: true, rev: this.getRev(), order: existing };
			}
		}

		const now = Date.now();
		const nowIso = new Date(now).toISOString();
		let updatedOrder: ErpRecord;
		if (hold) {
			updatedOrder = {
				...existing,
				previousStatusBeforeHold: asText(existing.status || "Pending"),
				status: "HOLD",
				holdReason: cleanReason,
				heldAt: nowIso,
				heldBy: actor || "Staff",
				heldById: actorId || "",
				heldByRole: actorRole || "",
			};
		} else {
			const prevSt = asText(existing.previousStatusBeforeHold).trim();
			const restoredStatus =
				prevSt && prevSt.toUpperCase() !== "HOLD" && prevSt.toUpperCase() !== "CANCELLED"
					? prevSt
					: dispQ > 0
						? "Partial"
						: "Pending";
			updatedOrder = {
				...existing,
				status: restoredStatus,
				holdReason: "",
				resumedAt: nowIso,
				resumedBy: actor || "Staff",
			};
		}

		this.ctx.storage.sql.exec(
			`INSERT INTO records (collection, id, data, updated_at)
			 VALUES ('orders', ?, ?, ?)
			 ON CONFLICT(collection, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
			cleanOrderId,
			JSON.stringify(updatedOrder),
			now,
		);

		const rev = this.bumpRev();
		this.broadcast({
			type: "upsert",
			company,
			collection: "orders",
			id: cleanOrderId,
			item: updatedOrder,
			rev,
			actor,
			ts: now,
		});
		const memoLabel = asText(existing.memoNo || existing.orderNo || cleanOrderId);
		this.appendAuditLog(
			company,
			"UPDATE",
			"orders",
			cleanOrderId,
			actor,
			actorRole || "Staff",
			hold
				? `Put Order ${memoLabel} on Hold${cleanReason ? ` (${cleanReason})` : ""}`
				: `Resumed Order ${memoLabel} from Hold`,
			existing,
			updatedOrder,
		);

		return {
			ok: true,
			rev,
			order: updatedOrder,
		};
	}

	async decidePartyEditRequest(
		company: CompanyKey,
		reqId: string,
		decision: "Approved" | "Rejected",
		actor: string,
		actorIsAdmin: boolean,
		actorRole = "",
		reason = "",
	): Promise<{
		ok: boolean;
		rev: number;
		forbidden?: boolean;
		error?: string;
		request?: ErpRecord;
		party?: ErpRecord | null;
	}> {
		this.ensureSeeded(company);
		if (!actorIsAdmin) {
			return {
				ok: false,
				rev: this.getRev(),
				forbidden: true,
				error: "Only Owner (Admin) can approve or reject party edit requests.",
			};
		}
		const cleanReqId = asText(reqId).trim();
		if (!cleanReqId) {
			return { ok: false, rev: this.getRev(), error: "Request id is required" };
		}
		const reqRows = this.ctx.storage.sql
			.exec<RecordRow>(
				"SELECT data FROM records WHERE collection = 'partyEditRequests' AND id = ?",
				cleanReqId,
			)
			.toArray();
		if (reqRows.length === 0) {
			return { ok: false, rev: this.getRev(), error: "Party edit request not found" };
		}
		const existingReq = JSON.parse(reqRows[0].data) as ErpRecord;
		if (String(existingReq.status || "Pending") !== "Pending") {
			return {
				ok: false,
				rev: this.getRev(),
				error: `Request is already ${existingReq.status}`,
			};
		}

		const now = Date.now();
		let updatedParty: ErpRecord | null = null;
		let partyId = "";
		let existingParty: ErpRecord | null = null;

		if (decision === "Approved") {
			partyId = asText(existingReq.partyId).trim();
			const partyRows = this.ctx.storage.sql
				.exec<RecordRow>("SELECT data FROM records WHERE collection = 'parties' AND id = ?", partyId)
				.toArray();
			if (partyRows.length === 0) {
				return { ok: false, rev: this.getRev(), error: "Target party not found" };
			}
			existingParty = JSON.parse(partyRows[0].data) as ErpRecord;
			const proposed =
				existingReq.proposed &&
				typeof existingReq.proposed === "object" &&
				!Array.isArray(existingReq.proposed)
					? (existingReq.proposed as Record<string, ErpLeafValue>)
					: {};
			const SAFE_FIELDS = [
				"contactPerson",
				"mobile",
				"altMobile",
				"area",
				"address",
				"gstin",
				"notes",
			] as const;
			updatedParty = { ...existingParty };
			for (const field of SAFE_FIELDS) {
				if (Object.prototype.hasOwnProperty.call(proposed, field)) {
					updatedParty[field] = proposed[field];
				}
			}
			updatedParty.updatedAt = now;
			updatedParty.updatedBy = actor;
		}
		const updatedReq: ErpRecord = {
			...existingReq,
			status: decision,
			decidedBy: actor,
			decidedAt: now,
			decisionReason: asText(reason).trim(),
			updatedAt: now,
		};

		let partyRev = this.getRev();
		let rev = partyRev;
		this.ctx.storage.transactionSync(() => {
			if (updatedParty) {
				this.ctx.storage.sql.exec(
					"INSERT OR REPLACE INTO records (collection, id, data, updated_at) VALUES (?, ?, ?, ?)",
					"parties",
					partyId,
					JSON.stringify(updatedParty),
					now,
				);
				partyRev = this.bumpRev();
			}
			this.ctx.storage.sql.exec(
				"INSERT OR REPLACE INTO records (collection, id, data, updated_at) VALUES (?, ?, ?, ?)",
				"partyEditRequests",
				cleanReqId,
				JSON.stringify(updatedReq),
				now,
			);
			rev = this.bumpRev();
		});

		if (updatedParty) {
			this.broadcast({
				type: "upsert",
				company,
				collection: "parties",
				id: partyId,
				item: updatedParty,
				rev: partyRev,
				actor,
				ts: now,
			});
			this.appendAuditLog(
				company,
				"UPDATE",
				"parties",
				partyId,
				actor,
				actorRole || "Owner",
				this.summarizeAuditRecord("parties", updatedParty),
				existingParty,
				updatedParty,
			);
		}
		this.broadcast({
			type: "upsert",
			company,
			collection: "partyEditRequests",
			id: cleanReqId,
			item: updatedReq,
			rev,
			actor,
			ts: now,
		});
		this.appendAuditLog(
			company,
			"UPDATE",
			"partyEditRequests",
			cleanReqId,
			actor,
			actorRole || "Owner",
			this.summarizeAuditRecord("partyEditRequests", updatedReq),
			existingReq,
			updatedReq,
		);

		return { ok: true, rev, request: updatedReq, party: updatedParty };
	}

	private ensureUniqueSequenceNumbers(
		collection: CollectionName,
		item: ErpRecord,
		existingGlobal: ErpRecord | null,
	): void {
		const id = String(item.id);
		const parseTrailingNum = (val: unknown): number => {
			const m = asText(val).trim().match(/(\d+)$/);
			if (!m) return 0;
			const n = parseInt(m[1], 10);
			return Number.isFinite(n) && n > 0 ? n : 0;
		};
		const hw = this.getMeta<CompanySettings>("settings", {}).numberHighWater || {};

		if (collection === "orders") {
			const rows = this.ctx.storage.sql
				.exec<RecordRow>("SELECT id, data FROM records WHERE collection = 'orders'")
				.toArray();
			const others = rows
				.filter((r) => r.id !== id)
				.map((r) => {
					try {
						return JSON.parse(r.data) as ErpRecord;
					} catch {
						return null;
					}
				})
				.filter((x): x is ErpRecord => Boolean(x));

			if (!existingGlobal && !item.isReplacementDiff) {
				const incomingMemo = asText(item.memoNo).trim().toUpperCase();
				const incomingOrdNo = asText(item.orderNo).trim().toUpperCase();
				const hasDupOrder = others.some((o) => {
					const oMemo = asText(o.memoNo).trim().toUpperCase();
					const oOrd = asText(o.orderNo).trim().toUpperCase();
					return (incomingMemo && oMemo === incomingMemo) || (incomingOrdNo && oOrd === incomingOrdNo);
				});
				if (hasDupOrder) {
					let maxOrd = Math.max(199, Number(hw.orderNo || 0));
					for (const o of others) {
						const n = parseTrailingNum(o.memoNo || o.orderNo);
						if (n > maxOrd) maxOrd = n;
					}
					const nextOrd = maxOrd + 1;
					item.orderNo = String(nextOrd);
					if (incomingMemo.startsWith("OB-")) {
						item.memoNo = `OB-${nextOrd}`;
					}
				}
			}

			const incomingInv = asText(item.gstInvoiceNo).trim();
			const hadInvBefore = Boolean(existingGlobal && asText(existingGlobal.gstInvoiceNo).trim());
			if (incomingInv && !hadInvBefore) {
				const dupInv = others.some(
					(o) => asText(o.gstInvoiceNo).trim().toUpperCase() === incomingInv.toUpperCase(),
				);
				if (dupInv) {
					const partsMatch = incomingInv.match(/^([A-Za-z0-9-]+)\/(\d{2}-\d{2})\/(\d+)$/);
					if (partsMatch) {
						const [, prefix, fyLabel] = partsMatch;
						let maxInv = Number(hw[`gstInv_${fyLabel}`] || 0);
						for (const o of others) {
							const oInv = asText(o.gstInvoiceNo).trim();
							if (!oInv) continue;
							const fyM = oInv.match(/\/(\d{2}-\d{2})\//);
							if (fyM && fyM[1] !== fyLabel) continue;
							const n = parseTrailingNum(oInv);
							if (n > maxInv) maxInv = n;
						}
						const nextInvSeq = String(Math.max(1, maxInv + 1)).padStart(3, "0");
						item.gstInvoiceNo = `${prefix}/${fyLabel}/${nextInvSeq}`;
						if (asText(item.dcNo).startsWith("DC-")) {
							item.dcNo = `DC-${nextInvSeq}`;
						}
					}
				}
			}
		} else if (collection === "collections" && !existingGlobal) {
			const incomingRcp = asText(item.receiptNo).trim();
			if (/^RCP-\d+$/i.test(incomingRcp)) {
				const rows = this.ctx.storage.sql
					.exec<RecordRow>("SELECT id, data FROM records WHERE collection = 'collections'")
					.toArray();
				const others = rows
					.filter((r) => r.id !== id)
					.map((r) => {
						try {
							return JSON.parse(r.data) as ErpRecord;
						} catch {
							return null;
						}
					})
					.filter((x): x is ErpRecord => Boolean(x));
				const dupRcp = others.some(
					(c) => asText(c.receiptNo).trim().toUpperCase() === incomingRcp.toUpperCase(),
				);
				if (dupRcp) {
					let maxRcp = Math.max(99, Number(hw.rcpNo || 0));
					for (const c of others) {
						const s = asText(c.receiptNo).trim();
						if (/^RCP-\d+$/i.test(s)) {
							const n = parseTrailingNum(s);
							if (n > maxRcp) maxRcp = n;
						}
					}
					item.receiptNo = `RCP-${maxRcp + 1}`;
				}
			}
		} else if (collection === "salesReturns" && !existingGlobal) {
			const incomingCn = asText(item.cnNo).trim();
			const cnMatch = incomingCn.match(/^CN\/(\d{2}-\d{2})\/(\d+)$/i);
			if (cnMatch) {
				const fyLabel = cnMatch[1];
				const rows = this.ctx.storage.sql
					.exec<RecordRow>("SELECT id, data FROM records WHERE collection = 'salesReturns'")
					.toArray();
				const others = rows
					.filter((r) => r.id !== id)
					.map((r) => {
						try {
							return JSON.parse(r.data) as ErpRecord;
						} catch {
							return null;
						}
					})
					.filter((x): x is ErpRecord => Boolean(x));
				const dupCn = others.some(
					(r) => asText(r.cnNo).trim().toUpperCase() === incomingCn.toUpperCase(),
				);
				if (dupCn) {
					let maxCn = 0;
					for (const r of others) {
						const m = asText(r.cnNo).trim().match(new RegExp(`^CN/${fyLabel}/(\\d+)$`, "i"));
						if (m) {
							const n = parseInt(m[1], 10);
							if (Number.isFinite(n) && n > maxCn) maxCn = n;
						}
					}
					item.cnNo = `CN/${fyLabel}/${String(maxCn + 1).padStart(3, "0")}`;
				}
			}
		}
	}

	private bumpNumberHighWater(
		company: CompanyKey,
		collection: CollectionName,
		record: Record<string, unknown>,
		rev: number,
		actor: string,
		ts: number,
	): void {
		if (!record) return;
		const updates: Record<string, number> = {};
		const parseTrailingNum = (val: unknown): number => {
			const m = asText(val).trim().match(/(\d+)$/);
			if (!m) return 0;
			const n = parseInt(m[1], 10);
			return Number.isFinite(n) && n > 0 ? n : 0;
		};

		if (collection === "orders") {
			const ordNum = parseTrailingNum(record.memoNo || record.orderNo);
			if (ordNum > 0) updates.orderNo = ordNum;
			if (record.gstInvoiceNo) {
				const invStr = asText(record.gstInvoiceNo).trim();
				const fyMatch = invStr.match(/\/(\d{2}-\d{2})\//);
				const invNum = parseTrailingNum(invStr);
				if (fyMatch && invNum > 0) {
					updates[`gstInv_${fyMatch[1]}`] = invNum;
				}
			}
		} else if (collection === "purchaseBills") {
			const billStr = asText(record.billNo).trim();
			if (/^PUR-\d+$/i.test(billStr)) {
				const purNum = parseTrailingNum(billStr);
				if (purNum > 0) updates.purNo = purNum;
			}
		} else if (collection === "collections") {
			const rcpStr = asText(record.receiptNo).trim();
			if (/^RCP-\d+$/i.test(rcpStr)) {
				const rcpNum = parseTrailingNum(rcpStr);
				if (rcpNum > 0) updates.rcpNo = rcpNum;
			}
		} else if (collection === "partyNotes") {
			const pnStr = asText(record.noteNo).trim();
			if (/^(CN-ADJ|PDN)-\d+$/i.test(pnStr)) {
				const pnNum = parseTrailingNum(pnStr);
				const key = record.noteType === "DN" ? "partyDnNo" : "partyCnNo";
				if (pnNum > 0) updates[key] = pnNum;
			}
		} else if (collection === "debitNotes") {
			const dnStr = asText(record.dnNo).trim();
			if (/^(DN|SCN)-\d+$/i.test(dnStr)) {
				const dnNum = parseTrailingNum(dnStr);
				if (dnNum > 0) updates.dnNo = dnNum;
			}
		}

		const entries = Object.entries(updates);
		if (entries.length === 0) return;

		const currentSettings = this.getMeta<CompanySettings>("settings", {});
		const currentHw = { ...currentSettings.numberHighWater };
		let changed = false;
		for (const [k, v] of entries) {
			const prev = Number(currentHw[k] || 0);
			if (v > prev) {
				currentHw[k] = v;
				changed = true;
			}
		}
		if (!changed) return;

		const nextSettings: CompanySettings = {
			...currentSettings,
			numberHighWater: currentHw,
		};
		this.setMeta("settings", nextSettings);
		this.broadcast({
			type: "settings",
			company,
			settings: nextSettings,
			rev,
			actor,
			ts,
		});
	}

	private collectMediaIds(record: Record<string, unknown>, out: Set<string>): void {
		for (const key of ["proofMediaId", "chequePhotoMediaId", "photoMediaId", "mediaId"]) {
			const val = record[key];
			if (typeof val === "string" && val.trim()) out.add(val.trim());
		}
		for (const key of ["proofPhoto", "chequePhoto", "photoUrl", "mediaUrl", "proofUrl", "startPhoto", "endPhoto"]) {
			const val = record[key];
			if (typeof val === "string") {
				const match = val.match(/\/api\/media\/([^?&#]+)/);
				if (match && match[1]) out.add(decodeURIComponent(match[1]));
			}
		}
	}

	async deleteRecord(
		company: CompanyKey,
		collection: CollectionName,
		id: string,
		actor: string,
		actorId?: string,
		actorIsAdmin = true,
	): Promise<{
		rev: number;
		deleted: boolean;
		forbidden?: boolean;
		locked?: boolean;
		error?: string;
		trashedItem?: ErpRecord;
	}> {
		this.ensureSeeded(company);
		if (collection === "auditLogs") {
			return { rev: this.getRev(), deleted: false, forbidden: true };
		}
		const existingRows = this.ctx.storage.sql
			.exec<RecordRow>("SELECT data FROM records WHERE collection = ? AND id = ?", collection, id)
			.toArray();

		let parsedExisting: Record<string, unknown> | null = null;
		if (existingRows.length > 0) {
			try {
				parsedExisting = JSON.parse(existingRows[0].data) as Record<string, unknown>;
			} catch {
				parsedExisting = null;
			}
		}

		if (parsedExisting && this.isFinancialCollection(collection)) {
			const lockCheck = this.checkPeriodLock(parsedExisting.date || parsedExisting.dispatchDate);
			if (lockCheck.locked) {
				return { rev: this.getRev(), deleted: false, locked: true, error: lockCheck.reason };
			}
		}

		if (
			(collection === "pettyCashTopups" || collection === "pettyCashKmLogs") &&
			!actorIsAdmin
		) {
			return { rev: this.getRev(), deleted: false, forbidden: true };
		}

		if (parsedExisting && collection === "chatMessages") {
			const senderId = asText(parsedExisting.senderId);
			const isBotMsg = parsedExisting.isBot === true || senderId === "ERP_BOT";
			if (isBotMsg) {
				// System / ERP Bot messages can strictly ONLY be deleted by Owner (Shyam or Roshan)
				const actorUpper = String(actor || "").toUpperCase();
				const isOwner = actorIsAdmin || actorUpper.includes("SHYAM") || actorUpper.includes("ROSHAN");
				if (!isOwner) {
					return { rev: this.getRev(), deleted: false, forbidden: true };
				}
			} else if (!actorIsAdmin) {
				if (!actorId || senderId !== actorId) {
					return { rev: this.getRev(), deleted: false, forbidden: true };
				}
			}
		}

		// Soft-delete all business, financial, and master records into the Owner-only "trash" collection
		if (parsedExisting && TRASHABLE_COLLECTIONS.has(collection)) {
			const trashId = `TRASH_${collection}_${id}`;
			const trashItem: ErpRecord = {
				id: trashId,
				originalCollection: collection,
				originalId: id,
				deletedAt: new Date().toISOString(),
				deletedBy: actor,
				deletedById: actorId || "",
				data: parsedExisting as unknown as ErpRecord[string],
			};
			const now = Date.now();
			this.ctx.storage.sql.exec(
				`INSERT INTO records (collection, id, data, updated_at)
				 VALUES (?, ?, ?, ?)
				 ON CONFLICT(collection, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
				"trash",
				trashId,
				JSON.stringify(trashItem),
				now,
			);
			this.ctx.storage.sql.exec(
				"DELETE FROM records WHERE collection = ? AND id = ?",
				collection,
				id,
			);
			const rev = this.bumpRev();
			this.bumpNumberHighWater(company, collection, parsedExisting, rev, actor, now);
			this.broadcast({
				type: "upsert",
				company,
				collection: "trash",
				id: trashId,
				item: trashItem,
				rev,
				actor,
				ts: now,
			});
			this.broadcast({
				type: "delete",
				company,
				collection,
				id,
				rev,
				actor,
				ts: now,
			});
			this.appendAuditLog(
				company,
				"DELETE",
				collection,
				id,
				actor,
				actorIsAdmin ? "Owner" : "",
				`Moved to Trash: ${this.summarizeAuditRecord(collection, parsedExisting as ErpRecord)}`,
				parsedExisting as ErpRecord,
				null,
			);
			return { rev, deleted: true, trashedItem: trashItem };
		}

		if (parsedExisting) {
			const mediaIds = new Set<string>();
			this.collectMediaIds(parsedExisting, mediaIds);
			if (
				collection === "trash" &&
				parsedExisting.data &&
				typeof parsedExisting.data === "object"
			) {
				this.collectMediaIds(parsedExisting.data as Record<string, unknown>, mediaIds);
			}
			for (const mId of mediaIds) {
				this.ctx.storage.sql.exec("DELETE FROM media WHERE id = ?", mId);
			}
		}

		this.ctx.storage.sql.exec(
			"DELETE FROM records WHERE collection = ? AND id = ?",
			collection,
			id,
		);
		const rev = this.bumpRev();
		this.broadcast({
			type: "delete",
			company,
			collection,
			id,
			rev,
			actor,
			ts: Date.now(),
		});
		if (parsedExisting) {
			this.appendAuditLog(
				company,
				"DELETE",
				collection,
				id,
				actor,
				actorIsAdmin ? "Owner" : "",
				`Deleted: ${this.summarizeAuditRecord(collection, parsedExisting as ErpRecord)}`,
				parsedExisting as ErpRecord,
				null,
			);
		}
		return { rev, deleted: existingRows.length > 0 };
	}

	async restoreFromTrash(
		company: CompanyKey,
		trashId: string,
		actor: string,
	): Promise<{
		rev: number;
		restored: boolean;
		locked?: boolean;
		error?: string;
		collection?: CollectionName;
		item?: ErpRecord;
	}> {
		this.ensureSeeded(company);
		const rows = this.ctx.storage.sql
			.exec<RecordRow>("SELECT data FROM records WHERE collection = 'trash' AND id = ?", trashId)
			.toArray();
		if (rows.length === 0) {
			return { rev: this.getRev(), restored: false };
		}
		let parsed: Record<string, unknown>;
		try {
			parsed = JSON.parse(rows[0].data) as Record<string, unknown>;
		} catch {
			return { rev: this.getRev(), restored: false };
		}
		const origCol = parsed.originalCollection as CollectionName;
		if (!TRASHABLE_COLLECTIONS.has(origCol)) {
			return { rev: this.getRev(), restored: false };
		}
		const origData = parsed.data as ErpRecord | undefined;
		if (!origData || typeof origData !== "object") {
			return { rev: this.getRev(), restored: false };
		}
		const origId = asText(origData.id || parsed.originalId).trim();
		if (!origId) {
			return { rev: this.getRev(), restored: false };
		}
		if (this.isFinancialCollection(origCol)) {
			const lockCheck = this.checkPeriodLock(origData.date || origData.dispatchDate);
			if (lockCheck.locked) {
				return { rev: this.getRev(), restored: false, locked: true, error: lockCheck.reason };
			}
		}
		const restoredItem: ErpRecord = { ...origData, id: origId };
		const publicRestored: ErpRecord =
			origCol === "salespersons"
				? (sanitizeStaffMember(restoredItem as StaffMember) as unknown as ErpRecord)
				: restoredItem;
		const now = Date.now();
		this.ctx.storage.sql.exec(
			`INSERT INTO records (collection, id, data, updated_at)
			 VALUES (?, ?, ?, ?)
			 ON CONFLICT(collection, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
			origCol,
			origId,
			JSON.stringify(restoredItem),
			now,
		);
		this.ctx.storage.sql.exec("DELETE FROM records WHERE collection = 'trash' AND id = ?", trashId);
		const rev = this.bumpRev();
		this.broadcast({
			type: "upsert",
			company,
			collection: origCol,
			id: origId,
			item: publicRestored,
			rev,
			actor,
			ts: now,
		});
		this.broadcast({
			type: "delete",
			company,
			collection: "trash",
			id: trashId,
			rev,
			actor,
			ts: now,
		});
		this.appendAuditLog(
			company,
			"RESTORE",
			origCol,
			origId,
			actor,
			"Owner",
			`Restored from Trash: ${this.summarizeAuditRecord(origCol, publicRestored)}`,
			null,
			publicRestored,
		);
		return { rev, restored: true, collection: origCol, item: publicRestored };
	}

	async updateSettings(
		company: CompanyKey,
		patch: CompanySettings,
		actor: string,
	): Promise<{ rev: number; settings: CompanySettings }> {
		this.ensureSeeded(company);
		const current = this.getMeta<CompanySettings>("settings", {});
		const next = { ...current, ...patch };
		this.setMeta("settings", next);
		const rev = this.bumpRev();
		this.broadcast({
			type: "settings",
			company,
			settings: next,
			rev,
			actor,
			ts: Date.now(),
		});
		this.appendAuditLog(
			company,
			"SETTINGS",
			"settings",
			"company_settings",
			actor,
			"Owner",
			`Updated settings (${Object.keys(patch).join(", ")})`,
			null,
			null,
		);
		return { rev, settings: next };
	}

	async getFestivalGreetingState(): Promise<{
		message?: string;
		locked?: boolean;
		hideSent?: boolean;
		sentPhones: Record<string, number>;
	}> {
		this.ensureSeeded("MADHAV");
		const data = this.getMeta<{
			message?: string;
			locked?: boolean;
			hideSent?: boolean;
			sentPhones?: Record<string, number>;
		}>("festival_greeting", {});
		return {
			message: typeof data.message === "string" ? data.message : undefined,
			locked: typeof data.locked === "boolean" ? data.locked : undefined,
			hideSent: typeof data.hideSent === "boolean" ? data.hideSent : undefined,
			sentPhones: data.sentPhones && typeof data.sentPhones === "object" ? data.sentPhones : {},
		};
	}

	async updateFestivalGreetingState(patch: {
		message?: string;
		locked?: boolean;
		hideSent?: boolean;
		markPhone?: string;
		markPhones?: string[];
		resetSent?: boolean;
	}): Promise<{
		message?: string;
		locked?: boolean;
		hideSent?: boolean;
		sentPhones: Record<string, number>;
	}> {
		this.ensureSeeded("MADHAV");
		const current = await this.getFestivalGreetingState();
		const nextSent = patch.resetSent ? {} : { ...current.sentPhones };
		if (Array.isArray(patch.markPhones)) {
			for (const rawPhone of patch.markPhones) {
				const clean = String(rawPhone || "").replace(/\D/g, "").slice(-10);
				if (clean.length === 10 && !nextSent[clean]) {
					nextSent[clean] = Date.now();
				}
			}
		}
		if (patch.markPhone) {
			const clean = String(patch.markPhone).replace(/\D/g, "").slice(-10);
			if (clean.length === 10) {
				nextSent[clean] = Date.now();
			}
		}
		const next = {
			message: typeof patch.message === "string" ? patch.message : current.message,
			locked: typeof patch.locked === "boolean" ? patch.locked : current.locked,
			hideSent: typeof patch.hideSent === "boolean" ? patch.hideSent : current.hideSent,
			sentPhones: nextSent,
		};
		this.setMeta("festival_greeting", next);
		return next;
	}

	async bulkImport(
		company: CompanyKey,
		collections: Partial<Record<CollectionName, ErpRecord[]>>,
		mode: "merge" | "replace",
		actor: string,
	): Promise<{ rev: number }> {
		this.ensureSeeded(company);
		const now = Date.now();
		const prepared: Partial<Record<CollectionName, ErpRecord[]>> = {};
		for (const col of COLLECTION_NAMES) {
			const items = collections[col];
			if (!Array.isArray(items)) continue;
			if (col === "salespersons") {
				const hashed: ErpRecord[] = [];
				for (const raw of items) {
					if (!raw || !raw.id) continue;
					const copy = { ...raw } as StaffMember;
					if (copy.pin && String(copy.pin).trim()) {
						copy.sha = (await sha256Hex(String(copy.pin).trim())).toLowerCase();
						copy.simple = simpleHash(String(copy.pin).trim());
						delete copy.pin;
					}
					hashed.push(copy);
				}
				prepared[col] = hashed;
			} else {
				prepared[col] = items;
			}
		}

		let rev = 1;
		this.ctx.storage.transactionSync(() => {
			for (const col of COLLECTION_NAMES) {
				const items = prepared[col];
				if (!items) continue;
				if (mode === "replace") {
					this.ctx.storage.sql.exec("DELETE FROM records WHERE collection = ?", col);
				}
				for (const raw of items) {
					if (!raw || !raw.id) continue;
					this.ctx.storage.sql.exec(
						"INSERT OR REPLACE INTO records (collection, id, data, updated_at) VALUES (?, ?, ?, ?)",
						col,
						String(raw.id),
						JSON.stringify(raw),
						now,
					);
				}
			}
			rev = this.bumpRev();
		});
		this.broadcast({ type: "reload", company, rev, actor, ts: now });
		return { rev };
	}

	async clearData(
		company: CompanyKey,
		scope: "transactions" | "all",
		resetPartyOpening: boolean,
		actor: string,
	): Promise<{ rev: number; resetAt: number }> {
		this.ensureSeeded(company);
		const colsToClear: CollectionName[] =
			scope === "all"
				? [
						"products",
						"parties",
						"orders",
						"collections",
						"cashHandovers",
						"bankDeposits",
						"purchaseBills",
						"salesReturns",
						"partyNotes",
						"returnRequests",
						"replacements",
						"expenses",
						"suppliers",
						"supplierPayments",
						"debitNotes",
						"contraEntries",
						"pettyCashTopups",
						"pettyCashKmLogs",
						"partyEditRequests",
						"salaryProfiles",
						"salarySlips",
						"trash",
						"chatMessages",
					]
				: [
						"orders",
						"collections",
						"cashHandovers",
						"bankDeposits",
						"purchaseBills",
						"salesReturns",
						"partyNotes",
						"returnRequests",
						"replacements",
						"expenses",
						"supplierPayments",
						"debitNotes",
						"contraEntries",
						"pettyCashTopups",
						"pettyCashKmLogs",
						"partyEditRequests",
						"salarySlips",
					];

		const resetAt = Date.now();
		let rev = 1;
		this.ctx.storage.transactionSync(() => {
			for (const col of colsToClear) {
				this.ctx.storage.sql.exec("DELETE FROM records WHERE collection = ?", col);
			}
			if (scope === "all") {
				this.ctx.storage.sql.exec("DELETE FROM media");
			}
			if (scope === "transactions" && resetPartyOpening) {
				const parties = this.readCollection("parties");
				for (const p of parties) {
					p.openingBalance = 0;
					this.ctx.storage.sql.exec(
						"INSERT OR REPLACE INTO records (collection, id, data, updated_at) VALUES ('parties', ?, ?, ?)",
						String(p.id),
						JSON.stringify(p),
						resetAt,
					);
				}
			}
			const systemMeta: SystemMeta = {
				resetAt,
				scope,
				clearedCollections: colsToClear,
				resetPartyOpening,
				clearedBy: actor,
			};
			this.setMeta("system", systemMeta);
			rev = this.bumpRev();
		});

		this.broadcast({
			type: "clear",
			company,
			scope,
			resetPartyOpening,
			resetAt,
			rev,
			actor,
			ts: resetAt,
		});

		return { rev, resetAt };
	}

	async saveMedia(
		company: CompanyKey,
		id: string,
		mimeType: string,
		bytes: Uint8Array,
	): Promise<{ id: string; size: number }> {
		this.ensureSeeded(company);
		if (bytes.byteLength > 2 * 1024 * 1024) {
			throw new Error("Compressed media exceeds 2 MB limit");
		}
		this.ctx.storage.sql.exec(
			"INSERT OR REPLACE INTO media (id, mime_type, data, size, created_at) VALUES (?, ?, ?, ?, ?)",
			id,
			mimeType,
			bytes,
			bytes.byteLength,
			Date.now(),
		);
		return { id, size: bytes.byteLength };
	}

	async getMedia(
		company: CompanyKey,
		id: string,
	): Promise<{ mimeType: string; data: Uint8Array } | null> {
		this.ensureSeeded(company);
		const rows = this.ctx.storage.sql
			.exec<MediaRow>("SELECT id, mime_type, data, size, created_at FROM media WHERE id = ?", id)
			.toArray();
		if (rows.length === 0) return null;
		const row = rows[0];
		return {
			mimeType: row.mime_type,
			data: new Uint8Array(row.data),
		};
	}

	async getPublicDocument(
		company: CompanyKey,
		viewType: string,
		id?: string | null,
		partyId?: string | null,
		date?: string | null,
	): Promise<{
		found: boolean;
		company: CompanyKey;
		viewType: string;
		settings: CompanySettings;
		order?: ErpRecord;
		collection?: ErpRecord;
		creditNote?: ErpRecord;
		replacement?: ErpRecord;
		party?: ErpRecord;
		partyOrders?: ErpRecord[];
		partyCollections?: ErpRecord[];
		partyReturns?: ErpRecord[];
		summaryOrders?: ErpRecord[];
		summaryCollections?: ErpRecord[];
		summaryExpenses?: ErpRecord[];
		summaryParties?: ErpRecord[];
	}> {
		this.ensureSeeded(company);
		const settings = this.getMeta<CompanySettings>("settings", {});
		const publicSettings: CompanySettings = settings.upiId ? { upiId: settings.upiId } : {};
		const parties = this.readCollection("parties");
		const orders = this.readCollection("orders");
		const collections = this.readCollection("collections").filter(
			(c) => !isTrialVikramCashRecord(c),
		);

		const getPartyLedgerRecords = (party: ErpRecord) => {
			const pUpper = asText(party.name)
				.trim()
				.toUpperCase();
			const matchParty = (r: ErpRecord) =>
				r.partyId === party.id ||
				asText(r.partyName)
					.trim()
					.toUpperCase() === pUpper;
			const salesReturns = this.readCollection("salesReturns");
			const partyNotes = this.readCollection("partyNotes");
			return {
				partyOrders: orders.filter(matchParty),
				partyCollections: collections.filter(matchParty),
				partyReturns: salesReturns.filter(matchParty),
				partyNotes: partyNotes.filter(matchParty),
			};
		};

		if (viewType === "invoice" || viewType === "memo" || viewType === "challan") {
			const ord = orders.find(
				(o) => o.id === id || asText(o.orderNo) === String(id) || o.memoNo === id,
			);
			if (!ord) {
				return { found: false, company, viewType, settings: publicSettings };
			}
			const party =
				parties.find(
					(p) =>
						p.id === ord.partyId ||
						(ord.partyName &&
							asText(p.name)
								.trim()
								.toUpperCase() === asText(ord.partyName).trim().toUpperCase()),
				) || undefined;
			const ledgerData = party ? getPartyLedgerRecords(party) : {};
			return { found: true, company, viewType, settings: publicSettings, order: ord, party, ...ledgerData };
		}

		if (viewType === "credit_note") {
			const salesReturns = this.readCollection("salesReturns");
			const sr = salesReturns.find((x) => x.id === id || x.cnNo === id);
			if (!sr) {
				return { found: false, company, viewType, settings: publicSettings };
			}
			const party =
				parties.find(
					(p) =>
						p.id === sr.partyId ||
						(sr.partyName &&
							asText(p.name)
								.trim()
								.toUpperCase() === asText(sr.partyName).trim().toUpperCase()),
				) || undefined;
			const ledgerData = party ? getPartyLedgerRecords(party) : {};
			return { found: true, company, viewType, settings: publicSettings, creditNote: sr, party, ...ledgerData };
		}

		if (viewType === "replacement") {
			const replacements = this.readCollection("replacements");
			const rep = replacements.find((x) => x.id === id || x.repNo === id);
			if (!rep) {
				return { found: false, company, viewType, settings: publicSettings };
			}
			const party =
				parties.find(
					(p) =>
						(rep.partyId && p.id === rep.partyId) ||
						(rep.partyName &&
							asText(p.name)
								.trim()
								.toUpperCase() === asText(rep.partyName).trim().toUpperCase()),
				) || undefined;
			const ledgerData = party ? getPartyLedgerRecords(party) : {};
			return { found: true, company, viewType, settings: publicSettings, replacement: rep, party, ...ledgerData };
		}

		if (viewType === "receipt") {
			const col = collections.find((c) => c.id === id || c.receiptNo === id);
			if (!col) {
				return { found: false, company, viewType, settings: publicSettings };
			}
			const party =
				parties.find(
					(p) =>
						p.id === col.partyId ||
						(col.partyName &&
							asText(p.name)
								.trim()
								.toUpperCase() === asText(col.partyName).trim().toUpperCase()),
				) || undefined;
			const ledgerData = party ? getPartyLedgerRecords(party) : {};
			return { found: true, company, viewType, settings: publicSettings, collection: col, party, ...ledgerData };
		}

		if (viewType === "statement") {
			const target = partyId || id;
			const party = parties.find(
				(p) =>
					p.id === target ||
					asText(p.name)
						.trim()
						.toUpperCase() ===
						String(target || "")
							.trim()
							.toUpperCase(),
			);
			if (!party) {
				return { found: false, company, viewType, settings: publicSettings };
			}
			return {
				found: true,
				company,
				viewType,
				settings: publicSettings,
				party,
				...getPartyLedgerRecords(party),
			};
		}

		if (viewType === "summary") {
			const istToday = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
			const targetDate = String(date || id || istToday).slice(0, 10);
			const expenses = this.readCollection("expenses");
			const summaryOrders = orders.filter((o) => asText(o.date).slice(0, 10) === targetDate);
			const summaryCollections = collections.filter(
				(c) => asText(c.date).slice(0, 10) === targetDate,
			);
			const summaryExpenses = expenses.filter(
				(e) => asText(e.date).slice(0, 10) === targetDate,
			);
			const referencedIds = new Set<string>();
			const referencedNames = new Set<string>();
			for (const rec of [...summaryOrders, ...summaryCollections]) {
				if (rec.partyId) referencedIds.add(asText(rec.partyId));
				if (rec.partyName) referencedNames.add(asText(rec.partyName).trim().toUpperCase());
			}
			const summaryParties = parties
				.filter(
					(p) =>
						referencedIds.has(String(p.id)) ||
						referencedNames.has(asText(p.name).trim().toUpperCase()),
				)
				.map((p) => ({
					id: p.id,
					name: p.name,
					city: p.city,
					area: p.area,
				}));
			return {
				found: true,
				company,
				viewType,
				settings,
				summaryOrders,
				summaryCollections,
				summaryExpenses,
				summaryParties,
			};
		}

		return { found: false, company, viewType, settings: publicSettings };
	}

	async saveFcmToken(token: string, staffName: string): Promise<void> {
		if (!token || typeof token !== "string") return;
		const trimmed = token.trim();
		if (!trimmed) return;
		const tokensMap = this.getMeta<Record<string, { staff: string; updated: number }>>("fcm_tokens", {});
		tokensMap[trimmed] = { staff: staffName || "Unknown", updated: Date.now() };
		this.setMeta("fcm_tokens", tokensMap);
	}

	async getFcmTokens(): Promise<string[]> {
		const tokensMap = this.getMeta<Record<string, { staff: string; updated: number }>>("fcm_tokens", {});
		return Object.keys(tokensMap);
	}

	async getFcmTokenEntries(): Promise<Array<{ token: string; staff: string; updated: number }>> {
		const tokensMap = this.getMeta<Record<string, { staff: string; updated: number }>>("fcm_tokens", {});
		return Object.entries(tokensMap).map(([token, info]) => ({
			token,
			staff: String((info && info.staff) || "Unknown"),
			updated: Number((info && info.updated) || 0),
		}));
	}

	async exportFullBackup(company: CompanyKey): Promise<{
		company: CompanyKey;
		exportedAt: string;
		rev: number;
		collections: Record<CollectionName, ErpRecord[]>;
		meta: Array<{ key: string; value: string; updated_at: number }>;
		media: Array<{ id: string; mime_type: string; size: number; created_at: number; base64: string }>;
	}> {
		this.ensureSeeded(company);
		const collections = {} as Record<CollectionName, ErpRecord[]>;
		for (const col of COLLECTION_NAMES) {
			const rows = this.readCollection(col);
			collections[col] =
				col === "collections" ? rows.filter((c) => !isTrialVikramCashRecord(c)) : rows;
		}

		const metaRows = this.ctx.storage.sql
			.exec<MetaRow>("SELECT key, value, updated_at FROM meta")
			.toArray()
			.map((r) => ({ key: r.key, value: r.value, updated_at: r.updated_at }));

		const mediaRows = this.ctx.storage.sql
			.exec<MediaRow>("SELECT id, mime_type, data, size, created_at FROM media")
			.toArray()
			.map((r) => {
				const bytes = new Uint8Array(r.data);
				let binary = "";
				const chunkSize = 8192;
				for (let i = 0; i < bytes.length; i += chunkSize) {
					binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
				}
				return {
					id: r.id,
					mime_type: r.mime_type,
					size: r.size,
					created_at: r.created_at,
					base64: btoa(binary),
				};
			});

		return {
			company,
			exportedAt: new Date().toISOString(),
			rev: this.getRev(),
			collections,
			meta: metaRows,
			media: mediaRows,
		};
	}

	async restoreFullBackup(
		company: CompanyKey,
		backup: {
			collections?: Partial<Record<CollectionName, ErpRecord[]>>;
			meta?: Array<{ key: string; value: string; updated_at?: number }>;
			media?: Array<{
				id: string;
				mime_type?: string;
				created_at?: number;
				base64?: string;
			}>;
		} & Partial<Record<CollectionName, ErpRecord[]>>,
		actor: string,
	): Promise<{ rev: number; restoredCollections: number; restoredMedia: number }> {
		this.ensureSeeded(company);
		const now = Date.now();
		const sourceCols: Partial<Record<CollectionName, ErpRecord[]>> =
			backup.collections && typeof backup.collections === "object" ? backup.collections : backup;

		let restoredCollections = 0;
		let restoredMedia = 0;
		let rev = 1;

		this.ctx.storage.transactionSync(() => {
			for (const col of COLLECTION_NAMES) {
				const items = sourceCols[col];
				if (!Array.isArray(items)) continue;
				this.ctx.storage.sql.exec("DELETE FROM records WHERE collection = ?", col);
				for (const raw of items) {
					if (!raw || !raw.id) continue;
					this.ctx.storage.sql.exec(
						"INSERT OR REPLACE INTO records (collection, id, data, updated_at) VALUES (?, ?, ?, ?)",
						col,
						String(raw.id),
						JSON.stringify(raw),
						now,
					);
				}
				restoredCollections++;
			}

			if (Array.isArray(backup.meta)) {
				for (const m of backup.meta) {
					if (!m || !m.key || m.key === "rev") continue;
					this.ctx.storage.sql.exec(
						"INSERT OR REPLACE INTO meta (key, value, updated_at) VALUES (?, ?, ?)",
						m.key,
						String(m.value ?? "{}"),
						Number(m.updated_at || now),
					);
				}
			}

			if (Array.isArray(backup.media)) {
				this.ctx.storage.sql.exec("DELETE FROM media");
				for (const med of backup.media) {
					if (!med || !med.id || !med.base64) continue;
					try {
						const binary = atob(med.base64);
						const bytes = new Uint8Array(binary.length);
						for (let i = 0; i < binary.length; i++) {
							bytes[i] = binary.charCodeAt(i);
						}
						this.ctx.storage.sql.exec(
							"INSERT OR REPLACE INTO media (id, mime_type, data, size, created_at) VALUES (?, ?, ?, ?, ?)",
							med.id,
							med.mime_type || "image/jpeg",
							bytes,
							bytes.byteLength,
							Number(med.created_at || now),
						);
						restoredMedia++;
					} catch {
						// Skip corrupted base64 media entry instead of aborting entire restore
					}
				}
			}

			rev = this.bumpRev();
		});

		this.broadcast({ type: "reload", company, rev, actor, ts: now });
		return { rev, restoredCollections, restoredMedia };
	}

	private mapSmsRow(row: SmsRow): SmsMessageRecord {
		return {
			id: row.id,
			company: row.company as CompanyKey,
			eventType: row.event_type as SmsEventType,
			partyName: row.party_name,
			mobile: row.mobile,
			message: row.message,
			status: row.status as SmsStatus,
			segments: Number(row.segments || 1),
			attempts: Number(row.attempts || 0),
			error: row.error,
			gatewayPhone: row.gateway_phone,
			failoverUsed: Boolean(row.failover_used),
			createdAt: Number(row.created_at),
			updatedAt: Number(row.updated_at),
			sentAt: row.sent_at != null ? Number(row.sent_at) : null,
		};
	}

	private getNormalizedSmsConfig(company: CompanyKey): SmsGatewayConfig {
		const defaults = createDefaultSmsConfig(company);
		const stored = this.getMeta<Partial<SmsGatewayConfig>>("sms_config", {});
		const config: SmsGatewayConfig = {
			...defaults,
			...stored,
			events: {
				...defaults.events,
				...stored.events,
			},
		};
		const { dateKey } = getIstNowParts();
		if (
			config.resetLimitTomorrow &&
			config.dailyLimit !== 100 &&
			config.limitOverrideDate &&
			config.limitOverrideDate !== dateKey
		) {
			config.dailyLimit = 100;
			config.limitOverrideDate = "";
			this.setMeta("sms_config", config);
		}
		return config;
	}

	private getSyncedDailyState(company: CompanyKey): {
		config: SmsGatewayConfig;
		daily: SmsDailyState;
	} {
		const config = this.getNormalizedSmsConfig(company);
		const { dateKey } = getIstNowParts();
		const stored = this.getMeta<Partial<SmsDailyState>>("sms_daily", {});
		let daily: SmsDailyState;
		if (stored.dateKey !== dateKey) {
			daily = {
				dateKey,
				sentCount: 0,
				warning85Sent: false,
				limit100Sent: false,
			};
			this.setMeta("sms_daily", daily);
		} else {
			daily = {
				dateKey,
				sentCount: Number(stored.sentCount || 0),
				warning85Sent: Boolean(stored.warning85Sent),
				limit100Sent: Boolean(stored.limit100Sent),
			};
		}
		return { config, daily };
	}

	async getSmsStatus(company: CompanyKey): Promise<{
		config: SmsGatewayConfig;
		daily: SmsDailyState;
		counts: {
			pending: number;
			queuedLimit: number;
			queuedQuiet: number;
			failed: number;
			sentToday: number;
		};
		logs: SmsMessageRecord[];
	}> {
		this.ensureSeeded(company);
		const { config, daily } = this.getSyncedDailyState(company);
		const rows = this.ctx.storage.sql
			.exec<SmsRow>("SELECT * FROM sms_messages ORDER BY created_at DESC LIMIT 120")
			.toArray();
		const logs = rows.map((r) => this.mapSmsRow(r));
		const countRows = this.ctx.storage.sql
			.exec<{ status: string; cnt: number }>(
				"SELECT status, COUNT(*) as cnt FROM sms_messages GROUP BY status",
			)
			.toArray();
		const byStatus: Record<string, number> = {};
		for (const cr of countRows) {
			byStatus[cr.status] = Number(cr.cnt || 0);
		}
		return {
			config,
			daily,
			counts: {
				pending: (byStatus.pending || 0) + (byStatus.sending || 0),
				queuedLimit: byStatus.queued_limit || 0,
				queuedQuiet: byStatus.queued_quiet || 0,
				failed: byStatus.failed || 0,
				sentToday: daily.sentCount,
			},
			logs,
		};
	}

	async updateSmsConfig(
		company: CompanyKey,
		patch: Partial<SmsGatewayConfig>,
		actor: string,
	): Promise<{ config: SmsGatewayConfig; daily: SmsDailyState }> {
		this.ensureSeeded(company);
		const current = this.getNormalizedSmsConfig(company);
		const { dateKey } = getIstNowParts();
		const nextLimit =
			patch.dailyLimit !== undefined ? Math.max(0, Math.floor(Number(patch.dailyLimit) || 0)) : current.dailyLimit;
		const limitChanged = patch.dailyLimit !== undefined && nextLimit !== current.dailyLimit;
		const next: SmsGatewayConfig = {
			...current,
			...patch,
			dailyLimit: nextLimit,
			warningThreshold:
				patch.warningThreshold !== undefined
					? Math.max(1, Math.floor(Number(patch.warningThreshold) || 85))
					: current.warningThreshold,
			limitOverrideDate: limitChanged && nextLimit !== 100 ? dateKey : patch.limitOverrideDate ?? current.limitOverrideDate,
			events: {
				...current.events,
				...patch.events,
			},
		};
		this.setMeta("sms_config", next);

		// If limit was increased or Unlimited (0) selected, re-open queued_limit items
		if (next.dailyLimit === 0 || next.dailyLimit > current.dailyLimit) {
			this.ctx.storage.sql.exec(
				"UPDATE sms_messages SET status = 'pending', updated_at = ? WHERE status = 'queued_limit'",
				Date.now(),
			);
			const dailyRes = this.getSyncedDailyState(company);
			if (dailyRes.daily.limit100Sent && (next.dailyLimit === 0 || dailyRes.daily.sentCount < next.dailyLimit)) {
				this.setMeta("sms_daily", { ...dailyRes.daily, limit100Sent: false });
			}
		}

		this.appendAuditLog(
			company,
			"SETTINGS",
			"sms_config",
			"sms_gateway",
			actor,
			"Owner",
			`Updated SMS Gateway config (enabled=${next.enabled}, limit=${next.dailyLimit})`,
			null,
			null,
		);
		const { daily } = this.getSyncedDailyState(company);
		return { config: next, daily };
	}

	async enqueueSms(
		company: CompanyKey,
		input: BuildSmsInput & { mobile: string },
	): Promise<{
		ok: boolean;
		id?: string;
		status?: SmsStatus;
		message?: string;
		skippedReason?: string;
	}> {
		this.ensureSeeded(company);
		const { config, daily } = this.getSyncedDailyState(company);
		if (!config.enabled && input.eventType !== "test") {
			return { ok: false, skippedReason: "SMS Gateway disabled for this shop" };
		}
		if (input.eventType !== "test" && input.eventType !== "otp_reset") {
			const toggleKey = input.eventType as keyof typeof config.events;
			if (config.events[toggleKey] === false) {
				return { ok: false, skippedReason: `Event ${input.eventType} disabled` };
			}
		}

		const normalizedMobile = normalizeIndianMobile(input.mobile);
		if (!normalizedMobile) {
			return { ok: false, skippedReason: "Invalid or missing 10-digit mobile number" };
		}

		const { message, segments } = buildSmsMessage({ ...input, company });
		const now = Date.now();
		let initialStatus: SmsStatus = "pending";
		if (input.eventType !== "test" && input.eventType !== "otp_reset") {
			if (config.quietHoursEnabled && isWithinQuietHoursIst(now)) {
				initialStatus = "queued_quiet";
			} else if (config.dailyLimit > 0 && daily.sentCount >= config.dailyLimit) {
				initialStatus = "queued_limit";
			}
		}

		const id = `sms_${now}_${crypto.randomUUID().slice(0, 8)}`;
		this.ctx.storage.sql.exec(
			`INSERT INTO sms_messages (
				id, company, event_type, party_name, mobile, message, status, segments, attempts,
				error, gateway_phone, failover_used, created_at, updated_at, sent_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, 0, ?, ?, NULL)`,
			id,
			company,
			input.eventType,
			String(input.partyName || "Customer").slice(0, 80),
			normalizedMobile,
			message,
			initialStatus,
			segments,
			config.designatedPhone,
			now,
			now,
		);

		// Keep table bounded to last 500 completed SMS logs without deleting unsent queued/pending messages
		this.ctx.storage.sql.exec(
			"DELETE FROM sms_messages WHERE status IN ('sent', 'failed', 'cancelled') AND id NOT IN (SELECT id FROM sms_messages ORDER BY created_at DESC LIMIT 500)",
		);

		return { ok: true, id, status: initialStatus, message };
	}

	async claimPendingSmsForGateway(
		company: CompanyKey,
		gatewayPhone: string,
		isFailoverCheck = false,
	): Promise<{ items: SmsMessageRecord[]; blockedReason?: string; quietHours?: boolean }> {
		this.ensureSeeded(company);
		const { config, daily } = this.getSyncedDailyState(company);
		if (!config.enabled) {
			return { items: [], blockedReason: "disabled" };
		}
		if (isFailoverCheck && !config.crossPhoneFailover) {
			return { items: [], blockedReason: "failover_disabled" };
		}

		const now = Date.now();
		// Recover stuck 'sending' rows older than 2 minutes
		this.ctx.storage.sql.exec(
			"UPDATE sms_messages SET status = 'pending', updated_at = ? WHERE status = 'sending' AND updated_at < ?",
			now,
			now - 120_000,
		);

		const inQuiet = config.quietHoursEnabled && isWithinQuietHoursIst(now);
		const limitReached = config.dailyLimit > 0 && daily.sentCount >= config.dailyLimit;

		if (!inQuiet) {
			this.ctx.storage.sql.exec(
				"UPDATE sms_messages SET status = 'pending', updated_at = ? WHERE status = 'queued_quiet'",
				now,
			);
		}
		if (!limitReached) {
			this.ctx.storage.sql.exec(
				"UPDATE sms_messages SET status = 'pending', updated_at = ? WHERE status = 'queued_limit'",
				now,
			);
		}

		if (limitReached) {
			this.ctx.storage.sql.exec(
				"UPDATE sms_messages SET status = 'queued_limit', updated_at = ? WHERE status = 'pending' AND event_type NOT IN ('test', 'otp_reset')",
				now,
			);
		}
		if (inQuiet) {
			this.ctx.storage.sql.exec(
				"UPDATE sms_messages SET status = 'queued_quiet', updated_at = ? WHERE status = 'pending' AND event_type NOT IN ('test', 'otp_reset')",
				now,
			);
		}

		// For failover, only pick up items sitting pending for > 2 minutes since becoming pending
		const cutoff = isFailoverCheck ? now - 120_000 : now;
		const rows = this.ctx.storage.sql
			.exec<SmsRow>(
				"SELECT * FROM sms_messages WHERE status = 'pending' AND updated_at <= ? AND attempts < 5 ORDER BY created_at ASC LIMIT 5",
				cutoff,
			)
			.toArray();

		if (rows.length === 0) {
			return {
				items: [],
				quietHours: inQuiet,
				blockedReason: limitReached ? "daily_limit" : inQuiet ? "quiet_hours" : undefined,
			};
		}

		const inFlightCount = Number(
			this.ctx.storage.sql
				.exec<{ cnt: number }>(
					"SELECT COUNT(*) as cnt FROM sms_messages WHERE status = 'sending' AND event_type NOT IN ('test', 'otp_reset')",
				)
				.toArray()[0]?.cnt || 0,
		);
		const remaining =
			config.dailyLimit > 0
				? Math.max(0, config.dailyLimit - daily.sentCount - inFlightCount)
				: rows.length;
		const selected: SmsRow[] = [];
		for (const row of rows) {
			if (
				row.event_type === "test" ||
				row.event_type === "otp_reset" ||
				config.dailyLimit === 0 ||
				selected.length < remaining
			) {
				selected.push(row);
			}
		}

		const claimed: SmsMessageRecord[] = [];
		for (const row of selected) {
			this.ctx.storage.sql.exec(
				"UPDATE sms_messages SET status = 'sending', gateway_phone = ?, failover_used = ?, updated_at = ? WHERE id = ?",
				gatewayPhone || config.designatedPhone,
				isFailoverCheck ? 1 : 0,
				now,
				row.id,
			);
			claimed.push({
				...this.mapSmsRow(row),
				status: "sending",
				gatewayPhone: gatewayPhone || config.designatedPhone,
				failoverUsed: isFailoverCheck,
			});
		}

		return { items: claimed, quietHours: inQuiet };
	}

	async reportSmsDelivery(
		company: CompanyKey,
		id: string,
		ok: boolean,
		gatewayPhone: string,
		errorMsg?: string,
		isNetworkError = false,
	): Promise<{
		ok: boolean;
		triggerWarning85: boolean;
		triggerLimit100: boolean;
		triggerRechargeAlert: boolean;
		daily: SmsDailyState;
		config: SmsGatewayConfig;
		record?: SmsMessageRecord;
	}> {
		this.ensureSeeded(company);
		const { config, daily } = this.getSyncedDailyState(company);
		const now = Date.now();
		const rows = this.ctx.storage.sql
			.exec<SmsRow>("SELECT * FROM sms_messages WHERE id = ?", id)
			.toArray();
		if (rows.length === 0) {
			return {
				ok: false,
				triggerWarning85: false,
				triggerLimit100: false,
				triggerRechargeAlert: false,
				daily,
				config,
			};
		}
		const row = rows[0];
		let triggerWarning85 = false;
		let triggerLimit100 = false;
		let triggerRechargeAlert = false;

		if (ok) {
			this.ctx.storage.sql.exec(
				"UPDATE sms_messages SET status = 'sent', error = NULL, gateway_phone = ?, sent_at = ?, updated_at = ? WHERE id = ?",
				gatewayPhone || row.gateway_phone || config.designatedPhone,
				now,
				now,
				id,
			);
			if (row.event_type !== "test") {
				daily.sentCount += Math.max(1, Number(row.segments || 1));
			}
			if (
				config.dailyLimit > 0 &&
				daily.sentCount >= config.warningThreshold &&
				!daily.warning85Sent
			) {
				daily.warning85Sent = true;
				triggerWarning85 = true;
			}
			if (
				config.dailyLimit > 0 &&
				daily.sentCount >= config.dailyLimit &&
				!daily.limit100Sent
			) {
				daily.limit100Sent = true;
				triggerLimit100 = true;
			}
			this.setMeta("sms_daily", daily);
		} else {
			const nextAttempts = Number(row.attempts || 0) + 1;
			if (isNetworkError && nextAttempts < 5) {
				this.ctx.storage.sql.exec(
					"UPDATE sms_messages SET status = 'pending', attempts = ?, error = ?, gateway_phone = ?, updated_at = ? WHERE id = ?",
					nextAttempts,
					errorMsg || "No mobile network — retrying",
					gatewayPhone || row.gateway_phone || config.designatedPhone,
					now,
					id,
				);
			} else {
				this.ctx.storage.sql.exec(
					"UPDATE sms_messages SET status = 'failed', attempts = ?, error = ?, gateway_phone = ?, updated_at = ? WHERE id = ?",
					nextAttempts,
					errorMsg || (isNetworkError ? "No mobile network" : "Carrier/Recharge error"),
					gatewayPhone || row.gateway_phone || config.designatedPhone,
					now,
					id,
				);
				if (!isNetworkError) {
					triggerRechargeAlert = true;
				}
			}
		}

		const updatedRows = this.ctx.storage.sql
			.exec<SmsRow>("SELECT * FROM sms_messages WHERE id = ?", id)
			.toArray();
		return {
			ok: true,
			triggerWarning85,
			triggerLimit100,
			triggerRechargeAlert,
			daily,
			config,
			record: updatedRows[0] ? this.mapSmsRow(updatedRows[0]) : undefined,
		};
	}

	async retrySms(company: CompanyKey, id: string): Promise<{ ok: boolean; error?: string }> {
		this.ensureSeeded(company);
		const now = Date.now();
		this.ctx.storage.sql.exec(
			"UPDATE sms_messages SET status = 'pending', attempts = 0, error = NULL, updated_at = ? WHERE id = ? AND status IN ('failed', 'queued_limit', 'queued_quiet')",
			now,
			id,
		);
		return { ok: true };
	}

	async cancelSms(company: CompanyKey, id: string): Promise<{ ok: boolean }> {
		this.ensureSeeded(company);
		this.ctx.storage.sql.exec(
			"UPDATE sms_messages SET status = 'cancelled', updated_at = ? WHERE id = ? AND status IN ('pending', 'queued_limit', 'queued_quiet', 'failed')",
			Date.now(),
			id,
		);
		return { ok: true };
	}

	// ==================== ACTIVE AUTH SESSIONS ====================
	private getRevokedBeforeMs(userId: string): number {
		const row = this.ctx.storage.sql
			.exec<MetaRow>("SELECT value FROM meta WHERE key = ?", `auth_revoked_before:${userId}`)
			.toArray()[0];
		const parsed = row ? Number(row.value || 0) : 0;
		return Number.isFinite(parsed) ? parsed : 0;
	}

	async registerAuthSession(
		sid: string,
		userId: string,
		userName: string,
		deviceLabel: string,
		userAgent: string,
		ip: string,
	): Promise<{ ok: boolean }> {
		if (!sid || !userId) return { ok: false };
		const now = Date.now();
		this.ctx.storage.sql.exec(
			`INSERT INTO auth_sessions (sid, user_id, user_name, device_label, user_agent, ip, created_at, last_seen_at, revoked_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
			 ON CONFLICT(sid) DO UPDATE SET
			   user_name = excluded.user_name,
			   device_label = excluded.device_label,
			   user_agent = excluded.user_agent,
			   ip = excluded.ip,
			   last_seen_at = excluded.last_seen_at`,
			sid,
			userId,
			userName,
			deviceLabel,
			userAgent.slice(0, 300),
			ip.slice(0, 64),
			now,
			now,
		);
		return { ok: true };
	}

	async isTokenRevokedByTimestamp(userId: string, issuedAtMs: number): Promise<boolean> {
		const revokedBefore = this.getRevokedBeforeMs(userId);
		return revokedBefore > 0 && issuedAtMs < revokedBefore;
	}

	async touchAndCheckAuthSession(
		sid: string,
		userId: string,
		userName: string,
		deviceLabel: string,
		userAgent: string,
		ip: string,
		issuedAtMs: number,
	): Promise<{ ok: boolean; revoked: boolean }> {
		if (!sid || !userId) return { ok: true, revoked: false };
		const rows = this.ctx.storage.sql
			.exec<AuthSessionCheckRow>(
				"SELECT last_seen_at, revoked_at FROM auth_sessions WHERE sid = ?",
				sid,
			)
			.toArray();
		const now = Date.now();
		if (rows.length > 0) {
			if (rows[0].revoked_at !== null && rows[0].revoked_at !== undefined) {
				return { ok: false, revoked: true };
			}
			if (now - Number(rows[0].last_seen_at || 0) >= 60_000) {
				this.ctx.storage.sql.exec(
					"UPDATE auth_sessions SET last_seen_at = ?, device_label = ?, ip = ? WHERE sid = ?",
					now,
					deviceLabel,
					ip.slice(0, 64),
					sid,
				);
			}
			return { ok: true, revoked: false };
		}
		if (this.getRevokedBeforeMs(userId) > 0 && issuedAtMs < this.getRevokedBeforeMs(userId)) {
			return { ok: false, revoked: true };
		}
		await this.registerAuthSession(sid, userId, userName, deviceLabel, userAgent, ip);
		return { ok: true, revoked: false };
	}

	async listAuthSessions(userId: string): Promise<AuthSessionInfo[]> {
		const rows = this.ctx.storage.sql
			.exec<AuthSessionRow>(
				"SELECT sid, user_id, user_name, device_label, user_agent, ip, created_at, last_seen_at FROM auth_sessions WHERE user_id = ? AND revoked_at IS NULL ORDER BY last_seen_at DESC LIMIT 30",
				userId,
			)
			.toArray();
		return rows.map((r) => ({
			sid: r.sid,
			userId: r.user_id,
			userName: r.user_name,
			deviceLabel: r.device_label,
			userAgent: r.user_agent,
			ip: r.ip,
			createdAt: Number(r.created_at || 0),
			lastSeenAt: Number(r.last_seen_at || 0),
		}));
	}

	async revokeAuthSession(userId: string, targetSid: string): Promise<{ ok: boolean }> {
		if (!userId || !targetSid) return { ok: false };
		this.ctx.storage.sql.exec(
			"UPDATE auth_sessions SET revoked_at = ? WHERE sid = ? AND user_id = ? AND revoked_at IS NULL",
			Date.now(),
			targetSid,
			userId,
		);
		return { ok: true };
	}

	async revokeOtherAuthSessions(userId: string, keepSid: string): Promise<{ ok: boolean; revokedCount: number }> {
		if (!userId) return { ok: false, revokedCount: 0 };
		const now = Date.now();
		const countRow = this.ctx.storage.sql
			.exec<CountRow>(
				"SELECT COUNT(*) as cnt FROM auth_sessions WHERE user_id = ? AND sid != ? AND revoked_at IS NULL",
				userId,
				keepSid || "",
			)
			.toArray()[0];
		const revokedCount = Number(countRow?.cnt || 0);
		this.ctx.storage.sql.exec(
			"UPDATE auth_sessions SET revoked_at = ? WHERE user_id = ? AND sid != ? AND revoked_at IS NULL",
			now,
			userId,
			keepSid || "",
		);
		this.ctx.storage.sql.exec(
			"INSERT OR REPLACE INTO meta (key, value, updated_at) VALUES (?, ?, ?)",
			`auth_revoked_before:${userId}`,
			String(now),
			now,
		);
		return { ok: true, revokedCount };
	}
}

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { buildBackupWorkbook } from "./backup-excel.mjs";

const ERP_URL = (process.env.ERP_URL || "https://madhav-enterprises.mserp.workers.dev").replace(
	/\/+$/,
	"",
);
const BACKUP_SECRET = (process.env.BACKUP_SECRET || "").trim();
const OWNER_IDENTIFIER = (process.env.OWNER_IDENTIFIER || "9309543825").trim();
const OWNER_PIN = (process.env.OWNER_PIN || "").trim();
const GDRIVE_WEBHOOK_URL = (process.env.GDRIVE_WEBHOOK_URL || "").trim();
const GDRIVE_TOKEN = (process.env.GDRIVE_TOKEN || "").trim();
const OUT_DIR = path.resolve(process.env.BACKUP_OUT_DIR || "backups");

function getIstDateString() {
	const now = new Date();
	const istMs = now.getTime() + 5.5 * 60 * 60 * 1000;
	return new Date(istMs).toISOString().slice(0, 10);
}

async function fetchBackupPayload() {
	const exportUrl = `${ERP_URL}/api/backup/export?co=ALL`;

	if (BACKUP_SECRET) {
		const res = await fetch(exportUrl, {
			headers: { "X-Backup-Secret": BACKUP_SECRET },
		});
		if (res.ok) {
			return res.json();
		}
		console.warn(`BACKUP_SECRET auth returned ${res.status}; trying OWNER_PIN fallback if available...`);
	}

	if (!OWNER_PIN) {
		throw new Error(
			"Authentication failed: provide valid BACKUP_SECRET or OWNER_PIN in environment/GitHub Secrets.",
		);
	}

	const loginRes = await fetch(`${ERP_URL}/api/auth/login`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			identifier: OWNER_IDENTIFIER,
			password: OWNER_PIN,
			mode: "owner",
			rememberMe: false,
		}),
	});
	const loginData = await loginRes.json().catch(() => ({}));
	if (!loginRes.ok || !loginData.token) {
		throw new Error(`Owner login failed (${loginRes.status}): ${loginData.error || "Unknown error"}`);
	}

	const exportRes = await fetch(exportUrl, {
		headers: { Authorization: `Bearer ${loginData.token}` },
	});
	if (!exportRes.ok) {
		const errText = await exportRes.text();
		throw new Error(`Export failed (${exportRes.status}): ${errText}`);
	}
	return exportRes.json();
}

async function uploadToGoogleDrive(fileName, mimeType, buffer, company = "") {
	if (!GDRIVE_WEBHOOK_URL || !GDRIVE_TOKEN) {
		console.log(`Skipping Google Drive upload for ${fileName} (GDRIVE_WEBHOOK_URL or GDRIVE_TOKEN not set).`);
		return null;
	}

	const res = await fetch(GDRIVE_WEBHOOK_URL, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		redirect: "follow",
		body: JSON.stringify({
			token: GDRIVE_TOKEN,
			company,
			fileName,
			mimeType,
			base64Data: buffer.toString("base64"),
		}),
	});

	const text = await res.text();
	let data;
	try {
		data = JSON.parse(text);
	} catch {
		throw new Error(`Google Drive upload returned non-JSON (${res.status}): ${text.slice(0, 200)}`);
	}
	if (!data.ok) {
		throw new Error(`Google Drive upload failed for ${fileName}: ${data.error || "Unknown error"}`);
	}
	console.log(`Uploaded to Google Drive: ${data.fileName} -> ${data.url}`);
	return data;
}

async function main() {
	const dateStr = getIstDateString();
	console.log(`Starting ERP auto-backup for ${dateStr} from ${ERP_URL}...`);

	const payload = await fetchBackupPayload();
	if (!payload || !payload.companies) {
		throw new Error("Invalid backup payload received from ERP.");
	}

	fs.mkdirSync(OUT_DIR, { recursive: true });

	const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
	const driveTasks = [];

	for (const coCode of ["MADHAV", "SHIVOM"]) {
		const companyData = payload.companies[coCode];
		if (!companyData) continue;

		const coSlug = coCode.toLowerCase();
		const coDir = path.join(OUT_DIR, coSlug);
		fs.mkdirSync(coDir, { recursive: true });

		const singlePayload = {
			ok: true,
			version: payload.version || "31",
			appName: payload.appName || "MADHAV & SHIVOM ENTERPRISES DUAL ERP",
			exportDate: payload.exportDate || new Date().toISOString(),
			includesMedia: Boolean(payload.includesMedia),
			company: coCode,
			companies: {
				[coCode]: companyData,
			},
		};

		const jsonFileName = `${coSlug}-backup-${dateStr}.json.gz`;
		const xlsxFileName = `${coSlug}-backup-${dateStr}.xlsx`;

		const jsonGzBuffer = zlib.gzipSync(Buffer.from(JSON.stringify(singlePayload), "utf8"), {
			level: 9,
		});
		fs.writeFileSync(path.join(coDir, jsonFileName), jsonGzBuffer);

		const xlsxBuffer = Buffer.from(buildBackupWorkbook(singlePayload));
		fs.writeFileSync(path.join(coDir, xlsxFileName), xlsxBuffer);

		console.log(
			`Generated ${coCode} backup files: ${jsonFileName} (${jsonGzBuffer.length} bytes), ${xlsxFileName} (${xlsxBuffer.length} bytes)`,
		);

		driveTasks.push(
			{
				fileName: jsonFileName,
				mimeType: "application/gzip",
				buffer: jsonGzBuffer,
				coCode,
			},
			{
				fileName: xlsxFileName,
				mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
				buffer: xlsxBuffer,
				coCode,
			},
		);
	}

	let driveFailures = 0;
	for (let i = 0; i < driveTasks.length; i++) {
		const task = driveTasks[i];
		if (i > 0) await sleep(1500);
		try {
			await uploadToGoogleDrive(task.fileName, task.mimeType, task.buffer, task.coCode);
		} catch (err) {
			driveFailures++;
			console.warn(`::warning::Google Drive upload failed for ${task.fileName}: ${err.message}`);
		}
	}

	if (driveFailures > 0) {
		console.warn(
			`Completed with ${driveFailures} Google Drive upload warning(s); GitHub backup files are ready.`,
		);
	} else {
		console.log("Separate MADHAV & SHIVOM auto-backup completed successfully.");
	}
}

main().catch((err) => {
	console.error("Auto-backup failed:", err);
	process.exit(1);
});

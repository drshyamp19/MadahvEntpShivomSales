// Firebase Cloud Messaging (FCM) v1 HTTP API Integration for Cloudflare Workers
import { env } from "cloudflare:workers";

interface ServiceAccountCredentials {
	project_id: string;
	client_email: string;
	token_uri: string;
}

// Credentials from mserp-f93bd (private key loaded from Cloudflare Secret FIREBASE_PRIVATE_KEY)
const FIREBASE_CONFIG: ServiceAccountCredentials = {
	project_id: "mserp-f93bd",
	client_email: "firebase-adminsdk-fbsvc@mserp-f93bd.iam.gserviceaccount.com",
	token_uri: "https://oauth2.googleapis.com/token",
};

let cachedAccessToken: { token: string; expiresAt: number } | null = null;

function base64url(input: Uint8Array | string): string {
	const str = typeof input === "string" ? input : String.fromCharCode(...input);
	return btoa(str).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function pemToBinary(pem: string): Uint8Array {
	const b64 = pem
		.replace(/-----BEGIN PRIVATE KEY-----/g, "")
		.replace(/-----END PRIVATE KEY-----/g, "")
		.replace(/\s+/g, "");
	const raw = atob(b64);
	const bytes = new Uint8Array(raw.length);
	for (let i = 0; i < raw.length; i++) {
		bytes[i] = raw.charCodeAt(i);
	}
	return bytes;
}

async function getGoogleOAuthAccessToken(): Promise<string | null> {
	const now = Math.floor(Date.now() / 1000);
	if (cachedAccessToken && cachedAccessToken.expiresAt > now + 60) {
		return cachedAccessToken.token;
	}

	try {
		const activePrivateKey = String(
			(env as { FIREBASE_PRIVATE_KEY?: string } | undefined)?.FIREBASE_PRIVATE_KEY || "",
		)
			.trim()
			.replace(/\\n/g, "\n");
		if (!activePrivateKey) {
			console.warn("FCM push skipped: FIREBASE_PRIVATE_KEY secret is not configured.");
			return null;
		}
		const binaryKey = pemToBinary(activePrivateKey);
		const cryptoKey = await crypto.subtle.importKey(
			"pkcs8",
			binaryKey,
			{ name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
			false,
			["sign"],
		);

		const header = { alg: "RS256", typ: "JWT" };
		const claimSet = {
			iss: FIREBASE_CONFIG.client_email,
			scope: "https://www.googleapis.com/auth/firebase.messaging",
			aud: FIREBASE_CONFIG.token_uri,
			exp: now + 3600,
			iat: now,
		};

		const encHeader = base64url(new TextEncoder().encode(JSON.stringify(header)));
		const encClaimSet = base64url(new TextEncoder().encode(JSON.stringify(claimSet)));
		const signInput = `${encHeader}.${encClaimSet}`;

		const signature = await crypto.subtle.sign(
			"RSASSA-PKCS1-v1_5",
			cryptoKey,
			new TextEncoder().encode(signInput),
		);
		const encSignature = base64url(new Uint8Array(signature));
		const jwt = `${signInput}.${encSignature}`;

		const form = new URLSearchParams();
		form.append("grant_type", "urn:ietf:params:oauth:grant-type:jwt-bearer");
		form.append("assertion", jwt);

		const resp = await fetch(FIREBASE_CONFIG.token_uri, {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: form.toString(),
		});

		if (!resp.ok) {
			const errText = await resp.text();
			console.error("Google OAuth token request failed:", resp.status, errText);
			return null;
		}

		const data = (await resp.json()) as { access_token: string; expires_in: number };
		cachedAccessToken = {
			token: data.access_token,
			expiresAt: now + (data.expires_in || 3600),
		};
		return data.access_token;
	} catch (err) {
		console.error("Failed to generate Google OAuth access token:", err);
		return null;
	}
}

export async function sendFcmPushNotification(
	tokens: string[],
	payload: { title: string; body: string; data?: Record<string, string> },
): Promise<void> {
	if (!tokens || tokens.length === 0) return;
	const accessToken = await getGoogleOAuthAccessToken();
	if (!accessToken) {
		console.warn("FCM push aborted: No access token available.");
		return;
	}

	const url = `https://fcm.googleapis.com/v1/projects/${FIREBASE_CONFIG.project_id}/messages:send`;

	// Send to each token in parallel
	await Promise.allSettled(
		tokens.map(async (fcmToken) => {
			const bodyPayload = {
				message: {
					token: fcmToken,
					notification: {
						title: payload.title,
						body: payload.body,
					},
					data: {
						title: payload.title,
						body: payload.body,
						click_action: "FLUTTER_NOTIFICATION_CLICK",
						...payload.data,
					},
					android: {
						priority: "HIGH",
						notification: {
							channel_id: "erp_urgent_channel",
							notification_priority: "PRIORITY_MAX",
							sound: "default",
							default_vibrate_timings: true,
							visibility: "PUBLIC",
						},
					},
				},
			};

			try {
				const res = await fetch(url, {
					method: "POST",
					headers: {
						Authorization: `Bearer ${accessToken}`,
						"Content-Type": "application/json",
					},
					body: JSON.stringify(bodyPayload),
				});
				if (!res.ok) {
					const txt = await res.text();
					console.warn(`FCM send failed for token ${fcmToken.slice(0, 10)}...: ${res.status} ${txt}`);
				}
			} catch (e) {
				console.warn(`FCM send error for token ${fcmToken.slice(0, 10)}...:`, e);
			}
		}),
	);
}

export async function sendFcmDataSignal(
	tokens: string[],
	data: Record<string, string>,
): Promise<void> {
	if (!tokens || tokens.length === 0) return;
	const accessToken = await getGoogleOAuthAccessToken();
	if (!accessToken) return;

	const url = `https://fcm.googleapis.com/v1/projects/${FIREBASE_CONFIG.project_id}/messages:send`;

	await Promise.allSettled(
		tokens.map(async (fcmToken) => {
			const bodyPayload = {
				message: {
					token: fcmToken,
					data,
					android: {
						priority: "HIGH",
					},
				},
			};
			try {
				await fetch(url, {
					method: "POST",
					headers: {
						Authorization: `Bearer ${accessToken}`,
						"Content-Type": "application/json",
					},
					body: JSON.stringify(bodyPayload),
				});
			} catch {
				// non-blocking wake signal
			}
		}),
	);
}

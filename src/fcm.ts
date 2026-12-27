// Firebase Cloud Messaging (FCM) v1 HTTP API Integration for Cloudflare Workers
import { env } from "cloudflare:workers";

interface ServiceAccountCredentials {
	project_id: string;
	private_key: string;
	client_email: string;
	token_uri: string;
}

// Credentials from mserp-f93bd
const FIREBASE_CONFIG: ServiceAccountCredentials = {
	project_id: "mserp-f93bd",
	private_key:
		"-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQCVH3aqXnzVKu0H\nT4ocO7yKayHk/2xiozFVQHa2fPIErMmDhNOOALw3Ns7xz2w+mP4X2kUb8m/89eoR\nQAt4cXBiWhcuviA9vCbjV/SKZFSxANr/wamK9wEG4CEer1prc8rWpsgnOcJAEg6K\nqQNc2BkQ4v3pnEtlxI+jsoXLT02GGIMNkd0nbTIfr+iSI1R+RUahPIhaCAFVsEEw\nXHfH5oZQSMdsqoCWN+bx5l05YcCCMCWC7aXVuJIpLdaRxwNwNxsAsms8TtcHUavP\nNwKcCqiz4Kg/FtWOk83WVmDF52fjNXQj99BHcnNgdBbd4gZeV4B8/UdYmcQBY9mR\nPU+8UputAgMBAAECggEAAW9daPj3zTqt2pV9XWrbFEnrounXqoCqMjPTRfZLLe2r\nvW7tyj605k3KDVxS96yT5WQy/g3bM11Pyf1fyYzt6URiAg/Pp53D517VT5pKO68n\nwbD6EghGeOvMkHWyMmPZiS9EWybxzkQI4nS16j16IEYkQ2Hpp9UNvM7e/Wc0oRxf\ng8Wz5MOPhJsG2MtWTLIV54ul2uJ2t9F9XS7wz1XizpcCALzUy8bFLekj8iUwsGSq\nlltRoZqIUdwKs2XiVuoEOCBs7q+IWta2JEqgYga/ndtmVbQAFGBeClVNSjQpcXkN\nXn8/SkbFfplwfdqT9Ggy9UYLCNLecdu4vcWChI8BgQKBgQDE58EmH6VkrroCcD05\nRU727voZcE5vVFveFolUrVX2ypCPi1/eS3kM/uSohh5r52ZPJYz5VJUWiwvzisbr\nFkS/sIm6WQIUipaaUN1hpomVNYPylNKENN4Fc7cLgeiqObVC082Din9/KjShED+A\nfyu8+4fdBibp93rELDulqNG9iQKBgQDB4JXbX65AHR62k8CWm9mnQQ3oM75VALQ+\n1gw9PbuHwISPqXouOQ+ltxJFf2KnT4yNJ5BOf3LNuZaQcneKxGx7/8u2HqVeevHg\nGv5t0Zg5IjY0Z9Ski9zaO2E+vBlnfBt0ESH/Q/XAx7qwAFi5KLcd1XvI9JXJgbl7\nnxYdDxioBQKBgQCo2W+ZCJQkxWx+wM7PeK6hNAbFn7ey4i0xQjQbp9RKoCPc5BCe\nqCuyyDU+ilw1/aWPA01jVXPPdAcYng279EmZ84H3iXIuOTWyONvObCgZCl4OvC3V\n7xvgovz5YjopFvlnyAa44SA55PBimXNK9kKEeVFlaGwgP/dHmALCKQVKuQKBgDEN\n6BzXerlSJOFBRStWR53gAerMnM3ZHcIAWpxsMDTK6z+GPBnR6jmdtovLDWUT5ZYZ\nepPB/4Q5/vSRYdnElUZSlHKCEolzRhvT+KhEreVW2Kwt0UnI8ZpuB87dvPfIGRIm\n+5kg0t9yKbQ6gjhnKt3rlCRmbjfMEOhMekXj+fMZAoGAW10ZH+OJEJRMB61axIIz\nL+PYGezaQj2sUupoKntdx7ZDRTMuGOiSS1VqJpBNYGMBjCI/ZH6wb8g5olXRd2Lk\nX0HcjApaoIgEGAmJPVrNAYsfMThTARN6ELmPz/paDpj74lFqGb+ORqGzOUltgs8E\nGi1ljWyX7+l4fyS6QLCQtUY=\n-----END PRIVATE KEY-----\n",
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
		const envPrivateKey = String(
			(env as { FIREBASE_PRIVATE_KEY?: string } | undefined)?.FIREBASE_PRIVATE_KEY || "",
		)
			.trim()
			.replace(/\\n/g, "\n");
		const activePrivateKey = envPrivateKey || FIREBASE_CONFIG.private_key;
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

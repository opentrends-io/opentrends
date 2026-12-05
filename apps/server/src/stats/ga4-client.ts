// Minimal Google Analytics Data API client for Cloudflare Workers.
// A service-account key signs an RS256 JWT with WebCrypto, the JWT is traded
// for a short-lived OAuth token, and the token calls the Data API. No Node-only
// APIs, no SDK. The key, the token and Google's response bodies are never
// logged and never returned to callers: failures surface as a short reason.

export type Ga4Reason =
	| "ga4_auth_failed"
	| "ga4_permission_denied"
	| "ga4_quota"
	| "ga4_unavailable";

export class Ga4Error extends Error {
	readonly reason: Ga4Reason;

	constructor(reason: Ga4Reason) {
		super(reason);
		this.name = "Ga4Error";
		this.reason = reason;
	}
}

export interface Ga4Credentials {
	clientEmail: string;
	privateKey: string;
}

export interface Ga4Cell {
	value?: string;
}

export interface Ga4Row {
	dimensionValues?: Ga4Cell[];
	metricValues?: Ga4Cell[];
}

export interface Ga4Report {
	metadata?: { timeZone?: string };
	rowCount?: number;
	rows?: Ga4Row[];
}

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const DATA_API = "https://analyticsdata.googleapis.com/v1beta";
const ANALYTICS_SCOPE = "https://www.googleapis.com/auth/analytics.readonly";
const JWT_LIFETIME_SECONDS = 3600;
const TOKEN_REFRESH_MARGIN_MS = 120_000;
const REQUEST_TIMEOUT_MS = 20_000;
const PLUS_RE = /\+/g;
const SLASH_RE = /\//g;
const PADDING_RE = /=+$/;
const PEM_HEADER_RE = /-----(?:BEGIN|END) PRIVATE KEY-----/g;
const WHITESPACE_RE = /\s+/g;
const ESCAPED_NEWLINE_RE = /\\n/g;

export function parseServiceAccount(json: string): Ga4Credentials {
	let parsed: unknown;
	try {
		parsed = JSON.parse(json);
	} catch {
		throw new Ga4Error("ga4_auth_failed");
	}
	const record = (parsed ?? {}) as Record<string, unknown>;
	const { client_email: clientEmail, private_key: privateKey } = record;
	if (
		record.type !== "service_account" ||
		typeof clientEmail !== "string" ||
		typeof privateKey !== "string" ||
		!clientEmail ||
		!privateKey
	) {
		throw new Ga4Error("ga4_auth_failed");
	}
	return { clientEmail, privateKey };
}

function base64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) {
		binary += String.fromCharCode(byte);
	}
	return btoa(binary)
		.replace(PLUS_RE, "-")
		.replace(SLASH_RE, "_")
		.replace(PADDING_RE, "");
}

function base64UrlJson(value: unknown): string {
	return base64Url(new TextEncoder().encode(JSON.stringify(value)));
}

function pemToDer(pem: string): Uint8Array {
	const body = pem
		.replace(ESCAPED_NEWLINE_RE, "\n")
		.replace(PEM_HEADER_RE, "")
		.replace(WHITESPACE_RE, "");
	const binary = atob(body);
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index += 1) {
		bytes[index] = binary.charCodeAt(index);
	}
	return bytes;
}

export async function signServiceAccountJwt(
	credentials: Ga4Credentials,
	nowSeconds: number
): Promise<string> {
	const unsigned = `${base64UrlJson({ alg: "RS256", typ: "JWT" })}.${base64UrlJson(
		{
			iss: credentials.clientEmail,
			scope: ANALYTICS_SCOPE,
			aud: TOKEN_URL,
			iat: nowSeconds,
			exp: nowSeconds + JWT_LIFETIME_SECONDS,
		}
	)}`;
	try {
		const key = await crypto.subtle.importKey(
			"pkcs8",
			pemToDer(credentials.privateKey),
			{ name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
			false,
			["sign"]
		);
		const signature = await crypto.subtle.sign(
			"RSASSA-PKCS1-v1_5",
			key,
			new TextEncoder().encode(unsigned)
		);
		return `${unsigned}.${base64Url(new Uint8Array(signature))}`;
	} catch {
		throw new Ga4Error("ga4_auth_failed");
	}
}

interface CachedToken {
	expiresAt: number;
	token: string;
}

const tokenCache = new Map<string, CachedToken>();
const tokenInFlight = new Map<string, Promise<string>>();

export function resetGa4TokenCache(): void {
	tokenCache.clear();
	tokenInFlight.clear();
}

async function fetchToken(
	credentials: Ga4Credentials,
	now: number
): Promise<CachedToken> {
	const assertion = await signServiceAccountJwt(
		credentials,
		Math.floor(now / 1000)
	);
	let response: Response;
	try {
		response = await fetch(TOKEN_URL, {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
				assertion,
			}),
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		});
	} catch {
		throw new Ga4Error("ga4_unavailable");
	}
	if (response.status === 400 || response.status === 401) {
		throw new Ga4Error("ga4_auth_failed");
	}
	if (!response.ok) {
		throw new Ga4Error("ga4_unavailable");
	}
	let payload: { access_token?: unknown; expires_in?: unknown };
	try {
		payload = await response.json();
	} catch {
		throw new Ga4Error("ga4_unavailable");
	}
	if (typeof payload.access_token !== "string" || !payload.access_token) {
		throw new Ga4Error("ga4_auth_failed");
	}
	const lifetime =
		typeof payload.expires_in === "number"
			? payload.expires_in
			: JWT_LIFETIME_SECONDS;
	return {
		token: payload.access_token,
		expiresAt: now + lifetime * 1000,
	};
}

/** Returns a cached token until shortly before it expires. */
export function getAccessToken(
	credentials: Ga4Credentials,
	now = Date.now()
): Promise<string> {
	const cacheKey = credentials.clientEmail;
	const cached = tokenCache.get(cacheKey);
	if (cached && cached.expiresAt - TOKEN_REFRESH_MARGIN_MS > now) {
		return Promise.resolve(cached.token);
	}
	const pending = tokenInFlight.get(cacheKey);
	if (pending) {
		return pending;
	}
	const request = fetchToken(credentials, now)
		.then((fresh) => {
			tokenCache.set(cacheKey, fresh);
			return fresh.token;
		})
		.finally(() => {
			tokenInFlight.delete(cacheKey);
		});
	tokenInFlight.set(cacheKey, request);
	return request;
}

async function classifyFailure(response: Response): Promise<Ga4Error> {
	let status = "";
	try {
		const body = (await response.json()) as { error?: { status?: unknown } };
		status = typeof body.error?.status === "string" ? body.error.status : "";
	} catch {
		// The body is only used to tell quota from permission errors.
	}
	if (response.status === 429 || status === "RESOURCE_EXHAUSTED") {
		return new Ga4Error("ga4_quota");
	}
	if (response.status === 401 || status === "UNAUTHENTICATED") {
		return new Ga4Error("ga4_auth_failed");
	}
	if (response.status === 403 || status === "PERMISSION_DENIED") {
		return new Ga4Error("ga4_permission_denied");
	}
	return new Ga4Error("ga4_unavailable");
}

export interface Ga4Call {
	body?: unknown;
	/** Path after `properties/<id>`, e.g. `:batchRunReports` or `/metadata`. */
	path: string;
	propertyId: string;
}

export async function callGa4<T>(
	credentials: Ga4Credentials,
	call: Ga4Call,
	now = Date.now()
): Promise<T> {
	const url = `${DATA_API}/properties/${call.propertyId}${call.path}`;
	for (let attempt = 0; attempt < 2; attempt += 1) {
		const token = await getAccessToken(credentials, now);
		let response: Response;
		try {
			response = await fetch(url, {
				method: call.body === undefined ? "GET" : "POST",
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/json",
				},
				...(call.body === undefined ? {} : { body: JSON.stringify(call.body) }),
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
			});
		} catch {
			throw new Ga4Error("ga4_unavailable");
		}
		if (response.ok) {
			try {
				return (await response.json()) as T;
			} catch {
				throw new Ga4Error("ga4_unavailable");
			}
		}
		if (response.status === 401 && attempt === 0) {
			// The token may have been revoked early: drop it and retry once.
			tokenCache.delete(credentials.clientEmail);
			continue;
		}
		throw await classifyFailure(response);
	}
	throw new Ga4Error("ga4_auth_failed");
}

export async function runBatchReports(
	credentials: Ga4Credentials,
	propertyId: string,
	requests: unknown[]
): Promise<Ga4Report[]> {
	const result = await callGa4<{ reports?: Ga4Report[] }>(credentials, {
		propertyId,
		path: ":batchRunReports",
		body: { requests },
	});
	if (result.reports?.length !== requests.length) {
		throw new Ga4Error("ga4_unavailable");
	}
	return result.reports;
}

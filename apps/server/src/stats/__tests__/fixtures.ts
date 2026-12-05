import { runWithWorkerBindings, type WorkerBindings } from "../../runtime";
import { resetGa4TokenCache } from "../ga4-client";

export const API_KEY = "test-stats-key-0123456789abcdef";
export const PROPERTY_ID = "553546602";
export const FINAL_DATE = "2026-11-20";
const DAY_MS = 86_400_000;
const PEM_LINE_RE = /.{1,64}/g;

function toPem(der: ArrayBuffer): string {
	let binary = "";
	for (const byte of new Uint8Array(der)) {
		binary += String.fromCharCode(byte);
	}
	const lines = btoa(binary).match(PEM_LINE_RE)?.join("\n") ?? "";
	return `-----BEGIN PRIVATE KEY-----\n${lines}\n-----END PRIVATE KEY-----\n`;
}

export async function makeServiceAccount() {
	const pair = await crypto.subtle.generateKey(
		{
			name: "RSASSA-PKCS1-v1_5",
			modulusLength: 2048,
			publicExponent: new Uint8Array([1, 0, 1]),
			hash: "SHA-256",
		},
		true,
		["sign", "verify"]
	);
	const pkcs8 = await crypto.subtle.exportKey("pkcs8", pair.privateKey);
	return {
		publicKey: pair.publicKey,
		json: JSON.stringify({
			type: "service_account",
			client_email: "bot@example-project.iam.gserviceaccount.com",
			private_key: toPem(pkcs8),
		}),
	};
}

export class FakeKv {
	readonly store = new Map<string, string>();
	get(key: string) {
		const value = this.store.get(key);
		return Promise.resolve(value ? JSON.parse(value) : null);
	}
	put(key: string, value: string) {
		this.store.set(key, value);
		return Promise.resolve();
	}
	delete(key: string) {
		this.store.delete(key);
		return Promise.resolve();
	}
}

export function bindingsFor(
	overrides: Record<string, unknown>,
	kv: FakeKv
): WorkerBindings {
	return {
		BETTER_AUTH_SECRET: "x".repeat(32),
		BETTER_AUTH_URL: "http://localhost:3000",
		CORS_ORIGIN: "http://localhost:3001",
		HOT_CACHE: kv,
		NODE_ENV: "test",
		...overrides,
	} as unknown as WorkerBindings;
}

export function inWorker<T>(bindings: WorkerBindings, callback: () => T): T {
	return runWithWorkerBindings(bindings, callback);
}

type Row = [string[], number[]];

function report(rows: Row[], timeZone = "Asia/Shanghai") {
	return {
		rowCount: rows.length,
		metadata: { timeZone },
		rows: rows.map(([dims, metrics]) => ({
			dimensionValues: dims.map((value) => ({ value })),
			metricValues: metrics.map((value) => ({ value: String(value) })),
		})),
	};
}

const names = (list: unknown) =>
	((list ?? []) as { name: string }[]).map((item) => item.name).join(",");

export function fixtureReport(request: Record<string, unknown>) {
	const dims = names(request.dimensions);
	const endDate = (request.dateRanges as { endDate: string }[])[0]?.endDate;
	const day = (offset: number) =>
		new Date(Date.parse(`${endDate}T00:00:00Z`) + offset * DAY_MS)
			.toISOString()
			.slice(0, 10)
			.replaceAll("-", "");
	switch (dims) {
		case "date": {
			// users, new users, sessions, views, engaged sessions, engagement seconds
			const rows: Row[] = [[[day(0)], [120, 90, 150, 400, 105, 3600]]];
			for (let offset = 1; offset <= 7; offset += 1) {
				rows.push([[day(-offset)], [100, 70, 120, 300, 60, 2000]]);
			}
			return report(rows);
		}
		case "pagePath":
			return report([
				[["/zh"], [10, 8, 400]],
				[["/"], [90, 70, 3000]],
				[["/other"], [90, 40, 100]],
			]);
		case "sessionDefaultChannelGroup,sessionSourceMedium":
			return report([
				[
					["Direct", "(direct) / (none)"],
					[60, 50],
				],
				[
					["Referral", "aievents / referral"],
					[60, 40],
				],
			]);
		case "sessionSource":
			return report([
				[["(direct)"], [60, 50]],
				[["aievents"], [30, 25]],
			]);
		case "country":
			return report([
				[["China"], [100, 80]],
				[["United States"], [50, 40]],
			]);
		case "deviceCategory":
			return report([
				[["desktop"], [100, 80]],
				[["mobile"], [50, 40]],
			]);
		case "eventName":
			return report([
				[["page_view"], [400, 120]],
				[["scroll"], [65, 30]],
				[["open_ai_events"], [5, 4]],
			]);
		case "linkDomain":
			return report([
				[["github.com"], [7, 5]],
				[["(not set)"], [1, 1]],
				[["news.ycombinator.com"], [9, 6]],
			]);
		case "hostName,sessionSource":
			return report([
				[["aievents.yytyyf.com", "opentrends"], [12]],
				[["opentrends.io", "aievents"], [30]],
				[["other-product.com", "opentrends"], [999]],
			]);
		case "hostName":
			return report([
				[["opentrends.io"], [5, 4]],
				[["other-product.com"], [77, 7]],
			]);
		case "eventName,customEvent:choice":
			return report([
				[
					["change_layout", "grid"],
					[3, 3],
				],
				[
					["change_layout", "stream"],
					[5, 4],
				],
				[
					["change_layout", "(not set)"],
					[9, 9],
				],
			]);
		case "eventName,customEvent:link_area":
			return report([
				[
					["open_ai_events", "header"],
					[5, 4],
				],
			]);
		case "customEvent:percent_scrolled":
			return report([
				[["75"], [10, 8]],
				[["25"], [30, 28]],
			]);
		case "":
			return report([[[], [500, 300, 700, 2000, 400, 9000]]]);
		default:
			return report([]);
	}
}

export interface Recorded {
	body: unknown;
	method: string;
	url: string;
}

export function installFetch(options: {
	dimensions?: string[];
	failData?: { status: number; body?: unknown };
	failToken?: number;
}) {
	const calls: Recorded[] = [];
	const original = globalThis.fetch;
	resetGa4TokenCache();
	globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		const isToken = url.includes("oauth2.googleapis.com");
		let body: unknown;
		if (init?.body) {
			body = isToken ? String(init.body) : JSON.parse(String(init.body));
		}
		calls.push({ url, method: init?.method ?? "GET", body });
		const json = (value: unknown, status = 200) =>
			Promise.resolve(
				new Response(JSON.stringify(value), {
					status,
					headers: { "Content-Type": "application/json" },
				})
			);
		if (isToken) {
			return options.failToken
				? json(
						{ error: "invalid_grant", detail: "upstream secret" },
						options.failToken
					)
				: json({ access_token: "token-abc", expires_in: 3600 });
		}
		if (options.failData) {
			return json(
				options.failData.body ?? {
					error: { status: "X", message: "upstream secret" },
				},
				options.failData.status
			);
		}
		if (url.endsWith("/metadata")) {
			return json({
				dimensions: (options.dimensions ?? []).map((apiName) => ({ apiName })),
			});
		}
		if (url.includes(":batchRunReports")) {
			const { requests } = body as { requests: Record<string, unknown>[] };
			return json({ reports: requests.map(fixtureReport) });
		}
		if (url.includes(":runRealtimeReport")) {
			const dims = names((body as Record<string, unknown>).dimensions);
			if (dims === "unifiedScreenName") {
				return json(
					report([
						[["opentrends /zh"], [4]],
						[["opentrends /"], [9]],
					])
				);
			}
			if (dims === "eventName") {
				return json(
					report([
						[["scroll"], [3, 2]],
						[["page_view"], [12, 9]],
					])
				);
			}
			return json(report([[[], [11]]]));
		}
		return json({}, 404);
	}) as typeof fetch;
	return {
		calls,
		restore() {
			globalThis.fetch = original;
		},
	};
}

export const ALL_DIMENSIONS = [
	"customEvent:choice",
	"customEvent:link_area",
	"customEvent:percent_scrolled",
];

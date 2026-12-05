import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { statsRoutes } from "../../routes/stats";
import { assertHostScoped } from "../daily-report";
import {
	getAccessToken,
	parseServiceAccount,
	resetGa4TokenCache,
	signServiceAccountJwt,
} from "../ga4-client";
import { DEFAULT_SITE_HOSTS, parseSiteHosts } from "../sites";
import { defaultDate } from "../stats-service";
import {
	ALL_DIMENSIONS,
	API_KEY,
	bindingsFor,
	FakeKv,
	FINAL_DATE,
	installFetch,
	inWorker,
	makeServiceAccount,
	PROPERTY_ID,
} from "./fixtures";

let account: Awaited<ReturnType<typeof makeServiceAccount>>;
const app = new Hono().route("/api/stats", statsRoutes);
let restore: (() => void) | undefined;

beforeAll(async () => {
	account = await makeServiceAccount();
});

afterEach(() => {
	restore?.();
	restore = undefined;
	resetGa4TokenCache();
});

function configured(extra: Record<string, unknown> = {}, kv = new FakeKv()) {
	return bindingsFor(
		{
			GA4_PROPERTY_ID: PROPERTY_ID,
			GA4_SERVICE_ACCOUNT_JSON: account.json,
			STATS_API_KEY: API_KEY,
			...extra,
		},
		kv
	);
}

function get(
	path: string,
	bindings = configured(),
	headers: Record<string, string> = { Authorization: `Bearer ${API_KEY}` }
) {
	return inWorker(bindings, async () =>
		app.request(`/api/stats${path}`, { headers })
	);
}

function use(options: Parameters<typeof installFetch>[0] = {}) {
	const fake = installFetch({ dimensions: ALL_DIMENSIONS, ...options });
	restore = fake.restore;
	return fake;
}

function hostLists(node: unknown): string[][] {
	if (!node || typeof node !== "object") {
		return [];
	}
	const record = node as Record<string, unknown>;
	if (record.fieldName === "hostName") {
		return [(record.inListFilter as { values: string[] }).values];
	}
	return Object.values(record).flatMap(hostLists);
}

const batchCalls = (calls: ReturnType<typeof installFetch>["calls"]) =>
	calls.filter((call) => call.url.includes(":batchRunReports"));

describe("service account JWT and token cache", () => {
	test("signs a well-formed RS256 JWT that verifies", async () => {
		const credentials = parseServiceAccount(account.json);
		const jwt = await signServiceAccountJwt(credentials, 1_800_000_000);
		const [header, claims, signature] = jwt.split(".") as [
			string,
			string,
			string,
		];
		expect(
			JSON.parse(atob(header.replace(/-/g, "+").replace(/_/g, "/")))
		).toEqual({
			alg: "RS256",
			typ: "JWT",
		});
		const decoded = JSON.parse(
			atob(claims.replace(/-/g, "+").replace(/_/g, "/"))
		);
		expect(decoded.iss).toBe("bot@example-project.iam.gserviceaccount.com");
		expect(decoded.scope).toBe(
			"https://www.googleapis.com/auth/analytics.readonly"
		);
		expect(decoded.aud).toBe("https://oauth2.googleapis.com/token");
		expect(decoded.exp - decoded.iat).toBe(3600);
		const raw = Uint8Array.from(
			atob(
				signature
					.replace(/-/g, "+")
					.replace(/_/g, "/")
					.padEnd(Math.ceil(signature.length / 4) * 4, "=")
			),
			(char) => char.charCodeAt(0)
		);
		const valid = await crypto.subtle.verify(
			"RSASSA-PKCS1-v1_5",
			account.publicKey,
			raw,
			new TextEncoder().encode(`${header}.${claims}`)
		);
		expect(valid).toBe(true);
	});

	test("caches the token until shortly before it expires", async () => {
		const fake = use();
		const credentials = parseServiceAccount(account.json);
		const now = 1_000_000;
		await getAccessToken(credentials, now);
		await getAccessToken(credentials, now + 60_000);
		expect(fake.calls.filter((c) => c.url.includes("oauth2"))).toHaveLength(1);
		await getAccessToken(credentials, now + 3_600_000 - 60_000);
		expect(fake.calls.filter((c) => c.url.includes("oauth2"))).toHaveLength(2);
	});

	test("rejects malformed service account JSON without leaking it", () => {
		expect(() => parseServiceAccount("{not json")).toThrow("ga4_auth_failed");
		expect(() => parseServiceAccount('{"type":"authorized_user"}')).toThrow(
			"ga4_auth_failed"
		);
	});
});

describe("configuration and authentication", () => {
	test("answers 503 when any setting is missing", async () => {
		const fake = use();
		for (const missing of [
			"GA4_PROPERTY_ID",
			"GA4_SERVICE_ACCOUNT_JSON",
			"STATS_API_KEY",
		]) {
			const response = await get(
				"/daily",
				configured({ [missing]: undefined })
			);
			expect(response.status).toBe(503);
			expect(await response.json()).toEqual({ error: "stats_not_configured" });
		}
		expect(fake.calls).toHaveLength(0);
	});

	test("requires the bearer key", async () => {
		const fake = use();
		for (const headers of [
			{},
			{ Authorization: "Bearer wrong-key-wrong-key-wrong" },
			{ Authorization: API_KEY },
			{ Authorization: `bearer ${API_KEY}` },
		]) {
			const response = await get("/daily", configured(), headers);
			expect(response.status).toBe(401);
			expect(response.headers.get("cache-control")).toBe("private, no-store");
		}
		expect(fake.calls).toHaveLength(0);
	});

	test("carries no CORS headers and is never cached", async () => {
		use();
		const bindings = configured();
		const response = await inWorker(bindings, () => {
			const withCors = new Hono();
			withCors.use("*", async (c, next) => {
				c.header("Access-Control-Allow-Origin", "https://opentrends.io");
				await next();
			});
			withCors.route("/api/stats", statsRoutes);
			return withCors.request(`/api/stats/daily?date=${FINAL_DATE}`, {
				headers: { Authorization: `Bearer ${API_KEY}` },
			});
		});
		expect(response.status).toBe(200);
		expect(response.headers.get("access-control-allow-origin")).toBeNull();
		expect(response.headers.get("cache-control")).toBe("private, no-store");
	});
});

describe("daily report", () => {
	test("shapes fixture responses for a bot", async () => {
		const fake = use();
		const response = await get(`/daily?date=${FINAL_DATE}&site=opentrends`);
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.date).toBe(FINAL_DATE);
		expect(body.complete).toBe(true);
		expect(body.dataFreshness).toBe("final");
		expect(body.propertyTimeZone).toBe("Asia/Shanghai");
		expect(body.totals).toEqual({
			users: 120,
			newUsers: 90,
			sessions: 150,
			pageViews: 400,
			engagedSessions: 105,
			engagementRate: 0.7,
			averageEngagementSeconds: 30,
		});
		expect(body.comparison.previousDay.sessions).toBe(120);
		expect(body.comparison.sevenDayAverage.users).toBe(100);
		expect(body.comparison.changeVsPreviousDay.users).toBe(0.2);
		expect(body.comparison.changeVsSevenDayAverage.pageViews).toBeCloseTo(
			0.3333,
			3
		);
		expect(body.topPages.map((p: { path: string }) => p.path)).toEqual([
			"/",
			"/other",
			"/zh",
		]);
		expect(body.topPages[0]).toEqual({
			path: "/",
			pageViews: 90,
			users: 70,
			averageEngagementSeconds: 42.9,
		});
		expect(body.traffic.channels[0].sessions).toBe(60);
		expect(body.traffic.bySessionSource[0]).toEqual({
			source: "(direct)",
			sessions: 60,
			users: 50,
		});
		expect(body.countries[0].country).toBe("China");
		expect(body.events.map((e: { event: string }) => e.event)).toEqual([
			"page_view",
			"scroll",
			"open_ai_events",
		]);
		expect(body.choiceDimension).toBe(true);
		expect(body.eventChoices.change_layout).toEqual([
			{ choice: "stream", count: 5, users: 4 },
			{ choice: "grid", count: 3, users: 3 },
		]);
		expect(body.eventLinkAreas.open_ai_events[0].linkArea).toBe("header");
		expect(
			body.outboundClicks.map((o: { domain: string }) => o.domain)
		).toEqual(["news.ycombinator.com", "github.com"]);
		// Other hosts in the fixture must never leak into the funnel.
		expect(body.crossSiteFunnel).toEqual({
			openAiEventsClicksOnOpentrends: 5,
			aieventsSessionsFromOpentrends: 12,
			opentrendsSessionsFromAievents: 30,
		});
		expect(body.scrollDepthDimension).toBe(true);
		expect(body.scrollDepth.map((s: { percent: number }) => s.percent)).toEqual(
			[25, 75]
		);
		expect(body.summary.length).toBeGreaterThanOrEqual(5);
		expect(body.summary.length).toBeLessThanOrEqual(8);
		expect(body.notes.length).toBeGreaterThan(0);
		expect(body.notes.join(" ")).toContain("before real paths were enabled");
		expect(body.notes.join(" ")).not.toContain("automated traffic");
		expect(JSON.stringify(body)).not.toContain("other-product.com");
		// 13 reports in 3 batches of at most 5.
		const batches = batchCalls(fake.calls);
		expect(batches).toHaveLength(3);
		for (const call of batches) {
			expect(
				(call.body as { requests: unknown[] }).requests.length
			).toBeLessThanOrEqual(5);
		}
	});

	test("every report carries a hostName allow-list filter", async () => {
		const fake = use();
		await get(`/daily?date=${FINAL_DATE}&site=all`);
		await get(`/range?start=2026-11-01&end=${FINAL_DATE}&site=aievents`);
		const requests = batchCalls(fake.calls).flatMap(
			(call) => (call.body as { requests: Record<string, unknown>[] }).requests
		);
		expect(requests.length).toBeGreaterThan(10);
		const allowed = new Set(Object.values(DEFAULT_SITE_HOSTS).flat());
		for (const request of requests) {
			const lists = hostLists(request.dimensionFilter);
			expect(lists.length).toBeGreaterThan(0);
			for (const host of lists.flat()) {
				expect(allowed.has(host)).toBe(true);
			}
		}
	});

	test("a core report without the host filter is refused", () => {
		expect(() =>
			assertHostScoped([{ dimensions: [{ name: "date" }], metrics: [] }])
		).toThrow();
		expect(() =>
			assertHostScoped([
				{
					dimensionFilter: {
						andGroup: {
							expressions: [
								{
									filter: {
										fieldName: "eventName",
										inListFilter: { values: ["x"] },
									},
								},
							],
						},
					},
				},
			])
		).toThrow();
		expect(() =>
			assertHostScoped([
				{
					dimensionFilter: {
						filter: {
							fieldName: "hostName",
							inListFilter: { values: ["opentrends.io"] },
						},
					},
				},
			])
		).not.toThrow();
	});

	test("site=opentrends is scoped to its own hosts only", async () => {
		const fake = use();
		await get(`/daily?date=${FINAL_DATE}&site=opentrends`);
		const first = (
			batchCalls(fake.calls)[0]?.body as { requests: Record<string, unknown>[] }
		).requests[0];
		expect(first?.dimensionFilter).toEqual({
			filter: {
				fieldName: "hostName",
				inListFilter: { values: ["opentrends.io", "www.opentrends.io"] },
			},
		});
	});

	test("degrades gracefully without the custom dimensions", async () => {
		const fake = use({ dimensions: [] });
		const response = await get(`/daily?date=${FINAL_DATE}`);
		const body = await response.json();
		expect(response.status).toBe(200);
		expect(body.choiceDimension).toBe(false);
		expect(body.eventChoices).toBeUndefined();
		expect(body.scrollDepth).toBeUndefined();
		expect(body.scrollDepthDimension).toBe(false);
		expect(body.notes.join(" ")).toContain("custom dimension");
		expect(body.events.length).toBe(3);
		expect(batchCalls(fake.calls)).toHaveLength(2);
	});

	test("caches finished days and sends no second request", async () => {
		const fake = use();
		const kv = new FakeKv();
		const bindings = configured({}, kv);
		const first = await get(`/daily?date=${FINAL_DATE}`, bindings);
		const callCount = fake.calls.length;
		const second = await get(`/daily?date=${FINAL_DATE}`, bindings);
		expect(first.headers.get("x-stats-cache")).toBe("miss");
		expect(second.headers.get("x-stats-cache")).toBe("hit");
		expect(fake.calls).toHaveLength(callCount);
		expect(await second.json()).toEqual(await first.json());
		const keys = [...kv.store.keys()].filter((key) => key.includes(":daily:"));
		expect(keys).toHaveLength(1);
	});

	test("marks the most recent days as not complete", async () => {
		use();
		const response = await get("/daily");
		const body = await response.json();
		expect(body.date).toBe(defaultDate(Date.now()));
		expect(body.complete).toBe(false);
		expect(body.dataFreshness).toBe("provisional");
		expect(body.notes.join(" ")).toContain("24 to 48 hours");
	});

	test("validates date and site", async () => {
		const fake = use();
		for (const query of [
			"?date=2026-13-40",
			"?date=yesterday",
			"?date=2099-01-01",
			"?date=2026-02-30",
		]) {
			const response = await get(`/daily${query}`);
			expect(response.status).toBe(400);
			expect(await response.json()).toEqual({ error: "invalid_date" });
		}
		const site = await get(`/daily?date=${FINAL_DATE}&site=other-product`);
		expect(site.status).toBe(400);
		expect(await site.json()).toEqual({ error: "invalid_site" });
		expect(fake.calls).toHaveLength(0);
	});
});

describe("upstream errors", () => {
	test.each([
		[
			{
				status: 403,
				body: { error: { status: "PERMISSION_DENIED", message: "secret" } },
			},
			"ga4_permission_denied",
		],
		[
			{
				status: 429,
				body: { error: { status: "RESOURCE_EXHAUSTED", message: "secret" } },
			},
			"ga4_quota",
		],
		[{ status: 500 }, "ga4_unavailable"],
	])("maps %j to %s without leaking the body", async (failData, reason) => {
		use({ failData });
		const response = await get(`/daily?date=${FINAL_DATE}`);
		expect(response.status).toBe(502);
		const text = await response.text();
		expect(JSON.parse(text)).toEqual({ error: reason });
		expect(text).not.toContain("secret");
	});

	test("a rejected token exchange is ga4_auth_failed", async () => {
		use({ failToken: 400 });
		const response = await get(`/daily?date=${FINAL_DATE}`);
		expect(response.status).toBe(502);
		const text = await response.text();
		expect(JSON.parse(text)).toEqual({ error: "ga4_auth_failed" });
		expect(text).not.toContain("secret");
	});

	test("an unreadable service account key is ga4_auth_failed", async () => {
		use();
		const response = await get(
			`/daily?date=${FINAL_DATE}`,
			configured({ GA4_SERVICE_ACCOUNT_JSON: "not json" })
		);
		expect(response.status).toBe(502);
		expect(await response.json()).toEqual({ error: "ga4_auth_failed" });
	});
});

describe("range and realtime", () => {
	test("returns a daily series with zero-filled gaps", async () => {
		const fake = use();
		const response = await get(
			`/range?start=2026-11-14&end=${FINAL_DATE}&site=opentrends`
		);
		const body = await response.json();
		expect(response.status).toBe(200);
		expect(body.days).toHaveLength(7);
		expect(body.days[0].date).toBe("2026-11-14");
		expect(body.days.at(-1).date).toBe(FINAL_DATE);
		expect(body.days.at(-1).users).toBe(120);
		expect(body.total.sessions).toBe(700);
		expect(body.total.users).toBe(500);
		expect(batchCalls(fake.calls)).toHaveLength(1);
	});

	test("rejects bad ranges", async () => {
		use();
		for (const query of [
			"?start=2026-01-01&end=2026-06-01",
			`?start=${FINAL_DATE}&end=2026-11-01`,
			"?start=2026-11-01",
			"?start=2026-11-01&end=2099-01-01",
		]) {
			const response = await get(`/range${query}`);
			expect(response.status).toBe(400);
			expect(await response.json()).toEqual({ error: "invalid_range" });
		}
		const ok = await get("/range?start=2026-09-01&end=2026-11-30");
		expect(ok.status).toBe(200);
	});

	test("realtime filters by site prefix and caches", async () => {
		const fake = use();
		const kv = new FakeKv();
		const bindings = configured({}, kv);
		const response = await get("/realtime", bindings);
		const body = await response.json();
		expect(body.activeUsers).toBe(11);
		expect(body.byPage[0]).toEqual({ page: "opentrends /", activeUsers: 9 });
		expect(body.byEvent).toBeUndefined();
		expect(body.notes[0]).toContain("host name");
		const realtime = fake.calls.filter((c) =>
			c.url.includes(":runRealtimeReport")
		);
		expect(realtime).toHaveLength(2);
		for (const call of realtime) {
			expect(JSON.stringify(call.body)).not.toContain("eventName");
			const filter = JSON.stringify(
				(call.body as { dimensionFilter: unknown }).dimensionFilter
			);
			expect(filter).toContain("unifiedScreenName");
			expect(filter).toContain("opentrends ");
			expect(filter).toContain("aievents ");
		}
		await get("/realtime", bindings);
		expect(
			fake.calls.filter((c) => c.url.includes(":runRealtimeReport"))
		).toHaveLength(2);
	});
});

describe("site host setting", () => {
	test("parses overrides and falls back safely", () => {
		expect(parseSiteHosts(undefined)).toEqual(DEFAULT_SITE_HOSTS);
		expect(
			parseSiteHosts("opentrends=opentrends.io;aievents=events.opentrends.io")
		).toEqual({
			opentrends: ["opentrends.io"],
			aievents: ["events.opentrends.io"],
		});
		expect(parseSiteHosts("opentrends=*")).toEqual(DEFAULT_SITE_HOSTS);
		expect(parseSiteHosts("garbage")).toEqual(DEFAULT_SITE_HOSTS);
	});
});

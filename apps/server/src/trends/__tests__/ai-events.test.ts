import { describe, expect, it } from "bun:test";
import { Hono } from "hono";

import { formatAiEvents } from "opentrends-mcp";
import {
	type AiEvent,
	createAiEventsRoutes,
	parseAiEventsQuery,
	registrationOpen,
} from "../../routes/ai-events";
import { createMcpRoutes } from "../../routes/mcp";

const NOW = Date.parse("2026-12-07T05:00:00Z");

function event(overrides: Partial<AiEvent> & { id: string }): AiEvent {
	return {
		city: "上海",
		endsAt: "2026-12-12T17:00+08:00",
		price: "¥99",
		registrationDeadline: null,
		sources: [
			{ name: "联谱", url: `https://lianpu.com/event/${overrides.id}` },
		],
		startsAt: "2026-12-12T14:00+08:00",
		status: "open",
		statusLabel: "可报名",
		timeUnknown: false,
		title: `活动 ${overrides.id}`,
		url: `https://aievents.yytyyf.com/events/${overrides.id}`,
		venue: "闵行区",
		...overrides,
	};
}

// Shapes from aievents.yytyyf.com/events.json on 2026-12-07.
const UPSTREAM = {
	about: "AI 活动……以主办方页面为准。",
	cities: ["上海"],
	count: 4,
	days: 7,
	from: "2026-12-07",
	generatedAt: "2026-12-07T04:31:11.995Z",
	timezone: "Asia/Shanghai",
	to: "2026-12-13",
	events: [
		event({ id: "open", registrationDeadline: "2026-12-13T17:30+08:00" }),
		// The robot hackathon: registration closed on 11-30, still shown as
		// "scan to register" by the events site.
		event({
			id: "past-deadline",
			registrationDeadline: "2026-11-30T00:00+08:00",
			status: "qr",
			statusLabel: "扫码报名",
		}),
		event({ id: "unconfirmed", status: "unverified", statusLabel: null }),
		event({ id: "full", status: "full", statusLabel: "已满" }),
	],
};

function app(upstream: () => Promise<Response>) {
	const requested: URL[] = [];
	const routes = createAiEventsRoutes(
		(input) => {
			requested.push(input);
			return upstream();
		},
		() => NOW
	);
	const root = new Hono().route("/api/ai-events", routes);
	return { requested, root };
}

const ok = () => Promise.resolve(Response.json(UPSTREAM));

describe("ai events query", () => {
	it("takes Chinese or English cities, repeated or comma-separated", () => {
		expect(
			parseAiEventsQuery({ city: "Shanghai" }, ["Shanghai", "北京,online"])
				.cities
		).toEqual(["上海", "北京", "线上"]);
	});

	it("rejects unknown cities, bad dates, days out of range and typos", () => {
		expect(() => parseAiEventsQuery({}, ["Tokyo"])).toThrow("Tokyo");
		expect(() => parseAiEventsQuery({ from: "2026-02-30" }, [])).toThrow(
			"YYYY-MM-DD"
		);
		expect(() => parseAiEventsQuery({ days: "61" }, [])).toThrow();
		expect(() => parseAiEventsQuery({ cities: "上海" }, [])).toThrow(
			"Unknown parameter cities"
		);
	});
});

describe("registration", () => {
	it("is closed when full, closed, cancelled or past the deadline", () => {
		const [open, past, unconfirmed, full] = UPSTREAM.events as AiEvent[];
		expect(registrationOpen(open as AiEvent, NOW)).toBe(true);
		expect(registrationOpen(past as AiEvent, NOW)).toBe(false);
		expect(registrationOpen(unconfirmed as AiEvent, NOW)).toBeNull();
		expect(registrationOpen(full as AiEvent, NOW)).toBe(false);
	});
});

describe("GET /api/ai-events", () => {
	it("passes the query on and leaves out events closed to registration", async () => {
		const { requested, root } = app(ok);
		const response = await root.request(
			"/api/ai-events?city=shanghai&from=2026-12-07&days=7"
		);
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toContain("max-age=300");
		expect(requested[0]?.searchParams.get("city")).toBe("上海");
		expect(requested[0]?.searchParams.get("days")).toBe("7");
		const body = await response.json();
		expect(body.events.map((entry: { id: string }) => entry.id)).toEqual([
			"open",
			"unconfirmed",
		]);
		expect(body.count).toBe(2);
		expect(body.omittedClosed).toBe(2);
		expect(body.note).toContain("organiser");
	});

	it("lists closed events too when asked", async () => {
		const { root } = app(ok);
		const body = await (
			await root.request("/api/ai-events?includeClosed=true")
		).json();
		expect(
			body.events.map((entry: { registrationOpen: boolean | null }) => [
				entry.registrationOpen,
			])
		).toEqual([[true], [false], [null], [false]]);
	});

	it("answers 400 with the valid cities", async () => {
		const { requested, root } = app(ok);
		const response = await root.request("/api/ai-events?city=Tokyo");
		expect(response.status).toBe(400);
		expect((await response.json()).allowed).toContain("上海");
		expect(requested).toEqual([]);
	});

	it("answers 502 when the events site does not", async () => {
		const { root } = app(() =>
			Promise.resolve(new Response("down", { status: 503 }))
		);
		const response = await root.request("/api/ai-events");
		expect(response.status).toBe(502);
		expect(response.headers.get("cache-control")).toBe("no-store");
	});
});

describe("MCP get_ai_events", () => {
	it("reads /api/ai-events within the Worker and lists events as text", async () => {
		const { requested, root } = app(ok);
		root.route(
			"/mcp",
			createMcpRoutes((request) => root.fetch(request))
		);
		const response = await root.request(
			"https://api.opentrends.io/mcp",
			{
				body: JSON.stringify({
					id: 1,
					jsonrpc: "2.0",
					method: "tools/call",
					params: {
						arguments: { cities: ["shanghai"], days: 7 },
						name: "get_ai_events",
					},
				}),
				headers: {
					accept: "application/json, text/event-stream",
					"content-type": "application/json",
				},
				method: "POST",
			},
			{},
			{
				passThroughOnException() {
					throw new Error("Unexpected pass-through");
				},
				waitUntil() {
					// The test does not wait for the server to close.
				},
			} as unknown as ExecutionContext
		);
		const { result } = await response.json();
		expect(result.isError).toBeUndefined();
		expect(requested[0]?.searchParams.get("city")).toBe("上海");
		const text = result.content[0].text as string;
		expect(text).toContain("2 AI events from 2026-12-07 to 2026-12-13");
		expect(text).toContain("2 more can no longer be registered for");
		expect(text).toContain("2026-12-12 14:00–17:00 · 上海 · 闵行区 · ¥99");
		expect(text).toContain("registration not confirmed");
		expect(result.structuredContent.events).toHaveLength(2);
	});

	it("prints date-only events without a made-up time", () => {
		const text = formatAiEvents({
			events: [
				{
					...event({ id: "hackathon" }),
					endsAt: "2026-12-10T23:59+08:00",
					registrationOpen: true,
					startsAt: "2026-12-09T00:00+08:00",
					timeUnknown: true,
				} as never,
			],
			from: "2026-12-07",
			to: "2026-12-13",
		});
		expect(text).toContain("2026-12-09 to 2026-12-10 · 上海");
		expect(text).not.toContain("00:00");
	});
});

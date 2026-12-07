import { expect, test } from "bun:test";
import { Hono } from "hono";

import { matchesQuery } from "opentrends-mcp";
import { createMcpRoutes } from "../../routes/mcp";

const MCP_URL = "https://api.opentrends.io/mcp";

test("MCP tools read the API within the Worker instead of fetching their own domain", async () => {
	const app = new Hono();
	const requestedPaths: string[] = [];
	app.get("/api/trends/:topic/summary", (context) => {
		requestedPaths.push(new URL(context.req.url).pathname);
		return context.json({
			entries: [{ citations: [], n: 1, takeaway: "Test digest" }],
			lang: "en",
			markdown: "Test digest",
			topic: context.req.param("topic"),
			window: "today",
		});
	});
	app.get("/api/trends/:topic/sources/:sourceId", (context) => {
		requestedPaths.push(new URL(context.req.url).pathname);
		return context.json({
			items: [
				{
					id: "item-1",
					title: "AI test item",
					url: "https://example.com/item",
				},
			],
			sourceId: context.req.param("sourceId"),
			title: "Test source",
		});
	});
	app.get("/api/trends/:topic/sources/:sourceId/article", (context) => {
		requestedPaths.push(new URL(context.req.url).pathname);
		expect(context.req.query("itemId")).toBe("item-1");
		return context.json({
			itemId: "item-1",
			sourceId: context.req.param("sourceId"),
			status: "ok",
			text: "The extracted article body",
			textLimitChars: 12_000,
			title: "AI test item",
			url: "https://example.com/item",
		});
	});
	app.get("/api/trends/article", (context) => {
		requestedPaths.push(new URL(context.req.url).pathname);
		expect(context.req.query("sourceId")).toBe("source-1");
		return context.json({ itemId: "item-1", status: "ok", text: "Body" });
	});
	app.get("/api/trends/:topic", (context) => {
		requestedPaths.push(new URL(context.req.url).pathname);
		return context.json({
			id: context.req.param("topic"),
			sections: [
				{
					id: "section-1",
					sources: [
						{
							items: [
								{
									id: "item-1",
									publishedAt: Date.now() - 3_600_000,
									title: "AI test item",
									url: "https://example.com/item",
								},
								{
									id: "item-old",
									publishedAt: Date.now() - 40 * 86_400_000,
									title: "AI test item from last month",
									url: "https://example.com/old",
								},
							],
							sourceId: "source-1",
							status: "ok",
							title: "Test source",
						},
					],
					title: "Test section",
				},
			],
			title: "AI",
			updatedAt: Date.now(),
		});
	});
	app.get("/api/stories/top", (context) => {
		requestedPaths.push(
			`${new URL(context.req.url).pathname}?${new URL(context.req.url).searchParams}`
		);
		return context.json({
			stories: [
				{
					firstSeenAt: "2026-12-04T21:02:42.000Z",
					followUp: false,
					id: "event-1",
					outlets: [],
					primarySource: { name: "TechCrunch", url: "https://example.com/a" },
					rank: 1,
					score: 20.5,
					sourceCount: 2,
					summary: "One line.",
					title: "A story",
				},
			],
			total: 1,
			window: "36h",
			windowStart: "2026-12-03T16:00:00.000Z",
		});
	});
	app.route(
		"/mcp",
		createMcpRoutes((request) => app.fetch(request))
	);

	const originalFetch = globalThis.fetch;
	const backgroundTasks: Promise<unknown>[] = [];
	const executionCtx = {
		passThroughOnException() {
			throw new Error("Unexpected pass-through");
		},
		waitUntil(promise: Promise<unknown>) {
			backgroundTasks.push(promise);
		},
	} as ExecutionContext;
	globalThis.fetch = () =>
		Promise.reject(new Error("MCP attempted an external fetch"));
	try {
		for (const [name, args] of [
			["get_digest", { topic: "ai" }],
			["get_topic", { topic: "ai", itemsPerSource: 1 }],
			["get_source", { topic: "ai", sourceId: "source-1" }],
			["get_article", { topic: "ai", sourceId: "source-1", itemId: "item-1" }],
			["get_article", { sourceId: "source-1", itemId: "item-1" }],
			["search", { topic: "ai", query: "test" }],
			[
				"get_top_stories",
				{ topics: ["ai", "programming"], window: "24h", minSources: 2 },
			],
		] as const) {
			const response = await app.request(
				MCP_URL,
				{
					method: "POST",
					headers: {
						accept: "application/json, text/event-stream",
						"content-type": "application/json",
					},
					body: JSON.stringify({
						jsonrpc: "2.0",
						id: name,
						method: "tools/call",
						params: { name, arguments: args },
					}),
				},
				{},
				executionCtx
			);
			expect(response.status).toBe(200);
			const result = await response.json();
			expect(result.result.isError).not.toBe(true);
			expect(result.result.content[0].type).toBe("text");
			if (name === "get_top_stories") {
				expect(result.result.structuredContent.stories[0].id).toBe("event-1");
				expect(result.result.content[0].text).toContain(
					"1. A story (TechCrunch +1 more"
				);
				continue;
			}
			const data = JSON.parse(result.result.content[0].text);
			if (name === "get_topic") {
				// Last month's item is outside the default 7-day window.
				expect(
					data.sources[0].items.map((item: { itemId: string }) => item.itemId)
				).toEqual(["item-1"]);
				expect(data.sources[0].items[0].hotValue).toBeUndefined();
			}
			if (name === "get_article" && "topic" in args) {
				expect(data.text).toBe("The extracted article body");
			}
		}
	} finally {
		globalThis.fetch = originalFetch;
	}
	await Promise.all(backgroundTasks);

	expect(requestedPaths).toEqual([
		"/api/trends/ai/summary",
		"/api/trends/ai",
		"/api/trends/ai/sources/source-1",
		"/api/trends/ai/sources/source-1/article",
		"/api/trends/article",
		"/api/trends/ai",
		"/api/stories/top?lang=en&limit=10&minSources=2&window=24h&topics=ai%2Cprogramming",
	]);
});

async function mcpCall(method: string, params: Record<string, unknown> = {}) {
	const app = new Hono();
	app.route(
		"/mcp",
		createMcpRoutes((request) => app.fetch(request))
	);
	const background: Promise<unknown>[] = [];
	const response = await app.request(
		MCP_URL,
		{
			method: "POST",
			headers: {
				accept: "application/json, text/event-stream",
				"content-type": "application/json",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
		},
		{},
		{
			passThroughOnException() {
				throw new Error("Unexpected pass-through");
			},
			waitUntil(promise: Promise<unknown>) {
				background.push(promise);
			},
		} as ExecutionContext
	);
	const body = await response.json();
	await Promise.all(background);
	return body;
}

test("the MCP server tells agents which tool to use first", async () => {
	const init = await mcpCall("initialize", {
		protocolVersion: "2025-06-18",
		capabilities: {},
		clientInfo: { name: "test", version: "1" },
	});
	expect(init.result.instructions).toContain("get_top_stories first");
	expect(init.result.instructions).toContain("36h (default)");
});

test("tool schemas carry enums, defaults and read-only hints", async () => {
	const { result } = await mcpCall("tools/list");
	const tools = new Map<string, Record<string, any>>(
		result.tools.map((tool: Record<string, any>) => [tool.name, tool])
	);
	expect([...tools.keys()].sort()).toEqual([
		"get_ai_events",
		"get_article",
		"get_digest",
		"get_source",
		"get_top_stories",
		"get_topic",
		"list_sources",
		"search",
	]);
	for (const tool of tools.values()) {
		expect(tool.annotations?.readOnlyHint).toBe(true);
	}
	const top = tools.get("get_top_stories");
	expect(top?.description).toContain("Use this first");
	const properties = top?.inputSchema.properties;
	expect(properties.window.enum).toEqual([
		"6h",
		"12h",
		"24h",
		"36h",
		"48h",
		"72h",
		"7d",
	]);
	expect(properties.window.default).toBe("36h");
	expect(properties.limit).toMatchObject({ default: 10, maximum: 50 });
	expect(properties.minSources.default).toBe(1);
	expect(properties.topics.items.enum).toContain("programming");
	expect(properties.lang.enum).toContain("zh-Hant");
	const topic = tools.get("get_topic")?.inputSchema.properties;
	expect(topic.itemsPerSource.default).toBe(3);
	expect(topic.maxAgeDays.default).toBe(7);
	expect(tools.get("get_topic")?.description).toContain("Not a ranking");
	expect(tools.get("get_article")?.inputSchema.required).toEqual([
		"itemId",
		"sourceId",
	]);
	const search = tools.get("search")?.inputSchema.properties;
	expect(search.match.enum).toEqual(["substring", "word"]);
	expect(search.sourceIds.type).toBe("array");
});

test("an invalid enum is an error that lists the valid values", async () => {
	const { result } = await mcpCall("tools/call", {
		name: "get_top_stories",
		arguments: { window: "yesterday" },
	});
	expect(result.isError).toBe(true);
	expect(result.content[0].text).toContain("36h");
});

test("search matches whole words and OR terms on the current feed", () => {
	expect(matchesQuery("SSH agent forwarding", "agent", "word")).toBe(true);
	expect(matchesQuery("New coding agents ship", "agent", "word")).toBe(false);
	expect(matchesQuery("New coding agents ship", "agent", "substring")).toBe(
		true
	);
	expect(matchesQuery("Claude Code v2", "OpenAI OR claude", "word")).toBe(true);
	expect(matchesQuery("智能体平台发布", "智能体", "word")).toBe(true);
});

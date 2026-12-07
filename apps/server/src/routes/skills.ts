import { Hono } from "hono";

export const OPENTRENDS_SKILL_MANIFEST = {
	name: "opentrends",
	version: "2026.12.07.2",
	updatedAt: "2026-12-07T08:00:00Z",
	baseUrl: "https://api.opentrends.io",
	installUrl: "https://opentrends.io/agents",
	skillUrl: "https://opentrends.io/skills/opentrends/SKILL.md",
	llmsTxtUrl: "https://opentrends.io/llms.txt",
	topics: [
		"featured",
		"ai",
		"programming",
		"hardware",
		"biotech",
		"embodied",
		"cn",
	],
	endpoints: {
		topStories: "/api/stories/top",
		aiEvents: "/api/ai-events",
		companies: "/api/companies",
		company: "/api/companies/:company",
		search: "/api/trends/search",
		articleById: "/api/trends/article",
		article: "/api/trends/:topic/sources/:sourceId/article",
		topic: "/api/trends/:topic",
		source: "/api/trends/:topic/sources/:sourceId",
		summary: "/api/trends/:topic/summary",
		events: "/api/trends/:topic/events",
		topics: "/api/topics",
		sources: "/api/sources",
		itemsFeed: "/api/trends/:topic/feed.xml",
		digestFeed: "/api/trends/:topic/summary.xml",
	},
	mcp: {
		url: "https://api.opentrends.io/mcp",
		transport: "streamable-http",
		tools: [
			"get_top_stories",
			"get_digest",
			"search",
			"get_article",
			"get_topic",
			"get_source",
			"list_sources",
			"get_ai_events",
		],
	},
	start:
		"For a daily briefing call GET /api/stories/top?topics=ai,programming&window=24h&limit=10 and keep its order.",
	errors: {
		invalidParameter:
			'HTTP 400 {"error":"invalid_parameter","parameter","value","allowed","message"}; invalid values never fall back to defaults',
		notFound: "HTTP 404 topic_not_found | source_not_found | article_not_found",
		unavailable: "HTTP 503 with Retry-After",
	},
	query: {
		topStories: {
			parameters: [
				"topics",
				"window",
				"lang",
				"limit",
				"minSources",
				"firstHand",
				"company",
			],
			topics: "comma list of topic ids; default all",
			window: ["6h", "12h", "24h", "36h", "48h", "72h", "7d"],
			defaults: { window: "36h", lang: "en", limit: 10, minSources: 1 },
			limit: "1..50",
			minSources: "1..10",
			firstHand:
				"true = only stories that a company or lab's own channel reported; default false",
			company:
				"openai | anthropic | nvidia | google | meta | xai | deepseek | apple: only stories that name the company or its main products; use window=7d for its week",
			ranking:
				"Published in the response's ranking field: publishers reporting inside the window, weighted by freshness (half-life 24 h), plus a first-party bonus; stories first reported before the window are halved, stories only one publisher reported are halved (lists, how-tos and reviews do not count as reporting it), and such stories whose headline is a how-to, explainer, list or review come last",
			coverage:
				"Clustered from news outlets and the official channels of companies and labs (primarySource.firstHand marks a story led by one); Hacker News and other communities are not clustered, use search with sourceIds",
		},
		aiEvents: {
			parameters: ["city", "from", "days", "includeClosed"],
			city: "上海 北京 深圳 杭州 广州 成都 线上, or shanghai beijing shenzhen hangzhou guangzhou chengdu online; repeat or comma list; default all",
			from: "YYYY-MM-DD in China time; default today",
			days: "1..60; default 7",
			includeClosed:
				"true = also events whose registration is full, closed, cancelled or past its deadline; default false",
			coverage:
				"Offline and online AI events in China (not news) from aievents.yytyyf.com; titles in Chinese; confirm on the organiser's page (sources)",
		},
		company: {
			parameters: ["lang"],
			companies: [
				"openai",
				"anthropic",
				"nvidia",
				"google",
				"meta",
				"xai",
				"deepseek",
				"apple",
			],
			coverage:
				"One company's week: ranked stories that name it (as topStories with company and window=7d), the latest press headlines about it from every source (original titles), community discussions, and its own posts of the last 30 days",
		},
		events: {
			sort: ["score", "time"],
			defaultSort: "score",
			pagination: "offset counts listed events; repeat with nextOffset",
		},
		search: {
			parameters: [
				"query",
				"topic",
				"sourceIds",
				"match",
				"since",
				"until",
				"limit",
				"cursor",
			],
			query: "Up to five terms joined by ' OR '",
			match: ["substring", "word"],
			sourceIds: "comma list, max 30; see /api/topics",
			dateRange:
				"ISO timestamps with timezone or UTC dates; since inclusive, until exclusive; max 31 days",
			coverage:
				"Retained original titles/descriptions; publication date, falling back to labeled fetch date",
			pagination: "Repeat with nextCursor and the same query/topic",
		},
		article: {
			parameters: ["sourceId", "itemId", "cursor"],
			pagination:
				"12,000 UTF-16 units per page; repeat with nextCursor while hasMore; HTTP 409 means restart",
			extractionLimit:
				"200,000 UTF-16 units and 3 MiB HTML; contentTruncated reports extraction limits",
		},
		lang: ["zh", "en", "zh-Hant", "ru", "fr-FR", "es-ES", "de-DE", "pt-BR"],
		items: "preview | 1..defaultMax",
		translations: ["background"],
		summary: {
			format: ["json", "markdown"],
			window: ["today", "week", "month"],
			pending: "HTTP 202 while generating; retry after Retry-After seconds",
		},
	},
} as const;

const SKILL_MANIFEST_CACHE_CONTROL =
	"public, max-age=600, s-maxage=1800, stale-while-revalidate=3600";

export const skillsRoutes = new Hono().get("/opentrends", (c) => {
	const response = c.json(OPENTRENDS_SKILL_MANIFEST);
	response.headers.set("Cache-Control", SKILL_MANIFEST_CACHE_CONTROL);
	return response;
});

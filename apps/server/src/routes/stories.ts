import { type Context, Hono } from "hono";

import { COMPANY_IDS } from "../trends/config/companies";
import { topicPresets } from "../trends/config/topics";
import {
	dailyRankingCacheControl,
	getBriefingStories,
	isDailyRanking,
} from "../trends/services/daily-ranking";
import { EventEmbeddingNotConfiguredError } from "../trends/services/event-embedding";
import { AUDIENCE_IDS } from "../trends/services/investor-lens";
import {
	DEFAULT_STORY_LIMIT,
	DEFAULT_STORY_WINDOW,
	MAX_STORY_LIMIT,
	MAX_STORY_MIN_SOURCES,
	STORY_WINDOWS,
} from "../trends/services/top-stories-rank";
import { TrendsSnapshotsUnavailableError } from "../trends/services/trends-snapshots-unavailable";
import {
	InvalidParameterError,
	invalidParameterResponse,
	parseEnumParam,
	parseIntegerParam,
	parseLangParam,
	parseListParam,
	parseOptionalEnumParam,
} from "./query-params";

// GET /api/stories/top: the briefing endpoint for agents and bots. Not to be
// confused with /api/briefings, which manages e-mail subscriptions.

export const STORY_TOPICS = Object.keys(topicPresets);
const TOP_STORIES_CACHE_CONTROL =
	"public, max-age=300, s-maxage=300, stale-while-revalidate=600";

export function parseTopStoriesQuery(query: Record<string, string>) {
	const known = new Set([
		"audience",
		"topics",
		"window",
		"lang",
		"limit",
		"minSources",
		"firstHand",
		"company",
	]);
	// "_" cache-busters pass; anything else unknown is probably a typo such
	// as topic= for topics=, which would otherwise be silently ignored.
	const unknown = Object.keys(query).filter(
		(key) => !(known.has(key) || key.startsWith("_"))
	);
	if (unknown.length > 0) {
		throw new InvalidParameterError(
			unknown[0] ?? "",
			query[unknown[0] ?? ""] ?? "",
			`Unknown parameter ${unknown.join(", ")}. Use audience, topics, window, lang, limit, minSources, firstHand and company.`
		);
	}
	// An audience list ranks every topic for one readership; it takes no
	// topics.
	const audience = parseOptionalEnumParam(
		"audience",
		query.audience,
		AUDIENCE_IDS
	);
	if (audience && query.topics) {
		throw new InvalidParameterError(
			"topics",
			query.topics,
			`audience=${audience} already reads every topic; leave topics out.`
		);
	}
	return {
		audience,
		topics: parseListParam("topics", query.topics, STORY_TOPICS),
		window: parseEnumParam(
			"window",
			query.window,
			STORY_WINDOWS,
			DEFAULT_STORY_WINDOW
		),
		lang: parseLangParam(query.lang),
		limit:
			parseIntegerParam("limit", query.limit, {
				min: 1,
				max: MAX_STORY_LIMIT,
			}) ?? DEFAULT_STORY_LIMIT,
		minSources:
			parseIntegerParam("minSources", query.minSources, {
				min: 1,
				max: MAX_STORY_MIN_SOURCES,
			}) ?? 1,
		// true: only stories that a company or lab's own channel reported.
		firstHand:
			parseOptionalEnumParam("firstHand", query.firstHand, [
				"true",
				"false",
			]) === "true",
		// Only stories that name this company or its main products.
		company: parseOptionalEnumParam("company", query.company, COMPANY_IDS),
	};
}

type TopStoriesQuery = ReturnType<typeof parseTopStoriesQuery>;

// One cache entry per meaning, whatever order or spelling the query used.
function canonicalCacheKey(c: Context, query: TopStoriesQuery): Request {
	const url = new URL(c.req.url);
	const search = new URLSearchParams({
		company: query.company ?? "",
		audience: query.audience ?? "",
		firstHand: String(query.firstHand),
		lang: query.lang,
		limit: String(query.limit),
		minSources: String(query.minSources),
		topics: [...query.topics].sort().join(","),
		window: query.window,
	});
	return new Request(`${url.origin}${url.pathname}?${search}`, {
		method: "GET",
	});
}

function edgeCache(): Cache | undefined {
	return (globalThis as { caches?: { default?: Cache } }).caches?.default;
}

export const storiesRoutes = new Hono().get("/top", async (c) => {
	let query: TopStoriesQuery;
	try {
		query = parseTopStoriesQuery(c.req.query());
	} catch (error) {
		if (error instanceof InvalidParameterError) {
			return invalidParameterResponse(c, error);
		}
		throw error;
	}
	const dailyRanking = isDailyRanking(query);
	const now = Date.now();
	const cache = dailyRanking ? undefined : edgeCache();
	const key = canonicalCacheKey(c, query);
	const cached = await cache?.match(key);
	if (cached) {
		const response = new Response(cached.body, cached);
		response.headers.set("X-Edge-Cache", "hit");
		return response;
	}
	try {
		const response = c.json(await getBriefingStories({ ...query, now }), 200, {
			"Cache-Control": dailyRanking
				? dailyRankingCacheControl(now)
				: TOP_STORIES_CACHE_CONTROL,
		});
		if (cache) {
			const stored = cache.put(key, response.clone());
			try {
				c.executionCtx.waitUntil(stored);
			} catch {
				await stored;
			}
		}
		return response;
	} catch (error) {
		if (error instanceof TrendsSnapshotsUnavailableError) {
			return c.json({ error: "snapshots_unavailable" }, 503, {
				"Retry-After": "1",
			});
		}
		if (error instanceof EventEmbeddingNotConfiguredError) {
			return c.json({ error: "embedding_not_configured" }, 503);
		}
		throw error;
	}
});

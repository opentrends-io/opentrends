import { Hono } from "hono";

import { COMPANIES, getCompany } from "../trends/config/companies";
import { getCompanyNews } from "../trends/services/company-news";
import { EventEmbeddingNotConfiguredError } from "../trends/services/event-embedding";
import { TrendsSnapshotsUnavailableError } from "../trends/services/trends-snapshots-unavailable";
import {
	InvalidParameterError,
	invalidParameterResponse,
	parseLangParam,
} from "./query-params";

// GET /api/companies: the companies with a news page.
// GET /api/companies/:id: that company's news (see services/company-news.ts).

const CACHE_CONTROL =
	"public, max-age=300, s-maxage=300, stale-while-revalidate=600";

function edgeCache(): Cache | undefined {
	return (globalThis as { caches?: { default?: Cache } }).caches?.default;
}

function parseCompanyQuery(query: Record<string, string>) {
	const unknown = Object.keys(query).filter(
		(key) => !(key === "lang" || key.startsWith("_"))
	);
	if (unknown.length > 0) {
		throw new InvalidParameterError(
			unknown[0] ?? "",
			query[unknown[0] ?? ""] ?? "",
			`Unknown parameter ${unknown.join(", ")}. Use lang.`
		);
	}
	return { lang: parseLangParam(query.lang) };
}

export const companiesRoutes = new Hono()
	.get("/", (c) =>
		c.json(
			{
				companies: COMPANIES.map((company) => ({
					id: company.id,
					name: company.name,
					nameZh: company.nameZh,
					nameZhHant: company.nameZhHant,
					homeUrl: company.homeUrl,
					url: `https://opentrends.io/companies/${company.id}`,
				})),
			},
			200,
			{ "Cache-Control": CACHE_CONTROL }
		)
	)
	.get("/:id", async (c) => {
		const company = getCompany(c.req.param("id"));
		if (!company) {
			return c.json(
				{
					error: "not_found",
					message: `Unknown company. Use one of: ${COMPANIES.map((entry) => entry.id).join(", ")}.`,
				},
				404
			);
		}
		let query: ReturnType<typeof parseCompanyQuery>;
		try {
			query = parseCompanyQuery(c.req.query());
		} catch (error) {
			if (error instanceof InvalidParameterError) {
				return invalidParameterResponse(c, error);
			}
			throw error;
		}
		// One edge-cache entry per company and language: building the page
		// reads a week of stories and items, which takes seconds.
		const url = new URL(c.req.url);
		const key = new Request(
			`${url.origin}/api/companies/${company.id}?lang=${query.lang}`,
			{ method: "GET" }
		);
		const cache = edgeCache();
		const cached = await cache?.match(key);
		if (cached) {
			const response = new Response(cached.body, cached);
			response.headers.set("X-Edge-Cache", "hit");
			return response;
		}
		try {
			const response = c.json(await getCompanyNews(company, query.lang), 200, {
				"Cache-Control": CACHE_CONTROL,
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

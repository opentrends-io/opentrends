/* biome-ignore lint/style/useFilenamingConvention: TanStack file-route naming escapes the dot in sitemap.xml. */

import { createFileRoute } from "@tanstack/react-router";

import { readApiJsonForSsr } from "@/components/trends/load-trends-ssr";
import {
	buildMainSitemapXml,
	SITEMAP_TOPICS,
	sitemapSourcesFromApi,
} from "@/lib/main-sitemap";
import { SITE_URL } from "@/lib/seo";

// The main sitemap, built per request from the API's source list so every
// source page is listed and each URL's lastmod is the time its data last
// changed. If the API cannot answer, the last sitemap this edge served is
// sent again; with no copy at all the answer is a 503 so a crawler retries,
// never a partial list that would read as "these pages are gone".

const LAST_GOOD_PATH = "/sitemap.xml?last-good=1";
const LAST_GOOD_SECONDS = 30 * 24 * 60 * 60;
const SOURCES_TIMEOUT_MS = 5000;

function edgeCache(): Cache | undefined {
	return (globalThis as { caches?: { default?: Cache } }).caches?.default;
}

function sitemapHeaders(source: string): Headers {
	return new Headers({
		"cache-control": "public, max-age=1800, s-maxage=3600",
		"content-type": "application/xml; charset=utf-8",
		"x-sitemap-source": source,
	});
}

async function rememberLastGood(origin: string, xml: string): Promise<void> {
	const cache = edgeCache();
	if (!cache) {
		return;
	}
	await cache
		.put(
			new Request(new URL(LAST_GOOD_PATH, origin)),
			new Response(xml, {
				headers: {
					"cache-control": `public, max-age=${LAST_GOOD_SECONDS}`,
					"content-type": "application/xml; charset=utf-8",
				},
			})
		)
		.catch(() => undefined);
}

async function readLastGood(origin: string): Promise<string | null> {
	const cache = edgeCache();
	if (!cache) {
		return null;
	}
	const hit = await cache
		.match(new Request(new URL(LAST_GOOD_PATH, origin)))
		.catch(() => undefined);
	return hit ? hit.text() : null;
}

async function mainSitemap(request: Request): Promise<Response> {
	const origin = new URL(request.url).origin;
	const result = await readApiJsonForSsr<unknown>(
		"/api/sources",
		SOURCES_TIMEOUT_MS
	);
	const sources =
		result.status === 200 ? sitemapSourcesFromApi(result.data) : null;
	if (sources) {
		const xml = buildMainSitemapXml({
			siteUrl: SITE_URL,
			sources,
			topics: SITEMAP_TOPICS,
		});
		await rememberLastGood(origin, xml);
		return new Response(xml, { headers: sitemapHeaders("api") });
	}
	const lastGood = await readLastGood(origin);
	if (lastGood) {
		return new Response(lastGood, { headers: sitemapHeaders("last-good") });
	}
	return new Response("Sitemap temporarily unavailable.\n", {
		headers: {
			"cache-control": "no-store",
			"content-type": "text/plain; charset=utf-8",
			"retry-after": "3600",
		},
		status: 503,
	});
}

export const Route = createFileRoute("/sitemap.xml")({
	server: {
		handlers: {
			GET: ({ request }) => mainSitemap(request),
			HEAD: () =>
				new Response(null, { headers: sitemapHeaders("head"), status: 200 }),
		},
	},
});

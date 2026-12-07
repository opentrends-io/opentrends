import { describe, expect, it } from "bun:test";

import {
	buildMainSitemapXml,
	SITEMAP_TOPICS,
	sitemapSourcesFromApi,
} from "./main-sitemap";

const SITE = "https://opentrends.io";

function locs(xml: string): string[] {
	return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1] ?? "");
}

function urlBlock(xml: string, loc: string): string {
	const start = xml.indexOf(`<loc>${loc}</loc>`);
	return xml.slice(start, xml.indexOf("</url>", start));
}

describe("main sitemap", () => {
	const xml = buildMainSitemapXml({
		siteUrl: SITE,
		sources: [
			{
				id: "the-verge-ai",
				lastmod: Date.UTC(2026, 11, 4, 10),
				topics: ["ai"],
			},
			{ id: "macrumors", lastmod: Date.UTC(2026, 11, 5, 3), topics: [] },
			{ id: "github-trending", topics: ["programming"] },
		],
		topics: ["ai", "programming"],
	});

	it("lists each page in the indexed locales only", () => {
		const all = locs(xml);
		expect(all).toContain(`${SITE}/`);
		expect(all).toContain(`${SITE}/zh`);
		expect(all).toContain(`${SITE}/zh-Hant/trends/ai`);
		expect(all).toContain(`${SITE}/trends/ai/archive`);
		expect(all.some((url) => url.includes("/de-DE"))).toBe(false);
		expect(all.some((url) => url.includes("/pt-BR"))).toBe(false);
		// home, sources, agents, companies, 8 companies, 2 topics, 2 archives,
		// 3 sources = 19 × 3.
		expect(all).toHaveLength(57);
	});

	it("lists every source, including ones no topic carries", () => {
		expect(locs(xml)).toContain(`${SITE}/sources/macrumors`);
	});

	it("dates a URL by its data, and leaves undated what has no data", () => {
		expect(urlBlock(xml, `${SITE}/sources/the-verge-ai`)).toContain(
			"<lastmod>2026-12-04T10:00:00Z</lastmod>"
		);
		expect(urlBlock(xml, `${SITE}/trends/ai`)).toContain(
			"<lastmod>2026-12-04T10:00:00Z</lastmod>"
		);
		// The newest source dates the home and directory pages.
		expect(urlBlock(xml, `${SITE}/sources`)).toContain(
			"<lastmod>2026-12-05T03:00:00Z</lastmod>"
		);
		expect(urlBlock(xml, `${SITE}/sources/github-trending`)).not.toContain(
			"<lastmod>"
		);
		expect(urlBlock(xml, `${SITE}/trends/programming`)).not.toContain(
			"<lastmod>"
		);
		expect(urlBlock(xml, `${SITE}/agents`)).not.toContain("<lastmod>");
	});

	it("names the indexed editions and x-default as alternates", () => {
		const block = urlBlock(xml, `${SITE}/zh/trends/ai`);
		const hreflangs = [...block.matchAll(/hreflang="([^"]+)"/g)].map(
			(m) => m[1]
		);
		expect(hreflangs).toEqual(["en", "zh", "zh-Hant", "x-default"]);
	});

	it("covers every public topic", () => {
		expect(SITEMAP_TOPICS).toEqual([
			"featured",
			"ai",
			"embodied",
			"hardware",
			"biotech",
			"programming",
			"cn",
		]);
	});
});

describe("sitemap sources from the API", () => {
	it("keeps id, fetch time and topics", () => {
		expect(
			sitemapSourcesFromApi({
				sources: [
					{ sourceId: "a", fetchedAt: 5, topics: ["ai", 3] },
					{ sourceId: 7 },
					{ sourceId: "b" },
				],
			})
		).toEqual([
			{ id: "a", lastmod: 5, topics: ["ai"] },
			{ id: "b", lastmod: undefined, topics: [] },
		]);
	});

	it("refuses an empty or malformed answer", () => {
		expect(sitemapSourcesFromApi(null)).toBeNull();
		expect(sitemapSourcesFromApi({ sources: [] })).toBeNull();
		expect(sitemapSourcesFromApi({ sources: [{ id: "x" }] })).toBeNull();
	});
});

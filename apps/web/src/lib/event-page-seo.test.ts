import { describe, expect, it } from "bun:test";

import {
	eventPageArticle,
	eventPageEdition,
	indexableEditions,
	noindexFollow,
} from "./event-page-seo";

describe("story page editions", () => {
	it("indexes English always and Chinese only when it passed the gate", () => {
		expect(indexableEditions(["en"])).toEqual(["en"]);
		expect(indexableEditions(["en", "zh"])).toEqual(["en", "zh"]);
		// Pages published before the gate passed both editions.
		expect(indexableEditions(undefined)).toEqual(["en", "zh"]);
	});

	it("shows English, unindexed, in locales without their own edition", () => {
		expect(eventPageEdition("en", ["en"])).toEqual({
			edition: "en",
			indexable: true,
		});
		expect(eventPageEdition("zh", ["en", "zh"])).toEqual({
			edition: "zh",
			indexable: true,
		});
		expect(eventPageEdition("zh", ["en"])).toEqual({
			edition: "en",
			indexable: false,
		});
		expect(eventPageEdition("de-DE", ["en", "zh"])).toEqual({
			edition: "en",
			indexable: false,
		});
		expect(eventPageEdition("zh-Hant", ["en", "zh"])).toEqual({
			edition: "en",
			indexable: false,
		});
	});

	it("keeps an unindexed page's links followed", () => {
		const head = noindexFollow({
			meta: [{ title: "t" }, { content: "noindex, nofollow", name: "robots" }],
		});
		expect(head.meta[1]).toEqual({
			content: "noindex, follow",
			name: "robots",
		});
		const indexed = noindexFollow({
			meta: [{ content: "index, follow", name: "robots" }],
		});
		expect(indexed.meta[0]?.content).toBe("index, follow");
	});
});

describe("story page structured data", () => {
	const script = eventPageArticle({
		dateModified: "2026-12-05T04:00:00.000Z",
		datePublished: "2026-12-05T03:00:00.000Z",
		description: "OpenAI now measures itself by revenue </script>",
		headline: "OpenAI revenue: a new north star",
		inLanguage: "en",
		sources: [
			{
				publishedAt: "2026-12-04T11:23:35.000Z",
				publisher: "the-decoder",
				publisherName: "The Decoder",
				sourceId: "the-decoder",
				title: "OpenAI falls nearly 20 percent short",
				url: "https://the-decoder.com/a",
			},
			{
				publisher: "techcrunch",
				publisherName: "TechCrunch",
				sourceId: "techcrunch",
				title: "OpenAI's annualized revenue",
				url: "https://techcrunch.com/b",
			},
		],
		topics: ["AI"],
		url: "https://opentrends.io/events/openai-revenue",
	});
	const data = JSON.parse(script.children) as Record<string, unknown>;

	it("is an Article by OpenTrends based on the outlets' reports", () => {
		expect(data["@type"]).toBe("Article");
		expect(data.author).toEqual({
			"@type": "Organization",
			name: "OpenTrends",
			url: "https://opentrends.io",
		});
		expect(data.isBasedOn).toEqual([
			"https://the-decoder.com/a",
			"https://techcrunch.com/b",
		]);
		expect(data.citation).toEqual([
			{
				"@type": "NewsArticle",
				datePublished: "2026-12-04T11:23:35.000Z",
				headline: "OpenAI falls nearly 20 percent short",
				publisher: { "@type": "Organization", name: "The Decoder" },
				url: "https://the-decoder.com/a",
			},
			{
				"@type": "NewsArticle",
				headline: "OpenAI's annualized revenue",
				publisher: { "@type": "Organization", name: "TechCrunch" },
				url: "https://techcrunch.com/b",
			},
		]);
		expect(data.mainEntityOfPage).toBe(
			"https://opentrends.io/events/openai-revenue"
		);
	});

	it("cannot close its script tag", () => {
		expect(script.children).not.toContain("<");
	});
});

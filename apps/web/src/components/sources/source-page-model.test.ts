import { describe, expect, it } from "bun:test";

import {
	buildSourceText,
	buildSourceView,
	effectiveRole,
	relatedSources,
	type SourceDetailInput,
	sourceLanguageCode,
	sourceStructuredData,
} from "./source-page-model";

const PUBLISHED_RE = /^2026-12-04T/;
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);

function post(daysAgo: number, title = `Post ${daysAgo}`) {
	return {
		publishedAt: NOW - daysAgo * DAY,
		title,
		url: `https://example.com/${title.replaceAll(" ", "-")}`,
	};
}

function detail(name: string, overrides: Partial<SourceDetailInput> = {}) {
	return {
		card: null,
		name,
		provider: "rss",
		refresh: "rss",
		sourceId: "openai-news",
		topics: [{ id: "ai", title: "AI" }],
		...overrides,
	} satisfies SourceDetailInput;
}

describe("buildSourceView", () => {
	it("shows the last 30 days newest first, grouped by day", () => {
		const view = buildSourceView(
			{
				items: [
					post(1, "a"),
					post(1, "b"),
					post(2),
					post(3),
					post(4),
					post(40),
				],
				status: "ok",
				updatedAt: NOW - 1000,
			},
			NOW
		);
		expect(view.mode).toBe("fresh");
		expect(view.shown).toHaveLength(5);
		expect(view.groups[0]?.items).toHaveLength(2);
		expect(view.newestDate).toBe("2026-12-04");
		expect(view.checkStale).toBe(false);
	});

	it("says a quiet source is quiet and keeps its last posts with dates", () => {
		const view = buildSourceView(
			{
				items: [post(100), post(120), post(150)],
				status: "ok",
				updatedAt: NOW - 1000,
			},
			NOW
		);
		expect(view.mode).toBe("quiet");
		expect(view.shown).toHaveLength(3);
		expect(view.daysSinceNewest).toBe(100);
		const text = buildSourceText({
			detail: detail("Old Blog"),
			locale: "en",
			role: "press",
			topicLabels: ["AI"],
			view,
		});
		expect(text.description).toContain("has not posted since");
		expect(text.statusLine).toContain("quiet");
	});

	it("lists a source without dates in the order it gives", () => {
		const view = buildSourceView(
			{
				items: [
					{ title: "one", url: "https://e.com/1" },
					{ title: "two", url: "https://e.com/2" },
				],
				updatedAt: NOW,
			},
			NOW
		);
		expect(view.mode).toBe("undated");
		expect(view.shown.map((item) => item.title)).toEqual(["one", "two"]);
		expect(view.newestDate).toBeNull();
	});

	it("keeps a ranking in rank order", () => {
		const view = buildSourceView(
			{
				items: [
					{ rank: 2, title: "b", url: "https://e.com/b" },
					{ rank: 1, title: "a", url: "https://e.com/a" },
				],
				kind: "ranking",
				updatedAt: NOW,
			},
			NOW
		);
		expect(view.mode).toBe("ranking");
		expect(view.shown[0]?.title).toBe("a");
	});

	it("handles an empty or missing card", () => {
		expect(buildSourceView(null, NOW).mode).toBe("empty");
		expect(buildSourceView(null, NOW).checkStale).toBe(true);
		expect(buildSourceView({ items: [] }, NOW).mode).toBe("empty");
	});

	it("notes when our own check is old", () => {
		const view = buildSourceView(
			{ items: [post(1)], status: "ok", updatedAt: NOW - 5 * DAY },
			NOW
		);
		expect(view.checkStale).toBe(true);
	});
});

describe("buildSourceText", () => {
	const view = buildSourceView(
		{ items: [1, 2, 3, 4, 5, 6].map((n) => post(n)), updatedAt: NOW },
		NOW
	);

	it("builds a search-shaped title that fits with the site name", () => {
		const text = buildSourceText({
			detail: detail("OpenAI News"),
			locale: "en",
			role: "official",
			topicLabels: ["AI"],
			view,
		});
		expect(text.title).toBe("OpenAI News: latest posts and updates");
		expect(text.title.length + " · OpenTrends".length).toBeLessThanOrEqual(60);
		const other = buildSourceText({
			detail: detail("Anthropic Research"),
			locale: "en",
			role: "official",
			topicLabels: ["AI"],
			view,
		});
		expect(other.h1).toBe("Anthropic Research news: latest posts and updates");
		expect(other.title.length + " · OpenTrends".length).toBeLessThanOrEqual(60);
	});

	it("keeps the description within the limit and names the source", () => {
		const text = buildSourceText({
			detail: detail("Some Very Long Source Name For Testing Purposes Here"),
			locale: "en",
			role: "official",
			topicLabels: ["AI", "Featured", "Programming"],
			view,
		});
		expect(text.description.length).toBeLessThanOrEqual(160);
		expect(text.description).toContain("Some Very Long Source Name");
	});

	it("uses the hand-written sentence for well-known sources, per locale", () => {
		const en = buildSourceText({
			detail: detail("OpenAI News"),
			locale: "en",
			role: "official",
			topicLabels: ["AI"],
			view,
		});
		const zh = buildSourceText({
			detail: detail("OpenAI News"),
			locale: "zh",
			role: "official",
			topicLabels: ["AI"],
			view,
		});
		expect(en.intro).toContain("OpenAI's own newsroom");
		expect(zh.intro).toContain("OpenAI 官方新闻页");
		expect(zh.description.length).toBeLessThanOrEqual(80);
	});
});

describe("relatedSources", () => {
	const directory = [
		{ name: "A", role: "official", sourceId: "openai-news", topics: ["ai"] },
		{
			name: "B",
			role: "official",
			sourceId: "openai-research",
			topics: ["ai"],
		},
		{ name: "C", role: "official", sourceId: "xai-news", topics: ["ai"] },
		{ name: "D", role: "press", sourceId: "the-decoder", topics: ["ai"] },
		{ name: "E", role: "official", sourceId: "adafruit", topics: ["hardware"] },
	];

	it("puts the same company first and skips other roles and topics", () => {
		const related = relatedSources(
			{ role: "official", sourceId: "openai-news", topics: ["ai"] },
			directory
		);
		expect(related.map((entry) => entry.sourceId)).toEqual([
			"openai-research",
			"xai-news",
		]);
	});
});

describe("helpers", () => {
	it("tells Chinese sources from English ones", () => {
		expect(sourceLanguageCode("IT之家", [])).toBe("zh");
		expect(sourceLanguageCode("Zhihu Hot", ["cn"])).toBe("zh");
		expect(sourceLanguageCode("OpenAI News", ["ai"])).toBe("en");
	});

	it("files a platform ranking under hot", () => {
		expect(effectiveRole("press", "ranking")).toBe("hot");
		expect(effectiveRole("official", "feed")).toBe("official");
	});
});

describe("sourceStructuredData", () => {
	it("emits parseable CollectionPage and BreadcrumbList with dated items", () => {
		const view = buildSourceView(
			{ items: [post(1, "x </script> y"), post(2)], updatedAt: NOW },
			NOW
		);
		const scripts = sourceStructuredData({
			description: "d",
			h1: "h",
			locale: "zh",
			sourceId: "openai-news",
			sourceName: "OpenAI News",
			view,
		});
		expect(scripts).toHaveLength(2);
		for (const script of scripts) {
			expect(script.children).not.toContain("</script>");
		}
		const page = JSON.parse(scripts[0]?.children ?? "{}");
		expect(page["@type"]).toBe("CollectionPage");
		expect(page.mainEntity.itemListElement[0].datePublished).toMatch(
			PUBLISHED_RE
		);
		expect(JSON.parse(scripts[1]?.children ?? "{}")["@type"]).toBe(
			"BreadcrumbList"
		);
	});
});

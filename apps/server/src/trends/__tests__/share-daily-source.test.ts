import { describe, expect, test } from "bun:test";
import {
	dailyRankingCacheControl,
	inLanguage,
	isDailyRanking,
} from "../services/daily-ranking";

import { toDailyShareStory } from "../services/share-daily-source";
import type { TopStory } from "../services/top-stories";

function story(overrides: Partial<TopStory> = {}): TopStory {
	return {
		detailUrl: "https://api.opentrends.io/api/events/e1",
		firstSeenAt: "2026-12-05T01:00:00.000Z",
		followUp: false,
		id: "e1",
		language: "en",
		lastSeenAt: "2026-12-05T03:00:00.000Z",
		originalTitle: "Example Labs ships a new model 🚀",
		outlets: [
			{
				name: "Example Labs · News",
				publishedAt: "2026-12-05T01:00:00.000Z",
				sourceId: "example-labs",
				url: "https://example.com/post",
			},
			{
				name: "TechCrunch · AI",
				publishedAt: "2026-12-05T02:00:00.000Z",
				sourceId: "techcrunch-ai",
				url: "https://techcrunch.com/a",
			},
			{
				name: "TechCrunch",
				publishedAt: "2026-12-05T03:00:00.000Z",
				sourceId: "techcrunch",
				url: "https://techcrunch.com/b",
			},
		],
		primarySource: {
			firstHand: true,
			name: "Example Labs · News",
			publishedAt: "2026-12-05T01:00:00.000Z",
			sourceId: "example-labs",
			url: "https://example.com/post",
		},
		rank: 1,
		related: [],
		score: 42,
		sourceCount: 2,
		storyUrl: null,
		summary: null,
		summaryEn: null,
		summaryZh: null,
		title: "Example Labs ships a new model 🚀",
		titleEn: null,
		titleLang: "en",
		titleZh: null,
		topics: ["ai"],
		...overrides,
	};
}

describe("daily share list from top stories", () => {
	test("keeps the first-hand source first and counts each outlet once", () => {
		const mapped = toDailyShareStory(
			story({ firstSeenAt: "2026-12-01T10:00:00.000Z", followUp: true }),
			"en"
		);
		expect(mapped?.story).toEqual({
			firstSeenAt: "2026-12-01T10:00:00.000Z",
			followUp: true,
			id: "e1",
			outlets: ["Example Labs", "TechCrunch"],
			publishedAt: "2026-12-05T01:00:00.000Z",
			score: 42,
			sourceCount: 2,
			sourceName: "Example Labs",
			sourceUrl: "https://example.com/post",
			title: "Example Labs ships a new model",
		});
		// An English original needs no translation for the English card.
		expect(mapped?.translated).toBe(true);
	});

	test("uses the cached translation, and says when there is none", () => {
		const translated = toDailyShareStory(
			story({ titleZh: "Example Labs 发布新模型" }),
			"zh"
		);
		expect(translated?.story.title).toBe("Example Labs 发布新模型");
		expect(translated?.translated).toBe(true);

		const pending = toDailyShareStory(story(), "zh");
		expect(pending?.story.title).toBe("Example Labs ships a new model");
		expect(pending?.translated).toBe(false);
	});

	test("drops a story whose title is only pictographs", () => {
		expect(
			toDailyShareStory(story({ originalTitle: "🚀🚀" }), "en")
		).toBeNull();
	});
});

test("the public board keeps the same story IDs, source and order across languages", () => {
	const ranked = {
		firstHand: false,
		generatedAt: "",
		lang: "en" as const,
		limit: 10,
		minSources: 1,
		ranking: "",
		topics: ["ai"],
		total: 2,
		window: "36h" as const,
		windowEnd: "",
		windowStart: "",
		stories: [
			story({ id: "1", titleZh: "中文版", summaryZh: "中文摘要" }),
			story({ id: "2", originalTitle: "Untouched original" }),
		],
	};
	const zh = inLanguage(ranked, "zh");
	expect(zh.stories.map((s) => s.id)).toEqual(["1", "2"]);
	expect(zh.stories.map((s) => s.title)).toEqual([
		"中文版",
		"Untouched original",
	]);
	expect(zh.stories[0]?.summary).toBe("中文摘要");
	expect(zh.stories[1]?.titleLang).toBe("en");
	expect(zh.stories.map((s) => s.primarySource.url)).toEqual(
		ranked.stories.map((s) => s.primarySource.url)
	);
});

test("only the matching 36-hour briefing uses the public board cache", () => {
	const query = { topics: ["ai"], lang: "en" as const };
	expect(isDailyRanking(query)).toBe(true);
	for (const override of [
		{ window: "7d" as const },
		{ limit: 5 },
		{ minSources: 2 },
		{ firstHand: true },
		{ topics: ["ai", "hardware"] },
	]) {
		expect(isDailyRanking({ ...query, ...override })).toBe(false);
	}
	expect(dailyRankingCacheControl(15 * 60_000 - 1000)).toContain("max-age=1,");
});

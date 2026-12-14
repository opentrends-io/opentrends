import { describe, expect, it } from "bun:test";
import { runWithServerEnv } from "@opentrends/env/server";

import {
	blendCommunityPosts,
	type CommunityPost,
	type CommunityRow,
	communitySourceIdsFor,
	developerAngle,
	pickCommunityPosts,
} from "../services/community-hits";
import { discussionPointsLabel } from "../services/share-daily-card";
import { toDailyShareStory } from "../services/share-daily-source";
import { getTopStories } from "../services/top-stories";
import {
	collapseThreads,
	rankStoryGroups,
	type StoryCandidate,
} from "../services/top-stories-rank";
import { translationHash } from "../services/translation-identity";
import { SqliteD1 } from "./support/d1-sqlite";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-14T03:00:00Z");
const WINDOW_START = NOW - 36 * HOUR;

function row(overrides: Partial<CommunityRow>): CommunityRow {
	return {
		description: null,
		fetchedAt: new Date(NOW - HOUR),
		hotValue: "300",
		itemId: "hn-1",
		lastSeenAt: new Date(NOW - HOUR),
		publishedAt: new Date(NOW - 2 * HOUR),
		sourceId: "hackernews",
		title: "Memory safe C and C++, checked at compile time",
		url: "https://safe-c.example.org/",
		...overrides,
	};
}

describe("community posts for the programming list", () => {
	it("reads only the programming topic's Hacker News and developer subreddits", () => {
		const ids = communitySourceIdsFor(["programming"]);
		expect(ids).toContain("hackernews");
		expect(ids).toContain("hackernews-best");
		expect(ids).toContain("reddit-programming");
		expect(ids).not.toContain("lobsters");
		expect(ids).not.toContain("github-trending");
		expect(communitySourceIdsFor(["ai"])).toEqual([]);
		// A mixed request is for both readerships: press only.
		expect(communitySourceIdsFor(["ai", "programming"])).toEqual([]);
		expect(communitySourceIdsFor([])).toEqual([]);
	});

	it("keeps posts above each community's bar, once each, inside the window", () => {
		const posts = pickCommunityPosts(
			[
				row({ hotValue: "300", itemId: "hn-1", sourceId: "hackernews" }),
				// The same post in the Best feed, counted later with more points.
				row({ hotValue: "340", itemId: "hn-1", sourceId: "hackernews-best" }),
				row({ hotValue: "99", itemId: "hn-2", title: "Too few points" }),
				row({
					hotValue: "500",
					itemId: "hn-3",
					publishedAt: new Date(WINDOW_START - HOUR),
					title: "Posted before the window",
				}),
				row({
					hotValue: "149",
					itemId: "reddit-programming-a1",
					sourceId: "reddit-programming",
					title: "Below the subreddit bar",
				}),
				row({
					hotValue: "998",
					itemId: "reddit-webdev-b2",
					sourceId: "reddit-webdev",
					title: "I miss the frontend era of 2010 - 2017",
					url: "https://www.reddit.com/r/webdev/comments/b2/",
				}),
			],
			{ now: NOW, windowStart: WINDOW_START }
		);
		expect(posts.map((post) => post.itemId).sort()).toEqual([
			"hn-1",
			"reddit-webdev-b2",
		]);
		const hn = posts.find((post) => post.itemId === "hn-1");
		expect(hn?.points).toBe(340);
		expect(hn?.sourceIds).toEqual(["hackernews-best", "hackernews"]);
		expect(hn?.discussionUrl).toBe("https://news.ycombinator.com/item?id=1");
		const reddit = posts.find((post) => post.community === "reddit");
		expect(reddit?.discussionUrl).toBe(
			"https://www.reddit.com/r/webdev/comments/b2/"
		);
		// 12 × log10(340 / 30) × 0.5^(2 / 24): a fresh developer post.
		expect(hn?.heat).toBeCloseTo(
			12 * Math.log10(340 / 30) * 0.5 ** (2 / 24),
			1
		);
	});

	it("halves heat a day after posting", () => {
		const [fresh] = pickCommunityPosts([row({ publishedAt: new Date(NOW) })], {
			now: NOW,
			windowStart: WINDOW_START,
		});
		const [dayOld] = pickCommunityPosts(
			[row({ publishedAt: new Date(NOW - 24 * HOUR) })],
			{ now: NOW, windowStart: WINDOW_START }
		);
		expect(dayOld?.heat).toBeCloseTo((fresh?.heat ?? 0) / 2, 1);
	});

	it("weighs front-page posts by how much they are about software", () => {
		const url = "https://example.com/post";
		expect(developerAngle("hn", "Linux for M4 Macs with Vulkan 1.4", url)).toBe(
			1
		);
		expect(developerAngle("hn", "Show HN: A cat petting simulator", url)).toBe(
			1
		);
		expect(
			developerAngle("hn", "TableTop-Beamer", "https://github.com/x/beamer")
		).toBe(1);
		expect(
			developerAngle(
				"hn",
				"AI is writing the public internet every 15 days",
				url
			)
		).toBe(0.8);
		expect(developerAngle("hn", "Healthcare CEOs take home $4.3B", url)).toBe(
			0.5
		);
		expect(
			developerAngle("hn", "Ask HN: What are you optimistic about?", url)
		).toBe(0.25);
		// "Swift" is a language only when capitalised.
		expect(developerAngle("hn", "A swift end to the strike", url)).toBe(0.5);
		expect(developerAngle("reddit", "I miss the frontend era", url)).toBe(1);
	});
});

function candidate(overrides: Partial<StoryCandidate>): StoryCandidate {
	const publishedAt = NOW - 3 * HOUR;
	return {
		eventId: "event-1",
		firstSeenAt: new Date(publishedAt),
		lastSeenAt: new Date(publishedAt),
		primarySourceId: "infoq",
		primaryUrl: "https://www.infoq.com/news/2026/12/duckdb-scales/",
		reports: [
			{
				isPrimary: true,
				publishedAt,
				sourceId: "infoq",
				title: "DuckLabs Scales DuckDB to Many Nodes",
				url: "https://www.infoq.com/news/2026/12/duckdb-scales/",
			},
		],
		score: 150,
		summary: null,
		title: "DuckLabs Scales DuckDB to Many Nodes",
		topicIds: ["programming"],
		...overrides,
	};
}

function post(overrides: Partial<CommunityPost>): CommunityPost {
	return {
		community: "hn",
		description: null,
		discussionUrl: "https://news.ycombinator.com/item?id=9",
		fetchedAt: new Date(NOW),
		heat: 10,
		itemId: "hn-9",
		lastSeenAt: new Date(NOW),
		points: 400,
		publishedAt: new Date(NOW - HOUR),
		sourceId: "hackernews",
		sourceIds: ["hackernews"],
		title: "Something else entirely",
		url: "https://blog.example.net/else",
		...overrides,
	};
}

describe("blending posts with press stories", () => {
	const threads = collapseThreads(
		rankStoryGroups([[candidate({})]], { now: NOW, windowStart: WINDOW_START })
	);
	const storyScore = threads[0]?.story.score ?? 0;

	it("adds a post's heat to the story it links, instead of a second line", () => {
		const entries = blendCommunityPosts(threads, [
			post({
				url: "https://infoq.com/news/2026/12/duckdb-scales?utm_source=hn",
			}),
		]);
		expect(entries).toHaveLength(1);
		expect(entries[0]?.kind).toBe("story");
		expect(entries[0]?.score).toBeCloseTo(storyScore + 10, 2);
		expect(entries[0]?.discussions.map((d) => d.itemId)).toEqual(["hn-9"]);
	});

	it("matches a post titled like the story", () => {
		const entries = blendCommunityPosts(threads, [
			post({
				title: "DuckLabs scales DuckDB to many nodes",
				url: "https://ducklabs.example.com/blog/scales",
			}),
		]);
		expect(entries).toHaveLength(1);
		expect(entries[0]?.kind).toBe("story");
	});

	it("ranks an unrelated post on its own, by heat", () => {
		const entries = blendCommunityPosts(threads, [
			post({ heat: storyScore + 5 }),
			post({
				heat: 1,
				itemId: "hn-10",
				title: "A small post",
				url: "https://small.example.com/",
			}),
		]);
		expect(entries.map((entry) => entry.kind)).toEqual([
			"discussion",
			"story",
			"discussion",
		]);
	});

	it("counts the same article posted on HN and Reddit once, with both heats", () => {
		const entries = blendCommunityPosts(
			[],
			[
				post({ heat: 8, url: "https://same.example.com/a" }),
				post({
					community: "reddit",
					discussionUrl: "https://www.reddit.com/r/programming/comments/z/",
					heat: 5,
					itemId: "reddit-programming-z",
					sourceId: "reddit-programming",
					sourceIds: ["reddit-programming"],
					url: "https://same.example.com/a/",
				}),
			]
		);
		expect(entries).toHaveLength(1);
		expect(entries[0]?.score).toBe(13);
		expect(entries[0]?.discussions).toHaveLength(2);
	});
});

function seed(d1: SqliteD1) {
	const seconds = (ms: number) => Math.floor(ms / 1000);
	const item = d1.database.query(
		"INSERT INTO source_item (source_id,item_id,generation,url,title,rank,published_at,fetched_at,last_seen_at,content_hash,hot_value) VALUES (?,?,1,?,?,1,?,?,?,'h',?)"
	);
	const published = seconds(NOW - 3 * HOUR);
	item.run(
		"infoq",
		"infoq-1",
		"https://www.infoq.com/news/2026/12/duckdb-scales/",
		"DuckLabs Scales DuckDB to Many Nodes",
		published,
		published,
		published,
		null
	);
	d1.database
		.query(
			"INSERT INTO trend_event (event_id,topic_id,title,summary,score,source_count,first_seen_at,last_seen_at,primary_source_id,primary_item_id,updated_at) VALUES ('event-1','programming','DuckLabs Scales DuckDB to Many Nodes',NULL,150,1,?,?,'infoq','infoq-1',0)"
		)
		.run(published, published);
	d1.database
		.query(
			"INSERT INTO trend_event_source_item (event_id,source_id,item_id,is_primary,merge_confidence,created_at) VALUES ('event-1','infoq','infoq-1',1,100,0)"
		)
		.run();
	d1.database
		.query(
			"INSERT INTO trend_event_topic (event_id,topic_id,created_at) VALUES ('event-1','programming',0)"
		)
		.run();
	const hnPosted = seconds(NOW - 2 * HOUR);
	item.run(
		"hackernews",
		"hn-50880229",
		"https://gravitylinux.org/blog/m4-release/",
		"Linux for M4 Macs with Vulkan 1.4",
		hnPosted,
		hnPosted,
		hnPosted,
		"390"
	);
	item.run(
		"hackernews-best",
		"hn-50880229",
		"https://gravitylinux.org/blog/m4-release/",
		"Linux for M4 Macs with Vulkan 1.4",
		hnPosted,
		hnPosted,
		hnPosted,
		"391"
	);
	d1.database
		.query(
			"INSERT INTO source_item_translation (source_id,item_id,lang,text_hash,title,description,model,created_at,updated_at) VALUES ('hackernews','hn-50880229','zh',?,'Linux 支持 M4 Mac，带 Vulkan 1.4',NULL,'m',0,0)"
		)
		.run(TRANSLATION_HASH);
}

const TRANSLATION_HASH = translationHash({
	title: "Linux for M4 Macs with Vulkan 1.4",
});

function withDatabase<T>(run: () => Promise<T>): Promise<T> {
	const d1 = new SqliteD1();
	seed(d1);
	return runWithServerEnv(
		{
			BETTER_AUTH_SECRET: "test".repeat(8),
			BETTER_AUTH_URL: "http://localhost:3000",
			CORS_ORIGIN: "http://localhost:3001",
			NODE_ENV: "test",
			SILICONFLOW_API_KEY: "test-key",
		} as never,
		() => d1.run(run)
	).finally(() => d1.close());
}

describe("getTopStories with community posts", () => {
	it("ranks a big Hacker News post in the programming list", async () => {
		const result = await withDatabase(() =>
			getTopStories({ lang: "zh", now: NOW, topics: ["programming"] })
		);
		expect(result.stories.map((story) => story.kind)).toEqual([
			"discussion",
			"story",
		]);
		const [first, second] = result.stories;
		expect(first?.id).toBe("hn:hn-50880229");
		expect(first?.originalTitle).toBe("Linux for M4 Macs with Vulkan 1.4");
		// Translated under the main feed; found whichever feed the post kept.
		expect(first?.title).toBe("Linux 支持 M4 Mac，带 Vulkan 1.4");
		expect(first?.titleZh).toBe("Linux 支持 M4 Mac，带 Vulkan 1.4");
		expect(first?.titleEn).toBe("Linux for M4 Macs with Vulkan 1.4");
		expect(first?.primarySource.name).toBe("Hacker News");
		expect(first?.primarySource.url).toBe(
			"https://gravitylinux.org/blog/m4-release/"
		);
		expect(first?.detailUrl).toBe(
			"https://news.ycombinator.com/item?id=50880229"
		);
		expect(first?.discussions).toEqual([
			{
				community: "hn",
				points: 391,
				source: "Hacker News",
				sourceId: expect.any(String),
				url: "https://news.ycombinator.com/item?id=50880229",
			},
		]);
		expect(second?.discussions).toEqual([]);
		expect(result.ranking).toContain("developer-community posts");
		expect(result.total).toBe(2);

		const shared = first ? toDailyShareStory(first, "zh") : null;
		expect(shared?.story.discussion).toEqual({ community: "hn", points: 391 });
		expect(shared?.story.sourceName).toBe("Hacker News");
		expect(discussionPointsLabel(shared?.story.discussion, "zh")).toBe(
			"391 分"
		);
		expect(discussionPointsLabel(shared?.story.discussion, "en")).toBe(
			"391 points"
		);
	});

	it("leaves other topics and filtered lists to the press", async () => {
		const all = await withDatabase(() =>
			getTopStories({ lang: "en", now: NOW })
		);
		expect(all.stories.every((story) => story.kind === "story")).toBe(true);
		expect(all.ranking).not.toContain("developer-community posts");
		const firstHand = await withDatabase(() =>
			getTopStories({
				firstHand: true,
				lang: "en",
				now: NOW,
				topics: ["programming"],
			})
		);
		expect(firstHand.stories.some((story) => story.kind === "discussion")).toBe(
			false
		);
	});
});

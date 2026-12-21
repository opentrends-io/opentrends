import { describe, expect, it } from "bun:test";
import { runWithServerEnv } from "@opentrends/env/server";

import { parseTopStoriesQuery, storiesRoutes } from "../../routes/stories";
import { getCompany, namesCompany } from "../config/companies";
import { getCompanyNews } from "../services/company-news";
import { getEventDetail, getEventFeed } from "../services/event-feed";
import { getTopStories, storyNamesCompany } from "../services/top-stories";
import {
	collapseThreads,
	isRedirectUrl,
	mergeDuplicateStories,
	normalizeStoryUrl,
	oneLine,
	rankStoryGroups,
	STORY_RANKING_FORMULA,
	type StoryCandidate,
	storyPresentation,
	titleNames,
	titleSimilarity,
} from "../services/top-stories-rank";
import { translationHash } from "../services/translation-identity";
import fixture from "./fixtures/events-2026-12-05.json";
import { SqliteD1 } from "./support/d1-sqlite";

// Production events for ai and programming at 04:30 UTC on 2026-12-05,
// trimmed (GET /api/trends/{topic}/events plus /api/events/:id).
interface FixtureEvent {
	eventId: string;
	firstSeenAt: string;
	lastSeenAt: string;
	primarySourceId: string;
	reports: Array<{
		isPrimary: boolean;
		publishedAt: string | null;
		sourceId: string;
		title: string;
		url: string;
	}>;
	score: number;
	summary: string | null;
	title: string;
	topicIds: string[];
	url: string;
}

const WRONG_HUANG_OUTLETS = /cloudflare|uncrustables|clearance/;
const NOW = Date.parse(fixture.capturedAt);
const HOUR = 3_600_000;
const events = fixture.events as FixtureEvent[];

function toCandidate(event: FixtureEvent): StoryCandidate {
	return {
		eventId: event.eventId,
		firstSeenAt: new Date(event.firstSeenAt),
		lastSeenAt: new Date(event.lastSeenAt),
		primarySourceId: event.primarySourceId,
		primaryUrl: event.url,
		reports: event.reports.map((report) => ({
			isPrimary: report.isPrimary,
			publishedAt: Date.parse(report.publishedAt ?? event.firstSeenAt),
			sourceId: report.sourceId,
			title: report.title,
			url: report.url,
		})),
		score: event.score,
		summary: event.summary,
		title: event.title,
		topicIds: event.topicIds,
	};
}

function candidate(
	id: string,
	title: string,
	reports: [sourceId: string, hoursAgo: number, url?: string][],
	score = 142
): StoryCandidate {
	const times = reports.map(([, hoursAgo]) => NOW - hoursAgo * HOUR);
	return {
		eventId: id,
		firstSeenAt: new Date(Math.min(...times)),
		lastSeenAt: new Date(Math.max(...times)),
		primarySourceId: reports[0]?.[0] ?? null,
		primaryUrl: reports[0]?.[2] ?? `https://example.com/${id}`,
		reports: reports.map(([sourceId, hoursAgo, url], index) => ({
			isPrimary: index === 0,
			publishedAt: NOW - hoursAgo * HOUR,
			sourceId,
			title,
			url: url ?? `https://example.com/${id}/${sourceId}`,
		})),
		score,
		summary: null,
		title,
		topicIds: ["ai"],
	};
}

function rank(candidates: StoryCandidate[], windowHours = 36) {
	return rankStoryGroups(mergeDuplicateStories(candidates), {
		now: NOW,
		windowStart: NOW - windowHours * HOUR,
	});
}

describe("ranking", () => {
	it("puts stories several publishers report above single reports", () => {
		const ranked = rank([
			candidate("single-fresh", "Fresh single report", [["the-decoder", 1]]),
			candidate("double", "Two publishers", [
				["techcrunch", 6],
				["the-verge", 5],
			]),
			// Section feeds of one publisher are one publisher.
			candidate("sections", "One publisher, two feeds", [
				["techcrunch", 2],
				["techcrunch-ai", 2],
			]),
		]);
		// Two feeds of TechCrunch count once, so the fresher single report wins.
		expect(ranked.map((story) => story.lead.eventId)).toEqual([
			"double",
			"single-fresh",
			"sections",
		]);
		expect(ranked[0]?.publisherCount).toBe(2);
		expect(ranked[2]?.publisherCount).toBe(1);
	});

	it("decays with age and halves stories first reported before the window", () => {
		const ranked = rank([
			candidate("today", "Reported this morning", [["the-verge", 3]]),
			candidate("yesterday", "Reported yesterday", [["the-verge", 27]]),
			candidate("continuing", "Started three days ago", [
				["wired", 70],
				["the-verge", 3],
			]),
		]);
		const byId = new Map(ranked.map((story) => [story.lead.eventId, story]));
		expect(byId.get("today")?.score).toBeGreaterThan(
			byId.get("yesterday")?.score ?? 0
		);
		expect(byId.get("continuing")?.followUp).toBe(true);
		expect(byId.get("today")?.followUp).toBe(false);
		// Only the in-window report counts, then the follow-up halves it: no
		// more than one outlet's new article, which is halved for standing alone.
		expect(byId.get("continuing")?.score).toBeLessThanOrEqual(
			byId.get("today")?.score ?? 0
		);
	});

	it("keeps a continuing story two publishers followed up above one outlet's new article", () => {
		const ranked = rank(
			[
				candidate("fresh-single", "Lab opens a second office", [
					["the-verge", 1],
				]),
				candidate("continuing", "Regulator fines the lab", [
					["wired", 30],
					["the-verge", 5],
					["techcrunch", 4],
				]),
			],
			24
		);
		expect(ranked.map((story) => story.lead.eventId)).toEqual([
			"continuing",
			"fresh-single",
		]);
	});

	it("treats a story three publishers first reported today as today's news", () => {
		// 2026-12-10: Nvidia's filing joined a lawsuit story from two days
		// earlier and was halved, while four blogs on Kodak led the list.
		const ranked = rank(
			[
				candidate("nvidia", "Nvidia discloses Jensen Huang's $1 salary", [
					["toms-hardware", 46],
					["techcrunch", 6],
					["bloomberg", 7],
					["reuters", 6],
					["nytimes", 5],
					["the-guardian", 4],
				]),
				candidate("kodak", "Kodak to stop making film", [
					["toms-hardware", 9],
					["ars-technica", 8],
					["the-verge", 7],
					["gizmodo", 6],
				]),
			],
			24
		);
		expect(ranked.map((story) => story.lead.eventId)).toEqual([
			"nvidia",
			"kodak",
		]);
		expect(ranked[0]?.followUp).toBe(false);
		expect(ranked[0]?.publisherCount).toBe(6);
	});

	it("lifts a story a headline desk picked above one outlet's other pieces", () => {
		const ranked = rank([
			candidate("fresh-single", "Startup raises a seed round for AI notes", [
				["techcrunch", 1],
			]),
			// Techmeme picked a lab's scoop that only one outlet we read carried.
			candidate(
				"picked",
				"A PhD student details how Claude found a dwarf planet",
				[["techmeme", 3]]
			),
			candidate("double", "Microsoft calls for AI laws", [
				["the-verge", 2],
				["techcrunch", 2],
			]),
		]);
		expect(ranked.map((story) => story.lead.eventId)).toEqual([
			"double",
			"picked",
			"fresh-single",
		]);
		// The pick adds 5 before the single-outlet halving.
		expect(ranked[1]?.score).toBeCloseTo(
			(10 * 0.5 ** (3 / 24) + 5 + 2 * ((142 - 120) / 60)) * 0.5,
			1
		);
		expect(STORY_RANKING_FORMULA).toContain("5 if a headline desk (Techmeme)");
	});

	it("lists one outlet's how-tos, lists and reviews after the news", () => {
		const ranked = rank([
			candidate("list", "15 iMessage settings you might want to disable", [
				["engadget", 1],
			]),
			candidate("how-to", "How to rename a Bluetooth device on your iPhone", [
				["engadget", 1],
			]),
			candidate("news", "Micron exits mobile NAND storage business", [
				["toms-hardware", 20],
			]),
		]);
		expect(ranked.map((story) => story.lead.eventId)).toEqual([
			"news",
			"how-to",
			"list",
		]);
		expect(ranked.map((story) => story.servicePiece)).toEqual([
			false,
			true,
			true,
		]);
	});

	it("treats a list two publishers picked up as a story", () => {
		const [story] = rank([
			candidate("picked-up", "5 takeaways from the antitrust ruling", [
				["techcrunch", 3],
				["the-verge", 2],
			]),
		]);
		expect(story?.servicePiece).toBe(false);
	});

	it("does not count outlets that only ran a list on the subject (2026-12-07)", () => {
		// Production: two app lists and one column clustered as a
		// three-publisher story headed by Engadget's list, ranked fifth.
		const lists = candidate(
			"iphone-duo-apps",
			"5 cool apps you should try out on your iPhone Duo",
			[
				["engadget", 6],
				["techcrunch", 30],
				["gizmodo", 20],
			]
		);
		const titles = [
			"5 cool apps you should try out on your iPhone Duo",
			"8 more iPhone Duo apps that put its foldable screen to good use",
			"The iPhone Duo Is Achieving What Android Foldables Couldn’t for a Decade",
		];
		lists.reports = lists.reports.map((report, index) => ({
			...report,
			title: titles[index] ?? report.title,
		}));
		const ranked = rank([
			lists,
			candidate("news", "Micron exits mobile NAND storage business", [
				["toms-hardware", 20],
			]),
		]);
		const story = ranked.find(
			(entry) => entry.lead.eventId === "iphone-duo-apps"
		);
		// Still three outlets in the answer, but only Gizmodo reported
		// anything, and the headline is a list.
		expect(story?.publisherCount).toBe(3);
		expect(story?.servicePiece).toBe(true);
		expect(ranked.map((entry) => entry.lead.eventId)).toEqual([
			"news",
			"iphone-duo-apps",
		]);
	});

	it("drops stories with no report inside the window", () => {
		expect(rank([candidate("old", "Old", [["wired", 40]])])).toEqual([]);
	});

	it("is stable: same input, same order, ties broken by time then id", () => {
		const input = [
			candidate("b", "Second", [["wired", 2]]),
			candidate("a", "First", [["wired", 2]]),
			candidate("c", "Third", [["wired", 1]]),
		];
		const first = rank(input).map((story) => story.lead.eventId);
		expect(first).toEqual(["c", "a", "b"]);
		expect(
			rank([...input].reverse()).map((story) => story.lead.eventId)
		).toEqual(first);
	});

	it("prefers a first-party source as the primary link", () => {
		const [story] = rank([
			candidate("launch", "Lab launches a model", [
				["techcrunch", 2, "https://techcrunch.com/launch"],
				["openai-news", 3, "https://openai.com/index/launch"],
			]),
		]);
		expect(story?.primary).toMatchObject({
			firstHand: true,
			sourceId: "openai-news",
			url: "https://openai.com/index/launch",
		});
	});

	it("counts any official channel as first-hand, not only the largest labs", () => {
		const [story] = rank([
			candidate("release", "Lab releases a model", [
				["the-decoder", 2, "https://the-decoder.com/release"],
				["mistral-news", 4, "https://mistral.ai/news/release"],
			]),
		]);
		expect(story?.primary).toMatchObject({
			firstHand: true,
			sourceId: "mistral-news",
		});
		const [pressOnly] = rank([
			candidate("press", "Outlets report a deal", [
				["the-decoder", 2, "https://the-decoder.com/deal"],
				["wired", 3, "https://wired.com/deal"],
			]),
		]);
		expect(pressOnly?.primary.firstHand).toBe(false);
	});

	it("never picks a Google News redirect when the original is known", () => {
		const [story] = rank([
			candidate("wrapped", "Story behind a redirect", [
				["the-verge", 2, "https://news.google.com/rss/articles/CBMi123"],
				["wired", 3, "https://www.wired.com/story/original"],
			]),
		]);
		expect(story?.primary.url).toBe("https://www.wired.com/story/original");
		expect(isRedirectUrl(story?.primary.url ?? "")).toBe(false);
	});
});

describe("merging", () => {
	it("merges events that share an article URL, ignoring tracking parameters", () => {
		const groups = mergeDuplicateStories([
			candidate("one", "DoorDash breach", [
				["the-verge", 3, "https://www.theverge.com/tech/1?utm_source=rss"],
			]),
			candidate("two", "DoorDash confirms data loss", [
				["engadget", 2, "https://engadget.com/a"],
				["the-verge-ai", 3, "https://theverge.com/tech/1/"],
			]),
		]);
		expect(groups).toHaveLength(1);
		const [story] = rank(groups.flat());
		expect(story?.members.map((member) => member.eventId)).toEqual([
			"one",
			"two",
		]);
		expect(story?.publisherCount).toBe(2);
	});

	it("keeps query strings that identify the article", () => {
		expect(
			normalizeStoryUrl("https://www.solidot.org/story?sid=86075")
		).not.toBe(normalizeStoryUrl("https://www.solidot.org/story?sid=86074"));
		expect(
			mergeDuplicateStories([
				candidate("a", "Bitcoin drops", [
					["solidot", 1, "https://www.solidot.org/story?sid=1"],
				]),
				candidate("b", "Fortnite on Linux", [
					["solidot", 1, "https://www.solidot.org/story?sid=2"],
				]),
			])
		).toHaveLength(2);
	});

	it("merges near-identical headlines and leaves related stories apart", () => {
		expect(
			mergeDuplicateStories([
				candidate("x", "TSMC adds $100B to Arizona chip factory expansion", [
					["techcrunch", 3],
				]),
				candidate("y", "TSMC adds $100B to its Arizona chip factory", [
					["the-verge", 2],
				]),
			])
		).toHaveLength(1);
		// Same people, different news: the pipeline's call, not ours.
		expect(
			mergeDuplicateStories([
				candidate("h1", "Jensen Huang lied to Congress, Warren says", [
					["techcrunch", 3],
				]),
				candidate("h2", "Jensen Huang blamed supply chain leakages", [
					["gizmodo", 2],
				]),
			])
		).toHaveLength(2);
		expect(
			titleSimilarity("智能体平台正式发布", "智能体平台正式发布了").jaccard
		).toBeGreaterThan(0.6);
	});
});

describe("one-line summaries", () => {
	it("rejects navigation placeholders in both languages", () => {
		expect(oneLine("点击查看原文 >")).toBeNull();
		expect(oneLine("Click to view original article >")).toBeNull();
		expect(oneLine("查看原文后，研究人员发现了新方法。")).toBe(
			"查看原文后，研究人员发现了新方法。"
		);
	});

	it("uses the official article text and translation identity for its link", () => {
		const input = candidate("launch", "中文媒体的夸张标题", [
			["techcrunch", 2, "https://techcrunch.com/launch"],
			["openai-news", 3, "https://openai.com/index/launch"],
		]);
		const official = input.reports[1];
		if (!official) {
			throw new Error("missing official report");
		}
		Object.assign(official, {
			itemId: "official-item",
			title: "A model launch",
			description: "The lab released a model.",
		});
		input.summary = "点击查看原文 >";
		const [story] = rank([input]);
		if (!story) {
			throw new Error("missing story");
		}
		expect(storyPresentation(story)).toEqual({
			id: "official-item",
			sourceId: "openai-news",
			title: "A model launch",
			description: "The lab released a model.",
		});
	});

	it("keeps the first sentence, flattened and bounded", () => {
		expect(
			oneLine(
				"Explaining why its quarterly report is late, the company pointed to a problem.\nMore text here."
			)
		).toBe(
			"Explaining why its quarterly report is late, the company pointed to a problem."
		);
		expect(oneLine("  ")).toBeNull();
		expect(oneLine("x".repeat(400))?.length).toBe(220);
	});
});

describe("production snapshot (2026-12-05)", () => {
	const candidates = events
		.filter((event) => event.topicIds.includes("ai"))
		.map(toCandidate);
	const ranked = rank(candidates);

	it("excludes unrelated archived articles before counting publishers and matching duplicate URLs", () => {
		const candidate = candidates.find((c) => c.eventId === "event-68b5f85a");
		if (!candidate?.primaryUrl) {
			throw new Error("missing production fixture");
		}
		const [story] = rank([candidate]);
		expect(story?.outlets.map((o) => o.url)).toContain(candidate.primaryUrl);
		expect(story?.outlets.some((o) => o.url.includes("trumps-hands-off"))).toBe(
			true
		);
		expect(story?.outlets.some((o) => WRONG_HUANG_OUTLETS.test(o.url))).toBe(
			false
		);
		expect(story?.publisherCount).toBe(story?.outlets.length);
		expect(oneLine(candidate.summary)).toStartWith(
			"President Donald Trump is sticking"
		);
		expect(oneLine("新品发布。#欢迎关注爱范儿官方微信公众号获取更多新闻")).toBe(
			"新品发布。"
		);
	});
	it("fixes what the blind tests found: order, staleness and duplicates", () => {
		const top = ranked.slice(0, 10);
		// Sorted by score, most important first.
		const scores = top.map((story) => story.score);
		expect(scores).toEqual([...scores].sort((a, b) => b - a));
		// Every story has a report inside the 36 h window.
		for (const story of top) {
			expect(story.lastSeenAt.getTime()).toBeGreaterThanOrEqual(
				NOW - 36 * HOUR
			);
		}
		// No story twice, and no primary link twice.
		const urls = top.map((story) => normalizeStoryUrl(story.primary.url));
		expect(new Set(urls).size).toBe(urls.length);
		// The multi-publisher stories lead: the old feed put the top-scored
		// story at position 27.
		expect(top[0]?.publisherCount).toBeGreaterThanOrEqual(2);
	});

	it("gives one thread one slot: the Huang hearing follow-ups become related", () => {
		const threads = collapseThreads(ranked).slice(0, 10);
		const huang = threads.filter(({ story }) =>
			story.lead.title.includes("Jensen Huang")
		);
		expect(huang).toHaveLength(1);
		expect(huang[0]?.related.length).toBeGreaterThanOrEqual(3);
		expect(titleNames("Jensen Huang lied to Congress, Warren says")).toEqual(
			new Set(["jensen huang"])
		);
		// Title-case filler words are not names.
		expect(titleNames("OpenAI Has a New North Star")).toEqual(
			new Set(["north star"])
		);
	});

	it("is the same on every run", () => {
		expect(rank([...candidates].reverse()).map((s) => s.lead.eventId)).toEqual(
			ranked.map((story) => story.lead.eventId)
		);
	});
});

describe("query validation", () => {
	it("fills defaults for omitted parameters", () => {
		expect(parseTopStoriesQuery({})).toEqual({
			firstHand: false,
			lang: "en",
			limit: 10,
			minSources: 1,
			topics: [],
			window: "36h",
		});
		expect(
			parseTopStoriesQuery({ topics: "ai, programming,ai", window: "7d" })
		).toMatchObject({ topics: ["ai", "programming"], window: "7d" });
		expect(parseTopStoriesQuery({ firstHand: "true" }).firstHand).toBe(true);
		expect(parseTopStoriesQuery({ firstHand: "false" }).firstHand).toBe(false);
	});

	it("rejects wrong values with the valid ones listed", async () => {
		for (const [query, parameter] of [
			["window=yesterday", "window"],
			["lang=xx", "lang"],
			["limit=0", "limit"],
			["limit=51", "limit"],
			["limit=ten", "limit"],
			["minSources=0", "minSources"],
			["firstHand=yes", "firstHand"],
			["topics=ai,robots", "topics"],
			["topic=ai", "topic"],
		] as const) {
			const response = await storiesRoutes.request(`/top?${query}`);
			expect(response.status).toBe(400);
			const body = await response.json();
			expect(body).toMatchObject({ error: "invalid_parameter", parameter });
			expect(body.message.length).toBeGreaterThan(10);
		}
		const body = await (
			await storiesRoutes.request("/top?window=yesterday")
		).json();
		expect(body.allowed).toEqual([
			"6h",
			"12h",
			"24h",
			"36h",
			"48h",
			"72h",
			"7d",
		]);
	});
});

function loadFixture(d1: SqliteD1) {
	const item = d1.database.query(
		"INSERT OR IGNORE INTO source_item (source_id,item_id,generation,url,title,rank,published_at,fetched_at,last_seen_at,content_hash) VALUES (?,?,1,?,?,1,?,?,?,'h')"
	);
	const event = d1.database.query(
		"INSERT INTO trend_event (event_id,topic_id,title,summary,score,source_count,first_seen_at,last_seen_at,primary_source_id,primary_item_id,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)"
	);
	const link = d1.database.query(
		"INSERT OR IGNORE INTO trend_event_source_item (event_id,source_id,item_id,is_primary,merge_confidence,created_at) VALUES (?,?,?,?,100,0)"
	);
	const topic = d1.database.query(
		"INSERT INTO trend_event_topic (event_id,topic_id,created_at) VALUES (?,?,0)"
	);
	const seconds = (value: string) => Math.floor(Date.parse(value) / 1000);
	for (const entry of events) {
		let primaryItemId = "";
		for (const report of entry.reports) {
			const itemId = `${entry.eventId}:${report.url}`;
			const time = seconds(report.publishedAt ?? entry.firstSeenAt);
			item.run(
				report.sourceId,
				itemId,
				report.url,
				report.title,
				time,
				time,
				time
			);
			link.run(
				entry.eventId,
				report.sourceId,
				itemId,
				report.isPrimary ? 1 : 0
			);
			if (report.isPrimary && !primaryItemId) {
				primaryItemId = itemId;
			}
		}
		event.run(
			entry.eventId,
			entry.topicIds[0] ?? "ai",
			entry.title,
			entry.summary,
			entry.score,
			entry.reports.length,
			seconds(entry.firstSeenAt),
			seconds(entry.lastSeenAt),
			entry.primarySourceId,
			primaryItemId,
			0
		);
		for (const topicId of entry.topicIds) {
			topic.run(entry.eventId, topicId);
		}
	}
}

function withDatabase<T>(
	run: () => Promise<T>,
	setup?: (d1: SqliteD1) => void
): Promise<T> {
	const d1 = new SqliteD1();
	loadFixture(d1);
	setup?.(d1);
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

describe("getTopStories against the stored events", () => {
	it("uses a translated lead while the official translation is unavailable", async () => {
		const event = events.find((entry) => entry.topicIds.includes("ai"));
		if (!event) {
			throw new Error("missing AI fixture");
		}
		const primary = event.reports.find((report) => report.isPrimary);
		if (!primary) {
			throw new Error("missing primary report");
		}
		const itemId = `${event.eventId}:${primary.url}`;
		const result = await withDatabase(
			() =>
				getTopStories({
					lang: "zh",
					now: NOW,
					topics: ["ai"],
					firstHand: true,
				}),
			(d1) => {
				d1.database
					.query(
						"INSERT INTO source_item (source_id,item_id,generation,url,title,rank,published_at,fetched_at,last_seen_at,content_hash) VALUES ('openai-news','official',1,'https://openai.com/index/test',?,1,?,?,?,'h')"
					)
					.run(
						event.title,
						Math.floor(NOW / 1000),
						Math.floor(NOW / 1000),
						Math.floor(NOW / 1000)
					);
				d1.database
					.query(
						"INSERT INTO trend_event_source_item (event_id,source_id,item_id,is_primary,merge_confidence,created_at) VALUES (?,'openai-news','official',0,100,0)"
					)
					.run(event.eventId);
				d1.database
					.query(
						"INSERT INTO source_item_translation (source_id,item_id,lang,text_hash,title,model,created_at,updated_at) VALUES (?,?,'zh',?,?,'test',0,0)"
					)
					.run(
						primary.sourceId,
						itemId,
						translationHash({ title: primary.title }),
						"已译的媒体标题"
					);
			}
		);
		expect(result.stories[0]).toMatchObject({
			titleZh: "已译的媒体标题",
			primarySource: { firstHand: true },
		});
	});

	it("keeps a factual localized line for official feeds without descriptions", async () => {
		const event = events.find((entry) => entry.topicIds.includes("ai"));
		if (!event) {
			throw new Error("missing AI fixture");
		}
		const title = event.title;
		const result = await withDatabase(
			() =>
				getTopStories({
					lang: "zh",
					now: NOW,
					topics: ["ai"],
					firstHand: true,
				}),
			(d1) => {
				d1.database
					.query(
						"INSERT INTO source_item (source_id,item_id,generation,url,title,rank,published_at,fetched_at,last_seen_at,content_hash) VALUES ('stackoverflow-blog','official',1,'https://stackoverflow.blog/test',?,1,?,?,?,'h')"
					)
					.run(
						title,
						Math.floor(NOW / 1000),
						Math.floor(NOW / 1000),
						Math.floor(NOW / 1000)
					);
				d1.database
					.query(
						"INSERT INTO trend_event_source_item (event_id,source_id,item_id,is_primary,merge_confidence,created_at) VALUES (?,'stackoverflow-blog','official',0,100,0)"
					)
					.run(event.eventId);
				d1.database
					.query(
						"INSERT INTO source_item_translation (source_id,item_id,lang,text_hash,title,model,created_at,updated_at) VALUES ('stackoverflow-blog','official','zh',?,?,'test',0,0)"
					)
					.run(translationHash({ title }), "开发者工具更新");
			}
		);
		expect(result.stories[0]).toMatchObject({
			titleZh: "开发者工具更新",
			summaryZh: "开发者工具更新",
			summary: "开发者工具更新",
		});
	});

	it("reuses a source translation when the event summary differs", async () => {
		const event = events.find((entry) => entry.topicIds.includes("ai"));
		if (!event) {
			throw new Error("missing AI fixture");
		}
		const primary = event.reports.find((report) => report.isPrimary);
		if (!primary) {
			throw new Error("missing primary report");
		}
		const itemId = `${event.eventId}:${primary.url}`;
		const description = "The source provides the original description.";
		const result = await withDatabase(
			() => getTopStories({ lang: "zh", now: NOW, topics: ["ai"], limit: 50 }),
			(d1) => {
				d1.database
					.query(
						"UPDATE source_item SET description=? WHERE source_id=? AND item_id=?"
					)
					.run(description, primary.sourceId, itemId);
				d1.database
					.query(
						"INSERT INTO source_item_translation (source_id,item_id,lang,text_hash,title,description,model,created_at,updated_at) VALUES (?,?,'zh',?,?,?,'test',0,0)"
					)
					.run(
						primary.sourceId,
						itemId,
						translationHash({ title: primary.title, description }),
						"已缓存的中文标题",
						"原文的中文摘要。"
					);
			}
		);
		expect(
			result.stories.find((story) => story.id === event.eventId)
		).toMatchObject({
			titleZh: "已缓存的中文标题",
			summaryZh: "原文的中文摘要。",
		});
	});

	it("uses the cached official translation instead of the media headline", async () => {
		const event = events.find((entry) => entry.topicIds.includes("ai"));
		if (!event) {
			throw new Error("missing AI fixture");
		}
		const title = event.title;
		const description = "The lab released a new model.";
		const result = await withDatabase(
			() =>
				getTopStories({
					lang: "zh",
					now: NOW,
					topics: ["ai"],
					firstHand: true,
				}),
			(d1) => {
				d1.database
					.query(
						"INSERT INTO source_item (source_id,item_id,generation,url,title,description,rank,published_at,fetched_at,last_seen_at,content_hash) VALUES ('openai-news','official',1,'https://openai.com/index/test',?,?,1,?,?,?,'h')"
					)
					.run(
						title,
						description,
						Math.floor(NOW / 1000),
						Math.floor(NOW / 1000),
						Math.floor(NOW / 1000)
					);
				d1.database
					.query(
						"INSERT INTO trend_event_source_item (event_id,source_id,item_id,is_primary,merge_confidence,created_at) VALUES (?,'openai-news','official',0,100,0)"
					)
					.run(event.eventId);
				d1.database
					.query(
						"INSERT INTO source_item_translation (source_id,item_id,lang,text_hash,title,description,model,created_at,updated_at) VALUES ('openai-news','official','zh',?,?,?,'test',0,0)"
					)
					.run(
						translationHash({ title, description }),
						"实验室发布新模型",
						"实验室推出了一款新模型。"
					);
			}
		);
		expect(result.stories[0]).toMatchObject({
			title: "实验室发布新模型",
			titleZh: "实验室发布新模型",
			summaryZh: "实验室推出了一款新模型。",
			primarySource: { firstHand: true, url: "https://openai.com/index/test" },
		});
	});

	it("returns a small, ranked, de-duplicated page across topics", async () => {
		const result = await withDatabase(() =>
			getTopStories({ lang: "en", now: NOW, topics: ["ai", "programming"] })
		);
		expect(result.stories).toHaveLength(10);
		expect(result.window).toBe("36h");
		expect(result.stories.map((story) => story.rank)).toEqual([
			1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
		]);
		const ids = result.stories.map((story) => story.id);
		expect(new Set(ids).size).toBe(ids.length);
		const first = result.stories[0];
		expect(first?.sourceCount).toBeGreaterThanOrEqual(2);
		expect(first?.outlets.length).toBe(first?.sourceCount);
		expect(first?.firstSeenAt.endsWith("Z")).toBe(true);
		expect(first?.titleEn).toBe(first?.originalTitle ?? "");
		// No translation is cached in this database: Chinese stays null.
		expect(first?.titleZh).toBeNull();
		expect(first?.storyUrl).toBeNull();
		expect(JSON.stringify(result).length).toBeLessThan(20_000);
	});

	it("uses the same accepted links in the event detail and the outlet count", async () => {
		const detail = await withDatabase(() => getEventDetail("event-95aee5a1"));
		expect(detail?.sourceItems.length).toBeGreaterThan(0);
		expect(
			detail?.sourceItems.every((report) => !report.title.includes("revenue"))
		).toBe(true);
	});
	it("filters by publisher count and topic", async () => {
		const several = await withDatabase(() =>
			getTopStories({ lang: "en", minSources: 2, now: NOW, window: "7d" })
		);
		expect(several.stories.length).toBeGreaterThan(0);
		for (const story of several.stories) {
			expect(story.sourceCount).toBeGreaterThanOrEqual(2);
		}
		const programming = await withDatabase(() =>
			getTopStories({ lang: "en", now: NOW, topics: ["programming"] })
		);
		for (const story of programming.stories) {
			expect(story.topics).toContain("programming");
		}
	});
});

describe("one company's stories", () => {
	it("keeps only stories that name the company", async () => {
		const nvidia = getCompany("nvidia");
		if (!nvidia) {
			throw new Error("nvidia missing");
		}
		const naming = new Set(
			events
				.filter((event) => storyNamesCompany(toCandidate(event), nvidia))
				.map((event) => event.eventId)
		);
		const result = await withDatabase(() =>
			getTopStories({
				company: "nvidia",
				lang: "en",
				limit: 50,
				now: NOW,
				window: "7d",
			})
		);
		expect(result.company).toBe("nvidia");
		expect(result.stories.length).toBeGreaterThanOrEqual(3);
		for (const story of result.stories) {
			expect(naming.has(story.id)).toBe(true);
		}
		expect(
			result.stories.some(
				(story) =>
					story.id === "event-64a974b8" ||
					story.mergedIds?.includes("event-64a974b8")
			)
		).toBe(true);
	});

	it("builds the company page from stories, other headlines and its own posts", async () => {
		const openai = getCompany("openai");
		if (!openai) {
			throw new Error("openai missing");
		}
		const news = await withDatabase(() => getCompanyNews(openai, "en", NOW));
		expect(news.company.name).toBe("OpenAI");
		expect(news.stories.length).toBeGreaterThan(0);
		expect(news.others.map((other) => other.id)).not.toContain("openai");
		const storyUrls = new Set(
			news.stories.flatMap((story) => story.outlets.map((outlet) => outlet.url))
		);
		for (const item of news.headlines) {
			expect(namesCompany(openai, item.title)).toBe(true);
			expect(storyUrls.has(item.url)).toBe(false);
			expect(item.role).not.toBe("hot");
		}
		expect(news.outletCount).toBeGreaterThan(0);
		expect(JSON.stringify(news).length).toBeLessThan(80_000);
	});
});

describe("event feed paging", () => {
	it("never repeats an event across pages, in either order", async () => {
		for (const sort of ["time", "score"] as const) {
			const seen: string[] = [];
			let offset: number | undefined = 0;
			while (offset !== undefined) {
				const page = await withDatabase(() =>
					getEventFeed(undefined, { limit: 7, offset, sort })
				);
				seen.push(...page.events.map((event) => event.eventId));
				expect(page.events.length).toBeLessThanOrEqual(7);
				offset = page.nextOffset;
			}
			expect(new Set(seen).size).toBe(seen.length);
			const all = await withDatabase(() =>
				getEventFeed(undefined, { limit: 80, sort })
			);
			expect(seen).toEqual(all.events.map((event) => event.eventId));
			if (sort === "score") {
				const scores = all.events.map((event) => event.score);
				expect(scores).toEqual([...scores].sort((a, b) => b - a));
			}
		}
	});
});

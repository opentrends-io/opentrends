import { describe, expect, it } from "bun:test";
import { runWithServerEnv } from "@opentrends/env/server";

import { parseTopStoriesQuery } from "../../routes/stories";
import { isDailyRanking } from "../services/daily-ranking";
import {
	dealBonus,
	dealKindOf,
	investorDeals,
	isRoundupTitle,
	largestSumUsd,
	rankForInvestors,
	readForInvestors,
} from "../services/investor-lens";
import {
	dealAmountLabel,
	toDailyShareDeal,
} from "../services/share-daily-source";
import { getTopStories } from "../services/top-stories";
import {
	collapseThreads,
	rankStoryGroups,
	type StoryCandidate,
} from "../services/top-stories-rank";
import { SqliteD1 } from "./support/d1-sqlite";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-14T03:00:00Z");
const WINDOW_START = NOW - 36 * HOUR;

function candidate(
	eventId: string,
	title: string,
	overrides: Partial<StoryCandidate> = {}
): StoryCandidate {
	const publishedAt = NOW - 3 * HOUR;
	const url = `https://news.example.com/${eventId}`;
	return {
		eventId,
		firstSeenAt: new Date(publishedAt),
		lastSeenAt: new Date(publishedAt),
		primarySourceId: "techmeme",
		primaryUrl: url,
		reports: [
			{ isPrimary: true, publishedAt, sourceId: "techmeme", title, url },
		],
		score: 100,
		summary: null,
		title,
		topicIds: ["ai"],
		...overrides,
	};
}

function threadsOf(candidates: StoryCandidate[]) {
	return collapseThreads(
		rankStoryGroups(
			candidates.map((one) => [one]),
			{ now: NOW, windowStart: WINDOW_START }
		)
	);
}

function storyOf(one: StoryCandidate) {
	const [thread] = threadsOf([one]);
	if (!thread) {
		throw new Error("no story");
	}
	return thread.story;
}

describe("deal sums", () => {
	it("takes the deal, not the valuation it leads to", () => {
		expect(
			largestSumUsd(
				"Samsung is considering a ~$226M investment in Rebellions, expected to lift its valuation to ~$3.8B"
			)
		).toBe(226e6);
		expect(largestSumUsd("Acme raises $40M at a valuation of $1.2B")).toBe(
			40e6
		);
		expect(largestSumUsd("某公司完成 5 亿元融资，估值达 100 亿元")).toBe(
			5e8 * 0.14
		);
		expect(largestSumUsd("Quantum startup closes $1.5 billion round")).toBe(
			1.5e9
		);
		expect(largestSumUsd("获 2 亿美元投资")).toBe(2e8);
	});

	it("takes this round, not all the company has raised", () => {
		expect(
			largestSumUsd(
				"Opmed raised a $30M Series B led by Viola Growth, bringing its total funding to $45M"
			)
		).toBe(30e6);
	});

	it("ignores prices", () => {
		expect(largestSumUsd("领克 900L 上市，28.98 万元的七座大车")).toBe(0);
		expect(largestSumUsd("The new phone costs $999")).toBe(0);
	});

	it("tells funding, acquisitions and listings apart", () => {
		expect(dealKindOf("Opmed raises $45M Series B led by Viola Growth")).toBe(
			"funding"
		);
		expect(dealKindOf("Black Forest Labs acquires Mimic Robotics")).toBe(
			"acquisition"
		);
		expect(dealKindOf("九丰能源11.2亿元收购陕西新源")).toBe("acquisition");
		expect(
			dealKindOf(
				"Beacon Photonics emerges from stealth with a $20M seed led by Playground Global"
			)
		).toBe("funding");
		expect(
			dealKindOf("World Mechanics launches with $30M to study robot AI")
		).toBe("funding");
		expect(dealKindOf("Chipmaker files for IPO on Nasdaq")).toBe("ipo");
		expect(dealKindOf("某机器人公司港股上市首日大涨")).toBe("ipo");
		// A car going on sale is not a listing.
		expect(dealKindOf("领克 900L 上市，28.98 万元的七座大车")).toBeNull();
		expect(dealKindOf("Apple ships a new MacBook")).toBeNull();
	});

	it("gives bigger deals a bigger bonus", () => {
		expect(dealBonus(0)).toBe(0);
		expect(dealBonus(5e6)).toBe(2);
		expect(dealBonus(45e6)).toBe(5);
		expect(dealBonus(226e6)).toBe(10);
		expect(dealBonus(3e9)).toBe(15);
	});
});

describe("reading a story for investors", () => {
	it("counts money moving, more when a finance outlet reports it", () => {
		const plain = readForInvestors(
			storyOf(
				candidate(
					"e1",
					"Seagate has sold out 2027 production; gross margins rose to 60%"
				)
			)
		);
		expect(plain.relevance).toBeGreaterThanOrEqual(1);
		expect(plain.dealKind).toBeNull();

		const title = "Acme raises $40M Series B to build robot hands";
		const withReuters = readForInvestors(
			storyOf(
				candidate("e2", title, {
					reports: [
						{
							isPrimary: true,
							publishedAt: NOW - 3 * HOUR,
							sourceId: "techcrunch",
							title,
							url: "https://techcrunch.com/acme",
						},
						{
							isPrimary: false,
							publishedAt: NOW - 2 * HOUR,
							sourceId: "reuters",
							title: "Acme raises $40 million",
							url: "https://www.reuters.com/acme",
						},
					],
				})
			)
		);
		expect(withReuters.dealKind).toBe("funding");
		expect(withReuters.dealUsd).toBe(40e6);
		expect(withReuters.relevance).toBeGreaterThan(1.2);
	});

	it("gives a big name alone a little, and how-tos almost nothing", () => {
		const bigName = readForInvestors(
			storyOf(
				candidate("e3", "OpenAI publishes a proof of the Riemann hypothesis")
			)
		);
		expect(bigName.relevance).toBe(0.35);
		const howTo = readForInvestors(
			storyOf(candidate("e4", "How to set up Nvidia drivers on Linux"))
		);
		expect(howTo.relevance).toBeLessThan(0.3);
		const other = readForInvestors(
			storyOf(candidate("e5", "A new species of frog found in Peru"))
		);
		expect(other.relevance).toBe(0);
	});

	it("matches whole words only, and sums without a word before them", () => {
		// "SPAC" is not in "space".
		const space = readForInvestors(
			storyOf(
				candidate("e6", "Sega wants players to vote on a franchise", {
					summary: "Fans pick which game gets space on the 2027 slate.",
				})
			)
		);
		expect(space.relevance).toBe(0);
		const sum = readForInvestors(
			storyOf(candidate("e7", "Chip designer lands $500M from Saudi fund"))
		);
		expect(sum.relevance).toBeGreaterThanOrEqual(1);
	});

	it("does not take a deal from a morning digest's other items", () => {
		const digest =
			"华为：2026 营收望超万亿；比尔·盖茨：黄仁勋并非无可替代；某芯片公司港股上市首日大涨";
		expect(isRoundupTitle(digest)).toBe(true);
		const reading = readForInvestors(storyOf(candidate("e8", digest)));
		expect(reading.dealKind).toBeNull();
		// Its revenue news still counts.
		expect(reading.relevance).toBeGreaterThanOrEqual(1);
	});
});

describe("the investors' list", () => {
	const threads = threadsOf([
		candidate("big", "OpenAI publishes a proof of the Riemann hypothesis", {
			score: 400,
		}),
		candidate("frog", "A new species of frog found in Peru", { score: 500 }),
		candidate("round", "Opmed raises $45M Series B led by Viola Growth", {
			score: 60,
		}),
		candidate("buy", "Rebellions to buy chip designer for $1.2B", {
			score: 50,
		}),
		candidate("seed", "Tiny startup raises a seed round", { score: 40 }),
	]);

	it("leaves out what investors don't need and ranks deals up", () => {
		const ids = rankForInvestors(threads).map(
			(entry) => entry.thread.story.lead.eventId
		);
		expect(ids).not.toContain("frog");
		expect(ids).toContain("big");
		// A deal outranks a big name merely mentioned, for all its coverage.
		expect(ids.indexOf("round")).toBeLessThan(ids.indexOf("big"));
	});

	it("lists the deals, largest named sum first", () => {
		const deals = investorDeals(threads);
		expect(
			deals.map((deal) => [deal.thread.story.lead.eventId, deal.kind, deal.usd])
		).toEqual([
			["buy", "acquisition", 1.2e9],
			["round", "funding", 45e6],
			["seed", "funding", 0],
		]);
	});
});

describe("deal lines on the board", () => {
	it("writes amounts the way each language reads them", () => {
		expect(dealAmountLabel(1.2e9, "en")).toBe("$1.2B");
		expect(dealAmountLabel(226e6, "en")).toBe("$226M");
		expect(dealAmountLabel(1.2e9, "zh")).toBe("12 亿美元");
		expect(dealAmountLabel(226e6, "zh")).toBe("2.3 亿美元");
		expect(dealAmountLabel(45e6, "zh")).toBe("4500 万美元");
		expect(dealAmountLabel(null, "zh")).toBe("");
	});

	it("maps a deal to a board line", () => {
		const line = toDailyShareDeal(
			{
				amountUsd: 45e6,
				firstSeenAt: new Date(NOW).toISOString(),
				id: "event-round",
				kind: "funding",
				originalTitle: "Opmed raises $45M Series B",
				primarySource: { name: "TechCrunch", url: "https://techcrunch.com/o" },
				sourceCount: 2,
				title: "Opmed raises $45M Series B",
				titleEn: "Opmed raises $45M Series B",
				titleZh: "Opmed 完成 4500 万美元 B 轮融资",
			},
			"zh"
		);
		expect(line).toMatchObject({
			amountLabel: "4500 万美元",
			kindLabel: "融资",
			sourceName: "TechCrunch",
			title: "Opmed 完成 4500 万美元 B 轮融资",
		});
	});
});

describe("asking for the investors' list", () => {
	it("takes audience=vc without topics", () => {
		expect(parseTopStoriesQuery({ audience: "vc" }).audience).toBe("vc");
		expect(() =>
			parseTopStoriesQuery({ audience: "vc", topics: "ai" })
		).toThrow("leave topics out");
		expect(() => parseTopStoriesQuery({ audience: "dev" })).toThrow();
	});

	it("shares one cached ranking with the daily board", () => {
		expect(isDailyRanking({ audience: "vc", lang: "zh", limit: 10 })).toBe(
			true
		);
		expect(
			isDailyRanking({ audience: "vc", lang: "zh", limit: 10, window: "7d" })
		).toBe(false);
	});
});

function seed(d1: SqliteD1) {
	const seconds = (ms: number) => Math.floor(ms / 1000);
	const published = seconds(NOW - 3 * HOUR);
	const rows: [string, string, string, string, number][] = [
		[
			"ev-round",
			"hardware",
			"techcrunch",
			"Acme raises $40M Series B to build robot hands",
			80,
		],
		[
			"ev-frog",
			"biotech",
			"techmeme",
			"A new species of frog found in Peru",
			300,
		],
		[
			"ev-margin",
			"hardware",
			"toms-hardware",
			"Seagate says gross margins hit 60% as HDD prices keep rising",
			160,
		],
	];
	for (const [eventId, topic, sourceId, title, score] of rows) {
		const itemId = `${eventId}-item`;
		const url = `https://news.example.com/${eventId}`;
		d1.database
			.query(
				"INSERT INTO source_item (source_id,item_id,generation,url,title,rank,published_at,fetched_at,last_seen_at,content_hash) VALUES (?,?,1,?,?,1,?,?,?,'h')"
			)
			.run(sourceId, itemId, url, title, published, published, published);
		d1.database
			.query(
				"INSERT INTO trend_event (event_id,topic_id,title,summary,score,source_count,first_seen_at,last_seen_at,primary_source_id,primary_item_id,updated_at) VALUES (?,?,?,NULL,?,1,?,?,?,?,0)"
			)
			.run(
				eventId,
				topic,
				title,
				score,
				published,
				published,
				sourceId,
				itemId
			);
		d1.database
			.query(
				"INSERT INTO trend_event_source_item (event_id,source_id,item_id,is_primary,merge_confidence,created_at) VALUES (?,?,?,1,100,0)"
			)
			.run(eventId, sourceId, itemId);
		d1.database
			.query(
				"INSERT INTO trend_event_topic (event_id,topic_id,created_at) VALUES (?,?,0)"
			)
			.run(eventId, topic);
	}
}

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

describe("getTopStories for investors", () => {
	it("ranks every topic for investors and lists the deals", async () => {
		const result = await withDatabase(() =>
			getTopStories({ audience: "vc", lang: "en", now: NOW })
		);
		expect(result.audience).toBe("vc");
		// The frog is left out; the round's size lifts it over the margins.
		expect(result.stories.map((story) => story.id)).toEqual([
			"ev-round",
			"ev-margin",
		]);
		expect(result.deals).toEqual([
			expect.objectContaining({
				amountUsd: 40e6,
				id: "ev-round",
				kind: "funding",
				primarySource: expect.objectContaining({ name: "TechCrunch" }),
			}),
		]);
		expect(result.ranking).toContain("audience=vc");
		expect(result.topics).toEqual([]);
	});

	it("leaves deals out of ordinary lists", async () => {
		const result = await withDatabase(() =>
			getTopStories({ lang: "en", now: NOW, topics: ["hardware"] })
		);
		expect(result.deals).toBeUndefined();
		expect(result.audience).toBeUndefined();
	});
});

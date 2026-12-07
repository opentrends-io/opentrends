import { describe, expect, test } from "bun:test";

import type { CitedItem } from "../services/get-trends-summary";
import type { NewsItem, TopicPreset, TrendsPageData } from "../types";

function setServerEnv(): void {
	process.env.BETTER_AUTH_SECRET = "x".repeat(32);
	process.env.BETTER_AUTH_URL = "http://localhost:3000";
	process.env.CORS_ORIGIN = "http://localhost:3001";
	process.env.LLM_BASE_URL = "https://example.com/v1";
	process.env.LLM_MODEL = "test-model";
	process.env.TRENDS_REFRESH_SCHEDULER = "disabled";
}

const LINE_SOURCE_RE = /^\[\d+\] \[([^\]]+)\]/;
const NOW = Date.UTC(2026, 11, 5, 12);
const HOUR_MS = 60 * 60 * 1000;
const topic: TopicPreset = { sections: [], title: "AI" };

// Twenty sources with four items each, laid out the way a topic page lists
// them: every source's items together, sources in preset order.
function twentySourcePage(): TrendsPageData {
	const words = [
		"alpha",
		"bravo",
		"charlie",
		"delta",
		"echo",
		"foxtrot",
		"golf",
		"hotel",
		"india",
		"juliet",
		"kilo",
		"lima",
		"mike",
		"november",
		"oscar",
		"papa",
		"quebec",
		"romeo",
		"sierra",
		"tango",
	];
	return {
		description: "",
		id: "ai",
		sections: [
			{
				id: "news",
				sources: words.map((word, sourceIndex) => ({
					homeUrl: "https://example.com",
					items: [0, 1, 2, 3].map(
						(depth): NewsItem => ({
							fetchedAt: NOW,
							id: `${word}-${depth}`,
							publishedAt: NOW - (depth * 4 + sourceIndex / 10) * HOUR_MS,
							sourceId: `outlet-${word}`,
							title: `${word} ${["pelican", "walrus", "otter", "heron"][depth]} report`,
							url: `https://example.com/${word}/${depth}`,
						})
					),
					sourceId: `outlet-${word}`,
					status: "ok",
					title: `Outlet ${word}`,
				})),
				title: "News",
			},
		],
		title: "AI",
		updatedAt: NOW,
	} as unknown as TrendsPageData;
}

function cite(
	n: number,
	sourceId: string,
	source: string,
	title: string,
	hoursAgo = 1,
	extra: Partial<NewsItem> = {}
): CitedItem {
	return {
		item: {
			fetchedAt: NOW,
			id: `${sourceId}-${n}`,
			publishedAt: NOW - hoursAgo * HOUR_MS,
			sourceId,
			title,
			url: `https://example.com/${sourceId}/${n}`,
			...extra,
		},
		n,
		source,
	};
}

describe("digest candidate layout", () => {
	test("interleaves sources instead of listing each source's items together", async () => {
		setServerEnv();
		const { buildPrompt, collectCitedItems } = await import(
			"../services/get-trends-summary"
		);
		const { arrangeCitedItems } = await import("../services/digest-candidates");
		const selected = collectCitedItems(twentySourcePage(), NOW);

		// The old failure mode: numbers 1-4 all one outlet, 5-8 the next…
		expect(selected.slice(0, 4).map((entry) => entry.source)).toEqual(
			new Array(4).fill("Outlet alpha")
		);

		const arranged = arrangeCitedItems(selected);
		expect(arranged).toHaveLength(80);
		expect(arranged.map((entry) => entry.n)).toEqual(
			Array.from({ length: 80 }, (_, index) => index + 1)
		);
		// Every source's first item before any source's second.
		for (let round = 0; round < 4; round += 1) {
			const slice = arranged.slice(round * 20, round * 20 + 20);
			expect(new Set(slice.map((entry) => entry.source)).size).toBe(20);
			expect(slice.every((entry) => entry.item.id.endsWith(`-${round}`))).toBe(
				true
			);
		}
		// Within a round, newer first; preset order no longer decides.
		const firstRound = arranged.slice(0, 20).map((entry) => entry.item);
		const times = firstRound.map((item) => item.publishedAt ?? 0);
		expect(times).toEqual([...times].sort((a, b) => b - a));

		const prompt = buildPrompt(topic, arranged);
		const sourcesInOrder = prompt
			.split("\n")
			.filter((line) => line.startsWith("["))
			.slice(0, 20)
			.map((line) => LINE_SOURCE_RE.exec(line)?.[1]);
		expect(new Set(sourcesInOrder).size).toBe(20);
		expect(prompt).toContain("in no particular order");
	});

	test("lists reports of one story together, led by the official announcement", async () => {
		setServerEnv();
		const { buildPrompt } = await import("../services/get-trends-summary");
		const { arrangeCitedItems, storyHintKey } = await import(
			"../services/digest-candidates"
		);
		const cited = [
			cite(
				1,
				"the-verge-ai",
				"The Verge AI",
				"Gadget roundup for the holidays"
			),
			cite(
				2,
				"techcrunch-ai",
				"TechCrunch AI",
				"Anthropic publishes compute numbers"
			),
			cite(3, "the-decoder", "The Decoder", "Lab discloses training budget", 2),
			cite(
				4,
				"anthropic-research",
				"Anthropic Research",
				"Measuring model capabilities for pacing the frontier",
				5
			),
		];
		const hints = new Map([
			[
				storyHintKey("techcrunch-ai", "techcrunch-ai-2"),
				{ eventId: "e1", outlets: 4 },
			],
			[
				storyHintKey("the-decoder", "the-decoder-3"),
				{ eventId: "e1", outlets: 4 },
			],
		]);
		// The official post is tied to the coverage by its title.
		cited[3] = {
			...cited[3],
			item: {
				...cited[3].item,
				title: "Anthropic publishes compute numbers for pacing the frontier",
			},
		} as CitedItem;

		const arranged = arrangeCitedItems(cited, hints);
		const story = arranged.filter((entry) => entry.story?.outlets === 4);
		expect(story.map((entry) => entry.item.sourceId)).toEqual([
			"anthropic-research",
			"techcrunch-ai",
			"the-decoder",
		]);
		expect(story.map((entry) => entry.n)).toEqual([1, 2, 3]);
		expect(story.every((entry) => entry.story?.lead === 1)).toBe(true);

		const lines = buildPrompt(topic, arranged)
			.split("\n")
			.filter((line) => line.startsWith("["));
		expect(lines).toHaveLength(2);
		expect(lines[0]).toStartWith("[1] [Anthropic Research, official]");
		expect(lines[0]).toContain(
			`also [2] TechCrunch AI: ${arranged[1]?.item.title}`
		);
		expect(lines[0]).toContain(`[3] The Decoder: ${arranged[2]?.item.title}`);
		expect(lines[1]).toStartWith("[4] [The Verge AI]");
	});

	test("groups same-story headlines by title, but never one outlet with itself", async () => {
		setServerEnv();
		const { arrangeCitedItems } = await import("../services/digest-candidates");
		const filler = Array.from({ length: 12 }, (_, index) =>
			cite(
				10 + index,
				`filler-${index}`,
				`Filler ${index}`,
				`Unrelated ${index} story`
			)
		);
		const cited = [
			cite(
				1,
				"techcrunch-ai",
				"TechCrunch AI",
				"Nvidia delays its 10-Q filing after SEC questions"
			),
			cite(
				2,
				"techcrunch",
				"TechCrunch",
				"Nvidia delays 10-Q filing, TechCrunch hears"
			),
			cite(
				3,
				"the-register",
				"The Register",
				"Nvidia delays 10-Q filing amid SEC probe"
			),
			...filler,
		];
		const arranged = arrangeCitedItems(cited);
		const nvidia = arranged.filter((entry) =>
			entry.item.title.includes("Nvidia")
		);
		const register = nvidia.find((entry) => entry.source === "The Register");
		const tcAi = nvidia.find((entry) => entry.source === "TechCrunch AI");
		const tc = nvidia.find((entry) => entry.source === "TechCrunch");
		// The Register's report joins the first TechCrunch line...
		expect(register?.story?.lead).toBe(tcAi?.story?.lead);
		expect(tcAi?.story?.outlets).toBe(2);
		// ...but TechCrunch's second section feed is not a second outlet.
		expect(tc?.story?.lead).toBe(tc?.n);
	});

	test("puts a story more outlets reported ahead of single reports", async () => {
		setServerEnv();
		const { arrangeCitedItems, storyHintKey } = await import(
			"../services/digest-candidates"
		);
		const cited = [
			cite(1, "outlet-a", "A", "Newest single report", 1),
			cite(2, "outlet-b", "B", "Older widely reported story", 6),
		];
		const hints = new Map([
			[storyHintKey("outlet-b", "outlet-b-2"), { eventId: "e9", outlets: 5 }],
		]);
		const arranged = arrangeCitedItems(cited, hints);
		expect(arranged.map((entry) => entry.source)).toEqual(["B", "A"]);
		expect(arranged[0]?.story?.outlets).toBe(5);
	});

	test("drops a second copy of the same article from another section feed", async () => {
		setServerEnv();
		const { arrangeCitedItems } = await import("../services/digest-candidates");
		const shared = { url: "https://techcrunch.com/nvidia" };
		const arranged = arrangeCitedItems([
			cite(1, "techcrunch", "TechCrunch", "Nvidia story", 1, shared),
			cite(2, "techcrunch-ai", "TechCrunch AI", "Nvidia story", 1, shared),
			cite(3, "outlet-c", "C", "Other story"),
		]);
		expect(arranged.map((entry) => entry.source)).toEqual(["TechCrunch", "C"]);
		expect(arranged.map((entry) => entry.n)).toEqual([1, 2]);
	});
});

describe("source spread guard", () => {
	function candidates(outlets: number, perOutlet: number): CitedItem[] {
		const cited: CitedItem[] = [];
		for (let depth = 0; depth < perOutlet; depth += 1) {
			for (let outlet = 0; outlet < outlets; outlet += 1) {
				cited.push(
					cite(
						cited.length + 1,
						`outlet-${outlet}`,
						`Outlet ${outlet}`,
						`Story ${outlet}-${depth}`
					)
				);
			}
		}
		return cited;
	}

	function digest(numbers: number[]): string {
		return numbers
			.map((n, index) => `${index + 1}. **Takeaway ${n}** — reason [${n}]`)
			.join("\n");
	}

	test("rejects ten entries led by three of twenty outlets", async () => {
		setServerEnv();
		const { assessSourceSpread, sourceSpreadRetryNote } = await import(
			"../services/digest-candidates"
		);
		const cited = candidates(20, 4);
		// Numbers 1-3 are outlets 0-2's first items, 21-23 their second…
		const spread = assessSourceSpread(
			digest([1, 2, 3, 21, 22, 23, 41, 42, 43, 61]),
			cited
		);
		expect(spread.ok).toBe(false);
		expect(spread.leadOutlets).toBe(3);
		expect(spread.availableOutlets).toBe(20);
		expect(spread.busiestOutlet).toEqual({ entries: 4, name: "Outlet 0" });
		expect(sourceSpreadRetryNote(spread)).toContain("only 3 of the 20 outlets");
	});

	test("rejects one outlet leading five entries even with others present", async () => {
		setServerEnv();
		const { assessSourceSpread } = await import(
			"../services/digest-candidates"
		);
		const cited = candidates(20, 6);
		const spread = assessSourceSpread(
			digest([1, 21, 41, 61, 81, 2, 3, 4, 5, 6]),
			cited
		);
		expect(spread.leadOutlets).toBe(6);
		expect(spread.ok).toBe(false);
	});

	test("accepts a spread digest, a thin one, and a topic with few outlets", async () => {
		setServerEnv();
		const { assessSourceSpread } = await import(
			"../services/digest-candidates"
		);
		const cited = candidates(20, 4);
		expect(
			assessSourceSpread(digest([1, 2, 3, 4, 5, 21, 22, 23, 6, 7]), cited).ok
		).toBe(true);
		expect(assessSourceSpread(digest([1, 21, 41, 61]), cited).ok).toBe(true);
		const fewOutlets = candidates(3, 6);
		expect(
			assessSourceSpread(digest([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), fewOutlets).ok
		).toBe(true);
	});

	test("counts section feeds of one publisher as one outlet", async () => {
		setServerEnv();
		const { assessSourceSpread } = await import(
			"../services/digest-candidates"
		);
		const cited = [
			...candidates(10, 2),
			cite(21, "techcrunch", "TechCrunch", "TC one"),
			cite(22, "techcrunch-ai", "TechCrunch AI", "TC two"),
			cite(23, "techcrunch-robotics", "TechCrunch Robotics", "TC three"),
		];
		const spread = assessSourceSpread(
			digest([21, 22, 23, 1, 2, 3, 4, 5, 6, 7]),
			cited
		);
		expect(spread.busiestOutlet?.entries).toBe(3);
		expect(spread.leadOutlets).toBe(8);
	});
});

describe("citation details", () => {
	test("describes the cited items and leaves the rest slim", async () => {
		setServerEnv();
		const { describeCitedNumbers } = await import(
			"../services/get-trends-summary"
		);
		const cited: CitedItem[] = [
			{
				...cite(1, "anthropic-news", "Anthropic News", "Translated title", 3, {
					original: { title: "Original headline" },
				}),
				story: { lead: 1, outlets: 3 },
			},
			cite(2, "techcrunch-ai", "TechCrunch AI", "Not cited"),
			cite(3, "hackernews", "Hacker News", "No publish time", 1, {
				fetchedAt: Date.UTC(2026, 11, 5, 9),
				publishedAt: undefined,
			}),
		];
		const citations = describeCitedNumbers(
			"1. **One** — reason [1]\n2. **Two** — reason [3]",
			cited
		);
		expect(citations[0]).toEqual({
			n: 1,
			official: true,
			outlets: 3,
			publishedAt: "2026-12-05T09:00:00.000Z",
			source: "Anthropic News",
			sourceId: "anthropic-news",
			title: "Original headline",
			topic: "ai",
			url: "https://example.com/anthropic-news/1",
		});
		expect(citations[1]).toEqual({
			n: 2,
			topic: "ai",
			url: "https://example.com/techcrunch-ai/2",
		});
		expect(citations[2]?.fetchedAt).toBe("2026-12-05T09:00:00.000Z");
		expect(citations[2]?.publishedAt).toBeUndefined();
		expect(citations[2]?.source).toBe("Hacker News");
	});

	test("a digest from an older prompt version is not current", async () => {
		setServerEnv();
		const { hasCurrentSummaryPromptVersion } = await import(
			"../services/get-trends-summary"
		);
		expect(hasCurrentSummaryPromptVersion("Prompt version: top10-v4\n")).toBe(
			false
		);
		expect(hasCurrentSummaryPromptVersion("Prompt version: top10-v5\n")).toBe(
			true
		);
	});
});

describe("story hint queries", () => {
	test("only asks about clustered sources, within D1's parameter limit", async () => {
		setServerEnv();
		const { chunkSourceItems } = await import("../services/digest-story-hints");
		const cited = [
			...Array.from({ length: 70 }, (_, index) =>
				cite(index + 1, "techcrunch-ai", "TechCrunch AI", `Story ${index}`)
			),
			...Array.from({ length: 30 }, (_, index) =>
				cite(index + 71, "the-verge-ai", "The Verge AI", `Story ${index}`)
			),
			cite(101, "anthropic-news", "Anthropic News", "Official post"),
			cite(102, "hackernews", "Hacker News", "Community post"),
		];
		const chunks = chunkSourceItems(cited, 90);
		const asked = chunks.flat();
		expect(asked.some((entry) => entry.sourceId === "hackernews")).toBe(false);
		// Official channels are clustered with the press.
		expect(asked.some((entry) => entry.sourceId === "anthropic-news")).toBe(
			true
		);
		expect(
			asked.reduce((total, entry) => total + entry.itemIds.length, 0)
		).toBe(101);
		for (const chunk of chunks) {
			const params = chunk.reduce(
				(total, entry) => total + entry.itemIds.length + 1,
				0
			);
			expect(params).toBeLessThanOrEqual(90);
		}
	});
});

test("a valid Engadget number is not supporting evidence for the OpenAI network report", async () => {
	setServerEnv();
	const { corroboratingCitations } = await import(
		"../services/digest-candidates"
	);
	const { enforceDigestCitations } = await import("../services/digest-json");
	const entries = [
		cite(
			7,
			"the-decoder",
			"The Decoder",
			"OpenAI breaks simulated networks with an unreleased model"
		),
		cite(
			32,
			"engadget",
			"Engadget",
			"YouTube cuts off AI music from subscription revenue"
		),
		cite(
			9,
			"reuters",
			"Reuters",
			"OpenAI tests simulated networks with a frontier model"
		),
	].map((e) => ({ ...e, story: { lead: 7, outlets: 3 } }));
	const markdown =
		"1. **OpenAI tests network security** [7][32][9]\n2. AI music revenue changes [32]\n3. Further reporting [9]";
	expect(
		enforceDigestCitations(
			markdown,
			entries.map((e) => ({ n: e.n, url: e.item.url })),
			corroboratingCitations(entries)
		)?.text
	).toContain("network security** [7][9]\n");
});

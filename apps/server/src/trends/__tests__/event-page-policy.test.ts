import { describe, expect, it } from "bun:test";

import type {
	EventPageContent,
	EventPageRevision,
} from "../services/event-page-model";
import {
	autopublishSettings,
	EVENT_PAGE_DAILY_CAP,
	type ExistingPage,
	hasEnoughMaterial,
	isNearDuplicate,
	planPublishing,
	planRefresh,
	publishDay,
	qualityGate,
	type StoryCandidate,
	slugForPage,
	storyIneligibility,
} from "../services/event-page-policy";

const NOW = Date.parse("2026-12-05T04:00:00.000Z");
const HOUR = 3_600_000;

function story(overrides: Partial<StoryCandidate> = {}): StoryCandidate {
	return {
		eventId: "event-1",
		firstSeenAt: new Date(NOW - 10 * HOUR).toISOString(),
		heat: 2,
		lastSeenAt: new Date(NOW - HOUR).toISOString(),
		score: 240,
		sources: [
			{ sourceId: "techcrunch" },
			{ sourceId: "the-decoder" },
			{ sourceId: "gizmodo" },
		],
		title: "OpenAI Has a New North Star, and It’s Not More Users",
		...overrides,
	};
}

function page(overrides: Partial<ExistingPage> = {}): ExistingPage {
	return {
		createdAt: new Date(NOW - 5 * HOUR).toISOString(),
		eventIds: ["event-old"],
		origin: "auto",
		publishers: ["techcrunch", "wired"],
		title: "Some older story about a different company",
		...overrides,
	};
}

const ON = { dailyLimit: EVENT_PAGE_DAILY_CAP, enabled: true };

describe("story page switch and cap", () => {
	it("is off unless EVENT_PAGES_AUTOPUBLISH is exactly true", () => {
		expect(autopublishSettings({}).enabled).toBe(false);
		expect(
			autopublishSettings({ EVENT_PAGES_AUTOPUBLISH: "false" }).enabled
		).toBe(false);
		expect(
			autopublishSettings({ EVENT_PAGES_AUTOPUBLISH: "true" }).enabled
		).toBe(true);
	});

	it("lets the daily limit lower the cap but never raise it", () => {
		expect(autopublishSettings({}).dailyLimit).toBe(EVENT_PAGE_DAILY_CAP);
		expect(autopublishSettings({ EVENT_PAGES_DAILY_LIMIT: 3 }).dailyLimit).toBe(
			3
		);
		expect(
			autopublishSettings({ EVENT_PAGES_DAILY_LIMIT: 40 }).dailyLimit
		).toBe(EVENT_PAGE_DAILY_CAP);
	});

	it("counts days in UTC+8", () => {
		expect(publishDay("2026-12-04T15:59:00.000Z")).toBe("2026-12-04");
		expect(publishDay("2026-12-04T16:00:00.000Z")).toBe("2026-12-05");
	});
});

describe("which stories may get a page", () => {
	it("accepts a fresh story from three outlets with a major one", () => {
		expect(storyIneligibility(story(), NOW)).toBeNull();
	});

	it("counts section feeds of one publisher once", () => {
		const twoPublishers = story({
			sources: [
				{ sourceId: "techcrunch" },
				{ sourceId: "techcrunch-ai" },
				{ sourceId: "gizmodo" },
			],
		});
		expect(storyIneligibility(twoPublishers, NOW)).toBe("too_few_publishers");
	});

	it("needs a first-hand source or a major outlet", () => {
		const minor = story({
			sources: [
				{ sourceId: "gizmodo" },
				{ sourceId: "toms-hardware" },
				{ sourceId: "solidot" },
			],
		});
		expect(storyIneligibility(minor, NOW)).toBe("no_trusted_source");
	});

	it("skips stories past their moment and stories still settling", () => {
		expect(
			storyIneligibility(
				story({ firstSeenAt: new Date(NOW - 73 * HOUR).toISOString() }),
				NOW
			)
		).toBe("too_old");
		expect(
			storyIneligibility(
				story({ firstSeenAt: new Date(NOW - HOUR).toISOString() }),
				NOW
			)
		).toBe("too_new");
	});

	it("skips shopping posts and stub titles", () => {
		expect(
			storyIneligibility(
				story({ title: "Best Prime Day deals on AI gadgets" }),
				NOW
			)
		).toBe("promotional");
		expect(storyIneligibility(story({ title: "Nvidia" }), NOW)).toBe(
			"weak_title"
		);
	});

	it("skips stories headed by a list or how-to (2026-12-07 plan)", () => {
		expect(
			storyIneligibility(
				story({ title: "5 cool apps you should try out on your iPhone Duo" }),
				NOW
			)
		).toBe("service_piece");
	});
});

describe("near-duplicate stories", () => {
	// Real titles from 2026-12-05: clustering split the Jensen Huang
	// hearing into several events.
	const hearing = {
		publishers: [
			"toms-hardware",
			"techcrunch",
			"wired",
			"engadget",
			"gizmodo",
			"the-verge",
			"ars-technica",
		],
		title:
			"“Unbelievable”: Jensen Huang’s biggest stumbles at the Senate hearing",
	};

	it("treats another angle on the same story by the same outlets as one", () => {
		expect(
			isNearDuplicate(hearing, {
				publishers: ["techcrunch", "gizmodo", "engadget", "wired", "the-verge"],
				title: "Trump is flip-flopping on Jensen Huang — or is he?",
			})
		).toBe(true);
		expect(
			isNearDuplicate(hearing, {
				publishers: ["engadget", "the-verge"],
				title: "Jensen Huang’s testimony does not compute",
			})
		).toBe(true);
	});

	it("keeps different stories about the same company apart", () => {
		expect(
			isNearDuplicate(
				{
					publishers: ["the-decoder", "techcrunch", "gizmodo"],
					title: "OpenAI Has a New North Star, and It’s Not More Users",
				},
				{
					publishers: ["wired", "the-verge"],
					title: "New Human Rights Complaint Targets OpenAI’s Emissions",
				}
			)
		).toBe(false);
	});
});

describe("the daily plan", () => {
	it("picks the hottest eligible stories up to the cap", () => {
		const titles = [
			"Apple delays its smart home display again",
			"DoorDash confirms data was lost in breach",
			"TSMC adds $100B to its Arizona factory",
			"YouTube cuts AI music from subscription revenue",
			"Chrome will stop trusting popular HTTPS certificates",
			"Meta blocks unlabeled synthetic content on Instagram",
			"Tesla chair cools SpaceX merger talk",
			"Amazon bans toys that taught kids about knives",
		];
		const stories = titles.map((title, index) =>
			story({ eventId: `event-${index}`, heat: index, title })
		);
		const plan = planPublishing({
			eventsWithPagedReports: new Set(),
			now: NOW,
			pages: [],
			settings: ON,
			stories,
		});
		expect(plan.picks.map((pick) => pick.eventId)).toEqual([
			"event-7",
			"event-6",
			"event-5",
			"event-4",
			"event-3",
		]);
	});

	it("subtracts today's published pages and stops at twice the cap in attempts", () => {
		const published = Array.from({ length: 3 }, (_, index) =>
			page({
				eventIds: [`old-${index}`],
				publishedAt: new Date(NOW - HOUR).toISOString(),
				title: `Unrelated older page ${index} zebra${index}`,
			})
		);
		const plan = planPublishing({
			eventsWithPagedReports: new Set(),
			now: NOW,
			pages: published,
			settings: { dailyLimit: 3, enabled: true },
			stories: [story()],
		});
		expect(plan.remaining).toBe(0);
		expect(plan.picks).toEqual([]);

		const failures = Array.from({ length: 6 }, (_, index) =>
			page({
				eventIds: [`failed-${index}`],
				title: `Failed ${index} yak${index}`,
			})
		);
		expect(
			planPublishing({
				eventsWithPagedReports: new Set(),
				now: NOW,
				pages: failures,
				settings: { dailyLimit: 3, enabled: true },
				stories: [story()],
			}).remaining
		).toBe(0);
	});

	it("never gives a story a second page", () => {
		const plan = planPublishing({
			eventsWithPagedReports: new Set(["event-2"]),
			now: NOW,
			pages: [
				page({ eventIds: ["event-1"] }),
				page({
					eventIds: ["event-x"],
					publishers: ["techcrunch", "the-decoder", "gizmodo"],
					title: "OpenAI’s new north star is revenue, not users",
				}),
			],
			settings: ON,
			stories: [
				story({ eventId: "event-1" }),
				story({ eventId: "event-2" }),
				story({ eventId: "event-3" }),
			],
		});
		expect(plan.considered.map((entry) => entry.reason)).toEqual([
			"already_paged",
			"already_paged",
			"duplicate",
		]);
		expect(plan.picks).toEqual([]);
	});

	it("does not pick two halves of one split story in the same run", () => {
		const plan = planPublishing({
			eventsWithPagedReports: new Set(),
			now: NOW,
			pages: [],
			settings: ON,
			stories: [
				story({
					eventId: "a",
					heat: 3,
					sources: [
						{ sourceId: "techcrunch" },
						{ sourceId: "wired" },
						{ sourceId: "gizmodo" },
					],
					title:
						"Nvidia CEO Jensen Huang blamed supply chain leakages for chip smuggling",
				}),
				story({
					eventId: "b",
					heat: 2,
					sources: [
						{ sourceId: "techcrunch" },
						{ sourceId: "wired" },
						{ sourceId: "engadget" },
					],
					title: "Jensen Huang’s Senate testimony on Nvidia chip smuggling",
				}),
			],
		});
		expect(plan.picks.map((pick) => pick.eventId)).toEqual(["a"]);
		expect(plan.considered[1]?.reason).toBe("duplicate");
	});
});

describe("material to write from", () => {
	it("needs text from at least two outlets and enough of it", () => {
		const long = "x".repeat(900);
		expect(
			hasEnoughMaterial([
				{ excerpt: long, sourceId: "techcrunch" },
				{ excerpt: long, sourceId: "wired" },
				{ sourceId: "gizmodo" },
			])
		).toBe(true);
		expect(
			hasEnoughMaterial([
				{ excerpt: long, sourceId: "techcrunch" },
				{ excerpt: long, sourceId: "techcrunch-ai" },
				{ description: "short", sourceId: "gizmodo" },
			])
		).toBe(false);
	});
});

const WORDS = (n: number) => Array.from({ length: n }, () => "word").join(" ");
const HAN = (n: number) => "字".repeat(n);

function en(overrides: Partial<EventPageContent> = {}): EventPageContent {
	return {
		description: "OpenAI is now judged on revenue rather than users.",
		divergence: WORDS(200),
		faq: [
			{ answer: WORDS(80), question: "What is OpenAI's new goal?" },
			{ answer: WORDS(80), question: "Did OpenAI miss its target?" },
			{ answer: WORDS(80), question: "How many users does ChatGPT have?" },
		],
		headline: "OpenAI revenue: the company now measures itself by revenue",
		summary: WORDS(200),
		timeline: [
			{ date: "2026-12-04", sourceUrls: ["https://a.test/1"], text: WORDS(20) },
			{ date: "2026-12-05", sourceUrls: ["https://b.test/1"], text: WORDS(20) },
		],
		title: "OpenAI revenue: a new north star",
		...overrides,
	};
}

function zh(overrides: Partial<EventPageContent> = {}): EventPageContent {
	return en({
		description: "OpenAI 改以收入衡量自己。",
		divergence: HAN(300),
		faq: [
			{ answer: HAN(120), question: "OpenAI 的新目标是什么？" },
			{ answer: HAN(120), question: "OpenAI 没达到目标吗？" },
			{ answer: HAN(120), question: "ChatGPT 有多少用户？" },
		],
		headline: "OpenAI revenue：收入成为新北极星",
		summary: HAN(300),
		timeline: [
			{ date: "2026-12-04", sourceUrls: ["https://a.test/1"], text: HAN(40) },
			{ date: "2026-12-05", sourceUrls: ["https://b.test/1"], text: HAN(40) },
		],
		title: "OpenAI revenue：新北极星",
		...overrides,
	});
}

function revision(
	overrides: Partial<EventPageRevision> = {}
): EventPageRevision {
	const source = (publisher: string, url: string) => ({
		publishedAt: "2026-12-04T11:00:00.000Z",
		publisher,
		publisherName: publisher,
		sourceId: publisher,
		title: "headline",
		url,
	});
	return {
		content: { en: en(), zh: zh() },
		eventIds: ["event-1"],
		firstReportedAt: "2026-12-04T11:00:00.000Z",
		generatedAt: "2026-12-05T04:00:00.000Z",
		lastReportedAt: "2026-12-05T01:00:00.000Z",
		sources: [
			source("the-decoder", "https://a.test/1"),
			source("techcrunch", "https://b.test/1"),
			source("gizmodo", "https://c.test/1"),
		],
		topicIds: ["ai"],
		...overrides,
	};
}

describe("the quality gate", () => {
	it("publishes a complete page in both languages", () => {
		const gate = qualityGate(revision(), "openai revenue");
		expect(gate.errors).toEqual([]);
		expect(gate.publishable).toBe(true);
		expect(gate.langs).toEqual(["en", "zh"]);
	});

	it("publishes English only when the Chinese edition is untranslated", () => {
		const gate = qualityGate(
			revision({
				content: {
					en: en(),
					zh: zh({
						divergence: WORDS(300),
						summary: `${HAN(250)} ${WORDS(250)}`,
					}),
				},
			}),
			"openai revenue"
		);
		expect(gate.publishable).toBe(true);
		expect(gate.langs).toEqual(["en"]);
		expect(gate.warnings).toContain("zh_unpublished:zh_language");
	});

	it("refuses model refusals and boilerplate", () => {
		const gate = qualityGate(
			revision({
				content: {
					en: en({
						summary: `I'm sorry, but based on the provided reports ${WORDS(200)}`,
					}),
					zh: zh(),
				},
			}),
			"openai revenue"
		);
		expect(gate.publishable).toBe(false);
		expect(gate.errors).toContain("en_boilerplate");
		expect(gate.langs).toEqual([]);
	});

	it("reads 'as an AI-enabled hack' as prose, not a refusal", () => {
		for (const [summary, refused] of [
			[`Engadget described it as an AI-enabled hack. ${WORDS(200)}`, false],
			[`Analysts see it as an AI arms race. ${WORDS(200)}`, false],
			[`As an AI, I can summarise this. ${WORDS(200)}`, true],
			[`As an AI language model, here it is. ${WORDS(200)}`, true],
		] as const) {
			const gate = qualityGate(
				revision({ content: { en: en({ summary }), zh: zh() } }),
				"openai revenue"
			);
			expect(gate.errors.includes("en_boilerplate")).toBe(refused);
		}
	});

	it("refuses a summary that is too thin or too long", () => {
		expect(
			qualityGate(
				revision({ content: { en: en({ summary: WORDS(60) }), zh: zh() } }),
				"openai revenue"
			).errors
		).toContain("en_summary_length");
	});

	it("needs three outlets with names and dates", () => {
		const undated = revision();
		undated.sources = undated.sources.map(
			({ publishedAt: _, ...rest }) => rest
		);
		const gate = qualityGate(undated, "openai revenue");
		expect(gate.publishable).toBe(false);
		expect(gate.errors).toContain("dated_sources");
	});

	it("refuses Chinese text in the English edition", () => {
		const gate = qualityGate(
			revision({
				content: {
					en: en({ divergence: `${WORDS(100)} ${HAN(200)}` }),
					zh: zh(),
				},
			}),
			"openai revenue"
		);
		expect(gate.errors).toContain("en_language");
	});
});

describe("story page slugs", () => {
	it("uses the keyword, then the title, and never reuses a slug", () => {
		expect(slugForPage("OpenAI revenue", "x", new Set())).toBe(
			"openai-revenue"
		);
		expect(
			slugForPage("openai revenue", "x", new Set(["openai-revenue"]))
		).toBe("openai-revenue-2");
		expect(
			slugForPage(
				"苹果年度应用",
				"Apple’s Annual App Release: AI Takes a Back Seat",
				new Set()
			)
		).toBe("apple-annual-app-release-ai-takes-back-seat");
	});
});

describe("refreshing a page when more outlets report", () => {
	const entry = {
		createdAt: new Date(NOW - 30 * HOUR).toISOString(),
		origin: "auto" as const,
		publishers: ["techcrunch", "the-decoder", "gizmodo"],
		refreshCount: 0,
		reports: [{ url: "https://a.test/1" }],
		slug: "openai-revenue",
		summary: { updatedAt: new Date(NOW - 20 * HOUR).toISOString() },
		updatedAt: new Date(NOW - 20 * HOUR).toISOString(),
	};
	const links = [{ eventId: "event-9", url: "https://a.test/1" }];
	const grown = story({
		eventId: "event-9",
		sources: [
			{ sourceId: "techcrunch" },
			{ sourceId: "wired" },
			{ sourceId: "the-verge-ai" },
		],
	});

	it("refreshes when two new outlets have reported", () => {
		expect(
			planRefresh({ entries: [entry], links, now: NOW, stories: [grown] })
		).toEqual({
			eventIds: ["event-9"],
			newPublishers: ["the-verge", "wired"],
			slug: "openai-revenue",
		});
	});

	it("waits twelve hours between generations and stops after two refreshes", () => {
		const recent = {
			...entry,
			summary: { updatedAt: new Date(NOW - 2 * HOUR).toISOString() },
		};
		expect(
			planRefresh({ entries: [recent], links, now: NOW, stories: [grown] })
		).toBeNull();
		expect(
			planRefresh({
				entries: [{ ...entry, refreshCount: 2 }],
				links,
				now: NOW,
				stories: [grown],
			})
		).toBeNull();
	});
});

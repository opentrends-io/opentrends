import { describe, expect, test } from "bun:test";

import { createShareRoutes, parseShareParams } from "../../routes/share";
import type { EventFeedItem } from "../services/event-feed";
import { TopicNotFoundError } from "../services/get-trends-page";
import {
	buildShareCard,
	fitHeadlineLines,
	otherOutletsLabel,
	qrCodeSvg,
	shareCardText,
	shareLandingUrl,
	shareSourceForRef,
} from "../services/share-daily-card";
import {
	type DailyShareDeps,
	type DailyShareSnapshot,
	type DailyShareStore,
	resolveDailySnapshot,
	SNAPSHOT_REFRESH_MS,
} from "../services/share-daily-service";
import type { DailyShareSource } from "../services/share-daily-source";
import {
	cleanShareText,
	type DailyShareStory,
	outletName,
	selectDailyShareStories,
	shareDateFor,
	titleSimilarity,
} from "../services/share-daily-stories";
import { fitText } from "../services/share-text-measure";

// 2026-12-05 12:00 in UTC+8.
const NOW = new Date("2026-12-05T04:00:00Z");
const HOUR = 3_600_000;

function item(
	overrides: Partial<EventFeedItem> & { eventId: string; title: string }
): EventFeedItem {
	return {
		firstSeenAt: new Date(NOW.getTime() - 2 * HOUR).toISOString(),
		lastSeenAt: new Date(NOW.getTime() - HOUR).toISOString(),
		primarySource: {
			sourceId: "techcrunch-ai",
			title: "TechCrunch · AI",
			url: `https://example.com/${overrides.eventId}`,
		},
		score: 100,
		sourceCount: 1,
		sources: [{ sourceId: "techcrunch-ai", title: "TechCrunch · AI" }],
		topicId: "ai",
		...overrides,
	};
}

function stories(count: number): DailyShareStory[] {
	return Array.from({ length: count }, (_, index) => ({
		id: `event-${index}`,
		outlets: ["Example"],
		publishedAt: NOW.toISOString(),
		score: 100 - index,
		sourceCount: 1 + (index % 3),
		sourceName: "Example",
		sourceUrl: `https://example.com/${index}`,
		title: `Story number ${index} about something`,
	}));
}

describe("daily share story selection", () => {
	test("keeps the last 36 hours, ranks by score, drops near-duplicates", () => {
		const picked = selectDailyShareStories(
			[
				item({ eventId: "low", score: 50, title: "Small model update ships" }),
				item({
					eventId: "old",
					lastSeenAt: new Date(NOW.getTime() - 40 * HOUR).toISOString(),
					score: 999,
					title: "An old story",
				}),
				item({
					eventId: "top",
					score: 300,
					sourceCount: 3,
					sources: [
						{ sourceId: "techcrunch-ai", title: "TechCrunch · AI" },
						{ sourceId: "techcrunch", title: "TechCrunch" },
						{ sourceId: "verge", title: "The Verge" },
						{ sourceId: "wired", title: "Wired · Science" },
					],
					title: "OpenAI ships a new model 🚀",
				}),
				item({
					eventId: "dupe",
					score: 200,
					title: "OpenAI ships a new model!",
				}),
			],
			NOW
		);
		expect(picked.map((story) => story.id)).toEqual(["top", "low"]);
		expect(picked[0]?.title).toBe("OpenAI ships a new model");
		expect(picked[0]?.sourceName).toBe("TechCrunch");
		expect(picked[0]?.outlets).toEqual(["TechCrunch", "The Verge", "Wired"]);
		expect(picked[0]?.sourceCount).toBe(3);
	});

	test("caps the list at ten", () => {
		const items = Array.from({ length: 14 }, (_, index) =>
			item({
				eventId: `e${index}`,
				score: index,
				// Distinct bigrams per title, so none counts as a near-duplicate.
				title: String.fromCharCode(65 + index).repeat(12),
			})
		);
		expect(selectDailyShareStories(items, NOW)).toHaveLength(10);
	});

	test("text helpers", () => {
		expect(cleanShareText("  Hello​  world 🎉 ")).toBe("Hello world");
		expect(outletName("The Verge · AI")).toBe("The Verge");
		expect(outletName("Solidot")).toBe("Solidot");
		expect(
			titleSimilarity("英伟达发布新芯片", "英伟达发布新芯片了")
		).toBeGreaterThan(0.8);
		expect(titleSimilarity("Apple", "Banana")).toBeLessThan(0.2);
	});

	test("the edition date is the UTC+8 calendar day", () => {
		expect(shareDateFor(new Date("2026-12-04T15:59:00Z"))).toBe("2026-12-04");
		expect(shareDateFor(new Date("2026-12-04T16:00:00Z"))).toBe("2026-12-05");
	});
});

describe("daily share card", () => {
	test("utm tags follow the platform ref", () => {
		expect(shareSourceForRef("xhs")).toBe("xiaohongshu");
		expect(shareSourceForRef("X")).toBe("x");
		expect(shareSourceForRef("evil<script>")).toBe("share_image");
		expect(shareSourceForRef(undefined)).toBe("share_image");
		const url = new URL(
			shareLandingUrl({
				content: "qr",
				lang: "zh",
				source: "jike",
				topic: "ai",
			})
		);
		expect(url.pathname).toBe("/zh/trends/ai");
		expect(url.searchParams.get("utm_source")).toBe("jike");
		expect(url.searchParams.get("utm_medium")).toBe("social");
		expect(url.searchParams.get("utm_campaign")).toBe("daily_digest");
		expect(url.searchParams.get("utm_content")).toBe("qr");
		expect(
			new URL(
				shareLandingUrl({ content: "qr", lang: "en", source: "x", topic: "ai" })
			).pathname
		).toBe("/trends/ai");
	});

	test("long text is cut at a whole character and ends in an ellipsis", () => {
		const tenPx = (value: string) => [...value].length * 10;
		expect(fitText("short", 100, tenPx)).toBe("short");
		const cut = fitText("一二三四五六七八九十十一", 60, tenPx);
		expect(cut).toBe("一二三四五…");
		expect(tenPx(cut)).toBeLessThanOrEqual(60);
		// No dangling separator before the ellipsis.
		expect(fitText("Alpha, beta gamma", 80, tenPx)).toBe("Alpha…");
	});

	test("wraps headlines with dollars and percentages intact", () => {
		const fit = (s: string, width: number) =>
			fitText(s, width, (v) => v.length);
		expect(fitHeadlineLines("OpenAI expects $50B in sales", 15, fit)).toEqual([
			"OpenAI expects",
			"$50B in sales",
		]);
		expect(
			fitHeadlineLines("IPO share up 10.5% on Nasdaq today", 14, fit)
		).toEqual(["IPO share up", "10.5% on…"]);
	});
	test("outlet labels", () => {
		expect(otherOutletsLabel(1, "en")).toBe("");
		expect(otherOutletsLabel(2, "en")).toBe("+1 outlet");
		expect(otherOutletsLabel(7, "en")).toBe("+6 outlets");
		expect(otherOutletsLabel(4, "zh")).toBe("另有 3 家报道");
	});

	test("QR code is an SVG of dark modules", () => {
		const svg = qrCodeSvg("https://opentrends.io/trends/ai?utm_source=x");
		expect(svg.startsWith("<svg")).toBe(true);
		expect(svg).toContain('fill="#000"');
	});

	test("every variant has the stories, and only qr has a QR image", () => {
		const input = {
			date: "2026-12-05",
			lang: "en" as const,
			source: "x",
			stories: stories(10),
			topic: "ai",
		};
		const imageCount = (variant: "brand" | "qr" | "url") =>
			JSON.stringify(buildShareCard({ ...input, variant })).split('"img"')
				.length - 1;
		// The logo is an image in every variant; qr adds the code.
		expect(imageCount("url")).toBe(1);
		expect(imageCount("brand")).toBe(1);
		expect(imageCount("qr")).toBe(2);
		const text = shareCardText({ ...input, variant: "url" });
		expect(text).toContain("…");
		expect(new Set(text).size).toBe(text.length);
	});
});

function memoryStore(): DailyShareStore & {
	images: Map<string, Uint8Array>;
	snapshots: Map<string, DailyShareSnapshot>;
} {
	const images = new Map<string, Uint8Array>();
	const snapshots = new Map<string, DailyShareSnapshot>();
	return {
		images,
		snapshots,
		getImage: (key) => Promise.resolve(images.get(key) ?? null),
		getSnapshot: (key) => Promise.resolve(snapshots.get(key) ?? null),
		putImage: (key, png) => {
			images.set(key, png);
			return Promise.resolve();
		},
		putSnapshot: (key, snapshot) => {
			snapshots.set(key, snapshot);
			return Promise.resolve();
		},
	};
}

function deps(options: {
	load?: () => Promise<DailyShareSource>;
	now?: Date;
	render?: () => Promise<Uint8Array>;
	store?: ReturnType<typeof memoryStore>;
}): DailyShareDeps & {
	calls: { load: number; render: number };
	store: ReturnType<typeof memoryStore>;
} {
	const calls = { load: 0, render: 0 };
	const store = options.store ?? memoryStore();
	return {
		calls,
		load: () => {
			calls.load += 1;
			return (
				options.load?.() ??
				Promise.resolve({ stories: stories(10), translationsPending: false })
			);
		},
		now: () => options.now ?? NOW,
		render: () => {
			calls.render += 1;
			return (
				options.render?.() ?? Promise.resolve(new Uint8Array([137, 80, 78, 71]))
			);
		},
		store,
	};
}

describe("daily share edition", () => {
	const today = { date: "2026-12-05", lang: "en" as const, topic: "ai" };

	test("builds today's list once and reuses it while fresh", async () => {
		const d = deps({});
		const first = await resolveDailySnapshot(today, d);
		const second = await resolveDailySnapshot(today, d);
		expect(first.kind).toBe("ok");
		expect(second).toEqual(first);
		expect(d.calls.load).toBe(1);
	});

	test("rebuilds a stale list for today", async () => {
		const store = memoryStore();
		await resolveDailySnapshot(today, deps({ store }));
		const later = deps({
			now: new Date(NOW.getTime() + SNAPSHOT_REFRESH_MS + 1000),
			store,
		});
		await resolveDailySnapshot(today, later);
		expect(later.calls.load).toBe(1);
	});

	test("too few stories is an error and stores nothing", async () => {
		const d = deps({
			load: () =>
				Promise.resolve({ stories: stories(4), translationsPending: false }),
		});
		expect(await resolveDailySnapshot(today, d)).toEqual({
			count: 4,
			kind: "too_few",
		});
		expect(d.store.snapshots.size).toBe(0);
	});

	test("a failed rebuild keeps serving the last good list", async () => {
		const store = memoryStore();
		await resolveDailySnapshot(today, deps({ store }));
		const later = deps({
			load: () => Promise.reject(new Error("D1 down")),
			now: new Date(NOW.getTime() + SNAPSHOT_REFRESH_MS + 1000),
			store,
		});
		expect((await resolveDailySnapshot(today, later)).kind).toBe("ok");
	});

	test("an earlier day is only read, never built", async () => {
		const d = deps({});
		expect(
			await resolveDailySnapshot({ ...today, date: "2026-12-01" }, d)
		).toEqual({ kind: "not_found" });
		expect(d.calls.load).toBe(0);
	});
});

describe("share routes", () => {
	const noEdgeCache = () => undefined;

	test("parameter checks", () => {
		const parse = (query: Record<string, string>) =>
			parseShareParams((name) => query[name], NOW);
		expect(parse({})).toMatchObject({
			params: { date: "2026-12-05", lang: "en", topic: "ai", variant: "url" },
		});
		expect(parse({ variant: "plain" })).toMatchObject({
			params: { variant: "brand" },
		});
		expect(parse({ lang: "fr" })).toEqual({ error: "unsupported_lang" });
		expect(parse({ variant: "huge" })).toEqual({ error: "invalid_variant" });
		expect(parse({ topic: "../x" })).toEqual({ error: "invalid_topic" });
		expect(parse({ date: "2026-12-06" })).toEqual({ error: "date_in_future" });
		expect(parse({ date: "yesterday" })).toEqual({ error: "invalid_date" });
	});

	test("serves a PNG, renders once per edition and variant", async () => {
		const d = deps({});
		const app = createShareRoutes(d, noEdgeCache);
		const url = "http://api.test/daily.png?lang=zh&variant=qr&ref=x";
		const first = await app.request(url);
		expect(first.status).toBe(200);
		expect(first.headers.get("Content-Type")).toBe("image/png");
		expect(first.headers.get("Cache-Control")).toContain("max-age=300");
		expect(first.headers.get("X-Share-Edition")).toBeTruthy();
		await app.request(url);
		expect(d.calls.render).toBe(1);
		// Another platform's QR code is another image.
		await app.request("http://api.test/daily.png?lang=zh&variant=qr&ref=jike");
		expect(d.calls.render).toBe(2);
		// The url variant has no QR code, so the ref does not matter.
		await app.request("http://api.test/daily.png?lang=zh&variant=url&ref=x");
		await app.request("http://api.test/daily.png?lang=zh&variant=url&ref=jike");
		expect(d.calls.render).toBe(3);
	});

	test("JSON matches the image's list and pins the image URLs", async () => {
		const app = createShareRoutes(deps({}), noEdgeCache);
		const response = await app.request(
			"http://api.test/daily.json?lang=en&ref=x"
		);
		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			edition: string;
			heading: string;
			images: Record<string, string>;
			link: string;
			stories: Array<{ otherOutletsLabel: string; rank: number }>;
		};
		expect(body.stories).toHaveLength(10);
		expect(body.stories[1]).toMatchObject({
			otherOutletsLabel: "+1 outlet",
			rank: 2,
		});
		expect(body.heading).toBe("AI · Today’s top 10");
		expect(new URL(body.images.qr ?? "").searchParams.get("date")).toBe(
			"2026-12-05"
		);
		expect(new URL(body.link).searchParams.get("utm_source")).toBe("x");
		expect(response.headers.get("X-Share-Edition")).toBe(body.edition);
	});

	test("errors are 4xx/503, never cached, and never stored as the image", async () => {
		const failing = deps({ render: () => Promise.reject(new Error("boom")) });
		const app = createShareRoutes(failing, noEdgeCache);
		const failed = await app.request("http://api.test/daily.png");
		expect(failed.status).toBe(500);
		expect(failed.headers.get("Cache-Control")).toBe("no-store");
		expect(failing.store.images.size).toBe(0);

		const thin = createShareRoutes(
			deps({
				load: () =>
					Promise.resolve({ stories: stories(3), translationsPending: false }),
			}),
			noEdgeCache
		);
		const tooFew = await thin.request("http://api.test/daily.png");
		expect(tooFew.status).toBe(503);
		expect(tooFew.headers.get("Cache-Control")).toBe("no-store");

		const missing = createShareRoutes(
			deps({ load: () => Promise.reject(new TopicNotFoundError("nope")) }),
			noEdgeCache
		);
		expect(
			(await missing.request("http://api.test/daily.json?topic=nope")).status
		).toBe(404);
		const bad = await thin.request("http://api.test/daily.png?variant=xl");
		expect(bad.status).toBe(400);
		const past = await thin.request(
			"http://api.test/daily.png?date=2026-11-01"
		);
		expect(past.status).toBe(404);
	});
});

test("an image and QR keep the exact edition after the list refreshes", async () => {
	const store = memoryStore();
	const firstApp = createShareRoutes(deps({ store }), () => undefined);
	const initial = (await (
		await firstApp.request("http://api.test/daily.json?topic=ai&lang=en")
	).json()) as { edition: string; link: string; images: { qr: string } };
	expect(new URL(initial.images.qr).searchParams.get("edition")).toBe(
		initial.edition
	);
	expect(new URL(initial.link).searchParams.get("edition")).toBe(
		initial.edition
	);
	const later = createShareRoutes(
		deps({
			store,
			now: new Date(NOW.getTime() + SNAPSHOT_REFRESH_MS + 1000),
			load: async () => ({ stories: stories(8), translationsPending: false }),
		}),
		() => undefined
	);
	const refreshed = (await (
		await later.request("http://api.test/daily.json?topic=ai&lang=en")
	).json()) as { edition: string };
	expect(refreshed.edition).not.toBe(initial.edition);
	const pinned = await later.request(
		`/daily.png${new URL(initial.images.qr).search}`
	);
	expect(pinned.status).toBe(200);
	expect(pinned.headers.get("X-Share-Edition")).toBe(initial.edition);
	expect(
		(
			await later.request(
				"http://api.test/daily.json?topic=ai&lang=en&date=2026-12-05&edition=0000000000000000"
			)
		).status
	).toBe(404);
});

test("a pinned QR retains its edition on a language switch before anyone visits the other language", async () => {
	const english = stories(10);
	const chinese = english.map((s) => ({ ...s, title: `中文 ${s.id}` }));
	const d = deps({
		load: () =>
			Promise.resolve({
				stories: english,
				otherLanguageStories: chinese,
				translationsPending: false,
			}),
	});
	const date = "2026-12-05";
	const topic = "ai";
	const built = await resolveDailySnapshot({ topic, date, lang: "en" }, d);
	if (built.kind !== "ok") {
		throw new Error("missing English edition");
	}
	const zh = await resolveDailySnapshot(
		{ topic, date, lang: "zh", edition: built.snapshot.id },
		d
	);
	expect(zh.kind).toBe("ok");
	if (zh.kind === "ok") {
		expect(zh.snapshot.stories).toEqual(chinese);
	}
	expect(d.calls.load).toBe(1);
	const fresh = await resolveDailySnapshot(
		{ topic, date, lang: "zh" },
		deps({
			load: () =>
				Promise.resolve({
					stories: chinese,
					otherLanguageStories: english,
					translationsPending: false,
				}),
		})
	);
	if (fresh.kind !== "ok") {
		throw new Error("missing Chinese edition");
	}
	expect(fresh.snapshot.id).toBe(built.snapshot.id);
});

import { afterEach, describe, expect, test } from "bun:test";

import {
	newsnowCnAdapter,
	parseChinaLocalTime,
} from "../adapters/native/newsnow-cn";
import { createRssAdapter } from "../adapters/rss";
import {
	backfillUndatedFeedDates,
	parseGoogleDevelopersBlogListing,
} from "../adapters/undated-feed-dates";
import type { NewsItem, SourceId } from "../types";

const originalFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = originalFetch;
});

function serve(handler: (url: string) => string | null): string[] {
	const requested: string[] = [];
	globalThis.fetch = ((input: unknown) => {
		const url = String(input);
		requested.push(url);
		const body = handler(url);
		return Promise.resolve(
			body === null
				? new Response("not found", { status: 404 })
				: new Response(body, { status: 200 })
		);
	}) as typeof fetch;
	return requested;
}

function ctx(sourceId: string) {
	return {
		signal: new AbortController().signal,
		sourceId: sourceId as SourceId,
	};
}

// Trimmed from https://www.jin10.com/flash_newest.js on 2026-12-05 at
// 04:25 UTC. Jin10 writes Beijing wall-clock time without a zone.
const JIN10_SAMPLE = `var newest = [{"id":"20261205122210384800","time":"2026-12-05 12:22:10","type":0,"data":{"pic":"","title":"","source":"澎湃","content":"【2026年电池ID国际数字生态共建行动成果在京发布】金十数据12月5日讯，中汽数据有限公司日前在北京发布成果。"},"important":0,"tags":[],"channel":[1],"remark":[]}];`;

describe("Chinese wall-clock times", () => {
	test("Jin10 flashes are read as UTC+8, not UTC", async () => {
		serve((url) => (url.includes("jin10.com") ? JIN10_SAMPLE : null));
		const [item] = await newsnowCnAdapter.fetch(ctx("jin10"));
		// 12:22:10 in Beijing is 04:22:10 UTC; read as UTC it was eight hours
		// in the future, later than the fetch itself.
		expect(item?.publishedAt).toBe(Date.UTC(2026, 11, 5, 4, 22, 10));
		expect(item?.title).toBe("2026年电池ID国际数字生态共建行动成果在京发布");
	});

	test("zone-less dates and date-times are Beijing time", () => {
		expect(parseChinaLocalTime("2026-12-05 08:09:39")).toBe(
			Date.UTC(2026, 11, 5, 0, 9, 39)
		);
		expect(parseChinaLocalTime("2026-12-05 00:30")).toBe(
			Date.UTC(2026, 11, 4, 16, 30)
		);
		expect(parseChinaLocalTime("2026/1/2 3:04:05")).toBe(
			Date.UTC(2026, 0, 1, 19, 4, 5)
		);
		expect(parseChinaLocalTime("2026-11-20")).toBe(Date.UTC(2026, 10, 19, 16));
	});

	test("times that carry a zone are left to Date.parse", () => {
		expect(parseChinaLocalTime("2026-12-05T04:22:14.000Z")).toBeUndefined();
		expect(parseChinaLocalTime("2026-12-05T12:22:14+08:00")).toBeUndefined();
		expect(parseChinaLocalTime("1小时前")).toBeUndefined();
	});

	test("MKTNews UTC times are unchanged", async () => {
		serve((url) =>
			url.includes("mktnews")
				? JSON.stringify({
						data: [
							{
								data: { content: "Fed speaker", title: "Fed speaker" },
								id: "1",
								time: "2026-12-04T19:34:00.000Z",
							},
						],
					})
				: null
		);
		const [item] = await newsnowCnAdapter.fetch(ctx("mktnews-flash"));
		expect(item?.publishedAt).toBe(Date.UTC(2026, 11, 4, 19, 34));
	});
});

describe("feeds without usable dates", () => {
	test("reads a lowercase <pubdate> (Frontiers)", async () => {
		serve(
			() => `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel><title>Frontiers in Neuroscience</title>
<item><guid isPermaLink="true">https://www.frontiersin.org/articles/10.3389/fnins.2026.2005885</guid>
<link>https://www.frontiersin.org/articles/10.3389/fnins.2026.2005885</link>
<title><![CDATA[Mitophagy-related interventions in Alzheimer's disease models]]></title>
<pubdate>2026-12-04T00:00:00Z</pubdate></item></channel></rss>`
		);
		const [item] = await createRssAdapter({
			feedUrl: "https://www.frontiersin.org/journals/neuroscience/rss",
			name: "Frontiers in Neuroscience",
			provider: "rss",
			refresh: "rss",
		}).fetch(ctx("frontiers-neuroscience"));
		expect(item?.publishedAt).toBe(Date.UTC(2026, 11, 4));
	});

	// Trimmed from https://developers.googleblog.com/search/ on 2026-12-05.
	const LISTING = `<li class="search-result">
    <div class="search-result__wrapper">
        <div>
            <p class="search-result__eyebrow">DEC. 3, 2026 / Gemini</p>
            <h3 class="search-result__title glue-headline glue-headline--headline-4"><a href="/catch-token-misuse-with-agent-anomaly-detection/">Catch token misuse with Agent Anomaly Detection</a></h3>
        </div></div></li>
<li class="search-result">
    <div class="search-result__wrapper">
        <div>
            <p class="search-result__eyebrow">NOV. 30, 2026 / AI</p>
            <h3 class="search-result__title glue-headline glue-headline--headline-4"><a href="/benchmarking-moe-training-on-ironwood-part-1-scaling-to-8k-chips/">Benchmarking MoE Training on Ironwood, Part 1</a></h3>
        </div></div></li>`;

	test("parses the Google Developers Blog listing", () => {
		expect([...parseGoogleDevelopersBlogListing(LISTING)]).toEqual([
			[
				"/catch-token-misuse-with-agent-anomaly-detection",
				Date.UTC(2026, 11, 3),
			],
			[
				"/benchmarking-moe-training-on-ironwood-part-1-scaling-to-8k-chips",
				Date.UTC(2026, 10, 30),
			],
		]);
	});

	test("dates the undated Google Developers Blog feed from its listing", async () => {
		// The live feed (feeds/posts/default?alt=rss) has no <pubDate> at all.
		const requested = serve((url) => {
			if (url.includes("/feeds/")) {
				return `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel><title>Google Developers Blog</title>
<item><title>Catch token misuse with Agent Anomaly Detection</title><link>https://developers.googleblog.com/catch-token-misuse-with-agent-anomaly-detection/</link><guid>https://developers.googleblog.com/catch-token-misuse-with-agent-anomaly-detection/</guid></item>
<item><title>Not on the listing</title><link>https://developers.googleblog.com/older-post/</link><guid>https://developers.googleblog.com/older-post/</guid></item>
</channel></rss>`;
			}
			return url.endsWith("/search/") ? LISTING : null;
		});
		const items = await createRssAdapter({
			feedUrl: "https://developers.googleblog.com/feeds/posts/default?alt=rss",
			name: "Google Developers Blog",
			provider: "rss",
			refresh: "rss",
		}).fetch(ctx("google-developers-blog"));
		expect(items.map((item) => [item.title, item.publishedAt])).toEqual([
			[
				"Catch token misuse with Agent Anomaly Detection",
				Date.UTC(2026, 11, 3),
			],
			["Not on the listing", undefined],
		]);
		// Page 2 answered 404: the dates from page 1 still apply.
		expect(requested).toHaveLength(3);
	});

	test("does not fetch a listing when every item is dated", async () => {
		const requested = serve(() => null);
		const items: NewsItem[] = [
			{
				fetchedAt: 1,
				id: "a",
				publishedAt: 1,
				sourceId: "google-developers-blog",
				title: "a",
				url: "https://developers.googleblog.com/a/",
			},
		];
		expect(
			await backfillUndatedFeedDates(
				"https://developers.googleblog.com/feeds/posts/default?alt=rss",
				items,
				new AbortController().signal
			)
		).toBe(items);
		expect(requested).toHaveLength(0);
	});
});

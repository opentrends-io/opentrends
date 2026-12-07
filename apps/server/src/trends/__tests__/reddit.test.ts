import { afterEach, describe, expect, test } from "bun:test";

import { createRedditAdapter, redditAdapter } from "../adapters/native/reddit";

const originalFetch = globalThis.fetch;
const SUBREDDIT_ERROR_RE = /subreddit/;
// The error names what each fallback answered, the archive's reason first.
const ALL_FALLBACKS_FAILED_RE =
	/^Reddit r\/LocalLLaMA failed\. archive: Arctic Shift returned no posts.*; atom: .*; rsshub: /;

afterEach(() => {
	globalThis.fetch = originalFetch;
});

describe("redditAdapter", () => {
	test("normalizes hot listing into NewsItem[] and skips stickied", async () => {
		const body = {
			data: {
				children: [
					{
						data: {
							id: "abc",
							title: "Stickied announcement",
							permalink: "/r/programming/comments/abc",
							url: "https://example.com/sticky",
							score: 5,
							created_utc: 1_700_000_000,
							stickied: true,
							is_self: false,
						},
					},
					{
						data: {
							id: "def",
							title: "Real post",
							permalink: "/r/programming/comments/def",
							url: "https://example.com/real",
							score: 123,
							num_comments: 4,
							created_utc: 1_700_000_100,
							stickied: false,
							is_self: false,
						},
					},
					{
						data: {
							id: "ghi",
							title: "Self post",
							permalink: "/r/programming/comments/ghi",
							url: "https://www.reddit.com/r/programming/comments/ghi",
							score: 50,
							created_utc: 1_700_000_200,
							stickied: false,
							is_self: true,
							thumbnail: "self",
							preview: {
								images: [
									{
										source: { url: "https://i.redd.it/preview-ghi.jpg" },
									},
								],
							},
						},
					},
					{
						data: {
							id: "jkl",
							title: "Thumb only",
							permalink: "/r/programming/comments/jkl",
							url: "https://example.com/thumb",
							score: 10,
							created_utc: 1_700_000_300,
							stickied: false,
							is_self: false,
							thumbnail: "https://b.thumbs.redditmedia.com/thumb.jpg",
						},
					},
				],
			},
		};
		globalThis.fetch = (async () =>
			new Response(JSON.stringify(body), {
				status: 200,
				headers: { "content-type": "application/json" },
			})) as unknown as typeof fetch;

		const items = await redditAdapter.fetch({
			sourceId: "reddit-programming",
			signal: new AbortController().signal,
			params: { subreddit: "programming" },
		});

		expect(items).toHaveLength(3);
		expect(items[0]).toMatchObject({
			id: "reddit-programming-def",
			url: "https://example.com/real",
			title: "Real post",
			hotValue: 123,
		});
		expect(items[0]?.publishedAt).toBe(1_700_000_100_000);
		expect(items[1]).toMatchObject({
			url: "https://www.reddit.com/r/programming/comments/ghi",
			imageUrl: "https://i.redd.it/preview-ghi.jpg",
		});
		expect(items[2]).toMatchObject({
			url: "https://example.com/thumb",
			imageUrl: "https://b.thumbs.redditmedia.com/thumb.jpg",
		});
	});

	test("throws when subreddit param missing", async () => {
		await expect(
			redditAdapter.fetch({
				sourceId: "x",
				signal: new AbortController().signal,
			})
		).rejects.toThrow(SUBREDDIT_ERROR_RE);
	});

	test("falls back to Reddit's Atom feed when the JSON endpoint is blocked", async () => {
		const requestedUrls: string[] = [];
		globalThis.fetch = ((input) => {
			const url = String(input);
			requestedUrls.push(url);
			if (url.endsWith("raw_json=1")) {
				return Promise.resolve(new Response("blocked", { status: 403 }));
			}
			if (url.includes("arctic-shift")) {
				return Promise.resolve(new Response("down", { status: 502 }));
			}
			return Promise.resolve(
				new Response(
					`<?xml version="1.0" encoding="UTF-8"?>
				<feed xmlns="http://www.w3.org/2005/Atom">
					<title>MachineLearning</title>
					<entry>
						<id>t3_fallback</id>
						<title>Fallback post</title>
						<link href="https://www.reddit.com/r/MachineLearning/comments/fallback" />
						<updated>2026-09-21T08:00:00Z</updated>
						<content type="html">Fallback content</content>
					</entry>
				</feed>`,
					{
						status: 200,
						headers: { "content-type": "application/atom+xml" },
					}
				)
			);
		}) as unknown as typeof fetch;

		const items = await redditAdapter.fetch({
			sourceId: "reddit-machinelearning",
			signal: new AbortController().signal,
			params: { subreddit: "MachineLearning" },
		});

		expect(requestedUrls).toHaveLength(3);
		expect(requestedUrls[1]).toContain("arctic-shift.photon-reddit.com");
		expect(requestedUrls[2]).toBe(
			"https://www.reddit.com/r/MachineLearning/.rss"
		);
		expect(items).toHaveLength(1);
		expect(items[0]).toMatchObject({
			sourceId: "reddit-machinelearning",
			title: "Fallback post",
		});
	});

	test("falls back to RSSHub when Reddit blocks both endpoints", async () => {
		const requestedUrls: string[] = [];
		globalThis.fetch = ((input) => {
			const url = String(input);
			requestedUrls.push(url);
			if (url.includes("reddit.com/r/")) {
				return Promise.resolve(new Response("blocked", { status: 429 }));
			}
			// The archive is down, not rate-limiting: the next feeds are tried.
			if (url.includes("arctic-shift")) {
				return Promise.resolve(new Response("unavailable", { status: 503 }));
			}
			return Promise.resolve(
				new Response(
					JSON.stringify({
						items: [
							{
								id: "rsshub-fallback",
								title: "RSSHub fallback post",
								url: "https://www.reddit.com/r/LocalLLaMA/comments/fallback",
							},
						],
					}),
					{
						headers: { "content-type": "application/json" },
						status: 200,
					}
				)
			);
		}) as unknown as typeof fetch;

		const items = await createRedditAdapter({
			archiveRetryDelayMs: 1,
			rssHubBaseUrls: ["https://rsshub.test"],
		}).fetch({
			sourceId: "reddit-localllama",
			signal: new AbortController().signal,
			params: { subreddit: "LocalLLaMA" },
		});

		expect(requestedUrls.some((url) => url.includes("format=json"))).toBe(true);
		expect(items).toHaveLength(1);
		expect(items[0]).toMatchObject({
			sourceId: "reddit-localllama",
			title: "RSSHub fallback post",
		});
	});

	test("uses the Arctic Shift archive when Reddit refuses, ranked like Reddit's hot list", async () => {
		const requestedUrls: string[] = [];
		const now = 1_800_000_000;
		globalThis.fetch = ((input) => {
			const url = String(input);
			requestedUrls.push(url);
			if (url.includes("reddit.com/r/")) {
				return Promise.resolve(new Response("blocked", { status: 403 }));
			}
			return Promise.resolve(
				Response.json({
					data: [
						{
							created_utc: now,
							id: "new1",
							num_comments: 0,
							score: 1,
							selftext: "Just posted, nobody has voted yet.",
							title: "Brand new question",
							url: "https://www.reddit.com/r/LocalLLaMA/comments/new1/brand_new_question/",
						},
						{
							created_utc: now - 3600,
							id: "gone",
							score: 900,
							selftext: "[removed]",
							title: "Removed by a moderator",
							url: "https://www.reddit.com/r/LocalLLaMA/comments/gone/removed/",
						},
						{
							created_utc: now - 6 * 3600,
							id: "hot1",
							num_comments: 51,
							score: 400,
							selftext: "",
							title: "A lab released a new open model",
							url: "https://huggingface.co/lab/model",
						},
						{
							created_utc: now - 2 * 3600,
							id: "img1",
							score: 30,
							selftext: "",
							title: "My rig",
							url: "https://i.redd.it/abc123.jpeg",
						},
					],
				})
			);
		}) as unknown as typeof fetch;

		const items = await redditAdapter.fetch({
			sourceId: "reddit-localllama",
			signal: new AbortController().signal,
			params: { subreddit: "LocalLLaMA" },
		});

		expect(requestedUrls).toHaveLength(2);
		const archive = new URL(requestedUrls[1] ?? "");
		expect(archive.hostname).toBe("arctic-shift.photon-reddit.com");
		expect(archive.searchParams.get("subreddit")).toBe("LocalLLaMA");
		expect(archive.searchParams.get("sort")).toBe("desc");
		// 400 points six hours ago beats 30 points two hours ago and a new post.
		expect(items.map((item) => item.id)).toEqual([
			"reddit-LocalLLaMA-hot1",
			"reddit-LocalLLaMA-img1",
			"reddit-LocalLLaMA-new1",
		]);
		expect(items.map((item) => item.rank)).toEqual([1, 2, 3]);
		expect(items[0]).toMatchObject({
			hotValue: 400,
			publishedAt: (now - 6 * 3600) * 1000,
			url: "https://huggingface.co/lab/model",
		});
		// Reddit-hosted media and text posts link to the discussion.
		expect(items[1]?.url).toBe(
			"https://www.reddit.com/r/LocalLLaMA/comments/img1/"
		);
		expect(items[2]?.url).toBe(
			"https://www.reddit.com/r/LocalLLaMA/comments/new1/"
		);
	});

	test("an empty archive answer moves on to the next fallback", async () => {
		const requestedUrls: string[] = [];
		globalThis.fetch = ((input) => {
			const url = String(input);
			requestedUrls.push(url);
			if (url.includes("arctic-shift")) {
				return Promise.resolve(Response.json({ data: [] }));
			}
			return Promise.resolve(new Response("blocked", { status: 403 }));
		}) as unknown as typeof fetch;

		await expect(
			createRedditAdapter({ rssHubBaseUrls: ["https://rsshub.test"] }).fetch({
				sourceId: "reddit-localllama",
				signal: new AbortController().signal,
				params: { subreddit: "LocalLLaMA" },
			})
		).rejects.toThrow(ALL_FALLBACKS_FAILED_RE);
		expect(requestedUrls.some((url) => url.endsWith("/.rss"))).toBe(true);
		expect(requestedUrls.some((url) => url.includes("rsshub.test"))).toBe(true);
	});

	test("a refresh that runs out of time says which step it was on", async () => {
		const controller = new AbortController();
		globalThis.fetch = ((input) => {
			if (String(input).includes("arctic-shift")) {
				controller.abort();
				return Promise.reject(new Error("The operation was aborted"));
			}
			return Promise.resolve(new Response("blocked", { status: 403 }));
		}) as unknown as typeof fetch;

		await expect(
			createRedditAdapter().fetch({
				sourceId: "reddit-bci",
				signal: controller.signal,
				params: { subreddit: "BCI" },
			})
		).rejects.toThrow("Reddit r/BCI timed out at archive.");
	});

	test("asks a busy archive once more before moving on", async () => {
		const requestedUrls: string[] = [];
		let archiveCalls = 0;
		globalThis.fetch = ((input) => {
			const url = String(input);
			requestedUrls.push(url);
			if (!url.includes("arctic-shift")) {
				return Promise.resolve(new Response("blocked", { status: 403 }));
			}
			archiveCalls += 1;
			if (archiveCalls === 1) {
				return Promise.resolve(
					Response.json(
						{ data: null, error: "Timeout. Maybe slow down a bit" },
						{ status: 422 }
					)
				);
			}
			return Promise.resolve(
				Response.json({
					data: [
						{
							created_utc: 1_800_000_000,
							id: "p1",
							score: 12,
							selftext: "",
							title: "Second try worked",
							url: "https://example.com/post",
						},
					],
				})
			);
		}) as unknown as typeof fetch;

		const items = await createRedditAdapter({ archiveRetryDelayMs: 1 }).fetch({
			sourceId: "reddit-rust",
			signal: new AbortController().signal,
			params: { subreddit: "rust" },
		});

		expect(archiveCalls).toBe(2);
		expect(requestedUrls).toHaveLength(3);
		expect(items.map((item) => item.title)).toEqual(["Second try worked"]);
	});
});

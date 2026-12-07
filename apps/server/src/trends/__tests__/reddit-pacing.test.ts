import { afterEach, describe, expect, test } from "bun:test";

import { createRedditAdapter } from "../adapters/native/reddit";
import { UpstreamBusyError } from "../adapters/upstream-busy";
import { writeSnapshotError } from "../cache/source-cache";
import { sourceSoftTtlMs } from "../config/refresh-policies";
import { getSourcePreset } from "../config/sources";
import { refreshSource } from "../services/refresh-source";
import { refreshedOnlyOnSchedule } from "../services/source-refresh-priority";
import type { SourceId } from "../types";
import { SqliteD1 } from "./support/d1-sqlite";

const originalFetch = globalThis.fetch;
const MINUTE = 60_000;

afterEach(() => {
	globalThis.fetch = originalFetch;
});

function rateLimitedArchive(requestedUrls: string[]): typeof fetch {
	return ((input) => {
		const url = String(input);
		requestedUrls.push(url);
		if (url.includes("arctic-shift")) {
			return Promise.resolve(
				Response.json({ error: "Too many requests" }, { status: 429 })
			);
		}
		return Promise.resolve(new Response("blocked", { status: 403 }));
	}) as unknown as typeof fetch;
}

function row(db: SqliteD1, sourceId: string) {
	return db.all<{ error_count: number; expires_at: number; status: string }>(
		"SELECT error_count, expires_at, status FROM source WHERE source_id=?",
		sourceId
	)[0];
}

describe("a rate-limited archive", () => {
	test("ends the attempt without the feeds that refuse Cloudflare", async () => {
		const requestedUrls: string[] = [];
		globalThis.fetch = rateLimitedArchive(requestedUrls);

		const attempt = createRedditAdapter({
			archiveRetryDelayMs: 1,
			rssHubBaseUrls: ["https://rsshub.test"],
		}).fetch({
			sourceId: "reddit-bci",
			signal: new AbortController().signal,
			params: { subreddit: "BCI" },
		});

		await expect(attempt).rejects.toBeInstanceOf(UpstreamBusyError);
		await attempt.catch((error: UpstreamBusyError) => {
			expect(error.retryAfterMs).toBe(5 * MINUTE);
			expect(error.message).toContain("HTTP 429");
		});
		// Reddit's JSON, then the archive twice; no Atom feed, no RSSHub.
		expect(
			requestedUrls.filter((url) => url.includes("arctic-shift"))
		).toHaveLength(2);
		expect(requestedUrls.some((url) => url.endsWith("/.rss"))).toBe(false);
		expect(requestedUrls.some((url) => url.includes("rsshub.test"))).toBe(
			false
		);
	});

	test("is asked again in minutes, however long the source failed before", async () => {
		const requestedUrls: string[] = [];
		globalThis.fetch = rateLimitedArchive(requestedUrls);
		const db = new SqliteD1();
		try {
			const before = Date.now();
			await db.run(async () => {
				// Weeks of refusals before the archive was used.
				await writeSnapshotError({
					errorMessage: "RSSHub fetch failed",
					fetchedAt: before - 3 * 3_600_000,
					previous: null,
					sourceId: "reddit-bci" as SourceId,
					staleTtlMs: 6 * 3_600_000,
				});
				db.all(
					"UPDATE source SET error_count=185 WHERE source_id=?",
					"reddit-bci"
				);
				const outcome = await refreshSource("reddit-bci" as SourceId);
				expect(outcome.kind).toBe("error");
			});
			const stored = row(db, "reddit-bci");
			expect(stored?.error_count).toBe(186);
			// Five minutes from now, not the three hours of a source that is down.
			const retryAt = (stored?.expires_at ?? 0) * 1000;
			expect(retryAt).toBeGreaterThanOrEqual(
				Math.floor(before / 1000) * 1000 + 5 * MINUTE - 1000
			);
			expect(retryAt).toBeLessThanOrEqual(Date.now() + 5 * MINUTE);
		} finally {
			db.close();
		}
	});
});

describe("pacing the Reddit sources", () => {
	test("a subreddit that answered stays fresh for an hour", async () => {
		globalThis.fetch = ((input) => {
			const url = String(input);
			if (!url.includes("arctic-shift")) {
				return Promise.resolve(new Response("blocked", { status: 403 }));
			}
			return Promise.resolve(
				Response.json({
					data: [
						{
							created_utc: Math.floor(Date.now() / 1000),
							id: "p1",
							score: 12,
							selftext: "",
							title: "A post",
							url: "https://example.com/post",
						},
					],
				})
			);
		}) as unknown as typeof fetch;
		const db = new SqliteD1();
		try {
			const before = Date.now();
			await db.run(async () => {
				const outcome = await refreshSource("reddit-cogsci" as SourceId);
				expect(outcome.kind).toBe("ok");
			});
			const stored = row(db, "reddit-cogsci");
			expect(stored?.status).toBe("ok");
			const freshUntil = (stored?.expires_at ?? 0) * 1000;
			expect(freshUntil).toBeGreaterThanOrEqual(
				Math.floor(before / 1000) * 1000 + 60 * MINUTE - 1000
			);
			expect(freshUntil).toBeLessThanOrEqual(Date.now() + 60 * MINUTE);
		} finally {
			db.close();
		}
	});

	test("only Reddit is slowed down; its refresh class stays community", () => {
		const reddit = getSourcePreset("reddit-cogsci");
		const hackerNews = getSourcePreset("hackernews");
		expect(reddit?.refresh).toBe("community");
		expect(hackerNews?.refresh).toBe("community");
		expect(reddit && sourceSoftTtlMs(reddit)).toBe(60 * MINUTE);
		expect(hackerNews && sourceSoftTtlMs(hackerNews)).toBe(10 * MINUTE);
	});

	test("pages a reader opens leave Reddit to the scheduled refresh", () => {
		for (const sourceId of ["reddit-cogsci", "reddit-machinelearning"]) {
			expect(refreshedOnlyOnSchedule(sourceId, getSourcePreset(sourceId))).toBe(
				true
			);
		}
		for (const sourceId of ["hackernews", "gizmodo", "techcrunch"]) {
			expect(refreshedOnlyOnSchedule(sourceId, getSourcePreset(sourceId))).toBe(
				false
			);
		}
	});
});

import { describe, expect, it } from "bun:test";

import {
	type EventCandidate,
	type EventCluster,
	isFeedWorthyCluster,
	sourceSignalTier,
} from "../services/event-scoring";

const HOUR_MS = 3_600_000;

function item(
	sourceId: string,
	title: string,
	hoursAgo = 1,
	rank = 1
): EventCandidate & { confidence: number } {
	const time = new Date(Date.now() - hoursAgo * HOUR_MS);
	return {
		confidence: 100,
		contentHash: `${sourceId}-${title}`,
		contentText: null,
		description: `${title}.`,
		embedding: null,
		fetchedAt: time,
		hotValue: null,
		itemId: `${sourceId}-${title}`,
		publishedAt: time,
		rank,
		sourceId,
		textHash: null,
		title,
		url: `https://example.com/${sourceId}/${encodeURIComponent(title)}`,
	};
}

function cluster(
	...items: Array<EventCandidate & { confidence: number }>
): EventCluster {
	const times = items.map((entry) => (entry.publishedAt as Date).getTime());
	return {
		eventId: "event-test",
		firstSeenAt: new Date(Math.min(...times)),
		items,
		lastSeenAt: new Date(Math.max(...times)),
		primary: items[0] as EventCandidate,
	};
}

describe("source tiers", () => {
	it("keeps each company channel's own tier inside its family", () => {
		expect(sourceSignalTier("openai-news")).toBe("t1");
		expect(sourceSignalTier("anthropic-research")).toBe("t1");
		expect(sourceSignalTier("bair-blog")).toBe("t15");
		expect(sourceSignalTier("techcrunch-ai")).toBe("t2");
		// An official channel is not press just because it is clustered.
		expect(sourceSignalTier("mistral-news")).toBe("unknown");
	});
});

describe("which clusters become stories", () => {
	it("keeps a newsroom announcement that only the company reported", () => {
		expect(
			isFeedWorthyCluster(
				cluster(
					item("openai-news", "OpenAI launches a new assistant for teams")
				)
			)
		).toBe(true);
	});

	it("does not turn every official post into a story of its own", () => {
		for (const [sourceId, title] of [
			["mistral-news", "Mistral launches a new assistant for teams"],
			["openai-research", "A new benchmark for long-context reasoning"],
			["vllm-blog", "vLLM launches faster inference for large models"],
		] as const) {
			expect({
				sourceId,
				story: isFeedWorthyCluster(cluster(item(sourceId, title))),
			}).toEqual({ sourceId, story: false });
		}
	});

	it("does not join two companies' look-alike posts into a story", () => {
		expect(
			isFeedWorthyCluster(
				cluster(
					item("pytorch-blog", "What developers built during our hackathon"),
					item("mozilla-ai", "What our hackathon taught us about agents")
				)
			)
		).toBe(false);
	});

	it("keeps an official post that the press also reports", () => {
		expect(
			isFeedWorthyCluster(
				cluster(
					item("mistral-news", "Mistral launches a new assistant for teams", 3),
					item("the-decoder", "Mistral launches an assistant for teams", 2),
					item("techcrunch", "Mistral releases its assistant for teams", 1)
				)
			)
		).toBe(true);
	});
});

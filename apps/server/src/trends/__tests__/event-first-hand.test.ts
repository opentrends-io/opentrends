import { describe, expect, it } from "bun:test";

import type { CandidateCluster } from "../services/event-clustering";
import {
	namesOrganisation,
	separateUnrelatedFirstHand,
} from "../services/event-first-hand";

interface Report {
	contentHash: string;
	description: string | null;
	embedding: null;
	keywords: Set<string>;
	sourceId: string;
	time: number;
	title: string;
	url: string;
}

function report(sourceId: string, title: string, time: number): Report {
	return {
		contentHash: `${sourceId}-${time}`,
		description: null,
		embedding: null,
		keywords: new Set(),
		sourceId,
		time,
		title,
		url: `https://example.com/${sourceId}/${time}`,
	};
}

function cluster(...reports: Report[]): CandidateCluster<Report> {
	return {
		anchor: reports[0] as Report,
		firstSeenAt: Math.min(...reports.map((entry) => entry.time)),
		items: reports.map((item) => ({ confidence: 90, item })),
		lastSeenAt: Math.max(...reports.map((entry) => entry.time)),
	};
}

const sourcesOf = (clusters: CandidateCluster<Report>[]) =>
	clusters.map((entry) => entry.items.map(({ item }) => item.sourceId));

describe("naming an organisation", () => {
	it("matches the names the press uses, as whole words", () => {
		expect(
			namesOrganisation("ChatGPT gets a memory upgrade", "openai-news")
		).toBe(true);
		expect(
			namesOrganisation("GPT-6 arrives next week", "openai-research")
		).toBe(true);
		expect(namesOrganisation("Claude Opus 5.5 is out", "anthropic-news")).toBe(
			true
		);
		expect(namesOrganisation("谷歌发布新模型", "deepmind-blog")).toBe(true);
		expect(
			namesOrganisation("New metadata rules for apps", "meta-ai-blog")
		).toBe(false);
		expect(namesOrganisation("Minimax M4 ties Kimi", "langchain-blog")).toBe(
			false
		);
	});
});

describe("separating unrelated first-hand posts", () => {
	it("leaves press-only clusters and named first-hand posts alone", () => {
		const press = cluster(
			report("techcrunch", "A startup raises money", 1),
			report("wired", "Startup raises a round", 2)
		);
		const named = cluster(
			report("cloudflare-blog", "Project Quantum Leap", 1),
			report("toms-hardware", "Cloudflare moves to post-quantum", 2)
		);
		expect(separateUnrelatedFirstHand([press, named])).toEqual([press, named]);
	});

	it("takes out a post whose company the press never names", () => {
		const anchor = report("langchain-blog", "Fine-tuning an open model", 1);
		const [story, alone] = separateUnrelatedFirstHand([
			cluster(
				anchor,
				report("the-decoder", "Minimax M4 ties Kimi K3.1 Pro", 2),
				report("minimax-news", "Introducing M4", 3)
			),
		]);
		expect(sourcesOf([story, alone] as CandidateCluster<Report>[])).toEqual([
			["the-decoder", "minimax-news"],
			["langchain-blog"],
		]);
		// The story is re-anchored on its earliest remaining report.
		expect(story?.anchor.sourceId).toBe("the-decoder");
		expect(story?.firstSeenAt).toBe(2);
		expect(alone?.anchor).toBe(anchor);
	});

	it("splits a cluster of different companies' posts, keeping one company's channels together", () => {
		const result = separateUnrelatedFirstHand([
			cluster(
				report("pytorch-blog", "What developers built at our hackathon", 1),
				report("mozilla-ai", "What our hackathon taught us", 2),
				report("openai-news", "A hackathon recap", 3),
				report("openai-research", "Hackathon research notes", 4)
			),
		]);
		expect(sourcesOf(result)).toEqual([
			["pytorch-blog"],
			["mozilla-ai"],
			["openai-news", "openai-research"],
		]);
	});
});

import { describe, expect, it } from "bun:test";

import {
	getCorroboratingSourceIds,
	getEventEligibleSourceIds,
	getFirstHandEventSourceIds,
	getPressEventSourceIds,
	getSourcePreset,
	isEventEligibleSource,
	isPressEventSource,
} from "../config/sources";
import { hasOrganisationNames } from "../services/event-first-hand";
import {
	independentSourceCount,
	sourceFamilyId,
} from "../services/event-source-family";

const LEADING_WWW_RE = /^www\./;

describe("event source families", () => {
	it("counts section feeds of one publisher as one source", () => {
		expect(
			independentSourceCount([
				{ sourceId: "the-verge" },
				{ sourceId: "the-verge-ai" },
				{ sourceId: "the-verge-gadgets" },
			])
		).toBe(1);
		expect(
			independentSourceCount([
				{ sourceId: "techcrunch" },
				{ sourceId: "techcrunch-ai" },
				{ sourceId: "techcrunch-robotics" },
			])
		).toBe(1);
		expect(
			independentSourceCount([
				{ sourceId: "wired" },
				{ sourceId: "wired-science" },
			])
		).toBe(1);
	});

	it("counts different publishers separately", () => {
		expect(
			independentSourceCount([
				{ sourceId: "the-verge" },
				{ sourceId: "techcrunch-ai" },
				{ sourceId: "the-decoder" },
			])
		).toBe(3);
	});

	it("keeps existing families for non-event sources", () => {
		expect(sourceFamilyId("hackernews-show")).toBe("hackernews");
		expect(sourceFamilyId("github-trending-daily")).toBe("github-trending");
		expect(sourceFamilyId("arxiv-robotics")).toBe("arxiv-robotics");
	});

	it("counts the channels of one company as one source", () => {
		expect(
			independentSourceCount([
				{ sourceId: "openai-news" },
				{ sourceId: "openai-research" },
				{ sourceId: "openai-alignment" },
			])
		).toBe(1);
		expect(
			independentSourceCount([
				{ sourceId: "anthropic-news" },
				{ sourceId: "claude-blog" },
				{ sourceId: "transformer-circuits" },
			])
		).toBe(1);
		expect(
			independentSourceCount([
				{ sourceId: "google-ai-blog" },
				{ sourceId: "deepmind-blog" },
				{ sourceId: "techcrunch-ai" },
				{ sourceId: "openai-news" },
			])
		).toBe(3);
	});

	it("clusters official channels next to the press, each in one list", () => {
		const press = getPressEventSourceIds();
		const firstHand = getFirstHandEventSourceIds();
		expect(getEventEligibleSourceIds()).toEqual([...press, ...firstHand]);
		expect(firstHand.filter((id) => press.includes(id))).toEqual([]);
		for (const id of ["openai-news", "anthropic-news", "deepmind-blog"]) {
			expect(firstHand).toContain(id);
			expect(isEventEligibleSource(id)).toBe(true);
			expect(isPressEventSource(id)).toBe(false);
		}
		// A shop blog, a newsletter, and feeds that search the news for a
		// company's name (what others write about it) stay out.
		for (const id of [
			"adafruit",
			"deeplearning-the-batch",
			"kimi-updates",
			"zhipu-research",
		]) {
			expect(isEventEligibleSource(id)).toBe(false);
		}
		for (const id of firstHand) {
			const preset = getSourcePreset(id);
			const feedUrl = preset && "feedUrl" in preset ? preset.feedUrl : "";
			const query = feedUrl?.includes("news.google.com/rss/search")
				? (new URL(feedUrl).searchParams.get("q") ?? "")
				: "site:";
			// A news search is first-hand only when it is limited to the
			// organisation's own site.
			expect({
				id,
				known: Boolean(preset),
				named: hasOrganisationNames(id),
				ownSite: query.includes("site:"),
			}).toEqual({ id, known: true, named: true, ownSite: true });
		}
	});

	it("lets newsrooms corroborate the tech press without becoming event sources", () => {
		const newsrooms = getCorroboratingSourceIds();
		expect(newsrooms).toContain("bloomberg");
		expect(newsrooms).toContain("reuters");
		for (const id of newsrooms) {
			expect({
				eligible: isEventEligibleSource(id),
				id,
				known: Boolean(getSourcePreset(id)),
				press: isPressEventSource(id),
			}).toEqual({ eligible: false, id, known: true, press: true });
		}
	});

	it("groups press sources exactly by the site they come from", () => {
		const sourceIds = getPressEventSourceIds();
		const siteOf = (sourceId: string) => {
			const preset = getSourcePreset(sourceId);
			const homeUrl = preset && "homeUrl" in preset ? preset.homeUrl : "";
			return new URL(homeUrl ?? "").hostname.replace(LEADING_WWW_RE, "");
		};
		for (const a of sourceIds) {
			for (const b of sourceIds) {
				expect({
					a,
					b,
					sameFamily: sourceFamilyId(a) === sourceFamilyId(b),
				}).toEqual({ a, b, sameFamily: siteOf(a) === siteOf(b) });
			}
		}
	});
});

import { describe, expect, it } from "bun:test";
import { COMPANIES as MCP_COMPANIES } from "opentrends-mcp";

import { companiesRoutes } from "../../routes/companies";
import { parseTopStoriesQuery } from "../../routes/stories";
import { COMPANIES, getCompany, namesCompany } from "../config/companies";
import { sourcePresets } from "../config/sources";
import {
	isDiscussion,
	isNewsRole,
	pickHeadlines,
} from "../services/company-news";

function company(id: string) {
	const found = getCompany(id);
	if (!found) {
		throw new Error(`missing company ${id}`);
	}
	return found;
}

describe("company list", () => {
	it("names real official sources and at most five search terms", () => {
		const ids = COMPANIES.map((entry) => entry.id);
		expect(new Set(ids).size).toBe(ids.length);
		for (const entry of COMPANIES) {
			expect(entry.terms.length).toBeGreaterThan(0);
			expect(entry.terms.length).toBeLessThanOrEqual(5);
			expect(entry.about.en.length).toBeGreaterThan(20);
			expect(entry.about.zh.length).toBeGreaterThan(10);
			for (const sourceId of entry.officialSourceIds) {
				expect(Object.hasOwn(sourcePresets, sourceId)).toBe(true);
			}
		}
	});

	it("offers the same companies in the MCP server", () => {
		expect([...MCP_COMPANIES]).toEqual(COMPANIES.map((entry) => entry.id));
	});

	it("matches names as whole words, and Chinese names anywhere", () => {
		expect(namesCompany(company("meta"), "Meta's new Llama model")).toBe(true);
		expect(namesCompany(company("meta"), "Photo metadata leaks")).toBe(false);
		expect(namesCompany(company("openai"), "GPT-5.5 is out")).toBe(true);
		expect(namesCompany(company("apple"), "Pineapple prices")).toBe(false);
		expect(namesCompany(company("nvidia"), "英伟达发布新芯片")).toBe(true);
		expect(namesCompany(company("xai"), "Grok 5 tops a benchmark")).toBe(true);
	});
});

describe("company routes", () => {
	it("lists the companies and refuses unknown ones and parameters", async () => {
		const list = await companiesRoutes.request("/");
		const body = (await list.json()) as { companies: Array<{ id: string }> };
		expect(body.companies.map((entry) => entry.id)).toEqual(
			COMPANIES.map((entry) => entry.id)
		);
		expect((await companiesRoutes.request("/tesla")).status).toBe(404);
		expect((await companiesRoutes.request("/openai?topic=ai")).status).toBe(
			400
		);
		expect((await companiesRoutes.request("/openai?lang=xx")).status).toBe(400);
		expect(() => parseTopStoriesQuery({ company: "tesla" })).toThrow();
		expect(parseTopStoriesQuery({ company: "openai" }).company).toBe("openai");
	});
});

describe("company headlines", () => {
	const row = (
		sourceId: string,
		title: string,
		url = `https://example.com/${encodeURIComponent(title)}`
	) => ({
		itemTime: 1_796_000_000,
		originalTitle: null,
		sourceId,
		title,
		url,
	});

	const rows = [
		row("techcrunch", "OpenAI ships a new model"),
		row("the-verge", "OpenAI ships a new model!"),
		row("weibo", "OpenAI 上热搜"),
		row("openai-news", "Introducing our new model"),
		row(
			"engadget",
			"OpenAI story already on the page",
			"https://story.example/1"
		),
		row("wired", "OpenAIR conference recap"),
		row("hackernews", "Ask HN: Is ChatGPT getting worse?"),
		row("v2ex", "[推广] ChatGPT 低价代充"),
	];
	const exclude = new Set(["https://story.example/1"]);

	it("keeps press mentions once, without hot lists, forums, official posts or story reports", () => {
		const picked = pickHeadlines(company("openai"), rows, {
			accept: isNewsRole,
			exclude,
			limit: 10,
		});
		expect(picked.map((item) => item.title)).toEqual([
			"OpenAI ships a new model",
		]);
		expect(picked[0]?.sourceName).toBe("TechCrunch");
	});

	it("lists forum posts apart, without promotions", () => {
		const picked = pickHeadlines(company("openai"), rows, {
			accept: isDiscussion,
			exclude,
			limit: 10,
		});
		expect(picked.map((item) => item.title)).toEqual([
			"Ask HN: Is ChatGPT getting worse?",
		]);
		expect(picked[0]?.role).toBe("community");
	});
});

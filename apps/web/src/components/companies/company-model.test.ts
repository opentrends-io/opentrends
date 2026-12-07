import { describe, expect, it } from "bun:test";

import { COMPANIES } from "../../../../server/src/trends/config/companies";
import { pageTypeOfPath } from "../../lib/locale-indexing";
import { buildMainSitemapXml } from "../../lib/main-sitemap";
import { COMPANY_IDS } from "./company-ids";
import {
	buildCompanyText,
	COMPANY_NAMES,
	type CompanyNews,
	type CompanyStory,
	companyStructuredData,
	isThinCompanyPage,
	storyOutletNames,
} from "./company-model";

function story(overrides: Partial<CompanyStory> = {}): CompanyStory {
	const outlet = {
		name: "Reuters",
		publishedAt: "2026-12-07T08:00:00.000Z",
		sourceId: "reuters-tech",
		url: "https://www.reuters.com/a",
	};
	return {
		firstSeenAt: "2026-12-07T08:00:00.000Z",
		followUp: false,
		id: "event-1",
		lastSeenAt: "2026-12-07T09:00:00.000Z",
		outlets: [outlet, { ...outlet, name: "The Verge", url: "https://v/a" }],
		primarySource: { ...outlet, firstHand: false },
		rank: 1,
		sourceCount: 2,
		storyUrl: null,
		summary: "A summary.",
		title: "OpenAI ships a new model",
		titleLang: "en",
		...overrides,
	};
}

function news(overrides: Partial<CompanyNews> = {}): CompanyNews {
	return {
		company: {
			about: "OpenAI is the AI company behind ChatGPT.",
			homeUrl: "https://openai.com",
			id: "openai",
			name: "OpenAI",
			nameZh: "OpenAI",
			nameZhHant: "OpenAI",
			officialSources: [{ name: "OpenAI News", sourceId: "openai-news" }],
		},
		discussions: [],
		generatedAt: "2026-12-07T10:00:00.000Z",
		headlines: [],
		officialPosts: [],
		others: [],
		outletCount: 12,
		stories: [story()],
		...overrides,
	};
}

describe("company pages", () => {
	it("lists the same companies, in the same order and names, as the API", () => {
		expect([...COMPANY_IDS]).toEqual(COMPANIES.map((company) => company.id));
		for (const company of COMPANIES) {
			expect(COMPANY_NAMES[company.id]).toEqual({
				id: company.id,
				name: company.name,
				nameZh: company.nameZh,
				nameZhHant: company.nameZhHant,
			});
		}
	});

	it("leads the title with the top story when it fits", () => {
		const text = buildCompanyText(news(), "en");
		expect(text.title).toBe("OpenAI News Today: OpenAI ships a new model");
		expect(text.h1).toBe("OpenAI news");
		expect(text.description).toContain("1 story this week from 12 outlets");
		expect(text.description).toContain("OpenAI's own posts");
	});

	it("falls back to a fixed title when the lead is too long or in another language", () => {
		const long = news({ stories: [story({ title: "x".repeat(80) })] });
		expect(buildCompanyText(long, "en").title).toBe(
			"OpenAI News Today: Latest OpenAI Headlines"
		);
		// An English story title does not lead the Chinese page.
		expect(buildCompanyText(news(), "zh").title).toBe(
			"OpenAI 最新消息：今日新闻汇总"
		);
		const zh = news({
			stories: [story({ title: "OpenAI 发布新模型", titleLang: "zh" })],
		});
		expect(buildCompanyText(zh, "zh").title).toBe(
			"OpenAI 最新消息：OpenAI 发布新模型"
		);
		// A Simplified title does not lead the Traditional page.
		expect(buildCompanyText(zh, "zh-Hant").title).toBe(
			"OpenAI 最新消息：今日新聞彙整"
		);
	});

	it("writes Chinese names without a space and leaves out missing official posts", () => {
		const nvidia = news({
			company: {
				...news().company,
				id: "nvidia",
				name: "Nvidia",
				nameZh: "英伟达",
				nameZhHant: "輝達",
				officialSources: [],
			},
			stories: [],
		});
		const zh = buildCompanyText(nvidia, "zh");
		expect(zh.h1).toBe("英伟达最新消息");
		expect(zh.description).not.toContain("官方");
		expect(buildCompanyText(nvidia, "zh-Hant").h1).toBe("輝達最新消息");
		expect(buildCompanyText(nvidia, "en").description).toBe(
			"The latest Nvidia news: the newest headlines from 12 outlets. Updated throughout the day."
		);
	});

	it("keeps a page with no story and few headlines out of the index", () => {
		const headline = {
			originalTitle: null,
			publishedAt: "2026-12-07T08:00:00.000Z",
			role: "press",
			sourceId: "s",
			sourceName: "S",
			title: "t",
			url: "https://s/1",
		};
		expect(isThinCompanyPage(news())).toBe(false);
		expect(isThinCompanyPage(news({ stories: [] }))).toBe(true);
		const five = Array.from({ length: 5 }, (_, index) => ({
			...headline,
			url: `https://s/${index}`,
		}));
		expect(isThinCompanyPage(news({ headlines: five, stories: [] }))).toBe(
			false
		);
	});

	it("names each outlet once, the first-hand source first", () => {
		expect(storyOutletNames(story())).toEqual(["Reuters", "The Verge"]);
	});

	it("describes the page as a collection about the company", () => {
		const data = news();
		const [collection, crumbs] = companyStructuredData(
			data,
			buildCompanyText(data, "en"),
			"en"
		);
		const parsed = JSON.parse(collection?.children ?? "{}");
		expect(parsed["@type"]).toBe("CollectionPage");
		expect(parsed.about).toEqual({
			"@type": "Organization",
			name: "OpenAI",
			url: "https://openai.com",
		});
		expect(parsed.mainEntity.itemListElement[0].url).toBe(
			"https://www.reuters.com/a"
		);
		expect(crumbs?.children).toContain("Companies");
	});

	it("is indexed and listed in the sitemap in en, zh and zh-Hant", () => {
		expect(pageTypeOfPath("/companies")).toBe("companies");
		expect(pageTypeOfPath("/companies/openai")).toBe("company");
		const xml = buildMainSitemapXml({
			siteUrl: "https://opentrends.io",
			sources: [],
			topics: [],
		});
		expect(xml).toContain("<loc>https://opentrends.io/companies</loc>");
		expect(xml).toContain("<loc>https://opentrends.io/companies/openai</loc>");
		expect(xml).toContain(
			"<loc>https://opentrends.io/zh-Hant/companies/apple</loc>"
		);
		expect(xml).not.toContain("/ru/companies");
	});
});

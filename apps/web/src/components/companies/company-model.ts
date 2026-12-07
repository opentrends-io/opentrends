import type { Locale } from "@/lib/i18n";
import { localizedPath, SITE_URL } from "@/lib/seo";
import { breadcrumbList, type JsonLdScript } from "@/lib/structured-data";

import type { CompanyId } from "./company-ids";

// A company's news page (/companies/<id>): the answer to "<company> news".
// The data is the API's /api/companies/<id>; this file turns it into the
// page's words, title and structured data, in English, Simplified and
// Traditional Chinese (the other locales show English and are not indexed).

export interface CompanyNames {
	id: string;
	name: string;
	nameZh: string;
	nameZhHant: string;
}

// The names the index page and links show without asking the API. A test
// checks them against the server's company list.
export const COMPANY_NAMES: Readonly<Record<CompanyId, CompanyNames>> = {
	openai: {
		id: "openai",
		name: "OpenAI",
		nameZh: "OpenAI",
		nameZhHant: "OpenAI",
	},
	anthropic: {
		id: "anthropic",
		name: "Anthropic",
		nameZh: "Anthropic",
		nameZhHant: "Anthropic",
	},
	nvidia: {
		id: "nvidia",
		name: "Nvidia",
		nameZh: "英伟达",
		nameZhHant: "輝達",
	},
	google: {
		id: "google",
		name: "Google",
		nameZh: "谷歌",
		nameZhHant: "Google",
	},
	meta: { id: "meta", name: "Meta", nameZh: "Meta", nameZhHant: "Meta" },
	xai: { id: "xai", name: "xAI", nameZh: "xAI", nameZhHant: "xAI" },
	deepseek: {
		id: "deepseek",
		name: "DeepSeek",
		nameZh: "DeepSeek",
		nameZhHant: "DeepSeek",
	},
	apple: { id: "apple", name: "Apple", nameZh: "苹果", nameZhHant: "蘋果" },
};

export interface CompanyHeadline {
	originalTitle: string | null;
	publishedAt: string;
	role: string;
	sourceId: string;
	sourceName: string;
	title: string;
	url: string;
}

export interface CompanyStoryOutlet {
	name: string;
	publishedAt: string;
	sourceId: string;
	url: string;
}

export interface CompanyStory {
	firstSeenAt: string;
	followUp: boolean;
	id: string;
	lastSeenAt: string;
	outlets: CompanyStoryOutlet[];
	primarySource: CompanyStoryOutlet & { firstHand: boolean };
	rank: number;
	sourceCount: number;
	storyUrl: string | null;
	summary: string | null;
	title: string;
	titleLang: string;
}

export interface CompanyNews {
	company: CompanyNames & {
		about: string;
		homeUrl: string;
		officialSources: Array<{ name: string; sourceId: string }>;
	};
	discussions: CompanyHeadline[];
	generatedAt: string;
	headlines: CompanyHeadline[];
	officialPosts: CompanyHeadline[];
	others: CompanyNames[];
	outletCount: number;
	stories: CompanyStory[];
}

interface CompanyCopy {
	breadcrumbCompanies: string;
	breadcrumbHome: string;
	description: (input: DescriptionInput) => string;
	discussions: string;
	emptyStories: (name: string) => string;
	fallbackTitle: (name: string) => string;
	h1: (name: string) => string;
	headlines: string;
	index: {
		description: string;
		h1: string;
		intro: string;
		title: string;
	};
	noHeadlines: string;
	official: (name: string) => string;
	officialChannels: string;
	otherCompanies: string;
	reportedBy: (count: number) => string;
	status: (input: { outlets: number; stories: number; time: string }) => string;
	stories: (name: string) => string;
	titleLead: (name: string, lead: string) => string;
	visit: (name: string) => string;
}

interface DescriptionInput {
	hasOfficial: boolean;
	name: string;
	outlets: number;
	stories: number;
}

const EN: CompanyCopy = {
	breadcrumbCompanies: "Companies",
	breadcrumbHome: "Home",
	description: ({ hasOfficial, name, outlets, stories }) => {
		const own = hasOfficial ? ` and ${name}'s own posts` : "";
		return stories > 0
			? `The latest ${name} news: ${stories} ${stories === 1 ? "story" : "stories"} this week from ${outlets} outlets, the newest headlines${own}. Updated throughout the day.`
			: `The latest ${name} news: the newest headlines from ${outlets} outlets${own}. Updated throughout the day.`;
	},
	discussions: "Discussions",
	emptyStories: (name) =>
		`No ${name} story was picked up by several outlets this week. The latest headlines are below.`,
	fallbackTitle: (name) => `${name} News Today: Latest ${name} Headlines`,
	h1: (name) => `${name} news`,
	headlines: "Latest headlines",
	index: {
		description:
			"The latest news about OpenAI, Anthropic, Nvidia, Google, Meta, xAI, DeepSeek and Apple: each company's top stories this week, newest headlines and official posts.",
		h1: "AI company news",
		intro:
			"One page per company: the week's stories that several outlets reported, the newest headlines about it from every source OpenTrends reads, and the company's own posts.",
		title: "AI Company News: OpenAI, Anthropic, Nvidia and More",
	},
	noHeadlines: "No other headlines this week.",
	official: (name) => `From ${name}`,
	officialChannels: "Official channels",
	otherCompanies: "Other companies",
	reportedBy: (count) => (count === 1 ? "1 outlet" : `${count} outlets`),
	stories: (name) => `Top ${name} stories this week`,
	status: ({ outlets, stories, time }) =>
		`${stories} ${stories === 1 ? "story" : "stories"} this week · ${outlets} outlets · updated ${time} UTC`,
	titleLead: (name, lead) => `${name} News Today: ${lead}`,
	visit: (name) => `${name} website`,
};

// "OpenAI 最新消息" but "英伟达最新消息": a space only after a Latin name.
const LATIN_END_RE = /[A-Za-z0-9]$/;
function zhJoin(name: string, rest: string): string {
	return LATIN_END_RE.test(name) ? `${name} ${rest}` : `${name}${rest}`;
}

const ZH: CompanyCopy = {
	breadcrumbCompanies: "公司",
	breadcrumbHome: "首页",
	description: ({ hasOfficial, name, outlets, stories }) => {
		const own = hasOfficial ? `，以及${zhJoin(name, "官方发布")}` : "";
		return stories > 0
			? `${zhJoin(name, "最新消息")}：本周 ${stories} 条要闻，来自 ${outlets} 家媒体的最新报道${own}，全天持续更新。`
			: `${zhJoin(name, "最新消息")}：来自 ${outlets} 家媒体的最新报道${own}，全天持续更新。`;
	},
	discussions: "社区讨论",
	emptyStories: (name) =>
		`本周还没有被多家媒体同时报道的${name}新闻，下面是最新的单篇报道。`,
	fallbackTitle: (name) => zhJoin(name, "最新消息：今日新闻汇总"),
	h1: (name) => zhJoin(name, "最新消息"),
	headlines: "最新报道",
	index: {
		description:
			"OpenAI、Anthropic、英伟达、谷歌、Meta、xAI、DeepSeek 和苹果的最新消息：每家公司本周的要闻、最新报道和官方发布。",
		h1: "AI 公司最新消息",
		intro:
			"每家公司一页：本周被多家媒体报道的要闻、OpenTrends 收录的所有信息源里关于它的最新报道，以及公司自己的发布。",
		title: "AI 公司最新消息：OpenAI、Anthropic、英伟达等",
	},
	noHeadlines: "本周没有其他报道。",
	official: (name) => zhJoin(name, "官方发布"),
	officialChannels: "官方渠道",
	otherCompanies: "其他公司",
	reportedBy: (count) => `${count} 家媒体报道`,
	stories: (name) => `本周${name}要闻`,
	status: ({ outlets, stories, time }) =>
		`本周 ${stories} 条要闻 · ${outlets} 家媒体 · 更新于 ${time} UTC`,
	titleLead: (name, lead) => `${zhJoin(name, "最新消息")}：${lead}`,
	visit: (name) => zhJoin(name, "官网"),
};

const ZH_HANT: CompanyCopy = {
	breadcrumbCompanies: "公司",
	breadcrumbHome: "首頁",
	description: ({ hasOfficial, name, outlets, stories }) => {
		const own = hasOfficial ? `，以及${zhJoin(name, "官方發布")}` : "";
		return stories > 0
			? `${zhJoin(name, "最新消息")}：本週 ${stories} 則要聞，來自 ${outlets} 家媒體的最新報導${own}，全天持續更新。`
			: `${zhJoin(name, "最新消息")}：來自 ${outlets} 家媒體的最新報導${own}，全天持續更新。`;
	},
	discussions: "社群討論",
	emptyStories: (name) =>
		`本週還沒有被多家媒體同時報導的${name}新聞，下面是最新的單篇報導。`,
	fallbackTitle: (name) => zhJoin(name, "最新消息：今日新聞彙整"),
	h1: (name) => zhJoin(name, "最新消息"),
	headlines: "最新報導",
	index: {
		description:
			"OpenAI、Anthropic、輝達、Google、Meta、xAI、DeepSeek 和蘋果的最新消息：每家公司本週的要聞、最新報導和官方發布。",
		h1: "AI 公司最新消息",
		intro:
			"每家公司一頁：本週被多家媒體報導的要聞、OpenTrends 收錄的所有資訊來源裡關於它的最新報導，以及公司自己的發布。",
		title: "AI 公司最新消息：OpenAI、Anthropic、輝達等",
	},
	noHeadlines: "本週沒有其他報導。",
	official: (name) => zhJoin(name, "官方發布"),
	officialChannels: "官方管道",
	otherCompanies: "其他公司",
	reportedBy: (count) => `${count} 家媒體報導`,
	stories: (name) => `本週${name}要聞`,
	status: ({ outlets, stories, time }) =>
		`本週 ${stories} 則要聞 · ${outlets} 家媒體 · 更新於 ${time} UTC`,
	titleLead: (name, lead) => `${zhJoin(name, "最新消息")}：${lead}`,
	visit: (name) => zhJoin(name, "官網"),
};

export function companyCopy(locale: Locale): CompanyCopy {
	if (locale === "zh") {
		return ZH;
	}
	if (locale === "zh-Hant") {
		return ZH_HANT;
	}
	return EN;
}

export function companyName(company: CompanyNames, locale: Locale): string {
	if (locale === "zh") {
		return company.nameZh;
	}
	if (locale === "zh-Hant") {
		return company.nameZhHant;
	}
	return company.name;
}

// The language a story title must be in to lead this locale's page title.
function titleLanguage(locale: Locale): string {
	return locale === "zh" || locale === "zh-Hant" ? locale : "en";
}

// Search results cut titles near 60 characters (about 30 Chinese ones);
// " · OpenTrends" is added after this.
const MAX_TITLE_LENGTH = { en: 70, zh: 36 } as const;

function pageTitle(news: CompanyNews, locale: Locale, name: string): string {
	const copy = companyCopy(locale);
	const language = titleLanguage(locale);
	const lead = news.stories.find(
		(story) => story.titleLang === language
	)?.title;
	if (lead) {
		const title = copy.titleLead(name, lead.trim());
		const max = language === "en" ? MAX_TITLE_LENGTH.en : MAX_TITLE_LENGTH.zh;
		if (title.length <= max) {
			return title;
		}
	}
	return copy.fallbackTitle(name);
}

export interface CompanyText {
	description: string;
	h1: string;
	name: string;
	status: string;
	title: string;
}

function utcTime(iso: string): string {
	const date = new Date(iso);
	return Number.isNaN(date.getTime())
		? ""
		: date.toISOString().slice(0, 16).replace("T", " ");
}

export function buildCompanyText(
	news: CompanyNews,
	locale: Locale
): CompanyText {
	const copy = companyCopy(locale);
	const name = companyName(news.company, locale);
	return {
		description: copy.description({
			hasOfficial: news.company.officialSources.length > 0,
			name,
			outlets: news.outletCount,
			stories: news.stories.length,
		}),
		h1: copy.h1(name),
		name,
		status: copy.status({
			outlets: news.outletCount,
			stories: news.stories.length,
			time: utcTime(news.generatedAt),
		}),
		title: pageTitle(news, locale, name),
	};
}

// Too little to be worth a search result: no merged story and only a few
// headlines. Shown to readers, kept out of the index.
const THIN_HEADLINE_COUNT = 5;

export function isThinCompanyPage(news: CompanyNews): boolean {
	return (
		news.stories.length === 0 && news.headlines.length < THIN_HEADLINE_COUNT
	);
}

export function storyHref(story: CompanyStory): string {
	return story.storyUrl ?? story.primarySource.url;
}

// The outlets that reported a story, the first-hand source first.
export function storyOutletNames(story: CompanyStory): string[] {
	const names = [story.primarySource.name];
	for (const outlet of story.outlets) {
		if (!names.includes(outlet.name)) {
			names.push(outlet.name);
		}
	}
	return names;
}

const LESS_THAN_RE = /</g;
const MAX_LIST_ITEMS = 40;

function jsonLd(data: Record<string, unknown>): JsonLdScript {
	return {
		children: JSON.stringify(data).replace(LESS_THAN_RE, "\\u003c"),
		type: "application/ld+json",
	};
}

function absolute(path: string, locale: Locale): string {
	return `${SITE_URL}${localizedPath(path, locale) ?? path}`;
}

// A CollectionPage about the company (an Organization), whose main entity is
// the list of stories and headlines, and the breadcrumb.
export function companyStructuredData(
	news: CompanyNews,
	text: CompanyText,
	locale: Locale
): JsonLdScript[] {
	const copy = companyCopy(locale);
	const pageUrl = absolute(`/companies/${news.company.id}`, locale);
	const items = [
		...news.stories.map((story) => ({
			date: story.lastSeenAt,
			name: story.title,
			url: storyHref(story),
		})),
		...news.headlines.map((item) => ({
			date: item.publishedAt,
			name: item.title,
			url: item.url,
		})),
	].slice(0, MAX_LIST_ITEMS);
	const collection = jsonLd({
		"@context": "https://schema.org",
		"@type": "CollectionPage",
		about: {
			"@type": "Organization",
			name: news.company.name,
			url: news.company.homeUrl,
		},
		dateModified: news.generatedAt,
		description: text.description,
		inLanguage: locale,
		isPartOf: {
			"@type": "WebSite",
			name: "OpenTrends",
			url: absolute("/", locale),
		},
		mainEntity: {
			"@type": "ItemList",
			itemListElement: items.map((item, index) => ({
				"@type": "ListItem",
				name: item.name,
				position: index + 1,
				url: item.url,
			})),
			name: text.h1,
			numberOfItems: items.length,
		},
		name: text.h1,
		url: pageUrl,
	});
	const crumbs = breadcrumbList([
		{ name: copy.breadcrumbHome, url: absolute("/", locale) },
		{ name: copy.breadcrumbCompanies, url: absolute("/companies", locale) },
		{ name: text.name, url: pageUrl },
	]);
	return [collection, crumbs];
}

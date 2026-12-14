import type { BlendedEntry } from "./community-hits";
import type { RankedStory, StoryThread } from "./top-stories-rank";

// The investors' list: every topic's stories, re-ranked by what moves
// money. Rounds, valuations, deals, earnings, filings, layoffs and policy
// that hits companies count most; a big company only named counts a little;
// how-tos, reviews and shopping deals hardly at all. A story that names the
// size of a deal gets a bonus by size, so a $500M round carried by one
// outlet can still make the list.

/** Lists that rank every topic for one readership instead of one topic. */
export const AUDIENCE_IDS = ["vc"] as const;
export type AudienceId = (typeof AUDIENCE_IDS)[number];

export function isAudienceId(value: string | undefined): value is AudienceId {
	return (AUDIENCE_IDS as readonly string[]).includes(value ?? "");
}

export type DealKind = "funding" | "acquisition" | "ipo";

const STRONG_RE =
	/\b(?:funding|funded|Series [A-H]|seed round|pre-seed|valuation|valued at|IPO|go(?:es|ing)? public|SPAC|acquir(?:e|es|ed|ing|ition)s?|merger|merg(?:e|es|ed|ing) with|buyout|takeover|stake in|investors?|invest(?:s|ed|ing|ment)|venture|VCs?|earnings|revenue|profits?|quarterly|guidance|10-Q|10-K|8-K|SEC filing|share price|stocks?|market cap|layoffs?|lay(?:s|ing)? off|job cuts|antitrust|FTC|DOJ|export controls?|tariffs?|capex|(?:gross |operating )?margins?|sold out|shares (?:rose|fell|jumped|slid|surged|plunged|dropped|soared|tumbled|climbed|sank))\b|\$\s?\d+(?:\.\d+)?\s?(?:[bm]illion|bn|[BM])\b|融资|估值|收购|并购|财报|营收|净利|毛利率|售罄|投资|股价|市值|裁员|反垄断|出口管制|关税|亿(?:美元|元)/giu;
const MEDIUM_RE =
	/\b(?:partner(?:s|ship)? with|deal with|sues|sued|lawsuit|pricing|price hike|subscriptions?|CEO|CFO|steps? down|appoint\w*|hires?|chips?|GPUs?|Nvidia|TSMC|OpenAI|Anthropic|xAI|Google|Microsoft|Meta|Apple|Amazon)\b|合作|定价|涨价|订阅|首席执行官|芯片|英伟达|台积电|起诉/giu;
const NOT_FOR_INVESTORS_RE =
	/\b(?:how to|tutorials?|tips|deals? on|best [\w\s]{1,30} to buy|hands-on|recipes?)\b|\d+% off\b|\breview:|教程|评测|上手|优惠/giu;
const CN_LISTING =
	"IPO|递表|招股|敲钟|挂牌|(?:港股|美股|A股|科创板|创业板|北交所|港交所|纳斯达克|纽交所)(?:IPO|上市)|登陆(?:港交所|纳斯达克|纽交所|科创板|创业板|北交所)|上市(?:申请|首日|募资|招股)|赴(?:港|美)上市";
const DEAL_RE = new RegExp(
	`\\b(?:rais(?:es|ed|ing)\\s+(?:a\\s+)?\\$|(?:launch(?:es|ed)?|emerges? from stealth|debuts?) with (?:a\\s+)?\\$|Series [A-H]\\b|seed round|pre-seed|funding round|valued at|valuation|acquir(?:e|es|ed|ing|ition)|to buy\\b|merger|buyout|takeover|IPO|go(?:es|ing)? public)\\b|\\$\\s?\\d+(?:\\.\\d+)?\\s?(?:[bm]illion|bn|[BM])\\s+(?:seed|round|Series [A-H]|in funding|in new funding|investment)\\b|融资|估值|获.{0,20}投资|收购|并购|${CN_LISTING}`,
	"iu"
);
const ACQUISITION_RE =
	/\b(?:acquir\w*|to buy\b|merger|buyout|takeover)\b|收购|并购/iu;
const IPO_RE = new RegExp(
	`\\b(?:IPO|go(?:es|ing)? public)\\b|${CN_LISTING}`,
	"iu"
);
// A company's valuation, or all it has raised so far, is not this deal.
const VALUATION_RE =
	/(?:valued at|valuations? (?:of|to|at)|worth|total (?:funding|raised|capital raised) (?:of|to)|(?:bringing|brings|taking|takes) (?:its|the(?: company's)?) total(?: funding| raised)? to|累计融资(?:超|达|约)?|估值(?:约|达|为|超|至)?)\s*(?:(?:about|around|roughly|nearly|over|more than|up to)\s+)?~?\s?(?:\$\s?\d+(?:\.\d+)?\s?(?:billion|bn|B|million|M)\b|\d+(?:\.\d+)?\s?(?:亿|万)(?:美元|元|人民币))/giu;
const USD_RE = /\$\s?(\d+(?:\.\d+)?)\s?(billion|bn|B|million|M)\b/giu;
const CNY_RE = /(\d+(?:\.\d+)?)\s?(亿|万)(美元|元|人民币)/gu;
const CNY_PER_USD = 0.14;
// Smaller sums are prices, not deals ("28.98 万元").
const MIN_DEAL_USD = 1e6;

/** Outlets whose report on a story says money is involved. */
const FINANCE_SOURCE_IDS = new Set([
	"axios",
	"bloomberg",
	"business-insider",
	"crunchbase-news",
	"financial-times",
	"reuters",
	"sifted",
	"techcrunch",
	"wsj",
]);

const BASE_STRONG = 1;
const PER_EXTRA_STRONG = 0.15;
const MAX_STRONG = 1.4;
const FINANCE_SOURCE_BONUS = 0.2;
const MEDIUM_ONLY = 0.35;
const NOT_FOR_INVESTORS_FACTOR = 0.3;
const MIN_RELEVANCE = 0.3;
const DEAL_LIMIT = 10;

export const INVESTOR_RANKING_FORMULA =
	"For the investors' list (audience=vc), every topic's stories are re-ranked: score = story score × relevance + deal bonus. Relevance is 1 for a story whose headlines or summary name money moving (funding, valuation, acquisition, IPO, earnings, margins, filings, layoffs, antitrust, tariffs, export controls, a dollar figure), +0.15 per further such term up to 1.4, +0.2 if Bloomberg, Reuters, the WSJ, the FT, Axios, Business Insider, TechCrunch, Crunchbase News or Sifted reported it; 0.35 when it only names a big company, a chief executive, chips or a lawsuit; ×0.3 for how-tos, reviews and shopping deals. Stories under 0.3 are left out. A funding round, acquisition or listing whose headline names its size (not the company's valuation) gets +15 from $1B, +10 from $100M, +5 from $20M and +2 from $1M.";

export interface InvestorReading {
	dealKind: DealKind | null;
	/** Largest sum the headlines name, in US dollars; 0 when none. */
	dealUsd: number;
	relevance: number;
}

function distinctMatches(re: RegExp, text: string): number {
	return new Set([...text.matchAll(re)].map((match) => match[0].toLowerCase()))
		.size;
}

function headlineList(story: RankedStory): string[] {
	return [
		story.lead.title,
		...story.members.flatMap((member) => [
			member.title,
			...member.reports.map((report) => report.title),
		]),
	];
}

// "华为：…；比尔·盖茨：…；国际汽联：…": a morning digest. A deal named in
// one of its items is not this story's deal.
const ROUNDUP_SEPARATOR_RE = /[；;]/g;
const ROUNDUP_MIN_SEPARATORS = 2;

export function isRoundupTitle(title: string): boolean {
	return (
		(title.match(ROUNDUP_SEPARATOR_RE)?.length ?? 0) >= ROUNDUP_MIN_SEPARATORS
	);
}

/**
 * The largest sum a text names, in US dollars, leaving out valuations and
 * prices (0 when none).
 */
export function largestSumUsd(text: string): number {
	const sums = text.replace(VALUATION_RE, " ");
	let best = 0;
	for (const match of sums.matchAll(USD_RE)) {
		const unit = (match[2] ?? "").toLowerCase();
		const scale = unit.startsWith("b") ? 1e9 : 1e6;
		best = Math.max(best, Number(match[1]) * scale);
	}
	for (const match of sums.matchAll(CNY_RE)) {
		const scale = match[2] === "亿" ? 1e8 : 1e4;
		const rate = match[3] === "美元" ? 1 : CNY_PER_USD;
		best = Math.max(best, Number(match[1]) * scale * rate);
	}
	return best >= MIN_DEAL_USD ? best : 0;
}

export function dealKindOf(text: string): DealKind | null {
	if (!DEAL_RE.test(text)) {
		return null;
	}
	if (ACQUISITION_RE.test(text)) {
		return "acquisition";
	}
	return IPO_RE.test(text) ? "ipo" : "funding";
}

export function readForInvestors(story: RankedStory): InvestorReading {
	const titles = headlineList(story);
	const text = `${titles.join("\n")}\n${story.lead.summary ?? ""}`;
	const dealTitles = titles
		.filter((title) => !isRoundupTitle(title))
		.join("\n");
	const dealKind = dealKindOf(dealTitles);
	// A deal counts as money moving even when nothing else in the text does.
	const strong = Math.max(distinctMatches(STRONG_RE, text), dealKind ? 1 : 0);
	let relevance = 0;
	if (strong > 0) {
		relevance = Math.min(
			MAX_STRONG,
			BASE_STRONG + PER_EXTRA_STRONG * (strong - 1)
		);
		const financeOutlet = story.members.some((member) =>
			member.reports.some((report) => FINANCE_SOURCE_IDS.has(report.sourceId))
		);
		if (financeOutlet) {
			relevance += FINANCE_SOURCE_BONUS;
		}
	} else if (distinctMatches(MEDIUM_RE, text) > 0) {
		relevance = MEDIUM_ONLY;
	}
	if (distinctMatches(NOT_FOR_INVESTORS_RE, text) > 0) {
		relevance *= NOT_FOR_INVESTORS_FACTOR;
	}
	return {
		dealKind,
		dealUsd: dealKind ? largestSumUsd(dealTitles) : 0,
		relevance: Math.round(relevance * 100) / 100,
	};
}

export function dealBonus(usd: number): number {
	if (usd >= 1e9) {
		return 15;
	}
	if (usd >= 1e8) {
		return 10;
	}
	if (usd >= 2e7) {
		return 5;
	}
	return usd > 0 ? 2 : 0;
}

/** The ranked threads for investors: rescored, the irrelevant left out. */
export function rankForInvestors(
	threads: readonly StoryThread[]
): Extract<BlendedEntry, { kind: "story" }>[] {
	return threads
		.map((thread, index) => {
			const reading = readForInvestors(thread.story);
			const score =
				thread.story.score * reading.relevance + dealBonus(reading.dealUsd);
			return { index, reading, score: Math.round(score * 100) / 100, thread };
		})
		.filter(({ reading }) => reading.relevance >= MIN_RELEVANCE)
		.sort((a, b) => b.score - a.score || a.index - b.index)
		.map(({ score, thread }) => ({
			discussions: [],
			kind: "story" as const,
			score,
			thread,
		}));
}

export interface InvestorDeal {
	kind: DealKind;
	thread: StoryThread;
	usd: number;
}

/**
 * The window's funding rounds, acquisitions and listings, largest named sum
 * first (deals without a figure after, by story score), whether or not they
 * made the ten.
 */
export function investorDeals(
	threads: readonly StoryThread[],
	limit = DEAL_LIMIT
): InvestorDeal[] {
	const deals: InvestorDeal[] = [];
	for (const thread of threads) {
		const reading = readForInvestors(thread.story);
		if (reading.dealKind && reading.relevance >= MIN_RELEVANCE) {
			deals.push({ kind: reading.dealKind, thread, usd: reading.dealUsd });
		}
	}
	return deals
		.sort(
			(a, b) => b.usd - a.usd || b.thread.story.score - a.thread.story.score
		)
		.slice(0, limit);
}

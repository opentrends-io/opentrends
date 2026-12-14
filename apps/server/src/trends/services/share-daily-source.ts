// Where the daily share list comes from: the ranked top-stories service, so
// the image, its JSON twin and GET /api/stories/top show the same stories in
// the same order.
import { getBriefingStories } from "./daily-ranking";
import { getEventFeed } from "./event-feed";
import { isAudienceId } from "./investor-lens";
import {
	cleanShareText,
	DAILY_SHARE_MAX_STORIES,
	type DailyShareDeal,
	type DailyShareStory,
	outletName,
	type ShareLanguage,
} from "./share-daily-stories";
import type { TopDeal, TopStory } from "./top-stories";

export interface DailyShareSource {
	/** The investors' list: its deals in the list's language. */
	deals?: DailyShareDeal[];
	otherLanguageDeals?: DailyShareDeal[];
	otherLanguageStories?: DailyShareStory[];
	stories: DailyShareStory[];
	/** Some titles are not translated yet; the list should be rebuilt soon. */
	translationsPending: boolean;
}

function titleFor(
	story: TopStory,
	lang: ShareLanguage
): { title: string; translated: boolean } {
	const wanted = lang === "zh" ? story.titleZh : story.titleEn;
	if (wanted) {
		return { title: wanted, translated: true };
	}
	// The original already is in the card's language for most stories.
	return { title: story.originalTitle, translated: story.language === lang };
}

export function toDailyShareStory(
	story: TopStory,
	lang: ShareLanguage
): { story: DailyShareStory; translated: boolean } | null {
	const { title: rawTitle, translated } = titleFor(story, lang);
	const title = cleanShareText(rawTitle);
	const sourceName = outletName(story.primarySource.name);
	if (!(title && sourceName)) {
		return null;
	}
	const outlets = [sourceName];
	for (const outlet of story.outlets) {
		const name = outletName(outlet.name);
		if (name && !outlets.includes(name)) {
			outlets.push(name);
		}
	}
	const thread = story.kind === "discussion" ? story.discussions[0] : undefined;
	return {
		story: {
			...(thread
				? {
						discussion: {
							community: thread.community,
							points: thread.points,
						},
					}
				: {}),
			id: story.id,
			outlets,
			publishedAt: story.primarySource.publishedAt,
			firstSeenAt: story.firstSeenAt,
			followUp: story.followUp,
			score: story.score,
			sourceCount: Math.max(story.sourceCount, outlets.length, 1),
			sourceName,
			sourceUrl: story.primarySource.url,
			title,
		},
		translated,
	};
}

const KIND_LABELS: Record<
	DailyShareDeal["kind"],
	Record<ShareLanguage, string>
> = {
	acquisition: { en: "Acquisition", zh: "收购" },
	funding: { en: "Funding", zh: "融资" },
	ipo: { en: "IPO", zh: "上市" },
};

function trimmed(value: number): string {
	return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

/** "$1.2B" / "$500M"; "12 亿美元" / "5000 万美元". */
export function dealAmountLabel(
	usd: number | null,
	lang: ShareLanguage
): string {
	if (!usd) {
		return "";
	}
	if (lang === "zh") {
		return usd >= 1e8
			? `${trimmed(Math.round(usd / 1e7) / 10)} 亿美元`
			: `${Math.round(usd / 1e4)} 万美元`;
	}
	return usd >= 1e9
		? `$${trimmed(Math.round(usd / 1e8) / 10)}B`
		: `$${Math.round(usd / 1e6)}M`;
}

export function toDailyShareDeal(
	deal: TopDeal,
	lang: ShareLanguage
): DailyShareDeal | null {
	const wanted = lang === "zh" ? deal.titleZh : deal.titleEn;
	const title = cleanShareText(wanted || deal.originalTitle);
	const sourceName = outletName(deal.primarySource.name);
	if (!(title && sourceName)) {
		return null;
	}
	return {
		amountLabel: dealAmountLabel(deal.amountUsd, lang),
		amountUsd: deal.amountUsd,
		id: deal.id,
		kind: deal.kind,
		kindLabel: KIND_LABELS[deal.kind][lang],
		sourceCount: deal.sourceCount,
		sourceName,
		sourceUrl: deal.primarySource.url,
		title,
	};
}

function dealsIn(
	deals: readonly TopDeal[] | undefined,
	lang: ShareLanguage
): DailyShareDeal[] | undefined {
	if (!deals) {
		return;
	}
	return deals.flatMap((deal) => toDailyShareDeal(deal, lang) ?? []);
}

export async function loadDailyShareStories(options: {
	lang: ShareLanguage;
	now: Date;
	topic: string;
	waitUntil?: (promise: Promise<unknown>) => void;
}): Promise<DailyShareSource> {
	// A board id is a topic, or an audience whose list ranks every topic.
	const list = isAudienceId(options.topic)
		? { audience: options.topic }
		: { topics: [options.topic] };
	const top = await getBriefingStories({
		lang: options.lang,
		limit: DAILY_SHARE_MAX_STORIES,
		now: options.now.getTime(),
		...list,
	});
	const stories: DailyShareStory[] = [];
	const otherLanguageStories: DailyShareStory[] = [];
	const otherLang = options.lang === "en" ? "zh" : "en";
	let translationsPending = false;
	for (const candidate of top.stories) {
		const mapped = toDailyShareStory(candidate, options.lang);
		const other = toDailyShareStory(candidate, otherLang);
		if (!(mapped && other)) {
			continue;
		}
		stories.push(mapped.story);
		otherLanguageStories.push(other.story);
		translationsPending ||= !mapped.translated;
	}
	// An audience list has no topic feed of its own; its stories come from
	// the topic feeds, which queue their own translations.
	if (translationsPending && !("audience" in list)) {
		// The top-stories service only reads translations that already exist.
		// Reading the topic's feed in background mode queues the missing ones,
		// so the next rebuild of the list has them.
		const queued = getEventFeed(options.topic, {
			lang: options.lang,
			limit: DAILY_SHARE_MAX_STORIES,
			translationMode: "background",
			waitUntil: options.waitUntil,
		}).catch(() => undefined);
		options.waitUntil?.(queued);
	}
	const deals = dealsIn(top.deals, options.lang);
	return {
		stories,
		otherLanguageStories,
		translationsPending,
		...(deals
			? { deals, otherLanguageDeals: dealsIn(top.deals, otherLang) }
			: {}),
	};
}

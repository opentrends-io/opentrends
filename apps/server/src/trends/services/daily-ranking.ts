// The public daily board and the matching single-topic briefing read one
// bilingual selection. The language only changes which text is displayed.
import { getWorkerBindings } from "../../runtime";
import { topicPresets } from "../config/topics";
import { isAudienceId } from "./investor-lens";
import {
	getTopStories,
	type TopStoriesOptions,
	type TopStoriesResponse,
} from "./top-stories";
import { DEFAULT_STORY_LIMIT, DEFAULT_STORY_WINDOW } from "./top-stories-rank";

export const RANKING_PERIOD_MS = 15 * 60_000;

export function dailyRankingCacheControl(now: number): string {
	const seconds = Math.max(
		0,
		Math.min(
			300,
			Math.floor((RANKING_PERIOD_MS - (now % RANKING_PERIOD_MS)) / 1000)
		)
	);
	return `public, max-age=${seconds}, s-maxage=${seconds}`;
}

export function isDailyRanking(options: TopStoriesOptions): boolean {
	const topic = options.topics?.[0];
	const oneTopic = Boolean(
		topic && Object.hasOwn(topicPresets, topic) && options.topics?.length === 1
	);
	// An audience list reads every topic, so it comes without one.
	const audience = isAudienceId(options.audience) && !options.topics?.length;
	return Boolean(
		(oneTopic || audience) &&
			(options.lang === "zh" || options.lang === "en") &&
			(options.limit ?? DEFAULT_STORY_LIMIT) === 10 &&
			(options.window ?? DEFAULT_STORY_WINDOW) === "36h" &&
			(options.minSources ?? 1) === 1 &&
			!options.firstHand &&
			!options.company
	);
}

export function inLanguage(
	ranking: TopStoriesResponse,
	lang: "en" | "zh"
): TopStoriesResponse {
	if (ranking.lang === lang) {
		return ranking;
	}
	return {
		...ranking,
		lang,
		...(ranking.deals
			? {
					deals: ranking.deals.map((deal) => ({
						...deal,
						title:
							(lang === "zh" ? deal.titleZh : deal.titleEn) ||
							deal.originalTitle,
					})),
				}
			: {}),
		stories: ranking.stories.map((story) => {
			const translated = lang === "zh" ? story.titleZh : story.titleEn;
			const translatedSummary =
				lang === "zh" ? story.summaryZh : story.summaryEn;
			const originalSummary =
				story.language === ranking.lang ? story.summary : null;
			return {
				...story,
				title: translated || story.originalTitle,
				titleLang: translated ? lang : story.language,
				summary: translated ? translatedSummary : originalSummary,
			};
		}),
	};
}

export async function getBriefingStories(
	options: TopStoriesOptions
): Promise<TopStoriesResponse> {
	if (
		!isDailyRanking(options) ||
		(options.lang !== "en" && options.lang !== "zh")
	) {
		return getTopStories(options);
	}
	const now = options.now ?? Date.now();
	const bucket = Math.floor(now / RANKING_PERIOD_MS);
	const list = options.audience
		? `audience-${options.audience}`
		: options.topics?.[0];
	const key = `briefing:ranking:v2:${list}:${bucket}`;
	const kv = getWorkerBindings()?.HOT_CACHE;
	const cached = await kv
		?.get<TopStoriesResponse>(key, "json")
		.catch(() => null);
	if (cached) {
		return inLanguage(cached, options.lang);
	}
	const ranking = await getTopStories({ ...options, now, lang: "en" });
	if (ranking.stories.length) {
		// A missing translation can arrive after this ranking was cached.
		// Re-read the translation store soon while keeping the same ranking bucket.
		const incomplete = ranking.stories.some(
			(story) => !(story.titleZh && story.titleEn)
		);
		await kv
			?.put(key, JSON.stringify(ranking), {
				expirationTtl: incomplete ? 60 : 3600,
			})
			.catch(() => undefined);
	}
	return inLanguage(ranking, options.lang);
}

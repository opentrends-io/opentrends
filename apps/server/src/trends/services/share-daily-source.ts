// Where the daily share list comes from: the ranked top-stories service, so
// the image, its JSON twin and GET /api/stories/top show the same stories in
// the same order.
import { getBriefingStories } from "./daily-ranking";
import { getEventFeed } from "./event-feed";
import {
	cleanShareText,
	DAILY_SHARE_MAX_STORIES,
	type DailyShareStory,
	outletName,
	type ShareLanguage,
} from "./share-daily-stories";
import type { TopStory } from "./top-stories";

export interface DailyShareSource {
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

export async function loadDailyShareStories(options: {
	lang: ShareLanguage;
	now: Date;
	topic: string;
	waitUntil?: (promise: Promise<unknown>) => void;
}): Promise<DailyShareSource> {
	const top = await getBriefingStories({
		lang: options.lang,
		limit: DAILY_SHARE_MAX_STORIES,
		now: options.now.getTime(),
		topics: [options.topic],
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
	if (translationsPending) {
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
	return { stories, otherLanguageStories, translationsPending };
}
